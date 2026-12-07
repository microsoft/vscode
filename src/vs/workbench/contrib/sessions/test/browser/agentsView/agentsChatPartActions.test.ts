/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { constObservable } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder, WorkbenchMode } from '../../../../../../platform/workspace/common/workspace.js';
import { SESSIONS_LIST_MARK_READ_COMMAND_ID, SESSIONS_LIST_MARK_UNREAD_COMMAND_ID } from '../../../../../common/chatSessionCommands.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { ISession, ISessionWorkspace } from '../../../../../services/sessions/common/session.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../../services/sessions/common/sessionWorkspaces.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ISessionsProvider } from '../../../common/sessionsProvider.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { EditorWindowSessionsPresenterService, getEditorWindowComposerTarget, IEditorWindowPresenterOpenOptions, IEditorWindowSessionsPresenter, IEditorWindowSessionsPresenterService } from '../../../browser/editorWindow/editorWindowSessionsPresenter.js';
import { IChatViewHostService, IChatViewHostNewChatOptions, IChatViewNewChatTarget } from '../../../../chat/browser/chatViewHost.js';
import { IAgentsViewProvidersService } from '../../../browser/agentsView/agentsViewProviders.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { IAgentsChatPartService } from '../../../browser/agentsView/agentsChatPart.js';
import { AGENTS_CHAT_PART_CLOSE_ALL_CHATS_COMMAND_ID, AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID, AgentsChatPartVisibleContext, registerAgentsChatPartActions, registerAgentsViewNewSessionActions } from '../../../browser/agentsView/agentsChatPartActions.js';
import { registerSessionsListActions } from '../../../browser/views/sessionsListActions.js';
import { EditorWindowSessionsNavigationHost } from '../../../browser/agentsView/editorWindowSessionsNavigationHost.js';
import { ISessionsNavigationService } from '../../../browser/sessionsNavigationService.js';
import { ISessionHost } from '../../../../../services/sessions/browser/sessionHost.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { InAgentsChatPartContext } from '../../../browser/agentsView/agentsChatPartContext.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingsRegistry } from '../../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Menus } from '../../../browser/menus.js';
import { SessionIsCreatedContext, SessionSupportsRenameContext, SessionWorkspacesEnabledContext } from '../../../common/contextkeys.js';
import { INewSessionTarget } from '../../../browser/parts/chatView.js';
import { ISessionSection, NEW_SESSION_FOR_WORKSPACE_ACTION_ID, NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, SessionItemContextMenuId, SessionSectionHasNonCloudRepositoryContext, SessionSectionHasSessionsContext, SessionSectionToolbarMenuId, SessionSectionTypeContext, SessionsGrouping } from '../../../browser/views/sessionsListCommon.js';
import { IsSessionsWindowContext, WorkbenchModeContext } from '../../../../../common/contextkeys.js';
import { buildTestSession } from '../../common/testSessionBuilder.js';
import { Event } from '../../../../../../base/common/event.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { isEqual, isEqualOrParent } from '../../../../../../base/common/resources.js';
import { IAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import { EditorWindowComposerFoldersService, IEditorWindowComposerFolderOptions, IEditorWindowComposerFoldersService } from '../../../browser/editorWindow/editorWindowComposerFolders.js';
import { ChatViewId } from '../../../../chat/browser/chat.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { ISessionOpenTelemetryService } from '../../../browser/sessionOpenTelemetryService.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import { EditorWindowSessionsService } from '../../../browser/agentsView/editorWindowSessionsService.js';

import { AGENT_HOST_ENABLED_CONTEXT_KEY } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { ACTION_ID_NEW_CHAT } from '../../../../chat/browser/actions/chatActions.js';
import { NEW_QUICK_CHAT_COMMAND_ID } from '../../../browser/chat/newQuickChatAction.js';
import { NEW_SESSION_ACTION_ID } from '../../../common/chatConstants.js';
import { NEW_SESSION_PICK_FOLDER_COMMAND_ID } from '../../../browser/chat/newSessionFolderQuickPickAction.js';
import { SessionsViewGroupingContext } from '../../../browser/views/sessionsView.js';
import { NEW_SESSION_GROUP_COMMAND_ID, NEW_SESSION_WORKSPACE_COMMAND_ID, SessionWorkspaceEditorAvailableContext } from '../../../browser/workspaceEditor/sessionWorkspaceEditorCommands.js';
import '../../../browser/workspaceEditor/sessionWorkspaceEditor.contribution.js';

suite('Agents chat part actions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A session working in `workingDirectory`, such as a worktree of the repository `root`. */
	function createSession(id: string, root: string, workingDirectory: string, createdAt: number): ISession {
		const workspace: ISessionWorkspace = {
			uri: URI.file(root), label: id, icon: undefined!, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
			folders: [{ root: URI.file(root), workingDirectory: URI.file(workingDirectory), name: id, description: undefined, gitRepository: undefined }],
		};
		return { ...buildTestSession({ id, title: id }).session, providerId: 'local-agent-host', sessionType: 'copilotcli', createdAt: new Date(createdAt), workspace: constObservable(workspace) };
	}

	/**
	 * Runs `commandId` while the chat part presents the window's sessions, else while the Chat view does. `window` puts the
	 * window in the Agents mode, about all sessions or following the session of `scope`, with its folder, the environment of each provider, the environment
	 * to start in, the folder each provider creates the sessions of a folder in instead, such as a cloud sandbox's, and
	 * the providers that can start no session, for the sections of the sessions list.
	 */
	function run(commandId: string, arg: unknown, folderOptions?: IEditorWindowComposerFolderOptions, chatPart = true, window?: { readonly scope?: string; readonly folder?: string; readonly environments?: Readonly<Record<string, string>>; readonly environment?: string; readonly alternates?: Readonly<Record<string, string>>; readonly unavailable?: readonly string[] }, pendingOpen?: { readonly session: ISession; readonly resolved: DeferredPromise<URI> }) {
		const opened: { readonly target: INewSessionTarget | undefined; readonly newComposer: boolean | undefined; readonly openedChat?: string }[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		// A window about a workspace, outside the Agents mode, whose folders the composers' folder options govern; else one in the Agents mode, about all sessions
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({ onDidChangeWorkspaceFolders: Event.None, getWorkspace: () => upcastPartial<IWorkspace>({ folders: window?.folder ? [upcastPartial<IWorkspaceFolder>({ uri: URI.file(window.folder) })] : [] }), onDidChangeWorkbenchScope: Event.None, getWorkbenchScope: () => window ? (window.scope ? URI.file(window.scope) : undefined) : URI.file('/work/repo'), onDidChangeWorkbenchMode: Event.None, getWorkbenchMode: () => window ? WorkbenchMode.Agents : WorkbenchMode.Editor }));
		instantiationService.stub(IAgentsModeService, upcastPartial<IAgentsModeService>({ onDidChange: Event.None, windowFolders: window?.scope ? [URI.file(window.scope)] : [] }));
		const composerFolders = instantiationService.createInstance(EditorWindowComposerFoldersService);
		if (folderOptions) {
			store.add(composerFolders.setComposerFolderOptions(() => folderOptions));
		}
		instantiationService.stub(IEditorWindowComposerFoldersService, composerFolders);
		instantiationService.stub(IChatViewHostService, upcastPartial<IChatViewHostService>({
			newChat: async (target?: IChatViewNewChatTarget, options?: IChatViewHostNewChatOptions) => {
				opened.push({ target: target && { folderUri: target.folder, providerId: target.providerId, sessionTypeId: target.sessionType, ...(target.noWorkspace ? { noWorkspace: true } : {}) }, newComposer: options?.ownChat });
				return true;
			},
		}));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
			getNewSessionTarget: providerId => {
				const alternate = window?.alternates?.[providerId];
				return alternate ? { providerId, sessionTypeId: `${providerId}-alternate`, folderUri: URI.file(alternate) } : undefined;
			},
			isNewSessionTargetAvailable: (_folderUri, target) => !target?.providerId || !window?.unavailable?.includes(target.providerId),
			// A session open that resolves only once the test releases it, such as one whose provider is slow
			resolveSessionResource: async () => pendingOpen!.resolved.p,
			getSession: () => pendingOpen?.session,
		}));
		instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({
			getProvider: <T extends ISessionsProvider>(providerId: string) => {
				const environment = window?.environments?.[providerId];
				return (environment ? upcastPartial<ISessionsProvider>({ id: providerId, environment: { id: environment, label: environment } }) : undefined) as T | undefined;
			},
		}));
		instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({
			enabled: constObservable(true),
			getWorkspace: uri => userWorkspaces.find(workspace => isEqual(workspace.uri, uri)),
		}));
		instantiationService.stub(IAgentsViewProvidersService, upcastPartial<IAgentsViewProvidersService>({ registerReleaseParticipant: () => Disposable.None, acquire: () => Disposable.None }));
		const presenterService = store.add(instantiationService.createInstance(EditorWindowSessionsPresenterService));
		if (chatPart) {
			store.add(presenterService.registerPresenter(upcastPartial<IEditorWindowSessionsPresenter>({
				openComposer: async (target: INewSessionTarget | undefined, options?: IEditorWindowPresenterOpenOptions) => { opened.push({ target, newComposer: options?.newComposer }); },
				openChat: async (session: ISession) => { opened.push({ target: undefined, newComposer: undefined, openedChat: session.sessionId }); },
				isShowing: () => false,
			})));
		}
		instantiationService.stub(IEditorWindowSessionsPresenterService, presenterService);
		instantiationService.stub(IEditorService, upcastPartial<IEditorService>({}));
		instantiationService.stub(ISessionHost, upcastPartial<ISessionHost>({}));
		instantiationService.stub(IWorkspaceTrustManagementService, upcastPartial<IWorkspaceTrustManagementService>({}));
		instantiationService.stub(IWorkspaceTrustRequestService, upcastPartial<IWorkspaceTrustRequestService>({}));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(ISessionOpenTelemetryService, upcastPartial<ISessionOpenTelemetryService>({ withOpenRequest: async (_source, _token, open) => open(upcastPartial({})), sessionResolved: () => { }, sessionActivated: () => { }, sessionLoaded: () => { } }));
		instantiationService.stub(ISessionsService, store.add(instantiationService.createInstance(EditorWindowSessionsService)));
		instantiationService.stub(ISessionsNavigationService, store.add(instantiationService.createInstance(EditorWindowSessionsNavigationHost)));
		return instantiationService.invokeFunction(async accessor => {
			// An open of the sessions list still resolving as the command runs
			const open = pendingOpen && accessor.get(ISessionsService).openSession(pendingOpen.session.resource);
			await CommandsRegistry.getCommand(commandId)!.handler(accessor, arg, ...(window?.environment ? [window.environment] : []));
			if (pendingOpen) {
				pendingOpen.resolved.complete(pendingOpen.session.resource);
				await open;
			}
			return opened.map(({ target, newComposer, openedChat }) => openedChat ? { openedChat, folder: undefined } : ({ folder: target?.folderUri?.path, providerId: target?.providerId, sessionTypeId: target?.sessionTypeId, noWorkspace: !!target && !target.folderUri, newComposer, ...(target?.noWorkspace ? { asksNoWorkspace: true } : {}) }));
		});
	}

	/** The user's workspaces, as the workspaces service knows them. */
	const userWorkspaces: readonly IRecentSessionWorkspace[] = [{ uri: URI.file('/work/Hello.code-workspace'), name: 'Hello', folders: [URI.file('/work/hello'), URI.file('/work/world')], owned: true }];

	const menuWhen = (menu: Parameters<typeof MenuRegistry.getMenuItems>[0], commandId: string) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(item => item.command.id === commandId)?.when?.serialize();

	test('an editor window\'s New menu, Chats header and Chat view title offer the Agents window\'s ways to start a session, with its keybindings except Cmd+O', async () => {
		store.add(registerSessionsListActions());
		store.add(registerAgentsViewNewSessionActions());
		const window = (sessionsWindow: boolean): Record<string, unknown> => ({
			[IsSessionsWindowContext.key]: sessionsWindow, [ChatContextKeys.enabled.key]: true, [AGENT_HOST_ENABLED_CONTEXT_KEY.key]: true,
			[SessionWorkspaceEditorAvailableContext.key]: true, [SessionWorkspacesEnabledContext.key]: true, [SessionsViewGroupingContext.key]: SessionsGrouping.Workspace,
			view: ChatViewId, [ChatContextKeys.chatViewSessionsList.key]: true, [ChatContextKeys.agentSessionsViewerVisible.key]: true, [SessionSectionTypeContext.key]: 'quickchats',
			[WorkbenchModeContext.key]: sessionsWindow ? undefined : 'agents',
		});
		const editorWindow = window(false);
		const matches = (when: ContextKeyExpression | undefined, context: Record<string, unknown>) => !when || when.evaluate({ getValue: <T>(key: string) => context[key] as T });
		// Without the Agents window's own New Session, which its sessions code registers, as suites of the same run may do
		const shown = (menu: MenuId) => MenuRegistry.getMenuItems(menu).filter(item => matches(item.when, editorWindow) && !(isIMenuItem(item) && item.command.id === NEW_SESSION_ACTION_ID))
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
			.map(item => isIMenuItem(item) ? `${item.group} ${item.command.id}` : `${item.group} submenu ${item.submenu.id}`);
		const keybindingIds = [NEW_QUICK_CHAT_COMMAND_ID, NEW_SESSION_PICK_FOLDER_COMMAND_ID];
		const keybindings = (context: Record<string, unknown>) => KeybindingsRegistry.getDefaultKeybindings().filter(item => keybindingIds.includes(item.command ?? '') && matches(item.when ?? undefined, context)).map(item => item.command);

		assert.deepStrictEqual({
			newMenu: shown(Menus.SidebarSessionsNew),
			chatsHeader: shown(SessionSectionToolbarMenuId).filter(item => item.endsWith(NEW_QUICK_CHAT_COMMAND_ID)),
			// Outside Agents mode, where an editor window's composers have no chat without a workspace, it offers none
			editorModeQuickChat: MenuRegistry.getMenuItems(Menus.SidebarSessionsNew).filter(item => isIMenuItem(item) && item.command.id === NEW_QUICK_CHAT_COMMAND_ID && matches(item.when, { ...editorWindow, [WorkbenchModeContext.key]: 'editor' })).length
				+ keybindings({ ...editorWindow, [WorkbenchModeContext.key]: 'editor' }).length,
			chatViewTitle: shown(MenuId.ViewTitle).filter(item => item.includes(Menus.SidebarSessionsNew.id)),
			// New Quick Chat's, as the Agents window's; none for New Session in Folder..., where Cmd+O opens files
			editorWindowKeybindings: keybindings(editorWindow),
			quickChat: await run(NEW_QUICK_CHAT_COMMAND_ID, undefined),
			// The Chat view's own composer, where no chat part presents the window's sessions
			quickChatInChatView: await run(NEW_QUICK_CHAT_COMMAND_ID, undefined, undefined, false),
			// A session the user picked before, whose open resolves only after: it does not replace the composer
			quickChatAfterPendingOpen: await run(NEW_QUICK_CHAT_COMMAND_ID, undefined, undefined, true, undefined, { session: createSession('picked', '/work/repo', '/work/repo', 1), resolved: new DeferredPromise<URI>() }),
		}, {
			newMenu: [
				`1_new ${ACTION_ID_NEW_CHAT}`,
				`1_new ${NEW_QUICK_CHAT_COMMAND_ID}`,
				`1_new ${NEW_SESSION_PICK_FOLDER_COMMAND_ID}`,
				`2_workspace ${NEW_SESSION_WORKSPACE_COMMAND_ID}`,
				`3_group ${NEW_SESSION_GROUP_COMMAND_ID}`,
			],
			chatsHeader: [`navigation ${NEW_QUICK_CHAT_COMMAND_ID}`],
			editorModeQuickChat: 0,
			chatViewTitle: [`navigation submenu ${Menus.SidebarSessionsNew.id}`],
			editorWindowKeybindings: [NEW_QUICK_CHAT_COMMAND_ID],
			// A new composer aimed at Chat, also in place of a composer that shows, as the Agents window's Chats + does
			quickChat: [{ folder: undefined, providerId: undefined, sessionTypeId: undefined, noWorkspace: true, newComposer: true, asksNoWorkspace: true }],
			quickChatInChatView: [{ folder: undefined, providerId: undefined, sessionTypeId: undefined, noWorkspace: true, newComposer: true, asksNoWorkspace: true }],
			quickChatAfterPendingOpen: [{ folder: undefined, providerId: undefined, sessionTypeId: undefined, noWorkspace: true, newComposer: true, asksNoWorkspace: true }],
		});
	});

	test('starts a new session in the folder of a session, also in the Chat view while no chat part presents the window\'s sessions', async () => {
		store.add(registerAgentsViewNewSessionActions());
		const session = { ...createSession('session', '/work/repo', '/work/repo.worktrees/feature', 1), sessionType: 'claude' };

		assert.deepStrictEqual({
			chatPart: await run('workbench.action.agentsView.newSessionInSameFolder', session),
			chatView: await run('workbench.action.agentsView.newSessionInSameFolder', session, undefined, false),
			menu: menuWhen(SessionItemContextMenuId, 'workbench.action.agentsView.newSessionInSameFolder'),
		}, {
			chatPart: [{ folder: '/work/repo.worktrees/feature', providerId: 'local-agent-host', sessionTypeId: 'claude', noWorkspace: false, newComposer: true }],
			chatView: [{ folder: '/work/repo.worktrees/feature', providerId: 'local-agent-host', sessionTypeId: 'claude', noWorkspace: false, newComposer: true }],
			menu: 'chatIsEnabled',
		});
	});

	test('starts a new session in the allowed folder that the session\'s folder is, or that it is inside, also by another form of either, else in the window\'s folder', async () => {
		store.add(registerAgentsViewNewSessionActions());
		// The window offers a worktree by a link, whose real path its sessions report, and its repository's folder
		const link = URI.file('/links/feature');
		const worktree = URI.file('/work/repo.worktrees/feature');
		const folderOptions: IEditorWindowComposerFolderOptions = {
			allowedFolders: constObservable([link, URI.file('/work/repo')]),
			isSameFolder: (folder, uri) => isEqual(folder, uri) || (isEqual(folder, link) && isEqual(uri, worktree)),
			isInFolder: (folder, uri) => isEqualOrParent(uri, folder) || (isEqual(folder, link) && isEqualOrParent(uri, worktree)),
		};
		const aliased = createSession('aliased', '/work/repo', worktree.path, 1);
		const inside = createSession('inside', '/work/repo', '/work/repo/packages/a', 1);
		const insideAliased = createSession('insideAliased', '/work/repo', `${worktree.path}/packages/a`, 1);
		const outside = createSession('outside', '/elsewhere', '/elsewhere', 1);
		const folderOf = async (commandId: string, arg: unknown) => (await run(commandId, arg, folderOptions)).map(({ folder }) => folder ?? 'the window\'s');

		assert.deepStrictEqual({
			aliased: await folderOf('workbench.action.agentsView.newSessionInSameFolder', aliased),
			inside: await folderOf('workbench.action.agentsView.newSessionInSameFolder', inside),
			insideAliased: await folderOf('workbench.action.agentsView.newSessionInSameFolder', insideAliased),
			outside: await folderOf('workbench.action.agentsView.newSessionInSameFolder', outside),
		}, {
			aliased: ['/links/feature'],
			inside: ['/work/repo'],
			insideAliased: ['/links/feature'],
			outside: ['the window\'s'],
		});
	});

	test('a section of the sessions list has the Agents window\'s New Session in the Agents mode, which starts in the first folder of its workspace with its agent', async () => {
		store.add(registerSessionsListActions());
		const shows = (menu: MenuId, type: string, mode: string, aiEnabled: boolean, nonCloudRepository: boolean, hasSessions: boolean, workspacesEnabled: boolean) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).some(item => item.command.id === NEW_SESSION_FOR_WORKSPACE_ACTION_ID && !!item.when?.evaluate({
			getValue: <T>(key: string) => ({ [ChatContextKeys.enabled.key]: aiEnabled, [SessionSectionHasNonCloudRepositoryContext.key]: nonCloudRepository, [SessionSectionHasSessionsContext.key]: hasSessions, [SessionWorkspacesEnabledContext.key]: workspacesEnabled, [SessionSectionTypeContext.key]: type, [WorkbenchModeContext.key]: mode })[key] as T,
		}));
		const sectionTypes = ['workspace', 'repository', 'environment', 'inbox', 'working', 'archived'];
		// The section types each menu shows it for, the section's toolbar and its context menu apart
		const shownIn = (mode: string, aiEnabled = true, nonCloudRepository = true, hasSessions = true, workspacesEnabled = false) => ({
			toolbar: sectionTypes.filter(type => shows(SessionSectionToolbarMenuId, type, mode, aiEnabled, nonCloudRepository, hasSessions, workspacesEnabled)),
			contextMenu: sectionTypes.filter(type => shows(Menus.SessionSectionContext, type, mode, aiEnabled, nonCloudRepository, hasSessions, workspacesEnabled)),
		});
		const folder = createSession('folder', '/work/app', '/work/app.worktrees/feature', 1);
		// A session of a .code-workspace with two folders
		const multiRoot = createSession('multiRoot', '/work/hello', '/work/hello', 1);
		const codeWorkspace: ISession = { ...multiRoot, workspace: constObservable<ISessionWorkspace>({ ...multiRoot.workspace.get()!, uri: URI.file('/work/Hello.code-workspace'), folders: [URI.file('/work/hello'), URI.file('/work/world')].map(root => ({ root, workingDirectory: root, name: root.path, description: undefined, gitRepository: undefined })), workspaceConfig: { uri: userWorkspaces[0].uri, name: 'Hello', folders: userWorkspaces[0].folders } }) };
		const section = (session: ISession) => upcastPartial<ISessionSection>({ id: session.sessionId, label: session.sessionId, sessions: [session] });

		assert.deepStrictEqual({
			agentsMode: shownIn('agents'),
			agentsModeCloudRepository: shownIn('agents', true, false),
			// With AI features disabled, an editor window has no chat to start a session in
			agentsModeAIDisabled: shownIn('agents', false),
			// A workspace the user listed starts a session in itself without any, while workspaces are enabled
			agentsModeWithoutSessions: shownIn('agents', true, false, false, true),
			agentsModeWithoutSessionsWorkspacesDisabled: shownIn('agents', true, false, false, false),
			editorMode: shownIn('editor'),
			folder: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section(folder)),
			codeWorkspace: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section(codeWorkspace)),
			// A workspace without sessions starts in its default folder, as a composer of an editor window starts in one folder
			emptyWorkspace: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, upcastPartial<ISessionSection>({ id: 'workspace:Hello', label: 'Hello', sessions: [], listedWorkspaces: [userWorkspaces[0].uri] })),
		}, {
			agentsMode: { toolbar: ['workspace', 'repository', 'environment'], contextMenu: ['workspace', 'repository', 'environment'] },
			agentsModeCloudRepository: { toolbar: ['workspace', 'repository', 'environment'], contextMenu: ['workspace', 'repository', 'environment'] },
			agentsModeAIDisabled: { toolbar: [], contextMenu: [] },
			agentsModeWithoutSessions: { toolbar: ['workspace'], contextMenu: ['workspace'] },
			agentsModeWithoutSessionsWorkspacesDisabled: { toolbar: [], contextMenu: [] },
			editorMode: { toolbar: [], contextMenu: [] },
			folder: [{ folder: '/work/app', providerId: 'local-agent-host', sessionTypeId: 'copilotcli', noWorkspace: false, newComposer: true }],
			codeWorkspace: [{ folder: '/work/hello', providerId: 'local-agent-host', sessionTypeId: 'copilotcli', noWorkspace: false, newComposer: true }],
			emptyWorkspace: [{ folder: '/work/hello', providerId: undefined, sessionTypeId: undefined, noWorkspace: false, newComposer: true }],
		});
	});

	test('New Session of a folder section of the sessions list in the Agents mode starts in that folder, where its provider creates its sessions, with its agent', async () => {
		store.add(registerSessionsListActions());
		// The window follows a session in /work/a, and the section is of /work/b, outside the window
		const window = { scope: '/work/a', folder: '/work/a', environments: { 'local-agent-host': 'local', 'cloud-agent-host': 'cloud', 'gone-agent-host': 'gone' }, alternates: { 'cloud-agent-host': '/sandbox/b' }, unavailable: ['gone-agent-host'] };
		const section = (session: ISession) => upcastPartial<ISessionSection>({ id: session.sessionId, label: session.sessionId, sessions: [session] });
		const local = createSession('local', '/work/b', '/work/b', 1);
		const cloud: ISession = { ...createSession('cloud', '/work/b', '/work/b', 1), providerId: 'cloud-agent-host' };
		const gone: ISession = { ...createSession('gone', '/work/b', '/work/b', 1), providerId: 'gone-agent-host' };

		assert.deepStrictEqual({
			otherFolder: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section(local), undefined, true, window),
			otherFolderInChatView: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section(local), undefined, false, window),
			providerAlternate: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section(cloud), undefined, true, window),
			unavailableAgent: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section(gone), undefined, true, window),
		}, {
			otherFolder: [{ folder: '/work/b', providerId: 'local-agent-host', sessionTypeId: 'copilotcli', noWorkspace: false, newComposer: true }],
			otherFolderInChatView: [{ folder: '/work/b', providerId: 'local-agent-host', sessionTypeId: 'copilotcli', noWorkspace: false, newComposer: true }],
			providerAlternate: [{ folder: '/sandbox/b', providerId: 'cloud-agent-host', sessionTypeId: 'cloud-agent-host-alternate', noWorkspace: false, newComposer: true }],
			unavailableAgent: [{ folder: '/work/b', providerId: undefined, sessionTypeId: undefined, noWorkspace: false, newComposer: true }],
		});
	});

	test('New Session of an environment section of the sessions list whose sessions have no workspace starts with their agent, in the window\'s folder or, in a window without one, without a workspace', async () => {
		store.add(registerSessionsListActions());
		const environments = { 'cloud-agent-host': 'cloud' };
		// A session of an extension's host of jobs, which has no workspace to start in
		const job: ISession = { ...createSession('job', '/work/job', '/work/job', 3), providerId: 'cloud-agent-host', sessionType: 'jobs', workspace: constObservable(undefined) };
		const section = upcastPartial<ISessionSection>({ id: 'environment', label: 'environment', sessions: [job], environment: { id: 'cloud', label: 'cloud' } });

		assert.deepStrictEqual({
			windowWithFolder: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section, undefined, true, { folder: '/work/window', environments }),
			emptyWindow: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section, undefined, true, { environments }),
		}, {
			windowWithFolder: [{ folder: '/work/window', providerId: 'cloud-agent-host', sessionTypeId: 'jobs', noWorkspace: false, newComposer: true }],
			emptyWindow: [{ folder: undefined, providerId: 'cloud-agent-host', sessionTypeId: 'jobs', noWorkspace: true, newComposer: true }],
		});
	});

	test('New Session of a repository section of the sessions list starts like its most recently created session, and its environment menu like the session of the environment chosen, where its provider creates its sessions', async () => {
		store.add(registerSessionsListActions());
		const local = createSession('local', '/work/app', '/work/app', 1);
		const cloud: ISession = { ...createSession('cloud', '/work/cloud', '/work/cloud', 2), providerId: 'cloud-agent-host', sessionType: 'cloud' };
		const section = upcastPartial<ISessionSection>({ id: 'repository', label: 'repository', sessions: [local, cloud], repository: { owner: 'microsoft', name: 'vscode' } });
		const window = (environment?: string) => ({ folder: '/work/window', environments: { 'local-agent-host': 'local', 'cloud-agent-host': 'cloud' }, environment, alternates: { 'cloud-agent-host': '/sandbox/cloud' } });

		assert.deepStrictEqual({
			repository: await run(NEW_SESSION_FOR_WORKSPACE_ACTION_ID, section, undefined, true, window()),
			repositoryInLocal: await run(NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, section, undefined, true, window('local')),
			repositoryInCloud: await run(NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, section, undefined, true, window('cloud')),
		}, {
			repository: [{ folder: '/sandbox/cloud', providerId: 'cloud-agent-host', sessionTypeId: 'cloud-agent-host-alternate', noWorkspace: false, newComposer: true }],
			repositoryInLocal: [{ folder: '/work/app', providerId: 'local-agent-host', sessionTypeId: 'copilotcli', noWorkspace: false, newComposer: true }],
			repositoryInCloud: [{ folder: '/sandbox/cloud', providerId: 'cloud-agent-host', sessionTypeId: 'cloud-agent-host-alternate', noWorkspace: false, newComposer: true }],
		});
	});

	test('an editor window offers no New Quick Chat: it has no chat without a workspace', () => {
		store.add(registerAgentsChatPartActions());

		assert.strictEqual(CommandsRegistry.getCommand('workbench.action.agentsView.newQuickChat'), undefined);
	});

	test('New Session shows in the header of the sessions list, but not in the Chat view\'s, whose title has New Chat already', () => {
		store.add(registerAgentsChatPartActions());
		const when = MenuRegistry.getMenuItems(Menus.SidebarSessionsHeader).filter(isIMenuItem).find(item => item.command.id === 'workbench.action.agentsView.newSession')?.when;
		const shows = (view: string) => !!when?.evaluate({ getValue: <T>(key: string) => (key === 'view' ? view : key === ChatContextKeys.enabled.key ? true : undefined) as T });

		assert.deepStrictEqual({ agentsView: shows('workbench.view.agents.sessions'), chatView: shows(ChatViewId) }, { agentsView: true, chatView: false });
	});

	test('a new session of the chat part aims at the window\'s folder of the active editor, else at its first', () => {
		const folders = [URI.file('/work/vscode'), URI.file('/work/tools')].map(uri => upcastPartial<IWorkspaceFolder>({ uri }));
		const workspaceContextService = upcastPartial<IWorkspaceContextService>({
			getWorkspace: () => upcastPartial<IWorkspace>({ folders }),
			getWorkspaceFolder: (resource: URI) => folders.find(folder => resource.path.startsWith(`${folder.uri.path}/`)) ?? null,
		});
		const target = (activeResource: URI | undefined) => getEditorWindowComposerTarget(workspaceContextService, upcastPartial<IEditorService>({
			activeEditor: activeResource && upcastPartial<EditorInput>({ resource: activeResource }),
		}))?.folderUri?.path;

		assert.deepStrictEqual({
			inSecond: target(URI.file('/work/tools/package.json')),
			outside: target(URI.file('/elsewhere/file.ts')),
			none: target(undefined),
		}, { inSecond: '/work/tools', outside: '/work/vscode', none: '/work/vscode' });
	});

	test('the More Actions of a header of the chat part start with Close, which closes that chat only, while it shows its chats as tabs; showing one at a time, Close is the last of its toolbar instead, right before More Actions; then Rename... and View Mode, as the Agents window\'s, and last, in a group of its own, Close All, which closes all its chats, either way; none show in the Agents window', async () => {
		const before = new Set(MenuRegistry.getMenuItems(Menus.SessionBarToolbar));
		store.add(registerAgentsChatPartActions());
		const session = buildTestSession({ id: 's', title: 's', chats: [{ id: 'peer', title: 'Peer' }] });
		const closed: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IAgentsChatPartService, upcastPartial<IAgentsChatPartService>({
			closeChat: async (resource: URI) => { closed.push(resource.toString()); },
			closeAllChats: async () => { closed.push('all'); },
		}));
		const main = session.mainChat.chat.resource;
		const peer = session.chats.get('peer')!.chat;
		const run = (id: string, ...args: unknown[]) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor, ...args));
		await run(AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID, session.session, undefined);
		await run(AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID, session.session, peer);
		await run(AGENTS_CHAT_PART_CLOSE_ALL_CHATS_COMMAND_ID, session.session, undefined);
		// Its commands, and the View Mode submenu: other features add submenus of their own, such as how the chat part shows its chats
		const added = MenuRegistry.getMenuItems(Menus.SessionBarToolbar).filter(item => !before.has(item) && (isIMenuItem(item) || item.submenu === MenuId.ChatViewMode));
		const keys: Record<string, unknown> = { [ChatContextKeys.enabled.key]: true, [SessionIsCreatedContext.key]: true, [SessionSupportsRenameContext.key]: true, [AgentsChatPartVisibleContext.key]: true };
		// As sessions.showChatTabs says: its chats as tabs ('multiple'), or one at a time ('single')
		const shown = (inChatPart: boolean, chatTabs = 'multiple') => added
			.filter(item => item.when?.evaluate({ getValue: <T>(key: string) => (key === InAgentsChatPartContext.key ? inChatPart : key === 'config.sessions.showChatTabs' ? chatTabs : keys[key]) as T }) ?? true)
			.map(item => isIMenuItem(item) ? `${item.group} ${item.order} ${typeof item.command.title === 'string' ? item.command.title : item.command.title.value}` : `${item.group} ${item.order} ${item.submenu.id}`);
		const keybinding = KeybindingsRegistry.getDefaultKeybindings().find(item => item.command === AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID);

		assert.deepStrictEqual({ closed, chatPart: shown(true), single: shown(true, 'single'), agentsWindow: shown(false), keybindingWhen: keybinding?.when?.serialize() }, {
			closed: [main.toString(), peer.resource.toString(), 'all'],
			chatPart: [
				'secondary/0_pane 10 Close',
				'secondary/9_close 0 Close All',
				'secondary/4_manage 5 Rename...',
				`secondary/4_manage 10 ${MenuId.ChatViewMode.id}`,
			],
			single: [
				'navigation 1000 Close',
				'secondary/9_close 0 Close All',
				'secondary/4_manage 5 Rename...',
				`secondary/4_manage 10 ${MenuId.ChatViewMode.id}`,
			],
			agentsWindow: [],
			keybindingWhen: ContextKeyExpr.and(ChatContextKeys.enabled, InAgentsChatPartContext)?.serialize(),
		});
	});

	test('the chat part registers the sessions list\'s Mark as Read and Mark as Unread that its chat tabs run, also while no sessions list shows, until its actions are disposed', async () => {
		const built = buildTestSession({ id: 's1', title: 'Session' });
		const session = built.session;
		const main = built.mainChat.chat;
		const side = { ...main, resource: session.resource.with({ fragment: 'side' }) };
		const marked: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
			markRead: async target => { marked.push(`read ${target.sessionId}`); },
			markUnread: async target => { marked.push(`unread ${target.sessionId}`); },
			markChatRead: async (_target, chat) => { marked.push(`read chat ${chat.resource.fragment}`); },
			markChatUnread: async (_target, chat) => { marked.push(`unread chat ${chat.resource.fragment}`); },
		}));
		const before = [SESSIONS_LIST_MARK_READ_COMMAND_ID, SESSIONS_LIST_MARK_UNREAD_COMMAND_ID].map(id => CommandsRegistry.getCommand(id));
		const registration = registerAgentsChatPartActions();
		// What a chat tab runs, of a side chat and of a session's main chat
		for (const [id, context] of [[SESSIONS_LIST_MARK_READ_COMMAND_ID, { session, chat: side }], [SESSIONS_LIST_MARK_UNREAD_COMMAND_ID, { session, chat: main }]] as const) {
			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor, context));
		}
		registration.dispose();

		assert.deepStrictEqual({ marked, restoredAfterDispose: [SESSIONS_LIST_MARK_READ_COMMAND_ID, SESSIONS_LIST_MARK_UNREAD_COMMAND_ID].map((id, index) => CommandsRegistry.getCommand(id) === before[index]) }, {
			marked: ['read chat side', 'unread s1'],
			restoredAfterDispose: [true, true],
		});
	});
});
