/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ValidatorBase, vArray, vBoolean, vEnum, vNumber, vObj, vOptionalProp, vString, type ValidationError, type ValidatorType } from '../../../base/common/validation.js';
import { LoadClientCertificatesExtensionMethod, loadClientCertificatesResultValidator } from './clientCertificatesProtocol.js';
import { ClientProxyChangedExtensionMethod, LookupClientProxyBasicAuthorizationExtensionMethod, lookupClientProxyBasicAuthorizationParamsValidator, lookupClientProxyBasicAuthorizationResultValidator, LookupClientProxyKerberosAuthorizationExtensionMethod, lookupClientProxyKerberosAuthorizationParamsValidator, lookupClientProxyKerberosAuthorizationResultValidator, ResolveClientProxyExtensionMethod, resolveClientProxyParamsValidator, resolveClientProxyResultValidator } from './clientProxyProtocol.js';
import type { IJSONSchema } from '../../../base/common/jsonSchema.js';
import type { IDevContainerAgentHostConnectResult, IDevContainerHostFolderContainer } from './devContainerAgentHost.js';
import type { AgentExtensionMode, AgentExtensionSource, AgentExtensionStatus, IAgentSandboxRequirementsReport, IAgentSandboxRequirementsVerification } from './agent.js';
import type { AgentHostDebugLogsArtifactKind, IAgentHostManagedSettingsDiagnostics, IAgentHostNetworkDiagnosticsInfo, IAgentHostNetworkFetchResult } from './agentService.js';
import type { McpServerAuthenticateTarget } from './state/sessionProtocol.js';
import type { InitializeResult } from './state/protocol/common/commands.js';
import type { McpAuthRequirement } from './state/protocol/channels-session/state.js';
import { AgentHostArtifactRemovalCapabilityMetaKey } from './meta/agentHostArtifactRemovalMeta.js';
import { AgentHostSessionImportCapabilityMetaKey } from './meta/agentHostSessionImportMeta.js';
import { AgentHostSessionMoveCapabilityMetaKey } from './meta/agentHostSessionMoveMeta.js';
import { AgentHostSavedChatCapabilityMetaKey, AgentHostSavedChatContinuationCapabilityMetaKey } from './meta/agentHostSavedChatMeta.js';
import { AgentHostDevContainerEnginesCapabilityMetaKey, AgentHostDevContainerEnvironmentsCapabilityMetaKey, AgentHostDevContainerFolderContainersCapabilityMetaKey, AgentHostDevContainersCapabilityMetaKey } from './meta/agentHostDevContainersMeta.js';
import { AgentHostClientProxyCapabilityMetaKey } from './meta/agentHostClientProxyMeta.js';
import { AgentHostClientForwardingCapabilityMetaKey } from './meta/agentHostClientForwardingMeta.js';
import { ClientForwardingCloseNotification, clientForwardingCloseParamsValidator, ClientForwardingDataNotification, clientForwardingDataParamsValidator, ClientGitConfigExtensionMethod, clientGitConfigResultValidator, ClientGitCredentialExtensionMethod, clientGitCredentialParamsValidator, clientGitCredentialResultValidator, ClientGpgKeysExtensionMethod, clientGpgKeysResultValidator, DescribeClientForwardingExtensionMethod, describeClientForwardingResultValidator, OpenClientForwardingExtensionMethod, openClientForwardingParamsValidator } from './clientForwardingProtocol.js';
import { AgentHostTimingCapabilityMetaKey, ChatUserInteractionCapability } from './meta/agentHostTimingMeta.js';
import type { IAgentHostFirstResponseDiagnostic } from './otel/agentHostTiming.js';
import type { IChatUserInteractionTiming } from '../../otel/common/chatUserInteraction.js';
import type { IAgentHostSavedChatDto, IAgentHostSavedChatContinuationResult } from './agentHostSavedChat.js';
import { AgentHostAutomationHistoryCapabilityMetaKey, AgentHostAutomationHistoryDeletionStateCapabilityMetaKey, AgentHostAutomationHistoryReceiptsCapabilityMetaKey, AgentHostAutonomousAutomationsCapabilityMetaKey, AgentHostScheduledChatExistingConversationCapabilityMetaKey } from './meta/agentHostAutomationsMeta.js';
import { AgentHostChatUrisCapabilityMetaKey, AgentHostNativeImplementationMetaKey, AgentHostSessionUrisCapabilityMetaKey } from './meta/agentHostSessionUrisMeta.js';
import { AgentHostDebugLogsCancellationCapabilityMetaKey } from './meta/agentHostDebugLogsMeta.js';
import { AgentHostWorktreeDiskUsageCapabilityMetaKey } from './meta/agentHostWorktreeDiskUsageMeta.js';
import { AgentHostWorktreeCleanupCapabilityMetaKey } from './meta/agentHostWorktreeCleanupMeta.js';
import { CleanupManagedWorktreeExtensionMethod, cleanupManagedWorktreeParamsValidator, ListManagedWorktreesExtensionMethod, listManagedWorktreesParamsValidator, PrepareSessionWorktreeCleanupExtensionMethod, prepareSessionWorktreeCleanupParamsValidator, SessionWorktreeCleanupExtensionMethod, sessionWorktreeCleanupParamsValidator, type IAgentHostManagedWorktree, type IAgentHostWorktreeCleanupStatus } from './agentHostWorktreeCleanup.js';
import { AgentHostCreateChatWorkspaceCapabilityMetaKey, chatWorkspaceValueValidator } from './meta/agentHostCreateChatWorkspaceMeta.js';
import { AgentHostSideChatWithoutContextMetaKey } from './meta/agentHostSideChatMeta.js';
import { AgentHostCreateSessionImportCapabilityMetaKey, StageCreateSessionImportChunkExtensionMethod, stageCreateSessionImportChunkParamsValidator, supportsAgentHostCreateSessionImport } from './meta/agentHostCreateSessionImportMeta.js';
import { InstallSandboxCertificateExtensionMethod, RefreshSandboxCertificateExtensionMethod, RemoveSandboxCertificateExtensionMethod, RotateSandboxCertificateExtensionMethod, sandboxCertificateParamsValidator } from './sandboxCertificateProtocol.js';
import { CheckSandboxRequirementsExtensionMethod, RestartAgentHostExtensionMethod, sandboxRequirementsParamsValidator, VerifySandboxRequirementsExtensionMethod } from './sandboxRequirementsProtocol.js';
import { AgentHostArtifactIntegrationsCapabilityMetaKey, AgentHostArtifactNoticesCapabilityMetaKey } from './meta/agentHostArtifactIntegrationMeta.js';
import type { ArtifactIntegrationRequest, ArtifactIntegrationResponse, ArtifactIntegrationUpdate } from '../../artifactIntegrations/common/artifactIntegrationProtocol.js';
import type { ArtifactIntegrationDescriptor } from '../../artifactIntegrations/common/artifactIntegration.js';
import { AgentHostCopilotExtensionsCapabilityMetaKey } from './meta/agentHostCopilotExtensionsMeta.js';
import { SetSessionMcpServerEnabledMethod, type IAgentHostCustomizationManagementCommandMap, type setSessionMcpServerEnabledParamsValidator } from './agentHostCustomizationManagement.js';
import type { IAgentHostCatalogManagementCommandMap } from './agentHostCatalogManagement.js';
import { AgentHostPluginManagementCapability, AgentHostSessionMcpEnablementCapability } from './meta/agentHostCustomizationManagementMeta.js';
import { AgentHostGitHubEnvironmentCapabilityMetaKey, type IAgentHostGitHubEnvironmentStatus } from './meta/agentHostGitHubEnvironmentMeta.js';
import { AgentHostDevTunnelCapabilityMetaKey, type IAgentHostDevTunnel, type IAgentHostDevTunnelStatus } from './meta/agentHostDevTunnelMeta.js';
import { AgentHostBuildMetaKey, AgentHostUpgradeMethodCapabilityMetaKey, type IAgentHostBuild } from './meta/agentHostUpgradeMeta.js';
import { AgentHostSecondaryAssignmentContextMetaKey, SecondaryAssignmentContextChangedNotification, type ISecondaryAssignmentContextChangedParams } from './meta/agentHostSecondaryAssignmentContextMeta.js';
import type { IAgentDecisionsRequest, IAgentDecisionsResult } from './agentDecisions.js';

