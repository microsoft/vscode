/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ILanguageModelToolsService, IToolImpl, IToolResult } from '../../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { ChatViewId } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { SESSIONS_LIST_AGENT_TOOLS_SETTING, SESSIONS_LIST_INBOX_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionGroup, ISessionGroupsService, SessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionComparison, SessionComparisonParticipantRole } from '../../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { OrganizeSessionsListTool, ReadSessionsListTool, SessionsListTools } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListTools.js';
import { SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { getInboxWorkspaceFilter } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListFilters.js';
import { DEFAULT_SESSIONS_GROUPINGS, ISessionsViewLocator, SessionsView, SessionsViewGroupingState, SessionsViewId } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IAgentHostFilterEntry, IAgentHostFilterService } from '../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { createListHarness, createTestSession } from './sessionsListTestUtils.js';
import { TestSessionsList } from '../../../../../workbench/contrib/sessions/test/browser/views/testSessionsList.js';
import { IWorkbenchEnvironmentService } from '../../../../../workbench/services/environment/common/environmentService.js';

/** The environment of the Agents window, which adopts the Sessions list state of older builds. */
const agentsWindowEnvironment = upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true });

interface ITreeNodeOutput {
	readonly type: string;
	readonly id: string;
	readonly label?: string;
	readonly title?: string;
	readonly collapsed?: boolean;
	readonly current?: boolean;
	readonly hidden?: boolean;
	readonly children?: readonly ITreeNodeOutput[];
}

/** A compact outline of the tree that readSessionsList reports: `id` for headers (`+` when collapsed, `*` for the current session), with their rows. */
function outline(nodes: readonly ITreeNodeOutput[]): unknown[] {
	return nodes.map(node => node.type === 'session'
		? `${node.title}${node.current ? '*' : ''}`
		: { [`${node.label}${node.collapsed ? '+' : ''}`]: outline(node.children ?? []) });
}

function parse(result: IToolResult): { readonly view: Record<string, unknown>; readonly tree: readonly ITreeNodeOutput[]; readonly results: unknown[]; readonly skippedOperations?: number } {
	const part = result.content[0];
	assert.ok(part?.kind === 'text');
	return JSON.parse(part.value);
}

