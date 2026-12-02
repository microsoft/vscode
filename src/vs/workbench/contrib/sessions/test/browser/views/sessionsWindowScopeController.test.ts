/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { autorun, observableValue } from '../../../../../../base/common/observable.js';
import { extUriIgnorePathCase } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { toWorkspaceFolder, WorkbenchMode, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { IAgentsModeService, IAgentsModeWillChangeEvent } from '../../../../../services/agentsMode/common/agentsMode.js';
import { IChatEntitlementService, IChatSentiment } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchWorkspaceContextService } from '../../../../../services/workspaces/common/workbenchWorkspaceContextService.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { ChatConfiguration } from '../../../../chat/common/constants.js';
import { SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING } from '../../../common/sessionConfig.js';
import { getInboxWorkspaceOptions, SessionsListFilters } from '../../../browser/views/sessionsListFilters.js';
import { buildTestSession, getTestWorkspaceFile } from '../../common/testSessionBuilder.js';
import { SessionsWindowScopeController } from '../../../browser/views/sessionsWindowScopeController.js';
import { TestSessionWorkspacesService } from '../testSessionWorkspacesService.js';
import { IOpenNewSessionOptions, IOpenNewSessionResult, ISessionsService } from '../../../browser/sessionsService.js';

suite('SessionsWindowScopeController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	type WindowKind = 'agents' | 'empty' | 'folder' | 'multiRoot';

	/**
	 * A window of `kind`, whose own folders are `windowFolders`, of the `.code-workspace` file `windowWorkspaceFile` if any,
	 * which turns into the Agents mode while it is in Agents mode.
	 */
	function createScope({ chatEnabled = true, hidden = false, kind = 'agents' as WindowKind, enabled = false, inboxEnabled = false, windowFolders = [] as URI[], windowWorkspaceFile = undefined as URI | undefined, restoredInMode = false, openViewOnEnter = false } = {}) {
		const folder = URI.file('/work/repo');
		// Like the workbench workspace, each mode keeps its own scope
		const scopes = new Map<WorkbenchMode, URI | undefined>([[WorkbenchMode.Editor, folder], [WorkbenchMode.Agents, folder]]);
		const scopeWrites: string[] = [];
		let state = kind === 'folder' ? WorkbenchState.FOLDER : kind === 'multiRoot' ? WorkbenchState.WORKSPACE : WorkbenchState.EMPTY;
		let shownFolders: URI[] = [];
		const onDidChangeWorkbenchState = store.add(new Emitter<WorkbenchState>());
		/** Like the window showing another workspace than its own, here its first folder alone, which its own workspace stays. */
		const showFirstFolder = () => {
			state = WorkbenchState.FOLDER;
			shownFolders = windowFolders.slice(0, 1);
			onDidChangeWorkbenchState.fire(state);
		};
		const agentsMode = { isActive: restoredInMode, onWillChange: store.add(new Emitter<IAgentsModeWillChangeEvent>()), onDidChange: store.add(new Emitter<boolean>()) };
		let controller: SessionsWindowScopeController;
		let openedFilters: SessionsListFilters | undefined;
		const onDidChangeWorkbenchMode = store.add(new Emitter<WorkbenchMode>());
		/** Opens a Sessions view, which creates its own controller and filters. */
		const openView = () => {
			controller = createController();
			openedFilters = filters();
			controller.setScopeBarFilters(openedFilters);
			return openedFilters;
		};
		/** Like the switch, which delivers the mode's configuration between its events; with `openViewOnEnter`, that creates the Chat view's Sessions list. */
		const setAgentsMode = (active: boolean) => {
			agentsMode.onWillChange.fire({ active });
			agentsMode.isActive = active;
			onDidChangeWorkbenchMode.fire(active ? WorkbenchMode.Agents : WorkbenchMode.Editor);
			configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: section => section === ChatConfiguration.ChatViewSessionsListEnabled, affectedKeys: new Set([ChatConfiguration.ChatViewSessionsListEnabled]), change: { keys: [ChatConfiguration.ChatViewSessionsListEnabled], overrides: [] }, source: ConfigurationTarget.DEFAULT });
			agentsMode.onDidChange.fire(active);
		};
		const workspace = new class extends mock<IWorkbenchWorkspaceContextService>() {
			override onDidChangeWorkspaceFolders = Event.None;
			override onDidChangeWorkbenchState = onDidChangeWorkbenchState.event;
			override onDidChangeWorkbenchMode = onDidChangeWorkbenchMode.event;
			override getWorkbenchMode() { return kind === 'agents' || agentsMode.isActive ? WorkbenchMode.Agents : WorkbenchMode.Editor; }
			override getWorkbenchState() { return state; }
			override getWorkspace() { return { id: 'repo', uri: folder, folders: shownFolders.map(uri => toWorkspaceFolder(uri)) }; }
			override getWorkbenchScope() { return scopes.get(this.getWorkbenchMode()); }
			override setWorkbenchScope(value: URI | undefined) { scopeWrites.push(`${this.getWorkbenchMode()}:${value?.path}`); scopes.set(this.getWorkbenchMode(), value); }
			override resetWorkbenchScope() { scopeWrites.push(`${this.getWorkbenchMode()}:reset`); scopes.set(this.getWorkbenchMode(), folder); }
		}();
		// `enabled` is the value of the removed workspaces filter setting, which a user may still have in their settings
		const configuration = new TestConfigurationService({ 'sessions.list.workspacesFilter.enabled': enabled, [SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING]: inboxEnabled });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const identity = upcastPartial<IUriIdentityService>({ extUri: extUriIgnorePathCase });
		const contextKeyService = new MockContextKeyService();
		contextKeyService.createKey(ChatContextKeys.enabled.key, chatEnabled);
		const sentiment = observableValue<IChatSentiment>('sentiment', { hidden });
		const chatEntitlementService = upcastPartial<IChatEntitlementService>({ sentimentObs: sentiment, get sentiment() { return sentiment.get(); } });
		const agentsModeService = upcastPartial<IAgentsModeService>({ windowFolders, getWindowWorkspace: () => windowWorkspaceFile && agentsMode.isActive ? { id: 'team', configPath: windowWorkspaceFile } : undefined, get isActive() { return agentsMode.isActive; }, onWillChange: agentsMode.onWillChange.event, onDidChange: agentsMode.onDidChange.event });
		const storage = store.add(new InMemoryStorageService());
		const logService = store.add(new NullLogService());
		const sessionWorkspaces = new TestSessionWorkspacesService();
		const newSessions: string[] = [];
		const sessionsService = upcastPartial<ISessionsService>({ openNewSession: async (options?: IOpenNewSessionOptions) => { newSessions.push(`${options?.folderUri?.path}`); return upcastPartial<IOpenNewSessionResult>({}); } });
		// Each Sessions view of the window creates its own controller
		const createController = () => store.add(new SessionsWindowScopeController(workspace, configuration, identity, contextKeyService, chatEntitlementService, agentsModeService, storage, sessionWorkspaces, sessionsService));
		if (openViewOnEnter) {
			store.add(configuration.onDidChangeConfiguration(e => {
				if (agentsMode.isActive && e.affectsConfiguration(ChatConfiguration.ChatViewSessionsListEnabled)) {
					openView();
				}
			}));
		} else {
			controller = createController();
		}
		const filters = () => store.add(new SessionsListFilters(storage, logService, configuration, identity));
		return { get controller() { return controller; }, get openedFilters() { return openedFilters; }, createController, workspace, configuration, filters, sentiment, setAgentsMode, openView, showFirstFolder, scopeWrites, newSessions };
	}

	test('a Sessions view opened after a folder window entered Agents mode starts on the window folder, not the stored pick', () => {
		const window = createScope({ kind: 'folder', windowFolders: [URI.file('/work/app')] });
		window.filters().pickInboxWorkspace(SessionsListFilters.toLocalInboxWorkspace(URI.file('/work/other')));
		window.setAgentsMode(true);
		const filters = window.openView();
		assert.deepStrictEqual({
			pick: filters.inboxScope.workspace,
			scope: window.workspace.getWorkbenchScope()?.path,
		}, {
			pick: SessionsListFilters.toLocalInboxWorkspace(URI.file('/work/app')),
			scope: '/work/app',
		});
	});

	test('a shared Sessions view created as the open Chat view enters Agents mode starts on the window folder', () => {
		const window = createScope({ kind: 'folder', windowFolders: [URI.file('/work/app')], openViewOnEnter: true });
		window.setAgentsMode(true);
		assert.deepStrictEqual({
			pick: window.openedFilters?.inboxScope.workspace,
			scope: window.workspace.getWorkbenchScope()?.path,
		}, {
			pick: SessionsListFilters.toLocalInboxWorkspace(URI.file('/work/app')),
			scope: '/work/app',
		});
	});

	test('late-created views fix the pick of folder and multi-root windows on their own folder or workspace file, and leave empty windows and the editor scope alone', () => {
		const run = (kind: WindowKind, windowFolders: URI[], windowWorkspaceFile?: URI) => {
			const window = createScope({ kind, windowFolders, windowWorkspaceFile, openViewOnEnter: true });
			window.filters().pickInboxWorkspace(SessionsListFilters.toLocalInboxWorkspace(URI.file('/work/other')));
			window.setAgentsMode(true);
			const snapshot = () => {
				const workspace = window.openedFilters?.inboxScope.workspace;
				return {
					pick: workspace && workspace !== 'none' ? `${workspace.label}${workspace.workspaceRow ? ' (workspace)' : ''}` : workspace,
					scope: window.workspace.getWorkbenchScope()?.path,
					fixed: window.controller.scopePickFixed.get(),
				};
			};
			const entered = snapshot();
			window.setAgentsMode(false);
			return { entered, left: snapshot() };
		};
		const app = URI.file('/work/app');
		assert.deepStrictEqual({
			workspace: run('multiRoot', [app, URI.file('/work/second')], URI.file('/work/team.code-workspace')),
			folder: run('folder', [app]),
			empty: run('empty', []),
		}, {
			// Its own workspace file, which scopes the window to that file, as a workspace window's scope is
			workspace: {
				entered: { pick: 'team (workspace)', scope: '/work/team.code-workspace', fixed: true },
				left: { pick: 'other', scope: '/work/repo', fixed: false },
			},
			folder: {
				entered: { pick: 'app', scope: '/work/app', fixed: true },
				left: { pick: 'other', scope: '/work/repo', fixed: false },
			},
			empty: {
				entered: { pick: 'other', scope: '/work/repo', fixed: false },
				left: { pick: 'other', scope: '/work/repo', fixed: false },
			},
		});
	});

	test('only the Agents window and empty editor windows show the Inbox bar', () => {
		const result: Record<string, boolean> = {};
		for (const kind of ['agents', 'empty', 'folder', 'multiRoot'] as const) {
			result[kind] = createScope({ kind }).controller.isScopeBarWindow.get();
		}
		assert.deepStrictEqual(result, { agents: true, empty: true, folder: false, multiRoot: false });
	});

	test('Inbox bar enablement follows the window type and setting across mode changes', async () => {
		const results: Record<string, boolean[]> = {};
		for (const kind of ['agents', 'empty', 'folder', 'multiRoot'] as const) {
			const window = createScope({ kind, enabled: false, inboxEnabled: true, windowFolders: kind === 'folder' || kind === 'multiRoot' ? [URI.file('/work/app')] : [] });
			const values: boolean[] = [];
			store.add(autorun(reader => values.push(window.controller.inboxBarEnabled.read(reader))));
			window.setAgentsMode(true);
			window.setAgentsMode(false);
			const key = SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING;
			await window.configuration.setUserConfiguration(key, false);
			window.configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: section => section === key, affectedKeys: new Set([key]), change: { keys: [key], overrides: [] }, source: ConfigurationTarget.USER });
			await window.configuration.setUserConfiguration(key, true);
			window.configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: section => section === key, affectedKeys: new Set([key]), change: { keys: [key], overrides: [] }, source: ConfigurationTarget.USER });
			results[kind] = values;
		}
		assert.deepStrictEqual(results, {
			agents: [true, false, true],
			empty: [true, false, true],
			folder: [false, true, false],
			multiRoot: [false, true, false],
		});
	});

	test('the fixed pick scopes the window only while AI features are neither disabled nor hidden', () => {
		const app = URI.file('/work/app');
		const disabled = createScope({ kind: 'folder', windowFolders: [app], chatEnabled: false });
		disabled.controller.setScopeBarFilters(disabled.filters());
		disabled.setAgentsMode(true);
		const hidden = createScope({ kind: 'folder', windowFolders: [app], hidden: true });
		hidden.controller.setScopeBarFilters(hidden.filters());
		hidden.setAgentsMode(true);
		const whileHidden = hidden.workspace.getWorkbenchScope()?.path;
		hidden.sentiment.set({ hidden: false }, undefined);
		assert.deepStrictEqual({
			disabled: disabled.workspace.getWorkbenchScope()?.path,
			whileHidden,
			shown: hidden.workspace.getWorkbenchScope()?.path,
		}, { disabled: '/work/repo', whileHidden: '/work/repo', shown: '/work/app' });
	});

	test('the bar filters the list only and never scopes the window, also where the removed workspaces filter setting is still on', () => {
		const result: Record<string, string[]> = {};
		for (const kind of ['agents', 'empty'] as const) {
			const { controller, filters, scopeWrites } = createScope({ kind, enabled: true });
			const bar = filters();
			controller.setScopeBarFilters(bar);
			bar.setInboxWorkspace({ environment: 'local', resource: 'file:///other', label: 'other' });
			result[kind] = scopeWrites;
		}
		assert.deepStrictEqual(result, { agents: [], empty: [] });
	});

	test('a folder window in Agents mode stays scoped to its own folder, which the user cannot change, also where the removed workspaces filter setting is still on', () => {
		const { controller, workspace, filters, setAgentsMode } = createScope({ kind: 'folder', enabled: true, windowFolders: [URI.file('/work/app')] });
		const bar = filters();
		bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/other', label: 'other' });
		controller.setScopeBarFilters(bar);
		setAgentsMode(true);
		assert.deepStrictEqual({ fixed: controller.scopePickFixed.get(), scope: workspace.getWorkbenchScope()?.path }, { fixed: true, scope: '/work/app' });
	});

	test('disposing does not clear a window scope another component set later', () => {
		const { controller, workspace, filters, setAgentsMode } = createScope({ kind: 'folder', windowFolders: [URI.file('/work/app')] });
		controller.setScopeBarFilters(filters());
		setAgentsMode(true);
		workspace.setWorkbenchScope(URI.file('/another-owner'));
		controller.dispose();
		assert.strictEqual(workspace.getWorkbenchScope()?.toString(), 'file:///another-owner');
	});

	test('a fixed pick equal to the default scope is set explicitly', () => {
		const { controller, filters, setAgentsMode, scopeWrites } = createScope({ kind: 'folder', windowFolders: [URI.file('/work/repo')] });
		controller.setScopeBarFilters(filters());
		setAgentsMode(true);
		assert.deepStrictEqual(scopeWrites, [`${WorkbenchMode.Agents}:/work/repo`]);
	});

	test('a window with folders in Agents mode is scoped to its fixed pick', () => {
		const run = (windowFolders: URI[]) => {
			const { controller, workspace, filters, setAgentsMode } = createScope({ kind: windowFolders.length ? 'folder' : 'empty', windowFolders });
			const bar = filters();
			bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/app', label: 'app' });
			controller.setScopeBarFilters(bar);
			const state = () => ({
				fixed: controller.scopePickFixed.get(),
				scope: workspace.getWorkbenchScope()?.path, offered: controller.windowWorkspaces.get().map(folder => folder.label),
			});
			const before = state();
			setAgentsMode(true);
			const entered = state();
			setAgentsMode(false);
			return { before, entered, left: state() };
		};
		const notScoped = { fixed: false, scope: '/work/repo', offered: [] };
		assert.deepStrictEqual({
			folder: run([URI.file('/work/app')]),
			empty: run([]),
		}, {
			// Scoped to the pick in the mode, which the user can't change, and back to the window's own scope on leaving
			folder: { before: notScoped, entered: { fixed: true, scope: '/work/app', offered: ['app'] }, left: notScoped },
			// An empty window is not scoped in the mode
			empty: { before: notScoped, entered: notScoped, left: notScoped },
		});
	});

	test('disposing with a fixed pick does not update the list, which the view disposes with it', () => {
		const { controller, filters, setAgentsMode } = createScope({ kind: 'folder', windowFolders: [URI.file('/work/app')] });
		const bar = filters();
		bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/other', label: 'other' });
		controller.setScopeBarFilters(bar);
		setAgentsMode(true);
		let changes = 0;
		store.add(bar.onDidChange(() => changes++));
		const fixed = controller.scopePickFixed.get();
		controller.dispose();
		// The bar stays fixed after the dispose: its filters go away with the view
		assert.deepStrictEqual({ fixed, changes }, { fixed: true, changes: 0 });
	});

	test('replacing the bar filters with a fixed pick unfixes the old ones, which pick the stored pick again', () => {
		const { controller, filters, setAgentsMode } = createScope({ kind: 'folder', windowFolders: [URI.file('/work/app')] });
		const bar = filters();
		bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/other', label: 'other' });
		const picked = (filters: SessionsListFilters) => {
			const workspace = filters.inboxScope.workspace;
			return workspace === undefined ? 'all' : workspace === 'none' ? 'none' : workspace.label;
		};
		controller.setScopeBarFilters(bar);
		setAgentsMode(true);
		const fixed = picked(bar);
		const otherBar = filters();
		controller.setScopeBarFilters(otherBar);
		assert.deepStrictEqual({ fixed, replaced: picked(bar), other: picked(otherBar) }, { fixed: 'app', replaced: 'other', other: 'app' });
	});

	test('entering Agents mode scopes the window to its folder, never to the stale pick first', () => {
		const run = (windowFolders: URI[]) => {
			const { controller, filters, setAgentsMode, scopeWrites } = createScope({ kind: windowFolders.length ? 'folder' : 'empty', windowFolders });
			const bar = filters();
			bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/other', label: 'other' });
			controller.setScopeBarFilters(bar);
			scopeWrites.splice(0);
			setAgentsMode(true);
			return scopeWrites;
		};
		assert.deepStrictEqual({ folder: run([URI.file('/work/app')]), empty: run([]) }, {
			folder: [`${WorkbenchMode.Agents}:/work/app`],
			empty: [],
		});
	});

	test('a window with folders leaving Agents mode does not touch its editor scope', () => {
		const { controller, filters, setAgentsMode, scopeWrites } = createScope({ kind: 'folder', windowFolders: [URI.file('/work/app')] });
		controller.setScopeBarFilters(filters());
		setAgentsMode(true);
		const entered = scopeWrites.splice(0);
		setAgentsMode(false);
		assert.deepStrictEqual({ entered, left: scopeWrites }, { entered: [`${WorkbenchMode.Agents}:/work/app`], left: [] });
	});

	test('fixes the pick of a window entering or restoring in Agents mode on its first folder, and gives the user\'s pick back on leaving', () => {
		const run = ({ windowFolders, restoredInMode = false }: { windowFolders: URI[]; restoredInMode?: boolean }) => {
			const { controller, filters, setAgentsMode } = createScope({ kind: windowFolders.length ? 'folder' : 'empty', windowFolders, restoredInMode });
			const bar = filters();
			bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/other', label: 'other' });
			const picked = () => {
				const workspace = bar.inboxScope.workspace;
				return workspace === undefined ? 'all' : workspace === 'none' ? 'none' : workspace.label;
			};
			controller.setScopeBarFilters(bar);
			const restored = picked();
			setAgentsMode(true);
			const entered = picked();
			setAgentsMode(false);
			return { restored, entered, left: picked() };
		};
		const folder = (name: string) => URI.file(`/work/${name}`);
		assert.deepStrictEqual({
			folder: run({ windowFolders: [folder('repo')] }),
			multiRoot: run({ windowFolders: [folder('first'), folder('second')] }),
			empty: run({ windowFolders: [] }),
			restored: run({ windowFolders: [folder('repo')], restoredInMode: true }),
		}, {
			// The pick is fixed on the folder, which is not the user's: leaving gives the user's pick back
			folder: { restored: 'other', entered: 'repo', left: 'other' },
			multiRoot: { restored: 'other', entered: 'first', left: 'other' },
			empty: { restored: 'other', entered: 'other', left: 'other' },
			restored: { restored: 'repo', entered: 'repo', left: 'other' },
		});
	});

	test('a window with folders in Agents mode is scoped to its folder, or to all workspaces as the user switches to them', () => {
		const run = (windowFolders: URI[]) => {
			const { controller, workspace, filters, setAgentsMode } = createScope({ kind: windowFolders.length ? 'folder' : 'empty', windowFolders });
			controller.setScopeBarFilters(filters());
			const state = () => ({ offered: controller.offersWorkspaceToggle.get(), fixed: controller.scopePickFixed.get(), scope: workspace.getWorkbenchScope()?.path });
			const before = state();
			setAgentsMode(true);
			const entered = state();
			controller.setShowAllWorkspaces(controller.offersWorkspaceToggle.get());
			const all = state();
			controller.setShowAllWorkspaces(false);
			const own = state();
			setAgentsMode(false);
			return { before, entered, all, own, left: state() };
		};
		const notScoped = { offered: false, fixed: false, scope: '/work/repo' };
		assert.deepStrictEqual({ folder: run([URI.file('/work/app')]), empty: run([]) }, {
			folder: { before: notScoped, entered: { offered: true, fixed: true, scope: '/work/app' }, all: { offered: true, fixed: true, scope: undefined }, own: { offered: true, fixed: true, scope: '/work/app' }, left: notScoped },
			// An empty window has no folder of its own to switch from
			empty: { before: notScoped, entered: notScoped, all: notScoped, own: notScoped, left: notScoped },
		});
	});

	test('a multi-root window in Agents mode lists the sessions of its own workspace file and the chats without a workspace only, all as the user switches to all workspaces, and its own again after', () => {
		const sessions = [
			buildTestSession({ id: 'team', title: 'team', workspace: 'app', workspaceFile: 'team' }).session,
			buildTestSession({ id: 'chat', title: 'chat', isQuickChat: true }).session,
			// Of a member folder alone, and of another workspace file that shares the folder
			buildTestSession({ id: 'folder', title: 'folder', workspace: 'app' }).session,
			buildTestSession({ id: 'other', title: 'other', workspace: 'app', workspaceFile: 'other' }).session,
		];
		const { controller, filters, setAgentsMode, workspace } = createScope({ kind: 'multiRoot', windowFolders: [URI.file('/home/user/projects/app'), URI.file('/home/user/projects/tools')], windowWorkspaceFile: getTestWorkspaceFile('team') });
		const bar = filters();
		controller.setScopeBarFilters(bar);
		const state = () => ({ listed: sessions.filter(session => bar.matchesInboxScope(session)).map(session => session.sessionId), scope: workspace.getWorkbenchScope()?.path });
		setAgentsMode(true);
		const own = state();
		controller.setShowAllWorkspaces(true);
		const all = state();
		controller.setShowAllWorkspaces(false);

		assert.deepStrictEqual({ own, all, ownAgain: state() }, {
			own: { listed: ['team', 'chat'], scope: '/home/user/AgentsWorkspaces/team.code-workspace' },
			all: { listed: ['team', 'chat', 'folder', 'other'], scope: undefined },
			ownAgain: { listed: ['team', 'chat'], scope: '/home/user/AgentsWorkspaces/team.code-workspace' },
		});
	});

	test('a multi-root window in Agents mode keeps listing the sessions of its own workspace file only, and keeps its scope, when it shows its first folder alone', () => {
		const sessions = [
			buildTestSession({ id: 'team', title: 'team', workspace: 'app', workspaceFile: 'team' }).session,
			buildTestSession({ id: 'chat', title: 'chat', isQuickChat: true }).session,
			// Of the first folder alone, and of another workspace file that shares the folder
			buildTestSession({ id: 'folder', title: 'folder', workspace: 'app' }).session,
			buildTestSession({ id: 'other', title: 'other', workspace: 'app', workspaceFile: 'other' }).session,
		];
		const { controller, filters, setAgentsMode, showFirstFolder, workspace } = createScope({ kind: 'multiRoot', windowFolders: [URI.file('/home/user/projects/app'), URI.file('/home/user/projects/tools')], windowWorkspaceFile: getTestWorkspaceFile('team') });
		const bar = filters();
		controller.setScopeBarFilters(bar);
		const state = () => ({ listed: sessions.filter(session => bar.matchesInboxScope(session)).map(session => session.sessionId), scope: workspace.getWorkbenchScope()?.path });
		setAgentsMode(true);
		const before = state();
		showFirstFolder();

		assert.deepStrictEqual({ before, after: state() }, {
			before: { listed: ['team', 'chat'], scope: '/home/user/AgentsWorkspaces/team.code-workspace' },
			after: { listed: ['team', 'chat'], scope: '/home/user/AgentsWorkspaces/team.code-workspace' },
		});
	});

	test('a folder window in Agents mode lists the chats without a workspace on this computer and no session of a workspace file, also one that includes its folder, while the Agents window\'s own pick of the folder does the opposite', () => {
		const sessions = [
			buildTestSession({ id: 'folder', title: 'folder', workspace: 'app' }).session,
			buildTestSession({ id: 'team', title: 'team', workspace: 'app', workspaceFile: 'team' }).session,
			// A chat started from the window, such as a quick chat
			buildTestSession({ id: 'chat', title: 'chat', isQuickChat: true }).session,
			// A chat on a remote agent host, which is not of the window's own workspace on this computer
			buildTestSession({ id: 'remote-chat', title: 'remote-chat', isQuickChat: true, environment: 'remote-host' }).session,
		];
		const { controller, filters, setAgentsMode } = createScope({ kind: 'folder', windowFolders: [URI.file('/home/user/projects/app')] });
		const bar = filters();
		controller.setScopeBarFilters(bar);
		setAgentsMode(true);
		const folderWindow = sessions.filter(session => bar.matchesInboxScope(session)).map(session => session.sessionId);
		// The Agents window, whose pick of the same folder the user makes and can change
		const agentsWindow = filters();
		agentsWindow.pickInboxWorkspace(SessionsListFilters.toLocalInboxWorkspace(URI.file('/home/user/projects/app')));

		assert.deepStrictEqual({ folderWindow, agentsWindow: sessions.filter(session => agentsWindow.matchesInboxScope(session)).map(session => session.sessionId) }, {
			folderWindow: ['folder', 'chat'],
			agentsWindow: ['folder', 'team'],
		});
	});

	test('going back to the window\'s own folder from All Workspaces clears a shown session of another workspace, starting a new session in the folder, and keeps one of the folder', async () => {
		const run = async (workspace: string) => {
			const { controller, filters, setAgentsMode, newSessions } = createScope({ kind: 'folder', windowFolders: [URI.file('/home/user/projects/app')] });
			controller.setScopeBarFilters(filters());
			setAgentsMode(true);
			const shown = buildTestSession({ id: workspace, title: workspace, workspace }).session;
			controller.setShowAllWorkspaces(true, shown);
			const whileShowingAll = [...newSessions];
			controller.setShowAllWorkspaces(false, shown);
			await Promise.resolve();
			return { whileShowingAll, newSessions };
		};
		assert.deepStrictEqual({ otherWorkspace: await run('other'), ownFolder: await run('app') }, {
			otherWorkspace: { whileShowingAll: [], newSessions: ['/home/user/projects/app'] },
			ownFolder: { whileShowingAll: [], newSessions: [] },
		});
	});

	test('a Sessions view opened later in the window starts on All Workspaces when the user switched to it', () => {
		const { controller, createController, workspace, filters, setAgentsMode } = createScope({ kind: 'folder', windowFolders: [URI.file('/work/app')] });
		controller.setScopeBarFilters(filters());
		setAgentsMode(true);
		controller.setShowAllWorkspaces(true);
		controller.dispose();
		const later = createController();
		const bar = filters();
		later.setScopeBarFilters(bar);
		assert.deepStrictEqual({ showAll: later.showAllWorkspaces.get(), picked: bar.inboxScope.workspace, scope: workspace.getWorkbenchScope()?.path }, { showAll: true, picked: undefined, scope: undefined });
	});

	test('the bar offers the window\'s own folders while the pick scopes the window, also before they have sessions', () => {
		const { controller, filters, setAgentsMode } = createScope({ kind: 'folder', windowFolders: [URI.file('/home/user/projects/repo'), URI.file('/home/user/projects/APP')] });
		const bar = filters();
		const sessionOptions = getInboxWorkspaceOptions(['app', 'other'].map(workspace => buildTestSession({ id: workspace, title: workspace, workspace }).session), extUriIgnorePathCase);
		const offered = (environment?: string) => bar.withWindowWorkspaces(sessionOptions, controller.windowWorkspaces.get(), environment).map(workspace => workspace.label);
		const outside = offered();
		setAgentsMode(true);
		assert.deepStrictEqual({ outside, inMode: offered(), otherEnvironment: offered('remote') }, {
			outside: ['app', 'other'],
			// `…/APP` is the `app` sessions' folder where paths ignore case, so it is not offered twice
			inMode: ['app', 'other', 'repo'],
			otherEnvironment: ['app', 'other'],
		});
	});
});