export { supportsAgentHostArtifactRemoval } from './meta/agentHostArtifactRemovalMeta.js';
export { StageCreateSessionImportChunkExtensionMethod, stageCreateSessionImportChunkParamsValidator, supportsAgentHostCreateSessionImport };
export { supportsAgentHostDevContainerEngines, supportsAgentHostDevContainerEnvironments, supportsAgentHostDevContainerFolderContainers, supportsAgentHostDevContainers } from './meta/agentHostDevContainersMeta.js';
export { supportsAgentHostSessionMove } from './meta/agentHostSessionMoveMeta.js';

export const DevContainerIsDockerAvailableExtensionMethod = 'vscode/devContainers/isDockerAvailable';
/** Requires {@link supportsAgentHostDevContainerEngines}; hosts without it only support Docker. */
export const DevContainerGetEnginesExtensionMethod = 'vscode/devContainers/getEngines';
export const DevContainerConnectExtensionMethod = 'vscode/devContainers/connect';
export const DevContainerDisconnectExtensionMethod = 'vscode/devContainers/disconnect';
export const DevContainerStopExtensionMethod = 'vscode/devContainers/stop';
export const DevContainerRemoveExtensionMethod = 'vscode/devContainers/remove';
export const DevContainerConnectEnvironmentExtensionMethod = 'vscode/devContainers/connectEnvironment';
export const DevContainerRemoveEnvironmentExtensionMethod = 'vscode/devContainers/removeEnvironment';
export const DevContainerListFolderContainersExtensionMethod = 'vscode/devContainers/listFolderContainers';
export const DevContainerRelaySendExtensionMethod = 'vscode/devContainers/relaySend';
export const DevContainerRelayMessageNotification = 'vscode/devContainers/relayMessage';
export const DevContainerRelayCloseNotification = 'vscode/devContainers/relayClose';
export const DevContainerCloseConnectionNotification = 'vscode/devContainers/closeConnection';
export const DevContainerOutputNotification = 'vscode/devContainers/output';
export const DevContainerSandboxSupportNotification = 'vscode/devContainers/sandboxSupport';
export const DevContainerUserStateNotification = 'vscode/devContainers/userState';
export const DevContainerConnectFailureNotification = 'vscode/devContainers/connectFailure';

export const devContainerConnectionParamsValidator = vObj({ connectionId: vString() });
const devContainerEngineValidator = vEnum('docker', 'wslc', 'appleContainer');
export const devContainerConnectParamsValidator = vObj({ connectionId: vString(), workspaceFolder: vString(), name: vString(), resume: vOptionalProp(vBoolean()), sandboxEnabled: vOptionalProp(vBoolean()), persistUserState: vOptionalProp(vBoolean()), requireRunning: vOptionalProp(vBoolean()), engine: vOptionalProp(devContainerEngineValidator) });
export const devContainerConnectEnvironmentParamsValidator = vObj({ connectionId: vString(), environmentId: vString(), image: vString(), name: vString(), resume: vOptionalProp(vBoolean()), sandboxEnabled: vOptionalProp(vBoolean()), persistUserState: vOptionalProp(vBoolean()), engine: vOptionalProp(devContainerEngineValidator) });
/** Selects the workspace or the environment whose existing engine to report; without either, only the available engines are reported. */
export const devContainerGetEnginesParamsValidator = vObj({ workspaceFolder: vOptionalProp(vString()), environmentId: vOptionalProp(vString()) });
/** Engine names are not validated, so clients can ignore engines that newer hosts add. */
export const devContainerEnginesResultValidator = vObj({ available: vArray(vString()), existing: vOptionalProp(vString()) });
export const devContainerEnvironmentParamsValidator = vObj({ environmentId: vString() });
export const devContainerWorkspaceParamsValidator = vObj({ workspaceFolder: vString() });
export const devContainerRelayMessageValidator = vObj({ connectionId: vString(), data: vString() });
export const devContainerSandboxSupportValidator = vObj({ connectionId: vString(), supported: vBoolean() });
/** Engine names are not validated, so clients can ignore the containers of engines that newer hosts add. */
export const devContainerFolderContainersValidator = vArray(vObj({ folder: vString(), running: vBoolean(), engine: vOptionalProp(vString()) }));
export const devContainerUserStateValidator = vObj({
	connectionId: vString(),
	stage: vEnum('mount', 'up', 'link', 'userCommands'),
	outcome: vString(),
	reason: vOptionalProp(vString()),
	errorCause: vOptionalProp(vString()),
	lifecycleInUp: vOptionalProp(vBoolean()),
	step: vOptionalProp(vString()),
	exitCode: vOptionalProp(vNumber()),
	target: vOptionalProp(vString()),
	restoredFolders: vOptionalProp(vNumber()),
	movedFolders: vOptionalProp(vNumber()),
	createdFolders: vOptionalProp(vNumber()),
	existingFolders: vOptionalProp(vNumber()),
	skippedFolders: vOptionalProp(vNumber()),
	skipReasons: vOptionalProp(vString()),
	scriptUser: vOptionalProp(vString()),
	capChown: vOptionalProp(vBoolean()),
	capDacOverride: vOptionalProp(vBoolean()),
	capDacReadSearch: vOptionalProp(vBoolean()),
	capFowner: vOptionalProp(vBoolean()),
	stateOwner: vOptionalProp(vString()),
	volumeOwner: vOptionalProp(vString()),
	capDropChown: vOptionalProp(vBoolean()),
	privileged: vOptionalProp(vBoolean()),
	usernsMode: vOptionalProp(vBoolean()),
	readonlyRootfs: vOptionalProp(vBoolean()),
	runtime: vOptionalProp(vString()),
	errorMessage: vOptionalProp(vString()),
});
export const devContainerConnectFailureValidator = vObj({
	connectionId: vString(),
	stage: vEnum('readConfig', 'prepare', 'mount', 'up', 'link', 'userCommands', 'agentHostStart', 'connect', 'timeout', 'host'),
	// Unknown causes from newer hosts are reported as `other` rather than dropping the stage.
	cause: vOptionalProp(vString()),
	configCause: vOptionalProp(vString()),
	engineErrorCode: vOptionalProp(vString()),
	cliInstallStep: vOptionalProp(vString()),
});
export const devContainerConnectResultValidator = vObj({
	connectionId: vString(),
	address: vString(),
	name: vString(),
	remoteWorkspaceFolder: vString(),
	hostWorkspaceFolder: vOptionalProp(vString()),
	sandboxSupported: vOptionalProp(vBoolean()),
});