suite('Sessions - Sessions list tools', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(sessions: ISession[], options: { readonly groups?: readonly ISessionGroup[]; readonly memberships?: Record<string, string>; readonly pinnedSessionIds?: ReadonlySet<string>; readonly realListModel?: boolean; readonly embeddedInChatView?: boolean; readonly offeredGroupings?: readonly SessionsGrouping[]; readonly selectedHostProviderIds?: readonly string[]; readonly windowChats?: IObservable<{ readonly isOwn: (session: ISession) => boolean } | undefined>; readonly activeSession?: IObservable<ITestSessionWithChat | undefined>; readonly sessionScope?: IObservable<ReadonlySet<string> | undefined>; readonly comparisons?: readonly ISessionComparison[] } = {}) {
		const harness = createListHarness(disposables, sessions, { liveListModel: true, pinnedSessionIds: options.pinnedSessionIds, comparisons: options.comparisons, activeSession: options.activeSession });
		if (options.selectedHostProviderIds) {
			harness.instantiationService.stub(IAgentHostFilterService, upcastPartial<IAgentHostFilterService>({
				onDidChange: Event.None,
				selectedHost: upcastPartial<IAgentHostFilterEntry>({ providerIds: options.selectedHostProviderIds }),
			}));
		}
		if (options.realListModel) {
			harness.instantiationService.stub(ISessionsListModelService, harness.store.add(harness.instantiationService.createInstance(SessionsListModelService)));
		}
		const configurationService = harness.instantiationService.get(IConfigurationService) as TestConfigurationService;
		void configurationService.setUserConfiguration(SESSIONS_LIST_AGENT_TOOLS_SETTING, true);
		const storageService = harness.instantiationService.get(IStorageService);
		storageService.store('sessionsListControl.localGroups', JSON.stringify({ groups: options.groups ?? [], membership: options.memberships ?? {}, sectionMembership: {} }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const orderService = harness.store.add(new SessionSectionOrderService(storageService, agentsWindowEnvironment));
		harness.instantiationService.stub(ISessionSectionOrderService, orderService);
		harness.instantiationService.stub(ISessionGroupsService, harness.store.add(new SessionGroupsService(storageService, upcastPartial<ISessionsManagementService>({
			onDidChangeSessions: Event.None,
			onDidDeleteSession: Event.None,
			onDidArchiveSession: Event.None,
			onWillSendRequest: Event.None,
			onDidReplaceSession: Event.None,
			onDidReplaceNewDraftSession: Event.None,
			onDidStartSession: Event.None,
			onDidDiscardNewSession: Event.None,
			onDidAcceptNewSessionRequest: Event.None,
			onDidEndNewSessionRequest: Event.None,
			onDidMoveChat: Event.None,
			getSessions: () => harness.managementService.sessions,
			getInFlightNewSessionRequests: () => [],
			getSession: resource => harness.managementService.getSession(resource),
		}), orderService, agentsWindowEnvironment)));

		const state = { grouping: SessionsGrouping.Workspace, sorting: SessionsSorting.Created, compact: false, separateGroupsAndWorkspaces: false };
		const list = harness.store.add(harness.instantiationService.createInstance(TestSessionsList, harness.createContainer(400, 800), {
			grouping: () => state.grouping,
			sorting: () => state.sorting,
			sessionScope: options.sessionScope,
			windowChats: options.windowChats,
			onSessionOpen: () => { },
		}));
		list.layout(800, 400);
		const groupingHost = {
			get currentGrouping() { return state.grouping; },
			set currentGrouping(grouping: SessionsGrouping) { state.grouping = grouping; },
			get grouping() { return state.grouping; },
			get inboxAvailable(): boolean { return Reflect.get(SessionsView.prototype, 'inboxAvailable', this); },
			get canEnterInbox(): boolean { return Reflect.get(SessionsView.prototype, 'canEnterInbox', this); },
			offeredGroupings: DEFAULT_SESSIONS_GROUPINGS,
			configurationService,
			groupingState: new SessionsViewGroupingState(undefined, storageService, configurationService),
			chatEntitlementService: { sentiment: { hidden: false } },
			sessionsControl: list,
			updateHeaderLayout: () => { },
			setGrouping: SessionsView.prototype.setGrouping,
		};
		const view = upcastPartial<SessionsView>({
			sessionsControl: list,
			get grouping() { return state.grouping; },
			get sorting() { return state.sorting; },
			get compact() { return state.compact; },
			get separateGroupsAndWorkspaces() { return state.separateGroupsAndWorkspaces; },
			setSeparateGroupsAndWorkspaces: separate => { state.separateGroupsAndWorkspaces = separate; },
			offersGrouping: grouping => (options.offeredGroupings ?? DEFAULT_SESSIONS_GROUPINGS).includes(grouping),
			setGrouping: grouping => groupingHost.setGrouping(grouping),
			setSorting: sorting => { state.sorting = sorting; list.update(); },
			setCompact: compact => { state.compact = compact; },
			setShowArchived: show => list.setExcludeArchived(!show),
			setWorkspaceGroupCapped: capped => list.setWorkspaceGroupCapped(capped),
			resetFilters: () => { list.resetFilters(); },
		});
		// The Chat view of an editor window embeds the list once it opens, and has no Sessions view
		let embedded: SessionsView | undefined;
		const openedViews: string[] = [];
		harness.instantiationService.stub(IViewsService, upcastPartial<IViewsService>({
			getViewWithId: <T>() => (options.embeddedInChatView ? null : view) as T,
			openView: async <T>(id: string) => {
				openedViews.push(id);
				embedded = options.embeddedInChatView && id === ChatViewId ? view : embedded;
				return null as T;
			},
		}));
		harness.instantiationService.stub(ISessionsViewLocator, upcastPartial<ISessionsViewLocator>({ getEmbeddedView: () => embedded }));

		const invoke = (tool: IToolImpl, parameters: Record<string, unknown>, sessionResource?: URI) => tool.invoke({ callId: 'call', toolId: 'tool', parameters, context: sessionResource && { sessionResource } }, async () => 0, { report: () => { } }, CancellationToken.None);
		const read = harness.instantiationService.createInstance(ReadSessionsListTool);
		const organize = harness.instantiationService.createInstance(OrganizeSessionsListTool);
		return {
			harness,
			list,
			configurationService,
			openedViews,
			invokeRaw: (tool: 'read' | 'organize', parameters: Record<string, unknown>) => invoke(tool === 'read' ? read : organize, parameters),
			read: async (parameters: Record<string, unknown> = {}, sessionResource?: URI) => parse(await invoke(read, parameters, sessionResource)),
			organize: async (...operations: Record<string, unknown>[]) => parse(await invoke(organize, { operations })),
		};
	}

	function session(title: string, minutesAgo: number, workspaceLabel = 'vscode'): ISession {
		return createTestSession(title, { workspaceLabel, createdAt: new Date(Date.now() - minutesAgo * 60_000) }).session;
	}

	test('reads the view options and the list as a tree of sections, nested groups, and sessions', async () => {
		const sessions = [session('Ship notes', 1), session('Fix login', 2), session('Ungrouped', 3), session('Pinned one', 4)];
		const { read } = setup(sessions, {
			groups: [{ id: 'release', name: 'Release', createdAt: 1 }, { id: 'hotfixes', name: 'Hotfixes', createdAt: 2, parentId: 'release' }],
			memberships: { 'Ship notes': 'release', 'Fix login': 'hotfixes' },
			pinnedSessionIds: new Set(['Pinned one']),
		});

		const { view, tree } = await read({}, sessions[2].resource);

		assert.deepStrictEqual({ view: { ...view, filters: undefined }, tree: outline(tree), headerIds: tree.map(node => node.id) }, {
			view: { grouping: 'workspace', sorting: 'created', showArchived: false, sessionsPerSection: 'recent', compact: false, separateGroupsAndWorkspaces: false, externalSection: false, filters: undefined },
			tree: [
				{ 'Pinned+': ['Pinned one'] },
				{ 'Release': [{ 'Hotfixes': ['Fix login'] }, 'Ship notes'] },
				{ 'vscode': ['Ungrouped*'] },
			],
			headerIds: ['pinned', 'group:release', 'workspace:vscode'],
		});
	});

	test('applies a batch that creates nested groups, moves sessions and sections into them, and collapses one', async () => {
		const sessions = [session('Alpha', 1), session('Beta', 2), session('Gamma', 3)];
		const { read, organize, harness } = setup(sessions);

		const { results } = await organize(
			{ action: 'createGroup', name: 'Release', key: 'release', sessions: ['Alpha'] },
			{ action: 'createGroup', name: 'Hotfixes', parent: 'release', key: 'hotfixes', sessions: ['Beta'] },
			{ action: 'moveHeader', id: 'workspace:vscode', parent: 'release', after: 'hotfixes' },
			{ action: 'setCollapsed', id: 'hotfixes', collapsed: true },
			{ action: 'moveSessions', sessions: ['Gamma'], to: 'pinned' },
		);
		const { tree } = await read();

		assert.deepStrictEqual({
			results: results.map(result => ({ ...result as object, id: (result as { id?: string }).id?.replace(/[0-9a-f-]{36}/, '<id>') })),
			tree: outline(tree),
			pinChanges: harness.pinChanges,
		}, {
			results: [
				{ action: 'createGroup', ok: true, id: 'group:<id>' },
				{ action: 'createGroup', ok: true, id: 'group:<id>' },
				{ action: 'moveHeader', ok: true, id: undefined },
				{ action: 'setCollapsed', ok: true, id: undefined },
				{ action: 'moveSessions', ok: true, id: undefined },
			],
			tree: [{ 'Release': [{ 'Hotfixes+': ['Beta'] }, { 'vscode': ['Gamma'] }, 'Alpha'] }],
			pinChanges: [{ sessionId: 'Gamma', pinned: true }],
		});
	});

	test('reads and addresses comparison headers nested beneath their initiating session', async () => {
		const source = session('Source', 1);
		const attempt = session('Attempt', 2);
		const { read, organize } = setup([source, attempt], {
			groups: [{ id: 'comparison', name: 'Comparison', createdAt: 1 }],
			memberships: { Attempt: 'comparison' },
			comparisons: [{
				id: 'comparison', groupId: 'comparison', title: 'Comparison', prompt: 'Review', createdAt: 1,
				originatingChatResource: source.mainChat.get().resource,
				participants: [{
					id: 'attempt', role: SessionComparisonParticipantRole.Attempt, sessionResource: attempt.resource,
					harness: { providerId: 'test', sessionTypeId: 'copilot', label: 'Copilot' },
				}],
			}],
		});
		const tree = (await read()).tree;
		const sourceNode = tree.flatMap(node => node.children ?? []).find(node => node.id === source.sessionId);
		const { results } = await organize({ action: 'setCollapsed', id: 'group:comparison', collapsed: true });
		const comparisonTree = (await read({ headerId: 'group:comparison' })).tree;
		assert.deepStrictEqual({
			nested: sourceNode?.children?.map(node => node.id),
			results,
			comparison: outline(comparisonTree),
		}, {
			nested: ['group:comparison'],
			results: [{ action: 'setCollapsed', ok: true }],
			comparison: [{ 'Comparison+': ['Attempt'] }],
		});
	});

	test('reports capped relocated comparison attempts only beneath their comparison', async () => {
		const source = session('Source', 1, 'Source project');
		const attempts = Array.from({ length: 8 }, (_, index) => session(`Attempt ${index}`, index + 2, 'Attempts'));
		const ordinary = Array.from({ length: 8 }, (_, index) => session(`Ordinary ${index}`, index + 2, 'Attempts'));
		const { read, list, harness } = setup([source, ...attempts, ...ordinary], {
			groups: [{ id: 'source-group', name: 'Source group', createdAt: 1 }, { id: 'comparison', name: 'Comparison', createdAt: 2 }],
			memberships: Object.fromEntries([[source.sessionId, 'source-group'], ...attempts.map(attempt => [attempt.sessionId, 'comparison'])]),
			comparisons: [{
				id: 'comparison', groupId: 'comparison', title: 'Comparison', prompt: 'Review', createdAt: 2,
				workspace: URI.file('/workspace'),
				originatingChatResource: source.mainChat.get().resource,
				participants: attempts.map((attempt, index) => ({
					id: `attempt-${index}`, role: SessionComparisonParticipantRole.Attempt, sessionResource: attempt.resource,
					harness: { providerId: 'test', sessionTypeId: 'copilot', label: 'Copilot' },
				})),
			}],
		});
		harness.instantiationService.get(IStorageService).store('sessionsListControl.sessionGroupExpansionState', JSON.stringify({ 'group:comparison': false }), StorageScope.PROFILE, StorageTarget.USER);
		list.update();
		const cappedAttempt = attempts.at(-1)!;
		const findPaths = (nodes: readonly ITreeNodeOutput[], parent: readonly string[] = []): { path: readonly string[]; hidden?: boolean }[] =>
			nodes.flatMap(node => [
				...(node.id === cappedAttempt.sessionId ? [{ path: [...parent, node.id], hidden: node.hidden }] : []),
				...findPaths(node.children ?? [], [...parent, node.id]),
			]);
		assert.deepStrictEqual(findPaths((await read()).tree), [{
			path: ['group:source-group', source.sessionId, 'group:comparison', cappedAttempt.sessionId], hidden: true,
		}]);
	});

	test('reorders attached comparisons through the list tool without adopting the source custom group', async () => {
		const source = session('Source', 1);
		const attempts = [session('First', 2), session('Second', 3)];
		const comparisons: ISessionComparison[] = attempts.map((attempt, index) => ({
			id: `comparison-${index}`, groupId: `comparison-${index}`, title: attempt.title.get(), prompt: 'Review',
			createdAt: attempt.createdAt.getTime(), originatingChatResource: source.mainChat.get().resource,
			participants: [{
				id: `attempt-${index}`, role: SessionComparisonParticipantRole.Attempt, sessionResource: attempt.resource,
				harness: { providerId: 'test', sessionTypeId: 'copilot', label: 'Copilot' },
			}],
		}));
		const { read, organize, harness } = setup([source, ...attempts], {
			groups: [{ id: 'source-group', name: 'Source group', createdAt: 1 }, ...comparisons.map(comparison => ({
				id: comparison.groupId, name: comparison.title, createdAt: comparison.createdAt,
			}))],
			memberships: { Source: 'source-group', First: 'comparison-0', Second: 'comparison-1' },
			comparisons,
		});
		const { results } = await organize({ action: 'moveHeader', id: 'group:comparison-1', before: 'group:comparison-0' });
		const sourceNode = (await read()).tree.flatMap(node => node.children ?? []).find(node => node.id === source.sessionId);
		assert.deepStrictEqual({
			results,
			order: sourceNode?.children?.map(node => node.id),
			parents: comparisons.map(comparison => harness.instantiationService.get(ISessionGroupsService).getGroup(comparison.groupId)?.parentId),
		}, {
			results: [{ action: 'moveHeader', ok: true }],
			order: ['group:comparison-1', 'group:comparison-0'],
			parents: [undefined, undefined],
		});
	});

	test('reorders sessions within their group relative to another session or to an edge', async () => {
		const sessions = [session('Newest', 1), session('Middle', 2), session('Oldest', 3)];
		const { read, organize } = setup(sessions, {
			groups: [{ id: 'release', name: 'Release', createdAt: 1 }],
			memberships: { 'Newest': 'release', 'Middle': 'release', 'Oldest': 'release' },
		});

		const before = outline((await read()).tree);
		await organize({ action: 'moveSessions', sessions: ['Oldest'], before: 'Newest' });
		const anchored = outline((await read()).tree);
		await organize({ action: 'moveSessions', sessions: ['Middle'], to: 'group:release', position: 'top' });
		const topAfterManualOrder = outline((await read()).tree);
		await organize({ action: 'moveSessions', sessions: ['Middle'], to: 'group:release', position: 'bottom' });

		assert.deepStrictEqual({ before, anchored, topAfterManualOrder, bottom: outline((await read()).tree) }, {
			before: [{ 'Release': ['Newest', 'Middle', 'Oldest'] }],
			anchored: [{ 'Release': ['Oldest', 'Newest', 'Middle'] }],
			topAfterManualOrder: [{ 'Release': ['Middle', 'Oldest', 'Newest'] }],
			bottom: [{ 'Release': ['Oldest', 'Newest', 'Middle'] }],
		});
	});

	test('changes grouping, sorting, filters, and archived visibility', async () => {
		const { read, organize, list } = setup([session('Alpha', 1)]);

		const { results } = await organize({ action: 'setView', grouping: 'date', sorting: 'updated', showArchived: true, sessionsPerSection: 'all', filters: [{ kind: 'harness', id: 'claude', included: false }] });
		const { view } = await read();

		assert.deepStrictEqual({ results, view: { ...view, filters: undefined }, claudeExcluded: list.filters.isExcluded({ kind: 'harness', id: 'claude' }) }, {
			results: [{ action: 'setView', ok: true }],
			view: { grouping: 'date', sorting: 'updated', showArchived: true, sessionsPerSection: 'all', compact: false, separateGroupsAndWorkspaces: false, externalSection: false, filters: undefined },
			claudeExcluded: true,
		});
	});

	test('separates groups and workspaces under workspace grouping, also for the former Workspaces & Groups grouping', async () => {
		const { read, organize } = setup([session('Alpha', 1)]);

		await organize({ action: 'setView', grouping: 'date', separateGroupsAndWorkspaces: false });
		const legacy = await organize({ action: 'setView', grouping: 'workspacesAndGroups' });
		const afterLegacy = (await read()).view;
		await organize({ action: 'setView', separateGroupsAndWorkspaces: false });

		assert.deepStrictEqual({
			legacy: legacy.results,
			afterLegacy: { grouping: afterLegacy.grouping, separateGroupsAndWorkspaces: afterLegacy.separateGroupsAndWorkspaces },
			off: (await read()).view.separateGroupsAndWorkspaces,
		}, {
			legacy: [{ action: 'setView', ok: true }],
			afterLegacy: { grouping: 'workspace', separateGroupsAndWorkspaces: true },
			off: false,
		});
	});

	test('stops at the first failing operation and reports the rest as skipped', async () => {
		const { organize, harness } = setup([session('Alpha', 1)]);

		const output = await organize(
			{ action: 'setView', filters: [{ kind: 'harness', id: 'unknown-harness', included: false }] },
			{ action: 'createGroup', name: 'Never created' },
		);

		assert.deepStrictEqual({ ...output, groups: harness.instantiationService.get(ISessionGroupsService).getGroups() }, {
			results: [{ action: 'setView', ok: false, error: 'There is no harness filter "unknown-harness". Use the filters that readSessionsList reports.' }],
			skippedOperations: 1,
			hint: 'Operations after the failure did not run. Call readSessionsList to see the current state before retrying.',
			groups: [],
		});
	});

	for (const enabled of [false, true]) {
		test(`Inbox grouping requires the Inbox setting (${enabled})`, async () => {
			const { organize, read, list, configurationService } = setup([session('Alpha', 1)], { realListModel: true });
			await configurationService.setUserConfiguration(SESSIONS_LIST_INBOX_ENABLED_SETTING, enabled);
			list.filters.setExcluded({ kind: 'harness', id: 'claude' }, true);
			const result = await organize({ action: 'setView', grouping: 'inbox', resetFilters: true });
			assert.deepStrictEqual({ results: result.results, grouping: (await read()).view.grouping, excluded: list.filters.isExcluded({ kind: 'harness', id: 'claude' }) }, {
				results: enabled ? [{ action: 'setView', ok: true }] : [{ action: 'setView', ok: false, error: 'Enable sessions.list.inboxEnabled and AI features to use Inbox Mode.' }],
				grouping: enabled ? 'inbox' : 'workspace',
				excluded: !enabled,
			});
		});
	}

	test('reads and organizes the list that the Chat view of an editor window embeds, opening the Chat view once', async () => {
		const { read, organize, openedViews } = setup([session('Alpha', 1), session('Beta', 2)], { embeddedInChatView: true });

		const { results } = await organize({ action: 'createGroup', name: 'Release', sessions: ['Alpha'] });
		const { tree } = await read();

		assert.deepStrictEqual({ ok: results.map(result => (result as { ok: boolean }).ok), tree: outline(tree), openedViews }, {
			ok: [true],
			tree: [{ 'Release': ['Alpha'] }, { 'vscode': ['Beta'] }],
			openedViews: [SessionsViewId, ChatViewId],
		});
	});

	test('refuses to move a session that left the scope of the list, or to position another against it', async () => {
		const scope = observableValue<ReadonlySet<string> | undefined>('scope', undefined);
		const { organize, harness } = setup([session('Alpha', 1), session('Beta', 2)], { sessionScope: scope, realListModel: true });
		scope.set(new Set(['Alpha']), undefined);

		const results = [
			await organize({ action: 'moveSessions', sessions: ['Beta'], to: 'pinned' }),
			await organize({ action: 'moveSessions', sessions: ['Alpha'], before: 'Beta' }),
			await organize({ action: 'createGroup', name: 'Never created', sessions: ['Beta'] }),
			await organize({ action: 'moveSessions', sessions: ['Alpha'], to: 'pinned' }),
		].map(({ results }) => (results as { ok: boolean }[])[0].ok);

		const listModel = harness.instantiationService.get(ISessionsListModelService);
		assert.deepStrictEqual({ results, pinned: harness.managementService.sessions.filter(session => listModel.isSessionPinned(session)).map(session => session.sessionId), groups: harness.instantiationService.get(ISessionGroupsService).getGroups() }, {
			results: [false, false, false, true],
			pinned: ['Alpha'],
			groups: [],
		});
	});

	test('refuses to move a session outside the workspace that the scope bar of Inbox picks', async () => {
		const { organize, list, configurationService, harness } = setup([session('Alpha', 1, 'one'), session('Beta', 2, 'two')], { realListModel: true });
		await configurationService.setUserConfiguration(SESSIONS_LIST_INBOX_ENABLED_SETTING, true);
		await organize({ action: 'setView', grouping: 'inbox' });
		list.filters.setInboxWorkspace(getInboxWorkspaceFilter(harness.managementService.sessions[0]));

		const results = [
			await organize({ action: 'moveSessions', sessions: ['Beta'], to: 'archived' }),
			await organize({ action: 'moveSessions', sessions: ['Alpha'], to: 'pinned' }),
		].map(({ results }) => (results as { ok: boolean }[])[0].ok);

		assert.deepStrictEqual(results, [false, true]);
	});

	test('refuses to move a session of another host than the picked one, except the active session', async () => {
		const alpha = createTestSession('Alpha', { workspaceLabel: 'vscode' }).session;
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const { organize } = setup([alpha, session('Beta', 2)], { realListModel: true, selectedHostProviderIds: ['another-host'], activeSession });
		const move = async () => ((await organize({ action: 'moveSessions', sessions: ['Alpha'], to: 'pinned' })).results as { ok: boolean }[])[0].ok;

		const inactive = await move();
		activeSession.set({ ...alpha, activeChat: alpha.mainChat }, undefined);

		assert.deepStrictEqual({ inactive, active: await move() }, { inactive: false, active: true });
	});

	test('does not pin or group a session once it is stopped while it restores the session', async () => {
		const archived = createTestSession('Alpha', { workspaceLabel: 'vscode', isArchived: true }).session;
		const { harness } = setup([archived], { realListModel: true, groups: [{ id: 'release', name: 'Release', createdAt: 1 }] });
		const listModel = harness.instantiationService.get(ISessionsListModelService);
		const groups = harness.instantiationService.get(ISessionGroupsService);
		const tool = harness.instantiationService.createInstance(OrganizeSessionsListTool);
		const seen: unknown[] = [];
		for (const to of ['pinned', 'group:release']) {
			const restoring = new DeferredPromise<void>();
			const restored = new DeferredPromise<void>();
			harness.managementService.unarchiveSession = () => { void restoring.complete(); return restored.p; };
			const source = harness.store.add(new CancellationTokenSource());
			const result = tool.invoke({ callId: 'call', toolId: 'tool', parameters: { operations: [{ action: 'moveSessions', sessions: ['Alpha'], to }] }, context: undefined }, async () => 0, { report: () => { } }, source.token);
			await restoring.p;
			source.cancel();
			await restored.complete();
			seen.push({ ok: (parse(await result).results[0] as { ok: boolean }).ok, pinned: listModel.isSessionPinned(archived), group: groups.getGroupOfSession('Alpha') });
		}

		assert.deepStrictEqual(seen, [{ ok: false, pinned: false, group: undefined }, { ok: false, pinned: false, group: undefined }]);
	});

	test('refuses to pin a chat of another window that the list does not show, except in Inbox', async () => {
		const chat = createTestSession('Alpha', { isQuickChat: true }).session;
		const { organize, configurationService } = setup([chat], { realListModel: true, windowChats: constObservable({ isOwn: () => false }) });
		await configurationService.setUserConfiguration(SESSIONS_LIST_INBOX_ENABLED_SETTING, true);
		const pin = { action: 'moveSessions', sessions: ['Alpha'], to: 'pinned' };
		const ok = (output: { readonly results: unknown[] }) => output.results.map(result => (result as { ok: boolean }).ok);

		assert.deepStrictEqual({ elsewhere: ok(await organize(pin)), inbox: ok(await organize({ action: 'setView', grouping: 'inbox' }, pin)) }, { elsewhere: [false], inbox: [true, true] });
	});

	test('warns that the list may be incomplete once a tool no longer waits for the sessions', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		// Without a list, whose timers never end: a tool that finds none fails, with the warning if it applies
		const { instantiationService, store } = createListHarness(disposables, []);
		void (instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_LIST_AGENT_TOOLS_SETTING, true);
		instantiationService.stub(IViewsService, upcastPartial<IViewsService>({ getViewWithId: () => null, openView: async () => null }));
		instantiationService.stub(ISessionsViewLocator, upcastPartial<ISessionsViewLocator>({ getEmbeddedView: () => undefined }));
		const contentCounts = async (whenSessionsListed: () => Promise<void>) => {
			const tools: IToolImpl[] = [];
			instantiationService.stub(ILanguageModelToolsService, upcastPartial<ILanguageModelToolsService>({
				registerTool: (_data, impl) => { tools.push(impl); return Disposable.None; },
			}));
			instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({ getProviders: () => [upcastPartial<ISessionsProvider>({ whenSessionsListed })] }));
			store.add(instantiationService.createInstance(SessionsListTools, () => Disposable.None));
			const parameters = { operations: [{ action: 'createGroup', name: 'Never created' }] };
			const results = await Promise.all(tools.map(tool => tool.invoke({ callId: 'call', toolId: 'tool', parameters, context: undefined }, async () => 0, { report: () => { } }, CancellationToken.None)));
			return results.map(result => result.content.length);
		};

		assert.deepStrictEqual({
			loading: await contentCounts(() => new Promise<void>(() => { })),
			listed: await contentCounts(() => Promise.resolve()),
		}, { loading: [2, 2], listed: [1, 1] });
	}));

	test('a tool stopped while a view opens opens no other, and tells that it was cancelled', async () => {
		const { harness, openedViews } = setup([session('Alpha', 1)], { embeddedInChatView: true });
		const results: string[] = [];
		for (const ctor of [ReadSessionsListTool, OrganizeSessionsListTool]) {
			const source = harness.store.add(new CancellationTokenSource());
			const tool: IToolImpl = harness.instantiationService.createInstance(ctor as new (...args: never[]) => IToolImpl);
			const result = tool.invoke({ callId: 'call', toolId: 'tool', parameters: { operations: [{ action: 'createGroup', name: 'Never created' }] }, context: undefined }, async () => 0, { report: () => { } }, source.token);
			source.cancel();
			results.push(await result.then(() => 'ran', error => isCancellationError(error) ? 'cancelled' : 'failed'));
		}

		assert.deepStrictEqual({ results, openedViews }, { results: ['cancelled', 'cancelled'], openedViews: [SessionsViewId, SessionsViewId] });
	});

	test('holds the sessions providers of an editor window while a tool runs, once they listed their sessions', async () => {
		const { harness, configurationService } = setup([]);
		const listed = new DeferredPromise<void>();
		const events: string[] = [];
		const tools: IToolImpl[] = [];
		harness.instantiationService.stub(ILanguageModelToolsService, upcastPartial<ILanguageModelToolsService>({
			registerTool: (_data, impl) => { tools.push(impl); return Disposable.None; },
		}));
		harness.instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({
			getProviders: () => [upcastPartial<ISessionsProvider>({ environment: { id: 'local', label: 'Local' }, whenSessionsListed: () => listed.p })],
		}));
		harness.store.add(harness.instantiationService.createInstance(SessionsListTools, () => { events.push('acquired'); return toDisposable(() => events.push('released')); }));
		const read = async () => parse(await tools[0].invoke({ callId: 'call', toolId: 'tool', parameters: {}, context: undefined }, async () => 0, { report: () => { } }, CancellationToken.None));

		const result = read().then(({ tree }) => { events.push('read'); return outline(tree); });
		// The provider lists its session only now, as one that registers again does
		harness.managementService.sessions.push(session('Alpha', 1));
		events.push('listed');
		await listed.complete();
		const tree = await result;
		await configurationService.setUserConfiguration(SESSIONS_LIST_AGENT_TOOLS_SETTING, false);
		await tools[0].invoke({ callId: 'call', toolId: 'tool', parameters: {}, context: undefined }, async () => 0, { report: () => { } }, CancellationToken.None);

		assert.deepStrictEqual({ tree, events }, { tree: [{ 'vscode': ['Alpha'] }], events: ['acquired', 'listed', 'released', 'read'] });
	});

	for (const stop of ['request', 'feature', 'setting'] as const) {
		test(`a tool whose ${stop} stops while it waits for the sessions of an editor window neither runs nor opens the Chat view`, async () => {
			const { harness, openedViews, configurationService } = setup([session('Alpha', 1)], { embeddedInChatView: true });
			const tools: IToolImpl[] = [];
			harness.instantiationService.stub(ILanguageModelToolsService, upcastPartial<ILanguageModelToolsService>({
				registerTool: (_data, impl) => { tools.push(impl); return Disposable.None; },
			}));
			harness.instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({
				getProviders: () => [upcastPartial<ISessionsProvider>({ whenSessionsListed: () => new Promise<void>(() => { }) })],
			}));
			let held = 0;
			const feature = harness.store.add(harness.instantiationService.createInstance(SessionsListTools, () => { held++; return toDisposable(() => held--); }));
			const source = harness.store.add(new CancellationTokenSource());

			const results = tools.map(tool => tool.invoke({ callId: 'call', toolId: 'tool', parameters: { operations: [{ action: 'createGroup', name: 'Never created' }] }, context: undefined }, async () => 0, { report: () => { } }, source.token).then(() => 'ran', error => isCancellationError(error) ? 'cancelled' : 'failed'));
			if (stop === 'request') {
				source.cancel();
			} else if (stop === 'setting') {
				await configurationService.setUserConfiguration(SESSIONS_LIST_AGENT_TOOLS_SETTING, false);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === SESSIONS_LIST_AGENT_TOOLS_SETTING }));
			} else {
				feature.dispose();
			}

			assert.deepStrictEqual({ results: await Promise.all(results), openedViews, held }, { results: ['cancelled', 'cancelled'], openedViews: [], held: 0 });
		});
	}


	test('reports a grouping that the list of the window does not offer instead of ignoring it', async () => {
		const { read, organize } = setup([session('Alpha', 1)], { offeredGroupings: [SessionsGrouping.Date, SessionsGrouping.Environment] });

		const { results } = await organize({ action: 'setView', grouping: 'repository', compact: true });
		const { view } = await read();

		assert.deepStrictEqual({ results, grouping: view.grouping, compact: view.compact }, {
			results: [{ action: 'setView', ok: false, error: `The Sessions list of this window has no "repository" grouping. Use one of: ${SessionsGrouping.Environment}, ${SessionsGrouping.Date}.` }],
			grouping: 'workspace',
			compact: false,
		});
	});

	test('refuses to read or change the list while the setting is off', async () => {
		const { invokeRaw, configurationService, harness } = setup([session('Alpha', 1)]);
		await configurationService.setUserConfiguration(SESSIONS_LIST_AGENT_TOOLS_SETTING, false);

		const results = [await invokeRaw('read', {}), await invokeRaw('organize', { operations: [{ action: 'createGroup', name: 'Never created' }] })];

		assert.deepStrictEqual({
			results: results.map(result => ({ content: result.content, error: result.toolResultError })),
			groups: harness.instantiationService.get(ISessionGroupsService).getGroups(),
		}, {
			results: [0, 1].map(() => ({ content: [{ kind: 'text', value: 'Error: The Sessions list tools are disabled.' }], error: 'The Sessions list tools are disabled.' })),
			groups: [],
		});
	});
});
