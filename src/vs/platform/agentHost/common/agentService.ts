/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { OtlpExportLogsParams } from './state/protocol/channels-otlp/notifications.js';
import type { IOtlpLogRecord, OtlpLogLevelName } from './otlp/otlpLogEmitter.js';
import type { RemoteAgentHostLocationPreference } from './remoteAgentHostLocationPreference.js';
import type { AgentChatMoveDestination } from './agentHostChatMove.js';
import type { IAgentHostManagedWorktree, IAgentHostWorktreeCleanupStatus } from './agentHostWorktreeCleanup.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import type { VSBuffer } from '../../../base/common/buffer.js';
import { Event } from '../../../base/common/event.js';
import { IDisposable, IReference } from '../../../base/common/lifecycle.js';
import { equals } from '../../../base/common/objects.js';
import type { ArtifactIntegrationDescriptor, IArtifactIntegrationAccess } from '../../artifactIntegrations/common/artifactIntegration.js';
import type { IClientArtifactIntegrationRegistry } from './clientArtifactIntegrations.js';
import type { IArtifactIntegrationTransport } from '../../artifactIntegrations/common/artifactIntegrationProtocol.js';
import type { ArtifactChatAction } from './artifactIntegrationChat.js';
import type { IObservable } from '../../../base/common/observable.js';
import { URI } from '../../../base/common/uri.js';
import type { IConfigurationChangeEvent, IConfigurationService } from '../../configuration/common/configuration.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { IActiveSubscriptionInfo, IAgentSubscription } from './state/agentSubscription.js';
import type { IRemoteWatchHandle } from './agentHostFileSystemProvider.js';
import type { IAgentHostResourceUriMapper } from './agentHostUri.js';
import type { AgentHostClientType } from './agentHostClientInfo.js';
import type { IAgentHostAuthenticationScope, IAgentHostCredentialSource } from './agentHostCredentials.js';
import type { IAgentDecisionsRequest, IAgentDecisionsResult } from './agentDecisions.js';
import type { AgentHostClientConnectionKind, IAgentHostClientTelemetryContext, IAgentHostSessionSubscribeTelemetryContext } from './agentHostTelemetry.js';
import type { IAgentHostTcpConnection } from './agentHostTcpConnection.js';
import type { IAgentHostConnectionChannelProvider, IAgentHostConnectionChannelSubscription } from './agentHostConnectionChannel.js';
import type { IAgentHostFirstResponseDiagnostic } from './otel/agentHostTiming.js';
import type { IChatUserInteractionTiming } from '../../otel/common/chatUserInteraction.js';
import type { IDevContainerAgentHostMainService } from './devContainerAgentHost.js';
import type { IConnectionDiagnosticError } from './connectionDiagnostics.js';
import type { IAgentHostGitHubEnvironmentRegistration, IAgentHostMcpAuthenticationRequest } from './agentHostExtensionProtocol.js';
import type { IAgentHostGitHubEnvironmentStatus } from './meta/agentHostGitHubEnvironmentMeta.js';
import type { IPolicyHelperState } from './meta/agentPolicyHelperMeta.js';
import type { AgentHostDevTunnelErrorReason, IAgentHostDevTunnel, IAgentHostDevTunnelStatus } from './meta/agentHostDevTunnelMeta.js';
import type { IMcpServerConfiguration } from '../../mcp/common/mcpPlatformTypes.js';
import type { IAgentHostSavedChat, IAgentHostSavedChatContinuation, IAgentHostSavedChatContinuationResult } from './agentHostSavedChat.js';
import type { CompletionsParams, CompletionsResult, CreateTerminalParams, ResolveSessionConfigResult, SessionConfigCompletionsResult } from './state/protocol/commands.js';
import type { AutomationCapabilities, InitializeResult } from './state/protocol/common/commands.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from './state/protocol/channels-changeset/commands.js';
import type { CreateSearchParams, CreateSearchResult } from './state/protocol/channels-search/commands.js';
import type { FetchAutomationRunsParams, FetchAutomationRunsResult, ListAutomationTriggerDefinitionsParams, ListAutomationTriggerDefinitionsResult, RunAutomationParams, RunAutomationResult } from './state/protocol/channels-automation/commands.js';
import type { ActionEnvelope, ClientAutomationAction, ClientAutomationRunAction, ClientModelSourceAction, INotification, IRootConfigChangedAction, ProtocolActionEnvelope, SessionAction, ChatAction, TerminalAction, ClientAnnotationsAction, ClientChangesetAction } from './state/sessionActions.js';
import type { ContentEncoding, CreateModelResponseParams, ResourceCopyParams, ResourceCopyResult, ResourceDeleteParams, ResourceDeleteResult, ResourceListResult, ResourceMkdirParams, ResourceMkdirResult, ResourceMoveParams, ResourceMoveResult, ResourceReadResult, ResourceResolveParams, ResourceResolveResult, ResourceWatchState, ResourceWriteParams, ResourceWriteResult, CreateResourceWatchParams, CreateResourceWatchResult } from './state/sessionProtocol.js';
import { ComponentToState, StateComponents, type ModelResponseCompletedLifecycleState, type ModelResponseState, type RootState, type Snapshot } from './state/sessionState.js';
import type { AutomationEntry } from './state/protocol/channels-automation/state.js';
import type { ModelSourceRegistration } from './state/protocol/state.js';
import type { ISessionArtifact } from './sessionArtifacts.js';
import { type AgentCanvasDefinitionSnapshot, type AgentProvider, type AgentSandboxCertificateOperation, type IAgentSandboxRequirementsReport, type IAgentSandboxRequirementsVerification, CLAUDE_AGENT_PROVIDER_ID, CODEX_AGENT_PROVIDER_ID, type AuthenticateParams, type AuthenticateResult, type IAgentCanvasCloseRequest, type IAgentCanvasOpenRequest, type AgentCanvasOpenAnswer, type AgentCanvasOpenResult, type IAgentCreateChatRequestOptions, type IAgentCreateChatWorkspace, type IAgentCreateSessionConfig, type IAgentCustomizationInstallation, type IAgentCustomizationInstallationApplyRequest, type IAgentCustomizationInstallationApplyResult, type IAgentCustomizationInstallationPreparation, type IAgentCustomizationInstallationRequest, type IAgentCustomizationMarketplaceSearchRequest, type IAgentCustomizationMarketplaceSearchResult, type IAgentExtensionInventory, type IAgentHostManagedSettingsSnapshot, type IAgentHostNetworkEndpoint, type IAgentManagedPluginRetryEntry, type IAgentModelInfo, type IAgentPluginInstallation, type IAgentPluginInstallRequest, type IAgentPluginMarketplace, type IAgentPluginMarketplaceItem, type IAgentPluginMarketplaceRefreshResult, type IAgentPluginMarketplaceRemoveResult, type IAgentPluginUninstallRequest, type IAgentPluginUpdateCheck, type IAgentPluginUpdateResult, type IAgentResolveSessionConfigParams, type IAgentSessionConfigCompletionsParams, type IAgentSessionMetadata, type IMcpNotification, type IAgentImportChatOptions, type IAgentHostShutdownOptions, type AgentModelResponseOutputAction } from './agent.js';

// ---- Provider-model re-exports (compatibility) ------------------------------
// New provider code imports these from agent.ts.
export type {
	IAgent, IAgentChats, IAgentChatContext, IAgentCreateChatOptions, IAgentCreateChatRequestOptions, IAgentCreateChatWorkspace, IAgentCreateChatForkSource,
	IAgentCreateChatSideChatSelection, IAgentCreateChatSideChatSource, IAgentCreateChatResult,
	IAgentCreateSessionConfig, IAgentCreateSessionResult, IAgentChatMetadata, IAgentSessionMetadata,
	IAgentSessionProjectInfo, IAgentLegacyChat, IAgentChatAdoptionResult, IAgentSpawnedChatParent,
	IAgentSpawnChatEvent, IAgentMaterializeChatEvent, IAgentChatDataChange, IAgentResolveChatConfigParams,
	IAgentChatConfigCompletionsParams, IAgentResolveSessionConfigParams, IAgentSessionConfigCompletionsParams,
	IAgentModelInfo, AgentSignal, IAgentActionSignal, IAgentToolPendingConfirmationSignal,
	IAgentSubagentStartedSignal, IAgentSubagentResumedSignal, IAgentSubagentCompletedSignal,
	IAgentSteeringConsumedSignal, IMcpNotification, IActiveClient, AgentProvider, IAgentCapabilities,
	IAgentDescriptor, AuthenticateParams, IAgentHostAuthTokenRequest, AuthenticateResult,
	IAgentHostNetworkEndpoint, IAgentHostManagedSettingsSnapshot, IAgentPluginUninstallRequest,
	AgentCanvasDefinitionSnapshot, IAgentCanvasInfo, IAgentCanvasOpenRequest, IAgentCanvasCloseRequest, AgentCanvasExtensionSource,
	IAgentExtensionInfo, IAgentExtensionInventory, AgentExtensionMode, AgentExtensionSource, AgentExtensionStatus,
	IAgentCustomizationInstallation,
	IAgentCustomizationInstallationApplyResult, IAgentCustomizationInstallationRequest, IAgentCustomizationInstallationReview, IAgentCustomizationMarketplaceSearchRequest,
	IAgentCustomizationMarketplaceSearchResult, IAgentPluginInstallRequest, IAgentManagedPluginRetryEntry,
} from './agent.js';
export {
	AgentSession, CLAUDE_AGENT_PROVIDER_ID, CODEX_AGENT_PROVIDER_ID, COPILOT_CLI_AGENT_PROVIDER_ID, GITHUB_COPILOT_PROTECTED_RESOURCE,
	GITHUB_REPO_PROTECTED_RESOURCE, isAgentExtensionEnabledAndSettled, protectedResourcesRequireGitHubCopilotSignIn, resolveAgentChatContext,
	resolveAgentChatOrigin, resolveSubagentChatParent, resolveAgentHostCustomizations, subagentChatTitle,
	SubagentChatSignal,
} from './agent.js';

// IPC contract between clients and the agent host process.
import type { IAgentHostCustomizationManagementService } from './agentHostCustomizationManagement.js';
import type { IAgentHostCatalogManagementService } from './agentHostCatalogManagement.js';

export const enum AgentHostIpcChannels {
	/** Channel for the agent host service on the main-process side */
	AgentHost = 'agentHost',
	/** Channel for log forwarding from the agent host process */
	Logger = 'agentHostLogger',
	/** Channel for WebSocket client connection count (server process management only) */
	ConnectionTracker = 'agentHostConnectionTracker',
	/** Channel carrying raw Agent Host Protocol frames over a MessagePort. */
	Protocol = 'agentHostProtocol',
	/** Narrow local management channel that remains outside of the AHP data plane. */
	Management = 'agentHostManagement',
	/**
	 * Channel registered by the remote server that proxies AHP JSON-RPC
	 * frames between a renderer and the agent host running on the server.
	 * Pairs with `AgentHostIpcChannelTransport` on the renderer side.
	 */
	RemoteProxy = 'agentHostProxy',
}

/**
 * IPC connection context of the Electron main process's connection to the local agent host. Unlike a renderer's
 * connection, whose context is its client id, it serves none of the client channels, such as the proxy channel.
 */
export const AgentHostMainProcessConnectionContext = 'agentHost';

/** VS Code IPC-only connection options, never forwarded over the Agent Host Protocol. */
export interface IAgentHostIpcConnectionOptions {
	readonly preferredAgentLocation?: RemoteAgentHostLocationPreference;
	readonly env?: Readonly<Record<string, string | null>>;
	/** Kept separate so the server can apply resolver precedence using its own environment casing. */
	readonly debugEnv?: Readonly<Record<string, string | null>>;
	/** Asks a server to start its agent host with {@link AgentHostClientForwardingEnvVar}. */
	readonly clientForwarding?: boolean;
}

/** Configuration key that controls whether AHP JSONL logs are written for agent host transports. */
export const AgentHostAhpJsonlLoggingSettingId = 'chat.agentHost.ahpJsonlLoggingEnabled';

/**
 * Trusted connection facts retained by the protocol ingress while it asks the
 * host to submit a create-chat initial message. This is deliberately not part
 * of the protocol request or provider creation options.
 */
export interface IAgentCreateChatInitialMessageContext {
	readonly clientId: string;
	readonly telemetryContext: IAgentHostClientTelemetryContext;
}

export type AgentHostDebugLogsArtifactKind = 'archive' | 'directory';
/** Maximum number of files in one Agent Host debug-log artifact. */
export const AGENT_HOST_DEBUG_LOGS_MAX_ENTRIES = 1000;
/**
 * Maximum payload of a single {@link IAgentHostDebugLogsChunk}. Debug-log
 * artifacts are streamed in chunks of at most this size so a remote agent host
 * never has to encode a whole archive into one JSON-RPC message.
 */
export const AGENT_HOST_DEBUG_LOGS_CHUNK_BYTES = 1024 * 1024;

export interface IAgentHostDebugLogsArtifactEntry {
	readonly path: string;
	readonly size: number;
}

export interface IAgentHostDebugLogsArtifact {
	readonly kind: AgentHostDebugLogsArtifactKind;
	readonly resource: URI;
	readonly providerLogsIncluded: boolean;
	readonly size: number;
	readonly uncompressedSize: number;
	/** Exact regular files staged in the artifact. Paths are relative, normalized, and unique. */
	readonly entries: readonly IAgentHostDebugLogsArtifactEntry[];
}

/** One bounded slice of a debug-log artifact, read via `readDebugLogsChunk`. */
export interface IAgentHostDebugLogsChunk {
	/** Raw bytes for this slice. Empty once `position` is at or past the end. */
	readonly data: VSBuffer;
	/** `true` when this slice reaches the end of the artifact. */
	readonly eof: boolean;
}

/** Configuration key controlling automatic OS system proxy discovery for agent-host Copilot sessions. */
export const AgentHostSystemProxyEnabledSettingId = 'chat.agentHost.systemProxy.enabled';

/** Configuration key controlling the GitHub MCP server in agent-host sessions. */
export const AgentHostGitHubMcpServerEnabledSettingId = 'chat.agentHost.githubMcpServer.enabled';

/** Configuration key offering GitHub's Computer Use plugin to agent-host Copilot sessions. */
export const AgentHostComputerUseEnabledSettingId = 'chat.agentHost.computerUse.enabled';

/** Configuration key offering GitHub's Browser Use plugin to local agent-host Copilot sessions. */
export const AgentHostBrowserUseEnabledSettingId = 'chat.agentHost.browserUse.enabled';

/** Configuration key offering to continue agent sessions on the web and in GitHub Mobile, currently cloud sessions. */
export const AgentHostOpenOnWebAndMobileSettingId = 'chat.agentHost.openOnWebAndMobile.enabled';

/** Configuration key selecting the automatic session and chat title generation strategy. */
export const AgentHostTitleGenerationSettingId = 'chat.agentHost.experimental.titleGeneration';

/** Legacy boolean settings migrated to {@link AgentHostTitleGenerationSettingId}. */
export const AgentHostActiveAgentTitleGenerationSettingId = 'chat.agentHost.experimental.activeAgentTitleGeneration';
export const AgentHostDeferredTitleGenerationSettingId = 'chat.agentHost.experimental.deferredTitleGeneration';

/** Configuration key enabling cached MCP tool routing and relevance-based authentication prompts. */
export const AgentHostMcpToolRoutingEnabledSettingId = 'chat.agentHost.experimental.mcpToolRouting';