export const CollectAgentHostDebugLogsExtensionMethod = 'vscode/collectAgentHostDebugLogs';
export const CancelAgentHostDebugLogsExtensionMethod = 'vscode/cancelAgentHostDebugLogs';
export const GetAgentHostSessionStateFileExtensionMethod = 'vscode/getAgentHostSessionStateFile';
export const CreateAgentHostDetachedWorktreeExtensionMethod = 'vscode/createAgentHostDetachedWorktree';
export const ClaimAgentHostDetachedWorktreeExtensionMethod = 'vscode/claimAgentHostDetachedWorktree';
export const DeleteAgentHostDetachedWorktreeExtensionMethod = 'vscode/deleteAgentHostDetachedWorktree';
export const ReconcileAgentHostDetachedWorktreesExtensionMethod = 'vscode/reconcileAgentHostDetachedWorktrees';
export const ReadAgentHostDebugLogsChunkExtensionMethod = 'vscode/readAgentHostDebugLogsChunk';
export const SetAgentHostDetachedWorktreeArchivedExtensionMethod = 'vscode/setAgentHostDetachedWorktreeArchived';
export const RequestAgentHostWorkspaceTrustExtensionMethod = 'vscode/requestWorkspaceTrust';
export const RequestAgentHostMcpAuthenticationExtensionMethod = 'vscode/requestMcpAuthentication';
/**
 * Host → client: the folders on this host the client recently used, most recent first, as absolute `file:` URIs in
 * host space. Sent only to clients advertising `vscode.recentFolders`.
 */
export const ListClientRecentFoldersExtensionMethod = 'vscode/listRecentFolders';
export const listClientRecentFoldersResultValidator = vObj({ folders: vArray(vString()) });
export const RemoveSessionArtifactExtensionMethod = 'vscode/removeSessionArtifact';
export const StopBackgroundWorkExtensionMethod = 'vscode/stopBackgroundWork';
export const DetachSessionsFromWorkspaceExtensionMethod = 'vscode/detachSessionsFromWorkspace';
export const AnswerShellAuthenticationExtensionMethod = 'vscode/answerShellAuthentication';
/**
 * Asks a decision model one-off questions with the host's Copilot account (see `agentDecisions.ts`). Advertised by
 * {@link AgentHostDecisionsCapabilityMetaKey} to direct clients of a host whose agent supports decisions.
 */
export const AskDecisionsExtensionMethod = 'vscode/askDecisions';
export const AgentHostDecisionsCapabilityMetaKey = 'vscode.askDecisions';
export const MeasureWorktreeDiskUsageExtensionMethod = 'vscode/measureWorktreeDiskUsage';
export const CancelWorktreeDiskUsageExtensionMethod = 'vscode/cancelWorktreeDiskUsage';
export const measureWorktreeDiskUsageParamsValidator = vObj({ uri: vString(), requestId: vString(), session: vOptionalProp(vString()) });
export const cancelWorktreeDiskUsageParamsValidator = vObj({ requestId: vString() });
export const ImportSessionExtensionMethod = 'vscode/importSession';
/**
 * Registers the host as a live GitHub environment owned by the client's GitHub account, so other GitHub
 * environment clients can reach it. Gated by `vscode.githubEnvironment`; only direct (non-relayed) clients may call it.
 * The optional `name` is the client's name for the host, which the host uses for a new registration, decorated with its
 * application name; hosts that predate it ignore it and name the environment after themselves. Registering again
 * keeps the registration's name.
 */
export const RegisterGitHubEnvironmentExtensionMethod = 'vscode/registerGitHubEnvironment';
/** Withdraws a registration made with {@link RegisterGitHubEnvironmentExtensionMethod} for the same account. */
export const UnregisterGitHubEnvironmentExtensionMethod = 'vscode/unregisterGitHubEnvironment';
/**
 * Host → client: the host's GitHub environment status changed, for example because another client registered or
 * unregistered it. Sent before the response of the request that caused it; params are an `IAgentHostGitHubEnvironmentStatus`.
 */
export const GitHubEnvironmentChangedNotification = 'vscode/githubEnvironment/changed';
export const registerGitHubEnvironmentParamsValidator = vObj({ accountId: vString(), credential: vString(), name: vOptionalProp(vString()) });
export const unregisterGitHubEnvironmentParamsValidator = vObj({ accountId: vString() });
/**
 * Asks a host reached through its GitHub environment to also share itself through a Dev Tunnel, with the host's own
 * Dev Tunnels sign-in for the environment's GitHub account, so that editor windows can connect to it. Resolves to the
 * tunnel, also when the host already shares one. Gated by `vscode.devTunnel`; only authenticated relay clients may
 * call it.
 */
