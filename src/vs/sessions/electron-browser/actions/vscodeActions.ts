/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../base/common/codicons.js';
import { getWindowId } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { URI } from '../../../base/common/uri.js';
import { Schemas } from '../../../base/common/network.js';
import { ServicesAccessor } from '../../../editor/browser/editorExtensions.js';
import { EditorContextKeys } from '../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../nls.js';
import { Action2 } from '../../../platform/actions/common/actions.js';
import { IRemoteAgentHostService } from '../../../platform/agentHost/common/remoteAgentHostService.js';
import { IAgentHostConnectionsService } from '../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IRemoteAgentHostLocationPreferenceService } from '../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { ISSHRemoteAgentHostService } from '../../../platform/agentHost/common/sshRemoteAgentHost.js';
import { ITunnelAgentHostService } from '../../../platform/agentHost/common/tunnelAgentHost.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { KeyCode, KeyMod } from '../../../base/common/keyCodes.js';
import { ContextKeyExpr } from '../../../platform/contextkey/common/contextkey.js';
import { IsLinuxContext } from '../../../platform/contextkey/common/contextkeys.js';
import { KeybindingWeight } from '../../../platform/keybinding/common/keybindingsRegistry.js';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { EditorAreaFocusContext, IsAuxiliaryWindowContext, LayoutModeContext } from '../../../workbench/common/contextkeys.js';
import { IsPhoneLayoutContext, SessionsWelcomeVisibleContext } from '../../../workbench/contrib/sessions/common/contextkeys.js';
import { logSessionsInteraction } from '../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { AgentsWindowMenus } from '../../browser/agentsWindowMenus.js';
import { resolveSessionCommandTarget } from '../../../workbench/contrib/sessions/browser/sessionCommandTarget.js';
import { ISessionsProvidersService } from '../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IWorkbenchContribution } from '../../../workbench/common/contributions.js';
import { OpenInVSCodeTitleBarWidget } from '../../browser/widget/openInVSCodeWidget.js';
import { IActionViewItemService } from '../../../platform/actions/browser/actionViewItemService.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { getEditorWindowSessionResource, getGitHubEnvironmentAuthority, IGitHubEnvironmentTunnelAuthorityServices, notifyEditorWindowSessionUnsupported, resolveGitHubEnvironmentTunnelAuthority, resolveRemoteAuthority, resolveRemoteFolderUri } from '../../../workbench/contrib/sessions/browser/openInVSCodeUtils.js';
import { AGENT_HOST_SCHEME, fromAgentHostUri } from '../../../platform/agentHost/common/agentHostUri.js';
import { IGitHubEnvironmentDevTunnelService } from '../../../platform/agentHost/common/missionControlEnvironment.js';
import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { IProgressService } from '../../../platform/progress/common/progress.js';
import { INativeHostService } from '../../../platform/native/common/native.js';
import { IFolderToOpen, IOpenedMainWindow } from '../../../platform/window/common/window.js';
import { ILabelService, Verbosity } from '../../../platform/label/common/label.js';
import { OPEN_VSCODE_WINDOW_COMMAND_ID, RETURN_TO_VSCODE_EDITOR_COMMAND_ID, SHOULD_SHOW_RETURN_TO_VSCODE_EDITOR_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IChat, ISession, ISessionWorkspaceConfig, isSessionCreated } from '../../../workbench/services/sessions/common/session.js';
import { IResolvedSessionWorkspaceFile, ISessionWorkspacesService } from '../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { extUriBiasedIgnorePathCase, isEqualAuthority } from '../../../base/common/resources.js';
import { isWorkspaceIdentifier } from '../../../platform/workspace/common/workspace.js';

export class OpenSessionInVSCodeAction extends Action2 {
	static readonly ID = 'agents.openSessionInVSCode';

	constructor() {
		super({
			id: OpenSessionInVSCodeAction.ID,
			title: localize2('openInVSCode', 'Open in Editor'),
			icon: Codicon.vscodeInsiders,
			precondition: ContextKeyExpr.and(ContextKeyExpr.or(IsAuxiliaryWindowContext.toNegated(), LayoutModeContext)!, SessionsWelcomeVisibleContext.toNegated()),
			menu: [{
				id: AgentsWindowMenus.TitleBarCenterRight,
				group: 'navigation',
				order: 7,
				when: ContextKeyExpr.and(ContextKeyExpr.or(IsAuxiliaryWindowContext.toNegated(), LayoutModeContext)!, SessionsWelcomeVisibleContext.toNegated(), IsPhoneLayoutContext.negate()),
			}]
		});
	}

