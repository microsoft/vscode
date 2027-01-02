/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IStorageService, InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { IChat, ISession, SessionStatus } from '../../../../services/sessions/common/session.js';
import { INewSessionDraftSlot, INewSessionRequestAcceptedEvent, INewSessionRequestEndedEvent, ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IChatMovedEvent } from '../../common/sessionsProvider.js';
import { getSessionGroupSectionId, SessionGroupsService, SessionGroupTree, ISessionGroupsChangeEvent } from '../../browser/sessionGroupsService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';

/** The environment of the Agents window, which adopts the Sessions list state of older builds. */
const agentsWindowEnvironment = upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true });

function createSession(id: string, isArchived = false, creatorSession?: URI): ISession {
	return {
		sessionId: id,
		resource: URI.parse(`session://${id}`),
		providerId: 'test',
		sessionType: 'test',
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.account,
		createdAt: new Date(),
		workspace: observableValue(`workspace-${id}`, undefined),
		createdBySession: constObservable(creatorSession ? { session: creatorSession } : undefined),
		title: observableValue(`title-${id}`, id),
		updatedAt: observableValue(`updatedAt-${id}`, new Date()),
		status: observableValue(`status-${id}`, SessionStatus.Completed),
		modelId: observableValue(`modelId-${id}`, undefined),
		mode: observableValue(`mode-${id}`, undefined),
		loading: observableValue(`loading-${id}`, false),
		isArchived: observableValue(`isArchived-${id}`, isArchived),
		isRead: observableValue(`isRead-${id}`, true),
		description: observableValue(`description-${id}`, undefined),
		lastTurnEnd: observableValue(`lastTurnEnd-${id}`, undefined),
		chats: observableValue<readonly IChat[]>(`chats-${id}`, []),
		mainChat: constObservable<IChat>(undefined!),
		capabilities: constObservable({ supportsMultipleChats: false }),
	};
}

/** A session whose main chat is `<id>-main`, as a provider reports a session a chat was promoted to. */
function createSessionWithMainChat(id: string): ISession {
	return { ...createSession(id), mainChat: constObservable(upcastPartial<IChat>({ resource: URI.parse(`chat://${id}-main`) })) };
}

