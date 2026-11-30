/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { extUriIgnorePathCase } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { WorkbenchMode, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { IAgentsModeService, IAgentsModeStartSession, IAgentsModeWillChangeEvent } from '../../../../../services/agentsMode/common/agentsMode.js';
import { IChatEntitlementService, IChatSentiment } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService } from '../../../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../../../services/lifecycle/common/lifecycle.js';
import { IChat, ISession } from '../../../../../services/sessions/common/session.js';
import { IWorkbenchWorkspaceContextService } from '../../../../../services/workspaces/common/workbenchWorkspaceContextService.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { ChatConfiguration } from '../../../../chat/common/constants.js';
import { SESSIONS_LIST_WORKSPACES_FILTER_SETTING } from '../../../common/chatConstants.js';
import { getInboxWorkspaceOptions, SessionsListFilters } from '../../../browser/views/sessionsListFilters.js';
import { buildTestSession } from '../../common/testSessionBuilder.js';
import { SessionsAgentsModeStartPick, SessionsWindowScopeController } from '../../../browser/views/sessionsWindowScopeController.js';
import { IOpenNewSessionOptions, IOpenNewSessionResult, ISessionsService } from '../../../browser/sessionsService.js';
import { IRecentSessionWorkspace } from '../../../common/sessionWorkspaces.js';
import { IChatDeletedEvent, ISessionsChangeEvent, ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { TestSessionWorkspacesService } from '../testSessionWorkspacesService.js';

suite('SessionsWindowScopeController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	type WindowKind = 'agents' | 'empty' | 'folder' | 'multiRoot';

	/**
	 * A window of `kind`, whose own folders are `windowFolders`, which turns into the Agents mode while it is in Agents mode.
	 * The workspaces service knows `workspaces`, and reads and opens the workspace files `workspaceFiles` it does not know.
	 */
	function createScope({ chatEnabled = true, hidden = false, kind = 'agents' as WindowKind, enabled = true, windowFolders = [] as URI[], restoredInMode = false, startScope = undefined as URI | undefined, startSession = undefined as IAgentsModeStartSession | undefined, sessions = [] as ISession[], workspaces = [] as IRecentSessionWorkspace[], workspaceFiles = [] as IRecentSessionWorkspace[], openViewOnEnter = false } = {}) {
		const folder = URI.file('/work/repo');
		// Like the workbench workspace, each mode keeps its own scope
		const scopes = new Map<WorkbenchMode, URI | undefined>([[WorkbenchMode.Editor, folder], [WorkbenchMode.Agents, folder]]);
		const scopeWrites: string[] = [];
		const state = kind === 'folder' ? WorkbenchState.FOLDER : kind === 'multiRoot' ? WorkbenchState.WORKSPACE : WorkbenchState.EMPTY;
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
		/** Like the switch, which delivers the mode's configuration between its events; with `openViewOnEnter`, that creates the Chat view's Sessions list. `resumed` goes back into the mode after a declined workspace switch. */
		const setAgentsMode = (active: boolean, resumed = false) => {
			agentsMode.onWillChange.fire({ active, resumed: active && resumed });
			agentsMode.isActive = active;
			onDidChangeWorkbenchMode.fire(active ? WorkbenchMode.Agents : WorkbenchMode.Editor);
			configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: section => section === ChatConfiguration.ChatViewSessionsListEnabled, affectedKeys: new Set([ChatConfiguration.ChatViewSessionsListEnabled]), change: { keys: [ChatConfiguration.ChatViewSessionsListEnabled], overrides: [] }, source: ConfigurationTarget.DEFAULT });
			agentsMode.onDidChange.fire(active);
		};
		const workspace = new class extends mock<IWorkbenchWorkspaceContextService>() {
			override onDidChangeWorkspaceFolders = Event.None;
			override onDidChangeWorkbenchState = Event.None;
			override onDidChangeWorkbenchMode = onDidChangeWorkbenchMode.event;
			override getWorkbenchMode() { return kind === 'agents' || agentsMode.isActive ? WorkbenchMode.Agents : WorkbenchMode.Editor; }
			override getWorkbenchState() { return state; }
			override getWorkspace() { return { id: 'repo', uri: folder, folders: [] }; }
			override getWorkbenchScope() { return scopes.get(this.getWorkbenchMode()); }
			override setWorkbenchScope(value: URI | undefined) { scopeWrites.push(`${this.getWorkbenchMode()}:${value?.path}`); scopes.set(this.getWorkbenchMode(), value); }
			override resetWorkbenchScope() { scopeWrites.push(`${this.getWorkbenchMode()}:reset`); scopes.set(this.getWorkbenchMode(), folder); }
		}();
		const configuration = new TestConfigurationService({ [SESSIONS_LIST_WORKSPACES_FILTER_SETTING]: enabled });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const identity = upcastPartial<IUriIdentityService>({ extUri: extUriIgnorePathCase });
		const contextKeyService = new MockContextKeyService();
		contextKeyService.createKey(ChatContextKeys.enabled.key, chatEnabled);
		const sentiment = observableValue<IChatSentiment>('sentiment', { hidden });
		const newSessions: (IOpenNewSessionOptions | undefined)[] = [];
		const chatEntitlementService = upcastPartial<IChatEntitlementService>({ sentimentObs: sentiment, get sentiment() { return sentiment.get(); } });
		const agentsModeService = upcastPartial<IAgentsModeService>({ windowFolders, startScope, startSession, get isActive() { return agentsMode.isActive; }, onWillChange: agentsMode.onWillChange.event, onDidChange: agentsMode.onDidChange.event });
		const storage = store.add(new InMemoryStorageService());
		const logService = store.add(new NullLogService());
		const layoutService = upcastPartial<IWorkbenchLayoutService>({ mainContainer: document.createElement('div') });
		// The sessions providers list, which a test changes with `listSessions` and `deleteSession`
		const listed = [...sessions];
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const onDidDeleteSession = store.add(new Emitter<ISession>());
		const onDidDeleteChat = store.add(new Emitter<IChatDeletedEvent>());
		const findChat = (resource: URI) => listed.flatMap(session => session.chats.get().map(chat => ({ session, chat }))).find(({ chat }) => chat.resource.toString() === resource.toString());
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({
			getSession: resource => listed.find(session => session.resource.toString() === resource.toString()),
			getSessionForChatResource: resource => findChat(resource),
			onDidChangeSessions: onDidChangeSessions.event,
			onDidDeleteSession: onDidDeleteSession.event,
			onDidDeleteChat: onDidDeleteChat.event,
		});
		const listSessions = (...added: ISession[]) => {
			listed.push(...added);
			onDidChangeSessions.fire({ added, removed: [], changed: [] });
		};
		const deleteSession = (session: ISession) => {
			listed.splice(listed.indexOf(session), 1);
			onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
			onDidDeleteSession.fire(session);
		};
		const deleteChat = (session: ISession, chat: IChat) => onDidDeleteChat.fire({ session, sessionResource: session.resource, chatResource: chat.resource });
		const opened: string[] = [];
		const sessionsService = upcastPartial<ISessionsService>({
			openNewSession: async options => { newSessions.push(options); return upcastPartial<IOpenNewSessionResult>({}); },
			openSession: async resource => { opened.push(`session:${resource.path}`); },
			openChat: async (session, chat) => { opened.push(`chat:${chat.path}`); },
		});
		const lifecycleService = upcastPartial<ILifecycleService>({ when: async () => { } });
		const sessionWorkspacesService = new class extends TestSessionWorkspacesService {
			override async resolveWorkspaceFile(uri: URI): Promise<IRecentSessionWorkspace> {
				const file = workspaceFiles.find(file => extUriIgnorePathCase.isEqual(file.uri, uri));
				if (!file) {
					throw new Error(`No workspace file ${uri.path}`);
				}
				return file;
			}
			override async openWorkspace(uri: URI): Promise<IRecentSessionWorkspace> {
				const workspace = await this.resolveWorkspaceFile(uri);
				this.managedWorkspaces.set([...this.managedWorkspaces.get(), workspace], undefined);
				return workspace;
			}
		}(workspaces);
		// Window-level, from startup, before any view; created again by `reload`, as the window keeps its storage
		const createStartPick = () => store.add(new SessionsAgentsModeStartPick(agentsModeService, configuration, contextKeyService, chatEntitlementService, layoutService, storage, logService, identity,
			sessionWorkspacesService, sessionsService, sessionsManagementService, lifecycleService));
		createStartPick();
		const createController = () => store.add(new SessionsWindowScopeController(constObservable(false), workspace, configuration, identity, contextKeyService, chatEntitlementService, agentsModeService, storage,
			sessionWorkspacesService, sessionsManagementService, logService));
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
		const setEnabled = async (value: boolean) => {
			const key = SESSIONS_LIST_WORKSPACES_FILTER_SETTING;
			await configuration.setUserConfiguration(key, value);
			configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: section => section === key, affectedKeys: new Set([key]), change: { keys: [key], overrides: [] }, source: ConfigurationTarget.USER });
		};
		return { get controller() { return controller; }, get openedFilters() { return openedFilters; }, createController, workspace, configuration, filters, sentiment, setAgentsMode, setEnabled, openView, scopeWrites, newSessions, storage, reload: createStartPick, listSessions, deleteSession, deleteChat, opened, sessionWorkspaces: sessionWorkspacesService };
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

	test('going back into Agents mode after a declined workspace switch keeps the pick the user made in the mode', () => {
		const window = createScope({ kind: 'folder', windowFolders: [URI.file('/work/app')], openViewOnEnter: true });
		window.setAgentsMode(true);
		window.openedFilters?.pickInboxWorkspace(SessionsListFilters.toLocalInboxWorkspace(URI.file('/work/other')));
		window.setAgentsMode(false);
		window.setAgentsMode(true, true);
		const workspace = window.openedFilters?.inboxScope.workspace;
		assert.deepStrictEqual({
			pick: workspace && workspace !== 'none' ? workspace.label : workspace,
			scope: window.workspace.getWorkbenchScope()?.path,
		}, {
			pick: 'other',
			scope: '/work/other',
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

	test('late-created scope bars seed workspace and empty windows, preserve fixed picks, and leave editor scope alone', () => {
		const run = (kind: WindowKind, windowFolders: URI[], enabled: boolean) => {
			const window = createScope({ kind, windowFolders, enabled, openViewOnEnter: true });
			window.filters().pickInboxWorkspace(SessionsListFilters.toLocalInboxWorkspace(URI.file('/work/other')));
			window.setAgentsMode(true);
			const snapshot = () => {
				const workspace = window.openedFilters?.inboxScope.workspace;
				return {
					pick: workspace && workspace !== 'none' ? workspace.label : workspace,
					scope: window.workspace.getWorkbenchScope()?.path,
					bar: window.controller.barShown.get(),
					fixed: window.controller.scopePickFixed.get(),
				};
			};
			const entered = snapshot();
			window.setAgentsMode(false);
			return { entered, left: snapshot() };
		};
		const app = URI.file('/work/app');
		assert.deepStrictEqual({
			workspace: run('multiRoot', [app, URI.file('/work/second')], true),
			empty: run('empty', [], true),
			folderBarOff: run('folder', [app], false),
			emptyBarOff: run('empty', [], false),
		}, {
			workspace: {
				entered: { pick: 'app', scope: '/work/app', bar: true, fixed: false },
				left: { pick: 'app', scope: '/work/repo', bar: false, fixed: false },
			},
			empty: {
				entered: { pick: undefined, scope: undefined, bar: true, fixed: false },
				left: { pick: undefined, scope: undefined, bar: true, fixed: false },
			},
			folderBarOff: {
				entered: { pick: 'app', scope: '/work/app', bar: false, fixed: true },
				left: { pick: 'other', scope: '/work/repo', bar: false, fixed: false },
			},
			emptyBarOff: {
				entered: { pick: 'other', scope: '/work/repo', bar: false, fixed: false },
				left: { pick: 'other', scope: '/work/repo', bar: false, fixed: false },
			},
		});
	});

	test('the window scope follows the bar pick and is released when the setting turns off or the controller is disposed', async () => {
		const { controller, workspace, filters, setEnabled } = createScope();
		const bar = filters();
		controller.setScopeBarFilters(bar);
		const scopes = [workspace.getWorkbenchScope()?.toString()];
		bar.setInboxWorkspace({ environment: 'local', resource: 'file:///other', label: 'other' });
		scopes.push(workspace.getWorkbenchScope()?.toString());
		await setEnabled(false);
		scopes.push(workspace.getWorkbenchScope()?.toString());
		await setEnabled(true);
		scopes.push(workspace.getWorkbenchScope()?.toString());
		controller.dispose();
		scopes.push(workspace.getWorkbenchScope()?.toString());
		assert.deepStrictEqual(scopes, [undefined, 'file:///other', 'file:///work/repo', 'file:///other', 'file:///work/repo']);
	});

	test('only the Agents window and empty editor windows show the bar and let it scope the window', () => {
		const pick = { environment: 'local', resource: 'file:///other', label: 'other' };
		const result: Record<string, { isScopeBarWindow: boolean; barShown: boolean; scope: string | undefined }> = {};
		for (const kind of ['agents', 'empty', 'folder', 'multiRoot'] as const) {
			const { controller, workspace, filters } = createScope({ kind });
			const bar = filters();
			bar.setInboxWorkspace(pick);
			controller.setScopeBarFilters(bar);
			result[kind] = { isScopeBarWindow: controller.isScopeBarWindow.get(), barShown: controller.barShown.get(), scope: workspace.getWorkbenchScope()?.toString() };
		}
		assert.deepStrictEqual(result, {
			agents: { isScopeBarWindow: true, barShown: true, scope: 'file:///other' },
			empty: { isScopeBarWindow: true, barShown: true, scope: 'file:///other' },
			folder: { isScopeBarWindow: false, barShown: false, scope: 'file:///work/repo' },
			multiRoot: { isScopeBarWindow: false, barShown: false, scope: 'file:///work/repo' },
		});
	});

	test('the bar scopes the window only while AI features are neither disabled nor hidden', () => {
		const pick = { environment: 'local', resource: 'file:///other', label: 'other' };
		const disabled = createScope({ chatEnabled: false });
		const disabledFilters = disabled.filters();
		disabledFilters.setInboxWorkspace(pick);
		disabled.controller.setScopeBarFilters(disabledFilters);
		const hidden = createScope({ hidden: true });
		const hiddenFilters = hidden.filters();
		hiddenFilters.setInboxWorkspace(pick);
		hidden.controller.setScopeBarFilters(hiddenFilters);
		const whileHidden = hidden.workspace.getWorkbenchScope()?.toString();
		hidden.sentiment.set({ hidden: false }, undefined);
		assert.deepStrictEqual({
			disabled: disabled.workspace.getWorkbenchScope()?.toString(),
			whileHidden,
			shown: hidden.workspace.getWorkbenchScope()?.toString(),
		}, { disabled: 'file:///work/repo', whileHidden: 'file:///work/repo', shown: 'file:///other' });
	});

	test('disposing does not clear a window scope another component set later', () => {
		const { controller, workspace, filters } = createScope();
		controller.setScopeBarFilters(filters());
		workspace.setWorkbenchScope(URI.file('/another-owner'));
		controller.dispose();
		assert.strictEqual(workspace.getWorkbenchScope()?.toString(), 'file:///another-owner');
	});

	test('a pick equal to the default scope is set explicitly after another component reset the scope', () => {
		const { controller, workspace, filters, scopeWrites } = createScope();
		const bar = filters();
		bar.setInboxWorkspace({ environment: 'local', resource: 'file:///other', label: 'other' });
		controller.setScopeBarFilters(bar);
		workspace.resetWorkbenchScope();
		scopeWrites.splice(0);
		bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/repo', label: 'repo' });
		assert.deepStrictEqual(scopeWrites, [`${WorkbenchMode.Agents}:/work/repo`]);
	});

	test('a window with folders in Agents mode is scoped to its pick also without the bar, which then fixes the pick', () => {
		const run = (enabled: boolean, windowFolders: URI[]) => {
			const { controller, workspace, filters, setAgentsMode } = createScope({ kind: windowFolders.length ? 'folder' : 'empty', enabled, windowFolders });
			const bar = filters();
			bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/app', label: 'app' });
			controller.setScopeBarFilters(bar);
			const state = () => ({
				scopes: controller.scopesWindow.get(), bar: controller.barShown.get(), fixed: controller.scopePickFixed.get(),
				scope: workspace.getWorkbenchScope()?.path, offered: controller.windowWorkspaces.get().map(folder => folder.label),
			});
			const before = state();
			setAgentsMode(true);
			const entered = state();
			setAgentsMode(false);
			return { before, entered, left: state() };
		};
		const notScoped = { scopes: false, bar: false, fixed: false, scope: '/work/repo', offered: [] };
		assert.deepStrictEqual({
			settingOff: run(false, [URI.file('/work/app')]),
			settingOn: run(true, [URI.file('/work/app')]),
			emptySettingOff: run(false, []),
		}, {
			// Scoped to the pick in the mode, which the hidden bar can't change, and back to the window's own scope on leaving
			settingOff: { before: notScoped, entered: { scopes: true, bar: false, fixed: true, scope: '/work/app', offered: ['app'] }, left: notScoped },
			// The bar shows in the mode, so the user can pick another workspace
			settingOn: { before: notScoped, entered: { scopes: true, bar: true, fixed: false, scope: '/work/app', offered: ['app'] }, left: notScoped },
			// An empty window is scoped in the mode only with the setting on
			emptySettingOff: { before: notScoped, entered: notScoped, left: notScoped },
		});
	});

	test('disposing with a fixed pick does not update the list, which the view disposes with it', () => {
		const { controller, filters, setAgentsMode } = createScope({ kind: 'folder', enabled: false, windowFolders: [URI.file('/work/app')] });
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
		const { controller, filters, setAgentsMode } = createScope({ kind: 'folder', enabled: false, windowFolders: [URI.file('/work/app')] });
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

	test('the pick applies again to the mode an empty window switches to, so leaving does not keep an older pick', () => {
		const { controller, workspace, filters, setAgentsMode } = createScope({ kind: 'empty' });
		const bar = filters();
		bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/first', label: 'first' });
		controller.setScopeBarFilters(bar);
		const before = workspace.getWorkbenchScope()?.path;
		setAgentsMode(true);
		// Entering starts the bar of an empty window on all sessions
		const entered = workspace.getWorkbenchScope()?.path;
		bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/second', label: 'second' });
		setAgentsMode(false);
		assert.deepStrictEqual({ before, entered, left: workspace.getWorkbenchScope()?.path }, { before: '/work/first', entered: undefined, left: '/work/second' });
	});

	test('entering Agents mode scopes the window to where the bar starts, never to the stale pick first', () => {
		const run = (windowFolders: URI[], enabled = true) => {
			const { controller, filters, setAgentsMode, scopeWrites } = createScope({ kind: windowFolders.length ? 'folder' : 'empty', windowFolders, enabled });
			const bar = filters();
			bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/other', label: 'other' });
			controller.setScopeBarFilters(bar);
			scopeWrites.splice(0);
			setAgentsMode(true);
			return scopeWrites;
		};
		assert.deepStrictEqual({ folder: run([URI.file('/work/app')]), folderSettingOff: run([URI.file('/work/app')], false), empty: run([]) }, {
			folder: [`${WorkbenchMode.Agents}:/work/app`],
			// Without the bar the pick is fixed on the window's folder, before the scope follows it
			folderSettingOff: [`${WorkbenchMode.Agents}:/work/app`],
			// The pick of an empty window also scopes it in the editor mode, which it leaves on all sessions
			empty: [`${WorkbenchMode.Editor}:undefined`, `${WorkbenchMode.Agents}:undefined`],
		});
	});

	test('a window with folders leaving Agents mode does not touch its editor scope', () => {
		const { controller, filters, setAgentsMode, scopeWrites } = createScope({ kind: 'folder', enabled: false, windowFolders: [URI.file('/work/app')] });
		controller.setScopeBarFilters(filters());
		setAgentsMode(true);
		const entered = scopeWrites.splice(0);
		setAgentsMode(false);
		assert.deepStrictEqual({ entered, left: scopeWrites }, { entered: [`${WorkbenchMode.Agents}:/work/app`], left: [] });
	});

	test('starts the bar of a window entering or restoring in Agents mode on its first folder, or an empty window on all sessions with the setting on', async () => {
		const run = async ({ enabled, windowFolders, restoredInMode = false, turnSettingOff = false, turnSettingOnInMode = false }: { enabled: boolean; windowFolders: URI[]; restoredInMode?: boolean; turnSettingOff?: boolean; turnSettingOnInMode?: boolean }) => {
			const { controller, filters, setAgentsMode, setEnabled, scopeWrites } = createScope({ kind: windowFolders.length ? 'folder' : 'empty', enabled, windowFolders, restoredInMode });
			const bar = filters();
			bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/other', label: 'other' });
			const picked = () => {
				const workspace = bar.inboxScope.workspace;
				return workspace === undefined ? 'all' : workspace === 'none' ? 'none' : workspace.label;
			};
			controller.setScopeBarFilters(bar);
			const restored = picked();
			if (turnSettingOff) {
				await setEnabled(false);
				return { restored, settingOff: picked() };
			}
			setAgentsMode(true);
			const entered = picked();
			if (turnSettingOnInMode) {
				scopeWrites.splice(0);
				await setEnabled(true);
				const settingOn = picked();
				const settingOnWrites = scopeWrites.splice(0);
				setAgentsMode(false);
				return { restored, entered, settingOn, settingOnWrites, left: picked() };
			}
			setAgentsMode(false);
			return { restored, entered, left: picked() };
		};
		const folder = (name: string) => URI.file(`/work/${name}`);
		assert.deepStrictEqual({
			folder: await run({ enabled: true, windowFolders: [folder('repo')] }),
			multiRoot: await run({ enabled: true, windowFolders: [folder('first'), folder('second')] }),
			empty: await run({ enabled: true, windowFolders: [] }),
			settingOff: await run({ enabled: false, windowFolders: [folder('repo')] }),
			emptySettingOff: await run({ enabled: false, windowFolders: [] }),
			restoredSettingOff: await run({ enabled: false, windowFolders: [folder('repo')], restoredInMode: true }),
			restoredSettingOn: await run({ enabled: true, windowFolders: [folder('repo')], restoredInMode: true, turnSettingOff: true }),
			settingTurnedOnInMode: await run({ enabled: false, windowFolders: [folder('repo')], turnSettingOnInMode: true }),
		}, {
			// Leaving keeps the pick, as a pick of the user's would be
			folder: { restored: 'other', entered: 'repo', left: 'repo' },
			multiRoot: { restored: 'other', entered: 'first', left: 'first' },
			empty: { restored: 'other', entered: 'all', left: 'all' },
			// Without the bar the pick is fixed on the folder, which is not the user's: leaving gives the user's pick back
			settingOff: { restored: 'other', entered: 'repo', left: 'other' },
			emptySettingOff: { restored: 'other', entered: 'other', left: 'other' },
			// Without the bar nothing could have widened the pick, so it starts on the folder again
			restoredSettingOff: { restored: 'repo', entered: 'repo', left: 'other' },
			// With the bar the user's pick stays, until the setting turns off and fixes the pick on the folder again
			restoredSettingOn: { restored: 'other', settingOff: 'repo' },
			// The bar showing in the mode starts on the folder, as when entering with the setting on, not on the pick from before
			// The scope stays on the folder meanwhile: it never moves to the pick from before, not even for a moment
			settingTurnedOnInMode: { restored: 'other', entered: 'repo', settingOn: 'repo', settingOnWrites: [], left: 'repo' },
		});
	});

	test('an empty window opened in Agents mode for a folder starts on it and is scoped to it, also without the bar', () => {
		const run = ({ enabled, startScope, storedPick }: { enabled: boolean; startScope?: URI; storedPick?: boolean }) => {
			const { controller, workspace, filters } = createScope({ kind: 'empty', enabled, restoredInMode: true, startScope });
			const bar = filters();
			if (storedPick) {
				bar.setInboxWorkspace({ environment: 'local', resource: 'file:///work/other', label: 'other' });
			}
			controller.setScopeBarFilters(bar);
			const picked = bar.inboxScope.workspace;
			return {
				picked: picked === undefined ? 'all' : picked === 'none' ? 'none' : picked.label,
				scope: workspace.getWorkbenchScope()?.path,
				offered: controller.windowWorkspaces.get().map(workspace => workspace.label),
			};
		};
		const repo = URI.file('/work/scope');
		assert.deepStrictEqual({
			settingOff: run({ enabled: false, startScope: repo }),
			settingOffStoredPick: run({ enabled: false, startScope: repo, storedPick: true }),
			settingOn: run({ enabled: true, startScope: repo }),
			settingOnStoredPick: run({ enabled: true, startScope: repo, storedPick: true }),
			noScope: run({ enabled: true }),
		}, {
			// Without the bar the pick is fixed on the folder
			settingOff: { picked: 'scope', scope: '/work/scope', offered: ['scope'] },
			settingOffStoredPick: { picked: 'scope', scope: '/work/scope', offered: ['scope'] },
			// With the bar the window starts on the folder, but keeps a pick the user made in it
			settingOn: { picked: 'scope', scope: '/work/scope', offered: ['scope'] },
			settingOnStoredPick: { picked: 'other', scope: '/work/other', offered: ['scope'] },
			// Any other empty window in the mode is unchanged: all sessions
			noScope: { picked: 'all', scope: undefined, offered: [] },
		});
	});

	test('an empty window opened in Agents mode for a folder starts on it only once: views opened later keep the user\'s pick', () => {
		const { controller, createController, filters } = createScope({ kind: 'empty', enabled: true, restoredInMode: true, startScope: URI.file('/work/scope') });
		const picked = (bar: SessionsListFilters) => {
			const workspace = bar.inboxScope.workspace;
			return workspace === undefined ? 'all' : workspace === 'none' ? 'none' : workspace.label;
		};
		const firstView = filters();
		controller.setScopeBarFilters(firstView);
		const started = picked(firstView);
		firstView.pickInboxWorkspace(undefined);
		const laterView = filters();
		createController().setScopeBarFilters(laterView);
		assert.deepStrictEqual({ started, firstView: picked(firstView), laterView: picked(laterView) }, { started: 'scope', firstView: 'all', laterView: 'all' });
	});

	test('an empty window opened in Agents mode for a folder or workspace file starts one new session in it, once per window', async () => {
		const folder = URI.file('/work/scope');
		const workspaceFile = URI.file('/work/agents.code-workspace');
		const agents = upcastPartial<IRecentSessionWorkspace>({ uri: workspaceFile, name: 'Agents', folders: [URI.file('/work/app'), URI.file('/work/lib')] });
		const run = async ({ startScope, restoredInMode = true, laterView = false, known = true }: { startScope?: URI; restoredInMode?: boolean; laterView?: boolean; known?: boolean }) => {
			const { controller, createController, filters, workspace, newSessions, sessionWorkspaces } = createScope({ kind: 'empty', enabled: true, restoredInMode, startScope, workspaces: known ? [agents] : [], workspaceFiles: [agents] });
			const bar = filters();
			controller.setScopeBarFilters(bar);
			if (laterView) {
				createController().setScopeBarFilters(filters());
			}
			// The new session starts once the window has restored
			await timeout(0);
			const picked = bar.inboxScope.workspace;
			return {
				picked: picked === undefined ? 'all' : picked === 'none' ? 'none' : picked.label,
				managed: sessionWorkspaces.managedWorkspaces.get().map(workspace => workspace.name),
				scope: workspace.getWorkbenchScope()?.path,
				newSessions: newSessions.map(options => ({ folderUri: options?.folderUri?.path, workspace: options?.workspaceConfig && { uri: options.workspaceConfig.uri.path, name: options.workspaceConfig.name, folders: options.workspaceConfig.folders.map(folder => folder.path) }, cancelRestore: options?.cancelRestore })),
			};
		};
		assert.deepStrictEqual({
			folder: await run({ startScope: folder }),
			workspaceFile: await run({ startScope: workspaceFile }),
			unknownWorkspaceFile: await run({ startScope: workspaceFile, known: false }),
			laterView: await run({ startScope: folder, laterView: true }),
			noScope: await run({}),
			outsideMode: await run({ startScope: folder, restoredInMode: false }),
		}, {
			folder: { picked: 'scope', managed: ['Agents'], scope: '/work/scope', newSessions: [{ folderUri: '/work/scope', workspace: undefined, cancelRestore: true }] },
			// The workspace row is picked by its name, the window is scoped to its default folder, and the new session selects the workspace
			workspaceFile: { picked: 'Agents', managed: ['Agents'], scope: '/work/app', newSessions: [{ folderUri: '/work/app', workspace: { uri: '/work/agents.code-workspace', name: 'Agents', folders: ['/work/app', '/work/lib'] }, cancelRestore: true }] },
			// A workspace file the workspaces service does not know is opened in it, so the new session's picker can select it,
			// and the bar's pick, seeded before the file was read, is labelled by the workspace's name rather than the file's
			unknownWorkspaceFile: { picked: 'Agents', managed: ['Agents'], scope: '/work/app', newSessions: [{ folderUri: '/work/app', workspace: { uri: '/work/agents.code-workspace', name: 'Agents', folders: ['/work/app', '/work/lib'] }, cancelRestore: true }] },
			laterView: { picked: 'scope', managed: ['Agents'], scope: '/work/scope', newSessions: [{ folderUri: '/work/scope', workspace: undefined, cancelRestore: true }] },
			noScope: { picked: 'all', managed: ['Agents'], scope: undefined, newSessions: [] },
			outsideMode: { picked: 'all', managed: ['Agents'], scope: undefined, newSessions: [] },
		});
	});

	suite('a window opened in Agents mode for a session', () => {

		const fixBug = () => buildTestSession({ id: 'fix', title: 'Fix bug', workspace: 'app', chats: [{ id: 'side', title: 'Side task' }] });
		const startOn = (session: ISession, chat?: IChat): IAgentsModeStartSession => ({ session: session.resource, chat: chat?.resource });
		const describePick = (bar: SessionsListFilters) => {
			const { workspace, session } = bar.inboxScope;
			return session ? `session:${URI.parse(session.resource).path}${session.chat ? ` chat:${URI.parse(session.chat).path}` : ''}` : workspace === undefined ? 'all' : workspace === 'none' ? 'none' : workspace.label;
		};

		test('picks the session, opens it once it is listed, and scopes the window to its folder: also with the workspaces filter off', async () => {
			const run = async ({ chat = false, quickChat = false, listedLate = false }: { chat?: boolean; quickChat?: boolean; listedLate?: boolean }) => {
				const testSession = quickChat ? buildTestSession({ id: 'quick', title: 'Quick question', isQuickChat: true, workspace: 'app' }) : fixBug();
				const startChat = chat ? testSession.chats.get('side')?.chat : undefined;
				const window = createScope({ kind: 'empty', enabled: false, restoredInMode: true, startSession: startOn(testSession.session, startChat), sessions: listedLate ? [] : [testSession.session] });
				const bar = window.filters();
				window.controller.setScopeBarFilters(bar);
				const beforeListed = { picked: describePick(bar), scope: window.workspace.getWorkbenchScope()?.path, opened: [...window.opened] };
				if (listedLate) {
					await timeout(0);
					window.listSessions(testSession.session);
				}
				await timeout(0);
				return {
					beforeListed: listedLate ? beforeListed : undefined,
					picked: describePick(bar),
					scope: window.workspace.getWorkbenchScope()?.path,
					opened: window.opened,
					label: window.controller.windowSession.get()?.label,
					barShown: window.controller.barShown.get(),
					fixed: window.controller.scopePickFixed.get(),
					newSessions: window.newSessions.length,
				};
			};
			assert.deepStrictEqual({
				session: await run({}),
				chat: await run({ chat: true }),
				quickChat: await run({ quickChat: true }),
				listedLate: await run({ listedLate: true }),
			}, {
				// The bar shows, editable, as the only way back to the session; the window never starts a new session
				session: { beforeListed: undefined, picked: 'session:/fix', scope: '/home/user/projects/app', opened: ['session:/fix'], label: 'Fix bug', barShown: true, fixed: false, newSessions: 0 },
				// A nested session is picked within its session and opened alone
				chat: { beforeListed: undefined, picked: 'session:/fix chat:/fix/chat/side', scope: '/home/user/projects/app', opened: ['chat:/fix/chat/side'], label: 'Side task', barShown: true, fixed: false, newSessions: 0 },
				// A quick chat has no folder: the window is scoped to none
				quickChat: { beforeListed: undefined, picked: 'session:/quick', scope: undefined, opened: ['session:/quick'], label: 'Quick question', barShown: true, fixed: false, newSessions: 0 },
				// Before the session is listed it is picked but not opened, and the window has no folder yet
				listedLate: { beforeListed: { picked: 'session:/fix', scope: undefined, opened: [] }, picked: 'session:/fix', scope: '/home/user/projects/app', opened: ['session:/fix'], label: 'Fix bug', barShown: true, fixed: false, newSessions: 0 },
			});
		});

		test('starts on the session once: a later pick is kept, and the session stays offered after All Workspaces and a reload', async () => {
			const testSession = fixBug();
			const window = createScope({ kind: 'empty', enabled: true, restoredInMode: true, startSession: startOn(testSession.session), sessions: [testSession.session] });
			await timeout(0);
			const firstView = window.filters();
			window.controller.setScopeBarFilters(firstView);
			firstView.setInboxWorkspace(undefined);
			window.reload();
			await timeout(0);
			const laterView = window.filters();
			window.createController().setScopeBarFilters(laterView);
			assert.deepStrictEqual({
				picked: describePick(laterView),
				offered: window.controller.windowSession.get()?.label,
				opened: window.opened,
			}, { picked: 'all', offered: 'Fix bug', opened: ['session:/fix'] });
		});

		test('going back into Agents mode keeps the user\'s pick', () => {
			const window = createScope({ kind: 'empty', enabled: true, restoredInMode: true, startSession: startOn(fixBug().session), openViewOnEnter: true });
			window.openView();
			window.openedFilters?.pickInboxWorkspace(SessionsListFilters.toLocalInboxWorkspace(URI.file('/work/other')));
			window.setAgentsMode(false);
			window.setAgentsMode(true);
			assert.strictEqual(describePick(window.openedFilters!), 'other');
		});

		test('removing the session from the bar picks All Workspaces where it is picked, keeps any other pick, and never starts on it again', async () => {
			const run = async (pickOther: boolean) => {
				const testSession = fixBug();
				const window = createScope({ kind: 'empty', enabled: false, restoredInMode: true, startSession: startOn(testSession.session), sessions: [testSession.session] });
				await timeout(0);
				const bar = window.filters();
				window.controller.setScopeBarFilters(bar);
				if (pickOther) {
					bar.pickInboxWorkspace(SessionsListFilters.toLocalInboxWorkspace(URI.file('/work/other')));
				}
				window.controller.removeWindowSession();
				window.reload();
				await timeout(0);
				return {
					windowSession: window.controller.windowSession.get(),
					picked: describePick(bar),
					laterView: describePick(window.filters()),
					barShown: window.controller.barShown.get(),
					opened: window.opened.length,
				};
			};
			assert.deepStrictEqual({ picked: await run(false), otherPicked: await run(true) }, {
				// The bar keeps showing, as the window was opened for a session
				picked: { windowSession: undefined, picked: 'all', laterView: 'all', barShown: true, opened: 1 },
				otherPicked: { windowSession: undefined, picked: 'other', laterView: 'other', barShown: true, opened: 1 },
			});
		});

		test('a deleted session is no longer offered and its pick becomes All Workspaces; an archived one stays', async () => {
			const run = async (change: 'delete' | 'deleteChat' | 'archive') => {
				const testSession = fixBug();
				const chat = change === 'deleteChat' ? testSession.chats.get('side')?.chat : undefined;
				const window = createScope({ kind: 'empty', enabled: false, restoredInMode: true, startSession: startOn(testSession.session, chat), sessions: [testSession.session] });
				await timeout(0);
				const bar = window.filters();
				window.controller.setScopeBarFilters(bar);
				if (change === 'archive') {
					testSession.isArchived.set(true, undefined);
				} else if (change === 'deleteChat') {
					window.deleteChat(testSession.session, chat!);
				} else {
					window.deleteSession(testSession.session);
				}
				return { offered: window.controller.windowSession.get()?.label, picked: describePick(bar) };
			};
			assert.deepStrictEqual({ delete: await run('delete'), deleteChat: await run('deleteChat'), archive: await run('archive') }, {
				delete: { offered: undefined, picked: 'all' },
				deleteChat: { offered: undefined, picked: 'all' },
				archive: { offered: 'Fix bug', picked: 'session:/fix' },
			});
		});

		test('a session never listed is not opened and no longer offered', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const window = createScope({ kind: 'empty', enabled: false, restoredInMode: true, startSession: startOn(fixBug().session) });
			const bar = window.filters();
			window.controller.setScopeBarFilters(bar);
			await timeout(20_000);
			assert.deepStrictEqual({ offered: window.controller.windowSession.get(), picked: describePick(bar), opened: window.opened }, { offered: undefined, picked: 'all', opened: [] });
		}));
	});

	test('the bar offers the window\'s own folders while the pick scopes the window, also before they have sessions', () => {
		const { controller, filters, setAgentsMode } = createScope({ kind: 'folder', enabled: false, windowFolders: [URI.file('/home/user/projects/repo'), URI.file('/home/user/projects/APP')] });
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