export const ShareDevTunnelExtensionMethod = 'vscode/shareDevTunnel';
/** Stops a Dev Tunnel shared with {@link ShareDevTunnelExtensionMethod}; the GitHub environment stays shared. */
export const StopDevTunnelExtensionMethod = 'vscode/stopDevTunnel';
/**
 * Asks the user of the host's application to sign in to Dev Tunnels with the environment's GitHub account, after
 * {@link ShareDevTunnelExtensionMethod} failed because the host has no usable sign-in and the error's data set
 * `canRequestSignIn`. Resolves once a window of the host's application shows the request, without waiting for the
 * user. Gated like {@link ShareDevTunnelExtensionMethod}.
 */
export const RequestDevTunnelSignInExtensionMethod = 'vscode/requestDevTunnelSignIn';
/**
 * Host → client: the Dev Tunnel the host is shared through next to its GitHub environment changed. Params are an
 * `IAgentHostDevTunnelStatus`.
 */
export const DevTunnelChangedNotification = 'vscode/devTunnel/changed';
/**
 * Asks a host reached through its GitHub environment for access to its VS Code Server, and waits for the host's owner
 * to decide, which can take minutes. Until that access is withdrawn, `createTcpConnection` on this connection reaches
 * that server only, whatever its host and port, although `tcpConnections` is not advertised. Hosts that don't offer a
 * server reject it.
 */
export const RequestGitHubEnvironmentServerExtensionMethod = 'vscode/requestGitHubEnvironmentServer';
/**
 * Moves a single-chat session under another session (Block 4); advertised by `vscode.sessionMove` whether or not moving
 * chats is enabled, which can change after a client connected. A move while it is off is refused with `disabled`.
 */
export const MoveAgentHostSessionExtensionMethod = 'vscode/moveSession';
/**
 * Applies a workspace (folder, worktree or scratch folder) to an existing peer chat that hasn't started a turn, as
 * `createChat` does with `vscode.chatWorkspace`; gated by the same `vscode.createChatWorkspace` capability.
 */
export const SetChatWorkspaceExtensionMethod = 'vscode/setChatWorkspace';
export const ReadSavedChatExtensionMethod = 'vscode/readSavedChat';
export const DeleteAutomationExtensionMethod = 'vscode/deleteAutomation';
export const AcknowledgeAutomationDeletionExtensionMethod = 'vscode/acknowledgeAutomationDeletion';
export const CompleteSavedChatContinuationExtensionMethod = 'vscode/completeSavedChatContinuation';
export const ReportAgentHostFirstResponseExtensionMethod = 'vscode/reportAgentHostFirstResponse';
export const ReportChatUserInteractionExtensionMethod = 'vscode/reportChatUserInteraction';
export const ArtifactIntegrationExtensionMethod = 'vscode/artifactIntegrations';
export const ArtifactIntegrationUpdateNotification = 'vscode/artifactIntegrations/update';
/** Client → host: offers or withdraws the client's own integrations; an empty list withdraws them. */
export const RegisterClientArtifactIntegrationsExtensionMethod = 'vscode/clientArtifactIntegrations/register';
/** Client → host: an update for a subscription the host opened on the client's integrations. */
export const ClientArtifactIntegrationUpdateExtensionMethod = 'vscode/clientArtifactIntegrations/update';
/** Host → client: a request against the client's own integrations. */
export const ClientArtifactIntegrationExtensionMethod = 'vscode/clientArtifactIntegrations';
export const ListAgentExtensionsExtensionMethod = 'vscode/listAgentExtensions';
export const SetAgentExtensionEnabledExtensionMethod = 'vscode/setAgentExtensionEnabled';
export const AgentHostChatStateFileCapabilityMetaKey = 'vscode.getAgentHostSessionStateFile.chat';
const AgentHostDetachedWorktreeCapabilityMetaKey = 'vscode.detachedWorktrees';
/**
 * Declares that the host starts a draft from a pull request picked after it was created: it takes the pull request's
 * URL with the draft's first request, and its Checkout changeset operation checks out the head branch of a pull request
 * given in its request metadata.
 */
const AgentHostPullRequestCheckoutCapabilityMetaKey = 'vscode.checkoutPullRequest';
const AgentHostCreateBranchCapabilityMetaKey = 'vscode.createBranch';

/** Namespaced VS Code implementation capabilities carried alongside standardized AHP initialize capabilities. */
export interface IAgentHostExtensionInitializeResultMeta extends Record<string, unknown> {
	readonly [AgentHostArtifactIntegrationsCapabilityMetaKey]?: 1;
	readonly [AgentHostArtifactNoticesCapabilityMetaKey]?: 1;
	readonly [AgentHostWorktreeDiskUsageCapabilityMetaKey]?: true;
	readonly [AgentHostWorktreeCleanupCapabilityMetaKey]?: true;
	readonly [AgentHostDebugLogsCancellationCapabilityMetaKey]?: true;
	readonly [AgentHostSessionUrisCapabilityMetaKey]?: true;
	readonly [AgentHostChatUrisCapabilityMetaKey]?: true;
	readonly [AgentHostNativeImplementationMetaKey]?: true;
	readonly [AgentHostChatStateFileCapabilityMetaKey]?: true;
	readonly [AgentHostDetachedWorktreeCapabilityMetaKey]?: true;
	readonly [AgentHostPullRequestCheckoutCapabilityMetaKey]?: true;
	readonly [AgentHostCreateBranchCapabilityMetaKey]?: true;
	/** Present when `createChat` honors a requested chat workspace (folder, worktree or scratch folder). */
	readonly [AgentHostCreateChatWorkspaceCapabilityMetaKey]?: true;
	/** Present when side chats can retain their origin without inheriting source context. */
	readonly [AgentHostSideChatWithoutContextMetaKey]?: true;
	/** Present when `createSession` honors an imported conversation on `_meta`. */
	readonly [AgentHostCreateSessionImportCapabilityMetaKey]?: true;
	readonly [AgentHostSavedChatCapabilityMetaKey]?: true;
	readonly [AgentHostSavedChatContinuationCapabilityMetaKey]?: true;
	readonly [AgentHostArtifactRemovalCapabilityMetaKey]?: true;
	readonly [AgentHostSessionImportCapabilityMetaKey]?: true;
	readonly [AgentHostSessionMoveCapabilityMetaKey]?: true;
	readonly [AgentHostDevContainersCapabilityMetaKey]?: true;
	/** Present when the host accepts `vscode/devContainers/connectEnvironment` and `vscode/devContainers/removeEnvironment`. */
	readonly [AgentHostDevContainerEnvironmentsCapabilityMetaKey]?: true;
	/** Present when the host accepts `vscode/devContainers/listFolderContainers` and `requireRunning` in `vscode/devContainers/connect`. */
	readonly [AgentHostDevContainerFolderContainersCapabilityMetaKey]?: true;
	/** Present when the host accepts `vscode/devContainers/getEngines` and an `engine` when connecting. */
	readonly [AgentHostDevContainerEnginesCapabilityMetaKey]?: true;
	readonly [AgentHostTimingCapabilityMetaKey]?: true;
	readonly [ChatUserInteractionCapability]?: true;
	/** Present when the host serves the client's proxy support and accepts `vscode/clientProxyChanged`. */
	readonly [AgentHostClientProxyCapabilityMetaKey]?: true;
	/** Present when the host forwards the client's agents and Git credentials to the processes it runs. */
	readonly [AgentHostClientForwardingCapabilityMetaKey]?: true;
	readonly [AgentHostCopilotExtensionsCapabilityMetaKey]?: true;
	readonly [AgentHostPluginManagementCapability]?: true;
	readonly [AgentHostSessionMcpEnablementCapability]?: true;
	/** Present when this direct client may register the host as a GitHub environment; the host's current status. */
	readonly [AgentHostGitHubEnvironmentCapabilityMetaKey]?: IAgentHostGitHubEnvironmentStatus;
	/** Present when this relay client may ask the host to also share itself through a Dev Tunnel; the host's current status. */
	readonly [AgentHostDevTunnelCapabilityMetaKey]?: IAgentHostDevTunnelStatus;
	/** Present when a managing VS Code CLI can update this server; the method to request it. */
	readonly [AgentHostUpgradeMethodCapabilityMetaKey]?: string;
	/** Present with the upgrade method when this server knows its build. */
	readonly [AgentHostBuildMetaKey]?: IAgentHostBuild;
	/** Present when Automation execution does not require a client activation or migration handshake. */
	readonly [AgentHostAutonomousAutomationsCapabilityMetaKey]?: true;
	/** Present when removing an Automation can keep or delete its run history. */
	readonly [AgentHostAutomationHistoryCapabilityMetaKey]?: true;
	readonly [AgentHostAutomationHistoryReceiptsCapabilityMetaKey]?: true;
	readonly [AgentHostAutomationHistoryDeletionStateCapabilityMetaKey]?: true;
	/** Present when scheduled chats can target an existing chat. */
	readonly [AgentHostScheduledChatExistingConversationCapabilityMetaKey]?: true;
	/** Present when this direct client may ask the host's decision model with {@link AskDecisionsExtensionMethod}. */
	readonly [AgentHostDecisionsCapabilityMetaKey]?: true;
	/** Present when the host has observed a valid CAPI secondary experiment assignment context. */
	readonly [AgentHostSecondaryAssignmentContextMetaKey]?: string;
}