	override async run(accessor: ServicesAccessor, context?: { readonly session: ISession; readonly chat: IChat }): Promise<void> {
		const telemetryService = accessor.get(ITelemetryService);
		logSessionsInteraction(telemetryService, 'openInVSCode');

		const instantiationService = accessor.get(IInstantiationService);

		// The session of the window it is invoked from, such as from the title row of a chat window, else of the focused window.
		const target = context?.session ? context : instantiationService.invokeFunction(accessor => resolveSessionCommandTarget(accessor, []));
		const session = target?.session;
		const gitHubEnvironmentAuthority = session && getGitHubEnvironmentAuthority(session.providerId, accessor.get(ISessionsProvidersService), accessor.get(IRemoteAgentHostService));
		return instantiationService.invokeFunction(openSessionInVSCode, session, target?.chat, gitHubEnvironmentAuthority);
	}
}

/** How opening a GitHub Environment chat in an editor window ended. */
type GitHubEnvironmentEditorHandoffEvent = {
	outcome: 'opened' | 'noFolder';
	folderCount: number;
	openedWorkspaceFile: boolean;
	sessionIncluded: boolean;
};

type GitHubEnvironmentEditorHandoffClassification = {
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the editor window was opened, or not because the chat has no folder.' };
	folderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of folders opened in the editor window.' };
	openedWorkspaceFile: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the editor window was asked to open a workspace file instead of the folders.' };
	sessionIncluded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the editor window was asked to open the chat as well.' };
	owner: 'federicobrancasi';
	comment: 'Tracks opening chats on a GitHub Environment in an editor window that connects to the environment itself.';
};

function logGitHubEnvironmentEditorHandoff(telemetryService: ITelemetryService, event: GitHubEnvironmentEditorHandoffEvent): void {
	telemetryService.publicLog2<GitHubEnvironmentEditorHandoffEvent, GitHubEnvironmentEditorHandoffClassification>('missionControlEditorHandoff', event);
}

/**
 * Opens a session's folders, and the session, in a new editor window.
 * @param gitHubEnvironmentAuthority The Agent Host authority of the session's GitHub Environment, when the editor window
 * can connect to it itself. Folders that are all on it then open as they are, with the session, instead of through a Dev Tunnel.
 */