/** Configuration key enabling rich-link guidance for Markdown plan documents. */
export const AgentHostMarkdownPlanRichLinksEnabledSettingId = 'chat.agentHost.experimental.markdownPlanRichLinks';

/** Configuration key enabling the initial workspace file-name snapshot in Copilot agent-host chats. */
export const AgentHostWorkspaceSnapshotEnabledSettingId = 'chat.experimental.workspaceSnapshot';

/** Configuration key enabling skills served by MCP servers in Copilot agent-host sessions. */
export const AgentHostMcpSkillsEnabledSettingId = 'chat.agentHost.mcpSkills.enabled';

/** Configuration key controlling Agent Host agent-orchestration safety limits. */
export const AgentHostAgentOrchestrationLimitsSettingId = 'chat.agentHost.agentOrchestrationLimits';

/** Configuration key controlling whether agents can choose a model's reasoning effort and context size when they create a session, and how they find the models. */
export const AgentHostSessionModelOptionsSettingId = 'chat.agentHost.sessionModelOptions';

/** Configuration key controlling user-confirmed custom-agent handoffs. */
export const AgentHostHandoffsEnabledSettingId = 'chat.agentHost.handoffs.enabled';

/** Configuration key gating the artifact tools and their agent instruction. */
export const ArtifactToolsSettingId = 'chat.artifactTools.enabled';

/** Configuration key gating Canvas extensions and presentation in agent-host sessions. */
export const CanvasesEnabledSettingId = 'chat.canvases.enabled';

/** Configuration key controlling automatic pull request association for the checked-out branch. */
export const AgentHostAutoAttachPullRequestsSettingId = 'chat.agentHost.experimental.autoAttachPullRequests';

/** Configuration key controlling whether the host captures git checkpoints when a session starts and at the start and end of each turn. */
export const AgentHostGitTurnCheckpointsSettingId = 'chat.agentHost.git.turnCheckpoints';

/** Configuration key controlling whether providers prepare a turn alongside the turn-start checkpoint. */
export const AgentHostOverlapProviderPreparationSettingId = 'chat.agentHost.experimental.overlapProviderPreparation';

/** Configuration key controlling whether new Copilot drafts start their runtime and MCP servers before the first message. */
export const AgentHostPrewarmSessionsSettingId = 'chat.agentHost.experimental.prewarmSessions';

/** Configuration key controlling after which shutdowns the chats the local Agent Host was running continue once it starts again. */
export const AgentHostResumeSessionsAfterRestartSettingId = 'chat.agentHost.resumeSessionsAfterRestart';

// The Copilot-CLI-specific setting IDs (`customTerminalTool`, `opus48Prompt`,
// `modelCapabilityOverrides`) live with their root-config keys in
// `copilotCliConfig.ts`.

/**
 * Configuration key controlling whether the Claude provider is registered in
 * the agent host process. When `false`, the agent host skips registering the
 * Claude provider regardless of SDK availability. Defaults to `true`.
 *
 * The agent host process must be restarted for changes to take effect.
 */
export const AgentHostClaudeAgentEnabledSettingId = 'chat.agentHost.claudeAgent.enabled';

/**
 * Configuration key controlling whether the Codex provider is registered in
 * the agent host process. When `false`, the agent host skips registering the
 * Codex provider regardless of SDK availability. The setting defaults to
 * enabled outside Stable and disabled in Stable, subject to its startup
 * experiment override. The agent host process must be restarted to unregister
 * a provider that is already running.
 */
export const AgentHostCodexAgentEnabledSettingId = 'chat.agentHost.codexAgent.enabled';

/**
 * Configuration key controlling whether extension-provided BYOK ("bring your
 * own key") models are published and included in new agent-host sessions.
 * Changes are synchronized to the running agent host.
 */
export const AgentHostByokModelsEnabledSettingId = 'chat.agentHost.byokModels.enabled';

/**
 * Configuration key controlling whether the window registers BYOK provider
 * groups that the Copilot agent can call directly with agent hosts as model
 * sources, so their agents call the endpoints with the provider group's API key
 * instead of sending each request back through the window. Read in the window,
 * which decides which models are registered and delivers their keys.
 */
export const AgentHostByokDirectEndpointsSettingId = 'chat.agentHost.byokModels.directEndpoints.enabled';

/**
 * Optional override that points at an **SDK root directory** containing a
 * `node_modules/@anthropic-ai/claude-agent-sdk` subtree. When set, the agent
 * host loads the Claude SDK from that path instead of the bare import (which
 * resolves via this repo's `node_modules` in dev) or the on-demand download
 * from `product.agentSdks.claude` (built products). Mainly exists for the
 * remote server's `--claude-sdk-root` CLI flag and for one-off developer
 * overrides pointing at an out-of-tree SDK build.
 */
export const AgentHostClaudeSdkRootEnvVar = 'VSCODE_AGENT_HOST_CLAUDE_SDK_ROOT';

/**
 * Environment variable form of {@link AgentHostClaudeAgentEnabledSettingId}.
 * Set by the agent host starters from the setting. Accepts `'true'` /
 * `'false'`; absent uses the agent host's Claude fallback (`true`). The
 * starters normally forward the resolved setting explicitly.
 */
export const AgentHostClaudeAgentEnabledEnvVar = 'VSCODE_AGENT_HOST_CLAUDE_AGENT_ENABLED';

/**
 * Environment variable form of `chat.agentHost.multipleChatProviders.enabled`, set by the local agent host starters
 * only when the setting is on (`'true'`). The host seeds its root `multipleChatProviders.enabled` from it before its
 * first handshake, so the first `initialize` can already advertise `multipleChatProviders`. The renderer's mirror of
 * the setting stays authoritative afterwards. Not a control of its own: a mirror of the existing setting.
 */
export const AgentHostMultipleChatProvidersEnabledEnvVar = 'VSCODE_AGENT_HOST_MULTIPLE_CHAT_PROVIDERS_ENABLED';

/**
 * Environment variable form of {@link AgentHostCodexAgentEnabledSettingId}.
 * Set by the agent host starters from the setting. Accepts `'true'` /
 * `'false'`; absent uses the host-level fallback (`false`), independently of
 * the product-quality-specific setting default. The starters normally forward
 * the resolved setting explicitly.
 */
export const AgentHostCodexAgentEnabledEnvVar = 'VSCODE_AGENT_HOST_CODEX_AGENT_ENABLED';

/** Overrides the soft cap on resident session roots. Primarily used by integration tests. */
export const AgentHostSessionResidencyLimitEnvVar = 'VSCODE_AGENT_HOST_SESSION_RESIDENCY_LIMIT';

/** Overrides the retry delay after a provider temporarily vetoes session release. Primarily used by integration tests. */
export const AgentHostSessionReleaseRetryMsEnvVar = 'VSCODE_AGENT_HOST_SESSION_RELEASE_RETRY_MS';

/** Overrides how long a changeset read waits for the file snapshots of a running Codex turn. Primarily used by integration tests. */
export const AgentHostCodexTurnEditsWaitMsEnvVar = 'VSCODE_AGENT_HOST_CODEX_TURN_EDITS_WAIT_MS';

/**
 * Set to `1` to have the agent host forward what clients advertising `vscode.clientForwarding` offer to the processes
 * it starts. The VS Code CLI sets it for the server of `code agent host --client-forwarding`, as the Dev Container
 * launcher starts it, and a server for the agent host it starts when an editor window asks for it with
 * {@link IAgentHostIpcConnectionOptions.clientForwarding}. The agent host removes it from its environment.
 */
export const AgentHostClientForwardingEnvVar = 'VSCODE_AGENT_HOST_CLIENT_FORWARDING';

/**
 * Resolves the effective enable state for a Claude/Codex provider from the
 * env-var value forwarded by the starter. Recognized values (case- and
 * whitespace-insensitive):
 *
 *  - `'true'`  / `'1'` → enabled
 *  - `'false'` / `'0'` → disabled
 *  - `undefined`, empty string, or any other value → falls through to
 *    {@link defaultEnabled}
 */
export function isAgentEnabled(envValue: string | undefined, defaultEnabled: boolean): boolean {
	if (envValue === undefined || envValue === '') {
		return defaultEnabled;
	}
	const normalized = envValue.trim().toLowerCase();
	if (normalized === 'false' || normalized === '0') {
		return false;
	}
	if (normalized === 'true' || normalized === '1') {
		return true;
	}
	return defaultEnabled;
}

/**
 * Selects whether the regular workbench surfaces Codex from the agent host
 * instead of the OpenAI extension.
 */
export const CodexPreferAgentHostEditorSettingId = 'chat.editor.codex.preferAgentHost';

export function affectsAgentHostProviderPreference(event: IConfigurationChangeEvent, isSessionsWindow: boolean): boolean {
	return event.affectsConfiguration(AgentHostClaudeAgentEnabledSettingId)
		|| event.affectsConfiguration(AgentHostCodexAgentEnabledSettingId)
		|| (!isSessionsWindow && event.affectsConfiguration(CodexPreferAgentHostEditorSettingId));
}

export function shouldSurfaceLocalAgentHostProvider(provider: AgentProvider, configurationService: IConfigurationService, isSessionsWindow: boolean): boolean {
	switch (provider) {
		case CLAUDE_AGENT_PROVIDER_ID:
			return configurationService.getValue<boolean>(AgentHostClaudeAgentEnabledSettingId) !== false;
		case CODEX_AGENT_PROVIDER_ID:
			return configurationService.getValue<boolean>(AgentHostCodexAgentEnabledSettingId) === true
				&& (isSessionsWindow || configurationService.getValue<boolean>(CodexPreferAgentHostEditorSettingId) === true);
		default:
			return true;
	}
}

/** Policy disablement keeps saved history available without enabling the provider. */
export function isLocalAgentHostProviderDisabledByPolicy(provider: AgentProvider, configurationService: IConfigurationService): boolean {
	const setting = provider === CLAUDE_AGENT_PROVIDER_ID ? AgentHostClaudeAgentEnabledSettingId
		: provider === CODEX_AGENT_PROVIDER_ID ? AgentHostCodexAgentEnabledSettingId : undefined;
	return setting !== undefined && configurationService.inspect<boolean>(setting).policyValue === false;
}

export function getPolicyUnavailableLocalAgentHostProviders(configurationService: IConfigurationService, isSessionsWindow: boolean): readonly AgentProvider[] {
	return [CLAUDE_AGENT_PROVIDER_ID, CODEX_AGENT_PROVIDER_ID].filter(provider =>
		isLocalAgentHostProviderDisabledByPolicy(provider, configurationService)
		&& (provider !== CODEX_AGENT_PROVIDER_ID || isSessionsWindow || configurationService.getValue<boolean>(CodexPreferAgentHostEditorSettingId) === true));
}

// -- Codex agent settings --------------------------------------------------------
//
// Codex is opt-in via `chat.agentHost.codexAgent.sdkRoot`. The setting points
// at an absolute path to a directory containing a `node_modules/@openai/codex`
// subtree (the same shape `npm install @openai/codex` produces, and the same
// shape the agent host downloads on demand from `product.agentSdks.codex`).
// The agent host spawns the native codex binary from inside that tree as a
// long-lived child process and speaks JSON-RPC over stdio. The binary is not
// bundled with VS Code; users either install codex themselves (typically via
// `npm install -g @openai/codex` or a platform package manager) or rely on
// the on-demand download.

/**
 * Absolute path to the **SDK root directory** containing a
 * `node_modules/@openai/codex` subtree. When non-empty, the agent host treats
 * it as a dev override and skips the on-demand download from
 * `product.agentSdks.codex`. Empty (the default) falls through to product
 * config; if neither is present, the provider is not registered.
 */
export const AgentHostCodexAgentSdkRootSettingId = 'chat.agentHost.codexAgent.sdkRoot';

/**
 * Optional override for `$CODEX_HOME`. When set, the codex app-server child
 * process inherits this value, controlling where rollouts and config live.
 */
export const AgentHostCodexAgentCodexHomeSettingId = 'chat.agentHost.codexAgent.codexHome';

/**
 * Additional command-line arguments passed to `codex app-server`. Mainly for
 * debugging (e.g. `--log-level=debug`).
 */
export const AgentHostCodexAgentBinaryArgsSettingId = 'chat.agentHost.codexAgent.binaryArgs';

/**
 * Environment variable form of {@link AgentHostCodexAgentSdkRootSettingId}.
 * Forwarded by the starters from the setting.
 */
export const AgentHostCodexAgentSdkRootEnvVar = 'VSCODE_AGENT_HOST_CODEX_SDK_ROOT';

/** Forwarded `$CODEX_HOME`. */
export const AgentHostCodexAgentCodexHomeEnvVar = 'CODEX_HOME';

/** Forwarded extra args for `codex app-server` (JSON-encoded string[]). */
export const AgentHostCodexAgentBinaryArgsEnvVar = 'VSCODE_AGENT_HOST_CODEX_APP_SERVER_ARGS';

// -- OpenTelemetry settings ------------------------------------------------------
//
// The `chat.agentHost.otel.*` namespace surfaces the same exporter knobs the CLI
// runtime documents in `extensions/copilot/docs/monitoring/agent_monitoring.md`,
// but routes them through the agent host process so the user's settings stay in
// VS Code instead of leaking via shell env.
//
// `chat.agentHost.otel.dbSpanExporter.enabled` switches on the in-process
// loopback receiver + persistent SQLite span store; the other settings still
// apply because the user's external sink (when configured) is then fed by an
// outbound forwarder rather than by the SDK directly.

/** Master toggle for agent-host OTel. Explicit opt-in; other settings imply this when set. */
export const AgentHostOTelEnabledSettingId = 'chat.agentHost.otel.enabled';
/** Exporter type for the SDK's OTel pipeline. One of: `otlp-http`, `otlp-grpc`, `console`, `file`. */
export const AgentHostOTelExporterTypeSettingId = 'chat.agentHost.otel.exporterType';
/**
 * OTLP wire protocol (`http/json`, `http/protobuf`, `grpc`). Policy-only delivery slot (no user UI):
 * carries the enterprise-managed `telemetry.protocol` so it can be threaded into the agent host's
 * `OTEL_EXPORTER_OTLP_PROTOCOL` env, which the runtime needs to distinguish protobuf from json
 * (the `exporterType` setting only models transport, not the HTTP wire encoding).
 */
export const AgentHostOTelOtlpProtocolSettingId = 'chat.agentHost.otel.otlpProtocol';
/** OTLP endpoint URL when `exporterType` is `otlp-http` or `otlp-grpc`. */
export const AgentHostOTelOtlpEndpointSettingId = 'chat.agentHost.otel.otlpEndpoint';
/** Whether to include prompt/response content in span attributes (privacy-sensitive). */
export const AgentHostOTelCaptureContentSettingId = 'chat.agentHost.otel.captureContent';
/** Policy delivery slot for identity capture in the host-owned OTel pipeline. */
export const AgentHostOTelCaptureIdentitySettingId = 'chat.agentHost.otel.captureIdentity';
/** Output path when `exporterType` is `file`. */
export const AgentHostOTelOutfileSettingId = 'chat.agentHost.otel.outfile';
/** Policy-only delivery slot for the enterprise-managed OTel `service.name` (no user UI). */
export const AgentHostOTelServiceNameSettingId = 'chat.agentHost.otel.serviceName';
/** Policy-only delivery slot for enterprise-managed OTel resource attributes (no user UI). */
export const AgentHostOTelResourceAttributesSettingId = 'chat.agentHost.otel.resourceAttributes';
/** When true, ALL spans are persisted to a local SQLite store regardless of `exporterType`. */
export const AgentHostOTelDbSpanExporterEnabledSettingId = 'chat.agentHost.otel.dbSpanExporter.enabled';

