/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { ISettableObservable, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentDecisionsUnavailableError, IAgentDecisionsRequest, IAgentDecisionsResult } from '../../../../../platform/agentHost/common/agentDecisions.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileChangesEvent, IFileContent, IFileService, IFileSystemWatcher } from '../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ICopilotHomeService } from '../../../../services/environment/common/copilotHomeService.js';
import { IChat, ISession, SessionStatus } from '../../../../services/sessions/common/session.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel, IChatResponseModel, IResponse } from '../../../chat/common/model/chatModel.js';
import { SessionInboxDecisionsService } from '../../browser/sessionInboxDecisionsService.js';
import { ISessionsListModelService } from '../../browser/sessionsListModelService.js';
import { compareInboxRows } from '../../browser/views/sessionsListHelpers.js';
import { SessionsSorting } from '../../browser/views/sessionsListCommon.js';
import { IInboxSessionAttention, InboxNotificationPriority, ISessionAttentionService } from '../../common/sessionAttentionService.js';
import { InboxPriorityOrder, SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_NEEDS_YOU_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING } from '../../common/sessionConfig.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';

suite('SessionInboxDecisionsService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	interface ITestSession {
		readonly session: ISession;
		readonly title: ISettableObservable<string>;
		readonly updatedAt: ISettableObservable<Date>;
		readonly lastTurnEnd: ISettableObservable<Date | undefined>;
		/** Undefined while the session's chat history cannot load. */
		lastMessage: string | undefined;
		/** Whether loading the session's chat history never finishes. */
		hangs?: boolean;
	}

	function createSession(id: string, lastMessage: string | undefined, status = SessionStatus.Completed): ITestSession {
		const title = observableValue('title', `Session ${id}`);
		const updatedAt = observableValue('updatedAt', new Date(100));
		const lastTurnEnd = observableValue<Date | undefined>('lastTurnEnd', undefined);
		const chat = upcastPartial<IChat>({ resource: URI.parse(`test:///chat/${id}`) });
		const session = upcastPartial<ISession>({
			sessionId: id,
			title,
			status: observableValue('status', status),
			loading: observableValue('loading', false),
			updatedAt,
			lastTurnEnd,
			isArchived: observableValue('isArchived', false),
			mainChat: observableValue('mainChat', chat),
		});
		return { session, title, updatedAt, lastTurnEnd, lastMessage };
	}

	function createFixture(sessions: readonly ITestSession[], inboxFile: string | undefined, ask: (request: IAgentDecisionsRequest) => Promise<IAgentDecisionsResult>, settings: { needsYou: boolean; priorities: boolean; inbox?: boolean; onHold?: readonly string[]; historical?: readonly string[] } = { needsYou: true, priorities: true }) {
		// The decision settings are what experiments assign; Inbox Mode is the user's own choice.
		const configuration = new TestExperimentConfigurationService({
			[SESSIONS_LIST_NEEDS_YOU_SETTING]: settings.needsYou,
			[SESSIONS_LIST_INBOX_PRIORITIES_SETTING]: settings.priorities,
		}, { [SESSIONS_LIST_INBOX_ENABLED_SETTING]: settings.inbox ?? true });
		const telemetry = new TestExperimentTriggerTelemetryService();
		const sessionsChanged = store.add(new Emitter<ISessionsChangeEvent>());
		const getModel = (resource: URI) => {
			const session = sessions.find(candidate => candidate.session.mainChat.get().resource.toString() === resource.toString());
			const lastMessage = session?.lastMessage;
			return lastMessage === undefined ? undefined : upcastPartial<IChatModel>({
				getRequests: () => [upcastPartial<IChatRequestModel>({
					response: upcastPartial<IChatResponseModel>({ response: upcastPartial<IResponse>({ getFinalResponse: () => lastMessage }) }),
				})],
			});
		};
		const file = { text: inboxFile };
		const fileChanged = store.add(new Emitter<FileChangesEvent>());
		const requests = observableValue<readonly IAgentDecisionsRequest[]>('requests', []);
		const service = store.add(new SessionInboxDecisionsService(
			upcastPartial<IAgentHostService>({ askDecisions: request => { requests.set([...requests.get(), request], undefined); return ask(request); } }),
			upcastPartial<ISessionsManagementService>({ onDidChangeSessions: sessionsChanged.event, getSessions: () => sessions.map(({ session }) => session) }),
			upcastPartial<ISessionAttentionService>({ sessionAttention: observableValue<ReadonlyMap<string, IInboxSessionAttention>>('attention', new Map((settings.historical ?? []).map(id => [id, upcastPartial<IInboxSessionAttention>({ isHistoricalCompletion: true })]))) }),
			upcastPartial<ISessionsListModelService>({ getInboxState: (session: ISession) => settings.onHold?.includes(session.sessionId) ? { kind: 'hold' } : undefined }),
			upcastPartial<IChatService>({ getSession: getModel, acquireOrLoadSession: (resource: URI) => sessions.find(candidate => candidate.session.mainChat.get().resource.toString() === resource.toString())?.hangs ? new Promise(() => { }) : Promise.resolve(undefined) }),
			upcastPartial<IFileService>({
				readFile: async () => {
					if (file.text === undefined) {
						throw new Error('not found');
					}
					return upcastPartial<IFileContent>({ value: VSBuffer.fromString(file.text) });
				},
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: fileChanged.event, dispose: () => { } }),
			}),
			upcastPartial<ICopilotHomeService>({ home: URI.file('/home/.copilot') }),
			store.add(new InMemoryStorageService()),
			new NullLogService(),
			telemetry,
			upcastPartial<IChatEntitlementService>({ sentimentObs: observableValue('sentiment', {}) }),
			configuration,
		));
		return {
			service, requests, sessionsChanged, telemetry,
			setInboxFile(text: string | undefined) {
				file.text = text;
				fileChanged.fire(upcastPartial<FileChangesEvent>({ affects: () => true }));
			},
		};
	}

	test('asks once per finished session and activity, with inbox.md priorities, and raises confident answers', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const question = createSession('question', 'Should I also handle Home and End?');
		const summary = createSession('summary', 'Done. All tests pass.');
		const needsInput = createSession('input', 'Approve?', SessionStatus.NeedsInput);
		const fixture = createFixture([question, summary, needsInput], '## Keyboard navigation\nArrow keys', async request => {
			const message = request.context.kind === 'json' && !Array.isArray(request.context.value) ? request.context.value.lastMessage : undefined;
			return {
				model: 'm',
				answers: [
					{ kind: 'boolean', name: 'needsYou', probability: message === question.lastMessage ? 0.95 : 0.05 },
					{ kind: 'choice', name: 'focusArea', value: message === summary.lastMessage ? '0' : 'none', tied: false, confidence: 0.9, probabilities: [] },
				],
			};
		});
		await waitForState(fixture.service.decisions, decisions => decisions.size === 3);
		const first = { asked: fixture.requests.get().map(request => request.questions.map(q => q.name)), decisions: [...fixture.service.decisions.get()] };

		question.updatedAt.set(new Date(200), undefined);
		fixture.sessionsChanged.fire({ added: [], removed: [], changed: [question.session] });
		await waitForState(fixture.requests, requests => requests.length === 4);
		await timeout(1_000);

		assert.deepStrictEqual({ first, askedAfterActivity: fixture.requests.get().slice(3).map(request => request.questions.map(q => q.name)) }, {
			first: {
				// A session waiting for input already has a notification, so it is only asked about priorities.
				asked: [['needsYou', 'focusArea'], ['needsYou', 'focusArea'], ['focusArea']],
				decisions: [
					['question', { needsYou: true }],
					['summary', { needsYou: false, focusArea: 'Keyboard navigation' }],
					['input', { needsYou: false }],
				],
			},
			// Only whether it needs the user depends on activity; its title, and so its priority, is unchanged.
			askedAfterActivity: [['needsYou']],
		});
	}));

	test('pauses after a rate limit for as long as the service asks', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let failures = 1;
		const fixture = createFixture([createSession('a', 'Ready for review?'), createSession('b', 'Which option?')], undefined, async () => {
			if (failures-- > 0) {
				throw new AgentDecisionsUnavailableError({ kind: 'rateLimited', retryAfterMs: 60_000 });
			}
			return { model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] };
		});
		await waitForState(fixture.requests, requests => requests.length === 1);
		await timeout(59_000);
		const whilePaused = fixture.requests.get().length;
		await waitForState(fixture.service.decisions, decisions => decisions.size === 2);

		assert.deepStrictEqual({ whilePaused, afterPause: fixture.requests.get().length, raised: [...fixture.service.decisions.get().keys()].sort() }, {
			whilePaused: 1,
			afterPause: 3,
			raised: ['a', 'b'],
		});
	}));

	test('each setting asks only its own question, and every arm logs the triggers', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const arm = async (needsYou: boolean, priorities: boolean) => {
			const fixture = createFixture([createSession('a', 'Should I also handle Home and End?')], '## Keyboard navigation', async () => ({
				model: 'm',
				answers: [
					{ kind: 'boolean', name: 'needsYou', probability: 0.9 },
					{ kind: 'choice', name: 'focusArea', value: '0', tied: false, confidence: 0.9, probabilities: [] },
				],
			}), { needsYou, priorities });
			await timeout(1_000);
			return {
				asked: fixture.requests.get().map(request => request.questions.map(question => question.name)),
				decision: fixture.service.decisions.get().get('a'),
				triggers: fixture.telemetry.triggers,
			};
		};
		const triggers = [`config.${SESSIONS_LIST_NEEDS_YOU_SETTING}`, `config.${SESSIONS_LIST_INBOX_PRIORITIES_SETTING}`];
		assert.deepStrictEqual({
			control: await arm(false, false),
			needsYou: await arm(true, false),
			priorities: await arm(false, true),
		}, {
			control: { asked: [], decision: undefined, triggers },
			needsYou: { asked: [['needsYou']], decision: { needsYou: true }, triggers },
			priorities: { asked: [['focusArea']], decision: { needsYou: false, focusArea: 'Keyboard navigation' }, triggers },
		});
	}));

	test('a priority match orders first, ahead of input requests and notifications, in both orders', () => {
		const rows = {
			matchedLater: { matchesPriority: true, needsInput: false, priority: InboxNotificationPriority.Later, time: 1 },
			input: { matchesPriority: false, needsInput: true, priority: InboxNotificationPriority.Now, time: 3 },
			failingCi: { matchesPriority: false, needsInput: false, priority: InboxNotificationPriority.Now, time: 2 },
			matchedInput: { matchesPriority: true, needsInput: true, priority: InboxNotificationPriority.Now, time: 0 },
		};
		const order = (priorityOrder: InboxPriorityOrder) => Object.entries(rows)
			.sort(([, a], [, b]) => compareInboxRows(a, b, SessionsSorting.Updated, priorityOrder))
			.map(([name]) => name);
		assert.deepStrictEqual({ headStart: order(InboxPriorityOrder.HeadStart), strict: order(InboxPriorityOrder.Strict) }, {
			headStart: ['matchedInput', 'matchedLater', 'input', 'failingCi'],
			strict: ['matchedInput', 'matchedLater', 'input', 'failingCi'],
		});
	});

	test('keeps answers while only last-turn timing hydrates, and drops a match once its priority leaves inbox.md', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const session = createSession('a', 'Home and End now work in trees.');
		const fixture = createFixture([session], '## Keyboard navigation', async () => ({
			model: 'm',
			answers: [{ kind: 'choice', name: 'focusArea', value: '0', tied: false, confidence: 0.9, probabilities: [] }],
		}), { needsYou: false, priorities: true });
		await waitForState(fixture.service.decisions, decisions => decisions.get('a')?.focusArea !== undefined);

		session.lastTurnEnd.set(new Date(50), undefined);
		fixture.sessionsChanged.fire({ added: [], removed: [], changed: [session.session] });
		await timeout(1_000);
		const afterHydration = { decision: fixture.service.decisions.get().get('a'), asked: fixture.requests.get().length };

		fixture.setInboxFile('Just notes now');
		await waitForState(fixture.service.hasPriorities, hasPriorities => hasPriorities === false);

		assert.deepStrictEqual({ afterHydration, afterRemoval: fixture.service.decisions.get().get('a'), asked: fixture.requests.get().length }, {
			afterHydration: { decision: { needsYou: false, focusArea: 'Keyboard navigation' }, asked: 1 },
			afterRemoval: { needsYou: false },
			asked: 1,
		});
	}));

	test('skips a session whose history cannot load without holding up the others, and asks about it later', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const broken = createSession('broken', undefined);
		broken.updatedAt.set(new Date(200), undefined);
		const fixture = createFixture([broken, createSession('ok', 'Which option?')], undefined,
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }));
		await waitForState(fixture.service.decisions, decisions => decisions.has('ok'));
		const meanwhile = [...fixture.service.decisions.get().keys()];

		broken.lastMessage = 'Should I continue?';
		await waitForState(fixture.service.decisions, decisions => decisions.has('broken'));

		assert.deepStrictEqual({ meanwhile, asked: fixture.requests.get().length }, { meanwhile: ['ok'], asked: 2 });
	}));

	test('skips a session whose history never finishes loading without holding up the others', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const stuck = createSession('stuck', undefined);
		stuck.hangs = true;
		stuck.updatedAt.set(new Date(200), undefined);
		const fixture = createFixture([stuck, createSession('ok', 'Which option?')], undefined,
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }));
		await waitForState(fixture.service.decisions, decisions => decisions.has('ok'));

		assert.deepStrictEqual({ decided: [...fixture.service.decisions.get().keys()], asked: fixture.requests.get().length }, { decided: ['ok'], asked: 1 });
	}));

	test('gives up on a decision that never comes, and asks again after pausing', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let calls = 0;
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, () => ++calls === 1
			? new Promise<IAgentDecisionsResult>(() => { })
			: Promise.resolve({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }));
		await waitForState(fixture.service.decisions, decisions => decisions.get('a')?.needsYou === true);

		assert.strictEqual(fixture.requests.get().length, 2);
	}));

	test('asks whether a session needs the user even when newer held sessions fill the priorities pool, and keeps showing older answers', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const older = createSession('older', 'Which option?');
		const held = Array.from({ length: 31 }, (_, index) => {
			const session = createSession(`held${index}`, 'Done.');
			session.updatedAt.set(new Date(200 + index), undefined);
			return session;
		});
		const sessions = [older, ...held];
		const fixture = createFixture(sessions, undefined, async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }),
			{ needsYou: true, priorities: false, onHold: held.map(({ session }) => session.sessionId) });
		await waitForState(fixture.service.decisions, decisions => decisions.get('older')?.needsYou === true);

		// Thirty newer finished sessions take the request pool, but the older session's answer still shows.
		for (let index = 0; index < 30; index++) {
			const newer = createSession(`newer${index}`, 'Done.');
			newer.updatedAt.set(new Date(1000 + index), undefined);
			sessions.push(newer);
		}
		fixture.sessionsChanged.fire({ added: [], removed: [], changed: [] });
		await waitForState(fixture.service.decisions, decisions => decisions.has('newer0'));

		assert.deepStrictEqual(fixture.service.decisions.get().get('older'), { needsYou: true });
	}));

	test('asks about a historical completion that Inbox still lists, such as a recently changed unread one', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = createFixture([createSession('recent', 'Which option?')], undefined,
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }), { needsYou: true, priorities: false, historical: ['recent'] });
		await waitForState(fixture.service.decisions, decisions => decisions.get('recent')?.needsYou === true);

		assert.strictEqual(fixture.requests.get().length, 1);
	}));

	test('outside Inbox, asks only whether finished sessions need the user', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = createFixture([createSession('a', 'Should I also handle Home and End?'), createSession('input', 'Approve?', SessionStatus.NeedsInput)], '## Keyboard navigation', async () => ({
			model: 'm',
			answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }],
		}), { needsYou: true, priorities: true, inbox: false });
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));
		await timeout(1_000);

		assert.deepStrictEqual({
			asked: fixture.requests.get().map(request => request.questions.map(question => question.name)),
			decisions: [...fixture.service.decisions.get()],
			triggers: fixture.telemetry.triggers,
		}, {
			asked: [['needsYou']],
			decisions: [['a', { needsYou: true }]],
			triggers: [`config.${SESSIONS_LIST_NEEDS_YOU_SETTING}`],
		});
	}));

	test('asks working and triaged sessions about priorities, again only when the title or priorities change', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const working = createSession('working', undefined, SessionStatus.InProgress);
		working.lastMessage = '';
		const held = createSession('held', 'Waiting on a review.');
		const fixture = createFixture([working, held], '## Keyboard navigation', async () => ({
			model: 'm',
			answers: [{ kind: 'choice', name: 'focusArea', value: '0', tied: false, confidence: 0.9, probabilities: [] }],
		}), { needsYou: true, priorities: true, onHold: ['held'] });
		await waitForState(fixture.service.decisions, decisions => decisions.size === 2);
		const first = { asked: fixture.requests.get().map(request => request.questions.map(q => q.name)), decisions: [...fixture.service.decisions.get()] };

		working.updatedAt.set(new Date(300), undefined);
		fixture.sessionsChanged.fire({ added: [], removed: [], changed: [working.session] });
		await timeout(1_000);
		const afterActivity = fixture.requests.get().length;

		working.title.set('Tree keyboard navigation', undefined);
		fixture.sessionsChanged.fire({ added: [], removed: [], changed: [working.session] });
		await waitForState(fixture.requests, requests => requests.length === 3);

		assert.deepStrictEqual({ first, afterActivity, afterTitle: fixture.requests.get().length }, {
			first: {
				// Neither can need the user: one is working, the other is on hold.
				asked: [['focusArea'], ['focusArea']],
				decisions: [
					['working', { needsYou: false, focusArea: 'Keyboard navigation' }],
					['held', { needsYou: false, focusArea: 'Keyboard navigation' }],
				],
			},
			afterActivity: 2,
			afterTitle: 3,
		});
	}));
});