/** Standard AHP initialize response with typed VS Code-specific capability metadata. */
export interface IAgentHostExtensionInitializeResult extends InitializeResult {
	readonly _meta?: IAgentHostExtensionInitializeResultMeta;
}

export function getAgentHostExtensionInitializeResultMeta(artifactRemoval = true, devContainers = false, timing = false, sessionImport = false, savedChat = false, savedChatContinuation = false, sessionMove = false, artifactIntegrations = false, copilotExtensions = false, automationHistory = false): IAgentHostExtensionInitializeResultMeta {
	return {
		[AgentHostDebugLogsCancellationCapabilityMetaKey]: true,
		[AgentHostSessionUrisCapabilityMetaKey]: true,
		[AgentHostChatUrisCapabilityMetaKey]: true,
		[AgentHostNativeImplementationMetaKey]: true,
		[AgentHostChatStateFileCapabilityMetaKey]: true,
		[AgentHostDetachedWorktreeCapabilityMetaKey]: true,
		[AgentHostPullRequestCheckoutCapabilityMetaKey]: true,
		[AgentHostCreateBranchCapabilityMetaKey]: true,
		[AgentHostCreateChatWorkspaceCapabilityMetaKey]: true,
		[AgentHostSideChatWithoutContextMetaKey]: true,
		[AgentHostCreateSessionImportCapabilityMetaKey]: true,
		[AgentHostAutonomousAutomationsCapabilityMetaKey]: true,
		[AgentHostArtifactRemovalCapabilityMetaKey]: artifactRemoval ? true : undefined,
		...(automationHistory ? {
			[AgentHostAutomationHistoryCapabilityMetaKey]: true as const,
			[AgentHostAutomationHistoryReceiptsCapabilityMetaKey]: true as const,
			[AgentHostAutomationHistoryDeletionStateCapabilityMetaKey]: true as const,
		} : {}),
		...(savedChat ? { [AgentHostSavedChatCapabilityMetaKey]: true as const } : {}),
		...(savedChatContinuation ? { [AgentHostSavedChatContinuationCapabilityMetaKey]: true as const } : {}),
		...(sessionImport ? { [AgentHostSessionImportCapabilityMetaKey]: true as const } : {}),
		...(sessionMove ? { [AgentHostSessionMoveCapabilityMetaKey]: true as const } : {}),
		...(devContainers ? { [AgentHostDevContainersCapabilityMetaKey]: true as const, [AgentHostDevContainerEnvironmentsCapabilityMetaKey]: true as const, [AgentHostDevContainerFolderContainersCapabilityMetaKey]: true as const, [AgentHostDevContainerEnginesCapabilityMetaKey]: true as const } : {}),
		...(timing ? { [AgentHostTimingCapabilityMetaKey]: true as const } : {}),
		...(timing ? { [ChatUserInteractionCapability]: true as const } : {}),
		...(artifactIntegrations ? { [AgentHostArtifactIntegrationsCapabilityMetaKey]: 1 as const, [AgentHostArtifactNoticesCapabilityMetaKey]: 1 as const } : {}),
		[AgentHostCopilotExtensionsCapabilityMetaKey]: copilotExtensions ? true : undefined,
	};
}

export function supportsAgentHostChatStateFile(result: IAgentHostExtensionInitializeResult | undefined): boolean {
	const meta = result?._meta;
	return meta?.[AgentHostChatStateFileCapabilityMetaKey] === true;
}

export function supportsAgentHostDetachedWorktrees(result: IAgentHostExtensionInitializeResult | undefined): boolean {
	const meta = result?._meta;
	return meta?.[AgentHostDetachedWorktreeCapabilityMetaKey] === true;
}

/**
 * Whether the host starts a draft from a pull request picked after it was created, taking the pull request with the
 * draft's first request, and checks one out with its Checkout changeset operation.
 */
export function supportsAgentHostPullRequestCheckout(result: IAgentHostExtensionInitializeResult | undefined): boolean {
	const meta = result?._meta;
	return meta?.[AgentHostPullRequestCheckoutCapabilityMetaKey] === true;
}

