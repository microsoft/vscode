/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { InitializeResult } from '../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import assert from 'assert';
import { DeferredPromise, disposableTimeout, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { hash } from '../../../../../base/common/hash.js';
import { autorun, constObservable, derived, ISettableObservable, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentDecisionsUnavailableError, IAgentDecisionErrorData, IAgentDecisionsRequest, IAgentDecisionsResult } from '../../../../../platform/agentHost/common/agentDecisions.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileChangesEvent, IFileContent, IFileService, IFileSystemWatcher } from '../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUserDataProfile } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ICopilotHomeService } from '../../../../services/environment/common/copilotHomeService.js';
import { IFocusedSessionHostService, ISessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import { IChat, ISession, SessionStatus } from '../../../../services/sessions/common/session.js';
import { IChatModelReference, IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel, IChatResponseModel, IResponse } from '../../../chat/common/model/chatModel.js';
import { SessionInboxDecisionsService } from '../../browser/sessionInboxDecisionsService.js';
import { ISessionsListModelService } from '../../browser/sessionsListModelService.js';
import { compareInboxRows, IInboxRowOrder } from '../../browser/views/sessionsListHelpers.js';
import { SessionsSorting } from '../../browser/views/sessionsListCommon.js';
import { IInboxSessionAttention, InboxNotificationPriority, ISessionAttentionService } from '../../common/sessionAttentionService.js';
import { getSessionInboxActivity } from '../../common/sessionInbox.js';
import { InboxPriorityOrder, SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_NEEDS_YOU_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING } from '../../common/sessionConfig.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { DidChangeUserDataProfileEvent, IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';

suite('SessionInboxDecisionsService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	interface ITestSession {
		readonly session: ISession;
		readonly title: ISettableObservable<string>;
		readonly updatedAt: ISettableObservable<Date>;
		readonly lastTurnEnd: ISettableObservable<Date | undefined>;
		readonly isRead: ISettableObservable<boolean>;
		/** Undefined while the session's chat history cannot load. */
		lastMessage: string | undefined;
		/** Whether loading the session's chat history never finishes. */
		hangs?: boolean;
		/** Whether the loaded chat is still loading its history, such as after a reconnect. */
		historyLoading?: boolean;
		/** Another chat of the session, with its own last message; the session's latest activity when set. */
		peer?: { readonly resource: URI; readonly lastMessage: string };
		/** Whether the list shows the session; hidden automation runs aren't. */
		hidden?: boolean;
		/** Resolves loading the session's chat history, which doesn't finish until then. */
		load?: DeferredPromise<void>;
	}

	function createSession(id: string, lastMessage: string | undefined, status = SessionStatus.Completed): ITestSession {
		const title = observableValue('title', `Session ${id}`);
		const updatedAt = observableValue('updatedAt', new Date(100));
		const lastTurnEnd = observableValue<Date | undefined>('lastTurnEnd', undefined);
		const isRead = observableValue('isRead', false);
		const chat = upcastPartial<IChat>({ resource: URI.parse(`test:///chat/${id}`), lastTurnEnd: observableValue('chatLastTurnEnd', new Date(100)), updatedAt: observableValue('chatUpdatedAt', new Date(100)) });
		const chats = observableValue<readonly IChat[]>('chats', [chat]);
		const session = upcastPartial<ISession>({
			sessionId: id,
			title,
			status: observableValue('status', status),
			loading: observableValue('loading', false),
			updatedAt,
			lastTurnEnd,
			isArchived: observableValue('isArchived', false),
			isRead,
			mainChat: observableValue('mainChat', chat),
			chats,
		});
		return { session, title, updatedAt, lastTurnEnd, isRead, lastMessage };
	}

	function addPeerChat(session: ITestSession, lastMessage: string): void {
		const resource = URI.parse(`test:///chat/${session.session.sessionId}/peer`);
		session.peer = { resource, lastMessage };
		const peer = upcastPartial<IChat>({ resource, lastTurnEnd: observableValue('peerLastTurnEnd', new Date(500)), updatedAt: observableValue('peerUpdatedAt', new Date(500)) });
		(session.session.chats as ISettableObservable<readonly IChat[]>).set([session.session.mainChat.get(), peer], undefined);
	}

	/** Application-shared answers and claims propagate to each window after the requested delay. */
	function createWindowStorage(shared: InMemoryStorageService, delayMs = 0) {
		class WindowStorageService extends InMemoryStorageService {
			override readApplicationSharedValue(key: string): Promise<string | undefined> {
				return shared.readApplicationSharedValue(key);
			}

			override compareAndSwapApplicationSharedValue(key: string, expectedValue: string | undefined, newValue: string): Promise<{ swapped: boolean; currentValue: string | undefined }> {
				return shared.compareAndSwapApplicationSharedValue(key, expectedValue, newValue);
			}
		}
		const storage = store.add(new WindowStorageService());
		const listeners = store.add(new DisposableStore());
		const later = (callback: () => void) => delayMs ? listeners.add(disposableTimeout(callback, delayMs)) : callback();
		storage.storeAll(shared.keys(StorageScope.APPLICATION_SHARED).map(key => ({
			key, value: shared.get(key, StorageScope.APPLICATION_SHARED), scope: StorageScope.APPLICATION_SHARED, target: StorageTarget.MACHINE,
		})), true);
		storage.storeAll(shared.keys(StorageScope.PROFILE, StorageTarget.MACHINE).map(key => ({
			key, value: shared.get(key, StorageScope.PROFILE), scope: StorageScope.PROFILE, target: StorageTarget.MACHINE,
		})), true);
		listeners.add(shared.onDidChangeValue(StorageScope.APPLICATION_SHARED, undefined, listeners)(event => later(() => {
			storage.storeAll([{
				key: event.key, value: shared.get(event.key, StorageScope.APPLICATION_SHARED), scope: StorageScope.APPLICATION_SHARED, target: StorageTarget.MACHINE,
			}], true);
		})));
		listeners.add(shared.onDidChangeValue(StorageScope.PROFILE, undefined, listeners)(event => later(() => {
			storage.storeAll([{
				key: event.key, value: shared.get(event.key, StorageScope.PROFILE), scope: StorageScope.PROFILE, target: StorageTarget.MACHINE,
			}], true);
		})));
		listeners.add(storage.onDidChangeValue(StorageScope.PROFILE, undefined, listeners)(event => {
			if (!event.external) {
				const value = storage.get(event.key, StorageScope.PROFILE);
				later(() => {
					shared.store(event.key, value, StorageScope.PROFILE, StorageTarget.MACHINE);
				});
			}
		}));
		return { storage };
	}

	function createFixture(sessions: readonly ITestSession[], inboxFile: string | undefined, ask: (request: IAgentDecisionsRequest) => Promise<IAgentDecisionsResult>, settings: { needsYou: boolean; priorities: boolean; inbox?: boolean; onHold?: readonly string[]; historical?: readonly string[]; ready?: boolean; entitlement?: ChatEntitlement; storage?: IStorageService; profileId?: string; profileService?: IUserDataProfileService; active?: ISession } = { needsYou: true, priorities: true }) {
		// The decision settings are what experiments assign; Inbox Mode is the user's own choice.
		const configuration = new TestExperimentConfigurationService({
			[SESSIONS_LIST_NEEDS_YOU_SETTING]: settings.needsYou,
			[SESSIONS_LIST_INBOX_PRIORITIES_SETTING]: settings.priorities,
		}, { [SESSIONS_LIST_INBOX_ENABLED_SETTING]: settings.inbox ?? true });
		const telemetry = new TestExperimentTriggerTelemetryService();
		const sessionsChanged = store.add(new Emitter<ISessionsChangeEvent>());
		const getModel = (resource: URI) => {
			const peerOf = sessions.find(candidate => candidate.peer?.resource.toString() === resource.toString());
			const session = peerOf ?? sessions.find(candidate => candidate.session.mainChat.get().resource.toString() === resource.toString());
			const lastMessage = peerOf ? peerOf.peer?.lastMessage : session?.lastMessage;
			return lastMessage === undefined ? undefined : upcastPartial<IChatModel>({
				sessionResource: resource,
				requestInProgress: observableValue('requestInProgress', false),
				historyStatus: observableValue('historyStatus', session?.historyLoading ? { kind: 'history' as const, isLoading: true, message: 'Loading' } : undefined),
				getRequests: () => [upcastPartial<IChatRequestModel>({
					response: upcastPartial<IChatResponseModel>({ response: upcastPartial<IResponse>({ getFinalResponse: () => lastMessage }) }),
				})],
			});
		};
		const file = { text: inboxFile };
		const fileChanged = store.add(new Emitter<FileChangesEvent>());
		const requests = observableValue<readonly IAgentDecisionsRequest[]>('requests', []);
		const ready = observableValue('ready', settings.ready ?? true);
		const entitlement = observableValue('entitlement', settings.entitlement ?? ChatEntitlement.Free);
		const active = observableValue<ISession | undefined>('activeSession', settings.active);
		const attentionLeases = observableValue('attentionLeases', 0);
		const profileService = settings.profileService ?? upcastPartial<IUserDataProfileService>({ currentProfile: upcastPartial<IUserDataProfile>({ id: settings.profileId ?? 'default' }), onDidChangeCurrentProfile: Event.None });
		const service = store.add(new SessionInboxDecisionsService(
			upcastPartial<IAgentHostService>({
				askDecisions: request => { requests.set([...requests.get(), request], undefined); return ask(request); },
				initializeResult: derived(reader => ready.read(reader) ? upcastPartial<InitializeResult>({}) : undefined),
				authenticationPending: constObservable(false),
			}),
			upcastPartial<ISessionsManagementService>({ onDidChangeSessions: sessionsChanged.event, getSessions: () => sessions.map(({ session }) => session) }),
			upcastPartial<IFocusedSessionHostService>({ focusedHost: constObservable(upcastPartial<ISessionHost>({ session: active })) }),
			upcastPartial<ISessionAttentionService>({
				sessionAttention: observableValue<ReadonlyMap<string, IInboxSessionAttention>>('attention', new Map((settings.historical ?? []).map(id => [id, upcastPartial<IInboxSessionAttention>({ isHistoricalCompletion: true })]))),
				acquireSessionAttention: () => {
					attentionLeases.set(attentionLeases.get() + 1, undefined);
					return toDisposable(() => attentionLeases.set(attentionLeases.get() - 1, undefined));
				},
			}),
			upcastPartial<ISessionsListModelService>({
				getInboxState: (session: ISession) => settings.onHold?.includes(session.sessionId) ? { kind: 'hold' } : undefined,
				isSessionListed: (session: ISession) => !sessions.find(candidate => candidate.session === session)?.hidden,
			}),
			upcastPartial<IChatService>({
				getSession: getModel, acquireOrLoadSession: async (resource: URI) => {
					const session = sessions.find(candidate => candidate.session.mainChat.get().resource.toString() === resource.toString());
					if (session?.hangs) {
						return new Promise(() => { });
					}
					if (session?.load) {
						await session.load.p;
						const model = getModel(resource);
						return model ? upcastPartial<IChatModelReference>({ object: model, dispose: () => { } }) : undefined;
					}
					return undefined;
				}
			}),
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
			settings.storage ?? store.add(new InMemoryStorageService()),
			profileService,
			new NullLogService(),
			telemetry,
			upcastPartial<IChatEntitlementService>({ sentimentObs: observableValue('sentiment', {}), entitlementObs: entitlement }),
			configuration,
		));
		return {
			service, requests, sessionsChanged, telemetry, ready, entitlement, active, attentionLeases, configuration,
			setInboxFile(text: string | undefined) {
				file.text = text;
				fileChanged.fire(upcastPartial<FileChangesEvent>({ affects: () => true }));
			},
		};
	}

	test('coordinates history loads and asks across windows, then shares the answer', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const shared = store.add(new InMemoryStorageService());
		const session = createSession('a', undefined);
		session.load = new DeferredPromise<void>();
		const answer = new DeferredPromise<IAgentDecisionsResult>();
		const first = createFixture([session], '## Keyboard navigation', () => answer.p,
			{ needsYou: true, priorities: true, storage: createWindowStorage(shared).storage });
		await timeout(10);
		const second = createFixture([createSession('a', 'Which option?')], '## Keyboard navigation', () => answer.p,
			{ needsYou: true, priorities: true, storage: createWindowStorage(shared).storage });
		await timeout(10);
		const loading = [first.requests.get().length, second.requests.get().length];
		session.lastMessage = 'Which option?';
		session.load.complete();
		await waitForState(first.requests, requests => requests.length === 1);
		await timeout(10);
		const deciding = [first.requests.get().length, second.requests.get().length];
		answer.complete({
			model: 'm',
			answers: [
				{ kind: 'boolean', name: 'needsYou', probability: 0.9 },
				{ kind: 'choice', name: 'focusArea', value: '0', tied: false, confidence: 0.9, probabilities: [] },
			],
		});
		await waitForState(second.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual({
			loading, deciding,
			asked: [first.requests.get().length, second.requests.get().length],
			decisions: [first.service.decisions.get().get('a'), second.service.decisions.get().get('a')],
		}, {
			loading: [0, 0], deciding: [1, 0], asked: [1, 0],
			decisions: [{ needsYou: true, focusArea: 'Keyboard navigation' }, { needsYou: true, focusArea: 'Keyboard navigation' }],
		});
	}));

	test('a crashed window claim expires so another window can ask', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const shared = store.add(new InMemoryStorageService());
		shared.store('sessions.inboxDecisions.claims.default', JSON.stringify([['a', { windowId: 'closed-window', expiresAt: Date.now() + 90_000 }]]), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
		const second = createFixture([createSession('a', 'Which option?')], undefined,
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }),
			{ needsYou: true, priorities: false, storage: createWindowStorage(shared).storage });
		await timeout(89_000);
		const beforeExpiry = second.requests.get().length;
		await waitForState(second.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual({ beforeExpiry, asked: second.requests.get().length, decision: second.service.decisions.get().get('a') }, {
			beforeExpiry: 0, asked: 1, decision: { needsYou: true },
		});
	}));

	test('backs off when atomic claim storage fails', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		class FailingClaimsStorageService extends InMemoryStorageService {
			claimReads = 0;

			override async readApplicationSharedValue(key: string): Promise<string | undefined> {
				if (key.startsWith('sessions.inboxDecisions.claims.')) {
					this.claimReads++;
					throw new Error('storage unavailable');
				}
				return super.readApplicationSharedValue(key);
			}
		}
		const storage = store.add(new FailingClaimsStorageService());
		const fixture = createFixture([createSession('a', 'Which option?')], undefined,
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }),
			{ needsYou: true, priorities: false, storage });
		await timeout(1_000);

		assert.deepStrictEqual({ claimReads: storage.claimReads, requests: fixture.requests.get().length }, { claimReads: 1, requests: 0 });
	}));

	test('windows with different top candidates serialize their asks', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const shared = store.add(new InMemoryStorageService());
		const answer = new DeferredPromise<IAgentDecisionsResult>();
		const ask = async (): Promise<IAgentDecisionsResult> => answer.p;
		const windows = [
			[createSession('a', 'Which option?'), createSession('b', 'Ship it?')],
			[createSession('b', 'Ship it?'), createSession('a', 'Which option?')],
		].map(sessions => createFixture(sessions, undefined, ask,
			{ needsYou: true, priorities: false, storage: createWindowStorage(shared, 150).storage }));
		const anyWindowAsked = derived(reader => windows.some(window => window.requests.read(reader).length === 1));
		await waitForState(anyWindowAsked, asked => asked);
		await timeout(200);
		const requestedWhilePending = windows.flatMap(window => window.requests.get()).map(request => request.context.kind === 'json' && !Array.isArray(request.context.value) ? request.context.value.lastMessage : undefined).sort();
		answer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		await Promise.all(windows.map(window => waitForState(window.service.decisions, decisions => decisions.has('a') && decisions.has('b'))));
		await timeout(200);
		const asksByWindow = windows.map(window => window.requests.get().map(request => request.context.kind === 'json' && !Array.isArray(request.context.value) ? request.context.value.lastMessage : undefined).sort());
		const asked = asksByWindow.flat().sort();

		assert.deepStrictEqual({ requestedWhilePending, asksPerWindow: asksByWindow.map(requests => requests.length).sort(), asked }, {
			requestedWhilePending: ['Which option?'],
			asksPerWindow: [0, 2],
			asked: ['Ship it?', 'Which option?'],
		});
	}));

	test('does not publish an answer after switching profiles during its write', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const answerWriteStarted = new DeferredPromise<void>();
		const releaseAnswerWrite = new DeferredPromise<void>();
		class DelayedAnswerStorageService extends InMemoryStorageService {
			override async compareAndSwapApplicationSharedValue(key: string, expectedValue: string | undefined, newValue: string): Promise<{ swapped: boolean; currentValue: string | undefined }> {
				if (key === 'sessions.inboxDecisions.answers.profile-a' && newValue !== '[]') {
					answerWriteStarted.complete();
					await releaseAnswerWrite.p;
				}
				return super.compareAndSwapApplicationSharedValue(key, expectedValue, newValue);
			}
		}
		const storage = store.add(new DelayedAnswerStorageService());
		const profileChanged = store.add(new Emitter<DidChangeUserDataProfileEvent>());
		const profileA = upcastPartial<IUserDataProfile>({ id: 'profile-a' });
		const profileB = upcastPartial<IUserDataProfile>({ id: 'profile-b' });
		let currentProfile = profileA;
		const profileService = upcastPartial<IUserDataProfileService>({
			get currentProfile() { return currentProfile; },
			onDidChangeCurrentProfile: profileChanged.event,
		});
		const firstAnswer = new DeferredPromise<IAgentDecisionsResult>();
		const secondAnswer = new DeferredPromise<IAgentDecisionsResult>();
		let asks = 0;
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => ++asks === 1 ? firstAnswer.p : secondAnswer.p,
			{ needsYou: true, priorities: false, storage, profileService });
		await waitForState(fixture.requests, requests => requests.length === 1);
		firstAnswer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		await answerWriteStarted.p;

		currentProfile = profileB;
		profileChanged.fire({ previous: profileA, profile: profileB, join: () => { } });
		await timeout(10);
		releaseAnswerWrite.complete();
		await waitForState(fixture.requests, requests => requests.length === 2);
		const reusedPreviousProfileAnswer = fixture.service.decisions.get().has('a');
		secondAnswer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual({ asks, reusedPreviousProfileAnswer }, { asks: 2, reusedPreviousProfileAnswer: false });
	}));

	test('retries a conflicted answer write in its original profile without publishing it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const profileChanged = store.add(new Emitter<DidChangeUserDataProfileEvent>());
		const profileA = upcastPartial<IUserDataProfile>({ id: 'profile-a' });
		const profileB = upcastPartial<IUserDataProfile>({ id: 'profile-b' });
		let currentProfile = profileA;
		const profileService = upcastPartial<IUserDataProfileService>({
			get currentProfile() { return currentProfile; },
			onDidChangeCurrentProfile: profileChanged.event,
		});
		const switchToProfileB = () => {
			currentProfile = profileB;
			profileChanged.fire({ previous: profileA, profile: profileB, join: () => { } });
		};
		class ConflictingAnswerStorageService extends InMemoryStorageService {
			private conflicted = false;

			override async compareAndSwapApplicationSharedValue(key: string, expectedValue: string | undefined, newValue: string): Promise<{ swapped: boolean; currentValue: string | undefined }> {
				if (key === 'sessions.inboxDecisions.answers.profile-a' && newValue !== '[]' && !this.conflicted) {
					this.conflicted = true;
					const currentValue = await super.readApplicationSharedValue(key);
					await super.compareAndSwapApplicationSharedValue(key, currentValue, JSON.stringify([['other', { activity: '3:100:0', askedNeedsYou: true, needsYou: false, areas: '' }]]));
					switchToProfileB();
				}
				return super.compareAndSwapApplicationSharedValue(key, expectedValue, newValue);
			}
		}
		const storage = store.add(new ConflictingAnswerStorageService());
		const firstAnswer = new DeferredPromise<IAgentDecisionsResult>();
		const secondAnswer = new DeferredPromise<IAgentDecisionsResult>();
		let asks = 0;
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => ++asks === 1 ? firstAnswer.p : secondAnswer.p,
			{ needsYou: true, priorities: false, storage, profileService });
		await waitForState(fixture.requests, requests => requests.length === 1);
		firstAnswer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		await waitForState(fixture.requests, requests => requests.length === 2);
		const storedProfileAHasAnswer = JSON.parse(storage.get('sessions.inboxDecisions.answers.profile-a', StorageScope.APPLICATION_SHARED, '[]')).some((entry: unknown) => Array.isArray(entry) && entry[0] === 'a');
		const reusedPreviousProfileAnswer = fixture.service.decisions.get().has('a');
		secondAnswer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual({ asks, storedProfileAHasAnswer, reusedPreviousProfileAnswer }, { asks: 2, storedProfileAHasAnswer: true, reusedPreviousProfileAnswer: false });
	}));

	test('stores an in-flight answer in the profile that started the ask', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const profileChanged = store.add(new Emitter<DidChangeUserDataProfileEvent>());
		const profileA = upcastPartial<IUserDataProfile>({ id: 'profile-a' });
		const profileB = upcastPartial<IUserDataProfile>({ id: 'profile-b' });
		let currentProfile = profileA;
		const profileService = upcastPartial<IUserDataProfileService>({
			get currentProfile() { return currentProfile; },
			onDidChangeCurrentProfile: profileChanged.event,
		});
		class FailingProfileBAnswerStorageService extends InMemoryStorageService {
			profileBWriteFailures = 0;

			override async compareAndSwapApplicationSharedValue(key: string, expectedValue: string | undefined, newValue: string): Promise<{ swapped: boolean; currentValue: string | undefined }> {
				if (key === 'sessions.inboxDecisions.answers.profile-b' && newValue !== '[]' && this.profileBWriteFailures === 0) {
					this.profileBWriteFailures++;
					throw new Error('profile B storage unavailable');
				}
				return super.compareAndSwapApplicationSharedValue(key, expectedValue, newValue);
			}
		}
		const storage = store.add(new FailingProfileBAnswerStorageService());
		const firstAnswer = new DeferredPromise<IAgentDecisionsResult>();
		const secondAnswer = new DeferredPromise<IAgentDecisionsResult>();
		let asks = 0;
		const askedProfiles: string[] = [];
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => {
			askedProfiles.push(currentProfile.id);
			return ++asks === 1 ? firstAnswer.p : secondAnswer.p;
		},
			{ needsYou: true, priorities: false, storage, profileService });
		await waitForState(fixture.requests, requests => requests.length === 1);

		currentProfile = profileB;
		profileChanged.fire({ previous: profileA, profile: profileB, join: () => { } });
		firstAnswer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		await waitForState(fixture.requests, requests => requests.length === 2);

		const storedProfileAHasAnswer = JSON.parse(storage.get('sessions.inboxDecisions.answers.profile-a', StorageScope.APPLICATION_SHARED, '[]')).some((entry: unknown) => Array.isArray(entry) && entry[0] === 'a');
		const profileBWriteFailures = storage.profileBWriteFailures;
		assert.deepStrictEqual({ askedProfiles, storedProfileAHasAnswer, profileBWriteFailures }, { askedProfiles: ['profile-a', 'profile-b'], storedProfileAHasAnswer: true, profileBWriteFailures: 0 });

		secondAnswer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));
	}));

	function createSwitchableProfiles() {
		const profileChanged = store.add(new Emitter<DidChangeUserDataProfileEvent>());
		const profileA = upcastPartial<IUserDataProfile>({ id: 'profile-a' });
		const profileB = upcastPartial<IUserDataProfile>({ id: 'profile-b' });
		let currentProfile = profileA;
		const profileService = upcastPartial<IUserDataProfileService>({
			get currentProfile() { return currentProfile; },
			onDidChangeCurrentProfile: profileChanged.event,
		});
		return {
			profileService,
			get currentId() { return currentProfile.id; },
			switchToB() {
				currentProfile = profileB;
				profileChanged.fire({ previous: profileA, profile: profileB, join: () => { } });
			},
		};
	}

	test('keeps answers when the current profile changes without changing its id', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const profileChanged = store.add(new Emitter<DidChangeUserDataProfileEvent>());
		const profile = upcastPartial<IUserDataProfile>({ id: 'profile-a', name: 'A' });
		const renamed = upcastPartial<IUserDataProfile>({ id: 'profile-a', name: 'Renamed' });
		let currentProfile = profile;
		const profileService = upcastPartial<IUserDataProfileService>({
			get currentProfile() { return currentProfile; },
			onDidChangeCurrentProfile: profileChanged.event,
		});
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }),
			{ needsYou: true, priorities: false, profileService });
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));
		const sizes: number[] = [];
		store.add(autorun(reader => { sizes.push(fixture.service.decisions.read(reader).size); }));
		currentProfile = renamed;
		profileChanged.fire({ previous: profile, profile: renamed, join: () => { } });
		await timeout(10);

		assert.deepStrictEqual({ sizes, asks: fixture.requests.get().length }, { sizes: [1], asks: 1 });
	}));

	test('does not write shared answers for a profile that has none to migrate', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const storage = store.add(new InMemoryStorageService());
		createFixture([], undefined, async () => ({ model: 'm', answers: [] }), { needsYou: true, priorities: false, storage });
		await timeout(10);

		assert.deepStrictEqual(storage.keys(StorageScope.APPLICATION_SHARED).filter(key => key.startsWith('sessions.inboxDecisions.')), []);
	}));

	test('asks only while the claim outlasts the request', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const answersKey = 'sessions.inboxDecisions.answers.default';
		const claimsKey = 'sessions.inboxDecisions.claims.default';
		class SlowAnswersStorageService extends InMemoryStorageService {
			slow = false;

			override async readApplicationSharedValue(key: string): Promise<string | undefined> {
				if (key === answersKey && this.slow) {
					this.slow = false;
					// Leaves time for the request, but not for storing its answer as well.
					await timeout(20_000);
				}
				return super.readApplicationSharedValue(key);
			}
		}
		const storage = store.add(new SlowAnswersStorageService());
		const remainingAtAsk: number[] = [];
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => {
			const claim = new Map<string, { expiresAt: number }>(JSON.parse(storage.get(claimsKey, StorageScope.APPLICATION_SHARED, '[]'))).get('a');
			remainingAtAsk.push((claim?.expiresAt ?? 0) - Date.now());
			return { model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] };
		}, { needsYou: true, priorities: false, storage, ready: false });
		await timeout(10);
		storage.slow = true;
		fixture.ready.set(true, undefined);
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual({ asks: remainingAtAsk.length, outlastsRequest: remainingAtAsk.every(remaining => remaining > 75_000) }, { asks: 1, outlastsRequest: true });
	}));

	test('does not pause the new profile when claiming fails for the previous one', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const readStarted = new DeferredPromise<void>();
		const releaseRead = new DeferredPromise<void>();
		class FailingClaimsStorageService extends InMemoryStorageService {
			private failed = false;

			override async readApplicationSharedValue(key: string): Promise<string | undefined> {
				if (key === 'sessions.inboxDecisions.claims.profile-a' && !this.failed) {
					this.failed = true;
					readStarted.complete();
					await releaseRead.p;
					throw new Error('profile A storage unavailable');
				}
				return super.readApplicationSharedValue(key);
			}
		}
		const storage = store.add(new FailingClaimsStorageService());
		const profiles = createSwitchableProfiles();
		const askedProfiles: string[] = [];
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => {
			askedProfiles.push(profiles.currentId);
			return { model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] };
		}, { needsYou: true, priorities: false, storage, profileService: profiles.profileService });
		await readStarted.p;
		profiles.switchToB();
		await timeout(10);
		releaseRead.complete();
		await timeout(10);

		assert.deepStrictEqual({ askedProfiles, decided: fixture.service.decisions.get().has('a') }, { askedProfiles: ['profile-b'], decided: true });
	}));

	test('retries removing an expired claim after storage fails', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const claimsKey = 'sessions.inboxDecisions.claims.default';
		const expiresAt = Date.now() + 1_000;
		class FailingCleanupStorageService extends InMemoryStorageService {
			cleanupFailures = 0;

			override async readApplicationSharedValue(key: string): Promise<string | undefined> {
				if (key === claimsKey && Date.now() >= expiresAt && this.cleanupFailures === 0) {
					this.cleanupFailures++;
					throw new Error('storage unavailable');
				}
				return super.readApplicationSharedValue(key);
			}
		}
		const storage = store.add(new FailingCleanupStorageService());
		storage.store(claimsKey, JSON.stringify([['other', { windowId: 'other-window', expiresAt }]]), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }),
			{ needsYou: true, priorities: false, storage });
		await timeout(5 * 60_000 + 2_000);

		assert.deepStrictEqual({ cleanupFailures: storage.cleanupFailures, asks: fixture.requests.get().length }, { cleanupFailures: 1, asks: 1 });
	}));

	test('rechecks shared answers after claiming, before asking', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const answersKey = 'sessions.inboxDecisions.answers.default';
		class LaggingCacheStorageService extends InMemoryStorageService {
			// Written by another window, without the change having reached this window yet.
			authoritativeAnswers: string | undefined;

			override async readApplicationSharedValue(key: string): Promise<string | undefined> {
				return key === answersKey && this.authoritativeAnswers !== undefined ? this.authoritativeAnswers : super.readApplicationSharedValue(key);
			}

			override async compareAndSwapApplicationSharedValue(key: string, expectedValue: string | undefined, newValue: string): Promise<{ swapped: boolean; currentValue: string | undefined }> {
				if (key !== answersKey || this.authoritativeAnswers === undefined) {
					return super.compareAndSwapApplicationSharedValue(key, expectedValue, newValue);
				}
				if (expectedValue !== this.authoritativeAnswers) {
					return { swapped: false, currentValue: this.authoritativeAnswers };
				}
				this.authoritativeAnswers = newValue;
				return { swapped: true, currentValue: newValue };
			}
		}
		const storage = store.add(new LaggingCacheStorageService());
		const session = createSession('a', 'Which option?');
		const fixture = createFixture([session], undefined, async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }),
			{ needsYou: true, priorities: false, storage, ready: false });
		await timeout(10);
		storage.authoritativeAnswers = JSON.stringify([['a', { activity: getSessionInboxActivity(session.session), askedNeedsYou: true, needsYouQuestionVersion: 1, needsYou: true, areas: '' }]]);
		fixture.ready.set(true, undefined);
		await timeout(10);

		assert.deepStrictEqual({ asks: fixture.requests.get().length, needsYou: fixture.service.decisions.get().get('a')?.needsYou }, { asks: 0, needsYou: true });
	}));

	test('does not migrate the previous profile\'s legacy answers after a profile switch', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const storage = store.add(new InMemoryStorageService());
		const session = createSession('a', 'Which option?');
		// Profile storage switches asynchronously, so it still holds the previous profile's answers.
		storage.store('sessions.inboxDecisions.answers', JSON.stringify([['a', { activity: getSessionInboxActivity(session.session), askedNeedsYou: true, needsYouQuestionVersion: 1, needsYou: false, areas: '' }]]), StorageScope.PROFILE, StorageTarget.MACHINE);
		const profiles = createSwitchableProfiles();
		const askedProfiles: string[] = [];
		createFixture([session], undefined, async () => {
			askedProfiles.push(profiles.currentId);
			return { model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] };
		}, { needsYou: true, priorities: false, storage, profileService: profiles.profileService });
		await timeout(10);
		const askedBeforeSwitch = [...askedProfiles];
		profiles.switchToB();
		await timeout(10);

		assert.deepStrictEqual({ askedBeforeSwitch, askedProfiles }, { askedBeforeSwitch: [], askedProfiles: ['profile-b'] });
	}));

	test('does not publish the previous profile\'s claims after a profile switch', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const readStarted = new DeferredPromise<void>();
		const releaseRead = new DeferredPromise<void>();
		class DelayedClaimsStorageService extends InMemoryStorageService {
			private delayed = false;

			override async readApplicationSharedValue(key: string): Promise<string | undefined> {
				if (key === 'sessions.inboxDecisions.claims.profile-a' && !this.delayed) {
					this.delayed = true;
					readStarted.complete();
					await releaseRead.p;
					// Another window of profile A is asking.
					return JSON.stringify([['other', { windowId: 'other-window', expiresAt: Date.now() + 90_000 }]]);
				}
				return super.readApplicationSharedValue(key);
			}
		}
		const storage = store.add(new DelayedClaimsStorageService());
		const profiles = createSwitchableProfiles();
		const askedProfiles: string[] = [];
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => {
			askedProfiles.push(profiles.currentId);
			return { model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] };
		}, { needsYou: true, priorities: false, storage, profileService: profiles.profileService });
		await readStarted.p;
		profiles.switchToB();
		releaseRead.complete();
		await timeout(10);

		assert.deepStrictEqual({ askedProfiles, decided: fixture.service.decisions.get().has('a') }, { askedProfiles: ['profile-b'], decided: true });
	}));

	test('does not pause the active profile when an old profile answer retry fails', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const profileChanged = store.add(new Emitter<DidChangeUserDataProfileEvent>());
		const profileA = upcastPartial<IUserDataProfile>({ id: 'profile-a' });
		const profileB = upcastPartial<IUserDataProfile>({ id: 'profile-b' });
		let currentProfile = profileA;
		const profileService = upcastPartial<IUserDataProfileService>({
			get currentProfile() { return currentProfile; },
			onDidChangeCurrentProfile: profileChanged.event,
		});
		const switchToProfileB = () => {
			currentProfile = profileB;
			profileChanged.fire({ previous: profileA, profile: profileB, join: () => { } });
		};
		class FailingOldProfileAnswerStorageService extends InMemoryStorageService {
			private conflicted = false;
			private failProfileAReads = false;
			readonly profileAReadFailureStarted = new DeferredPromise<void>();
			readonly releaseProfileAReadFailure = new DeferredPromise<void>();

			override async readApplicationSharedValue(key: string): Promise<string | undefined> {
				if (this.failProfileAReads && key === 'sessions.inboxDecisions.answers.profile-a') {
					this.profileAReadFailureStarted.complete();
					await this.releaseProfileAReadFailure.p;
					throw new Error('profile A storage unavailable');
				}
				return super.readApplicationSharedValue(key);
			}

			override async compareAndSwapApplicationSharedValue(key: string, expectedValue: string | undefined, newValue: string): Promise<{ swapped: boolean; currentValue: string | undefined }> {
				if (key === 'sessions.inboxDecisions.answers.profile-a' && newValue !== '[]' && !this.conflicted) {
					this.conflicted = true;
					const currentValue = await super.readApplicationSharedValue(key);
					await super.compareAndSwapApplicationSharedValue(key, currentValue, JSON.stringify([['other', { activity: '3:100:0', askedNeedsYou: true, needsYou: false, areas: '' }]]));
					switchToProfileB();
					this.failProfileAReads = true;
				}
				return super.compareAndSwapApplicationSharedValue(key, expectedValue, newValue);
			}
		}
		const storage = store.add(new FailingOldProfileAnswerStorageService());
		const firstAnswer = new DeferredPromise<IAgentDecisionsResult>();
		const secondAnswer = new DeferredPromise<IAgentDecisionsResult>();
		let asks = 0;
		const fixture = createFixture([createSession('a', 'Which option?')], undefined, async () => ++asks === 1 ? firstAnswer.p : secondAnswer.p,
			{ needsYou: true, priorities: false, storage, profileService });
		await waitForState(fixture.requests, requests => requests.length === 1);
		firstAnswer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		await storage.profileAReadFailureStarted.p;
		await timeout(10);
		storage.releaseProfileAReadFailure.complete();
		await timeout(10);
		const asksAfterRetry = fixture.requests.get().length;
		const reusedPreviousProfileAnswer = fixture.service.decisions.get().has('a');
		secondAnswer.complete({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		if (asksAfterRetry === 2) {
			await waitForState(fixture.service.decisions, decisions => decisions.has('a'));
		}

		assert.deepStrictEqual({ asksAfterRetry, reusedPreviousProfileAnswer }, { asksAfterRetry: 2, reusedPreviousProfileAnswer: false });
	}));

	test('coordinates claims within a profile, not across profiles', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const shared = store.add(new InMemoryStorageService());
		const ask = async (): Promise<IAgentDecisionsResult> => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] });
		const windows = ['profile-a', 'profile-b'].map(profileId => createFixture([createSession('a', 'Which option?')], undefined, ask,
			{ needsYou: true, priorities: false, profileId, storage: createWindowStorage(shared, 150).storage }));
		await Promise.all(windows.map(window => waitForState(window.service.decisions, decisions => decisions.has('a'))));

		assert.deepStrictEqual(windows.map(window => window.requests.get().length), [1, 1]);
	}));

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
				asked: [['needsYou', 'focusArea'], ['focusArea'], ['focusArea']],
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

	test('retries an unauthenticated failure after a minute, as the token can still be on its way', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let failures = 1;
		const fixture = createFixture([createSession('a', 'Ready for review?')], undefined, async () => {
			if (failures-- > 0) {
				throw new AgentDecisionsUnavailableError({ kind: 'unauthenticated' });
			}
			return { model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] };
		});
		await waitForState(fixture.requests, requests => requests.length === 1);
		await timeout(59_000);
		const whilePaused = fixture.requests.get().length;
		await timeout(3_000);

		assert.deepStrictEqual({ whilePaused, afterMinute: fixture.requests.get().length }, { whilePaused: 1, afterMinute: 2 });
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

	test('uses error-specific retry delays and keeps the conservative fallback', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const check = async (data: IAgentDecisionErrorData, delay: number) => {
			let failures = 1;
			const fixture = createFixture([createSession(data.kind, 'Which option?')], undefined, async () => {
				if (failures-- > 0) {
					throw new AgentDecisionsUnavailableError(data);
				}
				return { model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] };
			}, { needsYou: true, priorities: false });
			await waitForState(fixture.requests, requests => requests.length === 1);
			await timeout(delay - 100);
			const beforeRetry = fixture.requests.get().length;
			await waitForState(fixture.service.decisions, decisions => decisions.size === 1);
			return { beforeRetry, afterRetry: fixture.requests.get().length };
		};
		assert.deepStrictEqual({
			overloaded: await check({ kind: 'overloaded' }, 2_000),
			rateLimited: await check({ kind: 'rateLimited' }, 30_000),
			timeout: await check({ kind: 'timeout' }, 5 * 60_000),
		}, {
			overloaded: { beforeRetry: 1, afterRetry: 2 },
			rateLimited: { beforeRetry: 1, afterRetry: 2 },
			timeout: { beforeRetry: 1, afterRetry: 2 },
		});
	}));

	test('asks the focused session first within the capped priority pool', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const sessions = Array.from({ length: 31 }, (_, index) => {
			const session = createSession(`${index}`, 'Done.');
			session.updatedAt.set(new Date(100 + index), undefined);
			return session;
		});
		const fixture = createFixture(sessions, '## Terminal', async () => ({ model: 'm', answers: [] }),
			{ needsYou: false, priorities: true, active: sessions[0].session });
		await waitForState(fixture.service.decisions, decisions => decisions.size === 30);
		await timeout(10);
		const titles = fixture.requests.get().map(request => request.context.kind === 'json' && !Array.isArray(request.context.value) ? request.context.value.title : undefined);
		assert.deepStrictEqual({ first: titles.slice(0, 3), last: titles.at(-1), count: titles.length }, {
			first: ['Session 0', 'Session 30', 'Session 29'], last: 'Session 2', count: 30,
		});
	}));

	test('checks the newly focused session after the current request finishes', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const sessions = [createSession('older', 'Done.'), createSession('middle', 'Done.'), createSession('newest', 'Done.')];
		sessions[1].updatedAt.set(new Date(200), undefined);
		sessions[2].updatedAt.set(new Date(300), undefined);
		const first = new DeferredPromise<IAgentDecisionsResult>();
		let calls = 0;
		const fixture = createFixture(sessions, '## Terminal', async () => ++calls === 1 ? first.p : { model: 'm', answers: [] },
			{ needsYou: false, priorities: true });
		await waitForState(fixture.requests, requests => requests.length === 1);
		fixture.active.set(sessions[0].session, undefined);
		first.complete({ model: 'm', answers: [] });
		await waitForState(fixture.service.decisions, decisions => decisions.size === 3);
		assert.deepStrictEqual(fixture.requests.get().map(request => request.context.kind === 'json' && !Array.isArray(request.context.value) ? request.context.value.title : undefined),
			['Session newest', 'Session older', 'Session middle']);
	}));

	test('rechecks the focused session first when priorities change', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const older = createSession('older', 'Done.');
		const newer = createSession('newer', 'Done.');
		newer.updatedAt.set(new Date(200), undefined);
		const fixture = createFixture([older, newer], '## Terminal', async () => ({ model: 'm', answers: [] }),
			{ needsYou: false, priorities: true, active: older.session });
		await waitForState(fixture.service.decisions, decisions => decisions.size === 2);
		fixture.setInboxFile('## Editor');
		await waitForState(fixture.requests, requests => requests.length === 4);
		assert.deepStrictEqual(fixture.requests.get().map(request => request.context.kind === 'json' && !Array.isArray(request.context.value) ? request.context.value.title : undefined),
			['Session older', 'Session newer', 'Session older', 'Session newer']);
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
			await timeout(2_000);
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

	test('a session inferred to need the user sorts below notifications and above other finished sessions, in both orders', () => {
		const rows: Record<string, IInboxRowOrder> = {
			olderNotification: { matchesPriority: false, needsInput: false, priority: InboxNotificationPriority.Next, inferredNeedsYou: false, time: 0 },
			newerInferred: { matchesPriority: false, needsInput: false, priority: InboxNotificationPriority.Later, inferredNeedsYou: true, time: 60 * 60 * 1000 },
			newestFinished: { matchesPriority: false, needsInput: false, priority: InboxNotificationPriority.Later, inferredNeedsYou: false, time: 90 * 60 * 1000 },
		};
		const order = (priorityOrder: InboxPriorityOrder) => Object.entries(rows)
			.sort(([, a], [, b]) => compareInboxRows(a, b, SessionsSorting.Updated, priorityOrder))
			.map(([name]) => name);
		assert.deepStrictEqual({ headStart: order(InboxPriorityOrder.HeadStart), strict: order(InboxPriorityOrder.Strict) }, {
			headStart: ['olderNotification', 'newerInferred', 'newestFinished'],
			strict: ['olderNotification', 'newerInferred', 'newestFinished'],
		});
	});
	test('a priority match orders first, ahead of input requests and notifications, in both orders', () => {
		const rows = {
			matchedLater: { matchesPriority: true, needsInput: false, priority: InboxNotificationPriority.Later, inferredNeedsYou: false, time: 1 },
			input: { matchesPriority: false, needsInput: true, priority: InboxNotificationPriority.Now, inferredNeedsYou: false, time: 3 },
			failingCi: { matchesPriority: false, needsInput: false, priority: InboxNotificationPriority.Now, inferredNeedsYou: false, time: 2 },
			matchedInput: { matchesPriority: true, needsInput: true, priority: InboxNotificationPriority.Now, inferredNeedsYou: false, time: 0 },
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

	test('waits for the host to be ready instead of pausing both questions', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = createFixture([createSession('a', 'Which option?')], undefined,
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }), { needsYou: true, priorities: false, ready: false });
		await timeout(10);
		const beforeReady = fixture.requests.get().length;
		fixture.ready.set(true, undefined);
		await waitForState(fixture.service.decisions, decisions => decisions.get('a')?.needsYou === true);

		assert.deepStrictEqual({ beforeReady, after: fixture.requests.get().length }, { beforeReady: 0, after: 1 });
	}));

	test('waits for a signed-in entitlement without changing experiment triggers', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = createFixture([createSession('a', 'Which option?')], '## Keyboard navigation',
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }),
			{ needsYou: true, priorities: true, entitlement: ChatEntitlement.Unknown });
		await timeout(5 * 60_000);
		const signedOut = fixture.requests.get().length;
		// Signed in, but the plan lookup hasn't resolved (or failed): the host authenticates with the token, so ask.
		fixture.entitlement.set(ChatEntitlement.Unresolved, undefined);
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual({ signedOut, signedIn: fixture.requests.get().length, triggers: fixture.telemetry.triggers }, {
			signedOut: 0, signedIn: 1,
			triggers: [`config.${SESSIONS_LIST_NEEDS_YOU_SETTING}`, `config.${SESSIONS_LIST_INBOX_PRIORITIES_SETTING}`],
		});
	}));

	test('asks about the latest chat of listed sessions whose history has settled', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const multiChat = createSession('multi', 'Done.');
		addPeerChat(multiChat, 'Which branch should I use?');
		const hidden = createSession('hidden', 'Which option?');
		hidden.hidden = true;
		const loading = createSession('loading', 'Old answer.');
		loading.historyLoading = true;
		const fixture = createFixture([multiChat, hidden, loading], undefined,
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }), { needsYou: true, priorities: false });
		await waitForState(fixture.service.decisions, decisions => decisions.has('multi'));
		await timeout(10);

		assert.deepStrictEqual({
			messages: fixture.requests.get().map(request => request.context.kind === 'json' && !Array.isArray(request.context.value) ? request.context.value.lastMessage : undefined),
			decided: [...fixture.service.decisions.get().keys()],
		}, {
			messages: ['Which branch should I use?'],
			decided: ['multi'],
		});
	}));

	for (const endsInQuestion of [false, true]) {
		test(`reassesses old needs-you answers without discarding priority matches (ends in question: ${endsInQuestion})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const storage = store.add(new InMemoryStorageService());
			const session = createSession('a', endsInQuestion ? 'Should I also update the tests?' : 'Implemented the fix. Tests passed.');
			const areas = [{ name: 'Keyboard navigation', description: '' }];
			storage.store('sessions.inboxDecisions.answers.default', JSON.stringify([['a', {
				activity: getSessionInboxActivity(session.session), askedNeedsYou: true, needsYou: true,
				areas: hash(JSON.stringify(areas)).toString(16), focusTitle: session.title.get(), focusArea: areas[0].name,
			}]]), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
			const fixture = createFixture([session], '## Keyboard navigation',
				async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.95 }] }),
				{ needsYou: true, priorities: true, storage, ready: false });
			await timeout(10);
			const before = fixture.service.decisions.get().get('a');
			fixture.ready.set(true, undefined);
			await timeout(10);
			const after = fixture.service.decisions.get().get('a');
			fixture.service.dispose();

			const reloaded = createFixture([session], '## Keyboard navigation',
				async () => ({ model: 'm', answers: [] }), { needsYou: true, priorities: true, storage });
			await timeout(10);

			assert.deepStrictEqual({
				before, after,
				questions: fixture.requests.get().map(request => request.questions.map(question => question.name)),
				reloaded: reloaded.service.decisions.get().get('a'),
				repeated: reloaded.requests.get().length,
			}, {
				before: { needsYou: false, focusArea: 'Keyboard navigation' },
				after: { needsYou: endsInQuestion, focusArea: 'Keyboard navigation' },
				questions: endsInQuestion ? [['needsYou']] : [],
				reloaded: { needsYou: endsInQuestion, focusArea: 'Keyboard navigation' },
				repeated: 0,
			});
		}));
	}

	test('drops the priorities question when priorities are turned off while history loads', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const session = createSession('a', undefined);
		session.load = new DeferredPromise<void>();
		const fixture = createFixture([session], '## Keyboard navigation', async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }));
		await timeout(10);
		fixture.configuration.setUserConfiguration(SESSIONS_LIST_INBOX_PRIORITIES_SETTING, false);
		fixture.configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([SESSIONS_LIST_INBOX_PRIORITIES_SETTING]), affectsConfiguration: key => key === SESSIONS_LIST_INBOX_PRIORITIES_SETTING }));
		session.lastMessage = 'Which option?';
		session.load.complete();
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual(fixture.requests.get().map(request => request.questions.map(question => question.name)), [['needsYou']]);
	}));

	test('does not ask or cache an answer for a session hidden while its history loads', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const session = createSession('a', undefined);
		session.load = new DeferredPromise<void>();
		const fixture = createFixture([session], '## Keyboard navigation',
			async () => ({ model: 'm', answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }] }));
		await timeout(10);
		session.hidden = true;
		fixture.sessionsChanged.fire({ added: [], removed: [], changed: [session.session] });
		session.lastMessage = 'Which option?';
		session.load.complete();
		await timeout(10);
		const hidden = fixture.requests.get().length;
		session.hidden = false;
		fixture.sessionsChanged.fire({ added: [], removed: [], changed: [session.session] });
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual({ hidden, listed: fixture.requests.get().length, decision: fixture.service.decisions.get().get('a') }, {
			hidden: 0, listed: 1, decision: { needsYou: true },
		});
	}));

	test('drops needs-you but still asks priorities when a session starts working while history loads', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const session = createSession('a', undefined);
		session.load = new DeferredPromise<void>();
		const fixture = createFixture([session], '## Keyboard navigation', async () => ({
			model: 'm',
			answers: [{ kind: 'choice', name: 'focusArea', value: '0', tied: false, confidence: 0.9, probabilities: [] }],
		}));
		await timeout(10);
		(session.session.status as ISettableObservable<SessionStatus>).set(SessionStatus.InProgress, undefined);
		session.lastMessage = 'Working on keyboard navigation.';
		session.load.complete();
		await waitForState(fixture.service.decisions, decisions => decisions.has('a'));

		assert.deepStrictEqual({
			asked: fixture.requests.get().map(request => request.questions.map(question => question.name)),
			decision: fixture.service.decisions.get().get('a'),
		}, {
			asked: [['focusArea']], decision: { needsYou: false, focusArea: 'Keyboard navigation' },
		});
	}));

	test('tracks notifications while it asks whether sessions need the user, also without Inbox', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fixture = createFixture([], undefined, async () => ({ model: 'm', answers: [] }), { needsYou: true, priorities: false, inbox: false });
		const withNeedsYou = fixture.attentionLeases.get();
		fixture.configuration.setUserConfiguration(SESSIONS_LIST_NEEDS_YOU_SETTING, false);
		fixture.configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([SESSIONS_LIST_NEEDS_YOU_SETTING]), affectsConfiguration: key => key === SESSIONS_LIST_NEEDS_YOU_SETTING }));

		assert.deepStrictEqual({ withNeedsYou, without: fixture.attentionLeases.get() }, { withNeedsYou: 1, without: 0 });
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

	test('asks only whether unread sessions need the user, and stops raising one once it is read', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const unread = createSession('unread', 'Should I also delete the older drafts?');
		const read = createSession('read', 'Should I also delete the older drafts?');
		read.isRead.set(true, undefined);
		const fixture = createFixture([unread, read], undefined, async () => ({
			model: 'm',
			answers: [{ kind: 'boolean', name: 'needsYou', probability: 0.9 }],
		}), { needsYou: true, priorities: false, inbox: false });
		await waitForState(fixture.service.decisions, decisions => decisions.has('unread'));
		await timeout(1_000);
		const beforeRead = [...fixture.service.decisions.get()];

		unread.isRead.set(true, undefined);
		await timeout(1_000);

		assert.deepStrictEqual({
			asked: fixture.requests.get().map(request => request.context.kind === 'json' && !Array.isArray(request.context.value) ? request.context.value.title : undefined),
			beforeRead,
			afterRead: [...fixture.service.decisions.get()],
		}, {
			// A session the user already read, such as one finished before the setting was on, is neither asked about nor raised.
			asked: ['Session unread'],
			beforeRead: [['unread', { needsYou: true }]],
			afterRead: [],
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
