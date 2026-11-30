/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { autorun, constObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CanvasesEnabledSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { IStorageService, InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IChat, ISession, SessionStatus } from '../../../../services/sessions/common/session.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionListModelChangeEvent, SessionListModelChangeKind, SessionSortEntry, SessionsListModelService } from '../../browser/sessionsListModelService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { AutomationSessionsListMode, SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING } from '../../common/sessionConfig.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { timeout } from '../../../../../base/common/async.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ISessionAttentionService, IInboxSessionAttention, InboxNotificationPriority, InboxTab } from '../../common/sessionAttentionService.js';
import { getSessionInboxSection, SessionInboxSection } from '../../common/sessionInbox.js';

function createSession(id: string, status: SessionStatus = SessionStatus.Completed, opts?: { createdAt?: Date; updatedAt?: Date; createdBySession?: URI; isAutomation?: boolean }): ISession {
	return {
		sessionId: id,
		resource: URI.parse(`session://${id}`),
		providerId: 'test',
		sessionType: 'test',
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.account,
		createdAt: opts?.createdAt ?? new Date(),
		workspace: observableValue(`workspace-${id}`, undefined),
		isAutomation: observableValue(`isAutomation-${id}`, opts?.isAutomation ?? false),
		createdBySession: constObservable(opts?.createdBySession ? { session: opts.createdBySession } : undefined),
		title: observableValue(`title-${id}`, id),
		updatedAt: observableValue(`updatedAt-${id}`, opts?.updatedAt ?? new Date()),
		status: observableValue(`status-${id}`, status),
		modelId: observableValue(`modelId-${id}`, undefined),
		mode: observableValue(`mode-${id}`, undefined),
		loading: observableValue(`loading-${id}`, false),
		isArchived: observableValue(`isArchived-${id}`, false),
		isRead: observableValue(`isRead-${id}`, true),
		description: observableValue(`description-${id}`, undefined),
		lastTurnEnd: observableValue(`lastTurnEnd-${id}`, undefined),
		chats: observableValue<readonly IChat[]>(`chats-${id}`, []),
		mainChat: constObservable<IChat>(undefined!),
		capabilities: constObservable({ supportsMultipleChats: false }),
	};
}