/**
 * Path of the local SQLite span database, relative to `INativeEnvironmentService.userDataPath`.
 * Kept here so both the renderer-side export action and the agent-host-side service
 * use the same on-disk location.
 */
export const AgentHostOTelSpansDbSubPath = 'agent-host/otel/agent-host-traces.db';

/**
 * Environment variables consumed by `AgentHostOTelService` inside the agent host
 * process. The workbench-side agent-host starters translate the corresponding
 * `chat.agentHost.otel.*` settings into these variables (settings → env), while
 * any value already present on the parent process's env wins (developer override).
 *
 * These names match the conventions documented in
 * `extensions/copilot/docs/monitoring/agent_monitoring.md` so the same external
 * tooling and `OTEL_EXPORTER_OTLP_*` config recipes work unchanged.
 */
export const AgentHostOTelEnvVars = Object.freeze({
	Enabled: 'COPILOT_OTEL_ENABLED',
	ExporterType: 'COPILOT_OTEL_EXPORTER_TYPE',
	OtlpEndpoint: 'OTEL_EXPORTER_OTLP_ENDPOINT',
	OtlpEndpointAlt: 'COPILOT_OTEL_ENDPOINT',
	OtlpTracesEndpoint: 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
	OtlpMetricsEndpoint: 'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT',
	OtlpProtocol: 'OTEL_EXPORTER_OTLP_PROTOCOL',
	OtlpProtocolAlt: 'COPILOT_OTEL_PROTOCOL',
	OtlpTracesProtocol: 'OTEL_EXPORTER_OTLP_TRACES_PROTOCOL',
	OtlpMetricsProtocol: 'OTEL_EXPORTER_OTLP_METRICS_PROTOCOL',
	OtlpHeaders: 'OTEL_EXPORTER_OTLP_HEADERS',
	OtlpTracesHeaders: 'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
	OtlpMetricsHeaders: 'OTEL_EXPORTER_OTLP_METRICS_HEADERS',
	CaptureContent: 'OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT',
	CaptureIdentity: 'COPILOT_OTEL_CAPTURE_IDENTITY',
	FilePath: 'COPILOT_OTEL_FILE_EXPORTER_PATH',
	FilePathIsManaged: 'VSCODE_AGENT_HOST_OTEL_FILE_PATH_IS_MANAGED',
	SourceName: 'COPILOT_OTEL_SOURCE_NAME',
	ServiceName: 'OTEL_SERVICE_NAME',
	ResourceAttributes: 'OTEL_RESOURCE_ATTRIBUTES',
	DbSpanExporterEnabled: 'COPILOT_OTEL_DB_SPAN_EXPORTER_ENABLED',
} as const);

/**
 * Snapshot of the `chat.agentHost.otel.*` settings; produced by the workbench-side
 * starters and merged with the parent process's env (env wins on key collision).
 */
export interface IAgentHostOTelSettings {
	readonly enabled?: boolean;
	readonly exporterType?: string;
	readonly otlpProtocol?: string;
	readonly otlpEndpoint?: string;
	readonly captureContent?: boolean;
	readonly captureIdentity?: boolean;
	readonly outfile?: string;
	readonly serviceName?: string;
	readonly resourceAttributes?: Record<string, string>;
	readonly dbSpanExporterEnabled?: boolean;
}

/**
 * IPC channel (renderer -> main) the desktop agent-host path uses to hand the
 * enterprise-resolved `chat.agentHost.otel.*` policy to `ElectronAgentHostStarter`.
 *
 * The main-process configuration service does NOT include the renderer-only
 * `AccountPolicyService` (managed settings: server / native-MDM / file channels), so a
 * starter running in the main process sees `policyValue === undefined` for these keys.
 * The renderer — whose policy layer does include managed settings — forwards the resolved
 * values here just before requesting the agent-host connection, so the host is spawned with
 * the managed OTel env. See {@link readAgentHostOTelPolicySettings}.
 */
export const AgentHostOTelPolicyIpcChannel = 'vscode:agentHostOTelPolicy';

/** Whether the renderer has a settled policy rather than startup/refresh placeholders. */
export interface IAgentHostOTelPolicyReadiness {
	isReady(): boolean;
	readonly onDidChange: Event<void>;
}

/** Renderer-to-main request to replace the shared local Agent Host process. */
export const AgentHostRestartIpcChannel = 'vscode:restartAgentHost';

/** Main-to-renderer notification sent before replacement so each local client reconnects immediately. */
export const AgentHostWillRestartIpcChannel = 'vscode:agentHostWillRestart';

/** Cleanup through the main process's existing connection after the window disables its Agent Host. */
export const AgentHostGetMissionControlEnvironmentIdIpcChannel = 'vscode:getAgentHostMissionControlEnvironmentId';
export const AgentHostWithdrawMissionControlIpcChannel = 'vscode:withdrawAgentHostMissionControl';

/**
 * Resolve the enterprise-policy values for the `chat.agentHost.otel.*` settings from a
 * configuration service whose policy layer includes managed settings (i.e. the renderer's).
 * Each field is `undefined` when no policy is set. Intended as the `policySettings` argument
 * of {@link buildAgentHostOTelEnv}.
 */
export function readAgentHostOTelPolicySettings(configurationService: IConfigurationService): IAgentHostOTelSettings {
	const policyValue = <T>(key: string): T | undefined => configurationService.inspect<T>(key).policyValue;
	return {
		enabled: policyValue<boolean>(AgentHostOTelEnabledSettingId),
		exporterType: policyValue<string>(AgentHostOTelExporterTypeSettingId),
		otlpProtocol: policyValue<string>(AgentHostOTelOtlpProtocolSettingId),
		otlpEndpoint: policyValue<string>(AgentHostOTelOtlpEndpointSettingId),
		captureContent: policyValue<boolean>(AgentHostOTelCaptureContentSettingId),
		captureIdentity: policyValue<boolean>(AgentHostOTelCaptureIdentitySettingId),
		outfile: policyValue<string>(AgentHostOTelOutfileSettingId),
		serviceName: policyValue<string>(AgentHostOTelServiceNameSettingId),
		resourceAttributes: policyValue<Record<string, string>>(AgentHostOTelResourceAttributesSettingId),
	};
}

/**
 * Validate/normalize an {@link IAgentHostOTelSettings} received over IPC, keeping only
 * well-typed fields. Defends the main process against a malformed payload before the values
 * are turned into agent-host process env vars.
 */
export function sanitizeAgentHostOTelPolicySettings(raw: unknown): IAgentHostOTelSettings {
	if (!raw || typeof raw !== 'object') {
		return {};
	}
	const record = raw as Record<string, unknown>;
	const asString = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
	const asBoolean = (value: unknown): boolean | undefined => typeof value === 'boolean' ? value : undefined;
	const asStringRecord = (value: unknown): Record<string, string> | undefined => {
		if (!value || typeof value !== 'object' || Array.isArray(value)) {
			return undefined;
		}
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
				continue; // defend the IPC boundary against prototype pollution
			}
			if (typeof v === 'string') {
				out[k] = v;
			}
		}
		return out;
	};
	return {
		enabled: asBoolean(record.enabled),
		exporterType: asString(record.exporterType),
		otlpProtocol: asString(record.otlpProtocol),
		otlpEndpoint: asString(record.otlpEndpoint),
		captureContent: asBoolean(record.captureContent),
		captureIdentity: asBoolean(record.captureIdentity),
		outfile: asString(record.outfile),
		serviceName: asString(record.serviceName),
		resourceAttributes: asStringRecord(record.resourceAttributes),
	};
}

/** Tracks renderer-forwarded policy and coalesces restart requests until the host starts. */
export class AgentHostOTelPolicyState {
	private _policy: IAgentHostOTelSettings | undefined;
	private _restartPending = false;
	private _hasSettledPolicy = false;

	get policy(): IAgentHostOTelSettings | undefined {
		return this._policy;
	}

	update(raw: unknown, agentHostRunning: boolean, ready = true): boolean {
		if (!ready && (agentHostRunning || this._hasSettledPolicy)) {
			return false;
		}
		this._hasSettledPolicy ||= ready;
		const policy = sanitizeAgentHostOTelPolicySettings(raw);
		if (equals(this._policy, policy)) {
			return false;
		}
		this._policy = policy;
		if (!agentHostRunning || this._restartPending) {
			return false;
		}
		this._restartPending = true;
		return true;
	}

	didStart(): void {
		this._restartPending = false;
	}
}

/**
 * Serialize an OTel resource-attribute map into the `OTEL_RESOURCE_ATTRIBUTES` env-var format
 * (`key1=value1,key2=value2`, W3C Baggage style). Returns `undefined` for an empty/absent map so
 * callers can skip emitting the env var. Empty keys and non-string values are dropped.
 */
function serializeResourceAttributes(attributes: Record<string, string> | undefined): string | undefined {
	if (!attributes) {
		return undefined;
	}
	const parts = Object.entries(attributes)
		.filter(([key, value]) => key !== '' && typeof value === 'string')
		.map(([key, value]) => `${key}=${value}`);
	return parts.length > 0 ? parts.join(',') : undefined;
}

/**
 * Build the env-var overlay for the agent host process from user settings and
 * inherited env. Settings are translated to env vars, but if the same env var is
 * already present on `inheritedEnv` it wins (developer override).
 *
 * Only sets a key when the underlying setting was explicitly configured — empty
 * string / undefined settings are dropped so they don't shadow inherited env.
 * Resolved shell env participates only in identity capture; other keys retain
 * their existing process-env/settings precedence.
 */
export function buildAgentHostOTelEnv(
	settings: IAgentHostOTelSettings,
	inheritedEnv: Readonly<Record<string, string | undefined>>,
	policySettings: IAgentHostOTelSettings = {},
	shellEnv: Readonly<Record<string, string | undefined>> = {},
): Record<string, string> {
	const out: Record<string, string> = {};
	const setIfMissing = (key: string, value: string | undefined): void => {
		if (value === undefined || value === '' || inheritedEnv[key] !== undefined) {
			return;
		}
		out[key] = value;
	};
	// Enterprise policy wins over inherited env (managed settings cannot be overridden by a
	// user-set env var), unlike user settings which yield to env via `setIfMissing`.
	const setPolicy = (key: string, value: string | undefined): void => {
		if (value !== undefined) {
			out[key] = value;
		}
	};
	if (settings.enabled) {
		setIfMissing(AgentHostOTelEnvVars.Enabled, 'true');
	}
	setIfMissing(AgentHostOTelEnvVars.ExporterType, settings.exporterType);
	setIfMissing(AgentHostOTelEnvVars.OtlpEndpoint, settings.otlpEndpoint);
	setIfMissing(AgentHostOTelEnvVars.ServiceName, settings.serviceName);
	setIfMissing(AgentHostOTelEnvVars.ResourceAttributes, serializeResourceAttributes(settings.resourceAttributes));
	setIfMissing(AgentHostOTelEnvVars.FilePath, settings.outfile);
	if (settings.captureContent !== undefined) {
		setIfMissing(AgentHostOTelEnvVars.CaptureContent, settings.captureContent ? 'true' : 'false');
	}
	if (settings.captureIdentity !== undefined && shellEnv[AgentHostOTelEnvVars.CaptureIdentity] === undefined) {
		setIfMissing(AgentHostOTelEnvVars.CaptureIdentity, settings.captureIdentity ? 'true' : 'false');
	}
	if (settings.dbSpanExporterEnabled) {
		setIfMissing(AgentHostOTelEnvVars.DbSpanExporterEnabled, 'true');
	}

	const clearCollectorDestination = (): void => {
		setPolicy(AgentHostOTelEnvVars.OtlpEndpoint, '');
		setPolicy(AgentHostOTelEnvVars.OtlpEndpointAlt, '');
		setPolicy(AgentHostOTelEnvVars.OtlpTracesEndpoint, '');
		setPolicy(AgentHostOTelEnvVars.OtlpMetricsEndpoint, '');
		setPolicy(AgentHostOTelEnvVars.OtlpProtocol, '');
		setPolicy(AgentHostOTelEnvVars.OtlpProtocolAlt, '');
		setPolicy(AgentHostOTelEnvVars.OtlpTracesProtocol, '');
		setPolicy(AgentHostOTelEnvVars.OtlpMetricsProtocol, '');
		setPolicy(AgentHostOTelEnvVars.OtlpHeaders, '');
		setPolicy(AgentHostOTelEnvVars.OtlpTracesHeaders, '');
		setPolicy(AgentHostOTelEnvVars.OtlpMetricsHeaders, '');
	};
	const hasManagedFilePath = policySettings.outfile !== undefined && (policySettings.outfile !== '' || policySettings.exporterType === 'file');
	if (policySettings.enabled === false) {
		setPolicy(AgentHostOTelEnvVars.Enabled, 'false');
		clearCollectorDestination();
		setPolicy(AgentHostOTelEnvVars.FilePath, '');
		setPolicy(AgentHostOTelEnvVars.DbSpanExporterEnabled, '');
	} else if (hasManagedFilePath) {
		setPolicy(AgentHostOTelEnvVars.Enabled, 'true');
		setPolicy(AgentHostOTelEnvVars.ExporterType, 'file');
		setPolicy(AgentHostOTelEnvVars.FilePath, policySettings.outfile);
		clearCollectorDestination();
	} else {
		setPolicy(AgentHostOTelEnvVars.FilePath, policySettings.outfile);
		if (policySettings.enabled !== undefined) {
			setPolicy(AgentHostOTelEnvVars.Enabled, policySettings.enabled ? 'true' : 'false');
		}
		if (policySettings.exporterType !== undefined) {
			setPolicy(AgentHostOTelEnvVars.ExporterType, policySettings.exporterType);
			setPolicy(AgentHostOTelEnvVars.FilePath, '');
		}
		if (policySettings.otlpProtocol !== undefined && policySettings.otlpProtocol !== '') {
			setPolicy(AgentHostOTelEnvVars.OtlpProtocol, policySettings.otlpProtocol);
			setPolicy(AgentHostOTelEnvVars.OtlpTracesProtocol, policySettings.otlpProtocol);
			setPolicy(AgentHostOTelEnvVars.OtlpMetricsProtocol, policySettings.otlpProtocol);
		}
		if (policySettings.otlpEndpoint !== undefined) {
			setPolicy(AgentHostOTelEnvVars.OtlpEndpoint, policySettings.otlpEndpoint);
			setPolicy(AgentHostOTelEnvVars.FilePath, '');
		}
	}
	if (policySettings.captureContent !== undefined) {
		setPolicy(AgentHostOTelEnvVars.CaptureContent, policySettings.captureContent ? 'true' : 'false');
	}
	if (policySettings.captureIdentity !== undefined) {
		setPolicy(AgentHostOTelEnvVars.CaptureIdentity, policySettings.captureIdentity ? 'true' : 'false');
	}
	if (policySettings.serviceName !== undefined && policySettings.serviceName !== '') {
		setPolicy(AgentHostOTelEnvVars.ServiceName, policySettings.serviceName);
	}
	const policyResourceAttributes = serializeResourceAttributes(policySettings.resourceAttributes);
	if (policyResourceAttributes !== undefined) {
		setPolicy(AgentHostOTelEnvVars.ResourceAttributes, policyResourceAttributes);
	}
	if (hasManagedFilePath && policySettings.enabled !== false) {
		setPolicy(AgentHostOTelEnvVars.FilePathIsManaged, 'true');
	} else if (inheritedEnv[AgentHostOTelEnvVars.FilePathIsManaged] !== undefined) {
		setPolicy(AgentHostOTelEnvVars.FilePathIsManaged, 'false');
	}
	return out;
}