export async function openSessionInVSCode(accessor: ServicesAccessor, session: ISession | undefined, chat?: IChat, gitHubEnvironmentAuthority?: string): Promise<void> {
	const nativeHostService = accessor.get(INativeHostService);
	const sessionsProvidersService = accessor.get(ISessionsProvidersService);
	const remoteAgentHostService = accessor.get(IRemoteAgentHostService);
	const agentHostConnectionsService = accessor.get(IAgentHostConnectionsService);
	const tunnelAgentHostService = accessor.get(ITunnelAgentHostService);
	const sshRemoteAgentHostService = accessor.get(ISSHRemoteAgentHostService);
	const locationPreferenceService = accessor.get(IRemoteAgentHostLocationPreferenceService);
	const notificationService = accessor.get(INotificationService);
	const labelService = accessor.get(ILabelService);
	const sessionWorkspacesService = accessor.get(ISessionWorkspacesService);
	const tunnelAuthorityServices: IGitHubEnvironmentTunnelAuthorityServices = {
		sessionsProvidersService,
		devTunnelService: accessor.get(IGitHubEnvironmentDevTunnelService),
		dialogService: accessor.get(IDialogService),
		progressService: accessor.get(IProgressService),
		notificationService,
	};
	const telemetryService = accessor.get(ITelemetryService);

	const workspace = (chat ?? session?.mainChat.get())?.workspace.get();
	const folders = workspace?.folders;
	if (!session || !folders?.length) {
		if (gitHubEnvironmentAuthority) {
			// An empty editor window can't reach the GitHub Environment
			logGitHubEnvironmentEditorHandoff(telemetryService, { outcome: 'noFolder', folderCount: 0, openedWorkspaceFile: false, sessionIncluded: false });
			return notificationService.info(localize('openInVSCode.gitHubEnvironmentNoFolder', "This chat has no folder to open in an editor window."));
		}
		const remoteAuthority = session && resolveRemoteAuthority(session.providerId, sessionsProvidersService, remoteAgentHostService);
		return nativeHostService.openWindow(remoteAuthority ? { remoteAuthority } : undefined);
	}

	const openedEnvironmentAuthority = gitHubEnvironmentAuthority && folders.every(folder => folder.workingDirectory.scheme === AGENT_HOST_SCHEME && isEqualAuthority(folder.workingDirectory.authority, gitHubEnvironmentAuthority)) ? gitHubEnvironmentAuthority : undefined;
	const foldersToOpen: IFolderToOpen[] = [];
	let tunnelAuthority: string | undefined;
	for (const folder of folders) {
		let folderUri = openedEnvironmentAuthority ? folder.workingDirectory : resolveRemoteFolderUri(folder.workingDirectory, session.providerId, sessionsProvidersService, remoteAgentHostService);
		if (!folderUri && folder.workingDirectory.scheme === AGENT_HOST_SCHEME) {
			// An editor window that doesn't connect to the GitHub environment itself can reach its computer through a Dev Tunnel.
			tunnelAuthority ??= await resolveGitHubEnvironmentTunnelAuthority(session.providerId, tunnelAuthorityServices);
			if (tunnelAuthority === 'canceled') {
				return;
			}
			if (tunnelAuthority !== 'unavailable') {
				// eslint-disable-next-line local/code-agent-host-uri-mapping -- opens a wrapped host folder through the Dev Tunnel's remote authority
				folderUri = fromAgentHostUri(folder.workingDirectory).with({ scheme: Schemas.vscodeRemote, authority: tunnelAuthority });
			}
		}
		if (!folderUri) {
			return nativeHostService.openWindow({ remoteAuthority: null });
		}
		foldersToOpen.push({
			folderUri,
			label: folderUri.scheme === Schemas.vscodeRemote || openedEnvironmentAuthority ? labelService.getWorkspaceLabel(folder.workingDirectory, { verbose: Verbosity.LONG }) : undefined,
		});
	}

	const chatSessionToOpen = getChatSessionToOpenInEditor(session, chat);
	const editorChatSession = chatSessionToOpen && getEditorWindowSessionResource(chatSessionToOpen, session.providerId, sessionsProvidersService, remoteAgentHostService, agentHostConnectionsService, tunnelAgentHostService, sshRemoteAgentHostService, locationPreferenceService, openedEnvironmentAuthority);
	if (typeof editorChatSession === 'string') {
		notifyEditorWindowSessionUnsupported(notificationService, editorChatSession);
	}
	// Even with forceNewWindow, an editor window that already shows the workspace or folder is focused instead
	const workspaceFile = workspace?.workspaceConfig && await getWorkspaceFileToOpen(workspace.workspaceConfig, foldersToOpen.map(folder => folder.folderUri), sessionWorkspacesService);
	const workspaceToOpen = workspaceFile ?? await findOpenWorkspaceWithFolders(foldersToOpen.map(folder => folder.folderUri), nativeHostService, sessionWorkspacesService);
	await nativeHostService.openWindow(workspaceToOpen ? [{ workspaceUri: workspaceToOpen }] : foldersToOpen, { forceNewWindow: true, chatSessionToOpen: URI.isUri(editorChatSession) ? editorChatSession : undefined });
	if (openedEnvironmentAuthority) {
		logGitHubEnvironmentEditorHandoff(telemetryService, { outcome: 'opened', folderCount: foldersToOpen.length, openedWorkspaceFile: !!workspaceToOpen, sessionIncluded: URI.isUri(editorChatSession) });
	}
}

/**
 * The workspace of an editor window that shows exactly these folders, when there are at least two and all are local
 * (`file:`) folders; otherwise `undefined`. Opening several folders creates a new untitled workspace each time, which
 * no window shows yet, so the workspace of a window that already shows them is opened instead.
 */
async function findOpenWorkspaceWithFolders(folders: readonly URI[], nativeHostService: INativeHostService, sessionWorkspacesService: ISessionWorkspacesService): Promise<URI | undefined> {
	if (folders.length < 2 || folders.some(folder => folder.scheme !== Schemas.file)) {
		return undefined;
	}
	const currentWindowId = getWindowId(mainWindow);
	const windows = await nativeHostService.getWindows({ includeAuxiliaryWindows: false });
	const workspaces = await Promise.all(windows.map(async window => {
		if (window.id === currentWindowId || !isWorkspaceIdentifier(window.workspace)) {
			return undefined;
		}
		try {
			return await sessionWorkspacesService.resolveWorkspaceFile(window.workspace.configPath);
		} catch {
			return undefined;
		}
	}));
	return workspaces.find(workspace => workspace && hasExactlyFolders(workspace, folders))?.uri;
}