/** Whether Checkout accepts a new branch name and starting ref. */
export function supportsAgentHostCreateBranch(result: IAgentHostExtensionInitializeResult | undefined): boolean {
	const meta = result?._meta;
	return meta?.[AgentHostCreateBranchCapabilityMetaKey] === true;
}

/** Whether the host honors a workspace requested for a new peer chat on `createChat`. */
export function supportsAgentHostCreateChatWorkspace(result: IAgentHostExtensionInitializeResult | undefined): boolean {
	const meta = result?._meta;
	return meta?.[AgentHostCreateChatWorkspaceCapabilityMetaKey] === true;
}

/** Whether the host answers {@link AskDecisionsExtensionMethod} for this connection. */
export function supportsAgentHostDecisions(result: IAgentHostExtensionInitializeResult | undefined): boolean {
	const meta = result?._meta;
	return meta?.[AgentHostDecisionsCapabilityMetaKey] === true;
}

export const collectAgentHostDebugLogsParamsValidator = vObj({
	session: vOptionalProp(vString()),
	chat: vOptionalProp(vString()),
	kind: vEnum('archive', 'directory'),
	progressToken: vOptionalProp(vString()),
});

export type CollectAgentHostDebugLogsParams = ValidatorType<typeof collectAgentHostDebugLogsParamsValidator>;

export const removeSessionArtifactParamsValidator = vObj({
	session: vString(),
	artifactId: vString(),
});

/**
 * Detaches every session that records one of `workspaceFiles` (host URI space) as its multi-root workspace, loaded or
 * stored, by removing that record from its `_meta`. The sessions keep their working directories.
 */
export const detachSessionsFromWorkspaceParamsValidator = vObj({
	workspaceFiles: vArray(vString()),
});

/** Stops a chat's background work entry that the host marked stoppable in its `_meta`. */
export const stopBackgroundWorkParamsValidator = vObj({
	chat: vString(),
	id: vString(),
});

/** Answers a chat's pending shell authentication prompt; without `answer`, cancels it. */
export const answerShellAuthenticationParamsValidator = vObj({
	chat: vString(),
	requestId: vString(),
	answer: vOptionalProp(vString()),
});

export const importSessionParamsValidator = vObj({ session: vString(), takeOver: vOptionalProp(vBoolean()) });

/** `workspace` has the shape of the `vscode.chatWorkspace` `createChat` `_meta` value. */
export const setChatWorkspaceParamsValidator = vObj({ chat: vString(), workspace: chatWorkspaceValueValidator });

class StringOrNullValidator extends ValidatorBase<string | null> {
	validate(content: unknown): { content: string | null; error: undefined } | { content: undefined; error: ValidationError } {
		return content === null || typeof content === 'string'
			? { content, error: undefined }
			: { content: undefined, error: { message: `Expected a string or null, but got ${typeof content}` } };
	}

	getJSONSchema(): IJSONSchema {
		return { type: ['string', 'null'] };
	}
}

/** Every property is required: `after` is the chat of `destination` to place the session's chat after, `null` places it first. */
export const moveSessionParamsValidator = vObj({ session: vString(), destination: vString(), after: new StringOrNullValidator() });

/** The host doesn't move sessions under other sessions: it doesn't advertise `vscode.sessionMove`. */
export class AgentHostSessionMoveUnsupportedError extends Error {
	constructor(message = 'This agent host can\'t move sessions under other sessions.') {
		super(message);
		this.name = 'AgentHostSessionMoveUnsupportedError';
	}
}
/** legacySessions are client-owned archive rows the host may also clean up, and require deleteHistory. */
export const deleteAutomationParamsValidator = vObj({
	automation: vString(),
	deleteHistory: vBoolean(),
	legacySessions: vOptionalProp(vArray(vString())),
	requestId: vOptionalProp(vString()),
});
export const acknowledgeAutomationDeletionParamsValidator = vObj({ requestId: vString() });

export const readSavedChatParamsValidator = vObj({ session: vString(), chat: vOptionalProp(vString()) });
export const completeSavedChatContinuationParamsValidator = vObj({ session: vString(), chat: vString(), identity: vString(), destination: vString() });
export const listAgentExtensionsParamsValidator = vObj({
	session: vOptionalProp(vString()),
	chat: vOptionalProp(vString()),
});
export const setAgentExtensionEnabledParamsValidator = vObj({
	extensionId: vString(),
	enabled: vBoolean(),
	session: vOptionalProp(vString()),
	chat: vOptionalProp(vString()),
});

export interface IAgentHostAgentExtensionInventoryResult {
	readonly mode: AgentExtensionMode;
	readonly extensions: readonly {
		readonly id: string;
		readonly name: string;
		readonly resource?: string;
		readonly source: AgentExtensionSource;
		readonly status: AgentExtensionStatus;
		readonly pluginName?: string;
	}[];
}

export interface IAgentHostGitHubEnvironmentRegistration {
	readonly environmentId?: string;
	readonly name: string;
}