/**
 * Settings -> env-var fan-out for the Claude/Codex SDK overrides that the
 * agent host process consumes. Shared by both starters
 * (`nodeAgentHostStarter.ts`, `electronAgentHostStarter.ts`) so they don't
 * drift the next time someone adds a setting.
 *
 * The shape mirrors {@link buildAgentHostOTelEnv}: only set a key when the
 * underlying setting has a non-empty value AND the inherited env doesn't
 * already define it (developer override wins). Returns a partial env map
 * the caller spreads into the spawned child's environment.
 */
export interface IAgentSdkStarterSettings {
	readonly codexSdkRoot?: string;
	readonly codexHome?: string;
	readonly codexBinaryArgs?: readonly string[];
	readonly claudeAgentEnabled?: boolean;
	readonly codexAgentEnabled?: boolean;
	/** `chat.agentHost.multipleChatProviders.enabled`; forwarded only when on, so with it off the env is unchanged. */
	readonly multipleChatProvidersEnabled?: boolean;
}

export function buildAgentSdkEnv(
	settings: IAgentSdkStarterSettings,
	inheritedEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const out: Record<string, string> = {};
	const setIfMissing = (key: string, value: string | undefined): void => {
		if (value === undefined || value === '' || inheritedEnv[key] !== undefined) {
			return;
		}
		out[key] = value;
	};
	setIfMissing(AgentHostCodexAgentSdkRootEnvVar, settings.codexSdkRoot);
	setIfMissing(AgentHostCodexAgentCodexHomeEnvVar, settings.codexHome);
	if (Array.isArray(settings.codexBinaryArgs) && settings.codexBinaryArgs.length > 0) {
		setIfMissing(AgentHostCodexAgentBinaryArgsEnvVar, JSON.stringify(settings.codexBinaryArgs));
	}
	if (settings.claudeAgentEnabled !== undefined) {
		setIfMissing(AgentHostClaudeAgentEnabledEnvVar, settings.claudeAgentEnabled ? 'true' : 'false');
	}
	if (settings.codexAgentEnabled !== undefined) {
		setIfMissing(AgentHostCodexAgentEnabledEnvVar, settings.codexAgentEnabled ? 'true' : 'false');
	}
	if (settings.multipleChatProvidersEnabled === true) {
		setIfMissing(AgentHostMultipleChatProvidersEnabledEnvVar, 'true');
	}
	return out;
}

/** Result of starting the agent host WebSocket server on-demand. */
export interface IAgentHostSocketInfo {
	readonly socketPath: string;
}

/** Inspector listener information for the agent host process. */
export interface IAgentHostInspectInfo {
	readonly host: string;
	readonly port: number;
	/** A `devtools://` URL that can be opened with `INativeHostService.openDevToolsWindow`. */
	readonly devtoolsUrl: string;
}

/** Host-level network context for diagnostics, produced by {@link IAgentConnection.getNetworkDiagnosticsInfo}. */
export interface IAgentHostNetworkDiagnosticsInfo {
	/** Agent host product version. */
	readonly version: string;
	/** Operating system platform of the agent host process (`process.platform`). */
	readonly os: string;
	/** CPU architecture of the agent host process (`process.arch`). */
	readonly arch: string;
	/** Authenticated GitHub account login, when known. */
	readonly account?: string;
	/** VS Code `http.*` proxy settings observed by the agent host, keyed by setting id (only those that are set). */
	readonly proxySettings: Readonly<Record<string, string>>;
	/** Proxy-related environment variables observed by the agent host process, keyed by name (only those that are set). */
	readonly proxyEnv: Readonly<Record<string, string>>;
	/** Endpoints the agent host suggests probing via {@link IAgentConnection.diagnosticsFetch}. */
	readonly endpoints: readonly IAgentHostNetworkEndpoint[];
}

export interface IAgentHostManagedSettingsDiagnostics {
	readonly provider: AgentProvider;
	readonly snapshot?: IAgentHostManagedSettingsSnapshot;
	readonly error?: string;
}

/** Result of a DNS lookup for a single address family, part of {@link IAgentHostNetworkFetchResult}. */
export interface IAgentHostDnsResult {
	/** The resolved address, when the lookup succeeded. */
	readonly address?: string;
	/** Time taken by the lookup, in milliseconds. */
	readonly durationMs?: number;
	/** Lookup error message, when it failed. */
	readonly error?: string;
}

/** Result of a single connectivity probe, produced by {@link IAgentConnection.diagnosticsFetch}. */
export interface IAgentHostNetworkFetchResult {
	/** The URL that was probed. */
	readonly url: string;
	/** The resolved proxy URL for this endpoint, or `undefined` for a direct connection. */
	readonly proxyUrl?: string;
	/** IPv4 DNS lookup result for the host. */
	readonly dnsIpv4?: IAgentHostDnsResult;
	/** IPv6 DNS lookup result for the host. */
	readonly dnsIpv6?: IAgentHostDnsResult;
	/** HTTP status code from the probe, when a response arrived. */
	readonly statusCode?: number;
	/** HTTP status message from the probe, when a response arrived. */
	readonly statusMessage?: string;
	/** Response body text (possibly truncated), when a response arrived. Callers use it to check expected content. */
	readonly body?: string;
	/** Time taken by the reachability probe, in milliseconds. */
	readonly durationMs?: number;
	/** Probe error message, when the connection failed. */
	readonly error?: string;
}

/**
 * IPC service exposed on the {@link AgentHostIpcChannels.ConnectionTracker}
 * channel. Used by the server process for lifetime management and by the
 * shared process to request a local WebSocket listener on-demand.
 */
export interface IConnectionTrackerService {
	readonly onDidChangeConnectionCount: Event<number>;

	/** Fires when a protocol client registers or unregisters this host as a GitHub environment. */
	readonly onDidChangeGitHubEnvironmentRegistered: Event<boolean>;

	/** Fires with whether scheduled Automation work needs this host, starting with its current state. */
	readonly onDidChangeScheduledWork: Event<boolean>;

	/** Fires with the reason when enterprise policy withdraws this host's GitHub environment registration. */
	readonly onDidWithdrawGitHubEnvironmentForPolicy: Event<string>;

	/** Fires with {@link getRemoteDeviceCount} when it changes. */
	readonly onDidChangeRemoteDeviceCount: Event<number>;

	/** See {@link IAgentHostManagementService.getRemoteDeviceCount}. */
	getRemoteDeviceCount(): Promise<number>;

	/** Resolves after the WebSocket listener configured at process startup is bound. */
	waitForConfiguredWebSocketServer(): Promise<void>;

	/**
	 * Advertises in this host's registry entry whether scheduled Automations are
	 * the only reason it stays alive. Resolves with whether the entry carries the
	 * marker, which requires a published entry and no other live registered host.
	 */
	setAutomationOnly(automationOnly: boolean): Promise<boolean>;

	/**
	 * Request the agent host to start a WebSocket server on a local
	 * pipe/socket. Returns the socket path.
	 * If a server is already running, returns the existing info.
	 */
	startWebSocketServer(): Promise<IAgentHostSocketInfo>;

	/**
	 * Get inspector listener info for the agent host process. If the inspector
	 * is not currently active and `tryEnable` is true, opens the inspector on
	 * a random local port. Returns `undefined` if the inspector cannot be
	 * enabled (e.g. running in an environment without `node:inspector`).
	 */
	getInspectInfo(tryEnable: boolean): Promise<IAgentHostInspectInfo | undefined>;
}

/**
 * Narrow renderer-to-local-agent-host control surface. All stateful agent
 * operations travel over {@link AgentHostIpcChannels.Protocol}.
 */
export interface IMissionControlOptions {
	readonly baseUrl: string;
	readonly name?: string;
	readonly accountId: string;
	readonly credential: string;
	/** Filesystem grants. The host resolves them and excludes network-backed ones, as it does network-backed projects. */
	readonly roots: readonly string[];
	/** Catalogue entries, separate from filesystem grants. Defaults to the granted roots when omitted. */
	readonly projects?: readonly string[];
	/** Must resolve to a local directory. */
	readonly defaultDirectory?: string;
	/** Host-owned default parent for repository clones; clients can only override it within existing grants. */
	readonly cloneRoot?: string;
	readonly live?: boolean;
	readonly requireConnectionBinding?: boolean;
	/** Selects host execution credentials; omission and registration withdrawal preserve the current choice. */
	readonly useLocalCredentials?: boolean;
	/** Host-owner development override; omit project metadata from mirrored session events. */
	readonly disableRepositoryMetadata?: boolean;
}

/** Stateless sealing on trusted local IPC; this surface is not exposed through AHP. */
export interface IMissionControlCredentialSealingRequest {
	readonly token: string;
	readonly resource: string;
	readonly key: { readonly key_id: string; readonly use: 'auth-token' | 'mcp-auth-token' | 'model-source-token'; readonly algorithm: string; readonly public_key: string };
	readonly challenge?: string;
	/** For a `model-source-token` credential: `getModelSourceRegistrationDigest` of the source it is for, bound as `ctx.registration`. */
	readonly registration?: string;
}

/** A model source's registration as the client that registered it means it, rather than as a relay may report it. */
export interface IAgentHostModelSourceRegistration {
	readonly provider: string;
	readonly registration: ModelSourceRegistration;
}

/**
 * Asks a window to share this computer through a Dev Tunnel next to its GitHub environment, to stop, or to ask its
 * user to sign in to Dev Tunnels for that.
 */
export interface IAgentHostDevTunnelRequest {
	readonly id: string;
	readonly action: 'share' | 'stop' | 'signIn';
	/** For `share` and `signIn`: the GitHub account of the GitHub environment, whose Dev Tunnels sign-in this computer uses. */
	readonly accountId?: string;
}

/** How a window handled an {@link IAgentHostDevTunnelRequest}: the shared tunnel, nothing when it stopped, or why it failed. */
export type AgentHostDevTunnelResponse = { readonly tunnel?: IAgentHostDevTunnel } | { readonly error: string; readonly reason?: AgentHostDevTunnelErrorReason };

/** Thrown by an {@link IAgentHostDevTunnelSharingHandler} with a reason that clients explain in their own words. */
export class AgentHostDevTunnelError extends Error {
	constructor(readonly reason: AgentHostDevTunnelErrorReason, message: string) {
		super(message);
	}
}

/** Shares this computer through its application's Dev Tunnel next to its GitHub environment. */
export interface IAgentHostDevTunnelSharingHandler {
	/**
	 * Shares this computer through a Dev Tunnel with a Dev Tunnels sign-in for the given GitHub account, without
	 * prompting, or resolves to the tunnel already shared that way.
	 */
	share(accountId: string): Promise<IAgentHostDevTunnel>;
	/** Stops a Dev Tunnel shared with {@link share}. */
	stop(): Promise<void>;
	/**
	 * Asks the user of this computer to sign in to Dev Tunnels with the given GitHub account, so that a later
	 * {@link share} can succeed. Resolves once the request is shown, without waiting for the user.
	 */
	requestSignIn(accountId: string): Promise<void>;
	/** Whether this window still asks its user to sign in after {@link requestSignIn}, or runs that sign-in. */
	isRequestingSignIn(): boolean;
}

/**
 * Recent session activity of one agent provider, counted from the host's
 * session registry. Contains only counts.
 */
export interface IAgentHostProviderSessionActivity {
	readonly provider: AgentProvider;
	/** Sessions created in the last 7 days. */
	readonly created7d: number;
	/** Sessions modified in the last day. */
	readonly active1d: number;
	/** Sessions modified in the last 7 days. */
	readonly active7d: number;
	/**
	 * Sessions modified in the last 7 days that discovery found in the provider's own history and that were not
	 * continued in VS Code. Continuing a session adopts it, so it then counts as a VS Code session.
	 */
	readonly external7d: number;
}

export interface IAgentHostManagementService {
	readonly _serviceBrand: undefined;
	/** Replaces parent-owned execution credentials through trusted local IPC; an empty list revokes them without client fallback. */
	setHostExecutionCredentials(credentials: readonly AuthenticateParams[]): Promise<void>;
	/** Opt-in Mission Control ingress; failures are explicit data so structured causes survive trusted local IPC. */
	configureMissionControl(options: IMissionControlOptions | undefined, withdrawingAccountId?: string): Promise<void | { readonly error: IConnectionDiagnosticError }>;
	sealMissionControlCredential(request: IMissionControlCredentialSealingRequest): Promise<string>;
	getMissionControlEnvironmentId(): Promise<string | undefined>;
	getMissionControlEnvironmentName(): Promise<string | undefined>;
	/** Fires with {@link getRemoteDeviceCount} when it changes. */
	readonly onDidChangeRemoteDeviceCount: Event<number>;
	/**
	 * The number of other devices connected through a GitHub environment or a Dev Tunnel. Clients that report the same
	 * machine count once. Clients do not announce leaving a GitHub environment, so one that has gone counts until its
	 * relay lane times out.
	 */
	getRemoteDeviceCount(): Promise<number>;
	/**
	 * Fires when a client of this computer's GitHub environment asks to share or stop sharing it through a Dev Tunnel,
	 * or to ask the user to sign in to Dev Tunnels for that.
	 * Every window receives it; the one whose {@link claimDevTunnelRequest} succeeds handles it and calls
	 * {@link completeDevTunnelRequest}.
	 */
	readonly onDidRequestDevTunnel: Event<IAgentHostDevTunnelRequest>;
	/** Resolves to `true` for the first window that claims the request, which then has to complete it. */
	claimDevTunnelRequest(id: string): Promise<boolean>;
	completeDevTunnelRequest(id: string, response: AgentHostDevTunnelResponse): Promise<void>;
	/** Reports the Dev Tunnel this computer is shared through next to its GitHub environment. */
	setDevTunnelStatus(status: IAgentHostDevTunnelStatus): Promise<void>;

