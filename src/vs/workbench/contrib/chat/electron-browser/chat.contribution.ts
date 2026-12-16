/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { timeout } from '../../../../base/common/async.js';
import { autorun } from '../../../../base/common/observable.js';
import { resolve } from '../../../../base/common/path.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../../nls.js';
import { registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import product from '../../../../platform/product/common/product.js';
import { IWorkspaceTrustRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ViewContainerLocation } from '../../../common/views.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IAgentsModeService } from '../../../services/agentsMode/common/agentsMode.js';
import { ILifecycleService, ShutdownReason } from '../../../services/lifecycle/common/lifecycle.js';
import { IUnattendedRestartService } from '../../../services/lifecycle/common/unattendedRestart.js';
import { ACTION_ID_NEW_CHAT, CHAT_OPEN_ACTION_ID, IChatViewOpenOptions } from '../browser/actions/chatActions.js';
import '../browser/aiCustomization/copilotCanvases.contribution.js';
import '../browser/chatManagement/modelRouters.contribution.js';
import './codexCustomizationSettings.contribution.js';
import './agentSessions/computerUseHelperApp.contribution.js';
import './agentSessions/agentsMode.contribution.js';
import './actions/chatAppWindowScreenshotActions.js';
import { AgentHostModelRouterRegistrar } from '../browser/agentSessions/agentHost/agentHostModelRouterRegistrar.js';
import { AgentSessionProviders, getAgentSessionProviderName } from '../browser/agentSessions/agentSessions.js';
import { IAgentSessionsService } from '../browser/agentSessions/agentSessionsService.js';
import { ChatViewPaneTarget, IChatWidgetService } from '../browser/chat.js';
import { ChatSessionPosition, openChatSession } from '../browser/chatSessions/chatSessions.contribution.js';
import { CopilotCliSessionLinkOpener } from '../browser/copilotCliSessionLink.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { type AgentInfo, type RootState } from '../../../../platform/agentHost/common/state/sessionState.js';
import { ChatContextKeys } from '../common/actions/chatContextKeys.js';
import { IChatService } from '../common/chatService/chatService.js';
import { ChatModeKind } from '../common/constants.js';
import { IPluginGitService } from '../common/plugins/pluginGitService.js';
import { registerChatDeveloperActions } from './actions/chatDeveloperActions.js';
import { OpenModelRoutersFolderAction } from './actions/openModelRoutersFolderAction.js';
import { registerChatExportZipAction } from './actions/chatExportZip.js';
import { registerExportAgentTracesDbAction } from './actions/exportAgentTracesDb.js';
import { registerInstallDictationModelAction } from './actions/installDictationModelAction.js';
import { confirmSessionShutdown, getChatUnattendedRestartBlocker, getEffectiveSessionShutdownReason, hasChatWorkThatStops, type IChatShutdownWork, shouldWarnForChatShutdown, willLocalAgentHostResumeWorkingChats } from './chatLifecycle.js';
import { HoldToVoiceChatInChatViewAction, InlineVoiceChatAction, KeywordActivationContribution, QuickVoiceChatAction, ReadChatResponseAloud, StartVoiceChatAction, StopListeningAction, StopListeningAndSubmitAction, StopReadAloud, StopReadChatItemAloud, VoiceChatInChatViewAction } from './actions/voiceChatActions.js';
import { ShowAgentsWindowEntryPointAction } from './agentSessions/agentsWindowEntryPointSpotlight.js';
import { AgentsLauncherAction, OpenWorkspaceInAgentsWindowAction, OpenWorkspaceInAgentsContribution, OpenAgentsWindowAction, OpenChatSessionInAgentsWindowAction, CopilotHarnessIntroductionContribution, ToggleOpenInAgentsWindowTitleBarAction, OpenWorkspaceInAgentsWindowChatTitleAction, OpenWorkspaceInAgentsWindowTitleBarAction, ResetCopilotHarnessIntroductionAction, registerSwitchToAgentsLayoutCommand } from './agentSessions/agentSessionsActions.js';
import { AgentsWindowInvitationContribution } from './agentSessions/agentsWindowInvitation.js';
import { AgentHostEditorActivity, IAgentHostEditorActivityService } from './agentSessions/agentHostEditorActivity.js';
import { NativeBuiltinToolsContribution } from './builtInTools/tools.js';
import { NativePluginGitCommandService } from './pluginGitCommandService.js';

// Override the browser PluginGitCommandService with the native one that always
// runs git locally via the shared process. See the decision matrix on the
// `IPluginGitService` interface for the full per-flavor wiring.
registerSingleton(IPluginGitService, NativePluginGitCommandService, InstantiationType.Delayed);
registerSingleton(IAgentHostEditorActivityService, AgentHostEditorActivity, InstantiationType.Delayed);
registerSharedProcessRemoteService(ILocalGitService, 'localGit');

class ChatCommandLineHandler extends Disposable {

	static readonly ID = 'workbench.contrib.chatCommandLineHandler';

	private readonly copilotCliSessionLinkOpener: CopilotCliSessionLinkOpener;

	constructor(
		@INativeWorkbenchEnvironmentService private readonly environmentService: INativeWorkbenchEnvironmentService,
		@ICommandService private readonly commandService: ICommandService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@ILogService private readonly logService: ILogService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		this.copilotCliSessionLinkOpener = instantiationService.createInstance(CopilotCliSessionLinkOpener);

		this.registerListeners();
	}

	private registerListeners() {
		const handleChatRequest = (_: unknown, ...args: unknown[]) => {
			const chatArgs = args[0] as typeof this.environmentService.args.chat;
			this.logService.trace('vscode:handleChatRequest', chatArgs);

			this.prompt(chatArgs).catch(err => this.logService.error('vscode:handleChatRequest failed', err));
		};
		ipcRenderer.on('vscode:handleChatRequest', handleChatRequest);
		this._register({ dispose: () => ipcRenderer.removeListener('vscode:handleChatRequest', handleChatRequest) });

		const handleOpenChatSession = (_: unknown, ...args: unknown[]) => {
			const sessionUriString = args[0] as string;
			const switchToEditorLayout = args[1] === true;
			this.logService.trace('vscode:openChatSession', sessionUriString);

			const sessionResource = URI.parse(sessionUriString);
			this.openChatSessionInView(sessionResource, switchToEditorLayout)
				.catch(err => this.logService.error('vscode:openChatSession failed', err));
		};
		ipcRenderer.on('vscode:openChatSession', handleOpenChatSession);
		this._register({ dispose: () => ipcRenderer.removeListener('vscode:openChatSession', handleOpenChatSession) });

		const handleSwitchToEditorLayout = (_: unknown, ...args: unknown[]) => {
			if (typeof args[0] !== 'string') {
				return;
			}
			const folder = URI.parse(args[0]);
			const sessionResource = typeof args[1] === 'string' ? URI.parse(args[1]) : undefined;
			this.logService.trace('vscode:switchToEditorLayout', args[0], args[1]);

			this.switchToEditorLayout(folder, sessionResource)
				.catch(err => this.logService.error('vscode:switchToEditorLayout failed', err));
		};
		ipcRenderer.on('vscode:switchToEditorLayout', handleSwitchToEditorLayout);
		this._register({ dispose: () => ipcRenderer.removeListener('vscode:switchToEditorLayout', handleSwitchToEditorLayout) });

		const handleOpenCopilotCliSession = (_: unknown, ...args: unknown[]) => {
			const sessionId = args[0];
			this.logService.trace('vscode:openCopilotCliSession', sessionId);

			if (typeof sessionId !== 'string') {
				return;
			}

			this.copilotCliSessionLinkOpener.open(sessionId)
				.catch(err => this.logService.error('vscode:openCopilotCliSession failed', err));
		};
		ipcRenderer.on('vscode:openCopilotCliSession', handleOpenCopilotCliSession);
		this._register({ dispose: () => ipcRenderer.removeListener('vscode:openCopilotCliSession', handleOpenCopilotCliSession) });
	}

	private async switchToEditorLayout(folder: URI, sessionResource: URI | undefined): Promise<void> {
		// Shows the session's folder in this window in place, without opening another window
		if (!await this.agentsModeService.showFolderInEditor(folder)) {
			this.logService.warn('vscode:switchToEditorLayout: the folder of the session could not be shown in this window');
		}
		if (sessionResource) {
			await this.openChatSessionInView(sessionResource, true);
		} else if (!this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
			this.layoutService.setPartHidden(false, Parts.EDITOR_PART);
		}
	}

	private async openChatSessionInView(sessionResource: URI, switchToEditorLayout: boolean): Promise<void> {
		if (switchToEditorLayout && !this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
			// Showing the editor also restores the secondary sidebar if it was maximized.
			this.layoutService.setPartHidden(false, Parts.EDITOR_PART);
		}
		const widget = await this.chatWidgetService.openSession(sessionResource, ChatViewPaneTarget);
		if (switchToEditorLayout && !widget) {
			this.logService.warn('vscode:openChatSession: Chat could not be opened in the editor layout');
		}
	}

	private async prompt(args: typeof this.environmentService.args.chat): Promise<void> {
		if (!Array.isArray(args?._)) {
			return;
		}

		const trusted = await this.workspaceTrustRequestService.requestWorkspaceTrust({
			message: localize('copilotWorkspaceTrust', "AI features are currently only supported in trusted workspaces.")
		});

		if (!trusted) {
			return;
		}

		const opts: IChatViewOpenOptions = {
			query: args._.length > 0 ? args._.join(' ') : '',
			mode: args.mode ?? ChatModeKind.Agent,
			attachFiles: args['add-file']?.map(file => URI.file(resolve(file))), // use `resolve` to deal with relative paths properly
		};

		if (args.maximize) {
			const location = this.contextKeyService.getContextKeyValue<ViewContainerLocation>(ChatContextKeys.panelLocation.key);
			if (location === ViewContainerLocation.AuxiliaryBar) {
				this.layoutService.setAuxiliaryBarMaximized(true);
			} else if (location === ViewContainerLocation.Panel && !this.layoutService.isPanelMaximized()) {
				this.layoutService.toggleMaximizedPanel();
			}
		}

		await this.commandService.executeCommand(ACTION_ID_NEW_CHAT);
		await this.commandService.executeCommand(CHAT_OPEN_ACTION_ID, opts);
	}
}

class ChatSuspendThrottlingHandler extends Disposable {

	static readonly ID = 'workbench.contrib.chatSuspendThrottlingHandler';

	constructor(
		@INativeHostService nativeHostService: INativeHostService,
		@IChatService chatService: IChatService,
	) {
		super();

		this._register(autorun(reader => {
			const running = chatService.requestInProgressObs.read(reader);

			// When a chat request is in progress, we must ensure that background
			// throttling is not applied so that the chat session can continue
			// even when the window is not in focus.
			nativeHostService.setBackgroundThrottling(!running);
		}));
	}
}

class ChatLifecycleHandler extends Disposable {

	static readonly ID = 'workbench.contrib.chatLifecycleHandler';

	constructor(
		@ILifecycleService lifecycleService: ILifecycleService,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IDialogService private readonly dialogService: IDialogService,
		@IChatWidgetService private readonly widgetService: IChatWidgetService,
		@IExtensionService extensionService: IExtensionService,
		@INativeWorkbenchEnvironmentService private readonly environmentService: INativeWorkbenchEnvironmentService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@IChatService private readonly chatService: IChatService,
		@IUnattendedRestartService unattendedRestartService: IUnattendedRestartService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAgentHostService private readonly agentHostService: IAgentHostService,
	) {
		super();

		this._register(lifecycleService.onBeforeShutdown(e => {
			e.veto(this.shouldVetoShutdown(e.reason, e.willRestart === true), 'veto.chat');
		}));

		this._register(unattendedRestartService.registerParticipant({
			check: () => getChatUnattendedRestartBlocker(this.chatService.requestInProgressObs.get(), this.chatService.getPendingRequestSessionTypes(), this.agentSessionsService.model.sessions)
		}));

		this._register(extensionService.onWillStop(e => {
			e.veto(!this.chatEntitlementService.sentiment.hidden && hasChatWorkThatStops(this.getShutdownWork(), ShutdownReason.CLOSE, false), localize('chatRequestInProgress', "A session is in progress."));
		}));
	}

	private getShutdownWork(): IChatShutdownWork {
		return {
			inFlightRequests: this.chatService.getInFlightRequests(),
			sessions: this.agentSessionsService.model.sessions,
		};
	}

	private async shouldVetoShutdown(reason: ShutdownReason, willRestart: boolean): Promise<boolean> {
		if (this.environmentService.enableSmokeTestDriver || this.chatEntitlementService.sentiment.hidden) {
			return false;
		}

		const windowCount = reason === ShutdownReason.CLOSE ? await this.nativeHostService.getWindowCount() : 0;
		const effectiveReason = getEffectiveSessionShutdownReason(reason, windowCount, isMacintosh);
		const work = this.getShutdownWork();
		if (!await shouldWarnForChatShutdown(work, effectiveReason, () => willLocalAgentHostResumeWorkingChats(this.configurationService, this.agentHostService, work.inFlightRequests, willRestart))) {
			return false;
		}

		this.widgetService.revealWidget();
		return !await confirmSessionShutdown(this.dialogService, effectiveReason);
	}
}

registerAction2(OpenWorkspaceInAgentsWindowAction);
registerAction2(OpenWorkspaceInAgentsWindowChatTitleAction);
registerAction2(OpenWorkspaceInAgentsWindowTitleBarAction);
registerAction2(ToggleOpenInAgentsWindowTitleBarAction);
registerAction2(OpenAgentsWindowAction);
registerAction2(ShowAgentsWindowEntryPointAction);
registerAction2(AgentsLauncherAction);
registerAction2(OpenChatSessionInAgentsWindowAction);
registerSwitchToAgentsLayoutCommand();
if (!product.quality) {
	registerAction2(ResetCopilotHarnessIntroductionAction);
}
registerAction2(StartVoiceChatAction);

registerAction2(VoiceChatInChatViewAction);
registerAction2(HoldToVoiceChatInChatViewAction);
registerAction2(QuickVoiceChatAction);
registerAction2(InlineVoiceChatAction);

registerAction2(StopListeningAction);
registerAction2(StopListeningAndSubmitAction);

registerAction2(ReadChatResponseAloud);
registerAction2(StopReadChatItemAloud);
registerAction2(StopReadAloud);

registerChatDeveloperActions();
registerAction2(OpenModelRoutersFolderAction);
registerChatExportZipAction();
registerExportAgentTracesDbAction();
registerInstallDictationModelAction();

registerWorkbenchContribution2(KeywordActivationContribution.ID, KeywordActivationContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(NativeBuiltinToolsContribution.ID, NativeBuiltinToolsContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatCommandLineHandler.ID, ChatCommandLineHandler, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatSuspendThrottlingHandler.ID, ChatSuspendThrottlingHandler, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatLifecycleHandler.ID, ChatLifecycleHandler, WorkbenchPhase.AfterRestored);
// Registers the model routers in the user's folders with remote agent hosts. Only in the desktop app, where the user's home is a folder of this machine.
registerWorkbenchContribution2(AgentHostModelRouterRegistrar.ID, AgentHostModelRouterRegistrar, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(OpenWorkspaceInAgentsContribution.ID, OpenWorkspaceInAgentsContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(AgentsWindowInvitationContribution.ID, AgentsWindowInvitationContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(CopilotHarnessIntroductionContribution.ID, CopilotHarnessIntroductionContribution, WorkbenchPhase.Eventually);

// How long to wait for the agent host to surface an AgentInfo before
// throwing an error. Long enough for normal startup, short enough to avoid
// hanging automation indefinitely if the agent host is disabled or fails
// to start.
const AGENT_HOST_REGISTRATION_TIMEOUT_MS = 30_000;

function getCopilotAgentInfo(rootState: RootState | Error | undefined): AgentInfo | undefined {
	if (!rootState || rootState instanceof Error) {
		return undefined;
	}
	return rootState.agents.find(a => a.provider === 'copilotcli');
}

/**
 * Resolve the actual session-content-provider scheme registered by the local
 * agent host. The agent host registers chat sessions under
 * `agent-host-${agent.provider}` (e.g. `agent-host-copilotcli`) only after it
 * surfaces an `AgentInfo` via `rootState`. This is asynchronous, so the static
 * `agent-host-copilot` umbrella commands need to wait for that registration
 * before opening a session — otherwise we'd build a URI with a scheme that has
 * no content provider and fall back to a fresh local chat session.
 */
async function resolveAgentHostSessionType(agentHostService: IAgentHostService): Promise<string> {
	const agent = getCopilotAgentInfo(agentHostService.rootState.value);
	if (agent) {
		return `agent-host-${agent.provider}`;
	}

	// Wait for the first non-empty root state, capped by a timeout.
	// The subscription must be disposed on both success and timeout to avoid leaks.
	const cts = new CancellationTokenSource();
	const waitForAgent = new Promise<AgentInfo | undefined>(res => {
		const sub = agentHostService.rootState.onDidChange(state => {
			const found = getCopilotAgentInfo(state);
			if (found) {
				sub.dispose();
				res(found);
			}
		});
		cts.token.onCancellationRequested(() => {
			sub.dispose();
			res(undefined);
		});
	});
	const resolved = await Promise.race([
		waitForAgent,
		timeout(AGENT_HOST_REGISTRATION_TIMEOUT_MS).then(() => {
			cts.cancel();
			cts.dispose();
			return undefined;
		}),
	]);
	if (!resolved) {
		throw new Error('Agent host did not register a copilotcli agent within the timeout period. Ensure the agent host is enabled and running.');
	}
	return `agent-host-${resolved.provider}`;
}

type NewAgentHostSessionSendOptions = Parameters<typeof openChatSession>[2];

// Open a new Agent Host session at the given position. Shared by the session
// type picker command and the static sidebar/editor commands below.
// Delegates to `openChatSession` so the session type picker, context keys,
// and welcome flows all stay in sync with the dynamic per-agent path.
async function openNewAgentHostSession(accessor: ServicesAccessor, position: ChatSessionPosition, chatSendOptions?: NewAgentHostSessionSendOptions): Promise<URI | undefined> {
	// Snapshot the services we need synchronously — `accessor` is only valid
	// before the first `await`. Use the instantiation service to mint a fresh
	// accessor for the downstream `openChatSession` call.
	const agentHostService = accessor.get(IAgentHostService);
	const instantiationService = accessor.get(IInstantiationService);
	const sessionType = await resolveAgentHostSessionType(agentHostService);
	return instantiationService.invokeFunction(innerAccessor => openChatSession(innerAccessor, {
		type: sessionType,
		displayName: getAgentSessionProviderName(sessionType),
		position,
	}, chatSendOptions));
}

// Static sidebar/editor open commands for the Agent Host umbrella scheme.
// The dynamic per-agent commands (e.g. `agent-host-copilot`) are only
// registered after the agent host starts and surfaces an AgentInfo, which
// is asynchronous. Provide stable command ids that automation (evals) can
// invoke before the dynamic registration has occurred.
CommandsRegistry.registerCommand(
	`workbench.action.chat.openNewSessionSidebar.${AgentSessionProviders.AgentHostCopilot}`,
	(accessor, chatSendOptions?: NewAgentHostSessionSendOptions) => openNewAgentHostSession(accessor, ChatSessionPosition.Sidebar, chatSendOptions)
);
CommandsRegistry.registerCommand(
	`workbench.action.chat.openNewSessionEditor.${AgentSessionProviders.AgentHostCopilot}`,
	(accessor, chatSendOptions?: NewAgentHostSessionSendOptions) => openNewAgentHostSession(accessor, ChatSessionPosition.Editor, chatSendOptions)
);