export interface IAgentHostExtensionCommandMap extends IAgentHostCustomizationManagementCommandMap, IAgentHostCatalogManagementCommandMap {
	[SetSessionMcpServerEnabledMethod]: { params: ValidatorType<typeof setSessionMcpServerEnabledParamsValidator>; result: void };
	[ListManagedWorktreesExtensionMethod]: {
		params: ValidatorType<typeof listManagedWorktreesParamsValidator>;
		result: IAgentHostManagedWorktree[];
	};
	[CleanupManagedWorktreeExtensionMethod]: {
		params: ValidatorType<typeof cleanupManagedWorktreeParamsValidator>;
		result: void;
	};
	[SessionWorktreeCleanupExtensionMethod]: {
		params: ValidatorType<typeof sessionWorktreeCleanupParamsValidator>;
		result: IAgentHostWorktreeCleanupStatus;
	};
	[PrepareSessionWorktreeCleanupExtensionMethod]: {
		params: ValidatorType<typeof prepareSessionWorktreeCleanupParamsValidator>;
		result: void;
	};
	[MeasureWorktreeDiskUsageExtensionMethod]: {
		params: ValidatorType<typeof measureWorktreeDiskUsageParamsValidator>;
		/** Allocated regular-file bytes on the root volume, excluding files with links outside the measured worktree. */
		result: { sizeBytes?: number };
	};
	[CancelWorktreeDiskUsageExtensionMethod]: {
		params: ValidatorType<typeof cancelWorktreeDiskUsageParamsValidator>;
		result: void;
	};
	[RegisterGitHubEnvironmentExtensionMethod]: {
		params: ValidatorType<typeof registerGitHubEnvironmentParamsValidator>;
		result: IAgentHostGitHubEnvironmentRegistration;
	};
	[UnregisterGitHubEnvironmentExtensionMethod]: {
		params: ValidatorType<typeof unregisterGitHubEnvironmentParamsValidator>;
		result: void;
	};
	[ShareDevTunnelExtensionMethod]: { params: Record<string, never>; result: IAgentHostDevTunnel };
	[StopDevTunnelExtensionMethod]: { params: Record<string, never>; result: void };
	[RequestDevTunnelSignInExtensionMethod]: { params: Record<string, never>; result: void };
	[RequestGitHubEnvironmentServerExtensionMethod]: { params: Record<string, never>; result: { readonly connectionToken: string } };
	[InstallSandboxCertificateExtensionMethod]: { params: ValidatorType<typeof sandboxCertificateParamsValidator>; result: void };
	[RotateSandboxCertificateExtensionMethod]: { params: ValidatorType<typeof sandboxCertificateParamsValidator>; result: void };
	[RemoveSandboxCertificateExtensionMethod]: { params: ValidatorType<typeof sandboxCertificateParamsValidator>; result: void };
	[RefreshSandboxCertificateExtensionMethod]: { params: ValidatorType<typeof sandboxCertificateParamsValidator>; result: void };
	[CheckSandboxRequirementsExtensionMethod]: { params: ValidatorType<typeof sandboxRequirementsParamsValidator>; result: IAgentSandboxRequirementsReport };
	[VerifySandboxRequirementsExtensionMethod]: { params: ValidatorType<typeof sandboxRequirementsParamsValidator>; result: IAgentSandboxRequirementsVerification };
	[RestartAgentHostExtensionMethod]: { params: undefined; result: void };
	[ReadSavedChatExtensionMethod]: { params: ValidatorType<typeof readSavedChatParamsValidator>; result: IAgentHostSavedChatDto };
	[CompleteSavedChatContinuationExtensionMethod]: { params: ValidatorType<typeof completeSavedChatContinuationParamsValidator>; result: IAgentHostSavedChatContinuationResult };
	[DeleteAutomationExtensionMethod]: { params: ValidatorType<typeof deleteAutomationParamsValidator>; result: readonly string[] };
	[AcknowledgeAutomationDeletionExtensionMethod]: { params: ValidatorType<typeof acknowledgeAutomationDeletionParamsValidator>; result: void };
	[StageCreateSessionImportChunkExtensionMethod]: { params: ValidatorType<typeof stageCreateSessionImportChunkParamsValidator>; result: void };
	/**
	 * Resolves to the session's exact resource, which can differ from the requested one: the host may address an
	 * admitted session differently from its provider backing. Hosts that predate this resolve to nothing.
	 */
	[ImportSessionExtensionMethod]: { params: ValidatorType<typeof importSessionParamsValidator>; result: { readonly session?: string } | null | undefined };
	[MoveAgentHostSessionExtensionMethod]: { params: ValidatorType<typeof moveSessionParamsValidator>; result: { session: string } };
	[SetChatWorkspaceExtensionMethod]: { params: ValidatorType<typeof setChatWorkspaceParamsValidator>; result: void };
	[ReportAgentHostFirstResponseExtensionMethod]: { params: IAgentHostFirstResponseDiagnostic; result: void };
	[ReportChatUserInteractionExtensionMethod]: { params: IChatUserInteractionTiming; result: void };
	[ClientProxyChangedExtensionMethod]: { params: Record<string, never>; result: void };
	[ArtifactIntegrationExtensionMethod]: { params: ArtifactIntegrationRequest; result: ArtifactIntegrationResponse };
	[RegisterClientArtifactIntegrationsExtensionMethod]: { params: { readonly integrations: readonly ArtifactIntegrationDescriptor[] }; result: void };
	[ClientArtifactIntegrationUpdateExtensionMethod]: { params: ArtifactIntegrationUpdate; result: void };
	[ListAgentExtensionsExtensionMethod]: { params: ValidatorType<typeof listAgentExtensionsParamsValidator> | undefined; result: IAgentHostAgentExtensionInventoryResult };
	[SetAgentExtensionEnabledExtensionMethod]: { params: ValidatorType<typeof setAgentExtensionEnabledParamsValidator>; result: void };
	[DevContainerIsDockerAvailableExtensionMethod]: { params: undefined; result: boolean };
	[DevContainerGetEnginesExtensionMethod]: { params: ValidatorType<typeof devContainerGetEnginesParamsValidator>; result: ValidatorType<typeof devContainerEnginesResultValidator> };
	[DevContainerConnectExtensionMethod]: { params: ValidatorType<typeof devContainerConnectParamsValidator>; result: IDevContainerAgentHostConnectResult };
	[DevContainerDisconnectExtensionMethod]: { params: ValidatorType<typeof devContainerConnectionParamsValidator>; result: void };
	[DevContainerStopExtensionMethod]: { params: ValidatorType<typeof devContainerWorkspaceParamsValidator>; result: boolean };
	[DevContainerRemoveExtensionMethod]: { params: ValidatorType<typeof devContainerWorkspaceParamsValidator>; result: boolean };
	[DevContainerConnectEnvironmentExtensionMethod]: { params: ValidatorType<typeof devContainerConnectEnvironmentParamsValidator>; result: IDevContainerAgentHostConnectResult };
	[DevContainerRemoveEnvironmentExtensionMethod]: { params: ValidatorType<typeof devContainerEnvironmentParamsValidator>; result: boolean };
	[DevContainerListFolderContainersExtensionMethod]: { params: undefined; result: readonly IDevContainerHostFolderContainer[] };
	[DevContainerRelaySendExtensionMethod]: { params: ValidatorType<typeof devContainerRelayMessageValidator>; result: void };
	[RemoveSessionArtifactExtensionMethod]: {
		params: ValidatorType<typeof removeSessionArtifactParamsValidator>;
		result: void;
	};
	[DetachSessionsFromWorkspaceExtensionMethod]: {
		params: ValidatorType<typeof detachSessionsFromWorkspaceParamsValidator>;
		/** The sessions that were detached. */
		result: { sessions: string[] };
	};
	[StopBackgroundWorkExtensionMethod]: {
		params: ValidatorType<typeof stopBackgroundWorkParamsValidator>;
		/** `stopped` is false when the work had already finished or the host no longer tracks it. */
		result: { stopped: boolean };
	};
	[AnswerShellAuthenticationExtensionMethod]: {
		params: ValidatorType<typeof answerShellAuthenticationParamsValidator>;
		/** `delivered` is false when the prompt had already ended, for example because its command finished. */
		result: { delivered: boolean };
	};
	[AskDecisionsExtensionMethod]: {
		/** Validated with `agentDecisionsRequestValidator`. */
		params: IAgentDecisionsRequest;
		/** Rejects with the runtime's typed failure in the error's `data.kind`; see `agentDecisionErrorData`. */
		result: IAgentDecisionsResult;
	};
	'shutdown': { params: undefined; result: void };
	'getNetworkDiagnosticsInfo': { params: undefined; result: IAgentHostNetworkDiagnosticsInfo };
	'getManagedSettingsDiagnostics': { params: undefined; result: readonly IAgentHostManagedSettingsDiagnostics[] };
	'diagnosticsFetch': { params: { url: string }; result: IAgentHostNetworkFetchResult };
	[GetAgentHostSessionStateFileExtensionMethod]: {
		params: { session: string; chat?: string };
		result: { resource?: string };
	};
	[CreateAgentHostDetachedWorktreeExtensionMethod]: {
		params: { session: string; prompt: string };
		result: { handle: string; resource: string };
	};
	[ClaimAgentHostDetachedWorktreeExtensionMethod]: {
		params: { handle: string };
		result: void;
	};
	[SetAgentHostDetachedWorktreeArchivedExtensionMethod]: {
		params: { handle: string; archived: boolean };
		result: void;
	};
	[DeleteAgentHostDetachedWorktreeExtensionMethod]: {
		params: { handle: string };
		result: void;
	};
	[ReconcileAgentHostDetachedWorktreesExtensionMethod]: {
		params: { scope: string; activeHandles: string[] };
		result: void;
	};
	[CollectAgentHostDebugLogsExtensionMethod]: {
		params: CollectAgentHostDebugLogsParams;
		result: { kind: AgentHostDebugLogsArtifactKind; resource: string; providerLogsIncluded: boolean; size: number; uncompressedSize: number; entries: readonly { path: string; size: number }[] };
	};
	[ReadAgentHostDebugLogsChunkExtensionMethod]: {
		params: { resource: string; position: number };
		/** `data` is base64; at most `AGENT_HOST_DEBUG_LOGS_CHUNK_BYTES` decoded bytes. */
		result: { data: string; eof: boolean };
	};
	[CancelAgentHostDebugLogsExtensionMethod]: {
		params: { progressToken: string };
		result: void;
	};
}