	/**
	 * Local-only compatibility path for session fields not yet represented by
	 * AHP `createSession` (`model`, `agent`, and `importConversation`).
	 */
	createSessionWithExtensions(config: IAgentCreateSessionConfig): Promise<URI>;
	/**
	 * Local-only compatibility path for chat fields not yet represented by AHP
	 * `createChat` (`model`).
	 */
	createChatWithExtensions(session: URI, chat: URI, options: IAgentCreateChatRequestOptions): Promise<void>;
	/** Manages a provider's host CA through trusted local IPC after user consent, without creating a chat. */
	manageHostSandboxCertificate(provider: AgentProvider, operation: AgentSandboxCertificateOperation): Promise<void>;
	/** Lists a provider's command-sandbox host dependencies through trusted local IPC. Changes nothing. */
	checkSandboxRequirements(provider: AgentProvider): Promise<IAgentSandboxRequirementsReport>;
	/** Runs a provider's command sandbox for real through trusted local IPC to check its host dependencies. */
	verifySandboxRequirements(provider: AgentProvider): Promise<IAgentSandboxRequirementsVerification>;
	/** Installs the chat's sandbox CA through trusted local management IPC after user consent, preserving its advertised identity. */
	installSandboxCertificate(chat: string, scopeId: string): Promise<void>;
	rotateSandboxCertificate(chat: string, scopeId: string): Promise<void>;
	removeSandboxCertificate(chat: string, scopeId: string): Promise<void>;
	refreshSandboxCertificate(chat: string, scopeId: string): Promise<void>;
	createDetachedWorktree(session: URI, prompt: string): Promise<{ handle: string; worktree: URI }>;
	setDetachedWorktreeArchived(handle: string, archived: boolean): Promise<void>;
	claimDetachedWorktree(handle: string): Promise<void>;
	deleteDetachedWorktree(handle: string): Promise<void>;
	reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[]): Promise<void>;
	/** Local-only bridge for refreshing live Copilot sessions after Connector membership or authorization changes. */
	refreshCopilotConnectorSessions(forceConnectorName?: string): Promise<void>;
	/** Local-only bridge for Policy Helper failure and diagnostics, which stay off protocol state. */
	getPolicyHelperState(provider: AgentProvider, session: URI): Promise<IPolicyHelperState | undefined>;
	/** Local-only bridge to trigger a fresh Policy Helper evaluation for a live session. */
	recheckPolicyHelper(provider: AgentProvider, session: URI): Promise<IPolicyHelperState | undefined>;
	/**
	 * Whether shutting down now leaves no working chat interrupted, as the host continues all of them once it has
	 * started again. `turnIds` are the turns the client started and still considers running; each must have reached the
	 * host. `restart` tells whether the shutdown is followed by a start right away, e.g. to install an update.
	 */
	willResumeWorkingChatsAfterShutdown(turnIds: readonly string[], restart: boolean): Promise<boolean>;
	listAgentExtensions(session?: URI, chat?: URI): Promise<IAgentExtensionInventory>;
	setAgentExtensionEnabled(extensionId: string, enabled: boolean, session?: URI, chat?: URI): Promise<void>;
	/** Returns `undefined` while the provider registry is unsettled; the provider must publish a canvas change after it settles. */
	listSessionCanvases(session: URI, chat: URI): Promise<AgentCanvasDefinitionSnapshot>;
	/** Opens a canvas, or continues one that returned `consentRequired` with the user's answer. */
	openSessionCanvas(session: URI, request: IAgentCanvasOpenRequest, chat: URI, answer?: AgentCanvasOpenAnswer): Promise<AgentCanvasOpenResult>;
	closeSessionCanvas(session: URI, request: IAgentCanvasCloseRequest, chat: URI): Promise<void>;
	/** Local-only bridge for retrying the plugins a live chat's managed settings require. */
	retryManagedPlugins(provider: AgentProvider, session: URI, chat?: URI): Promise<readonly IAgentManagedPluginRetryEntry[]>;
	checkPluginUpdates(provider: AgentProvider, session: URI, chat?: URI): Promise<readonly IAgentPluginUpdateCheck[]>;
	updatePlugins(provider: AgentProvider, plugins?: readonly string[], session?: URI, chat?: URI): Promise<readonly IAgentPluginUpdateResult[]>;
	setPluginMarketplaceAutoUpdate(provider: AgentProvider, name: string, enabled: boolean): Promise<void>;
	/**
	 * Local-only bridge for the owning client process to report whether the
	 * machine is fully awake, rather than asleep or in a background maintenance wake.
	 */
	setSystemFullyAwake(fullyAwake: boolean): Promise<void>;
	/**
	 * Local-only bridge for the owning client process to report whether the network is online after a full wake, so
	 * scheduled work waits for it.
	 */
	setSystemNetworkOnline(online: boolean): Promise<void>;
	/**
	 * Local-only bridge for the owning client process to report that macOS changed which apps it trusts to control the
	 * computer through Accessibility.
	 */
	reportMacAccessibilityTrustChange(): Promise<void>;
	shutdown(options?: IAgentHostShutdownOptions): Promise<void>;
	getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo>;
	getManagedSettingsDiagnostics(): Promise<readonly IAgentHostManagedSettingsDiagnostics[]>;
	diagnosticsFetch(url: string): Promise<IAgentHostNetworkFetchResult>;
	getSessionStateFile(session: URI, chat?: URI): Promise<URI | undefined>;
	/**
	 * Local-only bridge for counting recent sessions per provider, including sessions created outside VS Code.
	 * Sessions created or active only before `since` are not counted.
	 */
	getSessionActivity(since?: number): Promise<readonly IAgentHostProviderSessionActivity[]>;
	collectDebugLogs(session: URI | undefined, kind: AgentHostDebugLogsArtifactKind, chat?: URI, progressToken?: string): Promise<IAgentHostDebugLogsArtifact>;
	cancelDebugLogs?(progressToken: string): Promise<void>;
	readDebugLogsChunk(resource: URI, position: number): Promise<IAgentHostDebugLogsChunk>;
	startWebSocketServer(): Promise<IAgentHostSocketInfo>;
	getInspectInfo(tryEnable: boolean): Promise<IAgentHostInspectInfo | undefined>;
}

// ---- Service interfaces -----------------------------------------------------

export const IAgentService = createDecorator<IAgentService>('agentService');

/**
 * Service contract for communicating with the agent host process. Methods here
 * are proxied across MessagePort via `ProxyChannel`.
 *
 * State is synchronized via the subscribe/unsubscribe/dispatchAction protocol.
 * Clients observe root state (agents, models) and session state via subscriptions,
 * and mutate state by dispatching actions (e.g. session/turnStarted, session/turnCancelled).
 */
/**
 * Host-side `createSession` input: the shared client config plus the capability of
 * the requesting connection. `legacyChatUris` is `true` when the requester cannot
 * address opaque chat URIs and `false` when it can; `undefined` lets the host
 * decide from the client that initiated the session.
 */
export interface IAgentServiceCreateSessionConfig extends IAgentCreateSessionConfig {
	readonly legacyChatUris: boolean | undefined;
}

export interface IAgentService {
	readonly artifactIntegrations?: IArtifactIntegrationAccess;
	/** Receives integrations that connected clients coordinate, so agents can use them alongside host integrations. */
	readonly artifactIntegrationClients?: IClientArtifactIntegrationRegistry;
	readonly _serviceBrand: undefined;

	/**
	 * Authenticate for a protected resource on the server.
	 * The {@link AuthenticateParams.resource} must match a resource from
	 * the agent's protectedResources in root state. Analogous to RFC 6750
	 * bearer token delivery.
	 */
	authenticate(params: AuthenticateParams, scope?: IAgentHostAuthenticationScope, clientId?: string): Promise<AuthenticateResult>;

	/**
	 * Applies a client's change to the host's model source registry, or rejects
	 * it through the action's `rejectionReason`. Absent on hosts that don't
	 * serve registered model sources.
	 */
	dispatchModelSourceAction?(action: ClientModelSourceAction, clientId: string, clientSeq: number, clientContext?: IAgentHostClientTelemetryContext): void;

	/** Stops counting a departed client as a contributor of its model sources, removing those it was the last contributor to under `contributingClient` retention. */
	removeClientModelSources?(clientId: string): void;
	getModelsForCredentials(provider: string, credentials: IAgentHostCredentialSource, token?: CancellationToken): Promise<readonly IAgentModelInfo[]>;

	/** List all available sessions from the Copilot CLI. */
	listSessions(): Promise<IAgentSessionMetadata[]>;

	/** Counts durable registry identities without provider metadata reads or presentation filtering. */
	getSessionCount(): Promise<number>;

	/** Counts recent sessions per provider from the registry, regardless of which external sessions are shown. */
	getSessionActivity?(since?: number): Promise<readonly IAgentHostProviderSessionActivity[]>;

	createSession(config: IAgentServiceCreateSessionConfig | undefined): Promise<URI>;
	/** Reads persisted exact-chat history without restoring its executable provider. */
	readSavedChat?(session: URI, chat?: URI): Promise<IAgentHostSavedChat>;
	/** Records a verified Copilot continuation and archives only safely covered saved chats. */
	completeSavedChatContinuation?(request: IAgentHostSavedChatContinuation): Promise<IAgentHostSavedChatContinuationResult>;
	/** Removes an Automation and returns exact backend session URIs deleted by this request. */
	deleteAutomation?(resource: string, deleteHistory: boolean, legacySessions?: readonly URI[], requestId?: string, precondition?: AutomationOperationPrecondition): Promise<readonly string[]>;
	acknowledgeAutomationDeletion?(requestId: string): Promise<void>;
	/** Permanently adopts an external session without sending a message, and resolves to the session's exact resource. */
	importSession?(session: URI, options?: IAgentImportSessionOptions): Promise<URI | void>;
	/** Removes a recorded artifact or reference, awaiting host metadata persistence, and resolves to the entry it removed, if any. */
	removeSessionArtifact?(session: URI, artifactId: string): Promise<ISessionArtifact | undefined>;
	/** Stops a chat's background work entry. Resolves false when it had already finished or is not tracked. */
	stopBackgroundWork?(chat: URI, id: string): Promise<boolean>;
	/** Serves connection channels, by scheme, over `subscribe`, `dispatchAction` and `unsubscribe`: each one to a single client connection, outside the replicated state. */
	readonly connectionChannels?: ReadonlyMap<string, IAgentHostConnectionChannelProvider>;
	/**
	 * Removes the multi-root workspace record (`_meta.multiRoot`) from every session, loaded or stored, whose record is
	 * one of `workspaceFiles` (host URI space), persists that and publishes it to every client. The sessions keep their
	 * working directories. Resolves to the sessions that were detached. Rejects when any of them could not be detached,
	 * after detaching the others; a failed session keeps its record, so detaching again retries it.
	 */
	detachSessionsFromWorkspace?(workspaceFiles: readonly URI[]): Promise<readonly URI[]>;
	/** Answers a chat's pending shell authentication prompt; `undefined` cancels it. Resolves false when it had already ended. */
	answerShellAuthentication?(chat: URI, requestId: string, answer: string | undefined): Promise<boolean>;
	/**
	 * Asks the Copilot agent's decision model for a client, with `credentials` or else the host's account. Rejects with
	 * an `AgentDecisionsUnavailableError` of kind `notEnabled` while client decisions are off or no enabled agent
	 * supports decisions.
	 */
	askDecisions?(request: IAgentDecisionsRequest, credentials: IAgentHostCredentialSource | undefined, token: CancellationToken): Promise<IAgentDecisionsResult>;
	/**
	 * Checks a `createModelResponse` call against its provider and model, and returns how to run it once its client
	 * subscribes. Synchronous, so the protocol server reserves the channel before it handles any later message. Called
	 * in the host process only.
	 *
	 * @throws {@link ProtocolError} with `ProviderNotFound`, `InvalidParams` or `PermissionDenied` when the call is refused.
	 */
	createModelResponse?(params: CreateModelResponseParams): IAgentModelResponseRun;
	manageHostSandboxCertificate?(provider: AgentProvider, operation: AgentSandboxCertificateOperation): Promise<void>;
	checkSandboxRequirements?(provider: AgentProvider): Promise<IAgentSandboxRequirementsReport>;
	verifySandboxRequirements?(provider: AgentProvider): Promise<IAgentSandboxRequirementsVerification>;
	installSandboxCertificate?(chat: string, scopeId: string): Promise<void>;
	rotateSandboxCertificate?(chat: string, scopeId: string): Promise<void>;
	removeSandboxCertificate?(chat: string, scopeId: string): Promise<void>;
	refreshSandboxCertificate?(chat: string, scopeId: string): Promise<void>;
	createDetachedWorktree?(session: URI, prompt: string): Promise<{ handle: string; worktree: URI }>;
	claimDetachedWorktree?(handle: string): Promise<void>;
	setDetachedWorktreeArchived?(handle: string, archived: boolean): Promise<void>;
	deleteDetachedWorktree?(handle: string): Promise<void>;
	reconcileDetachedWorktrees?(scope: string, activeHandles: readonly string[]): Promise<void>;
	refreshCopilotConnectorSessions?(forceConnectorName?: string): Promise<void>;
	setSessionMcpServerEnabled?(session: URI, id: string, enabled: boolean): Promise<void>;
	/** See {@link IAgentHostManagementService.willResumeWorkingChatsAfterShutdown}. */
	willResumeWorkingChatsAfterShutdown?(turnIds: readonly string[], restart: boolean): Promise<boolean>;
	listPluginInstallations?(provider: AgentProvider, session?: URI, chat?: URI): Promise<readonly IAgentPluginInstallation[]>;
	getPolicyHelperState?(provider: AgentProvider, session: URI): Promise<IPolicyHelperState | undefined>;
	recheckPolicyHelper?(provider: AgentProvider, session: URI): Promise<IPolicyHelperState | undefined>;
	uninstallPlugin?(provider: AgentProvider, request: IAgentPluginUninstallRequest, session?: URI, chat?: URI): Promise<void>;
	setPluginEnabled?(provider: AgentProvider, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI): Promise<void>;
	listAgentExtensions?(session?: URI, chat?: URI): Promise<IAgentExtensionInventory>;
	setAgentExtensionEnabled?(extensionId: string, enabled: boolean, session?: URI, chat?: URI): Promise<void>;
	/** Returns `undefined` while the provider registry is unsettled; the provider must publish a canvas change after it settles. */
	listSessionCanvases?(session: URI, chat: URI): Promise<AgentCanvasDefinitionSnapshot>;
	openSessionCanvas?(session: URI, request: IAgentCanvasOpenRequest, chat: URI, answer?: AgentCanvasOpenAnswer): Promise<AgentCanvasOpenResult>;
	closeSessionCanvas?(session: URI, request: IAgentCanvasCloseRequest, chat: URI): Promise<void>;
	installPlugin?(provider: AgentProvider, request: IAgentPluginInstallRequest, session?: URI, chat?: URI): Promise<void>;
	retryManagedPlugins?(provider: AgentProvider, session: URI, chat?: URI): Promise<readonly IAgentManagedPluginRetryEntry[]>;
	listPluginMarketplaces?(provider: AgentProvider, session?: URI, chat?: URI): Promise<readonly IAgentPluginMarketplace[]>;
	addPluginMarketplace?(provider: AgentProvider, session: URI | undefined, source: string, chat?: URI): Promise<IAgentPluginMarketplace>;
	browsePluginMarketplace?(provider: AgentProvider, session: URI | undefined, name: string, chat?: URI): Promise<readonly IAgentPluginMarketplaceItem[]>;
	removePluginMarketplace?(provider: AgentProvider, session: URI, name: string, force?: boolean, chat?: URI): Promise<IAgentPluginMarketplaceRemoveResult>;
	refreshPluginMarketplaces?(provider: AgentProvider, session: URI, name?: string, chat?: URI): Promise<readonly IAgentPluginMarketplaceRefreshResult[]>;
	checkPluginUpdates?(provider: AgentProvider, session: URI, chat?: URI): Promise<readonly IAgentPluginUpdateCheck[]>;
	updatePlugins?(provider: AgentProvider, plugins?: readonly string[], session?: URI, chat?: URI): Promise<readonly IAgentPluginUpdateResult[]>;
	setPluginMarketplaceAutoUpdate?(provider: AgentProvider, name: string, enabled: boolean): Promise<void>;
	searchCustomizationMarketplace?(provider: AgentProvider, session: URI, request: IAgentCustomizationMarketplaceSearchRequest): Promise<IAgentCustomizationMarketplaceSearchResult>;
	listCustomizationInstallations?(provider: AgentProvider, session: URI): Promise<readonly IAgentCustomizationInstallation[]>;
	prepareCustomizationInstallation?(provider: AgentProvider, session: URI, request: IAgentCustomizationInstallationRequest | { readonly installationId: string }): Promise<IAgentCustomizationInstallationPreparation>;
	applyCustomizationInstallation?(provider: AgentProvider, request: IAgentCustomizationInstallationApplyRequest): Promise<IAgentCustomizationInstallationApplyResult | undefined>;
	recoverCustomizationInstallations?(provider: AgentProvider, session: URI): Promise<readonly IAgentCustomizationInstallation[]>;
	addMcpServerConfiguration?(provider: AgentProvider, name: string, config: IMcpServerConfiguration): Promise<void>;

