/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { ISettableObservable, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentDecisionsUnavailableError, IAgentDecisionsRequest, IAgentDecisionsResult } from '../../../../../platform/agentHost/common/agentDecisions.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileContent, IFileService, IFileSystemWatcher } from '../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IChat, ISession, SessionStatus } from '../../../../services/sessions/common/session.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel, IChatResponseModel, IResponse } from '../../../chat/common/model/chatModel.js';
import { SessionInboxDecisionsService } from '../../browser/sessionInboxDecisionsService.js';
import { ISessionsListModelService } from '../../browser/sessionsListModelService.js';
import { compareInboxRows } from '../../browser/views/sessionsListHelpers.js';
import { SessionsSorting } from '../../browser/views/sessionsListCommon.js';
import { IInboxSessionAttention, InboxNotificationPriority, ISessionAttentionService } from '../../common/sessionAttentionService.js';
import { InboxPriorityOrder, SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_INBOX_NEEDS_YOU_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING } from '../../common/sessionConfig.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';

const home = URI.file('/home');
function userHome(options: { preferLocal: true }): URI;
function userHome(options?: { preferLocal: boolean }): Promise<URI>;
function userHome(options?: { preferLocal: boolean }): Promise<URI> | URI {
	return options?.preferLocal ? home : Promise.resolve(home);
}

suite('SessionInboxDecisionsService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	interface ITestSession {
		readonly session: ISession;
		readonly updatedAt: ISettableObservable<Date>;
	}

	function createSession(id: string, lastMessage: string, status = SessionStatus.Completed): ITestSession & { readonly lastMessage: string } {
		const updatedAt = observableValue('updatedAt', new Date(100));
		const chat = upcastPartial<IChat>({ resource: URI.parse(`test:///chat/${id}`) });
		const session = upcastPartial<ISession>({
			sessionId: id,
			title: observableValue('title', `Session ${id}`),
			status: observableValue('status', status),
			loading: observableValue('loading', false),
			updatedAt,
			lastTurnEnd: observableValue<Date | undefined>('lastTurnEnd', undefined),
			isArchived: observableValue('isArchived', false),
			mainChat: observableValue('mainChat', chat),
		});
		return { session, updatedAt, lastMessage };
	}

	function createFixture(sessions: readonly (ITestSession & { readonly lastMessage: string })[], inboxFile: string | undefined, ask: (request: IAgentDecisionsRequest) => Promise<IAgentDecisionsResult>, settings = { needsYou: true, priorities: true }) {
		// The decision settings are what experiments assign; Inbox Mode is the user's own choice.
		const configuration = new TestExperimentConfigurationService({
			[SESSIONS_LIST_INBOX_NEEDS_YOU_SETTING]: settings.needsYou,
			[SESSIONS_LIST_INBOX_PRIORITIES_SETTING]: settings.priorities,
		}, { [SESSIONS_LIST_INBOX_ENABLED_SETTING]: true });
		const telemetry = new TestExperimentTriggerTelemetryService();
		const sessionsChanged = store.add(new Emitter<ISessionsChangeEvent>());
		const models = new Map(sessions.map(({ session, lastMessage }) => [
			session.mainChat.get().resource.toString(),
			upcastPartial<IChatModel>({
				getRequests: () => [upcastPartial<IChatRequestModel>({
					response: upcastPartial<IChatResponseModel>({ response: upcastPartial<IResponse>({ getFinalResponse: () => lastMessage }) }),
				})],
			}),
		]));
		const requests = observableValue<readonly IAgentDecisionsRequest[]>('requests', []);
		const service = store.add(new SessionInboxDecisionsService(
			upcastPartial<IAgentHostService>({ askDecisions: request => { requests.set([...requests.get(), request], undefined); return ask(request); } }),
			upcastPartial<ISessionsManagementService>({ onDidChangeSessions: sessionsChanged.event, getSessions: () => sessions.map(({ session }) => session) }),
			upcastPartial<ISessionAttentionService>({ sessionAttention: observableValue<ReadonlyMap<string, IInboxSessionAttention>>('attention', new Map()) }),
			upcastPartial<ISessionsListModelService>({ getInboxState: () => undefined }),
			upcastPartial<IChatService>({ getSession: (resource: URI) => models.get(resource.toString()) }),
			upcastPartial<IFileService>({
				readFile: async () => {
					if (inboxFile === undefined) {
						throw new Error('not found');
					}
					return upcastPartial<IFileContent>({ value: VSBuffer.fromString(inboxFile) });
				},
				createWatcher: () => upcastPartial<IFileSystemWatcher>({ onDidChange: Event.None, dispose: () => { } }),
			}),
			upcastPartial<IPathService>({ userHome }),
			store.add(new InMemoryStorageService()),
			new NullLogService(),
			telemetry,
			upcastPartial<IChatEntitlementService>({ sentimentObs: observableValue('sentiment', {}) }),
			configuration,
		));
		return { service, requests, sessionsChanged, telemetry };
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

		assert.deepStrictEqual({ first, askedAfterActivity: fixture.requests.get().length }, {
			first: {
				// A session waiting for input already has a notification, so it is only asked about priorities.
				asked: [['needsYou', 'focusArea'], ['needsYou', 'focusArea'], ['focusArea']],
				decisions: [
					['question', { needsYou: true }],
					['summary', { needsYou: false, focusArea: 'Keyboard navigation' }],
					['input', { needsYou: false }],
				],
			},
			askedAfterActivity: 4,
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
		const triggers = [`config.${SESSIONS_LIST_INBOX_NEEDS_YOU_SETTING}`, `config.${SESSIONS_LIST_INBOX_PRIORITIES_SETTING}`];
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
});