suite('SessionsListModelService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let service: SessionsListModelService;
	let sessionsChangedEmitter: Emitter<ISessionsChangeEvent>;
	let sessionDeletedEmitter: Emitter<ISession>;
	let sessionReplacedEmitter: Emitter<{ readonly from: ISession; readonly to: ISession }>;
	let sessions: ISession[];
	let instantiationService: TestInstantiationService;
	let storageService: InMemoryStorageService;
	let configurationService: TestConfigurationService;
	let attention: ISettableObservable<ReadonlyMap<string, IInboxSessionAttention>>;

	setup(() => {
		instantiationService = disposables.add(new TestInstantiationService());
		storageService = disposables.add(new InMemoryStorageService());
		instantiationService.stub(IStorageService, storageService);
		configurationService = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, configurationService);
		attention = observableValue('inboxAttention', new Map<string, IInboxSessionAttention>());
		instantiationService.stub(ISessionAttentionService, { sessionAttention: attention });
		sessionsChangedEmitter = disposables.add(new Emitter<ISessionsChangeEvent>());
		sessionDeletedEmitter = disposables.add(new Emitter<ISession>());
		sessionReplacedEmitter = disposables.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		sessions = [];
		instantiationService.stub(ISessionsManagementService, {
			...mock<ISessionsManagementService>(),
			getSessions: () => sessions,
			getSession: resource => sessions.find(session => session.resource.toString() === resource.toString()),
			onDidChangeSessions: sessionsChangedEmitter.event,
			onDidDeleteSession: sessionDeletedEmitter.event,
			onDidReplaceSession: sessionReplacedEmitter.event,
		});
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
	});

	test('pin and manual order follow a session replaced by one with another ID, and back', () => {
		const local = createSession('local');
		const relay = createSession('relay');
		service.pinSession(local);
		service.applySortChanges('updated', new Map([[local.sessionId, 42]]), []);
		const state = () => ({
			local: { pinned: service.isSessionPinned(local), order: service.hasSortOverride(local.sessionId, 'updated') },
			relay: { pinned: service.isSessionPinned(relay), order: service.hasSortOverride(relay.sessionId, 'updated') },
		});

		sessionReplacedEmitter.fire({ from: local, to: relay });
		const handedOff = state();
		sessionReplacedEmitter.fire({ from: relay, to: local });

		assert.deepStrictEqual({ handedOff, handedBack: state(), order: service.getSortKey(local, 'updated') }, {
			handedOff: { local: { pinned: false, order: false }, relay: { pinned: true, order: true } },
			handedBack: { local: { pinned: true, order: true }, relay: { pinned: false, order: false } },
			order: 42,
		});
	});

	for (const listedFirst of [false, true]) {
		test(`an Inbox acknowledgement follows a session replaced by one with another ID, and back${listedFirst ? ', when the destination is listed first' : ''}`, () => {
			const updatedAt = new Date();
			const local = createSession('local', SessionStatus.Completed, { updatedAt });
			const relay = createSession('relay', SessionStatus.Completed, { updatedAt });
			const notify = (...notified: ISession[]) => attention.set(new Map(notified.map(session => [session.sessionId, {
				tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: [`${session.sessionId}:failingCI:o/r#1:head`], isHistoricalCompletion: false,
			}])), undefined);
			const handOff = (from: ISession, to: ISession) => {
				if (listedFirst) {
					// The destination's host lists the session, which the Inbox admits automatically, before the handoff adopts it.
					sessions = [from, to];
					notify(from, to);
					sessionsChangedEmitter.fire({ added: [to], removed: [], changed: [] });
				}
				sessions = [to];
				sessionReplacedEmitter.fire({ from, to });
				notify(to);
				sessionsChangedEmitter.fire({ added: [], removed: [from], changed: [to] });
			};
			const acknowledged = (session: ISession) => {
				const state = service.getInboxState(session);
				return state?.kind === 'done' ? state.notificationIds : state?.kind;
			};
			sessions = [local];
			notify(local);
			sessionsChangedEmitter.fire({ added: [local], removed: [], changed: [] });
			service.setInboxState([local], 'done');

			handOff(local, relay);
			const handedOff = acknowledged(relay);
			handOff(relay, local);

			assert.deepStrictEqual({ handedOff, handedBack: acknowledged(local) }, {
				handedOff: ['relay:failingCI:o/r#1:head'],
				handedBack: ['local:failingCI:o/r#1:head'],
			});
		});
	}

	test('migrates pin and manual order from a previous identity without reapplying later', () => {
		const previous = createSession('previous');
		service.pinSession(previous);
		service.applySortChanges('updated', new Map([[previous.sessionId, 42]]), []);
		const current: ISession = {
			...createSession('task'),
			previousIdentities: [{ sessionId: previous.sessionId, resource: previous.resource }],
		};
		sessions = [current];
		sessionsChangedEmitter.fire({ added: [current], removed: [], changed: [] });
		const migrated = { pinned: service.isSessionPinned(current), order: service.getSortKey(current, 'updated') };
		service.unpinSession(current);
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [current] });
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({
			migrated,
			restored: { pinned: service.isSessionPinned(current), order: service.getSortKey(current, 'updated') },
			oldOrder: service.hasSortOverride(previous.sessionId, 'updated'),
		}, { migrated: { pinned: true, order: 42 }, restored: { pinned: false, order: 42 }, oldOrder: false });
	});

	test('untitled sessions ignore the completed-state icon', () => {
		const completedStateIcon = Codicon.gitPullRequest;
		const readIcon = service.getStatusIcon(SessionStatus.Untitled, true, false, completedStateIcon);
		const unreadIcon = service.getStatusIcon(SessionStatus.Untitled, false, false, completedStateIcon);

		assert.deepStrictEqual({
			read: { id: readIcon.id, color: readIcon.color?.id },
			unread: { id: unreadIcon.id, color: unreadIcon.color?.id },
		}, {
			read: { id: Codicon.circleSmallFilled.id, color: 'agentSessionReadIndicator.foreground' },
			unread: { id: Codicon.circleFilled.id, color: 'textLink.foreground' },
		});
	});

	test('unread state takes precedence over the completed-state icon', () => {
		const completedStateIcon = Codicon.gitPullRequest;
		const unreadIcon = service.getStatusIcon(SessionStatus.Completed, false, false, completedStateIcon);
		const readIcon = service.getStatusIcon(SessionStatus.Completed, true, false, completedStateIcon);

		assert.deepStrictEqual({
			unread: { id: unreadIcon.id, color: unreadIcon.color?.id },
			read: { id: readIcon.id, color: readIcon.color?.id },
		}, {
			unread: { id: Codicon.circleFilled.id, color: 'textLink.foreground' },
			read: { id: Codicon.gitPullRequest.id, color: undefined },
		});
	});

	test('uses the report-question icon when a session needs attention', () => {
		const icon = service.getStatusIcon(SessionStatus.NeedsInput, true, false);

		assert.deepStrictEqual(
			{ id: icon.id, color: icon.color?.id },
			{ id: Codicon.reportQuestion.id, color: 'agentSessionNeedsInput.foreground' },
		);
	});

	// -- Inbox --

	test('historical unread completions only bypass the cutoff when modified within the last 7 days', () => runWithFakedTimers({ startTime: new Date(2026, 0, 1, 12).getTime() }, async () => {
		const cases = [
			{ id: 'yesterday-unread', updatedAt: new Date(2025, 11, 31, 23, 59, 59, 999), isRead: false, historical: true },
			{ id: 'seven-days-unread', updatedAt: new Date(new Date(2026, 0, 1, 12).getTime() - 7 * 24 * 60 * 60 * 1000), isRead: false, historical: true },
			{ id: 'over-seven-days-unread', updatedAt: new Date(new Date(2026, 0, 1, 12).getTime() - 7 * 24 * 60 * 60 * 1000 - 1), isRead: false, historical: true },
			{ id: 'today-unread', updatedAt: new Date(2026, 0, 1, 11), isRead: false, historical: true },
			{ id: 'today-read', updatedAt: new Date(2026, 0, 1, 11), isRead: true, historical: true },
			{ id: 'last-month-unread', updatedAt: new Date(2025, 11, 1, 11), isRead: false, historical: true },
			{ id: 'last-year-unread', updatedAt: new Date(2025, 0, 1, 11), isRead: false, historical: true },
			{ id: 'after-cutoff-yesterday', updatedAt: new Date(2025, 11, 31, 23), isRead: false, historical: false },
		];
		sessions.push(...cases.map(({ id, updatedAt, isRead }) => ({
			...createSession(id, SessionStatus.Completed, { updatedAt }),
			isRead: constObservable(isRead),
			lastTurnEnd: constObservable(new Date(2025, 11, 31)),
		})));
		attention.set(new Map(cases.map(({ id, historical }) => [id, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: historical,
		}])), undefined);
		assert.deepStrictEqual(sessions.map(session => [session.sessionId, service.getInboxState(session)?.kind]), [
			['yesterday-unread', undefined],
			['seven-days-unread', undefined],
			['over-seven-days-unread', 'done'],
			['today-unread', undefined],
			['today-read', 'done'],
			['last-month-unread', 'done'],
			['last-year-unread', 'done'],
			['after-cutoff-yesterday', undefined],
		]);
	}));

	test('historical unread completions remain in Inbox after reading and reload until dismissed', () => runWithFakedTimers({ startTime: new Date(2026, 0, 1, 12).getTime() }, async () => {
		const isRead = observableValue('historicalRead', false);
		const updatedAt = observableValue('historicalUpdatedAt', new Date(2025, 11, 1, 23));
		const session = { ...createSession('historical'), isRead, updatedAt };
		sessions.push(session);
		sessionsChangedEmitter.fire({ added: [session], removed: [], changed: [] });
		attention.set(new Map([[session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true,
		}]]), undefined);
		const states: (string | undefined)[] = [];
		const observer = disposables.add(autorun(reader => states.push(service.getInboxState(session, reader)?.kind)));
		updatedAt.set(new Date(2026, 0, 1, 11), undefined);
		isRead.set(true, undefined);
		observer.dispose();
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		const restored = service.getInboxState(session)?.kind;
		service.setInboxState([session], 'done');
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({ states, restored, dismissed: service.getInboxState(session)?.kind }, {
			states: ['done', undefined], restored: undefined, dismissed: 'done',
		});
	}));

	test('a malformed stored Inbox entry does not discard the other triage decisions', () => {
		storageService.store('sessionsListControl.inboxState', JSON.stringify([
			['held', { kind: 'hold' }],
			['broken', { kind: 'unknown' }],
			['alsoBroken'],
			['snoozed', { kind: 'snoozed', until: Date.now() + 60_000 }],
		]), StorageScope.PROFILE, StorageTarget.USER);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual(['held', 'broken', 'snoozed'].map(id => service.getInboxState(createSession(id))?.kind), ['hold', undefined, 'snoozed']);
	});

	test('explicit triage of historical unread completions survives reload', () => {
		sessions.push(...['dismissed', 'held', 'timed', 'untilActivity'].map(id => ({
			...createSession(id), isRead: constObservable(false),
		})));
		attention.set(new Map(sessions.map(session => [session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true,
		}])), undefined);
		const undoDismiss = service.setInboxState([sessions[0]], 'done');
		const dismissed = service.getInboxState(sessions[0])?.kind;
		undoDismiss();
		const undone = service.getInboxState(sessions[0])?.kind;
		service.setInboxState([sessions[0]], 'done');
		service.setInboxState([sessions[1]], 'hold');
		service.setInboxState([sessions[2]], Date.now() + 60_000);
		service.setInboxState([sessions[3]], 'untilActivity');
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({ dismissed, undone, restored: sessions.map(session => service.getInboxState(session)?.kind) }, {
			dismissed: 'done', undone: undefined, restored: ['done', 'hold', 'snoozed', 'untilActivity'],
		});
	});

	test('Inbox admission survives reading and notification resolution without overwriting explicit triage', () => {
		const isRead = observableValue('notificationRead', false);
		sessions = ['admitted', 'acknowledged', 'held'].map(id => ({
			...createSession(id, SessionStatus.Completed, { updatedAt: new Date(2025, 0, 1) }), isRead,
		}));
		sessionsChangedEmitter.fire({ added: sessions, removed: [], changed: [] });
		attention.set(new Map(sessions.map(session => [session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['review'], isHistoricalCompletion: false,
		}])), undefined);
		const visible = sessions.map(session => service.getInboxState(session)?.kind);
		service.setInboxState([sessions[1]], 'done');
		service.setInboxState([sessions[2]], 'hold');
		isRead.set(true, undefined);
		attention.set(new Map(sessions.map(session => [session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true,
		}])), undefined);
		const resolved = sessions.map(session => service.getInboxState(session)?.kind);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({ visible, resolved, restored: sessions.map(session => service.getInboxState(session)?.kind) }, {
			visible: [undefined, undefined, undefined], resolved: [undefined, 'done', 'hold'], restored: [undefined, 'done', 'hold'],
		});
	});

	test('Inbox admission survives reading while a historical completion is still loading', () => {
		const isRead = observableValue('loadingRead', false);
		const loading = observableValue('loading', true);
		const session = { ...createSession('loading'), isRead, loading };
		sessions = [session];
		sessionsChangedEmitter.fire({ added: sessions, removed: [], changed: [] });
		attention.set(new Map([[session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true,
		}]]), undefined);
		const visible = service.getInboxState(session)?.kind;
		isRead.set(true, undefined);
		const readWhileLoading = service.getInboxState(session)?.kind;
		loading.set(false, undefined);
		const loaded = service.getInboxState(session)?.kind;
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({ visible, readWhileLoading, loaded, restored: service.getInboxState(session)?.kind }, {
			visible: undefined, readWhileLoading: undefined, loaded: undefined, restored: undefined,
		});
	});

	for (const onStartup of [false, true]) {
		test(`migrates admitted Inbox history to its new identity ${onStartup ? 'on startup' : 'on catalog update'}`, () => {
			const isRead = observableValue('identityRead', false);
			const previous = { ...createSession('previous'), isRead };
			sessions = [previous];
			sessionsChangedEmitter.fire({ added: sessions, removed: [], changed: [] });
			const historical = { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true };
			attention.set(new Map([[previous.sessionId, historical]]), undefined);
			isRead.set(true, undefined);
			const current: ISession = { ...previous, sessionId: 'task', resource: URI.parse('session://task'), previousIdentities: [previous] };
			if (onStartup) {
				service.dispose();
			}
			sessions = [current];
			attention.set(new Map([[current.sessionId, historical]]), undefined);
			if (onStartup) {
				service = disposables.add(instantiationService.createInstance(SessionsListModelService));
			} else {
				sessionsChangedEmitter.fire({ added: [current], removed: [previous], changed: [] });
			}
			const migrated = service.getInboxState(current)?.kind;
			service.dispose();
			service = disposables.add(instantiationService.createInstance(SessionsListModelService));
			assert.deepStrictEqual({
				migrated, restored: service.getInboxState(current)?.kind,
				stored: JSON.parse(storageService.get('sessionsListControl.inboxState', StorageScope.PROFILE)!),
			}, { migrated: undefined, restored: undefined, stored: [['task', { kind: 'resumed' }]] });
		});
	}

	test('migrates Inbox triage before automatic admission and preserves destination decisions', () => {
		const previous = ['held', 'admitted'].map(id => createSession(id));
		service.setInboxState([previous[0]], 'hold');
		service.setInboxState([previous[1]], undefined);
		sessions = previous.map(session => ({
			...session, sessionId: `${session.sessionId}-task`, isRead: constObservable(false), previousIdentities: [session],
		}));
		service.setInboxState([sessions[1]], 'done');
		attention.set(new Map(sessions.map(session => [session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true,
		}])), undefined);
		sessionsChangedEmitter.fire({ added: sessions, removed: previous, changed: [] });
		const migrated = sessions.map(session => service.getInboxState(session)?.kind);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({ migrated, restored: sessions.map(session => service.getInboxState(session)?.kind) }, {
			migrated: ['hold', 'done'], restored: ['hold', 'done'],
		});
	});

	test('historical completions stay hidden unless explicitly acknowledged, while Return to Inbox persists and remains undoable', () => {
		const session = createSession('historical');
		sessions.push(session);
		attention.set(new Map([[session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true,
		}]]), undefined);
		const initial = service.getInboxState(session)?.kind;
		const section = () => getSessionInboxSection(session, service.getInboxState(session));
		const historicalSection = section();
		const undo = service.setInboxState([session], undefined);
		const resumed = service.getInboxState(session);
		undo();
		const undone = service.getInboxState(session)?.kind;
		service.setInboxState([session], 'done');
		const acknowledgedSection = section();
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		const restoredSection = section();
		service.setInboxState([session], undefined);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({ initial, historicalSection, acknowledgedSection, restoredSection, resumed, undone, restored: service.getInboxState(session), archived: session.isArchived.get() }, {
			historicalSection: SessionInboxSection.Done, acknowledgedSection: SessionInboxSection.Acknowledged, restoredSection: SessionInboxSection.Acknowledged,
			initial: 'done', resumed: undefined, undone: 'done', restored: undefined, archived: false,
		});
	});

	test('expired snoozes and new activity override historical Done across reload', () => runWithFakedTimers({}, async () => {
		sessions.push(...['timed', 'untilActivity', 'done', 'held'].map(id => createSession(id)));
		sessionsChangedEmitter.fire({ added: sessions, removed: [], changed: [] });
		attention.set(new Map(sessions.map(session => [session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: true,
		}])), undefined);
		service.setInboxState([sessions[0]], Date.now() + 100);
		service.setInboxState([sessions[1]], 'untilActivity');
		service.setInboxState([sessions[2]], 'done');
		service.setInboxState([sessions[3]], 'hold');
		for (const session of sessions.slice(1)) {
			(session.updatedAt as ISettableObservable<Date>).set(new Date(Date.now() + 1), undefined);
		}
		await timeout(101);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual(sessions.map(session => service.getInboxState(session)?.kind), [undefined, undefined, undefined, 'hold']);
	}));

	test('inbox acknowledgement is undoable, local, and ends on new activity', () => {
		const status = observableValue('inboxStatus', SessionStatus.Completed);
		const session = { ...createSession('triage'), status };
		sessions.push(session);
		sessionsChangedEmitter.fire({ added: [session], removed: [], changed: [] });
		const undo = service.setInboxState([session], 'done');
		const done = service.getInboxState(session)?.kind;
		undo();
		const undone = service.getInboxState(session);
		service.setInboxState([session], 'done');
		status.set(SessionStatus.InProgress, undefined);
		status.set(SessionStatus.Completed, undefined);
		assert.deepStrictEqual({ done, undone, afterActivity: service.getInboxState(session), archived: session.isArchived.get() }, {
			done: 'done', undone: undefined, afterActivity: undefined, archived: false,
		});
	});

	for (const action of ['done', 'untilActivity'] as const) {
		test(`${action} survives last-turn timestamp hydration and reload but ends on newer activity`, () => {
			const lastTurnEnd = observableValue<Date | undefined>('lastTurnEnd', undefined);
			const session = { ...createSession('triage', SessionStatus.Completed, { updatedAt: new Date(100) }), lastTurnEnd };
			sessions.push(session);
			service.setInboxState([session], action);
			lastTurnEnd.set(new Date(90), undefined);
			const hydrated = service.getInboxState(session)?.kind;
			service.dispose();
			service = disposables.add(instantiationService.createInstance(SessionsListModelService));
			const restored = service.getInboxState(session)?.kind;
			lastTurnEnd.set(new Date(100), undefined);
			const refined = service.getInboxState(session)?.kind;
			lastTurnEnd.set(new Date(101), undefined);
			assert.deepStrictEqual({ hydrated, restored, refined, afterActivity: service.getInboxState(session)?.kind }, {
				hydrated: action, restored: action, refined: action, afterActivity: undefined,
			});
		});
	}

	test('stored acknowledgement with an unresolved last-turn timestamp survives hydration', () => {
		const lastTurnEnd = observableValue<Date | undefined>('lastTurnEnd', new Date(90));
		const session = { ...createSession('triage', SessionStatus.Completed, { updatedAt: new Date(100) }), lastTurnEnd };
		sessions.push(session);
		storageService.store('sessionsListControl.inboxState', JSON.stringify([
			[session.sessionId, { kind: 'done', activity: `${SessionStatus.Completed}:100:0` }],
		]), StorageScope.PROFILE, StorageTarget.USER);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.strictEqual(service.getInboxState(session)?.kind, 'done');
	});

	test('inbox snooze persists across reload and expires without a catalog update', async () => {
		await runWithFakedTimers({}, async () => {
			const session = createSession('snoozed');
			sessions.push(session);
			service.pinSession(session);
			service.setInboxState([session], Date.now() + 100);
			service.dispose();
			service = disposables.add(instantiationService.createInstance(SessionsListModelService));
			const restored = service.getInboxState(session)?.kind;
			const changes: string[] = [];
			disposables.add(service.onDidChange(event => changes.push(...event.changes.filter(change => change.kind === SessionListModelChangeKind.Inbox).map(change => change.sessionId))));
			await timeout(101);
			assert.deepStrictEqual({ restored, expired: service.getInboxState(session), changes, pinned: service.isSessionPinned(session) }, {
				restored: 'snoozed', expired: undefined, changes: ['snoozed'], pinned: true,
			});
		});
	});

	test('until-activity snooze wakes on activity while timed snooze waits for its deadline', () => {
		const status = observableValue('inboxStatus', SessionStatus.Completed);
		const session = { ...createSession('snoozed'), status };
		sessions.push(session);
		sessionsChangedEmitter.fire({ added: [session], removed: [], changed: [] });
		service.setInboxState([session], 'untilActivity');
		status.set(SessionStatus.InProgress, undefined);
		const afterActivity = service.getInboxState(session);
		service.setInboxState([session], Date.now() + 60_000);
		status.set(SessionStatus.NeedsInput, undefined);
		assert.deepStrictEqual({ afterActivity, timed: service.getInboxState(session)?.kind }, { afterActivity: undefined, timed: 'snoozed' });
	});

	test('explicit hold survives new activity and reload until resumed', () => {
		const status = observableValue('holdStatus', SessionStatus.Completed);
		const session = { ...createSession('held'), status };
		sessions.push(session);
		sessionsChangedEmitter.fire({ added: [session], removed: [], changed: [] });
		service.setInboxState([session], 'hold');
		status.set(SessionStatus.NeedsInput, undefined);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		const restored = service.getInboxState(session);
		const undo = service.setInboxState([session], undefined);
		const resumed = service.getInboxState(session);
		undo();
		assert.deepStrictEqual({ restored, resumed, undone: service.getInboxState(session), archived: session.isArchived.get() }, {
			restored: { kind: 'hold' }, resumed: undefined, undone: { kind: 'hold' }, archived: false,
		});
	});

	test('new Inbox notifications wake acknowledgements but not explicit holds or timed snoozes', () => {
		sessions.push(...['done', 'untilActivity', 'timed', 'held'].map(id => createSession(id)));
		const setNotifications = (ids: readonly string[]) => attention.set(new Map(sessions.map(session => [session.sessionId, {
			tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ids, isHistoricalCompletion: false,
		}])), undefined);
		setNotifications(['ci:head']);
		service.setInboxState([sessions[0]], 'done');
		service.setInboxState([sessions[1]], 'untilActivity');
		service.setInboxState([sessions[2]], Date.now() + 60_000);
		service.setInboxState([sessions[3]], 'hold');
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		const states = () => sessions.map(session => service.getInboxState(session)?.kind);
		const restored = states();
		attention.set(new Map(), undefined);
		setNotifications([]);
		setNotifications(['ci:head']);
		const rehydrated = states();
		setNotifications(['ci:head', 'review:new']);
		assert.deepStrictEqual({ restored, rehydrated, afterReview: states() }, {
			restored: ['done', 'untilActivity', 'snoozed', 'hold'],
			rehydrated: ['done', 'untilActivity', 'snoozed', 'hold'],
			afterReview: [undefined, undefined, 'snoozed', 'hold'],
		});
	});

	test('inbox state survives catalog eviction but not definitive deletion', () => {
		const session = createSession('triage');
		sessions.push(session);
		service.setInboxState([session], 'done');
		sessions = [];
		sessionsChangedEmitter.fire({ added: [], removed: [session], changed: [] });
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		const evicted = service.getInboxState(session)?.kind;
		sessionDeletedEmitter.fire(session);
		assert.deepStrictEqual({ evicted, deleted: service.getInboxState(session) }, { evicted: 'done', deleted: undefined });
	});

	test('bulk inbox undo preserves later decisions and restores different prior states', () => {
		const first = createSession('first');
		const second = createSession('second');
		sessions.push(first, second);
		service.setInboxState([first], 'done');
		const undo = service.setInboxState([first, second], 'untilActivity');
		service.setInboxState([second], 'done');
		undo();
		assert.deepStrictEqual(sessions.map(session => service.getInboxState(session)?.kind), ['done', 'done']);
	});

	test('undoing overlapping snoozes with different deadlines latest first, as one notice does, restores each session as it was before both', () => {
		const first = createSession('first');
		const second = createSession('second');
		const third = createSession('third');
		sessions.push(first, second, third);
		service.setInboxState([third], 'hold');
		const undoEarlier = service.setInboxState([first, second], Date.now() + 60_000);
		const undoLater = service.setInboxState([first, second, third], Date.now() + 120_000);
		undoLater();
		undoEarlier();
		assert.deepStrictEqual(sessions.map(session => service.getInboxState(session)?.kind), [undefined, undefined, 'hold']);
	});

	test('rejects invalid inbox deadlines without changing existing state', () => {
		const session = createSession('triage');
		service.setInboxState([session], 'done');
		for (const deadline of [NaN, Infinity, Date.now() - 1]) {
			assert.throws(() => service.setInboxState([session], deadline), /future/);
		}
		assert.strictEqual(service.getInboxState(session)?.kind, 'done');
	});

	test('undoing Return to Inbox does not override a later return or definitive deletion', () => {
		const first = createSession('first');
		const second = createSession('second');
		sessions.push(first, second);
		service.setInboxState(sessions, 'done');
		const undo = service.setInboxState(sessions, undefined);
		service.setInboxState([first], 'done');
		service.setInboxState([first], undefined);
		sessionDeletedEmitter.fire(second);
		undo();
		assert.deepStrictEqual(sessions.map(session => service.getInboxState(session)), [undefined, undefined]);
	});

	// -- Pinning --

	test('pinSession marks session as pinned', () => {
		const session = createSession('s1');
		assert.strictEqual(service.isSessionPinned(session), false);

		service.pinSession(session);

		assert.strictEqual(service.isSessionPinned(session), true);
	});

	test('a legacy cloud pin stays local until unpinned and pinned again', async () => {
		const local = createSession('task');
		service.pinSession(local);
		const pinnedAt = observableValue<number | undefined>('server pin time', undefined);
		const session = { ...local, pinnedAt };
		sessions = [session];
		sessionsChangedEmitter.fire({ added: [session], removed: [], changed: [] });
		const calls: boolean[] = [];
		instantiationService.get(ISessionsManagementService).setSessionPinned = async (target, pinned) => {
			assert.strictEqual(target, session);
			calls.push(pinned);
			pinnedAt.set(pinned ? 1000 : undefined, undefined);
		};
		const states = [service.isSessionPinned(session)];
		await service.pinSession(session);
		await service.unpinSession(session);
		states.push(service.isSessionPinned(session));
		await service.pinSession(session);
		states.push(service.isSessionPinned(session));
		await service.unpinSessions([session]);
		states.push(service.isSessionPinned(session));
		assert.deepStrictEqual({ states, calls }, { states: [true, false, true, false], calls: [true, false] });
	});

	test('overlapping pins retire the local copy, even across a restart and an identity change', () => {
		const previous = createSession('old-task');
		const local = createSession('device-only');
		service.pinSession(previous);
		service.pinSession(local);
		const pinnedAt = observableValue<number | undefined>('server pin time', 1000);
		const shared = { ...createSession('task'), pinnedAt, previousIdentities: [{ sessionId: previous.sessionId, resource: previous.resource }] };
		sessions = [shared, local];
		sessionsChangedEmitter.fire({ added: [shared], removed: [], changed: [] });
		service.dispose();
		pinnedAt.set(undefined, undefined); // Unpinned elsewhere while VS Code was closed.
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual(sessions.map(session => service.isSessionPinned(session)), [false, true]);
	});

	test('a legacy cloud pin is discarded only after archive is confirmed', () => {
		const local = createSession('task');
		service.pinSession(local);
		const isArchived = observableValue('archived', true);
		const archivePending = observableValue('pending', true);
		const session = { ...local, pinnedAt: constObservable(undefined), isArchived, archivePending };
		sessions = [session];
		const refresh = () => sessionsChangedEmitter.fire({ added: [], changed: [session], removed: [] });
		refresh();
		const pending = service.isSessionPinned(session);
		archivePending.set(false, undefined);
		refresh();
		isArchived.set(false, undefined);
		refresh();
		assert.deepStrictEqual({ pending, restored: service.isSessionPinned(session) }, { pending: true, restored: false });
	});

	test('unpinSession marks session as not pinned', () => {
		const session = createSession('s1');
		service.pinSession(session);

		service.unpinSession(session);

		assert.strictEqual(service.isSessionPinned(session), false);
	});

	test('pinSession is idempotent and fires onDidChange only once', () => {
		const session = createSession('s1');
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		service.pinSession(session);
		service.pinSession(session);

		assert.strictEqual(changeCount, 1);
	});

	test('unpinSession does not fire when not pinned', () => {
		const session = createSession('s1');
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		service.unpinSession(session);

		assert.strictEqual(changeCount, 0);
	});

	test('pinning one session does not affect another', () => {
		const s1 = createSession('s1');
		const s2 = createSession('s2');

		service.pinSession(s1);

		assert.strictEqual(service.isSessionPinned(s1), true);
		assert.strictEqual(service.isSessionPinned(s2), false);
	});

	test('unpinSessions unpins multiple sessions and fires once', () => {
		const s1 = createSession('s1');
		const s2 = createSession('s2');
		const s3 = createSession('s3');
		service.pinSession(s1);
		service.pinSession(s2);
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		service.unpinSessions([s1, s2, s3]);

		assert.deepStrictEqual(
			[service.isSessionPinned(s1), service.isSessionPinned(s2), changeCount],
			[false, false, 1]
		);
	});

	test('unpinSessions does not fire when none are pinned', () => {
		const s1 = createSession('s1');
		const s2 = createSession('s2');
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		service.unpinSessions([s1, s2]);

		assert.strictEqual(changeCount, 0);
	});

	test('pinned headers keep their pin order and survive reload', () => {
		service.pinSection('group:a');
		service.pinSection('workspace:vscode');
		service.pinSection('group:a');
		service.pinSection('group:b');
		service.unpinSection('workspace:vscode');
		const reloaded = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.deepStrictEqual({ current: service.pinnedSectionIds.get(), reloaded: reloaded.pinnedSectionIds.get() }, {
			current: ['group:a', 'group:b'],
			reloaded: ['group:a', 'group:b'],
		});
	});

	test('header pins from another window of the profile are kept when pinning more', () => {
		service.pinSection('group:a');
		storageService.store('sessionsListControl.pinnedSections', JSON.stringify(['group:a', 'group:b']), StorageScope.PROFILE, StorageTarget.USER, true);
		service.pinSection('group:c');
		const reloaded = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.deepStrictEqual({ current: service.pinnedSectionIds.get(), reloaded: reloaded.pinnedSectionIds.get() }, {
			current: ['group:a', 'group:b', 'group:c'],
			reloaded: ['group:a', 'group:b', 'group:c'],
		});
	});

	// -- Automation sessions --

	test('scheduled chats bypass automation reply gating and retain their normal listing after reload', () => {
		const scheduled: ISession = { ...createSession('scheduled', SessionStatus.InProgress, { isAutomation: true }), isScheduledChat: constObservable(true) };
		const automation = createSession('recurring', SessionStatus.InProgress, { isAutomation: true });
		const listed = () => [scheduled, automation].filter(session => service.isSessionListed(session)).map(session => session.sessionId);
		const before = listed();
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({ before, after: listed() }, { before: ['scheduled'], after: ['scheduled'] });
	});

	test('explicitly hiding a scheduled chat survives reload and overrides default listing', () => {
		const scheduled: ISession = { ...createSession('scheduled', SessionStatus.Completed, { isAutomation: true }), isScheduledChat: constObservable(true) };
		service.hideAutomationSessions([scheduled]);
		const hidden = service.isSessionListed(scheduled);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		const restored = service.isSessionListed(scheduled);
		service.showAutomationSessions([scheduled]);
		assert.deepStrictEqual({ hidden, restored, shown: service.isSessionListed(scheduled) }, { hidden: false, restored: false, shown: true });
	});

	test('lists automation sessions only while they are shown and persists the shown state', () => {
		const automation = createSession('automation', SessionStatus.Completed, { isAutomation: true });
		const otherAutomation = createSession('other-automation', SessionStatus.Completed, { isAutomation: true });
		const regular = createSession('regular');
		const events: ISessionListModelChangeEvent[] = [];
		disposables.add(service.onDidChange(e => events.push(e)));
		const listed = () => [automation, otherAutomation, regular].filter(session => service.isSessionListed(session)).map(session => session.sessionId);
		const stored = () => storageService.get('sessionsListControl.shownAutomationSessions', StorageScope.PROFILE);

		const initial = listed();
		service.showAutomationSessions([automation, automation]);
		service.showAutomationSessions([automation]);
		const shown = { listed: listed(), stored: stored() };
		service.hideAutomationSessions([automation, otherAutomation]);

		assert.deepStrictEqual({ initial, shown, hidden: { listed: listed(), stored: stored() }, events }, {
			initial: ['regular'],
			shown: { listed: ['automation', 'regular'], stored: JSON.stringify(['automation']) },
			hidden: { listed: ['regular'], stored: undefined },
			events: [
				{ changes: [{ sessionId: 'automation', kind: SessionListModelChangeKind.AutomationListing }] },
				{
					changes: [
						{ sessionId: 'automation', kind: SessionListModelChangeKind.AutomationListing },
						{ sessionId: 'other-automation', kind: SessionListModelChangeKind.AutomationListing },
					]
				},
			],
		});
	});

	test('tracks automation provenance and the shown state through the reader', () => {
		const isAutomation = observableValue('isAutomation', false);
		const session: ISession = { ...createSession('session'), isAutomation };
		const states: boolean[] = [];
		disposables.add(autorun(reader => { states.push(service.isSessionListed(session, reader)); }));

		isAutomation.set(true, undefined);
		service.showAutomationSessions([session]);
		service.hideAutomationSessions([session]);

		assert.deepStrictEqual(states, [true, false, true, false]);
	});

	test('keeps a shown automation session across eviction and reconstruction until it is deleted', () => {
		const automation = createSession('automation', SessionStatus.Completed, { isAutomation: true });
		service.showAutomationSessions([automation]);
		sessionsChangedEmitter.fire({ added: [], removed: [automation], changed: [] });
		const afterEviction = service.isSessionListed(automation);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		const afterReconstruction = service.isSessionListed(automation);
		const events: ISessionListModelChangeEvent[] = [];
		disposables.add(service.onDidChange(e => events.push(e)));

		sessionDeletedEmitter.fire(automation);

		assert.deepStrictEqual({
			afterEviction,
			afterReconstruction,
			afterDeletion: service.isSessionListed(automation),
			stored: storageService.get('sessionsListControl.shownAutomationSessions', StorageScope.PROFILE),
			events,
		}, {
			afterEviction: true,
			afterReconstruction: true,
			afterDeletion: false,
			stored: undefined,
			events: [{ changes: [{ sessionId: 'automation', kind: SessionListModelChangeKind.AutomationListing }] }],
		});
	});

	test('lists every automation session the user did not hide when the setting is always', () => {
		const automation = createSession('automation', SessionStatus.Completed, { isAutomation: true });
		sessions = [automation, createSession('regular')];
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const setMode = (mode: AutomationSessionsListMode) => {
			configurationService.setUserConfiguration(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, mode);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: key => key === SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING,
				affectedKeys: new Set([SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING]),
				change: { keys: [SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING], overrides: [] },
				source: ConfigurationTarget.USER,
			});
		};
		const events: ISessionListModelChangeEvent[] = [];
		disposables.add(service.onDidChange(e => events.push(e)));
		const listed: boolean[] = [service.isSessionListed(automation)];

		setMode(AutomationSessionsListMode.Always);
		listed.push(service.isSessionListed(automation));
		service.hideAutomationSessions([automation]);
		listed.push(service.isSessionListed(automation));
		setMode(AutomationSessionsListMode.Never);
		listed.push(service.isSessionListed(automation));
		service.showAutomationSessions([automation]);
		listed.push(service.isSessionListed(automation));
		setMode(AutomationSessionsListMode.Always);
		listed.push(service.isSessionListed(automation));

		const change = { changes: [{ sessionId: 'automation', kind: SessionListModelChangeKind.AutomationListing }] };
		assert.deepStrictEqual({ listed, events }, {
			listed: [false, true, false, false, true, true],
			events: [change, change, change],
		});
	});

	test('a message does not show an automation session the user hid, across reloads, until the user shows it again', () => {
		const automation = createSession('automation', SessionStatus.Completed, { isAutomation: true });
		const reload = () => {
			service.dispose();
			service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		};
		const stored = () => storageService.get('sessionsListControl.hiddenAutomationSessions', StorageScope.PROFILE);

		service.showRepliedAutomationSession(automation);
		const afterReply = service.isSessionListed(automation);
		service.hideAutomationSessions([automation]);
		reload();
		service.showRepliedAutomationSession(automation);
		const afterHiddenReply = { listed: service.isSessionListed(automation), stored: stored() };
		service.showAutomationSessions([automation]);
		service.hideAutomationSessions([automation]);
		service.showAutomationSessions([automation]);
		reload();
		const afterExplicitShow = { listed: service.isSessionListed(automation), stored: stored() };
		service.hideAutomationSessions([automation]);
		sessionDeletedEmitter.fire(automation);

		assert.deepStrictEqual({ afterReply, afterHiddenReply, afterExplicitShow, afterDeletion: stored() }, {
			afterReply: true,
			afterHiddenReply: { listed: false, stored: JSON.stringify(['automation']) },
			afterExplicitShow: { listed: true, stored: undefined },
			afterDeletion: undefined,
		});
	});

	test('provisionally hidden sessions are not listed until every hold on them is released', () => {
		const session = createSession('session');
		const automation = createSession('automation', SessionStatus.Completed, { isAutomation: true });
		service.showAutomationSessions([automation]);
		const changes: string[] = [];
		disposables.add(service.onDidChange(event => changes.push(...event.changes.map(change => `${change.kind} ${change.sessionId}`))));
		const listed = () => [session, automation].filter(candidate => service.isSessionListed(candidate)).map(candidate => candidate.sessionId);
		const first = service.hideSessionsProvisionally([session, automation]);
		const second = service.hideSessionsProvisionally([session]);
		const whileHeld = listed();
		first.dispose();
		const afterFirst = listed();
		second.dispose();
		second.dispose();

		assert.deepStrictEqual({ whileHeld, afterFirst, released: listed(), changes }, {
			whileHeld: [],
			afterFirst: ['automation'],
			released: ['session', 'automation'],
			changes: [
				'provisionallyHidden session', 'provisionallyHidden automation',
				'provisionallyHidden automation',
				'provisionallyHidden session',
			],
		});
	});

	test('undoing a hide lists each automation session as it was before: explicitly shown, by the setting, or still hidden', () => {
		const [shown, bySetting, alreadyHidden] = ['shown', 'bySetting', 'alreadyHidden'].map(id => createSession(id, SessionStatus.Completed, { isAutomation: true }));
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		configurationService.setUserConfiguration(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, AutomationSessionsListMode.Always);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING,
			affectedKeys: new Set([SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING]),
			change: { keys: [SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING], overrides: [] },
			source: ConfigurationTarget.USER,
		});
		const state = () => ({
			listed: [shown, bySetting, alreadyHidden].filter(session => service.isSessionListed(session)).map(session => session.sessionId),
			shown: storageService.get('sessionsListControl.shownAutomationSessions', StorageScope.PROFILE),
			hidden: storageService.get('sessionsListControl.hiddenAutomationSessions', StorageScope.PROFILE),
		});
		service.showAutomationSessions([shown]);
		service.hideAutomationSessions([alreadyHidden]);
		const before = state();
		const undo = service.hideAutomationSessions([shown, bySetting, alreadyHidden]);
		const hidden = state();
		undo();

		assert.deepStrictEqual({ hidden, undone: state() }, {
			hidden: { listed: [], shown: undefined, hidden: JSON.stringify(['alreadyHidden', 'shown', 'bySetting']) },
			undone: before,
		});
	});

	test('each listing mode keeps explicit choices', () => {
		const hidden = createSession('hidden', SessionStatus.Completed, { isAutomation: true });
		const shown = createSession('shown', SessionStatus.Completed, { isAutomation: true });
		const policy = createSession('policy', SessionStatus.Completed, { isAutomation: true });
		const replied = createSession('replied', SessionStatus.Completed, { isAutomation: true });
		const regular = createSession('regular');
		sessions = [hidden, shown, policy, replied, regular];
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const setMode = (mode: AutomationSessionsListMode) => {
			configurationService.setUserConfiguration(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, mode);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: key => key === SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING,
				affectedKeys: new Set([SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING]),
				change: { keys: [SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING], overrides: [] },
				source: ConfigurationTarget.USER,
			});
		};
		const listed = () => sessions
			.filter(session => service.isSessionListed(session))
			.map(session => session.sessionId);
		service.hideAutomationSessions([hidden]);
		service.showAutomationSessions([shown]);
		service.showRepliedAutomationSession(replied);

		setMode(AutomationSessionsListMode.Never);
		const never = listed();
		setMode(AutomationSessionsListMode.AfterReply);
		const afterReply = listed();
		setMode(AutomationSessionsListMode.Always);
		const always = listed();
		const stored = {
			shown: storageService.get('sessionsListControl.shownAutomationSessions', StorageScope.PROFILE),
			hidden: storageService.get('sessionsListControl.hiddenAutomationSessions', StorageScope.PROFILE),
		};

		assert.deepStrictEqual({ never, afterReply, always, stored }, {
			never: ['shown', 'replied', 'regular'],
			afterReply: ['shown', 'replied', 'regular'],
			always: ['shown', 'policy', 'replied', 'regular'],
			stored: {
				shown: JSON.stringify(['shown', 'replied']),
				hidden: JSON.stringify(['hidden']),
			},
		});
	});

	// -- Sessions whose canvas is in the sidebar --

	test('leaves a session started from the Canvases section out of the list before it is listed, through its replacement and reloads, until the user replies', () => {
		const draft = createSession('draft');
		const committed = createSession('committed');
		const changes: string[] = [];
		const observe = () => disposables.add(service.onDidChange(event => changes.push(...event.changes.map(change => `${change.kind} ${change.sessionId}`))));
		observe();

		service.hideCanvasSessionById(draft.sessionId);
		const beforeListed = service.isSessionListed(draft);
		sessionReplacedEmitter.fire({ from: draft, to: committed });
		const replaced = { draft: service.isSessionListed(draft), committed: service.isSessionListed(committed) };
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		observe();
		const reloaded = service.isSessionListed(committed);
		service.showRepliedCanvasSession(committed);

		assert.deepStrictEqual({
			beforeListed, replaced, reloaded,
			replied: service.isSessionListed(committed),
			stored: storageService.get('sessionsListControl.hiddenCanvasSessions', StorageScope.PROFILE),
			changes,
		}, {
			beforeListed: false,
			replaced: { draft: true, committed: false },
			reloaded: false,
			replied: true,
			stored: undefined,
			changes: [`${SessionListModelChangeKind.CanvasListing} draft`, `${SessionListModelChangeKind.CanvasListing} committed`],
		});
	});

	test('a message does not list a session the user hid while its canvas is in the sidebar, and undoing a hide restores each session except those changed since', () => {
		const [byDefault, listed, hidden, shownSince] = ['byDefault', 'listed', 'hidden', 'shownSince'].map(id => createSession(id));
		const sessions = [byDefault, listed, hidden, shownSince];
		const state = () => sessions.filter(session => service.isSessionListed(session)).map(session => session.sessionId);
		service.hideCanvasSessionById(byDefault.sessionId);
		service.hideCanvasSessions([hidden, shownSince]);
		const before = state();

		const undo = service.hideCanvasSessions(sessions);
		const afterHide = state();
		service.showRepliedCanvasSession(byDefault);
		service.showCanvasSessions([shownSince]);
		const afterReply = state();
		undo();
		const undone = { listed: state(), stored: storageService.get('sessionsListControl.hiddenCanvasSessions', StorageScope.PROFILE) };
		service.showRepliedCanvasSession(byDefault);

		assert.deepStrictEqual({ before, afterHide, afterReply, undone, repliedAfterUndo: state() }, {
			before: ['listed'],
			afterHide: [],
			afterReply: ['shownSince'],
			undone: { listed: ['listed', 'shownSince'], stored: JSON.stringify([['byDefault', 'default'], ['hidden', 'explicit']]) },
			repliedAfterUndo: ['byDefault', 'listed', 'shownSince'],
		});
	});

	test('lists automation sessions by their own rules, skips malformed stored entries, and forgets a hidden session once it is deleted', () => {
		const automation = createSession('automation', SessionStatus.Completed, { isAutomation: true });
		const [kept, deleted] = ['kept', 'deleted'].map(id => createSession(id));
		storageService.store('sessionsListControl.hiddenCanvasSessions', JSON.stringify([['kept', 'default'], ['deleted', 'explicit'], ['automation', 'explicit'], ['bogus', 'unknown'], [1, 'default'], 'malformed']), StorageScope.PROFILE, StorageTarget.USER);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));
		service.showAutomationSessions([automation]);
		const listed = () => [automation, kept, deleted].filter(session => service.isSessionListed(session)).map(session => session.sessionId);
		const loaded = listed();
		const events: ISessionListModelChangeEvent[] = [];
		disposables.add(service.onDidChange(e => events.push(e)));

		sessionDeletedEmitter.fire(deleted);

		assert.deepStrictEqual({ loaded, events, stored: storageService.get('sessionsListControl.hiddenCanvasSessions', StorageScope.PROFILE) }, {
			loaded: ['automation'],
			events: [{ changes: [{ sessionId: 'deleted', kind: SessionListModelChangeKind.CanvasListing }] }],
			stored: JSON.stringify([['kept', 'default'], ['automation', 'explicit']]),
		});
	});

	test('suspends canvas-session hiding while canvases are disabled, preserving stored reasons and notifying consumers', () => {
		const [byDefault, explicit, listed] = ['byDefault', 'explicit', 'listed'].map(id => createSession(id));
		sessions = [byDefault, explicit, listed];
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const setCanvasesEnabled = (enabled: boolean) => {
			configurationService.setUserConfiguration(CanvasesEnabledSettingId, enabled);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: key => key === CanvasesEnabledSettingId,
				affectedKeys: new Set([CanvasesEnabledSettingId]),
				change: { keys: [CanvasesEnabledSettingId], overrides: [] },
				source: ConfigurationTarget.USER,
			});
		};
		service.hideCanvasSessionById(byDefault.sessionId);
		service.hideCanvasSessions([explicit]);
		const changes: string[] = [];
		disposables.add(service.onDidChange(e => changes.push(...e.changes.map(c => `${c.kind} ${c.sessionId}`))));
		const listedIds = () => sessions.filter(session => service.isSessionListed(session)).map(session => session.sessionId);

		setCanvasesEnabled(false);
		const whileDisabled = {
			listed: listedIds(),
			stored: storageService.get('sessionsListControl.hiddenCanvasSessions', StorageScope.PROFILE),
		};
		setCanvasesEnabled(true);

		assert.deepStrictEqual({ whileDisabled, afterReenable: listedIds(), changes }, {
			whileDisabled: {
				listed: ['byDefault', 'explicit', 'listed'],
				stored: JSON.stringify([['byDefault', 'default'], ['explicit', 'explicit']]),
			},
			afterReenable: ['listed'],
			changes: [
				`${SessionListModelChangeKind.CanvasListing} byDefault`,
				`${SessionListModelChangeKind.CanvasListing} explicit`,
				`${SessionListModelChangeKind.CanvasListing} byDefault`,
				`${SessionListModelChangeKind.CanvasListing} explicit`,
			],
		});
	});

	test('undoing a hide follows session identity replacement and stores hidden canvas sessions as machine state', () => {
		const original = createSession('original');
		const replacement = createSession('replacement');
		const defaultOrig = createSession('defaultOrig');
		const defaultReplacement = createSession('defaultReplacement');
		service.hideCanvasSessionById(defaultOrig.sessionId);

		const undo = service.hideCanvasSessions([original, defaultOrig]);
		sessionReplacedEmitter.fire({ from: original, to: replacement });
		sessionReplacedEmitter.fire({ from: defaultOrig, to: defaultReplacement });
		const storedAsMachine = storageService.keys(StorageScope.PROFILE, StorageTarget.MACHINE).includes('sessionsListControl.hiddenCanvasSessions');
		const storedAsUser = storageService.keys(StorageScope.PROFILE, StorageTarget.USER).includes('sessionsListControl.hiddenCanvasSessions');
		const beforeUndo = { replacement: service.isSessionListed(replacement), defaultReplacement: service.isSessionListed(defaultReplacement) };
		undo();
		const afterUndo = { replacement: service.isSessionListed(replacement), defaultReplacement: service.isSessionListed(defaultReplacement) };
		service.showRepliedCanvasSession(defaultReplacement);

		assert.deepStrictEqual({ beforeUndo, afterUndo, afterReply: service.isSessionListed(defaultReplacement), storedAsMachine, storedAsUser }, {
			beforeUndo: { replacement: false, defaultReplacement: false },
			afterUndo: { replacement: true, defaultReplacement: false },
			afterReply: true,
			storedAsMachine: true,
			storedAsUser: false,
		});
	});

	// -- onDidChange --

	test('onDidChange includes changes array with sessionId and kind', () => {
		const session = createSession('s1');
		const events: ISessionListModelChangeEvent[] = [];
		disposables.add(service.onDidChange(e => events.push(e)));

		service.pinSession(session);
		service.unpinSession(session);

		assert.deepStrictEqual(events, [
			{ changes: [{ sessionId: 's1', kind: SessionListModelChangeKind.Pinned }] },
			{ changes: [{ sessionId: 's1', kind: SessionListModelChangeKind.Pinned }] },
		]);
	});

	test('places a created session after its creator once and preserves later user ordering', () => {
		const creator = createSession('creator', SessionStatus.Completed, {
			createdAt: new Date('2024-06-03'),
			updatedAt: new Date('2024-06-03'),
		});
		const next = createSession('next', SessionStatus.Completed, {
			createdAt: new Date('2024-06-01'),
			updatedAt: new Date('2024-06-01'),
		});
		const createdSession = createSession('created', SessionStatus.Completed, {
			createdAt: new Date('2024-06-04'),
			updatedAt: new Date('2024-06-04'),
			createdBySession: creator.resource,
		});
		sessions = [createdSession, creator, next];

		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		const initialCreatedKey = service.getSortKey(createdSession, 'created');
		const initialUpdatedKey = service.getSortKey(createdSession, 'updated');
		service.applySortChanges('created', new Map([[createdSession.sessionId, creator.createdAt.getTime() + 60_000]]), []);
		sessionsChangedEmitter.fire({ added: [], removed: [createdSession], changed: [] });
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		assert.deepStrictEqual({
			initialCreatedBetweenCreatorAndNext: creator.createdAt.getTime() > initialCreatedKey && initialCreatedKey > next.createdAt.getTime(),
			initialUpdatedBetweenCreatorAndNext: creator.updatedAt.get().getTime() > initialUpdatedKey && initialUpdatedKey > next.updatedAt.get().getTime(),
			createdAfterUserReorderAndReadd: service.getSortKey(createdSession, 'created'),
		}, {
			initialCreatedBetweenCreatorAndNext: true,
			initialUpdatedBetweenCreatorAndNext: true,
			createdAfterUserReorderAndReadd: creator.createdAt.getTime() + 60_000,
		});
	});

	test('batches default sort placement and is idempotent', () => {
		const creator = createSession('creator', SessionStatus.Completed, { createdAt: new Date('2024-06-03') });
		const createdSession = createSession('created', SessionStatus.Completed, {
			createdAt: new Date('2024-06-04'),
			createdBySession: creator.resource,
		});
		sessions = [createdSession, creator];
		const events: ISessionListModelChangeEvent[] = [];
		disposables.add(service.onDidChange(event => events.push(event)));

		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [createdSession] });

		assert.deepStrictEqual(events, [{
			changes: [{ sessionId: createdSession.sessionId, kind: SessionListModelChangeKind.Sort }],
		}]);
	});

	test('updated default placement expires when the created session becomes more recent', () => {
		const updatedAt = observableValue('created-updatedAt', new Date('2024-06-04'));
		const creator = createSession('creator', SessionStatus.Completed, {
			updatedAt: new Date('2024-06-03'),
		});
		const next = createSession('next', SessionStatus.Completed, {
			updatedAt: new Date('2024-06-01'),
		});
		const createdSession: ISession = {
			...createSession('created', SessionStatus.Completed, { createdBySession: creator.resource }),
			updatedAt,
		};
		sessions = [createdSession, creator, next];
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		updatedAt.set(new Date('2024-06-05'), undefined);
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [createdSession] });
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.deepStrictEqual({
			hasOverride: service.hasSortOverride(createdSession.sessionId, 'updated'),
			sortKey: service.getSortKey(createdSession, 'updated'),
		}, {
			hasOverride: false,
			sortKey: new Date('2024-06-05').getTime(),
		});
	});

	test('places a created session when creation metadata arrives after add', () => {
		const creator = createSession('creator', SessionStatus.Completed, { createdAt: new Date('2024-06-03') });
		const next = createSession('next', SessionStatus.Completed, { createdAt: new Date('2024-06-01') });
		const createdBySession = observableValue<{ readonly session: URI } | undefined>('createdBySession', undefined);
		const createdSession: ISession = { ...createSession('created', SessionStatus.Completed, { createdAt: new Date('2024-06-04') }), createdBySession };
		sessions = [createdSession, creator, next];

		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		createdBySession.set({ session: creator.resource }, undefined);
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [createdSession] });

		const createdSessionKey = service.getSortKey(createdSession, 'created');
		assert.strictEqual(creator.createdAt.getTime() > createdSessionKey && createdSessionKey > next.createdAt.getTime(), true);
	});

	test('places created sessions that predate service construction', () => {
		const creator = createSession('creator', SessionStatus.Completed, { createdAt: new Date('2024-06-03') });
		const next = createSession('next', SessionStatus.Completed, { createdAt: new Date('2024-06-01') });
		const createdSession = createSession('created', SessionStatus.Completed, {
			createdAt: new Date('2024-06-04'),
			createdBySession: creator.resource,
		});
		sessions = [createdSession, creator, next];
		service.dispose();

		service = disposables.add(instantiationService.createInstance(SessionsListModelService));

		const createdSessionKey = service.getSortKey(createdSession, 'created');
		assert.strictEqual(creator.createdAt.getTime() > createdSessionKey && createdSessionKey > next.createdAt.getTime(), true);
	});

	test('places a created session when its creator arrives later', () => {
		const creator = createSession('creator', SessionStatus.Completed, { createdAt: new Date('2024-06-03') });
		const next = createSession('next', SessionStatus.Completed, { createdAt: new Date('2024-06-01') });
		const createdSession = createSession('created', SessionStatus.Completed, {
			createdAt: new Date('2024-06-04'),
			createdBySession: creator.resource,
		});
		sessions = [createdSession, next];
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		sessions = [createdSession, creator, next];
		sessionsChangedEmitter.fire({ added: [creator], removed: [], changed: [] });

		const createdSessionKey = service.getSortKey(createdSession, 'created');
		assert.strictEqual(creator.createdAt.getTime() > createdSessionKey && createdSessionKey > next.createdAt.getTime(), true);
	});

	test('initializes reversed creation chains creator-first', () => {
		const root = createSession('root', SessionStatus.Completed, { createdAt: new Date('2024-06-03') });
		const child = createSession('child', SessionStatus.Completed, {
			createdAt: new Date('2024-06-04'),
			createdBySession: root.resource,
		});
		const grandchild = createSession('grandchild', SessionStatus.Completed, {
			createdAt: new Date('2024-06-05'),
			createdBySession: child.resource,
		});
		sessions = [grandchild, child, root];
		service.dispose();

		service = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.strictEqual(
			service.getSortKey(root, 'created') > service.getSortKey(child, 'created')
			&& service.getSortKey(child, 'created') > service.getSortKey(grandchild, 'created'),
			true,
		);
	});

	test('does not create overrides for cyclic creation provenance', () => {
		const firstCreatedBy = observableValue<{ readonly session: URI } | undefined>('firstCreatedBy', undefined);
		const secondCreatedBy = observableValue<{ readonly session: URI } | undefined>('secondCreatedBy', undefined);
		const first: ISession = { ...createSession('first'), createdBySession: firstCreatedBy };
		const second: ISession = { ...createSession('second'), createdBySession: secondCreatedBy };
		firstCreatedBy.set({ session: second.resource }, undefined);
		secondCreatedBy.set({ session: first.resource }, undefined);
		sessions = [first, second];
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		sessionsChangedEmitter.fire({ added: [first, second], removed: [], changed: [] });

		assert.deepStrictEqual({
			firstCreated: service.hasSortOverride(first.sessionId, 'created'),
			firstUpdated: service.hasSortOverride(first.sessionId, 'updated'),
			secondCreated: service.hasSortOverride(second.sessionId, 'created'),
			secondUpdated: service.hasSortOverride(second.sessionId, 'updated'),
			changeCount,
		}, {
			firstCreated: false,
			firstUpdated: false,
			secondCreated: false,
			secondUpdated: false,
			changeCount: 0,
		});
	});

	test('does not create overrides for self-referential creation provenance', () => {
		const createdBySession = observableValue<{ readonly session: URI } | undefined>('createdBySession', undefined);
		const session: ISession = { ...createSession('self'), createdBySession };
		createdBySession.set({ session: session.resource }, undefined);
		sessions = [session];

		sessionsChangedEmitter.fire({ added: [session], removed: [], changed: [] });

		assert.deepStrictEqual({
			created: service.hasSortOverride(session.sessionId, 'created'),
			updated: service.hasSortOverride(session.sessionId, 'updated'),
		}, {
			created: false,
			updated: false,
		});
	});

	test('keeps an explicit natural-order placement across service reconstruction', () => {
		const creator = createSession('creator', SessionStatus.Completed, { createdAt: new Date('2024-06-03') });
		const createdSession = createSession('created', SessionStatus.Completed, {
			createdAt: new Date('2024-06-04'),
			createdBySession: creator.resource,
		});
		sessions = [createdSession, creator];
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		service.applySortChanges('created', new Map(), [createdSession.sessionId]);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.deepStrictEqual({
			hasOverride: service.hasSortOverride(createdSession.sessionId, 'created'),
			sortKey: service.getSortKey(createdSession, 'created'),
		}, {
			hasOverride: true,
			sortKey: createdSession.createdAt.getTime(),
		});
	});

	test('clearing a normal session override restores absence and is idempotent', () => {
		const session = createSession('normal');
		sessions = [session];
		service.applySortChanges('created', new Map([[session.sessionId, 42]]), []);
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		service.applySortChanges('created', new Map(), [session.sessionId]);
		service.applySortChanges('created', new Map(), [session.sessionId]);

		assert.deepStrictEqual({
			hasOverride: service.hasSortOverride(session.sessionId, 'created'),
			changeCount,
		}, {
			hasOverride: false,
			changeCount: 1,
		});
	});

	test('preserves a persisted mode override while filling only the missing mode', () => {
		const creator = createSession('creator', SessionStatus.Completed, {
			createdAt: new Date('2024-06-03'),
			updatedAt: new Date('2024-06-03'),
		});
		const createdSession = createSession('created', SessionStatus.Completed, {
			createdAt: new Date('2024-06-04'),
			updatedAt: new Date('2024-06-04'),
			createdBySession: creator.resource,
		});
		sessions = [createdSession, creator];
		const persistedCreatedKey = 123;
		storageService.store('sessionsListControl.sortOverrides', JSON.stringify({
			created: { [createdSession.sessionId]: persistedCreatedKey },
		}), StorageScope.PROFILE, StorageTarget.USER);
		service.dispose();

		service = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.deepStrictEqual({
			createdKey: service.getSortKey(createdSession, 'created'),
			hasUpdatedOverride: service.hasSortOverride(createdSession.sessionId, 'updated'),
		}, {
			createdKey: persistedCreatedKey,
			hasUpdatedOverride: true,
		});
	});

	// -- Cleanup --

	test('cleans up state when session is deleted', () => {
		const session = createSession('s1');
		service.pinSession(session);

		const events: ISessionListModelChangeEvent[] = [];
		disposables.add(service.onDidChange(e => events.push(e)));

		sessionDeletedEmitter.fire(session);

		assert.strictEqual(service.isSessionPinned(session), false);
		assert.deepStrictEqual(events, [
			{ changes: [{ sessionId: 's1', kind: SessionListModelChangeKind.Pinned }] },
		]);
	});

	test('deletion removes created and updated sort overrides', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', SessionStatus.Completed, { createdBySession: creator.resource });
		sessions = [creator, createdSession];
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		assert.strictEqual(service.hasSortOverride(createdSession.sessionId, 'created'), true);
		assert.strictEqual(service.hasSortOverride(createdSession.sessionId, 'updated'), true);

		sessionDeletedEmitter.fire(createdSession);
		service.dispose();
		sessions = [creator];
		service = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.deepStrictEqual({
			created: service.hasSortOverride(createdSession.sessionId, 'created'),
			updated: service.hasSortOverride(createdSession.sessionId, 'updated'),
		}, {
			created: false,
			updated: false,
		});
	});

	test('pin survives a session being evicted from the provider list', () => {
		const session = createSession('s1');
		service.pinSession(session);

		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		// An agent that cannot answer `listSessions` yet reports no sessions,
		// so the list evicts them until the next refresh. That must not unpin.
		sessionsChangedEmitter.fire({ added: [], removed: [session], changed: [] });

		assert.strictEqual(service.isSessionPinned(session), true);
		assert.strictEqual(changeCount, 0);
	});

	test('sort overrides survive temporary provider eviction', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', SessionStatus.Completed, { createdBySession: creator.resource });
		sessions = [creator, createdSession];
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		const createdKey = service.getSortKey(createdSession, 'created');
		const updatedKey = service.getSortKey(createdSession, 'updated');
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		sessions = [creator];
		sessionsChangedEmitter.fire({ added: [], removed: [createdSession], changed: [] });
		sessions = [creator, createdSession];
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		assert.deepStrictEqual({
			createdKey: service.getSortKey(createdSession, 'created'),
			updatedKey: service.getSortKey(createdSession, 'updated'),
			changeCount,
		}, {
			createdKey,
			updatedKey,
			changeCount: 0,
		});
	});

	test('deletion does not fire when session has no state', () => {
		const session = createSession('s1');
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		sessionDeletedEmitter.fire(session);

		assert.strictEqual(changeCount, 0);
	});

	test('deletion does not affect other sessions', () => {
		const s1 = createSession('s1');
		const s2 = createSession('s2');
		service.pinSession(s1);
		service.pinSession(s2);

		sessionDeletedEmitter.fire(s1);

		assert.strictEqual(service.isSessionPinned(s1), false);
		assert.strictEqual(service.isSessionPinned(s2), true);
	});

	// -- Storage persistence --

	test('persists independent comparison sort keys without changing participant timestamps', () => {
		const comparison: SessionSortEntry = { sessionId: 'group:comparison', createdAt: new Date(100), updatedAt: constObservable(new Date(200)) };
		service.applySortChanges('created', new Map([[comparison.sessionId, 300]]), []);
		service.applySortChanges('updated', new Map([[comparison.sessionId, 400]]), []);
		const restored = disposables.add(instantiationService.createInstance(SessionsListModelService));
		assert.deepStrictEqual({
			created: restored.getSortKey(comparison, 'created'),
			updated: restored.getSortKey(comparison, 'updated'),
			naturalCreated: restored.getNaturalSortKey(comparison, 'created'),
			naturalUpdated: restored.getNaturalSortKey(comparison, 'updated'),
		}, { created: 300, updated: 400, naturalCreated: 100, naturalUpdated: 200 });
	});

	test('state is loaded from storage on construction', () => {
		const storageService = disposables.add(new InMemoryStorageService());

		// Pre-populate storage
		storageService.store('sessionsListControl.pinnedSessions', JSON.stringify(['s1']), StorageScope.PROFILE, StorageTarget.USER);

		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(ISessionAttentionService, { sessionAttention: attention });
		instantiationService.stub(ISessionsManagementService, { ...mock<ISessionsManagementService>(), getSessions: () => [], getSession: () => undefined, onDidChangeSessions: Event.None, onDidDeleteSession: disposables.add(new Emitter<ISession>()).event, onDidReplaceSession: Event.None });
		const loadedService = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.strictEqual(loadedService.isSessionPinned(createSession('s1')), true);
		assert.strictEqual(loadedService.isSessionPinned(createSession('s2')), false);
	});

	test('corrupt storage data is handled gracefully', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessionsListControl.pinnedSessions', 'not-valid-json{', StorageScope.PROFILE, StorageTarget.USER);

		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(ISessionAttentionService, { sessionAttention: attention });
		instantiationService.stub(ISessionsManagementService, { ...mock<ISessionsManagementService>(), getSessions: () => [], getSession: () => undefined, onDidChangeSessions: Event.None, onDidDeleteSession: disposables.add(new Emitter<ISession>()).event, onDidReplaceSession: Event.None });
		const loadedService = disposables.add(instantiationService.createInstance(SessionsListModelService));

		// Should not throw and should return empty state
		assert.strictEqual(loadedService.isSessionPinned(createSession('s1')), false);
	});

	test('corrupt sort storage falls back to default placement', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', SessionStatus.Completed, { createdBySession: creator.resource });
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessionsListControl.sortOverrides', 'not-valid-json{', StorageScope.PROFILE, StorageTarget.USER);
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionAttentionService, { sessionAttention: attention });
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(ISessionsManagementService, {
			...mock<ISessionsManagementService>(),
			getSessions: () => [createdSession, creator],
			getSession: resource => resource.toString() === creator.resource.toString() ? creator : undefined,
			onDidChangeSessions: Event.None,
			onDidDeleteSession: disposables.add(new Emitter<ISession>()).event,
			onDidReplaceSession: Event.None,
		});

		const loadedService = disposables.add(instantiationService.createInstance(SessionsListModelService));

		assert.deepStrictEqual({
			created: loadedService.hasSortOverride(createdSession.sessionId, 'created'),
			updated: loadedService.hasSortOverride(createdSession.sessionId, 'updated'),
		}, {
			created: true,
			updated: true,
		});
	});

	test('removes the retired list-owned nested chat order on construction, which a second construction leaves removed', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessionsListControl.chatOrder', JSON.stringify({ created: { s1: ['chat://a', 'chat://b'] }, updated: {} }), StorageScope.PROFILE, StorageTarget.USER);
		const createService = () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(ISessionAttentionService, { sessionAttention: attention });
			instantiationService.stub(IStorageService, storageService);
			instantiationService.stub(IConfigurationService, new TestConfigurationService());
			instantiationService.stub(ISessionsManagementService, { ...mock<ISessionsManagementService>(), getSessions: () => [], getSession: () => undefined, onDidChangeSessions: Event.None, onDidDeleteSession: disposables.add(new Emitter<ISession>()).event, onDidReplaceSession: Event.None });
			disposables.add(instantiationService.createInstance(SessionsListModelService));
			return storageService.get('sessionsListControl.chatOrder', StorageScope.PROFILE);
		};

		assert.deepStrictEqual([createService(), createService()], [undefined, undefined]);
	});

	// -- Legacy read-state migration --

	suite('migrateLegacyReadState', () => {

		const LEGACY_KEY = 'sessionsListControl.readSessions';
		// Fixed reference points relative to the migration's 2026-05-12 cutoff.
		const PRE_CUTOFF = new Date('2026-01-01T00:00:00.000Z');
		const POST_CUTOFF = new Date('2026-06-01T00:00:00.000Z');

		function createServiceWithLegacyRead(ids: string[] | undefined): { service: SessionsListModelService; storage: InMemoryStorageService; readMarks: string[]; unreadMarks: string[] } {
			const storage = disposables.add(new InMemoryStorageService());
			if (ids !== undefined) {
				storage.store(LEGACY_KEY, JSON.stringify(ids), StorageScope.PROFILE, StorageTarget.USER);
			}
			const readMarks: string[] = [];
			const unreadMarks: string[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(ISessionAttentionService, { sessionAttention: attention });
			instantiationService.stub(IStorageService, storage);
			instantiationService.stub(IConfigurationService, new TestConfigurationService());
			instantiationService.stub(ISessionsManagementService, {
				...mock<ISessionsManagementService>(),
				getSessions: () => [],
				getSession: () => undefined,
				onDidChangeSessions: Event.None,
				onDidDeleteSession: disposables.add(new Emitter<ISession>()).event,
				onDidReplaceSession: Event.None,
				markRead: async (session: ISession) => { readMarks.push(session.sessionId); },
				markUnread: async (session: ISession) => { unreadMarks.push(session.sessionId); },
			});
			const service = disposables.add(instantiationService.createInstance(SessionsListModelService));
			return { service, storage, readMarks, unreadMarks };
		}

		test('marks a session with a legacy read entry read', () => {
			const { readMarks, unreadMarks, service } = createServiceWithLegacyRead(['s1']);
			service.migrateLegacyReadState(createSession('s1', SessionStatus.Completed, { updatedAt: POST_CUTOFF }));

			assert.deepStrictEqual({ readMarks, unreadMarks }, { readMarks: ['s1'], unreadMarks: [] });
		});

		test('marks a pre-cutoff session read even without a legacy read entry', () => {
			const { readMarks, unreadMarks, service } = createServiceWithLegacyRead(undefined);
			service.migrateLegacyReadState(createSession('old', SessionStatus.Completed, { updatedAt: PRE_CUTOFF }));

			assert.deepStrictEqual({ readMarks, unreadMarks }, { readMarks: ['old'], unreadMarks: [] });
		});

		test('never marks a session unread (recent session without a legacy read entry is left alone)', () => {
			const { readMarks, unreadMarks, service } = createServiceWithLegacyRead(['other']);
			service.migrateLegacyReadState(createSession('s1', SessionStatus.Completed, { updatedAt: POST_CUTOFF }));

			assert.deepStrictEqual({ readMarks, unreadMarks }, { readMarks: [], unreadMarks: [] });
		});

		test('is a no-op when there is no legacy read state and the session is recent', () => {
			const { readMarks, unreadMarks, service } = createServiceWithLegacyRead(undefined);
			service.migrateLegacyReadState(createSession('s1', SessionStatus.Completed, { updatedAt: POST_CUTOFF }));

			assert.deepStrictEqual({ readMarks, unreadMarks }, { readMarks: [], unreadMarks: [] });
		});

		test('migrating the same read session twice marks it once', () => {
			const { readMarks, unreadMarks, service } = createServiceWithLegacyRead(['s1']);
			const session = createSession('s1', SessionStatus.Completed, { updatedAt: POST_CUTOFF });
			service.migrateLegacyReadState(session);
			service.migrateLegacyReadState(session);

			assert.deepStrictEqual({ readMarks, unreadMarks }, { readMarks: ['s1'], unreadMarks: [] });
		});

		test('persists migrated read sessions so a fresh service does not re-mark them', () => {
			const storage = disposables.add(new InMemoryStorageService());
			storage.store(LEGACY_KEY, JSON.stringify(['s1']), StorageScope.PROFILE, StorageTarget.USER);
			const readMarks: string[] = [];
			const unreadMarks: string[] = [];
			const makeService = () => {
				const instantiationService = disposables.add(new TestInstantiationService());
				instantiationService.stub(ISessionAttentionService, { sessionAttention: attention });
				instantiationService.stub(IStorageService, storage);
				instantiationService.stub(IConfigurationService, new TestConfigurationService());
				instantiationService.stub(ISessionsManagementService, {
					...mock<ISessionsManagementService>(),
					getSessions: () => [],
					getSession: () => undefined,
					onDidChangeSessions: Event.None,
					onDidDeleteSession: disposables.add(new Emitter<ISession>()).event,
					onDidReplaceSession: Event.None,
					markRead: async (session: ISession) => { readMarks.push(session.sessionId); },
					markUnread: async (session: ISession) => { unreadMarks.push(session.sessionId); },
				});
				return disposables.add(instantiationService.createInstance(SessionsListModelService));
			};
			const session = createSession('s1', SessionStatus.Completed, { updatedAt: POST_CUTOFF });

			makeService().migrateLegacyReadState(session);
			// A later launch reloads the persisted "done" set and must skip it,
			// so a subsequent unread (e.g. a new turn) is not re-flipped to read.
			makeService().migrateLegacyReadState(session);

			assert.deepStrictEqual({ readMarks, unreadMarks }, { readMarks: ['s1'], unreadMarks: [] });
		});
	});
});