	/**
	 * Create an additional chat within an existing session. Spins up the
	 * backing chat in the harness (sharing the session's session) and
	 * registers the chat in the session's catalog so subscribers observe a
	 * `session/chatAdded` action. The `chat` URI is the client-chosen channel.
	 */
	createChat(session: URI, chat: URI, options?: IAgentCreateChatRequestOptions, credentials?: IAgentHostCredentialSource, initialMessageContext?: IAgentCreateChatInitialMessageContext): Promise<void>;

	/**
	 * Applies `workspace` to `chat`, a peer chat that `session` owns and that has not started a turn: prepares the
	 * folder, worktree or scratch folder as {@link createChat} does for a requested workspace, then rebinds the chat's
	 * backing to it. Throws, leaving the chat unchanged, for the default chat, a forked, side or spawned chat, a chat
	 * with a turn or pending message, or a provider that can't give a chat its own working directory.
	 */
	setChatWorkspace(session: URI, chat: URI, workspace: IAgentCreateChatWorkspace, credentials?: IAgentHostCredentialSource): Promise<void>;

	/** Dispose an additional chat created via {@link createChat}. */
	disposeChat(session: URI, chat: URI): Promise<void>;

	/**
	 * Moves a chat that `session` owns (AHP `moveChat`): within `session`, into another existing session with its
	 * descendants, or into a new session. Resolves to the chat's owner afterwards. Throws
	 * `AgentChatMoveRefusedError` without changing anything when the move is refused.
	 */
	moveChat(session: URI, chat: URI, destination: AgentChatMoveDestination): Promise<URI>;

	/**
	 * Moves a session whose only chat is its default chat (with that chat's descendants) under `destination`, placed
	 * after `after` (`undefined`: first), VS Code-internal (Block 4). The chat becomes a peer of `destination` and
	 * `session` ends. Resolves to `destination`. Throws `AgentChatMoveRefusedError` without changing anything when the
	 * move is refused.
	 */
	moveSession(session: URI, destination: URI, after: URI | undefined): Promise<URI>;

	/** Resolve the dynamic configuration schema for creating a session. */
	resolveSessionConfig(params: IAgentResolveSessionConfigParams): Promise<ResolveSessionConfigResult>;

	/** Return dynamic completions for a session configuration property. */
	sessionConfigCompletions(params: IAgentSessionConfigCompletionsParams): Promise<SessionConfigCompletionsResult>;

	/**
	 * Return completion items for a partially-typed input (e.g. an `@`-mention
	 * inside a user message the user is composing). Delegates to a pluggable
	 * set of {@link IAgentHostCompletionItemProvider}s registered with the
	 * agent host. `params.channel` is the chat URI (`ahp-chat:`) the user is
	 * composing in; a session URI is also accepted from older clients to mean
	 * that session's default chat.
	 *
	 * Note: this method does not accept a {@link CancellationToken} because
	 * `CancellationToken`s do not round-trip through the IPC boundary today
	 * (the deserialised value lacks the prototype methods used by
	 * subscribers). Callers that need cancellation should race the returned
	 * promise on their own side.
	 */
	completions(params: CompletionsParams): Promise<CompletionsResult>;

	/**
	 * Returns the set of characters that, when typed in a {@link UserMessage}
	 * input, SHOULD cause the client to issue a `completions` request.
	 * Aggregated from every registered {@link IAgentHostCompletionItemProvider}.
	 */
	getCompletionTriggerCharacters(): Promise<readonly string[]>;

	/** Dispose a session in the agent host, freeing SDK resources. */
	disposeSession(session: URI): Promise<void>;

	/**
	 * Create a terminal requested by a protocol client. Terminals created by
	 * VS Code clients (per `clientType`) receive VS Code's terminal identity
	 * (`TERM_PROGRAM`).
	 */
	createTerminal(params: CreateTerminalParams, clientType?: AgentHostClientType): Promise<void>;

	/** Dispose a terminal and kill its process if still running. */
	disposeTerminal(terminal: URI): Promise<void>;

	invokeChangesetOperation(params: InvokeChangesetOperationParams, credentials?: IAgentHostCredentialSource): Promise<InvokeChangesetOperationResult>;

	/**
	 * Routes a request received on an `mcp://` AHP side channel to the
	 * MCP server implementation owned by the appropriate agent. The
	 * channel URI shape is `mcp://<providerId>/<chatUri>/<serverName>`
	 * (the latter two segments URL-encoded), where `chatUri` is the concrete
	 * `ahp-chat://` URI, matching the
	 * {@link McpServerCustomization.channel | channel} the agent host
	 * advertises while the server is in
	 * {@link McpServerStatus.Ready | `Ready`}.
	 *
	 * `method` is the raw MCP JSON-RPC method (e.g. `tools/list`,
	 * `tools/call`, `resources/read`); `params` are the JSON-RPC params
	 * (still carrying the routing envelope's `channel` field, which the
	 * agent may ignore). Rejects with an `Error` whose message begins
	 * with `Method not found` when the channel is unknown or the agent
	 * doesn't recognise the method — the protocol server translates that
	 * into a JSON-RPC `-32601`.
	 */
	handleMcpRequest(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown>;
	subscribeMcpServerLogs(session: URI, serverName: string, level: OtlpLogLevelName, onRecords: (records: readonly IOtlpLogRecord[]) => void): IDisposable;

	/**
	 * Aggregated stream of MCP notifications across every agent. The
	 * protocol server subscribes once and broadcasts each notification as
	 * a JSON-RPC notification to all connected clients (the routing
	 * envelope's `channel` field is sufficient for client-side dispatch,
	 * so no per-subscription fanout is required).
	 */
	readonly onMcpNotification: Event<IMcpNotification>;

	/** Gracefully shut down all sessions and the underlying client. */
	shutdown(options?: IAgentHostShutdownOptions): Promise<void>;

	/**
	 * Host-level network context for diagnostics — agent host version, OS/arch,
	 * account, proxy settings/env, and the endpoints worth probing (which
	 * callers probe via {@link diagnosticsFetch}, plus any additional URLs).
	 */
	getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo>;

	/** Resolve managed settings through each provider's native SDK/runtime implementation. */
	getManagedSettingsDiagnostics(): Promise<readonly IAgentHostManagedSettingsDiagnostics[]>;

	/**
	 * Probe connectivity from the agent host process to a single `url`,
	 * resolving the proxy and timing DNS + reachability. Used by the "Network
	 * Diagnostics" developer command.
	 */
	diagnosticsFetch(url: string): Promise<IAgentHostNetworkFetchResult>;

	getSessionStateFile?(session: URI, chat?: URI): Promise<URI | undefined>;
	/** Resolve the owning provider's exact plan artifact without granting access to its directory. */
	getSessionPlanFile?(session: URI, chat: URI): URI | undefined;

	collectDebugLogs?(session: URI | undefined, kind: AgentHostDebugLogsArtifactKind, chat?: URI, progressToken?: string): Promise<IAgentHostDebugLogsArtifact>;
	cancelDebugLogs?(progressToken: string): Promise<void>;

	readDebugLogsChunk?(resource: URI, position: number): Promise<IAgentHostDebugLogsChunk>;

	// ---- Protocol methods (sessions process protocol) ----------------------

	/**
	 * Subscribe to state at the given URI. Returns a snapshot of the current
	 * state and the serverSeq at snapshot time. Subsequent actions for this
	 * resource arrive via {@link onDidAction}. Registers `clientId` against
	 * the resource so the server-side refcount knows who is watching, so the
	 * caller does not need to invoke {@link addSubscriber} separately. Pair
	 * with {@link unsubscribe} when the subscription is released. When
	 * provided, `isActive` is checked before registering the subscriber so a
	 * request cancelled during asynchronous resolution cannot pin the resource.
	 * Callers must distinguish lost subscription ownership from a missing resource.
	 */
	subscribe(resource: URI, clientId: string, isActive?: () => boolean, credentials?: IAgentHostCredentialSource, telemetryContext?: IAgentHostSessionSubscribeTelemetryContext): Promise<Snapshot>;

	/** Reads current resident state without restoring it or changing subscription ownership. */
	getSnapshot(resource: string): Snapshot | undefined;

	/**
	 * Counterpart to {@link subscribe}. Drops `clientId` from the refcount
	 * for `resource`; when the last subscriber is removed, idle session state
	 * for `resource` may be evicted from the server.
	 */
	unsubscribe(resource: URI, clientId: string): void;

	/**
	 * Register `clientId` against `resource` without going through
	 * {@link subscribe}. Only needed by callers that hand out snapshots
	 * synchronously (e.g. the JSON-RPC handshake serving `initialSubscriptions`
	 * out of the in-memory state cache); regular subscribers should call
	 * {@link subscribe} instead. Counterpart cleanup is {@link unsubscribe}.
	 */
	addSubscriber(resource: URI, clientId: string): void;

	/**
	 * Fires when the server applies an action to subscribable state.
	 * Clients use this alongside {@link subscribe} to keep their local
	 * state in sync.
	 */
	readonly onDidAction: Event<ProtocolActionEnvelope>;

	/**
	 * Fires when the server broadcasts an ephemeral notification
	 * (e.g. sessionAdded, sessionRemoved).
	 */
	readonly onDidNotification: Event<INotification>;

	readonly automationCapabilities: AutomationCapabilities | undefined;
	/** Whether scheduled chats can target an existing chat. */
	readonly automationsSupportExistingConversation?: boolean;
	/** Whether chats of one session may use different agents (the `multipleChatProviders.enabled` host setting). */
	readonly multipleChatProvidersEnabled?: boolean;
	/** Turns the `multipleChatProviders.enabled` host setting on, as a client mirroring it would. */
	enableMultipleChatProviders?(): void;
	listAutomationTriggerDefinitions(params: ListAutomationTriggerDefinitionsParams): Promise<ListAutomationTriggerDefinitionsResult>;
	runAutomation(params: RunAutomationParams, precondition?: AutomationOperationPrecondition): Promise<RunAutomationResult>;
	fetchAutomationRuns(params: FetchAutomationRunsParams): Promise<FetchAutomationRunsResult>;

	/**
	 * Dispatch a client-originated action to the server. The server applies
	 * it to state, triggers side effects, and echoes it back via
	 * {@link onDidAction} with the client's origin for reconciliation.
	 *
	 * `channel` is the protocol URI string identifying the channel the action
	 * targets (a session URI for session actions, terminal URI for terminal
	 * actions, or {@link ROOT_STATE_URI} for root actions). Strings are used
	 * rather than {@link URI} objects so that authority-less scheme URIs
	 * like `ahp-root://` survive the wire format without normalization.
	 * Queued dispatches return a promise that settles after application or rejection.
	 * `automationPrecondition` applies to Automation update and removal actions.
	 */
	dispatchAction(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | IRootConfigChangedAction | ClientAutomationAction | ClientAutomationRunAction, clientId: string, clientSeq: number, clientContext?: IAgentHostClientTelemetryContext, credentials?: IAgentHostCredentialSource, automationPrecondition?: AutomationOperationPrecondition): void | Promise<void>;

	/**
	 * List the contents of a directory on the agent host's filesystem.
	 * Used by the client to drive a remote folder picker before session creation.
	 */
	resourceList(uri: URI): Promise<ResourceListResult>;

	/** Estimates reclaimable allocation using the host-wide scan budget; an idle session enables persistent caching. */
	measureWorktreeDiskUsage(root: URI, token: CancellationToken, session?: URI): Promise<number | undefined>;

	/** Reports background removal state, optionally retrying cleanup of an archived session. */
	sessionWorktreeCleanup?(session: URI, retry: boolean, force?: boolean): Promise<IAgentHostWorktreeCleanupStatus | undefined>;
	prepareSessionWorktreeCleanup?(session: URI): Promise<void>;
	listManagedWorktrees?(repositories: readonly URI[]): Promise<IAgentHostManagedWorktree[]>;
	cleanupManagedWorktree?(repository: URI, worktree: URI, branch: string, force?: boolean): Promise<void>;

	/**
	 * Read stored content by URI from the agent host (e.g. file edit snapshots,
	 * or reading files from the remote filesystem).
	 */
	resourceRead(uri: URI, encoding?: ContentEncoding): Promise<ResourceReadResult>;

	/**
	 * Write content to a file on the agent host's filesystem.
	 * Used for undo/redo operations on file edits.
	 */
	resourceWrite(params: ResourceWriteParams): Promise<ResourceWriteResult>;

	resourceCopy(params: ResourceCopyParams): Promise<ResourceCopyResult>;

	resourceDelete(params: ResourceDeleteParams): Promise<ResourceDeleteResult>;

	resourceMove(params: ResourceMoveParams): Promise<ResourceMoveResult>;

	/** Resolve a resource (stat + realpath). */
	resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult>;

	/** Create a directory (`mkdir -p` semantics). */
	resourceMkdir(params: ResourceMkdirParams): Promise<ResourceMkdirResult>;

	/**
	 * Create a resource watcher on the agent host's filesystem. Returns the
	 * `ahp-resource-watch:/<id>` channel URI the caller subscribes to in
	 * order to receive `resourceWatch/changed` events. The watcher is
	 * tied to the subscriber refcount on that channel — the implementation
	 * MUST hold the underlying file-system watcher for a short grace
	 * period after the last unsubscribe so reconnects don't drop events.
	 */
	createResourceWatch(params: CreateResourceWatchParams): Promise<CreateResourceWatchResult>;

	/**
	 * Starts a search on the `ahp-search:` channel of `params`, which only `clientId` can then open by subscribing
	 * to it. Throws a `ProtocolError` when the query is not valid or the channel is in use.
	 */
	createSearch(params: CreateSearchParams, clientId: string): void;

	/**
	 * Notify the agent service that a client subscribed to the given
	 * `ahp-resource-watch:` channel so the per-watch refcount is bumped
	 * (and the underlying {@link IFileService} watcher attached on the
	 * first subscriber). Returns the decoded watch descriptor when the
	 * channel parses successfully and the watcher is live; returns
	 * `undefined` for unknown channels so the caller can surface a
	 * not-found error.
	 */
	onResourceWatchSubscribed(channel: string): ResourceWatchState | undefined;

	/**
	 * Counterpart to {@link onResourceWatchSubscribed}. Decrements the
	 * per-watch refcount; on the last drop the watcher is held for a
	 * short grace period before disposal.
	 */
	onResourceWatchUnsubscribed(channel: string): boolean;
}

/**
 * Runs in the host's Automation mutation queue just before an operation on an existing Automation is applied, with
 * the Automation as it is then and the sessions the operation would delete. Throwing rejects the operation.
 */
export type AutomationOperationPrecondition = (automation: AutomationEntry, deletedSessions: readonly string[]) => void | Promise<void>;

/** Options for {@link IAgentService.importSession}. Whether to reload a loaded chat is the host's decision. */
export type IAgentImportSessionOptions = Pick<IAgentImportChatOptions, 'takeOver'>;

/** A `createModelResponse` request; the connection chooses its channel. */
export type IAgentModelResponseParams = Omit<CreateModelResponseParams, 'channel'>;

/** A validated model response (see {@link IAgentService.createModelResponse}). */
export interface IAgentModelResponseRun {
	/**
	 * Runs the model call, streaming its output through `onAction`, and resolves with the completed lifecycle.
	 * Rejects with the failure the host reports in the failed lifecycle. Cancelling `token` stops the call.
	 */
	run(onAction: (action: AgentModelResponseOutputAction) => void, token: CancellationToken): Promise<ModelResponseCompletedLifecycleState>;
}

/**
 * Consumer-facing connection to an agent host. Session handlers, terminal
 * contributions, and other features program against this interface.
 *
 * Implementations wrap an {@link IAgentService} and layer subscription
 * management and optimistic write-ahead on top.
 */
export interface IAgentConnection extends Partial<IAgentHostCustomizationManagementService>, Partial<IAgentHostCatalogManagementService> {
	/** Changes only the session decision, even if the server's inherited decisions have not loaded. */
	setSessionMcpServerEnabled?(session: URI, id: string, enabled: boolean): Promise<void>;
	readonly onDidReceiveOtlpLogs?: Event<OtlpExportLogsParams>;
	subscribeStateless?(resource: URI): Promise<void>;
	unsubscribe?(resource: URI): void;
	/**
	 * Subscribes to a connection channel: one the host serves to this connection alone, such as an `ahp-search:`
	 * channel, or an implementation-defined `x-` scheme listed in `InitializeResult._meta['vscode.customChannels']`.
	 */
	subscribeConnectionChannel?(channel: string): IAgentHostConnectionChannelSubscription;
	/**
	 * Starts a search on the host's `channel` (an `ahp-search:` URI), which the caller then serves through
	 * {@link subscribeConnectionChannel}. Only call it when `InitializeResult.search` lists the query's target kinds.
	 */
	createSearch?(params: CreateSearchParams): Promise<CreateSearchResult>;

