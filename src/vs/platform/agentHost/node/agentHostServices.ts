/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SyncDescriptor } from '../../instantiation/common/descriptors.js';
import { ArtifactIntegrationRegistry, IArtifactIntegrationRegistry } from '../../artifactIntegrations/common/artifactIntegrationRegistry.js';
import { AgentHostArtifactEventService, IAgentHostArtifactEventService } from './artifactIntegrations/agentHostArtifactRuntime.js';
import { AgentHostArtifactIntegrationDirectory, IAgentHostArtifactIntegrationDirectory } from './artifactIntegrations/agentHostArtifactIntegrationDirectory.js';
import { ServiceCollection } from '../../instantiation/common/serviceCollection.js';
import { ICopilotHomeService } from '../../environment/common/copilotHome.js';
import { CopilotHomeService } from '../../environment/node/copilotHomeService.js';
import { AgentHostGitHubService, IAgentHostGitHubService } from './agentHostGitHubService.js';
import type { GitHubServiceOptions } from '../../github/common/githubTypes.js';
import { ISandboxHelperService } from '../../sandbox/common/sandboxHelperService.js';
import { SandboxHelperService } from '../../sandbox/node/sandboxHelper.js';
import { URI } from '../../../base/common/uri.js';
import { dirname, joinPath } from '../../../base/common/resources.js';
import { IAgentPluginManager } from '../common/agentPluginManager.js';
import { IDiffComputeService } from '../common/diffComputeService.js';
import { IAgentEditAttributionService } from '../common/fileEditAttribution.js';
import { IAgentHostGitService } from '../common/agentHostGitService.js';
import { IAgentHostOTelService } from '../common/otel/agentHostOTelService.js';
import { IAgentHostChangesetOperationService } from '../common/agentHostChangesetOperationService.js';
import { IAgentHostChangesetService } from '../common/agentHostChangesetService.js';
import { IAgentHostChangesetSubscriptionService } from '../common/agentHostChangesetSubscriptionService.js';
import { IAgentHostChatContributions } from '../common/agentHostChatContributionsService.js';
import { IAgentHostCheckpointService } from '../common/agentHostCheckpointService.js';
import { IAgentHostGitStateService } from '../common/agentHostGitStateService.js';
import { IAgentHostSessionStateStore } from '../common/agentHostSessionStateStore.js';
import { ISessionSandboxPathService, SessionSandboxPathService } from './sessionSandboxPathService.js';
import { IWorkspaceSandboxPathService, WorkspaceSandboxPathService } from './workspaceSandboxPathService.js';
import { IAgentHostReviewService } from '../common/agentHostReviewService.js';
import { IAgentHostSubscriptionService } from '../common/agentHostSubscriptionService.js';
import { CopilotApiService, ICopilotApiService } from './shared/copilotApiService.js';
import { CopilotAccountService, ICopilotAccountService } from './copilot/copilotAccountService.js';
import { AgentHostUtilityModelService, IAgentHostUtilityModelService } from './agentHostUtilityModelService.js';
import { AgentHostFileMonitorService, IAgentHostFileMonitorService } from './agentHostFileMonitorService.js';
import { AgentHostGitService } from './agentHostGitService.js';
import { AgentPluginManager } from './agentPluginManager.js';
import { AgentSdkDownloader, IAgentSdkDownloader } from './agentSdkDownloader.js';
import { IByokLmBridgeRegistry } from './byokLmBridgeRegistry.js';
import { ClaudeAgentSdkService, IClaudeAgentSdkService } from './claude/claudeAgentSdkService.js';
import { ClaudeProxyService, IClaudeProxyService } from './claude/claudeProxyService.js';
import { ByokLmProxyService, IByokLmProxyService, NullByokLmProxyService } from './copilot/byokLmProxyService.js';
import { ILocalModelSetupService, LocalModelSetupService, NullLocalModelSetupService } from './copilot/localModelBridge/localModelSetupService.js';
import { CodexProxyService, ICodexProxyService } from './codex/codexProxyService.js';
import { NodeWorkerDiffComputeService } from './diffComputeService.js';
import { NetworkDiagnosticsService, INetworkDiagnosticsService } from './networkDiagnosticsService.js';
import { AgentHostOTelService } from './otel/agentHostOTelService.js';
import { AgentHostChangesetOperationService } from './agentHostChangesetOperationService.js';
import { AgentHostChangesetService } from './agentHostChangesetService.js';
import { AgentHostChangesetSubscriptionService } from './agentHostChangesetSubscriptionService.js';
import { AgentHostChatContributions } from './agentHostChatContributionsService.js';
import { AgentHostChatOwnershipService, IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';
import { AgentHostDatabase, IAgentHostDatabase } from './agentHostDatabase.js';
import { AgentHostFileEditCoordinator, IAgentHostFileEditCoordinator } from './agentHostFileEditCoordinator.js';
import { AgentHostToolFileEncodingService, IAgentHostToolFileEncodingService } from './shared/toolFileEncoding.js';
import { AgentSessionRegistry, IAgentSessionRegistry } from './agentSessionRegistry.js';
import { AgentHostCheckpointService } from './agentHostCheckpointService.js';
import { AgentHostCompletions, IAgentHostCompletions } from './agentHostCompletions.js';
import { AgentHostResourceProviders, IAgentHostResourceProviders } from './agentHostResourceProviders.js';
import { AgentHostCustomizationEnablementService, IAgentHostCustomizationEnablementService } from './agentHostCustomizationEnablementService.js';
import { AgentHostGitStateService } from './agentHostGitStateService.js';
import { AgentHostSessionStateStore, SESSION_STATE_MIRROR_FLUSH_DELAY } from './agentHostSessionStateStore.js';
import { AgentHostPromptCache, IAgentHostPromptCache } from './agentHostPromptCache.js';
import { AgentHostPullRequestStatusService, IAgentHostPullRequestStatusService } from './agentHostPullRequestStatusService.js';
import { AgentHostReviewService } from './agentHostReviewService.js';
import { AgentHostSubscriptionService } from './agentHostSubscriptionService.js';
import { AgentHostSessionTitleSignal, IAgentHostSessionTitleSignal } from './agentHostSessionTitleSignal.js';
import { AgentHostSessionOpenTelemetry, IAgentHostSessionOpenTelemetry } from './agentHostSessionOpenTelemetry.js';
import { AgentHostStorageService, IAgentHostStorageService } from './agentHostStorageService.js';
import { AgentHostTerminalManager, IAgentHostTerminalManager } from './agentHostTerminalManager.js';
import { AgentHostTelemetryReporter, IAgentHostTelemetryReporter } from './agentHostTelemetryReporter.js';
import { AgentHostToolCallTracker, IAgentHostToolCallTracker } from './agentHostToolCallTracker.js';
import { AgentHostTurnTracker, IAgentHostTurnTracker } from './agentHostTurnTracker.js';
import { AgentHostSessionPromptService, IAgentHostSessionPromptService } from './agentHostSessionPromptService.js';
import { AgentHostProviderService, IAgentHostProviderService } from './agentHostProviderService.js';
import { AgentHostChatInputService, IAgentHostChatInputService } from './agentHostChatInputService.js';
import { AdditionalWorktreeLifecycleService, IAdditionalWorktreeLifecycleService } from './chatContributions/additionalWorktreeLifecycle/additionalWorktreeLifecycleService.js';
import { AgentEditAttributionService } from './shared/agentEditAttributionService.js';
import { EditArcReporterService, IEditArcReporterService } from './shared/editArcReporter.js';
import { EditSurvivalReporterFactory, IEditSurvivalReporterFactory } from './shared/editSurvivalReporter.js';
import { IAgentHostWorktreeIsolation, WorktreeIsolation } from './shared/worktreeIsolation.js';
import { AgentHostWorktreeCleanupService, IAgentHostWorktreeCleanupService } from './agentHostWorktreeCleanupService.js';
import { AgentHostWorktreeDiskUsageService, IAgentHostWorktreeDiskUsageService } from './worktreeDiskUsage.js';
import { AgentHostPullRequestResolver, IAgentHostPullRequestResolver } from './shared/pullRequestResolver.js';
import { AgentBranchNameGenerator, IAgentBranchNameGenerator } from './shared/agentBranchNameGenerator.js';
import { CopilotUtilityModelService, ICopilotUtilityModelService } from './shared/copilotUtilityModelService.js';
import { AgentHostTurnService, IAgentHostTurnService } from './agentHostTurnService.js';
import { IDevContainerAgentHostMainService } from '../common/devContainerAgentHost.js';
import { RemoteDevContainerAgentHostService } from './devContainerAgentHostService.js';
import { AgentHostClientForwardingService, IAgentHostClientForwardingService } from './agentHostClientForwarding.js';
import { AgentHostLaunchKind } from '../common/agentHostTelemetry.js';
import { AgentHostStartupMarks, AgentHostStartupPerformance, IAgentHostStartupPerformance } from './agentHostStartupPerformance.js';

export interface IAgentHostCoreServiceInputs {
	readonly storageResource: URI | undefined;
	readonly rootConfigResource?: URI;
	readonly orchestratorDatabase?: IAgentHostDatabase;
	readonly fetchFn: typeof globalThis.fetch;
	readonly gitHubServiceOptions: Omit<GitHubServiceOptions, 'credentialProvider'>;
	readonly copilotApiService?: ICopilotApiService;
	readonly copilotUtilityModelService?: ICopilotUtilityModelService;
	readonly hostLaunchKind?: AgentHostLaunchKind;
	readonly startupMarks?: AgentHostStartupMarks;
}

export function registerAgentHostCoreServices(services: ServiceCollection, inputs: IAgentHostCoreServiceInputs): void {
	const databasePath = inputs.rootConfigResource
		? joinPath(dirname(inputs.rootConfigResource), 'agent-host.db').fsPath
		: ':memory:';
	services.set(IAgentHostDatabase, inputs.orchestratorDatabase ?? new SyncDescriptor(AgentHostDatabase, [databasePath]));
	services.set(IAgentSessionRegistry, new SyncDescriptor(AgentSessionRegistry));
	services.set(IArtifactIntegrationRegistry, new SyncDescriptor(ArtifactIntegrationRegistry));
	services.set(IAgentHostArtifactEventService, new SyncDescriptor(AgentHostArtifactEventService));
	services.set(IAgentHostArtifactIntegrationDirectory, new SyncDescriptor(AgentHostArtifactIntegrationDirectory));
	services.set(IAgentHostFileMonitorService, new SyncDescriptor(AgentHostFileMonitorService));
	services.set(INetworkDiagnosticsService, new SyncDescriptor(NetworkDiagnosticsService));
	services.set(IDiffComputeService, new SyncDescriptor(NodeWorkerDiffComputeService));
	services.set(IAgentEditAttributionService, new SyncDescriptor(AgentEditAttributionService, [undefined, undefined]));
	services.set(IEditSurvivalReporterFactory, new SyncDescriptor(EditSurvivalReporterFactory));
	services.set(IEditArcReporterService, new SyncDescriptor(EditArcReporterService, [undefined]));
	services.set(IAgentHostStorageService, new SyncDescriptor(AgentHostStorageService, [inputs.storageResource]));
	services.set(IAgentHostGitHubService, new SyncDescriptor(AgentHostGitHubService, [inputs.gitHubServiceOptions]));
	services.set(ICopilotApiService, inputs.copilotApiService ?? new SyncDescriptor(CopilotApiService, [inputs.fetchFn]));
	services.set(IAgentHostCustomizationEnablementService, new SyncDescriptor(AgentHostCustomizationEnablementService));
	services.set(IAgentHostSessionStateStore, new SyncDescriptor(AgentHostSessionStateStore, [SESSION_STATE_MIRROR_FLUSH_DELAY]));
	services.set(ISessionSandboxPathService, new SyncDescriptor(SessionSandboxPathService));
	services.set(IWorkspaceSandboxPathService, new SyncDescriptor(WorkspaceSandboxPathService));
	services.set(IAgentHostGitStateService, new SyncDescriptor(AgentHostGitStateService));
	services.set(IAgentHostCheckpointService, new SyncDescriptor(AgentHostCheckpointService));
	services.set(IAgentHostPromptCache, new SyncDescriptor(AgentHostPromptCache));
	services.set(IAgentHostSessionTitleSignal, new SyncDescriptor(AgentHostSessionTitleSignal));
	services.set(IAgentHostSessionOpenTelemetry, new SyncDescriptor(AgentHostSessionOpenTelemetry));
	services.set(IAgentHostChangesetSubscriptionService, new SyncDescriptor(AgentHostChangesetSubscriptionService));
	services.set(IAgentHostPullRequestStatusService, new SyncDescriptor(AgentHostPullRequestStatusService));
	services.set(IAgentHostChatOwnershipService, new SyncDescriptor(AgentHostChatOwnershipService));
	services.set(IAgentHostSubscriptionService, new SyncDescriptor(AgentHostSubscriptionService));
	services.set(IAgentHostChangesetOperationService, new SyncDescriptor(AgentHostChangesetOperationService));
	services.set(IAgentHostFileEditCoordinator, new SyncDescriptor(AgentHostFileEditCoordinator));
	services.set(IAgentHostToolFileEncodingService, new SyncDescriptor(AgentHostToolFileEncodingService, [undefined]));
	services.set(IAgentHostReviewService, new SyncDescriptor(AgentHostReviewService));
	services.set(IAgentHostChangesetService, new SyncDescriptor(AgentHostChangesetService));
	services.set(IAgentHostCompletions, new SyncDescriptor(AgentHostCompletions));
	services.set(IAgentHostResourceProviders, new SyncDescriptor(AgentHostResourceProviders));
	services.set(IAgentHostWorktreeDiskUsageService, new SyncDescriptor(AgentHostWorktreeDiskUsageService, [undefined]));
	services.set(IAgentHostTerminalManager, new SyncDescriptor(AgentHostTerminalManager));
	services.set(IAgentHostSessionPromptService, new SyncDescriptor(AgentHostSessionPromptService));
	services.set(IAgentHostChatContributions, new SyncDescriptor(AgentHostChatContributions));
	services.set(IAgentHostTurnService, new SyncDescriptor(AgentHostTurnService));
	services.set(IAgentHostTelemetryReporter, new SyncDescriptor(AgentHostTelemetryReporter));
	services.set(IAgentHostStartupPerformance, new SyncDescriptor(AgentHostStartupPerformance, [inputs.hostLaunchKind ?? AgentHostLaunchKind.Unknown, inputs.startupMarks]));
	services.set(IAgentHostTurnTracker, new SyncDescriptor(AgentHostTurnTracker));
	services.set(IAgentHostToolCallTracker, new SyncDescriptor(AgentHostToolCallTracker));
	services.set(IAgentHostProviderService, new SyncDescriptor(AgentHostProviderService));
	services.set(IAgentHostChatInputService, new SyncDescriptor(AgentHostChatInputService));
	services.set(ICopilotUtilityModelService, inputs.copilotUtilityModelService ?? new SyncDescriptor(CopilotUtilityModelService));
	services.set(IAgentBranchNameGenerator, new SyncDescriptor(AgentBranchNameGenerator));
	services.set(IAgentHostPullRequestResolver, new SyncDescriptor(AgentHostPullRequestResolver));
	services.set(IAgentHostWorktreeIsolation, new SyncDescriptor(WorktreeIsolation));
	services.set(IAgentHostWorktreeCleanupService, new SyncDescriptor(AgentHostWorktreeCleanupService, [undefined]));
	services.set(IAdditionalWorktreeLifecycleService, new SyncDescriptor(AdditionalWorktreeLifecycleService));
}

export interface IAgentHostHostServiceInputs {
	readonly userDataPath: URI;
	readonly fetchFn: typeof globalThis.fetch;
	readonly byok: { readonly kind: 'renderer'; readonly bridgeRegistry: IByokLmBridgeRegistry } | { readonly kind: 'unavailable' };
	/** On-device models run only in the local utility-process host; other hosts get the null implementation. */
	readonly localModel?: { readonly kind: 'localUtilityProcess' } | { readonly kind: 'unavailable' };
}

export function registerAgentHostHostServices(services: ServiceCollection, inputs: IAgentHostHostServiceInputs): void {
	services.set(ICopilotHomeService, new SyncDescriptor(CopilotHomeService));
	services.set(ICopilotAccountService, new SyncDescriptor(CopilotAccountService));
	services.set(IDevContainerAgentHostMainService, new SyncDescriptor(RemoteDevContainerAgentHostService));
	services.set(IAgentHostClientForwardingService, new SyncDescriptor(AgentHostClientForwardingService, [undefined, undefined]));
	services.set(ISandboxHelperService, new SyncDescriptor(SandboxHelperService));
	services.set(IAgentHostGitService, new SyncDescriptor(AgentHostGitService));
	services.set(IAgentPluginManager, new SyncDescriptor(AgentPluginManager, [inputs.userDataPath]));
	services.set(IAgentSdkDownloader, new SyncDescriptor(AgentSdkDownloader));
	services.set(IClaudeAgentSdkService, new SyncDescriptor(ClaudeAgentSdkService));
	services.set(IClaudeProxyService, new SyncDescriptor(ClaudeProxyService));
	services.set(ICodexProxyService, new SyncDescriptor(CodexProxyService, [undefined]));
	services.set(IAgentHostOTelService, new SyncDescriptor(AgentHostOTelService, [{ fetchFn: inputs.fetchFn }]));
	services.set(IAgentHostUtilityModelService, new SyncDescriptor(AgentHostUtilityModelService, [inputs.byok.kind === 'renderer']));
	services.set(
		IByokLmProxyService,
		inputs.byok.kind === 'renderer' ? new SyncDescriptor(ByokLmProxyService) : new NullByokLmProxyService(),
	);
	services.set(
		ILocalModelSetupService,
		inputs.localModel?.kind === 'localUtilityProcess' ? new SyncDescriptor(LocalModelSetupService) : new NullLocalModelSetupService(),
	);
}
