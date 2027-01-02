/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { compactAutoModeResolved, compactContextAttribution, createLocalModelTurnExecutionMeta, isAiCreditsStatus, readUsageInfoMeta, type UsageInfoMeta } from '../../common/meta/agentUsageMeta.js';
import type { ILocalTurnExecution } from '../../common/localModel.js';
import type { ILocalModelDirectRequestWait } from './localModelBridge/localModelProvider.js';
import type { AttributedPermissionResult, CopilotClient, CopilotSession, CurrentToolMetadata, ElicitationContext, ElicitationFieldValue, ElicitationHandlerResult, ElicitationSchema, ElicitationSchemaField, ExitPlanModeCompletedData, ExitPlanModeRequest, ExitPlanModeResult, JsonValue, MessageOptions, NextActionPredictionOptions, NextActionPredictionSnapshot, MessageSource, PermissionDecisionSource, PermissionHandler, PermissionMode, PermissionRequest, PermissionRequestResult, PermissionResult, CreateSessionOptions, SessionEvent, SessionEventPayload, SessionHooks, SessionMode as CopilotSdkMode, Tool, ToolInvocation, ToolResultObject, McpServerStatus as SdkMcpServerStatus } from '@microsoft/copilot-sdk';
import { attributePermissionResult, isPermissionDeniedKind, permissionResultToConfirmKind } from './copilotPermissionAttribution.js';
import { attributePromptResult } from './copilotPromptAttribution.js';
import { McpSkillCacheWriter } from '../shared/mcpSkillCache.js';
import { parseCopilotMcpSkillConsentRequest, type ICopilotMcpSkillConsentRequest } from './copilotMcpSkillConsent.js';
import { createHash } from 'crypto';
import { realpath as fsRealpath } from 'fs';
import { cp, rm } from 'fs/promises';
import { promisify } from 'util';
import { DeferredPromise, disposableTimeout, firstParallel, raceCancellation, raceCancellationError, raceTimeout, RunOnceScheduler, Sequencer, SequencerByKey, Throttler, timeout } from '../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { CancellationError, getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { escapeMarkdownSyntaxTokens } from '../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap, DisposableStore, dispose, type IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { getMediaMime } from '../../../../base/common/mime.js';
import { Schemas } from '../../../../base/common/network.js';
import { isAuthorizationProtectedResourceMetadata } from '../../../../base/common/oauth.js';
import { equals, safeStringify } from '../../../../base/common/objects.js';
import { waitForState } from '../../../../base/common/observable.js';
import { isAbsolute } from '../../../../base/common/path.js';
import { basename, extname, extUriBiasedIgnorePathCase, isEqual, normalizePath } from '../../../../base/common/resources.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { splitLinesIncludeSeparators } from '../../../../base/common/strings.js';
import { hasKey, isDefined, isObject, isString, type Mutable } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { FileOperationResult, FileSystemProviderCapabilities, IFileService, toFileOperationResult } from '../../../files/common/files.js';
import { gitHubMcpServerUrl } from '../../../github/common/githubEndpoints.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService, LogLevel } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { AgentHostCopilotExecutionSubagentEnabledSettingId, AgentHostCopilotExecutionSubagentModelSettingId, AgentHostCopilotMemoryModeSettingId, AgentHostCopilotProgressUpdatesPromptSettingId, CopilotCliConfigKey, CopilotCliVSCodeAssignmentContextKey, copilotCliConfigSchema, isCopilotHydraFusionModelId } from '../../common/copilotCliConfig.js';
import { logSettingExperimentTrigger } from '../../../telemetry/common/experimentTrigger.js';
import { withCustomizationEnablement } from '../../common/customizationEnablement.js';
import { isAutoModeRoutingTier, isSupportedAutoModeTier, type IAutoModeTierSupport } from '../../common/autoModeTiers.js';
import { getPlanActionDescription, type ChatInputRequestWithPlanReview, type IAgentHostPlanReviewAction } from '../../common/agentHostPlanReview.js';
import { ChatInputRequestPurpose, withChatInputRequestPurpose } from '../../common/meta/agentChatInputRequestMeta.js';
import type { AgentChatInputResponseSource, IAgentChatInputResponseMeta } from '../../common/meta/agentChatInputResponseMeta.js';
import { createShellAuthenticationRequest } from '../../common/meta/agentShellAuthenticationMeta.js';
import { AgentSystemNotificationKind, AgentSystemNotificationSeverity, toAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { canStopBackgroundWork, toStoppableBackgroundWorkMeta } from '../../common/meta/agentHostBackgroundWorkStopMeta.js';
import { readCopilotShellAttachment, readCopilotShellId, toCopilotBackgroundShellMeta } from '../../common/meta/copilotBackgroundWorkMeta.js';
import { SAVE_SANDBOX_PATH, SAVE_SESSION_SANDBOX_PATH, SAVE_WORKSPACE_SANDBOX_PATH, SESSION_SANDBOX_PATHS_CHANGED, type ISandboxPathGrant } from '../../common/sandboxPathGrant.js';
import { getSessionPathDisplay, type ISessionPathDisplay, type ISessionPathRoot } from '../../common/sessionPathDisplay.js';
import { getCopilotBrowserSandboxNetworkRestrictions } from './copilotSandboxPolicy.js';
import { AgentHostAssistedApprovalInstructionsConfigKey, AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostGlobalAutoApproveEnabledConfigKey, AgentHostAutoReplyAnswer, AgentHostAutoReplyEnabledConfigKey, AgentHostComputerUseEnabledConfigKey, AgentHostDisableRepoInfoTelemetryConfigKey, AgentHostExtensionPermissionApprovalsConfigKey, AgentHostMcpConnectorsEnabledConfigKey, AgentHostMcpSkillsServerApprovalsConfigKey, AgentHostMcpSamplingAllowedServersConfigKey, AgentHostMcpToolRoutingEnabledConfigKey, platformRootSchema, platformSessionSchema, type IAgentHostWorkspaceTrust } from '../../common/agentHostSchema.js';
import { copilotConnectorRecoveryAction, copilotConnectorServers, reconcileCopilotConnectors, type ICopilotConnectorServer, type ICopilotConnectorServers } from './copilotConnectors.js';
import { copilotConnectorsScope } from '../../../github/common/connectors/connectors.js';
import { createUnknownAgentHostClientTelemetryContext, type IAgentHostClientTelemetryContext, type IAgentProviderSendStageRecorder } from '../../common/agentHostTelemetry.js';
import { measureAgentProviderOperation } from '../../common/agentHostProviderTiming.js';
import type { AgentMessageProvenance } from '../../common/agentMessageProvenance.js';
import { AgentApprovalRequirement, type AgentCanvasDefinitionSnapshot, isUserPermissionDecision, AgentModelSourceUnavailableError, AgentSession, type IAgentChatOwnerRef, type IAgentExtensionInfo, type IAgentManagedPluginRetryEntry, COPILOT_CLI_AGENT_PROVIDER_ID, AgentSignal, AgentWorkingDirectoryChangedError, AuthenticateParams, IMcpNotification, subagentChatTitle, type AgentCanvasExtensionSource, type AgentCanvasOpenFailure, type AgentExtensionStatus, type AgentSubagentTaskModelSource, type AgentTurnProviderCallState, type IAgentCanvasCloseRequest, type IAgentCanvasOpenRequest, type AgentCanvasOpenAnswer, type AgentCanvasOpenResult, AgentExtensionConsentOption, type IAgentExtensionConsentRequest, type IAgentPendingMessageSender, type IAgentPermissionResponseContext, type IAgentTelemetryContext, type IAgentToolPendingConfirmationSignal, type IAgentTurnDiagnosticSnapshot, type IAgentTurnTokenUsage } from '../../common/agent.js';
import { isReasoningEffortLevel } from '../../common/reasoningEffort.js';
import { CopilotReasoningTiming } from './copilotReasoningTiming.js';
import { agentModelConfigurationMetaKey, IAgentRuntimeModelConfiguration, readAgentRuntimeModelConfiguration } from '../../common/meta/agentModelConfigurationMeta.js';
import { agentModelConfigurationReportKey, type IAgentModelConfigurationReport } from '../../common/agentModelConfiguration.js';
import { createCopilotModelConfigurationReport } from './copilotManagedModelConfiguration.js';
import { ObservedTokenUsage } from './observedTokenUsage.js';
import { IAgentHostGitService, META_DIFF_BASE_BRANCH } from '../../common/agentHostGitService.js';
import { stripRedundantCdPrefix } from '../../common/commandLineHelpers.js';
import { getToolCallDurationMs, readToolCallMeta, toToolCallMeta, type IToolCallMeta, type IToolCallUiMeta, type IToolSearchCandidate } from '../../common/meta/agentToolCallMeta.js';
import { readAgentToolOrigin } from '../../common/meta/agentToolDefinitionMeta.js';
import { OtelData, type IOtlpLogRecord, type OtelAttributeValue, type OtlpLogLevelName } from '../../common/otlp/otlpLogEmitter.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { CopilotSessionApprovalPolicy, fromCopilotPermissionMode, isWithheldClientTool } from './copilotApprovalPolicy.js';
import { isShellInitScriptList, type IShellInitScript } from '../../common/shellInitScript.js';
import { SEMANTIC_SEARCH_TOOL_NAME } from '../../common/semanticSearchConstants.js';
import { CopilotConnectorToolName } from '../../common/copilotConnectorToolNames.js';
import { resolveCopilotConfigSlashCommandOnSend } from '../../common/copilotConfigSlashCommands.js';
import { STREAMING_TOOL_DISPLAY_INTERVAL_MS, streamingToolDisplayText } from '../../common/streamingToolCallDisplay.js';
import { isAgentFeedbackAnnotationsAttachment, renderAgentFeedbackAnnotationsAttachment } from '../../common/meta/agentFeedbackAttachments.js';
import { isHostSnapshotAttachment, readAttachmentSourceUri, readHostSnapshotAttachmentMeta } from '../../common/meta/agentSnapshotAttachmentMeta.js';
import { ISessionDatabase, ISessionDataService, MAX_TERMINAL_OUTPUT_BYTES } from '../../common/sessionDataService.js';
import { IAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { BackgroundWorkKind, ConfirmationOptionKind, MessageAttachmentKind, ToolCallContributorKind, type BackgroundWork, type FileEdit, type MessageAttachment, type MessageResourceAttachment, type ModelSelection, type SystemNotificationResponsePart, type ToolCallContributor, type ToolDefinition } from '../../common/state/protocol/state.js';
import { ActionType, isChatAction, type ChatAction, type ChatToolCallReadyAction, type SessionAction } from '../../common/state/sessionActions.js';
import { subagentChatUri } from '../../common/agentHostChatMinting.js';
import { MessageKind, ResponsePartKind, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, ToolCallCancellationReason, ToolCallConfirmationReason, ToolCallRiskAssessmentKind, ToolCallRiskAssessmentStatus, ToolCallStatus, ToolResultContentType, TurnState, buildSubagentSessionUri, createErrorResponsePart, isHostNoticeTurn, isSubagentSession, lastAttributableTurnId, type CanvasState, type Customization, type Message, type PendingMessage, type ResponsePart, type ChatInputAnswer, type ChatInputOption, type ChatInputQuestion, type ChatInputRequest, type ToolCallResult, type ToolResultContent, type ToolResultTerminalContent, type Turn, type ITurnTokenTotal, type UsageInfo, type IContextAttributionData, type ISessionPromptCacheState } from '../../common/state/sessionState.js';
import { buildCanvasUri } from '../../common/canvasUri.js';
import { IAgentConfigurationService, type IAgentChatConfigurationChangeEvent, type IAgentChatConfigurationTarget } from '../agentConfigurationService.js';
import { CopilotSessionWrapper, type CopilotProvisionalFusionStreamEvent, type ICopilotByokSessionConfig, type ICopilotModelCallFinishedEvent } from './copilotSessionWrapper.js';
import { allowCopilotSdkExecution, restoreDeferredCopilotSdkExecution } from './copilotSessionExecutionMarker.js';
import { getCopilotSdkToolResourceUri } from './copilotSdkMeta.js';
import { getModelSourceDefaultReasoningEffort, isModelSourceModelId, omitsReasoningSummary, registersModelSourceModel } from './copilotModelSources.js';
import { isAutoModel } from './modelIdentifiers.js';
import { readAgentCustomizationMeta } from '../../common/meta/agentCustomizationMeta.js';
import { areCopilotCustomAgentHooksTrusted, clientToolNamesFromSnapshot, composeByokSessionConfig, findLocalModelDirectFamily, getCopilotAgentCustomization, getCopilotWorkingDirectoryTrust, isCopilotSessionTelemetryEnabled, isMcpServerExplicitlyProjected, resolveCopilotSessionManagedSettings, toSessionConfigMcpServers, type CopilotChatSurface, type CopilotSessionLaunchPlan, type IActiveClientSnapshot, type ICopilotClientToolConfiguration, type ICopilotSessionLauncher, type ICopilotSessionRuntime } from './copilotSessionLauncher.js';
import { findOwnedMcpInstallationId } from './customizations/copilotCustomizationInstallations.js';
import type { ICopilotCreatedWorktree, ICopilotProjectExtensionTrustReconciliation } from './copilotProjectExtensionLaunchPolicy.js';
import { createCopilotToolSearchTool, type CopilotToolSearchArgs } from './copilotToolSearchTool.js';
import { CLIENT_TOOL_SEARCH_REFERENCE_NAME, describeToolSearchResult, NON_DEFERRED_CLIENT_TOOL_NAMES, RUNTIME_TOOL_SEARCH_TOOL_NAME } from './toolSearchDeferral.js';
import { ActiveClientToolSet, structuralToolsEqual } from '../activeClientState.js';
import { IAgentHostClientConnectionService } from '../agentHostClientConnectionService.js';
import { readCanvasIcon, withCanvasIcon } from '../../common/meta/agentCanvasIconMeta.js';
import { CopilotCanvasIconLoader } from './copilotCanvasIcons.js';
import { AgentHostTelemetryReporter, toInitiatorTelemetry, type CanvasHostOpenOutcome, type IAgentHostEventClassification, type IAgentHostEventTelemetry, type ICanvasExtensionsReadyEvent, type ICanvasHostOpenEvent } from '../agentHostTelemetryReporter.js';
import { AgentHostRepoInfoTelemetry, resolveRepoInfoRemote } from '../agentHostRepoInfoTelemetry.js';
import { IAgentHostGitHubEndpointService } from '../agentHostGitHubEndpointService.js';
import { PendingRequestRegistry } from '../../common/pendingRequestRegistry.js';
import { buildCopilotSystemNotification, getCopilotSubagentDisplayNames } from './copilotSystemNotification.js';
import { parseLeadingSlashCommand } from '../../common/agentHostSlashCommand.js';
import type { IUnsandboxedCommandConfirmationRequest, ShellManager } from './copilotShellTools.js';
import { NonPtyShellTerminalStreams, type INonPtyShellToolCompletion } from './copilotNonPtyShellTerminals.js';
import { readCopilotSessionEvents, restoreStoredShellOutputs } from './copilotSessionHistory.js';
import { CopilotGrepSearchNudge } from './copilotGrepSearchNudge.js';
import { createHookFailureNotification, createHookWarningNotification, createPromptBlockedNotification, CopilotHookWarnings } from './copilotHookNotices.js';
import { CopilotHookToolDenials } from './copilotHookToolDenials.js';
import { CopilotSessionSandbox } from './copilotSessionSandbox.js';
import { reportCopilotRuntimeRestart, type CopilotRuntimeMutation, type CopilotRuntimeRestartEvent } from './copilotRuntimeRestartTelemetry.js';
import type { CopilotSandboxCertificate } from './copilotSandboxCertificate.js';
import type { IAgentServerToolDefinition, IAgentServerToolHost } from '../../common/agentServerTools.js';
import { AGENT_MERGE_GITHUB_TOOL_RESTRICTION, getAgentMergeGitHubToolRestriction, isAgentMergeRestrictedMcpServer, isCopilotMcpToolName } from '../shared/agentMergeToolRestrictions.js';
import { GITHUB_MCP_SERVER_NAME } from '../shared/githubMcpServer.js';
import { AgentHostBrowserUseEnabledSettingId, AgentHostComputerUseEnabledSettingId, AgentHostGitHubMcpServerEnabledSettingId } from '../../common/agentService.js';
import { BROWSER_USE_PLUGIN_NAME } from './copilotBrowserUsePlugin.js';
import { COMPUTER_USE_PLUGIN_NAME } from './copilotComputerUsePlugin.js';
import { CopilotComputerUseActivation } from './copilotComputerUseActivationTool.js';
import { reportComputerUseActivation, reportComputerUseState } from './copilotComputerUseTelemetry.js';
import { classifyComputerUsePrompt, type CopilotComputerUsePermissionSetup, type ICopilotComputerUseSetupChat, type IComputerUsePermissionPrompt } from './copilotComputerUsePermissionSetup.js';
import { CopilotToolName, getEditFilePaths, getInvocationMessage, getPastTenseMessage, getPermissionDisplay, getSandboxPathGrantConfirmation, getSdkImageGenerationMetadata, getToolIntention, getShellLanguage, getStreamingInvocationMessage, getSubagentMetadata, getPhaseTaskCompleteMarkdown, getTaskCompleteMarkdown, getToolDisplayName, getToolInputString, getToolKind, getToolSummaryInputContract, getViewedResourceType, getSdkToolCallError, isAgentCoordinationTool, isCopilotSdkToolOutputFile, isEditTool, isHiddenTool, isShellHelperTool, isShellTool, isTaskCompleteTool, parseCopilotStreamingToolInput, synthesizeSkillToolCall, tryStringify, getAssistedApprovalNotice, type TaskCompletionReview } from './copilotToolDisplay.js';
import { imageGenerationToolMetaKey } from '../../common/meta/agentImageGenerationMeta.js';
import { COPILOT_VIRTUAL_SESSION_STATE_PATH, copilotSdkPathToUri, createCopilotSdkPathMapper, resolveCopilotSdkPath, toCopilotWorkspace, type ICopilotSdkPathMapper } from './copilotWorkspace.js';
import { toAgentClientUri } from '../../common/agentClientUri.js';
import { FileEditTracker } from '../shared/fileEditTracker.js';
import { IAgentHostToolSearchService } from '../shared/agentHostToolSearchService.js';
import { ICopilotApiService, resolveCopilotChatTelemetryContext, type IRestrictedTelemetryContext } from '../shared/copilotApiService.js';
import type { IAgentHostRestrictedTelemetryContext } from '../agentHostRestrictedTelemetry.js';
import { buildChatErrorInfoFromCopilotSdkFields, createStaticContextBlockedError, isCopilotSdkHookError, STATIC_CONTEXT_BLOCKED_WARNING_TYPE } from './copilotSdkChatError.js';
import { getMcpSkillCustomizationUri, getMcpSkillName } from '../../common/agentHostCustomizationUri.js';
import { CopilotMcpServerLogs } from './copilotMcpServerLogs.js';
import { applyMcpServerRuntimeStates, buildMcpChannel, buildMcpTopLevelCustomizationId, getMcpServerCustomizations, McpCustomizationController, mcpSkillDisplayName, type IMcpServerProvenance, type IMcpSkill, type ISdkMcpServer } from '../shared/mcpCustomizationController.js';
import { getSdkMcpServerEnablement, publishedCustomizationEnablement, resolveCustomizationEnablement, targetForMcpServer, targetForMcpSkill } from '../shared/customizationEnablementGate.js';
import { readCustomizationDiscoveryMeta } from '../../common/meta/customizationDiscoveryMeta.js';
import { appendSdkToolResultContent, getSdkMcpResultMeta, getSdkToolResultContent, getSdkToolResultText, mapSessionEvents, persistSdkToolResultResources } from './mapSessionEvents.js';
import { getCopilotCompletionReferences, storeCopilotCompletionReferences, type ICopilotCompletionReference } from './copilotCompletionReferenceHistory.js';
import { withPermissionDiff } from '../../common/meta/agentPermissionRequestMeta.js';
import { COPILOT_FUSION_PHASE_AGENT_NAME, CopilotFusionProgress, formatFusionReviewContent, getFusionPhaseToolCallId, isProvisionalFusionConversationEvent, type CopilotFusionEvent, type FusionPhasePresentation, type ICopilotFusionProgressUpdate } from './copilotFusionProgress.js';
import { CopilotFusionRequestCorrelation, getFusionEventKey, getFusionEventSdkTurnId, isSyntheticUserMessage } from './copilotFusionEventIdentity.js';
import { toCopilotMessageSource, toCopilotMessageSourceOptions } from './copilotMessageSource.js';
import { CopilotFusionMessageChunks, isLastAssistantMessageChunk } from './copilotFusionMessageChunks.js';
import { addAttachmentDisplayKindToMimeType, addSimpleAttachmentDisplayKindToMimeType } from './copilotAttachmentUtils.js';
import { appendGeneratedImagePaths, GENERATED_IMAGE_PRESENTATION_CONTEXT, getGeneratedImages, saveGeneratedImages } from './copilotGeneratedImages.js';
import { buildPendingEditContentUri } from './pendingEditContentStore.js';
import { IAgentHostCustomizationEnablementService } from '../agentHostCustomizationEnablementService.js';
import { describeDiscardedFileEdits, IAgentHostFileEditCoordinator } from '../agentHostFileEditCoordinator.js';
import { IAgentHostPromptCache } from '../agentHostPromptCache.js';
import { IAgentHostStorageService } from '../agentHostStorageService.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { CustomizationEnablementKind, CustomizationType, McpAuthRequiredReason, McpServerStatus, type McpAuthRequirement, type McpServerCustomization, type McpServerState } from '../../common/state/protocol/channels-session/state.js';
import { AhpErrorCodes, isMcpServerAuthenticateTarget, ProtocolError } from '../../common/state/sessionProtocol.js';
import type { IAgentHostScopedCredential } from '../../common/agentHostCredentials.js';
import type { ErrorInfo, ProtectedResourceMetadata } from '../../common/state/protocol/common/state.js';
import { CopilotSlashCommandProvider } from './copilotSlashCommandProvider.js';
import { CopilotMcpToolRoutingCache, getMcpRoutingCacheKey, getMcpRoutingProxyName, type ICopilotMcpRoutingServer, type ICopilotMcpRoutingTool } from './copilotMcpToolRoutingCache.js';
import { readMcpRoutingServers, readMcpServerSource, withMcpRoutingServers } from '../../common/meta/mcpCustomizationMeta.js';
import { readRuntimePluginEnablement } from '../../common/meta/pluginEnablementMeta.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../agentHostStateManager.js';
import { type CopilotPluginReloadReason, getCopilotCustomizationCommandHandler, installCopilotPlugin, type ICopilotMcpCommandServer, type ICopilotPluginCommandApi, removeCopilotPluginMarketplace } from './copilotCustomizationCommandDisplay.js';
import { CopilotPluginMutationQueue } from './copilotPluginMutationQueue.js';
import { toCopilotMcpServerConfiguration } from '../../../mcp/common/mcpCopilotConfiguration.js';
import { resolveMcpServerWorkingDirectory } from '../shared/mcpServerWorkingDirectory.js';
import { renderCopilotSlashCommandOutput, type RuntimeSlashCommandInfo } from './copilotSlashCommand.js';
import { CopilotSandboxPolicyDisplay } from './copilotSandboxPolicyDisplay.js';
import { toSlashCommandResourceMeta } from '../../common/meta/agentSlashCommandOutputMeta.js';
import { createCopilotFailureCorrelation, reportCopilotModelCallFailure, reportCopilotSdkSessionError } from './copilotFailureTelemetry.js';
import { CopilotMcpUsageTelemetry, reportCopilotMcpAuthentication, reportCopilotMcpRoutingFailure, type McpRoutingFailureCategory } from './copilotMcpUsageTelemetry.js';
import { reportCopilotFusionPhase, type CopilotFusionPhaseEvent } from './copilotFusionPhaseTelemetry.js';
import { reportCopilotTodoStoreOperation } from './copilotTodoStoreTelemetry.js';
import { ModelCallTurnCorrelation } from './modelCallTurnCorrelation.js';
import { TurnInteractionCorrelation, type ISteeringTurnContext } from './turnInteractionCorrelation.js';
import { appliedSteerMessage, AutomaticAnswers, isNextActionPredictionSteer, CopilotNextActionPredictionBridge, nextActionPredictionOptions, nextActionPredictionOptionsUpdate, type CopilotNextActionPredictionHub } from './copilotNextActionPrediction.js';
import { readNextActionSuggestion, type INextActionSuggestionTake } from '../../common/meta/agentNextActionPredictionMeta.js';
import { CompactionTurnCorrelation } from './compactionTurnCorrelation.js';
import { getTelemetryChatIdentity } from '../../common/agentTelemetryCorrelation.js';
import { CopilotSubagentTracking } from './copilotSubagentTracking.js';
import { getCopilotSkillTelemetry } from './copilotSkillTelemetry.js';
import { agentModelCallMetaKey, readAgentModelCallDiagnostics } from '../../common/meta/agentModelCallMeta.js';

type CopilotSdkAttachment = Required<MessageOptions>['attachments'][number];

/** Raster image MIME types that the Copilot runtime materializes natively from `type: 'blob'`. */
const COPILOT_SDK_BINARY_IMAGE_MIME_TYPES = new Set([
	'image/png',
	'image/jpeg',
	'image/jpg',
	'image/gif',
	'image/webp',
	'image/bmp',
	'image/tiff',
	'image/x-icon',
	'image/heic',
	'image/heic-sequence',
	'image/heif',
	'image/heif-sequence',
	'image/avif',
]);

/** Native document MIME types accepted by the Copilot runtime's `type: 'blob'` transport, by extension. */
const COPILOT_SDK_NATIVE_DOCUMENT_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
	'.doc': 'application/msword',
	'.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'.odt': 'application/vnd.oasis.opendocument.text',
	'.pdf': 'application/pdf',
	'.ppt': 'application/vnd.ms-powerpoint',
	'.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	'.rtf': 'application/rtf',
	'.xls': 'application/vnd.ms-excel',
	'.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const COPILOT_SDK_NATIVE_DOCUMENT_MIME_TYPES = new Set(Object.values(COPILOT_SDK_NATIVE_DOCUMENT_MIME_BY_EXTENSION));
const COPILOT_SDK_INLINE_TEXT_BLOB_MIME_TYPES = new Set([
	'application/json',
	'application/xml',
	'application/x-yaml',
	'application/javascript',
	'message/rfc822',
]);
const COPILOT_SDK_INLINE_TEXT_BLOB_MAX_BYTES = 4 * 1024 * 1024;
const COPILOT_SDK_NATIVE_DOCUMENT_BLOB_MAX_BYTES = 32 * 1024 * 1024;

function normalizeAttachmentMimeType(mimeType: string | undefined): string | undefined {
	const base = mimeType?.split(';', 1)[0].trim().toLowerCase();
	return base || undefined;
}

function isCopilotInlineTextBlobMimeType(mimeType: string): boolean {
	return mimeType.startsWith('text/') || COPILOT_SDK_INLINE_TEXT_BLOB_MIME_TYPES.has(mimeType);
}

function isUtf8TextBytes(bytes: Uint8Array): boolean {
	for (let i = 0; i < bytes.byteLength; i++) {
		if (bytes[i] === 0) {
			return false;
		}
	}
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		return true;
	} catch {
		return false;
	}
}
type GitHubCredentialsUpdateResult = Awaited<ReturnType<CopilotSession['rpc']['gitHubAuth']['setCredentials']>>;
type McpAuthHandler = NonNullable<NonNullable<CreateSessionOptions['mcp']>['onAuthRequest']>;
type McpAuthRequest = Parameters<McpAuthHandler>[0];
type McpAuthResult = Awaited<ReturnType<McpAuthHandler>>;
type UserMcpServers = Awaited<ReturnType<CopilotClient['rpc']['mcp']['config']['list']>>['servers'];
type CopilotSdkExecutionOutcome<T> = { readonly kind: 'executed'; readonly value: T } | { readonly kind: 'skipped' };

interface IClientToolSdkPolicy {
	readonly overridesBuiltInTool?: true;
	readonly skipPermission?: true;
}

const DEFAULT_CLIENT_TOOL_SDK_POLICY: IClientToolSdkPolicy = {};

/**
 * Runtime tools that take precedence over a client tool of the same name (such as the GitHub Pull Requests extension's
 * `create_pull_request`). A trusted client tool under one of these names is forwarded to the SDK, and its calls routed
 * to a client, only once the launched runtime has initialized its tools without one of that name; until then it is
 * withheld. An MCP App tool under one of these names is always withheld.
 */
const RUNTIME_OWNED_TOOL_NAMES: ReadonlySet<string> = new Set([CopilotToolName.CreatePullRequest]);

const CLIENT_TOOL_SDK_POLICIES: ReadonlyMap<string, IClientToolSdkPolicy> = new Map<string, IClientToolSdkPolicy>([
	[SEMANTIC_SEARCH_TOOL_NAME, { overridesBuiltInTool: true, skipPermission: true }],
	// Listing connectors is read-only. A connector suggestion always asks the user on the client, and a runtime
	// permission prompt would turn the user's decline into a generic denial instead of the tool's result.
	[CopilotConnectorToolName.List, { skipPermission: true }],
	[CopilotConnectorToolName.Suggest, { skipPermission: true }],
	// Forwarded only when the runtime has no visible tool of the name. It may still have one its tool filter hides, and
	// the runtime rejects a client tool that clashes with any built-in unless it overrides it.
	...[...RUNTIME_OWNED_TOOL_NAMES].map(name => [name, { overridesBuiltInTool: true }] as const),
]);

function readSubagentTaskModelSource(data: object): AgentSubagentTaskModelSource | undefined {
	// Runtime 1.0.84-2 emits taskModelSource before SDK 1.0.13 declares it; remove this cast once the generated SDK type includes it.
	const source = (data as { taskModelSource?: unknown }).taskModelSource;
	switch (source) {
		case 'task_argument':
		case 'subagent_configuration':
		case 'custom_agent_definition':
		case 'unset':
			return source;
		default:
			return undefined;
	}
}

/** The runtime-reported Auto tier, only while the model is Auto; never inferred or defaulted. `support` is the chat's catalog's tiers. */
function getCommittedAutoTier(model: string | undefined, autoTier: unknown, support: IAutoModeTierSupport | undefined): string | undefined {
	return isAutoModel(model) && (isAutoModeRoutingTier(autoTier) || isSupportedAutoModeTier(autoTier, support)) ? autoTier : undefined;
}

/** How the runtime settled an Auto resolution, for the info log: identifiers, flags and numbers only; `''` when none were reported. */
function formatAutoModeRoutingForLog(data: { readonly routingMethod?: string; readonly predictedLabel?: string; readonly stickyOverride?: boolean; readonly chosenShortfall?: number; readonly fallback?: boolean }): string {
	const identifier = (value: string | undefined) => value === undefined ? undefined : /^[A-Za-z0-9._:-]{1,64}$/.test(value) ? value : 'other';
	const fields = [
		['routingMethod', identifier(data.routingMethod)],
		['predictedLabel', identifier(data.predictedLabel)],
		['stickyOverride', data.stickyOverride],
		['chosenShortfall', typeof data.chosenShortfall === 'number' && Number.isFinite(data.chosenShortfall) ? data.chosenShortfall : undefined],
		['fallback', data.fallback],
	].filter(([, value]) => value !== undefined);
	return fields.length ? ` [${fields.map(([key, value]) => `${key}=${value}`).join(', ')}]` : '';
}

/** A known tier, or the pending runtime read for the configuration in effect when it was captured. */
type AutoTierSnapshot = string | undefined | Promise<string | undefined>;

const AUTO_TIER_READ_TIMEOUT = 5_000;

/** The runtime-reported HydraFusion model, only when it is one of the known HydraFusion models; never inferred from the picker. */
function getHydraFusionModel(syntheticModel: string | undefined): string | undefined {
	return isCopilotHydraFusionModelId(syntheticModel) ? syntheticModel : undefined;
}

function getClientToolSdkPolicy(tool: ToolDefinition | undefined): IClientToolSdkPolicy {
	return tool && readAgentToolOrigin(tool) !== 'mcpApp'
		? CLIENT_TOOL_SDK_POLICIES.get(tool.name) ?? DEFAULT_CLIENT_TOOL_SDK_POLICY
		: DEFAULT_CLIENT_TOOL_SDK_POLICY;
}

/** Whether the client tool may take a runtime-owned name once the runtime turns out to have no tool of that name. */
function isRuntimeOwnedFallbackTool(tool: ToolDefinition): boolean {
	return RUNTIME_OWNED_TOOL_NAMES.has(tool.name) && readAgentToolOrigin(tool) !== 'mcpApp';
}

/**
 * How a server tool loads: deferred behind tool search unless it sets `deferLoading: false` or tool search is off, and
 * then advertised with its deferred-only schema.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getServerSdkToolLoading(def: IAgentServerToolDefinition, toolSearchActive: boolean): Pick<Tool<any>, 'parameters' | 'defer'> {
	const deferred = def.deferLoading !== false && toolSearchActive;
	return {
		parameters: (deferred ? def.deferredInputSchema : undefined) ?? def.inputSchema ?? { type: 'object', properties: {} },
		defer: deferred ? 'auto' : 'never',
	};
}

interface CopilotExitPlanModeResponse extends ExitPlanModeResult {
	readonly autoApproveEdits?: ExitPlanModeCompletedData['autoApproveEdits'];
}

/** A completed `task_complete` call, rendered once the runtime's review is known. */
interface ITaskCompletion {
	readonly parameters: Record<string, unknown> | undefined;
	readonly toolOutput: string | undefined;
}

/** Identifies the session's repository among the advisory context sources of the Assisted permissions judge. */
const AssistedApprovalRepositoryContextSource = 'vscode.repository';

type PendingPermissionResponse =
	| { readonly kind: 'decision'; readonly result: PermissionRequestResult; readonly source?: PermissionDecisionSource; readonly userFeedback?: string; readonly selectedOptionId?: string; readonly confirmed?: ToolCallConfirmationReason }
	| { readonly kind: 'grant-sandbox-path'; readonly context: IAgentPermissionResponseContext };

/** What a pending permission request records about itself until it is answered. */
interface IPendingPermissionMetadata {
	readonly managedApprovalRequired: boolean;
	readonly sandboxPathGrant?: ISandboxPathGrant;
	readonly samplingServerIdentity?: string;
	/** The prompt offered optional feedback about the Assisted permissions review. */
	readonly acceptsFeedback?: true;
	readonly isPlaywrightClientTool?: true;
	/** The server tool's result when a person skips its confirmation; see {@link IAgentServerToolHost.getSkippedResult}. */
	readonly skippedResult?: string;
	/**
	 * Set once the confirmation is published. A tool start arriving afterwards must not mark the call
	 * ready, as that would replace the confirmation with a running row the user can no longer approve.
	 */
	confirmationPublished?: true;
	/** Publishes the ready of a tool that started while its confirmation was published, once the request is answered. */
	heldToolReady?: (confirmed: ToolCallConfirmationReason) => void;
}

function isCopilotSdkAuthRejection(error: { readonly errorType: string; readonly statusCode?: number }): boolean {
	return (error.errorType === 'authentication' || error.errorType === 'authorization') && error.statusCode === 401;
}

interface IPendingMcpAuthRequest {
	readonly serverName: string;
	readonly resource: ProtectedResourceMetadata;
	readonly requiredScopes: readonly string[];
	readonly toolCalls: IMcpAuthToolCall[];
	/**
	 * The server is owned by a Copilot Connector. The runtime authenticates it only with the session's GitHub
	 * credential, so a forwarded MCP token never satisfies it; the request is cancelled after Connector
	 * authorization rebinds that credential and the Connector is reconciled. Set later when the runtime reports
	 * ownership that published Connector state did not know when the request arrived.
	 */
	copilotConnector: boolean;
	/** Settles once the runtime has reported whether a server unknown to published Connector state is Connector-owned. */
	ownershipResolved?: Promise<void>;
	completion?: Promise<McpAuthResult | null | undefined>;
}

type SubagentTurnOutcome =
	| { readonly kind: 'failed'; readonly message: string; readonly durationMs: number | undefined }
	| { readonly kind: 'cancelled'; readonly durationMs: number | undefined };

interface IMcpAuthToolCall {
	readonly turnId: string;
	readonly toolCallId: string;
	readonly parentToolCallId: string | undefined;
}

/** A server shown as restarting ahead of a forced Connector reconcile, with the state it replaced. */
interface IProvisionalMcpServerRestart {
	readonly previous: McpServerState;
	readonly provisional: McpServerState;
}

interface ILastMcpAuthRequirement {
	readonly requestId: string;
	readonly auth: McpAuthRequirement;
	readonly acceptsTokenCompletion: boolean;
}

interface ICopilotActiveToolCall {
	readonly fusionId?: string;
	readonly turnId: string;
	readonly subagentEditTurnId?: string;
	readonly copilotTrackingId?: string;
	readonly startedAt?: string;
	readonly toolName: string;
	readonly displayName: string;
	readonly parameters: Record<string, unknown> | undefined;
	readonly content: ToolResultContent[];
	readonly parentToolCallId: string | undefined;
	readonly mcpServerName: string | undefined;
	readonly contributor: ToolCallContributor | undefined;
	readonly intention: string | undefined;
	readonly autoTier: AutoTierSnapshot;
	/** The model attributed to this subagent when the tool starts. */
	readonly subagentModel: string | undefined;
	/** The HydraFusion model (`hydrafusion` or `hydrafusion-max`) that routed this call, when the runtime attributed it to one. */
	readonly fusionModel: string | undefined;
	/** The concrete model the runtime attributed this call to within a HydraFusion phase. */
	readonly fusionSourceModel: string | undefined;
	meta: IToolCallMeta | undefined;
	pendingImageReady?: ChatToolCallReadyAction;
}

interface ICopilotStreamingToolCall {
	input: string;
	toolName: string | undefined;
	parentToolCallId: string | undefined;
	started: boolean;
	displayedInputLength: number;
	displayedMessage: string | undefined;
}

interface ICopilotHeldClientToolCall {
	readonly ready: DeferredPromise<boolean>;
	readonly abortToken: CancellationToken;
	readonly turn: CopilotTurn | undefined;
	agentId?: string;
	start?: (failure?: string) => void;
	progress?: () => void;
	completed?: boolean;
}

interface ICopilotClientToolReplacement {
	readonly toolNames: Set<string>;
	readonly calls: Map<string, ICopilotHeldClientToolCall>;
	accepted?: boolean;
}

interface IMcpRoutingProxy {
	readonly server: ICopilotMcpRoutingServer;
}

class McpRoutingActivationError extends Error {
	constructor(readonly category: 'serverUnavailable' | 'serverStopped' | 'serverError', message: string) {
		super(message);
	}
}

const SESSION_STATE_DIRECTORY = 'session-state';
const DEBUG_LOG_COLLECTION_RETRY_ATTEMPTS = 50;
const DEBUG_LOG_COLLECTION_RETRY_DELAY_MS = 20;
const EMPTY_TOOL_RESULT_TEXT = '<empty />';
const MCP_ROUTING_PROXY_DESCRIPTION_MAX_LENGTH = 12_000;
/** "Search again" replies a routing proxy gives per connection before reporting the server's tools as unavailable. */
const MCP_ROUTING_MAX_CALLS_PER_CONNECTION = 2;
const USER_DENIED_PERMISSION_RESULT = { kind: 'reject', feedback: 'The user denied permission.' } satisfies PermissionRequestResult;
/** A denial no person made. It keeps a feedback text because the runtime halts the turn on a rejection that has none. */
const AUTOMATIC_PERMISSION_DENIAL_RESULT = { kind: 'reject', feedback: 'This request was denied automatically. The user did not answer a permission prompt for it.' } satisfies PermissionRequestResult;
const ALLOW_SAMPLING_ALWAYS_OPTION_ID = 'allow-sampling-always';

function isSamplingContent(value: unknown): value is { text?: unknown; content?: unknown } {
	return isObject(value);
}

function isPluginReloadResult(value: unknown): value is { errors?: unknown } {
	return isObject(value);
}

function getSamplingContentCharacterCount(content: unknown): number {
	if (Array.isArray(content)) {
		return content.reduce((total: number, block: unknown) => total + getSamplingContentCharacterCount(block), 0);
	}
	if (!isSamplingContent(content)) {
		return 0;
	}
	if (isString(content.text)) {
		return content.text.length;
	}
	return getSamplingContentCharacterCount(content.content);
}

function getSamplingRequestCharacterCount(request: Record<string, unknown>): number {
	const messages: readonly unknown[] = Array.isArray(request.messages) ? request.messages : [];
	return (isString(request.systemPrompt) ? request.systemPrompt.length : 0) + messages.reduce<number>((total, message) =>
		total + (isSamplingContent(message) ? getSamplingContentCharacterCount(message.content) : 0), 0);
}

function getMcpRoutingProxyDescription(serverName: string, cachedTools: readonly ICopilotMcpRoutingTool[]): string {
	const activation = `Route to the MCP server named "${serverName}". This server is not currently available to the model. Calling this tool starts or connects to the server, may ask the user to authenticate, and then discovers its current tools. Call it only when the current task clearly needs capabilities likely provided by this server; do not call it speculatively.`;
	if (cachedTools.length === 0) {
		return `${activation} No cached tool metadata is available, so use the server name to judge relevance.`;
	}
	const catalog = cachedTools.map(tool => tool.description ? `${tool.name}: ${tool.description}` : tool.name).join('; ');
	return `${activation} Previously observed tool metadata follows. It is a routing hint only and may be stale: ${catalog}`;
}

function normalizeMcpServerUrl(value: string): string | undefined {
	if (!URL.canParse(value)) {
		return undefined;
	}
	const url = new URL(value);
	url.hash = '';
	url.pathname = url.pathname.replace(/\/+$/, '');
	return url.href;
}

/**
 * Names of launched MCP servers that reach GitHub, whose tools Agent Merge turns deny. SDK-discovered plugin servers
 * count regardless of launch enablement because the runtime can enable them later and resolves their name collisions.
 */
function getAgentMergeRestrictedMcpServerNames(plan: CopilotSessionLaunchPlan): ReadonlySet<string> {
	const launchedServers = [
		...Object.entries(toSessionConfigMcpServers(plan)),
		...plan.snapshot.plugins.flatMap(plugin => plugin.mcpServers.filter(server => !isMcpServerExplicitlyProjected(server)).map(server => [server.name, server.configuration] as const)),
	];
	return new Set([
		GITHUB_MCP_SERVER_NAME,
		...launchedServers.filter(([name, server]) => isAgentMergeRestrictedMcpServer(name, server)).map(([name]) => name),
	]);
}

type IMappedSessionEvents = { turns: Turn[]; subagentTurnsByToolCallId: ReadonlyMap<string, Turn[]> };

interface ICopilotResponsePartState {
	readonly markdownPartIds: Map<string, string>;
}

function getEmptyToolResultText(binaryResults: readonly { readonly type: 'image' | 'resource' }[] | undefined): string {
	if (!binaryResults?.length) {
		return EMPTY_TOOL_RESULT_TEXT;
	}

	const hasImage = binaryResults.some(result => result.type === 'image');
	const hasFile = binaryResults.some(result => result.type === 'resource');
	if (hasImage && hasFile) {
		return 'Tool produced the attached image and file';
	}
	if (hasImage) {
		return 'Tool produced the attached image';
	}
	return 'Tool produced the attached file';
}

type UserInputHandler = NonNullable<NonNullable<CreateSessionOptions['interaction']>['onUserInputRequest']>;
type UserInputRequest = Parameters<UserInputHandler>[0];
type UserInputResponse = Awaited<ReturnType<UserInputHandler>>;
type ShellAuthenticationHandler = NonNullable<NonNullable<CreateSessionOptions['interaction']>['onShellAuthenticationRequest']>;
type ShellAuthenticationRequest = Parameters<ShellAuthenticationHandler>[0];
type ShellAuthenticationInvocation = Parameters<ShellAuthenticationHandler>[1];
type ShellAuthenticationResponse = Awaited<ReturnType<ShellAuthenticationHandler>>;

interface IShellAuthenticationOutcome {
	readonly answer: string | undefined;
	readonly completedByClient: boolean;
}

type PreToolUseHookInput = Parameters<NonNullable<SessionHooks['onPreToolUse']>>[0];
type PreToolUseHookOutput = Awaited<ReturnType<NonNullable<SessionHooks['onPreToolUse']>>>;
type PostToolUseHookInput = Parameters<NonNullable<SessionHooks['onPostToolUse']>>[0];
type PostToolUseHookOutput = Awaited<ReturnType<NonNullable<SessionHooks['onPostToolUse']>>>;
type PostToolUseFailureHookInput = Parameters<NonNullable<SessionHooks['onPostToolUseFailure']>>[0];
type PostToolUseFailureHookOutput = Exclude<Awaited<ReturnType<NonNullable<SessionHooks['onPostToolUseFailure']>>>, void>;
type ToolUseHookInput = PreToolUseHookInput | PostToolUseHookInput;

function getToolCommand(input: ToolUseHookInput): string | undefined {
	const command = isObject(input.toolArgs) ? Reflect.get(input.toolArgs, 'command') : undefined;
	return isString(command) ? command : undefined;
}

function toCopilotSdkMode(mode: string | undefined): CopilotSdkMode | undefined {
	mode = mode?.toLowerCase() === 'goal' ? 'plan' : mode;
	switch (mode) {
		case 'interactive':
		case 'plan':
		case 'autopilot':
			return mode;
		default:
			return undefined;
	}
}

/**
 * Projects an {@link ElicitationSchema} field into a
 * {@link ChatInputQuestion}. The schema's property key becomes the
 * question id so we can route the answer back by field name.
 */
function elicitationFieldToQuestion(fieldName: string, field: ElicitationSchemaField, required: boolean, isAskUser = false): ChatInputQuestion {
	const base = {
		id: fieldName,
		title: field.title ?? fieldName,
		message: field.description ?? field.title ?? fieldName,
		required,
	};

	switch (field.type) {
		case 'boolean':
			if (isAskUser) {
				// Boolean questions disable freeform input, but ask_user permits replies beyond True/False.
				return {
					...base,
					kind: ChatInputQuestionKind.SingleSelect,
					options: [
						{ id: 'true', label: localize('agentHost.askUser.true', "True") },
						{ id: 'false', label: localize('agentHost.askUser.false', "False") },
					],
					allowFreeformInput: true,
				};
			}
			return { ...base, kind: ChatInputQuestionKind.Boolean, defaultValue: field.default };
		case 'integer':
		case 'number':
			return {
				...base,
				kind: field.type === 'integer' ? ChatInputQuestionKind.Integer : ChatInputQuestionKind.Number,
				min: field.minimum,
				max: field.maximum,
				defaultValue: field.default,
			};
		case 'array': {
			const options: ChatInputOption[] = hasKey(field.items, { enum: true })
				? field.items.enum.map(value => ({ id: value, label: value }))
				: field.items.anyOf.map(option => ({ id: option.const, label: option.title }));
			return {
				...base,
				kind: ChatInputQuestionKind.MultiSelect,
				options,
				min: field.minItems,
				max: field.maxItems,
			};
		}
		case 'string': {
			if (hasKey(field, { enum: true })) {
				const enumNames = field.enumNames;
				const options: ChatInputOption[] = field.enum.map((value, idx) => ({ id: value, label: enumNames?.[idx] ?? value }));
				return { ...base, kind: ChatInputQuestionKind.SingleSelect, options };
			}
			if (hasKey(field, { oneOf: true })) {
				const options: ChatInputOption[] = field.oneOf.map(option => ({ id: option.const, label: option.title }));
				return { ...base, kind: ChatInputQuestionKind.SingleSelect, options };
			}
			return {
				...base,
				kind: ChatInputQuestionKind.Text,
				format: field.format,
				min: field.minLength,
				max: field.maxLength,
				defaultValue: field.default,
			};
		}
	}
}

/**
 * Projects a {@link ChatInputAnswer} back into the
 * {@link ElicitationFieldValue} shape expected by the SDK for the given
 * schema field. Returns `undefined` when the answer is missing/skipped or
 * cannot be coerced to the field's declared type.
 */
function elicitationAnswerToFieldValue(field: ElicitationSchemaField, answer: ChatInputAnswer | undefined): ElicitationFieldValue | undefined {
	if (!answer || answer.state === ChatInputAnswerState.Skipped) {
		return undefined;
	}
	const value = answer.value;
	if (field.type === 'boolean') {
		if (value.kind === ChatInputAnswerValueKind.Boolean) { return value.value; }
		if (value.kind === ChatInputAnswerValueKind.Text) {
			if (value.value === 'true') { return true; }
			if (value.value === 'false') { return false; }
			return undefined;
		}
		return undefined;
	}
	if (field.type === 'number' || field.type === 'integer') {
		if (value.kind === ChatInputAnswerValueKind.Number) {
			return field.type === 'integer' ? Math.trunc(value.value) : value.value;
		}
		if (value.kind === ChatInputAnswerValueKind.Text) {
			if (value.value.trim() === '') { return undefined; }
			const n = Number(value.value);
			return Number.isFinite(n) ? (field.type === 'integer' ? Math.trunc(n) : n) : undefined;
		}
		return undefined;
	}
	if (field.type === 'array') {
		if (value.kind === ChatInputAnswerValueKind.SelectedMany) {
			return [...value.value, ...(value.freeformValues ?? [])];
		}
		if (value.kind === ChatInputAnswerValueKind.Selected) {
			return value.value ? [value.value, ...(value.freeformValues ?? [])] : [...(value.freeformValues ?? [])];
		}
		if (value.kind === ChatInputAnswerValueKind.Text) {
			return value.value ? [value.value] : [];
		}
		return undefined;
	}
	// field.type === 'string'
	if (value.kind === ChatInputAnswerValueKind.Text) { return value.value; }
	if (value.kind === ChatInputAnswerValueKind.Selected) { return value.value; }
	return undefined;
}

/**
 * Converts structured ask_user answers while preserving freeform replies and fractional numeric values.
 */
function askUserAnswerToFieldValue(field: ElicitationSchemaField, answer: ChatInputAnswer | undefined): ElicitationFieldValue | undefined {
	if (!answer || answer.state === ChatInputAnswerState.Skipped) {
		return undefined;
	}
	const value = answer.value;
	switch (value.kind) {
		case ChatInputAnswerValueKind.Text:
			if (field.type === 'array') {
				return value.value ? [value.value] : [];
			}
			if (field.type === 'boolean' && (value.value === 'true' || value.value === 'false')) {
				return value.value === 'true';
			}
			if ((field.type === 'number' || field.type === 'integer') && value.value.trim() !== '') {
				const number = Number(value.value);
				if (Number.isFinite(number)) {
					return number;
				}
			}
			return value.value;
		case ChatInputAnswerValueKind.Boolean:
			return field.type === 'boolean' ? value.value : undefined;
		case ChatInputAnswerValueKind.Number:
			return field.type === 'number' || field.type === 'integer' ? value.value : undefined;
		case ChatInputAnswerValueKind.Selected:
			if (field.type === 'array') {
				return value.value ? [value.value, ...(value.freeformValues ?? [])] : [...(value.freeformValues ?? [])];
			}
			if (value.freeformValues?.length) {
				return value.freeformValues[0];
			}
			if (field.type === 'boolean') {
				return value.value === 'true' ? true : value.value === 'false' ? false : value.value;
			}
			return field.type === 'string' ? value.value : undefined;
		case ChatInputAnswerValueKind.SelectedMany:
			return field.type === 'array' ? [...value.value, ...(value.freeformValues ?? [])] : undefined;
	}
}

function isCopilotSdkToolOutputTempFile(filePath: string, tmpDir: string): boolean {
	const fileUri = normalizePath(URI.file(filePath));
	const tmpDirUri = normalizePath(URI.file(tmpDir));
	const parentUri = normalizePath(URI.joinPath(fileUri, '..'));
	if (!extUriBiasedIgnorePathCase.isEqual(parentUri, tmpDirUri)) {
		return false;
	}
	return isCopilotSdkToolOutputFile(filePath);
}

const realpath = promisify(fsRealpath);
// A non-settling control RPC must not permanently block the per-chat sequencer.
const CONTROL_PLANE_RPC_TIMEOUT_MS = 30_000;
/** Bounds reading the status of a canvas open's extension, which only telemetry reports, so that the open never waits long for it. */
const CANVAS_OPEN_EXTENSION_READ_TIMEOUT_MS = 1_000;
/** Bounds reading which install a plugin's extension comes from; when unknown, its consent is not remembered across sessions. */
const PLUGIN_SOURCE_LOOKUP_TIMEOUT_MS = 5_000;

function canvasConsentOpenKey(consentId: string, instanceId: string): string {
	return `${consentId}\u0000${instanceId}`;
}

/** An answer to a consent request that no open is waiting for anymore, for example after the chat's runtime was replaced. */
export function createCanvasConsentExpiredError(): Error {
	return new Error(localize('canvasConsentExpired', "This request to allow the canvas's extension is no longer pending. Open the canvas again."));
}

/**
 * The runtime reports why a canvas open failed only in the error's text: it drops its error codes at the JSON-RPC boundary.
 * Matches the runtime's own messages for the failures a lazily started extension can cause, so clients can explain them,
 * and never an extension's error, whose text the client shows as it is.
 */
const canvasOpenFailurePatterns: readonly [RegExp, AgentCanvasOpenFailure][] = [
	[/\bCanvas instance was dismissed during (?:open|restoration)\./, 'dismissed'],
	[/\bsession extension configuration changed during reconciliation\b/, 'reloaded'],
	[/\bExtension contribution activation failed: \S+ did not register its advertised contribution \S+ with matching metadata; declaration withdrawn\b/, 'mismatchedDeclaration'],
	[/\bextension did not become ready: \S/, 'startFailed'],
	[new RegExp([
		/\bNo canvas "[^"]*" is registered\./,
		/\bCanvas "[^"]*" is not registered\./,
		/\bCanvas provider connection "[^"]*" is no longer registered\./,
		/\bits owning provider "[^"]*" is not connected\. Re-issue open_canvas to rehydrate\./,
		/\bCannot activate extension while process launching is disabled: \S/,
		/\bCannot reload disabled extension: \S/,
		/^(?:Request session\.canvas\.open failed with message: )?Extension \S+ is not active$/,
	].map(pattern => pattern.source).join('|')), 'unavailable'],
];

function getCanvasOpenFailure(error: unknown): AgentCanvasOpenFailure | undefined {
	const message = getErrorMessage(error);
	return canvasOpenFailurePatterns.find(([pattern]) => pattern.test(message))?.[1];
}

/** How often, and for how long after the first read, to list extensions while a revoked name's relaunch is still starting without a process. */
const PROJECT_EXTENSION_SETTLE_POLL_MS = 100;
const PROJECT_EXTENSION_SETTLE_MS = 1_000;

/** A live extension and, while it runs, its process. */
interface ICopilotRuntimeExtension extends IAgentExtensionInfo {
	readonly pid?: number;
}

/** A live extension inventory; `complete` is false when the runtime reported a row this host couldn't read. */
interface ICopilotRuntimeExtensionInventory {
	readonly extensions: readonly ICopilotRuntimeExtension[];
	readonly complete: boolean;
}

/** A session couldn't confirm that the project extensions whose workspace trust was revoked stopped. */
export class CopilotProjectExtensionRevocationError extends Error {
	constructor(revokedExtensionNames: ReadonlySet<string>, cause: unknown) {
		super(localize('projectExtensionRevocationUnconfirmed', "Couldn't confirm that project extensions whose workspace trust was revoked ({0}) stopped: {1}", [...revokedExtensionNames].join(', '), getErrorMessage(cause)));
		this.name = 'CopilotProjectExtensionRevocationError';
	}
}

function isActiveProjectExtension(extension: ICopilotRuntimeExtension): boolean {
	return extension.source === 'project' && (extension.status === 'running' || extension.status === 'starting');
}
const CONNECTOR_REFRESH_TIMEOUT_MS = 60_000;
/** Bounds the Connector status read that classifies a server published Connector state does not know, so a token never waits on it for long. */
const CONNECTOR_OWNERSHIP_LOOKUP_TIMEOUT_MS = 10_000;
const SUBAGENT_TASK_COMPLETION_DELAY_MS = 250;
/** The longest a `tasks.readOutput` call may wait for a detached shell to write more output. */
const DETACHED_SHELL_OUTPUT_WAIT_MS = 30_000;
/** Type of the `session.info` and `session.warning` events about preparing plugins required by the organization. */
const MANAGED_PLUGINS_EVENT_TYPE = 'managed_plugins';
/** Type of the `session.info` event sent when plugins required by the organization are ready. */
const MANAGED_PLUGINS_COMPLETE_EVENT_TYPE = 'managed_plugins_complete';
/** Type of the `session.warning` event sent when a hook blocks a prompt; its message is the hook's reason. */
const PROMPT_BLOCKED_WARNING_TYPE = 'policy_blocked';
/** Type of the `session.warning` event about a hook, such as its stderr when it exits with code 2 where that does not block. */
const HOOK_WARNING_TYPE = 'hook';
/** Type of the `session.warning` event sent when part of a hook's answer was not used. */
const HOOK_OUTPUT_WARNING_TYPE = 'hook_output';

function hasParentPathSegment(filePath: string): boolean {
	return filePath.split(/[\\/]/).includes('..');
}

async function isPathWithinDirectory(filePath: string, directory: URI, resolveRealPath: (path: string) => Promise<string>): Promise<boolean> {
	if (!isAbsolute(filePath) || hasParentPathSegment(filePath) || directory.scheme !== Schemas.file) {
		return false;
	}

	const resource = normalizePath(URI.file(filePath));
	const normalizedDirectory = normalizePath(directory);
	if (!extUriBiasedIgnorePathCase.isEqualOrParent(resource, normalizedDirectory)) {
		return false;
	}

	const [resolvedPath, resolvedDirectory] = await Promise.all([
		resolveRealPath(filePath),
		resolveRealPath(directory.fsPath),
	]);
	return extUriBiasedIgnorePathCase.isEqualOrParent(
		normalizePath(URI.file(resolvedPath)),
		normalizePath(URI.file(resolvedDirectory)),
	);
}

/**
 * Options for constructing a {@link CopilotAgentSession}.
 */
export interface ICopilotAgentSessionOptions {
	readonly onSessionEvent?: (event: SessionEvent) => void;
	readonly nextActionPrediction?: CopilotNextActionPredictionHub;
	readonly startSessionSync?: (session: CopilotSession, lifetime: DisposableStore) => void;
	readonly stopSessionSync?: (session: CopilotSession) => Promise<void>;
	/** The chat's owner, read at each use: it can change while this runtime lives. */
	readonly owner: IAgentChatOwnerRef;
	readonly chatChannelUri: URI;
	/** Exact persistence/config scope for this chat (`IAgentChatContext.resource` when supplied). */
	readonly resource?: URI;
	readonly rawSessionId: string;
	readonly onDidSessionProgress: Emitter<AgentSignal>;
	readonly sessionLauncher: ICopilotSessionLauncher;
	readonly launchPlan: CopilotSessionLaunchPlan;
	readonly sandboxCertificate: CopilotSandboxCertificate;
	readonly shellManager: ShellManager | undefined;
	/** Working directory associated with the session, used to strip redundant `cd` prefixes from shell commands. */
	readonly workingDirectory?: URI;
	readonly pathMapper: ICopilotSdkPathMapper;
	readonly getSessionPathRoots?: () => readonly ISessionPathRoot[];
	/** Directory used to resolve workspace-scoped customizations for this session. */
	readonly customizationDirectory?: URI;
	/** Snapshot of the active client's tools and plugins at session creation time. */
	readonly clientSnapshot?: IActiveClientSnapshot;
	/** Called when the runtime rewrites this session's history in place: a compaction, a truncation or a rewind. */
	readonly onHistoryRewritten?: () => void;
	readonly onDidAttachWrapper?: () => void;
	/** Called when the host instructions of a send reach the agent: the runtime has taken the prompt that carries them. */
	readonly onHostInstructionsDelivered?: () => void;
	/** Built-in plugin directories registered with the runtime, whose resources the agent reads like applied plugins. */
	readonly builtinPluginDirectories?: readonly URI[];
	/** Returns whether a host-published client membership includes this chat. */
	readonly clientReachesChat?: (clientId: string, chat: URI) => boolean;
	/** Reads the retained host snapshot this session uses for MCP enablement reconcile. */
	readonly hostCustomizations?: () => readonly Customization[];
	/** Reads configured user servers before SDK launch, without waiting for their connection inventory. */
	readonly getUserMcpServers?: () => Promise<UserMcpServers>;
	/** Lists globally installed plugins, including disabled entries omitted from the live session inventory. */
	readonly getInstalledPlugins?: () => Promise<Awaited<ReturnType<ICopilotPluginCommandApi['list']>>['plugins']>;
	/** Shared with every chat and the session-free management API on this host. */
	readonly pluginMutations?: CopilotPluginMutationQueue;
	/**
	 * Live registry of every active client's tool contributions, shared by
	 * reference with the agent's per-session {@link ActiveClient}. Read at
	 * tool-call stamp time so a window reload (new `clientId`, identical
	 * tools) stamps with the current owning id, and so each tool call is
	 * attributed to whichever client contributed it. When omitted, a fresh
	 * empty registry is used (test / standalone path) and client tool calls
	 * are left unstamped.
	 */
	readonly activeClientToolSet?: ActiveClientToolSet;
	/**
	 * Registry to read instead of {@link activeClientToolSet} when the chat has moved
	 * to another session, so owner selection sees the destination's clients.
	 */
	readonly currentActiveClientToolSet?: () => ActiveClientToolSet | undefined;
	/**
	 * Server-side host for the agent host's server tools. When provided, the
	 * session advertises the server tools (feedback "comments" today, more in
	 * the future) and exposes SDK tool handlers that execute them in-process.
	 */
	readonly serverToolHost?: IAgentServerToolHost;
	/** Overrides source-launch detection for deterministic tests. */
	readonly enableDevelopmentErrorInjection?: boolean;
	/** Overrides the quiet period before task status completes a subagent turn. */
	readonly subagentTaskCompletionDelay?: number;
	/** Captures provider account metadata when a turn starts. */
	readonly telemetryContext?: () => IAgentTelemetryContext | undefined;
	/** Whether the signed-in account currently allows restricted telemetry. */
	readonly restrictedTelemetryEnabled?: () => boolean;
	/**
	 * Invoked whenever this chat's in-flight turn ends — normal completion,
	 * abort, or error — leaving the chat idle, and again when its last
	 * in-flight subagent settles after the turn ended. Lets the agent run work
	 * that must not interrupt a live turn or subagent, notably a CLI client
	 * restart deferred while they were running. Called synchronously from the
	 * session's SDK event handling, so the agent must schedule anything that
	 * could dispose this session off the current stack.
	 */
	readonly onTurnEnded?: () => void;
	/** Invoked after a root SDK message or turn-start event establishes steering readiness. */
	readonly onSteeringReady?: (session: CopilotAgentSession) => void;
	/**
	 * The shared Computer Use permission setup, read at each use: the agent creates it only while Computer Use is offered
	 * by the local macOS Agent Host. Without it, the plugin's permission prompts keep the ordinary elicitation UI.
	 */
	readonly computerUsePermissionSetup?: () => CopilotComputerUsePermissionSetup | undefined;
	/** The model router check tool, when routers are on as the session launches. */
	readonly modelRouterTools?: () => Tool<unknown>[];

	/**
	 * Platform used to compute the SDK sandbox policy. Defaults to
	 * `process.platform`; injectable so tests can exercise the per-OS gating
	 * (notably that the sandbox is ignored on Windows) deterministically.
	 */
	readonly platform?: NodeJS.Platform;
	/** Resolves symlinks for plugin resource permission checks. */
	readonly realpath?: (path: string) => Promise<string>;
	/** Overrides the control-plane RPC timeout for deterministic tests. */
	readonly controlPlaneRpcTimeoutMs?: number;
	/** Reads a canvas icon as {@link CopilotCanvasIconLoader} does; injectable so tests can control when reads finish. */
	readonly readCanvasIcon?: (path: string, extensionId: string) => Promise<string | undefined>;
	/** Bounds one Connector reconciliation attempt; a timed-out request remains pending. */
	readonly connectorRefreshTimeoutMs?: number;
	/** Bounds the Connector status read that classifies a server published Connector state does not know. */
	readonly connectorOwnershipLookupTimeoutMs?: number;
	/** Requests a later attempt after an abandoned Connector RPC settles. */
	readonly onConnectorRefreshRetryable?: (session: CopilotAgentSession) => void;
	/** Live canvases handed over by the runtime this session replaces during a configuration refresh. */
	readonly canvasHandoff?: ICopilotCanvasHandoff;
	/**
	 * The chat's extension consent approvals for this session, shared with the runtimes that replace this one
	 * on a configuration refresh so they do not ask again. Omitted, approvals last as long as this runtime.
	 */
	readonly extensionSessionApprovals?: Set<string>;
}

/** Identifies what an extension asked consent for, apart from the request's own ID. */
function extensionConsentKey(consent: IAgentExtensionConsentRequest): string {
	return `${consent.kind}:${consent.extensionName}`;
}

/** A Copilot extension load that waits for the user's consent. */
interface IExtensionConsentGate {
	readonly consent: IAgentExtensionConsentRequest;
	/** The key of a decision remembered for all sessions. */
	readonly identity: string;
	/** The key of a session approval. */
	readonly approvalKey: string;
	readonly decision: DeferredPromise<IExtensionConsentDecision>;
	/** Whether a turn shows, or is about to show, the request. */
	confirmingInTurn: boolean;
	/** The tool call ID of the turn's confirmation while it is shown. */
	turnConfirmationId: string | undefined;
	/** Whether a canvas open showed the request to a client. */
	presentedToClient: boolean;
}

interface IExtensionConsentDecision {
	readonly approved: boolean;
	readonly optionId?: string;
	readonly source?: PermissionDecisionSource;
}

/** A canvas open a client requested. It continues while the client decides on consent, and settles with the runtime's open. */
interface ICanvasOpenOperation {
	readonly request: IAgentCanvasOpenRequest;
	readonly outcome: DeferredPromise<AgentCanvasOpenResult>;
	/** Settles once the chat's permission mode applies to the open. */
	readonly ready: Promise<void>;
	/** The consent the user did not give while this open waited for it. */
	denied?: IExtensionConsentDenialResult;
	readonly stopwatch: StopWatch;
	/** How many consent requests for the open's extension people had been shown when it started. */
	readonly consentShownBefore: number;
	/** Reads the open's extension as the runtime lists it just before the open. */
	readonly extensionRead: Promise<CanvasOpenExtension | undefined>;
	/** The open's extension as the runtime listed it just before the open. */
	extension?: CanvasOpenExtension;
	/** Whether the client was asked a consent request this open waited for. */
	consentShown?: boolean;
	/** Whether telemetry reported how the open ended, which it does once. */
	reported?: boolean;
	/** Whether the open waits for the chat's restore of the canvas instead of opening it. */
	readonly restore?: boolean;
}

type CanvasOpenExtension = Awaited<ReturnType<CopilotSession['rpc']['extensions']['list']>>['extensions'][number];

interface IExtensionConsentDenialResult {
	readonly consent: IAgentExtensionConsentRequest;
	/** Whether asking again can help: false while the user's Never is remembered. */
	readonly retryable: boolean;
}

/** An extension this runtime did not allow to load. */
interface IExtensionConsentDenial {
	readonly consent: IAgentExtensionConsentRequest;
	/** The key of the decision remembered for all sessions. */
	readonly identity: string;
}

/** A live canvas channel and its current presentation state. */
interface ICopilotCanvasProjection {
	readonly resource: URI;
	readonly canvas: CanvasState;
	/** The instance's open input; kept private so a replacement runtime can reopen the instance with it. */
	readonly input?: JsonValue;
	/** The host path of the icon the runtime reported, which clients cannot read; its image goes in {@link canvas}. */
	readonly iconPath?: string;
}

/** Canvases a configuration refresh carries from a chat's previous runtime to its replacement. */
export interface ICopilotCanvasHandoff {
	readonly projections: readonly ICopilotCanvasProjection[];
	pendingCloseInstanceIds?: Set<string>;
}

/** A projected canvas; `handedOver` marks one seeded from a handoff that the replacement runtime has not reported since. */
interface ICanvasProjectionEntry extends ICopilotCanvasProjection {
	readonly handedOver?: true;
}

/** New canvases are projected once the runtime's extensions settle; no canvas events are projected after release. */
type CanvasProjectionPhase = 'starting' | 'live' | 'released';

export interface ICopilotWorkingDirectoryChangeTransaction {
	prepare(): Promise<void>;
	rollback(): Promise<void>;
	reconcile(authoritativeWorkingDirectory: URI): Promise<void>;
}

/**
 * Lifecycle state of a {@link CopilotTurn}.
 *
 *  - `pending`   — the host has dispatched the message (`send()`), but the SDK
 *                  has not yet emitted any event for this turn's agentic loop.
 *  - `running`   — the SDK has emitted at least one event for this turn.
 *  - `completed` — the turn finished normally (the loop went idle).
 *  - `aborted`   — the turn's loop was cancelled via an abort.
 */
type CopilotTurnState = 'pending' | 'running' | 'completed' | 'aborted';

/**
 * Encapsulates all per-turn bookkeeping for a single protocol turn, plus an
 * explicit lifecycle {@link CopilotTurn.state}. Holding this state on one
 * object (created fresh per turn) rather than as a handful of mutable session
 * fields means there is a single, atomic notion of "the current turn": there
 * is no set of counters/maps that must be reset in lockstep, and turn
 * transitions (running/completed/aborted) are explicit and checkable.
 *
 * The `pending → running` distinction guards turn completion against a stray
 * idle: an abort's terminal `session.idle` finds a queued message's turn still
 * `pending` (the SDK has not begun it) and leaves it open, rather than
 * completing it and orphaning its real response. A non-abort idle still
 * completes a `pending` turn defensively, so a degenerate no-op send cannot
 * hang the session.
 */

/**
 * The token/model/cost context for a single model call, used to build a
 * `UsageInfo`. All fields are optional so a partial or empty context (e.g. a
 * subagent usage event seen before the parent's own context) is representable.
 */
interface UsageContext {
	inputTokens?: number;
	outputTokens?: number;
	model?: string;
	cacheReadTokens?: number;
	cost?: number;
}

interface PendingCompactionUsage extends UsageContext {
	readonly identity: string;
	readonly turnId?: string;
	/** The compaction attempt that was current when this report was recorded. */
	readonly attemptId?: string;
	readonly copilotNanoAiu?: number;
	/** Pending token counters kept per call until the completion is reconciled. */
	readonly modelUsages?: readonly UsageContext[];
}

/**
 * Result of consuming pending compaction usage: the merged usage, an ownership
 * ambiguity that must quarantine the completion instead of falling back to the
 * current turn, or no pending records.
 */
type TakePendingCompactionUsageResult =
	| { readonly kind: 'usage'; readonly usage: PendingCompactionUsage }
	| { readonly kind: 'ambiguous' }
	| { readonly kind: 'none' };

/** Which SDK source produced an MCP lifecycle log record. */
type McpLifecycleOrigin = 'statusChanged' | 'inventory';

/**
 * SDK-neutral fields carried into a lifecycle log record from a live
 * `session.mcp_server_status_changed` event or the `rpc.mcp.listConfigured` inventory.
 */
interface IMcpLifecycleLogInfo {
	readonly name: string;
	readonly status: SdkMcpServerStatus;
	readonly error?: string;
	readonly source?: string;
	readonly transport?: string;
	readonly pluginName?: string;
	readonly pluginVersion?: string;
}

type ConfiguredMcpServer = Awaited<ReturnType<CopilotSession['rpc']['mcp']['listConfigured']>>['servers'][number];
type McpServer = Awaited<ReturnType<CopilotSession['rpc']['mcp']['list']>>['servers'][number] & Partial<Pick<ConfiguredMcpServer, 'enabled' | 'live'>>;

/** Live enablement takes precedence over configuration, which is unchanged by runtime toggles. */
function getEffectiveMcpServerEnablement(enabled: boolean | undefined, status: SdkMcpServerStatus | undefined): boolean {
	return status !== undefined ? status !== 'disabled' && status !== 'not_configured' : enabled ?? true;
}

class DirectUsageAccumulator {
	private readonly _tokenTotalsByModel = new Map<string | undefined, Mutable<ITurnTokenTotal>>();
	private _copilotNanoAiu: number | undefined;

	add(model: string | undefined, tokens: UsageContext, copilotNanoAiu: number | undefined, includeUnattributed = false): void {
		if (includeUnattributed && !hasValidTokenCounter(tokens)) {
			if (typeof copilotNanoAiu === 'number') {
				this._copilotNanoAiu = (this._copilotNanoAiu ?? 0) + copilotNanoAiu;
			}
			return;
		}
		const tokenModel = model || undefined;
		if (tokenModel || includeUnattributed) {
			let total = this._tokenTotalsByModel.get(tokenModel);
			if (!total) {
				total = { ...(tokenModel ? { model: tokenModel } : {}), inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
				this._tokenTotalsByModel.set(tokenModel, total);
			}
			total.inputTokens += toTokenCount(tokens.inputTokens);
			total.cachedTokens += toTokenCount(tokens.cacheReadTokens);
			total.outputTokens += toTokenCount(tokens.outputTokens);
		}
		if (typeof copilotNanoAiu === 'number') {
			this._copilotNanoAiu = (this._copilotNanoAiu ?? 0) + copilotNanoAiu;
		}
	}

	get tokenTotals(): readonly ITurnTokenTotal[] | undefined {
		return this._tokenTotalsByModel.size > 0
			? [...this._tokenTotalsByModel.values()].map(total => ({ ...total }))
			: undefined;
	}

	get copilotNanoAiu(): number | undefined {
		return this._copilotNanoAiu;
	}
}

class CopilotTurn extends Disposable {
	readonly startedAt = Date.now();
	timingRecorder: IAgentProviderSendStageRecorder | undefined;
	completionReferences: readonly ICopilotCompletionReference[] = [];
	completionReferenceText = '';
	sdkSendInvoked = false;
	permissionPromptsReady = false;

	private _state: CopilotTurnState = 'pending';
	private _providerCallState: AgentTurnProviderCallState = 'notStarted';
	private _providerTurnStarted = false;
	private readonly _stopWatch = StopWatch.create(false);
	private readonly _pendingToolCompletions = new Set<Promise<void>>();

	/**
	 * This turn's own Copilot cost in nano-AIU, summed from the `copilotUsage`
	 * carried by the model calls the turn caused — its own, every subagent's,
	 * and any compaction that ran mid-turn.
	 *
	 * Accumulated synchronously as each event arrives rather than derived from
	 * the SDK's session-wide total: that total is read asynchronously, and the
	 * terminal `session.idle` can close the turn while a read is in flight,
	 * which would drop the turn's last model call from its reported cost.
	 */
	copilotNanoAiu = 0;

	readonly directUsage = new DirectUsageAccumulator();
	readonly observedTokenUsage = new ObservedTokenUsage();

	/**
	 * Whole-turn token consumption keyed by model id. Every model call in the
	 * turn contributes — the parent agent's calls, every subagent's calls, and
	 * the summarization call a compaction performs — so the totals describe what
	 * the turn as a whole consumed rather than just its last call. Subagents may
	 * run on a different model than the parent, hence the per-model keying.
	 */
	private readonly _tokenTotalsByModel = new Map<string | undefined, Mutable<ITurnTokenTotal>>();

	/**
	 * Folds one model call's token counts into the turn's per-model totals.
	 * Calls without a model id are ignored unless the caller keeps them as
	 * unattributed usage.
	 */
	addTokenTotals(model: string | undefined, tokens: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }, includeUnattributed = false): void {
		this._addTokenTotals(this._tokenTotalsByModel, model, tokens, includeUnattributed);
	}

	private _addTokenTotals(totals: Map<string | undefined, Mutable<ITurnTokenTotal>>, model: string | undefined, tokens: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }, includeUnattributed: boolean): void {
		if (includeUnattributed && !hasValidTokenCounter(tokens)) {
			return;
		}
		const tokenModel = model || undefined;
		if (!tokenModel && !includeUnattributed) {
			return;
		}
		let total = totals.get(tokenModel);
		if (!total) {
			total = { ...(tokenModel ? { model: tokenModel } : {}), inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
			totals.set(tokenModel, total);
		}
		total.inputTokens += toTokenCount(tokens.inputTokens);
		total.cachedTokens += toTokenCount(tokens.cacheReadTokens);
		total.outputTokens += toTokenCount(tokens.outputTokens);
	}

	/**
	 * The turn's per-model totals, or `undefined` when nothing has been recorded.
	 * Rows are cloned: the map keeps mutating its own copies as further calls are
	 * recorded, and an already-emitted or already-compared usage object must not
	 * change retroactively underneath its consumers.
	 */
	get tokenTotals(): readonly ITurnTokenTotal[] | undefined {
		return this._cloneTokenTotals(this._tokenTotalsByModel);
	}

	private _cloneTokenTotals(totals: ReadonlyMap<string | undefined, ITurnTokenTotal> | undefined): readonly ITurnTokenTotal[] | undefined {
		return totals?.size
			? [...totals.values()].map(total => ({ ...total }))
			: undefined;
	}

	/**
	 * The parent (main-agent) turn's own last context usage — model plus token
	 * counts and per-event cost. A subagent's model call contributes to the
	 * turn's credits (the SDK's session metrics already include it) but must not
	 * overwrite the parent turn's model/context-token usage. Retaining the
	 * parent's own last values lets each subagent usage event refresh the parent
	 * aggregate's credit total while preserving the model that produced the
	 * parent response.
	 */
	parentContextUsage: UsageContext | undefined;

	/** Current markdown response part IDs for this root turn and its Fusion phase scopes. */
	readonly markdownPartIds = new Map<string, string>();


	readonly toolTitles = new Map<string, string>();
	readonly toolIntentions = new Map<string, string>();
	readonly declinedMcpSkillServers = new Set<string>();
	readonly cancelledMcpAuthToolCalls = new Set<string>();

	/**
	 * Per-turn tool-call aggregate accumulated across the turn's `assistant.message` rounds (main
	 * agent only), for the restricted `toolCallDetails` telemetry. `toolCounts` is keyed by tool name.
	 */
	readonly toolCounts = new Map<string, number>();
	/** Counted tool names whose calls came from MCP servers bundled with the runtime. */
	readonly bundledMcpToolNames = new Set<string>();
	readonly mainModelCallIds = new Set<string>();
	/** Root SDK correlations are valid only while their owning protocol turn is active. */
	readonly sdkTurnIds = new Set<string>();
	readonly interactionIds = new Set<string>();
	/** The id `session.send` returned for this turn's prompt; a `policy_blocked` warning for it carries the same id. */
	sentMessageId: string | undefined;
	/** Settles once `send` has finished with this turn, including showing a prompt block that arrived early. */
	readonly sendReturned = new DeferredPromise<void>();
	activeSdkTurnId: string | undefined;
	imageGenerationSdkTurnId: string | undefined;
	/** Whether a root model call was blocked on its static context since this turn's last root answer text. */
	staticContextBlocked = false;
	toolCallRounds = 0;
	totalToolCalls = 0;
	parallelToolCallRounds = 0;
	parallelToolCallsTotal = 0;
	toolCallDetailsReported = false;
	messageCharLen: number | undefined;
	/** Model of the most recent round, reported as the turn's model. */
	lastModel: string | undefined;

	private readonly _eventId = new DeferredPromise<string>();

	/**
	 * Resolves with this turn's SDK event id once recorded via
	 * {@link completeEventId}, or rejects on disposal if it never was.
	 */
	public get eventId() {
		return this._eventId.p;
	}

	constructor(
		readonly id: string,
		readonly ordinal: number,
		readonly senderClientId: string | undefined,
		readonly clientContext: IAgentHostClientTelemetryContext,
		readonly telemetryContext: IAgentTelemetryContext | undefined,
		readonly providerInitiated = false,
		readonly mcpUsage?: CopilotMcpUsageTelemetry,
	) {
		super();
		if (mcpUsage) {
			this._register(mcpUsage);
		}
		// Most turns are never waited on; avoid an uncaught rejection.
		this._eventId.p.catch(() => { });
	}

	get clientType(): AgentHostClientType { return this.clientContext.clientType; }
	get state(): CopilotTurnState { return this._state; }
	get isPending(): boolean { return this._state === 'pending'; }
	get isRunning(): boolean { return this._state === 'running'; }
	get duration(): number { return Math.max(0, this._stopWatch.elapsed()); }
	get providerCallState(): AgentTurnProviderCallState { return this._providerCallState; }
	get providerTurnStarted(): boolean { return this._providerTurnStarted; }

	markProviderCallPending(): void { this._providerCallState = 'pending'; }
	markProviderCallResolved(): void { this._providerCallState = 'resolved'; }
	markProviderCallRejected(): void { this._providerCallState = 'rejected'; }
	markProviderTurnStarted(): void { this._providerTurnStarted = true; }

	/** Transition `pending → running` on the first SDK event. No-op once running/finished. */
	markRunning(): void {
		if (this._state === 'pending') {
			this._state = 'running';
		}
	}

	/** Records this turn's SDK event id. Idempotent: only the first call (the root `user.message`) counts. */
	completeEventId(eventId: string): void {
		if (!this._eventId.isSettled) {
			this._eventId.complete(eventId);
		}
	}

	/** Whether the runtime echoed this turn's prompt as a root `user.message`; a prompt a hook blocked never is. */
	get hasUserMessage(): boolean { return this._eventId.isResolved; }

	markCompleted(): void { this._state = 'completed'; }
	markAborted(): void { this._state = 'aborted'; }

	get hasPendingToolCompletions(): boolean { return this._pendingToolCompletions.size > 0; }

	trackToolCompletion(completion: Promise<void>): void {
		this._pendingToolCompletions.add(completion);
		const remove = () => this._pendingToolCompletions.delete(completion);
		void completion.then(remove, remove);
	}

	async drainToolCompletions(): Promise<void> {
		while (this.hasPendingToolCompletions && !this._store.isDisposed) {
			await Promise.allSettled(this._pendingToolCompletions);
		}
	}

	/**
	 * Rejects {@link eventId} before disposal so pending fork-boundary checks do not hang.
	 */
	override dispose(): void {
		this.sdkTurnIds.clear();
		this.interactionIds.clear();
		this.activeSdkTurnId = undefined;
		void this.sendReturned.complete();
		if (!this._eventId.isSettled) {
			this._eventId.error(new Error(`Turn ${this.id} was disposed before its SDK event id was recorded`));
		}
		super.dispose();
	}
}

interface IPendingSteering {
	readonly pendingMessage: PendingMessage;
	readonly sender: IAgentPendingMessageSender | undefined;
	steeredFromTurnContext?: ISteeringTurnContext;
	completionReferences?: readonly ICopilotCompletionReference[];
	/** Set once the message is handed to the SDK; identifies it for withdrawal. */
	sdkSend?: { readonly prompt: string; readonly messageId: Promise<string> };
	/** The SDK's id for the message once `send` returns; its `user.message` echo carries the same id. */
	sdkMessageId?: string;
	/**
	 * The host turn this message was promoted into before its `user.message` echo arrived. The entry stays
	 * pending until that echo (or the end of the turn) so the echo is not matched to another message.
	 */
	promotedTurnId?: string;
	/** Set while the user's withdrawal of the message awaits the SDK, so it is not promoted meanwhile. */
	withdrawing?: boolean;
}

/** Where a transient chat activity comes from; see `CopilotAgentSession._publishActivity` for the precedence. */
type CopilotActivitySource = 'intent' | 'command' | 'fusion' | 'localModel';

/** How long a rejected permission mode waits for managed settings to resolve before its single retry. */
const managedSettingsPermissionRetryTimeoutMs = 3000;
const MAX_PROJECTED_CANVASES = 8;

const SESSION_TAKEOVER_QUESTION_ID = 'sessionInUse';
const SESSION_TAKEOVER_OPTION_ID = 'takeOver';
const SESSION_TAKEOVER_CANCEL_OPTION_ID = 'cancel';

/** Whether the answer to {@link CopilotAgentSession.askToTakeOverSessionInUse} takes the session over. */
function isSessionTakeoverAccepted(response: ChatInputResponseKind, answers: Record<string, ChatInputAnswer> | undefined): boolean {
	const answer = answers?.[SESSION_TAKEOVER_QUESTION_ID];
	return response === ChatInputResponseKind.Accept
		&& answer?.state !== ChatInputAnswerState.Skipped
		&& answer?.value.kind === ChatInputAnswerValueKind.Selected
		&& answer.value.value === SESSION_TAKEOVER_OPTION_ID;
}

/**
 * Encapsulates a single Copilot SDK session and all its associated bookkeeping.
 *
 * Created by {@link CopilotAgent}, one instance per active session. Disposing
 * this class tears down all per-session resources (SDK wrapper, edit tracker,
 * database reference, pending permissions).
 */
export class CopilotAgentSession extends Disposable {
	private _hostInstructions: readonly string[] | undefined;
	private _pendingSnapshotReminder: string | undefined;
	/** Notes about the agent's changes that the user undid, sent once with its next tool result or prompt. */
	private _discardedEditNotes: string[] = [];
	readonly sessionId: string;
	readonly resourceUri: URI;
	private readonly _owner: IAgentChatOwnerRef;
	/**
	 * The owner this runtime was launched for. Everything that configures the
	 * running process reads it until the relaunch at the next turn boundary
	 * after an owner change: the launcher, sandbox policy, customization and MCP
	 * enablement, MCP customization ids and their publication, server tools,
	 * the config target and approval modes.
	 */
	readonly launchOwner: URI;
	private readonly _controlPlaneRpcTimeoutMs: number;
	private _controlPlaneDesynchronized = false;
	/** The chat's current owner, for per-turn identity: session actions, subagent chat URIs, terminal links and claims, edit attribution, telemetry. */
	private get _ownerSessionUri(): URI { return this._owner.get(); }
	get ownerSessionUri(): URI { return this._owner.get(); }
	get ownerRef(): IAgentChatOwnerRef { return this._owner; }
	/** @deprecated Compatibility alias for SDK callbacks; this is the exact persistence resource. */
	get sessionUri(): URI { return this.resourceUri; }
	private readonly _chatChannelUri: URI;
	/** Fixed persistence scope for this chat; never re-derived from the mutable routing channel. Config reads/writes go through {@link _configTarget} instead — peer chats share that scope but have distinct storage. */
	private readonly _storageUri: URI;
	private readonly _reasoningTiming = this._register(new CopilotReasoningTiming(
		(action, parentToolCallId) => this._emitProgress({ kind: 'action', resource: this._chatChannelUri, action, parentToolCallId }),
		(turnId, responseId, parts) => {
			if (!turnId) {
				this._logService.trace(`[Copilot:${this.sessionId}] Cannot persist reasoning timing without an owning turn`);
				return;
			}
			void this._withDatabase(db => db.setAssistantResponseParts(turnId, responseId, parts)).catch(error =>
				this._logService.error(`[Copilot:${this.sessionId}] Failed to persist response parts`, error));
		},
	));

	get chatChannelUri(): URI {
		return this._chatChannelUri;
	}

	/** Working directory this session operates in, if any. */
	get workingDirectory(): URI | undefined { return this._workingDirectory; }

	/**
	 * Whether the working-directory grant and custom agent hooks applied at
	 * launch still match the current workspace trust.
	 */
	isWorkingDirectoryTrustCurrent(trust: IAgentHostWorkspaceTrust | undefined): boolean {
		return this._wrapper?.launchWorkingDirectoryTrust === getCopilotWorkingDirectoryTrust(this._launchPlan, trust)
			&& this._wrapper.launchCustomAgentHooksEnabled === areCopilotCustomAgentHooksTrusted(this._launchPlan, trust);
	}

	async listPluginMarketplaces(): Promise<Awaited<ReturnType<CopilotSession['rpc']['plugins']['marketplaces']['list']>>['marketplaces']> {
		return (await this._wrapper.session.rpc.plugins.marketplaces.list()).marketplaces;
	}

	async installPlugin(source: string): Promise<void> {
		await installCopilotPlugin(this._pluginCommandApi, reason => this.reloadPlugins(reason), source);
	}

	/**
	 * Prepares the plugins the managed settings require now, even while the
	 * runtime pauses automatic retries after a failure. The runtime reloads
	 * plugins and reports progress and failures through the same
	 * `managed_plugins` events as automatic preparation, so a failure is
	 * still shown in a waiting turn or held for the next one. A retry in which
	 * no plugin failed drops a failure held from earlier, which is outdated.
	 */
	async retryManagedPlugins(): Promise<readonly IAgentManagedPluginRetryEntry[]> {
		this._logService.info(`[Copilot:${this.sessionId}] Retrying managed plugins`);
		this._recordRuntimeMutation('customizationsChanged');
		const { plugins } = await this._pluginMutations.run('retry managed plugins', () => this._wrapper.session.rpc.plugins.retryManaged());
		if (!plugins.some(plugin => plugin.status === 'failed')) {
			this._unshownManagedPluginFailure = undefined;
		}
		return plugins.map(({ spec, status, error }) => error === undefined ? { spec, status } : { spec, status, error });
	}

	async uninstallPlugin(name: string, directSourceId?: string): Promise<void> {
		// The agent reloads every live chat after removal, even if one reload fails.
		await this._pluginCommandApi.uninstall({ name, directSourceId });
	}

	addPluginMarketplace(source: string) {
		return this._pluginCommandApi.marketplaces.add({ source });
	}

	async browsePluginMarketplace(name: string) {
		return (await this._wrapper.session.rpc.plugins.marketplaces.browse({ name })).plugins;
	}

	async removePluginMarketplace(name: string, force?: boolean) {
		return removeCopilotPluginMarketplace(this._pluginCommandApi, reason => this.reloadPlugins(reason), name, force);
	}

	/** Reloads installed plugins into the live SDK session, which can restart its MCP servers. */
	async reloadPlugins(reason: CopilotPluginReloadReason): Promise<void> {
		this._logService.info(`[Copilot:${this.sessionId}] Reloading plugins: reason=${reason}`);
		this._recordRuntimeMutation('customizationsChanged');
		// The SDK declares void, but runtimes can return partial reload failures.
		const result: unknown = await this._pluginMutations.run(`reload plugins for ${this.sessionId}: ${reason}`, () => this._wrapper.session.rpc.plugins.reload());
		if (isPluginReloadResult(result) && result.errors !== undefined) {
			if (!Array.isArray(result.errors) || !result.errors.every(isString)) {
				throw new Error(localize('copilot.pluginReloadInvalid', "The runtime returned an invalid plugin reload result."));
			}
			if (result.errors.length) {
				throw new Error(localize('copilot.pluginReloadFailed', "Plugin reload failed: {0}", result.errors.join('; ')));
			}
		}
	}

	async refreshPluginMarketplaces(name?: string) {
		return (await this._pluginCommandApi.marketplaces.refresh(name ? { name } : {})).results;
	}

	async updatePlugin(name: string) {
		return this._pluginCommandApi.update({ name });
	}

	private get _pluginCommandApi(): ICopilotPluginCommandApi {
		return this._pluginMutations.wrap(this._wrapper.session.rpc.plugins);
	}

	/** Compares one installed plugin with its cached catalog; the runtime never fetches here. */
	checkPluginUpdate(name: string, marketplace: string) {
		return this._wrapper.session.rpc.plugins.checkUpdate({ name, marketplace });
	}

	/** Session-effective inventory is unavailable until the SDK backing is active. */
	async listInstalledPlugins(): Promise<Awaited<ReturnType<CopilotSession['rpc']['plugins']['list']>>['plugins'] | undefined> {
		if (!this._wrapper || this._wrapper.lifecycleState !== 'active') {
			return undefined;
		}
		return (await this._wrapper.session.rpc.plugins.list()).plugins;
	}

	async listPluginMarketplacePlugins(): Promise<readonly { readonly name: string; readonly marketplace: string }[]> {
		const marketplaces = (await this._wrapper.session.rpc.plugins.marketplaces.list()).marketplaces
			.filter(marketplace => marketplace.available !== false);
		const catalogs = await Promise.all(marketplaces.map(async marketplace => {
			try {
				return {
					marketplace: marketplace.name,
					plugins: (await this._wrapper.session.rpc.plugins.marketplaces.browse({ name: marketplace.name })).plugins,
				};
			} catch (error) {
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to browse plugin marketplace '${marketplace.name}' for completions: ${getErrorMessage(error)}`);
				return { marketplace: marketplace.name, plugins: [] };
			}
		}));
		return catalogs.flatMap(catalog => catalog.plugins.map(plugin => ({
			name: plugin.name,
			marketplace: catalog.marketplace,
		})));
	}

	get extensionLaunchDirectories(): readonly URI[] {
		return [
			...(this._launchPlan.workingDirectory ? [this._launchPlan.workingDirectory] : []),
			...(this._launchPlan.additionalDirectories ?? []),
		];
	}

	setExtensionLaunchAdmission(admission: IDisposable): void {
		this._register(admission);
	}

	/** Tracks active tool invocations so we can produce past-tense messages on completion. */
	private readonly _activeToolCalls = new Map<string, ICopilotActiveToolCall>();
	/** Completed tool calls whose completion waits on persistence before it is published in their (possibly handed-off) turn. */
	private readonly _unpublishedToolCompletions = new Map<string, { readonly toolCall: ICopilotActiveToolCall; readonly completion: Promise<void> }>();
	private readonly _streamingToolCalls = new Map<string, ICopilotStreamingToolCall>();
	private readonly _streamingToolDisplaySchedulers = this._register(new DisposableMap<string, RunOnceScheduler>());
	private readonly _subagents = this._register(new CopilotSubagentTracking());
	private _subagentProgressSequencer = new SequencerByKey<string>();
	private readonly _pendingSubagentToolCompletions = new Map<string, DeferredPromise<AgentSignal | undefined>>();
	private readonly _subagentResponsePartState: ICopilotResponsePartState = {
		markdownPartIds: new Map<string, string>(),
	};
	private readonly _resolveAgentName = (agentId: string) => this._subagents.getDisplayName(agentId);
	private readonly _resolveSubagentChat = (agentId: string) => {
		const toolCallId = this._subagents.getToolCallId(agentId);
		return toolCallId === undefined ? undefined : this._subagentChatUri(toolCallId);
	};
	readonly modelCallTurnCorrelation = new ModelCallTurnCorrelation();
	readonly turnInteractionCorrelation: TurnInteractionCorrelation;
	readonly compactionTurnCorrelation = new CompactionTurnCorrelation();
	private readonly _subagentDirectUsageByToolCallId = new Map<string, DirectUsageAccumulator>();
	private readonly _lastSubagentUsageByToolCallId = new Map<string, UsageInfo>();
	/**
	 * Auto's routing decision per subagent. Keyed by tool call rather than turn: a
	 * subagent outlives the root turn that spawned it when steering mints a new one.
	 */
	private readonly _autoModeResolvedByToolCallId = new Map<string, NonNullable<UsageInfoMeta['autoModeResolved']>>();
	private _committedAutoTier: AutoTierSnapshot;
	private readonly _committedAutoTierBySubagentToolCallId = new Map<string, string>();
	private readonly _subagentTaskCompletionSchedulers = this._register(new DisposableMap<string, RunOnceScheduler>());
	private readonly _pendingSubagentLifecycleCompletions = new Map<string, { readonly toolCallId: string; readonly activityRevision: number | undefined; readonly outcome?: SubagentTurnOutcome }>();
	private readonly _subagentTaskCompletionDelay: number;
	/** Bumped when a child starts a model round so a task snapshot taken earlier cannot complete it; entries are dropped on completion. */
	private readonly _subagentActivityRevisions = new Map<string, number>();
	private _backgroundTaskStatusRevision = 0;
	private readonly _backgroundTaskStatusRefreshThrottler = this._register(new Throttler());
	private readonly _backgroundWork = new Map<string, BackgroundWork>();
	private _backgroundWorkObservers = 0;
	private _republishBackgroundWork = false;
	private _refreshDetachedBackgroundShells = false;
	private readonly _backgroundShellRefresh = this._register(new RunOnceScheduler(() => this._refreshBackgroundTasks(true), 5000));
	private readonly _unroutableSubagentToolCallIds = new Set<string>();
	/** Correlates tool execution with the SDK permission lifecycle for `chat.toolApproval` telemetry. */
	private readonly _toolApprovalRecords = new Map<string, {
		permissionRequested: boolean;
		resolvedByHook: boolean;
		requestSandboxBypass: boolean;
		resultKind: PermissionResult['kind'] | undefined;
		decisionSource?: PermissionDecisionSource;
		toolName: string | undefined;
		mcpServerName: string | undefined;
		reported: boolean;
	}>();
	/** Subagent permissions can arrive before their bridged tool start, so retain their agent IDs for routing. */
	private readonly _permissionRequestAgentIds = new Map<string, string>();
	/** Pending permission requests awaiting a renderer-side decision. */
	private readonly _pendingPermissions = new PendingRequestRegistry<PendingPermissionResponse, IPendingPermissionMetadata>();
	/** Server tool calls a person skipped: their handler returns this result instead of executing the tool. */
	private readonly _skippedServerToolResults = new Map<string, string>();
	private readonly _extensionSessionApprovals: Set<string>;
	/** Extension consent requests waiting for the user's decision, by consent ID. */
	private readonly _extensionConsentGates = new Map<string, IExtensionConsentGate>();
	private readonly _onDidAddExtensionConsentGate = this._register(new Emitter<void>());
	/** Fires when a client or a turn is shown an extension consent request. */
	private readonly _onDidShowExtensionConsent = this._register(new Emitter<void>());
	/**
	 * Extensions this runtime did not allow to load, by name. The runtime keeps a person's No, and the extension stays failed,
	 * until it is replaced, so asking again needs a new runtime.
	 */
	private readonly _extensionConsentDenials = new Map<string, IExtensionConsentDenial>();
	/** The consents this runtime asked for, by {@link extensionConsentKey}, whether or not anyone was shown the request. */
	private readonly _extensionConsentRequested = new Set<string>();
	/** How many consent requests people were shown for each extension, in a turn or by a client, which tells whether a canvas open waited for one. */
	private readonly _extensionConsentShownCounts = new Map<string, number>();
	/** UI-initiated canvas opens until the runtime settles them. */
	private readonly _canvasOpens = new Set<ICanvasOpenOperation>();
	/** Background reopens of restored canvases, by instance ID, which a client open of the same canvas waits for instead of opening it again. */
	private readonly _canvasRestores = new Map<string, Promise<AgentCanvasOpenResult>>();
	/** The open each consent request shown to a client belongs to, by consent and instance ID; kept after the open settles so a late answer gets its outcome. */
	private readonly _canvasConsentOpens = new LRUCache<string, ICanvasOpenOperation>(32);
	/** Keys session approvals that must not outlive this runtime. */
	private readonly _runtimeInstanceId = generateUuid();
	/** The working directory the runtime discovered project extensions from; a later change applies only to its replacement. */
	private readonly _launchWorkingDirectory: URI | undefined;
	private _requiresExtensionConsentRetry = false;
	private readonly _onPermissionTurnReady = this._register(new Emitter<void>());
	private readonly _mcpSkillSessionApprovals = new Set<string>();
	private readonly _pendingMcpSkillConsents = new Map<string, DeferredPromise<boolean>>();
	/** Cancels callbacks that began before or during an SDK abort. */
	private readonly _abortCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly _lifetimeCts = this._register(new CancellationTokenSource());
	/** Delays cancelled callbacks until the SDK abort settles or the session is disposed. */
	private _abortBarrier: DeferredPromise<void> | undefined;
	/**
	 * Reuses one user approval for repeated native read/write/shell requests
	 * from the SDK's internal path and operation prompts. Grants are keyed by
	 * tool call ID and consumed once, only when the full {@link safeStringify}
	 * payload matches, including canonical paths and sandbox privileges.
	 * Managed approval requests never reuse an approval.
	 */
	private readonly _approvedDuplicablePermissionSignatures = new Map<string, string>();
	/**
	 * Client tool calls whose `ChatToolCallReady` waits on the permission flow. The runtime can
	 * authorize a custom tool without a permission request (standing approvals, managed allow,
	 * hooks), so the SDK handler, which runs only after authorization, releases a held call whose
	 * permission never ran. `'permission'` marks a call the permission flow owns; `'handler'` marks
	 * a handler that ran before the call's start was observed.
	 */
	private readonly _clientToolReadyWaits = new Map<string, 'permission' | 'handler' | { readonly ready: ChatToolCallReadyAction; readonly parentToolCallId: string | undefined }>();
	/**
	 * Pending user input requests awaiting a renderer-side answer. `responseSource` is set only by a client's
	 * report that a person answered, so a settlement made by teardown stays unattributed.
	 */
	private readonly _pendingUserInputs = new PendingRequestRegistry<
		{ response: ChatInputResponseKind; answers?: Record<string, ChatInputAnswer>; responseSource?: AgentChatInputResponseSource },
		{ questionId: string }
	>();
	/**
	 * Pending elicitation requests awaiting a renderer-side answer. Keyed
	 * by request id; the schema is retained so the completion handler can
	 * project the submitted {@link ChatInputAnswer}s back into the
	 * SDK's {@link ElicitationHandlerResult.content} shape.
	 */
	private readonly _pendingElicitations = new PendingRequestRegistry<
		{ response: ChatInputResponseKind; answers?: Record<string, ChatInputAnswer>; responseSource?: AgentChatInputResponseSource },
		{ schema: ElicitationSchema | undefined }
	>();
	/**
	 * Pending shell authentication prompts, keyed by chat input request id. Only {@link answerShellAuthentication}
	 * delivers an answer: chat state keeps the answers of a `chat/inputCompleted`, so one only cancels the prompt.
	 */
	private readonly _pendingShellAuthentications = new PendingRequestRegistry<IShellAuthenticationOutcome>();
	/**
	 * Pending plan-review requests originating from the CLI's
	 * `exitPlanMode.request` RPC. Tracked separately from
	 * {@link _pendingUserInputs} so the completion handler can resolve the
	 * RPC with a structured {@link CopilotExitPlanModeResponse} (which the CLI
	 * forwards to `session.respondToExitPlanMode`) rather than feeding it
	 * back through the SDK's `ask_user` callback.
	 */
	private readonly _pendingPlanReviews = new PendingRequestRegistry<
		CopilotExitPlanModeResponse,
		{
			readonly actions: readonly string[];
			readonly recommendedAction: string;
			readonly questionId: string;
		}
	>();
	/** Pending questions whether to take over this session from another process ({@link askToTakeOverSessionInUse}). */
	private readonly _pendingSessionTakeovers = new PendingRequestRegistry<boolean>();
	/** File edit tracker for this session. */
	private readonly _editTracker: FileEditTracker;
	private readonly _grepSearchNudge: CopilotGrepSearchNudge;
	private readonly _hookToolDenials = new CopilotHookToolDenials();
	private readonly _pendingOutputCaptures = new Set<Promise<void>>();
	/**
	 * The current protocol turn and its per-turn bookkeeping, or `undefined`
	 * when the session is idle (no active turn). Replaces the former set of
	 * loosely-coupled per-turn fields (`_turnId`, usage counter, streaming
	 * part-id maps) with a single object carrying an explicit
	 * {@link CopilotTurn.state} lifecycle. A {@link MutableDisposable}:
	 * replacing or clearing it disposes the old turn.
	 */
	private readonly _currentTurn = this._register(new MutableDisposable<CopilotTurn>());
	private readonly _idleWaiters = new Set<DeferredPromise<boolean>>();
	private readonly _completedTokenUsage = new Map<string, IAgentTurnTokenUsage>();
	private _hasCompletedTurn = false;
	private _hasSentTurn = false;
	private _completedTurnHistory: Promise<boolean> | undefined;
	private readonly _subagentObservedTokenUsage = new LRUCache<string, ObservedTokenUsage>(256);
	/** Retains token-accounting owners even when a child attempt is not yet routable to a tool call. */
	private readonly _compactionAccountingTurnIds = new LRUCache<string, { readonly turnId: string | undefined }>(200);
	private readonly _observedUsageEventIds = new Set<string>();
	/** Compaction usage events are reconciled with their completion payload before token totals are updated. */
	private readonly _pendingCompactionUsageByToolCallId = new Map<string | undefined, PendingCompactionUsage[]>();
	private readonly _pendingCompactionUsageByAgentId = new Map<string, PendingCompactionUsage[]>();
	/** The compaction attempt currently owning each usage owner, so pending reports
	 * can be scoped to the attempt whose completion consumes them. */
	private readonly _currentCompactionAttemptByOwner = new Map<string | undefined, string>();
	/** Root compaction owners survive turn cancellation until their completion arrives. */
	private readonly _pendingRootCompactionOwners: { readonly attemptId?: string; readonly turnId?: string }[] = [];
	/** Root compaction attempts started and completed, so owners whose completions
	 * were quarantined as ambiguous can be retired once every attempt finished. */
	private _rootCompactionOwnerStarts = 0;
	private _rootCompactionOwnerCompletions = 0;
	private _resumingTurnAwaitingProviderStart: CopilotTurn | undefined;
	private _abortingTurn: CopilotTurn | undefined;
	private _developmentRecoverableError: { readonly turnId: string; remainingFailures: number; readonly totalFailures: number } | undefined;
	private readonly _developmentErrorInjectionEnabled: boolean;
	private _dropLateRootTurnEvents = false;
	/** > 0 while an inline `/compact` history RPC is in flight, so its compaction
	 * events are accounted even though no provider turn boundary cleared the
	 * late-event quarantine. */
	private _inlineCompactionInFlight = 0;
	/**
	 * Set when a root `session.error` ends the protocol turn. The SDK still emits
	 * that failed execution's terminal `session.idle` afterwards, which can arrive
	 * after the client has already started the next turn.
	 */
	private _failedExecutionIdlePending = false;
	private _agentMergeTurn = false;
	private _turnStartCheckpoint: Promise<void> | undefined;
	private _sdkHookCallbacksMayBeSuppressed = false;
	/** MCP servers whose tools Agent Merge turns deny because they expose GitHub. */
	private readonly _agentMergeRestrictedMcpServerNames: ReadonlySet<string>;
	/** Monotonic 0-based ordinal assigned to each turn as it starts, for numeric `turnIndex` telemetry parity. */
	private _nextTurnOrdinal = 0;
	/** Dropped-tool count last surfaced by {@link reportByokToolsCapped}, to avoid repeating the same warning. */
	private _reportedByokDroppedToolCount: number | undefined;
	/**
	 * Protocol turn ID of the active turn, or `''` when idle. Used by file
	 * edit tracking and emitted on per-turn actions.
	 */
	private get _turnId(): string { return this._currentTurn.value?.id ?? ''; }
	/** 0-based ordinal of the active turn within the session, or `0` when idle. */
	private get _turnOrdinal(): number { return this._currentTurn.value?.ordinal ?? 0; }
	/**
	 * Whether the session currently has an in-flight turn. Used by
	 * non-destructive idle release to avoid disconnecting mid-turn.
	 */
	get hasActiveTurn(): boolean { return this._currentTurn.value !== undefined; }
	get hasCompletedTurn(): boolean { return this._hasCompletedTurn; }
	/**
	 * Whether the runtime marks this session as in use by this process, so another client asks before continuing it. It
	 * does from creation, and for a resumed session from the first turn sent after resuming.
	 */
	get isHeldInUse(): boolean { return this._launchPlan.kind === 'create' || this._hasSentTurn; }
	get isEphemeral(): boolean { return this._launchPlan.isEphemeral === true; }
	/** Whether this session's runtime was launched with canvases, which only a relaunch changes. */
	get canvasRuntimeEnabled(): boolean { return this._wrapper?.canvasRuntimeEnabled === true; }
	/** Whether VS Code's `chat.useHooks` setting allowed hooks when this runtime launched. */
	get hooksEnabled(): boolean { return this._wrapper?.launchHooksEnabled !== false; }
	/** Whether the SDK session was launched with Copilot Connectors; `undefined` until it has launched. */
	get connectorsEnabled(): boolean | undefined { return this._wrapper?.launchConnectorsEnabled; }
	/** Reuses persisted history to distinguish restored chats from a chat's first turn. */
	getCompletedTurnHistory(): Promise<boolean> | undefined {
		return this._launchPlan.kind === 'resume'
			? this._completedTurnHistory ??= this._getMappedEvents().then(result => result.turns.some(turn => turn.state === TurnState.Complete))
			: undefined;
	}
	get hasRunningTurn(): boolean {
		const turn = this._currentTurn.value;
		return turn?.isRunning === true && turn.sdkSendInvoked && !this._abortToken.isCancellationRequested;
	}
	/**
	 * Whether a subagent is still in flight: started or resumed and not yet
	 * confirmed complete. A background subagent can still be finishing after
	 * the root turn goes idle, so work that tears down the SDK session must
	 * wait for it as well.
	 */
	get hasActiveSubagents(): boolean { return this._subagents.hasActiveAgents; }
	get usesStaticGitHubToken(): boolean { return this._launchPlan.accountContext === undefined && this._launchPlan.githubCredentials.usesStaticToken; }
	get heldGitHubToken(): string | undefined { return this._wrapper?.githubToken; }
	get launchClient(): CopilotSessionLaunchPlan['client'] { return this._launchPlan.client; }

	/** Whether the SDK session holds its GitHub credential, which Next Action Prediction's options must follow. */
	private _holdsRuntimeCredential(wrapper: CopilotSessionWrapper): boolean {
		const credentials = this._launchPlan.githubCredentials;
		return this._launchPlan.accountContext !== undefined
			|| (credentials.clientAuthenticated ?? (credentials.usesStaticToken ? wrapper.githubToken !== undefined : credentials.token !== undefined));
	}

	installSandboxCertificate(scopeId: string): Promise<void> {
		return this._sandbox.installCertificate(scopeId);
	}

	rotateSandboxCertificate(scopeId: string): Promise<void> {
		return this._sandbox.rotateCertificate(scopeId);
	}

	removeSandboxCertificate(scopeId: string): Promise<void> {
		return this._sandbox.removeCertificate(scopeId);
	}

	refreshSandboxCertificate(scopeId?: string): Promise<void> {
		return this._sandbox.refreshCertificateDiagnostics(scopeId);
	}

	get usesScopedGitHubCredentials(): boolean { return this._launchPlan.githubCredentials.usesScopedCredential; }

	assertScopedCredential(credential: IAgentHostScopedCredential): void {
		if (!this._launchPlan.githubCredentials.isCurrentCredential(credential)) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The Copilot runtime does not own the captured turn credential');
		}
		this._assertScopedGitHubCredential();
	}
	get chatUri(): URI { return this._chatChannelUri; }
	get currentTurnId(): string | undefined { return this._currentTurn.value?.id; }

	/** The host turn that owns a HydraFusion workflow, when this session has seen it. */
	getFusionTurnId(fusionId: string): string | undefined {
		return this._fusionEventTurnIds.get(`fusion:${fusionId}`);
	}

	get isDisposed(): boolean { return this._store.isDisposed; }

	/** Waits for idle, or returns false if the runtime is disposed first. */
	async waitForIdle(token: CancellationToken = CancellationToken.None): Promise<boolean> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (this.isDisposed) {
			return false;
		}
		if (!this.hasActiveTurn) {
			return true;
		}
		const waiter = new DeferredPromise<boolean>();
		this._idleWaiters.add(waiter);
		try {
			return await raceCancellationError(waiter.p, token);
		} finally {
			this._idleWaiters.delete(waiter);
			waiter.complete(false);
		}
	}

	/**
	 * Does a pre-warmed session's first-turn preparation ahead of the first message.
	 *
	 * Creating an SDK session leaves MCP lazy until the first message or the first
	 * `session.mcp.list`, while `rpc.mcp.listConfigured` deliberately does not
	 * start anything; listing is therefore what brings the servers, and any
	 * sign-in they require, up before the user sends. Tools are initialized after
	 * listing so the runtime's cached tool catalog, including memory preparation,
	 * already holds the MCP tools; the first turn reuses it unless the session's
	 * configuration changes before the send. The catalog is built only after the
	 * launch's Connector reconciliation, which would otherwise replace its MCP
	 * servers and tools, and not once `token` is cancelled (the session was
	 * claimed or discarded) or a turn has started. Resolves whether the tools
	 * were initialized.
	 */
	async warmUp(token: CancellationToken): Promise<boolean> {
		const wrapper = this._wrapper;
		await Promise.all([
			wrapper.session.rpc.mcp.list(),
			// Cancellation retains the pending request, as in Connector refreshes.
			this._launchConnectorReconcile ? raceCancellation(this._launchConnectorReconcile, token) : undefined,
		]);
		if (token.isCancellationRequested || this.isDisposed || this._wrapper !== wrapper || this.hasActiveTurn) {
			return false;
		}
		await wrapper.session.rpc.tools.initializeAndValidate();
		if (!this.isDisposed && this._wrapper === wrapper) {
			this._runtimeToolsInitialized = true;
			this._checkRuntimeOwnedTools();
			// A claimed session then already offers the client tools the runtime does not have.
			await raceCancellation(this._runtimeOwnedToolCheck ?? Promise.resolve(), token);
		}
		return true;
	}

	/**
	 * Holds `agentHost.copilotSdkSessionError` reports until
	 * {@link releaseHeldSessionErrorTelemetry}. A pre-warmed session may never
	 * be used, so its errors only count once a send claims it; disposing the
	 * session without releasing drops them.
	 */
	holdSessionErrorTelemetry(): void {
		this._heldSessionErrorReports ??= [];
	}

	/** Reports the session errors held since {@link holdSessionErrorTelemetry} and stops holding. */
	releaseHeldSessionErrorTelemetry(): void {
		const held = this._heldSessionErrorReports;
		this._heldSessionErrorReports = undefined;
		for (const report of held ?? []) {
			report();
		}
	}

	markConnectorConfigurationChanged(forceConnectorName?: string): void {
		this._pendingConnectorRefreshes.set(forceConnectorName, ++this._connectorRefreshGeneration);
		if (forceConnectorName !== undefined && (this.hasActiveTurn || this.hasActiveSubagents)) {
			// Reconciliation waits for the turn, which may itself wait on these requests; release them so the
			// runtime retries with the session credential that was rebound before this refresh was requested.
			this._cancelStaleCopilotConnectorAuthRequests(this._pendingCopilotConnectorAuthRequestIds(forceConnectorName));
		}
	}

	get hasPendingConnectorRefresh(): boolean {
		return this._pendingConnectorRefreshes.size > 0;
	}

	/** Called under the provider's per-chat queue, or before the initialized session is registered. */
	refreshConnectors(token: CancellationToken = CancellationToken.None): Promise<void> {
		if (token.isCancellationRequested) {
			return Promise.resolve();
		}
		if (!this._connectorRefresh) {
			const cancellation = new CancellationTokenSource();
			this._connectorRefreshCancellation.value = cancellation;
			const timeoutHandle = disposableTimeout(() => cancellation.cancel(), this._connectorRefreshTimeoutMs);
			const refresh = this._doRefreshConnectors(cancellation.token).finally(() => {
				timeoutHandle.dispose();
				if (this._connectorRefreshCancellation.value === cancellation) {
					this._connectorRefreshCancellation.clear();
				}
				if (this._connectorRefresh === refresh) {
					this._connectorRefresh = undefined;
				}
			});
			this._connectorRefresh = refresh;
		}
		const listener = token.onCancellationRequested(() => this.cancelConnectorRefresh());
		return this._connectorRefresh.finally(() => listener.dispose());
	}

	cancelConnectorRefresh(): void {
		this._connectorRefreshCancellation.value?.cancel();
	}

	/** Releases callbacks for one server before Stop waits for ordered lifecycle work. */
	cancelMcpServerAuthentication(id: string): void {
		const serverName = this._mcpCustomizations.serverNameForCustomizationId(id);
		if (serverName) {
			this._cancelPendingMcpAuthRequestsForServer(serverName);
		}
	}

	private async _doRefreshConnectors(token: CancellationToken): Promise<void> {
		if (this._launchConnectorReconcile) {
			// Cancellation retains the pending request, as below.
			await raceCancellation(this._launchConnectorReconcile, token);
		}
		const canReconcile = () => !token.isCancellationRequested && !this.isDisposed && !this.hasActiveTurn && !this.hasActiveSubagents
			&& this._mcpServerControlOperations === 0
			&& this._configurationService.getRootValue(platformRootSchema, AgentHostMcpConnectorsEnabledConfigKey) === true;
		const canStart = () => canReconcile() && !this._outstandingConnectorReconcile;
		while (this.hasPendingConnectorRefresh && canStart()) {
			const generation = this._connectorRefreshGeneration;
			const requests = [...this._pendingConnectorRefreshes];
			for (const [forceConnectorName, requestGeneration] of requests) {
				if (!canStart()) {
					return;
				}
				let provisionalRestarts: ReadonlyMap<string, IProvisionalMcpServerRestart> | undefined;
				let reconciled = false;
				try {
					// Apply customization enablement before connector reconciliation checks for stopped servers.
					await raceCancellationError(this._reconcileMcpServerEnablement(), token);
					if (!canReconcile()) {
						return;
					}
					// Requests raised before a forced reconcile carry the credential the reconcile replaces.
					const staleAuthRequestIds = forceConnectorName !== undefined ? this._pendingCopilotConnectorAuthRequestIds(forceConnectorName) : [];
					provisionalRestarts = this._markCopilotConnectorServersRestarting(staleAuthRequestIds);
					const result = await reconcileCopilotConnectors(this._wrapper.session, this._logService, {
						forceConnectorName,
						canReconcile,
						preserveStoppedServers: true,
						token,
						onReconcileRequested: rpc => {
							this._recordRuntimeMutation('customizationsChanged');
							this._trackConnectorReconcile(rpc);
						},
					});
					reconciled = result.reconciled;
					if (reconciled) {
						// The runtime restarted these servers, so their requests are stale even if this refresh is now cancelled.
						this._cancelStaleCopilotConnectorAuthRequests(staleAuthRequestIds);
					}
					if (token.isCancellationRequested || this.isDisposed) {
						return;
					}
					// Resolve newly discovered names before publishing their inventory or tools.
					await raceCancellationError(this._reconcileMcpServerEnablement(), token);
					if (token.isCancellationRequested || this.isDisposed) {
						return;
					}
					if (result.connectorServers) {
						await this._setCopilotConnectorServers(result.connectorServers);
					}
					await raceCancellationError(this._refreshMcpServersFromRpc(), token);
					if (token.isCancellationRequested || this.isDisposed) {
						return;
					}
					this._fireMcpToolsListChanged();
					if (result.reconciled && this._pendingConnectorRefreshes.get(forceConnectorName) === requestGeneration) {
						this._pendingConnectorRefreshes.delete(forceConnectorName);
					}
				} catch (error) {
					if (isCancellationError(error) && token.isCancellationRequested) {
						this._retryAfterConnectorReconcile ||= !!this._outstandingConnectorReconcile;
						this._logService.info(`[Copilot:${this.sessionId}] Connector MCP refresh was cancelled or timed out; retaining the request for retry`);
					} else {
						this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh Connector MCP state; retaining the request for retry`, error);
					}
					return;
				} finally {
					if (!reconciled && provisionalRestarts) {
						this._restoreProvisionalMcpServerRestarts(provisionalRestarts);
					}
				}
			}
			if (generation === this._connectorRefreshGeneration) {
				return;
			}
		}
	}

	private _pendingCopilotConnectorAuthRequestIds(connectorName: string): readonly string[] {
		const requestIds: string[] = [];
		for (const [requestId, pending] of this._pendingMcpAuthRequests.entries()) {
			if (this._copilotConnectorServers.get(pending.serverName)?.connectorName === connectorName) {
				requestIds.push(requestId);
			}
		}
		return requestIds;
	}

	/**
	 * A forced reconcile restarts these servers; show it rather than the challenge the restart supersedes. Returns
	 * the provisional states so they can be rolled back if reconciliation does not happen.
	 */
	private _markCopilotConnectorServersRestarting(requestIds: readonly string[]): ReadonlyMap<string, IProvisionalMcpServerRestart> {
		const restarts = new Map<string, IProvisionalMcpServerRestart>();
		const serverNames = new Set(requestIds.map(requestId => this._pendingMcpAuthRequests.getMetadata(requestId)?.serverName));
		for (const serverName of serverNames) {
			const previous = serverName !== undefined ? this._mcpCustomizations.stateForServer(serverName) : undefined;
			if (serverName === undefined || previous?.kind !== McpServerStatus.AuthRequired) {
				continue;
			}
			this._mcpCustomizations.applyOne({
				name: serverName,
				displayName: this._copilotConnectorServers.get(serverName)?.displayName,
				state: { kind: McpServerStatus.Starting },
				allowAuthRequiredToStarting: true,
			});
			const provisional = this._mcpCustomizations.stateForServer(serverName);
			if (provisional && provisional !== previous) {
				restarts.set(serverName, { previous, provisional });
			}
		}
		return restarts;
	}

	/**
	 * Restores the challenge of servers whose forced reconcile never ran. A server whose state changed since, or whose
	 * request no longer waits for authentication, already has a newer lifecycle and is left alone.
	 */
	private _restoreProvisionalMcpServerRestarts(restarts: ReadonlyMap<string, IProvisionalMcpServerRestart>): void {
		if (this.isDisposed) {
			return;
		}
		for (const [serverName, { previous, provisional }] of restarts) {
			if (this._mcpCustomizations.stateForServer(serverName) !== provisional || !this._hasPendingMcpAuthentication(serverName)) {
				continue;
			}
			this._logService.info(`[Copilot:${this.sessionId}] Restoring the authentication challenge of Connector-owned MCP server '${serverName}' because its reconciliation did not run`);
			this._mcpCustomizations.applyOne({
				name: serverName,
				displayName: this._copilotConnectorServers.get(serverName)?.displayName,
				state: previous,
			});
		}
	}

	/**
	 * The runtime drops its side of these requests when it restarts the Connector's servers with the session
	 * credential, so release them; requests raised by the restarted servers are kept.
	 */
	private _cancelStaleCopilotConnectorAuthRequests(requestIds: readonly string[]): void {
		for (const requestId of requestIds) {
			const pending = this._pendingMcpAuthRequests.getMetadata(requestId);
			if (!pending) {
				continue;
			}
			this._disableMcpTokenCompletion(pending.serverName, requestId);
			for (const toolCall of pending.toolCalls) {
				this._emitAction({
					type: ActionType.ChatToolCallAuthResolved,
					turnId: toolCall.turnId,
					toolCallId: toolCall.toolCallId,
				}, toolCall.parentToolCallId);
			}
			if (this._pendingMcpAuthRequests.respond(requestId, { kind: 'cancelled' })) {
				this._logService.info(`[Copilot:${this.sessionId}] Cancelled a stale authentication request from Connector-owned MCP server '${pending.serverName}' after Connector reconciliation`);
			}
		}
	}

	private _trackConnectorReconcile(rpc: Promise<unknown>): void {
		const outstanding = rpc.then(() => undefined, () => undefined).finally(() => {
			if (this._outstandingConnectorReconcile !== outstanding) {
				return;
			}
			this._outstandingConnectorReconcile = undefined;
			if (this._retryAfterConnectorReconcile) {
				this._retryAfterConnectorReconcile = false;
				if (!this.isDisposed && this.hasPendingConnectorRefresh) {
					this._onConnectorRefreshRetryable(this);
				}
			}
		});
		this._outstandingConnectorReconcile = outstanding;
	}

	/**
	 * Captures terminal-only observed usage, excluding descendants and restored history.
	 * Child snapshots are frozen by canonical turn id before their owning tool resumes.
	 */
	getTurnTokenUsage(turnId: string, parentToolCallId?: string): IAgentTurnTokenUsage | undefined {
		if (parentToolCallId) {
			const key = `${parentToolCallId}\0${turnId}`;
			const cached = this._completedTokenUsage.get(key);
			if (cached) {
				return cached;
			}
			const snapshot = this._subagentObservedTokenUsage.get(parentToolCallId)?.snapshot();
			if (snapshot) {
				this._cacheTokenUsage(key, snapshot);
			}
			return snapshot;
		}
		return this._currentTurn.value?.id === turnId
			? this._currentTurn.value.observedTokenUsage.snapshot()
			: this._completedTokenUsage.get(turnId);
	}

	getTurnDiagnosticSnapshot(turnId: string): IAgentTurnDiagnosticSnapshot | undefined {
		const currentTurn = this._currentTurn.value;
		const turn = currentTurn?.id === turnId ? currentTurn : undefined;
		if (!turn) {
			return undefined;
		}
		return {
			state: 'available',
			providerCallState: turn.providerCallState,
			providerTurnStarted: turn.providerTurnStarted,
			providerSessionState: this._wrapper.lifecycleState,
		};
	}
	get currentTurnClientType(): AgentHostClientType { return this._currentTurn.value?.clientType ?? AgentHostClientType.Unknown; }
	get currentTurnClientContext(): IAgentHostClientTelemetryContext | undefined { return this._currentTurn.value?.clientContext; }

	/**
	 * Account context for a forwarded runtime row that names no model call: the context a subagent captured
	 * at its start when the row names one (none if the host never tracked it), otherwise the active turn's.
	 * A chat on a scoped GitHub credential gets none, since its turn context describes the host's account.
	 */
	telemetryContextForRow(agentId: string | undefined): IAgentTelemetryContext | undefined {
		if (this.usesScopedGitHubCredentials) {
			return undefined;
		}
		if (agentId) {
			const toolCallId = this._subagents.getToolCallId(agentId);
			return toolCallId === undefined ? undefined : this._subagents.getAccountContext(toolCallId);
		}
		return this._currentTurn.value?.telemetryContext;
	}

	async collectDebugLogs(outputDirectory: URI, includeSessionLogs: boolean): Promise<boolean> {
		let result: Awaited<ReturnType<CopilotSession['rpc']['debug']['collectLogs']>>;
		// The SDK can publish session.idle before its events journal is visible on disk.
		for (let attempt = 0; ; attempt++) {
			result = await this._wrapper.session.rpc.debug.collectLogs({
				destination: { kind: 'directory', outputDirectory: outputDirectory.fsPath },
				include: {
					events: includeSessionLogs,
					processLogs: true,
					previousProcessLogLimit: 1,
					shellLogs: includeSessionLogs,
				},
			});
			const eventLogPending = includeSessionLogs && result.skippedEntries?.some(entry => entry.bundlePath === 'events.jsonl' && entry.reason === 'not found');
			if (!eventLogPending || attempt === DEBUG_LOG_COLLECTION_RETRY_ATTEMPTS - 1) {
				break;
			}
			if (result.kind === 'directory' && result.path !== outputDirectory.fsPath) {
				await rm(result.path, { recursive: true, force: true });
			}
			await timeout(DEBUG_LOG_COLLECTION_RETRY_DELAY_MS);
		}
		if (result.kind !== 'directory' || result.path === outputDirectory.fsPath) {
			return result.entries.length > 0;
		}
		try {
			await cp(result.path, outputDirectory.fsPath, { recursive: true });
		} finally {
			await rm(result.path, { recursive: true, force: true });
		}
		return result.entries.length > 0;
	}

	/**
	 * Last model id seen on the SDK's per-LLM-call `Usage` event (or a
	 * direct {@link setModel} call). We rely on the
	 * `Usage` event rather than the tool-call event itself because
	 * tool-call events don't carry the model id; the `Usage` event for
	 * an LLM turn precedes that turn's `tool_use` events.
	 */
	private _lastSeenModelId: string | undefined;
	/**
	 * Latest session-wide nano-AIU total reported by the SDK's usage metrics
	 * (`rpc.usage.getMetrics`), which is authoritative for what the session as a
	 * whole has been billed: it folds in every model call plus compaction,
	 * covers work billed while no turn was active, and survives resume.
	 *
	 * Deliberately *not* used to derive per-turn cost. It is session-scoped and
	 * read asynchronously, so differencing it against a previous reading races
	 * turn boundaries — the SDK's terminal `session.idle` can close a turn while
	 * a read is still in flight. Per-turn cost comes from the synchronous
	 * per-event `copilotUsage` instead (see {@link CopilotTurn.copilotNanoAiu}).
	 */
	private _sessionTotalNanoAiu = 0;
	private _sessionAiCreditsStatus: NonNullable<UsageInfoMeta['copilotUsage']>['sessionAiCreditsStatus'];
	private readonly _toolUsageRequestIds = new Set<string>();
	private _promptCacheState: ISessionPromptCacheState | undefined;
	private _promptCacheRefreshGeneration = 0;
	/** Reads the latest retained host snapshot for this session. */
	private readonly _hostCustomizations: () => readonly Customization[];
	private readonly _getUserMcpServers: ICopilotAgentSessionOptions['getUserMcpServers'];
	private readonly _sdkExecutionSequencer = new Sequencer();
	private _sdkExecutionStarted = false;
	/**
	 * Serializes the metrics reads behind {@link _refreshSessionUsageMetrics}. Several
	 * handlers refresh the total, so without this their RPCs overlap and an older
	 * one resolving last would publish a session cost that visibly regresses. A
	 * high-water mark cannot be used to reject stale reads instead, because the
	 * total is legitimately non-monotonic (see the truncation note below). Keeping
	 * one read in flight makes out-of-order resolution impossible, and coalesces
	 * the redundant reads that a burst of usage events would otherwise issue.
	 */
	private readonly _sessionUsageMetricsRefreshThrottler = this._register(new Throttler());
	/** SDK session wrapper, set by {@link initializeSession}. */
	private _wrapper!: CopilotSessionWrapper;
	private readonly _mcpServerLogs: CopilotMcpServerLogs;
	/** Workspace-trust reconciliations in flight, which {@link destroySession} lets finish before disconnecting. */
	private readonly _projectExtensionTrustReconciliations = new Set<Promise<void>>();
	/** Set once {@link destroySession} starts: trust reconciliation sends a retiring runtime no further requests. */
	private _retiring = false;
	private readonly _wrapperDisposables = this._register(new DisposableStore());
	private readonly _nextActionPredictionHub: CopilotNextActionPredictionHub | undefined;
	private _nextActionPrediction: CopilotNextActionPredictionBridge | undefined;
	private _nextActionPredictionApplied: NextActionPredictionOptions | undefined;
	private _nextActionPredictionSync: Promise<void> = Promise.resolve();
	/** What the runtime published while the SDK session launched, before its bridge listened: a resume's restored offers. */
	private _launchedNextActionPredictionChange: NextActionPredictionSnapshot | undefined;
	/** Session error reports deferred while this session is an unclaimed pre-warmed session. */
	private _heldSessionErrorReports: (() => void)[] | undefined;
	/** BYOK providers and models registered on {@link _wrapper}; seeded at launch and grown by {@link syncByokModels}. */
	private _registeredByokConfig: ICopilotByokSessionConfig = {};
	private readonly _byokSync = new Sequencer();
	/** The open on-device attribution turn; only with a local model provider. */
	private _localModelTurn: { readonly turnId: string; readonly generation: number } | undefined;
	/** The last root-scope usage reported for a turn; the attribution is merged into it (`ChatUsage` replaces usage). */
	private _lastRootUsage: { readonly turnId: string; readonly usage: UsageInfo } | undefined;
	/** The last usage emitted for the root scope, carried into later emissions so
	 * top-level counters and metadata survive between reports. */
	private _lastParentUsage: UsageInfo | undefined;
	private _lastParentUsageTurnId: string | undefined;
	/** The session's selected model id, for usage accounting of bound direct chats. */
	private _localModelSelection: string | undefined;
	private _workingDirectoryMutationInProgress = false;
	private _requiresRestartAfterWorkingDirectoryChange = false;
	private _requiresRestartAfterModelChange = false;
	private _requiresRestartAfterTelemetryRevocation = false;
	private _rootContextAttributionGeneration = 0;
	private _requiresRestartAfterProjectExtensionRevocation = false;
	private readonly _slashCommandProvider: CopilotSlashCommandProvider;
	/** Last agent mode pushed to the SDK via {@link applyMode}, to elide redundant `rpc.mode.set` calls. */
	private _lastAppliedMode: CopilotSdkMode | undefined;
	/** Last SDK agent selection: null is deselected; undefined means a resumed selection is not yet known. */
	private _lastAppliedAgent: string | null | undefined;
	private _lastAppliedPermissionMode: PermissionMode | undefined;
	/** The permission mode the current launch asked the runtime to open the session in. */
	private _launchPermissionMode: PermissionMode | undefined;
	private readonly _approvalPolicy = new CopilotSessionApprovalPolicy();
	private _experimentalModeEnabled = false;
	private readonly _permissionModeSequencer = new Sequencer();
	/** Settles when this session observes the runtime's top-level `session.managed_settings_resolved` event. */
	private readonly _managedSettingsResolved = new DeferredPromise<void>();
	private readonly _sandbox: CopilotSessionSandbox;
	private readonly _mcpEnablementSequencer = new Sequencer();
	private readonly _mcpServerLifecycleSequencer = new SequencerByKey<string>();
	private _runtimeMutation: { cause: CopilotRuntimeMutation; sequence: number } | undefined;
	private readonly _mcpRestartStates = new Map<string, { sequence: number; running: boolean; connected: boolean; stopped: boolean }>();
	/** The opening launch, whose MCP lifecycle reaches only its launch-time event callback until the wrapper subscribes. */
	private _launchMcpRestartObserver: object | undefined;
	/** Restarts observed before the first wrapper attaches; resumed history, which needs the wrapper, decides their first-turn state. */
	private readonly _unattachedMcpRestarts: CopilotRuntimeRestartEvent[] = [];
	private readonly _steeringMessagesInFlight = new Set<string>();
	/**
	 * Steering messages that have been accepted by the SDK but not yet
	 * surfaced to the chat UI as a separate user message. When the SDK
	 * echoes a steering through a `user.message` event whose `content`
	 * matches one of these entries, we finalize the in-flight turn and
	 * dispatch a new {@link ActionType.ChatTurnStarted} whose
	 * `userMessage` is the steering content. The reducer also removes
	 * the pending steering via the action's `queuedMessageId`.
	 *
	 * Entries left here at abort/dispose time are flushed as
	 * `steering_consumed` signals so the chat UI's pending state still
	 * clears in cleanup paths where we never observe the echo.
	 */
	private readonly _pendingSteeringFlips = new Map<string, IPendingSteering>();

	/** Contributions successfully applied to the SDK session. */
	private _appliedSnapshot: IActiveClientSnapshot;
	private _clientToolConfiguration: ICopilotClientToolConfiguration | undefined;
	/** Whether the launched system message is eligible for the progress-update experiment, fixed with it at launch. */
	private _progressUpdatesPromptEligible = false;
	/** Whether the launched session enabled Copilot Memory with an experiment-controlled placement, fixed with its SDK config at launch. */
	private _memoryModeEligible = false;
	private _pendingClientToolReplacement: ICopilotClientToolReplacement | undefined;
	private readonly _appliedPluginSources: ReadonlySet<string>;
	private readonly _appliedPluginDirectories: readonly URI[];
	private readonly _runtimePluginRoots: readonly URI[];
	private readonly _projectedMcpServerLaunchEnablement: ReadonlyMap<string, boolean>;
	private readonly _declaredMcpServerNames: ReadonlySet<string>;
	/** Last host-applied values, retained until SDK-native servers return to their inherited defaults. */
	private readonly _hostMcpServerEnablement = new Map<string, boolean>();
	private _mcpLaunchConfigurationDirty = false;
	private readonly _observedMcpEnablementOverrides = new Map<string, boolean>();
	private readonly _mcpConfiguredEnablement = new Map<string, boolean>();
	private readonly _mcpObservedEnablementRequestVersions = new Map<string, number>();
	private readonly _expectedMcpEnablementChanges = new Map<string, boolean>();
	/** Secondary filesystem roots successfully applied by the launch transaction. */
	private readonly _appliedAdditionalDirectories: readonly URI[];
	/**
	 * Live owning-client identity, read at tool-call stamp time so a window
	 * reload that re-pushes identical tools with a new `clientId` stamps
	 * subsequent client tool calls with the current id rather than the one
	 * frozen into {@link _appliedSnapshot}.
	 */
	private readonly _activeClientToolSet: ActiveClientToolSet;
	private readonly _currentActiveClientToolSet: () => ActiveClientToolSet | undefined;
	/** Whether a client's host-published membership includes this chat. */
	private readonly _clientReachesChat: (clientId: string, chat: URI) => boolean;
	/** Tool names that are client-provided, derived from snapshot. */
	private _clientToolNames: ReadonlySet<string>;
	/**
	 * Whether the launched runtime has its own tool under each of {@link RUNTIME_OWNED_TOOL_NAMES}. Read once per launch,
	 * while every client tool under those names is still withheld: once one is offered, the runtime lists it too.
	 * A name without an entry is still unknown.
	 */
	private readonly _runtimeOwnedToolPresence = new Map<string, boolean>();
	private _runtimeOwnedToolRead: Promise<void> | undefined;
	private _runtimeOwnedToolCheck: Promise<void> | undefined;
	/** Whether the launched runtime has initialized its tools; before that it lists only the host's. */
	private _runtimeToolsInitialized = false;
	/**
	 * Definitions offered by an in-flight {@link updateClientTools}; the runtime may call them before the replacement settles.
	 * Excludes withheld definitions, which must not take over calls to a same-named tool the runtime still runs.
	 */
	private _offeredClientTools: readonly ToolDefinition[] | undefined;
	/** Tool-search decision supplied by the launcher that built this SDK session. */
	private _toolSearchActive = false;
	private _clientToolReplacement: Promise<void> | undefined;
	/** Deferred promises for pending client tool calls, keyed by toolCallId. */
	private readonly _pendingClientToolCalls = new PendingRequestRegistry<ToolResultObject>();
	/** One-shot SDK callbacks, keyed by request id; answering one delivers a token but does not confirm acceptance. */
	private readonly _pendingMcpAuthRequests = new PendingRequestRegistry<McpAuthResult | null | undefined, IPendingMcpAuthRequest>();
	private _connectorRefreshGeneration = 0;
	private readonly _pendingConnectorRefreshes = new Map<string | undefined, number>();
	private _connectorRefresh: Promise<void> | undefined;
	/** The current SDK session's launch-time Connector reconciliation while it settles; Connector-dependent work waits for it. */
	private _launchConnectorReconcile: Promise<void> | undefined;
	private readonly _connectorRefreshCancellation = this._register(new MutableDisposable<CancellationTokenSource>());
	private _outstandingConnectorReconcile: Promise<void> | undefined;
	private _retryAfterConnectorReconcile = false;
	private readonly _connectorRefreshTimeoutMs: number;
	private readonly _connectorOwnershipLookupTimeoutMs: number;
	private readonly _onConnectorRefreshRetryable: (session: CopilotAgentSession) => void;
	private _mcpServerControlOperations = 0;
	private readonly _copilotConnectorServers = new Map<string, ICopilotConnectorServer>();
	/** Incremented whenever reconciliation replaces {@link _copilotConnectorServers}. */
	private _copilotConnectorServersGeneration = 0;
	private _copilotConnectorAuthorizationRequired = false;
	/**
	 * Retains challenge metadata and its latest callback id so token delivery can report Starting.
	 * Connected and needs-auth statuses remain the final lifecycle authority.
	 */
	private readonly _lastMcpAuthRequirements = new Map<string, ILastMcpAuthRequirement>();
	/** Latest SDK status per server, used to notice a server leaving `connected`. */
	private readonly _mcpSdkStatus = new Map<string, SdkMcpServerStatus>();
	/** Servers whose current connection has loaded tools, from lifecycle events or inventory `toolsLoaded`. */
	private readonly _mcpToolsLoaded = new Set<string>();
	/** Invalidates inventory snapshots when lifecycle events or authentication challenges arrive. */
	private _mcpLifecycleVersion = 0;
	private _mcpInventoryRequestVersion = 0;
	private _mcpInventoryRefresh: Promise<void> = Promise.resolve();
	/**
	 * Servers reconnecting after an accepted OAuth token. The runtime reports their new connection's tools without a
	 * `connected` status change, so their next tools-loaded event is treated as connected.
	 */
	private readonly _mcpAwaitingOAuthReconnect = new Set<string>();
	/**
	 * Configuration knowledge that MCP provenance is derived from. Only inventory and configuration reads update
	 * these; lifecycle events never do, so a status change can never alter where a server appears to come from.
	 */
	private _mcpInventoryProvenance: ReadonlyMap<string, Pick<McpServer, 'source' | 'sourcePlugin' | 'url'>> = new Map();
	private _userMcpServers: UserMcpServers = {};
	private _userMcpServersRequestVersion = 0;
	/** `pending-edit-content:` URIs written during permission requests, keyed
	 *  by toolCallId. Cleaned up when the permission resolves or the session
	 *  is disposed. */
	private readonly _pendingEditContentUris = new Map<string, URI>();

	private readonly _onDidSessionProgress: Emitter<AgentSignal>;
	private readonly _sessionLauncher: ICopilotSessionLauncher;
	/** Last config materialized and pushed, so unchanged turns do no file I/O or RPC. */
	private _lastAppliedShellInitScripts: string | undefined;
	/** Path registered with the SDK, so content-only changes rewrite the file without an RPC. */
	private _registeredShellInitScriptPath: string | undefined;
	/** Set once a script file may exist; gates the sandbox grant and dispose-time cleanup. */
	private _shellInitScriptMaterialized = false;
	private readonly _shellInitScriptSequencer = new Sequencer();
	private readonly _imageGenerationSequencer = new Sequencer();
	private _appliedImageGenerationEnabled: boolean | undefined;
	private _appliedImageGenerationWatermark: boolean | undefined;
	private readonly _assistedApprovalInstructionsSequencer = new Sequencer();
	/** Instructions the live SDK session holds; the runtime keeps them in memory only, so each launch starts empty. */
	private _appliedAssistedApprovalInstructions = '';
	private _assistedApprovalRepositoryContext: Promise<void> | undefined;
	private _shellInitScriptDisposing = false;
	/**
	 * Scopes this instance's script files so a disposed predecessor's queued
	 * cleanup for the same SDK session cannot delete a successor's live script.
	 */
	private readonly _shellInitScriptInstanceId = generateUuid().substring(0, 8);
	private readonly _launchPlan: CopilotSessionLaunchPlan;
	private readonly _onHistoryRewritten: (() => void) | undefined;
	private readonly _onHostInstructionsDelivered: (() => void) | undefined;
	/** The turn whose prompt was given the host instructions, until the runtime echoes that prompt. A prompt it rejects or a hook blocks is never echoed. */
	private _hostInstructionsHandedOutTo: CopilotTurn | undefined;
	/** The ids of the root messages echoed in that turn since. */
	private _hostInstructionsEchoes: (string | undefined)[] = [];
	/** The prompt the runtime accepted for the turn being sent: by the message id its send returned or, for a fleet start, which returns none, without one. */
	private _acceptedPrompt: { readonly turn: CopilotTurn; readonly messageId: string | undefined } | undefined;
	private readonly _modelConfigurationOwner = generateUuid();
	private _modelConfigurationGeneration = 0;
	private readonly _modelConfigurationRefresh = this._register(new Throttler());
	private _requestedModel: ModelSelection | undefined;
	private _appliedModelSelection: ModelSelection | undefined;
	/** The model {@link setModel} is switching to, while it withdraws the previous model's provider. */
	private _switchingToModel: string | undefined;
	/** Whether the runtime deselected {@link _switchingToModel} before {@link setModel} returned. */
	private _switchTargetDeselected = false;
	/**
	 * Whether the runtime no longer has {@link _requestedModel} selected, because its model source was
	 * withdrawn or can't be registered. The next turn selects it again or fails; it never runs on another model.
	 */
	private _requestedModelDeselected = false;
	/**
	 * Whether the runtime may omit reasoning summaries for this session, which it keeps across model changes, so
	 * {@link setModel} restores its default when the session leaves a model that omits them.
	 */
	private _reasoningSummaryOmitted = false;
	private readonly _onSessionEvent: ((event: SessionEvent) => void) | undefined;
	private readonly _onDidAttachWrapper: (() => void) | undefined;
	private readonly _startSessionSync: ICopilotAgentSessionOptions['startSessionSync'];
	private readonly _stopSessionSync: ICopilotAgentSessionOptions['stopSessionSync'];
	private readonly _canvasByInstanceId = new Map<string, ICanvasProjectionEntry>();
	/** In-flight user closes by canvas channel, so concurrent requests from several clients share one RPC. */
	private readonly _canvasCloses = new Map<string, Promise<void>>();
	/** Closed events still expected, by instance ID, for closes applied when the runtime acknowledged them first. */
	private readonly _expectedCanvasClosedEvents = new Map<string, number>();
	private readonly _deferredCanvasCloseInstanceIds = new Set<string>();
	private readonly _settledDeferredCanvasCloseInstanceIds = new Set<string>();
	private _deferredCanvasCloseFlush: Promise<void> | undefined;
	private _canvasExtensions: SessionEventPayload<'session.extensions_loaded'>['data']['extensions'] | undefined;
	private _canvasIconLoader: CopilotCanvasIconLoader | undefined;
	private readonly _readCanvasIconOverride: ((path: string, extensionId: string) => Promise<string | undefined>) | undefined;
	/** The latest icon read of each canvas that one is in flight for, by instance ID; only the latest read shows its image. */
	private readonly _canvasIconReads = new Map<string, number>();
	private _canvasIconReadCount = 0;
	/**
	 * The revision of each canvas projection, created when first asked for. A projection that only shows a new icon shares
	 * the revision of the one it replaced, so that restoration still recognizes it; any other new projection starts one.
	 */
	private readonly _canvasProjectionRevisions = new WeakMap<ICopilotCanvasProjection, object>();
	private _canvasRegistryGeneration = 0;
	private _canvasRegistrySettlementPending = false;
	private readonly _ignoredRestoredCanvasInstanceIds = new Set<string>();
	private _canvasPhase: CanvasProjectionPhase = 'starting';
	/** Canvases handed over by a configuration refresh; their membership stays unpublished until that refresh adopts this session. */
	private _pendingCanvasHandoff: ICopilotCanvasHandoff | undefined;
	private _detectInterruptedTurnOnRestore: boolean;
	/** Notifies the agent that this chat's turn ended. See {@link ICopilotAgentSessionOptions.onTurnEnded}. */
	private readonly _onTurnEnded: () => void;
	private readonly _onSteeringReady: ((session: CopilotAgentSession) => void) | undefined;
	private readonly _computerUseSetup: (() => CopilotComputerUsePermissionSetup | undefined) | undefined;
	private readonly _modelRouterTools: (() => Tool<unknown>[]) | undefined;
	/** This chat as the Computer Use setup sees it; one stable object, which the setup compares by identity. */
	private readonly _computerUseSetupChat: ICopilotComputerUseSetupChat;
	/** Lets the agent ask the user to turn on Computer Use; it outlives relaunches so a decline holds for the chat. */
	private readonly _computerUseActivation: CopilotComputerUseActivation;
	private readonly _shellManager: ShellManager | undefined;
	/** Streams runtime-executed shell output into output-only (non-pty) terminal channels. */
	private readonly _nonPtyShellTerminals: NonPtyShellTerminalStreams;
	private _workingDirectory: URI | undefined;
	private _pathMapper: ICopilotSdkPathMapper;
	private _customizationDirectory: URI | undefined;
	private readonly _serverToolHost: IAgentServerToolHost | undefined;
	private readonly _mcpSkillCacheWriter: McpSkillCacheWriter;
	/** Bridges SDK-reported MCP server state into AHP customization actions. */
	private readonly _mcpCustomizations: McpCustomizationController;
	private _mcpSkillsVersion = 0;
	private readonly _mcpSkillToggleSequencer = new SequencerByKey<string>();
	private readonly _mcpToolRoutingCache: CopilotMcpToolRoutingCache;
	private readonly _mcpToolRoutingEnabled: boolean;
	private readonly _configuredMcpRoutingServers = new Map<string, ICopilotMcpRoutingServer>();
	private readonly _sdkMcpRoutingServers = new Map<string, ICopilotMcpRoutingServer>();
	private readonly _mcpRoutingProxies = new Map<string, IMcpRoutingProxy>();
	private readonly _mcpRoutingActivations = new Map<string, { readonly promise: Promise<void>; readonly cancellation: CancellationTokenSource }>();
	/** Routing proxy calls per server on its current connection. */
	private readonly _mcpRoutingConnectionCalls = new Map<string, number>();

	/**
	 * Fans MCP server notifications (today: `notifications/tools/list_changed`)
	 * up to the agent and on to the protocol server. Fired by the
	 * `onToolsUpdated` listener once per ready MCP channel.
	 */
	private readonly _onMcpNotification = this._register(new Emitter<IMcpNotification>());
	readonly onMcpNotification = this._onMcpNotification.event;
	private readonly _onDidRequireAuth = this._register(new Emitter<void>());
	readonly onDidRequireAuth = this._onDidRequireAuth.event;
	private readonly _onDidRejectModelSourceCredential = this._register(new Emitter<{ readonly model: string; readonly turnStartedAt: number }>());
	/** Fires with the selected model's id when the endpoint of its registered model source rejected the credential of a turn. */
	readonly onDidRejectModelSourceCredential = this._onDidRejectModelSourceCredential.event;
	/**
	 * Fires when the runtime finishes preparing organization-required plugins,
	 * which it installs in the background after the session starts. Their
	 * skills, agents and commands are only visible to discovery afterwards.
	 */
	private readonly _onDidChangeRuntimePlugins = this._register(new Emitter<void>());
	readonly onDidChangeRuntimePlugins = this._onDidChangeRuntimePlugins.event;
	/**
	 * Fires when the runtime reloads its top-level skills, custom agents or MCP
	 * servers, as every runtime plugin reload does. Unlike
	 * {@link onDidChangeRuntimePlugins} it also fires after a partially failed
	 * or best-effort plugin preparation, so listeners should cheaply re-check
	 * plugin state rather than rediscover.
	 */
	private readonly _onDidReloadRuntimeContributions = this._register(new Emitter<void>());
	readonly onDidReloadRuntimeContributions = this._onDidReloadRuntimeContributions.event;

	/** In-flight server and MCP App sampling executions, keyed by their SDK cancellation handle. */
	private readonly _pendingMcpSamplings = new Set<string>();
	private readonly _pendingSamplingRequests = this._register(new DisposableMap<string, { toolCallId: string; executionId: string; cancellation: CancellationTokenSource; completed: boolean } & IDisposable>());

	/** Maps SDK root-agent turn ids to their owning host protocol turn ids for Fusion event routing. */
	private readonly _hostTurnIdsBySdkTurnId = new Map<string, string>();
	private readonly _fusionProgress = new CopilotFusionProgress();
	private readonly _fusionRequestCorrelation = new CopilotFusionRequestCorrelation();
	/** Retains workflow ownership across turn resets because steering can reassign an SDK turn id. */
	private readonly _fusionEventTurnIds = new Map<string, string>();
	private readonly _reassignedFusionSdkTurnIds = new Set<string>();
	private readonly _pendingFusionEvents: CopilotFusionEvent[] = [];
	private _requiresFusionEventOwnership = false;
	private _fusionTurnCancelled = false;
	/** The cancelled turn whose Fusion phases may still report their final record, with the context those reports need. */
	private _cancelledFusionTurn: { readonly turnId: string; readonly clientContext: IAgentHostClientTelemetryContext; readonly syntheticModel: string | undefined } | undefined;
	/** Phases already reported, by `fusionId:phaseId`, so a late duplicate record is not reported twice. */
	private readonly _reportedFusionPhases = new LRUCache<string, true>(256);
	/** Workflows the runtime reported as completed, whose later phase records are not new phases. */
	private readonly _completedFusionWorkflows = new LRUCache<string, true>(64);
	private readonly _pendingSettingExperimentTriggers = new Set<string>();
	private _hasFusionRootTurnBoundary = false;
	private readonly _activities: Record<CopilotActivitySource, string | undefined> = { intent: undefined, command: undefined, fusion: undefined, localModel: undefined };
	private _publishedActivity: string | undefined;
	/** Plugin preparation message shown while the current turn waits for its message to be admitted. */
	private _managedPluginActivity: string | undefined;
	/** Shown while launching this session waits on slow managed settings. */
	private _managedSettingsActivity: string | undefined;
	/** Last chat activity this session published for its launch and admission waits. */
	private _publishedWaitActivity: string | undefined;
	/** Plugin preparation failure reported while no turn was waiting; shown in the next sent turn. */
	private _unshownManagedPluginFailure: string | undefined;
	/** Root hook failures and warnings reported while no turn could show them; shown in the next sent turn. */
	private _unshownHookFailures: SystemNotificationResponsePart[] = [];
	/** A prompt block that arrived before its `session.send` returned. */
	private _earlyPromptBlock: { readonly messageId: string; readonly reason: string } | undefined;
	private readonly _hookWarnings = new CopilotHookWarnings();
	/**
	 * Provisional Fusion tool starts held back from the transcript until a
	 * phase chat, a permission request, or a client tool handler surfaces the tool, keyed by tool call id.
	 */
	private readonly _provisionalFusionToolStarts = new Map<string, SessionEventPayload<'tool.execution_start'>>();
	/**
	 * Provisional Fusion tool calls that were surfaced before commit and so
	 * already own their lifecycle; the committed re-emission is a duplicate.
	 */
	private readonly _surfacedProvisionalFusionToolCallIds = new Set<string>();
	/** Provisional Fusion messages already shown in a phase chat; their committed copies only update accounting unless they are the answer. */
	private readonly _shownProvisionalFusionMessageIds = new Set<string>();
	/** Fusion reasoning already shown, by message and text, so a message's committed copy doesn't show it again. */
	private readonly _shownFusionReasoning = new Set<string>();
	/**
	 * The text and reasoning each staged Fusion phase has streamed and no complete message chunk has claimed yet, by phase tool call id,
	 * and whether it streamed any reasoning. Each chunk of the phase's complete provisional message then shows only what its stream did not.
	 */
	private readonly _streamedFusionPhaseOutput = new Map<string, { text: string; reasoning: string; hasReasoning: boolean }>();
	/** `task_complete` calls already shown in a provisional phase, reported again when their phase commits. */
	private readonly _provisionalFusionTaskCompletions = new Map<string, ITaskCompletion>();
	/**
	 * The root agent's completed `task_complete` call, shown once the runtime reports its review.
	 * The runtime reports every completion it accepts before the turn ends; one it doesn't report
	 * (such as a call made outside Autopilot, which tells the agent to continue) completed nothing.
	 */
	private _pendingTaskCompletion: (ITaskCompletion & { readonly turnId: string }) | undefined;
	private readonly _pendingFusionMessageChunks = new CopilotFusionMessageChunks();
	private readonly _provisionalInlineFusionMessageChunks = new CopilotFusionMessageChunks();
	private _surfaceProvisionalFusionToolStart: ((e: SessionEventPayload<'tool.execution_start'>) => void) | undefined;
	/** Labels of the phase tiles shown this workflow, keyed by phase tool call id; a phase gets a child chat only once an event is routed to it. */
	private readonly _fusionPhases = new Map<string, { readonly label: string; readonly presentation: FusionPhasePresentation }>();
	/** Phase tool call ids whose child chat is open; kept until the workflow ends because commit replays arrive after the phase. */
	private readonly _fusionPhaseChats = new Set<string>();
	/** The latest pending close per phase chat; a close whose drain finishes after a reopen or a newer close must not fire. */
	private readonly _pendingFusionPhaseChatCloses = new Map<string, number>();
	private _fusionPhaseChatCloseGeneration = 0;

	/**
	 * Last SDK-reported MCP status logged per server, suppressing duplicate
	 * records when live events and RPC inventory refreshes report the same state.
	 */
	private readonly _lastLoggedMcpStatus = new Map<string, SdkMcpServerStatus>();

	private readonly _realpath: (path: string) => Promise<string>;
	private readonly _getSessionPathRoots: () => readonly ISessionPathRoot[];
	private readonly _pluginMutations: CopilotPluginMutationQueue;

	get mcpServerStates() {
		return this._mcpCustomizations.runtimeStates;
	}

	/** Stateless reporter used to emit restricted GH/MSFT telemetry for this session's model calls. */
	private readonly _telemetryReporter: AgentHostTelemetryReporter;
	private readonly _getTelemetryContext: () => IAgentTelemetryContext | undefined;
	private readonly _isRestrictedTelemetryEnabled: () => boolean;
	private readonly _repoInfoTelemetry: AgentHostRepoInfoTelemetry;
	private _activeRepoInfoTurn: {
		readonly telemetryMessageId: string;
		readonly githubToken: string | undefined;
		cancelled: boolean;
		begin: Promise<{ readonly context: IAgentHostRestrictedTelemetryContext; readonly baseBranch: string | undefined } | undefined>;
	} | undefined;

	constructor(
		options: ICopilotAgentSessionOptions,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IFileService private readonly _fileService: IFileService,
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostCustomizationEnablementService private readonly _customizationEnablementService: IAgentHostCustomizationEnablementService,
		@IAgentHostPromptCache private readonly _promptCache: IAgentHostPromptCache,
		@IAgentHostStorageService storageService: IAgentHostStorageService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@ICopilotApiService private readonly _copilotApiService: ICopilotApiService,
		@IAgentHostToolSearchService private readonly _toolSearchService: IAgentHostToolSearchService,
		@IAgentHostOTelService private readonly _otelService: IAgentHostOTelService,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
		@IAgentHostFileEditCoordinator private readonly _fileEditCoordinator: IAgentHostFileEditCoordinator,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@IAgentHostGitHubEndpointService private readonly _gitHubEndpointService: IAgentHostGitHubEndpointService,
		@IAgentHostClientConnectionService private readonly _clientConnections: IAgentHostClientConnectionService,
	) {
		super();
		this._pluginMutations = options.pluginMutations ?? this._register(new CopilotPluginMutationQueue(this._logService));
		this._register(toDisposable(() => {
			this._completedTokenUsage.clear();
			this._subagentObservedTokenUsage.clear();
			this._observedUsageEventIds.clear();
			this.modelCallTurnCorrelation.clearTelemetryContexts();
		}));
		this._abortCts.value = new CancellationTokenSource();
		this._developmentErrorInjectionEnabled = options.enableDevelopmentErrorInjection ?? !product.commit;
		this._subagentTaskCompletionDelay = options.subagentTaskCompletionDelay ?? SUBAGENT_TASK_COMPLETION_DELAY_MS;
		this.sessionId = options.rawSessionId;
		this.turnInteractionCorrelation = new TurnInteractionCorrelation(this.sessionId, this._telemetryService);
		this._register(toDisposable(() => this.turnInteractionCorrelation.clear()));
		this._owner = options.owner;
		this._getSessionPathRoots = options.getSessionPathRoots ?? (() => []);
		this.launchOwner = options.owner.get();
		this._controlPlaneRpcTimeoutMs = options.controlPlaneRpcTimeoutMs ?? CONTROL_PLANE_RPC_TIMEOUT_MS;
		this._readCanvasIconOverride = options.readCanvasIcon;
		this._extensionSessionApprovals = options.extensionSessionApprovals ?? new Set();
		this._connectorRefreshTimeoutMs = options.connectorRefreshTimeoutMs ?? CONNECTOR_REFRESH_TIMEOUT_MS;
		this._connectorOwnershipLookupTimeoutMs = options.connectorOwnershipLookupTimeoutMs ?? CONNECTOR_OWNERSHIP_LOOKUP_TIMEOUT_MS;
		this._onConnectorRefreshRetryable = options.onConnectorRefreshRetryable ?? (() => { });
		this.resourceUri = options.resource ?? this.launchOwner;
		this._chatChannelUri = options.chatChannelUri;
		this._storageUri = this.resourceUri;
		this._mcpSkillCacheWriter = this._instantiationService.createInstance(McpSkillCacheWriter, this._storageUri);
		const sandboxPolicyDisplay = this._instantiationService.createInstance(CopilotSandboxPolicyDisplay, this.sessionId, this._storageUri);
		this._grepSearchNudge = this._register(this._instantiationService.createInstance(CopilotGrepSearchNudge, options.launchPlan.kind === 'create'));
		this._slashCommandProvider = new CopilotSlashCommandProvider(
			() => this._wrapper.session.rpc.commands.list({ includeBuiltins: true, includeSkills: true, includeClientCommands: true }).then(c => c.commands),
			{ getCommandHandler: command => sandboxPolicyDisplay.getHandler(command) ?? getCopilotCustomizationCommandHandler(command, { api: this._pluginCommandApi, reload: reason => this.reloadPlugins(reason) }, options.getInstalledPlugins, name => this._getMcpCommandServer(name)) },
			this._logService,
		);
		this._onDidSessionProgress = options.onDidSessionProgress;
		this._pendingCanvasHandoff = options.canvasHandoff;
		for (const instanceId of options.canvasHandoff?.pendingCloseInstanceIds ?? []) {
			this._deferredCanvasCloseInstanceIds.add(instanceId);
		}
		for (const projection of options.canvasHandoff?.projections ?? []) {
			this._canvasByInstanceId.set(projection.canvas.instanceId, { ...projection, handedOver: true });
			// Withdraws any source published by a replacement the refresh discarded.
			this._publishCanvasState(projection);
		}
		this._mcpServerLogs = this._register(new CopilotMcpServerLogs(() => this._wrapper?.lifecycleState === 'active' ? this._wrapper.session : undefined, this._logService));
		this._sessionLauncher = options.sessionLauncher;
		this._launchPlan = options.launchPlan;
		this._onHistoryRewritten = options.onHistoryRewritten;
		this._onHostInstructionsDelivered = options.onHostInstructionsDelivered;
		this._requestedModel = options.launchPlan.kind === 'create' ? options.launchPlan.model : options.launchPlan.fallback.model;
		this._register(toDisposable(() => this._publishModelConfiguration(undefined)));
		this._register(toDisposable(() => this._disposeLocalModelState()));
		const directRequestWaits = options.launchPlan.localModelProvider?.onDidDirectRequestWait;
		if (directRequestWaits) {
			this._register(directRequestWaits(event => this._showLocalModelDirectRequestWait(event)));
		}
		this._onSessionEvent = options.onSessionEvent;
		this._onDidAttachWrapper = options.onDidAttachWrapper;
		this._startSessionSync = options.startSessionSync;
		this._stopSessionSync = options.stopSessionSync;
		this._sandbox = this._register(this._instantiationService.createInstance(CopilotSessionSandbox, {
			sessionId: this.sessionId,
			ownerSession: this.launchOwner,
			chat: options.chatChannelUri,
			storage: this._storageUri,
			getConfigWriteTarget: () => this._configWriteTarget(),
			platform: options.platform ?? process.platform,
			getSession: () => !this._store.isDisposed && this._wrapper?.lifecycleState === 'active' ? this._wrapper.session : undefined,
			// Only the session of a closing wrapper counts as closed, so a replacement SDK session from a relaunch is still configured.
			isSessionClosed: session => this._store.isDisposed || (session !== undefined && this._wrapper?.session === session && this._wrapper.lifecycleState !== 'active'),
			getHostSupport: () => this._launchPlan.client.rpc.sandbox.getHostSupport(),
			getCertificateStatus: config => options.sandboxCertificate.getStatus(this._launchPlan.client.rpc.sandbox.proxyCa, config),
			refreshCertificate: (getConfig, scopeId) => options.sandboxCertificate.refresh(this._launchPlan.client.rpc.sandbox.proxyCa, getConfig, scopeId),
			installCertificate: (getConfig, scopeId) => options.sandboxCertificate.install(this._launchPlan.client.rpc.sandbox.proxyCa, getConfig, scopeId),
			rotateCertificate: (getConfig, scopeId) => options.sandboxCertificate.rotate(this._launchPlan.client.rpc.sandbox.proxyCa, getConfig, scopeId),
			removeCertificate: async (scopeId, validate) => { await options.sandboxCertificate.remove(this._launchPlan.client.rpc.sandbox.proxyCa, scopeId, validate); },
			getShellInitDirectory: () => this._shellInitScriptMaterialized ? this._shellInitScriptDirectory() : undefined,
			getAppliedPluginDirectories: () => this._appliedPluginDirectories,
			getWorkingDirectory: () => this._workingDirectory?.scheme === Schemas.file ? this._workingDirectory : undefined,
			getAdditionalWorkingDirectories: () => this.workspaceless || this._launchPlan.workspace?.kind === 'virtual'
				? []
				: this._appliedAdditionalDirectories.filter(directory => directory.scheme === Schemas.file),
			getWorkspaceWorkingDirectories: () => {
				if (this.workspaceless || this._launchPlan.workspace?.kind === 'virtual' || this._workingDirectory?.scheme !== Schemas.file) {
					return undefined;
				}
				const directories = [this._workingDirectory, ...this._appliedAdditionalDirectories];
				return directories.every(directory => directory.scheme === Schemas.file) ? directories : undefined;
			},
			shellManager: options.shellManager,
			onDidChangeRuntimeConfig: () => this._recordRuntimeMutation('sandboxUpdate'),
		}));
		this._detectInterruptedTurnOnRestore = options.launchPlan.kind === 'resume';
		this._onTurnEnded = options.onTurnEnded ?? (() => { });
		this._onSteeringReady = options.onSteeringReady;
		this._computerUseSetup = options.computerUsePermissionSetup;
		this._modelRouterTools = options.modelRouterTools;
		this._computerUseSetupChat = {
			chatUri: options.chatChannelUri.toString(),
			requestInput: request => this._emitAction({ type: ActionType.ChatInputRequested, request }),
			completeInput: (requestId, response) => this._emitAction({ type: ActionType.ChatInputCompleted, requestId, response }),
		};
		const getInstalledPlugins = options.getInstalledPlugins;
		const computerUseCorrelation = () => createCopilotFailureCorrelation(this.resourceUri, this._chatChannelUri, this._turnId, this.sessionId, this.currentTurnClientContext);
		this._computerUseActivation = new CopilotComputerUseActivation({
			// Only VS Code's setting registers the built-in plugin, and only in the shared runtime. Chats with their own GitHub credentials run without it.
			listPlugins: async () => getInstalledPlugins && !this.usesScopedGitHubCredentials && this._configurationService.getRootValue(platformRootSchema, AgentHostComputerUseEnabledConfigKey) === true ? await getInstalledPlugins() : undefined,
			enablePlugin: async () => { await this._pluginCommandApi.enable({ names: [COMPUTER_USE_PLUGIN_NAME] }); },
			// A card shows only in a running turn. A background subagent can call after the turn ended, or the turn can stop while the plugin is checked.
			canAskUser: () => this.hasActiveTurn && !this._abortToken.isCancellationRequested && !this._isAutopilotMode() && !this._isAutoReplyEnabled(),
			requestInput: request => this._emitAction({ type: ActionType.ChatInputRequested, request }),
			reportLaunchState: state => reportComputerUseState(this._telemetryService, state, computerUseCorrelation()),
			startActivationReport: () => {
				// Read now: a turn that ends clears its context before it cancels the request.
				const correlation = computerUseCorrelation();
				return report => reportComputerUseActivation(this._telemetryService, report, correlation);
			},
		}, `[Copilot:${this.sessionId}]`, this._logService);
		this._shellManager = options.shellManager;
		this._nonPtyShellTerminals = this._register(this._instantiationService.createInstance(NonPtyShellTerminalStreams, options.owner, this._storageUri, options.chatChannelUri));
		this._workingDirectory = options.workingDirectory;
		this._launchWorkingDirectory = options.workingDirectory;
		this._pathMapper = options.pathMapper;
		this._customizationDirectory = options.customizationDirectory;
		this._serverToolHost = options.serverToolHost;
		this._mcpToolRoutingCache = new CopilotMcpToolRoutingCache(storageService, this._logService);
		this._mcpToolRoutingEnabled = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpToolRoutingEnabledConfigKey) !== false;
		this._hostCustomizations = options.hostCustomizations ?? (() => []);
		this._getUserMcpServers = options.getUserMcpServers;
		this._nextActionPredictionHub = options.nextActionPrediction;
		this._realpath = options.realpath ?? realpath;
		const credentials = this._launchPlan.githubCredentials;
		this._telemetryReporter = credentials.usesScopedCredential
			? AgentHostTelemetryReporter.forScopedChat(this._telemetryService, () => resolveCopilotChatTelemetryContext(this._copilotApiService, credentials))
			: new AgentHostTelemetryReporter(this._telemetryService);
		this._getTelemetryContext = options.telemetryContext ?? (() => undefined);
		this._isRestrictedTelemetryEnabled = options.restrictedTelemetryEnabled ?? (() => false);
		this._repoInfoTelemetry = this._register(this._instantiationService.createInstance(AgentHostRepoInfoTelemetry, this._telemetryReporter));

		this._appliedSnapshot = options.clientSnapshot ?? { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} };
		this._declaredMcpServerNames = new Set([
			...Object.keys(this._appliedSnapshot.mcpServers),
			...this._appliedSnapshot.plugins.flatMap(plugin => plugin.mcpServers.map(server => server.name)),
		]);
		this._agentMergeRestrictedMcpServerNames = getAgentMergeRestrictedMcpServerNames(this._launchPlan);
		this._appliedPluginSources = new Set(this._appliedSnapshot.plugins.flatMap(plugin => plugin.sourceUri ? [plugin.sourceUri.toString()] : []));
		this._appliedPluginDirectories = [...this._appliedSnapshot.plugins.flatMap(plugin => {
			const directory = plugin.pluginDir ?? plugin.resourceDir;
			return directory?.scheme === Schemas.file ? [directory] : [];
		}), ...(options.builtinPluginDirectories ?? [])];
		this._runtimePluginRoots = options.builtinPluginDirectories ?? [];
		const disabledMcpServers = new Set([
			...this._appliedSnapshot.plugins.flatMap(plugin => plugin.disabledMcpServers ?? []),
			...(this._launchPlan.disabledRootMcpServers ?? []),
		]);
		for (const name of disabledMcpServers) {
			this._hostMcpServerEnablement.set(name, false);
		}
		this._projectedMcpServerLaunchEnablement = new Map(this._appliedSnapshot.plugins.flatMap(plugin =>
			plugin.mcpServers
				.filter(isMcpServerExplicitlyProjected)
				.map(server => [server.name, !disabledMcpServers.has(server.name)] as const)
		));
		this._appliedAdditionalDirectories = [...(this._launchPlan.additionalDirectories ?? [])];
		// Routing keeps the unfiltered set — the runtime is the enforcement point.
		const serverToolNames = new Set(this._getServerToolDefinitions().map(tool => tool.name));
		this._clientToolNames = new Set([...clientToolNamesFromSnapshot(this._appliedSnapshot)]
			// Nothing is known yet about the runtime's own tools.
			.filter(name => !serverToolNames.has(name) && !RUNTIME_OWNED_TOOL_NAMES.has(name)));
		// Share the agent's live ActiveClientToolSet when provided so client
		// contributions (and owner identity) are observed at stamp time.
		// Standalone / test construction uses a fresh empty registry, which
		// leaves client tool calls unstamped (no owning client).
		this._activeClientToolSet = options.activeClientToolSet ?? new ActiveClientToolSet();
		this._currentActiveClientToolSet = options.currentActiveClientToolSet ?? (() => undefined);
		this._clientReachesChat = options.clientReachesChat ?? (() => true);

		// Keep the connection warm; asynchronous consumers acquire their own references.
		this._register(this._sessionDataService.openDatabase(this._storageUri));
		this._editTracker = this._register(this._instantiationService.createInstance(
			FileEditTracker,
			{ storage: this._storageUri, chat: this._chatChannelUri },
			() => this._ownerSessionUri.toString(),
			COPILOT_CLI_AGENT_PROVIDER_ID,
			{ toUri: path => copilotSdkPathToUri(this._pathMapper, path), toFileServiceUri: path => this._sdkFileServiceUri(path) },
		));
		// The edit tool calls wait for the host's changes of their files (see `_handlePreToolUse`),
		// so the user can undo changes while the agent works, and the agent is told.
		this._register(this._fileEditCoordinator.registerCoordinatedProvider(COPILOT_CLI_AGENT_PROVIDER_ID));
		this._register(this._fileEditCoordinator.onDidDiscardFileEdits(edits => {
			if (edits.storage === this._storageUri.toString()) {
				this._discardedEditNotes.push(describeDiscardedFileEdits(edits));
			}
		}));

		const pluginMcpServerSources = new Map((options.clientSnapshot?.plugins ?? []).flatMap(plugin => {
			const sourceUri = plugin.sourceUri;
			return sourceUri === undefined ? [] : plugin.mcpServers.map(server => [server.name, sourceUri.toString()] as const);
		}));
		this._mcpCustomizations = this._register(this._instantiationService.createInstance(McpCustomizationController, {
			provider: COPILOT_CLI_AGENT_PROVIDER_ID,
			supportsServerLogs: true,
			chatUri: this._chatChannelUri,
			sessionUri: this.launchOwner,
			// MCP customization ids name the launch owner, so they are published there until the relaunch.
			emit: action => this._emitLaunchAction(action),
			pluginMcpServerSources: () => pluginMcpServerSources,
			resolveProvenance: serverName => this._resolveMcpServerProvenance(serverName, pluginMcpServerSources),
			adoptPluginOwnership: (server, owningPluginUri) => {
				const source = readMcpServerSource(server);
				if (!readCustomizationDiscoveryMeta(server) && (source === undefined || source === 'plugin')) {
					this._customizationEnablementService.adoptMcpServerOwnership(this.launchOwner.toString(), targetForMcpServer(server, undefined, false), URI.parse(owningPluginUri));
				}
			},
			resolveEnablement: (server, owningPluginUri) => {
				const resolution = this._customizationEnablementService.resolve(this.launchOwner.toString(), targetForMcpServer(server, owningPluginUri, false));
				return publishedCustomizationEnablement(resolution, undefined);
			},
			// The runtime adds its own GitHub server only while the setting is on; a server merely named the same
			// (user, workspace or plugin configured) is not the runtime's, and the setting cannot control it.
			controllingSetting: (serverName, provenance) => serverName === GITHUB_MCP_SERVER_NAME && provenance.source === 'builtin' && !provenance.sourcePlugin
				? AgentHostGitHubMcpServerEnabledSettingId
				: serverName === COMPUTER_USE_PLUGIN_NAME && provenance.source === 'builtin' && provenance.sourcePlugin === COMPUTER_USE_PLUGIN_NAME
					? AgentHostComputerUseEnabledSettingId
					: serverName === BROWSER_USE_PLUGIN_NAME && provenance.source === 'builtin' && provenance.sourcePlugin === BROWSER_USE_PLUGIN_NAME
						? AgentHostBrowserUseEnabledSettingId
						: undefined,
			connectorName: serverName => this._copilotConnectorServers.get(serverName)?.connectorName,
		}));

		this._register(toDisposable(() => this._cancelAllPendingInteractions()));
		this._register(toDisposable(() => this._shellManager?.dispose()));
		this._register(toDisposable(() => this._drainPendingSteeringFlips()));

		// When a shell tool associates a terminal with a tool call, fire a
		// tool_content_changed event so the UI can connect to the terminal
		// while the command is still running.
		if (this._shellManager) {
			this._register(this._shellManager.onDidAssociateTerminal(({ toolCallId, terminalUri, displayName }) => {
				const tracked = this._activeToolCalls.get(toolCallId);
				if (!tracked) {
					return;
				}

				tracked.content.push({
					type: ToolResultContentType.Terminal,
					resource: terminalUri,
					title: displayName,
				});

				this._emitAction({
					type: ActionType.ChatToolCallContentChanged,
					turnId: this._turnId,
					toolCallId,
					content: tracked.content,
				});
			}));
		}
	}

	// ---- AgentSignal helpers ------------------------------------------------

	private _shouldDropLateRootTurnEvent(eventType: string, expectedAfterCancellation = false): boolean {
		if (!this._dropLateRootTurnEvents) {
			return false;
		}
		const message = `[Copilot:${this.sessionId}] ${eventType} emitted after cancellation; dropping`;
		if (expectedAfterCancellation) {
			this._logService.trace(message);
		} else {
			this._logService.error(message);
		}
		return true;
	}

	/**
	 * Emits an action about the running process's configuration: session actions go to the owner it launched for,
	 * and none once the chat moved to another session (Block 4, C6): they describe a configuration the new owner does
	 * not have, and its next turn relaunches the process with the new owner's.
	 */
	private _emitLaunchAction(action: SessionAction | ChatAction): void {
		if (isChatAction(action)) {
			this._emitAction(action);
			return;
		}
		if (!isEqual(this.launchOwner, this._owner.get())) {
			this._logService.trace(`[Copilot:${this.sessionId}] Dropping ${action.type} of a runtime launched for ${this.launchOwner.toString()}: its chat moved`);
			return;
		}
		this._onDidSessionProgress.fire({ kind: 'action', resource: this.launchOwner, action });
	}

	/** Wraps a {@link SessionAction} in an {@link AgentSignal} envelope and emits it. */
	/** todo@connor4312: AHP is missing a chat activity update action which is needed to drop `SessionAction` here */
	private _emitAction(action: SessionAction | ChatAction, parentToolCallId?: string, trustedRootTurn = false): void {
		if (!trustedRootTurn
			&& this._dropLateRootTurnEvents
			&& isChatAction(action)
			&& hasKey(action, { turnId: true })
			&& action.type !== ActionType.ChatTurnStarted) {
			this._logService.error(`[Copilot:${this.sessionId}] ${action.type} emitted after cancellation; dropping`);
			return;
		}
		if (action.type === ActionType.ChatUsage && !parentToolCallId && this._launchPlan.localModelProvider) {
			this._lastRootUsage = { turnId: action.turnId, usage: action.usage };
		}
		if (action.type === ActionType.ChatDelta) {
			const timingTurnId = parentToolCallId ? this._subagents.getRootTurnId(parentToolCallId) ?? action.turnId : action.turnId;
			this._reasoningTiming.markdown(timingTurnId, action.partId, action.content, parentToolCallId);
		} else if (action.type === ActionType.ChatResponsePart && action.part.kind === ResponsePartKind.Markdown) {
			const timingTurnId = parentToolCallId ? this._subagents.getRootTurnId(parentToolCallId) ?? action.turnId : action.turnId;
			this._reasoningTiming.markdown(timingTurnId, action.part.id, action.part.content, parentToolCallId);
		} else if (action.type === ActionType.ChatToolCallStart) {
			const timingTurnId = parentToolCallId ? this._subagents.getRootTurnId(parentToolCallId) ?? action.turnId : action.turnId;
			this._reasoningTiming.toolCall(timingTurnId, action.toolCallId, parentToolCallId);
		} else if (action.type === ActionType.ChatTurnComplete || action.type === ActionType.ChatTurnCancelled || action.type === ActionType.ChatError) {
			this._reasoningTiming.finish(parentToolCallId);
			this._reasoningTiming.clear(parentToolCallId);
		}
		this._emitProgress({
			kind: 'action',
			resource: isChatAction(action) ? this._chatChannelUri : this._ownerSessionUri,
			action,
			parentToolCallId,
		});
	}

	/** Keeps child progress ordered while tool results are being persisted, without delaying SDK bookkeeping. */
	private _emitProgress(signal: AgentSignal): void {
		if (signal.kind === 'action' && signal.action.type === ActionType.ChatToolCallComplete) {
			const pending = this._pendingSubagentToolCompletions.get(signal.action.toolCallId);
			if (pending) {
				this._pendingSubagentToolCompletions.delete(signal.action.toolCallId);
				pending.complete(signal);
				return;
			}
		}
		let parentToolCallId: string | undefined;
		switch (signal.kind) {
			case 'subagent_started':
				parentToolCallId = signal.parentToolCallId && this._subagentProgressSequencer.peek(signal.parentToolCallId) ? signal.parentToolCallId : signal.toolCallId;
				break;
			case 'subagent_resumed':
			case 'subagent_completed':
				parentToolCallId = signal.toolCallId;
				break;
			case 'action':
			case 'model_call_completed':
			case 'model_call_finished':
			case 'pending_confirmation':
				parentToolCallId = signal.parentToolCallId;
				break;
		}
		if (parentToolCallId && this._subagentProgressSequencer.peek(parentToolCallId)) {
			const token = this._abortToken;
			const publication = this._subagentProgressSequencer.queue(parentToolCallId, async () => {
				if (!this._store.isDisposed && !token.isCancellationRequested) {
					this._onDidSessionProgress.fire(signal);
				}
			}).catch(error => this._logService.error(`[Copilot:${this.sessionId}] Failed to publish subagent progress`, error));
			if (signal.kind === 'subagent_started' && parentToolCallId !== signal.toolCallId) {
				void this._subagentProgressSequencer.queue(signal.toolCallId, () => publication);
			}
		} else {
			this._onDidSessionProgress.fire(signal);
		}
	}

	// #region On-device model attribution and usage accounting
	//
	// Provider-shaped: the ledger is keyed by the SDK session id the runtime
	// reports to the request handler, and the aggregate rides this session's
	// own usage reports. Persistence and restore are the `persistedTurnUsage`
	// chat contribution's job. Everything here is a no-op without a provider.

	/** Opens the attribution turn for `turnId` and refreshes this session's bound direct family. */
	private _beginLocalModelTurn(turnId: string): void {
		const provider = this._launchPlan.localModelProvider;
		if (!provider) {
			return;
		}
		this._localModelTurn = { turnId, generation: provider.beginTurn(this.sessionId) };
		// Re-reported at every turn so a replaced session instance that cleared the binding is corrected.
		provider.setSessionDirectFamily(this.sessionId, findLocalModelDirectFamily(provider, this._localModelSelection));
	}

	/** Closes the attribution turn `turnId` and returns its aggregate, if it is the open one. */
	private _endLocalModelTurn(turnId: string): ILocalTurnExecution | undefined {
		const open = this._localModelTurn;
		if (!open || open.turnId !== turnId) {
			return undefined;
		}
		this._localModelTurn = undefined;
		return this._launchPlan.localModelProvider?.endTurn(this.sessionId, open.generation);
	}

	/** Closes the attribution turn and reports how an on-device turn ran as `_meta['vscode.localModel']` on its usage; must run before the turn's terminal action, after which the reducer drops usage. */
	private _attributeLocalModelTurn(turnId: string, trustedRootTurn = false): void {
		const execution = this._endLocalModelTurn(turnId);
		if (!execution) {
			return;
		}
		const base = this._lastRootUsage?.turnId === turnId ? this._lastRootUsage.usage : undefined;
		this._emitAction({
			type: ActionType.ChatUsage,
			turnId,
			usage: { ...base, _meta: { ...base?._meta, ...createLocalModelTurnExecutionMeta(execution) } },
		}, undefined, trustedRootTurn);
	}

	/** Records the session's selected model and reports the direct family it binds the session to, if any. */
	private _reportLocalModelSelection(modelId: string | undefined): void {
		const provider = this._launchPlan.localModelProvider;
		if (!provider) {
			return;
		}
		this._localModelSelection = modelId;
		provider.setSessionDirectFamily(this.sessionId, findLocalModelDirectFamily(provider, modelId));
	}

	/** Session teardown: no longer bound to a direct family, and no attribution turn stays open. */
	private _disposeLocalModelState(): void {
		const provider = this._launchPlan.localModelProvider;
		if (!provider) {
			return;
		}
		if (this._localModelTurn) {
			this._endLocalModelTurn(this._localModelTurn.turnId);
		}
		provider.setSessionDirectFamily(this.sessionId, undefined);
	}

	/** Shows this session's on-device request waiting for its model, a slot or prompt reading as the chat's activity, until `done`; waits outside a turn aren't shown. */
	private _showLocalModelDirectRequestWait(event: ILocalModelDirectRequestWait): void {
		if (event.sessionId !== this.sessionId) {
			return;
		}
		if (event.kind === 'done' || !this._currentTurn.value) {
			this._publishActivity('localModel', undefined);
			return;
		}
		if (event.kind === 'queued') {
			this._publishActivity('localModel', localize('copilotAgentSession.localModelQueued', "Waiting for the local model ({0} in queue)…", event.position ?? 1));
			return;
		}
		if (event.kind === 'processing') {
			this._publishActivity('localModel', event.percent === undefined
				? localize('copilotAgentSession.localModelProcessing', "Reading the conversation…")
				: localize('copilotAgentSession.localModelProcessingPercent', "Reading the conversation… {0}%", event.percent));
			return;
		}
		const displayName = this._launchPlan.localModelProvider?.getModelRows().find(row => row.familyId === event.familyId)?.name;
		this._publishActivity('localModel', displayName
			? localize('copilotAgentSession.localModelLoading', "Loading {0}…", displayName)
			: localize('copilotAgentSession.localModelLoadingUnnamed', "Loading the local model…"));
	}

	// #endregion

	private _emitModelCallCompleted(turnId: string, modelCallId: string, parentToolCallId?: string): void {
		const turn = this._currentTurn.value;
		const rootContext = turn?.id === turnId ? turn.telemetryContext : undefined;
		const telemetryContext = parentToolCallId
			? this._subagents.getAccountContext(parentToolCallId)
			: rootContext;
		this.modelCallTurnCorrelation.recordTelemetryContext(modelCallId, telemetryContext);
		this._emitProgress({
			kind: 'model_call_completed',
			resource: this._chatChannelUri,
			turnId,
			modelCallId,
			parentToolCallId,
		});
	}

	private _emitModelCallFinished(event: ICopilotModelCallFinishedEvent): void {
		const parentToolCallId = this._parentToolCallIdForSubagentEvent(event);
		if (event.agentId && !parentToolCallId) {
			this._logService.trace(`[Copilot:${this.sessionId}] Ignoring unroutable subagent model.call_finished: agentId=${event.agentId}, sdkTurnId=${event.data.turnId}`);
			return;
		}
		const turn = this._currentTurn.value;
		let turnId: string | undefined;
		if (event.agentId) {
			turnId = this._turnId;
		} else if (event.data.interactionId) {
			turnId = turn?.interactionIds.has(event.data.interactionId) ? turn.id : undefined;
		} else {
			turnId = turn?.sdkTurnIds.has(event.data.turnId) ? turn.id : undefined;
		}
		// Fusion phase calls lack Fusion attribution and may belong to a cancelled run, so unmapped calls are dropped.
		if (!turnId) {
			this._logService.trace(`[Copilot:${this.sessionId}] Ignoring model.call_finished without a host turn mapping: sdkTurnId=${event.data.turnId}`);
			return;
		}
		if (!event.agentId && turn?.id === turnId) {
			turn.timingRecorder?.markMilestone?.('modelCallFinished');
		}
		this._emitProgress({
			kind: 'model_call_finished',
			resource: this._chatChannelUri,
			turnId,
			modelCallId: event.id,
			dispatchDurationMs: event.data.dispatchDurationMs,
			outcome: event.data.outcome,
			containsBuiltInFileEditRequest: event.data.containsBuiltInFileEditRequest,
			editClassifierVersion: event.data.editClassifierVersion,
			parentToolCallId,
		});
	}

	/**
	 * Promotes a pending steering message into its own protocol turn: closes
	 * the in-flight turn and dispatches {@link ActionType.ChatTurnStarted} with
	 * the steering content. The action's `queuedMessageId` atomically clears
	 * the corresponding pending steering message from session state.
	 *
	 * The active SDK turn association is transferred to the new
	 * {@link CopilotTurn}, so subsequent SDK events target the steering turn
	 * rather than being folded into the original turn.
	 */
	private _beginSteeringTurn(steering: IPendingSteering, echo?: SessionEventPayload<'user.message'>): void {
		const runtimeDelivery = echo?.data.delivery;
		const steeredFromTurnId = this._currentTurn.value?.id;
		const steeredFromTurnContext = steeredFromTurnId ? this.turnInteractionCorrelation.getSteeringContext(steeredFromTurnId) : steering.steeredFromTurnContext;
		const activeSdkTurnId = this._currentTurn.value?.activeSdkTurnId;
		// The SDK keeps running any in-flight HydraFusion workflow after a steering
		// message, so the steering turn keeps the preempted turn's Fusion state
		// (empty when no workflow is running); otherwise its phase events can no
		// longer be routed and stay invisible. A cancelled workflow is not kept.
		const startsNewRun = runtimeDelivery === 'idle' || runtimeDelivery === 'queued';
		const incomingFusion = startsNewRun && echo ? this._fusionRequestCorrelation.getPrecedingResolution(echo) : undefined;
		const preservesFusionState = (!startsNewRun || incomingFusion !== undefined) && steeredFromTurnId !== undefined && !this._fusionTurnCancelled;
		this._logService.trace(`[Copilot:${this.sessionId}] Pending message promoted: pendingId=${steering.pendingMessage.id}, steeredFromTurn=${steeredFromTurnId}, runtimeDelivery=${runtimeDelivery ?? 'unknown'}, preservesFusionState=${preservesFusionState}`);
		if (preservesFusionState) {
			// An open phase chat's thinking belongs to the preempted turn; its next reasoning starts a part in the steering turn.
			for (const toolCallId of this._fusionPhaseChats) {
				this._reasoningTiming.finish(toolCallId);
			}
		}
		this._completeActiveTurn(false, preservesFusionState);
		const newTurnId = generateUuid();
		steering.promotedTurnId = newTurnId;
		this._emitAction({
			type: ActionType.ChatTurnStarted,
			turnId: newTurnId,
			startedAt: new Date().toISOString(),
			message: steering.pendingMessage.message,
			// A steer Next Action Prediction applied was never one of the chat's pending messages.
			...(steering.pendingMessage.id ? { queuedMessageId: steering.pendingMessage.id } : {}),
		});
		// Mirror `resetTurnState` so per-turn counters/mappings (usage total,
		// streaming part ids) don't bleed from the preempted turn into the new
		// steering turn. The SDK is already running the steering message (its
		// `user.message` echo arrived, or it was sent before the SDK went idle):
		// mark it `running` immediately rather than leaving it `pending`,
		// otherwise an abort during the steering turn would treat it as a
		// not-yet-started queued turn and leave it open.
		if (preservesFusionState) {
			// Phase chats stay open: like subagents, they outlive the root turn, and closing one would drop its running tools' results.
			this._startTurn(newTurnId, steering.sender?.clientId, steering.sender?.clientContext);
			this._transferFusionWorkflow(steeredFromTurnId, newTurnId, incomingFusion);
		} else {
			this.resetTurnState(newTurnId, steering.sender?.clientId, steering.sender?.clientContext.clientType, steering.sender?.clientContext);
		}
		const turn = this._currentTurn.value;
		if (turn) {
			this.turnInteractionCorrelation.prepareSteering(turn.id, steeredFromTurnContext);
			turn.messageCharLen = steering.pendingMessage.message.text.length;
			turn.sdkSendInvoked = true;
			turn.markRunning();
		}
		if (preservesFusionState) {
			const resumedPhase = this._fusionProgress.resumeRunningPhase();
			if (resumedPhase && (!incomingFusion || (resumedPhase.phase && readToolCallMeta(resumedPhase.phase.toolCall).fusionPhase?.fusionId === incomingFusion.fusionId))) {
				this._emitFusionProgress(resumedPhase);
			}
			this._transferProvisionalFusionToolCalls(steeredFromTurnId, newTurnId, incomingFusion?.fusionId);
			if (incomingFusion) {
				this._recordHostSdkTurn(incomingFusion.turnId, newTurnId);
			}
		}
		if (!startsNewRun && activeSdkTurnId && turn) {
			turn.activeSdkTurnId = activeSdkTurnId;
			turn.sdkTurnIds.add(activeSdkTurnId);
		}
		if (!startsNewRun && activeSdkTurnId) {
			this._recordHostSdkTurn(activeSdkTurnId, newTurnId);
		}
		// The SDK already runs this turn with the permission mode of the turn it preempted.
		if (turn) {
			this._markPermissionPromptsReady(turn);
		}
	}

	/**
	 * Projects a root request started directly through the provider SDK into the
	 * owning chat. Extensions can call the public `session.send()` API without a
	 * preceding AHP `ChatTurnStarted`; without this bridge their tool calls and
	 * response execute, but the interaction remains invisible to the user.
	 */
	private _beginProviderInitiatedTurn(event: SessionEventPayload<'user.message'>): void {
		const { messageId, turnId: sdkTurnId } = event.data;
		if (!messageId || !sdkTurnId) {
			this._logService.warn(`[Copilot:${this.sessionId}] Ignoring provider-initiated user.message without messageId and turnId`);
			return;
		}
		// The runtime holds a resumed session in use from its first execution, whoever starts it.
		this._hasSentTurn = true;

		const turnId = generateUuid();
		this.resetTurnState(turnId, undefined, AgentHostClientType.Unknown, undefined, true);
		const turn = this._currentTurn.value;
		if (turn) {
			turn.messageCharLen = event.data.content.length;
			turn.sdkSendInvoked = true;
			turn.markRunning();
			this._markPermissionPromptsReady(turn);
		}
		this._emitAction({
			type: ActionType.ChatTurnStarted,
			turnId,
			startedAt: event.timestamp,
			message: {
				text: event.data.content,
				origin: { kind: MessageKind.User },
			},
		});
	}

	/** Clears unpromoted steering, including messages still preparing, on abort or disposal. */
	private _drainPendingSteeringFlips(): void {
		if (this._pendingSteeringFlips.size === 0) {
			return;
		}
		// Promoted messages' rows were already cleared by their turn start.
		const ids = [...this._pendingSteeringFlips].filter(([, pending]) => !pending.promotedTurnId).map(([id]) => id);
		this._pendingSteeringFlips.clear();
		for (const id of ids) {
			this._fireSteeringConsumed(id);
		}
	}

	private _fireSteeringConsumed(id: string): void {
		this._onDidSessionProgress.fire({ kind: 'steering_consumed', chat: this._chatChannelUri, id });
	}

	/**
	 * Pops the buffered steering message delivered by the SDK `user.message`
	 * we just observed. The echo carries the id `send` returned, so an exact
	 * id match wins; that keeps identical texts apart, e.g. one being
	 * withdrawn while the other is delivered. Otherwise matches by content,
	 * skipping entries the SDK already identified as a different message.
	 * Matching by content (rather than just popping FIFO) keeps us robust
	 * against the SDK reordering or coalescing entries — concurrent steering
	 * messages with different texts are still matched to the correct one.
	 * Returns `undefined` if no buffered entry matches; the caller treats the
	 * `user.message` as an ordinary echo and skips the turn flip.
	 */
	private _takeMatchingPendingSteering(content: string, messageId: string | undefined): IPendingSteering | undefined {
		if (this._pendingSteeringFlips.size === 0) {
			return undefined;
		}
		if (messageId) {
			for (const [id, pending] of this._pendingSteeringFlips) {
				if (pending.sdkMessageId === messageId) {
					this._pendingSteeringFlips.delete(id);
					return pending;
				}
			}
		}
		let substringMatch: [string, IPendingSteering] | undefined;
		// A promoted message was dispatched before any other pending one, so its echo comes first.
		const entries = [...this._pendingSteeringFlips].sort(([, a], [, b]) => Number(!!b.promotedTurnId) - Number(!!a.promotedTurnId));
		for (const [id, pending] of entries) {
			if (messageId && pending.sdkMessageId) {
				continue;
			}
			if (pending.pendingMessage.message.text === content) {
				this._pendingSteeringFlips.delete(id);
				return pending;
			}
			if (pending.pendingMessage.message.text.length > 0
				&& content.includes(pending.pendingMessage.message.text)
				&& (!substringMatch || pending.pendingMessage.message.text.length > substringMatch[1].pendingMessage.message.text.length)) {
				substringMatch = [id, pending];
			}
		}
		if (substringMatch) {
			this._pendingSteeringFlips.delete(substringMatch[0]);
			return substringMatch[1];
		}
		return undefined;
	}

	private _parentToolCallIdForSubagentEvent(e: { readonly agentId?: string }): string | undefined {
		return e.agentId ? this._subagents.getToolCallId(e.agentId) : undefined;
	}

	/** Nests a root event from a Fusion phase under that phase, opening its chat; unattributed events belong to the running phase. */
	private _fusionPhaseParentToolCallId(agentId: string | undefined, fusion: { readonly fusionId: string; readonly phaseId?: string } | null | undefined): string | undefined {
		const toolCallId = this._fusionPhaseToolCallId(agentId, fusion);
		return toolCallId !== undefined ? this._fusionPhaseContentParentToolCallId(toolCallId) : undefined;
	}

	private _fusionPhaseContentParentToolCallId(phaseToolCallId: string): string | undefined {
		const phase = this._fusionPhases.get(phaseToolCallId);
		if (phase === undefined || phase.presentation === 'inline') {
			return undefined;
		}
		this._openFusionPhaseChat(phaseToolCallId, phase.label);
		return phaseToolCallId;
	}

	/** The phase a root Fusion event belongs to, without opening its chat. */
	private _fusionPhaseToolCallId(agentId: string | undefined, fusion: { readonly fusionId: string; readonly phaseId?: string } | null | undefined): string | undefined {
		if (agentId || this._dropLateRootTurnEvents) {
			return undefined;
		}
		const toolCallId = fusion?.phaseId ? getFusionPhaseToolCallId(fusion.fusionId, fusion.phaseId) : this._fusionProgress.runningPhaseToolCallId;
		return toolCallId !== undefined && this._fusionPhases.has(toolCallId) ? toolCallId : undefined;
	}

	/** The earlier host turn owning a root Fusion event, when that turn is no longer the active turn. */
	private _earlierFusionTurnId(event: { readonly type: string; readonly agentId?: string; readonly data: { readonly fusion?: { readonly fusionId: string } | null } }): string | undefined {
		const ownerTurnId = event.data.fusion && this.getFusionTurnId(event.data.fusion.fusionId);
		const turn = this._currentTurn.value;
		if (!event.agentId && turn && ownerTurnId && ownerTurnId !== turn.id) {
			this._logService.trace(`[Copilot:${this.sessionId}] Ignoring Fusion content for an earlier turn: ${event.type}`);
			return ownerTurnId;
		}
		return undefined;
	}

	/**
	 * Identifies messages, tool starts, and task summaries to hide from the active turn because an earlier Fusion turn owns them.
	 * Keep telemetry emission independent of this display check.
	 */
	private _shouldDropEarlierFusionEvent(event: { readonly type: string; readonly agentId?: string; readonly data: { readonly fusion?: { readonly fusionId: string } | null } }): boolean {
		return this._earlierFusionTurnId(event) !== undefined;
	}

	/** A start whose unattributed input already streamed a row into the active turn completes there, so the row cannot stay running. */
	private _shouldDropEarlierFusionToolStart(event: SessionEventPayload<'tool.execution_start'>): boolean {
		return !this._streamingToolCalls.get(event.data.toolCallId)?.started && this._shouldDropEarlierFusionEvent(event);
	}

	private _updateSubagentModel(parentToolCallId: string, model: string | undefined, configuration?: IAgentRuntimeModelConfiguration): void {
		if (!model) {
			return;
		}
		const previous = this._lastSubagentUsageByToolCallId.get(parentToolCallId);
		const autoModeResolved = this._autoModeResolvedByToolCallId.get(parentToolCallId);
		const modelId = isAutoModel(model) ? autoModeResolved?.chosenModel ?? model : model;
		const metadata = { ...previous?._meta };
		if (configuration && (configuration.reasoningEffort !== undefined || configuration.contextTier !== undefined || readAgentRuntimeModelConfiguration(previous))) {
			metadata[agentModelConfigurationMetaKey] = configuration;
		}
		if (autoModeResolved) {
			metadata.autoModeResolved = autoModeResolved;
		} else {
			delete metadata.autoModeResolved;
		}
		const usage: UsageInfo = { ...previous, model: modelId };
		if (Object.keys(metadata).length > 0) {
			usage._meta = metadata;
		} else {
			delete usage._meta;
		}
		if (equals(previous, usage)) {
			return;
		}
		this._lastSubagentUsageByToolCallId.set(parentToolCallId, usage);
		this._emitAction({ type: ActionType.ChatUsage, turnId: this._turnId, usage }, parentToolCallId);
	}

	private _resumeSubagentForEvent(e: { readonly agentId?: string }, message?: Message): void {
		if (this._dropLateRootTurnEvents) {
			return;
		}
		if (!e.agentId) {
			return;
		}
		const parentToolCallId = this._subagents.getToolCallId(e.agentId);
		if (!parentToolCallId) {
			return;
		}
		const previousUsage = this._lastSubagentUsageByToolCallId.get(parentToolCallId);
		this._subagents.takeInitialPrompt(e.agentId);
		if (this._subagents.isActive(e.agentId)) {
			if (!message) {
				this._subagentTaskCompletionSchedulers.get(e.agentId)?.schedule();
				return;
			}
			const autoModeResolved = this._autoModeResolvedByToolCallId.get(parentToolCallId);
			this._subagents.deactivate(e.agentId);
			this._publishSubagentTurnCompletion(parentToolCallId);
			if (autoModeResolved) {
				this._autoModeResolvedByToolCallId.set(parentToolCallId, autoModeResolved);
			}
		}
		this._subagentTaskCompletionSchedulers.deleteAndDispose(e.agentId);
		this._pendingSubagentLifecycleCompletions.delete(e.agentId);
		this._subagents.resume(e.agentId, this._currentTurn.value?.id);
		this._subagentObservedTokenUsage.set(parentToolCallId, new ObservedTokenUsage());
		this._subagentActivityRevisions.set(e.agentId, (this._subagentActivityRevisions.get(e.agentId) ?? 0) + 1);
		this._emitProgress({
			kind: 'subagent_resumed',
			chat: this._chatChannelUri,
			toolCallId: parentToolCallId,
			message,
		});
		const usage = this._lastSubagentUsageByToolCallId.get(parentToolCallId);
		if (usage) {
			// Model routing can arrive before the child turn exists.
			this._emitAction({ type: ActionType.ChatUsage, turnId: this._turnId, usage }, parentToolCallId);
		} else {
			this._updateSubagentModel(parentToolCallId, previousUsage?.model, readAgentRuntimeModelConfiguration(previousUsage));
		}
	}

	private _completeSubagentTurn(agentId: string | undefined, toolCallId?: string): void {
		if (agentId) {
			this._subagentTaskCompletionSchedulers.deleteAndDispose(agentId);
			this._pendingSubagentLifecycleCompletions.delete(agentId);
			this._subagentActivityRevisions.delete(agentId);
			if (!this._subagents.deactivate(agentId)) {
				return;
			}
		} else if (!toolCallId) {
			return;
		}
		this._publishSubagentTurnCompletion(toolCallId ?? (agentId ? this._subagents.getToolCallId(agentId) : undefined));
		// A background subagent can settle after the root turn already went idle. Report idleness
		// again so work deferred while it ran, such as a CLI client restart, is not stranded.
		if (agentId && !this.hasActiveTurn && !this.hasActiveSubagents) {
			this._reportTurnEnded();
		}
	}

	private _publishSubagentTurnCompletion(parentToolCallId: string | undefined): void {
		if (!parentToolCallId) {
			return;
		}
		this._clearSubagentResponseParts(parentToolCallId);
		if (this._dropLateRootTurnEvents) {
			this._subagents.endTurn(parentToolCallId);
			this._subagentDirectUsageByToolCallId.delete(parentToolCallId);
			this._subagentObservedTokenUsage.delete(parentToolCallId);
			this._lastSubagentUsageByToolCallId.delete(parentToolCallId);
			this._autoModeResolvedByToolCallId.delete(parentToolCallId);
			return;
		}
		this._emitProgress({
			kind: 'subagent_completed',
			chat: this._chatChannelUri,
			toolCallId: parentToolCallId,
		});
		this._subagentObservedTokenUsage.delete(parentToolCallId);
		this._subagents.endTurn(parentToolCallId);
		this._subagentDirectUsageByToolCallId.delete(parentToolCallId);
		this._lastSubagentUsageByToolCallId.delete(parentToolCallId);
		this._autoModeResolvedByToolCallId.delete(parentToolCallId);
	}

	private _getOrCreateSubagentCompletionScheduler(agentId: string): RunOnceScheduler {
		let scheduler = this._subagentTaskCompletionSchedulers.get(agentId);
		if (!scheduler) {
			const confirmation = new RunOnceScheduler(() => {
				// Confirm against the task list so a child that resumed meanwhile stays active. A superseded
				// or failed confirmation re-arms itself until the child is completed or running again.
				this._reconcileBackgroundTasks().then(settled => {
					if (!settled && this._subagentTaskCompletionSchedulers.get(agentId) === confirmation) {
						confirmation.schedule();
					}
				}, err => {
					this._logService.warn(`[Copilot:${this.sessionId}] Failed to confirm subagent completion: ${getErrorMessage(err)}`);
					if (this._subagentTaskCompletionSchedulers.get(agentId) === confirmation) {
						confirmation.schedule();
					}
				});
			}, this._subagentTaskCompletionDelay);
			scheduler = confirmation;
			this._subagentTaskCompletionSchedulers.set(agentId, scheduler);
		}
		return scheduler;
	}

	private _scheduleSubagentTurnCompletion(agentId: string, toolCallId?: string, outcome?: SubagentTurnOutcome): void {
		if (!this._subagents.isActive(agentId)) {
			return;
		}
		const parentToolCallId = toolCallId ?? this._subagents.getToolCallId(agentId);
		if (!parentToolCallId) {
			return;
		}
		if (this._subagentTaskCompletionDelay <= 0) {
			this._settleSubagentTurn(agentId, parentToolCallId, outcome);
			return;
		}
		const scheduler = this._getOrCreateSubagentCompletionScheduler(agentId);
		scheduler.schedule();
	}

	private _scheduleSubagentLifecycleCompletion(agentId: string | undefined, toolCallId: string, outcome?: SubagentTurnOutcome): void {
		const mappedAgentId = agentId ?? this._subagents.getAgentId(toolCallId);
		if (!mappedAgentId) {
			if (this._subagents.hasRootTurn(toolCallId)) {
				this._emitSubagentOutcome(toolCallId, outcome);
				this._completeSubagentTurn(undefined, toolCallId);
			}
			return;
		}
		if (!this._subagents.isActive(mappedAgentId)) {
			return;
		}
		this._pendingSubagentLifecycleCompletions.set(mappedAgentId, {
			toolCallId,
			activityRevision: this._subagentActivityRevisions.get(mappedAgentId),
			outcome,
		});
		this._getOrCreateSubagentCompletionScheduler(mappedAgentId).schedule();
	}

	/** Completes an active child turn, first ending it as failed or cancelled when it did not succeed. */
	private _settleSubagentTurn(agentId: string, toolCallId: string, outcome: SubagentTurnOutcome | undefined): void {
		if (this._subagents.isActive(agentId)) {
			this._emitSubagentOutcome(toolCallId, outcome);
		}
		this._completeSubagentTurn(agentId, toolCallId);
	}

	/** Task status is authoritative; a pending lifecycle event only supplies details the status lacks. */
	private _taskOutcome(task: Extract<Awaited<ReturnType<CopilotSession['rpc']['tasks']['list']>>['tasks'][number], { type: 'agent' }>): SubagentTurnOutcome | undefined {
		const pending = this._pendingSubagentLifecycleCompletions.get(task.id)?.outcome;
		switch (task.status) {
			case 'failed':
				return pending?.kind === 'failed' ? pending : { kind: 'failed', message: task.error ?? localize('copilotAgent.subagentFailed', "Subagent failed."), durationMs: task.activeTimeMs };
			case 'cancelled':
				return pending?.kind === 'cancelled' ? pending : { kind: 'cancelled', durationMs: task.activeTimeMs };
			default:
				return undefined;
		}
	}

	/** Ends the child turn as failed or cancelled; the completion that follows then finds no active turn. */
	private _emitSubagentOutcome(toolCallId: string, outcome: SubagentTurnOutcome | undefined): void {
		if (outcome?.kind === 'failed') {
			this._emitAction({
				type: ActionType.ChatError,
				turnId: this._turnId,
				duration: outcome.durationMs ?? 0,
				part: createErrorResponsePart({ errorType: 'subagentFailed', message: outcome.message }),
			}, toolCallId);
		} else if (outcome?.kind === 'cancelled') {
			this._emitAction({
				type: ActionType.ChatTurnCancelled,
				turnId: this._turnId,
				duration: outcome.durationMs ?? 0,
			}, toolCallId);
		}
	}

	private _recordCompactionUsage(parentToolCallId: string | undefined, agentId: string | undefined, turnId: string | undefined, eventId: string, apiCallId: string | undefined, usage: UsageContext, copilotNanoAiu: number | undefined): void {
		const identity = apiCallId ? `api:${apiCallId}` : `event:${eventId}`;
		const attemptId = this._currentCompactionAttemptByOwner.get(agentId ?? parentToolCallId);
		const recordIn = <TKey extends string | undefined>(recordsById: Map<TKey, PendingCompactionUsage[]>, id: TKey): void => {
			const records = recordsById.get(id) ?? [];
			if (records.some(record => record.identity === identity)) {
				return;
			}
			records.push({ identity, turnId, ...usage, ...(attemptId !== undefined ? { attemptId } : {}), ...(copilotNanoAiu !== undefined ? { copilotNanoAiu } : {}) });
			if (records.length > 32) {
				records.shift();
			}
			if (!recordsById.has(id) && recordsById.size >= 64) {
				recordsById.delete(recordsById.keys().next().value!);
			}
			recordsById.set(id, records);
		};
		// Keep child records keyed by the SDK agent id even after a tool-call mapping
		// becomes available. A background child can outlive the root turn that
		// originally owned its compaction.
		if (agentId) {
			recordIn(this._pendingCompactionUsageByAgentId, agentId);
		} else {
			recordIn(this._pendingCompactionUsageByToolCallId, parentToolCallId);
		}
	}

	/** Root compaction records belong to one turn; child records are keyed by tool call or agent until they can be routed. */
	private _peekPendingRootCompactionOwner(): { readonly attemptId?: string; readonly turnId?: string } | undefined {
		return this._pendingRootCompactionOwners.length === 1 ? this._pendingRootCompactionOwners[0] : undefined;
	}

	/** True when more than one root compaction attempt is pending, so an
	 * id-less completion cannot be matched to a single owning attempt — even
	 * when both attempts belong to the same turn, an id-less completion could
	 * consume the other attempt's pending records. */
	private _hasAmbiguousPendingRootCompactionOwners(): boolean {
		return this._pendingRootCompactionOwners.length >= 2;
	}

	private _takePendingRootCompactionOwner(attemptId?: string): { readonly attemptId?: string; readonly turnId?: string } | undefined {
		const index = attemptId
			? this._pendingRootCompactionOwners.findIndex(owner => owner.attemptId === attemptId)
			: 0;
		if (index < 0 || index >= this._pendingRootCompactionOwners.length) {
			return undefined;
		}
		this._rootCompactionOwnerCompletions++;
		return this._pendingRootCompactionOwners.splice(index, 1)[0];
	}

	private _discardPendingRootCompactionUsage(turnId?: string): void {
		const records = this._pendingCompactionUsageByToolCallId.get(undefined);
		if (!records?.length) {
			return;
		}
		if (turnId === undefined) {
			this._pendingCompactionUsageByToolCallId.delete(undefined);
			return;
		}
		const remaining = records.filter(record => record.turnId !== turnId);
		if (remaining.length) {
			this._pendingCompactionUsageByToolCallId.set(undefined, remaining);
		} else {
			this._pendingCompactionUsageByToolCallId.delete(undefined);
		}
	}

	/**
	 * Folds the ending turn's pending root compaction reports into its totals before
	 * the turn ends. Those reports only ever entered the pending map, so discarding
	 * them would lose counters already reported by `assistant.usage` when the turn
	 * fails or is cancelled before the compaction completion arrives. The flushed
	 * records are consumed so neither this nor a later flush can count them again;
	 * the owning-turn tombstone keeps a later completion from charging the
	 * replacement turn, and the ended turn's totals are frozen.
	 */
	private _flushPendingRootCompactionUsage(turn: CopilotTurn): void {
		const records = this._pendingCompactionUsageByToolCallId.get(undefined);
		if (!records?.length) {
			return;
		}
		const flushed = records.filter(record => record.turnId === turn.id);
		if (!flushed.length) {
			return;
		}
		const remaining = records.filter(record => record.turnId !== turn.id);
		if (remaining.length) {
			this._pendingCompactionUsageByToolCallId.set(undefined, remaining);
		} else {
			this._pendingCompactionUsageByToolCallId.delete(undefined);
		}
		for (const record of flushed) {
			turn.addTokenTotals(record.model, record, true);
			turn.directUsage.add(record.model, record, record.copilotNanoAiu, true);
			turn.observedTokenUsage.add(record.identity, record.model, 'compaction', record);
			if (typeof record.copilotNanoAiu === 'number' && Number.isFinite(record.copilotNanoAiu) && record.copilotNanoAiu >= 0) {
				turn.copilotNanoAiu += record.copilotNanoAiu;
			}
		}
		this._emitRootTurnUsage();
	}

	private _takePendingCompactionUsage(parentToolCallId: string | undefined, turnId: string | undefined, agentId?: string, allowStaleChildOwner = true, compactionAttemptId?: string): TakePendingCompactionUsageResult {
		// Peek at pending records to detect ambiguous ownership before consuming them.
		// If multiple turns have pending usage for the same owner and no compaction
		// attempt ID is available to disambiguate, quarantine by reporting ambiguity
		// without consuming the records.
		const records = agentId
			? this._pendingCompactionUsageByAgentId.get(agentId)
			: this._pendingCompactionUsageByToolCallId.get(parentToolCallId);
		if (records?.length && compactionAttemptId === undefined) {
			const turnIds = new Set(records.map(r => r.turnId).filter(t => t !== undefined));
			const attemptIds = new Set(records.map(r => r.attemptId).filter((attemptId): attemptId is string => attemptId !== undefined));
			if (turnIds.size > 1 || attemptIds.size > 1) {
				return { kind: 'ambiguous' };
			}
		}
		const matchingRecords: PendingCompactionUsage[] = [];
		const seenIdentities = new Set<string>();
		const takeMatching = <TKey extends string | undefined>(recordsById: Map<TKey, PendingCompactionUsage[]>, id: TKey): void => {
			const records = recordsById.get(id);
			if (!records?.length) {
				return;
			}
			const exactMatches = records.filter(record => record.turnId === turnId);
			// Without an attempt id, a background child can complete after its root
			// turn has changed. Its stable agent id still identifies the pending
			// compaction; consume the oldest owner group rather than charging it to
			// the replacement root turn.
			const ownerTurnId = exactMatches.length || !agentId || !allowStaleChildOwner
				? turnId
				: records[0].turnId;
			// A completion that names its attempt consumes only the reports recorded
			// for that attempt (or before any attempt was tracked); reports of an
			// overlapping attempt stay pending for their own completion.
			const matches = records.filter(record => record.turnId === ownerTurnId
				&& (compactionAttemptId === undefined || record.attemptId === undefined || record.attemptId === compactionAttemptId));
			if (!matches.length) {
				return;
			}
			for (const record of matches) {
				if (!seenIdentities.has(record.identity)) {
					seenIdentities.add(record.identity);
					matchingRecords.push(record);
				}
			}
			if (matches.length === records.length) {
				recordsById.delete(id);
			} else {
				const matching = new Set(matches);
				recordsById.set(id, records.filter(record => !matching.has(record)));
			}
		};
		if (agentId) {
			takeMatching(this._pendingCompactionUsageByAgentId, agentId);
		} else {
			takeMatching(this._pendingCompactionUsageByToolCallId, parentToolCallId);
		}
		if (!matchingRecords.length) {
			return { kind: 'none' };
		}
		const merged: Mutable<PendingCompactionUsage> = { identity: 'merged', turnId: matchingRecords[0].turnId };
		const modelUsages: UsageContext[] = [];
		for (const record of matchingRecords) {
			if (record.model !== undefined || hasValidTokenCounter(record)) {
				modelUsages.push({
					model: record.model,
					inputTokens: record.inputTokens,
					outputTokens: record.outputTokens,
					cacheReadTokens: record.cacheReadTokens,
				});
			}
			if (typeof record.copilotNanoAiu === 'number' && Number.isFinite(record.copilotNanoAiu) && record.copilotNanoAiu >= 0) {
				merged.copilotNanoAiu = (merged.copilotNanoAiu ?? 0) + record.copilotNanoAiu;
			}
		}
		const perModelUsage = modelUsages;
		if (perModelUsage.length > 0 && perModelUsage.every(usage => usage.model === perModelUsage[0].model)) {
			merged.model = perModelUsage[0].model;
			for (const counter of ['inputTokens', 'outputTokens', 'cacheReadTokens'] as const) {
				const values = perModelUsage.map(usage => usage[counter]).filter(isValidTokenCounter);
				if (values.length) {
					merged[counter] = values.reduce((sum, value) => sum + value, 0);
				}
			}
		}
		if (perModelUsage.length > 0) {
			merged.modelUsages = perModelUsage;
		}
		return { kind: 'usage', usage: merged };
	}

	private _observeTokenUsage(parentToolCallId: string | undefined, eventId: string, model: string | undefined, scope: 'direct-model' | 'compaction', tokens: UsageContext, reasoningEffort?: string, apiCallId?: string): void {
		const recordId = apiCallId ? `api:${apiCallId}` : eventId ? `event:${eventId}` : undefined;
		const identity = recordId ? `${scope}\0${recordId}` : undefined;
		if (identity && this._observedUsageEventIds.has(identity)) {
			return;
		}
		let observed: ObservedTokenUsage | undefined;
		if (parentToolCallId) {
			observed = this._subagentObservedTokenUsage.get(parentToolCallId);
			if (!observed) {
				observed = new ObservedTokenUsage();
				this._subagentObservedTokenUsage.set(parentToolCallId, observed);
			}
		} else {
			observed = this._currentTurn.value?.observedTokenUsage;
		}
		if (!observed) {
			return;
		}
		if (identity) {
			this._observedUsageEventIds.add(identity);
			if (this._observedUsageEventIds.size > 4096) {
				this._observedUsageEventIds.delete(this._observedUsageEventIds.values().next().value!);
			}
		}
		// Use the call's reported effort, never the selected model's effort for a helper.
		const effort = isReasoningEffortLevel(reasoningEffort) ? reasoningEffort : undefined;
		observed.add(recordId, model, scope, tokens, effort);
	}

	private _cacheTokenUsage(key: string, snapshot: IAgentTurnTokenUsage): void {
		this._completedTokenUsage.set(key, snapshot);
		if (this._completedTokenUsage.size > 32) {
			this._completedTokenUsage.delete(this._completedTokenUsage.keys().next().value!);
		}
	}

	/** Resolves false when a newer reconcile superseded this one; the newest queued reconcile processes every task. */
	private _reconcileBackgroundTasks(): Promise<boolean> {
		const revision = ++this._backgroundTaskStatusRevision;
		return this._backgroundTaskStatusRefreshThrottler.queue(async () => {
			const activityRevisions = new Map(this._subagentActivityRevisions);
			if (this._refreshDetachedBackgroundShells) {
				this._refreshDetachedBackgroundShells = false;
				await this._wrapper.session.rpc.tasks.refresh();
			}
			const read = this._nonPtyShellTerminals.beginShellTaskRead();
			const tasks = await this._wrapper.session.rpc.tasks.list();
			if (this._store.isDisposed) {
				return false;
			}
			// Settling shells uses every read, because even a superseded one shows which shells had exited by then.
			this._nonPtyShellTerminals.reconcileBackgroundShells(new Set(tasks.tasks.flatMap(task => task.type === 'shell' && (task.status === 'running' || task.status === 'idle') ? [task.id] : [])), read);
			if (revision !== this._backgroundTaskStatusRevision) {
				return false;
			}
			this._publishBackgroundWork(tasks.tasks);
			const agentTaskIds = new Set<string>();
			for (const task of tasks.tasks) {
				if (task.type !== 'agent') {
					continue;
				}
				agentTaskIds.add(task.id);
				this._subagents.seedToolCallId(task.id, task.toolCallId);
				const displayName = subagentChatTitle(task.description, task.displayName);
				if (displayName) {
					this._subagents.seedDisplayName(task.id, displayName);
				}
				if (activityRevisions.get(task.id) !== this._subagentActivityRevisions.get(task.id)) {
					continue;
				}
				if (task.status === 'idle' || task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
					const scheduler = this._subagentTaskCompletionSchedulers.get(task.id);
					if (scheduler && !scheduler.isScheduled()) {
						this._settleSubagentTurn(task.id, task.toolCallId, this._taskOutcome(task));
					} else if (!scheduler) {
						this._scheduleSubagentTurnCompletion(task.id, task.toolCallId, this._taskOutcome(task));
					}
				} else {
					this._pendingSubagentLifecycleCompletions.delete(task.id);
					this._subagentTaskCompletionSchedulers.deleteAndDispose(task.id);
				}
			}
			for (const [agentId, pending] of this._pendingSubagentLifecycleCompletions) {
				if (agentTaskIds.has(agentId)) {
					continue;
				}
				if (pending.activityRevision !== this._subagentActivityRevisions.get(agentId)) {
					this._pendingSubagentLifecycleCompletions.delete(agentId);
					this._subagentTaskCompletionSchedulers.deleteAndDispose(agentId);
					continue;
				}
				const scheduler = this._subagentTaskCompletionSchedulers.get(agentId);
				if (scheduler && !scheduler.isScheduled()) {
					this._settleSubagentTurn(agentId, pending.toolCallId, pending.outcome);
				}
			}
			return true;
		});
	}

	private _refreshBackgroundTasks(refreshDetached = false): void {
		this._refreshDetachedBackgroundShells ||= refreshDetached;
		void this._reconcileBackgroundTasks().catch(err => {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to reconcile background task status: ${getErrorMessage(err)}`);
			if (!this._store.isDisposed && this._backgroundWorkObservers > 0) {
				this._backgroundShellRefresh.schedule();
			}
		});
	}

	/**
	 * Streams a detached shell's output into the terminal of the tool call
	 * that started it. A detached shell sends no `tool.shell_output`, so each
	 * read continues from the previous read's cursor and waits for more output
	 * until it reaches the end of the log of the exited shell.
	 */
	private _readDetachedShellOutput(toolCallId: string, shellId: string): void {
		const read = async () => {
			let cursor: string | undefined;
			while (this._nonPtyShellTerminals.isReadingDetachedShell(toolCallId)) {
				const page = await this._wrapper.session.rpc.tasks.readOutput({ id: shellId, cursor, waitMs: DETACHED_SHELL_OUTPUT_WAIT_MS });
				if (this._store.isDisposed) {
					return;
				}
				cursor = page.cursor;
				if (page.text) {
					this._nonPtyShellTerminals.appendDetachedShellOutput(toolCallId, page.text);
				}
				if (page.exit) {
					this._nonPtyShellTerminals.completeDetachedShell(toolCallId, page.exit.exitCode);
					// Remove the shell from the chat's background work without waiting for the next task read.
					this._refreshBackgroundTasks();
					return;
				}
			}
		};
		void read().catch(err => {
			if (!this._store.isDisposed) {
				this._logService.warn(`[Copilot:${this.sessionId}] Stopped reading detached shell ${shellId} output: ${getErrorMessage(err)}`);
				this._nonPtyShellTerminals.stopReadingDetachedShell(toolCallId);
			}
		});
	}

	observeBackgroundWork(published: readonly BackgroundWork[]): IDisposable {
		// A session that replaced another, for example after a client restart, starts from what
		// the chat shows so its first read removes entries the runtime no longer reports.
		for (const work of published) {
			if (!this._backgroundWork.has(work.id)) {
				this._backgroundWork.set(work.id, work);
			}
		}
		this._backgroundWorkObservers++;
		this._republishBackgroundWork = true;
		this._refreshBackgroundTasks(true);
		return toDisposable(() => {
			if (--this._backgroundWorkObservers === 0) {
				this._backgroundShellRefresh.cancel();
			}
		});
	}

	/**
	 * Stops a background shell this session published as stoppable. Resolves
	 * false when the entry is unknown or its command had already finished. The
	 * runtime then reports the change, which removes the shell's entry.
	 */
	async stopBackgroundWork(id: string): Promise<boolean> {
		const work = this._backgroundWork.get(id);
		const shellId = work?.kind === BackgroundWorkKind.Shell && canStopBackgroundWork(work) ? readCopilotShellId(work) : undefined;
		if (shellId === undefined) {
			return false;
		}
		const { cancelled } = await this._wrapper.session.rpc.tasks.cancel({ id: shellId });
		return cancelled;
	}

	private _publishBackgroundWork(tasks: Awaited<ReturnType<CopilotSession['rpc']['tasks']['list']>>['tasks']): void {
		const entries = new Map<string, BackgroundWork>();
		for (const task of tasks) {
			const work = this._toBackgroundWork(task);
			if (work) {
				entries.set(work.id, work);
			}
		}
		for (const id of this._backgroundWork.keys()) {
			if (!entries.has(id)) {
				this._emitAction({ type: ActionType.ChatBackgroundWorkRemoved, id });
				this._backgroundWork.delete(id);
			}
		}
		for (const [id, work] of entries) {
			if (this._republishBackgroundWork || !equals(this._backgroundWork.get(id), work)) {
				this._emitAction({ type: ActionType.ChatBackgroundWorkSet, work });
				this._backgroundWork.set(id, work);
			}
		}
		this._republishBackgroundWork = false;
		if (this._backgroundWorkObservers > 0 && [...entries.values()].some(work => work.kind === BackgroundWorkKind.Shell && readCopilotShellAttachment(work) === 'detached')) {
			if (!this._backgroundShellRefresh.isScheduled()) {
				this._backgroundShellRefresh.schedule();
			}
		} else {
			this._backgroundShellRefresh.cancel();
		}
	}

	private _toBackgroundWork(task: Awaited<ReturnType<CopilotSession['rpc']['tasks']['list']>>['tasks'][number]): BackgroundWork | undefined {
		if (task.type === 'shell' && task.executionMode !== 'sync' && (task.status === 'running' || task.status === 'idle')) {
			const id = `shell:${task.id}`;
			// A detached shell restored after a client restart can be listed without its description or command.
			const shown = this._backgroundWork.get(id);
			const shownShell = shown?.kind === BackgroundWorkKind.Shell ? shown : undefined;
			const terminal = this._nonPtyShellTerminals.getBackgroundShellTerminal(task.id);
			const attachment = task.attachmentMode === 'detached' ? 'detached' : 'attached';
			// Attached shells can always be stopped. Detached shells are stopped through
			// their process ID, so one restored without a recorded ID can't be.
			const stoppable = attachment === 'attached' || task.pid !== undefined;
			return {
				kind: BackgroundWorkKind.Shell,
				id,
				label: task.description || shownShell?.label || '',
				command: task.command || shownShell?.command || '',
				startedAt: task.startedAt,
				...(terminal ? { terminal } : {}),
				_meta: { ...toCopilotBackgroundShellMeta(task.id, attachment), ...(stoppable ? toStoppableBackgroundWorkMeta() : {}) },
			};
		}
		// An idle background agent has already reported back; only a running one will resume the chat.
		if (task.type === 'agent' && task.executionMode === 'background' && task.status === 'running') {
			return {
				kind: BackgroundWorkKind.Subagent,
				id: `subagent:${task.id}`,
				label: task.displayName?.trim() || task.description,
				startedAt: task.startedAt,
				chat: this._subagentChatUri(task.toolCallId),
			};
		}
		return undefined;
	}

	/** The id of the subagent chat spawned by `toolCallId` of this chat's conversation. */
	private _subagentChatUri(toolCallId: string): string {
		return subagentChatUri(this._owner.getSubagentChatUriFormat(), this._ownerSessionUri.toString(), this._chatChannelUri.toString(), toolCallId);
	}

	private _directUsageFor(parentToolCallId: string | undefined, create: boolean): DirectUsageAccumulator | undefined {
		if (!parentToolCallId) {
			return this._currentTurn.value?.directUsage;
		}
		let usage = this._subagentDirectUsageByToolCallId.get(parentToolCallId);
		if (!usage && create) {
			usage = new DirectUsageAccumulator();
			this._subagentDirectUsageByToolCallId.set(parentToolCallId, usage);
		}
		return usage;
	}

	private _owningRootTurn(parentToolCallId: string | undefined): CopilotTurn | undefined {
		const turn = this._currentTurn.value;
		if (!turn || (parentToolCallId && !this._subagents.belongsToRootTurn(parentToolCallId, turn.id))) {
			return undefined;
		}
		return turn;
	}

	private _recordCompactionTurn(e: { readonly agentId?: string; readonly data: { readonly compactionAttemptId?: string } }, isStart = false): void {
		const attemptId = e.data.compactionAttemptId;
		if (isStart && !e.agentId) {
			const alreadyQueued = attemptId && this._pendingRootCompactionOwners.some(owner => owner.attemptId === attemptId);
			if (!alreadyQueued) {
				this._pendingRootCompactionOwners.push({ attemptId, turnId: this._currentTurn.value?.id });
				this._rootCompactionOwnerStarts++;
				if (this._pendingRootCompactionOwners.length > 64) {
					this._pendingRootCompactionOwners.shift();
				}
			}
		}
		if (!attemptId) {
			return;
		}
		const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
		// Only a start stamps the owner's current attempt. A completion must
		// not leave its attempt id behind: a later usage report for a compaction
		// with no identified start would otherwise be tagged with the stale
		// attempt and become unconsumable by its own completion.
		if (isStart) {
			this._currentCompactionAttemptByOwner.set(e.agentId ?? parentToolCallId, attemptId);
		}
		if (!this._compactionAccountingTurnIds.has(attemptId)) {
			const accountingTurn = parentToolCallId ? this._owningRootTurn(parentToolCallId) : this._currentTurn.value;
			this._compactionAccountingTurnIds.set(attemptId, { turnId: accountingTurn?.id });
		}
		const turn = e.agentId && !parentToolCallId ? undefined : this._owningRootTurn(parentToolCallId);
		// Subagent compaction currently carries the owning root turnId (not the subagent's remapped turnId),
		// so omit chatSessionId on subagent compactions rather than pairing a subagent chat hash with a root turnId.
		const chatIdentity = getTelemetryChatIdentity(this._ownerSessionUri, e.agentId ? undefined : this._chatChannelUri);
		this.compactionTurnCorrelation.record(attemptId, turn?.id, chatIdentity);
	}

	/**
	 * Retires the owner's current-attempt stamp after its compaction completes.
	 * If another attempt for the same owner is still pending (root compactions
	 * tracked in `_pendingRootCompactionOwners`), restores the stamp to that
	 * attempt so subsequent usage reports are tagged correctly.
	 */
	private _retireCompactionAttemptOwner(agentId: string | undefined, parentToolCallId: string | undefined): void {
		const ownerKey = agentId ?? parentToolCallId;
		if (agentId || parentToolCallId) {
			// Subagent compactions have no pending-attempt tracker; just clear.
			this._currentCompactionAttemptByOwner.delete(ownerKey);
			return;
		}
		// Root compaction: restore to a still-pending owner, if any.
		const pending = this._pendingRootCompactionOwners.find(owner => owner.attemptId !== undefined);
		if (pending?.attemptId) {
			this._currentCompactionAttemptByOwner.set(ownerKey, pending.attemptId);
		} else {
			this._currentCompactionAttemptByOwner.delete(ownerKey);
		}
	}

	private _shouldDropUnmappedSubagentEvent(e: { readonly agentId?: string }, eventName: string): boolean {
		const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
		if (!parentToolCallId && e.agentId) {
			this._logService.warn(`[Copilot:${this.sessionId}] Dropping ${eventName} for unknown subagent agentId=${e.agentId}`);
			return true;
		}
		return false;
	}

	private _getClientToolDefinition(toolName: string): ToolDefinition | undefined {
		return this._offeredClientTools?.find(tool => tool.name === toolName)
			?? this._appliedSnapshot.tools.find(tool => tool.name === toolName);
	}

	/**
	 * Resolves the owning client for a chat-scoped tool call, honoring host-published chat membership.
	 * With `connectedOnly`, a client in its disconnect grace period does not count as an owner.
	 */
	private _resolveClientToolOwner(toolName: string, connectedOnly = false): string | undefined {
		const chat = this._chatChannelUri;
		const applied = this._getClientToolDefinition(toolName);
		const toolSet = this._currentActiveClientToolSet() ?? this._activeClientToolSet;
		const provides = (clientId: string) => !!applied && toolSet.get(clientId)
			.some(tool => tool.name === toolName && structuralToolsEqual([applied], [tool]));
		const preferred = this._currentTurn.value?.senderClientId;
		const candidates = [...toolSet.clientIds()]
			.filter(clientId => this._clientReachesChat(clientId, chat) && provides(clientId));
		const connected = candidates.filter(clientId => this._clientConnections.isClientConnected(clientId));
		const owners = connected.length > 0 || connectedOnly ? connected : candidates;
		return preferred && owners.includes(preferred) ? preferred : owners[0];
	}

	private _getToolCallContributor(toolName: string, mcpServerName: string | undefined): ToolCallContributor | undefined {
		if (this._clientToolNames.has(toolName)) {
			const clientId = this._resolveClientToolOwner(toolName);
			return clientId ? { kind: ToolCallContributorKind.Client, clientId } : undefined;
		}
		if (mcpServerName) {
			const customizationId = this._mcpCustomizations.customizationIdForServer(mcpServerName);
			return customizationId ? { kind: ToolCallContributorKind.MCP, customizationId } : undefined;
		}
		return undefined;
	}

	private _createToolCallMeta(toolName: string, parameters: Record<string, unknown> | undefined): Mutable<IToolCallMeta> {
		const toolKind = getToolKind(toolName, parameters);
		const subagentMeta = toolKind === 'subagent' ? getSubagentMetadata(parameters) : undefined;
		const networkRestrictions = this._clientToolNames.has(toolName)
			? getCopilotBrowserSandboxNetworkRestrictions(this._configurationService, this._configTarget(), toolName) : undefined;
		return {
			...(networkRestrictions ? {
				'vscode.copilotSandboxNetworkRestrictions': networkRestrictions,
			} : {}),
			toolKind,
			language: toolKind === 'terminal' ? getShellLanguage(toolName) : undefined,
			subagentDescription: subagentMeta?.description,
			subagentAgentName: subagentMeta?.agentName,
		};
	}

	private _getStreamingToolCallDisplay(toolName: string, input: string) {
		const partialInput = parseCopilotStreamingToolInput(input);
		const parameters = partialInput !== null && typeof partialInput === 'object' && !Array.isArray(partialInput)
			? partialInput as Record<string, unknown>
			: undefined;
		return {
			parameters,
			meta: this._createToolCallMeta(toolName, parameters),
			invocationMessage: getStreamingInvocationMessage(toolName, getToolDisplayName(toolName), partialInput, path => this._resolveDisplayFilePath(path), this._resolveAgentName, this._resolveSubagentChat),
		};
	}

	private _emitStreamingToolCallDisplay(toolCallId: string, streaming: ICopilotStreamingToolCall): void {
		if (!streaming.toolName) {
			return;
		}
		const display = this._getStreamingToolCallDisplay(streaming.toolName, streaming.input);
		streaming.displayedInputLength = streaming.input.length;
		const message = streamingToolDisplayText(display.invocationMessage);
		if (message === streaming.displayedMessage) {
			return;
		}
		streaming.displayedMessage = message;
		this._emitAction({
			type: ActionType.ChatToolCallDelta,
			turnId: this._turnId,
			toolCallId,
			content: '',
			invocationMessage: display.invocationMessage,
			_meta: toToolCallMeta(display.meta),
		}, streaming.parentToolCallId);
	}

	private _scheduleStreamingToolCallDisplay(toolCallId: string): void {
		let scheduler = this._streamingToolDisplaySchedulers.get(toolCallId);
		if (!scheduler) {
			scheduler = new RunOnceScheduler(() => {
				const streaming = this._streamingToolCalls.get(toolCallId);
				if (!streaming?.started || !streaming.toolName) {
					return;
				}
				if (streaming.displayedInputLength === streaming.input.length) {
					return;
				}
				this._emitStreamingToolCallDisplay(toolCallId, streaming);
			}, STREAMING_TOOL_DISPLAY_INTERVAL_MS);
			this._streamingToolDisplaySchedulers.set(toolCallId, scheduler);
		}
		if (!scheduler.isScheduled()) {
			scheduler.schedule();
		}
	}

	private _getResponsePartState(parentToolCallId: string | undefined): ICopilotResponsePartState | undefined {
		// Fusion phase content belongs to the root turn; retained subagent content does not.
		return parentToolCallId !== undefined && !this._fusionPhases.has(parentToolCallId)
			? this._subagentResponsePartState
			: this._currentTurn.value;
	}

	private _clearSubagentResponseParts(parentToolCallId: string): void {
		this._reasoningTiming.finish(parentToolCallId);
		this._reasoningTiming.clear(parentToolCallId);
		this._subagentResponsePartState.markdownPartIds.delete(parentToolCallId);
	}

	/** Root answer text after a static-context block means the runtime recovered, for example on another model. */
	private _markRootAnswer(): void {
		const turn = this._currentTurn.value;
		if (turn) {
			turn.staticContextBlocked = false;
		}
	}

	private _beginToolCallRound(parentToolCallId: string | undefined): void {
		const scope = parentToolCallId ?? '';
		const state = this._getResponsePartState(parentToolCallId);
		state?.markdownPartIds.delete(scope);
	}

	/**
	 * Starts a fresh `pending` turn, discarding any per-turn streaming state
	 * from a previous turn so the next text/reasoning chunk allocates a new
	 * response part. The turn becomes `running` on the first SDK event.
	 */
	resetTurnState(turnId: string, senderClientId?: string, clientType = AgentHostClientType.Unknown, clientContext = createUnknownAgentHostClientTelemetryContext(clientType), providerInitiated = false): void {
		this._cancelHeldClientToolCalls(false);
		this._clearPendingFusionEvents();
		this._fusionRequestCorrelation.clear();
		this._fusionTurnCancelled = false;
		this._hasFusionRootTurnBoundary = false;
		this._fusionProgress.reset();
		this._clearProvisionalFusionState();
		this._completeFusionPhaseChats();
		// Labels outlive a closed chat within the turn so a resumed workflow reopens it rather than routing to the root.
		this._fusionPhases.clear();
		this._clearStreamingToolCalls(false);
		this._startTurn(turnId, senderClientId, clientContext, providerInitiated);
	}

	private _startTurn(turnId: string, senderClientId: string | undefined, clientContext = createUnknownAgentHostClientTelemetryContext(AgentHostClientType.Unknown), providerInitiated = false): void {
		this._discardPendingRootCompactionUsage();
		this._reasoningTiming.clear(undefined);
		this._clearActivity();
		this._setManagedPluginActivity(undefined);
		this._detectInterruptedTurnOnRestore = false;
		const mcpUsage = new CopilotMcpUsageTelemetry({
			...createCopilotFailureCorrelation(this._ownerSessionUri, this._chatChannelUri, turnId, this.sessionId, clientContext),
			turnId,
			routingEnabled: this._mcpToolRoutingEnabled,
			toolSearchActive: this._isToolSearchActive(),
			configuredServerCount: new Set([...this._getConfiguredMcpRoutingServers().keys(), ...this._copilotConnectorServers.keys()]).size,
		}, this._telemetryService);
		this._currentTurn.value = new CopilotTurn(turnId, this._nextTurnOrdinal++, senderClientId, clientContext, this._getTelemetryContext(), providerInitiated, mcpUsage);
		this.turnInteractionCorrelation.startTurn(turnId);
		this._beginLocalModelTurn(turnId);
	}

	/** Hands the Fusion workflows owned by one host turn to its successor, without marking their SDK turns ambiguous. */
	private _transferFusionWorkflow(fromTurnId: string, toTurnId: string, incomingFusion?: { readonly fusionId: string; readonly turnId: string }): void {
		for (const owners of [this._fusionEventTurnIds, this._hostTurnIdsBySdkTurnId]) {
			for (const [key, turnId] of owners) {
				const matchesIncoming = !incomingFusion || key === (owners === this._fusionEventTurnIds ? `fusion:${incomingFusion.fusionId}` : incomingFusion.turnId);
				if (turnId === fromTurnId && matchesIncoming) {
					owners.set(key, toTurnId);
				}
			}
		}
	}

	/**
	 * Hands running or still-publishing provisional Fusion tool calls to the steering
	 * turn, since their completion is only shown in the turn that owns them. Ending the
	 * preempted turn cancelled their root rows, so those are re-shown; phase-chat tools
	 * keep their open chat, and `task_complete` never had a row. Client tools are not
	 * replayed: a new running row would ask the client to execute them again.
	 */
	private _transferProvisionalFusionToolCalls(fromTurnId: string, toTurnId: string, incomingFusionId?: string): void {
		const unpublished = [...this._unpublishedToolCompletions].map(([toolCallId, { toolCall }]) => [toolCallId, toolCall] as const);
		for (const [toolCallId, toolCall] of [...this._activeToolCalls, ...unpublished]) {
			if (toolCall.turnId !== fromTurnId
				|| (incomingFusionId !== undefined && toolCall.fusionId !== incomingFusionId)
				|| (toolCall.parentToolCallId && !this._fusionPhases.has(toolCall.parentToolCallId))
				|| toolCall.contributor?.kind === ToolCallContributorKind.Client
				|| !this._surfacedProvisionalFusionToolCallIds.has(toolCallId)
				|| this._pendingPermissions.has(toolCallId)) {
				continue;
			}
			const handedOff = { ...toolCall, turnId: toTurnId };
			const pending = this._unpublishedToolCompletions.get(toolCallId);
			if (pending?.toolCall === toolCall) {
				this._unpublishedToolCompletions.set(toolCallId, { ...pending, toolCall: handedOff });
				// The successor turn must wait for the completion before it can end.
				this._currentTurn.value?.trackToolCompletion(pending.completion);
			} else {
				this._activeToolCalls.set(toolCallId, handedOff);
			}
			if (toolCall.parentToolCallId || isTaskCompleteTool(toolCall.toolName)) {
				continue;
			}
			this._emitAction({
				type: ActionType.ChatToolCallStart,
				turnId: toTurnId,
				toolCallId,
				toolName: toolCall.toolName,
				displayName: toolCall.displayName,
				intention: toolCall.intention,
				contributor: toolCall.contributor,
				_meta: toolCall.meta && toToolCallMeta(toolCall.meta),
			});
			this._emitAction({
				type: ActionType.ChatToolCallReady,
				turnId: toTurnId,
				toolCallId,
				...(toolCall.contributor ? { contributor: toolCall.contributor } : {}),
				...(toolCall.intention !== undefined ? { intention: toolCall.intention } : {}),
				invocationMessage: getInvocationMessage(toolCall.toolName, toolCall.displayName, toolCall.parameters, path => this._resolveDisplayFilePath(path), this._resolveAgentName, this._resolveSubagentChat),
				toolInput: getToolInputString(toolCall.toolName, toolCall.parameters, tryStringify(toolCall.parameters)),
				confirmed: ToolCallConfirmationReason.NotNeeded,
				_meta: toolCall.meta && toToolCallMeta(toolCall.meta),
			});
			// A running shell publishes its terminal only once, when it is created.
			if (toolCall.content.length) {
				this._emitAction({
					type: ActionType.ChatToolCallContentChanged,
					turnId: toTurnId,
					toolCallId,
					content: toolCall.content,
				});
			}
		}
	}

	async hasRunningDetachedShells(): Promise<boolean> {
		try {
			await this._wrapper.session.rpc.tasks.refresh();
			const tasks = await this._wrapper.session.rpc.tasks.list();
			return tasks.tasks.some(task => task.type === 'shell'
				&& task.attachmentMode === 'detached'
				&& (task.status === 'running' || task.status === 'idle'));
		} catch (err) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to read detached shell state; deferring release: ${getErrorMessage(err)}`);
			return true;
		}
	}

	/** Refreshes prompt-cache state and the session-wide nano-AIU total from the SDK's authoritative usage metrics. */
	private async _refreshSessionUsageMetrics(): Promise<boolean> {
		try {
			return await this._sessionUsageMetricsRefreshThrottler.queue(async () => {
				const promptCacheRefreshGeneration = this._promptCacheRefreshGeneration;
				const meteredOperationCount = this._toolUsageRequestIds.size;
				const metrics = await this._wrapper.session.rpc.usage.getMetrics();
				const modelId = metrics.currentModel;
				if (!this._store.isDisposed && modelId && promptCacheRefreshGeneration === this._promptCacheRefreshGeneration) {
					const cacheExpiresAt = metrics.modelMetrics[modelId]?.cacheExpiresAt;
					this._setPromptCacheState(cacheExpiresAt ? { modelId, cacheExpiresAt } : undefined);
				}

				const total = metrics.totalNanoAiu;
				const rawMetrics: typeof metrics & { aiCreditsStatus?: unknown } = metrics;
				const status = isAiCreditsStatus(rawMetrics.aiCreditsStatus) ? rawMetrics.aiCreditsStatus : undefined;
				if (this._store.isDisposed || meteredOperationCount !== this._toolUsageRequestIds.size
					|| typeof total !== 'number' || !Number.isFinite(total) || total < 0
					|| (total === this._sessionTotalNanoAiu && status === this._sessionAiCreditsStatus)) {
					return false;
				}
				this._sessionTotalNanoAiu = total;
				this._sessionAiCreditsStatus = status;
				this._publishSessionUsage();
				return true;
			});
		} catch (err) {
			// Also covers the rejection from a throttler disposed mid-read.
			this._logService.trace(`[Copilot:${this.sessionId}] usage.getMetrics RPC failed: ${getErrorMessage(err)}`);
			return false;
		}
	}

	private _publishSessionUsage(): void {
		this._onDidSessionProgress.fire({
			kind: 'chat_usage',
			chat: this._chatChannelUri,
			usage: {
				totalNanoAiu: this._sessionTotalNanoAiu,
				...(this._sessionAiCreditsStatus !== undefined ? { aiCreditsStatus: this._sessionAiCreditsStatus } : {}),
			},
		});
	}

	/**
	 * The parent-scope Copilot billing metadata for the active turn: the turn's
	 * own accumulated cost plus the SDK's session-wide total. Absent until
	 * billed usage or its completeness has been reported.
	 */
	private _parentCopilotUsageMeta(): UsageInfoMeta['copilotUsage'] | undefined {
		const turnNanoAiu = this._currentTurn.value?.copilotNanoAiu ?? 0;
		const reportedTurnCost = this._currentTurn.value?.directUsage.copilotNanoAiu !== undefined;
		if (!turnNanoAiu && !reportedTurnCost && !this._sessionTotalNanoAiu && this._sessionAiCreditsStatus === undefined) {
			return undefined;
		}
		return {
			...(turnNanoAiu || reportedTurnCost ? { totalNanoAiu: turnNanoAiu } : {}),
			...(this._sessionTotalNanoAiu || this._sessionAiCreditsStatus !== undefined ? { sessionTotalNanoAiu: this._sessionTotalNanoAiu } : {}),
			...(this._sessionAiCreditsStatus !== undefined ? { sessionAiCreditsStatus: this._sessionAiCreditsStatus } : {}),
		};
	}

	/** Emits the root turn's current usage, carrying the last emitted report's
	 * top-level counters and metadata forward. Preserves the parent turn's own
	 * model/context tokens: a compaction call's tokens describe the summarization
	 * request, not the conversation, so they must not replace what is shown. */
	private _emitRootTurnUsage(trustedRootTurn = false): void {
		const turnId = this._turnId;
		const turn = this._currentTurn.value;
		if (!turnId || !turn) {
			return;
		}
		const parentCopilotUsage = this._parentCopilotUsageMeta();
		const turnTokenTotals = turn.tokenTotals;
		const directTurnTokenTotals = turn.directUsage.tokenTotals;
		const directNanoAiu = turn.directUsage.copilotNanoAiu;
		if (!parentCopilotUsage && !turnTokenTotals && !directTurnTokenTotals && directNanoAiu === undefined) {
			return;
		}
		const base = this._lastParentUsageTurnId === turnId ? this._lastParentUsage : undefined;
		const usage: UsageInfo = {
			...base,
			model: base?.model ?? this._lastSeenModelId,
			_meta: {
				...(base?._meta ?? {}),
				...(parentCopilotUsage ? { copilotUsage: parentCopilotUsage } : {}),
				...(turnTokenTotals ? { turnTokenTotals } : {}),
				...(directTurnTokenTotals ? { directTurnTokenTotals } : {}),
				...(directNanoAiu !== undefined ? { directCopilotUsage: { totalNanoAiu: directNanoAiu } } : {}),
			},
		};
		this._lastParentUsage = usage;
		this._lastParentUsageTurnId = turnId;
		this._emitAction({
			type: ActionType.ChatUsage,
			turnId,
			usage,
		}, undefined, trustedRootTurn);
	}

	/** Reads the SDK's per-source context-window attribution, or `undefined` when unavailable. */
	private async _readContextAttribution(): Promise<IContextAttributionData | undefined> {
		let attribution: IContextAttributionData | undefined;
		try {
			attribution = (await this._wrapper.session.rpc.metadata.getContextAttribution())?.contextAttribution ?? undefined;
		} catch (err) {
			this._logService.trace(`[Copilot:${this.sessionId}] contextAttribution RPC failed: ${getErrorMessage(err)}`);
			return undefined;
		}
		if (!attribution) {
			this._logService.trace(`[Copilot:${this.sessionId}] contextAttribution: null/empty`);
			return undefined;
		}
		if (this._logService.getLevel() <= LogLevel.Trace) {
			this._logService.trace(`[Copilot:${this.sessionId}] contextAttribution: totalTokens=${attribution.totalTokens}, entries=${JSON.stringify(attribution.entries.map(e => ({ kind: e.kind, id: e.id, label: e.label, tokens: e.tokens, parentId: e.parentId })))}`);
		}
		return compactContextAttribution(attribution);
	}

	private _completeActiveTurn(trustedRootTurn = false, preservesFusionState = false): void {
		const turn = this._currentTurn.value;
		if (!turn) {
			return;
		}
		this._flushPendingRootCompactionUsage(turn);
		turn.markCompleted();
		turn.mcpUsage?.complete('success');
		this._hasCompletedTurn = true;
		this._reportToolCallDetails(turn, 'success');
		this._attributeLocalModelTurn(turn.id, trustedRootTurn);
		this._emitAction({
			type: ActionType.ChatTurnComplete,
			turnId: turn.id,
			duration: turn.duration,
		}, undefined, trustedRootTurn);
		this._clearActiveTurn(preservesFusionState);
	}

	failActiveTurn(error: ErrorInfo): string | undefined {
		const turn = this._currentTurn.value;
		if (!turn) {
			return undefined;
		}
		this._flushPendingRootCompactionUsage(turn);
		turn.mcpUsage?.complete('failed');
		this._reportToolCallDetails(turn, 'failed');
		this._attributeLocalModelTurn(turn.id);
		this._emitAction({
			type: ActionType.ChatError,
			turnId: turn.id,
			duration: turn.duration,
			part: createErrorResponsePart(error, true),
		});
		this._clearActiveTurn();
		return turn.id;
	}

	discardActiveTurn(): void {
		if (this._currentTurn.value) {
			this._clearActiveTurn();
		}
	}

	/**
	 * Drops the active turn and reports that this chat is now idle. Every
	 * transition out of an in-flight turn must go through here so work the
	 * agent defers while a turn runs — notably a pending CLI client restart —
	 * is not stranded waiting on a turn that already ended.
	 */
	private _clearActiveTurn(preservesFusionState = false): void {
		const turn = this._currentTurn.value;
		if (turn && turn.state !== 'completed') {
			this._flushPendingRootCompactionUsage(turn);
			this._discardPendingRootCompactionUsage(turn.id);
		}
		this._cancelHeldClientToolCalls(false);
		if (!preservesFusionState) {
			this._clearPendingFusionEvents();
			this._hasFusionRootTurnBoundary = false;
			this._fusionProgress.reset();
			this._clearProvisionalFusionState();
		}
		this._clearActivity();
		this._setManagedPluginActivity(undefined);
		if (turn) {
			this._cacheTokenUsage(turn.id, turn.observedTokenUsage.snapshot());
			// Aborted, discarded or rejected turns report no attribution; just close the ledger turn.
			this._endLocalModelTurn(turn.id);
			// A promoted message whose turn ended without its echo will never be echoed into it.
			for (const [id, pending] of this._pendingSteeringFlips) {
				if (pending.promotedTurnId === turn.id) {
					this._pendingSteeringFlips.delete(id);
				}
			}
		}
		if (this._resumingTurnAwaitingProviderStart === this._currentTurn.value) {
			this._resumingTurnAwaitingProviderStart = undefined;
		}
		// What this turn's prompt was to carry is not for a later prompt. A turn can end without one: a command, or a stop before the send.
		this._hostInstructions = undefined;
		this._pendingSnapshotReminder = undefined;
		this._currentTurn.clear();
		this._computerUseSetup?.()?.cancelChat(this._computerUseSetupChat);
		this._computerUseActivation.cancel();
		this._cancelPendingShellAuthentications();
		this._settleIdleWaiters(true);
		this._agentMergeTurn = false;
		this._clearStreamingToolCalls(preservesFusionState);
		this._reportTurnEnded();
	}

	/**
	 * Discards streaming tool calls of the ending turn. Streams already shown in a
	 * Fusion phase chat can be kept when that chat stays open across steering, so
	 * their execution start reuses the existing row instead of adding another.
	 */
	private _clearStreamingToolCalls(keepFusionPhaseChatStreams: boolean): void {
		for (const [toolCallId, streaming] of this._streamingToolCalls) {
			if (keepFusionPhaseChatStreams && streaming.started && streaming.parentToolCallId !== undefined && this._fusionPhases.has(streaming.parentToolCallId)) {
				continue;
			}
			this._streamingToolCalls.delete(toolCallId);
			this._streamingToolDisplaySchedulers.deleteAndDispose(toolCallId);
		}
	}

	private _reportTurnEnded(): void {
		try {
			this._onTurnEnded();
		} catch (err) {
			// The turn is already cleared, so the session's own state is
			// consistent. Contain the failure to the agent's bookkeeping rather
			// than letting it escape into SDK event handling — or, on the
			// `send()` failure path, replace the error we are propagating.
			this._logService.error(err, `[Copilot:${this.sessionId}] onTurnEnded callback failed`);
		}
	}

	private _settleIdleWaiters(idle: boolean): void {
		for (const waiter of this._idleWaiters) {
			waiter.complete(idle);
		}
		this._idleWaiters.clear();
	}

	private _reportToolCallDetails(turn: CopilotTurn, responseType: 'success' | 'cancelled' | 'failed'): void {
		if (turn.toolCallDetailsReported) {
			return;
		}
		turn.toolCallDetailsReported = true;
		void this._telemetryReporter.toolCallDetails({
			clientContext: turn.clientContext,
			telemetryContext: turn.telemetryContext,
			provider: COPILOT_CLI_AGENT_PROVIDER_ID,
			session: this.resourceUri.toString(),
			owner: this._ownerSessionUri.toString(),
			chat: this._chatChannelUri.toString(),
			turnId: turn.id,
			clientType: turn.clientType,
			model: turn.lastModel,
			responseType,
			toolCounts: Object.fromEntries(turn.toolCounts),
			bundledMcpToolNames: [...turn.bundledMcpToolNames],
			availableTools: this._appliedSnapshot.tools.map(tool => tool.name),
			numRequests: turn.toolCallRounds,
			turnIndex: turn.ordinal,
			turnDuration: turn.duration,
			messageCharLen: turn.messageCharLen,
			totalToolCalls: turn.totalToolCalls,
			parallelToolCallRounds: turn.parallelToolCallRounds,
			parallelToolCallsTotal: turn.parallelToolCallsTotal,
		}).catch(err => this._logService.trace(`[Copilot:${this.sessionId}] Telemetry emission failed: ${getErrorMessage(err)}`));
	}

	private _reportToolApproval(toolCallId: string, toolName: string | undefined, mcpServerName: string | undefined): void {
		const record = this._toolApprovalRecords.get(toolCallId);
		if (!toolName || isHiddenTool(toolName) || record?.reported) {
			return;
		}
		const confirmKind = permissionResultToConfirmKind(record?.resultKind, record?.decisionSource, record?.resolvedByHook === true);
		this._telemetryReporter.toolApproval({
			clientContext: this._currentTurn.value?.clientContext,
			telemetryContext: this._currentTurn.value?.telemetryContext,
			provider: COPILOT_CLI_AGENT_PROVIDER_ID,
			session: this.resourceUri.toString(),
			owner: this._ownerSessionUri.toString(),
			turnId: this._turnId,
			toolId: toolName,
			toolSourceKind: this._toolSourceKindFor(toolName, mcpServerName),
			mcpSourceKind: this._isBundledMcpServer(mcpServerName) ? 'builtin' : undefined,
			confirmKind,
			decisionSource: record?.decisionSource,
			permissionResult: record?.resultKind,
			confirmationNotNeededReason: confirmKind === 'confirmationNotNeeded' && record?.resolvedByHook ? 'other' : undefined,
			requestUnsandboxedExecution: record?.requestSandboxBypass ? true : undefined,
		});
		if (record) {
			record.reported = true;
		}
	}

	private _reportToolApprovalIfNoPermission(toolCallId: string): void {
		const record = this._toolApprovalRecords.get(toolCallId);
		if (record && !record.permissionRequested) {
			this._reportToolApproval(toolCallId, record.toolName, record.mcpServerName);
		}
	}

	/**
	 * A background subagent can outlive or straddle root turns, so its invocation is attributed to its own chat,
	 * the root turn it (or its spawning subagent) was invoked in, and the account captured at its start, never to
	 * an unrelated current turn.
	 */
	private _reportSkillInvoked(e: SessionEventPayload<'skill.invoked'>): void {
		const turn = this._currentTurn.value;
		const base = {
			provider: COPILOT_CLI_AGENT_PROVIDER_ID,
			owner: this._ownerSessionUri.toString(),
			sdkEventId: e.id,
			trigger: e.data.trigger,
			isSubagentInvocation: !!e.agentId,
			...getCopilotSkillTelemetry(e.data, this._runtimePluginRoots),
		};
		if (!e.agentId) {
			this._telemetryReporter.skillInvoked({ ...base, session: this._chatChannelUri.toString(), turnId: this._turnId, clientContext: turn?.clientContext, telemetryContext: turn?.telemetryContext });
			return;
		}
		const childToolCallId = this._parentToolCallIdForSubagentEvent(e);
		if (!childToolCallId) {
			return;
		}
		const owningTurnId = this._subagents.getInvocationTurnId(childToolCallId);
		this._telemetryReporter.skillInvoked({
			...base,
			session: this._subagentChatUri(childToolCallId),
			turnId: owningTurnId,
			clientContext: owningTurnId !== undefined && turn?.id === owningTurnId ? turn.clientContext : undefined,
			telemetryContext: this._subagents.getAccountContext(childToolCallId),
		});
	}
	/** Whether the runtime reports `mcpServerName` as bundled with it, as it does for Computer Use and GitHub. */
	private _isBundledMcpServer(mcpServerName: string | undefined): boolean {
		return mcpServerName !== undefined && this._mcpInventoryProvenance.get(mcpServerName)?.source === 'builtin';
	}

	private _toolSourceKindFor(toolName: string, mcpServerName: string | undefined): string {
		if (mcpServerName) {
			return 'mcp';
		}
		if (this._clientToolNames.has(toolName)) {
			return 'client';
		}
		return 'internal';
	}

	private _getEditFilePaths(parameters: unknown): string[] {
		return getEditFilePaths(parameters).map(path => this._resolveEditFilePath(path));
	}

	private _resolveEditFilePath(path: string): string {
		return this._workingDirectory ? resolveCopilotSdkPath(this._pathMapper, path) : path;
	}

	private _resolveDisplayFilePath(path: string): URI {
		return copilotSdkPathToUri(this._pathMapper, this._resolveEditFilePath(path));
	}

	private _sdkFileServiceUri(path: string): URI {
		const uri = copilotSdkPathToUri(this._pathMapper, path);
		if (uri.scheme === Schemas.file) {
			return uri;
		}
		const clientId = this._launchPlan.virtualWorkspaceClientId?.();
		if (!clientId) {
			throw new Error(localize('copilot.virtualWorkspaceDisconnected', "The window that owns the virtual workspace is not connected."));
		}
		return toAgentClientUri(uri, clientId);
	}

	/**
	 * Emits a synthetic markdown content block for the active turn and
	 * makes it the current markdown response part so that subsequent SDK
	 * deltas append to it. Used by the agent to surface one-shot host
	 * messages (e.g. the worktree-created announcement) at the top of the
	 * first response.
	 */
	emitInitialMarkdown(content: string, trustedRootTurn = false): void {
		this._emitMarkdownDelta(content, undefined, trustedRootTurn);
	}

	/**
	 * Emits a streaming text delta. The first delta of a turn allocates a
	 * markdown response part; subsequent deltas append to it.
	 */
	private _emitMarkdownDelta(content: string, parentToolCallId?: string, trustedRootTurn = false): void {
		if (!trustedRootTurn && this._shouldDropLateRootTurnEvent('assistant.message_delta')) {
			return;
		}
		const state = this._getResponsePartState(parentToolCallId);
		if (!state) {
			this._logService.error(`[Copilot:${this.sessionId}] Markdown delta emitted with no active turn; dropping`);
			return;
		}
		const markdownScope = parentToolCallId ?? '';
		let partId = state.markdownPartIds.get(markdownScope);
		if (!partId) {
			partId = generateUuid();
			state.markdownPartIds.set(markdownScope, partId);
			this._emitAction({
				type: ActionType.ChatResponsePart,
				turnId: this._turnId,
				part: { kind: ResponsePartKind.Markdown, id: partId, content },
			}, parentToolCallId, trustedRootTurn);
			return;
		}
		this._emitAction({
			type: ActionType.ChatDelta,
			turnId: this._turnId,
			partId,
			content,
		}, parentToolCallId, trustedRootTurn);
	}

	private _emitSlashCommandOutput(content: string, meta?: Record<string, unknown>): void {
		const turn = this._currentTurn.value;
		if (!meta || !turn) {
			this._emitMarkdownDelta(content, undefined, true);
			return;
		}
		this._emitAction({
			type: ActionType.ChatResponsePart,
			turnId: turn.id,
			part: { kind: ResponsePartKind.SystemNotification, content: { markdown: content }, _meta: meta },
		}, undefined, true);
	}

	/** Emits a reasoning delta, similar to {@link _emitMarkdownDelta} but for reasoning parts. */
	private _emitReasoningDelta(content: string, parentToolCallId?: string): void {
		if (this._shouldDropLateRootTurnEvent('assistant.reasoning_delta')) {
			return;
		}
		if (!content) {
			return;
		}
		const state = this._getResponsePartState(parentToolCallId);
		if (!state) {
			this._logService.error(`[Copilot:${this.sessionId}] Reasoning delta emitted with no active turn; dropping`);
			return;
		}
		const reasoningScope = parentToolCallId ?? '';
		const timingTurnId = parentToolCallId ? this._subagents.getRootTurnId(parentToolCallId) ?? this._turnId : this._turnId;
		let partId = this._reasoningTiming.activePartId(timingTurnId, parentToolCallId);
		if (!partId) {
			partId = generateUuid();
			state.markdownPartIds.delete(reasoningScope);
			const startedAt = this._reasoningTiming.start(timingTurnId, partId, parentToolCallId);
			this._reasoningTiming.append(content, parentToolCallId);
			this._emitAction({
				type: ActionType.ChatResponsePart,
				turnId: this._turnId,
				part: { kind: ResponsePartKind.Reasoning, id: partId, content, startedAt },
			}, parentToolCallId);
			return;
		}
		this._reasoningTiming.append(content, parentToolCallId);
		this._emitAction({
			type: ActionType.ChatReasoning,
			turnId: this._turnId,
			partId,
			content,
		}, parentToolCallId);
	}

	/** Contributions successfully applied to the SDK session, used for configuration reconciliation. */
	get appliedSnapshot(): IActiveClientSnapshot {
		return this._appliedSnapshot;
	}

	/** Whether changing these tools also changes configuration the SDK only accepts at launch. */
	clientToolsRequireRestart(tools: readonly ToolDefinition[]): boolean {
		if (!this._clientToolConfiguration) {
			throw new Error('Client tool configuration is unavailable');
		}
		const configuration = this._clientToolConfiguration;
		return !equals(configuration.sessionConfig, configuration.resolve(tools).sessionConfig);
	}

	/** Replaces client tools at the caller's queued configuration boundary. */
	async updateClientTools(tools: readonly ToolDefinition[], token: CancellationToken = CancellationToken.None): Promise<void> {
		if (this._launchConnectorReconcile) {
			await raceCancellationError(this._launchConnectorReconcile, token);
		}
		const appliedByName = new Map(this._appliedSnapshot.tools.map(tool => [tool.name, tool]));
		if (tools.length === appliedByName.size && tools.every(tool => equals(tool, appliedByName.get(tool.name)))) {
			return;
		}
		if (this._hasUncheckedRuntimeOwnedTool(tools)) {
			// Learn whether the runtime has its own tool first, so a newly added client tool it lacks is offered with this replacement.
			try {
				await raceCancellationError(this._readRuntimeOwnedTools(), token);
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to read the runtime's tools; withholding client tools it may own until the next check: ${getErrorMessage(error)}`);
			}
		}
		await this._replaceClientTools(tools, token);
	}

	private _replaceClientTools(tools: readonly ToolDefinition[] | undefined, token: CancellationToken, onlyIfRoutingChanged = false): Promise<void> {
		const replace = () => this._doReplaceClientTools(tools ?? this._appliedSnapshot.tools, token, onlyIfRoutingChanged);
		// Preserve synchronous staging of the first replacement before SDK callbacks can arrive.
		const operation = this._clientToolReplacement ? this._clientToolReplacement.then(replace, replace) : replace();
		const pending = operation.finally(() => {
			if (this._clientToolReplacement === pending) {
				this._clientToolReplacement = undefined;
			}
		});
		this._clientToolReplacement = pending;
		return pending;
	}

	private async _doReplaceClientTools(tools: readonly ToolDefinition[], token: CancellationToken, onlyIfRoutingChanged: boolean): Promise<void> {
		if (this.isDisposed || token.isCancellationRequested) {
			throw new CancellationError();
		}
		const configuration = this._clientToolConfiguration;
		if (!configuration) {
			throw new Error('Client tool configuration is unavailable');
		}
		const pending: ICopilotClientToolReplacement = { toolNames: new Set(), calls: new Map() };
		const replacement = this._buildClientSdkTools(tools, configuration.toolSearchActive, configuration.hostToolNames, configuration.withheldToolNames, pending);
		if (onlyIfRoutingChanged && equals([...replacement.mcpRoutingProxies], [...this._mcpRoutingProxies])) {
			return;
		}
		if (this._sandbox.playwright.registrationChanged(replacement.playwrightSandboxed)) {
			pending.toolNames.add(this._sandbox.playwright.toolName);
		}
		const appliedByName = new Map(this._appliedSnapshot.tools.map(tool => [tool.name, tool]));
		for (const tool of tools) {
			const applied = appliedByName.get(tool.name);
			// A tool that was applied but not routed to a client, such as one the runtime owned until now, also waits for acceptance.
			if (replacement.clientToolNames.has(tool.name) && (!applied || !this._clientToolNames.has(tool.name) || !structuralToolsEqual([tool], [applied]))) {
				pending.toolNames.add(tool.name);
			}
		}
		const resolved = configuration.resolve(tools, replacement.tools);
		if (!equals(configuration.sessionConfig, resolved.sessionConfig)) {
			throw new Error('Client tools require a session configuration refresh');
		}
		// Stage offered routing for Connector proxies; changed client calls wait for SDK acceptance.
		const appliedClientToolNames = this._clientToolNames;
		const appliedRoutingProxies = new Map(this._mcpRoutingProxies);
		this._clientToolNames = new Set([...appliedClientToolNames, ...replacement.clientToolNames]);
		for (const [name, proxy] of replacement.mcpRoutingProxies) {
			this._mcpRoutingProxies.set(name, proxy);
		}
		this._offeredClientTools = tools.filter(tool => !this._isClientToolShadowedByRuntime(tool));
		this._pendingClientToolReplacement = pending;
		try {
			await configuration.replaceTools(this._wrapper.session, resolved.tools);
			this._appliedSnapshot = { ...this._appliedSnapshot, tools };
			this._applyClientSdkTools(replacement);
			pending.accepted = true;
		} catch (error) {
			this._clientToolNames = appliedClientToolNames;
			this._mcpRoutingProxies.clear();
			for (const [name, proxy] of appliedRoutingProxies) {
				this._mcpRoutingProxies.set(name, proxy);
			}
			throw error;
		} finally {
			this._offeredClientTools = undefined;
			pending.accepted ??= false;
			this._pendingClientToolReplacement = undefined;
			// Publish starts with accepted routing before handlers and permission callbacks resume.
			for (const [toolCallId, call] of pending.calls) {
				const current = this._isHeldClientToolCallCurrent(call);
				if (current && !call.completed) {
					call.start?.(pending.accepted ? undefined : localize('copilot.clientToolReplacementFailed', "Client tool configuration replacement failed."));
					if (pending.accepted) {
						call.progress?.();
					}
				} else {
					this._streamingToolDisplaySchedulers.deleteAndDispose(toolCallId);
					this._streamingToolCalls.delete(toolCallId);
				}
				call.ready.complete(pending.accepted && current && !call.completed);
			}
			pending.calls.clear();
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
	}

	private _holdClientToolCall(toolName: string, toolCallId: string, agentId?: string, replacement = this._pendingClientToolReplacement): ICopilotHeldClientToolCall | undefined {
		if (!replacement || replacement.accepted !== undefined || !replacement.toolNames.has(toolName) || this._activeToolCalls.has(toolCallId)) {
			return undefined;
		}
		let call = replacement.calls.get(toolCallId);
		if (!call) {
			call = { ready: new DeferredPromise<boolean>(), abortToken: this._abortToken, turn: this._currentTurn.value };
			replacement.calls.set(toolCallId, call);
		}
		call.agentId ??= agentId;
		return call;
	}

	private _waitForClientToolReplacement(toolName: string, toolCallId: string, replacement = this._pendingClientToolReplacement): Promise<boolean> | undefined {
		if (replacement?.accepted !== false) {
			replacement = this._pendingClientToolReplacement ?? replacement;
		}
		if (!replacement || !replacement.toolNames.has(toolName) || this._activeToolCalls.has(toolCallId)) {
			return undefined;
		}
		if (replacement.accepted !== undefined) {
			return replacement.accepted ? undefined : Promise.resolve(false);
		}
		const call = this._holdClientToolCall(toolName, toolCallId, undefined, replacement)!;
		return this._waitForHeldClientToolCall(call);
	}

	private async _waitForHeldClientToolCall(call: ICopilotHeldClientToolCall): Promise<boolean> {
		const accepted = await raceCancellation(call.ready.p, call.abortToken, false);
		return accepted && this._isHeldClientToolCallCurrent(call);
	}

	private _isHeldClientToolCallCurrent(call: ICopilotHeldClientToolCall): boolean {
		return !this._store.isDisposed && !call.abortToken.isCancellationRequested
			&& (call.turn === this._currentTurn.value || call.agentId !== undefined);
	}

	private _cancelHeldClientToolCalls(includeSubagents = true): void {
		for (const call of this._pendingClientToolReplacement?.calls.values() ?? []) {
			if (!includeSubagents && call.agentId !== undefined) {
				continue;
			}
			call.completed = true;
			call.start = undefined;
			call.progress = undefined;
			call.ready.complete(false);
		}
	}

	get requiresRestartAfterWorkingDirectoryChange(): boolean {
		return this._requiresRestartAfterWorkingDirectoryChange;
	}

	get requiresRestartAfterModelChange(): boolean {
		return this._requiresRestartAfterModelChange;
	}

	markModelChangeRequiresRestart(): void {
		this._requiresRestartAfterModelChange = true;
	}

	get requiresRestartAfterTelemetryRevocation(): boolean {
		return this._requiresRestartAfterTelemetryRevocation;
	}

	markTelemetryRevocationRequiresRestart(): void {
		this._requiresRestartAfterTelemetryRevocation = true;
	}

	/** Set when this session couldn't confirm that an extension whose workspace trust was revoked stopped. */
	get requiresRestartAfterProjectExtensionRevocation(): boolean {
		return this._requiresRestartAfterProjectExtensionRevocation;
	}

	markProjectExtensionRevocationRequiresRestart(): void {
		this._requiresRestartAfterProjectExtensionRevocation = true;
	}

	get requiresMcpLaunchConfigurationRefresh(): boolean {
		this._markMcpLaunchConfigurationDirty();
		return this._mcpLaunchConfigurationDirty;
	}

	/**
	 * Set when a control-plane RPC timed out. Timing out abandons the await but
	 * cannot cancel the in-flight SDK request, so the model/agent/history state
	 * this session believes it applied may not match the SDK's. The next send
	 * discards and resumes the SDK session so a late-settling request lands on a
	 * session nothing is using rather than mutating live state.
	 */
	get requiresControlPlaneResync(): boolean {
		return this._controlPlaneDesynchronized;
	}

	get appliedDisabledRootMcpServers(): readonly string[] {
		return this._launchPlan.disabledRootMcpServers ?? [];
	}

	/**
	 * Secondary roots granted when this live SDK session was created or resumed.
	 * The primary process root is immutable and therefore excluded.
	 */
	get appliedAdditionalDirectories(): readonly URI[] {
		return this._appliedAdditionalDirectories;
	}

	/** Whether this chat was launched workspace-less (its recorded per-chat decision). */
	get workspaceless(): boolean {
		return this._launchPlan.workspaceless === true;
	}

	/** How this chat's surface scopes its runtime, so a runtime that replaces it keeps the same scope. */
	get surface(): CopilotChatSurface {
		return {
			...(this._launchPlan.hasScopedEditSurface ? { hasScopedEditSurface: true } : {}),
			...(this._launchPlan.isInlineChatSurface ? { isInlineChatSurface: true } : {}),
		};
	}

	/** The folder a workspace-less chat was launched in: the scratch folder the host allocated for it. */
	get workspacelessFolder(): URI | undefined {
		return this._launchPlan.workspaceless ? this._launchPlan.workingDirectory : undefined;
	}

	/** The worktree the host created as this session's working directory, with the repository whose trust it inherits. */
	get createdWorktree(): ICopilotCreatedWorktree | undefined {
		const { workingDirectory, worktreeRepository } = this._launchPlan;
		return workingDirectory && worktreeRepository ? { worktree: workingDirectory, repository: worktreeRepository } : undefined;
	}

	get customizationDirectory(): URI | undefined {
		return this._customizationDirectory;
	}

	/**
	 * Creates SDK {@link Tool} objects for the client-provided tools in the
	 * applied snapshot. The handler parks a request in
	 * {@link _pendingClientToolCalls} and waits for the client to dispatch
	 * `session/toolCallComplete`.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private _createClientSdkTools(toolSearchActive: boolean, hostToolNames?: ReadonlySet<string>, withheldToolNames?: ReadonlySet<string>): Tool<any>[] {
		const result = this._buildClientSdkTools(this._appliedSnapshot.tools, toolSearchActive, hostToolNames, withheldToolNames);
		this._toolSearchActive = toolSearchActive;
		this._applyClientSdkTools(result);
		return result.tools;
	}

	private _cancelPendingPlaywrightPermission(toolCallId: string, metadata: { readonly managedApprovalRequired: boolean }): void {
		const guard = this._sandbox.playwright;
		guard.markBlocked(toolCallId);
		const tracked = this._activeToolCalls.get(toolCallId);
		const parentToolCallId = tracked?.parentToolCallId ?? this._parentToolCallIdForSubagentEvent({ agentId: this._permissionRequestAgentIds.get(toolCallId) });
		this._emitAction({
			type: ActionType.ChatToolCallConfirmed,
			turnId: tracked?.turnId ?? this._turnId,
			toolCallId,
			approved: false,
			reason: ToolCallCancellationReason.Denied,
			reasonMessage: guard.blockedResult.textResultForLlm,
		}, parentToolCallId);
		this._pendingPermissions.respond(toolCallId, {
			kind: 'decision',
			result: guard.blockedPermissionDecision(metadata.managedApprovalRequired),
			source: 'host_policy',
		});
		this._deletePendingEditContent(toolCallId);
	}

	/**
	 * Cancels Playwright confirmations that have not been approved yet. Calls already
	 * dispatched to a client keep awaiting their real result: the client cannot stop
	 * a running snippet, so reporting that nothing ran would be false.
	 */
	private _cancelPendingPlaywrightCalls(): void {
		if (!this._sandbox.playwright.shouldCancelPending()) {
			return;
		}
		for (const [toolCallId, metadata] of [...this._pendingPermissions.entries()]) {
			if (metadata.isPlaywrightClientTool) {
				this._cancelPendingPlaywrightPermission(toolCallId, metadata);
			}
		}
	}

	private _buildClientSdkTools(definitions: readonly ToolDefinition[], toolSearchActive: boolean, hostToolNames?: ReadonlySet<string>, withheldToolNames?: ReadonlySet<string>, replacement?: ICopilotClientToolReplacement) {
		const reservedHostToolNames = hostToolNames ?? new Set(this._getServerToolDefinitions().map(tool => tool.name));
		const mcpRoutingProxies = new Map<string, IMcpRoutingProxy>();
		const proxyTools = toolSearchActive ? this._createMcpRoutingProxyTools(mcpRoutingProxies) : [];
		// The host runs tool search itself; clients still forward theirs for older hosts.
		const isForwardedToolSearch = (tool: ToolDefinition) => tool.name === CLIENT_TOOL_SEARCH_REFERENCE_NAME && readAgentToolOrigin(tool) !== 'mcpApp';
		const sessionTools = definitions.filter(tool =>
			!isForwardedToolSearch(tool) && !reservedHostToolNames.has(tool.name) && !this._isClientToolShadowedByRuntime(tool) && !isWithheldClientTool(tool, withheldToolNames) && !mcpRoutingProxies.has(tool.name) && !(toolSearchActive && tool.name === RUNTIME_TOOL_SEARCH_TOOL_NAME));
		const clientToolNames = new Set(sessionTools.map(tool => tool.name));
		let playwrightSandboxed: boolean | undefined;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const sdkTools = sessionTools.map((def): Tool<any> => {
			const defer: 'auto' | 'never' | undefined = toolSearchActive
				? (readAgentToolOrigin(def) !== 'mcpApp' && NON_DEFERRED_CLIENT_TOOL_NAMES.has(def.name) ? 'never' : 'auto')
				: undefined;
			const sdkPolicy = getClientToolSdkPolicy(def);
			const playwright = this._sandbox.playwright.projectTool(def, defer);
			if (playwright) {
				playwrightSandboxed = playwright.sandboxed;
				if (playwright.tool) {
					// The host answers this call itself. Do not assign it to a workbench client.
					clientToolNames.delete(def.name);
					return playwright.tool;
				}
			}
			return {
				name: def.name,
				description: def.description ?? '',
				parameters: def.inputSchema ?? { type: 'object' as const, properties: {} },
				defer,
				...sdkPolicy,
				handler: this._guarded(async (_args: Record<string, unknown>, invocation) => {
					const { toolCallId } = invocation;
					try {
						const pending = this._waitForClientToolReplacement(invocation.toolName, toolCallId, replacement ?? this._pendingClientToolReplacement);
						if (pending && !await pending) {
							return this._pendingClientToolCalls.hasBufferedResult(toolCallId)
								? this._pendingClientToolCalls.register(toolCallId)
								: this._toolSearchFailure('Tool call cancelled: client tool replacement was not applied');
						}
						this._surfaceUnobservedClientToolStart(invocation);
						if (this._sandbox.playwright.blocksCall(def.name, toolCallId)) {
							return this._sandbox.playwright.blockedResult;
						}
						this._releaseClientToolReadyForHandler(toolCallId);
						return await this._pendingClientToolCalls.register(toolCallId);
					} catch (error) {
						this._logService.error(error, `[Copilot:${this.sessionId}] Failed in client tool handler: tool=${def.name}, toolCallId=${toolCallId}`);
						throw error;
					}
				}, this._toolSearchFailure('Tool call cancelled: session is aborting'), 'client-tool'),
			};
		});
		sdkTools.push(...proxyTools);
		return { tools: sdkTools, clientToolNames, mcpRoutingProxies, playwrightSandboxed };
	}

	private _applyClientSdkTools(result: ReturnType<CopilotAgentSession['_buildClientSdkTools']>): void {
		this._clientToolNames = result.clientToolNames;
		this._sandbox.playwright.applyRegistration(result.playwrightSandboxed);
		this._mcpRoutingProxies.clear();
		for (const [name, proxy] of result.mcpRoutingProxies) {
			this._mcpRoutingProxies.set(name, proxy);
		}
		const state = this._stateManager.getSessionState(this.launchOwner.toString());
		const chat = this._chatChannelUri.toString();
		const routingServers = [...this._mcpRoutingProxies.values()].map(proxy => proxy.server.serverName).sort();
		if (!equals([...readMcpRoutingServers(state, chat)].sort(), routingServers)) {
			this._emitLaunchAction({
				type: ActionType.SessionMetaChanged,
				_meta: withMcpRoutingServers(state?._meta, chat, routingServers),
			});
		}
	}

	/** Whether a client tool is withheld because the runtime owns its name: an MCP App tool always, otherwise while the runtime has, or may have, its own. */
	private _isClientToolShadowedByRuntime(tool: ToolDefinition): boolean {
		return RUNTIME_OWNED_TOOL_NAMES.has(tool.name)
			&& (!isRuntimeOwnedFallbackTool(tool) || this._runtimeOwnedToolPresence.get(tool.name) !== false);
	}

	/** Whether any of the tools could take a runtime-owned name whose runtime tool is not known yet. */
	private _hasUncheckedRuntimeOwnedTool(tools: readonly ToolDefinition[]): boolean {
		return tools.some(tool => isRuntimeOwnedFallbackTool(tool) && !this._runtimeOwnedToolPresence.has(tool.name));
	}

	/** Once the runtime has initialized its tools, records whether it has its own under each runtime-owned name not known yet. */
	private _readRuntimeOwnedTools(): Promise<void> {
		if (!this._runtimeToolsInitialized || [...RUNTIME_OWNED_TOOL_NAMES].every(name => this._runtimeOwnedToolPresence.has(name))) {
			return Promise.resolve();
		}
		if (!this._runtimeOwnedToolRead) {
			const wrapper = this._wrapper;
			const read: Promise<void> = wrapper.session.rpc.tools.getCurrentMetadata().then(({ tools }) => {
				if (this._store.isDisposed || this._wrapper !== wrapper) {
					return;
				}
				for (const name of RUNTIME_OWNED_TOOL_NAMES) {
					if (!this._runtimeOwnedToolPresence.has(name)) {
						this._runtimeOwnedToolPresence.set(name, !!tools?.some(tool => tool.name === name));
					}
				}
			}).finally(() => {
				if (this._runtimeOwnedToolRead === read) {
					this._runtimeOwnedToolRead = undefined;
				}
			});
			this._runtimeOwnedToolRead = read;
		}
		return this._runtimeOwnedToolRead;
	}

	/**
	 * Whether an applied client tool under a runtime-owned name still awaits the read of the runtime's tools, or, the
	 * runtime having none, is not offered yet, such as after the replacement that offered it failed.
	 */
	private _hasRuntimeOwnedToolWork(): boolean {
		return this._hasUncheckedRuntimeOwnedTool(this._appliedSnapshot.tools) || this._unofferedRuntimeOwnedFallbacks().length > 0;
	}

	/** The applied client tools under a runtime-owned name that the runtime does not have, but that are not offered yet. */
	private _unofferedRuntimeOwnedFallbacks(): string[] {
		const configuration = this._clientToolConfiguration;
		return configuration ? this._appliedSnapshot.tools
			.filter(tool => isRuntimeOwnedFallbackTool(tool) && this._runtimeOwnedToolPresence.get(tool.name) === false && !this._clientToolNames.has(tool.name)
				// Never offered for another reason, so a replacement would not offer it either.
				&& !configuration.hostToolNames.has(tool.name) && !isWithheldClientTool(tool, configuration.withheldToolNames))
			.map(tool => tool.name) : [];
	}

	/**
	 * Once the runtime has initialized its tools, forwards the applied client tools under a runtime-owned name that
	 * the runtime does not have. A failed replacement is retried by the next check.
	 */
	private _checkRuntimeOwnedTools(): void {
		if (this._runtimeOwnedToolCheck || !this._runtimeToolsInitialized || !this._clientToolConfiguration || !this._hasRuntimeOwnedToolWork()) {
			return;
		}
		const check: Promise<void> = this._doCheckRuntimeOwnedTools().catch(error => {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to offer client tools the runtime does not have: ${getErrorMessage(error)}`);
		}).finally(() => {
			if (this._runtimeOwnedToolCheck === check) {
				this._runtimeOwnedToolCheck = undefined;
			}
		});
		this._runtimeOwnedToolCheck = check;
	}

	private async _doCheckRuntimeOwnedTools(): Promise<void> {
		const wrapper = this._wrapper;
		await this._readRuntimeOwnedTools();
		const offered = this._unofferedRuntimeOwnedFallbacks();
		if (!offered.length || this._store.isDisposed || this._wrapper !== wrapper) {
			return;
		}
		this._logService.info(`[Copilot:${this.sessionId}] The runtime has no tool named ${offered.join(', ')}; offering the client's`);
		await this._replaceClientTools(undefined, this._lifetimeCts.token);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private _createMcpRoutingProxyTools(proxies: Map<string, IMcpRoutingProxy>): Tool<any>[] {
		if (!this._mcpToolRoutingEnabled) {
			return [];
		}
		const tools: Tool<Record<string, never>>[] = [];
		for (const serverName of new Set([...this._configuredMcpRoutingServers.keys(), ...this._sdkMcpRoutingServers.keys(), ...this._copilotConnectorServers.keys()])) {
			const server = this._mcpRoutingServer(serverName)!;
			const cached = this._configuredMcpRoutingServers.has(serverName) && !this._copilotConnectorServers.has(serverName) ? this._mcpToolRoutingCache.get(server) : undefined;
			const name = getMcpRoutingProxyName(server);
			const displayName = server.displayName ?? server.serverName;
			proxies.set(name, { server });
			tools.push({
				name,
				description: getMcpRoutingProxyDescription(displayName, cached?.tools ?? []).slice(0, MCP_ROUTING_PROXY_DESCRIPTION_MAX_LENGTH),
				parameters: { type: 'object', properties: {}, additionalProperties: false },
				defer: 'auto',
				handler: async (_args, invocation) => {
					const correlation = createCopilotFailureCorrelation(this._ownerSessionUri, this._chatChannelUri, this._turnId, this.sessionId, this._currentTurn.value?.clientContext);
					const connector = this._copilotConnectorServers.get(server.serverName);
					const cancelled = this._toolSearchFailure('Tool call cancelled: session is aborting');
					let category: McpRoutingFailureCategory = 'activationFailed';
					const result = await this._guarded(async (): Promise<ToolResultObject> => {
						this._surfaceUnobservedClientToolStart(invocation);
						try {
							await this._activateMcpRoutingServer(server.serverName);
							category = 'toolDiscoveryFailed';
							const liveTools = await this._refreshMcpToolRoutingCache(server.serverName);
							const liveToolNames = JSON.stringify(liveTools.map(tool => tool.name));
							// Once a server's tools are searchable, tool search stops offering this proxy, so repeated calls on
							// one connection mean the tools never reached the session, e.g. a configured tool filter excludes them.
							const calls = (this._mcpRoutingConnectionCalls.get(server.serverName) ?? 0) + 1;
							this._mcpRoutingConnectionCalls.set(server.serverName, calls);
							if (calls > MCP_ROUTING_MAX_CALLS_PER_CONNECTION) {
								category = 'retryLimit';
								this._logService.warn(`[Copilot:${this.sessionId}] MCP routing proxy for '${server.serverName}' was called ${calls} times on one connection; its tools never became available, so its configured tool filter may exclude them`);
								return this._toolSearchFailure(`The ${displayName} MCP server is connected and lists these tools: ${liveToolNames}, but they are still not available in this session, so searching again will not find them. The server's configuration likely restricts which tools are exposed, for example a "tools" allowlist naming tools the server no longer offers. Do not search for or call this server's tools again; tell the user to check its MCP configuration.`);
							}
							return {
								resultType: 'success',
								textResultForLlm: `The ${displayName} MCP server is connected. Search tools again to use one of its current tools: ${liveToolNames}`,
							};
						} catch (error) {
							if (error instanceof McpRoutingActivationError) {
								category = error.category;
							} else if (category === 'activationFailed' && isCancellationError(error)) {
								category = 'activationCancelled';
							}
							const message = getErrorMessage(error);
							this._logService.error(error, `[Copilot:${this.sessionId}] Failed to activate cached MCP routing entry for '${server.serverName}'`);
							return this._toolSearchFailure(message);
						}
					}, cancelled, 'mcp-routing')();
					if (result.resultType === 'failure') {
						reportCopilotMcpRoutingFailure(this._telemetryService, {
							...correlation,
							toolCallId: invocation.toolCallId,
							category: result === cancelled ? 'cancelled' : category,
						}, connector);
					}
					return result;
				},
			});
		}
		return tools;
	}

	private async _activateMcpRoutingServer(serverName: string): Promise<void> {
		const existing = this._mcpRoutingActivations.get(serverName);
		if (existing) {
			return existing.promise;
		}
		const cancellation = new CancellationTokenSource(this._abortToken);
		const activation = this._doActivateMcpRoutingServer(serverName, cancellation.token);
		this._mcpRoutingActivations.set(serverName, { promise: activation, cancellation });
		try {
			await activation;
		} finally {
			this._mcpRoutingActivations.delete(serverName);
			// waitForState only releases its cancellation listener when the token is cancelled.
			cancellation.dispose(true);
		}
	}

	private async _doActivateMcpRoutingServer(serverName: string, token: CancellationToken): Promise<void> {
		await raceCancellationError(this._refreshMcpServersFromRpc(), token);
		if (!this._mcpRoutingServer(serverName) || this._getDesiredMcpServerEnablementByName([serverName]).get(serverName) === false) {
			throw new McpRoutingActivationError('serverUnavailable', `MCP server '${serverName}' is no longer available for routing.`);
		}
		const state = this._mcpCustomizations.stateForServer(serverName);
		const authentication = this._adoptPendingMcpAuthentication(serverName);
		if (authentication) {
			await raceCancellationError(authentication, token);
		} else if (state?.kind !== McpServerStatus.Starting && state?.kind !== McpServerStatus.Ready
			&& !(state?.kind === McpServerStatus.AuthRequired && this._copilotConnectorServers.has(serverName))) {
			await this._startMcpServer(serverName, token);
		}
		await raceCancellationError(this._refreshMcpServersFromRpc(), token);
		const runtimeState = this._mcpCustomizations.runtimeStates.map(() => this._mcpCustomizations.stateForServer(serverName));
		const activationError = (state: McpServerState | undefined) => state?.kind === McpServerStatus.Error
			? new McpRoutingActivationError('serverError', state.error.message)
			: !state || state.kind === McpServerStatus.Stopped
				? new McpRoutingActivationError('serverStopped', `MCP server '${serverName}' stopped before its tools became available.`)
				: undefined;
		const settledState = await waitForState(
			runtimeState,
			state => state?.kind === McpServerStatus.Ready || (state?.kind === McpServerStatus.AuthRequired && this._copilotConnectorServers.has(serverName)),
			activationError,
			token,
		);
		if (settledState?.kind !== McpServerStatus.AuthRequired) {
			return;
		}
		// Connector status can report a missing session-account scope without an SDK auth callback.
		// Handle it once; credential rebind cancels this activation and reconciliation runs after the turn.
		await raceCancellationError(this._adoptPendingMcpAuthentication(serverName) ?? this._handleMcpAuthRequest({
			requestId: generateUuid(),
			serverName,
			serverUrl: settledState.resource.resource,
			reason: 'upscope',
			wwwAuthenticateParams: { scope: settledState.requiredScopes?.join(' ') ?? copilotConnectorsScope },
		}).then(() => undefined), token);
		await raceCancellationError(this._refreshMcpServersFromRpc(), token);
		await waitForState(runtimeState, state => state?.kind === McpServerStatus.Ready, activationError, token);
	}

	private _isToolSearchActive(): boolean {
		return this._toolSearchActive;
	}

	private get _abortToken(): CancellationToken {
		return this._abortCts.value?.token ?? CancellationToken.Cancelled;
	}

	private _beginAbort(): void {
		if (this._abortToken.isCancellationRequested) {
			return;
		}
		this._abortCts.value?.cancel();
		for (const pending of this._pendingSubagentToolCompletions.values()) {
			pending.complete(undefined);
		}
		this._pendingSubagentToolCompletions.clear();
		this._subagentProgressSequencer = new SequencerByKey<string>();
		this._cancelAllPendingInteractions();
	}

	private _resetAbortToken(): void {
		this._abortCts.value = new CancellationTokenSource();
	}

	/**
	 * Guards SDK callbacks against aborts: the synchronous pre-check avoids the `shortcutEvent` macrotask for already-cancelled tokens, while the race releases callbacks that park after the abort sweep.
	 * The post-race check catches handler completions that win the cancellation macrotask because promise continuations run as microtasks.
	 * `getToken` defaults to the current turn's abort token.
	 */
	private _guarded<A extends unknown[], R>(handler: (...args: A) => Promise<R>, cancelled: R, label: string, getToken: (...args: A) => CancellationToken = () => this._abortToken): (...args: A) => Promise<R> {
		return async (...args) => {
			const token = getToken(...args);
			if (token.isCancellationRequested) {
				await this._abortBarrier?.p;
				this._logService.info(`[Copilot:${this.sessionId}] Discarding ${label} callback received while aborting`);
				return cancelled;
			}
			const result = await raceCancellation(handler(...args), token, cancelled);
			if (token.isCancellationRequested) {
				await this._abortBarrier?.p;
				this._logService.info(`[Copilot:${this.sessionId}] Discarding ${label} callback result after abort`);
				return cancelled;
			}
			return result;
		};
	}

	private _toToolSearchCandidates(availableTools: readonly CurrentToolMetadata[] | undefined): readonly IToolSearchCandidate[] {
		return (availableTools ?? [])
			.filter(tool => tool.deferLoading && this._isMcpRoutingProxyNeeded(tool.name, availableTools))
			.map(tool => ({
				name: tool.name,
				description: tool.description ?? '',
			}));
	}

	private _emitPendingImageReady(tracked: ICopilotActiveToolCall): void {
		const ready = tracked.pendingImageReady;
		if (ready) {
			tracked.pendingImageReady = undefined;
			this._emitAction({ ...ready, _meta: toToolCallMeta(tracked.meta ?? {}) }, tracked.parentToolCallId);
		}
	}

	private _toolSearchFailure(message: string): ToolResultObject {
		return { textResultForLlm: message, resultType: 'failure', error: message, toolReferences: [] };
	}

	private _createToolSearchTool(): Tool<CopilotToolSearchArgs> {
		return createCopilotToolSearchTool(this._guarded(async (args, invocation) => {
			try {
				return await this._searchTools(args, this._toToolSearchCandidates(invocation.availableTools));
			} catch (error) {
				this._logService.error(error, `[Copilot:${this.sessionId}] Failed in tool-search handler: toolCallId=${invocation.toolCallId}`);
				return this._toolSearchFailure(getErrorMessage(error));
			}
		}, this._toolSearchFailure('Tool call cancelled: session is aborting'), 'tool-search'));
	}

	private async _searchTools(args: CopilotToolSearchArgs, deferredTools: readonly IToolSearchCandidate[]): Promise<ToolResultObject> {
		const query = isString(args.query) ? args.query.trim() : '';
		if (!query) {
			return this._toolSearchFailure('Error: query parameter is required');
		}
		const mcpUsage = this._currentTurn.value?.mcpUsage;
		const candidates = deferredTools.filter(tool => !this._clientToolNames.has(tool.name) || this._resolveClientToolOwner(tool.name, true) !== undefined);
		const clientToolsUnavailable = candidates.length < deferredTools.length;
		const { toolNames, strategy } = await this._toolSearchService.search(query, candidates, this._currentGitHubToken, this._abortToken);
		this._logService.info(`[Copilot:${this.sessionId}] tool search: strategy=${strategy}, candidates=${candidates.length}/${deferredTools.length} -> [${toolNames.join(', ')}]`);
		mcpUsage?.recordSearch(toolNames.some(name => this._mcpRoutingProxies.has(name)));
		return { textResultForLlm: describeToolSearchResult(toolNames, candidates, clientToolsUnavailable), resultType: 'success', toolReferences: [...toolNames] };
	}

	private _isMcpRoutingProxyNeeded(toolName: string, availableTools: readonly CurrentToolMetadata[] | undefined): boolean {
		const proxy = this._mcpRoutingProxies.get(toolName);
		if (!proxy) {
			return true;
		}
		const serverName = proxy.server.serverName;
		const enabled = this._mcpConfiguredEnablement.get(serverName) ?? this._mcpCustomizations.enabledForServer(serverName);
		return enabled !== false
			&& this._getDesiredMcpServerEnablementByName([serverName]).get(serverName) !== false
			&& !availableTools?.some(tool => tool.mcpServerName === serverName);
	}

	/** Builds routing hints without projecting SDK-owned user servers into the session configuration. */
	private _initializeMcpRoutingServers(): void {
		const servers = this._getConfiguredMcpRoutingServers();
		this._configuredMcpRoutingServers.clear();
		for (const [name, server] of servers) {
			this._configuredMcpRoutingServers.set(name, server);
		}
	}

	private _getConfiguredMcpRoutingServers(): Map<string, ICopilotMcpRoutingServer> {
		const servers = new Map<string, ICopilotMcpRoutingServer>();
		const disabled = new Set([
			...this._launchPlan.disabledRootMcpServers ?? [],
			...this._appliedSnapshot.plugins.flatMap(plugin => plugin.disabledMcpServers ?? []),
		]);
		for (const [serverName, configuration] of Object.entries({ ...this._userMcpServers, ...this._appliedSnapshot.mcpServers })) {
			if (!disabled.has(serverName)) {
				servers.set(serverName, { serverName, configuration });
			}
		}
		for (const plugin of this._appliedSnapshot.plugins) {
			for (const server of plugin.mcpServers) {
				if (!disabled.has(server.name) && (isMcpServerExplicitlyProjected(server) || !servers.has(server.name))) {
					servers.set(server.name, { serverName: server.name, configuration: server.configuration });
				}
			}
		}
		return servers;
	}

	private async _refreshMcpToolRoutingCache(serverName: string): Promise<readonly { readonly name: string; readonly description?: string }[]> {
		if (!this._mcpToolRoutingEnabled) {
			return [];
		}
		const server = this._mcpRoutingServer(serverName);
		if (!server) {
			throw new Error(`MCP server '${serverName}' is not configured for this session.`);
		}
		const result = await this._wrapper.session.rpc.mcp.listTools({ serverName });
		const tools = result.tools.map(tool => ({ name: tool.name, ...(tool.description ? { description: tool.description } : {}) }));
		// Connector tools belong to the session account, not the shared configured-server cache.
		if (this._configuredMcpRoutingServers.get(serverName) === server && !this._copilotConnectorServers.has(serverName)) {
			this._mcpToolRoutingCache.store(server, tools);
		}
		return tools;
	}

	private _mcpRoutingServer(serverName: string): ICopilotMcpRoutingServer | undefined {
		const connector = this._copilotConnectorServers.get(serverName);
		return connector ? {
			serverName,
			displayName: localize('copilot.mcpRouting.connector', "{0} (Connector)", connector.displayName),
			configuration: { connectorName: connector.connectorName },
		} : this._configuredMcpRoutingServers.get(serverName) ?? this._sdkMcpRoutingServers.get(serverName);
	}

	private _refreshReadyMcpToolRoutingCaches(): void {
		for (const { serverName } of this._mcpCustomizations.readyChannels()) {
			void this._refreshMcpToolRoutingCache(serverName).catch(error => {
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh MCP tool routing metadata for '${serverName}'`, error);
			});
		}
	}

	private _getServerToolDefinitions(): readonly IAgentServerToolDefinition[] {
		return (this._serverToolHost?.getDefinitionsForSession(this.launchOwner.toString()) ?? [])
			.filter(def => !this._launchPlan.isEphemeral || def.enabledForEphemeralSessions);
	}

	/**
	 * Builds SDK tool handlers for the agent host's server tools. Each handler
	 * executes the tool against this session's state via the
	 * {@link IAgentServerToolHost} and returns its textual result. Returns an
	 * empty list when no server-tool host is wired (e.g. test / standalone
	 * construction).
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private _createServerSdkTools(toolSearchActive = this._isToolSearchActive()): Tool<any>[] {
		const host = this._serverToolHost;
		if (!host) {
			return [];
		}
		return this._getServerToolDefinitions().map(def => ({
			name: def.name,
			description: def.description ?? '',
			...getServerSdkToolLoading(def, toolSearchActive),
			handler: async (args: Record<string, unknown>, invocation: ToolInvocation): Promise<ToolResultObject> => {
				const skipped = this._skippedServerToolResults.get(invocation.toolCallId);
				if (skipped !== undefined) {
					this._skippedServerToolResults.delete(invocation.toolCallId);
					return { textResultForLlm: skipped, resultType: 'success' };
				}
				try {
					const toolCall = this._activeToolCalls.get(invocation.toolCallId);
					if (def.topLevelChatOnly && (!toolCall || toolCall.parentToolCallId || this._unroutableSubagentToolCallIds.has(invocation.toolCallId))) {
						throw new Error('This tool can only be called from a top-level chat with a known root tool-call origin.');
					}
					const text = host.executeTool(this._chatChannelUri.toString(), def.name, args, invocation.toolCallId);
					return { textResultForLlm: await text, resultType: 'success' };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					this._logService.error(error, `[Copilot:${this.sessionId}] Failed in server tool handler: tool=${def.name}`);
					return { textResultForLlm: message, resultType: 'failure', error: message };
				}
			},
		}));
	}

	/**
	 * Resolves a pending client tool call. If the SDK handler has not yet
	 * registered for `toolCallId`, the result is buffered so the handler
	 * resolves immediately once it does.
	 */
	handleClientToolCallComplete(toolCallId: string, result: ToolCallResult) {
		this._approvedDuplicablePermissionSignatures.delete(toolCallId);
		const turn = this._currentTurn.value;
		if (!result.success && (this._cancelMcpAuthenticationForToolCall(toolCallId)
			|| turn?.cancelledMcpAuthToolCalls.has(toolCallId)
			|| (result.error?.code === 'cancelled' && this._activeToolCalls.get(toolCallId)?.contributor?.kind === ToolCallContributorKind.MCP))) {
			turn?.cancelledMcpAuthToolCalls.add(toolCallId);
			this.respondToPermissionRequest(toolCallId, false, { decisionSource: 'host_policy' });
			turn?.mcpUsage?.recordToolComplete(toolCallId, result);
			this._activeToolCalls.delete(toolCallId);
			return;
		}
		const textContent = result.content
			?.filter(c => c.type === ToolResultContentType.Text)
			.map(c => c.text)
			.join('\n') ?? '';

		const binaryResults = result.content
			?.filter(c => c.type === ToolResultContentType.EmbeddedResource)
			.map(c => ({ data: c.data, mimeType: c.contentType, type: (/^image(\/|$)/.test(c.contentType) ? 'image' : 'resource') as 'image' | 'resource' }));
		const textResultForLlm = textContent.trim() ? textContent : getEmptyToolResultText(binaryResults);

		if (result.success) {
			this._pendingClientToolCalls.respondOrBuffer(toolCallId, {
				textResultForLlm,
				resultType: 'success',
				binaryResultsForLlm: binaryResults?.length ? binaryResults : undefined,
			});
		} else {
			this._pendingClientToolCalls.respondOrBuffer(toolCallId, {
				textResultForLlm: textContent.trim() ? textContent : result.error?.message || 'Tool call failed',
				resultType: 'failure',
				error: result.error?.message,
				binaryResultsForLlm: binaryResults?.length ? binaryResults : undefined,
			});
		}

		// Still pending permission, so this call may have errored while getting permission.
		// Go ahead and allow the call which will immediately see the buffered value.
		if (this._pendingPermissions.getMetadata(toolCallId)?.managedApprovalRequired !== true) {
			this.respondToPermissionRequest(toolCallId, true, { decisionSource: 'host_policy' });
		}
	}

	private _cancelMcpAuthenticationForToolCall(toolCallId: string): boolean {
		let cancelled = false;
		for (const [requestId, pending] of this._pendingMcpAuthRequests.entries()) {
			const toolCallIndex = pending.toolCalls.findIndex(toolCall => toolCall.toolCallId === toolCallId);
			if (toolCallIndex === -1) {
				continue;
			}
			pending.toolCalls.splice(toolCallIndex, 1);
			cancelled = true;
			if (pending.toolCalls.length === 0) {
				this._pendingMcpAuthRequests.respond(requestId, { kind: 'cancelled' });
			}
		}
		return cancelled;
	}

	/**
	 * Creates (or resumes) the SDK session via the injected launcher and
	 * wires up all event listeners. Must be called exactly once after
	 * construction before using the session.
	 */
	async initializeSession(token = CancellationToken.None): Promise<void> {
		this._assertScopedGitHubCredential();
		await this._customizationEnablementService.initializeSession(this.launchOwner.toString());
		await this._refreshUserMcpServers();
		if (this._mcpToolRoutingEnabled) {
			this._initializeMcpRoutingServers();
		}
		if (this._store.isDisposed) {
			throw new CancellationError();
		}
		this._register(this._customizationEnablementService.onDidChange(event => {
			if (!event.sessions.includes(this.launchOwner.toString())) {
				return;
			}
			this._markMcpLaunchConfigurationDirty();
			this._reconcileMcpSkillEnablement();
			this._reconcileMcpServerEnablement().catch(error => this._logService.error(error, `[Copilot:${this.sessionId}] Failed to reconcile MCP enablement after customizations changed`));
		}));
		this._subscribeToPermissionConfigChanges();
		await this._initializeSdkWrapper(token);

		// Advertise the agent host's server tools for this session so clients
		// see them as server-provided. Execution happens in-process via the SDK
		// tool handlers built in `_createServerSdkTools`.
		this._serverToolHost?.advertise(this._storageUri.toString());
	}

	/**
	 * Re-launches the underlying SDK session if telemetry was revoked after
	 * {@link initializeSession} finished its launch loop (e.g. while
	 * `beforeRegistration` or `refreshConnectors` was running).
	 */
	async revalidateTelemetryBeforeRegistration(): Promise<void> {
		while (!this._store.isDisposed && this._requiresRestartAfterTelemetryRevocation) {
			await this._relaunchSdkWrapperForTelemetryRevocation();
		}
	}

	private async _initializeSdkWrapper(token = CancellationToken.None): Promise<void> {
		while (true) {
			this._requiresRestartAfterTelemetryRevocation = false;
			this._runtimeMutation = undefined;
			this._mcpRestartStates.clear();
			this._runtimeOwnedToolPresence.clear();
			this._runtimeToolsInitialized = false;
			// Work for the previous runtime must not hold up this one's.
			this._runtimeOwnedToolRead = undefined;
			this._runtimeOwnedToolCheck = undefined;
			const launchCancellation = new CancellationTokenSource(this._lifetimeCts.token);
			const cancellation = token.onCancellationRequested(() => launchCancellation.cancel());
			let wrapper: CopilotSessionWrapper;
			let launchConnectorReconcile: Promise<ICopilotConnectorServers | undefined> | undefined;
			try {
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				await this._sandbox.prepare();
				if (launchCancellation.token.isCancellationRequested) {
					throw new CancellationError();
				}
				wrapper = await this._sessionLauncher.launch(this._launchPlan, this._createRuntimeAdapter(launchCancellation.token, reconcile => {
					launchConnectorReconcile = reconcile;
				}));
			} finally {
				cancellation.dispose();
				launchCancellation.dispose();
			}
			if (this._store.isDisposed) {
				wrapper.dispose();
				throw new CancellationError();
			}
			if (this._requiresRestartAfterTelemetryRevocation) {
				await wrapper.disconnect().catch(() => { /* best-effort teardown */ });
				wrapper.dispose();
				if (this._store.isDisposed) {
					throw new CancellationError();
				}
				continue;
			}
			this._wrapperDisposables.clear();
			// A runtime replacement interrupts any in-flight root compaction;
			// its pending owner and attempt stamps belong to the old runtime and
			// would only cause spurious ambiguity quarantines on the new one.
			this._pendingRootCompactionOwners.length = 0;
			this._rootCompactionOwnerStarts = 0;
			this._rootCompactionOwnerCompletions = 0;
			this._currentCompactionAttemptByOwner.clear();
			this._wrapper = this._wrapperDisposables.add(wrapper);
			void this._mcpServerLogs.refresh();
			this._adoptLaunchPermissionMode(wrapper);
			this._appliedAssistedApprovalInstructions = '';
			this._assistedApprovalRepositoryContext = undefined;
			this._mcpAwaitingOAuthReconnect.clear();
			this._lastAppliedAgent = this._launchPlan.kind === 'create' ? this._launchPlan.resolvedAgentName ?? null : undefined;
			this._registeredByokConfig = wrapper.launchByokConfig;
			// The launcher leaves a registered source's model unselected when its provider can't be registered, and a
			// resumed session restores the runtime's journaled selection, which may predate the source's withdrawal or
			// be on the launcher's placeholder for an unavailable source. Either way the model is selected again before
			// the next turn.
			const launchModel = this._requestedModel?.id;
			this._requestedModelDeselected = !!launchModel && isModelSourceModelId(launchModel) && (this._launchPlan.kind === 'resume' || !registersModelSourceModel(wrapper.launchByokConfig, launchModel));
			// The launcher omits reasoning summaries for the same models. A resumed session on a model source's model
			// may have journaled `none` from a model it can no longer select, so its next model change sets the default.
			this._reasoningSummaryOmitted = omitsReasoningSummary(launchModel, wrapper.launchByokConfig)
				|| (this._launchPlan.kind === 'resume' && !!launchModel && isModelSourceModelId(launchModel));
			this._reportLocalModelSelection(this._launchPlan.kind === 'create' ? this._launchPlan.model?.id : this._launchPlan.fallback.model?.id);
			this._canvasExtensions = undefined;
			this._ignoredRestoredCanvasInstanceIds.clear();
			if (this._launchPlan.kind === 'resume') {
				for (const canvas of wrapper.session.openCanvases) {
					if (!this._canvasByInstanceId.has(canvas.instanceId)) {
						this._ignoredRestoredCanvasInstanceIds.add(canvas.instanceId);
					}
				}
			}
			if (!wrapper.canvasRuntimeEnabled) {
				this._canvasByInstanceId.clear();
			}
			const samplingInterest = await wrapper.session.rpc.eventLog.registerInterest({ eventType: 'sampling.requested' });
			if (this._store.isDisposed) {
				throw new CancellationError();
			}
			wrapper.setBeforeDisconnect(async () => {
				await Promise.allSettled(this._pendingOutputCaptures);
				try {
					await this._awaitControlPlaneRpc('rpc.eventLog.releaseInterest', wrapper.session.rpc.eventLog.releaseInterest({ handle: samplingInterest.handle }));
				} catch (error) {
					this._logService.error(error, `[Copilot:${this.sessionId}] Failed to release sampling event interest`);
				}
			});
			this._launchMcpRestartObserver = undefined;
			for (const event of this._unattachedMcpRestarts.splice(0)) {
				void reportCopilotRuntimeRestart(this._telemetryService, event, () => this.getCompletedTurnHistory());
			}
			this._subscribeToEvents(this._wrapperDisposables);
			this._subscribeToSdkEvents(this._wrapperDisposables);
			this._attachNextActionPrediction(wrapper);
			this._onDidAttachWrapper?.();
			this._readCommittedAutoTier(wrapper);
			this._subscribeForMemoInvalidation(this._wrapperDisposables);
			this._subscribeForInstructionsCollectedTelemetry(this._wrapperDisposables);
			await this._nextActionPredictionSync;
			this._appliedImageGenerationEnabled = wrapper.launchImageGenerationEnabled;
			this._appliedImageGenerationWatermark = wrapper.launchImageGenerationWatermark;
			await this._syncImageGeneration();
			await this._declareHostPolicyPermissionHandler(wrapper);
			const permissionMode = wrapper.session.permissionModeResult?.mode ?? this._launchPermissionMode;
			if (permissionMode === undefined || permissionMode === 'assisted') {
				await (this._assistedApprovalRepositoryContext ??= this._applyAssistedApprovalRepositoryContext(wrapper));
			}
			await this._syncAssistedApprovalInstructions();
			this.refreshModelConfiguration();
			await this._sandbox.updateDiagnostics();
			await this._waitForCanvasExtensions(wrapper);
			await this._reconcileCanvasHandoff(wrapper);
			await this._syncShellInitScript();
			this._promptCacheState = this._promptCache.read(this.resourceUri);
			if (this._launchPlan.kind === 'resume') {
				await this._refreshSessionUsageMetrics();
				if (this._store.isDisposed) {
					throw new CancellationError();
				}
				// Warm the persisted-event reconstruction so canonical subagent names are known before the next turn labels agent reads.
				this._getMappedEvents().catch(() => { /* surfaced to whichever caller reads the messages */ });
			}
			if (!this._requiresRestartAfterTelemetryRevocation) {
				this._adoptLaunchConnectorReconcile(wrapper, launchConnectorReconcile);
				return;
			}
			await this._disconnectAndClearWrapper();
		}
	}

	private async _relaunchSdkWrapperForTelemetryRevocation(): Promise<void> {
		const agent = this._lastAppliedAgent;
		void reportCopilotRuntimeRestart(this._telemetryService, {
			...createCopilotFailureCorrelation(this.resourceUri, this._chatChannelUri, this._turnId, this.sessionId, this.currentTurnClientContext),
			kind: 'sdkSession', cause: 'telemetryRevoked', firstTurn: !this.hasCompletedTurn, phase: 'idle',
		}, () => this.getCompletedTurnHistory());
		await this._disconnectAndClearWrapper();
		if (this._store.isDisposed) {
			throw new CancellationError();
		}
		await this._initializeSdkWrapper();
		if (agent !== undefined) {
			await this.setAgent(agent ?? undefined);
		}
	}

	private async _disconnectAndClearWrapper(): Promise<void> {
		const wrapper = this._wrapper;
		if (wrapper) {
			await wrapper.disconnect().catch(() => { /* best-effort teardown */ });
		}
		this._wrapperDisposables.clear();
		// The runtime is gone; pending root compaction owners and attempt
		// stamps from it would only cause spurious ambiguity quarantines.
		this._pendingRootCompactionOwners.length = 0;
		this._rootCompactionOwnerStarts = 0;
		this._rootCompactionOwnerCompletions = 0;
		this._currentCompactionAttemptByOwner.clear();
		this._lastAppliedShellInitScripts = undefined;
		this._registeredShellInitScriptPath = undefined;
	}

	/** Synchronizes the host-owned catalog title without rewriting an unchanged runtime name. */
	async synchronizeTitle(title: string): Promise<void> {
		const name = Array.from(title.trim()).slice(0, 100).join('');
		if (name && !this._store.isDisposed) {
			const wrapper = this._wrapper;
			const current = await raceTimeout(wrapper.session.rpc.name.get(), this._controlPlaneRpcTimeoutMs);
			if (!current) {
				throw new Error('Mission Control title synchronization timed out');
			}
			if (this._store.isDisposed || this._wrapper !== wrapper) {
				throw new CancellationError();
			}
			if (current.name === name) {
				return;
			}
			const completed = await raceTimeout(wrapper.session.rpc.name.set({ name }).then(() => true), this._controlPlaneRpcTimeoutMs);
			if (!completed) {
				throw new Error('Mission Control title synchronization timed out');
			}
		}
	}

	/** Refreshes inventory observers after registration without changing projected canvas membership. */
	publishCanvases(): void {
		if (this._wrapper.canvasRuntimeEnabled && this._canvasPhase === 'live') {
			this._publishCanvasProjectionStates();
			this._publishCanvases();
		}
	}

	republishCanvasProjection(published: readonly string[] | undefined): void {
		if (!this._wrapper.canvasRuntimeEnabled || this._canvasPhase !== 'live' || this._pendingCanvasHandoff) {
			return;
		}
		this._publishCanvasProjectionStates();
		const resources = [...this._canvasByInstanceId.values()].map(projection => projection.resource.toString());
		const current = published ?? [];
		if (resources.length !== current.length || resources.some((resource, index) => resource !== current[index])) {
			this._publishCanvases();
		}
	}

	/**
	 * Lists the canvases once the runtime's extensions have settled, waiting at most `timeoutMs` for them, and then lists
	 * the canvases registered so far. Nothing asks a draft that has not started to list its canvases again, so an
	 * unsettled snapshot, which an extension that never finishes starting would cause, would leave its caller with none.
	 */
	async listSettledCanvases(timeoutMs: number): Promise<AgentCanvasDefinitionSnapshot> {
		const deadline = Date.now() + timeoutMs;
		while (true) {
			const changed = Event.toPromise(Event.any(Event.signal(this._wrapper.onExtensionsLoaded), Event.signal(this._wrapper.onCanvasRegistryChanged), this._onDidAddExtensionConsentGate.event));
			try {
				const remaining = deadline - Date.now();
				const snapshot = await this.listCanvases({ includeStarting: remaining <= 0 });
				if (snapshot !== undefined || this._store.isDisposed) {
					return snapshot;
				}
				await raceTimeout(changed, Math.max(0, deadline - Date.now()));
			} finally {
				changed.cancel();
			}
		}
	}

	/**
	 * Lists the canvases the runtime registered. While an extension is starting, other than one waiting for consent, the
	 * snapshot is unsettled, `undefined`, unless `includeStarting` asks for the canvases registered so far.
	 */
	async listCanvases(options?: { readonly includeStarting?: boolean }): Promise<AgentCanvasDefinitionSnapshot> {
		if (!this._wrapper.canvasRuntimeEnabled) {
			throw new Error('Canvases are disabled for this session.');
		}
		const generation = this._canvasRegistryGeneration;
		const [result, extensions] = await Promise.all([
			this._awaitControlPlaneRpc('rpc.canvas.list', this._wrapper.session.rpc.canvas.list()),
			this._awaitControlPlaneRpc('rpc.extensions.list', this._wrapper.session.rpc.extensions.list()),
		]);
		if (generation !== this._canvasRegistryGeneration) {
			this.publishCanvases();
			return undefined;
		}
		// An extension waiting for the user's consent stays starting until a turn or a canvas open shows the request, so it does not hold the listing.
		const starting = extensions.extensions.some(extension => extension.status === 'starting' && !this.hasPendingExtensionConsent(extension.id));
		if (starting && !options?.includeStarting) {
			this._markCanvasRegistryUnsettled();
			return undefined;
		}
		if (!starting) {
			this._publishSettledCanvasRegistry();
		}
		const extensionSources = new Map(extensions.extensions.map(extension => [extension.id, this._canvasExtensionSource(extension.source)]));
		const definitions = await Promise.all(result.canvases.map(async canvas => {
			const icon = await this._readCanvasIcon(canvas.icon, canvas.extensionId);
			return {
				canvasId: canvas.canvasId,
				extensionId: canvas.extensionId,
				extensionSource: extensionSources.get(canvas.extensionId) ?? 'unknown',
				...(canvas.extensionName ? { extensionName: canvas.extensionName } : {}),
				displayName: canvas.displayName,
				description: canvas.description,
				...(icon ? { icon } : {}),
				requiresInput: this._canvasRequiresInput(canvas.inputSchema),
				actionCount: canvas.actions?.length ?? 0,
			};
		}));
		// Extensions that reloaded, or a runtime handed off, while the icons were read make the listing stale.
		if (generation !== this._canvasRegistryGeneration) {
			this.publishCanvases();
			return undefined;
		}
		return definitions;
	}

	/**
	 * The process id the runtime reports for one of this session's running or starting
	 * extensions, or `undefined` when the runtime is not initialized, was replaced, or
	 * the session was disposed while the lookup was in flight.
	 */
	async getExtensionProcessId(extensionId: string): Promise<number | undefined> {
		const wrapper = this._wrapper;
		if (!wrapper || this._store.isDisposed) {
			return undefined;
		}
		const { extensions } = await this._awaitControlPlaneRpc('rpc.extensions.list', wrapper.session.rpc.extensions.list());
		if (this._store.isDisposed || this._wrapper !== wrapper) {
			return undefined;
		}
		const extension = extensions.find(candidate => candidate.id === extensionId);
		return extension?.status === 'running' || extension?.status === 'starting' ? extension.pid : undefined;
	}

	async listExtensions(): Promise<readonly IAgentExtensionInfo[]> {
		const { extensions } = await this._listRuntimeExtensions(this._wrapper);
		return extensions.map(({ id, name, source, status, resource }) => ({ id, name, source, status, ...(resource ? { resource } : {}) }));
	}

	private async _listRuntimeExtensions(wrapper: CopilotSessionWrapper): Promise<ICopilotRuntimeExtensionInventory> {
		const result = await this._awaitControlPlaneRpc('rpc.extensions.list', wrapper.session.rpc.extensions.list());
		if (!result || !Array.isArray(result.extensions)) {
			throw new Error('Copilot returned an invalid live extension inventory.');
		}
		let complete = true;
		const extensions = result.extensions.flatMap((extension, index): ICopilotRuntimeExtension[] => {
			if (!extension || typeof extension !== 'object'
				|| typeof extension.id !== 'string' || !extension.id
				|| typeof extension.name !== 'string' || !extension.name
				|| typeof extension.source !== 'string'
				|| typeof extension.status !== 'string') {
				this._logService.warn(`[Copilot:${this.sessionId}] Ignoring invalid live extension inventory entry at index ${index}`);
				complete = false;
				return [];
			}
			const source = this._canvasExtensionSource(extension.source);
			if (source === 'session') {
				return [];
			}
			if (source === 'unknown') {
				this._logService.warn(`[Copilot:${this.sessionId}] Ignoring live extension inventory entry with unsupported source '${extension.source}'`);
				complete = false;
				return [];
			}
			const status = this._extensionStatus(extension.status);
			if (status === 'unknown') {
				this._logService.warn(`[Copilot:${this.sessionId}] Live extension inventory entry '${extension.id}' has unsupported status '${extension.status}'`);
				complete = false;
			}
			let resource: URI | undefined;
			if (source === 'project' && extension.modulePath !== undefined) {
				if (typeof extension.modulePath === 'string' && isAbsolute(extension.modulePath)) {
					resource = URI.file(extension.modulePath);
				} else {
					this._logService.warn(`[Copilot:${this.sessionId}] Ignoring invalid module path for live extension inventory entry at index ${index}`);
				}
			}
			return [{
				id: extension.id,
				name: extension.name,
				source,
				status,
				...(resource ? { resource } : {}),
				...(typeof extension.pid === 'number' ? { pid: extension.pid } : {}),
			}];
		});
		return { extensions, complete };
	}

	/**
	 * Opens a canvas a client asked for. When the canvas's extension waits for the user's consent to load, returns
	 * `consentRequired` while the open continues, and the client calls again with the user's answer.
	 */
	async openCanvas(request: IAgentCanvasOpenRequest, answer?: AgentCanvasOpenAnswer): Promise<AgentCanvasOpenResult> {
		if (!this._wrapper.canvasRuntimeEnabled) {
			throw new Error('Canvases are disabled for this session.');
		}
		if (answer?.kind === 'consent') {
			// An answer only continues the open it was shown for; it never starts another.
			const shownFor = this._canvasConsentOpens.get(canvasConsentOpenKey(answer.consentId, request.instanceId));
			if (!shownFor) {
				throw createCanvasConsentExpiredError();
			}
			this._answerExtensionConsent(answer.consentId, answer.optionId);
			return this._awaitCanvasOpen(shownFor);
		}
		// A client open of a canvas the chat is restoring waits for that restore, which reopens it with its input, instead of opening it again.
		const projected = this._canvasByInstanceId.get(request.instanceId);
		const restore = projected && projected.canvas.canvasId === request.canvasId && (!request.extensionId || projected.canvas.extensionId === request.extensionId)
			? this._canvasRestores.get(request.instanceId)
			: undefined;
		const operation: ICanvasOpenOperation = {
			request, outcome: new DeferredPromise(), ready: this._syncPermissionModeBeforeCanvasOpen(), stopwatch: StopWatch.create(), consentShownBefore: this._extensionConsentShownCount(request.extensionId),
			// Read before the open starts, alongside the permission mode sync, so it tells whether the open starts the extension.
			extensionRead: this._readCanvasOpenExtension(this._wrapper, request.extensionId),
			restore: restore !== undefined,
		};
		// A client that stops waiting, for example while it asks for consent, must not leave the failure unhandled.
		operation.outcome.p.catch(() => undefined);
		this._canvasOpens.add(operation);
		void (restore ?? this._runCanvasOpen(operation)).then(result => {
			this._reportUserCanvasOpen(operation, result.kind === 'failed' ? result.failure : result.kind === 'consentDenied' ? 'consentDenied' : 'opened');
			operation.outcome.complete(result);
		}, error => {
			this._reportUserCanvasOpen(operation, this._store.isDisposed || isCancellationError(error) ? 'cancelled' : 'error');
			operation.outcome.error(error);
		}).finally(() => this._canvasOpens.delete(operation));
		return this._awaitCanvasOpen(operation);
	}

	/**
	 * Applies a permission mode changed while the chat was idle, which decides whether the open's extension asks for consent.
	 * Bounded like other control-plane requests; only the user's consent decision, which comes after it, is not.
	 */
	private async _syncPermissionModeBeforeCanvasOpen(): Promise<void> {
		if (this.hasActiveTurn || this._configurationService.getChatConfigValues(this._configTarget()) === undefined) {
			return;
		}
		await this._awaitControlPlaneRpc('permission mode sync before rpc.canvas.open', this.syncPermissionMode('canvas-open'));
	}

	/** Shows the client consent the open waits for, or waits for the open, bounded like other control-plane requests while nobody is asked. */
	private async _awaitCanvasOpen(operation: ICanvasOpenOperation): Promise<AgentCanvasOpenResult> {
		await operation.ready;
		const extension = await operation.extensionRead;
		while (true) {
			const gate = [...this._extensionConsentGates.values()].find(candidate => !candidate.decision.isSettled && this._canvasOpenWaitsFor(operation.request, extension, candidate));
			if (gate) {
				const unattended = this._unattendedExtensionConsent();
				if (!unattended) {
					gate.presentedToClient = true;
					this._onDidShowExtensionConsent.fire();
					operation.consentShown = true;
					this._noteExtensionConsentShown(gate.consent.extensionName);
					this._canvasConsentOpens.set(canvasConsentOpenKey(gate.consent.id, operation.request.instanceId), operation);
					return { kind: 'consentRequired', consent: gate.consent };
				}
				this._decideExtensionConsent(gate, unattended);
				continue;
			}
			const added = Event.toPromise(this._onDidAddExtensionConsentGate.event);
			try {
				const next = Promise.race([
					operation.outcome.p.then(result => ({ result })),
					added.then(() => ({ result: undefined })),
				]);
				// A restore bounds its own wait, and timing out does not desynchronize the session.
				const settled = operation.restore ? await next : await raceTimeout(next, this._controlPlaneRpcTimeoutMs);
				if (!settled) {
					// The open is still in flight and may still change runtime state; the client sees it time out.
					this._reportUserCanvasOpen(operation, 'timeout');
					this._controlPlaneDesynchronized = true;
					const error = new Error(`[Copilot:${this.sessionId}] rpc.canvas.open timed out after ${this._controlPlaneRpcTimeoutMs}ms`);
					this._logService.error(error, `[Copilot:${this.sessionId}] Control-plane RPC timed out: rpc.canvas.open`);
					throw error;
				}
				if (settled.result) {
					return settled.result;
				}
			} finally {
				added.cancel();
			}
		}
	}

	private _canvasOpenDependsOn(request: IAgentCanvasOpenRequest, gate: IExtensionConsentGate): boolean {
		return !request.extensionId || request.extensionId === gate.consent.extensionName;
	}

	/**
	 * Whether an open waits for a consent request, so the client must be asked it. An open that starts its extension waits
	 * for any: the runtime does not finish starting an extension while another one waits for consent.
	 */
	private _canvasOpenWaitsFor(request: IAgentCanvasOpenRequest, extension: CanvasOpenExtension | undefined, gate: IExtensionConsentGate): boolean {
		return this._canvasOpenDependsOn(request, gate) || extension?.status !== 'running';
	}

	/**
	 * Waits, before an open starts its extension, until no other extension waits for consent. The runtime would not finish
	 * starting the open's extension until then, and fails the start when the person takes long to answer.
	 */
	private async _awaitOtherExtensionConsents(operation: ICanvasOpenOperation): Promise<void> {
		if (operation.extension?.status === 'running') {
			return;
		}
		while (true) {
			const pending = [...this._extensionConsentGates.values()].filter(gate => !gate.decision.isSettled && !this._canvasOpenDependsOn(operation.request, gate));
			if (!pending.length) {
				return;
			}
			await raceCancellationError(Promise.race(pending.map(gate => gate.decision.p)), this._lifetimeCts.token);
		}
	}

	private async _runCanvasOpen(operation: ICanvasOpenOperation): Promise<AgentCanvasOpenResult> {
		const { request } = operation;
		if (this._deferredCanvasCloseInstanceIds.has(request.instanceId)) {
			await this._deferredCanvasCloseFlush;
		}
		const wrapper = this._wrapper;
		if (!wrapper.canvasRuntimeEnabled) {
			throw new Error('Canvases are disabled for this session.');
		}
		const wasIgnored = this._ignoredRestoredCanvasInstanceIds.has(request.instanceId);
		// An open of a canvas this chat lists reopens that lifetime, which may wait for consent.
		const projected = this._canvasByInstanceId.get(request.instanceId);
		let latestEvent: SessionEventPayload<'session.canvas.opened' | 'session.canvas.closed' | 'session.canvas.unavailable'> | undefined;
		const listener = wasIgnored ? wrapper.onEvent(event => {
			if (!event.agentId
				&& (event.type === 'session.canvas.opened' || event.type === 'session.canvas.closed' || event.type === 'session.canvas.unavailable')
				&& event.data.instanceId === request.instanceId) {
				latestEvent = event;
			}
		}) : undefined;
		try {
			// A failed permission mode sync fails the open before it starts, never as a consent denial.
			await operation.ready;
			operation.extension = await operation.extensionRead;
			await this._awaitOtherExtensionConsents(operation);
			const current = this._canvasByInstanceId.get(request.instanceId);
			// A lifetime closed meanwhile stays closed.
			if (projected && (!current || !isEqual(current.resource, projected.resource))) {
				return { kind: 'failed', failure: 'dismissed' };
			}
			// The runtime coalesces concurrent opens of an instance with the first one's input, so a reopen keeps the lifetime's input.
			const sameCanvas = current && current.canvas.canvasId === request.canvasId && (!request.extensionId || current.canvas.extensionId === request.extensionId);
			let canvas: Awaited<ReturnType<CopilotSession['rpc']['canvas']['open']>>;
			try {
				canvas = await wrapper.session.rpc.canvas.open(sameCanvas && current.input !== undefined ? { ...request, input: current.input } : request);
			} catch (error) {
				const denied = operation.denied ?? this._extensionConsentDenialFor(request.extensionId);
				if (denied) {
					this._logService.info(`[Copilot:${this.sessionId}] Canvas did not open because its extension was not allowed to load: extension=${denied.consent.extensionName}, retryable=${denied.retryable}`);
					return { kind: 'consentDenied', ...denied };
				}
				const failure = getCanvasOpenFailure(error);
				if (failure) {
					this._logService.info(`[Copilot:${this.sessionId}] Canvas did not open: failure=${failure}, extension=${request.extensionId ?? '<any>'}, error=${getErrorMessage(error)}`);
					return { kind: 'failed', failure };
				}
				throw error;
			}
			this._deferredCanvasCloseInstanceIds.delete(request.instanceId);
			this._settledDeferredCanvasCloseInstanceIds.delete(request.instanceId);
			if (!wasIgnored || this._wrapper !== wrapper || this._store.isDisposed || this._canvasPhase !== 'live'
				|| this._canvasByInstanceId.has(request.instanceId)) {
				return { kind: 'opened' };
			}
			this._ignoredRestoredCanvasInstanceIds.delete(request.instanceId);
			// Events observed during the request supersede its snapshot, even while restoration suppression hides them.
			if (!latestEvent || latestEvent.type === 'session.canvas.opened') {
				this._projectOpenedCanvas(latestEvent?.data ?? canvas);
			}
			return { kind: 'opened' };
		} finally {
			listener?.dispose();
		}
	}

	private _readCanvasIcon(path: string | undefined, extensionId: string): Promise<string | undefined> {
		if (!path) {
			return Promise.resolve(undefined);
		}
		if (this._readCanvasIconOverride) {
			return this._readCanvasIconOverride(path, extensionId);
		}
		this._canvasIconLoader ??= new CopilotCanvasIconLoader(this._logService);
		return this._canvasIconLoader.load(path, extensionId);
	}

	/**
	 * The extension a canvas open targets, as the runtime lists it just before the open, or `undefined` when it cannot tell in
	 * time. Read for each open: the runtime announces no status change when an extension starts on first use.
	 */
	private async _readCanvasOpenExtension(wrapper: CopilotSessionWrapper, extensionId: string | undefined): Promise<CanvasOpenExtension | undefined> {
		if (!extensionId) {
			return undefined;
		}
		try {
			const result = await raceTimeout(wrapper.session.rpc.extensions.list(), CANVAS_OPEN_EXTENSION_READ_TIMEOUT_MS);
			return result?.extensions.find(extension => extension.id === extensionId);
		} catch {
			return undefined;
		}
	}

	/** Reports how a canvas open the user asked for ended, as the client saw it, once. */
	private _reportUserCanvasOpen(operation: ICanvasOpenOperation, outcome: CanvasHostOpenOutcome): void {
		if (operation.reported) {
			return;
		}
		operation.reported = true;
		this._reportCanvasHostOpen('user', operation.extension, operation.stopwatch, outcome, operation.consentShown === true || this._extensionConsentShownCount(operation.request.extensionId) > operation.consentShownBefore);
	}

	private _noteExtensionConsentShown(extensionName: string): void {
		this._extensionConsentShownCounts.set(extensionName, (this._extensionConsentShownCounts.get(extensionName) ?? 0) + 1);
	}

	/** How many consent requests people were shown for `extensionId`, or for any extension when an open names none. */
	private _extensionConsentShownCount(extensionId: string | undefined): number {
		if (extensionId) {
			return this._extensionConsentShownCounts.get(extensionId) ?? 0;
		}
		let count = 0;
		for (const shown of this._extensionConsentShownCounts.values()) {
			count += shown;
		}
		return count;
	}

	private _reportCanvasHostOpen(trigger: ICanvasHostOpenEvent['trigger'], extension: CanvasOpenExtension | undefined, stopwatch: StopWatch, outcome: CanvasHostOpenOutcome, askedForConsent: boolean): void {
		this._telemetryReporter.canvasHostOpen({
			schemaVersion: 1,
			trigger,
			extensionStatus: !extension ? 'unknown' : extension.status === 'dormant' || extension.status === 'running' ? extension.status : 'other',
			extensionSource: extension ? this._canvasExtensionSource(extension.source) : 'unknown',
			outcome,
			askedForConsent,
			durationMs: stopwatch.elapsed(),
		});
	}

	/** How this runtime declined `extensionId`; without an ID, the only extension it declined. */
	private _extensionConsentDenialFor(extensionId: string | undefined): IExtensionConsentDenialResult | undefined {
		const denial = extensionId ? this._extensionConsentDenials.get(extensionId) : this._extensionConsentDenials.size === 1 ? [...this._extensionConsentDenials.values()][0] : undefined;
		if (!denial) {
			return undefined;
		}
		const remembered = denial.consent.persistable && this._configurationService.getRootValue(platformRootSchema, AgentHostExtensionPermissionApprovalsConfigKey)?.[denial.identity] === 'deny';
		return { consent: denial.consent, retryable: !remembered };
	}

	/** Whether a canvas open for `extensionId` would show the client a consent request that is already waiting. */
	hasPendingExtensionConsent(extensionId: string | undefined): boolean {
		return [...this._extensionConsentGates.values()].some(gate => !gate.decision.isSettled && (!extensionId || gate.consent.extensionName === extensionId));
	}

	/** Whether this runtime declined `extensionId` (any extension when absent) in a way a new runtime can ask about again. */
	hasRetryableExtensionConsentDenial(extensionId: string | undefined): boolean {
		return extensionId
			? this._extensionConsentDenialFor(extensionId)?.retryable === true
			: [...this._extensionConsentDenials.keys()].some(name => this._extensionConsentDenialFor(name)?.retryable);
	}

	/** The consent request this runtime declined for `extensionId` in a way a new runtime can ask about again. */
	getRetryableExtensionConsentDenial(extensionId: string): IAgentExtensionConsentRequest | undefined {
		const denial = this._extensionConsentDenialFor(extensionId);
		return denial?.retryable ? denial.consent : undefined;
	}

	/**
	 * Whether this runtime asked again for the consent that `declined` describes, which a runtime that keeps an earlier
	 * decline does not do. Its other requests do not count: every extension asks to start before it asks for anything else.
	 */
	hasRequestedExtensionConsent(declined: IAgentExtensionConsentRequest): boolean {
		return this._extensionConsentRequested.has(extensionConsentKey(declined));
	}

	/** Asks for a new runtime at the next refresh, which forgets this runtime's extension consent denials so the user can be asked again. */
	requestExtensionConsentRetry(): void {
		this._requiresExtensionConsentRetry = true;
	}

	get requiresExtensionConsentRetry(): boolean {
		return this._requiresExtensionConsentRetry;
	}

	/** Releases this session's canvases and hands them over without sources, so a replacement runtime can keep their channels. */
	takeCanvasProjection(): ICopilotCanvasHandoff | undefined {
		const projections = [...this._canvasByInstanceId.values()].map(({ resource, canvas: { uri: _uri, ...canvas }, input, iconPath }) => ({
			resource,
			canvas,
			...(input !== undefined ? { input } : {}),
			...(iconPath !== undefined ? { iconPath } : {}),
		}));
		const pendingCloseInstanceIds = new Set(this._deferredCanvasCloseInstanceIds);
		this._releaseCanvasRegistrySnapshot();
		this._canvasPhase = 'released';
		this._canvasByInstanceId.clear();
		this._ignoredRestoredCanvasInstanceIds.clear();
		this._expectedCanvasClosedEvents.clear();
		this._deferredCanvasCloseInstanceIds.clear();
		this._settledDeferredCanvasCloseInstanceIds.clear();
		if (projections.length === 0 && pendingCloseInstanceIds.size === 0) {
			return undefined;
		}
		for (const projection of projections) {
			this._publishCanvasState(projection);
		}
		return { projections, pendingCloseInstanceIds };
	}

	/** Takes ownership of canvases handed to this session once its refresh keeps it, publishing membership changes made meanwhile. */
	adoptCanvasHandoff(handoff: ICopilotCanvasHandoff): boolean {
		if (this._store.isDisposed || this._pendingCanvasHandoff !== handoff) {
			return false;
		}
		for (const instanceId of handoff.pendingCloseInstanceIds ?? []) {
			this._canvasByInstanceId.delete(instanceId);
			this._ignoredRestoredCanvasInstanceIds.add(instanceId);
			if (!this._settledDeferredCanvasCloseInstanceIds.delete(instanceId)) {
				this._deferredCanvasCloseInstanceIds.add(instanceId);
			}
		}
		this._pendingCanvasHandoff = undefined;
		this._publishAuthoritativeCanvasRegistry();
		void this._flushDeferredCanvasCloses(this._wrapper);
		return true;
	}

	discardCanvasHandoff(handoff: ICopilotCanvasHandoff): boolean {
		if (this._store.isDisposed || this._pendingCanvasHandoff !== handoff) {
			return false;
		}
		this._pendingCanvasHandoff = undefined;
		for (const instanceId of new Set([
			...handoff.projections.map(projection => projection.canvas.instanceId),
			...(handoff.pendingCloseInstanceIds ?? []),
		])) {
			this._canvasByInstanceId.delete(instanceId);
			this._ignoredRestoredCanvasInstanceIds.add(instanceId);
			this._expectedCanvasClosedEvents.delete(instanceId);
			this._deferredCanvasCloseInstanceIds.add(instanceId);
			this._settledDeferredCanvasCloseInstanceIds.delete(instanceId);
		}
		this._publishAuthoritativeCanvasRegistry();
		void this._flushDeferredCanvasCloses(this._wrapper);
		return true;
	}

	/**
	 * Closes the canvas lifetime the request names if this chat still projects it;
	 * the runtime then notifies its provider. A request for a canvas that was since
	 * closed or reopened, or was never presented to clients, leaves canvases open.
	 */
	async closeCanvas(request: IAgentCanvasCloseRequest): Promise<void> {
		if (!this._wrapper.canvasRuntimeEnabled) {
			throw new Error('Canvases are disabled for this session.');
		}
		const projection = [...this._canvasByInstanceId.values()].find(candidate => isEqual(candidate.resource, request.resource));
		if (!projection) {
			return;
		}
		const key = projection.resource.toString();
		let closing = this._canvasCloses.get(key);
		if (!closing) {
			closing = this._closeProjectedCanvas(projection).finally(() => this._canvasCloses.delete(key));
			this._canvasCloses.set(key, closing);
		}
		await closing;
	}

	private async _closeProjectedCanvas(projection: ICopilotCanvasProjection): Promise<void> {
		const instanceId = projection.canvas.instanceId;
		await this._awaitControlPlaneRpc('rpc.canvas.close', this._wrapper.session.rpc.canvas.close({ instanceId }));
		// The runtime's closed event normally removes the projection first. If it has not
		// arrived yet, converge now and expect it, so it cannot remove a canvas projected
		// under the same instance ID before it arrives.
		const current = this._canvasByInstanceId.get(instanceId);
		if (current && isEqual(current.resource, projection.resource)) {
			this._canvasByInstanceId.delete(instanceId);
			this._expectedCanvasClosedEvents.set(instanceId, (this._expectedCanvasClosedEvents.get(instanceId) ?? 0) + 1);
			this._publishCanvases();
		}
	}

	/** Handles the runtime's closed event for an instance whose projection may belong to a later lifetime than the event. */
	private _handleCanvasClosed(wrapper: CopilotSessionWrapper, instanceId: string): void {
		if (this._settleDeferredCanvasClose(instanceId)) {
			const projection = this._canvasByInstanceId.get(instanceId);
			if (projection) {
				void this._removeCanvasUnlessOpen(wrapper, projection);
			}
			return;
		}
		const expected = this._expectedCanvasClosedEvents.get(instanceId);
		if (!expected) {
			if (this._canvasByInstanceId.delete(instanceId)) {
				this._publishCanvases();
			}
			return;
		}
		if (expected > 1) {
			this._expectedCanvasClosedEvents.set(instanceId, expected - 1);
		} else {
			this._expectedCanvasClosedEvents.delete(instanceId);
		}
		// The event may confirm a close this session already applied or end a canvas projected since.
		const projection = this._canvasByInstanceId.get(instanceId);
		if (projection) {
			void this._removeCanvasUnlessOpen(wrapper, projection);
		}
	}

	/** Removes a projection unless the runtime still reports its instance open. */
	private async _removeCanvasUnlessOpen(wrapper: CopilotSessionWrapper, projection: ICopilotCanvasProjection): Promise<void> {
		let openCanvases: CopilotSession['openCanvases'];
		try {
			({ openCanvases } = await this._awaitControlPlaneRpc('rpc.canvas.listOpen', wrapper.session.rpc.canvas.listOpen()));
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to confirm an open canvas after a closed event: ${getErrorMessage(error)}`);
			return;
		}
		const instanceId = projection.canvas.instanceId;
		const current = this._canvasByInstanceId.get(instanceId);
		if (this._store.isDisposed || !current || !isEqual(current.resource, projection.resource) || openCanvases.some(canvas => canvas.instanceId === instanceId)) {
			return;
		}
		this._canvasByInstanceId.delete(instanceId);
		this._publishCanvases();
	}

	private _canvasExtensionSource(source: string): AgentCanvasExtensionSource {
		switch (source) {
			case 'user': return 'user';
			case 'project': return 'project';
			case 'session': return 'session';
			case 'plugin': return 'plugin';
			default: return 'unknown';
		}
	}

	private _extensionStatus(status: string): AgentExtensionStatus {
		switch (status) {
			case 'running':
			case 'dormant':
			case 'disabled':
			case 'failed':
			case 'starting':
				return status;
			default:
				return 'unknown';
		}
	}

	private _canvasRequiresInput(inputSchema: JsonValue | undefined): boolean {
		if (inputSchema === null || typeof inputSchema !== 'object' || Array.isArray(inputSchema)) {
			return false;
		}
		const required = inputSchema['required'];
		return Array.isArray(required) && required.some(value => typeof value === 'string' && value.trim().length > 0);
	}

	private async _waitForCanvasExtensions(wrapper: CopilotSessionWrapper): Promise<void> {
		if (!wrapper.canvasRuntimeEnabled) {
			return;
		}
		const settled = new DeferredPromise<boolean>();
		const listener = wrapper.onExtensionsLoaded(() => settled.complete(true));
		const stopwatch = StopWatch.create();
		let outcome: ICanvasExtensionsReadyEvent['outcome'] = 'alreadySettled';
		try {
			const extensionsBeforeRequest = this._canvasExtensions;
			const extensions = await wrapper.session.rpc.extensions.list();
			// Preserve only events received during this request, not older snapshots.
			if (this._canvasExtensions === extensionsBeforeRequest) {
				this._canvasExtensions = extensions.extensions;
			}
			if (extensions.extensions.some(extension => extension.status === 'starting')) {
				// An extension waiting for the user's consent stays starting until a turn or a canvas open shows the request.
				const consentPending = Event.toPromise(this._onDidAddExtensionConsentGate.event);
				try {
					const ready = this._extensionConsentGates.size > 0 ? 'consentPending' : await raceTimeout(Promise.race([settled.p, consentPending.then(() => 'consentPending' as const)]), 10_000);
					outcome = ready === true ? 'settled' : ready === 'consentPending' ? 'consentPending' : 'timeout';
				} finally {
					consentPending.cancel();
				}
				if (outcome === 'timeout') {
					this._logService.warn(`[Copilot:${this.sessionId}] Canvas extensions did not settle before the readiness deadline`);
				}
			}
			if (this._store.isDisposed) {
				throw new CancellationError();
			}
			await wrapper.session.rpc.canvas.list();
			if (this._store.isDisposed) {
				throw new CancellationError();
			}
			this._markCanvasProjectionLive();
		} catch (error) {
			outcome = this._store.isDisposed || isCancellationError(error) ? 'cancelled' : 'error';
			throw error;
		} finally {
			listener.dispose();
			this._telemetryReporter.canvasExtensionsReady({
				schemaVersion: 1,
				launchKind: this._launchPlan.kind,
				outcome,
				durationMs: stopwatch.elapsed(),
				...(this._canvasExtensions ? {
					extensionCount: this._canvasExtensions.length,
					failedExtensionCount: this._canvasExtensions.filter(extension => extension.status === 'failed').length,
					dormantExtensionCount: this._canvasExtensions.filter(extension => extension.status === 'dormant').length,
				} : {}),
			});
		}
	}

	private _publishCanvases(): void {
		if (this._pendingCanvasHandoff) {
			return;
		}
		const canvases = [...this._canvasByInstanceId.values()];
		this._emitAction({
			type: ActionType.ChatCanvasesChanged,
			canvases: canvases.length > 0 ? canvases.map(canvas => ({ resource: canvas.resource.toString() })) : undefined,
		});
	}

	private _publishCanvasProjectionStates(): void {
		for (const projection of this._canvasByInstanceId.values()) {
			this._publishCanvasState(projection);
		}
	}

	private _invalidateCanvasRegistrySnapshot(): void {
		this._canvasRegistryGeneration++;
	}

	private _markCanvasRegistryUnsettled(): void {
		this._canvasRegistrySettlementPending = true;
	}

	private _releaseCanvasRegistrySnapshot(): void {
		this._invalidateCanvasRegistrySnapshot();
		this._canvasRegistrySettlementPending = false;
	}

	private _publishAuthoritativeCanvasRegistry(): void {
		this._canvasRegistrySettlementPending = false;
		this._publishCanvases();
	}

	private _publishSettledCanvasRegistry(): void {
		if (!this._canvasRegistrySettlementPending || this._canvasPhase !== 'live' || this._pendingCanvasHandoff) {
			return;
		}
		this._publishAuthoritativeCanvasRegistry();
	}

	/** Reconciles handed-over canvases with the instances the resumed runtime restored. */
	private async _reconcileCanvasHandoff(wrapper: CopilotSessionWrapper): Promise<void> {
		const handoff = this._pendingCanvasHandoff;
		const pendingCloseInstanceIds = handoff?.pendingCloseInstanceIds;
		if (!wrapper.canvasRuntimeEnabled || (!pendingCloseInstanceIds?.size && ![...this._canvasByInstanceId.values()].some(projection => projection.handedOver))) {
			return;
		}
		let openCanvases: CopilotSession['openCanvases'];
		try {
			({ openCanvases } = await this._awaitControlPlaneRpc('rpc.canvas.listOpen', wrapper.session.rpc.canvas.listOpen()));
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to reconcile handed-over canvases: ${getErrorMessage(error)}`);
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		const openByInstanceId = new Map(openCanvases.map(canvas => [canvas.instanceId, canvas]));
		try {
			await this._applyDeferredCanvasCloses(wrapper, openByInstanceId);
		} catch (error) {
			// Unapplied closes stay deferred and are retried after adoption; they must not fail the resume.
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to apply deferred canvas closes during reconciliation: ${getErrorMessage(error)}`);
		}
		if (this._store.isDisposed) {
			return;
		}
		// Canvases the runtime reported while the request was pending are no longer marked, so they keep that newer state.
		const missing: ICanvasProjectionEntry[] = [];
		for (const projection of [...this._canvasByInstanceId.values()]) {
			if (!projection.handedOver) {
				continue;
			}
			const instanceId = projection.canvas.instanceId;
			// Applying the closes settled those the runtime had open, or never restored; both stay closed.
			if (this._deferredCanvasCloseInstanceIds.has(instanceId) || this._settledDeferredCanvasCloseInstanceIds.has(instanceId)) {
				this._canvasByInstanceId.delete(instanceId);
				continue;
			}
			const open = openByInstanceId.get(instanceId);
			if (open) {
				this._projectOpenedCanvas(open);
			} else {
				missing.push(projection);
			}
		}
		if (missing.length > 0) {
			await this._reopenHandedOverCanvases(wrapper, missing);
		}
	}

	/**
	 * Keeps handed-over canvases the replacement runtime restored but has not rendered, and reopens them in the
	 * background. A lazily activated provider only rehydrates a restored instance when it is demanded, so the
	 * explicit open starts the provider; the runtime treats it as a reopen, which records no new first open.
	 * Canvases the runtime no longer declares are closed; the others stay unavailable until they reopen.
	 */
	private async _reopenHandedOverCanvases(wrapper: CopilotSessionWrapper, projections: readonly ICanvasProjectionEntry[]): Promise<void> {
		let declared: Awaited<ReturnType<CopilotSession['rpc']['canvas']['list']>>['canvases'] | undefined;
		try {
			({ canvases: declared } = await this._awaitControlPlaneRpc('rpc.canvas.list', wrapper.session.rpc.canvas.list()));
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to read declared canvases while reopening handed-over canvases: ${getErrorMessage(error)}`);
		}
		if (this._store.isDisposed) {
			return;
		}
		for (const projection of projections) {
			const { instanceId, extensionId, canvasId } = projection.canvas;
			const current = this._canvasByInstanceId.get(instanceId);
			if (!current || !this._isCurrentCanvasProjection(projection)) {
				continue;
			}
			if (declared && !declared.some(canvas => canvas.extensionId === extensionId && canvas.canvasId === canvasId)) {
				this._canvasByInstanceId.delete(instanceId);
				continue;
			}
			const { handedOver: _handedOver, ...unavailable } = current;
			this._canvasByInstanceId.set(instanceId, unavailable);
			if (declared) {
				const restore = this._reopenCanvas(wrapper, unavailable);
				this._canvasRestores.set(instanceId, restore);
				void restore.finally(() => {
					if (this._canvasRestores.get(instanceId) === restore) {
						this._canvasRestores.delete(instanceId);
					}
				});
			}
		}
	}

	/**
	 * Reopens a restored canvas without delaying the resume or the turn that triggered it. The wait is bounded but,
	 * unlike control-plane requests, a timeout does not desynchronize the session: the canvas stays unavailable,
	 * and a late reopen still arrives as an opened event. Resolves with the outcome a client open of the canvas reports.
	 */
	private async _reopenCanvas(wrapper: CopilotSessionWrapper, projection: ICopilotCanvasProjection): Promise<AgentCanvasOpenResult> {
		const { instanceId, extensionId, canvasId } = projection.canvas;
		const stopwatch = StopWatch.create();
		// A restored extension that starts may ask for consent, which a turn or a client that opens the canvas shows. An
		// extension that is not running yet also waits for any other extension's consent, as an open that starts it does.
		const consentShownBefore = this._extensionConsentShownCount(extensionId);
		const anyConsentShownBefore = this._extensionConsentShownCount(undefined);
		const extension = await this._readCanvasOpenExtension(wrapper, extensionId);
		const askedForConsent = () => this._extensionConsentShownCount(extensionId) > consentShownBefore
			|| (extension?.status !== 'running' && this._extensionConsentShownCount(undefined) > anyConsentShownBefore);
		// A close or a replaced runtime during the read supersedes the restore; opening now would bring the canvas back.
		if (this._store.isDisposed || this._wrapper !== wrapper || !this._isCurrentCanvasProjection(projection)) {
			return { kind: 'failed', failure: 'dismissed' };
		}
		let reopened: Awaited<ReturnType<CopilotSession['rpc']['canvas']['open']>> | undefined;
		// A runtime that just launched can list a canvas before its extension registers it, which a change reports. Other
		// extensions report changes too, so each change allows another attempt until one deadline. Time a person spends
		// answering a consent request the restore waits for does not count.
		const request: IAgentCanvasOpenRequest = { extensionId, canvasId, instanceId };
		const consentWait = { ms: 0 };
		const deadline = Date.now() + this._controlPlaneRpcTimeoutMs;
		while (true) {
			const registryChanged = Event.toPromise(Event.any(Event.signal(wrapper.onExtensionsLoaded), Event.signal(wrapper.onCanvasRegistryChanged)));
			try {
				reopened = await this._awaitRestoringCanvasOpen(wrapper.session.rpc.canvas.open({
					...request,
					...(projection.input !== undefined ? { input: projection.input } : {}),
				}), request, extension, consentWait);
				break;
			} catch (error) {
				const remaining = deadline + consentWait.ms - Date.now();
				if (getCanvasOpenFailure(error) === 'unavailable' && remaining > 0 && await raceTimeout(registryChanged.then(() => true), remaining)
					&& !this._store.isDisposed && this._wrapper === wrapper && this._isCurrentCanvasProjection(projection)) {
					continue;
				}
				const denied = this._store.isDisposed ? undefined : this._extensionConsentDenialFor(extensionId);
				this._reportCanvasHostOpen('restore', extension, stopwatch, this._store.isDisposed ? 'cancelled' : denied ? 'consentDenied' : getCanvasOpenFailure(error) ?? 'error', askedForConsent());
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to reopen a restored canvas: ${getErrorMessage(error)}`);
				return denied ? { kind: 'consentDenied', ...denied } : { kind: 'failed', failure: getCanvasOpenFailure(error) ?? 'unavailable' };
			} finally {
				registryChanged.cancel();
			}
		}
		this._reportCanvasHostOpen('restore', extension, stopwatch, reopened ? 'opened' : 'timeout', askedForConsent());
		if (!reopened) {
			this._logService.warn(`[Copilot:${this.sessionId}] Reopening a restored canvas did not finish within ${this._controlPlaneRpcTimeoutMs}ms`);
			return { kind: 'failed', failure: 'unavailable' };
		}
		// Events received during the request, such as a close, supersede its result. An opened event of the same lifetime
		// already projected the canvas, which counts as opened.
		const current = this._canvasByInstanceId.get(instanceId);
		if (this._store.isDisposed || this._wrapper !== wrapper || !current || !isEqual(current.resource, projection.resource)) {
			return { kind: 'failed', failure: 'dismissed' };
		}
		if (this._isCurrentCanvasProjection(projection)) {
			this._projectOpenedCanvas(reopened);
		}
		return { kind: 'opened' };
	}

	/**
	 * Waits for a restore's open, bounded like other control-plane requests while nobody is asked the consent it waits
	 * for. While a client or a turn shows that request, waits for the answer, then for a new bounded wait. Adds the time
	 * spent asking to `consentWait`. Resolves `undefined` when the bounded wait ends first.
	 */
	private async _awaitRestoringCanvasOpen<T>(open: Promise<T>, request: IAgentCanvasOpenRequest, extension: CanvasOpenExtension | undefined, consentWait: { ms: number }): Promise<T | undefined> {
		const settled = open.then(value => ({ value }));
		// An open that fails after the bounded wait ended is reported by nobody.
		settled.catch(() => undefined);
		while (true) {
			const shown = [...this._extensionConsentGates.values()].find(gate => !gate.decision.isSettled && (gate.presentedToClient || gate.confirmingInTurn) && this._canvasOpenWaitsFor(request, extension, gate));
			if (shown) {
				const stopwatch = StopWatch.create();
				const result = await Promise.race([settled, shown.decision.p.then(() => undefined)]);
				consentWait.ms += stopwatch.elapsed();
				if (result) {
					return result.value;
				}
				continue;
			}
			const showing = Event.toPromise(this._onDidShowExtensionConsent.event);
			try {
				const result = await raceTimeout(Promise.race([settled, showing.then(() => 'shown' as const)]), this._controlPlaneRpcTimeoutMs);
				if (result === undefined) {
					return undefined;
				}
				if (result !== 'shown') {
					return result.value;
				}
			} finally {
				showing.cancel();
			}
		}
	}

	private _flushDeferredCanvasCloses(wrapper: CopilotSessionWrapper): Promise<void> {
		const flush = this._doFlushDeferredCanvasCloses(wrapper);
		this._deferredCanvasCloseFlush = flush;
		return flush.finally(() => {
			if (this._deferredCanvasCloseFlush === flush) {
				this._deferredCanvasCloseFlush = undefined;
			}
		});
	}

	private async _doFlushDeferredCanvasCloses(wrapper: CopilotSessionWrapper): Promise<void> {
		if (this._deferredCanvasCloseInstanceIds.size === 0 || this._store.isDisposed) {
			return;
		}
		let openCanvases: CopilotSession['openCanvases'];
		try {
			({ openCanvases } = await this._awaitControlPlaneRpc('rpc.canvas.listOpen', wrapper.session.rpc.canvas.listOpen()));
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to reconcile deferred canvas closes: ${getErrorMessage(error)}`);
			return;
		}
		try {
			await this._applyDeferredCanvasCloses(wrapper, new Map(openCanvases.map(canvas => [canvas.instanceId, canvas])));
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to apply deferred canvas closes: ${getErrorMessage(error)}`);
		} finally {
			if (!this._pendingCanvasHandoff) {
				this._settledDeferredCanvasCloseInstanceIds.clear();
			}
		}
	}

	private async _applyDeferredCanvasCloses(wrapper: CopilotSessionWrapper, openByInstanceId: Map<string, CopilotSession['openCanvases'][number]>): Promise<void> {
		for (const instanceId of [...this._deferredCanvasCloseInstanceIds]) {
			if (!openByInstanceId.has(instanceId)) {
				this._settleDeferredCanvasClose(instanceId);
				continue;
			}
			await this._awaitControlPlaneRpc('rpc.canvas.close', wrapper.session.rpc.canvas.close({ instanceId }));
			openByInstanceId.delete(instanceId);
			if (this._settleDeferredCanvasClose(instanceId)) {
				this._expectedCanvasClosedEvents.set(instanceId, (this._expectedCanvasClosedEvents.get(instanceId) ?? 0) + 1);
			}
			if (this._store.isDisposed) {
				return;
			}
		}
	}

	private _settleDeferredCanvasClose(instanceId: string): boolean {
		if (!this._deferredCanvasCloseInstanceIds.delete(instanceId)) {
			return false;
		}
		this._settledDeferredCanvasCloseInstanceIds.add(instanceId);
		return true;
	}

	private _publishCanvasState(projection: ICopilotCanvasProjection): void {
		this._onDidSessionProgress.fire({
			kind: 'canvas',
			chat: this._chatChannelUri,
			resource: projection.resource,
			state: projection.canvas,
		});
	}

	private _markCanvasProjectionLive(): void {
		if (this._canvasPhase === 'starting') {
			this._canvasPhase = 'live';
		}
	}

	private _projectsCanvasEvent(wrapper: CopilotSessionWrapper, agentId: string | undefined): boolean {
		return wrapper.canvasRuntimeEnabled && !agentId && this._canvasPhase !== 'released';
	}

	private _projectOpenedCanvas(data: SessionEventPayload<'session.canvas.opened'>['data']): void {
		const uri = this._canvasSource(data.url);
		const existing = this._canvasByInstanceId.get(data.instanceId);
		if (existing
			&& existing.canvas.uri === uri
			&& existing.canvas.extensionId === data.extensionId
			&& existing.canvas.extensionName === data.extensionName
			&& existing.canvas.canvasId === data.canvasId
			&& existing.canvas.title === data.title
			&& existing.canvas.status === data.status
			&& existing.iconPath === data.icon) {
			if (existing.handedOver || !equals(existing.input, data.input)) {
				const updated: ICopilotCanvasProjection = {
					resource: existing.resource,
					canvas: existing.canvas,
					...(data.input !== undefined ? { input: data.input } : {}),
					...(existing.iconPath !== undefined ? { iconPath: existing.iconPath } : {}),
				};
				this._canvasByInstanceId.set(data.instanceId, updated);
				// The replacement runtime may have reloaded the extension, whose icon may have changed since it was read.
				if (existing.handedOver && updated.iconPath !== undefined) {
					void this._showCanvasIcon(updated);
				}
			}
			return;
		}
		if (!existing && this._canvasByInstanceId.size >= MAX_PROJECTED_CANVASES) {
			const oldestInstanceId = this._canvasByInstanceId.keys().next().value;
			if (oldestInstanceId !== undefined) {
				this._canvasByInstanceId.delete(oldestInstanceId);
				this._logService.warn(`[Copilot:${this.sessionId}] Evicted oldest projected canvas after reaching the ${MAX_PROJECTED_CANVASES}-canvas limit`);
			}
		}
		if (!existing) {
			this._deferredCanvasCloseInstanceIds.delete(data.instanceId);
			this._settledDeferredCanvasCloseInstanceIds.delete(data.instanceId);
		}
		// An update keeps the image of an icon it does not change, which is read again only when the icon changes.
		const keptIcon = existing && existing.iconPath === data.icon ? readCanvasIcon(existing.canvas) : undefined;
		const canvas: CanvasState = withCanvasIcon({
			instanceId: data.instanceId,
			extensionId: data.extensionId,
			...(data.extensionName !== undefined ? { extensionName: data.extensionName } : {}),
			canvasId: data.canvasId,
			...(data.title !== undefined ? { title: data.title } : {}),
			...(data.status !== undefined ? { status: data.status } : {}),
			...(uri !== undefined ? { uri } : {}),
		}, keptIcon);
		const projection: ICopilotCanvasProjection = {
			resource: existing?.resource ?? buildCanvasUri(this._chatChannelUri, generateUuid()),
			canvas,
			...(data.input !== undefined ? { input: data.input } : {}),
			...(data.icon !== undefined ? { iconPath: data.icon } : {}),
		};
		this._canvasByInstanceId.set(canvas.instanceId, projection);
		this._publishCanvasState(projection);
		if (!existing) {
			this._publishCanvases();
		}
		if (data.icon !== undefined && (!keptIcon || existing?.handedOver)) {
			void this._showCanvasIcon(projection);
		}
	}

	/** Reads the icons of the projected canvases again, as after their extensions reload, and shows any that changed. */
	private _revalidateCanvasIcons(): void {
		for (const projection of this._canvasByInstanceId.values()) {
			if (projection.iconPath !== undefined) {
				void this._showCanvasIcon(projection);
			}
		}
	}

	/**
	 * Reads the icon of a projected canvas and republishes the canvas when its image changed. Only the latest read of a
	 * canvas shows its image, which applies while the canvas still declares that icon, whatever else changed meanwhile.
	 */
	private async _showCanvasIcon(projection: ICopilotCanvasProjection): Promise<void> {
		const instanceId = projection.canvas.instanceId;
		const read = ++this._canvasIconReadCount;
		this._canvasIconReads.set(instanceId, read);
		const icon = await this._readCanvasIcon(projection.iconPath, projection.canvas.extensionId);
		if (this._canvasIconReads.get(instanceId) !== read) {
			return;
		}
		this._canvasIconReads.delete(instanceId);
		const current = this._canvasByInstanceId.get(instanceId);
		if (this._store.isDisposed || !current || current.iconPath !== projection.iconPath || icon === readCanvasIcon(current.canvas)) {
			return;
		}
		const shown: ICopilotCanvasProjection = { ...current, canvas: withCanvasIcon(current.canvas, icon) };
		this._canvasProjectionRevisions.set(shown, this._canvasProjectionRevision(current));
		this._canvasByInstanceId.set(instanceId, shown);
		this._publishCanvasState(shown);
	}

	/** Whether `projection` is still its canvas's projection, also after updates that only showed a new icon. */
	private _isCurrentCanvasProjection(projection: ICopilotCanvasProjection): boolean {
		const current = this._canvasByInstanceId.get(projection.canvas.instanceId);
		return current === projection || (!!current && this._canvasProjectionRevision(current) === this._canvasProjectionRevision(projection));
	}

	private _canvasProjectionRevision(projection: ICopilotCanvasProjection): object {
		let revision = this._canvasProjectionRevisions.get(projection);
		if (!revision) {
			revision = {};
			this._canvasProjectionRevisions.set(projection, revision);
		}
		return revision;
	}

	private _clearCanvasProjection(): void {
		if (this._canvasPhase === 'released') {
			return;
		}
		this._releaseCanvasRegistrySnapshot();
		this._canvasPhase = 'released';
		const hadCanvases = this._canvasByInstanceId.size > 0;
		this._canvasByInstanceId.clear();
		this._ignoredRestoredCanvasInstanceIds.clear();
		this._expectedCanvasClosedEvents.clear();
		this._deferredCanvasCloseInstanceIds.clear();
		this._settledDeferredCanvasCloseInstanceIds.clear();
		if (hadCanvases) {
			this._publishCanvases();
		}
	}

	private _canvasSource(url: string | undefined): string | undefined {
		if (url === undefined) {
			return undefined;
		}
		try {
			const source = URI.parse(url, true);
			if ((source.scheme === Schemas.http || source.scheme === Schemas.https) && source.authority !== '') {
				return source.toString(true);
			}
			this._logService.warn(`[Copilot:${this.sessionId}] Unsupported canvas source`);
			return undefined;
		} catch {
			this._logService.warn(`[Copilot:${this.sessionId}] Invalid canvas source URL`);
			return undefined;
		}
	}

	/** Updates the GitHub credentials used by this live SDK session. */
	async updateGitHubCredentials(host: string, token: string): Promise<GitHubCredentialsUpdateResult> {
		if (!this.usesStaticGitHubToken) {
			throw new Error('Cannot replace isolated or provider-backed GitHub credentials');
		}
		const wrapper = this._wrapper;
		const result = await wrapper.session.rpc.gitHubAuth.setCredentials({
			credentials: { type: 'token', host, token },
		});
		if (result.success) {
			wrapper.githubToken = token;
			this._launchPlan.githubCredentials.updateStaticToken(token);
			if (wrapper === this._wrapper) {
				this._syncNextActionPredictionOptions();
				await this._nextActionPredictionSync;
			}
		}
		return result;
	}

	private _setPromptCacheState(promptCache: ISessionPromptCacheState | undefined): void {
		// `resourceUri` can be shared, so persist and re-read through the shared prompt-cache seam.
		this._promptCacheState = this._promptCache.write(this.resourceUri, promptCache);
	}

	private _recordSdkTiming(event: SessionEvent): void {
		const turn = this._currentTurn.value;
		if (!turn?.sdkSendInvoked || event.agentId || this._dropLateRootTurnEvents) {
			return;
		}
		const recorder = turn.timingRecorder;
		recorder?.markMilestone?.('sdkFirstEvent');
		switch (event.type) {
			case 'user.message': recorder?.markMilestone?.('sdkUserMessage'); break;
			case 'assistant.turn_start': recorder?.markMilestone?.('sdkAssistantTurnStart'); break;
			case 'assistant.message_delta':
				if (event.data.deltaContent.length > 0) {
					recorder?.markMilestone?.('sdkText');
				}
				break;
			case 'assistant.reasoning_delta':
				if (event.data.deltaContent.length > 0) {
					recorder?.markMilestone?.('sdkReasoning');
				}
				break;
			case 'assistant.message':
				if (event.data.content.length > 0) {
					recorder?.markMilestone?.('sdkText');
				}
				break;
			case 'assistant.reasoning':
				if (event.data.content.length > 0) {
					recorder?.markMilestone?.('sdkReasoning');
				}
				break;
			case 'tool.execution_start': recorder?.markMilestone?.('sdkTool'); break;
			case 'session.error': recorder?.markMilestone?.('sdkError'); break;
			case 'session.idle': recorder?.markMilestone?.('sdkIdle'); break;
		}
	}

	private _observeSdkHookPolicy(resolved: SessionEventPayload<'session.managed_settings_resolved'>['data']): void {
		const settings = resolved.settings;
		// Hook processors can retain managed-only flags across policy refreshes.
		this._sdkHookCallbacksMayBeSuppressed ||= resolved.failClosed
			|| !!(settings && typeof settings === 'object' && !Array.isArray(settings) && settings.allowManagedHooksOnly === true);
	}

	private _createRuntimeAdapter(cancellationToken: CancellationToken, adoptLaunchConnectorReconcile: (reconcile: Promise<ICopilotConnectorServers | undefined>) => void): ICopilotSessionRuntime {
		const handleUserInputRequest = this._guarded((request: UserInputRequest, invocation: { sessionId: string }) => {
			const recorder = this._currentTurn.value?.timingRecorder;
			recorder?.markMilestone?.('userInputRequest');
			return measureAgentProviderOperation(recorder, 'userInputRequest', () => this._handleUserInputRequest(request, invocation));
		}, { answer: '', wasFreeform: true } satisfies UserInputResponse, 'user-input');
		const handleMcpAuthRequest = this._guarded((request: McpAuthRequest) => {
			const recorder = this._currentTurn.value?.timingRecorder;
			recorder?.markMilestone?.('mcpAuthRequest');
			return measureAgentProviderOperation(recorder, 'mcpAuthRequest', () => this._doHandleMcpAuthRequest(request));
		}, { kind: 'cancelled' } satisfies McpAuthResult, 'mcp-auth');
		const launch = {};
		this._launchMcpRestartObserver = launch;
		this._launchedNextActionPredictionChange = undefined;
		this._launchPermissionMode = undefined;
		return {
			cancellationToken,
			setApprovalPolicy: (resolved, bridged) => {
				this._observeSdkHookPolicy(resolved);
				this._approvalPolicy.setLaunchPolicy(resolved, bridged);
			},
			resolveInitialPermissionMode: () => {
				this._launchPermissionMode = this._knowsLaunchPermissionMode()
					? this._approvalPolicy.resolveSelection(this._getApprovalInputs()).mode
					: undefined;
				return this._launchPermissionMode;
			},
			onSessionEvent: event => {
				if (!this._store.isDisposed) {
					if (event.type === 'session.managed_settings_resolved' && !event.agentId) {
						this._observeSdkHookPolicy(event.data);
						this._approvalPolicy.observeRuntimePolicy(event.data);
						this._computerUseActivation.observeManagedSettings(event.data.settings);
						const availableApprovalModes = this._approvalPolicy.getAvailableModes(this._getApprovalInputs());
						// A session key, written for the session that owns the chat now when the chat is its session-backed one.
						const owner = this._ownerSessionUri.toString();
						const current = this._configurationService.getSessionConfigValues(owner);
						if (current && isEqual(this.resourceUri, this._ownerSessionUri) && !equals(current.availableApprovalModes, availableApprovalModes)) {
							this._configurationService.updateSessionConfig(owner, { availableApprovalModes });
						}
						void this._managedSettingsResolved.complete();
					}
					if (this._launchMcpRestartObserver === launch && event.type === 'session.mcp_server_status_changed') {
						this._observeMcpRestart(event.data.serverName, event.data.status);
					}
					const nextActionPredictionChange = event.type === 'next_action_prediction.changed' ? event.data : undefined;
					if (this._launchMcpRestartObserver === launch && nextActionPredictionChange) {
						this._launchedNextActionPredictionChange = nextActionPredictionChange;
					}
					this._recordSdkTiming(event);
					this._onSessionEvent?.(event);
				}
			},
			chatUri: this._chatChannelUri,
			launchOwner: this.launchOwner,
			reportManagedSettingsActivity: activity => this._setManagedSettingsActivity(activity),
			getLaunchSandboxConfig: (isResume, requestExtensions) => this._sandbox.getLaunchConfig(isResume, requestExtensions ? this._copilotHomeService.home : undefined),
			applyLaunchSandbox: (session, isResume) => this._sandbox.applyLaunchConfig(session, isResume),
			handlePermissionRequest: this._guarded((request: PermissionRequest, invocation?: Parameters<PermissionHandler>[1]) => {
				const recorder = this._currentTurn.value?.timingRecorder;
				recorder?.markMilestone?.('permissionRequest');
				return measureAgentProviderOperation(recorder, 'permissionRequest', () => this._handlePermissionRequest(request, invocation));
			}, attributePermissionResult({ kind: 'reject' }, 'unattended_fallback'), 'permission', request => request.kind === 'extension-launch' || request.kind === 'extension-env-access' ? this._lifetimeCts.token : this._abortToken),
			handleExitPlanModeRequest: this._guarded((request, invocation) => {
				const recorder = this._currentTurn.value?.timingRecorder;
				recorder?.markMilestone?.('exitPlanModeRequest');
				return measureAgentProviderOperation(recorder, 'exitPlanModeRequest', () => this._handleExitPlanModeRequest(request, invocation));
			}, { approved: false } satisfies CopilotExitPlanModeResponse, 'exit-plan-mode'),
			handleUserInputRequest: (request, invocation) => {
				const consent = parseCopilotMcpSkillConsentRequest(request);
				return consent ? this._handleMcpSkillConsentRequest(consent) : handleUserInputRequest(request, invocation);
			},
			handleElicitationRequest: this._guarded(context => {
				const recorder = this._currentTurn.value?.timingRecorder;
				recorder?.markMilestone?.('elicitationRequest');
				return measureAgentProviderOperation(recorder, 'elicitationRequest', () => this._handleElicitationRequest(context));
			}, { action: 'cancel' } satisfies ElicitationHandlerResult, 'elicitation'),
			handleShellAuthenticationRequest: this._guarded(
				(request: ShellAuthenticationRequest, invocation: ShellAuthenticationInvocation) => this._handleShellAuthenticationRequest(request, invocation),
				{ action: 'cancel' } satisfies ShellAuthenticationResponse,
				'shell-authentication',
			),
			adoptLaunchConnectorReconcile,
			handleMcpAuthRequest: request => this._handleMcpAuthRequest(request, () => handleMcpAuthRequest(request)),
			requestUnsandboxedCommandConfirmation: this._guarded(request => {
				const recorder = this._currentTurn.value?.timingRecorder;
				recorder?.markMilestone?.('unsandboxedConfirmation');
				return measureAgentProviderOperation(recorder, 'unsandboxedConfirmation', () => this._requestUnsandboxedCommandConfirmation(request));
			}, false, 'unsandboxed-command-confirmation'),
			createClientSdkTools: (toolSearchActive, hostToolNames, withheldToolNames) => this._createClientSdkTools(toolSearchActive, hostToolNames, withheldToolNames),
			configureClientTools: configuration => { this._clientToolConfiguration = configuration; },
			setProgressUpdatesPromptEligible: eligible => { this._progressUpdatesPromptEligible = eligible; },
			setMemoryModeEligible: eligible => { this._memoryModeEligible = eligible; },
			createServerSdkTools: toolSearchActive => this._createServerSdkTools(toolSearchActive),
			createComputerUseActivationTools: () => this._computerUseActivation.createTools(),
			createModelRouterTools: () => this._modelRouterTools?.() ?? [],
			createToolSearchTool: () => this._createToolSearchTool(),
			reloadExtensions: () => this.reloadExtensions(),
			handlePreToolUse: async input => {
				const output = await this._handlePreToolUse(input);
				if (output?.permissionDecision === 'deny') {
					this._hookToolDenials.recordSelfDenial(input.toolCallId);
				}
				return output;
			},
			handlePostToolUse: input => this._handlePostToolUse(input),
			handlePostToolUseFailure: input => this._handlePostToolUseFailure(input),
			handleUserPromptSubmitted: () => this.handleUserPromptSubmitted(),
		};
	}

	/**
	 * Publishes the launch-time Connector reconciliation of {@link wrapper} once it settles, without delaying the
	 * launch. Turns, MCP server controls, MCP token resolution and Connector refreshes wait for it so none observes
	 * pre-reconcile Connector state.
	 */
	private _adoptLaunchConnectorReconcile(wrapper: CopilotSessionWrapper, reconcile: Promise<ICopilotConnectorServers | undefined> | undefined): void {
		if (!reconcile) {
			this._launchConnectorReconcile = undefined;
			return;
		}
		const adopted = this._publishLaunchConnectorReconcile(wrapper, reconcile).finally(() => {
			if (this._launchConnectorReconcile === adopted) {
				this._launchConnectorReconcile = undefined;
			}
		});
		this._launchConnectorReconcile = adopted;
	}

	private async _publishLaunchConnectorReconcile(wrapper: CopilotSessionWrapper, reconcile: Promise<ICopilotConnectorServers | undefined>): Promise<void> {
		try {
			const connectorServers = await reconcile;
			if (this.isDisposed || this._wrapper !== wrapper) {
				return;
			}
			if (connectorServers) {
				await this._setCopilotConnectorServers(connectorServers);
			}
			await this._refreshMcpServersFromRpc();
			if (this.isDisposed || this._wrapper !== wrapper) {
				return;
			}
			this._fireMcpToolsListChanged();
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to publish launch-time Connector MCP state`, error);
		}
	}

	private async _setCopilotConnectorServers(connectorServers: ICopilotConnectorServers): Promise<void> {
		this._copilotConnectorServersGeneration++;
		const previous = [...this._copilotConnectorServers.keys()];
		this._copilotConnectorServers.clear();
		for (const [serverName, server] of connectorServers.servers) {
			this._copilotConnectorServers.set(serverName, server);
		}
		this._copilotConnectorAuthorizationRequired = connectorServers.authorizationRequired;
		// Republish servers that stopped being Connector-owned too, so their Connector metadata is removed.
		for (const serverName of new Set([...previous, ...connectorServers.servers.keys()])) {
			const state = this._mcpCustomizations.stateForServer(serverName);
			if (state) {
				this._mcpCustomizations.applyOne({ name: serverName, displayName: this._copilotConnectorServers.get(serverName)?.displayName, state });
			}
		}
		if (this._mcpToolRoutingEnabled && this._clientToolConfiguration?.toolSearchActive) {
			await this._replaceClientTools(undefined, this._lifetimeCts.token, true);
		}
	}

	/** Whether Connector state published to this session reports the server as owned by a Copilot Connector. */
	private _isCopilotConnectorServer(serverName: string): boolean {
		return this._copilotConnectorServers.has(serverName);
	}

	/**
	 * Classifies a pending request from a server that published Connector state does not know, by asking the runtime.
	 * The runtime lists a Connector's server before it can ask for authentication, while published state can lag
	 * behind it (for example, while launch-time reconciliation is still settling). Ownership is never inferred from a
	 * challenge: any server given a Connector-authorized credential echoes the Connector scope when it asks to step
	 * that credential up, as the built-in GitHub MCP server does.
	 */
	private async _classifyPendingMcpAuthRequest(requestId: string, pending: IPendingMcpAuthRequest): Promise<void> {
		if (!await this._readRuntimeCopilotConnectorOwnership(pending.serverName) || this._pendingMcpAuthRequests.getMetadata(requestId) !== pending) {
			return;
		}
		pending.copilotConnector = true;
		this._disableMcpTokenCompletion(pending.serverName, requestId);
		const state = this._mcpCustomizations.stateForServer(pending.serverName);
		if (state) {
			this._mcpCustomizations.applyOne({ name: pending.serverName, displayName: this._copilotConnectorServers.get(pending.serverName)?.displayName, state });
		}
		this._logService.info(`[Copilot:${this.sessionId}] The runtime reports MCP server '${pending.serverName}' as owned by Copilot Connector '${this._copilotConnectorServers.get(pending.serverName)?.connectorName}'; it requires Copilot Connector authorization of the session account`);
	}

	/** Whether the runtime's Connector state lists the server, recording it in published state when that has not described it since. */
	private async _readRuntimeCopilotConnectorOwnership(serverName: string): Promise<boolean> {
		const wrapper = this._wrapper;
		const publishedGeneration = this._copilotConnectorServersGeneration;
		let connectorServers: ICopilotConnectorServers;
		try {
			const status = await raceTimeout(wrapper.session.rpc.connectors.getStatus(), this._connectorOwnershipLookupTimeoutMs);
			if (!status) {
				this._logService.warn(`[Copilot:${this.sessionId}] Timed out reading Connector state for MCP server '${serverName}'; treating it as not Connector-owned`);
				return false;
			}
			connectorServers = copilotConnectorServers(status);
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Unable to read Connector state for MCP server '${serverName}'; treating it as not Connector-owned: ${getErrorMessage(error)}`);
			return false;
		}
		const server = connectorServers.servers.get(serverName);
		if (!server || this.isDisposed || this._wrapper !== wrapper) {
			return false;
		}
		// Published state is replaced as a whole by reconciliation; only fill in a server that state has not described since.
		if (this._copilotConnectorServersGeneration === publishedGeneration && !this._copilotConnectorServers.has(serverName)) {
			this._copilotConnectorServers.set(serverName, server);
		}
		return this._copilotConnectorServers.has(serverName);
	}

	/**
	 * Resolves matching pending SDK callbacks, restricted to the targeted MCP server when provided.
	 * Only matching requests wait for Connector ownership; Connector-owned servers never receive a forwarded MCP token.
	 */
	async resolveMcpAuthentication(params: AuthenticateParams): Promise<boolean> {
		if (params.target && !isMcpServerAuthenticateTarget(params.target)) {
			return false;
		}
		const serverName = params.target ? this._mcpCustomizations.serverNameForCustomizationId(params.target.customizationId) : undefined;
		if (params.target && (serverName === undefined || !isEqual(this.ownerSessionUri, URI.parse(params.target.session)))) {
			return false;
		}
		let resolved = false;
		for (const [requestId, pending] of this._pendingMcpAuthRequests.entries()) {
			if (params.target && pending.serverName !== serverName) {
				continue;
			}
			if (pending.resource.resource !== params.resource || !this._scopesSatisfy(params.scopes, pending.requiredScopes)) {
				continue;
			}
			if (this._launchConnectorReconcile) {
				await this._launchConnectorReconcile;
				if (this._pendingMcpAuthRequests.getMetadata(requestId) !== pending) {
					continue;
				}
			}
			if (pending.ownershipResolved) {
				// Stop waiting as soon as the request itself settles (Stop, cancellation, dispose).
				const settled = pending.completion?.then(() => undefined, () => undefined);
				await (settled ? Promise.race([pending.ownershipResolved, settled]) : pending.ownershipResolved);
				if (this._pendingMcpAuthRequests.getMetadata(requestId) !== pending) {
					continue;
				}
			}
			if (pending.copilotConnector || this._isCopilotConnectorServer(pending.serverName)) {
				this._logService.info(`[Copilot:${this.sessionId}] Ignoring an MCP token for Connector-owned server '${pending.serverName}'; it requires Copilot Connector authorization of the session account`);
				continue;
			}
			for (const toolCall of pending.toolCalls) {
				this._emitAction({
					type: ActionType.ChatToolCallAuthResolved,
					turnId: toolCall.turnId,
					toolCallId: toolCall.toolCallId,
				}, toolCall.parentToolCallId);
			}
			if (this._pendingMcpAuthRequests.respond(requestId, { kind: 'token', accessToken: params.token })) {
				resolved = true;
			}
		}
		return resolved;
	}

	private _hasPendingMcpAuthentication(serverName: string): boolean {
		for (const [, pending] of this._pendingMcpAuthRequests.entries()) {
			if (pending.serverName === serverName) {
				return true;
			}
		}
		return false;
	}

	private _adoptPendingMcpAuthentication(serverName: string): Promise<void> | undefined {
		const pendingRequests = this._attachActiveMcpToolCallsToPendingAuthentication(serverName);
		return pendingRequests.length ? Promise.all(pendingRequests.map(pending => pending.completion)).then(() => undefined) : undefined;
	}

	private _attachActiveMcpToolCallsToPendingAuthentication(serverName: string): IPendingMcpAuthRequest[] {
		const toolCalls = this._activeMcpToolCalls(serverName);
		const pendingRequests: IPendingMcpAuthRequest[] = [];
		for (const [requestId, pending] of this._pendingMcpAuthRequests.entries()) {
			if (pending.serverName !== serverName || !pending.completion) {
				continue;
			}
			const requirement = this._lastMcpAuthRequirements.get(serverName);
			if (requirement?.requestId !== requestId) {
				continue;
			}
			for (const toolCall of toolCalls) {
				if (!pending.toolCalls.some(existing => existing.toolCallId === toolCall.toolCallId)) {
					pending.toolCalls.push(toolCall);
					this._emitAction({
						type: ActionType.ChatToolCallAuthRequired,
						turnId: toolCall.turnId,
						toolCallId: toolCall.toolCallId,
						auth: requirement.auth,
					}, toolCall.parentToolCallId);
				}
			}
			pendingRequests.push(pending);
		}
		return pendingRequests;
	}

	private async _handleMcpAuthRequest(request: McpAuthRequest, handle = () => this._doHandleMcpAuthRequest(request)): Promise<McpAuthResult | null | undefined> {
		const correlation = createCopilotFailureCorrelation(this._ownerSessionUri, this._chatChannelUri, this._turnId, this.sessionId, this._currentTurn.value?.clientContext);
		const hasToolCall = this._activeMcpToolCalls(request.serverName).length > 0;
		const watch = StopWatch.create();
		let result: 'tokenProvided' | 'runtimeRefresh' | 'cancelled' | 'unhandled' | 'failed' = 'failed';
		try {
			const outcome = await handle();
			result = outcome && hasKey(outcome, { accessToken: true }) ? 'tokenProvided'
				: outcome && hasKey(outcome, { kind: true }) && outcome.kind === 'cancelled' ? 'cancelled'
					: outcome && hasKey(outcome, { kind: true }) && outcome.kind === 'runtimeRefresh' ? 'runtimeRefresh' : 'unhandled';
			return outcome;
		} catch (error) {
			result = isCancellationError(error) ? 'cancelled' : 'failed';
			throw error;
		} finally {
			reportCopilotMcpAuthentication(this._telemetryService, {
				...correlation,
				routingEnabled: this._mcpToolRoutingEnabled,
				requestId: request.requestId,
				hasToolCall,
				result,
				durationMs: watch.elapsed(),
			});
		}
	}

	private async _doHandleMcpAuthRequest(request: McpAuthRequest): Promise<McpAuthResult | null | undefined> {
		const enabled = this._getDesiredMcpServerEnablementByName([request.serverName]).get(request.serverName);
		if (enabled === false) {
			this._logService.info(`[Copilot:${this.sessionId}] Suppressed authentication request from disabled MCP server '${request.serverName}'`);
			return null;
		}
		if (enabled === undefined) {
			this._logService.trace(`[Copilot:${this.sessionId}] Allowing authentication request from MCP server '${request.serverName}' without resolved enablement`);
		}
		const challengeScopes = this._parseScopes(request.wwwAuthenticateParams?.scope);
		const githubToken = request.reason === 'initial' && challengeScopes.length === 0
			? await this._initialGitHubMcpToken(request)
			: undefined;
		if (githubToken) {
			this._logService.info(`[Copilot:${this.sessionId}] Reusing the existing GitHub token for initial GitHub MCP authentication`);
			return { kind: 'token', accessToken: githubToken };
		}
		const resource = this._protectedResourceFromMcpAuthRequest(request);
		// Like the Copilot CLI, a challenge without scopes asks for the server's configured `oauthScopes`, not every supported scope.
		const requiredScopes = challengeScopes.length ? challengeScopes : this._parseScopes(request.configuredScope);
		const oauthClient: McpAuthRequirement['oauthClient'] = request.staticClientConfig?.clientSecret
			? { clientId: request.staticClientConfig.clientId, clientSecret: request.staticClientConfig.clientSecret }
			: request.staticClientConfig && request.staticClientConfig.publicClient !== false
				? { clientId: request.staticClientConfig.clientId }
				: undefined;
		const auth: McpAuthRequirement = {
			reason: this._mcpAuthRequiredReason(request.reason),
			...(oauthClient ? { oauthClient } : {}),
			resource,
			requiredScopes: requiredScopes.length ? [...requiredScopes] : undefined,
			description: request.wwwAuthenticateParams?.error,
		};
		this._mcpLifecycleVersion++;
		this._mcpAwaitingOAuthReconnect.delete(request.serverName);
		const toolCalls = this._activeMcpToolCalls(request.serverName);
		const copilotConnector = this._isCopilotConnectorServer(request.serverName);
		const pending: IPendingMcpAuthRequest = {
			serverName: request.serverName,
			resource,
			requiredScopes,
			toolCalls,
			copilotConnector,
		};
		const result = this._pendingMcpAuthRequests.register(request.requestId, pending);
		pending.completion = result;
		if (!copilotConnector && this._configurationService.getRootValue(platformRootSchema, AgentHostMcpConnectorsEnabledConfigKey) === true) {
			// Without Copilot Connectors no server is Connector-owned, so only ask the runtime when they are enabled.
			pending.ownershipResolved = this._classifyPendingMcpAuthRequest(request.requestId, pending);
		}
		this._lastMcpAuthRequirements.set(request.serverName, {
			requestId: request.requestId,
			auth,
			acceptsTokenCompletion: !copilotConnector,
		});
		this._mcpCustomizations.applyOne({
			name: request.serverName,
			displayName: this._copilotConnectorServers.get(request.serverName)?.displayName,
			state: {
				kind: McpServerStatus.AuthRequired,
				...auth,
			},
		});
		for (const toolCall of toolCalls) {
			this._emitAction({
				type: ActionType.ChatToolCallAuthRequired,
				turnId: toolCall.turnId,
				toolCallId: toolCall.toolCallId,
				auth,
			}, toolCall.parentToolCallId);
		}
		this._logService.info(copilotConnector
			? `[Copilot:${this.sessionId}] Connector-owned MCP server '${request.serverName}' requires Copilot Connector authorization of the session account (${request.reason})`
			: `[Copilot:${this.sessionId}] MCP server '${request.serverName}' requires authentication for ${resource.resource}`);
		try {
			const outcome = await result;
			if (outcome && hasKey(outcome, { kind: true }) && outcome.kind === 'cancelled' && this._lastMcpAuthRequirements.get(request.serverName)?.requestId === request.requestId) {
				this._mcpRoutingActivations.get(request.serverName)?.cancellation.cancel();
			}
			return outcome;
		} catch (error) {
			this._disableMcpTokenCompletion(request.serverName, request.requestId);
			throw error;
		}
	}

	private _disableMcpTokenCompletion(serverName: string, requestId: string): void {
		const requirement = this._lastMcpAuthRequirements.get(serverName);
		if (requirement?.requestId === requestId && requirement.acceptsTokenCompletion) {
			this._lastMcpAuthRequirements.set(serverName, { ...requirement, acceptsTokenCompletion: false });
		}
	}

	private _activeMcpToolCalls(serverName: string): IMcpAuthToolCall[] {
		if (!this._turnId) {
			return [];
		}
		const result: IMcpAuthToolCall[] = [];
		for (const [toolCallId, toolCall] of this._activeToolCalls) {
			if (toolCall.mcpServerName === serverName) {
				result.push({ turnId: this._turnId, toolCallId, parentToolCallId: toolCall.parentToolCallId });
			}
		}
		return result;
	}

	private async _initialGitHubMcpToken(request: McpAuthRequest): Promise<string | undefined> {
		if (this.usesScopedGitHubCredentials) {
			return undefined;
		}
		const githubToken = this._currentGitHubToken;
		const requestUrl = normalizeMcpServerUrl(request.serverUrl);
		if (!githubToken || requestUrl === undefined) {
			return undefined;
		}
		const configuredUrls = [gitHubMcpServerUrl(undefined)];
		try {
			const resolvedUrl = gitHubMcpServerUrl(await this._copilotApiService.resolveApiEndpoint(githubToken));
			if (resolvedUrl) {
				configuredUrls.push(resolvedUrl);
			}
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to resolve the GitHub MCP server URL: ${getErrorMessage(error)}`);
			return undefined;
		}
		return configuredUrls.some(u => u && requestUrl === normalizeMcpServerUrl(u)) ? githubToken : undefined;
	}

	private _protectedResourceFromMcpAuthRequest(request: McpAuthRequest): ProtectedResourceMetadata {
		if (request.resourceMetadata) {
			try {
				const parsed = JSON.parse(request.resourceMetadata);
				if (isAuthorizationProtectedResourceMetadata(parsed)) {
					return parsed;
				}
				this._logService.warn(`[Copilot:${this.sessionId}] Ignoring invalid MCP protected-resource metadata for '${request.serverName}'`);
			} catch (err) {
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to parse MCP protected-resource metadata for '${request.serverName}'`, err);
			}
		}
		const scopes = this._parseScopes(request.wwwAuthenticateParams?.scope);
		return {
			resource: request.serverUrl,
			resource_name: request.serverName,
			scopes_supported: scopes.length ? scopes.slice() : undefined,
		};
	}

	private _parseScopes(scope: string | undefined): readonly string[] {
		return scope?.split(/\s+/).map(s => s.trim()).filter(s => s.length > 0) ?? [];
	}

	private _mcpAuthRequiredReason(reason: McpAuthRequest['reason']): McpAuthRequiredReason {
		switch (reason) {
			case 'refresh':
			case 'reauth':
				return McpAuthRequiredReason.Expired;
			case 'upscope':
				return McpAuthRequiredReason.InsufficientScope;
			case 'initial':
			default:
				return McpAuthRequiredReason.Required;
		}
	}

	private _scopesSatisfy(provided: readonly string[] | undefined, required: readonly string[]): boolean {
		if (required.length === 0 || provided === undefined) {
			return true;
		}
		const providedSet = new Set(provided);
		return required.every(scope => providedSet.has(scope));
	}

	private _cancelPendingMcpAuthRequests(): void {
		this._pendingMcpAuthRequests.denyAll({ kind: 'cancelled' });
	}

	private _cancelPendingMcpAuthRequestsForServer(serverName: string): void {
		const requirement = this._lastMcpAuthRequirements.get(serverName);
		if (requirement) {
			this._disableMcpTokenCompletion(serverName, requirement.requestId);
		}
		for (const [requestId, pending] of this._pendingMcpAuthRequests.entries()) {
			if (pending.serverName !== serverName) {
				continue;
			}
			for (const toolCall of pending.toolCalls) {
				this._emitAction({
					type: ActionType.ChatToolCallAuthResolved,
					turnId: toolCall.turnId,
					toolCallId: toolCall.toolCallId,
				}, toolCall.parentToolCallId);
			}
			this._pendingMcpAuthRequests.respond(requestId, { kind: 'cancelled' });
		}
	}

	// ---- session operations -------------------------------------------------

	/**
	 * Takes the permission and agent modes the runtime restored for this chat, so a
	 * chat that another client drove keeps them instead of receiving this host's
	 * configured defaults on its next turn. A permission mode the policy does not
	 * allow falls back as a configured one would.
	 */
	adoptRuntimeModes(): Promise<void> {
		return this._permissionModeSequencer.queue(async () => {
			const [permissions, mode] = await Promise.all([
				this._wrapper.session.rpc.permissions.getMode(),
				this._wrapper.session.rpc.mode.get(),
			]);
			const { configuredLevel } = this._approvalPolicy.resolveSelection({
				...this._getApprovalInputs(), requested: fromCopilotPermissionMode(permissions.mode), globalAutoApprove: false,
			});
			this._logService.info(`[Copilot:${this.sessionId}] Adopting runtime modes: sdkPermissionMode=${permissions.mode}, configuredLevel=${configuredLevel}, sdkMode=${mode}`);
			this._lastAppliedMode = mode;
			this._configurationService.updateChatConfig(this._configWriteTarget(), {
				[SessionConfigKey.AutoApprove]: configuredLevel,
				[SessionConfigKey.Mode]: mode,
			});
		});
	}

	/** The model selection and custom agent the runtime runs this chat with. */
	async readRuntimeSelection(): Promise<{ readonly model: Awaited<ReturnType<CopilotSession['rpc']['model']['getCurrent']>>; readonly agentName: string | undefined }> {
		const [model, agent] = await Promise.all([
			this._awaitControlPlaneRpc('session.model.getCurrent', this._wrapper.session.rpc.model.getCurrent()),
			this._awaitControlPlaneRpc('rpc.agent.getCurrent', this._wrapper.session.rpc.agent.getCurrent()),
		]);
		return { model, agentName: agent.agent?.name };
	}

	setSessionApproveAll(enabled: boolean): Promise<void> {
		return this._permissionModeSequencer.queue(async () => {
			if (!this._wrapper || this._store.isDisposed) {
				throw new Error('Cannot set approval mode without an initialized session');
			}
			const mode = enabled ? 'allow-all' : 'manual';
			const selection = this._approvalPolicy.resolveSelection({
				...this._getApprovalInputs(), requested: enabled ? 'autoApprove' : 'default', globalAutoApprove: false,
			});
			if (selection.mode !== mode) {
				throw new Error('Auto approval is restricted by policy');
			}
			const applied = await this._trySetSdkPermissionMode(mode);
			if (!applied) {
				throw new Error(`Copilot SDK rejected permission mode '${mode}'`);
			}
			this._configurationService.updateChatConfig(this._configWriteTarget(), {
				[SessionConfigKey.AutoApprove]: fromCopilotPermissionMode(applied),
			});
		});
	}

	async getSessionPlan() {
		if (!this._wrapper) {
			throw new Error('Cannot read the plan before the session is initialized');
		}
		const [plan, todos] = await Promise.all([
			this._awaitControlPlaneRpc('rpc.plan.read', this._wrapper.session.rpc.plan.read()),
			this._awaitControlPlaneRpc('rpc.plan.readSqlTodosWithDependencies', this._wrapper.session.rpc.plan.readSqlTodosWithDependencies()),
		]);
		return {
			plan,
			todos: todos.rows.map(row => ({
				id: row.id ?? null, title: row.title ?? null, status: row.status ?? null, description: row.description ?? null,
			})),
			dependencies: todos.dependencies,
		};
	}

	async setWorkingDirectory(workingDirectory: URI, transaction: ICopilotWorkingDirectoryChangeTransaction): Promise<void> {
		if (!this._wrapper) {
			throw new Error('Cannot change the working directory before the session is initialized');
		}
		if (this.hasActiveTurn) {
			throw new Error('Cannot change the working directory while a turn is active');
		}
		if (this._workingDirectoryMutationInProgress) {
			throw new Error('Cannot change the working directory while another working directory change is in progress');
		}
		const previousWorkingDirectory = this._workingDirectory;
		if (!previousWorkingDirectory) {
			throw new Error('Cannot change the working directory for a session without an existing working directory');
		}
		this._shellManager?.assertCanSetWorkingDirectory();

		this._workingDirectoryMutationInProgress = true;
		try {
			try {
				await transaction.prepare();
			} catch (prepareError) {
				try {
					await transaction.rollback();
				} catch (rollbackError) {
					throw new Error(`Working directory preparation failed: ${getErrorMessage(prepareError)}; failed to roll back the prepared working directory: ${getErrorMessage(rollbackError)}`);
				}
				throw prepareError;
			}

			if (this.hasActiveTurn) {
				const activeTurnError = new Error('Cannot change the working directory while a turn is active');
				try {
					await transaction.rollback();
				} catch (rollbackError) {
					throw new Error(`${activeTurnError.message}; failed to roll back the prepared working directory: ${getErrorMessage(rollbackError)}`);
				}
				throw activeTurnError;
			}

			let result: Awaited<ReturnType<CopilotSession['rpc']['metadata']['setWorkingDirectory']>>;
			try {
				await this._stopSessionSync?.(this._wrapper.session);
				result = await this._wrapper.session.rpc.metadata.setWorkingDirectory({ workingDirectory: workingDirectory.fsPath });
			} catch (sdkError) {
				try {
					await transaction.rollback();
				} catch (rollbackError) {
					throw new Error(`Failed to change the SDK working directory: ${getErrorMessage(sdkError)}; failed to roll back the prepared working directory: ${getErrorMessage(rollbackError)}`);
				}
				throw sdkError;
			}

			const requestedUri = normalizePath(URI.file(workingDirectory.fsPath));
			const actualUri = normalizePath(URI.file(result.workingDirectory));
			let runtimeAlignmentError: string | undefined;
			try {
				const updateResult = await this._wrapper.session.rpc.options.update({ workingDirectory: actualUri.fsPath });
				if (!updateResult.success) {
					runtimeAlignmentError = 'the SDK rejected the runtime working directory update';
				}
			} catch (error) {
				runtimeAlignmentError = `failed to update the SDK runtime working directory: ${getErrorMessage(error)}`;
			}
			if (extUriBiasedIgnorePathCase.isEqual(actualUri, requestedUri)) {
				let shellAlignmentError: string | undefined;
				try {
					this._shellManager?.setWorkingDirectory(workingDirectory);
				} catch (error) {
					shellAlignmentError = `failed to align the local shell working directory: ${getErrorMessage(error)}`;
				} finally {
					this._workingDirectory = workingDirectory;
					this._pathMapper = createCopilotSdkPathMapper(toCopilotWorkspace(workingDirectory));
					this._customizationDirectory = workingDirectory;
					this._requiresRestartAfterWorkingDirectoryChange = true;
				}
				const alignmentErrors = [runtimeAlignmentError, shellAlignmentError].filter(isDefined);
				if (alignmentErrors.length > 0) {
					throw new AgentWorkingDirectoryChangedError(workingDirectory, `The SDK working directory changed to '${workingDirectory.fsPath}', but runtime alignment failed: ${alignmentErrors.join('; ')}`);
				}
				return;
			}

			const mismatchError = new Error(`The SDK returned working directory '${result.workingDirectory}' instead of '${workingDirectory.fsPath}'`);
			const alignmentErrors = runtimeAlignmentError ? [runtimeAlignmentError] : [];
			try {
				this._shellManager?.setWorkingDirectory(actualUri);
			} catch (shellError) {
				alignmentErrors.push(`failed to align the local shell working directory: ${getErrorMessage(shellError)}`);
			} finally {
				this._workingDirectory = actualUri;
				this._pathMapper = createCopilotSdkPathMapper(toCopilotWorkspace(actualUri));
				this._customizationDirectory = actualUri;
				this._requiresRestartAfterWorkingDirectoryChange = true;
			}
			try {
				await transaction.reconcile(actualUri);
			} catch (reconcileError) {
				alignmentErrors.push(`failed to reconcile the authoritative working directory: ${getErrorMessage(reconcileError)}`);
			}
			if (alignmentErrors.length > 0) {
				throw new AgentWorkingDirectoryChangedError(actualUri, `${mismatchError.message}; ${alignmentErrors.join('; ')}`);
			}
			throw new AgentWorkingDirectoryChangedError(actualUri, mismatchError.message);
		} finally {
			this._workingDirectoryMutationInProgress = false;
		}
	}

	async send(prompt: string, attachments?: readonly MessageAttachment[], turnId?: string, mode?: CopilotSdkMode, senderClientId?: string, clientType = AgentHostClientType.Unknown, hostInstructions?: readonly string[], clientContext = createUnknownAgentHostClientTelemetryContext(clientType), agentMergeTurn = false, stageRecorder?: IAgentProviderSendStageRecorder, originalMessageText = prompt, messageSource?: MessageSource, turnStartCheckpoint?: Promise<void>): Promise<void> {
		this._assertScopedGitHubCredential();
		if (this._workingDirectoryMutationInProgress) {
			throw new Error('Cannot start a turn while the working directory is changing');
		}
		this._resetAbortToken();
		this._agentMergeTurn = agentMergeTurn;
		this._turnStartCheckpoint = turnStartCheckpoint;
		if (turnId && this._currentTurn.value?.id !== turnId) {
			// Establish the `pending` turn for this message. Callers normally
			// call `resetTurnState` just before `send()`; this covers the
			// direct-send path and is a no-op when the turn already exists.
			this.resetTurnState(turnId, senderClientId, clientType, clientContext);
		}
		const currentTurn = this._currentTurn.value;
		if (currentTurn) {
			currentTurn.messageCharLen = prompt.length;
			currentTurn.timingRecorder = stageRecorder;
			currentTurn.completionReferences = getCopilotCompletionReferences(attachments);
			currentTurn.completionReferenceText = originalMessageText;
		}
		const turn = this._currentTurn.value;
		this._hostInstructions = hostInstructions;
		this._forgetHostInstructionsHandOut();
		this._acceptedPrompt = undefined;
		// Attaching a file or folder lets this chat's sandbox read it; `_prepareSdkTurn` applies the grant before the turn runs.
		this._sandbox.addAttachments(attachments);
		this._pendingSnapshotReminder = this._attachmentReminder(attachments);
		if (this._tryStartDevelopmentRecoverableError(prompt)) {
			return;
		}
		try {
			if (this._launchConnectorReconcile) {
				const abortToken = this._abortToken;
				await raceCancellation(this._launchConnectorReconcile, abortToken);
				if (!this._canSendTurn(turn, abortToken)) {
					return;
				}
			}
			if (this._sdkHookCallbacksMayBeSuppressed && turnStartCheckpoint) {
				const abortToken = this._abortToken;
				await raceCancellation(turnStartCheckpoint, abortToken);
				if (!this._canSendTurn(turn, abortToken)) {
					return;
				}
			}
			await this._send(prompt, attachments, mode, stageRecorder, messageSource, turnId !== undefined ? this._nextActionPredictionHub?.takeFor(turnId) : undefined);
		} catch (err) {
			// A rejected send never reaches the SDK's agentic loop, so no
			// `session.idle` will ever arrive to close this turn. The host turns
			// the rejection into a `ChatError` that finalizes the protocol turn,
			// so drop our handle to match: leaving it set makes the chat look
			// busy forever, which blocks idle eviction and parks any deferred
			// client restart for the rest of the process's life.
			if (turn && this._currentTurn.value === turn) {
				this._clearActiveTurn();
			}
			this._hostInstructions = undefined;
			this._forgetHostInstructionsHandOut();
			this._pendingSnapshotReminder = undefined;
			throw err;
		} finally {
			void turn?.sendReturned.complete();
		}
	}

	handleUserPromptSubmitted(): { readonly additionalContext: string } | undefined {
		this._currentTurn.value?.timingRecorder?.markMilestone?.('promptHook');
		const additionalContext = this._takePromptContext();
		return additionalContext ? { additionalContext } : undefined;
	}

	/** What the host adds to the next prompt besides the user's message. Taken once, for the prompt it goes out with. */
	private _takePromptContext(): string | undefined {
		const parts = [
			...(this._hostInstructions ?? []),
			...(this._pendingSnapshotReminder ? [this._pendingSnapshotReminder] : []),
			// Changes the user undid since the agent's last tool result.
			...this._discardedEditNotes,
		];
		if (this._hostInstructions?.length) {
			this._forgetHostInstructionsHandOut();
			this._hostInstructionsHandedOutTo = this._currentTurn.value;
		}
		this._hostInstructions = undefined;
		this._pendingSnapshotReminder = undefined;
		this._discardedEditNotes = [];
		return parts.length > 0 ? parts.join('\n\n') : undefined;
	}

	private _forgetHostInstructionsHandOut(): void {
		this._hostInstructionsHandedOutTo = undefined;
		this._hostInstructionsEchoes = [];
	}

	/**
	 * The host instructions have reached the agent when the runtime has accepted the prompt that took them and
	 * has echoed it, in any order. `event` is the one that just happened in `turn`: the runtime accepted its
	 * prompt, as `messageId` when it gives one, or echoed the root message `messageId`.
	 */
	private _confirmHostInstructions(turn: CopilotTurn, event: 'accepted' | 'echoed', messageId: string | undefined): void {
		if (event === 'accepted') {
			this._acceptedPrompt = { turn, messageId };
		} else if (this._hostInstructionsHandedOutTo === turn) {
			this._hostInstructionsEchoes.push(messageId);
		}
		const prompt = this._acceptedPrompt;
		if (this._hostInstructionsHandedOutTo !== turn || prompt?.turn !== turn) {
			return;
		}
		// Without an id, the prompt is the root message of the turn it started.
		if (prompt.messageId === undefined ? this._hostInstructionsEchoes.length > 0 : this._hostInstructionsEchoes.includes(prompt.messageId)) {
			this._forgetHostInstructionsHandOut();
			this._onHostInstructionsDelivered?.();
		}
	}

	/**
	 * A managed hook policy keeps the runtime from calling the prompt hook, so what the hook would add rides the
	 * prompt itself, as a steering message's reminder does.
	 */
	private _withPromptContextFallback(prompt: string): string {
		const context = this._sdkHookCallbacksMayBeSuppressed ? this._takePromptContext() : undefined;
		return context ? `${prompt}\n\n<reminder>\n${context}\n</reminder>` : prompt;
	}

	async reloadExtensions(): Promise<void> {
		this._logService.info(`[Copilot:${this.sessionId}] Reloading extensions`);
		this._recordRuntimeMutation('extensionsReload');
		await this._wrapper.session.rpc.extensions.reload();
		this._logService.info(`[Copilot:${this.sessionId}] Extensions reloaded`);
	}

	async reconcileExtensions(): Promise<void> {
		await this._awaitControlPlaneRpc('rpc.extensions.reconcile', this._wrapper.session.rpc.extensions.reconcile());
	}

	/**
	 * Applies a workspace-trust change to this session's project extensions. The SDK consults the launch provider only
	 * when it starts an extension, so: a running extension whose launch lost trust is stopped by a reload, which
	 * relaunches only those still allowed, and refused (`failed`) ones are retried once trust expands.
	 * Sessions without affected project extensions are left alone. Throws only when a revocation fails; a failed retry
	 * leaves refused extensions refused, and is logged.
	 */
	async reconcileProjectExtensionsAfterTrustChange(reconciliation: ICopilotProjectExtensionTrustReconciliation): Promise<void> {
		if (!reconciliation.expanded && reconciliation.revokedExtensionNames.size === 0) {
			return;
		}
		const run = this._reconcileProjectExtensionsAfterTrustChange(reconciliation, this._wrapper);
		this._projectExtensionTrustReconciliations.add(run);
		try {
			await run;
		} finally {
			this._projectExtensionTrustReconciliations.delete(run);
		}
	}

	private async _reconcileProjectExtensionsAfterTrustChange(reconciliation: ICopilotProjectExtensionTrustReconciliation, wrapper: CopilotSessionWrapper): Promise<void> {
		// Configuration refresh resumes the same SDK session in a new runtime, which RPCs addressed to this one would reach.
		const isCurrent = () => !this._store.isDisposed && !this._retiring && this._wrapper === wrapper && wrapper.lifecycleState === 'active';
		const revokedNames = reconciliation.revokedExtensionNames;
		// Once the session retires or moves to a new runtime, disconnecting the old one stops the extensions it ran.
		if (!isCurrent()) {
			return;
		}
		let inventory: ICopilotRuntimeExtensionInventory;
		try {
			inventory = await this._listRuntimeExtensions(wrapper);
		} catch (error) {
			if (!isCurrent()) {
				return;
			}
			// Without the inventory, a revoked extension may still run here.
			if (revokedNames.size > 0) {
				throw new CopilotProjectExtensionRevocationError(revokedNames, error);
			}
			this._logService.warn(`[Copilot:${this.sessionId}] Skipping the retry of refused project extensions after workspace trust expanded: ${getErrorMessage(error)}`);
			return;
		}
		if (!isCurrent()) {
			return;
		}
		// The runtime names a project extension after its folder, as the policy recorded its revoked launch.
		const revoked = inventory.extensions.filter(extension => isActiveProjectExtension(extension) && revokedNames.has(extension.name));
		// A row this host couldn't read may be a revoked extension.
		if (revoked.length || (revokedNames.size > 0 && !inventory.complete)) {
			const confirmed = await this._stopRevokedProjectExtensions(revoked, inventory.complete, revokedNames, wrapper, isCurrent);
			if (!confirmed) {
				return;
			}
			if (!reconciliation.expanded || !isCurrent()) {
				return;
			}
			inventory = confirmed;
		}
		if (!reconciliation.expanded || !inventory.extensions.some(extension => extension.source === 'project' && extension.status === 'failed')) {
			return;
		}
		// Host-only and not persisted: it retries refused launches under the session's current enablement, and leaves
		// running extensions alone.
		this._logService.info(`[Copilot:${this.sessionId}] Reconciling extensions after workspace trust expanded`);
		try {
			await this._awaitControlPlaneRpc('rpc.extensions.reconcile', wrapper.session.rpc.extensions.reconcile());
		} catch (error) {
			// The runtime also reports extensions the launch provider still refuses as a failure; they stay refused.
			if (isCurrent()) {
				this._logService.warn(`[Copilot:${this.sessionId}] Retrying refused project extensions after workspace trust expanded did not complete: ${getErrorMessage(error)}`);
			}
		}
	}

	/**
	 * Reloads extensions to stop `revoked`, the running project extensions whose workspace trust was revoked, and confirms
	 * that none of their processes still runs in a complete inventory: a same-named extension that trust still covers
	 * relaunches in a new process. `revokedComplete` is false when the inventory `revoked` came from had a row this host
	 * couldn't read. Retries the reload once, then throws. Returns the confirming inventory, or `undefined` once the
	 * session retires, as its teardown disconnects it.
	 */
	private async _stopRevokedProjectExtensions(revoked: readonly ICopilotRuntimeExtension[], revokedComplete: boolean, revokedNames: ReadonlySet<string>, wrapper: CopilotSessionWrapper, isCurrent: () => boolean): Promise<ICopilotRuntimeExtensionInventory | undefined> {
		const revokedPids = new Set(revoked.flatMap(extension => extension.pid === undefined ? [] : [extension.pid]));
		// Without its process, or its row, a revoked extension can't be told apart from a same-named one listed after a
		// failed reload. After a reload that succeeded, that one is a relaunch.
		const hasUnidentified = !revokedComplete || revoked.some(extension => extension.pid === undefined);
		let failure: unknown;
		for (let attempt = 0; attempt < 2; attempt++) {
			if (!isCurrent()) {
				return undefined;
			}
			this._logService.info(`[Copilot:${this.sessionId}] Reloading extensions after workspace trust was revoked for ${[...revokedNames].join(', ')}`);
			this._recordRuntimeMutation('extensionsReload');
			let reloaded = true;
			try {
				await this._awaitControlPlaneRpc('rpc.extensions.reload', wrapper.session.rpc.extensions.reload());
			} catch (error) {
				reloaded = false;
				failure = error;
				this._logService.warn(`[Copilot:${this.sessionId}] Reloading extensions after workspace trust was revoked failed; checking whether they stopped: ${getErrorMessage(error)}`);
			}
			if (!isCurrent()) {
				return undefined;
			}
			let inventory: ICopilotRuntimeExtensionInventory | undefined;
			try {
				inventory = await this._settledRuntimeExtensions(wrapper, revokedNames, isCurrent);
			} catch (error) {
				failure = error;
				continue;
			}
			if (!inventory) {
				return undefined;
			}
			// A same-named extension that trust still covers relaunches in a new process; one without a process can't be told apart.
			const runsRevoked = (extension: ICopilotRuntimeExtension) => (extension.status === 'running' || extension.status === 'starting')
				&& (extension.pid === undefined ? extension.source === 'project' && revokedNames.has(extension.name) : revokedPids.has(extension.pid));
			const mayRunUnidentified = !reloaded && hasUnidentified;
			const stillRunning = inventory.extensions.filter(extension => runsRevoked(extension)
				|| (mayRunUnidentified && isActiveProjectExtension(extension) && revokedNames.has(extension.name)));
			if (inventory.complete && stillRunning.length === 0) {
				return inventory;
			}
			if (!inventory.complete) {
				failure = new Error('the runtime reported an extension this host could not read');
			} else {
				failure = new Error(`${stillRunning.map(extension => extension.id).join(', ')} still running`);
			}
		}
		throw new CopilotProjectExtensionRevocationError(revokedNames, failure);
	}

	/** Lists extensions, briefly waiting while one with a revoked name is starting without a process to tell which it is. */
	private async _settledRuntimeExtensions(wrapper: CopilotSessionWrapper, revokedNames: ReadonlySet<string>, isCurrent: () => boolean): Promise<ICopilotRuntimeExtensionInventory | undefined> {
		const unidentified = (inventory: ICopilotRuntimeExtensionInventory) => inventory.extensions.some(extension => extension.source === 'project' && extension.status === 'starting' && extension.pid === undefined && revokedNames.has(extension.name));
		let inventory = await this._listRuntimeExtensions(wrapper);
		// Later reads only get what remains of the wait, so a runtime that answers slowly can't stretch it.
		const deadline = Date.now() + PROJECT_EXTENSION_SETTLE_MS;
		while (isCurrent() && unidentified(inventory) && deadline - Date.now() > PROJECT_EXTENSION_SETTLE_POLL_MS) {
			await timeout(PROJECT_EXTENSION_SETTLE_POLL_MS);
			if (!isCurrent()) {
				break;
			}
			const next = await raceTimeout(this._listRuntimeExtensions(wrapper), Math.max(0, deadline - Date.now()));
			if (!next) {
				break;
			}
			inventory = next;
		}
		return isCurrent() ? inventory : undefined;
	}

	/**
	 * Build a read-only reminder naming each host-created snapshot attachment
	 * (pasted content, unsaved editor, git: diff, …) so the model treats the
	 * on-disk copy as read-only context and does not edit it (#331154). Returns
	 * `undefined` when no attachment is a snapshot. The read-only signal rides
	 * the prompt (as `additionalContext` on the main turn, a `<reminder>` note
	 * on steering) rather than the attachment, because the runtime drops a file
	 * attachment's `displayName` for text snapshots.
	 */
	private _attachmentReminder(attachments: readonly MessageAttachment[] | undefined, readonlySnapshotPaths?: readonly string[], extraBlockedPaths?: readonly string[]): string | undefined {
		const parts = [this._snapshotReadonlyReminder(attachments, readonlySnapshotPaths), this._sandboxBlockedAttachmentReminder(attachments, extraBlockedPaths)].filter(isDefined);
		return parts.length ? parts.join('\n\n') : undefined;
	}

	/**
	 * Names attachments the effective sandbox policy keeps unreadable (a denied path, or
	 * outside a managed read-only list), so the model tells the user the policy blocks
	 * them instead of asking the user to change a policy they may not control.
	 */
	private _sandboxBlockedAttachmentReminder(attachments: readonly MessageAttachment[] | undefined, extraBlockedPaths?: readonly string[]): string | undefined {
		const { blocked: attachedBlocked, containsWritable } = this._sandbox.getUnreadableAttachments(attachments);
		const blocked = extraBlockedPaths?.length ? [...new Set([...attachedBlocked, ...extraBlockedPaths])] : attachedBlocked;
		if (!blocked.length && !containsWritable.length) {
			return undefined;
		}
		this._logService.info(`[Copilot:${this.sessionId}] Sandbox keeps ${blocked.length} attachment(s) unreadable by policy and ${containsWritable.length} folder(s) containing a writable folder ungranted`);
		const parts: string[] = [];
		if (blocked.length) {
			parts.push('The sandbox policy for this session does not allow reading the following attached paths, '
				+ 'because they are denied or outside the read-only paths set by the sandbox policy:\n'
				+ blocked.map(path => `- ${path}`).join('\n')
				+ '\nIf you need their contents, tell the user that the sandbox policy blocks access to them and ask them to paste the relevant content instead. '
				+ 'Do not ask the user to change the sandbox policy, which may be managed by their organization.');
		}
		if (containsWritable.length) {
			parts.push('The following attached folders contain the session\'s working directory or another writable folder, '
				+ 'so the sandbox does not make them readable as a whole, which could make that folder read-only:\n'
				+ containsWritable.map(path => `- ${path}`).join('\n')
				+ '\nFiles inside the writable folders stay readable. If you need other files in these folders, ask the user to attach those files or subfolders directly. '
				+ 'Do not ask the user to change the sandbox policy.');
		}
		return parts.join('\n\n');
	}

	private _snapshotReadonlyReminder(attachments: readonly MessageAttachment[] | undefined, resolvedPaths?: readonly string[]): string | undefined {
		let paths: readonly string[];
		if (resolvedPaths !== undefined) {
			paths = resolvedPaths;
		} else {
			if (!attachments?.length) {
				return undefined;
			}
			const collected: string[] = [];
			for (const attachment of attachments) {
				if (attachment.type !== MessageAttachmentKind.Resource || !isHostSnapshotAttachment(attachment)) {
					continue;
				}
				const uri = URI.parse(attachment.uri);
				collected.push(this._sdkAttachmentPath(uri));
			}
			paths = collected;
		}
		if (paths.length === 0) {
			return undefined;
		}
		return 'The following attached files are read-only snapshots of content the user shared '
			+ '(pasted text, an unsaved editor, or a diff view) and must not be edited:\n'
			+ paths.map(path => `- ${path}`).join('\n');
	}

	private _canSendTurn(turn: CopilotTurn | undefined, abortToken: CancellationToken): boolean {
		if (this._currentTurn.value !== turn) {
			this._logService.info(`[Copilot:${this.sessionId}] Turn changed during preparation; dropping send: turnId=${turn?.id}`);
			return false;
		}
		if (abortToken.isCancellationRequested) {
			this._logService.info(`[Copilot:${this.sessionId}] Turn cancelled during preparation; dropping send: turnId=${turn?.id}`);
			this.discardActiveTurn();
			return false;
		}
		return true;
	}

	private _assertScopedGitHubCredential(): void {
		if (this.usesScopedGitHubCredentials && !this._launchPlan.githubCredentials.token) {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The captured Copilot credential has expired');
		}
	}

	/** Clears recovery eligibility before execution; preflight alone must leave the backing recoverable. */
	private async _executeSdkOperation<T>(operation: () => Promise<T>, turn: CopilotTurn | undefined, abortToken: CancellationToken, providerCall?: CopilotTurn): Promise<CopilotSdkExecutionOutcome<T>> {
		const recorder = turn?.timingRecorder;
		const execute = async (): Promise<T> => {
			this._assertScopedGitHubCredential();
			providerCall?.markProviderCallPending();
			try {
				const value = await operation();
				providerCall?.markProviderCallResolved();
				return value;
			} catch (error) {
				providerCall?.markProviderCallRejected();
				throw error;
			}
		};
		const execution = await measureAgentProviderOperation(recorder, 'execution', async () => {
			if (!this._canSendTurn(turn, abortToken)) {
				return undefined;
			}
			if (!this._sdkExecutionStarted) {
				const marker = await measureAgentProviderOperation(recorder, 'executionMarker', () => allowCopilotSdkExecution(this._sessionDataService, this._storageUri, this.sessionId, this._logService));
				if (!this._canSendTurn(turn, abortToken)) {
					if (marker !== undefined) {
						await measureAgentProviderOperation(recorder, 'executionMarker', () => restoreDeferredCopilotSdkExecution(this._sessionDataService, this._storageUri, marker));
					}
					return undefined;
				}
				this._sdkExecutionStarted = true;
			}
			// Serialize marker changes and dispatch, but let SDK operations finish concurrently.
			return { result: execute() };
		}, this._sdkExecutionSequencer);
		return execution ? { kind: 'executed', value: await execution.result } : { kind: 'skipped' };
	}

	private _getChronicleReindexDisabledMessage(command: string, input: string): string | undefined {
		if (command.toLowerCase() === 'chronicle' && /^reindex(?:\s|$)/.test(input.trimStart())
			&& !isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService)) {
			return localize('copilotSlashCommand.reindexRequiresUsageTelemetry', "Session reindexing is unavailable when usage telemetry is off because it can upload past sessions to GitHub.");
		}
		return undefined;
	}

	private async _send(prompt: string, attachments: readonly MessageAttachment[] | undefined, mode: CopilotSdkMode | undefined, stageRecorder?: IAgentProviderSendStageRecorder, messageSource?: MessageSource, nextActionSuggestion?: INextActionSuggestionTake): Promise<void> {
		this._logService.info(`[Copilot:${this.sessionId}] sendMessage called: "${prompt.substring(0, 100)}${prompt.length > 100 ? '...' : ''}" (${attachments?.length ?? 0} attachments)`);

		// An aborted idle resets the live token; retain the pre-await token to preserve cancellation.
		const abortToken = this._abortToken;
		const sendingTurn = this._currentTurn.value;

		const rewrittenPrompt = this._rewriteMcpSkillReferences(prompt);
		let displayPrompt = rewrittenPrompt !== prompt ? prompt : undefined;
		prompt = rewrittenPrompt;
		const slashCommand = parseLeadingSlashCommand(prompt);
		if (slashCommand) {
			const disabledMessage = this._getChronicleReindexDisabledMessage(slashCommand.command, slashCommand.rest);
			if (disabledMessage) {
				this._emitSlashCommandOutput(disabledMessage);
				this._completeActiveTurn(true);
				return;
			}
		}
		if (slashCommand?.command === 'compact') {
			try {
				if (!this._canSendTurn(sendingTurn, abortToken)) {
					return;
				}
				this._inlineCompactionInFlight++;
				const execution = await this._executeSdkOperation(() => measureAgentProviderOperation(stageRecorder, 'command', () => this._wrapper.session.rpc.history.compact()), sendingTurn, abortToken)
					.finally(() => this._inlineCompactionInFlight--);
				if (execution.kind === 'skipped') {
					return;
				}
				const result = execution.value;
				// Compaction reduces the number of tokens currently occupying the context window. Report the
				// new occupancy so the context-usage widget refreshes immediately. Emitted before
				// `_completeActiveTurn` since the reducer drops usage for a non-active turn.
				const usedTokens = result.contextWindow?.currentTokens;
				if (typeof usedTokens === 'number') {
					// `session.compaction_complete` has already folded the summarization call's
					// cost into the turn by the time this RPC resolves; refresh the session total
					// so the report carries both.
					await this._refreshSessionUsageMetrics();
					const copilotUsage = this._parentCopilotUsageMeta();
					// This emit replaces the turn's usage in the reducer, so carry the
					// whole-turn token totals accumulated so far too.
					const turnTokenTotals = this._currentTurn.value?.tokenTotals;
					const directTurnTokenTotals = this._currentTurn.value?.directUsage.tokenTotals;
					const directNanoAiu = this._currentTurn.value?.directUsage.copilotNanoAiu;
					const meta: UsageInfoMeta = {
						...(copilotUsage ? { copilotUsage } : {}),
						...(turnTokenTotals ? { turnTokenTotals } : {}),
						...(directTurnTokenTotals ? { directTurnTokenTotals } : {}),
						...(directNanoAiu !== undefined ? { directCopilotUsage: { totalNanoAiu: directNanoAiu } } : {}),
					};
					this._emitAction({
						type: ActionType.ChatUsage,
						turnId: this._turnId,
						usage: {
							inputTokens: usedTokens,
							outputTokens: 0,
							model: this._lastSeenModelId,
							...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
						},
					}, undefined, true);
				}
				this.emitInitialMarkdown(localize('copilotAgent.compactionCompleted', "Compaction completed"), true);
			} catch (err) {
				if (getErrorMessage(err).toLowerCase().includes('nothing to compact')) {
					this.emitInitialMarkdown(localize('copilotAgent.compactionCompleted', "Compaction completed"), true);
					this._completeActiveTurn(true);
					return;
				}
				this._logService.error(err, `[Copilot:${this.sessionId}] rpc.history.compact failed`);
				throw err;
			}
			// `/compact` is handled inline via the history RPC rather than by
			// driving an SDK turn, so the SDK never fires `onIdle` to close the
			// turn. Complete the turn here so the session returns to idle
			// instead of spinning forever.
			this._completeActiveTurn(true);
			return;
		}
		const configAction = slashCommand ? resolveCopilotConfigSlashCommandOnSend(slashCommand.command, slashCommand.rawRest) : undefined;
		if (configAction) {
			// Workbench config-action command (permission/mode toggle, e.g.
			// `/autopilot <prompt>`, `/plan`, `/yolo`). The config is applied
			// client-side on accept via the session provider; here we re-apply the
			// mode for this turn (belt-and-suspenders) and strip the command token
			// so it is not dispatched to the runtime as a runtime command.
			// `autoApprove` changes are already reflected in the session config and
			// applied by `syncPermissionMode('turn-start')` below.
			const sdkMode = toCopilotSdkMode(configAction.applyConfig[SessionConfigKey.Mode]);
			if (sdkMode) {
				mode = sdkMode;
			}
			prompt = configAction.strippedPrompt;
		} else if (slashCommand) {
			// The runtime lists and runs commands once the extensions that start with the session have started.
			// Each of them asks to start first, so that request must be answerable in this turn.
			if (sendingTurn) {
				this._markPermissionPromptsReady(sendingTurn);
			}
			const runtimeSlashCommand = await measureAgentProviderOperation(stageRecorder, 'command', () => this._slashCommandProvider.resolveSlashCommand(slashCommand.command));
			if (!this._canSendTurn(sendingTurn, abortToken)) {
				return;
			}
			// TEMPORARY WORKAROUND (#8837): route built-in /fleet via fleet.start to keep the AHP turn open; this bypasses commands.invoke telemetry/gating and should be removed once invoke returns agent-prompt.
			if (runtimeSlashCommand && runtimeSlashCommand.kind === 'builtin' && runtimeSlashCommand.name === 'fleet') {
				await this._startFleet(slashCommand.rest, attachments, mode, abortToken, stageRecorder);
				return;
			}
			// Skills are routed through `commands.invoke` like every other runtime
			// command rather than passed through as raw prompt text. A skill with
			// `disable-model-invocation: true` is intentionally omitted from the
			// runtime's own model-facing skill listing, so the model itself would
			// never recognize a bare `/name` in the prompt and load it. `commands.invoke`
			// is the host-directed path that deterministically loads the skill
			// regardless of that model-invocation gating (see #331477).
			if (runtimeSlashCommand) {
				const invocation = runtimeSlashCommand.getInvocation?.(slashCommand.rawRest) ?? {
					name: runtimeSlashCommand.name,
					...(slashCommand.rawRest.length > 0 ? { input: slashCommand.rawRest } : {}),
				};
				// Apply the effective mode before invoking the runtime command so it runs
				// under the correct SDK mode (issue #8837). An `agent-prompt` result may
				// override the mode; that override is applied again before `session.send`.
				await this.applyMode(mode, stageRecorder);
				if (!this._canSendTurn(sendingTurn, abortToken)) {
					return;
				}
				let result: Awaited<ReturnType<CopilotSession['rpc']['commands']['invoke']>>;
				const commandProgressMessage = runtimeSlashCommand.getProgressMessage?.(slashCommand.rawRest);
				const showCommandProgressImmediately = commandProgressMessage && runtimeSlashCommand.showProgressImmediately?.(slashCommand.rawRest);
				if (showCommandProgressImmediately) {
					this._publishActivity('command', commandProgressMessage);
				}
				const commandProgressScheduler = commandProgressMessage && !showCommandProgressImmediately
					? new RunOnceScheduler(() => {
						if (this._currentTurn.value === sendingTurn && !abortToken.isCancellationRequested) {
							this._publishActivity('command', commandProgressMessage);
						}
					}, 1000)
					: undefined;
				commandProgressScheduler?.schedule();
				try {
					const execution = await this._executeSdkOperation(() => measureAgentProviderOperation(stageRecorder, 'command', async (): Promise<typeof result> => {
						const disabledMessage = this._getChronicleReindexDisabledMessage(invocation.name, invocation.input ?? '');
						if (disabledMessage) {
							return { kind: 'text', text: disabledMessage };
						}
						return await runtimeSlashCommand.invoke?.(slashCommand.rawRest) ?? this._wrapper.session.rpc.commands.invoke(invocation);
					}), sendingTurn, abortToken);
					if (execution.kind === 'skipped') {
						return;
					}
					result = execution.value;
				} catch (err) {
					const message = getErrorMessage(err);
					const commandErrorPrefix = 'Request session.commands.invoke failed with message: ';
					const commandError = message.startsWith(commandErrorPrefix)
						? new Error(message.slice(commandErrorPrefix.length), { cause: err })
						: err instanceof Error ? err : new Error(message, { cause: err });
					const errorOutput = await runtimeSlashCommand.getErrorOutput?.(slashCommand.rest, commandError);
					if (errorOutput) {
						this._logService.trace(`[Copilot:${this.sessionId}] rpc.commands.invoke(${slashCommand.command}) returned command guidance`);
						this._emitMarkdownDelta(renderCopilotSlashCommandOutput(errorOutput), undefined, true);
						this._completeActiveTurn(true);
						return;
					}
					this._logService.error(err, `[Copilot:${this.sessionId}] rpc.commands.invoke(${slashCommand.command}) failed`);
					throw commandError;
				} finally {
					commandProgressScheduler?.dispose();
					this._publishActivity('command', undefined);
				}
				const output = await runtimeSlashCommand.getOutput?.(slashCommand.rest, result);
				const renderedOutput = output ? renderCopilotSlashCommandOutput(output) : undefined;
				const outputMeta = output?.kind === 'link' && output.openInEditor
					? toSlashCommandResourceMeta(output.resource, output.preview === true)
					: undefined;
				switch (result.kind) {
					case 'text':
						this._emitSlashCommandOutput(renderedOutput ?? (result.markdown === true ? result.text : escapeMarkdownSyntaxTokens(result.text)), outputMeta);
						break;
					case 'completed': {
						const message = renderedOutput ?? result.message;
						if (message) {
							this._emitSlashCommandOutput(message, outputMeta);
						}
						break;
					}
					case 'agent-prompt': {
						const runtimeMode = toCopilotSdkMode(result.mode);
						if (runtimeMode) {
							mode = runtimeMode;
						}
						// A skill's display prompt is only its qualified runtime name, which
						// can differ from what the user sent (`/act-on-feedback` resolves to
						// `/VS Code Synced Data:act-on-feedback`). The SDK persists it as the
						// message, so keep the sent text for history to match the live turn.
						displayPrompt ??= runtimeSlashCommand.kind === 'skill' ? prompt : result.displayPrompt;
						prompt = result.prompt;
						break;
					}
					case 'select-subcommand':
						this._emitMarkdownDelta(localize(
							'copilotSlashCommand.selectSubcommandResult',
							"The /{0} command requires selecting a subcommand. Available options: {1}",
							result.command,
							result.options.map(option => option.name).join(', '),
						), undefined, true);
						break;
					default:
						// The runtime can be newer than these compiled SDK types, so an
						// unknown kind must be logged rather than silently swallowed (the
						// turn would otherwise complete with no user-facing output).
						this._logService.warn(`[Copilot:${this.sessionId}] Unhandled slash command result kind: ${(result as { kind: string }).kind}`);
						break;
				}
				if (result.runtimeSettingsChanged === true) {
					this._slashCommandProvider.clearCache();
				}
				if (result.kind !== 'agent-prompt') {
					this._completeActiveTurn(true);
					return;
				}
			}
		}

		const { attachments: sdkAttachments, completionReferences, readonlySnapshotPaths, blockedSourcePaths, requireSandboxDenial } = await measureAgentProviderOperation(stageRecorder, 'attachments', () => this._toSdkAttachments(attachments));
		if (sendingTurn?.completionReferences.length) {
			sendingTurn.completionReferences = completionReferences;
		}
		if (!this._canSendTurn(sendingTurn, abortToken)) {
			return;
		}
		this._pendingSnapshotReminder = this._attachmentReminder(attachments, readonlySnapshotPaths, blockedSourcePaths);

		await this._prepareSdkTurn(mode, stageRecorder, requireSandboxDenial);
		if (!this._canSendTurn(sendingTurn, abortToken)) {
			return;
		}
		const traceContext = this._otelService.getSessionTraceContext(this.sessionId, this.resourceUri.toString());
		const execution = await this._executeSdkOperation(() => this._otelService.withTraceContext(traceContext, () => {
			stageRecorder?.mark('modelResponse');
			return this._measureSdkSend(sendingTurn, stageRecorder, async () => {
				this._startSessionSync?.(this._wrapper.session, this._wrapperDisposables);
				if (!this._environmentService.isBuilt && prompt === '$error') {
					await this._wrapper.session.rpc.sendMessages({
						messages: [{ prompt }],
						requestHeaders: { Authorization: '******' },
					});
					return undefined;
				} else {
					// The message is still recorded as the user sent it.
					const sdkPrompt = this._withPromptContextFallback(prompt);
					const sent = sdkPrompt !== prompt ? { prompt: sdkPrompt, displayPrompt: displayPrompt ?? prompt } : { prompt, ...(displayPrompt ? { displayPrompt } : {}) };
					// Next Action Prediction counts only a person's messages.
					if (messageSource === undefined) {
						this._nextActionPrediction?.beforeSend(nextActionSuggestion);
					}
					return await this._wrapper.session.send({ ...sent, attachments: sdkAttachments?.length ? sdkAttachments : undefined, ...toCopilotMessageSourceOptions(messageSource, sendingTurn?.id) });
				}
			});
		}), sendingTurn, abortToken, sendingTurn);
		if (execution.kind === 'skipped') {
			return;
		}
		if (messageSource === undefined && typeof execution.value === 'string') {
			this._nextActionPrediction?.sent(nextActionSuggestion, execution.value);
		}
		this._logService.info(`[Copilot:${this.sessionId}] session.send() returned`);
		if (sendingTurn && typeof execution.value === 'string') {
			sendingTurn.sentMessageId = execution.value;
			this._confirmHostInstructions(sendingTurn, 'accepted', execution.value);
			if (this._earlyPromptBlock?.messageId === execution.value) {
				this._showPromptBlock(sendingTurn, this._earlyPromptBlock.reason);
				this._earlyPromptBlock = undefined;
			}
		}
	}

	private _rewriteMcpSkillReferences(prompt: string): string {
		return prompt.replace(/(?<!\S)\/\S+/g, reference => {
			const name = this._mcpCustomizations.skillNameForPublishedName(reference.slice(1));
			return name ? `/${name}` : reference;
		});
	}

	private async _measureSdkSend<T>(turn: CopilotTurn | undefined, recorder: IAgentProviderSendStageRecorder | undefined, operation: () => Promise<T>): Promise<T> {
		if (turn) {
			turn.sdkSendInvoked = true;
		}
		this._hasSentTurn = true;
		recorder?.markMilestone?.('sdkSend');
		try {
			const result = await measureAgentProviderOperation(recorder, 'sdkSend', operation);
			recorder?.markMilestone?.('sdkSendReturned');
			return result;
		} catch (error) {
			recorder?.markMilestone?.('sdkSendRejected');
			throw error;
		}
	}

	private _syncObservedMcpServerEnablement(serverName: string, previousEnabled: boolean | undefined, enabled: boolean): void {
		if (previousEnabled === undefined || previousEnabled === enabled) {
			return;
		}
		const server = this._mcpCustomizations.customizationForServer(serverName);
		if (!server) {
			this._logService.warn(`[Copilot:${this.sessionId}] Cannot record observed enablement for unknown MCP server ${serverName}`);
			return;
		}
		if (readCustomizationDiscoveryMeta(server)?.defaultEnabled !== undefined) {
			// A confirmed SDK configuration change updates inheritance, not host-owned intent.
			this._hostMcpServerEnablement.delete(serverName);
			this._mcpCustomizations.applyOne({ name: serverName, state: this._mcpCustomizations.stateForServer(serverName) ?? server.state, enabled, defaultEnabled: enabled });
			return;
		}
		const desired = this._getDesiredMcpServerEnablementByName().get(serverName);
		if (desired === undefined || desired === enabled) {
			return;
		}
		this._observedMcpEnablementOverrides.set(serverName, enabled);
		this._emitAction({
			type: ActionType.SessionCustomizationToggled,
			id: server.id,
			enablement: withCustomizationEnablement(
				server.enablement,
				CustomizationEnablementKind.Global,
				{ kind: CustomizationEnablementKind.Global, enabled },
			),
		});
	}

	private async _refreshObservedMcpServerEnablement(serverName: string, previousEnabled: boolean | undefined): Promise<void> {
		const requestVersion = (this._mcpObservedEnablementRequestVersions.get(serverName) ?? 0) + 1;
		this._mcpObservedEnablementRequestVersions.set(serverName, requestVersion);
		while (!this.isDisposed) {
			const lifecycleVersion = this._mcpLifecycleVersion;
			const { servers } = await this._wrapper.session.rpc.mcp.listConfigured();
			if (this.isDisposed || requestVersion !== this._mcpObservedEnablementRequestVersions.get(serverName)) {
				return;
			}
			if (lifecycleVersion !== this._mcpLifecycleVersion) {
				continue;
			}
			const server = servers.find(server => server.name === serverName);
			if (!server) {
				return;
			}
			this._mcpConfiguredEnablement.set(serverName, server.enabled);
			if (this._expectedMcpEnablementChanges.get(serverName) === server.enabled) {
				this._expectedMcpEnablementChanges.delete(serverName);
			} else {
				this._syncObservedMcpServerEnablement(serverName, previousEnabled, server.enabled);
			}
			return;
		}
	}

	async resume(turnId: string, mode?: CopilotSdkMode, senderClientId?: string, clientType = AgentHostClientType.Unknown, clientContext = createUnknownAgentHostClientTelemetryContext(clientType), agentMergeTurn = false, stageRecorder?: IAgentProviderSendStageRecorder): Promise<void> {
		this._assertScopedGitHubCredential();
		this._resetAbortToken();
		const abortToken = this._abortToken;
		this.resetTurnState(turnId, senderClientId, clientType, clientContext);
		this._agentMergeTurn = agentMergeTurn;
		this._turnStartCheckpoint = undefined;
		const turn = this._currentTurn.value;
		if (turn) {
			turn.timingRecorder = stageRecorder;
		}
		if (this._tryContinueDevelopmentRecoverableError(turnId)) {
			return;
		}
		this._resumingTurnAwaitingProviderStart = turn;
		turn?.markProviderCallPending();
		try {
			await this._prepareSdkTurn(mode, stageRecorder);
			if (!this._canSendTurn(turn, abortToken)) {
				return;
			}
			const traceContext = this._otelService.getSessionTraceContext(this.sessionId, this.resourceUri.toString());
			const execution = await this._executeSdkOperation(
				() => this._otelService.withTraceContext(traceContext, () => this._measureSdkSend(turn, stageRecorder, () => this._wrapper.session.rpc.sendMessages({ messages: [] }))),
				turn, abortToken,
			);
			if (execution.kind === 'skipped') {
				return;
			}
			turn?.markProviderCallResolved();
			this._logService.info(`[Copilot:${this.sessionId}] zero-message continuation returned`);
		} catch (error) {
			if (this._resumingTurnAwaitingProviderStart === turn) {
				this._resumingTurnAwaitingProviderStart = undefined;
			}
			if (turn && this._currentTurn.value === turn) {
				turn.markProviderCallRejected();
				this._clearActiveTurn();
			}
			throw error;
		}
	}

	private _tryStartDevelopmentRecoverableError(prompt: string): boolean {
		if (!this._developmentErrorInjectionEnabled) {
			return false;
		}
		const match = /^\$error-ui(?<tool>-tool)?(?::(?<count>[1-9]))?$/.exec(prompt);
		const turn = this._currentTurn.value;
		if (!match || !turn) {
			return false;
		}
		const totalFailures = match.groups?.count ? Number(match.groups.count) : 1;
		this._developmentRecoverableError = {
			turnId: turn.id,
			remainingFailures: totalFailures - 1,
			totalFailures,
		};
		this._hostInstructions = undefined;
		this._pendingSnapshotReminder = undefined;
		if (match.groups?.tool) {
			this._emitDevelopmentCompletedToolCall(turn);
		}
		this._emitDevelopmentRecoverableError(turn, 1, totalFailures);
		return true;
	}

	private _tryContinueDevelopmentRecoverableError(turnId: string): boolean {
		const state = this._developmentRecoverableError;
		const turn = this._currentTurn.value;
		if (!state || state.turnId !== turnId || !turn) {
			return false;
		}
		if (state.remainingFailures > 0) {
			const attempt = state.totalFailures - state.remainingFailures + 1;
			state.remainingFailures--;
			this._emitDevelopmentRecoverableError(turn, attempt, state.totalFailures);
			return true;
		}
		this._developmentRecoverableError = undefined;
		this._emitMarkdownDelta(localize('copilotAgent.developmentRecoverableErrorRecovered', "Recovered after {0} injected failure(s).", state.totalFailures), undefined, true);
		this._completeActiveTurn(true);
		return true;
	}

	private _emitDevelopmentRecoverableError(turn: CopilotTurn, attempt: number, totalFailures: number): void {
		this._emitAction({
			type: ActionType.ChatError,
			turnId: turn.id,
			duration: turn.duration,
			part: createErrorResponsePart({
				errorType: 'developmentRecoverableError',
				message: localize('copilotAgent.developmentRecoverableError', "Injected recoverable development error ({0}/{1}).", attempt, totalFailures),
			}, true),
		});
		this._clearActiveTurn();
	}

	private _emitDevelopmentCompletedToolCall(turn: CopilotTurn): void {
		const toolCallId = `${turn.id}-development-tool`;
		this._emitAction({
			type: ActionType.ChatToolCallStart,
			turnId: turn.id,
			toolCallId,
			toolName: 'view',
			displayName: 'Read',
			intention: 'Read README.md before the injected failure',
		});
		this._emitAction({
			type: ActionType.ChatToolCallReady,
			turnId: turn.id,
			toolCallId,
			invocationMessage: 'Reading README.md',
			toolInput: '{"path":"README.md"}',
			confirmed: ToolCallConfirmationReason.NotNeeded,
		});
		this._emitAction({
			type: ActionType.ChatToolCallComplete,
			turnId: turn.id,
			toolCallId,
			result: {
				success: true,
				pastTenseMessage: 'Read README.md',
				content: [{ type: ToolResultContentType.Text, text: 'Captured tool output before the injected failure.' }],
			},
		});
	}

	/**
	 * Applies the per-turn SDK configuration shared by every operation that starts
	 * an agent loop (normal `session.send` and the `/fleet` start path): agent mode,
	 * permission mode, Assisted permissions instructions, sandbox, shell init script,
	 * and MCP enablement. Permission and sandbox failures prevent the turn from starting.
	 */
	private async _prepareSdkTurn(mode: CopilotSdkMode | undefined, recorder?: IAgentProviderSendStageRecorder, rejectSandboxPolicyConflicts = false): Promise<void> {
		const turn = this._currentTurn.value;
		const abortToken = this._abortToken;
		this._assertScopedGitHubCredential();
		await this._syncImageGeneration();
		await this.applyMode(mode, recorder);
		await this.syncPermissionMode('turn-start', recorder);
		await this._syncAssistedApprovalInstructions();
		await this._sandbox.applyConfig(true, undefined, recorder, rejectSandboxPolicyConflicts);
		if (this._clientToolConfiguration && this._sandbox.playwright.needsRefresh()) {
			await this._replaceClientTools(undefined, this._lifetimeCts.token);
		}
		await this._syncShellInitScript(recorder);
		await this._reconcileMcpServerEnablement(recorder);
		if (turn && turn === this._currentTurn.value && !abortToken.isCancellationRequested) {
			this._markPermissionPromptsReady(turn);
		}
	}

	/** Lets requests that wait for a turn, such as extension consent, show their confirmation in `turn`. */
	private _markPermissionPromptsReady(turn: CopilotTurn): void {
		turn.permissionPromptsReady = true;
		this._onPermissionTurnReady.fire();
	}

	/**
	 * Temporary `/fleet` compatibility path (issue #8837): starts the SDK's fleet
	 * agent loop via the dedicated `rpc.fleet.start` RPC and keeps the AHP turn open
	 * until the SDK's terminal `session.idle`, rather than completing it as `commands.invoke`
	 * would. Remove once the runtime returns an `agent-prompt` result for `/fleet`.
	 */
	private async _startFleet(rest: string, attachments: readonly MessageAttachment[] | undefined, mode: CopilotSdkMode | undefined, abortToken: CancellationToken, recorder?: IAgentProviderSendStageRecorder): Promise<void> {
		if (attachments?.length) {
			// `rpc.fleet.start` accepts only a prompt; fail loudly rather than silently dropping attachments.
			throw new Error(localize('copilotAgent.fleet.attachmentsUnsupported', "Attachments are not supported with the /fleet command."));
		}
		const startingTurn = this._currentTurn.value;
		// `abortToken` is captured by the caller before the dispatch await (slash-command
		// resolution), so it reliably reflects an abort that raced that await: an aborted
		// `session.idle` resets the live token, so reading `this._abortToken` here could
		// observe a fresh post-abort token and miss the cancellation.
		await this._prepareSdkTurn(mode, recorder);
		// Preflight awaits several RPCs; if an abort or terminal idle raced it, do not
		// start the fleet loop at all — starting it would orphan an autonomous run.
		if (!startingTurn || this._currentTurn.value !== startingTurn) {
			this._logService.warn(`[Copilot:${this.sessionId}] fleet turn ended during preflight; not starting fleet`);
			return;
		}
		if (abortToken.isCancellationRequested) {
			this._logService.warn(`[Copilot:${this.sessionId}] aborted during fleet preflight; not starting fleet`);
			this.discardActiveTurn();
			return;
		}
		const traceContext = this._otelService.getSessionTraceContext(this.sessionId, this.resourceUri.toString());
		let result: { started: boolean };
		try {
			const execution = await this._executeSdkOperation(
				() => this._otelService.withTraceContext(traceContext, () => this._measureSdkSend(startingTurn, recorder, () => {
					this._startSessionSync?.(this._wrapper.session, this._wrapperDisposables);
					return this._wrapper.session.rpc.fleet.start(rest ? { prompt: this._withPromptContextFallback(rest) } : {});
				})),
				startingTurn, abortToken, startingTurn,
			);
			if (execution.kind === 'skipped') {
				return;
			}
			result = execution.value;
		} catch (err) {
			// A terminal `session.idle` already ended this turn while the RPC was in
			// flight — idle is authoritative, so never emit a second terminal action.
			if (!startingTurn || this._currentTurn.value !== startingTurn) {
				this._logService.warn(`[Copilot:${this.sessionId}] rpc.fleet.start rejected after its turn already ended`, err);
				return;
			}
			// An abort raced the RPC; the client already finalized the protocol turn via
			// cancellation, so drop our handle rather than surfacing another error.
			if (abortToken.isCancellationRequested) {
				this._logService.warn(`[Copilot:${this.sessionId}] rpc.fleet.start rejected after abort; discarding turn`, err);
				this.discardActiveTurn();
				return;
			}
			throw err;
		}
		if (result.started) {
			// The runtime took the fleet prompt. A fleet start returns no message id for it.
			this._confirmHostInstructions(startingTurn, 'accepted', undefined);
		}
		if (!startingTurn || this._currentTurn.value !== startingTurn) {
			// A terminal `session.idle` already ended this turn while the RPC was in flight.
			if (!result.started) {
				this._logService.warn(`[Copilot:${this.sessionId}] rpc.fleet.start returned started=false after its turn already ended`);
			}
			return;
		}
		if (abortToken.isCancellationRequested) {
			// An abort raced the RPC and left this turn `pending` (the idle handler keeps
			// pending turns open), so it will never receive a completing idle. Drop the
			// handle instead of promoting it to `running`, which would strand the chat.
			this._logService.warn(`[Copilot:${this.sessionId}] rpc.fleet.start settled after abort; discarding turn`);
			this.discardActiveTurn();
			return;
		}
		if (result.started) {
			// `fleet.start` only acknowledges activation; the SDK agent loop keeps
			// running and the existing `session.idle` handler completes this turn.
			// Promote the turn to `running` now so an abort before the first SDK event
			// tears it down instead of stranding a `pending` turn.
			startingTurn.markRunning();
			this._logService.info(`[Copilot:${this.sessionId}] rpc.fleet.start succeeded; retaining turn until session idle`);
			return;
		}
		throw new Error(localize('copilotAgent.fleet.notStarted', "Fleet could not be started."));

	}

	private async _toSdkAttachments(attachments: readonly MessageAttachment[] | undefined): Promise<{ attachments: CopilotSdkAttachment[] | undefined; completionReferences: readonly ICopilotCompletionReference[]; readonlySnapshotPaths: readonly string[]; blockedSourcePaths: readonly string[]; sandboxConfigDirty: boolean; requireSandboxDenial: boolean }> {
		const converted = await Promise.all(attachments?.map(attachment => this._toSdkAttachment(attachment)) ?? []);
		const sdkAttachments: CopilotSdkAttachment[] = [];
		const completionReferences: ICopilotCompletionReference[] = [];
		const readonlySnapshotPaths: string[] = [];
		const blockedSourcePaths: string[] = [];
		let sandboxConfigDirty = false;
		let requireSandboxDenial = false;
		for (const [index, attachment] of (attachments ?? []).entries()) {
			const entry = converted[index];
			const sdkAttachment = entry?.sdkAttachment;
			for (const reference of getCopilotCompletionReferences([attachment])) {
				completionReferences.push({ ...reference, ...(sdkAttachment ? { sdkAttachmentIndex: sdkAttachments.length } : {}) });
			}
			if (sdkAttachment) {
				sdkAttachments.push(sdkAttachment);
			}
			if (entry?.readonlySnapshotPath) {
				readonlySnapshotPaths.push(entry.readonlySnapshotPath);
			}
			if (entry?.blockedSourcePath) {
				blockedSourcePaths.push(entry.blockedSourcePath);
			}
			if (entry?.sandboxConfigDirty) {
				sandboxConfigDirty = true;
			}
			if (entry?.requireSandboxDenial) {
				requireSandboxDenial = true;
			}
		}
		if (sdkAttachments?.length) {
			this._logService.trace(`[Copilot:${this.sessionId}] Attachments: ${JSON.stringify(sdkAttachments.map(attachment => ({ type: attachment.type })))}`);
		}
		return { attachments: sdkAttachments.length ? sdkAttachments : undefined, completionReferences, readonlySnapshotPaths, blockedSourcePaths, sandboxConfigDirty, requireSandboxDenial };
	}

	getMcpSkillCommandNames(): ReadonlySet<string> {
		return this._mcpCustomizations.skillCommandNames();
	}

	async getRuntimeSlashCommands(options?: { readonly maxWaitMs?: number }): Promise<readonly RuntimeSlashCommandInfo[]> {
		try {
			return await this._slashCommandProvider.getSlashCommands(options);
		} catch (err) {
			this._logService.warn(`[Copilot:${this.sessionId}] rpc.commands.list failed`, err);
			return [];
		}
	}

	private _sdkAttachmentPath(uri: URI): string {
		const path = uri.scheme === Schemas.file || uri.scheme === this._workingDirectory?.scheme
			? this._pathMapper.toSdkPath(uri) : uri.toString();
		if (this._launchPlan.workspace?.kind !== 'virtual' || uri.scheme !== Schemas.file || path.startsWith(`${COPILOT_VIRTUAL_SESSION_STATE_PATH}/`)) {
			return path;
		}
		const id = createHash('sha256').update(uri.toString()).digest('hex');
		return `${COPILOT_VIRTUAL_SESSION_STATE_PATH}/files/attachments/${id}/${basename(uri)}`;
	}

	/**
	 * Translate a protocol {@link MessageAttachment} into the Copilot CLI SDK's `attachments` payload shape. Resource
	 * attachments map to the SDK's reference-style `file`/`directory`/`selection` variants (the
	 * {@link MessageAttachmentBase.displayKind} advisory hint controls which one). Embedded resources (e.g. inline
	 * image bytes, or unsaved editor content) map to the SDK's `blob` variant, and simple attachments with a model
	 * representation map to `text/plain` blob attachments.
	 *
	 * Any Resource attachment carrying a {@link TextSelection} (e.g. `displayKind === 'selection'` or `'symbol'`) is
	 * mapped to the SDK's `selection` variant so the range survives the round-trip — keying off the `selection` field
	 * rather than just `displayKind` avoids symbol attachments degrading to a plain file reference (#315193). For those
	 * we read the resource content from disk and slice it by the carried range (the protocol's {@link TextSelection}
	 * only carries the range, not the inline text); on read failure the selection downgrades to a plain file reference.
	 * A textual embedded resource already carries the exact inline text to send (the whole live buffer for a document,
	 * or just the selected text for a selection), so it is forwarded as-is without further slicing.
	 */
	private async _toSdkAttachment(attachment: MessageAttachment): Promise<{ readonly sdkAttachment: CopilotSdkAttachment; readonly readonlySnapshotPath?: string; readonly blockedSourcePath?: string; readonly sandboxConfigDirty?: boolean; readonly requireSandboxDenial?: boolean } | undefined> {
		if (isAgentFeedbackAnnotationsAttachment(attachment)) {
			const rendered = renderAgentFeedbackAnnotationsAttachment(attachment);
			if (!rendered) {
				return undefined;
			}
			return {
				sdkAttachment: {
					type: 'blob' as const,
					data: encodeBase64(VSBuffer.fromString(rendered)),
					mimeType: addAttachmentDisplayKindToMimeType(attachment.displayKind),
					displayName: attachment.label,
				},
			};
		}
		if (attachment.type === MessageAttachmentKind.Simple) {
			if (attachment.modelRepresentation) {
				return {
					sdkAttachment: {
						type: 'blob' as const,
						data: encodeBase64(VSBuffer.fromString(attachment.modelRepresentation)),
						mimeType: addSimpleAttachmentDisplayKindToMimeType(attachment),
						displayName: attachment.label,
					},
				};
			}
			return undefined;
		}
		if (attachment.type === MessageAttachmentKind.EmbeddedResource) {
			if (this._sandbox.isEnabled()) {
				const sourceUri = readAttachmentSourceUri(attachment);
				if (sourceUri) {
					const blockedSourcePath = await this._sandbox.getBlockedSourcePath(sourceUri, this._realpath);
					if (blockedSourcePath) {
						const sourcePath = this._sdkAttachmentPath(sourceUri);
						return {
							sdkAttachment: { type: 'file' as const, path: sourcePath, displayName: attachment.label ?? sourcePath },
							blockedSourcePath,
						};
					}
				}
			}
			return { sdkAttachment: { type: 'blob' as const, data: attachment.data, mimeType: attachment.contentType, displayName: attachment.label } };
		}
		if (attachment.type !== MessageAttachmentKind.Resource || attachment.displayKind === 'skill') {
			return undefined;
		}
		const uri = URI.parse(attachment.uri);
		const path = this._sdkAttachmentPath(uri);
		const displayName = attachment.label ?? path;
		const isSnapshot = isHostSnapshotAttachment(attachment);

		// When a host snapshot originated from a real host file (such as an attached disk image or a
		// dirty saved editor), enforce the sandbox policy on that backing file path so client-embedded
		// files cannot bypass managed `readonlyPaths` or `deniedPaths` (#353150).
		if (isSnapshot && this._sandbox.isEnabled()) {
			const sourceUri = readAttachmentSourceUri(attachment);
			if (sourceUri) {
				const blockedSourcePath = await this._sandbox.getBlockedSourcePath(sourceUri, this._realpath);
				if (blockedSourcePath) {
					let sandboxConfigDirty = false;
					let requireSandboxDenial = false;
					if (await this._isWithinSessionAttachmentDirectory(uri)) {
						const readableBeforeDeny = !this._sandbox.isPathUnreadable(uri);
						const deleted = await this._deleteBlockedSnapshotCopy(uri);
						const added = await this._sandbox.addDeniedSnapshotPath(uri);
						sandboxConfigDirty = added;
						requireSandboxDenial = !deleted && readableBeforeDeny;
					}
					const sourcePath = this._sdkAttachmentPath(sourceUri);
					return {
						sdkAttachment: { type: 'file' as const, path: sourcePath, displayName: attachment.label ?? sourcePath },
						blockedSourcePath,
						sandboxConfigDirty,
						requireSandboxDenial,
					};
				}
			}
		}

		// Never inline, copy into virtualSessionFs, or read selections from a snapshot copy that was
		// previously denied because its backing host file was blocked by sandbox policy (#353150).
		if (this._sandbox.isEnabled() && this._sandbox.isDeniedSnapshotPath(uri)) {
			return {
				sdkAttachment: { type: 'file' as const, path, displayName },
				blockedSourcePath: path,
			};
		}

		// Verified host-created snapshots are delivered inline as `blob` attachments only when the
		// effective sandbox policy makes the session attachments folder unreadable, so the runtime's
		// sandbox filesystem gate does not withhold user-supplied bytes without affecting normal
		// sessions (#352803). Selections already inline their text on the `selection` path below.
		if (!attachment.selection && isSnapshot) {
			const inlineBlob = await this._tryInlineHostSnapshot(attachment, uri, displayName);
			if (inlineBlob) {
				return { sdkAttachment: inlineBlob };
			}
		}

		if (this._launchPlan.virtualSessionFs && uri.scheme === Schemas.file && path !== this._pathMapper.toSdkPath(uri)) {
			// Host snapshots must live in the provider's state namespace for the virtual runtime to read them.
			if ((await this._fileService.stat(uri)).isDirectory) {
				// Host folders are not copied there, so the virtual runtime cannot list them.
				this._logService.warn(`[Copilot:${this.sessionId}] Skipping host folder attachment in a virtual workspace: ${uri.toString()}`);
				return undefined;
			}
			await this._launchPlan.virtualSessionFs.writeFileBytes(path, (await this._fileService.readFile(uri)).value.buffer);
		}
		const readonlySnapshotPath = isSnapshot ? path : undefined;
		// A host-created snapshot (pasted content, unsaved editor, git: diff, …) that remains a file
		// or selection reference carries its read-only signal separately on the prompt — via
		// `additionalContext` on the main turn and a `<reminder>` note on steering (see
		// `_snapshotReadonlyReminder`) — because the runtime drops a file attachment's `displayName` for text
		// snapshots, rendering only the path in `<tagged_files>` (#331154). Selected snapshots therefore keep
		// the selection path below so the model still receives the selected text and range.
		if (attachment.selection) {
			try {
				const text = await this._readSelectedText(uri, attachment.selection.range);
				return { sdkAttachment: { type: 'selection' as const, filePath: path, displayName, text, selection: attachment.selection.range }, readonlySnapshotPath };
			} catch (err) {
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to read selected text for ${uri.toString()}: ${err}`);
				return { sdkAttachment: { type: 'file' as const, path, displayName }, readonlySnapshotPath };
			}
		}
		if (attachment.displayKind === 'selection') {
			return { sdkAttachment: { type: 'file' as const, path, displayName }, readonlySnapshotPath };
		}
		const type = attachment.displayKind === 'directory' ? 'directory' : 'file';
		return { sdkAttachment: { type, path, displayName }, readonlySnapshotPath };
	}

	private async _deleteBlockedSnapshotCopy(uri: URI): Promise<boolean> {
		try {
			await this._fileService.del(uri);
			return true;
		} catch (err) {
			if (err instanceof Error && toFileOperationResult(err) === FileOperationResult.FILE_NOT_FOUND) {
				return true;
			}
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to delete blocked host snapshot ${uri.toString()}: ${getErrorMessage(err)}`);
			return false;
		}
	}

	private async _isWithinSessionAttachmentDirectory(uri: URI): Promise<boolean> {
		if (uri.scheme !== Schemas.file) {
			return false;
		}
		const match = await firstParallel(
			this._sandbox.getSessionAttachmentDirectories().map(async attachmentDirectory => {
				try {
					return await isPathWithinDirectory(uri.fsPath, attachmentDirectory, this._realpath);
				} catch (error) {
					this._logService.warn(`[Copilot:${this.sessionId}] Could not verify host snapshot containment: ${uri.toString()}`, error);
					return false;
				}
			}),
			isMatch => isMatch,
			false,
		);
		return match === true;
	}

	/**
	 * Reads a verified host-created snapshot canonically contained under this chat's session
	 * attachments directory and returns it as an inline SDK `blob` attachment when the effective
	 * sandbox policy blocks reading the snapshot path. Returns `undefined` to keep the normal file
	 * path when the snapshot path is readable, outside canonical session attachment storage,
	 * unreadable on disk, or outside inline size/MIME limits.
	 */
	private async _tryInlineHostSnapshot(attachment: MessageResourceAttachment, uri: URI, displayName: string): Promise<CopilotSdkAttachment | undefined> {
		if (attachment.displayKind === 'directory' || this._sandbox.isDeniedSnapshotPath(uri) || !this._sandbox.isPathUnreadable(uri) || !(await this._isWithinSessionAttachmentDirectory(uri))) {
			return undefined;
		}
		const metaContentType = normalizeAttachmentMimeType(readHostSnapshotAttachmentMeta(attachment)?.contentType);
		const detectedMediaMime = normalizeAttachmentMimeType(getMediaMime(uri.path));
		const nativeDocMime = COPILOT_SDK_NATIVE_DOCUMENT_MIME_BY_EXTENSION[extname(uri).toLowerCase()];
		const declaredMime = metaContentType ?? detectedMediaMime ?? nativeDocMime;
		const isBinaryImage = declaredMime !== undefined && COPILOT_SDK_BINARY_IMAGE_MIME_TYPES.has(declaredMime);

		try {
			const stat = await this._fileService.stat(uri);
			if (stat.isDirectory) {
				return undefined;
			}
			const isNativeDocument = declaredMime !== undefined && COPILOT_SDK_NATIVE_DOCUMENT_MIME_TYPES.has(declaredMime);
			const maxBytes = isBinaryImage || isNativeDocument
				? COPILOT_SDK_NATIVE_DOCUMENT_BLOB_MAX_BYTES
				: COPILOT_SDK_INLINE_TEXT_BLOB_MAX_BYTES;
			if (typeof stat.size === 'number' && stat.size > maxBytes) {
				this._logService.warn(`[Copilot:${this.sessionId}] Host snapshot ${uri.toString()} (${stat.size} bytes) exceeds inline blob limit (${maxBytes} bytes); keeping file reference`);
				return undefined;
			}
			const content = await this._fileService.readFile(uri, { limits: { size: maxBytes } });
			const bytes = content.value;
			if (bytes.byteLength > maxBytes) {
				return undefined;
			}
			let mimeType: string | undefined;
			if (isBinaryImage || isNativeDocument) {
				mimeType = declaredMime;
			} else if (declaredMime === 'image/svg+xml') {
				mimeType = 'text/xml';
			} else if (declaredMime !== undefined && isCopilotInlineTextBlobMimeType(declaredMime)) {
				mimeType = declaredMime;
			} else if (declaredMime === undefined && isUtf8TextBytes(bytes.buffer)) {
				mimeType = 'text/plain';
			} else {
				return undefined;
			}
			return {
				type: 'blob' as const,
				data: encodeBase64(bytes),
				mimeType,
				displayName,
			};
		} catch (err) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to inline host snapshot ${uri.toString()}: ${getErrorMessage(err)}`);
			return undefined;
		}
	}

	private async _readSelectedText(uri: URI, range: { readonly start: { readonly line: number; readonly character: number }; readonly end: { readonly line: number; readonly character: number } }): Promise<string> {
		const resource = uri.scheme === this._workingDirectory?.scheme && uri.scheme !== Schemas.file
			? this._sdkFileServiceUri(this._pathMapper.toSdkPath(uri)) : uri;
		const content = await this._fileService.readFile(resource);
		const text = content.value.toString();
		// AHP carries the resource range; the public SDK can carry the selected text too.
		// This reads the resource URI, so unsaved editor changes are not included.
		const lines = splitLinesIncludeSeparators(text);
		const start = this._getOffsetAt(lines, range.start);
		const end = this._getOffsetAt(lines, range.end);
		return text.substring(start, Math.max(start, end));
	}

	private _getOffsetAt(lines: readonly string[], position: { readonly line: number; readonly character: number }): number {
		const line = Math.max(0, Math.min(position.line, lines.length - 1));
		let offset = 0;
		for (let i = 0; i < line; i++) {
			offset += lines[i].length;
		}
		const lineText = lines[line].replace(/\r\n|\r|\n$/, '');
		return offset + Math.max(0, Math.min(position.character, lineText.length));
	}

	/**
	 * Pushes `mode` to the SDK via `rpc.mode.set` if it differs from the
	 * last applied value. Failures are logged and swallowed so that mode
	 * propagation does not block the turn.
	 */
	async applyMode(mode: CopilotSdkMode | undefined, recorder?: IAgentProviderSendStageRecorder): Promise<void> {
		if (!mode || mode === this._lastAppliedMode) {
			return;
		}
		try {
			await measureAgentProviderOperation(recorder, 'mode', () => this._wrapper.session.rpc.mode.set({ mode }));
			this._lastAppliedMode = mode;
			this._logService.info(`[Copilot:${this.sessionId}] rpc.mode.set succeeded: mode=${mode}`);
		} catch (err) {
			this._logService.error(err, `[Copilot:${this.sessionId}] rpc.mode.set failed: mode=${mode}`);
		}
	}

	/**
	 * `true` when the session's effective `mode` is `autopilot` — the
	 * autonomous, continue-until-done mode in which no user is available to
	 * answer questions or fill in elicitation forms.
	 */
	private _isAutopilotMode(): boolean {
		return this._configurationService.getChatEffectiveValue(this._configTarget(), platformSessionSchema, SessionConfigKey.Mode) === 'autopilot';
	}

	/**
	 * Whether VS Code's auto-reply setting is enabled in the root config.
	 */
	private _isAutoReplyEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostAutoReplyEnabledConfigKey) === true;
	}

	private _nextActionPredictionOptionsNow(): NextActionPredictionOptions {
		return nextActionPredictionOptions(key => this._configurationService.getRootValue(platformRootSchema, key));
	}

	private _attachNextActionPrediction(wrapper: CopilotSessionWrapper): void {
		this._nextActionPredictionSync = Promise.resolve();
		const launched = this._launchedNextActionPredictionChange;
		this._launchedNextActionPredictionChange = undefined;
		this._nextActionPrediction = undefined;
		this._nextActionPredictionApplied = undefined;
		if (!this._nextActionPredictionHub) {
			return;
		}
		const bridge = this._wrapperDisposables.add(new CopilotNextActionPredictionBridge(
			this._chatChannelUri,
			wrapper.session.rpc,
			wrapper.onNextActionPredictionChanged,
			this._nextActionPredictionOptionsNow().enabled === true,
			this._logService,
			() => this._nextActionPredictionSync,
		));
		this._wrapperDisposables.add(this._nextActionPredictionHub.register(bridge));
		this._wrapperDisposables.add(wrapper.onUserMessage(e => !e.agentId && bridge.messageRecorded(e.data.messageId)));
		const automaticAnswers = new AutomaticAnswers();
		const emitAutomaticAnswer = (part: ResponsePart | undefined) => {
			if (part && this._turnId) {
				this._emitAction({ type: ActionType.ChatResponsePart, turnId: this._turnId, part });
			}
		};
		this._wrapperDisposables.add(wrapper.onHumanResponseRecorded(e => {
			emitAutomaticAnswer(automaticAnswers.recorded(e, toolCallId => this._activeToolCalls.has(toolCallId)));
			if (!e.agentId && e.data.actor === 'human_response') {
				bridge.answerRecorded(e.data.requestId);
			}
		}));
		this._wrapperDisposables.add(wrapper.onToolComplete(e => emitAutomaticAnswer(automaticAnswers.completed(e))));
		this._nextActionPrediction = bridge;
		bridge.start(launched);
		this._syncNextActionPredictionOptions();
	}

	private _beginAppliedSteerTurn(e: SessionEventPayload<'user.message'>): void {
		this._beginSteeringTurn({ pendingMessage: { id: '', message: appliedSteerMessage(e.data.content) }, sender: undefined }, e);
		const turn = this._currentTurn.value;
		if (!turn) {
			return;
		}
		this.turnInteractionCorrelation.resolveSteering(turn.id, e.data.interactionId, e.data.delivery);
		if (e.data.turnId) {
			this._recordHostSdkTurn(e.data.turnId, this._turnId);
		}
		if (e.data.interactionId) {
			this._recordTurnInteraction(e.data.interactionId);
		}
		// Fork and truncation address the turn by its `user.message`, as for any turn a message starts.
		void this._withDatabase(db => db.setTurnEventId(turn.id, e.id)).catch(error =>
			this._logService.error(`[Copilot:${this.sessionId}] Failed to persist the applied steer's turn event id`, error));
		turn.completeEventId(e.id);
	}

	/**
	 * On a change of the mirrored settings, writes each one the user changed, with its value, to the live SDK session.
	 * Changes apply in order; one that fails stays unapplied, so the next change retries it.
	 */
	private _syncNextActionPredictionOptions(): void {
		// Revocation must not wait for a queued SDK update or depend on its success.
		this._nextActionPrediction?.setShareClientData(this._nextActionPredictionOptionsNow().enabled === true);
		const wrapper = this._wrapper as CopilotSessionWrapper | undefined;
		this._nextActionPredictionSync = this._nextActionPredictionSync.then(() => this._applyNextActionPredictionOptions(wrapper));
	}

	private async _applyNextActionPredictionOptions(wrapper: CopilotSessionWrapper | undefined): Promise<void> {
		const applied = this._nextActionPredictionApplied;
		const bridge = this._nextActionPrediction;
		if (!bridge || !wrapper || wrapper !== this._wrapper || !this._holdsRuntimeCredential(wrapper) || this._store.isDisposed) {
			return;
		}
		const now = this._nextActionPredictionOptionsNow();
		const update = nextActionPredictionOptionsUpdate(applied, now);
		if (!update) {
			return;
		}
		if (await bridge.updateOptions(update) && this._wrapper === wrapper) {
			this._nextActionPredictionApplied = now;
		}
	}

	/**
	 * Sends a steering message into the running turn. Resolves false, without consuming the message, when
	 * the turn it was meant to steer ended before the message could be sent; the caller owns it again.
	 */
	async sendSteering(steeringMessage: PendingMessage, sender?: IAgentPendingMessageSender, provenance?: AgentMessageProvenance): Promise<boolean> {
		if (this._steeringMessagesInFlight.has(steeringMessage.id) || this._pendingSteeringFlips.has(steeringMessage.id)) {
			return true;
		}
		const messageSource = toCopilotMessageSource(provenance, steeringMessage.message.origin.kind);
		const steeringTurn = this._currentTurn.value;
		const abortToken = this._abortToken;
		const pending: IPendingSteering = { pendingMessage: steeringMessage, sender };
		this._steeringMessagesInFlight.add(steeringMessage.id);
		this._pendingSteeringFlips.set(steeringMessage.id, pending);
		this._logService.info(`[Copilot:${this.sessionId}] Sending steering message: "${steeringMessage.message.text.substring(0, 100)}"`);
		try {
			await this._reconcileMcpServerEnablement();
			if (this._sandbox.addAttachments(steeringMessage.message.attachments)) {
				// Steering joins the running turn, so its attachments must be granted before it is sent, even when an
				// earlier message recorded the same path and its update is still in flight. An unchanged config isn't re-sent.
				await this._sandbox.applyConfig(false);
			}
			const { attachments: sdkAttachments, completionReferences, readonlySnapshotPaths, blockedSourcePaths, sandboxConfigDirty, requireSandboxDenial } = await this._toSdkAttachments(steeringMessage.message.attachments);
			if (requireSandboxDenial) {
				try {
					await this._sandbox.applyConfig(true, undefined, undefined, true);
				} catch (err) {
					if (this.hasActiveTurn) {
						await this.abort().catch(abortError => this._logService.error(abortError, `[Copilot:${this.sessionId}] Failed to abort active turn after sandbox denial failure`));
					}
					throw err;
				}
			} else if (sandboxConfigDirty) {
				await this._sandbox.applyConfig(false);
			}
			pending.completionReferences = completionReferences;
			// Steering is injected into the active turn and never fires the SDK's `user-prompt-submitted`
			// hook, so the read-only snapshot signal can't ride `additionalContext` here. Fold it into the
			// prompt as a `<reminder>` block instead: the runtime forwards it to the model, and the host's
			// `stripPromptScaffolding` removes it from the displayed message (#331154).
			const snapshotReminder = this._attachmentReminder(steeringMessage.message.attachments, readonlySnapshotPaths, blockedSourcePaths);
			const steeringPrompt = snapshotReminder
				? `${steeringMessage.message.text}\n\n<reminder>\n${snapshotReminder}\n</reminder>`
				: steeringMessage.message.text;
			const traceContext = this._otelService.getSessionTraceContext(this.sessionId, this.resourceUri.toString());
			const execution = await this._executeSdkOperation(
				async () => {
					if (this._pendingSteeringFlips.get(steeringMessage.id) !== pending) {
						this._logService.info(`[Copilot:${this.sessionId}] Steering message was withdrawn or cleared before it was sent: id=${steeringMessage.id}`);
						return undefined;
					}
					if (messageSource === undefined) {
						this._nextActionPrediction?.beforeSend(readNextActionSuggestion(steeringMessage.message._meta));
					}
					const messageId = this._otelService.withTraceContext(traceContext, () => this._wrapper.session.send({
						prompt: steeringPrompt,
						...(snapshotReminder && steeringMessage.message.text ? { displayPrompt: steeringMessage.message.text } : {}),
						attachments: sdkAttachments?.length ? sdkAttachments : undefined,
						mode: 'immediate',
						...toCopilotMessageSourceOptions(messageSource, steeringMessage.id),
					}));
					pending.sdkSend = { prompt: steeringPrompt, messageId };
					// Keep dispatched entries in SDK send order, not attachment preparation order.
					this._pendingSteeringFlips.delete(steeringMessage.id);
					this._pendingSteeringFlips.set(steeringMessage.id, pending);
					return messageId;
				},
				steeringTurn, abortToken,
			);
			if (execution.kind === 'skipped' && this._pendingSteeringFlips.delete(steeringMessage.id)) {
				if (!abortToken.isCancellationRequested) {
					this._logService.info(`[Copilot:${this.sessionId}] Turn ended before steering message was sent; handing it back: id=${steeringMessage.id}`);
					return false;
				}
				this._fireSteeringConsumed(steeringMessage.id);
			} else if (execution.kind === 'executed' && execution.value !== undefined) {
				pending.sdkMessageId = execution.value;
				if (messageSource === undefined) {
					this._nextActionPrediction?.sent(readNextActionSuggestion(steeringMessage.message._meta), execution.value);
				}
			}
		} catch (err) {
			this._logService.error(`[Copilot:${this.sessionId}] Steering message failed`, err);
			if (pending.promotedTurnId) {
				if (this._currentTurn.value?.id === pending.promotedTurnId) {
					this.failActiveTurn({
						errorType: 'executionInterrupted',
						message: localize('copilotAgent.steeringFailed', "Failed to send the steering message: {0}", getErrorMessage(err)),
					});
				}
			} else if (this._pendingSteeringFlips.delete(steeringMessage.id)) {
				this._fireSteeringConsumed(steeringMessage.id);
			}
		} finally {
			this._steeringMessagesInFlight.delete(steeringMessage.id);
		}
		return true;
	}

	/**
	 * Withdraws a steering message the user removed. A message still being prepared is never sent; one
	 * the SDK holds is withdrawn from its steering queue. If the SDK already delivered it to the model,
	 * the entry is kept so its `user.message` echo still shows it as its own turn.
	 */
	async withdrawSteering(id: string): Promise<void> {
		const pending = this._pendingSteeringFlips.get(id);
		if (!pending || pending.promotedTurnId) {
			return;
		}
		if (!pending.sdkSend) {
			this._pendingSteeringFlips.delete(id);
			this._logService.info(`[Copilot:${this.sessionId}] Withdrew steering message before sending it: id=${id}`);
			return;
		}
		pending.withdrawing = true;
		try {
			const messageId = await pending.sdkSend.messageId;
			const result = await this._wrapper.session.rpc.queue.withdrawMessage({ messageId, expectedPrompt: pending.sdkSend.prompt });
			if (!result.removed) {
				this._logService.info(`[Copilot:${this.sessionId}] Steering message was already delivered and could not be withdrawn: id=${id}`);
				return;
			}
			if (this._pendingSteeringFlips.get(id) === pending) {
				this._pendingSteeringFlips.delete(id);
			}
			this._logService.info(`[Copilot:${this.sessionId}] Withdrew steering message: id=${id}`);
		} catch (err) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to withdraw steering message: id=${id}: ${getErrorMessage(err)}`);
		} finally {
			pending.withdrawing = false;
		}
	}

	async getMessages(): Promise<readonly Turn[]> {
		const result = await this._getMappedEvents();
		return result.turns;
	}

	async getSubagentMessages(parentToolCallId: string): Promise<readonly Turn[]> {
		const result = await this._getMappedEvents('all');
		const turns = result.subagentTurnsByToolCallId.get(parentToolCallId) ?? [];
		return turns;
	}

	/** Parent restoration excludes child transcripts; the full interleaved replay is shared by child reads on demand. */
	private readonly _mappedEventsMemo = new Map<'primary' | 'all', Promise<IMappedSessionEvents>>();

	private _getMappedEvents(agentScope: 'primary' | 'all' = 'primary'): Promise<IMappedSessionEvents> {
		let pending = this._mappedEventsMemo.get(agentScope);
		if (!pending) {
			pending = this._computeMappedEvents(agentScope);
			this._mappedEventsMemo.set(agentScope, pending);
			// Don't cache a rejected reconstruction — let the next caller retry.
			pending.catch(() => {
				if (this._mappedEventsMemo.get(agentScope) === pending) {
					this._mappedEventsMemo.delete(agentScope);
				}
			});
		}
		return pending;
	}

	private async _computeMappedEvents(agentScope: 'primary' | 'all'): Promise<IMappedSessionEvents> {
		this._logService.trace(`[Copilot:${this.sessionId}] Reading persisted session events: scope=${agentScope}`);
		const events = await this._grepSearchNudge.trackHistory(readCopilotSessionEvents(cursor => this._awaitControlPlaneRpc('rpc.eventLog.read', this._wrapper.session.rpc.eventLog.read({
			cursor, max: 1000, direction: 'backward', agentScope, includeEphemeral: false,
		})), this._lifetimeCts.token));
		this._seedSubagentDisplayNames(events);
		this._logService.trace(`[Copilot:${this.sessionId}] Read ${events.length} persisted event(s); reconstructing turns`);
		return this._withDatabase(async db => {
			const result = await mapSessionEvents(this._storageUri, db, events, this._chatChannelUri, this._ownerSessionUri, this._pathMapper, {
				logService: this._logService,
				resolveSubagentChatUri: toolCallId => this._subagentChatUri(toolCallId),
				workingDirectory: this._workingDirectory,
				clientToolNames: this._clientToolNames,
				resolveSkill: (name, origin) => this._mcpCustomizations.skillForInvocation(name, origin),
				model: this._launchPlan.kind === 'create'
					? this._launchPlan.model
					: this._launchPlan.fallback.model,
				...(this._detectInterruptedTurnOnRestore ? {
					interruptedTurnError: {
						errorType: 'executionInterrupted',
						message: localize('copilotAgent.interruptedTurn', "The agent was interrupted before this request finished."),
					},
				} : {}),
			});
			this._hasCompletedTurn ||= result.turns.some(turn => turn.state === TurnState.Complete);
			await this._restoreStoredShellOutputs(result, db);
			this._logService.trace(`[Copilot:${this.sessionId}] Reconstructed ${result.turns.length} turn(s) from ${events.length} event(s)`);
			return result;
		});
	}

	private async _restoreStoredShellOutputs(mapped: IMappedSessionEvents, db: ISessionDatabase): Promise<void> {
		// The parent chat and every subagent chat share one batched lookup.
		await restoreStoredShellOutputs([
			{ turns: mapped.turns, chat: this._chatChannelUri },
			...Array.from(mapped.subagentTurnsByToolCallId, ([parentToolCallId, turns]) => ({ turns, chat: URI.parse(this._subagentChatUri(parentToolCallId)) })),
		], this._storageUri, this._ownerSessionUri, db);
	}

	private _seedSubagentDisplayNames(events: readonly SessionEvent[]): void {
		for (const event of events) {
			if ((event.type === 'subagent.started' || event.type === 'subagent.completed' || event.type === 'subagent.failed') && event.agentId) {
				this._subagents.seedToolCallId(event.agentId, event.data.toolCallId);
			}
		}
		for (const [agentId, displayName] of getCopilotSubagentDisplayNames(events)) {
			this._subagents.seedDisplayName(agentId, displayName);
		}
	}

	/** Drop the memoized event reconstruction; the next read rebuilds it. */
	private _invalidateMappedEvents(): void {
		this._mappedEventsMemo.clear();
	}

	async abort(): Promise<void> {
		this._logService.info(`[Copilot:${this.sessionId}] Aborting session...`);
		const abortingTurn = this._currentTurn.value;
		const resumingTurn = this._resumingTurnAwaitingProviderStart;
		const abortTarget = abortingTurn ?? resumingTurn;
		this._abortingTurn = abortTarget;
		if (abortTarget) {
			// Fold already-reported compaction usage into the aborting turn
			// before it is cancelled; discarding here would lose tokens and
			// credits that the SDK already reported via assistant.usage.
			this._flushPendingRootCompactionUsage(abortTarget);
			this._cancelFusionEvents(abortTarget.id);
		}
		let droppedBackgroundTaskReads = false;
		if (abortingTurn || this._subagents.hasActiveAgents) {
			this._dropLateRootTurnEvents = true;
			// Aborted children are not guaranteed to emit a terminal event before reuse.
			for (const agentId of this._subagents.activeAgentIds) {
				this._completeSubagentTurn(agentId);
			}
			this._subagentTaskCompletionSchedulers.clearAndDisposeAll();
			this._subagentActivityRevisions.clear();
			this._backgroundTaskStatusRevision++;
			droppedBackgroundTaskReads = true;
		}
		const abortBarrier = this._abortBarrier ??= new DeferredPromise<void>();
		try {
			this._beginAbort();
			this._drainPendingSteeringFlips();
			await this._wrapper.session.abort();
		} catch (error) {
			if (this._abortingTurn === abortTarget) {
				this._abortingTurn = undefined;
			}
			this._resetAbortToken();
			throw error;
		} finally {
			abortBarrier.complete();
			if (this._abortBarrier === abortBarrier) {
				this._abortBarrier = undefined;
			}
			if (droppedBackgroundTaskReads && !this._store.isDisposed) {
				// The bump discards any background task read in flight, possibly the detached shell poll,
				// and detached shells report no exit on their own, so read again to keep publishing.
				this._refreshBackgroundTasks(true);
			}
		}
		if (resumingTurn && this._resumingTurnAwaitingProviderStart === resumingTurn && this._currentTurn.value === resumingTurn && !resumingTurn.providerTurnStarted) {
			resumingTurn.markAborted();
			this._clearActiveTurn();
		}
	}

	/**
	 * Aborts before tearing down so that in-flight {@link _guarded} callbacks
	 * settle rather than hang: disposing the {@link _abortCts} would drop each
	 * racing `onCancellationRequested` listener without ever firing it, leaving
	 * a callback that parks its deferred after the teardown sweep with nothing
	 * left to resolve it. The sweep registered in the constructor stays as the
	 * backstop, since {@link _beginAbort} no-ops when already aborted.
	 */
	override dispose(): void {
		this._clearCanvasProjection();
		this._lifetimeCts.cancel();
		this._invalidateMappedEvents();
		this._settleIdleWaiters(false);
		void this._editTracker.flushAttribution().catch(error => {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to flush edit attribution: ${error}`);
		});
		this._beginAbort();
		this._abortBarrier?.complete();
		this._abortBarrier = undefined;
		this._shellInitScriptDisposing = true;
		// Only a session that wrote a script has anything to remove; every other
		// session keeps the plain dispose path. Remove it once the SDK session's
		// disconnect has settled, so a command that is still running can source
		// it, and even when disconnect fails so nothing is left behind. A session
		// that failed before its wrapper existed has no script either, and
		// dispose must never throw ahead of the base disposal below.
		const wrapper: CopilotSessionWrapper | undefined = this._wrapper;
		if (wrapper && this._shellInitScriptMaterialized) {
			void wrapper.disconnect()
				.catch(error => this._logService.warn(`[Copilot:${this.sessionId}] Failed to disconnect before shell init cleanup: ${getErrorMessage(error)}`))
				.then(() => this._disposeShellInitScript());
		}
		super.dispose();
		this._pendingFusionEvents.length = 0;
		this._reassignedFusionSdkTurnIds.clear();
		this._fusionEventTurnIds.clear();
		this._fusionRequestCorrelation.clear();
	}

	/**
	 * Explicitly destroys the underlying SDK session and waits for cleanup
	 * to complete. Call this before {@link dispose} when you need to ensure
	 * the session's on-disk data is no longer locked (e.g. before
	 * truncation or fork operations that modify the session files).
	 */
	async destroySession(): Promise<void> {
		this._retiring = true;
		// A trust reconciliation already in flight finishes against this runtime before it disconnects, so it can't reach a
		// runtime that resumes the same SDK session afterwards; it issues nothing new once retiring.
		await Promise.allSettled([...this._projectExtensionTrustReconciliations]);
		this._clearCanvasProjection();
		try {
			await this._editTracker.flushAttribution();
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to flush edit attribution: ${error}`);
		}
		// The runtime can hold its disconnect until a request to start an extension is answered, and nobody answers for a session that is going away.
		this._declineUnanswerableExtensionConsents();
		await this._wrapper.disconnect();
		await this._disposeShellInitScript();
	}

	/** Declines the extension consent requests nobody can answer any more, so the runtime stops waiting for those extensions. */
	private _declineUnanswerableExtensionConsents(): void {
		for (const gate of [...this._extensionConsentGates.values()]) {
			this._decideExtensionConsent(gate, { approved: false, source: 'unattended_fallback' });
		}
	}

	/**
	 * Registers BYOK models that the renderer reported after this SDK session
	 * launched, e.g. for a chat restored before the renderer's first BYOK
	 * snapshot reached the agent host. External BYOK is additive (see
	 * {@link composeByokSessionConfig}) and a no-op when nothing new was
	 * reported; the on-device rows and the registered model source of the
	 * selected model, or of `targetModel`, are replaced by their current
	 * contributions. Serialized so concurrent callers observe each
	 * other's registrations.
	 */
	syncByokModels(targetModel?: string): Promise<void> {
		return this._byokSync.queue(async () => {
			const wrapper = this._wrapper;
			if (this._store.isDisposed || !wrapper) {
				return;
			}
			const current = await this._sessionLauncher.resolveByokSessionConfig(this.sessionId);
			// A sync during a switch keeps the provider of the model being switched to.
			const merged = composeByokSessionConfig(this._registeredByokConfig, current, this._launchPlan.localModelProvider?.contributeSessionConfig(), this._launchPlan.modelSources?.(targetModel ?? this._switchingToModel ?? this._requestedModel?.id, this.hasActiveTurn));
			// A restart across the await swapped in a wrapper with its own launch
			// config, so `merged` is no longer a valid basis for that session.
			if (!merged || this._store.isDisposed || this._wrapper !== wrapper) {
				return;
			}
			this._logService.info(`[Copilot:${this.sessionId}] Registering BYOK models on live session: models=${merged.models?.length ?? 0}, previouslyRegistered=${this._registeredByokConfig.models?.length ?? 0}`);
			await this._awaitControlPlaneRpc('rpc.provider.sync', wrapper.session.rpc.provider.sync(merged));
			this._registeredByokConfig = merged;
		});
	}

	/** The id of the model the session was asked to use, whether or not the runtime still has it selected. */
	get requestedModelId(): string | undefined {
		return this._requestedModel?.id;
	}

	/** The requested selection last successfully applied, before resolving configuration overrides. */
	get appliedModelSelection(): ModelSelection | undefined {
		return this._appliedModelSelection;
	}

	/**
	 * The requested selection when the runtime no longer has it selected, because its model source was withdrawn
	 * or couldn't be registered. It must be selected again before the next turn, which never runs on another model.
	 */
	get deselectedModel(): ModelSelection | undefined {
		return this._requestedModelDeselected ? this._requestedModel : undefined;
	}

	async setModel(model: string, reasoningEffort?: NonNullable<CreateSessionOptions['inference']>['reasoningEffort'], contextTier?: NonNullable<CreateSessionOptions['inference']>['contextTier'], autoTier?: NonNullable<NonNullable<CreateSessionOptions['github']>['capi']>['autoTier'] | null, requested?: ModelSelection): Promise<void> {
		this._switchingToModel = model;
		this._switchTargetDeselected = false;
		try {
			await this._setModel(model, reasoningEffort, contextTier, autoTier, requested);
		} finally {
			this._switchingToModel = undefined;
		}
	}

	private async _setModel(model: string, reasoningEffort?: NonNullable<CreateSessionOptions['inference']>['reasoningEffort'], contextTier?: NonNullable<CreateSessionOptions['inference']>['contextTier'], autoTier?: NonNullable<NonNullable<CreateSessionOptions['github']>['capi']>['autoTier'] | null, requested?: ModelSelection): Promise<void> {
		// The runtime rejects a BYOK model that is not registered on the session.
		try {
			await this.syncByokModels(model);
		} catch (err) {
			// Deliberately non-fatal: let `setModel` report the runtime's own error
			// rather than this one. Note a timed-out `provider.sync` still marks the
			// session control-plane desynchronized, so the failure is not dropped.
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to register BYOK models before changing model`, err);
		}
		if (isModelSourceModelId(model) && !registersModelSourceModel(this._registeredByokConfig, model)) {
			const name = this._launchPlan.availableModels?.().find(candidate => candidate.id === model)?.name ?? model.slice(model.indexOf('/') + 1);
			throw new AgentModelSourceUnavailableError(localize('copilotAgentSession.modelSourceUnavailable', "The model {0} is unavailable. Check that its provider is still configured and has a valid API key, or choose another model.", name));
		}
		this._logService.info(`[Copilot:${this.sessionId}] Changing model to: ${model}`);
		// The runtime keeps a session's reasoning summary across model changes, so leaving a model that omits it
		// restores the runtime's default.
		const omitReasoningSummary = omitsReasoningSummary(model, this._registeredByokConfig);
		const reasoningSummary = omitReasoningSummary ? 'none' : this._reasoningSummaryOmitted ? 'detailed' : undefined;
		try {
			if (isAutoModel(model) && contextTier === 'default') {
				const result = await this._awaitControlPlaneRpc('session.options.update', this._wrapper.session.rpc.options.update({
					inference: {
						contextTier: contextTier,
					},
				}));
				if (!result.success) {
					throw new Error('The runtime did not reset the context tier.');
				}
			}
			await this._awaitControlPlaneRpc('session.setModel', this._wrapper.session.setModel(model, {
				reasoningEffort: reasoningEffort ?? getModelSourceDefaultReasoningEffort(model, this._registeredByokConfig),
				contextTier,
				...(autoTier !== undefined ? { autoTier } : {}),
				...(reasoningSummary ? { reasoningSummary } : {}),
			}));
			this._reasoningSummaryOmitted = omitReasoningSummary;
			this._requestedModel = requested ?? { id: model };
			// Its source may have been withdrawn while the runtime switched to it.
			this._requestedModelDeselected = this._switchTargetDeselected;
			this._appliedModelSelection = this._requestedModelDeselected ? undefined : this._requestedModel;
		} finally {
			this.refreshModelConfiguration();
		}
		this._lastSeenModelId = model;
		this._reportLocalModelSelection(model);
	}

	refreshModelConfiguration(): void {
		if (this._store.isDisposed) {
			return;
		}
		const generation = ++this._modelConfigurationGeneration;
		void this._modelConfigurationRefresh.queue(() => this._refreshManagedModelConfiguration(generation)).catch(error => {
			if (!isCancellationError(error) && !this._store.isDisposed) {
				this._logService.error(error, '[Copilot] Failed to schedule model configuration refresh');
			}
		});
	}

	private async _refreshManagedModelConfiguration(generation: number): Promise<void> {
		if (!this._wrapper || this._store.isDisposed) {
			return;
		}
		try {
			const policy = await resolveCopilotSessionManagedSettings(this._launchPlan, this._lifetimeCts.token);
			if (this._store.isDisposed) {
				return;
			}
			await this._awaitControlPlaneRpc('session.model.list', this._wrapper.session.rpc.model.list());
			const current = await this._awaitControlPlaneRpc('session.model.getCurrent', this._wrapper.session.rpc.model.getCurrent());
			if (generation !== this._modelConfigurationGeneration || this._store.isDisposed) {
				return;
			}
			const models = this._launchPlan.modelPolicyModels?.() ?? [];
			this._publishModelConfiguration(createCopilotModelConfigurationReport(models, policy, current, this._requestedModel, this._logService));
		} catch (error) {
			if (generation === this._modelConfigurationGeneration && !this._store.isDisposed) {
				this._publishModelConfiguration(undefined);
				this._logService.error(error, '[Copilot] Failed to refresh session model configuration');
			}
		}
	}

	private _publishModelConfiguration(report: IAgentModelConfigurationReport | undefined): void {
		const owner = this._ownerSessionUri.toString();
		const chat = this._chatChannelUri.toString();
		const previous = this._configurationService.getSessionConfigValues(owner)?.[agentModelConfigurationReportKey];
		const reports: Record<string, unknown> = isObject(previous) ? { ...previous } : {};
		const current = reports[chat];
		const currentOwner: { owner?: unknown } = isObject(current) ? current : {};
		if (!report && currentOwner.owner !== this._modelConfigurationOwner) {
			return;
		}
		const next = report ? { ...report, owner: this._modelConfigurationOwner } : null;
		if (!equals(current, next)) {
			const updated = { ...reports };
			if (next) {
				updated[chat] = next;
			} else {
				delete updated[chat];
			}
			this._configurationService.updateSessionConfig(owner, { [agentModelConfigurationReportKey]: updated });
		}
	}

	subscribeMcpServerLogs(serverName: string, level: OtlpLogLevelName, onRecords: (records: readonly IOtlpLogRecord[]) => void): IDisposable {
		return this._mcpServerLogs.subscribe(serverName, level, onRecords);
	}

	/**
	 * Dispatches an MCP JSON-RPC method received on the `mcp://` side
	 * channel to the Copilot SDK's `session.rpc.mcp.*` surface.
	 *
	 * Mapping:
	 *  - `tools/list` → `rpc.mcp.apps.listTools`
	 *  - `tools/call` → `rpc.mcp.apps.callTool`
	 *  - `resources/read` → `rpc.mcp.resources.read` (or `rpc.mcp.apps.readResource` for UI resources)
	 *  - `resources/list` → `rpc.mcp.apps.listResources` (empty list fallback)
	 *  - `resources/templates/list` → `rpc.mcp.apps.listResourceTemplates` (empty list fallback)
	 *  - `sampling/createMessage` → `rpc.mcp.executeSampling`
	 *
	 * Other MCP methods are rejected with `Method not found` (the caller
	 * translates that into a JSON-RPC `-32601`).
	 */
	async handleMcpRequest(serverName: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
		const apps = this._wrapper.session.rpc.mcp.apps;
		switch (method) {
			case 'tools/list':
				return apps.listTools({ serverName, originServerName: serverName });
			case 'tools/call': {
				const name = params && typeof params['name'] === 'string' ? params['name'] : undefined;
				if (!name) {
					throw new Error(`tools/call missing 'name' parameter`);
				}
				const rawArgs = params ? params['arguments'] : undefined;
				const args = isObject(rawArgs) ? rawArgs as Record<string, JsonValue> : undefined;
				const callParams = { serverName, toolName: name, arguments: args, originServerName: serverName, _meta: params?.['_meta'] };
				// TODO: Remove the cast once the SDK exposes request metadata.
				return apps.callTool(callParams as Parameters<typeof apps.callTool>[0]);
			}
			case 'resources/read': {
				const uri = params && typeof params['uri'] === 'string' ? params['uri'] : undefined;
				if (!uri) {
					throw new Error(`resources/read missing 'uri' parameter`);
				}
				return URI.parse(uri).scheme === 'ui'
					? apps.readResource({ serverName, uri })
					: this._wrapper.session.rpc.mcp.resources.read({ serverName, uri });
			}
			case 'resources/list': {
				// Not implemented in the SDK yet
				return { resources: [] };
			}
			case 'resources/templates/list': {
				// Not implemented in the SDK yet
				return { resourceTemplates: [] };
			}
			case 'sampling/createMessage':
				return this._handleSamplingCreateMessage(serverName, params);
			default:
				throw new Error(`Method not found: ${method}`);
		}
	}

	/**
	 * Starts a server or renews exhausted authentication callbacks via the SDK's OAuth reset.
	 * An existing callback needs only a token response; SDK lifecycle updates determine connection progress.
	 */
	async startMcpServer(id: string, token: CancellationToken = CancellationToken.None): Promise<void> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const serverName = this._mcpCustomizations.serverNameForCustomizationId(id);
		if (!serverName) {
			throw new Error(`Cannot start unknown MCP server customization ${id}`);
		}
		return this._startMcpServer(serverName, token);
	}

	private async _startMcpServer(serverName: string, token: CancellationToken): Promise<void> {
		return raceCancellationError(this._runMcpServerControl(() => this._mcpServerLifecycleSequencer.queue(serverName, async () => {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const state = this._mcpCustomizations.stateForServer(serverName);
			if (state?.kind === McpServerStatus.AuthRequired) {
				this._mcpLifecycleVersion++;
				this._mcpCustomizations.applyOne({ name: serverName, state }, true);
				if (this._hasPendingMcpAuthentication(serverName)) {
					return;
				}
				try {
					this._recordRuntimeMutation('userRequested');
					await this._wrapper.session.rpc.mcp.oauth.authenticationStateChanged({ serverName });
				} finally {
					this._seedMcpServersFromRpc();
				}
				return;
			}
			try {
				this._logService.info(`[Copilot:${this.sessionId}] Starting MCP server '${serverName}' (state=${state?.kind})`);
				this._recordRuntimeMutation('userRequested');
				await this._wrapper.session.rpc.mcp.startServer(await this._mcpServerIdentity(serverName));
			} finally {
				// Reconcile against the SDK's real state. The live
				// `session.mcp_server_status_changed` stream already reports the
				// connect (`pending` -> `connected`/`failed`); this covers the case
				// where the start rejects before any status is emitted.
				this._seedMcpServersFromRpc();
			}
		})), token);
	}

	/** A control already in flight defers reconciliation; a later control wins over its final state. */
	private async _runMcpServerControl(operation: () => Promise<void>): Promise<void> {
		this._mcpServerControlOperations++;
		try {
			await this._launchConnectorReconcile;
			await this._connectorRefresh;
			if (this.isDisposed) {
				throw new CancellationError();
			}
			await operation();
		} finally {
			this._mcpServerControlOperations--;
		}
	}

	private _reconcileMcpServerEnablement(recorder?: IAgentProviderSendStageRecorder): Promise<void> {
		return measureAgentProviderOperation(recorder, 'mcp', () => this._doReconcileMcpServerEnablement(recorder), this._mcpEnablementSequencer);
	}

	private async _doReconcileMcpServerEnablement(recorder?: IAgentProviderSendStageRecorder): Promise<void> {
		this._markMcpLaunchConfigurationDirty();
		const { servers } = await measureAgentProviderOperation(recorder, 'mcpList', () => this._wrapper.session.rpc.mcp.listConfigured());
		this._markMcpLaunchConfigurationDirty();
		const desiredEnablement = this._getDesiredMcpServerEnablementByName(servers.map(server => server.name), false);
		if (desiredEnablement.size === 0) {
			return;
		}
		const observedEnablement = new Map(servers.map(server => [server.name, getEffectiveMcpServerEnablement(server.enabled, server.live?.status)] as const));
		const observedServers = new Map(servers.map(server => [server.name, server] as const));
		const logChange = (serverName: string, desired: boolean) => {
			const observed = observedServers.get(serverName);
			this._logService.info(`[Copilot:${this.sessionId}] Reconciling MCP server '${serverName}' enablement: ${desired ? 'enable' : 'disable'} (sdkEnabled=${observed?.enabled}, sdkStatus=${observed?.live?.status}, launchDirty=${this._mcpLaunchConfigurationDirty})`);
		};
		let changed = false;
		for (const [serverName, desired] of desiredEnablement) {
			const enabled = observedEnablement.get(serverName);
			try {
				if (desired) {
					const observed = observedServers.get(serverName);
					// A configured server the runtime has not loaded yet starts with that load; enabling it now races a second start.
					const awaitingLoad = observed?.enabled === true && observed.live?.status === 'not_configured';
					if (enabled !== false || awaitingLoad || (this._mcpLaunchConfigurationDirty && this._projectedMcpServerLaunchEnablement.has(serverName))) {
						continue;
					}
					// Re-enabling restarts the server. The SDK reports the
					// connect live (`pending` -> `connected`/`failed`), so no
					// optimistic state is written here.
					changed = true;
					logChange(serverName, true);
					await measureAgentProviderOperation(recorder, 'mcpEnable', () => this._enableMcpServer(serverName));
				} else {
					// `undefined`: the SDK does not configure this server (e.g. a child of a disabled plugin), so
					// there is nothing to disable; disabling an unknown name makes the runtime reload its MCP graph.
					if (enabled !== true) {
						continue;
					}
					logChange(serverName, false);
					await measureAgentProviderOperation(recorder, 'mcpDisable', () => this._disableMcpServer(serverName));
					changed = true;
				}
			} catch (e) {
				this._logService.error(e, `[Copilot:${this.sessionId}] Failed to ${desired ? 'enable' : 'disable'} MCP server ${serverName}`);
				if (!desired) {
					throw e;
				}
			}
		}
		if (changed) {
			this._seedMcpServersFromRpc();
		}
	}

	private _getDesiredMcpServerEnablementByName(configuredServerNames: readonly string[] = [], includeInheritedEnablement = true): ReadonlyMap<string, boolean> {
		const customizations = this._hostCustomizations().map(customization => applyMcpServerRuntimeStates(customization, this._mcpCustomizations.runtimeStates.get()));
		const retainedNames = new Set(getMcpServerCustomizations(customizations).map(server => server.name));
		for (const server of this._mcpCustomizations.topLevelCustomizations()) {
			if (!retainedNames.has(server.name)) {
				customizations.push(server);
				retainedNames.add(server.name);
			}
		}
		for (const name of configuredServerNames) {
			if (!retainedNames.has(name)) {
				const id = buildMcpTopLevelCustomizationId(COPILOT_CLI_AGENT_PROVIDER_ID, AgentSession.id(this.launchOwner), name);
				customizations.push({ type: CustomizationType.McpServer, id, uri: id, name, state: { kind: McpServerStatus.Stopped } });
				retainedNames.add(name);
			}
		}
		const resolved = resolveCustomizationEnablement(
			this._customizationEnablementService,
			this.launchOwner,
			customizations,
			undefined,
			undefined,
			this._mcpCustomizations.pluginMcpServerSources,
		);
		const enabledById = getSdkMcpServerEnablement(resolved, { ignoreRuntimeOwnedParents: true });
		const candidates = new Map<string, Array<{ readonly server: McpServerCustomization; readonly applied: boolean; readonly explicit: boolean }>>();
		const result = new Map<string, boolean>();
		for (const customization of resolved.customizations) {
			const servers = customization.type === CustomizationType.McpServer
				? [customization]
				: (customization.children ?? []).filter((child): child is McpServerCustomization => child.type === CustomizationType.McpServer);
			for (const server of servers) {
				const owningPluginSource = this._mcpCustomizations.pluginMcpServerSources?.get(server.name);
				const source = customization.type === CustomizationType.Plugin ? customization.uri : owningPluginSource;
				const applied = source === undefined || this._appliedPluginSources.has(URI.parse(source).toString());
				const defaultEnabled = readCustomizationDiscoveryMeta(server)?.defaultEnabled;
				const runtimeOwned = readRuntimePluginEnablement(customization) !== undefined;
				const sdkDiscovered = defaultEnabled !== undefined || runtimeOwned;
				// Observing SDK enablement is not a host request to change the runtime.
				const hostDecision = sdkDiscovered ? this._customizationEnablementService.resolve(this.launchOwner.toString(), {
					...targetForMcpServer(server, source, false), defaultEnabled: undefined,
				}) : undefined;
				if (runtimeOwned && hostDecision?.kind !== 'resolved') {
					continue;
				}
				const hasDecision = hostDecision?.kind === 'resolved' ? hostDecision.enablement.length > 0 : (server.enablement?.length ?? 0) > 0;
				const hostApplied = this._hostMcpServerEnablement.get(server.name);
				const needsRestore = sdkDiscovered ? defaultEnabled !== undefined && hostApplied !== undefined && hostApplied !== defaultEnabled : hostApplied === false;
				const explicit = this._declaredMcpServerNames.has(server.name) || this._projectedMcpServerLaunchEnablement.has(server.name)
					|| needsRestore || hasDecision
					|| (customization.type === CustomizationType.Plugin && !runtimeOwned && (customization.enablement?.length ?? 0) > 0);
				if (sdkDiscovered && !explicit && (runtimeOwned || hostDecision?.kind === 'resolved')) {
					continue;
				}
				let namedCandidates = candidates.get(server.name);
				if (!namedCandidates) {
					namedCandidates = [];
					candidates.set(server.name, namedCandidates);
				}
				// Restore both host-enabled and host-disabled servers before relinquishing control.
				namedCandidates.push({ server, applied, explicit });
			}
		}
		for (const [name, namedCandidates] of candidates) {
			const applicable = namedCandidates.some(candidate => candidate.applied)
				? namedCandidates.filter(candidate => candidate.applied)
				: namedCandidates;
			for (const candidate of applicable) {
				const enabled = enabledById.get(candidate.server.id) ?? false;
				if (enabled && !candidate.explicit && !includeInheritedEnablement) {
					continue;
				}
				result.set(name, (result.get(name) ?? true) && enabled);
			}
		}
		for (const name of this._launchPlan.disabledRootMcpServers ?? []) {
			if (!result.has(name) && !retainedNames.has(name)) {
				result.set(name, false);
			}
		}
		for (const [name, observed] of this._observedMcpEnablementOverrides) {
			if (result.get(name) === observed) {
				this._observedMcpEnablementOverrides.delete(name);
			} else {
				result.set(name, observed);
			}
		}
		return result;
	}

	private _markMcpLaunchConfigurationDirty(): void {
		if (this._mcpLaunchConfigurationDirty || this._projectedMcpServerLaunchEnablement.size === 0) {
			return;
		}
		const desiredEnablement = this._getDesiredMcpServerEnablementByName();
		for (const [serverName, launchEnabled] of this._projectedMcpServerLaunchEnablement) {
			const desired = desiredEnablement.get(serverName);
			if (launchEnabled !== undefined && desired !== undefined && desired !== launchEnabled) {
				this._mcpLaunchConfigurationDirty = true;
				return;
			}
		}
	}

	private _recordRuntimeMutation(cause: CopilotRuntimeMutation): void {
		this._runtimeMutation = { cause, sequence: (this._runtimeMutation?.sequence ?? 0) + 1 };
	}

	private _observeMcpRestart(serverName: string, status: SessionEventPayload<'session.mcp_server_status_changed'>['data']['status']): void {
		const previous = this._mcpRestartStates.get(serverName);
		const sequence = this._runtimeMutation?.sequence ?? 0;
		const running = status === 'pending' || status === 'connected' || status === 'needs-auth';
		// The runtime can also reconnect a connected server without reporting it as stopped first.
		const restarted = status === 'pending' && (previous?.stopped || previous?.connected);
		if (restarted) {
			const turn = this._currentTurn.value;
			const event: CopilotRuntimeRestartEvent = {
				...createCopilotFailureCorrelation(this.resourceUri, this._chatChannelUri, turn?.id, this.sessionId, turn?.clientContext),
				kind: 'mcpServer',
				cause: this._runtimeMutation && this._runtimeMutation.sequence > previous.sequence ? this._runtimeMutation.cause : 'runtime',
				firstTurn: !this.hasCompletedTurn,
				phase: !turn ? 'idle' : turn.activeSdkTurnId ? 'inTurn' : 'turnPrepare',
			};
			if (this._wrapper) {
				void reportCopilotRuntimeRestart(this._telemetryService, event, () => this.getCompletedTurnHistory());
			} else {
				this._unattachedMcpRestarts.push(event);
			}
		}
		if (running) {
			this._mcpRestartStates.set(serverName, { sequence: previous?.running && !restarted ? previous.sequence : sequence, running: true, connected: status === 'connected', stopped: false });
		} else if (status === 'not_configured' || status === 'disabled') {
			this._mcpRestartStates.set(serverName, { sequence: previous?.sequence ?? sequence, running: false, connected: false, stopped: previous?.running === true || previous?.stopped === true });
		} else {
			this._mcpRestartStates.delete(serverName);
		}
	}

	/** Owned (catalog-installed) servers must be named by their installation receipt; manually configured ones omit it. */
	private async _mcpServerIdentity(serverName: string): Promise<{ serverName: string; expectedInstallationId?: string }> {
		try {
			const expectedInstallationId = await findOwnedMcpInstallationId(this._launchPlan.client.rpc, this.sessionId, serverName);
			return expectedInstallationId ? { serverName, expectedInstallationId } : { serverName };
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to resolve the MCP installation of '${serverName}'`, error);
			return { serverName };
		}
	}

	private async _enableMcpServer(serverName: string): Promise<void> {
		this._expectedMcpEnablementChanges.set(serverName, true);
		try {
			this._recordRuntimeMutation('mcpEnable');
			await this._wrapper.session.rpc.mcp.enable(await this._mcpServerIdentity(serverName));
			this._hostMcpServerEnablement.set(serverName, true);
		} catch (error) {
			if (this._expectedMcpEnablementChanges.get(serverName) === true) {
				this._expectedMcpEnablementChanges.delete(serverName);
			}
			throw error;
		}
	}

	private async _disableMcpServer(serverName: string): Promise<void> {
		// disable() hangs until pending auth requests have resolved.
		// reported to the SDK folks though arguable whether it's a bug or not...
		this._cancelPendingMcpAuthRequestsForServer(serverName);
		this._expectedMcpEnablementChanges.set(serverName, false);
		try {
			this._recordRuntimeMutation('mcpDisable');
			await this._wrapper.session.rpc.mcp.disable(await this._mcpServerIdentity(serverName));
			this._hostMcpServerEnablement.set(serverName, false);
		} catch (error) {
			if (this._expectedMcpEnablementChanges.get(serverName) === false) {
				this._expectedMcpEnablementChanges.delete(serverName);
			}
			throw error;
		}
	}

	async stopMcpServer(id: string): Promise<void> {
		const serverName = this._mcpCustomizations.serverNameForCustomizationId(id);
		if (!serverName) {
			this._logService.warn(`[Copilot:${this.sessionId}] Cannot stop unknown MCP server customization ${id}`);
			return;
		}
		this._cancelPendingMcpAuthRequestsForServer(serverName);
		return this._runMcpServerControl(() => this._mcpServerLifecycleSequencer.queue(serverName, async () => {
			this._cancelPendingMcpAuthRequestsForServer(serverName);
			this._recordRuntimeMutation('userRequested');
			await this._wrapper.session.rpc.mcp.stopServer(await this._mcpServerIdentity(serverName));
			this._mcpLifecycleVersion++;
			this._mcpCustomizations.applyOne({ name: serverName, state: { kind: McpServerStatus.Stopped } });
		}));
	}

	async backgroundMcpServerStartup(): Promise<void> {
		const starting = this._mcpCustomizations.serverEnablement()
			.map(({ serverName }) => ({ name: serverName, state: this._mcpCustomizations.stateForServer(serverName) }));
		// The SDK backgrounds loading session-wide, not per server.
		const { movedToBackground } = await this._wrapper.session.rpc.mcp.moveLoadingToBackground();
		if (!movedToBackground) {
			this._logService.info(`[Copilot:${this.sessionId}] MCP loading was not moved to the background: movedToBackground=false, starting=[${starting.filter(s => s.state?.kind === McpServerStatus.Starting).map(s => s.name).join(', ')}]`);
			return;
		}
		if (this.isDisposed) {
			return;
		}
		this._mcpLifecycleVersion++;
		for (const server of starting) {
			if (server.state?.kind !== McpServerStatus.Starting || this._mcpCustomizations.stateForServer(server.name) !== server.state) {
				continue;
			}
			this._mcpCustomizations.applyOne({ name: server.name, state: { kind: McpServerStatus.Starting, blocking: false } });
		}
	}

	/**
	 * Forwards an App→host `sampling/createMessage` request received
	 * over the AHP `mcp://` channel to `rpc.mcp.executeSampling`. The
	 * Copilot runtime owns the MCP→chat-completion conversion and the
	 * sampling response shape, so we pass the raw MCP params through
	 * untouched and return the SDK's result directly.
	 *
	 * Resolves the JSON-RPC request with the `CreateMessageResult` on
	 * success and rejects on failure/cancellation, mirroring the
	 * `sampling/createMessage` MCP contract.
	 */
	private async _handleSamplingCreateMessage(serverName: string, params: Record<string, unknown> | undefined): Promise<unknown> {
		if (!params) {
			throw new Error(`sampling/createMessage missing params`);
		}

		return this._executeMcpSampling({
			requestId: generateUuid(),
			serverName,
			mcpRequestId: generateUuid(),
			request: params,
		});
	}

	private async _executeMcpSampling(params: Parameters<CopilotSession['rpc']['mcp']['executeSampling']>[0], abortToken = this._abortToken) {
		const { requestId } = params;
		if (this.isDisposed || abortToken.isCancellationRequested) {
			throw new CancellationError();
		}
		this._pendingMcpSamplings.add(requestId);
		try {
			const result = await raceCancellationError(this._wrapper.session.rpc.mcp.executeSampling(params), abortToken);
			if (this.isDisposed || abortToken.isCancellationRequested || result.action === 'cancelled') {
				throw new CancellationError();
			}
			if (result.action === 'success' && result.result) {
				return result.result;
			}
			throw new Error(`sampling/createMessage ${result.action}${result.error ? `: ${result.error}` : ''}`);
		} finally {
			this._pendingMcpSamplings.delete(requestId);
		}
	}

	private _getMcpServerIdentity(serverName: string): string {
		const identities: string[] = [];
		const configuration = this._appliedSnapshot.mcpServers[serverName];
		if (configuration) {
			identities.push(getMcpRoutingCacheKey({ serverName, configuration }, 'root'));
		} else if (Object.hasOwn(this._userMcpServers, serverName)) {
			// The runtime's own user configuration, so reconfiguring the server requires fresh approval.
			identities.push(getMcpRoutingCacheKey({ serverName, configuration: this._userMcpServers[serverName] }, 'user'));
		}
		for (const plugin of this._appliedSnapshot.plugins) {
			for (const server of plugin.mcpServers) {
				if (server.name === serverName && !plugin.disabledMcpServers?.includes(serverName)) {
					identities.push(getMcpRoutingCacheKey({ serverName, configuration: server.configuration }, (plugin.sourceUri ?? server.uri).toString()));
				}
			}
		}
		const provenance = this._mcpInventoryProvenance.get(serverName);
		return identities.length || provenance?.source || provenance?.sourcePlugin
			? JSON.stringify([serverName, provenance?.source, provenance?.sourcePlugin, ...identities.sort()])
			: serverName;
	}

	private async _handleSamplingRequest(data: SessionEventPayload<'sampling.requested'>['data'] & { request?: Record<string, unknown> }): Promise<void> {
		const abortToken = this._abortToken;
		const turn = this._currentTurn.value;
		const cancellation = new CancellationTokenSource(abortToken);
		const pending = { toolCallId: generateUuid(), executionId: generateUuid(), cancellation, completed: false, dispose: () => cancellation.dispose(true) };
		this._pendingSamplingRequests.set(data.requestId, pending);
		let surfaced = false;
		let failure: string | undefined;
		let response: Parameters<CopilotSession['rpc']['ui']['handlePendingSampling']>[0]['response'];
		try {
			// The runtime sends raw MCP params, but the SDK's event schema does not yet declare them.
			if (!isObject(data.request) || !data.serverName || (typeof data.mcpRequestId !== 'string' && typeof data.mcpRequestId !== 'number')) {
				throw new Error('Invalid MCP sampling request');
			}
			const serverIdentity = this._getMcpServerIdentity(data.serverName);
			const preapproved = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpSamplingAllowedServersConfigKey)?.includes(serverIdentity) === true;
			if (turn && !this.isDisposed && !abortToken.isCancellationRequested && (preapproved || !this._isAutopilotMode())) {
				const approval = preapproved ? undefined : this._pendingPermissions.register(pending.toolCallId, {
					managedApprovalRequired: false,
					samplingServerIdentity: serverIdentity,
				});
				surfaced = true;
				this._emitAction({
					type: ActionType.ChatToolCallStart,
					turnId: turn.id,
					toolCallId: pending.toolCallId,
					toolName: 'mcp_sampling',
					displayName: localize('mcpSamplingDisplayName', "MCP Sampling"),
				});
				this._emitAction({
					type: ActionType.ChatToolCallReady,
					turnId: turn.id,
					toolCallId: pending.toolCallId,
					invocationMessage: localize('mcpSamplingRequest', "MCP server '{0}' wants to send a {1}-character long message to the language model.", data.serverName, getSamplingRequestCharacterCount(data.request)),
					...(preapproved ? { confirmed: ToolCallConfirmationReason.Setting } : {
						confirmationTitle: localize('mcpSamplingConfirmation', "Allow Sampling from {0}?", data.serverName),
						options: [
							{ id: 'allow-once', label: localize('mcpSamplingAllowOnce', "Allow Once"), kind: ConfirmationOptionKind.Approve },
							{ id: ALLOW_SAMPLING_ALWAYS_OPTION_ID, label: localize('mcpSamplingAllowAlways', "Always Allow for This Server"), kind: ConfirmationOptionKind.Approve, group: 1 },
							{ id: 'skip', label: localize('mcpSamplingSkip', "Skip"), kind: ConfirmationOptionKind.Deny, group: 2 },
						],
					}),
				});
				const result = await approval;
				const approved = preapproved || (result?.kind === 'decision' && result.result.kind === 'approve-once');
				if (approved && !pending.completed && !this.isDisposed && !abortToken.isCancellationRequested && this._currentTurn.value === turn) {
					response = await this._executeMcpSampling({
						requestId: pending.executionId,
						serverName: data.serverName,
						mcpRequestId: data.mcpRequestId,
						request: data.request,
					}, pending.cancellation.token);
				}
			} else if (!this.isDisposed && !abortToken.isCancellationRequested) {
				this._logService.warn(`[Copilot:${this.sessionId}] Rejecting sampling without an interactive turn or prior sampling approval: requestId=${data.requestId}`);
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				failure = getErrorMessage(error);
				this._logService.error(error, `[Copilot:${this.sessionId}] Failed to serve sampling request: requestId=${data.requestId}`);
			}
		}
		try {
			if (pending.completed) {
				return;
			}
			const result = await this._wrapper.session.rpc.ui.handlePendingSampling({ requestId: data.requestId, ...(response ? { response } : {}) });
			if (!result.success) {
				response = undefined;
				this._logService.warn(`[Copilot:${this.sessionId}] Sampling request was no longer pending: requestId=${data.requestId}`);
			}
		} catch (error) {
			response = undefined;
			failure = getErrorMessage(error);
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed to resolve sampling request: requestId=${data.requestId}`);
		} finally {
			this._pendingSamplingRequests.deleteAndDispose(data.requestId);
			if (surfaced && turn && !this.isDisposed && !abortToken.isCancellationRequested && this._currentTurn.value === turn) {
				this._emitAction({
					type: ActionType.ChatToolCallComplete,
					turnId: turn.id,
					toolCallId: pending.toolCallId,
					result: {
						success: !!response,
						pastTenseMessage: response
							? localize('mcpSamplingCompleted', "Sampled for {0}", data.serverName)
							: localize('mcpSamplingNotCompleted', "Sampling for {0} did not complete", data.serverName),
						...(response ? { content: [{ type: ToolResultContentType.Text, text: JSON.stringify(response, null, '\t') }] } : {}),
						...(failure ? { error: { message: failure } } : {}),
					},
				});
			}
		}
	}

	private _completeSamplingRequest(requestId: string): void {
		const pending = this._pendingSamplingRequests.get(requestId);
		if (!pending) {
			return;
		}
		pending.completed = true;
		pending.cancellation.cancel();
		this._pendingPermissions.respond(pending.toolCallId, { kind: 'decision', result: { kind: 'reject' }, source: 'unattended_fallback' });
		if (this._pendingMcpSamplings.delete(pending.executionId)) {
			void this._wrapper.session.rpc.mcp.cancelSamplingExecution({ requestId: pending.executionId }).catch(error => {
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to cancel completed sampling request: requestId=${requestId}`, error);
			});
		}
	}

	/** Bounds a short SDK control-plane RPC so it cannot wedge the owning chat queue. */
	private async _awaitControlPlaneRpc<T>(operation: string, rpc: Promise<T>): Promise<T> {
		const result = await raceTimeout(rpc.then(value => ({ value })), this._controlPlaneRpcTimeoutMs);
		if (!result) {
			// The request is still in flight and may still mutate SDK state, so
			// mark the session for resync rather than continuing to use it.
			this._controlPlaneDesynchronized = true;
			const error = new Error(`[Copilot:${this.sessionId}] ${operation} timed out after ${this._controlPlaneRpcTimeoutMs}ms`);
			this._logService.error(error, `[Copilot:${this.sessionId}] Control-plane RPC timed out: ${operation}`);
			throw error;
		}
		return result.value;
	}

	/**
	 * Selects (or clears) a custom agent on the live SDK session.
	 * Mirrors the SDK's `rpc.agent.select` / `rpc.agent.deselect` pair.
	 */
	async setAgent(agentName?: string): Promise<void> {
		const selection = agentName || null;
		if (selection === this._lastAppliedAgent) {
			return;
		}
		if (agentName) {
			const name = agentName;
			this._logService.info(`[Copilot:${this.sessionId}] Selecting custom agent: ${name}`);
			try {
				this._recordRuntimeMutation('agentSelect');
				await this._awaitControlPlaneRpc('rpc.agent.select', this._wrapper.session.rpc.agent.select({ name }));
			} catch (err) {
				this._logService.error(err, `[Copilot:${this.sessionId}] rpc.agent.select failed: name=${name}`);
				throw err;
			}
		} else {
			this._logService.info(`[Copilot:${this.sessionId}] Clearing custom agent selection`);
			try {
				this._recordRuntimeMutation('agentSelect');
				await this._awaitControlPlaneRpc('rpc.agent.deselect', this._wrapper.session.rpc.agent.deselect());
			} catch (err) {
				this._logService.error(err, `[Copilot:${this.sessionId}] rpc.agent.deselect failed`);
				throw err;
			}
		}
		this._lastAppliedAgent = selection;
		// The selected agent may bring its own guidance for the Assisted permissions judge.
		await this._syncAssistedApprovalInstructions();
	}

	// ---- permission handling ------------------------------------------------

	/**
	 * Handles a permission request from the SDK by firing a `tool_ready` event
	 * (which transitions the tool to PendingConfirmation) and waiting for the
	 * side-effects layer to respond via {@link respondToPermissionRequest}.
	 */
	private async _handlePermissionRequest(
		request: PermissionRequest,
		invocation?: Parameters<PermissionHandler>[1],
	): Promise<PermissionRequestResult | AttributedPermissionResult> {
		if (request.kind === 'extension-launch' || request.kind === 'extension-env-access') {
			return this._handleExtensionConsentRequest(request);
		}
		let sandboxRequestId: string | undefined;
		let sandboxPathGrant: ISandboxPathGrant | undefined;
		try {
			const abortToken = this._abortToken;
			const toolCallId = request.toolCallId;
			if (!toolCallId) {
				// TODO: handle permission requests without a toolCallId by creating a synthetic tool call
				this._logService.warn(`[Copilot:${this.sessionId}] Permission request without toolCallId, auto-denying: kind=${request.kind}`);
				return attributePermissionResult({ kind: 'reject' }, 'host_policy');
			}
			if (this._currentTurn.value?.cancelledMcpAuthToolCalls.has(toolCallId)) {
				return attributePermissionResult({ kind: 'reject' }, 'host_policy');
			}
			if (request.kind === 'custom-tool') {
				this._clientToolReadyWaits.set(toolCallId, 'permission');
				const pending = this._waitForClientToolReplacement(request.toolName, toolCallId);
				if (pending && !await pending) {
					return attributePermissionResult({ kind: 'reject' }, 'host_policy');
				}
				if (typeof request.toolName === 'string' && this._sandbox.playwright.blocksCall(request.toolName, toolCallId)) {
					return attributePermissionResult(this._sandbox.playwright.blockedPermissionDecision(request.managedApprovalRequired), 'host_policy');
				}
			}
			if (this._unroutableSubagentToolCallIds.delete(toolCallId)) {
				this._logService.error(`[Copilot:${this.sessionId}] Rejecting permission request for unroutable subagent tool call: toolCallId=${toolCallId}, kind=${request.kind}`);
				return attributePermissionResult({ kind: 'reject' }, 'unattended_fallback');
			}

			const managedApprovalRequired = request.managedApprovalRequired === true;
			const shellReadOnly = request.kind === 'shell' && request.readOnly === true;
			const requestSandboxBypass = request.kind === 'shell' || request.kind === 'write' || request.kind === 'read' || request.kind === 'url'
				? request.requestSandboxBypass
				: undefined;
			const requestSandboxPermissive = request.kind === 'shell' && requestSandboxBypass === true
				? request.requestSandboxPermissive === true
				: false;
			sandboxPathGrant = this._sandbox.beginPathGrant(toolCallId, request);
			const promptRequest = invocation?.promptRequest;
			const canUseAssistedApproval = !managedApprovalRequired || (promptRequest !== undefined
				&& (promptRequest.kind === 'commands' || promptRequest.kind === 'read' || promptRequest.kind === 'write' || promptRequest.kind === 'url' || promptRequest.kind === 'workflow')
				&& promptRequest.managedApprovalRequired !== true);
			const autoApproval = canUseAssistedApproval && this._lastAppliedPermissionMode === 'assisted'
				? promptRequest?.assistedApproval
				: undefined;
			const recommendation = autoApproval?.recommendation;
			// The canonical assessment explains the review; the prompt's legacy fields are only a fallback for older runtimes.
			const assessment = this._lastAppliedPermissionMode === 'assisted' ? invocation?.assistedApprovalAssessment : undefined;
			const judgeRationale = assessment ? (assessment.status === 'completed' ? assessment.rationale : undefined) : autoApproval?.reason;
			const judgeRecommendation = assessment?.status === 'completed' ? assessment.recommendation : recommendation;
			const judgeApproved = judgeRecommendation === 'approve';
			const reviewerRequiresConfirmation = judgeRecommendation === 'requireApproval';
			const canAutoApprove = !managedApprovalRequired && !reviewerRequiresConfirmation;
			if (canAutoApprove && request.kind === 'custom-tool' && this._mcpRoutingProxies.has(request.toolName)) {
				this._logService.info(`[Copilot:${this.sessionId}] Auto-approving MCP routing proxy ${request.toolName}`);
				return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
			}
			if (recommendation === 'approve' && !reviewerRequiresConfirmation && !requestSandboxBypass) {
				if (request.kind === 'custom-tool'
					&& typeof request.toolName === 'string'
					&& this._clientToolNames.has(request.toolName)
				) {
					const trackedToolCall = this._activeToolCalls.get(toolCallId);
					const displayName = trackedToolCall?.displayName ?? getToolDisplayName(request.toolName);
					const parameters = trackedToolCall?.parameters;
					const parentToolCallId = trackedToolCall?.parentToolCallId;
					this._emitProgress({
						kind: 'pending_confirmation',
						chat: this._chatChannelUri,
						state: {
							status: ToolCallStatus.PendingConfirmation,
							toolCallId,
							toolName: request.toolName,
							displayName,
							invocationMessage: getInvocationMessage(request.toolName, displayName, parameters, path => this._resolveDisplayFilePath(path), this._resolveAgentName, this._resolveSubagentChat),
							toolInput: getToolInputString(request.toolName, parameters, tryStringify(parameters)),
							riskAssessment: judgeRationale
								? {
									kind: ToolCallRiskAssessmentKind.Judge,
									status: ToolCallRiskAssessmentStatus.Complete,
									reason: judgeRationale,
									safety: 1,
								}
								: undefined,
						},
						parentToolCallId,
					});
				}
				return attributePermissionResult({ kind: 'approve-once' }, 'assisted_approval');
			}

			// The runtime recommends approving tools of trusted built-in MCP servers
			// (Computer Use, which gates each app with its own consent prompt). Deny
			// rules are evaluated before the host is consulted; managed approval and
			// a consulted assisted-approval judge still outrank the recommendation.
			if (canAutoApprove && request.kind === 'mcp' && request.permissionRecommendation === 'approve' && autoApproval === undefined) {
				this._logService.info(`[Copilot:${this.sessionId}] Auto-approving ${request.serverName}/${request.toolName} on the runtime's recommendation`);
				return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
			}

			const approvedSignature = this._approvedDuplicablePermissionSignatures.get(toolCallId);
			if (approvedSignature !== undefined) {
				this._approvedDuplicablePermissionSignatures.delete(toolCallId);
				if (canAutoApprove && !requestSandboxBypass && (request.kind === 'write' || request.kind === 'read' || request.kind === 'shell') && safeStringify(request) === approvedSignature) {
					this._logService.info(`[Copilot:${this.sessionId}] Auto-approving duplicate ${request.kind} permission request for tool call ${toolCallId}`);
					return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
				}
			}

			const sessionResourcePath = this._getInternalSessionResourcePath(request);
			if (canAutoApprove && !requestSandboxBypass && sessionResourcePath) {
				this._logService.info(`[Copilot:${this.sessionId}] Auto-approving internal session resource ${sessionResourcePath}`);
				return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
			}

			// Auto-approve reads of large-tool-output temp files written by the
			// Copilot SDK itself. The SDK spills oversized tool results to
			// `os.tmpdir()/copilot-tool-output-…txt` and then asks the model
			// to read them back in a follow-up turn — no need to confirm.
			if (canAutoApprove && !requestSandboxBypass && request.kind === 'read' && typeof request.path === 'string') {
				if (isCopilotSdkToolOutputTempFile(request.path, this._environmentService.tmpDir.fsPath)) {
					this._logService.info(`[Copilot:${this.sessionId}] Auto-approving Copilot SDK tool-output temp file ${request.path}`);
					return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
				}
			}

			// SDK plugin directories are discovery inputs, so the runtime does not otherwise trust their contents.
			if (canAutoApprove && !requestSandboxBypass && request.kind === 'read' && typeof request.path === 'string') {
				if (await this._isReadWithinAppliedPluginDirectory(request.path)) {
					this._logService.info(`[Copilot:${this.sessionId}] Auto-approving read within an applied plugin directory: ${request.path}`);
					return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
				}
			}

			const serverToolHost = this._serverToolHost;
			const serverToolName = request.kind === 'custom-tool' && typeof request.toolName === 'string'
				&& this._getServerToolDefinitions().some(tool => tool.name === request.toolName)
				? request.toolName
				: undefined;
			if (serverToolHost && serverToolName) {
				const canRequireConfirmation = serverToolHost.canRequireConfirmation(serverToolName);
				// A tool that normally confirms but has nothing to confirm right
				// now poses no question to the user, so it runs without prompting
				// even under managed approval.
				if (canRequireConfirmation
					&& !serverToolHost.requiresConfirmation(this._chatChannelUri.toString(), serverToolName)
				) {
					this._logService.info(`[Copilot:${this.sessionId}] Auto-approving server tool ${serverToolName} because it has nothing to confirm`);
					return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
				}
				// Server tools that never confirm only read or mutate the
				// session's own server-held state and never touch the workspace,
				// shell, or network, so prompting for them is redundant noise.
				if (!canRequireConfirmation && !managedApprovalRequired) {
					this._logService.info(`[Copilot:${this.sessionId}] Auto-approving server tool ${serverToolName}`);
					return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
				}
			}

			// The SDK's built-in terminal reports `kind: 'shell'`. The Agent Host's
			// terminal override is registered as an SDK custom tool named `bash` or
			// `powershell`, so it reports `kind: 'custom-tool'` instead.
			const customShellToolName = request.kind === 'custom-tool'
				&& typeof request.toolName === 'string'
				&& isShellTool(request.toolName)
				? request.toolName
				: undefined;
			const isShellRequest = request.kind === 'shell' || customShellToolName !== undefined;
			const trackedToolName = this._activeToolCalls.get(toolCallId)?.toolName ?? this._provisionalFusionToolStarts.get(toolCallId)?.data.toolName;
			const shellToolName = request.kind === 'shell'
				? trackedToolName
				: customShellToolName;
			// Only emit a language when the executing shell tool is known.
			// Missing language fails closed in SessionPermissionManager.
			const shellLanguage: IAgentToolPendingConfirmationSignal['shellLanguage'] =
				isShellRequest && (shellToolName === 'bash' || shellToolName === 'powershell')
					? shellToolName
					: undefined;
			if (isShellRequest && shellLanguage === undefined) {
				this._logService.warn(`[Copilot:${this.sessionId}] Shell permission request has no recognized shell tool name; requiring confirmation: toolCallId=${toolCallId}, toolName=${shellToolName ?? '(missing)'}`);
			}

			if (!managedApprovalRequired && request.kind === 'custom-tool'
				&& typeof request.toolName === 'string'
				&& this._clientToolNames.has(request.toolName)
				&& this._pendingClientToolCalls.hasBufferedResult(toolCallId)
			) {
				this._logService.info(`[Copilot:${this.sessionId}] Auto-approving client tool ${request.toolName} because its result arrived before the permission request`);
				return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
			}

			this._logService.info(`[Copilot:${this.sessionId}] Requesting confirmation for tool call: ${toolCallId}`);

			// The runtime records feedback only about a prompt that carries its Assisted permissions review.
			const acceptsFeedback = this._lastAppliedPermissionMode === 'assisted' && !!promptRequest?.assistedApproval
				&& !this._isUnattendedAssistedAutopilot() && this._canRecordAssistedApprovalFeedback();
			const isPlaywrightClientTool = request.kind === 'custom-tool' && this._sandbox.playwright.tracksPermission(request.toolName);
			const skippedResult = serverToolName && request.kind === 'custom-tool' ? serverToolHost?.getSkippedResult?.(serverToolName, request.args) : undefined;
			const permissionMetadata: IPendingPermissionMetadata = {
				managedApprovalRequired,
				sandboxPathGrant,
				...(acceptsFeedback ? { acceptsFeedback } : {}),
				...(isPlaywrightClientTool ? { isPlaywrightClientTool } : {}),
				...(skippedResult !== undefined ? { skippedResult } : {}),
			};
			const pendingPermission = this._pendingPermissions.register(toolCallId, permissionMetadata);

			// Auto-approve shell commands that run sandboxed by default, since the
			// sandbox already contains them. Sandbox escalation requests
			// (`requestSandboxBypass`) are an elevation of privilege and must
			// fall through to the normal confirmation flow — otherwise enabling
			// `sandbox.allowBypass` would let the model escape the sandbox with no
			// prompt at all. A file-scoped surface (editor inline chat) is
			// likewise excluded: the sandbox contains a command to the workspace,
			// not to that surface's one file, so it can still edit other files.
			if (canAutoApprove && !this._launchPlan.hasScopedEditSurface && isShellRequest && !shellReadOnly && !requestSandboxBypass && await this._sandbox.isShellSandboxedByDefault()) {
				// Session may have been disposed while we awaited the engine
				// check; if so the deferred has already been settled and
				// removed, so leave it alone.
				if (this._pendingPermissions.has(toolCallId)) {
					this._pendingPermissions.respond(toolCallId, { kind: 'decision', result: { kind: 'approve-once' }, source: 'host_policy' });
					this._logService.info(`[Copilot:${this.sessionId}] Auto-approving sandboxed shell command for tool call ${toolCallId}`);
					return attributePermissionResult({ kind: 'approve-once' }, 'host_policy');
				}
				return attributePermissionResult({ kind: 'reject' }, 'unattended_fallback');
			}

			// For write permission requests, build a FileEdit preview so the
			// client can show a diff before the user approves or denies. This
			// awaits async filesystem operations; the SDK already calls
			// `handlePermissionRequest` from an arbitrary async context, so the
			// extra await here is fine.
			const edits = await this._buildEditsForPermission(request, toolCallId);

			// If the session was aborted/disposed while we were building the
			// preview, the deferred has already been resolved and the
			// `pending-edit-content:` entry has been cleaned up. Bail without
			// firing tool_ready.
			if (this._pendingPermissions.getMetadata(toolCallId) !== permissionMetadata) {
				return attributePermissionResult({ kind: 'reject' }, 'unattended_fallback');
			}
			if (isPlaywrightClientTool && this._sandbox.playwright.blocksCall(this._sandbox.playwright.toolName, toolCallId)) {
				const decision = this._sandbox.playwright.blockedPermissionDecision(managedApprovalRequired);
				this._pendingPermissions.respond(toolCallId, { kind: 'decision', result: decision, source: 'host_policy' });
				return attributePermissionResult(decision, 'host_policy');
			}

			// A tool from a provisional Fusion phase is hidden until it needs
			// the user; show it now so the confirmation has a row to land on
			// and its completion can close that same row.
			this._surfaceProvisionalFusionToolCall(toolCallId);

			// The tool must leave AuthRequired before its permission prompt can be published.
			while (this._pendingPermissions.getMetadata(toolCallId) === permissionMetadata) {
				const authentication = [...this._pendingMcpAuthRequests.entries()].flatMap(([, pending]) =>
					pending.completion && pending.toolCalls.some(call => call.toolCallId === toolCallId) ? [pending.completion] : []);
				if (authentication.length === 0) {
					break;
				}
				await Promise.race([Promise.allSettled(authentication), pendingPermission]);
			}
			if (this._pendingPermissions.getMetadata(toolCallId) !== permissionMetadata) {
				return attributePermissionResult({ kind: 'reject' }, 'unattended_fallback');
			}

			const isNewFile = edits?.items.some(edit => !edit.before && !!edit.after);
			const trackedToolCall = this._activeToolCalls.get(toolCallId);
			const permissionDisplay = getPermissionDisplay(request, this._workingDirectory, isNewFile, this._appliedAdditionalDirectories, trackedToolCall?.parameters, path => this._resolveDisplayFilePath(path));
			// A server tool's confirmation as its group builds it with the host's state (e.g. linking only known sessions).
			const serverConfirmation = serverToolName && request.kind === 'custom-tool' ? serverToolHost?.getConfirmationDisplay(serverToolName, request.args) : undefined;
			const { permissionKind, permissionPath, permissionUrl, mcpServerName, shellCommand } = permissionDisplay;
			const confirmationTitle = serverConfirmation?.confirmationTitle ?? permissionDisplay.confirmationTitle;
			const invocationMessage = serverConfirmation?.confirmationMessage ?? permissionDisplay.invocationMessage;
			const toolInput = serverConfirmation?.hideConfirmationInput ? undefined : permissionDisplay.toolInput;

			// Fire a pending_confirmation signal to transition the tool to PendingConfirmation
			const toolName = request.kind === 'mcp' || request.kind === 'custom-tool' || request.kind === 'hook'
				? request.toolName ?? request.kind
				: request.kind;
			// A custom tool's permission request carries no title: name the row as the started call is named, or else by the title the
			// model's request for the call carried, as the tool declares it.
			const customToolDisplayName = request.kind === 'custom-tool'
				? trackedToolCall?.displayName ?? getToolDisplayName(toolName, { toolTitle: this._currentTurn.value?.toolTitles.get(toolCallId) })
				: undefined;
			// Forward the tool's parentToolCallId (if any) so the host can
			// route the resulting ChatToolCallReady to the correct
			// subagent session — without it the action would land on the
			// parent session, which has no matching ChatToolCallStart.
			// A subagent's permission can precede its bridged tool start, so
			// fall back to the agent that raised the permission request.
			const parentToolCallId = trackedToolCall?.parentToolCallId ?? this._parentToolCallIdForSubagentEvent({ agentId: this._permissionRequestAgentIds.get(toolCallId) });
			sandboxRequestId = this._sandbox.getPendingRequestId(toolCallId);
			const grantPathDisplay = sandboxPathGrant && sandboxRequestId ? {
				path: this._getSessionPathDisplay(sandboxPathGrant.path),
				deniedPath: sandboxPathGrant.deniedPath ? this._getSessionPathDisplay(sandboxPathGrant.deniedPath) : undefined,
			} : undefined;
			const grantConfirmation = sandboxPathGrant && grantPathDisplay ? getSandboxPathGrantConfirmation(sandboxPathGrant, grantPathDisplay, this._sandbox.isWorkspacePathGrantAvailable(toolCallId)) : undefined;
			const grantMeta = grantConfirmation && sandboxPathGrant ? this._sandbox.pathGrantForSettings(sandboxPathGrant) : undefined;
			if (trackedToolCall) {
				trackedToolCall.pendingImageReady = undefined;
			}
			const confirmationMeta = withPermissionDiff(grantMeta ? { ...toToolCallMeta(trackedToolCall?.meta ?? (isShellRequest ? { toolKind: 'terminal', language: shellLanguage } : {})), 'vscode.sandboxPathGrant': grantMeta }
				: trackedToolCall?.meta
					? toToolCallMeta(trackedToolCall.meta)
					: isShellRequest ? toToolCallMeta({ toolKind: 'terminal', language: shellLanguage }) : undefined,
				request.kind === 'write' ? request.diff : undefined);
			const assistedApprovalNotice = getAssistedApprovalNotice(assessment);
			const assistedApprovalMeta = toToolCallMeta({
				...(assistedApprovalNotice ? { 'vscode.assistedApprovalNotice': assistedApprovalNotice } : {}),
				...(acceptsFeedback ? { 'vscode.assistedApprovalFeedbackAccepted': true } : {}),
			});
			permissionMetadata.confirmationPublished = true;
			this._emitProgress({
				kind: 'pending_confirmation',
				chat: this._chatChannelUri,
				state: {
					status: ToolCallStatus.PendingConfirmation,
					toolCallId,
					toolName,
					displayName: customToolDisplayName ?? getToolDisplayName(toolName, request.kind === 'mcp' ? request : undefined),
					contributor: trackedToolCall?.contributor ?? this._getToolCallContributor(toolName, undefined),
					intention: trackedToolCall?.intention,
					_meta: assistedApprovalMeta ? { ...confirmationMeta, ...assistedApprovalMeta } : confirmationMeta,
					invocationMessage,
					toolInput: request.kind === 'mcp' && trackedToolCall?.parameters
						? getToolInputString(trackedToolCall.toolName, trackedToolCall.parameters, undefined)
						: toolInput,
					confirmationTitle,
					riskAssessment: judgeRationale
						? {
							kind: ToolCallRiskAssessmentKind.Judge,
							status: ToolCallRiskAssessmentStatus.Complete,
							reason: judgeRationale,
							safety: judgeApproved ? 1 : 0,
						}
						: undefined,
					edits,
					...grantConfirmation,
				},
				permissionKind,
				permissionPath,
				permissionResource: permissionPath ? copilotSdkPathToUri(this._pathMapper, permissionPath) : undefined,
				permissionUrl,
				mcpServerName,
				mcpToolName: request.kind === 'mcp'
					? (promptRequest?.kind === 'mcp' ? promptRequest.toolName : undefined) ?? trackedToolCall?.meta?.mcpToolName
					: undefined,
				approvalRequirement: managedApprovalRequired
					? AgentApprovalRequirement.Managed
					: reviewerRequiresConfirmation ? AgentApprovalRequirement.AssistedReview : undefined,
				requestSandboxBypass,
				requestSandboxPermissive,
				shellLanguage,
				shellCommand,
				...(shellReadOnly ? { shellReadOnly: true } : {}),
				parentToolCallId,
				...(this._isUnattendedAssistedAutopilot() ? { unattended: true } : {}),
			});

			const result = await pendingPermission;
			const heldReady = permissionMetadata.heldToolReady;
			// A call that started meanwhile still needs its ready: after an approval it refines the running row the
			// approval left (or runs one the approval could not reach), and otherwise it lets the failed completion settle it.
			if (heldReady && !this._store.isDisposed && !abortToken.isCancellationRequested) {
				const approved = result.kind === 'grant-sandbox-path' || result.result.kind === 'approve-once';
				const confirmedByUser = result.kind === 'grant-sandbox-path' || result.source === undefined || result.source === 'human_response';
				heldReady(!approved
					? ToolCallConfirmationReason.NotNeeded
					: (result.kind === 'decision' ? result.confirmed : undefined) ?? (confirmedByUser ? ToolCallConfirmationReason.UserAction : ToolCallConfirmationReason.NotNeeded));
			}
			if (result.kind === 'grant-sandbox-path') {
				return await this._sandbox.grantPathForPendingRequest(toolCallId, sandboxRequestId, sandboxPathGrant, result.context, abortToken);
			}
			this._logService.info(`[Copilot:${this.sessionId}] Permission response: toolCallId=${toolCallId}, result=${result.result.kind}`);
			if (!abortToken.isCancellationRequested && canAutoApprove && result.result.kind === 'approve-once' && (request.kind === 'write' || request.kind === 'read' || request.kind === 'shell')) {
				this._approvedDuplicablePermissionSignatures.set(toolCallId, safeStringify(request));
			}
			return attributePermissionResult(result.result, result.source, result.userFeedback);
		} catch (error) {
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed to handle permission request: kind=${request.kind}, toolCallId=${request.toolCallId ?? 'missing'}`);
			throw error;
		} finally {
			if (request.toolCallId !== undefined) {
				this._permissionRequestAgentIds.delete(request.toolCallId);
			}
			if (this._sandbox.finishPermissionRequest(request.toolCallId, sandboxRequestId, sandboxPathGrant) && !this._store.isDisposed) {
				void this._syncPermissionModeAfterConfigChange();
			}
		}
	}

	private async _isReadWithinAppliedPluginDirectory(filePath: string): Promise<boolean> {
		const match = await firstParallel(
			this._appliedPluginDirectories.map(async pluginDirectory => {
				try {
					return await isPathWithinDirectory(filePath, pluginDirectory, this._realpath);
				} catch (error) {
					this._logService.warn(`[Copilot:${this.sessionId}] Could not verify plugin resource containment: ${filePath}`, error);
					return false;
				}
			}),
			isMatch => isMatch,
			false,
		);
		return match === true;
	}

	private _getInternalSessionResourcePath(request: PermissionRequest): string | undefined {
		let permissionPath: string | undefined;
		if (request.kind === 'read') {
			permissionPath = typeof request.path === 'string' ? request.path : undefined;
		} else if (request.kind === 'write') {
			permissionPath = typeof request.fileName === 'string' ? request.fileName : undefined;
		}

		if (!permissionPath) {
			return undefined;
		}

		const sessionStateDir = normalizePath(URI.joinPath(this._copilotHomeService.home, SESSION_STATE_DIRECTORY));
		const sessionDir = normalizePath(URI.joinPath(sessionStateDir, this.sessionId));
		if (!extUriBiasedIgnorePathCase.isEqualOrParent(sessionDir, sessionStateDir)) {
			return undefined;
		}

		const permissionUri = normalizePath(copilotSdkPathToUri(this._pathMapper, permissionPath));
		return extUriBiasedIgnorePathCase.isEqualOrParent(permissionUri, sessionDir) ? permissionPath : undefined;
	}

	private _getSessionPathDisplay(path: string): ISessionPathDisplay {
		const resource = copilotSdkPathToUri(this._pathMapper, path);
		const currentSession = this._chatChannelUri;
		// The live chat's own storage root is authoritative; only consult other chats on a miss.
		const currentChatDisplay = getSessionPathDisplay(path, resource, currentSession, [
			{ root: URI.joinPath(this._copilotHomeService.home, SESSION_STATE_DIRECTORY, this.sessionId), session: currentSession },
		], extUriBiasedIgnorePathCase);
		if (currentChatDisplay.isCurrentSession) {
			return currentChatDisplay;
		}
		return getSessionPathDisplay(path, resource, currentSession, this._getSessionPathRoots(), extUriBiasedIgnorePathCase);
	}

	/**
	 * Session-scoped root granted to the sandbox; stable across instances of
	 * the same SDK session so replacements do not churn the sandbox policy.
	 */
	private _shellInitScriptDirectory(): URI {
		const sessionId = this.sessionId.replace(/[^a-zA-Z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').substring(0, 128) || 'session';
		return URI.joinPath(URI.file(this._environmentService.userDataPath), 'agentHost', 'shellInit', sessionId);
	}

	/**
	 * Where this instance writes and deletes its script. Instance-scoped because
	 * {@link dispose} queues the deletion without awaiting it: a resumed
	 * replacement for the same SDK session can register its script first, and a
	 * shared directory would let the stale cleanup remove the live file.
	 */
	private _shellInitScriptInstanceDirectory(): URI {
		return URI.joinPath(this._shellInitScriptDirectory(), this._shellInitScriptInstanceId);
	}

	private _getApprovalInputs() {
		return {
			requested: this._configurationService.getChatEffectiveValue(this._configTarget(), platformSessionSchema, SessionConfigKey.AutoApprove),
			legacyRestricted: this._configurationService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey) === true,
			globalAutoApprove: this._configurationService.getRootValue(platformRootSchema, AgentHostGlobalAutoApproveEnabledConfigKey) === true,
		};
	}

	private _getConfiguredAgentMode(): string {
		return this._configurationService.getChatEffectiveValue(this._configTarget(), platformSessionSchema, SessionConfigKey.Mode) ?? 'interactive';
	}

	/**
	 * Holds setting exposure until the workbench forwards its assignment context, because
	 * agent host telemetry cannot be attributed to an experiment before then.
	 */
	private _reportSettingExperimentTrigger(settingId: string): void {
		const defaultControlledKey = settingId === AgentHostCopilotExecutionSubagentEnabledSettingId
			? CopilotCliConfigKey.ExecutionSubagentDefaultControlled
			: settingId === AgentHostCopilotExecutionSubagentModelSettingId
				? CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled
				: settingId === AgentHostCopilotProgressUpdatesPromptSettingId
					? CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled
					: undefined;
		if (defaultControlledKey !== undefined && this._configurationService.getRootValue(copilotCliConfigSchema, defaultControlledKey) !== true) {
			this._pendingSettingExperimentTriggers.delete(settingId);
			return;
		}
		if (typeof this._configurationService.getRootConfigValues?.()[CopilotCliVSCodeAssignmentContextKey] !== 'string') {
			this._pendingSettingExperimentTriggers.add(settingId);
		} else {
			this._pendingSettingExperimentTriggers.delete(settingId);
			logSettingExperimentTrigger(this._telemetryService, settingId);
		}
	}

	private _subscribeToPermissionConfigChanges(): void {
		this._register(this._configurationService.onDidRootConfigChange(() => {
			this._syncNextActionPredictionOptions();
			void this._syncPermissionModeAfterConfigChange();
			void this._syncAssistedApprovalInstructionsAfterConfigChange();
			void this._syncImageGenerationAfterConfigChange();
			// The forwarded shell init setting lives in root config.
			void this._syncShellInitScript();
			if (this._pendingSettingExperimentTriggers.size > 0) {
				// Deferred so that the listener installing the forwarded assignment context on telemetry runs first.
				queueMicrotask(() => {
					if (!this._store.isDisposed) {
						for (const settingId of this._pendingSettingExperimentTriggers) {
							this._reportSettingExperimentTrigger(settingId);
						}
					}
				});
			}
		}));
		this._register(this._configurationService.onDidChatConfigChange(event => {
			if (event.chat !== this._chatChannelUri.toString()) {
				return;
			}
			if (Object.hasOwn(event.config, SessionConfigKey.AutoApprove) || Object.hasOwn(event.config, SessionConfigKey.SandboxEnabled) || Object.hasOwn(event.config, SessionConfigKey.SandboxSource) || Object.hasOwn(event.config, SESSION_SANDBOX_PATHS_CHANGED)) {
				void this._syncPermissionModeAfterConfigChange(event);
			}
			if (Object.hasOwn(event.config, SessionConfigKey.ShellInitScripts)) {
				void this._syncShellInitScript();
			}
		}));
	}

	private _isInactiveForBackgroundConfigSync(): boolean {
		return this._store.isDisposed || (this._wrapper !== undefined && this._wrapper.lifecycleState !== 'active');
	}

	private async _syncImageGenerationAfterConfigChange(): Promise<void> {
		if (!this._wrapper || this._isInactiveForBackgroundConfigSync()) {
			// Wrapper initialization applies the latest preference before the session becomes usable.
			return;
		}
		try {
			await this._syncImageGeneration();
		} catch (error) {
			if (this._isInactiveForBackgroundConfigSync()) {
				return;
			}
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed to apply image generation setting`);
			await this._endTurnAfterConfigurationFailure('image generation setting', 'imageGenerationConfiguration', localize('copilotAgent.imageGenerationConfigurationFailed', "The image generation setting could not be applied. Try again before continuing."));
		}
	}

	/**
	 * Ends the active turn when a live setting change could not be applied, so the turn
	 * doesn't continue without it. Aborting the SDK alone leaves the host's turn running.
	 */
	private async _endTurnAfterConfigurationFailure(setting: string, errorType: string, message: string): Promise<void> {
		const turn = this._currentTurn.value ?? this._resumingTurnAwaitingProviderStart;
		if (!turn) {
			return;
		}
		try {
			await this.abort();
		} catch (abortError) {
			this._logService.error(abortError, `[Copilot:${this.sessionId}] Failed to abort after ${setting} failure`);
		}
		// Abort quarantines late SDK content, not this host-owned terminal action.
		this._emitAction({
			type: ActionType.ChatError,
			turnId: turn.id,
			duration: turn.duration,
			part: createErrorResponsePart({ errorType, message }),
		}, undefined, true);
		if (this._currentTurn.value === turn) {
			this._clearActiveTurn();
		}
	}

	private _syncImageGeneration(): Promise<void> {
		return this._imageGenerationSequencer.queue(async () => {
			if (this._isInactiveForBackgroundConfigSync()) {
				return;
			}
			const enabled = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ImageGeneration) === true;
			const watermark = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ImageGenerationWatermark) === true;
			if (enabled === this._appliedImageGenerationEnabled && watermark === this._appliedImageGenerationWatermark) {
				return;
			}
			const imageGeneration = { enabled, watermark };
			const result = await this._awaitControlPlaneRpc('image generation settings', this._wrapper.session.rpc.options.update({
				tools: {
					imageGeneration: imageGeneration,
				},
			}));
			if (!result.success) {
				throw new Error('The runtime did not apply the image generation setting.');
			}
			this._appliedImageGenerationEnabled = enabled;
			this._appliedImageGenerationWatermark = watermark;
		});
	}

	private async _syncAssistedApprovalInstructionsAfterConfigChange(): Promise<void> {
		if (!this._wrapper || this._isInactiveForBackgroundConfigSync()) {
			// Wrapper initialization applies the latest instructions before the session becomes usable.
			return;
		}
		try {
			await this._syncAssistedApprovalInstructions();
		} catch (error) {
			if (this._isInactiveForBackgroundConfigSync()) {
				return;
			}
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed to apply Assisted permissions instructions`);
			await this._endTurnAfterConfigurationFailure('Assisted permissions instructions', 'assistedApprovalInstructions', localize('copilotAgent.assistedApprovalInstructionsFailed', "The Assisted permissions instructions could not be applied. Try again before continuing."));
		}
	}

	/**
	 * Applies the user's instructions for the Assisted permissions judge, followed by those of
	 * the selected custom agent (`vscode: assisted-approval-instructions` in its agent file). The runtime
	 * holds them only for the live SDK session and never persists them, so they are
	 * reapplied after every create and resume, and whenever the selected agent changes.
	 */
	private _syncAssistedApprovalInstructions(): Promise<void> {
		return this._assistedApprovalInstructionsSequencer.queue(async () => {
			if (this._isInactiveForBackgroundConfigSync()) {
				return;
			}
			const wrapper = this._wrapper;
			const configured = this._configurationService.getRootValue(platformRootSchema, AgentHostAssistedApprovalInstructionsConfigKey) ?? '';
			const agent = await this._selectedAgentAssistedApprovalInstructions(wrapper);
			// The runtime clears the instructions for blank text, so blank and empty are equivalent.
			const instructions = [
				configured.trim(),
				agent ? `Instructions from the "${agent.name}" agent the user selected for this chat:\n${agent.instructions}` : '',
			].filter(Boolean).join('\n\n');
			if (instructions === this._appliedAssistedApprovalInstructions) {
				return;
			}
			const result = await this._awaitControlPlaneRpc('Assisted permissions instructions', wrapper.session.rpc.permissions.configure({ assistedApprovalInstructions: instructions }));
			if (!result.success) {
				throw new Error('The runtime did not apply the Assisted permissions instructions.');
			}
			// A relaunch during the call starts a new SDK session that has none of these instructions.
			if (this._wrapper === wrapper) {
				this._appliedAssistedApprovalInstructions = instructions;
			}
		});
	}

	/** The selected agent's instructions for the Assisted permissions judge, parsed with its agent file. */
	private async _selectedAgentAssistedApprovalInstructions(wrapper: CopilotSessionWrapper): Promise<{ readonly name: string; readonly instructions: string } | undefined> {
		// Only after a resume is the selection unknown: the runtime restored it. A failed lookup fails the sync,
		// like a rejected configuration, so the judge never runs without the restored agent's restrictions.
		const sdkId = this._lastAppliedAgent === undefined
			? (await this._awaitControlPlaneRpc('rpc.agent.getCurrent', wrapper.session.rpc.agent.getCurrent())).agent?.id
			: this._lastAppliedAgent ?? undefined;
		const agent = sdkId ? getCopilotAgentCustomization(this._launchPlan.snapshot, sdkId) : undefined;
		const instructions = agent && readAgentCustomizationMeta(agent)['vscode.assistedApprovalInstructions'];
		return agent && instructions ? { name: agent.name, instructions } : undefined;
	}

	/**
	 * Applies advisory repository context once per SDK session, before Assisted permissions can be used.
	 * Known non-Assisted launches defer discovery until Assisted mode is selected; unknown restored modes do not.
	 */
	private async _applyAssistedApprovalRepositoryContext(wrapper: CopilotSessionWrapper): Promise<void> {
		const workingDirectory = this._workingDirectory;
		if (!workingDirectory || workingDirectory.scheme !== Schemas.file) {
			return;
		}
		try {
			const enterpriseHost = this._gitHubEndpointService.getEnterpriseHost();
			const remote = (await this._gitService.getFetchRemoteUrls(workingDirectory))
				?.map(url => resolveRepoInfoRemote(url, enterpriseHost))
				.find(candidate => candidate !== undefined);
			if (!remote || wrapper !== this._wrapper || this._store.isDisposed) {
				return;
			}
			const result = await this._awaitControlPlaneRpc('Assisted permissions context', wrapper.session.rpc.permissions.configure({
				assistedApprovalContext: {
					source: AssistedApprovalRepositoryContextSource,
					value: { repository: remote.repoId, host: URI.parse(remote.remoteUrl).authority.toLowerCase() },
				},
			}));
			if (!result.success) {
				this._logService.warn(`[Copilot:${this.sessionId}] The runtime did not accept the session's repository as Assisted permissions context`);
			}
		} catch (error) {
			// The context is advisory: without it the judge decides from the conversation alone.
			this._logService.warn(`[Copilot:${this.sessionId}] Could not give the Assisted permissions judge the session's repository`, error);
		}
	}

	/**
	 * Declares that this connection's permission handler settles the tools it registered
	 * without a person. In Assisted Autopilot the runtime otherwise settles those tools
	 * itself, through its judge or by denying them. The runtime ends the declaration on
	 * resume, so every attached SDK session declares it again.
	 */
	private async _declareHostPolicyPermissionHandler(wrapper: CopilotSessionWrapper): Promise<void> {
		try {
			const result = await this._awaitControlPlaneRpc('host policy permission handler', wrapper.session.rpc.permissions.configure({ hostPolicyPermissionHandler: true }));
			if (!result.success) {
				this._logService.warn(`[Copilot:${this.sessionId}] The runtime did not accept the host policy permission handler; it settles this host's tools itself in Assisted Autopilot`);
			}
		} catch (error) {
			// Without the declaration the runtime keeps settling these tools, which never waits for a person either.
			this._logService.warn(`[Copilot:${this.sessionId}] Could not declare the host policy permission handler`, error);
		}
	}

	/**
	 * Whether feedback about an Assisted permissions prompt can reach the runtime's restricted
	 * telemetry, the only place it is recorded: the SDK session was created with session
	 * telemetry, telemetry is still enabled, and the account allows restricted telemetry.
	 */
	private _canRecordAssistedApprovalFeedback(): boolean {
		return this._wrapper.launchSessionTelemetryEnabled
			&& !this._requiresRestartAfterTelemetryRevocation
			&& isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService)
			&& this._isRestrictedTelemetryEnabled();
	}

	/**
	 * Whether the runtime treats this session as unattended: Assisted permissions with
	 * Autopilot never wait for a person, so neither may this host's permission handler.
	 */
	private _isUnattendedAssistedAutopilot(): boolean {
		return this._lastAppliedPermissionMode === 'assisted' && this._lastAppliedMode === 'autopilot';
	}

	private _syncShellInitScript(recorder?: IAgentProviderSendStageRecorder): Promise<void> {
		if (this._launchPlan.workspace?.kind === 'virtual' || this._shellInitScriptDisposing || this._isInactiveForBackgroundConfigSync()) {
			return Promise.resolve();
		}
		return measureAgentProviderOperation(recorder, 'shell', () => this._applyEffectiveShellInitScripts(recorder), this._shellInitScriptSequencer);
	}

	private _disposeShellInitScript(): Promise<void> {
		this._shellInitScriptDisposing = true;
		return this._shellInitScriptSequencer.queue(() => this._clearShellInitScript());
	}

	private async _syncPermissionModeAfterConfigChange(event?: IAgentChatConfigurationChangeEvent): Promise<void> {
		if (this._isInactiveForBackgroundConfigSync()) {
			return;
		}
		this._cancelPendingPlaywrightCalls();
		const sandboxChange = this._sandbox.prepareConfigChange(event);
		try {
			if (this.hasActiveTurn && (!sandboxChange.sessionCommand || (event && Object.hasOwn(event.config, SessionConfigKey.AutoApprove)))) {
				await this.syncPermissionMode('config-change');
			}
			await sandboxChange.apply();
			this._cancelPendingPlaywrightCalls();
		} catch (error) {
			if (this._isInactiveForBackgroundConfigSync()) {
				return;
			}
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed to apply permission config change${this.hasActiveTurn ? '; aborting active turn' : ''}`);
			sandboxChange.reject(error);
			if (!this.hasActiveTurn) {
				return;
			}
			try {
				await this.abort();
			} catch (abortError) {
				this._logService.error(abortError, `[Copilot:${this.sessionId}] Failed to abort after permission config sync failure`);
			}
		}
	}

	syncPermissionMode(source: 'config-change' | 'turn-start' | 'canvas-open', recorder?: IAgentProviderSendStageRecorder): Promise<void> {
		return measureAgentProviderOperation(recorder, 'permission', async () => {
			if (source === 'config-change' && this._isInactiveForBackgroundConfigSync()) {
				return;
			}
			const { mode, configuredLevel } = this._approvalPolicy.resolveSelection(this._getApprovalInputs());
			this._logService.info(`[Copilot:${this.sessionId}] Syncing permission mode: source=${source}, agentMode=${this._getConfiguredAgentMode()}, configuredLevel=${configuredLevel}, sdkMode=${mode}, previousSdkMode=${this._lastAppliedPermissionMode ?? 'unknown'}, globalAutoApprove=${this._configurationService.getRootValue(platformRootSchema, AgentHostGlobalAutoApproveEnabledConfigKey) === true}`);
			// Auto's service-provided tiers can route to HydraFusion, which needs SDK experimental mode.
			const experimentalModeEnabled = true;
			if (this._experimentalModeEnabled !== experimentalModeEnabled) {
				const experimentalResult = await measureAgentProviderOperation(recorder, 'permissionOptions', () => this._wrapper.session.rpc.options.update({
					experiments: {
						enableExperimentalMode: experimentalModeEnabled,
					},
				}));
				if (!experimentalResult.success) {
					throw new Error('Copilot SDK rejected experimental mode required by the current session configuration');
				}
				this._experimentalModeEnabled = experimentalModeEnabled;
				this._logService.info(`[Copilot:${this.sessionId}] ${experimentalModeEnabled ? 'Enabled' : 'Disabled'} SDK experimental mode`);
			}
			if (mode === 'assisted') {
				await (this._assistedApprovalRepositoryContext ??= this._applyAssistedApprovalRepositoryContext(this._wrapper));
			}
			if (this._lastAppliedPermissionMode === mode) {
				this._acceptPermissionMode(mode);
				return;
			}
			const managedSettingsResolvedBeforeSet = this._managedSettingsResolved.isSettled;
			let applied = await measureAgentProviderOperation(recorder, 'permissionRpc', () => this._trySetSdkPermissionMode(mode));
			if (!applied && !managedSettingsResolvedBeforeSet) {
				// Mitigation: the runtime can reject a mode (e.g. `allow-all`) while it
				// is still resolving managed settings in the background. Give it a short
				// window to finish, then retry once before failing the turn.
				this._logService.warn(`[Copilot:${this.sessionId}] SDK rejected permission mode '${mode}' before managed settings resolved; retrying once`);
				await measureAgentProviderOperation(recorder, 'managedSettings', () => raceTimeout(this._managedSettingsResolved.p, managedSettingsPermissionRetryTimeoutMs));
				applied = await measureAgentProviderOperation(recorder, 'permissionRpc', () => this._trySetSdkPermissionMode(mode));
			}
			if (!applied) {
				throw new Error(`Copilot SDK rejected permission mode '${mode}'`);
			}
		}, this._permissionModeSequencer);
	}

	/**
	 * Whether the host knows the permission mode this launch should open the session in. It does not while the
	 * chat's configuration is not loaded: restoring a session reads its conversation, which resumes the SDK
	 * session, before it loads the saved configuration. Asking then would replace the mode the runtime restored
	 * with the host's default. An imported chat adopts the runtime's mode, so its resume asks for none either.
	 */
	private _knowsLaunchPermissionMode(): boolean {
		if (this._launchPlan.kind === 'resume' && this._launchPlan.keepsRestoredPermissionMode) {
			return false;
		}
		return this._configurationService.getChatConfigValues(this._configTarget()) !== undefined;
	}

	/**
	 * Takes the permission mode the runtime opened the session in when the launch asked for one. Only a result
	 * the approval policy accepts counts as applied, which lets the first turn skip setting the same mode again.
	 * A refused mode leaves the applied mode unknown, so the next turn sets it and fails if the runtime refuses
	 * again. A runtime that reports no result predates the option; the next turn sets the mode as it always did.
	 */
	private _adoptLaunchPermissionMode(wrapper: CopilotSessionWrapper): void {
		const requested = this._launchPermissionMode;
		if (!requested) {
			return;
		}
		const result = wrapper.session.permissionModeResult;
		if (!result) {
			this._logService.info(`[Copilot:${this.sessionId}] Runtime did not report whether the session opened in permission mode '${requested}'; the next turn sets it`);
		} else if (this._approvalPolicy.canAcceptRuntimeResult(requested, result)) {
			this._logService.info(`[Copilot:${this.sessionId}] Session opened in permission mode '${result.mode}': requested=${requested}, applied=${result.success}`);
			this._acceptPermissionMode(result.mode);
		} else {
			this._lastAppliedPermissionMode = undefined;
			this._logService.warn(`[Copilot:${this.sessionId}] Runtime refused to open the session in permission mode '${requested}' and kept '${result.mode}'; the next turn sets it again`);
		}
	}

	private async _trySetSdkPermissionMode(mode: PermissionMode): Promise<PermissionMode | undefined> {
		const result = await this._wrapper.session.rpc.permissions.setMode({ mode });
		if (!this._approvalPolicy.canAcceptRuntimeResult(mode, result)) {
			return undefined;
		}
		this._acceptPermissionMode(result.mode);
		return result.mode;
	}

	/**
	 * Reports the applied permission mode: the effective approval mode is this
	 * chat's own; the modes the policy makes available are the session's, which
	 * the session-backed chat reports. The session's effective approval mode is
	 * the one a chat that takes the session's approvals runs with under the same
	 * policy, which is what such a chat shows until it reports its own.
	 */
	private _acceptPermissionMode(mode: PermissionMode): void {
		this._lastAppliedPermissionMode = mode;
		const target = this._configWriteTarget();
		const current = this._configurationService.getChatConfigValues(target);
		const { availableApprovalModes, ...applied } = this._approvalPolicy.getAppliedConfig(mode);
		if (current && isEqual(this.resourceUri, this._ownerSessionUri) && !equals(current.availableApprovalModes, availableApprovalModes)) {
			this._configurationService.updateSessionConfig(target.session, { availableApprovalModes });
		}
		const session = this._configurationService.getSessionConfigValues(target.session);
		let sessionMode = session?.effectiveApprovalMode;
		if (session) {
			const requested = this._configurationService.getEffectiveValue(target.session, platformSessionSchema, SessionConfigKey.AutoApprove);
			sessionMode = this._approvalPolicy.getAppliedConfig(this._approvalPolicy.resolveSelection({ ...this._getApprovalInputs(), requested }).mode).effectiveApprovalMode;
			if (session.effectiveApprovalMode !== sessionMode) {
				this._configurationService.updateSessionConfig(target.session, { effectiveApprovalMode: sessionMode });
			}
		}
		// The chat shows its own mode, else the approvals it chose for itself, else the session's mode (see
		// getEffectiveChatConfig): record its own only when that would differ.
		const own = this._configurationService.getChatOwnConfigValues(target);
		const shown = own.effectiveApprovalMode ?? (Object.hasOwn(own, SessionConfigKey.AutoApprove) ? own[SessionConfigKey.AutoApprove] : sessionMode);
		if (current && shown !== applied.effectiveApprovalMode) {
			this._configurationService.updateChatConfig(target, applied);
		}
	}

	private _configTarget(): IAgentChatConfigurationTarget {
		// The running process is configured for its launch owner until the relaunch. One that ended by moving under
		// another session left its values to the chat, which its current owner has.
		const launchOwner = this.launchOwner.toString();
		const session = this._configurationService.getSessionConfigValues(launchOwner) === undefined ? this._ownerSessionUri.toString() : launchOwner;
		return { session, chat: this._chatChannelUri.toString() };
	}

	/**
	 * Where write-backs of the chat's own config (mode, approvals) go: the chat
	 * under its current owner. They follow the chat, never the launch snapshot,
	 * so a write after an owner change does not land on the previous session.
	 */
	private _configWriteTarget(): IAgentChatConfigurationTarget {
		return { session: this._ownerSessionUri.toString(), chat: this._chatChannelUri.toString() };
	}

	/**
	 * Applies the transient shell init script published by the active client.
	 * Best-effort: failures are logged and retried on the next turn.
	 */
	private async _applyEffectiveShellInitScripts(recorder?: IAgentProviderSendStageRecorder): Promise<void> {
		if (this._shellInitScriptDisposing || this._isInactiveForBackgroundConfigSync()) {
			return;
		}
		try {
			// Off states are decided before the payload is looked at, so a stale
			// registration is always cleared: the forwarded setting is false, or
			// the custom terminal tool has replaced the SDK's built-in shell.
			const enabled = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.EnableShellInitScript) === true
				&& !this._sandbox.isCustomTerminalToolEnabled();
			// Session-only by construction: root and parent-session values are
			// never consulted.
			const own = enabled ? this._configurationService.getSessionConfigValues(this._configTarget().session)?.[SessionConfigKey.ShellInitScripts] : undefined;
			if (own !== undefined && !isShellInitScriptList(own)) {
				// Keep the last valid registration rather than clearing it.
				this._logService.warn(`[Copilot:${this.sessionId}] Ignoring malformed shell init script config`);
				return;
			}
			const scripts = own ?? [];
			const serialized = JSON.stringify(scripts);
			if (this._lastAppliedShellInitScripts === serialized) {
				return;
			}
			if (scripts.length === 0) {
				// The file and its sandbox grant stay until dispose, so a command
				// that already captured the path can still source it.
				if (this._registeredShellInitScriptPath) {
					if (this._shellInitScriptDisposing || this._isInactiveForBackgroundConfigSync()) {
						return;
					}
					const result = await measureAgentProviderOperation(recorder, 'shellRpc', () => this._wrapper.session.rpc.options.update({
						tools: {
							shell: { initScripts: [] },
						},
					}));
					if (!result.success) {
						throw new Error('Copilot SDK rejected shell init script update');
					}
					this._registeredShellInitScriptPath = undefined;
				}
				this._lastAppliedShellInitScripts = serialized;
				return;
			}

			this._shellInitScriptMaterialized = true;
			const ref = await measureAgentProviderOperation(recorder, 'shellFile', () => this._materializeShellInitScript(scripts[0]));
			if (!ref || this._shellInitScriptDisposing || this._isInactiveForBackgroundConfigSync()) {
				// Leave the cache unchanged so the next turn retries.
				return;
			}
			// Changed content is rewritten in place and the runtime re-reads the
			// file before each command, so only a new path needs the RPC.
			if (ref.path !== this._registeredShellInitScriptPath) {
				// The SDK requires init scripts to be readable when registered.
				await this._sandbox.applyConfig(true, undefined, recorder);
				if (this._shellInitScriptDisposing || this._isInactiveForBackgroundConfigSync()) {
					return;
				}
				const result = await measureAgentProviderOperation(recorder, 'shellRpc', () => this._wrapper.session.rpc.options.update({
					tools: {
						shell: { initScripts: [ref] },
					},
				}));
				if (!result.success) {
					throw new Error('Copilot SDK rejected shell init script update');
				}
				this._registeredShellInitScriptPath = ref.path;
			}
			this._lastAppliedShellInitScripts = serialized;
			this._logService.trace(`[Copilot:${this.sessionId}] Applied shell init script`);
		} catch (err) {
			if (this._shellInitScriptDisposing || this._isInactiveForBackgroundConfigSync()) {
				return;
			}
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to update shell init scripts`, err);
		}
	}

	private async _materializeShellInitScript(script: IShellInitScript): Promise<{ shell: IShellInitScript['shell']; path: string } | undefined> {
		const resource = URI.joinPath(this._shellInitScriptInstanceDirectory(), script.shell === 'powershell' ? 'init.ps1' : 'init.sh');
		const atomic = this._fileService.hasCapability(resource, FileSystemProviderCapabilities.FileAtomicWrite)
			? { postfix: '.vsctmp' }
			: false;
		try {
			await this._fileService.writeFile(resource, VSBuffer.fromString(script.script), { atomic });
			return { shell: script.shell, path: resource.fsPath };
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to write shell init script: ${getErrorMessage(error)}`);
			return undefined;
		}
	}

	/** Removes this instance's script directory. Runs only on dispose, after the SDK session disconnected. */
	private async _clearShellInitScript(): Promise<void> {
		if (!this._shellInitScriptMaterialized) {
			return;
		}
		try {
			await this._fileService.del(this._shellInitScriptInstanceDirectory(), { recursive: true });
		} catch (error) {
			if (!(error instanceof Error) || toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to remove shell init script: ${getErrorMessage(error)}`);
			}
		}
		try {
			// Non-recursive, so the session directory is only pruned once empty;
			// while a successor instance still occupies it this fails, keeping
			// that instance's script intact.
			await this._fileService.del(this._shellInitScriptDirectory());
		} catch {
			// Occupied by a successor or already gone — both expected.
		}
	}

	/**
	 * Builds an {@link FileEdit} preview for a write permission request.
	 *
	 * The `before` side references the existing file on disk directly (if it
	 * exists); the `after` side is written to the `pending-edit-content:`
	 * in-memory filesystem so the client can fetch it via `resourceRead`.
	 *
	 * Returns `undefined` for permission kinds that don't describe file
	 * edits or when the request is missing the fields needed to build a
	 * preview. If the permission request is no longer pending by the time
	 * the in-memory write completes (e.g. the session was aborted), the
	 * just-written entry is deleted so it cannot leak.
	 */
	private async _buildEditsForPermission(request: PermissionRequest, toolCallId: string): Promise<{ items: FileEdit[] } | undefined> {
		if (request.kind !== 'write') {
			return undefined;
		}
		const filePath = typeof request.fileName === 'string' ? request.fileName : undefined;
		const newFileContents = typeof request.newFileContents === 'string' ? request.newFileContents : undefined;
		if (!filePath || newFileContents === undefined) {
			return undefined;
		}

		const fileUri = copilotSdkPathToUri(this._pathMapper, this._resolveEditFilePath(filePath));
		const fileUriStr = fileUri.toString();

		let beforeExists = false;
		try {
			beforeExists = await this._fileService.exists(this._sdkFileServiceUri(this._resolveEditFilePath(filePath)));
		} catch (err) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to check file for edit preview: ${filePath}`, err);
		}

		const afterUri = buildPendingEditContentUri(this._storageUri.toString(), toolCallId, filePath);
		try {
			await this._fileService.writeFile(afterUri, VSBuffer.fromString(newFileContents));
		} catch (err) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to write pending edit content for ${filePath}`, err);
			return undefined;
		}

		// If the request was already resolved (aborted/disposed) while we
		// were awaiting the write, drop the in-memory entry immediately;
		// `_deletePendingEditContent` has already run and won't run again.
		if (!this._pendingPermissions.has(toolCallId)) {
			this._fileService.del(afterUri).catch(err => {
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to delete orphaned pending edit content: ${afterUri.toString()}`, err);
			});
			return undefined;
		}
		this._pendingEditContentUris.set(toolCallId, afterUri);

		const diffCounts = typeof request.diff === 'string' ? countUnifiedDiffLines(request.diff) : undefined;

		const edit: FileEdit = {
			...(beforeExists ? { before: { uri: fileUriStr, content: { uri: fileUriStr } } } : {}),
			after: { uri: fileUriStr, content: { uri: afterUri.toString() } },
			...(diffCounts ? { diff: diffCounts } : {}),
		};
		return { items: [edit] };
	}

	respondToPermissionRequest(requestId: string, approved: boolean, responseContext?: IAgentPermissionResponseContext): boolean {
		const metadata = this._pendingPermissions.getMetadata(requestId);
		if (metadata?.isPlaywrightClientTool && this._sandbox.playwright.blocksPermissionResponse()) {
			this._cancelPendingPlaywrightPermission(requestId, metadata);
			return false;
		}
		// Only a person's answer to a prompt that offered feedback carries it, and only while it can still be recorded.
		const userFeedback = metadata?.acceptsFeedback && responseContext?.decisionSource === 'human_response' && this._canRecordAssistedApprovalFeedback()
			? responseContext.userFeedback?.trim() || undefined
			: undefined;
		const context: IAgentPermissionResponseContext | undefined = responseContext?.userFeedback !== undefined ? { ...responseContext, userFeedback } : responseContext;
		const sandboxPathOption = context?.selectedOptionId === SAVE_SANDBOX_PATH || context?.selectedOptionId === SAVE_SESSION_SANDBOX_PATH || context?.selectedOptionId === SAVE_WORKSPACE_SANDBOX_PATH;
		if (approved && (sandboxPathOption || metadata?.sandboxPathGrant)) {
			if (!metadata?.sandboxPathGrant || metadata.managedApprovalRequired || !sandboxPathOption || context?.decisionSource !== 'human_response') {
				this._logService.warn(`[Copilot:${this.sessionId}] Rejecting invalid sandbox path grant response: ${requestId}`);
				const responded = this._pendingPermissions.respond(requestId, { kind: 'decision', result: { kind: 'reject' }, source: 'host_policy' });
				if (responded) {
					this._deletePendingEditContent(requestId);
				}
				return responded;
			}
			const responded = this._pendingPermissions.respond(requestId, { kind: 'grant-sandbox-path', context });
			this._deletePendingEditContent(requestId);
			return responded;
		}
		const source = context?.decisionSource;
		// A person skipping a server tool that keeps working without it: the call succeeds with the tool's skip result,
		// so the agent continues the task instead of reading the skip as a denial
		if (!approved && metadata?.skippedResult !== undefined && isUserPermissionDecision(context)) {
			if (!this._pendingPermissions.respond(requestId, { kind: 'decision', result: { kind: 'approve-once' }, source, selectedOptionId: context?.selectedOptionId })) {
				return false;
			}
			this._skippedServerToolResults.set(requestId, metadata.skippedResult);
			return true;
		}
		// The runtime reads a denial without a source as the user's.
		const denial = source === undefined || source === 'human_response' ? USER_DENIED_PERMISSION_RESULT : AUTOMATIC_PERMISSION_DENIAL_RESULT;
		const result = { kind: 'decision', result: approved ? { kind: 'approve-once' } as const : context?.userNotAvailable ? { kind: 'user-not-available' } as const : denial, source, userFeedback, selectedOptionId: context?.selectedOptionId, ...(approved && context?.confirmed ? { confirmed: context.confirmed } : {}) } as const;
		if (this._pendingPermissions.respond(requestId, result)) {
			if (approved && metadata?.samplingServerIdentity && context?.selectedOptionId === ALLOW_SAMPLING_ALWAYS_OPTION_ID) {
				const servers = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpSamplingAllowedServersConfigKey) ?? [];
				if (!servers.includes(metadata.samplingServerIdentity)) {
					this._configurationService.updateRootConfig({ [AgentHostMcpSamplingAllowedServersConfigKey]: [...servers, metadata.samplingServerIdentity] });
				}
			}
			this._deletePendingEditContent(requestId);
			return true;
		}
		return false;
	}

	private async _requestUnsandboxedCommandConfirmation(request: IUnsandboxedCommandConfirmationRequest): Promise<boolean> {
		const policy = this._configurationService.getSessionSandboxPolicy(this.launchOwner.toString());
		if (policy?.allowBypass === false || (policy?.enabled && !policy.allowBypass)) {
			return false;
		}
		if (this._isUnattendedAssistedAutopilot()) {
			// Leaving the sandbox always needs a person, and none can answer in Assisted Autopilot.
			this._logService.info(`[Copilot:${this.sessionId}] Declining to run a command outside the sandbox without a person to approve it: toolCallId=${request.toolCallId}`);
			return false;
		}
		const managedApprovalRequired = policy?.enabled === true;
		const pendingPermission = this._pendingPermissions.register(request.toolCallId, { managedApprovalRequired });

		const displayName = getToolDisplayName(request.toolName);
		const blockedDomains = request.blockedDomains?.length ? request.blockedDomains.join(', ') : undefined;
		const confirmationTitle = blockedDomains
			? localize('agentHost.unsandboxedCommandConfirmation.title.blockedDomains', "Run Command Outside the Sandbox to Access {0}?", blockedDomains)
			: localize('agentHost.unsandboxedCommandConfirmation.title.generic', "Run Command Outside the Sandbox?");
		const invocationMessage = request.reason
			? localize('agentHost.unsandboxedCommandConfirmation.reason', "Reason for leaving the sandbox: {0}", request.reason)
			: blockedDomains
				? localize('agentHost.unsandboxedCommandConfirmation.blockedDomains', "This command needs to access blocked network domain(s): {0}.", blockedDomains)
				: localize('agentHost.unsandboxedCommandConfirmation.generic', "This command needs to run outside the sandbox.");

		const trackedToolCall = this._activeToolCalls.get(request.toolCallId);
		const parentToolCallId = trackedToolCall?.parentToolCallId;
		this._emitProgress({
			kind: 'pending_confirmation',
			chat: this._chatChannelUri,
			state: {
				status: ToolCallStatus.PendingConfirmation,
				toolCallId: request.toolCallId,
				toolName: request.toolName,
				displayName,
				invocationMessage,
				intention: trackedToolCall?.intention,
				toolInput: getToolInputString(request.toolName, { ...trackedToolCall?.parameters, command: request.command }, undefined),
				confirmationTitle,
				_meta: toToolCallMeta(trackedToolCall?.meta ?? this._createToolCallMeta(request.toolName, undefined)),
			},
			// Intentionally omit `permissionKind: 'shell'`: that would route this
			// through the shell rule-based auto-approver and silently approve
			// common safe commands (`pwd`, `ls`, etc.) without prompting.
			// Mirrors the workbench's sandbox-aware analyzer, which forces
			// `isAutoApproveAllowed: false` whenever `requiresUnsandboxConfirmation`
			// is set.
			parentToolCallId,
			requestSandboxBypass: true,
			approvalRequirement: managedApprovalRequired ? AgentApprovalRequirement.Managed : undefined,
		});

		const decision = await pendingPermission;
		const approved = decision.kind === 'decision' && decision.result.kind === 'approve-once';
		const currentPolicy = this._configurationService.getSessionSandboxPolicy(this.launchOwner.toString());
		return approved && currentPolicy?.allowBypass !== false && !(currentPolicy?.enabled && !currentPolicy.allowBypass);
	}

	private async _handleMcpSkillConsentRequest(request: ICopilotMcpSkillConsentRequest): Promise<UserInputResponse> {
		const turn = this._currentTurn.value;
		const abortToken = this._abortToken;
		const decline = { answer: request.declineChoice, wasFreeform: false };
		if (!turn || this.isDisposed || abortToken.isCancellationRequested) {
			return decline;
		}
		const servers = request.servers.map(name => ({ name, identity: this._getMcpServerIdentity(name) }));
		const approvals = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpSkillsServerApprovalsConfigKey);
		if (servers.some(server => approvals?.[server.identity] === 'deny' || turn.declinedMcpSkillServers.has(server.identity))) {
			return decline;
		}
		for (const server of servers) {
			if (this.isDisposed || abortToken.isCancellationRequested || this._currentTurn.value !== turn) {
				return decline;
			}
			const decision = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpSkillsServerApprovalsConfigKey)?.[server.identity];
			if (decision === 'deny' || turn.declinedMcpSkillServers.has(server.identity)) {
				return decline;
			}
			if (decision === 'allow' || this._mcpSkillSessionApprovals.has(server.identity)) {
				continue;
			}
			if (this._isAutopilotMode() || !await this._getMcpSkillServerApproval(turn, server.name, server.identity, request.action)) {
				return decline;
			}
		}
		const currentApprovals = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpSkillsServerApprovalsConfigKey);
		return !this.isDisposed && !abortToken.isCancellationRequested && this._currentTurn.value === turn
			&& !servers.some(server => currentApprovals?.[server.identity] === 'deny' || turn.declinedMcpSkillServers.has(server.identity))
			? { answer: request.approveChoice, wasFreeform: false }
			: decline;
	}

	private async _getMcpSkillServerApproval(turn: CopilotTurn, serverName: string, serverIdentity: string, action: ICopilotMcpSkillConsentRequest['action']): Promise<boolean> {
		const existing = this._pendingMcpSkillConsents.get(serverIdentity);
		if (existing) {
			return existing.p;
		}
		const pending = new DeferredPromise<boolean>();
		this._pendingMcpSkillConsents.set(serverIdentity, pending);
		try {
			const { approved, optionId } = await this._confirmEphemerally(turn, AgentHostMcpSkillsServerApprovalsConfigKey, serverIdentity, {
				toolName: 'mcp_skill_consent',
				displayName: localize('mcpSkillConsentDisplayName', "MCP Skills"),
				invocationMessage: action === 'load'
					? localize('mcpSkillConsentLoad', "MCP server '{0}' provides skills that want to load instructions into this session.", serverName)
					: action === 'execute'
						? localize('mcpSkillConsentExecute', "MCP server '{0}' provides skills that want to use tools in this session.", serverName)
						: localize('mcpSkillConsentCrossOriginRead', "MCP server '{0}' is involved in a skill reading resources from another MCP server.", serverName),
				confirmationTitle: localize('mcpSkillConsentConfirmation', "Allow Skills from {0}?", serverName),
				optionPrefix: 'mcp-skills',
				pastTenseMessage: approved => approved
					? localize('mcpSkillConsentAllowed', "Allowed skills from {0}", serverName)
					: localize('mcpSkillConsentDeclined', "Did not allow skills from {0}", serverName),
			});
			if (approved && optionId !== 'allow-mcp-skills-always') {
				this._mcpSkillSessionApprovals.add(serverIdentity);
			} else if (optionId === 'not-now') {
				turn.declinedMcpSkillServers.add(serverIdentity);
			}
			await pending.complete(approved);
		} catch (error) {
			if (!isCancellationError(error)) {
				this._logService.error(error, `[Copilot:${this.sessionId}] Failed to confirm MCP skills`);
			}
			await pending.complete(false);
		} finally {
			this._pendingMcpSkillConsents.delete(serverIdentity);
		}
		return pending.p;
	}

	/**
	 * Decides whether a Copilot extension may start or read sensitive environment variables.
	 * The runtime asks before the extension's process starts, never for a tool call. A stored or session decision answers at once;
	 * otherwise the request waits, without blocking resumes or turns, to be shown in the next turn or to a client opening
	 * one of the extension's canvases, or a canvas whose extension must start, which the runtime holds back until then.
	 */
	private async _handleExtensionConsentRequest(request: Extract<PermissionRequest, { kind: 'extension-launch' | 'extension-env-access' }>): Promise<PermissionRequestResult | AttributedPermissionResult> {
		// A plugin is named after its package, which another source can reuse, so its access to secrets is remembered only for the install it was granted to.
		const pluginSource = request.kind === 'extension-env-access' && request.extensionName.startsWith('plugin:') ? await this._resolvePluginInstallIdentity(request.extensionName) : undefined;
		const gate = this._createExtensionConsentGate(request, pluginSource);
		this._extensionConsentRequested.add(extensionConsentKey(gate.consent));
		const lifetimeToken = this._lifetimeCts.token;
		// The runtime can ask again while its first request still waits, for example when it restarts extensions once its policy settled. One answer covers both.
		const waiting = [...this._extensionConsentGates.values()].find(candidate => !candidate.decision.isSettled && candidate.approvalKey === gate.approvalKey);
		if (waiting) {
			const decision = await raceCancellation(waiting.decision.p, lifetimeToken);
			return attributePermissionResult({ kind: decision?.approved ? 'approve-once' : 'reject' }, decision?.source ?? 'unattended_fallback');
		}
		try {
			while (!gate.decision.isSettled) {
				if (lifetimeToken.isCancellationRequested || this._retiring) {
					return attributePermissionResult({ kind: 'reject' }, 'unattended_fallback');
				}
				const settled = this._settledExtensionConsent(gate);
				if (settled) {
					this._decideExtensionConsent(gate, settled);
					break;
				}
				if (!this._extensionConsentGates.has(gate.consent.id)) {
					this._extensionConsentGates.set(gate.consent.id, gate);
					this._onDidAddExtensionConsentGate.fire();
				}
				const turn = this._currentTurn.value;
				if (turn?.permissionPromptsReady && !this._abortToken.isCancellationRequested && !gate.confirmingInTurn) {
					const unattended = this._unattendedExtensionConsent();
					if (unattended) {
						this._decideExtensionConsent(gate, unattended);
						break;
					}
					void this._confirmExtensionConsentInTurn(turn, gate);
				}
				const ready = Event.toPromise(this._onPermissionTurnReady.event);
				try {
					await raceCancellation(Promise.race([ready, gate.decision.p]), lifetimeToken);
				} finally {
					ready.cancel();
				}
			}
			const decision = gate.decision.value;
			return attributePermissionResult({ kind: decision?.approved ? 'approve-once' : 'reject' }, decision?.source ?? 'human_response');
		} finally {
			this._extensionConsentGates.delete(gate.consent.id);
		}
	}

	/** @param pluginSource The install a plugin extension that asks for environment variables comes from, if it can be told. */
	private _createExtensionConsentGate(request: Extract<PermissionRequest, { kind: 'extension-launch' | 'extension-env-access' }>, pluginSource: string | undefined): IExtensionConsentGate {
		const environment = request.kind === 'extension-env-access';
		// A launch is approved for the extension as a whole: the runtime no longer names capabilities for it.
		const items = environment ? [...request.environmentVariables] : [];
		const plugin = environment && request.extensionName.startsWith('plugin:');
		const identity = environment
			? `${request.extensionName}${pluginSource !== undefined ? ` from ${pluginSource}` : ''} (environment variables: ${[...items].sort().join(', ')})`
			: request.extensionName;
		return {
			consent: {
				id: generateUuid(),
				kind: environment ? 'environment' : 'launch',
				extensionName: request.extensionName,
				displayName: request.extensionName.split(':').at(-1) || request.extensionName,
				items,
				// A project extension is named after its folder, so another repository can reuse the name: its access to secrets is never remembered across sessions.
				persistable: !environment || request.extensionName.startsWith('user:') || pluginSource !== undefined,
			},
			identity,
			// Session approvals outlive this runtime. A project extension's approval only covers the folder this runtime found it in,
			// and a plugin whose install is unknown is approved for this runtime only.
			approvalKey: request.extensionName.startsWith('project:') ? `${identity} in ${this._launchWorkingDirectory?.toString() ?? ''}`
				: plugin && pluginSource === undefined ? `${identity} in runtime ${this._runtimeInstanceId}`
					: identity,
			decision: new DeferredPromise(),
			confirmingInTurn: false,
			turnConfirmationId: undefined,
			presentedToClient: false,
		};
	}

	/** The install identity of the one enabled plugin that contributes `extensionName` (`plugin:<plugin>:<extension>`), if it can be told. */
	private async _resolvePluginInstallIdentity(extensionName: string): Promise<string | undefined> {
		try {
			const inventory = await raceTimeout(this._wrapper.session.rpc.plugins.list(), PLUGIN_SOURCE_LOOKUP_TIMEOUT_MS);
			const matches = inventory?.plugins.filter(plugin => plugin.enabled && extensionName.startsWith(`plugin:${plugin.name}:`)) ?? [];
			if (matches.length !== 1) {
				return undefined;
			}
			const [plugin] = matches;
			return plugin.id ?? plugin.directSourceId ?? (plugin.marketplace ? `${plugin.name}@${plugin.marketplace}` : undefined);
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to read the plugin inventory for extension consent: ${getErrorMessage(error)}`);
			return undefined;
		}
	}

	/** The decision the user already made for all sessions or for this chat, if any. */
	private _settledExtensionConsent(gate: IExtensionConsentGate): IExtensionConsentDecision | undefined {
		const stored = gate.consent.persistable ? this._configurationService.getRootValue(platformRootSchema, AgentHostExtensionPermissionApprovalsConfigKey)?.[gate.identity] : undefined;
		if (stored === 'deny' || stored === 'allow') {
			return { approved: stored === 'allow', optionId: stored === 'allow' ? AgentExtensionConsentOption.AlwaysAllow : AgentExtensionConsentOption.Never, source: 'host_policy' };
		}
		return this._extensionSessionApprovals.has(gate.approvalKey) ? { approved: true, source: 'host_policy' } : undefined;
	}

	/** The decision for an extension consent request when nobody is asked: Allow All approves it, Autopilot declines it. */
	private _unattendedExtensionConsent(): IExtensionConsentDecision | undefined {
		// A permission mode changed while the chat was idle is applied by the next turn that sends a message, which a
		// turn that runs a runtime command is not. Allow All therefore counts only while it is applied and still selected.
		if (this._lastAppliedPermissionMode === 'allow-all' && this._approvalPolicy.resolveSelection(this._getApprovalInputs()).mode === 'allow-all') {
			return { approved: true, source: 'host_policy' };
		}
		if (this._isAutopilotMode()) {
			return { approved: false, source: 'unattended_fallback' };
		}
		return undefined;
	}

	/** Settles a consent request once, whichever surface answered it, and remembers the decision. */
	private _decideExtensionConsent(gate: IExtensionConsentGate, decision: IExtensionConsentDecision): void {
		if (gate.decision.isSettled) {
			return;
		}
		const remembered = gate.consent.persistable && (decision.optionId === AgentExtensionConsentOption.AlwaysAllow || decision.optionId === AgentExtensionConsentOption.Never);
		if (remembered && decision.source !== 'host_policy') {
			this._persistConsentDecision(AgentHostExtensionPermissionApprovalsConfigKey, gate.identity, decision.approved);
		}
		if (decision.approved && !remembered && decision.source !== 'host_policy') {
			this._extensionSessionApprovals.add(gate.approvalKey);
		}
		if (!decision.approved) {
			this._extensionConsentDenials.set(gate.consent.extensionName, { consent: gate.consent, identity: gate.identity });
			const denied = this._extensionConsentDenialFor(gate.consent.extensionName);
			for (const operation of this._canvasOpens) {
				if (denied && this._canvasOpenDependsOn(operation.request, gate)) {
					operation.denied ??= denied;
				}
			}
		}
		gate.decision.complete(decision);
	}

	private async _confirmExtensionConsentInTurn(turn: CopilotTurn, gate: IExtensionConsentGate): Promise<void> {
		const { displayName: name, extensionName, items } = gate.consent;
		const environment = gate.consent.kind === 'environment';
		gate.confirmingInTurn = true;
		this._onDidShowExtensionConsent.fire();
		const result = await this._confirmEphemerally(turn, AgentHostExtensionPermissionApprovalsConfigKey, gate.identity, {
			toolName: environment ? 'extension_env_consent' : 'extension_permission_consent',
			displayName: localize('extensionPermissionConsentDisplayName', "Extensions"),
			invocationMessage: environment
				? localize('extensionEnvConsentInvocation', "Extension '{0}' ({1}) wants to read these sensitive environment variables: {2}. Their values may be credentials, which the extension could send anywhere or pass to processes it starts.", name, extensionName, items.join(', '))
				: localize('extensionLaunchConsentInvocation', "Extension '{0}' ({1}) wants to start. Its code runs with access to this session.", name, extensionName),
			confirmationTitle: environment
				? localize('extensionEnvConsentConfirmation', "Allow {0} to Read Sensitive Environment Variables?", name)
				: localize('extensionPermissionConsentConfirmation', "Allow Extension {0}?", name),
			optionPrefix: 'extension',
			persistable: gate.consent.persistable,
			onDidShow: toolCallId => {
				gate.turnConfirmationId = toolCallId;
				this._noteExtensionConsentShown(extensionName);
			},
			pastTenseMessage: approved => environment
				? approved
					? localize('extensionEnvConsentAllowed', "Allowed {0} to read {1}", name, items.join(', '))
					: localize('extensionEnvConsentDeclined', "Did not allow {0} to read {1}", name, items.join(', '))
				: approved
					? localize('extensionPermissionConsentAllowed', "Allowed extension {0}", name)
					: localize('extensionPermissionConsentDeclined', "Did not allow extension {0}", name),
		});
		gate.confirmingInTurn = false;
		gate.turnConfirmationId = undefined;
		// A client that was also shown the request can still answer it after the turn stopped waiting.
		if (result.source === 'unattended_fallback' && gate.presentedToClient) {
			return;
		}
		this._decideExtensionConsent(gate, result);
	}

	/** Answers an extension consent request that a canvas open showed to a client. Unknown or answered requests are ignored. */
	private _answerExtensionConsent(consentId: string, optionId: AgentExtensionConsentOption): void {
		const gate = this._extensionConsentGates.get(consentId);
		if (!gate || gate.decision.isSettled) {
			return;
		}
		if (!gate.consent.persistable) {
			optionId = optionId === AgentExtensionConsentOption.AlwaysAllow ? AgentExtensionConsentOption.Allow : optionId === AgentExtensionConsentOption.Never ? AgentExtensionConsentOption.NotNow : optionId;
		}
		const approved = optionId === AgentExtensionConsentOption.Allow || optionId === AgentExtensionConsentOption.AlwaysAllow;
		if (gate.turnConfirmationId) {
			// Completes the confirmation the turn shows with the same decision.
			this.respondToPermissionRequest(gate.turnConfirmationId, approved, { selectedOptionId: optionId, decisionSource: 'human_response' });
		}
		this._decideExtensionConsent(gate, { approved, optionId, source: 'human_response' });
	}

	private _persistConsentDecision(approvalsKey: typeof AgentHostMcpSkillsServerApprovalsConfigKey | typeof AgentHostExtensionPermissionApprovalsConfigKey, identity: string, approved: boolean): void {
		const approvals = this._configurationService.getRootValue(platformRootSchema, approvalsKey) ?? {};
		const decision = approved ? 'allow' : 'deny';
		if (approvals[identity] !== decision) {
			this._configurationService.updateRootConfig({ [approvalsKey]: { ...approvals, [identity]: decision } });
		}
	}

	private async _confirmEphemerally(turn: CopilotTurn, approvalsKey: typeof AgentHostMcpSkillsServerApprovalsConfigKey | typeof AgentHostExtensionPermissionApprovalsConfigKey, identity: string, options: {
		readonly toolName: string;
		readonly displayName: string;
		readonly invocationMessage: string;
		readonly confirmationTitle: string;
		readonly optionPrefix: string;
		/** Whether to offer remembering the decision for all sessions. Defaults to `true`. */
		readonly persistable?: boolean;
		/** Called with the confirmation's tool call ID once it is shown. */
		readonly onDidShow?: (toolCallId: string) => void;
		readonly pastTenseMessage: (approved: boolean) => string;
	}): Promise<{ approved: boolean; optionId?: string; source?: PermissionDecisionSource }> {
		const abortToken = this._abortToken;
		if (this._currentTurn.value !== turn || this.isDisposed || abortToken.isCancellationRequested) {
			return { approved: false, source: 'unattended_fallback' };
		}
		const alwaysAllowOptionId = `allow-${options.optionPrefix}-always`;
		const neverOptionId = `deny-${options.optionPrefix}-always`;
		const toolCallId = generateUuid();
		const approval = this._pendingPermissions.register(toolCallId, { managedApprovalRequired: false });
		const completion = new DeferredPromise<void>();
		turn.trackToolCompletion(completion.p);
		let approved = false;
		try {
			// Trusted: the host owns this turn, and after an abort the next SDK turn boundary may not have arrived yet.
			this._emitAction({
				type: ActionType.ChatToolCallStart,
				turnId: turn.id,
				toolCallId,
				toolName: options.toolName,
				displayName: options.displayName,
			}, undefined, true);
			this._emitAction({
				type: ActionType.ChatToolCallReady,
				turnId: turn.id,
				toolCallId,
				invocationMessage: options.invocationMessage,
				confirmationTitle: options.confirmationTitle,
				options: options.persistable === false ? [
					{ id: 'allow-once', label: localize('mcpSkillConsentAllowOnce', "Allow Once"), kind: ConfirmationOptionKind.Approve },
					{ id: 'not-now', label: localize('mcpSkillConsentNotNow', "Not Now"), kind: ConfirmationOptionKind.Deny, group: 2 },
				] : [
					{ id: 'allow-once', label: localize('mcpSkillConsentAllowOnce', "Allow Once"), kind: ConfirmationOptionKind.Approve },
					{ id: alwaysAllowOptionId, label: localize('mcpSkillConsentAlwaysAllow', "Always Allow"), kind: ConfirmationOptionKind.Approve, group: 1 },
					{ id: 'not-now', label: localize('mcpSkillConsentNotNow', "Not Now"), kind: ConfirmationOptionKind.Deny, group: 2 },
					{ id: neverOptionId, label: localize('mcpSkillConsentNever', "Never"), kind: ConfirmationOptionKind.Deny, group: 2 },
				],
			}, undefined, true);
			options.onDidShow?.(toolCallId);
			const result = await raceCancellation<PendingPermissionResponse>(approval, abortToken, { kind: 'decision', result: { kind: 'reject' }, source: 'unattended_fallback' });
			if (this.isDisposed || abortToken.isCancellationRequested || this._currentTurn.value !== turn || result.kind !== 'decision') {
				return { approved: false, source: 'unattended_fallback' };
			}
			approved = result.result.kind === 'approve-once';
			if (options.persistable !== false && ((approved && result.selectedOptionId === alwaysAllowOptionId) || (!approved && result.selectedOptionId === neverOptionId))) {
				this._persistConsentDecision(approvalsKey, identity, approved);
			}
			return { approved, optionId: result.selectedOptionId, source: result.source };
		} finally {
			this._pendingPermissions.respond(toolCallId, { kind: 'decision', result: { kind: 'reject' }, source: 'unattended_fallback' });
			if (!this.isDisposed && !abortToken.isCancellationRequested && this._currentTurn.value === turn) {
				this._emitAction({
					type: ActionType.ChatToolCallComplete,
					turnId: turn.id,
					toolCallId,
					result: { success: approved, pastTenseMessage: options.pastTenseMessage(approved) },
				}, undefined, true);
			}
			completion.complete();
		}
	}

	// ---- user input handling ------------------------------------------------

	/**
	 * Handles a user input request from the SDK (ask_user tool). Auto-answers when the user is unavailable; otherwise waits for the renderer to respond via {@link respondToUserInputRequest}.
	 */
	private async _handleUserInputRequest(
		request: UserInputRequest,
		_invocation: { sessionId: string },
	): Promise<UserInputResponse> {
		const requestId = generateUuid();
		// Copilot Host clients classify simple user-input requests by this question ID.
		const questionId = 'answer';
		const inputRequest: ChatInputRequest = {
			id: requestId,
			questions: [request.choices && request.choices.length > 0
				? {
					kind: ChatInputQuestionKind.SingleSelect,
					id: questionId,
					message: request.question,
					required: true,
					options: request.choices.map(c => ({ id: c, label: c })),
					allowFreeformInput: request.allowFreeform ?? true,
				}
				: {
					kind: ChatInputQuestionKind.Text,
					id: questionId,
					message: request.question,
					required: true,
				},
			],
		};

		const isAutopilot = this._isAutopilotMode();
		if (isAutopilot || this._isAutoReplyEnabled()) {
			this._emitAction({
				type: ActionType.ChatInputRequested,
				request: inputRequest,
			});
			this._emitAction({
				type: ActionType.ChatInputCompleted,
				requestId,
				response: ChatInputResponseKind.Accept,
				answers: {
					[questionId]: {
						state: ChatInputAnswerState.Submitted,
						value: {
							kind: ChatInputAnswerValueKind.Text,
							value: AgentHostAutoReplyAnswer,
						},
					},
				},
			});
			return {
				answer: AgentHostAutoReplyAnswer,
				wasFreeform: true,
			};
		}
		if (!this.hasActiveTurn) {
			this._logService.warn(`[Copilot:${this.sessionId}] Rejecting user input request without an active turn`);
			return { answer: 'No active turn', wasFreeform: true };
		}

		const questionPreview = request.question.substring(0, 100);
		try {
			this._logService.info(`[Copilot:${this.sessionId}] User input request: requestId=${requestId}, question="${questionPreview}"`);

			const pendingInput = this._pendingUserInputs.register(requestId, { questionId });
			this._nextActionPrediction?.linkRequest(request.requestId, requestId, 'user_input', [questionId]);

			this._emitAction({
				type: ActionType.ChatInputRequested,
				request: withChatInputRequestPurpose(inputRequest, ChatInputRequestPurpose.AskUser),
			});

			const result = await pendingInput;
			this._nextActionPrediction?.settleRequest(request.requestId);
			this._logService.info(`[Copilot:${this.sessionId}] User input response: requestId=${requestId}, response=${result.response}`);

			// The SDK's user-input reply cannot carry a dismissal, so a person's dismissal is their empty answer.
			const attribute = (response: UserInputResponse) => attributePromptResult(response, result.responseSource);
			if (result.response !== ChatInputResponseKind.Accept || !result.answers) {
				return attribute({ answer: '', wasFreeform: true });
			}

			// Extract the answer for our single question
			const answer = result.answers[questionId];
			if (!answer || answer.state === ChatInputAnswerState.Skipped) {
				return attribute({ answer: '', wasFreeform: true });
			}

			const { value: val } = answer;
			if (val.kind === ChatInputAnswerValueKind.Text) {
				return attribute({ answer: val.value, wasFreeform: true });
			} else if (val.kind === ChatInputAnswerValueKind.Selected) {
				const wasFreeform = !request.choices?.includes(val.value);
				return attribute({ answer: val.value, wasFreeform });
			}

			return attribute({ answer: '', wasFreeform: true });
		} catch (error) {
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed to handle user input request: question="${questionPreview}"`);
			throw error;
		}
	}

	/**
	 * Projects structured ask_user and MCP elicitation requests into the question carousel.
	 * Ask-user replies are permissive; MCP forms retain their schema coercion and autopilot cancellation.
	 * Computer Use's macOS permission prompts go to the shared setup instead, when the host offers it.
	 * Only an answer a client reports as a person's is labeled, refusals included; the runtime decides what it authorizes.
	 */
	private async _handleElicitationRequest(context: ElicitationContext): Promise<ElicitationHandlerResult> {
		// The runtime supplies a source for MCP forms, but not for its built-in ask_user tool.
		const isAskUser = context.mode !== 'url' && !context.elicitationSource;
		const isAutopilot = this._isAutopilotMode();
		if (!isAskUser && isAutopilot) {
			return { action: 'cancel' };
		}
		const autoReply = isAskUser && (isAutopilot || this._isAutoReplyEnabled());
		if (!autoReply && !this.hasActiveTurn) {
			this._logService.warn(`[Copilot:${this.sessionId}] Rejecting elicitation request without an active turn`);
			return { action: 'decline' };
		}
		const computerUsePrompt = isAskUser ? undefined : this._routeComputerUsePrompt(context);

		const messagePreview = context.message.substring(0, 100);
		try {
			const requestId = generateUuid();
			this._logService.info(`[Copilot:${this.sessionId}] Elicitation request: requestId=${requestId}, mode=${context.mode ?? 'form'}, source=${context.elicitationSource ?? '<unknown>'}, message="${messagePreview}"`);

			const schema = context.mode === 'url' ? undefined : context.requestedSchema;
			const requiredSet = new Set(schema?.required ?? []);
			const questions: ChatInputQuestion[] | undefined = schema
				? Object.entries(schema.properties).map(([fieldName, field]) => elicitationFieldToQuestion(fieldName, field, requiredSet.has(fieldName), isAskUser))
				: undefined;

			const inputRequest: ChatInputRequest = {
				id: requestId,
				message: context.message,
				...(context.mode === 'url' && context.url ? { url: context.url } : {}),
				...(questions && questions.length > 0 ? { questions } : {}),
			};

			if (autoReply) {
				const answers: Record<string, ChatInputAnswer> = {};
				const content: Record<string, ElicitationFieldValue> = {};
				for (const questionId of questions?.map(question => question.id) ?? ['answer']) {
					answers[questionId] = {
						state: ChatInputAnswerState.Submitted,
						value: { kind: ChatInputAnswerValueKind.Text, value: AgentHostAutoReplyAnswer },
					};
					content[questionId] = AgentHostAutoReplyAnswer;
				}
				this._emitAction({ type: ActionType.ChatInputRequested, request: inputRequest });
				this._emitAction({ type: ActionType.ChatInputCompleted, requestId, response: ChatInputResponseKind.Accept, answers });
				return { action: 'accept', content };
			}

			if (computerUsePrompt) {
				return await computerUsePrompt.setup.handlePrompt(this._computerUseSetupChat, computerUsePrompt.offered, inputRequest);
			}

			const pendingElicitation = this._pendingElicitations.register(requestId, { schema });
			const questionIds = questions?.map(question => question.id) ?? ['answer'];
			this._nextActionPrediction?.linkRequest(context.requestId, requestId, 'elicitation', questionIds);

			this._emitAction({
				type: ActionType.ChatInputRequested,
				request: withChatInputRequestPurpose(inputRequest, isAskUser ? ChatInputRequestPurpose.AskUser : ChatInputRequestPurpose.Elicitation),
			});

			const result = await pendingElicitation;
			this._nextActionPrediction?.settleRequest(context.requestId);
			this._logService.info(`[Copilot:${this.sessionId}] Elicitation response: requestId=${requestId}, response=${result.response}`);

			const attribute = (response: ElicitationHandlerResult) => attributePromptResult(response, result.responseSource);
			if (result.response === ChatInputResponseKind.Decline) {
				return attribute({ action: 'decline' });
			}
			if (result.response !== ChatInputResponseKind.Accept) {
				return attribute({ action: 'cancel' });
			}
			const answers = result.answers ?? {};
			if (!schema) {
				const freeform = answers.answer;
				if (freeform && freeform.state !== ChatInputAnswerState.Skipped && freeform.value.kind === ChatInputAnswerValueKind.Text) {
					return attribute({ action: 'accept', content: { answer: freeform.value.value } });
				}
				return attribute({ action: 'accept' });
			}
			const content: Record<string, ElicitationFieldValue> = {};
			const answerToFieldValue = isAskUser ? askUserAnswerToFieldValue : elicitationAnswerToFieldValue;
			for (const [fieldName, field] of Object.entries(schema.properties)) {
				const value = answerToFieldValue(field, answers[fieldName]);
				if (value !== undefined) {
					content[fieldName] = value;
				}
			}
			return attribute({ action: 'accept', content });
		} catch (error) {
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed to handle elicitation request: message="${messagePreview}"`);
			throw error;
		}
	}

	/**
	 * Recognizes a macOS permission prompt of the built-in Computer Use plugin by its verified source and structured
	 * choices, for the shared setup to handle while the agent offers it. Any other prompt of that plugin keeps the
	 * ordinary elicitation UI: one that only comes once the plugin's permission check passed tells the setup so, and one
	 * that asks for permissions in an unrecognized form ends the setup without telling it anything about them.
	 */
	private _routeComputerUsePrompt(context: ElicitationContext): { readonly setup: CopilotComputerUsePermissionSetup; readonly offered: IComputerUsePermissionPrompt } | undefined {
		const setup = this._computerUseSetup?.();
		if (!setup || context.mode === 'url' || context.elicitationSource !== COMPUTER_USE_PLUGIN_NAME || !this._isBuiltinComputerUseServer()) {
			return undefined;
		}
		const prompt = classifyComputerUsePrompt(context.requestedSchema);
		switch (prompt.kind) {
			case 'permissions':
				return { setup, offered: prompt.offered };
			case 'unrecognizedPermissions':
				setup.onUnrecognizedPrompt(this._computerUseSetupChat);
				return undefined;
			case 'other':
				setup.onOtherPrompt(this._computerUseSetupChat);
				return undefined;
		}
	}

	/** Whether the runtime reports the `computer-use` server as the one the built-in Computer Use plugin contributes. */
	private _isBuiltinComputerUseServer(): boolean {
		const provenance = this._mcpInventoryProvenance.get(COMPUTER_USE_PLUGIN_NAME);
		return provenance?.source === 'builtin' && provenance.sourcePlugin === COMPUTER_USE_PLUGIN_NAME;
	}

	/**
	 * Asks in the running turn whether to take over this session, which another process is running. Resolves
	 * `undefined` when the chat can't ask: without a running turn, in Autopilot, or with auto-reply.
	 */
	askToTakeOverSessionInUse(): Promise<boolean> | undefined {
		if (!this.hasActiveTurn || this._isAutopilotMode() || this._isAutoReplyEnabled()) {
			return undefined;
		}
		const requestId = generateUuid();
		const answer = this._pendingSessionTakeovers.register(requestId);
		this._emitAction({
			type: ActionType.ChatInputRequested,
			request: withChatInputRequestPurpose({
				id: requestId,
				questions: [{
					kind: ChatInputQuestionKind.SingleSelect,
					id: SESSION_TAKEOVER_QUESTION_ID,
					title: localize('copilotAgent.sessionInUse.title', "Session Open in Another Process"),
					message: localize('copilotAgent.sessionInUse.message', "This session is open in another Copilot CLI process. If you continue here while it's open there, both processes write to the session."),
					required: true,
					allowFreeformInput: false,
					options: [
						{ id: SESSION_TAKEOVER_OPTION_ID, label: localize('copilotAgent.sessionInUse.takeOver', "Take Over"), description: localize('copilotAgent.sessionInUse.takeOverDescription', "Continue here from the session's latest history"), recommended: true },
						{ id: SESSION_TAKEOVER_CANCEL_OPTION_ID, label: localize('copilotAgent.sessionInUse.cancel', "Cancel"), description: localize('copilotAgent.sessionInUse.cancelDescription', "Don't send this message") },
					],
				}],
			}, ChatInputRequestPurpose.Elicitation),
		});
		return answer;
	}

	/** Ends the running turn as cancelled without sending it to the runtime. */
	cancelTurnBeforeSend(): void {
		const turn = this._currentTurn.value;
		if (!turn) {
			return;
		}
		this._flushPendingRootCompactionUsage(turn);
		this._emitAction({ type: ActionType.ChatTurnCancelled, turnId: turn.id, duration: turn.duration });
		this._clearActiveTurn();
	}

	/** Lets go of the running turn without ending it, so the session that replaces this one continues it. */
	releaseTurnForReplacement(): void {
		this._clearActiveTurn();
	}

	/**
	 * Asks the user for an answer that `sudo -A`, `ssh`, or `git` needs. The answer arrives through
	 * {@link answerShellAuthentication}, never through chat state.
	 */
	private async _handleShellAuthenticationRequest(request: ShellAuthenticationRequest, invocation: ShellAuthenticationInvocation): Promise<ShellAuthenticationResponse> {
		if (this._isAutopilotMode() || this._isAutoReplyEnabled() || !this.hasActiveTurn || invocation.signal.aborted) {
			this._logService.info(`[Copilot:${this.sessionId}] Cancelling ${request.program} prompt that nobody can answer`);
			return { action: 'cancel' };
		}
		const requestId = generateUuid();
		const pending = this._pendingShellAuthentications.register(requestId);
		const cancel = () => this._pendingShellAuthentications.respond(requestId, { answer: undefined, completedByClient: false });
		invocation.signal.addEventListener('abort', cancel);
		try {
			this._logService.info(`[Copilot:${this.sessionId}] Shell authentication request: requestId=${requestId}, program=${request.program}, inputKind=${request.inputKind}`);
			this._emitAction({
				type: ActionType.ChatInputRequested,
				request: createShellAuthenticationRequest(requestId, request),
			});
			const { answer, completedByClient } = await pending;
			this._logService.info(`[Copilot:${this.sessionId}] Shell authentication ${answer === undefined ? 'cancelled' : 'answered'}: requestId=${requestId}`);
			if (!completedByClient && !this.isDisposed) {
				this._emitAction({
					type: ActionType.ChatInputCompleted,
					requestId,
					response: answer === undefined ? ChatInputResponseKind.Cancel : ChatInputResponseKind.Accept,
				});
			}
			return answer === undefined ? { action: 'cancel' } : { action: 'accept', value: answer };
		} finally {
			invocation.signal.removeEventListener('abort', cancel);
		}
	}

	answerShellAuthentication(requestId: string, answer: string | undefined): boolean {
		return this._pendingShellAuthentications.respond(requestId, { answer, completedByClient: false });
	}

	respondToUserInputRequest(requestId: string, response: ChatInputResponseKind, answers?: Record<string, ChatInputAnswer>, context?: IAgentChatInputResponseMeta): boolean {
		const responseSource = context?.responseSource;
		const pendingPlanReview = this._pendingPlanReviews.getMetadata(requestId);
		if (pendingPlanReview) {
			return this._pendingPlanReviews.respond(requestId, this._resolveExitPlanMode(pendingPlanReview, response, answers, responseSource));
		}

		if (this._pendingShellAuthentications.respond(requestId, { answer: undefined, completedByClient: true })) {
			return true;
		}

		if (this._pendingSessionTakeovers.respond(requestId, isSessionTakeoverAccepted(response, answers))) {
			return true;
		}

		if (this._computerUseSetup?.()?.respondToInput(this._computerUseSetupChat, requestId, response, answers)) {
			return true;
		}

		if (this._computerUseActivation.respondToInput(requestId, response, answers)) {
			return true;
		}

		if (this._pendingElicitations.respond(requestId, { response, answers, responseSource })) {
			return true;
		}

		if (this._pendingUserInputs.respond(requestId, { response, answers, responseSource })) {
			return true;
		}
		return false;
	}

	/**
	 * Maps an `exit_plan_mode` input response back to an
	 * {@link CopilotExitPlanModeResponse} that the CLI can feed into
	 * `session.respondToExitPlanMode`. Mapping rules:
	 *
	 *  - Decline / Cancel / no answer → `{ approved: false }` (model gets a
	 *    rejection result and stays in plan mode).
	 *  - Accept + freeform feedback → `{ approved: false, feedback, selectedAction? }`
	 *    (the SDK treats this as a revision request and re-emits
	 *    `exit_plan_mode.requested` after revising the plan).
	 *  - Accept + selected option → `{ approved: true, selectedAction, autoApproveEdits }`
	 *    where `autoApproveEdits` is set for the autopilot variants.
	 *
	 * `selectedAction` is validated against the SDK's offered `actions`; an
	 * unknown value is treated as a decline so the SDK isn't fed a value it
	 * cannot handle.
	 *
	 * A person's response is labeled only where the result is what they chose:
	 * their rejection, their feedback, or their approval of an offered action.
	 * A result the host substitutes for an unusable answer stays unlabeled.
	 */
	private _resolveExitPlanMode(
		pending: { actions: readonly string[]; recommendedAction: string; questionId: string },
		response: ChatInputResponseKind,
		answers?: Record<string, ChatInputAnswer>,
		responseSource?: AgentChatInputResponseSource,
	): CopilotExitPlanModeResponse {
		const attribute = (result: CopilotExitPlanModeResponse) => attributePromptResult(result, responseSource);
		if (response !== ChatInputResponseKind.Accept) {
			return attribute({ approved: false });
		}
		const answer = answers?.[pending.questionId];
		if (!answer || answer.state === ChatInputAnswerState.Skipped) {
			return { approved: false };
		}
		const value = answer.value;

		// Determine the selected action and any freeform feedback. The
		// `single-select` question may carry both (when the user picks an
		// option AND types feedback), or just freeform text (when the
		// user types instead of picking). Normalize to one shape.
		let candidateAction: string | undefined;
		let feedback: string | undefined;
		if (value.kind === ChatInputAnswerValueKind.Selected) {
			candidateAction = value.value;
			const freeform = value.freeformValues?.find(s => s.trim().length > 0)?.trim();
			feedback = freeform;
		} else if (value.kind === ChatInputAnswerValueKind.Text) {
			feedback = value.value.trim() || undefined;
		} else {
			return { approved: false };
		}

		// Clamp `selectedAction` to the SDK's offered set. Anything else
		// (including freeform text smuggled into the `value` field) falls
		// back to the recommended action so we never feed the SDK a value
		// it can't act on.
		const selectedAction = candidateAction && pending.actions.includes(candidateAction)
			? candidateAction
			: pending.actions.includes(pending.recommendedAction)
				? pending.recommendedAction
				: undefined;

		// Freeform feedback => revision request. The SDK semantics are
		// `approved: false` with a non-empty `feedback`; it will revise
		// the plan and re-emit `exit_plan_mode.requested`.
		if (feedback) {
			return attribute({
				approved: false,
				feedback,
				...(selectedAction ? { selectedAction } : {}),
			});
		}

		// No selectable action and no feedback — nothing actionable.
		if (!selectedAction) {
			return { approved: false };
		}

		// Reflect the chosen implementation path on the AHP `mode` axis right
		// away so the mode picker updates as soon as the user approves the
		// plan (e.g. Plan → Autopilot when they pick "Implement with
		// Autopilot"). The SDK also fires `session.mode_changed`, but that is
		// async; writing here makes the UI update deterministic. The patch is
		// idempotent, so the later event is a no-op.
		this._syncAhpModeFromExitPlanAction(selectedAction);

		const isAutopilot = selectedAction === 'autopilot' || selectedAction === 'autopilot_fleet';
		const approval: CopilotExitPlanModeResponse = {
			approved: true,
			selectedAction,
			...(isAutopilot && this._approvalPolicy.isBypassApprovals(this._getApprovalInputs()) ? { autoApproveEdits: true } : {}),
		};
		// The recommended action applied in place of an unoffered one is the host's choice, not the person's.
		return selectedAction === candidateAction ? attribute(approval) : approval;
	}

	/**
	 * Translates an approved `exit_plan_mode` action into the AHP `mode` axis
	 * and writes it so the mode picker reflects the choice immediately:
	 *
	 *  - `autopilot` / `autopilot_fleet` → `mode='autopilot'`.
	 *  - `interactive` → `mode='interactive'`.
	 *  - `exit_only` (approve plan without executing) leaves the mode untouched.
	 */
	private _syncAhpModeFromExitPlanAction(selectedAction: string): void {
		switch (selectedAction) {
			case 'autopilot':
			case 'autopilot_fleet':
				this._syncAhpConfigFromSdkMode('autopilot');
				break;
			case 'interactive':
				this._syncAhpConfigFromSdkMode('interactive');
				break;
		}
	}

	private async _handlePreToolUse(input: PreToolUseHookInput): Promise<PreToolUseHookOutput> {
		// No tool runs before the turn-start checkpoint is captured. Subagent tools (with an
		// `agentId`) skip the wait: the root tool call that spawned them already waited.
		// Runtime SessionStart/UserPromptSubmit command hooks may still run concurrently with the snapshot.
		try {
			if (!input.agentId) {
				await this._turnStartCheckpoint;
			}
		} catch (error) {
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed to capture turn-start checkpoint: tool=${input.toolName}`);
			const reason = 'The checkpoint of the working tree could not be captured before this turn, so tools cannot run.';
			return {
				permissionDecision: 'deny',
				permissionDecisionReason: reason,
				additionalContext: reason,
			};
		}
		try {
			const restriction = this._agentMergeTurn
				? getAgentMergeGitHubToolRestriction(input.toolName, input.toolArgs)
				?? (isCopilotMcpToolName(input.toolName, this._agentMergeRestrictedMcpServerNames) ? AGENT_MERGE_GITHUB_TOOL_RESTRICTION : undefined)
				: undefined;
			if (restriction) {
				this._logService.warn(`[Copilot:${this.sessionId}] Denying restricted Agent Merge tool: ${input.toolName}`);
				return {
					permissionDecision: 'deny',
					permissionDecisionReason: restriction,
					additionalContext: restriction,
				};
			}
			const nudge = this._wrapper && await this._grepSearchNudge.evaluate(input, this._wrapper.session, this._lifetimeCts.token);
			if (nudge) {
				return nudge;
			}
			if (isEditTool(input.toolName, getToolCommand(input))) {
				const filePaths = this._getEditFilePaths(input.toolArgs);
				const mode = this._getConfiguredAgentMode();
				await Promise.all(filePaths.map(p => this._editTracker.trackEditStart(p, mode, input.toolArgs)));
			}
		} catch (error) {
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed in onPreToolUse: tool=${input.toolName}`);
			throw error;
		}
	}

	private async _handlePostToolUse(input: PostToolUseHookInput): Promise<PostToolUseHookOutput> {
		try {
			if (isEditTool(input.toolName, getToolCommand(input))) {
				const filePaths = this._getEditFilePaths(input.toolArgs);
				await Promise.all(filePaths.map(p => this._editTracker.completeEdit(p, input.toolArgs)));
			}
		} catch (error) {
			this._logService.error(error, `[Copilot:${this.sessionId}] Failed in onPostToolUse: tool=${input.toolName}`);
			throw error;
		}
		const result = input.toolName === CopilotToolName.ImageGeneration ? await this._saveGeneratedImages(input) : undefined;
		const discardedEdits = this._takeDiscardedEditNotes();
		if (result?.additionalContext && discardedEdits) {
			return { ...result, ...discardedEdits, additionalContext: `${result.additionalContext}\n\n${discardedEdits.additionalContext}` };
		}
		return result ? { ...result, ...discardedEdits } : discardedEdits;
	}

	/**
	 * Saves images in the CLI session folder and adds saved `path:` entries to the tool result.
	 * Only successful image results get duplicate-presentation guidance, even when no file is saved.
	 */
	private async _saveGeneratedImages(input: PostToolUseHookInput): Promise<PostToolUseHookOutput> {
		const images = getGeneratedImages(input.toolResult);
		if (!images.length) {
			return undefined;
		}
		const presentationContext = input.toolResult.resultType === 'success' ? {
			additionalContext: GENERATED_IMAGE_PRESENTATION_CONTEXT,
		} : undefined;
		try {
			const sessionDirectory = URI.joinPath(this._copilotHomeService.home, SESSION_STATE_DIRECTORY, this.sessionId);
			const saved = await saveGeneratedImages(images, sessionDirectory, this._fileService, this._logService);
			if (saved.length) {
				return {
					...presentationContext,
					modifiedResult: { resultType: input.toolResult.resultType, textResultForLlm: appendGeneratedImagePaths(input.toolResult.textResultForLlm, saved) },
				};
			}
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Could not save generated images: ${getErrorMessage(error)}`);
		}
		return presentationContext;
	}

	/** The agent's edit may have failed because the user undid changes it built on, so it's told. */
	private _handlePostToolUseFailure(_input: PostToolUseFailureHookInput): PostToolUseFailureHookOutput | undefined {
		return this._takeDiscardedEditNotes();
	}

	private _takeDiscardedEditNotes(): { readonly additionalContext: string } | undefined {
		if (this._discardedEditNotes.length === 0) {
			return undefined;
		}
		const additionalContext = this._discardedEditNotes.join('\n');
		this._discardedEditNotes = [];
		return { additionalContext };
	}

	private async _beginRepoInfoTelemetry(telemetryMessageId: string, clientType: AgentHostClientType, githubToken: string | undefined, isCurrent: () => boolean): Promise<{ readonly context: IAgentHostRestrictedTelemetryContext; readonly baseBranch: string | undefined } | undefined> {
		let resolved: { readonly context: IAgentHostRestrictedTelemetryContext; readonly baseBranch: string | undefined } | undefined;
		try {
			resolved = await this._resolveRepoInfoTelemetryContext(githubToken);
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to resolve repository info telemetry context: ${getErrorMessage(error)}`);
			return undefined;
		}
		if (!resolved || this._store.isDisposed || !isCurrent()) {
			return undefined;
		}
		await this._repoInfoTelemetry.reportBegin(resolved.context, this.resourceUri.toString(), telemetryMessageId, clientType, this._workingDirectory, resolved.baseBranch, isCurrent, paths => this._wrapper.session.rpc.contentExclusion.checkPaths({ paths: [...paths] }));
		return resolved;
	}

	private async _endRepoInfoTelemetry(telemetryMessageId: string, resolved: { readonly context: IAgentHostRestrictedTelemetryContext; readonly baseBranch: string | undefined } | undefined, isCurrent: () => boolean): Promise<void> {
		if (!resolved || this._store.isDisposed || !isCurrent()) {
			return;
		}
		await this._repoInfoTelemetry.reportEnd(resolved.context, this.resourceUri.toString(), telemetryMessageId, this._workingDirectory, resolved.baseBranch, isCurrent, paths => this._wrapper.session.rpc.contentExclusion.checkPaths({ paths: [...paths] }));
	}

	private _completeActiveRepoInfoTelemetry(): void {
		const turn = this._activeRepoInfoTurn;
		if (!turn) {
			return;
		}
		this._activeRepoInfoTurn = undefined;
		const isCurrent = () => !turn.cancelled && turn.githubToken !== undefined && this._isGitHubTokenCurrent(turn.githubToken);
		void turn.begin.then(resolved => this._endRepoInfoTelemetry(turn.telemetryMessageId, resolved, isCurrent));
	}

	private _isGitHubTokenCurrent(token: string): boolean {
		return this._launchPlan.githubCredentials.isCurrentToken(token);
	}

	private get _currentGitHubToken(): string | undefined {
		return this._launchPlan.githubCredentials.token;
	}

	private _cancelActiveRepoInfoTelemetry(): void {
		const turn = this._activeRepoInfoTurn;
		if (!turn) {
			return;
		}
		this._activeRepoInfoTurn = undefined;
		turn.cancelled = true;
		void turn.begin.finally(() => this._repoInfoTelemetry.clearTurn(turn.telemetryMessageId));
	}

	private async _resolveRepoInfoTelemetryContext(githubToken: string | undefined): Promise<{ readonly context: IAgentHostRestrictedTelemetryContext; readonly baseBranch: string | undefined } | undefined> {
		if (this._configurationService.getRootValue(platformRootSchema, AgentHostDisableRepoInfoTelemetryConfigKey) === true) {
			return undefined;
		}
		if (!githubToken) {
			return undefined;
		}
		const [rawContext, baseBranch] = await Promise.all([
			this._copilotApiService.resolveRestrictedTelemetryContext(githubToken),
			this._withDatabase(db => db.getMetadata(META_DIFF_BASE_BRANCH)),
		]);
		if (!rawContext.restrictedTelemetryEnabled && !rawContext.isInternal) {
			return undefined;
		}
		return { context: this._toRepoInfoTelemetryContext(rawContext), baseBranch };
	}

	private _toRepoInfoTelemetryContext(context: IRestrictedTelemetryContext): IAgentHostRestrictedTelemetryContext {
		return {
			restrictedTelemetryEnabled: context.restrictedTelemetryEnabled,
			trackingId: context.trackingId,
			telemetryEndpoint: context.telemetryEndpoint ? `${context.telemetryEndpoint.replace(/\/+$/, '')}/telemetry` : undefined,
			isInternal: context.isInternal === true,
			userName: context.userName,
			isVscodeTeamMember: context.isVscodeTeamMember === true,
			copilotIgnoreEnabled: context.copilotIgnoreEnabled,
		};
	}

	// ---- event wiring -------------------------------------------------------

	private _subscribeToEvents(store: DisposableStore = this._store): void {
		const wrapper = this._wrapper;
		const sessionId = this.sessionId;

		store.add(wrapper.onSystemNotification(e => {
			if (e.data.kind.type === 'shell_completed') {
				this._nonPtyShellTerminals.completeBackgroundShell(e.data.kind.shellId, e.data.kind.exitCode);
			}
			this._seedSubagentDisplayNames([e]);
			const notification = buildCopilotSystemNotification(e, this._resolveAgentName, this._resolveSubagentChat);
			if (!notification) {
				this._logService.trace(`[Copilot:${sessionId}] Ignoring system.notification kind=${e.data.kind.type}`);
				return;
			}

			this._logService.info(`[Copilot:${sessionId}] System notification received: kind=${e.data.kind.type}`);
			if (this._turnId) {
				this._emitAction({
					type: ActionType.ChatResponsePart,
					turnId: this._turnId,
					part: {
						kind: ResponsePartKind.SystemNotification,
						content: notification.messageText,
					},
				});
				return;
			}
			if (!notification.startsTurn) {
				this._logService.trace(`[Copilot:${sessionId}] Ignoring passive system.notification kind=${e.data.kind.type} without an active turn`);
				return;
			}

			// A turn-starting notification is an authoritative new root boundary,
			// even though it completes without an assistant.turn_start event.
			this._dropLateRootTurnEvents = false;
			this._failedExecutionIdlePending = false;
			const turnId = generateUuid();
			this.resetTurnState(turnId);
			const turn = this._currentTurn.value;
			if (turn) {
				turn.sdkSendInvoked = true;
				turn.markRunning();
			}
			this._emitAction({
				type: ActionType.ChatTurnStarted,
				turnId,
				startedAt: new Date().toISOString(),
				message: {
					text: notification.messageText,
					origin: { kind: MessageKind.SystemNotification },
				},
			});
			this._onSteeringReady?.(this);
		}));

		// Route child messages before matching root steering or recording its SDK history boundary.
		store.add(wrapper.onUserMessage(e => {
			this._grepSearchNudge.recordUserMessage(e);
			if (isSyntheticUserMessage(e)) {
				if (isNextActionPredictionSteer(e)) {
					this._beginAppliedSteerTurn(e);
				}
				return;
			}
			if (e.agentId) {
				const initialPrompt = this._subagents.takeInitialPrompt(e.agentId);
				if (this._subagents.isActive(e.agentId) && initialPrompt === e.data.content
					&& e.data.delivery !== 'steering' && e.data.delivery !== 'queued') {
					return;
				}
				this._resumeSubagentForEvent(e, { text: e.data.content, origin: { kind: MessageKind.User } });
				return;
			}
			// A genuine root user-message echo is the provider boundary for a
			// normal send. Zero-message continuation has no such echo and remains
			// quarantined until assistant.turn_start instead.
			this._dropLateRootTurnEvents = false;
			this._failedExecutionIdlePending = false;
			// Show a failure held from between turns only now, so that a newer
			// failure from this message's own preparation replaces it.
			this._showUnshownManagedPluginFailure();
			// First SDK event for the loop: promote the turn out of `pending`.
			this._currentTurn.value?.markRunning();
			// The message is admitted only after required plugins are prepared.
			this._setManagedPluginActivity(undefined);
			const steering = this._takeMatchingPendingSteering(e.data.content, e.data.messageId);
			if (!steering && this._currentTurn.value) {
				this._confirmHostInstructions(this._currentTurn.value, 'echoed', e.data.messageId);
			}
			if (steering) {
				this._logService.trace(`[Copilot:${sessionId}] Pending message delivery: pendingId=${steering.pendingMessage.id}, sdkMessageId=${e.data.messageId}, runtimeDelivery=${e.data.delivery ?? 'unknown'}, interactionId=${e.data.interactionId}, promotedTurnId=${steering.promotedTurnId}`);
			}
			if (steering && !steering.promotedTurnId) {
				this._beginSteeringTurn(steering, e);
			} else if (!this._currentTurn.value) {
				this._beginProviderInitiatedTurn(e);
			}
			// Only now does a steering or provider-initiated message have its own turn.
			this._showUnshownHookFailures();
			const turn = this._currentTurn.value;
			if (turn) {
				if (steering) {
					this.turnInteractionCorrelation.resolveSteering(turn.id, e.data.interactionId, e.data.delivery);
				}
				this._hasFusionRootTurnBoundary = true;
				const precedingResolution = this._fusionRequestCorrelation.getPrecedingResolution(e);
				if (precedingResolution && !this._fusionEventTurnIds.has(`fusion:${precedingResolution.fusionId}`)) {
					this._recordHostSdkTurn(precedingResolution.turnId, this._turnId);
				}
				if (e.data.turnId) {
					this._recordHostSdkTurn(e.data.turnId, this._turnId);
				}
				if (e.data.interactionId) {
					this._recordTurnInteraction(e.data.interactionId);
				}
				const references = steering ? steering.completionReferences ?? getCopilotCompletionReferences(steering.pendingMessage.message.attachments) : turn.completionReferences;
				const text = steering?.pendingMessage.message.text ?? turn.completionReferenceText;
				turn.completionReferences = [];
				turn.completionReferenceText = '';
				void this._withDatabase(db => Promise.all([
					db.setTurnEventId(turn.id, e.id),
					storeCopilotCompletionReferences(db, turn.id, text, references),
				])).then(() => {
					if (references.length) {
						this._invalidateMappedEvents();
					}
				}).catch(error =>
					this._logService.error(`[Copilot:${sessionId}] Failed to persist turn event id or completion references`, error));
				this._currentTurn.value?.completeEventId(e.id);
			}
			this._onSteeringReady?.(this);
		}));

		store.add(wrapper.onMessageDelta(e => {
			this._logService.trace(`[Copilot:${sessionId}] delta: ${e.data.deltaContent}`);
			this._resumeSubagentForEvent(e);
			if (this._shouldDropUnmappedSubagentEvent(e, 'assistant.message_delta')) {
				return;
			}
			const deltaParentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			if (deltaParentToolCallId === undefined && e.data.deltaContent) {
				this._markRootAnswer();
			}
			this._emitMarkdownDelta(e.data.deltaContent, deltaParentToolCallId);
		}));

		// A phase's streamed reasoning arrives again in its complete message, which shows the reasoning only when it did not stream.
		const renderFusionReasoning = (e: SessionEventPayload<'assistant.message'>, contentParentToolCallId: string | undefined): void => {
			const reasoning = e.data.reasoningText;
			const key = JSON.stringify([e.data.messageId, reasoning]);
			if (!reasoning || this._shownFusionReasoning.has(key)) {
				return;
			}
			this._shownFusionReasoning.add(key);
			this._emitAction({
				type: ActionType.ChatResponsePart,
				turnId: this._turnId,
				part: { kind: ResponsePartKind.Reasoning, id: generateUuid(), content: reasoning },
			}, contentParentToolCallId);
		};
		const renderMessage = (e: SessionEventPayload<'assistant.message'>, contentParentToolCallId: string | undefined, isLastMessageChunk: boolean, isFusionMessage = false, contentStreamed = false): void => {
			if (this._shouldDropLateRootTurnEvent('assistant.message')) {
				return;
			}
			if (isFusionMessage) {
				renderFusionReasoning(e, contentParentToolCallId);
			}
			const markdownScope = contentParentToolCallId ?? '';
			const state = this._getResponsePartState(contentParentToolCallId);
			const isEmptyFinalAnswer = isLastMessageChunk && e.data.phase === 'final_answer' && !e.data.content && !e.data.toolRequests?.length;
			// A committed Fusion message never streamed into its chat, so it is a whole new chunk; a provisional one shows only what its phase did not stream.
			if (e.data.content && !contentStreamed && (isFusionMessage || (!state?.markdownPartIds.has(markdownScope) && !this._reasoningTiming.hasMarkdown(contentParentToolCallId)))) {
				const partId = generateUuid();
				state?.markdownPartIds.set(markdownScope, partId);
				if (contentParentToolCallId === undefined) {
					this._markRootAnswer();
				}
				this._emitAction({
					type: ActionType.ChatResponsePart,
					turnId: this._turnId,
					part: { kind: ResponsePartKind.Markdown, id: partId, content: e.data.content },
				}, contentParentToolCallId);
			} else if (isEmptyFinalAnswer && !state?.markdownPartIds.has(markdownScope)) {
				this._emitAction({
					type: ActionType.ChatResponsePart,
					turnId: this._turnId,
					part: {
						kind: ResponsePartKind.SystemNotification,
						content: '',
						_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ResponseRoundEnded }),
					},
				}, contentParentToolCallId);
			}
			if (e.data.toolRequests?.length) {
				const turn = this._currentTurn.value;
				if (!contentParentToolCallId && turn && e.data.turnId && e.data.toolRequests.some(request => request.name === CopilotToolName.ImageGeneration)) {
					turn.imageGenerationSdkTurnId = e.data.turnId;
				}
				for (const request of e.data.toolRequests) {
					if (request.toolTitle) {
						this._currentTurn.value?.toolTitles.set(request.toolCallId, request.toolTitle);
					}
					const intention = request.intentionSummary?.trim();
					if (intention) {
						this._currentTurn.value?.toolIntentions.set(request.toolCallId, intention);
					}
				}
				// Wait for the full message boundary; clearing on an earlier tool delta would duplicate assembled markdown.
				this._beginToolCallRound(contentParentToolCallId);
			}
			if (isLastMessageChunk) {
				const recorded = this._reasoningTiming.completeMessage(e.id, e.data.reasoningText, e.data.content ?? '', contentParentToolCallId);
				if (!recorded && e.data.reasoningText) {
					this._logService.trace(`[Copilot:${this.sessionId}] No complete observed response layout for assistant message ${e.id}`);
				}
			}
		};
		const renderCommittedFusionMessage = (e: SessionEventPayload<'assistant.message'>, phaseToolCallId: string): void => {
			const call = this._pendingFusionMessageChunks.accept(e, phaseToolCallId);
			if (!call) {
				return;
			}
			const isInlinePhase = this._fusionPhases.get(phaseToolCallId)?.presentation === 'inline';
			for (const chunk of call.messages) {
				if ((call.hasToolWork || isInlinePhase) && this._shownProvisionalFusionMessageIds.has(chunk.data.messageId)) {
					this._logService.trace(`[Copilot:${sessionId}] Ignoring committed Fusion message already shown: ${chunk.data.messageId}`);
				} else if (!call.hasToolWork) {
					renderMessage(chunk, undefined, isLastAssistantMessageChunk(chunk), true);
				} else {
					renderMessage(chunk, this._fusionPhaseContentParentToolCallId(phaseToolCallId), isLastAssistantMessageChunk(chunk), true);
				}
			}
		};
		store.add(wrapper.onMessage(e => {
			this._logService.info(`[Copilot:${sessionId}] Full message received: ${e.data.content.length} chars`);
			this._resumeSubagentForEvent(e);
			const stableModelCallId = e.data.apiCallId ?? e.data.clientRequestId;
			const isLastMessageChunk = isLastAssistantMessageChunk(e);
			// Model-less root messages (synthetic background reads) are not model calls; AHP subagents omit the model.
			const isModelResponse = !!e.agentId || stableModelCallId !== undefined || !!e.data.model;
			const isCompleteModelCall = isModelResponse && (stableModelCallId !== undefined || isLastMessageChunk);
			const modelCallId = stableModelCallId ?? e.data.messageId;
			const earlierFusionTurnId = this._earlierFusionTurnId(e);
			if (earlierFusionTurnId !== undefined) {
				// Hidden from the active turn, but the model call still belongs to its workflow's turn.
				if (isCompleteModelCall) {
					this._emitModelCallCompleted(earlierFusionTurnId, modelCallId);
				}
				return;
			}
			if (!e.agentId && this._shouldDropLateRootTurnEvent('assistant.message')) {
				return;
			}
			const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			if (isCompleteModelCall && (!e.agentId || parentToolCallId)) {
				this._emitModelCallCompleted(this._turnId, modelCallId, parentToolCallId);
			}
			// Report the enhanced GH `request.options.tools` event for this model call — parity with
			// the Copilot extension, which emits it per LLM request. `assistant.message` is the
			// agent-host's per-model-call boundary; we correlate on its client-minted `x-request-id`.
			// Main agent only: `_appliedSnapshot.tools` is the session's tool set, which does not
			// describe a subagent's model call, so subagent messages (mapped or dropped) are skipped.
			if (!e.agentId && isModelResponse) {
				const clientType = this._currentTurn.value?.clientType ?? AgentHostClientType.Unknown;
				void this._telemetryReporter.assistantMessageReceived(this.resourceUri.toString(), this._chatChannelUri.toString(), clientType, e.data.clientRequestId, this._appliedSnapshot.tools, wrapper.sessionId).catch(err => this._logService.trace(`[Copilot:${this.sessionId}] Telemetry emission failed: ${getErrorMessage(err)}`));
				// Restricted `conversation.messageText` (source=model): structured assistant response + reasoning text.
				void this._telemetryReporter.modelMessageText(this.resourceUri.toString(), this._chatChannelUri.toString(), clientType, e.data.content, this._turnOrdinal, e.data.clientRequestId, wrapper.sessionId, e.data.reasoningText).catch(err => this._logService.trace(`[Copilot:${this.sessionId}] Telemetry emission failed: ${getErrorMessage(err)}`));
				// Accumulate the per-turn tool-call aggregate for the restricted `toolCallDetails` event.
				// Every main-agent `assistant.message` is one model-call round (matches the extension's
				// `numRequests = toolCallRounds.length`, which counts the final tool-free response round
				// too); the tool-count stats only apply to rounds that carried tool requests.
				const turn = this._currentTurn.value;
				if (turn) {
					if (isCompleteModelCall && !turn.mainModelCallIds.has(modelCallId)) {
						turn.mainModelCallIds.add(modelCallId);
						turn.toolCallRounds++;
					}
					if (e.data.model) {
						turn.lastModel = e.data.model;
					}
					const toolRequests = e.data.toolRequests;
					if (toolRequests?.length) {
						turn.totalToolCalls += toolRequests.length;
						if (toolRequests.length > 1) {
							turn.parallelToolCallRounds++;
							turn.parallelToolCallsTotal += toolRequests.length;
						}
						for (const req of toolRequests) {
							turn.toolCounts.set(req.name, (turn.toolCounts.get(req.name) ?? 0) + 1);
							if (this._isBundledMcpServer(req.mcpServerName)) {
								turn.bundledMcpToolNames.add(req.name);
							}
						}
					}
				}
			}
			// The SDK fires a `message` event with the full assembled content after
			// streaming deltas. If deltas already created a markdown part for this
			// turn, the live state is up to date and we skip. Only emit a fresh
			// part when no deltas preceded the message (e.g. text after tool calls
			// where the SDK delivered the full message at once).
			if (this._shouldDropUnmappedSubagentEvent(e, 'assistant.message')) {
				return;
			}
			const phaseToolCallId = this._fusionPhaseToolCallId(e.agentId, e.data.fusion);
			if (parentToolCallId === undefined && phaseToolCallId !== undefined) {
				renderCommittedFusionMessage(e, phaseToolCallId);
				return;
			}
			renderMessage(e, parentToolCallId, isLastMessageChunk);
		}));

		store.add(wrapper.onSamplingRequested(e => {
			void this._handleSamplingRequest(e.data);
		}));
		store.add(wrapper.onSamplingCompleted(e => {
			this._completeSamplingRequest(e.data.requestId);
		}));

		store.add(wrapper.onPermissionRequested(e => {
			const toolCallId = e.data.permissionRequest.toolCallId;
			if (!toolCallId) {
				return;
			}
			if (e.agentId && !e.data.resolvedByHook) {
				this._permissionRequestAgentIds.set(toolCallId, e.agentId);
			}
			const existing = this._toolApprovalRecords.get(toolCallId);
			const permissionRequest = e.data.permissionRequest as { requestSandboxBypass?: boolean; toolName?: string };
			if (permissionRequest.requestSandboxBypass && !e.data.resolvedByHook) {
				this._sandbox.setPendingRequest(toolCallId, e.data.requestId);
			}
			this._toolApprovalRecords.set(toolCallId, {
				permissionRequested: true,
				resolvedByHook: existing?.resolvedByHook || e.data.resolvedByHook === true,
				requestSandboxBypass: existing?.requestSandboxBypass || permissionRequest.requestSandboxBypass === true,
				resultKind: existing?.resultKind,
				decisionSource: undefined,
				toolName: existing?.toolName ?? permissionRequest.toolName,
				mcpServerName: existing?.mcpServerName,
				reported: existing?.reported ?? false,
			});
		}));

		store.add(wrapper.onPermissionCompleted(e => {
			const toolCallId = e.data.toolCallId;
			if (!toolCallId) {
				return;
			}
			// A handler that settles synchronously finishes before its request event is recorded.
			this._permissionRequestAgentIds.delete(toolCallId);
			this._sandbox.completePendingRequest(toolCallId, e.data.requestId);
			const existing = this._toolApprovalRecords.get(toolCallId);
			const record = {
				permissionRequested: existing?.permissionRequested ?? true,
				resolvedByHook: existing?.resolvedByHook ?? false,
				requestSandboxBypass: existing?.requestSandboxBypass ?? false,
				resultKind: e.data.result.kind,
				decisionSource: e.data.decisionSource,
				toolName: existing?.toolName,
				mcpServerName: existing?.mcpServerName,
				reported: existing?.reported ?? false,
			};
			this._toolApprovalRecords.set(toolCallId, record);
			this._reportToolApproval(toolCallId, record.toolName, record.mcpServerName);
			if (isPermissionDeniedKind(record.resultKind)) {
				this._toolApprovalRecords.delete(toolCallId);
			}
		}));

		store.add(wrapper.onToolCallDelta(e => {
			this._logService.trace(`[Copilot:${sessionId}] Tool call delta: ${e.data.toolName ?? '<pending>'} (${e.data.toolCallId})`);
			this._resumeSubagentForEvent(e);
			if (!e.agentId && this._shouldDropLateRootTurnEvent('assistant.tool_call_delta')) {
				return;
			}
			if (this._shouldDropUnmappedSubagentEvent(e, 'assistant.tool_call_delta')) {
				return;
			}

			const existing = this._streamingToolCalls.get(e.data.toolCallId);
			const streaming = existing ?? {
				input: '',
				toolName: undefined,
				parentToolCallId: undefined,
				started: false,
				displayedInputLength: 0,
				displayedMessage: undefined,
			};
			streaming.input += e.data.inputDelta;
			if (e.data.toolName) {
				if (streaming.toolName && streaming.toolName !== e.data.toolName) {
					this._logService.warn(`[Copilot:${sessionId}] Tool call ${e.data.toolCallId} changed name while streaming from ${streaming.toolName} to ${e.data.toolName}`);
				} else {
					streaming.toolName = e.data.toolName;
				}
			}
			this._streamingToolCalls.set(e.data.toolCallId, streaming);

			const toolName = streaming.toolName;
			if (toolName && this._holdClientToolCall(toolName, e.data.toolCallId, e.agentId)) {
				return;
			}
			if (!toolName || isHiddenTool(toolName) || isTaskCompleteTool(toolName) || this._clientToolNames.has(toolName)) {
				return;
			}
			if (!streaming.started) {
				streaming.parentToolCallId = this._parentToolCallIdForSubagentEvent(e) ?? this._fusionPhaseParentToolCallId(e.agentId, undefined);
			}

			if (!streaming.started) {
				streaming.started = true;
				this._emitAction({
					type: ActionType.ChatToolCallStart,
					turnId: this._turnId,
					toolCallId: e.data.toolCallId,
					toolName,
					displayName: getToolDisplayName(toolName),
					contributor: this._getToolCallContributor(toolName, undefined),
					_meta: toToolCallMeta(this._createToolCallMeta(toolName, undefined)),
				}, streaming.parentToolCallId);
				this._emitStreamingToolCallDisplay(e.data.toolCallId, streaming);
				return;
			}
			this._scheduleStreamingToolCallDisplay(e.data.toolCallId);
		}));

		const handleToolStart = (e: SessionEventPayload<'tool.execution_start'>, replacementFailure?: string): void => {
			if (this._shouldDropEarlierFusionToolStart(e) || (!e.agentId && this._shouldDropLateRootTurnEvent('tool.execution_start'))) {
				return;
			}
			const held = replacementFailure === undefined ? this._holdClientToolCall(e.data.toolName, e.data.toolCallId, e.agentId) : undefined;
			if (held) {
				if (!held.completed) {
					held.start ??= failure => handleToolStart(e, failure);
				}
				return;
			}
			const toolTitle = this._currentTurn.value?.toolTitles.get(e.data.toolCallId) ?? e.data.toolTitle;
			this._currentTurn.value?.toolTitles.delete(e.data.toolCallId);
			const intentionSummary = this._currentTurn.value?.toolIntentions.get(e.data.toolCallId);
			this._currentTurn.value?.toolIntentions.delete(e.data.toolCallId);
			if (isHiddenTool(e.data.toolName)) {
				this._streamingToolDisplaySchedulers.deleteAndDispose(e.data.toolCallId);
				this._streamingToolCalls.delete(e.data.toolCallId);
				this._logService.trace(`[Copilot:${sessionId}] Tool started (hidden): ${e.data.toolName}`);
				return;
			}
			this._logService.info(`[Copilot:${sessionId}] Tool started: ${e.data.toolName}`);
			let toolArgs = e.data.arguments !== undefined ? tryStringify(e.data.arguments) : undefined;
			let parameters: Record<string, unknown> | undefined;
			if (toolArgs) {
				try { parameters = JSON.parse(toolArgs) as Record<string, unknown>; } catch { /* ignore */ }
			}
			// Strip redundant `cd <workingDirectory> && …` prefixes from shell tool
			// commands so clients see the simplified form. Mirrors the logic in
			// mapSessionEvents (which handles the history-replay path).
			if (stripRedundantCdPrefix(e.data.toolName, parameters, this._workingDirectory)) {
				toolArgs = tryStringify(parameters);
			}
			const routingProxy = this._mcpRoutingProxies.get(e.data.toolName);
			const mcpServerName = e.data.mcpServerName ?? routingProxy?.server.serverName;
			const mcpServerDisplayName = e.data.mcpServerName !== undefined ? e.data.mcpServerDisplayName : routingProxy?.server.displayName;
			const displayName = routingProxy
				? localize('copilot.mcpRouting.connect', "Connect to {0}", routingProxy.server.displayName ?? routingProxy.server.serverName)
				: getToolDisplayName(e.data.toolName, { toolTitle, mcpToolName: e.data.mcpToolName });
			const streamed = this._streamingToolCalls.get(e.data.toolCallId);
			this._streamingToolDisplaySchedulers.deleteAndDispose(e.data.toolCallId);
			if (streamed?.started && streamed.displayedInputLength < streamed.input.length) {
				this._emitStreamingToolCallDisplay(e.data.toolCallId, streamed);
			}
			this._streamingToolCalls.delete(e.data.toolCallId);
			if (streamed?.toolName && streamed.toolName !== e.data.toolName) {
				this._logService.warn(`[Copilot:${sessionId}] Tool call ${e.data.toolCallId} started as ${e.data.toolName} after streaming as ${streamed.toolName}`);
			}
			this._resumeSubagentForEvent(e);
			if (!streamed?.started && this._shouldDropUnmappedSubagentEvent(e, 'tool.execution_start')) {
				this._unroutableSubagentToolCallIds.add(e.data.toolCallId);
				return;
			}
			const parentToolCallId = streamed?.parentToolCallId ?? this._parentToolCallIdForSubagentEvent(e) ?? this._fusionPhaseParentToolCallId(e.agentId, e.data.fusion);
			const blockedPlaywright = this._sandbox.playwright.blocksCall(e.data.toolName, e.data.toolCallId);
			const isClientTool = replacementFailure !== undefined || (!blockedPlaywright && this._clientToolNames.has(e.data.toolName));
			const contributor = replacementFailure === undefined && !blockedPlaywright ? this._getToolCallContributor(e.data.toolName, mcpServerName) : undefined;
			const intention = getToolIntention(e.data.toolName, parameters, intentionSummary);
			const isSubagent = parentToolCallId !== undefined && !this._fusionPhases.has(parentToolCallId);
			const turn = this._currentTurn.value;
			const chatState = isSubagent && !turn ? this._stateManager.getChatState(this._chatChannelUri.toString()) : undefined;
			const activeChatTurn = chatState?.activeTurn;
			const hostEditTurnId = activeChatTurn && !isHostNoticeTurn(activeChatTurn) ? activeChatTurn.id : lastAttributableTurnId(chatState?.turns);
			const telemetryContext = isSubagent
				? this._subagents.getAccountContext(parentToolCallId)
				: turn?.telemetryContext;
			this._activeToolCalls.set(e.data.toolCallId, {
				turnId: turn?.id ?? '',
				subagentEditTurnId: isSubagent ? turn?.id ?? hostEditTurnId : undefined,
				fusionId: e.data.fusion?.fusionId,
				copilotTrackingId: telemetryContext?.copilotTrackingId,
				startedAt: e.timestamp,
				toolName: e.data.toolName,
				displayName,
				parameters,
				content: [],
				parentToolCallId,
				mcpServerName,
				contributor,
				intention,
				autoTier: isSubagent
					? this._committedAutoTierBySubagentToolCallId.get(parentToolCallId)
					: this._committedAutoTier,
				subagentModel: isSubagent
					? this._lastSubagentUsageByToolCallId.get(parentToolCallId)?.model ?? this._autoModeResolvedByToolCallId.get(parentToolCallId)?.chosenModel
					: undefined,
				fusionModel: getHydraFusionModel(e.data.fusion?.syntheticModel ?? (this._fusionPhaseToolCallId(e.agentId, e.data.fusion) !== undefined || (parentToolCallId && this._fusionPhases.has(parentToolCallId)) ? this._fusionProgress.syntheticModel : undefined)),
				fusionSourceModel: getHydraFusionModel(e.data.fusion?.syntheticModel) ? e.data.fusion?.sourceModel || undefined : undefined,
				meta: undefined,
			});
			if (mcpServerName) {
				this._currentTurn.value?.mcpUsage?.recordToolStart(e.data.toolCallId, mcpServerName, routingProxy !== undefined);
			}
			const existingApproval = this._toolApprovalRecords.get(e.data.toolCallId);
			const approvalRecord = {
				permissionRequested: existingApproval?.permissionRequested ?? false,
				resolvedByHook: existingApproval?.resolvedByHook ?? false,
				requestSandboxBypass: existingApproval?.requestSandboxBypass ?? false,
				resultKind: existingApproval?.resultKind,
				decisionSource: existingApproval?.decisionSource,
				toolName: e.data.toolName,
				mcpServerName,
				reported: existingApproval?.reported ?? false,
			};
			this._toolApprovalRecords.set(e.data.toolCallId, approvalRecord);
			if (approvalRecord.resultKind !== undefined) {
				this._reportToolApproval(e.data.toolCallId, e.data.toolName, e.data.mcpServerName);
			}
			if (isShellTool(e.data.toolName)) {
				this._nonPtyShellTerminals.track(e.data.toolCallId, displayName);
			}
			if (isTaskCompleteTool(e.data.toolName)) {
				this._beginToolCallRound(parentToolCallId);
				return;
			}

			if (!streamed?.started) {
				this._beginToolCallRound(parentToolCallId);
			}

			const meta = this._createToolCallMeta(e.data.toolName, parameters);
			if (!isClientTool && !mcpServerName && !e.data.mcpToolName) {
				meta['vscode.toolInputContract'] = getToolSummaryInputContract(e.data.toolName);
			}
			if (mcpServerName) {
				meta.mcpServerName = mcpServerName;
				if (mcpServerDisplayName) {
					meta['vscode.mcpServerDisplayName'] = mcpServerDisplayName;
				}
			}
			if (e.data.mcpToolName) {
				meta.mcpToolName = e.data.mcpToolName;
			}
			const resourceUri = getCopilotSdkToolResourceUri(e.data.toolDescription);
			this._setToolCallUiMeta(meta, resourceUri, mcpServerName);

			// Stash the start-time meta on the tracked tool call so the
			// `tool.execution_complete` emission below can merge any
			// additional namespaces (e.g. `ui`) on top without dropping
			// what we already published at start time.
			const tracked = this._activeToolCalls.get(e.data.toolCallId);
			if (tracked) {
				tracked.meta = meta;
			}

			if (!streamed?.started) {
				this._emitAction({
					type: ActionType.ChatToolCallStart,
					turnId: this._turnId,
					toolCallId: e.data.toolCallId,
					toolName: e.data.toolName,
					displayName,
					intention,
					contributor,
					_meta: toToolCallMeta(meta),
				}, parentToolCallId);
			}

			// Failed replacements and calls without a matching client must settle without client execution.
			if (replacementFailure !== undefined || (isClientTool && !contributor)) {
				this._logService.warn(replacementFailure
					? `[Copilot:${sessionId}] Failing held client tool '${e.data.toolName}': ${replacementFailure}`
					: `[Copilot:${sessionId}] Client tool '${e.data.toolName}' started with no connected client matching its advertised definition; failing it immediately.`);
				this._reportToolApprovalIfNoPermission(e.data.toolCallId);
				this._toolApprovalRecords.delete(e.data.toolCallId);
				this._activeToolCalls.delete(e.data.toolCallId);
				this._emitAction({
					type: ActionType.ChatToolCallReady,
					turnId: this._turnId,
					toolCallId: e.data.toolCallId,
					...(contributor ? { contributor } : {}),
					...(intention !== undefined ? { intention } : {}),
					invocationMessage: getInvocationMessage(e.data.toolName, displayName, parameters, path => this._resolveDisplayFilePath(path), this._resolveAgentName, this._resolveSubagentChat),
					toolInput: getToolInputString(e.data.toolName, parameters, toolArgs),
					confirmed: ToolCallConfirmationReason.NotNeeded,
					_meta: toToolCallMeta(meta),
				}, parentToolCallId);
				this._emitAction({
					type: ActionType.ChatToolCallComplete,
					turnId: this._turnId,
					toolCallId: e.data.toolCallId,
					result: {
						success: false,
						pastTenseMessage: `${displayName} failed`,
						error: { message: replacementFailure ?? `No client with the advertised tool definition was connected to run ${displayName}` },
					},
				}, parentToolCallId);
				this._pendingClientToolCalls.respondOrBuffer(e.data.toolCallId, {
					textResultForLlm: replacementFailure ?? `No client with the advertised tool definition was connected to run ${displayName}.`,
					resultType: 'failure',
					error: replacementFailure ?? 'No matching client connected',
				});
				return;
			}

			const clientToolAutoApproved = contributor?.kind === ToolCallContributorKind.Client && this._lastAppliedPermissionMode === 'allow-all';
			const definition = this._getClientToolDefinition(e.data.toolName);
			const sdkPolicy = getClientToolSdkPolicy(definition);
			const isTrustedCoordinationTool = readAgentToolOrigin(definition) !== 'mcpApp' && isAgentCoordinationTool(e.data.toolName);
			const shouldWaitForClientToolReady = contributor?.kind === ToolCallContributorKind.Client
				&& !isTrustedCoordinationTool
				&& !sdkPolicy.skipPermission && !clientToolAutoApproved;

			const ready: ChatToolCallReadyAction = {
				type: ActionType.ChatToolCallReady,
				turnId: this._turnId,
				toolCallId: e.data.toolCallId,
				...(contributor ? { contributor } : {}),
				...(intention !== undefined ? { intention } : {}),
				invocationMessage: getInvocationMessage(e.data.toolName, displayName, parameters, path => this._resolveDisplayFilePath(path), this._resolveAgentName, this._resolveSubagentChat),
				toolInput: getToolInputString(e.data.toolName, parameters, toolArgs),
				confirmed: ToolCallConfirmationReason.NotNeeded,
				_meta: toToolCallMeta(clientToolAutoApproved ? { ...meta, autoApproveBySetting: true } : meta),
			};
			if (shouldWaitForClientToolReady) {
				this._holdClientToolReady(e.data.toolCallId, ready, parentToolCallId);
				return;
			}
			const pendingPermission = this._pendingPermissions.getMetadata(e.data.toolCallId);
			// Native image tool start precedes its permission request, not image generation.
			if (tracked && e.data.toolName === CopilotToolName.ImageGeneration && !isClientTool && !mcpServerName) {
				tracked.pendingImageReady = ready;
			} else if (pendingPermission?.confirmationPublished) {
				this._logService.trace(`[Copilot:${sessionId}] Holding the ready of a tool that started while its permission confirmation is pending: ${e.data.toolCallId}`);
				pendingPermission.heldToolReady = confirmed => this._emitAction({ ...ready, confirmed }, parentToolCallId);
			} else {
				this._emitAction(ready, parentToolCallId);
			}

			if (mcpServerName) {
				this._attachActiveMcpToolCallsToPendingAuthentication(mcpServerName);
			}
		};
		this._surfaceProvisionalFusionToolStart = handleToolStart;
		store.add(wrapper.onToolStart(e => {
			if (this._surfacedProvisionalFusionToolCallIds.has(e.data.toolCallId)) {
				// The committed re-emission of a tool call already shown from its provisional phase.
				this._logService.trace(`[Copilot:${sessionId}] Ignoring committed Fusion tool start already surfaced: ${e.data.toolCallId}`);
				return;
			}
			handleToolStart(e);
		}));

		const handleToolComplete = (e: SessionEventPayload<'tool.execution_complete'>): void => {
			const deniedByHook = this._hookToolDenials.takeDenial(e.data.toolCallId, e.data);
			const blockedPlaywright = this._sandbox.playwright.takeCompleted(e.data.toolCallId);
			this._approvedDuplicablePermissionSignatures.delete(e.data.toolCallId);
			this._clientToolReadyWaits.delete(e.data.toolCallId);
			const held = this._pendingClientToolReplacement?.calls.get(e.data.toolCallId);
			if (held) {
				if (!held.completed && this._isHeldClientToolCallCurrent(held)) {
					held.start?.(e.data.error?.message ?? localize('copilot.clientToolReplacementEnded', "Tool call ended before client tool configuration replacement completed."));
				}
				held.completed = true;
				held.start = undefined;
				held.progress = undefined;
				held.ready.complete(false);
				return;
			}
			const tracked = this._activeToolCalls.get(e.data.toolCallId);
			if (!tracked) {
				this._unroutableSubagentToolCallIds.delete(e.data.toolCallId);
				return;
			}
			const parentToolCallId = tracked.parentToolCallId ?? this._parentToolCallIdForSubagentEvent(e);
			if (!parentToolCallId && e.agentId) {
				this._logService.warn(`[Copilot:${this.sessionId}] Dropping tool.execution_complete for unknown subagent agentId=${e.agentId}`);
				return;
			}
			if (e.data.success && tracked.contributor === undefined) {
				const telemetrySession = parentToolCallId
					? URI.parse(buildSubagentSessionUri(this._storageUri.toString(), parentToolCallId))
					: this.resourceUri;
				reportCopilotTodoStoreOperation(this._telemetryService, telemetrySession, e.data.toolCallId, tracked.toolName, tracked.parameters, this._currentTurn.value?.clientContext, parentToolCallId && this._fusionPhases.has(parentToolCallId) ? 'fusionPhase' : undefined);
			}
			this._logService.info(`[Copilot:${sessionId}] Tool completed: ${e.data.toolCallId}`);
			this._reportToolApprovalIfNoPermission(e.data.toolCallId);
			this._activeToolCalls.delete(e.data.toolCallId);
			this._toolApprovalRecords.delete(e.data.toolCallId);
			const command = isString(tracked.parameters?.command) ? tracked.parameters.command : undefined;
			const filePaths = isEditTool(tracked.toolName, command) ? this._getEditFilePaths(tracked.parameters) : [];
			const turn = this._currentTurn.value;
			const turnId = tracked.turnId;
			const isSubagent = parentToolCallId !== undefined && !this._fusionPhases.has(parentToolCallId);
			const editTurnId = isSubagent ? tracked.subagentEditTurnId : turnId;
			const editClientContext = !isSubagent || turn?.id === editTurnId ? turn?.clientContext : undefined;
			if (e.data.success && tracked.toolName === CopilotToolName.Task) {
				const invocationTurnId = isSubagent ? this._subagents.getInvocationTurnId(parentToolCallId) : turnId;
				this._subagents.recordInvocationTurn(e.data.toolCallId, invocationTurnId);
			}
			const chatUri = parentToolCallId ? this._subagentChatUri(parentToolCallId) : this._chatChannelUri.toString();
			const modelId = tracked.fusionSourceModel ?? (isSubagent ? tracked.subagentModel : this._lastSeenModelId);
			if (isSubagent && editTurnId === undefined && filePaths.length > 0) {
				this._logService.trace(`[Copilot:${sessionId}] Storing edit without root turn attribution for subagent tool ${e.data.toolCallId}`);
			}
			const fileEdits = filePaths.map(filePath => this._editTracker.takeCompletedEdit(editTurnId ?? '', e.data.toolCallId, filePath, tracked.toolName, tracked.parameters, modelId, parentToolCallId !== undefined, editClientContext, chatUri, tracked.autoTier, tracked.fusionModel, tracked.copilotTrackingId)
				.catch(err => {
					this._logService.warn(`[Copilot:${sessionId}] Failed to take completed edit`, err);
					return undefined;
				}));
			if (tracked.mcpServerName === COMPUTER_USE_PLUGIN_NAME && this._isBuiltinComputerUseServer()) {
				this._computerUseSetup?.()?.onToolCallCompleted(this._computerUseSetupChat, e.data.success);
			}
			if (!parentToolCallId && !e.agentId && (tracked.turnId !== this._turnId || this._shouldDropLateRootTurnEvent('tool.execution_complete', true))) {
				return;
			}
			turn?.mcpUsage?.recordToolComplete(e.data.toolCallId, { success: e.data.success, error: e.data.error, pastTenseMessage: '' });
			const displayName = tracked.displayName;
			const toolOutput = e.data.error?.message ?? e.data.result?.content;
			const rawCompletion: typeof e.data & { toolUsage?: unknown } = e.data;
			const imageGeneration = tracked.toolName === CopilotToolName.ImageGeneration ? getSdkImageGenerationMetadata(e.data.result, rawCompletion.toolUsage) : undefined;
			if (imageGeneration) {
				tracked.meta = { ...tracked.meta, [imageGenerationToolMetaKey]: imageGeneration };
			}
			if (tracked.toolName === CopilotToolName.ImageGeneration) {
				tracked.meta = { ...tracked.meta, 'vscode.toolCallDurationMs': getToolCallDurationMs(tracked.startedAt, e.timestamp) };
			}
			const viewedResourceType = e.data.success && tracked.meta?.['vscode.toolInputContract'] ? getViewedResourceType(tracked.toolName, e.data.toolTelemetry) : undefined;
			if (viewedResourceType) {
				tracked.meta = { ...tracked.meta, 'vscode.viewedResourceType': viewedResourceType };
			}
			if (deniedByHook) {
				tracked.meta = { ...tracked.meta, 'vscode.deniedByHook': deniedByHook };
			}
			this._emitPendingImageReady(tracked);

			if (isTaskCompleteTool(tracked.toolName)) {
				if (!e.data.success) {
					// A failed call completed nothing, and the runtime doesn't review it.
					return;
				}
				const provisional = isProvisionalFusionConversationEvent(e);
				if (!e.agentId && !provisional && (!parentToolCallId || e.data.fusion)) {
					// The runtime reports its review of a root call, including one a Fusion phase committed, in the `session.task_complete` right after this completion.
					this._pendingTaskCompletion = { turnId: this._turnId, parameters: tracked.parameters, toolOutput };
					return;
				}
				const phaseToolCallId = provisional ? this._fusionPhaseToolCallId(e.agentId, e.data.fusion) : undefined;
				if (phaseToolCallId !== undefined) {
					// Reported in the main chat, with the runtime's review, if the phase commits.
					this._provisionalFusionTaskCompletions.set(e.data.toolCallId, { parameters: tracked.parameters, toolOutput });
				}
				const summary = phaseToolCallId !== undefined
					? getPhaseTaskCompleteMarkdown(tracked.parameters, toolOutput)
					: getTaskCompleteMarkdown(tracked.parameters, toolOutput);
				if (summary) {
					const phaseChatToolCallId = phaseToolCallId !== undefined ? this._fusionPhaseContentParentToolCallId(phaseToolCallId) : undefined;
					if (phaseToolCallId === undefined || phaseChatToolCallId !== undefined) {
						this._emitAction({
							type: ActionType.ChatResponsePart,
							turnId: this._turnId,
							part: { kind: ResponsePartKind.Markdown, id: generateUuid(), content: summary },
						}, phaseChatToolCallId);
					}
				}
				return;
			}

			const content: ToolResultContent[] = [...tracked.content];
			const displayOutput = e.data.error?.message ?? getSdkToolResultText(e.data.result);
			if (displayOutput !== undefined) {
				content.push({ type: ToolResultContentType.Text, text: displayOutput });
			}

			// Attach the pty terminal reference for shell tools before folding in
			// SDK result content, so a `shell_exit` lands its completion data on
			// the terminal block (skip if any terminal block was already added
			// while the tool was running).
			const isShellCommandTool = isShellTool(tracked.toolName);
			if (isShellHelperTool(tracked.toolName)) {
				this._nonPtyShellTerminals.completeBackgroundShellFromHelperResult(toolOutput);
			}
			const ptyTerminalUri = isShellCommandTool ? this._shellManager?.getTerminalUriForToolCall(e.data.toolCallId) : undefined;
			let retireNonPtyShellTracking = !!ptyTerminalUri;
			if (ptyTerminalUri && !content.some(c => c.type === ToolResultContentType.Terminal)) {
				content.push({
					type: ToolResultContentType.Terminal,
					resource: ptyTerminalUri,
					title: tracked.displayName,
				});
			}

			const resultContent = getSdkToolResultContent(tracked.toolName, e.data.result);
			const hasResources = resultContent?.contents?.some(block => block.type === 'resource' || block.type === 'resource_link');
			const mcpChannel = tracked.mcpServerName ? buildMcpChannel(this._chatChannelUri, tracked.mcpServerName, COPILOT_CLI_AGENT_PROVIDER_ID) : undefined;
			const shellExit = appendSdkToolResultContent(
				content,
				hasResources ? resultContent?.contents?.filter(block => block.type === 'shell_exit') : resultContent?.contents,
				isShellCommandTool ? {
					storage: this._storageUri,
					session: this._ownerSessionUri,
					chat: this._chatChannelUri,
					toolCallId: e.data.toolCallId,
					title: tracked.displayName,
				} : undefined,
				hasResources ? undefined : resultContent?.binaryResultsForLlm,
				undefined,
				{ mcpChannel },
			);
			let nonPtyCompletion: INonPtyShellToolCompletion | undefined;
			if (isShellCommandTool && !ptyTerminalUri) {
				nonPtyCompletion = this._nonPtyShellTerminals.completeToolCall(e.data.toolCallId, toolOutput, shellExit);
				if (nonPtyCompletion?.backgroundShellId !== undefined) {
					if (nonPtyCompletion.detached) {
						this._readDetachedShellOutput(e.data.toolCallId, nonPtyCompletion.backgroundShellId);
					}
					// Republish background work so the shell's entry points at this call's live terminal.
					this._refreshBackgroundTasks();
				}
				if (nonPtyCompletion) {
					retireNonPtyShellTracking = nonPtyCompletion.shouldRetire;
					const terminalIndex = content.findIndex(c => c.type === ToolResultContentType.Terminal);
					if (terminalIndex === -1) {
						content.push({
							type: ToolResultContentType.Terminal,
							resource: nonPtyCompletion.uri,
							title: tracked.displayName,
							isPty: false,
							...(nonPtyCompletion.result ? { result: nonPtyCompletion.result } : {}),
						});
					} else if (nonPtyCompletion.result) {
						const terminalBlock = content[terminalIndex] as ToolResultTerminalContent;
						content[terminalIndex] = { ...terminalBlock, resource: nonPtyCompletion.uri, result: nonPtyCompletion.result };
					}
				}
			}

			const abortToken = this._abortToken;
			// A steering handoff can move the tool to the next turn while its completion persists.
			const publishingTurnId = () => this._unpublishedToolCompletions.get(e.data.toolCallId)?.toolCall.turnId ?? turnId;
			const isCurrent = () => !this._store.isDisposed && !abortToken.isCancellationRequested && (isSubagent || this._currentTurn.value === turn || (this._currentTurn.value !== undefined && this._currentTurn.value.id === publishingTurnId()));
			let terminalOutputStored = false;
			let completionPublished = false;
			let publication: Promise<boolean> | undefined;
			const complete = (authoritativeOutput?: string) => {
				const result: ToolCallResult = {
					success: e.data.success,
					pastTenseMessage: getPastTenseMessage(tracked.toolName, displayName, tracked.parameters, e.data.success, e.data.success ? toolOutput : undefined, path => this._resolveDisplayFilePath(path), this._resolveAgentName, tracked.meta?.[imageGenerationToolMetaKey], this._resolveSubagentChat),
					content: content.length > 0 ? content : undefined,
					structuredContent: e.data.result?.structuredContent as Record<string, unknown> | undefined,
					resultMetadata: getSdkMcpResultMeta(e.data.result),
					error: getSdkToolCallError(e.data),
				};
				if (nonPtyCompletion?.shouldRetire) {
					this._nonPtyShellTerminals.finalizeToolCall(e.data.toolCallId, nonPtyCompletion.result?.exitCode, authoritativeOutput);
				}
				if (blockedPlaywright && tracked.contributor?.kind === ToolCallContributorKind.Client) {
					// Client ownership was established at start, so any ready transition would
					// enqueue client execution. Explain the block on the streaming row instead;
					// the turn end settles it.
					this._emitAction({
						type: ActionType.ChatToolCallDelta,
						turnId: publishingTurnId(),
						toolCallId: e.data.toolCallId,
						invocationMessage: this._sandbox.playwright.blockedResult.textResultForLlm,
					}, parentToolCallId);
				}
				this._emitAction({
					type: ActionType.ChatToolCallComplete,
					turnId: publishingTurnId(),
					toolCallId: e.data.toolCallId,
					result,
					_meta: tracked.meta ? toToolCallMeta(tracked.meta) : undefined,
				}, parentToolCallId);
				const onPublished = (published: boolean) => {
					completionPublished = published;
					if (published && retireNonPtyShellTracking) {
						// Preserve the result in chat state before removing its live output resource.
						this._nonPtyShellTerminals.retire(e.data.toolCallId);
					}
				};
				return publication ? publication.then(onPublished) : onPublished(true);
			};
			const outputFilePath = isShellCommandTool && !ptyTerminalUri ? shellExit?.outputFilePath : undefined;
			if (filePaths.length === 0 && !outputFilePath && !hasResources) {
				complete();
				return;
			}
			const outputDatabase = outputFilePath || hasResources ? this._sessionDataService.openDatabase(this._storageUri) : undefined;
			const deferred = isSubagent ? new DeferredPromise<AgentSignal | undefined>() : undefined;
			if (parentToolCallId && deferred) {
				this._pendingSubagentToolCompletions.set(e.data.toolCallId, deferred);
				publication = this._subagentProgressSequencer.queue(parentToolCallId, async () => {
					const signal = await raceCancellation(deferred.p, abortToken);
					if (!signal || this._store.isDisposed || abortToken.isCancellationRequested) {
						return false;
					}
					this._onDidSessionProgress.fire(signal);
					return true;
				});
			}
			const releaseHandoff = () => {
				if (this._unpublishedToolCompletions.get(e.data.toolCallId)?.completion === completion) {
					this._unpublishedToolCompletions.delete(e.data.toolCallId);
				}
			};
			const completion = (async () => {
				// The turn's existing completion tracking makes session.idle wait for these writes.
				if (hasResources && resultContent?.contents && outputDatabase) {
					const embedded = await persistSdkToolResultResources(resultContent.contents, this._storageUri.toString(), turnId, e.data.toolCallId, outputDatabase.object, this._logService);
					appendSdkToolResultContent(content, resultContent.contents.filter(block => block.type !== 'shell_exit'), undefined, resultContent.binaryResultsForLlm, undefined, { embedded, mcpChannel });
				}
				let authoritativeOutput: string | undefined;
				if (outputFilePath && outputDatabase) {
					try {
						const output = await this._fileService.readFile(URI.file(outputFilePath), { limits: { size: MAX_TERMINAL_OUTPUT_BYTES } }, abortToken);
						if (isCurrent()) {
							await outputDatabase.object.storeTerminalOutput(turnId, e.data.toolCallId, output.value.buffer);
							terminalOutputStored = true;
							if (isCurrent()) {
								authoritativeOutput = output.value.toString();
							}
						}
					} catch (error) {
						this._logService.warn(`[Copilot:${sessionId}] Failed to persist shell output for ${e.data.toolCallId}`, error);
					}
				}
				for (const fileEdit of await Promise.all(fileEdits)) {
					if (fileEdit) {
						content.push(fileEdit);
					}
				}
				if (isCurrent()) {
					const published = complete(authoritativeOutput);
					// The row is now complete, so a later steering handoff must not show it running again.
					releaseHandoff();
					await published;
				}
			})().catch(err => this._logService.error(`[Copilot:${sessionId}] Failed to complete tool call`, err)).finally(async () => {
				try {
					if (terminalOutputStored && !completionPublished && outputDatabase) {
						try {
							await outputDatabase.object.deleteTerminalOutput(e.data.toolCallId);
						} catch (error) {
							this._logService.warn(`[Copilot:${sessionId}] Failed to clean up unpublished shell output for ${e.data.toolCallId}`, error);
						}
					}
				} finally {
					outputDatabase?.dispose();
				}
				if (nonPtyCompletion?.shouldRetire) {
					this._nonPtyShellTerminals.finalizeToolCall(e.data.toolCallId, nonPtyCompletion.result?.exitCode);
				}
				if (retireNonPtyShellTracking) {
					this._nonPtyShellTerminals.retire(e.data.toolCallId);
				}
			}).finally(() => {
				releaseHandoff();
				if (deferred && !deferred.isSettled) {
					deferred.complete(undefined);
				}
				if (this._pendingSubagentToolCompletions.get(e.data.toolCallId) === deferred) {
					this._pendingSubagentToolCompletions.delete(e.data.toolCallId);
				}
			});
			this._unpublishedToolCompletions.set(e.data.toolCallId, { toolCall: tracked, completion });
			if (outputFilePath || hasResources) {
				this._pendingOutputCaptures.add(completion);
				void completion.finally(() => this._pendingOutputCaptures.delete(completion));
			}
			turn?.trackToolCompletion(completion);
		};
		store.add(wrapper.onToolComplete(e => {
			// Billing survives cancellation; capture ownership before display cleanup removes the tool.
			handleMeteredToolUsage(e);
			if (this._surfacedProvisionalFusionToolCallIds.delete(e.data.toolCallId) && !this._activeToolCalls.has(e.data.toolCallId)) {
				this._logService.trace(`[Copilot:${sessionId}] Ignoring committed Fusion tool completion already surfaced: ${e.data.toolCallId}`);
				const completion = this._provisionalFusionTaskCompletions.get(e.data.toolCallId);
				this._provisionalFusionTaskCompletions.delete(e.data.toolCallId);
				if (completion && !this._shouldDropEarlierFusionEvent(e) && !this._shouldDropLateRootTurnEvent('tool.execution_complete', true)) {
					// The committed phase's review follows in `session.task_complete`.
					this._pendingTaskCompletion = { ...completion, turnId: this._turnId };
				}
				return;
			}
			handleToolComplete(e);
		}));

		/**
		 * Streams a staged phase's model output where that phase's complete message would show:
		 * a phase with a chat streams there, and an inline phase streams only its reasoning,
		 * as its answer waits for the commit. A response can't take back text the runtime later discards.
		 */
		const streamFusionPhaseOutput = (e: CopilotProvisionalFusionStreamEvent): void => {
			// A review phase shows its critique when it completes.
			if (!e.data.deltaContent || e.data.fusion?.conversationScope === 'review') {
				return;
			}
			const phaseToolCallId = this._fusionPhaseToolCallId(undefined, e.data.fusion);
			if (phaseToolCallId === undefined) {
				return;
			}
			const isInlinePhase = this._fusionPhases.get(phaseToolCallId)?.presentation === 'inline';
			if (e.type === 'assistant.message_delta' && isInlinePhase) {
				return;
			}
			const streamed = this._streamedFusionPhaseOutput.get(phaseToolCallId) ?? { text: '', reasoning: '', hasReasoning: false };
			this._streamedFusionPhaseOutput.set(phaseToolCallId, streamed);
			const contentParentToolCallId = isInlinePhase ? undefined : this._fusionPhaseContentParentToolCallId(phaseToolCallId);
			if (e.type === 'assistant.reasoning_delta') {
				streamed.reasoning += e.data.deltaContent;
				streamed.hasReasoning = true;
				this._emitReasoningDelta(e.data.deltaContent, contentParentToolCallId);
			} else {
				streamed.text += e.data.deltaContent;
				this._emitMarkdownDelta(e.data.deltaContent, contentParentToolCallId);
			}
		};
		/**
		 * Whether this chunk's text and reasoning already streamed, matched against what its phase streamed and no earlier
		 * chunk claimed, so a chunk that arrives only whole still shows, even when it repeats earlier output.
		 * Streamed reasoning is not shown again, here or in the committed copy.
		 */
		const takeStreamedFusionPhaseOutput = (e: SessionEventPayload<'assistant.message'>, phaseToolCallId: string): { readonly text: boolean; readonly reasoning: boolean; readonly streamedReasoning: boolean } => {
			const streamed = this._streamedFusionPhaseOutput.get(phaseToolCallId);
			const claim = (whole: string | undefined, stream: 'text' | 'reasoning'): boolean => {
				const text = whole?.trim();
				const index = text && streamed ? streamed[stream].indexOf(text) : -1;
				if (!text || !streamed || index < 0) {
					return false;
				}
				streamed[stream] = streamed[stream].slice(index + text.length);
				return true;
			};
			const result = { text: claim(e.data.content, 'text'), reasoning: claim(e.data.reasoningText, 'reasoning'), streamedReasoning: !!streamed?.hasReasoning };
			if (result.reasoning && e.data.reasoningText) {
				this._shownFusionReasoning.add(JSON.stringify([e.data.messageId, e.data.reasoningText]));
			}
			if (isLastAssistantMessageChunk(e)) {
				this._streamedFusionPhaseOutput.delete(phaseToolCallId);
			}
			return result;
		};

		store.add(wrapper.onProvisionalFusionEvent(e => {
			if (e.type === 'tool.execution_complete') {
				handleMeteredToolUsage(e);
			} else if (e.type === 'tool.execution_start' ? this._shouldDropEarlierFusionToolStart(e) : this._shouldDropEarlierFusionEvent(e)) {
				return;
			}
			if (e.type === 'assistant.message_delta' || e.type === 'assistant.reasoning_delta') {
				streamFusionPhaseOutput(e);
				return;
			}
			if (e.type === 'assistant.message') {
				// Review phases show their critique when they complete. Everything else a phase says belongs to its chat; only the committed answer becomes the response.
				if (e.agentId || e.data.fusion?.conversationScope === 'review') {
					return;
				}
				const phaseToolCallId = this._fusionPhaseToolCallId(undefined, e.data.fusion);
				if (phaseToolCallId === undefined) {
					return;
				}
				const streamed = takeStreamedFusionPhaseOutput(e, phaseToolCallId);
				if (this._fusionPhases.get(phaseToolCallId)?.presentation === 'inline') {
					const call = this._provisionalInlineFusionMessageChunks.accept(e, phaseToolCallId);
					if (call?.messages.some(chunk => chunk.data.toolRequests?.some(request => !isTaskCompleteTool(request.name)))) {
						for (const chunk of call.messages) {
							this._shownProvisionalFusionMessageIds.add(chunk.data.messageId);
							renderMessage(chunk, undefined, isLastAssistantMessageChunk(chunk), true);
						}
					} else if (call) {
						// The answer waits for the commit, but its reasoning shows the phase is making progress.
						for (const chunk of call.messages) {
							renderFusionReasoning(chunk, undefined);
						}
					}
					if (streamed.streamedReasoning && isLastAssistantMessageChunk(e)) {
						// No answer follows the streamed reasoning until the commit, so its thinking time ends with this model call.
						this._reasoningTiming.finish(undefined);
					}
					return;
				}
				this._shownProvisionalFusionMessageIds.add(e.data.messageId);
				renderMessage(e, this._fusionPhaseContentParentToolCallId(phaseToolCallId), isLastAssistantMessageChunk(e), true, streamed.text);
				return;
			}
			if (e.type === 'tool.execution_start') {
				if (this._surfacedProvisionalFusionToolCallIds.has(e.data.toolCallId)) {
					return;
				}
				this._provisionalFusionToolStarts.set(e.data.toolCallId, e);
				// `assistant.tool_call_delta` carries no Fusion attribution, so a
				// provisional tool that streamed its input already has a visible row.
				// Otherwise it is shown live only when its phase chat can hold it.
				if (this._streamingToolCalls.get(e.data.toolCallId)?.started || this._fusionPhaseToolCallId(e.agentId, e.data.fusion) !== undefined) {
					this._surfaceProvisionalFusionToolCall(e.data.toolCallId);
				}
				return;
			}
			this._provisionalFusionToolStarts.delete(e.data.toolCallId);
			if (this._surfacedProvisionalFusionToolCallIds.has(e.data.toolCallId)) {
				// Keep the id so the committed re-emission is still recognized as a duplicate.
				handleToolComplete(e);
			}
		}));

		store.add(wrapper.onIdle(async e => {
			this._logService.info(`[Copilot:${sessionId}] Session idle`);
			if (!e.agentId) {
				this._pendingTaskCompletion = undefined;
			}
			const idleFromFailedExecution = !e.agentId && !e.data.aborted && this._failedExecutionIdlePending;
			if (!e.agentId) {
				this._failedExecutionIdlePending = false;
			}
			const abortingTurn = this._abortingTurn;
			this._abortingTurn = undefined;
			if (e.data.aborted) {
				if (!e.agentId) {
					this._cancelFusionEvents(abortingTurn?.id);
				}
				this._resetAbortToken();
			}
			if (!e.agentId) {
				if (e.data.aborted) {
					this._forgetFusionPhaseChats();
				} else {
					this._completeFusionPhaseChats();
				}
			}
			this._clearActivity();
			const turn = this._currentTurn.value;
			if (!turn) {
				return;
			}
			// An abort drives the loop to idle. That terminal idle must never
			// complete a turn:
			//  - if `turn` is the aborted (running) turn, the client-dispatched
			//    `ChatTurnCancelled` finalizes the protocol turn; drop our handle
			//    so a later idle can't complete it.
			//  - if `turn` is the pending failed-turn continuation being aborted,
			//    drop it before the provider starts.
			//  - any other pending turn is a queued message started after the
			//    abort; leave it open for its own non-abort idle.
			if (e.data.aborted && (!abortingTurn || turn === abortingTurn)) {
				if (!e.agentId) {
					this._setManagedPluginActivity(undefined);
				}
				this._cancelActiveRepoInfoTelemetry();
				if (turn.isRunning || turn === this._resumingTurnAwaitingProviderStart) {
					this._logService.trace(`[Copilot:${sessionId}] Idle from abort; tearing down cancelled turn ${turn.id}`);
					if (turn.isRunning) {
						turn.mcpUsage?.complete('cancelled');
						this._reportToolCallDetails(turn, 'cancelled');
					}
					this._dropLateRootTurnEvents = true;
					turn.markAborted();
					this._clearActiveTurn();
				} else {
					this._logService.trace(`[Copilot:${sessionId}] Idle from abort; leaving ${turn.state} turn ${turn.id} open`);
				}
				return;
			}
			if (e.data.aborted && !turn.isRunning) {
				this._logService.trace(`[Copilot:${sessionId}] Idle from abort; leaving ${turn.state} replacement turn ${turn.id} open`);
				return;
			}
			if (e.data.aborted) {
				this._logService.trace(`[Copilot:${sessionId}] Idle from abort reached running replacement turn ${turn.id}; completing replacement`);
			}
			if (turn === this._resumingTurnAwaitingProviderStart && !turn.providerTurnStarted) {
				this._logService.trace(`[Copilot:${sessionId}] Ignoring idle from the failed execution while resumed turn ${turn.id} awaits provider start`);
				return;
			}
			if (idleFromFailedExecution) {
				this._logService.trace(`[Copilot:${sessionId}] Ignoring idle from the preceding failed execution for turn ${turn.id}`);
				return;
			}
			// Only a `running` turn is completed by a normal idle. A `pending`
			// turn here means the SDK went idle before emitting any event for it
			// (a degenerate no-op send); complete it defensively so the session
			// does not hang.
			if (turn.hasPendingToolCompletions) {
				const abortToken = this._abortToken;
				await turn.drainToolCompletions();
				if (this._store.isDisposed || abortToken.isCancellationRequested || this._currentTurn.value !== turn) {
					return;
				}
			}
			// A block can arrive with its idle before the send it belongs to returns; let the send show it before the turn ends.
			if (this._earlyPromptBlock && turn.sentMessageId === undefined && !turn.hasUserMessage) {
				const abortToken = this._abortToken;
				await turn.sendReturned.p;
				if (this._store.isDisposed || abortToken.isCancellationRequested || this._currentTurn.value !== turn) {
					return;
				}
			}
			this._completeActiveRepoInfoTelemetry();
			const steeredFromTurnContext = this.turnInteractionCorrelation.getSteeringContext(turn.id);
			// Fusion can commit a phase whose model call was blocked on its static context, ending the turn without a
			// `session.error` or an answer; report the block rather than a silent, empty completion.
			if (!e.agentId && this._currentTurn.value?.staticContextBlocked) {
				this._logService.info(`[Copilot:${sessionId}] Turn ${turn.id} ended without an answer after a static-context block; failing it`);
				this.failActiveTurn(createStaticContextBlockedError());
			} else {
				this._completeActiveTurn();
			}
			if (!e.agentId && !e.data.aborted) {
				const steering = [...this._pendingSteeringFlips.values()].find(pending => pending.sdkSend && !pending.promotedTurnId && !pending.withdrawing);
				if (steering) {
					steering.steeredFromTurnContext = steeredFromTurnContext;
					this._logService.info(`[Copilot:${sessionId}] Steering message was sent after the turn ended; starting it as its own turn: id=${steering.pendingMessage.id}`);
					this._beginSteeringTurn(steering);
				}
			}
		}));

		// The SDK emits a `skill` tool call (which we hide) and a richer
		// `skill.invoked` event with the resolved skill origin. Synthesize a
		// tool-start/complete pair from the latter so the UI can render a
		// readable resource link, matching the `view`-tool display style.
		store.add(wrapper.onSkillInvoked(e => {
			this._logService.info(`[Copilot:${sessionId}] Skill invoked: ${e.data.name} (${e.data.path})`);
			this._resumeSubagentForEvent(e);
			if (this._shouldDropUnmappedSubagentEvent(e, 'skill.invoked')) {
				return;
			}
			this._reportSkillInvoked(e);
			// Restricted `skillContentRead`: which skill file was loaded. Main-agent only, like the other restricted events.
			if (!e.agentId) {
				void this._telemetryReporter.skillContentRead({
					clientType: this._currentTurn.value?.clientType ?? AgentHostClientType.Unknown,
					name: e.data.name,
					path: e.data.path,
					content: e.data.content,
					source: e.data.source,
					pluginName: e.data.pluginName,
					pluginVersion: e.data.pluginVersion,
				}).catch(err => this._logService.trace(`[Copilot:${this.sessionId}] Telemetry emission failed: ${getErrorMessage(err)}`));
			}
			const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			const synth = synthesizeSkillToolCall(e.data, e.id, (name, origin) => this._mcpCustomizations.skillForInvocation(name, origin));
			this._emitAction({
				type: ActionType.ChatToolCallStart,
				turnId: this._turnId,
				toolCallId: synth.toolCallId,
				toolName: synth.toolName,
				displayName: synth.displayName,
			}, parentToolCallId);
			this._emitAction({
				type: ActionType.ChatToolCallReady,
				turnId: this._turnId,
				toolCallId: synth.toolCallId,
				invocationMessage: synth.invocationMessage,
				toolInput: synth.toolInput,
				confirmed: ToolCallConfirmationReason.NotNeeded,
			}, parentToolCallId);
			this._emitAction({
				type: ActionType.ChatToolCallComplete,
				turnId: this._turnId,
				toolCallId: synth.toolCallId,
				result: {
					success: true,
					pastTenseMessage: synth.pastTenseMessage,
				},
			}, parentToolCallId);
		}));

		store.add(wrapper.onSubagentStarted(e => {
			if (this._dropLateRootTurnEvents) {
				this._logService.error(`[Copilot:${sessionId}] subagent.started emitted after cancellation; dropping`);
				return;
			}
			const tracked = this._activeToolCalls.get(e.data.toolCallId);
			const parentToolCallId = tracked?.parentToolCallId;
			if (tracked && (!parentToolCallId || this._fusionPhases.has(parentToolCallId))) {
				this._subagents.recordInvocationTurn(e.data.toolCallId, tracked.turnId);
			}
			const taskPrompt = typeof tracked?.parameters?.prompt === 'string' ? tracked.parameters.prompt : undefined;
			this._subagents.start({
				toolCallId: e.data.toolCallId,
				agentId: e.agentId,
				displayName: subagentChatTitle(tracked?.meta?.subagentDescription, e.data.agentDisplayName),
				taskPrompt,
				parentToolCallId: parentToolCallId && !this._fusionPhases.has(parentToolCallId) ? parentToolCallId : undefined,
				rootTurn: this._currentTurn.value,
			});
			if (e.agentId) {
				this._subagentTaskCompletionSchedulers.deleteAndDispose(e.agentId);
			}
			this._logService.info(`[Copilot:${sessionId}] Subagent started: toolCallId=${e.data.toolCallId}, agent=${e.data.agentName}`);
			this._emitProgress({
				kind: 'subagent_started',
				chat: this._chatChannelUri,
				toolCallId: e.data.toolCallId,
				agentName: e.data.agentName,
				agentDisplayName: e.data.agentDisplayName,
				agentDescription: e.data.agentDescription,
				taskModelSource: readSubagentTaskModelSource(e.data),
				// Use the spawning Task tool's short description as the subagent chat title.
				taskDescription: tracked?.meta?.subagentDescription,
				// Seed the subagent chat with the spawning tool's full delegated prompt.
				taskPrompt,
				// Preserve the immediate parent tool-call edge so discovery content routes to the right ancestor chat.
				parentToolCallId: tracked?.parentToolCallId,
			});
			this._updateSubagentModel(e.data.toolCallId, e.data.model);
		}));

		store.add(wrapper.onSubagentCompleted(e => {
			this._scheduleSubagentLifecycleCompletion(e.agentId, e.data.toolCallId, e.data.cancelled ? { kind: 'cancelled', durationMs: e.data.durationMs } : undefined);
		}));

		store.add(wrapper.onSubagentFailed(e => {
			this._scheduleSubagentLifecycleCompletion(e.agentId, e.data.toolCallId, { kind: 'failed', message: e.data.error, durationMs: e.data.durationMs });
		}));

		store.add(wrapper.onSubagentConfigured(e => {
			const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			if (!parentToolCallId) {
				this._logService.warn(`[Copilot:${sessionId}] Unable to attribute model configuration for unknown subagent agentId=${e.agentId}`);
				return;
			}
			this._updateSubagentModel(parentToolCallId, e.data.model, {
				...(e.data.reasoningEffort ? { reasoningEffort: e.data.reasoningEffort } : {}),
				...(e.data.contextTier ? { contextTier: e.data.contextTier } : {}),
			});
		}));

		store.add(wrapper.onTurnStart(e => {
			if (!e.agentId || !e.data.model) {
				return;
			}
			this._resumeSubagentForEvent(e);
			const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			if (parentToolCallId) {
				this._updateSubagentModel(parentToolCallId, e.data.model);
			}
		}));

		store.add(wrapper.onSessionError(e => {
			if (!e.agentId && this._shouldDropLateRootTurnEvent('session.error')) {
				return;
			}
			const turn = this._currentTurn.value;
			if (!e.agentId && turn && turn === this._resumingTurnAwaitingProviderStart && !turn.providerTurnStarted) {
				this._logService.trace(`[Copilot:${sessionId}] Ignoring error from the failed execution while resumed turn ${turn.id} awaits provider start`);
				return;
			}
			this._logService.error(`[Copilot:${sessionId}] Session error: ${e.data.errorType} - ${e.data.message}`);
			if (isCopilotSdkAuthRejection(e.data)) {
				// A registered model source's endpoint answers without Copilot's request IDs; its rejection says nothing about the GitHub credential.
				const model = this._requestedModel?.id;
				if (model && isModelSourceModelId(model) && !e.data.serviceRequestId && !e.data.providerCallId) {
					// Without a turn, the request's credential is unknown, so a credential delivered since is never dropped.
					this._onDidRejectModelSourceCredential.fire({ model, turnStartedAt: turn?.startedAt ?? 0 });
				} else {
					this._onDidRequireAuth.fire();
				}
			}
			const correlation = createCopilotFailureCorrelation(this.resourceUri, this._chatChannelUri, this._turnId, this.sessionId, this._currentTurn.value?.clientContext);
			const reportError = () => reportCopilotSdkSessionError(this._telemetryService, e, correlation);
			if (this._heldSessionErrorReports) {
				this._heldSessionErrorReports.push(reportError);
			} else {
				reportError();
			}
			// The failed hook's own hook.end is shown as a warning, and the runtime continues the turn.
			if (isCopilotSdkHookError(e.data)) {
				return;
			}
			const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			if (turn) {
				this._reportToolCallDetails(turn, 'failed');
				if (!parentToolCallId) {
					turn.mcpUsage?.complete('failed');
					this._attributeLocalModelTurn(turn.id);
				}
			}
			const errorModel = !e.agentId ? this._requestedModel?.id : parentToolCallId ? this._lastSubagentUsageByToolCallId.get(parentToolCallId)?.model : undefined;
			this._emitAction({
				type: ActionType.ChatError,
				turnId: this._turnId,
				duration: turn?.duration ?? 0,
				part: createErrorResponsePart(buildChatErrorInfoFromCopilotSdkFields(e.data, errorModel), !e.agentId && turn !== undefined),
			}, parentToolCallId);
			if (!parentToolCallId) {
				if (!e.agentId) {
					this._completeFusionPhaseChats();
					this._failedExecutionIdlePending = true;
				}
				this._clearActiveTurn();
			}
		}));

		store.add(wrapper.onModelCallFailure(e => {
			reportCopilotModelCallFailure(this._telemetryService, e, createCopilotFailureCorrelation(this.resourceUri, this._chatChannelUri, this._turnId, this.sessionId, this._currentTurn.value?.clientContext));
		}));

		// Tracks the last parent-scope usage so the async attribution enrichment
		// can re-emit a complete action (with accumulated credits, quota, etc.).
		let autoModeResolved: { readonly turnId: string; readonly data: NonNullable<UsageInfoMeta['autoModeResolved']> } | undefined;

		const handleMeteredToolUsage = (e: SessionEventPayload<'tool.execution_complete'>): void => {
			const rawCompletion: typeof e.data & { toolUsage?: unknown } = e.data;
			if (rawCompletion.toolUsage === undefined) {
				return;
			}
			const image = getSdkImageGenerationMetadata(e.data.result, rawCompletion.toolUsage);
			if (!image?.usage) {
				this._logService.warn(`[Copilot:${sessionId}] Invalid metered tool usage on ${e.data.toolCallId}`);
				return;
			}
			const usage = image.usage;
			if (this._toolUsageRequestIds.has(usage.requestId)) {
				return;
			}
			this._toolUsageRequestIds.add(usage.requestId);
			const tracked = this._activeToolCalls.get(e.data.toolCallId);
			const ownerTurnId = tracked?.turnId ?? (e.data.fusion ? this._fusionEventTurnIds.get(`fusion:${e.data.fusion.fusionId}`) : undefined);
			const parentToolCallId = tracked?.parentToolCallId ?? this._parentToolCallIdForSubagentEvent(e) ?? this._fusionPhaseToolCallId(e.agentId, e.data.fusion);
			// Fusion phase chats are root presentation scopes; SDK children retain their own root ownership.
			const owningRootTurn = this._owningRootTurn(parentToolCallId && this._fusionPhases.has(parentToolCallId) ? undefined : parentToolCallId);
			const turn = !this._dropLateRootTurnEvents && (!e.agentId || parentToolCallId)
				&& ownerTurnId !== undefined && owningRootTurn?.id === ownerTurnId ? owningRootTurn : undefined;
			const charge = usage.copilotUsage?.totalNanoAiu;
			if (turn && charge !== undefined) {
				turn.copilotNanoAiu += charge;
			}
			// Image tokens belong in consumption totals, not in the chat context window.
			const tokenModel = usage.inputTokens !== undefined && usage.outputTokens !== undefined ? image.requestedModel.id : undefined;
			turn?.addTokenTotals(tokenModel, usage);
			const liveChild = parentToolCallId && !this._dropLateRootTurnEvents
				&& (e.agentId ? this._subagents.isActive(e.agentId) : this._fusionPhaseChats.has(parentToolCallId));
			const directUsage = parentToolCallId
				? liveChild ? this._directUsageFor(parentToolCallId, ownerTurnId !== undefined) : undefined
				: turn?.directUsage;
			directUsage?.add(tokenModel, usage, charge);
			const previousStatus = this._sessionAiCreditsStatus;
			if (charge === undefined) {
				// A terminal error can precede the metrics RPC. The operation itself already
				// proves the previous total incomplete, without estimating its missing charge.
				this._sessionAiCreditsStatus = this._sessionAiCreditsStatus === 'complete' || this._sessionAiCreditsStatus === 'partial'
					|| this._sessionTotalNanoAiu > 0 || (turn?.copilotNanoAiu ?? 0) > 0 || directUsage?.copilotNanoAiu !== undefined
					? 'partial' : 'unavailable';
			} else if (this._sessionAiCreditsStatus === 'unavailable') {
				this._sessionAiCreditsStatus = 'partial';
			}
			if (previousStatus !== this._sessionAiCreditsStatus) {
				this._publishSessionUsage();
			}
			const emitUsage = () => {
				if (!turn || this._currentTurn.value !== turn || this._dropLateRootTurnEvents) {
					return;
				}
				const base = this._lastParentUsageTurnId === turn.id ? this._lastParentUsage : undefined;
				const updated: UsageInfo = {
					...base,
					model: base?.model ?? this._lastSeenModelId,
					_meta: {
						...base?._meta,
						copilotUsage: this._parentCopilotUsageMeta(),
						turnTokenTotals: turn.tokenTotals,
						directTurnTokenTotals: turn.directUsage.tokenTotals,
						...(turn.directUsage.copilotNanoAiu !== undefined ? { directCopilotUsage: { totalNanoAiu: turn.directUsage.copilotNanoAiu } } : {}),
					},
				};
				this._lastParentUsage = updated;
				this._lastParentUsageTurnId = turn.id;
				this._emitAction({ type: ActionType.ChatUsage, turnId: turn.id, usage: updated });
			};
			emitUsage();
			if (parentToolCallId && directUsage) {
				const previous = this._lastSubagentUsageByToolCallId.get(parentToolCallId);
				const scoped: UsageInfo = {
					...previous,
					_meta: {
						...previous?._meta,
						directTurnTokenTotals: directUsage.tokenTotals,
						...(directUsage.copilotNanoAiu !== undefined ? {
							copilotUsage: { totalNanoAiu: directUsage.copilotNanoAiu },
							directCopilotUsage: { totalNanoAiu: directUsage.copilotNanoAiu },
						} : {}),
					},
				};
				this._lastSubagentUsageByToolCallId.set(parentToolCallId, scoped);
				this._emitAction({ type: ActionType.ChatUsage, turnId: ownerTurnId ?? '', usage: scoped }, parentToolCallId);
			}
			const refresh = this._refreshSessionUsageMetrics().then(() => emitUsage());
			turn?.trackToolCompletion(refresh);
			void refresh.catch(error => this._logService.error(`[Copilot:${sessionId}] Failed to publish metered tool usage`, error));
		};
		store.add(wrapper.onAutoModeResolved(e => {
			if (!e.agentId && this._shouldDropLateRootTurnEvent('session.auto_mode_resolved')) {
				return;
			}
			if (!e.agentId) {
				this._lastSeenModelId = e.data.chosenModel;
			}
			const turnId = this._turnId;
			this._logService.info(`[Copilot:${sessionId}] Auto mode resolved to ${e.data.chosenModel}${e.data.reasoningBucket ? ` (${e.data.reasoningBucket})` : ''}${formatAutoModeRoutingForLog(e.data)}`);
			// A subagent's routing is recorded against its tool call, so unlike the
			// parent's it does not need an active root turn to attach to.
			if (!turnId && !e.agentId) {
				return;
			}
			if (!e.agentId) {
				void this._telemetryReporter.autoModeRouterDecision({
					session: this.resourceUri.toString(),
					chat: this._chatChannelUri.toString(),
					turnId,
					clientType: this._currentTurn.value?.clientType ?? AgentHostClientType.Unknown,
					chosenModel: e.data.chosenModel,
					predictedLabel: e.data.predictedLabel,
					confidence: e.data.confidence,
					candidateModels: e.data.candidateModels,
					categoryScores: e.data.categoryScores,
					routingMethod: e.data.routingMethod,
					availableModels: e.data.availableModels,
					fallback: e.data.fallback,
					fallbackReason: e.data.fallbackReason,
					stickyOverride: e.data.stickyOverride,
					routerLatencyMs: e.data.routerLatencyMs,
					endToEndLatencyMs: e.data.endToEndLatencyMs,
					chosenShortfall: e.data.chosenShortfall,
					hasImage: e.data.hasImage,
				}).catch(err => this._logService.trace(`[Copilot:${this.sessionId}] Telemetry emission failed: ${getErrorMessage(err)}`));
			}
			// Telemetry above reads the full decision; usage carries only what clients read.
			const resolved = compactAutoModeResolved(e.data);
			// Publish the child's routing before its model call, independently of parent usage.
			if (e.agentId) {
				const subagentToolCallId = this._parentToolCallIdForSubagentEvent(e);
				if (!subagentToolCallId) {
					this._logService.warn(`[Copilot:${sessionId}] Unable to attribute Auto mode resolution for unknown subagent agentId=${e.agentId}; leaving the parent turn's routing untouched`);
				} else {
					this._autoModeResolvedByToolCallId.set(subagentToolCallId, resolved);
					this._updateSubagentModel(subagentToolCallId, e.data.chosenModel);
				}
				return;
			}
			autoModeResolved = { turnId, data: resolved };
			const priorUsage = this._lastParentUsageTurnId === turnId ? this._lastParentUsage : undefined;
			const usage: UsageInfo = {
				...priorUsage,
				model: e.data.chosenModel,
				_meta: {
					...(priorUsage?._meta ?? {}),
					autoModeResolved: resolved,
				},
			};
			this._lastParentUsage = usage;
			this._lastParentUsageTurnId = turnId;
			this._emitAction({
				type: ActionType.ChatUsage,
				turnId,
				usage,
			});
		}));

		store.add(wrapper.onUsage(e => {
			const isSubagentUsage = !!e.agentId || e.data.interactionType === 'conversation-subagent' || e.data.initiator === 'sub-agent';
			const isCompactionUsage = e.data.interactionType === 'conversation-compaction';
			const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			// Child usage without an owner cannot safely be assigned to a replacement turn
			// while late root events are quarantined after cancellation.
			if (isSubagentUsage && !parentToolCallId && this._dropLateRootTurnEvents) {
				this._shouldDropLateRootTurnEvent('assistant.usage', true);
				return;
			}
			this._resumeSubagentForEvent(e);
			if (!isSubagentUsage && !(isCompactionUsage && this._inlineCompactionInFlight > 0) && this._shouldDropLateRootTurnEvent('assistant.usage')) {
				return;
			}
			if (isCompactionUsage) {
				// The completion event may omit token counters while still reporting credits.
				// Keep the usage-event counters until that event arrives so the two payloads
				// can be merged without counting the same summarization call twice.
				if (!parentToolCallId && !e.agentId && this._pendingRootCompactionOwners.length > 1) {
					this._logService.trace(`[Copilot:${sessionId}] Quarantining root compaction usage while multiple attempts are pending`);
					return;
				}
				const copilotUsage = readCopilotUsage(e.data);
				const pendingRootOwner = isCompactionUsage && !parentToolCallId && !e.agentId
					? this._peekPendingRootCompactionOwner()
					: undefined;
				const turnId = parentToolCallId
					? this._owningRootTurn(parentToolCallId)?.id ?? this._subagents.getRootTurnId(parentToolCallId)
					: pendingRootOwner ? pendingRootOwner.turnId : this._currentTurn.value?.id;
				if (!isSubagentUsage || parentToolCallId || e.agentId) {
					this._recordCompactionUsage(parentToolCallId, isSubagentUsage ? e.agentId : undefined, turnId, e.id, e.data.apiCallId, {
						model: e.data.model,
						inputTokens: e.data.inputTokens,
						outputTokens: e.data.outputTokens,
						cacheReadTokens: e.data.cacheReadTokens,
					}, copilotUsage?.totalNanoAiu);
				}
				return;
			}
			// Usage events for a subagent's model calls carry the subagent's
			// `agentId`. Every model call — the parent's own and every subagent's —
			// is folded into the turn's cost below, so such an event additionally
			// needs only the subagent's own running component total emitted to its
			// child session (via `parentToolCallId`) for the subagent tool to show
			// its own cost.
			const isUnmappedSubagent = isSubagentUsage && !parentToolCallId;
			if (isUnmappedSubagent) {
				this._logService.warn(`[Copilot:${sessionId}] Unable to attribute direct assistant.usage for unknown subagent agentId=${e.agentId}; retaining inclusive root usage`);
			}
			if (!parentToolCallId && !isSubagentUsage) {
				this._promptCacheRefreshGeneration++;
				if (e.data.model && e.data.cacheExpiresAt) {
					this._setPromptCacheState({ modelId: e.data.model, cacheExpiresAt: e.data.cacheExpiresAt });
				} else if (e.data.model && this._promptCacheState?.modelId !== e.data.model) {
					this._setPromptCacheState(undefined);
				}
			}
			// `copilotUsage` is marked `asInternal` in the SDK schema so it is not exposed on the generated
			// `AssistantUsageData` type, but it is present at runtime. Read it dynamically.
			const copilotUsage = readCopilotUsage(e.data);
			// `quotaSnapshots` is likewise `asInternal` in the SDK schema (not on the generated type) but is
			// present at runtime. Forward the per-category snapshots on `_meta` so the client can keep the
			// account quota UI current. Mirrors the extension-host CLI path, which feeds these into its quota service.
			const quotaSnapshots = normalizeQuotaSnapshots((e.data as unknown as Record<string, unknown>).quotaSnapshots);
			const turn = isUnmappedSubagent ? this._currentTurn.value : this._owningRootTurn(parentToolCallId);

			if (!isSubagentUsage && typeof e.data.model === 'string' && e.data.model) {
				this._lastSeenModelId = e.data.model;
			}

			// This event's own context usage (the model call that produced it).
			const eventContext = {
				inputTokens: e.data.inputTokens,
				outputTokens: e.data.outputTokens,
				model: e.data.model,
				cacheReadTokens: e.data.cacheReadTokens,
				...(typeof e.data.cost === 'number' ? { cost: e.data.cost } : {}),
			};
			const modelCall = readAgentModelCallDiagnostics({
				_meta: {
					[agentModelCallMetaKey]: {
						schemaVersion: 1, sdkSessionId: wrapper.sessionId, eventId: e.id,
						apiCallId: e.data.apiCallId, providerCallId: e.data.providerCallId, serviceRequestId: e.data.serviceRequestId,
						agentId: e.agentId, model: e.data.model,
						turnId: e.data.apiCallId ? this.modelCallTurnCorrelation.getRecordedTurnId(e.data.apiCallId) : undefined,
						durationMs: e.data.duration, timeToFirstTokenMs: e.data.timeToFirstTokenMs, outputTtftMs: e.data.outputTtftMs,
						inputTokens: e.data.inputTokens, outputTokens: e.data.outputTokens, cacheReadTokens: e.data.cacheReadTokens,
					},
				},
			});

			// Record the parent agent's own context usage so subagent events
			// don't overwrite the model/context tokens shown for the parent turn.
			if (!parentToolCallId && !isSubagentUsage && turn) {
				turn.parentContextUsage = eventContext;
				this._rootContextAttributionGeneration++;
			}

			// Fold this model call into the turn's whole-turn per-model totals.
			// Done once per event, before the usage objects are built, so a
			// subagent call counts toward the turn under its own model without
			// being counted twice by the parent and subagent emits below.
			turn?.addTokenTotals(eventContext.model, eventContext, true);
			// Usage identifies calls from every Fusion phase, including review phases with no committed message.
			const fusion = e.data.fusion;
			if (turn && !isSubagentUsage && !parentToolCallId && fusion?.phaseId && e.data.apiCallId) {
				const ownerTurnId = this.getFusionTurnId(fusion.fusionId);
				if (ownerTurnId !== undefined) {
					this._emitModelCallCompleted(ownerTurnId, e.data.apiCallId);
				}
			}
			const directUsage = isUnmappedSubagent ? undefined : this._directUsageFor(parentToolCallId, true);
			directUsage?.add(eventContext.model, eventContext, copilotUsage?.totalNanoAiu, true);
			if (!isUnmappedSubagent && (!isSubagentUsage || parentToolCallId)) {
				this._observeTokenUsage(parentToolCallId, e.id, eventContext.model, 'direct-model', eventContext, e.data.reasoningEffort, e.data.apiCallId);
				if (turn && !isSubagentUsage && !parentToolCallId && e.data.apiCallId) {
					this._telemetryReporter.modelCallUsageCounted({ sdkSessionId: wrapper.sessionId, modelCallId: e.data.apiCallId, usageCountedInTurnId: turn.id });
				}
			}

			// Builds a usage object carrying the given context's tokens/model plus
			// the credit total for the given scope. `copilotUsage` is the scope's
			// Copilot billing metadata, or `undefined` when nothing is billed yet.
			const buildUsage = (context: UsageContext, scopedCopilotUsage: UsageInfoMeta['copilotUsage'], isParentScope: boolean, directOwnerToolCallId: string | undefined): UsageInfo => {
				const metadata: UsageInfoMeta = {};
				const modelConfiguration = directOwnerToolCallId ? readAgentRuntimeModelConfiguration(this._lastSubagentUsageByToolCallId.get(directOwnerToolCallId)) : undefined;
				if (modelConfiguration) {
					metadata[agentModelConfigurationMetaKey] = modelConfiguration;
				}
				if (modelCall) {
					metadata[agentModelCallMetaKey] = modelCall;
				}
				if (typeof context.cost === 'number') {
					metadata.cost = context.cost;
				}
				if (isParentScope && autoModeResolved?.turnId === this._turnId) {
					metadata.autoModeResolved = autoModeResolved.data;
				} else if (!isParentScope && directOwnerToolCallId) {
					const subagentAutoMode = this._autoModeResolvedByToolCallId.get(directOwnerToolCallId);
					if (subagentAutoMode) {
						metadata.autoModeResolved = subagentAutoMode;
					}
				}
				if (scopedCopilotUsage) {
					metadata.copilotUsage = scopedCopilotUsage;
				}
				if (quotaSnapshots) {
					metadata.quotaSnapshots = quotaSnapshots;
				}
				// Only the parent scope reports whole-turn totals; a subagent's
				// own usage describes just its component of the turn.
				const turnTokenTotals = isParentScope ? turn?.tokenTotals : undefined;
				if (turnTokenTotals) {
					metadata.turnTokenTotals = turnTokenTotals;
				}
				const directUsage = this._directUsageFor(directOwnerToolCallId, false);
				const directTurnTokenTotals = directUsage?.tokenTotals;
				if (directTurnTokenTotals) {
					metadata.directTurnTokenTotals = directTurnTokenTotals;
				}
				const directNanoAiu = directUsage?.copilotNanoAiu;
				if (directNanoAiu !== undefined) {
					metadata.directCopilotUsage = { totalNanoAiu: directNanoAiu };
				}
				return {
					inputTokens: context.inputTokens,
					outputTokens: context.outputTokens,
					model: context.model,
					cacheReadTokens: context.cacheReadTokens,
					...(Object.keys(metadata).length > 0 ? { _meta: metadata } : {}),
				};
			};

			// Fold this call's cost into the turn before building any report, so the
			// emission below already carries it. Every model call the turn caused
			// counts toward it, subagents included. Done synchronously here rather
			// than from the SDK's session total, which is read across an await that
			// the terminal `session.idle` can beat.
			if (turn && copilotUsage) {
				turn.copilotNanoAiu += copilotUsage.totalNanoAiu;
			}

			// Parent turn aggregate: a subagent event must not replace the parent
			// turn's own model/context-token usage, so preserve the parent's context.
			if (turn) {
				// Auto Mode can establish the root model before the first root usage event.
				// Keep that root usage as the fallback when child usage arrives first.
				const previousParentUsage = this._lastParentUsageTurnId === turn.id ? this._lastParentUsage : undefined;
				const parentContext = (parentToolCallId || isUnmappedSubagent)
					? (turn.parentContextUsage ?? previousParentUsage ?? {})
					: eventContext;
				const parentUsageBase = buildUsage(parentContext, this._parentCopilotUsageMeta(), true, undefined);
				const previousParentContextAttribution = readUsageInfoMeta(previousParentUsage).contextAttribution;
				const parentUsage = (parentToolCallId || isUnmappedSubagent) && previousParentContextAttribution
					? {
						...parentUsageBase,
						_meta: {
							...(parentUsageBase._meta ?? {}),
							contextAttribution: previousParentContextAttribution,
						},
					}
					: parentUsageBase;
				this._lastParentUsage = parentUsage;
				this._lastParentUsageTurnId = this._turnId;
				this._emitAction({
					type: ActionType.ChatUsage,
					turnId: this._turnId,
					usage: parentUsage,
				});
			}

			// Subagent component: additionally report the subagent's own running
			// total to its child session. The SDK's session metrics carry no
			// per-agent breakdown, so this is the only source for it.
			if (parentToolCallId) {
				const previousSubagentUsage = this._lastSubagentUsageByToolCallId.get(parentToolCallId);
				const scopedTotal = directUsage?.copilotNanoAiu;
				const subagentCopilotUsage = copilotUsage && scopedTotal !== undefined
					? { ...copilotUsage, totalNanoAiu: scopedTotal }
					: undefined;
				const subagentUsage = {
					...buildUsage(eventContext, subagentCopilotUsage, false, parentToolCallId),
					model: eventContext.model || previousSubagentUsage?.model,
				};
				this._lastSubagentUsageByToolCallId.set(parentToolCallId, subagentUsage);
				this._emitAction({
					type: ActionType.ChatUsage,
					turnId: this._turnId,
					usage: subagentUsage,
				}, parentToolCallId);
			}
		}));

		// After each usage event, asynchronously refresh the SDK's session-wide total
		// (authoritative for the session, and the only source that sees work billed
		// outside a turn) and re-emit the parent aggregate with it. For main-agent
		// calls the per-source context-window attribution is fetched and merged in
		// too — a subagent runs against its own context, so its events must not
		// rewrite the parent's attribution. The reducer replaces `activeTurn.usage`,
		// so the widget picks up the update on the next render cycle.
		//
		// Losing this re-emit to a turn that ended mid-flight costs only the session
		// total's freshness; the turn's own cost was already reported synchronously.
		store.add(wrapper.onUsage(async e => {
			const isSubagentEvent = !!e.agentId || !!this._parentToolCallIdForSubagentEvent(e) || e.data.interactionType === 'conversation-subagent' || e.data.initiator === 'sub-agent';
			const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			if (isSubagentEvent && !parentToolCallId && this._dropLateRootTurnEvents) {
				this._shouldDropLateRootTurnEvent('assistant.usage', true);
				await this._refreshSessionUsageMetrics();
				return;
			}
			if (!isSubagentEvent && this._shouldDropLateRootTurnEvent('assistant.usage')) {
				return;
			}
			const turnId = this._turnId;
			const rootContextUsage = isSubagentEvent ? undefined : this._currentTurn.value?.parentContextUsage;
			const rootContextAttributionGeneration = this._rootContextAttributionGeneration;
			await this._refreshSessionUsageMetrics();
			const attribution = isSubagentEvent ? undefined : await this._readContextAttribution();
			if (!turnId) {
				return;
			}
			// A child report may replace the aggregate while a root attribution
			// read is pending. Apply that result to the latest aggregate only if
			// the root context it describes is still current.
			if (turnId !== this._turnId || this._lastParentUsageTurnId !== turnId
				|| (!isSubagentEvent && (this._currentTurn.value?.parentContextUsage !== rootContextUsage
					|| this._rootContextAttributionGeneration !== rootContextAttributionGeneration))) {
				return;
			}
			const currentUsage = this._lastParentUsage;
			if (!currentUsage) {
				return;
			}
			const copilotUsage = this._parentCopilotUsageMeta();
			if (!attribution && !copilotUsage) {
				return;
			}
			const enriched: UsageInfo = {
				...currentUsage,
				_meta: {
					...(currentUsage._meta ?? {}),
					...(copilotUsage ? { copilotUsage } : {}),
					...(attribution ? { contextAttribution: attribution } : {}),
				},
			};
			this._lastParentUsage = enriched;
			this._lastParentUsageTurnId = turnId;
			this._emitAction({
				type: ActionType.ChatUsage,
				turnId,
				usage: enriched,
			});
		}));

		// Attribute each compaction attempt to the turn that owned it when it started, so the
		// runtime's forwarded compaction telemetry can carry the same turn id as response telemetry.
		store.add(wrapper.onSessionCompactionStart(e => this._recordCompactionTurn(e, true)));

		// Compaction (manual `/compact` or automatic) runs its own summarization model call, which the
		// SDK bills on `session.compaction_complete` rather than as an `assistant.usage` event.
		//
		// A compaction that runs *during* a turn is that turn's cost, so fold it in like any other
		// call. One that runs between turns belongs to no turn: it is reflected in the session total
		// only, rather than being carried onto whatever runs next and inflating an unrelated
		// response footer by what is often the session's single most expensive call.
		store.add(wrapper.onSessionCompactionComplete(async e => {
			const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
			// A compaction event arriving while an inline `/compact` RPC is in flight
			// belongs to that command, which runs without a provider turn boundary and
			// therefore never clears the late-event quarantine itself.
			const inlineCompactionEvent = !e.agentId && !parentToolCallId && this._inlineCompactionInFlight > 0;
			if ((!e.agentId || !parentToolCallId) && !inlineCompactionEvent && this._shouldDropLateRootTurnEvent('session.compaction_complete', true)) {
				if (!e.agentId) {
					this._takePendingRootCompactionOwner(e.data.compactionAttemptId);
				}
				this._retireCompactionAttemptOwner(e.agentId, parentToolCallId);
				await this._refreshSessionUsageMetrics();
				return;
			}
			// An id-less completion cannot be matched to one attempt while pending
			// root compactions span multiple turns (e.g. a cancelled attempt
			// overlapping its replacement). Quarantine it instead of consuming the
			// oldest owner or charging it to the current turn.
			if (!e.agentId && !parentToolCallId && !e.data.compactionAttemptId && this._hasAmbiguousPendingRootCompactionOwners()) {
				this._rootCompactionOwnerCompletions++;
				if (this._rootCompactionOwnerCompletions >= this._rootCompactionOwnerStarts) {
					// Every pending attempt has now completed — each quarantined
					// completion finished one of them — so the stale owners would only
					// suppress later accounting. Retire them.
					this._pendingRootCompactionOwners.length = 0;
					this._rootCompactionOwnerStarts = 0;
					this._rootCompactionOwnerCompletions = 0;
				}
				this._logService.trace(`[Copilot:${sessionId}] Quarantining root compaction completion without an attempt id while multiple attempts are pending`);
				this._retireCompactionAttemptOwner(e.agentId, parentToolCallId);
				await this._refreshSessionUsageMetrics();
				return;
			}
			const compactionTokens = e.data.compactionTokensUsed;
			const attemptOwner = e.data.compactionAttemptId ? this._compactionAccountingTurnIds.get(e.data.compactionAttemptId) : undefined;
			this._recordCompactionTurn(e);
			const pendingRootOwner = !e.agentId && !parentToolCallId
				? this._takePendingRootCompactionOwner(e.data.compactionAttemptId)
				: undefined;
			const fallbackTurnId = parentToolCallId
				? this._owningRootTurn(parentToolCallId)?.id
				: this._currentTurn.value?.id;
			const compactionOwnerTurnId = pendingRootOwner
				? pendingRootOwner.turnId
				: attemptOwner ? attemptOwner.turnId : fallbackTurnId;
			const pendingResult = this._takePendingCompactionUsage(parentToolCallId, compactionOwnerTurnId, e.agentId, !attemptOwner && !pendingRootOwner, e.data.compactionAttemptId);
			if (pendingResult.kind === 'ambiguous') {
				// The pending records span multiple owning turns and the completion
				// carries no attempt id to disambiguate them. Skip turn accounting
				// rather than charging the completion to the current turn.
				this._logService.trace(`[Copilot:${sessionId}] Quarantining compaction completion with ambiguous pending usage ownership`);
				await this._refreshSessionUsageMetrics();
				return;
			}
			const pendingCompactionUsage = pendingResult.kind === 'usage' ? pendingResult.usage : undefined;
			const turnId = pendingRootOwner ? pendingRootOwner.turnId : attemptOwner ? attemptOwner.turnId : pendingCompactionUsage?.turnId ?? fallbackTurnId;
			const compactionModel = (toolCallId: string | undefined): string | undefined => compactionTokens?.model ?? pendingCompactionUsage?.model ?? (
				toolCallId
					? this._lastSubagentUsageByToolCallId.get(toolCallId)?.model ?? this._autoModeResolvedByToolCallId.get(toolCallId)?.chosenModel
					: e.agentId ? undefined : this._lastSeenModelId
			);
			const model = compactionModel(parentToolCallId);
			const usageContext: UsageContext = {
				model,
				inputTokens: preferTokenCounter(compactionTokens?.inputTokens, pendingCompactionUsage?.inputTokens),
				outputTokens: preferTokenCounter(compactionTokens?.outputTokens, pendingCompactionUsage?.outputTokens),
				cacheReadTokens: preferTokenCounter(compactionTokens?.cacheReadTokens, pendingCompactionUsage?.cacheReadTokens),
			};
			const pendingModelUsages = pendingCompactionUsage?.modelUsages ?? (
				pendingCompactionUsage && hasValidTokenCounter(pendingCompactionUsage)
					? [{ model: pendingCompactionUsage.model, inputTokens: pendingCompactionUsage.inputTokens, outputTokens: pendingCompactionUsage.outputTokens, cacheReadTokens: pendingCompactionUsage.cacheReadTokens }]
					: []
			);
			const accountingUsageContexts = [...pendingModelUsages];
			if (compactionTokens?.model && !hasValidTokenCounter(compactionTokens) && accountingUsageContexts.length === 1 && accountingUsageContexts[0].model === undefined) {
				accountingUsageContexts[0] = { ...accountingUsageContexts[0], model: compactionTokens.model };
			}
			let completionUsage: UsageContext | undefined;
			let observedCompletionModel: string | undefined;
			if (hasValidTokenCounter(compactionTokens ?? {})) {
				// Reconcile completion counters with the matching model only. Pending
				// calls from other models remain separate instead of being relabelled.
				const completionModel = compactionTokens?.model
					?? pendingCompactionUsage?.model
					?? (pendingModelUsages.length === 1 ? pendingModelUsages[0].model : pendingModelUsages.length === 0 ? model : undefined);
				// The usage event and the completion can describe one call while only
				// the completion names its model. Equal counters identify that
				// restatement, so it is preferred over a same-model row that differs.
				const restatesCall = (candidate: UsageContext) => hasSameTokenCounters(candidate, compactionTokens ?? {});
				let matchingIndex = accountingUsageContexts.findIndex(candidate => candidate.model === completionModel && restatesCall(candidate));
				if (matchingIndex < 0) {
					matchingIndex = accountingUsageContexts.findIndex(candidate => candidate.model === undefined && restatesCall(candidate));
				}
				if (matchingIndex < 0 && completionModel === undefined) {
					const matchingIndices = accountingUsageContexts
						.map((candidate, index) => restatesCall(candidate) ? index : -1)
						.filter(index => index >= 0);
					if (matchingIndices.length > 0) {
						// Several pending calls can share the completion's counters; the
						// completion still restates one of them. Reconcile with the first
						// match so the existing model attribution is preserved instead of
						// appending a duplicate token row that inflates the totals.
						matchingIndex = matchingIndices[0];
					}
				}
				if (matchingIndex < 0) {
					// Model-only fallback: a partial completion merges into a pending call on
					// the same model only when none of that call's known counters contradict
					// the completion's. A conflicting shared counter means a different call,
					// which stays a separate row instead of having its counters overwritten.
					matchingIndex = accountingUsageContexts.findIndex(candidate => candidate.model === completionModel && !hasConflictingTokenCounters(candidate, compactionTokens ?? {}));
				}
				const previous = matchingIndex >= 0 ? accountingUsageContexts[matchingIndex] : undefined;
				observedCompletionModel = compactionTokens?.model ?? previous?.model;
				completionUsage = {
					model: completionModel ?? previous?.model,
					inputTokens: preferTokenCounter(compactionTokens?.inputTokens, previous?.inputTokens),
					outputTokens: preferTokenCounter(compactionTokens?.outputTokens, previous?.outputTokens),
					cacheReadTokens: preferTokenCounter(compactionTokens?.cacheReadTokens, previous?.cacheReadTokens),
				};
				if (matchingIndex >= 0) {
					accountingUsageContexts[matchingIndex] = completionUsage;
				} else {
					accountingUsageContexts.push(completionUsage);
				}
			}
			const compactionCopilotUsage = readCopilotUsage(compactionTokens) ?? (pendingCompactionUsage?.copilotNanoAiu !== undefined
				? { totalNanoAiu: pendingCompactionUsage.copilotNanoAiu }
				: undefined);
			const copilotUsage = e.data.success === false ? undefined : compactionCopilotUsage;
			const currentTurnId = this._currentTurn.value?.id;
			const isOwningCurrentTurn = currentTurnId === turnId;
			const observeUsage = () => {
				const observedParentToolCallId = parentToolCallId;
				if ((!e.agentId || observedParentToolCallId) && (e.agentId || isOwningCurrentTurn) && (!this._dropLateRootTurnEvents || inlineCompactionEvent)) {
					const observedContexts = accountingUsageContexts.length ? accountingUsageContexts : [usageContext];
					for (let index = 0; index < observedContexts.length; index++) {
						const context = observedContexts[index];
						// A display fallback is not evidence of the model that actually
						// performed a model-less compaction.
						const observedModel = context === completionUsage
							? observedCompletionModel
							: accountingUsageContexts.length > 0
								? context.model
								: compactionTokens?.model ?? (pendingModelUsages.length === 1 ? pendingModelUsages[0].model : undefined);
						this._observeTokenUsage(observedParentToolCallId, `${e.id}:compaction:${index}`, observedModel, 'compaction', context);
					}
				}
			};
			if (e.data.success !== false) {
				this._resumeSubagentForEvent(e);
			}
			observeUsage();
			if (!e.agentId && !parentToolCallId && (!currentTurnId || isOwningCurrentTurn)) {
				this._rootContextAttributionGeneration++;
			}
			const turn = isOwningCurrentTurn ? this._owningRootTurn(parentToolCallId) : undefined;
			for (const context of accountingUsageContexts) {
				turn?.addTokenTotals(context.model, context, true);
			}
			const directUsage = (!this._dropLateRootTurnEvents || inlineCompactionEvent) && (parentToolCallId || (isOwningCurrentTurn && !e.agentId))
				? this._directUsageFor(parentToolCallId, true)
				: undefined;
			const directUsageContexts = accountingUsageContexts.length ? accountingUsageContexts : [usageContext];
			for (let index = 0; index < directUsageContexts.length; index++) {
				const context = directUsageContexts[index];
				directUsage?.add(context.model, context, index === 0 ? copilotUsage?.totalNanoAiu : undefined, true);
			}
			if (turn && copilotUsage) {
				turn.copilotNanoAiu += copilotUsage.totalNanoAiu;
			}
			// Report the turn's cost before awaiting anything. The terminal `session.idle`
			// can arrive while the metrics read is in flight and close the turn, after
			// which the reducer drops usage for it — so a compaction whose turn ends
			// immediately (e.g. one followed by a failing model call) would never be
			// persisted if this waited.

			if (parentToolCallId && directUsage) {
				const priorUsage = this._lastSubagentUsageByToolCallId.get(parentToolCallId);
				const metadata: UsageInfoMeta = { ...(priorUsage?._meta ?? {}) };
				// A compaction can be the first usage this subagent reports, so carry
				// its routing across rather than describing it by a concrete model.
				metadata.autoModeResolved ??= this._autoModeResolvedByToolCallId.get(parentToolCallId);
				if (directUsage.tokenTotals) {
					metadata.directTurnTokenTotals = directUsage.tokenTotals;
				}
				if (directUsage.copilotNanoAiu !== undefined) {
					metadata.directCopilotUsage = { totalNanoAiu: directUsage.copilotNanoAiu };
					metadata.copilotUsage = {
						...(metadata.copilotUsage ?? {}),
						...(copilotUsage ?? {}),
						totalNanoAiu: directUsage.copilotNanoAiu,
					};
				}
				const usage: UsageInfo = {
					...priorUsage,
					model: priorUsage?.model ?? model,
					...(Object.keys(metadata).length > 0 ? { _meta: metadata } : {}),
				};
				this._lastSubagentUsageByToolCallId.set(parentToolCallId, usage);
				this._emitAction({
					type: ActionType.ChatUsage,
					turnId: this._turnId,
					usage,
				}, parentToolCallId);
			}
			if (turn) {
				this._emitRootTurnUsage(inlineCompactionEvent);
			}
			if (e.data.success === false) {
				this._retireCompactionAttemptOwner(e.agentId, parentToolCallId);
				return;
			}
			// Then pick up the session-wide total, which also covers a compaction billed
			// while no turn was active, and re-emit so the widget reflects it.
			const turnIdBeforeRefresh = this._turnId;
			if (await this._refreshSessionUsageMetrics() && turnIdBeforeRefresh === this._turnId) {
				this._emitRootTurnUsage(inlineCompactionEvent);
			}
			this._retireCompactionAttemptOwner(e.agentId, parentToolCallId);
		}));

		store.add(wrapper.onReasoningDelta(e => {
			this._logService.trace(`[Copilot:${sessionId}] Reasoning delta: ${e.data.deltaContent.length} chars`);
			this._resumeSubagentForEvent(e);
			if (this._shouldDropUnmappedSubagentEvent(e, 'assistant.reasoning_delta')) {
				return;
			}
			this._emitReasoningDelta(e.data.deltaContent, this._parentToolCallIdForSubagentEvent(e));
		}));

		// Sync the AHP session config when the SDK's `currentMode` changes
		// (e.g. after the model approves a plan, or after we set the mode
		// before sending). The SDK and AHP share the same three modes
		// (`interactive` / `plan` / `autopilot`), so we map directly.
		store.add(wrapper.onSessionModeChanged(e => {
			// Sub-agents (e.g. a `task` tool sub-agent running in plan mode)
			// emit their own `session.mode_changed` events carrying an
			// `agentId`.
			if (e.agentId) {
				this._logService.trace(`[Copilot:${sessionId}] Ignoring subagent session.mode_changed: agentId=${e.agentId}, ${e.data.previousMode} -> ${e.data.newMode}`);
				return;
			}
			this._logService.info(`[Copilot:${sessionId}] session.mode_changed: ${e.data.previousMode} -> ${e.data.newMode}`);
			const newMode = e.data.newMode;
			if (newMode !== 'interactive' && newMode !== 'plan' && newMode !== 'autopilot') {
				return;
			}
			this._lastAppliedMode = newMode;
			this._syncAhpConfigFromSdkMode(newMode);
		}));

		// Translate SDK-reported MCP server lifecycle into AHP customization
		// actions. The controller decides whether each server is a
		// plugin-derived child (narrow `SessionMcpServerStateChanged`) or a
		// bare top-level entry (`SessionCustomizationUpdated`). Each state
		// change is also logged (with structured metadata) so it flows to the
		// agent host's OTLP log stream and the per-server Output channels.
		if (wrapper.launchMcpSkillsEnabled) {
			store.add(wrapper.onSkillsLoaded(event => {
				this._mcpSkillsVersion++;
				this._applyMcpSkills(event.data.skills);
				this._reconcileMcpSkillEnablement();
			}));
		} else {
			this._mcpCustomizations.clearSkills();
			this._mcpSkillCacheWriter.write(new Map());
		}
		store.add(wrapper.onSkillsLoaded(e => {
			if (!e.agentId) {
				this._onDidReloadRuntimeContributions.fire();
			}
		}));
		store.add(wrapper.onCustomAgentsUpdated(e => {
			if (!e.agentId) {
				this._onDidReloadRuntimeContributions.fire();
			}
		}));
		store.add(wrapper.onMcpServersLoaded(e => {
			if (!e.agentId) {
				this._onDidReloadRuntimeContributions.fire();
			}
		}));
		store.add(wrapper.onMcpServersLoaded(() => {
			// The SDK re-emits a cached loaded snapshot on later turns, not live connection state.
			this._logService.trace(`[Copilot:${sessionId}] MCP server inventory invalidated by session.mcp_servers_loaded; refreshing rpc.mcp.listConfigured`);
			void this._refreshMcpServersFromRpc().catch(err => {
				this._logService.warn(`[Copilot:${sessionId}] Failed to refresh MCP server inventory after session.mcp_servers_loaded`, err);
			});
		}));
		store.add(wrapper.onMcpServerToolsLoaded(e => {
			this._mcpLifecycleVersion++;
			this._markMcpToolsLoaded(e.data.serverName);
		}));
		store.add(wrapper.onMcpServerStatusChanged(e => {
			this._mcpLifecycleVersion++;
			if (e.data.status !== 'pending') {
				this._mcpAwaitingOAuthReconnect.delete(e.data.serverName);
			}
			this._observeMcpRestart(e.data.serverName, e.data.status);
			this._noteMcpSdkStatus(e.data.serverName, e.data.status);
			const requirement = this._lastMcpAuthRequirements.get(e.data.serverName);
			// A connected report during the challenge does not supersede its eventual OAuth completion.
			if (requirement && e.data.status !== 'pending' && !(e.data.status === 'connected' && this._hasPendingMcpAuthentication(e.data.serverName))) {
				this._disableMcpTokenCompletion(e.data.serverName, requirement.requestId);
			}
			this._logMcpServerLifecycle({ name: e.data.serverName, status: e.data.status, error: e.data.error, origin: 'statusChanged' });
			const previousEnabled = this._mcpConfiguredEnablement.get(e.data.serverName);
			const server = this._toSdkMcpServer({
				name: e.data.serverName,
				status: e.data.status,
				error: e.data.error,
				enabled: this._mcpConfiguredEnablement.get(e.data.serverName),
			});
			if (!server) {
				this._mcpCustomizations.remove(e.data.serverName);
				return;
			}
			this._mcpCustomizations.applyOne(server);
			if (e.data.status === 'connected' && !this._mcpToolsLoaded.has(e.data.serverName)) {
				// Older runtimes never emit tools-loaded; inventory `toolsLoaded`, or its absence, decides readiness.
				void this._refreshMcpServersFromRpc().catch(error => {
					this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh MCP server inventory after '${e.data.serverName}' connected`, error);
				});
			}
			if (e.data.status === 'disabled' || previousEnabled === false) {
				void this._refreshObservedMcpServerEnablement(e.data.serverName, previousEnabled).catch(error => {
					this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh MCP enablement for '${e.data.serverName}'`, error);
				});
			}
			if (server.state.kind === McpServerStatus.Ready) {
				void this._refreshMcpToolRoutingCache(e.data.serverName).catch(error => {
					this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh MCP tool routing metadata for '${e.data.serverName}'`, error);
				});
			}
		}));
		store.add(wrapper.onMcpOAuthCompleted(e => {
			this._handleMcpOAuthCompleted(e.data.requestId, e.data.outcome);
		}));

		store.add(wrapper.onToolsUpdated(() => {
			this._slashCommandProvider.clearCache();
			this._refreshReadyMcpToolRoutingCaches();
			this._fireMcpToolsListChanged();
			this._checkRuntimeOwnedTools();
		}));
		// A turn runs on initialized tools; their first initialization fires no `session.tools_updated`.
		store.add(wrapper.onTurnStart(e => {
			if (!e.agentId) {
				this._runtimeToolsInitialized = true;
				this._checkRuntimeOwnedTools();
			}
		}));
		store.add(wrapper.onCommandsChanged(() => {
			this._slashCommandProvider.clearCache();
		}));

		// Discover configured servers without starting them; loaded events invalidate this inventory.
		this._seedMcpServersFromRpc();
	}

	/**
	 * Seeds the authoritative RPC inventory; later loaded events repeat this
	 * best-effort refresh.
	 */
	private _seedMcpServersFromRpc(): void {
		this._refreshMcpServersFromRpc().catch(err => {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to seed MCP server inventory`, err);
		});
	}

	/** Waits for the newest inventory read before returning to callers that may activate a server. */
	private async _refreshMcpServersFromRpc(): Promise<void> {
		let refresh = this._doRefreshMcpServersFromRpc();
		this._mcpInventoryRefresh = refresh;
		while (true) {
			await refresh;
			if (refresh === this._mcpInventoryRefresh) {
				return;
			}
			refresh = this._mcpInventoryRefresh;
		}
	}

	/** Retries snapshots overtaken by lifecycle events without superseding a newer refresh. */
	private async _doRefreshMcpServersFromRpc(): Promise<void> {
		const mcpRpc = this._wrapper.session.rpc?.mcp;
		if (!mcpRpc) {
			return;
		}
		const requestVersion = ++this._mcpInventoryRequestVersion;
		while (!this._store.isDisposed) {
			const lifecycleVersion = this._mcpLifecycleVersion;
			const [result] = await Promise.all([
				mcpRpc.listConfigured(),
				this._refreshUserMcpServers(),
			]);
			if (this._store.isDisposed || requestVersion !== this._mcpInventoryRequestVersion) {
				return;
			}
			if (lifecycleVersion !== this._mcpLifecycleVersion) {
				this._logService.trace(`[Copilot:${this.sessionId}] Retrying MCP server inventory after a newer lifecycle update`);
				continue;
			}
			this._logMcpServersSnapshot(result.servers.map(s => ({
				name: s.name,
				status: s.live?.status ?? 'stopped',
				error: s.live?.error,
				source: s.source,
				pluginName: s.sourcePlugin,
				pluginVersion: s.sourcePluginVersion,
			})), 'inventory');
			for (const server of result.servers) {
				const status = server.live?.status ?? 'stopped';
				this._noteMcpSdkStatus(server.name, status);
				// The bundled SDK types predate inventory `toolsLoaded`; older runtimes use connected as ready.
				const toolsLoaded = (server.live as { readonly toolsLoaded?: boolean } | undefined)?.toolsLoaded;
				if (toolsLoaded === true || (toolsLoaded === undefined && status === 'connected')) {
					this._mcpToolsLoaded.add(server.name);
				} else if (toolsLoaded === false) {
					this._mcpToolsLoaded.delete(server.name);
				}
			}
			this._applyMcpServerList(result.servers.map(server => ({
				...server,
				status: server.live?.status ?? 'stopped',
				error: server.live?.error,
			})));
			this._sdkMcpRoutingServers.clear();
			for (const server of result.servers) {
				if (server.enabled) {
					this._sdkMcpRoutingServers.set(server.name, {
						serverName: server.name,
						displayName: server.displayName,
						// This identity is only for routing; SDK-owned configuration and tool metadata stay out of the shared cache.
						configuration: { source: server.source, sourcePlugin: server.sourcePlugin, sourcePluginVersion: server.sourcePluginVersion },
					});
				}
			}
			if (this._mcpToolRoutingEnabled && this._clientToolConfiguration?.toolSearchActive) {
				await this._replaceClientTools(undefined, this._lifetimeCts.token, true);
			}
			for (const server of result.servers) {
				if (server.live?.status === 'connected' && this._mcpToolsLoaded.has(server.name)) {
					void this._refreshMcpToolRoutingCache(server.name).catch(error => {
						this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh MCP tool routing metadata for '${server.name}'`, error);
					});
				}
			}
			await this._refreshMcpSkillsFromRpc();
			return;
		}
	}

	private _applyMcpSkills(skills: readonly SessionEventPayload<'session.skills_loaded'>['data']['skills'][number][]): void {
		if (!this._wrapper.launchMcpSkillsEnabled) {
			return;
		}
		const byServer = new Map<string, IMcpSkill[]>();
		for (const skill of skills) {
			if (skill.source !== 'mcp' || !skill.mcpOrigin) {
				continue;
			}
			let serverSkills = byServer.get(skill.mcpOrigin.serverName);
			if (!serverSkills) {
				serverSkills = [];
				byServer.set(skill.mcpOrigin.serverName, serverSkills);
			}
			serverSkills.push({
				name: skill.name,
				declaredName: skill.declaredName,
				description: skill.description,
				uri: skill.mcpOrigin.uri,
				enabled: skill.enabled,
				userInvocable: skill.userInvocable,
				argumentHint: skill.argumentHint,
			});
		}
		this._mcpCustomizations.setSkills(byServer);
		this._mcpSkillCacheWriter.write(new Map([...byServer].map(([serverName, skills]) => [serverName, skills.map(skill => ({
			name: getMcpSkillName(serverName, mcpSkillDisplayName(skill)), description: skill.description,
			userInvocable: skill.userInvocable, enabled: skill.enabled,
			// The cache serves sessions whose servers have not started, so its URIs are discovery-only.
			uri: getMcpSkillCustomizationUri(skill.uri, undefined, mcpSkillDisplayName(skill)),
		}))])), serverName => this._mcpCustomizations.isServerReady(serverName));
		this._slashCommandProvider.clearCache();
	}

	private _reconcileMcpSkillEnablement(): void {
		const wrapper = this._wrapper;
		if (this.isDisposed || !wrapper?.launchMcpSkillsEnabled) {
			return;
		}
		for (const [serverId, server] of this._mcpCustomizations.runtimeStates.get()) {
			for (const skill of server.children ?? []) {
				const name = this._mcpCustomizations.skillNameForCustomizationId(skill.id);
				if (name === undefined) {
					continue;
				}
				void this._mcpSkillToggleSequencer.queue(name, async () => {
					if (this.isDisposed || this._wrapper !== wrapper) {
						return;
					}
					const current = this._mcpCustomizations.runtimeStates.get().get(serverId)?.children?.find(child => child.id === skill.id);
					if (!current) {
						return;
					}
					const resolution = this._customizationEnablementService.resolve(this.launchOwner.toString(), targetForMcpSkill(current));
					if (resolution.kind === 'pending' || resolution.enabled === (current.enabled ?? true)) {
						return;
					}
					try {
						if (resolution.enabled) {
							await wrapper.session.rpc.skills.enable({ name });
						} else {
							await wrapper.session.rpc.skills.disable({ name });
						}
					} finally {
						if (!this.isDisposed && this._wrapper === wrapper) {
							await this._refreshMcpSkillsFromRpc(false);
						}
					}
				}).catch(error => this._logService.warn(`[Copilot:${this.sessionId}] Failed to toggle MCP skill '${name}'`, error));
			}
		}
	}

	private async _refreshMcpSkillsFromRpc(reconcileEnablement = true): Promise<void> {
		if (this.isDisposed || !this._wrapper.launchMcpSkillsEnabled) {
			return;
		}
		const wrapper = this._wrapper;
		const version = ++this._mcpSkillsVersion;
		const result = await wrapper.session.rpc.skills.list();
		if (!this.isDisposed && this._wrapper === wrapper && version === this._mcpSkillsVersion) {
			this._applyMcpSkills(result.skills);
			if (reconcileEnablement) {
				this._reconcileMcpSkillEnablement();
			}
		}
	}

	/** Reads user configuration independently of inventory RPCs that older SDKs may block on server startup. */
	private async _refreshUserMcpServers(): Promise<void> {
		if (!this._getUserMcpServers) {
			return;
		}
		const version = ++this._userMcpServersRequestVersion;
		try {
			const servers = await this._getUserMcpServers();
			if (this._store.isDisposed || version !== this._userMcpServersRequestVersion) {
				return;
			}
			this._userMcpServers = servers;
			this._mcpCustomizations.refreshProvenance();
		} catch (error) {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh user MCP configuration sources`, error);
		}
	}

	private async _getMcpCommandServer(name: string): Promise<ICopilotMcpCommandServer | undefined> {
		const { servers } = await this._wrapper.session.rpc.mcp.listConfigured();
		const server = servers.find(server => server.name === name);
		if (!server) {
			return undefined;
		}
		const provenance = this._resolveMcpServerProvenance(name, this._mcpCustomizations.pluginMcpServerSources ?? new Map(), server);
		const source = provenance.source;
		const enabled = getEffectiveMcpServerEnablement(server.enabled, server.live.status);
		let configuration: ICopilotMcpCommandServer['configuration'];
		let configurationError: string | undefined;
		let sourceUri: string | undefined;
		if (source === 'user') {
			try {
				configuration = (await this._getUserMcpServers?.())?.[name];
			} catch (error) {
				configurationError = getErrorMessage(error);
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to read launch configuration for MCP server '${name}'`, error);
			}
			sourceUri = configuration?.sourcePath
				? URI.file(configuration.sourcePath).toString()
				: provenance.sourceUri;
		} else if (source !== 'builtin' && source !== 'managed') {
			const pluginSource = this._mcpCustomizations.pluginMcpServerSources?.get(name);
			const definition = this._appliedSnapshot.plugins
				.filter(plugin => source !== 'plugin' || (pluginSource !== undefined && plugin.sourceUri?.toString() === pluginSource))
				.flatMap(plugin => plugin.mcpServers.filter(candidate => source === 'plugin' || !plugin.disabledMcpServers?.includes(candidate.name)))
				.findLast(candidate => candidate.name === name && (source === 'plugin' || isMcpServerExplicitlyProjected(candidate)));
			if (definition) {
				configuration = toCopilotMcpServerConfiguration(definition.configuration, definition.configuration.type === 'stdio'
					? resolveMcpServerWorkingDirectory(definition.configuration.cwd, definition.defaultCwd) : undefined);
				sourceUri = definition.uri.toString();
			} else if (source !== 'plugin' && !this._launchPlan.isEphemeral) {
				const rootConfiguration = this._appliedSnapshot.mcpServers[name];
				if (rootConfiguration) {
					configuration = toCopilotMcpServerConfiguration(rootConfiguration);
				}
			}
		}
		const tools = enabled && server.live.status === 'connected' && server.live.toolsLoaded !== false
			? (await this._wrapper.session.rpc.mcp.listTools({ serverName: name })).tools
			: undefined;
		return { ...server, source, enabled, configuration, configurationError, sourceUri, tools };
	}

	private _noteMcpSdkStatus(serverName: string, status: SdkMcpServerStatus): void {
		if (this._mcpSdkStatus.get(serverName) === 'connected' && status !== 'connected') {
			this._mcpToolsLoaded.delete(serverName);
			this._mcpRoutingConnectionCalls.delete(serverName);
		}
		this._mcpSdkStatus.set(serverName, status);
	}

	/** Promotes a connected server from Starting to Ready once its current connection has loaded tools. */
	private _markMcpToolsLoaded(serverName: string): void {
		if (this._store.isDisposed) {
			return;
		}
		if (this._mcpAwaitingOAuthReconnect.delete(serverName)) {
			this._noteMcpSdkStatus(serverName, 'connected');
		} else if (this._mcpToolsLoaded.has(serverName)) {
			return;
		}
		this._mcpToolsLoaded.add(serverName);
		if (this._mcpSdkStatus.get(serverName) !== 'connected') {
			return;
		}
		const server = this._toSdkMcpServer({
			name: serverName,
			status: 'connected',
			enabled: this._mcpConfiguredEnablement.get(serverName),
		});
		this._mcpCustomizations.applyOne(server);
		void this._refreshMcpToolRoutingCache(serverName).catch(error => {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh MCP tool routing metadata for '${serverName}'`, error);
		});
	}

	private _applyMcpServerList(servers: McpServer[]): void {
		const serverNames = new Set(servers.map(server => server.name));
		const unconfiguredConnectorServers = this._unconfiguredCopilotConnectorServers(serverNames);
		for (const server of unconfiguredConnectorServers) {
			serverNames.add(server.name);
		}
		for (const serverName of this._lastMcpAuthRequirements.keys()) {
			if (!serverNames.has(serverName)) {
				this._lastMcpAuthRequirements.delete(serverName);
			}
		}
		const provenance = new Map<string, Pick<McpServer, 'source' | 'sourcePlugin' | 'url'>>(servers.map(server => [server.name, { source: server.source, sourcePlugin: server.sourcePlugin, url: server.url }]));
		for (const { name } of unconfiguredConnectorServers) {
			const previous = this._mcpInventoryProvenance.get(name);
			if (previous) {
				provenance.set(name, previous);
			}
		}
		this._mcpInventoryProvenance = provenance;
		const sdkServers = [...servers.map(server => this._toSdkMcpServer(server)), ...unconfiguredConnectorServers];
		this._mcpCustomizations.applyAll(sdkServers);
		for (const server of servers) {
			if (server.enabled === undefined) {
				continue;
			}
			this._mcpConfiguredEnablement.set(server.name, server.enabled);
		}
		for (const name of this._mcpConfiguredEnablement.keys()) {
			if (!serverNames.has(name)) {
				this._mcpConfiguredEnablement.delete(name);
			}
		}
	}

	/**
	 * Connector servers this session still owns but the configured inventory omits: the runtime lists a Connector
	 * without a live server configuration (`not_configured`, such as one that failed to authorize) only through status
	 * events, which it does not repeat. Keeps such a published server, settled as stopped unless it reports an error
	 * or needs authentication, so a later inventory read does not remove it from the session.
	 */
	private _unconfiguredCopilotConnectorServers(listed: ReadonlySet<string>): ISdkMcpServer[] {
		const out: ISdkMcpServer[] = [];
		for (const [name, connector] of this._copilotConnectorServers) {
			const state = listed.has(name) ? undefined : this._mcpCustomizations.stateForServer(name);
			if (state) {
				const settled = state.kind === McpServerStatus.Error || state.kind === McpServerStatus.AuthRequired || state.kind === McpServerStatus.Stopped;
				out.push({ name, displayName: connector.displayName, state: settled ? state : { kind: McpServerStatus.Stopped } });
			}
		}
		return out;
	}

	/** Promotes a delivered OAuth token to Starting, then refreshes inventory without treating it as Ready. */
	private _handleMcpOAuthCompleted(requestId: string, outcome: 'token' | 'cancelled'): void {
		if (this._store.isDisposed) {
			return;
		}
		const match = [...this._lastMcpAuthRequirements.entries()].find(([, requirement]) => requirement.requestId === requestId);
		if (!match) {
			return;
		}
		const [serverName, requirement] = match;
		if (outcome !== 'token') {
			this._disableMcpTokenCompletion(serverName, requestId);
			this._mcpRoutingActivations.get(serverName)?.cancellation.cancel();
			return;
		}
		if (!requirement.acceptsTokenCompletion || this._hasPendingMcpAuthentication(serverName) || this._mcpCustomizations.stateForServer(serverName)?.kind !== McpServerStatus.AuthRequired) {
			return;
		}
		this._mcpLifecycleVersion++;
		this._disableMcpTokenCompletion(serverName, requestId);
		// The reconnect is a new connection; tools from an earlier connection or a cached snapshot no longer count.
		this._mcpToolsLoaded.delete(serverName);
		this._mcpAwaitingOAuthReconnect.add(serverName);
		this._mcpCustomizations.applyOne({
			name: serverName,
			state: { kind: McpServerStatus.Starting },
			allowAuthRequiredToStarting: true,
		});
		void this._refreshMcpServersFromRpc().catch(error => {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to refresh MCP server inventory after OAuth token delivery`, error);
		});
	}

	/**
	 * Logs a full MCP inventory snapshot ({@link _logMcpServerLifecycle} per
	 * server), then forgets the dedup entry for any server that dropped out of
	 * the snapshot so a later re-add re-logs its arrival.
	 */
	private _logMcpServersSnapshot(servers: readonly IMcpLifecycleLogInfo[], origin: McpLifecycleOrigin): void {
		const seen = new Set<string>();
		for (const server of servers) {
			seen.add(server.name);
			this._logMcpServerLifecycle({ ...server, origin });
		}
		for (const name of [...this._lastLoggedMcpStatus.keys()]) {
			if (!seen.has(name)) {
				this._lastLoggedMcpStatus.delete(name);
			}
		}
	}

	/**
	 * Emits a single structured MCP lifecycle log record for `server`,
	 * deduplicated by SDK status so an unchanged re-report stays quiet. Failed
	 * servers log at `error` (carrying the failure text in the body and an
	 * `errorType` attribute); every other transition logs at `info`. Records
	 * flow through {@link ILogService} to the agent host's OTLP log stream.
	 */
	private _logMcpServerLifecycle(server: IMcpLifecycleLogInfo & { readonly origin: McpLifecycleOrigin }): void {
		if (this._lastLoggedMcpStatus.get(server.name) === server.status) {
			return;
		}
		this._lastLoggedMcpStatus.set(server.name, server.status);

		const state = this._toSdkMcpServer({
			name: server.name,
			status: server.status,
			error: server.error,
		}).state;
		const attributes: Record<string, OtelAttributeValue> = {
			mcpEvent: server.origin,
			mcpServer: server.name,
			mcpStatus: server.status,
			mcpState: state.kind,
		};
		if (server.source) { attributes.mcpSource = server.source; }
		if (server.transport) { attributes.mcpTransport = server.transport; }
		if (server.pluginName) { attributes.mcpPlugin = server.pluginName; }
		if (server.pluginVersion) { attributes.mcpPluginVersion = server.pluginVersion; }
		if (state.kind === McpServerStatus.Error) { attributes.errorType = state.error.errorType; }

		const detail = server.error ? `: ${server.error}` : '';
		const message = `[Copilot:${this.sessionId}] MCP server '${server.name}' ${server.status} (${state.kind})${detail}`;
		if (server.status === 'failed') {
			this._logService.error(message, new OtelData(attributes));
		} else {
			this._logService.info(message, new OtelData(attributes));
		}
	}

	private _setToolCallUiMeta(meta: Mutable<IToolCallMeta>, resourceUri: string | undefined, mcpServerName: string | undefined): void {
		if (!resourceUri) {
			return;
		}
		const ui: Mutable<IToolCallUiMeta> = { resourceUri };
		if (mcpServerName) {
			const channel = this._mcpCustomizations.channelForServer(mcpServerName);
			if (channel !== undefined) {
				ui.channel = channel;
			}
		}
		meta.ui = ui;
	}

	/**
	 * Broadcasts `notifications/tools/list_changed` for every MCP server
	 * currently in the `Ready` state. The SDK's `session.tools_updated`
	 * event is a coarse "tools refreshed" hint that doesn't identify
	 * which server changed, so we fan out to all ready channels. Clients
	 * are expected to refetch `tools/list` on each notification.
	 */
	private _fireMcpToolsListChanged(): void {
		for (const { channel } of this._mcpCustomizations.readyChannels()) {
			this._onMcpNotification.fire({
				channel,
				method: 'notifications/tools/list_changed',
			});
		}
	}

	/** Snapshot of MCP servers that have no plugin-derived child entry. */
	topLevelMcpCustomizations() {
		return this._mcpCustomizations.topLevelCustomizations();
	}

	mcpServerOwners(): ReadonlyMap<string, string> | undefined {
		return this._mcpCustomizations.pluginMcpServerSources;
	}

	/**
	 * Translates SDK status, preserving actionable authentication while a callback is pending.
	 */
	private _toSdkMcpServer(server: McpServer): ISdkMcpServer {
		const hasPendingAuthentication = this._hasPendingMcpAuthentication(server.name);
		return {
			name: server.name,
			displayName: this._copilotConnectorServers.get(server.name)?.displayName,
			state: this._translateSdkMcpStatus(server.name, server.status, server.error, hasPendingAuthentication),
			...(!hasPendingAuthentication && (server.status === 'pending' || server.status === 'connected') ? { allowAuthRequiredToStarting: true } : {}),
			enabled: getEffectiveMcpServerEnablement(server.enabled, server.enabled === undefined ? server.status : server.live?.status),
		};
	}

	/**
	 * Derives where a server is configured from the latest inventory, the user configuration file and the
	 * plugins in this session's client snapshot. Pure with respect to that state; never reads published output.
	 */
	private _resolveMcpServerProvenance(serverName: string, pluginMcpServerSources: ReadonlyMap<string, string>, reported = this._mcpInventoryProvenance.get(serverName)): IMcpServerProvenance {
		const source = reported?.source
			?? (reported?.sourcePlugin || pluginMcpServerSources.has(serverName) ? 'plugin'
				: Object.hasOwn(this._userMcpServers, serverName) ? 'user'
					: undefined);
		return {
			source,
			sourcePlugin: reported?.sourcePlugin,
			sourceUri: source === 'user'
				? URI.joinPath(this._copilotHomeService.home, 'mcp-config.json').toString()
				: undefined,
		};
	}

	/** Translates SDK state while retaining the most recent challenge metadata for `needs-auth`. */
	private _translateSdkMcpStatus(name: string, status: SdkMcpServerStatus, error: string | undefined, hasPendingAuthentication: boolean): McpServerState {
		switch (status) {
			case 'pending':
			case 'connected': {
				const previous = this._mcpCustomizations.stateForServer(name);
				if (hasPendingAuthentication && previous?.kind === McpServerStatus.AuthRequired) {
					return previous;
				}
				if (status === 'connected' && this._mcpToolsLoaded.has(name)) {
					return { kind: McpServerStatus.Ready };
				}
				return { kind: McpServerStatus.Starting, blocking: previous?.kind === McpServerStatus.Starting ? previous.blocking ?? true : true };
			}
			case 'failed': {
				const connector = this._copilotConnectorServers.get(name);
				const recovery = connector && copilotConnectorRecoveryAction(error);
				if (connector && recovery) {
					// The Connector's own connection is broken or missing: the client restores it, no token can.
					return {
						kind: McpServerStatus.AuthRequired,
						reason: recovery === 'reconnect' ? McpAuthRequiredReason.Expired : McpAuthRequiredReason.Required,
						resource: { resource: this._mcpInventoryProvenance.get(name)?.url ?? name, resource_name: connector.displayName },
					};
				}
				return {
					kind: McpServerStatus.Error,
					error: {
						errorType: 'mcp-server-failed',
						message: error ?? 'MCP server failed to start',
					},
				};
			}
			case 'needs-auth': {
				const previous = this._mcpCustomizations.stateForServer(name);
				if (hasPendingAuthentication && previous?.kind === McpServerStatus.AuthRequired) {
					return previous;
				}
				const auth = this._lastMcpAuthRequirements.get(name)?.auth ?? this._copilotConnectorAuthRequirement(name);
				return auth ? { kind: McpServerStatus.AuthRequired, ...auth } : { kind: McpServerStatus.Starting };
			}
			case 'disabled':
			case 'not_configured':
				this._lastMcpAuthRequirements.delete(name);
				return { kind: McpServerStatus.Stopped };
			default:
				return { kind: McpServerStatus.Stopped };
		}
	}

	/**
	 * A runtime that classifies a Connector scope failure reports it on the Connector status instead of asking for
	 * an MCP token, so describe the requirement for a Connector-owned server that needs authentication.
	 */
	private _copilotConnectorAuthRequirement(serverName: string): McpAuthRequirement | undefined {
		const connector = this._copilotConnectorServers.get(serverName);
		if (!connector || !this._copilotConnectorAuthorizationRequired) {
			return undefined;
		}
		return {
			reason: McpAuthRequiredReason.InsufficientScope,
			resource: {
				resource: this._mcpInventoryProvenance.get(serverName)?.url ?? serverName,
				resource_name: connector.displayName,
				scopes_supported: [copilotConnectorsScope],
			},
			requiredScopes: [copilotConnectorsScope],
		};
	}

	/**
	 * Translates the SDK's three-mode space (`interactive` / `plan` /
	 * `autopilot`) to AHP's `mode` axis of this chat:
	 *
	 *  - SDK `plan` → AHP `mode='plan'`.
	 *  - SDK `interactive` → AHP `mode='interactive'`.
	 *  - SDK `autopilot` → AHP `mode='autopilot'`.
	 *
	 * Autopilot lives on the `mode` axis; the orthogonal `autoApprove` axis
	 * (Default / Bypass) is left untouched so the user's chosen
	 * approval level is preserved across SDK mode transitions.
	 *
	 * Patches that already match the current AHP values are still
	 * dispatched (the reducer is a no-op in that case) but written values
	 * propagate to all subscribed clients via `chat/configChanged` (or
	 * `session/configChanged` when the session's schema has no per-chat mode).
	 */
	private _syncAhpConfigFromSdkMode(sdkMode: CopilotSdkMode): void {
		const patch: Record<string, unknown> = {};
		switch (sdkMode) {
			case 'plan':
				patch[SessionConfigKey.Mode] = 'plan';
				break;
			case 'autopilot':
				patch[SessionConfigKey.Mode] = 'autopilot';
				break;
			case 'interactive':
				patch[SessionConfigKey.Mode] = 'interactive';
				break;
		}
		this._configurationService.updateChatConfig(this._configWriteTarget(), patch);
	}

	/**
	 * Handles the CLI's `exitPlanMode.request` RPC by surfacing it as a
	 * {@link ChatInputRequest} and awaiting the client's response. The
	 * resolved {@link CopilotExitPlanModeResponse} flows back to the CLI, which
	 * calls `session.respondToExitPlanMode` internally — that resumes the
	 * paused `exit_plan_mode` tool call and (on accept) updates the SDK's
	 * `currentMode` so the model can continue with implementation.
	 */
	private async _handleExitPlanModeRequest(data: ExitPlanModeRequest, _invocation: { sessionId: string }): Promise<CopilotExitPlanModeResponse> {
		const turnId = this._currentTurn.value?.id;
		if (!turnId) {
			this._logService.warn(`[Copilot:${this.sessionId}] Rejecting plan review request without an active turn`);
			return { approved: false };
		}
		const requestId = generateUuid();
		const questionId = generateUuid();
		this._logService.info(`[Copilot:${this.sessionId}] exitPlanMode.request: rpcId=${requestId}, actions=[${data.actions.join(',')}], recommended=${data.recommendedAction}`);

		let planPath: string | null = null;
		try {
			const planRead = await this._wrapper.session.rpc.plan.read();
			planPath = planRead.path ?? null;
		} catch (err) {
			this._logService.warn(`[Copilot:${this.sessionId}] rpc.plan.read failed for exit_plan_mode: ${err instanceof Error ? err.message : String(err)}`);
		}
		if (this._currentTurn.value?.id !== turnId) {
			this._logService.warn(`[Copilot:${this.sessionId}] Rejecting plan review request after its turn ended`);
			return { approved: false };
		}

		const options = data.actions.map(actionId => {
			const desc = getPlanActionDescription(actionId);
			return {
				id: actionId,
				label: desc?.label ?? actionId,
				description: desc?.description,
				recommended: actionId === data.recommendedAction,
			};
		});

		const actions: IAgentHostPlanReviewAction[] = options.map(option => ({
			id: option.id,
			label: option.label,
			...(option.description ? { description: option.description } : {}),
			...(option.recommended ? { default: true } : {}),
		}));

		const inputRequest: ChatInputRequestWithPlanReview = withChatInputRequestPurpose({
			id: requestId,
			planReview: {
				title: localize('agentHost.planReview.title', "Review Plan"),
				content: data.summary || localize('agentHost.planReview.fallbackSummary', "A plan is ready for review."),
				actions,
				canProvideFeedback: true,
				answerQuestionId: questionId,
				...(planPath ? { planUri: copilotSdkPathToUri(this._pathMapper, planPath).toString() } : {}),
			},
			questions: [{
				kind: ChatInputQuestionKind.SingleSelect,
				id: questionId,
				title: localize('agentHost.planReview.title', "Review Plan"),
				message: localize('agentHost.planReview.questionMessage', "How would you like to proceed?"),
				required: true,
				options,
				allowFreeformInput: true,
			}],
		}, ChatInputRequestPurpose.PlanReview);

		const pendingPlanReview = this._pendingPlanReviews.register(requestId, {
			actions: data.actions,
			recommendedAction: data.recommendedAction,
			questionId,
		});
		this._nextActionPrediction?.linkRequest(data.requestId, requestId, 'exit_plan_mode', [questionId]);

		this._onDidSessionProgress.fire({
			kind: 'action',
			resource: this._chatChannelUri,
			action: {
				type: ActionType.ChatInputRequested,
				request: inputRequest,
			}
		});

		try {
			const decision = await pendingPlanReview;
			this._nextActionPrediction?.settleRequest(data.requestId);
			return decision;
		} catch (err) {
			this._logService.error(err, `[Copilot:${this.sessionId}] exitPlanMode.request handler failed: rpcId=${requestId}`);
			return { approved: false };
		}
	}

	/** Invalidates both history scopes when persisted events change, while coalescing idle reads within each scope. */
	private _subscribeForMemoInvalidation(store: DisposableStore = this._store): void {
		const wrapper = this._wrapper;
		const invalidate = () => this._invalidateMappedEvents();
		// New content appended to the log.
		store.add(wrapper.onUserMessage(invalidate));
		store.add(wrapper.onTurnStart(invalidate));
		store.add(wrapper.onMessage(invalidate));
		store.add(wrapper.onToolStart(invalidate));
		store.add(wrapper.onToolComplete(invalidate));
		store.add(wrapper.onSubagentStarted(invalidate));
		store.add(wrapper.onSubagentCompleted(invalidate));
		store.add(wrapper.onSubagentFailed(invalidate));
		store.add(wrapper.onTurnEnd(invalidate));
		store.add(wrapper.onSessionError(invalidate));
		// In-place rewrites of the persisted log.
		const rewritten = (e: { readonly agentId?: string }) => {
			invalidate();
			// A subagent's history is its own: the root agent's is as it was.
			if (!e.agentId) {
				this._onHistoryRewritten?.();
			}
		};
		store.add(wrapper.onSessionCompactionComplete(rewritten));
		store.add(wrapper.onSessionTruncation(rewritten));
		store.add(wrapper.onSessionSnapshotRewind(rewritten));
	}

	/**
	 * Emits `instructionsCollected` per user message.
	 * Attempts to match local chat's `ComputeAutomaticInstructions`
	 * emitter (`src/vs/workbench/contrib/chat/common/promptSyntax/computeAutomaticInstructions.ts`)
	 */
	private _subscribeForInstructionsCollectedTelemetry(store: DisposableStore = this._store): void {
		const wrapper = this._wrapper;
		const sessionId = this.sessionId;

		store.add(wrapper.onUserMessage(e => {
			// Skip subagent and SDK-injected messages (matches guard on this event above).
			if (e.agentId || isSyntheticUserMessage(e)) {
				return;
			}
			const clientContext = this._currentTurn.value?.clientContext;
			void (async () => {
				let sources;
				try {
					sources = (await wrapper.session.rpc.instructions.getSources()).sources;
				} catch (err) {
					this._logService.trace(`[Copilot:${sessionId}] Failed to fetch instruction sources for telemetry: ${getErrorMessage(err)}`);
					return;
				}

				let agentInstructionsCount = 0;
				let applyingInstructionsCount = 0;
				let referencedInstructionsCount = 0;
				let claudeMdCount = 0;
				for (const s of sources) {
					// The SDK marks copilot-instructions.md (home/repo) and root-level
					// AGENTS.md / CLAUDE.md / GEMINI.md as `home`/`repo`/`model`
					if (s.type === 'home' || s.type === 'repo' || s.type === 'model') {
						agentInstructionsCount++;
					}

					if (s.applyTo && s.applyTo.length > 0) {
						applyingInstructionsCount++;
					}

					if (s.type === 'child-instructions' || s.type === 'nested-agents') {
						referencedInstructionsCount++;
					}

					const lastSep = Math.max(s.sourcePath.lastIndexOf('/'), s.sourcePath.lastIndexOf('\\'));
					const filename = lastSep >= 0 ? s.sourcePath.slice(lastSep + 1) : s.sourcePath;
					if (filename === 'CLAUDE.md') {
						claudeMdCount++;
					}
				}

				type AgentHostInstructionsCollectedEvent = IAgentHostEventTelemetry & {
					provider: string;
					agentSessionId: string;
					isSubagentSession: boolean;
					totalInstructionsCount: number;
					agentInstructionsCount: number;
					applyingInstructionsCount: number;
					referencedInstructionsCount: number;
					claudeMdCount: number;
				};
				type AgentHostInstructionsCollectedClassification = IAgentHostEventClassification & {
					provider: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The Agent Host provider that emitted this event (e.g. copilotcli). Absent on local rows; use presence to distinguish AH from local.' };
					agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The Agent Host session identifier. Absent on local rows.' };
					isSubagentSession: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the emission was from a subagent session.' };
					totalInstructionsCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of instruction sources loaded by the Agent Host session.' };
					agentInstructionsCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of top-level agent instruction files (copilot-instructions.md, AGENTS.md, CLAUDE.md, GEMINI.md) among the loaded sources.' };
					applyingInstructionsCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of loaded instruction sources that carry an applyTo glob pattern. Semantic shift from the local field, which counts sources whose applyTo matched the current request context.' };
					referencedInstructionsCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of loaded instruction sources discovered transitively (child-instructions via subdirectory walk, or nested AGENTS.md). Semantic shift from the local field, which counts sources added via explicit <file> references in other instruction files.' };
					claudeMdCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of CLAUDE.md files among the loaded sources.' };
					owner: 'amunger';
					comment: 'Agent Host emission of agentHost.instructionsCollected. Carries the subset of the local shape that can be honestly (or close-analogously) computed from the SDK\'s InstructionSource list; other fields are intentionally omitted (see source comment).';
				};
				this._telemetryService.publicLog2<AgentHostInstructionsCollectedEvent, AgentHostInstructionsCollectedClassification>('agentHost.instructionsCollected', {
					...toInitiatorTelemetry(clientContext),
					provider: COPILOT_CLI_AGENT_PROVIDER_ID,
					agentSessionId: AgentSession.id(this.resourceUri),
					isSubagentSession: isSubagentSession(this.resourceUri),
					totalInstructionsCount: sources.length,
					agentInstructionsCount,
					applyingInstructionsCount,
					referencedInstructionsCount,
					claudeMdCount,
				});
			})().catch(err => {
				this._logService.trace(`[Copilot:${sessionId}] instructionsCollected telemetry failed: ${getErrorMessage(err)}`);
			});
		}));
	}

	private _publishActivity(source: CopilotActivitySource, activity: string | undefined): void {
		this._activities[source] = activity;
		const effectiveActivity = this._activities.fusion ?? this._activities.command ?? this._activities.localModel ?? this._activities.intent;
		if (effectiveActivity !== this._publishedActivity) {
			this._publishedActivity = effectiveActivity;
			this._emitAction({ type: ActionType.SessionActivityChanged, activity: effectiveActivity });
		}
	}

	private _clearActivity(): void {
		this._activities.intent = undefined;
		this._activities.command = undefined;
		this._activities.localModel = undefined;
		this._publishActivity('fusion', undefined);
	}

	/**
	 * Publishes plugin preparation as chat activity, like worktree creation
	 * progress. The progress row of a waiting request reads chat activity;
	 * session activity does not reach it. The activity belongs to the waiting
	 * turn: a new turn, admission, a failure, or the end or abort of that turn
	 * clears it, but a late abort or idle from an earlier turn does not.
	 */
	private _setManagedPluginActivity(activity: string | undefined): void {
		this._managedPluginActivity = activity;
		this._publishWaitActivity();
	}

	/**
	 * Shows a launch that waits on slow managed settings as chat activity, in
	 * the same progress row as plugin preparation and worktree creation, so a
	 * turn waiting for its session shows why instead of a separate notification.
	 */
	private _setManagedSettingsActivity(activity: string | undefined): void {
		this._managedSettingsActivity = activity;
		this._publishWaitActivity();
	}

	private _publishWaitActivity(): void {
		const activity = this._managedPluginActivity ?? this._managedSettingsActivity;
		if (activity !== this._publishedWaitActivity) {
			this._publishedWaitActivity = activity;
			this._emitAction({ type: ActionType.ChatActivityChanged, activity });
		}
	}

	/**
	 * Returns the current turn while its message has not been admitted yet.
	 * Plugins required by the organization are prepared before a message is
	 * admitted, but also before custom agent requests that can arrive outside
	 * a turn; only preparation a turn waits on belongs in its transcript.
	 */
	private _getManagedPluginAdmissionTurn(): CopilotTurn | undefined {
		const turn = this._currentTurn.value;
		return turn?.isPending ? turn : undefined;
	}

	/** Shows the plugin preparation message as the waiting turn's activity. */
	private _reportManagedPluginProgress(message: string): void {
		if (this._getManagedPluginAdmissionTurn()) {
			this._setManagedPluginActivity(message);
		}
	}

	/**
	 * Ends the plugin preparation activity and adds the failure to the
	 * waiting turn. The turn continues without the plugins that could not be
	 * prepared. A failure reported while no turn is waiting, for example
	 * after a background policy refresh, is shown when the next message is
	 * admitted, unless that message's own preparation reports a newer one.
	 */
	private _reportManagedPluginFailure(message: string): void {
		this._setManagedPluginActivity(undefined);
		const turn = this._getManagedPluginAdmissionTurn();
		if (!turn) {
			this._unshownManagedPluginFailure = message;
			return;
		}
		this._unshownManagedPluginFailure = undefined;
		this._emitManagedPluginFailure(turn, message);
	}

	/** Shows a plugin preparation failure that was reported while no turn was waiting. */
	private _showUnshownManagedPluginFailure(): void {
		const message = this._unshownManagedPluginFailure;
		const turn = this._getManagedPluginAdmissionTurn();
		if (message === undefined || !turn) {
			return;
		}
		this._unshownManagedPluginFailure = undefined;
		this._emitManagedPluginFailure(turn, message);
	}

	private _emitManagedPluginFailure(turn: CopilotTurn, message: string): void {
		// The failure belongs to the turn waiting for admission, not to a late
		// event of an aborted turn, so it must not be dropped after an abort.
		this._emitAction({
			type: ActionType.ChatResponsePart,
			turnId: turn.id,
			part: {
				kind: ResponsePartKind.SystemNotification,
				content: message,
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.ManagedPluginPreparationFailure,
					severity: AgentSystemNotificationSeverity.Warning,
				}),
			},
		}, undefined, true);
	}

	/**
	 * Shows a hook notice where it happened: in its subagent's chat, or in the
	 * root turn. A root notice reported while no turn can show it, such as
	 * between turns or after a cancellation, is shown in the next sent turn
	 * instead of being lost.
	 */
	private _showHookNotice(part: SystemNotificationResponsePart, e: { readonly agentId?: string }): void {
		const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
		if (parentToolCallId) {
			this._emitAction({ type: ActionType.ChatResponsePart, turnId: this._turnId, part }, parentToolCallId);
			return;
		}
		// A failure from an unknown subagent is still shown, in the root chat.
		const turn = this._currentTurn.value;
		if (turn && (turn.isPending || !this._dropLateRootTurnEvents)) {
			this._emitAction({ type: ActionType.ChatResponsePart, turnId: turn.id, part }, undefined, true);
			return;
		}
		this._unshownHookFailures.push(part);
	}

	/**
	 * Shows the reason a hook blocked a turn's prompt in that turn, while it is
	 * still the active turn. The block names the runtime request it belongs to,
	 * which for a steering message is the running turn's request, so it is
	 * shown only on a turn whose own prompt never reached the runtime as a
	 * `user.message`: a blocked prompt is never echoed.
	 */
	private _showPromptBlock(turn: CopilotTurn, reason: string): void {
		if (turn !== this._currentTurn.value || turn.hasUserMessage) {
			this._logService.warn(`[Copilot:${this.sessionId}] Not showing a hook's prompt block on turn ${turn.id}: it is not this turn's own prompt, or the turn has ended`);
			return;
		}
		this._forgetHostInstructionsHandOut();
		this._emitAction({ type: ActionType.ChatResponsePart, turnId: turn.id, part: createPromptBlockedNotification(reason) }, undefined, true);
	}

	/** Shows root hook failures that were reported while no turn could show them. */
	private _showUnshownHookFailures(): void {
		const turn = this._currentTurn.value;
		if (!turn) {
			return;
		}
		for (const part of this._unshownHookFailures.splice(0)) {
			this._emitAction({ type: ActionType.ChatResponsePart, turnId: turn.id, part }, undefined, true);
		}
	}

	private _emitFusionProgress(update: ICopilotFusionProgressUpdate, trustedRootTurn = false): void {
		const turn = this._currentTurn.value;
		if (!turn) {
			return;
		}
		if (update.part) {
			this._beginToolCallRound(undefined);
			this._emitAction({ type: ActionType.ChatResponsePart, turnId: turn.id, part: update.part }, undefined, trustedRootTurn);
		}
		if (update.phase) {
			const { toolCall, isNew, presentation } = update.phase;
			if (isNew && !this._dropLateRootTurnEvents) {
				this._fusionPhases.set(toolCall.toolCallId, { label: toolCall.displayName, presentation });
			}
		}
		if (update.phase?.presentation === 'childChat') {
			const { toolCall, isNew } = update.phase;
			if (isNew) {
				this._beginToolCallRound(undefined);
				this._emitAction({
					type: ActionType.ChatToolCallStart, turnId: turn.id, toolCallId: toolCall.toolCallId,
					toolName: toolCall.toolName, displayName: toolCall.displayName, _meta: toolCall._meta,
				}, undefined, trustedRootTurn);
			}
			// A terminal event can be the first observation of a phase. It still
			// needs to enter Running before Complete; repeat Ready refreshes live metadata.
			if (isNew || toolCall.status === ToolCallStatus.Running) {
				this._emitAction({
					type: ActionType.ChatToolCallReady, turnId: turn.id, toolCallId: toolCall.toolCallId,
					invocationMessage: toolCall.invocationMessage, confirmed: ToolCallConfirmationReason.NotNeeded,
					_meta: toolCall._meta,
				}, undefined, trustedRootTurn);
			}
			if (toolCall.status === ToolCallStatus.Completed) {
				this._emitAction({
					type: ActionType.ChatToolCallComplete, turnId: turn.id, toolCallId: toolCall.toolCallId,
					result: { success: toolCall.success, pastTenseMessage: toolCall.pastTenseMessage, content: toolCall.content },
					_meta: toolCall._meta,
				}, undefined, trustedRootTurn);
			}
		}
		this._publishActivity('fusion', update.activity);
	}

	private _recordHostSdkTurn(sdkTurnId: string, hostTurnId: string): void {
		const previous = this._hostTurnIdsBySdkTurnId.get(sdkTurnId);
		if (previous !== undefined && previous !== hostTurnId) {
			this._reassignedFusionSdkTurnIds.add(sdkTurnId);
		}
		this._hostTurnIdsBySdkTurnId.set(sdkTurnId, hostTurnId);
		for (const event of this._pendingFusionEvents.splice(0)) {
			this._acceptFusionEvent(event);
		}
	}

	private _clearPendingFusionEvents(): void {
		for (const event of this._pendingFusionEvents) {
			// Abandoned correlations must not be revived by a later request's SDK mapping.
			this._fusionEventTurnIds.set(getFusionEventKey(event), this._turnId);
		}
		this._pendingFusionEvents.length = 0;
	}

	private _recordTurnInteraction(interactionId: string): void {
		const turn = this._currentTurn.value;
		if (turn) {
			turn.interactionIds.add(interactionId);
			this.turnInteractionCorrelation.record(turn.id, interactionId);
		}
	}

	private _clearProvisionalFusionState(): void {
		this._provisionalFusionToolStarts.clear();
		this._surfacedProvisionalFusionToolCallIds.clear();
		this._shownProvisionalFusionMessageIds.clear();
		this._shownFusionReasoning.clear();
		this._streamedFusionPhaseOutput.clear();
		this._provisionalFusionTaskCompletions.clear();
		this._pendingFusionMessageChunks.clear();
		this._provisionalInlineFusionMessageChunks.clear();
	}

	/**
	 * Shows the root agent's pending `task_complete` summary as the runtime reported it:
	 * a blocked or continued task is not reported as complete.
	 */
	private _reportTaskCompletion(review: TaskCompletionReview): void {
		const pending = this._pendingTaskCompletion;
		this._pendingTaskCompletion = undefined;
		if (!pending || pending.turnId !== this._turnId || this._shouldDropLateRootTurnEvent('session.task_complete', true)) {
			return;
		}
		const summary = getTaskCompleteMarkdown(pending.parameters, pending.toolOutput, review);
		if (summary) {
			this._markRootAnswer();
			this._emitAction({
				type: ActionType.ChatResponsePart,
				turnId: pending.turnId,
				part: { kind: ResponsePartKind.Markdown, id: generateUuid(), content: summary },
			});
		}
	}

	private _openFusionPhaseChat(toolCallId: string, label: string): void {
		if (this._fusionPhaseChats.has(toolCallId)) {
			return;
		}
		this._fusionPhaseChats.add(toolCallId);
		// Reopening supersedes a close still waiting on its drain.
		this._pendingFusionPhaseChatCloses.delete(toolCallId);
		// Usually opened after the phase tile completed, so the host's Subagent discovery block is rejected; clients follow the chat catalog, and restore links it.
		this._emitProgress({
			kind: 'subagent_started',
			chat: this._chatChannelUri,
			toolCallId,
			agentName: COPILOT_FUSION_PHASE_AGENT_NAME,
			agentDisplayName: label,
			taskDescription: label,
			subagentKind: 'fusionPhase',
			model: this._fusionProgress.getPhaseModel(toolCallId),
		});
	}

	/**
	 * Ends a phase's streamed thinking when the phase ends, in the scope it streamed into; a fallback phase streams elsewhere.
	 * An inline phase streams into the response, so only reasoning it left unfinished there is ended.
	 */
	private _finishFusionPhaseReasoning(phaseToolCallId: string): void {
		const streamed = this._streamedFusionPhaseOutput.get(phaseToolCallId);
		this._streamedFusionPhaseOutput.delete(phaseToolCallId);
		if (this._fusionPhases.get(phaseToolCallId)?.presentation !== 'inline') {
			this._reasoningTiming.finish(phaseToolCallId);
		} else if (streamed?.hasReasoning) {
			this._reasoningTiming.finish(undefined);
		}
	}

	/** Cancellation closes these chats as cancelled, so an abort only drops local routing. */
	private _forgetFusionPhaseChats(): void {
		this._fusionPhases.clear();
		this._fusionPhaseChats.clear();
		this._pendingFusionPhaseChatCloses.clear();
	}

	private _completeFusionPhaseChats(): void {
		if (this._fusionPhaseChats.size === 0) {
			return;
		}
		const toolCallIds = [...this._fusionPhaseChats];
		this._fusionPhaseChats.clear();
		const generation = ++this._fusionPhaseChatCloseGeneration;
		for (const toolCallId of toolCallIds) {
			// A closed chat receives no later output to end its thinking, so end it before the chat closes.
			this._reasoningTiming.finish(toolCallId);
			this._reasoningTiming.clear(toolCallId);
			this._pendingFusionPhaseChatCloses.set(toolCallId, generation);
		}
		const complete = () => {
			if (this._store.isDisposed) {
				return;
			}
			for (const toolCallId of toolCallIds) {
				// Only the latest close for a chat may fire; a reopen or a newer close has taken over.
				if (this._pendingFusionPhaseChatCloses.get(toolCallId) !== generation) {
					continue;
				}
				this._pendingFusionPhaseChatCloses.delete(toolCallId);
				this._emitProgress({ kind: 'subagent_completed', chat: this._chatChannelUri, toolCallId });
			}
		};
		// File-edit completions settle asynchronously and must land before their phase chat closes.
		const turn = this._currentTurn.value;
		if (turn?.hasPendingToolCompletions) {
			void turn.drainToolCompletions().then(complete, complete);
		} else {
			complete();
		}
	}

	/**
	 * Promotes a held-back provisional Fusion tool start into the transcript
	 * because the user or the client has to act on it. Returns false when
	 * the tool call is not a held-back provisional start.
	 */
	private _surfaceProvisionalFusionToolCall(toolCallId: string, synthesized = false): boolean {
		const start = this._provisionalFusionToolStarts.get(toolCallId);
		if (!start || this._activeToolCalls.has(toolCallId) || !this._surfaceProvisionalFusionToolStart) {
			return false;
		}
		this._provisionalFusionToolStarts.delete(toolCallId);
		this._surfacedProvisionalFusionToolCallIds.add(toolCallId);
		this._logService.info(synthesized
			? `[Copilot:${this.sessionId}] Surfacing client tool whose start Fusion staged: ${toolCallId} (${start.data.toolName})`
			: `[Copilot:${this.sessionId}] Surfacing provisional Fusion tool call: ${toolCallId}`);
		this._surfaceProvisionalFusionToolStart(start);
		return true;
	}

	/** Holds a client tool's ready until the permission flow or its SDK handler releases it. */
	private _holdClientToolReady(toolCallId: string, ready: ChatToolCallReadyAction, parentToolCallId: string | undefined): void {
		const wait = this._clientToolReadyWaits.get(toolCallId);
		if (wait === 'handler') {
			this._releaseClientToolReady(toolCallId, ready, parentToolCallId);
		} else if (wait === undefined) {
			this._clientToolReadyWaits.set(toolCallId, { ready, parentToolCallId });
		}
	}

	/**
	 * The runtime invokes a client tool's SDK handler only after authorizing the call. When no
	 * permission request ran, nothing else will emit the held ready, so the client would never run it.
	 */
	private _releaseClientToolReadyForHandler(toolCallId: string): void {
		const wait = this._clientToolReadyWaits.get(toolCallId);
		if (typeof wait === 'object') {
			this._releaseClientToolReady(toolCallId, wait.ready, wait.parentToolCallId);
		} else if (wait === undefined && !this._activeToolCalls.has(toolCallId)) {
			this._clientToolReadyWaits.set(toolCallId, 'handler');
		}
	}

	private _releaseClientToolReady(toolCallId: string, ready: ChatToolCallReadyAction, parentToolCallId: string | undefined): void {
		this._clientToolReadyWaits.delete(toolCallId);
		this._logService.info(`[Copilot:${this.sessionId}] Runtime authorized client tool call ${toolCallId} without a permission request; marking it ready`);
		this._emitAction(ready, parentToolCallId);
	}

	/**
	 * A client tool only runs once the client sees its start. Fusion stages the
	 * phase's `tool.execution_start` until commit, so without this the SDK
	 * handler, the client, and the runtime all wait on each other.
	 */
	private _surfaceUnobservedClientToolStart(invocation: ToolInvocation): void {
		const { toolCallId } = invocation;
		if (this._pendingClientToolCalls.hasBufferedResult(toolCallId) || this._activeToolCalls.has(toolCallId) || this._surfaceProvisionalFusionToolCall(toolCallId) || this._fusionProgress.runningPhaseToolCallId === undefined) {
			return;
		}
		const args = invocation.arguments;
		this._provisionalFusionToolStarts.set(toolCallId, {
			type: 'tool.execution_start',
			id: generateUuid(),
			timestamp: new Date().toISOString(),
			parentId: null,
			ephemeral: true,
			data: { toolCallId, toolName: invocation.toolName, ...(isObject(args) ? { arguments: args as JsonValue } : {}) },
		});
		this._surfaceProvisionalFusionToolCall(toolCallId, true);
	}

	private _cancelFusionEvents(turnId = this._turnId): void {
		this._requiresFusionEventOwnership = true;
		if (turnId === this._turnId) {
			const turn = this._currentTurn.value;
			this._cancelledFusionTurn = turn?.id === turnId ? { turnId, clientContext: turn.clientContext, syntheticModel: this._fusionProgress.syntheticModel } : undefined;
			this._fusionTurnCancelled = true;
			this._hasFusionRootTurnBoundary = false;
			this._clearPendingFusionEvents();
		}
	}

	private _bufferFusionEvent(event: CopilotFusionEvent): void {
		if (this._pendingFusionEvents.length >= 256) {
			this._logService.trace(`[Copilot:${this.sessionId}] Fusion ownership buffer full; dropping ${event.type}`);
			return;
		}
		// Keep progress metadata, never private model output or provider error details.
		if (event.type === 'assistant.fusion_phase_completed') {
			this._pendingFusionEvents.push({
				...event,
				data: { ...event.data, content: '', verdict: event.data.verdict === 'accept' || event.data.verdict === 'reject' ? event.data.verdict : null },
			});
		} else if (event.type === 'assistant.fusion_phase_failed') {
			this._pendingFusionEvents.push({ ...event, data: { ...event.data, errorMessage: undefined } });
		} else {
			this._pendingFusionEvents.push(event);
		}
	}

	private _acceptFusionEvent(event: CopilotFusionEvent): void {
		const turn = this._currentTurn.value;
		if (event.agentId) {
			return;
		}
		// A finished workflow reports no new phases, even when it finishes after its turn was cancelled.
		if (event.type === 'session.fusion_completed') {
			this._completedFusionWorkflows.set(event.data.fusionId, true);
		}
		if (!turn || this._fusionTurnCancelled) {
			this._reportCancelledFusionPhase(event);
			return;
		}
		const key = getFusionEventKey(event);
		const sdkTurnId = getFusionEventSdkTurnId(event);
		let ownerTurnId = this._fusionEventTurnIds.get(key);
		if (ownerTurnId === undefined && sdkTurnId) {
			if (this._reassignedFusionSdkTurnIds.has(sdkTurnId)) {
				this._logService.trace(`[Copilot:${this.sessionId}] Ignoring Fusion event with ambiguous SDK turn ownership: ${event.type}`);
				return;
			}
			ownerTurnId = this._hostTurnIdsBySdkTurnId.get(sdkTurnId);
		}
		// Routing has no SDK turn ID: only a start observed after the root boundary may claim a new attempt.
		if (ownerTurnId === undefined && event.type === 'session.fusion_route_started' && this._hasFusionRootTurnBoundary) {
			ownerTurnId = turn.id;
		}
		if (ownerTurnId === undefined && this._requiresFusionEventOwnership) {
			if (sdkTurnId || this._pendingFusionEvents.some(pending => getFusionEventKey(pending) === key)) {
				this._bufferFusionEvent(event);
			} else {
				this._logService.trace(`[Copilot:${this.sessionId}] Ignoring Fusion event without request ownership after cancellation: ${event.type}`);
			}
			return;
		}
		this._fusionEventTurnIds.set(key, ownerTurnId ?? turn.id);
		if (ownerTurnId !== undefined && ownerTurnId !== turn.id) {
			this._logService.trace(`[Copilot:${this.sessionId}] Ignoring Fusion event for an earlier turn: ${event.type}`);
			this._reportCancelledFusionPhase(event);
			return;
		}
		if (this._shouldDropLateRootTurnEvent(event.type, true)) {
			return;
		}
		const update = this._fusionProgress.accept(event);
		if (update) {
			this._emitFusionProgress(update);
		}
		// `accept` drops repeated phase records and records for a finished workflow, so report only phases it accepted.
		if (update?.phase && (event.type === 'assistant.fusion_phase_completed' || event.type === 'assistant.fusion_phase_failed')) {
			this._finishFusionPhaseReasoning(getFusionPhaseToolCallId(event.data.fusionId, event.data.phaseId));
			this._reportFusionPhase(event, turn.id, turn.clientContext, this._fusionProgress.syntheticModel);
		}
		if (update?.phase && event.type === 'assistant.fusion_phase_completed' && event.data.conversationScope === 'review') {
			this._emitFusionReviewContent(event.data);
		}
	}

	/**
	 * A cancelled phase still bills its model calls, and its final record arrives after the abort that stops the
	 * progress view. Reports it only when its workflow belongs to the cancelled turn, so an earlier turn's late
	 * record stays dropped.
	 */
	private _reportCancelledFusionPhase(event: CopilotFusionEvent): void {
		const cancelled = this._cancelledFusionTurn;
		if (!cancelled || (event.type !== 'assistant.fusion_phase_completed' && event.type !== 'assistant.fusion_phase_failed')) {
			return;
		}
		if (this._completedFusionWorkflows.has(event.data.fusionId) || this._fusionEventTurnIds.get(getFusionEventKey(event)) !== cancelled.turnId) {
			return;
		}
		this._reportFusionPhase(event, cancelled.turnId, cancelled.clientContext, cancelled.syntheticModel);
	}

	private _reportFusionPhase(event: CopilotFusionPhaseEvent, turnId: string, clientContext: IAgentHostClientTelemetryContext, syntheticModel: string | undefined): void {
		const key = `${event.data.fusionId}:${event.data.phaseId}`;
		if (this._reportedFusionPhases.has(key)) {
			return;
		}
		this._reportedFusionPhases.set(key, true);
		reportCopilotFusionPhase(this._telemetryService, event, {
			syntheticModel,
			pattern: this._fusionProgress.getPattern(event.data.fusionId),
		}, createCopilotFailureCorrelation(this.resourceUri, this._chatChannelUri, turnId, this.sessionId, clientContext));
	}

	/** Review phases run as one tool-free model call, so their critique arrives only on completion. */
	private _emitFusionReviewContent(data: SessionEventPayload<'assistant.fusion_phase_completed'>['data']): void {
		const content = formatFusionReviewContent(data.content);
		const parentToolCallId = content !== undefined ? this._fusionPhaseParentToolCallId(undefined, data) : undefined;
		if (content === undefined || parentToolCallId === undefined) {
			return;
		}
		this._emitAction({
			type: ActionType.ChatResponsePart,
			turnId: this._turnId,
			part: { kind: ResponsePartKind.Markdown, id: generateUuid(), content },
		}, parentToolCallId);
	}

	/**
	 * Warns in the active turn that the BYOK proxy dropped tools to stay within
	 * the model's tool limit. The turn continues with the kept tools. The warning
	 * repeats only when the number of dropped tools changes.
	 */
	reportByokToolsCapped(requestedToolCount: number, sentToolCount: number): void {
		const turn = this._currentTurn.value;
		const droppedToolCount = requestedToolCount - sentToolCount;
		if (!turn || droppedToolCount <= 0 || droppedToolCount === this._reportedByokDroppedToolCount) {
			return;
		}
		this._reportedByokDroppedToolCount = droppedToolCount;
		this._emitAction({
			type: ActionType.ChatResponsePart,
			turnId: turn.id,
			part: {
				kind: ResponsePartKind.SystemNotification,
				content: localize(
					'agentHost.byokToolLimitExceeded',
					"The model only supports {0} tools, {1} tools were not provided to the model.",
					sentToolCount,
					droppedToolCount,
				),
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.ByokToolLimitExceeded,
					severity: AgentSystemNotificationSeverity.Warning,
				}),
			},
		});
	}

	/** `session.start`/`session.resume` fire before this session subscribes. A result superseded by a later model change resolves as unknown. */
	private _readCommittedAutoTier(wrapper: CopilotSessionWrapper): void {
		const result = new DeferredPromise<string | undefined>();
		const read = result.p;
		this._committedAutoTier = read;
		void (async () => {
			let tier: string | undefined;
			try {
				const current = await raceTimeout(wrapper.session.rpc.model.getCurrent(), AUTO_TIER_READ_TIMEOUT);
				tier = current && this._committedAutoTier === read && this._wrapper === wrapper ? getCommittedAutoTier(current.modelId, current.autoTier, this._launchPlan.autoTierSupport?.()) : undefined;
			} catch (error) {
				this._logService.trace(`[Copilot:${this.sessionId}] Failed to read the committed Auto tier: ${getErrorMessage(error)}`);
			}
			if (this._committedAutoTier === read) {
				this._committedAutoTier = tier;
			}
			await result.complete(tier);
		})();
	}

	private _subscribeToSdkEvents(store: DisposableStore = this._store): void {
		const wrapper = this._wrapper;
		const sessionId = this.sessionId;

		store.add(wrapper.onEvent(event => {
			const ownerTurnId = event.type === 'session.fusion_resolved' ? this._fusionEventTurnIds.get(getFusionEventKey(event)) : undefined;
			this._fusionRequestCorrelation.observe(event, ownerTurnId !== undefined && ownerTurnId !== this._turnId);
		}));
		store.add(wrapper.onFusionEvent(event => this._acceptFusionEvent(event)));

		store.add(wrapper.onUnhandledEvent(e => {
			if (e.type === 'session.binary_asset') {
				this._logService.trace(`[Copilot:${sessionId}] Binary asset received: ${e.data.mimeType}, ${e.data.byteLength} bytes`);
				return;
			}
			// Fusion handoffs/internal events can contain model-visible prompts,
			// including event types not yet represented in the SDK union.
			const loggedEvent = e.type.startsWith('session.fusion_') || e.type.startsWith('assistant.fusion_')
				? { type: e.type, id: e.id, timestamp: e.timestamp, parentId: e.parentId, ephemeral: e.ephemeral, agentId: e.agentId }
				: e;
			this._logService.trace(`[Copilot:${sessionId}] Unhandled SDK event: ${safeStringify(loggedEvent)}`);
		}));

		store.add(wrapper.onIndexedSearch(e => {
			const data = e.data.kind === 'startup' || e.data.kind === 'server_error'
				? (({ errorMessage: _, ...data }) => data)(e.data)
				: e.data;
			// Startup outcomes, state changes and server failures are rare and explain indexed-search load in
			// exported logs at the default level; per-update incremental progress stays at trace.
			const message = `[Copilot:${sessionId}] session.indexed_search: ${safeStringify(data)}`;
			if (data.kind === 'incremental') {
				this._logService.trace(message);
			} else {
				this._logService.info(message);
			}
		}));

		store.add(wrapper.onExtensionsLoaded(e => {
			if (wrapper.canvasRuntimeEnabled) {
				this._canvasExtensions = e.data.extensions;
				if (this._canvasPhase !== 'released') {
					this._invalidateCanvasRegistrySnapshot();
					this._markCanvasProjectionLive();
					this._publishSettledCanvasRegistry();
				}
			}
		}));

		store.add(wrapper.onCanvasRegistryChanged(() => {
			if (wrapper.canvasRuntimeEnabled && this._canvasPhase !== 'released') {
				this._invalidateCanvasRegistrySnapshot();
				this._markCanvasProjectionLive();
				this._publishCanvases();
				this._revalidateCanvasIcons();
			}
		}));

		store.add(wrapper.onUserMessage(e => {
			if (!e.agentId) {
				this._ignoredRestoredCanvasInstanceIds.clear();
			}
		}));

		// Only first opens emit recorded; opened also includes provider rehydration.
		store.add(wrapper.onCanvasRecorded(e => {
			if (!wrapper.canvasRuntimeEnabled || e.agentId) {
				return;
			}
			this._telemetryReporter.canvasOpened(
				'copilotcli',
				this._ownerSessionUri.toString(),
				this._canvasExtensions?.find(extension => extension.id === e.data.extensionId)?.source,
				this._currentTurn.value?.clientContext,
			);
		}));

		store.add(wrapper.onCanvasOpened(e => {
			if (!this._projectsCanvasEvent(wrapper, e.agentId)) {
				return;
			}
			const projected = this._canvasByInstanceId.has(e.data.instanceId);
			if (!projected && (this._canvasPhase !== 'live'
				|| this._ignoredRestoredCanvasInstanceIds.has(e.data.instanceId)
				|| this._deferredCanvasCloseInstanceIds.has(e.data.instanceId))) {
				return;
			}
			this._projectOpenedCanvas(e.data);
		}));

		store.add(wrapper.onCanvasClosed(e => {
			if (this._projectsCanvasEvent(wrapper, e.agentId)) {
				this._handleCanvasClosed(wrapper, e.data.instanceId);
			}
		}));

		store.add(wrapper.onCanvasUnavailable(e => {
			if (!this._projectsCanvasEvent(wrapper, e.agentId)) {
				return;
			}
			const projection = this._canvasByInstanceId.get(e.data.instanceId);
			if (!projection) {
				return;
			}
			const { uri, ...canvas } = projection.canvas;
			const unavailable: ICopilotCanvasProjection = {
				resource: projection.resource,
				canvas,
				...(projection.input !== undefined ? { input: projection.input } : {}),
				...(projection.iconPath !== undefined ? { iconPath: projection.iconPath } : {}),
			};
			this._canvasByInstanceId.set(canvas.instanceId, unavailable);
			if (uri !== undefined) {
				this._publishCanvasState(unavailable);
			}
		}));

		store.add(wrapper.onSessionStart(e => {
			this._logService.trace(`[Copilot:${sessionId}] Session started: model=${e.data.selectedModel ?? 'default'}, producer=${e.data.producer}`);
		}));

		store.add(wrapper.onSessionResume(e => {
			this._logService.trace(`[Copilot:${sessionId}] Session resumed: eventCount=${e.data.eventCount}`);
		}));

		store.add(wrapper.onSessionInfo(e => {
			const attributes: Record<string, OtelAttributeValue> = { infoType: e.data.infoType };
			if (e.data.tip) {
				attributes.tip = e.data.tip;
			}
			const message = `[Copilot:${sessionId}] [${e.data.infoType}]: ${e.data.message}`;
			const otelData = new OtelData(attributes);
			if (e.data.infoType === 'mcp' || e.data.infoType === MANAGED_PLUGINS_EVENT_TYPE) {
				this._logService.info(message, otelData);
			} else {
				this._logService.trace(message, otelData);
			}
			if (e.data.infoType === MANAGED_PLUGINS_EVENT_TYPE && !e.agentId) {
				this._reportManagedPluginProgress(e.data.message);
			}
			if (e.data.infoType === MANAGED_PLUGINS_COMPLETE_EVENT_TYPE && !e.agentId) {
				this._unshownManagedPluginFailure = undefined;
				this._slashCommandProvider.clearCache();
				this._onDidChangeRuntimePlugins.fire();
			}
		}));

		store.add(wrapper.onSessionWarning(e => {
			this._logService.warn(`[Copilot:${sessionId}] ${e.data.message}`, new OtelData({ warningType: e.data.warningType }));
			if (e.data.warningType === MANAGED_PLUGINS_EVENT_TYPE && !e.agentId) {
				this._reportManagedPluginFailure(e.data.message);
				// The runtime reports no completion when a plugin fails: the others are installed and the failed ones are now listed as not installed.
				this._slashCommandProvider.clearCache();
				this._onDidChangeRuntimePlugins.fire();
			}
			if (e.data.warningType === PROMPT_BLOCKED_WARNING_TYPE && !e.agentId && e.data.originatingMessageId) {
				const turn = this._currentTurn.value;
				if (turn?.sentMessageId === e.data.originatingMessageId) {
					this._showPromptBlock(turn, e.data.message);
				} else {
					// Its send may not have returned yet; a block for another request, such as a steering message, is never matched.
					this._earlyPromptBlock = { messageId: e.data.originatingMessageId, reason: e.data.message };
				}
			}
			// Shown only once that hook's hook.end follows directly; any other, such as a hook file that could not be loaded, is only logged.
			if (e.data.warningType === HOOK_WARNING_TYPE) {
				this._hookWarnings.hold(e, e.data.message);
			}
			// Sent after the hook ended, without naming it.
			if (e.data.warningType === HOOK_OUTPUT_WARNING_TYPE) {
				this._showHookNotice(createHookWarningNotification(undefined, e.data.message), e);
			}
			if (e.data.warningType === STATIC_CONTEXT_BLOCKED_WARNING_TYPE && !e.agentId && this._currentTurn.value) {
				this._currentTurn.value.staticContextBlocked = true;
			}
		}));

		store.add(wrapper.onSessionModelDeselected(e => {
			// While switching, the previous model's deselection is expected: the switch withdraws its provider.
			const switching = this._switchingToModel;
			const target = switching ?? this._requestedModel?.id;
			if (e.agentId || !target || !isModelSourceModelId(target) || (e.data.previousModel !== target && !target.endsWith(`/${e.data.previousModel}`))) {
				return;
			}
			this._logService.info(`[Copilot:${sessionId}] The runtime deselected ${e.data.previousModel} (${e.data.reason}); the next turn selects it again or fails`);
			if (switching !== undefined) {
				this._switchTargetDeselected = true;
				return;
			}
			this._appliedModelSelection = undefined;
			this._requestedModelDeselected = true;
			// The model source was withdrawn: a running turn must neither continue on another model nor keep calling
			// the withdrawn endpoint, so it ends with a resumable error. Aborting first drops the runtime's late events.
			if (this._currentTurn.value) {
				const stopped = this.abort();
				this.failActiveTurn({ errorType: 'modelSourceUnavailable', errorCode: AhpErrorCodes.ModelSourceUnavailable, message: localize('copilotAgentSession.modelSourceWithdrawn', "The model's provider was removed or its API key was revoked. Check the provider, or choose another model.") });
				stopped.catch(error => this._logService.warn(`[Copilot:${sessionId}] Failed to stop the turn of a withdrawn model`, error));
			}
		}));

		store.add(wrapper.onSessionModelChange(e => {
			this._logService.trace(`[Copilot:${sessionId}] Model changed: ${e.data.previousModel ?? '(none)'} -> ${e.data.newModel}`);
			const committedAutoTier = getCommittedAutoTier(e.data.newModel, e.data.autoTier, this._launchPlan.autoTierSupport?.());
			// The runtime omits `autoTier` on Auto-to-Auto changes that keep its committed preference.
			const keepsAutoTier = e.data.autoTier === undefined && isAutoModel(e.data.previousModel) && isAutoModel(e.data.newModel);
			if (e.agentId) {
				const parentToolCallId = this._parentToolCallIdForSubagentEvent(e);
				if (parentToolCallId) {
					if (e.data.previousModel !== e.data.newModel) {
						this._autoModeResolvedByToolCallId.delete(parentToolCallId);
					}
					if (committedAutoTier) {
						this._committedAutoTierBySubagentToolCallId.set(parentToolCallId, committedAutoTier);
					} else if (!keepsAutoTier) {
						this._committedAutoTierBySubagentToolCallId.delete(parentToolCallId);
					}
					this._updateSubagentModel(parentToolCallId, e.data.newModel);
				}
			} else {
				if (!keepsAutoTier) {
					if (e.data.autoTier === undefined && isAutoModel(e.data.newModel)) {
						this._readCommittedAutoTier(wrapper);
					} else {
						this._committedAutoTier = committedAutoTier;
					}
				}
				this._promptCacheRefreshGeneration++;
				if (e.data.previousModel !== e.data.newModel) {
					this._setPromptCacheState(undefined);
				}
				void this._refreshSessionUsageMetrics();
				this.refreshModelConfiguration();
			}
		}));

		store.add(wrapper.onManagedSettingsResolved(e => {
			if (!e.agentId) {
				void this._managedSettingsResolved.complete();
				this.refreshModelConfiguration();
			}
			this._logService.info(`[Copilot:${sessionId}] Managed settings resolved: source=${e.data.source}, managedKeys=${e.data.managedKeys.join(',') || '(none)'}, bypassPermissionsDisabled=${e.data.bypassPermissionsDisabled}, failClosed=${e.data.failClosed}`);
		}));

		store.add(wrapper.onManagedSettingsEnforced(e => {
			this._logService.warn(`[Copilot:${sessionId}] Managed settings enforced: action=${e.data.action}, setting=${e.data.setting}, escalation=${e.data.escalation ?? '(none)'}, failClosed=${e.data.failClosed}, message=${e.data.message}`);
		}));

		store.add(wrapper.onSessionHandoff(e => {
			this._logService.trace(`[Copilot:${sessionId}] Session handoff: sourceType=${e.data.sourceType}, remoteSessionId=${e.data.remoteSessionId ?? '(none)'}`);
		}));

		store.add(wrapper.onSessionTruncation(e => {
			this._logService.trace(`[Copilot:${sessionId}] Session truncation: removed ${e.data.tokensRemovedDuringTruncation} tokens, ${e.data.messagesRemovedDuringTruncation} messages`);
		}));

		store.add(wrapper.onSessionSnapshotRewind(e => {
			this._grepSearchNudge.resetHistory();
			this._logService.trace(`[Copilot:${sessionId}] Snapshot rewind: upTo=${e.data.upToEventId}, eventsRemoved=${e.data.eventsRemoved}`);
		}));

		store.add(wrapper.onSessionShutdown(e => {
			this._logService.trace(`[Copilot:${sessionId}] Session shutdown: type=${e.data.shutdownType}, apiDuration=${e.data.totalApiDurationMs}ms`);
		}));

		store.add(wrapper.onSessionUsageInfo(e => {
			this._logService.trace(`[Copilot:${sessionId}] Usage info: ${e.data.currentTokens}/${e.data.tokenLimit} tokens, ${e.data.messagesLength} messages`);
		}));

		store.add(wrapper.onSessionCompactionStart(() => {
			this._logService.trace(`[Copilot:${sessionId}] Compaction started`);
		}));

		store.add(wrapper.onSessionCompactionComplete(e => {
			this._logService.trace(`[Copilot:${sessionId}] Compaction complete: success=${e.data.success}, tokensRemoved=${e.data.tokensRemoved ?? '?'}`);
		}));

		store.add(wrapper.onUserMessage(e => {
			this._logService.trace(`[Copilot:${sessionId}] User message: ${e.data.content.length} chars, ${e.data.attachments?.length ?? 0} attachments`);
			// Restricted `conversation.messageText` (source=user): the raw user prompt text. Emit only
			// for genuine human prompts on the main agent — skip subagent turns (driven by the parent),
			// every message with a non-`user` source (skill/harness injections, and the automation,
			// agent and system messages the host sends, which a person did not write) and
			// provider-initiated root requests so generated prompts are not reported as the user's text.
			if (!e.agentId && !this._currentTurn.value?.providerInitiated && (!e.data.source || e.data.source.toLowerCase() === 'user')) {
				void this._telemetryReporter.userMessageText(this.resourceUri.toString(), this._chatChannelUri.toString(), this._currentTurn.value?.clientType ?? AgentHostClientType.Unknown, e.data.content, this._turnOrdinal, wrapper.sessionId).catch(err => this._logService.trace(`[Copilot:${this.sessionId}] Telemetry emission failed: ${getErrorMessage(err)}`));
			}
		}));

		store.add(wrapper.onPendingMessagesModified(() => {
			this._logService.trace(`[Copilot:${sessionId}] Pending messages modified`);
		}));

		store.add(wrapper.onBackgroundTasksChanged(() => {
			this._refreshBackgroundTasks();
		}));

		store.add(wrapper.onTurnStart(e => {
			if (e.agentId) {
				this._subagentActivityRevisions.set(e.agentId, (this._subagentActivityRevisions.get(e.agentId) ?? 0) + 1);
				this._pendingSubagentLifecycleCompletions.delete(e.agentId);
				this._subagentTaskCompletionSchedulers.deleteAndDispose(e.agentId);
			}
			const turn = this._currentTurn.value;
			turn?.markProviderTurnStarted();
			turn?.markRunning();
			if (!e.agentId) {
				this._dropLateRootTurnEvents = false;
				// The SDK starts the next turn only after it has emitted the failed
				// execution's idle, so any idle from here on belongs to this turn.
				this._failedExecutionIdlePending = false;
				if (this._resumingTurnAwaitingProviderStart === turn) {
					this._resumingTurnAwaitingProviderStart = undefined;
				}
				// Continuations have no user-message echo to end plugin preparation.
				this._setManagedPluginActivity(undefined);
			}
			this._logService.trace(`[Copilot:${sessionId}] Turn started: ${e.data.turnId}`);
			this._resumeSubagentForEvent(e);
			if (!e.agentId) {
				if (this._currentTurn.value) {
					// Runtime assignments can override the enablement default. Include both
					// setting experiments without excluding unavailable-model treatments.
					this._reportSettingExperimentTrigger(AgentHostCopilotExecutionSubagentEnabledSettingId);
					this._reportSettingExperimentTrigger(AgentHostCopilotExecutionSubagentModelSettingId);
					// The launched system message decides whether the progress-update arms diverge.
					if (this._progressUpdatesPromptEligible) {
						this._reportSettingExperimentTrigger(AgentHostCopilotProgressUpdatesPromptSettingId);
					}
					// The launched memory config decides whether the memory placement arms diverge.
					if (this._memoryModeEligible) {
						this._reportSettingExperimentTrigger(AgentHostCopilotMemoryModeSettingId);
					}
					this._currentTurn.value.activeSdkTurnId = e.data.turnId;
					this._currentTurn.value.sdkTurnIds.add(e.data.turnId);
					this._hasFusionRootTurnBoundary = true;
					this._recordHostSdkTurn(e.data.turnId, this._currentTurn.value.id);
					if (e.data.interactionId) {
						this._recordTurnInteraction(e.data.interactionId);
					}
				}
				this._onSteeringReady?.(this);
				const telemetryMessageId = this._currentTurn.value?.id ?? e.data.turnId;
				if (this._activeRepoInfoTurn?.telemetryMessageId === telemetryMessageId) {
					return;
				}
				this._cancelActiveRepoInfoTelemetry();
				const turn: NonNullable<CopilotAgentSession['_activeRepoInfoTurn']> = {
					telemetryMessageId,
					githubToken: this._currentGitHubToken,
					cancelled: false,
					begin: Promise.resolve(undefined),
				};
				const isCurrent = () => !turn.cancelled && turn.githubToken !== undefined && this._isGitHubTokenCurrent(turn.githubToken);
				turn.begin = this._beginRepoInfoTelemetry(telemetryMessageId, this._currentTurn.value?.clientType ?? AgentHostClientType.Unknown, turn.githubToken, isCurrent);
				this._activeRepoInfoTurn = turn;
			}
		}));

		store.add(wrapper.onModelCallFinished(e => {
			this._emitModelCallFinished(e);
		}));

		store.add(wrapper.onIntent(e => {
			this._logService.trace(`[Copilot:${sessionId}] Intent: ${e.data.intent}`);
			this._publishActivity('intent', e.data.intent || undefined);
		}));

		store.add(wrapper.onReasoning(e => {
			this._logService.trace(`[Copilot:${sessionId}] Reasoning: ${e.data.content.length} chars`);
		}));

		store.add(wrapper.onTurnEnd(e => {
			this._logService.trace(`[Copilot:${sessionId}] Turn ended: ${e.data.turnId}`);
			if (e.agentId) {
				this._refreshBackgroundTasks();
			} else {
				this._pendingTaskCompletion = undefined;
			}
			const turn = this._currentTurn.value;
			if (!e.agentId && turn?.imageGenerationSdkTurnId !== undefined && turn.imageGenerationSdkTurnId === e.data.turnId) {
				turn.imageGenerationSdkTurnId = undefined;
				this._emitAction({
					type: ActionType.ChatResponsePart,
					turnId: turn.id,
					part: {
						kind: ResponsePartKind.SystemNotification,
						content: '',
						_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ResponseRoundEnded }),
					},
				});
			}
			if (!e.agentId && turn?.activeSdkTurnId === e.data.turnId) {
				turn.activeSdkTurnId = undefined;
			}
		}));

		store.add(wrapper.onTaskComplete(e => {
			if (!e.agentId) {
				this._reportTaskCompletion(e.data);
			}
		}));

		store.add(wrapper.onAbort(e => {
			this._logService.trace(`[Copilot:${sessionId}] Aborted: ${e.data.reason}`);
			if (!e.agentId) {
				// Preserve the owning turn long enough to fold already-reported
				// compaction usage into its totals before cancelling.
				const abortTurn = this._abortingTurn ?? this._currentTurn.value;
				if (abortTurn) {
					this._flushPendingRootCompactionUsage(abortTurn);
				}
				this._pendingTaskCompletion = undefined;
				// A queued turn can start before the runtime acknowledges the abort; the acknowledgement still belongs to the aborted turn.
				this._cancelFusionEvents(this._abortingTurn?.id);
				const update = this._fusionProgress.interrupt(e.timestamp);
				this._clearActivity();
				if (!this._abortingTurn || this._abortingTurn === this._currentTurn.value) {
					this._setManagedPluginActivity(undefined);
				}
				if (update) {
					this._emitFusionProgress(update, true);
				}
				this._forgetFusionPhaseChats();
			}
			this._cancelActiveRepoInfoTelemetry();
			const turn = this._currentTurn.value;
			if (turn?.isRunning) {
				if (!e.agentId) {
					turn.mcpUsage?.complete('cancelled');
				}
				this._reportToolCallDetails(turn, 'cancelled');
			}
		}));

		store.add(wrapper.onToolUserRequested(e => {
			this._logService.trace(`[Copilot:${sessionId}] Tool user-requested: ${e.data.toolName} (${e.data.toolCallId})`);
		}));

		const appendShellOutput = (toolCallId: string, append: () => { uri: string; created: boolean } | undefined) => {
			const tracked = this._activeToolCalls.get(toolCallId);
			if (!tracked) {
				// A command that keeps running after its tool call returned still streams into that call's terminal.
				if (this._nonPtyShellTerminals.isStreamingInBackground(toolCallId)) {
					append();
				}
				return;
			}
			if (!isShellTool(tracked.toolName)) {
				return;
			}
			if (this._shellManager?.getTerminalUriForToolCall(toolCallId)) {
				// Client-hosted pty shell — its terminal channel streams live output itself.
				return;
			}
			const appended = append();
			if (appended?.created) {
				const { uri } = appended;
				tracked.content.push({
					type: ToolResultContentType.Terminal,
					resource: uri,
					title: tracked.displayName,
					isPty: false,
				});
				this._emitAction({
					type: ActionType.ChatToolCallContentChanged,
					turnId: this._turnId,
					toolCallId,
					content: tracked.content,
				}, tracked.parentToolCallId);
			}
		};

		store.add(wrapper.onToolShellOutput(e => {
			this._logService.trace(`[Copilot:${sessionId}] Tool shell output: ${e.data.toolCallId} #${e.data.sequence} (${e.data.text.length} chars)`);
			appendShellOutput(e.data.toolCallId, () => this._nonPtyShellTerminals.appendChunk(e.data.toolCallId, e.data));
		}));

		const handleToolProgress = (e: SessionEventPayload<'tool.execution_progress'>): void => {
			this._logService.trace(`[Copilot:${sessionId}] Tool progress: ${e.data.toolCallId} - ${e.data.progressMessage}`);
			const held = this._pendingClientToolReplacement?.calls.get(e.data.toolCallId);
			if (held) {
				if (!held.completed) {
					held.progress = () => handleToolProgress(e);
				}
				return;
			}
			const tracked = this._activeToolCalls.get(e.data.toolCallId);
			if (tracked?.toolName !== CopilotToolName.ImageGeneration) {
				return;
			}
			const imageGeneration = getSdkImageGenerationMetadata(e.data);
			if (!imageGeneration) {
				return;
			}
			const parentToolCallId = tracked.parentToolCallId ?? this._parentToolCallIdForSubagentEvent(e);
			if (!parentToolCallId && e.agentId) {
				this._logService.warn(`[Copilot:${sessionId}] Dropping image progress for unknown subagent agentId=${e.agentId}`);
				return;
			}
			tracked.meta = { ...tracked.meta, progressMessage: e.data.progressMessage, [imageGenerationToolMetaKey]: imageGeneration };
			this._emitPendingImageReady(tracked);
			this._emitAction({
				type: ActionType.ChatToolCallContentChanged,
				turnId: tracked.turnId,
				toolCallId: e.data.toolCallId,
				content: tracked.content,
				_meta: toToolCallMeta(tracked.meta),
			}, parentToolCallId);
		};
		store.add(wrapper.onToolProgress(handleToolProgress));

		store.add(wrapper.onSkillInvoked(e => {
			this._logService.trace(`[Copilot:${sessionId}] Skill invoked: ${e.data.name} (${e.data.path})`);
		}));

		store.add(wrapper.onSubagentStarted(e => {
			this._logService.trace(`[Copilot:${sessionId}] Subagent started: ${e.data.agentName} (${e.data.agentDisplayName})`);
		}));

		store.add(wrapper.onSubagentCompleted(e => {
			this._seedSubagentDisplayNames([e]);
			this._logService.trace(`[Copilot:${sessionId}] Subagent completed: ${e.data.agentName}`);
		}));

		store.add(wrapper.onSubagentFailed(e => {
			this._seedSubagentDisplayNames([e]);
			this._logService.error(`[Copilot:${sessionId}] Subagent failed: ${e.data.agentName} - ${e.data.error}`);
		}));

		store.add(wrapper.onSubagentSelected(e => {
			this._logService.trace(`[Copilot:${sessionId}] Subagent selected: ${e.data.agentName}`);
		}));

		store.add(wrapper.onHookStart(e => {
			this._logService.trace(`[Copilot:${sessionId}] Hook started: ${e.data.hookType} (${e.data.hookInvocationId})`);
		}));

		store.add(wrapper.onHookEnd(e => {
			this._logService.trace(`[Copilot:${sessionId}] Hook ended: ${e.data.hookType} (${e.data.hookInvocationId}), success=${e.data.success}`);
			for (const message of this._hookWarnings.hookEnded(e)) {
				this._showHookNotice(createHookWarningNotification(e.data.hookType, message), e);
			}
			const failure = createHookFailureNotification(e.data);
			if (failure) {
				this._showHookNotice(failure, e);
			}
			this._hookToolDenials.recordHookEnd(e.data);
		}));

		store.add(wrapper.onSystemMessage(e => {
			this._logService.trace(`[Copilot:${sessionId}] System message [${e.data.role}]: ${e.data.content.length} chars`);
		}));
	}

	// ---- SDK event ID tracking & truncation ---------------------------------

	/** Holds a database reference until the operation settles, independently of session disposal. */
	private async _withDatabase<T>(operation: (db: ISessionDatabase) => Promise<T>): Promise<T> {
		const ref = this._sessionDataService.openDatabase(this._storageUri);
		try {
			return await operation(ref.object);
		} finally {
			ref.dispose();
		}
	}

	/**
	 * Returns the SDK event ID for the turn inserted after the given turn,
	 * or `undefined` if it's the last turn.
	 */
	getNextTurnEventId(turnId: string): Promise<string | undefined> {
		return this._withDatabase(db => db.getNextTurnEventId(turnId));
	}

	/**
	 * Resolves the exclusive SDK event boundary for a fork after {@link turnId}.
	 */
	async getForkBoundaryEventId(turnId: string): Promise<string | undefined> {
		const activeTurn = this._currentTurn.value;
		const activeTurnId = activeTurn?.id;
		const activeTurnEventId = activeTurnId !== turnId ? activeTurn?.eventId : undefined;
		const persistedEventId = await this.getNextTurnEventId(turnId);
		if (persistedEventId || !activeTurnEventId) {
			return persistedEventId;
		}

		this._logService.info(`[Copilot:${this.sessionId}] Fork boundary after turn ${turnId} is active turn ${activeTurnId}; waiting for its SDK event id`);
		try {
			return await activeTurnEventId;
		} catch (err) {
			throw new Error(`its next turn (${activeTurnId}) never produced an SDK event id: ${getErrorMessage(err)}`);
		}
	}

	/**
	 * Returns the SDK event ID associated with the given protocol turn.
	 */
	getTurnEventId(turnId: string): Promise<string | undefined> {
		return this._withDatabase(db => db.getTurnEventId(turnId));
	}

	/**
	 * Returns the SDK event ID of the earliest turn.
	 */
	getFirstTurnEventId(): Promise<string | undefined> {
		return this._withDatabase(db => db.getFirstTurnEventId());
	}

	/**
	 * Truncates the session history via the SDK's RPC and cleans up
	 * stale turns from the session database.
	 *
	 * @param eventId The SDK event ID at which to truncate. This event
	 *        and all events after it are removed.
	 * @param keepTurnId If provided, turns inserted after this turn are
	 *        deleted from the DB. If omitted, all turns are deleted.
	 */
	async truncateAtEventId(eventId: string, keepTurnId?: string): Promise<void> {
		this._logService.info(`[Copilot:${this.sessionId}] Truncating via SDK RPC at eventId=${eventId}`);
		const result = await this._awaitControlPlaneRpc('rpc.history.truncate', this._wrapper.session.rpc.history.truncate({ eventId }));
		this._grepSearchNudge.resetHistory();
		this._logService.info(`[Copilot:${this.sessionId}] SDK truncation removed ${result.eventsRemoved} events`);

		// Clean up stale turns from our DB so getNextTurnEventId doesn't
		// return event IDs for turns that no longer exist in the SDK.
		if (keepTurnId) {
			await this._withDatabase(db => db.deleteTurnsAfter(keepTurnId));
		} else {
			await this._withDatabase(db => db.deleteAllTurns());
		}
		this._invalidateMappedEvents();
	}

	/**
	 * Bulk-remaps turn IDs in this session's database.
	 * Used after file-copying a source session's database for a fork.
	 */
	async remapTurnIds(mapping: ReadonlyMap<string, string>): Promise<void> {
		await this._withDatabase(db => db.remapTurnIds(mapping));
		this._invalidateMappedEvents();
	}

	// ---- cleanup ------------------------------------------------------------

	/**
	 * Cancels every pending interaction for abort and dispose. This completes synchronously before any awaiter resumes, so ordering is not significant.
	 */
	private _cancelAllPendingInteractions(): void {
		this._denyPendingPermissions();
		this._cancelPendingUserInputs();
		this._cancelPendingElicitations();
		this._cancelPendingShellAuthentications();
		this._computerUseSetup?.()?.cancelChat(this._computerUseSetupChat);
		this._computerUseActivation.cancel();
		this._cancelPendingPlanReviews();
		this._pendingSessionTakeovers.denyAll(false);
		this._cancelPendingMcpAuthRequests();
		this._cancelPendingMcpSamplings();
		this._cancelPendingClientToolCalls();
	}

	private _denyPendingPermissions(): void {
		for (const [toolCallId] of this._pendingPermissions.entries()) {
			this._deletePendingEditContent(toolCallId);
		}
		this._pendingPermissions.denyAll({ kind: 'decision', result: { kind: 'reject' }, source: 'unattended_fallback' });
		this._skippedServerToolResults.clear();
		this._sandbox.clearPendingRequests();
		this._permissionRequestAgentIds.clear();
		this._approvedDuplicablePermissionSignatures.clear();
	}

	/**
	 * Removes any `pending-edit-content:` entries associated with a resolved
	 * (approved, denied, or cancelled) permission request.
	 */
	private _deletePendingEditContent(toolCallId: string): void {
		const uri = this._pendingEditContentUris.get(toolCallId);
		if (!uri) {
			return;
		}
		this._pendingEditContentUris.delete(toolCallId);
		this._fileService.del(uri).catch(err => {
			this._logService.warn(`[Copilot:${this.sessionId}] Failed to delete pending edit content: ${uri.toString()}`, err);
		});
	}

	private _cancelPendingUserInputs(): void {
		this._pendingUserInputs.denyAll({ response: ChatInputResponseKind.Cancel });
	}

	private _cancelPendingElicitations(): void {
		this._pendingElicitations.denyAll({ response: ChatInputResponseKind.Cancel });
	}

	private _cancelPendingShellAuthentications(): void {
		this._pendingShellAuthentications.denyAll({ answer: undefined, completedByClient: false });
	}

	private _cancelPendingPlanReviews(): void {
		this._pendingPlanReviews.denyAll({ approved: false });
	}

	private _cancelPendingMcpSamplings(): void {
		const pending = Array.from(this._pendingMcpSamplings);
		this._pendingMcpSamplings.clear();
		for (const requestId of pending) {
			this._wrapper.session.rpc.mcp.cancelSamplingExecution({ requestId }).catch(error => {
				this._logService.warn(`[Copilot:${this.sessionId}] Failed to cancel sampling execution: requestId=${requestId}`, error);
			});
		}
	}

	private _cancelPendingClientToolCalls(): void {
		this._clientToolReadyWaits.clear();
		this._sandbox.playwright.clearCalls();
		this._cancelHeldClientToolCalls();
		this._pendingClientToolCalls.denyAll({ textResultForLlm: 'Tool call cancelled: session ended', resultType: 'failure', error: 'Session ended' });
	}
}

/**
 * Counts added/removed lines in a unified diff string. Ignores the `+++` and
 * `---` header rows and any non-hunk context.
 */
function countUnifiedDiffLines(diff: string): { added: number; removed: number } | undefined {
	let added = 0;
	let removed = 0;
	for (const line of diff.split('\n')) {
		if (line.startsWith('+++') || line.startsWith('---')) {
			continue;
		}
		if (line.startsWith('+')) {
			added++;
		} else if (line.startsWith('-')) {
			removed++;
		}
	}
	if (added === 0 && removed === 0) {
		return undefined;
	}
	return { added, removed };
}

/**
 * Reads the SDK's internal `copilotUsage` billing payload, carried on both the `assistant.usage`
 * event and `session.compaction_complete`'s `compactionTokensUsed`. It is marked `asInternal` in
 * the SDK schema, so it is absent from the generated types (`AssistantUsageData`,
 * `CompactionCompleteCompactionTokensUsed`) even though it is present at runtime — hence the
 * dynamic read. This is the source for per-turn and per-subagent cost, accumulated synchronously
 * as each event arrives; only the session-wide total comes from the SDK's usage metrics.
 * Returns `undefined` when the payload carries no usable nano-AIU total.
 */
function readCopilotUsage(raw: unknown): { totalNanoAiu: number } & Record<string, unknown> | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const usage = (raw as Record<string, unknown>).copilotUsage;
	if (!usage || typeof usage !== 'object') {
		return undefined;
	}
	const totalNanoAiu = (usage as Record<string, unknown>).totalNanoAiu;
	if (typeof totalNanoAiu !== 'number' || !Number.isFinite(totalNanoAiu) || totalNanoAiu < 0) {
		return undefined;
	}
	return { ...(usage as Record<string, unknown>), totalNanoAiu };
}

/**
 * Normalizes one reported token count into a value safe to accumulate. The SDK
 * types the fields as numbers, but they are absent on some events and this
 * guards against a malformed runtime payload skewing the turn's totals.
 */
function toTokenCount(value: number | undefined): number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function isValidTokenCounter(value: number | undefined): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Whether two reports share a token count and disagree on no counter both carry.
 * A shared cache-read count only qualifies when positive, so two calls that both
 * read nothing are not treated as one call. */
function hasSameTokenCounters(first: UsageContext, second: UsageContext): boolean {
	const isShared = (counter: 'inputTokens' | 'outputTokens' | 'cacheReadTokens') => isValidTokenCounter(first[counter]) && isValidTokenCounter(second[counter]);
	const sharesCount = isShared('inputTokens') || isShared('outputTokens') || (isShared('cacheReadTokens') && first.cacheReadTokens! > 0);
	return sharesCount
		&& (['inputTokens', 'outputTokens', 'cacheReadTokens'] as const).every(counter => !isShared(counter) || first[counter] === second[counter]);
}

/** Whether two reports carry the same counter with different values, so they cannot describe one call. */
function hasConflictingTokenCounters(first: UsageContext, second: UsageContext): boolean {
	return (['inputTokens', 'outputTokens', 'cacheReadTokens'] as const)
		.some(counter => isValidTokenCounter(first[counter]) && isValidTokenCounter(second[counter]) && first[counter] !== second[counter]);
}

function preferTokenCounter(primary: number | undefined, fallback: number | undefined): number | undefined {
	return isValidTokenCounter(primary) ? primary : isValidTokenCounter(fallback) ? fallback : undefined;
}

function hasValidTokenCounter(tokens: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }): boolean {
	return [tokens.inputTokens, tokens.outputTokens, tokens.cacheReadTokens].some(isValidTokenCounter);
}

/**
 * Normalizes the SDK's internal `quotaSnapshots` field — present on the `assistant.usage` event at
 * runtime but absent from the generated `AssistantUsageData` type — into the serializable shape
 * carried on {@link UsageInfoMeta.quotaSnapshots}. Returns `undefined` when no usable snapshot is present.
 */
function normalizeQuotaSnapshots(raw: unknown): UsageInfoMeta['quotaSnapshots'] | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const result: NonNullable<UsageInfoMeta['quotaSnapshots']> = {};
	let hasAny = false;
	for (const [quotaType, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!value || typeof value !== 'object') {
			continue;
		}
		const v = value as Record<string, unknown>;
		const resetDateRaw = v.resetDate;
		const resetDate = typeof resetDateRaw === 'string'
			? resetDateRaw
			: resetDateRaw instanceof Date
				? resetDateRaw.toISOString()
				: undefined;
		result[quotaType] = {
			isUnlimitedEntitlement: typeof v.isUnlimitedEntitlement === 'boolean' ? v.isUnlimitedEntitlement : undefined,
			entitlementRequests: typeof v.entitlementRequests === 'number' ? v.entitlementRequests : undefined,
			usedRequests: typeof v.usedRequests === 'number' ? v.usedRequests : undefined,
			remainingPercentage: typeof v.remainingPercentage === 'number' ? v.remainingPercentage : undefined,
			overage: typeof v.overage === 'number' ? v.overage : undefined,
			overageAllowedWithExhaustedQuota: typeof v.overageAllowedWithExhaustedQuota === 'boolean' ? v.overageAllowedWithExhaustedQuota : undefined,
			resetDate,
			tokenBasedBilling: typeof v.tokenBasedBilling === 'boolean' ? v.tokenBasedBilling : undefined,
			overageEntitlement: typeof v.overageEntitlement === 'number' ? v.overageEntitlement : undefined,
		};
		hasAny = true;
	}
	return hasAny ? result : undefined;
}