	/** Optional provider-owned management APIs; unsupported hosts remain read-only. */
	setPluginEnabled?(provider: AgentProvider, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI): Promise<void>;
	listPluginInstallations?(provider: AgentProvider, session?: URI, chat?: URI): Promise<readonly IAgentPluginInstallation[]>;
	/** Opens a private, non-resumable stream in the connected host's network. */
	openTcpConnection?(target: { host: string; port: number }): Promise<IAgentHostTcpConnection>;
	/**
	 * Runs one model call outside any chat (AHP `createModelResponse`) and resolves with the response's final state.
	 * Only name a model whose `modelResponses` the host advertises. `onDidChange` receives each state as the response
	 * streams. Cancelling `token` unsubscribes, which cancels the call. Rejects when the host refuses the call, or when
	 * the connection is lost before the response finishes: a model response never survives its connection.
	 */
	createModelResponse?(params: IAgentModelResponseParams, token: CancellationToken, onDidChange?: (state: ModelResponseState) => void): Promise<ModelResponseState>;

	readonly connectionAvailable?: IObservable<boolean>;
	readonly artifactIntegrationTransport?: IArtifactIntegrationTransport;
	dispatchBackgroundChatAction?(chat: string, action: ArtifactChatAction): Promise<void>;
	/**
	 * Offers integrations this client coordinates to the host. A fresh server is created for each connection
	 * and disposed when that connection ends, so the host's subscriptions never outlive it. Disposal withdraws the offer.
	 */
	serveArtifactIntegrations?(createServer: () => IArtifactIntegrationTransport & IDisposable, integrations: IObservable<readonly ArtifactIntegrationDescriptor[]>): IDisposable;

	/** Available for capable hosts, including while reconnecting; absent after permanent disconnection. */
	readonly devContainerService?: IDevContainerAgentHostMainService;
	readonly clientId: string;
	/** Client-owned connection classification, independent of host identities and provider names. */
	readonly clientConnectionKind?: AgentHostClientConnectionKind;
	readonly resourceUris: IAgentHostResourceUriMapper;

	// ---- State subscriptions ------------------------------------------------
	readonly rootState: IAgentSubscription<RootState>;
	/**
	 * Acquire a refcounted subscription to `resource`. `owner` names the
	 * caller holding the reference so inspection surfaces can attribute who
	 * is retaining a subscription; use a stable identifier such as the
	 * acquiring class name.
	 */
	getSubscription<T extends StateComponents>(kind: T, resource: URI, owner: string): IReference<IAgentSubscription<ComponentToState[T]>>;
	getSubscriptionUnmanaged<T extends StateComponents>(kind: T, resource: URI): IAgentSubscription<ComponentToState[T]> | undefined;
	/** Loads the preceding page into the subscribed chat using its host-issued cursor. */
	fetchTurns?(chat: URI, cursor: string): Promise<void>;

	/**
	 * Returns the in-flight `createSession` Promise for `resource`, or `undefined` if no create is pending. Callers
	 * that need to gate work on a racing eager `createSession` (e.g. before deciding whether to fall through to a
	 * duplicate create) should await this first.
	 */
	getInflightSessionCreate(resource: URI): Promise<unknown> | undefined;

	/**
	 * Read-only descriptors of every active resource subscription on this
	 * connection, for inspection/debug surfaces. Excludes the always-live
	 * {@link rootState}.
	 */
	getActiveSubscriptions(): readonly IActiveSubscriptionInfo[];

	// ---- Action dispatch ----------------------------------------------------
	/**
	 * Dispatch a client-originated action. `channel` is the protocol URI
	 * string identifying the channel the action targets (a session URI for
	 * session actions, terminal URI for terminal actions, or
	 * `ROOT_STATE_URI` for root actions). Strings are used rather
	 * than {@link URI} objects so authority-less scheme URIs like
	 * `ahp-root://` survive the wire format without normalization.
	 */
	dispatch(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction): void;

	/** Wait for the authoritative action echo, including any rejection, or cancellation; the caller must hold the subscription until settlement. */
	dispatchConfirmed<T>(channel: string, subscription: IAgentSubscription<T>, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction, token: CancellationToken): Promise<ActionEnvelope>;

	// ---- Events (connection-level) ------------------------------------------
	readonly onDidNotification: Event<INotification>;
	readonly onDidAction: Event<ActionEnvelope>;
	/**
	 * Fires when the host forwards an MCP server notification (e.g.
	 * `notifications/tools/list_changed`) over the `mcp://` side channel.
	 * The `channel` field on the notification routes the payload to the
	 * matching {@link McpServerCustomization}.
	 */
	readonly onMcpNotification: Event<IMcpNotification>;

	// ---- MCP side-channel ---------------------------------------------------
	/**
	 * Send a request on an `mcp://` AHP side channel. `channel` is the
	 * `mcp://` URI advertised by the matching {@link McpServerCustomization}
	 * (only available while the server is `ready`). `method` is the raw MCP
	 * JSON-RPC method (e.g. `tools/call`, `resources/read`,
	 * `sampling/createMessage`); `params` are the JSON-RPC params (the
	 * connection adds the routing envelope's `channel` field automatically).
	 *
	 * Rejects with an `Error` whose message begins with `Method not found`
	 * when the channel is unknown or the host doesn't recognise the method.
	 */
	handleMcpRequest(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown>;

	// ---- Session lifecycle --------------------------------------------------
	/** Requires the saved-chat capability advertised by the local native host. */
	readSavedChat?(session: URI, chat?: URI): Promise<IAgentHostSavedChat>;
	/** Requires the local native host's saved-chat continuation capability. */
	completeSavedChatContinuation?(request: IAgentHostSavedChatContinuation): Promise<IAgentHostSavedChatContinuationResult>;
	/** Best-effort renderer diagnostics; supported only by hosts advertising the OTel timing capability. */
	reportFirstResponse?(diagnostic: IAgentHostFirstResponseDiagnostic): Promise<void>;
	reportUserInteraction?(timing: IChatUserInteractionTiming): Promise<void>;
	/** Registers a connection-scoped handler that supplies MCP authentication without prompting. */
	registerMcpAuthenticationHandler?(handler: (request: IAgentHostMcpAuthenticationRequest) => Promise<boolean>): IDisposable;
	/** Registers a source of the folders this client recently used on this connection's host, in client space. */
	registerRecentFoldersProvider?(provider: () => readonly URI[]): IDisposable;
	/**
	 * Sends `params` to the host. For a model source target, also pass `modelSource`: this client's own registration of
	 * that source. It isn't sent; through a relay, the credential is sealed to it, so a relay that changes the
	 * registration on its way to the host can't redirect the credential.
	 */
	authenticate(params: AuthenticateParams, modelSource?: IAgentHostModelSourceRegistration): Promise<AuthenticateResult>;
	/**
	 * Whether {@link authenticate} can send model source credentials, such as BYOK API keys, over this connection. Check
	 * it before registering model sources with the host, and again when {@link rootState} changes: it's always true over
	 * a direct connection, but over a relay only once the host advertises a key to seal them to that this client has
	 * verified with Mission Control. Absent means only over a direct connection.
	 */
	canSendModelSourceCredentials?(): boolean;
	listSessions(): Promise<IAgentSessionMetadata[]>;
	createSession(config?: IAgentCreateSessionConfig): Promise<URI>;
	/** Requires the Automation history capability; returns exact backend session URIs deleted by this request. */
	deleteAutomation?(resource: string, deleteHistory: boolean, legacySessions?: readonly URI[], requestId?: string): Promise<readonly string[]>;
	acknowledgeAutomationDeletion?(requestId: string): Promise<void>;
	/**
	 * Requires the VS Code session import capability advertised by initialize. Resolves to the imported session's
	 * exact resource as the host advertises it, which can differ from `session`; hosts that don't report it resolve to
	 * nothing.
	 */
	importSession?(session: URI, options?: IAgentImportSessionOptions): Promise<URI | void>;
	/**
	 * Moves a session whose only chat is its default chat under `destination` (placed after `after`, `undefined`:
	 * first) and resolves to `destination`. Rejects with `AgentHostSessionMoveUnsupportedError`, without a request,
	 * when the host doesn't advertise `vscode.sessionMove`.
	 */
	moveSession(session: URI, destination: URI, after: URI | undefined): Promise<URI>;
	/**
	 * Moves `chat` (AHP `moveChat`) within its session, into another session, or into a new session, and resolves to
	 * its owning session after the move. A host refusal rejects with a `ProtocolError` whose `data.reason` is an
	 * `AgentChatMoveRefusal`.
	 */
	moveChat(chat: URI, destination: AgentChatMoveDestination): Promise<URI>;
	/** Requires the VS Code artifact removal capability advertised by initialize. */
	removeSessionArtifact?(session: URI, artifactId: string): Promise<void>;
	/** Only for background work whose `_meta` the host marked stoppable. Resolves false when it had already finished. */
	stopBackgroundWork?(chat: URI, id: string): Promise<boolean>;
	/**
	 * Detaches every session, loaded or stored, that records one of `workspaceFiles` (host URI space) as its multi-root
	 * workspace, and resolves to those sessions. Rejects when any could not be detached, after detaching the others. A
	 * host without `vscode/detachSessionsFromWorkspace` rejects with method-not-found: callers treat that as no session
	 * detached.
	 */
	detachSessionsFromWorkspace?(workspaceFiles: readonly URI[]): Promise<readonly URI[]>;
	/** Only for shell authentication prompts. `undefined` cancels the prompt. Resolves false when it had already ended. */
	answerShellAuthentication?(chat: URI, requestId: string, answer: string | undefined): Promise<boolean>;
	/**
	 * Asks the host's decision model one-off questions. Rejects without a request with an
	 * `AgentDecisionsUnavailableError` of kind `notEnabled` when the host doesn't advertise decisions to this connection,
	 * and otherwise with the host's typed failure (see `agentDecisionErrorData`).
	 */
	askDecisions?(request: IAgentDecisionsRequest, token: CancellationToken): Promise<IAgentDecisionsResult>;
	/** Whether this connection can install through trusted local management or an advertised remote capability. */
	readonly sandboxCertificateInstallationSupported?: IObservable<boolean>;
	/** Requires installation support and explicit user consent. The advertised chat identity must not be URI-normalized. */
	installSandboxCertificate?(chat: string, scopeId: string): Promise<void>;
	readonly sandboxCertificateRotationSupported?: IObservable<boolean>;
	/** Replaces the stored CA and establishes OS trust, after explicit user consent. */
	rotateSandboxCertificate?(chat: string, scopeId: string): Promise<void>;
	readonly sandboxCertificateRemovalSupported?: IObservable<boolean>;
	/** Removes OS trust only, after explicit user consent. */
	removeSandboxCertificate?(chat: string, scopeId: string): Promise<void>;
	readonly sandboxCertificateRefreshSupported?: IObservable<boolean>;
	/** Checks fresh status on this host and publishes it without changing certificate trust. */
	refreshSandboxCertificate?(chat: string, scopeId: string): Promise<void>;
	/** Whether this connection can check and verify the command sandbox's host dependencies. */
	readonly sandboxRequirementsSupported?: IObservable<boolean>;
	/** Lists a provider's command-sandbox host dependencies on this connection's host. Changes nothing. */
	checkSandboxRequirements?(provider: AgentProvider): Promise<IAgentSandboxRequirementsReport>;
	/** Runs a provider's command sandbox for real on this connection's host to check its dependencies. */
	verifySandboxRequirements?(provider: AgentProvider): Promise<IAgentSandboxRequirementsVerification>;
	/** Whether this connection's host can restart itself for this client. */
	readonly agentHostRestartSupported?: IObservable<boolean>;
	/** Asks this connection's host to shut down and be started again by its launcher. The connection then reconnects. */
	requestAgentHostRestart?(): Promise<void>;
	/** Refresh a held subscription through the standard subscribe request, preserving pending actions. */
	refreshSubscription?(resource: URI): Promise<void>;
	createDetachedWorktree?(session: URI, prompt: string): Promise<{ handle: string; worktree: URI }>;
	claimDetachedWorktree?(handle: string): Promise<void>;
	setDetachedWorktreeArchived?(handle: string, archived: boolean): Promise<void>;
	deleteDetachedWorktree?(handle: string): Promise<void>;
	reconcileDetachedWorktrees?(scope: string, activeHandles: readonly string[]): Promise<void>;
	listAgentExtensions?(session?: URI, chat?: URI): Promise<IAgentExtensionInventory>;
	setAgentExtensionEnabled?(extensionId: string, enabled: boolean, session?: URI, chat?: URI): Promise<void>;
	/** Returns `undefined` while the provider registry is unsettled; the host later publishes a canvas change after it settles. */
	listSessionCanvases?(session: URI, chat: URI): Promise<AgentCanvasDefinitionSnapshot>;
	openSessionCanvas?(session: URI, request: IAgentCanvasOpenRequest, chat: URI, answer?: AgentCanvasOpenAnswer): Promise<AgentCanvasOpenResult>;
	/** Local-only: closes a canvas the chat presents, which notifies its canvas provider. */
	closeSessionCanvas?(session: URI, request: IAgentCanvasCloseRequest, chat: URI): Promise<void>;
	resolveSessionConfig(params: IAgentResolveSessionConfigParams): Promise<ResolveSessionConfigResult>;
	sessionConfigCompletions(params: IAgentSessionConfigCompletionsParams): Promise<SessionConfigCompletionsResult>;
	/** Return input completion items for `chat`, the chat (`ahp-chat:`) the user is composing in. */
	completions(chat: URI, params: Omit<CompletionsParams, 'channel'>): Promise<CompletionsResult>;
	listAutomationTriggerDefinitions(params: ListAutomationTriggerDefinitionsParams): Promise<ListAutomationTriggerDefinitionsResult>;
	runAutomation(params: RunAutomationParams): Promise<RunAutomationResult>;
	fetchAutomationRuns(params: FetchAutomationRunsParams): Promise<FetchAutomationRunsResult>;

	/**
	 * Trigger characters announced by the connected agent host that should
	 * cause the client to issue a `completions` request when typed in a
	 * user-message input. Resolves once on first request and is cached.
	 */
	getCompletionTriggerCharacters(): Promise<readonly string[]>;

	/**
	 * The host's `initialize` handshake result, exposed observably so callers
	 * can derive advertised capabilities (e.g. {@link InitializeResult.terminalCommandPrefix},
	 * {@link InitializeResult.completionTriggerCharacters}). `undefined` until
	 * the handshake completes.
	 */
	readonly initializeResult: IObservable<InitializeResult | undefined>;
	disposeSession(session: URI): Promise<void>;

	/**
	 * Host-level network context for diagnostics (version, OS/arch, account,
	 * proxy settings/env, endpoints). Runs on the agent host process (local or
	 * remote), so the result reflects the environment the Copilot SDK actually
	 * runs in.
	 */
	getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo>;

	/** Resolve managed settings through each provider's native SDK/runtime implementation. */
	getManagedSettingsDiagnostics(): Promise<readonly IAgentHostManagedSettingsDiagnostics[]>;

	/**
	 * Probe connectivity from the agent host to a single `url`. Runs on the
	 * agent host process (local or remote), so the result reflects the
	 * environment the Copilot SDK actually runs in.
	 */
	diagnosticsFetch(url: string): Promise<IAgentHostNetworkFetchResult>;

	getSessionStateFile(session: URI, chat?: URI): Promise<URI | undefined>;

	collectDebugLogs(session: URI | undefined, kind: AgentHostDebugLogsArtifactKind, chat?: URI, progressToken?: string): Promise<IAgentHostDebugLogsArtifact>;
	cancelDebugLogs?(progressToken: string): Promise<void>;

	/**
	 * Read one bounded slice of an artifact previously returned by
	 * {@link collectDebugLogs}. Only artifacts this host produced are readable.
	 */
	readDebugLogsChunk(resource: URI, position: number): Promise<IAgentHostDebugLogsChunk>;

	/**
	 * Create an additional peer chat inside an existing session. `chat` is a
	 * client-chosen chat URI (see {@link buildChatUri}). The host adds the
	 * chat to the session's catalog and publishes `session/chatAdded`.
	 */
	createChat(session: URI, chat: URI, options?: IAgentCreateChatRequestOptions, initialMessageContext?: IAgentCreateChatInitialMessageContext): Promise<void>;
	/**
	 * Applies `workspace` to an existing peer chat that has not started a turn
	 * (VS Code extension request `vscode/setChatWorkspace`): the host prepares
	 * the folder, worktree or scratch folder and rebinds the chat to it. Rejects
	 * without a request when the host doesn't advertise `vscode.createChatWorkspace`.
	 */
	setChatWorkspace(chat: URI, workspace: IAgentCreateChatWorkspace): Promise<void>;
	/** Dispose an additional chat created via {@link createChat}. */
	disposeChat(chat: URI): Promise<void>;

	// ---- Terminal lifecycle -------------------------------------------------
	createTerminal(params: CreateTerminalParams): Promise<void>;
	disposeTerminal(terminal: URI): Promise<void>;

	// ---- Changeset operations -----------------------------------------------
	invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult>;

	// ---- GitHub environment -------------------------------------------------
	/**
	 * The host's GitHub environment status, or `undefined` while the host does
	 * not offer the `vscode.githubEnvironment` capability to this connection.
	 */
	readonly gitHubEnvironment?: IObservable<IAgentHostGitHubEnvironmentStatus | undefined>;
	/**
	 * Registers the host as a GitHub environment owned by the given GitHub
	 * account, using that account's credential. Registering again refreshes
	 * the credential. Requires the `vscode.githubEnvironment` capability.
	 * @param name The client's name for the host, which a host that supports it
	 * uses for a new registration.
	 */
	registerGitHubEnvironment?(accountId: string, credential: string, name?: string): Promise<IAgentHostGitHubEnvironmentRegistration>;
	unregisterGitHubEnvironment?(accountId: string): Promise<void>;

	// ---- Dev Tunnel -------------------------------------------------------
	/**
	 * The Dev Tunnel the host is shared through next to the GitHub environment this connection reaches it through, or
	 * `undefined` while the host does not offer the `vscode.devTunnel` capability to this connection.
	 */
	readonly devTunnel?: IObservable<IAgentHostDevTunnelStatus | undefined>;
	/**
	 * Asks the host to also share itself through a Dev Tunnel, with its own Dev Tunnels sign-in, and resolves to the
	 * tunnel. Requires the `vscode.devTunnel` capability.
	 */
	shareDevTunnel?(): Promise<IAgentHostDevTunnel>;
	/** Stops a Dev Tunnel shared with {@link shareDevTunnel}. */
	stopDevTunnel?(): Promise<void>;
	/**
	 * Asks the host's user to sign in to Dev Tunnels after {@link shareDevTunnel} failed with an error whose data allows
	 * it. Resolves once the host shows the request. Requires the `vscode.devTunnel` capability.
	 */
	requestDevTunnelSignIn?(): Promise<void>;

	// ---- Filesystem operations ----------------------------------------------
	/** Estimates reclaimable allocation on local or remote hosts, optionally cached for an idle session. Unsupported hosts must not fall back to per-file RPCs. */
	measureWorktreeDiskUsage?(root: URI, token: CancellationToken, session?: URI): Promise<number | undefined>;
	sessionWorktreeCleanup?(session: URI, retry: boolean, force?: boolean): Promise<IAgentHostWorktreeCleanupStatus | undefined>;
	prepareSessionWorktreeCleanup?(session: URI): Promise<void>;
	listManagedWorktrees?(repositories: readonly URI[]): Promise<IAgentHostManagedWorktree[]>;
	cleanupManagedWorktree?(repository: URI, worktree: URI, branch: string, force?: boolean): Promise<void>;
	resourceList(uri: URI): Promise<ResourceListResult>;
	resourceRead(uri: URI, encoding?: ContentEncoding): Promise<ResourceReadResult>;
	resourceWrite(params: ResourceWriteParams): Promise<ResourceWriteResult>;
	resourceCopy(params: ResourceCopyParams): Promise<ResourceCopyResult>;
	resourceDelete(params: ResourceDeleteParams): Promise<ResourceDeleteResult>;
	resourceMove(params: ResourceMoveParams): Promise<ResourceMoveResult>;
	resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult>;
	resourceMkdir(params: ResourceMkdirParams): Promise<ResourceMkdirResult>;
	createResourceWatch(params: CreateResourceWatchParams): Promise<CreateResourceWatchResult>;
	/**
	 * Convenience method that bundles
	 * {@link createResourceWatch} + {@link subscribe} + a typed
	 * {@link IFileChange}[] event stream, so consumers (notably
	 * `AHPFileSystemProvider.watch`) can drive a watcher without
	 * understanding the underlying channel protocol. Disposing the
	 * returned handle unsubscribes.
	 */
	watchResource(params: CreateResourceWatchParams): Promise<IRemoteWatchHandle>;
}

export const IAgentHostService = createDecorator<IAgentHostService>('agentHostService');

/**
 * The ambient Agent Host connection used by workbench surfaces.
 */
export interface IAgentHostService extends IAgentConnection {