suite('SessionGroupsService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let service: SessionGroupsService;
	let storageService: InMemoryStorageService;
	let orderService: SessionSectionOrderService;
	let sessionsChangedEmitter: Emitter<ISessionsChangeEvent>;
	let willSendRequestEmitter: Emitter<ISession>;
	let sessionStartedEmitter: Emitter<ISession>;
	let sessionArchivedEmitter: Emitter<ISession>;
	let sessionUnarchivedEmitter: Emitter<ISession>;
	let sessionDeletedEmitter: Emitter<ISession>;
	let sessionReplacedEmitter: Emitter<{ readonly from: ISession; readonly to: ISession }>;
	let newDraftSessionReplacedEmitter: Emitter<{ readonly from: ISession; readonly to: ISession }>;
	let newSessionDiscardedEmitter: Emitter<ISession>;
	let chatMovedEmitter: Emitter<IChatMovedEvent>;
	let requestAcceptedEmitter: Emitter<INewSessionRequestAcceptedEvent>;
	let requestEndedEmitter: Emitter<INewSessionRequestEndedEvent>;
	/** The owners of drafts and accepted requests, as `getNewSessionOwner` reports them. */
	let owners: Map<string, INewSessionDraftSlot>;
	let instantiationService: TestInstantiationService;
	let sessions: ISession[];
	let inFlightSessions: ISession[];

	const mainSlot = upcastPartial<INewSessionDraftSlot>({ id: 'composer' });

	/** Simulate a new-session send: dispatch (`onWillSendRequest`) then start. */
	function sendNewSession(draftId: string, committedId: string = draftId): void {
		willSendRequestEmitter.fire(createSession(draftId));
		if (committedId !== draftId) {
			sessionReplacedEmitter.fire({ from: createSession(draftId), to: createSession(committedId) });
		}
		sessionStartedEmitter.fire(createSession(committedId));
	}

	setup(() => {
		instantiationService = disposables.add(new TestInstantiationService());
		storageService = disposables.add(new InMemoryStorageService());
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IWorkbenchEnvironmentService, agentsWindowEnvironment);
		orderService = disposables.add(new SessionSectionOrderService(storageService, agentsWindowEnvironment));
		instantiationService.stub(ISessionSectionOrderService, orderService);
		sessionsChangedEmitter = disposables.add(new Emitter<ISessionsChangeEvent>());
		willSendRequestEmitter = disposables.add(new Emitter<ISession>());
		sessionStartedEmitter = disposables.add(new Emitter<ISession>());
		sessionArchivedEmitter = disposables.add(new Emitter<ISession>());
		sessionUnarchivedEmitter = disposables.add(new Emitter<ISession>());
		sessionDeletedEmitter = disposables.add(new Emitter<ISession>());
		sessionReplacedEmitter = disposables.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		newDraftSessionReplacedEmitter = disposables.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		newSessionDiscardedEmitter = disposables.add(new Emitter<ISession>());
		chatMovedEmitter = disposables.add(new Emitter<IChatMovedEvent>());
		requestAcceptedEmitter = disposables.add(new Emitter<INewSessionRequestAcceptedEvent>());
		requestEndedEmitter = disposables.add(new Emitter<INewSessionRequestEndedEvent>());
		owners = new Map();
		sessions = [];
		inFlightSessions = [];
		instantiationService.stub(ISessionsManagementService, {
			...mock<ISessionsManagementService>(),
			getSessions: () => sessions,
			getInFlightNewSessionRequests: () => inFlightSessions,
			getSession: resource => sessions.find(session => session.resource.toString() === resource.toString()),
			onDidChangeSessions: sessionsChangedEmitter.event,
			onWillSendRequest: willSendRequestEmitter.event,
			onDidStartSession: sessionStartedEmitter.event,
			onDidArchiveSession: sessionArchivedEmitter.event,
			onDidUnarchiveSession: sessionUnarchivedEmitter.event,
			onDidDeleteSession: sessionDeletedEmitter.event,
			onDidReplaceSession: sessionReplacedEmitter.event,
			onDidReplaceNewDraftSession: newDraftSessionReplacedEmitter.event,
			onDidDiscardNewSession: newSessionDiscardedEmitter.event,
			onDidMoveChat: chatMovedEmitter.event,
			defaultNewSessionSlot: mainSlot,
			getNewSessionOwner: sessionId => owners.get(sessionId),
			onDidAcceptNewSessionRequest: requestAcceptedEmitter.event,
			onDidEndNewSessionRequest: requestEndedEmitter.event,
		});
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));
	});

	test('migrates group membership from a previous identity once and preserves later ungrouping', () => {
		const previous = createSession('previous');
		const group = service.createGroup('Work', [previous.sessionId]);
		const current: ISession = {
			...createSession('task'),
			previousIdentities: [{ sessionId: previous.sessionId, resource: previous.resource }],
		};
		sessions = [current];
		sessionsChangedEmitter.fire({ added: [current], changed: [], removed: [] });
		const migrated = service.getGroupOfSession(current.sessionId);
		service.removeFromGroup(current.sessionId);
		sessionsChangedEmitter.fire({ added: [], changed: [current], removed: [] });
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));
		assert.deepStrictEqual({
			migrated,
			previous: service.getGroupOfSession(previous.sessionId),
			current: service.getGroupOfSession(current.sessionId),
			ungrouped: service.isExplicitlyUngrouped(current.sessionId),
		}, { migrated: group.id, previous: undefined, current: undefined, ungrouped: true });
	});

	test('group membership follows a session replaced by one with another ID, and back', () => {
		const local = createSession('local');
		const relay = createSession('relay');
		const group = service.createGroup('Work', [local.sessionId]);
		const membershipChanged: string[][] = [];
		disposables.add(service.onDidChange(e => membershipChanged.push([...e.membershipChanged ?? []].sort())));

		sessionReplacedEmitter.fire({ from: local, to: relay });
		const handedOff = { local: service.getGroupOfSession(local.sessionId), relay: service.getGroupOfSession(relay.sessionId) };
		sessionReplacedEmitter.fire({ from: relay, to: local });

		assert.deepStrictEqual({
			handedOff,
			handedBack: { local: service.getGroupOfSession(local.sessionId), relay: service.getGroupOfSession(relay.sessionId) },
			membershipChanged,
		}, {
			handedOff: { local: undefined, relay: group.id },
			handedBack: { local: group.id, relay: undefined },
			membershipChanged: [['local', 'relay'], ['local', 'relay']],
		});
	});

	test('create group with members and look up membership', () => {
		const group = service.createGroup('Group A', ['s1', 's2']);

		assert.strictEqual(service.getGroup(group.id)?.name, 'Group A');
		assert.strictEqual(service.getGroupOfSession('s1'), group.id);
		assert.strictEqual(service.getGroupOfSession('s2'), group.id);
		assert.deepStrictEqual(service.getSessionIdsInGroup(group.id).sort(), ['s1', 's2']);
	});

	test('a session belongs to at most one group; adding moves it', () => {
		const a = service.createGroup('A', ['s1']);
		const b = service.createGroup('B');

		service.addToGroup('s1', b.id);

		assert.strictEqual(service.getGroupOfSession('s1'), b.id);
		assert.deepStrictEqual(service.getSessionIdsInGroup(a.id), []);
		assert.deepStrictEqual(service.getSessionIdsInGroup(b.id), ['s1']);
	});

	test('copies the creator group once when a created session is added', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		sessions = [creator, createdSession];
		const inherited = service.createGroup('Inherited', [creator.sessionId]);
		const userGroup = service.createGroup('User choice');

		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		const initialGroup = service.getGroupOfSession(createdSession.sessionId);
		service.addToGroup(createdSession.sessionId, userGroup.id);
		sessionsChangedEmitter.fire({ added: [], removed: [createdSession], changed: [] });
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		assert.deepStrictEqual({
			initialGroup,
			afterUserMoveAndReadd: service.getGroupOfSession(createdSession.sessionId),
		}, {
			initialGroup: inherited.id,
			afterUserMoveAndReadd: userGroup.id,
		});
	});

	test('copies the creator group once when creation metadata arrives after add', () => {
		const creator = createSession('creator');
		const createdBySession = observableValue<{ readonly session: URI } | undefined>('createdBySession', undefined);
		const createdSession: ISession = { ...createSession('created'), createdBySession };
		sessions = [creator, createdSession];
		const inherited = service.createGroup('Inherited', [creator.sessionId]);

		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		createdBySession.set({ session: creator.resource }, undefined);
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [createdSession] });

		assert.strictEqual(service.getGroupOfSession(createdSession.sessionId), inherited.id);
	});

	test('preserves ungrouping that happens before creation metadata arrives', () => {
		const creator = createSession('creator');
		const createdBySession = observableValue<{ readonly session: URI } | undefined>('createdBySession', undefined);
		const createdSession: ISession = { ...createSession('created'), createdBySession };
		sessions = [creator, createdSession];
		const inherited = service.createGroup('Inherited', [creator.sessionId]);
		const temporary = service.createGroup('Temporary', [createdSession.sessionId]);

		service.removeFromGroup(createdSession.sessionId);
		createdBySession.set({ session: creator.resource }, undefined);
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [createdSession] });

		assert.deepStrictEqual({
			temporaryMembers: service.getSessionIdsInGroup(temporary.id),
			createdGroup: service.getGroupOfSession(createdSession.sessionId),
			creatorGroup: service.getGroupOfSession(creator.sessionId),
		}, {
			temporaryMembers: [],
			createdGroup: undefined,
			creatorGroup: inherited.id,
		});
	});

	test('copies the creator group for sessions that predate service construction', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		const inherited = service.createGroup('Inherited', [creator.sessionId]);
		sessions = [creator, createdSession];
		service.dispose();

		service = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.strictEqual(service.getGroupOfSession(createdSession.sessionId), inherited.id);
	});

	test('inherits when the creator is grouped later', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		sessions = [creator, createdSession];

		const inherited = service.createGroup('Inherited', [creator.sessionId]);

		assert.strictEqual(service.getGroupOfSession(createdSession.sessionId), inherited.id);
	});

	test('inherits when the creator arrives after the created session', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		sessions = [createdSession];
		const inherited = service.createGroup('Inherited', [creator.sessionId]);
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		sessions = [createdSession, creator];
		sessionsChangedEmitter.fire({ added: [creator], removed: [], changed: [] });

		assert.strictEqual(service.getGroupOfSession(createdSession.sessionId), inherited.id);
	});

	test('initializes reversed creation chains creator-first', () => {
		const root = createSession('root');
		const child = createSession('child', false, root.resource);
		const grandchild = createSession('grandchild', false, child.resource);
		sessions = [grandchild, child, root];

		const inherited = service.createGroup('Inherited', [root.sessionId]);

		assert.deepStrictEqual({
			child: service.getGroupOfSession(child.sessionId),
			grandchild: service.getGroupOfSession(grandchild.sessionId),
		}, {
			child: inherited.id,
			grandchild: inherited.id,
		});
	});

	test('batches inherited chain membership changes and is idempotent', () => {
		const root = createSession('root');
		const child = createSession('child', false, root.resource);
		const grandchild = createSession('grandchild', false, child.resource);
		const inherited = service.createGroup('Inherited', [root.sessionId]);
		sessions = [grandchild, child, root];
		const events: { groupsChanged: boolean; membershipChanged: string[] }[] = [];
		disposables.add(service.onDidChange(event => events.push({
			groupsChanged: event.groupsChanged,
			membershipChanged: [...event.membershipChanged].sort(),
		})));

		sessionsChangedEmitter.fire({ added: [grandchild, child, root], removed: [], changed: [] });
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [grandchild, child, root] });

		assert.deepStrictEqual({
			child: service.getGroupOfSession(child.sessionId),
			grandchild: service.getGroupOfSession(grandchild.sessionId),
			events,
		}, {
			child: inherited.id,
			grandchild: inherited.id,
			events: [{
				groupsChanged: false,
				membershipChanged: ['child', 'grandchild'],
			}],
		});
	});

	test('persists an explicitly ungrouped created session', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		sessions = [creator, createdSession];
		const inherited = service.createGroup('Inherited', [creator.sessionId]);
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		assert.strictEqual(service.getGroupOfSession(createdSession.sessionId), inherited.id);

		service.removeFromGroup(createdSession.sessionId);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({
			group: service.getGroupOfSession(createdSession.sessionId),
			explicitlyUngrouped: service.isExplicitlyUngrouped(createdSession.sessionId),
		}, { group: undefined, explicitlyUngrouped: true });
	});

	test('explicit regrouping clears the persisted ungrouped preference', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		sessions = [creator, createdSession];
		const inherited = service.createGroup('Inherited', [creator.sessionId]);
		const selected = service.createGroup('Selected');
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		service.removeFromGroup(createdSession.sessionId);
		service.addToGroup(createdSession.sessionId, selected.id);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({
			creatorGroup: service.getGroupOfSession(creator.sessionId),
			createdGroup: service.getGroupOfSession(createdSession.sessionId),
			explicitlyUngrouped: service.isExplicitlyUngrouped(createdSession.sessionId),
		}, {
			creatorGroup: inherited.id,
			createdGroup: selected.id,
			explicitlyUngrouped: false,
		});
	});

	/** Moves the stored groups state to where an older build, which Settings Sync roamed it from, stored it. */
	function storeAsOlderBuild(): void {
		const state = storageService.get('sessionsListControl.localGroups', StorageScope.APPLICATION);
		storageService.remove('sessionsListControl.localGroups', StorageScope.APPLICATION);
		storageService.remove('sessionsListControl.localGroups.ownedByDevice', StorageScope.APPLICATION);
		storageService.store('sessionsListControl.groups', state, StorageScope.PROFILE, StorageTarget.USER);
	}

	for (const acrossMigration of [false, true]) {
		test(`deleting an inherited group leaves the created session explicitly ungrouped${acrossMigration ? ', also when an older build stored that' : ''}`, () => {
			const creator = createSession('creator');
			const createdSession = createSession('created', false, creator.resource);
			sessions = [creator, createdSession];
			const inherited = service.createGroup('Inherited', [creator.sessionId]);
			sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

			service.deleteGroup(inherited.id);
			service.dispose();
			if (acrossMigration) {
				storeAsOlderBuild();
			}
			service = disposables.add(instantiationService.createInstance(SessionGroupsService));
			const replacement = service.createGroup('Replacement', [creator.sessionId]);

			assert.deepStrictEqual({
				creatorGroup: service.getGroupOfSession(creator.sessionId),
				createdGroup: service.getGroupOfSession(createdSession.sessionId),
			}, {
				creatorGroup: replacement.id,
				createdGroup: undefined,
			});
		});
	}

	test('archiving an inherited session leaves it explicitly ungrouped', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		sessions = [creator, createdSession];
		const inherited = service.createGroup('Inherited', [creator.sessionId]);
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		sessionArchivedEmitter.fire(createdSession);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [createdSession] });

		assert.deepStrictEqual({
			creatorGroup: service.getGroupOfSession(creator.sessionId),
			createdGroup: service.getGroupOfSession(createdSession.sessionId),
		}, {
			creatorGroup: inherited.id,
			createdGroup: undefined,
		});
	});

	for (const acrossMigration of [false, true]) {
		test(`an initially archived created session does not inherit after restoration${acrossMigration ? ', also when Settings Sync downloads the group afterwards' : ''}`, () => {
			const creator = createSession('creator');
			const archived = createSession('created', true, creator.resource);
			sessions = [creator, archived];
			const inheritedId = acrossMigration ? 'synced' : service.createGroup('Inherited', [creator.sessionId]).id;
			sessionsChangedEmitter.fire({ added: [archived], removed: [], changed: [] });

			const restored = createSession('created', false, creator.resource);
			sessions = [creator, restored];
			if (acrossMigration) {
				// The device that synced the group had the created session join its creator's group.
				storageService.store('sessionsListControl.groups', JSON.stringify({
					groups: [{ id: inheritedId, name: 'Inherited', createdAt: 1 }],
					membership: { [creator.sessionId]: inheritedId, [restored.sessionId]: inheritedId },
				}), StorageScope.PROFILE, StorageTarget.USER);
			}
			service.dispose();
			service = disposables.add(instantiationService.createInstance(SessionGroupsService));

			assert.deepStrictEqual({
				creatorGroup: service.getGroupOfSession(creator.sessionId),
				restoredGroup: service.getGroupOfSession(restored.sessionId),
			}, {
				creatorGroup: inheritedId,
				restoredGroup: undefined,
			});
		});
	}

	test('deletion clears a persisted ungrouped preference', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		sessions = [creator, createdSession];
		const inherited = service.createGroup('Inherited', [creator.sessionId]);
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });
		service.removeFromGroup(createdSession.sessionId);

		sessionDeletedEmitter.fire(createdSession);
		const replacement = createSession('created', false, creator.resource);
		sessions = [creator, replacement];
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.strictEqual(service.getGroupOfSession(replacement.sessionId), inherited.id);
	});

	test('an ungrouped preference survives temporary provider eviction', () => {
		const creator = createSession('creator');
		const createdSession = createSession('created', false, creator.resource);
		sessions = [creator, createdSession];
		service.createGroup('Inherited', [creator.sessionId]);
		const temporary = service.createGroup('Temporary', [createdSession.sessionId]);
		service.removeFromGroup(createdSession.sessionId);

		sessions = [creator];
		sessionsChangedEmitter.fire({ added: [], removed: [createdSession], changed: [] });
		sessions = [creator, createdSession];
		sessionsChangedEmitter.fire({ added: [createdSession], removed: [], changed: [] });

		assert.deepStrictEqual({
			createdGroup: service.getGroupOfSession(createdSession.sessionId),
			temporaryMembers: service.getSessionIdsInGroup(temporary.id),
		}, {
			createdGroup: undefined,
			temporaryMembers: [],
		});
	});

	test('addToGroup adds multiple sessions in a single change event', () => {
		const a = service.createGroup('A');
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		service.addToGroup(['s1', 's2', 's3'], a.id);

		assert.deepStrictEqual(
			[service.getSessionIdsInGroup(a.id), changeCount],
			[['s1', 's2', 's3'], 1]
		);
	});

	test('addToGroup with multiple sessions does not fire when none change', () => {
		const a = service.createGroup('A', ['s1', 's2']);
		let changeCount = 0;
		disposables.add(service.onDidChange(() => changeCount++));

		service.addToGroup(['s1', 's2'], a.id);

		assert.strictEqual(changeCount, 0);
	});

	test('remove from group clears membership', () => {
		const a = service.createGroup('A', ['s1', 's2']);
		service.removeFromGroup('s1');

		assert.strictEqual(service.getGroupOfSession('s1'), undefined);
		assert.deepStrictEqual(service.getSessionIdsInGroup(a.id), ['s2']);
	});

	test('rename group', () => {
		const a = service.createGroup('A');
		service.renameGroup(a.id, 'Renamed');
		assert.strictEqual(service.getGroup(a.id)?.name, 'Renamed');
	});

	test('group appearance persists independently through nesting, renaming, deletion, and undo', () => {
		const parent = service.createGroup('Parent');
		const child = service.createGroup('Child', ['s1'], parent.id);
		service.setGroupIcon(parent.id, 'rocket');
		service.setGroupColor(parent.id, 'charts.blue');
		service.setGroupIcon(child.id, 'beaker');
		service.setGroupColor(child.id, 'charts.green');
		service.renameGroup(child.id, 'Renamed');
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		const deleted = reloaded.deleteGroup(parent.id)!;
		reloaded.restoreGroups(deleted);
		assert.deepStrictEqual({
			parent: reloaded.getGroup(parent.id),
			child: reloaded.getGroup(child.id),
			membership: reloaded.getGroupOfSession('s1'),
		}, {
			parent: { ...parent, icon: 'rocket', color: 'charts.blue' },
			child: { ...child, name: 'Renamed', icon: 'beaker', color: 'charts.green' },
			membership: child.id,
		});
	});

	test('appearance patches persist once, keep omitted fields and preserve unrecognized stored values on load', () => {
		const group = service.createGroup('Release');
		const section = 'repository:project';
		const writes = spy(storageService, 'store');
		const events: boolean[] = [];
		disposables.add(service.onDidChange(e => events.push(e.groupsChanged)));
		try {
			service.setGroupAppearance(group.id, { icon: '🚀', color: '#Ab12ef' });
			service.setSectionAppearance(section, { icon: 'future-icon', color: 'future-tint' });
			service.setGroupAppearance(group.id, { color: '#AB12EF' });
			service.setSectionAppearance(section, {});
			const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
			const loaded = [reloaded.getGroup(group.id), reloaded.getSectionAppearance(section)];
			disposables.add(reloaded.onDidChange(e => events.push(e.groupsChanged)));
			reloaded.setGroupAppearance(group.id, { icon: undefined });
			reloaded.setSectionAppearance(section, { color: undefined });
			const reset = [reloaded.getGroup(group.id), reloaded.getSectionAppearance(section)];
			reloaded.setSectionAppearance(section, { icon: undefined, color: undefined });
			const stateWrites = writes.getCalls().filter(call => call.args[0] === 'sessionsListControl.localGroups').length;
			assert.deepStrictEqual({ loaded, reset, section: reloaded.getSectionAppearance(section), writes: stateWrites, events }, {
				loaded: [{ ...group, icon: '🚀', color: '#ab12ef' }, { icon: 'future-icon', color: 'future-tint' }],
				reset: [{ ...group, icon: undefined, color: '#ab12ef' }, { icon: 'future-icon', color: undefined }],
				section: undefined, writes: 5, events: [true, false, true, false, false],
			});
		} finally {
			writes.restore();
		}
	});

	test('icon and color reset independently and unchanged appearance does not emit', () => {
		const group = service.createGroup('Group');
		const changes: { groupsChanged: boolean; members: string[] }[] = [];
		disposables.add(service.onDidChange(event => changes.push({ groupsChanged: event.groupsChanged, members: [...event.membershipChanged] })));
		service.setGroupIcon(group.id, 'rocket');
		service.setGroupColor(group.id, 'charts.blue');
		service.setGroupIcon(group.id, 'rocket');
		service.setGroupColor(group.id, 'charts.blue');
		service.setGroupIcon('missing', 'rocket');
		service.setGroupColor('missing', 'charts.blue');
		service.setGroupIcon(group.id, undefined);
		const iconReset = service.getGroup(group.id);
		service.setGroupColor(group.id, undefined);
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		assert.deepStrictEqual({
			iconReset,
			reloaded: reloaded.getGroup(group.id),
			changes,
		}, {
			iconReset: { ...group, icon: undefined, color: 'charts.blue' },
			reloaded: group,
			changes: Array.from({ length: 4 }, () => ({ groupsChanged: true, members: [] })),
		});
	});

	test('grouping-section appearance persists without custom groups and stays independent by identity', () => {
		const ids = ['workspace:vscode', 'repository:microsoft/vscode', 'environment:host-a', 'environment:host-b'];
		for (const [index, id] of ids.entries()) {
			service.setSectionIcon(id, index === 0 ? 'folder' : 'rocket');
			service.setSectionColor(id, index === 0 ? 'terminal.ansiBlue' : 'terminal.ansiGreen');
		}
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		reloaded.setSectionIcon(ids[1], undefined);
		reloaded.setSectionColor(ids[2], undefined);
		const again = disposables.add(instantiationService.createInstance(SessionGroupsService));
		assert.deepStrictEqual(ids.map(id => again.getSectionAppearance(id)), [
			{ icon: 'folder', color: 'terminal.ansiBlue' },
			{ color: 'terminal.ansiGreen' },
			{ icon: 'rocket' },
			{ icon: 'rocket', color: 'terminal.ansiGreen' },
		]);
	});

	test('section appearance survives parent deletion and does not change order or memberships', () => {
		const sectionId = 'environment:remote-host';
		const parent = service.createGroup('Parent');
		service.moveSection(sectionId, parent.id);
		service.setSectionIcon(sectionId, 'server');
		service.setSectionColor(sectionId, 'terminal.ansiCyan');
		service.deleteGroup(parent.id);
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		assert.deepStrictEqual({
			parent: reloaded.getGroupOfSection(sectionId),
			appearance: reloaded.getSectionAppearance(sectionId),
		}, { parent: undefined, appearance: { icon: 'server', color: 'terminal.ansiCyan' } });
	});

	test('section resets remove empty overrides, and unchanged updates do not emit', () => {
		const events: boolean[] = [];
		disposables.add(service.onDidChange(event => events.push(event.groupsChanged)));
		service.setSectionIcon('workspace:Workspace', 'rocket');
		service.setSectionColor('workspace:Workspace', 'terminal.ansiBlue');
		service.setSectionIcon('workspace:Workspace', 'rocket');
		service.setSectionColor('workspace:Workspace', 'terminal.ansiBlue');
		service.setSectionIcon('workspace:Workspace', undefined);
		service.setSectionColor('workspace:Workspace', undefined);
		assert.deepStrictEqual({
			appearance: service.getSectionAppearance('workspace:Workspace'),
			stored: storageService.get('sessionsListControl.localGroups', StorageScope.APPLICATION),
			events,
		}, { appearance: undefined, stored: undefined, events: [false, false, false, false] });
	});

	test('delete group removes group and membership', () => {
		const a = service.createGroup('A', ['s1', 's2']);
		service.deleteGroup(a.id);

		assert.strictEqual(service.getGroup(a.id), undefined);
		assert.strictEqual(service.getGroupOfSession('s1'), undefined);
		assert.strictEqual(service.getGroupOfSession('s2'), undefined);
	});

	test('membership is cleaned up when a session is deleted', () => {
		const a = service.createGroup('A', ['s1', 's2']);
		const session = createSession('s1');
		sessionDeletedEmitter.fire(session);

		assert.deepStrictEqual({
			groupName: service.getGroup(a.id)?.name,
			removedMembership: service.getGroupOfSession('s1'),
			remainingMembers: service.getSessionIdsInGroup(a.id),
		}, {
			groupName: 'A',
			removedMembership: undefined,
			remainingMembers: ['s2'],
		});
	});

	test('automatic group deletion preserves user ungrouping intent across reload', () => {
		sessions = ['automatic', 'manual', 'removed'].map(id => createSession(id));
		const automatic = service.createGroup('Automatic', ['automatic', 'removed']);
		const manual = service.createGroup('Manual', ['manual']);
		service.removeFromGroup('removed');
		service.deleteGroup(automatic.id, { automatic: true });
		service.deleteGroup(manual.id);
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		assert.deepStrictEqual(sessions.map(session => ({
			group: reloaded.getGroupOfSession(session.sessionId),
			explicitlyUngrouped: reloaded.isExplicitlyUngrouped(session.sessionId),
		})), [
			{ group: undefined, explicitlyUngrouped: false },
			{ group: undefined, explicitlyUngrouped: true },
			{ group: undefined, explicitlyUngrouped: true },
		]);
	});

	test('membership survives a session being evicted from the provider list', () => {
		const a = service.createGroup('A', ['s1', 's2']);
		const session = createSession('s1');

		// An agent that cannot answer `listSessions` yet reports no sessions,
		// so the list evicts them until the next refresh. That must not drop
		// the user's grouping.
		sessionsChangedEmitter.fire({ added: [], removed: [session], changed: [] });

		assert.deepStrictEqual({
			membership: service.getGroupOfSession('s1'),
			remainingMembers: service.getSessionIdsInGroup(a.id).sort(),
		}, {
			membership: a.id,
			remainingMembers: ['s1', 's2'],
		});
	});

	test('archiving the last member leaves an empty group', () => {
		const a = service.createGroup('A', ['s1']);

		sessionArchivedEmitter.fire(createSession('s1'));

		assert.deepStrictEqual({
			archivedMembership: service.getGroupOfSession('s1'),
			groupName: service.getGroup(a.id)?.name,
			remainingMembers: service.getSessionIdsInGroup(a.id),
		}, {
			archivedMembership: undefined,
			groupName: 'A',
			remainingMembers: [],
		});
	});

	test('restoring an archived session does not restore its group membership', () => {
		const a = service.createGroup('A', ['s1']);
		const session = createSession('s1');

		sessionArchivedEmitter.fire(session);
		sessionUnarchivedEmitter.fire(session);

		assert.deepStrictEqual({
			membership: service.getGroupOfSession('s1'),
			remainingMembers: service.getSessionIdsInGroup(a.id),
		}, {
			membership: undefined,
			remainingMembers: [],
		});
	});

	test('a pending archive keeps the session in its group until the archive is confirmed', () => {
		const a = service.createGroup('A', ['s1']);
		const isArchived = observableValue('isArchived', true);
		const archivePending = observableValue('archivePending', true);
		const session = upcastPartial<ISession>({ ...createSession('s1'), isArchived, archivePending });

		// Mark as Done can complete while the archive is pending, e.g. one deferred while a Dev Container is stopped.
		sessionArchivedEmitter.fire(session);
		const whilePending = service.getGroupOfSession('s1');
		archivePending.set(false, undefined);
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [session] });

		assert.deepStrictEqual({ whilePending, afterConfirmation: service.getGroupOfSession('s1'), remainingMembers: service.getSessionIdsInGroup(a.id) }, {
			whilePending: a.id,
			afterConfirmation: undefined,
			remainingMembers: [],
		});
	});

	test('membership is cleaned up when a provider reports an archived session', () => {
		const a = service.createGroup('A', ['s1', 's2']);
		const session = createSession('s1', true);

		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [session] });

		assert.deepStrictEqual({
			archivedMembership: service.getGroupOfSession('s1'),
			remainingMembers: service.getSessionIdsInGroup(a.id),
		}, {
			archivedMembership: undefined,
			remainingMembers: ['s2'],
		});
	});

	test('membership is cleaned up when a provider adds an archived session', () => {
		const a = service.createGroup('A', ['s1', 's2']);
		const session = createSession('s1', true);

		sessionsChangedEmitter.fire({ added: [session], removed: [], changed: [] });

		assert.deepStrictEqual({
			archivedMembership: service.getGroupOfSession('s1'),
			remainingMembers: service.getSessionIdsInGroup(a.id),
		}, {
			archivedMembership: undefined,
			remainingMembers: ['s2'],
		});
	});

	test('persisted archived membership is cleaned up when the service loads', () => {
		const a = service.createGroup('A', ['s1', 's2']);
		sessions = [createSession('s1', true), createSession('s2')];

		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({
			archivedMembership: reloaded.getGroupOfSession('s1'),
			remainingMembers: reloaded.getSessionIdsInGroup(a.id),
		}, {
			archivedMembership: undefined,
			remainingMembers: ['s2'],
		});
	});

	test('empty groups persist until explicitly deleted', () => {
		for (const name of ['1', '2', '3', '4']) {
			service.createGroup(name);
		}

		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		assert.deepStrictEqual(reloaded.getGroups().map(group => group.name).sort(), ['1', '2', '3', '4']);
	});

	test('state persists across reload', () => {
		const a = service.createGroup('Persisted', ['s1', 's2']);

		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		assert.strictEqual(reloaded.getGroup(a.id)?.name, 'Persisted');
		assert.strictEqual(reloaded.getGroupOfSession('s1'), a.id);
		assert.strictEqual(reloaded.getGroupOfSession('s2'), a.id);
	});

	test('loads pre-feature group state without explicit ungrouped data', () => {
		storageService.store('sessionsListControl.localGroups', JSON.stringify({
			groups: [{ id: 'legacy-group', name: 'Legacy', createdAt: 1 }],
			membership: { s1: 'legacy-group' },
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);

		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({
			group: service.getGroup('legacy-group')?.name,
			membership: service.getGroupOfSession('s1'),
		}, {
			group: 'Legacy',
			membership: 'legacy-group',
		});
	});

	/** The groups and top-level order services of a device whose storage is `deviceStorage`, as a window loads them. */
	function loadDevice(deviceStorage: InMemoryStorageService): { readonly groups: SessionGroupsService; readonly order: SessionSectionOrderService } {
		instantiationService.stub(IStorageService, deviceStorage);
		const order = disposables.add(new SessionSectionOrderService(deviceStorage, instantiationService.get(IWorkbenchEnvironmentService)));
		instantiationService.stub(ISessionSectionOrderService, order);
		return { order, groups: disposables.add(instantiationService.createInstance(SessionGroupsService)) };
	}

	const syncedGroups = JSON.stringify({ groups: [{ id: 'work', name: 'Work', createdAt: 1 }], membership: { s1: 'work' } });
	const syncedOrder = JSON.stringify({ order: ['workspace:vscode', 'group:work'], promoted: [] });

	/** Settings Sync downloads the groups and top-level order that older builds roamed. */
	function downloadSyncedState(deviceStorage: InMemoryStorageService): void {
		deviceStorage.store('sessionsListControl.groups', syncedGroups, StorageScope.PROFILE, StorageTarget.USER);
		deviceStorage.store('sessionsListControl.sectionOrder', syncedOrder, StorageScope.PROFILE, StorageTarget.USER);
	}

	test('adopts the groups and top-level order that Settings Sync roamed, also when they arrive after a load, until deleting them', () => {
		const deviceStorage = disposables.add(new InMemoryStorageService());
		// An older build stored that the archived session left its group, without any groups, and each load stores it again.
		// Neither is state the user made, so neither stops adopting the synced state.
		sessions = [createSession('archived', true)];
		deviceStorage.store('sessionsListControl.groups', JSON.stringify({ groups: [], membership: {}, explicitlyUngroupedSessionIds: ['archived'] }), StorageScope.PROFILE, StorageTarget.USER);
		const describeDevice = ({ groups, order }: ReturnType<typeof loadDevice>) => ({
			group: groups.getGroupOfSession('s1'),
			order: order.resolveOrder(['group:work', 'workspace:vscode']),
			onDevice: deviceStorage.keys(StorageScope.APPLICATION, StorageTarget.MACHINE).sort(),
		});

		const beforeSync = describeDevice(loadDevice(deviceStorage));
		downloadSyncedState(deviceStorage);
		const adopted = loadDevice(deviceStorage);
		const afterSync = describeDevice(adopted);
		adopted.groups.deleteGroup('work');
		adopted.order.retain([]);
		const afterDeleting = describeDevice(loadDevice(deviceStorage));

		assert.deepStrictEqual({
			beforeSync,
			afterSync,
			afterDeleting,
			synced: [deviceStorage.get('sessionsListControl.groups', StorageScope.PROFILE), deviceStorage.get('sessionsListControl.sectionOrder', StorageScope.PROFILE)],
		}, {
			beforeSync: { group: undefined, order: ['group:work', 'workspace:vscode'], onDevice: ['sessionsListControl.localGroups.bookkeeping'] },
			afterSync: {
				group: 'work',
				order: ['workspace:vscode', 'group:work'],
				onDevice: ['sessionsListControl.localGroups', 'sessionsListControl.localGroups.ownedByDevice', 'sessionsListControl.localSectionOrder', 'sessionsListControl.localSectionOrder.ownedByDevice'],
			},
			afterDeleting: {
				group: undefined,
				order: ['group:work', 'workspace:vscode'],
				onDevice: ['sessionsListControl.localGroups', 'sessionsListControl.localGroups.ownedByDevice', 'sessionsListControl.localSectionOrder.ownedByDevice'],
			},
			synced: [syncedGroups, syncedOrder],
		});
	});

	test('keeps the groups this device made before Settings Sync downloads the roamed ones', () => {
		const deviceStorage = disposables.add(new InMemoryStorageService());
		loadDevice(deviceStorage).groups.createGroup('Local');
		downloadSyncedState(deviceStorage);

		assert.deepStrictEqual(loadDevice(deviceStorage).groups.getGroups().map(group => group.name), ['Local']);
	});

	test('every window shares the groups and top-level order, into which each profile\'s groups and order are merged once', () => {
		const deviceStorage = disposables.add(new InMemoryStorageService());
		// The default profile's storage is the application's, where an older build kept the default profile's groups.
		deviceStorage.store('sessionsListControl.localGroups', JSON.stringify({ groups: [{ id: 'Default', name: 'Default', createdAt: 1 }], membership: { s2: 'Default' } }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		deviceStorage.store('sessionsListControl.localGroups.ownedByDevice', true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		/** Starts a window of a profile whose older build kept a group `groupName` with session s1, ordered after `sectionId`. */
		const loadProfileWindow = (groupName: string, sectionId: string) => {
			for (const key of ['sessionsListControl.localGroups.mergedIntoApplication', 'sessionsListControl.localSectionOrder.mergedIntoApplication']) {
				deviceStorage.remove(key, StorageScope.PROFILE);
			}
			deviceStorage.store('sessionsListControl.localGroups', JSON.stringify({ groups: [{ id: groupName, name: groupName, createdAt: 2 }], membership: { s1: groupName } }), StorageScope.PROFILE, StorageTarget.MACHINE);
			deviceStorage.store('sessionsListControl.localSectionOrder', JSON.stringify({ order: [sectionId, `group:${groupName}`], promoted: [] }), StorageScope.PROFILE, StorageTarget.MACHINE);
			return loadDevice(deviceStorage);
		};
		const describeWindow = ({ groups, order }: ReturnType<typeof loadDevice>) => ({
			groups: groups.getGroups().map(group => group.name).sort(),
			membership: ['s1', 's2'].map(sessionId => groups.getGroupOfSession(sessionId)),
			order: order.capturePositions([]).order,
		});

		const agents = describeWindow(loadProfileWindow('Agents', 'workspace:vscode'));
		const other = describeWindow(loadProfileWindow('Other', 'group:Agents'));
		// A later window of the same profile does not merge its older state again.
		const reloaded = describeWindow(loadDevice(deviceStorage));

		assert.deepStrictEqual({ agents, other, reloaded }, {
			agents: { groups: ['Agents', 'Default'], membership: ['Agents', 'Default'], order: ['workspace:vscode', 'group:Agents'] },
			other: { groups: ['Agents', 'Default', 'Other'], membership: ['Agents', 'Default'], order: ['workspace:vscode', 'group:Agents', 'group:Other'] },
			reloaded: { groups: ['Agents', 'Default', 'Other'], membership: ['Agents', 'Default'], order: ['workspace:vscode', 'group:Agents', 'group:Other'] },
		});
	});

	test('an editor window reads the shared groups and order only, and adopts no older state', () => {
		const deviceStorage = disposables.add(new InMemoryStorageService());
		deviceStorage.store('sessionsListControl.localGroups', JSON.stringify({ groups: [{ id: 'shared', name: 'Shared', createdAt: 1 }], membership: {} }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		deviceStorage.store('sessionsListControl.localGroups.ownedByDevice', true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		deviceStorage.store('sessionsListControl.localGroups', JSON.stringify({ groups: [{ id: 'profile', name: 'Profile', createdAt: 2 }], membership: {} }), StorageScope.PROFILE, StorageTarget.MACHINE);
		deviceStorage.store('sessionsListControl.localSectionOrder', JSON.stringify({ order: ['workspace:vscode'], promoted: [] }), StorageScope.PROFILE, StorageTarget.MACHINE);
		deviceStorage.store('sessionsListControl.sectionOrder', JSON.stringify({ order: ['workspace:synced'], promoted: [] }), StorageScope.PROFILE, StorageTarget.USER);
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false }));
		const { groups, order } = loadDevice(deviceStorage);

		assert.deepStrictEqual({
			groups: groups.getGroups().map(group => group.name),
			order: order.capturePositions([]).order,
			merged: deviceStorage.getBoolean('sessionsListControl.localGroups.mergedIntoApplication', StorageScope.PROFILE, false),
		}, { groups: ['Shared'], order: [], merged: false });
	});

	test('merges older profile state without adopting what the profile deleted, without losing bookkeeping, and skipping malformed groups', () => {
		const deviceStorage = disposables.add(new InMemoryStorageService());
		// The profile's older build adopted the synced groups and deleted them, which its ownership records.
		deviceStorage.store('sessionsListControl.groups', JSON.stringify({ groups: [{ id: 'deleted', name: 'Deleted', createdAt: 1 }], membership: {} }), StorageScope.PROFILE, StorageTarget.USER);
		deviceStorage.store('sessionsListControl.localGroups.ownedByDevice', true, StorageScope.PROFILE, StorageTarget.MACHINE);
		// Bookkeeping of this build, and of an older default-profile build after a downgrade.
		deviceStorage.store('sessionsListControl.localGroups.bookkeeping', JSON.stringify({ groups: [], membership: {}, explicitlyUngroupedSessionIds: ['a'] }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		deviceStorage.store('sessionsListControl.localGroups', JSON.stringify({ groups: [null], membership: {}, explicitlyUngroupedSessionIds: ['b'] }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { groups } = loadDevice(deviceStorage);

		const loaded = ['a', 'b'].map(sessionId => groups.isExplicitlyUngrouped(sessionId));
		// The session b recorded by the older build is deleted, which a later load keeps.
		sessionDeletedEmitter.fire(createSession('b'));
		const reloaded = loadDevice(deviceStorage).groups;

		assert.deepStrictEqual({
			groups: groups.getGroups().map(group => group.name),
			loaded,
			reloaded: ['a', 'b'].map(sessionId => reloaded.isExplicitlyUngrouped(sessionId)),
		}, { groups: [], loaded: [true, true], reloaded: [true, false] });
	});

	test('a window of another profile that adopts synced groups keeps a restored session ungrouped that a window of this profile saw archived', () => {
		const deviceStorage = disposables.add(new InMemoryStorageService());
		const creator = createSession('creator');
		sessions = [creator, createSession('created', true, creator.resource)];
		loadDevice(deviceStorage);
		sessions = [creator, createSession('created', false, creator.resource)];
		// A window of another profile, which has none of the first profile's state, and where Settings Sync downloads the
		// groups of a device that grouped the created session.
		deviceStorage.remove('sessionsListControl.localGroups', StorageScope.PROFILE);
		deviceStorage.store('sessionsListControl.groups', JSON.stringify({
			groups: [{ id: 'synced', name: 'Synced', createdAt: 1 }],
			membership: { creator: 'synced', created: 'synced' },
		}), StorageScope.PROFILE, StorageTarget.USER);
		const { groups } = loadDevice(deviceStorage);

		assert.deepStrictEqual(['creator', 'created'].map(sessionId => groups.getGroupOfSession(sessionId)), ['synced', undefined]);
	});

	test('a window keeps the sessions that another open window left ungrouped before the device has groups', () => {
		// Another window records that its archived session left its group.
		storageService.store('sessionsListControl.localGroups.bookkeeping', JSON.stringify({ groups: [], membership: {}, explicitlyUngroupedSessionIds: ['other'] }), StorageScope.APPLICATION, StorageTarget.MACHINE, true);
		const archived = createSession('archived', true);
		sessions = [archived];
		sessionsChangedEmitter.fire({ added: [archived], removed: [], changed: [] });

		assert.deepStrictEqual(JSON.parse(storageService.get('sessionsListControl.localGroups.bookkeeping', StorageScope.APPLICATION) ?? '{}').explicitlyUngroupedSessionIds.sort(), ['archived', 'other']);
	});

	test('a window takes the groups and top-level order that another window stores', () => {
		const kept = service.createGroup('Kept', ['s1']);
		const deleted = service.createGroup('Deleted', ['s2']);
		service.setPendingNewSessionGroup(deleted.id);
		const events: ISessionGroupsChangeEvent[] = [];
		disposables.add(service.onDidChange(event => events.push(event)));
		let orderChanges = 0;
		disposables.add(orderService.onDidChange(() => orderChanges++));

		// This window still sees s4 archived, which the other window unarchived.
		sessions = [createSession('s4', true)];
		// Another window deletes a group, moves sessions, and orders the sections.
		storageService.store('sessionsListControl.localGroups', JSON.stringify({ groups: [kept], membership: { s1: kept.id, s3: kept.id, s4: kept.id } }), StorageScope.APPLICATION, StorageTarget.MACHINE, true);
		storageService.store('sessionsListControl.localSectionOrder', JSON.stringify({ order: ['workspace:vscode', getSessionGroupSectionId(kept.id)], promoted: [] }), StorageScope.APPLICATION, StorageTarget.MACHINE, true);

		assert.deepStrictEqual({
			groups: service.getGroups().map(group => group.name),
			membership: ['s1', 's2', 's3', 's4'].map(sessionId => service.getGroupOfSession(sessionId)),
			pending: service.getPendingNewSessionGroup(),
			events: events.map(event => ({ groupsChanged: event.groupsChanged, membershipChanged: [...event.membershipChanged].sort(), external: event.external })),
			order: orderService.resolveOrder([getSessionGroupSectionId(kept.id), 'workspace:vscode']),
			orderChanges,
		}, {
			groups: ['Kept'],
			membership: [kept.id, undefined, kept.id, kept.id],
			pending: undefined,
			events: [{ groupsChanged: true, membershipChanged: ['s2', 's3', 's4'], external: true }],
			order: ['workspace:vscode', getSessionGroupSectionId(kept.id)],
			orderChanges: 1,
		});
	});

	/** Each group's name mapped to its parent's name, or `null` for a top-level group. */
	function describeNesting(groupsService: SessionGroupsService): Record<string, string | null> {
		return Object.fromEntries(groupsService.getGroups().map(group => [group.name, group.parentId === undefined ? null : groupsService.getGroup(group.parentId)?.name ?? '(missing)']));
	}

	test('nests groups at any depth, never in themselves or their subgroups, and persists the nesting', () => {
		const release = service.createGroup('Release');
		const hotfixes = service.createGroup('Hotfixes', [], release.id);
		const urgent = service.createGroup('Urgent', [], hotfixes.id);
		service.createGroup('Unknown parent', [], 'missing');
		const triage = service.createGroup('Triage');

		service.moveGroup(release.id, urgent.id);
		service.moveGroup(hotfixes.id, hotfixes.id);
		service.moveGroup(triage.id, urgent.id);
		service.moveGroup(hotfixes.id, undefined);
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({ nesting: describeNesting(service), reloaded: describeNesting(reloaded) }, {
			nesting: { 'Unknown parent': null, Release: null, Hotfixes: null, Urgent: 'Hotfixes', Triage: 'Urgent' },
			reloaded: { 'Unknown parent': null, Release: null, Hotfixes: null, Urgent: 'Hotfixes', Triage: 'Urgent' },
		});
	});

	/** Replaces the service with one that loads the given groups. */
	function loadGroups(groups: readonly { readonly id: string; readonly name: string; readonly createdAt: number; readonly parentId?: string }[]): void {
		storageService.store('sessionsListControl.localGroups', JSON.stringify({ groups, membership: {} }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));
	}

	/** The group names in display order, each subgroup indented under its parent. */
	function outline(groupsService: SessionGroupsService, parentId?: string, indent = ''): string[] {
		return groupsService.getTree().getSubgroups(parentId).flatMap(group => [`${indent}${group.name}`, ...outline(groupsService, group.id, `${indent}  `)]);
	}

	test('places a moved group next to a sibling or first among its new siblings, without reordering other groups, and persists the order', () => {
		loadGroups([
			{ id: 'release', name: 'Release', createdAt: 1 },
			{ id: 'docs', name: 'Docs', createdAt: 2, parentId: 'release' },
			{ id: 'hotfixes', name: 'Hotfixes', createdAt: 3, parentId: 'release' },
			{ id: 'urgent', name: 'Urgent', createdAt: 4, parentId: 'release' },
			{ id: 'other', name: 'Other', createdAt: 5 },
			{ id: 'triage', name: 'Triage', createdAt: 6 },
		]);
		let events = 0;
		disposables.add(service.onDidChange(e => events += e.groupsChanged ? 1 : 0));
		const byDefault = outline(service);

		service.moveGroup('docs', 'release', { siblingId: 'urgent', position: 'before' });
		service.moveGroup('docs', 'release', { siblingId: 'urgent', position: 'before' });
		// The sessions list moves Release to the top of its top-level headers.
		const topLevelIds = service.getTree().getSubgroups(undefined).map(group => getSessionGroupSectionId(group.id));
		orderService.reorder(topLevelIds, getSessionGroupSectionId('release'), getSessionGroupSectionId('triage'), 'before');
		service.moveGroup('triage', 'release', { siblingId: 'urgent', position: 'after' });
		service.moveGroup('hotfixes', 'urgent');
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({ byDefault, moved: outline(service), events, reloaded: outline(reloaded) }, {
			byDefault: ['Triage', 'Other', 'Release', '  Urgent', '  Hotfixes', '  Docs'],
			moved: ['Release', '  Docs', '  Urgent', '    Hotfixes', '  Triage', 'Other'],
			events: 3,
			reloaded: ['Release', '  Docs', '  Urgent', '    Hotfixes', '  Triage', 'Other'],
		});
	});

	test('restoring deleted groups restores their order among their siblings', () => {
		loadGroups([
			{ id: 'release', name: 'Release', createdAt: 1 },
			{ id: 'docs', name: 'Docs', createdAt: 2, parentId: 'release' },
			{ id: 'hotfixes', name: 'Hotfixes', createdAt: 3, parentId: 'release' },
			{ id: 'urgent', name: 'Urgent', createdAt: 4, parentId: 'release' },
			{ id: 'a', name: 'A', createdAt: 5, parentId: 'urgent' },
			{ id: 'b', name: 'B', createdAt: 6, parentId: 'urgent' },
		]);
		service.moveGroup('docs', 'release', { siblingId: 'urgent', position: 'after' });
		service.moveGroup('a', 'urgent', { siblingId: 'b', position: 'before' });
		const beforeDelete = outline(service);

		const deleted = service.deleteGroup('urgent')!;
		// Since the deletion, Hotfixes moved above Docs.
		service.moveGroup('hotfixes', 'release', { siblingId: 'docs', position: 'before' });
		service.restoreGroups(deleted);

		assert.deepStrictEqual({ beforeDelete, restored: outline(service) }, {
			beforeDelete: ['Release', '  Urgent', '    A', '    B', '  Docs', '  Hotfixes'],
			restored: ['Release', '  Urgent', '    A', '    B', '  Hotfixes', '  Docs'],
		});
	});

	test('persists grouping sections and subgroups in one child order without changing session memberships', () => {
		const parent = service.createGroup('Parent');
		const child = service.createGroup('Child', [], parent.id);
		service.moveSection('workspace:Alpha', parent.id);
		service.moveSection('repository:microsoft/vscode', parent.id);
		service.moveSection('environment:local', parent.id, { siblingId: 'workspace:Alpha', position: 'after' });
		service.moveGroup(child.id, parent.id, { siblingId: 'repository:microsoft/vscode', position: 'after' });
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		const state = (groups: SessionGroupsService) => ({
			children: groups.getChildIds(parent.id),
			subgroups: groups.getTree().getSubgroups(parent.id).map(group => group.id),
			parents: ['workspace:Alpha', 'repository:microsoft/vscode', 'environment:local'].map(id => groups.getGroupOfSection(id)),
			sessions: groups.getSessionIdsInGroup(parent.id),
		});
		const expected = {
			children: ['repository:microsoft/vscode', child.id, 'workspace:Alpha', 'environment:local'],
			subgroups: [child.id],
			parents: [parent.id, parent.id, parent.id],
			sessions: [],
		};

		assert.deepStrictEqual({ current: state(service), reloaded: state(reloaded) }, { current: expected, reloaded: expected });
	});

	test('a renamed grouping section keeps its group and its place in one change that changes no group, and a placement its new id has stays', () => {
		const parent = service.createGroup('Parent');
		const other = service.createGroup('Other');
		service.moveSection('workspace:a', parent.id);
		service.moveSection('workspace:old', parent.id);
		service.moveSection('workspace:z', parent.id);
		service.moveSection('workspace:placed', other.id);
		service.moveSection('workspace:former', parent.id);
		const events: ISessionGroupsChangeEvent[] = [];
		disposables.add(service.onDidChange(e => events.push(e)));
		service.renameSection('workspace:old', 'workspace:new');
		service.renameSection('workspace:former', 'workspace:placed');
		service.renameSection('workspace:unplaced', 'workspace:other');
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({
			children: reloaded.getChildIds(parent.id),
			parents: ['workspace:old', 'workspace:new', 'workspace:former', 'workspace:placed'].map(id => reloaded.getGroupOfSection(id)),
			events: events.map(e => e.groupsChanged),
		}, {
			// In the place the former id had
			children: ['workspace:z', 'workspace:new', 'workspace:a'],
			parents: [undefined, parent.id, undefined, other.id],
			events: [false, false],
		});
	});

	test('refreshes indexed child lookups after group and section changes', () => {
		loadGroups([
			{ id: 'first', name: 'First', createdAt: 1 },
			{ id: 'second', name: 'Second', createdAt: 2 },
		]);
		const state = (groups = service) => ['first', 'second'].map(id => ({
			children: groups.getChildIds(id),
			sections: groups.getSectionIdsInGroup(id),
		}));
		const empty = state();
		const child = service.createGroup('Child', [], 'first');
		service.moveSection('workspace:Alpha', 'first');
		service.moveSection('environment:local', 'first');
		const created = state();
		service.moveGroup(child.id, 'second');
		service.moveSection('workspace:Alpha', 'second');
		const moved = state();
		const deleted = service.deleteGroup('first')!;
		const removed = state();
		service.restoreGroups(deleted);
		const restored = state();
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		const expectedRestored = [
			{ children: ['environment:local'], sections: ['environment:local'] },
			{ children: ['workspace:Alpha', child.id], sections: ['workspace:Alpha'] },
		];

		assert.deepStrictEqual({ empty, created, moved, removed, restored, reloaded: state(reloaded) }, {
			empty: [{ children: [], sections: [] }, { children: [], sections: [] }],
			created: [
				{ children: ['environment:local', 'workspace:Alpha', child.id], sections: ['workspace:Alpha', 'environment:local'] },
				{ children: [], sections: [] },
			],
			moved: expectedRestored,
			removed: [{ children: [], sections: [] }, expectedRestored[1]],
			restored: expectedRestored,
			reloaded: expectedRestored,
		});
	});

	test('moves sections between groups and back to the top level, rejecting missing parents', () => {
		const first = service.createGroup('First');
		const second = service.createGroup('Second');
		service.moveSection('workspace:Alpha', first.id);
		service.moveSection('workspace:Alpha', second.id);
		service.moveSection('workspace:Alpha', 'missing');
		const moved = { parent: service.getGroupOfSection('workspace:Alpha'), first: service.getChildIds(first.id), second: service.getChildIds(second.id) };
		service.moveSection('workspace:Alpha', undefined);
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({ moved, removed: service.getGroupOfSection('workspace:Alpha'), reloaded: reloaded.getGroupOfSection('workspace:Alpha') }, {
			moved: { parent: second.id, first: [], second: ['workspace:Alpha'] },
			removed: undefined,
			reloaded: undefined,
		});
	});

	test('projects group ordering from mixed child ordering without treating sections as subgroups', () => {
		loadGroups([
			{ id: 'parent', name: 'Parent', createdAt: 1 },
			{ id: 'a', name: 'A', createdAt: 2, parentId: 'parent' },
			{ id: 'b', name: 'B', createdAt: 3, parentId: 'parent' },
			{ id: 'c', name: 'C', createdAt: 4, parentId: 'parent' },
		]);
		service.moveSection('workspace:Alpha', 'parent', { siblingId: 'b', position: 'after' });
		service.moveSection('environment:local', 'parent', { siblingId: 'c', position: 'before' });
		service.moveGroup('a', 'parent', { siblingId: 'environment:local', position: 'before' });
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
		const state = (groups: SessionGroupsService) => ({
			children: groups.getChildIds('parent'),
			subgroups: groups.getTree().getSubgroups('parent').map(group => group.id),
		});
		const expected = { children: ['a', 'environment:local', 'c', 'b', 'workspace:Alpha'], subgroups: ['a', 'c', 'b'] };

		assert.deepStrictEqual({ current: state(service), reloaded: state(reloaded) }, { current: expected, reloaded: expected });
	});

	test('deleting and restoring groups releases sections and restores only sections that have not moved elsewhere', () => {
		const parent = service.createGroup('Parent');
		const child = service.createGroup('Child', [], parent.id);
		const other = service.createGroup('Other');
		service.moveSection('workspace:Alpha', parent.id);
		service.moveSection('repository:microsoft/vscode', child.id);
		service.moveSection('environment:local', parent.id);
		const ids = ['workspace:Alpha', 'repository:microsoft/vscode', 'environment:local'];
		const deleted = service.deleteGroup(parent.id)!;
		const released = ids.map(id => service.getGroupOfSection(id));
		service.moveSection('workspace:Alpha', other.id);
		service.restoreGroups(deleted);
		const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual({
			released,
			restored: ids.map(id => service.getGroupOfSection(id)),
			reloaded: ids.map(id => reloaded.getGroupOfSection(id)),
		}, {
			released: [undefined, undefined, undefined],
			restored: [other.id, child.id, parent.id],
			reloaded: [other.id, child.id, parent.id],
		});
	});

	test('deleting a group deletes its subgroups, and restoring them restores the memberships that are still free', () => {
		sessions = ['s1', 's2', 's3', 's4'].map(id => createSession(id));
		const release = service.createGroup('Release', ['s1']);
		const hotfixes = service.createGroup('Hotfixes', ['s2', 's3'], release.id);
		service.createGroup('Urgent', ['s4'], hotfixes.id);
		const other = service.createGroup('Other');
		const membership = () => Object.fromEntries(sessions.map(session => [session.sessionId, service.getGroup(service.getGroupOfSession(session.sessionId) ?? '')?.name ?? null]));

		const deleted = service.deleteGroup(release.id)!;
		const afterDelete = { nesting: describeNesting(service), membership: membership() };
		// Since the deletion, s2 joined another group and s3 was marked done.
		service.addToGroup('s2', other.id);
		sessions[2] = createSession('s3', true);
		service.restoreGroups(deleted);

		assert.deepStrictEqual({
			deleted: deleted.groups.map(group => group.name),
			afterDelete,
			restored: { nesting: describeNesting(service), membership: membership() },
		}, {
			deleted: ['Release', 'Hotfixes', 'Urgent'],
			afterDelete: { nesting: { Other: null }, membership: { s1: null, s2: null, s3: null, s4: null } },
			restored: {
				nesting: { Other: null, Urgent: 'Hotfixes', Hotfixes: 'Release', Release: null },
				membership: { s1: 'Release', s2: 'Other', s3: null, s4: 'Urgent' },
			},
		});
	});

	test('a restored group whose parent was deleted since becomes a top-level group', () => {
		const release = service.createGroup('Release');
		const hotfixes = service.createGroup('Hotfixes', [], release.id);

		const deleted = service.deleteGroup(hotfixes.id)!;
		service.deleteGroup(release.id);
		service.restoreGroups(deleted);

		assert.deepStrictEqual(describeNesting(service), { Hotfixes: null });
	});

	test('loading makes groups whose stored parent is missing or loops back top-level groups', () => {
		storageService.store('sessionsListControl.localGroups', JSON.stringify({
			groups: [
				{ id: 'orphan', name: 'Orphan', createdAt: 1, parentId: 'missing' },
				{ id: 'a', name: 'A', createdAt: 2, parentId: 'b' },
				{ id: 'b', name: 'B', createdAt: 3, parentId: 'a' },
				{ id: 'self', name: 'Self', createdAt: 4, parentId: 'self' },
				{ id: 'child', name: 'Child', createdAt: 5, parentId: 'a' },
			],
			membership: {},
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);

		service.dispose();
		service = disposables.add(instantiationService.createInstance(SessionGroupsService));

		assert.deepStrictEqual(describeNesting(service), { Child: 'A', Self: null, B: null, A: 'B', Orphan: null });
	});

	test('the group tree reads a hierarchy whose parents loop back without looping', () => {
		const tree = new SessionGroupTree([
			{ id: 'a', name: 'A', createdAt: 1, parentId: 'b' },
			{ id: 'b', name: 'B', createdAt: 2, parentId: 'a' },
			{ id: 'top', name: 'Top', createdAt: 3 },
		]);

		assert.deepStrictEqual({
			topLevel: tree.getSubgroups(undefined).map(group => group.id),
			path: tree.getPath('a').map(group => group.id),
			subtree: tree.getSubtree('a').map(group => group.id),
		}, {
			topLevel: ['top'],
			path: ['b', 'a'],
			subtree: ['a', 'b'],
		});
	});

	test('pending new session group binds the next started session', () => {
		const a = service.createGroup('A');
		service.setPendingNewSessionGroup(a.id);

		sendNewSession('started');

		assert.strictEqual(service.getGroupOfSession('started'), a.id);
		assert.deepStrictEqual(service.getSessionIdsInGroup(a.id), ['started']);
	});

	test('pending group applies while a provisional new session is published', () => {
		const a = service.createGroup('A');
		const draft = createSession('draft');
		const committed = createSession('committed');
		service.setPendingNewSessionGroup(a.id);
		sessions = [draft];
		inFlightSessions = [draft];

		sessionsChangedEmitter.fire({ added: [draft], removed: [], changed: [] });

		assert.strictEqual(service.getGroupOfSession(draft.sessionId), a.id);
		assert.deepStrictEqual(service.getSessionIdsInGroup(a.id), [draft.sessionId]);

		newDraftSessionReplacedEmitter.fire({ from: draft, to: committed });
		sessions = [committed];
		sessionsChangedEmitter.fire({ added: [], removed: [draft], changed: [committed] });
		willSendRequestEmitter.fire(committed);
		sessionStartedEmitter.fire(committed);

		assert.deepStrictEqual({
			draftGroup: service.getGroupOfSession(draft.sessionId),
			committedGroup: service.getGroupOfSession(committed.sessionId),
			groupMembers: service.getSessionIdsInGroup(a.id),
		}, {
			draftGroup: undefined,
			committedGroup: a.id,
			groupMembers: [committed.sessionId],
		});
	});

	test('failed provisional new session clears transient group placement', () => {
		const a = service.createGroup('A');
		const draft = createSession('draft');
		service.setPendingNewSessionGroup(a.id);
		sessions = [draft];
		inFlightSessions = [draft];
		sessionsChangedEmitter.fire({ added: [draft], removed: [], changed: [] });

		sessions = [];
		inFlightSessions = [];
		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [] });

		assert.strictEqual(service.getGroupOfSession(draft.sessionId), undefined);
		assert.deepStrictEqual(service.getSessionIdsInGroup(a.id), []);
	});

	test('moving a provisional session overrides its pending group', () => {
		const a = service.createGroup('A');
		const b = service.createGroup('B');
		const draft = createSession('draft');
		service.setPendingNewSessionGroup(a.id);
		sessions = [draft];
		inFlightSessions = [draft];
		sessionsChangedEmitter.fire({ added: [draft], removed: [], changed: [] });

		service.addToGroup(draft.sessionId, b.id);
		sessionStartedEmitter.fire(draft);

		assert.deepStrictEqual({
			group: service.getGroupOfSession(draft.sessionId),
			aMembers: service.getSessionIdsInGroup(a.id),
			bMembers: service.getSessionIdsInGroup(b.id),
		}, {
			group: b.id,
			aMembers: [],
			bMembers: [draft.sessionId],
		});
	});

	test('removing a provisional session prevents its pending group from returning', () => {
		const a = service.createGroup('A');
		const draft = createSession('draft');
		service.setPendingNewSessionGroup(a.id);
		sessions = [draft];
		inFlightSessions = [draft];
		sessionsChangedEmitter.fire({ added: [draft], removed: [], changed: [] });

		service.removeFromGroup(draft.sessionId);
		sessionStartedEmitter.fire(draft);

		assert.strictEqual(service.getGroupOfSession(draft.sessionId), undefined);
		assert.deepStrictEqual(service.getSessionIdsInGroup(a.id), []);
	});

	test('pending group follows the draft as it graduates to a committed id', () => {
		const a = service.createGroup('A');
		service.setPendingNewSessionGroup(a.id);

		sendNewSession('draft', 'committed');

		assert.strictEqual(service.getGroupOfSession('committed'), a.id);
		assert.strictEqual(service.getGroupOfSession('draft'), undefined);
	});

	test('pending new session group is consumed once', () => {
		const a = service.createGroup('A');
		service.setPendingNewSessionGroup(a.id);

		sendNewSession('s1');
		sendNewSession('s2');

		assert.strictEqual(service.getGroupOfSession('s1'), a.id);
		assert.strictEqual(service.getGroupOfSession('s2'), undefined);
	});

	test('a concurrent send for another group does not rebind an in-flight send', () => {
		const a = service.createGroup('A');
		const b = service.createGroup('B');

		// Dispatch a send for A, then arm B before A's start commits.
		service.setPendingNewSessionGroup(a.id);
		willSendRequestEmitter.fire(createSession('a-draft'));
		service.setPendingNewSessionGroup(b.id);

		sessionStartedEmitter.fire(createSession('a-draft'));

		assert.strictEqual(service.getGroupOfSession('a-draft'), a.id);
		assert.strictEqual(service.getGroupOfSession('b-draft'), undefined);
	});

	test('a request of the main composer takes the pending group as its draft is published; its later events, such as after a preparation that outlasted the composer\'s draft, do not take a group picked since for another draft', () => {
		const a = service.createGroup('A');
		const b = service.createGroup('B');
		// As the management service publishes a draft while its request runs, also its prepared replacement.
		const publish = (session: ISession) => {
			sessions = [...sessions, session];
			inFlightSessions = [...inFlightSessions, session];
			sessionsChangedEmitter.fire({ added: [session], removed: [], changed: [] });
		};
		const prepare = (draft: ISession, prepared: ISession) => {
			newDraftSessionReplacedEmitter.fire({ from: draft, to: prepared });
			publish(prepared);
			sessions = sessions.filter(session => session !== draft);
			inFlightSessions = inFlightSessions.filter(session => session !== draft);
			sessionsChangedEmitter.fire({ added: [], removed: [], changed: [] });
			willSendRequestEmitter.fire(prepared);
			sessionStartedEmitter.fire(prepared);
		};
		const grouped = createSession('grouped');
		const ungrouped = createSession('ungrouped');

		service.setPendingNewSessionGroup(a.id);
		publish(grouped);
		publish(ungrouped);
		// New Session in group B while both still prepare
		service.setPendingNewSessionGroup(b.id);
		prepare(ungrouped, createSession('ungrouped-prepared'));
		prepare(grouped, createSession('grouped-prepared'));
		sendNewSession('next');

		assert.deepStrictEqual({
			grouped: service.getGroupOfSession('grouped-prepared'),
			ungrouped: service.getGroupOfSession('ungrouped-prepared'),
			next: service.getGroupOfSession('next'),
		}, {
			grouped: a.id,
			ungrouped: undefined,
			next: b.id,
		});
	});

	test('discarding the new session clears the pending group', () => {
		const a = service.createGroup('A');
		service.setPendingNewSessionGroup(a.id);

		newSessionDiscardedEmitter.fire(createSession('draft'));
		sendNewSession('unrelated');

		assert.strictEqual(service.getGroupOfSession('unrelated'), undefined);
		assert.deepStrictEqual(service.getSessionIdsInGroup(a.id), []);
	});

	test('pending group for a non-existent group is ignored', () => {
		service.setPendingNewSessionGroup('missing');
		sendNewSession('s1');
		assert.strictEqual(service.getGroupOfSession('s1'), undefined);
	});

	test('deleting the pending group clears the pending intent', () => {
		const a = service.createGroup('A');
		service.setPendingNewSessionGroup(a.id);
		service.deleteGroup(a.id);

		const b = service.createGroup('B');
		sendNewSession('s1');

		assert.strictEqual(service.getGroupOfSession('s1'), undefined);
		assert.deepStrictEqual(service.getSessionIdsInGroup(b.id), []);
	});

	suite('new-session draft slots', () => {

		function slot(id: string): INewSessionDraftSlot {
			return upcastPartial<INewSessionDraftSlot>({ id });
		}

		/** Accepts a request of `owner` for `draftId`, as the management service does before `onWillSendRequest`. */
		function accept(owner: INewSessionDraftSlot, draftId: string, background = false): void {
			owners.set(draftId, owner);
			requestAcceptedEmitter.fire({ session: createSession(draftId), owner, background });
			willSendRequestEmitter.fire(createSession(draftId));
		}

		/** Ends the request of `sessionId`, starting its session when `started`. */
		function end(owner: INewSessionDraftSlot, sessionId: string, started: boolean): void {
			if (started) {
				sessionStartedEmitter.fire(createSession(sessionId));
			}
			requestEndedEmitter.fire({ session: createSession(sessionId), owner, started, readopted: false });
			owners.delete(sessionId);
		}

		test('the main composer\'s pending group survives a send and a discard of a slot without a group, and its next send joins it', () => {
			const a = service.createGroup('A');
			const other = slot('other');
			service.setPendingNewSessionGroup(a.id);

			accept(other, 'other-sent');
			end(other, 'other-sent', true);
			owners.set('other-draft', other);
			newSessionDiscardedEmitter.fire(createSession('other-draft'));
			owners.set('main-draft', mainSlot);
			sendNewSession('main-draft');

			assert.deepStrictEqual({
				otherSent: service.getGroupOfSession('other-sent'),
				mainSent: service.getGroupOfSession('main-draft'),
			}, {
				otherSent: undefined,
				mainSent: a.id,
			});
		});

		test('every send of a slot joins its group, through preparation and graduation and in either completion order', () => {
			const g = service.createGroup('G');
			const s = slot('s');
			disposables.add(service.setDraftSlotGroup(s.id, g.id));

			accept(s, 'first', true);
			accept(s, 'second', true);
			newDraftSessionReplacedEmitter.fire({ from: createSession('first'), to: createSession('first-prepared') });
			owners.set('first-prepared', s);
			sessionReplacedEmitter.fire({ from: createSession('second'), to: createSession('second-committed') });
			const whileSending = service.getSessionIdsInGroup(g.id).sort();
			end(s, 'second-committed', true);
			end(s, 'first-prepared', true);

			assert.deepStrictEqual({
				whileSending,
				members: service.getSessionIdsInGroup(g.id).sort(),
			}, {
				whileSending: ['first-prepared', 'second-committed'],
				members: ['first-prepared', 'second-committed'],
			});
		});

		test('a failed send of a slot drops its group, and the retried send joins it once', () => {
			const g = service.createGroup('G');
			const s = slot('s');
			disposables.add(service.setDraftSlotGroup(s.id, g.id));

			accept(s, 'retried');
			end(s, 'retried', false);
			const afterFailure = service.getGroupOfSession('retried');
			accept(s, 'retried');
			end(s, 'retried', true);

			assert.deepStrictEqual({ afterFailure, members: service.getSessionIdsInGroup(g.id) }, { afterFailure: undefined, members: ['retried'] });
		});

		test('a send of a slot keeps its group while its session is not listed', () => {
			const g = service.createGroup('G');
			const s = slot('s');
			disposables.add(service.setDraftSlotGroup(s.id, g.id));

			accept(s, 'unlisted', true);
			sessionsChangedEmitter.fire({ added: [], removed: [], changed: [] });
			const whileUnlisted = service.getGroupOfSession('unlisted');
			end(s, 'unlisted', true);

			assert.deepStrictEqual({ whileUnlisted, afterStart: service.getGroupOfSession('unlisted') }, { whileUnlisted: g.id, afterStart: g.id });
		});

		test('a send of a slot keeps its group while its session drops out of the list, such as while its provider is replaced, and joins it once started; one that ends without starting does not', () => {
			const g = service.createGroup('G');
			const s = slot('s');
			disposables.add(service.setDraftSlotGroup(s.id, g.id));

			accept(s, 'evicted', true);
			sessionsChangedEmitter.fire({ added: [], removed: [createSession('evicted')], changed: [] });
			const whileRemoved = service.getGroupOfSession('evicted');
			end(s, 'evicted', true);
			accept(s, 'deleted', true);
			sessionsChangedEmitter.fire({ added: [], removed: [createSession('deleted')], changed: [] });
			end(s, 'deleted', false);

			assert.deepStrictEqual({ whileRemoved, started: service.getGroupOfSession('evicted'), ended: service.getGroupOfSession('deleted'), members: service.getSessionIdsInGroup(g.id) }, {
				whileRemoved: g.id,
				started: g.id,
				ended: undefined,
				members: ['evicted'],
			});
		});

		test('a slot\'s sends stop joining its group once its group is disposed or deleted', () => {
			const g = service.createGroup('G');
			const h = service.createGroup('H');
			const s = slot('s');
			const t = slot('t');
			service.setDraftSlotGroup(s.id, g.id).dispose();
			disposables.add(service.setDraftSlotGroup(t.id, h.id));
			service.deleteGroup(h.id);

			accept(s, 's-sent');
			end(s, 's-sent', true);
			accept(t, 't-sent');
			end(t, 't-sent', true);

			assert.deepStrictEqual({ s: service.getGroupOfSession('s-sent'), t: service.getGroupOfSession('t-sent') }, { s: undefined, t: undefined });
		});
	});

	suite('promoted chats', () => {

		/** Reports that a nested chat of `source` became the main chat of the new session `promoted`, as a provider does. */
		function promote(source: ISession, promoted: ISession): void {
			chatMovedEmitter.fire({ from: { session: source, chat: URI.parse(`chat://${source.sessionId}-nested`) }, to: { session: promoted, chat: promoted.mainChat.get().resource } });
		}

		/** Reports that a chat of `source` moved into the existing session `destination`, next to its main chat. */
		function moveInto(source: ISession, destination: ISession): void {
			chatMovedEmitter.fire({ from: { session: source, chat: URI.parse(`chat://${source.sessionId}-main`) }, to: { session: destination, chat: URI.parse(`chat://${destination.sessionId}-nested`) } });
		}

		test('a chat promoted to a new session keeps its source session\'s group, also after reload', () => {
			const source = createSessionWithMainChat('source');
			const promoted = createSessionWithMainChat('promoted');
			const group = service.createGroup('Group', [source.sessionId]);
			sessions = [source, promoted];

			promote(source, promoted);
			const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));

			assert.deepStrictEqual({
				promoted: service.getGroupOfSession(promoted.sessionId),
				afterReload: reloaded.getGroupOfSession(promoted.sessionId),
				members: reloaded.getSessionIdsInGroup(group.id).sort(),
			}, {
				promoted: group.id,
				afterReload: group.id,
				members: [promoted.sessionId, source.sessionId],
			});
		});

		test('a chat moved into an existing session leaves the destination\'s placement alone', () => {
			const source = createSessionWithMainChat('source');
			const destination = createSessionWithMainChat('destination');
			service.createGroup('Group', [source.sessionId]);
			sessions = [source, destination];

			moveInto(source, destination);

			assert.deepStrictEqual(service.getGroupOfSession(destination.sessionId), undefined);
		});

		test('a promoted session keeps ordinary placement when its source session has no group or its group was deleted', () => {
			const ungroupedSource = createSessionWithMainChat('ungrouped-source');
			const deletedGroupSource = createSessionWithMainChat('deleted-group-source');
			const fromUngrouped = createSessionWithMainChat('from-ungrouped');
			const fromDeletedGroup = createSessionWithMainChat('from-deleted-group');
			const group = service.createGroup('Group', [deletedGroupSource.sessionId]);
			service.deleteGroup(group.id);
			sessions = [ungroupedSource, deletedGroupSource, fromUngrouped, fromDeletedGroup];

			promote(ungroupedSource, fromUngrouped);
			promote(deletedGroupSource, fromDeletedGroup);

			assert.deepStrictEqual({
				fromUngrouped: service.getGroupOfSession(fromUngrouped.sessionId),
				fromDeletedGroup: service.getGroupOfSession(fromDeletedGroup.sessionId),
			}, {
				fromUngrouped: undefined,
				fromDeletedGroup: undefined,
			});
		});

		test('a chat promoted into a group joins it instead of its source session\'s group, once, while the group and the record exist, also after reload', () => {
			const source = createSessionWithMainChat('source');
			const [intoGroup, alreadyGrouped, afterUse, afterDispose, intoDeletedGroup] = ['into-group', 'already-grouped', 'after-use', 'after-dispose', 'into-deleted-group'].map(id => createSessionWithMainChat(id));
			const sourceGroup = service.createGroup('Source group', [source.sessionId]);
			const target = service.createGroup('Target');
			const deleted = service.createGroup('Deleted');
			service.createGroup('Own group', [alreadyGrouped.sessionId]);
			const chat = URI.parse(`chat://${source.sessionId}-nested`);
			sessions = [source, intoGroup, alreadyGrouped, afterUse, afterDispose, intoDeletedGroup];

			disposables.add(service.setPromotedChatGroup(source.sessionId, chat, target.id));
			promote(source, intoGroup);
			promote(source, afterUse);
			disposables.add(service.setPromotedChatGroup(source.sessionId, chat, target.id));
			promote(source, alreadyGrouped);
			service.setPromotedChatGroup(source.sessionId, chat, target.id).dispose();
			promote(source, afterDispose);
			disposables.add(service.setPromotedChatGroup(source.sessionId, chat, deleted.id));
			service.deleteGroup(deleted.id);
			promote(source, intoDeletedGroup);
			const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));

			assert.deepStrictEqual({
				intoGroup: service.getGroupOfSession(intoGroup.sessionId),
				afterUse: service.getGroupOfSession(afterUse.sessionId),
				alreadyGrouped: service.getGroupOfSession(alreadyGrouped.sessionId),
				afterDispose: service.getGroupOfSession(afterDispose.sessionId),
				intoDeletedGroup: service.getGroupOfSession(intoDeletedGroup.sessionId),
				afterReload: reloaded.getGroupOfSession(intoGroup.sessionId),
			}, {
				intoGroup: target.id,
				afterUse: sourceGroup.id,
				// The user chose the group, so it wins over a placement the session already has.
				alreadyGrouped: target.id,
				afterDispose: sourceGroup.id,
				intoDeletedGroup: sourceGroup.id,
				afterReload: target.id,
			});
		});

		test('a placement the promoted session already has wins over its source session\'s group', () => {
			const source = createSessionWithMainChat('source');
			const alreadyGrouped = createSessionWithMainChat('already-grouped');
			const explicitlyUngrouped = createSessionWithMainChat('explicitly-ungrouped');
			service.createGroup('Source group', [source.sessionId]);
			const ownGroup = service.createGroup('Own group', [alreadyGrouped.sessionId, explicitlyUngrouped.sessionId]);
			service.removeFromGroup(explicitlyUngrouped.sessionId);
			sessions = [source, alreadyGrouped, explicitlyUngrouped];

			promote(source, alreadyGrouped);
			promote(source, explicitlyUngrouped);

			assert.deepStrictEqual({
				alreadyGrouped: service.getGroupOfSession(alreadyGrouped.sessionId),
				explicitlyUngrouped: service.getGroupOfSession(explicitlyUngrouped.sessionId),
			}, {
				alreadyGrouped: ownGroup.id,
				explicitlyUngrouped: undefined,
			});
		});

		test('undoing a promotion ends the promoted session and leaves no membership of it behind, also after reload', () => {
			const source = createSessionWithMainChat('source');
			const promoted = createSessionWithMainChat('promoted');
			const group = service.createGroup('Group', [source.sessionId]);
			sessions = [source, promoted];

			promote(source, promoted);
			const afterPromote = service.getGroupOfSession(promoted.sessionId);
			// Undo moves the promoted session's main chat back into its source session.
			moveInto(promoted, source);
			sessions = [source];
			const reloaded = disposables.add(instantiationService.createInstance(SessionGroupsService));
			const stored = JSON.parse(storageService.get('sessionsListControl.localGroups', StorageScope.APPLICATION) ?? '{}');

			assert.deepStrictEqual({
				afterPromote,
				afterUndo: service.getGroupOfSession(promoted.sessionId),
				stored: { membership: stored.membership, explicitlyUngroupedSessionIds: stored.explicitlyUngroupedSessionIds },
				afterReload: reloaded.getSessionIdsInGroup(group.id),
			}, {
				afterPromote: group.id,
				afterUndo: undefined,
				stored: { membership: { [source.sessionId]: group.id }, explicitlyUngroupedSessionIds: [] },
				afterReload: [source.sessionId],
			});
		});

		test('a session nested under another and promoted back joins the group of the session it was nested under', () => {
			const nested = createSessionWithMainChat('nested');
			const host = createSessionWithMainChat('host');
			const promotedBack = createSessionWithMainChat('promoted-back');
			service.createGroup('Nested group', [nested.sessionId]);
			const hostGroup = service.createGroup('Host group', [host.sessionId]);
			sessions = [nested, host];

			moveInto(nested, host);
			sessions = [host, promotedBack];
			promote(host, promotedBack);

			assert.deepStrictEqual({
				host: service.getGroupOfSession(host.sessionId),
				promotedBack: service.getGroupOfSession(promotedBack.sessionId),
			}, {
				host: hostGroup.id,
				promotedBack: hostGroup.id,
			});
		});
	});
});
