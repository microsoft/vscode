/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IOtlpLogRecord, OtlpLogLevelName } from '../../common/otlp/otlpLogEmitter.js';
import { IAgentHostSessionStateStore, SessionStateMirrorFlush } from '../../common/agentHostSessionStateStore.js';
import { CopilotClient, RuntimeConnection, type CopilotClientOptions, type CopilotSession, type ExtensionLaunchProviderResolveRequest, type GitHubTelemetryNotification, type NetworkAuthenticateBasicRequest, type NetworkAuthenticateBasicResult, type NetworkConfig, type SessionMetadata, type SessionMode as CopilotSdkMode } from '@microsoft/copilot-sdk';
import { constants as fsConstants } from 'fs';
import * as fs from 'fs/promises';
import * as os from 'os';
import { CancelablePromise, createCancelablePromise, DeferredPromise, Delayer, disposableTimeout, Limiter, Promises, raceCancellation, raceCancellationError, raceTimeout, Sequencer, SequencerByKey, Throttler, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { arrayEquals, structuralEquals } from '../../../../base/common/equals.js';
import { CancellationError, getErrorCode, getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { combinedDisposable, Disposable, DisposableMap, DisposableResourceMap, DisposableSet, DisposableStore, type IDisposable, type IReference, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { LinkedMap, LRUCache, ResourceMap, ResourceSet, Touch } from '../../../../base/common/map.js';
import { FileAccess, Schemas } from '../../../../base/common/network.js';
import { equals } from '../../../../base/common/objects.js';
import { autorun, derived, derivedOpts, observableValue, observableValueOpts, runOnChange, transaction, type IObservable, type IReader, type ISettableObservable } from '../../../../base/common/observable.js';
import { delimiter, dirname, isAbsolute, join } from '../../../../base/common/path.js';
import { basename as resourceBasename, extUriBiasedIgnorePathCase, getComparisonKey, isEqual, isEqualOrParent, joinPath as resourceJoinPath, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { hasKey, isDefined } from '../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { parseFrontMatter, parse as parseYaml, type YamlParseError } from '../../../../base/common/yaml.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { isManagedGovernanceActiveInLayers, isThirdPartyHarnessDeniedByManagedSettings, normalizeManagedSettings } from '../../../policy/common/copilotManagedSettings.js';
import { CopilotForkTiming } from './copilotForkTiming.js';
import { isCopilotJournalCorruptionError, recoverCopilotSessionHistory } from './copilotSessionHistoryRecovery.js';
import { readCopilotRepositoryPluginEnablement, setCopilotRepositoryPluginEnabled } from './copilotRepositoryPluginSettings.js';
import { readRuntimePluginEnablement, withRuntimePluginEnablement } from '../../common/meta/pluginEnablementMeta.js';
import { withCustomizationTeamProvided } from '../../common/meta/customizationTeamMeta.js';
import { toCopilotAccountModelCatalog } from './copilotAccountModelCatalog.js';
import { hasModelResponsesCapability, withModelHiddenMeta, withModelResponsesCapabilityMeta } from '../../common/meta/agentModelResponsesMeta.js';
import { validateCopilotModelResponse } from './copilotModelResponses.js';
import { rgDiskPath } from '../../../../base/node/ripgrep.js';
import { Promises as FsPromises } from '../../../../base/node/pfs.js';
import { detectLibcSync } from '../../../../base/node/libc.js';
import { localize } from '../../../../nls.js';
import { IParsedAgent, IParsedPlugin, IParsedRule, parsePlugin, PluginFormat, type IMcpServerDefinition } from '../../../agentPlugins/common/pluginParsers.js';
import { IFileService } from '../../../files/common/files.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService, LogLevel } from '../../../log/common/log.js';
import type { IMcpServerConfiguration } from '../../../mcp/common/mcpPlatformTypes.js';
import { IRequestService } from '../../../request/common/request.js';
import { IProductService } from '../../../product/common/productService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { IAgentHostStartupPerformance } from '../agentHostStartupPerformance.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { workspacelessChatsRoot, workspacelessScratchDir } from '../../common/workspacelessScratchDir.js';
import { IAgentHostCheckpointService } from '../../common/agentHostCheckpointService.js';
import { isScopedCredentialUsable, type IAgentHostCredentialSource, type IAgentHostScopedCredential } from '../../common/agentHostCredentials.js';
import type { AgentHostPrewarmSkipReason, IAgentHostClientTelemetryContext, IAgentProviderSendStageRecorder } from '../../common/agentHostTelemetry.js';
import { IAgentHostReviewService } from '../../common/agentHostReviewService.js';
import { createPricingMetaFromBilling, hasLongContextSurcharge, collectAutoTierPromotions, normalizeCAPIBilling, withAgentModelRouterRoutesMeta, withAgentModelRouterSwitchingMeta, withAgentModelAutoTierPromotionsMeta, withAgentModelAutoTiersMeta, withAgentModelExperimentalMeta, withAgentModelFusionMeta, type IAgentModelAutoTierPromotion, type ICAPIModelBilling } from '../../common/meta/agentModelMeta.js';
import { agentModelConfigurationReportKey, createContextSizeConfigSchemaProperty } from '../../common/agentModelConfiguration.js';
import { createAgentModelNoticesMeta } from '../../common/agentModelNotices.js';
import { createAgentModelByokMeta } from '../../common/agentModelByokMeta.js';
import { AgentHostConfigKey, agentHostCustomizationConfigSchema, toContainerCustomization } from '../../common/agentHostCustomizationConfig.js';
import { CopilotCliConfigKey, CopilotCliVSCodeAssignmentContextKey, copilotCliConfigSchema, COPILOT_HYDRA_FUSION_MODEL_IDS, DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL, DEFAULT_COPILOT_RUBBER_DUCK_ENABLED, isCopilotHydraFusionModelId, normalizeCopilotPolicyHelperConfig, normalizeCopilotPolicyHelperFailureMode, normalizeSkillCharBudget, type CopilotSdkLogLevelSetting } from '../../common/copilotCliConfig.js';
import { agentModelCatalogErrorKey, agentModelCatalogStatusKey, type AgentModelCatalogStatus } from '../../common/agentModelCatalogStatus.js';
import { AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostGlobalAutoApproveEnabledConfigKey, AgentHostByokModelsEnabledConfigKey, AgentHostMcpConnectorsEnabledConfigKey, AgentHostMcpServersConfigKey, AgentHostMcpGalleryServiceUrlConfigKey, AgentHostGitHubMcpServerEnabledConfigKey, AgentHostComputerUseEnabledConfigKey, AgentHostBrowserUseEnabledConfigKey, AgentHostSystemProxyEnabledConfigKey, AgentHostProxyConfigKey, agentHostProxyConfigSchema, AutoApproveLevel, SessionMode, migrateLegacyAutopilotConfig, AgentHostWorkspaceTrustConfigKey, platformRootSchema, platformSessionSchema, type AgentHostMcpServers } from '../../common/agentHostSchema.js';
import { getCopilotApprovalConfig, getCopilotApprovalPolicy } from './copilotApprovalPolicy.js';
import { CopilotEntraAuthentication, copilotEntraDiscoveryMetadata } from './copilotEntraAuthentication.js';
import { ICopilotAccountService } from './copilotAccountService.js';
import { IAgentHostAuthenticationService } from '../agentHostAuthenticationService.js';
import { getRemainingTimeInSeconds } from '../../../../base/common/date.js';
import { isMicrosoftCopilotAccountContext, type CopilotAccountContext } from '../../common/copilotAccountContext.js';
import { copilotGitHubClientId } from '../../common/copilotEntraAuthentication.js';
import { AGENT_HOST_COPILOT_CLIENT_NAME, CopilotManagedSettingsResolver, resolveCopilotManagedSettings } from './copilotManagedSettings.js';
import { toCopilotRuntimeOpenSslErrorInfo } from './copilotRuntimeOpenSsl.js';
import { toCopilotMessageSource } from './copilotMessageSource.js';
import type { AgentMessageProvenance } from '../../common/agentMessageProvenance.js';
import { hasCopilotManagedAutoPreference, omitCopilotManagedModelDefaults, projectCopilotManagedModelConfiguration } from './copilotManagedModelConfiguration.js';
import { CopilotProjectExtensionLaunchPolicy, ICopilotProjectExtensionTrustChange } from './copilotProjectExtensionLaunchPolicy.js';
import { buildCopilotBuiltinAgentsContainer, COPILOT_BUILTIN_AGENT_NAMES_BY_URI, CopilotBuiltinAgentsStore, COPILOT_BUILTIN_AGENTS, getCopilotBuiltinAgentUri } from './copilotBuiltinAgents.js';
import { buildCopilotBuiltinSkillsContainer } from './copilotBuiltinSkills.js';
import { AGENT_HOST_FILE_SCHEME, IAgentPluginManager, ISyncedCustomization } from '../../common/agentPluginManager.js';
import { withCustomizationSourceUri } from '../../common/meta/agentCustomizationMeta.js';
import type { IAgentChatInputResponseMeta } from '../../common/meta/agentChatInputResponseMeta.js';
import { decodeProviderData, encodeProviderData, type IPersistedChat } from '../agentChatBackings.js';
import { type IAgentPluginInstallation, type IAgentTelemetryContext, type AgentCanvasDefinitionSnapshot, AgentChatOperationContext, type AgentProvider, AgentSession, fixedChatOwnerRef, getChatSurfaceOptions, type IAgentChatOwnerRef, isAgentChatDefaultChat, resolveSessionBackedStorage, AgentSignal, AuthenticateParams, CLAUDE_AGENT_PROVIDER_ID, CODEX_AGENT_PROVIDER_ID, COPILOT_CLI_AGENT_PROVIDER_ID, IActiveClient, IAgent, IAgentChatAdoptionResult, type IAgentAdoptedWorktree, type IAgentCanvasCloseRequest, type IAgentCanvasOpenRequest, type AgentCanvasOpenAnswer, type AgentCanvasOpenResult, type IAgentExtensionConsentRequest, type IAgentChatCanvasWatchHost, IAgentChatConfigCompletionsParams, IAgentChatContext, type IAgentChatMetadataOptions, type IAgentChatWorkingDirectoryOptions, type IAgentChatReleaseOptions, IAgentChatSessionSettings, IAgentChatDataChange, IAgentChatMetadata, IAgentChats, IAgentLegacyChat, IAgentCreateChatOptions, IAgentCreateChatResult, IAgentCustomizationInstallation, IAgentCustomizationInstallationApplyRequest, IAgentCustomizationInstallationApplyResult, IAgentCustomizationInstallationPreparation, IAgentCustomizationInstallationRequest, IAgentCustomizationMarketplaceSearchRequest, IAgentCustomizationMarketplaceSearchResult, IAgentDescriptor, IAgentDiscoveredChat, type IAgentExtensionInfo, type IAgentExtensionInventory, IAgentListedChat, IAgentHostManagedSettingsSnapshot, IAgentHostNetworkEndpoint, IAgentKnownSessionsFilter, type IAgentManagedPluginRetryEntry, IAgentMaterializeChatEvent, IAgentModelInfo, type IAgentPendingMessageSender, type IAgentPermissionResponseContext, type IAgentPluginInstallRequest, type IAgentPluginMarketplace, type IAgentPluginMarketplaceItem, type IAgentPluginMarketplaceRefreshResult, type IAgentPluginMarketplaceRemoveResult, type IAgentPluginUninstallRequest, type IAgentPluginUpdateCheck, type IAgentPluginUpdateResult, type IAgentPrepareChatResult, IAgentResolveChatConfigParams, type IAgentSandboxRequirementsReport, type IAgentSandboxRequirementsVerification, IAgentSessionProjectInfo, IAgentSpawnChatEvent, IMcpNotification, isAgentExtensionEnabledAndSettled, SubagentChatSignal, resolveAgentChatContext, resolveAgentHostCustomizations, resolveAgentHostInstructions, resolveSubagentChatParent, type IAgentTurnDiagnosticSnapshot, type IAgentTurnTokenUsage, type IAgentChatSessionEvent, type IAgentImportChatOptions, type IAgentImportedChat, type IAgentTurnModelRequest, type IAgentTurnModelResolution, type IAgentChatHistoryChange, type IAgentPrewarmClaim, type IAgentWarmChatSelection, type IAgentModelSource, type IAgentModelSourceDescription, AgentModelSourceUnavailableError, type IAgentCompletionRequest, type IAgentCompletionResult, type IAgentUtilityModelCompletionResult, AgentModelResponseError, type AgentModelResponseOutputAction, type IAgentModelResponseRequest } from '../../common/agent.js';
import { createModelRouterModelMeta, DecisionsApiFeatureFlag, MODEL_ROUTER_FOLDER, MODEL_ROUTER_MAX_FILE_BYTES, MODEL_ROUTER_MODEL_SOURCE_FORMAT, resolveModelRouter, summarizeModelRouterRoutes, userModelRouterFolder } from '../../common/modelRouter.js';
import { UserModelRouterSource } from '../../common/modelRouterFiles.js';
import { resolveModelRouterGuidance } from '../../common/modelRouterGuidance.js';
import { AgentDecisionsUnavailableError, ClientDecisionsConfigKeys, type IAgentDecisionsRequest, type IAgentDecisionsResult } from '../../common/agentDecisions.js';
import { DecisionsGate } from '../../common/decisionsGate.js';
import { DecisionsModelRouterPicker } from './copilotModelRouterPicker.js';
import { ModelRouterDecisionModelConfigKey, ModelRouterEnabledConfigKey } from '../../common/modelRouterConfig.js';
import { CopilotModelRouter } from './copilotModelRouter.js';
import { CopilotModelRouterGuidance } from './copilotModelRouterGuidance.js';
import { CopilotModelRouterCatalog, describeSkippedModelRoutes, findModelRouter, firstModelRouterError, isRegisteredModelRouterModelId, modelRouterFileModelId, RegisteredModelRouterSource } from './copilotModelRouterCatalog.js';
import { createCopilotModelRouterTools } from './copilotModelRouterTools.js';
import { getReasoningEffortDescription, getReasoningEffortLabel, resolveDefaultReasoningEffort } from '../../common/reasoningEffort.js';
import { createAutoModeTierSupport, DynamicAutoTiersFeatureFlag, getAdvertisedAutoModeTierSupport, getAutoModeTierLabel, getFusionAutoModeTierLabel, setAdvertisedAutoModeTiers, type IAutoModeTierSupport } from '../../common/autoModeTiers.js';
import { AUTO_MODEL_ID, isAutoModel, isGpt56Model } from './modelIdentifiers.js';
import type { IAgentServerToolHost } from '../../common/agentServerTools.js';
import { IAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { AhpErrorCodes, AHP_SESSION_NOT_FOUND, isMcpServerAuthenticateTarget, JsonRpcErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { ICopilotConfigSlashCommandState } from '../../common/copilotConfigSlashCommands.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { CopilotCustomizationInstallations } from './customizations/copilotCustomizationInstallations.js';
import { ISessionDataService, SESSION_DB_FILENAME, type ISessionDatabase, type StoredAssistantResponsePart } from '../../common/sessionDataService.js';
import { getProxyUrlCredentials, IAgentHostProxyResolver } from '../agentHostProxyResolver.js';
import { writeUserDataCertificatesFile } from '../../../request/node/certificates.js';
import { MODEL_REFRESH_BASE_DELAY_MS, MODEL_REFRESH_MAX_ATTEMPTS, MODEL_REFRESH_MAX_DELAY_MS, modelRefreshBackoff } from '../shared/modelRefreshRetry.js';
import type { ResolveSessionConfigResult, SessionConfigCompletionsResult } from '../../common/state/protocol/commands.js';
import type { ErrorInfo } from '../../common/state/protocol/common/state.js';
import { ProtectedResourceMetadata, type AgentCustomization, type AgentSelection, type BackgroundWork, type ConfigPropertySchema, type ConfigSchema, type CustomizationEnablement, type ModelSelection, type ToolDefinition } from '../../common/state/protocol/state.js';
import { ActionType, AuthRequiredReason, type AuthRequiredParams, type SessionAction } from '../../common/state/sessionActions.js';
import { areAdditionalWorkingDirectoriesEqual } from '../../common/state/sessionWorkingDirectories.js';
import { getRepositoryRootFromWorktree } from '../../common/worktreePaths.js';
import { CustomizationLoadStatus, CustomizationType, ChatInputResponseKind, customizationId, buildChatUri, hasReportedUsage, AH_META_WORKSPACELESS_DB_KEY, AH_META_IS_ARCHIVED_DB_KEY, AH_META_IS_DONE_DB_KEY, AH_META_EHCLI_ADOPTED_DB_KEY, AH_META_EHCLI_LAST_TURN_DB_KEY, AH_META_IS_READ_DB_KEY, ResponsePartKind, SessionStatus, withSessionEhcliAdoptable, withSessionStatusFlag, withSessionWorkspaceless, type ChildCustomization, type ClientPluginCustomization, type Customization, type DirectoryCustomization, type ISessionFolderPickerDecision, type MessageAttachment, type ModelResponseCompletedLifecycleState, type PendingMessage, type PluginCustomization, type PolicyState, type ChatInputAnswer, type ToolCallResult, type Turn, type UsageInfo } from '../../common/state/sessionState.js';
import { CopilotChatDiscovery, ICopilotChatDiscoveryScan } from './copilotChatDiscovery.js';
import { EXTENSION_HOST_CLI_PER_INSTALL_BULK_FILE, EXTENSION_HOST_CLI_SHARED_BULK_FILE, restoreMissingLegacyMarkers } from './copilotLegacyMarkerFallback.js';
import { getByokLmAgentModelId, resolveByokLmEnablement } from '../../common/agentHostByokLm.js';
import { isCustomizationEnabled } from '../../common/customizationEnablement.js';
import { ActiveClientToolSet } from '../activeClientState.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { IAgentHostManagedSettingsService } from '../agentHostManagedSettingsService.js';
import { deriveLegacyDefaultChat } from '../../common/agentHostLegacyDefaultChat.js';
import { IAgentHostGitHubEndpointService } from '../agentHostGitHubEndpointService.js';
import { AGENT_HOST_TITLE_SOURCE_AUTO, SESSION_CUSTOM_TITLE_KEY, SESSION_CUSTOM_TITLE_SOURCE_KEY, SESSION_WORKING_DIRECTORIES_KEY } from '../shared/persistSessionMetadata.js';
import { IAgentHostCompletions } from '../agentHostCompletions.js';
import { IAgentHostGitService, META_DIFF_BASE_BRANCH } from '../../common/agentHostGitService.js';
import { withMcpServerLogsChannels, applyMcpServerEnablement, applyMcpServerRuntimeStates, buildMcpTopLevelCustomizationId, findDiscoveredPluginMcpServer, getMcpServerCustomizations, mergeMcpServerCustomizations, type IMcpServerRuntimeState } from '../shared/mcpCustomizationController.js';
import { readMcpServerConnectorName, readMcpServerSource, readMcpServerSourcePlugin, withMcpServerControllingSettingMeta, withMcpServerSourceMeta } from '../../common/meta/mcpCustomizationMeta.js';
import { AgentHostGitHubMcpServerEnabledSettingId } from '../../common/agentService.js';
import { readCustomizationDiscoveryMeta, withCustomizationDiscoveryMeta } from '../../common/meta/customizationDiscoveryMeta.js';
import { IAgentHostCustomizationEnablementService } from '../agentHostCustomizationEnablementService.js';
import { getSdkMcpServerEnablement, isCustomizationSdkEligible, resolveCustomizationEnablement, targetForMcpServer } from '../shared/customizationEnablementGate.js';
import { CustomizationEnablementKind, McpServerStatus, type McpServerCustomization } from '../../common/state/protocol/channels-session/state.js';
import { IAgentHostSessionTitleSignal } from '../agentHostSessionTitleSignal.js';
import { ISessionPathRoot } from '../../common/sessionPathDisplay.js';
import { IByokLmBridgeRegistry } from '../byokLmBridgeRegistry.js';
import { IAgentHostClientCommandsRegistry } from '../agentHostClientCommandsRegistry.js';
import { AgentHostExtensionApiServer, IAgentHostExtensionApiCaller, IAgentHostExtensionApiResolvedCaller } from './extensionHost/agentHostExtensionApiServer.js';
import { IByokLmProxyService } from './byokLmProxyService.js';
import { detachedWorktreeRecordUri, IAgentHostWorktreeIsolation, type IAgentHostWorktreeResumeService, SessionWorkingDirectoryMissingError } from '../shared/worktreeIsolation.js';
import { buildSessionEventLogFromTurns, IMPORTED_TOOL_CALLS_DB_KEY, IMPORTED_TURN_DURATIONS_DB_KEY, serializeImportedToolCalls, serializeImportedTurnDurations } from './buildSessionEvents.js';
import { CopilotNextActionPredictionHub, nextActionPredictionOptions } from './copilotNextActionPrediction.js';
import { CopilotAgentSession, CopilotProjectExtensionRevocationError, createCanvasConsentExpiredError, type ICopilotCanvasHandoff, type ICopilotWorkingDirectoryChangeTransaction } from './copilotAgentSession.js';
import { CopilotSandboxCertificate } from './copilotSandboxCertificate.js';
import { readCopilotSessionMetadataEvents, toCopilotSessionMetadataEvent } from './copilotSessionMetadataEvents.js';
import { deferCopilotSdkExecution, getDeferredCopilotSdkExecution } from './copilotSessionExecutionMarker.js';
import { readCopilotSessionEvents, restoreStoredShellOutputs } from './copilotSessionHistory.js';
import { CopilotSessionSync } from './copilotSessionSync.js';
import { mapSessionEvents } from './mapSessionEvents.js';
import { subagentChatUri } from '../../common/agentHostChatMinting.js';
import { addCopilotSandboxPath, createCopilotCliEnvironment, setLocalModelRequestHandlerEnvironment } from './copilotCliEnvironment.js';
import { COMPUTER_USE_PLUGIN_NAME, COMPUTER_USE_PLUGIN_RELEASE, COMPUTER_USE_PLUGIN_TARGET, ComputerUsePluginInstallError, CopilotComputerUsePlugin, getComputerUseHelperAppPath, readMacAppIcon } from './copilotComputerUsePlugin.js';
import { CopilotComputerUseAvailability } from './copilotComputerUseAvailability.js';
import { CopilotComputerUsePermissionSetup } from './copilotComputerUsePermissionSetup.js';
import { reportComputerUsePluginInstall, type ComputerUsePluginInstallResult } from './copilotComputerUseTelemetry.js';
import { ILocalModelSetupService } from './localModelBridge/localModelSetupService.js';
import { readLocalModelRootConfig, selectLocalModelProvider, type ILocalModelProvider, type ILocalModelSessionConfigContribution } from './localModelBridge/localModelProvider.js';
import { COPILOT_MODEL_SOURCE_FORMATS, describeCopilotModelSource, getCopilotModelSourceModels, type ICopilotModelSourceModel } from './copilotModelSources.js';
import { CopilotCompletionSessions, getPreferredUtilityModelId } from './copilotCompletionSessions.js';
import { getLocalModelThinkingLevels, type LocalModelThinkingSupport } from './localModelBridge/localModelThinking.js';
import { ICopilotSessionContext, projectFromCopilotContext } from './copilotGitProject.js';
import { findRelocatedAgentName, parsedPluginsEqual, toChildCustomizations } from './copilotPluginConverters.js';
import { CopilotPluginMutationQueue } from './copilotPluginMutationQueue.js';
import { CopilotGitHubTelemetryForwarder, isHydraFusionTelemetryKind, type ICopilotModelCallCorrelationTelemetry } from './copilotGitHubTelemetryForwarder.js';
import { COMPACTION_REQUEST_KIND, isCompactionTelemetryKind, type IForwardedCompactionCorrelation } from './compactionTurnCorrelation.js';
import { getTelemetryChatIdentity, type ITelemetryChatIdentity } from '../../common/agentTelemetryCorrelation.js';
import { CopilotGitHubCredentials, CopilotGitHubSessionCredentials } from './copilotGitHubCredentials.js';
import { CopilotSecondaryAssignmentContext } from './copilotSecondaryAssignmentContext.js';
import { COPILOT_VIRTUAL_SESSION_STATE_PATH, createCopilotSessionPathMapper, toCopilotWorkspace, type CopilotWorkspace } from './copilotWorkspace.js';
import { CopilotVirtualSessionFs, createCopilotVirtualSessionFsConfig } from './copilotVirtualSessionFs.js';
import { CopilotSessionLauncher, type CopilotChatSurface, areCopilotHooksEnabled, getInlineChatFusionAutoTier, AutoTierConfigKey, ContextSizeConfigKey, CopilotAutoTierConfigKey, CopilotReasoningEffortConfigKey, ThinkingLevelConfigKey, getCopilotContextTier, getCopilotCustomAgents, getCopilotAgentSelection, getCopilotAgentSelectionName, getLocalModelSelectionId, isCopilotCanvasRuntimeEnabled, isCopilotReasoningEffort, isCopilotSessionTelemetryEnabled, resolveCopilotAutoTier, resolveCopilotReasoningEffort, type CopilotSessionLaunchPlan, type IActiveClientSnapshot, type ICopilotAppliedCustomizations } from './copilotSessionLauncher.js';
import { createLocalModelRowMeta } from '../../common/meta/localModelStatus.js';
import { errorCodeForLog, originsOnlyForLog } from '../../common/logRedaction.js';
import { withSessionInitiator } from '../../common/meta/agentSessionInitiatorMeta.js';
import { CopilotAgentStartupConfig } from './copilotAgentStartupConfig.js';
import { collectIndexedSearchDiagnostics, resolveCopilotCacheHome } from './copilotIndexedSearchDiagnostics.js';
import { ShellManager } from './copilotShellTools.js';
import { toRestrictedTelemetryEndpoint } from '../agentHostRestrictedTelemetry.js';
import { isAgentHostTelemetryService } from '../agentHostTelemetryService.js';
import { ICopilotApiService, resolveCopilotChatTelemetryContext, type IRestrictedTelemetryContext } from '../shared/copilotApiService.js';
import { captureCopilotTelemetryContext } from '../shared/copilotSkuTelemetry.js';
import { readAgentEntitlementHint } from '../../common/meta/agentEntitlementHintMeta.js';
import { AgentHostGitHubTelemetryRouter } from '../agentHostGitHubTelemetryRouter.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { CopilotSlashCommandCompletionProvider, ICopilotRuntimeSlashCommandQueryOptions } from './copilotSlashCommandCompletionProvider.js';
import { GITHUB_MCP_SERVER_NAME } from '../shared/githubMcpServer.js';
import { SessionCustomizationDiscovery, workspaceDirectoryHasHooks, type SessionDiscoveredCustomization, type SessionPluginInventory } from './sessionCustomizationDiscovery.js';
import { computeFolderPickerDecisionForRoots } from '../shared/folderPickerDecision.js';
import { COPILOT_INTEGRATION_ID } from '../../../endpoint/common/licenseAgreement.js';
import { getAppNodeModulesUri } from '../appNodeModules.js';
import { CopilotSlashCommandProvider } from './copilotSlashCommandProvider.js';
import { resolveCopilotRuntimePaths, type ICopilotRuntimePaths } from './copilotRuntimePaths.js';
import { BROWSER_USE_PLUGIN_NAME } from './copilotBrowserUsePlugin.js';
import { SessionMcpDiscovery } from '../shared/sessionMcpDiscovery.js';
import { hasClientPluginMcpDefaultCwd, isClientPluginStandalone, readClientPluginMcpDefaultCwd } from '../../common/meta/clientPluginCustomizationMeta.js';
import { classifyCopilotClientOperationFailure, CopilotClientStartupConfigChangedError, createCopilotFailureCorrelation, isRecognizedCopilotClientStartupFailure, reportCopilotClientOperationFailure, reportCopilotClientRecovery, reportCopilotClientRecoveryTurn, reportCopilotClientStartup, type CopilotClientOperation, type CopilotClientOperationFailureKind, type ICopilotFailureCorrelation } from './copilotFailureTelemetry.js';
import { reportCopilotRuntimeRestart, type CopilotSessionRefreshReason } from './copilotRuntimeRestartTelemetry.js';

const COPILOT_MANAGED_SETTINGS_DIAGNOSTICS_QUERY_TIMEOUT_MS = 3500;
const COPILOT_MANAGED_SETTINGS_DIAGNOSTICS_TIMEOUT_MS = 4500;
const COPILOT_ENABLE_BUILTIN_GITHUB_MCP_ENV_VAR = 'COPILOT_ENABLE_BUILTIN_GITHUB_MCP';

/** Deletes every casing variant of an environment variable (Windows names are case-insensitive). */
function deleteEnvironmentVariable(env: Record<string, string | undefined>, name: string): void {
	for (const key of Object.keys(env)) {
		if (key.toUpperCase() === name) {
			delete env[key];
		}
	}
}

function setCopilotBuiltinGitHubMcpEnvironment(env: Record<string, string | undefined>, enabled: boolean): void {
	deleteEnvironmentVariable(env, COPILOT_ENABLE_BUILTIN_GITHUB_MCP_ENV_VAR);
	if (enabled) {
		env[COPILOT_ENABLE_BUILTIN_GITHUB_MCP_ENV_VAR] = 'true';
	}
}

/**
 * Leaves indexed search (tgrep) to the runtime's size-gated `TGREP` feature flag, or turns it off.
 * When enabled, an explicit `USE_TGREP` inherited from the environment still applies.
 */
function setCopilotIndexedSearchEnvironment(env: Record<string, string | undefined>, enabled: boolean): void {
	if (enabled) {
		// Indexed search requires the runtime's bundled search, which `createCopilotCliEnvironment` turns off.
		deleteEnvironmentVariable(env, 'USE_BUILTIN_RIPGREP');
	} else {
		deleteEnvironmentVariable(env, 'USE_TGREP');
		env['USE_TGREP'] = 'false';
	}
}

function addCopilotFeatureFlag(env: Record<string, string | undefined>, flag: string): void {
	const enabledFlags = env['COPILOT_CLI_ENABLED_FEATURE_FLAGS'];
	const flags = new Set((enabledFlags ?? '').split(',').map(f => f.trim()).filter(Boolean));
	flags.add(flag);
	env['COPILOT_CLI_ENABLED_FEATURE_FLAGS'] = [...flags].join(',');
}

export type CopilotAutoTierMetadata = NonNullable<Awaited<ReturnType<CopilotClient['rpc']['models']['list']>>['auto']>;
type CopilotAutoTierDescriptor = CopilotAutoTierMetadata['tiers'][number];

function isRunnableAutoTier(tier: CopilotAutoTierDescriptor): boolean {
	return tier.status.enabled && isPickerAutoTierKind(tier);
}

function isPickerAutoTierKind(tier: CopilotAutoTierDescriptor): boolean {
	return tier.type === 'auto' || tier.type === 'fusion';
}

/**
 * Whether the provider offers at least one Fusion tier this account can run, which is what presents Auto as Fusion.
 * Fusion is only enabled for some accounts; the others get the Fusion tiers back as unavailable.
 */
export function offersFusionAutoTier(metadata: CopilotAutoTierMetadata): boolean {
	return metadata.tiers.some(tier => tier.type === 'fusion' && isInAutoTierPicker(tier));
}

/** The tiers a discovered catalog's provider metadata lets this account run (none without metadata), and whether they present Auto as Fusion. */
function getAutoModeTierSupport(metadata: CopilotAutoTierMetadata | undefined): IAutoModeTierSupport {
	const fusion = !!metadata && offersFusionAutoTier(metadata);
	return createAutoModeTierSupport(metadata?.tiers.filter(tier => isRunnableAutoTier(tier) && (fusion || tier.type !== 'fusion')).map(tier => tier.id) ?? [], fusion);
}

/** A scoped caller's catalog's tiers, or unknown while its model discovery has not completed. */
function getScopedAutoModeTierSupport(catalog: ICopilotModelCatalog | undefined): IAutoModeTierSupport {
	return catalog ? getAutoModeTierSupport(catalog.autoTierMetadata) : createAutoModeTierSupport(undefined);
}

/**
 * Includes unavailable tiers, so an account without Fusion still sees its tiers as unavailable; hides `fast`, as the
 * Copilot CLI does. See github/copilot-api#39882.
 */
export function getPickerAutoTiers(metadata: CopilotAutoTierMetadata): CopilotAutoTierDescriptor[] {
	return metadata.tiers.filter(tier => isPickerAutoTierKind(tier) && tier.id !== 'fast' && isInAutoTierPicker(tier));
}

/** `/meta` `tier_picker_enabled`. Absent means visible. */
function isInAutoTierPicker(tier: CopilotAutoTierDescriptor): boolean {
	return tier.status.pickerVisible !== false;
}

/** The provider's name for its tier, else a local name for it, so a tier never shows its raw id. */
function getProviderAutoTierLabel(tier: CopilotAutoTierDescriptor): string {
	return tier.displayName || (tier.type === 'fusion' ? getFusionAutoModeTierLabel(tier.id) : getAutoModeTierLabel(tier.id));
}

/** Whether the provider's tiers include an enabled Fusion tier for the HydraFusion model, which is the only way it is offered. */
function offersRunnableFusionTier(metadata: CopilotAutoTierMetadata | undefined, id: string): boolean {
	return !!metadata?.tiers.some(tier => tier.id === id && tier.type === 'fusion' && isRunnableAutoTier(tier));
}

/** A HydraFusion model is one of Copilot Fusion's effort levels, so it is named as that level, never as HydraFusion. */
function getFusionTierModelName(id: string, metadata: CopilotAutoTierMetadata | undefined): string {
	const tier = metadata?.tiers.find(tier => tier.id === id && tier.type === 'fusion');
	return localize({ key: 'copilotAgent.fusionTierModelName', comment: ['{0} is an effort level of Copilot Fusion, e.g. High'] }, "Copilot Fusion {0}", tier ? getProviderAutoTierLabel(tier) : getFusionAutoModeTierLabel(id));
}

/** Marketplace display descriptions can omit revisions; use the runtime's user registration for exact identity. */
function getUserMarketplaceSource(settings: Awaited<ReturnType<CopilotClient['rpc']['user']['settings']['get']>>['settings'], name: string): string | undefined {
	return getMarketplaceEntrySource(getUserMarketplaceEntries(settings)?.[name]);
}

type CopilotUserSettingsJsonValue = NonNullable<Awaited<ReturnType<CopilotClient['rpc']['user']['settings']['get']>>['settings'][string]>['value'];
type CopilotUserSettingsJsonObject = { [key: string]: CopilotUserSettingsJsonValue };

function isJsonObject(value: CopilotUserSettingsJsonValue | undefined): value is CopilotUserSettingsJsonObject {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The marketplaces registered in the user's own settings, keyed by name. */
function getUserMarketplaceEntries(settings: Awaited<ReturnType<CopilotClient['rpc']['user']['settings']['get']>>['settings']): CopilotUserSettingsJsonObject | undefined {
	const marketplaces = settings.extraKnownMarketplaces?.value;
	return isJsonObject(marketplaces) ? marketplaces : undefined;
}

type CopilotManagedSettingsValue = Awaited<ReturnType<CopilotManagedSettingsResolver['resolve']>>['resolved']['settings'];

/**
 * Converts an `extraKnownMarketplaces` entry to the source string the marketplace was registered with,
 * including its pinned revision.
 */
function getMarketplaceEntrySource(entry: CopilotManagedSettingsValue | undefined): string | undefined {
	if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
		return undefined;
	}
	const source = entry.source;
	if (!source || typeof source !== 'object' || Array.isArray(source)) {
		return undefined;
	}
	const value = source.source === 'github' ? source.repo : source.source === 'git' ? source.url : undefined;
	if (typeof value !== 'string' || (source.ref !== undefined && typeof source.ref !== 'string')) {
		return undefined;
	}
	return source.ref ? `${value}#${source.ref}` : value;
}

function getManagedMarketplaceEntries(settings: CopilotManagedSettingsValue | undefined) {
	const marketplaces = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings.extraKnownMarketplaces : undefined;
	return marketplaces && typeof marketplaces === 'object' && !Array.isArray(marketplaces) ? marketplaces : undefined;
}

/**
 * Returns the marketplaces delivered by managed `extraKnownMarketplaces`, mapped to their registered source.
 */
function getManagedMarketplaceSources(settings: CopilotManagedSettingsValue | undefined): ReadonlyMap<string, string | undefined> {
	return new Map(Object.entries(getManagedMarketplaceEntries(settings) ?? {}).map(([name, entry]) => [name, getMarketplaceEntrySource(entry)]));
}

/** Whether managed settings turn off plugin auto-update for every marketplace. */
function isPluginAutoUpdateOffByPolicy(settings: CopilotManagedSettingsValue | undefined): boolean {
	return !!settings && typeof settings === 'object' && !Array.isArray(settings) && settings.autoUpdate === false;
}

/** The runtime's first-party marketplace that auto-updates without an opt-in. */
const COPILOT_AUTO_UPDATING_DEFAULT_MARKETPLACE = 'awesome-copilot';
/** Session starts are frequent in the host, so the auto-update pass reruns at most this often. */
const COPILOT_PLUGIN_AUTO_UPDATE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Returns the marketplaces whose installed plugins auto-update, mirroring the runtime's Copilot CLI rules: the built-in
 * awesome-copilot, plus managed or user `extraKnownMarketplaces` entries with `autoUpdate: true`. Built-in marketplaces
 * win same-name collisions, and a managed entry replaces a same-named user entry. Returns an empty set when auto-update
 * is turned off in user or managed settings.
 */
export function getAutoUpdatingMarketplaces(
	marketplaces: readonly { readonly name: string; readonly isDefault?: boolean }[],
	userSettings: Awaited<ReturnType<CopilotClient['rpc']['user']['settings']['get']>>['settings'] | undefined,
	managedSettings: CopilotManagedSettingsValue | undefined,
): ReadonlySet<string> {
	if (userSettings?.autoUpdate?.value === false || isPluginAutoUpdateOffByPolicy(managedSettings)) {
		return new Set();
	}
	const managedEntries = getManagedMarketplaceEntries(managedSettings);
	const userEntries = userSettings ? getUserMarketplaceEntries(userSettings) : undefined;
	const result = new Set<string>();
	for (const marketplace of marketplaces) {
		if (marketplace.isDefault) {
			if (marketplace.name === COPILOT_AUTO_UPDATING_DEFAULT_MARKETPLACE) {
				result.add(marketplace.name);
			}
			continue;
		}
		const entry = managedEntries && Object.hasOwn(managedEntries, marketplace.name) ? managedEntries[marketplace.name] : userEntries?.[marketplace.name];
		if (entry && typeof entry === 'object' && !Array.isArray(entry) && entry.autoUpdate === true) {
			result.add(marketplace.name);
		}
	}
	return result;
}

export async function getCopilotManagedSettingsDiagnostics(
	managedSettings: Pick<CopilotClient['rpc']['managedSettings'], 'resolve'>,
	token: string | undefined,
	timeoutMs = COPILOT_MANAGED_SETTINGS_DIAGNOSTICS_QUERY_TIMEOUT_MS,
): Promise<Awaited<ReturnType<CopilotClient['rpc']['managedSettings']['resolve']>>> {
	return resolveCopilotManagedSettings(managedSettings, token, timeoutMs);
}

const RUNTIME_SLASH_COMMAND_COMPLETION_WAIT_MS = 300;
/**
 * How often, and how many times, importing a chat checks again for another process to release its session.
 * A Copilot CLI that hands a session off with `/code` holds it until it finishes exiting, which its own
 * teardown limits to a few seconds.
 */
const IMPORT_SESSION_RELEASE_POLL_MS = 250;
const IMPORT_SESSION_RELEASE_POLLS = 20;
const COPILOT_CAPI_URL = 'https://api.githubcopilot.com';
const SESSION_METADATA_BULK_THRESHOLD = 100;
const SESSION_METADATA_CACHE_TTL_MS = 30_000;

interface ICopilotSessionMetadataCache {
	readonly metadata: ReadonlyMap<string, SessionMetadata>;
	expiresAt: number;
	references: number;
}

interface ICopilotClosedConnectionRecoveryResult {
	readonly failedTurnIds: ReadonlySet<string>;
	readonly stopSucceeded: boolean;
}

function isCopilotConnectionClosedError(error: unknown): boolean {
	return classifyCopilotClientOperationFailure(error) === 'connectionClosed';
}

/** Whether a proxy URL carries credentials, which a PAC-style proxy list cannot. */
function hasProxyCredentials(proxyUrl: string | undefined): boolean {
	try {
		const url = proxyUrl ? new URL(proxyUrl) : undefined;
		return !!(url?.username || url?.password);
	} catch {
		return false;
	}
}

/**
 * The proxy a Kerberos principal from the Copilot runtime names. The runtime asks for its proxy's principal, `HTTP/host`
 * or a configured override such as `HTTP@host`, optionally with `@REALM`; clients derive the principal for a proxy
 * themselves.
 */
function getKerberosPrincipalProxyUrl(spn: string): string | undefined {
	const host = /^HTTP[/@](?<host>[^/@\s]+)(?:@\S+)?$/i.exec(spn)?.groups?.host;
	return host ? `http://${host}` : undefined;
}

/**
 * The name to acquire this machine's ticket for a principal of the Copilot runtime with, as the runtime does: GSSAPI
 * outside Windows imports host-based names, so `HTTP/host` becomes `HTTP@host`, and a name with an `@` is kept.
 */
function getNativeKerberosPrincipal(spn: string): string {
	return process.platform === 'win32' || spn.includes('@') ? spn : spn.replace('/', '@');
}

/** The PAC entry types the Copilot runtime understands. It skips the SOCKS ones. */
const RUNTIME_PAC_TYPES = new Set(['DIRECT', 'PROXY', 'HTTP', 'HTTPS', 'SOCKS', 'SOCKS4', 'SOCKS5']);

/**
 * The entries of a PAC-style proxy list, such as `PROXY proxy:8080; DIRECT`, whose type the Copilot runtime understands.
 * The runtime rejects a whole list over one entry of another type, so like Chromium, these entries are dropped; `DIRECT`
 * if none is left.
 */
function getRuntimeProxyList(result: string): string {
	const entries = result.split(';')
		.map(entry => entry.trim())
		.filter(entry => RUNTIME_PAC_TYPES.has(entry.split(/\s+/, 1)[0].toUpperCase()));
	return entries.length ? entries.join('; ') : 'DIRECT';
}

/** `client.rpc.sandbox` methods added after the SDK this build pins; absent until it is updated. */
interface ICopilotSandboxRequirementsRpc {
	readonly checkRequirements?: () => Promise<IAgentSandboxRequirementsReport>;
	readonly verifyRequirements?: () => Promise<IAgentSandboxRequirementsVerification>;
}

async function validateCopilotRuntimePath(runtimePath: string): Promise<void> {
	if (!isAbsolute(runtimePath)) {
		throw new Error(`Invalid chat.agentHost.copilot.runtimePath: expected an absolute path, got '${runtimePath}'`);
	}

	let stat: Awaited<ReturnType<typeof fs.stat>>;
	try {
		stat = await fs.stat(runtimePath);
	} catch {
		throw new Error(`Invalid chat.agentHost.copilot.runtimePath '${runtimePath}': file is not accessible`);
	}
	if (!stat.isFile()) {
		throw new Error(`Invalid chat.agentHost.copilot.runtimePath '${runtimePath}': expected a file`);
	}
	if (process.platform !== 'win32') {
		try {
			await fs.access(runtimePath, fsConstants.X_OK);
		} catch {
			throw new Error(`Invalid chat.agentHost.copilot.runtimePath '${runtimePath}': file is not executable`);
		}
	}
}
/**
 * Selects the single Copilot SDK path that owns an MCP server definition. Plugin discovery is for servers declared by a materialized plugin; session config is for definitions Agent Host assembled from workspace or client-synced state.
 */
export type CopilotMcpServerSdkRegistration = 'pluginDiscovery' | 'sessionConfig';

export type ICopilotMcpServerInfo = IMcpServerDefinition & {
	/** The SDK registration path chosen while resolving the session's AHP customizations. */
	readonly sdkRegistration: CopilotMcpServerSdkRegistration;
};

export type ICopilotPluginInfo = Omit<IParsedPlugin, 'mcpServers'> & {
	readonly mcpServers: readonly ICopilotMcpServerInfo[];
	readonly pluginDir?: URI;
	/**
	 * Local directory with the plugin's files when they are not delivered
	 * through `pluginDirectories`, so reads of its resources stay trusted.
	 */
	readonly resourceDir?: URI;
	readonly sourceUri?: URI;
	/** Client content revision, including changes to resource bodies not retained by the parser. */
	readonly nonce?: string;
	readonly disabledMcpServers?: readonly string[];
};

/**
 * Resolves a parsed MCP child into its Copilot launch contract. Client default-CWD metadata identifies servers synthesized outside the plugin, so they are projected through session config independently of the resolved CWD value.
 */
export function resolveCopilotMcpServerInfo(definition: IMcpServerDefinition, pluginDir: URI | undefined, input?: ClientPluginCustomization, primaryCwd?: URI): ICopilotMcpServerInfo {
	const clientDefaultCwd = input ? readClientPluginMcpDefaultCwd(input, definition.name, primaryCwd) : undefined;
	return {
		...definition,
		defaultCwd: clientDefaultCwd ?? definition.defaultCwd,
		sdkRegistration: input && hasClientPluginMcpDefaultCwd(input, definition.name)
			? 'sessionConfig'
			: pluginDir?.scheme === Schemas.file ? 'pluginDiscovery' : 'sessionConfig',
	};
}

/** A canvas operation that runs in a chat's queue. */
type CopilotCanvasChatOperation = 'listSessionCanvases' | 'openSessionCanvas' | 'closeSessionCanvas' | 'restoreCanvases';

/**
 * In-memory chat reservation created by {@link IAgentChats.createChat} and
 * consumed by {@link CopilotAgent._materializeProvisional} on first send, or
 * when a workspace-less chat opens its first canvas.
 * It retains pre-send model/agent updates without creating on-disk state.
 */
interface IProvisionalSession {
	/** The reservation key: the id of the session database the chat stores in, else the chat key. */
	readonly sessionId: string;
	readonly sdkSessionId: string;
	/** The session the chat was created in; used only when its recorded owner or storage is gone. */
	readonly sessionUri: URI;
	readonly chat: URI;
	readonly isEphemeral: boolean;
	/** Whether the owning chat surface is scoped to editing a single file. */
	readonly hasScopedEditSurface: boolean;
	/** Whether the owning chat surface is an inline chat, editor or terminal. */
	readonly isInlineChatSurface: boolean;
	/**
	 * Folder the user picked at create time. Used as both the
	 * pre-worktree working directory and the customization directory
	 * (plugin discovery is anchored to the original folder, not to a
	 * worktree path that may not exist yet).
	 */
	readonly workingDirectory: URI;
	/**
	 * The full ordered working-directory set as sent by the client at create
	 * time (index 0 = primary === {@link workingDirectory}), for a multi-root
	 * workspace. Undefined for single-folder / legacy clients. The non-primary
	 * roots are attached to customization discovery immediately (they are stable
	 * workspace folders, unlike the worktree that resolves only at send).
	 */
	readonly workingDirectories?: readonly URI[];
	/** Most recent model selection. Updated by `changeModel` while provisional. */
	model: ModelSelection | undefined;
	/** Most recent custom agent selection. Updated by `changeAgent` while provisional. */
	agent: AgentSelection | undefined;
	/** Project info eagerly resolved at create time so the summary renders. */
	readonly project: IAgentSessionProjectInfo | undefined;
	/** Whether this session is workspace-less (surfaced in the sessions UI as a "Quick Chat"). */
	readonly workspaceless?: boolean;
	/** The SDK session launched before the first send, read through {@link CopilotAgent._getEarlyLaunch}. */
	earlyLaunch?: ICopilotEarlyLaunch;
	/** Why the draft has no {@link earlyLaunch}, reported by the first send that finds none. */
	warmSkipReason?: AgentHostPrewarmSkipReason;
	/** Whether a torn-down early launch left runtime state under {@link sdkSessionId} that must be deleted before the id is launched again. */
	hasStaleSdkState?: boolean;
	/** How many warm launches the draft has started, reported as {@link IAgentPrewarmClaim.launchCount}. */
	warmLaunchCount?: number;
}

/** The model and custom agent a provisional chat's SDK session launches with. */
interface ICopilotLaunchSelection {
	readonly model: ModelSelection | undefined;
	readonly agent: AgentSelection | undefined;
}

/** A provisional chat's launched SDK session, before anything about it is persisted or announced. */
interface ICopilotProvisionalLaunch {
	readonly session: CopilotAgentSession;
	/** The custom agent resolved for the launch, persisted when the launch is completed. */
	readonly agent: AgentSelection | undefined;
	readonly workingDirectory: URI;
	readonly customizationDirectory: URI;
	/** Where the chat's data is stored. */
	readonly storage: URI;
	/** The session that owned the chat at launch, for owner-level state such as the baseline checkpoint. */
	readonly owner: URI;
	readonly project: Promise<IAgentSessionProjectInfo | undefined>;
}

/**
 * A provisional chat's launch that ran before its first send
 * ({@link IAgentChats.warmChat}). The live session is registered like any
 * other, so MCP status and sign-in requests reach it, but nothing about it is
 * persisted until the first send completes it. Disposing it only stops its
 * expiry; the session is torn down by {@link CopilotAgent._discardEarlyLaunch}.
 */
interface ICopilotEarlyLaunch extends IDisposable {
	readonly launch: ICopilotProvisionalLaunch;
	/** The model selection the launch used; any change before the first send starts that send cold. */
	readonly model: ModelSelection | undefined;
	/** The custom agent selection the launch used; any change before the first send starts that send cold. */
	readonly agent: AgentSelection | undefined;
	/** Counts {@link extend} calls; an expiry queued before the latest extension finds it changed and keeps the launch. */
	readonly generation: number;
	/** Restarts its unclaimed lifetime of {@link COPILOT_EARLY_LAUNCH_TTL_MS}, as when the user resumes composing. */
	extend(): void;
	/** Cancelled when the launch is claimed, discarded or torn down, which ends its background warm-up. */
	readonly warmUpToken: CancellationToken;
	/** Whether a background check of its draft-scoped customizations is running. */
	customizationCheckRunning?: boolean;
	/** How the launch is reported when a send uses it; {@link IAgentPrewarmClaim.warmUpComplete} is set once its warm-up finishes. */
	readonly claim: { readonly readyAt: number; readonly launchCount: number; warmUpComplete: boolean };
}

/**
 * How long an early launch may stay unclaimed while nobody composes in its
 * draft. A draft whose window closed is already disposed by the host's session
 * GC once it loses its last subscriber; this bounds a draft that stays open
 * but is never sent. Composing extends it, and warms an expired draft again.
 */
const COPILOT_EARLY_LAUNCH_TTL_MS = 5 * 60_000;

/** How long listing a draft's canvases waits for the extensions its runtime starts to settle before listing the ones registered so far. */
const COPILOT_DRAFT_CANVASES_SETTLE_TIMEOUT_MS = 3_000;
const MAX_RELEASED_CANVAS_CONTINUITIES = 32;

interface IReleasedCanvasContinuity {
	readonly chat: URI;
	readonly ownerSession: URI;
	readonly sdkSessionId: string;
	readonly generation: number;
	readonly handoff: ICopilotCanvasHandoff;
}

/** The turn {@link CopilotAgent._claimSessionForTurn} claims a session for, as `sendMessage` received it. */
interface ICopilotTurnClaim {
	readonly turnId: string;
	readonly senderClientId: string | undefined;
	readonly clientType: AgentHostClientType;
	readonly clientTelemetryContext: IAgentHostClientTelemetryContext | undefined;
	readonly workingDirectories: readonly URI[] | undefined;
	readonly stageRecorder: IAgentProviderSendStageRecorder | undefined;
	readonly operationContext: URI | IAgentChatContext | undefined;
	readonly enterUnboundedPhase: () => void;
}

interface IResolvedCopilotChatContext {
	/** The chat's owner when the operation resolved it; operations re-resolve inside their queue. */
	readonly ownerSession: URI;
	readonly ownerSessionId: string;
	/** The chat's owner, read at use (runtimes created for the chat keep it). */
	readonly ownerRef: IAgentChatOwnerRef;
	/** The SDK id of the session database the chat stores in, when it stores in one (whichever session owns it now). */
	readonly sessionBackedId: string | undefined;
	/**
	 * The lifetime the chat's operations queue on: its SDK session, or the owner's
	 * for a chat with no backing yet. Never the owner's once backed, so a chat
	 * whose owner changes keeps one queue.
	 */
	readonly lifetimeId: string;
	/**
	 * The key of the chat's deferred backing: the storage it is reserved under,
	 * i.e. the session id for a chat stored in a session database, else the chat
	 * key. Never the owner, so an owner change never loses the reservation.
	 */
	readonly provisionalKey: string;
	readonly resource: URI;
	readonly chat: URI;
	readonly chatKey: string;
	readonly sdkSessionId: string | undefined;
	readonly sequencerKey: string;
	readonly target: CopilotAgentSession | undefined;
	readonly credentials?: IAgentHostCredentialSource;
	readonly sessionSettings: IAgentChatSessionSettings | undefined;
	readonly launchWorkingDirectories: readonly URI[] | undefined;
	/** The chat's own workspace-less decision as the host recorded it; `false` when the host supplied none. */
	readonly workspaceless: boolean;
	/** How the chat's surface scopes its runtime, from the host's surface metadata, else the live runtime's. */
	readonly surface?: CopilotChatSurface;
}

type ScopedCopilotClientOptions =
	| { readonly kind: 'credential'; readonly credential: IAgentHostScopedCredential }
	| { readonly kind: 'storage' }
	| { readonly kind: 'virtual'; readonly workspace: Extract<CopilotWorkspace, { kind: 'virtual' }>; readonly credential?: IAgentHostScopedCredential };

function scopedClientCredential(scoped: ScopedCopilotClientOptions | undefined): IAgentHostScopedCredential | undefined {
	return scoped?.kind === 'credential' || scoped?.kind === 'virtual' ? scoped.credential : undefined;
}

class ScopedCopilotClient extends Disposable {
	readonly credentials: CopilotGitHubSessionCredentials;
	readonly starting: Promise<CopilotClient>;
	client: CopilotClient | undefined;
	private _stopping: Promise<void> | undefined;

	constructor(credential: IAgentHostScopedCredential | undefined, start: () => Promise<CopilotClient>, onStopError: (error: unknown) => void, readonly workspace?: Extract<CopilotWorkspace, { kind: 'virtual' }>) {
		super();
		this.credentials = credential ? CopilotGitHubSessionCredentials.fromCredential(credential) : CopilotGitHubSessionCredentials.fromToken(undefined);
		this.starting = Promise.resolve().then(start).then(client => {
			this.client = client;
			return client;
		});
		this._register(toDisposable(() => { void this.stop().catch(onStopError); }));
	}

	stop(): Promise<void> {
		return this._stopping ??= (async () => {
			const client = await this.starting.catch(() => undefined);
			await client?.stop();
		})();
	}
}

interface ICopilotModelCatalog {
	readonly models: readonly IAgentModelInfo[];
	readonly utilityModel: ModelSelection | undefined;
	readonly autoTierMetadata: CopilotAutoTierMetadata | undefined;
	readonly freeLongContextModels: ReadonlySet<string>;
	readonly fallbackAuto: boolean;
}

interface IScopedCopilotModelCatalog {
	readonly credentials: CopilotGitHubSessionCredentials;
	readonly startup: CopilotAgentStartupConfig;
	readonly token: CancellationToken;
	readonly promise: Promise<readonly IAgentModelInfo[]>;
	catalog?: ICopilotModelCatalog;
}

interface ICopilotClientProxyState {
	readonly kerberosSpn: string | undefined;
	/** The client roots the runtime trusts, none when `http.systemCertificates` is off. */
	readonly certificates: readonly string[];
}

/**
 * The Basic proxy credentials one Copilot runtime was last answered, as proxy origin, user name and password. Each
 * runtime keeps the credentials it was answered until its proxy rejects them, so each tracks its own: those of the
 * `http.proxy` setting it was last answered and whether its proxy rejected them, and by proxy origin, those of a
 * client it was last answered.
 */
interface IRuntimeProxyCredentials {
	configured?: { readonly key: string; rejected: boolean };
	readonly clientAnswered: Map<string, string>;
}

/** What a configuration check runs for, and how it may wait. */
interface ICopilotSessionRefreshCheckOptions {
	/** `warmChat` checks in the background, outside the chat queue, against state already observed in memory, and reports nothing while the chat's customizations settle. */
	readonly operation: 'sendMessage' | 'resumeTurn' | 'startMcpServer' | 'openCanvas' | 'warmChat';
	readonly token?: CancellationToken;
	readonly launchedForTurn?: boolean;
}

interface ICopilotSessionRefreshOptions extends ICopilotSessionRefreshCheckOptions {
	readonly allowRestart: 'whenIdle' | 'always';
	readonly turnId?: string;
	readonly extensionEnablementResync?: boolean;
}

/** Whether a refresh serves an operation outside a turn, which never sends the chat's draft. */
function isIdleRefreshOperation(operation: ICopilotSessionRefreshCheckOptions['operation']): boolean {
	return operation === 'startMcpServer' || operation === 'openCanvas';
}

interface ICopilotAgentSessionIdentity {
	/** The chat's owner, read at use by the runtime. */
	readonly owner: IAgentChatOwnerRef;
	readonly chatChannelUri: URI;
	/** Host-chosen persistence/config scope (the {@link IAgentChatContext.resource}). */
	readonly resource: URI;
}

interface IWorkingDirectoryMetadataSnapshot {
	readonly workingDirectory: string | undefined;
	readonly workingDirectories: string | undefined;
	readonly customizationDirectory: string | undefined;
	readonly sharedCustomizationDirectories?: string;
	readonly projectUri?: string;
	readonly projectDisplayName?: string;
	readonly projectResolved?: string;
}

/**
 * Where a chat's metadata is kept, by the identities the host recorded for it: its storage and the session that owns
 * it. A storage that is its owner's own (a session's default chat) keeps it in that session's state; any other (a
 * peer's, or a session's chat moved under another session, Block 4) keeps it in the database at the storage. Never
 * decided from either URI.
 */
interface ICopilotMetadataScope {
	readonly storage: URI;
	readonly owner: URI;
}

/** The metadata scope of `session` itself: its own state. */
function sessionMetadataScope(session: URI): ICopilotMetadataScope {
	return { storage: session, owner: session };
}

/** Whether `scope`'s metadata is its owning session's state rather than a chat's own database. */
function isSessionStateScope(scope: ICopilotMetadataScope): boolean {
	return isEqual(scope.storage, scope.owner);
}

interface IWorkingDirectoryChangeTransactionOptions {
	readonly resource: URI;
	/** The session that owns the chat whose working directory changes. */
	readonly owner: URI;
	readonly activeClient: ActiveClient;
	readonly workingDirectory: URI;
	readonly previousWorkingDirectory: URI;
	readonly previousCustomizationDirectory: URI;
	readonly previousCustomizationAdditionalDirectories: readonly URI[];
	readonly previousMetadata: IWorkingDirectoryMetadataSnapshot;
	readonly updateCustomizationAnchor?: boolean;
	/**
	 * Moves the published customization view with the default chat on a
	 * chat-only move, without rebasing enablement or changing the project.
	 */
	readonly followCustomizationAnchor?: boolean;
	readonly sharedCustomizationDirectories?: readonly URI[];
	/** The chat's other folders, which it keeps after the new working directory. */
	readonly additionalDirectories?: readonly URI[];
}

/** Stable empty host-customization snapshot used before the host publishes one. */
const NO_HOST_CUSTOMIZATIONS: readonly Customization[] = Object.freeze([]);
const CHAT_QUEUE_STALL_WARNING_MS = 60_000;

class IncompleteCopilotSessionMarkerError extends Error { }

function extensionReconciliationCode(error: unknown): string | undefined {
	if (!error || typeof error !== 'object') {
		return undefined;
	}
	const data = (error as { readonly data?: unknown }).data;
	const code = data && typeof data === 'object' ? (data as { readonly code?: unknown }).code : undefined;
	return typeof code === 'string' ? code : undefined;
}

/** The selected chat's runtime reports an extension it just enabled as failed to start. */
class CopilotExtensionStartFailedError extends Error { }

class CopilotExtensionReconcileTargetUnavailableError extends Error {
	constructor() {
		super(localize('copilot.extensionReconcileTargetUnavailable', "This chat stopped or was replaced before its canvas extensions could be updated."));
	}
}

class CopilotExtensionReconcilePendingError extends Error {
	constructor() {
		super(localize('copilot.extensionReconcilePending', "Canvas extension changes are waiting for this chat to finish its work."));
	}
}

class CopilotSessionConfigurationBusyError extends Error {
	constructor(readonly session: CopilotAgentSession) {
		super('Cannot refresh Copilot session configuration while the session has an active turn.');
	}
}

/** Coordinates all per-session work, resumption, and teardown. */
class CopilotSessionLifetime {
	private _activeLeases = 0;
	private _pendingReleases = 0;
	private _drained: DeferredPromise<void> | undefined;
	private _reopened: DeferredPromise<void> | undefined;
	private _exclusiveTail: Promise<void> = Promise.resolve();
	private _disposePromise: Promise<void> | undefined;
	private _isDisposing = false;
	private _isPermanentlyClosed = false;
	private _defaultResume: Promise<CopilotAgentSession> | undefined;
	private readonly _peerResumes = new Map<string, Promise<CopilotAgentSession | undefined>>();
	private readonly _sessionSequencer = new Sequencer();
	private readonly _chatSequencer = new SequencerByKey<string>();
	private readonly _queuedWork = new Set<Promise<void>>();

	get isPermanentlyClosed(): boolean {
		return this._isPermanentlyClosed;
	}

	queueSession<T>(task: () => Promise<T>): Promise<T> {
		return this._track(this._sessionSequencer.queue(task));
	}

	queueChat<T>(chatKey: string, task: () => Promise<T>): Promise<T> {
		return this._track(this._chatSequencer.queue(chatKey, task));
	}

	resumeDefault(factory: () => Promise<CopilotAgentSession>): Promise<CopilotAgentSession> {
		const existing = this._defaultResume;
		if (existing) {
			return existing;
		}
		const resume = factory();
		this._defaultResume = resume;
		const cleanup = () => {
			if (this._defaultResume === resume) {
				this._defaultResume = undefined;
			}
		};
		resume.then(cleanup, cleanup);
		return resume;
	}

	resumePeer(chatKey: string, factory: () => Promise<CopilotAgentSession | undefined>): Promise<CopilotAgentSession | undefined> {
		const existing = this._peerResumes.get(chatKey);
		if (existing) {
			return existing;
		}
		const resume = factory();
		this._peerResumes.set(chatKey, resume);
		const cleanup = () => {
			if (this._peerResumes.get(chatKey) === resume) {
				this._peerResumes.delete(chatKey);
			}
		};
		resume.then(cleanup, cleanup);
		return resume;
	}

	async acquire(): Promise<IDisposable | undefined> {
		while (!this._isDisposing && !this._isPermanentlyClosed) {
			const reopened = this._reopened;
			if (reopened) {
				await reopened.p;
				continue;
			}

			this._activeLeases++;
			let disposed = false;
			return toDisposable(() => {
				if (disposed) {
					return;
				}
				disposed = true;
				this._activeLeases--;
				if (this._activeLeases === 0) {
					this._drained?.complete();
				}
			});
		}
		return undefined;
	}

	release(task: () => Promise<void>): Promise<void> {
		if (this._isDisposing || this._isPermanentlyClosed) {
			return Promise.resolve();
		}

		this._pendingReleases++;
		this._reopened ??= new DeferredPromise<void>();
		const previous = this._exclusiveTail;
		const release = (async () => {
			await previous;
			await this._waitForLeases();
			await task();
		})();
		const completed = release.finally(() => {
			this._pendingReleases--;
			if (this._pendingReleases === 0 && !this._isDisposing && !this._isPermanentlyClosed) {
				this._reopened?.complete();
				this._reopened = undefined;
			}
		});
		this._exclusiveTail = completed.catch(() => undefined);
		return completed;
	}

	async dispose(task: () => Promise<void>): Promise<void> {
		if (this._disposePromise) {
			return this._disposePromise;
		}
		if (this._isPermanentlyClosed) {
			return;
		}

		this._isDisposing = true;
		this._reopened?.complete();
		this._reopened = undefined;
		const previous = this._exclusiveTail;
		const dispose = (async () => {
			try {
				await previous;
				await this._waitForLeases();
				await task();
				this._isPermanentlyClosed = true;
			} catch (error) {
				if (!this._isPermanentlyClosed) {
					this._isDisposing = false;
					this._reopened?.complete();
					this._reopened = undefined;
				}
				throw error;
			}
		})();
		this._disposePromise = dispose;
		this._exclusiveTail = dispose.catch(() => undefined);
		try {
			await dispose;
		} finally {
			if (!this._isPermanentlyClosed && this._disposePromise === dispose) {
				this._disposePromise = undefined;
			}
		}
	}

	async close(): Promise<void> {
		this._isPermanentlyClosed = true;
		this._reopened?.complete();
		this._reopened = undefined;
		await this._waitForQueuedWork();
		await this._exclusiveTail;
		await this._waitForLeases();
	}

	private _track<T>(work: Promise<T>): Promise<T> {
		const completion = work.then(() => undefined, () => undefined);
		this._queuedWork.add(completion);
		completion.then(() => this._queuedWork.delete(completion));
		return work;
	}

	private async _waitForQueuedWork(): Promise<void> {
		while (this._queuedWork.size > 0) {
			await Promise.all(this._queuedWork);
		}
	}

	private async _waitForLeases(): Promise<void> {
		if (this._activeLeases === 0) {
			return;
		}
		const drained = this._drained ??= new DeferredPromise<void>();
		await drained.p;
		if (this._drained === drained) {
			this._drained = undefined;
		}
	}
}

export { COPILOT_AGENT_HOST_SYSTEM_MESSAGE } from './prompts/systemMessage.js';

type CopilotModelInfo = Awaited<ReturnType<CopilotClient['rpc']['models']['list']>>['models'][number];

interface ISerializedModelSelection {
	id?: unknown;
	config?: unknown;
}

/**
 * Rebases `uri` from under `fromDir` onto `toDir`, preserving the relative path.
 * Returns `undefined` when `uri` is not equal to or under `fromDir`.
 */
export function rebaseUnder(uri: URI, fromDir: URI, toDir: URI): URI | undefined {
	if (!isEqualOrParent(uri, fromDir)) {
		return undefined;
	}
	const rel = relativePath(fromDir, uri);
	if (rel === undefined) {
		return undefined;
	}
	return rel.length === 0 ? toDir : resourceJoinPath(toDir, rel);
}

class CopilotChatEntry extends Disposable {
	constructor(
		readonly chatSession: CopilotAgentSession,
		private readonly _activeClient: ActiveClient,
		/** The chat's own customization anchor set, held so its discovery stays live as long as the chat is. */
		anchor: IReference<CustomizationAnchor> | undefined,
		onMcpNotification: Emitter<IMcpNotification>,
		onDidRequireAuth: () => void,
		private readonly _onDidChangeRuntimePlugins: () => void,
		private readonly _onDidReloadRuntimeContributions: () => void,
		onDidRejectModelSourceCredential: (rejection: { readonly model: string; readonly turnStartedAt: number }) => void,
	) {
		super();
		if (anchor) {
			this._register(anchor);
		}
		this._register(chatSession);
		this._register(chatSession.onMcpNotification(notification => onMcpNotification.fire(notification)));
		this._register(chatSession.onDidRequireAuth(onDidRequireAuth));
		this._register(chatSession.onDidRejectModelSourceCredential(onDidRejectModelSourceCredential));
		this._register(chatSession.onDidChangeRuntimePlugins(() => this._onDidChangeRuntimePlugins()));
		this._register(chatSession.onDidReloadRuntimeContributions(() => this._onDidReloadRuntimeContributions()));
		this._register(autorun(reader => _activeClient.pluginController.mcpServerStates.set(chatSession.mcpServerStates.read(reader), undefined)));
	}

	override dispose(): void {
		// Read before the session's MCP inventory is disposed, so the session keeps its Connectors after this chat.
		if (!this._store.isDisposed && isAgentChatDefaultChat({ resource: this.chatSession.resourceUri, owner: this.chatSession.ownerRef })) {
			this._activeClient.retainConnectorMcpServers(this.chatSession.topLevelMcpCustomizations());
		}
		super.dispose();
	}

	/** Applies a runtime plugin change the session reported before this entry subscribed. */
	refreshRuntimePlugins(): void {
		this._onDidChangeRuntimePlugins();
	}

	/** Applies a runtime contribution reload the session reported before this entry subscribed. */
	reloadRuntimeContributions(): void {
		this._onDidReloadRuntimeContributions();
	}
}

export function resolveCopilotOtlpMetricsEndpoint(endpoint: string, protocol: 'http/json' | 'http/protobuf' | 'grpc'): string {
	if (protocol === 'grpc') {
		return endpoint;
	}
	try {
		const url = new URL(endpoint);
		if (url.pathname === '' || url.pathname === '/') {
			url.pathname = '/v1/metrics';
		} else if (url.pathname.endsWith('/v1/traces')) {
			url.pathname = `${url.pathname.slice(0, -'/v1/traces'.length)}/v1/metrics`;
		}
		return url.toString().replace(/\/$/, '');
	} catch {
		return endpoint;
	}
}

const COPILOT_EXTERNAL_SESSION_CLIENT_NAMES = new Set(['github/cli', 'github/autopilot']);
const COPILOT_EXTERNAL_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** How many SDK sessions are classified before the batch is published to clients. */
const COPILOT_DISCOVERY_BATCH_SIZE = 250;

interface ICopilotDiscoveryResultMetrics {
	candidateSessionCount: number;
	externalSessionCount: number;
}

type CopilotCliRecoveryEstimateEvent = {
	catalogSessionCount: number;
	evaluatedSessionCount: number;
	alreadyEligibleSessionCount: number;
	recoverableByClientNameSessionCount: number;
	recoverableByRequestFileSessionCount: number;
	notRecoverableSessionCount: number;
	failedSessionCount: number;
};

type CopilotCliRecoveryEstimateClassification = {
	owner: 'vijayupadya';
	comment: 'Estimates additional Copilot CLI recovery eligibility once per full discovery scan per provider lifetime, without changing session ownership.';
	catalogSessionCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of sessions in the local SDK catalog before discovery exclusions.' };
	evaluatedSessionCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Unowned discovery candidates whose provenance was examined, including failed examinations.' };
	alreadyEligibleSessionCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Candidates already eligible through the existing VS Code marker rule.' };
	recoverableByClientNameSessionCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Additional candidates with the VS Code SDK client name, taking precedence over request-file evidence.' };
	recoverableByRequestFileSessionCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Additional candidates with a VS Code request sidecar but without marker or client-name evidence.' };
	notRecoverableSessionCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Candidates with no positive recovery evidence.' };
	failedSessionCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Candidates whose estimate could not be established because of invalid metadata, unsafe identifiers or I/O errors.' };
};

/** The step an imported conversation was at when importing it failed. */
type ConversationImportStep = 'prepare' | 'startClient' | 'writeEventLog' | 'saveSessionData' | 'storeMetadata' | 'resume';

type ConversationImportEvent = {
	outcome: 'succeeded' | 'failed' | 'cancelled';
	failedStep: ConversationImportStep | 'none';
	errorCode: string;
	turns: number;
	durationMs: number;
};

type ConversationImportClassification = {
	owner: 'vijayupadya';
	comment: 'Tracks seeding a conversation moved from another chat (such as a Local chat) into a new Copilot agent-host session, to measure how often it fails and where.';
	outcome: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether the import succeeded, failed or was cancelled.' };
	failedStep: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'For a failed import, the code-defined step it failed at; otherwise none.' };
	errorCode: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'For a failed import, the error\'s code (e.g. a file system code such as ENOENT) when it has one in the expected form; otherwise none or other. Never the error message.' };
	turns: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of turns imported.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time to import the conversation in milliseconds.' };
};

/** An error's code when it is a short code-like identifier, so only bounded values are reported. */
function conversationImportErrorCode(error: unknown): string {
	const code = getErrorCode(error);
	return !code ? 'none' : /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/.test(code) ? code : 'other';
}

/**
 * How many times `_ensureClient` re-acquires the SDK client after a cold-start
 * abort caused by a startup-config change. One extra attempt covers the common
 * one-time startup settle observed in the field; the bound prevents livelock if
 * the config keeps changing on every start.
 */
const MAX_STARTUP_CONFIG_RETRIES = 1;
const MAX_SESSION_RESTORE_ATTEMPTS = 5;
/** How many SDK clients chat config resolution tries when the client is replaced while it resolves managed settings. */
const MAX_CHAT_CONFIG_CLIENT_ATTEMPTS = 3;
/** Bounds the background Computer Use plugin download, including a stalled response body. */
const COMPUTER_USE_DOWNLOAD_TIMEOUT_MS = 2 * 60 * 1000;
/** Clients show the helper app's icon at up to 64 pixels, so 128 stays sharp on Retina displays. */
const COMPUTER_USE_HELPER_APP_ICON_SIZE = 128;

/** `origin` value written by the VS Code extension-host Copilot CLI feature. */
const EXTENSION_HOST_CLI_MARKER_ORIGIN = 'vscode';

/** File name of the marker written beside a Copilot CLI session's SDK event log. */
const EXTENSION_HOST_CLI_MARKER_FILE = 'vscode.metadata.json';

type LegacyMarkerFallbackEvent = {
	sharedBulkFile: string;
	perInstallBulkFile: string;
	candidateCount: number;
	notVSCodeCount: number;
	existingFileCount: number;
	missingSessionDirectoryCount: number;
	writtenCount: number;
	failedCount: number;
	durationMs: number;
};

type LegacyMarkerFallbackClassification = {
	sharedBulkFile: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the shared bulk metadata file in the Copilot home was present, missing or unreadable.' };
	perInstallBulkFile: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the older per-install globalStorage bulk metadata file was present, missing or unreadable.' };
	candidateCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of distinct sessions across both bulk files.' };
	notVSCodeCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Entries skipped because they are not VS Code-created sessions or have an invalid session id.' };
	existingFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'VS Code sessions that already had a per-session marker.' };
	missingSessionDirectoryCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'VS Code sessions whose session-state directory no longer exists.' };
	writtenCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'VS Code sessions whose missing per-session marker the agent host restored, making them adoptable.' };
	failedCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Per-session markers that could not be written.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Time taken in milliseconds.' };
	owner: 'vijayupadya';
	comment: 'Agent host fallback for legacy extension-host Copilot CLI sessions recorded only in the bulk metadata files, for machines where the extension backfill never ran (including remote hosts). Counts only; sent once per host process when migration is on and a bulk file exists.';
};

/** Whether an error from `session.resume` indicates a corrupt or invalid `workspace.yaml` file on disk. */
function isInvalidWorkspaceMetadataError(error: unknown): boolean {
	const message = getErrorMessage(error);
	return message.includes('Failed to load workspace from') && message.includes('workspace.yaml');
}

function getReadOnlyHistoryError(error: unknown): ErrorInfo | undefined {
	const message = getErrorMessage(error);
	if (isInvalidWorkspaceMetadataError(error)) {
		return { errorType: 'invalidWorkspaceMetadata', message };
	}
	if (/Failed to initialize standalone session (?:extensions|tools)\b/i.test(message)) {
		return {
			errorType: 'sessionExtensionsUnavailable',
			message: localize('copilotAgent.sessionExtensionsUnavailable', "This chat is read-only because its extensions or tools could not be initialized. Repair the Copilot CLI plugin configuration and reopen the chat to try again. {0}", message),
		};
	}
	if (isCopilotJournalCorruptionError(error)) {
		return {
			errorType: 'sessionHistoryCorrupted',
			message: localize('copilotAgent.sessionHistoryCorrupted', "This chat is read-only because its session history is damaged or incompatible. Some history may be unavailable. {0}", message),
		};
	}
	return undefined;
}

/** Whether a native or JSON-RPC-wrapped SDK error indicates a blocked Windows UNC host (`security.allowedUNCHosts`). */
function isDisallowedUncHostError(error: unknown): boolean {
	if (getErrorCode(error) === 'ERR_UNC_HOST_NOT_ALLOWED') {
		return true;
	}
	const message = getErrorMessage(error);
	return message.includes('ERR_UNC_HOST_NOT_ALLOWED')
		|| (message.includes('UNC host') && (message.includes('access is not allowed') || message.includes('security.allowedUNCHosts')));
}

/** Thrown when reading the user's MCP server configuration fails, so live runtime startup stays fail-closed while history reads can fall back to persisted events. */
class CopilotMcpConfigReadError extends Error {
	constructor(cause: unknown) {
		super(getErrorMessage(cause), { cause });
		this.name = 'CopilotMcpConfigReadError';
	}
}

/**
 * Shape of the `vscode.metadata.json` marker written next to a Copilot CLI
 * session's SDK event log. Other Copilot CLI hosts (e.g. the GitHub Copilot
 * app) write the same file with a non-`vscode` `origin`.
 */
interface IExtensionHostCliMarker {
	readonly origin?: string;
	readonly customTitle?: string;
	readonly created?: number;
	readonly modified?: number;
	/** Whether the user archived the session in the extension host list. */
	readonly archived?: boolean;
	/** Folder-mode repository root recorded by the extension host. */
	readonly repositoryProperties?: { readonly repositoryPath?: string };
	/** Worktree-mode checkout; `worktreePath` is the directory the session ran in. */
	readonly worktreeProperties?: { readonly worktreePath?: string; readonly repositoryPath?: string; readonly branchName?: string; readonly baseBranchName?: string };
	readonly workspaceFolder?: { readonly folderPath?: string };
}

interface IExtensionHostCliMarkerRead {
	readonly marker: IExtensionHostCliMarker | undefined;
	readonly diagnostics: NonNullable<IAgentChatAdoptionResult['diagnostics']>;
}

function extensionHostCliMarkerRead(marker: IExtensionHostCliMarker | undefined): IExtensionHostCliMarkerRead {
	return {
		marker,
		diagnostics: {
			markerStatus: marker ? 'valid' : 'invalid',
			provenance: isExtensionHostCliMarker(marker) ? 'legacy' : marker?.origin === 'other' ? 'external' : 'unknown',
			markerFromCache: false,
		},
	};
}

function parseExtensionHostCliMarker(raw: string): IExtensionHostCliMarker | undefined {
	try {
		const parsed = JSON.parse(raw) as unknown;
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as IExtensionHostCliMarker : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether a marker identifies a chat created by the VS Code extension host —
 * the only chats migration ever adopts.
 *
 * Mirrors the extension host's `getSessionOrigin`: honor an explicit `origin`
 * (the GitHub Copilot app writes `other`), else guess `vscode` only when older
 * origin-less markers carry VS Code-specific properties.
 */
function isExtensionHostCliMarker(marker: IExtensionHostCliMarker | undefined): boolean {
	if (!marker || Object.keys(marker).length === 0) {
		return false;
	}
	if (marker.origin !== undefined) {
		return marker.origin === EXTENSION_HOST_CLI_MARKER_ORIGIN;
	}
	return marker.repositoryProperties !== undefined
		|| marker.worktreeProperties !== undefined
		|| marker.workspaceFolder !== undefined;
}

/**
 * Title of a legacy extension-host Copilot CLI chat, mirroring the extension's
 * `getSessionTitleImpl`: the CLI `name` (set by a rename), then the custom title
 * the extension staged in the marker, then the SDK summary.
 */
function extensionHostCliTitle(sdkName: unknown, customTitle: unknown, sdkSummary: unknown): string | undefined {
	const trimmed = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
	return trimmed(sdkName) ?? (typeof customTitle === 'string' && customTitle.trim() ? customTitle : undefined) ?? trimmed(sdkSummary);
}

/**
 * Working directory candidates the extension host recorded for a chat, in
 * precedence order, used when the SDK reports none. A worktree session ran in
 * its checkout, not the repository root — but that checkout may since have been
 * deleted, so callers fall through to the next candidate that still exists.
 */
function extensionHostCliWorkingDirectoryPaths(marker: IExtensionHostCliMarker | undefined): string[] {
	return [
		marker?.worktreeProperties?.worktreePath,
		marker?.workspaceFolder?.folderPath,
		marker?.repositoryProperties?.repositoryPath,
		marker?.worktreeProperties?.repositoryPath,
	].filter((path): path is string => typeof path === 'string' && path.length > 0);
}

/**
 * The local repository root the extension host recorded for a chat. Survives a
 * deleted worktree checkout, unlike resolving git from the working directory.
 */
function extensionHostCliRepositoryPath(marker: IExtensionHostCliMarker | undefined): string | undefined {
	const path = marker?.worktreeProperties?.repositoryPath ?? marker?.repositoryProperties?.repositoryPath;
	return typeof path === 'string' && path.length > 0 ? path : undefined;
}

/** The catalog status while a Microsoft account has no service ready to list models from. */
function getUnlistedAccountCatalogStatus(context: CopilotAccountContext): AgentModelCatalogStatus | undefined {
	if (context.kind === 'legacy' || context.kind === 'ready') {
		return undefined;
	}
	return context.kind === 'error' ? 'error' : 'pending';
}

/**
 * Shape of the extension-host Copilot CLI `vscode.requests.metadata.json`
 * sidecar written next to a session's SDK event log. Only the fields adoption
 * needs are modelled; `copilotRequestId` is the SDK `user.message` envelope id,
 * which is also the turn id `mapSessionEvents` restores turns under.
 */
interface IExtensionHostCliRequestDetails {
	readonly copilotRequestId?: string;
	readonly responseModelId?: string;
	readonly creditsUsed?: number;
}

/** Copilot bills in nano-AIU; the extension host persists whole credits. */
const NANO_AIU_PER_CREDIT = 1_000_000_000;

/** A client's watch on a chat's background work, which follows whichever session backs the chat. */
class BackgroundWorkWatch extends Disposable {
	private readonly _observation = this._register(new MutableDisposable<IDisposable>());

	constructor(private readonly _published: () => readonly BackgroundWork[]) {
		super();
	}

	/** Observes the session now backing the chat, starting from the list the chat already shows. */
	attach(session: CopilotAgentSession): void {
		this._observation.value = session.observeBackgroundWork(this._published());
	}
}

/**
 * Agent provider backed by the Copilot SDK {@link CopilotClient}.
 */
export class CopilotAgent extends Disposable implements IAgent {
	private readonly _sessionSync: CopilotSessionSync;
	readonly id = COPILOT_CLI_AGENT_PROVIDER_ID;
	readonly agentHostCapabilities = { workspaceConversion: true } as const;
	protected readonly _now = Date.now;

	private readonly _onDidChatProgress = this._register(new Emitter<AgentSignal>());
	readonly onDidChatProgress = this._onDidChatProgress.event;
	private readonly _onDidChangeChatHistory = this._register(new Emitter<IAgentChatHistoryChange>());
	/** Reports a chat reloaded from storage to take it over from another process, so the host replaces its turns. */
	readonly onDidChangeChatHistory = this._onDidChangeChatHistory.event;

	private readonly _managedSettingsResolver: CopilotManagedSettingsResolver;
	/** Bumped by every credential, account, endpoint or client change so a harness policy result from before it is not published. */
	private _managedSettingsGeneration = 0;
	/** Whether harness policy has been resolved, so a new client keeps the advertised agents current. */
	private _harnessPolicyRequested = false;
	private readonly _authenticationRequired = observableValueOpts<Omit<AuthRequiredParams, 'channel'> | undefined>(
		{ owner: this, equalsFn: structuralEquals },
		undefined,
	);
	private readonly _entraAuthentication: CopilotEntraAuthentication | undefined;
	readonly authenticationRequired: IObservable<Omit<AuthRequiredParams, 'channel'> | undefined> = derived(this, reader =>
		isMicrosoftCopilotAccountContext(this._accountService.state.read(reader))
			? this._entraAuthentication?.authenticationRequired.read(reader)
			: this._authenticationRequired.read(reader) ?? this._entraAuthentication?.authenticationRequired.read(reader));
	private readonly _automationAuthenticationReady = observableValue(this, false);
	/**
	 * Membership channel for chats the agent spawns itself — sub-agents
	 * delegated by a tool call (the same fan-out the `subagent_started` /
	 * `subagent_completed` signals drive). The orchestrator routes these into
	 * the chat catalog so harness-spawned and user-driven chats share one path.
	 */
	private readonly _onDidSpawnChat = this._register(new Emitter<IAgentSpawnChatEvent>());
	readonly onDidSpawnChat = this._onDidSpawnChat.event;
	private readonly _onDidMaterializeChat = this._register(new Emitter<IAgentMaterializeChatEvent>());
	readonly onDidMaterializeChat = this._onDidMaterializeChat.event;
	/**
	 * Fires when the native chat catalog may have changed. The {@link AgentService}
	 * responds with an additive discovery pass.
	 */
	private readonly _onDidDiscoverChats = this._register(new Emitter<readonly IAgentDiscoveredChat[]>());
	readonly onDidDiscoverChats = this._onDidDiscoverChats.event;
	/**
	 * Per-session MCP notifications, fanned in from every active
	 * {@link CopilotAgentSession}. Each session contributes a single
	 * subscription, disposed alongside the session.
	 */
	private readonly _onMcpNotification = this._register(new Emitter<IMcpNotification>());
	readonly onMcpNotification = this._onMcpNotification.event;
	readonly nextActionPrediction = this._register(new CopilotNextActionPredictionHub());
	private readonly _mcpServerLogSubscriptions = this._register(new DisposableMap<symbol, DisposableStore>());
	private readonly _models = observableValue<readonly IAgentModelInfo[]>(this, []);
	readonly models = this._models;
	private readonly _utilityModel = observableValue<ModelSelection | undefined>(this, undefined);
	readonly utilityModel = this._utilityModel;
	private readonly _scopedModelCatalogs = new WeakMap<IAgentHostCredentialSource, IScopedCopilotModelCatalog>();
	/** The user's model routers, while the setting is on. */
	private readonly _modelRouterCatalog = this._register(new MutableDisposable<CopilotModelRouterCatalog>());
	private readonly _modelRouterCatalogListener = this._register(new MutableDisposable());
	/** The model routers clients registered as model sources. Those registered before routers were turned off are listed again when routers turn on. */
	private _registeredModelRouters: readonly IAgentModelSource[] = [];
	/** The catalog's source of {@link _registeredModelRouters}, which the catalog owns. */
	private _registeredModelRouterSource: RegisteredModelRouterSource | undefined;
	private _modelRouter: CopilotModelRouter | undefined;
	/** Which model router agents each chat has. Routing never reads this; launches do. */
	private readonly _modelRouterGuidance = new CopilotModelRouterGuidance();
	/** One decisions gate per runtime client, account and origin, so background client failures never pause model routing. */
	private readonly _decisionsGates = new WeakMap<CopilotClient, LRUCache<string, DecisionsGate>>();
	private readonly _scopedModelClients = this._register(new DisposableMap<IAgentHostCredentialSource, ScopedCopilotClient>());
	/**
	 * The two sources merged into {@link _models}: CAPI models from the CLI's
	 * `models.list` and BYOK models from the renderer bridge registry's serving
	 * window. Tracked separately so each can refresh independently without
	 * clobbering the other; {@link _publishModels} concatenates them for the
	 * picker.
	 */
	private _capiModels: readonly IAgentModelInfo[] = [];
	private _managedModelPolicy: Parameters<typeof projectCopilotManagedModelConfiguration>[1] | undefined;
	/** See {@link _getFallbackAutoModel}. */
	private readonly _fallbackAutoModels = new WeakSet<IAgentModelInfo>();
	private readonly _fallbackAutoModelsByMetadata = new WeakMap<CopilotAutoTierMetadata, IAgentModelInfo>();
	private _fallbackAutoModelWithoutTiers: IAgentModelInfo | undefined;
	private _autoTierMetadata: CopilotAutoTierMetadata | undefined;
	/** Whether a catalog has published {@link _autoTierMetadata}; until then, the host-wide tiers are unknown. */
	private _autoTierMetadataPublished = false;
	/** The last logged Auto presentation, so it is logged when it changes rather than on every publish. */
	private _loggedAutoPresentation: string | undefined;
	/** The models of the registered model sources this agent serves, with their runtime providers. */
	private _modelSourceModels: readonly ICopilotModelSourceModel[] = [];
	/** Waiters for draining model sources whose models running turns still use. */
	private readonly _modelSourceIdleWaiters = new Set<{ readonly id: string; readonly resolve: () => void }>();
	private readonly _onDidRejectModelSourceCredential = this._register(new Emitter<{ readonly id: string; readonly turnStartedAt: number }>());
	readonly onDidRejectModelSourceCredential = this._onDidRejectModelSourceCredential.event;
	/** Completions outside any chat, on model sources' models or Copilot utility models, such as the host's utility requests. */
	private readonly _completionSessions: CopilotCompletionSessions;
	private _byokModels: readonly IAgentModelInfo[] = [];
	private _lastByokModelsEnabledConfig: unknown = Symbol('uninitialized');

	/** Model IDs whose long-context tier costs the same as the default tier (free long context). */
	private readonly _freeLongContextModels = new Set<string>();

	/**
	 * Bounded exponential-backoff retry for failed or unexpectedly empty model refreshes.
	 * Overridable in tests to avoid real delays.
	 */
	protected readonly _modelRefreshMaxAttempts: number = MODEL_REFRESH_MAX_ATTEMPTS;
	protected readonly _modelRefreshBaseDelayMs: number = MODEL_REFRESH_BASE_DELAY_MS;
	protected readonly _modelRefreshMaxDelayMs: number = MODEL_REFRESH_MAX_DELAY_MS;
	/** Pending model-refresh retry timer; cleared on a fresh refresh, shutdown, or dispose. */
	private readonly _modelRefreshRetry = this._register(new MutableDisposable());
	/**
	 * Invalidates model requests bound to a superseded token/client/catalog
	 * source. Token identity alone is insufficient: restarting the client for
	 * a `COPILOT_GH_HOST` change keeps the same token while changing the CAPI
	 * endpoint whose catalog is authoritative.
	 */
	private _modelCatalogGeneration = 0;
	/** Whether the last catalog status carried an error, so the next status clears it. */
	private _modelCatalogErrorPublished = false;
	/**
	 * Forced refreshes are deferred to the next task so related lifecycle
	 * changes (for example an auth update arriving with a startup-config
	 * change) collapse into one enumeration of the final token/client source.
	 */
	private _scheduledModelRefresh: { readonly deferred: DeferredPromise<void>; generation: number } | undefined;
	private readonly _modelRefreshSchedule = this._register(new MutableDisposable());
	/**
	 * In-flight {@link refreshModels} call, so overlapping triggers (an auth
	 * token change landing on top of a periodic tick) collapse into a single
	 * `models.list` request. Only covers the request itself: {@link _refreshModels}
	 * returns as soon as it *schedules* a backoff retry, so a pending retry
	 * never suppresses a later tick — which is what lets the scheduler act as
	 * the long-term retry path once the bounded attempts are exhausted.
	 */
	private _modelRefreshInFlight: Promise<void> | undefined;

	/**
	 * Settles when the current *invalidating* model refresh has republished the
	 * catalog. Unlike {@link _scheduledModelRefresh} — which the scheduler
	 * clears before it awaits the `models.list` request — this spans the whole
	 * window, from the credential or client change that scheduled the refresh
	 * until the replacement catalog lands.
	 *
	 * While it is set, the published catalog still belongs to the superseded
	 * credential, so a model found in it may be gone once the refresh settles.
	 */
	private _invalidatingModelRefresh: Promise<void> | undefined;

	private _client: CopilotClient | undefined;
	private readonly _sandboxCertificate: CopilotSandboxCertificate;
	private readonly _customizationInstallations: CopilotCustomizationInstallations;
	private readonly _extensionSdkPathByClient = new WeakMap<CopilotClient, string>();
	/** Built-in plugin directories registered with the shared client; sessions trust reads of their bundled resources. */
	private _builtinPluginDirectories: readonly URI[] = [];
	private _computerUsePlugin: CopilotComputerUsePlugin | undefined;
	/** Cancels the background Computer Use plugin download; cleared when it settles. */
	private readonly _computerUseDownload = this._register(new MutableDisposable<DisposableStore>());
	/** Present while Computer Use is offered by this local macOS Agent Host; shared by all chats. */
	private readonly _computerUsePermissionSetup = this._register(new MutableDisposable<CopilotComputerUsePermissionSetup>());
	private readonly _computerUseAvailability: CopilotComputerUseAvailability;
	/** The platform whose desktop Computer Use operates: the Agent Host's own. */
	private readonly _hostPlatform: NodeJS.Platform = process.platform;
	private _clientGeneration = 0;
	/** Server names in the user's Copilot MCP configuration at its last read; `undefined` until it has been read. */
	private _userMcpServerNames: ReadonlySet<string> | undefined;
	private _clientStartupAuthentication: { readonly enterpriseHost: string | undefined; readonly token: string | undefined } | undefined;
	private _clientStarting: Promise<CopilotClient> | undefined;
	/**
	 * Coalesces the whole acquire-and-self-heal sequence in `_ensureClient` so
	 * that all concurrent callers share a single, global retry budget for
	 * startup-config-changed aborts (rather than each caller getting its own).
	 */
	private _ensureClientHealing: Promise<CopilotClient> | undefined;
	private _clientStopping: Promise<void> | undefined;
	private _clientStartupAttemptCount = 0;
	private _proxyRefresh: Promise<void> | undefined;
	private _appliedProxyState: ICopilotClientProxyState = { kerberosSpn: undefined, certificates: [] };
	/**
	 * Reasons for a client restart that is parked until every chat is idle. See
	 * {@link _requestClientRestart}; drained by {@link _applyPendingClientRestart}.
	 */
	private readonly _pendingClientRestartReasons = new Set<string>();
	private _pendingClientRestartWaiter: DeferredPromise<void> | undefined;
	private _closedConnectionRecovery: { readonly clientFailureId: string; readonly promise: Promise<ICopilotClosedConnectionRecoveryResult> } | undefined;
	private readonly _authenticationSequencer = new Sequencer();
	private _updatingGitHubCredentials = false;
	private readonly _githubCredentials = this._register(new CopilotGitHubCredentials());
	private readonly _scopedClients = this._register(new DisposableMap<string, ScopedCopilotClient>());
	private readonly _scopedClientStartup = new WeakMap<CopilotClient, { readonly config: CopilotAgentStartupConfig; readonly proxy: ICopilotClientProxyState }>();
	private readonly _credentialSources = new Map<string, IAgentHostCredentialSource>();
	private readonly _persistedChatHistory = new Map<string, { readonly identity: string; readonly result: Promise<Awaited<ReturnType<typeof mapSessionEvents>>> }>();
	private readonly _credentialPins = new Map<string, IAgentHostScopedCredential>();
	private readonly _preparedCredentials = new Map<string, { readonly turnId: string; readonly credential: IAgentHostScopedCredential }>();
	readonly supportsScopedCredentials = true;
	readonly supportsVirtualWorkspaces = true;
	private _githubCredentialInvalid = false;
	private _telemetryAuthenticationGeneration = 0;
	private _gitHubEndpointGeneration = 0;
	private _serverToolHost: IAgentServerToolHost | undefined;

	setServerToolHost(host: IAgentServerToolHost): void {
		this._serverToolHost = host;
	}

	/** Reflects the restricted-telemetry entitlement from `/copilot_internal/user`. */
	private _restrictedTelemetryEnabled = false;
	private readonly _onDidChangeRestrictedTelemetry = this._register(new Emitter<void>());
	readonly onDidChangeRestrictedTelemetry = this._onDidChangeRestrictedTelemetry.event;

	get restrictedTelemetryEnabled(): boolean {
		return this._restrictedTelemetryEnabled;
	}

	private readonly _chatEntriesBySdkId = this._register(new DisposableMap<string, CopilotChatEntry>());
	private readonly _backgroundWorkWatches = this._register(new DisposableResourceMap<BackgroundWorkWatch>());
	/** Sessions that may issue SDK callbacks before joining `_chatEntriesBySdkId`. */
	private readonly _sessionsPendingRegistration = this._register(new DisposableSet<CopilotAgentSession>());
	private readonly _connectorRefreshTasks = new WeakMap<CopilotAgentSession, Promise<void>>();
	private readonly _extensionPreferenceSequencer = new Sequencer();
	private _extensionPreferenceRevision = 0;
	private readonly _appliedExtensionRevisions = new WeakMap<CopilotAgentSession, number>();
	private readonly _extensionReconciliationFailures = new WeakMap<CopilotAgentSession, { readonly revision: number; readonly message: string }>();
	private readonly _queuedExtensionCatchUps = new WeakSet<CopilotAgentSession>();
	private readonly _pluginMutations: CopilotPluginMutationQueue;
	private readonly _pluginUpdateSequencer = new Sequencer();
	private _pendingBulkPluginUpdate: Promise<readonly IAgentPluginUpdateResult[]> | undefined;
	/** The runtime auto-updates plugins only for Copilot CLI sessions, so the host applies the same pass to its own sessions. */
	private _pluginAutoUpdate: Promise<void> | undefined;
	private _lastPluginAutoUpdate: number | undefined;
	/** Exact host chat URI -> persisted provider backing; live SDK sessions are tracked separately. */
	private readonly _chatBackings = new Map<string, IPersistedChat>();
	/** Selections awaiting replay survive a failed replacement or model update. */
	private readonly _pendingModelSelections = new Map<string, ModelSelection>();
	/** Extension consent approvals by chat key, which outlive the chat's runtime across configuration refreshes. */
	private readonly _extensionSessionApprovals = new Map<string, Set<string>>();
	/** Canvases a configuration refresh is handing from a chat's previous runtime to its replacement. */
	private readonly _canvasHandoffs = new ResourceMap<ICopilotCanvasHandoff>();
	private readonly _releasedCanvasContinuities = new LinkedMap<string, IReleasedCanvasContinuity>();
	private readonly _claimedReleasedCanvasContinuities = new Map<string, IReleasedCanvasContinuity>();
	private readonly _canvasContinuityGenerations = new Map<string, number>();
	private readonly _forgetCanvasContinuityAfterSettlement = new Set<string>();
	private readonly _canvasWatches = new ResourceMap<IAgentChatCanvasWatchHost>();
	private readonly _canvasRestores = new ResourceMap<Promise<void>>();
	private readonly _workingDirectoryMutations = new ResourceMap<CopilotAgentSession>();

	/** Exact chat -> its owner as the host context recorded it (read at use), for fork/restore paths that only know the chat URI. */
	private readonly _chatOwners = new Map<string, IAgentChatOwnerRef>();
	/** Exact chat -> host-selected persistence scope. */
	private readonly _chatStorageScopes = new Map<string, URI>();

	private _rememberChatScope(chat: URI, owner: IAgentChatOwnerRef, storageScope: URI): void {
		this._chatOwners.set(chat.toString(), owner);
		this._chatStorageScopes.set(chat.toString(), storageScope);
	}

	/**
	 * Whether a created or materialized chat is the session-backed chat of
	 * `session`: the host stores it in that session's database (whichever
	 * session owns it now).
	 */
	private _isSessionBackedChat(chat: URI, session: URI): boolean {
		const storage = this._chatStorageScopes.get(chat.toString());
		return this._chatOwners.has(chat.toString()) && !!storage && isEqual(storage, session);
	}

	/** The backing of the chat recorded as stored in `session`'s database, if any. */
	private _sessionBackedChatBacking(session: URI): IPersistedChat | undefined {
		for (const [chatKey, storage] of this._chatStorageScopes) {
			if (isEqual(storage, session) && this._chatOwners.has(chatKey)) {
				return this._chatBackings.get(chatKey);
			}
		}
		return undefined;
	}

	/** The recorded owner reference of a created or materialized chat. */
	private _resolveChatOwnerRef(chat: URI): IAgentChatOwnerRef {
		const owner = this._chatOwners.get(chat.toString());
		if (!owner) {
			throw new Error(`[Copilot] No recorded scope for chat ${chat.toString()}; it must be created or materialized before it can be forked from`);
		}
		return owner;
	}

	/** The current owner of a created or materialized chat. */
	private _resolveChatScope(chat: URI): URI {
		return this._resolveChatOwnerRef(chat).get();
	}

	private _resolveChatStorageScope(chat: URI): URI {
		return this._chatStorageScopes.get(chat.toString()) ?? this._resolveChatScope(chat);
	}

	/** Ref count for chats that still share `scope`, used to decide when scope cleanup can run. */
	private _remainingChatsForScope(scope: URI): number {
		let count = 0;
		for (const recorded of this._chatOwners.values()) {
			if (isEqual(recorded.get(), scope)) {
				count++;
			}
		}
		return count;
	}

	/** Formats a chat backing for host persistence; only separately enumerable SDK sessions report `backingSession`. */
	private _chatBackingResult(sessionId: string, backing: IPersistedChat): IAgentCreateChatResult {
		return {
			providerData: encodeProviderData(backing),
			...(backing.sdkSessionId !== sessionId ? { backingSession: AgentSession.uri(this.id, backing.sdkSessionId) } : {}),
		};
	}
	/** Fires when persisted chat backing data changes after creation. */
	private readonly _onDidChangeChatData = this._register(new Emitter<IAgentChatDataChange>());
	readonly onDidChangeChatData: Event<IAgentChatDataChange> = this._onDidChangeChatData.event;
	private readonly _onDidChatSessionEvent = this._register(new Emitter<IAgentChatSessionEvent>());
	readonly onDidChatSessionEvent = this._onDidChatSessionEvent.event;
	private readonly _sessionLifetimes = new Map<string, CopilotSessionLifetime>();
	private readonly _pendingChatTurns = this._register(new DisposableMap<string, DisposableSet<CancellationTokenSource>>());
	private readonly _pendingSteeringMessages = new Map<string, { readonly message: PendingMessage; readonly sender?: IAgentPendingMessageSender }>();
	/** Provisional chats that defer SDK/session creation until the first send. */
	private readonly _provisionalSessions = new Map<string, IProvisionalSession>();
	private _shutdownPromise: Promise<void> | undefined;
	private _isShuttingDown = false;
	private readonly _plugins: PluginController;
	private readonly _sessionLauncher: CopilotSessionLauncher;
	private readonly _projectExtensionLaunchPolicy: CopilotProjectExtensionLaunchPolicy;
	/** Reconciles live sessions with workspace trust; changes arriving while it runs coalesce into one more pass. */
	private readonly _projectExtensionTrustReconciler = this._register(new Throttler());
	private _pendingProjectExtensionTrustChange: ICopilotProjectExtensionTrustChange | undefined;
	private readonly _gitHubTelemetryForwarder: CopilotGitHubTelemetryForwarder;
	private readonly _secondaryAssignmentContext: CopilotSecondaryAssignmentContext;
	private readonly _githubTelemetryRouter: AgentHostGitHubTelemetryRouter | undefined;
	readonly onDidCustomizationsChange: Event<void>;
	/** Per-session active client state for tools + plugin snapshot tracking. */
	private readonly _activeClients = new ResourceMap<ActiveClient>();
	private _extensionApiServer: AgentHostExtensionApiServer | undefined;
	/** Chats whose history was recovered read-only from persisted events after a resume failure. */
	private readonly _readOnlyChatInputErrors = new Map<string, ErrorInfo>();
	/** Live session -> the turn whose `prepareTurn` launched it; dropped with the session. */
	private readonly _preparedTurnLaunches = new WeakMap<CopilotAgentSession, string>();
	/** Chats an import is resuming, whose launch keeps the permission mode the runtime restored. */
	private readonly _chatsKeepingRestoredPermissionMode = new Set<string>();
	/**
	 * Last host-published customization snapshot per configuration scope (AGENTS.md section 8b).
	 * Updated only from host call boundaries; absence is distinct from an empty list.
	 */
	private readonly _hostCustomizations = new ResourceMap<readonly Customization[]>();
	/** Last host-supplied session settings per configuration scope, retained like {@link _hostCustomizations}. */
	private readonly _sessionSettings = new ResourceMap<IAgentChatSessionSettings>();
	private readonly _slashCommandProvider: CopilotSlashCommandProvider;
	private readonly _worktree: IAgentHostWorktreeResumeService;
	/** The on-device model provider applied at the last client start, if any. */
	private _localModelProvider: ILocalModelProvider | undefined;
	/** Republishes the provider's direct-selection rows when they change. */
	private readonly _localModelRowsListener = this._register(new MutableDisposable());
	/** The GitHub account the provider's routes belong to; `undefined` while signed out or before the provider was applied (`login` is `undefined` when unidentified). */
	private _localModelAccount: { readonly login: string | undefined } | undefined;
	/** Serializes {@link _localModelAccount} updates, so an identity resolved at activation is compared with the next token in order. */
	private readonly _localModelAccountSequencer = new Sequencer();

	constructor(
		requireSessionSyncWorkspace: boolean,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostSessionTitleSignal private readonly sessionTitleSignal: IAgentHostSessionTitleSignal,
		@IAgentHostManagedSettingsService private readonly _managedSettingsService: IAgentHostManagedSettingsService,
		@IAgentHostGitHubEndpointService private readonly _gitHubEndpointService: IAgentHostGitHubEndpointService,
		@IAgentHostOTelService private readonly _otelService: IAgentHostOTelService,
		@IAgentHostCompletions completions: IAgentHostCompletions,
		@IAgentHostCheckpointService private readonly _checkpointService: IAgentHostCheckpointService,
		@IAgentHostReviewService private readonly _reviewService: IAgentHostReviewService,
		@IAgentHostCustomizationEnablementService private readonly _customizationEnablementService: IAgentHostCustomizationEnablementService,
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
		@IProductService private readonly _productService: IProductService,
		@IByokLmBridgeRegistry private readonly _byokBridgeRegistry: IByokLmBridgeRegistry,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@ICopilotApiService private readonly _copilotApiService: ICopilotApiService,
		@IAgentHostProxyResolver private readonly _proxyResolver: IAgentHostProxyResolver,
		@IFileService private readonly _fileService: IFileService,
		@IAgentHostWorktreeIsolation worktree: IAgentHostWorktreeIsolation,
		@IAgentHostStartupPerformance private readonly _startupPerformance: IAgentHostStartupPerformance,
		@IByokLmProxyService byokLmProxyService: IByokLmProxyService,
		@ILocalModelSetupService private readonly _localModelSetupService: ILocalModelSetupService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
		@IRequestService requestService: IRequestService,
		@ICopilotAccountService private readonly _accountService: ICopilotAccountService,
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
		@IAgentHostClientCommandsRegistry private readonly _clientCommandsRegistry: IAgentHostClientCommandsRegistry,
	) {
		super();
		this._sessionSync = new CopilotSessionSync(this._configurationService, this._sessionDataService, this._gitService, this._logService, this._fileService, requireSessionSyncWorkspace);
		this._managedSettingsResolver = this._register(new CopilotManagedSettingsResolver(this._logService));
		this._register(this._managedSettingsService.setSource(() => this._resolveHarnessPolicy()));
		this._pluginMutations = this._register(new CopilotPluginMutationQueue(this._logService));
		this._entraAuthentication = this._accountService.authentication;
		if (this._entraAuthentication) {
			this._register(autorun(reader => this._onDidChangeAccountContext(this._accountService.state.read(reader))));
			this._register(this._entraAuthentication.onDidRevoke(() => {
				void this._requestClientRestart('Microsoft authentication cleared').catch(error => this._logService.error('[Copilot] Failed to restart runtime after Microsoft authentication was cleared', error));
				void this._applyKeptGitHubCredentialWhenSettled()
					.catch(error => this._logService.error('[Copilot] Failed to apply the GitHub credential kept during Microsoft authentication', error));
			}));
		}
		this._register(new CopilotBuiltinAgentsStore(this._fileService));
		this._register(this._githubCredentials.onDidRequestRefresh(() => this._handleCopilotSessionAuthRequired(false)));
		if (this._copilotApiService.onDidRefreshCopilotUser) {
			this._register(this._copilotApiService.onDidRefreshCopilotUser(({ githubToken, context }) => {
				if (this._githubCredentials.token === githubToken) {
					this._applyRestrictedTelemetry(context && {
						...context,
						telemetryEndpoint: toRestrictedTelemetryEndpoint(context.telemetryEndpoint),
					});
				}
			}));
		}
		if (isAgentHostTelemetryService(this._telemetryService)) {
			this._register(this._telemetryService.registerCopilotTelemetryProvider(this.id, () => this.getTelemetryContext()));
			this._register(this._telemetryService.onDidChangeTelemetryLevel(() => {
				this._revokeSessionTelemetryIfDisabled().catch(err =>
					this._logService.error('[Copilot] Failed to revoke session telemetry', err)
				);
			}));
		}
		this._worktree = worktree;
		this._configurationService.publishRootTransientValues?.({
			[CopilotCliVSCodeAssignmentContextKey]: undefined,
			[agentModelCatalogStatusKey(this.id)]: 'pending',
		});
		this._lastStartupConfig = this._readClientStartupConfig();
		this._updateComputerUsePermissionSetup();
		this._computerUseAvailability = this._register(this._instantiationService.createInstance(CopilotComputerUseAvailability, {
			isOffered: () => this._lastStartupConfig.computerUse && this._localModelSetupService.isLocalAgentHost,
			// Publishing never starts the shared client; it refreshes once the client starts.
			listPlugins: async () => this._client ? (await this._client.rpc.plugins.list()).plugins : undefined,
			resolveManagedSettings: async () => {
				const client = this._client;
				const token = this._githubCredentials.token;
				// Without the user's token, the runtime resolves another account's or only the device's policy. A Microsoft
				// account's policy needs a session. A new token resolves the policy again.
				if (!client || !token || isMicrosoftCopilotAccountContext(this._accountService.state.get())) {
					return undefined;
				}
				return (await this._managedSettingsResolver.resolve(client.rpc.managedSettings, token)).resolved;
			},
			enablePlugin: () => this._retryAfterClosedConnection('setPluginEnabled', async client => {
				await this._pluginMutations.run('enable Computer Use plugin', () => client.rpc.plugins.enable({ names: [COMPUTER_USE_PLUGIN_NAME] }));
			}),
			reloadLiveChats: () => this._reloadPluginSessions('enablement', this._allLiveSessions().filter(session => !this._usesScopedClient(session))),
		}));
		this._sessionTelemetryRevoked = !isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService);
		this._plugins = this._register(this._instantiationService.createInstance(PluginController, () => this._ensureClient()));
		this._sessionLauncher = this._instantiationService.createInstance(CopilotSessionLauncher);
		this._projectExtensionLaunchPolicy = this._register(new CopilotProjectExtensionLaunchPolicy(this._configurationService, this._logService));
		this._register(this._projectExtensionLaunchPolicy.onDidChangeExemptions(change => {
			// Shutdown and disposal end every admission; no session is left to reconcile.
			if (!this._isShuttingDown && !this._store.isDisposed) {
				this._scheduleProjectExtensionTrustReconciliation(change);
			}
		}));
		this._sandboxCertificate = this._instantiationService.createInstance(CopilotSandboxCertificate);
		this._customizationInstallations = this._register(new CopilotCustomizationInstallations(
			() => this._ensureClient(),
			async (client, sessionId) => {
				const copilotClient = client as CopilotClient;
				const createSession = () => this._sessionLauncher.createCustomizationPolicySession(
					copilotClient,
					sessionId,
					this._copilotHomeService.home.fsPath,
					this._getSessionCredentials().githubCredentials,
					this._getGitHubHostUri(),
				);
				const telemetryEnabledAtStart = isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService);
				let session = await createSession();
				if (telemetryEnabledAtStart && !isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService)) {
					try {
						await session.disconnect();
					} catch {
						// best-effort teardown before re-creating with telemetry disabled
					}
					session = await createSession();
				}
				return {
					client,
					sessionId: session.sessionId,
					dispose: async () => {
						try {
							await session.disconnect();
						} catch (error) {
							this._logService.debug(`[Copilot] Hidden customization policy session '${session.sessionId}' was already disconnected: ${getErrorMessage(error)}`);
						}
						try {
							await copilotClient.deleteSession(session.sessionId);
						} catch (error) {
							this._logService.debug(`[Copilot] Hidden customization policy session '${session.sessionId}' was already removed: ${getErrorMessage(error)}`);
						}
					},
				};
			},
			requestService,
			() => this._configurationService.getRootValue(platformRootSchema, AgentHostMcpGalleryServiceUrlConfigKey),
		));
		const discoveryRoot = resourceJoinPath(this._copilotHomeService.home, 'session-state');
		this._copilotChatDiscovery = this._register(this._instantiationService.createInstance(CopilotChatDiscovery,
			discoveryRoot, scan => this._emitCopilotChats(scan)));
		this._gitHubTelemetryForwarder = this._instantiationService.createInstance(CopilotGitHubTelemetryForwarder);
		this._secondaryAssignmentContext = this._instantiationService.createInstance(CopilotSecondaryAssignmentContext);
		this._register(this._configurationService.onDidRootConfigChange(() => this._updateVSCodeAssignmentContext()));
		this._updateVSCodeAssignmentContext();
		this._slashCommandProvider = new CopilotSlashCommandProvider(() => this._ensureClient().then(c => c.rpc.commands.list().then(c => c.commands)), undefined, this._logService);
		this._githubTelemetryRouter = isAgentHostTelemetryService(this._telemetryService)
			? new AgentHostGitHubTelemetryRouter(this._telemetryService, this._productService.copilotVersions?.sdk)
			: undefined;
		this._register(this._proxyResolver.onDidRegisterConnection(() => this._refreshProxy()));
		this._register(this._proxyResolver.onDidChangeConfiguration(() => this._refreshProxy()));
		this.onDidCustomizationsChange = this._plugins.onDidChange;
		// Mirror host-owned titles under the SDK conversation id used by the agent's turn spans.
		this._register(sessionTitleSignal.onDidChangeSessionTitle(({ provider, session, title }) => {
			if (provider === this.id) {
				this._otelService.emitSessionTitleChanged(this._sdkConversationId(session), session.toString(), title);
			}
		}));
		// Mirror the sub-agent fan-out signals onto the first-class spawned-
		// chat channel so the orchestrator manages sub-agent chats
		// through the same membership path as user-driven chats.
		this._register(this._onDidChatProgress.event(signal => this._emitSpawnedChatForSubagentSignal(signal)));
		this._register(completions.registerProvider(new CopilotSlashCommandCompletionProvider(this.id,
			{
				ownsSession: session => [...this._chatOwners.values()].some(owner => isEqual(owner.get(), URI.parse(session))) || AgentSession.provider(session) === this.id,
				isRubberDuckEnabled: () => this._isRubberDuckEnabled(),
				isLocalIndexEnabled: () => this._isLocalIndexEnabled(),
				getRuntimeSlashCommands: (sessionId, options) => this._getRuntimeSlashCommands(sessionId, options),
				getMcpSkillCommandNames: sessionId => (this._findSessionChat(this._sessionResourceForCompletions(sessionId)) ?? this._findSessionBySdkId(sessionId))?.getMcpSkillCommandNames() ?? new Set<string>(),
				getSessionCustomizations: (sessionId) => this._getSessionCustomizations(this._sessionResourceForCompletions(sessionId), undefined),
				getPluginMarketplaces: sessionId => this._listPluginMarketplaces(sessionId),
				getPluginMarketplacePlugins: sessionId => this._listPluginMarketplacePlugins(sessionId),
				getInstalledPlugins: sessionId => this._listInstalledPlugins(sessionId),
				getSessionConfigState: (sessionId, chat) => this._getSessionConfigState(sessionId, chat),
			},
			RUNTIME_SLASH_COMMAND_COMPLETION_WAIT_MS,
		)));

		// Restart the CLI client when a setting baked into the client/subprocess at
		// startup changes, disposing any active sessions. These values are applied in
		// `_ensureClient`, so they only take effect on the next client start.
		this._register(this._configurationService.onDidRootConfigChange(() => {
			const trustChange = this._projectExtensionLaunchPolicy.updateTrust();
			if (trustChange) {
				this._scheduleProjectExtensionTrustReconciliation(trustChange);
			}
			this._restartClientIfStartupConfigChanged().catch(err =>
				this._logService.error('[Copilot] Failed to apply root config change', err)
			);
			this._closeSessionsWithStaleConnectorSetting();
			this._revokeSessionTelemetryIfDisabled().catch(err =>
				this._logService.error('[Copilot] Failed to revoke session telemetry', err)
			);
		}));
		const managedPermissions = derivedOpts({ owner: this, equalsFn: equals }, reader => this._managedSettingsService.policy.read(reader).permissions);
		this._register(runOnChange(managedPermissions, () => {
			this._restartClientIfStartupConfigChanged().catch(err =>
				this._logService.error('[Copilot] Failed to apply managed settings change', err)
			);
		}));
		this._register(this._configurationService.onDidRootConfigChange(() => {
			// The migrate-legacy gate is snapshotted at startup (a change requires a
			// window reload), so nothing reacts to it here.
			this._refreshByokModels();
		}));
		this._updateModelRouterCatalog();
		this._register(this._configurationService.onDidRootConfigChange(() => this._updateModelRouterCatalog()));
		// A released chat asks for Next Action Prediction as its resume will, from the user's settings of now. The setting
		// starts off on each host start until a client mirrors it, so a kept reply restored meanwhile waits for it.
		const syncNextActionPrediction = () => this.nextActionPrediction.setEnabled(nextActionPredictionOptions(key => this._configurationService.getRootValue(platformRootSchema, key)).enabled === true);
		syncNextActionPrediction();
		this._register(this._configurationService.onDidRootConfigChange(syncNextActionPrediction));
		// On-device model settings are read live at dispatch. The opt-in is pushed too,
		// so the dispatch gate closes at once; the handler itself changes at the next client start.
		this._register(this._configurationService.onDidRootConfigChange(() => {
			this._localModelProvider?.updateLiveConfig(readLocalModelRootConfig(this._configurationService));
		}));

		// Surface renderer BYOK models in the picker: republish them whenever the
		// set of connected renderer bridges, or any renderer's models, change.
		this._register(this._byokBridgeRegistry.onDidChangeModels(() => {
			this._logService.info('[Copilot] BYOK bridge changed; refreshing models');
			this._refreshByokModels(true);
		}));
		// The BYOK proxy keeps runs going with a capped tool list; tell the user
		// in the affected session's active turn.
		this._register(byokLmProxyService.onDidCapTools(e => {
			this._findSessionBySdkId(e.sessionId)?.reportByokToolsCapped(e.requestedToolCount, e.sentToolCount);
		}));

		// A completion already running may finish on a draining source, as a running turn does.
		this._completionSessions = this._register(this._instantiationService.createInstance(CopilotCompletionSessions, () => this._ensureClient(), id => this._modelSourceModels.find(candidate => candidate.servable && candidate.id === id), this._copilotHomeService.home.fsPath));
		// A completion holds off the removal of its model's source until its session is deleted. It doesn't hold off a
		// client restart, which ends it: a restart can carry a managed policy change that the next turn must get.
		this._register(this._completionSessions.onDidSettle(() => this._settleModelSourceIdleWaiters()));

		// `COPILOT_GH_HOST` is a subprocess env var (applied in `_ensureClient`) the
		// CLI reads only at spawn time. When the configured GitHub Enterprise host
		// changes - notably the startup race where the workbench pushes
		// `githubEnterpriseUri` just after the client's initial spawn - restart the
		// client so it comes up pointed at the right host. Driven off the endpoint
		// service's `onDidChange` (which fires after its endpoints are recomputed)
		// rather than the raw config event, so `getEnterpriseHost()` is current here.
		this._register(this._gitHubEndpointService.onDidChange(() => {
			this._gitHubEndpointGeneration++;
			this._invalidateManagedSettings();
			this._telemetryAuthenticationGeneration++;
			Promise.all([
				this._applyGitHubToken(undefined, undefined),
				this._restartClientIfStartupConfigChanged(),
			]).catch(err =>
				this._logService.error('[Copilot] Failed to restart client after endpoint change', err)
			);
		}));
	}

	/**
	 * Translates the sub-agent fan-out signals into the first-class spawned-
	 * chat channel: `subagent_started` -> {@link onDidSpawnChat}
	 * (carrying the spawning tool call as the chat's parent edge). A completed
	 * subagent chat stays live and subscribable (it is removed only on session
	 * teardown), so there is no corresponding end event. The signals themselves
	 * are left untouched so the existing sub-agent behavior is preserved.
	 */
	private _emitSpawnedChatForSubagentSignal(signal: AgentSignal): void {
		const spawn = SubagentChatSignal.toSpawnEvent(signal, chat => {
			const owner = this._chatOwners.get(chat);
			return owner && { owner: owner.get().toString(), format: owner.getSubagentChatUriFormat() };
		});
		if (spawn) {
			this._onDidSpawnChat.fire(spawn);
		}
	}

	private _lastStartupConfig: CopilotAgentStartupConfig;
	private _sessionTelemetryRevoked: boolean;

	private _isLocalIndexEnabled(): boolean {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.LocalIndexEnabled) !== false;
	}

	private _isRubberDuckEnabled(): boolean {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.RubberDuck) ?? DEFAULT_COPILOT_RUBBER_DUCK_ENABLED;
	}

	private _isClaudeAdvisorEnabled(): boolean {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ClaudeAdvisor) === true;
	}

	private _isIndexedSearchEnabled(): boolean {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.IndexedSearch) !== false;
	}

	private _isExecutionSubagentEnabled(): boolean {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ExecutionSubagent) === true;
	}

	private _getExecutionSubagentModel(): string {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ExecutionSubagentModel)?.trim() ?? DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL;
	}

	/**
	 * Auto is presented as Fusion when CAPI's tiers include a Fusion tier this account can run. With CAPI's tiers
	 * but no runnable Fusion tier, Auto stays Auto with CAPI's other tiers. Without CAPI's tiers, Auto has no tiers.
	 */
	private _isFusionEnabled(): boolean {
		return !!this._autoTierMetadata && offersFusionAutoTier(this._autoTierMetadata);
	}

	private _isLocalMemoryEnabled(): boolean {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.LocalMemory) === true;
	}

	private _getSkillCharBudget(): number {
		return normalizeSkillCharBudget(this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SkillCharBudget));
	}

	private _getSearchSubagentModel(): string {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SearchSubagentModel)?.trim() ?? '';
	}

	private _getCopilotSdkLogLevelSetting(): CopilotSdkLogLevelSetting {
		return this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.CopilotSdkLogLevel) ?? 'info';
	}

	private _getCopilotRuntimePath(): string | undefined {
		const runtimePath = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.RuntimePath);
		return runtimePath ? runtimePath : undefined;
	}

	private _getPolicyHelper(): string | undefined {
		const policyHelper = normalizeCopilotPolicyHelperConfig(this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.PolicyHelper));
		return policyHelper ? JSON.stringify(policyHelper) : undefined;
	}

	/**
	 * Returns the installed Computer Use plugin. On a cache miss the client starts
	 * without it while the plugin downloads in the background; the client then
	 * restarts once it is installed, so a slow or unreachable download never
	 * blocks ordinary chats.
	 */
	private async _resolveComputerUsePlugin(): Promise<string | undefined> {
		this._computerUsePlugin ??= this._instantiationService.createInstance(CopilotComputerUsePlugin, COMPUTER_USE_PLUGIN_RELEASE);
		const plugin = this._computerUsePlugin;
		if (!plugin.isAvailable) {
			this._logService.warn(`[Copilot] Computer Use requested but unavailable on ${process.platform}-${process.arch}`);
			return undefined;
		}
		const pluginPath = await plugin.getInstalledPath();
		if (pluginPath) {
			this._logService.info(`[Copilot] Registering Computer Use built-in plugin: ${pluginPath}`);
			return pluginPath;
		}
		void this._downloadComputerUsePlugin(plugin);
		return undefined;
	}

	private async _resolveBrowserUsePlugin(runtimePaths: Promise<ICopilotRuntimePaths>): Promise<string | undefined> {
		const { pluginsPath } = await runtimePaths;
		const pluginPath = join(pluginsPath, BROWSER_USE_PLUGIN_NAME);
		if (!await FsPromises.exists(join(pluginPath, '.plugin', 'plugin.json'))) {
			this._logService.warn('[Copilot] Browser Use requested but the Copilot SDK does not bundle it');
			return undefined;
		}
		this._logService.info(`[Copilot] Registering Browser Use built-in plugin: ${pluginPath}`);
		return pluginPath;
	}

	private async _downloadComputerUsePlugin(plugin: CopilotComputerUsePlugin): Promise<void> {
		if (this._computerUseDownload.value) {
			return;
		}
		const store = new DisposableStore();
		const cancellation = new CancellationTokenSource();
		store.add(toDisposable(() => cancellation.dispose(true)));
		let timedOut = false;
		disposableTimeout(() => {
			timedOut = true;
			cancellation.cancel();
		}, COMPUTER_USE_DOWNLOAD_TIMEOUT_MS, store);
		this._computerUseDownload.value = store;
		const stopWatch = StopWatch.create();
		let result: ComputerUsePluginInstallResult;
		let statusCode: number | undefined;
		try {
			const pluginPath = await plugin.resolve(cancellation.token);
			result = pluginPath ? 'installed' : 'other';
			// A start still in flight starts again with the plugin by itself.
			if (pluginPath && this._client && this._lastStartupConfig.computerUse) {
				void this._requestClientRestart('Computer Use plugin installed');
			}
		} catch (error) {
			this._logService.warn(`[Copilot] Computer Use plugin unavailable: ${getErrorMessage(error)}`);
			if (error instanceof ComputerUsePluginInstallError) {
				result = error.failure;
				statusCode = error.statusCode;
			} else if (isCancellationError(error)) {
				result = timedOut ? 'timeout' : 'cancelled';
			} else {
				result = 'other';
			}
		} finally {
			if (this._computerUseDownload.value === store) {
				this._computerUseDownload.clear();
			}
		}
		reportComputerUsePluginInstall(this._telemetryService, {
			result,
			statusCode,
			durationMs: stopWatch.elapsed(),
			pluginVersion: COMPUTER_USE_PLUGIN_RELEASE.version,
			target: COMPUTER_USE_PLUGIN_TARGET,
		});
	}

	private _resolveCopilotSdkLogLevel(configured: CopilotSdkLogLevelSetting): NonNullable<NonNullable<CopilotClientOptions['observability']>['logLevel']> {
		return configured === 'trace' || this._logService.getLevel() === LogLevel.Trace ? 'all' : 'info';
	}

	private _getEnterpriseHost(): string | undefined {
		return this._gitHubEndpointService.getEnterpriseHost();
	}

	private _getGitHubHostUri(): string {
		return this._gitHubEndpointService.getEnterpriseUri() ?? 'https://github.com';
	}

	/** The credentials a session launched for a chat signs in with: the Microsoft account when one is selected and the chat has no scoped GitHub credential. */
	private _getSessionCredentials(chat?: URI): Pick<CopilotSessionLaunchPlan, 'githubCredentials' | 'accountContext'> {
		const scoped = chat && this._scopedClients.get(chat.toString());
		if (scoped?.credentials.usesScopedCredential) {
			return { githubCredentials: scoped.credentials };
		}
		if (chat && this._credentialSources.has(chat.toString())) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Scoped Copilot runtime is unavailable');
		}
		if (isMicrosoftCopilotAccountContext(this._accountService.state.get())) {
			return { githubCredentials: CopilotGitHubSessionCredentials.fromClientAuthentication(undefined), accountContext: this._accountService.requireReady() };
		}
		const credentials = this._githubCredentials.forSession();
		return {
			githubCredentials: this._getEnterpriseHost() && !scoped?.workspace
				? CopilotGitHubSessionCredentials.fromClientAuthentication(credentials.token)
				: credentials,
		};
	}

	private _captureChatCredential(context: IResolvedCopilotChatContext, turnId?: string, preparing = false): IAgentHostScopedCredential | undefined {
		this._persistedChatHistory.delete(context.chatKey);
		const source = context.credentials ?? this._credentialSources.get(context.chatKey);
		if (!source) {
			return undefined;
		}
		const previousSource = this._credentialSources.get(context.chatKey);
		const previousCatalog = previousSource && this._scopedModelCatalogs.get(previousSource);
		this._credentialSources.set(context.chatKey, source);
		const prepared = this._preparedCredentials.get(context.chatKey);
		if (!preparing) {
			this._preparedCredentials.delete(context.chatKey);
		}
		const resource = this._gitHubEndpointService.getCopilotResource();
		const available = source.getCredential({ session: context.ownerSession.toString(), resource: resource.resource, scopes: resource.scopes_supported });
		const usable = (candidate: IAgentHostScopedCredential | undefined): candidate is IAgentHostScopedCredential => candidate !== undefined
			&& candidate.resource === resource.resource && candidate.token.trim().length > 0 && !/[\r\n]/.test(candidate.token)
			&& (candidate.expiresAt === undefined || Number.isFinite(candidate.expiresAt)) && isScopedCredentialUsable(candidate);
		if (!usable(available)) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Scoped Copilot authentication is required', { resources: [resource] });
		}
		if (previousCatalog?.credentials.isCurrentCredential(available) && !this._scopedModelCatalogs.has(source)) {
			this._scopedModelCatalogs.set(source, previousCatalog);
		}
		const credential = !preparing && turnId !== undefined && prepared?.turnId === turnId ? prepared.credential : available;
		if (!usable(credential)) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Scoped Copilot authentication is required', { resources: [resource] });
		}
		const captured = { ...credential };
		if (preparing && turnId !== undefined) {
			this._preparedCredentials.set(context.chatKey, { turnId, credential: captured });
		}
		return captured;
	}

	private async _applyChatCredentialBoundary(context: IResolvedCopilotChatContext, credential: IAgentHostScopedCredential | undefined, turnId?: string): Promise<void> {
		const scoped = this._scopedClients.get(context.chatKey);
		if (!credential && !scoped?.workspace) {
			return;
		}
		const preparedForTurn = turnId !== undefined && context.target && this._preparedTurnLaunches.get(context.target) === turnId;
		const startup = scoped?.client && this._scopedClientStartup.get(scoped.client);
		const busy = context.target?.hasActiveTurn || context.target?.hasActiveSubagents;
		const staleStartup = !preparedForTurn && !busy && startup && (!startup.config.equals(this._readClientStartupConfig()) || !equals(startup.proxy, this._readCopilotProxyState()));
		const replaceClient = scoped && (credential && !scoped.credentials.isCurrentCredential(credential) || staleStartup);
		if (context.target && (credential && (!context.target.usesScopedGitHubCredentials || !scoped?.credentials.isCurrentCredential(credential)) || staleStartup)) {
			if (busy) {
				throw new CopilotSessionConfigurationBusyError(context.target);
			}
			await this._destroyLiveSession(context.target, true);
		}
		if (replaceClient) {
			await scoped.stop();
			this._scopedClients.deleteAndDispose(context.chatKey);
		}
		if (credential) {
			this._credentialPins.set(context.chatKey, credential);
		}
	}

	private async _ensureClientForChat(chat: URI, workingDirectory?: URI): Promise<CopilotClient> {
		const chatKey = chat.toString();
		const workspace = workingDirectory && toCopilotWorkspace(workingDirectory);
		const hasScopedCredentials = this._credentialSources.has(chatKey);
		const credential = hasScopedCredentials ? this._credentialPins.get(chatKey) : undefined;
		if (hasScopedCredentials && (!credential || !isScopedCredentialUsable(credential))) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Scoped Copilot authentication is required');
		}
		let scoped = this._scopedClients.get(chatKey);
		if (workspace && scoped?.workspace && (workspace.kind === 'local' || !isEqual(workspace.root, scoped.workspace.root))) {
			throw new Error('Changing the working directory of a virtual Copilot session is not supported');
		}

		if (workspace?.kind === 'virtual' && scoped && !scoped.workspace) {
			await scoped.stop();
			this._scopedClients.deleteAndDispose(chatKey);
			scoped = undefined;
		}
		if (!scoped && workspace?.kind !== 'virtual' && !credential) {
			return this._ensureClientForSession();
		}
		if (!scoped) {
			// Virtual filesystems are client-wide; keep scoped credentials on that same dedicated client.
			let options: ScopedCopilotClientOptions;
			if (workspace?.kind === 'virtual') {
				options = { kind: 'virtual', workspace, credential };
			} else if (credential) {
				options = { kind: 'credential', credential };
			} else {
				throw new Error('A scoped Copilot runtime requires credentials or a virtual workspace');
			}
			const created = new ScopedCopilotClient(credential, () => this._startClientWithConfigRetry(options), error => this._logService.error(getErrorMessage(error), '[Copilot] Failed to stop scoped runtime'), workspace?.kind === 'virtual' ? workspace : undefined);
			this._scopedClients.set(chatKey, created);
			scoped = created;
			void created.starting.catch(() => {
				if (this._scopedClients.get(chatKey) === created) {
					this._scopedClients.deleteAndDispose(chatKey);
				}
			});
		}
		return scoped.starting;
	}

	private async _ensureClientForSession(): Promise<CopilotClient> {
		if (isMicrosoftCopilotAccountContext(this._accountService.state.get())) {
			this._accountService.requireReady();
		}
		while (true) {
			const client = await this._ensureClient();
			const authentication = this._clientStartupAuthentication;
			// Connector enablement is a per-session option, so only Enterprise still requires the client's startup token to match.
			if (!this._areCopilotConnectorsEnabled() || authentication
				&& authentication.enterpriseHost === this._getEnterpriseHost()
				&& (!authentication.enterpriseHost || authentication.token === this._githubCredentials.token)) {
				return client;
			}

			await this._requestClientRestart('GitHub Enterprise authentication changed before Copilot Connector session launch');
			if (!this._client) {
				continue;
			}
			const waiter = this._pendingClientRestartWaiter ??= new DeferredPromise<void>();
			await waiter.p;
		}
	}

	/** Retries a restore when its acquired SDK client is replaced, preserving lazy acquisition and startup overlap. */
	private async _retryRestoreAfterClientReplacement<T>(restore: (acquireClient: () => Promise<CopilotClient>) => Promise<T>, chat?: URI): Promise<T> {
		if (chat && this._credentialSources.has(chat.toString())) {
			return restore(() => this._ensureClientForChat(chat));
		}
		for (let attempt = 1; ; attempt++) {
			let client: CopilotClient | undefined;
			let generation: number | undefined;
			try {
				const result = await restore(async () => {
					client = await this._ensureClientForSession();
					generation = this._clientGeneration;
					return client;
				});
				if (client && (this._shutdownPromise || this._client !== client || this._clientGeneration !== generation)) {
					throw new CancellationError();
				}
				return result;
			} catch (error) {
				if (attempt >= MAX_SESSION_RESTORE_ATTEMPTS || this._shutdownPromise || !client || this._client === client && this._clientGeneration === generation) {
					throw error;
				}
				this._logService.info('[Copilot] SDK client replaced during session restore; retrying with the current client', error);
			}
		}
	}

	private _isSystemProxyEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostSystemProxyEnabledConfigKey) !== false;
	}

	private _isGitHubMcpServerEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostGitHubMcpServerEnabledConfigKey) !== false;
	}

	/** Reads the user's Copilot MCP configuration and remembers which server names it defines. */
	private async _readUserMcpServers(client: CopilotClient): Promise<Awaited<ReturnType<CopilotClient['rpc']['mcp']['config']['list']>>['servers']> {
		const { servers } = await client.rpc.mcp.config.list();
		this._userMcpServerNames = new Set(Object.keys(servers));
		return servers;
	}

	private _isComputerUseEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostComputerUseEnabledConfigKey) === true;
	}

	/** Only the local desktop agent host may operate the user's browser; the plugin registers a native messaging host on this machine. */
	private _isBrowserUseEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostBrowserUseEnabledConfigKey) === true
			&& this._localModelSetupService.isLocalAgentHost;
	}

	/**
	 * Keeps the macOS permission setup in step with the startup configuration: it exists only while this local Agent
	 * Host offers Computer Use on macOS, the one platform whose permissions it sets up. Other platforms and hosts keep
	 * the plugin's ordinary prompts and publish no setup status.
	 */
	private _updateComputerUsePermissionSetup(): void {
		if (!this._lastStartupConfig.computerUse || this._hostPlatform !== 'darwin' || !this._localModelSetupService.isLocalAgentHost) {
			this._computerUsePermissionSetup.clear();
		} else if (!this._computerUsePermissionSetup.value) {
			// The runtime hands the plugin this process's environment and the Copilot home as `COPILOT_HOME`.
			const path = getComputerUseHelperAppPath(process.env['COPILOT_COMPUTER_USE_HOME'], this._copilotHomeService.home.fsPath, os.homedir());
			this._computerUsePermissionSetup.value = this._instantiationService.createInstance(CopilotComputerUsePermissionSetup, { path, readIcon: () => readMacAppIcon(path, COMPUTER_USE_HELPER_APP_ICON_SIZE) });
		}
	}

	private _areCopilotConnectorsEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostMcpConnectorsEnabledConfigKey) === true;
	}


	private _readClientStartupConfig(): CopilotAgentStartupConfig {
		return new CopilotAgentStartupConfig(
			this._isRubberDuckEnabled(),
			this._isClaudeAdvisorEnabled(),
			this._isLocalMemoryEnabled(),
			this._getSkillCharBudget(),
			this._getCopilotSdkLogLevelSetting(),
			this._getCopilotRuntimePath(),
			this._getEnterpriseHost(),
			this._isSystemProxyEnabled(),
			this._isGitHubMcpServerEnabled(),
			this._managedSettingsService.policy.get().permissions,
			this._isLocalIndexEnabled(),
			this._configurationService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey) === true,
			this._getSearchSubagentModel(),
			readLocalModelRootConfig(this._configurationService).enabled,
			this._isExecutionSubagentEnabled(),
			this._getExecutionSubagentModel(),
			this._isComputerUseEnabled(),
			this._getPolicyHelper(),
			this._isBrowserUseEnabled(),
			this._isModelRouterEnabled(),
			this._areClientDecisionsEnabled(),
			normalizeCopilotPolicyHelperFailureMode(this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.PolicyHelperFailureMode)),
			this._isIndexedSearchEnabled(),
		);
	}

	/** Selects the provider for the client being started and returns it when its handler should be installed; users who haven't opted in keep the default networking path. */
	private _applyLocalModelSelection(startupConfig: CopilotAgentStartupConfig): ILocalModelProvider | undefined {
		if (!startupConfig.localModel && !this._localModelProvider) {
			return undefined;
		}
		const live = readLocalModelRootConfig(this._configurationService);
		const selection = startupConfig.localModel ? selectLocalModelProvider({
			enabled: true,
			isLocalAgentHost: this._localModelSetupService.isLocalAgentHost,
			platform: process.platform,
			arch: process.arch,
			libc: detectLibcSync(),
			llamaServerPath: live.llamaServerPath,
		}) : 'none';
		this._logService.info(`[Copilot] On-device model provider: ${selection}`);
		const previousProvider = this._localModelProvider;
		this._localModelProvider = this._localModelSetupService.applySelection(selection);
		this._localModelProvider?.updateLiveConfig(live);
		if (this._localModelProvider !== previousProvider) {
			this._establishLocalModelAccount();
		}
		this._watchLocalModelRows();
		return this._localModelProvider;
	}

	/** Keeps the direct-selection rows in step with the provider: republished and re-synced onto live sessions whenever they or the provider change. */
	private _watchLocalModelRows(): void {
		const provider = this._localModelProvider;
		this._localModelRowsListener.value = provider?.onDidChangeModelRows(() => {
			if (this._shutdownPromise || this._localModelProvider !== provider) {
				return;
			}
			this._publishModels();
			for (const entry of this._chatEntriesBySdkId.values()) {
				entry.chatSession.syncByokModels().catch(err =>
					this._logService.warn(`[Copilot:${entry.chatSession.sessionId}] Failed to sync on-device model rows on live session (${errorCodeForLog(err)})`)
				);
			}
		});
		if (!this._shutdownPromise) {
			this._publishModels();
		}
	}

	/** One direct-selection row per installed family, only while the provider exists. */
	private _getLocalModelRows(): IAgentModelInfo[] {
		return (this._localModelProvider?.getModelRows() ?? []).map((row): IAgentModelInfo => {
			const id = getLocalModelSelectionId(row.id);
			const thinkingLevel = row.thinking ? this._createLocalModelThinkingConfigSchemaProperty(row.thinking, id) : undefined;
			return {
				provider: this.id,
				id,
				name: row.name,
				// Each row's own limits; never copied from the active model.
				...(row.maxContextWindow !== undefined ? { maxContextWindow: row.maxContextWindow } : {}),
				...(row.maxPromptTokens !== undefined ? { maxPromptTokens: row.maxPromptTokens } : {}),
				...(row.maxOutputTokens !== undefined ? { maxOutputTokens: row.maxOutputTokens } : {}),
				supportsVision: false,
				...(thinkingLevel ? { configSchema: { type: 'object', properties: { [ThinkingLevelConfigKey]: thinkingLevel } } satisfies ConfigSchema } : {}),
				_meta: createLocalModelRowMeta({ familyId: row.familyId, contentId: row.contentId, active: row.active }),
			};
		});
	}

	/** The per-chat thinking level of an on-device model: a `reasoning_effort` template's levels, or Off / On for an `enable_thinking` toggle (on by default in `llama-server`). */
	private _createLocalModelThinkingConfigSchemaProperty(thinking: LocalModelThinkingSupport, modelId: string): ConfigPropertySchema | undefined {
		const { levels, defaultLevel } = getLocalModelThinkingLevels(thinking);
		if (thinking.kind === 'effort') {
			return this._createThinkingLevelConfigSchemaProperty(levels, defaultLevel, modelId);
		}
		return {
			type: 'string',
			title: localize('copilot.modelThinkingLevel.title', "Effort Level"),
			description: localize('copilot.localModelThinking.description', "Controls whether the model thinks before it answers."),
			default: defaultLevel,
			enum: [...levels],
			enumLabels: [localize('copilot.localModelThinking.off', "Off"), localize('copilot.localModelThinking.on', "On")],
			enumDescriptions: [localize('copilot.localModelThinking.offDescription', "Answers without thinking first"), localize('copilot.localModelThinking.onDescription', "Thinks before it answers")],
		};
	}

	/**
	 * Calls the provider's `onAccountChanged` when a token from a different GitHub account replaces the current one (a
	 * renewed token for the same account isn't a change). An account that can't be identified counts as a change.
	 */
	private _updateLocalModelAccount(token: string): Promise<void> {
		return this._localModelAccountSequencer.queue(async () => {
			if (!this._localModelProvider) {
				this._localModelAccount = undefined;
				return;
			}
			const login = await this._resolveLocalModelAccountLogin(token);
			if (this._githubCredentials.token !== token) {
				return;
			}
			const previous = this._localModelAccount;
			this._localModelAccount = { login };
			if (previous && (previous.login === undefined || login === undefined || previous.login !== login)) {
				this._logService.info('[Copilot] GitHub account changed; invalidating on-device model routes');
				this._localModelProvider?.onAccountChanged();
			}
		});
	}

	/** Records the account signed in when a provider is applied, so a later token from another account is a change; queued to compare before newer tokens. */
	private _establishLocalModelAccount(): void {
		const token = this._githubCredentials.token;
		void this._localModelAccountSequencer.queue(async () => {
			if (!this._localModelProvider || !token) {
				this._localModelAccount = undefined;
				return;
			}
			this._localModelAccount = { login: await this._resolveLocalModelAccountLogin(token) };
		});
	}

	private async _resolveLocalModelAccountLogin(token: string): Promise<string | undefined> {
		try {
			return (await this._copilotApiService.resolveUserLogin?.(token))?.toLowerCase() || undefined;
		} catch {
			return undefined;
		}
	}

	private _updateVSCodeAssignmentContext(): void {
		const value = this._configurationService.getRootConfigValues?.()[CopilotCliVSCodeAssignmentContextKey];
		if (typeof value === 'string') {
			this._telemetryService.setExperimentProperty('abexp.assignmentcontext', value);
		}
	}

	/**
	 * Restart the CLI client when a startup-baked value changes, but defer past any
	 * in-flight turn — see {@link _requestClientRestart} — so the new values are
	 * picked up at the next quiet point rather than by killing live work.
	 * An in-flight start aborts if any startup value changes.
	 */
	private async _restartClientIfStartupConfigChanged(): Promise<void> {
		const previous = this._lastStartupConfig;
		const current = this._readClientStartupConfig();
		if (current.equals(previous)) {
			return;
		}
		const changed = current.describeChangesFrom(previous);
		this._lastStartupConfig = current;
		if (!current.computerUse) {
			this._computerUseDownload.clear();
		}
		this._updateComputerUsePermissionSetup();
		void this._computerUseAvailability.refresh();
		if (current.proxyTargetChangedFrom(previous)) {
			this._refreshProxy();
		}
		if (this._client) {
			this._logService.info(`[Copilot] Startup config changed (${changed}), restarting CopilotClient`);
		}
		if (current.indexedSearch !== previous.indexedSearch) {
			this._stopIdleScopedClientsWithStaleIndexedSearch().catch(err =>
				this._logService.error('[Copilot] Failed to stop idle scoped runtimes after an indexed search change', err)
			);
		}
		await this._requestClientRestart(`startup config changed: ${changed}`);
	}

	/**
	 * Scoped clients otherwise pick up a changed startup config on their chat's next operation, but an idle runtime
	 * keeps its indexed-search server and its background maintenance until then. Stops idle scoped clients started
	 * with a different indexed-search value; busy ones are retried when their turn ends. A chat's live session is torn
	 * down through its chat sequencer, like {@link _disposeSessionWhenIdle}, so this never races an operation on it.
	 */
	private async _stopIdleScopedClientsWithStaleIndexedSearch(): Promise<void> {
		const isStale = (chatKey: string, scoped: ScopedCopilotClient) => {
			const startup = scoped.client && this._scopedClientStartup.get(scoped.client);
			return !this._shutdownPromise && this._scopedClients.get(chatKey) === scoped && !!startup && startup.config.indexedSearch !== this._isIndexedSearchEnabled();
		};
		const stop = async (chatKey: string, scoped: ScopedCopilotClient) => {
			this._logService.info(`[Copilot] Stopping idle scoped runtime for ${chatKey} (indexedSearch=${this._isIndexedSearchEnabled()})`);
			await scoped.stop();
			if (this._scopedClients.get(chatKey) === scoped) {
				this._scopedClients.deleteAndDispose(chatKey);
			}
		};
		await Promise.all([...this._scopedClients].map(async ([chatKey, scoped]) => {
			if (!isStale(chatKey, scoped)) {
				return;
			}
			const session = this._findChatByUri(chatKey);
			if (!session) {
				// No registered session: the chat may be creating or resuming one on this client right now. The chat's next
				// operation replaces the stale client at its credential boundary instead.
				return;
			}
			if (session.isDisposed || session.hasActiveTurn || session.hasActiveSubagents) {
				return;
			}
			await this._queueChat(session.sessionId, session.sessionId, 'stopStaleIndexedSearchRuntime', async () => {
				if (!isStale(chatKey, scoped) || session.isDisposed || session.hasActiveTurn || session.hasActiveSubagents || this._findSessionBySdkId(session.sessionId) !== session) {
					return;
				}
				const canvasHandoff = session.takeCanvasProjection();
				if (canvasHandoff) {
					this._canvasHandoffs.set(session.chatChannelUri, canvasHandoff);
				}
				await this._destroyLiveSession(session, true);
				await stop(chatKey, scoped);
			});
		}));
	}

	/**
	 * Requests a CLI client restart, running it immediately when every chat is
	 * idle and otherwise parking it until the last in-flight turn or subagent
	 * ends.
	 *
	 * Restarting tears the SDK sessions down, and a torn-down session stops
	 * producing the events that finalize its protocol turn — the client would be
	 * left with a turn that never completes, cancels, or errors, i.e. a session
	 * that spins forever. A background subagent can still be finishing after its
	 * root turn went idle; tearing it down strands its chat and revokes the SDK
	 * session's GitHub token provider registration while the subagent still
	 * needs it. Startup-only values (session sync, the SDK log level, the
	 * enterprise host, the system proxy) can also change without any user
	 * action, from an experiment or policy refresh, so this must never be paid
	 * for with a running turn. {@link _ensureClient} reads them fresh on the next
	 * start, so applying the restart late is always correct.
	 *
	 * Returns whether an existing or starting client accepted the restart request.
	 */
	private async _requestClientRestart(reason: string): Promise<boolean> {
		if (this._shutdownPromise || (!this._client && !this._clientStarting)) {
			return false;
		}
		this._pendingClientRestartReasons.add(reason);
		if (this._clientStarting) {
			try {
				await this._clientStarting;
			} catch {
				this._pendingClientRestartReasons.delete(reason);
				return false;
			}
		}
		if (!this._client) {
			return false;
		}
		if (this._updatingGitHubCredentials) {
			this._logService.info(`[Copilot] Deferring CopilotClient restart (${reason}) until GitHub credential updates finish`);
			return true;
		}
		const busyChats = this._chatsWithInFlightWork();
		if (busyChats > 0) {
			this._logService.info(`[Copilot] Deferring CopilotClient restart (${reason}) until ${busyChats} chat(s) finish their in-flight turns and subagents`);
			return true;
		}
		await this._applyPendingClientRestart();
		return true;
	}

	/**
	 * Runs a restart parked by {@link _requestClientRestart} once no chat has
	 * an in-flight turn or subagent. No-op while any is still running; the next
	 * chat to go idle drives this again.
	 */
	private async _applyPendingClientRestart(): Promise<void> {
		if (this._pendingClientRestartReasons.size === 0 || this._shutdownPromise || !this._client || this._updatingGitHubCredentials || this._chatsWithInFlightWork() > 0) {
			return;
		}
		const reason = [...this._pendingClientRestartReasons].join('; ');
		this._logService.info(`[Copilot] Restarting CopilotClient (${reason})`);
		this._clearLegacySessions();
		await this._stopClient();
		// The model list came from the subprocess we just tore down, and the
		// replacement may be pointed at a different CAPI endpoint entirely
		// (`COPILOT_GH_HOST` routes through this same helper). Re-enumerate
		// rather than serving the old client's catalog until the next token
		// change. Not hooked in `_ensureClient`, since `_listModels` calls
		// it and would recurse.
		// Until the refresh lands, keep publishing the last-known list: an empty
		// one makes clients drop the conversation's selected model.
		void this._scheduleModelRefresh();
	}

	/**
	 * Called by a {@link CopilotAgentSession} when its turn or last in-flight
	 * subagent ends. Scheduled off the current stack because the callback fires
	 * from inside that session's SDK event handling and the restart disposes the
	 * session making the call.
	 */
	private _onChatTurnEnded(): void {
		for (const session of this._allLiveSessions()) {
			void this._scheduleConnectorRefresh(session);
			this._scheduleExtensionCatchUp(session);
		}
		queueMicrotask(() => this._closeSessionsWithStaleConnectorSetting());
		// The runtime handles `/computer on|off` and the agent's card without telling the host.
		void this._computerUseAvailability.refresh();
		this._releaseDrainingModelSources();
		if (this._sessionTelemetryRevoked) {
			queueMicrotask(() => {
				this._disposeIdleTelemetryRevokedSessions().catch(err =>
					this._logService.error('[Copilot] Failed to dispose telemetry-revoked session', err)
				);
			});
		}
		if (this._allLiveSessions().some(session => session.requiresRestartAfterProjectExtensionRevocation)) {
			queueMicrotask(() => {
				for (const session of this._allLiveSessions()) {
					if (session.requiresRestartAfterProjectExtensionRevocation) {
						void this._restartIdleSessionAfterUnconfirmedRevocation(session);
					}
				}
			});
		}
		if ([...this._scopedClients.values()].some(scoped => {
			const startup = scoped.client && this._scopedClientStartup.get(scoped.client);
			return startup && startup.config.indexedSearch !== this._isIndexedSearchEnabled();
		})) {
			queueMicrotask(() => {
				this._stopIdleScopedClientsWithStaleIndexedSearch().catch(err =>
					this._logService.error('[Copilot] Failed to stop idle scoped runtimes after an indexed search change', err)
				);
			});
		}
		if (this._pendingClientRestartReasons.size === 0) {
			return;
		}
		queueMicrotask(() => {
			this._applyPendingClientRestart().catch(err =>
				this._logService.error('[Copilot] Failed to apply deferred client restart', err)
			);
		});
	}

	/**
	 * Revokes session telemetry on existing runtime sessions when the effective
	 * telemetry level drops below `USAGE`, without waiting for every chat across
	 * the host to become idle. Idle sessions and the hidden customization policy
	 * session are torn down immediately so they cannot be reused with telemetry
	 * enabled; sessions with in-flight work are marked so they tear down as soon
	 * as their own turn/subagents finish (or before their next turn in
	 * {@link _refreshSessionConfiguration}).
	 */
	private async _revokeSessionTelemetryIfDisabled(): Promise<void> {
		if (this._sessionTelemetryRevoked || isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService)) {
			return;
		}
		this._sessionTelemetryRevoked = true;
		for (const session of [...this._allLiveSessions(), ...this._sessionsPendingRegistration]) {
			session.markTelemetryRevocationRequiresRestart?.();
		}
		const policyRelease = this._customizationInstallations.releasePolicySession();
		await Promise.all([
			policyRelease,
			this._disposeIdleTelemetryRevokedSessions(),
		]);
	}

	/**
	 * Tears down a telemetry-revoked session through its chat sequencer once it
	 * has no active turn or subagent, so disposal never races a concurrently
	 * queued operation on that chat.
	 */
	private _scheduleTelemetryRevokedSessionDisposal(session: CopilotAgentSession): Promise<void> {
		return this._disposeSessionWhenIdle(session, 'disposeTelemetryRevokedSession', () => session.requiresRestartAfterTelemetryRevocation)
			.catch(error => this._logService.warn(`[Copilot:${session.sessionId}] Failed to dispose telemetry-revoked session`, error));
	}

	/**
	 * Tears down `session` through its chat sequencer once it has no active turn or subagent while `required` holds,
	 * handing its canvases to the runtime that next resumes the chat.
	 */
	private _disposeSessionWhenIdle(session: CopilotAgentSession, operation: string, required: () => boolean): Promise<void> {
		if (this._shutdownPromise || !required() || session.isDisposed || session.hasActiveTurn || session.hasActiveSubagents) {
			return Promise.resolve();
		}
		return this._queueChat(session.sessionId, session.sessionId, operation, async () => {
			if (this._shutdownPromise || !required() || session.isDisposed || session.hasActiveTurn || session.hasActiveSubagents || this._findSessionBySdkId(session.sessionId) !== session) {
				return;
			}
			const canvasHandoff = session.takeCanvasProjection();
			if (canvasHandoff) {
				this._canvasHandoffs.set(session.chatChannelUri, canvasHandoff);
			}
			await this._destroyLiveSession(session, true);
		});
	}

	/**
	 * Restarts `session`, which couldn't confirm that an extension whose workspace trust was revoked stopped, once it is
	 * idle: now if it is, otherwise after its turn and subagents end ({@link _onChatTurnEnded}), or before its next send.
	 * Disconnecting the session stops the extensions it ran.
	 */
	private _restartSessionAfterUnconfirmedRevocation(session: CopilotAgentSession): void {
		session.markProjectExtensionRevocationRequiresRestart();
		void this._restartIdleSessionAfterUnconfirmedRevocation(session);
	}

	private async _restartIdleSessionAfterUnconfirmedRevocation(session: CopilotAgentSession): Promise<void> {
		try {
			await this._disposeSessionWhenIdle(session, 'disposeTrustRevokedSession', () => session.requiresRestartAfterProjectExtensionRevocation);
		} catch (error) {
			this._logService.warn(`[Copilot:${session.sessionId}] Failed to restart a session after a workspace trust revocation it couldn't confirm`, error);
		}
	}

	private async _disposeIdleTelemetryRevokedSessions(): Promise<void> {
		if (this._shutdownPromise) {
			return;
		}
		await Promise.all(this._allLiveSessions().map(session => this._scheduleTelemetryRevokedSessionDisposal(session)));
	}

	private async _handleClientOperationFailure(error: unknown, operation: CopilotClientOperation, correlation?: ICopilotFailureCorrelation): Promise<ICopilotClosedConnectionRecoveryResult | undefined> {
		const failureKind = classifyCopilotClientOperationFailure(error);
		if (!failureKind) {
			return undefined;
		}

		const clientFailureId = this._closedConnectionRecovery?.clientFailureId ?? generateUuid();
		const recoveryStarted = failureKind === 'connectionClosed' && !this._shutdownPromise && this._closedConnectionRecovery === undefined;
		reportCopilotClientOperationFailure(this._telemetryService, clientFailureId, failureKind, operation, this._chatsWithActiveTurn(), recoveryStarted, error, correlation);
		if (failureKind !== 'connectionClosed' || this._shutdownPromise) {
			return undefined;
		}

		if (!this._closedConnectionRecovery) {
			const recovery = this._runClosedConnectionRecovery(clientFailureId, failureKind);
			this._closedConnectionRecovery = { clientFailureId, promise: recovery };
			const cleanup = () => {
				if (this._closedConnectionRecovery?.promise === recovery) {
					this._closedConnectionRecovery = undefined;
				}
			};
			recovery.then(cleanup, cleanup);
		}

		return this._closedConnectionRecovery.promise;
	}

	private async _runClosedConnectionRecovery(clientFailureId: string, failureKind: CopilotClientOperationFailureKind): Promise<ICopilotClosedConnectionRecoveryResult> {
		const stopWatch = StopWatch.create();
		const result = await this._doRecoverFromClosedConnection(clientFailureId);
		reportCopilotClientRecovery(this._telemetryService, {
			clientFailureId,
			failureKind,
			durationMs: stopWatch.elapsed(),
			failedTurnCount: result.failedTurnIds.size,
			stopSucceeded: result.stopSucceeded,
		});
		return result;
	}

	private async _doRecoverFromClosedConnection(clientFailureId: string): Promise<ICopilotClosedConnectionRecoveryResult> {
		this._logService.error('[Copilot] Recovering from closed SDK connection');
		const failedTurnIds = new Set<string>();
		const error: ErrorInfo = {
			errorType: 'providerConnectionClosed',
			message: localize('copilotAgent.connectionClosed', "Copilot stopped unexpectedly. Retry your request."),
		};
		for (const chat of this._allLiveSessions().filter(session => !this._usesScopedClient(session))) {
			const clientContext = chat.currentTurnClientContext;
			const failedTurnId = chat.failActiveTurn(error);
			if (failedTurnId) {
				failedTurnIds.add(failedTurnId);
				reportCopilotClientRecoveryTurn(
					this._telemetryService,
					clientFailureId,
					createCopilotFailureCorrelation(chat.sessionUri, chat.chatUri, failedTurnId, chat.sessionId, clientContext),
				);
			}
		}

		this._clearLegacySessions();
		let stopSucceeded = true;
		try {
			await this._stopClient();
		} catch (error) {
			stopSucceeded = false;
			this._logService.error(error, '[Copilot] Failed to stop closed SDK client');
		}
		// Keep the last-known models; an empty list makes clients drop their selected model.
		return { failedTurnIds, stopSucceeded };
	}

	private async _retryAfterClosedConnection<T>(operation: CopilotClientOperation, task: (client: CopilotClient) => Promise<T>, correlation?: ICopilotFailureCorrelation): Promise<T> {
		const client = await this._ensureClient();
		try {
			return await task(client);
		} catch (error) {
			if (!await this._handleClientOperationFailure(error, operation, correlation)) {
				throw error;
			}
			return task(await this._ensureClient());
		}
	}

	private _clientFailureCorrelation(chat: URI, turnId?: string, operationContext?: URI | IAgentChatContext): ICopilotFailureCorrelation {
		const context = this._resolveSendChatContext(chat, operationContext);
		const clientTelemetryContext = URI.isUri(operationContext) ? undefined : operationContext?.clientTelemetryContext;
		return createCopilotFailureCorrelation(context.ownerSession, chat, turnId, context.target?.sessionId ?? context.ownerSessionId, clientTelemetryContext);
	}

	/** Number of live chats (default or peer, across all sessions) with an in-flight turn. */
	private _chatsWithActiveTurn(): number {
		return this._allLiveSessions().filter(session => session.hasActiveTurn).length;
	}

	private _usesScopedClient(session: CopilotAgentSession): boolean {
		return session.usesScopedGitHubCredentials || session.workingDirectory !== undefined && session.workingDirectory.scheme !== Schemas.file;
	}

	private _chatsWithInFlightWork(): number {
		return this._allLiveSessions().filter(session => !this._usesScopedClient(session) && (session.hasActiveTurn || session.hasActiveSubagents)).length;
	}

	private _clearLegacySessions(): void {
		for (const [sessionId, entry] of this._chatEntriesBySdkId) {
			if (!this._usesScopedClient(entry.chatSession)) {
				this._chatEntriesBySdkId.deleteAndDispose(sessionId);
			}
		}
	}

	private async _handleChatOperationFailure(error: unknown, operation: CopilotClientOperation, chat: URI, turnId?: string, context?: URI | IAgentChatContext): Promise<ICopilotClosedConnectionRecoveryResult | undefined> {
		if (!this._credentialSources.has(chat.toString()) && !this._scopedClients.has(chat.toString())) {
			return this._handleClientOperationFailure(error, operation, this._clientFailureCorrelation(chat, turnId, context));
		}
		if (!isCopilotConnectionClosedError(error)) {
			return undefined;
		}
		const session = this._findChatByUri(chat);
		const failedTurnId = session?.failActiveTurn({
			errorType: 'providerConnectionClosed',
			message: localize('copilotAgent.connectionClosed', "Copilot stopped unexpectedly. Retry your request."),
		});
		if (session) {
			await this._destroyLiveSession(session, true);
		}
		const scoped = this._scopedClients.get(chat.toString());
		let stopSucceeded = true;
		try {
			await scoped?.stop();
		} catch (stopError) {
			stopSucceeded = false;
			this._logService.error(stopError, '[Copilot] Failed to stop closed scoped runtime');
		}
		this._scopedClients.deleteAndDispose(chat.toString());
		return { failedTurnIds: new Set(failedTurnId ? [failedTurnId] : []), stopSucceeded };
	}

	protected _createCopilotClient(options: CopilotClientOptions): CopilotClient {
		return new CopilotClient(options);
	}

	private _scheduleProjectExtensionTrustReconciliation(change: ICopilotProjectExtensionTrustChange): void {
		const pending = this._pendingProjectExtensionTrustChange;
		this._pendingProjectExtensionTrustChange = {
			expanded: change.expanded || pending?.expanded === true,
			contracted: change.contracted || pending?.contracted === true,
		};
		// While a pass runs, the throttler keeps only the latest queued pass, which takes every change accumulated meanwhile.
		void this._projectExtensionTrustReconciler.queue(() => this._reconcilePendingProjectExtensionTrustChange())
			.catch(error => this._logService.error('[Copilot] Failed to reconcile project extensions after workspace trust changed', error));
	}

	/** Applies every trust change accumulated since the previous pass. */
	private async _reconcilePendingProjectExtensionTrustChange(): Promise<void> {
		const accumulated = this._pendingProjectExtensionTrustChange;
		this._pendingProjectExtensionTrustChange = undefined;
		if (accumulated) {
			await this._reconcileProjectExtensionsAfterTrustChange(accumulated);
		}
	}

	private async _reconcileProjectExtensionsAfterTrustChange(change: ICopilotProjectExtensionTrustChange): Promise<void> {
		const reconciliation = await this._projectExtensionLaunchPolicy.reconciliationFor(change);
		if (!reconciliation.expanded && reconciliation.revokedExtensionNames.size === 0) {
			return;
		}
		await Promise.all(this._allLiveSessions()
			.filter(session => session.canvasRuntimeEnabled)
			.map(async session => {
				try {
					await session.reconcileProjectExtensionsAfterTrustChange(reconciliation);
				} catch (error) {
					this._logService.error(`[Copilot:${session.sessionId}] Failed to reconcile project extensions after workspace trust changed`, error);
					if (error instanceof CopilotProjectExtensionRevocationError) {
						this._restartSessionAfterUnconfirmedRevocation(session);
					}
				}
			}));
	}

	protected _acquireProjectExtensionLaunchAdmission(session: CopilotAgentSession) {
		// The host allocates each workspace-less chat its own scratch folder directly under the chats root: the default
		// chat's is named after its session, any other chat's is not. Only that exact folder is exempt from workspace trust.
		const scratchFolder = session.workspacelessFolder;
		return this._projectExtensionLaunchPolicy.acquireAdmission(
			session.extensionLaunchDirectories,
			scratchFolder ? { folder: scratchFolder, root: workspacelessChatsRoot(this._environmentService.userHome) } : undefined,
			session.createdWorktree,
		);
	}

	private async _resolveExtensionLaunch(extensionId: string, modulePath: string, source: ExtensionLaunchProviderResolveRequest['source'], extensionBootstrapPath: string) {
		const resolved = await this._projectExtensionLaunchPolicy.resolveLaunch(modulePath, source, extensionBootstrapPath);
		if (!resolved.launch || !this._clientCommandsRegistry.isAvailable) {
			return resolved;
		}
		this._extensionApiServer ??= this._register(new AgentHostExtensionApiServer(caller => this._resolveExtensionCaller(caller), this._logService));
		return {
			launch: {
				...resolved.launch,
				args: [FileAccess.asFileUri('vs/platform/agentHost/node/copilot/extensionHost/agentHostExtensionBootstrap.js').fsPath, ...resolved.launch.args],
				env: { ...resolved.launch.env, ...await this._extensionApiServer.createLaunchEnv(extensionId) },
			},
		};
	}

	/** Verifies an extension process and resolves its owning session and explicitly-joined window. */
	private async _resolveExtensionCaller(caller: IAgentHostExtensionApiCaller): Promise<IAgentHostExtensionApiResolvedCaller> {
		const session = this._findLiveOrPendingSessionBySdkId(caller.sessionId);
		if (!session || session.isDisposed || await session.getExtensionProcessId(caller.extensionId) !== caller.pid) {
			throw new Error(`Extension '${caller.extensionId}' is no longer running in session '${caller.sessionId}'`);
		}
		if (session.isDisposed || this._findLiveOrPendingSessionBySdkId(caller.sessionId) !== session) {
			throw new Error(`Extension '${caller.extensionId}' is no longer running in session '${caller.sessionId}'`);
		}
		const clientId = this._activeClients.get(session.ownerSessionUri)?.explicitClientIdForChat(session.chatChannelUri.toString());
		return {
			sessionUri: session.ownerSessionUri.toString(),
			commands: clientId ? this._clientCommandsRegistry.get(clientId) : undefined,
		};
	}

	// ---- auth ---------------------------------------------------------------

	getDescriptor(): IAgentDescriptor {
		return {
			provider: 'copilotcli',
			displayName: 'Copilot',
			description: localize('copilotAgent.description', "Copilot SDK agent running in the local agent host process"),
			capabilities: {
				multipleChats: { fork: true, sideChat: true },
				multipleWorkingDirectories: { immutablePrimary: true },
				// A client registers model routers only with a host that has them turned on.
				modelSourceRegistration: { formats: [...COPILOT_MODEL_SOURCE_FORMATS, ...(this._isModelRouterEnabled() ? [MODEL_ROUTER_MODEL_SOURCE_FORMAT] : [])].map(format => ({ format })) },
			},
		};
	}

	getProtectedResources(reader?: IReader): ProtectedResourceMetadata[] {
		const copilotResource = this._gitHubEndpointService.getCopilotResource();
		return [
			// Keep the legacy GitHub requirement until the account-choice gate is retired; default-on cleanup is separate.
			this._entraAuthentication || this._byokModels.length > 0 || this._modelSourceModels.length > 0 ? { ...copilotResource, required: false } : copilotResource,
			this._gitHubEndpointService.getRepoResource(),
			...(this._entraAuthentication ? this._accountService.getProtectedResources(reader) : []),
		];
	}

	validateAuthentication(params: AuthenticateParams): void {
		this._entraAuthentication?.validateAuthentication(params, this.getProtectedResources().find(resource => resource.resource === params.resource));
	}

	async getNetworkDiagnosticsEndpoints(): Promise<readonly IAgentHostNetworkEndpoint[]> {
		let capiUrl = process.env['VSCODE_AGENT_HOST_CAPI_URL_OVERRIDE'] || COPILOT_CAPI_URL;
		if (this._githubCredentials.token) {
			try {
				capiUrl = await this._copilotApiService.resolveApiEndpoint(this._githubCredentials.token) || capiUrl;
			} catch (error) {
				this._logService.debug(`[Copilot] CAPI endpoint discovery for network diagnostics failed; using ${capiUrl}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		const capiPingUrl = new URL(capiUrl);
		capiPingUrl.pathname = `${capiPingUrl.pathname.replace(/\/$/, '')}/_ping`;
		return [
			{ name: 'GitHub API', url: this._gitHubEndpointService.getApiBaseUri() },
			{ name: 'Copilot API (CAPI)', url: capiPingUrl.toString() },
		];
	}

	async getNetworkDiagnosticsAccount(): Promise<string | undefined> {
		return this._githubCredentials.token ? this._copilotApiService.resolveUserLogin?.(this._githubCredentials.token) : undefined;
	}

	async getManagedSettingsDiagnostics(): Promise<IAgentHostManagedSettingsSnapshot> {
		this._logService.debug('[Copilot] Collecting runtime managed-settings diagnostics');
		let stage = 'starting the Copilot runtime';
		let timedOut = false;
		const diagnostics = (async () => {
			const client = await this._ensureClient();
			// A shared startup may finish after the probe expires. Do not issue a late query or stop a client used by sessions.
			if (timedOut) {
				throw new CancellationError();
			}
			const token = this._githubCredentials.token;
			const enterpriseHost = this._getEnterpriseHost();
			if (this._clientStartupAuthentication?.enterpriseHost !== enterpriseHost
				|| (!token && this._clientStartupAuthentication?.token)) {
				throw new Error('Copilot runtime authentication is being updated. Retry managed-settings diagnostics after the current work finishes.');
			}
			stage = 'querying native MDM and GitHub managed settings';
			const result = await getCopilotManagedSettingsDiagnostics(client.rpc.managedSettings, token);
			if (this._githubCredentials.token !== token || this._getEnterpriseHost() !== enterpriseHost) {
				throw new Error('Copilot authentication changed while collecting managed-settings diagnostics. Retry the request.');
			}
			return result;
		})();
		const result = await raceTimeout(diagnostics, COPILOT_MANAGED_SETTINGS_DIAGNOSTICS_TIMEOUT_MS, () => { timedOut = true; });
		if (!result) {
			this._logService.warn(`[Copilot] Runtime managed-settings diagnostics timed out while ${stage}`);
			throw new Error(`Copilot runtime diagnostics exceeded 4.5 seconds while ${stage}.`);
		}
		this._logService.debug('[Copilot] Runtime managed-settings diagnostics collected');
		return {
			...result.resolved,
			...(result.account ? { account: result.account } : {}),
			layers: result.layers,
			diagnostics: result.diagnostics,
		};
	}

	async getRemoteControlManagedSettings(gitHubToken: string): Promise<Record<string, unknown> | undefined> {
		const client = await this._ensureClient();
		const result = await this._managedSettingsResolver.resolve(client.rpc.managedSettings, gitHubToken);
		// The runtime reports policy it could not determine, such as a required refresh that failed, as fail-closed.
		if (result.resolved.failClosed) {
			throw new Error('Unable to establish managed remote-control policy');
		}
		const settings = result.resolved.settings;
		if (settings === undefined || settings === null) {
			return undefined;
		}
		if (typeof settings !== 'object' || Array.isArray(settings)) {
			throw new Error('Invalid managed settings document');
		}
		const remoteControl = settings['remoteControl'];
		if (remoteControl === undefined) {
			return undefined;
		}
		if (!remoteControl || typeof remoteControl !== 'object' || Array.isArray(remoteControl)) {
			throw new Error('Invalid managed remote-control policy');
		}
		return remoteControl;
	}

	getCustomizations(): readonly Customization[] {
		return this._plugins.getConfiguredHostCustomizations();
	}

	/** Records the latest host snapshot for `session`; `undefined` means "not published yet", not "empty". */
	private _rememberHostCustomizations(session: URI, customizations: readonly Customization[] | undefined): void {
		if (customizations) {
			this._hostCustomizations.set(session, customizations);
		}
	}

	/** Refreshes the retained host snapshot from a chat-addressed operation context. */
	private _noteHostCustomizations(context: URI | IAgentChatContext | undefined): void {
		if (!context || URI.isUri(context)) {
			return;
		}
		this._rememberHostCustomizations(context.owner.get(), resolveAgentHostCustomizations(context));
		if (context.sessionSettings) {
			this._sessionSettings.set(context.owner.get(), context.sessionSettings);
		}
	}

	/** Returns the retained host snapshot for `session`, or a stable empty singleton if none was published. */
	private _retainedHostCustomizations(session: URI): readonly Customization[] {
		return this._hostCustomizations.get(session) ?? NO_HOST_CUSTOMIZATIONS;
	}

	/** `hostCustomizations` refreshes the retained host snapshot before plugin/MCP resolution. */
	async getChatCustomizations(chat: URI, context: URI | IAgentChatContext, hostCustomizations?: readonly Customization[]): Promise<readonly Customization[]> {
		const resolved = resolveAgentChatContext(context, chat);
		return this._getSessionCustomizations(resolved.owner.get(), hostCustomizations, resolved.sessionSettings);
	}

	private async _getSessionCustomizations(session: URI, hostCustomizations: readonly Customization[] | undefined, settings: IAgentChatSessionSettings | undefined = this._sessionSettings.get(session)): Promise<readonly Customization[]> {
		this._rememberHostCustomizations(session, hostCustomizations);
		const anchors = await this._getSessionCustomizationAnchors(session, settings);
		const activeClient = this._getOrCreateActiveClient(session, anchors.directory);
		if (anchors.applyAdditional) {
			// Provisional (pre-send) or pre-resume: the anchors carry the full ordered
			// root set, so anchor discovery to every root instead of caching a
			// primary-only entry. Skipped for a live session (its tail is already set
			// by materialize/resume — do not clobber it).
			activeClient.pluginController.setAdditionalDirectories(anchors.additionalDirectories);
		}
		const fromPlugins = await activeClient.pluginController.getCustomizationsSettled();
		const customizations = mergeMcpServerCustomizations(fromPlugins, activeClient.pluginController.topLevelMcpCustomizations());
		return applyMcpServerEnablement(customizations, this._retainedHostCustomizations(session));
	}

	async setWorkingDirectory(chat: URI, context: URI | IAgentChatContext, workingDirectory: URI): Promise<void> {
		return this._setWorkingDirectory(chat, context, workingDirectory, false);
	}

	async setChatWorkingDirectory(chat: URI, context: IAgentChatContext, workingDirectory: URI, options?: IAgentChatWorkingDirectoryOptions): Promise<void> {
		return this._setWorkingDirectory(chat, context, workingDirectory, true, options?.replaceSessionWorkspace, options?.additionalDirectories);
	}

	private async _setWorkingDirectory(chat: URI, context: URI | IAgentChatContext, workingDirectory: URI, chatOnly: boolean, replaceSessionWorkspace = false, additionalDirectories?: readonly URI[]): Promise<void> {
		if (additionalDirectories && (!chatOnly || replaceSessionWorkspace)) {
			throw new Error(`Cannot keep the other folders of chat '${chat.toString()}' when its move changes the session's folders`);
		}
		const initial = this._resolveLiveWorkingDirectoryContext(chat, context);
		if (!chatOnly && !initial.isDefaultChat) {
			throw new Error(`Cannot change the working directory for peer chat '${chat.toString()}': live working-directory changes are only supported for the owning default chat`);
		}
		const existingMutation = this._workingDirectoryMutations.get(initial.ownerSession);
		if (existingMutation) {
			throw new Error(`Cannot change the working directory for chat '${chat.toString()}' while another working-directory change is active for its configuration`);
		}
		if (!chatOnly || replaceSessionWorkspace) {
			this._throwIfRecordedChatSharesConfiguration(chat, initial.ownerSession);
			this._workingDirectoryMutations.set(initial.ownerSession, initial.entry);
		}
		try {
			await this._queueChat(initial.sdkSessionId, initial.sdkSessionId, 'setWorkingDirectory', async () => {
				const current = this._resolveLiveWorkingDirectoryContext(chat, context);
				if (current.entry !== initial.entry || current.sdkSessionId !== initial.sdkSessionId) {
					throw new Error(`Cannot change the working directory: chat '${chat.toString()}' is no longer backed by the same live session`);
				}
				if (!chatOnly && !current.isDefaultChat) {
					throw new Error(`Cannot change the working directory for chat '${chat.toString()}': it is no longer the default chat of its session`);
				}
				if (!chatOnly || replaceSessionWorkspace) {
					this._throwIfRecordedChatSharesConfiguration(chat, current.ownerSession);
					for (const candidate of this._chatEntriesBySdkId.values()) {
						const sibling = candidate.chatSession;
						if (sibling !== current.entry && isEqual(sibling.ownerSessionUri ?? sibling.sessionUri, current.ownerSession)) {
							throw new Error(`Cannot change the working directory for chat '${chat.toString()}' while another live chat shares its configuration`);
						}
					}
				}
				if ((current.entry.workingDirectory !== undefined && current.entry.workingDirectory.scheme !== Schemas.file) || workingDirectory.scheme !== Schemas.file || !isAbsolute(workingDirectory.fsPath)) {
					throw new Error(`Cannot change the working directory to non-local or relative resource '${workingDirectory.toString()}'`);
				}
				if (!await this._isExistingDirectory(workingDirectory.fsPath)) {
					throw new Error(`Cannot change the working directory because '${workingDirectory.fsPath}' is not an existing directory`);
				}

				const { entry, ownerSession, resource, isDefaultChat } = current;
				const activeClient = this._activeClients.get(ownerSession);
				if (!activeClient) {
					throw new Error(`Cannot change the working directory: chat '${chat.toString()}' has no active client`);
				}

				const storedMetadata = await this._readWorkingDirectoryMetadata({ storage: resource, owner: ownerSession });
				const replacesPeerRoots = chatOnly && !replaceSessionWorkspace && !isDefaultChat;
				// A chat that keeps its other folders moves only its primary folder; the next send applies the others as its roots
				if (!replacesPeerRoots && !additionalDirectories && (entry.appliedAdditionalDirectories.length > 0 || (!chatOnly && activeClient.pluginController.additionalDirectories.length > 0) || (storedMetadata.workingDirectories?.length ?? 0) > 1)) {
					throw new Error(`Cannot change the working directory for multi-root chat '${chat.toString()}'`);
				}

				const previousWorkingDirectory = entry.workingDirectory;
				if (!previousWorkingDirectory) {
					throw new Error(`Cannot change the working directory: live chat '${chat.toString()}' has no working directory`);
				}
				if (isEqual(previousWorkingDirectory, workingDirectory)) {
					return;
				}
				if (isDefaultChat) {
					await this._pinSiblingWorkingDirectories(chat, ownerSession, previousWorkingDirectory);
				}

				const previousCustomizationDirectory = activeClient.pluginController.directory ?? previousWorkingDirectory;
				const previousCustomizationAdditionalDirectories = [...activeClient.pluginController.additionalDirectories];
				const defaultChatOnlyMove = chatOnly && !replaceSessionWorkspace && isDefaultChat;
				// The roots older builds keep discovering from: those saved by the first chat-only move, else the folders it moves away from.
				const savedSharedRoots = defaultChatOnlyMove ? this._parseWorkingDirectories(storedMetadata.snapshot.sharedCustomizationDirectories, undefined) : undefined;
				const transaction = this._createWorkingDirectoryChangeTransaction({
					resource,
					owner: ownerSession,
					activeClient,
					workingDirectory,
					previousWorkingDirectory,
					previousCustomizationDirectory,
					previousCustomizationAdditionalDirectories,
					previousMetadata: storedMetadata.snapshot,
					updateCustomizationAnchor: !chatOnly || replaceSessionWorkspace,
					followCustomizationAnchor: defaultChatOnlyMove,
					// Still written for older builds, which keep discovery at the original folders; this build does not read it.
					sharedCustomizationDirectories: defaultChatOnlyMove
						? savedSharedRoots?.length ? savedSharedRoots : [previousCustomizationDirectory, ...previousCustomizationAdditionalDirectories]
						: undefined,
					additionalDirectories,
				});
				await entry.setWorkingDirectory(workingDirectory, transaction);
			});
		} finally {
			if (this._workingDirectoryMutations.get(initial.ownerSession) === initial.entry) {
				this._workingDirectoryMutations.delete(initial.ownerSession);
			}
		}
	}

	/**
	 * A peer chat without its own working-directory metadata resumes in the
	 * directory its configuration scope stores, which is the main chat's. Pin
	 * such siblings to their current directory before that shared metadata
	 * moves so a later cold resume cannot silently follow the main chat.
	 */
	private async _pinSiblingWorkingDirectories(movedChat: URI, ownerSession: URI, sharedWorkingDirectory: URI): Promise<void> {
		for (const [siblingKey, siblingOwner] of [...this._chatOwners]) {
			const storageScope = this._chatStorageScopes.get(siblingKey);
			if (siblingKey === movedChat.toString() || !storageScope || !isEqual(siblingOwner.get(), ownerSession) || isEqual(storageScope, ownerSession)) {
				continue;
			}
			const siblingScope: ICopilotMetadataScope = { storage: storageScope, owner: siblingOwner.get() };
			if ((await this._readSessionMetadata(siblingScope, undefined)).workingDirectories) {
				continue;
			}
			const workingDirectory = this._findChatByUri(siblingKey)?.workingDirectory ?? sharedWorkingDirectory;
			// Atomic so a peer that persisted its own directory since the read above is never overwritten with this one.
			const dbRef = this._sessionDataService.openDatabase(storageScope);
			let pinned: boolean;
			try {
				pinned = await dbRef.object.setMetadataValuesIfAbsent(CopilotAgent._META_CWD, {
					[CopilotAgent._META_CWD]: workingDirectory.toString(),
					[CopilotAgent._META_CWDS]: JSON.stringify([workingDirectory.toString()]),
				});
			} finally {
				dbRef.dispose();
			}
			// A declined write means a value exists; only empty placeholder rows left by a rolled-back move still need the pin.
			if (!pinned && !(await this._readSessionMetadata(siblingScope, undefined)).workingDirectories) {
				await this._storeSessionMetadata(siblingScope, undefined, workingDirectory, [workingDirectory], undefined, undefined);
			}
		}
	}

	private _createWorkingDirectoryChangeTransaction(options: IWorkingDirectoryChangeTransactionOptions): ICopilotWorkingDirectoryChangeTransaction {
		const {
			resource,
			owner,
			previousMetadata,
			activeClient,
			workingDirectory,
			previousWorkingDirectory,
			previousCustomizationDirectory,
			previousCustomizationAdditionalDirectories,
		} = options;
		const metadataFor = async (directory: URI): Promise<IWorkingDirectoryMetadataSnapshot> => {
			const project = options.updateCustomizationAnchor !== false
				? await projectFromCopilotContext({ cwd: directory.fsPath }, this._gitService)
				: undefined;
			return {
				...previousMetadata,
				workingDirectory: directory.toString(),
				workingDirectories: JSON.stringify([directory, ...options.additionalDirectories ?? []].map(folder => folder.toString())),
				customizationDirectory: directory.toString(),
				sharedCustomizationDirectories: options.sharedCustomizationDirectories
					? JSON.stringify(options.sharedCustomizationDirectories.map(directory => directory.toString()))
					: undefined,
				...(options.updateCustomizationAnchor !== false ? {
					projectUri: project?.uri.toString(),
					projectDisplayName: project?.displayName,
					projectResolved: 'true',
				} : {}),
			};
		};
		const applyProviderState = async (directory: URI, additionalDirectories: readonly URI[], metadata: IWorkingDirectoryMetadataSnapshot): Promise<void> => {
			const errors: string[] = [];
			if (options.updateCustomizationAnchor !== false || options.followCustomizationAnchor) {
				try {
					activeClient.pluginController.reanchor(directory, options.updateCustomizationAnchor !== false);
				} catch (error) {
					errors.push(`customization anchor: ${getErrorMessage(error)}`);
				}
				try {
					activeClient.pluginController.setAdditionalDirectories(additionalDirectories);
				} catch (error) {
					errors.push(`customization additional roots: ${getErrorMessage(error)}`);
				}
				if (options.followCustomizationAnchor) {
					activeClient.pluginController.publishWhenSettled();
				}
			}
			try {
				await this._storeWorkingDirectoryMetadataSnapshot({ storage: resource, owner }, metadata);
			} catch (error) {
				errors.push(`provider metadata: ${getErrorMessage(error)}`);
			}
			if (errors.length > 0) {
				throw new Error(errors.join('; '));
			}
		};

		return {
			prepare: async () => applyProviderState(workingDirectory, options.additionalDirectories ?? [], await metadataFor(workingDirectory)),
			rollback: () => applyProviderState(previousCustomizationDirectory, previousCustomizationAdditionalDirectories, previousMetadata),
			reconcile: async authoritativeWorkingDirectory => isEqual(authoritativeWorkingDirectory, previousWorkingDirectory)
				? applyProviderState(previousCustomizationDirectory, previousCustomizationAdditionalDirectories, previousMetadata)
				: applyProviderState(authoritativeWorkingDirectory, options.additionalDirectories ?? [], await metadataFor(authoritativeWorkingDirectory)),
		};
	}

	private _resolveLiveWorkingDirectoryContext(chat: URI, context: URI | IAgentChatContext): {
		readonly ownerSession: URI;
		readonly ownerSessionId: string;
		readonly resource: URI;
		readonly sdkSessionId: string;
		readonly entry: CopilotAgentSession;
		/** Whether the chat is its owner's default chat, decided by the host (see {@link isAgentChatDefaultChat}). */
		readonly isDefaultChat: boolean;
	} {
		const resolved = URI.isUri(context)
			? { ownerSession: context, resource: context, owner: fixedChatOwnerRef(context) }
			: { ownerSession: context.owner.get(), resource: resolveAgentChatContext(context, chat).resource, owner: context.owner };
		const backing = this._chatBackings.get(chat.toString());
		const entry = backing ? this._findSessionBySdkId(backing.sdkSessionId) : undefined;
		const ownerSession = entry?.ownerSessionUri ?? entry?.sessionUri;
		if (
			!backing
			|| !entry
			|| backing.sdkSessionId !== entry.sessionId
			|| !isEqual(chat, entry.chatChannelUri)
			|| !ownerSession
			|| !isEqual(resolved.ownerSession, ownerSession)
			|| !isEqual(resolved.resource, entry.resourceUri)
		) {
			throw new Error(`Cannot change the working directory: chat '${chat.toString()}' is unknown, not live, or does not match the supplied context`);
		}
		return {
			ownerSession,
			ownerSessionId: AgentSession.id(ownerSession),
			resource: entry.resourceUri,
			sdkSessionId: entry.sessionId,
			entry,
			isDefaultChat: isAgentChatDefaultChat({ resource: entry.resourceUri, owner: resolved.owner }),
		};
	}

	/**
	 * Copilot applies hooks from the primary working directory only (see
	 * `_hookWorkingDirectories` in sessionCustomizationDiscovery), so in a
	 * multi-root workspace the folder carrying hooks must be the primary. Since
	 * only the primary's hooks run, the picker is only needed to resolve
	 * ambiguity between folders that carry hooks:
	 * - several working directories have hooks under `.github/hooks/` → show the
	 *   Folder picker so the user chooses which folder's hooks lead;
	 * - exactly one does → pin it as the primary and hide the picker;
	 * - none do → hide the picker and leave the current selection as-is (any
	 *   folder is a valid primary when there are no hooks to run).
	 *
	 * The scan is intentionally scoped to `.github/hooks/*.json` only — it does
	 * NOT cover the `settings.json`-based hook sources discovery also recognizes
	 * (`.github/copilot/settings.json`, `.claude/settings.json`) — and never
	 * exposes what it finds as customizations, so what a session exposes is
	 * unchanged.
	 */
	async computeFolderPickerDecision(workingDirectories: readonly URI[], token: CancellationToken = CancellationToken.None): Promise<ISessionFolderPickerDecision | undefined> {
		return computeFolderPickerDecisionForRoots(workingDirectories, (directory, t) => workspaceDirectoryHasHooks(this._fileService, directory, t), token);
	}

	async handleMcpRequest(chat: URI, serverName: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
		let entry = this._findChatByUri(chat);
		if (!entry) {
			const context = await this._resolveMcpRequestChatContext(chat);
			if (context) {
				try {
					entry = await this._queueChat(context.lifetimeId, context.sequencerKey, 'handleMcpRequest', async () => {
						const current = await this._resolveMcpRequestChatContext(chat);
						return current ? current.target ?? this._ensureResolvedChatSession(current) : undefined;
					});
				} catch (error) {
					this._logService.warn(`[Copilot] Failed to resume chat for MCP request: ${chat.toString()}`, error);
				}
			}
		}
		if (!entry || !isEqual(entry.chatChannelUri, chat)) {
			throw new Error(`Method not found: no active chat ${chat.toString()}`);
		}
		return entry.handleMcpRequest(serverName, method, params);
	}

	private async _resolveMcpRequestChatContext(chat: URI): Promise<IResolvedCopilotChatContext | undefined> {
		const owner = this._chatOwners.get(chat.toString());
		if (!owner || !this._chatBackings.has(chat.toString())) {
			return undefined;
		}
		const resource = this._resolveChatStorageScope(chat);
		// No host context reaches an MCP request, so the chat's recorded decision keeps a cold workspace-less chat workspace-less.
		const live = this._findChatByUri(chat);
		const workspaceless = live ? live.workspaceless : (await this._readSessionMetadata({ storage: resource, owner: owner.get() }, undefined)).workspaceless === true;
		const context = this._resolveChatContext(chat, {
			owner,
			resource,
			sessionSettings: undefined,
			launchWorkingDirectories: undefined, workspaceless,
		});
		const provisional = this._provisionalSessions.get(context.provisionalKey);
		// An MCP request must never materialize an unsent draft, but it may address the draft's early launch.
		const reachesEarlyLaunch = !!context.target && !!this._earlyLaunchReservation(context, context.target);
		return provisional && isEqual(provisional.chat, chat) && !reachesEarlyLaunch ? undefined : context;
	}

	async getSessionPlan(session: URI) {
		const entry = this._findSessionChat(session);
		if (!entry) {
			throw new ProtocolError(AHP_SESSION_NOT_FOUND, `No active Copilot session ${session.toString()}`);
		}
		return entry.getSessionPlan();
	}

	async setSessionApproveAll(session: URI, enabled: boolean): Promise<void> {
		const entry = this._findSessionChat(session);
		if (!entry && enabled && this._configurationService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey) === true) {
			throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'Auto approval is restricted by policy');
		}
		if (!enabled && this._configurationService.getRootValue(platformRootSchema, AgentHostGlobalAutoApproveEnabledConfigKey) === true) {
			throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'Global auto approval must be disabled on the host before selecting manual approval');
		}
		if (!this._configurationService.getSessionConfigValues(session.toString())) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Session configuration is not available');
		}
		if (!entry) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Approval mode requires a live Copilot session');
		}
		await entry.setSessionApproveAll(enabled);
	}

	getMcpServerOwners(session: URI): ReadonlyMap<string, string> | undefined {
		return this._findSessionChat(session)?.mcpServerOwners();
	}

	async refreshConnectorSessions(forceConnectorName?: string): Promise<void> {
		if (!this._areCopilotConnectorsEnabled()) {
			return;
		}
		const sessions = this._allLiveSessions();
		for (const session of [...sessions, ...this._sessionsPendingRegistration]) {
			if (!session.isDisposed) {
				session.markConnectorConfigurationChanged(forceConnectorName);
			}
		}
		await Promise.all(sessions.map(session => this._scheduleConnectorRefresh(session)));
	}

	/** Whether the SDK session was launched with a Connector setting other than the current one. Background subagents stop with the runtime, so the change waits for them. */
	private _requiresConnectorSettingRefresh(session: CopilotAgentSession): boolean {
		return !session.hasActiveSubagents && session.connectorsEnabled !== undefined && session.connectorsEnabled !== this._areCopilotConnectorsEnabled();
	}

	/**
	 * Connector availability is fixed when an SDK session opens. A setting change therefore closes each session that
	 * launched with the other value once that session is idle, and its next use resumes it with the current setting.
	 * This never restarts a client, so no chat waits for another chat to go idle.
	 */
	private _closeSessionsWithStaleConnectorSetting(): void {
		for (const session of this._allLiveSessions()) {
			void this._scheduleStaleConnectorSessionDisposal(session);
		}
	}

	private _scheduleStaleConnectorSessionDisposal(session: CopilotAgentSession): Promise<void> {
		// An unsent draft's early launch has nothing on disk to resume; its first send replaces it instead.
		const skip = () => !!this._shutdownPromise || session.isDisposed || session.hasActiveTurn || !this._requiresConnectorSettingRefresh(session)
			|| [...this._provisionalSessions.values()].some(provisional => this._getEarlyLaunch(provisional)?.launch.session === session);
		if (skip()) {
			return Promise.resolve();
		}
		return this._queueChat(session.sessionId, session.sessionId, 'disposeStaleConnectorSession', async () => {
			if (skip() || this._findSessionBySdkId(session.sessionId) !== session) {
				return;
			}
			this._logService.info(`[Copilot:${session.sessionId}] Copilot Connectors setting changed; closing the idle SDK session so it resumes with the current setting`);
			const canvasHandoff = session.takeCanvasProjection();
			if (canvasHandoff) {
				this._canvasHandoffs.set(session.chatChannelUri, canvasHandoff);
			}
			await this._destroyLiveSession(session, true);
		}).catch(error => this._logService.warn(`[Copilot:${session.sessionId}] Failed to close a session launched with a stale Copilot Connectors setting`, error));
	}

	private _scheduleConnectorRefresh(session: CopilotAgentSession): Promise<void> {
		if (!session.hasPendingConnectorRefresh || session.isDisposed || session.hasActiveTurn || session.hasActiveSubagents || this._isShuttingDown) {
			return Promise.resolve();
		}
		const pending = this._connectorRefreshTasks.get(session);
		if (pending) {
			return pending.then(() => this._scheduleConnectorRefresh(session));
		}
		const refresh = this._queueChat(session.sessionId, session.sessionId, 'refreshConnectorSession', async () => {
			if (!this._isShuttingDown) {
				await session.refreshConnectors();
			}
		})
			.catch(error => this._logService.warn(`[Copilot:${session.sessionId}] Failed to schedule Connector MCP refresh`, error))
			.finally(() => this._connectorRefreshTasks.delete(session));
		this._connectorRefreshTasks.set(session, refresh);
		return refresh;
	}

	private _findPluginOperationSession(session: URI | undefined, chat: URI | undefined): CopilotAgentSession | undefined {
		if (chat) {
			const exactChat = this._findChatByUri(chat);
			return exactChat && session && isEqual(exactChat.ownerSessionUri, session) ? exactChat : undefined;
		}
		return session ? this._findSessionChat(session) : undefined;
	}

	async uninstallPlugin(request: IAgentPluginUninstallRequest, session?: URI, chat?: URI): Promise<void> {
		const pluginSpec = request.marketplace ? `${request.name}@${request.marketplace}` : request.name;
		const liveSession = this._findPluginOperationSession(session, chat);
		if (liveSession) {
			await liveSession.uninstallPlugin(pluginSpec, request.directSourceId);
		} else {
			await this._retryAfterClosedConnection('uninstallPlugin', client => this._pluginMutations.run(`uninstall ${pluginSpec}`, () => client.rpc.plugins.uninstall({
				name: pluginSpec,
				directSourceId: request.directSourceId,
			})));
		}
		await Promises.settled([
			this._reloadPluginSessions('uninstall'),
			this._refreshDiscoveredCustomizations(),
		]);
	}

	async listPluginInstallations(session?: URI, chat?: URI): Promise<readonly IAgentPluginInstallation[]> {
		// Session plugins.list also contains runtime-only plugins; only global records establish installation ownership.
		const { plugins } = await this._retryAfterClosedConnection('listPluginInstallations', client => client.rpc.plugins.list());
		const installed = plugins.filter(plugin => plugin.installed !== false && plugin.source !== 'builtin');
		const live = this._findPluginOperationSession(session, chat);
		const effective = installed.length && live ? await live.listInstalledPlugins() : undefined;
		const workingDirectory = live?.workingDirectory;
		const repositoryEnablement = workingDirectory?.scheme === Schemas.file
			? await readCopilotRepositoryPluginEnablement(this._fileService, workingDirectory) : undefined;
		return installed.map(plugin => {
			const matches = effective?.filter(candidate => {
				if (plugin.id && candidate.id) {
					return candidate.id === plugin.id;
				}
				if (candidate.source === 'builtin' || candidate.name !== plugin.name || candidate.marketplace !== plugin.marketplace) {
					return false;
				}
				return candidate.directSourceId !== undefined
					? candidate.directSourceId === plugin.directSourceId
					: installed.filter(installation => installation.name === plugin.name && installation.marketplace === plugin.marketplace).length === 1;
			}) ?? [];
			const ambiguous = effective?.some(candidate =>
				!candidate.id && candidate.directSourceId === undefined
				&& candidate.name === plugin.name && candidate.marketplace === plugin.marketplace
				&& installed.filter(installation => installation.name === plugin.name && installation.marketplace === plugin.marketplace).length > 1);
			const effectivePlugin = matches.length === 1 ? matches[0] : undefined;
			return {
				name: plugin.name,
				marketplace: plugin.marketplace,
				directSourceId: plugin.directSourceId,
				enabled: plugin.enabled,
				// A ready chat omits inactive plugins; an unavailable inventory must remain pending.
				effectiveEnabled: effectivePlugin ? effectivePlugin.enabled : effective !== undefined && matches.length === 0 && !ambiguous ? false : undefined,
				// The runtime resolves managed settings per session, so the chat's inventory states what the organization requires.
				managedDesiredEnabled: effectivePlugin?.managed ? effectivePlugin.managedDesiredEnabled : plugin.managedDesiredEnabled,
				// Team assignment follows the signed-in account, so the chat's inventory is authoritative when it lists the plugin.
				...((effectivePlugin?.team ?? plugin.team) === true ? { team: true } : {}),
				...(plugin.marketplace && repositoryEnablement ? { repositoryEnabled: repositoryEnablement.get(`${plugin.name}@${plugin.marketplace}`) ?? null } : {}),
				resource: plugin.rootPath && isAbsolute(plugin.rootPath) ? URI.file(plugin.rootPath) : undefined,
				contentRevision: this._plugins.runtimePluginContentRevision,
				version: plugin.version,
				description: plugin.description,
				verifiedSource: plugin.verifiedSource,
				iconUrl: plugin.iconUrl,
			};
		});
	}

	async listAgentExtensions(session?: URI, chat?: URI): Promise<IAgentExtensionInventory> {
		const revision = this._extensionPreferenceRevision;
		const inventory = await this._retryAfterClosedConnection('listExtensions', client => client.rpc.extensions.discover());
		if (!inventory || typeof inventory !== 'object' || typeof inventory.mode !== 'string' || !Array.isArray(inventory.extensions)) {
			throw new Error('Copilot returned an invalid extension inventory.');
		}
		const extensions: IAgentExtensionInfo[] = inventory.extensions.flatMap((extension, index) => {
			if (!extension || typeof extension !== 'object'
				|| typeof extension.id !== 'string' || !extension.id
				|| typeof extension.name !== 'string' || !extension.name
				|| typeof extension.path !== 'string' || !isAbsolute(extension.path)
				|| typeof extension.source !== 'string'
				|| typeof extension.enabled !== 'boolean'
				|| extension.plugin !== undefined && (!extension.plugin || typeof extension.plugin !== 'object' || typeof extension.plugin.name !== 'string' || !extension.plugin.name)) {
				this._logService.warn(`[Copilot] Ignoring invalid persisted extension inventory entry at index ${index}`);
				return [];
			}
			if (extension.source !== 'user' && extension.source !== 'plugin') {
				this._logService.warn(`[Copilot] Ignoring persisted extension inventory entry with unsupported source '${extension.source}'`);
				return [];
			}
			return [{
				id: extension.id,
				name: extension.name,
				resource: URI.file(extension.path),
				source: extension.source,
				status: extension.enabled ? 'unknown' : 'disabled',
				...(extension.plugin?.name ? { pluginName: extension.plugin.name } : {}),
			}];
		});
		const persisted: IAgentExtensionInventory = {
			mode: inventory.mode === 'disabled' || inventory.mode === 'load_only' || inventory.mode === 'load_and_augment'
				? inventory.mode
				: 'unknown',
			extensions: this._mergeExtensionInventoryEntries(extensions),
		};
		if (!session) {
			return persisted;
		}
		const liveSession = this._findPluginOperationSession(session, chat);
		if (!liveSession || liveSession.isDisposed) {
			return persisted;
		}
		const persistedById = new Map(persisted.extensions.map(extension => [extension.id, extension]));
		const pending = this._extensionCatchUpPendingError(liveSession);
		const failure = this._extensionReconciliationFailure(liveSession);
		let reconciliation: IAgentExtensionInventory['reconciliation'] = failure
			? { status: 'failed', message: failure }
			: pending ? { status: 'pending', message: pending.message } : undefined;
		let liveExtensions: readonly IAgentExtensionInfo[];
		try {
			liveExtensions = pending || failure || this._isExtensionEnablementCurrent(liveSession) ? await liveSession.listExtensions() : await this._queueChat(liveSession.sessionId, liveSession.sessionId, 'listExtensions', async () => {
				if (this._findPluginOperationSession(session, chat) !== liveSession || liveSession.isDisposed) {
					throw new CopilotExtensionReconcileTargetUnavailableError();
				}
				try {
					do {
						await this._catchUpExtensions(liveSession);
					} while (!this._isExtensionEnablementCurrent(liveSession));
				} catch (error) {
					if (this._findPluginOperationSession(session, chat) !== liveSession || liveSession.isDisposed) {
						throw error;
					}
					reconciliation = {
						status: error instanceof CopilotExtensionReconcilePendingError ? 'pending' : 'failed',
						message: this._extensionReconciliationFailure(liveSession) ?? getErrorMessage(error),
					};
					if (reconciliation.status === 'failed') {
						this._logService.warn(`[Copilot:${liveSession.sessionId}] Canvas extension inventory remains unconfirmed`, error);
					}
				}
				return liveSession.listExtensions();
			});
		} catch (error) {
			if (this._findPluginOperationSession(session, chat) !== liveSession || liveSession.isDisposed) {
				return this.listAgentExtensions(session, chat);
			}
			throw error;
		}
		if (revision !== this._extensionPreferenceRevision || this._findPluginOperationSession(session, chat) !== liveSession) {
			return this.listAgentExtensions(session, chat);
		}
		const liveExtensionIds = new Set(liveExtensions.map(extension => extension.id));
		return {
			mode: persisted.mode,
			...(reconciliation ? { reconciliation } : {}),
			extensions: this._mergeExtensionInventoryEntries([
				...liveExtensions.map(extension => {
					const persistedExtension = persistedById.get(extension.id);
					return {
						...extension,
						...(persistedExtension?.resource ? { resource: persistedExtension.resource } : {}),
						...(persistedExtension?.pluginName ? { pluginName: persistedExtension.pluginName } : {}),
					};
				}),
				...persisted.extensions
					.filter(extension => !liveExtensionIds.has(extension.id)),
			]),
		};
	}

	private _mergeExtensionInventoryEntries(extensions: readonly IAgentExtensionInfo[]): IAgentExtensionInfo[] {
		const result = new Map<string, IAgentExtensionInfo>();
		for (const extension of extensions) {
			const current = result.get(extension.id);
			if (!current) {
				result.set(extension.id, extension);
				continue;
			}
			const statuses = new Set([current.status, extension.status]);
			// A `running` and `dormant` pair merges to `running`: both are enabled and settled, and one copy has started.
			const status = statuses.size === 1 ? current.status
				: statuses.has('starting') ? 'starting'
					: statuses.has('failed') ? 'failed'
						: [...statuses].every(isAgentExtensionEnabledAndSettled) ? 'running'
							: 'unknown';
			result.set(extension.id, {
				...current,
				status,
				resource: current.resource ?? extension.resource,
				pluginName: current.pluginName ?? extension.pluginName,
			});
		}
		return [...result.values()];
	}

	async setAgentExtensionEnabled(extensionId: string, enabled: boolean, session?: URI, chat?: URI): Promise<void> {
		if (!extensionId) {
			throw new Error('Extension id is required.');
		}
		const { extension, targetSession } = await this._extensionPreferenceSequencer.queue(async () => {
			const inventory = await this.listAgentExtensions();
			let extension = inventory.extensions.find(extension => extension.id === extensionId);
			if (!extension && session) {
				extension = (await this._findPluginOperationSession(session, chat)?.listExtensions())?.find(extension => extension.id === extensionId);
			}
			if (!extension) {
				throw new Error(`Extension '${extensionId}' is not available or cannot be managed.`);
			}
			if (extension.source !== 'user' && extension.source !== 'plugin') {
				throw new Error(`Extension '${extensionId}' does not have a manageable source.`);
			}
			try {
				await this._retryAfterClosedConnection('setExtensionEnabled', client => enabled
					? client.rpc.extensions.enable({ ids: [extensionId] })
					: client.rpc.extensions.disable({ ids: [extensionId] }));
			} catch (error) {
				throw new Error(enabled
					? localize('copilot.extensionEnableFailed', "Couldn't enable canvas extension '{0}'. {1}", extension.name, getErrorMessage(error))
					: localize('copilot.extensionDisableFailed', "Couldn't disable canvas extension '{0}'. {1}", extension.name, getErrorMessage(error)));
			}
			const targetSession = session ? this._findPluginOperationSession(session, chat) : undefined;
			this._extensionPreferenceRevision++;
			for (const candidate of this._allLiveSessions()) {
				if (candidate !== targetSession) {
					this._scheduleExtensionCatchUp(candidate);
				}
			}
			return { extension, targetSession };
		});
		if (!targetSession) {
			return;
		}
		const targetSessionId = targetSession.sessionId;
		try {
			await this._queueChat(targetSessionId, targetSessionId, 'reconcileExtensions', async () => {
				const currentSession = this._findPluginOperationSession(session, chat);
				if (!currentSession || currentSession.sessionId !== targetSessionId
					|| !isEqual(currentSession.chatChannelUri, targetSession.chatChannelUri) || currentSession.isDisposed) {
					throw new CopilotExtensionReconcileTargetUnavailableError();
				}
				await this._reconcileExtensionEnablement(currentSession, extensionId, enabled);
				if (this._findPluginOperationSession(session, chat) !== currentSession || currentSession.isDisposed) {
					throw new CopilotExtensionReconcileTargetUnavailableError();
				}
			});
		} catch (error) {
			if (error instanceof CopilotExtensionReconcileTargetUnavailableError) {
				throw new Error(enabled
					? localize('copilot.extensionEnableTargetUnavailable', "After enabling '{0}', the canvas extension change couldn't be confirmed because the selected chat stopped or was replaced. '{0}' is enabled in settings.", extension.name)
					: localize('copilot.extensionDisableTargetUnavailable', "After disabling '{0}', the canvas extension change couldn't be confirmed because the selected chat stopped or was replaced. '{0}' is disabled in settings.", extension.name));
			}
			if (error instanceof CopilotExtensionStartFailedError) {
				throw new Error(localize('copilot.extensionEnableStartFailed', "Canvas extension '{0}' was enabled in settings, but failed to start in this chat.", extension.name));
			}
			throw new Error(enabled
				? localize('copilot.extensionEnableReconcileFailed', "Canvas extension '{0}' was enabled in settings, but couldn't be started in this chat. {1}", extension.name, getErrorMessage(error))
				: localize('copilot.extensionDisableReconcileFailed', "Canvas extension '{0}' was disabled in settings, but couldn't be stopped in this chat. {1}", extension.name, getErrorMessage(error)));
		}
	}

	private _isExtensionEnablementCurrent(session: CopilotAgentSession): boolean {
		return !session.canvasRuntimeEnabled || (this._appliedExtensionRevisions.get(session) ?? 0) >= this._extensionPreferenceRevision;
	}

	private _extensionReconciliationFailure(session: CopilotAgentSession): string | undefined {
		const failure = this._extensionReconciliationFailures.get(session);
		return failure?.revision === this._extensionPreferenceRevision ? failure.message : undefined;
	}

	private _extensionCatchUpPendingError(session: CopilotAgentSession): CopilotExtensionReconcilePendingError | undefined {
		return !this._isExtensionEnablementCurrent(session) && (session.hasActiveTurn || session.hasActiveSubagents)
			? new CopilotExtensionReconcilePendingError()
			: undefined;
	}

	private _isAttachedExtensionSession(session: CopilotAgentSession): boolean {
		return this._activeClients.get(session.ownerSessionUri)?.hasContributors(session.chatChannelUri.toString()) === true
			&& ![...this._provisionalSessions.values()].some(provisional => provisional.earlyLaunch?.launch.session === session);
	}

	private _scheduleExtensionCatchUp(session: CopilotAgentSession, retryFailure = false): void {
		const canReconcile = () => !this._isShuttingDown && !session.isDisposed
			&& this._findSessionBySdkId(session.sessionId) === session && this._isAttachedExtensionSession(session)
			&& !session.hasActiveTurn && !session.hasActiveSubagents && !this._isExtensionEnablementCurrent(session)
			&& (retryFailure || !this._extensionReconciliationFailure(session));
		if (!canReconcile() || this._queuedExtensionCatchUps.has(session)) {
			return;
		}
		this._queuedExtensionCatchUps.add(session);
		void this._queueChat(session.sessionId, session.sessionId, 'catchUpExtensions', async () => {
			// Clear before awaiting so a newer change can queue one successor.
			this._queuedExtensionCatchUps.delete(session);
			if (canReconcile()) {
				if (retryFailure) {
					this._extensionReconciliationFailures.delete(session);
				}
				await this._catchUpExtensions(session);
			}
		}).catch(error => {
			this._logService.warn(`[Copilot:${session.sessionId}] Failed to reconcile canvas extension enablement`, error);
			if (!session.isDisposed && this._findSessionBySdkId(session.sessionId) === session) {
				session.publishCanvases();
			}
		});
	}

	private async _catchUpExtensions(session: CopilotAgentSession, atTurnBoundary = false): Promise<void> {
		const isCurrentSession = () => !session.isDisposed
			&& (this._findSessionBySdkId(session.sessionId) === session || this._sessionsPendingRegistration.has(session));
		while (!this._isExtensionEnablementCurrent(session)) {
			if (!isCurrentSession()) {
				throw new CopilotExtensionReconcileTargetUnavailableError();
			}
			const failure = atTurnBoundary ? undefined : this._extensionReconciliationFailure(session);
			if (failure) {
				throw new Error(failure);
			}
			const pending = atTurnBoundary ? undefined : this._extensionCatchUpPendingError(session);
			if (pending) {
				throw pending;
			}
			const revision = this._extensionPreferenceRevision;
			try {
				await this._reconcileExtensions(session);
			} catch (error) {
				if (revision === this._extensionPreferenceRevision || !isCurrentSession()) {
					const failure = !atTurnBoundary && this._extensionReconciliationFailure(session);
					throw failure ? new Error(failure) : error;
				}
				this._logService.warn(`[Copilot:${session.sessionId}] Superseded canvas extension reconciliation failed`, error);
			}
			if (!isCurrentSession()) {
				throw new CopilotExtensionReconcileTargetUnavailableError();
			}
		}
	}

	private async _catchUpExtensionsForTurn(context: IResolvedCopilotChatContext, entry: CopilotAgentSession, workingDirectories: readonly URI[] | undefined, options: ICopilotSessionRefreshOptions): Promise<CopilotAgentSession> {
		try {
			await this._catchUpExtensions(entry, true);
			return entry;
		} catch (error) {
			if (error instanceof CopilotExtensionReconcilePendingError || error instanceof CopilotExtensionReconcileTargetUnavailableError || isCancellationError(error)) {
				throw error;
			}
			if (entry.isDisposed || this._findSessionBySdkId(entry.sessionId) !== entry) {
				throw new CopilotExtensionReconcileTargetUnavailableError();
			}
			if (entry.hasActiveTurn || entry.hasActiveSubagents) {
				throw new Error(localize('copilot.extensionReconcileActiveWorkFailed', "Couldn't apply canvas extension changes while this chat is still working. Wait for its current work to finish or disable the failing extension, then try again. {0}", getErrorMessage(error)));
			}
			this._logService.warn(`[Copilot:${entry.sessionId}] Relaunching session after canvas extension reconciliation failed`, error);
			const replacement = await this._refreshSessionConfiguration(context, entry, workingDirectories, { ...options, extensionEnablementResync: true });
			await this._catchUpExtensions(replacement, true);
			return replacement;
		}
	}

	/** Catches a runtime up right before a turn uses it, including a change saved while the caller resumed. */
	private async _catchUpExtensionsUntilCurrent(entry: CopilotAgentSession, token: CancellationToken): Promise<void> {
		do {
			await this._catchUpExtensions(entry, true);
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
		} while (!this._isExtensionEnablementCurrent(entry));
	}

	private async _reconcileExtensions(session: CopilotAgentSession): Promise<void> {
		const revision = this._extensionPreferenceRevision;
		try {
			await session.reconcileExtensions();
		} catch (error) {
			const code = extensionReconciliationCode(error);
			if (!isCancellationError(error) && code !== 'extension_reconciliation_superseded' && code !== 'extension_reconciliation_not_ready'
				&& revision === this._extensionPreferenceRevision && (this._appliedExtensionRevisions.get(session) ?? 0) < revision && !session.isDisposed
				&& (this._findSessionBySdkId(session.sessionId) === session || this._sessionsPendingRegistration.has(session))) {
				this._extensionReconciliationFailures.set(session, {
					revision,
					message: localize('copilot.extensionReconcileFailed', "Canvas extension changes couldn't be fully applied. Disable the failing extension or send a message when this chat is idle to restart it. {0}", getErrorMessage(error)),
				});
			}
			throw error;
		}
		const registered = this._findSessionBySdkId(session.sessionId) === session;
		if (session.isDisposed || !registered && !this._sessionsPendingRegistration.has(session)) {
			throw new CopilotExtensionReconcileTargetUnavailableError();
		}
		this._appliedExtensionRevisions.set(session, Math.max(this._appliedExtensionRevisions.get(session) ?? 0, revision));
		if ((this._extensionReconciliationFailures.get(session)?.revision ?? 0) <= revision) {
			this._extensionReconciliationFailures.delete(session);
		}
		if (registered && this._isExtensionEnablementCurrent(session)) {
			session.publishCanvases();
		}
	}

	private async _reconcileExtensionEnablement(session: CopilotAgentSession, extensionId: string, enabled: boolean): Promise<void> {
		await this._reconcileExtensions(session);
		// The runtime reports an extension that fails to start as failed without failing the reconcile.
		if (enabled && (await session.listExtensions()).some(extension => extension.id === extensionId && extension.status === 'failed')) {
			throw new CopilotExtensionStartFailedError();
		}
	}

	async listSessionCanvases(session: URI, chat: URI, operationContext: AgentChatOperationContext): Promise<AgentCanvasDefinitionSnapshot> {
		const context = this._resolveSessionCanvasChatContext(session, chat, operationContext, 'listSessionCanvases');
		if (this._provisionalSessions.get(context.provisionalKey)?.chat.toString() === context.chatKey) {
			return this._listDraftCanvases(chat, resolveAgentChatContext(operationContext, context.resource));
		}
		// The chat is not running, so keep its previous inventory instead of starting the runtime just to populate the canvas menu.
		// Released continuity must wait for the returning client's current customizations before providers are resumed.
		if (!context.target && (context.credentials || this._releasedCanvasContinuity(context))) {
			return undefined;
		}
		return this._withSessionCanvasChat(session, chat, operationContext, 'listSessionCanvases', async liveSession => {
			const revision = this._extensionPreferenceRevision;
			const canvases = await liveSession.listCanvases();
			return revision === this._extensionPreferenceRevision && this._findChatByUri(chat) === liveSession && !liveSession.isDisposed ? canvases : undefined;
		});
	}

	watchChatCanvases(chat: URI, host: IAgentChatCanvasWatchHost): IDisposable {
		this._canvasWatches.set(chat, host);
		this._refreshCanvasWatch(chat);
		return toDisposable(() => {
			if (this._canvasWatches.get(chat) === host) {
				this._canvasWatches.delete(chat);
			}
		});
	}

	clearCanvasContinuity(session: URI, chat?: URI): void {
		const chats = new ResourceSet();
		if (chat) {
			chats.add(chat);
		} else {
			for (const [chatKey, owner] of this._chatOwners) {
				if (isEqual(owner.get(), session)) {
					chats.add(URI.parse(chatKey));
				}
			}
			for (const continuity of this._releasedCanvasContinuities.values()) {
				if (isEqual(continuity.ownerSession, session)) {
					chats.add(continuity.chat);
				}
			}
			for (const continuity of this._claimedReleasedCanvasContinuities.values()) {
				if (isEqual(continuity.ownerSession, session)) {
					chats.add(continuity.chat);
				}
			}
		}
		for (const target of chats) {
			this._invalidateCanvasContinuity(target);
		}
	}

	async openSessionCanvas(session: URI, request: IAgentCanvasOpenRequest, chat: URI, operationContext: AgentChatOperationContext, answer?: AgentCanvasOpenAnswer): Promise<AgentCanvasOpenResult> {
		// Consent goes straight to the live runtime: the chat queue can hold an operation that waits for the extension load it gates.
		// A draft has no such operation, and must start before it asks, so that the user's answer reaches an initialized chat.
		const context = this._resolveSessionCanvasChatContext(session, chat, operationContext, answer ? undefined : 'openSessionCanvas');
		const draft = this._provisionalSessions.get(context.provisionalKey)?.chat.toString() === context.chatKey;
		const live = !draft && context.target && isEqual(context.target.ownerSessionUri, session) ? context.target : undefined;
		if (answer?.kind === 'consent') {
			// Only the runtime that asked can take the answer; resuming a runtime for it would start an open of its own.
			if (!live) {
				throw createCanvasConsentExpiredError();
			}
			return live.openCanvas(request, answer);
		}
		if (!answer && live?.hasPendingExtensionConsent(request.extensionId)) {
			return live.openCanvas(request);
		}
		if (answer?.kind === 'retry') {
			const retried = await this._retryExtensionConsent(session, request, chat, operationContext);
			return this._withSessionCanvasChat(session, chat, operationContext, 'openSessionCanvas', async (replacement): Promise<AgentCanvasOpenResult> => {
				const result = await replacement.openCanvas(request);
				// A runtime that keeps a decline across a resume turns the extension away without asking, so only a new session asks again.
				if (retried && result.kind === 'failed' && result.failure === 'startFailed' && !replacement.hasRequestedExtensionConsent(retried)) {
					this._logService.info(`[Copilot:${session.toString()}] The runtime kept the declined extension consent across the retry: extension=${request.extensionId}`);
					return { kind: 'consentDenied', consent: retried, retryable: false, keptForSession: true };
				}
				return result;
			});
		}
		return this._withSessionCanvasChat(session, chat, operationContext, 'openSessionCanvas', liveSession => liveSession.openCanvas(request));
	}

	/**
	 * Replaces the chat's runtime when it declined the canvas's extension, which latches the extension as failed
	 * and keeps the user's Not Now for the rest of that runtime, so that opening the canvas again asks the user again.
	 * Returns the declined consent request when it replaced the runtime.
	 */
	private async _retryExtensionConsent(session: URI, request: IAgentCanvasOpenRequest, chat: URI, operationContext: AgentChatOperationContext): Promise<IAgentExtensionConsentRequest | undefined> {
		const context = this._resolveSessionCanvasChatContext(session, chat, operationContext);
		const busy = () => new Error(localize('copilot.extensionConsentRetryBusy', "Try again after the chat finishes its current work."));
		return this._queueChat(context.lifetimeId, context.sequencerKey, 'retryExtensionConsent', async () => {
			const current = this._resolveSessionCanvasChatContext(session, chat, operationContext);
			const entry = current.target;
			if (!entry || !isEqual(entry.ownerSessionUri, session) || !entry.hasRetryableExtensionConsentDenial(request.extensionId)) {
				return undefined;
			}
			// Replacing the runtime would also stop background subagents that outlive the response.
			if (entry.hasActiveTurn || entry.hasActiveSubagents) {
				throw busy();
			}
			const declined = request.extensionId ? entry.getRetryableExtensionConsentDenial(request.extensionId) : undefined;
			entry.requestExtensionConsentRetry();
			try {
				await this._refreshSessionConfiguration(current, entry, undefined, { operation: 'openCanvas', allowRestart: 'whenIdle' });
			} catch (error) {
				if (error instanceof CopilotSessionConfigurationBusyError) {
					throw busy();
				}
				throw error;
			}
			return declined;
		});
	}

	async closeSessionCanvas(session: URI, request: IAgentCanvasCloseRequest, chat: URI, operationContext: AgentChatOperationContext): Promise<void> {
		let context = this._resolveSessionCanvasChatContext(session, chat, operationContext, 'closeSessionCanvas');
		const continuity = this._releasedCanvasContinuity(context) ?? this._claimedReleasedCanvasContinuity(context);
		if (continuity) {
			this._closeReleasedCanvas(continuity, request.resource);
		}
		// The chat's runtime is being replaced, so the replacement that adopts the parked handoff must close it.
		const handoff = this._canvasHandoffs.get(chat);
		if (handoff && this._recordPendingCanvasClose(handoff, request.resource)) {
			this._publishCanvasHandoffMembership(chat, handoff, this._canvasWatches.get(chat)?.published());
		}
		let liveSession = context.target;
		if (liveSession && isEqual(liveSession.ownerSessionUri, session)) {
			await liveSession.closeCanvas(request);
			return;
		}
		const restoration = this._canvasRestores.get(chat);
		if (!restoration) {
			return;
		}
		await restoration;
		context = this._resolveSessionCanvasChatContext(session, chat, operationContext, 'closeSessionCanvas');
		liveSession = context.target;
		if (liveSession && isEqual(liveSession.ownerSessionUri, session)) {
			await liveSession.closeCanvas(request);
		}
	}

	private async _withSessionCanvasChat<T>(session: URI, chat: URI, operationContext: AgentChatOperationContext, operation: CopilotCanvasChatOperation, task: (liveSession: CopilotAgentSession) => Promise<T>): Promise<T> {
		const context = this._resolveSessionCanvasChatContext(session, chat, operationContext, operation);
		// A draft's operation claims or replaces its pre-warmed runtime, so only the runtime it ends up with can stop it.
		const target = this._provisionalSessions.get(context.provisionalKey)?.chat.toString() === context.chatKey ? undefined : context.target;
		// Opening a canvas relaunches a runtime whose canvas enablement is stale, which replaces its failure too.
		if (target && !target.hasReleasedCanvasProjection && !(operation === 'openSessionCanvas' && this._requiresCanvasRuntimeRefresh(target))) {
			const failure = this._extensionReconciliationFailure(target);
			if (failure) {
				throw new Error(failure);
			}
			const pending = this._extensionCatchUpPendingError(target);
			if (pending) {
				throw pending;
			}
		}
		let liveSession: CopilotAgentSession;
		do {
			liveSession = await this._queueChat(context.lifetimeId, context.sequencerKey, operation, async () => {
				const current = this._resolveSessionCanvasChatContext(session, chat, operationContext, operation);
				const draft = this._provisionalSessions.get(current.provisionalKey)?.chat.toString() === current.chatKey;
				if (draft) {
					// A workspace-less draft starts as its first send would. Its pre-warmed runtime is live but not claimed yet.
					await this._activeClients.get(current.ownerSession)?.pluginController.retryFailedClientSyncIfNeeded(CancellationToken.None);
				}
				let liveSession = (draft ? undefined : current.target) ?? await this._ensureResolvedChatSession(current);
				if (!liveSession || !isEqual(liveSession.ownerSessionUri, session)) {
					throw new ProtocolError(AHP_SESSION_NOT_FOUND, `Canvas operation requires a resumable Copilot chat: ${chat.toString()}`);
				}
				// Opening a canvas relaunches an idle runtime that does not run canvases yet. A busy one, including one whose
				// background subagents outlive its turn and would stop with it, reports canvases disabled until its next turn.
				if (operation === 'openSessionCanvas' && this._requiresCanvasRuntimeRefresh(liveSession) && !liveSession.hasActiveSubagents) {
					try {
						liveSession = await this._refreshSessionConfiguration(current, liveSession, undefined, { operation: 'openCanvas', allowRestart: 'whenIdle' });
					} catch (error) {
						if (!(error instanceof CopilotSessionConfigurationBusyError)) {
							throw error;
						}
					}
				}
				liveSession.assertCanvasRuntimeAvailable();
				await this._catchUpExtensions(liveSession);
				return liveSession;
			});
		} while (!this._isExtensionEnablementCurrent(liveSession));
		if (this._findChatByUri(chat) !== liveSession || !isEqual(liveSession.ownerSessionUri, session) || liveSession.isDisposed) {
			throw new CopilotExtensionReconcileTargetUnavailableError();
		}
		return task(liveSession);
	}

	/**
	 * Lists the canvases a workspace-less draft can open, so a session can start with one of them. The draft's runtime
	 * is launched early, as a pre-warmed chat's is, so nothing is persisted or listed unless a canvas is then opened in it,
	 * which claims that runtime.
	 */
	private async _listDraftCanvases(chat: URI, context: IAgentChatContext): Promise<AgentCanvasDefinitionSnapshot> {
		const target = await this._warmChat(chat, context) ? this._resolveChatContext(chat, context).target : undefined;
		if (!target) {
			throw new Error(localize('copilot.draftCanvasesUnavailable', "The canvases could not be listed because the chat did not start."));
		}
		// Background reconciliation skips a pre-warmed runtime, so it lists only while it matches the saved preferences.
		const revision = this._extensionPreferenceRevision;
		if (!this._isExtensionEnablementCurrent(target)) {
			return undefined;
		}
		const canvases = await target.listSettledCanvases(COPILOT_DRAFT_CANVASES_SETTLE_TIMEOUT_MS);
		return revision === this._extensionPreferenceRevision ? canvases : undefined;
	}

	/** Whether a live session runs canvases differently from a session launched with the current configuration. */
	private _requiresCanvasRuntimeRefresh(entry: CopilotAgentSession): boolean {
		return entry.canvasRuntimeEnabled !== isCopilotCanvasRuntimeEnabled(this._configurationService, entry.isEphemeral);
	}

	/**
	 * A workspace-less draft chat can list its canvases and open one, which starts it, so a canvas can be its first
	 * content. Such a chat stays a draft until its first send, also after a restart, so restoring the canvases it had
	 * open starts it as well, and closing one only forgets it. Any other operation, or a draft with a workspace, whose
	 * first send creates its worktree, requires a chat that has already started.
	 */
	private _resolveSessionCanvasChatContext(session: URI, chat: URI, operationContext: AgentChatOperationContext, operation?: CopilotCanvasChatOperation): IResolvedCopilotChatContext {
		const context = this._resolveChatContext(chat, operationContext);
		const recordedScope = this._chatOwners.get(context.chatKey)?.get();
		if (!isEqual(context.ownerSession, session) || !recordedScope || !isEqual(recordedScope, session)) {
			throw new Error(`Canvas operation targeted a chat outside session '${session.toString()}'.`);
		}
		const provisional = this._provisionalSessions.get(context.provisionalKey);
		if (provisional && isEqual(provisional.chat, chat) && !(operation !== undefined && provisional.workspaceless)) {
			throw new Error('Canvas operation requires an initialized Copilot chat.');
		}
		return context;
	}

	async setPluginEnabled(plugin: string, enabled: boolean | null, scope: 'global' | 'repository', session?: URI, chat?: URI): Promise<void> {
		if (scope === 'global' && enabled === null) {
			throw new Error(localize('copilot.pluginGlobalInheritanceUnsupported', "Global plugin enablement must be enabled or disabled."));
		}
		if (scope === 'repository' && !this._findPluginOperationSession(session, chat)) {
			throw new Error(localize('copilot.pluginEnablementChatRequired', "Repository plugin enablement requires an active chat in the target session."));
		}
		await this._retryAfterClosedConnection('setPluginEnabled', async client => {
			const installed = (await client.rpc.plugins.list()).plugins.find(candidate =>
				candidate.directSourceId === plugin || (candidate.marketplace && `${candidate.name}@${candidate.marketplace}` === plugin));
			if (!installed) {
				throw new Error(localize('copilot.pluginEnablementNotInstalled', "Plugin '{0}' is not installed.", plugin));
			}
			if (installed.managedDesiredEnabled !== undefined) {
				throw new Error(localize('copilot.pluginEnablementManaged', "Plugin '{0}' is managed by your organization.", installed.name));
			}
			if (scope === 'repository') {
				const workingDirectory = this._findPluginOperationSession(session, chat)?.workingDirectory;
				if (!workingDirectory || workingDirectory.scheme !== Schemas.file) {
					throw new Error(localize('copilot.pluginEnablementLocalRepositoryRequired', "Repository plugin enablement requires a filesystem working directory."));
				}
				if (!installed.marketplace) {
					throw new Error(localize('copilot.pluginEnablementMarketplaceRequired', "Repository enablement is not available for directly installed plugins."));
				}
				const repository = await this._gitService.getRepositoryRoot(workingDirectory, { refreshIfNone: true });
				if (!repository) {
					throw new Error(localize('copilot.pluginEnablementRepositoryRequired', "The working directory is not in a Git repository."));
				}
				await setCopilotRepositoryPluginEnabled(this._fileService, workingDirectory, `${installed.name}@${installed.marketplace}`, enabled);
				return;
			}
			if (enabled) {
				await this._pluginMutations.run(`enable ${plugin}`, () => client.rpc.plugins.enable({ names: [plugin] }));
			} else {
				await this._pluginMutations.run(`disable ${plugin}`, () => client.rpc.plugins.disable({ names: [plugin] }));
			}
			const updated = (await client.rpc.plugins.list()).plugins.find(candidate =>
				candidate.directSourceId === plugin || (candidate.marketplace && `${candidate.name}@${candidate.marketplace}` === plugin));
			if (updated?.enabled !== enabled) {
				throw new Error(localize('copilot.pluginEnablementNotApplied', "The runtime did not change enablement for plugin '{0}'.", plugin));
			}
		});
		await this._reloadPluginSessions('enablement');
		await this._refreshDiscoveredCustomizations(false);
		if (scope === 'repository') {
			const installation = (await this.listPluginInstallations(session, chat)).find(candidate =>
				candidate.marketplace && `${candidate.name}@${candidate.marketplace}` === plugin);
			if (!installation || installation.effectiveEnabled === undefined || installation.repositoryEnabled !== enabled
				|| installation.effectiveEnabled !== (enabled ?? installation.enabled)) {
				throw new Error(localize('copilot.pluginRepositoryEnablementNotApplied', "The repository setting for plugin '{0}' was saved, but the runtime did not apply it to this chat.", plugin));
			}
		}
	}

	async installPlugin(request: IAgentPluginInstallRequest, session?: URI, chat?: URI): Promise<void> {
		const liveSession = this._findPluginOperationSession(session, chat);
		if (liveSession) {
			await liveSession.installPlugin(request.source);
		} else {
			await this._retryAfterClosedConnection('installPlugin', client => this._pluginMutations.run('install plugin', () => client.rpc.plugins.install({ source: request.source })));
		}
		await this._refreshDiscoveredCustomizations();
	}

	async retryManagedPlugins(session: URI, chat?: URI): Promise<readonly IAgentManagedPluginRetryEntry[]> {
		// Managed plugins are prepared per SDK session, so there is no client-level fallback.
		const liveSession = this._findPluginOperationSession(session, chat);
		if (!liveSession) {
			this._logService.warn(`[Copilot] Cannot retry managed plugins without a live chat: session=${session.toString()} chat=${chat?.toString() ?? '(default)'}`);
			throw new Error(localize('copilot.retryManagedPlugins.chatNotActive', "This chat is not active. Send a message in it, then try again."));
		}
		return liveSession.retryManagedPlugins();
	}

	async listPluginMarketplaces(session?: URI, chat?: URI): Promise<readonly IAgentPluginMarketplace[]> {
		const liveSession = this._findPluginOperationSession(session, chat);
		const marketplaces = liveSession
			? await liveSession.listPluginMarketplaces()
			: (await this._retryAfterClosedConnection('listPluginMarketplaces', client => client.rpc.plugins.marketplaces.list())).marketplaces;
		const sessionless = !session && !chat;
		const userSettings = sessionless
			? await this._retryAfterClosedConnection('listPluginMarketplaces', client => client.rpc.user.settings.get())
			: await this._retryAfterClosedConnection('listPluginMarketplaces', client => client.rpc.user.settings.get()).catch(error => {
				// Only the auto-update preference depends on user settings here, so the inventory stays usable without it.
				this._logService.warn('[Copilot] Could not read user settings for plugin marketplace auto-update', error);
				return undefined;
			});
		const userMarketplaces = userSettings ? getUserMarketplaceEntries(userSettings.settings) : undefined;
		const managedPolicy = await this._resolveManagedSettings('plugin marketplace inventory');
		const managedSettings = managedPolicy?.settings;
		const managedSources = liveSession ? undefined : getManagedMarketplaceSources(managedSettings);
		// Like the auto-update pass, treat unresolved or fail-closed policy as turning auto-update off.
		const autoUpdateOffByPolicy = !managedPolicy || managedPolicy.failClosed || isPluginAutoUpdateOffByPolicy(managedSettings);
		const autoUpdating = autoUpdateOffByPolicy || process.env['COPILOT_AUTO_UPDATE'] === 'false' ? new Set<string>() : getAutoUpdatingMarketplaces(marketplaces, userSettings?.settings, managedSettings);
		return marketplaces.map(marketplace => {
			// Built-in marketplaces win same-name collisions with managed extraKnownMarketplaces.
			const policyManaged = marketplace.managed !== true && !marketplace.isDefault && managedSources?.has(marketplace.name) === true;
			const managed = marketplace.managed === true || policyManaged;
			const userEntry = !managed && !marketplace.isDefault && marketplace.team !== true ? userMarketplaces?.[marketplace.name] : undefined;
			const getAutoUpdate = (): Pick<IAgentPluginMarketplace, 'autoUpdate' | 'autoUpdateManaged'> => {
				// Team marketplaces are updated by their owner.
				if (marketplace.team === true || !userSettings) {
					return {};
				}
				// Report the effective value, so plugins that don't auto-update, such as when the user turns it off globally, stay manually updatable.
				const autoUpdate = autoUpdating.has(marketplace.name);
				// The admin decides for managed marketplaces, and for every marketplace when policy turns auto-update off.
				if ((managed && managedSettings !== undefined) || (autoUpdateOffByPolicy && (marketplace.isDefault || isJsonObject(userEntry)))) {
					return { autoUpdate, autoUpdateManaged: true };
				}
				return marketplace.isDefault || isJsonObject(userEntry) ? { autoUpdate } : {};
			};
			return {
				name: marketplace.name,
				source: policyManaged
					? managedSources?.get(marketplace.name) ?? marketplace.source
					: sessionless && userSettings && !managed && !marketplace.isDefault && !marketplace.team
						? getUserMarketplaceSource(userSettings.settings, marketplace.name) ?? marketplace.source
						: marketplace.source,
				isDefault: marketplace.isDefault === true,
				managed,
				available: marketplace.available !== false,
				...(marketplace.team === true ? { team: true } : {}),
				...getAutoUpdate(),
			};
		});
	}

	private _invalidateManagedSettings(): void {
		this._managedSettingsGeneration++;
		this._managedSettingsResolver.invalidate();
	}

	/** Re-resolves harness policy for advertising while the client is in use; creation still waits for its own result. */
	private _refreshHarnessPolicy(): void {
		if (!this._isShuttingDown) {
			this._managedSettingsService.resolve().catch(() => { /* Keep the last known policy; creation retries. */ });
		}
	}

	private async _resolveHarnessPolicy(): Promise<{ deniedHarnesses: ReadonlySet<AgentProvider>; isCurrent: () => boolean }> {
		if (this._isShuttingDown) {
			throw new CancellationError();
		}
		this._harnessPolicyRequested = true;
		// Query the runtime for every request so policy that tightens without a credential change still applies; the resolver
		// shares in-flight queries. Client startup itself invalidates policy, so capture the generation once the client is ready.
		const client = await this._ensureClient();
		const generation = this._managedSettingsGeneration;
		const deniedHarnesses = await this._queryHarnessDenials(client);
		return { deniedHarnesses, isCurrent: () => generation === this._managedSettingsGeneration };
	}

	private async _queryHarnessDenials(client: CopilotClient): Promise<ReadonlySet<AgentProvider>> {
		const { resolved, layers } = await this._managedSettingsResolver.resolve(client.rpc.managedSettings, this._githubCredentials.token);
		const raw = resolved.settings ?? {};
		if (resolved.failClosed || typeof raw !== 'object' || Array.isArray(raw)) {
			throw new Error('Unable to determine harness policy from managed settings');
		}
		const settings = normalizeManagedSettings(raw);
		const active = isManagedGovernanceActiveInLayers(layers);
		return new Set([CLAUDE_AGENT_PROVIDER_ID, CODEX_AGENT_PROVIDER_ID].filter(harness => isThirdPartyHarnessDeniedByManagedSettings(harness, settings, active)));
	}

	/**
	 * Resolves the account and device managed settings. The runtime applies them per SDK session, so sessionless
	 * inventories and host-wide plugin maintenance read them here. Returns undefined when they can't be resolved.
	 */
	private async _resolveManagedSettings(purpose: string): Promise<{ readonly settings: CopilotManagedSettingsValue; readonly failClosed: boolean } | undefined> {
		try {
			const client = await this._ensureClient();
			const { resolved } = await this._managedSettingsResolver.resolve(client.rpc.managedSettings, this._githubCredentials.token);
			return { settings: resolved.settings, failClosed: resolved.failClosed };
		} catch (error) {
			this._logService.warn(`[Copilot] Could not resolve managed settings for the ${purpose}`, error);
			return undefined;
		}
	}

	async addPluginMarketplace(session: URI | undefined, source: string, chat?: URI): Promise<IAgentPluginMarketplace> {
		const liveSession = this._findPluginOperationSession(session, chat);
		const result = liveSession
			? await liveSession.addPluginMarketplace(source)
			: await this._retryAfterClosedConnection('addPluginMarketplace', client => this._pluginMutations.run('add marketplace', () => client.rpc.plugins.marketplaces.add({ source })));
		const marketplaces = await this.listPluginMarketplaces(session, chat);
		const marketplace = marketplaces.find(marketplace => marketplace.name === result.name);
		if (!marketplace) {
			throw new Error(`Added plugin marketplace '${result.name}' was not present in the refreshed marketplace inventory.`);
		}
		return marketplace;
	}

	async browsePluginMarketplace(session: URI | undefined, name: string, chat?: URI): Promise<readonly IAgentPluginMarketplaceItem[]> {
		const liveSession = this._findPluginOperationSession(session, chat);
		const plugins = liveSession
			? await liveSession.browsePluginMarketplace(name)
			: (await this._retryAfterClosedConnection('browsePluginMarketplace', client => client.rpc.plugins.marketplaces.browse({ name }))).plugins;
		return plugins.map(plugin => ({
			name: plugin.name,
			description: plugin.description,
			...(plugin.managedDesiredEnabled !== undefined ? { managedDesiredEnabled: plugin.managedDesiredEnabled } : {}),
			...(plugin.assignment ? { assignment: { state: plugin.assignment.state, ...(plugin.assignment.reason ? { reason: plugin.assignment.reason } : {}) } } : {}),
		}));
	}

	async removePluginMarketplace(session: URI, name: string, force?: boolean, chat?: URI): Promise<IAgentPluginMarketplaceRemoveResult> {
		const liveSession = this._findPluginOperationSession(session, chat);
		const result = liveSession
			? await liveSession.removePluginMarketplace(name, force)
			: await this._retryAfterClosedConnection('removePluginMarketplace', client => this._pluginMutations.run(`remove marketplace ${name}`, () => client.rpc.plugins.marketplaces.remove({ name, force })));
		if (result.removed) {
			await this._refreshDiscoveredCustomizations();
		}
		return {
			removed: result.removed,
			dependentPlugins: result.dependentPlugins,
		};
	}

	async refreshPluginMarketplaces(session: URI, name?: string, chat?: URI): Promise<readonly IAgentPluginMarketplaceRefreshResult[]> {
		const liveSession = this._findPluginOperationSession(session, chat);
		const results = liveSession
			? await liveSession.refreshPluginMarketplaces(name)
			: (await this._retryAfterClosedConnection('refreshPluginMarketplaces', client => this._pluginMutations.run(`refresh marketplace ${name ?? '(all)'}`, () => client.rpc.plugins.marketplaces.refresh(name ? { name } : {})))).results;
		return results.map(entry => ({
			name: entry.name,
			success: entry.success,
			error: entry.error,
		}));
	}

	async checkPluginUpdates(session: URI, chat?: URI): Promise<readonly IAgentPluginUpdateCheck[]> {
		const liveSession = this._findPluginOperationSession(session, chat);
		if (!liveSession) {
			throw new Error(localize('copilot.checkPluginUpdates.noActiveChat', "Checking for plugin updates requires an active Copilot chat. Send a message in a chat, then try again."));
		}
		// The user inventory includes disabled plugins, which a chat omits, and stays current when a chat missed the post-update reload.
		const { plugins, updatable } = await this._classifyPluginUpdateOwnership(liveSession);
		const candidates = plugins.flatMap(plugin => plugin.marketplace && updatable.has(`${plugin.name}@${plugin.marketplace}`) ? [{ name: plugin.name, marketplace: plugin.marketplace, version: plugin.version }] : []);
		return Promise.all(candidates.map(async ({ name, marketplace, version }): Promise<IAgentPluginUpdateCheck> => {
			try {
				const result = await liveSession.checkPluginUpdate(name, marketplace);
				const current = version !== undefined && version === result.latestVersion;
				return {
					name,
					marketplace,
					updateAvailable: !result.error && result.updateAvailable && !current,
					installedVersion: version ?? result.installedVersion ?? undefined,
					latestVersion: result.latestVersion ?? undefined,
					...(result.error ? { error: result.error } : result.notFetched ? { error: localize('copilot.checkPluginUpdates.notFetched', "The marketplace catalog has not been fetched yet.") } : {}),
				};
			} catch (error) {
				return { name, marketplace, updateAvailable: false, installedVersion: version, error: getErrorMessage(error) };
			}
		}));
	}

	async updatePlugins(plugins?: readonly string[], session?: URI, chat?: URI): Promise<readonly IAgentPluginUpdateResult[]> {
		const sharedBulk = !plugins && !session && !chat;
		if (sharedBulk && this._pendingBulkPluginUpdate) {
			return this._pendingBulkPluginUpdate;
		}
		const promise = this._pluginUpdateSequencer.queue(() => {
			const liveSession = this._findPluginOperationSession(session, chat);
			if ((session || chat) && !liveSession) {
				throw new Error(localize('copilot.pluginUpdate.chatNotActive', "The selected Copilot chat is no longer active. Check for plugin updates again."));
			}
			return this._updatePlugins(plugins, liveSession);
		});
		if (!sharedBulk) {
			return promise;
		}
		this._pendingBulkPluginUpdate = promise;
		try {
			return await promise;
		} finally {
			this._pendingBulkPluginUpdate = undefined;
		}
	}

	/**
	 * Splits installed plugins into those this machine updates and those owned elsewhere. Enterprise-managed plugins
	 * follow their policy, and Team-provided plugins, or plugins from marketplaces the user's runtime doesn't persist,
	 * such as GitHub Team marketplaces, are updated by their owner. `plugins.updateAll` can't exclude them, so updating
	 * them here would fail or override the organization. Also returns the user-level inventory, which includes disabled plugins.
	 */
	private async _classifyPluginUpdateOwnership(session?: CopilotAgentSession) {
		const [{ plugins }, { marketplaces }, effective] = await Promise.all([
			this._retryAfterClosedConnection('listPluginInstallations', client => client.rpc.plugins.list()),
			this._retryAfterClosedConnection('listPluginMarketplaces', client => client.rpc.plugins.marketplaces.list()),
			session?.listInstalledPlugins(),
		]);
		if (session && !effective) {
			throw new Error(localize('copilot.pluginUpdate.inventoryUnavailable', "The selected Copilot chat's plugin inventory is unavailable. Send a message in it, then try again."));
		}
		const localMarketplaces = new Set(marketplaces.filter(marketplace => marketplace.team !== true).map(marketplace => marketplace.name));
		const updatable = new Set<string>();
		const organizationOwned = new Set<string>();
		for (const plugin of plugins) {
			if (plugin.installed === false || plugin.source === 'builtin') {
				continue;
			}
			const spec = plugin.marketplace ? `${plugin.name}@${plugin.marketplace}` : plugin.name;
			const effectivePlugin = effective?.find(candidate => candidate.name === plugin.name && candidate.marketplace === plugin.marketplace);
			// Like listPluginInstallations, the session's Team assignment is authoritative.
			const reason = plugin.managed === true || effectivePlugin?.managed === true ? 'managed by your organization'
				: (effectivePlugin?.team ?? plugin.team) === true ? 'provided by your team'
					: plugin.marketplace && !localMarketplaces.has(plugin.marketplace) ? `marketplace '${plugin.marketplace}' is not registered locally`
						: undefined;
			if (reason) {
				this._logService.debug(`[CopilotPlugins] Excluding '${spec}' from local updates: ${reason}`);
				organizationOwned.add(spec);
				continue;
			}
			updatable.add(spec);
		}
		return { plugins, updatable, organizationOwned };
	}

	private async _updatePlugins(plugins: readonly string[] | undefined, session?: CopilotAgentSession, automatic = false): Promise<readonly IAgentPluginUpdateResult[]> {
		const results: IAgentPluginUpdateResult[] = [];
		const { updatable, organizationOwned } = await this._classifyPluginUpdateOwnership(session);
		for (const spec of plugins ?? updatable) {
			const separator = spec.lastIndexOf('@');
			const name = separator > 0 ? spec.slice(0, separator) : spec;
			const marketplace = separator > 0 ? spec.slice(separator + 1) : '';
			if (organizationOwned.has(spec)) {
				results.push({ name, marketplace, success: false, error: localize('copilot.pluginUpdate.organizationOwned', "Plugin '{0}' is updated by your organization, not on this machine.", name) });
				continue;
			}
			if (!updatable.has(spec)) {
				results.push({ name, marketplace, success: false, error: localize('copilot.pluginUpdate.notInstalledLocally', "Plugin '{0}' is not an updatable local installation.", spec) });
				continue;
			}
			try {
				const result = await this._retryAfterClosedConnection('updatePlugins', client => this._pluginMutations.run(`update ${spec}`, async () => {
					if (automatic && (this._isShuttingDown || !session || !(await this._getAutoUpdatingMarketplaces(session)).has(marketplace))) {
						return undefined;
					}
					return client.rpc.plugins.update({ name: spec });
				}));
				if (!result) {
					continue;
				}
				results.push({ name, marketplace, success: true, previousVersion: result.previousVersion, newVersion: result.newVersion, changed: result.changed, warnings: result.warnings });
			} catch (error) {
				results.push({ name, marketplace, success: false, error: getErrorMessage(error) });
			}
		}
		if (results.some(result => result.success)) {
			await this._reloadPluginSessions('update');
			await this._refreshDiscoveredCustomizations();
		}
		return results;
	}

	private async _reloadPluginSessions(reason: 'update' | 'uninstall' | 'enablement', sessions: readonly CopilotAgentSession[] = this._allLiveSessions()): Promise<void> {
		const errors: Error[] = [];
		for (const session of sessions) {
			try {
				await this._queueChat(session.sessionId, session.sessionId, 'reloadPlugins', () => session.reloadPlugins(reason));
			} catch (error) {
				errors.push(error instanceof Error ? error : new Error(getErrorMessage(error)));
			}
		}
		if (errors.length) {
			throw new AggregateError(errors, localize('copilot.pluginReloadFailed', "Could not reload plugins in all active chats: {0}", errors.map(getErrorMessage).join('; ')));
		}
	}

	async setPluginMarketplaceAutoUpdate(name: string, enabled: boolean): Promise<void> {
		const managedPolicy = await this._resolveManagedSettings('marketplace auto-update preference');
		if (!managedPolicy) {
			throw new Error(localize('copilot.marketplaceAutoUpdate.policyUnresolved', "Could not determine whether your admin manages auto-update. Try again later."));
		}
		if (managedPolicy.failClosed || isPluginAutoUpdateOffByPolicy(managedPolicy.settings) || getManagedMarketplaceEntries(managedPolicy.settings)?.[name] !== undefined) {
			throw new Error(localize('copilot.marketplaceAutoUpdate.managed', "Auto-update for this marketplace is managed by your admin."));
		}
		// Queued with the other plugin mutations so concurrent toggles don't overwrite each other's settings snapshot.
		await this._retryAfterClosedConnection('setPluginMarketplaceAutoUpdate', client => this._pluginMutations.queue(`set auto-update for marketplace ${name}`, async () => {
			const { settings } = await client.rpc.user.settings.get();
			const marketplaces = getUserMarketplaceEntries(settings);
			const entry = marketplaces?.[name];
			if (!marketplaces || !isJsonObject(entry)) {
				throw new Error(localize('copilot.marketplaceAutoUpdate.notUserMarketplace', "Auto-update can only be changed for marketplaces you added."));
			}
			if (enabled && settings.autoUpdate?.value === false) {
				throw new Error(localize('copilot.marketplaceAutoUpdate.globallyOff', "Auto-update is turned off in your Copilot settings."));
			}
			const { autoUpdate: _previous, ...rest } = entry;
			// The runtime replaces the whole top-level key, so write back every other marketplace unchanged.
			await client.rpc.user.settings.set({
				settings: { extraKnownMarketplaces: { ...marketplaces, [name]: enabled ? { ...rest, autoUpdate: true } : rest } },
			});
		}));
	}

	/**
	 * Applies the runtime's session-start plugin auto-update, which it runs only for Copilot CLI sessions, to a host
	 * session. Runs in the background, at most once per interval, and never fails the session.
	 */
	private _schedulePluginAutoUpdate(session: CopilotAgentSession): void {
		if (this._pluginAutoUpdate || process.env['COPILOT_AUTO_UPDATE'] === 'false'
			|| (this._lastPluginAutoUpdate !== undefined && Date.now() - this._lastPluginAutoUpdate < COPILOT_PLUGIN_AUTO_UPDATE_INTERVAL_MS)) {
			return;
		}
		this._lastPluginAutoUpdate = Date.now();
		this._pluginAutoUpdate = this._autoUpdatePlugins(session)
			.catch(error => this._logService.warn(`[Copilot:${session.sessionId}] Plugin auto-update failed`, error))
			.finally(() => { this._pluginAutoUpdate = undefined; });
	}

	private async _getAutoUpdatingMarketplaces(session: CopilotAgentSession): Promise<ReadonlySet<string>> {
		const [marketplaces, userSettings, managedPolicy] = await Promise.all([
			session.listPluginMarketplaces(),
			this._retryAfterClosedConnection('autoUpdatePlugins', client => client.rpc.user.settings.get()),
			this._resolveManagedSettings('plugin auto-update'),
		]);
		// Without determined policy, the admin may have turned auto-update off, so don't apply updates.
		if (process.env['COPILOT_AUTO_UPDATE'] === 'false' || !managedPolicy || managedPolicy.failClosed) {
			return new Set();
		}
		return getAutoUpdatingMarketplaces(marketplaces.filter(marketplace => marketplace.available !== false), userSettings.settings, managedPolicy.settings);
	}

	private async _autoUpdatePlugins(session: CopilotAgentSession): Promise<void> {
		const eligible = await this._getAutoUpdatingMarketplaces(session);
		if (!eligible.size) {
			return;
		}
		// The user inventory includes disabled plugins, which the chat omits.
		const { plugins, updatable } = await this._classifyPluginUpdateOwnership(session);
		const candidates = plugins.flatMap(plugin => plugin.marketplace && eligible.has(plugin.marketplace) && updatable.has(`${plugin.name}@${plugin.marketplace}`) ? [{ name: plugin.name, marketplace: plugin.marketplace }] : []);
		if (!candidates.length) {
			return;
		}
		const refreshed = new Set<string>();
		for (const name of new Set(candidates.map(plugin => plugin.marketplace))) {
			const result = await session.refreshPluginMarketplaces(name);
			for (const entry of result) {
				if (entry.success) {
					refreshed.add(entry.name);
				} else {
					this._logService.warn(`[Copilot:${session.sessionId}] Could not refresh plugin marketplace '${entry.name}' for auto-update: ${entry.error ?? 'unknown error'}`);
				}
			}
		}
		const specs: string[] = [];
		for (const plugin of candidates.filter(plugin => refreshed.has(plugin.marketplace))) {
			try {
				const check = await session.checkPluginUpdate(plugin.name, plugin.marketplace);
				if (!check.error && !check.notFetched && check.updateAvailable) {
					specs.push(`${plugin.name}@${plugin.marketplace}`);
				}
			} catch (error) {
				this._logService.warn(`[Copilot:${session.sessionId}] Could not check '${plugin.name}@${plugin.marketplace}' for updates: ${getErrorMessage(error)}`);
			}
		}
		if (!specs.length || this._isShuttingDown) {
			return;
		}
		for (const result of await this._pluginUpdateSequencer.queue(() => this._updatePlugins(specs, session, true))) {
			if (result.success) {
				this._logService.info(`[Copilot] Auto-updated plugin '${result.name}@${result.marketplace}' from ${result.previousVersion ?? 'unknown'} to ${result.newVersion ?? 'unknown'}`);
			} else {
				this._logService.warn(`[Copilot] Could not auto-update plugin '${result.name}@${result.marketplace}': ${result.error ?? 'unknown error'}`);
			}
		}
	}

	// SDK customization operations always bind to the hidden, credential-verified
	// policy session rather than the session's chat; see CopilotCustomizationInstallations.
	searchCustomizationMarketplace(_session: URI, request: IAgentCustomizationMarketplaceSearchRequest): Promise<IAgentCustomizationMarketplaceSearchResult> {
		return this._customizationInstallations.search(request);
	}

	listCustomizationInstallations(_session: URI): Promise<readonly IAgentCustomizationInstallation[]> {
		return this._customizationInstallations.list();
	}

	prepareCustomizationInstallation(_session: URI, request: IAgentCustomizationInstallationRequest | { readonly installationId: string }): Promise<IAgentCustomizationInstallationPreparation> {
		return this._customizationInstallations.prepare(request);
	}

	async applyCustomizationInstallation(request: IAgentCustomizationInstallationApplyRequest): Promise<IAgentCustomizationInstallationApplyResult | undefined> {
		const result = await this._pluginMutations.queue('apply customization installation', () => this._customizationInstallations.apply(request));
		await this._refreshDiscoveredCustomizations();
		return result;
	}

	private async _refreshDiscoveredCustomizations(refreshRuntimeContents = true): Promise<void> {
		if (refreshRuntimeContents) {
			this._plugins.invalidateRuntimePluginContents();
		}
		await Promise.all([...this._activeClients.values()].map(client => client.pluginController.refreshDiscovery(false)));
	}

	recoverCustomizationInstallations(_session: URI): Promise<readonly IAgentCustomizationInstallation[]> {
		return this._customizationInstallations.recover();
	}

	addMcpServerConfiguration(name: string, config: IMcpServerConfiguration): Promise<void> {
		return this._customizationInstallations.addMcpServerConfiguration(name, config);
	}

	subscribeMcpServerLogs(session: URI, serverName: string, level: OtlpLogLevelName, onRecords: (records: readonly IOtlpLogRecord[]) => void): IDisposable {
		const key = Symbol();
		const store = new DisposableStore();
		this._mcpServerLogSubscriptions.set(key, store);
		const subscription = store.add(new MutableDisposable<IDisposable>());
		const timer = store.add(new MutableDisposable<IDisposable>());
		let current: CopilotAgentSession | undefined;
		const refresh = () => {
			const controlChat = this._resolveMcpServerControlChat(session);
			const candidate = controlChat ? this._findSessionChat(session) ?? this._findChatByUri(controlChat.chat) : undefined;
			const next = candidate?.isDisposed ? undefined : candidate;
			if (next !== current) {
				current = next;
				subscription.value = next?.subscribeMcpServerLogs(serverName, level, onRecords);
			}
			timer.value = disposableTimeout(refresh, 1000);
		};
		refresh();
		return toDisposable(() => this._mcpServerLogSubscriptions.deleteAndDispose(key));
	}

	async startMcpServer(session: URI, id: string, token: CancellationToken = CancellationToken.None): Promise<void> {
		while (true) {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const controlChat = this._resolveMcpServerControlChat(session);
			if (!controlChat) {
				throw new Error('Cannot start an MCP server before the session runtime has been created. Send a message first.');
			}
			try {
				const refreshed = await raceCancellationError(this._queueChat(controlChat.sdkSessionId, controlChat.sdkSessionId, 'prepareStartMcpServer', async () => {
					if (token.isCancellationRequested) {
						throw new CancellationError();
					}
					const context = await this._resolveMcpRequestChatContext(controlChat.chat);
					if (!context) {
						throw new Error('Cannot start an MCP server because the session runtime is no longer available.');
					}
					const current = context.target ?? await this._ensureResolvedChatSession(context);
					if (!current) {
						throw new Error('Cannot start an MCP server because the session runtime is no longer available.');
					}
					return this._refreshSessionConfiguration(
						context,
						current,
						undefined,
						{ operation: 'startMcpServer', allowRestart: 'whenIdle', token },
					);
				}), token);
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				if (this._findSessionChat(session) !== refreshed || refreshed.isDisposed) {
					continue;
				}
				await refreshed.startMcpServer(id, token);
				return;
			} catch (error) {
				if (!(error instanceof CopilotSessionConfigurationBusyError)) {
					throw error;
				}
				if (!await error.session.waitForIdle(token)) {
					throw new Error('Cannot start an MCP server because the session runtime is no longer available.');
				}
			}
		}
	}

	async stopMcpServer(session: URI, id: string): Promise<void> {
		const controlChat = this._resolveMcpServerControlChat(session);
		if (!controlChat) {
			return;
		}
		this._findSessionChat(session)?.cancelMcpServerAuthentication(id);
		// A refresh can still expose the old runtime while its disconnect is pending.
		await this._queueChat(controlChat.sdkSessionId, controlChat.sdkSessionId, 'prepareStopMcpServer', async () => { });
		await this._findSessionChat(session)?.stopMcpServer(id);
	}

	async backgroundMcpServerStartup(session: URI): Promise<void> {
		await this._findSessionChat(session)?.backgroundMcpServerStartup();
	}

	/** Keeps customization discovery and the SDK's granted additional roots in sync. */
	private _additionalCustomizationDirectories(workingDirectories: readonly URI[] | undefined): readonly URI[] {
		return workingDirectories?.[0]?.scheme === Schemas.file ? workingDirectories.slice(1).filter(directory => directory.scheme === Schemas.file) : [];
	}

	/**
	 * Resolves the customization anchor(s) of a session's published view, which
	 * follows its default chat (each chat's own snapshot anchors to that chat's
	 * folders, see {@link _acquireChatCustomizationAnchor}). `directory` is the
	 * primary (index 0) anchor — the worktree for worktree-isolated sessions.
	 * `additionalDirectories` are the non-primary roots to attach to discovery,
	 * and are applied only when `applyAdditional` is true:
	 * - **provisional** (pre-send) sessions carry the client-supplied set, whose
	 *   non-primary folders are stable workspace folders that can be discovered
	 *   immediately (the worktree, if any, only affects index 0 at send);
	 * - **not-yet-live** sessions carry the persisted set from metadata;
	 * - **live** (active) sessions manage their own tail via materialize/resume,
	 *   so `applyAdditional` is false to avoid clobbering it.
	 */
	private async _getSessionCustomizationAnchors(session: URI, settings: IAgentChatSessionSettings | undefined): Promise<{ readonly directory: URI | undefined; readonly additionalDirectories: readonly URI[]; readonly applyAdditional: boolean }> {
		const sessionId = AgentSession.id(session);
		const provisional = this._provisionalSessions.get(sessionId);
		if (provisional) {
			return {
				directory: provisional.workingDirectory,
				additionalDirectories: this._additionalCustomizationDirectories(provisional.workingDirectories),
				applyAdditional: true,
			};
		}
		const entry = this._findSessionChat(session);
		if (entry) {
			const directory = this._activeClients.get(session)?.pluginController.directory ?? entry.customizationDirectory;
			return { directory, additionalDirectories: [], applyAdditional: false };
		}
		if (!settings) {
			return { directory: undefined, additionalDirectories: [], applyAdditional: false };
		}
		return {
			directory: settings.customizationDirectory,
			additionalDirectories: this._additionalCustomizationDirectories(settings.customizationDirectory ? [settings.customizationDirectory, ...settings.additionalCustomizationDirectories] : undefined),
			applyAdditional: true,
		};
	}

	getTelemetryContext() {
		const token = this._githubCredentials.token;
		const generation = this._telemetryAuthenticationGeneration;
		return captureCopilotTelemetryContext(this._copilotApiService, token,
			() => generation === this._telemetryAuthenticationGeneration && this._githubCredentials.token === token && !this._githubCredentialInvalid && !this._store.isDisposed);
	}

	isReadyForAutomation(model: ModelSelection | undefined, reader?: IReader): boolean {
		const account = this._accountService.state.read(reader);
		if (isMicrosoftCopilotAccountContext(account)) {
			// A Microsoft account runs unattended like a GitHub one: once it is signed in to a service and no client is being asked for that service's credential.
			return account.kind === 'ready' && !this._entraAuthentication?.getProtectedResources(reader).some(resource => resource.resource === account.choice.resource);
		}
		const authenticated = this._automationAuthenticationReady.read(reader) && this._authenticationRequired.read(reader) === undefined;
		if (authenticated) {
			return true;
		}
		const models = this._models.read(reader);
		if (model === undefined) {
			return false;
		}
		// Published models are copies of the BYOK models when they have a config schema, so they are matched by id.
		// A registered source's model is usable only while the runtime can call it, e.g. not while it needs a key.
		return models.some(candidate => candidate.id === model.id)
			&& (this._byokModels.some(candidate => candidate.id === model.id) || this._modelSourceModels.some(candidate => candidate.servable && !candidate.draining && candidate.id === model.id));
	}

	async authenticate(resource: string, token: string, expiresIn?: number, _meta?: Record<string, unknown>): Promise<boolean> {
		if (resource === this._gitHubEndpointService.getRepoResource().resource) {
			return true;
		}
		if (resource !== this._gitHubEndpointService.getCopilotResource().resource) {
			return false;
		}
		const endpointGeneration = this._gitHubEndpointGeneration;
		return this._authenticationSequencer.queue(async () => {
			if (isMicrosoftCopilotAccountContext(this._accountService.state.get())) {
				// The shared credential store keeps (or drops, for an empty token) this credential. It is applied
				// when the Microsoft account ends, so nothing changes for the account in use.
				return true;
			}
			return this._applyGitHubAuthentication(token, expiresIn, endpointGeneration, _meta);
		});
	}

	/** The shared store deletes a signed-out token only when its request settles, so this waits for GitHub authentication in flight first. The wait is outside the sequencer because that request may be waiting on it. */
	private async _applyKeptGitHubCredentialWhenSettled(): Promise<void> {
		await this._authenticationService.whenAuthenticationSettled(this._gitHubEndpointService.getCopilotResource().resource);
		if (this._store.isDisposed) {
			return;
		}
		await this._authenticationSequencer.queue(() => this._applyKeptGitHubCredential());
	}

	/** Applies the GitHub credential the shared store kept while a Microsoft account was in use, unless one was applied meanwhile. Asks for the Microsoft credential when no GitHub token ends up applied. */
	private async _applyKeptGitHubCredential(): Promise<void> {
		if (this._githubCredentials.token || this._accountService.state.get().kind !== 'legacy') {
			return;
		}
		const kept = this._getKeptGitHubCredential();
		try {
			if (kept) {
				await this._applyGitHubAuthentication(kept.token, getRemainingTimeInSeconds(kept.expiresAt), this._gitHubEndpointGeneration);
			}
		} finally {
			if (!this._githubCredentials.token && this._accountService.state.get().kind === 'legacy') {
				this._entraAuthentication?.advertiseMissingCredential();
			}
		}
	}

	/** Reads the GitHub credential the shared store holds for the Copilot resource, preferring the scoped entry. */
	private _getKeptGitHubCredential() {
		const resource = this._gitHubEndpointService.getCopilotResource();
		return this._authenticationService.getAuthCredential({ resource: resource.resource, scopes: resource.scopes_supported })
			?? this._authenticationService.getAuthCredential({ resource: resource.resource });
	}

	private async _applyGitHubAuthentication(token: string, expiresIn: number | undefined, endpointGeneration: number, _meta?: Record<string, unknown>): Promise<boolean> {
		if (endpointGeneration !== this._gitHubEndpointGeneration) {
			return false;
		}
		this._automationAuthenticationReady.set(false, undefined);
		// Duplicate revocation must leave the outstanding credential requirement armed.
		if (token) {
			this._githubCredentialInvalid = false;
			this._authenticationRequired.set(undefined, undefined);
		}
		await this._applyGitHubToken(token || undefined, expiresIn);
		if (endpointGeneration !== this._gitHubEndpointGeneration || this._githubCredentials.token !== (token || undefined)) {
			return false;
		}
		this._automationAuthenticationReady.set(token.length > 0, undefined);
		const entitlement = readAgentEntitlementHint({ _meta });
		if (token && entitlement) {
			void this._copilotApiService.refreshCopilotUser?.(token, entitlement.trackingId, entitlement.sku).then(async () => {
				if (endpointGeneration === this._gitHubEndpointGeneration && this._githubCredentials.token === token) {
					await this._resolveRestrictedTelemetry(token);
				}
			}).catch(error => this._logService.warn('[Copilot] Failed to refresh account discovery after an entitlement change', error));
		}
		return true;
	}

	private async _applyGitHubToken(token: string | undefined, expiresIn: number | undefined, publishRequest = true): Promise<void> {
		const endpointGeneration = this._gitHubEndpointGeneration;
		const { tokenChanged, modeChanged: tokenProviderModeChanged } = this._githubCredentials.update(token, expiresIn);
		if (!tokenChanged && !tokenProviderModeChanged) {
			if (token) {
				await this._resolveCopilotSku(token);
			}
			return;
		}
		this._logService.info(`[Copilot] Auth token ${token ? 'updated' : 'cleared'}`);
		this._forgetAdvertisedAutoTiers();
		this._invalidateManagedSettings();
		void this._computerUseAvailability.refresh({ policy: true });
		const policySessionRelease = this._customizationInstallations.releasePolicySession();
		if (policySessionRelease) {
			await policySessionRelease;
		}
		this._telemetryAuthenticationGeneration++;
		this._updateRestrictedTelemetry(token);
		if (!token) {
			// Losing the credential is the only moment this agent knows for certain
			// that it is unauthenticated. Advertise it so clients can re-supply a
			// token they still hold; another window may have revoked this one while
			// its own authentication provider was still loading. Without this the
			// host stays silently unauthenticated -- publishing an empty model list
			// -- until a window reloads, because the resulting SDK failure is a
			// local `InvalidArg` rather than a 401 and never reaches
			// `_handleCopilotSessionAuthRequired`.
			if (publishRequest) {
				this._authenticationRequired.set({
					resource: this._gitHubEndpointService.getCopilotResource(),
					reason: AuthRequiredReason.Expired,
				}, undefined);
			}
			// GitHub sign-out (or an endpoint change): on-device routes from the old account are stale.
			void this._localModelAccountSequencer.queue(async () => {
				this._localModelAccount = undefined;
			});
			this._localModelProvider?.onAccountChanged();
			await this._requestClientRestart('GitHub authentication cleared');
			void this._scheduleModelRefresh();
			return;
		}
		const host = this._getGitHubHostUri();
		const clientAuthenticationReason = this._getEnterpriseHost() !== undefined
			? 'GitHub Enterprise authentication updated'
			: undefined;
		const useClientAuthentication = clientAuthenticationReason !== undefined;
		let restartRequired = tokenProviderModeChanged || useClientAuthentication;
		this._updatingGitHubCredentials = true;
		try {
			if (!tokenProviderModeChanged && !useClientAuthentication) {
				for (const session of this._allLiveSessions()) {
					// Provider-backed SDK sessions receive this token through their registered callback.
					if (!session.usesStaticGitHubToken) {
						continue;
					}
					try {
						const result = await session.updateGitHubCredentials(host, token);
						if (!result.success) {
							restartRequired = true;
							this._logService.warn(`[Copilot:${session.sessionId}] GitHub credential update was rejected; scheduling a safe CopilotClient restart`);
						} else if (result.copilotUserResolved === false) {
							this._logService.warn(`[Copilot:${session.sessionId}] GitHub credentials were updated, but Copilot user metadata could not be resolved; plan, quota, and billing metadata may be degraded. Reauthenticate to restore it.`);
						}
					} catch (error) {
						restartRequired = true;
						this._logService.warn(`[Copilot:${session.sessionId}] Failed to update GitHub credentials; scheduling a safe CopilotClient restart: ${getErrorMessage(error)}`);
					}
				}
			}
		} finally {
			this._updatingGitHubCredentials = false;
			await this._applyPendingClientRestart();
		}
		const restartWillRefreshModels = restartRequired
			&& await this._requestClientRestart(clientAuthenticationReason ?? (tokenProviderModeChanged ? 'GitHub credential mode changed' : 'GitHub credential update failed'));
		if (endpointGeneration !== this._gitHubEndpointGeneration || this._githubCredentials.token !== token) {
			return;
		}
		if (tokenChanged) {
			this._refreshHarnessPolicy();
		}
		await this._resolveCopilotSku(token);
		await this._updateLocalModelAccount(token);
		if (!useClientAuthentication || !restartWillRefreshModels) {
			void this._scheduleModelRefresh();
		}
	}

	private _handleCopilotSessionAuthRequired(credentialInvalid = true): void {
		if (credentialInvalid && !this._githubCredentialInvalid) {
			this._telemetryAuthenticationGeneration++;
		}
		this._githubCredentialInvalid ||= credentialInvalid;
		this._authenticationRequired.set({
			resource: this._gitHubEndpointService.getCopilotResource(),
			reason: AuthRequiredReason.Expired,
		}, undefined);
	}

	private async _resolveCopilotSku(githubToken: string): Promise<void> {
		try {
			await this._copilotApiService.resolveCopilotSku?.(githubToken);
		} catch (err) {
			this._logService.debug(`[Copilot] SKU resolution failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async completeAuthentication(params: AuthenticateParams): Promise<void> {
		if (!this._entraAuthentication || params.target || !params.token) {
			return;
		}
		const context = this._accountService.state.get();
		if (params.resource === copilotEntraDiscoveryMetadata.resource || context.kind === 'choiceRequired' && context.choices.some(choice => choice.resource === params.resource)) {
			await this._authenticationSequencer.queue(async () => {
				if (this._accountService.state.get().kind === 'legacy') {
					this._clearLegacySessions();
					this._automationAuthenticationReady.set(false, undefined);
					await this._applyGitHubToken(undefined, undefined, false);
				}
				await this._accountService.authenticate(this._ensureClient(), params);
			});
		}
	}

	async handleAuthenticationToken(params: AuthenticateParams): Promise<boolean> {
		if (params.target && !isMcpServerAuthenticateTarget(params.target)) {
			return false;
		}
		const hasGitHubToReturnTo = !params.token && !!(this._githubCredentials.token || this._getKeptGitHubCredential());
		if (await this._entraAuthentication?.authenticate(params, this.getProtectedResources().find(resource => resource.resource === params.resource), !hasGitHubToReturnTo)) {
			if (!params.token) {
				await this._clientStopping;
			}
			return true;
		}
		let handled = false;
		const sessions = new Set([...this._sessionsPendingRegistration.values(), ...this._allLiveSessions()]);
		for (const session of sessions) {
			if (params.target && !isEqual(session.ownerSessionUri, URI.parse(params.target.session))) {
				continue;
			}
			const didHandle = await session.resolveMcpAuthentication(params);
			handled ||= didHandle;
		}
		return handled;
	}

	private _updateRestrictedTelemetry(githubToken: string | undefined): void {
		// Keep restricted telemetry disabled until `/copilot_internal/user` confirms the opt-in.
		this._applyRestrictedTelemetry(undefined);
		if (githubToken) {
			void this._resolveRestrictedTelemetry(githubToken);
		}
	}

	private async _resolveRestrictedTelemetry(githubToken: string): Promise<void> {
		try {
			const ctx = await this._copilotApiService.resolveRestrictedTelemetryContext(githubToken);
			if (this._githubCredentials.token !== githubToken) {
				return; // token changed while resolving; a newer call owns the state
			}
			this._applyRestrictedTelemetry({
				...ctx,
				telemetryEndpoint: toRestrictedTelemetryEndpoint(ctx.telemetryEndpoint),
			});
		} catch (err) {
			this._logService.debug(`[Copilot] Restricted telemetry resolution failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private _applyRestrictedTelemetry(context: IRestrictedTelemetryContext | undefined): void {
		const rtEnabled = context?.restrictedTelemetryEnabled === true;
		if (rtEnabled !== this._restrictedTelemetryEnabled) {
			this._restrictedTelemetryEnabled = rtEnabled;
			this._logService.info(`[Copilot] Enhanced (restricted) telemetry ${rtEnabled ? 'enabled for this account' : 'disabled'}`);
			this._onDidChangeRestrictedTelemetry.fire();
		}
		// Push the token-derived telemetry policy/identity to the restricted sender: `rt` gates
		// enhanced GH telemetry (kept off for public users), `tid` becomes `copilot_trackingId`, and
		// the endpoint routes at the user's CAPI telemetry host (dotcom, GHE, or proxy).
		if (isAgentHostTelemetryService(this._telemetryService)) {
			this._telemetryService.setRestrictedTelemetryEnabled(rtEnabled);
			this._telemetryService.setCopilotTrackingId(context?.trackingId);
			this._telemetryService.setRestrictedTelemetryEndpoint(context?.telemetryEndpoint);
			// Marks the account as internal, which is separate from the `rt` opt-in above.
			this._telemetryService.setInternalTelemetryContext(context && {
				isInternal: context.isInternal === true,
				trackingId: context.trackingId,
				userName: context.userName,
				isVscodeTeamMember: context.isVscodeTeamMember === true,
			});
		}
	}

	private async _routeGitHubTelemetry(notification: GitHubTelemetryNotification, credentials: { readonly token: string | undefined }): Promise<void> {
		this._secondaryAssignmentContext.update(notification);
		// Captured before any correlation wait, so a delayed row keeps the client of the turn that was active when it arrived.
		const initiatorClientType = this._clientTypeForTelemetry(notification.sessionId);
		const additionalProperties = { initiatorClientType };
		const router = this._githubTelemetryRouter;
		if (!router?.isTarget(notification)) {
			await this._forwardGitHubTelemetry(notification, initiatorClientType);
			return;
		}
		if (!notification.restricted) {
			await router.route(notification, undefined, additionalProperties);
			return;
		}

		const sessionId = notification.sessionId;
		try {
			const context = await resolveCopilotChatTelemetryContext(this._copilotApiService, credentials);
			await router.route(notification, context, additionalProperties);
		} catch (error) {
			this._logService.debug(`[Copilot:${sessionId}] Restricted telemetry context resolution failed; dropping ${notification.event.kind}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private _clientTypeForTelemetry(sdkSessionId: string | undefined): AgentHostClientType {
		return sdkSessionId
			? this._findSessionBySdkId(sdkSessionId)?.currentTurnClientType ?? AgentHostClientType.Unknown
			: AgentHostClientType.Unknown;
	}

	private async _forwardGitHubTelemetry(notification: GitHubTelemetryNotification, clientType: AgentHostClientType): Promise<void> {
		if (notification.restricted) {
			return;
		}
		if (notification.event.kind === 'response.success' || notification.event.kind === 'response.error') {
			await this._forwardResponseTelemetry(notification, clientType);
		} else if (isCompactionTelemetryKind(notification.event.kind)) {
			await this._forwardCompactionTelemetry(notification, clientType);
		} else {
			const modelCallId = this._modelCallIdForTelemetry(notification);
			const session = notification.sessionId ? this._findSessionBySdkId(notification.sessionId) : undefined;
			const fusionId = isHydraFusionTelemetryKind(notification.event.kind) ? notification.event.properties.fusion_id : undefined;
			// A route row can arrive before the session links its workflow to a turn; it still joins through fusion_id.
			const fusionTurnId = typeof fusionId === 'string' && fusionId ? session?.getFusionTurnId(fusionId) : undefined;
			this._gitHubTelemetryForwarder.forward(notification, fusionTurnId, undefined, this._telemetryContextForRow(session, notification, modelCallId), clientType);
		}
	}

	private async _forwardCompactionTelemetry(notification: GitHubTelemetryNotification, clientType: AgentHostClientType): Promise<void> {
		const session = notification.sessionId ? this._findSessionBySdkId(notification.sessionId) : undefined;
		const attemptId = notification.event.properties.compaction_attempt_id;
		const modelCallId = this._modelCallIdForTelemetry(notification);
		const telemetryContext = this._telemetryContextForRow(session, notification, modelCallId);
		const correlation: IForwardedCompactionCorrelation = !session
			? { turnId: undefined, outcome: 'sessionNotFound' }
			: typeof attemptId !== 'string' || !attemptId
				? { turnId: undefined, outcome: 'missingAttemptId' }
				: await session.compactionTurnCorrelation.resolve(attemptId);
		this._gitHubTelemetryForwarder.forwardCompaction(notification, correlation, telemetryContext, clientType);
	}

	/**
	 * Account context for a forwarded row that is not a model response: the model call's own
	 * context when the row names one, otherwise the emitting subagent's or the active turn's
	 * (see {@link CopilotAgentSession.telemetryContextForRow}), so cache-break, skill and
	 * compaction rows carry the SKU too. A row naming a model call whose context is unknown
	 * (for example evicted) gets none rather than the active turn's, which may be another
	 * account's. Both contexts stop reporting once credentials change.
	 */
	private _telemetryContextForRow(session: CopilotAgentSession | undefined, notification: GitHubTelemetryNotification, modelCallId: string | undefined): IAgentTelemetryContext | undefined {
		if (modelCallId) {
			return session?.modelCallTurnCorrelation.getTelemetryContext(modelCallId);
		}
		const agentId = notification.event.properties.agent_id;
		return session?.telemetryContextForRow(typeof agentId === 'string' && agentId ? agentId : undefined);
	}

	private _modelCallIdForTelemetry(notification: GitHubTelemetryNotification): string | undefined {
		const modelCallId = notification.event.properties.modelCallId ?? notification.event.model_call_id;
		return typeof modelCallId === 'string' && modelCallId.length > 0 ? modelCallId : undefined;
	}

	private _getSessionChatIdentity(session: CopilotAgentSession, executingChat?: URI): ITelemetryChatIdentity | undefined {
		return getTelemetryChatIdentity(session.ownerSessionUri, executingChat ?? session.chatChannelUri);
	}

	private async _forwardResponseTelemetry(notification: GitHubTelemetryNotification, clientType: AgentHostClientType): Promise<void> {
		const session = notification.sessionId ? this._findSessionBySdkId(notification.sessionId) : undefined;
		const fallbackTurnId = session?.currentTurnId;
		// Captured before any wait so a delayed response does not inherit a later owner reassignment.
		const fallbackIdentity = session ? this._getSessionChatIdentity(session) : undefined;
		const event = notification.event;
		const modelCallId = this._modelCallIdForTelemetry(notification);
		const isDirectAgentCall = event.properties.requestKind === 'conversation-agent';
		const fallbackUnmappedIdentity: ITelemetryChatIdentity | undefined = fallbackIdentity
			? (isDirectAgentCall ? fallbackIdentity : { agentSessionId: fallbackIdentity.agentSessionId })
			: undefined;
		const resolveCorrelatedIdentity = (recorded: ITelemetryChatIdentity | undefined, waited: boolean): ITelemetryChatIdentity | undefined => {
			if (!recorded) {
				return fallbackUnmappedIdentity;
			}
			// On waited resolutions, record() ran after callback entry, so preserve the pre-wait owner while keeping the correlated executing chat.
			const agentSessionId = waited ? (fallbackIdentity?.agentSessionId ?? recorded.agentSessionId) : recorded.agentSessionId;
			return recorded.chatSessionId ? { agentSessionId, chatSessionId: recorded.chatSessionId } : { agentSessionId };
		};
		const forward = (
			turnId: string | undefined,
			outcome: ICopilotModelCallCorrelationTelemetry['ahCorrelationOutcome'],
			waitMs?: number,
			chatIdentity?: ITelemetryChatIdentity,
		): void => {
			const interactionId = event.properties.interaction_id;
			if (turnId && (outcome === 'mappingAvailable' || outcome === 'mappingWaited') && typeof interactionId === 'string' && interactionId) {
				session?.turnInteractionCorrelation.record(turnId, interactionId);
			}
			const lineage = turnId && (outcome === 'mappingAvailable' || outcome === 'mappingWaited') ? session?.turnInteractionCorrelation.get(turnId) : undefined;
			this._gitHubTelemetryForwarder.forward(notification, turnId, {
				ahCorrelationOutcome: outcome,
				ahCorrelationWaitMs: waitMs,
				ahActiveRootTurnIdAtResponse: !turnId ? fallbackTurnId : undefined,
				ahSessionDisposedDuringWait: !turnId && waitMs !== undefined ? session?.isDisposed : undefined,
				originalTurnId: lineage?.originalTurnId,
				steeredFromTurn: lineage?.steeredFromTurn,
				agentSessionId: chatIdentity?.agentSessionId,
				chatSessionId: chatIdentity?.chatSessionId,
			}, modelCallId ? session?.modelCallTurnCorrelation.getTelemetryContext(modelCallId) : undefined, clientType);
		};
		if (!session) {
			forward(undefined, 'sessionNotFound');
			return;
		}
		// A summarization call never completes a turn's model call; it belongs to the turn that started its compaction attempt.
		if (event.properties.requestKind === COMPACTION_REQUEST_KIND) {
			const attemptId = event.properties.compaction_attempt_id;
			if (typeof attemptId !== 'string' || !attemptId) {
				forward(undefined, 'missingAttemptId', undefined, fallbackUnmappedIdentity);
				return;
			}
			const result = await session.compactionTurnCorrelation.resolve(attemptId);
			const compactionIdentity = result.outcome === 'waitExpired'
				? fallbackUnmappedIdentity
				: resolveCorrelatedIdentity(result.chatIdentity, result.waitMs !== undefined);
			forward(result.turnId, result.outcome, result.waitMs, compactionIdentity);
			return;
		}
		if (modelCallId !== undefined) {
			const correlated = session.modelCallTurnCorrelation.take(modelCallId);
			if (correlated) {
				forward(correlated.turnId, 'mappingAvailable', undefined, resolveCorrelatedIdentity(correlated.chatIdentity, false));
				return;
			}
			if (event.properties.initiatorType === 'agent' || event.properties.initiatorType === 'user') {
				const result = await session.modelCallTurnCorrelation.wait(modelCallId);
				const waitedIdentity = result.outcome === 'mappingAvailable' || result.outcome === 'mappingWaited'
					? resolveCorrelatedIdentity(result.chatIdentity, result.outcome === 'mappingWaited')
					: fallbackUnmappedIdentity;
				forward(result.turnId, result.outcome, result.waitMs, waitedIdentity);
				return;
			}
			session.modelCallTurnCorrelation.markResponseForwarded(modelCallId);
		}
		forward(fallbackTurnId, fallbackTurnId ? 'activeTurnFallback' : 'noActiveTurn', undefined, fallbackUnmappedIdentity);
	}

	/**
	 * {@link IAgent.refreshModels}. Coalesces onto an in-flight refresh and
	 * never rejects — {@link _refreshModels} already logs and retains the last
	 * known-good list on failure.
	 *
	 * Only safe for callers with no new input to apply (the host's periodic
	 * scheduler). Triggers that invalidate the in-flight request — a rotated
	 * token, a restarted client — must call {@link _scheduleModelRefresh} so they
	 * are not answered by a refresh bound to the superseded input.
	 */
	refreshModels(): Promise<void> {
		return this._scheduledModelRefresh?.deferred.p ?? this._modelRefreshInFlight ?? this._startModelRefresh(++this._modelCatalogGeneration);
	}

	async getModelsForCredentials(source: IAgentHostCredentialSource, token = CancellationToken.None): Promise<readonly IAgentModelInfo[]> {
		if (token.isCancellationRequested || this._shutdownPromise) {
			throw new CancellationError();
		}
		const resource = this._gitHubEndpointService.getCopilotResource();
		const credential = source.getCredential({ resource: resource.resource, scopes: resource.scopes_supported });
		if (!credential || !isScopedCredentialUsable(credential)) {
			this._scopedModelCatalogs.delete(source);
			return [];
		}
		const startup = this._readClientStartupConfig();
		let entry = this._scopedModelCatalogs.get(source);
		if (!entry || !entry.credentials.isCurrentCredential(credential) || !entry.startup.equals(startup) || entry.token.isCancellationRequested && !entry.catalog) {
			const credentials = CopilotGitHubSessionCredentials.fromCredential(credential);
			const created: IScopedCopilotModelCatalog = {
				credentials,
				startup,
				token,
				promise: Promise.resolve().then(async () => {
					if (token.isCancellationRequested || this._store.isDisposed) {
						throw new CancellationError();
					}
					const runtime = new ScopedCopilotClient(credential,
						() => this._startClientWithConfigRetry({ kind: 'credential', credential }),
						error => this._logService.error('[Copilot] Failed to stop model discovery runtime', error));
					this._scopedModelClients.set(source, runtime);
					try {
						const client = await raceCancellationError(runtime.starting, token);
						const catalog = await raceCancellationError(this._listModels(client, credential.token, []), token);
						const policy = await this._managedSettingsResolver.resolve(client.rpc.managedSettings, credential.token, undefined, token);
						const current = source.getCredential({ resource: resource.resource });
						if (this._store.isDisposed || !current || !credentials.isCurrentCredential(current)) {
							throw new CancellationError();
						}
						const models = [
							...this._presentModels(catalog.models, catalog.autoTierMetadata, policy),
							...this._getUnlistedHydraFusionModels(catalog.autoTierMetadata, catalog.models, true).map(model => this._withModelConfigAliases(model)),
						];
						created.catalog = { ...catalog, models };
						return models;
					} finally {
						try {
							await runtime.stop();
						} finally {
							if (this._scopedModelClients.get(source) === runtime) {
								this._scopedModelClients.deleteAndDispose(source);
							}
						}
					}
				}).catch(error => {
					if (this._scopedModelCatalogs.get(source) === created) {
						this._scopedModelCatalogs.delete(source);
					}
					throw error;
				}),
			};
			this._scopedModelCatalogs.set(source, created);
			entry = created;
		}
		// Router rows are added on read, so a router change reaches the next read without rediscovering models.
		return entry.promise.then(models => this._withModelRouterRows(models));
	}

	// ---- Model routers -------------------------------------------------------

	private _isModelRouterEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, ModelRouterEnabledConfigKey) === true;
	}

	private _areClientDecisionsEnabled(): boolean {
		return ClientDecisionsConfigKeys.some(key => this._configurationService.getRootValue(platformRootSchema, key) === true);
	}

	/** Reads the user's routers while the setting is on, and republishes the model list as they change. */
	private _updateModelRouterCatalog(): void {
		const enabled = this._isModelRouterEnabled();
		if (enabled === !!this._modelRouterCatalog.value) {
			return;
		}
		if (enabled) {
			const source = this._instantiationService.createInstance(UserModelRouterSource, this._modelRouterFolders(), this._environmentService.userHome);
			const registered = this._registeredModelRouterSource = this._instantiationService.createInstance(RegisteredModelRouterSource, this._registeredModelRouters);
			const catalog = this._instantiationService.createInstance(CopilotModelRouterCatalog, [source, registered]);
			this._modelRouterCatalogListener.value = catalog.onDidChange(() => this._publishModels());
			this._modelRouterCatalog.value = catalog;
			this._modelRouter ??= this._instantiationService.createInstance(CopilotModelRouter);
		} else {
			this._modelRouterCatalogListener.clear();
			this._modelRouterCatalog.clear();
			this._registeredModelRouterSource = undefined;
			this._publishModels();
		}
	}

	/** Where user routers live, in priority order. */
	private _modelRouterFolders(): URI[] {
		return [
			userModelRouterFolder(this._environmentService.userHome),
			resourceJoinPath(this._copilotHomeService.home, MODEL_ROUTER_FOLDER),
		];
	}

	/**
	 * Adds a row for each router, when there are models to route between. A router with errors
	 * keeps its row, with a warning, so a typo doesn't silently move chats that use it to another
	 * model. Without routers the list is returned as is.
	 */
	private _withModelRouterRows(models: readonly IAgentModelInfo[]): readonly IAgentModelInfo[] {
		const files = this._modelRouterCatalog.value?.snapshot?.files;
		if (!files?.length || models.length < 2) {
			return models;
		}
		const rows = files.map((file): IAgentModelInfo => {
			const resolution = file.router ? resolveModelRouter(file.router, models) : undefined;
			const routes = file.router && resolution ? summarizeModelRouterRoutes(file.router, resolution.routes) : [];
			// A row warns about a file with errors, and about routes that are left out, such as one whose models this account lacks.
			const rowWarning = resolution
				? describeSkippedModelRoutes(resolution.skipped)
				: localize('modelRouter.rowWarning', "{0} has errors: {1}", file.uri ? resourceBasename(file.uri) : file.name, firstModelRouterError(file) ?? '');
			return {
				provider: this.id,
				id: modelRouterFileModelId(file),
				name: file.router?.displayName ?? file.name,
				supportsVision: true,
				...(file.modelSourceId !== undefined ? { modelSourceId: file.modelSourceId } : {}),
				// With fewer than two usable routes there is nothing to switch between.
				_meta: withAgentModelRouterSwitchingMeta(withAgentModelRouterRoutesMeta({
					...createModelRouterModelMeta(file.router?.description ?? localize('modelRouter.rowInvalid', "This router has errors, so chats using it keep their current model. Ask /model-router to fix it."), file.uri),
					...(rowWarning ? { rowWarning } : {}),
				}, routes), routes.length > 1 ? file.router?.switching : undefined),
			};
		});
		return [...models, ...rows];
	}

	/** The check tool, checking routers against the models of the chat's own account. */
	private _createModelRouterTools(chat: URI) {
		return createCopilotModelRouterTools(this._isModelRouterEnabled(), {
			isEnabled: () => this._isModelRouterEnabled(),
			listRouters: async () => (await this._modelRouterCatalog.value?.whenSettled())?.files ?? [],
			folders: this._modelRouterFolders(),
			readFile: async uri => (await this._fileService.readFile(uri, { limits: { size: MODEL_ROUTER_MAX_FILE_BYTES } })).value.toString(),
			models: () => {
				const credentials = this._credentialSources.get(chat.toString());
				return credentials ? this.getModelsForCredentials(credentials) : Promise.resolve(this._models.get());
			},
		}, this._logService);
	}

	async resolveTurnModel(chat: URI, request: IAgentTurnModelRequest, context: IAgentChatContext, token: CancellationToken): Promise<IAgentTurnModelResolution> {
		const chatKey = chat.toString();
		// Before any await: the host does not cancel this call, so a stopped turn's routing can finish after a later turn's.
		this._modelRouterGuidance.enterTurn(chatKey, request.turnId);
		const catalog = this._modelRouterCatalog.value;
		// A turn that selected a registered model source's model never runs on another model, and a registered router is one.
		const registered = isRegisteredModelRouterModelId(request.selection.id);
		const unavailable = () => new AgentModelSourceUnavailableError(localize('modelRouter.sourceUnavailable', "This chat's model router is no longer available on this agent host. Choose another model, or reconnect the window that provides the router."));
		if (!catalog || !this._modelRouter) {
			if (registered) {
				throw unavailable();
			}
			return { selection: undefined, notices: [localize('modelRouter.disabled', "Model routers are turned off, so this chat kept its current model.")] };
		}
		// The model a custom agent names is where the model picker starts. A router picked after it routes, as a model picked after it runs.
		const customAgentName = request.agent && await this._readCustomAgentName(request.agent.uri);
		const snapshot = await catalog.whenSettled(token);
		// Checked before the models are listed, so a listing that fails does not hide that the router is gone.
		if (registered && !findModelRouter(snapshot, chat, request.selection.id)?.router) {
			throw unavailable();
		}
		let models: readonly IAgentModelInfo[];
		try {
			models = context.credentials ? await this._getTurnModels(chat, context.credentials, token) : await this._getHostTurnModels(token);
		} catch (error) {
			// A listing this turn shares with another caller can be cancelled for that caller, which does not cancel the turn.
			if (!registered || token.isCancellationRequested) {
				throw error;
			}
			this._logService.warn(`[ModelRouter] The models that ${request.selection.id} routes between could not be listed`, error);
			throw new AgentModelSourceUnavailableError(localize('modelRouter.sourceModelsUnavailable', "This chat's model router can't route right now, because the models of this agent host could not be listed. Try again, or choose another model."));
		}
		// A registered router can leave, or routers be turned off, while the models are listed.
		const file = findModelRouter(registered ? await this._modelRouterCatalog.value?.whenSettled(token) : snapshot, chat, request.selection.id);
		if (registered && !file?.router) {
			throw unavailable();
		}
		// From here the turn has the router as it was read. A registered router that leaves meanwhile does not stop it:
		// the pick and the guidance come from this file, and the turn runs on one of the agent's own models.
		const resolution = await this._modelRouter.resolve({
			chat: chatKey,
			modelId: request.selection.id,
			file,
			text: request.text,
			models,
			previousTurns: request.previousTurns,
			situation: { ...request.situation, ...(customAgentName ? { agent: customAgentName } : {}) },
			picker: new DecisionsModelRouterPicker(decisionsRequest => this.askDecisions(decisionsRequest, 'modelRouter', context.credentials, token), this._configurationService.getRootValue(platformRootSchema, ModelRouterDecisionModelConfigKey)),
		});
		if (file?.router && resolution.routed) {
			this._modelRouterGuidance.routeTurn(chatKey, request.turnId, resolveModelRouterGuidance(file.router, resolution.routed, models), request.previousTurns.length > 0);
		}
		return resolution;
	}

	/** A custom agent's name, which a routing decision is told. */
	private async _readCustomAgentName(uri: string): Promise<string | undefined> {
		try {
			const resource = URI.parse(uri);
			const frontMatter = parseFrontMatter((await this._fileService.readFile(resource)).value.toString());
			return frontMatter?.getStringValue('name')?.trim() || resourceBasename(resource).replace(/\.agent\.md$/i, '');
		} catch {
			return undefined;
		}
	}

	/** Each send captures a new credential source, so reuse the chat's model list while the credential is the same, as `_captureChatCredential` does. */
	private _getTurnModels(chat: URI, credentials: IAgentHostCredentialSource, token: CancellationToken): Promise<readonly IAgentModelInfo[]> {
		const previous = this._credentialSources.get(chat.toString());
		const previousCatalog = previous && previous !== credentials ? this._scopedModelCatalogs.get(previous) : undefined;
		if (previousCatalog && !this._scopedModelCatalogs.has(credentials) && previousCatalog.startup.equals(this._readClientStartupConfig())) {
			const resource = this._gitHubEndpointService.getCopilotResource();
			const credential = credentials.getCredential({ resource: resource.resource, scopes: resource.scopes_supported });
			if (credential && previousCatalog.credentials.isCurrentCredential(credential)) {
				this._scopedModelCatalogs.set(credentials, previousCatalog);
			}
		}
		return this.getModelsForCredentials(credentials, token);
	}

	/**
	 * The host's published models for routing. Before the first refresh lands the list is empty, and
	 * during an invalidating one it belongs to a superseded credential, so wait for it; otherwise a
	 * router finds none of its models and keeps the chat's. A refresh superseded while it runs
	 * settles without publishing, so wait again for the one that replaced it.
	 */
	private async _getHostTurnModels(token: CancellationToken): Promise<readonly IAgentModelInfo[]> {
		let refresh: Promise<void> | undefined;
		while (!token.isCancellationRequested && (refresh = this._invalidatingModelRefresh ?? (this._capiModels.length ? undefined : this._modelRefreshInFlight))) {
			await raceCancellation(refresh, token);
		}
		return this._models.get();
	}

	async askDecisions(request: IAgentDecisionsRequest, origin: 'modelRouter' | 'client', credentials: IAgentHostCredentialSource | undefined, token: CancellationToken): Promise<IAgentDecisionsResult> {
		let gitHubToken: string | undefined;
		if (credentials) {
			const resource = this._gitHubEndpointService.getCopilotResource();
			const credential = credentials.getCredential({ resource: resource.resource, scopes: resource.scopes_supported });
			if (!credential || !isScopedCredentialUsable(credential)) {
				throw new AgentDecisionsUnavailableError({ kind: 'unauthenticated' });
			}
			gitHubToken = credential.token;
		} else {
			// The runtime has no account of its own; sessions get the host's token, and so do decisions.
			gitHubToken = this._githubCredentials.token;
		}
		if (!gitHubToken) {
			throw new AgentDecisionsUnavailableError({ kind: 'unauthenticated' });
		}
		const client = await raceCancellationError(this._ensureClient(), token);
		let gates = this._decisionsGates.get(client);
		if (!gates) {
			gates = new LRUCache<string, DecisionsGate>(40);
			this._decisionsGates.set(client, gates);
		}
		const gateKey = `${origin}:${gitHubToken}`;
		let gate = gates.get(gateKey);
		if (!gate) {
			const accountToken = gitHubToken;
			gate = new DecisionsGate(decisionsRequest => client.rpc.decisions.ask({ ...decisionsRequest, gitHubToken: accountToken }));
			gates.set(gateKey, gate);
		}
		return gate.ask(request, token);
	}

	/**
	 * Invalidates an in-flight refresh immediately, then starts one refresh on
	 * the next task. Repeated lifecycle triggers before that task
	 * share the same deferred and enumerate only the final token/client source.
	 */
	private _scheduleModelRefresh(): Promise<void> {
		const generation = ++this._modelCatalogGeneration;
		if (this._scheduledModelRefresh) {
			this._scheduledModelRefresh.generation = generation;
			return this._scheduledModelRefresh.deferred.p;
		}

		const scheduled = { deferred: new DeferredPromise<void>(), generation };
		this._scheduledModelRefresh = scheduled;
		// Held until the replacement catalog is published, which is strictly
		// later than `_scheduledModelRefresh` being cleared below.
		const invalidating = scheduled.deferred.p;
		this._invalidatingModelRefresh = invalidating;
		invalidating.finally(() => {
			if (this._invalidatingModelRefresh === invalidating) {
				this._invalidatingModelRefresh = undefined;
			}
		});
		this._modelRefreshSchedule.value = disposableTimeout(() => {
			void (async () => {
				try {
					// A config-triggered restart clears `_client` before its
					// asynchronous `stop()` completes. Wait for that stop so this
					// refresh cannot resurrect the client midway through teardown.
					await this._clientStopping;
					if (this._scheduledModelRefresh !== scheduled) {
						return;
					}
					this._scheduledModelRefresh = undefined;
					this._modelRefreshSchedule.clear();
					await this._startModelRefresh(scheduled.generation);
				} catch (err) {
					this._logService.error(err, '[Copilot] Failed to schedule model refresh');
				} finally {
					if (this._scheduledModelRefresh === scheduled) {
						this._scheduledModelRefresh = undefined;
						this._modelRefreshSchedule.clear();
					}
					scheduled.deferred.complete();
				}
			})();
		}, 0);
		return scheduled.deferred.p;
	}

	private _startModelRefresh(generation: number): Promise<void> {
		this._publishModelCatalogStatus('pending');
		const refresh = this._refreshModels(0, generation).finally(() => {
			if (this._modelRefreshInFlight === refresh) {
				this._modelRefreshInFlight = undefined;
			}
		});
		this._modelRefreshInFlight = refresh;
		return refresh;
	}
	private async _refreshModels(attempt = 0, generation = this._modelCatalogGeneration): Promise<void> {
		// A fresh refresh (e.g. a token change) supersedes any scheduled retry.
		this._modelRefreshRetry.clear();

		// Once teardown has begun, skip the refresh entirely: a retry timer that
		// fires during the shutdown window would otherwise call `_ensureClient()`
		// and resurrect the SDK subprocess after `shutdown()` tore it down.
		if (this._shutdownPromise) {
			return;
		}

		const tokenAtRefreshStart = this._githubCredentials.token;
		const accountContext = this._accountService.state.get();
		const unlistedStatus = getUnlistedAccountCatalogStatus(accountContext);
		if (unlistedStatus) {
			this._publishModelCatalogStatus(unlistedStatus);
			return;
		}
		if (!tokenAtRefreshStart && accountContext.kind === 'legacy') {
			this._capiModels = [];
			this._utilityModel.set(undefined, undefined);
			this._managedModelPolicy = undefined;
			this._publishModels();
			this._publishModelCatalogStatus('ready');
			return;
		}
		const isCurrent = () => this._githubCredentials.token === tokenAtRefreshStart && this._modelCatalogGeneration === generation && this._accountService.state.get() === accountContext;
		try {
			const client = await this._ensureClient();
			const session = accountContext.kind === 'ready' ? await this._accountService.getSession(accountContext, Promise.resolve(client)) : undefined;
			if (tokenAtRefreshStart && !session) {
				void this._resolveRestrictedTelemetry(tokenAtRefreshStart);
			}
			const { models, utilityModel, autoTierMetadata, freeLongContextModels } = await this._listModels(client, tokenAtRefreshStart, this._capiModels, session, true);
			if (!isCurrent() || this._shutdownPromise) {
				return;
			}
			// TODO@TylerLeonhardt: the runtime cannot resolve managed settings for a Microsoft account yet, so none are applied to its catalog.
			const modelPolicy = session ? undefined : await this._managedSettingsResolver.resolve(client.rpc.managedSettings, tokenAtRefreshStart);
			if (isCurrent()) {
				// One transaction, so the agent is never published recommending a model its catalog doesn't list yet.
				transaction(tx => {
					this._setAutoTierMetadata(autoTierMetadata);
					this._capiModels = models;
					this._utilityModel.set(utilityModel, tx);
					this._managedModelPolicy = modelPolicy;
					this._freeLongContextModels.clear();
					for (const model of freeLongContextModels) {
						this._freeLongContextModels.add(model);
					}
					this._publishModels();
					this._publishModelCatalogStatus('ready');
				});
			}
		} catch (err) {
			// Token rotated mid-flight — a newer refresh owns the result — or
			// teardown began while the request was in flight, in which case a
			// retry would just resurrect the client we are tearing down.
			if (!isCurrent() || this._shutdownPromise) {
				return;
			}
			if (accountContext.kind === 'legacy' && /\b401\b/.test(getErrorMessage(err))) {
				this._handleCopilotSessionAuthRequired();
			}
			await this._handleClientOperationFailure(err, 'modelRefresh');
			// Teardown may have begun while the failure was handled: a retry would outlive the agent.
			if (this._shutdownPromise || this._store.isDisposed) {
				return;
			}
			if (attempt + 1 < this._modelRefreshMaxAttempts) {
				const delay = this._modelRefreshBackoff(attempt);
				this._logService.warn(`[Copilot] Failed to refresh models (attempt ${attempt + 1}), retrying in ${delay}ms`, err);
				this._modelRefreshRetry.value = disposableTimeout(() => {
					void this._refreshModels(attempt + 1, generation);
				}, delay);
				return;
			}
			// Retries exhausted: surface the error but keep the last-known CAPI
			// list so a transient failure never wipes a previously loaded, good
			// model list. Republish so a concurrently-updated BYOK list still
			// shows through.
			this._logService.error(err, '[Copilot] Failed to refresh models');
			this._publishModels();
			this._publishModelCatalogStatus('error', toCopilotRuntimeOpenSslErrorInfo(err));
		}
	}

	/** Publishes the catalog status, and with an `error` status, what the user can do about it. */
	private _publishModelCatalogStatus(status: AgentModelCatalogStatus, error?: ErrorInfo): void {
		const values: Record<string, unknown> = { [agentModelCatalogStatusKey(this.id)]: status };
		if (error || this._modelCatalogErrorPublished) {
			values[agentModelCatalogErrorKey(this.id)] = status === 'error' && error ? error : null;
			this._modelCatalogErrorPublished = status === 'error' && !!error;
		}
		this._configurationService.publishRootTransientValues?.(values);
	}

	/** Another account's catalog and policy never carry over to the context that replaced it. */
	private _onDidChangeAccountContext(context: CopilotAccountContext): void {
		this._invalidateManagedSettings();
		this._capiModels = [];
		this._utilityModel.set(undefined, undefined);
		this._managedModelPolicy = undefined;
		this._setAutoTierMetadata(undefined);
		this._freeLongContextModels.clear();
		this._publishModels();
		const unlistedStatus = getUnlistedAccountCatalogStatus(context);
		if (unlistedStatus) {
			this._publishModelCatalogStatus(unlistedStatus);
		} else {
			void this._scheduleModelRefresh();
		}
	}

	/**
	 * Re-emit the merged CAPI + BYOK model list to the picker. A fresh array is
	 * allocated each call so the observable always notifies its consumers.
	 */
	private _publishModels(): void {
		const fusion = this._isFusionEnabled();
		const capiModels = this._presentModels(this._capiModels, this._autoTierMetadata, this._managedModelPolicy);
		// CAPI's tiers decide whether this account can run HydraFusion: a HydraFusion tier it can run is also published as
		// a model, so a chat on that model stays on it and is shown as that tier. Without CAPI's tiers, none is offered.
		const hydraFusionModels = this._getUnlistedHydraFusionModels(this._autoTierMetadata);
		this._logAutoPresentation(fusion);
		this._models.set(this._withModelRouterRows([...capiModels, ...hydraFusionModels, ...this._byokModels, ...this._getModelSourceRows(), ...this._getLocalModelRows()].map(model => this._withModelConfigAliases(model))), undefined);
		for (const entry of this._chatEntriesBySdkId.values()) {
			entry.chatSession.refreshModelConfiguration();
		}
	}

	private _presentModels(models: readonly IAgentModelInfo[], autoTierMetadata: CopilotAutoTierMetadata | undefined, policy: Parameters<typeof projectCopilotManagedModelConfiguration>[1] | undefined): IAgentModelInfo[] {
		const fusion = !!autoTierMetadata && offersFusionAutoTier(autoTierMetadata);
		const support = getAutoModeTierSupport(autoTierMetadata);
		return models
			.map(model => policy ? projectCopilotManagedModelConfiguration(model, policy, this._logService) : model)
			// HydraFusion is offered only as a Copilot Fusion tier the service lets the account run, even when the runtime lists it.
			.filter(model => !isCopilotHydraFusionModelId(model.id) || offersRunnableFusionTier(autoTierMetadata, model.id))
			.map(model => isCopilotHydraFusionModelId(model.id) ? { ...model, name: getFusionTierModelName(model.id, autoTierMetadata) } : model)
			.map(model => this._withModelConfigAliases(this._asPresented(model, fusion, support)));
	}

	/**
	 * HydraFusion models the runtime's catalog omits, as the runtime does not list HydraFusion itself: one for each
	 * HydraFusion tier CAPI's tiers let the account run, and none without CAPI's tiers.
	 */
	private _getUnlistedHydraFusionModels(providerTiers: CopilotAutoTierMetadata | undefined, capiModels = this._capiModels, signedIn = !!this._githubCredentials.token): IAgentModelInfo[] {
		const hydraFusionModels: IAgentModelInfo[] = [];
		for (const id of COPILOT_HYDRA_FUSION_MODEL_IDS) {
			if (signedIn && offersRunnableFusionTier(providerTiers, id) && !capiModels.some(model => model.id === id)) {
				hydraFusionModels.push({
					provider: this.id,
					id,
					name: getFusionTierModelName(id, providerTiers),
					supportsVision: true,
					_meta: createPricingMetaFromBilling(undefined, undefined, 'powerful'),
				});
			}
		}
		return hydraFusionModels;
	}

	private _withModelConfigAliases(model: IAgentModelInfo): IAgentModelInfo {
		if (!model.configSchema) {
			return model;
		}
		const properties = { ...model.configSchema.properties };
		for (const [legacyKey, aliasKey] of [[ThinkingLevelConfigKey, CopilotReasoningEffortConfigKey], [AutoTierConfigKey, CopilotAutoTierConfigKey]]) {
			const property = properties[legacyKey];
			if (property) {
				// Only the legacy key supplies defaults, so they cannot shadow an explicit legacy selection.
				properties[aliasKey] = { ...property, default: undefined };
			}
		}
		return { ...model, configSchema: { ...model.configSchema, properties } };
	}

	/** The model as the picker presents it, so per-chat reports offer the same choices as the catalog. */
	private _asPresented(model: IAgentModelInfo, fusion = this._isFusionEnabled(), support = getAdvertisedAutoModeTierSupport()): IAgentModelInfo {
		return fusion ? this._asFusion(model, support) : model;
	}

	/**
	 * Fusion is presented only with CAPI's tiers, so it offers each of them as CAPI names and describes it, unavailable
	 * ones included, and only renames Auto and its tier setting.
	 */
	private _asFusion(model: IAgentModelInfo, support: IAutoModeTierSupport): IAgentModelInfo {
		if (!isAutoModel(model.id)) {
			return model;
		}
		const tier = model.configSchema?.properties[AutoTierConfigKey];
		const configSchema = model.configSchema && tier ? {
			...model.configSchema,
			properties: {
				...model.configSchema.properties,
				// Fusion's tiers read as an effort level, like other models' effort setting.
				[AutoTierConfigKey]: {
					...tier,
					title: localize('copilotAgent.fusionTier.title', "Effort Level"),
					description: localize('copilotAgent.fusionTier.description', "Biases which models Copilot Fusion routes this session to."),
				},
			},
		} : model.configSchema;
		return {
			...model,
			name: localize('copilotAgent.fusionModelName', "Copilot Fusion"),
			configSchema,
			// Fusion's tiers come from CAPI, which offers HydraFusion as a tier of its own when it supports it.
			// Inline chat runs Fusion at a fixed tier when the provider accepts it, so clients hide its effort level there.
			_meta: withAgentModelFusionMeta(model._meta, getInlineChatFusionAutoTier(support)),
		};
	}

	/**
	 * (Re)publish the renderer BYOK models from the bridge registry's serving
	 * window. Triggered when any renderer bridge connects, disconnects, or
	 * reports a model change — the registry owns enumeration (with its own
	 * connect-time retry) and caches the serving window's models, so this is a
	 * cheap synchronous read of that cache.
	 *
	 * Each model is surfaced under the provider-qualified id `vendor/[group/]id` so a
	 * selection round-trips to the per-session provider config synthesized by
	 * `synthesizeByokSessionConfig`.
	 */
	private _refreshByokModels(force = false): void {
		if (this._shutdownPromise) {
			return;
		}
		const rootConfigValue = this._configurationService.getRootValue(platformRootSchema, AgentHostByokModelsEnabledConfigKey);
		if (!force && equals(rootConfigValue, this._lastByokModelsEnabledConfig)) {
			return;
		}
		this._lastByokModelsEnabledConfig = rootConfigValue;
		const { enabled, trace } = resolveByokLmEnablement(rootConfigValue);
		this._logService.trace(`[Copilot] BYOK model publication ${trace}`);
		if (!enabled) {
			this._byokModels = [];
			this._publishModels();
			return;
		}
		this._byokModels = this._byokBridgeRegistry.getModels().map((m): IAgentModelInfo => {
			const byokMeta = createAgentModelByokMeta(m.modelIdentifier);
			const thinkingLevel = this._createThinkingLevelConfigSchemaProperty(m.supportedReasoningEfforts, m.defaultReasoningEffort, m.id);
			return {
				provider: this.id,
				id: getByokLmAgentModelId(m),
				name: m.name ?? m.id,
				maxContextWindow: m.maxContextWindowTokens,
				maxPromptTokens: m.maxPromptTokens,
				maxOutputTokens: m.maxOutputTokens,
				supportsVision: m.supportsVision ?? false,
				...(thinkingLevel ? { configSchema: { type: 'object', properties: { [ThinkingLevelConfigKey]: thinkingLevel } } satisfies ConfigSchema } : {}),
				...(byokMeta && { _meta: byokMeta }),
			};
		});
		this._logService.trace(`[Copilot] Found ${this._byokModels.length} BYOK models${this._byokModels.length ? ': ' + this._byokModels.map(m => m.name).join(', ') : ''}`);
		this._publishModels();
		if (this._byokModels.length) {
			// Sessions launched before these models were reported (notably chats
			// restored during startup) must register them before they can select them.
			this._syncByokModelsOnLiveSessions();
		}
	}

	/**
	 * Brings every live session's BYOK registration up to date. A session still
	 * mid-launch is not in `_chatEntriesBySdkId` yet and is missed here;
	 * `CopilotAgentSession.setModel` syncs again, which covers it.
	 */
	private _syncByokModelsOnLiveSessions(): void {
		for (const entry of this._chatEntriesBySdkId.values()) {
			entry.chatSession.syncByokModels().catch(err =>
				this._logService.warn(`[Copilot:${entry.chatSession.sessionId}] Failed to register BYOK models on live session`, err)
			);
		}
	}

	describeModelSource(source: Pick<IAgentModelSource, 'id' | 'format' | 'definition'>): IAgentModelSourceDescription {
		return describeCopilotModelSource(source);
	}

	setModelSources(sources: readonly IAgentModelSource[]): void {
		const models: ICopilotModelSourceModel[] = [];
		// A registered model router has no models of its own: it joins the router catalog, which lists it.
		this._registeredModelRouters = sources.filter(source => source.format === MODEL_ROUTER_MODEL_SOURCE_FORMAT);
		this._registeredModelRouterSource?.set(this._registeredModelRouters);
		for (const source of sources) {
			if (source.format === MODEL_ROUTER_MODEL_SOURCE_FORMAT) {
				continue;
			}
			try {
				models.push(...getCopilotModelSourceModels(source));
			} catch (error) {
				this._logService.warn(`[Copilot] Model source ${source.id} cannot be served: ${getErrorMessage(error)}`);
			}
		}
		const hadModels = this._modelSourceModels.length > 0;
		this._modelSourceModels = models;
		this._logService.trace(`[Copilot] Serving ${models.length} model(s) of ${sources.length} registered model source(s)`);
		this._publishModels();
		// Live sessions must also stop calling a withdrawn source, and stop sending a revoked credential.
		if (models.length || hadModels) {
			this._syncByokModelsOnLiveSessions();
		}
		this._settleModelSourceIdleWaiters();
	}

	whenModelSourceIdle(id: string, token: CancellationToken): Promise<void> {
		if (token.isCancellationRequested || !this._isModelSourceInUse(id)) {
			return Promise.resolve();
		}
		return new Promise<void>(resolve => {
			const listener = token.onCancellationRequested(() => waiter.resolve());
			const waiter = {
				id,
				resolve: () => {
					listener.dispose();
					this._modelSourceIdleWaiters.delete(waiter);
					resolve();
				},
			};
			this._modelSourceIdleWaiters.add(waiter);
		});
	}

	/**
	 * Whether a running turn or completion uses a model of the model source `id`. A registered model router is
	 * never in use: a turn it routed runs on one of the agent's own models, with the router as it was read.
	 */
	private _isModelSourceInUse(id: string): boolean {
		const models = new Set(this._modelSourceModels.filter(model => model.modelSourceId === id).map(model => model.id));
		return this._completionSessions.usesModel(models) || this._allLiveSessions().some(session => session.hasActiveTurn && session.requestedModelId !== undefined && models.has(session.requestedModelId));
	}

	async completeWithModelSource(model: string, request: IAgentCompletionRequest, token: CancellationToken): Promise<IAgentCompletionResult> {
		const source = this._modelSourceModels.find(candidate => candidate.id === model);
		if (!source?.servable || source.draining) {
			throw new AgentModelSourceUnavailableError(localize('copilot.modelSourceCompletionUnavailable', "The model {0} isn't available.", source?.model.name ?? model));
		}
		const startedAt = Date.now();
		this._logService.trace(`[Copilot] Running a completion on ${model}, a model of a registered model source`);
		return this._completionSessions.completeWithModelSource(model, request, token, () => {
			this._onDidRejectModelSourceCredential.fire({ id: source.modelSourceId, turnStartedAt: startedAt });
		});
	}

	validateModelResponse(request: IAgentModelResponseRequest): void {
		validateCopilotModelResponse(request);
	}

	runModelResponse(request: IAgentModelResponseRequest, credentials: IAgentHostCredentialSource | undefined, onAction: (action: AgentModelResponseOutputAction) => void, token: CancellationToken): Promise<ModelResponseCompletedLifecycleState> {
		let gitHubToken = this._githubCredentials.token;
		if (credentials) {
			const resource = this._gitHubEndpointService.getCopilotResource();
			const credential = credentials.getCredential({ resource: resource.resource, scopes: resource.scopes_supported });
			if (!credential || !isScopedCredentialUsable(credential)) {
				return Promise.reject(new AgentModelResponseError('No usable Copilot credential for this client', 'authentication'));
			}
			gitHubToken = credential.token;
		}
		// As when listing models: an enterprise client runs with its own account.
		return this._completionSessions.runModelResponse(this._getEnterpriseHost() ? undefined : gitHubToken, request, onAction, token);
	}

	completeWithUtilityModel(request: IAgentCompletionRequest, githubToken: string, token: CancellationToken): Promise<IAgentUtilityModelCompletionResult> {
		// As when listing models: an enterprise client authenticates with its own account.
		return this._completionSessions.completeWithUtilityModel(this._getEnterpriseHost() ? undefined : githubToken, request, token);
	}

	private _settleModelSourceIdleWaiters(): void {
		for (const waiter of [...this._modelSourceIdleWaiters]) {
			if (!this._isModelSourceInUse(waiter.id)) {
				waiter.resolve();
			}
		}
	}

	/** Withdraws draining sources from sessions whose turns on them ended, and lets the host remove the sources no turn uses. */
	private _releaseDrainingModelSources(): void {
		if (!this._modelSourceModels.some(model => model.draining)) {
			return;
		}
		this._syncByokModelsOnLiveSessions();
		this._settleModelSourceIdleWaiters();
	}

	/**
	 * The runtime provider and model of a session's selected model when a registered model source serves it, which
	 * replace the session's earlier ones on every sync. A session registers no other source's provider, so it never
	 * holds another source's credential, and the runtime keeps its background model calls when no source is selected.
	 * A draining source's provider stays only while the session runs a turn on it, so that turn finishes.
	 */
	private _getModelSourceSessionConfig(selectedModel: string | undefined, hasActiveTurn: boolean): ILocalModelSessionConfigContribution {
		const model = selectedModel !== undefined ? this._modelSourceModels.find(candidate => candidate.servable && candidate.id === selectedModel && (!candidate.draining || hasActiveTurn)) : undefined;
		return {
			providers: model ? [model.runtimeProvider] : [],
			models: model ? [model.runtimeModel] : [],
		};
	}

	/**
	 * The registered model source's model that `model` is an alias of, such as the
	 * id VS Code's BYOK bridge served it under, with the same configuration; else `model`.
	 */
	private _resolveModelSourceAlias<T extends ModelSelection | undefined>(model: T): T | ModelSelection {
		const source = model && this._modelSourceModels.find(candidate => candidate.servable && !candidate.draining && candidate.model.aliases?.includes(model.id));
		return source ? { ...model, id: source.id } : model;
	}

	/** Model source models serve every connection of the host's owner, including Mission Control ones. */
	private _getPublishedModelSourceModels(): readonly IAgentModelInfo[] {
		return this._models.get().filter(model => model.modelSourceId !== undefined);
	}

	private _getModelSourceRows(): IAgentModelInfo[] {
		// A draining source's models are withdrawn from the catalog; only turns already running on them continue.
		return this._modelSourceModels.filter(candidate => !candidate.draining).map(({ id, modelSourceId, model }): IAgentModelInfo => {
			const thinkingLevel = this._createThinkingLevelConfigSchemaProperty(model.reasoningEfforts, model.defaultReasoningEffort, model.id);
			// The alias is the model's bridge selection id, which is its window language model identifier
			// (`getByokLmAgentModelId`). Clients match the model to the user's BYOK model by it, as they do its bridged copy.
			const byokMeta = createAgentModelByokMeta(model.aliases?.[0]);
			return {
				provider: this.id,
				id,
				name: model.name ?? model.id,
				maxContextWindow: model.maxContextWindowTokens,
				maxPromptTokens: model.maxInputTokens,
				maxOutputTokens: model.maxOutputTokens,
				supportsVision: model.vision ?? false,
				...(thinkingLevel ? { configSchema: { type: 'object', properties: { [ThinkingLevelConfigKey]: thinkingLevel } } satisfies ConfigSchema } : {}),
				modelSourceId,
				...(byokMeta && { _meta: byokMeta }),
			};
		});
	}

	/**
	 * Equal-jitter exponential backoff for model-refresh retries. Doubles the
	 * base delay per attempt (capped at {@link _modelRefreshMaxDelayMs}) and
	 * picks a random point in the upper half of that window, so the returned
	 * delay lands in `[exp/2, exp]`. The jitter avoids synchronized retries
	 * across windows/agents hitting a shared rate limit, while the `exp/2`
	 * floor keeps a minimum spacing between attempts.
	 */
	private _modelRefreshBackoff(attempt: number): number {
		return modelRefreshBackoff(attempt, this._modelRefreshBaseDelayMs, this._modelRefreshMaxDelayMs);
	}

	private _stopClient(): Promise<void> {
		const accountRelease = this._entraAuthentication ? this._accountService.releaseSession() : undefined;
		this._invalidateManagedSettings();
		this._prewarmedSessionMetadata = undefined;
		// Any parked restart is satisfied by this stop: the next `_ensureClient`
		// starts from the current config, so nothing is left to re-apply. Cleared
		// synchronously so a concurrent `_applyPendingClientRestart` bails rather
		// than stopping a client this call is already tearing down.
		this._pendingClientRestartReasons.clear();
		const pendingRestartWaiter = this._pendingClientRestartWaiter;
		this._pendingClientRestartWaiter = undefined;
		if (this._clientStopping) {
			return pendingRestartWaiter
				? this._clientStopping.finally(() => { pendingRestartWaiter.complete(); })
				: this._clientStopping;
		}
		const stopping = (async () => {
			if (accountRelease) {
				await accountRelease.catch(error => this._logService.error('[Copilot] Failed to release account context before stopping runtime', error));
			}
			const clientStarting = this._clientStarting;
			if (clientStarting) {
				try {
					await clientStarting;
				} catch {
					// A failed/stale start owns its own cleanup. Continue so
					// any client it managed to publish is still stopped below.
				}
			}
			const client = this._client;
			this._client = undefined;
			this._clientStartupAuthentication = undefined;
			this._clientStarting = undefined;
			const policySessionRelease = this._customizationInstallations.releasePolicySession(client);
			if (policySessionRelease) {
				await policySessionRelease;
			}
			await client?.stop();
			// The runtime subprocess is now dead, so it is safe to release the BYOK
			// proxy handle: the next session launch mints a fresh nonce. See the
			// ownership invariant on `CopilotSessionLauncher.disposeByokProxyHandle`.
			await this._sessionLauncher.disposeByokProxyHandle();
		})().finally(() => {
			pendingRestartWaiter?.complete();
			if (this._clientStopping === stopping) {
				this._clientStopping = undefined;
			}
		});
		this._clientStopping = stopping;
		return stopping;
	}

	// ---- client lifecycle ---------------------------------------------------

	private async _stopClientAfterStartupTermination(client: CopilotClient, terminalError: Error): Promise<never> {
		try {
			await client.stop();
		} catch (error) {
			this._logService.error(error, '[Copilot] Failed to stop client after startup termination');
		}
		throw terminalError;
	}

	/**
	 * Acquires the SDK client, transparently self-healing a single cold-start
	 * abort caused by a startup-config change (`CopilotClientStartupConfigChangedError`).
	 * That abort is transient: the superseded client was built with now-stale
	 * config and the next start uses the current config, so re-acquiring once
	 * returns a healthy client and no caller ever sees the abort.
	 *
	 * The re-acquire is bounded by {@link MAX_STARTUP_CONFIG_RETRIES}. All
	 * concurrent callers share one acquire-and-retry sequence via
	 * `_ensureClientHealing`, so the retry budget is global rather than per
	 * caller (a late caller cannot reset the budget and drive unbounded starts).
	 * The per-attempt coalescing in `_ensureClientOnce` (via `_clientStarting`) is
	 * unchanged.
	 */
	private _ensureClient(): Promise<CopilotClient> {
		if (this._ensureClientHealing) {
			return this._ensureClientHealing;
		}
		const healing = (async () => {
			try {
				return await this._startClientWithConfigRetry();
			} finally {
				// Clear the shared handle from inside the sequence so it is gone
				// before this promise settles for any awaiting caller. Clearing it
				// from a trailing `.finally()` on a separate chain would run one
				// microtask too late: a caller resuming on success could re-enter
				// `_ensureClient` (e.g. after `_stopClient()`) and be handed this
				// fulfilled handle for an already-stopped client. Only one healing
				// sequence is ever in flight — `_ensureClient` starts one only when
				// the field is empty, and this is the only site that clears it — so
				// this always owns the field here.
				this._ensureClientHealing = undefined;
			}
		})();
		this._ensureClientHealing = healing;
		return healing;
	}

	private async _startClientWithConfigRetry(scoped?: ScopedCopilotClientOptions): Promise<CopilotClient> {
		for (let retries = 0; ; retries++) {
			try {
				return await this._ensureClientOnce(scoped);
			} catch (error) {
				if (retries >= MAX_STARTUP_CONFIG_RETRIES || this._shutdownPromise || !(error instanceof CopilotClientStartupConfigChangedError)) {
					throw error;
				}
				this._logService.info(`[Copilot] Startup config changed while the ${scoped?.kind ?? 'legacy'} client was starting; re-acquiring the client with the current config`);
			}
		}
	}

	private async _ensureClientOnce(scoped?: ScopedCopilotClientOptions): Promise<CopilotClient> {
		if (this._shutdownPromise) {
			throw new CancellationError();
		}
		const scopedCredential = scopedClientCredential(scoped);
		if (scopedCredential && (!isScopedCredentialUsable(scopedCredential) || scopedCredential.resource !== this._gitHubEndpointService.getCopilotResource().resource)) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The scoped Copilot credential no longer matches the runtime endpoint');
		}
		while (!scoped && this._clientStopping) {
			await this._clientStopping;
			if (this._shutdownPromise) {
				throw new CancellationError();
			}
		}
		if (!scoped && this._client) {
			return this._client;
		}
		if (!scoped && this._clientStarting) {
			return this._clientStarting;
		}
		if (!this._proxyRefresh) {
			this._refreshProxy();
		}
		// Snapshot the startup config so we can detect a change that lands while the
		// client is still starting and abort the stale start (the values are baked
		// into the client options / subprocess env below).
		const startupConfig = this._readClientStartupConfig();
		const attemptNumber = scoped?.kind === 'storage' ? 0 : ++this._clientStartupAttemptCount;
		const startupStopWatch = StopWatch.create();
		const startClient = async (computerUseRestarted = false): Promise<CopilotClient> => {
			this._logService.info('[Copilot] Starting CopilotClient...');
			await this._proxyResolver.loadClientCertificates();

			// Build a clean env for the CLI subprocess, stripping Electron/VS Code vars
			// that can interfere with the Node.js process the SDK spawns.
			const appliedProxy = this._readCopilotProxyState();
			const env = this._createCopilotCliEnvironment(startupConfig.skillCharBudget, scoped !== undefined, appliedProxy, startupConfig.executionSubagent, startupConfig.executionSubagentModel);
			if (appliedProxy.certificates.length) {
				try {
					const path = await writeUserDataCertificatesFile(await this._proxyResolver.loadCertificates(), this._environmentService.userDataPath, this._logService);
					if (path) {
						env['NODE_EXTRA_CA_CERTS'] = path;
					}
				} catch {
					this._logService.warn('[Copilot] Failed to configure client CA certificates; starting without them.');
				}
			}
			env['COPILOT_HOME'] = this._copilotHomeService.home.fsPath;
			// Family aliases are host-side (prompt and tool-profile routing) and
			// deliberately never reach the runtime; an ambient value here would
			// re-introduce a process-wide alias for every session behind its back.
			delete env['COPILOT_MODEL_FAMILY'];
			setCopilotBuiltinGitHubMcpEnvironment(env, startupConfig.githubMcpServer);
			// On Linux the MXC bubblewrap sandbox backend does not forward a PTY into
			// the container, so the CLI's default PTY-backed interactive shell can
			// never start bash under the sandbox: the inner shell sees a non-tty
			// stdin, runs non-interactively, reads EOF and exits immediately, which
			// surfaces as "Failed to start bash process". Force the CLI's pipe-based
			// spawn shell backend (`SHELL_SPAWN_BACKEND`), which runs each command as
			// a one-shot child process and works correctly under bubblewrap. The CLI
			// already force-enables this on Alpine/musl; glibc Linux needs it too for
			// sandboxed shells. This becomes a no-op once the bundled CLI defaults the
			// spawn backend on for all of Linux.
			if (process.platform === 'linux') {
				addCopilotFeatureFlag(env, 'SHELL_SPAWN_BACKEND');
			}

			// Auto's tiers, including Fusion's, come from the service. This also moves the runtime's whole model catalog to CAPI `/meta`.
			addCopilotFeatureFlag(env, DynamicAutoTiersFeatureFlag);
			if (startupConfig.decisionsApi) {
				addCopilotFeatureFlag(env, DecisionsApiFeatureFlag);
				this._logService.info(`[Copilot] Enabled runtime feature flag ${DecisionsApiFeatureFlag}`);
			}
			this._logService.info(`[Copilot] Enabled runtime feature flag ${DynamicAutoTiersFeatureFlag}`);

			deleteEnvironmentVariable(env, 'COPILOT_CLI_POLICY_HELPER');
			if (startupConfig.policyHelper) {
				addCopilotFeatureFlag(env, 'POLICY_HELPER');
				env['COPILOT_CLI_POLICY_HELPER'] = startupConfig.policyHelper;
			}
			deleteEnvironmentVariable(env, 'COPILOT_CLI_POLICY_HELPER_FAILURE_MODE');
			if (startupConfig.policyHelperFailureMode) {
				env.COPILOT_CLI_POLICY_HELPER_FAILURE_MODE = startupConfig.policyHelperFailureMode;
			}

			// Identify VS Code's agent host traffic in CAPI
			env['GITHUB_COPILOT_INTEGRATION_ID'] = COPILOT_INTEGRATION_ID;
			this._logService.info(`[Copilot] Set CLI env: GITHUB_COPILOT_INTEGRATION_ID=${COPILOT_INTEGRATION_ID}`);

			// Point the Copilot CLI at a configured GitHub Enterprise host for its
			// authentication and CAPI endpoint discovery. `COPILOT_GH_HOST` is
			// Copilot-CLI-specific (it does not affect the `gh` CLI). Unset for
			// github.com so the CLI uses its default host.
			const enterpriseHost = startupConfig.enterpriseHost ?? (scoped ? 'github.com' : undefined);
			if (enterpriseHost) {
				env['COPILOT_GH_HOST'] = enterpriseHost;
				this._logService.info(`[Copilot] Set CLI env: COPILOT_GH_HOST=${enterpriseHost}`);
			}

			// Enable the rubber duck critic subagent in the CLI when the agent host
			// config opts in. `RUBBER_DUCK_AGENT` is the SDK's required interface for
			// gating this experimental feature
			if (startupConfig.rubberDuck) {
				env['RUBBER_DUCK_AGENT'] = 'true';
			} else {
				delete env['RUBBER_DUCK_AGENT'];
			}

			// Let the SDK's TGREP feature flag select indexed search for eligible repositories, unless the user opted out.
			setCopilotIndexedSearchEnvironment(env, startupConfig.indexedSearch);
			this._logService.info(startupConfig.indexedSearch
				? '[Copilot] Enabled repository-size-gated tgrep indexed search'
				: '[Copilot] Disabled tgrep indexed search');

			// Keep the SDK wrapper and native module paired within the bundled platform
			// package. Only the runtime executable can be explicitly overridden.
			const nodeModulesUri = getAppNodeModulesUri();
			const runtimePaths = resolveCopilotRuntimePaths(nodeModulesUri);
			// Resolve startup assets concurrently, sharing the runtime lookup with Browser Use.
			const [{ runtimePath: bundledRuntimePath, extensionBootstrapPath, extensionSdkPath }, resolvedRgDiskPath, telemetry, nativeTelemetry, computerUsePluginPath, browserUsePluginPath] = await Promise.all([
				runtimePaths,
				rgDiskPath(),
				this._otelService.getSdkTelemetryConfig(),
				this._otelService.getNativeSdkTelemetryConfig(),
				!scoped && startupConfig.computerUse ? this._resolveComputerUsePlugin() : undefined,
				!scoped && startupConfig.browserUse ? this._resolveBrowserUsePlugin(runtimePaths) : undefined,
				startupConfig.runtimePath ? validateCopilotRuntimePath(startupConfig.runtimePath) : undefined,
			]);
			let runtimePath = bundledRuntimePath;
			if (startupConfig.runtimePath) {
				runtimePath = startupConfig.runtimePath;
				this._logService.info(`[Copilot] Using configured runtime path: ${runtimePath}`);
			} else {
				this._logService.info(`[Copilot] Using bundled runtime path: ${runtimePath}`);
			}

			const builtinPluginDirectories: string[] = [];
			if (computerUsePluginPath) {
				builtinPluginDirectories.push(computerUsePluginPath);
			}
			if (browserUsePluginPath) {
				builtinPluginDirectories.push(browserUsePluginPath);
			}

			// The request handler can only be set when the client starts (the runtime
			// rejects a provider change once a session exists).
			const localModelRequestHandler = scoped?.kind === 'storage' ? undefined : this._applyLocalModelSelection(startupConfig)?.requestHandler;
			setLocalModelRequestHandlerEnvironment(env, !!localModelRequestHandler);

			// Add VS Code's built-in ripgrep to PATH so the CLI subprocess can find it.
			const rgDir = dirname(resolvedRgDiskPath);
			// On Windows the env key is typically "Path" (not "PATH"). Since we copied
			// process.env into a plain (case-sensitive) object, we must find the actual key.
			const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
			const currentPath = env[pathKey];
			env[pathKey] = currentPath ? `${currentPath}${delimiter}${rgDir}` : rgDir;
			addCopilotSandboxPath(env);
			if (nativeTelemetry) {
				env['OTEL_SERVICE_NAME'] = 'github-copilot';
				env['OTEL_RESOURCE_ATTRIBUTES'] = Object.entries(nativeTelemetry.resourceAttributes).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join(',');
			}
			if (nativeTelemetry?.traces) {
				env['OTEL_EXPORTER_OTLP_TRACES_ENDPOINT'] = nativeTelemetry.traces.endpoint;
				env['OTEL_EXPORTER_OTLP_TRACES_PROTOCOL'] = nativeTelemetry.traces.protocol;
			}
			if (nativeTelemetry?.external) {
				env['OTEL_EXPORTER_OTLP_METRICS_ENDPOINT'] = resolveCopilotOtlpMetricsEndpoint(nativeTelemetry.external.endpoint, nativeTelemetry.external.protocol);
				env['OTEL_EXPORTER_OTLP_METRICS_PROTOCOL'] = nativeTelemetry.external.protocol;
			} else if (nativeTelemetry) {
				env['OTEL_METRICS_EXPORTER'] = 'none';
			}
			if (telemetry?.filePath === '') {
				deleteEnvironmentVariable(env, 'COPILOT_OTEL_FILE_EXPORTER_PATH');
			}
			const copilotSdkLogLevelAtStartup = this._resolveCopilotSdkLogLevel(startupConfig.copilotSdkLogLevel);
			const gitHubToken = scoped ? scopedCredential?.token
				: startupConfig.enterpriseHost && !isMicrosoftCopilotAccountContext(this._accountService.state.get()) ? this._githubCredentials.token : undefined;
			let telemetryCredentials: { readonly token: string | undefined } = this._githubCredentials;
			if (scopedCredential) {
				telemetryCredentials = CopilotGitHubSessionCredentials.fromCredential(scopedCredential);
				env['GITHUB_COPILOT_GITHUB_TOKEN'] = scopedCredential.token;
				if (startupConfig.enterpriseHost) {
					env['GH_ENTERPRISE_TOKEN'] = scopedCredential.token;
				}
			} else if (scoped?.kind === 'storage') {
				telemetryCredentials = { token: undefined };
			}

			const clientOptions: CopilotClientOptions = {
				// The runtime resolves proxies and looks up Kerberos tickets and proxy credentials through this agent host,
				// which answers from VS Code's proxy configuration, a client sharing its network or this machine, as an
				// extension host uses VS Code's proxy configuration. The runtime process belongs to this agent host, so its
				// shared background traffic uses them too.
				network: this._createRuntimeNetworkConfig(),
				mode: scoped?.kind === 'storage' ? 'empty' : 'coding-agent',
				github: {
					useLoggedInUser: false,
					token: gitHubToken,
					// A GitHub sign-in the runtime manages, such as exchanging a Microsoft Entra token, uses this app instead of its built-in one.
					clientId: copilotGitHubClientId,
					// Correlation can depend on a later SDK event, so never block the callback on routing.
					onTelemetry: notification => { void this._routeGitHubTelemetry(notification, telemetryCredentials).catch(err => this._logService.trace(`[Copilot] GitHub telemetry routing failed: ${err instanceof Error ? err.message : String(err)}`)); },
				},
				...(!scoped && this._accountService.authenticationOptions ? { entra: this._accountService.authenticationOptions } : {}),
				...(scoped?.kind === 'virtual' ? { sessionFs: createCopilotVirtualSessionFsConfig(scoped.workspace, COPILOT_VIRTUAL_SESSION_STATE_PATH) } : {}),
				runtime: RuntimeConnection.forSpawnedStdio({
					path: runtimePath,
					env,
					...(scoped ? { baseDirectory: env['COPILOT_HOME'] } : {}),
				}),
				clientInfo: {
					applicationName: 'vscode-agent-host',
					applicationVersion: this._productService.version,
				},
				observability: {
					telemetry,
					logLevel: copilotSdkLogLevelAtStartup,
					onGetTraceContext: () => this._otelService.getCurrentTraceContext() ?? {},
				},
				installations: { confirmationHandler: this._customizationInstallations.confirmationHandler },
				...(builtinPluginDirectories.length ? { plugins: { builtinDirectories: builtinPluginDirectories } } : {}),
				...(extensionBootstrapPath && extensionSdkPath ? {
					extensions: {
						launchProvider: {
							resolve: request => this._resolveExtensionLaunch(request.id, request.modulePath, request.source, extensionBootstrapPath),
						},
					},
				} : {}),
				...(localModelRequestHandler ? { models: { requestHandler: localModelRequestHandler } } : {}),
			};
			const client = this._createCopilotClient(clientOptions);
			try {
				await client.start();
			} catch (error) {
				if (scoped) {
					await client.stop().catch(stopError => this._logService.error(stopError, '[Copilot] Failed to stop client after startup failure'));
				}
				throw error;
			}
			if (this._shutdownPromise) {
				return this._stopClientAfterStartupTermination(client, new CancellationError());
			}
			const currentConfig = this._readClientStartupConfig();
			if (!currentConfig.equals(startupConfig) || scoped && !equals(appliedProxy, this._readCopilotProxyState())) {
				return this._stopClientAfterStartupTermination(client, new CopilotClientStartupConfigChangedError());
			}
			// The plugin landed while this client started without it. Start again before any caller gets
			// this client. That happens once per install, so it stays out of the startup config retry budget.
			if (!scoped && !computerUseRestarted && startupConfig.computerUse && !computerUsePluginPath && this._computerUsePlugin?.installedPath) {
				this._logService.info('[Copilot] Computer Use plugin installed while the client was starting, starting it again');
				await client.stop().catch(error => this._logService.error(error, '[Copilot] Failed to stop the client started without Computer Use'));
				return startClient(true);
			}
			this._logService.info('[Copilot] CopilotClient started successfully');
			if (extensionSdkPath) {
				this._extensionSdkPathByClient.set(client, extensionSdkPath);
			}
			if (scoped) {
				this._scopedClientStartup.set(client, { config: startupConfig, proxy: appliedProxy });
				return client;
			}
			this._appliedProxyState = appliedProxy;
			this._client = client;
			this._builtinPluginDirectories = builtinPluginDirectories.map(directory => URI.file(directory));
			this._clientGeneration++;
			this._invalidateManagedSettings();
			this._clientStartupAuthentication = { enterpriseHost: startupConfig.enterpriseHost, token: gitHubToken };
			this._clientStarting = undefined;
			void this._refreshDisconnectedApprovalModes(client, this._clientGeneration);
			void this._computerUseAvailability.refresh({ policy: true });
			// Starting the client cleared the cached harness policy; keep the advertised agents current once policy is in use.
			if (this._harnessPolicyRequested) {
				this._refreshHarnessPolicy();
			}
			// Lets sessions that have not started yet tell the runtime's GitHub MCP server from a user-configured one.
			this._readUserMcpServers(client).catch(error => this._logService.trace('[Copilot] Failed to read the user MCP configuration', error));
			return client;
		};
		const clientStarting = (async () => {
			let outcome: 'success' | 'failure' | 'cancelled' = 'failure';
			let startupError: unknown;
			try {
				const client = await startClient();
				outcome = 'success';
				return client;
			} catch (error) {
				startupError = error;
				outcome = error instanceof CancellationError ? 'cancelled' : 'failure';
				throw error;
			} finally {
				if (scoped?.kind !== 'storage') {
					reportCopilotClientStartup(this._telemetryService, {
						outcome,
						durationMs: startupStopWatch.elapsed(),
						attemptNumber,
					}, startupError);
				}
			}
		})();
		if (!scoped) {
			this._clientStarting = clientStarting;
			void clientStarting.catch(() => {
				this._clientStarting = undefined;
			});
		}
		return clientStarting;
	}

	// ---- session management -------------------------------------------------

	private _createThinkingLevelConfigSchemaProperty(reasoningEfforts: readonly string[] | undefined, defaultReasoningEffort: string | undefined, modelId: string | undefined): ConfigPropertySchema | undefined {
		// Only advertise efforts the Copilot launcher actually accepts, otherwise the picker would
		// surface a level that is silently dropped when the session is launched.
		const supportedReasoningEfforts = reasoningEfforts?.filter(isCopilotReasoningEffort);
		if (!supportedReasoningEfforts?.length) {
			return undefined;
		}

		return {
			type: 'string',
			title: localize('copilot.modelThinkingLevel.title', "Effort Level"),
			description: localize('copilot.modelThinkingLevel.description', "Controls how much reasoning effort the model uses."),
			default: resolveDefaultReasoningEffort(supportedReasoningEfforts, defaultReasoningEffort, modelId),
			enum: [...supportedReasoningEfforts],
			enumLabels: supportedReasoningEfforts.map(getReasoningEffortLabel),
			enumDescriptions: supportedReasoningEfforts.map(value => getReasoningEffortDescription(value) ?? ''),
		};
	}

	/**
	 * The model's long-context window (in tokens): the largest size offered by its "Context Size" picker
	 * (the max numeric value in the synthesized `contextSize` {@link ConfigPropertySchema.enum}). Used by
	 * {@link getCopilotContextTier} to decide whether a numeric selection opts into `long_context`.
	 * Returns `undefined` when the model exposes no such picker (or the model list isn't loaded yet),
	 * leaving the SDK on its default tier.
	 */
	private _longContextWindowFor(modelId: string | undefined, models = this._models.get()): number | undefined {
		const windows = this._contextSizeWindows(modelId, models);
		return windows ? Math.max(...windows) : undefined;
	}

	/** The token counts the model's "Context Size" picker offers, or `undefined` when it offers none. */
	private _contextSizeWindows(modelId: string | undefined, models = this._models.get()): readonly number[] | undefined {
		if (!modelId) {
			return undefined;
		}
		const windows = models.find(m => m.id === modelId)?.configSchema?.properties?.[ContextSizeConfigKey]?.enum;
		const numericWindows = windows?.filter((w): w is number => typeof w === 'number');
		return numericWindows && numericWindows.length > 0 ? numericWindows : undefined;
	}

	/**
	 * Whether the model has a larger long-context window at no additional cost. When true, a session
	 * with no explicit selection defaults to `long_context` while the picker still offers both sizes.
	 */
	private _isFreeLongContext(modelId: string | undefined, models = this._freeLongContextModels): boolean {
		return !!modelId && models.has(modelId);
	}

	private _getScopedModelCatalog(source: IAgentHostCredentialSource | undefined): ICopilotModelCatalog | undefined {
		if (!source) {
			return undefined;
		}
		const entry = this._scopedModelCatalogs.get(source);
		const credential = source.getCredential({ resource: this._gitHubEndpointService.getCopilotResource().resource });
		return credential && entry?.credentials.isCurrentCredential(credential) ? entry.catalog : undefined;
	}

	/**
	 * Synthesizes the Auto model's routing-profile picker, surfaced as the "Optimize for" button, from the provider's
	 * tiers. Without them, Auto has no picker and the runtime routes with its default tier.
	 */
	private _createAutoTierConfigSchemaProperty(modelId: string, metadata: CopilotAutoTierMetadata | undefined): ConfigPropertySchema | undefined {
		if (!isAutoModel(modelId) || !metadata) {
			return undefined;
		}
		// Unavailable tiers reach the picker through `_meta`.
		const pickerTiers = getPickerAutoTiers(metadata);
		if (!pickerTiers.length) {
			return undefined;
		}
		const tiers = pickerTiers.filter(tier => tier.status.enabled);
		const ids = tiers.map(tier => tier.id);
		return {
			type: 'string',
			title: localize('copilot.modelAutoTier.title', "Optimize for"),
			description: localize('copilot.modelAutoTier.description', "Biases which models Auto routes this session to."),
			...(ids.length ? { default: ids.includes(metadata.defaultTier) ? metadata.defaultTier : ids[0] } : {}),
			enum: ids,
			// The provider's tiers are shown with its names and descriptions, and local names only for tiers it leaves unnamed.
			enumLabels: tiers.map(tier => getProviderAutoTierLabel(tier)),
			// The service's JSON can omit a description, which would reach the picker as null.
			enumDescriptions: tiers.map(tier => tier.description ?? ''),
		};
	}

	/** Call only with the metadata of the catalog being published, so validation matches the picker. */
	private _setAutoTierMetadata(metadata: CopilotAutoTierMetadata | undefined): void {
		if (this._autoTierMetadataPublished && metadata === this._autoTierMetadata) {
			return;
		}
		this._autoTierMetadataPublished = true;
		this._autoTierMetadata = metadata;
		this._applyAdvertisedAutoModeTiers();
		if (metadata) {
			this._logService.info(`[Copilot] Provider Auto tiers: default '${metadata.defaultTier}'; ${metadata.tiers.map(tier => `${tier.id} (${tier.type}${tier.status.enabled ? '' : ', disabled'})`).join(', ')}`);
		} else {
			this._logService.info('[Copilot] No provider Auto tier metadata; Auto has no tiers');
		}
	}

	/** Logs why the picker shows Fusion, Auto with CAPI's tiers, or Auto without tiers. */
	private _logAutoPresentation(fusion: boolean): void {
		const metadata = this._autoTierMetadata;
		const fusionTiers = metadata?.tiers.filter(tier => tier.type === 'fusion').map(tier => `${tier.id}=${tier.status.enabled ? 'enabled' : `disabled${tier.status.message ? ` (${tier.status.message})` : ''}`}`).join(', ') || 'none';
		const presentation = fusion
			? `Fusion: CAPI offers a Fusion tier [${fusionTiers}]`
			: metadata
				? `Auto with CAPI's tiers, no Fusion: CAPI offers no Fusion tier [${fusionTiers}]`
				: 'Auto without tiers (fallback): CAPI provided no Auto tiers';
		if (presentation !== this._loggedAutoPresentation) {
			this._loggedAutoPresentation = presentation;
			this._logService.info(`[Copilot] Auto presentation: ${presentation}`);
		}
	}

	/**
	 * Another account's catalog decides its tiers, so until it is published a requested tier is left to the runtime. The
	 * picker keeps presenting the last catalog's tiers meanwhile.
	 */
	private _forgetAdvertisedAutoTiers(): void {
		this._autoTierMetadataPublished = false;
		setAdvertisedAutoModeTiers(undefined);
	}

	private _applyAdvertisedAutoModeTiers(): void {
		const support = getAutoModeTierSupport(this._autoTierMetadata);
		setAdvertisedAutoModeTiers(support.tiers, support.fusion);
	}

	private _createModelPickerMeta(modelInfo: CopilotModelInfo, billing: ICAPIModelBilling | undefined, autoTierMetadata: CopilotAutoTierMetadata | undefined, promotions: readonly IAgentModelAutoTierPromotion[]): Record<string, unknown> | undefined {
		const pricing = createPricingMetaFromBilling(billing, modelInfo.modelPickerPriceCategory, modelInfo.modelPickerCategory);
		const isAuto = isAutoModel(modelInfo.id);
		const notices = isAuto ? undefined : createAgentModelNoticesMeta(modelInfo);
		const meta = withAgentModelExperimentalMeta(pricing || notices ? { ...pricing, ...notices } : undefined, modelInfo.vendor);
		return isAuto ? this._withAutoTiersMeta(meta, autoTierMetadata, promotions) : meta;
	}

	private _withAutoTiersMeta(meta: Record<string, unknown> | undefined, autoTierMetadata: CopilotAutoTierMetadata | undefined, promotions: readonly IAgentModelAutoTierPromotion[]): Record<string, unknown> | undefined {
		if (!autoTierMetadata) {
			return meta;
		}
		meta = withAgentModelAutoTierPromotionsMeta(meta, promotions);
		const tiers = getPickerAutoTiers(autoTierMetadata);
		return withAgentModelAutoTiersMeta(meta, {
			tiers: tiers.map(tier => ({
				id: tier.id,
				label: getProviderAutoTierLabel(tier),
				enabled: tier.status.enabled,
				...(!tier.status.enabled && tier.status.message ? { message: tier.status.message } : {}),
				...(tier.fusionTier ? { fusionTier: tier.fusionTier } : {}),
			})),
		});
	}

	private _createModelConfigSchema(m: CopilotModelInfo, billing: ICAPIModelBilling | undefined, autoTierMetadata: CopilotAutoTierMetadata | undefined): ConfigSchema | undefined {
		const properties: ConfigSchema['properties'] = {};
		const thinkingLevel = this._createThinkingLevelConfigSchemaProperty(m.supportedReasoningEfforts, undefined, m.id);
		if (thinkingLevel) {
			properties[ThinkingLevelConfigKey] = thinkingLevel;
		}
		const contextSize = createContextSizeConfigSchemaProperty(billing);
		if (contextSize) {
			properties[ContextSizeConfigKey] = contextSize;
		}
		const autoTier = this._createAutoTierConfigSchemaProperty(m.id, autoTierMetadata);
		if (autoTier) {
			properties[AutoTierConfigKey] = autoTier;
		}
		if (Object.keys(properties).length === 0) {
			return undefined;
		}
		return { type: 'object', properties };
	}

	private _serializeModelSelection(model: ModelSelection): string {
		return JSON.stringify(model);
	}

	private _parseModelSelection(raw: string | undefined): ModelSelection | undefined {
		if (!raw) {
			return undefined;
		}

		try {
			const value: ISerializedModelSelection | string | number | boolean | null = JSON.parse(raw);
			if (value && typeof value === 'object' && typeof value.id === 'string') {
				const modelSelection: ModelSelection = { id: value.id };
				if (value.config && typeof value.config === 'object') {
					const config: Record<string, string> = {};
					for (const [key, configValue] of Object.entries(value.config)) {
						if (typeof configValue === 'string') {
							config[key] = configValue;
						}
					}
					if (Object.keys(config).length > 0) {
						modelSelection.config = config;
					}
				}
				return modelSelection;
			}
		} catch {
			// Older session metadata stored the raw model id as a plain string.
		}

		return { id: raw };
	}

	private _serializeAgentSelection(agent: AgentSelection): string {
		return JSON.stringify({ uri: agent.uri });
	}

	private _parseAgentSelection(raw: string | undefined): AgentSelection | undefined {
		if (!raw) {
			return undefined;
		}
		try {
			const value: unknown = JSON.parse(raw);
			if (value && typeof value === 'object' && typeof (value as AgentSelection).uri === 'string') {
				return { uri: (value as AgentSelection).uri };
			}
		} catch {
			// Bad / stale metadata — treat as unset.
		}
		return undefined;
	}

	/** Resolves a selection's SDK-facing name from the built-in registry or applied customizations. */
	private _resolveAgentName(snapshot: IActiveClientSnapshot, agent: AgentSelection): string | undefined {
		return this._resolveAgentSelection(snapshot, agent)?.name;
	}

	private _resolveAgentSelection(snapshot: IActiveClientSnapshot, agent: AgentSelection, restoreLegacyFlatSelection = false): { agent: AgentSelection; name: string } | undefined {
		const builtinName = COPILOT_BUILTIN_AGENT_NAMES_BY_URI.get(getComparisonKey(URI.parse(agent.uri)));
		if (builtinName) {
			return { agent, name: builtinName };
		}
		const resolved = getCopilotAgentSelection(snapshot, agent.uri, restoreLegacyFlatSelection);
		return resolved ? { agent: { uri: resolved.uri }, name: resolved.name } : undefined;
	}

	private _updateRestoredAgentBacking(chat: URI, sdkSessionId: string, previous: AgentSelection, agent: AgentSelection): void {
		const current = this._chatBackings.get(chat.toString());
		if (!current?.agent || current.sdkSessionId !== sdkSessionId
			|| !isEqual(URI.parse(current.agent.uri), URI.parse(previous.uri))
			|| isEqual(URI.parse(current.agent.uri), URI.parse(agent.uri))) {
			return;
		}
		const updated: IPersistedChat = { ...current, agent };
		this._chatBackings.set(chat.toString(), updated);
		this._onDidChangeChatData.fire({ chat, providerData: encodeProviderData(updated) });
	}

	/** The inverse of {@link _resolveAgentName}: the selection for an SDK-facing name, when this host offers that agent. */
	private _findAgentSelectionByName(snapshot: IActiveClientSnapshot | undefined, name: string): AgentSelection | undefined {
		for (const plugin of snapshot?.plugins ?? []) {
			const found = plugin.agents.find(a => a.name === name);
			if (found) {
				return { uri: found.uri.toString() };
			}
		}
		const builtin = COPILOT_BUILTIN_AGENTS.find(agent => agent.name === name);
		return builtin ? { uri: getCopilotBuiltinAgentUri(builtin).toString() } : undefined;
	}

	async listChatsToMigrate(): Promise<IAgentListedChat[] | undefined> {
		const sessions = await this._listSdkSessions('chats to migrate', client => client.listSessions());
		if (!sessions) {
			return undefined;
		}
		const projectLimiter = new Limiter<IAgentSessionProjectInfo | undefined>(4);
		const metadataLimiter = new Limiter<IAgentListedChat | undefined>(4);
		const projectByContext = new Map<string, Promise<IAgentSessionProjectInfo | undefined>>();
		const mapped = await Promise.all(sessions.map(s => metadataLimiter.queue(async () => {
			const session = AgentSession.uri(this.id, s.sessionId);
			// A legacy SDK session records no default chat.
			const chat = URI.parse(deriveLegacyDefaultChat(session));
			const metadata = await this._readStoredSessionMetadata(sessionMetadataScope(session));
			if (!metadata || !(
				metadata.model !== undefined
				|| metadata.agent !== undefined
				|| metadata.workingDirectory !== undefined
				|| metadata.workingDirectories !== undefined
				|| metadata.customizationDirectory !== undefined
				|| metadata.project !== undefined
				|| metadata.resolved
				|| metadata.workspaceless !== undefined
			)) {
				return undefined;
			}
			if (!metadata.workingDirectory && await this._isExtensionHostCliSession(s.sessionId)) {
				return undefined;
			}
			let { project, resolved } = metadata;
			if (!resolved) {
				project = await this._resolveSessionProject(s.context, projectLimiter, projectByContext);
				this._storeSessionProjectResolution(sessionMetadataScope(session), project).catch(error => this._logService.warn(`[Copilot] Failed to persist project resolution for ${session.toString()}: ${error}`));
			}
			const workingDirectories = metadata.workingDirectories ?? (typeof s.context?.workingDirectory === 'string' ? [URI.file(s.context.workingDirectory)] : undefined);
			const result: IAgentListedChat = {
				session,
				chat,
				startTime: s.startTime.getTime(),
				modifiedTime: s.modifiedTime.getTime(),
				project,
				summary: s.summary,
				workingDirectories,
			};
			return result;
		})));
		const result = mapped.filter((s): s is IAgentListedChat => s !== undefined);
		this._logService.info(`[Copilot] Found ${result.length} legacy sessions`);
		return result;
	}

	async collectDebugLogs(session: URI | undefined, outputDirectory: URI, chat?: URI): Promise<boolean> {
		const providerLogsIncluded = await this._collectProviderDebugLogs(session, outputDirectory, chat);
		let indexedSearchIncluded = false;
		try {
			indexedSearchIncluded = await collectIndexedSearchDiagnostics(this._getCopilotCacheHome(), outputDirectory.fsPath);
		} catch (error) {
			this._logService.warn(`[Copilot] Failed to collect indexed search diagnostics: ${getErrorMessage(error)}`);
		}
		return providerLogsIncluded || indexedSearchIncluded;
	}

	/** The runtime's `COPILOT_CACHE_HOME`, which holds the indexed-search (tgrep) state. */
	protected _getCopilotCacheHome(): string {
		return resolveCopilotCacheHome(process.env, process.platform, os.homedir());
	}

	private async _collectProviderDebugLogs(session: URI | undefined, outputDirectory: URI, chat?: URI): Promise<boolean> {
		const sessionTarget = chat ? this._findChatByUri(chat) : session ? this._findSessionChat(session) : undefined;
		if (sessionTarget) {
			return sessionTarget.collectDebugLogs(outputDirectory, true);
		}

		const stateFile = session ? await this.getSessionStateFile(session, chat) : undefined;
		let providerLogsIncluded = false;
		if (stateFile) {
			await this._fileService.copy(stateFile, resourceJoinPath(outputDirectory, 'events.jsonl'));
			providerLogsIncluded = true;
		}

		// Use an unrelated live SDK session only as the process-log gateway.
		const processLogsTarget = this._allLiveSessions()[0];
		if (!processLogsTarget) {
			return providerLogsIncluded;
		}
		return await processLogsTarget.collectDebugLogs(outputDirectory, false) || providerLogsIncluded;
	}

	async getSessionStateFile(session: URI, chat?: URI): Promise<URI | undefined> {
		const sdkConversationId = chat && !this._isSessionBackedChat(chat, session)
			? this._findChatByUri(chat)?.sessionId ?? this._chatBackings.get(chat.toString())?.sdkSessionId
			: this._sdkConversationId(session);
		if (!sdkConversationId) {
			return undefined;
		}
		const resource = resourceJoinPath(this._copilotHomeService.home, 'session-state', sdkConversationId, 'events.jsonl');
		return await this._fileService.exists(resource) ? resource : undefined;
	}

	getSessionPlanFile(session: URI, chat: URI): URI | undefined {
		const sdkConversationId = !this._isSessionBackedChat(chat, session)
			? this._findChatByUri(chat)?.sessionId ?? this._chatBackings.get(chat.toString())?.sdkSessionId
			: this._sdkConversationId(session);
		if (!sdkConversationId || sdkConversationId === '.' || sdkConversationId === '..' || /[/\\:]/.test(sdkConversationId)) {
			return undefined;
		}
		return resourceJoinPath(this._copilotHomeService.home, 'session-state', sdkConversationId, 'plan.md');
	}

	async *readChatSessionEvents(chat: URI, context: IAgentChatContext, token: CancellationToken, afterEventId?: string, onDidReadEventId?: (id: string) => void): AsyncIterable<IAgentChatSessionEvent> {
		const resource = await this.getSessionStateFile(context.owner.get(), chat);
		if (resource) {
			yield* readCopilotSessionMetadataEvents(chat, resource.fsPath, token, afterEventId, onDidReadEventId);
		}
	}

	async synchronizeChatSessionTitle(chat: URI, title: string): Promise<boolean> {
		const entry = this._findChatByUri(chat);
		if (!entry) {
			return false;
		}
		await entry.synchronizeTitle(title);
		return true;
	}

	async stopBackgroundWork(chat: URI, id: string): Promise<boolean> {
		return await this._findChatByUri(chat)?.stopBackgroundWork(id) ?? false;
	}

	async answerShellAuthentication(chat: URI, requestId: string, answer: string | undefined): Promise<boolean> {
		return this._findChatByUri(chat)?.answerShellAuthentication(requestId, answer) ?? false;
	}

	async manageHostSandboxCertificate(operation: Parameters<NonNullable<IAgent['manageHostSandboxCertificate']>>[0]): Promise<void> {
		const client = await this._ensureClient();
		try {
			switch (operation) {
				case 'install':
					await this._sandboxCertificate.installForHost(client.rpc.sandbox.proxyCa);
					break;
				case 'rotate':
					await this._sandboxCertificate.rotateForHost(client.rpc.sandbox.proxyCa);
					break;
				case 'remove':
					await this._sandboxCertificate.removeForHost(client.rpc.sandbox.proxyCa);
					break;
				default:
					throw new Error('Unknown sandbox certificate operation');
			}
		} finally {
			await Promise.all(this._allLiveSessions().map(live => live.refreshSandboxCertificate()));
		}
	}

	async checkSandboxRequirements(): Promise<IAgentSandboxRequirementsReport> {
		const rpc = await this._sandboxRequirementsRpc();
		return rpc.checkRequirements();
	}

	async verifySandboxRequirements(): Promise<IAgentSandboxRequirementsVerification> {
		const rpc = await this._sandboxRequirementsRpc();
		return rpc.verifyRequirements();
	}

	/** The runtime's sandbox requirement methods, which SDKs older than the methods themselves do not generate. */
	private async _sandboxRequirementsRpc(): Promise<Required<ICopilotSandboxRequirementsRpc>> {
		const client = await this._ensureClient();
		const sandbox = client.rpc.sandbox as typeof client.rpc.sandbox & ICopilotSandboxRequirementsRpc;
		if (!sandbox.checkRequirements || !sandbox.verifyRequirements) {
			throw new Error(localize('copilot.sandbox.requirementsUnsupported', "This Copilot runtime cannot check sandbox requirements. Update the Copilot SDK."));
		}
		return { checkRequirements: sandbox.checkRequirements, verifyRequirements: sandbox.verifyRequirements };
	}

	async installSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		await this._withSandboxCertificateRefresh(chat, session => session.installSandboxCertificate(scopeId));
	}

	async rotateSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		await this._withSandboxCertificateRefresh(chat, session => session.rotateSandboxCertificate(scopeId));
	}

	async removeSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		await this._withSandboxCertificateRefresh(chat, session => session.removeSandboxCertificate(scopeId));
	}

	async refreshSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		await this._withSandboxCertificateRefresh(chat, session => session.refreshSandboxCertificate(scopeId));
	}

	private async _withSandboxCertificateRefresh(chat: string, operation: (session: CopilotAgentSession) => Promise<void>): Promise<void> {
		const session = this._findChatByUri(chat);
		if (!session) {
			throw new Error(localize('copilot.sandboxCertificate.chatUnavailable', "The chat is no longer running. Reopen it before changing sandbox certificate trust."));
		}
		try {
			await operation(session);
		} finally {
			await Promise.all(this._allLiveSessions().map(live => live.refreshSandboxCertificate()));
		}
	}

	private readonly _copilotChatDiscovery: CopilotChatDiscovery;
	private readonly _discoveredChats = new Map<string, { readonly signature: string; readonly external: boolean }>();
	private _reportedCopilotCliRecoveryEstimate = false;

	private _knownSessionsFilter: IAgentKnownSessionsFilter | undefined;

	setKnownSessionsFilter(filter: IAgentKnownSessionsFilter): void {
		this._knownSessionsFilter = filter;
	}

	startChatDiscovery(): Promise<void> {
		if (this._shutdownPromise || this._store.isDisposed) {
			return Promise.resolve();
		}
		// Restored markers must exist before the first scan classifies the chats they describe.
		return this._restoreLegacyMarkersOnce().then(() => this._shutdownPromise || this._store.isDisposed ? undefined : this._copilotChatDiscovery.start());
	}

	async discoverChat(session: URI): Promise<IAgentDiscoveredChat | undefined> {
		if (this._shutdownPromise || this._store.isDisposed) {
			return undefined;
		}
		const sessionId = AgentSession.id(session);
		let discovered: IAgentDiscoveredChat | undefined;
		await this._discoverCopilotChats({
			id: 0,
			sessionIds: new Set([sessionId]),
			explicit: true,
			isCurrent: () => true,
			prepare: async () => true,
			validate: async () => true,
			waitForChange: () => { },
			describe: () => 'explicit import',
		}, chats => {
			discovered ??= chats.find(chat => AgentSession.id(chat.session) === sessionId);
			return [];
		});
		return discovered;
	}

	async importChat(chat: URI, operationContext: IAgentChatContext, options?: IAgentImportChatOptions): Promise<IAgentImportedChat | void> {
		const context = this._resolveChatContext(chat, operationContext);
		const sdkSessionId = context.sdkSessionId ?? context.sessionBackedId ?? context.ownerSessionId;
		// The runtime records which processes hold a session; resuming one that another process
		// holds would leave two writers on the same history. The record is best effort, so a
		// client may take over a session whose holder no longer runs it. A Copilot CLI that just
		// handed the session off is still exiting, so give it a moment before refusing.
		const client = await this._ensureClient();
		const isInUse = async () => (await client.rpc.sessions.checkInUse({ sessionIds: [sdkSessionId] })).inUse.includes(sdkSessionId);
		let inUse = await isInUse();
		for (let poll = 0; inUse && !options?.takeOver && poll < IMPORT_SESSION_RELEASE_POLLS; poll++) {
			await timeout(IMPORT_SESSION_RELEASE_POLL_MS);
			inUse = await isInUse();
			if (!inUse) {
				this._logService.info(`[Copilot:${context.ownerSessionId}] Session ${sdkSessionId} was released by another process after ${(poll + 1) * IMPORT_SESSION_RELEASE_POLL_MS}ms`);
			}
		}
		if (inUse) {
			if (!options?.takeOver) {
				throw new ProtocolError(AhpErrorCodes.Conflict, localize('copilotAgent.sessionInUse', "This session is still open in another Copilot CLI process. Exit the session there, then try again."));
			}
			this._logService.info(`[Copilot:${context.ownerSessionId}] Taking over session ${sdkSessionId}, which another process holds`);
		}
		// Resuming now, rather than on the first turn, lets clients show the selection
		// and modes the chat continues with before anything is sent.
		try {
			return await this._queueChat(context.lifetimeId, context.sequencerKey, 'importChat', async () => {
				let current = this._resolveChatContext(chat, operationContext);
				const reloaded = !!options?.reloadIfStale && await this._releaseChatRunElsewhere(current, sdkSessionId, client);
				if (reloaded) {
					current = this._resolveChatContext(chat, operationContext);
				}
				// A resume here keeps the mode the runtime restored, which the import then adopts. A chat the host restored
				// just before this call already resumed without one, because its configuration was not loaded yet.
				this._chatsKeepingRestoredPermissionMode.add(current.chatKey);
				let entry: CopilotAgentSession | undefined;
				try {
					entry = current.target ?? await this._ensureResolvedChatSession(current);
				} finally {
					this._chatsKeepingRestoredPermissionMode.delete(current.chatKey);
				}
				if (!entry) {
					return undefined;
				}
				await entry.adoptRuntimeModes();
				const { model, agentName } = await entry.readRuntimeSelection();
				return {
					model: this._modelSelectionFromRuntime(model),
					agent: agentName ? this._findAgentSelectionByName(entry.appliedSnapshot, agentName) : undefined,
					...(reloaded ? { reloaded } : {}),
				};
			});
		} catch (err) {
			this._logService.warn(`[Copilot:${context.ownerSessionId}] Imported chat ${chat.toString()} keeps the host's selection and modes because it could not be resumed`, err);
			return undefined;
		}
	}

	/**
	 * Drops this host's copy of a chat that another client may have run since the host loaded it, so the chat resumes
	 * from storage with that client's turns, modes and selection. The runtime records the client that last ran a session
	 * (`lastClientName`). When it doesn't report one, the chat is reloaded anyway: an import is explicit, and a reload
	 * costs one resume. Returns whether the chat must be rebuilt from storage.
	 */
	private async _releaseChatRunElsewhere(context: IResolvedCopilotChatContext, sdkSessionId: string, client: CopilotClient): Promise<boolean> {
		const target = context.target;
		if (target && (target.hasActiveTurn || target.hasActiveSubagents || await target.hasRunningDetachedShells())) {
			this._logService.info(`[Copilot:${context.ownerSessionId}] Keeping the loaded copy of session ${sdkSessionId} because a turn or background work is running`);
			return false;
		}
		let lastClientName: string | undefined;
		try {
			const metadata = await client.getSessionMetadata(sdkSessionId);
			if (!metadata) {
				return false;
			}
			lastClientName = metadata.lastClientName;
		} catch (err) {
			this._logService.warn(`[Copilot:${context.ownerSessionId}] Couldn't read which client last ran session ${sdkSessionId}; reloading it`, err);
		}
		if (lastClientName === AGENT_HOST_COPILOT_CLIENT_NAME) {
			return false;
		}
		this._logService.info(`[Copilot:${context.ownerSessionId}] Reloading session ${sdkSessionId} from storage, last run by ${lastClientName ?? 'an unknown client'}`);
		if (target) {
			await this._destroyLiveSession(target, true);
		}
		this._persistedChatHistory.delete(context.chatKey);
		this._modelRouterGuidance.historyChangedElsewhere(context.chatKey);
		return true;
	}

	/** The picker selection that keeps the model configuration the runtime runs with. */
	private _modelSelectionFromRuntime(current: { readonly modelId?: string; readonly reasoningEffort?: string; readonly contextTier?: string; readonly autoTier?: string }): ModelSelection | undefined {
		if (!current.modelId) {
			return undefined;
		}
		const config: Record<string, string | number> = {};
		if (isCopilotReasoningEffort(current.reasoningEffort)) {
			config[ThinkingLevelConfigKey] = current.reasoningEffort;
		}
		const contextSize = this._contextSizeForTier(current.modelId, current.contextTier);
		if (contextSize !== undefined) {
			config[ContextSizeConfigKey] = contextSize;
		}
		if (isAutoModel(current.modelId) && current.autoTier) {
			config[AutoTierConfigKey] = current.autoTier;
		}
		return Object.keys(config).length > 0 ? { id: current.modelId, config } : { id: current.modelId };
	}

	/**
	 * The "Context Size" picker value that {@link getCopilotContextTier} maps back to `tier`: the
	 * largest window for `long_context`, the smallest otherwise, including when no tier is set, which
	 * the runtime runs as the default tier. `undefined` when the model offers no such picker or the
	 * model list isn't loaded, which leaves the runtime's tier alone.
	 */
	private _contextSizeForTier(modelId: string, tier: string | undefined): number | undefined {
		const windows = this._contextSizeWindows(modelId);
		if (!windows) {
			return undefined;
		}
		return tier === 'long_context' ? Math.max(...windows) : Math.min(...windows);
	}

	/** Publishes eligible chats and returns the candidates that no longer need readiness watching. */
	private async _emitCopilotChats(scan: ICopilotChatDiscoveryScan): Promise<ReadonlySet<string> | undefined> {
		try {
			return await this._discoverCopilotChats(scan, (chats, clientNames) => this._publishDiscoveredChats(chats, scan, clientNames));
		} catch (err) {
			this._logService.warn(`[CopilotDiscovery] Scan ${scan.id}: failed to emit discovered chats`, err);
			return undefined;
		}
	}

	/**
	 * Publishes one classified batch, filtering out chats that must not surface
	 * and ones whose signature is unchanged since the last pass. Batches are
	 * additive, so a large catalogue converges progressively instead of
	 * withholding every row until the whole scan completes.
	 */
	private _publishDiscoveredChats(chats: readonly IAgentDiscoveredChat[], scan: ICopilotChatDiscoveryScan, clientNames: ReadonlyMap<string, string>): readonly IAgentDiscoveredChat[] {
		if (this._shutdownPromise || this._store.isDisposed) {
			return [];
		}
		const emitted = chats.filter(chat => {
			const key = chat.chat.toString();
			const signature = JSON.stringify(chat);
			if (this._discoveredChats.get(key)?.signature === signature) {
				return false;
			}
			this._discoveredChats.set(key, { signature, external: chat.external });
			return true;
		});
		for (const chat of emitted) {
			const session = chat.session.toString();
			const id = AgentSession.id(chat.session);
			this._logService.info(`[CopilotDiscovery] Publishing ${session}: external=${chat.external}, clientName=${clientNames.get(id) ?? 'legacy'}, ${scan.describe(id)}`);
		}
		if (emitted.length > 0) {
			this._onDidDiscoverChats.fire(emitted);
		}
		return emitted;
	}

	/**
	 * Enumerates the SDK catalog under `~/.copilot` and classifies every chat
	 * Agent Host does not already know about:
	 *
	 * - a legacy extension-host Copilot CLI chat is *internal* and adoptable in
	 *   place (see {@link ensureChatAdopted}), so it keeps `external: false`;
	 * - a non-adoptable chat is external only when its persisted `clientName`
	 *   identifies the standalone CLI or GitHub Copilot app. This value records
	 *   the runtime client that created or last resumed the chat, not immutable
	 *   creator provenance. External chats must also have been modified within
	 *   the last seven days.
	 *
	 * A chat whose working directory is under {@link workspacelessChatsRoot} is
	 * marked workspace-less: that folder only holds chats created without a user
	 * workspace, so its directory must not surface as one.
	 *
	 * Registered chats are filtered by the host, with stored metadata as a
	 * fallback when no host filter is installed. A chat the SDK reports
	 * without a working directory is skipped: {@link _doResumeSession} requires
	 * one and a discovered chat has no other source for it (Agent Host writes
	 * no metadata for it beyond the read marker), so it would surface as a row
	 * that throws on open.
	 *
	 * Classification is per-chat fallible — an unreadable session database
	 * would otherwise withhold the whole catalog and fail every retry — so a
	 * failing chat is logged and skipped while its siblings still surface.
	 *
	 * Only terminally classified IDs are returned; incomplete candidates remain
	 * observable. `undefined` means enumeration failed, not an empty catalog.
	 */
	private async _discoverCopilotChats(scan: ICopilotChatDiscoveryScan, publish: (chats: readonly IAgentDiscoveredChat[], clientNames: ReadonlyMap<string, string>) => readonly IAgentDiscoveredChat[]): Promise<ReadonlySet<string> | undefined> {
		const resultMetrics = this._createDiscoveryResultMetrics();
		const timer = StopWatch.create();
		const catalog = await this._listSdkSessions(scan.explicit ? 'imported chat' : 'discoverable chats', async client => (await client.rpc.sessions.list({ source: 'local' })).sessions);
		if (!catalog) {
			return undefined;
		}
		const listMs = Math.round(timer.elapsed());
		const { sessionIds } = scan;
		const sessions = sessionIds ? catalog.filter(session => sessionIds.has(session.sessionId)) : catalog;
		const completed = new Set<string>();
		// A candidate that changed during the listing is rechecked by scan.prepare, which can tell a
		// real change from a reported access to its files.
		const hostSessions = new Set(sessions.filter(session => !session.isRemote && session.clientName === AGENT_HOST_COPILOT_CLIENT_NAME).map(session => session.sessionId));
		// Filter registered candidates with one registry query.
		const knownSessions = this._knownSessionsFilter
			? await this._knownSessionsFilter(sessions.filter(session => !hostSessions.has(session.sessionId)).map(s => AgentSession.uri(this.id, s.sessionId)))
			: undefined;
		const recoveryEstimate: CopilotCliRecoveryEstimateEvent | undefined = !sessionIds && !this._reportedCopilotCliRecoveryEstimate
			&& isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService) ? {
			catalogSessionCount: catalog.length,
			evaluatedSessionCount: 0,
			alreadyEligibleSessionCount: 0,
			recoverableByClientNameSessionCount: 0,
			recoverableByRequestFileSessionCount: 0,
			notRecoverableSessionCount: 0,
			failedSessionCount: 0,
		} : undefined;
		const projectLimiter = new Limiter<IAgentSessionProjectInfo | undefined>(4);
		const metadataLimiter = new Limiter<IAgentDiscoveredChat | undefined>(4);
		const projectByContext = new Map<string, Promise<IAgentSessionProjectInfo | undefined>>();
		const earliestExternalModifiedTime = this._now() - COPILOT_EXTERNAL_SESSION_MAX_AGE_MS;
		let known = 0;
		let withoutWorkingDirectory = 0;
		let unsupportedClientName = 0;
		let outsideImportWindow = 0;
		let suppressedArchived = 0;
		let failed = 0;
		let discovered = 0;
		let external = 0;
		let published = 0;
		const clientNames = new Map<string, string>();
		const classify = (s: typeof sessions[number]) => metadataLimiter.queue(async () => {
			const session = AgentSession.uri(this.id, s.sessionId);
			try {
				completed.add(s.sessionId);
				if (hostSessions.has(s.sessionId) || (knownSessions ? knownSessions.has(session.toString()) : !!(await this._readStoredSessionMetadata(sessionMetadataScope(session))))) {
					known++;
					return undefined;
				}
				if (!await scan.prepare(s.sessionId)) {
					completed.delete(s.sessionId);
					return undefined;
				}
				const marker = await this._readDiscoveryMarker(s.sessionId, recoveryEstimate, s.isRemote ? undefined : s.clientName);
				const adoptable = isExtensionHostCliMarker(marker);
				const archivedLegacy = adoptable && marker?.archived === true;
				if (archivedLegacy) {
					suppressedArchived++;
				}
				const modifiedTime = new Date(s.modifiedTime).getTime();
				let externalClientName: string | undefined;
				if (!adoptable) {
					if (!Number.isFinite(modifiedTime) || modifiedTime < earliestExternalModifiedTime) {
						outsideImportWindow++;
						return undefined;
					}
					const clientName = s.isRemote ? undefined : s.clientName;
					if (clientName === undefined || !COPILOT_EXTERNAL_SESSION_CLIENT_NAMES.has(clientName)) {
						if (clientName === undefined && !s.isRemote) {
							// The SDK reads client_name from workspace.yaml, which readiness watching observes.
							completed.delete(s.sessionId);
							scan.waitForChange(s.sessionId);
						}
						unsupportedClientName++;
						return undefined;
					}
					externalClientName = clientName;
				}
				// Legacy metadata is the only working-directory source after the extension is retired;
				// if all recorded directories are confirmed missing on disk, fall back to the per-session scratch dir.
				const sdkCwd = typeof s.context?.cwd === 'string' ? s.context.cwd : undefined;
				let workingDirectory: URI | undefined;
				if (adoptable) {
					const resolved = await this._resolveLegacyWorkingDirectory(s.sessionId, sdkCwd);
					workingDirectory = resolved.directory ?? (resolved.hasInaccessibleCandidate ? undefined : this._workspacelessScratchDir(s.sessionId));
				} else {
					workingDirectory = sdkCwd ? URI.file(sdkCwd) : undefined;
				}
				if (!workingDirectory) {
					completed.delete(s.sessionId);
					if (!adoptable) {
						// The SDK reads cwd from workspace.yaml, which readiness watching observes.
						scan.waitForChange(s.sessionId);
					}
					withoutWorkingDirectory++;
					return undefined;
				}
				const isWorkspaceless = this._isWorkspacelessChatDirectory(workingDirectory);
				const discoveredChat = {
					session,
					// A provider-native session discovered outside Agent Host records no default chat.
					chat: URI.parse(deriveLegacyDefaultChat(session)),
					startTime: new Date(s.startTime).getTime(),
					modifiedTime,
					// Always key the project off the resolved working directory: a worktree
					// session's context repository/gitRoot would resolve to the repo root.
					project: isWorkspaceless
						? undefined
						: await this._localProject(
							await this._resolveSessionProject({ ...s.context, cwd: workingDirectory.fsPath }, projectLimiter, projectByContext),
							adoptable ? s.sessionId : undefined,
						),
					summary: adoptable ? extensionHostCliTitle(s.name, marker?.customTitle, s.summary) : s.summary,
					...(archivedLegacy ? { status: withSessionStatusFlag(SessionStatus.Idle, SessionStatus.IsArchived, true) } : {}),
					workingDirectories: [workingDirectory],
					_meta: withSessionInitiator(
						withSessionWorkspaceless(
							adoptable ? withSessionEhcliAdoptable(undefined) : undefined,
							isWorkspaceless,
						),
						{ name: externalClientName ?? 'vscode' },
					),
					external: !adoptable,
				} satisfies IAgentDiscoveredChat;
				if (externalClientName !== undefined) {
					clientNames.set(s.sessionId, externalClientName);
				}
				return discoveredChat;
			} catch (err) {
				completed.delete(s.sessionId);
				failed++;
				if (err instanceof IncompleteCopilotSessionMarkerError) {
					scan.waitForChange(s.sessionId);
					this._logService.debug(`[CopilotDiscovery] Scan ${scan.id}: incomplete marker for ${session.toString()}; waiting for metadata changes`);
				} else {
					this._logService.warn(`[CopilotDiscovery] Scan ${scan.id}: failed to classify ${session.toString()}; retaining candidate`, err);
				}
				return undefined;
			}
		});
		for (let i = 0; i < sessions.length; i += COPILOT_DISCOVERY_BATCH_SIZE) {
			if (this._shutdownPromise || this._store.isDisposed) {
				return completed;
			}
			const batch = sessions.slice(i, i + COPILOT_DISCOVERY_BATCH_SIZE);
			const mapped = await Promise.all(batch.map(classify));
			await Promise.all(batch.map(async session => {
				if (completed.has(session.sessionId) && !await scan.validate(session.sessionId)) {
					completed.delete(session.sessionId);
				}
			}));
			const chats = mapped.filter((chat): chat is IAgentDiscoveredChat => {
				if (!chat) {
					return false;
				}
				const id = AgentSession.id(chat.session);
				if (!scan.isCurrent(id)) {
					// Changed after validation: keep it a candidate so a later scan publishes it.
					completed.delete(id);
					return false;
				}
				return completed.has(id);
			});
			if (chats.length > 0) {
				discovered += chats.length;
				external += chats.filter(chat => chat.external).length;
				const emitted = publish(chats, clientNames);
				published += emitted.length;
				this._accumulateDiscoveryResultMetrics(resultMetrics, emitted);
			}
		}
		this._logService.info(`[CopilotDiscovery] Scan ${scan.id} catalog: sdkSessions=${catalog.length}, candidates=${sessions.length}, listMs=${listMs}, classifyMs=${Math.round(timer.elapsed()) - listMs}, published=${published}, external=${external}, legacy=${discovered - external}, known=${known}, archivedLegacy=${suppressedArchived}, missingCwd=${withoutWorkingDirectory}, unsupportedClient=${unsupportedClientName}, stale=${outsideImportWindow}, failed=${failed}`);
		if (!scan.explicit) {
			this._recordFirstDiscoveryResult(resultMetrics, sessions.length, failed);
		}
		if (recoveryEstimate && !this._shutdownPromise && !this._store.isDisposed
			&& isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService)) {
			this._telemetryService.publicLog2<CopilotCliRecoveryEstimateEvent, CopilotCliRecoveryEstimateClassification>('agentHost.copilotCliRecoveryEstimate', recoveryEstimate);
			this._reportedCopilotCliRecoveryEstimate = true;
		}
		return completed;
	}

	private async _readDiscoveryMarker(sessionId: string, recoveryEstimate?: CopilotCliRecoveryEstimateEvent, clientName?: string): Promise<IExtensionHostCliMarker | undefined> {
		this._extensionHostCliMarkerCache.delete(sessionId);
		if (recoveryEstimate) {
			recoveryEstimate.evaluatedSessionCount++;
		}
		let raw: string;
		try {
			raw = await fs.readFile(this._extensionHostCliSidecarPath(sessionId, EXTENSION_HOST_CLI_MARKER_FILE), 'utf8');
		} catch (error) {
			if (error && typeof error === 'object' && hasKey(error, { code: true }) && error.code === 'ENOENT') {
				if (recoveryEstimate) {
					await this._estimateCopilotCliRecovery(recoveryEstimate, sessionId, undefined, clientName);
				}
				return undefined;
			}
			if (recoveryEstimate) {
				recoveryEstimate.failedSessionCount++;
			}
			throw error;
		}
		const marker = parseExtensionHostCliMarker(raw);
		if (recoveryEstimate) {
			if (marker) {
				await this._estimateCopilotCliRecovery(recoveryEstimate, sessionId, marker, clientName);
			} else {
				recoveryEstimate.failedSessionCount++;
			}
		}
		if (!marker || (!isExtensionHostCliMarker(marker) && typeof marker.origin !== 'string')) {
			throw new IncompleteCopilotSessionMarkerError(`Incomplete Copilot session marker for ${sessionId}`);
		}
		this._extensionHostCliMarkerCache.set(sessionId, Promise.resolve(extensionHostCliMarkerRead(marker)));
		return marker;
	}

	/** Observes the proposed recovery evidence without changing discovery or adoption eligibility. */
	private async _estimateCopilotCliRecovery(metrics: CopilotCliRecoveryEstimateEvent, sessionId: string, marker: IExtensionHostCliMarker | undefined, clientName: string | undefined): Promise<void> {
		if (!sessionId || /[\x00-\x1f\x7f/\\]/.test(sessionId) || sessionId === '.' || sessionId === '..') {
			metrics.failedSessionCount++;
		} else if (isExtensionHostCliMarker(marker)) {
			metrics.alreadyEligibleSessionCount++;
		} else if (clientName === 'vscode') {
			metrics.recoverableByClientNameSessionCount++;
		} else {
			try {
				const stat = await fs.stat(this._extensionHostCliSidecarPath(sessionId, 'vscode.requests.metadata.json'));
				if (stat.isFile()) {
					metrics.recoverableByRequestFileSessionCount++;
				} else {
					metrics.notRecoverableSessionCount++;
				}
			} catch (error) {
				const code = getErrorCode(error);
				if (code === 'ENOENT' || code === 'ENOTDIR') {
					metrics.notRecoverableSessionCount++;
				} else {
					metrics.failedSessionCount++;
					this._logService.trace(`[CopilotDiscovery] Recovery estimate request-sidecar probe failed: ${code ?? 'unknown'}`);
				}
			}
		}
	}

	private _createDiscoveryResultMetrics(): ICopilotDiscoveryResultMetrics | undefined {
		return this._startupPerformance.isEnabled && this._startupPerformance.isPending('firstSessionDiscoveryResult', this.id)
			? { candidateSessionCount: 0, externalSessionCount: 0 }
			: undefined;
	}

	private _accumulateDiscoveryResultMetrics(metrics: ICopilotDiscoveryResultMetrics | undefined, emitted: readonly IAgentDiscoveredChat[]): void {
		if (metrics) {
			metrics.candidateSessionCount += emitted.length;
			metrics.externalSessionCount += emitted.reduce((count, chat) => count + (chat.external ? 1 : 0), 0);
		}
	}

	private _recordFirstDiscoveryResult(metrics: ICopilotDiscoveryResultMetrics | undefined, listedCount: number, failedCount: number): void {
		if (this._shutdownPromise || this._store.isDisposed || !this._startupPerformance.isPending('firstSessionDiscoveryResult', this.id)) {
			return;
		}
		this._startupPerformance.mark('firstSessionDiscoveryResult', {
			provider: this.id, since: 'processStart',
			...(metrics ? {
				...metrics,
				filteredSessionCount: listedCount - metrics.candidateSessionCount - failedCount,
				failedSessionCount: failedCount,
			} : {}),
		});
	}

	private async _listSdkSessions<T extends { readonly sessionId: string }>(reason: 'chats to migrate' | 'discoverable chats' | 'imported chat' | 'prewarm session metadata', listSessions: (client: CopilotClient) => Promise<readonly T[]>): Promise<readonly T[] | undefined> {
		const accountContext = this._accountService.state.get();
		this._startupPerformance.mark('providerContext', { provider: this.id, activationState: 'notRequired', sdkAvailability: 'available' });
		const phase = reason === 'chats to migrate' ? 'sessionMigrationScan' : reason === 'discoverable chats' ? 'sessionDiscoveryScan' : reason === 'prewarm session metadata' ? 'sessionMetadataScan' : undefined;
		const timing = phase && this._startupPerformance.start(phase, this.id);
		this._logService.info(`[Copilot] Listing ${reason}...`);
		try {
			const listed = await this._retryAfterClosedConnection('listSessions', listSessions);
			if (this._entraAuthentication && this._accountService.state.get() !== accountContext) {
				timing?.complete('unavailable');
				return undefined;
			}
			const sessions = listed.filter(session => !this._customizationInstallations.isPolicySessionId(session.sessionId) && !this._accountService.isAuthenticationSession(session.sessionId) && !this._completionSessions.isCompletionSession(session.sessionId));
			timing?.complete('success', { scannedSessionCount: sessions.length });
			this._logService.info(`[Copilot] Listed ${sessions.length} SDK session(s) for ${reason}`);
			return sessions;
		} catch (err) {
			if (err instanceof CancellationError || isRecognizedCopilotClientStartupFailure(err) || classifyCopilotClientOperationFailure(err) !== undefined) {
				timing?.complete('unavailable');
				this._logService.info(`[Copilot] Client unavailable while listing ${reason}: ${err instanceof Error ? err.message : String(err)}`);
				return undefined;
			}
			timing?.complete('error');
			throw err;
		}
	}

	/** One bulk snapshot, shared across listing bursts but only used while a listing holds a lease. */
	private _prewarmedSessionMetadata: ICopilotSessionMetadataCache | undefined;
	private _prewarmingSessionMetadata: Promise<ICopilotSessionMetadataCache | undefined> | undefined;

	async prewarmSessionMetadata(expectedSessionCount: number): Promise<IDisposable> {
		if (this._prewarmedSessionMetadata && this._prewarmedSessionMetadata.expiresAt <= Date.now()) {
			this._prewarmedSessionMetadata = undefined;
		}
		let cache = this._prewarmedSessionMetadata;
		if (!cache) {
			// Small fallback sets use the caller's concurrency-limited, exact-session reads instead of scanning the entire SDK store.
			if (!this._prewarmingSessionMetadata && expectedSessionCount < SESSION_METADATA_BULK_THRESHOLD) {
				return Disposable.None;
			}
			if (!this._prewarmingSessionMetadata) {
				const load = (async () => {
					let sourceClient: CopilotClient | undefined;
					let sourceClientGeneration = -1;
					const sessions = await this._listSdkSessions('prewarm session metadata', client => {
						sourceClient = client;
						sourceClientGeneration = this._clientGeneration;
						return client.listSessions();
					});
					if (!sessions || this._client !== sourceClient || this._clientGeneration !== sourceClientGeneration) {
						return undefined;
					}
					const loaded: ICopilotSessionMetadataCache = {
						metadata: new Map(sessions.map(metadata => [metadata.sessionId, metadata])),
						expiresAt: Date.now() + SESSION_METADATA_CACHE_TTL_MS,
						references: 0,
					};
					this._prewarmedSessionMetadata = loaded;
					return loaded;
				})();
				this._prewarmingSessionMetadata = load;
				const clear = () => {
					if (this._prewarmingSessionMetadata === load) {
						this._prewarmingSessionMetadata = undefined;
					}
				};
				void load.then(clear, clear);
			}
			cache = await this._prewarmingSessionMetadata;
			if (!cache) {
				return Disposable.None;
			}
		}
		cache.references++;
		return toDisposable(() => { cache.references--; });
	}

	async getChatMetadata(chat: URI, context: URI | IAgentChatContext, providerData?: string, options?: IAgentChatMetadataOptions): Promise<IAgentChatMetadata | undefined> {
		const resolvedContext = resolveAgentChatContext(context, chat);
		const ownerSession = resolvedContext.owner.get();
		if (!AgentSession.isCanonical(ownerSession)) {
			return undefined;
		}
		// A chat stored in a session's database takes that session's SDK id, deferred-execution marker and stored
		// metadata, whichever session owns it now; without its backing, only such a chat names a conversation.
		const sessionStorage = resolveSessionBackedStorage(resolvedContext, chat);
		const session = sessionStorage ?? ownerSession;
		const sessionId = providerData ? decodeProviderData(providerData)?.sdkSessionId : sessionStorage ? AgentSession.id(sessionStorage) : undefined;
		if (!sessionId) {
			return undefined;
		}
		const scope: ICopilotMetadataScope = { storage: session, owner: resolvedContext.owner.get() };
		const storedMetadata = await this._readStoredSessionMetadata(scope);

		// Serve from the bulk-warmed cache when available; otherwise fall back to a
		// per-session RPC (also covers a session the bulk list transiently omitted).
		const cache = this._prewarmedSessionMetadata;
		const prewarmed = cache && cache.references > 0 ? cache.metadata.get(sessionId) : undefined;
		const sessionMetadata = prewarmed ?? await (resolvedContext.credentials
			? this._withChatStorageClient(chat.toString(), client => client.getSessionMetadata(sessionId), true)
			: this._retryAfterClosedConnection('getSessionMetadata', client => client.getSessionMetadata(sessionId), createCopilotFailureCorrelation(session, chat, undefined, sessionId)));
		if (!sessionMetadata) {
			const awaitingFirstSdkOperation = sessionStorage ? await getDeferredCopilotSdkExecution(this._sessionDataService, sessionStorage, sessionId, this._logService) : undefined;
			if (!awaitingFirstSdkOperation && options?.activation === 'restore' && !resolvedContext.credentials && /^[a-zA-Z0-9_-]+$/.test(sessionId)) {
				const root = resourceJoinPath(this._copilotHomeService.home, 'session-state').fsPath;
				if (await this._getLegacyStoragePathStatus(join(root, sessionId)) === 'missing' && await this._getLegacyStoragePathStatus(root) === 'directory') {
					throw new ProtocolError(AHP_SESSION_NOT_FOUND, `Session not found on backend: ${session.toString()}`);
				}
			}
			const adoptionPending = this._readOnlyChatInputErrors.get(chat.toString())?.errorType === 'sessionAdoptionPending';
			const marker = !awaitingFirstSdkOperation && (storedMetadata?.workingDirectory || adoptionPending)
				? (await this._readExtensionHostCliMarkerUncached(sessionId)).marker : undefined;
			const adoptedLegacy = !awaitingFirstSdkOperation && !!storedMetadata?.workingDirectory && isExtensionHostCliMarker(marker);
			const readableLegacy = !awaitingFirstSdkOperation && adoptionPending && isExtensionHostCliMarker(marker)
				&& await this._getLegacyStoragePathStatus(this._extensionHostCliSidecarPath(sessionId, 'events.jsonl')) === 'file';
			if (!awaitingFirstSdkOperation && !adoptedLegacy && !readableLegacy) {
				return undefined;
			}
			const fallbackTimestamps = awaitingFirstSdkOperation
				?? options?.registryFallback
				?? await this._readExtensionHostCliMarkerTimestamps(sessionId, marker);
			if (!fallbackTimestamps) {
				return undefined;
			}
			return {
				chat,
				startTime: fallbackTimestamps.startTime,
				modifiedTime: fallbackTimestamps.modifiedTime,
				project: storedMetadata?.project,
				workingDirectories: storedMetadata?.workingDirectories,
				...(readableLegacy ? {
					summary: marker?.customTitle,
					status: withSessionStatusFlag(SessionStatus.Idle, SessionStatus.IsArchived, marker?.archived === true),
				} : {}),
				_meta: withSessionWorkspaceless(undefined, storedMetadata?.workspaceless ?? false),
			};
		}

		let project = storedMetadata?.project;
		if (!storedMetadata?.resolved) {
			const projectLimiter = new Limiter<IAgentSessionProjectInfo | undefined>(1);
			project = await this._resolveSessionProject(sessionMetadata?.context, projectLimiter, new Map<string, Promise<IAgentSessionProjectInfo | undefined>>());
			if (storedMetadata?.workingDirectory) {
				this._storeSessionProjectResolution(scope, project).catch(error => this._logService.warn(`[Copilot] Failed to persist project resolution for ${session.toString()}: ${error}`));
			}
		}

		// Project resolution and an empty database do not establish native ownership; adoption requires a persisted cwd.
		const marker = !storedMetadata?.workingDirectory ? await this._readExtensionHostCliMarker(sessionId) : undefined;
		const adoptable = isExtensionHostCliMarker(marker);
		const sdkCwd = typeof sessionMetadata?.context?.workingDirectory === 'string' ? sessionMetadata.context.workingDirectory : undefined;
		let workingDirectories = storedMetadata?.workingDirectories;
		if (!workingDirectories) {
			if (adoptable) {
				const resolved = await this._resolveLegacyWorkingDirectory(sessionId, sdkCwd);
				const fallbackDir = resolved.directory ?? (resolved.hasInaccessibleCandidate ? undefined : this._workspacelessScratchDir(sessionId));
				workingDirectories = fallbackDir ? [fallbackDir] : undefined;
			} else if (sdkCwd) {
				workingDirectories = [URI.file(sdkCwd)];
			}
		}
		// A marker the host recorded is authoritative and overlaid by the host.
		const workspaceless = storedMetadata?.workspaceless === undefined && this._isWorkspacelessChatDirectory(workingDirectories?.[0]);
		if (workspaceless) {
			project = undefined;
		}
		return {
			chat,
			startTime: sessionMetadata?.startTime.getTime() ?? Date.now(),
			modifiedTime: sessionMetadata?.modifiedTime.getTime() ?? Date.now(),
			project,
			summary: adoptable
				// The SDK's typed metadata omits `name`; it is present at runtime as the `workspace.yaml` title.
				? extensionHostCliTitle((sessionMetadata as { readonly name?: string }).name, marker?.customTitle, sessionMetadata.summary)
				: sessionMetadata?.summary,
			...(adoptable && marker?.archived === true ? { status: withSessionStatusFlag(SessionStatus.Idle, SessionStatus.IsArchived, true) } : {}),
			workingDirectories,
			_meta: withSessionWorkspaceless(adoptable ? withSessionEhcliAdoptable(undefined) : undefined, workspaceless),
		};
	}

	/** Returns the tier metadata with the models, so the caller applies both under one ownership check. */
	/**
	 * @param includeUtilityModels Also lists the account's utility models, for model responses only. Only the host's own
	 * catalog needs them: model responses are served to direct clients, which use the host's account.
	 */
	private async _listModels(client: CopilotClient, gitHubToken: string | undefined, previousModels = this._capiModels, session?: CopilotSession, includeUtilityModels = false): Promise<ICopilotModelCatalog> {
		this._logService.info('[Copilot] Listing models...');
		const utility = includeUtilityModels ? { includeUtilityModels } : {};
		const listed = session
			? toCopilotAccountModelCatalog(await session.rpc.model.list())
			: await client.rpc.models.list(this._getEnterpriseHost() ? utility : { gitHubToken, ...utility });
		const { auto } = listed;
		// The runtime lists its utility models after the picker models. They are offered only for model responses.
		const models = listed.models.filter(m => !m.utility);
		const utilityModels = listed.models.filter(m => m.utility && m.capabilities?.supports?.toolCalls && !models.some(candidate => candidate.id === m.id));
		// Clients' utility requests should run on the model the host's own run on.
		const recommendedUtilityModel = getPreferredUtilityModelId(listed.models);
		const promotions = auto ? collectAutoTierPromotions(auto.tiers) : [];
		// Empty SDK results can also mean discovery failed, so do not replace an already loaded catalog.
		if (!models.length && previousModels.some(model => !this._fallbackAutoModels.has(model))) {
			throw new Error('Model refresh returned an empty catalog; retaining the previous models');
		}
		const freeLongContextModels = new Set<string>();
		const result = models.map((m): IAgentModelInfo => {
			const billing = normalizeCAPIBilling(m.billing);
			const configSchema = this._createModelConfigSchema(m, billing, auto);
			// Free long context: a larger long-context window at no surcharge. Defaults to the full window; picker keeps both.
			const tokenPrices = billing?.tokenPrices;
			const hasLargerLongContext = !!tokenPrices?.contextMax
				&& !!tokenPrices.longContext?.contextMax
				&& tokenPrices.longContext.contextMax > tokenPrices.contextMax;
			if (hasLargerLongContext && !hasLongContextSurcharge(billing)) {
				freeLongContextModels.add(m.id);
			}
			const pickerMeta = this._createModelPickerMeta(m, billing, auto, promotions);
			return {
				provider: this.id,
				id: m.id,
				name: m.name,
				// Synthetic SDK entries like `auto` ship with `capabilities: {}` and
				// no fixed context window — surface them with maxContextWindow undefined.
				maxContextWindow: m.capabilities?.limits?.max_context_window_tokens,
				maxOutputTokens: m.capabilities?.limits?.max_output_tokens,
				maxPromptTokens: m.capabilities?.limits?.max_prompt_tokens,
				supportsVision: !!m.capabilities?.supports?.vision,
				configSchema,
				policyState: m.policy?.state as PolicyState | undefined,
				// A model response names one model and passes tools, so Auto, which routes, never takes one.
				_meta: m.capabilities?.supports?.toolCalls && !isAutoModel(m.id) ? withModelResponsesCapabilityMeta(pickerMeta) : pickerMeta,
			};
		});
		this._logService.info(`[Copilot] Found ${result.length} models: ${result.map(m => m.name).join(', ')}`);
		if (!result.length) {
			// Plans such as Copilot Free and Student can list nothing. Offer Auto rather than an
			// empty picker, as the Copilot CLI integration does.
			this._logService.info('[Copilot] No models listed; offering Auto');
			result.push(this._getFallbackAutoModel(auto, promotions));
		}
		for (const m of utilityModels) {
			result.push({
				provider: this.id,
				id: m.id,
				name: m.name,
				maxContextWindow: m.capabilities?.limits?.max_context_window_tokens,
				maxOutputTokens: m.capabilities?.limits?.max_output_tokens,
				maxPromptTokens: m.capabilities?.limits?.max_prompt_tokens,
				supportsVision: !!m.capabilities?.supports?.vision,
				policyState: m.policy?.state as PolicyState | undefined,
				_meta: withModelHiddenMeta(withModelResponsesCapabilityMeta(undefined)),
			});
		}
		const utilityModel = recommendedUtilityModel && result.some(m => m.id === recommendedUtilityModel && hasModelResponsesCapability(m))
			? { id: recommendedUtilityModel }
			: undefined;
		return { models: result, utilityModel, autoTierMetadata: auto, freeLongContextModels, fallbackAuto: result.some(model => this._fallbackAutoModels.has(model)) };
	}

	/** The Auto entry offered when the runtime lists no models, with its routing profiles. */
	private _getFallbackAutoModel(autoTierMetadata: CopilotAutoTierMetadata | undefined, promotions: readonly IAgentModelAutoTierPromotion[]): IAgentModelInfo {
		let model = autoTierMetadata ? this._fallbackAutoModelsByMetadata.get(autoTierMetadata) : this._fallbackAutoModelWithoutTiers;
		if (!model) {
			const tier = this._createAutoTierConfigSchemaProperty(AUTO_MODEL_ID, autoTierMetadata);
			model = {
				provider: this.id,
				id: AUTO_MODEL_ID,
				name: localize('copilotAgent.autoModelName', "Auto"),
				supportsVision: false,
				configSchema: tier ? { type: 'object', properties: { [AutoTierConfigKey]: tier } } : undefined,
				_meta: this._withAutoTiersMeta(undefined, autoTierMetadata, promotions),
			};
			this._fallbackAutoModels.add(model);
			if (autoTierMetadata) {
				this._fallbackAutoModelsByMetadata.set(autoTierMetadata, model);
			} else {
				this._fallbackAutoModelWithoutTiers = model;
			}
		}
		return model;
	}

	/**
	 * Resolves the process root for a chat that carries its session's runtime:
	 * the host-supplied primary folder, else a still-provisional session's
	 * folder for an idempotent re-create, else — when the session is
	 * workspace-less (no working directories supplied) — a stable per-session
	 * scratch directory.
	 */
	private async _resolveCreateWorkingDirectory(options: IAgentCreateChatOptions, sessionId: string, isWorkspaceless: boolean): Promise<URI> {
		if (options.fork) {
			const sourceScope = this._resolveChatScope(options.fork.source);
			const sourceSessionId = AgentSession.id(sourceScope);
			const liveWorkingDirectory = this._findSessionBySdkId(sourceSessionId)?.workingDirectory;
			if (liveWorkingDirectory) {
				return liveWorkingDirectory;
			}
			const storedWorkingDirectory = (await this._readSessionMetadata(sessionMetadataScope(sourceScope), undefined)).workingDirectory;
			if (storedWorkingDirectory) {
				return storedWorkingDirectory;
			}
		}
		const existing = options.workingDirectories?.[0] ?? this._provisionalSessions.get(sessionId)?.workingDirectory;
		if (existing) {
			return existing;
		}
		// A workspace-less session (inferred from an absent input
		// `workingDirectory`) gets a STABLE, deterministic per-session scratch
		// dir (mirroring the GitHub app's `<copilotHome>/chats/<id>`) rather than
		// a throwaway `os.tmpdir()` dir, so the cwd survives reloads and isn't
		// lost to OS temp reaping.
		if (isWorkspaceless) {
			const scratchDir = this._workspacelessScratchDir(sessionId);
			await fs.mkdir(scratchDir.fsPath, { recursive: true });
			return scratchDir;
		}
		const tmpPath = await fs.mkdtemp(join(os.tmpdir(), 'agent-host-session-'));
		const workingDirectory = URI.file(tmpPath);
		this._logService.trace(`[Copilot] No workingDirectory provided, defaulting to temp directory: ${workingDirectory.fsPath}`);
		return workingDirectory;
	}

	/**
	 * Stable per-session scratch directory for a workspace-less chat:
	 * `<userHome>/.copilot/chats/<sessionId>`. Deterministic, persistent, and
	 * cleaned up on session delete (see {@link _cleanupWorkspacelessScratchDir}).
	 */
	private _workspacelessScratchDir(sessionId: string): URI {
		return workspacelessScratchDir(this._environmentService.userHome, sessionId);
	}

	/** Whether `directory` is inside {@link workspacelessChatsRoot}, which only holds chats created without a user workspace. */
	private _isWorkspacelessChatDirectory(directory: URI | undefined): boolean {
		return !!directory && extUriBiasedIgnorePathCase.isEqualOrParent(directory, workspacelessChatsRoot(this._environmentService.userHome));
	}

	/** Ensures a workspace-less chat's scratch dir exists (mkdir -p), recreating it if it was reaped. */
	private async _ensureWorkspacelessScratchDir(scratchDir: URI, sessionId: string): Promise<void> {
		// Only a folder under the chats root, which the host alone allocates, is recreated; a recorded user folder never is.
		if (!this._isWorkspacelessChatDirectory(scratchDir)) {
			return;
		}
		try {
			await fs.mkdir(scratchDir.fsPath, { recursive: true });
			this._logService.trace(`[Copilot:${sessionId}] Workspace-less scratch directory ready: ${scratchDir.fsPath}`);
		} catch (error) {
			this._logService.warn(`[Copilot:${sessionId}] Failed to ensure workspace-less scratch directory '${scratchDir.fsPath}': ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Removes a workspace-less chat's stable scratch dir on session delete/dispose. */
	private async _cleanupWorkspacelessScratchDir(scratchDir: URI, sessionId: string): Promise<void> {
		try {
			await fs.rm(scratchDir.fsPath, { recursive: true, force: true });
			this._logService.trace(`[Copilot:${sessionId}] Removed workspace-less scratch directory: ${scratchDir.fsPath}`);
		} catch (error) {
			this._logService.warn(`[Copilot:${sessionId}] Failed to remove workspace-less scratch directory '${scratchDir.fsPath}': ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	// ---- Chat surface ------------------------------------------------------
	//
	// The chat-addressed operation surface (see
	// {@link IAgent.chats}). The orchestrator owns the feature-level
	// `(session, chat)` mapping and hands these methods a single, concrete chat
	// channel URI plus transient context when the operation needs the owning
	// session or storage scope. Routing reads only the exact chat backing map
	// and never recovers ownership by parsing the chat URI.

	/** Exact Copilot SDK session-id lookup; use chat-based helpers for routing. */
	private _findSessionBySdkId(sdkSessionId: string): CopilotAgentSession | undefined {
		return this._chatEntriesBySdkId.get(sdkSessionId)?.chatSession;
	}

	/** Includes sessions still running initialization so extensions starting during init can authenticate. */
	private _findLiveOrPendingSessionBySdkId(sdkSessionId: string): CopilotAgentSession | undefined {
		const live = this._findSessionBySdkId(sdkSessionId);
		if (live) {
			return live;
		}
		for (const pending of this._sessionsPendingRegistration) {
			if (pending.sessionId === sdkSessionId) {
				return pending;
			}
		}
		return undefined;
	}

	private _getSessionPathRoots(): readonly ISessionPathRoot[] {
		const roots: ISessionPathRoot[] = [];
		for (const [chat, backing] of this._chatBackings) {
			const session = this._chatOwners.get(chat)?.get();
			if (session) {
				roots.push({
					root: resourceJoinPath(this._copilotHomeService.home, 'session-state', backing.sdkSessionId),
					session: URI.parse(chat),
					...this.sessionTitleSignal.getChatPathIdentity(URI.parse(chat), session),
				});
			}
		}
		return roots;
	}

	/** Returns the live chat whose persistence scope is the session itself. */
	private _findSessionChat(session: URI): CopilotAgentSession | undefined {
		for (const entry of this._chatEntriesBySdkId.values()) {
			const chat = entry.chatSession;
			if (isEqual(chat.ownerSessionUri, session) && isAgentChatDefaultChat({ resource: chat.resourceUri, owner: chat.ownerRef })) {
				return chat;
			}
		}
		return undefined;
	}

	private _findChatByUri(chat: URI | string): CopilotAgentSession | undefined {
		const chatKey = typeof chat === 'string' ? chat : chat.toString();
		const backing = this._chatBackings.get(chatKey);
		return backing ? this._findSessionBySdkId(backing.sdkSessionId) : undefined;
	}

	private _findBoundSessionChatUri(sessionId: string): URI | undefined {
		for (const [chatKey, backing] of this._chatBackings) {
			if (backing.sdkSessionId === sessionId) {
				return URI.parse(chatKey);
			}
		}
		return undefined;
	}

	/** Resolves the Copilot SDK conversation id backing a session URI, falling back to the AH session id. */
	private _sdkConversationId(session: URI): string {
		const sessionId = AgentSession.id(session);
		return this._findSessionChat(session)?.sessionId
			?? this._provisionalSessions.get(sessionId)?.sdkSessionId
			?? this._sessionBackedChatBacking(session)?.sdkSessionId
			?? sessionId;
	}

	/** Returns the chat URI bound to the session-backed chat, if any. */
	private _findSessionChatUri(session: URI): URI | undefined {
		return this._findBoundSessionChatUri(this._sdkConversationId(session));
	}

	private _resolveMcpServerControlChat(session: URI): { readonly chat: URI; readonly sdkSessionId: string } | undefined {
		const liveSession = this._findSessionChat(session);
		if (liveSession) {
			return { chat: liveSession.chatChannelUri, sdkSessionId: liveSession.sessionId };
		}
		if (this._provisionalSessions.has(AgentSession.id(session))) {
			return undefined;
		}
		const chat = this._findSessionChatUri(session);
		const backing = chat ? this._chatBackings.get(chat.toString()) : undefined;
		return chat && backing ? { chat, sdkSessionId: backing.sdkSessionId } : undefined;
	}

	/** Normalizes an addressed chat operation and refreshes any host snapshot carried in its context. */
	private _resolveChatContext(chat: URI, sessionOrContext: AgentChatOperationContext): IResolvedCopilotChatContext {
		const explicit = resolveAgentChatContext(sessionOrContext, chat);
		this._noteHostCustomizations(sessionOrContext);
		return this._resolveExplicitChatContext(chat, explicit);
	}

	private _resolveSendChatContext(chat: URI, operationContext?: AgentChatOperationContext): IResolvedCopilotChatContext {
		if (operationContext) {
			return this._resolveChatContext(chat, operationContext);
		}
		const chatKey = chat.toString();
		const backing = this._chatBackings.get(chatKey);
		const target = backing ? this._findSessionBySdkId(backing.sdkSessionId) : undefined;
		if (!backing || !target) {
			throw new Error(`Cold Copilot chat operation requires explicit host context: ${chatKey}`);
		}
		const ownerSession = target.ownerSessionUri;
		return {
			ownerSession: ownerSession,
			ownerSessionId: AgentSession.id(ownerSession),
			ownerRef: target.ownerRef,
			sessionBackedId: isEqual(target.resourceUri, chat) ? undefined : AgentSession.id(target.resourceUri),
			lifetimeId: backing.sdkSessionId,
			provisionalKey: isEqual(target.resourceUri, chat) ? chatKey : AgentSession.id(target.resourceUri),
			resource: target.resourceUri,
			chat,
			chatKey,
			sdkSessionId: backing.sdkSessionId,
			sequencerKey: backing.sdkSessionId,
			target,
			credentials: this._credentialSources.get(chatKey),
			sessionSettings: undefined,
			launchWorkingDirectories: undefined,
			workspaceless: target.workspaceless,
			surface: target.surface,
		};
	}

	/** Legacy truncation may still omit context for a live chat. */
	private _resolveTruncateChatContext(chat: URI, operationContext?: URI | IAgentChatContext): IResolvedCopilotChatContext {
		if (operationContext) {
			return this._resolveChatContext(chat, operationContext);
		}
		const chatKey = chat.toString();
		const backing = this._chatBackings.get(chatKey);
		const target = backing ? this._findSessionBySdkId(backing.sdkSessionId) : undefined;
		if (!backing || !target) {
			throw new Error(`Cold Copilot chat operation requires explicit host context: ${chatKey}`);
		}
		const ownerSession = target.ownerSessionUri;
		return {
			ownerSession: ownerSession,
			ownerSessionId: AgentSession.id(ownerSession),
			ownerRef: target.ownerRef,
			sessionBackedId: isEqual(target.resourceUri, chat) ? undefined : AgentSession.id(target.resourceUri),
			lifetimeId: backing.sdkSessionId,
			provisionalKey: isEqual(target.resourceUri, chat) ? chatKey : AgentSession.id(target.resourceUri),
			resource: target.resourceUri,
			chat,
			chatKey,
			sdkSessionId: backing.sdkSessionId,
			sequencerKey: backing.sdkSessionId,
			target,
			sessionSettings: undefined,
			launchWorkingDirectories: undefined,
			workspaceless: target.workspaceless,
			surface: target.surface,
		};
	}

	private _resolveExplicitChatContext(chat: URI, context: IAgentChatContext): IResolvedCopilotChatContext {
		const chatKey = chat.toString();
		const backing = this._chatBackings.get(chatKey);
		const boundTarget = backing ? this._findSessionBySdkId(backing.sdkSessionId) : undefined;
		const ownerSessionId = AgentSession.id(context.owner.get());
		const sessionStorage = resolveSessionBackedStorage(context, chat);
		const target = boundTarget;
		const sdkSessionId = backing?.sdkSessionId;
		return {
			ownerSession: context.owner.get(),
			ownerSessionId,
			ownerRef: context.owner,
			sessionBackedId: sessionStorage ? AgentSession.id(sessionStorage) : undefined,
			lifetimeId: sdkSessionId ?? chatKey,
			provisionalKey: sessionStorage ? AgentSession.id(sessionStorage) : chatKey,
			resource: context.resource,
			chat,
			chatKey,
			sdkSessionId,
			sequencerKey: sdkSessionId ?? chatKey,
			target,
			credentials: context.credentials ?? this._credentialSources.get(chatKey),
			sessionSettings: context.sessionSettings,
			launchWorkingDirectories: context.launchWorkingDirectories,
			workspaceless: context.workspaceless,
			surface: getChatSurfaceOptions(context.chatSurface),
		};
	}

	private _getRuntimeSlashCommands(sessionId: string, options?: ICopilotRuntimeSlashCommandQueryOptions) {
		const session = this._findSessionChat(this._sessionResourceForCompletions(sessionId)) ?? this._findSessionBySdkId(sessionId);
		if (session) {
			return session.getRuntimeSlashCommands(options) ?? [];
		}

		return this._slashCommandProvider.getSlashCommands(options);
	}

	private _sessionResourceForCompletions(sessionId: string): URI {
		return [...this._chatOwners.values()].map(owner => owner.get()).find(scope => AgentSession.id(scope) === sessionId) ?? AgentSession.uri(this.id, sessionId);
	}

	private async _listPluginMarketplaces(sessionId: string) {
		const session = this._findSessionChat(this._sessionResourceForCompletions(sessionId));
		if (session) {
			return session.listPluginMarketplaces();
		}
		const client = await this._ensureClient();
		return (await client.rpc.plugins.marketplaces.list()).marketplaces;
	}

	private async _listInstalledPlugins(sessionId: string) {
		const client = await this._ensureClient();
		const installedPlugins = (await client.rpc.plugins.list()).plugins;
		const session = this._findSessionChat(this._sessionResourceForCompletions(sessionId));
		if (!session) {
			return installedPlugins;
		}
		const sessionPlugins = await session.listInstalledPlugins();
		if (!sessionPlugins) {
			return installedPlugins;
		}
		const pluginKey = (plugin: (typeof installedPlugins)[number]) =>
			JSON.stringify([plugin.name, plugin.marketplace, plugin.directSourceId, plugin.source]);
		const plugins = new Map(installedPlugins.map(plugin => [pluginKey(plugin), plugin]));
		for (const plugin of sessionPlugins) {
			// Session listings can omit the direct source identity retained by the global installation record.
			const installations = plugin.source !== 'builtin' && plugin.directSourceId === undefined
				? installedPlugins.filter(installed => installed.source !== 'builtin'
					&& installed.name === plugin.name && installed.marketplace === plugin.marketplace)
				: [];
			if (installations.length > 1) {
				continue;
			}
			const installed = installations[0];
			const key = pluginKey(installed ?? plugin);
			const merged = { ...plugins.get(key), ...plugin };
			if (installed?.directSourceId !== undefined) {
				merged.directSourceId = installed.directSourceId;
			}
			plugins.set(key, merged);
		}
		return [...plugins.values()];
	}

	private async _listPluginMarketplacePlugins(sessionId: string): Promise<readonly { readonly name: string; readonly marketplace: string }[]> {
		const session = this._findSessionChat(this._sessionResourceForCompletions(sessionId));
		if (session) {
			return session.listPluginMarketplacePlugins();
		}
		const client = await this._ensureClient();
		const marketplaces = (await client.rpc.plugins.marketplaces.list()).marketplaces
			.filter(marketplace => marketplace.available !== false);
		const catalogs = await Promise.all(marketplaces.map(async marketplace => {
			try {
				return {
					marketplace: marketplace.name,
					plugins: (await client.rpc.plugins.marketplaces.browse({ name: marketplace.name })).plugins,
				};
			} catch (error) {
				this._logService.warn(`[Copilot] Failed to browse plugin marketplace '${marketplace.name}' for completions: ${getErrorMessage(error)}`);
				return { marketplace: marketplace.name, plugins: [] };
			}
		}));
		return catalogs.flatMap(catalog => catalog.plugins.map(plugin => ({
			name: plugin.name,
			marketplace: catalog.marketplace,
		})));
	}

	/**
	 * Chat-addressed surface for the chats within a session.
	 */
	readonly chats: IAgentChats = {
		awaitsTurnStartCheckpoint: true,
		prepareChat: (chat: URI, context: URI | IAgentChatContext): Promise<IAgentPrepareChatResult> => this._prepareChat(chat, context),
		getInputRestriction: (chat: URI): ErrorInfo | undefined => this._readOnlyChatInputErrors.get(chat.toString()),
		prepareTurn: (chat: URI, turnId: string, workingDirectories: readonly URI[] | undefined, context: URI | IAgentChatContext): Promise<void> => this._prepareTurn(chat, turnId, workingDirectories, context),
		warmChat: (chat: URI, context: IAgentChatContext, selection?: IAgentWarmChatSelection): Promise<boolean> => this._warmChat(chat, context, selection),
		noteWarmSkipped: (chat: URI, context: IAgentChatContext, reason: AgentHostPrewarmSkipReason): void => this._noteWarmSkipped(chat, context, reason),
		createChat: (chat: URI, context: URI | IAgentChatContext, options?: IAgentCreateChatOptions): Promise<IAgentCreateChatResult> => {
			this._noteHostCustomizations(context);
			return this._createChat(chat, resolveAgentChatContext(context, chat), options);
		},
		disposeChat: (chatUri: URI, context: URI | IAgentChatContext): Promise<void> => this._disposeChat(chatUri, context),
		canReleaseChat: (chatUri: URI, context: URI | IAgentChatContext): Promise<boolean> => this._canReleaseChat(chatUri, context),
		isChatHeldInUse: (chatUri: URI): boolean => this._findChatByUri(chatUri)?.isHeldInUse === true,
		releaseChat: (chatUri: URI, context: URI | IAgentChatContext, options?: IAgentChatReleaseOptions): Promise<void> => this._releaseChat(chatUri, context, options),
		sendMessage: (chatUri: URI, prompt: string, workingDirectoriesOrDirectory: readonly URI[] | URI | undefined, attachments?: readonly MessageAttachment[], turnId?: string, senderClientId?: string, clientTypeOrContext?: AgentHostClientType | URI | IAgentChatContext, context?: URI | IAgentChatContext): Promise<void> => {
			const workingDirectories = Array.isArray(workingDirectoriesOrDirectory) ? workingDirectoriesOrDirectory : workingDirectoriesOrDirectory ? [workingDirectoriesOrDirectory] : undefined;
			const clientType = typeof clientTypeOrContext === 'string' ? clientTypeOrContext : AgentHostClientType.Unknown;
			const operationContext = context ?? (typeof clientTypeOrContext === 'string' ? undefined : clientTypeOrContext);
			const clientTelemetryContext = URI.isUri(operationContext) ? undefined : operationContext?.clientTelemetryContext;
			return this._sendMessage(chatUri, prompt, attachments, turnId, senderClientId, clientType, workingDirectories, operationContext, clientTelemetryContext);
		},
		abort: (chatUri: URI, context: URI | IAgentChatContext): Promise<void> => {
			return this._abortSession(chatUri, context);
		},
		getModel: (chatUri: URI): ModelSelection | undefined => this._chatBackings.get(chatUri.toString())?.model,
		changeModel: (chatUri: URI, model: ModelSelection, context: URI | IAgentChatContext): Promise<void> => {
			return this._changeModel(chatUri, model, context);
		},
		resumeTurn: (chatUri: URI, turnId: string, context: URI | IAgentChatContext, senderClientId?: string, clientType?: AgentHostClientType): Promise<void> => {
			return this._resumeTurn(chatUri, turnId, context, senderClientId, clientType);
		},
		changeAgent: (chatUri: URI, agent: AgentSelection | undefined, context: URI | IAgentChatContext): Promise<void> => {
			return this._changeAgent(chatUri, agent, context);
		},
		getMessages: (chat: URI, context: URI | IAgentChatContext): Promise<readonly Turn[]> => this._getChatMessages(chat, context),
	};

	getTurnDiagnosticSnapshot(chat: URI, turnId: string): IAgentTurnDiagnosticSnapshot {
		const session = this._findChatByUri(chat);
		if (!session) {
			return { state: 'missingChat' };
		}
		return session.getTurnDiagnosticSnapshot(turnId) ?? { state: 'missingTurn' };
	}

	getTurnTokenUsage(chat: URI, turnId: string, parentToolCallId?: string): IAgentTurnTokenUsage | undefined {
		return this._findChatByUri(chat)?.getTurnTokenUsage(turnId, parentToolCallId);
	}

	getTurnInteraction(chat: URI, turnId: string): ReturnType<NonNullable<IAgent['getTurnInteraction']>> {
		return this._findChatByUri(chat)?.turnInteractionCorrelation.get(turnId);
	}

	recordModelCallTurnCorrelation(chat: URI, modelCallId: string, turnId: string, executingChat?: URI): void {
		const session = this._findChatByUri(chat);
		if (session) {
			const chatIdentity = this._getSessionChatIdentity(session, executingChat);
			const status = session.modelCallTurnCorrelation.record(modelCallId, turnId, chatIdentity);
			if (status !== 'duplicate') {
				this._gitHubTelemetryForwarder.recordModelCallTurnCorrelation(session.sessionId, modelCallId, turnId, status, session.turnInteractionCorrelation.get(turnId));
			}
		}
	}

	/** Creates one exact chat backing: fresh, deferred, imported, or forked. */
	private async _createChat(chat: URI, context: IAgentChatContext, options: IAgentCreateChatOptions = {}): Promise<IAgentCreateChatResult> {
		const scope = context.owner.get();
		const chatKey = chat.toString();
		this._throwIfWorkingDirectoryMutationBlocksChat(scope, chat);
		// A duplicate/reconnect create call for a chat the agent already binds —
		// live (a real running session), provisional/reserved, or restored via
		// `materializeChat` — must never roll back that preexisting binding just
		// because this particular retry fails; only a brand-new chat's own
		// partial state is ours to unwind. Captured before `_rememberChatScope`
		// runs (which re-records the same scope for an idempotent duplicate) so
		// the check reflects what existed walking in, not what this call added.
		const preexisting = this._chatOwners.has(chatKey) || this._chatBackings.has(chatKey) || !!this._findChatByUri(chat);
		this._rememberChatScope(chat, context.owner, context.resource);
		try {
			const resolved = this._resolveExplicitChatContext(chat, context);
			this._captureChatCredential(resolved);
			if (options.deferBacking) {
				return await this._reserveChatBacking(chat, context, options);
			}
			if (options.importConversation) {
				return await this._importChatBacking(chat, context, options);
			}
			return await this._mintChatBacking(chat, context, options);
		} catch (error) {
			if (!preexisting) {
				await this._rollbackFailedChatCreate(chat, scope, !options.workingDirectories?.length);
			}
			throw error;
		}
	}

	/**
	 * Undoes the bookkeeping {@link _createChat} recorded for `chat` before a
	 * create attempt throws (client startup, import/resume, or fork/model/mint
	 * failures), so a failed create never permanently pins the configuration
	 * scope's shared runtime. Without this, the scope recorded by
	 * {@link _rememberChatScope} before the failing operation stays in
	 * {@link _chatScopes} forever, so {@link _remainingChatsForScope} never
	 * reaches zero and the scope's ActiveClient/plugin/MCP state, session
	 * lifetime, host customizations, scratch dir, and trace context leak for
	 * the lifetime of the process.
	 *
	 * Only this chat's own membership/partial state is torn down here; the
	 * scope's provider-owned resources are finalized — the same cleanup a
	 * normal `disposeChat` runs once the last chat is gone — only when no
	 * other chat still shares `scope`, so an earlier successful sibling create
	 * keeps the resources it depends on.
	 *
	 * Callers must only invoke this for a chat that had no preexisting
	 * binding when `_createChat` started; {@link _createChat} itself guards
	 * that, so a duplicate/reconnect create attempt that fails never tears
	 * down the live/provisional/restored binding it found already in place.
	 */
	private async _rollbackFailedChatCreate(chat: URI, scope: URI, workspacelessHint: boolean): Promise<void> {
		const chatKey = chat.toString();
		const scopeId = AgentSession.id(scope);
		// The scope was recorded optimistically before the create attempt; it
		// never produced a backing, so it must stop counting as a live chat.
		this._chatOwners.delete(chatKey);
		this._chatStorageScopes.delete(chatKey);
		// A partially-completed reserve/import can record a backing before the
		// operation that follows it fails (e.g. `_resumeSession` records one
		// unconditionally before resuming) — drop any such ghost entry.
		this._chatBackings.delete(chatKey);
		this._modelRouterGuidance.forget(chatKey);
		this._pendingModelSelections.delete(chatKey);
		this._extensionSessionApprovals.delete(chatKey);
		this._persistedChatHistory.delete(chatKey);
		this._credentialSources.delete(chatKey);
		this._credentialPins.delete(chatKey);
		this._preparedCredentials.delete(chatKey);
		const scoped = this._scopedClients.get(chatKey);
		if (scoped) {
			await scoped.stop();
			this._scopedClients.deleteAndDispose(chatKey);
		}
		// Drop this chat's membership from the scope's ActiveClient, if any was
		// claimed before the failure (a no-op otherwise).
		this._activeClients.get(scope)?.removeChat(chat);
		try {
			// No other chat still shares this scope: run the same provider-owned
			// cleanup a normal `disposeChat` runs once the last chat is gone.
			if (this._remainingChatsForScope(scope) === 0) {
				await this._finalizeConfigurationScope(scope, scopeId, workspacelessHint);
			}
		} catch (cleanupError) {
			this._logService.warn(`[Copilot] Failed to finalize configuration scope ${scope.toString()} after a failed chat creation: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
		}
	}

	prepareSessionForEnvironmentPublication(session: URI, token: CancellationToken): Promise<void> {
		return this._sessionSync.prepareForPublication(session, token);
	}

	/** Reserves an SDK id now and defers real session creation to the first send. */
	private async _reserveChatBacking(chat: URI, context: IAgentChatContext, options: IAgentCreateChatOptions): Promise<IAgentCreateChatResult> {
		const session = context.owner.get();
		const sessionId = AgentSession.id(session);
		this._logService.info(`[Copilot] Creating chat ${chat.toString()} with a deferred backing... ${options.model ? `model=${options.model.id}` : ''}`);
		// No working directory means a workspace-less chat that runs in a stable scratch dir.
		const isWorkspaceless = !options.workingDirectories?.length;
		const workingDirectory = await this._resolveCreateWorkingDirectory(options, sessionId, isWorkspaceless);
		if (!this._credentialSources.has(chat.toString())) {
			await this._ensureClient();
		}
		// Keyed by the storage the chat records, not its owner, so a later owner change still finds it and a
		// peer's reservation never shares its session's key.
		const sessionStorage = resolveSessionBackedStorage(context, chat);
		const reservationKey = sessionStorage ? AgentSession.id(sessionStorage) : chat.toString();
		const reserved = this._provisionalSessions.get(reservationKey);

		// Idempotency: a duplicate creation for a chat that has already been
		// promoted to a real SDK session (or restored from disk) is a no-op; we
		// return the non-provisional result so the caller doesn't re-fire
		// `SessionAdded`. This guards against client retries that race a
		// successful first message. An unclaimed warm runtime is live but not
		// materialized, so a retry keeps the provisional reservation below and
		// still syncs the retrying client's tools and customizations.
		const existing = this._findChatByUri(chat);
		if (existing && reserved?.earlyLaunch?.launch.session !== existing) {
			this._logService.info(`[Copilot] createChat is a no-op: chat ${chat.toString()} is already backed by a live runtime`);
			const project = await (workingDirectory.scheme === Schemas.file ? projectFromCopilotContext({ cwd: workingDirectory.fsPath }, this._gitService) : Promise.resolve(undefined));
			return {
				resolvedWorkingDirectory: workingDirectory,
				...(project ? { project } : {}),
				...this._chatBackingResult(sessionId, { sdkSessionId: existing.sessionId }),
			};
		}

		// Idempotent: a duplicate creation for a chat whose backing is still
		// reserved (e.g. a client retried on reconnect with the same URI) keeps
		// the existing record. We deliberately do NOT overwrite `model` or
		// `workingDirectory`: a re-create payload from a fresh connection sends
		// the eager-create defaults (model: undefined, the same workingDirectory),
		// which would clobber the user's selections accumulated since the
		// original create. The active-client / plugin sync below still runs so
		// the new connection's claim takes effect.

		// Seed active-client snapshot if the client claimed it eagerly. This
		// runs identically for reserved and real backings; the SDK side of
		// activeClient state isn't engaged until materialization.
		if (options.activeClient) {
			const ac = this._getOrCreateActiveClient(session, workingDirectory);
			// Multi-root: anchor discovery to the additional (non-primary) roots too, so a
			// still-provisional (pre-send) chat surfaces customizations from every folder — not
			// just the primary. Empty when single-root / gated off (byte-identical).
			ac.pluginController.setAdditionalDirectories(this._additionalCustomizationDirectories(options.workingDirectories));
			const seeded = options.activeClient;
			ac.toolSet.set(seeded.clientId, seeded.tools);
			ac.getOrCreateHandle(seeded.clientId, seeded.displayName);
			// A freshly-created session has exactly one chat — the exact target
			// the host provisioned it with — so seed the eager claimant's
			// membership with it. The host's first `getOrCreateActiveClient`
			// fan-out for a peer chat adds to this incrementally.
			this._adoptClientChat(ac, seeded.clientId, chat);
			if (seeded.customizations !== undefined) {
				// Eager pre-send claim: no session-state listener is hooked up
				// yet, so suppress action events. The session reads the final
				// view via its initial snapshot once it materializes.
				// A warm session already listens for these events, so its updates publish normally.
				await ac.pluginController.sync(seeded.clientId, seeded.customizations, { quiet: !reserved?.earlyLaunch });
			}
		}

		// Compute project metadata cheaply from the original working dir.
		// Worktrees aren't created until materialization, so the project is
		// reported relative to the user's chosen folder.
		const project = await (workingDirectory.scheme === Schemas.file ? projectFromCopilotContext({ cwd: workingDirectory.fsPath }, this._gitService) : Promise.resolve(undefined));

		const sdkSessionId = reserved?.sdkSessionId ?? (
			sessionStorage && isEqual(sessionStorage, session)
				&& (isWorkspaceless ? options.sessionSyncWorkspace?.kind === 'workspaceless' : options.workingDirectories?.length === 1)
				&& workingDirectory.scheme === Schemas.file
				&& !options.isEphemeral && !options.isInlineChatSurface && !options.hasScopedEditSurface
				&& !context.credentials && !this._credentialSources.has(chat.toString()) && !this._gitHubEndpointService.getEnterpriseHost()
				&& await this._sessionSync.reserve(session, options.sessionSyncWorkspace)
				? sessionId : generateUuid()
		);
		if (!reserved) {
			this._resetSessionLifetime(sessionId);
			this._provisionalSessions.set(reservationKey, {
				sessionId: reservationKey,
				sdkSessionId,
				sessionUri: session,
				chat,
				isEphemeral: options.isEphemeral === true,
				hasScopedEditSurface: options.hasScopedEditSurface === true,
				isInlineChatSurface: options.isInlineChatSurface === true,
				workingDirectory,
				workingDirectories: options.workingDirectories,
				model: options.model,
				agent: options.agent,
				project,
				workspaceless: isWorkspaceless,
			});
			this._chatBackings.set(chat.toString(), { sdkSessionId, ...(options.model ? { model: options.model } : {}) });
		}

		this._logService.info(`[Copilot] Chat created; its backing stays deferred until the first send: ${session.toString()}`);
		return {
			resolvedWorkingDirectory: workingDirectory,
			provisional: true,
			...(project ? { project } : {}),
			...this._chatBackingResult(sessionId, { sdkSessionId }),
		};
	}

	private async _resumeTurn(chat: URI, turnId: string, operationContext: URI | IAgentChatContext, senderClientId?: string, clientType = AgentHostClientType.Unknown): Promise<void> {
		try {
			await this._resumeTurnOnce(chat, turnId, operationContext, senderClientId, clientType);
		} catch (error) {
			const recovery = await this._handleChatOperationFailure(error, 'resumeTurn', chat, turnId, operationContext);
			if (recovery?.failedTurnIds.has(turnId)) {
				return;
			}
			throw error;
		}
	}

	private async _resumeTurnOnce(chat: URI, turnId: string, operationContext: URI | IAgentChatContext, senderClientId?: string, clientType = AgentHostClientType.Unknown): Promise<void> {
		const context = this._resolveChatContext(chat, operationContext);
		const clientTelemetryContext = URI.isUri(operationContext) ? undefined : operationContext.clientTelemetryContext;
		const stageRecorder = URI.isUri(operationContext) ? undefined : operationContext.sendStageRecorder;
		await this._queueChatTurn(context, 'resumeTurn', turnId, async token => {
			const beforePin = this._resolveChatContext(chat, operationContext);
			const credential = this._captureChatCredential(beforePin, turnId);
			await this._applyChatCredentialBoundary(beforePin, credential, turnId);
			const current = this._resolveChatContext(chat, operationContext);
			this._getOrCreateActiveClient(current.ownerSession, undefined).setPreferredClient(current.chatKey, senderClientId);
			const cachedEntry = current.target;
			let entry = cachedEntry ?? await this._ensureResolvedChatSession(current);
			if (!entry) {
				throw new Error(`[Copilot] resumeTurn for unknown chat: ${chat.toString()}`);
			}
			entry = await this._refreshSessionConfiguration(current, entry, undefined, { operation: 'resumeTurn', allowRestart: 'always', turnId, token });
			entry = await this._catchUpExtensionsForTurn(current, entry, undefined, { operation: 'resumeTurn', allowRestart: 'whenIdle', turnId, token });
			// The refresh already compared a warm runtime it left in place with the stored directory.
			if (entry !== cachedEntry) {
				await this._assertTurnWorkingDirectory(current, entry);
			}
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			if (credential) {
				entry.assertScopedCredential(credential);
			}
			// A turn that ended because its model source was unavailable resumes on the same model, once it's available again.
			await this._reselectUnavailableModelSource(current, entry, token);
			await this._catchUpExtensionsUntilCurrent(entry, token);
			await entry.resume(turnId, this._resolveSdkMode(current.ownerSession, current.chat), senderClientId, clientType, clientTelemetryContext, !URI.isUri(operationContext) && operationContext.agentMergeTurn === true, stageRecorder);
			if (!token.isCancellationRequested) {
				this._deliverPendingSteering(chat, entry);
			}
		});
	}

	/** Mints the chat's backing from an imported conversation supplied by Agent Host. */
	private async _importChatBacking(chat: URI, context: IAgentChatContext, options: IAgentCreateChatOptions): Promise<IAgentCreateChatResult> {
		const startedAt = Date.now();
		let step: ConversationImportStep = 'prepare';
		const log = (outcome: ConversationImportEvent['outcome'], error?: unknown) => this._telemetryService.publicLog2<ConversationImportEvent, ConversationImportClassification>('agentHost.conversationImport', {
			outcome,
			failedStep: outcome === 'failed' ? step : 'none',
			errorCode: outcome === 'failed' ? conversationImportErrorCode(error) : 'none',
			turns: options.importConversation?.turns.length ?? 0,
			durationMs: Math.max(0, Date.now() - startedAt),
		});
		try {
			const session = context.owner.get();
			const sessionId = AgentSession.id(session);
			const credentialContext = this._resolveExplicitChatContext(chat, context);
			await this._applyChatCredentialBoundary(credentialContext, this._captureChatCredential(credentialContext));
			const workingDirectory = await this._resolveCreateWorkingDirectory(options, sessionId, !options.workingDirectories?.length);
			step = 'startClient';
			await this._ensureClientForChat(chat, workingDirectory);
			if (!this._findSessionBySdkId(sessionId) && !this._provisionalSessions.has(sessionId)) {
				this._resetSessionLifetime(sessionId);
			}
			// Thread the exact target `chat` through so the creation binds the
			// imported conversation directly during resume.
			const result = await this._importConversation(options, sessionId, workingDirectory, chat, current => { step = current; });
			log('succeeded');
			return result;
		} catch (error) {
			log(isCancellationError(error) ? 'cancelled' : 'failed', error);
			throw error;
		}
	}

	/** Seeds an imported conversation into the SDK store, then resumes it as a live editable chat. */
	private async _importConversation(options: IAgentCreateChatOptions, sessionId: string, workingDirectory: URI, chat: URI, onStep: (step: ConversationImportStep) => void = () => { }): Promise<IAgentCreateChatResult> {
		const importConfig = options.importConversation!;
		const sessionUri = AgentSession.uri(this.id, sessionId);
		return this._queueSession(sessionId, async () => {
			this._copilotChatDiscovery.ignoreSession(sessionId);
			this._logService.info(`[Copilot] Importing conversation into session ${sessionId} (${importConfig.turns.length} turns)`);
			const model = importConfig.model ?? options.model;

			// Translate the conversation and seed it at the CLI's native
			// per-session store so a normal resume reconstitutes editable turns.
			// Detect the project concurrently with the (independent) event-log write
			// so the git probe and file I/O overlap on the session-creation path.
			const projectPromise = workingDirectory.scheme === Schemas.file ? projectFromCopilotContext({ cwd: workingDirectory.fsPath }, this._gitService) : Promise.resolve(undefined);
			const eventsPath = resourceJoinPath(this._copilotHomeService.home, 'session-state', sessionId, 'events.jsonl').fsPath;
			const responses: { turnId: string; responseId: string; parts: readonly StoredAssistantResponsePart[] }[] = [];
			onStep('writeEventLog');
			const jsonl = buildSessionEventLogFromTurns(importConfig.turns, {
				sessionId,
				workingDirectory: createCopilotSessionPathMapper(toCopilotWorkspace(workingDirectory), resourceJoinPath(this._copilotHomeService.home, 'session-state', sessionId)).rootSdkPath,
				model: model?.id,
				onAssistantMessage: (turnId, responseId, parts) => {
					if (parts.some(part => part.kind === ResponsePartKind.Reasoning)) {
						responses.push({ turnId, responseId, parts });
					}
				},
			});
			await fs.mkdir(dirname(eventsPath), { recursive: true });
			await fs.writeFile(eventsPath, jsonl, 'utf8');
			// The event log does not record usage, so imported usage is saved the way live
			// usage is: keyed by the turn's id, which is its `user.message` event id.
			const usages = importConfig.turns.filter(turn => isUUID(turn.id) && hasReportedUsage(turn.usage));
			// The event log's timestamps are synthesized, so record the real durations for the replay.
			const durations = serializeImportedTurnDurations(importConfig.turns);
			// A replay regenerates tool-call messages and confirmations, so record the originals.
			const toolCalls = serializeImportedToolCalls(importConfig.turns);
			if (responses.length || usages.length || durations || toolCalls) {
				onStep('saveSessionData');
				const reference = this._sessionDataService.openDatabase(this._resolveChatStorageScope(chat));
				try {
					for (const response of responses) {
						await reference.object.setAssistantResponseParts(response.turnId, response.responseId, response.parts);
					}
					for (const turn of usages) {
						await reference.object.setTurnUsage(turn.id, JSON.stringify(turn.usage));
					}
					if (durations) {
						await reference.object.setMetadata(IMPORTED_TURN_DURATIONS_DB_KEY, durations);
					}
					if (toolCalls) {
						await reference.object.setMetadata(IMPORTED_TOOL_CALLS_DB_KEY, toolCalls);
					}
				} finally {
					reference.dispose();
				}
			}

			// Persist metadata before resume so `_resumeSession` can resolve the
			// working directory and model.
			onStep('storeMetadata');
			const project = await projectPromise;
			await this._storeSessionMetadata(sessionMetadataScope(sessionUri), model, workingDirectory, options.workingDirectories ?? ([workingDirectory]), workingDirectory, project);
			if (options.agent !== undefined) {
				await this._storeSessionAgentMetadata(sessionUri, options.agent);
			}

			// Resume so the SDK loads the seeded history as editable turns. The
			// seeded event log lives at the session's own SDK id, so the resume
			// records that exact backing for the target chat.
			onStep('resume');
			const imported = await this._resumeSession(sessionId, chat, undefined);
			this._logService.info(`[Copilot] Imported session created: ${sessionUri.toString()}`);
			return {
				resolvedWorkingDirectory: workingDirectory,
				...(project ? { project } : {}),
				...this._chatBackingResult(sessionId, { sdkSessionId: imported.sessionId }),
			};
		});
	}

	/** Absolute path of an extension-host Copilot CLI sidecar file for `sessionId`. */
	private _extensionHostCliSidecarPath(sessionId: string, fileName: string): string {
		return resourceJoinPath(this._copilotHomeService.home, 'session-state', sessionId, fileName).fsPath;
	}

	/** Memoizes the (stable) marker read so repeated `listSessions` calls don't re-read the disk. */
	private readonly _extensionHostCliMarkerCache = new Map<string, Promise<IExtensionHostCliMarkerRead>>();

	private async _readExtensionHostCliMarkerFromDisk(sessionId: string): Promise<IExtensionHostCliMarkerRead> {
		try {
			const marker = parseExtensionHostCliMarker(await fs.readFile(this._extensionHostCliSidecarPath(sessionId, EXTENSION_HOST_CLI_MARKER_FILE), 'utf8'));
			if (!marker) {
				this._logService.warn(`[Copilot] Invalid extension-host marker for ${sessionId}`);
			}
			return extensionHostCliMarkerRead(marker);
		} catch (error) {
			const missing = getErrorCode(error) === 'ENOENT';
			if (!missing) {
				this._logService.warn(`[Copilot] Failed to read extension-host marker for ${sessionId}`, error);
			}
			return {
				marker: undefined,
				diagnostics: {
					markerStatus: missing ? 'missing' : 'readError',
					provenance: 'unknown',
					markerFromCache: false,
					...(missing ? {} : { errorCode: getErrorCode(error), errorMessage: getErrorCode(error) === 'ERR_INVALID_ARG_VALUE' ? 'Invalid session marker path' : getErrorMessage(error) }),
				},
			};
		}
	}

	private async _readExtensionHostCliMarkerWithDiagnostics(sessionId: string): Promise<IExtensionHostCliMarkerRead> {
		let cached = this._extensionHostCliMarkerCache.get(sessionId);
		const markerFromCache = cached !== undefined;
		if (!cached) {
			cached = this._readExtensionHostCliMarkerFromDisk(sessionId);
			this._extensionHostCliMarkerCache.set(sessionId, cached);
			// Only a successful read is durable. The extension host may write the
			// marker after this probe (a session created while the host is running),
			// so memoizing the miss would classify it as non-adoptable until restart.
			const pending = cached;
			void pending.then(({ marker }) => {
				if (marker === undefined && this._extensionHostCliMarkerCache.get(sessionId) === pending) {
					this._extensionHostCliMarkerCache.delete(sessionId);
				}
			});
		}
		const result = await cached;
		return { ...result, diagnostics: { ...result.diagnostics, markerFromCache } };
	}

	private async _getLegacyDeclineDiagnostics(sessionId: string, read: IExtensionHostCliMarkerRead): Promise<NonNullable<IAgentChatAdoptionResult['diagnostics']>> {
		const sessionIdStatus = !sessionId ? 'empty'
			: /[\x00-\x1f\x7f]/.test(sessionId) ? 'controlCharacters'
				: /[/\\]/.test(sessionId) ? 'pathSeparators'
					: sessionId === '.' || sessionId === '..' ? 'dotSegment' : 'opaque';
		const origin = read.marker?.origin;
		const diagnostics: NonNullable<IAgentChatAdoptionResult['diagnostics']> = {
			...read.diagnostics,
			markerOrigin: !read.marker ? 'unavailable' : origin === undefined ? 'missing'
				: origin === 'vscode' || origin === 'other' ? origin
					: typeof origin === 'string' ? 'unrecognized' : 'invalidType',
			sessionIdStatus,
			copilotHomeSource: this._copilotHomeService.source,
			sessionStateRootStatus: 'notChecked',
			sessionDirectoryStatus: 'notChecked',
			eventsFileStatus: 'notChecked',
			workspaceMetadataStatus: 'notChecked',
			lastKnownClient: 'unavailable',
			...(sessionIdStatus === 'opaque' ? await this._readLegacyClientMetadata(sessionId) : {}),
		};
		// Probe only missing/misplaced storage, never following suspicious identifiers for diagnostic I/O.
		if ((read.diagnostics.markerStatus !== 'missing' && read.diagnostics.errorCode !== 'ENOTDIR') || sessionIdStatus !== 'opaque') {
			return diagnostics;
		}
		const root = resourceJoinPath(this._copilotHomeService.home, 'session-state').fsPath;
		const sessionStateRootStatus = await this._getLegacyStoragePathStatus(root);
		const sessionDirectoryStatus = sessionStateRootStatus === 'directory' ? await this._getLegacyStoragePathStatus(join(root, sessionId)) : 'notChecked';
		const eventsFileStatus = sessionDirectoryStatus === 'directory' ? await this._getLegacyStoragePathStatus(join(root, sessionId, 'events.jsonl')) : 'notChecked';
		return { ...diagnostics, sessionStateRootStatus, sessionDirectoryStatus, eventsFileStatus };
	}

	private async _readLegacyClientMetadata(sessionId: string, open: typeof fs.open = fs.open): Promise<Pick<NonNullable<IAgentChatAdoptionResult['diagnostics']>, 'workspaceMetadataStatus' | 'lastKnownClient'>> {
		const maxBytes = 16 * 1024;
		try {
			const path = this._extensionHostCliSidecarPath(sessionId, 'workspace.yaml');
			const stat = await fs.lstat(path);
			if (!stat.isFile()) {
				return { workspaceMetadataStatus: 'notFile' };
			}
			if (stat.size > maxBytes) {
				return { workspaceMetadataStatus: 'tooLarge' };
			}
			const file = await open(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
			let text: string;
			try {
				const openedStat = await file.stat();
				if (!openedStat.isFile()) {
					return { workspaceMetadataStatus: 'notFile' };
				}
				// Windows lacks O_NOFOLLOW; reject a switched target before reading from the descriptor.
				if (openedStat.dev !== stat.dev || openedStat.ino !== stat.ino) {
					this._logService.warn('[Copilot] Workspace metadata changed during legacy client diagnostics');
					return { workspaceMetadataStatus: 'readError' };
				}
				if (openedStat.size > maxBytes) {
					return { workspaceMetadataStatus: 'tooLarge' };
				}
				const buffer = Buffer.alloc(maxBytes + 1);
				let length = 0;
				while (length < buffer.length) {
					const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
					if (bytesRead === 0) {
						break;
					}
					length += bytesRead;
				}
				if (length > maxBytes) {
					return { workspaceMetadataStatus: 'tooLarge' };
				}
				text = buffer.toString('utf8', 0, length);
			} finally {
				await file.close();
			}
			const errors: YamlParseError[] = [];
			const metadata = parseYaml(text.replace(/^\uFEFF/, ''), errors);
			if (errors.length > 0 || metadata?.type !== 'map') {
				this._logService.warn('[Copilot] Invalid workspace metadata for legacy client diagnostics');
				return { workspaceMetadataStatus: 'invalid' };
			}
			const client = metadata.properties.find(property => property.key.value === 'client_name')?.value;
			const value = client?.type === 'scalar' ? client.value : undefined;
			return {
				workspaceMetadataStatus: 'valid',
				lastKnownClient: !client ? 'missing' : client.type !== 'scalar' ? 'invalidType'
					: value === 'vscode' || value === AGENT_HOST_COPILOT_CLIENT_NAME ? value
						: value === 'github/cli' ? 'github-cli'
							: value === 'github/autopilot' ? 'github-autopilot' : 'unrecognized',
			};
		} catch (error) {
			if (getErrorCode(error) === 'ENOENT') {
				return { workspaceMetadataStatus: 'missing' };
			}
			this._logService.warn('[Copilot] Failed to read workspace metadata for legacy client diagnostics', getErrorCode(error));
			return { workspaceMetadataStatus: 'readError' };
		}
	}

	private async _getLegacyStoragePathStatus(path: string): Promise<NonNullable<NonNullable<IAgentChatAdoptionResult['diagnostics']>['sessionDirectoryStatus']>> {
		try {
			const stat = await fs.stat(path);
			return stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other';
		} catch (error) {
			if (getErrorCode(error) === 'ENOENT') {
				return 'missing';
			}
			this._logService.warn('[Copilot] Failed to inspect legacy session storage', getErrorCode(error));
			return 'readError';
		}
	}

	private _legacyMarkerFallback: Promise<void> | undefined;

	/**
	 * Restores, once per host process, the per-session markers of VS Code
	 * sessions the extension host recorded only in its bulk metadata files: the
	 * shared one in the Copilot home and the older per-install one in this
	 * install's `globalStorage` (on a remote, the server's). This covers machines
	 * where the extension's own backfill never ran. Never fails: an error leaves
	 * those sessions un-adoptable, as before.
	 */
	private _restoreLegacyMarkersOnce(): Promise<void> {
		// Memoized for the process, so it must never reject: that would stop discovery and every later adoption.
		return this._legacyMarkerFallback ??= this._restoreLegacyMarkers().catch(error => {
			this._logService.warn('[Copilot] Failed to restore extension-host markers from bulk metadata', error);
		});
	}

	private async _restoreLegacyMarkers(): Promise<void> {
		const startTime = Date.now();
		const settingsHome: URI | undefined = this._environmentService.appSettingsHome;
		const result = await restoreMissingLegacyMarkers(
			resourceJoinPath(this._copilotHomeService.home, 'session-state').fsPath,
			resourceJoinPath(this._copilotHomeService.home, EXTENSION_HOST_CLI_SHARED_BULK_FILE).fsPath,
			settingsHome ? resourceJoinPath(settingsHome, ...EXTENSION_HOST_CLI_PER_INSTALL_BULK_FILE).fsPath : undefined,
			EXTENSION_HOST_CLI_MARKER_FILE,
			this._logService,
		);
		if (result.sharedBulkFile === 'missing' && result.perInstallBulkFile === 'missing') {
			return;
		}
		this._logService.info(`[Copilot] Restored extension-host markers from bulk metadata: shared=${result.sharedBulkFile}, perInstall=${result.perInstallBulkFile}, candidates=${result.candidates}, notVSCode=${result.notVSCode}, exists=${result.exists}, missingSessionDirectory=${result.missingSessionDirectory}, written=${result.written}, failed=${result.failed}`);
		this._telemetryService.publicLog2<LegacyMarkerFallbackEvent, LegacyMarkerFallbackClassification>('agentHost.legacyCopilotCliMarkerFallback', {
			sharedBulkFile: result.sharedBulkFile,
			perInstallBulkFile: result.perInstallBulkFile,
			candidateCount: result.candidates,
			notVSCodeCount: result.notVSCode,
			existingFileCount: result.exists,
			missingSessionDirectoryCount: result.missingSessionDirectory,
			writtenCount: result.written,
			failedCount: result.failed,
			durationMs: Date.now() - startTime,
		});
	}

	private async _readExtensionHostCliMarker(sessionId: string): Promise<IExtensionHostCliMarker | undefined> {
		return (await this._readExtensionHostCliMarkerWithDiagnostics(sessionId)).marker;
	}

	private async _isExtensionHostCliSession(sessionId: string): Promise<boolean> {
		return isExtensionHostCliMarker(await this._readExtensionHostCliMarker(sessionId));
	}

	/** Stable timestamps from an extension-host marker or its file stats when the SDK has no metadata entry. */
	private async _readExtensionHostCliMarkerTimestamps(sessionId: string, marker?: IExtensionHostCliMarker): Promise<Pick<IAgentChatMetadata, 'startTime' | 'modifiedTime'> | undefined> {
		const created = typeof marker?.created === 'number' && Number.isFinite(marker.created) ? marker.created : undefined;
		const modified = typeof marker?.modified === 'number' && Number.isFinite(marker.modified) ? marker.modified : undefined;
		if (created !== undefined || modified !== undefined) {
			const startTime = created ?? modified!;
			return { startTime, modifiedTime: modified ?? startTime };
		}
		try {
			const stat = await fs.stat(this._extensionHostCliSidecarPath(sessionId, EXTENSION_HOST_CLI_MARKER_FILE));
			const modifiedTime = Math.round(stat.mtimeMs);
			const startTime = stat.birthtimeMs > 0 && stat.birthtimeMs <= stat.mtimeMs ? Math.round(stat.birthtimeMs) : modifiedTime;
			return { startTime, modifiedTime };
		} catch {
			return undefined;
		}
	}

	/** Reads the marker from disk, bypassing the cache, for its mutable fields. */
	private async _readExtensionHostCliMarkerUncached(sessionId: string): Promise<IExtensionHostCliMarkerRead> {
		const pending = this._readExtensionHostCliMarkerFromDisk(sessionId);
		this._extensionHostCliMarkerCache.set(sessionId, pending);
		const result = await pending;
		if (!result.marker && this._extensionHostCliMarkerCache.get(sessionId) === pending) {
			this._extensionHostCliMarkerCache.delete(sessionId);
		}
		return result;
	}

	/** Reads a legacy extension-host Copilot CLI custom title, if present. */
	private async _readExtensionHostCliCustomTitle(sessionId: string): Promise<string | undefined> {
		const title = (await this._readExtensionHostCliMarker(sessionId))?.customTitle;
		return typeof title === 'string' && title.trim() ? title : undefined;
	}

	/**
	 * Whether the user archived this session in the extension host list, or
	 * `undefined` when the current state cannot be established (unreadable or
	 * malformed marker, or one that no longer identifies a VS Code legacy chat).
	 * Callers that would commit to the state must not treat that as unarchived.
	 */
	private async _readExtensionHostCliArchiveState(sessionId: string): Promise<{ archived: boolean | undefined; diagnostics: IExtensionHostCliMarkerRead['diagnostics'] }> {
		// Archive state is toggled in the extension host while this agent runs, so it
		// cannot be served from the marker cache, which memoizes successful reads.
		const { marker, diagnostics } = await this._readExtensionHostCliMarkerUncached(sessionId);
		return { archived: isExtensionHostCliMarker(marker) ? marker?.archived === true : undefined, diagnostics };
	}

	/** Classifies `path` as an existing directory, confirmed absent/non-directory, or transiently inaccessible. */
	private async _checkDirectoryStatus(path: string): Promise<'directory' | 'missing' | 'inaccessible'> {
		try {
			return (await fs.stat(path)).isDirectory() ? 'directory' : 'missing';
		} catch (error) {
			const code = getErrorCode(error);
			return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'inaccessible';
		}
	}

	/** Whether `path` is a directory that still exists on disk. */
	private async _isExistingDirectory(path: string): Promise<boolean> {
		return (await this._checkDirectoryStatus(path)) === 'directory';
	}

	/**
	 * Resolves the first existing working directory recorded by the SDK or the
	 * extension-host marker, while distinguishing confirmed missing paths from
	 * transient/access errors so a temporary failure never triggers a one-way
	 * fallback into scratch storage.
	 */
	private async _resolveLegacyWorkingDirectory(sessionId: string, sdkWorkingDirectory: string | undefined): Promise<{ directory?: URI; hasInaccessibleCandidate: boolean }> {
		let hasInaccessibleCandidate = false;
		if (sdkWorkingDirectory) {
			const status = await this._checkDirectoryStatus(sdkWorkingDirectory);
			if (status === 'directory') {
				return { directory: URI.file(sdkWorkingDirectory), hasInaccessibleCandidate: false };
			}
			if (status === 'inaccessible') {
				hasInaccessibleCandidate = true;
			}
		}
		for (const candidate of extensionHostCliWorkingDirectoryPaths(await this._readExtensionHostCliMarker(sessionId))) {
			const status = await this._checkDirectoryStatus(candidate);
			if (status === 'directory') {
				return { directory: URI.file(candidate), hasInaccessibleCandidate: false };
			}
			if (status === 'inaccessible') {
				hasInaccessibleCandidate = true;
			}
		}
		return { directory: undefined, hasInaccessibleCandidate };
	}

	/**
	 * Worktree identity the extension host recorded, so the migrated session diffs
	 * against the same base branch the worktree was branched from. Returned when the
	 * repository still exists, covering two cases:
	 *
	 * - The checkout is gone: resume recreates the worktree from this, matching how
	 *   a natively worktree-isolated session recovers.
	 * - The checkout still exists but the marker carries a base branch: the recorded
	 *   base is authoritative and independent of `refs/remotes/origin/HEAD`, which is
	 *   the only source the probe-based bridge ({@link IAgentHostWorktreeIsolation.adoptExistingWorktreeMetadata})
	 *   has. Without this, a worktree session in a repository with no remote (or no
	 *   `origin/HEAD`) persists no base branch, so its Branch Changes diff falls back
	 *   to `HEAD` and every committed-on-branch change is invisible (#333642).
	 *
	 * A still-existing checkout whose marker has no base branch is left to the
	 * probe-based bridge so the pre-existing `origin/HEAD` fallback is preserved.
	 */
	private async _extensionHostCliAdoptedWorktree(sessionId: string): Promise<{ worktree?: IAgentAdoptedWorktree; hasInaccessibleCandidate: boolean }> {
		const worktree = (await this._readExtensionHostCliMarker(sessionId))?.worktreeProperties;
		if (!worktree?.worktreePath || !worktree.repositoryPath || !worktree.branchName) {
			return { hasInaccessibleCandidate: false };
		}
		const repoStatus = await this._checkDirectoryStatus(worktree.repositoryPath);
		if (repoStatus !== 'directory') {
			return { hasInaccessibleCandidate: repoStatus === 'inaccessible' };
		}
		// The checkout still exists: only take over from the probe-based bridge when
		// the marker gives us an authoritative base branch to persist; otherwise let
		// the probe resolve it (e.g. from `origin/HEAD`) exactly as before.
		const worktreeStatus = await this._checkDirectoryStatus(worktree.worktreePath);
		if (worktreeStatus === 'inaccessible') {
			return { hasInaccessibleCandidate: true };
		}
		if (worktreeStatus === 'directory' && !worktree.baseBranchName) {
			return { hasInaccessibleCandidate: false };
		}
		return {
			worktree: {
				branchName: worktree.branchName,
				baseBranch: worktree.baseBranchName,
				worktreePath: URI.file(worktree.worktreePath),
				repositoryRoot: URI.file(worktree.repositoryPath),
			},
			hasInaccessibleCandidate: false,
		};
	}

	/** The worktree the extension host recorded for a session the Agent Host has not adopted. */
	async readLegacyChatWorktree(session: URI): Promise<IAgentAdoptedWorktree | undefined> {
		if (!AgentSession.isCanonical(session)) {
			return undefined;
		}
		// Adoption records the worktree in the host's own metadata, which then owns its removal.
		if ((await this._readStoredSessionMetadata(sessionMetadataScope(session)))?.workingDirectory) {
			return undefined;
		}
		const sessionId = AgentSession.id(session);
		const marker = await this._readExtensionHostCliMarker(sessionId);
		const worktree = isExtensionHostCliMarker(marker) ? marker?.worktreeProperties : undefined;
		if (!worktree?.worktreePath || !worktree.repositoryPath || !worktree.branchName) {
			return undefined;
		}
		if (await this._isLegacyWorktreeUsedByAnotherSession(sessionId, URI.file(worktree.worktreePath))) {
			this._logService.info(`[Copilot] Keeping the worktree of deleted legacy session ${sessionId}: another session recorded by the extension host still uses it`);
			return undefined;
		}
		return {
			branchName: worktree.branchName,
			baseBranch: worktree.baseBranchName,
			worktreePath: URI.file(worktree.worktreePath),
			repositoryRoot: URI.file(worktree.repositoryPath),
		};
	}

	/**
	 * Whether another session the extension host recorded works in `worktree`
	 * and is not archived, as the extension host checked before deleting a
	 * worktree. Read from the markers on disk rather than the host's registry,
	 * which discovery may not have filled yet. `true` when that cannot be
	 * established, which keeps the folder.
	 */
	private async _isLegacyWorktreeUsedByAnotherSession(sessionId: string, worktree: URI): Promise<boolean> {
		const root = resourceJoinPath(this._copilotHomeService.home, 'session-state').fsPath;
		let sessionIds: string[];
		try {
			sessionIds = (await fs.readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name !== sessionId).map(entry => entry.name);
		} catch (error) {
			this._logService.warn(`[Copilot] Failed to list legacy sessions sharing the worktree of ${sessionId}; keeping it`, error);
			return true;
		}
		const limiter = new Limiter<boolean>(16);
		const usages = await Promise.all(sessionIds.map(id => limiter.queue(async () => {
			let raw: string;
			try {
				raw = await fs.readFile(join(root, id, EXTENSION_HOST_CLI_MARKER_FILE), 'utf8');
			} catch (error) {
				const code = getErrorCode(error);
				return code !== 'ENOENT' && code !== 'ENOTDIR';
			}
			const marker = parseExtensionHostCliMarker(raw);
			return !!marker && marker.archived !== true
				&& extensionHostCliWorkingDirectoryPaths(marker).some(path => extUriBiasedIgnorePathCase.isEqualOrParent(URI.file(path), worktree));
		})));
		return usages.some(used => used);
	}

	/**
	 * Repairs durable metadata on a legacy Copilot CLI session adopted by a build
	 * that predates it. Keyed off the extension-host marker, so it never claims a
	 * native session. Backfills, when missing:
	 * - the adopted-legacy provenance marker (without it a worktree session stays
	 *   filtered out of the window opened on its repository);
	 * - the Branch Changes base branch from the marker's recorded worktree base, so
	 *   a session migrated before this was persisted (e.g. a no-remote repo whose
	 *   `origin/HEAD` could not answer) stops anchoring its diff to `HEAD` (#333642);
	 * - the last-migrated-turn boundary, so the chat editor can surface the
	 *   session-wide changes on the migrated turn.
	 */
	private async _backfillAdoptedLegacyMarker(session: URI, sessionId: string): Promise<void> {
		const ref = await this._sessionDataService.tryOpenDatabase(session);
		if (!ref) {
			return;
		}
		try {
			const [existingMarker, existingBaseBranch, existingLastTurn] = await Promise.all([
				ref.object.getMetadata(AH_META_EHCLI_ADOPTED_DB_KEY),
				ref.object.getMetadata(META_DIFF_BASE_BRANCH),
				ref.object.getMetadata(AH_META_EHCLI_LAST_TURN_DB_KEY),
			]);
			if (existingMarker !== undefined && existingBaseBranch !== undefined && existingLastTurn !== undefined) {
				return;
			}
			if (!(await this._isExtensionHostCliSession(sessionId))) {
				return;
			}
			const work: Promise<void>[] = [];
			if (existingMarker === undefined) {
				work.push(ref.object.setMetadata(AH_META_EHCLI_ADOPTED_DB_KEY, 'true'));
			}
			if (existingBaseBranch === undefined) {
				const recordedBase = (await this._readExtensionHostCliMarker(sessionId))?.worktreeProperties?.baseBranchName;
				if (recordedBase) {
					work.push(this._sessionStateStore.writeMetadata(session, session, { [META_DIFF_BASE_BRANCH]: recordedBase }, SessionStateMirrorFlush.Immediate));
				}
			}
			if (existingLastTurn === undefined) {
				const lastMigratedTurnId = await this._readExtensionHostCliLastTurnId(sessionId);
				if (lastMigratedTurnId) {
					work.push(ref.object.setMetadata(AH_META_EHCLI_LAST_TURN_DB_KEY, lastMigratedTurnId));
				}
			}
			if (work.length === 0) {
				return;
			}
			await Promise.all(work);
			this._logService.info(`[Copilot] Backfilled durable metadata for ${sessionId} (marker=${existingMarker === undefined} baseBranch=${existingBaseBranch === undefined} lastTurn=${existingLastTurn === undefined}), migrated before it was recorded`);
		} catch (err) {
			this._logService.warn(`[Copilot] Failed to backfill durable metadata for ${sessionId}`, err);
		} finally {
			ref.dispose();
		}
	}

	private _deferLegacyChatAdoption(chat: URI, reason: 'workingDirectoryMissing' | 'markerUnavailable', diagnostics: IAgentChatAdoptionResult['diagnostics']): IAgentChatAdoptionResult {
		this._readOnlyChatInputErrors.set(chat.toString(), {
			errorType: 'sessionAdoptionPending',
			message: localize('copilotAgent.sessionAdoptionPending', "This chat is read-only because its legacy workspace or archive state could not be verified. Restore access to the original session files and workspace, then reload the window to retry migration."),
		});
		return { adopted: false, eligible: true, reason, diagnostics };
	}

	/** Adopts a legacy extension-host Copilot CLI session in place when it is eligible on disk. */
	async ensureChatAdopted(chat: URI, context: URI | IAgentChatContext): Promise<IAgentChatAdoptionResult> {
		const session = resolveAgentChatContext(context, chat).owner.get();
		if (!AgentSession.isCanonical(session)) {
			return { adopted: false, eligible: false, reason: 'notLegacyChat' };
		}
		const sessionId = AgentSession.id(session);
		return this._queueSession(sessionId, async (): Promise<IAgentChatAdoptionResult> => {
			// A genuine native / already-adopted session always has a persisted
			// working directory. The session DB FILE can also exist without any
			// real metadata (checkpoint / changeset / git services create it via
			// `openDatabase`), so gate on `workingDirectory` — not mere DB
			// existence — to avoid falsely treating an empty DB as migrated.
			const existing = await this._readStoredSessionMetadata(sessionMetadataScope(session));
			if (existing?.workingDirectory) {
				await this._backfillAdoptedLegacyMarker(session, sessionId);
				await this._backfillAdoptedLegacyListVisibleMetadata(session, sessionId);
				this._logService.trace(`[Copilot] Adoption skipped for ${sessionId}: already has Agent Host metadata (cwd=${existing.workingDirectory.fsPath})`);
				if (this._readOnlyChatInputErrors.get(chat.toString())?.errorType === 'sessionAdoptionPending') {
					this._readOnlyChatInputErrors.delete(chat.toString());
				}
				return { adopted: false, eligible: false, native: true, reason: 'alreadyNative' };
			}
			// Only migrate legacy EH Copilot CLI sessions — never other Copilot SDK
			// sessions (standalone CLI, Local agent, …) that share `~/.copilot`.
			// A session the extension recorded only in its bulk metadata gets its marker first.
			await this._restoreLegacyMarkersOnce();
			const previouslyLegacy = isExtensionHostCliMarker((await this._extensionHostCliMarkerCache.get(sessionId))?.marker);
			const markerRead = await this._readExtensionHostCliMarkerUncached(sessionId);
			if (!isExtensionHostCliMarker(markerRead.marker)) {
				if (previouslyLegacy) {
					this._deferLegacyChatAdoption(chat, 'markerUnavailable', markerRead.diagnostics);
				}
				this._logService.info(`[Copilot] Adoption declined for ${sessionId}: marker=${markerRead.diagnostics.markerStatus}, provenance=${markerRead.diagnostics.provenance}, cached=${markerRead.diagnostics.markerFromCache}`);
				return { adopted: false, eligible: false, reason: 'notLegacyChat', diagnostics: await this._getLegacyDeclineDiagnostics(sessionId, markerRead) };
			}
			const client = await this._ensureClient();
			let sdkMetadata: Awaited<ReturnType<CopilotClient['getSessionMetadata']>>;
			try {
				sdkMetadata = await client.getSessionMetadata(sessionId);
			} catch (error) {
				if (isDisallowedUncHostError(error)) {
					this._logService.warn(`[Copilot] Adoption skipped for ${sessionId}: SDK session metadata references a disallowed UNC host; preserving original workspace for retry.`);
					return this._deferLegacyChatAdoption(chat, 'workingDirectoryMissing', markerRead.diagnostics);
				}
				throw error;
			}
			// The SDK reports the directory recorded when the session ran, which may since
			// have been deleted (a removed worktree). Adopting it anyway commits the claim
			// and then fails to resume, leaving the session in neither list.
			const sdkWorkingDirectory = typeof sdkMetadata?.context?.workingDirectory === 'string' ? sdkMetadata.context.workingDirectory : undefined;
			// A deleted worktree is recoverable the same way a native session recovers
			// one: keep it as the working directory and let resume recreate it from the
			// recorded branch. A worktree whose checkout still exists is also bridged
			// (when the marker records its base branch) so the recorded base is
			// persisted for the Branch Changes diff even without a remote (#333642).
			const adoptedWorktreeResult = await this._extensionHostCliAdoptedWorktree(sessionId);
			const adoptedWorktree = adoptedWorktreeResult.worktree;
			const legacyWorkingDirectory = adoptedWorktree?.worktreePath
				? { directory: adoptedWorktree.worktreePath, hasInaccessibleCandidate: false }
				: adoptedWorktreeResult.hasInaccessibleCandidate
					? { directory: undefined, hasInaccessibleCandidate: true }
					: await this._resolveLegacyWorkingDirectory(sessionId, sdkWorkingDirectory);
			if (!legacyWorkingDirectory.directory && legacyWorkingDirectory.hasInaccessibleCandidate) {
				this._logService.warn(`[Copilot] Adoption skipped for ${sessionId}: recorded working directory is inaccessible; preserving original workspace for retry.`);
				return this._deferLegacyChatAdoption(chat, 'workingDirectoryMissing', markerRead.diagnostics);
			}
			const workspacelessFallback = !legacyWorkingDirectory.directory;
			const workingDirectory = legacyWorkingDirectory.directory ?? this._workspacelessScratchDir(sessionId);
			if (workspacelessFallback) {
				this._logService.info(`[Copilot] Legacy session ${sessionId} has no usable working directory on disk (sdk='${sdkWorkingDirectory ?? '(none)'}'); adopting into workspaceless scratch directory ${workingDirectory.fsPath}`);
				await fs.mkdir(workingDirectory.fsPath, { recursive: true });
			}
			const worktreeCheckoutMissing = adoptedWorktree ? !(await this._isExistingDirectory(adoptedWorktree.worktreePath.fsPath)) : false;
			this._logService.info(`[Copilot] Adopting legacy session ${sessionId} in place (reusing on-disk events.jsonl): cwd=${workingDirectory.fsPath}${adoptedWorktree ? ` worktree=${adoptedWorktree.worktreePath.fsPath} branch=${adoptedWorktree.branchName} base=${adoptedWorktree.baseBranch ?? '(none)'} repo=${adoptedWorktree.repositoryRoot.fsPath}${worktreeCheckoutMissing ? ' (checkout missing, will be recreated on resume)' : ' (checkout present)'}` : ''}`);
			// Resolve the project from the SDK-derived cwd (authoritative) — the
			// caller may not have supplied a working directory (e.g. the chat
			// editor), so we cannot trust a hint.
			const project = workspacelessFallback
				? undefined
				: await this._localProject(
					await projectFromCopilotContext({ cwd: (adoptedWorktree?.repositoryRoot ?? workingDirectory).fsPath }, this._gitService),
					sessionId,
				);
			// Title precedence mirrors the extension's getSessionTitleImpl: the CLI `name`, then the VS Code staged title, then the summary.
			const customTitle = await this._readExtensionHostCliCustomTitle(sessionId);
			// The SDK's typed metadata omits `name`; it is present at runtime as the `workspace.yaml` title.
			const sdkName = (sdkMetadata as { readonly name?: string } | undefined)?.name;
			const cliName = typeof sdkName === 'string' && sdkName.trim() ? sdkName.trim() : undefined;
			const adoptedTitle = extensionHostCliTitle(sdkName, customTitle, sdkMetadata?.summary);
			const { archived, diagnostics } = await this._readExtensionHostCliArchiveState(sessionId);
			if (archived === undefined) {
				// Adoption commits the archived state, and the extension host stops listing
				// the chat once it does. Guessing `false` here would resurface a session the
				// user had filed away, so leave it for the next open instead.
				this._logService.warn(`[Copilot] Adoption skipped for ${sessionId}: its extension-host marker could not be re-read, so the archived state is unknown`);
				return this._deferLegacyChatAdoption(chat, 'markerUnavailable', diagnostics);
			}
			// Seed VS Code-layer metadata only — the SDK event log on disk is
			// untouched. Writing `agentSessionData/<sanitizedId>/session.db` here
			// is also what makes the legacy extension-host Copilot CLI list stop
			// showing this session (it dedups against agent-host-owned session ids).
			// `isolation: 'folder'` keeps the session in place in the reused cwd —
			// a git repo would otherwise default to worktree and show a spurious
			// "Creating worktree…".
			// The migration boundary: the id of the last turn recorded on disk, so the
			// chat editor can substitute the session-wide changeset for that migrated
			// (checkpoint-less) turn without misattributing it to a later, post-adoption turn.
			const lastMigratedTurnId = await this._readExtensionHostCliLastTurnId(sessionId);
			await this._storeSessionMetadata(sessionMetadataScope(session), undefined, workingDirectory, [workingDirectory], workingDirectory, project, workspacelessFallback || project !== undefined, { [SessionConfigKey.Isolation]: 'folder' }, archived, /* ehcliAdopted */ true, lastMigratedTurnId);
			const titleSource: 'user' | 'auto' = adoptedTitle === customTitle ? 'user' : AGENT_HOST_TITLE_SOURCE_AUTO;
			const listVisible: IAgentChatAdoptionResult['listVisible'] = adoptedTitle !== undefined
				? { title: adoptedTitle, titleSource, isRead: true }
				: { isRead: true };
			const isWorkspaceless = workspacelessFallback || this._isWorkspacelessChatDirectory(workingDirectory);
			await this._sessionStateStore.writeMetadata(session, session, {
				[AH_META_IS_READ_DB_KEY]: 'true',
				...(isWorkspaceless ? {
					[AH_META_WORKSPACELESS_DB_KEY]: 'true',
					[SESSION_WORKING_DIRECTORIES_KEY]: '[]',
				} : {}),
				...(adoptedTitle !== undefined ? {
					[SESSION_CUSTOM_TITLE_KEY]: adoptedTitle,
					[SESSION_CUSTOM_TITLE_SOURCE_KEY]: titleSource,
				} : {}),
			}, SessionStateMirrorFlush.Immediate);
			await this._adoptLegacyTurnUsage(session, sessionId);
			this._logService.info(`[Copilot] Adopted legacy session ${sessionId}: project=${project ? project.uri.fsPath : '(unresolved)'} archived=${archived} title=${adoptedTitle !== undefined ? (cliName ? 'name' : customTitle ? 'custom' : 'summary') : 'none'} worktreeBridged=${!!adoptedWorktree}`);
			const startTime = sdkMetadata?.startTime ? new Date(sdkMetadata.startTime).getTime() : NaN;
			const modifiedTime = sdkMetadata?.modifiedTime ? new Date(sdkMetadata.modifiedTime).getTime() : NaN;
			const timestamps = Number.isFinite(startTime) && Number.isFinite(modifiedTime) ? { startTime, modifiedTime } : undefined;
			if (this._readOnlyChatInputErrors.get(chat.toString())?.errorType === 'sessionAdoptionPending') {
				this._readOnlyChatInputErrors.delete(chat.toString());
			}
			return { adopted: true, eligible: true, reason: 'adopted', listVisible, ...(adoptedWorktree ? { worktree: adoptedWorktree } : {}), ...(timestamps ? { timestamps } : {}) };
		});
	}

	private async _backfillAdoptedLegacyListVisibleMetadata(session: URI, sessionId: string): Promise<void> {
		try {
			if (!await this._isExtensionHostCliSession(sessionId)) {
				return;
			}
			const customTitle = await this._readExtensionHostCliCustomTitle(sessionId);
			const ref = this._sessionDataService.openDatabase(session);
			try {
				const existing = await ref.object.getMetadataObject({
					[AH_META_IS_READ_DB_KEY]: true,
					[SESSION_CUSTOM_TITLE_KEY]: true,
					[SESSION_CUSTOM_TITLE_SOURCE_KEY]: true,
				});
				const missing: Record<string, string> = {};
				if (existing[AH_META_IS_READ_DB_KEY] === undefined) {
					missing[AH_META_IS_READ_DB_KEY] = 'true';
				}
				if (customTitle !== undefined && existing[SESSION_CUSTOM_TITLE_KEY] === undefined) {
					missing[SESSION_CUSTOM_TITLE_KEY] = customTitle;
				}
				if (customTitle !== undefined
					&& (existing[SESSION_CUSTOM_TITLE_KEY] === undefined || existing[SESSION_CUSTOM_TITLE_KEY] === customTitle)
					&& existing[SESSION_CUSTOM_TITLE_SOURCE_KEY] === undefined) {
					missing[SESSION_CUSTOM_TITLE_SOURCE_KEY] = 'user';
				}
				if (Object.keys(missing).length > 0) {
					await this._sessionStateStore.writeMetadata(session, session, missing, SessionStateMirrorFlush.Immediate);
				}
			} finally {
				ref.dispose();
			}
		} catch (error) {
			this._logService.warn(`[Copilot] Failed to backfill adopted legacy list metadata for ${sessionId}`, error);
		}
	}

	/**
	 * Carries the per-request credit totals the extension host persisted in
	 * `vscode.requests.metadata.json` into the adopted session's `turn_usage`
	 * rows, so restored turns keep their "credits used" gauge. Best-effort: a
	 * missing/malformed sidecar or a write failure must never fail adoption.
	 *
	 * Only ever called from {@link ensureChatAdopted} once a legacy extension-host
	 * Copilot CLI session has passed every eligibility gate and is actually being
	 * migrated — no native or non-VS Code Copilot session's usage is read or written.
	 */
	private async _adoptLegacyTurnUsage(session: URI, sessionId: string): Promise<void> {
		// Absent for sessions predating the extension host's credit tracking, so a
		// missing sidecar is the expected case, not a failure.
		const raw = await fs.readFile(this._extensionHostCliSidecarPath(sessionId, 'vscode.requests.metadata.json'), 'utf8').catch(() => undefined);
		if (raw === undefined) {
			return;
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!Array.isArray(parsed)) {
				return;
			}
			// Each entry is keyed by the SDK `user.message` envelope id, which is
			// also the turn id `mapSessionEvents` restores the turn under.
			const rows: { readonly turnId: string; readonly usage: UsageInfo }[] = [];
			for (const entry of parsed as readonly IExtensionHostCliRequestDetails[]) {
				const turnId = entry?.copilotRequestId;
				const credits = entry?.creditsUsed;
				if (typeof turnId !== 'string' || !turnId || typeof credits !== 'number' || !Number.isFinite(credits) || credits < 0) {
					continue;
				}
				rows.push({
					turnId,
					usage: {
						...(typeof entry.responseModelId === 'string' && entry.responseModelId ? { model: entry.responseModelId } : {}),
						_meta: { copilotUsage: { totalNanoAiu: Math.round(credits * NANO_AIU_PER_CREDIT) } },
					},
				});
			}
			if (rows.length === 0) {
				return;
			}
			const dbRef = this._sessionDataService.openDatabase(session);
			try {
				for (const row of rows) {
					await dbRef.object.setTurnUsage(row.turnId, JSON.stringify(row.usage));
				}
			} finally {
				dbRef.dispose();
			}
			this._logService.info(`[Copilot] Adopted ${rows.length} legacy turn usage records for session ${sessionId}`);
		} catch (err) {
			this._logService.warn(`[Copilot] Failed to adopt legacy turn usage for session ${sessionId}`, err);
		}
	}

	/**
	 * The id of the final turn recorded in the extension host's request sidecar —
	 * the migration boundary. Best-effort: absent for sessions predating credit
	 * tracking, in which case the chat editor simply keeps no migrated-turn fallback.
	 */
	private async _readExtensionHostCliLastTurnId(sessionId: string): Promise<string | undefined> {
		const raw = await fs.readFile(this._extensionHostCliSidecarPath(sessionId, 'vscode.requests.metadata.json'), 'utf8').catch(() => undefined);
		if (raw === undefined) {
			return undefined;
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!Array.isArray(parsed)) {
				return undefined;
			}
			// Entries are in turn order; the last valid `copilotRequestId` is the id
			// `mapSessionEvents` restores the final turn under.
			for (let i = parsed.length - 1; i >= 0; i--) {
				const turnId = (parsed[i] as IExtensionHostCliRequestDetails | undefined)?.copilotRequestId;
				if (typeof turnId === 'string' && turnId) {
					return turnId;
				}
			}
		} catch {
			// Malformed sidecar: treat as no recorded boundary.
		}
		return undefined;
	}

	/**
	 * Materializes a provisional chat on its first send, or when a
	 * workspace-less chat opens its first canvas: launches its SDK
	 * session, or uses the one launched before the send ({@link _warmChat})
	 * when it still matches, then persists and announces it. The caller holds
	 * the chat's queue.
	 *
	 * A chat that opened canvases before its first send was materialized then,
	 * but stays a draft on disk until that send. When its runtime was released
	 * with canvases open, the launch takes them over, as a resume would.
	 */
	private async _materializeProvisional(context: IResolvedCopilotChatContext, resolvedWorkingDirectories: readonly URI[] | undefined, stageRecorder: IAgentProviderSendStageRecorder | undefined, send?: { readonly token?: CancellationToken; readonly operationContext?: URI | IAgentChatContext }): Promise<CopilotAgentSession> {
		const provisional = this._provisionalSessions.get(context.provisionalKey);
		if (!provisional) {
			throw new Error(`Cannot materialize unknown provisional session: ${context.provisionalKey}`);
		}
		const releasedContinuity = this._canvasHandoffs.has(provisional.chat) ? undefined : this._claimReleasedCanvasContinuity(provisional.chat, provisional.sdkSessionId, context.ownerSession);
		let materialized: CopilotAgentSession | undefined;
		try {
			const early = await this._takeEarlyLaunch(provisional, context, resolvedWorkingDirectories, send?.token);
			const operationContext = send?.operationContext;
			if (operationContext && !URI.isUri(operationContext)) {
				if (early.launch || early.discardReason) {
					operationContext.reportPrewarmedSession?.(early.discardReason, early.claim);
				} else if (!provisional.isEphemeral) {
					operationContext.reportPrewarmSkipped?.(provisional.warmSkipReason ?? 'notRequested');
				}
			}
			const launch = early.launch ?? await this._launchProvisional(provisional, resolvedWorkingDirectories, stageRecorder, false, send?.token);
			materialized = await this._completeProvisionalMaterialization(provisional, launch, resolvedWorkingDirectories, stageRecorder);
			return materialized;
		} finally {
			if (releasedContinuity) {
				this._settleReleasedCanvasContinuity(releasedContinuity, materialized);
			}
		}
	}

	/**
	 * Creates and registers the SDK session for a provisional chat without
	 * persisting or announcing anything. This is the half of materialization a
	 * pre-warmed chat runs before its first send; until
	 * {@link _completeProvisionalMaterialization} runs, the SDK session leaves
	 * nothing on disk except the runtime's in-use lock, so it is never listable.
	 */
	private async _launchProvisional(provisional: IProvisionalSession, resolvedWorkingDirectories: readonly URI[] | undefined, stageRecorder: IAgentProviderSendStageRecorder | undefined, warm: boolean, token = CancellationToken.None, selection: ICopilotLaunchSelection = { model: provisional.model, agent: provisional.agent }): Promise<ICopilotProvisionalLaunch> {
		stageRecorder?.mark('client');
		const client = await this._ensureClientForChat(provisional.chat, resolvedWorkingDirectories?.[0] ?? provisional.workingDirectory);
		await this._deleteStaleSdkState(provisional);
		stageRecorder?.mark('snapshot');
		// The reservation was made in the session the chat was created in. The chat's data goes to its recorded
		// storage, and owner-level state (clients, MCP, shells, baseline) to the session that owns it now.
		const chat = provisional.chat;
		const storage = this._chatStorageScopes.get(chat.toString()) ?? provisional.sessionUri;
		const owner = this._chatOwners.get(chat.toString())?.get() ?? provisional.sessionUri;
		const sdkSessionId = provisional.sdkSessionId;

		// The host hands us the resolved working directories (an isolated worktree for
		// worktree isolation) on the first send; use index 0 (the process root) so the
		// SDK subprocess spawns in it. Falls back to the folder / scratch dir captured
		// at create time for folder / workspace-less sessions.
		const workingDirectory = resolvedWorkingDirectories?.[0] ?? provisional.workingDirectory;
		// Project resolution is read-only git work that only depends on the working
		// directory, so run it alongside the launch instead of after it.
		const project = workingDirectory?.scheme === Schemas.file ? projectFromCopilotContext({ cwd: workingDirectory.fsPath }, this._gitService) : Promise.resolve(undefined);
		project.catch(() => { /* surfaced by the await at completion, or moot if the launch fails */ });
		// The customization anchor follows the working directory: once a worktree
		// is created the agent must discover skills/instructions/agents from the
		// worktree (not the user-picked folder) so the model reads and edits files
		// in the worktree it actually runs in.
		const customizationDirectory = workingDirectory ?? provisional.workingDirectory;
		// Always create an ActiveClient so the snapshot includes host +
		// session-discovered customizations, even when no client has
		// registered an active-client handle yet.
		const activeClient = this._getOrCreateActiveClient(owner, customizationDirectory);
		// Re-anchor in case the provisional active client was already bound to the
		// user-picked folder before the worktree existed.
		activeClient.pluginController.reanchor(customizationDirectory);
		// Multi-root: anchor customization discovery to the additional workspace
		// roots (index 1..N of the resolved set). Empty when single-root / gated off.
		const additionalDirectories = this._additionalCustomizationDirectories(resolvedWorkingDirectories);
		activeClient.pluginController.setAdditionalDirectories(additionalDirectories);
		// The chat's own anchor set (the published view follows the default chat's);
		// held until the chat's entry holds it so it is discovered only once.
		const anchor = await this._acquireChatCustomizationAnchor(activeClient, customizationDirectory, additionalDirectories, provisional.workspaceless === true);
		let agentSession: CopilotAgentSession | undefined;
		try {
			// Advertise exactly the clients Agent Host fanned this chat out to.
			const snapshot = await activeClient.snapshot(chat.toString(), anchor?.object, selection.agent?.uri);
			const shellManager = workingDirectory.scheme === Schemas.file ? this._instantiationService.createInstance(ShellManager, owner, chat, storage, workingDirectory) : undefined;
			const resolvedAgent = provisional.isEphemeral ? undefined : await this._resolveAgentWhenMaterializing({ ...provisional, agent: selection.agent }, snapshot, workingDirectory);
			const launchPlan: CopilotSessionLaunchPlan = {
				kind: 'create',
				client,
				extensionSdkPath: this._extensionSdkPathByClient.get(client),
				sessionId: sdkSessionId,
				isEphemeral: provisional.isEphemeral,
				hasScopedEditSurface: provisional.hasScopedEditSurface,
				isInlineChatSurface: provisional.isInlineChatSurface,
				workingDirectory,
				additionalDirectories: this._additionalCustomizationDirectories(resolvedWorkingDirectories),
				resolvedAgentName: resolvedAgent?.name,
				snapshot,
				disabledRootMcpServers: await this._disabledRootMcpServers(owner, snapshot),
				activeClientToolSet: activeClient.toolSet,
				shellManager,
				...this._getSessionCredentials(provisional.chat),
				model: selection.model,
				longContextWindow: this._longContextWindowFor(selection.model?.id),
				freeLongContext: this._isFreeLongContext(selection.model?.id),
				workspaceless: provisional.workspaceless,
				worktreeRepository: this._createdWorktreeRepository(provisional, workingDirectory),
				stageRecorder,
			};
			const chatChannelUri = this._findBoundSessionChatUri(sdkSessionId) ?? provisional.chat;
			agentSession = this._createAgentSession(launchPlan, customizationDirectory, activeClient, {
				owner: this._resolveChatOwnerRef(chatChannelUri),
				chatChannelUri,
				resource: storage,
			}, { deferAutoSessionStart: warm });
			if (warm) {
				// Errors are held from before initialization, which is where a launch fails.
				agentSession.holdSessionErrorTelemetry();
			}
			const initializingSession = agentSession;
			await this._initializeAndRegisterSession(initializingSession, () => {
				this._registerInitializedSession(sdkSessionId, initializingSession, activeClient, launchPlan.client);
			}, undefined, token);
			return { session: agentSession, agent: resolvedAgent?.agent, workingDirectory, customizationDirectory, storage, owner, project };
		} catch (error) {
			agentSession?.dispose();
			throw error;
		} finally {
			anchor?.dispose();
		}
	}

	/**
	 * Persists and announces a launched provisional chat: the half of
	 * materialization that only the first send, or the first canvas a
	 * workspace-less chat opens, may run, because it is what makes the session
	 * durable and listable.
	 */
	private async _completeProvisionalMaterialization(provisional: IProvisionalSession, launch: ICopilotProvisionalLaunch, resolvedWorkingDirectories: readonly URI[] | undefined, stageRecorder: IAgentProviderSendStageRecorder | undefined): Promise<CopilotAgentSession> {
		const { sessionId, sdkSessionId, chat } = provisional;
		const { session: agentSession, agent, workingDirectory, customizationDirectory, storage, owner } = launch;
		stageRecorder?.mark('persist');
		const project = await launch.project;

		// The resolved root set (index 0 = process root, e.g. a worktree).
		// Shared by the persisted metadata, the baseline checkpoint and the
		// materialize receipt so all three agree on the same directories.
		const materializedWorkingDirectories = resolvedWorkingDirectories ?? ([workingDirectory]);

		this._provisionalSessions.delete(sessionId);
		await this._storeSessionMetadata({ storage, owner }, provisional.model, workingDirectory, materializedWorkingDirectories, customizationDirectory, project, true);
		await deferCopilotSdkExecution(this._sessionDataService, storage, sdkSessionId, this._logService);
		if (agent !== undefined) {
			await this._storeSessionAgentMetadata(storage, agent);
		}
		if (provisional.agent) {
			const restored = getCopilotAgentSelection(agentSession.appliedSnapshot, provisional.agent.uri, true);
			if (restored) {
				this._updateRestoredAgentBacking(chat, sdkSessionId, provisional.agent, { uri: restored.uri });
			}
		}

		// Capture the per-session baseline (turn/0) git checkpoint so
		// per-turn diffs computed on `ChatTurnComplete` can reflect the
		// full working-tree delta — including terminal-tool edits that are
		// invisible to the FileEditTracker pipeline. Best-effort: a
		// non-git folder or capture failure leaves the session running
		// with the legacy `file_edits`-based per-turn diff path.
		//
		// The resolved directories are passed explicitly: the state manager
		// does not learn about them until it observes the materialize event
		// fired below, so a lookup here would still see the pre-worktree set.
		this._checkpointService.captureBaselineCheckpoint(owner, materializedWorkingDirectories).catch(err => {
			this._logService.warn(`[Copilot:${sessionId}] Baseline checkpoint capture failed: ${err instanceof Error ? err.message : String(err)}`);
		});

		this._logService.info(`[Copilot] Session materialized: ${chat.toString()} in ${storage.toString()}`);
		// Emit the resolved working-directory set (index 0 = process root). The host
		// replaces index 0 of the session set with it, preserving the tail.
		this._onDidMaterializeChat.fire({ chat: provisional.chat, project, workingDirectories: materializedWorkingDirectories });
		return agentSession;
	}

	/**
	 * Launches a provisional chat's SDK session before its first send and starts
	 * its MCP servers ({@link IAgentChats.warmChat}). This is the launch the
	 * first send would run, started early and kept on the reservation
	 * ({@link IProvisionalSession.earlyLaunch}) until that send completes it in
	 * {@link _materializeProvisional}. Runs through the chat's queue, so a send
	 * that arrives mid-launch waits for it, and a dispose never interleaves
	 * with it. An in-flight SDK create cannot be aborted, so abandoning a draft
	 * mid-launch lets the launch finish and then discards it.
	 *
	 * Called again while the user composes, it keeps a launch that still
	 * matches `requested` (extending its lifetime), replaces one launched with
	 * another model or agent, or for which the workspace trust or canvas
	 * extension enablement changed, and launches again after an expiry or
	 * teardown. The chat's own selection is
	 * left alone: the first send sets it and still validates the claim.
	 */
	private async _warmChat(chat: URI, operationContext: IAgentChatContext, requested?: IAgentWarmChatSelection): Promise<boolean> {
		if (this._isShuttingDown) {
			return false;
		}
		// Keep only the addressing for the expiry to re-resolve: replaying a
		// stale host customization snapshot later would overwrite the retained one.
		const context: IAgentChatContext = {
			resource: operationContext.resource,
			owner: operationContext.owner,
			sessionSettings: operationContext.sessionSettings,
			launchWorkingDirectories: operationContext.launchWorkingDirectories,
			workspaceless: operationContext.workspaceless,
		};
		const initial = this._resolveChatContext(chat, operationContext);
		return this._queueChat(initial.lifetimeId, initial.sequencerKey, 'warmChat', async () => {
			let current = this._resolveChatContext(chat, context);
			const provisional = this._provisionalSessions.get(current.provisionalKey);
			if (!provisional || !isEqual(provisional.chat, chat) || provisional.sdkSessionId !== current.sdkSessionId || this._isShuttingDown) {
				return false;
			}
			const selection: ICopilotLaunchSelection = requested
				? { model: requested.model ?? provisional.model, agent: requested.agent }
				: { model: provisional.model, agent: provisional.agent };
			const existing = this._getEarlyLaunch(provisional);
			if (existing) {
				// Only in-memory checks here: the chat queue is held, and a send must never wait behind I/O started by composing.
				const staleReason = this._earlyLaunchSelectionStaleReason(existing, selection)
					?? (existing.launch.session.isWorkingDirectoryTrustCurrent(this._configurationService.getRootValue(platformRootSchema, AgentHostWorkspaceTrustConfigKey)) ? undefined : 'workspaceTrustChanged')
					?? (this._isExtensionEnablementCurrent(existing.launch.session) ? undefined : 'extensionEnablementChanged');
				if (!staleReason) {
					existing.extend();
					this._checkEarlyLaunchCustomizations(chat, context, requested, provisional, existing, current);
					return true;
				}
				await this._discardEarlyLaunch(provisional, staleReason);
				// The discarded launch was the chat's live target.
				current = this._resolveChatContext(chat, context);
			} else if (requested && provisional.warmSkipReason === 'warmFailed') {
				// Retrying on every edit would relaunch a failing runtime repeatedly; the first send launches it and surfaces the error.
				return false;
			}
			if (current.target) {
				return false;
			}
			try {
				await this._applyChatCredentialBoundary(current, this._captureChatCredential(current));
				// Mirrors the send path, so the session is launched with the same plugin state.
				await this._activeClients.get(current.ownerSession)?.pluginController.retryFailedClientSyncIfNeeded(CancellationToken.None);
				const launch = await this._launchProvisional(provisional, provisional.workingDirectories, undefined, true, undefined, selection);
				if (this._isShuttingDown) {
					// Shutdown already released the launches it knew about; it tears this live session down once the chat queue drains.
					return false;
				}
				const early = this._createEarlyLaunch(chat, context, launch, selection, provisional.warmLaunchCount = (provisional.warmLaunchCount ?? 0) + 1);
				provisional.earlyLaunch = early;
				provisional.warmSkipReason = undefined;
				this._logService.info(`[Copilot:${current.ownerSessionId}] [warm] Started pre-warmed session: sdkSessionId=${launch.session.sessionId}, chat=${chat.toString()}${existing ? ', replacing a stale one' : ''}`);
				// Runs outside the chat queue, so a send is never held behind slow MCP server startup or tool initialization.
				launch.session.warmUp(early.warmUpToken).then(completed => {
					early.claim.warmUpComplete = completed;
				}, error => {
					if (!launch.session.isDisposed) {
						this._logService.warn(`[Copilot:${current.ownerSessionId}] [warm] Failed to start MCP servers or initialize tools for pre-warmed session ${launch.session.sessionId}`, error);
					}
				});
				return true;
			} catch (error) {
				// The first send launches the session again and surfaces any error then.
				this._logService.warn(`[Copilot:${current.ownerSessionId}] [warm] Pre-warmed session launch failed; the first send will launch it: chat=${chat.toString()}`, error);
				provisional.warmSkipReason = 'warmFailed';
				return false;
			}
		});
	}

	/** Wraps a warm launch with its expiry, armed for {@link COPILOT_EARLY_LAUNCH_TTL_MS}. */
	private _createEarlyLaunch(chat: URI, context: IAgentChatContext, launch: ICopilotProvisionalLaunch, selection: ICopilotLaunchSelection, launchCount: number): ICopilotEarlyLaunch {
		const expiry = new MutableDisposable();
		const warmUp = new CancellationTokenSource();
		let generation = 0;
		const early: ICopilotEarlyLaunch = {
			launch,
			model: selection.model,
			agent: selection.agent,
			warmUpToken: warmUp.token,
			claim: { readyAt: Date.now(), launchCount, warmUpComplete: false },
			get generation() { return generation; },
			extend: () => {
				const extended = ++generation;
				expiry.value = disposableTimeout(() => void this._expireEarlyLaunch(chat, context, early, extended), COPILOT_EARLY_LAUNCH_TTL_MS);
			},
			dispose: () => {
				expiry.dispose();
				warmUp.dispose(true);
			},
		};
		early.extend();
		return early;
	}

	/**
	 * Replaces an early launch whose draft-scoped customizations (such as a disabled MCP server)
	 * changed while the user composed, which would otherwise start the first send cold. Reads
	 * the database and the runtime, so it runs outside the chat queue: a send never waits for
	 * it, and claiming the launch cancels it. Composing again while a check runs does not
	 * start another; the next composer change checks again.
	 */
	private _checkEarlyLaunchCustomizations(chat: URI, context: IAgentChatContext, requested: IAgentWarmChatSelection | undefined, provisional: IProvisionalSession, early: ICopilotEarlyLaunch, current: IResolvedCopilotChatContext): void {
		if (early.customizationCheckRunning) {
			return;
		}
		early.customizationCheckRunning = true;
		const token = early.warmUpToken;
		void (async () => {
			try {
				const reason = await this._sessionRefreshReason(current, early.launch.session, provisional.workingDirectories, { operation: 'warmChat', token });
				if (!reason || token.isCancellationRequested) {
					return;
				}
				const replaced = await this._queueChat(current.lifetimeId, current.sequencerKey, 'warmChat', async () => {
					if (this._isShuttingDown || token.isCancellationRequested || this._getEarlyLaunch(provisional) !== early) {
						return false;
					}
					await this._discardEarlyLaunch(provisional, reason);
					return true;
				});
				if (replaced) {
					await this._warmChat(chat, context, requested);
				}
			} finally {
				early.customizationCheckRunning = false;
			}
		})().catch(error => {
			if (!isCancellationError(error)) {
				this._logService.trace(`[Copilot] [warm] Could not check the pre-warmed session's customizations; the first send validates it: chat=${chat.toString()}`, error);
			}
		});
	}

	/**
	 * Whether `setModel` reproduces the launch of a model whose options changed.
	 * It does not pass the launch's per-model capability overrides or GPT-5.6's
	 * verbosity, so a launch that set either starts cold instead.
	 */
	private _canApplyModelOptionsLive(modelId: string | undefined): boolean {
		const overrides = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ModelCapabilityOverrides);
		const hasOverride = !!overrides && (Object.hasOwn(overrides, '*') || (modelId !== undefined && Object.hasOwn(overrides, modelId)));
		return !hasOverride && !isGpt56Model(modelId);
	}

	/** Records why a draft is not warming yet, unless a warm launch already holds it. */
	private _noteWarmSkipped(chat: URI, context: IAgentChatContext, reason: AgentHostPrewarmSkipReason): void {
		const provisional = this._provisionalSessions.get(this._resolveChatContext(chat, context).provisionalKey);
		if (provisional && isEqual(provisional.chat, chat) && !provisional.earlyLaunch) {
			provisional.warmSkipReason = reason;
		}
	}

	/**
	 * Takes a provisional chat's early launch for its first send, or discards it
	 * when anything fixed at launch changed since. Every such change starts the
	 * send cold; tool-only changes are applied before claiming it. The caller
	 * holds the chat's queue.
	 *
	 * A worktree send always discards it: an SDK session cannot move to another
	 * working directory, so a worktree chat's session always starts cold. The
	 * early launch still pre-installed plugins and packages that outlive it.
	 */
	private async _takeEarlyLaunch(provisional: IProvisionalSession, context: IResolvedCopilotChatContext, workingDirectories: readonly URI[] | undefined, token: CancellationToken | undefined): Promise<{ readonly launch?: ICopilotProvisionalLaunch; readonly discardReason?: string; readonly claim?: IAgentPrewarmClaim }> {
		const early = this._getEarlyLaunch(provisional);
		if (!early) {
			return {};
		}
		const discardReason = await this._earlyLaunchStaleReason(provisional, early, context, workingDirectories, token);
		if (discardReason) {
			await this._discardEarlyLaunch(provisional, discardReason);
			return { discardReason };
		}
		const session = early.launch.session;
		// Compare with the options the runtime has, which a cancelled earlier claim may already have changed.
		if (provisional.model && !structuralEquals(provisional.model, session.appliedModelSelection ?? early.model)) {
			try {
				await this._applyModelSelection(context, session, provisional.model, token ?? CancellationToken.None);
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				// Launch cold rather than fail the send, as before options were applied live.
				this._logService.warn(`[Copilot:${context.ownerSessionId}] [warm] Failed to apply model options to pre-warmed session ${session.sessionId}; launching cold`, error);
				await this._discardEarlyLaunch(provisional, 'modelOptionsFailed');
				return { discardReason: 'modelOptionsFailed' };
			}
		}
		const tools = this._activeClients.get(context.ownerSession)?.toolsForChat(context.chatKey);
		if (tools) {
			await session.updateClientTools(tools, token);
		}
		if (session.hasPendingConnectorRefresh) {
			await session.refreshConnectors(token);
		}
		provisional.earlyLaunch = undefined;
		// Read before disposing, which cancels a warm-up still running.
		const claim: IAgentPrewarmClaim = { ...early.claim };
		early.dispose();
		this._logService.info(`[Copilot:${context.ownerSessionId}] [warm] Claimed pre-warmed session: sdkSessionId=${session.sessionId}, chat=${provisional.chat.toString()}`);
		session.releaseHeldSessionErrorTelemetry();
		this._noteAutoSessionStarted(provisional.model?.id);
		return { launch: early.launch, claim };
	}

	/** Why an early launch no longer matches the launch its first send would run, or `undefined` when it still does. */
	private async _earlyLaunchStaleReason(provisional: IProvisionalSession, early: ICopilotEarlyLaunch, context: IResolvedCopilotChatContext, workingDirectories: readonly URI[] | undefined, token: CancellationToken | undefined): Promise<string | undefined> {
		const session = early.launch.session;
		// Only a runtime created with the released canvases can take them over, and one launched early never is.
		if (this._claimedReleasedCanvasContinuities.has(provisional.chat.toString())) {
			return 'canvasContinuity';
		}
		// The reservation has no stored working directory, so the refresh reason
		// cannot see a moved primary directory; compare it explicitly.
		if (workingDirectories?.[0] && !isEqual(workingDirectories[0], session.workingDirectory)) {
			return 'workingDirectoryChanged';
		}
		const selectionReason = this._earlyLaunchSelectionStaleReason(early, { model: provisional.model, agent: provisional.agent });
		if (selectionReason) {
			return selectionReason;
		}
		// The runtime's working-directory trust grant is fixed at create.
		if (!session.isWorkingDirectoryTrustCurrent(this._configurationService.getRootValue(platformRootSchema, AgentHostWorkspaceTrustConfigKey))) {
			return 'workspaceTrustChanged';
		}
		return this._sessionRefreshReason(context, session, workingDirectories, { operation: 'sendMessage', token });
	}

	/** Why an early launch cannot serve `selection`, or `undefined` when it can (applying only model options live). */
	private _earlyLaunchSelectionStaleReason(early: ICopilotEarlyLaunch, selection: ICopilotLaunchSelection): string | undefined {
		// Model-specific launch configuration (system prompt, tool search, per-model
		// overrides) and the resolved custom agent are fixed at launch. They follow
		// the model id, so a change to only the model's options (such as reasoning
		// effort or context size) is applied live when the send claims the launch.
		// TODO@vritant24: Start cold only when the launch would differ (prompt contributor and overrides, `family` alias, tool search, per-model tool filters), and apply other model changes live by passing `modelCapabilities` and `verbosity` to `switchTo`. That also fixes live model changes clearing the runtime's capability overrides, which affects every session.
		if (selection.model?.id !== early.model?.id) {
			return early.model ? 'modelChanged' : 'modelSelected';
		}
		if (!structuralEquals(selection.model, early.model) && !this._canApplyModelOptionsLive(selection.model?.id)) {
			return 'modelChanged';
		}
		if (!structuralEquals(selection.agent, early.agent)) {
			return 'agentChanged';
		}
		return undefined;
	}

	/**
	 * The repository a first send's working directory inherits trust from when
	 * it is the worktree Agent Host created for the provisional chat: a
	 * different directory than the one the chat was created in, inside that
	 * repository's `<repo>.worktrees` folder.
	 */
	private _createdWorktreeRepository(provisional: IProvisionalSession, workingDirectory: URI | undefined): URI | undefined {
		if (!workingDirectory || !provisional.workingDirectory || isEqual(workingDirectory, provisional.workingDirectory)) {
			return undefined;
		}
		const repository = getRepositoryRootFromWorktree(workingDirectory);
		return repository && extUriBiasedIgnorePathCase.isEqualOrParent(provisional.workingDirectory, repository) ? repository : undefined;
	}

	/**
	 * A provisional chat's early launch. One whose runtime was torn down
	 * without {@link _discardEarlyLaunch} (a client restart, closed-connection
	 * recovery or idle release) is forgotten, keeping the reservation so the
	 * next launch starts afresh, and its leftover runtime state is deleted
	 * before that launch ({@link _deleteStaleSdkState}).
	 */
	private _getEarlyLaunch(provisional: IProvisionalSession): ICopilotEarlyLaunch | undefined {
		const early = provisional.earlyLaunch;
		if (early?.launch.session.isDisposed) {
			provisional.earlyLaunch = undefined;
			provisional.hasStaleSdkState = true;
			provisional.warmSkipReason = 'released';
			early.dispose();
			this._logService.info(`[Copilot] [warm] Forgot pre-warmed session whose runtime was torn down: sdkSessionId=${early.launch.session.sessionId}, chat=${provisional.chat.toString()}`);
			return undefined;
		}
		return early;
	}

	/** The reservation whose early launch is `entry`, when `entry` is an unclaimed early launch. */
	private _earlyLaunchReservation(context: IResolvedCopilotChatContext, entry: CopilotAgentSession): IProvisionalSession | undefined {
		const provisional = this._provisionalSessions.get(context.provisionalKey);
		return provisional && this._getEarlyLaunch(provisional)?.launch.session === entry ? provisional : undefined;
	}

	/**
	 * Tears down an unclaimed early launch. The caller holds the chat's queue.
	 *
	 * An early launch must never be restarted with `_resumeSession`: the SDK
	 * only saves a session once its first message is recorded, so there is
	 * nothing to resume. Its runtime state is deleted instead, so a later launch
	 * creates the same SDK session id afresh, and crash recovery has nothing to
	 * list.
	 */
	private async _discardEarlyLaunch(provisional: IProvisionalSession, reason: string): Promise<void> {
		const early = provisional.earlyLaunch;
		if (!early) {
			return;
		}
		provisional.earlyLaunch = undefined;
		early.dispose();
		const session = early.launch.session;
		this._logService.info(`[Copilot] [warm] Discarded pre-warmed session: sdkSessionId=${session.sessionId}, chat=${provisional.chat.toString()}, reason=${reason}`);
		// Disposal stops its MCP servers, cancels pending sign-in requests and drops held error telemetry.
		await this._destroyLiveSession(session, true);
		await this._deleteSdkSession(session.sessionId, provisional.chat.toString()).catch(error => {
			this._logService.warn(`[Copilot] [warm] Failed to delete discarded pre-warmed session ${session.sessionId}`, error);
		});
	}

	/** Deletes runtime state a torn-down early launch left under the reservation's SDK id, if any. Best-effort: a failure is logged. */
	private async _deleteStaleSdkState(provisional: IProvisionalSession): Promise<void> {
		if (!provisional.hasStaleSdkState) {
			return;
		}
		provisional.hasStaleSdkState = false;
		await this._deleteSdkSession(provisional.sdkSessionId, provisional.chat.toString()).catch(error => {
			this._logService.warn(`[Copilot] [warm] Failed to delete torn-down pre-warmed session ${provisional.sdkSessionId}`, error);
		});
	}

	/** Discards an early launch that stayed unclaimed for {@link COPILOT_EARLY_LAUNCH_TTL_MS} since its `generation`th extension. */
	private async _expireEarlyLaunch(chat: URI, context: IAgentChatContext, early: ICopilotEarlyLaunch, generation: number): Promise<void> {
		try {
			const initial = this._resolveChatContext(chat, context);
			await this._queueChat(initial.lifetimeId, initial.sequencerKey, 'expireWarmChat', async () => {
				const provisional = this._provisionalSessions.get(this._resolveChatContext(chat, context).provisionalKey);
				// A warm request queued ahead of this expiry may have extended the launch, which re-armed its timer.
				if (provisional && this._getEarlyLaunch(provisional) === early && early.generation === generation) {
					await this._discardEarlyLaunch(provisional, 'expired');
					provisional.warmSkipReason = 'expired';
				}
			});
		} catch (error) {
			this._logService.warn(`[Copilot] [warm] Failed to expire pre-warmed session: chat=${chat.toString()}`, error);
		}
	}

	private async _resolveAgentWhenMaterializing(provisional: IProvisionalSession, snapshot: IActiveClientSnapshot, workingDirectory: URI | undefined): Promise<{ agent: AgentSelection; name: string } | undefined> {
		const agent = provisional.agent;
		if (!agent) {
			return undefined;
		}
		const alternativeAgent = this._getAlternativeAgentForWorktree(provisional, workingDirectory);

		const originalAgentName = this._resolveAgentName(snapshot, agent);
		const alternativeAgentName = alternativeAgent ? this._resolveAgentName(snapshot, alternativeAgent) : undefined;

		if (originalAgentName) {
			return { agent, name: originalAgentName };
		}
		if (alternativeAgentName && alternativeAgent) {
			this._logService.info(`[Copilot] Agent file ${agent.uri} is in the original repo; using worktree agent ${alternativeAgent?.uri}`);
			return { agent: alternativeAgent, name: alternativeAgentName };
		}
		return this._resolveAgentSelection(snapshot, agent, true)
			?? (alternativeAgent ? this._resolveAgentSelection(snapshot, alternativeAgent, true) : undefined);
	}
	private _getAlternativeAgentForWorktree(provisional: IProvisionalSession, workingDirectory: URI | undefined): AgentSelection | undefined {
		const agent = provisional.agent;
		if (!agent) {
			return undefined;
		}
		if (!provisional.workingDirectory || !workingDirectory) {
			return undefined;
		}
		if (isEqual(provisional.workingDirectory, workingDirectory)) {
			return undefined;
		}
		const agentUri = URI.parse(agent.uri);
		const alternativeAgentUri = rebaseUnder(agentUri, provisional.workingDirectory, workingDirectory);
		return alternativeAgentUri ? { uri: alternativeAgentUri.toString() } : undefined;
	}

	private async _refreshDisconnectedApprovalModes(client: CopilotClient, generation: number): Promise<void> {
		await Promise.all([...new ResourceSet([...this._chatOwners.values()].map(owner => owner.get()))].map(async session => {
			try {
				const key = session.toString();
				const values = this._configurationService.getSessionConfigValues(key);
				if (!values || !Array.isArray(values.availableApprovalModes) || this._findSessionChat(session)) {
					return;
				}
				const workingDirectory = this._configurationService.getEffectiveWorkingDirectories(key)?.[0];
				const resolved = await this.resolveChatConfig({ config: values, workingDirectory: workingDirectory ? URI.parse(workingDirectory) : undefined });
				if (this._shutdownPromise || this._client !== client || this._clientGeneration !== generation || this._findSessionChat(session)) {
					return;
				}
				const current = this._configurationService.getSessionConfigValues(key);
				if (current && (!equals(current.availableApprovalModes, resolved.values.availableApprovalModes) || current[agentModelConfigurationReportKey] !== undefined)) {
					// Keep the last applied mode until a resumed runtime reports its actual selection.
					this._configurationService.updateSessionConfig(key, {
						availableApprovalModes: resolved.values.availableApprovalModes,
						[agentModelConfigurationReportKey]: null,
					});
				}
			} catch (error) {
				this._logService.error(`[Copilot] Failed to refresh disconnected approval modes for ${session.toString()}`, error);
			}
		}));
	}

	async resolveChatConfig(params: IAgentResolveChatConfigParams): Promise<ResolveSessionConfigResult> {
		// Isolation / branch are contributed by the host (see
		// AgentService._withHostSessionConfigContributions); this agent only owns its platform
		// session config (auto-approve / mode / permissions).
		const values: Record<string, unknown> = platformSessionSchema.validateOrDefault(migrateLegacyAutopilotConfig(params.config), {
			[SessionConfigKey.AutoApprove]: 'default' satisfies AutoApproveLevel,
			[SessionConfigKey.Mode]: 'interactive' satisfies SessionMode,
			// Permissions intentionally omitted — leave unset so auto-approval
			// falls through to the host-level `permissions` default, and only
			// materializes on the session once the user hits "Allow in this
			// Session".
		});
		if (params.config?.[SessionConfigKey.AutoApprove] === undefined) {
			delete values[SessionConfigKey.AutoApprove];
		}
		const resolved = await this._resolveChatConfigManagedSettings(params.workingDirectory?.scheme === Schemas.file ? params.workingDirectory.fsPath : undefined);
		const policy = getCopilotApprovalPolicy(resolved.resolved,
			this._configurationService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey) === true,
			this._managedSettingsService.policy.get().permissions);
		const result = getCopilotApprovalConfig(values, policy,
			this._configurationService.getRootValue(platformRootSchema, AgentHostGlobalAutoApproveEnabledConfigKey) === true);
		result.schema.properties[agentModelConfigurationReportKey] = {
			type: 'object', title: localize('copilot.runtimeModelConfiguration', "Runtime Model Configuration"), readOnly: true,
		};
		return result;
	}

	/**
	 * Resolves managed settings for {@link resolveChatConfig}, retrying with the current SDK client when the one it
	 * acquired is stopped or replaced before the query settles. That restart disposes the query's connection and can
	 * land right after the first start, for example when a CAPI proxy resolved through a client sharing this agent
	 * host's network arrives while the client is starting. Unlike chat turns, config resolution does not defer it.
	 */
	private async _resolveChatConfigManagedSettings(workingDirectory: string | undefined): ReturnType<CopilotManagedSettingsResolver['resolve']> {
		for (let attempt = 1; ; attempt++) {
			const client = await this._ensureClient();
			const generation = this._clientGeneration;
			try {
				return await this._managedSettingsResolver.resolve(client.rpc.managedSettings, this._githubCredentials.token, workingDirectory);
			} catch (error) {
				if (attempt >= MAX_CHAT_CONFIG_CLIENT_ATTEMPTS || this._shutdownPromise || this._client === client && this._clientGeneration === generation) {
					throw error;
				}
				this._logService.info('[Copilot] SDK client replaced while resolving chat config; retrying with the current client', error);
			}
		}
	}

	getInheritedChatConfig(config: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined {
		const inherited: Record<string, unknown> = {};
		for (const key of [SessionConfigKey.AutoApprove, SessionConfigKey.Permissions, SessionConfigKey.SandboxSource]) {
			if (config[key] !== undefined) {
				inherited[key] = config[key];
			}
		}
		return Object.keys(inherited).length > 0 ? inherited : undefined;
	}

	getAutonomousSessionConfig(config: Readonly<Record<string, unknown>>): Record<string, unknown> {
		const assistedAvailable = Array.isArray(config.availableApprovalModes)
			? config.availableApprovalModes.includes('assisted')
			: this._configurationService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey) !== true;
		return {
			[SessionConfigKey.Mode]: 'autopilot' satisfies SessionMode,
			...(assistedAvailable && config[SessionConfigKey.AutoApprove] !== 'autoApprove'
				? { [SessionConfigKey.AutoApprove]: 'assisted' satisfies AutoApproveLevel }
				: {}),
		};
	}

	async chatConfigCompletions(_params: IAgentChatConfigCompletionsParams): Promise<SessionConfigCompletionsResult> {
		// Branch completions (the only dynamic Copilot property) are owned by the
		// host now; no provider-specific completions remain.
		return { items: [] };
	}

	/** Records that `client` contributes to `chat` within the owning configuration scope. */
	getOrCreateActiveClient(chat: URI, context: URI | IAgentChatContext, client: { readonly clientId: string; readonly displayName?: string }, hostCustomizations?: readonly Customization[]): IActiveClient {
		const resolvedContext = resolveAgentChatContext(context, chat);
		const ownerSession = resolvedContext.owner.get();
		this._rememberHostCustomizations(ownerSession, hostCustomizations);
		const activeClient = this._getOrCreateActiveClient(ownerSession, undefined);
		const joined = this._adoptClientChat(activeClient, client.clientId, chat);
		// Anchor the customization directory (best-effort, idempotent) so
		// session-discovered customizations surface alongside this client's,
		// mirroring the previous eager resolution in `setClientCustomizations`.
		if (!activeClient.pluginController.directory) {
			this._getSessionCustomizationAnchors(ownerSession, resolvedContext.sessionSettings ?? this._sessionSettings.get(ownerSession)).then(
				anchors => {
					activeClient.pluginController.setDirectory(anchors.directory);
					if (anchors.applyAdditional) {
						activeClient.pluginController.setAdditionalDirectories(anchors.additionalDirectories);
					}
				},
				() => { /* best-effort anchoring */ },
			);
		}
		const handle = activeClient.getOrCreateHandle(client.clientId, client.displayName);
		if (joined) {
			const liveSession = this._findChatByUri(chat);
			if (liveSession) {
				this._scheduleExtensionCatchUp(liveSession, true);
			} else {
				// The caller publishes the client's customizations next; a restore snapshots them after its first await.
				this._restoreReleasedCanvasesWhenReady(chat);
			}
		}
		return handle;
	}

	/** Adds `chat` to the host-published membership for `clientId`, reporting whether membership grew. */
	private _adoptClientChat(activeClient: ActiveClient, clientId: string, chat: URI): boolean {
		if (activeClient.addClientChat(clientId, chat)) {
			this._logService.info(`[Copilot] Active client ${clientId} now contributes to chat ${chat.toString()}`);
			return true;
		}
		return false;
	}

	/** Removes `clientId` from one exact chat, dropping the client only when no chats remain. */
	removeActiveClient(chat: URI, context: URI | IAgentChatContext, clientId: string): void {
		const ownerSession = resolveAgentChatContext(context, chat).owner.get();
		const ownerSessionId = AgentSession.id(ownerSession);
		const activeClient = this._activeClients.get(ownerSession);
		if (!activeClient) {
			this._logService.info(`[Copilot:${ownerSessionId}] removeActiveClient: no active client state for clientId=${clientId}, chat=${chat.toString()}`);
			return;
		}
		const wasLastChat = activeClient.removeClientChat(clientId, chat);
		this._logService.info(`[Copilot:${ownerSessionId}] removeActiveClient: clientId=${clientId}, chat=${chat.toString()}, fullyRemoved=${wasLastChat}`);
		if (wasLastChat) {
			activeClient.removeClient(clientId);
		}
	}

	/**
	 * Routes a completed client tool call to the runtime of the chat that made it: the chat's own, else the runtime
	 * of the chat that spawned it. Never to another chat of its owner, which a moved chat (Block 4) no longer shares.
	 */
	onClientToolCallComplete(chat: URI, toolCallId: string, result: ToolCallResult, context?: IAgentChatContext): void {
		const spawnedFrom = resolveSubagentChatParent(context);
		const target = this._findChatByUri(chat) ?? (spawnedFrom ? this._findChatByUri(spawnedFrom.chat) : undefined);
		if (!target) {
			// Every `ChatToolCallComplete` is forwarded, also of SDK-owned tools and of chats without a runtime.
			this._logService.trace(`[Copilot] No runtime of ${chat.toString()} completes client tool call ${toolCallId}`);
			return;
		}
		target.handleClientToolCallComplete(toolCallId, result);
	}

	private async _sendMessage(chat: URI, prompt: string, attachments?: readonly MessageAttachment[], turnId?: string, senderClientId?: string, clientType = AgentHostClientType.Unknown, workingDirectories?: readonly URI[], operationContext?: URI | IAgentChatContext, clientTelemetryContext?: IAgentHostClientTelemetryContext): Promise<void> {
		try {
			await this._sendMessageOnce(chat, prompt, attachments, turnId, senderClientId, clientType, workingDirectories, operationContext, clientTelemetryContext);
		} catch (error) {
			const recovery = await this._handleChatOperationFailure(error, 'sendMessage', chat, turnId, operationContext);
			if (turnId && recovery?.failedTurnIds.has(turnId)) {
				return;
			}
			throw error;
		}
	}

	/**
	 * Reports why a live session no longer matches the configuration it should
	 * run with — a moved working directory, changed roots, a model that needs a
	 * new runtime, changed client tools, plugins or MCP definitions, or a new
	 * owner — or `undefined` when it can keep running. Acquires the chat's
	 * customization anchor for the check; see {@link _sessionRefreshReasonWithAnchor}.
	 */
	private async _sessionRefreshReason(
		context: IResolvedCopilotChatContext,
		entry: CopilotAgentSession,
		workingDirectories: readonly URI[] | undefined,
		options: ICopilotSessionRefreshCheckOptions,
	): Promise<string | undefined> {
		const activeClient = this._activeClients.get(context.ownerSession);
		const anchor = activeClient ? await this._acquireRefreshAnchor(activeClient, entry, workingDirectories) : undefined;
		try {
			return await this._sessionRefreshReasonWithAnchor(context, entry, workingDirectories, options, activeClient, anchor?.object);
		} finally {
			anchor?.dispose();
		}
	}

	/** The chat's own anchor set as a relaunch would apply it. */
	private _acquireRefreshAnchor(activeClient: ActiveClient, entry: CopilotAgentSession, workingDirectories: readonly URI[] | undefined) {
		return this._acquireChatCustomizationAnchor(activeClient, entry.customizationDirectory ?? entry.workingDirectory, workingDirectories !== undefined ? workingDirectories.slice(1) : entry.appliedAdditionalDirectories, entry.workspaceless);
	}

	private async _sessionRefreshReasonWithAnchor(
		context: IResolvedCopilotChatContext,
		entry: CopilotAgentSession,
		workingDirectories: readonly URI[] | undefined,
		options: ICopilotSessionRefreshCheckOptions,
		activeClient: ActiveClient | undefined,
		anchor: CustomizationAnchor | undefined,
	): Promise<CopilotSessionRefreshReason | undefined> {
		const selectedAgentUri = this._chatBackings.get(context.chatKey)?.agent?.uri;
		// MCP Stop still needs the queued sync to finish before it can resolve the server to stop.
		const waitToken = options.operation !== 'startMcpServer' ? options.token ?? CancellationToken.None : CancellationToken.None;
		const rootsChanged = workingDirectories !== undefined && !areAdditionalWorkingDirectoriesEqual(entry.appliedAdditionalDirectories, this._additionalCustomizationDirectories(workingDirectories));
		// The turn `prepareTurn` launched for revalidates against the state already
		// observed in memory: anything that changed since the launch is still caught,
		// without re-awaiting the syncs and workspace scans the launch just completed.
		// A sync or discovery refresh that started since then is not yet reflected
		// in that state, so the turn then awaits it like any other send.
		const useObservedState = (options.launchedForTurn === true || options.operation === 'warmChat') && !!activeClient?.pluginController.isSettled(anchor);
		if (options.operation === 'warmChat' && !useObservedState) {
			// The first send still validates the launch once the customizations settle.
			return undefined;
		}
		if (!useObservedState) {
			await activeClient?.pluginController.retryFailedClientSyncIfNeeded(waitToken);
		}
		// The stored directory is deliberately read on every operation: other writers (peer pins, rolled-back moves, chat migration) can
		// change it without any signal this entry could observe, so the read overlaps the snapshot work instead of being cached.
		const [storedWorkingDirectory, currentSnapshot] = await Promise.all([
			this._readStoredWorkingDirectory(context.resource),
			!activeClient ? undefined
				: useObservedState ? activeClient.currentSnapshot(context.chatKey, anchor, selectedAgentUri)
					: raceCancellationError(activeClient.snapshot(context.chatKey, anchor, selectedAgentUri), waitToken),
		]);
		const primaryDirectoryChanged = !!storedWorkingDirectory && !isEqual(entry.workingDirectory, storedWorkingDirectory);
		const structuralRestartReason = !entry.requiresRestartAfterWorkingDirectoryChange && !entry.requiresRestartAfterModelChange && !entry.requiresRestartAfterTelemetryRevocation && !entry.requiresRestartAfterProjectExtensionRevocation && activeClient && currentSnapshot
			? await raceCancellationError(activeClient.getRestartReason(entry.appliedSnapshot, context.chatKey, currentSnapshot, anchor), waitToken)
			: undefined;
		const currentDisabledRootMcpServers = currentSnapshot
			? await raceCancellationError(this._disabledRootMcpServers(context.ownerSession, currentSnapshot), waitToken)
			: undefined;
		const disabledRootMcpServersChanged = !!currentDisabledRootMcpServers && !equals(
			[...new Set(entry.appliedDisabledRootMcpServers)].sort(),
			[...new Set(currentDisabledRootMcpServers)].sort(),
		);
		return (entry.requiresRestartAfterWorkingDirectoryChange ? 'workingDirectoryChanged' : undefined)
			?? (primaryDirectoryChanged ? 'primaryDirectoryChanged' : undefined)
			?? (entry.requiresRestartAfterModelChange ? 'hydraFusionModelChanged' : undefined)
			?? (entry.requiresRestartAfterTelemetryRevocation ? 'telemetryRevoked' : undefined)
			?? (entry.requiresRestartAfterProjectExtensionRevocation ? 'projectExtensionTrustRevoked' : undefined)
			?? (rootsChanged ? 'additionalDirectoriesChanged' : undefined)
			?? structuralRestartReason
			?? (disabledRootMcpServersChanged ? 'disabledRootMcpServersChanged' : undefined)
			?? (entry.requiresMcpLaunchConfigurationRefresh ? 'mcpLaunchConfigurationRefresh' : undefined)
			?? (entry.requiresControlPlaneResync ? 'controlPlaneResync' : undefined)
			?? (entry.hasReleasedCanvasProjection ? 'canvasProjectionReleased' : undefined)
			?? (entry.requiresExtensionConsentRetry ? 'extensionConsentRetry' : undefined)
			// Canvas enablement is decided at launch, which can precede the client's configuration, such as a setting its experiment enables later.
			?? (this._requiresCanvasRuntimeRefresh(entry) ? 'canvasesEnabledChanged' : undefined)
			// `chat.useHooks` decides at launch which hooks the runtime loads and which callbacks VS Code registers. Background
			// subagents of an earlier turn would stop with the runtime, so the change waits until they finish.
			?? (!entry.hasActiveSubagents && (entry.hooksEnabled !== false) !== areCopilotHooksEnabled(this._configurationService) ? 'hooksEnabledChanged' : undefined)
			// The runtime decides Connector availability when a session opens, so a session launched with the other value is
			// replaced on its own at this boundary: a turn never starts on a session that disagrees with the setting.
			?? (this._requiresConnectorSettingRefresh(entry) ? 'connectorsEnabledChanged' : undefined)
			// The chat changed owner since this runtime launched: relaunch with the new owner's configuration at this turn boundary.
			?? (!isEqual(entry.launchOwner, context.ownerSession) ? 'ownerChanged' : undefined)
			?? (currentSnapshot && entry.clientToolsRequireRestart(currentSnapshot.tools) ? 'clientToolsChanged' : undefined);
	}

	private async _refreshSessionConfiguration(
		context: IResolvedCopilotChatContext,
		entry: CopilotAgentSession,
		workingDirectories: readonly URI[] | undefined,
		options: ICopilotSessionRefreshOptions,
	): Promise<CopilotAgentSession> {
		if (this._earlyLaunchReservation(context, entry)) {
			// An unclaimed early launch has nothing on disk, so it must never take
			// the resume-based restart below. A turn completes (or replaces) it;
			// an idle operation, such as starting an MCP server, keeps the draft unsent.
			return isIdleRefreshOperation(options.operation)
				? entry
				: this._materializeProvisional(context, workingDirectories, undefined, { token: options.token });
		}
		const activeClient = this._activeClients.get(context.ownerSession);
		// Held across a restart so the replacement reuses its discovery.
		const anchor = activeClient ? await this._acquireRefreshAnchor(activeClient, entry, workingDirectories) : undefined;
		try {
			return await this._refreshSessionConfigurationWithAnchor(context, entry, workingDirectories, options, activeClient, anchor?.object);
		} finally {
			anchor?.dispose();
		}
	}

	private async _refreshSessionConfigurationWithAnchor(
		context: IResolvedCopilotChatContext,
		entry: CopilotAgentSession,
		workingDirectories: readonly URI[] | undefined,
		options: ICopilotSessionRefreshOptions,
		activeClient: ActiveClient | undefined,
		anchor: CustomizationAnchor | undefined,
	): Promise<CopilotAgentSession> {
		const { operation, allowRestart, turnId } = options;
		const refreshReason = await this._sessionRefreshReasonWithAnchor(context, entry, workingDirectories, options, activeClient, anchor)
			?? (options.extensionEnablementResync ? 'extensionEnablementResync' : undefined);
		if (!refreshReason) {
			const tools = activeClient?.toolsForChat(context.chatKey);
			if (tools && !equals(entry.appliedSnapshot.tools, tools)) {
				await entry.updateClientTools(tools, options.token);
			}
			if (entry.hasPendingConnectorRefresh) {
				await entry.refreshConnectors(options.token);
			}
			await this._applyPendingModelSelection(context, entry, options.token ?? CancellationToken.None);
			return entry;
		}
		if (options.token?.isCancellationRequested) {
			throw new CancellationError();
		}
		if (options.extensionEnablementResync) {
			if (entry.isDisposed || this._findSessionBySdkId(entry.sessionId) !== entry) {
				throw new CopilotExtensionReconcileTargetUnavailableError();
			}
			const pending = this._extensionCatchUpPendingError(entry);
			if (pending) {
				throw pending;
			}
		}
		if (allowRestart === 'whenIdle' && entry.hasActiveTurn) {
			throw new CopilotSessionConfigurationBusyError(entry);
		}
		this._logService.info(`[Copilot:${context.ownerSessionId}] Session configuration changed, refreshing session: operation=${operation}, sdkSessionId=${entry.sessionId}, chat=${context.chatKey}, turnId=${turnId ?? '(none)'}, reason=${refreshReason}, clients=[${activeClient ? [...activeClient.toolSet.clientIds()].join(', ') || '(none)' : '(none)'}]`);
		void reportCopilotRuntimeRestart(this._telemetryService, {
			...createCopilotFailureCorrelation(context.ownerSession, context.chat, turnId, entry.sessionId, entry.currentTurnClientContext),
			kind: 'sdkSession',
			cause: refreshReason,
			firstTurn: !entry.hasCompletedTurn,
			phase: isIdleRefreshOperation(operation) ? 'idle' : 'turnPrepare',
		}, entry.completedTurnHistory);
		const requireSuccessfulDisconnect = options.extensionEnablementResync === true || entry.hasReleasedCanvasProjection;
		const publishReplacementInventory = requireSuccessfulDisconnect || !this._isExtensionEnablementCurrent(entry);
		const canvasHandoff = entry.takeCanvasProjection() ?? this._canvasHandoffs.get(entry.chatChannelUri);
		if (canvasHandoff) {
			this._canvasHandoffs.set(entry.chatChannelUri, canvasHandoff);
		}
		let replacement: CopilotAgentSession | undefined;
		const modelSelection = this._pendingModelSelections.get(context.chatKey) ?? entry.appliedModelSelection ?? entry.deselectedModel;
		if (modelSelection) {
			this._pendingModelSelections.set(context.chatKey, modelSelection);
		}
		try {
			// Finish a started restart so queued control operations can target the replacement runtime.
			await this._destroyLiveSession(entry, true, requireSuccessfulDisconnect);
			const token = isIdleRefreshOperation(operation) ? CancellationToken.None : options.token;
			if (entry.sessionId === context.sessionBackedId) {
				replacement = await this._resumeSession(entry.sessionId, context.chat, context.workspaceless, workingDirectories, undefined, token, context.surface);
			} else {
				replacement = await this._ensureResolvedChatSession(context, workingDirectories, undefined, token);
				if (!replacement) {
					throw new Error(`Cannot refresh Copilot session configuration for chat: ${context.chat.toString()}`);
				}
			}
			await this._applyPendingModelSelection(context, replacement, token ?? CancellationToken.None);
			if (!canvasHandoff && publishReplacementInventory) {
				replacement.publishCanvases();
			}
			return replacement;
		} finally {
			if (canvasHandoff) {
				this._settleCanvasHandoff(entry.chatChannelUri, canvasHandoff, replacement);
			}
		}
	}

	private _extensionSessionApprovalsForChat(chatKey: string): Set<string> {
		let approvals = this._extensionSessionApprovals.get(chatKey);
		if (!approvals) {
			approvals = new Set();
			this._extensionSessionApprovals.set(chatKey, approvals);
		}
		return approvals;
	}

	/** Commits handed-over canvases to the replacement the refresh kept, or closes them when there is none. */
	private _settleCanvasHandoff(chat: URI, handoff: ICopilotCanvasHandoff, replacement: CopilotAgentSession | undefined): void {
		if (this._canvasHandoffs.get(chat) !== handoff) {
			return;
		}
		this._canvasHandoffs.delete(chat);
		if (!replacement?.adoptCanvasHandoff(handoff)) {
			this._onDidChatProgress.fire({ kind: 'action', resource: chat, action: { type: ActionType.ChatCanvasesChanged, canvases: undefined } });
		}
	}

	private _canvasContinuityGeneration(chatKey: string): number {
		return this._canvasContinuityGenerations.get(chatKey) ?? 0;
	}

	private _retainReleasedCanvasContinuity(continuity: IReleasedCanvasContinuity): void {
		const chatKey = continuity.chat.toString();
		this._releasedCanvasContinuities.delete(chatKey);
		this._releasedCanvasContinuities.set(chatKey, continuity, Touch.AsNew);
		while (this._releasedCanvasContinuities.size > MAX_RELEASED_CANVAS_CONTINUITIES) {
			// Prefer keeping close intent, but never at the cost of the bound or of the entry just retained.
			let victim: IReleasedCanvasContinuity | undefined;
			let fallback: IReleasedCanvasContinuity | undefined;
			for (const [candidateKey, candidate] of this._releasedCanvasContinuities) {
				if (candidateKey === chatKey) {
					continue;
				}
				if (!candidate.handoff.pendingCloseInstanceIds?.size) {
					victim = candidate;
					break;
				}
				fallback ??= candidate;
			}
			victim ??= fallback;
			if (!victim) {
				break;
			}
			if (victim.handoff.pendingCloseInstanceIds?.size) {
				this._logService.warn(`[Copilot] Dropped pending canvas closes for ${victim.chat.toString()} after reaching the ${MAX_RELEASED_CANVAS_CONTINUITIES}-chat continuity limit`);
			}
			const victimKey = victim.chat.toString();
			this._releasedCanvasContinuities.delete(victimKey);
			this._canvasContinuityGenerations.set(victimKey, victim.generation + 1);
			this._publishCanvasRemoval(victim.chat);
		}
	}

	private _releasedCanvasContinuity(context: IResolvedCopilotChatContext): IReleasedCanvasContinuity | undefined {
		return this._getReleasedCanvasContinuity(context.chat, context.sdkSessionId, context.ownerSession);
	}

	private _claimedReleasedCanvasContinuity(context: IResolvedCopilotChatContext): IReleasedCanvasContinuity | undefined {
		const continuity = this._claimedReleasedCanvasContinuities.get(context.chatKey);
		return continuity
			&& continuity.generation === this._canvasContinuityGeneration(context.chatKey)
			&& (context.sdkSessionId === undefined || continuity.sdkSessionId === context.sdkSessionId)
			&& isEqual(continuity.ownerSession, context.ownerSession)
			? continuity
			: undefined;
	}

	private _getReleasedCanvasContinuity(chat: URI, expectedSdkSessionId?: string, expectedOwner?: URI): IReleasedCanvasContinuity | undefined {
		const chatKey = chat.toString();
		const continuity = this._releasedCanvasContinuities.get(chatKey, Touch.AsNew);
		if (!continuity) {
			return undefined;
		}
		if (!this._isCanvasContinuityCurrent(continuity, expectedSdkSessionId, expectedOwner)) {
			this._releasedCanvasContinuities.delete(chatKey);
			this._publishCanvasRemoval(chat);
			return undefined;
		}
		return continuity;
	}

	/** Whether `continuity` still belongs to its chat's current generation, SDK backing, and owner. */
	private _isCanvasContinuityCurrent(continuity: IReleasedCanvasContinuity, expectedSdkSessionId?: string, expectedOwner?: URI): boolean {
		const chatKey = continuity.chat.toString();
		const sdkSessionId = expectedSdkSessionId ?? this._chatBackings.get(chatKey)?.sdkSessionId;
		const owner = expectedOwner ?? this._chatOwners.get(chatKey)?.get();
		return continuity.generation === this._canvasContinuityGeneration(chatKey)
			&& (sdkSessionId === undefined || continuity.sdkSessionId === sdkSessionId)
			&& (owner === undefined || isEqual(continuity.ownerSession, owner));
	}

	private _claimReleasedCanvasContinuity(chat: URI, expectedSdkSessionId?: string, expectedOwner?: URI): IReleasedCanvasContinuity | undefined {
		const continuity = this._getReleasedCanvasContinuity(chat, expectedSdkSessionId, expectedOwner);
		if (!continuity) {
			return undefined;
		}
		const chatKey = chat.toString();
		this._releasedCanvasContinuities.delete(chatKey);
		this._claimedReleasedCanvasContinuities.set(chatKey, continuity);
		return continuity;
	}

	private _canvasHandoffForChat(chat: URI): ICopilotCanvasHandoff | undefined {
		return this._canvasHandoffs.get(chat) ?? this._claimedReleasedCanvasContinuities.get(chat.toString())?.handoff;
	}

	private _settleReleasedCanvasContinuity(continuity: IReleasedCanvasContinuity, replacement: CopilotAgentSession | undefined): void {
		const chatKey = continuity.chat.toString();
		if (this._claimedReleasedCanvasContinuities.get(chatKey) !== continuity) {
			return;
		}
		this._claimedReleasedCanvasContinuities.delete(chatKey);
		try {
			// A restore can outlive a backing replacement or chat move, so recheck what the claim validated.
			const current = this._isCanvasContinuityCurrent(continuity);
			if (replacement) {
				const settled = current
					? replacement.adoptCanvasHandoff(continuity.handoff)
					: replacement.discardCanvasHandoff(continuity.handoff);
				if (!settled) {
					if (current) {
						this._retainReleasedCanvasContinuity(continuity);
						this._publishReleasedCanvasContinuity(continuity);
					} else {
						this._publishCanvasRemoval(continuity.chat);
					}
				}
				return;
			}
			if (current) {
				this._retainReleasedCanvasContinuity(continuity);
				this._publishReleasedCanvasContinuity(continuity);
			} else {
				this._publishCanvasRemoval(continuity.chat);
			}
		} finally {
			this._pruneCanvasContinuityGeneration(chatKey);
		}
	}

	private _invalidateCanvasContinuity(chat: URI, forgetAfterSettlement = false): void {
		const chatKey = chat.toString();
		if (forgetAfterSettlement) {
			this._forgetCanvasContinuityAfterSettlement.add(chatKey);
		}
		this._canvasContinuityGenerations.set(chatKey, this._canvasContinuityGeneration(chatKey) + 1);
		if (this._releasedCanvasContinuities.delete(chatKey)) {
			this._publishCanvasRemoval(chat);
		}
		this._pruneCanvasContinuityGeneration(chatKey);
	}

	private _pruneCanvasContinuityGeneration(chatKey: string): void {
		if (!this._forgetCanvasContinuityAfterSettlement.has(chatKey)
			|| this._releasedCanvasContinuities.has(chatKey)
			|| this._claimedReleasedCanvasContinuities.has(chatKey)
			|| this._canvasRestores.has(URI.parse(chatKey))) {
			return;
		}
		this._forgetCanvasContinuityAfterSettlement.delete(chatKey);
		this._canvasContinuityGenerations.delete(chatKey);
	}

	private _publishReleasedCanvasContinuity(continuity: IReleasedCanvasContinuity, published?: readonly string[]): void {
		for (const projection of this._openCanvasHandoffProjections(continuity.handoff)) {
			this._onDidChatProgress.fire({
				kind: 'canvas',
				chat: continuity.chat,
				resource: projection.resource,
				state: projection.canvas,
			});
		}
		this._publishCanvasHandoffMembership(continuity.chat, continuity.handoff, published);
	}

	/** Publishes only membership, so states a replacement runtime already published keep their sources. */
	private _publishCanvasHandoffMembership(chat: URI, handoff: ICopilotCanvasHandoff, published?: readonly string[]): void {
		const resources = this._openCanvasHandoffProjections(handoff).map(projection => projection.resource.toString());
		const current = published ?? [];
		if (published === undefined || resources.length !== current.length || resources.some((resource, index) => resource !== current[index])) {
			this._onDidChatProgress.fire({
				kind: 'action',
				resource: chat,
				action: {
					type: ActionType.ChatCanvasesChanged,
					canvases: resources.length > 0 ? resources.map(resource => ({ resource })) : undefined,
				},
			});
		}
	}

	private _openCanvasHandoffProjections(handoff: ICopilotCanvasHandoff): ICopilotCanvasHandoff['projections'] {
		const pendingCloseInstanceIds = handoff.pendingCloseInstanceIds;
		return handoff.projections.filter(projection => !pendingCloseInstanceIds?.has(projection.canvas.instanceId));
	}

	private _publishCanvasRemoval(chat: URI): void {
		this._onDidChatProgress.fire({
			kind: 'action',
			resource: chat,
			action: { type: ActionType.ChatCanvasesChanged, canvases: undefined },
		});
	}

	private _closeReleasedCanvas(continuity: IReleasedCanvasContinuity, resource: URI): void {
		if (!this._recordPendingCanvasClose(continuity.handoff, resource)) {
			return;
		}
		if (this._claimedReleasedCanvasContinuities.get(continuity.chat.toString()) !== continuity) {
			this._retainReleasedCanvasContinuity(continuity);
		}
		this._publishCanvasHandoffMembership(continuity.chat, continuity.handoff, this._canvasWatches.get(continuity.chat)?.published());
	}

	/** Records a close for the runtime that adopts the handoff. Returns false when the handoff does not hold the canvas. */
	private _recordPendingCanvasClose(handoff: ICopilotCanvasHandoff, resource: URI): boolean {
		const projection = handoff.projections.find(candidate => isEqual(candidate.resource, resource));
		if (!projection) {
			return false;
		}
		const pendingCloseInstanceIds = handoff.pendingCloseInstanceIds instanceof Set
			? handoff.pendingCloseInstanceIds
			: new Set<string>(handoff.pendingCloseInstanceIds);
		handoff.pendingCloseInstanceIds = pendingCloseInstanceIds;
		pendingCloseInstanceIds.add(projection.canvas.instanceId);
		return true;
	}

	private _refreshCanvasWatch(chat: URI): void {
		const host = this._canvasWatches.get(chat);
		if (!host) {
			return;
		}
		const live = this._findChatByUri(chat);
		if (live) {
			live.republishCanvasProjection(host.published());
			return;
		}
		const continuity = this._getReleasedCanvasContinuity(chat);
		if (!continuity) {
			return;
		}
		this._publishReleasedCanvasContinuity(continuity, host.published());
		this._restoreReleasedCanvasesWhenReady(chat);
	}

	/**
	 * Restores an observed chat's released canvases once a client contributes to it again. Until then the
	 * active client lacks that client's customizations, and a resume would start without its canvas providers.
	 */
	private _restoreReleasedCanvasesWhenReady(chat: URI): void {
		const host = this._canvasWatches.get(chat);
		const continuity = host && this._getReleasedCanvasContinuity(chat);
		if (host && continuity && this._canRestoreReleasedCanvases(continuity)) {
			this._restoreReleasedCanvasContinuity(chat, host);
		}
	}

	private _canRestoreReleasedCanvases(continuity: IReleasedCanvasContinuity): boolean {
		return continuity.handoff.projections.some(projection => !continuity.handoff.pendingCloseInstanceIds?.has(projection.canvas.instanceId))
			&& this._activeClients.get(continuity.ownerSession)?.hasContributors(continuity.chat.toString()) === true;
	}

	private _restoreReleasedCanvasContinuity(chat: URI, host: IAgentChatCanvasWatchHost): void {
		if (this._canvasRestores.has(chat)) {
			return;
		}
		const restore = (async () => {
			if (this._canvasWatches.get(chat) !== host) {
				return;
			}
			const operationContext = await host.resolveContext();
			if (this._canvasWatches.get(chat) !== host) {
				return;
			}
			const context = this._resolveChatContext(chat, operationContext);
			const continuity = this._releasedCanvasContinuity(context);
			if (!continuity || !this._canRestoreReleasedCanvases(continuity)) {
				return;
			}
			if (this._canvasWatches.get(chat) !== host) {
				return;
			}
			await this._withSessionCanvasChat(context.ownerSession, chat, operationContext, 'restoreCanvases', async () => { });
			if (!this._canvasWatches.has(chat)) {
				await this._releaseChat(chat, operationContext, {
					reason: () => continuity.generation === this._canvasContinuityGeneration(context.chatKey) ? 'idle' : 'other',
				});
			}
		})().catch(error => {
			if (error instanceof ProtocolError && error.code === AHP_SESSION_NOT_FOUND) {
				this._invalidateCanvasContinuity(chat);
			}
			this._logService.warn(`[Copilot] Failed to restore released canvases for ${chat.toString()}: ${getErrorMessage(error)}`);
		}).finally(() => {
			if (this._canvasRestores.get(chat) === restore) {
				this._canvasRestores.delete(chat);
			}
			this._pruneCanvasContinuityGeneration(chat.toString());
			const current = this._canvasWatches.get(chat);
			if (current && current !== host) {
				this._refreshCanvasWatch(chat);
			}
		});
		this._canvasRestores.set(chat, restore);
	}

	private async _assertTurnWorkingDirectory(context: IResolvedCopilotChatContext, entry: CopilotAgentSession): Promise<void> {
		const storedWorkingDirectory = await this._readStoredWorkingDirectory(context.resource);
		if (storedWorkingDirectory && !isEqual(entry.workingDirectory, storedWorkingDirectory)) {
			throw new Error(`Cannot send to Copilot chat '${context.chat.toString()}': its working directory is unavailable; the runtime was opened against a fallback directory for history only`);
		}
	}

	private async _sendMessageOnce(chat: URI, prompt: string, attachments?: readonly MessageAttachment[], turnId?: string, senderClientId?: string, clientType = AgentHostClientType.Unknown, workingDirectories?: readonly URI[], operationContext?: URI | IAgentChatContext, clientTelemetryContext?: IAgentHostClientTelemetryContext): Promise<void> {
		const context = this._resolveSendChatContext(chat, operationContext);
		const sendContext = operationContext && !URI.isUri(operationContext) ? operationContext : undefined;
		const stageRecorder = sendContext?.sendStageRecorder;
		stageRecorder?.mark('queue');
		await this._queueChatTurn(context, 'sendMessage', turnId, async (token, enterUnboundedPhase) => {
			const beforePin = this._resolveSendChatContext(chat, operationContext);
			const credential = this._captureChatCredential(beforePin, turnId);
			await this._applyChatCredentialBoundary(beforePin, credential, turnId);
			const current = this._resolveSendChatContext(chat, operationContext);
			this._getOrCreateActiveClient(current.ownerSession, undefined).setPreferredClient(current.chatKey, senderClientId);
			let entry: CopilotAgentSession | undefined = current.target;
			const hadCachedEntry = !!entry;
			stageRecorder?.mark('refresh');
			// The turn `prepareTurn` launched this session for revalidates its
			// configuration against the state already observed in memory.
			const launchedForTurn = !!entry && turnId !== undefined && this._preparedTurnLaunches.get(entry) === turnId;
			if (entry && this._earlyLaunchReservation(current, entry)) {
				entry = await this._materializeProvisional(current, workingDirectories, stageRecorder, { token, operationContext });
			} else if (entry) {
				this._preparedTurnLaunches.delete(entry);
				entry = await this._refreshSessionConfiguration(current, entry, workingDirectories, { operation: 'sendMessage', allowRestart: 'always', turnId, token, launchedForTurn });
			} else {
				await this._activeClients.get(current.ownerSession)?.pluginController.retryFailedClientSyncIfNeeded(token);
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				entry = await this._ensureResolvedChatSession(current, workingDirectories, stageRecorder, token, operationContext);
			}
			if (!entry) {
				this._logService.info(`[Copilot:${current.ownerSessionId}] No cached entry${hadCachedEntry ? ' (was evicted by configuration refresh)' : ''}, calling _resumeSession`);
			}
			entry ??= await this._ensureResolvedChatSession(current, workingDirectories, stageRecorder, token, operationContext);
			if (!entry) {
				throw new Error(`[Copilot] sendMessage for unknown chat: ${chat.toString()}`);
			}
			entry = await this._catchUpExtensionsForTurn(current, entry, workingDirectories, { operation: 'sendMessage', allowRestart: 'whenIdle', turnId, token });
			// The refresh already compared a warm runtime it left in place with the stored directory.
			if (entry !== current.target) {
				await this._assertTurnWorkingDirectory(current, entry);
			}
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			if (credential) {
				entry.assertScopedCredential(credential);
			}

			await this._applyPendingModelSelection(current, entry, token);
			await this._reselectUnavailableModelSource(current, entry, token);
			await this._catchUpExtensionsUntilCurrent(entry, token);
			if (turnId) {
				entry.resetTurnState(turnId, senderClientId, clientType, clientTelemetryContext);
				let claimed: CopilotAgentSession | undefined;
				try {
					claimed = await this._claimSessionForTurn(current, entry, { turnId, senderClientId, clientType, clientTelemetryContext, workingDirectories, stageRecorder, operationContext, enterUnboundedPhase }, token);
				} catch (err) {
					// The turn never reached the runtime, so no runtime event ends it.
					entry.discardActiveTurn();
					throw err;
				}
				if (!claimed) {
					return;
				}
				if (claimed !== entry) {
					entry = claimed;
					if (credential) {
						entry.assertScopedCredential(credential);
					}
					try {
						// Taking over launched a runtime that a change saved meanwhile may have left unconfirmed.
						await this._catchUpExtensionsUntilCurrent(entry, token);
					} catch (err) {
						entry.discardActiveTurn();
						throw err;
					}
				}
			}

			try {
				const sdkMode = this._resolveSdkMode(current.ownerSession, current.chat);
				enterUnboundedPhase();
				stageRecorder?.mark('turnPrepare');
				// The guidance of the route this turn was routed to rides its message, when the chat has not been told it. An ephemeral session does none of the chat's work.
				const guidanceNote = entry.isEphemeral ? undefined : this._modelRouterGuidance.noteFor(current.chatKey, turnId);
				const hostInstructions = resolveAgentHostInstructions(operationContext);
				await entry.send(prompt, attachments, turnId, sdkMode, senderClientId, clientType, guidanceNote ? [...hostInstructions ?? [], guidanceNote] : hostInstructions, clientTelemetryContext, sendContext?.agentMergeTurn === true, stageRecorder, sendContext?.originalMessageText, toCopilotMessageSource(sendContext?.messageProvenance), sendContext?.turnStartCheckpoint);
				if (!token.isCancellationRequested) {
					this._deliverPendingSteering(chat, entry);
				}
			} catch (err) {
				const errCode = (err as { code?: number })?.code;
				const errMsg = err instanceof Error ? err.message : String(err);
				this._logService.error(`[Copilot:${current.ownerSessionId}] entry.send() failed: code=${errCode}, message=${errMsg}, hadCachedEntry=${hadCachedEntry}, errorType=${err?.constructor?.name}`);
				throw err;
			}
		});
	}

	/**
	 * Makes sure no other process is running a chat's session before its turn is sent. When one is, asks in the turn
	 * whether to take the session over. Taking over reloads it from storage, so the turn continues after the other
	 * process's turns, and the host replaces the chat's turns with the reloaded ones. Returns the session to send the
	 * turn to, or `undefined` when the user cancelled the turn. Throws when the turn can't be sent, leaving the caller
	 * to end it.
	 */
	private async _claimSessionForTurn(current: IResolvedCopilotChatContext, entry: CopilotAgentSession, turn: ICopilotTurnClaim, token: CancellationToken): Promise<CopilotAgentSession | undefined> {
		const sdkSessionId = entry.sessionId;
		let inUse = false;
		try {
			// The chat's own client: its runtime's lock on the session doesn't count as another process.
			const client = await this._ensureClientForChat(current.chat);
			inUse = (await client.rpc.sessions.checkInUse({ sessionIds: [sdkSessionId] })).inUse.includes(sdkSessionId);
		} catch (err) {
			this._logService.warn(`[Copilot:${current.ownerSessionId}] Couldn't check whether another process runs session ${sdkSessionId}; sending turn ${turn.turnId}`, err);
		}
		// The turn may have been stopped while the check ran.
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (!inUse) {
			return entry;
		}
		turn.enterUnboundedPhase();
		const answer = entry.askToTakeOverSessionInUse();
		if (!answer) {
			throw new ProtocolError(AhpErrorCodes.Conflict, localize('copilotAgent.sessionInUseTurn', "This session is open in another Copilot CLI process. Exit the session there, then send your message again."));
		}
		const takeOver = await answer;
		// Stopping the turn also declines the question; the host has already ended the turn then.
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (!takeOver) {
			this._logService.info(`[Copilot:${current.ownerSessionId}] Not sending turn ${turn.turnId}: session ${sdkSessionId} is open in another process`);
			entry.cancelTurnBeforeSend();
			return undefined;
		}
		this._logService.info(`[Copilot:${current.ownerSessionId}] Taking over session ${sdkSessionId} from another process; reloading it from storage`);
		const selection = entry.appliedModelSelection;
		entry.releaseTurnForReplacement();
		await this._destroyLiveSession(entry, true);
		this._persistedChatHistory.delete(current.chatKey);
		this._modelRouterGuidance.historyChangedElsewhere(current.chatKey);
		const resumed = await this._ensureResolvedChatSession({ ...current, target: undefined }, turn.workingDirectories, turn.stageRecorder, token, turn.operationContext);
		if (!resumed) {
			throw new Error(`[Copilot] Couldn't reload session ${sdkSessionId} to take it over`);
		}
		if (selection) {
			await this._applyModelSelection(current, resumed, selection, token);
		}
		// Read before this turn runs: the host keeps the running turn, which the reloaded turns would list under another id.
		this._onDidChangeChatHistory.fire({ chat: current.chat, turns: await resumed.getMessages(), replace: true });
		resumed.resetTurnState(turn.turnId, turn.senderClientId, turn.clientType, turn.clientTelemetryContext);
		return resumed;
	}

	/**
	 * Translates the AHP-side `mode` to the Copilot SDK's three-mode space
	 * (`interactive` / `plan` / `autopilot`). With Autopilot living on the
	 * `mode` axis the mapping is now direct:
	 *
	 *  - `mode='plan'` → SDK `plan`.
	 *  - `mode='autopilot'` → SDK `autopilot` (autonomous, continue-until-done).
	 *  - `mode='interactive'` → SDK `interactive`.
	 *
	 * Tool auto-approval is governed independently by the orthogonal
	 * `autoApprove` axis (Default / Bypass), enforced by the agent
	 * host's own permission handler — which the SDK still invokes even under
	 * autopilot mode.
	 *
	 * Returns `undefined` when no mode is configured for the session, so
	 * the SDK's current mode is left untouched.
	 */
	private _resolveSdkMode(session: URI, chat: URI): CopilotSdkMode | undefined {
		const mode = this._configurationService.getChatEffectiveValue({ session: session.toString(), chat: chat.toString() }, platformSessionSchema, SessionConfigKey.Mode);
		switch (mode) {
			case 'plan':
				return 'plan';
			case 'autopilot':
				return 'autopilot';
			case 'interactive':
				return 'interactive';
			default:
				return undefined;
		}
	}

	/**
	 * Reads the session's current `mode` and `autoApprove` axis values so the
	 * slash-command completion provider can hide config-action toggles that would
	 * be a no-op (e.g. `/autopilot on` while already in autopilot).
	 */
	/** The completing chat's effective mode and approvals, which it may set for itself; the session's when the host does not know the chat. */
	private _getSessionConfigState(sessionId: string, chat: string | undefined): ICopilotConfigSlashCommandState {
		const session = this._sessionResourceForCompletions(sessionId).toString();
		if (chat === undefined) {
			return {
				mode: this._configurationService.getEffectiveValue(session, platformSessionSchema, SessionConfigKey.Mode),
				autoApprove: this._configurationService.getEffectiveValue(session, platformSessionSchema, SessionConfigKey.AutoApprove),
			};
		}
		const target = { session, chat };
		return {
			mode: this._configurationService.getChatEffectiveValue(target, platformSessionSchema, SessionConfigKey.Mode),
			autoApprove: this._configurationService.getChatEffectiveValue(target, platformSessionSchema, SessionConfigKey.AutoApprove),
		};
	}

	setPendingMessages(chat: URI, steeringMessage: PendingMessage | undefined, _queuedMessages: readonly PendingMessage[], steeringSender?: IAgentPendingMessageSender): void {
		if (this._isShuttingDown) {
			return;
		}
		const chatKey = chat.toString();
		if (!steeringMessage) {
			this._pendingSteeringMessages.delete(chatKey);
			return;
		}
		const pending = this._pendingSteeringMessages.get(chatKey);
		const target = this._findChatByUri(chat);
		const preparing = this._pendingChatTurns.has(chatKey);
		if (!target && !preparing && !pending) {
			this._logService.warn(`[Copilot] setPendingMessages: chat not found for ${chatKey}`);
			return;
		}
		this._pendingSteeringMessages.set(chatKey, { message: steeringMessage, sender: steeringSender });
		if (target && !this._preparedTurnLaunches.has(target) && (target.hasRunningTurn || (!preparing && !pending))) {
			this._deliverPendingSteering(chat, target);
		}
	}

	private _deliverPendingSteering(chat: URI, target: CopilotAgentSession): void {
		const chatKey = chat.toString();
		const pending = this._pendingSteeringMessages.get(chatKey);
		if (!pending) {
			return;
		}
		const sender = pending.sender;
		if (target.usesScopedGitHubCredentials && sender?.credentials) {
			const principal = this._credentialSources.get(chatKey)?.principal;
			const senderPrincipal = sender?.credentials?.principal;
			if (principal?.apiOrigin !== senderPrincipal?.apiOrigin || principal?.userId !== senderPrincipal?.userId) {
				return;
			}
		}
		void target.sendSteering(pending.message, sender).then(sent => {
			if (!sent) {
				// The legacy slot has no host queue to return the message to, so clear its pending row as before.
				this._onDidChatProgress.fire({ kind: 'steering_consumed', chat, id: pending.message.id });
			}
		}, error => {
			if (target.usesScopedGitHubCredentials && !this._pendingSteeringMessages.has(chatKey) && !this._isShuttingDown) {
				this._pendingSteeringMessages.set(chatKey, pending);
			}
			this._logService.warn(`[Copilot] Steering was not admitted: ${getErrorMessage(error)}`);
		});
		this._pendingSteeringMessages.delete(chatKey);
	}

	sendSteeringMessage(chat: URI, message: PendingMessage, sender?: IAgentPendingMessageSender, provenance?: AgentMessageProvenance): boolean | Promise<boolean> {
		const target = this._findChatByUri(chat);
		if (this._isShuttingDown || !target?.hasRunningTurn || this._preparedTurnLaunches.has(target)) {
			return false;
		}
		return target.sendSteering(message, sender, provenance);
	}

	withdrawSteeringMessage(chat: URI, messageId: string): void {
		void this._findChatByUri(chat)?.withdrawSteering(messageId);
	}

	private async _prepareChat(chat: URI, sessionOrContext: URI | IAgentChatContext): Promise<IAgentPrepareChatResult> {
		if (this._isShuttingDown) {
			return {};
		}
		const context = this._resolveChatContext(chat, sessionOrContext);
		const recordedError = this._readOnlyChatInputErrors.get(context.chatKey);
		if (!recordedError) {
			return {};
		}
		if (recordedError.errorType === 'sessionAdoptionPending') {
			return { error: recordedError };
		}
		if (context.target) {
			this._readOnlyChatInputErrors.delete(context.chatKey);
			return {};
		}
		return this._queueChat(context.lifetimeId, context.sequencerKey, 'prepareChat', async () => {
			const resolved = this._resolveChatContext(chat, sessionOrContext);
			if (resolved.target) {
				this._readOnlyChatInputErrors.delete(context.chatKey);
				return {};
			}
			try {
				if (resolved.credentials) {
					await this._applyChatCredentialBoundary(resolved, this._captureChatCredential(resolved));
				}
				await this._ensureResolvedChatSession(resolved);
				this._readOnlyChatInputErrors.delete(context.chatKey);
				return {};
			} catch (err) {
				const error = getReadOnlyHistoryError(err);
				if (error) {
					this._readOnlyChatInputErrors.set(context.chatKey, error);
					return { error };
				}
				throw err;
			}
		});
	}

	private async _getChatMessages(chat: URI, sessionOrContext: URI | IAgentChatContext): Promise<readonly Turn[]> {
		if (this._isShuttingDown) {
			return [];
		}
		// A subagent transcript is identified by its host-supplied tool spawn
		// edge, never by recognizing a shape in the addressed URI.
		if (resolveSubagentChatParent(sessionOrContext)) {
			return this._getSubagentChatMessages(chat, sessionOrContext);
		}
		const context = this._resolveChatContext(chat, sessionOrContext);
		if (this._provisionalSessions.get(context.provisionalKey)?.sdkSessionId === context.sdkSessionId) {
			return [];
		}
		// Session hydration can request history before the returning client republishes its customizations.
		// Keep released canvas continuity cold until that publication can resume the runtime with its providers.
		const releasedCanvasContinuity = !context.target && context.sdkSessionId ? this._releasedCanvasContinuity(context) : undefined;
		if (!context.target && context.sdkSessionId && (context.credentials || releasedCanvasContinuity || this._readOnlyChatInputErrors.get(context.chatKey)?.errorType === 'sessionAdoptionPending')) {
			return (await this._readPersistedChatHistory(context, context.sdkSessionId)).turns;
		}
		const entry = await this._queueChat(context.lifetimeId, context.sequencerKey, 'getChatMessages', async () => {
			const resolved = this._resolveChatContext(chat, sessionOrContext);
			if (!resolved.target && resolved.credentials) {
				await this._applyChatCredentialBoundary(resolved, this._captureChatCredential(resolved));
			}
			return this._ensureResolvedChatSession(resolved).catch(err => {
				if (err instanceof SessionWorkingDirectoryMissingError || err instanceof CopilotMcpConfigReadError) {
					if (context.sdkSessionId) {
						this._logService.info(`[Copilot:${context.ownerSessionId}] Falling back to persisted history from disk on restore: ${err.message}`);
						return 'persistedHistory' as const;
					}
					throw err;
				}
				const error = getReadOnlyHistoryError(err);
				if (error && context.sdkSessionId) {
					this._logService.info(`[Copilot:${context.ownerSessionId}] Runtime unavailable on restore; reading persisted history from disk: ${getErrorMessage(err)}`);
					this._readOnlyChatInputErrors.set(context.chatKey, error);
					return 'persistedHistory' as const;
				}
				if (context.sdkSessionId) {
					throw err;
				}
				this._logService.warn(`[Copilot:${context.ownerSessionId}] Failed to resolve chat for message lookup`, err);
				return undefined;
			});
		});
		if (entry === 'persistedHistory') {
			return (await this._readPersistedChatHistory(context, context.sdkSessionId!)).turns;
		}
		this._readOnlyChatInputErrors.delete(context.chatKey);
		if (!entry) {
			return [];
		}
		return entry.getMessages();
	}

	/** Reads an isolated chat's journal without acquiring execution credentials or starting its extensions. */
	private _readPersistedChatHistory(context: IResolvedCopilotChatContext, sdkSessionId: string): Promise<Awaited<ReturnType<typeof mapSessionEvents>>> {
		const identity = JSON.stringify([sdkSessionId, context.ownerSession.toString(), context.resource.toString(), context.ownerRef.getSubagentChatUriFormat()]);
		const existing = this._persistedChatHistory.get(context.chatKey);
		if (existing?.identity === identity) {
			return existing.result;
		}
		const result = this._doReadPersistedChatHistory(context, sdkSessionId);
		this._persistedChatHistory.set(context.chatKey, { identity, result });
		result.catch(() => {
			if (this._persistedChatHistory.get(context.chatKey)?.result === result) {
				this._persistedChatHistory.delete(context.chatKey);
			}
		});
		return result;
	}

	private async _doReadPersistedChatHistory(context: IResolvedCopilotChatContext, sdkSessionId: string): Promise<Awaited<ReturnType<typeof mapSessionEvents>>> {
		const lifetime = this._getOrCreateSessionLifetime(context.lifetimeId);
		const lease = await lifetime?.acquire();
		if (!lease) {
			throw new CancellationError();
		}
		try {
			const [events, metadata] = await Promise.all([
				this._withChatStorageClient(context.chatKey, client => readCopilotSessionEvents(cursor =>
					client.rpc.sessions.readPersistedEvents({ sessionId: sdkSessionId, cursor, max: 1000, direction: 'backward' }), CancellationToken.None), true).catch(async error => {
						if (!isCopilotJournalCorruptionError(error)) {
							throw error;
						}
						if (this._readOnlyChatInputErrors.get(context.chatKey)?.errorType !== 'sessionAdoptionPending') {
							this._readOnlyChatInputErrors.set(context.chatKey, getReadOnlyHistoryError(error)!);
						}
						this._logService.warn(`[Copilot:${context.ownerSessionId}] Persisted journal is invalid; attempting read-only transcript recovery`);
						if (!/^[a-zA-Z0-9_-]+$/.test(sdkSessionId)) {
							throw new Error('Invalid Copilot session ID for transcript recovery');
						}
						return recoverCopilotSessionHistory(resourceJoinPath(this._copilotHomeService.home, 'session-state', sdkSessionId, 'events.jsonl').fsPath, this._logService);
					}),
				this._readSessionMetadata({ storage: context.resource, owner: context.ownerSession }, context.workspaceless),
			]);
			if (this._isShuttingDown) {
				throw new CancellationError();
			}
			const reference = this._sessionDataService.openDatabase(context.resource);
			try {
				const backing = this._chatBackings.get(context.chatKey);
				const result = await mapSessionEvents(context.resource, reference.object, events, context.chat, context.ownerSession, createCopilotSessionPathMapper(metadata.workingDirectory && toCopilotWorkspace(metadata.workingDirectory), resourceJoinPath(this._copilotHomeService.home, 'session-state', sdkSessionId)), {
					logService: this._logService,
					resolveSubagentChatUri: toolCallId => subagentChatUri(context.ownerRef.getSubagentChatUriFormat(), context.ownerSession.toString(), context.chatKey, toolCallId),
					workingDirectory: metadata.workingDirectory,
					clientToolNames: new Set(this._activeClients.get(context.ownerSession)?.toolSet.merged().map(tool => tool.name) ?? []),
					model: backing?.model ?? metadata.model,
					agent: backing?.agent ?? metadata.agent,
					interruptedTurnError: {
						errorType: 'executionInterrupted',
						message: localize('copilotAgent.interruptedTurn', "The agent was interrupted before this request finished."),
					},
				});
				await restoreStoredShellOutputs([
					{ turns: result.turns, chat: context.chat },
					...Array.from(result.subagentTurnsByToolCallId, ([toolCallId, turns]) => ({
						turns,
						chat: URI.parse(subagentChatUri(context.ownerRef.getSubagentChatUriFormat(), context.ownerSession.toString(), context.chatKey, toolCallId)),
					})),
				], context.resource, context.ownerSession, reference.object);
				return result;
			} finally {
				reference.dispose();
			}
		} finally {
			lease.dispose();
		}
	}

	/** Reconstructs a subagent transcript from the parent chat named by the host-supplied tool origin. */
	private async _getSubagentChatMessages(chat: URI, sessionOrContext: URI | IAgentChatContext): Promise<readonly Turn[]> {
		const spawnedFrom = resolveSubagentChatParent(sessionOrContext);
		if (!spawnedFrom) {
			this._logService.warn(`[Copilot] Subagent chat ${chat.toString()} addressed without its host-supplied tool-call origin; no turns to reconstruct`);
			return [];
		}
		const { owner, credentials } = resolveAgentChatContext(sessionOrContext, chat);
		// Subagent chats move with their parent, so the parent shares the subagent's owner. It resumes from the storage
		// recorded when it was created or restored (a peer's own resource), or its live runtime's; a parent neither
		// recorded nor live has no known storage.
		const parentStorage = this._chatStorageScopes.get(spawnedFrom.chat.toString()) ?? this._findChatByUri(spawnedFrom.chat)?.resourceUri;
		if (!parentStorage) {
			this._logService.warn(`[Copilot] Subagent chat ${chat.toString()}: its parent ${spawnedFrom.chat.toString()} is not restored; no turns to reconstruct`);
			return [];
		}
		const parentContext = this._resolveChatContext(spawnedFrom.chat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner, resource: parentStorage, credentials });
		if (!parentContext.target && parentContext.sdkSessionId && (parentContext.credentials || this._readOnlyChatInputErrors.get(parentContext.chatKey)?.errorType === 'sessionAdoptionPending')) {
			const history = await this._readPersistedChatHistory(parentContext, parentContext.sdkSessionId);
			return history.subagentTurnsByToolCallId.get(spawnedFrom.toolCallId) ?? [];
		}
		const parentEntry = await this._ensureResolvedChatSession(parentContext).catch(err => {
			const error = getReadOnlyHistoryError(err);
			if ((err instanceof SessionWorkingDirectoryMissingError || err instanceof CopilotMcpConfigReadError || error) && parentContext.sdkSessionId) {
				this._logService.info(`[Copilot:${parentContext.ownerSessionId}] Runtime unavailable on subagent restore; reading persisted history from disk: ${getErrorMessage(err)}`);
				if (error) {
					this._readOnlyChatInputErrors.set(parentContext.chatKey, error);
				}
				return 'persistedHistory' as const;
			}
			this._logService.warn(`[Copilot:${parentContext.sdkSessionId ?? parentContext.ownerSessionId}] Failed to resume exact source chat for subagent restore`, err);
			return undefined;
		});
		if (parentEntry === 'persistedHistory') {
			const history = await this._readPersistedChatHistory(parentContext, parentContext.sdkSessionId!);
			return history.subagentTurnsByToolCallId.get(spawnedFrom.toolCallId) ?? [];
		}
		return parentEntry?.getSubagentMessages(spawnedFrom.toolCallId) ?? [];
	}

	/** Releases provider-owned resources once the last chat sharing `scope` is gone. */
	private async _finalizeConfigurationScope(scope: URI, scopeId: string, workspacelessHint: boolean): Promise<void> {
		// Session-level on purpose: the whole session ends here, and its own scratch folder goes with it.
		const isWorkspaceless = workspacelessHint || this._sessionSettings.get(scope)?.workspaceless === true;
		this._provisionalSessions.delete(scopeId);
		await this._sessionLifetimes.get(scopeId)?.dispose(async () => { });
		this._activeClients.get(scope)?.dispose();
		this._activeClients.delete(scope);
		this._hostCustomizations.delete(scope);
		this._sessionSettings.delete(scope);
		if (isWorkspaceless) {
			await this._cleanupWorkspacelessScratchDir(this._workspacelessScratchDir(scopeId), scopeId);
		}
		this._otelService.releaseSessionTraceContext(scope.toString());
		await this._applyPendingClientRestart();
	}

	private async _abortSession(chat: URI, operationContext: URI | IAgentChatContext): Promise<void> {
		const context = this._resolveChatContext(chat, operationContext);
		const abort = this._abortSessionWithRecovery(chat, operationContext);
		const barrier = abort.then(() => undefined, () => undefined);
		const queuedBarrier = this._queueChat(context.lifetimeId, context.sequencerKey, 'abortBarrier', () => barrier);
		void queuedBarrier.catch(error => {
			if (!(error instanceof CancellationError)) {
				this._logService.error(`[Copilot:${context.ownerSessionId}] Failed to queue abort barrier for ${context.sequencerKey}`, error);
			}
		});
		await abort;
	}

	private async _abortSessionWithRecovery(chat: URI, operationContext: URI | IAgentChatContext): Promise<void> {
		try {
			await this._abortSessionOnce(chat, operationContext);
		} catch (error) {
			if (!isCopilotConnectionClosedError(error)) {
				await this._handleChatOperationFailure(error, 'abort', chat, undefined, operationContext);
				throw error;
			}
			this._resolveChatContext(chat, operationContext).target?.discardActiveTurn();
			if (!await this._handleChatOperationFailure(error, 'abort', chat, undefined, operationContext)) {
				throw error;
			}
		}
	}

	private async _abortSessionOnce(chat: URI, operationContext: URI | IAgentChatContext): Promise<void> {
		const context = this._resolveChatContext(chat, operationContext);
		context.target?.cancelConnectorRefresh();
		const steering = this._pendingSteeringMessages.get(context.chatKey);
		if (steering) {
			this._pendingSteeringMessages.delete(context.chatKey);
			this._onDidChatProgress.fire({ kind: 'steering_consumed', chat, id: steering.message.id });
		}
		const pendingTurns = this._pendingChatTurns.get(context.chatKey);
		if (pendingTurns?.size) {
			this._logService.info(`[Copilot:${context.ownerSessionId}] Cancelling ${pendingTurns.size} pending turn operation(s): chat=${context.chatKey}`);
			for (const cancellation of pendingTurns) {
				cancellation.cancel();
			}
		}
		if (!context.target) {
			return;
		}
		await context.target.abort();
	}

	/** Creates a concrete chat backing immediately, optionally by importing history from another chat. */
	private async _mintChatBacking(chat: URI, context: IAgentChatContext, options: IAgentCreateChatOptions): Promise<IAgentCreateChatResult> {
		const chatKey = chat.toString();
		const session = context.owner.get();
		const sessionId = AgentSession.id(session);
		const fork = options.fork;
		// A fork's source may live in another session; its scope was recorded
		// when that source chat was created or materialized (never derived
		// from the chat URI's shape).
		const forkSourceScope = fork ? this._resolveChatScope(fork.source) : undefined;
		const forkSourceSessionId = forkSourceScope ? AgentSession.id(forkSourceScope) : undefined;
		const inheritsFromOtherSession = !!fork && forkSourceSessionId !== sessionId;
		const existingBacking = this._chatBackings.get(chatKey);
		if (existingBacking) {
			return this._existingMintedChatResult(session, sessionId, existingBacking, inheritsFromOtherSession);
		}
		if (fork && isEqual(fork.source, chat)) {
			throw new Error(`Cannot fork Copilot chat ${chatKey} onto itself`);
		}
		let result: IAgentCreateChatResult | undefined;
		// A fork reads the source's state, so it serializes against the source's
		// session unless it explicitly requests an independent queue.
		const queue = <T>(task: () => Promise<T>) => fork?.independentQueue
			? this._queueChat(sessionId, chatKey, 'createChat', task)
			: this._queueSession(forkSourceSessionId ?? sessionId, task);
		const forkTiming = fork ? new CopilotForkTiming(this._logService, chat, fork.source, fork.turnId) : undefined;
		let anchor: IReference<CustomizationAnchor> | undefined;
		const createBacking = async () => {
			forkTiming?.startStage('existingBacking');
			const existing = this._chatBackings.get(chatKey);
			if (existing) {
				result = await this._existingMintedChatResult(session, sessionId, existing, inheritsFromOtherSession);
				return;
			}
			const credentialContext = this._resolveExplicitChatContext(chat, context);
			forkTiming?.startStage('credentials');
			await this._applyChatCredentialBoundary(credentialContext, this._captureChatCredential(credentialContext));
			// A fork runs where its source runs, so it resolves the source's
			// process root; every other chat consumes index 0 of the host's
			// resolved set without reading any session state back.
			forkTiming?.startStage('workingDirectory');
			const workingDirectory = inheritsFromOtherSession
				? await this._resolveCreateWorkingDirectory(options, sessionId, false)
				: options.workingDirectories?.[0];
			if (!workingDirectory) {
				throw new Error(`[Copilot] createChat: missing resolved working directory for session ${session.toString()}`);
			}
			forkTiming?.startStage('sourceMetadata');
			const sourceMetadata = inheritsFromOtherSession ? await this._readSessionMetadata(sessionMetadataScope(forkSourceScope!), undefined) : undefined;
			const model = options.model ?? sourceMetadata?.model;
			const agent = options.agent ?? sourceMetadata?.agent;
			forkTiming?.startStage('client');
			const client = await this._ensureClientForChat(chat, workingDirectory);
			const chatSdkId = generateUuid();
			// Chat backings share the owning session's ActiveClient so that
			// client tool / customization updates (which are keyed by the
			// session URI via the active-client handles) reach the addressed
			// SDK chat. Keying it by the chat URI instead would
			// snapshot empty/stale tools and never see subsequent updates, and
			// would also leak (nothing disposes a chat-keyed ActiveClient).
			// Discovery, though, is the chat's own: it anchors to the chat's
			// working directory, not to the session's folders.
			forkTiming?.startStage('customizationAnchors');
			const anchors = await this._getSessionCustomizationAnchors(session, context.sessionSettings);
			const activeClient = this._getOrCreateActiveClient(session, anchors.directory ?? workingDirectory);
			if (anchors.applyAdditional) {
				activeClient.pluginController.setAdditionalDirectories(anchors.additionalDirectories);
			}
			// Held until the chat's entry holds it so the set is discovered only once.
			forkTiming?.startStage('customizationDiscovery');
			anchor = await this._acquireChatCustomizationAnchor(activeClient, workingDirectory, undefined, context.workspaceless);
			forkTiming?.startStage('customizationSnapshot');
			const snapshot = await activeClient.snapshot(chatKey, anchor?.object, agent?.uri);
			const shellManager = workingDirectory.scheme === Schemas.file ? this._instantiationService.createInstance(ShellManager, session, chat, context.resource, workingDirectory) : undefined;
			// The database copy lands in the storage scope Agent Host chose for
			// this chat, which is also the scope its runtime reads and writes.
			const storageScope = context.resource;
			// The host-owned flag resume reads too, so this chat's system prompt matches its parent's and survives resume.
			const workspaceless = context.workspaceless;

			// Forking: mint the new chat's backing by forking the source chat's
			// SDK conversation at the requested turn (copying its database into
			// this chat's storage scope), then resume it. Otherwise spin up a
			// fresh empty chat.
			let launchPlan: CopilotSessionLaunchPlan;
			let sdkSessionId: string;
			let inheritedTurnId: string | undefined;
			let sourceEntry: CopilotAgentSession | undefined;
			let inheritedWorkingDirectories: readonly URI[] | undefined;
			if (fork) {
				forkTiming?.startStage('sourceSession');
				const sourceOwner = this._resolveChatOwnerRef(fork.source);
				// A cold source resumes from its own stored marker, or its session's; the flag only makes sure its scratch folder exists.
				sourceEntry = await this._ensureResolvedChatSession(this._resolveChatContext(fork.source, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: this._sessionSettings.get(sourceOwner.get())?.workspaceless === true, owner: sourceOwner, resource: this._resolveChatStorageScope(fork.source) }));
				if (!sourceEntry) {
					throw new Error(`[Copilot] createChat fork: source chat ${fork.source.toString()} not found`);
				}
				const forked = await this._forkSdkChat(client, sourceEntry, fork.turnId, this._sessionDataService.getSessionDataDir(storageScope), forkTiming);
				sdkSessionId = forked.sessionId;
				inheritedTurnId = forked.inheritedTurnId;
				forkTiming?.startStage('runtimeConfiguration');
				launchPlan = {
					kind: 'resume',
					client,
					extensionSdkPath: this._extensionSdkPathByClient.get(client),
					sessionId: sdkSessionId,
					workingDirectory,
					resolvedAgentName: undefined,
					snapshot,
					disabledRootMcpServers: await this._disabledRootMcpServers(session, snapshot),
					activeClientToolSet: activeClient.toolSet,
					shellManager,
					...this._getSessionCredentials(chat),
					workspaceless,
					fallback: { model, longContextWindow: this._longContextWindowFor(model?.id), freeLongContext: this._isFreeLongContext(model?.id) },
					...(options.isEphemeral ? { isEphemeral: true } : {}),
				};
			} else {
				sdkSessionId = chatSdkId;
				launchPlan = {
					kind: 'create',
					client,
					extensionSdkPath: this._extensionSdkPathByClient.get(client),
					sessionId: chatSdkId,
					workingDirectory,
					resolvedAgentName: undefined,
					snapshot,
					disabledRootMcpServers: await this._disabledRootMcpServers(session, snapshot),
					activeClientToolSet: activeClient.toolSet,
					shellManager,
					...this._getSessionCredentials(chat),
					workspaceless,
					model,
					longContextWindow: this._longContextWindowFor(model?.id),
					freeLongContext: this._isFreeLongContext(model?.id),
					...(options.isEphemeral ? { isEphemeral: true } : {}),
				};
			}

			// The inherited history now lives in a session the agent has no
			// metadata for, so persist what a later resume needs before the
			// runtime starts.
			let project: IAgentSessionProjectInfo | undefined;
			if (inheritsFromOtherSession) {
				forkTiming?.startStage('project');
				project = await (workingDirectory.scheme === Schemas.file ? projectFromCopilotContext({ cwd: workingDirectory.fsPath }, this._gitService) : Promise.resolve(undefined));
				inheritedWorkingDirectories = sourceMetadata?.workingDirectories
					?? (sourceEntry?.workingDirectory ? [sourceEntry.workingDirectory] : [workingDirectory]);
				forkTiming?.startStage('persistMetadata');
				await this._storeSessionMetadata(sessionMetadataScope(session), model, workingDirectory, inheritedWorkingDirectories, workingDirectory, project);
				if (agent !== undefined) {
					await this._storeSessionAgentMetadata(session, agent);
				}
			}

			let agentSession: CopilotAgentSession | undefined;
			try {
				forkTiming?.startStage('runtimeInitialization');
				agentSession = this._createAgentSession(launchPlan, workingDirectory, activeClient, { owner: context.owner, chatChannelUri: chat, resource: storageScope });
				const initializingSession = agentSession;
				await this._initializeAndRegisterSession(initializingSession, () => {
					this._throwIfClientReplaced(client, initializingSession);
					this._registerLiveChat(chat, initializingSession, activeClient);
				}, async () => {
					if (fork?.turnIdMapping) {
						forkTiming?.startStage('remapTurnIds');
						await initializingSession.remapTurnIds(fork.turnIdMapping);
					}
					forkTiming?.startStage('runtimeRegistration');
				});
				forkTiming?.startStage('recordBacking');
				const backing: IPersistedChat = {
					sdkSessionId,
					...(model ? { model } : {}),
					...(agent ? { agent } : {}),
				};
				this._chatBackings.set(chatKey, backing);
				result = {
					...(inheritsFromOtherSession ? { resolvedWorkingDirectory: workingDirectory, ...(project ? { project } : {}) } : {}),
					...(inheritedTurnId !== undefined ? { inheritedTurnId } : {}),
					...this._chatBackingResult(sessionId, backing),
				};
				this._logService.info(`[Copilot] Created chat backing ${chatKey} for context ${session.toString()}${fork ? ' (forked)' : ''}`);
			} catch (error) {
				agentSession?.dispose();
				throw error;
			}

			if (inheritsFromOtherSession) {
				// Copy the source session's reviewed ref so the fork starts with
				// the parent's review progress (best-effort; a failure just means
				// the fork starts unreviewed).
				try {
					forkTiming?.startStage('copyReviewedRef');
					const sourceWorkingDirectories = inheritedWorkingDirectories ?? [workingDirectory];
					await this._reviewService.copyReviewedRef(forkSourceScope!.toString(), session.toString(), sourceWorkingDirectories, sourceWorkingDirectories);
				} catch (err) {
					forkTiming?.finishStage('error');
					this._logService.warn(`[Copilot] Failed to copy reviewed ref for fork: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
		};
		try {
			await queue(createBacking).finally(() => anchor?.dispose());
			if (!result) {
				throw new Error(`[Copilot] createChat: no backing was recorded for ${chatKey}`);
			}
			forkTiming?.complete('success');
			return result;
		} finally {
			forkTiming?.dispose();
		}
	}

	private async _existingMintedChatResult(session: URI, sessionId: string, backing: IPersistedChat, includeSessionMetadata: boolean): Promise<IAgentCreateChatResult> {
		const result = this._chatBackingResult(sessionId, backing);
		if (!includeSessionMetadata) {
			return result;
		}
		const metadata = await this._readStoredSessionMetadata(sessionMetadataScope(session));
		return {
			...(metadata?.workingDirectory ? { resolvedWorkingDirectory: metadata.workingDirectory } : {}),
			...(metadata?.project ? { project: metadata.project } : {}),
			...result,
		};
	}

	/** Resolves the live session for an addressed chat from exact recorded backings. */
	private async _ensureResolvedChatSession(context: IResolvedCopilotChatContext, workingDirectories?: readonly URI[], stageRecorder?: IAgentProviderSendStageRecorder, token = CancellationToken.None, operationContext?: URI | IAgentChatContext): Promise<CopilotAgentSession | undefined> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const inputError = this._readOnlyChatInputErrors.get(context.chatKey);
		if (inputError?.errorType === 'sessionAdoptionPending') {
			throw new Error(inputError.message);
		}
		this._throwIfWorkingDirectoryMutationBlocksChat(context.ownerSession, context.chat);
		if (context.credentials && !this._credentialPins.has(context.chatKey)) {
			await this._applyChatCredentialBoundary(context, this._captureChatCredential(context));
			context = { ...context, target: this._findChatByUri(context.chat) };
		}
		const provisional = this._provisionalSessions.get(context.provisionalKey);
		if (provisional && provisional.sdkSessionId === context.sdkSessionId) {
			return this._materializeProvisional(context, workingDirectories, stageRecorder, { token, operationContext });
		}
		if (context.sdkSessionId !== undefined && context.sdkSessionId === context.sessionBackedId) {
			return context.target ? this._withRecordedScratchFolder(context.target, context.ownerSessionId) : this._resumeSession(context.sdkSessionId, context.chat, context.workspaceless, workingDirectories, stageRecorder, token, context.surface);
		}
		if (context.sdkSessionId) {
			const lifetime = this._getOrCreateSessionLifetime(context.sdkSessionId);
			const lease = await lifetime?.acquire();
			if (!lease) {
				return undefined;
			}
			try {
				const target = this._findChatByUri(context.chat);
				if (target) {
					return this._withRecordedScratchFolder(target, context.ownerSessionId);
				}
				return this._resolveOrResumeChatSession(context, workingDirectories, stageRecorder, token);
			} finally {
				lease.dispose();
			}
		}
		return context.target && this._withRecordedScratchFolder(context.target, context.ownerSessionId);
	}

	/** A live chat's recorded scratch folder deleted while the host runs is recreated before the chat is used again. */
	private async _withRecordedScratchFolder(session: CopilotAgentSession, ownerSessionId: string): Promise<CopilotAgentSession> {
		if (session.workingDirectory) {
			await this._ensureWorkspacelessScratchDir(session.workingDirectory, ownerSessionId);
		}
		return session;
	}

	/**
	 * Forks {@link sourceEntry}'s SDK chat at {@link turnId} via the
	 * SDK `sessions.fork` RPC and copies its database into {@link targetDbDir}
	 * so the forked chat inherits turn event IDs and file-edit
	 * snapshots. Returns the new SDK session id.
	 */
	private async _forkSdkChat(client: CopilotClient, sourceEntry: CopilotAgentSession, turnId: string, targetDbDir: URI, timing?: CopilotForkTiming): Promise<{ sessionId: string; inheritedTurnId: string | undefined }> {
		timing?.startStage('sourceHistory');
		const sourceTurns = await sourceEntry.getMessages();
		const sourceTurnIndex = sourceTurns.findIndex(turn => turn.id === turnId);
		if (sourceTurnIndex === -1) {
			this._logService.warn(`[Copilot] fork: turn ${turnId} not found in source session ${sourceEntry.sessionId}; inheriting all ${sourceTurns.length} turns`);
		}
		const inheritedTurnIndex = sourceTurnIndex === -1 ? sourceTurns.length - 1 : sourceTurnIndex;
		const inheritedTurnId = sourceTurns[inheritedTurnIndex]?.id;
		// toEventId is exclusive; omitting it includes all events.
		let toEventId: string | undefined;
		try {
			timing?.startStage('forkBoundary');
			toEventId = await sourceEntry.getForkBoundaryEventId(turnId);
		} catch (err) {
			throw new Error(`[Copilot] fork: failed to resolve fork boundary for turn ${turnId} in source session ${sourceEntry.sessionId} because ${getErrorMessage(err)}`);
		}
		timing?.startStage('sdkFork');
		if (timing) {
			this._logService.info(`[CopilotFork] SDK fork request: attemptId=${timing.attemptId}, sourceSdkSessionId=${sourceEntry.sessionId}, sourceTurnCount=${sourceTurns.length}, sourceTurnFound=${sourceTurnIndex !== -1}, hasBoundary=${toEventId !== undefined}`);
		}
		const forkResult = await this._copilotChatDiscovery.trackSessionCreation(() => client.rpc.sessions.fork({
			sessionId: sourceEntry.sessionId,
			...(toEventId ? { toEventId } : {}),
		}));
		const newSessionId = forkResult.sessionId;
		if (timing) {
			this._logService.info(`[CopilotFork] SDK fork result: attemptId=${timing.attemptId}, sourceSdkSessionId=${sourceEntry.sessionId}, sdkSessionId=${newSessionId}`);
		}

		// VACUUM INTO is safe even while the source DB is open.
		const targetDbPath = URI.joinPath(targetDbDir, SESSION_DB_FILENAME);
		try {
			timing?.startStage('openSourceDatabase');
			const sourceDbRef = await this._sessionDataService.tryOpenDatabase(sourceEntry.sessionUri);
			if (sourceDbRef) {
				try {
					timing?.startStage('prepareDatabaseCopy');
					await fs.mkdir(targetDbDir.fsPath, { recursive: true });
					// VACUUM INTO fails if the target already exists; clear any
					// stale DB left by a previous (e.g. crashed) attempt.
					await fs.rm(targetDbPath.fsPath, { force: true });
					timing?.startStage('copyDatabase');
					await sourceDbRef.object.vacuumInto(targetDbPath.fsPath);
				} finally {
					sourceDbRef.dispose();
				}
			} else {
				timing?.startStage('copyDatabase');
				timing?.finishStage('skipped');
			}
		} catch (err) {
			timing?.finishStage('error');
			this._logService.warn(`[Copilot] Failed to copy session database for chat fork: ${err instanceof Error ? err.message : String(err)}`);
		}
		return { sessionId: newSessionId, inheritedTurnId };
	}

	private async _disposeChat(chat: URI, operationContext: URI | IAgentChatContext): Promise<void> {
		const initial = this._resolveChatContext(chat, operationContext);
		this._pendingSteeringMessages.delete(initial.chatKey);
		const lifetimeId = initial.sdkSessionId ?? initial.ownerSessionId;
		const lifetime = this._getOrCreateSessionLifetime(lifetimeId);
		if (!lifetime) {
			return;
		}
		// Scope finalization can dispose this same lifetime; defer it until `release()` settles to avoid self-deadlock.
		let finalize: { scope: URI; scopeId: string; workspacelessHint: boolean } | undefined;
		await lifetime.release(async () => {
			finalize = await this._disposeChatCoordinated(chat, operationContext);
		});
		if (lifetimeId === initial.chatKey && this._sessionLifetimes.get(lifetimeId) === lifetime) {
			// A chat that never had a backing queued on a lifetime of its own; nothing else uses it.
			this._sessionLifetimes.delete(lifetimeId);
		}
		if (finalize) {
			await this._finalizeConfigurationScope(finalize.scope, finalize.scopeId, finalize.workspacelessHint);
		}
	}

	private async _disposeChatCoordinated(chat: URI, operationContext: URI | IAgentChatContext): Promise<{ scope: URI; scopeId: string; workspacelessHint: boolean } | undefined> {
		const chatKey = chat.toString();
		const initial = this._resolveChatContext(chat, operationContext);
		const provisionalKey = initial.provisionalKey;
		return this._queueChat(initial.lifetimeId, initial.sequencerKey, 'disposeChat', async () => {
			const current = this._resolveChatContext(chat, operationContext);
			const target = current.target;
			const backing = this._chatBackings.get(chatKey);
			const provisional = this._provisionalSessions.get(provisionalKey);
			const isProvisional = provisional?.chat.toString() === chatKey;
			const sdkSessionId = target?.sessionId ?? backing?.sdkSessionId;
			const workspacelessHint = provisional?.workspaceless === true;
			const early = isProvisional ? this._getEarlyLaunch(provisional) : undefined;

			if (sdkSessionId && !isProvisional) {
				await this._deleteSdkSession(sdkSessionId, chatKey, current.credentials !== undefined);
			}
			if (isProvisional) {
				await this._discardEarlyLaunch(provisional, 'chatDisposed');
				await this._deleteStaleSdkState(provisional);
				this._provisionalSessions.delete(provisionalKey);
			}
			this._canvasHandoffs.delete(chat);
			this._invalidateCanvasContinuity(chat, true);
			this._chatBackings.delete(chatKey);
			this._modelRouterGuidance.forget(chatKey);
			this._pendingModelSelections.delete(chatKey);
			this._extensionSessionApprovals.delete(chatKey);
			this._persistedChatHistory.delete(chatKey);
			this._readOnlyChatInputErrors.delete(chatKey);
			this._chatOwners.delete(chatKey);
			this._chatStorageScopes.delete(chatKey);

			if (target && target !== early?.launch.session) {
				await this._destroyLiveSession(target, true);
			}
			this.nextActionPrediction.forgetChat(chat);
			const scoped = this._scopedClients.get(chatKey);
			if (scoped) {
				await scoped.stop();
				this._scopedClients.deleteAndDispose(chatKey);
			}
			this._credentialSources.delete(chatKey);
			this._credentialPins.delete(chatKey);
			this._preparedCredentials.delete(chatKey);

			// This chat's own OTel trace context is keyed by its host-chosen
			// persistence resource — `context.resource`, the chat's own URI for
			// an additional chat, distinct from the shared configuration scope —
			// never by the scope, so it is never released by scope finalization
			// below. Release it here so a destroyed chat's trace context never
			// outlives it; harmless when `resource` coincides with the scope
			// (the default chat), since finalization's own release of that same
			// key is idempotent.
			this._otelService.releaseSessionTraceContext(current.resource.toString());

			// The chat itself is gone: drop it from every active client's
			// membership so a client left with no remaining chats has its
			// tool/customization contributions fully released rather than
			// leaking past the chat's lifetime.
			this._activeClients.get(current.ownerSession)?.removeChat(chat);

			// When no chat still shares this configuration scope (tracked purely
			// via the {@link _chatScopes} ref count, never inferred from `chat`'s
			// URI shape), report back so the caller finalizes the scope's
			// provider-owned resources — the same cleanup the old
			// post-chat finalization hook used to run.
			if (this._remainingChatsForScope(current.ownerSession) === 0) {
				return { scope: current.ownerSession, scopeId: current.ownerSessionId, workspacelessHint };
			}
			return undefined;
		});
	}

	/** Local scoped storage operations never need a sponsor or the legacy desktop runtime. */
	private async _withChatStorageClient<T>(chatKey: string, operation: (client: CopilotClient) => Promise<T>, isolated = false): Promise<T> {
		const scoped = isolated || this._credentialSources.has(chatKey);
		const liveClient = this._scopedClients.get(chatKey);
		const temporary = scoped && !liveClient;
		const client = await (liveClient?.starting ?? (temporary ? this._startClientWithConfigRetry({ kind: 'storage' }) : this._ensureClientForChat(URI.parse(chatKey))));
		try {
			return await operation(client);
		} finally {
			if (temporary) {
				await client.stop();
			}
		}
	}

	/** Only a confirmed-gone SDK session is safe to swallow; failures preserve routing for retry. */
	private async _deleteSdkSession(sdkSessionId: string, chatKey: string, isolated = false): Promise<void> {
		await this._withChatStorageClient(chatKey, async client => {
			try {
				await client.deleteSession(sdkSessionId);
			} catch (err) {
				// Only a session the SDK confirms is gone is safe to swallow; if we can't confirm, propagate.
				if (await client.getSessionMetadata(sdkSessionId).then(metadata => !!metadata, () => true)) {
					throw err;
				}
				this._logService.info(`[Copilot] SDK session ${sdkSessionId} already deleted; chat ${chatKey} disposal is idempotent`);
			}
		}, isolated);
	}

	private async _canReleaseChat(chat: URI, operationContext: URI | IAgentChatContext): Promise<boolean> {
		const target = this._resolveChatContext(chat, operationContext).target;
		if (!target) {
			return true;
		}
		if (target.hasActiveTurn) {
			return false;
		}
		if (await target.hasRunningDetachedShells()) {
			this._logService.info(`[Copilot:${target.sessionId}] Deferring idle release while a detached shell is running`);
			return false;
		}
		return true;
	}

	private async _releaseChat(chat: URI, operationContext: URI | IAgentChatContext, options?: IAgentChatReleaseOptions): Promise<void> {
		const initial = this._resolveChatContext(chat, operationContext);
		const lifetime = this._getOrCreateSessionLifetime(initial.sdkSessionId ?? initial.ownerSessionId);
		if (!lifetime) {
			return;
		}
		const generation = this._canvasContinuityGeneration(initial.chatKey);
		await lifetime.release(async () => {
			if (options?.canContinue && !options.canContinue()) {
				return;
			}
			this._persistedChatHistory.delete(initial.chatKey);
			const current = this._resolveChatContext(chat, operationContext);
			const target = current.target;
			if (!target || target.hasActiveTurn) {
				return;
			}
			const retainCanvases = options?.reason() === 'idle' && generation === this._canvasContinuityGeneration(initial.chatKey);
			const handoff = retainCanvases ? target.takeCanvasProjection() : undefined;
			if (handoff) {
				this._retainReleasedCanvasContinuity({
					chat,
					ownerSession: current.ownerSession,
					sdkSessionId: target.sessionId,
					generation,
					handoff,
				});
			} else if (!retainCanvases) {
				this._invalidateCanvasContinuity(chat);
			}
			await this._destroyLiveSession(target, true);
			// While the chat is released another process can run it, and need not be the last to have run it when this host resumes it.
			this._modelRouterGuidance.historyChangedElsewhere(initial.chatKey);
			const scoped = this._scopedClients.get(initial.chatKey);
			if (scoped) {
				await scoped.stop();
				this._scopedClients.deleteAndDispose(initial.chatKey);
				this._credentialPins.delete(initial.chatKey);
				this._preparedCredentials.delete(initial.chatKey);
			}
		});
		this._refreshCanvasWatch(chat);
	}

	/**
	 * Re-attaches a concrete chat backing on session
	 * restore, decoding the opaque `providerData` the orchestrator persisted
	 * at creation (or the latest {@link onDidChangeChatData}). After this
	 * resolves the chat's backing SDK session can be resumed lazily on its first
	 * send. Best-effort — a corrupt/unknown blob is logged and dropped rather
	 * than thrown.
	 */
	async materializeChat(chat: URI, context: URI | IAgentChatContext, providerData: string | undefined): Promise<IAgentCreateChatResult | void> {
		this._noteHostCustomizations(context);
		const resolved = resolveAgentChatContext(context, chat);
		this._rememberChatScope(chat, resolved.owner, resolved.resource);
		const chatKey = chat.toString();
		// A chat stored in a session's database takes that session's SDK id and deferred-execution state, whichever session owns it now.
		const sessionStorage = resolveSessionBackedStorage(resolved, chat);
		const ownerSession = resolved.owner.get();
		if (providerData === undefined) {
			if (!sessionStorage) {
				return;
			}
			const backing = { sdkSessionId: AgentSession.id(sessionStorage) };
			this._chatBackings.set(chatKey, backing);
			return { providerData: encodeProviderData(backing) };
		}
		const backing = decodeProviderData(providerData);
		if (!backing) {
			this._logService.warn(`[Copilot] materializeChat: dropping corrupt providerData for ${chatKey}`);
			return;
		}
		this._chatBackings.set(chatKey, backing);
		const awaitingFirstSdkOperation = sessionStorage ? await getDeferredCopilotSdkExecution(this._sessionDataService, sessionStorage, backing.sdkSessionId, this._logService) : undefined;
		const sdkMetadata = awaitingFirstSdkOperation
			? resolved.credentials || this._credentialSources.has(chatKey)
				? await this._withChatStorageClient(chatKey, client => client.getSessionMetadata(backing.sdkSessionId), true)
				: await this._retryAfterClosedConnection('getSessionMetadata', client => client.getSessionMetadata(backing.sdkSessionId), createCopilotFailureCorrelation(ownerSession, chat, undefined, backing.sdkSessionId))
			: undefined;
		if (sessionStorage && awaitingFirstSdkOperation && !sdkMetadata) {
			const metadata = await this._readStoredSessionMetadata({ storage: sessionStorage, owner: ownerSession });
			if (metadata?.workingDirectory) {
				// Keyed by the session the chat stores in, as every lookup is (it is its creation session).
				this._provisionalSessions.set(AgentSession.id(sessionStorage), {
					sessionId: AgentSession.id(sessionStorage),
					sdkSessionId: backing.sdkSessionId,
					sessionUri: sessionStorage,
					chat,
					isEphemeral: false,
					hasScopedEditSurface: false,
					isInlineChatSurface: false,
					workingDirectory: metadata.workingDirectory,
					workingDirectories: metadata.workingDirectories,
					model: backing.model ?? metadata.model,
					agent: backing.agent ?? metadata.agent,
					project: metadata.project,
					workspaceless: metadata.workspaceless,
				});
			} else {
				this._logService.warn(`[Copilot] Cannot restore deferred chat ${chatKey}: missing working directory`);
			}
		}
	}

	async recoverLegacyChat(chat: URI, context: URI | IAgentChatContext): Promise<IAgentCreateChatResult> {
		const resolved = resolveAgentChatContext(context, chat);
		this._rememberChatScope(chat, resolved.owner, resolved.resource);
		const backing = { sdkSessionId: AgentSession.id(resolveSessionBackedStorage(resolved, chat) ?? resolved.owner.get()) };
		this._chatBackings.set(chat.toString(), backing);
		return { providerData: encodeProviderData(backing) };
	}

	/**
	 * Migration-only enumeration of the session's legacy chat backings from
	 * `copilot.chats`, mapping each entry to its channel URI and the same opaque
	 * `providerData` blob {@link materializeChat} decodes. The orchestrator
	 * calls this once to drain the legacy codec into its own catalog.
	 */
	async listLegacyChatBackings(ownerSession: URI): Promise<readonly IAgentLegacyChat[]> {
		const persisted = await this._readLegacyChatBackings(ownerSession);
		const result: IAgentLegacyChat[] = [];
		for (const [chatId, info] of persisted) {
			result.push({ uri: URI.parse(buildChatUri(ownerSession, chatId)), providerData: encodeProviderData(info) });
		}
		return result;
	}

	private _getOrCreateSessionLifetime(sessionId: string): CopilotSessionLifetime | undefined {
		if (this._isShuttingDown) {
			return undefined;
		}
		let lifetime = this._sessionLifetimes.get(sessionId);
		if (!lifetime) {
			lifetime = new CopilotSessionLifetime();
			this._sessionLifetimes.set(sessionId, lifetime);
		}
		return lifetime;
	}

	private _resetSessionLifetime(sessionId: string): void {
		if (!this._isShuttingDown && this._sessionLifetimes.get(sessionId)?.isPermanentlyClosed) {
			this._sessionLifetimes.set(sessionId, new CopilotSessionLifetime());
		}
	}

	private _queueSession<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
		const lifetime = this._getOrCreateSessionLifetime(sessionId);
		return lifetime ? lifetime.queueSession(task) : Promise.reject(new CancellationError());
	}

	private _queueChat<T>(sessionId: string, chatKey: string, operation: string, task: (enterUnboundedPhase: () => void) => Promise<T>): Promise<T> {
		const lifetime = this._getOrCreateSessionLifetime(sessionId);
		if (!lifetime) {
			return Promise.reject(new CancellationError());
		}
		return lifetime.queueChat(chatKey, async () => {
			const stallWarning = disposableTimeout(
				() => this._logService.warn(`[Copilot:${sessionId}] Chat queue task stalled: chat=${chatKey}, operation=${operation}`),
				CHAT_QUEUE_STALL_WARNING_MS,
			);
			try {
				// A task that reaches a legitimately unbounded phase (an agent turn
				// can run for many minutes) cancels the warning itself, so only
				// bounded setup and control-plane work can be reported as stalled.
				return await task(() => stallWarning.dispose());
			} finally {
				stallWarning.dispose();
			}
		});
	}

	/**
	 * Materializes or resumes a chat's SDK session ahead of its first send, so the
	 * host can overlap that startup with the turn-start checkpoint. A chat that
	 * already has a live session is left to `sendMessage`, which refreshes it.
	 * The launch records `turnId`, so that turn's send revalidates the configuration
	 * against the state already observed in memory instead of re-awaiting the
	 * syncs and workspace scans the launch just completed. Preparation is queued
	 * like a turn, so Stop releases it even while it waits on a plugin sync.
	 */
	private async _prepareTurn(chat: URI, turnId: string, workingDirectories: readonly URI[] | undefined, operationContext: URI | IAgentChatContext): Promise<void> {
		const initial = this._resolveSendChatContext(chat, operationContext);
		await this._queueChatTurn(initial, 'prepareTurn', turnId, async token => {
			const beforePin = this._resolveSendChatContext(chat, operationContext);
			const credential = this._captureChatCredential(beforePin, turnId, true);
			await this._applyChatCredentialBoundary(beforePin, credential, turnId);
			const current = this._resolveSendChatContext(chat, operationContext);
			if (current.target) {
				if (credential) {
					current.target.assertScopedCredential(credential);
				}
				return;
			}
			// Mirrors the send path, so the session is launched with the same plugin state.
			await this._activeClients.get(current.ownerSession)?.pluginController.retryFailedClientSyncIfNeeded(token);
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const launched = await this._ensureResolvedChatSession(current, workingDirectories, undefined, token, operationContext);
			if (launched) {
				if (credential) {
					launched.assertScopedCredential(credential);
				}
				this._preparedTurnLaunches.set(launched, turnId);
			}
		});
	}

	private async _queueChatTurn(context: IResolvedCopilotChatContext, operation: 'sendMessage' | 'resumeTurn' | 'prepareTurn' | 'changeModel' | 'changeAgent', turnId: string | undefined, task: (token: CancellationToken, enterUnboundedPhase: () => void) => Promise<void>): Promise<void> {
		if (this._isShuttingDown) {
			throw new CancellationError();
		}
		let pendingTurns = this._pendingChatTurns.get(context.chatKey);
		if (!pendingTurns) {
			pendingTurns = new DisposableSet<CancellationTokenSource>();
			this._pendingChatTurns.set(context.chatKey, pendingTurns);
		}
		// Capture cancellation before queueing without cancelling replacements admitted after Stop.
		const cancellation = new CancellationTokenSource();
		pendingTurns.add(cancellation);
		const token = cancellation.token;
		try {
			await this._queueChat(context.lifetimeId, context.sequencerKey, operation, async enterUnboundedPhase => {
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				await task(token, enterUnboundedPhase);
			});
		} catch (error) {
			if (operation === 'changeModel' || operation === 'changeAgent' || !(error instanceof CancellationError) || !token.isCancellationRequested) {
				throw error;
			}
			this._logService.info(`[Copilot:${context.ownerSessionId}] Dropping cancelled ${operation}: chat=${context.chatKey}, turnId=${turnId}`);
		} finally {
			pendingTurns.deleteAndDispose(cancellation);
			if (pendingTurns.size === 0) {
				this._pendingChatTurns.deleteAndDispose(context.chatKey);
			}
		}
	}

	/** Returns the live session for an exact chat, resuming it if necessary. */
	private async _resolveOrResumeChatSession(context: IResolvedCopilotChatContext, workingDirectories?: readonly URI[], stageRecorder?: IAgentProviderSendStageRecorder, token = CancellationToken.None): Promise<CopilotAgentSession | undefined> {
		const { ownerSession, ownerSessionId, chat, chatKey } = context;
		this._throwIfWorkingDirectoryMutationBlocksChat(ownerSession, chat);
		const existing = this._findChatByUri(chat);
		if (existing) {
			return existing;
		}
		const lifetime = this._getOrCreateSessionLifetime(context.sdkSessionId ?? ownerSessionId);
		if (!lifetime) {
			return undefined;
		}
		return lifetime.resumePeer(chatKey, async () => {
			const lease = await lifetime.acquire();
			if (!lease) {
				return undefined;
			}
			const canvasHandoff = this._canvasHandoffs.get(chat);
			const releasedContinuity = canvasHandoff ? undefined : this._claimReleasedCanvasContinuity(chat, context.sdkSessionId, context.ownerSession);
			let replacement: CopilotAgentSession | undefined;
			try {
				replacement = await this._retryRestoreAfterClientReplacement(acquireClient => this._resumeChatSessionOnce(context, acquireClient, workingDirectories, stageRecorder, token), chat);
				return replacement;
			} finally {
				if (canvasHandoff) {
					this._settleCanvasHandoff(chat, canvasHandoff, replacement);
				} else if (releasedContinuity) {
					this._settleReleasedCanvasContinuity(releasedContinuity, replacement);
				}
				lease.dispose();
			}
		});
	}

	private async _resumeChatSessionOnce(context: IResolvedCopilotChatContext, acquireClient: () => Promise<CopilotClient>, workingDirectories?: readonly URI[], stageRecorder?: IAgentProviderSendStageRecorder, token = CancellationToken.None): Promise<CopilotAgentSession | undefined> {
		const { ownerSession, ownerSessionId, chat, chatKey } = context;
		let agentSession: CopilotAgentSession | undefined;
		let anchor: IReference<CustomizationAnchor> | undefined;
		try {
			this._throwIfWorkingDirectoryMutationBlocksChat(ownerSession, chat);
			const again = this._findChatByUri(chat);
			if (again) {
				return again;
			}
			const info = this._chatBackings.get(chatKey);
			if (!info) {
				return undefined;
			}
			stageRecorder?.mark('snapshot');
			const storedMetadata = await this._readSessionMetadata({ storage: context.resource, owner: ownerSession }, context.workspaceless);
			// Read only when the chat's own pin and the host-supplied directories leave a gap: then the owning session database's pin decides, as on main.
			let ownerMetadata: { readonly workingDirectory?: URI } | undefined;
			const readOwnerMetadata = async () => ownerMetadata ??= isEqual(context.resource, ownerSession)
				? storedMetadata
				: await this._readSessionMetadata(sessionMetadataScope(ownerSession), undefined);
			const resumeWorkingDirectories = this._workingDirectoriesForResume(storedMetadata, workingDirectories) ?? storedMetadata.workingDirectories;
			// Else the chat's own reservation's folder, else that of its owning session while that is still provisional.
			const persistedWorkingDirectory = resumeWorkingDirectories?.[0] ?? storedMetadata.workingDirectory ?? this._findSessionBySdkId(ownerSessionId)?.workingDirectory
				?? this._provisionalSessions.get(context.provisionalKey)?.workingDirectory
				?? this._provisionalSessions.get(ownerSessionId)?.workingDirectory
				?? context.launchWorkingDirectories?.[0]
				?? (await readOwnerMetadata()).workingDirectory;
			if (!persistedWorkingDirectory) {
				this._logService.warn(`[Copilot] Cannot resume chat ${chatKey}: missing working directory`);
				return undefined;
			}
			const sessionWorkingDirectory = context.sessionSettings?.defaultChatWorkingDirectory ?? (await readOwnerMetadata()).workingDirectory;
			let workspaceResource = sessionWorkingDirectory && isEqual(persistedWorkingDirectory, sessionWorkingDirectory)
				? ownerSession : context.resource;
			if (!isEqual(workspaceResource, ownerSession) && await this._isSessionArchived(ownerSession)) {
				// An archived session's chats resume for history only: the session's archived state decides, never a worktree recreation.
				workspaceResource = ownerSession;
			}
			if (context.workspaceless) {
				// A recorded scratch folder reaped since the chat last ran is recreated before resuming.
				await this._ensureWorkspacelessScratchDir(persistedWorkingDirectory, ownerSessionId);
			}
			const workingDirectory = await this._resolveOwnedWorkingDirectoryForResume(context.sessionSettings, workspaceResource, ownerSessionId, persistedWorkingDirectory);
			const launchWorkingDirectories = resumeWorkingDirectories
				? [workingDirectory, ...resumeWorkingDirectories.slice(1)]
				: undefined;
			stageRecorder?.mark('client');
			const client = await (workingDirectory.scheme !== Schemas.file ? this._ensureClientForChat(chat, workingDirectory) : acquireClient());
			this._throwIfWorkingDirectoryMutationBlocksChat(ownerSession, chat);
			stageRecorder?.mark('snapshot');
			const anchors = await this._getSessionCustomizationAnchors(ownerSession, context.sessionSettings);
			const activeClient = this._getOrCreateActiveClient(ownerSession, anchors.directory);
			const additionalDirectories = launchWorkingDirectories?.slice(1);
			if (isAgentChatDefaultChat({ resource: context.resource, owner: context.ownerRef })) {
				// The default chat: the published view follows its own folders.
				activeClient.pluginController.reanchor(workingDirectory, false);
				activeClient.pluginController.setAdditionalDirectories(additionalDirectories ?? []);
			} else if (anchors.applyAdditional) {
				activeClient.pluginController.setAdditionalDirectories(anchors.additionalDirectories);
			}
			// The chat's own anchor set, held until its entry holds it so the set is discovered only once.
			anchor = await this._acquireChatCustomizationAnchor(activeClient, workingDirectory, additionalDirectories, context.workspaceless);
			const snapshot = await activeClient.snapshot(chatKey, anchor?.object, info.agent?.uri);
			const resolvedAgent = info.agent ? this._resolveAgentSelection(snapshot, info.agent, true) : undefined;
			if (info.agent && !resolvedAgent) {
				this._logService.info(`[Copilot] Stored custom agent ${info.agent.uri} is unavailable or ambiguous in the current snapshot; resuming without a custom agent`);
			}
			const disabledRootMcpServers = await this._disabledRootMcpServers(ownerSession, snapshot);
			const shellManager = workingDirectory.scheme === Schemas.file ? this._instantiationService.createInstance(ShellManager, ownerSession, chat, context.resource, workingDirectory) : undefined;
			const launchPlan: CopilotSessionLaunchPlan = {
				kind: 'resume',
				client,
				extensionSdkPath: this._extensionSdkPathByClient.get(client),
				sessionId: info.sdkSessionId,
				workingDirectory,
				additionalDirectories,
				resolvedAgentName: resolvedAgent?.name,
				snapshot,
				disabledRootMcpServers,
				activeClientToolSet: activeClient.toolSet,
				shellManager,
				...this._getSessionCredentials(chat),
				workspaceless: storedMetadata.workspaceless,
				stageRecorder,
				...context.surface,
				...(this._chatsKeepingRestoredPermissionMode.has(chatKey) ? { keepsRestoredPermissionMode: true } : {}),
				fallback: { model: info.model, longContextWindow: this._longContextWindowFor(info.model?.id), freeLongContext: this._isFreeLongContext(info.model?.id) },
			};
			agentSession = this._createAgentSession(launchPlan, workingDirectory, activeClient, { owner: context.ownerRef, chatChannelUri: chat, resource: context.resource });
			const initializingSession = agentSession;
			await this._initializeAndRegisterSession(initializingSession, () => {
				this._throwIfClientReplaced(client, initializingSession);
				this._throwIfWorkingDirectoryMutationBlocksChat(ownerSession, chat);
				this._registerLiveChat(chat, initializingSession, activeClient);
			}, undefined, token);
			if (resolvedAgent && info.agent) {
				this._updateRestoredAgentBacking(chat, info.sdkSessionId, info.agent, resolvedAgent.agent);
			}
			stageRecorder?.mark('persist');
			// An archived worktree's repository-root fallback is for history, not a workspace change.
			if (launchWorkingDirectories && isEqual(workingDirectory, persistedWorkingDirectory)) {
				await this._storeSessionMetadata({ storage: context.resource, owner: ownerSession }, info.model, workingDirectory, launchWorkingDirectories, undefined, undefined);
			}
			this._logService.info(`[Copilot] Resumed chat backing ${chatKey} for configuration ${ownerSession.toString()}`);
			return agentSession;
		} catch (error) {
			agentSession?.dispose();
			this._logService.warn(`[Copilot] Failed to resume chat backing ${chatKey}: ${error instanceof Error ? error.message : String(error)}`);
			throw error;
		} finally {
			anchor?.dispose();
		}
	}

	/** Whether the session is archived, read without importing it (an archive flag older builds wrote counts too). */
	private async _isSessionArchived(session: URI): Promise<boolean> {
		const ref = await this._openMetadata(sessionMetadataScope(session));
		if (!ref) {
			return false;
		}
		try {
			const values = await ref.reader.getMetadataObject({ [AH_META_IS_ARCHIVED_DB_KEY]: true, [AH_META_IS_DONE_DB_KEY]: true });
			const archived = values[AH_META_IS_ARCHIVED_DB_KEY];
			return archived !== undefined ? archived === 'true' : values[AH_META_IS_DONE_DB_KEY] === 'true';
		} finally {
			ref.dispose();
		}
	}

	private async _resolveOwnedWorkingDirectoryForResume(sessionSettings: IAgentChatSessionSettings | undefined, workspaceResource: URI, sessionId: string, persistedWorkingDirectory: URI): Promise<URI> {
		const detachedWorktree = (sessionSettings?.additionalWorktrees ?? []).find(worktree => isEqual(URI.parse(worktree.workingDirectory), persistedWorkingDirectory));
		return this._worktree.resolveWorkingDirectoryForResume(
			detachedWorktree ? detachedWorktreeRecordUri(detachedWorktree.handle) : workspaceResource,
			detachedWorktree?.handle ?? sessionId,
			persistedWorkingDirectory,
		);
	}

	private _throwIfWorkingDirectoryMutationBlocksChat(ownerSession: URI, chat: URI): void {
		const mutationOwner = this._workingDirectoryMutations.get(ownerSession);
		if (mutationOwner && this._findChatByUri(chat) !== mutationOwner) {
			throw new Error(`Cannot create or resume chat '${chat.toString()}' while its configuration working directory is changing`);
		}
	}

	private _throwIfRecordedChatSharesConfiguration(chat: URI, ownerSession: URI): void {
		for (const [recordedChat, recordedOwner] of this._chatOwners) {
			if (recordedChat !== chat.toString() && isEqual(recordedOwner.get(), ownerSession)) {
				throw new Error(`Cannot change the working directory for chat '${chat.toString()}' while another recorded chat shares its configuration`);
			}
		}
	}

	async truncateChat(chat: URI, turnId: string | undefined, context?: URI | IAgentChatContext): Promise<void> {
		const resolved = this._resolveTruncateChatContext(chat, context);
		if (this._provisionalSessions.get(resolved.provisionalKey)?.chat.toString() === chat.toString()) {
			return;
		}
		await this._queueChat(resolved.lifetimeId, resolved.sequencerKey, 'truncateChat', async () => {
			const current = this._resolveTruncateChatContext(chat, context);
			this._logService.info(`[Copilot:${current.ownerSessionId}] Truncating chat ${chat.toString()}${turnId !== undefined ? ` at turnId=${turnId}` : ' (all turns)'}`);

			const entry = await this._ensureResolvedChatSession(current);
			if (!entry) {
				this._logService.info(`[Copilot:${current.ownerSessionId}] No chat entry resolved for truncation; nothing to truncate`);
				return;
			}

			// Look up the SDK event ID for the truncation boundary.
			// The protocol semantics: turnId is the last turn to KEEP.
			// The SDK semantics: eventId and all events after it are removed.
			// So we need the event ID of the *next* turn after turnId.
			// For "remove all", we need the first turn's event ID.
			let eventId: string | undefined;
			if (turnId) {
				eventId = await entry.getNextTurnEventId(turnId);
			} else {
				eventId = await entry.getFirstTurnEventId();
			}

			if (eventId) {
				await entry.truncateAtEventId(eventId, turnId);
			} else {
				this._logService.info(`[Copilot:${current.ownerSessionId}] No event ID found for truncation, nothing to truncate`);
			}

			this._logService.info(`[Copilot:${current.ownerSessionId}] Session truncated`);
		});
	}

	private async _changeModel(chat: URI, model: ModelSelection, operationContext: URI | IAgentChatContext): Promise<void> {
		try {
			await this._changeModelOnce(chat, model, operationContext);
		} catch (error) {
			if (!await this._handleChatOperationFailure(error, 'changeModel', chat, undefined, operationContext)) {
				throw error;
			}
			await this._changeModelOnce(chat, model, operationContext);
		}
	}

	private async _validateModelSelection(model: ModelSelection, credentials?: IAgentHostCredentialSource): Promise<void> {
		if (credentials) {
			const catalog = this._getScopedModelCatalog(credentials);
			const models = catalog?.models ?? [];
			if (!catalog?.fallbackAuto && models.length && !models.some(candidate => candidate.id === model.id) && !this._getPublishedModelSourceModels().some(candidate => candidate.id === model.id)) {
				throw new Error(localize('copilotAgent.modelNotAvailable', "Model '{0}' is not available.", model.id));
			}
			return;
		}
		// An invalidating refresh follows a token rotation or a client restart and
		// does not clear the published catalog, so that catalog still belongs to
		// the superseded credential and may list a model the new one cannot use.
		// This tracks `_invalidatingModelRefresh` rather than
		// `_scheduledModelRefresh` because the scheduler clears the latter before
		// it awaits the `models.list` request — leaving the entire request window
		// indistinguishable from an ordinary refresh.
		//
		// An ordinary refresh re-enumerates the same credential, so a model the
		// catalog already lists stays valid and the turn need not wait for it.
		if (!this._invalidatingModelRefresh && this._models.get().some(candidate => candidate.id === model.id)) {
			return;
		}
		await (this._invalidatingModelRefresh ?? this._modelRefreshInFlight);
		// An empty catalog can mean the provider is unauthenticated or temporarily
		// unavailable, so preserve the SDK's existing fail-open behavior in that case.
		// A runtime that listed nothing, leaving only the fallback Auto, counts as empty
		// whatever HydraFusion or BYOK models are published beside it.
		if (this._capiModels.some(candidate => this._fallbackAutoModels.has(candidate))) {
			return;
		}
		const models = this._models.get();
		if (models.length > 0 && !models.some(candidate => candidate.id === model.id)) {
			throw new Error(localize('copilotAgent.modelNotAvailable', "Model '{0}' is not available.", model.id));
		}
	}

	private async _changeModelOnce(chat: URI, model: ModelSelection, operationContext: URI | IAgentChatContext): Promise<void> {
		const context = this._resolveChatContext(chat, operationContext);
		await this._queueChatTurn(context, 'changeModel', undefined, async token => {
			const credentials = context.credentials ?? this._credentialSources.get(context.chatKey);
			await raceCancellationError(this._validateModelSelection(model, credentials), token);
			let current = this._resolveChatContext(chat, operationContext);
			const provisional = this._provisionalSessions.get(current.provisionalKey);
			if (provisional) {
				provisional.model = model;
				this._pendingModelSelections.delete(current.chatKey);
			} else {
				await this._applyChatCredentialBoundary(current, this._captureChatCredential(current));
				current = this._resolveChatContext(chat, operationContext);
				const entry = current.target ?? await this._ensureResolvedChatSession(current, undefined, undefined, token);
				const previousModelId = this._chatBackings.get(current.chatKey)?.model?.id;
				if (entry) {
					await this._applyModelSelection(current, entry, model, token);
				}
				if (entry && previousModelId !== model.id && (isCopilotHydraFusionModelId(previousModelId) || isCopilotHydraFusionModelId(model.id))) {
					entry.markModelChangeRequiresRestart();
				}
				// Keep the session-scope metadata in step for resumes that fall back
				// to it; chat leaves persist through their backing instead.
				if (current.resource.toString() === current.ownerSession.toString()) {
					await this._storeSessionMetadata({ storage: current.resource, owner: current.ownerSession }, model, undefined, undefined, undefined, undefined);
				}
			}
			const backing = this._chatBackings.get(current.chatKey);
			if (backing) {
				const updated: IPersistedChat = { ...backing, model };
				this._chatBackings.set(current.chatKey, updated);
				this._onDidChangeChatData.fire({ chat, providerData: encodeProviderData(updated) });
			}
		});
	}

	private async _applyPendingModelSelection(context: IResolvedCopilotChatContext, entry: CopilotAgentSession, token: CancellationToken): Promise<void> {
		const model = this._pendingModelSelections.get(context.chatKey);
		if (model) {
			await this._applyModelSelection(context, entry, model, token);
		}
	}

	/**
	 * Selects a model whose source was withdrawn, or is going away, again before a turn runs on it. Throws
	 * {@link AgentModelSourceUnavailableError} while it can't be: a turn never runs on another model.
	 */
	private async _reselectUnavailableModelSource(context: IResolvedCopilotChatContext, entry: CopilotAgentSession, token: CancellationToken): Promise<void> {
		const selection = entry.deselectedModel ?? entry.appliedModelSelection;
		if (selection && (entry.deselectedModel || this._modelSourceModels.some(model => model.draining && model.id === selection.id))) {
			await this._applyModelSelection(context, entry, selection, token);
		}
	}

	private async _applyModelSelection(context: IResolvedCopilotChatContext, entry: CopilotAgentSession, selected: ModelSelection, token: CancellationToken): Promise<void> {
		const model = this._resolveModelSourceAlias(selected);
		const policy = await this._managedSettingsResolver.resolve((await this._ensureClientForChat(context.chat)).rpc.managedSettings, this._getSessionCredentials(context.chat).githubCredentials.token, entry.workingDirectory?.scheme === Schemas.file ? entry.workingDirectory.fsPath : undefined, token);
		const credentials = context.credentials ?? this._credentialSources.get(context.chatKey);
		const catalog = this._getScopedModelCatalog(credentials);
		const longContextWindow = this._longContextWindowFor(model.id, credentials ? catalog?.models ?? [] : undefined);
		const freeLongContext = catalog ? catalog.freeLongContextModels.has(model.id) : !credentials && this._isFreeLongContext(model.id);
		const requestedModel = omitCopilotManagedModelDefaults(model, policy);
		const omittedContextDefault = model.config?.[ContextSizeConfigKey] !== undefined && requestedModel.config?.[ContextSizeConfigKey] === undefined;
		// Clear stale SDK preferences when a selection or an override is removed.
		const autoTierSupport = credentials ? getScopedAutoModeTierSupport(catalog) : undefined;
		const autoTier = isAutoModel(model.id)
			? resolveCopilotAutoTier(requestedModel, this._configurationService, this._logService, context.ownerSessionId, context.surface?.isInlineChatSurface === true, autoTierSupport) ?? (hasCopilotManagedAutoPreference(policy) ? undefined : null)
			: undefined;
		const contextTier = omittedContextDefault ? undefined : getCopilotContextTier(requestedModel, longContextWindow, freeLongContext);
		await entry.setModel(model.id, resolveCopilotReasoningEffort(requestedModel, this._configurationService, this._logService, context.ownerSessionId), contextTier ?? (isAutoModel(model.id) ? 'default' : undefined), autoTier, model);
		this._pendingModelSelections.delete(context.chatKey);
	}

	private async _changeAgent(chat: URI, agent: AgentSelection | undefined, operationContext: URI | IAgentChatContext): Promise<void> {
		try {
			await this._changeAgentOnce(chat, agent, operationContext);
		} catch (error) {
			if (!await this._handleChatOperationFailure(error, 'changeAgent', chat, undefined, operationContext)) {
				throw error;
			}
			await this._changeAgentOnce(chat, agent, operationContext);
		}
	}

	private async _changeAgentOnce(chat: URI, agent: AgentSelection | undefined, operationContext: URI | IAgentChatContext): Promise<void> {
		const context = this._resolveChatContext(chat, operationContext);
		await this._queueChatTurn(context, 'changeAgent', undefined, async token => {
			let current = this._resolveChatContext(chat, operationContext);
			const provisional = this._provisionalSessions.get(current.provisionalKey);
			if (provisional) {
				provisional.agent = agent;
			} else {
				await this._applyChatCredentialBoundary(current, this._captureChatCredential(current));
				current = this._resolveChatContext(chat, operationContext);
				const entry = current.target ?? await this._ensureResolvedChatSession(current, undefined, undefined, token);
				if (entry) {
					const published = this._activeClients.get(current.ownerSession)?.pluginController.currentAppliedCustomizations();
					const resolvedAgentName = agent
						? this._resolveAgentName(entry.appliedSnapshot, agent) ?? (published && findRelocatedAgentName(entry.appliedSnapshot.plugins, published.plugins, agent.uri))
						: undefined;
					await entry.setAgent(resolvedAgentName);
				}
			}
			const backing = this._chatBackings.get(current.chatKey);
			if (backing) {
				const updated: IPersistedChat = { ...backing, ...(agent ? { agent } : { agent: undefined }) };
				this._chatBackings.set(current.chatKey, updated);
				this._onDidChangeChatData.fire({ chat, providerData: encodeProviderData(updated) });
			}
		});
	}

	async shutdown(): Promise<void> {
		if (!this._shutdownPromise) {
			this._isShuttingDown = true;
			this._invalidateManagedSettings();
			this._pendingSteeringMessages.clear();
			this._copilotChatDiscovery.dispose();
			for (const pendingTurns of this._pendingChatTurns.values()) {
				for (const cancellation of pendingTurns) {
					cancellation.cancel();
				}
			}
			this._sessionsPendingRegistration.clearAndDisposeAll();
			// Early launches' live sessions are torn down with every other session below; only their expiry timers remain.
			for (const provisional of this._provisionalSessions.values()) {
				provisional.earlyLaunch?.dispose();
				provisional.earlyLaunch = undefined;
			}
			this._githubCredentials.shutdown();
			for (const lifetime of this._sessionLifetimes.values()) {
				void lifetime.close();
			}
			this._shutdownPromise = (async () => {
				// Invalidate any request that started before teardown. Token
				// identity alone does not change during shutdown, so without this
				// guard a late success could republish after the host stopped.
				this._modelCatalogGeneration++;
				this._modelRefreshSchedule.clear();
				this._scheduledModelRefresh?.deferred.complete();
				this._scheduledModelRefresh = undefined;
				// Cancel any pending model-refresh retry so its timer cannot fire
				// after teardown and resurrect the client.
				this._modelRefreshRetry.clear();
				this._logService.info('[Copilot] Shutting down...');
				await Promise.all([...this._sessionLifetimes.values()].map(lifetime => lifetime.close()));
				for (const session of this._allLiveSessions()) {
					await this._destroyLiveSession(session);
				}
				await this._stopClient();
				await Promise.all([...this._scopedClients.values()].map(client => client.stop()));
				this._scopedClients.clearAndDisposeAll();
				this._credentialSources.clear();
				this._persistedChatHistory.clear();
				this._credentialPins.clear();
				this._preparedCredentials.clear();
				this._sessionLifetimes.clear();
			})();
		}
		return this._shutdownPromise;
	}

	respondToPermissionRequest(requestId: string, approved: boolean, context?: IAgentPermissionResponseContext): void {
		for (const chat of this._allLiveSessions()) {
			if (chat.respondToPermissionRequest(requestId, approved, context)) {
				return;
			}
		}
	}

	respondToUserInputRequest(requestId: string, response: ChatInputResponseKind, answers?: Record<string, ChatInputAnswer>, context?: IAgentChatInputResponseMeta): void {
		for (const chat of this._allLiveSessions()) {
			if (chat.respondToUserInputRequest(requestId, response, answers, context)) {
				return;
			}
		}
	}

	/**
	 * Returns true if this provider owns the given session ID. Includes
	 * provisional sessions that have not yet been materialized.
	 */
	hasSession(session: URI): boolean {
		const sessionId = AgentSession.id(session);
		return this._chatEntriesBySdkId.has(sessionId) || this._provisionalSessions.has(sessionId);
	}

	// ---- helpers ------------------------------------------------------------

	/**
	 * Returns the effective Kerberos proxy SPN, treating an empty setting as absent.
	 */
	private _readKerberosSpn(env: Record<string, string | undefined>): string | undefined {
		const spn = env['COPILOT_PROXY_KERBEROS_SPN'] || this._configurationService.getRootValue(agentHostProxyConfigSchema, AgentHostProxyConfigKey.ProxyKerberosServicePrincipal);
		return spn || undefined;
	}

	/** The network callbacks through which the Copilot runtime resolves proxies and looks up Kerberos tickets and proxy credentials. */
	private _createRuntimeNetworkConfig(): NetworkConfig {
		this._logService.info('[Copilot] The Copilot runtime resolves proxies and Kerberos tickets through this agent host');
		const runtimeCredentials: IRuntimeProxyCredentials = { clientAnswered: new Map() };
		return {
			scope: 'runtime',
			resolveProxy: request => this._resolveRuntimeProxy(request.url),
			authenticateNegotiate: request => this._lookupKerberosToken(request.spn),
			authenticateBasic: request => this._lookupBasicCredentials(request, runtimeCredentials),
		};
	}

	/**
	 * Basic credentials for a proxy of the Copilot runtime: the credentials of the `http.proxy` setting until the proxy
	 * rejects them, then a client's, with Electron's login attempts: the first may answer session or stored credentials,
	 * a later one asks for different credentials. Changing the credentials of the setting does not restart the runtime,
	 * which keeps the ones the proxy rejects, so a later attempt answers with the setting's credentials too when they
	 * changed since the last answer to that runtime. Each runtime keeps the credentials of a client too, so after the
	 * proxy rejects them, the first attempt answers the client's current credentials, which the login dialog of another
	 * runtime's rejection may have replaced, and only a later attempt asks for others, so the runtimes of the local and
	 * a WSL agent host don't each show a login dialog.
	 */
	private async _lookupBasicCredentials({ proxy, realm, previousRejected }: NetworkAuthenticateBasicRequest, runtimeCredentials: IRuntimeProxyCredentials): Promise<NetworkAuthenticateBasicResult | undefined> {
		this._logService.info(`[Copilot] The Copilot runtime asks for Basic credentials for the proxy ${originsOnlyForLog(proxy)}${previousRejected ? ', after the proxy rejected earlier ones' : ''}`);
		const origin = new URL(proxy).origin;
		const getKey = (credentials: NetworkAuthenticateBasicResult) => JSON.stringify([origin, credentials.username, credentials.password]);
		const configured = this._readConfiguredProxyCredentials(proxy);
		const configuredKey = configured && getKey(configured);
		let clientAnsweredRejected = previousRejected;
		const configuredState = runtimeCredentials.configured;
		if (configured && configuredKey && (configuredState?.key !== configuredKey || !configuredState.rejected)) {
			// Only the last answered credentials count as rejected: credentials changed back may be valid again.
			if (!previousRejected || configuredState?.key !== configuredKey) {
				runtimeCredentials.configured = { key: configuredKey, rejected: false };
				this._logService.info(`[Copilot] Answered the Copilot runtime's Basic challenge for the proxy ${originsOnlyForLog(proxy)} with the credentials of the http.proxy setting${previousRejected ? ', which changed since the last answer' : ''}`);
				return configured;
			}
			configuredState.rejected = true;
			this._logService.info(`[Copilot] The proxy ${originsOnlyForLog(proxy)} rejected the credentials of the http.proxy setting, asking a client for credentials`);
			// The proxy rejected the credentials this agent host answered, not ones of a client.
			clientAnsweredRejected = false;
		}
		// Past this point, the credentials of the setting, if any, were rejected.
		const rejectedKey = clientAnsweredRejected ? runtimeCredentials.clientAnswered.get(origin) : undefined;
		let credentials = await this._proxyResolver.lookupBasicAuthorization(proxy, realm, 1);
		if (credentials && (getKey(credentials) === configuredKey || getKey(credentials) === rejectedKey)) {
			// A second attempt tells the client the credentials it answered were rejected.
			this._logService.info(`[Copilot] A client answered the rejected credentials ${getKey(credentials) === configuredKey ? 'of the http.proxy setting ' : ''}for the proxy ${originsOnlyForLog(proxy)}, asking it for others`);
			credentials = await this._proxyResolver.lookupBasicAuthorization(proxy, realm, 2);
		}
		if (credentials) {
			runtimeCredentials.clientAnswered.set(origin, getKey(credentials));
		} else {
			runtimeCredentials.clientAnswered.delete(origin);
		}
		return credentials;
	}

	/** The credentials of the `http.proxy` setting when it names `proxy`, as this agent host's own requests use them. */
	private _readConfiguredProxyCredentials(proxy: string): NetworkAuthenticateBasicResult | undefined {
		return getProxyUrlCredentials(this._configurationService.getRootValue(agentHostProxyConfigSchema, AgentHostProxyConfigKey.Proxy)?.trim(), proxy);
	}

	/**
	 * The proxies for a request of the Copilot runtime as a PAC-style list, with the precedence the rest of VS Code uses:
	 * `http.noProxy`, `http.proxy`, the proxy environment variables, then the system proxy a client resolves, including
	 * its fallback entries. `undefined` lets the runtime resolve the proxy itself, as it does without the callback, when
	 * `http.proxySupport` is `off`, no client was connected to resolve the system proxy with, the client resolved none, or
	 * system proxy discovery is disabled. It does so too for a proxy environment variable with credentials, which a
	 * PAC-style list cannot carry: the runtime reads that proxy, credentials included, from the environment it inherits.
	 * The credentials of the `http.proxy` setting answer the runtime's Basic challenges instead (see
	 * {@link _lookupBasicCredentials}).
	 */
	private async _resolveRuntimeProxy(url: string): Promise<string | undefined> {
		if (this._configurationService.getRootValue(agentHostProxyConfigSchema, AgentHostProxyConfigKey.ProxySupport) === 'off') {
			this._logService.debug(`[Copilot] Not resolving the Copilot runtime's proxy for ${originsOnlyForLog(url)}: http.proxySupport is off`);
			return undefined;
		}
		const { url: proxyUrl, result, source } = await this._proxyResolver.resolveProxyByURL(url);
		const fromClient = source === 'system' || source === 'system_cached' || source === 'fallback';
		const fromEnvironmentWithCredentials = source === 'env' && hasProxyCredentials(proxyUrl);
		const proxy = source === 'remote' || !result || fromClient && !this._isSystemProxyEnabled() || fromEnvironmentWithCredentials
			? undefined
			: getRuntimeProxyList(result);
		this._logService.debug(`[Copilot] Resolved the Copilot runtime's proxy for ${originsOnlyForLog(url)} from ${source}: ${proxy ?? (fromEnvironmentWithCredentials ? 'resolved by the runtime from its environment, to keep the credentials' : 'resolved by the runtime')}`);
		return proxy;
	}

	/**
	 * A base64 initial SPNEGO token for a proxy principal of the Copilot runtime: this machine's ticket for exactly that
	 * principal, else one from a client sharing this agent host's network, which derives the principal for the proxy.
	 */
	private async _lookupKerberosToken(spn: string): Promise<string | undefined> {
		const proxyUrl = getKerberosPrincipalProxyUrl(spn);
		const authorization = proxyUrl ? await this._proxyResolver.lookupKerberosAuthorization(proxyUrl, getNativeKerberosPrincipal(spn)) : undefined;
		return authorization ? /^Negotiate (?<token>\S+)$/i.exec(authorization)?.groups?.token : undefined;
	}

	private _readCopilotProxyState(): ICopilotClientProxyState {
		// As in the extension host, `http.systemCertificates` decides whether the roots VS Code adds are trusted. When it is
		// off the runtime receives no bundle: it inherits this process's `NODE_EXTRA_CA_CERTS` and, as it loads them
		// itself, still trusts the OS roots.
		const systemCertificates = this._configurationService.getRootValue(agentHostProxyConfigSchema, AgentHostProxyConfigKey.SystemCertificates) !== false;
		return {
			kerberosSpn: this._readKerberosSpn(process.env),
			certificates: systemCertificates ? this._proxyResolver.clientCertificates : [],
		};
	}

	private _createCopilotCliEnvironment(skillCharBudget = this._getSkillCharBudget(), omitAmbientAuthentication = false, proxyState = this._readCopilotProxyState(), executionSubagent = this._isExecutionSubagentEnabled(), executionSubagentModel = this._getExecutionSubagentModel()): Record<string, string | undefined> {
		// Proxies and their credentials reach the runtime through its network callbacks: proxy environment variables would
		// also apply to the tools it runs, which may need a different proxy or none, for example for intranet hosts. The
		// proxy environment variables this agent host inherits pass through unchanged.
		const { kerberosSpn } = proxyState;
		const env = createCopilotCliEnvironment(
			process.env,
			[],
			this._isClaudeAdvisorEnabled(),
			skillCharBudget,
			this._getSearchSubagentModel(),
			omitAmbientAuthentication,
			{ enabled: executionSubagent, model: executionSubagentModel },
		);
		if (kerberosSpn && !env['COPILOT_PROXY_KERBEROS_SPN']) {
			env['COPILOT_PROXY_KERBEROS_SPN'] = kerberosSpn;
		}
		return env;
	}

	private _refreshProxy(): void {
		const refresh = (async () => {
			if (this._client || this._clientStarting || this._scopedClients.size > 0) {
				await this._proxyResolver.loadClientCertificates();
			}
			if (equals(this._readCopilotProxyState(), this._appliedProxyState)) {
				return;
			}
			if (this._clientStarting) {
				try {
					await this._clientStarting;
				} catch {
					return;
				}
			}
			// The client start we just awaited may have applied the current state already.
			const effectiveProxy = this._readCopilotProxyState();
			if (equals(effectiveProxy, this._appliedProxyState)) {
				return;
			}
			const changes: string[] = [];
			if (effectiveProxy.kerberosSpn !== this._appliedProxyState.kerberosSpn) {
				changes.push('Kerberos SPN changed');
			}
			if (!equals(effectiveProxy.certificates, this._appliedProxyState.certificates)) {
				changes.push('client certificates changed');
			}
			await this._requestClientRestart(`proxy configuration changed (${changes.join(', ')})`);
		})().catch(error => this._logService.error('[Copilot] Failed to refresh the proxy configuration', error));
		this._proxyRefresh = refresh;
		void refresh.finally(() => {
			if (this._proxyRefresh === refresh) {
				this._proxyRefresh = undefined;
			}
		});
	}
	/** Tells the on-device model provider that a session using Auto (or no explicit model) started. */
	private _noteAutoSessionStarted(modelId: string | undefined): void {
		if (this._localModelProvider && (!modelId || isAutoModel(modelId))) {
			this._localModelProvider.onAutoSessionStarted();
		}
	}

	private _getOrCreateActiveClient(session: URI, directory: URI | undefined): ActiveClient {
		directory = directory?.scheme === Schemas.file ? directory : undefined;
		let client = this._activeClients.get(session);
		if (!client) {
			// Read the retained host snapshot lazily so projected enablement stays current.
			const pluginController = this._plugins.createSessionController(
				session,
				directory,
				() => this._retainedHostCustomizations(session),
				() => this._topLevelMcpServers(session),
				// The plugin controller serves the session's default chat, whose marker is the session's.
				() => this._sessionSettings.get(session)?.workspaceless === true,
				() => this.listPluginInstallations(session),
				async () => this._findSessionChat(session)?.listInstalledPlugins(),
			);
			client = this._instantiationService.createInstance(ActiveClient, session, pluginController, this._onDidChatProgress);
			this._activeClients.set(session, client);
		} else if (directory) {
			client.pluginController.setDirectory(directory);
		}
		return client;
	}

	/**
	 * Instantiates a session; the caller must initialize and register it on success.
	 * A pre-warmed launch defers the on-device Auto session start until a send claims it.
	 */
	private _createAgentSession(launchPlan: CopilotSessionLaunchPlan, customizationDirectory: URI | undefined, activeClient: ActiveClient, identity: ICopilotAgentSessionIdentity, options?: { readonly deferAutoSessionStart?: boolean }): CopilotAgentSession {
		const credentials = this._credentialSources.get(identity.chatChannelUri.toString());
		const scopedEntry = credentials && this._scopedModelCatalogs.get(credentials);
		const catalog = () => scopedEntry?.catalog;
		const availableModels = () => credentials ? [...catalog()?.models ?? [], ...this._getPublishedModelSourceModels()] : this._models.get();
		const launchModel = launchPlan.kind === 'create' ? launchPlan.model : launchPlan.fallback.model;
		const aliasedModel = this._resolveModelSourceAlias(launchModel);
		if (aliasedModel !== launchModel) {
			launchPlan = launchPlan.kind === 'create'
				? { ...launchPlan, model: aliasedModel }
				: { ...launchPlan, fallback: { ...launchPlan.fallback, model: aliasedModel } };
		}
		if (credentials) {
			const model = launchPlan.kind === 'create' ? launchPlan.model : launchPlan.fallback.model;
			const context = {
				longContextWindow: this._longContextWindowFor(model?.id, availableModels()),
				freeLongContext: !!model && catalog()?.freeLongContextModels.has(model.id) === true,
			};
			launchPlan = launchPlan.kind === 'create'
				? { ...launchPlan, ...context }
				: { ...launchPlan, fallback: { ...launchPlan.fallback, ...context } };
		}
		launchPlan = {
			...launchPlan,
			availableModels,
			modelPolicyModels: () => credentials ? catalog()?.models ?? [] : this._capiModels.map(model => this._asPresented(model)),
			autoTierSupport: () => credentials ? getScopedAutoModeTierSupport(this._getScopedModelCatalog(credentials)) : getAdvertisedAutoModeTierSupport(),
			managedSettingsResolver: this._managedSettingsResolver,
			modelSources: (selectedModel, hasActiveTurn) => this._getModelSourceSessionConfig(selectedModel, hasActiveTurn),
		};
		const { owner, chatChannelUri } = identity;
		const chatKey = chatChannelUri.toString();
		const workspace = launchPlan.workingDirectory && toCopilotWorkspace(launchPlan.workingDirectory);
		launchPlan = {
			...launchPlan,
			workspace,
			virtualWorkspaceClientId: () => this._activeClients.get(owner.get())?.clientIdForChat(chatChannelUri.toString()),
			virtualSessionFs: workspace?.kind === 'virtual' ? this._instantiationService.createInstance(
				CopilotVirtualSessionFs,
				workspace,
				COPILOT_VIRTUAL_SESSION_STATE_PATH,
				resourceJoinPath(this._copilotHomeService.home, 'session-state', launchPlan.sessionId),
				() => this._activeClients.get(owner.get())?.clientIdForChat(chatChannelUri.toString()),
			) : undefined,
		};
		// On-device models: the provider installed on this client contributes rows and attribution.
		const localModelProvider = this._localModelProvider;
		if (!options?.deferAutoSessionStart) {
			this._noteAutoSessionStarted(launchPlan.kind === 'create' ? launchPlan.model?.id : launchPlan.fallback.model?.id);
		}

		const agentSession = this._instantiationService.createInstance(
			CopilotAgentSession,
			{
				owner,
				chatChannelUri,
				resource: identity.resource,
				rawSessionId: launchPlan.sessionId,
				onDidSessionProgress: this._onDidChatProgress,
				nextActionPrediction: this.nextActionPrediction,
				onSessionEvent: event => {
					if (this._onDidChatSessionEvent.hasListeners()) {
						const metadata = toCopilotSessionMetadataEvent(chatChannelUri, event);
						if (metadata) {
							this._onDidChatSessionEvent.fire(metadata);
						}
					}
				},
				startSessionSync: (sdk, lifetime) => this._sessionSync.start(
					identity.resource ?? owner.get(), sdk, lifetime,
					() => isEqual(identity.resource, owner.get()) && owner.isDefaultChat?.() !== false,
					owner.onDidChange,
					!launchPlan.isEphemeral && !launchPlan.accountContext && !credentials && workspace?.kind === 'local' && !this._gitHubEndpointService.getEnterpriseHost(),
					launchPlan.workspaceless ? this._workspacelessScratchDir(launchPlan.sessionId) : undefined,
				),
				stopSessionSync: sdk => this._sessionSync.stop(sdk),
				sessionLauncher: this._sessionLauncher,
				sandboxCertificate: this._sandboxCertificate,
				launchPlan: localModelProvider ? { ...launchPlan, localModelProvider } : launchPlan,
				shellManager: launchPlan.shellManager,
				workingDirectory: launchPlan.workingDirectory,
				pathMapper: createCopilotSessionPathMapper(workspace, resourceJoinPath(this._copilotHomeService.home, 'session-state', launchPlan.sessionId)),
				getSessionPathRoots: () => this._getSessionPathRoots(),
				customizationDirectory,
				clientSnapshot: launchPlan.snapshot,
				onHistoryRewritten: () => this._modelRouterGuidance.historyRewritten(chatKey),
				// An ephemeral session does none of the chat's work and is sent no note.
				onHostInstructionsDelivered: launchPlan.isEphemeral ? undefined : () => {
					if (this._modelRouterGuidance.noteDelivered(chatKey)) {
						this._logService.info(`[ModelRouter] ${chatKey}: a guidance note reached the agent`);
					}
				},
				builtinPluginDirectories: this._builtinPluginDirectories,
				activeClientToolSet: launchPlan.activeClientToolSet,
				currentActiveClientToolSet: () => {
					const current = this._activeClients.get(owner.get());
					return current && current !== activeClient ? current.toolSet : undefined;
				},
				// Evaluate membership against the chat's current owner. A moved chat the destination
				// has not published membership for yet reaches no client, rather than every client.
				clientReachesChat: (clientId, chat) => {
					const current = this._activeClients.get(owner.get());
					if (current === activeClient) {
						return activeClient.contributesTo(clientId, chat.toString());
					}
					return !!current?.hasContributors(chat.toString()) && current.contributesTo(clientId, chat.toString());
				},
				// MCP reconcile has no host call of its own, so read the retained host snapshot lazily.
				hostCustomizations: () => this._retainedHostCustomizations(owner.get()),
				getUserMcpServers: async () => this._readUserMcpServers(await this._ensureClient()),
				getInstalledPlugins: async () => {
					const client = await this._ensureClient();
					return (await client.rpc.plugins.list()).plugins;
				},
				pluginMutations: this._pluginMutations,
				serverToolHost: this._serverToolHost,
				onTurnEnded: () => this._onChatTurnEnded(),
				computerUsePermissionSetup: () => this._computerUsePermissionSetup.value,
				modelRouterTools: () => this._createModelRouterTools(chatChannelUri),
				onConnectorRefreshRetryable: session => void this._scheduleConnectorRefresh(session),
				onSteeringReady: session => {
					if (session.hasRunningTurn && !this._preparedTurnLaunches.has(session) && this._findChatByUri(chatChannelUri) === session) {
						this._deliverPendingSteering(chatChannelUri, session);
					}
				},
				telemetryContext: () => this.getTelemetryContext(),
				restrictedTelemetryEnabled: () => this._restrictedTelemetryEnabled,
				canvasHandoff: this._canvasHandoffForChat(chatChannelUri),
				extensionSessionApprovals: launchPlan.isEphemeral ? undefined : this._extensionSessionApprovalsForChat(chatKey),
			},
		);
		return agentSession;
	}

	/** Resolves root-configured MCP servers that must be disabled when the SDK session starts. */
	private async _disabledRootMcpServers(session: URI, snapshot: IActiveClientSnapshot): Promise<readonly string[]> {
		await this._customizationEnablementService.initializeSession(session.toString());
		const client = await this._ensureClient();
		let userServers: Awaited<ReturnType<CopilotClient['rpc']['mcp']['config']['list']>>['servers'];
		try {
			userServers = await this._readUserMcpServers(client);
		} catch (error) {
			throw new CopilotMcpConfigReadError(error);
		}
		const rootServers = this._rootMcpCustomizations(AgentSession.id(session), snapshot.mcpServers, Object.keys(userServers));
		const enablement = getSdkMcpServerEnablement(resolveCustomizationEnablement(
			this._customizationEnablementService,
			session,
			rootServers,
		));
		return [...new Set([
			...rootServers.filter(server => enablement.get(server.id) !== true).map(server => server.name),
			...(snapshot.disabledNativeMcpServers ?? []),
		])];
	}

	/**
	 * The single source of runtime-owned top-level MCP entries for a session: the live SDK session's servers, or the
	 * configured root servers and the last live chat's retained Connector servers before or between live chats. Read
	 * on demand so whole-list publications never use a stale copy of a live session.
	 */
	private _topLevelMcpServers(session: URI): ITopLevelMcpServers {
		const sessionChat = this._findSessionChat(session);
		if (sessionChat) {
			return { customizations: sessionChat.topLevelMcpCustomizations(), owners: sessionChat.mcpServerOwners?.() };
		}
		const client = this._activeClients.get(session);
		const root = this._rootMcpCustomizations(AgentSession.id(session), client?.configuredMcpServers() ?? {});
		const rootNames = new Set(root.map(server => server.name));
		return { customizations: [...root, ...(client?.retainedConnectorMcpServers.filter(server => !rootNames.has(server.name)) ?? [])] };
	}

	private _rootMcpCustomizations(sessionId: string, mcpServers: AgentHostMcpServers, additionalServerNames: Iterable<string> = []): McpServerCustomization[] {
		const serverNames = new Set([...Object.keys(mcpServers), ...additionalServerNames]);
		const addsRuntimeGitHubServer = !serverNames.has(GITHUB_MCP_SERVER_NAME) && this._isGitHubMcpServerEnabled();
		if (addsRuntimeGitHubServer) {
			serverNames.add(GITHUB_MCP_SERVER_NAME);
		}
		// The runtime's GitHub server is built in only when the user's own Copilot MCP configuration
		// is known not to define a server by that name; until it has been read, the source stays unknown.
		const isRuntimeGitHubServer = addsRuntimeGitHubServer && this._userMcpServerNames !== undefined && !this._userMcpServerNames.has(GITHUB_MCP_SERVER_NAME);
		return [...serverNames].map(name => {
			const id = buildMcpTopLevelCustomizationId(this.id, sessionId, name);
			const meta = isRuntimeGitHubServer && name === GITHUB_MCP_SERVER_NAME
				? withMcpServerControllingSettingMeta(withMcpServerSourceMeta(undefined, 'builtin'), AgentHostGitHubMcpServerEnabledSettingId)
				: undefined;
			return {
				type: CustomizationType.McpServer,
				id,
				uri: id,
				name,
				state: { kind: McpServerStatus.Stopped },
				...(meta ? { _meta: meta } : {}),
			};
		});
	}

	private _createChatEntry(session: CopilotAgentSession, activeClient: ActiveClient): CopilotChatEntry {
		const anchor = this._acquireLiveChatCustomizationAnchor(activeClient, session.customizationDirectory ?? session.workingDirectory, session.appliedAdditionalDirectories, session.workspaceless);
		return new CopilotChatEntry(session, activeClient, anchor, this._onMcpNotification, () => {
			if (!session.usesScopedGitHubCredentials) {
				this._handleCopilotSessionAuthRequired();
			}
		}, () => {
			this._slashCommandProvider.clearCache();
			void activeClient.pluginController.refreshDiscovery();
		}, () => {
			void activeClient.pluginController.publishIfRuntimePluginsChanged();
		}, ({ model, turnStartedAt }) => {
			const source = this._modelSourceModels.find(candidate => candidate.id === model);
			if (source) {
				this._onDidRejectModelSourceCredential.fire({ id: source.modelSourceId, turnStartedAt });
			}
		});
	}

	/**
	 * Acquires a chat's customization anchor set: its own first working
	 * directory plus, when multi-root is enabled, its other working directories.
	 * Never the session's folders: a peer working elsewhere discovers its own
	 * folder's customizations.
	 */
	private async _acquireChatCustomizationAnchor(activeClient: ActiveClient, directory: URI | undefined, additionalDirectories: readonly URI[] | undefined, workspaceless: boolean): Promise<IReference<CustomizationAnchor> | undefined> {
		if (!directory || directory.scheme !== Schemas.file) {
			return undefined;
		}
		const additional = additionalDirectories ?? [];
		await activeClient.pluginController.resolveAnchorPaths([directory, ...additional]);
		return activeClient.pluginController.acquireAnchor(directory, additional, workspaceless);
	}

	/** {@link _acquireChatCustomizationAnchor} for a chat's entry, whose launch already resolved the real paths. */
	private _acquireLiveChatCustomizationAnchor(activeClient: ActiveClient, directory: URI | undefined, additionalDirectories: readonly URI[], workspaceless: boolean): IReference<CustomizationAnchor> | undefined {
		return directory?.scheme === Schemas.file ? activeClient.pluginController.acquireAnchor(directory, additionalDirectories, workspaceless) : undefined;
	}

	private _registerLiveChat(chat: URI, session: CopilotAgentSession, activeClient: ActiveClient): void {
		this._persistedChatHistory.delete(chat.toString());
		const current = this._chatBackings.get(chat.toString());
		// Created before the previous entry is released so a shared anchor set is not torn down and rediscovered.
		const entry = this._createChatEntry(session, activeClient);
		this._chatEntriesBySdkId.deleteAndDispose(session.sessionId);
		this._chatEntriesBySdkId.set(session.sessionId, entry);
		this._chatBackings.set(chat.toString(), { ...current, sdkSessionId: session.sessionId });
		this._backgroundWorkWatches.get(chat)?.attach(session);
		if (session.usesScopedGitHubCredentials) {
			session.publishCanvases();
		}
	}

	watchChatBackgroundWork(chat: URI, published: () => readonly BackgroundWork[]): IDisposable {
		const watch = new BackgroundWorkWatch(published);
		this._backgroundWorkWatches.set(chat, watch);
		const session = this._findChatByUri(chat);
		if (session) {
			watch.attach(session);
		}
		return toDisposable(() => {
			if (this._backgroundWorkWatches.get(chat) === watch) {
				this._backgroundWorkWatches.deleteAndDispose(chat);
			}
		});
	}

	private _registerUnboundSession(session: CopilotAgentSession, activeClient: ActiveClient): void {
		const entry = this._createChatEntry(session, activeClient);
		this._chatEntriesBySdkId.deleteAndDispose(session.sessionId);
		this._chatEntriesBySdkId.set(session.sessionId, entry);
	}

	/** Rejects a session initialized by a client that was stopped or replaced during launch. */
	private _throwIfClientReplaced(client: CopilotSessionLaunchPlan['client'], agentSession: CopilotAgentSession): void {
		const scoped = this._usesScopedClient(agentSession);
		if (this._shutdownPromise || !scoped && this._client !== client || scoped && this._scopedClients.get(agentSession.chatChannelUri.toString())?.client !== client) {
			agentSession.dispose();
			throw new CancellationError();
		}
	}

	private _registerInitializedSession(sessionId: string, agentSession: CopilotAgentSession, activeClient: ActiveClient, client: CopilotSessionLaunchPlan['client']): void {
		this._throwIfClientReplaced(client, agentSession);
		const boundChat = this._findBoundSessionChatUri(sessionId);
		if (boundChat) {
			this._registerLiveChat(boundChat, agentSession, activeClient);
			return;
		}
		this._registerUnboundSession(agentSession, activeClient);
	}

	private async _destroyLiveSession(chatSession: CopilotAgentSession, preserveRouting = false, requireSuccess = false): Promise<void> {
		try {
			await chatSession.destroySession();
		} catch (error) {
			this._logService.warn(`[Copilot:${chatSession.sessionId}] Failed to destroy session before cleanup: ${error instanceof Error ? error.message : String(error)}`);
			if (requireSuccess) {
				// The chat keeps this runtime, which workspace trust reconciliation skipped while it was retiring: stop any project
				// extension that lost trust meanwhile. It serves nothing until its teardown succeeds, so refused ones need no retry.
				if (chatSession.canvasRuntimeEnabled) {
					try {
						await chatSession.reconcileProjectExtensionsAfterTrustChange(await this._projectExtensionLaunchPolicy.reconciliationFor({ expanded: false, contracted: true }));
					} catch (trustError) {
						this._logService.error(`[Copilot:${chatSession.sessionId}] Failed to stop project extensions that lost workspace trust in a session that couldn't be torn down`, trustError);
						if (trustError instanceof CopilotProjectExtensionRevocationError) {
							// Restarted once idle, as any session that couldn't confirm a revoked extension stopped.
							chatSession.markProjectExtensionRevocationRequiresRestart();
						}
					}
				}
				throw error;
			}
		}
		const chatChannelUri = chatSession.chatChannelUri;
		if (!preserveRouting && chatChannelUri && this._chatBackings.get(chatChannelUri.toString())?.sdkSessionId === chatSession.sessionId) {
			this._invalidateCanvasContinuity(chatChannelUri, true);
			this._chatBackings.delete(chatChannelUri.toString());
		}
		this._chatEntriesBySdkId.deleteAndDispose(chatSession.sessionId);
	}

	private _allLiveSessions(): CopilotAgentSession[] {
		return [...this._chatEntriesBySdkId.values()].map(entry => entry.chatSession);
	}

	/** Keeps SDK callbacks routable until ownership transfers to the live-session map. */
	private async _initializeAndRegisterSession(session: CopilotAgentSession, register: () => void, beforeRegistration?: () => void | Promise<void>, token = CancellationToken.None): Promise<void> {
		const extensionRevision = this._extensionPreferenceRevision;
		if (this._isShuttingDown || token.isCancellationRequested) {
			session.dispose();
			throw new CancellationError();
		}
		const extensionLaunchAdmission = await this._acquireProjectExtensionLaunchAdmission(session);
		if (this._isShuttingDown || token.isCancellationRequested) {
			extensionLaunchAdmission.dispose();
			session.dispose();
			throw new CancellationError();
		}
		session.setExtensionLaunchAdmission(extensionLaunchAdmission);
		this._sessionsPendingRegistration.add(session);
		this._appliedExtensionRevisions.set(session, extensionRevision);
		this._copilotChatDiscovery.ignoreSession(session.sessionId);
		// Managed plugins often finish preparing while the session is created, before its entry subscribes.
		let runtimePluginsChangedBeforeRegistration = false;
		let runtimeContributionsReloadedBeforeRegistration = false;
		const runtimePluginsListener = combinedDisposable(
			session.onDidChangeRuntimePlugins(() => { runtimePluginsChangedBeforeRegistration = true; }),
			session.onDidReloadRuntimeContributions(() => { runtimeContributionsReloadedBeforeRegistration = true; }),
		);
		// Live-session reconciliation skips a session until it registers, so it catches up with any trust change itself.
		let reconciledTrustState = extensionLaunchAdmission.trustState;
		try {
			await session.initializeSession(token);
			const changeDuringInitialization = this._projectExtensionLaunchPolicy.trustChangeSince(reconciledTrustState);
			if (session.canvasRuntimeEnabled && changeDuringInitialization) {
				reconciledTrustState = this._projectExtensionLaunchPolicy.trustState;
				const reconciliation = await this._projectExtensionLaunchPolicy.reconciliationFor(changeDuringInitialization);
				try {
					await session.reconcileProjectExtensionsAfterTrustChange(reconciliation);
				} catch (error) {
					// It throws only when a revocation fails: an extension that may run without trust fails the session. Its caller
					// then disposes it, which disconnects the runtime only on a best-effort basis, so it is destroyed here.
					if (error instanceof CopilotProjectExtensionRevocationError) {
						session.markProjectExtensionRevocationRequiresRestart();
						await this._destroyLiveSession(session, true);
					}
					throw error;
				}
			}
			await beforeRegistration?.();
			if (session.hasPendingConnectorRefresh) {
				await session.refreshConnectors();
			}
			await session.revalidateTelemetryBeforeRegistration?.();
			try {
				await this._catchUpExtensions(session);
			} catch (error) {
				if (isCancellationError(error) || error instanceof CopilotExtensionReconcileTargetUnavailableError || this._isShuttingDown) {
					throw error;
				}
				this._logService.warn(`[Copilot:${session.sessionId}] Registering session with unconfirmed canvas extension changes`, error);
			}
			if (!this._sessionsPendingRegistration.deleteAndLeak(session)) {
				throw new CancellationError();
			}
			runtimePluginsListener.dispose();
			register();
			const changeBeforeRegistration = this._projectExtensionLaunchPolicy.trustChangeSince(reconciledTrustState);
			if (session.canvasRuntimeEnabled && changeBeforeRegistration) {
				try {
					await session.reconcileProjectExtensionsAfterTrustChange(await this._projectExtensionLaunchPolicy.reconciliationFor(changeBeforeRegistration));
				} catch (error) {
					this._logService.error(`[Copilot:${session.sessionId}] Failed to reconcile project extensions after registration`, error);
					if (error instanceof CopilotProjectExtensionRevocationError) {
						// The caller is about to use this session, and a session it just created has no restart reason to check.
						// Initialization already holds the chat's queue, so it destroys the session directly.
						session.markProjectExtensionRevocationRequiresRestart();
						await this._destroyLiveSession(session, true);
						throw error;
					}
				}
			}
			if (!this._isExtensionEnablementCurrent(session)) {
				session.publishCanvases();
			}
			this._scheduleExtensionCatchUp(session);
		} finally {
			runtimePluginsListener.dispose();
			this._sessionsPendingRegistration.deleteAndLeak(session);
		}
		const entry = this._chatEntriesBySdkId.get(session.sessionId);
		if (entry?.chatSession === session) {
			this._schedulePluginAutoUpdate(session);
			if (runtimePluginsChangedBeforeRegistration) {
				entry.refreshRuntimePlugins();
			} else if (isAgentChatDefaultChat({ resource: session.resourceUri, owner: session.ownerRef })) {
				this._activeClients.get(session.ownerSessionUri)?.pluginController.publishWhenSettled(true);
			} else if (runtimeContributionsReloadedBeforeRegistration) {
				entry.reloadRuntimeContributions();
			}
		}
	}

	protected _resumeSession(sessionId: string, chatChannelUri: URI, workspaceless: boolean | undefined, workingDirectories?: readonly URI[], stageRecorder?: IAgentProviderSendStageRecorder, token = CancellationToken.None, surface?: CopilotChatSurface): Promise<CopilotAgentSession> {
		const current = this._chatBackings.get(chatChannelUri.toString());
		this._chatBackings.set(chatChannelUri.toString(), { ...current, sdkSessionId: sessionId });
		const lifetime = this._getOrCreateSessionLifetime(sessionId);
		if (!lifetime) {
			return Promise.reject(new CancellationError());
		}
		return lifetime.resumeDefault(async () => {
			const lease = await lifetime.acquire();
			if (!lease) {
				throw new CancellationError();
			}
			try {
				return await this._doResumeSession(sessionId, chatChannelUri, workspaceless, workingDirectories, stageRecorder, token, surface);
			} finally {
				lease.dispose();
			}
		});
	}

	private _doResumeSession(sessionId: string, chatChannelUri: URI, workspaceless: boolean | undefined, workingDirectories?: readonly URI[], stageRecorder?: IAgentProviderSendStageRecorder, token = CancellationToken.None, surface?: CopilotChatSurface): Promise<CopilotAgentSession> {
		const canvasHandoff = this._canvasHandoffs.get(chatChannelUri);
		const releasedContinuity = canvasHandoff ? undefined : this._claimReleasedCanvasContinuity(chatChannelUri, sessionId);
		let replacement: CopilotAgentSession | undefined;
		return this._retryRestoreAfterClientReplacement(acquireClient => this._resumeSessionOnce(sessionId, chatChannelUri, workspaceless, acquireClient, workingDirectories, stageRecorder, token, surface), chatChannelUri).then(session => {
			replacement = session;
			return session;
		}).finally(() => {
			if (canvasHandoff) {
				this._settleCanvasHandoff(chatChannelUri, canvasHandoff, replacement);
			} else if (releasedContinuity) {
				this._settleReleasedCanvasContinuity(releasedContinuity, replacement);
			}
		});
	}

	private async _resumeSessionOnce(sessionId: string, chatChannelUri: URI, workspaceless: boolean | undefined, acquireClient: () => Promise<CopilotClient>, workingDirectories?: readonly URI[], stageRecorder?: IAgentProviderSendStageRecorder, token = CancellationToken.None, surface?: CopilotChatSurface): Promise<CopilotAgentSession> {
		this._logService.info(`[Copilot:${sessionId}] _resumeSession called — session not in memory, resuming...`);
		// The chat stores in this session's database; its owner is the one the host recorded (a legacy resume no host context recorded is owned by that session).
		const sessionUri = AgentSession.uri(this.id, sessionId);
		const owner = this._chatOwners.get(chatChannelUri.toString()) ?? fixedChatOwnerRef(sessionUri);
		// Resolve the recorded workspace before selecting its shared or virtual SDK client.
		const storedMetadataPromise = this._readSessionMetadata({ storage: sessionUri, owner: owner.get() }, workspaceless ?? this._sessionSettings.get(owner.get())?.workspaceless);
		storedMetadataPromise.catch(() => { /* surfaced by the await below */ });
		stageRecorder?.mark('client');
		const stored = await storedMetadataPromise;
		const client = await (stored.workingDirectory && stored.workingDirectory.scheme !== Schemas.file
			? this._ensureClientForChat(chatChannelUri, stored.workingDirectory)
			: acquireClient());
		stageRecorder?.mark('snapshot');

		const [storedMetadata, sessionMetadata] = await Promise.all([
			storedMetadataPromise,
			client.getSessionMetadata(sessionId).catch(err => {
				this._logService.warn(`[Copilot:${sessionId}] getSessionMetadata failed`, err);
				return undefined;
			}),
		]);
		const workingDirectory = storedMetadata.workingDirectory ?? (typeof sessionMetadata?.context?.workingDirectory === 'string' ? URI.file(sessionMetadata.context.workingDirectory) : undefined);
		if (!workingDirectory) {
			throw new Error(`workingDirectory is required to resume Copilot session '${sessionId}'`);
		}
		// A workspace-less chat's working directory is a stable per-session scratch dir
		// that may have been reaped (OS temp cleanup, reboot) while the session
		// persisted. Recreate it (mkdir -p) so shell/git/scratch ops don't fail.
		// The host's per-chat decision also covers a nested chat's recorded scratch folder.
		let resolvedWorkingDirectory = workingDirectory;
		if (workspaceless || storedMetadata.workspaceless) {
			await this._ensureWorkspacelessScratchDir(workingDirectory, sessionId);
		} else {
			resolvedWorkingDirectory = await this._resolveOwnedWorkingDirectoryForResume(this._sessionSettings.get(sessionUri), sessionUri, sessionId, workingDirectory);
		}
		// The default chat anchors to its own folders, including after a
		// chat-only move (`copilot.sharedCustomizationDirectories` is kept only
		// for older builds).
		const customizationDirectory = resolvedWorkingDirectory;
		// Client tools and customizations are registered on the owning session's
		// ActiveClient, so resume must read that one: keying it by the SDK
		// session's own URI would snapshot no client tools and launch without tool search.
		// Always create it so the snapshot includes host + session-discovered
		// customizations, even when no client has registered an active-client handle yet.
		const ownerSession = owner.get();
		const isDefaultChat = isAgentChatDefaultChat({ resource: sessionUri, owner });
		const ownerAnchors = isDefaultChat ? undefined : await this._getSessionCustomizationAnchors(ownerSession, this._sessionSettings.get(ownerSession));
		const activeClient = this._getOrCreateActiveClient(ownerSession, isDefaultChat ? customizationDirectory : ownerAnchors?.directory);
		// Multi-root: re-attach the non-primary roots so discovery spans every
		// root on resume. Empty when single-root / gated off. A send-time
		// snapshot supersedes the persisted restoration seed.
		const launchWorkingDirectories = this._workingDirectoriesForResume(storedMetadata, workingDirectories) ?? storedMetadata.workingDirectories;
		const additionalDirectories = this._additionalCustomizationDirectories(launchWorkingDirectories);
		if (isDefaultChat) {
			// The published view follows the default chat's own folders.
			activeClient.pluginController.reanchor(customizationDirectory);
			activeClient.pluginController.setAdditionalDirectories(additionalDirectories);
		} else if (ownerAnchors?.applyAdditional) {
			activeClient.pluginController.setAdditionalDirectories(ownerAnchors.additionalDirectories);
		}
		// The chat's own anchor set (the published view's), held until its entry holds it.
		const anchor = await this._acquireChatCustomizationAnchor(activeClient, customizationDirectory, additionalDirectories, storedMetadata.workspaceless === true);
		try {
			// Prefer chat-scoped membership when this SDK session is already bound to a chat.
			const snapshot = await activeClient.snapshot(this._findBoundSessionChatUri(sessionId)?.toString(), anchor?.object, storedMetadata.agent?.uri);

			const disabledRootMcpServers = await this._disabledRootMcpServers(owner.get(), snapshot);
			const shellManager = resolvedWorkingDirectory.scheme === Schemas.file ? this._instantiationService.createInstance(ShellManager, owner.get(), this._findBoundSessionChatUri(sessionId) ?? sessionUri, sessionUri, resolvedWorkingDirectory) : undefined;
			const resolvedAgent = storedMetadata.agent ? this._resolveAgentSelection(snapshot, storedMetadata.agent, true) : undefined;
			const resolvedAgentName = resolvedAgent?.name;
			if (storedMetadata.agent && !resolvedAgentName) {
				this._logService.info(`[Copilot:${sessionId}] Stored custom agent is not available in the current plugin snapshot; resuming without a custom agent`);
			}
			const launchPlan: CopilotSessionLaunchPlan = {
				kind: 'resume',
				client,
				extensionSdkPath: this._extensionSdkPathByClient.get(client),
				sessionId,
				workingDirectory: resolvedWorkingDirectory,
				additionalDirectories,
				resolvedAgentName,
				snapshot,
				disabledRootMcpServers,
				activeClientToolSet: activeClient.toolSet,
				shellManager,
				...this._getSessionCredentials(chatChannelUri),
				workspaceless: storedMetadata.workspaceless,
				stageRecorder,
				...surface,
				...(this._chatsKeepingRestoredPermissionMode.has(chatChannelUri.toString()) ? { keepsRestoredPermissionMode: true } : {}),
				fallback: {
					model: storedMetadata.model,
					longContextWindow: this._longContextWindowFor(storedMetadata.model?.id),
					freeLongContext: this._isFreeLongContext(storedMetadata.model?.id),
				},
			};

			const agentSession = this._createAgentSession(launchPlan, customizationDirectory, activeClient, { owner, chatChannelUri, resource: sessionUri });
			try {
				await this._initializeAndRegisterSession(agentSession, () => {
					this._registerInitializedSession(sessionId, agentSession, activeClient, launchPlan.client);
				}, async () => {
					stageRecorder?.mark('persist');
					await this._storeSessionMetadata({ storage: sessionUri, owner: owner.get() }, undefined, undefined, launchWorkingDirectories, undefined, undefined);
					if (resolvedAgent && storedMetadata.agent && !isEqual(URI.parse(resolvedAgent.agent.uri), URI.parse(storedMetadata.agent.uri))) {
						await this._storeSessionAgentMetadata(sessionUri, resolvedAgent.agent);
					}
				}, token);
			} catch (err) {
				agentSession.dispose();
				throw err;
			}

			return agentSession;
		} finally {
			anchor?.dispose();
		}
	}

	private _workingDirectoriesForResume(
		storedMetadata: { readonly workingDirectory?: URI; readonly workingDirectories?: readonly URI[]; readonly workspaceless?: boolean },
		workingDirectories: readonly URI[] | undefined,
	): readonly URI[] | undefined {
		// A live Quick Chat CWD change updates provider metadata before the AHP
		// session model is converted. Preserve that provider-owned directory
		// across refreshes instead of accepting the model's stale scratch root.
		if (storedMetadata.workspaceless && storedMetadata.workingDirectory) {
			return [
				storedMetadata.workingDirectory,
				...(storedMetadata.workingDirectories?.slice(1) ?? []),
			];
		}
		return workingDirectories;
	}

	// ---- session metadata persistence --------------------------------------

	private static readonly _META_MODEL = 'copilot.model';
	private static readonly _META_AGENT = 'copilot.agent';
	private static readonly _META_CWD = 'copilot.workingDirectory';
	/** Persisted ordered working-directory set (JSON array of URI strings; index 0 = primary). */
	private static readonly _META_CWDS = 'copilot.workingDirectories';
	private static readonly _META_CUSTOMIZATION_DIRECTORY = 'copilot.customizationDirectory';
	/** Shared discovery roots retained when only the main chat changes workspace. */
	private static readonly _META_SHARED_CUSTOMIZATION_DIRECTORIES = 'copilot.sharedCustomizationDirectories';
	private static readonly _META_PROJECT_RESOLVED = 'copilot.project.resolved';
	private static readonly _META_PROJECT_URI = 'copilot.project.uri';
	private static readonly _META_PROJECT_DISPLAY_NAME = 'copilot.project.displayName';
	/** Legacy persisted catalog of concrete chat backings, keyed by chatId. */
	private static readonly _META_CHATS = 'copilot.chats';

	/** Reads the legacy `copilot.chats` migration codec retained for pre-providerData sessions. */
	private async _readLegacyChatBackings(session: URI): Promise<Map<string, IPersistedChat>> {
		const ref = await this._sessionDataService.tryOpenDatabase(session);
		if (!ref) {
			return new Map();
		}
		try {
			const raw = await ref.object.getMetadata(CopilotAgent._META_CHATS);
			if (!raw) {
				return new Map();
			}
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			const result = new Map<string, IPersistedChat>();
			for (const [chatId, value] of Object.entries(parsed)) {
				// The metadata blob is client-influenced and may be corrupted or
				// tampered: drop entries that don't carry a usable SDK session id
				// rather than letting an invalid id reach `client.deleteSession`.
				if (!value || typeof value !== 'object') {
					continue;
				}
				const { sdkSessionId, model } = value as { sdkSessionId?: unknown; model?: unknown };
				if (typeof sdkSessionId !== 'string' || !sdkSessionId) {
					continue;
				}
				result.set(chatId, { sdkSessionId, ...(model ? { model: model as ModelSelection } : {}) });
			}
			return result;
		} catch (err) {
			this._logService.warn(`[Copilot] Failed to read persisted chats for ${session.toString()}: ${err instanceof Error ? err.message : String(err)}`);
			return new Map();
		} finally {
			ref.dispose();
		}
	}


	/** Persists supplied metadata in one transaction, leaving omitted fields unchanged. */
	private async _storeSessionMetadata(scope: ICopilotMetadataScope, model: ModelSelection | undefined, workingDirectory: URI | undefined, workingDirectories: readonly URI[] | undefined, customizationDirectory: URI | undefined, project: IAgentSessionProjectInfo | undefined, projectResolved = project !== undefined, configValues?: Record<string, unknown>, archived?: boolean, ehcliAdopted?: boolean, lastMigratedTurnId?: string): Promise<void> {
		const metadata: Record<string, string> = {};
		if (model) {
			metadata[CopilotAgent._META_MODEL] = this._serializeModelSelection(model);
		}
		// Archiving is user-curated state; losing it on adoption would resurface
		// everything the user filed away in the extension host list.
		if (archived) {
			metadata[AH_META_IS_ARCHIVED_DB_KEY] = 'true';
		}
		// The adoption markers are the adopted (default) chat's own data: the store does not own them, so they
		// reach the session database in the same batch as the other keys it does not own, as on main.
		// Outlives the transient `ehcliAdoptable` summary marker so the session
		// keeps being listed like the legacy session it was migrated from.
		if (ehcliAdopted) {
			metadata[AH_META_EHCLI_ADOPTED_DB_KEY] = 'true';
		}
		// The migration boundary: the last turn that existed at adoption. Lets the
		// chat editor substitute the session-wide changeset only for that turn (a
		// migrated turn has no per-turn checkpoint) and never a post-adoption one.
		if (lastMigratedTurnId) {
			metadata[AH_META_EHCLI_LAST_TURN_DB_KEY] = lastMigratedTurnId;
		}
		if (workingDirectory) {
			metadata[CopilotAgent._META_CWD] = workingDirectory.toString();
		}
		// Persist the ordered set alongside the legacy single cwd so a
		// multi-root session restores every directory on reload. Reads prefer
		// this key; `_META_CWD` remains the fallback for sessions persisted
		// before this key existed. Written together with `_META_CWD` from the
		// same source so index 0 stays consistent across both keys.
		if (workingDirectories) {
			metadata[CopilotAgent._META_CWDS] = JSON.stringify(workingDirectories.map(d => d.toString()));
		}
		if (customizationDirectory) {
			metadata[CopilotAgent._META_CUSTOMIZATION_DIRECTORY] = customizationDirectory.toString();
		}
		if (projectResolved) {
			metadata[CopilotAgent._META_PROJECT_RESOLVED] = 'true';
		}
		if (project) {
			metadata[CopilotAgent._META_PROJECT_URI] = project.uri.toString();
			metadata[CopilotAgent._META_PROJECT_DISPLAY_NAME] = project.displayName;
		}
		// Persisted the same way `AgentService._persistConfigValues` writes them,
		// so restore's config resolution overlays them (used by adopt to force
		// folder isolation) — folded into this write to avoid a second DB open.
		if (configValues) {
			metadata.configValues = JSON.stringify(configValues);
		}
		if (Object.keys(metadata).length === 0) {
			return;
		}
		if (!isSessionStateScope(scope)) {
			// A chat not stored as its owner: these are the chat's own data, kept in the database at its storage, never session state.
			const dbRef = this._sessionDataService.openDatabase(scope.storage);
			try {
				await dbRef.object.setMetadataValues(metadata);
			} finally {
				dbRef.dispose();
			}
			return;
		}
		await this._sessionStateStore.writeMetadata(scope.storage, scope.storage, metadata, SessionStateMirrorFlush.Immediate);
	}

	private async _readWorkingDirectoryMetadata(scope: ICopilotMetadataScope): Promise<{
		workingDirectory?: URI;
		workingDirectories?: readonly URI[];
		customizationDirectory?: URI;
		snapshot: IWorkingDirectoryMetadataSnapshot;
	}> {
		const dbRef = await this._openMetadata(scope);
		if (!dbRef) {
			return {
				snapshot: {
					workingDirectory: undefined,
					workingDirectories: undefined,
					customizationDirectory: undefined,
				},
			};
		}
		try {
			const metadata = await dbRef.reader.getMetadataObject({
				[CopilotAgent._META_CWD]: true,
				[CopilotAgent._META_CWDS]: true,
				[CopilotAgent._META_CUSTOMIZATION_DIRECTORY]: true,
				[CopilotAgent._META_SHARED_CUSTOMIZATION_DIRECTORIES]: true,
				[CopilotAgent._META_PROJECT_URI]: true,
				[CopilotAgent._META_PROJECT_DISPLAY_NAME]: true,
				[CopilotAgent._META_PROJECT_RESOLVED]: true,
			});
			const workingDirectory = metadata[CopilotAgent._META_CWD];
			const customizationDirectory = metadata[CopilotAgent._META_CUSTOMIZATION_DIRECTORY];
			return {
				workingDirectory: workingDirectory ? URI.parse(workingDirectory) : undefined,
				workingDirectories: this._parseWorkingDirectories(metadata[CopilotAgent._META_CWDS], undefined),
				customizationDirectory: customizationDirectory ? URI.parse(customizationDirectory) : undefined,
				snapshot: {
					workingDirectory,
					workingDirectories: metadata[CopilotAgent._META_CWDS],
					customizationDirectory,
					sharedCustomizationDirectories: metadata[CopilotAgent._META_SHARED_CUSTOMIZATION_DIRECTORIES],
					projectUri: metadata[CopilotAgent._META_PROJECT_URI],
					projectDisplayName: metadata[CopilotAgent._META_PROJECT_DISPLAY_NAME],
					projectResolved: metadata[CopilotAgent._META_PROJECT_RESOLVED],
				},
			};
		} finally {
			dbRef.dispose();
		}
	}

	private async _storeWorkingDirectoryMetadataSnapshot(scope: ICopilotMetadataScope, metadata: IWorkingDirectoryMetadataSnapshot): Promise<void> {
		const values = {
			[CopilotAgent._META_CWD]: metadata.workingDirectory ?? '',
			[CopilotAgent._META_CWDS]: metadata.workingDirectories ?? '',
			[CopilotAgent._META_CUSTOMIZATION_DIRECTORY]: metadata.customizationDirectory ?? '',
			[CopilotAgent._META_SHARED_CUSTOMIZATION_DIRECTORIES]: metadata.sharedCustomizationDirectories ?? '',
			[CopilotAgent._META_PROJECT_URI]: metadata.projectUri ?? '',
			[CopilotAgent._META_PROJECT_DISPLAY_NAME]: metadata.projectDisplayName ?? '',
			[CopilotAgent._META_PROJECT_RESOLVED]: metadata.projectResolved ?? '',
		};
		if (isSessionStateScope(scope)) {
			// The customization directories and project are session state: central first, then the session database mirror.
			await this._sessionStateStore.writeMetadata(scope.storage, scope.storage, values, SessionStateMirrorFlush.Immediate);
			return;
		}
		// A chat's own database, at its storage.
		const dbRef = this._sessionDataService.openDatabase(scope.storage);
		try {
			await dbRef.object.setMetadataValues(values);
		} finally {
			dbRef.dispose();
		}
	}

	/**
	 * Opens a scope's metadata for reading: a session's through its session state, never importing it (the
	 * keys the store owns come from central state); a chat's own database at its storage otherwise.
	 */
	private async _openMetadata(scope: ICopilotMetadataScope): Promise<{ readonly reader: Pick<ISessionDatabase, 'getMetadataObject'>; dispose(): void } | undefined> {
		if (!isSessionStateScope(scope)) {
			const ref = await this._sessionDataService.tryOpenDatabase(scope.storage);
			return ref && { reader: ref.object, dispose: () => ref.dispose() };
		}
		const reader = await this._sessionStateStore.openMetadataWithoutImport(scope.storage);
		return reader && { reader, dispose: () => { } };
	}

	/**
	 * Parses the persisted ordered working-directory set. Prefers the JSON
	 * `_META_CWDS` array when present and valid, otherwise falls back to the
	 * single legacy `_META_CWD` value. A malformed blob (the metadata store is
	 * client-influenced and may be corrupt) is ignored in favour of the legacy
	 * fallback so it can never reject the caller.
	 */
	private _parseWorkingDirectories(rawSet: string | undefined, fallback: URI | undefined): readonly URI[] | undefined {
		if (rawSet) {
			try {
				const parsed = JSON.parse(rawSet);
				if (Array.isArray(parsed)) {
					const dirs = parsed.filter((d): d is string => typeof d === 'string' && d.length > 0).map(d => URI.parse(d));
					if (dirs.length > 0) {
						return dirs;
					}
				}
			} catch {
				// Malformed metadata blob: fall through to the legacy fallback.
			}
		}
		return fallback ? [fallback] : undefined;
	}

	/** Reads only the persisted primary working directory; cheaper than {@link _readSessionMetadata} for per-operation staleness checks. */
	private async _readStoredWorkingDirectory(session: URI): Promise<URI | undefined> {
		const ref = await this._sessionDataService.tryOpenDatabase(session);
		if (!ref) {
			return undefined;
		}
		try {
			const workingDirectory = await ref.object.getMetadata(CopilotAgent._META_CWD);
			return workingDirectory ? URI.parse(workingDirectory) : undefined;
		} finally {
			ref.dispose();
		}
	}

	/** Reads chat metadata, preferring the host's workspaceless state over legacy provider storage. */
	private async _readSessionMetadata(scope: ICopilotMetadataScope, hostWorkspaceless: boolean | undefined): Promise<{ model?: ModelSelection; agent?: AgentSelection; workingDirectory?: URI; workingDirectories?: readonly URI[]; customizationDirectory?: URI; workspaceless?: boolean }> {
		// The host's per-chat decision when it says workspace-less (fail closed); otherwise the stored marker decides.
		const workspaceless = hostWorkspaceless;
		const ref = await this._openMetadata(scope);
		if (!ref) {
			return { workspaceless };
		}
		try {
			const m = await ref.reader.getMetadataObject({
				[CopilotAgent._META_MODEL]: true,
				[CopilotAgent._META_AGENT]: true,
				[CopilotAgent._META_CWD]: true,
				[CopilotAgent._META_CWDS]: true,
				[CopilotAgent._META_CUSTOMIZATION_DIRECTORY]: true,
				[AH_META_WORKSPACELESS_DB_KEY]: true,
			});
			const cwd = m[CopilotAgent._META_CWD];
			const customizationDirectory = m[CopilotAgent._META_CUSTOMIZATION_DIRECTORY];
			const workingDirectory = cwd ? URI.parse(cwd) : undefined;
			return {
				model: this._parseModelSelection(m[CopilotAgent._META_MODEL]),
				agent: this._parseAgentSelection(m[CopilotAgent._META_AGENT]),
				workingDirectory,
				workingDirectories: this._parseWorkingDirectories(m[CopilotAgent._META_CWDS], workingDirectory),
				customizationDirectory: customizationDirectory ? URI.parse(customizationDirectory) : undefined,
				workspaceless: workspaceless ?? m[AH_META_WORKSPACELESS_DB_KEY] === 'true',
			};
		} finally {
			ref.dispose();
		}
	}

	private async _readStoredSessionMetadata(scope: ICopilotMetadataScope): Promise<{ model?: ModelSelection; agent?: AgentSelection; workingDirectory?: URI; workingDirectories?: readonly URI[]; customizationDirectory?: URI; project?: IAgentSessionProjectInfo; resolved: boolean; workspaceless?: boolean } | undefined> {
		const ref = await this._openMetadata(scope);
		if (!ref) {
			return undefined;
		}
		try {
			const m = await ref.reader.getMetadataObject({
				[CopilotAgent._META_MODEL]: true,
				[CopilotAgent._META_AGENT]: true,
				[CopilotAgent._META_CWD]: true,
				[CopilotAgent._META_CWDS]: true,
				[CopilotAgent._META_CUSTOMIZATION_DIRECTORY]: true,
				[CopilotAgent._META_PROJECT_RESOLVED]: true,
				[CopilotAgent._META_PROJECT_URI]: true,
				[CopilotAgent._META_PROJECT_DISPLAY_NAME]: true,
				[AH_META_WORKSPACELESS_DB_KEY]: true,
			});
			const cwd = m[CopilotAgent._META_CWD];
			const customizationDirectory = m[CopilotAgent._META_CUSTOMIZATION_DIRECTORY];
			const resolved = m[CopilotAgent._META_PROJECT_RESOLVED];
			const uri = m[CopilotAgent._META_PROJECT_URI];
			const displayName = m[CopilotAgent._META_PROJECT_DISPLAY_NAME];
			const workspaceless = m[AH_META_WORKSPACELESS_DB_KEY];
			if ([m[CopilotAgent._META_MODEL], m[CopilotAgent._META_AGENT], cwd, m[CopilotAgent._META_CWDS], customizationDirectory, resolved, uri, displayName, workspaceless].every(value => value === undefined)) {
				return { resolved: false };
			}
			const workingDirectory = cwd ? URI.parse(cwd) : undefined;
			const project = uri && displayName ? { uri: URI.parse(uri), displayName } : undefined;
			return {
				model: this._parseModelSelection(m[CopilotAgent._META_MODEL]),
				agent: this._parseAgentSelection(m[CopilotAgent._META_AGENT]),
				workingDirectory,
				workingDirectories: this._parseWorkingDirectories(m[CopilotAgent._META_CWDS], workingDirectory),
				customizationDirectory: customizationDirectory ? URI.parse(customizationDirectory) : undefined,
				project,
				resolved: resolved === 'true' || project !== undefined,
				workspaceless: workspaceless === undefined ? undefined : workspaceless === 'true',
			};
		} finally {
			ref.dispose();
		}
	}

	/**
	 * Persists (or clears) the selected custom agent for a session. Writing
	 * `undefined` clears the stored selection by writing an empty string,
	 * which later cold reads treat as "no custom agent" because
	 * `_parseAgentSelection` short-circuits on falsy metadata values.
	 */
	private async _storeSessionAgentMetadata(session: URI, agent: AgentSelection | undefined): Promise<void> {
		const dbRef = this._sessionDataService.openDatabase(session);
		try {
			// Writing an empty string is treated as "no selection" by
			// `_parseAgentSelection` (it short-circuits on a falsy raw value),
			// so this is the clear path while `setMetadata` lacks a delete.
			await dbRef.object.setMetadata(CopilotAgent._META_AGENT, agent ? this._serializeAgentSelection(agent) : '');
		} finally {
			dbRef.dispose();
		}
	}

	private async _storeSessionProjectResolution(scope: ICopilotMetadataScope, project: IAgentSessionProjectInfo | undefined): Promise<void> {
		await this._storeSessionMetadata(scope, undefined, undefined, undefined, undefined, project, true);
	}

	/**
	 * Git resolution runs in the session's working directory, so a legacy session
	 * whose worktree checkout was deleted falls back to the remote (e.g.
	 * `https://github.com/owner/repo`). That is not a location on disk, so the
	 * session could never be matched to the repository folder a window has open.
	 * The extension host recorded the local repository root — prefer it.
	 */
	private async _localProject(project: IAgentSessionProjectInfo | undefined, adoptableSessionId: string | undefined): Promise<IAgentSessionProjectInfo | undefined> {
		if (project?.uri.scheme === Schemas.file || adoptableSessionId === undefined) {
			return project;
		}
		const repositoryPath = extensionHostCliRepositoryPath(await this._readExtensionHostCliMarker(adoptableSessionId));
		if (!repositoryPath) {
			return project;
		}
		const uri = URI.file(repositoryPath);
		return { uri, displayName: resourceBasename(uri) || project?.displayName || uri.toString() };
	}

	private _resolveSessionProject(context: ICopilotSessionContext | undefined, limiter: Limiter<IAgentSessionProjectInfo | undefined>, projectByContext: Map<string, Promise<IAgentSessionProjectInfo | undefined>>): Promise<IAgentSessionProjectInfo | undefined> {
		const key = this._projectContextKey(context);
		if (!key) {
			return Promise.resolve(undefined);
		}

		let project = projectByContext.get(key);
		if (!project) {
			project = limiter.queue(() => projectFromCopilotContext(context, this._gitService));
			projectByContext.set(key, project);
		}
		return project;
	}

	private _projectContextKey(context: ICopilotSessionContext | undefined): string | undefined {
		if (context?.cwd) {
			return `cwd:${context.cwd}`;
		}
		if (context?.gitRoot) {
			return `gitRoot:${context.gitRoot}`;
		}
		if (context?.repository) {
			return `repository:${context.repository}`;
		}
		return undefined;
	}

	override dispose(): void {
		this._pendingModelSelections.clear();
		for (const ac of this._activeClients.values()) {
			ac.dispose();
		}
		this._activeClients.clear();
		this.shutdown().catch(err => {
			this._logService.warn('[Copilot] Shutdown failed during dispose', err);
		}).finally(() => super.dispose());
	}
}

interface IResolvedCustomization {
	readonly customization: PluginCustomization;
	readonly pluginDir?: URI;
	readonly plugin?: IParsedPlugin;
	/**
	 * The original client-published input. Retained so a later
	 * {@link SessionPluginController.retryFailedClientSyncIfNeeded} can
	 * re-issue the sync without needing the caller to re-supply it (in
	 * particular, the opaque `nonce` is preserved).
	 */
	readonly input?: ClientPluginCustomization;
}

export const REFRESH_DEBOUNCE_MS = 100;

/**
 * A per-working-directory bundle of customizations the agent host
 * discovered itself from disk (workspace + user-home conventions).
 *
 * Owns a {@link SessionCustomizationDiscovery} and watches discovered
 * customization locations for changes.
 *
 * Refreshes itself when the discovery fires `onDidChange`. The owning
 * {@link PluginController} is notified via the supplied `onDidRefresh`
 * callback so it can re-fire its own change event and (indirectly) cause
 * sessions to pick up the new bundle through the existing
 * `isOutdated` snapshot path.
 */
class SessionDiscoveredEntry extends Disposable {


	private readonly _discovery: SessionCustomizationDiscovery;
	private readonly _refreshDelayer = this._register(new Delayer<void>(REFRESH_DEBOUNCE_MS));
	private _refreshPromise: CancelablePromise<void> | null = null;
	private _pendingRefreshNotify = false;

	private _customizations: readonly SessionDiscoveredCustomization[] = [];
	private _settled: Promise<void>;
	private _pendingRefreshes = 0;

	constructor(
		workingDirectories: readonly URI[],
		userHome: URI,
		private readonly _getClient: () => Promise<CopilotClient>,
		private readonly _sessionPlugins: SessionPluginInventory,
		private readonly _onDidRefresh: () => void,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._discovery = this._register(instantiationService.createInstance(SessionCustomizationDiscovery, workingDirectories, userHome, URI.file));
		this._settled = this._queueRefresh(false, 0);
		this._register(this._discovery.onDidChange(() => {
			this._settled = this._queueRefresh(true);
		}));
	}

	override dispose(): void {
		this._refreshPromise?.cancel();
		this._refreshPromise = null;
		super.dispose();
	}

	/** Waits for discovery to finish, including scans that supersede the current one. */
	async whenSettled(): Promise<void> {
		let settled: Promise<void>;
		do {
			settled = this._settled;
			await settled;
		} while (settled !== this._settled);
	}

	/** Re-runs discovery for changes no watched file reports, such as plugins the runtime installed. */
	refresh(): Promise<void> {
		this._settled = this._queueRefresh(true, 0);
		return this.whenSettled();
	}

	/** Whether no discovery refresh is queued or running. */
	get isSettled(): boolean {
		return this._pendingRefreshes === 0;
	}

	currentCustomizations(): readonly SessionDiscoveredCustomization[] {
		return this._customizations;
	}

	private _queueRefresh(notify: boolean, delay = REFRESH_DEBOUNCE_MS): Promise<void> {
		this._refreshPromise?.cancel();
		this._refreshPromise = null;
		this._pendingRefreshNotify = this._pendingRefreshNotify || notify;

		this._pendingRefreshes++;
		const settled = this._refreshDelayer.trigger(() => {
			const shouldNotify = this._pendingRefreshNotify;
			this._pendingRefreshNotify = false;
			const refreshPromise = this._refreshPromise = createCancelablePromise(async token => {
				const didRefresh = await this._refresh(token);
				if (didRefresh && shouldNotify) {
					this._onDidRefresh();
				}
			});

			return refreshPromise.then(() => {
				if (this._refreshPromise === refreshPromise) {
					this._refreshPromise = null;
				}
			}, err => {
				if (this._refreshPromise === refreshPromise) {
					this._refreshPromise = null;
				}
				if (err instanceof CancellationError) {
					return;
				}
				throw err;
			});
		}, delay).catch(err => {
			// The delayer rejects a pending trigger with `CancellationError` when
			// cancelled or disposed (session teardown). Swallow it so the stored
			// `_settled` promise never surfaces an unhandled rejection.
			if (err instanceof CancellationError) {
				return;
			}
			throw err;
		});
		const done = () => { this._pendingRefreshes--; };
		settled.then(done, done);
		return settled;
	}

	private async _refresh(token: CancellationToken): Promise<boolean> {
		try {
			const customizations = await this._discovery.discover(await this._getClient(), token, this._sessionPlugins);
			if (token.isCancellationRequested) {
				return false;
			}

			if (equals(this._customizations, customizations)) {
				return false;
			}

			this._customizations = customizations;
			return true;
		} catch (err) {
			if (token.isCancellationRequested) {
				return false;
			}
			this._logService.warn(`[Copilot:SessionDiscoveredEntry] Discovery/bundle failed: ${err instanceof Error ? err.message : String(err)}`);
			const hadState = this._customizations.length > 0;
			this._customizations = [];
			return hadState;
		}
	}
}


/**
 * Collects resources that need an explicit SDK handoff rather than automatic session discovery.
 * Additional-root instructions are not loaded automatically (github/copilot-agent-runtime#28228).
 */
export function mapDiscoveredCustomizations(customizations: readonly DirectoryCustomization[], primaryDirectory: URI | undefined, additionalDirectories: readonly URI[]): Pick<ICopilotAppliedCustomizations, 'discoveredAgents' | 'additionalRootInstructions'> {
	const discoveredAgents: IParsedAgent[] = [];
	const additionalRootInstructions: IParsedRule[] = [];

	for (const directory of customizations) {
		for (const child of directory.children ?? []) {
			if (child.type === CustomizationType.Agent) {
				discoveredAgents.push({
					uri: URI.parse(child.uri),
					name: child.name,
					description: child.description,
					customization: child,
				});
				continue;
			}

			if (child.type === CustomizationType.Rule && !(child.alwaysApply && /\.md$/i.test(child.name))) {
				const uri = URI.parse(child.uri);
				const roots = primaryDirectory ? [primaryDirectory, ...additionalDirectories] : additionalDirectories;
				const root = roots.filter(root => extUriBiasedIgnorePathCase.isEqualOrParent(uri, root)).sort((a, b) => b.path.length - a.path.length)[0];
				if (!root || extUriBiasedIgnorePathCase.isEqual(root, primaryDirectory)) {
					continue;
				}
				additionalRootInstructions.push({
					uri,
					name: child.name,
					description: child.description,
					customization: child,
				});
			}
		}
	}

	return {
		discoveredAgents,
		additionalRootInstructions,
	};
}

/**
 * Process-wide plugin state shared across all sessions.
 *
 * Owns:
 *  - host-configured customizations (read from root config, watched, parsed)
 *  - the {@link IAgentPluginManager} that materializes plugin source URIs
 *    into a nonce-deduped on-disk cache (one shared directory for all
 *    sessions and clients)
 *  - parsing + resolution helpers used by both host- and client-side
 *    customizations
 *
 * Per-session state (client-published customizations, and the on-disk
 * customization discovery of each anchor set its chats use) lives on
 * {@link SessionPluginController}, one per session. Each session controller holds
 * a reference back to this shared controller for the resolve/sync
 * helpers it needs.
 */
class PluginController extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	/** Fires when host customizations change. Session controllers forward this. */
	readonly onDidChange = this._onDidChange.event;

	private _hostCustomizations: readonly IResolvedCustomization[] = [];
	private _hostSync: Promise<readonly IResolvedCustomization[]> = Promise.resolve([]);
	private _hostRevision = 0;
	private _lastAppliedRefs: readonly Customization[] = [];
	private _runtimePluginContentRevision = generateUuid();

	get runtimePluginContentRevision(): string {
		return this._runtimePluginContentRevision;
	}

	invalidateRuntimePluginContents(): void {
		this._runtimePluginContentRevision = generateUuid();
	}

	constructor(
		private readonly _getClient: () => Promise<CopilotClient>,
		@IAgentPluginManager public readonly pluginManager: IAgentPluginManager,
		@ILogService private readonly _logService: ILogService,
		@IFileService private readonly _fileService: IFileService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
	) {
		super();

		// Seed from current root config and subscribe to future changes.
		this._applyHostCustomizations();
		this._register(this._configurationService.onDidRootConfigChange(() => {
			this._applyHostCustomizations();
		}));
	}

	public getConfiguredHostCustomizations(): readonly Customization[] {
		return this._hostCustomizations.map(item => item.customization);
	}

	public get configurationService(): IAgentConfigurationService {
		return this._configurationService;
	}

	/**
	 * Snapshot the resolved host customizations (loading or loaded). Used by
	 * {@link SessionPluginController} to compose its per-session view.
	 */
	public hostCustomizations(): readonly IResolvedCustomization[] {
		return this._hostCustomizations;
	}

	/** In-flight host sync; awaited by `getCustomizationsSettled` consumers. */
	public hostSync(): Promise<readonly IResolvedCustomization[]> {
		return this._hostSync;
	}

	public getUserHome(): URI {
		return this._environmentService.userHome;
	}

	public async getClient(): Promise<CopilotClient> {
		return this._getClient();
	}

	/** Creates a per-session controller that reads host-customization and runtime MCP state lazily. */
	public createSessionController(session: URI, directory: URI | undefined, hostCustomizations: () => readonly Customization[], topLevelMcpServers: () => ITopLevelMcpServers, isDefaultChatWorkspaceless: () => boolean, installedPlugins: () => Promise<readonly IAgentPluginInstallation[]>, sessionPlugins: SessionPluginInventory): SessionPluginController {
		return this._instantiationService.createInstance(SessionPluginController, this, session, directory, hostCustomizations, topLevelMcpServers, isDefaultChatWorkspaceless, installedPlugins, sessionPlugins);
	}

	/**
	 * Reads the current host customizations from the root config and
	 * resolves them. Skips the update when the configured refs have not
	 * changed since the last application.
	 */
	private _applyHostCustomizations(): void {
		const entries = this._configurationService.getRootValue(agentHostCustomizationConfigSchema, AgentHostConfigKey.Customizations) ?? [];
		const customizations = entries.map(toContainerCustomization);
		if (equals(customizations, this._lastAppliedRefs)) {
			return;
		}
		this._lastAppliedRefs = customizations;

		const revision = ++this._hostRevision;
		this._hostCustomizations = customizations.map(customization => ({
			customization: {
				...customization,
				load: { kind: CustomizationLoadStatus.Loading },
			},
		}));
		this._onDidChange.fire();
		this._hostSync = Promise.all(customizations.map(customization => this.resolveConfiguredCustomization(customization))).then(resolved => {
			if (revision === this._hostRevision) {
				this._hostCustomizations = resolved;
			}
			return resolved;
		}).finally(() => {
			if (revision === this._hostRevision) {
				this._onDidChange.fire();
			}
		});
	}

	public async resolveConfiguredCustomization(customization: PluginCustomization): Promise<IResolvedCustomization> {
		const pluginDir = URI.parse(customization.uri);
		const parsed = await this.tryParsePlugin(pluginDir);
		if (!parsed) {
			return {
				customization: {
					...customization,
					load: { kind: CustomizationLoadStatus.Error, message: localize('copilotAgent.pluginParseError', "Error parsing plugin.") },
				},
			};
		}

		return {
			customization: {
				...customization,
				load: { kind: CustomizationLoadStatus.Loaded },
				children: toChildCustomizations([parsed]),
			},
			pluginDir,
			plugin: parsed,
		};
	}

	public async resolveSyncedCustomization(item: ISyncedCustomization, clientId: string, input: ClientPluginCustomization | undefined): Promise<IResolvedCustomization> {
		const baseCustomization: PluginCustomization = { ...item.customization, clientId };
		const pluginDir = item.pluginDir;
		if (!pluginDir) {
			return { customization: baseCustomization, input };
		}

		const parsed = await this.tryParsePlugin(pluginDir, false);
		if (!parsed) {
			return {
				customization: {
					...baseCustomization,
					load: { kind: CustomizationLoadStatus.Error, message: localize('copilotAgent.pluginParseError', "Error parsing plugin.") },
				},
				input,
			};
		}

		const materializedRoot = URI.parse(pluginDir.toString());
		const sourceRoot = URI.parse(baseCustomization.uri);
		return {
			customization: {
				...baseCustomization,
				children: toChildCustomizations([parsed]).map(child => withCustomizationSourceUri(child, materializedRoot, sourceRoot)),
			},
			pluginDir,
			plugin: parsed,
			input,
		};
	}

	public async tryParsePlugin(pluginDir: URI, deduplicateAgentsByName = true): Promise<IParsedPlugin | undefined> {
		try {
			return await parsePlugin(pluginDir, this._fileService, undefined, this.getUserHome(), pluginDir, { deduplicateAgentsByName });
		} catch (error) {
			this._logService.warn(`[Copilot:PluginController] Error parsing plugin '${pluginDir.toString()}': ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	}
}

/**
 * Per-client slice of {@link SessionPluginController} customization state.
 * One entry exists per active client that has contributed customizations to
 * the session.
 */
interface IClientCustomizationState {
	/** Monotonic revision used to detect and ignore stale in-flight syncs for this client. */
	revision: number;
	/** This client's resolved customizations (Loading/Loaded/Error per item). */
	customizations: readonly IResolvedCustomization[];
	/** This client's in-flight (or settled) sync promise. */
	sync: Promise<readonly IResolvedCustomization[]>;
	/** The raw inputs last passed to {@link SessionPluginController.sync} for this client. */
	inputs: readonly ClientPluginCustomization[];
}

/** Runtime-owned top-level MCP servers, with the plugin that owns each server name when known. */
interface ITopLevelMcpServers {
	readonly customizations: readonly Customization[];
	readonly owners?: ReadonlyMap<string, string>;
}

/**
 * On-disk customization discovery (workspace and user-home conventions, and
 * workspace MCP configuration) for one ordered anchor set. The chats of a
 * session that anchor to the same set share one instance through
 * {@link SessionPluginController.acquireAnchor}, so discovery never runs twice
 * for the same set.
 */
class CustomizationAnchor extends Disposable {
	private readonly _discovered = this._register(new MutableDisposable<SessionDiscoveredEntry>());
	private readonly _mcpDiscovery = this._register(new MutableDisposable<SessionMcpDiscovery>());

	/** Identifies the ordered anchor set; updated when its folders' real paths resolve, see {@link SessionPluginController.acquireAnchor}. */
	key: string;

	constructor(
		key: string,
		readonly directory: URI,
		readonly additionalDirectories: readonly URI[],
		/** The roots discovered as workspace folders; empty for a workspace-less scratch directory. */
		private readonly _workspaceDirectories: readonly URI[],
		private readonly _userHome: URI,
		private readonly _getClient: () => Promise<CopilotClient>,
		private readonly _sessionPlugins: SessionPluginInventory,
		private readonly _onDidChange: () => void,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IFileService private readonly _fileService: IFileService,
	) {
		super();
		this.key = key;
	}

	/** `undefined` once disposed (with the last chat using it, or the session), so a late read discovers nothing. */
	discoveredEntry(): SessionDiscoveredEntry | undefined {
		if (this._store.isDisposed) {
			return undefined;
		}
		if (!this._discovered.value) {
			this._discovered.value = this._instantiationService.createInstance(SessionDiscoveredEntry, this._workspaceDirectories, this._userHome, this._getClient, this._sessionPlugins, this._onDidChange);
		}
		return this._discovered.value;
	}

	mcpDiscoveryEntry(): SessionMcpDiscovery | undefined {
		if (this._workspaceDirectories.length === 0 || this._store.isDisposed) {
			return undefined;
		}
		if (!this._mcpDiscovery.value) {
			const discovery = new SessionMcpDiscovery(this._workspaceDirectories, this._fileService);
			this._mcpDiscovery.value = discovery;
			this._register(discovery.onDidChange(() => this._onDidChange()));
		}
		return this._mcpDiscovery.value;
	}

	/** Whether no discovery refresh is queued or running for this anchor set. */
	get isSettled(): boolean {
		return (this._discovered.value?.isSettled ?? true) && (this._mcpDiscovery.value?.isSettled ?? true);
	}

	/** Re-runs on-disk discovery if it has started; an anchor that has not discovered yet will see current state when it does. */
	refreshDiscovery(): Promise<void> | undefined {
		if (!this._store.isDisposed) {
			return this._discovered.value?.refresh();
		}
		return undefined;
	}
}

/**
 * Per-session plugin/customization view that publishes session-scoped actions.
 * The published view is anchored to the session's default chat; every chat's
 * SDK snapshot is anchored to that chat's own folders through
 * {@link acquireAnchor}.
 */
class SessionPluginController extends Disposable {
	private readonly _onDidPublish = this._register(new Emitter<SessionAction>());
	/** Per-session action stream (reset + per-item updates). */
	readonly onDidPublish = this._onDidPublish.event;
	private readonly _enablementReady: Promise<void>;
	private _isEnablementReady = false;
	private _runtimePlugins: readonly PluginCustomization[] = [];
	private readonly _runtimePluginsRefresh = new Sequencer();
	private readonly _runtimePluginsChangeCheck = this._register(new Throttler());
	private readonly _runtimePluginContents = new ResourceMap<{ readonly version: string | undefined; readonly contentRevision: string; readonly parsed: Promise<IParsedPlugin | undefined> }>();
	private readonly _runtimePluginWatchers = this._register(new DisposableResourceMap<DisposableStore>());
	/** One recursive watcher on the runtime's install root, shared by the plugins installed under it. */
	private readonly _installedPluginsRootWatcher = this._register(new MutableDisposable());

	private readonly _previousDirectories: URI[] = [];
	private _indexedDesiredCustomizations: readonly Customization[] | undefined;
	private readonly _desiredCustomizationById = new Map<string, Customization | ChildCustomization>();
	/** Live MCP server runtime state overlaid onto published customizations across re-syncs. */
	public readonly mcpServerStates: ISettableObservable<ReadonlyMap<string, IMcpServerRuntimeState>> = observableValue(this, new Map());
	/** Per-client customization state; published customizations are the stable first-wins union of these entries. */
	private readonly _clients = new Map<string, IClientCustomizationState>();

	/** Symlink-resolved paths of anchor directories, by their spelling; filled by {@link resolveAnchorPaths}. */
	private readonly _realPaths = new Map<string, string>();

	/** Live anchor sets of this session, refcounted by the chats (and the published view) that use them. */
	private readonly _anchors = new Map<string, { readonly anchor: CustomizationAnchor; refs: number }>();
	/** The published view's reference to its anchor set, acquired lazily from {@link _directory} and {@link _additionalDirectories}. */
	private readonly _published = this._register(new MutableDisposable<IReference<CustomizationAnchor>>());

	/** Additional multi-root workspace folders (roots 1..N); the primary root is tracked separately. */
	private _additionalDirectories: readonly URI[] = [];

	constructor(
		private readonly _parent: PluginController,
		private readonly _session: URI,
		private _directory: URI | undefined,
		/** Reads the retained host snapshot used to project per-customization enablement. */
		private readonly _hostCustomizations: () => readonly Customization[],
		/** Reads the session's runtime-owned top-level MCP servers, which whole-list publications must carry. */
		private readonly _topLevelMcpServers: () => ITopLevelMcpServers,
		/** Whether the default chat, whose folders the published view follows, is workspace-less. */
		private readonly _isDefaultChatWorkspaceless: () => boolean,
		private readonly _installedPlugins: () => Promise<readonly IAgentPluginInstallation[]>,
		/** Reads the plugin inventory of the session's default chat, which carries the organization's requirements. */
		private readonly _sessionPlugins: SessionPluginInventory,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IAgentHostCustomizationEnablementService private readonly _customizationEnablementService: IAgentHostCustomizationEnablementService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IFileService private readonly _fileService: IFileService,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
	) {
		super();
		this._enablementReady = this._customizationEnablementService.initializeSession(this._session.toString()).then(() => {
			this._isEnablementReady = true;
		});
		this._register(toDisposable(() => {
			for (const { anchor } of this._anchors.values()) {
				anchor.dispose();
			}
			this._anchors.clear();
			this._runtimePluginContents.clear();
		}));
	}

	/**
	 * Acquires the shared discovery for an ordered anchor set. Chats of this
	 * session that anchor to the same set share one {@link CustomizationAnchor};
	 * it is disposed when its last reference is released, or with this controller.
	 */
	public acquireAnchor(directory: URI, additionalDirectories: readonly URI[], workspaceless: boolean): IReference<CustomizationAnchor> {
		const key = this._anchorKey(directory, additionalDirectories);
		let entry = this._anchors.get(key);
		if (!entry) {
			const workspaceDirectories = workspaceless ? [] : [directory, ...additionalDirectories];
			const anchor: CustomizationAnchor = this._instantiationService.createInstance(CustomizationAnchor, key, directory, additionalDirectories, workspaceDirectories, this._parent.getUserHome(), () => this._parent.getClient(), this._sessionPlugins, () => this._onDidChangeAnchor(anchor));
			entry = { anchor, refs: 0 };
			if (this._store.isDisposed) {
				// A late acquisition after session finalize owns its anchor outright.
				return { object: anchor, dispose: () => anchor.dispose() };
			}
			this._anchors.set(key, entry);
		}
		entry.refs++;
		const held = entry;
		let released = false;
		return {
			object: held.anchor,
			dispose: () => {
				if (released) {
					return;
				}
				released = true;
				if (--held.refs === 0 && this._anchors.get(held.anchor.key) === held) {
					this._anchors.delete(held.anchor.key);
					held.anchor.dispose();
				}
			},
		};
	}

	/**
	 * Resolves the real paths of `directories` so that {@link acquireAnchor}
	 * keys a folder reached through different spellings (a symlink such as
	 * `/tmp` and `/private/tmp`, or a different case where paths ignore case)
	 * as one anchor set. Only the key is affected: an anchor set discovers the
	 * directories it was first acquired with. A folder whose real path is not
	 * yet resolved, or cannot be, is keyed by its own spelling; live anchor sets
	 * acquired before their folders resolved are re-keyed once they do.
	 */
	public async resolveAnchorPaths(directories: readonly URI[]): Promise<void> {
		let resolved = false;
		await Promise.all(directories.map(async directory => {
			if (directory.scheme !== Schemas.file || this._realPaths.has(directory.fsPath)) {
				return;
			}
			try {
				const realPath = await fs.realpath(directory.fsPath);
				if (!this._realPaths.has(directory.fsPath)) {
					this._realPaths.set(directory.fsPath, realPath);
					resolved = true;
				}
			} catch {
				// A missing folder keeps its own spelling.
			}
		}));
		if (resolved) {
			this._rekeyAnchors();
		}
	}

	/**
	 * Moves live anchor sets to the keys of their now-resolved folders, so a set
	 * acquired under its spelling (e.g. by an early publish) is shared rather than
	 * discovered again. When another live set already holds the resolved key,
	 * both stay live until released; only new acquisitions share the holder.
	 */
	private _rekeyAnchors(): void {
		for (const [key, entry] of [...this._anchors]) {
			const resolvedKey = this._anchorKey(entry.anchor.directory, entry.anchor.additionalDirectories);
			if (resolvedKey === key || this._anchors.has(resolvedKey)) {
				continue;
			}
			this._anchors.delete(key);
			entry.anchor.key = resolvedKey;
			this._anchors.set(resolvedKey, entry);
		}
	}

	/** The key of an ordered anchor set: the comparison keys of its directories' real paths. */
	private _anchorKey(directory: URI, additionalDirectories: readonly URI[]): string {
		return [directory, ...additionalDirectories].map(candidate => {
			const realPath = candidate.scheme === Schemas.file ? this._realPaths.get(candidate.fsPath) : undefined;
			return extUriBiasedIgnorePathCase.getComparisonKey(realPath !== undefined ? URI.file(realPath) : candidate);
		}).join('\n');
	}

	/** The anchor sets currently alive for this session, each as the `[primary, ...additional]` directories it discovers. */
	public liveAnchorKeys(): readonly string[] {
		return [...this._anchors.values()].map(({ anchor }) => [anchor.directory, ...anchor.additionalDirectories].map(directory => directory.toString()).join('\n'));
	}

	/** Re-runs discovery for every live anchor set; a changed published set republishes the session's customizations. */
	public async refreshDiscovery(refreshRuntimeContents = true): Promise<void> {
		if (refreshRuntimeContents) {
			this._parent.invalidateRuntimePluginContents();
		}
		await Promise.all([
			this._refreshRuntimePlugins(),
			...[...this._anchors.values()].map(({ anchor }) => anchor.refreshDiscovery()),
		]);
		this._publish(() => ({ type: ActionType.SessionCustomizationsChanged, customizations: [...this.getCustomizations()] }));
	}

	private _refreshRuntimePlugins(): Promise<void> {
		return this._runtimePluginsRefresh.queue(() => this._readRuntimePlugins());
	}

	private async _readRuntimePlugins(): Promise<void> {
		if (this._store.isDisposed) {
			return;
		}
		let installed: readonly IAgentPluginInstallation[];
		try {
			installed = await this._installedPlugins();
		} catch (error) {
			this._logService.warn('[Copilot:SessionPluginController] Failed to read runtime plugin inventory', error);
			// Retain ownership and content, but never reuse an unconfirmed activation decision.
			this._runtimePlugins = this._runtimePlugins.map(plugin => ({
				...plugin,
				load: { kind: CustomizationLoadStatus.Error, message: localize('copilotAgent.pluginInventoryError', "Plugin activation is unavailable.") },
				_meta: withRuntimePluginEnablement(plugin._meta, { ...readRuntimePluginEnablement(plugin)!, effectiveEnabled: undefined }),
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
			}));
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		const resources = new ResourceSet(installed.flatMap(plugin => plugin.resource ? [plugin.resource] : []));
		for (const resource of this._runtimePluginWatchers.keys()) {
			if (!resources.has(resource)) {
				this._runtimePluginWatchers.deleteAndDispose(resource);
				this._runtimePluginContents.delete(resource);
			}
		}
		if (![...resources].some(resource => this._isUnderInstalledPluginsRoot(resource))) {
			this._installedPluginsRootWatcher.clear();
		}
		const plugins = await Promise.all(installed.map(async installation => {
			if (!installation.resource || installation.enabled === undefined) {
				return undefined;
			}
			const uri = installation.resource.toString();
			const contents = this._readRuntimePluginContents(installation.resource, installation.version);
			const parsed = await contents.parsed;
			return {
				type: CustomizationType.Plugin,
				id: customizationId(uri),
				uri,
				name: installation.name,
				version: installation.version,
				load: parsed
					? { kind: installation.effectiveEnabled === undefined ? CustomizationLoadStatus.Loading : CustomizationLoadStatus.Loaded }
					: { kind: CustomizationLoadStatus.Error, message: localize('copilotAgent.pluginParseError', "Error parsing plugin.") },
				children: parsed ? toChildCustomizations([parsed]).map(child => ({
					...child,
					_meta: withCustomizationDiscoveryMeta(child._meta, { ...readCustomizationDiscoveryMeta(child), source: 'plugin' }),
				})) : [],
				_meta: withCustomizationTeamProvided(withRuntimePluginEnablement(undefined, {
					provider: COPILOT_CLI_AGENT_PROVIDER_ID,
					plugin: installation.directSourceId ?? `${installation.name}@${installation.marketplace}`,
					globalEnabled: installation.enabled,
					effectiveEnabled: installation.effectiveEnabled,
					repositoryEnabled: installation.repositoryEnabled,
					repositorySupported: !!installation.marketplace,
					managedDesiredEnabled: installation.managedDesiredEnabled,
					contentRevision: contents.contentRevision,
				}), installation.team),
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: installation.effectiveEnabled ?? false }],
			} satisfies PluginCustomization;
		}));
		if (!this._store.isDisposed) {
			this._runtimePlugins = plugins.filter(isDefined);
		}
	}

	private _readRuntimePluginContents(resource: URI, version: string | undefined) {
		if (!this._runtimePluginWatchers.has(resource)) {
			const store = new DisposableStore();
			this._runtimePluginWatchers.set(resource, store);
			// The runtime replaces a plugin's directory when it updates it. Watching that
			// directory itself fails on Windows when it is deleted, so plugins under the
			// install root share a watcher on the root, which the runtime never replaces.
			// Correlated watchers do not support recursive content invalidation.
			if (this._isUnderInstalledPluginsRoot(resource)) {
				if (!this._installedPluginsRootWatcher.value) {
					this._installedPluginsRootWatcher.value = this._fileService.watch(this._installedPluginsRoot(), { recursive: true, excludes: [] });
				}
			} else {
				store.add(this._fileService.watch(resource, { recursive: true, excludes: [] }));
			}
			store.add(this._fileService.onDidFilesChange(event => {
				if (event.affects(resource)) {
					this._parent.invalidateRuntimePluginContents();
					this._runtimePluginContents.delete(resource);
					void this.publishWhenSettled();
				}
			}));
		}
		let cached = this._runtimePluginContents.get(resource);
		if (!cached || cached.version !== version || cached.contentRevision !== this._parent.runtimePluginContentRevision) {
			cached = { version, contentRevision: this._parent.runtimePluginContentRevision, parsed: this._parent.tryParsePlugin(resource) };
			this._runtimePluginContents.set(resource, cached);
		}
		return cached;
	}

	private _installedPluginsRoot(): URI {
		return resourceJoinPath(this._copilotHomeService.home, 'installed-plugins');
	}

	private _isUnderInstalledPluginsRoot(resource: URI): boolean {
		const root = this._installedPluginsRoot();
		return !extUriBiasedIgnorePathCase.isEqual(resource, root) && extUriBiasedIgnorePathCase.isEqualOrParent(resource, root);
	}

	private _onDidChangeAnchor(anchor: CustomizationAnchor): void {
		// Only the published view's anchor set feeds session state; a chat on
		// another set picks up its changes from its next snapshot. Compared by
		// key: the published view may not have re-read its set since it moved.
		if (this._published.value?.object === anchor || (this._directory && anchor.key === this._anchorKey(this._directory, this._additionalDirectories))) {
			this.publishWhenSettled();
		}
	}

	/**
	 * Publishes the whole view once its anchor set's discovery has settled, for
	 * a move of the published view that no host operation republishes (a
	 * chat-only move of the default chat): a set's initial scan does not notify.
	 */
	public async publishWhenSettled(onlyIfRuntimePluginsChanged = false): Promise<void> {
		try {
			if (onlyIfRuntimePluginsChanged) {
				const previous = this._runtimePlugins;
				await this._refreshRuntimePlugins();
				if (equals(previous, this._runtimePlugins)) {
					return;
				}
			}
			await this.getCustomizationsSettled();
			this._publish(() => ({
				type: ActionType.SessionCustomizationsChanged,
				customizations: [...this.getCustomizations()],
			}));
		} catch (error) {
			this._logService.warn('[Copilot:SessionPluginController] Failed to publish settled customizations', error);
		}
	}

	/**
	 * {@link publishWhenSettled} for runtime plugin changes only, coalescing
	 * bursts of triggers to one check in flight and one pending.
	 */
	public async publishIfRuntimePluginsChanged(): Promise<void> {
		if (this._store.isDisposed) {
			return;
		}
		try {
			await this._runtimePluginsChangeCheck.queue(() => this.publishWhenSettled(true));
		} catch {
			// The throttler rejects only once this controller is disposed.
		}
	}

	/** The anchor set of the published view, or `undefined` before the session has a customization directory or once it is disposed. */
	private _publishedAnchor(): CustomizationAnchor | undefined {
		if (!this._directory || this._store.isDisposed) {
			return undefined;
		}
		if (!this._published.value) {
			this._published.value = this.acquireAnchor(this._directory, this._additionalDirectories, this._isDefaultChatWorkspaceless());
		}
		return this._published.value.object;
	}

	public get directory(): URI | undefined {
		return this._directory;
	}

	/** The additional (non-primary) roots attached to customization discovery. */
	public get additionalDirectories(): readonly URI[] {
		return this._additionalDirectories;
	}

	/**
	 * Anchor (or re-anchor) the session's customization directory.
	 * Only ever transitions from `undefined` → set; once a directory has
	 * been bound the discovered entry is pinned to it for the remainder
	 * of the session.
	 */
	public setDirectory(directory: URI | undefined): void {
		if (this._directory || !directory || directory.scheme !== Schemas.file) {
			return;
		}
		this._directory = directory;
	}

	/**
	 * Set the published view's additional (non-primary) workspace roots. Moves
	 * the published view to the matching anchor set when the set actually
	 * changes so discovery covers every root — important when this is set after
	 * a primary-only set was already in use (e.g. on resume). A no-op for the
	 * single-root case (empty tail).
	 */
	public setAdditionalDirectories(directories: readonly URI[]): void {
		if (this._additionalDirectories.length === directories.length
			&& this._additionalDirectories.every((d, i) => isEqual(d, directories[i]))) {
			return;
		}
		this._additionalDirectories = directories;
		this._published.clear();
	}

	/**
	 * Move the session's customization anchor to a new directory (e.g. from the
	 * user-picked folder to the worktree at materialization). The published view
	 * moves to the new directory's anchor set so discovery/watchers cover it.
	 *
	 * @param rebaseEnablement whether enablement recorded for customizations under
	 *   the previous directory carries over to the same paths under the new one.
	 */
	public reanchor(directory: URI, rebaseEnablement = true): void {
		if (directory.scheme !== Schemas.file) {
			return;
		}
		if (this._directory && isEqual(this._directory, directory)) {
			return;
		}
		const previous = this._directory;
		this._directory = directory;
		this._published.clear();
		if (rebaseEnablement && previous && !this._previousDirectories.some(candidate => isEqual(candidate, previous))) {
			this._previousDirectories.push(previous);
		}
	}

	public getCustomizations(): readonly Customization[] {
		return this._resolveCustomizationEnablement(this._publishedAnchor()).customizations;
	}

	/** The session's runtime-owned top-level MCP servers, with enablement resolved for publication. */
	public topLevelMcpCustomizations(): readonly Customization[] {
		const { customizations, owners } = this._topLevelMcpServers();
		return resolveCustomizationEnablement(this._customizationEnablementService, this._session, customizations, this._clientChildEnablement(), undefined, owners).customizations;
	}

	private _runtimePlugin(customization: Pick<Customization, 'uri'>): PluginCustomization | undefined {
		const uri = URI.parse(customization.uri);
		const resource = uri.scheme === AGENT_HOST_FILE_SCHEME ? uri.with({ scheme: Schemas.file }) : uri;
		return this._runtimePlugins.find(plugin => isEqual(URI.parse(plugin.uri), resource));
	}

	private _runtimeResolvedPlugin(item: IResolvedCustomization): PluginCustomization | undefined {
		if (item.customization.clientId !== undefined) {
			return item.pluginDir ? this._runtimePlugin({ uri: item.pluginDir.toString() }) : undefined;
		}
		return this._runtimePlugin(item.customization);
	}

	/** Host, client and the given anchor set's discovered customizations, with enablement resolved. */
	private _resolveCustomizationEnablement(anchor: CustomizationAnchor | undefined) {
		const discovered = anchor?.discoveredEntry()?.currentCustomizations() ?? [];
		const hostCustomizations = this._parent.hostCustomizations().filter(item => !this._runtimeResolvedPlugin(item));
		const clientCustomizations = this._flattenClientCustomizations().filter(item => !this._runtimeResolvedPlugin(item));
		const explicitPluginIds = new Set([
			...hostCustomizations,
			...clientCustomizations,
		].map(item => item.customization.id));
		const result: Customization[] = [
			...hostCustomizations.map(item => this._projectForPublish(item.customization)),
			...clientCustomizations.map(item => this._projectForPublish(item.customization)),
		];
		const workspaceDefinitions = anchor?.mcpDiscoveryEntry()?.definitions ?? [];
		const declaredMcpNames = new Set(getMcpServerCustomizations([
			...result,
			...workspaceDefinitions.map(definition => definition.customization),
		]).map(server => server.name));
		const runtimePlugins = this._runtimePlugins.map(plugin => {
			const native = discovered.find(customization => customization.type === CustomizationType.Plugin && isEqual(URI.parse(customization.uri), URI.parse(plugin.uri)));
			return { ...plugin, children: native?.type === CustomizationType.Plugin ? native.children ?? plugin.children : plugin.children };
		});
		const liveInventory: ITopLevelMcpServers = runtimePlugins.some(plugin => plugin.children?.some(child => child.type === CustomizationType.McpServer))
			? this._topLevelMcpServers() : { customizations: [] };
		const livePluginOwners = new Map(liveInventory.owners);
		for (const server of liveInventory.customizations) {
			if (server.type === CustomizationType.McpServer) {
				const native = findDiscoveredPluginMcpServer(runtimePlugins, server.name, readMcpServerSource(server), readMcpServerSourcePlugin(server));
				if (native) {
					livePluginOwners.set(server.name, native.plugin.uri);
				}
			}
		}
		const runtimeMcpOwners = new Map<string, { readonly plugin: PluginCustomization; readonly priority: number }>();
		for (const plugin of runtimePlugins) {
			const native = discovered.find(candidate => candidate.type === CustomizationType.Plugin && isEqual(URI.parse(candidate.uri), URI.parse(plugin.uri)));
			for (const child of plugin.children ?? []) {
				if (child.type === CustomizationType.McpServer) {
					const liveOwner = livePluginOwners.get(child.name);
					// Inactive installations cannot reserve a live server's name ahead of active ones.
					const priority = (readRuntimePluginEnablement(plugin)?.effectiveEnabled === true ? 4 : 0)
						+ (liveOwner && isEqual(URI.parse(liveOwner), URI.parse(plugin.uri)) ? 2 : 0)
						+ (native?.type === CustomizationType.Plugin && native.children?.some(server => server.type === CustomizationType.McpServer && server.name === child.name) ? 1 : 0);
					const previous = runtimeMcpOwners.get(child.name);
					if (!previous || priority > previous.priority) {
						runtimeMcpOwners.set(child.name, { plugin, priority });
					}
				}
			}
		}
		for (const plugin of runtimePlugins) {
			const children = plugin.children?.filter(child => child.type !== CustomizationType.McpServer
				|| !declaredMcpNames.has(child.name) && runtimeMcpOwners.get(child.name)?.plugin === plugin);
			result.push({ ...plugin, children });
			for (const child of children ?? []) {
				if (child.type === CustomizationType.McpServer) {
					declaredMcpNames.add(child.name);
				}
			}
		}
		for (const customization of discovered) {
			if (this._runtimePlugin(customization)) {
				continue;
			}
			if (customization.type === CustomizationType.Plugin && explicitPluginIds.has(customization.id)) {
				continue;
			}
			if (customization.type === CustomizationType.Plugin) {
				const children = customization.children?.filter(child => child.type !== CustomizationType.McpServer || !declaredMcpNames.has(child.name));
				if (customization.children?.length && children?.length === 0) {
					continue;
				}
				result.push(this._projectForPublish({ ...customization, children }));
				continue;
			}
			if (customization.type === CustomizationType.McpServer) {
				if (!declaredMcpNames.has(customization.name)) {
					result.push(this._projectForPublish({
						...customization,
						id: buildMcpTopLevelCustomizationId(COPILOT_CLI_AGENT_PROVIDER_ID, AgentSession.id(this._session), customization.name),
					}));
				}
				continue;
			}
			result.push(this._projectForPublish(customization));
		}
		for (const definition of workspaceDefinitions) {
			result.push(this._projectForPublish(definition.customization));
		}
		result.push(buildCopilotBuiltinAgentsContainer());
		if (!this._directory || this._directory.scheme === Schemas.file) {
			result.push(buildCopilotBuiltinSkillsContainer(this._configurationService.getRootValue(platformRootSchema, ModelRouterEnabledConfigKey) === true));
		}
		const hasNativePluginMcp = result.some(customization => customization.type === CustomizationType.Plugin
			&& customization.children?.some(child => child.type === CustomizationType.McpServer && readCustomizationDiscoveryMeta(child)?.source === 'plugin'));
		const live = hasNativePluginMcp ? this._topLevelMcpServers() : undefined;
		const owners = new Map(live?.owners);
		const nativeLiveServers: McpServerCustomization[] = [];
		for (const server of live?.customizations ?? []) {
			if (server.type !== CustomizationType.McpServer) {
				continue;
			}
			const native = findDiscoveredPluginMcpServer(result, server.name, readMcpServerSource(server), readMcpServerSourcePlugin(server));
			if (!native) {
				continue;
			}
			if (!readCustomizationDiscoveryMeta(server) && !owners.has(server.name)) {
				this._customizationEnablementService.adoptMcpServerOwnership(this._session.toString(), targetForMcpServer(server, undefined, false), URI.parse(native.plugin.uri));
			}
			// A confirmed runtime default belongs to both identities of the same SDK declaration.
			const projected = { ...this._projectForPublish({ ...native.server, id: server.id }), id: native.server.id };
			result[result.indexOf(native.plugin)] = { ...native.plugin, children: native.plugin.children?.map(child => child === native.server ? projected : child) };
			nativeLiveServers.push(server);
			if (!owners.has(server.name)) {
				owners.set(server.name, native.plugin.uri);
			}
		}
		const merged = mergeMcpServerCustomizations(result, nativeLiveServers);
		return {
			...resolveCustomizationEnablement(this._customizationEnablementService, this._session, merged, this._clientChildEnablement(), this._clientPlugins(), owners),
			explicitPluginIds,
		};
	}

	/**
	 * The union of every active client's resolved customizations,
	 * deduplicated by URI with the first-inserted client winning. Order
	 * follows client insertion order, then per-client order.
	 */
	private _flattenClientCustomizations(): readonly IResolvedCustomization[] {
		const seen = new Set<string>();
		const result: IResolvedCustomization[] = [];
		for (const client of this._clients.values()) {
			for (const item of client.customizations) {
				if (seen.has(item.customization.uri)) {
					continue;
				}
				seen.add(item.customization.uri);
				result.push(item);
			}
		}
		return result;
	}

	/**
	 * Settled variant of {@link getCustomizations}: awaits the in-flight
	 * host sync, every in-flight client sync, and the discovered entry's
	 * initial scan + parse before snapshotting the list. Callers that
	 * publish customizations into session state at session creation time
	 * MUST use this — the synchronous variant can return an empty list
	 * for a brand-new working directory because {@link SessionDiscoveredEntry}
	 * kicks off its `_refresh()` without anyone awaiting it.
	 */
	public async getCustomizationsSettled(): Promise<readonly Customization[]> {
		await this._enablementReady;
		if (this._directory) {
			await this.resolveAnchorPaths([this._directory, ...this._additionalDirectories]);
		}
		const anchor = this._publishedAnchor();
		await Promise.all([
			this._parent.hostSync().catch(err => this._logService.warn('[Copilot:SessionPluginController] Host customization update failed', err)),
			...[...this._clients.values()].map(client => client.sync.catch(err => this._logService.warn('[Copilot:SessionPluginController] Client customization sync failed', err))),
			anchor?.discoveredEntry()?.whenSettled(),
			anchor?.mcpDiscoveryEntry()?.refresh(),
			this._refreshRuntimePlugins(),
		]);
		return this.getCustomizations();
	}

	/**
	 * Returns the SDK customizations enabled for a chat on `anchor` (the published
	 * view's anchor set when omitted), awaiting any pending sync.
	 */
	public async getAppliedCustomizations(anchor: CustomizationAnchor | undefined = this._publishedAnchor()): Promise<ICopilotAppliedCustomizations> {
		await this._customizationEnablementService.initializeSession(this._session.toString());
		const [host] = await Promise.all([
			this._parent.hostSync().catch(err => {
				this._logService.warn('[Copilot:SessionPluginController] Host customization update failed', err);
				return this._parent.hostCustomizations();
			}),
			...[...this._clients.values()].map(client => client.sync.catch(err => {
				this._logService.warn('[Copilot:SessionPluginController] Client customization sync failed', err);
				return client.customizations;
			})),
			anchor?.discoveredEntry()?.whenSettled(),
			anchor?.mcpDiscoveryEntry()?.refresh(),
			this._refreshRuntimePlugins(),
		]);
		return this._appliedCustomizations(host, anchor);
	}

	/**
	 * The SDK customizations enabled from the state already observed in memory, without
	 * awaiting pending syncs or re-scanning workspace MCP configuration.
	 */
	public currentAppliedCustomizations(anchor: CustomizationAnchor | undefined = this._publishedAnchor()): ICopilotAppliedCustomizations {
		return this._appliedCustomizations(this._parent.hostCustomizations(), anchor);
	}

	/**
	 * A chat's agent picker lists the published view's agents (the default
	 * chat's), so a chat's selected custom agent that its own `anchor` set does
	 * not discover is taken from the published view's anchor set, so that an
	 * agent the picker shows always resolves. Only the agent carries over; the
	 * chat's instructions and skills stay its own folder's.
	 */
	public async withSelectedAgent(customizations: ICopilotAppliedCustomizations, anchor: CustomizationAnchor | undefined, selectedAgentUri: string | undefined): Promise<ICopilotAppliedCustomizations> {
		const published = this._selectedAgentFallbackAnchor(customizations, anchor, selectedAgentUri);
		return published ? this._withAgentFrom(customizations, await this.getAppliedCustomizations(published), selectedAgentUri!) : customizations;
	}

	/** {@link withSelectedAgent} from the state already observed in memory. */
	public currentWithSelectedAgent(customizations: ICopilotAppliedCustomizations, anchor: CustomizationAnchor | undefined, selectedAgentUri: string | undefined): ICopilotAppliedCustomizations {
		const published = this._selectedAgentFallbackAnchor(customizations, anchor, selectedAgentUri);
		return published ? this._withAgentFrom(customizations, this.currentAppliedCustomizations(published), selectedAgentUri!) : customizations;
	}

	private _selectedAgentFallbackAnchor(customizations: ICopilotAppliedCustomizations, anchor: CustomizationAnchor | undefined, selectedAgentUri: string | undefined): CustomizationAnchor | undefined {
		if (!selectedAgentUri || !anchor || getCopilotAgentSelectionName(customizations, selectedAgentUri, true) !== undefined) {
			return undefined;
		}
		const published = this._publishedAnchor();
		return published !== anchor ? published : undefined;
	}

	private _withAgentFrom(customizations: ICopilotAppliedCustomizations, source: ICopilotAppliedCustomizations, selectedAgentUri: string): ICopilotAppliedCustomizations {
		const nativeAgent = source.nativeAgents?.find(agent => isEqual(URI.parse(agent.uri), URI.parse(selectedAgentUri)));
		if (nativeAgent) {
			return { ...customizations, nativeAgents: [...(customizations.nativeAgents ?? []), nativeAgent] };
		}
		const agent = getCopilotCustomAgents(source).find(candidate => candidate.uri.toString() === selectedAgentUri);
		return agent ? {
			...customizations,
			discoveredAgents: [...customizations.discoveredAgents, agent],
		} : customizations;
	}

	/**
	 * Whether no customization sync or discovery refresh is in flight, so
	 * {@link currentAppliedCustomizations} reflects settled state. A sync marks its
	 * customizations `Loading` as soon as it starts and those are filtered out
	 * of the applied plugins until it completes.
	 */
	public isSettled(anchor: CustomizationAnchor | undefined = this._publishedAnchor()): boolean {
		const isLoading = (items: readonly IResolvedCustomization[]) => items.some(item => item.customization.load?.kind === CustomizationLoadStatus.Loading);
		return this._isEnablementReady
			&& !isLoading(this._parent.hostCustomizations())
			&& ![...this._clients.values()].some(client => isLoading(client.customizations))
			&& (anchor?.isSettled ?? true);
	}

	private _appliedCustomizations(host: readonly IResolvedCustomization[], anchor: CustomizationAnchor | undefined): ICopilotAppliedCustomizations {
		const mcpDiscovery = anchor?.mcpDiscoveryEntry();
		const resolved = this._resolveCustomizationEnablement(anchor);
		const desiredByUri = new Map(resolved.customizations.map(customization => [customization.uri, customization]));
		const desiredById = new Map(resolved.customizations.map(customization => [customization.id, customization]));
		const mcpEnablement = getSdkMcpServerEnablement(resolved);
		const nativeMcpEnablement = getSdkMcpServerEnablement(resolved, { ignoreRuntimeOwnedParents: true });
		const disabledNativeMcpServers: string[] = [];
		for (const customization of resolved.customizations) {
			const runtimeOwned = readRuntimePluginEnablement(customization) !== undefined;
			for (const server of getMcpServerCustomizations([customization])) {
				if (readCustomizationDiscoveryMeta(server)?.defaultEnabled === undefined || nativeMcpEnablement.get(server.id) === true) {
					continue;
				}
				const hostDecision = this._customizationEnablementService.resolve(this._session.toString(), {
					...targetForMcpServer(server, customization.type === CustomizationType.Plugin ? customization.uri : undefined, false),
					defaultEnabled: undefined,
				});
				if (hostDecision.kind === 'pending'
					? !runtimeOwned
					: hostDecision.enablement.length > 0 || (customization.type === CustomizationType.Plugin && !runtimeOwned && (customization.enablement?.length ?? 0) > 0)) {
					disabledNativeMcpServers.push(server.name);
				}
			}
		}
		const isEnabledForSdk = (customization: Customization) => {
			const desired = desiredById.get(customization.id) ?? desiredByUri.get(customization.uri) ?? customization;
			return isCustomizationSdkEligible(resolved, desired) && (desired.type === CustomizationType.Directory ? desired.enabled : isCustomizationEnabled(desired));
		};
		const disabledChildren = (customization: Customization): readonly string[] | undefined => {
			const desired = desiredByUri.get(customization.uri);
			const children = desired && desired.type !== CustomizationType.McpServer
				? desired.children?.filter(child => child.type === CustomizationType.McpServer && !mcpEnablement.get(child.id)).map(child => child.name)
				: undefined;
			return children?.length ? children : undefined;
		};
		const discovered = anchor?.discoveredEntry()?.currentCustomizations() ?? [];
		const discoveredDirectories = discovered.filter((customization): customization is DirectoryCustomization => customization.type === CustomizationType.Directory && isEnabledForSdk(customization));
		const discoveredCustomizations = mapDiscoveredCustomizations(discoveredDirectories, anchor?.directory, anchor?.additionalDirectories ?? []);
		const nativeAgents = discovered.flatMap(customization => customization.type === CustomizationType.Plugin && !resolved.explicitPluginIds.has(customization.id)
			&& (readRuntimePluginEnablement(desiredByUri.get(customization.uri) ?? customization) || isEnabledForSdk(customization))
			? customization.children?.filter((child): child is AgentCustomization => child.type === CustomizationType.Agent) ?? []
			: []);
		const withSdkRegistration = (plugin: IParsedPlugin, pluginDir: URI | undefined): ICopilotPluginInfo => ({
			...plugin,
			pluginDir,
			mcpServers: plugin.mcpServers.map(definition => resolveCopilotMcpServerInfo(definition, pluginDir)),
		});
		const primaryCwd = anchor?.directory ?? this._directory;
		const withClientDefaults = (item: IResolvedCustomization): ICopilotPluginInfo => {
			const plugin = item.plugin!;
			// Standalone customizations must not reach the SDK as plugin content: without a
			// plugin directory they are passed through `skillDirectories`, `customAgents`,
			// and session `mcpServers`, where the runtime applies
			// `strictPluginOnlyCustomization`.
			const standalone = item.input !== undefined && isClientPluginStandalone(item.input);
			const pluginDir = standalone ? undefined : item.pluginDir;
			return {
				...plugin,
				pluginDir,
				nonce: item.input?.nonce,
				...(standalone && item.pluginDir ? { resourceDir: item.pluginDir } : {}),
				mcpServers: plugin.mcpServers.map(definition => resolveCopilotMcpServerInfo(definition, pluginDir, item.input, primaryCwd)),
			};
		};
		const allWorkspaceDefinitions = mcpDiscovery?.definitions ?? [];
		const workspaceDefinitions = allWorkspaceDefinitions.filter(definition => isEnabledForSdk(definition.customization));
		const workspaceMcp = allWorkspaceDefinitions.length ? [{
			format: PluginFormat.Copilot,
			hooks: [],
			mcpServers: workspaceDefinitions.map(definition => resolveCopilotMcpServerInfo(definition, undefined)),
			disabledMcpServers: allWorkspaceDefinitions.filter(definition => !isEnabledForSdk(definition.customization)).map(definition => definition.name),
			skills: [],
			agents: [],
			instructions: [],
		} satisfies ICopilotPluginInfo] : [];
		return {
			...(disabledNativeMcpServers.length > 0 ? { disabledNativeMcpServers } : {}),
			plugins: [
				...workspaceMcp,
				...host.filter(item => !!item.plugin && !this._runtimeResolvedPlugin(item) && isEnabledForSdk(item.customization))
					.map(item => ({ ...withSdkRegistration(item.plugin!, item.pluginDir), sourceUri: URI.parse(item.customization.uri), ...(disabledChildren(item.customization) ? { disabledMcpServers: disabledChildren(item.customization) } : {}) })),
				...this._flattenClientCustomizations().filter(item => !!item.plugin && !this._runtimeResolvedPlugin(item) && isEnabledForSdk(item.customization))
					.map(item => ({ ...withClientDefaults(item), sourceUri: URI.parse(item.customization.uri), ...(disabledChildren(item.customization) ? { disabledMcpServers: disabledChildren(item.customization) } : {}) })),
			],
			...discoveredCustomizations,
			...(nativeAgents.length > 0 ? { nativeAgents } : {}),
		};
	}

	/**
	 * Sync the published customizations for a single client of this session,
	 * keyed by `clientId`. Replaces only that client's slice; other clients'
	 * customizations are untouched. The published session-state list is the
	 * union across all clients.
	 *
	 * @param quiet when `true`, suppress {@link onDidPublish} events for
	 *   this sync. Used during eager-create paths where there is no
	 *   session listener yet; the session-state snapshot picks up the
	 *   final view directly when the session materializes.
	 */
	public async sync(clientId: string, customizations: ClientPluginCustomization[], options?: { quiet?: boolean; force?: boolean }) {
		if (!this._isEnablementReady) {
			await this._enablementReady;
		}
		const quiet = options?.quiet === true;
		let client = this._clients.get(clientId);
		if (!client) {
			client = { revision: 0, customizations: [], sync: Promise.resolve([]), inputs: [] };
			this._clients.set(clientId, client);
		} else if (!options?.force && equals(client.inputs, customizations)) {
			// No-op re-sync: a window re-subscribing (e.g. navigating away from
			// and back to a session) re-publishes customizations. Skip
			// the revision bump, the `SessionCustomizationsChanged` emit, and the
			// redundant plugin-manager re-sync (which otherwise re-parses plugins
			// from disk on every navigation). Failed inputs are retried explicitly
			// before an operation; genuine changes still publish, and `_projectForPublish`
			// keeps live MCP state intact across those.
			return client.sync.then(results => results.map(item => ({
				customization: this._resolveCustomizationForPublish(item.customization),
				...(item.pluginDir ? { pluginDir: item.pluginDir } : {}),
			})));
		}
		const revision = ++client.revision;
		client.inputs = customizations;
		client.customizations = customizations.map(customization => ({
			customization: {
				...customization,
				clientId,
				load: { kind: CustomizationLoadStatus.Loading },
			},
			input: customization,
		}));
		if (!quiet) {
			this._publish(() => ({
				type: ActionType.SessionCustomizationsChanged,
				customizations: [...this.getCustomizations()],
			}));
		}
		const published = new Map<string, Customization>();
		for (const customization of client.customizations) {
			const enabled = this._resolveCustomizationForPublish(customization.customization);
			published.set(enabled.uri, enabled);
		}
		const publishUpdate = (item: IResolvedCustomization) => {
			const customization = this._resolveCustomizationForPublish(item.customization);
			if (equals(published.get(customization.uri), customization)) {
				return;
			}
			published.set(customization.uri, customization);
			if (!quiet) {
				this._publish(() => ({
					type: ActionType.SessionCustomizationUpdated,
					customization,
				}));
			}
		};

		const prev = client.sync;
		const promise = client.sync = prev.catch(err => {
			this._logService.warn('[Copilot:SessionPluginController] Previous customization sync failed', err);
		}).then(async () => {
			const inputByUri = new Map(customizations.map(c => [c.uri, c]));
			const result = await this._parent.pluginManager.syncCustomizations(clientId, customizations, status => {
				if (revision !== client.revision) {
					return;
				}
				publishUpdate({
					// Transfer completion precedes parsing; only the resolved result is ready for selection.
					customization: { ...status, clientId, load: status.load?.kind === CustomizationLoadStatus.Loaded ? { kind: CustomizationLoadStatus.Loading } : status.load },
					input: inputByUri.get(status.uri),
				});
			});

			const resolved = await Promise.all(result.map(item => this._parent.resolveSyncedCustomization(item, clientId, inputByUri.get(item.customization.uri))));
			if (revision === client.revision) {
				client.customizations = resolved;
				for (const item of resolved) {
					publishUpdate(item);
				}
			}
			return resolved;
		});

		return promise.then(results => results.map(item => ({
			customization: this._resolveCustomizationForPublish(item.customization),
			...(item.pluginDir ? { pluginDir: item.pluginDir } : {}),
		})));
	}

	/**
	 * Remove a client's customization contribution from this session,
	 * publishing the updated (union) customization list so the removed
	 * client's plugins disappear from session state.
	 */
	public removeClient(clientId: string): void {
		const client = this._clients.get(clientId);
		if (!client) {
			return;
		}
		// Invalidate any in-flight sync for this client by bumping its
		// revision so the late continuation's `revision === client.revision`
		// guards fail and it does not re-publish the removed client's
		// customizations.
		client.revision++;
		this._clients.delete(clientId);
		this._publish(() => ({
			type: ActionType.SessionCustomizationsChanged,
			customizations: [...this.getCustomizations()],
		}));
	}

	/** The raw input customizations last synced for `clientId` (empty when absent). */
	public clientInputs(clientId: string): readonly ClientPluginCustomization[] {
		return this._clients.get(clientId)?.inputs ?? [];
	}

	/**
	 * Retries each failed client's full customization sync without dropping its healthy plugins.
	 * Cancellation releases the caller's wait, not the sync shared by other chats.
	 */
	public async retryFailedClientSyncIfNeeded(token: CancellationToken = CancellationToken.None): Promise<void> {
		await raceCancellationError(Promise.all([...this._clients.values()].map(client => client.sync.catch(() => { }))), token);
		for (const [clientId, client] of [...this._clients]) {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const errored = client.customizations.filter(item =>
				item.customization.load?.kind === CustomizationLoadStatus.Error
				&& item.input !== undefined
			);
			if (errored.length === 0) {
				continue;
			}
			const inputs = [...client.inputs];
			this._logService.info(`[Copilot:SessionPluginController] Retrying ${errored.length} previously-failed client customization(s) for ${clientId}`);
			await raceCancellationError(this.sync(clientId, inputs, { force: true }).catch(err => {
				this._logService.warn('[Copilot:SessionPluginController] Retried client customization sync failed', err);
			}), token);
		}
	}

	private _publish(action: () => SessionAction): void {
		const publish = () => {
			if (!this._store.isDisposed) {
				const update = action();
				this._onDidPublish.fire(update.type === ActionType.SessionCustomizationsChanged
					? { ...update, customizations: mergeMcpServerCustomizations(update.customizations, this.topLevelMcpCustomizations()) }
					: update);
			}
		};
		if (this._isEnablementReady) {
			publish();
		} else {
			void this._enablementReady.then(publish).catch(error => this._logService.error('[Copilot:SessionPluginController] Failed to initialize customization enablement', error));
		}
	}

	private _clientChildEnablement(): ReadonlyMap<string, Readonly<Record<string, readonly CustomizationEnablement[]>>> {
		const result = new Map<string, Readonly<Record<string, readonly CustomizationEnablement[]>>>();
		for (const client of this._clients.values()) {
			for (const customization of client.inputs) {
				if (customization.childEnablement !== undefined) {
					result.set(customization.uri, customization.childEnablement);
				}
			}
		}
		return result;
	}

	private _clientPlugins(): ReadonlyMap<string, ClientPluginCustomization> {
		const result = new Map<string, ClientPluginCustomization>();
		for (const client of this._clients.values()) {
			for (const customization of client.inputs) {
				result.set(customization.uri, customization);
			}
		}
		return result;
	}

	private _isEnabled(customization: Customization): boolean {
		return this._desiredEnabled(customization) ?? (customization.type === CustomizationType.Directory ? customization.enabled : isCustomizationEnabled(customization));
	}

	private _applyEnablement<T extends Customization>(customization: T): T {
		if (customization.type === CustomizationType.McpServer) {
			return this._applyExplicitEnablement(customization, this._getDesiredCustomization(customization.id));
		}
		if (customization.type === CustomizationType.Plugin) {
			const plugin = customization as PluginCustomization;
			const next = this._applyExplicitEnablement(plugin, this._getDesiredCustomization(plugin.id));
			let changed = next !== customization;
			const children = next.children?.map(child => {
				if (child.type === CustomizationType.McpServer) {
					const updated = this._applyExplicitEnablement(child, this._getDesiredCustomization(child.id));
					changed ||= updated !== child;
					return updated;
				}
				const desiredEnabled = this._desiredEnabled(child);
				if (desiredEnabled === undefined || desiredEnabled === child.enabled) {
					return child;
				}
				changed = true;
				return { ...child, enabled: desiredEnabled };
			});
			return (changed ? { ...next, children } : next) as T;
		}
		const enabled = this._isEnabled(customization);
		let changed = customization.enabled !== enabled;
		const children = customization.children?.map(child => {
			if (child.type === CustomizationType.McpServer) {
				const next = this._applyExplicitEnablement(child, this._getDesiredCustomization(child.id));
				changed ||= next !== child;
				return next;
			}
			const desiredEnabled = this._desiredEnabled(child);
			if (desiredEnabled === undefined || desiredEnabled === child.enabled) {
				return child;
			}
			changed = true;
			return { ...child, enabled: desiredEnabled };
		});
		return changed ? { ...customization, enabled, children } : customization;
	}

	private _resolveCustomizationForPublish<T extends Customization>(customization: T): T {
		return resolveCustomizationEnablement(
			this._customizationEnablementService,
			this._session,
			[this._projectForPublish(customization)],
			this._clientChildEnablement(),
			this._clientPlugins(),
		).customizations[0] as T;
	}

	private _desiredEnabled(customization: Customization | ChildCustomization): boolean | undefined {
		if (customization.type === CustomizationType.Hook && readCustomizationDiscoveryMeta(customization)?.hookType) {
			return customization.enabled;
		}
		const exact = this._getDesiredCustomization(customization.id);
		if (exact) {
			return exact.type === CustomizationType.Plugin || exact.type === CustomizationType.McpServer
				? isCustomizationEnabled(exact)
				: exact.enabled;
		}
		if (!this._directory) {
			return undefined;
		}
		for (const previousDirectory of this._previousDirectories) {
			const previousUri = rebaseUnder(URI.parse(customization.uri), this._directory, previousDirectory);
			if (!previousUri) {
				continue;
			}
			const previousId = customizationId(previousUri.toString(), customization.range);
			const previous = this._getDesiredCustomization(previousId);
			if (previous) {
				return previous.type === CustomizationType.Plugin || previous.type === CustomizationType.McpServer
					? isCustomizationEnabled(previous)
					: previous.enabled;
			}
		}
		return undefined;
	}

	private _applyExplicitEnablement<T extends Customization | ChildCustomization>(customization: T, desired: (Customization | ChildCustomization) | undefined): T {
		if (!desired || (desired.type !== CustomizationType.Plugin && desired.type !== CustomizationType.McpServer)) {
			return customization;
		}
		if (desired.enablement?.length) {
			const next: T & { enablement?: readonly CustomizationEnablement[] } = { ...customization, enablement: [...desired.enablement] };
			return next;
		}
		const next: T & { enablement?: readonly CustomizationEnablement[] } = { ...customization };
		delete next.enablement;
		return next;
	}

	private _getDesiredCustomization(id: string): Customization | ChildCustomization | undefined {
		const customizations = this._hostCustomizations();
		if (customizations !== this._indexedDesiredCustomizations) {
			this._indexedDesiredCustomizations = customizations;
			this._desiredCustomizationById.clear();
			for (const customization of customizations ?? []) {
				this._desiredCustomizationById.set(customization.id, customization);
				if (customization.type !== CustomizationType.McpServer) {
					for (const child of customization.children ?? []) {
						this._desiredCustomizationById.set(child.id, child);
					}
				}
			}
		}
		return this._desiredCustomizationById.get(id);
	}

	/**
	 * Projects a raw customization into its published form: applies reducer-backed
	 * per-session enablement, then overlays the latest
	 * known MCP runtime `state`/`channel` (see {@link mcpServerStates}).
	 * Every publish path runs customizations through this so enablement and
	 * live MCP state stay consistent. Object identity is preserved when
	 * neither step changes anything, keeping downstream equality checks
	 * stable.
	 */
	private _projectForPublish<T extends Customization>(customization: T): T {
		return withMcpServerLogsChannels(this._applyEnablement(applyMcpServerRuntimeStates(customization, this.mcpServerStates.get())), this._session.toString());
	}
}

/**
 * A per-(session, clientId) handle returned by
 * {@link CopilotAgent.getOrCreateActiveClient}. Reads/writes flow straight
 * through to the owning session's {@link ActiveClient} (the multi-client
 * container), so assigning `tools` / `customizations` updates only this
 * client's slice.
 */
class CopilotActiveClientHandle implements IActiveClient {
	constructor(
		private readonly _owner: ActiveClient,
		readonly clientId: string,
		readonly displayName: string | undefined,
	) { }

	get tools(): readonly ToolDefinition[] {
		return this._owner.toolSet.get(this.clientId);
	}
	set tools(tools: readonly ToolDefinition[]) {
		this._owner.toolSet.set(this.clientId, tools);
	}

	get customizations(): readonly ClientPluginCustomization[] {
		return this._owner.pluginController.clientInputs(this.clientId);
	}
	set customizations(customizations: readonly ClientPluginCustomization[]) {
		// Fire-and-forget: progress and the settled result flow out via the
		// controller's `onDidPublish` session actions, not the setter.
		this._owner.pluginController.sync(this.clientId, [...customizations]).catch(() => { /* logged inside sync */ });
	}
}

/**
 * Tracks per-session active client contributions (tools and plugins) across
 * potentially several active clients. Owns the session's
 * {@link SessionPluginController}, which is the authoritative source for both
 * the plugin snapshot (host + all clients + session-discovered) and
 * per-session action events, and the {@link ActiveClientToolSet} that merges
 * every client's tools. Disposing this tears down the controller and any disk
 * watchers it created.
 */
class ActiveClient extends Disposable {
	/**
	 * Live, multi-client registry of contributed tools. Shared by reference
	 * with the session's {@link CopilotAgentSession} so a window reload (new
	 * `clientId`, identical tools) is reflected at tool-call stamp time without
	 * restarting the SDK session, and so tool calls are attributed to the
	 * contributing client.
	 */
	readonly toolSet = new ActiveClientToolSet();

	public readonly pluginController: SessionPluginController;

	private readonly _handles = new Map<string, CopilotActiveClientHandle>();

	/** Host-published per-client chat membership, updated incrementally one exact chat at a time. */
	private readonly _chatsByClient = new Map<string, Set<string>>();

	/** Chats with authoritative membership; unknown chats are treated separately from "no contributors". */
	private readonly _knownChats = new Set<string>();

	private readonly _preferredClientByChat = new Map<string, string>();

	/**
	 * Connector-owned MCP servers the session's last live default chat published. Copilot Connectors are discovered
	 * only by a live SDK session, so these stay published while the session has none (for example once an unclaimed
	 * pre-warmed chat expires) instead of disappearing from whole-list publications.
	 */
	private _retainedConnectorMcpServers: readonly McpServerCustomization[] = [];

	get retainedConnectorMcpServers(): readonly McpServerCustomization[] {
		return this._retainedConnectorMcpServers;
	}

	/** Retains the Connector-owned servers of a live default chat that is going away, settled as stopped. */
	retainConnectorMcpServers(customizations: readonly Customization[]): void {
		this._retainedConnectorMcpServers = customizations.flatMap(customization => {
			if (customization.type !== CustomizationType.McpServer || readMcpServerConnectorName(customization) === undefined) {
				return [];
			}
			const { channel: _channel, children: _children, ...retained } = customization;
			return [{ ...retained, state: { kind: McpServerStatus.Stopped } }];
		});
	}

	constructor(
		private readonly _sessionUri: URI,
		pluginController: SessionPluginController,
		onDidSessionProgress: Emitter<AgentSignal>,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this.pluginController = this._register(pluginController);
		// Forward per-session publish events into the agent's progress
		// stream. This replaces the previous clientId-based routing.
		this._register(this.pluginController.onDidPublish(action => {
			onDidSessionProgress.fire({ kind: 'action', resource: this._sessionUri, action });
		}));
	}

	/** Adds `chat` to `clientId`'s membership and reports whether membership grew. */
	addClientChat(clientId: string, chat: URI): boolean {
		const chatKey = chat.toString();
		const chats = this._chatsByClient.get(clientId);
		if (chats?.has(chatKey)) {
			return false;
		}
		if (chats) {
			chats.add(chatKey);
		} else {
			this._chatsByClient.set(clientId, new Set([chatKey]));
		}
		this._knownChats.add(chatKey);
		return true;
	}

	/** Removes `chat` from `clientId` and reports whether that client now has no chats left. */
	removeClientChat(clientId: string, chat: URI): boolean {
		const chatKey = chat.toString();
		const chats = this._chatsByClient.get(clientId);
		if (!chats?.has(chatKey)) {
			return false;
		}
		chats.delete(chatKey);
		if (chats.size === 0) {
			this._chatsByClient.delete(clientId);
		}
		this._reindexKnownChats();
		return !this._chatsByClient.has(clientId);
	}

	/** Removes `chat` from every client, dropping clients left with no remaining chats. */
	removeChat(chat: URI): void {
		this._preferredClientByChat.delete(chat.toString());
		for (const clientId of [...this._chatsByClient.keys()]) {
			if (this.removeClientChat(clientId, chat)) {
				this.removeClient(clientId);
			}
		}
	}

	/** The exact chats `clientId` contributes to, as last published by the host. */
	clientChats(clientId: string): readonly string[] {
		return [...(this._chatsByClient.get(clientId) ?? [])];
	}

	/** Unknown chats are temporarily in scope for every client until the host publishes exact membership. */
	contributesTo(clientId: string, chatKey: string): boolean {
		return !this._knownChats.has(chatKey) || this._chatsByClient.get(clientId)?.has(chatKey) === true;
	}

	/** Whether any client currently publishes contributions for `chatKey`. */
	hasContributors(chatKey: string): boolean {
		return this._knownChats.has(chatKey);
	}

	/** Selects client tools for subsequent launches of this chat, without changing an in-flight snapshot. */
	setPreferredClient(chatKey: string, clientId: string | undefined): void {
		if (clientId) {
			this._preferredClientByChat.set(chatKey, clientId);
		} else {
			this._preferredClientByChat.delete(chatKey);
		}
	}

	/** Resolve the current owning window for filesystem requests, including after a reconnect. */
	clientIdForChat(chatKey: string): string | undefined {
		const preferred = this._preferredClientByChat.get(chatKey);
		if (preferred && this._handles.has(preferred) && this.contributesTo(preferred, chatKey)) {
			return preferred;
		}
		return [...this._handles.keys()].find(clientId => this.contributesTo(clientId, chatKey));
	}

	/**
	 * Resolve a window that explicitly contributes to `chatKey`. Unlike
	 * {@link clientIdForChat}, returns `undefined` when `chatKey` has no live
	 * contributors instead of falling back to another peer chat's window.
	 */
	explicitClientIdForChat(chatKey: string): string | undefined {
		if (!this._knownChats.has(chatKey)) {
			return undefined;
		}
		const preferred = this._preferredClientByChat.get(chatKey);
		if (preferred && this._handles.has(preferred) && this._chatsByClient.get(preferred)?.has(chatKey)) {
			return preferred;
		}
		return [...this._handles.keys()].find(clientId => this._chatsByClient.get(clientId)?.has(chatKey));
	}

	/** Client collisions prefer the chat's message sender; launch wiring resolves host collisions. */
	toolsForChat(chatKey?: string): readonly ToolDefinition[] {
		return this.toolSet.merged(chatKey === undefined ? undefined : this._preferredClientByChat.get(chatKey), clientId => chatKey === undefined || this.contributesTo(clientId, chatKey));
	}

	private _reindexKnownChats(): void {
		this._knownChats.clear();
		for (const chats of this._chatsByClient.values()) {
			for (const chatKey of chats) {
				this._knownChats.add(chatKey);
			}
		}
	}

	/** Get (or lazily create) the stable handle for `clientId`. */
	getOrCreateHandle(clientId: string, displayName: string | undefined): CopilotActiveClientHandle {
		let handle = this._handles.get(clientId);
		if (!handle) {
			handle = new CopilotActiveClientHandle(this, clientId, displayName);
			this._handles.set(clientId, handle);
		}
		return handle;
	}

	/** Drop a client's tool, customization, and membership state from this session. */
	removeClient(clientId: string): void {
		this._handles.delete(clientId);
		this.toolSet.delete(clientId);
		this._chatsByClient.delete(clientId);
		this._reindexKnownChats();
		this.pluginController.removeClient(clientId);
	}

	/**
	 * Builds the client/plugin/MCP snapshot a chat should advertise to its SDK
	 * session: the session's client tools and plugins, plus the customizations
	 * discovered for the chat's own `anchor` set (the published view's when omitted),
	 * and the chat's selected custom agent (see {@link SessionPluginController.withSelectedAgent}).
	 */
	async snapshot(chatKey?: string, anchor?: CustomizationAnchor, selectedAgentUri?: string): Promise<IActiveClientSnapshot> {
		return {
			tools: this.toolsForChat(chatKey),
			...await this.pluginController.withSelectedAgent(await this.pluginController.getAppliedCustomizations(anchor), anchor, selectedAgentUri),
			mcpServers: await this._getMcpServers(),
		};
	}

	/**
	 * The snapshot from the state already observed in memory, without awaiting
	 * pending customization syncs or re-scanning workspace MCP configuration.
	 */
	currentSnapshot(chatKey: string, anchor?: CustomizationAnchor, selectedAgentUri?: string): IActiveClientSnapshot {
		return {
			tools: this.toolsForChat(chatKey),
			...this.pluginController.currentWithSelectedAgent(this.pluginController.currentAppliedCustomizations(anchor), anchor, selectedAgentUri),
			mcpServers: this._currentMcpServers(),
		};
	}

	configuredMcpServers(): AgentHostMcpServers {
		return this._currentMcpServers();
	}

	private async _getMcpServers(): Promise<AgentHostMcpServers> {
		return this._currentMcpServers();
	}

	private _currentMcpServers(): AgentHostMcpServers {
		const servers = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpServersConfigKey) ?? {};
		return structuredClone(servers);
	}

	/** An equivalent relocation keeps the session on its applied roots, which plugin cache eviction can delete. */
	private async _hasEvictedRelocatedRoot(applied: readonly ICopilotPluginInfo[], current: readonly ICopilotPluginInfo[]): Promise<boolean> {
		const relocated = applied.flatMap((plugin, index) => {
			const root = plugin.pluginDir ?? plugin.resourceDir;
			return root && !isEqual(root, current[index]?.pluginDir ?? current[index]?.resourceDir) ? [root] : [];
		});
		const exists = await Promise.all(relocated.map(root => this._fileService.exists(root)));
		return exists.includes(false);
	}

	/** Reports the first changed plugin or MCP contribution without including its contents. */
	async getRestartReason(snap: IActiveClientSnapshot, chatKey?: string, current?: IActiveClientSnapshot, anchor?: CustomizationAnchor): Promise<CopilotSessionRefreshReason | undefined> {
		current ??= await this.snapshot(chatKey, anchor);
		const component = !parsedPluginsEqual(snap.plugins, current.plugins) ? 'plugins'
			: !equals(snap.nativeAgents ?? [], current.nativeAgents ?? []) ? 'nativeAgents'
				: !arrayEquals(snap.discoveredAgents, current.discoveredAgents, discoveredResourceEquals) ? 'discoveredAgents'
					: !arrayEquals(snap.additionalRootInstructions, current.additionalRootInstructions, discoveredResourceEquals) ? 'additionalRootInstructions'
						: await this._hasEvictedRelocatedRoot(snap.plugins, current.plugins) ? 'evictedRelocatedRoot'
							: undefined;
		if (component) {
			const [appliedCount, currentCount] = component === 'discoveredAgents' ? [snap.discoveredAgents.length, current.discoveredAgents.length]
				: component === 'nativeAgents' ? [snap.nativeAgents?.length ?? 0, current.nativeAgents?.length ?? 0]
					: component === 'additionalRootInstructions' ? [snap.additionalRootInstructions.length, current.additionalRootInstructions.length]
						: [snap.plugins.length, current.plugins.length];
			this._logService.info(`[Copilot:${AgentSession.id(this._sessionUri)}] Session customization changed: component=${component}, appliedCount=${appliedCount}, currentCount=${currentCount}`);
			return 'clientPluginsChanged';
		}
		if (!equals(snap.mcpServers, current.mcpServers)) {
			return 'rootMcpServersChanged';
		}
		return undefined;
	}
}

/** URI path and serialization caches are not customization changes. */
function discoveredResourceEquals(a: IParsedAgent | IParsedRule, b: IParsedAgent | IParsedRule): boolean {
	const { uri: aUri, ...aData } = a;
	const { uri: bUri, ...bData } = b;
	return isEqual(aUri, bUri) && equals(aData, bData);
}