	readonly _serviceBrand: undefined;
	/** Available only through local native management IPC; does not create a chat or enable sandboxing. */
	manageHostSandboxCertificate?(provider: AgentProvider, operation: AgentSandboxCertificateOperation): Promise<void>;
	/** Available only through the local native Agent Host management connection. */
	configureMissionControl?(options: IMissionControlOptions | undefined, withdrawingAccountId?: string): Promise<void>;
	sealMissionControlCredential?(request: IMissionControlCredentialSealingRequest): Promise<string>;
	getMissionControlEnvironmentId?(): Promise<string | undefined>;
	getMissionControlEnvironmentName?(): Promise<string | undefined>;
	/**
	 * Handles requests of clients of this computer's GitHub environment to also share it through a Dev Tunnel; one
	 * window handles each request. Available only through the local native Agent Host management connection.
	 */
	registerDevTunnelSharingHandler?(handler: IAgentHostDevTunnelSharingHandler): IDisposable;
	/** Reports the Dev Tunnel this computer is shared through next to its GitHub environment, also to a restarted Agent Host. */
	setDevTunnelSharingStatus?(status: IAgentHostDevTunnelStatus): void;
	/**
	 * The number of other devices connected to this computer through Remote Connections, `0` while the Agent Host is
	 * not connected. Available only through the local native Agent Host management connection.
	 */
	readonly remoteDeviceCount?: IObservable<number>;
	/**
	 * Whether {@link createSession} can seed `importConversation` history
	 * (supported by the local management connection and by AHP connections that
	 * advertise `vscode.createSessionImport`).
	 */
	readonly supportsConversationImport?: boolean;

	readonly onAgentHostExit: Event<number>;
	readonly onAgentHostStart: Event<void>;

	/**
	 * `true` while we are in the middle of authenticating against the local
	 * agent host (resolving tokens for any advertised `protectedResources` and
	 * pushing them via {@link authenticate}). Defaults to `true` at startup so
	 * that the period before the first auth pass is also covered.
	 *
	 * Producers (the workbench `AgentHostContribution`) flip this around their
	 * auth pass; consumers (e.g. the local sessions provider) read it to mark
	 * sessions as still loading.
	 */
	readonly authenticationPending: IObservable<boolean>;

	/** Update {@link authenticationPending}. Internal — only the auth driver should call this. */
	setAuthenticationPending(pending: boolean): void;

	/** Refresh live local Copilot sessions after Connector membership or authorization changes. */
	refreshCopilotConnectorSessions?(forceConnectorName?: string): Promise<void>;
	/**
	 * Whether shutting down now leaves no working chat of the local Agent Host interrupted, as it continues all of them
	 * once it has started again. `turnIds` are the turns this client started and still considers running; each must
	 * have reached the host. `restart` tells whether the shutdown is followed by a start right away, e.g. to install an
	 * update. Available only through the local management connection.
	 */
	willResumeWorkingChatsAfterShutdown?(turnIds: readonly string[], restart: boolean): Promise<boolean>;

	/** Lists persisted plugins through the owning Agent Host provider. */
	listPluginInstallations?(provider: AgentProvider, session?: URI, chat?: URI): Promise<readonly IAgentPluginInstallation[]>;
	/** Fetch the Policy Helper failure and diagnostics of a local session. Helper text and URLs stay off protocol state. */
	getPolicyHelperState?(provider: AgentProvider, session: URI): Promise<IPolicyHelperState | undefined>;
	/** Trigger a fresh Policy Helper evaluation for a local session and return its sanitized state. */
	recheckPolicyHelper?(provider: AgentProvider, session: URI): Promise<IPolicyHelperState | undefined>;
	uninstallPlugin?(provider: AgentProvider, request: IAgentPluginUninstallRequest, session?: URI, chat?: URI): Promise<void>;
	setPluginEnabled?(provider: AgentProvider, plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI): Promise<void>;
	/** Installs a plugin through the owning Agent Host provider. */
	installPlugin?(provider: AgentProvider, request: IAgentPluginInstallRequest, session?: URI, chat?: URI): Promise<void>;
	/** Retry the plugins a live chat's managed settings require through its local Agent Host provider. */
	retryManagedPlugins?(provider: AgentProvider, session: URI, chat?: URI): Promise<readonly IAgentManagedPluginRetryEntry[]>;
	listPluginMarketplaces?(provider: AgentProvider, session?: URI, chat?: URI): Promise<readonly IAgentPluginMarketplace[]>;
	addPluginMarketplace?(provider: AgentProvider, session: URI | undefined, source: string, chat?: URI): Promise<IAgentPluginMarketplace>;
	browsePluginMarketplace?(provider: AgentProvider, session: URI | undefined, name: string, chat?: URI): Promise<readonly IAgentPluginMarketplaceItem[]>;
	removePluginMarketplace?(provider: AgentProvider, session: URI, name: string, force?: boolean, chat?: URI): Promise<IAgentPluginMarketplaceRemoveResult>;
	refreshPluginMarketplaces?(provider: AgentProvider, session: URI, name?: string, chat?: URI): Promise<readonly IAgentPluginMarketplaceRefreshResult[]>;
	/** Compare installed plugins with cached catalogs in a live chat. An entry with `error` has unknown availability. */
	checkPluginUpdates?(provider: AgentProvider, session: URI, chat?: URI): Promise<readonly IAgentPluginUpdateCheck[]>;
	/** Update the given plugin specs, or all installed plugins when omitted, then reload live chats. */
	updatePlugins?(provider: AgentProvider, plugins?: readonly string[], session?: URI, chat?: URI): Promise<readonly IAgentPluginUpdateResult[]>;
	/** Persist the runtime's per-marketplace `autoUpdate` user setting. */
	setPluginMarketplaceAutoUpdate?(provider: AgentProvider, name: string, enabled: boolean): Promise<void>;
	searchCustomizationMarketplace?(provider: AgentProvider, session: URI, request: IAgentCustomizationMarketplaceSearchRequest): Promise<IAgentCustomizationMarketplaceSearchResult>;
	listCustomizationInstallations?(provider: AgentProvider, session: URI): Promise<readonly IAgentCustomizationInstallation[]>;
	/** Returns a review or a configuration request, bound to the exact backend session by an ownership token. */
	prepareCustomizationInstallation?(provider: AgentProvider, session: URI, request: IAgentCustomizationInstallationRequest | { readonly installationId: string }): Promise<IAgentCustomizationInstallationPreparation>;
	/** Applies an owned review, or a configuration request with its answers, once; never resent after an ambiguous outcome. */
	applyCustomizationInstallation?(provider: AgentProvider, request: IAgentCustomizationInstallationApplyRequest): Promise<IAgentCustomizationInstallationApplyResult | undefined>;
	recoverCustomizationInstallations?(provider: AgentProvider, session: URI): Promise<readonly IAgentCustomizationInstallation[]>;
	/**
	 * Provisional bridge for provider-global raw MCP configuration.
	 * @see https://github.com/github/copilot-agent-runtime/issues/26495
	 */
	addMcpServerConfiguration?(provider: AgentProvider, name: string, config: IMcpServerConfiguration): Promise<void>;

	/** Available only through the local native Agent Host management connection. */
	getSessionActivity?(since?: number): Promise<readonly IAgentHostProviderSessionActivity[]>;

	/** Start connecting to the agent host if it has not already started. */
	startAgentHost(): void;

	/** Restart the agent host process, if this connection owns its lifecycle. */
	restartAgentHost(): Promise<void>;

	startWebSocketServer(): Promise<IAgentHostSocketInfo>;

	/**
	 * Get inspector listener info for the agent host process. If the inspector
	 * is not currently active and `tryEnable` is true, opens the inspector on
	 * a random local port. Returns `undefined` if the inspector cannot be
	 * enabled.
	 */
	getInspectInfo(tryEnable: boolean): Promise<IAgentHostInspectInfo | undefined>;
}