/** Whether a workspace file has exactly these folders, which is unknown when some of its folder entries were not read. */
function hasExactlyFolders(workspace: IResolvedSessionWorkspaceFile, folders: readonly URI[]): boolean {
	return !workspace.skippedFolders && workspace.folders.length === folders.length && folders.every(folder => workspace.folders.some(candidate => extUriBiasedIgnorePathCase.isEqual(candidate, folder)));
}

/**
 * The workspace file a session was created in, under its current name, when its folders now are the ones to open for the
 * session. A workspace file that has other folders, or that the Agents window no longer knows or can't read, is not.
 */
async function getWorkspaceFileToOpen(workspaceConfig: ISessionWorkspaceConfig, folders: readonly URI[], sessionWorkspacesService: ISessionWorkspacesService): Promise<URI | undefined> {
	const known = sessionWorkspacesService.getWorkspace(workspaceConfig.uri);
	if (!known) {
		return undefined;
	}
	let current: IResolvedSessionWorkspaceFile;
	try {
		// The catalogue can be behind the file, and does not follow it at all while workspaces are disabled
		current = await sessionWorkspacesService.resolveWorkspaceFile(known.uri);
	} catch {
		return undefined;
	}
	return hasExactlyFolders(current, folders) ? current.uri : undefined;
}

/**
 * Provisional sessions remain owned by the Agents composer and may be replaced or disposed, so only materialized sessions are safe to share across windows.
 */
export function getChatSessionToOpenInEditor(session: ISession | undefined, chat?: IChat): URI | undefined {
	return session && isSessionCreated(session) ? chat?.resource ?? session.resource : undefined;
}

export class OpenVSCodeWindowAction extends Action2 {
	static readonly ID = OPEN_VSCODE_WINDOW_COMMAND_ID;

	constructor() {
		super({
			id: OpenVSCodeWindowAction.ID,
			title: localize2('openVSCodeWindow', 'Open VS Code Window'),
			f1: true,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyA,
				weight: KeybindingWeight.WorkbenchContrib,
				// On Linux, Ctrl+Shift+A is Toggle Block Comment, so defer to it in a focused writable editor.
				when: ContextKeyExpr.or(IsLinuxContext.toNegated(), EditorAreaFocusContext.toNegated(), EditorContextKeys.readOnly),
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const nativeHostService = accessor.get(INativeHostService);

		const windows = await nativeHostService.getWindows({ includeAuxiliaryWindows: false });
		const currentWindowId = getWindowId(mainWindow);
		const vscodeWindow = windows.find(w => w.id !== currentWindowId);

		if (vscodeWindow) {
			await nativeHostService.focusWindow({ targetWindowId: vscodeWindow.id });
		} else {
			await nativeHostService.openWindow();
		}
	}
}

export class ReturnToVSCodeEditorAction extends Action2 {

	constructor() {
		super({
			id: RETURN_TO_VSCODE_EDITOR_COMMAND_ID,
			title: localize2('returnToVSCodeEditor', 'Return to VS Code Editor'),
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const nativeHostService = accessor.get(INativeHostService);
		await returnToVSCodeEditor(nativeHostService, getWindowId(mainWindow));
	}
}

export class ShouldShowReturnToVSCodeEditorAction extends Action2 {

	constructor() {
		super({
			id: SHOULD_SHOW_RETURN_TO_VSCODE_EDITOR_COMMAND_ID,
			title: localize2('shouldShowReturnToVSCodeEditor', 'Check Whether to Show Return to VS Code Editor'),
		});
	}

	override async run(accessor: ServicesAccessor): Promise<boolean> {
		const nativeHostService = accessor.get(INativeHostService);
		const windows = await nativeHostService.getWindows({ includeAuxiliaryWindows: false });
		return shouldShowReturnToVSCodeEditor(windows, getWindowId(mainWindow));
	}
}

export function shouldShowReturnToVSCodeEditor(windows: readonly IOpenedMainWindow[], currentWindowId: number): boolean {
	return !windows.some(window => window.id !== currentWindowId);
}

export async function returnToVSCodeEditor(nativeHostService: INativeHostService, currentWindowId: number): Promise<void> {
	await nativeHostService.openWindow();
	await nativeHostService.closeWindow({ targetWindowId: currentWindowId });
}

export class OpenInVSCodeWidgetContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.openInVSCode.widget';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(actionViewItemService.register(AgentsWindowMenus.TitleBarCenterRight, OpenSessionInVSCodeAction.ID, (action, options) => {
			return instantiationService.createInstance(OpenInVSCodeTitleBarWidget, action, options, OpenVSCodeWindowAction.ID);
		}, undefined));
	}
}