export interface IAgentHostExtensionNotificationMap {
	[ArtifactIntegrationUpdateNotification]: ArtifactIntegrationUpdate;
	[GitHubEnvironmentChangedNotification]: IAgentHostGitHubEnvironmentStatus;
	[DevTunnelChangedNotification]: IAgentHostDevTunnelStatus;
	[DevContainerRelayMessageNotification]: ValidatorType<typeof devContainerRelayMessageValidator>;
	[DevContainerRelayCloseNotification]: ValidatorType<typeof devContainerConnectionParamsValidator>;
	[DevContainerCloseConnectionNotification]: ValidatorType<typeof devContainerConnectionParamsValidator>;
	[DevContainerOutputNotification]: ValidatorType<typeof devContainerRelayMessageValidator>;
	[DevContainerSandboxSupportNotification]: ValidatorType<typeof devContainerSandboxSupportValidator>;
	[DevContainerUserStateNotification]: ValidatorType<typeof devContainerUserStateValidator>;
	[DevContainerConnectFailureNotification]: ValidatorType<typeof devContainerConnectFailureValidator>;
	[ClientForwardingDataNotification]: ValidatorType<typeof clientForwardingDataParamsValidator>;
	[ClientForwardingCloseNotification]: ValidatorType<typeof clientForwardingCloseParamsValidator>;
	[SecondaryAssignmentContextChangedNotification]: ISecondaryAssignmentContextChangedParams;
}

export interface IAgentHostWorkspaceTrustRequest {
	readonly workspace: string;
	readonly trustedParent?: string;
}

/**
 * Asks a client to silently supply a token for an MCP server challenge raised
 * in a session no client is attending, such as an automation run. Clients
 * MUST NOT prompt; they push any token they already hold through the regular
 * `authenticate` command before responding.
 */
export interface IAgentHostMcpAuthenticationRequest {
	/** Absent from hosts that predate targeted MCP authentication. */
	readonly target?: McpServerAuthenticateTarget;
	readonly serverName: string;
	readonly auth: McpAuthRequirement;
}

export interface IAgentHostExtensionServerCommandMap {
	[LoadClientCertificatesExtensionMethod]: { params: Record<string, never>; result: ValidatorType<typeof loadClientCertificatesResultValidator> };
	[ResolveClientProxyExtensionMethod]: { params: ValidatorType<typeof resolveClientProxyParamsValidator>; result: ValidatorType<typeof resolveClientProxyResultValidator> };
	[LookupClientProxyKerberosAuthorizationExtensionMethod]: {
		params: ValidatorType<typeof lookupClientProxyKerberosAuthorizationParamsValidator>;
		result: ValidatorType<typeof lookupClientProxyKerberosAuthorizationResultValidator>;
	};
	[LookupClientProxyBasicAuthorizationExtensionMethod]: {
		params: ValidatorType<typeof lookupClientProxyBasicAuthorizationParamsValidator>;
		result: ValidatorType<typeof lookupClientProxyBasicAuthorizationResultValidator>;
	};
	[RequestAgentHostWorkspaceTrustExtensionMethod]: {
		params: IAgentHostWorkspaceTrustRequest;
		result: { trusted: boolean };
	};
	[ClientArtifactIntegrationExtensionMethod]: {
		params: ArtifactIntegrationRequest;
		result: ArtifactIntegrationResponse;
	};
	[RequestAgentHostMcpAuthenticationExtensionMethod]: {
		params: IAgentHostMcpAuthenticationRequest;
		result: { authenticated: boolean };
	};
	[ListClientRecentFoldersExtensionMethod]: { params: Record<string, never>; result: ValidatorType<typeof listClientRecentFoldersResultValidator> };
	[DescribeClientForwardingExtensionMethod]: { params: Record<string, never>; result: ValidatorType<typeof describeClientForwardingResultValidator> };
	[OpenClientForwardingExtensionMethod]: { params: ValidatorType<typeof openClientForwardingParamsValidator>; result: Record<string, never> };
	[ClientGitCredentialExtensionMethod]: { params: ValidatorType<typeof clientGitCredentialParamsValidator>; result: ValidatorType<typeof clientGitCredentialResultValidator> };
	[ClientGpgKeysExtensionMethod]: { params: Record<string, never>; result: ValidatorType<typeof clientGpgKeysResultValidator> };
	[ClientGitConfigExtensionMethod]: { params: Record<string, never>; result: ValidatorType<typeof clientGitConfigResultValidator> };
}
