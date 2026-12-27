/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Separator } from '../../../../../base/common/actions.js';
import { constObservable, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { AppearanceCustomizationSettings } from '../../../../../workbench/browser/appearanceCustomization/appearanceCustomizationModel.js';
import { WorkbenchModeContext, WorkbenchScopeContext } from '../../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ISessionGroup } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { SessionsList, SessionsListSnapshotNode } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { registerSessionsListActions } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import { SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { getSessionGroupingSectionId, groupByWorkspaces } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListHelpers.js';
import { revealMainWindowSession } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { SessionWorkspaceEditorAvailableContext } from '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditorCommands.js';
// The workspace rows' menus, which the Workspace editor contributes
import '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditor.contribution.js';
import { SessionWorkspacesEnabledContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { ISessionComparison, SessionComparisonParticipantRole } from '../../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { TestSessionWorkspacesService } from '../../../../../workbench/contrib/sessions/test/browser/testSessionWorkspacesService.js';
import { ISession, ISessionWorkspace } from '../../../../../workbench/services/sessions/common/session.js';
import { IRecentSessionWorkspace } from '../../../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { TestProductService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import '../../browser/views/sessionsViewActions.js';
import { createListHarness, createTestSession } from './sessionsListTestUtils.js';

suite('Sessions - SessionsList workspaces', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	suite('groupByWorkspaces', () => {

		test('lists sessions under their workspace file, else their default folder, with the name, icon and color of the workspace', () => {
			const vscode = URI.file('/work/vscode');
			const docs = URI.file('/work/vscode-docs');
			const notes = URI.file('/work/notes');
			const agents: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Agents.code-workspace'), name: 'Agents', folders: [vscode, docs], owned: true, icon: 'rocket', color: '#ff8800', previousUris: [URI.file('/user/AgentsWorkspaces/Old.code-workspace')] };
			const empty: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Empty.code-workspace'), name: 'Empty', folders: [notes], owned: true, color: 'terminal.ansiBlue' };
			const docsFolder: IRecentSessionWorkspace = { uri: docs, name: 'vscode-docs', folders: [docs], owned: true, icon: 'book' };
			const workspaces = new TestSessionWorkspacesService([agents, empty, docsFolder]);
			const sessions = [
				createTestSession('in agents', { folders: [vscode, docs], workspaceFile: agents.uri }).session,
				// Created before the workspace was renamed: it records the former name, which the row does not show
				createTestSession('in agents before rename', { folders: [vscode], workspaceFile: URI.file('/user/AgentsWorkspaces/Old.code-workspace'), recordedWorkspaceName: 'Old' }).session,
				createTestSession('in docs', { folders: [docs] }).session,
				createTestSession('in an unknown folder', { folders: [notes] }).session,
				createTestSession('without folder', { workspaceLabel: 'none' }).session,
			];

			const listWorkspaces = { getWorkspace: (uri: URI) => workspaces.getWorkspace(uri), getKey: (uri: URI) => uri.toString(), listed: workspaces.managedWorkspaces.get() };
			const sections = groupByWorkspaces(sessions, listWorkspaces);
			// Moving and Mark All Read find a session's row by the same id
			assert.deepStrictEqual(
				sessions.map(session => getSessionGroupingSectionId(session, SessionsGrouping.Workspace, listWorkspaces)),
				sessions.map(session => sections.find(section => section.sessions.includes(session))!.id),
			);

			assert.deepStrictEqual(sections.map(section => ({ id: section.id, label: section.label, sessions: section.sessions.map(session => session.title.get()), workspace: section.workspace && { uri: section.workspace.uri.path, icon: section.workspace.icon, color: section.workspace.color } })), [
				{ id: 'workspace:file:///user/AgentsWorkspaces/Agents.code-workspace', label: 'Agents', sessions: ['in agents', 'in agents before rename'], workspace: { uri: '/user/AgentsWorkspaces/Agents.code-workspace', icon: 'rocket', color: '#ff8800' } },
				// Listed without sessions
				{ id: 'workspace:file:///user/AgentsWorkspaces/Empty.code-workspace', label: 'Empty', sessions: [], workspace: { uri: '/user/AgentsWorkspaces/Empty.code-workspace', icon: undefined, color: 'terminal.ansiBlue' } },
				{ id: 'workspace:file:///work/notes', label: 'notes', sessions: ['in an unknown folder'], workspace: { uri: '/work/notes', icon: undefined, color: undefined } },
				{ id: 'workspace:file:///work/vscode-docs', label: 'vscode-docs', sessions: ['in docs'], workspace: { uri: '/work/vscode-docs', icon: 'book', color: undefined } },
				{ id: 'workspace:Unknown', label: 'Unknown', sessions: ['without folder'], workspace: undefined },
			]);
		});
	});

	test('the user\'s own workspaces list under Group by Workspace without sessions, as just created, in both layouts and sidebar layouts, never capped, and not while workspaces are off', () => {
		const ab: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/1/AB.code-workspace'), name: 'AB', folders: [URI.file('/work/alpha'), URI.file('/work/beta')], owned: true };
		// A workspace of one folder has no workspace file: it is the folder
		const notes: IRecentSessionWorkspace = { uri: URI.file('/work/notes'), name: 'Notes', folders: [URI.file('/work/notes')], owned: true };
		const render = (separate: boolean, navigationRowsShown: boolean, workspacesEnabled = true, inAB: readonly URI[] = []) => {
			// Folders not updated for days, so that capping puts all but the most recent behind "+N more"
			const updatedAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
			const sessions = ['tools', 'docs', 'site'].map((folder, index) => createTestSession(`in ${folder}`, { folders: [URI.file(`/work/${folder}`)], workspaceLabel: folder, createdAt: new Date(updatedAt.getTime() - index * 60_000) }).session);
			// Sessions of a workspace file named AB, as the agent host provider has them: by their default folder's label
			sessions.push(...inAB.map((file, index) => createTestSession(`in AB ${index}`, { folders: ab.folders, workspaceLabel: 'alpha', workspaceFile: file, recordedWorkspaceName: 'AB' }).session));
			const harness = createListHarness(disposables, sessions, { workspaces: [ab, notes] });
			void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, workspacesEnabled);
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 800), {
				grouping: () => SessionsGrouping.Workspace,
				separateGroupsAndWorkspaces: () => separate,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
				showNavigationShortcuts: () => navigationRowsShown,
			}));
			list.layout(800, 400);
			const describe = (nodes: readonly SessionsListSnapshotNode[]): string[] => nodes.flatMap(node => node.type === 'session' ? [] : node.id === 'workspaces' ? describe(node.children) : node.id.startsWith('workspace:') ? [`${node.label}${node.hidden ? ' (hidden)' : ''}${node.children.length === 0 ? ' (empty)' : ` ${node.children.length}`}`] : []);
			return describe(list.getTreeSnapshot());
		};
		const abRowId = (inAB: readonly URI[], others: readonly ISession[] = []) => {
			const harness = createListHarness(disposables, [...inAB.map((file, index) => createTestSession(`in AB ${index}`, { folders: ab.folders, workspaceLabel: 'alpha', workspaceFile: file, recordedWorkspaceName: 'AB' }).session), ...others], { workspaces: [ab] });
			void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 800), { grouping: () => SessionsGrouping.Workspace, sorting: () => SessionsSorting.Created, onSessionOpen: () => { } }));
			list.layout(800, 400);
			return list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.label === 'AB' ? [node.id] : []);
		};
		// Another workspace file the user has, named the same
		const usersAB = URI.file('/work/AB.code-workspace');

		assert.deepStrictEqual({
			off: render(false, true),
			offTreeNavigation: render(false, false),
			separate: render(true, true),
			separateWithSession: render(true, true, true, [ab.uri]),
			workspacesOff: render(false, true, false),
			// The row keeps its id once a session starts in the workspace, and lists another file of the name with it, as rows by label do
			rowId: { empty: abRowId([]), firstSession: abRowId([ab.uri]), sameName: abRowId([usersAB]) },
			sameName: render(false, true, true, [ab.uri, usersAB]),
			// A folder of the workspace's name lists with it by label, as rows by label do
			sameNameFolder: abRowId([], [createTestSession('in folder AB', { folders: [URI.file('/work/AB')], workspaceLabel: 'AB' }).session]),
		}, {
			// By label, as their sessions will list: a workspace file's name, a folder's own. Capping keeps the most recent folder
			// and puts the others after it, behind "+N more"
			off: ['AB (empty)', 'notes (empty)', 'tools 1', 'docs (hidden) 1', 'site (hidden) 1'],
			offTreeNavigation: ['AB (empty)', 'notes (empty)', 'tools 1', 'docs (hidden) 1', 'site (hidden) 1'],
			// The separate Workspaces header caps none, before and after a workspace's first session
			separate: ['AB (empty)', 'docs 1', 'Notes (empty)', 'site 1', 'tools 1'],
			separateWithSession: ['AB 1', 'docs 1', 'Notes (empty)', 'site 1', 'tools 1'],
			workspacesOff: ['tools 1', 'docs (hidden) 1', 'site (hidden) 1'],
			rowId: { empty: ['workspace:AB'], firstSession: ['workspace:AB'], sameName: ['workspace:AB'] },
			// AB's recent sessions keep it in view, so capping keeps no older folder
			sameName: ['AB 2', 'notes (empty)', 'docs (hidden) 1', 'site (hidden) 1', 'tools (hidden) 1'],
			sameNameFolder: ['workspace:AB'],
		});
	});

	test('the row of an own workspace without sessions keeps its label and collapse state once its first session starts, a one-folder workspace\'s too', () => {
		// A one-folder workspace has no workspace file: it is the folder, and its sessions list under the folder's name
		const notes: IRecentSessionWorkspace = { uri: URI.file('/work/notes'), name: 'Notes', folders: [URI.file('/work/notes')], owned: true };
		const harness = createListHarness(disposables, [], { workspaces: [notes] });
		void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		const createList = () => {
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 800), { grouping: () => SessionsGrouping.Workspace, sorting: () => SessionsSorting.Created, onSessionOpen: () => { } }));
			list.layout(800, 400);
			return list;
		};
		const rows = (list: SessionsList) => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id.startsWith('workspace:') ? [`${node.label}${node.collapsed ? ' (collapsed)' : ''}`] : []);
		const empty = createList();
		empty.setHeaderCollapsed('workspace:notes', true);
		const before = rows(empty);
		// The first session starts in the folder, as the agent host provider lists it: by the folder's name, without a workspace file
		harness.managementService.sessions = [createTestSession('first', { folders: [notes.uri], workspaceLabel: 'notes', workspaceResource: notes.uri }).session];

		assert.deepStrictEqual({ before, after: rows(createList()) }, { before: ['notes (collapsed)'], after: ['notes (collapsed)'] });
	});

	test('a workspace of one folder with a file of its own lists apart from its folder, whose sessions stay in the folder\'s row, in both layouts', () => {
		const vscode = URI.file('/work/vscode');
		const a: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/1/A.code-workspace'), name: 'A', folders: [vscode], owned: true };
		const harness = createListHarness(disposables, [createTestSession('in vscode', { folders: [vscode], workspaceLabel: 'vscode' }).session], { workspaces: [a] });
		void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		const rows = (separate: boolean) => {
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 800), { grouping: () => SessionsGrouping.Workspace, separateGroupsAndWorkspaces: () => separate, sorting: () => SessionsSorting.Created, onSessionOpen: () => { } }));
			list.layout(800, 400);
			const describe = (nodes: readonly SessionsListSnapshotNode[]): string[] => nodes.flatMap(node => node.type === 'session' ? [] : node.id === 'workspaces' ? describe(node.children) : node.id.startsWith('workspace:') ? [`${node.label} ${node.children.length}`] : []);
			return describe(list.getTreeSnapshot());
		};

		assert.deepStrictEqual({ off: rows(false), separate: rows(true) }, { off: ['A 0', 'vscode 1'], separate: ['A 0', 'vscode 1'] });
	});

	test('a workspace without sessions lists while the scope filters and workspace bar show but pick nothing, in both layouts, and not while a scope or a picked workspace narrows the list', () => {
		const foo: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/9/Foo.code-workspace'), name: 'Foo', folders: [URI.file('/work/vscode'), URI.file('/work/vscode-dev')], owned: true };
		const harness = createListHarness(disposables, [createTestSession('in tools', { folders: [URI.file('/work/tools')], workspaceLabel: 'tools', workspaceResource: URI.file('/work/tools') }).session], { workspaces: [foo] });
		void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		const rows = (separate: boolean, scope: { readonly scopeBar?: IObservable<boolean>; readonly scoped?: IObservable<boolean> }, pickTools = false) => {
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 800), { grouping: () => SessionsGrouping.Workspace, separateGroupsAndWorkspaces: () => separate, sorting: () => SessionsSorting.Created, onSessionOpen: () => { }, ...scope }));
			list.layout(800, 400);
			// The workspace bar picks a workspace, or All Workspaces
			list.filters.setInboxWorkspace(pickTools ? { environment: 'local', resource: URI.file('/work/tools').toString(), label: 'tools' } : undefined);
			list.update();
			const describe = (nodes: readonly SessionsListSnapshotNode[]): string[] => nodes.flatMap(node => node.type === 'session' ? [] : node.id === 'workspaces' ? describe(node.children) : node.id.startsWith('workspace:') ? [node.label] : []);
			return describe(list.getTreeSnapshot());
		};
		// As the workspace pick scopes the list, with All Workspaces picked
		const filters = { scopeBar: constObservable(true) };
		const scoped = { scoped: constObservable(true) };

		assert.deepStrictEqual({
			off: rows(false, filters), separate: rows(true, filters),
			scopedOff: rows(false, scoped), scopedSeparate: rows(true, scoped),
			pickedOff: rows(false, filters, true), pickedSeparate: rows(true, filters, true),
		}, {
			off: ['Foo', 'tools'],
			separate: ['Foo', 'tools'],
			scopedOff: ['tools'],
			scopedSeparate: ['tools'],
			pickedOff: ['tools'],
			pickedSeparate: ['tools'],
		});
	});

	test('a folder named like a workspace file lists by its whole name without sessions, as its sessions do', () => {
		const folder: IRecentSessionWorkspace = { uri: URI.file('/work/x.code-workspace'), name: 'x', folders: [URI.file('/work/x.code-workspace')], owned: true };
		const harness = createListHarness(disposables, [], { workspaces: [folder] });
		void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		const rows = () => {
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 800), { grouping: () => SessionsGrouping.Workspace, sorting: () => SessionsSorting.Created, onSessionOpen: () => { } }));
			list.layout(800, 400);
			return list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id.startsWith('workspace:') ? [`${node.id} ${node.children.length}`] : []);
		};
		const before = rows();
		harness.managementService.sessions = [createTestSession('first', { folders: [folder.uri], workspaceLabel: 'x.code-workspace', workspaceResource: folder.uri }).session];

		assert.deepStrictEqual({ before, after: rows() }, { before: ['workspace:x.code-workspace 0'], after: ['workspace:x.code-workspace 1'] });
	});

	test('while not separate, a session created in a workspace file lists under the name its workspace has now, also after a rename, as the workspace does without sessions, in both sidebar layouts; with workspaces off, or a workspace that is gone, under the name it recorded', () => {
		const alpha = URI.file('/work/alpha');
		const beta = URI.file('/work/beta');
		const formerFile = URI.file('/user/AgentsWorkspaces/1/Alpha Team.code-workspace');
		// Renamed in the Workspace editor, which renames its file
		const renamed: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/1/Gamma Crew.code-workspace'), name: 'Gamma Crew', folders: [alpha], owned: true, previousUris: [formerFile] };
		// A workspace file of the user's, which names itself
		const named: IRecentSessionWorkspace = { uri: URI.file('/work/team.code-workspace'), name: 'Delta', folders: [beta], owned: false };
		const render = (separate: boolean, navigationRowsShown: boolean, workspacesEnabled = true) => {
			// As the agent host provider has them: by their default folder's label, and the name of the file they were created in
			const harness = createListHarness(disposables, [
				createTestSession('before rename', { folders: [alpha], workspaceLabel: 'alpha', workspaceFile: formerFile, recordedWorkspaceName: 'Alpha Team' }).session,
				createTestSession('in a removed workspace', { folders: [beta], workspaceLabel: 'beta', workspaceFile: URI.file('/user/AgentsWorkspaces/2/Gone.code-workspace'), recordedWorkspaceName: 'Gone' }).session,
			], { workspaces: [renamed, named] });
			void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, workspacesEnabled);
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 800), {
				grouping: () => SessionsGrouping.Workspace,
				separateGroupsAndWorkspaces: () => separate,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
				showNavigationShortcuts: () => navigationRowsShown,
			}));
			list.layout(800, 400);
			const describe = (nodes: readonly SessionsListSnapshotNode[]): string[] => nodes.flatMap(node => node.type === 'session' ? [] : node.id === 'workspaces' ? describe(node.children) : node.id.startsWith('workspace:')
				? [`${separate ? '' : `${node.id} `}${node.label}: ${node.children.map(child => child.type === 'session' ? child.session.title.get() : child.label).join(', ') || '(empty)'}`]
				: []);
			return describe(list.getTreeSnapshot());
		};
		const byName = ['workspace:Delta Delta: (empty)', 'workspace:Gamma Crew Gamma Crew: before rename', 'workspace:Gone Gone: in a removed workspace'];

		assert.deepStrictEqual({ off: render(false, true), offTreeNavigation: render(false, false), workspacesOff: render(false, true, false), separate: render(true, true) }, {
			off: byName,
			offTreeNavigation: byName,
			workspacesOff: ['workspace:Alpha Team Alpha Team: before rename', 'workspace:Gone Gone: in a removed workspace'],
			// The separate Workspaces header lists by file, as before
			separate: ['Delta: (empty)', 'Gamma Crew: before rename', 'Gone.code-workspace: in a removed workspace'],
		});
	});

	suite('Group by Workspace with groups and workspaces separate', () => {
		const vscode = URI.file('/work/vscode');
		const docs = URI.file('/work/vscode-docs');
		const oldAgentsFile = URI.file('/user/AgentsWorkspaces/Old.code-workspace');
		const agents: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Agents.code-workspace'), name: 'Agents', folders: [vscode, docs], owned: true, previousUris: [oldAgentsFile] };
		// A workspace file of the user's with the same name as one of the Agents window
		const usersAgents: IRecentSessionWorkspace = { uri: URI.file('/work/agents.code-workspace'), name: 'Agents', folders: [docs], owned: false };
		const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1 };
		const comparisonGroup: ISessionGroup = { id: 'comparison-group', name: 'Compare: Fix', createdAt: 2 };
		// A workspace's row id, comparing its file as the list does: with or without case, as the file system has it
		const rowId = (harness: ReturnType<typeof createListHarness>, uri: URI) => `workspace:${harness.instantiationService.get(IUriIdentityService).extUri.getComparisonKey(uri)}`;

		function render(configure?: (harness: ReturnType<typeof createListHarness>) => void, navigationRowsShown?: boolean, separate: () => boolean = () => true, options: { readonly usersAgentsLabel?: string; readonly pinnedTitles?: readonly string[]; readonly extraSessions?: readonly ISession[] } = {}) {
			// Each session a minute older than the one before, so that the order does not depend on the clock's resolution
			const now = Date.now();
			let age = 0;
			const createdAt = () => new Date(now - (age++) * 60_000);
			const sessions = [
				// Not separate, the sessions list by their workspace's label, which the two Agents workspaces share
				createTestSession('in agents', { folders: [vscode, docs], workspaceFile: agents.uri, workspaceLabel: 'Agents', createdAt: createdAt() }).session,
				createTestSession('in agents before rename', { folders: [vscode], workspaceFile: oldAgentsFile, workspaceLabel: 'Agents', createdAt: createdAt() }).session,
				createTestSession('in the user\'s agents', { folders: [docs], workspaceFile: usersAgents.uri, workspaceLabel: options.usersAgentsLabel ?? 'Agents', createdAt: createdAt() }).session,
				createTestSession('in a folder', { folders: [URI.file('/work/tools')], workspaceLabel: 'tools', createdAt: createdAt() }).session,
				createTestSession('in release', { folders: [vscode], workspaceFile: agents.uri, workspaceLabel: 'Agents', createdAt: createdAt() }).session,
			];
			const attempts = ['attempt-1', 'attempt-2'].map(id => createTestSession(id, { folders: [vscode, docs], workspaceFile: agents.uri, workspaceLabel: 'Agents', createdAt: createdAt() }).session);
			const comparison: ISessionComparison = {
				id: 'comparison-1',
				groupId: comparisonGroup.id,
				title: 'Fix',
				createdAt: 1,
				workspace: agents.uri,
				prompt: 'Fix',
				participants: attempts.map((session, index) => ({
					id: `participant-${index}`,
					role: SessionComparisonParticipantRole.Attempt,
					harness: { providerId: 'test', sessionTypeId: 'copilot', label: 'Copilot' },
					sessionResource: session.resource,
				})),
			};
			const harness = createListHarness(disposables, [...sessions, ...attempts, ...options.extraSessions ?? []], {
				groups: [release, comparisonGroup],
				memberships: new Map([[sessions[4].sessionId, release.id], ...attempts.map(session => [session.sessionId, comparisonGroup.id] as const)]),
				comparisons: [comparison],
				// A label of the user's workspace of its own is its name
				workspaces: [agents, options.usersAgentsLabel ? { ...usersAgents, name: options.usersAgentsLabel } : usersAgents],
				pinnedSessionIds: new Set(sessions.filter(session => options.pinnedTitles?.includes(session.title.get())).map(session => session.sessionId)),
			});
			configure?.(harness);
			const container = harness.createContainer(400, 1400);
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Workspace,
				separateGroupsAndWorkspaces: separate,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
				showNavigationShortcuts: navigationRowsShown === undefined ? undefined : () => navigationRowsShown,
			}));
			list.layout(1400, 400);
			const describe = (node: SessionsListSnapshotNode): unknown => node.type === 'session'
				? node.session.title.get()
				: { [`${node.label}${node.collapsed ? ' (collapsed)' : ''}`]: node.children.map(describe) };
			return { list, container, harness, snapshot: () => list.getTreeSnapshot().filter(node => node.type !== 'session' && (node.id === 'groups' || node.id === 'workspaces' || node.id.startsWith('workspace:'))).map(describe) };
		}

		test('lists custom groups, then workspaces by their file, with a renamed file and a comparison in their workspace\'s row, and two workspaces of one name apart', () => {
			assert.deepStrictEqual(render().snapshot(), [
				{ 'Groups': [{ 'Release': ['in release'] }] },
				{
					'Workspaces': [
						{ 'Agents': ['in agents', 'in agents before rename', { 'Compare: Fix': ['attempt-1', 'attempt-2'] }] },
						{ 'Agents': ['in the user\'s agents'] },
						{ 'tools': ['in a folder'] },
					]
				},
			]);
		});

		test('a workspace row shows its workspace\'s icon, else the project icon, and a folder that is no workspace a folder, also one named like a workspace file, in both sidebar layouts', () => {
			const extraSessions = [
				// A folder named like a workspace file, and a workspace file that the workspaces service does not know
				createTestSession('in a folder named like a workspace file', { folders: [URI.file('/work/app.code-workspace')], workspaceLabel: 'app.code-workspace' }).session,
				createTestSession('in an unknown workspace file', { folders: [docs], workspaceFile: URI.file('/work/other.code-workspace'), workspaceLabel: 'other' }).session,
			];
			const icons = (navigationRowsShown: boolean) => {
				const { container } = render(harness => {
					harness.workspacesService.managedWorkspaces.set([{ ...agents, icon: 'rocket' }, usersAgents], undefined);
				}, navigationRowsShown, undefined, { extraSessions });
				return [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].flatMap(row => {
					const icon = row.querySelector('.session-section-icon');
					const id = icon && [...icon.classList].find(name => name.startsWith('codicon-'));
					return id ? [`${row.querySelector('.session-section-label')?.textContent}: ${id}`] : [];
				});
			};

			const expected = ['Release: codicon-folder-library', 'Agents: codicon-rocket', 'Fix: codicon-layers', 'Agents: codicon-project', 'app.code-workspace: codicon-folder', 'other.code-workspace: codicon-project', 'tools: codicon-folder'];
			assert.deepStrictEqual({ tree: icons(false), navigationRowsShown: icons(true) }, { tree: expected, navigationRowsShown: expected });
		});

		test('each top-level header but the first has a gap above it, and an empty workspace says so', () => {
			const empty: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Empty.code-workspace'), name: 'Empty', folders: [URI.file('/work/notes')], owned: true };
			const { container } = render(harness => {
				harness.workspacesService.managedWorkspaces.set([...harness.workspacesService.managedWorkspaces.get(), empty], undefined);
			});
			const topLevel = [...container.querySelectorAll<HTMLElement>('.monaco-list-row[aria-level="1"]')];

			assert.deepStrictEqual({
				grouping: container.querySelector('.sessions-list-control')?.classList.contains('separate-groups-and-workspaces'),
				headers: topLevel.map(row => `${row.querySelector('.session-section-label')?.textContent}${row.classList.contains('session-spaced-header') ? ' (gap)' : ''}`),
				headerHeights: topLevel.map(row => row.style.height),
				placeholders: [...container.querySelectorAll('.session-placeholder-label')].map(label => label.textContent),
			}, {
				grouping: true,
				headers: ['Groups', 'Workspaces (gap)'],
				headerHeights: ['26px', '38px'],
				placeholders: ['No sessions in this workspace'],
			});
		});

		test('reveals a workspace just created where it sorts out of view, expanding the Workspaces section the user collapsed, which stays expanded, in both layouts, also under the label of a folder of the same name', () => {
			const zeta: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Zeta.code-workspace'), name: 'Zeta', folders: [URI.file('/work/zeta')], owned: true };
			// Named as the folder that the session 'in a folder' is in, /work/tools: together, it lists in that folder's section
			const tools: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/tools.code-workspace'), name: 'tools', folders: [URI.file('/other/tools')], owned: true };
			const run = (created: IRecentSessionWorkspace, separate: boolean) => {
				const { list, container, harness } = render(harness => {
					void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
					harness.instantiationService.get(IStorageService).store('sessionsListControl.sectionCollapseState', JSON.stringify({ workspaces: true }), StorageScope.PROFILE, StorageTarget.USER);
				}, undefined, () => separate);
				list.layout(120, 400);
				const shown = () => [...container.querySelectorAll('.monaco-list-row .session-section-label')].some(label => label.textContent === created.name);
				// Created, as the Workspace editor creates it
				harness.workspacesService.managedWorkspaces.set([...harness.workspacesService.managedWorkspaces.get(), created], undefined);
				const before = shown();
				const revealed = list.revealWorkspace(created.uri);
				const after = shown();
				list.update();
				return { before, revealed, after, afterUpdate: shown(), unknown: list.revealWorkspace(URI.file('/user/AgentsWorkspaces/Gone.code-workspace')) };
			};

			const expected = { before: false, revealed: true, after: true, afterUpdate: true, unknown: false };
			assert.deepStrictEqual({ separate: run(zeta, true), together: run(zeta, false), sameNameAsFolderTogether: run(tools, false) }, { separate: expected, together: expected, sameNameAsFolderTogether: expected });
		});

		test('a workspace row or group row pinned while groups and workspaces are separate, or before, shows once, in Pinned, and returns to its section when unpinned, in both sidebar layouts', () => {
			const rows = (list: SessionsList) => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && (node.id === 'pinned' || node.id === 'groups' || node.id === 'workspaces')
				? [{ [node.label]: node.children.flatMap(child => child.type !== 'session' ? [child.label] : []) }]
				: []);
			const results = [false, true].map(navigationRowsShown => {
				// The group was pinned before, such as in another grouping
				const { list } = render(harness => harness.instantiationService.get(ISessionsListModelService).pinSection(`group:${release.id}`), navigationRowsShown);
				const pinnedBefore = rows(list);
				// The row's id compares the workspace file's path as the list does, without case
				const workspaces = list.getTreeSnapshot().find(node => node.type !== 'session' && node.id === 'workspaces');
				const agentsRow = workspaces?.type !== 'session' ? workspaces?.children.find(child => child.type !== 'session' && child.label === 'Agents') : undefined;
				const agentsRowId = agentsRow && agentsRow.type !== 'session' ? agentsRow.id : '';
				list.setHeaderPinned(agentsRowId, true);
				const pinned = rows(list);
				list.setHeaderPinned(agentsRowId, false);
				list.setHeaderPinned(`group:${release.id}`, false);
				const unpinned = rows(list);
				list.setHeaderPinned(`group:${release.id}`, true);
				return { navigationRowsShown, pinnedBefore, pinned, unpinned, groupPinned: rows(list) };
			});

			const expected = {
				pinnedBefore: [{ 'Pinned': ['Release'] }, { 'Workspaces': ['Agents', 'Agents', 'tools'] }],
				pinned: [{ 'Pinned': ['Release', 'Agents'] }, { 'Workspaces': ['Agents', 'tools'] }],
				unpinned: [{ 'Groups': ['Release'] }, { 'Workspaces': ['Agents', 'Agents', 'tools'] }],
				groupPinned: [{ 'Pinned': ['Release'] }, { 'Workspaces': ['Agents', 'Agents', 'tools'] }],
			};
			assert.deepStrictEqual(results, [{ navigationRowsShown: false, ...expected }, { navigationRowsShown: true, ...expected }]);
		});

		test('a comparison alone in its workspace gets the workspace\'s row, by the workspace\'s name, in order before Unknown', () => {
			const experimentsFile = URI.file('/work/experiments.code-workspace');
			// A recent workspace file of the user's, which lists only once it has sessions
			const experiments: IRecentSessionWorkspace = { uri: experimentsFile, name: 'Experiments', folders: [docs], owned: false, icon: 'beaker' };
			const comparisonGroup: ISessionGroup = { id: 'comparison-group', name: 'Compare: Try', createdAt: 1 };
			const attempts = ['attempt-1', 'attempt-2'].map(id => createTestSession(id, { folders: [docs], workspaceFile: experimentsFile }).session);
			const withoutFolder = createTestSession('without folder', { workspaceLabel: 'none' }).session;
			const harness = createListHarness(disposables, [...attempts, withoutFolder], {
				groups: [comparisonGroup],
				memberships: new Map(attempts.map(session => [session.sessionId, comparisonGroup.id])),
				comparisons: [{
					id: 'comparison-1', groupId: comparisonGroup.id, title: 'Try', createdAt: 1, workspace: experimentsFile, prompt: 'Try',
					participants: attempts.map((session, index) => ({ id: `participant-${index}`, role: SessionComparisonParticipantRole.Attempt, harness: { providerId: 'test', sessionTypeId: 'copilot', label: 'Copilot' }, sessionResource: session.resource })),
				}],
			});
			harness.workspacesService.recentWorkspaceFiles.set([experiments], undefined);
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 1400), {
				grouping: () => SessionsGrouping.Workspace,
				separateGroupsAndWorkspaces: () => true,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(1400, 400);
			const workspaces = list.getTreeSnapshot().find(node => node.type !== 'session' && node.id === 'workspaces');

			assert.deepStrictEqual(workspaces?.type !== 'session' ? workspaces?.children.map(node => node.type === 'session' ? node.session.sessionId : `${node.label} (${node.id})`) : undefined, [
				`Experiments (workspace:${experimentsFile.toString()})`,
				'Unknown (workspace:Unknown)',
			]);
		});

		test('edits a known workspace on a double-click on its row, but not on one on the row\'s inline actions, nor where the window has no Workspace editor', () => {
			const doubleClickAgents = (editorAvailable: boolean, appearanceEnabled: boolean) => {
				const { container, harness } = render(harness => {
					const configurationService = harness.instantiationService.get(IConfigurationService) as TestConfigurationService;
					configurationService.setUserConfiguration(AppearanceCustomizationSettings.ENABLED, appearanceEnabled);
					const contextKeyService = disposables.add(new ContextKeyService(configurationService));
					ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
					SessionWorkspacesEnabledContext.bindTo(contextKeyService).set(true);
					// The phone has no Workspace editor
					SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService).set(editorAvailable);
					harness.instantiationService.stub(IContextKeyService, contextKeyService);
				});
				const row = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(candidate => candidate.querySelector('.session-section-label')?.textContent === 'Agents' && candidate.querySelector('.session-section-toolbar .monaco-toolbar'))!;
				const doubleClick = (target: Element) => target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
				const before = harness.commandService.calls.length;
				doubleClick(row.querySelector('.session-section-toolbar .monaco-toolbar')!);
				const onActions = harness.commandService.calls.length - before;
				doubleClick(row.querySelector('.session-section-label')!);
				return { onActions, onRow: harness.commandService.calls.slice(before).map(call => `${call.commandId} ${(call.args[0] as URI).toString()}`) };
			};

			assert.deepStrictEqual({
				enabledWithEditor: doubleClickAgents(true, true),
				enabledWithoutEditor: doubleClickAgents(false, true),
				disabledWithEditor: doubleClickAgents(true, false),
				disabledWithoutEditor: doubleClickAgents(false, false),
			}, {
				enabledWithEditor: { onActions: 0, onRow: [`sessions.workspaces.edit ${agents.uri.toString()}`] },
				enabledWithoutEditor: { onActions: 0, onRow: [] },
				disabledWithEditor: { onActions: 0, onRow: [`sessions.workspaces.edit ${agents.uri.toString()}`] },
				disabledWithoutEditor: { onActions: 0, onRow: [] },
			});
		});

		test('a workspace row offers one Open action, Open in Editor Window, also when a comparison is in it and the window lists all sessions', () => {
			const menus: string[][] = [];
			const { container } = render(harness => {
				// The production menus, which a real context key service evaluates, in a window that lists all sessions
				const contextKeyService = disposables.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
				ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
				SessionWorkspacesEnabledContext.bindTo(contextKeyService).set(true);
				SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService).set(true);
				WorkbenchScopeContext.bindTo(contextKeyService).set('all');
				harness.instantiationService.stub(IContextKeyService, contextKeyService);
				harness.instantiationService.stub(IMenuService, disposables.add(harness.instantiationService.createInstance(MenuService)));
				harness.instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
					override showContextMenu(delegate: IContextMenuMenuDelegate): void {
						menus.push(delegate.getActions!().filter(action => action.id !== Separator.ID).map(action => action.label));
					}
				});
			});
			const row = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(candidate => candidate.querySelector('.session-section-label')?.textContent === 'Agents' && candidate.querySelector('.session-section-toolbar .monaco-toolbar'))!;
			row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));

			assert.deepStrictEqual(menus.map(menu => menu.filter(label => label.startsWith('Open'))), [['Open in Editor Window']]);
		});

		test('in an editor window in Agents mode, a workspace file row and a folder row offer only Open in New Window, in both sidebar layouts', () => {
			disposables.add(registerSessionsListActions());
			const results = [false, true].map(navigationRowsShown => {
				const menus: string[][] = [];
				const { container } = render(harness => {
					const contextKeyService = disposables.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
					ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
					SessionWorkspacesEnabledContext.bindTo(contextKeyService).set(true);
					SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService).set(true);
					WorkbenchScopeContext.bindTo(contextKeyService).set('all');
					WorkbenchModeContext.bindTo(contextKeyService).set('agents');
					harness.instantiationService.stub(IContextKeyService, contextKeyService);
					harness.instantiationService.stub(IMenuService, disposables.add(harness.instantiationService.createInstance(MenuService)));
					harness.instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
						override showContextMenu(delegate: IContextMenuMenuDelegate): void {
							menus.push(delegate.getActions!().filter(action => action.id !== Separator.ID).map(action => action.label));
						}
					});
				}, navigationRowsShown);
				const openActions = (label: string) => {
					const row = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(candidate => candidate.querySelector('.session-section-label')?.textContent === label && candidate.querySelector('.session-section-toolbar .monaco-toolbar'));
					assert.ok(row, `Expected a row for "${label}"`);
					row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
					return menus.at(-1)?.filter(action => action.startsWith('Open'));
				};
				return { navigationRowsShown, workspaceFile: openActions('Agents'), folder: openActions('tools') };
			});

			assert.deepStrictEqual(results, [false, true].map(navigationRowsShown => ({ navigationRowsShown, workspaceFile: ['Open in New Window'], folder: ['Open in New Window'] })));
		});

		test('a workspace pinned in one layout stays pinned in the other, but a label that several workspaces share pins none of them and none pins it', () => {
			let separate = false;
			const { list, harness } = render(undefined, undefined, () => separate);
			const pinned = () => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children.flatMap(child => child.type !== 'session' ? [child.label] : []) : []);
			const toolsRow = rowId(harness, URI.file('/work/tools'));
			const toggle = (on: boolean) => { separate = on; list.update(); return pinned(); };
			// Not separate: tools by its own label, Agents by a label that the user's Agents workspace shares
			list.setHeaderPinned('workspace:tools', true);
			list.setHeaderPinned('workspace:Agents', true);
			const pinnedOff = pinned();
			const pinnedOn = toggle(true);
			// Separate: unpinning tools unpins it in both; pinning a row of a shared label does not pin the label
			list.setHeaderPinned(toolsRow, false);
			list.setHeaderPinned(rowId(harness, agents.uri), true);
			const changedOn = pinned();
			const changedOff = toggle(false);

			assert.deepStrictEqual({ pinnedOff, pinnedOn, changedOn, changedOff }, {
				pinnedOff: ['tools', 'Agents'],
				pinnedOn: ['tools'],
				changedOn: ['Agents'],
				changedOff: ['Agents'],
			});
		});

		test('a workspace without sessions pinned in one layout stays pinned in the other, both ways', () => {
			let separate = false;
			const empty: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Empty.code-workspace'), name: 'Empty', folders: [vscode, docs], owned: true };
			const { list, harness } = render(harness => {
				void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
				harness.workspacesService.managedWorkspaces.set([...harness.workspacesService.managedWorkspaces.get(), empty], undefined);
			}, undefined, () => separate);
			const pinned = () => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children.flatMap(child => child.type !== 'session' ? [child.label] : []) : []);
			const toggle = (on: boolean) => { separate = on; list.update(); return pinned(); };
			list.setHeaderPinned('workspace:Empty', true);
			const pinnedOn = toggle(true);
			list.setHeaderPinned('workspace:Empty', false);
			list.setHeaderPinned(rowId(harness, empty.uri), false);
			const unpinnedOff = toggle(false);
			toggle(true);
			list.setHeaderPinned(rowId(harness, empty.uri), true);

			assert.deepStrictEqual({ pinnedOn, unpinnedOff, pinnedOff: toggle(false) }, { pinnedOn: ['Empty'], unpinnedOff: [], pinnedOff: ['Empty'] });
		});

		test('a label that a renamed workspace and an empty folder both list under pins neither on a layout switch', () => {
			const oldFile = URI.file('/user/AgentsWorkspaces/Old.code-workspace');
			const renamed: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Shared.code-workspace'), name: 'Shared', folders: [vscode, docs], owned: true, previousUris: [oldFile] };
			const folder: IRecentSessionWorkspace = { uri: URI.file('/projects/Shared'), name: 'Shared', folders: [URI.file('/projects/Shared')], owned: true };
			// The workspace's sessions are from before its rename, and list under its name now
			const harness = createListHarness(disposables, [createTestSession('before rename', { folders: [vscode, docs], workspaceFile: oldFile, workspaceLabel: 'Old' }).session], { workspaces: [renamed, folder] });
			void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
			let separate = false;
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 1000), { grouping: () => SessionsGrouping.Workspace, separateGroupsAndWorkspaces: () => separate, sorting: () => SessionsSorting.Created, onSessionOpen: () => { } }));
			list.layout(1000, 400);
			const pinned = () => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children.flatMap(child => child.type !== 'session' ? [child.id] : []) : []);
			const toggle = (on: boolean) => { separate = on; list.update(); return pinned(); };
			list.setHeaderPinned('workspace:Shared', true);
			const pinnedOff = pinned();

			assert.deepStrictEqual({ pinnedOff, pinnedOn: toggle(true) }, { pinnedOff: ['workspace:Shared'], pinnedOn: [] });
		});

		test('a workspace keeps its pin and collapse state after its file is renamed, and unpinning or expanding it clears its former state', () => {
			let formerKey = '';
			const { list, harness } = render(harness => {
				formerKey = rowId(harness, oldAgentsFile);
				harness.instantiationService.get(ISessionsListModelService).pinSection(formerKey);
				harness.instantiationService.get(IStorageService).store('sessionsListControl.sectionCollapseState', JSON.stringify({ [formerKey]: true }), StorageScope.PROFILE, StorageTarget.USER);
			});
			const pinnedRows = () => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children.flatMap(child => child.type !== 'session' ? [`${child.label}${child.collapsed ? ' (collapsed)' : ''}`] : []) : []);
			const pinned = pinnedRows();
			const agentsRow = list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children : []).find(child => child.type !== 'session' && child.label === 'Agents');
			const agentsRowId = agentsRow && agentsRow.type !== 'session' ? agentsRow.id : '';
			list.setHeaderPinned(agentsRowId, false);
			const unpinned = pinnedRows();
			// Expanding the row stores its state under its own key, in place of the former one
			list.setHeaderCollapsed(agentsRowId, false);
			const collapseState = JSON.parse(harness.instantiationService.get(IStorageService).get('sessionsListControl.sectionCollapseState', StorageScope.PROFILE) ?? '{}');

			assert.deepStrictEqual({ pinned, unpinned, formerPinned: harness.instantiationService.get(ISessionsListModelService).pinnedSectionIds.get().includes(formerKey), collapseState }, {
				pinned: ['Agents (collapsed)'],
				unpinned: [],
				formerPinned: false,
				collapseState: { [agentsRowId]: false },
			});
		});

		test('a former file that two workspaces were renamed from carries its pin and collapse state to neither', () => {
			let formerKey = '';
			const { list } = render(harness => {
				formerKey = rowId(harness, oldAgentsFile);
				harness.instantiationService.get(ISessionsListModelService).pinSection(formerKey);
				harness.instantiationService.get(IStorageService).store('sessionsListControl.sectionCollapseState', JSON.stringify({ [formerKey]: true }), StorageScope.PROFILE, StorageTarget.USER);
				// Another workspace was later created at the former file and renamed too
				harness.workspacesService.managedWorkspaces.set([...harness.workspacesService.managedWorkspaces.get(), { uri: URI.file('/user/AgentsWorkspaces/Other.code-workspace'), name: 'Other', folders: [], owned: true, previousUris: [oldAgentsFile] }], undefined);
			});
			const rows = list.getTreeSnapshot().flatMap(node => node.type !== 'session' && (node.id === 'pinned' || node.id === 'workspaces') ? node.children.flatMap(child => child.type !== 'session' && (child.label === 'Agents' || child.label === 'Other') ? [`${node.id}: ${child.label}${child.collapsed ? ' (collapsed)' : ''}`] : []) : []);

			// Neither row is pinned or collapsed; the user's own Agents workspace has a row of that name too
			assert.deepStrictEqual(rows, ['workspaces: Agents', 'workspaces: Agents', 'workspaces: Other']);
		});

		test('a section listing by label is its one workspace while not separate, but not when another workspace\'s sessions also list under its label, even hidden in Pinned', () => {
			const agentsIcon = (usersAgentsLabel: string, pinnedTitles: readonly string[] = []) => {
				const { container } = render(harness => {
					harness.workspacesService.managedWorkspaces.set([{ ...agents, icon: 'rocket' }, { ...usersAgents, name: usersAgentsLabel }], undefined);
					void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
				}, undefined, () => false, { usersAgentsLabel, pinnedTitles });
				const header = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(row => row.querySelector('.session-section-label')?.textContent === 'Agents' && !row.closest('[aria-level="2"]'));
				return header?.querySelector('.session-section-icon')?.classList.contains('codicon-rocket');
			};

			assert.deepStrictEqual({
				ownLabel: agentsIcon('Agents (mine)'),
				sharedLabel: agentsIcon('Agents'),
				sharedLabelPinnedAway: agentsIcon('Agents', ['in the user\'s agents']),
			}, {
				ownLabel: true,
				sharedLabel: false,
				sharedLabelPinnedAway: false,
			});
		});

		for (const quality of ['stable', 'insider']) {
			test(`a pin from before a workspace's rename shows on its label while not separate, and unpinning it there clears it (${quality})`, () => {
				let formerKey = '';
				// The user's workspace has a label of its own, so that Agents is the renamed workspace's alone
				const { list, harness } = render(harness => {
					formerKey = rowId(harness, oldAgentsFile);
					harness.instantiationService.get(ISessionsListModelService).pinSection(formerKey);
					harness.instantiationService.stub(IProductService, { ...TestProductService, quality });
					void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
				}, undefined, () => false, { usersAgentsLabel: 'Agents (mine)' });
				const pinned = () => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children.flatMap(child => child.type !== 'session' ? [child.label] : []) : []);
				const pinnedOff = pinned();
				list.setHeaderPinned('workspace:Agents', false);

				assert.deepStrictEqual({ pinnedOff, unpinned: pinned(), formerPinned: harness.instantiationService.get(ISessionsListModelService).pinnedSectionIds.get().includes(formerKey) }, {
					pinnedOff: ['Agents'],
					unpinned: [],
					formerPinned: false,
				});
			});

			test(`a pin from before a workspace's rename shows on its label while not separate once the workspace learns of the rename, without another change (${quality})`, async () => {
				let formerKey = '';
				const { list, harness } = render(harness => {
					formerKey = rowId(harness, oldAgentsFile);
					harness.instantiationService.get(ISessionsListModelService).pinSection(formerKey);
					// The workspace does not know its former file yet, so that the Agents label has two files' sessions
					harness.workspacesService.managedWorkspaces.set([{ ...agents, previousUris: undefined }], undefined);
					harness.instantiationService.stub(IProductService, { ...TestProductService, quality });
					void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
				}, undefined, () => false, { usersAgentsLabel: 'Agents (mine)' });
				list.setVisible(true);
				const pinned = () => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children.flatMap(child => child.type !== 'session' ? [child.label] : []) : []);
				const before = pinned();
				harness.workspacesService.managedWorkspaces.set([agents], undefined);
				await new Promise<void>(resolve => disposables.add(scheduleAtNextAnimationFrame(mainWindow, () => resolve(), -1000)));

				assert.deepStrictEqual({ before, after: pinned() }, { before: [], after: ['Agents'] });
			});
		}

		test('a session whose workspace changes in place, so that its label is shared, no longer pins one workspace by that label', () => {
			const mine = createTestSession('mine', { folders: [URI.file('/work/mine')], workspaceLabel: 'Mine' }).session;
			const loading = createTestSession('loading', { folders: [URI.file('/work/other')], workspaceLabel: 'Other' }).session;
			// The session's workspace as it loads: first another label, then the one the first workspace has
			const workspace = observableValue<ISessionWorkspace | undefined>('workspace', loading.workspace.get());
			const harness = createListHarness(disposables, [mine, { ...loading, workspace }]);
			let separate = false;
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 800), {
				grouping: () => SessionsGrouping.Workspace,
				separateGroupsAndWorkspaces: () => separate,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(800, 400);
			const pinned = () => list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children.flatMap(child => child.type !== 'session' ? [child.label] : []) : []);
			list.setHeaderPinned('workspace:Mine', true);
			separate = true;
			list.update();
			const before = pinned();
			workspace.set(createTestSession('other', { folders: [URI.file('/work/other')], workspaceLabel: 'Mine' }).session.workspace.get(), undefined);
			list.update();

			assert.deepStrictEqual({ before, after: pinned() }, { before: ['mine'], after: [] });
		});

		test('a label that a hidden session shares with another workspace still pins no row', () => {
			let separate = false;
			// The user's Agents workspace's only session is pinned, so the Agents label lists one workspace's sessions
			const { list } = render(undefined, undefined, () => separate, { pinnedTitles: ['in the user\'s agents'] });
			list.setHeaderPinned('workspace:Agents', true);
			separate = true;
			list.update();

			assert.deepStrictEqual(list.getTreeSnapshot().flatMap(node => node.type !== 'session' && node.id === 'pinned' ? node.children.flatMap(child => child.type !== 'session' ? [child.label] : []) : []), []);
		});

		test('the top-level headers, and only those, take the compact twistie while groups and workspaces are separate', () => {
			let separate = true;
			const { list, container } = render(undefined, undefined, () => separate);
			const twisties = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].flatMap(row => {
				const chevron = row.querySelector('.session-section-chevron.collapsible');
				return chevron ? [`${row.getAttribute('aria-level')} ${chevron.classList.contains('codicon-chevron-down-compact') ? 'compact' : chevron.classList.contains('codicon-chevron-down') ? 'base' : 'other'}`] : [];
			});
			const on = [...new Set(twisties())];
			separate = false;
			list.update();

			assert.deepStrictEqual({ on, off: [...new Set(twisties())] }, { on: ['1 compact', '2 base', '3 base'], off: ['1 base', '2 base'] });
		});

		test('a pinned workspace row dropped on a group row, or a group row dropped on a workspace row, is not moved, as the workspace rows are listed by name', () => {
			const { list, container } = render();
			const toolsId = `workspace:${URI.file('/work/tools').toString()}`;
			list.setHeaderPinned(toolsId, true);
			const outline = (nodes: readonly SessionsListSnapshotNode[]): unknown[] => nodes.map(node => node.type === 'session' ? node.session.title.get() : { [node.label]: outline(node.children) });
			const before = outline(list.getTreeSnapshot());
			const rowOf = (label: string) => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(row => row.querySelector('.session-section-label')?.textContent === label)!;
			const drag = (from: string, to: string) => {
				const dataTransfer = new DataTransfer();
				const source = rowOf(from);
				source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
				rowOf(to).dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
				rowOf(to).dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
				source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }));
			};
			drag('tools', 'Release');
			// The first row of the user's Agents workspace, which is not pinned
			drag('Release', 'Agents');

			assert.deepStrictEqual({ after: outline(list.getTreeSnapshot()), toolsPinned: list.isHeaderPinned(toolsId) }, { after: before, toolsPinned: true });
		});

		test('keeps the collapse state of its sections and rows, and lists by workspace while not separate, in the same tree, with the header rows at their level and expanded state', () => {
			let separate = true;
			// Workspaces off: not separate, the sessions list by their workspace's label
			const { list, snapshot, container } = render(harness => void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, false), undefined, () => separate);
			const tree = container.querySelector('.monaco-list');
			// The top-level header rows as a screen reader gets them: level and expanded state
			const headerRows = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row[aria-level="1"]')]
				.map(row => `${row.querySelector('.session-section-label')?.textContent} ${row.getAttribute('aria-level')} ${row.getAttribute('aria-expanded')}`);
			list.setHeaderCollapsed('groups', true);
			list.setHeaderCollapsed(`workspace:${URI.file('/work/tools').toString()}`, true);
			const collapsed = snapshot();
			const separateHeaders = headerRows();
			separate = false;
			list.update();
			const byWorkspace = list.getTreeSnapshot().filter(node => node.type !== 'session').map(node => node.label);
			const byWorkspaceHeaders = headerRows();
			separate = true;
			list.update();

			assert.deepStrictEqual({ collapsed, byWorkspace, back: snapshot(), separateHeaders, byWorkspaceHeaders, sameTree: container.querySelector('.monaco-list') === tree }, {
				collapsed: [
					{ 'Groups (collapsed)': [{ 'Release': ['in release'] }] },
					{ 'Workspaces': [{ 'Agents': ['in agents', 'in agents before rename', { 'Compare: Fix': ['attempt-1', 'attempt-2'] }] }, { 'Agents': ['in the user\'s agents'] }, { 'tools (collapsed)': ['in a folder'] }] },
				],
				// Group by Workspace lists by the sessions' workspace label, with the custom group among the sections
				byWorkspace: ['Release', 'Agents', 'tools'],
				back: collapsed,
				separateHeaders: ['Groups 1 false', 'Workspaces 1 true'],
				byWorkspaceHeaders: ['Release 1 true', 'Agents 1 true', 'tools 1 true'],
				sameTree: true,
			});
		});

		for (const separate of [true, false]) {
			test(`the headers that hold the session the window restores stay collapsed after a reload, and a session the user opens later expands them (${separate ? 'separate' : 'not separate'})`, () => {
				const { list, harness } = render(undefined, undefined, () => separate);
				const createList = () => {
					const created = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(400, 1400), {
						grouping: () => SessionsGrouping.Workspace,
						separateGroupsAndWorkspaces: () => separate,
						sorting: () => SessionsSorting.Created,
						onSessionOpen: () => { },
					}));
					created.layout(1400, 400);
					return created;
				};
				// The headers above a session's row, outermost first, and which of them are collapsed
				const headersOf = (of: SessionsList, title: string) => {
					const find = (nodes: readonly SessionsListSnapshotNode[], path: string[]): string[] | undefined => {
						for (const node of nodes) {
							if (node.type === 'session') {
								if (node.session.title.get() === title) {
									return path;
								}
							} else {
								const found = find(node.children, [...path, `${node.id}${node.collapsed ? ' (collapsed)' : ''}`]);
								if (found) {
									return found;
								}
							}
						}
						return undefined;
					};
					return find(of.getTreeSnapshot(), []) ?? [];
				};
				for (const header of headersOf(list, 'in release')) {
					list.setHeaderCollapsed(header, true);
				}
				const collapsed = headersOf(list, 'in release');
				const sessionOf = (title: string) => harness.managementService.getSessions().find(session => session.title.get() === title)!;
				// As after a reload: a list created anew reads the saved state, and the window then restores the session it showed
				const reloaded = createList();
				const shown = observableValue<ISession | undefined>('shown', undefined);
				const initialRestoreComplete = observableValue('initialRestoreComplete', false);
				harness.store.add(revealMainWindowSession(reloaded, shown, initialRestoreComplete));
				shown.set(sessionOf('in release'), undefined);
				const restored = headersOf(reloaded, 'in release');
				const reloadedAgain = headersOf(createList(), 'in release');
				// Once the restore completes, a session the user opens, such as from another window, is revealed
				initialRestoreComplete.set(true, undefined);
				shown.set(sessionOf('in a folder'), undefined);
				shown.set(sessionOf('in release'), undefined);

				assert.deepStrictEqual({ restored, reloadedAgain, opened: headersOf(reloaded, 'in release') }, {
					restored: collapsed,
					reloadedAgain: collapsed,
					opened: collapsed.map(header => header.replace(' (collapsed)', '')),
				});
			});
		}
	});
});
