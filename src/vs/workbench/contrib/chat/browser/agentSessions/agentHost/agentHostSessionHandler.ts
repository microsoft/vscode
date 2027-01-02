/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isMessageHiddenFromTranscript, isMessageRequestHiddenFromTranscript, readMessageReplacedTurn, readMessageSystemInitiatedLabel, withMessageHiddenFromTranscript, withMessageSystemInitiatedLabel, readAgentMessageRoundTripMetadata } from '../../../../../../platform/agentHost/common/meta/agentMessageMeta.js';
import { withoutAgentMessageDelegationMeta } from '../../../../../../platform/agentHost/common/meta/agentMessageDelegationMeta.js';
import { readUsageInfoMeta, readAgentContextUsage, readChatUsage, readLocalModelTurnExecution } from '../../../../../../platform/agentHost/common/meta/agentUsageMeta.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { Delayer, disposableTimeout, raceCancellation, raceCancellationError, RunOnceScheduler } from '../../../../../../base/common/async.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError, getErrorCode, getErrorMessage, isCancellationError } from '../../../../../../base/common/errors.js';
import { arrayEquals, equalsIfDefined } from '../../../../../../base/common/equals.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { detectImageMimeType } from '../../../../../../base/common/image.js';
import { getChatErrorDetailsFromMeta, getCopilotPlanFromEntitlement, IChatErrorContext } from '../../../common/chatErrorMessages.js';
import { Disposable, DisposableMap, DisposableResourceMap, DisposableSet, DisposableStore, IReference, MutableDisposable, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { LRUCache, ResourceMap, ResourceSet } from '../../../../../../base/common/map.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { equals } from '../../../../../../base/common/objects.js';
import { autorun, autorunPerKeyedItem, constObservable, derived, derivedOpts, IObservable, IReader, ISettableObservable, observableFromEvent, observableSignal, observableSignalFromEvent, observableValue, transaction, waitForState } from '../../../../../../base/common/observable.js';
import { extUriBiasedIgnorePathCase, isEqual, isEqualAuthority } from '../../../../../../base/common/resources.js';
import { StopWatch } from '../../../../../../base/common/stopwatch.js';
import { AgentHostFirstResponseTiming, nextRendererRootInvocationOrdinal, type AgentHostFirstResponseClassification, type AgentHostFirstResponseOutcome, type IAgentHostFirstResponseEvent } from './agentHostFirstResponseTelemetry.js';
import { AgentHostSteeringMessageHandoff } from './agentHostSteeringMessageHandoff.js';
import { MicrotaskDelay } from '../../../../../../base/common/symbols.js';
import { Mutable } from '../../../../../../base/common/types.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid, isUUID } from '../../../../../../base/common/uuid.js';
import { getOlderHostSubagentChatUri } from '../../../../../../platform/agentHost/browser/agentHostOlderHostCompatibility.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { newAgentHostChatUri, newAgentHostSessionUri } from '../../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { getAgentHostChatId } from '../../../../../../platform/agentHost/common/agentHostChatIdentity.js';
import { IChatSideChatOrigin, IChatSideChatSelection } from '../../../common/chatSideChatService.js';
import { getTelemetryChatId } from '../../../../../../platform/agentHost/common/agentTelemetryCorrelation.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IPosition } from '../../../../../../editor/common/core/position.js';
import { Range, type IRange } from '../../../../../../editor/common/core/range.js';
import { PositionOffsetTransformer } from '../../../../../../editor/common/core/text/positionToOffset.js';
import { isLocation, type Location } from '../../../../../../editor/common/languages.js';
import type { ITextModel } from '../../../../../../editor/common/model.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { localize } from '../../../../../../nls.js';
import { AgentHostMcpToolRoutingEnabledSettingId, AgentProvider, AgentSession, CODEX_AGENT_PROVIDER_ID, COPILOT_CLI_AGENT_PROVIDER_ID, type IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostCanvasCollection, getAgentHostCanvasDefinitionsChangedEvent } from '../../../../canvases/common/agentHostCanvas.js';
import { ICanvasContext, isCanvasOwner } from '../../../../canvases/common/canvas.js';
import { CanvasReference } from '../../../../../../platform/agentHost/common/state/protocol/channels-canvas/state.js';
import { agentHostAuthority, fromAgentHostUri, LOCAL_AGENT_HOST_AUTHORITY } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { fromAgentClientPath } from '../../../../../../platform/agentHost/common/agentClientUri.js';
import { getPendingSteeringMessages } from '../../../../../../platform/agentHost/common/agentSessionMessage.js';
import { isCopilotAgentHostProvider, isCopilotAgentHostSessionType } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { isCustomizationEnabled } from '../../../../../../platform/agentHost/common/customizationEnablement.js';
import { findDeepestContainingWorkingDirectory } from '../../../../../../platform/agentHost/common/agentHostWorkingDirectories.js';
import { AgentHostElementAttachmentDisplayKind, getElementAttachmentCorrelationId, toElementAttachmentMeta } from '../../../../../../platform/agentHost/common/meta/agentElementAttachments.js';
import { toAttachmentSourceUriMeta } from '../../../../../../platform/agentHost/common/meta/agentSnapshotAttachmentMeta.js';
import { AgentFeedbackAttachmentDisplayKind, AgentFeedbackAttachmentMetadataKey } from '../../../../../../platform/agentHost/common/meta/agentFeedbackAttachments.js';
import { BrowserViewAttachmentDisplayKind, BrowserViewAttachmentMetadataKey } from '../../../../../../platform/agentHost/common/meta/browserViewAttachments.js';
import {
	DebugPausedLocationNoteDisplayKind,
	DebugSessionAttachmentDisplayKind,
	DebugSessionConsoleAttachmentDisplayKind,
	DebugVariableAttachmentDisplayKind,
	toDebugSessionAttachmentMeta,
	toDebugVariableAttachmentMeta,
} from '../../../../../../platform/agentHost/common/meta/debugAttachments.js';
import {
	TestResultAttachmentDisplayKind,
	TestResultOutputAttachmentDisplayKind,
	toTestResultAttachmentMeta,
} from '../../../../../../platform/agentHost/common/meta/testingAttachments.js';
import { readToolCallMeta, readAgentToolOutputDelta } from '../../../../../../platform/agentHost/common/meta/agentToolCallMeta.js';
import { readMcpRoutingServers, readMcpServerConnectorName } from '../../../../../../platform/agentHost/common/meta/mcpCustomizationMeta.js';
import { filterSessionConfigValues } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { readAttachmentDetail, withAttachmentDetail } from '../../../../../../platform/agentHost/common/meta/attachmentMeta.js';
import { withHumanChatInputResponse } from '../../../../../../platform/agentHost/common/meta/agentChatInputResponseMeta.js';
import { AgentPermissionDecisionSource, readAgentPermissionResponseMeta, toAgentPermissionResponseMeta } from '../../../../../../platform/agentHost/common/meta/agentPermissionResponseMeta.js';
import { readArtifactIntegrationRequest } from '../../../../../../platform/agentHost/common/meta/agentHostArtifactIntegrationMeta.js';
import { getCompletionDescription, readCompletionAttachmentMeta } from '../../../../../../platform/agentHost/common/meta/agentCompletionAttachmentMeta.js';
import { readSlashCommandResource, type ISlashCommandResource } from '../../../../../../platform/agentHost/common/meta/agentSlashCommandOutputMeta.js';
import { IRemoteAgentHostService } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AgentHostClientConnectionKind, agentHostClientConnectionKindValidator } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { ChatAgentFilesLocationsSettingId, ChatAgentSkillsLocationsSettingId, ChatHookFilesLocationsSettingId, getChatSensitiveEditLocations, mergeChatSensitiveEditLocations, readChatSensitiveEditLocations, type IChatSensitiveEditLocation } from '../../../../../../platform/chat/common/chatSettings.js';
import { resolveAgentHostSessionTrustFolders } from '../../../../../../platform/agentHost/common/agentHostWorkspaceTrust.js';
import { CLIENT_SEMANTIC_SEARCH_TOOL_ID, SEMANTIC_SEARCH_TOOL_NAME } from '../../../../../../platform/agentHost/common/semanticSearchConstants.js';
import { CLIENT_TOOL_SEARCH_REFERENCE_NAME, RUNTIME_TOOL_SEARCH_TOOL_NAME } from '../../../../../../platform/agentHost/common/toolSearchConstants.js';
import { isChatInputRequestWithPlanReview } from '../../../../../../platform/agentHost/common/agentHostPlanReview.js';
import { readAgentPlanReview, type IAgentPlanReview } from '../../../../../../platform/agentHost/common/meta/agentPlanReview.js';
import { readShellAuthentication, type IShellAuthenticationPrompt } from '../../../../../../platform/agentHost/common/meta/agentShellAuthenticationMeta.js';
import type { IComputerUseActivationCard } from '../../../../../../platform/agentHost/common/computerUse.js';
import { getComputerUseActivationAnswers, isComputerUseActivationAccepted, readComputerUseActivationCard, readComputerUseSetupCard } from '../../../../../../platform/agentHost/common/meta/computerUse.js';
import { IAgentSubscription, observableFromSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ChatTruncatedAction } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { CompletionItemKind as AhpCompletionItemKind, ContentEncoding, type CompletionItem as AhpCompletionItem } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { BackgroundWorkKind, ConfirmationOptionKind, CustomizationType, JsonPrimitive, McpServerAuthRequiredState, McpServerStatus, SessionInputRequestKind, SessionLifecycle, TerminalClaimKind, ToolCallContributorKind, ToolResultContentType, type ConfirmationOption, type ProtectedResourceMetadata, type SessionActiveClient, type SessionInputRequest, type SessionToolClientExecutionRequest, type ToolDefinition } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { compareProtocolVersions } from '../../../../../../platform/agentHost/common/state/protocol/version/registry.js';
import { ActionType, ChatTurnStartedAction, isChatAction, type ChatInputCompletedAction, type ClientChatAction, type ClientSessionAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { AuthenticateTargetKind, AhpErrorCodes, AHP_AUTH_REQUIRED, AHP_NOT_FOUND, JsonRpcErrorCodes, ProtocolError } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { ChangesetStatus, ChatOriginKind, getSessionChatResource, getErrorResponsePart, getInlineToolInput, getTurnError, isChatReadOnly, MessageAttachmentKind, MessageKind, PendingMessageKind, ResponsePartKind, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, SessionStatus, StateComponents, ToolCallCancellationReason, ToolCallConfirmationReason, ToolCallStatus, TurnState, mergeSessionWithDefaultChat, readSessionMultiRootMetadata, readSessionScratchFolders, readSessionWorkspaceless, type ChatState, type ISessionFileDiff, type ISessionWithDefaultChat, type ICompletedToolCall, type InputRequestResponsePart, type MarkdownResponsePart, type Message, type MessageAttachment, type MessageAnnotationsAttachment, type MessageChatAttachment, type MessageResourceAttachment, type MessageEmbeddedResourceAttachment, type ModelSelection, type PendingMessage, type ReasoningResponsePart, type RootState, type ChatInputAnswer, type ChatInputQuestion, type ChatSummary, type SessionState, type StringOrMarkdown, type ToolCallPendingConfirmationState, type ToolCallResponsePart, type ToolCallRunningState, type ToolCallState, type ToolInput, type Turn, type UsageInfo } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { parsePermissionGrantOptionId, PermissionGrantScope } from '../../../../../../platform/agentHost/common/permissionRules.js';
import { mirrorAgentHostGrants } from './agentHostPermissionMirror.js';
import { SAVE_SANDBOX_PATH } from '../../../../../../platform/agentHost/common/sandboxPathGrant.js';
import { saveSandboxPathGrant } from './agentHostSandboxPathGrant.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { packErrorForTelemetry } from '../../../../../../platform/telemetry/common/errorTelemetry.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchAssignmentService } from '../../../../../services/assignment/common/assignmentService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { isVirtualResource } from '../../../../../../platform/workspace/common/virtualWorkspace.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { getSessionFoldersTrustMessages, isSessionWorkspaceFileTrustRequired } from '../../../../../services/sessions/common/sessionWorkspaces.js';
import { IAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IAgentHostTerminalService } from '../../../../terminal/browser/agentHostTerminalService.js';
import { ITerminalChatService, type IChatTerminalOutputSource, type ITerminalInstance } from '../../../../terminal/browser/terminal.js';
import { CellUri } from '../../../../notebook/common/notebookCommon.js';
import {
	AgentHostCompletionReferenceKind,
	ChatTranscriptContextAttachmentDisplayKind,
	formatDebugSessionSnapshot,
	formatDebugVariableSnapshot,
	formatTestResultSnapshot,
	getAgentHostCompletionReferenceKind,
	isAgentFeedbackVariableEntry,
	isBrowserViewVariableEntry,
	isChatReferenceVariableEntry,
	isChatTranscriptContextVariableEntry,
	isDebugSessionVariableEntry,
	isDebugVariableEntry,
	isImageVariableEntry,
	isTestResultVariableEntry,
	MAX_INLINE_TEST_RESULT_OUTPUT_CHARS,
	toChatTranscriptContextAttachmentMeta,
	type IAgentFeedbackVariableEntry,
	type IChatRequestChatReferenceVariableEntry,
	type IChatRequestVariableEntry,
	type IDebugSessionVariableEntry,
	type IElementVariableEntry,
	type IImageVariableEntry,
	type ITestResultVariableEntry
} from '../../../common/attachments/chatVariableEntries.js';
import { toAttachedContextDynamicVariable, type IDynamicVariable } from '../../../common/attachments/chatVariables.js';
import { coerceImageBuffer } from '../../../common/chatImageExtraction.js';
import { ChatErrorLevel, ChatRequestQueueKind, ConfirmedReason, ElicitationState, IChatProgress, IChatQuestionAnswers, IChatService, IChatToolInvocation, IRemotePendingRequest, ToolConfirmKind, type IChatAutoModeResolutionPart, type IChatMcpAuthenticationRequired, type IChatMcpAuthenticationRequiredServer, type IChatMcpStartingServer, type IChatMultiSelectAnswer, type IChatPlanReviewResult, type IChatResponseErrorDetails, type IChatSingleSelectAnswer, type IChatSubagentToolInvocationData, type IChatTerminalToolInvocationData, type IChatToolInvocationSerialized } from '../../../common/chatService/chatService.js';
import { getRegisteredLanguageModels, isInConversationModelChoice } from '../../../common/modelSelection.js';
import { readAgentRuntimeModelConfiguration } from '../../../../../../platform/agentHost/common/meta/agentModelConfigurationMeta.js';
import { readAgentModelConfigurationReport, type IAgentModelConfigurationReport } from '../../../../../../platform/agentHost/common/agentModelConfiguration.js';
import { ChatSessionForkError, getChatSessionInitialMessageVariables, IChatSession, IChatSessionContentProvider, IChatSessionForkOptions, IChatSessionHistoryItem, IChatSessionItem, IChatSessionRequestHistoryItem, isTerminalCommandPrompt, type IChatInputCompletionItem, type IChatInputCompletionsParams, type IChatInputCompletionsResult, type IChatSessionInitialMessage, type IChatSessionServerRequest } from '../../../common/chatSessionsService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkingCopyService } from '../../../../../services/workingCopy/common/workingCopyService.js';
import { ChatMode } from '../../../common/chatModes.js';
import { CHAT_SUBAGENT_RESOURCE_QUERY_PARAM, ChatAgentLocation, ChatConfiguration, ChatModeKind, getAgentHostSessionResource } from '../../../common/constants.js';
import { readAgentCustomizationMeta } from '../../../../../../platform/agentHost/common/meta/agentCustomizationMeta.js';
import { normalizeAgentHostApprovalConfig } from '../../../common/agentHostConfigPolicy.js';
import { AgentHostSandboxSource } from '../../../../../services/agentHost/common/agentHostSandboxSource.js';
import { IChatEditingService } from '../../../common/editing/chatEditingService.js';
import { IChatSessionReviewPreferencesService } from '../../../common/editing/chatSessionReviewPreferences.js';
import { HIDE_AUTO_EXPLAINABILITY_TREATMENT } from '../../../common/chatAutoModeExplainability.js';
import { isModelRouterModelId, MODEL_ROUTER_FUSION_FALLBACK, modelRouterNameFromModelId } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { isByokLmAgentModelId, resolveByokLmReportedModelId } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';
import { AUTO_RAW_MODEL_ID, getLanguageModelDisplayNameWithProvider, ILanguageModelChatMetadata, ILanguageModelsService } from '../../../common/languageModels.js';
import { getLanguageModelDisplayNameWithSubscriptionSource } from '../../../common/languageModelSourcePresentation.js';
import { ChatInputStateOrigin, reviveSerializableInputState, type IChatModel, type IChatModelInputState, type IChatRequestModeInstructions, type IChatRequestVariableData, type IInputModel, type ISerializableChatModelInputState } from '../../../common/model/chatModel.js';
import { ChatElicitationRequestPart } from '../../../common/model/chatProgressTypes/chatElicitationRequestPart.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { getChatSessionType, isUntitledChatSession } from '../../../common/model/chatUri.js';
import { IChatAgentData, IChatAgentImplementation, IChatAgentRequest, IChatAgentResult, IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ILanguageModelToolsService, IToolData, IToolResult, stringifyPromptTsxPart, ToolInvocationPresentation } from '../../../common/tools/languageModelToolsService.js';
import { IChatWidgetService } from '../../chat.js';
import { ChatDynamicVariableModel } from '../../attachments/chatDynamicVariables.js';
import { ChatRequestDynamicVariablePart } from '../../../common/requestParser/chatParserTypes.js';
import { AgentHostLocalModelSupport } from './agentHostLocalModelSupport.js';
import { resolveAgentHostToolResultImage } from './agentHostToolResultImages.js';
import { getComputerUseActivationCardText, getComputerUseSetupCardText, IComputerUseSetupService } from './computerUseSetup.js';
import { getAgentSessionProviderIcon } from '../agentSessions.js';
import { composeSessionActiveClient, IAgentCustomizationScope, IAgentHostActiveClientService } from './agentHostActiveClientService.js';
import { IAgentHostMcpAppToolsService } from './agentHostMcpAppToolsService.js';
import { getMcpServerDisplayLabel, IAgentHostCustomizationService } from './agentHostCustomizationService.js';
import { IAgentHostSessionCreation, IAgentHostSessionWorkingDirectoryResolver, RequestedWorkingDirectory } from './agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostSessionWorkingDirectorySynchronizer } from './agentHostSessionWorkingDirectorySynchronizer.js';
import { IAgentHostShellInitSynchronizer } from './agentHostShellInitSynchronizer.js';
import { IAgentHostNewSessionFolderService, computeWorkingDirectories } from './agentHostNewSessionFolderService.js';
import { AgentHostEditReview } from './agentHostEditReview.js';
import { ITextFileService } from '../../../../../services/textfile/common/textfiles.js';
import { observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { AgentHostSnapshotController } from './agentHostSnapshotController.js';
import { AgentHostResponseFileChangesProvider, resolveTurnChangesetUri } from './agentHostResponseFileChanges.js';
import type { AgentHostPromptCacheNotification } from './agentHostPromptCacheNotification.js';
import { AgentHostChatInputState, codexWriterLockMessage } from './agentHostChatInputState.js';
import { readChatInputState } from '../../../../../../platform/agentHost/common/meta/agentHostChatInputState.js';
import { AgentHostSandboxNotification } from './agentHostSandboxNotification.js';
import type { IAgentHostManagedPluginRetryTarget } from './agentHostManagedPluginRetry.js';
import { IChatResponseFileChangesService } from '../../chatResponseFileChangesService.js';
import { AgentHostSessionReferenceAttachmentDisplayKind, AgentHostSessionReferenceTrajectoryAttachmentDisplayKind, toSessionReferenceAttachmentMeta, toSessionReferenceModelRepresentation } from './agentHostSessionReferenceAttachment.js';
import { buildHostLocalEventsPath } from '../../copilotCliEventsUri.js';
import { ICopilotHomeService } from '../../../../../services/environment/common/copilotHomeService.js';
import { toolDataToDefinition } from './agentHostToolUtils.js';
import { IAgentHostUntitledProvisionalSessionService } from './agentHostUntitledProvisionalSessionService.js';
import { IAgentHostImportConversation, IAgentHostImportConversationStore } from './agentHostImportConversationStore.js';
import { activeTurnToProgress, appendToolOutput, BOOLEAN_TRUE_OPTION_ID, canOwnSubagentChat, chatUsageToSessionCost, completedToolCallToEditParts, completedToolCallToSerialized, containsAutomaticReplyAnswer, convertProtocolAnswers, createInputRequestCarousel, createShellAuthenticationCarousel, getShellAuthenticationAnswer, createInputRequestPlanReview, finalizeToolInvocation, formatTurnResponseDetails, getAgentHostActivityProgressId, getElicitationInputRequestPresentation, getTerminalContent, isEmptyFormInputRequest, isModelRouterDecisionPart, isModelRouterPickSettled, previousModelRouted, readModelRouterDecision, isSubagentTool, makeAhpTerminalToolSessionId, messageAttachmentsToVariableData, messageToRequestOrigin, messageToRequestSource, messageToVariableData, parseAhpTerminalToolSessionId, reasoningPartToThinking, rewriteAgentHostLinkTarget, shouldObserveSubagentChat, stringOrMarkdownToString, systemNotificationToChatPart, toolCallAuthenticationServer, toolCallStateToInvocation, toolCallStateToPreparedInvocation, toolCallStateToStreamingInvocation, toolCallToResponseMarkdown, turnsToHistory, turnToResponseDetails, turnToResultMetadata, updateRunningToolSpecificData, updateStreamingToolInvocation, usageInfoToAutoModeResolution, usageInfoToChatUsage, usageInfoToQuotas, type IAgentHostToolInvocationOptions, type ITurnModelInfo, type TurnModelLookup } from './stateToProgressAdapter.js';
import { isCopilotHydraFusionModelId } from '../../../../../../platform/agentHost/common/copilotCliConfig.js';
import { getFusionAutoModeTierLabel } from '../../../../../../platform/agentHost/common/autoModeTiers.js';
import { getFusionTierLabel } from '../../languageModels/modelPickerPresentation.js';
import { findSameModel } from '../../widget/input/chatInputModelUtils.js';
import { autoAuthenticateMcpServer, agentHostMcpServerId, modelRequiresAgentAuthentication } from './agentHostAuth.js';
import { AgentHostSubagentProgress, isUnstartedSubagent } from './agentHostSubagentProgress.js';
import { ICanvasOwner } from '../../../../../common/canvasReference.js';
import { AgentHostNextActionPrediction, shipsAgentHostNextActionPrediction } from './agentHostNextActionPrediction.js';
import { readNextActionSuggestion, withNextActionSuggestion, type INextActionSuggestionTake } from '../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
export { toolDataToDefinition };

/**
 * Upper bound on the live editor text we inline for an unsaved document, matching the 1 MB per-file cap chat uses
 * elsewhere (`chatRepoInfo`). Larger buffers are not inlined; a dirty saved file then falls back to its on-disk path.
 */
const MAX_INLINED_UNSAVED_EDITOR_BYTES = 1024 * 1024;


/**
 * First protocol version whose customizations carry list-shaped `enablement` rather than a plain
 * `enabled` boolean. Hosts below it reject the newer shape outright.
 *
 * TODO@osortega: delete this and `_withVersionedCustomizations` once every reachable host speaks
 * 0.8.0 — the cloud sandbox image was still on 0.7.0, and those hosts lose client customizations.
 */
const CUSTOMIZATION_ENABLEMENT_PROTOCOL_VERSION = '0.8.0';

export const UNOBSERVED_CLIENT_TOOL_GRACE_MS = 5000;
type AgentHostInvocationFailureStage = 'resolveSession' | 'provisionalSession' | 'sessionState' | 'authentication' | 'createSession' | 'subscribeSession' | 'prepareTurn' | 'dispatchTurn' | 'observeTurn';

interface IRestoredSubagentState extends IDisposable {
	readonly onDidChange: Event<void>;
	getState(): ISessionWithDefaultChat | undefined;
}

type ClientToolExecutionRequest = Omit<SessionToolClientExecutionRequest, 'toolCall'> & {
	readonly toolCall: ToolCallRunningState | ToolCallPendingConfirmationState;
};

type ObservedSessionInputRequest = Exclude<SessionInputRequest, SessionToolClientExecutionRequest> | ClientToolExecutionRequest;

type AgentHostInvocationFailedEvent = {
	requestId: string;
	provider: string;
	failureStage: AgentHostInvocationFailureStage;
	isFirstRequest: boolean;
	hasUserSelectedModel: boolean;
	errorName: string;
	errorCode: string | undefined;
	msg: string;
	callstack: string | undefined;
};

type AgentHostInvocationFailedClassification = {
	requestId: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The chat request identifier, used to correlate this failure with provider and host turn telemetry.' };
	provider: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The agent host provider handling the request.' };
	failureStage: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The bounded workbench adapter stage at which the request failed.' };
	isFirstRequest: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether this was the first request in the chat session.' };
	hasUserSelectedModel: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether the workbench request carried a selected language model identifier.' };
	errorName: { classification: 'CallstackOrException'; purpose: 'PerformanceAndHealth'; comment: 'The name of the exception.' };
	errorCode: { classification: 'CallstackOrException'; purpose: 'PerformanceAndHealth'; comment: 'The exception or protocol error code, when available.' };
	msg: { classification: 'CallstackOrException'; purpose: 'PerformanceAndHealth'; comment: 'The error message. VS Code telemetry scrubs file paths and likely secrets before transmission.' };
	callstack: { classification: 'CallstackOrException'; purpose: 'PerformanceAndHealth'; comment: 'The error stack. VS Code telemetry scrubs file paths and likely secrets before transmission.' };
	owner: 'roblourens';
	comment: 'Captures errors that prevent an agent host request from reaching a terminal host turn.';
};


// =============================================================================
// AgentHostSessionHandler - renderer-side handler for a single agent host
// chat session type. Bridges the protocol state layer with the chat UI:
// subscribes to session state, derives IChatProgress[] from immutable state
// changes, and dispatches client actions (turnStarted, toolCallConfirmed,
// turnCancelled) back to the server.
// =============================================================================

/**
 * Options threaded into {@link AgentHostSessionHandler._observeTurn}. The
 * same observation pipeline is used for live (`_handleTurn`), reconnected
 * (snapshot from `provideChatSessionContent`), and server-initiated turns
 * (`_watchForServerInitiatedTurns`). The differences are captured here:
 *
 * - {@link sink} routes emitted progress to either the agent invoke
 *   callback (live) or `chatSession.appendProgress` (reconnect /
 *   server-initiated).
 * - {@link snapshotToolCalls} carries whatever the snapshot already emitted
 *   for each tool call: a live `ChatToolInvocation` that per-tool setup adopts
 *   rather than recreating a UI handle, or a serialized part for a tool call
 *   that had already settled, which per-tool setup must not emit again.
 * - {@link seedEmittedLengths} prevents the always-on graph from re-emitting
 *   markdown / reasoning prefixes already covered by the snapshot.
 * - {@link onTurnEnded} fires once when the turn reaches a terminal state.
 */
/** The chat that renders a claimed request and, for a tool call, that chat's request. */
interface IRenderedRequestClaim {
	readonly sessionResource: URI;
	readonly chatRequestId?: string;
}

interface IObserveTurnOptions {
	readonly backendSession: URI;
	readonly sessionResource: URI;
	/**
	 * The chat channel URI (as a string) this turn's conversation actions
	 * (turn lifecycle, tool calls, input answers) dispatch to. For a session's
	 * default chat this is the default chat URI; for an additional peer chat it
	 * is that chat's URI. Resolved from the upstream session/chat state and
	 * stored in {@link AgentHostSessionHandler._chatURIsBySessionResource}.
	 */
	readonly chatURI: string;
	readonly turnId: string;
	readonly sink: (parts: IChatProgress[]) => void;
	readonly cancellationToken: CancellationToken;
	/**
	 * What `activeTurnToProgress` already emitted for each tool call in the
	 * reconnect snapshot, keyed by tool call id. A live `ChatToolInvocation` is
	 * adopted by per-tool setup; a serialized part means the tool call had
	 * already settled and is fully rendered, so per-tool setup emits nothing.
	 */
	readonly snapshotToolCalls?: ReadonlyMap<string, ChatToolInvocation | IChatToolInvocationSerialized>;
	/** Restored child content to adopt when its live observation starts. */
	readonly subagentSnapshot?: {
		readonly toolCalls: ReadonlyMap<string, ChatToolInvocation | IChatToolInvocationSerialized>;
		readonly waitForActivity: boolean;
	};
	readonly seedEmittedLengths?: ReadonlyMap<string, number>;
	readonly initialResponsePartCount?: number;
	/** Do not complete from an already-historical turn until this observer sees it active. */
	readonly requireActiveTurn?: boolean;
	/** Receives the final turn for structured result and error details, never markdown progress. */
	readonly onTurnEnded?: (lastTurn: Turn | undefined) => void;
	readonly onResponseText?: (text: string) => void;
	/** Receives live reasoning deltas of this turn; never set for subagent or replaying observers. */
	readonly onResponseReasoning?: (text: string) => void;
	readonly onOpenResponseResource?: (resource: ISlashCommandResource) => void;
	/**
	 * When set, this turn is being observed as part of a subagent session.
	 * Tool calls emitted into {@link sink} are tagged with this id so the
	 * renderer groups them under the parent subagent widget. Markdown,
	 * reasoning, errors, and input requests are not forwarded (the subagent's own
	 * session view renders those); nested subagents are observed recursively.
	 */
	readonly subAgentInvocationId?: string;
	/** For subagent turns, the root chat turn that spawned the subagent: the chat request its tools run for. */
	readonly rootTurnId?: string;
	/** Keeps descendant observations alive with their root subagent, rather than an individual child turn. */
	readonly subagentStore?: DisposableStore;
	readonly subagentSnapshots?: ISubagentContext['snapshots'];
	/**
	 * When set on a subagent turn observer, an observable that accumulates
	 * copilot credits reported by this subagent's turns. Subagent turn
	 * observers add their credits here; the value is surfaced on the subagent
	 * tool's hover and forwarded into the parent turn's shared accumulator so
	 * the session cost still includes them.
	 */
	readonly subAgentCreditsAccumulator?: ISettableObservable<number>;
	/** Receives the child's model identity and display name for its pill and hover. */
	readonly subAgentModelObservable?: ISettableObservable<ITurnModelInfo | undefined>;
}

interface IResumeTurnConfirmationData {
	readonly agentHostResumeTurn: true;
}

function isResumeTurnConfirmationData(value: unknown): value is IResumeTurnConfirmationData {
	return typeof value === 'object'
		&& value !== null
		&& 'agentHostResumeTurn' in value
		&& value.agentHostResumeTurn === true;
}

/**
 * Shared context for subagent observation within a parent turn. Tracks which
 * subagent tool calls already have observers so they aren't double-subscribed.
 */
interface ISubagentContext {
	readonly store: DisposableStore;
	readonly toolCalls: Map<string, ISettableObservable<{ toolCall: ToolCallState; invocation: ChatToolInvocation }>>;
	/** Active child-chat observers keyed by their spawning tool call. */
	readonly observations: DisposableMap<string, SubagentChatObservation>;
	readonly snapshots: Map<string, { readonly toolCalls: Map<string, ChatToolInvocation | IChatToolInvocationSerialized>; readonly completedTurnIds: Set<string> }>;
	readonly chats: IObservable<readonly { readonly resource: string; readonly parentChat: string; readonly toolCallId: string; readonly title: string; readonly status: SessionStatus; readonly modifiedAt: string }[]>;
}

class SubagentChatObservation extends DisposableStore {
	isChatAvailable = false;
	readonly hasActiveTurn = observableValue(this, true);

	constructor(readonly chatResource: string) {
		super();
	}
}

interface IOutputTerminalAttachment {
	sessionId?: string;
	/** The output the attachment registered for {@link sessionId}. */
	source?: IChatTerminalOutputSource;
	readonly disposable: MutableDisposable<IDisposable>;
}

interface IAgentHostMcpAuthenticationRequiredServer extends IChatMcpAuthenticationRequiredServer {
	readonly connectorName?: string;
}

function getMcpAuthenticationRequiredServers(sessionResource: URI, backendSession: URI, state: ISessionWithDefaultChat | undefined): IAgentHostMcpAuthenticationRequiredServer[] {
	const servers = state?.customizations?.flatMap(c => c.type === CustomizationType.McpServer
		? [c]
		: c.children?.filter(c => c.type === CustomizationType.McpServer) ?? []) ?? [];
	const toolAuthServerIds = new Set(state?.inputNeeded
		?.filter(request => request.kind === SessionInputRequestKind.ToolAuthentication)
		.map(request => request.kind === SessionInputRequestKind.ToolAuthentication
			? request.toolCall.contributor.customizationId
			: undefined)
		.filter(id => id !== undefined));
	return servers
		.filter(server => isCustomizationEnabled(server) && server.state.kind === McpServerStatus.AuthRequired && !toolAuthServerIds.has(server.id))
		.map((server): IAgentHostMcpAuthenticationRequiredServer => {
			const state = server.state as McpServerAuthRequiredState;
			return {
				id: sessionResource.authority + '/' + server.id,
				target: { kind: AuthenticateTargetKind.McpServer, session: backendSession.toString(), customizationId: server.id },
				name: server.name,
				connectorName: readMcpServerConnectorName(server),
				resource: state.resource.resource,
				oauthClient: state.oauthClient,
				authorizationServers: state.resource.authorization_servers,
				supportedScopes: state.resource.scopes_supported,
				requiredScopes: state.requiredScopes,
				reason: state.reason,
			};
		});
}

interface IStartServerRequestOptions {
	readonly metadata?: Record<string, unknown>;
	readonly modelId?: string;
	readonly modelConfiguration?: IChatSessionServerRequest['modelConfiguration'];
	readonly isSystemInitiated?: boolean;
	readonly requestSource?: IChatSessionServerRequest['requestSource'];
	readonly artifactRequest?: IChatSessionServerRequest['artifactRequest'];
	readonly systemInitiatedLabel?: string;
	readonly isHidden?: boolean;
	readonly isRequestHidden?: boolean;
	readonly timestamp?: number;
	readonly isTerminalRequest?: boolean;
	readonly resume?: boolean;
	readonly replacesRequestId?: string;
	readonly origin?: IChatSessionServerRequest['origin'];
}

function parseTimestamp(value: string): number | undefined {
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) ? timestamp : undefined;
}

/**
 * Sessions on a virtual workspace name its files by their `toAgentClientPath`, which the
 * model writes as plain absolute paths. Maps such a `file:` link back to the workspace resource.
 *
 * This leaks the agent host's virtual workspace path format into the client, which should
 * ideally receive links already in the URI space of the workspace it published. The host has
 * no markdown link rewriting layer to do that today, and adding one would need to buffer links
 * split across streamed deltas. If this is revisited, prefer having the host declare the
 * mapping on the session (e.g. "working directory `vscode-vfs://…` is addressed as
 * `/vscode-vfs/…`") and applying that declared prefix generically in
 * `rewriteAgentHostLinkTarget`, rather than hard-coding the path format here.
 */
function toVirtualWorkspaceLink(resolved: string, workingDirectory: string | undefined): string {
	const root = workingDirectory ? URI.parse(workingDirectory) : undefined;
	if (!root || root.scheme === Schemas.file) {
		return resolved;
	}
	let link: URI;
	try {
		link = URI.parse(resolved, true);
	} catch {
		return resolved;
	}
	if (link.scheme !== Schemas.file) {
		return resolved;
	}
	let resource: URI;
	try {
		// SDK paths carry no query, so the root's query (such as a ref) is restored for containment.
		resource = fromAgentClientPath(link.path).with({ query: root.query });
	} catch {
		// Host-local links (such as `file:///C:/...`) do not decode as SDK paths.
		return resolved;
	}
	if (!extUriBiasedIgnorePathCase.isEqualOrParent(resource, root)) {
		return resolved;
	}
	const query = [root.query, link.query].filter(Boolean).join('&');
	return resource.with({ query, fragment: link.fragment }).toString();
}

function getSubagentTiming(state: ISessionWithDefaultChat): { startedAt: number | undefined; duration: number | undefined } {
	const turns = state.activeTurn ? [...state.turns, state.activeTurn] : state.turns;
	const starts = turns
		.map(turn => turn.startedAt ? Date.parse(turn.startedAt) : undefined)
		.filter((timestamp): timestamp is number => timestamp !== undefined && Number.isFinite(timestamp));
	const startedAt = starts.length > 0 ? Math.min(...starts) : undefined;
	if (startedAt === undefined || state.activeTurn) {
		return { startedAt, duration: undefined };
	}
	const ends = state.turns.flatMap(turn => {
		const turnStartedAt = turn.startedAt ? Date.parse(turn.startedAt) : undefined;
		return turnStartedAt !== undefined && Number.isFinite(turnStartedAt) && typeof turn.duration === 'number' && Number.isFinite(turn.duration)
			? [turnStartedAt + Math.max(0, turn.duration)]
			: [];
	});
	const endedAt = ends.length > 0 ? Math.max(...ends) : undefined;
	return { startedAt, duration: endedAt !== undefined ? Math.max(0, endedAt - startedAt) : undefined };
}

const NEXT_ACTION_PREDICTION_DRAFT_SYNC_DEBOUNCE_MS = 400;

function requestMessage(text: string, attachments: readonly MessageAttachment[] | undefined, metadata: Record<string, unknown> | undefined, isSystemInitiated: boolean | undefined, origin?: IChatAgentRequest['agentHostMessageOrigin']): Message {
	return {
		text,
		origin: origin && (origin.kind !== MessageKind.User || !isSystemInitiated) ? origin : { kind: isSystemInitiated ? MessageKind.SystemNotification : MessageKind.User },
		...(attachments?.length ? { attachments: [...attachments] } : {}),
		...(metadata ? { _meta: metadata } : {}),
	};
}

/** Whether `err` reports that the host has no such resource (AHP `NotFound`). */
export function isNotFoundError(err: unknown): boolean {
	return err instanceof ProtocolError && err.code === AHP_NOT_FOUND;
}

/**
 * Extracts a user-facing message from a session-load failure so the actual cause
 * (e.g. a git worktree-recreation error) is shown instead of a generic message.
 * Strips the `Failed to restore session <uri>: ` wrapper that `AgentService`
 * adds around restore failures. Returns `undefined` when no message is available.
 */
export function unwrapSessionLoadErrorMessage(err: unknown): string | undefined {
	const message = err instanceof Error ? err.message : (typeof err === 'string' ? err : undefined);
	if (!message) {
		return undefined;
	}

	// The session URI in the prefix contains `scheme:/…` (colon-slash), never
	// `: ` (colon-space), so the non-greedy match stops at the wrapper separator.
	return message.replace(/^Failed to restore session .+?: /, '');
}

/**
 * Resolves a session's last-used model selection from its live turns. Model
 * selection moved off the session/chat summary and onto each {@link Message};
 * the value to default to is the one carried by the most recent turn (the
 * active turn if one is running, else the last completed turn).
 */
function lastTurnModelSelection(state: ISessionWithDefaultChat | undefined): ModelSelection | undefined {
	return lastTurnMessage(state)?.model;
}

/**
 * The model a turn sent without a selection runs on: the host keeps a chat's model until a turn selects another, and
 * a turn sent without one records none. A replacement turn inherits only selections in the history it keeps.
 */
function currentTurnModelSelection(
	state: Pick<ChatState, 'activeTurn' | 'turns'> | Error | undefined,
	retainedTurns?: readonly Turn[],
): ModelSelection | undefined {
	if (state instanceof Error) {
		return undefined;
	}
	const activeModel = retainedTurns === undefined ? state?.activeTurn?.message.model : undefined;
	return activeModel ?? (retainedTurns ?? state?.turns)?.findLast(turn => turn.message.model)?.message.model;
}

/**
 * Whether a progress emission counts as the turn's first visible progress
 * for time-to-first-progress telemetry. Mirrors the agent host's own
 * definition (text delta, response part, tool call start, or reasoning).
 */
function isFirstVisibleProgressPart(part: IChatProgress): boolean {
	return part.kind === 'markdownContent' || part.kind === 'thinking' || part.kind === 'toolInvocation';
}

function lastTurnMessage(state: ISessionWithDefaultChat | undefined): Message | undefined {
	return state?.activeTurn?.message ?? (state && state.turns.length ? state.turns[state.turns.length - 1].message : undefined);
}

function emptyDraftFromLastTurn(state: ISessionWithDefaultChat): Message | undefined {
	const message = lastTurnMessage(state);
	if (!message?.model && !message?.agent) {
		return undefined;
	}
	return {
		text: '',
		origin: { kind: MessageKind.User },
		...(message.model ? { model: message.model } : {}),
		...(message.agent ? { agent: message.agent } : {}),
	};
}

type ForkInitialMessageSource = Pick<ChatState, 'activeTurn' | 'turns'>;

/** The draft the chat channel holds, so we only send real changes and can keep its model. */
export class DraftSyncState {
	private _synced: Message | undefined;
	private _remoteModel: ModelSelection | undefined;

	constructor(remoteDraft: Message | undefined) {
		this._synced = remoteDraft;
		this._remoteModel = remoteDraft?.model;
	}

	get synced(): Message | undefined {
		return this._synced;
	}

	/**
	 * The chosen model the channel holds, which a local fallback must not overwrite. Recorded on
	 * publish as well as on receive: a window never sees its own draft echo back through the channel.
	 */
	get remoteModel(): ModelSelection | undefined {
		return this._remoteModel;
	}

	applyRemote(remoteDraft: Message | undefined): void {
		this._synced = remoteDraft;
		this._remoteModel = remoteDraft?.model;
	}

	shouldPublish(outgoing: Message | undefined, chosen = false): boolean {
		if (equals(this._synced, outgoing)) {
			return false;
		}
		this._synced = outgoing;
		// Only a chosen model is worth protecting; recording a stand-in would pin the channel to it.
		if (chosen) {
			this._remoteModel = outgoing?.model;
		}
		return true;
	}
}

/**
 * Map a local {@link ConfirmedReason} (how the {@link ChatToolInvocation}
 * resolved its confirmation gate) to the protocol's
 * {@link ToolCallConfirmationReason}. Only called for approved reasons
 * ({@link ToolConfirmKind.Denied} / {@link ToolConfirmKind.Skipped} are
 * handled by the `approved: false` branch).
 */
function confirmedReasonToProtocol(reason: ConfirmedReason | undefined): ToolCallConfirmationReason {
	switch (reason?.type) {
		case ToolConfirmKind.ConfirmationNotNeeded:
			return ToolCallConfirmationReason.NotNeeded;
		case ToolConfirmKind.Setting:
		case ToolConfirmKind.LmServicePerTool:
			return ToolCallConfirmationReason.Setting;
		default:
			return ToolCallConfirmationReason.UserAction;
	}
}

function confirmedReasonToDecisionSource(reason: ConfirmedReason, cancellationToken: CancellationToken): AgentPermissionDecisionSource | undefined {
	switch (reason.type) {
		case ToolConfirmKind.UserAction:
			return 'human_response';
		case ToolConfirmKind.ConfirmationNotNeeded:
		case ToolConfirmKind.Setting:
		case ToolConfirmKind.LmServicePerTool:
			return 'host_policy';
		case ToolConfirmKind.Denied:
		case ToolConfirmKind.Skipped:
			switch (reason.source) {
				case 'user':
					return 'human_response';
				case 'hook':
				case 'riskAssessment':
					return 'host_policy';
				default:
					return cancellationToken.isCancellationRequested ? 'unattended_fallback' : undefined;
			}
	}
}

/**
 * Takes the feedback typed with a confirmation answer. It goes only with a
 * person's answer, and only to a host that offered to take it.
 */
function takeConfirmationFeedback(invocation: ChatToolInvocation, toolCall: ToolCallState, decisionSource: AgentPermissionDecisionSource | undefined): string | undefined {
	const userFeedback = decisionSource === 'human_response' && readToolCallMeta(toolCall)['vscode.assistedApprovalFeedbackAccepted']
		? invocation.confirmationFeedback?.trim() || undefined
		: undefined;
	invocation.confirmationFeedback = undefined;
	return userFeedback;
}

function getClientToolPreApproval(toolCall: ToolCallState): ConfirmedReason | undefined {
	if (readToolCallMeta(toolCall).autoApproveBySetting === true) {
		return { type: ToolConfirmKind.Setting, id: SessionConfigKey.AutoApprove };
	}

	// Only trust `Running` and `AuthRequired` as evidence of a genuine
	// approval: they can only be entered after the agent host confirmed the
	// call, so their `confirmed` reason is authoritative. `Completed` and
	// `PendingResultConfirmation` are excluded because the reducer
	// synthesizes a `NotNeeded` confirmation when a `ChatToolCallComplete`
	// arrives while the call is still `PendingConfirmation`, which would
	// otherwise let us falsely confirm and execute a call that was never
	// approved.
	switch (toolCall.status) {
		case ToolCallStatus.Running:
		case ToolCallStatus.AuthRequired:
			switch (toolCall.confirmed) {
				case ToolCallConfirmationReason.NotNeeded:
					return { type: ToolConfirmKind.ConfirmationNotNeeded };
				case ToolCallConfirmationReason.Setting:
					return { type: ToolConfirmKind.Setting, id: SessionConfigKey.AutoApprove };
				case ToolCallConfirmationReason.UserAction:
					return { type: ToolConfirmKind.UserAction };
			}
	}

	return undefined;
}

/**
 * Returns the tool call's `_meta` with the transient
 * {@link IToolCallMeta.toolSearchCandidates} corpus removed. Always returns an
 * object (never `undefined`) so a completion action can force-replace the prior
 * `_meta` — the reducer keeps the existing bag when an action omits one, so an
 * explicit empty replacement is what actually drops the candidates.
 */
function metaWithoutToolSearchCandidates(source: { readonly _meta?: Record<string, unknown> }): Record<string, unknown> {
	const meta = { ...source._meta };
	delete meta['toolSearchCandidates'];
	return meta;
}

async function resolveToolInput(connection: IAgentConnection, toolInput: ToolInput | undefined): Promise<string> {
	if (toolInput === undefined) {
		return '{}';
	}
	if (typeof toolInput === 'string') {
		return toolInput;
	}
	const result = await connection.resourceRead(URI.parse(toolInput.uri));
	return result.encoding === ContentEncoding.Base64 ? decodeBase64(result.data).toString() : result.data;
}

/**
 * Converts carousel answers (IChatQuestionAnswers) to protocol
 * ChatInputAnswer records, preserving the question kind for freeform selections.
 */
export function convertCarouselAnswers(raw: IChatQuestionAnswers, questions: readonly ChatInputQuestion[] = []): Record<string, ChatInputAnswer> {
	const answers: Record<string, ChatInputAnswer> = {};
	const questionKinds = new Map(questions.map(question => [question.id, question.kind]));
	for (const [qId, answer] of Object.entries(raw)) {
		if (typeof answer === 'string') {
			answers[qId] = {
				state: ChatInputAnswerState.Submitted,
				value: { kind: ChatInputAnswerValueKind.Text, value: answer },
			};
		} else if (answer && typeof answer === 'object') {
			const multi = answer as IChatMultiSelectAnswer;
			const single = answer as IChatSingleSelectAnswer;
			if (Array.isArray(multi.selectedValues)) {
				// Multi-select answer
				answers[qId] = {
					state: ChatInputAnswerState.Submitted,
					value: {
						kind: ChatInputAnswerValueKind.SelectedMany,
						value: multi.selectedValues,
						freeformValues: multi.freeformValue ? [multi.freeformValue] : undefined,
					},
				};
			} else if (single.selectedValue && questionKinds.get(qId) === ChatInputQuestionKind.Boolean) {
				answers[qId] = {
					state: ChatInputAnswerState.Submitted,
					value: {
						kind: ChatInputAnswerValueKind.Boolean,
						value: single.selectedValue === BOOLEAN_TRUE_OPTION_ID,
					},
				};
			} else if (single.selectedValue || (single.freeformValue && questionKinds.get(qId) === ChatInputQuestionKind.SingleSelect)) {
				// Single-select answer
				answers[qId] = {
					state: ChatInputAnswerState.Submitted,
					value: {
						kind: ChatInputAnswerValueKind.Selected,
						value: single.selectedValue ?? '',
						freeformValues: single.freeformValue ? [single.freeformValue] : undefined,
					},
				};
			} else if (single.freeformValue) {
				// Freeform-only answer (no selection)
				answers[qId] = {
					state: ChatInputAnswerState.Submitted,
					value: { kind: ChatInputAnswerValueKind.Text, value: single.freeformValue },
				};
			}
		}
	}
	return answers;
}

function inputRequestResponsePartKey(part: InputRequestResponsePart): string {
	return `ir:${part.request.id}:${JSON.stringify({ ...part.request, answers: undefined })}`;
}

/** `defaultChat` is the session's advertised default chat, which inherits the session title while untitled. */
function getChatTitle(state: Pick<SessionState, 'chats' | 'title'>, chatURI: string, defaultChat: string | undefined): string | undefined {
	const chat = state.chats.find(chat => chat.resource === chatURI);
	if (!chat) {
		return undefined;
	}
	return chat.title || (chatURI === defaultChat ? state.title : undefined);
}

/**
 * The live invocation the reconnect snapshot emitted for this tool call, if
 * any. A tool call the snapshot rendered as a serialized part has no live
 * handle to adopt.
 */
function snapshotInvocationToAdopt(opts: IObserveTurnOptions, toolCallId: string): ChatToolInvocation | undefined {
	const emitted = opts.snapshotToolCalls?.get(toolCallId);
	return emitted instanceof ChatToolInvocation ? emitted : undefined;
}

// =============================================================================
// Chat session
// =============================================================================

type HistoryWindowChange = 'page' | 'window' | 'metadata';

class AgentHostChatSession extends Disposable implements IChatSession {
	readonly progressObs = observableValue<IChatProgress[]>('agentHostProgress', []);
	readonly isCompleteObs = observableValue<boolean>('agentHostComplete', true);
	readonly isReadOnly: IObservable<boolean>;
	readonly isInputBlocked: IObservable<boolean>;
	readonly retryInput: (() => Promise<void>) | undefined;
	readonly canvasContext: IObservable<ICanvasContext | undefined> | undefined;
	readonly modelConfigurationState: IObservable<IAgentModelConfigurationReport | undefined>;
	private readonly _inputState: AgentHostChatInputState | undefined;
	private readonly _sessionState = observableValue<IObservable<SessionState | undefined>>(this, constObservable(undefined));
	private readonly _chatState = observableValue<IObservable<ChatState | undefined>>(this, constObservable(undefined));
	readonly backgroundShellCount = derived(this, reader =>
		this._chatState.read(reader).read(reader)?.backgroundWork?.filter(work => work.kind === BackgroundWorkKind.Shell).length);
	readonly sideChatOrigin = derived<IChatSideChatOrigin | undefined>(this, reader => {
		if (this._disposed.read(reader)) {
			return undefined;
		}
		const session = this._sessionState.read(reader).read(reader);
		const chat = this._chatState.read(reader).read(reader);
		const origin = session?.chats.find(summary => summary.resource === chat?.resource)?.origin;
		if (!session || origin?.kind !== ChatOriginKind.SideChat) {
			return undefined;
		}
		const sourceChat = session.chats.find(summary => summary.resource === origin.chat);
		return {
			sourceSessionResource: getAgentHostSessionResource(this.sessionResource).with({
				fragment: origin.chat === session.defaultChat ? '' : getAgentHostChatId(origin.chat),
			}),
			sourceTurnId: origin.turnId,
			sourceTitle: sourceChat?.title,
			selection: origin.selection ? { text: origin.selection.text } : undefined,
		};
	});
	private readonly _disposed = observableValue(this, false);
	private readonly _onDidChangeCanvasDefinitions = this._register(new Emitter<void>());
	private readonly _canvasDefinitionsTracking = this._register(new MutableDisposable<IDisposable>());
	private readonly _promptCacheTracking = this._register(new MutableDisposable<IDisposable>());
	private readonly _sandboxNotification = this._register(new MutableDisposable<AgentHostSandboxNotification>());
	private readonly _subagentTurnStores = this._register(new DisposableMap<string, DisposableStore>());

	private readonly _onWillDispose = this._register(new Emitter<void>());
	readonly onWillDispose = this._onWillDispose.event;

	private readonly _onDidStartServerRequest = this._register(new Emitter<IChatSessionServerRequest>());
	readonly onDidStartServerRequest = this._onDidStartServerRequest.event;
	private readonly _onDidChangeHistory = this._register(new Emitter<readonly IChatSessionHistoryItem[]>());
	readonly onDidChangeHistory = this._onDidChangeHistory.event;
	get history(): readonly IChatSessionHistoryItem[] { return this._history; }

	private _loadingOlderHistory: Promise<void> | undefined;
	readonly olderHistoryCursor = derived(this, reader =>
		this._fetchTurns && !this._disposed.read(reader) ? this._chatState.read(reader).read(reader)?.turnsNextCursor : undefined);
	readonly olderHistoryUnavailable = derived(this, reader =>
		!this._fetchTurns && this._chatState.read(reader).read(reader)?.turnsNextCursor !== undefined);

	async loadOlderHistory(): Promise<void> {
		const chat = this._chatState.get().get();
		if (!this._fetchTurns || !chat || chat.turnsNextCursor === undefined || this._store.isDisposed) {
			return;
		}
		this._loadingOlderHistory ??= this._fetchTurns(URI.parse(chat.resource), chat.turnsNextCursor)
			.finally(() => this._loadingOlderHistory = undefined);
		await this._loadingOlderHistory;
	}

	readonly ownsHistoryRequestIds = true;

	reconcileHistory(chat: ChatState, project: (turns: readonly Turn[]) => IChatSessionHistoryItem[], reason: HistoryWindowChange): readonly Turn[] | undefined {
		const previous = this._historyTurns;
		const window = chat.turns;
		if (previous === window && reason !== 'metadata') {
			return undefined;
		}
		// Only the first turn of a partial window can vouch for a cached prefix before it.
		const anchor = chat.turnsNextCursor !== undefined && window.length ? previous.findIndex(turn => turn.id === window[0].id) : -1;
		const prefix = previous.slice(0, Math.max(0, anchor));
		const windowIds = new Set(window.map(turn => turn.id));
		const turns = prefix.length && !prefix.some(turn => windowIds.has(turn.id)) ? [...prefix, ...window] : window;
		const added = turns.length - previous.length;
		const activeId = chat.activeTurn?.id;
		const activeIndex = activeId !== undefined ? this._history.findLastIndex(item => item.type === 'request' && item.id === activeId) : -1;
		const active = activeIndex < 0 ? [] : this._history.slice(activeIndex, activeIndex + 2);
		let history: readonly IChatSessionHistoryItem[];
		const previousIds = reason === 'page' ? new Set(previous.map(turn => turn.id)) : undefined;
		const older = previousIds ? window.filter(turn => !previousIds.has(turn.id)) : [];
		// turnsToHistory emits a request/response pair per completed turn, followed separately by the restored active pair.
		const completed = this._history.slice(0, previous.length * 2);
		if (reason === 'page' && added > 0 && older.length === added && previous.every((turn, i) => equals(turn, turns[i + added]))) {
			history = [...project(older), ...completed, ...active];
		} else if (reason !== 'metadata' && added >= 0 && previous.every((turn, i) => equals(turn, turns[i]))) {
			history = [...completed, ...project(turns.slice(previous.length)), ...active];
		} else {
			history = [...project(turns), ...active];
		}
		this._historyTurns = turns;
		if (history.length !== this._history.length || history.some((item, index) => item !== this._history[index])) {
			this._history = history;
			this._onDidChangeHistory.fire(history);
		}
		return turns.length !== previous.length || turns.some((turn, i) => turn.id !== previous[i].id) ? turns : undefined;
	}

	readonly interruptActiveResponseCallback: IChatSession['interruptActiveResponseCallback'];
	get forkSession(): IChatSession['forkSession'] {
		return this._supportsFork() ? this._forkSessionIfWritable : undefined;
	}
	private readonly _forkSessionIfWritable: NonNullable<IChatSession['forkSession']>;
	get createSideChat(): IChatSession['createSideChat'] {
		return this._supportsSideChat() ? this._createSideChatIfWritable : undefined;
	}
	private readonly _createSideChatIfWritable: NonNullable<IChatSession['createSideChat']>;
	readonly renameSession: IChatSession['renameSession'];
	readonly transferredState: IChatSession['transferredState'];
	prepareForClientTools: IChatSession['prepareForClientTools'];

	constructor(
		readonly sessionResource: URI,
		private _history: readonly IChatSessionHistoryItem[],
		private _historyTurns: readonly Turn[],
		readonly historyLoadError: IChatSession['historyLoadError'],
		readonly title: string | undefined,
		backendSession: URI,
		toLanguageModelId: (rawModelId: string) => string | undefined,
		sessionSubscription: IAgentSubscription<SessionState> | undefined,
		chatSubscription: IAgentSubscription<ChatState> | undefined,
		canvases: { readonly provider: AgentHostCanvasCollection; readonly available: IObservable<boolean> } | undefined,
		private readonly _promptCacheNotification: AgentHostPromptCacheNotification | undefined,
		refreshChat: (() => Promise<void>) | undefined,
		private readonly _fetchTurns: IAgentConnection['fetchTurns'],
		private readonly _forkSession: NonNullable<IChatSession['forkSession']>,
		private readonly _renameSession: ((title: string, token: CancellationToken) => Promise<void>),
		transferredState: IChatSession['transferredState'],
		initialProgress: IChatProgress[] | undefined,
		historySubagentObservations: IDisposable,
		onDispose: () => void,
		interruptActiveResponse: () => boolean,
		private readonly _supportsFork: () => boolean,
		private readonly _createSideChat: NonNullable<IChatSession['createSideChat']>,
		private readonly _supportsSideChat: () => boolean,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();

		this.modelConfigurationState = derived(this, reader => {
			const session = this._sessionState.read(reader).read(reader);
			const chat = this._chatState.read(reader).read(reader);
			const report = chat ? readAgentModelConfigurationReport(session?.config?.values, chat.resource) : undefined;
			if (!report || this._disposed.read(reader)) {
				return undefined;
			}
			const models = Object.fromEntries(Object.entries(report.models).flatMap(([rawId, options]) => {
				const id = toLanguageModelId(rawId);
				return id ? [[id, options]] : [];
			}));
			const id = report.current ? toLanguageModelId(report.current.id) : undefined;
			return { models, ...(id && report.current ? { current: { ...report.current, id } } : {}) };
		});

		const providerInputState = derived(this, reader => {
			const session = this._sessionState.read(reader).read(reader);
			const chat = this._chatState.read(reader).read(reader);
			return session && chat && !((session.status | chat.status) & SessionStatus.IsArchived) ? readChatInputState(session, chat.resource) : undefined;
		});
		this._inputState = refreshChat ? this._register(this._instantiationService.createInstance(AgentHostChatInputState, sessionResource, providerInputState, refreshChat)) : undefined;
		this.isInputBlocked = this._inputState?.isInputBlocked ?? constObservable(false);
		this.retryInput = this._inputState ? () => this._inputState!.retry() : undefined;
		this.isReadOnly = derived(this, reader => {
			if (this._disposed.read(reader)) {
				return true;
			}
			const sessionArchived = Boolean((this._sessionState.read(reader).read(reader)?.status ?? 0) & SessionStatus.IsArchived);
			const chat = this._chatState.read(reader).read(reader);
			return (!chat && new URLSearchParams(this.sessionResource.query).has(CHAT_SUBAGENT_RESOURCE_QUERY_PARAM))
				|| isChatReadOnly(chat?.interactivity, sessionArchived);
		});
		this.setStateSubscriptions(sessionSubscription, chatSubscription);
		if (canvases) {
			const presentationChat = derived(this, reader => this._disposed.read(reader) ? undefined : this._chatState.read(reader).read(reader));
			const references = derivedOpts<readonly CanvasReference[] | undefined>({
				owner: this,
				equalsFn: (first, second) => equalsIfDefined(first, second, (a, b) => arrayEquals(a, b, (left, right) => left.resource === right.resource)),
			}, reader => {
				const chat = presentationChat.read(reader);
				return chat ? (chat.canvases ?? []) : undefined;
			});
			const owner = derivedOpts<ICanvasOwner | undefined>({ owner: this, equalsFn: (first, second) => first === second || (!!first && !!second && isCanvasOwner(first, second)) }, reader => {
				const session = this._sessionState.read(reader).read(reader);
				const chat = this._chatState.read(reader).read(reader);
				return !this._disposed.read(reader) && canvases.available.read(reader) && session?.lifecycle === SessionLifecycle.Ready && chat
					? { providerId: canvases.provider.providerId, session: backendSession, chat: URI.parse(chat.resource, true) }
					: undefined;
			});
			this.canvasContext = derived(this, reader => {
				const reference = owner.read(reader);
				return reference ? canvases.provider.createContext(reference, references, presentationChat, this._onDidChangeCanvasDefinitions.event) : undefined;
			});
		}

		const hasActiveTurn = initialProgress !== undefined;
		this.transferredState = transferredState;
		if (hasActiveTurn) {
			this.isCompleteObs.set(false, undefined);
			this.progressObs.set(initialProgress, undefined);
		}

		this._register(historySubagentObservations);
		this._register(toDisposable(onDispose));

		// Always provide an interrupt callback so the chat UI's stop button
		// can cancel a remote turn at any time. The callback resolves the
		// current active turn at call time and dispatches ChatTurnCancelled.
		this.interruptActiveResponseCallback = async () => !this._disposed.get() && interruptActiveResponse();

		this._forkSessionIfWritable = (request, token, options) => {
			if (this.isReadOnly.get()) {
				throw new Error('Session is read-only');
			}
			return this._forkSession(request, token, options);
		};
		this._createSideChatIfWritable = (turnId, token, selection, includeSourceContext) => {
			if (this.isReadOnly.get()) {
				throw new Error('Session is read-only');
			}
			return this._createSideChat(turnId, token, selection, includeSourceContext);
		};
		this.renameSession = (title, token) => {
			if (this.isReadOnly.get()) {
				throw new Error('Session is read-only');
			}
			return this._renameSession(title, token);
		};
	}

	setStateSubscriptions(sessionSubscription: IAgentSubscription<SessionState> | undefined, chatSubscription: IAgentSubscription<ChatState> | undefined): void {
		this._canvasDefinitionsTracking.value = chatSubscription
			? getAgentHostCanvasDefinitionsChangedEvent(chatSubscription)(() => this._onDidChangeCanvasDefinitions.fire())
			: undefined;
		this._promptCacheTracking.clear();
		this._promptCacheTracking.value = sessionSubscription ? this._promptCacheNotification?.trackSession(this.sessionResource, sessionSubscription) : undefined;
		this._sandboxNotification.clear();
		if (sessionSubscription) {
			this._sandboxNotification.value = this._instantiationService.createInstance(AgentHostSandboxNotification, this.sessionResource, sessionSubscription);
		}
		transaction(tx => {
			this._sessionState.set(sessionSubscription ? observableFromSubscription(this, sessionSubscription) : constObservable(undefined), tx);
			this._chatState.set(chatSubscription ? observableFromSubscription(this, chatSubscription) : constObservable(undefined), tx);
		});
	}

	override dispose(): void {
		// Fire `onWillDispose` BEFORE `super.dispose()` so listeners (notably
		// `ContributedChatSessionData` in `ChatSessionsService`) can evict
		// this session from their caches.
		if (!this._store.isDisposed) {
			this._disposed.set(true, undefined);
			// A disposed session can no longer report the end of its active
			// turn, so finish it now. Otherwise a ChatModel still bound to it
			// (e.g. after the remote connection was replaced) stays in
			// progress, which keeps the model alive and makes a later open
			// reuse it instead of loading the session's current state.
			this.complete();
			this._onWillDispose.fire();
		}
		super.dispose();
	}

	/**
	 * Registers a disposable to be cleaned up when this session is disposed.
	 */
	registerDisposable<T extends IDisposable>(disposable: T): T {
		return this._register(disposable);
	}

	createSubagentTurnStore(turnId: string): DisposableStore {
		const store = new DisposableStore();
		this._subagentTurnStores.set(turnId, store);
		return store;
	}

	releaseSubagentTurnStore(turnId: string, store: DisposableStore): void {
		if (this._subagentTurnStores.get(turnId) === store) {
			this._subagentTurnStores.deleteAndDispose(turnId);
		}
	}

	/**
	 * Appends new progress items to the observable. Used by the reconnection
	 * flow to stream ongoing state changes into the chat UI.
	 */
	appendProgress(items: IChatProgress[]): void {
		const current = this.progressObs.get();
		this.progressObs.set([...current, ...items], undefined);
	}

	/**
	 * Marks the active turn as complete.
	 */
	complete(): void {
		this.isCompleteObs.set(true, undefined);
	}

	/**
	 * Called by the session handler when a server-initiated turn starts.
	 * Resets the progress observable and signals listeners to create a new
	 * request+response pair in the chat model. `turnId` is the provider's turn
	 * id and is adopted as the chat request id, so features that address a turn
	 * by request id (side chats, forks) can resolve it against the host.
	 */
	startServerRequest(turnId: string, prompt: string, variableData?: IChatRequestVariableData, options?: IStartServerRequestOptions): void {
		this._logService.info('[AgentHost] Server-initiated request started');
		transaction(tx => {
			this.progressObs.set([], tx);
			this.isCompleteObs.set(false, tx);
		});
		this._onDidStartServerRequest.fire({
			id: turnId,
			prompt,
			...(options?.metadata ? { metadata: options.metadata } : {}),
			variableData,
			...(options?.modelId ? { modelId: options.modelId, modelConfiguration: options.modelConfiguration } : {}),
			isSystemInitiated: options?.isSystemInitiated,
			requestSource: options?.requestSource,
			...(options?.artifactRequest ? { artifactRequest: options.artifactRequest } : {}),
			systemInitiatedLabel: options?.systemInitiatedLabel,
			isHidden: options?.isHidden,
			isRequestHidden: options?.isRequestHidden,
			timestamp: options?.timestamp,
			isTerminalRequest: options?.isTerminalRequest,
			resume: options?.resume,
			...(options?.replacesRequestId ? { replacesRequestId: options.replacesRequestId } : {}),
			origin: options?.origin,
		});
	}
}

// =============================================================================
// Session handler
// =============================================================================

export interface IAgentHostSessionHandlerConfig {
	readonly provider: AgentProvider;
	/**
	 * The URI scheme the host addresses sessions under, when it differs from
	 * {@link provider}. Defaults to {@link provider}.
	 *
	 * Session URIs are client-chosen. For agents core spawns, core picks the URI and
	 * uses the provider as the scheme. For sessions core *joins* rather than creates
	 * (cloud sandbox, where Mission Control created the session as `ahp-session:/<id>`),
	 * the creator's scheme must be used because the host's registry is keyed by the
	 * exact URI — while the UI still routes the session to the `copilot` provider.
	 */
	readonly backendSessionScheme?: string;
	readonly agentId: string;
	readonly sessionType: string;
	readonly fullName: string;
	readonly description: string;
	/** The agent connection to use for this handler. */
	readonly connection: IAgentConnection;
	/** Sanitized connection authority for constructing vscode-agent-host:// URIs. */
	readonly connectionAuthority: string;
	/**
	 * Whether sessions can present canvases, or `undefined` when they never can.
	 * Observable because availability can change, e.g. with remote browser proxying.
	 */
	readonly supportsCanvasPresentation?: IObservable<boolean>;
	/** Mirrors host-scoped URL and terminal grants to user settings only for the local agent host. */
	readonly mirrorsPermissionGrants?: boolean;
	/**
	 * Whether a managed plugin preparation failure offers a Retry link. Only the
	 * local Agent Host management connection can retry, so other hosts show the
	 * failure as plain text.
	 */
	readonly supportsManagedPluginRetry?: boolean;
	/**
	 * Whether Computer Use setup requests show the setup card that opens the permission setup modal. Only the local
	 * Agent Host of a native macOS window publishes that setup; elsewhere the requests keep their ordinary questions.
	 */
	readonly supportsComputerUseSetup?: boolean;
	/** Opt-in for hosts that remove consumed steering before publishing its transcript turn. */
	readonly retainConsumedSteeringMessages?: boolean;
	/** Whether sending a message requires workspace trust. Defaults to true. */
	readonly requiresWorkspaceTrust?: boolean;
	/** Extension identifier for the registered agent. Defaults to 'vscode.agent-host'. */
	readonly extensionId?: string;
	/** Extension display name for the registered agent. Defaults to 'Agent Host'. */
	readonly extensionDisplayName?: string;
	/**
	 * Optional callback to resolve a working directory for a new session.
	 * If not provided or unresolved, session resource resolvers are consulted before
	 * falling back to the first workspace folder. An explicit `null` means the host
	 * must choose the directory, so no local fallback is substituted.
	 */
	readonly resolveWorkingDirectory?: (sessionResource: URI) => RequestedWorkingDirectory;
	/** Prepares a new session's directory before resolving its customization scope and creating it. */
	readonly prepareSession?: (sessionResource: URI, token: CancellationToken) => Promise<void>;
	/** Whether a final-looking chat resource is still a client-side draft. */
	readonly isNewSession?: (sessionResource: URI) => boolean;
	/**
	 * Configuration a new session is created with, e.g. choices made on a draft that had no
	 * backend to hold them. Overrides the window defaults; the request's own config still wins.
	 */
	readonly resolveInitialSessionConfig?: (sessionResource: URI) => Record<string, unknown> | undefined;
	/**
	 * Further vendors whose model identifiers address this session type's models, such as the
	 * type a session was drafted under before it was bound to this one.
	 */
	readonly modelIdentifierAliases?: readonly string[];
	/** Whether a title the host reports is a stand-in (e.g. the session id) that must not replace the chat's title. */
	readonly isSessionTitlePlaceholder?: (title: string, sessionResource: URI) => boolean;
	/** Uses the session title and rename channel for the default chat instead of an independent chat title. */
	readonly useSessionTitleForDefaultChat?: boolean;
	/** Called after a locally-created session has been accepted by the backend. */
	readonly onSessionMaterialized?: (sessionResource: URI) => void;
	/**
	 * Optional callback invoked when the server rejects an operation because
	 * authentication is required. Should trigger interactive authentication
	 * and return true if the user authenticated successfully.
	 *
	 * @param protectedResources The protected resources from the agent's root
	 *   state that require authentication.
	 */
	readonly resolveAuthentication?: (protectedResources: ProtectedResourceMetadata[]) => Promise<boolean>;
	readonly promptCacheNotification?: AgentHostPromptCacheNotification;
}

/**
 * Converts a UTF-16 code-unit offset in `text` to a 1-based Monaco
 * `IPosition`. Used to translate AHP completion-item ranges (which use
 * offsets) into Monaco-style positions for the chat input.
 */
function offsetToPosition(text: string, offset: number): IPosition {
	let lineNumber = 1;
	let column = 1;
	const limit = Math.min(offset, text.length);
	for (let i = 0; i < limit; i++) {
		if (text.charCodeAt(i) === 10 /* \n */) {
			lineNumber++;
			column = 1;
		} else {
			column++;
		}
	}
	return { lineNumber, column };
}

/** Compares active-client state, ignoring undefined object properties omitted by JSON. */
function equalsActiveClientState(one: unknown, other: unknown): boolean {
	if (one === other) {
		return true;
	}
	if (Array.isArray(one) || Array.isArray(other)) {
		return Array.isArray(one) && Array.isArray(other)
			&& one.length === other.length
			&& one.every((value, index) => equalsActiveClientState(value, other[index]));
	}
	if (!one || !other || typeof one !== 'object' || typeof other !== 'object') {
		return false;
	}
	const oneObject = one as Record<string, unknown>;
	const otherObject = other as Record<string, unknown>;
	const oneKeys = Object.keys(oneObject).filter(key => oneObject[key] !== undefined);
	const otherKeys = Object.keys(otherObject).filter(key => otherObject[key] !== undefined);
	return oneKeys.length === otherKeys.length
		&& oneKeys.every(key => Object.hasOwn(otherObject, key) && equalsActiveClientState(oneObject[key], otherObject[key]));
}

class ActiveClientEntry extends Disposable {

	private readonly _activeClient: IObservable<SessionActiveClient>;
	private readonly _baseToolNames: IObservable<ReadonlySet<string>>;
	private readonly _state = observableValue(this, true);
	private readonly _cancellation = new CancellationTokenSource();
	private readonly _reconcileSignal = observableValue(this, 0);
	private readonly _stateSubscription = this._register(new MutableDisposable<IDisposable>());
	private readonly _publishDelayer: Delayer<void>;
	private _backendSession: URI | undefined;
	private _claimRequested = false;
	private _lastPublished: SessionActiveClient | undefined;

	constructor(
		private readonly _scope: IAgentCustomizationScope,
		sessionTools: IReference<IObservable<readonly ToolDefinition[]>>,
		appTools: IObservable<readonly ToolDefinition[]>,
		connection: Pick<IAgentConnection, 'clientId' | 'resourceUris'>,
		debounceDelay: number,
		private readonly _getSessionState: (backendSession: URI) => SessionState | undefined,
		private readonly _dispatch: (backendSession: URI, action: ClientSessionAction) => void,
	) {
		super();
		const scopedActiveClient = _scope.activeClient(connection.clientId, connection.resourceUris);
		this._baseToolNames = derived(this, reader => new Set([
			...scopedActiveClient.read(reader).tools,
			...sessionTools.object.read(reader),
		].map(tool => tool.name)));
		this._activeClient = derived(this, reader => composeSessionActiveClient(
			scopedActiveClient.read(reader),
			sessionTools.object.read(reader),
			appTools.read(reader),
		));
		this._publishDelayer = this._register(new Delayer<void>(debounceDelay));
		this._register(_scope);
		this._register(sessionTools);
		this._register(toDisposable(() => this._cancellation.dispose(true)));
		this._register(autorun(reader => {
			if (!this._scope.isResolved.read(reader)) {
				return;
			}
			this._activeClient.read(reader);
			this._reconcileSignal.read(reader);
			this._requestReconciliation();
		}));
	}

	/** Snapshot of the composed active-client view. */
	getActiveClient(): SessionActiveClient {
		return this._activeClient.get();
	}

	/** Whether the app-independent active-client scope publishes this tool name. */
	hasBaseOrSessionTool(name: string): boolean {
		return this._baseToolNames.get().has(name);
	}

	/** Resolves once no active-client publish is pending. */
	async whenSettled(): Promise<void> {
		await waitForState(this._state, state => !state, undefined, this._cancellation.token);
	}

	/** Binds the backend session and reconciles this client's latest snapshot before returning. */
	async claim(backendSession: URI, cancellationToken: CancellationToken): Promise<void> {
		await raceCancellation(this._scope.whenResolved(), cancellationToken);
		if (cancellationToken.isCancellationRequested) {
			return;
		}
		if (!this._scope.isResolved.get()) {
			throw new CancellationError();
		}
		this._backendSession = backendSession;
		this._claimRequested = true;
		this._requestReconciliation(MicrotaskDelay);
		await raceCancellation(this.whenSettled(), cancellationToken);
	}

	/** Binds the backend session and reconciles without claiming it. */
	attach(backendSession: URI, sessionSubscription: IAgentSubscription<SessionState> | undefined): void {
		this._backendSession = backendSession;
		this._stateSubscription.value = sessionSubscription?.onDidChange(() => {
			this._reconcileSignal.set(this._reconcileSignal.get() + 1, undefined);
		});
		this._requestReconciliation();
	}

	private _requestReconciliation(delay: number | typeof MicrotaskDelay = this._publishDelayer.defaultDelay): void {
		if (this._cancellation.token.isCancellationRequested) {
			return;
		}
		if (!this._scope.isResolved.get()) {
			this._state.set(true, undefined);
			return;
		}
		if (!this._backendSession) {
			this._state.set(false, undefined);
			return;
		}
		this._state.set(true, undefined);
		this._publishDelayer.trigger(async () => {
			try {
				if (this._cancellation.token.isCancellationRequested) {
					return;
				}
				const backendSession = this._backendSession;
				if (!backendSession || !this._scope.isResolved.get()) {
					return;
				}
				const activeClient = this._activeClient.get();
				const existing = this._getSessionState(backendSession)?.activeClients.find(client => client.clientId === activeClient.clientId);
				if (!existing && !this._claimRequested) {
					return;
				}
				if (equalsActiveClientState(existing, activeClient)) {
					this._lastPublished = undefined;
					return;
				}
				if (equalsActiveClientState(this._lastPublished, activeClient)) {
					return;
				}
				this._dispatch(backendSession, {
					type: ActionType.SessionActiveClientSet,
					activeClient,
				});
				this._lastPublished = activeClient;
			} finally {
				if (this._scope.isResolved.get()) {
					this._state.set(false, undefined);
				}
			}
		}, delay).catch(() => { /* delayer disposed */ });
	}
}

function isSettledSubagentChat(status: SessionStatus): boolean {
	return (status & (SessionStatus.Idle | SessionStatus.Error)) !== 0 && (status & SessionStatus.InProgress) === 0;
}

function getSubagentChatDescendants(chats: readonly { readonly resource: string; readonly parentChat: string }[], chatResource: string | undefined): Set<string> {
	const descendants = new Set<string>();
	if (chatResource !== undefined) {
		descendants.add(chatResource);
		for (const resource of descendants) {
			for (const chat of chats) {
				if (chat.parentChat === resource) {
					descendants.add(chat.resource);
				}
			}
		}
	}
	return descendants;
}

/** A settled child is not observed until it is opened, so its pill is shown as an openable, inactive chat. */
function markSettledSubagentOpenable(data: IChatSubagentToolInvocationData, status: SessionStatus): void {
	data.isChatAvailable = true;
	data.isActive = false;
	data.isError = (status & SessionStatus.Error) !== 0;
	delete data.hasStarted;
}

function updateSubagentModel(data: IChatSubagentToolInvocationData, model: ITurnModelInfo | undefined): boolean {
	if (!model || (data.modelName === model.modelName && data.modelId === model.modelId
		&& equals(data.modelConfiguration, model.modelConfiguration)
		&& equals(data.runtimeModelConfiguration, model.runtimeModelConfiguration))) {
		return false;
	}
	data.modelId = model.modelId;
	data.modelName = model.modelName;
	data.modelConfiguration = model.modelConfiguration;
	data.runtimeModelConfiguration = model.runtimeModelConfiguration;
	return true;
}

/** The client projection of the attachments of a pending message in the host's state. */
interface IRemotePendingVariableData {
	readonly message: Message;
	readonly variableData: IChatRequestVariableData | undefined;
}

export class AgentHostSessionHandler extends Disposable implements IChatSessionContentProvider {

	private static readonly DRAFT_SYNC_DEBOUNCE_MS = 500;
	private static readonly ACTIVE_CLIENT_RECONCILIATION_DEBOUNCE_MS = 5;
	/**
	 * How long a chat stays loaded after a turn completes while the host still
	 * has messages queued for it. The host starts the next queued message
	 * itself, and only a loaded chat observes that turn and runs its client
	 * tools; the started request then keeps the chat loaded on its own.
	 */
	static readonly QUEUED_TURN_HANDOFF_MS = 10_000;

	private readonly _activeSessions = new ResourceMap<AgentHostChatSession>();
	private readonly _sandboxSource: AgentHostSandboxSource;
	private readonly _chatURIsBySessionResource = new ResourceMap<string>();
	private readonly _nextActionPrediction: AgentHostNextActionPrediction | undefined;
	private readonly _nextActionPredictionBindings = this._register(new DisposableResourceMap());
	/** By session, what sends the input the user just typed now instead of after its debounce. */
	private readonly _inputFlushes = new ResourceMap<Set<() => unknown>>();
	/** Per-session subscription to chat model pending request changes. */
	private readonly _pendingMessageSubscriptions = this._register(new DisposableResourceMap());
	private readonly _remotePendingMessageProjections = new ResourceSet();
	private readonly _steeringMessageHandoffs = new Map<string, AgentHostSteeringMessageHandoff>();
	/** Locally retained IDs; true means dispatched but not yet projected by the host. */
	private readonly _localSteeringSubmissions = new ResourceMap<Map<string, boolean>>();
	/** Per-session client projections of remote pending messages' attachments, by message ID. */
	private readonly _remotePendingVariableData = new ResourceMap<ReadonlyMap<string, IRemotePendingVariableData>>();
	/** Per-session debounced sync from chat input state to AHP draft state. */
	private readonly _draftSyncSubscriptions = this._register(new DisposableResourceMap());
	/** Per-session subscription watching for server-initiated turns. */
	private readonly _serverTurnWatchers = this._register(new DisposableResourceMap());
	/** Per-session subscription silently resolving existing MCP authentication grants. */
	private readonly _mcpAuthWatchers = this._register(new DisposableResourceMap());
	/** Per-session output of completed tool calls whose commands outlived their turn, kept until the chat closes. */
	private readonly _retainedOutputTerminals = this._register(new DisposableResourceMap<DisposableStore>());
	/**
	 * Ownership of actionable protocol requests, keyed by backend session URI
	 * string. `inputNeeded` is a session-level queue and the single caller of
	 * {@link invokeTool} for client tools, so it must be handled exactly once
	 * per backend session no matter how many sibling chat resources (default
	 * chat, peer chats, subagent chats) are open against it. Each such resource
	 * holds a reference; the shared watcher stays alive while any reference
	 * remains and is disposed only when the last one is released.
	 */
	private readonly _inputNeededWatchers = new Map<string, { readonly store: DisposableStore; readonly refs: Set<string> }>();
	/**
	 * Backend session each open resource's {@link _inputNeededWatchers}
	 * reference belongs to, recorded when the reference is installed. Teardown
	 * uses this to release the right reference without re-deriving the backend
	 * session via {@link _resolveSessionUri}, whose provisional mapping may
	 * already be cleared by then.
	 */
	private readonly _inputNeededWatcherBackends = new ResourceMap<URI>();
	/** One reconciliation owner per active session. */
	private readonly _activeClientEntries = new ResourceMap<ActiveClientEntry>();
	/** Historical turns with file edits, pending hydration into the editing session. */
	private readonly _pendingHistoryTurns = new ResourceMap<readonly Turn[]>();
	/**
	 * Requests a turn observer is currently rendering, keyed by
	 * {@link _toolCallKey} for tool calls and {@link _inputRequestKey} for chat
	 * input requests (the two key shapes differ in arity, so they cannot
	 * collide). The value is the claiming observer's session resource and
	 * request, which the session-level responder uses as the chat context when
	 * it executes a client tool so the tool runs against the chat that is
	 * actually rendering it. The session-level responder defers to those
	 * observers so the inline UI stays in charge of answering.
	 */
	private readonly _renderedRequests = observableValue<ReadonlyMap<string, IRenderedRequestClaim>>(this, new Map());
	/** Tool calls whose protocol outcome has already been dispatched. */
	private readonly _resolvedToolCalls = new Set<string>();
	/**
	 * A single {@link ChatToolInvocation} per client tool call, keyed by
	 * {@link _toolCallKey}. Created lazily by whichever of the session-level
	 * watcher or the turn observer arrives first, so both act on one object:
	 * the observer renders it while the watcher executes it. Entries are
	 * dropped once the call resolves so a later call with the same ids is not
	 * mistaken for it.
	 */
	private readonly _clientToolInvocations = new Map<string, ChatToolInvocation>();
	/**
	 * Live `inputNeeded` requests per tool call, keyed by {@link _toolCallKey}.
	 * One tool call is represented by a succession of requests — a confirmation
	 * is replaced by a client execution once approved — so the shared state
	 * above is only released when the last of them goes away.
	 */
	private readonly _clientToolRetainCounts = new Map<string, number>();
	private readonly _surfacedMcpAuthServers = new ResourceMap<Set<string>>();
	private readonly _mcpAuthNotifications = this._register(new DisposableResourceMap<DisposableMap<string, IDisposable>>());
	private readonly _pendingMcpAutoAuthentication = new Map<string, Promise<boolean>>();
	/** Turn IDs dispatched by this client, used to distinguish server-originated turns. */
	private readonly _clientDispatchedTurnIds = new Set<string>();
	/** Observations of turns awaited by {@link _invokeAgent}; see {@link _createTurnObservation}. */
	private readonly _turnObservations = this._register(new DisposableSet<DisposableStore>());
	private readonly _pendingObservedTurnResults = this._register(new DisposableSet<DisposableStore>());
	/** Cancelled when this handler is disposed, so waits that outlive a replaced connection settle. */
	private readonly _lifetime = new CancellationTokenSource();
	private readonly _turnStopWatches = new Map<string, StopWatch>();
	private readonly _config: IAgentHostSessionHandlerConfig;
	private readonly _canvases: { readonly provider: AgentHostCanvasCollection; readonly available: IObservable<boolean> } | undefined;

	/** Active session subscriptions, keyed by backend session URI string. */
	private readonly _sessionSubscriptions = new Map<string, IReference<IAgentSubscription<SessionState>>>();
	/** The sensitive-edit locations this client last asserted on each session, kept as long as its {@link _sessionSubscriptions} entry. */
	private readonly _assertedSensitiveEditLocations = new Map<string, readonly IChatSensitiveEditLocation[]>();
	/**
	 * Working-directory synchronizer registrations, keyed by session URI. Each
	 * lives exactly as long as that session's {@link _sessionSubscriptions} entry.
	 */
	private readonly _workingDirectoryRegistrations = this._register(new DisposableMap<string>());
	private readonly _shellInitRegistrations = this._register(new DisposableMap<string>());

	/**
	 * Active default-chat subscriptions, keyed by backend session URI string.
	 * Multi-chat is not yet surfaced: every session is served by a single
	 * implicit default chat that carries the conversation contents (turns,
	 * active turn, pending/queued messages, input requests). We subscribe to
	 * it alongside the session and merge both into the {@link ISessionWithDefaultChat}
	 * view returned by {@link _getSessionState}.
	 */
	private readonly _defaultChatSubscriptions = new Map<string, IReference<IAgentSubscription<ChatState>>>();

	/**
	 * Active subscriptions for additional (non-default) peer chats, keyed by
	 * the chat channel URI string. Populated when a chat widget is opened for
	 * a resource that carries a chatId fragment.
	 */
	private readonly _additionalChatSubscriptions = new Map<string, IReference<IAgentSubscription<ChatState>>>();
	private readonly _subagentChatSubscriptionHolds = new Map<string, number>();
	private readonly _subagentObservationsByChat = new Map<string, Set<SubagentChatObservation>>();
	/** Retains observed pill metadata, not transcripts, across parent-view recreation. */
	private readonly _subagentPresentation = new LRUCache<string, {
		readonly modifiedAt: string;
		readonly turnCount: number;
		readonly hasMoreHistory: boolean;
		readonly startedAt?: number;
		readonly duration?: number;
		readonly credits?: number;
		/** Resolve the name on restore so it reflects current model registrations and Auto explainability. */
		readonly model?: { readonly selection: ModelSelection | undefined; readonly usage: UsageInfo | undefined };
	}>(1000);
	private readonly _subagentPresentationChanged = observableSignal(this);
	private readonly _languageModelsChanged: IObservable<void>;

	/**
	 * Chat channel URI that owns each observed terminal, keyed by terminal URI.
	 * Recorded while observing a terminal tool call so a later claim (e.g.
	 * "Continue in Background") can attribute itself to the chat the terminal
	 * actually belongs to rather than assuming the session's default chat.
	 */
	private readonly _terminalChatURIs = new Map<string, string>();

	/**
	 * Backend session URIs with an in-flight {@link provideChatSessionContent}
	 * call, keyed by session URI string with a refcount value. While a chat is
	 * still hydrating its subscriptions, a sibling chat of the same session
	 * closing must not tear down the shared session subscription out from under
	 * it (see {@link _releaseChatSessionSubscriptions} / {@link _hasOtherSessionHold}).
	 */
	private readonly _hydratingChatSessions = new Map<string, number>();
	private _sessionIdentityRefresh: Promise<void> | undefined;

	/**
	 * Whether the `hideAutoExplainability` experiment suppresses Auto's routing
	 * row. `undefined` until the treatment resolves — emitting on a guess would
	 * append rows to a hidden-cohort turn that cannot be retracted afterwards.
	 */
	private readonly _hideAutoExplainability = observableValue<boolean | undefined>('hideAutoExplainability', undefined);
	/** Settles once {@link _hideAutoExplainability} is known. */
	private readonly _hideAutoExplainabilityReady: Promise<void>;
	/** On-device models: the pre-send guard, turn attribution and the fallback notice. */
	private readonly _localModels: AgentHostLocalModelSupport;

	constructor(
		config: IAgentHostSessionHandlerConfig,
		@IChatAgentService private readonly _chatAgentService: IChatAgentService,
		@IChatService private readonly _chatService: IChatService,
		@IChatEditingService private readonly _chatEditingService: IChatEditingService,
		@ILogService private readonly _logService: ILogService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ITerminalChatService private readonly _terminalChatService: ITerminalChatService,
		@IAgentHostTerminalService private readonly _agentHostTerminalService: IAgentHostTerminalService,
		@IAgentHostSessionWorkingDirectoryResolver private readonly _workingDirectoryResolver: IAgentHostSessionWorkingDirectoryResolver,
		@IAgentHostSessionWorkingDirectorySynchronizer private readonly _workingDirectorySynchronizer: IAgentHostSessionWorkingDirectorySynchronizer,
		@IAgentHostShellInitSynchronizer private readonly _shellInitSynchronizer: IAgentHostShellInitSynchronizer,
		@IAgentHostNewSessionFolderService private readonly _newSessionFolderService: IAgentHostNewSessionFolderService,
		@IAgentHostUntitledProvisionalSessionService private readonly _provisionalService: IAgentHostUntitledProvisionalSessionService,
		@IAgentHostImportConversationStore private readonly _importConversationStore: IAgentHostImportConversationStore,
		@ILanguageModelToolsService private readonly _toolsService: ILanguageModelToolsService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IEditorService private readonly _editorService: IEditorService,
		@IAgentHostActiveClientService private readonly _activeClientService: IAgentHostActiveClientService,
		@IAgentHostMcpAppToolsService private readonly _mcpAppToolsService: IAgentHostMcpAppToolsService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IWorkspaceTrustRequestService private readonly _workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IAgentsModeService private readonly _agentsModeService: IAgentsModeService,
		@IModelService private readonly _modelService: IModelService,
		@IWorkingCopyService private readonly _workingCopyService: IWorkingCopyService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IChatResponseFileChangesService private readonly _chatResponseFileChangesService: IChatResponseFileChangesService,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@IAgentHostCustomizationService private readonly _customizationService: IAgentHostCustomizationService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IWorkbenchAssignmentService assignmentService: IWorkbenchAssignmentService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IAccessibilitySignalService private readonly _accessibilitySignalService: IAccessibilitySignalService,
		@IAccessibilityService private readonly _accessibilityService: IAccessibilityService,
		@ITextFileService textFileService: ITextFileService,
		@IComputerUseSetupService private readonly _computerUseSetupService: IComputerUseSetupService,
		@IChatSessionReviewPreferencesService reviewPreferences: IChatSessionReviewPreferencesService,
	) {
		super();
		this._config = config;
		this._languageModelsChanged = observableSignalFromEvent(this, this._languageModelsService.onDidChangeLanguageModels);
		this._sandboxSource = this._instantiationService.createInstance(AgentHostSandboxSource);
		const workingSetEnabled = observableConfigValue(ChatConfiguration.EditorWorkingSetEnabled, false, this._configurationService);
		const reviewEnabled = derived(reader => workingSetEnabled.read(reader) && reviewPreferences.keepUndoEnabled.read(reader));
		this._register(autorun(reader => {
			if (reviewEnabled.read(reader)) {
				reader.store.add(textFileService.files.retainResolvedContent());
			}
		}));
		if (config.supportsCanvasPresentation && config.provider === COPILOT_CLI_AGENT_PROVIDER_ID) {
			const provider = this._register(this._instantiationService.createInstance(AgentHostCanvasCollection, `${config.connectionAuthority}/${config.provider}`, config.connection));
			this._canvases = { provider, available: config.supportsCanvasPresentation };
		}
		this._localModels = this._register(this._instantiationService.createInstance(AgentHostLocalModelSupport, config.connection, config.sessionType));
		// Only the Copilot runtime predicts, on the host's connection channels.
		this._nextActionPrediction = isCopilotAgentHostProvider(config.provider) && config.connection.subscribeConnectionChannel && shipsAgentHostNextActionPrediction()
			? this._register(this._instantiationService.createInstance(AgentHostNextActionPrediction, config.connection))
			: undefined;

		const readHideAutoExplainability = () => assignmentService.getTreatment<boolean>(HIDE_AUTO_EXPLAINABILITY_TREATMENT)
			.then(hidden => this._hideAutoExplainability.set(hidden === true, undefined))
			.catch(err => {
				// Never leave it unknown, or routing rows would be deferred forever.
				this._logService.warn(`[AgentHost] Failed to resolve ${HIDE_AUTO_EXPLAINABILITY_TREATMENT}`, err);
				this._hideAutoExplainability.set(false, undefined);
			});
		this._hideAutoExplainabilityReady = readHideAutoExplainability();
		this._register(assignmentService.onDidRefetchAssignments(() => readHideAutoExplainability()));

		// The `inputNeeded` watchers live in a plain map (they are shared and
		// ref-counted across sibling resources), so dispose any that survive
		// when the handler goes away.
		this._register(toDisposable(() => {
			for (const { store } of this._inputNeededWatchers.values()) {
				store.dispose();
			}
			this._inputNeededWatchers.clear();
			this._inputNeededWatcherBackends.clear();
			this._terminalChatURIs.clear();
		}));
		this._register(this._customizationService.onDidChangeCustomizations(() => this._reconcileSurfacedMcpAuthServers()));
		this._register(toDisposable(() => {
			for (const entry of this._activeClientEntries.values()) {
				entry.dispose();
			}
			this._activeClientEntries.clear();
		}));

		// When the user clicks "Continue in Background" on an AHP terminal
		// tool, narrow the terminal claim so the server-side tool handler
		// can detect it and return early.
		this._register(this._terminalChatService.onDidContinueInBackground(terminalToolSessionId => {
			const parsed = parseAhpTerminalToolSessionId(terminalToolSessionId);
			if (!parsed) {
				return;
			}
			// The claim identifies the owning chat. The terminal tool session ID
			// only carries the session, so use the chat recorded while observing
			// the terminal's tool call.
			const chat = this._terminalChatURIs.get(parsed.terminal);
			if (!chat) {
				this._logService.warn(`[AgentHost] Continue in background: unknown owning chat for terminal=${parsed.terminal}`);
				return;
			}
			this._logService.info(`[AgentHost] Continue in background: terminal=${parsed.terminal}, session=${parsed.session}`);
			this._config.connection.dispatch(parsed.terminal, {
				type: ActionType.TerminalClaimed,
				claim: {
					kind: TerminalClaimKind.Session,
					session: parsed.session,
					chat,
				},
			});
		}));

		// Register an editing session provider for this handler's session type
		this._register(this._chatEditingService.registerEditingSessionProvider(
			config.sessionType,
			{
				createEditingSession: (chatSessionResource: URI, isGlobalEditingSession: boolean) => {
					const controller = this._instantiationService.createInstance(
						AgentHostSnapshotController,
						chatSessionResource,
						config.connection,
						config.connectionAuthority,
						config.provider === CODEX_AGENT_PROVIDER_ID ? {
							getChanges: requestId => this._chatResponseFileChangesService.getChangesForRequest(chatSessionResource, requestId),
							resolve: requestId => this._resolveTurnFileEdits(chatSessionResource, requestId),
						} : undefined,
					);
					// Inline chat edits are short lived and reviewed by inline chat itself, and a subagent's
					// chat shares its parent session's Working Set.
					if (isGlobalEditingSession && this._shouldReviewEdits(chatSessionResource)) {
						const instantiationService = this._instantiationService;
						controller.attachReview(reviewEnabled, () => instantiationService.createInstance(AgentHostEditReview, chatSessionResource));
					}
					return controller;
				},
			},
		));

		// Supply the per-response "Changed N files" chat summary from the
		// authoritative server-computed per-turn changeset (the same source as
		// the Agents-app Changes view) instead of the editing session.
		this._register(this._chatResponseFileChangesService.registerProvider(
			config.sessionType,
			this._register(new AgentHostResponseFileChangesProvider(
				config.connection,
				config.connectionAuthority,
				sessionResource => this._resolveSessionUri(sessionResource),
				(sessionResource, sessionState) => {
					const backendSession = this._resolveSessionUri(sessionResource);
					const chat = backendSession ? this._getChatURIOrDefault(sessionResource, backendSession, sessionState) : undefined;
					return chat !== undefined ? URI.parse(chat) : undefined;
				},
				this._logService,
			)),
		));

		this._registerAgent();
	}

	/**
	 * Resolves the signed-in user's plan context for chat error formatting.
	 * The agent host does not know the user's plan, so quota/rate-limit
	 * messages are personalized here from `IChatEntitlementService`.
	 * @param sessionResource The chat whose Auto model rate-limit messages suggest switching to.
	 */
	private _chatErrorContext(sessionResource: URI | undefined): IChatErrorContext {
		const quotas = this._chatEntitlementService.quotas;
		return {
			copilotPlan: getCopilotPlanFromEntitlement(this._chatEntitlementService.entitlement),
			isUsageBasedBilling: quotas.usageBasedBilling,
			quotaResetDate: quotas.resetDate,
			autoModelFusion: !!sessionResource && this._isAutoModelFusion(sessionResource),
		};
	}

	/** Whether the Auto model of the chat `sessionResource` is presented as Copilot Fusion, as its host advertised. */
	private _isAutoModelFusion(sessionResource: URI): boolean {
		const autoModelId = this._toLanguageModelId(sessionResource, AUTO_RAW_MODEL_ID);
		return !!autoModelId && !!this._languageModelsService.lookupLanguageModel(autoModelId)?.autoModelFusion;
	}

	async requestInputSuggestion(sessionResource: URI): Promise<boolean | undefined> {
		if (!this._nextActionPrediction) {
			return undefined;
		}
		// The runtime suggests from the input the host holds: what the user just typed goes there first.
		await Promise.all([...this._inputFlushes.get(sessionResource) ?? []].map(flush => flush()));
		const outcome = await this._nextActionPrediction.suggest(sessionResource);
		return outcome?.suggestionId !== undefined && this._nextActionPrediction.showRequested(sessionResource, outcome.suggestionId);
	}

	private _flushOnRequest(sessionResource: URI, flush: () => unknown): IDisposable {
		const flushes = this._inputFlushes.get(sessionResource) ?? new Set();
		this._inputFlushes.set(sessionResource, flushes);
		flushes.add(flush);
		return toDisposable(() => {
			flushes.delete(flush);
			if (!flushes.size && this._inputFlushes.get(sessionResource) === flushes) {
				this._inputFlushes.delete(sessionResource);
			}
		});
	}

	async provideChatInputCompletions(sessionResource: URI, params: IChatInputCompletionsParams, token: CancellationToken): Promise<IChatInputCompletionsResult | undefined> {
		let backendSession: URI;
		if (isUntitledChatSession(sessionResource)) {
			// Provisional URIs are opaque; wait for the current generation instead of deriving one.
			const provisionalSession = await raceCancellation(this._provisionalService.waitForPending(sessionResource), token);
			if (token.isCancellationRequested) {
				return undefined;
			}
			if (!provisionalSession) {
				return undefined;
			}
			backendSession = provisionalSession;
		} else {
			backendSession = this._resolveSessionUri(sessionResource);
		}
		let chat = this._getChatURIOrDefault(sessionResource, backendSession);
		if (!chat) {
			const state = await this._readEagerlyCreatedSessionState(backendSession, token);
			chat = state && this._getChatURIOrDefault(sessionResource, backendSession, state);
		}
		if (!chat || token.isCancellationRequested) {
			return undefined;
		}
		// Note: we don't forward `token` across IPC \u2014 cancellation tokens
		// don't round-trip through the proxy channel today. The post-await
		// `isCancellationRequested` check below is enough to drop a stale
		// result if the user kept typing while the request was in flight.
		const result = await this._config.connection.completions(URI.parse(chat), {
			kind: AhpCompletionItemKind.UserMessage,
			text: params.text,
			offset: params.offset,
		});
		if (token.isCancellationRequested) {
			return undefined;
		}
		const items: IChatInputCompletionItem[] = [];
		for (const raw of result.items) {
			const mapped = this._toChatInputCompletionItem(raw, params.text);
			if (mapped) {
				items.push(mapped);
			}
		}
		return { items };
	}

	provideChatInputCompletionTriggerCharacters(): Promise<readonly string[]> {
		return this._config.connection.getCompletionTriggerCharacters();
	}

	private _createCompletionItem(raw: AhpCompletionItem, text: string, attachment: IChatInputCompletionItem['attachment'], label?: string): IChatInputCompletionItem {
		const item: Mutable<IChatInputCompletionItem> = {
			insertText: raw.insertText,
			attachment
		};
		if (label !== undefined) {
			item.label = label;
		}
		if (raw.rangeStart !== undefined) {
			item.start = offsetToPosition(text, raw.rangeStart);
		}
		if (raw.rangeEnd !== undefined) {
			item.end = offsetToPosition(text, raw.rangeEnd);
		}
		return item;
	}

	private _toChatInputCompletionItem(raw: AhpCompletionItem, text: string): IChatInputCompletionItem | undefined {
		const attachment = raw.attachment;
		switch (attachment.type) {
			case MessageAttachmentKind.Simple: {
				const completionMeta = readCompletionAttachmentMeta(attachment);
				if (completionMeta?.kind === 'command') {
					return this._createCompletionItem(raw, text, {
						kind: 'command',
						command: completionMeta.command,
						...(completionMeta.isSkill ? { isSkill: true } : {}),
						description: completionMeta.description ?? '',
						...(completionMeta.retriggerSuggestions ? { retriggerSuggestions: true } : {}),
						...(completionMeta.submitOnAccept ? { submitOnAccept: true } : {}),
						...(attachment._meta !== undefined && { _meta: attachment._meta }),
					}, attachment.label !== raw.insertText ? attachment.label : undefined);
				}
				return this._createCompletionItem(raw, text, { kind: 'text' }, attachment.label !== raw.insertText ? attachment.label : undefined);
			}
			case MessageAttachmentKind.Resource: {
				const uri = this._config.connection.resourceUris.fromAgentHost(typeof attachment.uri === 'string' ? URI.parse(attachment.uri, attachment.displayKind === 'skill') : URI.from(attachment.uri));
				if (attachment.displayKind === 'skill') {
					return this._createCompletionItem(raw, text, {
						kind: 'skill',
						uri,
						displayName: attachment.label.replace(/^\//, ''),
						description: getCompletionDescription(attachment),
						...(attachment._meta !== undefined && { _meta: attachment._meta }),
					});
				}
				return this._createCompletionItem(raw, text, {
					kind: 'resource',
					uri,
					displayName: attachment.label,
					isDirectory: attachment.displayKind === 'directory',
					...(attachment._meta !== undefined && { _meta: attachment._meta }),
				});
			}
			case MessageAttachmentKind.Chat: {
				return this._createCompletionItem(raw, text, {
					kind: 'chat',
					uri: URI.parse(attachment.resource),
					endTurn: attachment.endTurn,
					title: attachment.label,
					displayName: attachment.label,
					...(attachment._meta !== undefined && { _meta: attachment._meta }),
				});
			}
			default:
				// Embedded resources will be added when the workbench grows first-class support for them.
				return undefined; // unknown attachment type
		}
	}

	updateChatSessionMetadata(sessionResource: URI, metadata: Record<string, unknown>): void {
		const backendSession = this._resolveSessionUri(sessionResource);
		const state = this._getSessionState(backendSession.toString());
		if (state) {
			this._config.connection.dispatch(backendSession.toString(), {
				type: ActionType.SessionMetaChanged,
				_meta: { ...state._meta, ...metadata },
			});
			return;
		}

		this._provisionalService.setSessionCreationMetadata(sessionResource, {
			...(this._provisionalService.getInitialSessionMetadata(sessionResource) ?? {}),
			...metadata,
		});
	}

	async provideChatSessionContent(sessionResource: URI, token: CancellationToken): Promise<IChatSession> {
		if (sessionResource.path.substring(1).startsWith('untitled-')) {
			throw new Error(`Agent host chat sessions must be created by the sessions provider: ${sessionResource.toString()}`);
		}

		// For new sessions, defer backend session creation until the first request
		// arrives so the user-selected model is available. The chat resource still
		// carries the raw session id that will be used when createSession runs.
		let resolvedSession = this._resolveSessionUri(sessionResource);
		let chatURI: string | undefined;

		// The point of this is to check with the session provider or controller
		// whether this session resource represents a new session that hasn't yet
		// been created on the backend.
		const isNewSession = this._isNewSessionResource(sessionResource);
		if (!isNewSession && !this._provisionalService.get(sessionResource)
			&& !this._resolveAdvertisedSessionUri(sessionResource)) {
			resolvedSession = await this._discoverSessionIdentity(sessionResource, token);
		}
		this._logService.trace(`[AgentHost] provideChatSessionContent start: ${resolvedSession.toString()} (isNewSession=${isNewSession})`);
		const history: IChatSessionHistoryItem[] = [];
		let historyTurns: readonly Turn[] = [];
		let historyLoadError: IChatSession['historyLoadError'];
		let initialProgress: IChatProgress[] | undefined;
		let initialResponsePartCount = 0;
		let activeTurnId: string | undefined;
		let chatTitle: string | undefined;
		let draftInputState: ISerializableChatModelInputState | undefined;
		let draftModelId: string | undefined;
		let draftModelConfiguration: ModelSelection['config'];
		let sessionSubscription: IAgentSubscription<SessionState> | undefined;
		let chatSubscription: IAgentSubscription<ChatState> | undefined;
		const historySubagentObservations = new DisposableStore();
		// Mark this session as hydrating so that a sibling chat of the same
		// session closing while we await our subscriptions does not tear down
		// the shared session subscription (which would strand us forever).
		const hydrationKey = resolvedSession.toString();
		// Existing sessions need hydrated state before their customization scope can be resolved.
		if (isNewSession) {
			this._ensureActiveClientEntry(sessionResource);
		}
		this._hydratingChatSessions.set(hydrationKey, (this._hydratingChatSessions.get(hydrationKey) ?? 0) + 1);
		try {
			if (!isNewSession) {
				try {
					const sub = this._ensureSessionSubscription(resolvedSession.toString());
					sessionSubscription = sub;
					// Wait for both the session summary and its default-chat
					// conversation state to hydrate from the server. After the
					// multi-chat protocol adoption, turns/activeTurn live on the
					// separate chat channel, so reading them before the chat
					// subscription lands would yield an empty history.
					await this._whenSubscriptionHydrated(sub, token);
					// A failed subscription surfaces as an `Error` value; rethrow it
					// so the real reason (e.g. the working directory no longer
					// exists) is logged and rendered instead of a generic message.
					if (sub.value instanceof Error) {
						throw sub.value;
					}
					this._logService.trace(`[AgentHost] provideChatSessionContent: session state hydrated for ${resolvedSession.toString()}`);
					const rawState = this._getRawSessionState(resolvedSession.toString());
					if (!rawState) {
						throw new Error(`Session state did not hydrate for ${resolvedSession.toString()}`);
					}
					chatURI = this._resolveChatUriFromState(sessionResource, rawState);
					this._setChatURI(sessionResource, chatURI);
					const chatSub = this._ensureChatSubscription(resolvedSession.toString(), chatURI);
					chatSubscription = chatSub;
					await this._whenSubscriptionHydrated(chatSub, token);
					if (chatSub.value instanceof Error) {
						throw chatSub.value;
					}
					this._logService.trace(`[AgentHost] provideChatSessionContent: chat state hydrated for ${chatURI}`);
					const sessionState = this._getSessionState(resolvedSession.toString(), chatURI);
					if (sessionState) {
						historyTurns = sessionState.turns;
						chatTitle = this._getHostChatTitle(sessionResource, sessionState, chatURI);
						const draft = sessionState.draft ?? emptyDraftFromLastTurn(sessionState);
						draftInputState = this._draftToInputState(sessionResource, draft);
						draftModelId = this._toLanguageModelId(sessionResource, draft?.model?.id);
						draftModelConfiguration = draft?.model?.config;
						if (!sessionState.draft && draft) {
							this._config.connection.dispatch(chatURI, { type: ActionType.ChatDraftChanged, draft });
						}
						const fallbackRawModelId = lastTurnModelSelection(sessionState)?.id;
						// History is built once and never rebuilt, so settle the
						// treatment first rather than baking in a guess.
						await this._hideAutoExplainabilityReady;
						const lookup = this._createTurnModelLookup(sessionResource, fallbackRawModelId);
						const allowTurnResume = !this._isChatReadOnly(resolvedSession.toString(), chatURI);
						history.push(...turnsToHistory(
							resolvedSession,
							sessionState.turns,
							this._config.agentId,
							this._config.connectionAuthority,
							lookup,
							this._chatErrorContext(sessionResource),
							this._config.connection.initializeResult.get()?.terminalCommandPrefix,
							this._config.connection.resourceUris,
							turn => this._getTurnErrorDetails(sessionResource, turn, allowTurnResume),
							readAgentContextUsage(sessionState, sessionState.turns.at(-1)?.usage),
							this._managedPluginRetryTarget(resolvedSession, chatURI),
							this._showHookFailures,
						));
						this._logService.trace(`[AgentHost] provideChatSessionContent: converted ${sessionState.turns.length} turn(s) into ${history.length} history item(s) for ${resolvedSession.toString()}`);

						// Settled child chats need only catalog links; active and legacy children retain inline observation.
						await this._enrichHistoryWithSubagentCalls(history, resolvedSession, sessionResource, sessionState, historySubagentObservations);
						this._logService.trace(`[AgentHost] provideChatSessionContent: subagent enrichment done for ${resolvedSession.toString()}`);

						// Store historical turns so the editing session can seed a
						// request-level checkpoint for each turn (with file edits
						// folded in) when the controller is created lazily. We seed
						// for every turn — not just those with edits — so "Restore
						// Checkpoint" on any historical request can find a boundary
						// to navigate to.
						if (sessionState.turns.length > 0) {
							this._pendingHistoryTurns.set(sessionResource, sessionState.turns);
						}

						// If there's an active turn, include its request in history
						// with an empty response so the chat service creates a
						// pending request, then provide accumulated progress via
						// progressObs for live streaming.
						if (sessionState.activeTurn) {
							activeTurnId = sessionState.activeTurn.id;
							const activeRawModelId = sessionState.activeTurn.usage?.model ?? fallbackRawModelId;
							history.push({
								id: sessionState.activeTurn.id,
								type: 'request',
								prompt: sessionState.activeTurn.message.text,
								participant: this._config.agentId,
								modelId: lookup.toLanguageModelId(sessionState.activeTurn.message.model?.id ?? activeRawModelId),
								...(sessionState.activeTurn.message.model?.config ? { modelConfiguration: sessionState.activeTurn.message.model.config } : {}),
								timestamp: parseTimestamp(sessionState.activeTurn.startedAt),
								variableData: messageToVariableData(sessionState.activeTurn.message, this._config.connectionAuthority, this._config.connection.resourceUris),
								...(isMessageHiddenFromTranscript(sessionState.activeTurn.message) ? { isHidden: true } : {}),
								...(isMessageRequestHiddenFromTranscript(sessionState.activeTurn.message) ? { isRequestHidden: true } : {}),
								isSystemInitiated: sessionState.activeTurn.message.origin.kind === MessageKind.SystemNotification,
								requestSource: messageToRequestSource(sessionState.activeTurn.message),
								artifactRequest: readArtifactIntegrationRequest(sessionState.activeTurn.message),
								origin: messageToRequestOrigin(resolvedSession, sessionState.activeTurn.message, this._config.agentId, this._config.connectionAuthority),
							});
							history.push({
								type: 'response',
								parts: [],
								participant: this._config.agentId,
								details: turnToResponseDetails(sessionState.activeTurn, lookup),
							});
							initialProgress = activeTurnToProgress(
								resolvedSession,
								sessionState.activeTurn,
								this._config.connectionAuthority,
								sessionResource.authority,
								this._otherClientToolInvocationOptions(resolvedSession, chatURI, sessionState.activeTurn.id),
								lookup,
								this._config.connection.resourceUris,
								new Set(sessionState.chats.flatMap(chat => chat.origin?.kind === ChatOriginKind.Tool && chat.origin.chat === chatURI ? [chat.origin.toolCallId] : [])),
								this._managedPluginRetryTarget(resolvedSession, chatURI),
								this._showHookFailures,
							);
							initialResponsePartCount = sessionState.activeTurn.responseParts.length;
							// Enrich usage entries with the actual model so the
							// context-usage widget resolves the right context window
							// on reconnection (same enrichment as _observeTurn).
							const actualModelId = (lookup.forTurn?.(sessionState.activeTurn.message.model?.id) ?? lookup).toActualModelId(sessionState.activeTurn.usage?.model);
							if (actualModelId) {
								for (const p of initialProgress) {
									if (p.kind === 'usage') {
										p.actualModelId = actualModelId;
									}
								}
							}
							this._logService.info(`[AgentHost] Reconnecting to active turn ${activeTurnId} for session ${resolvedSession.toString()}`);
						}
					}
				} catch (err) {
					this._logService.warn(`[AgentHost] Failed to subscribe to existing session: ${resolvedSession.toString()}`, err);
					historyLoadError = {
						message: unwrapSessionLoadErrorMessage(err) ?? localize('agentHost.sessionLoadFailed', "This session couldn't be loaded."),
						canInitializeSession: !chatURI && !sessionResource.fragment && !new URLSearchParams(sessionResource.query).has(CHAT_SUBAGENT_RESOURCE_QUERY_PARAM) && isNotFoundError(err),
					};
					// Surface a hard load failure as a visible chat error instead of
					// a silently empty session. Only when nothing else rendered, so a
					// partially-hydrated history isn't clobbered. A bare response is
					// dropped without a preceding request, so anchor it with a
					// system-initiated request (renders as a compact notice, not a
					// user bubble) and attach the error to its response. Prefer the
					// underlying error message (e.g. the git worktree-recreation
					// failure) so the user sees the actual cause, falling back to a
					// generic message.
					// Only a root session can be an id the host has yet to learn at `createSession`.
					if (history.length === 0 && (sessionResource.fragment || new URLSearchParams(sessionResource.query).has(CHAT_SUBAGENT_RESOURCE_QUERY_PARAM) || !isNotFoundError(err))) {
						history.push({
							type: 'request',
							prompt: '',
							participant: this._config.agentId,
							isSystemInitiated: true,
							systemInitiatedLabel: localize('agentHost.sessionLoadFailedLabel', "Couldn't open session"),
						});
						history.push({
							type: 'response',
							parts: [],
							participant: this._config.agentId,
							errorDetails: { message: historyLoadError.message },
						});
					}
				}
			}
		} finally {
			const remaining = (this._hydratingChatSessions.get(hydrationKey) ?? 1) - 1;
			if (remaining > 0) {
				this._hydratingChatSessions.set(hydrationKey, remaining);
			} else {
				this._hydratingChatSessions.delete(hydrationKey);
			}
		}
		let session: AgentHostChatSession;
		try {
			session = this._instantiationService.createInstance(
				AgentHostChatSession,
				sessionResource,
				history,
				historyTurns,
				historyLoadError,
				chatTitle,
				resolvedSession,
				rawModelId => this._toLanguageModelId(sessionResource, rawModelId),
				sessionSubscription,
				chatSubscription,
				this._canvases,
				this._config.promptCacheNotification,
				this._config.connection.refreshSubscription
					? () => {
						const chat = this._getChatURIOrDefault(sessionResource, resolvedSession);
						return chat !== undefined ? this._config.connection.refreshSubscription!(URI.parse(chat)) : Promise.resolve();
					}
					: undefined,
				this._config.connection.fetchTurns ? (chat, cursor) => this._config.connection.fetchTurns!(chat, cursor) : undefined,
				(request: IChatSessionRequestHistoryItem | undefined, token: CancellationToken, options?: IChatSessionForkOptions) => {
					if (!this._getSessionState(resolvedSession.toString())) {
						throw new Error('Cannot fork session before the initial request');
					}

					return this._forkSession(sessionResource, resolvedSession, request, token, options);
				},
				(title: string, _token: CancellationToken) => {
					const chat = this._getChatURIOrDefault(sessionResource, resolvedSession);
					if (chat === undefined) {
						return Promise.reject(new Error(`No chat to rename for ${sessionResource.toString()}`));
					}
					const channel = this._config.useSessionTitleForDefaultChat && chat === this._getRawSessionState(resolvedSession.toString())?.defaultChat ? resolvedSession.toString() : chat;
					this._config.connection.dispatch(channel, {
						type: ActionType.SessionTitleChanged,
						title,
					});
					return Promise.resolve();
				},
				draftInputState ? { editingSession: undefined, inputState: draftInputState, ...(draftModelId ? { selectedModelId: draftModelId, ...(draftModelConfiguration ? { selectedModelConfiguration: draftModelConfiguration } : {}) } : {}) } : undefined,
				initialProgress?.filter(part => !isUnstartedSubagent(part)),
				historySubagentObservations,
				() => {
					// Only tear down when this session still owns the entry. The state
					// below is keyed by session resource and shared with any replacement,
					// so a late-arriving session that never registered (or was displaced)
					// must not release the live session's subscriptions.
					if (this._activeSessions.get(sessionResource) !== session) {
						return;
					}
					this._activeSessions.delete(sessionResource);
					this._disposeActiveClientEntry(sessionResource);
					this._pendingMessageSubscriptions.deleteAndDispose(sessionResource);
					this._draftSyncSubscriptions.deleteAndDispose(sessionResource);
					this._serverTurnWatchers.deleteAndDispose(sessionResource);
					this._mcpAuthWatchers.deleteAndDispose(sessionResource);
					this._mcpAuthNotifications.deleteAndDispose(sessionResource);
					this._retainedOutputTerminals.deleteAndDispose(sessionResource);
					this._releaseSessionInputNeeded(sessionResource);
					this._pendingHistoryTurns.delete(sessionResource);
					this._surfacedMcpAuthServers.delete(sessionResource);
					const chatURI = this._chatURIsBySessionResource.get(sessionResource);
					this._chatURIsBySessionResource.delete(sessionResource);
					this._nextActionPredictionBindings.deleteAndDispose(sessionResource);
					this._releaseChatSessionSubscriptions(resolvedSession.toString(), chatURI);
				},
				() => {
					const sessionKey = resolvedSession.toString();
					const chatURI = this._chatURIsBySessionResource.get(sessionResource);
					if (!chatURI) {
						return true;
					}
					this._steeringMessageHandoffs.get(chatURI)?.clear();
					const turnId = this._getSessionState(sessionKey, chatURI)?.activeTurn?.id;
					if (!turnId) {
						// No active turn (likely a race with completion). Noop-success.
						return true;
					}
					this._logService.info(`[AgentHost] Cancellation requested for ${sessionKey}, dispatching turnCancelled`);
					this._dispatchAction(resolvedSession, {
						type: ActionType.ChatTurnCancelled,
						turnId,
						duration: this._turnDuration(chatURI, turnId),
					}, chatURI);
					return true;
				},
				() => {
					const agent = this._getRootState()?.agents.find(agent => agent.provider === this._config.provider);
					return agent?.capabilities?.multipleChats?.fork === true;
				},
				(turnId: string, token: CancellationToken, selection?: IChatSideChatSelection, includeSourceContext?: boolean) =>
					this._createSideChat(sessionResource, resolvedSession, turnId, token, selection, includeSourceContext),
				() => {
					const agent = this._getRootState()?.agents.find(agent => agent.provider === this._config.provider);
					return agent?.capabilities?.multipleChats?.sideChat === true;
				},
			);
		} catch (err) {
			historySubagentObservations.dispose();
			this._disposeActiveClientEntry(sessionResource);
			throw err;
		}
		// Hydration is not aborted when the token is cancelled, so a cancelled
		// resolution can still arrive here after a retry registered its own
		// session. Its session is disposed by the caller, so it must neither
		// displace the live session nor rewire this resource's shared state.
		if (this._activeSessions.has(sessionResource)) {
			if (token.isCancellationRequested) {
				this._logService.warn(`[AgentHost] Discarding cancelled session resolution for ${sessionResource.toString()}`);
				return session;
			}
			this._logService.error(`[AgentHost] provideChatSessionContent overwriting active session for ${sessionResource.toString()}`);
		}
		this._activeSessions.set(sessionResource, session);
		this._configureActiveClientReconciliation(sessionResource, resolvedSession, sessionSubscription);
		session.prepareForClientTools = token => this._ensureActiveClient(sessionResource, resolvedSession, token);

		// Subscribing again after a failed chat read would overwrite its visible error with an empty history.
		if (!isNewSession && chatURI !== undefined && chatSubscription?.verifiedValue) {
			this._ensurePendingMessageSubscription(sessionResource, resolvedSession);
			this._ensureDraftSyncSubscription(sessionResource, resolvedSession, chatURI);

			// Eagerly create the snapshot controller once the ChatModel for
			// this session is available so that "Restore Checkpoint" works
			// on historical turns. The model may already exist (in which
			// case we run synchronously) or it may be created shortly after
			// this code runs — we keep the listener alive until our session
			// matches, since `Event.once` would be consumed by an unrelated
			// model created first.
			if (this._pendingHistoryTurns.has(sessionResource)) {
				if (this._chatService.getSession(sessionResource)) {
					this._ensureSnapshotController(sessionResource);
				} else {
					const sub = this._chatService.onDidCreateModel(model => {
						if (isEqual(model.sessionResource, sessionResource)) {
							sub.dispose();
							this._ensureSnapshotController(sessionResource);
						}
					});
					session.registerDisposable(sub);
				}
			}

			// If reconnecting to an active turn, wire up an ongoing state listener
			// to stream new progress into the session's progressObs.
			if (activeTurnId && initialProgress !== undefined) {
				this._reconnectToActiveTurn(resolvedSession, activeTurnId, session, initialProgress, initialResponsePartCount);
			}

			// For existing sessions, start watching for server-initiated turns
			// immediately. For new sessions, this is deferred to _createAndSubscribe.
			if (chatURI !== undefined) {
				this._watchForServerInitiatedTurns(resolvedSession, sessionResource);
			}
		}

		this._logService.trace(`[AgentHost] provideChatSessionContent done: ${resolvedSession.toString()} with ${history.length} history item(s)`);
		return session;
	}

	// ---- Agent registration -------------------------------------------------

	private _registerAgent(): void {
		const agentData: IChatAgentData = {
			id: this._config.agentId,
			name: this._config.agentId,
			fullName: this._config.fullName,
			description: this._config.description,
			extensionId: new ExtensionIdentifier(this._config.extensionId ?? 'vscode.agent-host'),
			extensionVersion: undefined,
			extensionPublisherId: 'vscode',
			extensionDisplayName: this._config.extensionDisplayName ?? 'Agent Host',
			isDefault: false,
			isDynamic: true,
			isCore: true,
			metadata: { themeIcon: getAgentSessionProviderIcon(this._config.sessionType) },
			slashCommands: [],
			locations: [ChatAgentLocation.Chat],
			modes: [ChatModeKind.Agent, ChatModeKind.Ask],
			disambiguation: [],
		};

		const agentImpl: IChatAgentImplementation = {
			invoke: async (request, progress, _history, cancellationToken) => {
				return this._invokeAgent(request, progress, cancellationToken);
			},
		};

		this._register(this._chatAgentService.registerDynamicAgent(agentData, agentImpl));
	}

	private async _invokeAgent(
		request: IChatAgentRequest,
		progress: (parts: IChatProgress[]) => void,
		cancellationToken: CancellationToken,
	): Promise<IChatAgentResult> {
		const firstResponse = new AgentHostFirstResponseTiming();
		const connectionKind = agentHostClientConnectionKindValidator.validate(this._config.connection.clientConnectionKind).content ?? AgentHostClientConnectionKind.Unknown;
		let outcome: AgentHostFirstResponseOutcome = 'notDispatched';
		let sessionId: string | undefined;
		let chatId: string | undefined;
		let sessionTurnKind: IAgentHostFirstResponseEvent['sessionTurnKind'] = 'unknown';
		let invocationKind: IAgentHostFirstResponseEvent['invocationKind'] = 'unknown';
		let rendererRootInvocationOrdinal: number | undefined;
		let trustInteractionRequired = false;
		const invocationStore = new DisposableStore();
		const preparingStatus = invocationStore.add(new MutableDisposable());
		let authenticatedHistory: { model: ModelSelection | undefined } | undefined;
		let failureStage: AgentHostInvocationFailureStage = 'resolveSession';
		try {
			this._logService.info(`[AgentHost] _invokeAgent called for resource: ${request.sessionResource.toString()}`);
			const invocationChat = this._getChatURIOrDefault(request.sessionResource, this._resolveSessionUri(request.sessionResource));
			if (!this._isSubagentChat(this._resolveSessionUri(request.sessionResource).toString(), invocationChat)) {
				rendererRootInvocationOrdinal = nextRendererRootInvocationOrdinal();
			}

			if (this._config.requiresWorkspaceTrust !== false) {
				const trustFolders = await this._resolveSessionTrustFolders(request.sessionResource, cancellationToken);
				if (this._isInvocationAbandoned(cancellationToken)) {
					return {};
				}
				if (trustFolders !== undefined && !await this._ensureFoldersTrusted(trustFolders.folders, trustFolders.workspaceFile, () => trustInteractionRequired = true)) {
					return {};
				}
			}
			if (this._isInvocationAbandoned(cancellationToken)) {
				return {};
			}

			failureStage = 'provisionalSession';
			// The chat-input picker may have pre-created a provisional session
			// against this resource (`IAgentHostUntitledProvisionalSessionService.getOrCreate`).
			// In that case the agent already has the session + the user's chip
			// selections in `state.config.values`; ensure we hold a refcounted
			// subscription on it so the rest of the handler observes those.
			await raceCancellation(this._provisionalService.waitForPending(request.sessionResource), cancellationToken);
			if (this._isInvocationAbandoned(cancellationToken)) {
				return {};
			}
			const resolvedSession = this._resolveSessionUri(request.sessionResource);
			const sessionKey = resolvedSession.toString();
			sessionId = sessionKey;
			const provisionalBackend = this._provisionalService.get(request.sessionResource);
			if (provisionalBackend) {
				this._ensureSessionSubscription(sessionKey);
			}

			failureStage = 'sessionState';
			// The sessions provider may have eagerly created this session at
			// folder-pick time and is holding the connection-level subscription
			// open with hydrated state. Use the unmanaged accessor to peek
			// without taking a fresh subscription, which would trigger a
			// duplicate snapshot fetch and (in tests) unrelated mock behaviour.
			const existingState = await this._readEagerlyCreatedSessionState(resolvedSession, cancellationToken);
			if (this._isInvocationAbandoned(cancellationToken)) {
				return {};
			}

			// On-device models: a chat bound to an installed model that isn't loaded keeps its draft.
			const sendsTurn = !this._isSubagentChat(this._resolveSessionUri(request.sessionResource).toString(), invocationChat) && !request.acceptedConfirmationData?.length && !request.rejectedConfirmationData?.length;
			const selectedModelId = this._extractRawModelId(request.userSelectedModelId);
			// Never run a turn on another model than the one selected: it can bill very differently.
			if (sendsTurn && request.userSelectedModelId && !selectedModelId) {
				return { errorDetails: { message: localize('agentHost.selectedModelUnavailable', "The selected model is not available in this session. Choose another model and try again."), isExpectedError: true } };
			}
			if (sendsTurn && !await this._localModels.checkBeforeSend(request, selectedModelId, this._isAutoModelFusion(request.sessionResource))) {
				return {};
			}

			if (!existingState) {
				// Eager-create did not produce server-side state (e.g. no
				// sessions provider involved, agent host not connected at
				// folder-pick time, or this session was created via a legacy/
				// test path). Fall back to the original create-then-subscribe
				// flow.
				//
				// If a conversation was imported ("Continue in…") into this
				// session, seed it as real editable history at creation time.
				const imported = this._importConversationStore.take(request.sessionResource);
				if (imported) {
					// Migration case: materializing the imported conversation is the
					// slow, visually-blank phase — arm the "Preparing session…" status.
					preparingStatus.value = disposableTimeout(() => {
						progress([{ kind: 'progressMessage', content: new MarkdownString(localize('agentHost.preparingSession', "Preparing session…")), shimmer: true }]);
					}, 500);
				}
				const model = imported?.model ?? this._createModelSelection(request.userSelectedModelId, request.modelConfiguration);
				const initialConfig = {
					...this._provisionalService.getInitialSessionConfig(),
					...this._getNewSessionSensitiveEditLocationsConfig(sessionKey, request.sessionResource),
					...this._config.resolveInitialSessionConfig?.(request.sessionResource),
					...request.agentHostSessionConfig,
				};
				await this._createAndSubscribe(
					request.sessionResource,
					model,
					Object.keys(initialConfig).length > 0 ? initialConfig : undefined,
					imported,
					stage => failureStage = stage,
					cancellationToken,
				);
			} else {
				failureStage = 'authentication';
				const chatURI = this._resolveChatUriFromState(request.sessionResource, existingState);
				const selectedModel = this._createModelSelection(request.userSelectedModelId, request.modelConfiguration);
				const agent = this._getRootState()?.agents.find(candidate => candidate.provider === this._config.provider);
				const chatProvider = existingState.chats.find(chat => chat.resource === chatURI)?.provider
					?? existingState.provider;
				if (!request.userSelectedModelId && this._config.resolveAuthentication && agent?.protectedResources?.length
					&& agent.models.length && agent.provider === chatProvider) {
					// The session can already be open on the host while this renderer has no chat snapshot.
					const held = chatURI === existingState.defaultChat
						? this._defaultChatSubscriptions.get(sessionKey) : this._additionalChatSubscriptions.get(chatURI);
					const chat = held?.object ?? invocationStore.add(this._config.connection.getSubscription(
						StateComponents.Chat, URI.parse(chatURI), 'AgentHostSessionHandler')).object;
					if (chat.value === undefined) {
						const source = invocationStore.add(new CancellationTokenSource(cancellationToken));
						invocationStore.add(this._lifetime.token.onCancellationRequested(() => source.cancel()));
						await this._whenSubscriptionHydrated(chat, source.token);
						if (this._isInvocationAbandoned(cancellationToken)) {
							return {};
						}
					}
					const model = await this._getFollowUpModel(request, chatURI, chat, cancellationToken);
					if (this._isInvocationAbandoned(cancellationToken)) {
						return {};
					}
					authenticatedHistory = { model };
				}
				const model = authenticatedHistory ? authenticatedHistory.model
					: selectedModel ?? currentTurnModelSelection(this._getSessionState(sessionKey, chatURI));
				await this._ensureRequiredAuthentication(model);
				if (this._isInvocationAbandoned(cancellationToken)) {
					return {};
				}

				failureStage = 'subscribeSession';
				// Eager-created session: take a refcounted subscription so the
				// handler observes state changes for the duration of the chat
				// session, then wire up the per-turn machinery that
				// `_createAndSubscribe` would normally set up.
				const sessionSub = this._ensureSessionSubscription(sessionKey);
				this._setChatURI(request.sessionResource, chatURI);
				const chatSub = this._ensureChatSubscription(sessionKey, chatURI);
				this._activeSessions.get(request.sessionResource)?.setStateSubscriptions(sessionSub, chatSub);
				this._ensurePendingMessageSubscription(request.sessionResource, resolvedSession);
				this._ensureDraftSyncSubscription(request.sessionResource, resolvedSession, chatURI);
				this._watchForServerInitiatedTurns(resolvedSession, request.sessionResource);

				// Recompute settings-derived security config before each turn; draft picks and
				// Agents-window request config layer on top.
				const sessionConfig: Record<string, unknown> = {
					...this._getSensitiveEditLocationsUpdate(sessionKey, request.sessionResource, existingState),
					...this._config.resolveInitialSessionConfig?.(request.sessionResource),
					...request.agentHostSessionConfig,
				};
				// Creation already recorded the session's sandbox source; replaying draft config on an existing session must not overwrite it.
				delete sessionConfig[SessionConfigKey.SandboxSource];
				// A draft is offered the worktree folders before the host knows its folders; the created session may not be
				for (const key of [SessionConfigKey.WorktreeFolders, SessionConfigKey.WorktreeFolderBranches]) {
					if (existingState.config && !Object.hasOwn(existingState.config.schema.properties, key)) {
						delete sessionConfig[key];
					}
				}
				if (Object.keys(sessionConfig).length > 0) {
					this._dispatchAction(resolvedSession, {
						type: ActionType.SessionConfigChanged,
						config: sessionConfig,
					});
				}
			}

			// Measure turn timings so the core `interactiveSessionProviderInvoked`
			// telemetry event is populated for agent-host providers.
			chatId = this._getChatURI(request.sessionResource);
			const state = this._getSessionState(sessionKey, chatId);
			sessionTurnKind = state && chatId === state.defaultChat ? (state.turns.length > 0 ? 'later' : 'first') : 'unknown';
			const isExistingTurn = state?.activeTurn?.id === request.requestId || state?.turns.some(turn => turn.id === request.requestId)
				|| request.acceptedConfirmationData?.some(isResumeTurnConfirmationData);
			invocationKind = this._isSubagentChat(sessionKey, chatId) ? 'subagent' : isExistingTurn ? 'existingTurn' : 'newTurn';
			const stopWatch = StopWatch.create(false);
			let firstProgress: number | undefined;
			const measuredProgress = (parts: IChatProgress[]) => {
				if (invocationKind === 'newTurn') {
					for (const part of parts) {
						if (part.kind === 'toolInvocation' && part.subAgentInvocationId === undefined) {
							firstResponse.observeToolCall(part.toolCallId);
						}
					}
				}
				// Real progress has started — cancel the pending "preparing" status.
				preparingStatus.clear();
				if (firstProgress === undefined && parts.some(isFirstVisibleProgressPart)) {
					firstProgress = stopWatch.elapsed();
				}
				progress(parts);
			};

			failureStage = 'prepareTurn';
			const timesFirstResponse = invocationKind === 'newTurn';
			const completedTurn = await this._handleTurn(resolvedSession, request, authenticatedHistory,
				measuredProgress, cancellationToken, stage => failureStage = stage,
				timesFirstResponse ? text => firstResponse.observeText(text) : undefined,
				timesFirstResponse ? text => firstResponse.observeReasoning(text) : undefined);
			this._localModels.noteCompletedTurn(request.sessionResource, completedTurn?.usage, this._isAutoModelFusion(request.sessionResource));
			outcome = completedTurn?.state === TurnState.Error ? 'error'
				: completedTurn?.state === TurnState.Cancelled || cancellationToken.isCancellationRequested ? 'cancelled'
					: completedTurn ? 'success' : 'notDispatched';
			const details = this._getTurnResponseDetails(request.sessionResource, resolvedSession, completedTurn);
			const errorDetails = this._getTurnErrorDetails(request.sessionResource, completedTurn);
			const metadata = turnToResultMetadata(completedTurn);

			return {
				timings: { firstProgress, totalElapsed: stopWatch.elapsed() },
				...(details ? { details } : {}),
				...(errorDetails ? { errorDetails } : {}),
				...(metadata ? { metadata } : {}),
			};
		} catch (error) {
			outcome = isCancellationError(error) ? 'cancelled' : 'error';
			if (!isCancellationError(error)) {
				this._reportInvocationFailure(request, failureStage, error);
			}
			if (getErrorCode(error) === 'policyResolutionFailed' && !this._isInvocationAbandoned(cancellationToken)) {
				return { errorDetails: this._getPolicyErrorDetails(getErrorMessage(error)) };
			}
			throw error;
		} finally {
			// Always cancel the pending "preparing" status — including when an
			// await above (state read, create/subscribe, turn handling) rejects —
			// so a stale status can never fire after the invocation has ended.
			invocationStore.dispose();
			const timing = firstResponse.finish({
				requestId: request.requestId, provider: this._config.provider, connectionKind, agentSessionId: sessionId, chatId,
				sessionTurnKind, invocationKind, outcome: cancellationToken.isCancellationRequested ? 'cancelled' : outcome,
				rendererRootInvocationOrdinal, trustInteractionRequired,
			});
			this._telemetryService.publicLog2<IAgentHostFirstResponseEvent, AgentHostFirstResponseClassification>('agentHost.firstResponse', timing);
			this._logService.info(`[AgentHostFirstResponse] ${JSON.stringify({ ...timing, sessionId, turnId: request.requestId })}`);
			void this._config.connection.reportFirstResponse?.({
				...timing,
				agentSessionId: sessionId ? AgentSession.id(sessionId) : undefined,
				chatId: chatId && sessionId ? getTelemetryChatId(chatId) : undefined,
			}).catch(() => this._logService.debug('[AgentHostFirstResponse] OTel diagnostic could not be delivered'));
		}
	}

	private _reportInvocationFailure(request: IChatAgentRequest, failureStage: AgentHostInvocationFailureStage, error: unknown): void {
		const packed = packErrorForTelemetry(error);
		const requests = this._chatService.getSession(request.sessionResource)?.getRequests();
		this._telemetryService.publicLogError2<AgentHostInvocationFailedEvent, AgentHostInvocationFailedClassification>('agentHost.invocationFailed', {
			requestId: request.requestId,
			provider: this._config.provider,
			failureStage,
			isFirstRequest: requests?.[0]?.id === request.requestId,
			hasUserSelectedModel: request.userSelectedModelId !== undefined,
			errorName: error instanceof Error ? error.name : typeof error,
			errorCode: getErrorCode(error),
			msg: packed.msg,
			callstack: packed.callstack,
		});
	}

	private _getPolicyErrorDetails(message: string, allowRetry = true): IChatResponseErrorDetails {
		return {
			message,
			isExpectedError: true,
			...(allowRetry ? {
				confirmationButtons: [{ label: localize('agentHost.retryPolicyResolution', "Retry"), data: undefined, resend: true }],
			} : {}),
		};
	}

	/**
	 * Builds the {@link IChatResponseErrorDetails} for a failed turn so the
	 * chat response renders a proper error (and, for quota errors, the upgrade
	 * affordance via `ChatQuotaExceededPart`). Returns `undefined` for
	 * non-error turns. Falls back to the raw error when no structured chat
	 * error was forwarded in `_meta`.
	 */
	private _getTurnErrorDetails(sessionResource: URI, turn: Turn | undefined, allowResume = true): IChatResponseErrorDetails | undefined {
		const errorPart = getErrorResponsePart(turn);
		const error = getTurnError(turn);
		if (!error) {
			return undefined;
		}
		if (error.errorType === 'policyResolutionFailed') {
			return this._getPolicyErrorDetails(error.message, allowResume);
		}
		if (error.errorType === 'CodexThreadInUse') {
			return {
				message: localize('agentHost.codexThreadInUse', "{0} Then send your message again in VS Code. Your message has not been sent.", codexWriterLockMessage()),
				isExpectedError: true,
			};
		}
		const isExecutionInterrupted = error.errorType === 'executionInterrupted';
		const forwardedDetails = getChatErrorDetailsFromMeta(error, this._chatErrorContext(sessionResource));
		const details: IChatResponseErrorDetails = isExecutionInterrupted
			? {
				...forwardedDetails,
				message: error.message,
				isExpectedError: true,
				level: ChatErrorLevel.Warning,
			}
			: forwardedDetails ?? { message: localize('agentHost.turnError', "Error: ({0}) {1}", error.errorType, error.message) };
		if (!allowResume || errorPart?.resumable !== true || details.responseIsFiltered) {
			return details;
		}
		return {
			...details,
			confirmationButtons: [
				...(details.confirmationButtons ?? []),
				{
					data: { agentHostResumeTurn: true } satisfies IResumeTurnConfirmationData,
					label: isExecutionInterrupted
						? localize('agentHost.continueInterruptedTurn', "Keep Going")
						: localize('agentHost.resumeTurn', "Try Again"),
					resend: true,
					preserveRequestId: true,
				},
			],
		};
	}

	/**
	 * Returns the {@link SessionState} held by a session's creator (for
	 * example, eagerly created at folder-pick time or via provisional draft
	 * sync), or `undefined` if no such session exists. Uses the
	 * unmanaged subscription accessor so we don't accidentally open a fresh
	 * subscription (which would issue a duplicate snapshot fetch on the wire,
	 * and in tests would synthesise placeholder state via the mock's auto-
	 * hydration path).
	 *
	 * If the eager subscription exists but hasn't received its first snapshot
	 * yet (creation in flight), waits for it to hydrate or error before
	 * returning. This closes a race where the chat request arrives between
	 * `createSession` resolving and the snapshot landing.
	 */
	private async _readEagerlyCreatedSessionState(resolvedSession: URI, token: CancellationToken): Promise<SessionState | undefined> {
		// If the sessions provider's eager `createSession` is still in flight, wait for it so its IIFE has a chance to
		// open the state subscription before we fall through to a duplicate `_createAndSubscribe` below. Both we and
		// the IIFE await the same promise object, so microtask FIFO runs the IIFE's continuation first (it registered
		// back in `_startNewSessionBackend`) — it opens the subscription, then we observe it (issue #319764).
		const inflight = this._config.connection.getInflightSessionCreate?.(resolvedSession);
		if (inflight) {
			try {
				await inflight;
			} catch {
				// Swallow — `getSubscriptionUnmanaged` returns undefined for a failed create, matching fall-through.
			}
			if (token.isCancellationRequested) {
				return undefined;
			}
		}

		const sub = this._config.connection.getSubscriptionUnmanaged(StateComponents.Session, resolvedSession);
		if (!sub) {
			this._logService.trace(`[AgentHost] No eager session subscription: session=${resolvedSession.toString()}, waitedForCreate=${!!inflight}`);
			return undefined;
		}
		const eagerValue = sub.value;
		if (eagerValue !== undefined) {
			if (eagerValue instanceof Error) {
				this._logService.warn(`[AgentHost] Eager session subscription failed: session=${resolvedSession.toString()}, waitedForCreate=${!!inflight}`, eagerValue);
				return undefined;
			}
			return eagerValue;
		}

		// Snapshot is in flight. Pin the subscription with a fresh
		// refcount for the duration of the await so the eager holder
		// releasing concurrently can't tear down the underlying emitter
		// (which would leave `onDidChange` silent and hang the await).
		const pinRef = this._config.connection.getSubscription(StateComponents.Session, resolvedSession, 'AgentHostSessionHandler');
		try {
			// Settle on snapshot, error, or cancellation. Listening for the
			// error transition is essential: a failed subscribe flips the
			// subscription via `setError`, which fires `onDidError` but NOT
			// `onDidChange`, so an `onDidChange`-only wait would hang for the
			// full turn timeout (issue #5242).
			await this._whenSubscriptionHydrated(pinRef.object, token);
			const value = pinRef.object.value;
			this._logService.info(`[AgentHost] _readEagerlyCreatedSessionState: hydrated value=${value === undefined ? 'undefined' : value instanceof Error ? `error(${value.message})` : 'state'} cancelled=${token.isCancellationRequested} for ${resolvedSession.toString()}`);
			return value instanceof Error ? undefined : value;
		} finally {
			pinRef.dispose();
		}
	}

	// ---- Pending message sync -----------------------------------------------

	/** Maps a selected mode's client-space agent to the host URI carried by turn and pending messages. */
	private _toHostAgentUri(modeInstructions: IChatRequestModeInstructions | undefined): string | undefined {
		// eslint-disable-next-line local/code-agent-host-uri-mapping -- unwraps a legacy local agent wrapper before applying the owning connection mapper
		return modeInstructions?.uri ? this._config.connection.resourceUris.toAgentHost(fromAgentHostUri(modeInstructions.uri)).toString() : undefined;
	}

	/** A pending message's suggestion, decided once when this window queues it: re-syncs must not change the message. */
	private readonly _nextActionSuggestionByPendingId = new Map<string, INextActionSuggestionTake | null>();

	/** Only a message this window is queueing now is attributed here; one the host already has keeps its own. */
	private _withNextActionSuggestion(sessionResource: URI, pendingId: string, known: boolean, metadata: Record<string, unknown> | undefined, fromInput: boolean | undefined): Record<string, unknown> | undefined {
		const key = JSON.stringify([sessionResource.toString(), pendingId]);
		let take = this._nextActionSuggestionByPendingId.get(key);
		if (take === undefined) {
			take = readNextActionSuggestion(metadata) ?? (known ? undefined : this._nextActionPrediction?.attributionFor(sessionResource, pendingId, fromInput)) ?? null;
			this._nextActionSuggestionByPendingId.set(key, take);
			if (this._nextActionSuggestionByPendingId.size > 256) {
				this._nextActionSuggestionByPendingId.delete(this._nextActionSuggestionByPendingId.keys().next().value!);
			}
		}
		return take ? withNextActionSuggestion(metadata, take) : metadata;
	}

	/**
	 * Diffs the chat model's pending requests against the protocol state in
	 * `_clientState` and dispatches Set/Removed/Reordered actions as needed.
	 */
	private _syncPendingMessages(sessionResource: URI, backendSession: URI): void {
		if (this._remotePendingMessageProjections.has(sessionResource)) {
			return;
		}
		const chatModel = this._chatService.getSession(sessionResource);
		if (!chatModel) {
			return;
		}
		const session = backendSession.toString();
		const chatURI = this._getChatURI(sessionResource);
		const pending = chatModel.getPendingRequests();
		const protocolState = this._getSessionState(session, chatURI);
		const previous = [
			...(protocolState ? getPendingSteeringMessages(protocolState).map(message => ({ ...message, kind: PendingMessageKind.Steering })) : []),
			...(protocolState?.queuedMessages?.filter(message => message.kind !== PendingMessageKind.Steering) ?? []),
		];
		const previousMessages = new Map(previous.map(p => [p.id, p.message]));
		const localSteering = this._localSteeringSubmissions.get(sessionResource) ?? new Map<string, boolean>();
		this._localSteeringSubmissions.set(sessionResource, localSteering);

		const current: (PendingMessage & { kind: PendingMessageKind })[] = [];
		for (const p of pending) {
			const variables = p.request.variableData?.variables ?? [];
			const messageAttachments = this._variableEntriesToAttachments(variables, sessionResource, p.request.message.text);
			const attachments = messageAttachments.length > 0 ? messageAttachments : undefined;
			const model = this._createModelSelection(p.sendOptions.userSelectedModelId, p.sendOptions.userSelectedModelConfiguration);
			const previousMessage = previousMessages.get(p.request.id);
			const isSystemInitiated = p.request.isSystemInitiated ?? p.sendOptions.isSystemInitiated;
			const metadata = this._withNextActionSuggestion(sessionResource, p.request.id, isSystemInitiated || !!previousMessage, p.sendOptions.metadata ?? previousMessage?._meta, p.sendOptions.fromInput);
			const roundTripMetadata = previousMessage && previousMessage.text !== p.request.message.text ? withoutAgentMessageDelegationMeta(metadata) : metadata;
			// Requests projected from another client carry no mode, so they keep the agent the host already has.
			const modeInfo = p.request.modeInfo ?? p.sendOptions.modeInfo;
			const agentUri = modeInfo ? this._toHostAgentUri(modeInfo.modeInstructions) : previousMessage?.agent?.uri;
			const message: Message = {
				...requestMessage(p.request.message.text, attachments, roundTripMetadata, isSystemInitiated, previousMessage?.origin ?? p.sendOptions.agentHostMessageOrigin),
				...(model ? { model } : {}),
				...(agentUri ? { agent: { uri: agentUri } } : {}),
			};
			// The host starts the turn from this message, so it carries the notice label the request was queued with.
			const systemInitiatedLabel = isSystemInitiated ? p.request.systemInitiatedLabel ?? p.sendOptions.systemInitiatedLabel : undefined;
			const snapshot = {
				id: p.request.id,
				kind: p.kind === ChatRequestQueueKind.Steering ? PendingMessageKind.Steering : PendingMessageKind.Queued,
				message: systemInitiatedLabel ? withMessageSystemInitiatedLabel(message, systemInitiatedLabel) : message,
			};
			current.push(snapshot);
			if (snapshot.kind === PendingMessageKind.Steering) {
				if (!previousMessages.has(snapshot.id) && !localSteering.has(snapshot.id)) {
					localSteering.set(snapshot.id, false);
				}
			}
		}

		for (const id of localSteering.keys()) {
			if (!current.some(message => message.id === id)) {
				localSteering.delete(id);
			}
		}
		const currentIds = new Set(current.map(message => message.id));
		for (const prev of previous) {
			if (!currentIds.has(prev.id)) {
				this._dispatchAction(backendSession, {
					type: ActionType.ChatPendingMessageRemoved,
					kind: prev.kind ?? PendingMessageKind.Queued,
					id: prev.id,
				}, chatURI);
			}
		}

		const previousById = new Map(previous.map(message => [message.id, message]));
		for (const message of current) {
			const prev = previousById.get(message.id);
			if (!prev && localSteering.get(message.id) === true) {
				continue;
			}
			if (!prev || message.kind !== (prev.kind ?? PendingMessageKind.Queued) || !equals(message.message, prev.message)) {
				if (!prev && message.kind === PendingMessageKind.Steering) {
					localSteering.set(message.id, true);
				}
				this._dispatchAction(backendSession, {
					type: ActionType.ChatPendingMessageSet,
					...message,
				}, chatURI);
			}
		}

		const updatedProtocol = this._getSessionState(session, chatURI);
		const updatedQueued = updatedProtocol?.queuedMessages ?? [];
		if (updatedQueued.length > 1 && current.length === updatedQueued.length) {
			// Display groups steering first without rewriting the host's interleaved order.
			const displayed = [
				...updatedQueued.filter(message => message.kind === PendingMessageKind.Steering),
				...updatedQueued.filter(message => message.kind !== PendingMessageKind.Steering),
			];
			const needsReorder = current.some((message, i) => message.id !== displayed[i].id);
			if (needsReorder) {
				this._dispatchAction(backendSession, {
					type: ActionType.ChatQueuedMessagesReordered,
					order: current.map(message => message.id),
				}, chatURI);
			}
		}
	}

	/**
	 * Projects protocol pending messages into the chat model.
	 * The protocol is authoritative, so matching local state is a no-op.
	 */
	private _applyRemotePendingMessages(sessionResource: URI, backendSession: URI): void {
		const model = this._chatService.getSession(sessionResource);
		if (!model) {
			return;
		}
		const chatURI = this._chatURIsBySessionResource.get(sessionResource);
		if (!chatURI) {
			return;
		}
		const state = this._getSessionState(backendSession.toString(), chatURI);
		if (!state) {
			return;
		}

		const previousProjections = this._remotePendingVariableData.get(sessionResource);
		const projections = new Map<string, IRemotePendingVariableData>();
		const toVariableData = (pending: PendingMessage): IChatRequestVariableData | undefined => {
			const previous = previousProjections?.get(pending.id);
			// A new projection need not equal the rendered one: it can generate IDs, and rendering fills in lazily cached URI state
			// such as `fsPath`. Reuse the previous one while the message is unchanged, or every host state change (e.g. a streamed
			// response part) rebuilds the pending request and re-renders its attachments, flickering image previews to their icon.
			const variableData = previous && previous.message.text === pending.message.text && equals(previous.message.attachments, pending.message.attachments)
				? previous.variableData
				: messageToVariableData(pending.message, this._config.connectionAuthority, this._config.connection.resourceUris);
			projections.set(pending.id, { message: pending.message, variableData });
			return variableData;
		};

		const toRemote = (pending: PendingMessage, kind: ChatRequestQueueKind): IRemotePendingRequest => ({
			id: pending.id,
			kind,
			message: pending.message.text,
			variableData: toVariableData(pending),
			modelId: this._toLanguageModelId(sessionResource, pending.message.model?.id),
			modelConfiguration: pending.message.model?.config,
			agentHostMessageOrigin: pending.message.origin,
			metadata: pending.message._meta,
			isSystemInitiated: pending.message.origin.kind === MessageKind.SystemNotification,
			requestSource: messageToRequestSource(pending.message),
			artifactRequest: readArtifactIntegrationRequest(pending.message),
			systemInitiatedLabel: readMessageSystemInitiatedLabel(pending.message),
		});

		const remote: IRemotePendingRequest[] = [];
		for (const message of getPendingSteeringMessages(state)) {
			remote.push(toRemote(message, ChatRequestQueueKind.Steering));
		}
		const localSteering = this._localSteeringSubmissions.get(sessionResource);
		for (const message of remote) {
			localSteering?.delete(message.id);
		}
		for (const pending of model.getPendingRequests()) {
			if (pending.kind !== ChatRequestQueueKind.Steering || !localSteering?.has(pending.request.id)) {
				continue;
			}
			remote.push({
				id: pending.request.id,
				kind: pending.kind,
				message: pending.request.message.text,
				variableData: pending.request.variableData,
				modelId: pending.request.modelId ?? pending.sendOptions.userSelectedModelId,
				modelConfiguration: pending.request.modelConfiguration ?? pending.sendOptions.userSelectedModelConfiguration,
				metadata: pending.sendOptions.metadata,
				agentHostMessageOrigin: pending.sendOptions.agentHostMessageOrigin,
				isSystemInitiated: pending.request.isSystemInitiated ?? pending.sendOptions.isSystemInitiated,
				systemInitiatedLabel: pending.request.systemInitiatedLabel ?? pending.sendOptions.systemInitiatedLabel,
			});
		}
		for (const queued of state.queuedMessages ?? []) {
			if (queued.kind !== PendingMessageKind.Steering) {
				remote.push(toRemote(queued, ChatRequestQueueKind.Queued));
			}
		}
		this._remotePendingVariableData.set(sessionResource, projections);

		this._remotePendingMessageProjections.add(sessionResource);
		try {
			this._chatService.syncPendingRequestsFromRemote(sessionResource, remote);
		} finally {
			this._remotePendingMessageProjections.delete(sessionResource);
		}
		if (localSteering && [...localSteering.values()].some(submitted => !submitted)) {
			this._syncPendingMessages(sessionResource, backendSession);
		}
	}

	private _dispatchAction(channel: URI, action: ClientSessionAction | ClientChatAction, chatURI?: string): void {
		if (this._store.isDisposed) {
			return;
		}
		const target = isChatAction(action)
			? this._requireChatURI(chatURI, action.type)
			: channel.toString();
		if (action.type === ActionType.ChatTurnCancelled || action.type === ActionType.ChatTruncated) {
			this._steeringMessageHandoffs.get(target)?.clear();
		}
		if (action.type === ActionType.ChatToolCallConfirmed && action._meta) {
			const { turnId, toolCallId } = action;
			const owner = this._findChatOwner(target);
			const state = owner ? this._getSessionState(owner, target) : undefined;
			const turn = state?.activeTurn?.id === turnId ? state.activeTurn : state?.turns.find(turn => turn.id === turnId);
			const part = turn?.responseParts.find(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === toolCallId);
			const toolCall = part?.kind === ResponsePartKind.ToolCall ? part.toolCall : undefined;
			// Confirmation metadata replaces the whole bag in the protocol reducer.
			action = {
				...action,
				_meta: toAgentPermissionResponseMeta(readAgentPermissionResponseMeta(action), { _meta: { ...toolCall?._meta, ...action._meta } }),
			};
		}
		this._config.connection.dispatch(target, action);
	}

	private _requireChatURI(chatURI: string | undefined, actionType: string): string {
		if (!chatURI) {
			throw new Error(`Cannot dispatch ${actionType} without a resolved AHP chat channel`);
		}
		return chatURI;
	}

	/** Whether hook failures are shown, from `chat.hooks.showWarnings`. */
	private get _showHookFailures(): boolean {
		return this._configurationService.getValue<boolean>(ChatConfiguration.HooksShowWarnings) === true;
	}

	private _managedPluginRetryTarget(backendSession: URI, chatURI: string): IAgentHostManagedPluginRetryTarget | undefined {
		return this._config.supportsManagedPluginRetry
			? { provider: this._config.provider, session: backendSession.toString(), chat: chatURI }
			: undefined;
	}

	private _resolveChatUriFromState(sessionResource: URI, state: SessionState): string {
		const explicitChatUri = new URLSearchParams(sessionResource.query).get(CHAT_SUBAGENT_RESOURCE_QUERY_PARAM);
		if (explicitChatUri) {
			URI.parse(explicitChatUri, true);
			return explicitChatUri;
		}
		if (sessionResource.fragment) {
			const match = state.chats.find(summary => getAgentHostChatId(summary.resource) === sessionResource.fragment);
			if (!match) {
				throw new Error(`Cannot resolve chat '${sessionResource.fragment}' from session state for ${sessionResource.toString()}`);
			}
			return match.resource.toString();
		}
		if (!state.defaultChat) {
			throw new Error(`Session ${sessionResource.toString()} has no default chat`);
		}
		return state.defaultChat.toString();
	}

	private _setChatURI(sessionResource: URI, chatURI: string): void {
		this._chatURIsBySessionResource.set(sessionResource, chatURI);
		if (this._nextActionPrediction) {
			this._nextActionPredictionBindings.set(sessionResource, this._nextActionPrediction.bind(sessionResource, chatURI));
		}
	}

	private _getChatURI(sessionResource: URI): string {
		const chatURI = this._chatURIsBySessionResource.get(sessionResource);
		if (!chatURI) {
			throw new Error(`No AHP chat URI mapped for ${sessionResource.toString()}`);
		}
		return chatURI;
	}

	/** Resolves the chat of `sessionResource`, from `sessionState` when given, else from the session's current state. */
	private _getChatURIOrDefault(sessionResource: URI, session: URI, sessionState?: SessionState): string | undefined {
		const mapped = this._chatURIsBySessionResource.get(sessionResource);
		if (mapped) {
			return mapped;
		}
		const explicitChat = new URLSearchParams(sessionResource.query).get(CHAT_SUBAGENT_RESOURCE_QUERY_PARAM);
		if (explicitChat) {
			return explicitChat;
		}
		const state = sessionState ?? this._getRawSessionState(session.toString());
		return sessionResource.fragment ? state && getSessionChatResource(state, sessionResource.fragment, state.defaultChat) : state?.defaultChat;
	}

	/** Whether `chat` of `session` was spawned by a tool call, as recorded in the session's chat catalog. */
	private _isSubagentChat(session: string, chat: string | undefined): boolean {
		return chat !== undefined && this._getRawSessionState(session)?.chats.find(summary => summary.resource === chat)?.origin?.kind === ChatOriginKind.Tool;
	}

	private _getCurrentActiveClient(sessionResource: URI): SessionActiveClient {
		const entry = this._activeClientEntries.get(sessionResource);
		if (entry) {
			return this._withVersionedCustomizations(entry.getActiveClient());
		}

		return {
			clientId: this._config.connection.clientId,
			tools: [],
			customizations: [],
		};
	}

	/**
	 * Drop client-published customizations for a host older than list-shaped enablement, which
	 * rejects the newer shape outright with `invalid params: missing field 'enabled'`. Temporary;
	 * see {@link CUSTOMIZATION_ENABLEMENT_PROTOCOL_VERSION}.
	 */
	private _withVersionedCustomizations(activeClient: SessionActiveClient): SessionActiveClient {
		const hostVersion = this._config.connection.initializeResult.get()?.protocolVersion;
		if (!activeClient.customizations?.length
			|| !hostVersion
			|| compareProtocolVersions(hostVersion, CUSTOMIZATION_ENABLEMENT_PROTOCOL_VERSION) >= 0) {
			return activeClient;
		}
		this._logService.warn(`[AgentHost] Host speaks protocol ${hostVersion}; dropping ${activeClient.customizations.length} client customization(s) that require ${CUSTOMIZATION_ENABLEMENT_PROTOCOL_VERSION}.`);
		return { ...activeClient, customizations: [] };
	}

	private async _ensureActiveClient(sessionResource: URI, backendSession: URI, cancellationToken: CancellationToken): Promise<void> {
		if (this._isInvocationAbandoned(cancellationToken)) {
			throw new CancellationError();
		}
		// The host snapshots client tools when a turn starts, so a turn started
		// right after the window opens must not claim the active client before
		// tools registered after restore (e.g. `create_dev_container`) exist.
		await this._activeClientService.whenStartupToolsRegistered(cancellationToken);
		if (this._isInvocationAbandoned(cancellationToken)) {
			throw new CancellationError();
		}
		const entry = this._ensureActiveClientEntry(sessionResource);
		await entry.claim(backendSession, cancellationToken);
	}

	private _ensureActiveClientEntry(sessionResource: URI): ActiveClientEntry {
		const existing = this._activeClientEntries.get(sessionResource);
		if (existing) {
			return existing;
		}

		const scope = this._activeClientService.acquireScope(this._config.sessionType, this._resolveCustomizationScopeRoots(sessionResource));
		const entry = new ActiveClientEntry(
			scope,
			this._activeClientService.acquireSessionTools(sessionResource),
			this._mcpAppToolsService.getToolDefinitions(sessionResource),
			this._config.connection,
			AgentHostSessionHandler.ACTIVE_CLIENT_RECONCILIATION_DEBOUNCE_MS,
			backendSession => this._getSessionState(backendSession.toString()),
			// Reconciliation republishes customizations, so it needs the same gate.
			(backendSession, action) => this._dispatchAction(backendSession, action.type === ActionType.SessionActiveClientSet
				? { ...action, activeClient: this._withVersionedCustomizations(action.activeClient) }
				: action),
		);
		this._activeClientEntries.set(sessionResource, entry);
		return entry;
	}

	private _configureActiveClientReconciliation(sessionResource: URI, backendSession: URI, sessionSubscription: IAgentSubscription<SessionState> | undefined): void {
		const entry = this._ensureActiveClientEntry(sessionResource);
		entry.attach(backendSession, sessionSubscription);
	}

	private _disposeActiveClientEntry(sessionResource: URI): void {
		const entry = this._activeClientEntries.get(sessionResource);
		if (entry) {
			this._activeClientEntries.delete(sessionResource);
			entry.dispose();
		}
	}

	// ---- Server-initiated turn detection ------------------------------------

	/** The host's title for a chat, unless the connection flags it as a stand-in. */
	private _getHostChatTitle(sessionResource: URI, state: Pick<SessionState, 'chats' | 'title' | 'defaultChat'>, chatURI: string): string | undefined {
		const title = this._config.useSessionTitleForDefaultChat && chatURI === state.defaultChat ? state.title : getChatTitle(state, chatURI, state.defaultChat);
		return title !== undefined && this._config.isSessionTitlePlaceholder?.(title, sessionResource) ? undefined : title;
	}

	/**
	 * Sets up a persistent listener on the session's protocol state that
	 * detects server-initiated turns (e.g. auto-consumed queued messages).
	 * When a new `activeTurn` appears whose `turnId` was NOT dispatched by
	 * this client, it signals the {@link AgentHostChatSession} to create a
	 * new request in the chat model, removes the consumed pending request
	 * if applicable, and pipes turn progress through `progressObs`.
	 */
	private _watchForServerInitiatedTurns(backendSession: URI, sessionResource: URI): void {
		const sessionStr = backendSession.toString();
		const chatURI = this._getChatURI(sessionResource);
		this._watchForMcpAuthentication(backendSession, sessionResource, chatURI);
		this._watchForSessionInputNeeded(backendSession, sessionResource);

		// Seed from the current state so we don't treat any pre-existing active
		// turn (e.g. one being handled by _reconnectToActiveTurn) as new.
		const currentState = this._getSessionState(sessionStr, chatURI);
		let lastSeenTurnId: string | undefined = currentState?.activeTurn?.id;
		let previousQueuedIds: Set<string> | undefined;
		let previousSteeringIds = new Set(currentState ? getPendingSteeringMessages(currentState).map(message => message.id) : []);
		let previousTitle: string | undefined = currentState ? this._getHostChatTitle(sessionResource, currentState, chatURI) : undefined;
		let previousTurnIds = new Set(currentState?.turns.map(turn => turn.id) ?? []);

		const disposables = new DisposableStore();

		// MutableDisposable for per-turn progress tracking (replaced each turn)
		const turnProgressDisposable = new MutableDisposable<DisposableStore>();
		disposables.add(turnProgressDisposable);
		const queuedTurnHandoff = disposables.add(new MutableDisposable<DisposableStore>());

		const sessionSub = this._ensureSessionSubscription(sessionStr);
		const chatSub = this._ensureChatSubscription(sessionStr, chatURI);
		const updateSubagentPresentation = (state: ISessionWithDefaultChat | undefined) => {
			const chatState = chatSub.value;
			if (!state || state.activeTurn || !chatState || chatState instanceof Error || !this._isSubagentChat(sessionStr, chatURI)) {
				return;
			}
			const credits = state.turns.reduce((total, turn) => total + (usageInfoToChatUsage(turn.usage)?.copilotCredits ?? 0), 0);
			if (this._updateSubagentPresentation(chatURI, state, credits, chatState.turnsNextCursor !== undefined)) {
				this._subagentPresentationChanged.trigger(undefined);
			}
		};
		updateSubagentPresentation(currentState);
		let applyingPage = false;
		disposables.add(chatSub.onWillApplyAction(envelope => {
			const action = envelope.action;
			const before = chatSub.verifiedValue;
			applyingPage = !envelope.rejectionReason && action.type === ActionType.ChatTurnsLoaded && !!before
				&& (before.turnsNextCursor !== undefined || before.turns.length > 0);
			if (!envelope.rejectionReason && action.type === ActionType.ChatTurnStarted && action.queuedMessageId) {
				// Claim the submission before queue reconciliation treats its disappearance as cancellation.
				this._chatService.consumePendingRequest(sessionResource, action.queuedMessageId, action.turnId);
			}
		}));
		void this._acquireOrWaitForSession(sessionResource, disposables).then(model => {
			if (!model || disposables.isDisposed) {
				return;
			}
			let previousUsage: ReturnType<typeof readChatUsage>;
			const updateSessionCost = () => {
				const state = sessionSub.value;
				const usage = state && !(state instanceof Error) ? readChatUsage(state, chatURI) : undefined;
				if (usage && !equals(previousUsage, usage)) {
					previousUsage = usage;
					model.setSessionCost(chatUsageToSessionCost(usage));
				}
			};
			disposables.add(sessionSub.onDidChange(updateSessionCost));
			updateSessionCost();
		}).catch(error => this._logService.error('[AgentHost] Failed to observe chat billing', error));
		let lastWindow: readonly Turn[] | undefined;
		const reconcileHistory = (reason: HistoryWindowChange) => {
			const chat = chatSub.verifiedValue;
			if (!chat || (chat.turns === lastWindow && reason !== 'metadata')) {
				return;
			}
			const state = this._getSessionState(sessionStr, chatURI);
			const chatSession = this._activeSessions.get(sessionResource);
			if (!state || !chatSession) {
				return;
			}
			lastWindow = chat.turns;
			const allowTurnResume = !this._isChatReadOnly(sessionStr, chatURI);
			const historyTurns = chatSession.reconcileHistory(chat, turns => turnsToHistory(backendSession, turns, this._config.agentId, this._config.connectionAuthority,
				this._createTurnModelLookup(sessionResource, lastTurnModelSelection(state)?.id), this._chatErrorContext(sessionResource),
				this._config.connection.initializeResult.get()?.terminalCommandPrefix, this._config.connection.resourceUris,
				turn => this._getTurnErrorDetails(sessionResource, turn, allowTurnResume),
				turns.at(-1) === chat.turns.at(-1) ? readAgentContextUsage(state, chat.turns.at(-1)?.usage) : undefined,
				this._managedPluginRetryTarget(backendSession, chatURI), this._showHookFailures), reason);
			if (historyTurns) {
				this._syncHistoryCheckpoints(sessionResource, historyTurns);
			}
		};
		let previousContextUsage = currentState ? readAgentContextUsage(currentState, currentState.turns.at(-1)?.usage) : undefined;
		disposables.add(sessionSub.onDidChange(() => {
			const state = this._getSessionState(sessionStr, chatURI);
			if (!state || state.activeTurn) {
				return;
			}
			const contextUsage = readAgentContextUsage(state, state.turns.at(-1)?.usage);
			if (!equals(previousContextUsage, contextUsage)) {
				previousContextUsage = contextUsage;
				reconcileHistory('metadata');
			}
		}));
		// A snapshot can introduce both completed turns and an active turn. Publish history before the start below.
		disposables.add(chatSub.onDidChange(() => reconcileHistory(applyingPage ? 'page' : 'window')));
		disposables.add(chatSub.onDidApplyAction(() => applyingPage = false));
		reconcileHistory('window');
		// Conversation contents live on the chat, while its catalog title and
		// other session-scoped fields live on the session. Re-evaluate on either.
		const onChange = () => {
			const state = this._getSessionState(sessionStr, chatURI);
			if (!state) {
				return;
			}
			updateSubagentPresentation(state);
			const e = { session: sessionStr, state };

			// Track queued message IDs so we can detect which one was consumed
			const currentQueuedIds = new Set(e.state.queuedMessages?.filter(message => message.kind !== PendingMessageKind.Steering).map(message => message.id));
			const currentSteeringIds = new Set(getPendingSteeringMessages(e.state).map(message => message.id));

			// Detect steering message removal or replacement regardless of turn changes
			const removedSteeringIds = [...previousSteeringIds].filter(id => !currentSteeringIds.has(id));
			previousSteeringIds = currentSteeringIds;
			for (const id of removedSteeringIds) {
				this._chatService.removePendingRequest(sessionResource, id);
			}

			const currentTitle = this._getHostChatTitle(sessionResource, e.state, chatURI);
			if (currentTitle && currentTitle !== previousTitle) {
				this._chatService.setChatSessionTitle(sessionResource, currentTitle);
			}
			previousTitle = currentTitle;

			const activeTurn = e.state.activeTurn;
			const currentTurnIds = new Set(e.state.turns.map(turn => turn.id));
			if (!activeTurn) {
				// Like the host, which starts queued work only after a turn succeeds.
				if (lastSeenTurnId !== undefined && e.state.turns.at(-1)?.state === TurnState.Complete
					&& (currentQueuedIds.size > 0 || currentSteeringIds.size > 0)) {
					this._holdForQueuedTurnHandoff(sessionResource, queuedTurnHandoff);
				}
				lastSeenTurnId = undefined;
				previousQueuedIds = currentQueuedIds;
				previousTurnIds = currentTurnIds;
				return;
			}
			if (activeTurn.id === lastSeenTurnId) {
				previousQueuedIds = currentQueuedIds;
				previousTurnIds = currentTurnIds;
				return;
			}
			const resumedTurn = previousTurnIds.has(activeTurn.id);
			lastSeenTurnId = activeTurn.id;

			// If we dispatched this turn, the existing _handleTurn flow handles it
			if (this._clientDispatchedTurnIds.has(activeTurn.id)) {
				previousQueuedIds = currentQueuedIds;
				previousTurnIds = currentTurnIds;
				return;
			}

			const chatSession = this._activeSessions.get(sessionResource);
			if (!chatSession) {
				previousQueuedIds = currentQueuedIds;
				previousTurnIds = currentTurnIds;
				return;
			}

			this._logService.info(`[AgentHost] Server-initiated turn detected: ${activeTurn.id}`);

			// Determine which queued message was consumed by diffing queue state
			if (previousQueuedIds) {
				for (const prevId of previousQueuedIds) {
					if (!currentQueuedIds.has(prevId)) {
						this._chatService.removePendingRequest(sessionResource, prevId);
					}
				}
			}
			previousQueuedIds = currentQueuedIds;
			previousTurnIds = currentTurnIds;

			// The host updates a notice by removing its turn and starting a replacement.
			const replacedTurnId = readMessageReplacedTurn(activeTurn.message);

			// Signal the session to create a new request+response pair
			chatSession.startServerRequest(
				activeTurn.id,
				activeTurn.message.text,
				messageToVariableData(activeTurn.message, this._config.connectionAuthority, this._config.connection.resourceUris),
				{
					modelId: this._toLanguageModelId(sessionResource, activeTurn.message.model?.id),
					metadata: readAgentMessageRoundTripMetadata(activeTurn.message),
					modelConfiguration: activeTurn.message.model?.config,
					isSystemInitiated: activeTurn.message.origin.kind === MessageKind.SystemNotification,
					requestSource: messageToRequestSource(activeTurn.message),
					artifactRequest: readArtifactIntegrationRequest(activeTurn.message),
					systemInitiatedLabel: readMessageSystemInitiatedLabel(activeTurn.message),
					isHidden: isMessageHiddenFromTranscript(activeTurn.message),
					isRequestHidden: isMessageRequestHiddenFromTranscript(activeTurn.message),
					timestamp: parseTimestamp(activeTurn.startedAt),
					isTerminalRequest: isTerminalCommandPrompt(activeTurn.message.text, this._config.connection.initializeResult.get()?.terminalCommandPrefix),
					resume: resumedTurn,
					replacesRequestId: replacedTurnId !== undefined && !currentTurnIds.has(replacedTurnId) ? replacedTurnId : undefined,
					origin: messageToRequestOrigin(backendSession, activeTurn.message, this._config.agentId, this._config.connectionAuthority),
				},
			);

			// Set up turn progress tracking — reuse the same state-to-progress
			// translation as _handleTurn, but pipe output to progressObs/isCompleteObs
			const turnStore = new DisposableStore();
			turnProgressDisposable.value = turnStore;
			this._trackServerTurnProgress(backendSession, activeTurn.id, chatSession, turnStore);
			// Restore Checkpoint and Start Over disable later requests through their checkpoints, as for requests this client sends.
			this._ensureSnapshotController(sessionResource)?.ensureRequestCheckpoint(activeTurn.id);
		};
		disposables.add(sessionSub.onDidChange(onChange));
		disposables.add(chatSub.onDidChange(onChange));

		this._serverTurnWatchers.set(sessionResource, disposables);
	}

	/** Keeps the chat loaded for {@link QUEUED_TURN_HANDOFF_MS} so it observes the host starting the next queued message. */
	private _holdForQueuedTurnHandoff(sessionResource: URI, holder: MutableDisposable<DisposableStore>): void {
		const reference = this._chatService.acquireExistingSession(sessionResource, 'AgentHostSessionHandler#queuedTurnHandoff');
		if (!reference) {
			holder.clear();
			return;
		}
		const store = new DisposableStore();
		store.add(reference);
		disposableTimeout(() => holder.clear(), AgentHostSessionHandler.QUEUED_TURN_HANDOFF_MS, store);
		holder.value = store;
	}

	private _watchForMcpAuthentication(backendSession: URI, sessionResource: URI, chatURI: string): void {
		const sessionSub = this._ensureSessionSubscription(backendSession.toString());
		let previousServers: readonly IChatMcpAuthenticationRequiredServer[] | undefined;
		const reconcile = () => {
			const servers = getMcpAuthenticationRequiredServers(sessionResource, backendSession, this._getSessionState(backendSession.toString(), chatURI));
			if (equals(previousServers, servers)) {
				return;
			}
			previousServers = servers;
			void this._filterAutoGrantedMcpAuthentication(sessionResource, servers);
		};
		const disposables = new DisposableStore();
		disposables.add(sessionSub.onDidChange(reconcile));
		reconcile();
		this._mcpAuthWatchers.set(sessionResource, disposables);
	}

	private _watchForSessionInputNeeded(backendSession: URI, sessionResource: URI): void {
		// Record which backend session this resource's reference belongs to so
		// teardown can release it even after provisional state is cleared.
		this._inputNeededWatcherBackends.set(sessionResource, backendSession);

		const sessionKey = backendSession.toString();
		const existing = this._inputNeededWatchers.get(sessionKey);
		if (existing) {
			// Sibling resources against the same backend session share the one
			// watcher: only add a reference so the single session-level queue
			// is not handled — and client tools not executed — more than once.
			existing.refs.add(sessionResource.toString());
			return;
		}

		const sessionSub = this._ensureSessionSubscription(sessionKey);
		const state = observableFromSubscription(this, sessionSub);
		const store = new DisposableStore();
		this._inputNeededWatchers.set(sessionKey, { store, refs: new Set([sessionResource.toString()]) });

		// Requests that we own should be 'invoked' when pending confirmation immediately because
		// we handle showing their UI directly. For simplicity in later tool call flows, rewrite them.
		const requests = derivedOpts({ equalsFn: equals }, reader =>
			(state.read(reader)?.inputNeeded ?? []).map((request): ObservedSessionInputRequest => {
				if (request.kind === SessionInputRequestKind.ToolConfirmation
					&& request.toolCall.status === ToolCallStatus.PendingConfirmation
					&& request.toolCall.contributor?.kind === ToolCallContributorKind.Client) {
					return {
						...request,
						kind: SessionInputRequestKind.ToolClientExecution,
						clientId: request.toolCall.contributor.clientId,
						toolCall: request.toolCall,
					};
				}
				return request;
			})
		);

		const startedClientToolCalls = new Set<string>();
		const clientToolExecutions = new Map<string, { readonly source: CancellationTokenSource; readonly retain: IDisposable; activeAttempts: number }>();
		const releaseClientToolExecution = (key: string, execution: { readonly source: CancellationTokenSource; readonly retain: IDisposable; activeAttempts: number }) => {
			if (clientToolExecutions.get(key) !== execution) {
				return;
			}
			clientToolExecutions.delete(key);
			execution.retain.dispose();
			if (execution.activeAttempts === 0) {
				execution.source.dispose();
			}
		};
		store.add(toDisposable(() => {
			for (const execution of clientToolExecutions.values()) {
				execution.source.dispose(true);
				execution.retain.dispose();
			}
			clientToolExecutions.clear();
		}));

		// This watcher is the single point of truth for how client tools
		// execute. A turn observer only ever renders the shared invocation; it
		// never invokes the tool. Each outstanding blocker is handled here
		// exactly once, keyed by its request id.
		store.add(autorunPerKeyedItem(requests, request => request.id, (_requestId, request$, itemStore) => {
			const initial = request$.get();
			const chatURI = initial.chat.toString();

			if (!this._isOwnedClientToolRequest(initial)) {
				return;
			}

			const key = this._toolCallKey(chatURI, initial.turnId, initial.toolCall.toolCallId);
			const requestLifecycle = itemStore.add(new MutableDisposable<IDisposable>());
			itemStore.add(this._retainToolCall(key));

			{
				let execution = clientToolExecutions.get(key);
				if (!execution) {
					execution = { source: new CancellationTokenSource(), retain: this._retainToolCall(key), activeAttempts: 0 };
					clientToolExecutions.set(key, execution);
				}
				const targetsConfirmation = initial.toolCall.status === ToolCallStatus.PendingConfirmation;
				requestLifecycle.value = toDisposable(() => {
					const state = this._clientToolInvocations.get(key)?.state.get();
					const targetsState = state?.type === IChatToolInvocation.StateKind.Streaming
						|| state?.type === (targetsConfirmation
							? IChatToolInvocation.StateKind.WaitingForConfirmation
							: IChatToolInvocation.StateKind.Executing)
						|| (execution.activeAttempts > 0
							&& (state?.type === IChatToolInvocation.StateKind.Cancelled
								|| state?.type === IChatToolInvocation.StateKind.Completed));
					if (targetsState) {
						execution.source.cancel();
					}
					if (!targetsConfirmation || state?.type !== IChatToolInvocation.StateKind.Executing) {
						releaseClientToolExecution(key, execution);
					}
				});
				let generation = 0;
				let observedRequest: ClientToolExecutionRequest | undefined;
				let startedRequest: ClientToolExecutionRequest | undefined;
				let invocationStarted = false;
				const unobservedTimer = itemStore.add(new MutableDisposable<IDisposable>());
				itemStore.add(autorun(reader => {
					const request = request$.read(reader);
					const claimant = this._renderedRequests.read(reader).get(key);
					if (!this._isOwnedClientToolRequest(request)) {
						generation++;
						observedRequest = undefined;
						startedRequest = undefined;
						invocationStarted = false;
						unobservedTimer.clear();
						return;
					}

					if (startedClientToolCalls.has(key)) {
						startedRequest = request;
						unobservedTimer.clear();
						return;
					}
					if (!equals(observedRequest, request)) {
						observedRequest = request;
						if (invocationStarted) {
							return;
						}
						generation++;
						startedRequest = undefined;
						unobservedTimer.clear();
					}
					if (startedRequest) {
						return;
					}
					if (request.toolCall.toolName === RUNTIME_TOOL_SEARCH_TOOL_NAME
						&& readToolCallMeta(request.toolCall).toolSearchCandidates === undefined) {
						// The host attaches the candidates only when the search runs,
						// which is after any permission it needs (such as a managed
						// approval), so that permission is answered without running.
						if (request.toolCall.status === ToolCallStatus.PendingConfirmation) {
							if (claimant) {
								startedRequest = request;
								unobservedTimer.clear();
								this._requestToolSearchConfirmation(key, request, backendSession);
							} else if (!unobservedTimer.value) {
								const requestGeneration = generation;
								unobservedTimer.value = disposableTimeout(() => {
									if (requestGeneration === generation && !startedRequest) {
										startedRequest = request;
										this._rejectToolSearchConfirmation(request);
									}
								}, UNOBSERVED_CLIENT_TOOL_GRACE_MS);
							}
						}
						return;
					}
					const execute = (context: IRenderedRequestClaim | undefined) => {
						startedRequest = request;
						unobservedTimer.clear();
						const requestGeneration = generation;
						execution.activeAttempts++;
						void this._executeClientTool(
							request,
							backendSession,
							sessionResource,
							context,
							execution.source.token,
							() => requestGeneration === generation && (invocationStarted || equals(request$.read(undefined), request)),
							() => {
								if (requestGeneration === generation) {
									invocationStarted = true;
									startedClientToolCalls.add(key);
								}
							},
						).finally(() => {
							execution.activeAttempts--;
							const invocation = this._clientToolInvocations.get(key);
							if (execution.activeAttempts === 0 && invocation && IChatToolInvocation.isComplete(invocation)) {
								releaseClientToolExecution(key, execution);
							} else if (execution.activeAttempts === 0 && clientToolExecutions.get(key) !== execution) {
								execution.source.dispose();
							}
						});
					};
					if (claimant) {
						execute(claimant);
					} else if (!this._clientToolRequiresChatContext(request.toolCall, backendSession, sessionResource)) {
						execute(undefined);
					} else if (!unobservedTimer.value) {
						const requestGeneration = generation;
						unobservedTimer.value = disposableTimeout(() => {
							if (requestGeneration === generation && !startedRequest) {
								startedRequest = request;
								startedClientToolCalls.add(key);
								this._denyClientTool(request);
							}
						}, UNOBSERVED_CLIENT_TOOL_GRACE_MS);
					}
				}));
			}
		}));
	}

	/**
	 * Asks the user to approve a tool search the host has not run yet. Its
	 * candidates arrive only after approval, when the host's ready action makes
	 * the watcher run the search. The turn observer reports the answer through
	 * the shared invocation's confirmation gate, and settles the prompt when the
	 * call is approved or cancelled elsewhere.
	 */
	private _requestToolSearchConfirmation(key: string, request: ClientToolExecutionRequest, backendSession: URI): void {
		const invocation = this._clientToolInvocations.get(key);
		if (!invocation) {
			this._rejectToolSearchConfirmation(request);
			return;
		}
		invocation.requestConfirmation(toolCallStateToPreparedInvocation(request.toolCall, backendSession, this._config.connectionAuthority, undefined, undefined, this._config.connection.resourceUris));
		if (invocation.state.get().type !== IChatToolInvocation.StateKind.WaitingForConfirmation) {
			this._rejectToolSearchConfirmation(request);
			return;
		}
		this._signalToolConfirmation();
	}

	/**
	 * Rejects a tool search permission that cannot be shown to the user. The
	 * call cannot be completed instead: a managed approval stays pending until
	 * it is answered.
	 */
	private _rejectToolSearchConfirmation(request: ClientToolExecutionRequest): void {
		const toolCall = request.toolCall;
		this._logService.warn(`[AgentHost] Rejecting tool search permission (callId=${toolCall.toolCallId}): no chat can show its confirmation`);
		this._resolveToolCall(request.chat.toString(), request.turnId, toolCall.toolCallId, {
			type: ActionType.ChatToolCallConfirmed,
			turnId: request.turnId,
			toolCallId: toolCall.toolCallId,
			approved: false,
			reason: ToolCallCancellationReason.Denied,
			_meta: toAgentPermissionResponseMeta({ decisionSource: 'unattended_fallback' }),
		});
	}

	private _isOwnedClientToolRequest(request: ObservedSessionInputRequest): request is ClientToolExecutionRequest {
		return request.kind === SessionInputRequestKind.ToolClientExecution && request.clientId === this._config.connection.clientId;
	}

	/**
	 * Releases this resource's reference to the shared per-backend-session
	 * {@link _watchForSessionInputNeeded} watcher, disposing it only once the
	 * last sibling resource has let go.
	 */
	private _releaseSessionInputNeeded(sessionResource: URI): void {
		const backendSession = this._inputNeededWatcherBackends.get(sessionResource);
		this._inputNeededWatcherBackends.delete(sessionResource);
		if (!backendSession) {
			return;
		}
		const sessionKey = backendSession.toString();
		const entry = this._inputNeededWatchers.get(sessionKey);
		if (!entry) {
			return;
		}
		entry.refs.delete(sessionResource.toString());
		if (entry.refs.size === 0) {
			this._inputNeededWatchers.delete(sessionKey);
			entry.store.dispose();
		}
	}

	/**
	 * Holds the shared state for a tool call while an `inputNeeded` request
	 * references it. Once the host stops asking — the request disappears, or the
	 * watcher is disposed — the outcome is settled, so the dispatch-funnel entry
	 * and the shared invocation are dropped and a later call with the same ids
	 * is never mistaken for this one.
	 */
	private _retainToolCall(key: string): IDisposable {
		this._clientToolRetainCounts.set(key, (this._clientToolRetainCounts.get(key) ?? 0) + 1);
		return toDisposable(() => {
			const remaining = (this._clientToolRetainCounts.get(key) ?? 1) - 1;
			if (remaining > 0) {
				this._clientToolRetainCounts.set(key, remaining);
				return;
			}
			this._clientToolRetainCounts.delete(key);
			this._forgetResolvedToolCall(key);
			this._clientToolInvocations.delete(key);
		});
	}

	/**
	 * Returns the shared {@link ChatToolInvocation} for a client tool call,
	 * creating it on first use via {@link ILanguageModelToolsService.beginToolCall}.
	 * `sessionResource` is deliberately omitted so `beginToolCall` does not
	 * append progress into a chat model (which throws once the owning request
	 * is complete); it still registers the invocation, so a later `invokeTool`
	 * with a matching `chatStreamToolCallId` attaches to this same object. The
	 * observer that renders the call and the watcher that executes it therefore
	 * act on one invocation.
	 */
	private _ensureClientToolInvocation(chatURI: string, turnId: string, toolCallId: string, toolId: string, toolSessionResource: URI, subagentInvocationId: string | undefined): ChatToolInvocation | undefined {
		const key = this._toolCallKey(chatURI, turnId, toolCallId);
		const existing = this._clientToolInvocations.get(key);
		if (existing) {
			return existing;
		}
		const invocation = this._toolsService.beginToolCall({
			toolCallId,
			toolId,
			toolSessionResource,
			subagentInvocationId,
			sessionResource: undefined,
			force: true,
		}) as ChatToolInvocation | undefined;
		if (invocation) {
			this._clientToolInvocations.set(key, invocation);
		}
		return invocation;
	}

	private _getClientToolOwner(backendSession: URI, sessionResource: URI): { sessionResource: URI; toolSessionResource: URI } {
		const references = this._inputNeededWatchers.get(backendSession.toString())?.refs;
		const owner = references
			? [...references].map(resource => URI.parse(resource)).find(resource => this._activeClientEntries.has(resource)) ?? sessionResource
			: sessionResource;
		return { sessionResource: owner, toolSessionResource: this._mcpAppToolsService.getToolSessionResource(owner) };
	}

	/** Resolves a client tool without considering MCP tools, which the host executes separately. */
	private _resolveClientTool(toolName: string, backendSession: URI, sessionResource: URI): IToolData | undefined {
		const owner = this._getClientToolOwner(backendSession, sessionResource);
		const appTool = this._mcpAppToolsService.getTool(owner.toolSessionResource, toolName);
		if (appTool && !this._activeClientEntries.get(owner.sessionResource)?.hasBaseOrSessionTool(toolName)) {
			return appTool;
		}
		const isCopilotSession = isCopilotAgentHostSessionType(this._config.sessionType);
		if (isCopilotSession && toolName === SEMANTIC_SEARCH_TOOL_NAME) {
			const tool = this._toolsService.getTool(CLIENT_SEMANTIC_SEARCH_TOOL_ID);
			if (tool) {
				return tool;
			}
		}
		const clientToolName = toolName === RUNTIME_TOOL_SEARCH_TOOL_NAME ? CLIENT_TOOL_SEARCH_REFERENCE_NAME : toolName;
		for (const tool of this._toolsService.getAllToolsIncludingDisabled()) {
			if (tool.source.type !== 'mcp' && tool.toolReferenceName === clientToolName) {
				return tool;
			}
		}
		return appTool;
	}

	/** Unclaimed tools that need chat context or might show a confirmation must wait for an observer. */
	private _clientToolRequiresChatContext(toolCall: ToolCallState, backendSession: URI, sessionResource: URI): boolean {
		const tool = this._resolveClientTool(toolCall.toolName, backendSession, sessionResource);
		return tool?.requiresChatContext === true || tool?.canRequestPreApproval === true;
	}

	/**
	 * The one place a client tool is actually invoked. Ensures the shared
	 * invocation exists, parses the protocol input (preserving the tool-search
	 * candidate handling), invokes the tool, and dispatches the protocol
	 * completion. `context` is set when a turn observer is
	 * rendering the call: a live chat request then exists, so confirmation
	 * renders in the tool part, any pre-approval is honored, and side effects
	 * attribute to that observer's chat. Without it the tool runs headlessly,
	 * independent of whether the owning turn is live.
	 */
	private async _executeClientTool(request: ClientToolExecutionRequest, backendSession: URI, sessionResource: URI, context: IRenderedRequestClaim | undefined, token: CancellationToken, isCurrent: () => boolean, markInvocationStarted: () => void): Promise<void> {
		const chatURI = request.chat.toString();
		const toolCall = request.toolCall;
		const toolName = toolCall.toolName;
		const isToolSearch = toolName === RUNTIME_TOOL_SEARCH_TOOL_NAME;
		const toolData = this._resolveClientTool(toolName, backendSession, sessionResource);
		const { toolSessionResource } = this._getClientToolOwner(backendSession, sessionResource);

		// A tool-search completion (success or failure) must drop the transient
		// candidate corpus from `_meta` while preserving any other metadata.
		const completionMeta = isToolSearch ? { _meta: metaWithoutToolSearchCandidates(toolCall) } : {};

		const invocation = toolData
			? this._ensureClientToolInvocation(chatURI, request.turnId, toolCall.toolCallId, toolData.id, toolSessionResource, undefined)
			: undefined;
		const fail = (message: string, code: string) => {
			const pastTenseMessage = localize('agentHost.clientTool.pastTense', "Couldn't run {0}", toolCall.displayName);
			const result: IToolResult = {
				content: [],
				toolResultError: message,
				toolResultMessage: pastTenseMessage,
			};
			void invocation?.didExecuteTool(result);
			this._resolveToolCall(chatURI, request.turnId, toolCall.toolCallId, {
				type: ActionType.ChatToolCallComplete,
				turnId: request.turnId,
				toolCallId: toolCall.toolCallId,
				result: {
					success: false,
					pastTenseMessage,
					error: { message, code },
				},
				...completionMeta,
			});
		};

		if (!toolData) {
			fail(localize('agentHost.clientTool.unknown', "Tool \"{0}\" is not available on this client.", toolName), 'toolUnavailable');
			return;
		}

		if (!invocation) {
			fail(localize('agentHost.clientTool.beginFailed', "Could not create invocation for client tool \"{0}\".", toolName), 'invocationFailed');
			return;
		}

		// eslint-disable-next-line local/code-no-in-operator
		const toolInput = 'toolInput' in toolCall ? toolCall.toolInput : undefined;
		let rawInput: string;
		try {
			rawInput = await resolveToolInput(this._config.connection, toolInput);
		} catch (error) {
			if (!isCurrent() || token.isCancellationRequested || invocation.state.get().type === IChatToolInvocation.StateKind.Cancelled) {
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			this._logService.warn(`[AgentHost] Failed to read client tool input: ${toolName}`, error);
			fail(message, 'inputReadFailed');
			return;
		}
		if (!isCurrent() || token.isCancellationRequested || invocation.state.get().type === IChatToolInvocation.StateKind.Cancelled) {
			return;
		}

		let parameters: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(rawInput);
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				throw new Error('expected JSON object');
			}
			parameters = parsed as Record<string, unknown>;
		} catch {
			fail(localize('agentHost.clientTool.badInput', "Invalid tool input for \"{0}\": expected JSON object parameters.", toolName), 'invalidInput');
			return;
		}

		const toolSearchCandidates = isToolSearch ? readToolCallMeta(toolCall).toolSearchCandidates : undefined;
		if (toolSearchCandidates !== undefined) {
			parameters = { ...parameters, candidateTools: toolSearchCandidates };
		}

		this._logService.info(`[AgentHost] Running client tool: ${toolName} (callId=${toolCall.toolCallId}, withContext=${context !== undefined})`);
		let result: IToolResult | undefined;
		let error: unknown;
		try {
			markInvocationStarted();
			result = await this._toolsService.invokeTool({
				callId: toolCall.toolCallId,
				toolId: toolData.id,
				chatRequestId: context?.chatRequestId,
				toolSessionResource,
				originatingChatResource: getAgentHostSessionResource(sessionResource).with({
					fragment: chatURI === this._getRawSessionState(backendSession.toString())?.defaultChat ? '' : getAgentHostChatId(chatURI),
				}),
				parameters,
				context: context ? {
					sessionResource: context.sessionResource,
					requestId: request.turnId,
					sandboxNetworkRestrictions: readToolCallMeta(toolCall)['vscode.copilotSandboxNetworkRestrictions'],
				} : undefined,
				chatStreamToolCallId: toolCall.toolCallId,
				preApproved: toolCall.status === ToolCallStatus.PendingConfirmation ? undefined : getClientToolPreApproval(toolCall),
			}, async () => 0, token);
		} catch (err) {
			error = err;
		}

		if (!isCurrent() || token.isCancellationRequested || invocation.state.get().type === IChatToolInvocation.StateKind.Cancelled) {
			return;
		}
		if (error !== undefined) {
			if (!isCancellationError(error)) {
				this._logService.warn(`[AgentHost] Client tool failed: ${toolName}`, error);
			}
			result = { content: [], toolResultError: error instanceof Error ? error.message : String(error) };
		}

		this._resolveToolCall(chatURI, request.turnId, toolCall.toolCallId, {
			type: ActionType.ChatToolCallComplete,
			turnId: request.turnId,
			toolCallId: toolCall.toolCallId,
			result: toolResultToProtocol(result ?? { content: [] }, toolName),
			...completionMeta,
		});
	}

	/** Fails a client tool call that needs a live chat but was not claimed within the grace window. */
	private _denyClientTool(request: ClientToolExecutionRequest): void {
		const toolCall = request.toolCall;
		this._logService.warn(`[AgentHost] Denying client tool ${toolCall.toolName} (callId=${toolCall.toolCallId}): it needs a live chat but no observer claimed it within ${UNOBSERVED_CLIENT_TOOL_GRACE_MS}ms`);
		this._resolveToolCall(request.chat.toString(), request.turnId, toolCall.toolCallId, {
			type: ActionType.ChatToolCallComplete,
			turnId: request.turnId,
			toolCallId: toolCall.toolCallId,
			result: {
				success: false,
				pastTenseMessage: localize('agentHost.clientTool.unclaimed', "Couldn't run {0}", toolCall.displayName),
				error: {
					message: localize('agentHost.clientTool.noLiveChat', "{0} cannot run without a live chat request.", toolCall.displayName),
					code: 'clientUnavailable',
				},
			},
		});
		this._clientToolInvocations.delete(this._toolCallKey(request.chat.toString(), request.turnId, toolCall.toolCallId));
	}

	/**
	 * Tracks protocol state changes for a specific server-initiated turn and
	 * pushes `IChatProgress[]` items into the session's `progressObs`.
	 * When the turn finishes, sets `isCompleteObs` to true.
	 */
	private _trackServerTurnProgress(
		backendSession: URI,
		turnId: string,
		chatSession: AgentHostChatSession,
		turnDisposables: DisposableStore,
	): void {
		const cts = new CancellationTokenSource();
		turnDisposables.add(toDisposable(() => cts.dispose(true)));
		turnDisposables.add(this._observeTurn({
			backendSession,
			sessionResource: chatSession.sessionResource,
			chatURI: this._getChatURI(chatSession.sessionResource),
			turnId,
			sink: parts => chatSession.appendProgress(parts),
			cancellationToken: cts.token,
			onTurnEnded: lastTurn => this._completeObservedTurn(backendSession, turnId, chatSession, lastTurn),
		}));
	}

	private _completeObservedTurn(backendSession: URI, turnId: string, chatSession: AgentHostChatSession, lastTurn: Turn | undefined): void {
		const details = lastTurn
			? turnToResponseDetails(lastTurn, this._createTurnModelLookup(chatSession.sessionResource, lastTurn.message.model?.id))
			: undefined;
		const chatURI = this._getChatURI(chatSession.sessionResource);
		const errorDetails = this._getTurnErrorDetails(chatSession.sessionResource, lastTurn, !this._isChatReadOnly(backendSession.toString(), chatURI));
		const metadata = turnToResultMetadata(lastTurn);
		if (details || errorDetails || metadata) {
			void this._applyObservedTurnResult(chatSession, turnId, {
				...(details ? { details } : {}),
				...(errorDetails ? { errorDetails } : {}),
				...(metadata ? { metadata } : {}),
			}).catch(error => this._logService.error('[AgentHost] Failed to apply observed turn result', error));
		}
		this._completeSessionTurn(backendSession, chatSession.sessionResource, turnId, chatSession);
	}

	private async _applyObservedTurnResult(chatSession: AgentHostChatSession, turnId: string, result: IChatAgentResult): Promise<void> {
		const applyResult = (model: IChatModel | undefined): boolean => {
			const response = model?.getRequests().find(request => request.id === turnId)?.response;
			if (!response) {
				return false;
			}
			response.setResult({
				...response.result,
				...result,
				...(result.metadata ? { metadata: { ...response.result?.metadata, ...result.metadata } } : {}),
			});
			return true;
		};
		if (applyResult(this._chatService.getSession(chatSession.sessionResource))) {
			return;
		}

		const store = new DisposableStore();
		this._pendingObservedTurnResults.add(store);
		const dispose = () => this._pendingObservedTurnResults.deleteAndDispose(store);
		store.add(Event.once(chatSession.onWillDispose)(dispose));
		try {
			const model = await this._acquireOrWaitForSession(chatSession.sessionResource, store);
			if (!model || store.isDisposed) {
				return;
			}
			const applyWhenReady = () => {
				if (!store.isDisposed && applyResult(model)) {
					dispose();
				}
			};
			store.add(Event.once(model.onDidDispose)(dispose));
			store.add(model.onDidChange(event => {
				if (event.kind === 'addRequest' && event.request.id === turnId) {
					// History replay can still set the response result immediately after adding its request.
					queueMicrotask(applyWhenReady);
				}
			}));
			applyWhenReady();
		} catch (error) {
			dispose();
			throw error;
		}
	}

	private _completeSessionTurn(backendSession: URI, sessionResource: URI, turnId: string, chatSession = this._activeSessions.get(sessionResource)): void {
		if (!chatSession) {
			return;
		}
		const activeTurnId = this._getSessionState(backendSession.toString(), this._getChatURI(sessionResource))?.activeTurn?.id;
		if (activeTurnId === undefined || activeTurnId === turnId) {
			chatSession.complete();
		}
	}

	/**
	 * Creates the store that observes a turn awaited by {@link _invokeAgent}.
	 * Disposing it resolves the invocation with no turn, so callers must
	 * settle the invocation before disposing the store when the turn ends.
	 *
	 * If this handler is disposed first (e.g. the remote connection was
	 * replaced), the invocation settles without cancelling the turn on the
	 * host. The old connection's state can no longer report the turn's end,
	 * and an unsettled invocation would keep its chat request, and therefore
	 * its ChatModel, in progress indefinitely.
	 */
	private _createTurnObservation(resolve: (turn: Turn | undefined) => void): DisposableStore {
		const store = new DisposableStore();
		store.add(toDisposable(() => resolve(undefined)));
		this._turnObservations.add(store);
		return store;
	}

	/**
	 * Whether an invocation that is still preparing its turn should stop:
	 * either the request was cancelled, or this handler was disposed (e.g. the
	 * remote connection was replaced) and must not create a session or
	 * dispatch the turn on a connection that is going away.
	 */
	private _isInvocationAbandoned(cancellationToken: CancellationToken): boolean {
		return cancellationToken.isCancellationRequested || this._store.isDisposed;
	}

	private _turnStopWatchKey(chatURI: string, turnId: string): string {
		return `${chatURI}\0${turnId}`;
	}

	private _ensureTurnStopWatch(chatURI: string, turnId: string): StopWatch {
		const key = this._turnStopWatchKey(chatURI, turnId);
		let stopWatch = this._turnStopWatches.get(key);
		if (!stopWatch) {
			stopWatch = StopWatch.create(false);
			this._turnStopWatches.set(key, stopWatch);
		}
		return stopWatch;
	}

	private _turnDuration(chatURI: string, turnId: string): number {
		const elapsed = this._turnStopWatches.get(this._turnStopWatchKey(chatURI, turnId))?.elapsed();
		return typeof elapsed === 'number' && Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
	}

	private _clearTurnStopWatch(chatURI: string, turnId: string): void {
		this._turnStopWatches.delete(this._turnStopWatchKey(chatURI, turnId));
	}

	// ---- Turn handling (state-driven) ---------------------------------------

	private async _handleTurn(
		session: URI,
		request: IChatAgentRequest,
		authenticatedHistory: { model: ModelSelection | undefined } | undefined,
		progress: (parts: IChatProgress[]) => void,
		cancellationToken: CancellationToken,
		onFailureStage: (stage: AgentHostInvocationFailureStage) => void,
		onResponseText?: (text: string) => void,
		onResponseReasoning?: (text: string) => void,
	): Promise<Turn | undefined> {
		if (this._isInvocationAbandoned(cancellationToken)) {
			return;
		}

		onFailureStage('prepareTurn');
		// Ensure this profile's sandboxBySource entry exists on the host (recreating it if missing) before the turn runs.
		if (this._config.provider === COPILOT_CLI_AGENT_PROVIDER_ID) {
			try {
				const pendingSync = this._sandboxSource.sync(this._config.connection);
				if (pendingSync && typeof pendingSync !== 'string') {
					await raceCancellationError(pendingSync, cancellationToken);
					if (this._isInvocationAbandoned(cancellationToken)) {
						return;
					}
				}
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				this._logService.error('[AgentHost] Failed to sync profile sandbox settings before turn', error);
			}
		}
		// Synchronous, so the turn dispatched next observes the current script.
		this._shellInitSynchronizer.reconcile(session);
		if (request.acceptedConfirmationData?.some(isResumeTurnConfirmationData)) {
			return this._handleResumedTurn(session, request, progress, cancellationToken);
		}
		// This waits only for local trust checks and ordered optimistic dispatch;
		// working-directory action envelopes are not a turn-start barrier.
		await this._workingDirectorySynchronizer.reconcile(session, cancellationToken);
		if (this._isInvocationAbandoned(cancellationToken)) {
			return;
		}
		const turnId = request.requestId;
		const chatURI = this._getChatURI(request.sessionResource);
		const turnChannel = chatURI;
		const messageAttachments = this._convertVariablesToAttachments(request.variables.variables, request.sessionResource, request.message);
		if (this._isInvocationAbandoned(cancellationToken)) {
			return;
		}

		// Add this connection as an active client for the session before the
		// turn goes out. We only do this on turn start (not on session open)
		// so that opening a session doesn't eagerly register this client while
		// another client is in the middle of a turn.
		await this._ensureActiveClient(request.sessionResource, session, cancellationToken);
		// This handler may have been disposed while the turn was being prepared
		// (e.g. the remote connection was replaced). Don't dispatch it on the old
		// connection, which could never report its end.
		if (this._isInvocationAbandoned(cancellationToken)) {
			return;
		}
		// Model and agent selection now travel on the turn message itself rather
		// than via the removed `session/modelChanged` / `session/agentChanged`
		// actions. The host applies the selection carried by the message before
		// sending the turn to the agent backend.
		let selectedModel = this._createModelSelection(request.userSelectedModelId, request.modelConfiguration);
		const requestedAgentUri = this._toHostAgentUri(request.modeInstructions);
		if (this._configurationService.getValue<boolean>(ChatConfiguration.AgentEnabled) === false) {
			const agent = this._customizationService.getCustomAgents(request.sessionResource).find(agent => URI.parse(agent.uri).toString() === requestedAgentUri);
			if (!agent || readAgentCustomizationMeta(agent)['vscode.chatMode'] !== 'ask') {
				throw new Error(localize('agentHost.askUnavailable', "Agent mode is disabled and this host does not provide the selected read-only Ask agent."));
			}
		}
		// Commit the checkpoint's undo/redo branch before sending against the host's history.
		const chatSubscription = this._ensureChatSubscription(session.toString(), chatURI);
		const retained = await this._getRetainedTurns(request, chatURI, chatSubscription, cancellationToken);
		if (this._isInvocationAbandoned(cancellationToken)) {
			return;
		}
		if (authenticatedHistory) {
			const model = currentTurnModelSelection(chatSubscription.value, retained);
			if (model?.id !== authenticatedHistory.model?.id) {
				throw new Error(localize('agentHost.followUpModelChanged',
					"The chat model changed while preparing this message. Try sending it again."));
			}
			// Truncation rewrites history. The host changes its live model only when a turn selects one.
			if (retained && model && model.id !== currentTurnModelSelection(chatSubscription.value)?.id) {
				selectedModel = model;
			}
		}
		if (retained) {
			const keepTurnId = retained.at(-1)?.id;
			const truncateAction: ChatTruncatedAction = {
				type: ActionType.ChatTruncated,
				...(keepTurnId !== undefined ? { turnId: keepTurnId } : {}),
			};
			this._steeringMessageHandoffs.get(turnChannel)?.clear();
			const store = new DisposableStore();
			const source = store.add(new CancellationTokenSource(cancellationToken));
			store.add(this._lifetime.token.onCancellationRequested(() => source.cancel()));
			try {
				// Optimistic state is not a barrier: the host may still be rewriting persisted history.
				const acknowledgement = await this._config.connection.dispatchConfirmed(
					turnChannel, chatSubscription, truncateAction, source.token,
				);
				if (acknowledgement.rejectionReason) {
					throw new Error(localize('agentHost.truncationRejected', "Chat history could not be restored: {0}", acknowledgement.rejectionReason));
				}
			} finally {
				store.dispose();
			}
			if (this._isInvocationAbandoned(cancellationToken)) {
				return;
			}
		}
		this._clientDispatchedTurnIds.add(turnId);

		// Dispatch session/turnStarted — the server will call sendMessage on
		// the provider as a side effect.
		const metadata = request.isSystemInitiated || readNextActionSuggestion(request.metadata) ? request.metadata
			: withNextActionSuggestion(request.metadata, this._nextActionPrediction?.attributionFor(request.sessionResource, request.requestId));
		const turnAction: ChatTurnStartedAction = {
			type: ActionType.ChatTurnStarted,
			turnId,
			startedAt: new Date().toISOString(),
			message: withMessageHiddenFromTranscript({
				...requestMessage(request.message, messageAttachments, metadata, request.isSystemInitiated, request.agentHostMessageOrigin),
				...(selectedModel ? { model: selectedModel } : {}),
				...(requestedAgentUri ? { agent: { uri: requestedAgentUri } } : {}),
			}, request.hideFromTranscript),
		};
		this._ensureTurnStopWatch(turnChannel, turnId);

		// Wait for the turn to reach a terminal state. The observable graph
		// installed below drives all progress emission via the `progress`
		// sink and resolves the promise from `onTurnEnded`. Cancellation is
		// surfaced through the same path: the observer disposes itself when
		// `cancellationToken` fires, then calls `onTurnEnded(undefined)`.
		const resourceOpens: Promise<void>[] = [];
		let resourceOpenError: Error | undefined;
		const openResponseResource = async ({ resource, preview }: ISlashCommandResource): Promise<void> => {
			if (this._isInvocationAbandoned(cancellationToken)) {
				return;
			}
			const editor = await this._editorService.openEditor({
				resource: this._config.connection.resourceUris.fromAgentHost(resource),
				options: { pinned: true, ...(preview ? { override: 'vscode.markdown.preview.editor' } : {}) },
			});
			if (!editor) {
				throw new Error(localize('agentHost.openSandboxPolicyFailed', "Could not open the sandbox policy in the editor."));
			}
			if (!this._isInvocationAbandoned(cancellationToken)) {
				progress([{ kind: 'markdownContent', content: new MarkdownString(localize('agentHost.openedSandboxPolicy', "Opened the sandbox policy in the editor.")) }]);
			}
		};
		return new Promise<Turn | undefined>((resolve, reject) => {
			const store = this._createTurnObservation(resolve);
			const finish = () => {
				this._turnObservations.deleteAndDispose(store);
				this._clientDispatchedTurnIds.delete(turnId);
				this._completeSessionTurn(session, request.sessionResource, turnId);
			};
			// Listen before dispatch, including while the subscription buffers incoming actions.
			store.add(this._config.connection.onDidAction(envelope => {
				if (envelope.channel !== turnChannel
					|| envelope.action.type !== ActionType.ChatTurnStarted
					|| envelope.action.turnId !== turnId
					|| envelope.origin?.clientId !== this._config.connection.clientId
					|| !envelope.rejectionReason) {
					return;
				}
				reject(new Error(localize('agentHost.turnRejected', "Your message could not be sent: {0}", envelope.rejectionReason)));
				this._clearTurnStopWatch(turnChannel, turnId);
				finish();
			}));
			const cancelSub = store.add(cancellationToken.onCancellationRequested(() => {
				cancelSub.dispose();
				this._logService.info(`[AgentHost] Cancellation requested for ${session.toString()}, dispatching turnCancelled`);
				this._dispatchAction(session, {
					type: ActionType.ChatTurnCancelled,
					turnId,
					duration: this._turnDuration(turnChannel, turnId),
				}, turnChannel);
			}));

			try {
				onFailureStage('dispatchTurn');
				this._config.connection.dispatch(turnChannel, turnAction);
				if (store.isDisposed) {
					return;
				}
				this._ensureSnapshotController(request.sessionResource)
					?.ensureRequestCheckpoint(request.requestId);
				onFailureStage('observeTurn');
				store.add(this._observeTurn({
					backendSession: session,
					sessionResource: request.sessionResource,
					chatURI,
					turnId,
					sink: progress,
					cancellationToken,
					onResponseText,
					onResponseReasoning,
					onOpenResponseResource: request.message.trimStart().startsWith('/')
						? resource => {
							resourceOpens.push(openResponseResource(resource).catch(error => {
								resourceOpenError = error instanceof Error ? error : new Error(String(error));
								this._logService.error('[AgentHost] Failed to open slash command resource', resourceOpenError);
							}));
						}
						: undefined,
					onTurnEnded: async (lastTurn) => {
						try {
							await raceCancellation(Promise.all(resourceOpens), cancellationToken);
							if (resourceOpenError) {
								throw resourceOpenError;
							}
							resolve(lastTurn);
						} catch (error) {
							reject(error);
						} finally {
							finish();
						}
					},
				}));
			} catch (error) {
				reject(error);
				this._clearTurnStopWatch(turnChannel, turnId);
				finish();
			}
		});
	}

	private async _getFollowUpModel(
		request: IChatAgentRequest, chatURI: string, chat: IAgentSubscription<ChatState>, token: CancellationToken,
	): Promise<ModelSelection | undefined> {
		while (!this._isInvocationAbandoned(token)) {
			const retained = await this._getRetainedTurns(request, chatURI, chat, token);
			const model = currentTurnModelSelection(chat.value, retained);
			const cursor = chat.verifiedValue?.turnsNextCursor;
			if (model || retained?.length === 0 || cursor === undefined || !this._config.connection.fetchTurns
				|| this._isInvocationAbandoned(token)) {
				return model;
			}
			// A page of turns without a selection still inherits the model last selected on an earlier page.
			await this._config.connection.fetchTurns(URI.parse(chatURI), cursor);
			if (chat.verifiedValue?.turnsNextCursor === cursor) {
				throw new Error(localize('agentHost.followUpHistoryUnavailable',
					"The chat history could not be loaded. Select a model or reopen the chat and try again."));
			}
		}
		return undefined;
	}

	/** The turns a pending checkpoint keeps, or undefined when the request continues the current history. */
	private async _getRetainedTurns(
		request: IChatAgentRequest, chatURI: string, chat: IAgentSubscription<ChatState>, token: CancellationToken,
	): Promise<readonly Turn[] | undefined> {
		const chatModel = this._chatService.getSession(request.sessionResource);
		const state = chat.verifiedValue;
		if (!chatModel || !state?.turns.length || request.acceptedConfirmationData?.some(isResumeTurnConfirmationData)) {
			return undefined;
		}
		const requests = chatModel.getRequests();
		const requestIndex = requests.findLastIndex(item => item.id === request.requestId);
		if (requestIndex > 0 && requests[requestIndex - 1].id === state.turns.at(-1)?.id) {
			return undefined;
		}
		const previousRequestIds = new Set(requests.slice(0, Math.max(0, requestIndex)).map(item => item.id));
		// Failed, unsent requests have no host turn and must not hide a truncation that still needs committing.
		const seenAtIndex = state.turns.findLastIndex(turn => previousRequestIds.has(turn.id));
		if (seenAtIndex === state.turns.length - 1) {
			return undefined;
		}
		if (seenAtIndex >= 0) {
			return state.turns.slice(0, seenAtIndex + 1);
		}
		const controller = chatModel.editingSession;
		const firstDisabled = controller instanceof AgentHostSnapshotController
			? controller.requestDisablement.get()[0]?.requestId : undefined;
		const boundary = state.turns.findIndex(turn => turn.id === firstDisabled);
		if (boundary > 0 || state.turnsNextCursor === undefined) {
			return state.turns.slice(0, Math.max(0, boundary));
		}
		// No predecessor in a partial view does not mean "erase the whole chat".
		if (boundary !== 0 || !this._config.connection.fetchTurns) {
			throw new Error(localize('agentHost.checkpointHistoryUnavailable', "The checkpoint boundary is not loaded. Load earlier messages before retrying."));
		}
		await this._config.connection.fetchTurns(URI.parse(chatURI), state.turnsNextCursor);
		if (this._isInvocationAbandoned(token)) {
			return undefined;
		}
		const refreshed = chat.verifiedValue;
		const index = refreshed?.turns.findIndex(turn => turn.id === firstDisabled) ?? -1;
		if (!refreshed || index <= 0 || refreshed.turns.length !== index + state.turns.length ||
			!state.turns.every((turn, i) => refreshed.turns[index + i].id === turn.id) ||
			controller?.requestDisablement.get()[0]?.requestId !== firstDisabled) {
			throw new Error(localize('agentHost.checkpointHistoryChanged', "The chat history changed before the checkpoint could be restored. Reopen the chat and try again."));
		}
		return refreshed.turns.slice(0, index);
	}

	private async _handleResumedTurn(
		session: URI,
		request: IChatAgentRequest,
		progress: (parts: IChatProgress[]) => void,
		cancellationToken: CancellationToken,
	): Promise<Turn | undefined> {
		if (this._isInvocationAbandoned(cancellationToken)) {
			return;
		}
		const turnId = request.requestId;
		const chatURI = this._getChatURI(request.sessionResource);
		await this._ensureActiveClient(request.sessionResource, session, cancellationToken);
		if (this._isInvocationAbandoned(cancellationToken)) {
			return;
		}
		const state = this._getSessionState(session.toString(), chatURI);
		const latestTurn = state?.turns.at(-1);
		const activeTurn = state?.activeTurn?.id === turnId ? state.activeTurn : undefined;
		const resumableTurn = latestTurn?.id === turnId && latestTurn.state === TurnState.Error && getErrorResponsePart(latestTurn)?.resumable === true
			? latestTurn
			: undefined;
		const completedResumedTurn = latestTurn?.id === turnId && latestTurn.state !== TurnState.Error
			? latestTurn
			: undefined;
		const turn = activeTurn ?? resumableTurn ?? completedResumedTurn;
		if (!turn) {
			throw new Error(localize('agentHost.resumeTurnUnavailable', "This failed request can no longer be resumed."));
		}
		const shouldDispatchResume = resumableTurn !== undefined;

		this._clientDispatchedTurnIds.add(turnId);

		return new Promise<Turn | undefined>((resolve, reject) => {
			const store = this._createTurnObservation(resolve);
			const chatSubscription = this._ensureChatSubscription(session.toString(), chatURI);
			if (shouldDispatchResume) {
				let acceptedConcurrentResume = false;
				store.add(chatSubscription.onDidApplyAction(envelope => {
					if (envelope.action.type !== ActionType.ChatTurnResume
						|| envelope.action.turnId !== turnId) {
						return;
					}
					if (!envelope.rejectionReason) {
						acceptedConcurrentResume ||= envelope.origin?.clientId !== this._config.connection.clientId;
						return;
					}
					if (envelope.origin?.clientId !== this._config.connection.clientId || acceptedConcurrentResume) {
						return;
					}
					reject(new Error(localize('agentHost.resumeTurnRejected', "This failed request could not be resumed: {0}", envelope.rejectionReason)));
					this._turnObservations.deleteAndDispose(store);
					this._clientDispatchedTurnIds.delete(turnId);
				}));
			}
			const cancelSub = store.add(cancellationToken.onCancellationRequested(() => {
				cancelSub.dispose();
				this._dispatchAction(session, {
					type: ActionType.ChatTurnCancelled,
					turnId,
					duration: 0,
				}, chatURI);
			}));
			store.add(this._observeTurn({
				backendSession: session,
				sessionResource: request.sessionResource,
				chatURI,
				turnId,
				sink: progress,
				cancellationToken,
				requireActiveTurn: shouldDispatchResume,
				onTurnEnded: lastTurn => {
					resolve(lastTurn);
					this._turnObservations.deleteAndDispose(store);
					this._clientDispatchedTurnIds.delete(turnId);
					this._completeSessionTurn(session, request.sessionResource, turnId);
				},
			}));
			if (shouldDispatchResume) {
				this._config.connection.dispatch(chatURI, {
					type: ActionType.ChatTurnResume,
					turnId,
				});
			}
		});
	}

	// ---- Tool confirmation --------------------------------------------------

	/**
	 * Awaits user confirmation on a PendingConfirmation tool call invocation
	 * and dispatches `ChatToolCallConfirmed` back to the server.
	 */
	private _awaitToolConfirmation(
		invocation: ChatToolInvocation,
		toolCallId: string,
		session: URI,
		turnId: string,
		cancellationToken: CancellationToken,
		getPendingCall: () => ToolCallPendingConfirmationState | undefined,
		chatURI?: string,
	): void {
		IChatToolInvocation.awaitConfirmation(invocation, cancellationToken).then(async reason => {
			// When the user picked a custom button, resolve the matching
			// protocol option so we can forward `selectedOptionId` and
			// derive approve/deny from the option's kind.
			let selectedOption: ConfirmationOption | undefined;
			const pendingCall = getPendingCall();
			if (!pendingCall) {
				this._logService.trace(`[AgentHost] Ignoring confirmation for an unobserved or settled tool: ${toolCallId}`);
				return;
			}
			const protocolOptions = pendingCall?.options;
			if (reason.type === ToolConfirmKind.UserAction && reason.selectedButton && protocolOptions) {
				selectedOption = protocolOptions.find(o => o.id === reason.selectedButton);
			}

			const approved = selectedOption
				? selectedOption.kind === ConfirmationOptionKind.Approve
				: reason.type !== ToolConfirmKind.Denied && reason.type !== ToolConfirmKind.Skipped;
			let sandboxPathGrantSaved: true | undefined;

			if (approved && selectedOption?.id === SAVE_SANDBOX_PATH && pendingCall && reason.type === ToolConfirmKind.UserAction) {
				const isCurrent = () => !cancellationToken.isCancellationRequested && !IChatToolInvocation.isComplete(invocation) && getPendingCall() === pendingCall;
				try {
					const grant = readToolCallMeta(pendingCall)['vscode.sandboxPathGrant'];
					if (!grant) {
						throw new Error(localize('agentHost.sandboxGrant.missing', "This permission request does not contain a valid sandbox path grant."));
					}
					await saveSandboxPathGrant(this._configurationService, grant, isCurrent);
				} catch (error) {
					this._logService.error('Failed to save sandbox path grant', error);
					this._notificationService.error(localize('agentHost.sandboxGrant.saveFailed', "Could not save the path to sandbox settings. {0}", error instanceof Error ? error.message : String(error)));
					if (isCurrent()) {
						invocation.requestConfirmation(toolCallStateToPreparedInvocation(pendingCall, session, this._config.connectionAuthority, undefined, undefined, this._config.connection.resourceUris));
						this._awaitToolConfirmation(invocation, toolCallId, session, turnId, cancellationToken, getPendingCall, chatURI);
					}
					return;
				}
				if (!isCurrent()) {
					return;
				}
				sandboxPathGrantSaved = true;
			}

			const decisionSource = confirmedReasonToDecisionSource(reason, cancellationToken);
			const userFeedback = takeConfirmationFeedback(invocation, pendingCall, decisionSource);
			const responseMeta = toAgentPermissionResponseMeta({ decisionSource, sandboxPathGrantSaved, userFeedback });
			this._logService.info(`[AgentHost] Tool confirmation: toolCallId=${toolCallId}, approved=${approved}, selectedOptionId=${selectedOption?.id}`);
			const target = this._requireChatURI(chatURI, ActionType.ChatToolCallConfirmed);
			this._resolveToolCall(target, turnId, toolCallId, approved
				? {
					type: ActionType.ChatToolCallConfirmed,
					turnId,
					toolCallId,
					approved: true,
					confirmed: confirmedReasonToProtocol(reason),
					_meta: responseMeta,
					...(selectedOption ? { selectedOptionId: selectedOption.id } : {}),
				}
				: {
					type: ActionType.ChatToolCallConfirmed,
					turnId,
					toolCallId,
					approved: false,
					reason: ToolCallCancellationReason.Denied,
					_meta: responseMeta,
					...(selectedOption ? { selectedOptionId: selectedOption.id } : {}),
				});

			// The host records its own grant; the local host's grants are also mirrored into VS Code's approval settings.
			const permissionGrant = approved && selectedOption && this._config.mirrorsPermissionGrants ? parsePermissionGrantOptionId(selectedOption.id) : undefined;
			if (permissionGrant?.scope === PermissionGrantScope.Host) {
				mirrorAgentHostGrants(this._configurationService, permissionGrant.rules).catch(error => {
					this._logService.error('[AgentHost] Failed to mirror permission grant into settings', error);
				});
			}
		}).catch(err => {
			this._logService.warn(`[AgentHost] Tool confirmation failed for toolCallId=${toolCallId}`, err);
		});
	}

	private _signalToolConfirmation(): void {
		this._accessibilitySignalService.playSignal(AccessibilitySignal.chatUserActionRequired, {
			allowManyInParallel: true,
			userGesture: true,
		});
	}

	// ---- Per-turn observable graph ------------------------------------------

	/**
	 * Installs the always-on observable graph that translates session state
	 * into `IChatProgress[]` for a specific turn. The same graph is used for:
	 *   - live turns started by the user via {@link _handleTurn},
	 *   - reconnect to an in-flight turn from {@link provideChatSessionContent},
	 *   - server-initiated turns detected by {@link _watchForServerInitiatedTurns}.
	 *
	 * Differences are captured in {@link IObserveTurnOptions.sink} (where
	 * progress is delivered) and {@link IObserveTurnOptions.snapshotToolCalls} /
	 * {@link IObserveTurnOptions.seedEmittedLengths} (snapshot continuity for
	 * the reconnect case).
	 *
	 * The returned disposable owns turn progress; subagent observations are
	 * retained by the chat session or their root subagent.
	 */
	private _observeTurn(options: IObserveTurnOptions): IDisposable {
		const store = new DisposableStore();
		const chatSession = this._activeSessions.get(options.sessionResource);
		const subagentStore = options.subagentStore?.add(new DisposableStore())
			?? chatSession?.createSubagentTurnStore(options.turnId)
			?? store.add(new DisposableStore());
		let observingTurn = true;
		store.add(toDisposable(() => observingTurn = false));
		const publisher = subagentStore.add(new AgentHostSubagentProgress(parts => {
			if (observingTurn || options.subAgentInvocationId !== undefined) {
				options.sink(parts);
			} else {
				this._appendSubagentProgress(options.sessionResource, options.turnId, parts);
			}
		}));
		const opts: IObserveTurnOptions = { ...options, sink: parts => publisher.publish(parts) };
		for (const part of opts.snapshotToolCalls?.values() ?? []) {
			if (isUnstartedSubagent(part)) {
				publisher.publish([part]);
			}
		}
		const sessionKey = opts.backendSession.toString();
		this._ensureTurnStopWatch(opts.chatURI, opts.turnId);
		// `_ensureSessionSubscription` returns a process-shared, non-refcounted
		// subscription owned by the chat session lifecycle. Do NOT release it
		// from here — other callers (the server-turn watcher, reconnect, the
		// history hydration code) share the same instance and would lose
		// their state if we tore it down.
		const sub = this._ensureSessionSubscription(sessionKey);
		const chatURI = opts.chatURI;
		const chatSub = this._ensureChatSubscription(sessionKey, chatURI);

		const sessionState$ = observableFromSubscription(this, sub);
		const chatState$ = observableFromSubscription(this, chatSub);
		// Merge the session with this resource's chat so conversation contents
		// are observable from one place.
		const mergedState$ = derived(reader => {
			const session = sessionState$.read(reader);
			if (!session) {
				return undefined;
			}
			return mergeSessionWithDefaultChat(session, chatState$.read(reader));
		});
		const turn$ = derived(reader => {
			const state = mergedState$.read(reader);
			if (!state) {
				return undefined;
			}
			return state.activeTurn?.id === opts.turnId
				? state.activeTurn
				: state.turns.find(t => t.id === opts.turnId);
		});
		const responseParts$ = derived(reader => turn$.read(reader)?.responseParts ?? []);
		const usage$ = derived(reader => turn$.read(reader)?.usage);
		const modelRouterDecision$ = derivedOpts({ equalsFn: equals }, reader => readModelRouterDecision(responseParts$.read(reader)));
		const routerPickSettled$ = derived(reader => isModelRouterPickSettled(mergedState$.read(reader)?.turns ?? [], opts.turnId, modelRouterNameFromModelId(turn$.read(reader)?.message.model?.id)));
		const previousRouted$ = derivedOpts({ equalsFn: equals }, reader => previousModelRouted(mergedState$.read(reader)?.turns ?? [], opts.turnId));
		store.add(autorun(reader => {
			const state = mergedState$.read(reader);
			if (state?.turns.some(turn => turn.id === opts.turnId)) {
				this._clearTurnStopWatch(opts.chatURI, opts.turnId);
			}
		}));
		const mcpAuthRequired$ = derivedOpts({ equalsFn: equals }, reader => {
			return getMcpAuthenticationRequiredServers(opts.sessionResource, opts.backendSession, mergedState$.read(reader));
		});
		const mcpRoutingServers$ = derivedOpts({ equalsFn: equals }, reader => readMcpRoutingServers(mergedState$.read(reader), opts.chatURI.toString()));
		const mcpStarting$ = derivedOpts({ equalsFn: equals }, reader => {
			const state = mergedState$.read(reader);
			const sessionServers = this._customizationService.getMcpServers(opts.sessionResource);
			const backgroundActions = new Map(sessionServers
				.filter(server => server.background !== undefined)
				.map(server => [server.id, server.background]));
			const displayLabels = new Map(sessionServers.map(server => [server.id, getMcpServerDisplayLabel(server)]));
			const servers = state?.customizations?.flatMap(c => c.type === CustomizationType.McpServer
				? [c]
				: c.children?.filter(c => c.type === CustomizationType.McpServer) ?? []) ?? [];
			return servers
				.filter(server => isCustomizationEnabled(server) && server.state.kind === McpServerStatus.Starting)
				.map((server): IChatMcpStartingServer => {
					const id = opts.sessionResource.authority + '/' + server.id;
					return {
						id,
						name: displayLabels.get(id) ?? server.name,
						blocking: server.state.kind === McpServerStatus.Starting && server.state.blocking === true,
						background: backgroundActions.get(id),
					};
				});
		});

		// Subagent observation context: dedups subagent tool calls so each is
		// observed once.
		const subagentContext = this._createSubagentContext(sessionState$, subagentStore, opts.subagentSnapshots);
		store.add(toDisposable(() => {
			if (subagentContext.toolCalls.size === 0) {
				if (options.subagentStore) {
					options.subagentStore.delete(subagentStore);
				} else {
					chatSession?.releaseSubagentTurnStore(options.turnId, subagentStore);
				}
			}
		}));

		// Per response part. Markdown / reasoning / tool calls each get a
		// dedicated setup keyed by their stable id. Per-key closures replace
		// the `Map<string, ChatToolInvocation>` and `Map<string, number>
		// lastEmittedLengths` bookkeeping that used to live on every call
		// site of `_processSessionState`.
		store.add(autorunPerKeyedItem(
			responseParts$,
			rp => rp.kind === ResponsePartKind.ToolCall
				? `tc:${rp.toolCall.toolCallId}`
				: rp.kind === ResponsePartKind.Markdown
					? `md:${rp.id}`
					: rp.kind === ResponsePartKind.Reasoning
						? `rs:${rp.id}`
						: rp.kind === ResponsePartKind.InputRequest
							? this._config.supportsComputerUseSetup && readComputerUseSetupCard(rp.request)
								// The setup card follows the host's setup status, so the request's in-place updates keep it.
								? `ir:${rp.request.id}`
								: inputRequestResponsePartKey(rp)
							: `other:${responseParts$.get().indexOf(rp)}`,
			(_key, part$, partStore) => {
				const initial = part$.get();
				switch (initial.kind) {
					case ResponsePartKind.Markdown:
						// Subagent observers don't forward markdown into the
						// parent's progress — it belongs to the subagent's own
						// session view.
						if (opts.subAgentInvocationId !== undefined) {
							break;
						}
						this._setupMarkdownPart(part$ as IObservable<MarkdownResponsePart>, partStore, opts);
						break;
					case ResponsePartKind.Reasoning:
						if (opts.subAgentInvocationId !== undefined) {
							break;
						}
						this._setupReasoningPart(part$ as IObservable<ReasoningResponsePart>, partStore, opts);
						break;
					case ResponsePartKind.ToolCall:
						this._setupToolCallPart(part$ as IObservable<ToolCallResponsePart>, partStore, opts, subagentContext);
						break;
					case ResponsePartKind.InputRequest:
						if (opts.subAgentInvocationId === undefined) {
							this._setupInputRequestPart(part$ as IObservable<InputRequestResponsePart>, partStore, opts);
						}
						break;
					case ResponsePartKind.SystemNotification:
						// System notifications don't have an id, so we have to identify it by index
						if (responseParts$.get().indexOf(initial) >= (opts.initialResponsePartCount ?? 0) && opts.subAgentInvocationId === undefined) {
							const resource = readSlashCommandResource(initial);
							if (resource && opts.onOpenResponseResource) {
								opts.onOpenResponseResource(resource);
								break;
							}
							const progress = systemNotificationToChatPart(initial.content, this._config.connectionAuthority, initial._meta, this._managedPluginRetryTarget(opts.backendSession, opts.chatURI), this._showHookFailures);
							if (progress) {
								if (progress.kind === 'systemNotification' && progress.presentation === 'workspaceTransition' && progress.accessibilityLabel) {
									status(progress.accessibilityLabel);
								}
								opts.sink([progress]);
							}
						}
						break;
					case ResponsePartKind.Error:
						break;
				}
			},
		));

		// Per-turn adjuncts skipped for subagent observers.
		if (opts.subAgentInvocationId === undefined) {
			let lastUsage: ReturnType<typeof usageInfoToChatUsage>;
			let lastAutoModeResolution: IChatAutoModeResolutionPart | undefined;

			this._setupMcpAuthPrompt(mcpAuthRequired$, mcpRoutingServers$, store, opts);

			// Surface the host's chat activity — e.g. the live "Creating
			// isolated worktree (42%)" progress reported while the session's
			// worktree is being created — instead of the generic working
			// placeholder the widget would otherwise show. Fusion milestones
			// still need a live activity row for the next phase. Real answer
			// or tool content takes over from this progress display, and the
			// row is removed when the activity ends before any content arrives
			// so the generic working placeholder returns.
			let shownActivityProgressId: string | undefined;
			store.add(autorun(reader => {
				const activity = chatState$.read(reader)?.activity;
				const progressId = getAgentHostActivityProgressId(responseParts$.read(reader));
				if (progressId === undefined) {
					return;
				}
				if (!activity) {
					if (shownActivityProgressId === progressId) {
						shownActivityProgressId = undefined;
						opts.sink([{ kind: 'progressMessage', id: progressId, content: new MarkdownString(), remove: true }]);
					}
					return;
				}
				shownActivityProgressId = progressId;
				opts.sink([{
					kind: 'progressMessage',
					id: progressId,
					content: new MarkdownString().appendText(activity),
					shimmer: true,
				}]);
			}));

			store.add(autorun(reader => {
				// The turn's own pick tells us Auto is routing before the host
				// reports what it landed on. Slash commands may complete entirely
				// in the host, so wait for an actual routing result for those.
				const turn = turn$.read(reader);
				const selectedModelId = turn?.message?.model?.id;
				const resolution = this._createTurnModelLookup(opts.sessionResource, selectedModelId, this._hideAutoExplainability.read(reader))
					.toAutoModeResolution?.(usage$.read(reader), lastAutoModeResolution !== undefined && !lastAutoModeResolution.resolved, previousRouted$.read(reader), modelRouterDecision$.read(reader));
				// An unresolved row is skipped for a slash command, and for a model router that already picked for this chat.
				const skipUnresolved = !resolution?.resolved && (turn?.message.text.startsWith('/') || routerPickSettled$.read(reader));
				if (!resolution || skipUnresolved || equals(lastAutoModeResolution, resolution)) {
					return;
				}
				lastAutoModeResolution = resolution;
				opts.sink([resolution]);
			}));

			// Surface a "Starting MCP servers …" progress hint when servers
			// remain in the `Starting` state past a short grace period after a
			// turn begins without any content arriving from the host. The part
			// updates as servers finish and hides once every server has started,
			// content starts being received, or the turn ends — whichever comes
			// first.
			{
				const MCP_STARTING_GRACE_MS = 5000;

				let didAppend = false;
				const hasContent$ = responseParts$.map(r => r.some(part => !isModelRouterDecisionPart(part)));
				const hasServersStarting$ = mcpStarting$.map(s => s.length > 0);
				const serversStartingInput = observableValue('mcpStartingServersInput', constObservable<IChatMcpStartingServer[]>([]));

				store.add(autorun(reader => {
					if (hasContent$.read(reader) || !hasServersStarting$.read(reader)) {
						serversStartingInput.set(constObservable([]), undefined);
						return;
					}

					reader.store.add(disposableTimeout(() => {
						serversStartingInput.set(mcpStarting$, undefined);
						if (!didAppend) {
							didAppend = true;
							opts.sink([{
								kind: 'mcpServersStartingSlow',
								sessionResource: opts.sessionResource,
								servers: serversStartingInput.map((o, r) => o.read(r)),
							}]);
						}

					}, MCP_STARTING_GRACE_MS));
				}));

				store.add(toDisposable(() => serversStartingInput.set(constObservable([]), undefined)));
			}

			store.add(autorun(reader => {
				const rawUsage = usage$.read(reader);
				// The parent turn's usage already aggregates the parent agent's
				// calls plus every subagent's calls (the agent host folds
				// subagent usage into the parent turn under scope `''`), so it is
				// emitted as-is — no separate re-aggregation of subagent credits.
				const session = mergedState$.read(reader);
				const contextUsage = session ? readAgentContextUsage(session, rawUsage) : undefined;
				const modelLookup = this._createTurnModelLookup(opts.sessionResource, turn$.read(reader)?.message.model?.id);
				const usage = usageInfoToChatUsage(rawUsage, modelLookup.toModelDisplayName, contextUsage);
				if (!usage) {
					return;
				}
				// Carry through the actual model so the context-usage widget
				// can look up context window metadata when the request-level
				// model (e.g. "auto") doesn't expose one.
				const actualModelId = modelLookup.toActualModelId(rawUsage?.model);
				if (actualModelId) {
					usage.actualModelId = actualModelId;
				}
				if (lastUsage
					&& lastUsage.actualModelId === usage.actualModelId
					&& lastUsage.promptTokens === usage.promptTokens
					&& lastUsage.completionTokens === usage.completionTokens
					&& lastUsage.outputBuffer === usage.outputBuffer
					&& lastUsage.copilotCredits === usage.copilotCredits
					&& lastUsage.sessionCopilotCredits === usage.sessionCopilotCredits
					&& equals(lastUsage.promptTokenDetails, usage.promptTokenDetails)
					// A subagent's call leaves the parent's own token counts unchanged, so
					// without comparing the whole-turn totals its contribution never lands.
					&& equals(lastUsage.modelTotals, usage.modelTotals)
					&& equals(lastUsage.latestModelCall, usage.latestModelCall)
					&& equals(lastUsage.contextUsage, usage.contextUsage)) {
					return;
				}
				lastUsage = usage;
				opts.sink([usage]);
			}));

			// Surface the account quota snapshots the agent host reports on each model-call usage event
			// into the entitlement service, keeping the quota UI current for agent-host sessions (mirrors
			// the extension-host CLI path). `acceptQuotas` replaces top-level state and merges fields
			// within each provided category snapshot.
			let lastQuotaSignature: string | undefined;
			store.add(autorun(reader => {
				const quotaUpdate = usageInfoToQuotas(usage$.read(reader));
				if (!quotaUpdate) {
					return;
				}
				const signature = JSON.stringify(quotaUpdate);
				if (signature === lastQuotaSignature) {
					return;
				}
				lastQuotaSignature = signature;
				this._chatEntitlementService.acceptQuotas({
					...this._chatEntitlementService.quotas,
					...quotaUpdate,
				});
			}));

		}

		// For subagent observers: accumulate copilot credits from child turns
		// into the parent's accumulator so the session cost includes them, and
		// surface the per-subagent total on its tool hover.
		//
		// NOTE: this depends on the agent host reporting usage on the subagent's
		// own child turns. Some hosts (e.g. copilotcli) instead bundle a
		// subagent's model-call cost into the *parent* turn's usage and leave the
		// child turn's usage empty; for those this observer stays inert and the
		// subagent's cost is still reflected in the overall session cost via the
		// parent turn. The wiring lights up automatically for hosts that do
		// report child-turn usage.
		if (opts.subAgentInvocationId !== undefined && opts.subAgentCreditsAccumulator) {
			const accumulator = opts.subAgentCreditsAccumulator;
			let lastCredits = 0;
			store.add(autorun(reader => {
				const rawUsage = usage$.read(reader);
				const credits = usageInfoToChatUsage(rawUsage)?.copilotCredits;
				if (typeof credits === 'number' && credits !== lastCredits) {
					const delta = credits - lastCredits;
					lastCredits = credits;
					if (delta > 0) {
						transaction(tx => {
							accumulator.set(accumulator.read(undefined) + delta, tx);
						});
					}
				}
			}));
		}

		// Show the child's selected model immediately, then refine it with reported routing/usage.
		if (opts.subAgentInvocationId !== undefined && opts.subAgentModelObservable) {
			const modelObservable = opts.subAgentModelObservable;
			store.add(autorun(reader => {
				const selection = turn$.read(reader)?.message.model;
				const model = this._getSubagentModel(opts.sessionResource, selection, usage$.read(reader), reader);
				if (model && !equals(model, modelObservable.read(undefined))) {
					transaction(tx => modelObservable.set(model, tx));
				}
			}));
		}

		// Detect terminal turn state. The turn is over when the active turn
		// id no longer matches our turn id; the completed turn (if present
		// in `turns`) surfaces any error message.
		//
		// `seenActive` guards against firing `finish` on the install pass:
		// `_handleTurn` calls us right after dispatching `ChatTurnStarted`
		// but before the action has been echoed back, so the very first
		// reading of state may not yet contain our turn. We must wait until
		// we've seen our turn become active at least once before treating
		// its absence as a terminal transition.
		let terminated = false;
		let seenActive = false;
		const finish = (lastTurn: Turn | undefined) => {
			if (terminated) {
				return;
			}
			terminated = true;
			// Defer to a microtask so any other autoruns reacting to the
			// same state update (e.g. tool call finalization) finish first.
			// Self-dispose afterwards so callers do not need to track us
			// across the natural-completion path; cancellation paths can
			// still call `dispose()` proactively (idempotent).
			queueMicrotask(() => {
				if (store.isDisposed) {
					return;
				}
				try {
					opts.onTurnEnded?.(lastTurn);
				} finally {
					store.dispose();
				}
			});
		};
		store.add(autorun(reader => {
			if (terminated) {
				return;
			}
			const state = mergedState$.read(reader);
			if (!state) {
				return;
			}
			if (state.activeTurn?.id === opts.turnId) {
				seenActive = true;
				return;
			}
			// Also treat a completed turn we discover in `turns` as
			// "having seen it", so reconnect / server-initiated paths that
			// install us against an already-completed turn still finish.
			const lastTurn = state.turns.find(t => t.id === opts.turnId);
			if (lastTurn && !opts.requireActiveTurn) {
				seenActive = true;
			}
			if (!seenActive) {
				return;
			}
			finish(lastTurn);
		}));

		store.add(opts.cancellationToken.onCancellationRequested(() => {
			// On cancellation the protocol turn has not been finalized yet
			// (the `ChatTurnCancelled` dispatch round-trips asynchronously), so
			// resolve with the current turn rather than `undefined`. This keeps
			// the turn's accumulated `usage` so the response footer still shows
			// the model and the credits consumed before the interruption.
			// Mark it `Cancelled` so error-detail extraction treats it as a
			// non-error terminal turn (an already-finalized turn keeps its own
			// state).
			const current = turn$.get();
			finish(current ? { state: TurnState.Cancelled, ...current } : undefined);
		}));

		return store;
	}

	private _setupMcpAuthPrompt(
		mcpAuthRequired$: IObservable<readonly IAgentHostMcpAuthenticationRequiredServer[]>,
		mcpRoutingServers$: IObservable<readonly string[]>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		let part: IChatMcpAuthenticationRequired & { servers: ISettableObservable<IChatMcpAuthenticationRequiredServer[]> } | undefined;
		let ownedIds = new Set<string>();
		let runId = 0;

		store.add(autorun(reader => {
			const pendingAuth = mcpAuthRequired$.read(reader);
			const routingServers = mcpRoutingServers$.read(reader);
			const routingEnabled = this._configurationService.getValue<boolean>(AgentHostMcpToolRoutingEnabledSettingId) === true;
			const deferredServers = new Set(pendingAuth
				.filter(server => routingServers.includes(server.name) || (routingEnabled && server.connectorName !== undefined))
				.map(server => server.id));
			const surfaced = this._getSurfacedMcpAuthServers(opts.sessionResource);
			for (const server of pendingAuth) {
				if (deferredServers.has(server.id)) {
					surfaced.delete(server.id);
					ownedIds.delete(server.id);
					this._mcpAuthNotifications.get(opts.sessionResource)?.deleteAndDispose(server.id);
				}
			}
			const currentRunId = ++runId;
			this._filterAutoGrantedMcpAuthentication(opts.sessionResource, pendingAuth.filter(server => !deferredServers.has(server.id))).then(servers => {
				if (currentRunId !== runId || store.isDisposed) {
					return;
				}
				const surfaced = this._getSurfacedMcpAuthServers(opts.sessionResource);
				const newServers = servers.filter(server => !surfaced.has(server.id));
				if (this._accessibilityService.isScreenReaderOptimized()) {
					for (const server of newServers) {
						surfaced.add(server.id);
						this._showMcpAuthNotification(opts.sessionResource, server);
					}
					return;
				}
				if (!newServers.length && (!part || part.isUsed)) {
					return;
				}
				if (!part || part.isUsed) {
					ownedIds = new Set();
					part = {
						kind: 'mcpAuthenticationRequired',
						sessionResource: opts.sessionResource.toJSON(),
						isUsed: false,
						servers: observableValue('mcpAuthNeededServers', []),
					};
					opts.sink([part]);
				}
				for (const server of newServers) {
					surfaced.add(server.id);
					ownedIds.add(server.id);
				}
				const remainingServers = servers.filter(server => ownedIds.has(server.id));
				if (part.servers.read(undefined).length > 0 && remainingServers.length === 0) {
					part.isUsed = true;
				}
				part.servers.set(remainingServers, undefined);
			});
		}));
	}

	private _showMcpAuthNotification(sessionResource: URI, server: IChatMcpAuthenticationRequiredServer): void {
		let notifications = this._mcpAuthNotifications.get(sessionResource);
		if (!notifications) {
			notifications = new DisposableMap<string, IDisposable>();
			this._mcpAuthNotifications.set(sessionResource, notifications);
		}
		const liveServer = this._customizationService.getMcpServers(sessionResource).find(candidate => candidate.id === server.id);
		const label = liveServer ? getMcpServerDisplayLabel(liveServer) : server.name;
		let authenticating = false;
		const notification = this._notificationService.prompt(
			Severity.Info,
			localize('agentHost.mcpAuthenticationRequired', "The MCP server {0} requires authentication.", label),
			[{
				label: localize('agentHost.mcpAuthenticate', "Authenticate"),
				keepOpen: true,
				run: async () => {
					if (authenticating) {
						return;
					}
					authenticating = true;
					try {
						if (await this._customizationService.authenticateMcpServer(sessionResource, server.id)) {
							notification.close();
						}
					} finally {
						authenticating = false;
					}
				},
			}],
			{ sticky: true },
		);
		notifications.set(server.id, toDisposable(() => notification.close()));
	}

	private _getSurfacedMcpAuthServers(sessionResource: URI): Set<string> {
		let surfaced = this._surfacedMcpAuthServers.get(sessionResource);
		if (!surfaced) {
			surfaced = new Set<string>();
			this._surfacedMcpAuthServers.set(sessionResource, surfaced);
		}
		return surfaced;
	}

	private _reconcileSurfacedMcpAuthServers(): void {
		for (const [sessionResource, notifications] of this._mcpAuthNotifications) {
			const pending = new Set(this._customizationService.getMcpServers(sessionResource)
				.filter(server => server.enabled && (server.status === McpServerStatus.AuthRequired || server.status === McpServerStatus.Starting))
				.map(server => server.id));
			for (const id of notifications.keys()) {
				if (!pending.has(id)) {
					notifications.deleteAndDispose(id);
				}
			}
		}
		for (const [sessionResource, surfaced] of this._surfacedMcpAuthServers) {
			if (surfaced.size === 0) {
				continue;
			}
			const ready = new Set(this._customizationService.getMcpServers(sessionResource)
				.filter(server => server.status === McpServerStatus.Ready)
				.map(server => server.id));
			for (const id of surfaced) {
				if (ready.has(id)) {
					surfaced.delete(id);
				}
			}
		}
	}

	private async _filterAutoGrantedMcpAuthentication(sessionResource: URI, servers: readonly IChatMcpAuthenticationRequiredServer[]): Promise<readonly IChatMcpAuthenticationRequiredServer[]> {
		const remaining: IChatMcpAuthenticationRequiredServer[] = [];
		for (const server of servers) {
			if (!await this._autoAuthenticateMcpServer(sessionResource, server)) {
				remaining.push(server);
			}
		}
		return remaining;
	}

	private async _autoAuthenticateMcpServer(sessionResource: URI, server: IChatMcpAuthenticationRequiredServer): Promise<boolean> {
		if (this._customizationService.getMcpServers(sessionResource).some(candidate => candidate.name === server.name && candidate.connectorName !== undefined)) {
			// Connector-owned servers use the session credential; only an explicit Connector authorization helps.
			return false;
		}
		const key = JSON.stringify([
			extUriBiasedIgnorePathCase.getComparisonKey(sessionResource),
			agentHostMcpServerId(sessionResource.authority, server.name, server.resource),
			[...(server.requiredScopes ?? [])].sort(),
			server.oauthClient?.clientId,
		]);
		const pending = this._pendingMcpAutoAuthentication.get(key);
		if (pending) {
			return pending;
		}
		const operation = this._instantiationService.invokeFunction(autoAuthenticateMcpServer, this._config.connection, sessionResource, server.name, {
			resource: {
				resource: server.resource,
				resource_name: server.name,
				authorization_servers: server.authorizationServers ? [...server.authorizationServers] : undefined,
				scopes_supported: server.supportedScopes ? [...server.supportedScopes] : undefined,
			},
			oauthClient: server.oauthClient,
			requiredScopes: server.requiredScopes ? [...server.requiredScopes] : undefined,
		}, server.target).catch(err => {
			this._logService.error(`[AgentHost] Failed to auto-authenticate MCP server '${server.name}'`, err);
			return false;
		});
		this._pendingMcpAutoAuthentication.set(key, operation);
		try {
			return await operation;
		} finally {
			if (this._pendingMcpAutoAuthentication.get(key) === operation) {
				this._pendingMcpAutoAuthentication.delete(key);
			}
		}
	}

	private _setupMarkdownPart(
		part$: IObservable<MarkdownResponsePart>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		// Seed from the snapshot length so the always-on graph does not
		// re-emit content already covered by `activeTurnToProgress` on
		// reconnect.
		let lastEmitted = opts.seedEmittedLengths?.get(part$.get().id) ?? 0;
		store.add(autorun(reader => {
			const content = part$.read(reader).content;
			if (content.length <= lastEmitted) {
				return;
			}
			const delta = content.substring(lastEmitted);
			lastEmitted = content.length;
			opts.onResponseText?.(delta);
			opts.sink([{ kind: 'markdownContent', content: new MarkdownString(delta) }]);
		}));
	}

	private _setupReasoningPart(
		part$: IObservable<ReasoningResponsePart>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		const partId = part$.get().id;
		let lastEmitted = opts.seedEmittedLengths?.get(partId) ?? 0;
		const initial = lastEmitted > 0 ? reasoningPartToThinking(part$.get()) : undefined;
		let lastStartedAt = initial?.reasoningStartedAt;
		let lastDuration = initial?.reasoningDurationMs;
		store.add(autorun(reader => {
			const part = part$.read(reader);
			const delta = part.content.substring(lastEmitted);
			const progress = reasoningPartToThinking(part, delta);
			if (!part.content || (part.content.length <= lastEmitted
				&& progress.reasoningStartedAt === lastStartedAt && progress.reasoningDurationMs === lastDuration)) {
				return;
			}
			lastEmitted = part.content.length;
			lastStartedAt = progress.reasoningStartedAt;
			lastDuration = progress.reasoningDurationMs;
			opts.onResponseReasoning?.(delta);
			opts.sink([progress]);
		}));
	}

	private _setupToolCallPart(
		part$: IObservable<ToolCallResponsePart>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
		subagentContext: ISubagentContext,
	): void {
		if (isModelRouterDecisionPart(part$.get())) {
			return;
		}
		const initial = part$.get().toolCall;
		// The snapshot renders a settled tool call as a serialized part, which
		// cannot be adopted. A live invocation for it would duplicate the card
		// and land a tool part between the restored markdown prefix and the
		// markdown still streaming into the same response part, splitting the
		// answer at the reconnect boundary.
		const renderedBySnapshot = !!opts.snapshotToolCalls?.has(initial.toolCallId)
			&& !snapshotInvocationToAdopt(opts, initial.toolCallId);
		const hasCatalogChild = subagentContext.chats.get().some(chat => chat.parentChat === opts.chatURI && chat.toolCallId === initial.toolCallId);
		if (renderedBySnapshot && !shouldObserveSubagentChat(initial, hasCatalogChild)) {
			return;
		}
		const contributor = initial.contributor;
		if (contributor?.kind === ToolCallContributorKind.Client && contributor.clientId === this._config.connection.clientId) {
			// Set up before claiming: the claim is what tells the session-level
			// watcher it may execute this call, and it must find the shared
			// invocation already created when it does.
			this._setupClientToolCall(initial, part$, store, opts, subagentContext, renderedBySnapshot);
			store.add(this._markToolCallRendered(opts.chatURI, opts.turnId, initial.toolCallId, { sessionResource: opts.sessionResource, chatRequestId: opts.rootTurnId ?? opts.turnId }));
		} else if (contributor?.kind === ToolCallContributorKind.Client) {
			this._setupOtherClientToolCall(initial, part$, store, opts, subagentContext);
		} else {
			store.add(this._markToolCallRendered(opts.chatURI, opts.turnId, initial.toolCallId, { sessionResource: opts.sessionResource }));
			this._setupServerToolCall(initial, part$, store, opts, subagentContext, renderedBySnapshot);
		}
	}

	private _toolCallKey(chatURI: string, turnId: string, toolCallId: string): string {
		return `${chatURI}\0${turnId}\0${toolCallId}`;
	}

	private _inputRequestKey(chatURI: string, requestId: string): string {
		return `${chatURI}\0${requestId}`;
	}

	/** Claims a request as rendered until the returned disposable is disposed. */
	private _markRendered(key: string, claim: IRenderedRequestClaim): IDisposable {
		this._renderedRequests.set(new Map(this._renderedRequests.get()).set(key, claim), undefined);
		return toDisposable(() => {
			const next = new Map(this._renderedRequests.get());
			next.delete(key);
			this._renderedRequests.set(next, undefined);
		});
	}

	/**
	 * Records that a turn observer is rendering this chat input request, so the
	 * session-level responder leaves its inline elicitation UI in charge.
	 */
	private _markInputRequestRendered(chatURI: string, requestId: string, sessionResource: URI): IDisposable {
		return this._markRendered(this._inputRequestKey(chatURI, requestId), { sessionResource });
	}

	/**
	 * Records that a turn observer is rendering this tool call, so the
	 * session-level responder leaves its inline UI in charge. Releasing the
	 * claim also forgets the funnel entries, which is the only cleanup a tool
	 * call that never reached `inputNeeded` ever gets.
	 */
	private _markToolCallRendered(chatURI: string, turnId: string, toolCallId: string, claim: IRenderedRequestClaim): IDisposable {
		const key = this._toolCallKey(chatURI, turnId, toolCallId);
		const rendered = this._markRendered(key, claim);
		return toDisposable(() => {
			rendered.dispose();
			this._forgetResolvedToolCall(key);
		});
	}

	/**
	 * Single funnel for tool-call outcomes, so an inline invocation and the
	 * session-level responder can both offer the action while the protocol
	 * only ever sees the first answer. Confirming and completing are distinct
	 * outcomes, so each is tracked separately.
	 */
	private _resolveToolCall(chatURI: string, turnId: string, toolCallId: string, action: ClientChatAction): void {
		if (!this._markToolCallResolved(chatURI, turnId, toolCallId, action.type)) {
			this._logService.trace(`[AgentHost] Tool call outcome was already dispatched: ${toolCallId} (${action.type})`);
			return;
		}
		this._dispatchAction(URI.parse(chatURI), action, chatURI);
	}

	/** Records a tool-call outcome so no observer dispatches it again. Returns `false` when it was already recorded. */
	private _markToolCallResolved(chatURI: string, turnId: string, toolCallId: string, actionType: ClientChatAction['type']): boolean {
		const key = `${this._toolCallKey(chatURI, turnId, toolCallId)}\0${actionType}`;
		if (this._resolvedToolCalls.has(key)) {
			return false;
		}
		this._resolvedToolCalls.add(key);
		return true;
	}

	private _forgetResolvedToolCall(toolCallKey: string): void {
		for (const key of this._resolvedToolCalls) {
			if (key.startsWith(`${toolCallKey}\0`)) {
				this._resolvedToolCalls.delete(key);
			}
		}
	}

	private _setupOtherClientToolCall(
		initial: ToolCallState,
		part$: IObservable<ToolCallResponsePart>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
		subagentContext: ISubagentContext,
	): void {
		const toolCallId = initial.toolCallId;
		const adopted = snapshotInvocationToAdopt(opts, toolCallId);
		const invocation = adopted ?? toolCallStateToInvocation(
			initial,
			opts.subAgentInvocationId,
			opts.backendSession,
			this._config.connectionAuthority,
			opts.sessionResource.authority,
			this._otherClientToolInvocationOptions(opts.backendSession, opts.chatURI, opts.turnId),
			this._config.connection.resourceUris,
		);
		if (!adopted) {
			opts.sink([invocation]);
		}

		store.add(this._watchSubagentToolCall(part$, invocation, opts, subagentContext));
		store.add(autorun(reader => {
			const toolCall = part$.read(reader).toolCall;
			if ((toolCall.status === ToolCallStatus.Completed || toolCall.status === ToolCallStatus.Cancelled) && !IChatToolInvocation.isComplete(invocation)) {
				this._finalizeToolInvocation(invocation, toolCall, opts);
			}
		}));

		store.add(toDisposable(() => {
			if (!IChatToolInvocation.isComplete(invocation)) {
				invocation.didExecuteTool(undefined);
			}
		}));
	}

	private _otherClientToolInvocationOptions(backendSession: URI, chatURI: string, turnId: string): IAgentHostToolInvocationOptions {
		return {
			currentClientId: this._config.connection.clientId,
			cancelOtherClientToolCall: toolCall => {
				const reasonMessage = localize('agentHost.otherClientTool.skippedError', "{0} was skipped from another client", toolCall.displayName);
				this._dispatchAction(backendSession, toolCall.status === ToolCallStatus.PendingConfirmation
					? {
						type: ActionType.ChatToolCallConfirmed,
						turnId,
						toolCallId: toolCall.toolCallId,
						approved: false,
						reason: ToolCallCancellationReason.Skipped,
						reasonMessage,
						_meta: toAgentPermissionResponseMeta({ decisionSource: 'human_response' }),
					}
					: {
						type: ActionType.ChatToolCallComplete,
						turnId,
						toolCallId: toolCall.toolCallId,
						result: {
							success: false,
							pastTenseMessage: localize('agentHost.otherClientTool.skipped', "Skipped {0}", toolCall.displayName),
							error: { message: reasonMessage, code: 'cancelled' },
						},
					}, chatURI);
			},
		};
	}

	/**
	 * Per-call setup for a server-driven tool. Adopts a snapshot
	 * {@link ChatToolInvocation} when present (reconnect parity); otherwise
	 * emits a fresh one. Reacts to status transitions for re-confirmation,
	 * terminal revival, finalization, and subagent observation.
	 *
	 * `renderedBySnapshot` marks a settled tool call the reconnect snapshot
	 * already rendered as a serialized part. The invocation is still built so
	 * subagent observation has something to drive, but it is not emitted —
	 * the snapshot's part is the one on screen.
	 */
	private _setupServerToolCall(
		initial: ToolCallState,
		part$: IObservable<ToolCallResponsePart>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
		subagentContext: ISubagentContext,
		renderedBySnapshot = false,
	): void {
		const toolCallId = initial.toolCallId;
		const subAgentInvocationId = opts.subAgentInvocationId;
		const adopted = snapshotInvocationToAdopt(opts, toolCallId);
		const getPendingCall = () => {
			if (store.isDisposed) {
				return undefined;
			}
			const call = part$.get().toolCall;
			return call.status === ToolCallStatus.PendingConfirmation ? call : undefined;
		};
		// Tools that stream their arguments (reliably: terminal/bash commands)
		// are first observed in `Streaming`. Represent them with a native
		// streaming `ChatToolInvocation` and later drive it through
		// `transitionFromStreaming` (see the autorun below), so a single card
		// spans the whole lifecycle instead of a settled placeholder plus a
		// separate confirmation card (#314858).
		let invocation: ChatToolInvocation;
		if (adopted) {
			invocation = adopted;
		} else if (initial.status === ToolCallStatus.Streaming) {
			invocation = toolCallStateToStreamingInvocation(initial, subAgentInvocationId, opts.backendSession, this._config.connectionAuthority, opts.sessionResource.authority);
			if (!renderedBySnapshot) {
				opts.sink([invocation]);
			}
		} else {
			const mcpServerName = initial.status === ToolCallStatus.AuthRequired ? this._toolAuthenticationServerName(initial, opts) : undefined;
			invocation = toolCallStateToInvocation(initial, subAgentInvocationId, opts.backendSession, this._config.connectionAuthority, opts.sessionResource.authority, undefined, this._config.connection.resourceUris, mcpServerName);
			if (!renderedBySnapshot) {
				opts.sink([invocation]);
			}
		}

		// Hook up a tool first observed after it already entered confirmation.
		if (initial.status === ToolCallStatus.PendingConfirmation && !IChatToolInvocation.isComplete(invocation)) {
			this._signalToolConfirmation();
			this._awaitToolConfirmation(invocation, toolCallId, opts.backendSession, opts.turnId, opts.cancellationToken, getPendingCall, opts.chatURI);
		}
		const outputTerminalAttachment: IOutputTerminalAttachment = {
			disposable: new MutableDisposable()
		};
		store.add(toDisposable(() => this._releaseOutputTerminal(outputTerminalAttachment, part$.get().toolCall, opts.sessionResource)));
		store.add(autorun(reader => {
			if (IChatToolInvocation.isComplete(invocation, reader)) {
				return;
			}
			reader.store.add(this._config.connection.onDidAction(envelope => {
				const action = envelope.action;
				if (envelope.rejectionReason || envelope.channel !== opts.chatURI || action.type !== ActionType.ChatToolCallDelta
					|| action.turnId !== opts.turnId || action.toolCallId !== toolCallId || IChatToolInvocation.isComplete(invocation)) {
					return;
				}
				const call = part$.read(undefined).toolCall;
				const chunk = readAgentToolOutputDelta(action, initial, call);
				if (!chunk) {
					return;
				}
				appendToolOutput(invocation, call, chunk);
			}));
		}));

		// Reuse the invocation whenever a tool enters confirmation to avoid duplicate cards.
		let previousStatus: ToolCallStatus | undefined = initial.status;
		let silentAuthenticationAttempted = false;
		store.add(autorun(reader => {
			const tc = part$.read(reader).toolCall;
			const status = tc.status;
			const priorStatus = previousStatus;
			const enteringConfirmation = status === ToolCallStatus.PendingConfirmation
				&& previousStatus !== ToolCallStatus.PendingConfirmation;
			previousStatus = status;

			if (status === ToolCallStatus.Streaming) {
				updateStreamingToolInvocation(invocation, tc, this._config.connectionAuthority);
			} else if (enteringConfirmation) {
				// A re-ask is a fresh obligation, so a previous answer must not
				// suppress this one.
				this._forgetResolvedToolCall(this._toolCallKey(opts.chatURI, opts.turnId, toolCallId));
				if (!IChatToolInvocation.isComplete(invocation)) {
					const prepared = toolCallStateToPreparedInvocation(tc, opts.backendSession, this._config.connectionAuthority, opts.sessionResource.authority, undefined, this._config.connection.resourceUris);
					invocation.requestConfirmation(prepared);
					this._signalToolConfirmation();
					this._awaitToolConfirmation(invocation, toolCallId, opts.backendSession, opts.turnId, opts.cancellationToken, getPendingCall, opts.chatURI);
				}
			} else if (status === ToolCallStatus.PendingConfirmation) {
				// The protocol can refresh a pending tool's command without an
				// intervening status transition. Refresh the whole presentation, not
				// just its message, so voice exposes the command that is
				// actually awaiting approval while preserving the current gate.
				const prepared = toolCallStateToPreparedInvocation(tc, opts.backendSession, this._config.connectionAuthority, opts.sessionResource.authority, undefined, this._config.connection.resourceUris);
				invocation.updatePreparedInvocation(prepared, invocation.parameters);
			} else if (status === ToolCallStatus.AuthRequired) {
				this._ensureLeftStreaming(invocation, tc, opts);
				const onCancelAuthentication = () => {
					this._dispatchAction(opts.backendSession, {
						type: ActionType.ChatToolCallComplete,
						turnId: opts.turnId,
						toolCallId,
						result: {
							success: false,
							pastTenseMessage: localize('agentHost.mcpToolAuthentication.cancelled', "Cancelled tool call"),
							error: { message: localize('agentHost.mcpToolAuthentication.cancelledError', "MCP authentication was cancelled"), code: 'cancelled' },
						},
					}, opts.chatURI);
				};
				const showAuthentication = (toolCall: ToolCallState & { status: ToolCallStatus.AuthRequired }) => invocation.setAuthenticationRequired(toolCallAuthenticationServer(toolCall, opts.sessionResource.authority, opts.backendSession, this._toolAuthenticationServerName(toolCall, opts)), onCancelAuthentication);
				if (!silentAuthenticationAttempted) {
					// Try silent authentication once per tool call so an expired token
					// that is renewed automatically does not flash the authentication UI.
					// A later challenge means the silent credential was rejected, so it
					// shows the UI directly instead of retrying silently.
					silentAuthenticationAttempted = true;
					const server = toolCallAuthenticationServer(tc, opts.sessionResource.authority, opts.backendSession);
					const serverName = this._customizationService.getMcpServers(opts.sessionResource).find(candidate => candidate.id === server.id)?.name ?? server.name;
					this._autoAuthenticateMcpServer(opts.sessionResource, { ...server, name: serverName }).then(() => {
						const current = part$.read(undefined).toolCall;
						if (store.isDisposed || current.status !== ToolCallStatus.AuthRequired || IChatToolInvocation.isComplete(invocation)) {
							return;
						}
						showAuthentication(current);
					});
				} else if (priorStatus !== ToolCallStatus.AuthRequired || invocation.state.read(undefined).type === IChatToolInvocation.StateKind.WaitingForAuthentication) {
					showAuthentication(tc);
				}
			} else if (status === ToolCallStatus.Running || status === ToolCallStatus.PendingResultConfirmation) {
				if (priorStatus === ToolCallStatus.AuthRequired) {
					invocation.setAuthenticationResolved();
				}
				this._ensureLeftStreaming(invocation, tc, opts);
				const invocationMessage = stringOrMarkdownToString(tc.invocationMessage, this._config.connectionAuthority);
				const previousInvocationMessage = typeof invocation.invocationMessage === 'string' ? invocation.invocationMessage : invocation.invocationMessage.value;
				const nextInvocationMessage = typeof invocationMessage === 'string' ? invocationMessage : invocationMessage?.value;
				const invocationMessageChanged = nextInvocationMessage !== undefined && nextInvocationMessage !== previousInvocationMessage;
				if (invocationMessage !== undefined) {
					invocation.invocationMessage = invocationMessage;
				}
				this._reviveTerminalIfNeeded(invocation, tc, opts.backendSession, opts.chatURI, outputTerminalAttachment);
				updateRunningToolSpecificData(invocation, tc, opts.backendSession, this._config.connectionAuthority, this._config.connection.resourceUris);
				if (invocationMessageChanged) {
					invocation.notifyToolSpecificDataChanged();
				}
			}

			if ((status === ToolCallStatus.Completed || status === ToolCallStatus.Cancelled) && !IChatToolInvocation.isComplete(invocation)) {
				// Detach live non-PTY output before completion synchronously rebuilds the terminal subpart.
				if (status === ToolCallStatus.Completed) {
					this._ensureLeftStreaming(invocation, tc, opts);
				}
				this._reviveTerminalIfNeeded(invocation, tc, opts.backendSession, opts.chatURI, outputTerminalAttachment);
				this._finalizeToolInvocation(invocation, tc, opts);
			}
		}));
		store.add(this._watchSubagentToolCall(part$, invocation, opts, subagentContext));

		// If the turn ends with the tool still mid-flight (e.g. external
		// cancellation), settle the invocation so the UI does not get stuck.
		store.add(toDisposable(() => {
			if (!IChatToolInvocation.isComplete(invocation)) {
				invocation.didExecuteTool(undefined);
			}
		}));
		this._refreshToolAuthenticationServerName(invocation, opts.sessionResource);
		// Server names matter only while the tool waits for authentication. Listening for every
		// tool call would keep one listener per call on the shared emitter until the turn ends.
		const waitingForAuthentication = derived(reader => invocation.state.read(reader).type === IChatToolInvocation.StateKind.WaitingForAuthentication);
		store.add(autorun(reader => {
			if (waitingForAuthentication.read(reader)) {
				reader.store.add(this._customizationService.onDidChangeCustomizations(() => this._refreshToolAuthenticationServerName(invocation, opts.sessionResource)));
			}
		}));
	}

	private _refreshToolAuthenticationServerName(invocation: ChatToolInvocation, sessionResource: URI): void {
		const state = invocation.state.get();
		if (state.type !== IChatToolInvocation.StateKind.WaitingForAuthentication) {
			return;
		}
		const server = this._customizationService.getMcpServers(sessionResource).find(candidate => candidate.id === state.server.id);
		if (!server) {
			return;
		}
		const name = getMcpServerDisplayLabel(server);
		if (name !== state.server.name) {
			invocation.setAuthenticationRequired({ ...state.server, name });
		}
	}

	private _toolAuthenticationServerName(tc: ToolCallState & { status: ToolCallStatus.AuthRequired }, opts: IObserveTurnOptions): string | undefined {
		const id = toolCallAuthenticationServer(tc, opts.sessionResource.authority, opts.backendSession).id;
		const server = this._customizationService.getMcpServers(opts.sessionResource).find(candidate => candidate.id === id);
		return server ? getMcpServerDisplayLabel(server) : undefined;
	}

	/** Transitions an invocation from streaming once its AHP tool call is ready. */
	private _ensureLeftStreaming(
		invocation: ChatToolInvocation,
		tc: ToolCallState,
		opts: IObserveTurnOptions,
	): void {
		if (invocation.state.read(undefined).type !== IChatToolInvocation.StateKind.Streaming) {
			return;
		}
		const prepared = toolCallStateToPreparedInvocation(tc, opts.backendSession, this._config.connectionAuthority, opts.sessionResource.authority, undefined, this._config.connection.resourceUris);
		invocation.transitionFromStreaming(prepared, undefined, undefined);
	}

	private _createSubagentContext(sessionState: IObservable<SessionState | undefined>, store: DisposableStore, snapshots: ISubagentContext['snapshots'] = new Map()): ISubagentContext {
		return {
			store,
			toolCalls: new Map(),
			observations: store.add(new DisposableMap()),
			snapshots,
			chats: derivedOpts({ equalsFn: equals }, reader => sessionState.read(reader)?.chats.flatMap(chat =>
				chat.origin?.kind === ChatOriginKind.Tool ? [{ resource: chat.resource, parentChat: chat.origin.chat, toolCallId: chat.origin.toolCallId, title: chat.title, status: chat.status, modifiedAt: chat.modifiedAt }] : []
			) ?? []),
		};
	}

	/** Watch for a late catalog entry during the turn; only known child owners need tracking after it ends. */
	private _watchSubagentToolCall(part$: IObservable<ToolCallResponsePart>, invocation: ChatToolInvocation, opts: IObserveTurnOptions, context: ISubagentContext): IDisposable {
		return autorun(reader => this._trackSubagentToolCall(part$.read(reader).toolCall, invocation, opts, context, reader));
	}

	/** Retains tools in their owning chat's snapshot and keeps launch discovery alive after the parent turn ends. */
	private _trackSubagentToolCall(toolCall: ToolCallState, invocation: ChatToolInvocation, opts: IObserveTurnOptions, context: ISubagentContext, reader?: IReader): void {
		const snapshotTools = context.snapshots.get(opts.chatURI)?.toolCalls;
		if (snapshotTools && !snapshotTools.has(toolCall.toolCallId)) {
			snapshotTools.set(toolCall.toolCallId, invocation);
		}
		let tracked = context.toolCalls.get(toolCall.toolCallId);
		if (tracked) {
			tracked.set({ toolCall, invocation }, undefined);
		} else {
			if (!canOwnSubagentChat(toolCall) && !context.chats.read(reader).some(chat => chat.parentChat === opts.chatURI && chat.toolCallId === toolCall.toolCallId)) {
				return;
			}
			tracked = observableValue(context, { toolCall, invocation });
			context.toolCalls.set(toolCall.toolCallId, tracked);
			const state = tracked;
			context.store.add(autorun(reader => {
				const current = state.read(reader);
				this._tryObserveSubagentToolCall(current.toolCall, current.invocation, reader, opts, context);
			}));
		}
	}

	/** Late child activity updates the original response without reopening the completed parent turn. */
	private _appendSubagentProgress(sessionResource: URI, requestId: string, parts: IChatProgress[]): void {
		const response = this._chatService.getSession(sessionResource)?.getRequests().find(request => request.id === requestId)?.response;
		if (!response) {
			this._logService.trace(`[AgentHost] No response for late subagent progress: ${requestId}`);
			return;
		}
		for (const part of parts) {
			if (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized' || part.kind === 'markdownContent') {
				response.updateContent(part);
			} else {
				this._logService.warn(`[AgentHost] Unexpected late subagent progress: ${part.kind}`);
			}
		}
	}

	private _tryObserveSubagentToolCall(
		toolCall: ToolCallState,
		invocation: ChatToolInvocation,
		reader: IReader | undefined,
		opts: IObserveTurnOptions,
		subagentContext: ISubagentContext,
	): void {
		const toolCallId = toolCall.toolCallId;
		const observation = subagentContext.observations.get(toolCallId);
		const isObserved = !!observation;
		const currentData = invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData : undefined;
		// Host-advertised resources are authoritative when duplicate catalog edges exist.
		const advertisedChatResource = readToolCallMeta(toolCall).subagentChatUri;
		const chats = subagentContext.chats.read(reader);
		const childChats = chats.filter(chat => chat.parentChat === opts.chatURI && chat.toolCallId === toolCallId);
		const childChat = advertisedChatResource === undefined
			? childChats[0]
			: childChats.find(chat => chat.resource === advertisedChatResource);
		if (!canOwnSubagentChat(toolCall) && !childChat) {
			if (observation) {
				this._disposeSubagentObservation(subagentContext, toolCallId, observation.chatResource);
			}
			if (currentData?.isChatAvailable) {
				currentData.isChatAvailable = false;
				invocation.notifyToolSpecificDataChanged();
			}
			return;
		}
		const prepared = toolCallStateToPreparedInvocation(toolCall, opts.backendSession, this._config.connectionAuthority, opts.sessionResource.authority, undefined, this._config.connection.resourceUris);
		const protocolData = prepared.toolSpecificData?.kind === 'subagent'
			? prepared.toolSpecificData
			: childChat ? {
				kind: 'subagent' as const,
				hasStarted: true,
				description: childChat.title,
				chatResource: childChat.resource,
				isChatAvailable: false,
			} : undefined;
		if (!protocolData) {
			return;
		}
		// Only positively identified older hosts get a derived URI; any other host stamps the resource or lists the chat in the catalog.
		const chatResource = advertisedChatResource ?? childChat?.resource ?? protocolData.chatResource ?? currentData?.chatResource;
		const childChatUri = chatResource ?? this._getOlderHostSubagentChatUri(opts.backendSession.toString(), toolCallId);
		const descendants = getSubagentChatDescendants(chats, childChatUri);
		const hasActiveDescendant = chats.some(chat => chat.resource !== childChatUri && descendants.has(chat.resource) && !isSettledSubagentChat(chat.status));
		const isSettled = !!childChat && isSettledSubagentChat(childChat.status);
		const isSettledDeferred = !observation && isSettled && !hasActiveDescendant;
		const isChatAvailable = observation
			? observation.chatResource === childChatUri && observation.isChatAvailable
			: currentData?.isChatAvailable === true || isSettledDeferred;
		const description = protocolData.description ?? currentData?.description;
		const agentName = protocolData.agentName ?? currentData?.agentName;
		const isPhase = protocolData.presentation === 'phase';
		if (!currentData
			|| currentData.chatResource !== chatResource
			|| currentData.isChatAvailable !== isChatAvailable
			|| currentData.description !== description
			|| currentData.agentName !== agentName) {
			invocation.toolSpecificData = {
				...currentData,
				...protocolData,
				hasStarted: currentData?.hasStarted ?? protocolData.hasStarted,
				chatResource,
				isChatAvailable,
				description,
				agentName,
				isActive: isPhase ? protocolData.isActive : currentData?.isActive ?? isObserved,
			};
			invocation.notifyToolSpecificDataChanged();
		}
		if (isSettledDeferred && childChat && invocation.toolSpecificData?.kind === 'subagent'
			&& (invocation.toolSpecificData.hasStarted !== undefined || invocation.toolSpecificData.isActive !== false
				|| invocation.toolSpecificData.isError !== ((childChat.status & SessionStatus.Error) !== 0))) {
			markSettledSubagentOpenable(invocation.toolSpecificData, childChat.status);
			invocation.notifyToolSpecificDataChanged();
		}
		if (isSettledDeferred && childChat && invocation.toolSpecificData?.kind === 'subagent' && !isPhase) {
			this._subagentPresentationChanged.read(reader);
			const presentation = this._subagentPresentation.get(childChat.resource);
			if (presentation?.modifiedAt === childChat.modifiedAt) {
				const data = invocation.toolSpecificData;
				const model = presentation.model && this._getSubagentModel(opts.sessionResource, presentation.model.selection, presentation.model.usage, reader);
				const modelChanged = updateSubagentModel(data, model);
				if (modelChanged || data.startedAt !== presentation.startedAt || data.duration !== presentation.duration || data.credits !== presentation.credits) {
					data.startedAt = presentation.startedAt;
					data.duration = presentation.duration;
					data.credits = presentation.credits;
					invocation.notifyToolSpecificDataChanged();
				}
			}
		}

		// Keep a live observer until the child's terminal action arrives after its catalog status update.
		const hasUnsettledObservation = observation && [...descendants].some(resource =>
			[...this._subagentObservationsByChat.get(resource) ?? []].some(observer => observer.hasActiveTurn.read(reader)));
		// A retained restore snapshot needs one reconciliation, even if it originally had no running tools.
		const needsSnapshotReconciliation = !observation && !!opts.subagentSnapshot && !opts.subagentSnapshot.waitForActivity
			&& childChatUri !== undefined && !subagentContext.snapshots.has(childChatUri);
		const shouldObserve = (!isSettled || hasActiveDescendant || hasUnsettledObservation || needsSnapshotReconciliation)
			&& shouldObserveSubagentChat(toolCall, !!childChat)
			&& (!opts.subagentSnapshot?.waitForActivity || isObserved || hasActiveDescendant || !!(childChat && (childChat.status & SessionStatus.InProgress)));
		if (observation && (observation.chatResource !== childChatUri || !shouldObserve)) {
			this._disposeSubagentObservation(subagentContext, toolCallId, observation.chatResource);
		}
		if (childChatUri === undefined || subagentContext.observations.has(toolCallId)) {
			return;
		}
		if (!shouldObserve) {
			return;
		}

		const subagentData = invocation.toolSpecificData;
		if (subagentData?.kind !== 'subagent') {
			return;
		}
		const observationStore = new SubagentChatObservation(childChatUri);
		subagentContext.observations.set(toolCallId, observationStore);
		observationStore.add(toDisposable(() => this._discardUnsettledSubagentSnapshot(subagentContext.snapshots, childChatUri)));
		if (!isPhase) {
			subagentData.isActive = true;
			invocation.notifyToolSpecificDataChanged();
		}

		const perInvocationCredits = observableValue<number>('subagentInvocationCredits', 0);
		observationStore.add(autorun(reader => {
			const total = perInvocationCredits.read(reader);
			if (total > 0 && invocation.toolSpecificData?.kind === 'subagent' && invocation.toolSpecificData.credits !== total) {
				invocation.toolSpecificData.credits = total;
				invocation.notifyToolSpecificDataChanged();
			}
		}));

		const perInvocationModel = observableValue<ITurnModelInfo | undefined>('subagentInvocationModel', undefined);
		observationStore.add(autorun(reader => {
			const model = perInvocationModel.read(reader);
			if (invocation.toolSpecificData?.kind === 'subagent' && updateSubagentModel(invocation.toolSpecificData, model)) {
				invocation.notifyToolSpecificDataChanged();
			}
		}));

		const rootInvocationId = opts.subAgentInvocationId ?? toolCallId;
		void this._observeSubagentSession(opts.sessionResource, opts.backendSession, toolCallId, childChatUri, rootInvocationId, opts.rootTurnId ?? opts.turnId, invocation, opts.sink, observationStore, subagentContext, perInvocationCredits, perInvocationModel, opts.subagentSnapshot?.toolCalls);
		if (!observationStore.isDisposed) {
			observationStore.hasActiveTurn.read(reader);
		}
	}

	/**
	 * Per-call setup for a client-provided tool. The observer only renders: it
	 * obtains the shared {@link ChatToolInvocation} (created by whichever of
	 * this observer or the session-level watcher arrives first), emits it into
	 * this chat so it renders in the correct group, drives subagent
	 * presentation, and dispatches `ChatToolCallConfirmed` from the
	 * invocation's confirmation gate. It never invokes the tool — the
	 * session-level watcher owns execution.
	 */
	private _setupClientToolCall(
		initial: ToolCallState,
		part$: IObservable<ToolCallResponsePart>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
		subagentContext: ISubagentContext,
		renderedBySnapshot = false,
	): void {
		const toolCallId = initial.toolCallId;
		const toolName = initial.toolName;

		// Reconnect adoption: settle any snapshot invocation so the shared
		// invocation can take over the UI slot rather than leaving the old
		// instance orphaned.
		const adopted = snapshotInvocationToAdopt(opts, toolCallId);
		if (adopted && IChatToolInvocation.isComplete(adopted)) {
			this._setupServerToolCall(initial, part$, store, opts, subagentContext, renderedBySnapshot);
			return;
		}
		if (adopted && !IChatToolInvocation.isComplete(adopted)) {
			adopted.didExecuteTool(undefined);
		}

		const toolData = this._resolveClientTool(toolName, opts.backendSession, opts.sessionResource);
		if (!toolData) {
			this._logService.warn(`[AgentHost] Client tool call for unknown tool: ${toolName}`);
			this._dispatchAction(opts.backendSession, {
				type: ActionType.ChatToolCallComplete,
				turnId: opts.turnId,
				toolCallId,
				result: {
					success: false,
					pastTenseMessage: `Tool "${toolName}" is not available`,
					error: { message: `Tool "${toolName}" is not available on this client` },
				},
			}, opts.chatURI);
			return;
		}

		const { toolSessionResource } = this._getClientToolOwner(opts.backendSession, opts.sessionResource);
		const invocation = this._ensureClientToolInvocation(opts.chatURI, opts.turnId, toolCallId, toolData.id, toolSessionResource, opts.subAgentInvocationId);
		if (!invocation) {
			this._logService.warn(`[AgentHost] Failed to begin client tool invocation: ${toolName}`);
			this._dispatchAction(opts.backendSession, {
				type: ActionType.ChatToolCallComplete,
				turnId: opts.turnId,
				toolCallId,
				result: {
					success: false,
					pastTenseMessage: `Failed to start ${toolName}`,
					error: { message: `Could not create invocation for client tool "${toolName}"` },
				},
			}, opts.chatURI);
			return;
		}

		if (isSubagentTool(initial)) {
			const prepared = toolCallStateToPreparedInvocation(initial, opts.backendSession, this._config.connectionAuthority, opts.sessionResource.authority, undefined, this._config.connection.resourceUris);
			if (prepared.toolSpecificData?.kind === 'subagent') {
				invocation.toolSpecificData = prepared.toolSpecificData;
			}
		}
		// The shared invocation is created with no `sessionResource`, so it
		// does not `appendProgress` into a chat model. Emit it explicitly so it
		// renders in this chat / subagent group (mirrors `_setupServerToolCall`).
		if (!renderedBySnapshot) {
			opts.sink([invocation]);
		}
		store.add(this._watchSubagentToolCall(part$, invocation, opts, subagentContext));

		let confirmationDispatched = false;

		// Drive `ChatToolCallConfirmed` from the invocation's confirmation
		// gate. The watcher's `invokeTool` transitions the shared invocation;
		// this reports the outcome to the protocol. The autorun runs
		// synchronously many times; the guard keeps it idempotent.
		store.add(autorun(reader => {
			const state = invocation.state.read(reader);
			if (confirmationDispatched) {
				return;
			}
			if (state.type === IChatToolInvocation.StateKind.Executing) {
				confirmationDispatched = true;
				const selectedOptionId = state.confirmed.type === ToolConfirmKind.UserAction ? state.confirmed.selectedButton : undefined;
				const approved = state.confirmed.type !== ToolConfirmKind.UserAction
					|| state.confirmed.selectedButtonKind !== ConfirmationOptionKind.Deny;
				const decisionSource = confirmedReasonToDecisionSource(state.confirmed, opts.cancellationToken);
				const responseMeta = toAgentPermissionResponseMeta({ decisionSource, userFeedback: takeConfirmationFeedback(invocation, part$.read(undefined).toolCall, decisionSource) });
				this._resolveToolCall(opts.chatURI, opts.turnId, toolCallId, approved
					? {
						type: ActionType.ChatToolCallConfirmed,
						turnId: opts.turnId,
						toolCallId,
						approved: true,
						confirmed: confirmedReasonToProtocol(state.confirmed),
						_meta: responseMeta,
						...(selectedOptionId ? { selectedOptionId } : {}),
					}
					: {
						type: ActionType.ChatToolCallConfirmed,
						turnId: opts.turnId,
						toolCallId,
						approved: false,
						reason: ToolCallCancellationReason.Denied,
						_meta: responseMeta,
						...(selectedOptionId ? { selectedOptionId } : {}),
					});
			} else if (state.type === IChatToolInvocation.StateKind.Cancelled) {
				// Pre-execution cancellation (a denied confirmation). If the
				// protocol call already reached a terminal state the server
				// drove it, so suppress the dispatch.
				confirmationDispatched = true;
				const toolCall = part$.read(undefined).toolCall;
				if (toolCall.status === ToolCallStatus.Cancelled || toolCall.status === ToolCallStatus.Completed) {
					return;
				}
				const decisionSource = confirmedReasonToDecisionSource({ type: state.reason, source: state.source }, opts.cancellationToken);
				this._resolveToolCall(opts.chatURI, opts.turnId, toolCallId, {
					type: ActionType.ChatToolCallConfirmed,
					turnId: opts.turnId,
					toolCallId,
					approved: false,
					reason: ToolCallCancellationReason.Denied,
					_meta: toAgentPermissionResponseMeta({ decisionSource, userFeedback: takeConfirmationFeedback(invocation, toolCall, decisionSource) }),
				});
			}
		}));

		store.add(autorun(reader => {
			const tc = part$.read(reader).toolCall;
			// A tool search this client asked to approve may be approved by another client first. Settle the
			// prompt with that approval, without answering the permission again from any observer of the call.
			const remoteApproval = tc.toolName === RUNTIME_TOOL_SEARCH_TOOL_NAME ? getClientToolPreApproval(tc) : undefined;
			if (remoteApproval && invocation.state.read(undefined).type === IChatToolInvocation.StateKind.WaitingForConfirmation) {
				confirmationDispatched = true;
				this._markToolCallResolved(opts.chatURI, opts.turnId, toolCallId, ActionType.ChatToolCallConfirmed);
				IChatToolInvocation.confirmWith(invocation, remoteApproval);
			}
			const cancellation = tc.status === ToolCallStatus.Cancelled
				? {
					reason: tc.reason === ToolCallCancellationReason.Skipped ? ToolConfirmKind.Skipped : ToolConfirmKind.Denied,
					reasonMessage: tc.reasonMessage ? stringOrMarkdownToString(tc.reasonMessage, this._config.connectionAuthority) : undefined,
				} as const
				: tc.status === ToolCallStatus.Completed && !tc.success && tc.error?.code === 'cancelled'
					? { reason: ToolConfirmKind.Skipped, reasonMessage: tc.error.message } as const
					: undefined;
			if (cancellation && !invocation.cancelFromStreaming({ type: cancellation.reason }, cancellation.reasonMessage)) {
				IChatToolInvocation.confirmWith(invocation, { type: cancellation.reason });
			}
			if ((tc.status === ToolCallStatus.Cancelled || tc.status === ToolCallStatus.Completed)
				&& !IChatToolInvocation.isComplete(invocation, reader)) {
				this._finalizeToolInvocation(invocation, tc, opts);
			}
		}));
	}

	/**
	 * Shares the answers the user types in a carousel or a plan review's feedback box with the host as drafts, while the host
	 * serves the chat's Next Action Prediction. Returns the ids of the questions whose draft the host holds.
	 */
	private _syncAnswerDrafts(listen: (onText: ((questionId: string, text: string) => void) | undefined) => void, part$: IObservable<InputRequestResponsePart>, store: DisposableStore, opts: IObserveTurnOptions): () => readonly string[] {
		const requestId = part$.get().request.id;
		const sent = new Map<string, string>();
		const pending = new Map<string, string>();
		const scheduler = store.add(new RunOnceScheduler(() => {
			for (const [questionId, text] of pending) {
				if ((sent.get(questionId) ?? '') === text || part$.get().response !== undefined) {
					continue;
				}
				sent.set(questionId, text);
				this._dispatchAction(opts.backendSession, {
					type: ActionType.ChatInputAnswerChanged,
					requestId,
					questionId,
					answer: text ? { state: ChatInputAnswerState.Draft, value: { kind: ChatInputAnswerValueKind.Text, value: text } } : undefined,
				}, opts.chatURI);
			}
			pending.clear();
		}, NEXT_ACTION_PREDICTION_DRAFT_SYNC_DEBOUNCE_MS));
		store.add(this._flushOnRequest(opts.sessionResource, () => scheduler.flush()));
		listen((questionId, text) => {
			if (part$.get().response === undefined && this._nextActionPrediction?.isServed(opts.sessionResource)) {
				pending.set(questionId, text);
				scheduler.schedule();
			}
		});
		store.add(toDisposable(() => listen(undefined)));
		return () => [...sent].filter(([, text]) => !!text).map(([questionId]) => questionId);
	}

	private _setupInputRequestPart(
		part$: IObservable<InputRequestResponsePart>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		const inputReq = part$.get().request;
		// Claim the elicitation so the session-level responder does not cancel
		// it while an observer is rendering it. This covers all render
		// paths below, since each is reached only through this method.
		store.add(this._markInputRequestRendered(opts.chatURI, inputReq.id, opts.sessionResource));
		const planReview = readAgentPlanReview(inputReq);
		if (planReview) {
			this._setupPlanReviewInputRequest(part$, planReview, store, opts);
			return;
		}

		const shellAuthentication = readShellAuthentication(inputReq);
		if (shellAuthentication) {
			this._setupShellAuthenticationInputRequest(part$, shellAuthentication, store, opts);
			return;
		}

		const computerUseSetup = this._config.supportsComputerUseSetup ? readComputerUseSetupCard(inputReq) : undefined;
		if (computerUseSetup) {
			this._setupComputerUseSetupCard(part$, computerUseSetup.setupId, store, opts);
			return;
		}

		const computerUseActivation = readComputerUseActivationCard(inputReq);
		if (computerUseActivation) {
			this._setupComputerUseActivationCard(part$, computerUseActivation, store, opts);
			return;
		}

		if (inputReq.url || isEmptyFormInputRequest(inputReq)) {
			this._setupElicitationInputRequest(part$, store, opts);
			return;
		}

		const carousel = createInputRequestCarousel(inputReq, this._config.connectionAuthority);
		const draftedQuestions = this._syncAnswerDrafts(onText => carousel.onDidChangeAnswerText = onText, part$, store, opts);
		opts.sink([carousel]);

		let completedFromServer = false;
		store.add(autorun(reader => {
			const part = part$.read(reader);
			if (part.response === undefined) {
				return;
			}
			completedFromServer = true;
			const protocolAnswers = part.response === ChatInputResponseKind.Accept
				? part.request.answers
				: undefined;
			const carouselAnswers = convertProtocolAnswers(protocolAnswers);
			const wasUsed = carousel.isUsed;
			carousel.data = carouselAnswers ?? {};
			carousel.isUsed = true;
			carousel.answeredExternally = part.response === ChatInputResponseKind.Accept && !carouselAnswers;
			carousel.autoReply = containsAutomaticReplyAnswer(protocolAnswers);
			carousel.answeredExternally ||= carousel.autoReply;
			carousel.draftAnswers = undefined;
			carousel.draftCurrentIndex = undefined;
			carousel.draftCollapsed = undefined;
			carousel.completion.complete({ answers: carouselAnswers });
			if (!wasUsed) {
				this._chatWidgetService.getWidgetBySessionResource(opts.sessionResource)?.input.clearQuestionCarousel(undefined, inputReq.id);
			}
		}));

		carousel.completion.p.then(result => {
			if (store.isDisposed || completedFromServer) {
				return;
			}
			const completed: ChatInputCompletedAction = result.answers
				// A question with a draft the host holds that the user skipped is skipped, not answered with its draft.
				? { type: ActionType.ChatInputCompleted, requestId: inputReq.id, response: ChatInputResponseKind.Accept, answers: { ...Object.fromEntries(draftedQuestions().map(id => [id, { state: ChatInputAnswerState.Skipped }])), ...convertCarouselAnswers(result.answers, inputReq.questions) } }
				: { type: ActionType.ChatInputCompleted, requestId: inputReq.id, response: ChatInputResponseKind.Cancel };
			// The same completions follow cancellation, disposal, and answers submitted for the person.
			this._config.connection.dispatch(opts.chatURI, carousel.submittedByUser ? withHumanChatInputResponse(completed) : completed);
		});

		if (opts.cancellationToken.isCancellationRequested) {
			carousel.completion.complete({ answers: undefined });
		} else {
			const tokenListener = opts.cancellationToken.onCancellationRequested(() => {
				carousel.completion.complete({ answers: undefined });
			});
			carousel.completion.p.finally(() => tokenListener.dispose());
		}

		store.add(toDisposable(() => {
			if (carousel.isUsed) {
				return;
			}
			carousel.data = {};
			carousel.isUsed = true;
			carousel.draftAnswers = undefined;
			carousel.draftCurrentIndex = undefined;
			carousel.draftCollapsed = undefined;
			carousel.completion.complete({ answers: undefined });
			this._chatWidgetService.getWidgetBySessionResource(opts.sessionResource)?.input.clearQuestionCarousel(undefined, inputReq.id);
		}));
	}

	/** Shows a shell authentication prompt from the request's `_meta` and sends the answer with `vscode/answerShellAuthentication`. */
	private _setupShellAuthenticationInputRequest(
		part$: IObservable<InputRequestResponsePart>,
		prompt: IShellAuthenticationPrompt,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		const requestId = part$.get().request.id;
		const connection = this._config.connection;
		// Relays carry only sealed credentials, and these answers are not sealed.
		const canAnswer = !!connection.answerShellAuthentication
			&& connection.clientConnectionKind !== AgentHostClientConnectionKind.WebPubSub
			&& connection.clientConnectionKind !== AgentHostClientConnectionKind.MissionControl;
		const carousel = createShellAuthenticationCarousel(requestId, prompt, canAnswer);
		opts.sink([carousel]);

		const clearCarousel = () => this._chatWidgetService.getWidgetBySessionResource(opts.sessionResource)?.input.clearQuestionCarousel(undefined, requestId);
		const close = (answeredExternally: boolean) => {
			if (carousel.isUsed) {
				return;
			}
			carousel.data = {};
			carousel.isUsed = true;
			carousel.answeredExternally = answeredExternally;
			carousel.draftAnswers = undefined;
			carousel.draftCurrentIndex = undefined;
			carousel.draftCollapsed = undefined;
			carousel.completion.complete({ answers: undefined });
			clearCarousel();
		};

		// The host completes the request once it has the answer, or when the prompt is cancelled or ends.
		let completedFromServer = false;
		store.add(autorun(reader => {
			const part = part$.read(reader);
			if (part.response !== undefined) {
				completedFromServer = true;
				close(part.response === ChatInputResponseKind.Accept);
			}
		}));

		const cancel = () => this._config.connection.dispatch(opts.chatURI, {
			type: ActionType.ChatInputCompleted,
			requestId,
			response: ChatInputResponseKind.Cancel,
		});
		carousel.completion.p.then(async result => {
			if (store.isDisposed || completedFromServer) {
				return;
			}
			const answer = canAnswer ? getShellAuthenticationAnswer(prompt, result.answers) : undefined;
			if (answer === undefined || !connection.answerShellAuthentication) {
				cancel();
				return;
			}
			try {
				await connection.answerShellAuthentication(URI.parse(opts.chatURI), requestId, answer);
			} catch (error) {
				this._logService.warn(`[AgentHost] Failed to answer shell authentication request ${requestId}: ${error instanceof Error ? error.message : String(error)}`);
				cancel();
			}
		});

		if (opts.cancellationToken.isCancellationRequested) {
			carousel.completion.complete({ answers: undefined });
		} else {
			const tokenListener = opts.cancellationToken.onCancellationRequested(() => carousel.completion.complete({ answers: undefined }));
			carousel.completion.p.finally(() => tokenListener.dispose());
		}
		store.add(toDisposable(() => close(false)));
	}

	private _setupPlanReviewInputRequest(
		part$: IObservable<InputRequestResponsePart>,
		planReview: IAgentPlanReview,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		const inputReq = part$.get().request;
		const review = createInputRequestPlanReview(inputReq, planReview.review, this._config.connection.resourceUris, this._config.connectionAuthority);
		const feedbackQuestionId = isChatInputRequestWithPlanReview(inputReq) ? inputReq.planReview?.answerQuestionId : undefined;
		if (feedbackQuestionId !== undefined) {
			this._syncAnswerDrafts(onText => review.onDidChangeDraftFeedback = onText && (text => onText(feedbackQuestionId, text)), part$, store, opts);
		}
		opts.sink([review]);

		let inputCompleted = false;
		let latestResult: IChatPlanReviewResult | undefined = planReview.fromInputCompletion(ChatInputResponseKind.Accept, inputReq.answers);
		let planReviewCleared = false;
		const clearPlanReview = () => {
			if (planReviewCleared) {
				return;
			}
			planReviewCleared = true;
			this._chatWidgetService.getWidgetBySessionResource(opts.sessionResource)?.input.clearPlanReview(undefined, inputReq.id);
		};

		store.add(autorun(reader => {
			const part = part$.read(reader);
			if (part.response === undefined) {
				return;
			}
			inputCompleted = true;
			latestResult = planReview.fromInputCompletion(part.response, part.request.answers);
			review.data = latestResult;
			review.isUsed = true;
			review.draftFeedback = undefined;
			review.draftCollapsed = undefined;
			void review.completion.complete(latestResult);
			clearPlanReview();
		}));

		review.completion.p.then(result => {
			if (store.isDisposed || inputCompleted) {
				return;
			}
			const completion = result
				? planReview.toInputCompletion(result)
				: { response: ChatInputResponseKind.Cancel };
			const completed: ChatInputCompletedAction = { type: ActionType.ChatInputCompleted, requestId: inputReq.id, ...completion };
			// A dismissal and a voice answer resolve the same promise without the person using the review.
			this._config.connection.dispatch(opts.chatURI, result && review.submittedByUser ? withHumanChatInputResponse(completed) : completed);
		});

		if (opts.cancellationToken.isCancellationRequested) {
			review.dismiss();
		} else {
			const tokenListener = opts.cancellationToken.onCancellationRequested(() => review.dismiss());
			review.completion.p.finally(() => tokenListener.dispose());
		}

		store.add(toDisposable(() => {
			if (!review.isUsed) {
				if (inputCompleted) {
					review.data = latestResult;
					review.isUsed = true;
					review.draftFeedback = undefined;
					review.draftCollapsed = undefined;
					void review.completion.complete(latestResult);
				} else {
					review.dismiss();
				}
			}
			clearPlanReview();
		}));
	}

	/**
	 * Shows a Computer Use setup request as one compact card whose primary button opens the permission setup modal; it
	 * opens only on that click. The host updates the request in place for every step and completes it once the setup is
	 * ready or ends, so the card only dispatches the user's decision to stop.
	 */
	private _setupComputerUseSetupCard(
		part$: IObservable<InputRequestResponsePart>,
		setupId: string,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		const requestId = part$.get().request.id;
		let completed = false;
		const settle = (response: ChatInputResponseKind) => {
			if (completed) {
				return;
			}
			completed = true;
			this._config.connection.dispatch(opts.chatURI, {
				type: ActionType.ChatInputCompleted,
				requestId,
				response,
			});
		};

		const { title, message } = getComputerUseSetupCardText();
		const card = new ChatElicitationRequestPart(
			title,
			new MarkdownString(message),
			'',
			localize('agentHost.computerUseSetup.setUp', "Set Up Computer Use"),
			localize('agentHost.computerUseSetup.cancel', "Cancel"),
			async () => {
				this._computerUseSetupService.open(setupId);
				return ElicitationState.Pending;
			},
			async () => {
				settle(ChatInputResponseKind.Decline);
				return ElicitationState.Rejected;
			},
		);
		card.keepActionsWhilePending = true;
		opts.sink([card]);

		store.add(autorun(reader => {
			const response = part$.read(reader).response;
			if (response !== undefined) {
				completed = true;
				card.state.set(response === ChatInputResponseKind.Accept ? ElicitationState.Accepted : ElicitationState.Rejected, undefined);
			}
		}));

		const reject = () => {
			if (card.state.get() === ElicitationState.Pending) {
				card.state.set(ElicitationState.Rejected, undefined);
			}
		};
		const cancel = () => {
			settle(ChatInputResponseKind.Cancel);
			reject();
		};
		if (opts.cancellationToken.isCancellationRequested) {
			cancel();
		} else {
			store.add(opts.cancellationToken.onCancellationRequested(cancel));
		}
		store.add(toDisposable(reject));
	}

	/**
	 * Shows a request to turn on Computer Use as one compact card in place of its question. Turn On accepts with the
	 * `turnOn` answer and Not Now declines; a completion from any client settles the card, which shows as accepted only
	 * when that completion turned Computer Use on.
	 */
	private _setupComputerUseActivationCard(
		part$: IObservable<InputRequestResponsePart>,
		{ reason }: IComputerUseActivationCard,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		const requestId = part$.get().request.id;
		let completed = false;
		const settle = (response: ChatInputResponseKind, answers?: Record<string, ChatInputAnswer>) => {
			if (completed) {
				return;
			}
			completed = true;
			this._config.connection.dispatch(opts.chatURI, {
				type: ActionType.ChatInputCompleted,
				requestId,
				response,
				...(answers ? { answers } : {}),
			});
		};

		const { title, message } = getComputerUseActivationCardText(reason);
		const card = new ChatElicitationRequestPart(
			title,
			new MarkdownString(message),
			'',
			localize('agentHost.computerUseActivation.turnOn', "Turn On"),
			localize('agentHost.computerUseActivation.notNow', "Not Now"),
			async () => {
				settle(ChatInputResponseKind.Accept, getComputerUseActivationAnswers('turnOn'));
				return ElicitationState.Accepted;
			},
			async () => {
				settle(ChatInputResponseKind.Decline);
				return ElicitationState.Rejected;
			},
		);
		opts.sink([card]);

		store.add(autorun(reader => {
			const part = part$.read(reader);
			if (part.response !== undefined) {
				completed = true;
				card.state.set(isComputerUseActivationAccepted(part.response, part.request.answers) ? ElicitationState.Accepted : ElicitationState.Rejected, undefined);
			}
		}));

		const reject = () => {
			if (card.state.get() === ElicitationState.Pending) {
				card.state.set(ElicitationState.Rejected, undefined);
			}
		};
		const cancel = () => {
			settle(ChatInputResponseKind.Cancel);
			reject();
		};
		if (opts.cancellationToken.isCancellationRequested) {
			cancel();
		} else {
			store.add(opts.cancellationToken.onCancellationRequested(cancel));
		}
		store.add(toDisposable(reject));
	}

	/** Shows a confirmation for an empty elicitation form or a request to open an elicitation URL. */
	private _setupElicitationInputRequest(
		responsePart$: IObservable<InputRequestResponsePart>,
		store: DisposableStore,
		opts: IObserveTurnOptions,
	): void {
		const inputReq = responsePart$.get().request;
		const url = inputReq.url;
		let completionDispatched = false;
		let completedFromServer = false;
		// `byUser` marks the person's own choice of a button; any other settlement stays unattributed.
		const settle = (response: ChatInputResponseKind, byUser = false): ElicitationState => {
			if (completionDispatched || completedFromServer) {
				return part.state.get();
			}
			completionDispatched = true;
			part.state.set(response === ChatInputResponseKind.Accept ? ElicitationState.Accepted : ElicitationState.Rejected, undefined);
			const completed: ChatInputCompletedAction = {
				type: ActionType.ChatInputCompleted,
				requestId: inputReq.id,
				response,
				...(response === ChatInputResponseKind.Accept && !url ? { answers: {} } : {}),
			};
			this._config.connection.dispatch(opts.chatURI, byUser ? withHumanChatInputResponse(completed) : completed);
			return part.state.get();
		};

		const presentation = getElicitationInputRequestPresentation(inputReq, this._config.connectionAuthority);

		const part: ChatElicitationRequestPart = new ChatElicitationRequestPart(
			presentation.title,
			presentation.message,
			'',
			presentation.acceptButtonLabel,
			presentation.rejectButtonLabel,
			async () => {
				if (completionDispatched || completedFromServer || store.isDisposed) {
					return part.state.get();
				}
				if (!url) {
					return settle(ChatInputResponseKind.Accept, true);
				}
				try {
					// A URL that did not open is declined for the person, who chose to open it.
					const opened = await this._openerService.open(url, { allowCommands: false });
					return opened ? settle(ChatInputResponseKind.Accept, true) : settle(ChatInputResponseKind.Decline);
				} catch {
					return settle(ChatInputResponseKind.Decline);
				}
			},
			async () => {
				if (completionDispatched || completedFromServer || store.isDisposed) {
					return part.state.get();
				}
				return settle(ChatInputResponseKind.Decline, true);
			},
		);

		opts.sink([part]);

		store.add(autorun(reader => {
			const response = responsePart$.read(reader).response;
			if (response === undefined) {
				return;
			}
			completedFromServer = true;
			part.state.set(response === ChatInputResponseKind.Accept ? ElicitationState.Accepted : ElicitationState.Rejected, undefined);
			part.hide();
		}));

		if (opts.cancellationToken.isCancellationRequested) {
			settle(ChatInputResponseKind.Cancel);
			part.hide();
		} else {
			const tokenListener = opts.cancellationToken.onCancellationRequested(() => {
				settle(ChatInputResponseKind.Cancel);
				part.hide();
			});
			store.add(toDisposable(() => tokenListener.dispose()));
		}

		// Disposal (turn ended): if the user never resolved the request,
		// dispatch Cancel so the server isn't left hanging.
		store.add(toDisposable(() => {
			settle(ChatInputResponseKind.Cancel);
			part.hide();
		}));
	}

	/**
	 * Releases a tool call's live non-PTY output when its turn observation
	 * ends. A completed call whose command still runs, such as a detached
	 * background shell, keeps the output attached until the chat session
	 * closes. Its inline terminal keeps streaming, and a card rendered after
	 * the command exited still shows the output and exit code.
	 */
	private _releaseOutputTerminal(attachment: IOutputTerminalAttachment, toolCall: ToolCallState, sessionResource: URI): void {
		const live = attachment.disposable.clearAndLeak();
		attachment.disposable.dispose();
		if (!live) {
			return;
		}
		const source = attachment.source;
		if (toolCall.status !== ToolCallStatus.Completed || !source || source.hasExited || this._store.isDisposed || !this._activeSessions.has(sessionResource)) {
			live.dispose();
			return;
		}
		let retained = this._retainedOutputTerminals.get(sessionResource);
		if (!retained) {
			retained = new DisposableStore();
			this._retainedOutputTerminals.set(sessionResource, retained);
		}
		retained.add(live);
	}

	/**
	 * Synchronizes PTY and non-PTY terminal content, including the live-to-retained output handoff, and updates invocation metadata.
	 */
	private _reviveTerminalIfNeeded(
		invocation: ChatToolInvocation,
		tc: ToolCallState,
		backendSession: URI,
		chatURI: string,
		outputTerminalAttachment: IOutputTerminalAttachment,
	): void {
		// content is only present on Running/Completed/PendingResultConfirmation.
		// toolInput is present on all post-streaming states.
		if (tc.status !== ToolCallStatus.Running && tc.status !== ToolCallStatus.Completed && tc.status !== ToolCallStatus.PendingResultConfirmation) {
			return;
		}
		const terminalContent = getTerminalContent(tc.content);
		const terminalUri = terminalContent?.resource;
		const toolInput = getInlineToolInput(tc.toolInput);
		if (!terminalContent || !terminalUri || !toolInput) {
			return;
		}
		this._terminalChatURIs.set(terminalUri, chatURI);
		invocation.presentation = undefined;
		const sessionId = makeAhpTerminalToolSessionId(terminalUri, backendSession);
		const terminalCommandUri = URI.parse(terminalUri);
		const isPty = terminalContent.isPty !== false;
		const terminalInstance = isPty ? this._ensureTerminalInstance(terminalUri, sessionId) : undefined;
		const hasSettledNonPtySnapshot = tc.status === ToolCallStatus.Completed
			&& !isPty
			&& terminalContent.result?.preview !== undefined;
		if (hasSettledNonPtySnapshot) {
			outputTerminalAttachment.disposable.clear();
			outputTerminalAttachment.sessionId = undefined;
			outputTerminalAttachment.source = undefined;
		} else if (!isPty && outputTerminalAttachment.sessionId !== sessionId) {
			outputTerminalAttachment.disposable.value = this._agentHostTerminalService.attachOutputTerminal(this._config.connection, terminalCommandUri, sessionId);
			outputTerminalAttachment.sessionId = sessionId;
			outputTerminalAttachment.source = this._terminalChatService.getOutputSource(sessionId);
		}
		const existing = invocation.toolSpecificData?.kind === 'terminal'
			? invocation.toolSpecificData as IChatTerminalToolInvocationData
			: undefined;
		const identityChanged = !!existing && (
			existing.commandLine.original !== toolInput
			|| existing.terminalToolSessionId !== sessionId
			|| existing.terminalCommandUri?.toString() !== terminalCommandUri.toString()
		);
		if (!existing || identityChanged) {
			invocation.toolSpecificData = {
				...existing,
				kind: 'terminal',
				commandLine: { original: toolInput },
				language: 'shellscript',
				terminalToolSessionId: sessionId,
				terminalCommandUri,
				isPty,
				terminalCommandId: identityChanged ? undefined : existing?.terminalCommandId,
				terminalCommandOutput: identityChanged ? undefined : existing?.terminalCommandOutput,
				terminalCommandState: identityChanged ? undefined : existing?.terminalCommandState,
				terminalTheme: identityChanged ? undefined : existing?.terminalTheme,
			};
			invocation.notifyToolSpecificDataChanged();
		}
		const current = invocation.toolSpecificData?.kind === 'terminal'
			? invocation.toolSpecificData
			: undefined;
		if (!terminalInstance || current?.terminalCommandId) {
			if (terminalInstance) {
				void terminalInstance.catch(error => this._logService.error(`[AgentHost] Failed to revive terminal '${terminalUri}'`, error));
			}
			return;
		}
		void terminalInstance.then(() => {
			const current = invocation.toolSpecificData?.kind === 'terminal'
				? invocation.toolSpecificData
				: undefined;
			if (!current || current.terminalToolSessionId !== sessionId || current.terminalCommandId) {
				return;
			}
			const source = this._terminalChatService.getAhpCommandSource(sessionId);
			const command = source?.executingCommandObject ?? source?.commands[source.commands.length - 1];
			if (command?.id) {
				invocation.toolSpecificData = { ...current, terminalCommandId: command.id };
				invocation.notifyToolSpecificDataChanged();
			}
		}, error => this._logService.error(`[AgentHost] Failed to revive terminal '${terminalUri}'`, error));
	}

	// ---- Subagent child session observation ---------------------------------

	/** The shaped subagent chat URI of a positively identified older VS Code host, otherwise `undefined`. */
	private _getOlderHostSubagentChatUri(session: string, toolCallId: string): string | undefined {
		return getOlderHostSubagentChatUri(session, toolCallId, this._config.connection.initializeResult.get(), this._getRootState());
	}

	/** Restores live inline subagent pills while deferring settled child history until activity resumes. */
	private async _enrichHistoryWithSubagentCalls(
		history: IChatSessionHistoryItem[],
		parentSession: URI,
		sessionResource: URI,
		sessionState: ISessionWithDefaultChat,
		observations: DisposableStore,
	): Promise<void> {
		const parentSessionStr = parentSession.toString();
		const parentChatUri = this._getChatURI(sessionResource);
		const parentToolCalls = new Map<string, ToolCallState>();
		for (const turn of sessionState.turns) {
			for (const responsePart of turn.responseParts) {
				if (responsePart.kind === ResponsePartKind.ToolCall) {
					parentToolCalls.set(responsePart.toolCall.toolCallId, responsePart.toolCall);
				}
			}
		}
		const subagentChats = new Map(sessionState.chats.flatMap(chat =>
			chat.origin?.kind === ChatOriginKind.Tool && chat.origin.chat === parentChatUri ? [[chat.origin.toolCallId, chat] as const] : []
		));
		const subagentInsertions: { item: Extract<IChatSessionHistoryItem, { type: 'response' }>; index: number; toolCallId: string; childChatUri: string | undefined; requestId: string | undefined; waitForActivity: boolean }[] = [];

		let requestId: string | undefined;
		for (const item of history) {
			if (item.type !== 'response') {
				requestId = item.id;
				continue;
			}

			for (let i = 0; i < item.parts.length; i++) {
				const part = item.parts[i];
				if (part.kind !== 'toolInvocationSerialized') {
					continue;
				}
				const subagentChat = subagentChats.get(part.toolCallId);
				const parentToolCall = parentToolCalls.get(part.toolCallId);
				if (subagentChat) {
					const existing = part.toolSpecificData?.kind === 'subagent' ? part.toolSpecificData : undefined;
					const taskDescription = parentToolCall ? readToolCallMeta(parentToolCall).subagentDescription?.trim() : undefined;
					part.toolSpecificData = {
						...existing,
						kind: 'subagent',
						description: taskDescription || subagentChat.title || existing?.description || (typeof part.invocationMessage === 'string' ? part.invocationMessage : part.invocationMessage.value),
						chatResource: subagentChat.resource.toString(),
					};
				}
				if (part.toolSpecificData?.kind === 'subagent' && (subagentChat || !parentToolCall || shouldObserveSubagentChat(parentToolCall))) {
					// Persisted history resources are not trusted: read the recorded chat, never derive the URI for a host that records chats.
					const childChatUri = subagentChat?.resource.toString() ?? this._getOlderHostSubagentChatUri(parentSessionStr, part.toolCallId);
					if (childChatUri !== undefined) {
						part.toolSpecificData.chatResource = childChatUri;
					}
					const waitForActivity = !!subagentChat && isSettledSubagentChat(subagentChat.status);
					if (waitForActivity) {
						markSettledSubagentOpenable(part.toolSpecificData, subagentChat.status);
						if (!parentToolCall || !requestId) {
							continue;
						}
					} else {
						part.toolSpecificData.isChatAvailable = false;
					}
					subagentInsertions.push({ item, index: i, toolCallId: part.toolCallId, childChatUri, requestId, waitForActivity });
				}
			}
		}

		if (subagentInsertions.length === 0) {
			return;
		}

		const childStateByUri = new Map<string, Promise<IRestoredSubagentState | undefined>>();
		const getChildState = (childChatUri: string): Promise<IRestoredSubagentState | undefined> => {
			let existing = childStateByUri.get(childChatUri);
			if (!existing) {
				existing = this._loadSubagentState(parentSessionStr, childChatUri).then(state => state ? observations.add(state) : undefined);
				childStateByUri.set(childChatUri, existing);
			}
			return existing;
		};

		const enrichedInsertions = await Promise.all(subagentInsertions.map(async ({ item, index, toolCallId, childChatUri: knownChatUri, requestId, waitForActivity }) => {
			const parentPart = item.parts[index];
			const parentToolCall = parentToolCalls.get(toolCallId);
			let observedState: IRestoredSubagentState | undefined;
			if (waitForActivity) {
				return { item, index, innerParts: [], parentPart, parentToolCall, requestId, waitForActivity, observedState };
			}
			const childChatUri = knownChatUri;
			if (childChatUri === undefined) {
				// The host registers restored subagent chats lazily. Restore must not wait for it: the tracker below
				// follows the session catalog and enriches the pill once the chat appears.
				// A late child that is already settled is deferred like one registered at restore.
				this._logService.trace(`[AgentHost] Deferred history enrichment for subagent call ${toolCallId} until the host registers its chat`);
				return { item, index, innerParts: [], parentPart, parentToolCall, requestId, waitForActivity: true, observedState };
			}
			if (parentPart.kind === 'toolInvocationSerialized' && parentPart.toolSpecificData?.kind === 'subagent') {
				parentPart.toolSpecificData.chatResource = childChatUri;
			}
			try {
				observedState = await getChildState(childChatUri);
				const childState = observedState?.getState();
				if (childState) {
					this._applySubagentUsageToHistoryPart(parentPart, sessionResource, childState);
				}
				const innerParts = childState ? this._getSubagentInnerParts(childChatUri, toolCallId, childState) : [];
				if (observedState && childState && (!parentToolCall || !requestId) && innerParts.some(part => part instanceof ChatToolInvocation)) {
					const retainedState = observedState;
					observations.add(retainedState.onDidChange(() => {
						const latestState = retainedState.getState();
						if (latestState) {
							this._refreshRestoredSubagentParts(parentPart, innerParts, sessionResource, childChatUri, latestState);
						}
					}));
				}
				return { item, index, innerParts, parentPart, parentToolCall, requestId, waitForActivity, observedState };
			} catch (err) {
				this._logService.warn(`[AgentHost] Failed to enrich history with subagent calls: ${childChatUri}`, err);
				return { item, index, innerParts: [], parentPart, parentToolCall, requestId, waitForActivity, observedState };
			}
		}));

		for (const { item, index, innerParts } of enrichedInsertions.sort((a, b) => b.index - a.index)) {
			if (innerParts.length > 0) {
				item.parts.splice(index + 1, 0, ...innerParts);
			}
		}
		const observationsByRequest = new Map<string, { context: ISubagentContext; options: IObserveTurnOptions; publisher: AgentHostSubagentProgress }>();
		for (const { item, parentPart, parentToolCall, requestId, innerParts, waitForActivity, observedState } of enrichedInsertions) {
			if (!parentToolCall || !requestId
				|| (parentPart.kind !== 'toolInvocation' && parentPart.kind !== 'toolInvocationSerialized')
				|| parentPart.toolSpecificData?.kind !== 'subagent') {
				continue;
			}
			let observation = observationsByRequest.get(requestId);
			if (!observation) {
				const store = observations.add(new DisposableStore());
				const context = this._createSubagentContext(observableFromSubscription(this, this._ensureSessionSubscription(parentSessionStr)), store);
				const publisher = store.add(new AgentHostSubagentProgress(parts => {
					item.parts.push(...parts);
					this._appendSubagentProgress(sessionResource, requestId, parts);
				}));
				const options: IObserveTurnOptions = {
					backendSession: parentSession, sessionResource, chatURI: parentChatUri, turnId: requestId,
					sink: parts => publisher.publish(parts), cancellationToken: CancellationToken.None,
				};
				observation = { context, options, publisher };
				observationsByRequest.set(requestId, observation);
			}
			const invocation = toolCallStateToInvocation(parentToolCall, undefined, parentSession, this._config.connectionAuthority, undefined, undefined, this._config.connection.resourceUris);
			finalizeToolInvocation(invocation, parentToolCall, parentSession, this._config.connectionAuthority, this._config.connection.resourceUris);
			invocation.toolSpecificData = parentPart.toolSpecificData;
			invocation.presentation = parentPart.presentation;
			const index = item.parts.indexOf(parentPart);
			// A pill whose chat the host has not registered yet stays in place, unenriched; the tracker enriches it once the chat appears.
			if (isUnstartedSubagent(parentPart) && parentPart.toolSpecificData?.kind === 'subagent' && parentPart.toolSpecificData.chatResource !== undefined) {
				item.parts.splice(index, 1);
				observation.publisher.publish([invocation]);
			} else {
				item.parts[index] = invocation;
			}
			const snapshotToolCalls = new Map<string, ChatToolInvocation | IChatToolInvocationSerialized>();
			for (const part of innerParts) {
				if (part instanceof ChatToolInvocation || part.kind === 'toolInvocationSerialized') {
					snapshotToolCalls.set(part.toolCallId, part);
				}
			}
			this._trackSubagentToolCall(parentToolCall, invocation, {
				...observation.options,
				subagentSnapshot: { toolCalls: snapshotToolCalls, waitForActivity },
			}, observation.context);
			if (observedState) {
				observations.delete(observedState);
			}
		}
	}

	private async _loadSubagentState(parentSessionUri: string, childChatUri: string): Promise<IRestoredSubagentState | undefined> {
		const childSub = this._ensureSessionSubscription(parentSessionUri);
		const store = new DisposableStore();
		store.add(this._retainSubagentChatSubscription(parentSessionUri, childChatUri));
		try {
			await this._whenSubscriptionHydrated(childSub, CancellationToken.None);
			if (childSub.value instanceof Error) {
				throw childSub.value;
			}
			const childChatSub = this._ensureChatSubscription(parentSessionUri, childChatUri);
			await this._whenSubscriptionHydrated(childChatSub, CancellationToken.None);
			if (childChatSub.value instanceof Error) {
				throw childChatSub.value;
			}
			const onDidChange = store.add(new Emitter<void>());
			store.add(childSub.onDidChange(() => onDidChange.fire()));
			store.add(childChatSub.onDidChange(() => onDidChange.fire()));
			return {
				onDidChange: onDidChange.event,
				getState: () => this._getSessionState(parentSessionUri, childChatUri),
				dispose: () => store.dispose(),
			};
		} catch (error) {
			store.dispose();
			throw error;
		}
	}

	private _getSubagentModel(sessionResource: URI, selection: ModelSelection | undefined, usage: UsageInfo | undefined, reader?: IReader): ITurnModelInfo | undefined {
		// Never reveal the routed model before we know whether Auto explainability is hidden.
		const hideAutoExplainability = this._hideAutoExplainability.read(reader);
		if (hideAutoExplainability === undefined) {
			return undefined;
		}
		this._languageModelsChanged.read(reader);
		const model = this._createTurnModelLookup(sessionResource, selection?.id, hideAutoExplainability).toBilledModelInfo?.(usage);
		return model && { ...model, modelConfiguration: selection?.config };
	}

	/** Shares known child timing, credits and model with deferred parent pills without retaining the transcript. */
	private _updateSubagentPresentation(childChatUri: string, state: ISessionWithDefaultChat, credits: number, hasMoreHistory: boolean, timing = getSubagentTiming(state)): boolean {
		if (state.activeTurn) {
			return this._subagentPresentation.delete(childChatUri);
		}
		const catalogChat = state.chats.find(chat => chat.resource === childChatUri);
		const hasTiming = timing.startedAt !== undefined && timing.duration !== undefined;
		const modelTurn = state.turns.findLast(turn => turn.message.model || turn.usage?.model
			|| readUsageInfoMeta(turn.usage).autoModeResolved || readLocalModelTurnExecution(turn.usage));
		if (!catalogChat || (!hasTiming && credits <= 0 && !modelTurn)) {
			return false;
		}
		const previous = this._subagentPresentation.get(childChatUri);
		const sameRevision = previous?.modifiedAt === catalogChat.modifiedAt ? previous : undefined;
		if (hasMoreHistory && sameRevision && (!sameRevision.hasMoreHistory || sameRevision.turnCount > state.turns.length)) {
			return false;
		}
		const presentation = {
			modifiedAt: catalogChat.modifiedAt,
			turnCount: state.turns.length,
			hasMoreHistory,
			startedAt: hasTiming ? timing.startedAt : sameRevision?.startedAt,
			duration: hasTiming ? timing.duration : sameRevision?.duration,
			credits: credits > 0 ? credits : sameRevision?.credits,
			model: modelTurn ? { selection: modelTurn.message.model, usage: modelTurn.usage } : sameRevision?.model,
		};
		if (equals(previous, presentation)) {
			return false;
		}
		this._subagentPresentation.set(childChatUri, presentation);
		return true;
	}

	/** Restores accumulated credits and the latest known child model, including selected models before usage arrives. */
	private _applySubagentUsageToHistoryPart(part: IChatProgress, sessionResource: URI, childState: ISessionWithDefaultChat): void {
		if ((part.kind !== 'toolInvocationSerialized' && part.kind !== 'toolInvocation') || part.toolSpecificData?.kind !== 'subagent') {
			return;
		}
		let credits = 0;
		let model: ITurnModelInfo | undefined;
		const turns = childState.activeTurn && !childState.turns.some(turn => turn.id === childState.activeTurn?.id)
			? [...childState.turns, childState.activeTurn]
			: childState.turns;
		for (const turn of turns) {
			const turnCredits = usageInfoToChatUsage(turn.usage)?.copilotCredits;
			if (typeof turnCredits === 'number') {
				credits += turnCredits;
			}
			model = this._getSubagentModel(sessionResource, turn.message.model, turn.usage) ?? model;
		}
		if (credits > 0) {
			part.toolSpecificData.credits = credits;
		}
		updateSubagentModel(part.toolSpecificData, model);
		const timing = getSubagentTiming(childState);
		part.toolSpecificData.hasStarted = !!childState.activeTurn || childState.turns.length > 0;
		part.toolSpecificData.isChatAvailable = true;
		part.toolSpecificData.isActive = !!childState.activeTurn;
		part.toolSpecificData.isError = !childState.activeTurn && childState.turns.at(-1)?.state === TurnState.Error;
		part.toolSpecificData.startedAt = timing.startedAt;
		part.toolSpecificData.duration = timing.duration;
		if (part instanceof ChatToolInvocation) {
			part.notifyToolSpecificDataChanged();
		}
	}

	private _refreshRestoredSubagentParts(parentPart: IChatProgress, innerParts: IChatProgress[], sessionResource: URI, childChatUri: string, childState: ISessionWithDefaultChat): void {
		this._applySubagentUsageToHistoryPart(parentPart, sessionResource, childState);
		const toolCalls = new Map<string, ToolCallState>();
		const turns = childState.activeTurn && !childState.turns.some(turn => turn.id === childState.activeTurn?.id)
			? [...childState.turns, childState.activeTurn]
			: childState.turns;
		for (const turn of turns) {
			for (const responsePart of turn.responseParts) {
				if (responsePart.kind === ResponsePartKind.ToolCall) {
					toolCalls.set(responsePart.toolCall.toolCallId, responsePart.toolCall);
				}
			}
		}
		const childResource = URI.parse(childChatUri);
		for (const part of innerParts) {
			if (!(part instanceof ChatToolInvocation)) {
				continue;
			}
			const toolCall = toolCalls.get(part.toolCallId);
			if (!toolCall) {
				continue;
			}
			if ((toolCall.status === ToolCallStatus.Completed || toolCall.status === ToolCallStatus.Cancelled) && !IChatToolInvocation.isComplete(part)) {
				finalizeToolInvocation(part, toolCall, childResource, this._config.connectionAuthority, this._config.connection.resourceUris);
			} else if (toolCall.status === ToolCallStatus.Running) {
				updateRunningToolSpecificData(part, toolCall, childResource, this._config.connectionAuthority, this._config.connection.resourceUris);
				part.notifyToolSpecificDataChanged();
			}
		}
	}

	private _getSubagentInnerParts(childSessionUri: string, toolCallId: string, childState: ISessionWithDefaultChat): IChatProgress[] {
		const innerParts: IChatProgress[] = [];
		const turns = childState.activeTurn && !childState.turns.some(turn => turn.id === childState.activeTurn?.id)
			? [...childState.turns, childState.activeTurn]
			: childState.turns;
		for (const turn of turns) {
			for (const rp of turn.responseParts) {
				if (rp.kind === ResponsePartKind.ToolCall) {
					const tc = rp.toolCall;
					if (tc.status === ToolCallStatus.Completed || tc.status === ToolCallStatus.Cancelled) {
						const completedTc = tc as ICompletedToolCall;
						const fileEditParts = completedToolCallToEditParts(completedTc, this._config.connectionAuthority, toolCallId);
						const serialized = completedToolCallToSerialized(completedTc, toolCallId, URI.parse(childSessionUri), this._config.connectionAuthority, this._config.connection.resourceUris);
						if (fileEditParts.length > 0) {
							serialized.presentation = ToolInvocationPresentation.Hidden;
						}
						innerParts.push(serialized);
						innerParts.push(...fileEditParts);
					} else {
						innerParts.push(toolCallStateToInvocation(tc, toolCallId, URI.parse(childSessionUri), this._config.connectionAuthority, undefined, undefined, this._config.connection.resourceUris));
					}
				}
			}
		}
		for (const part of innerParts) {
			if ((part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && part.toolSpecificData?.kind === 'subagent') {
				const chat = childState.chats.find(chat => chat.origin?.kind === ChatOriginKind.Tool
					&& chat.origin.chat === childSessionUri && chat.origin.toolCallId === part.toolCallId);
				if (chat) {
					part.toolSpecificData.chatResource = chat.resource;
					part.toolSpecificData.isChatAvailable = true;
				}
			}
		}
		return innerParts;
	}

	/** Locally settled cards are not authoritative snapshots to adopt if the child returns. */
	private _disposeSubagentObservation(context: ISubagentContext, toolCallId: string, childChatUri: string): void {
		for (const resource of getSubagentChatDescendants(context.chats.get(), childChatUri)) {
			this._discardUnsettledSubagentSnapshot(context.snapshots, resource);
		}
		context.observations.deleteAndDispose(toolCallId);
	}

	private _discardUnsettledSubagentSnapshot(snapshots: ISubagentContext['snapshots'], chatResource: string): void {
		const snapshot = snapshots.get(chatResource);
		for (const [toolCallId, part] of snapshot?.toolCalls ?? []) {
			if (part instanceof ChatToolInvocation && !IChatToolInvocation.isComplete(part)) {
				snapshot?.toolCalls.delete(toolCallId);
			}
		}
	}

	/** Forwards active child tools into the parent pill; catalog-settled subtrees release observation after their terminal actions. */
	private async _observeSubagentSession(
		sessionResource: URI,
		parentSession: URI,
		parentToolCallId: string,
		childChatUri: string,
		rootInvocationId: string,
		rootTurnId: string,
		parentInvocation: ChatToolInvocation,
		emitProgress: (parts: IChatProgress[]) => void,
		disposables: SubagentChatObservation,
		subagentContext: ISubagentContext,
		perInvocationCreditsAccumulator: ISettableObservable<number>,
		perInvocationModel: ISettableObservable<ITurnModelInfo | undefined>,
		snapshotToolCalls?: ReadonlyMap<string, ChatToolInvocation | IChatToolInvocationSerialized>,
	): Promise<void> {
		const parentSessionUri = parentSession.toString();

		const observers = this._subagentObservationsByChat.get(childChatUri) ?? new Set<SubagentChatObservation>();
		this._subagentObservationsByChat.set(childChatUri, observers);
		observers.add(disposables);
		disposables.add(toDisposable(() => {
			observers.delete(disposables);
			if (observers.size === 0) {
				this._subagentObservationsByChat.delete(childChatUri);
			}
			disposables.hasActiveTurn.set(false, undefined);
		}));
		const cts = new CancellationTokenSource();
		disposables.add(toDisposable(() => cts.dispose(true)));
		disposables.add(toDisposable(() => {
			if (parentInvocation.toolSpecificData?.kind === 'subagent' && parentInvocation.toolSpecificData.presentation !== 'phase' && parentInvocation.toolSpecificData.isActive) {
				parentInvocation.toolSpecificData.isActive = false;
				parentInvocation.notifyToolSpecificDataChanged();
			}
		}));

		const onSubscriptionError = (error: unknown) => {
			if (subagentContext.observations.get(parentToolCallId) !== disposables) {
				return;
			}
			disposables.isChatAvailable = false;
			const data = parentInvocation.toolSpecificData;
			if (data?.kind === 'subagent') {
				data.isChatAvailable = false;
				data.isActive = false;
				delete data.activity;
				if (data.duration === undefined && data.startedAt !== undefined) {
					data.duration = Math.max(0, Date.now() - data.startedAt);
				}
			}
			this._disposeSubagentObservation(subagentContext, parentToolCallId, childChatUri);
			parentInvocation.notifyToolSpecificDataChanged();
			this._logService.warn(`[AgentHost] Failed to subscribe to subagent chat: ${childChatUri}`, error);
		};

		try {
			const childSub = this._ensureSessionSubscription(parentSessionUri);
			disposables.add(this._retainSubagentChatSubscription(parentSessionUri, childChatUri));
			const childChatSub = this._ensureChatSubscription(parentSessionUri, childChatUri);
			if (childChatSub.onDidError) {
				disposables.add(childChatSub.onDidError(onSubscriptionError));
			}

			if (childChatSub.value === undefined) {
				await this._whenSubscriptionHydrated(childChatSub, cts.token);
			}
			if (cts.token.isCancellationRequested) {
				return;
			}
			if (childChatSub.value instanceof Error) {
				throw childChatSub.value;
			}
			disposables.isChatAvailable = true;
			if (parentInvocation.toolSpecificData?.kind === 'subagent') {
				parentInvocation.toolSpecificData.isChatAvailable = true;
				parentInvocation.notifyToolSpecificDataChanged();
			}

			const childSessionState$ = observableFromSubscription(this, childSub);
			const childChatState$ = observableFromSubscription(this, childChatSub);
			const childState$ = derived(reader => {
				const session = childSessionState$.read(reader);
				if (!session) {
					return undefined;
				}
				return mergeSessionWithDefaultChat(session, childChatState$.read(reader));
			});
			disposables.add(autorun(reader => {
				const state = childState$.read(reader);
				if (!state || (!state.activeTurn && state.turns.length === 0)) {
					return;
				}
				const isActive = !!state.activeTurn;
				const isError = !isActive && state.turns.at(-1)?.state === TurnState.Error;
				// A phase tile's status and timing come from the phase, not its child chat, which stays open until the workflow ends.
				if (parentInvocation.toolSpecificData?.kind === 'subagent' && parentInvocation.toolSpecificData.presentation !== 'phase') {
					const timing = getSubagentTiming(state);
					const lastResponsePart = state.activeTurn?.responseParts.at(-1);
					const activity = lastResponsePart?.kind === ResponsePartKind.Markdown
						? 'markdown'
						: lastResponsePart?.kind === ResponsePartKind.Reasoning
							? 'reasoning'
							: undefined;
					const fallbackDuration = !isActive && timing.duration === undefined && parentInvocation.toolSpecificData.isActive && parentInvocation.toolSpecificData.startedAt !== undefined
						? Date.now() - parentInvocation.toolSpecificData.startedAt
						: timing.duration;
					const credits = perInvocationCreditsAccumulator.read(reader);
					const hasMoreHistory = childChatState$.read(reader)?.turnsNextCursor !== undefined;
					this._updateSubagentPresentation(childChatUri, state, credits, hasMoreHistory, { startedAt: timing.startedAt, duration: fallbackDuration });
					if (!parentInvocation.toolSpecificData.hasStarted
						|| parentInvocation.toolSpecificData.isActive !== isActive
						|| parentInvocation.toolSpecificData.isError !== isError
						|| parentInvocation.toolSpecificData.activity !== activity
						|| parentInvocation.toolSpecificData.startedAt !== timing.startedAt
						|| parentInvocation.toolSpecificData.duration !== fallbackDuration) {
						parentInvocation.toolSpecificData.hasStarted = true;
						parentInvocation.toolSpecificData.isActive = isActive;
						parentInvocation.toolSpecificData.isError = isError;
						if (activity) {
							parentInvocation.toolSpecificData.activity = activity;
						} else {
							delete parentInvocation.toolSpecificData.activity;
						}
						parentInvocation.toolSpecificData.startedAt = timing.startedAt;
						parentInvocation.toolSpecificData.duration = fallbackDuration;
						parentInvocation.notifyToolSpecificDataChanged();
					}
				}
			}));

			const childTurnIds$ = derived(reader => {
				const state = childState$.read(reader);
				if (!state) {
					return [];
				}
				const ids: { id: string }[] = state.turns.map(t => ({ id: t.id }));
				const activeId = state.activeTurn?.id;
				if (activeId !== undefined && !state.turns.some(t => t.id === activeId)) {
					ids.push({ id: activeId });
				}
				return ids;
			});

			let snapshot = subagentContext.snapshots.get(childChatUri);
			const restoredTurnIds = snapshot ? new Set(snapshot.completedTurnIds)
				: snapshotToolCalls ? new Set(childState$.get()?.turns.map(turn => turn.id)) : undefined;
			if (!snapshot) {
				snapshot = { toolCalls: new Map(snapshotToolCalls), completedTurnIds: new Set(restoredTurnIds) };
				subagentContext.snapshots.set(childChatUri, snapshot);
			}
			const retainedSnapshot = snapshot;
			disposables.add(autorunPerKeyedItem(
				childTurnIds$,
				t => t.id,
				(turnId, _t$, turnStore) => {
					turnStore.add(this._observeTurn({
						backendSession: parentSession,
						sessionResource,
						chatURI: childChatUri,
						turnId,
						sink: emitProgress,
						cancellationToken: cts.token,
						subAgentInvocationId: rootInvocationId,
						rootTurnId,
						subagentStore: disposables,
						subagentSnapshots: subagentContext.snapshots,
						subAgentCreditsAccumulator: perInvocationCreditsAccumulator,
						subAgentModelObservable: perInvocationModel,
						snapshotToolCalls: retainedSnapshot.toolCalls,
					}));
				},
			));
			disposables.add(autorun(reader => {
				const state = childState$.read(reader);
				const hasActiveTurn = !!state?.activeTurn;
				if (hasActiveTurn) {
					disposables.hasActiveTurn.set(true, undefined);
				}
				if (!hasActiveTurn && disposables.hasActiveTurn.read(undefined)
					|| state?.turns.some(turn => !retainedSnapshot.completedTurnIds.has(turn.id))) {
					queueMicrotask(() => {
						if (!disposables.isDisposed) {
							const latest = childState$.read(undefined);
							for (const turn of latest?.turns ?? []) {
								retainedSnapshot.completedTurnIds.add(turn.id);
							}
							disposables.hasActiveTurn.set(!!latest?.activeTurn, undefined);
						}
					});
				}
			}));
		} catch (err) {
			onSubscriptionError(err);
		}
	}

	// ---- Reconnection to active turn ----------------------------------------

	/**
	 * Wires up an ongoing state listener that streams incremental progress
	 * from an already-running turn into the chat session's progressObs.
	 * This is the reconnection counterpart of {@link _handleTurn}, which
	 * handles newly-initiated turns.
	 */
	private _reconnectToActiveTurn(
		backendSession: URI,
		turnId: string,
		chatSession: AgentHostChatSession,
		initialProgress: IChatProgress[],
		initialResponsePartCount: number,
	): void {
		const sessionKey = backendSession.toString();
		const chatURI = this._getChatURI(chatSession.sessionResource);

		// Live invocations are adopted by per-tool setup; serialized parts mark
		// a settled tool call it must not emit again.
		const snapshotToolCalls = new Map<string, ChatToolInvocation | IChatToolInvocationSerialized>();
		for (const item of initialProgress) {
			if (item instanceof ChatToolInvocation || item.kind === 'toolInvocationSerialized') {
				snapshotToolCalls.set(item.toolCallId, item);
			}
		}

		// Seed last-emitted markdown/reasoning lengths from the snapshot so
		// per-part setup only emits content beyond what `activeTurnToProgress`
		// already produced.
		const seedEmittedLengths = new Map<string, number>();
		const currentState = this._getSessionState(sessionKey, chatURI);
		if (currentState?.activeTurn) {
			for (const rp of currentState.activeTurn.responseParts) {
				if (rp.kind === ResponsePartKind.Markdown || rp.kind === ResponsePartKind.Reasoning) {
					seedEmittedLengths.set(rp.id, rp.content.length);
				}
			}
		}

		const cts = new CancellationTokenSource();
		const reconnectStore = chatSession.registerDisposable(new DisposableStore());
		reconnectStore.add(toDisposable(() => cts.dispose(true)));
		let initialBuffer: IChatProgress[] | undefined = [];
		reconnectStore.add(this._observeTurn({
			backendSession,
			sessionResource: chatSession.sessionResource,
			chatURI,
			turnId,
			sink: parts => {
				if (initialBuffer) {
					initialBuffer.push(...parts);
				} else {
					chatSession.appendProgress(parts);
				}
			},
			cancellationToken: cts.token,
			snapshotToolCalls,
			seedEmittedLengths,
			initialResponsePartCount,
			onTurnEnded: lastTurn => {
				this._completeObservedTurn(backendSession, turnId, chatSession, lastTurn);
				reconnectStore.dispose();
			},
		}));
		// Already-hydrated children belong in the initial snapshot, not between its streaming markdown fragments.
		const initialParts = initialProgress.filter(part => !isUnstartedSubagent(part));
		const initialSet = new Set(initialParts);
		chatSession.progressObs.set([...initialParts, ...initialBuffer.filter(part => !initialSet.has(part))], undefined);
		initialBuffer = undefined;
	}

	// ---- File edit routing ---------------------------------------------------

	/** Reads immutable turn edits for checkpoint restore, without requiring edit-tool presentation. */
	private async _resolveTurnFileEdits(sessionResource: URI, requestId: string): Promise<readonly ISessionFileDiff[] | undefined> {
		const session = this._resolveSessionUri(sessionResource);
		const chat = this._getChatURIOrDefault(sessionResource, session);
		const sessionState = this._getRawSessionState(session.toString());
		if (!chat || !sessionState) {
			return undefined;
		}
		const chatState = chat === sessionState.defaultChat ? this._getDefaultChatState(session.toString()) : this._getAdditionalChatState(chat);
		const resource = resolveTurnChangesetUri(session, URI.parse(chat), sessionState, chatState?.changesets, requestId);
		if (!resource) {
			return undefined;
		}
		const reference = this._config.connection.getSubscription(StateComponents.Changeset, resource, 'AgentHostSnapshotController');
		const cts = new CancellationTokenSource();
		const timeout = disposableTimeout(() => cts.cancel(), 30_000);
		try {
			// A subscription opened mid-turn may still hold a Ready, empty result from before native persistence.
			await raceCancellationError(this._config.connection.refreshSubscription?.(resource) ?? Promise.resolve(), cts.token);
			const state = await waitForState(observableFromEvent(this, reference.object.onDidChange, () => reference.object.value),
				value => value !== undefined && !(value instanceof Error) && (value.status === ChangesetStatus.Ready || value.status === ChangesetStatus.Error),
				value => value instanceof Error ? value : undefined, cts.token);
			if (!state || state instanceof Error || state.status !== ChangesetStatus.Ready) {
				throw new Error(localize('agentHost.snapshotUnavailable', "The turn's file changes could not be loaded."));
			}
			return state.files.map(file => file.edit);
		} finally {
			timeout.dispose();
			cts.dispose();
			reference.dispose();
		}
	}

	private _syncHistoryCheckpoints(sessionResource: URI, history: readonly Turn[]): void {
		const controller = this._chatService.getSession(sessionResource)?.editingSession;
		if (!(controller instanceof AgentHostSnapshotController)) {
			this._pendingHistoryTurns.set(sessionResource, history);
			return;
		}
		this._pendingHistoryTurns.delete(sessionResource);
		const toHydrate = controller.reconcileHistoryCheckpoints(history.map(turn => turn.id));
		for (const turn of history) {
			if (!toHydrate.has(turn.id)) {
				continue;
			}
			for (const part of turn.responseParts) {
				if (part.kind === ResponsePartKind.ToolCall) {
					controller.addToolCallEdits(turn.id, part.toolCall);
				}
			}
		}
	}

	/**
	 * Ensures the chat model has a snapshot controller bound (creating one
	 * via our registered editing-session provider if needed) and returns it.
	 * Hydrates the controller from any pending history turns on first access.
	 */
	private _ensureSnapshotController(sessionResource: URI): AgentHostSnapshotController | undefined {
		const chatModel = this._chatService.getSession(sessionResource);
		if (!chatModel) {
			return undefined;
		}

		// Start the editing session if not already started — this will use
		// our registered provider to create an AgentHostSnapshotController.
		if (!chatModel.editingSession) {
			chatModel.startEditingSession(chatModel.initialLocation === ChatAgentLocation.Chat);
		}

		const editingSession = chatModel.editingSession;
		if (!(editingSession instanceof AgentHostSnapshotController)) {
			return undefined;
		}

		// Hydrate from historical turns if this is the first time
		// the controller is accessed for this chat session. We seed a
		// request-level checkpoint for every turn (not just turns with
		// edits) so "Restore Checkpoint" on any historical request can
		// find a boundary and mark subsequent requests as disabled via
		// requestDisablement.
		const history = this._pendingHistoryTurns.get(sessionResource);
		if (history) {
			this._syncHistoryCheckpoints(sessionResource, history);
		}

		return editingSession;
	}

	/** Completes a live invocation and publishes its edit results and response text on every observation path. */
	private _finalizeToolInvocation(invocation: ChatToolInvocation, toolCall: ICompletedToolCall, opts: IObserveTurnOptions): void {
		const edits = finalizeToolInvocation(invocation, toolCall, opts.backendSession, this._config.connectionAuthority, this._config.connection.resourceUris);
		const responseMarkdown = toolCallToResponseMarkdown(toolCall, invocation.subAgentInvocationId, this._config.connection.resourceUris);
		if (responseMarkdown) {
			opts.sink([responseMarkdown]);
		}
		if (edits.length === 0) {
			return;
		}
		// Child traces share the parent's model; only the owning chat hydrates its edit checkpoints.
		const editParts = opts.subAgentInvocationId !== undefined
			? completedToolCallToEditParts(toolCall, this._config.connectionAuthority, opts.subAgentInvocationId)
			: this._hydrateFileEdits(opts.sessionResource, opts.turnId, toolCall);
		opts.sink(editParts);
	}

	/** Subagent chats share their parent's Working Set instead of owning another editor review. */
	private _shouldReviewEdits(chatSessionResource: URI): boolean {
		const session = this._resolveSessionUri(chatSessionResource);
		const chat = this._getChatURIOrDefault(chatSessionResource, session);
		return !this._isSubagentChat(session.toString(), chat);
	}

	/** Records snapshot data and returns the per-file edit pills for a completed tool call. */
	private _hydrateFileEdits(
		sessionResource: URI,
		requestId: string,
		tc: ToolCallState,
	): IChatProgress[] {
		const controller = this._ensureSnapshotController(sessionResource);
		controller?.addToolCallEdits(requestId, tc);
		if (tc.status !== ToolCallStatus.Completed) {
			return [];
		}
		return completedToolCallToEditParts(tc as ICompletedToolCall, this._config.connectionAuthority);
	}

	// ---- Session resolution -------------------------------------------------

	/**
	 * Attaches to an existing server-side terminal via the agent host
	 * terminal service and registers it with the terminal chat service.
	 *
	 * Returns the terminal instance created or reused by the terminal service.
	 */
	private _ensureTerminalInstance(terminalUri: string, terminalToolSessionId: string): Promise<ITerminalInstance> {
		return this._agentHostTerminalService.reviveTerminal(
			this._config.connection,
			URI.parse(terminalUri),
			terminalToolSessionId
		);
	}

	private async _discoverSessionIdentity(sessionResource: URI, token: CancellationToken): Promise<URI> {
		if (!this._sessionIdentityRefresh) {
			const refresh = this._loadSessionIdentities(sessionResource).finally(() => {
				if (this._sessionIdentityRefresh === refresh) {
					this._sessionIdentityRefresh = undefined;
				}
			});
			this._sessionIdentityRefresh = refresh;
		}
		await raceCancellationError(this._sessionIdentityRefresh, token);
		const advertised = this._resolveAdvertisedSessionUri(sessionResource);
		if (!advertised) {
			throw new Error(`Session identity was not advertised by its agent host: ${sessionResource.toString()}`);
		}
		return advertised;
	}

	private async _loadSessionIdentities(sessionResource: URI): Promise<void> {
		const authority = this._connectionsService.resolveSessionResourceIdentity(sessionResource)?.connectionAuthority
			?? this._config.connectionAuthority;
		for (const metadata of await this._config.connection.listSessions()) {
			this._connectionsService.registerSessionResource(metadata.session, authority, metadata.provider);
		}
	}

	/** Resolves a known backend identity or a not-yet-created session address. */
	private _resolveSessionUri(sessionResource: URI, purpose?: 'create'): URI {
		const provisionalSession = this._provisionalService.get(sessionResource);
		if (provisionalSession) {
			return provisionalSession;
		}
		const rawId = sessionResource.path.substring(1);
		const advertised = this._resolveAdvertisedSessionUri(sessionResource);
		if (advertised) {
			return advertised;
		}
		if (!this._isNewSessionResource(sessionResource)) {
			const fallback = AgentSession.uri(this._config.backendSessionScheme ?? this._config.provider, rawId);
			if (purpose === 'create') {
				this._logService.info(`[AgentHost] createSession using provider fallback: session=${fallback.toString()}, newSession=false, provisional=false, advertised=false`);
			}
			return fallback;
		}
		return this._config.backendSessionScheme
			? AgentSession.uri(this._config.backendSessionScheme, rawId)
			: newAgentHostSessionUri(this._config.provider, rawId, this._config.connection.initializeResult.get());
	}

	private _resolveAdvertisedSessionUri(sessionResource: URI): URI | undefined {
		const identity = this._connectionsService.resolveSessionResourceIdentity(sessionResource);
		if (identity?.backendSessionIsAdvertised) {
			return identity.backendSession;
		}
		const parent = getAgentHostSessionResource(sessionResource);
		const parentIdentity = this._connectionsService.resolveSessionResourceIdentity(parent);
		if (parentIdentity?.backendSessionIsAdvertised) {
			return parentIdentity.backendSession;
		}
		const authority = identity?.connectionAuthority ?? this._config.connectionAuthority;
		if (this._connectionsService.findSessionResource(parent, authority)) {
			return parent;
		}
		const legacy = AgentSession.uri(this._config.backendSessionScheme ?? this._config.provider, AgentSession.id(parent));
		if (parent.authority || parent.query || legacy.scheme === 'ahp-session'
			|| (parent.scheme !== this._config.sessionType && parent.scheme !== legacy.scheme)) {
			return undefined;
		}
		return this._connectionsService.findSessionResource(legacy, authority) ? legacy : undefined;
	}

	private async _createSideChat(sessionResource: URI, backendSession: URI, turnId: string, token: CancellationToken, selection?: IChatSideChatSelection, includeSourceContext = true): Promise<IChatSessionItem> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const agent = this._getRootState()?.agents.find(agent => agent.provider === this._config.provider);
		if (!agent?.capabilities?.multipleChats?.sideChat) {
			throw new Error(`Provider ${this._config.provider} does not support side chats`);
		}
		const sessionUri = backendSession.toString();
		const rawState = this._getRawSessionState(sessionUri);
		if (!rawState) {
			throw new Error(`Cannot create side chat: session state is not hydrated for ${sessionUri}`);
		}
		const sourceChat = this._resolveChatUriFromState(sessionResource, rawState);
		const sourceState = this._getSessionState(sessionUri, sourceChat);
		if (sourceState?.activeTurn?.id !== turnId && !sourceState?.turns.some(turn => turn.id === turnId)) {
			throw new Error(`Cannot create side chat: turn ${turnId} not found`);
		}
		const draft = !includeSourceContext && sourceState ? emptyDraftFromLastTurn(sourceState) : undefined;
		const chat = URI.parse(newAgentHostChatUri(sessionUri, rawState.defaultChat, this._config.connection.initializeResult.get()));
		await this._config.connection.createChat(backendSession, chat, {
			model: lastTurnModelSelection(sourceState),
			sideChat: {
				source: URI.parse(sourceChat),
				turnId,
				...(selection ? { selection } : {}),
				...(!includeSourceContext ? { includeSourceContext: false } : {}),
			},
		});
		const subscription = this._ensureSessionSubscription(sessionUri);
		const summary = await waitForState(
			observableFromSubscription(this, subscription).map(state => state?.chats.find(summary => summary.resource === chat.toString())),
			(summary): summary is ChatSummary => !!summary,
			undefined,
			token,
		);
		if (draft) {
			this._config.connection.dispatch(summary.resource, { type: ActionType.ChatDraftChanged, draft });
		}
		const now = Date.now();
		return {
			resource: sessionResource.with({ fragment: getAgentHostChatId(summary.resource) }),
			label: summary.title || localize('agentHost.sideChatLabel', "Side Chat"),
			iconPath: getAgentSessionProviderIcon(this._config.sessionType),
			timing: { created: now, lastRequestStarted: now, lastRequestEnded: now },
		};
	}

	private _isNewSessionResource(sessionResource: URI): boolean {
		return !!this._config.isNewSession?.(sessionResource)
			|| this._workingDirectoryResolver.isNewSession(sessionResource);
	}

	/**
	 * Forks the conversation at the given request point into a new peer chat
	 * of the same session. AHP models forking at the chat level only, so the
	 * fork stays inside the source session and is addressed by a chat
	 * fragment on the session resource.
	 */
	private async _forkSession(
		sessionResource: URI,
		backendSession: URI,
		request: IChatSessionRequestHistoryItem | undefined,
		token: CancellationToken,
		options?: IChatSessionForkOptions,
	): Promise<IChatSessionItem> {
		if (token.isCancellationRequested) {
			throw new Error('Cancelled');
		}

		const agentInfo = this._getRootState()?.agents.find(a => a.provider === this._config.provider);
		if (!agentInfo?.capabilities?.multipleChats?.fork) {
			throw new Error(`Provider ${this._config.provider} does not support forking`);
		}
		const sessionUri = backendSession.toString();
		const rawSessionState = this._getRawSessionState(sessionUri);
		if (!rawSessionState) {
			throw new Error(`Cannot fork: session state is not hydrated for ${sessionUri}`);
		}
		// Fork the chat the gesture came from — a peer chat when the resource
		// carries a chat fragment, else the session's default chat.
		const sourceChat = this._resolveChatUriFromState(sessionResource, rawSessionState);

		// An explicit source is inclusive; a request-item gesture forks before that request.
		const protocolState = this._getSessionState(sessionUri, sourceChat);
		let turnIndex: number | undefined;
		const sourceRequestId = options?.sourceRequestId ?? request?.id;
		if (sourceRequestId !== undefined && protocolState && protocolState.activeTurn?.id === sourceRequestId) {
			// Active requests are not forkable history; use the completed boundary already available.
			if (protocolState.turns.length) {
				turnIndex = protocolState.turns.length - 1;
			}
		} else if (sourceRequestId) {
			const requestIdx = protocolState?.turns.findIndex(t => t.id === sourceRequestId);
			if (requestIdx === undefined || requestIdx < 0) {
				throw new Error(`Cannot fork: turn for request ${sourceRequestId} not found in protocol state`);
			}
			turnIndex = options?.sourceRequestId !== undefined ? requestIdx : requestIdx - 1;
			if (turnIndex < 0) {
				throw new Error('Cannot fork: cannot fork before the first request');
			}
		} else if (protocolState?.turns.length) {
			turnIndex = protocolState.turns.length - 1;
		}

		if (turnIndex === undefined) {
			throw new Error('Cannot fork: no turns to fork from');
		}

		const turnId = protocolState!.turns[turnIndex].id;
		const chatModel = this._chatService.getSession(sessionResource);
		// Snapshot source-owned context and selection before the preflight awaits
		// below. They must not follow a newly focused widget or a changed picker.
		const capturedInitialMessage = options?.initialMessage
			? this._captureForkInitialMessage(sessionResource, protocolState, options.initialMessage)
			: undefined;

		const forkedChat = URI.parse(newAgentHostChatUri(sessionUri, rawSessionState.defaultChat, this._config.connection.initializeResult.get()));
		const forkedChatId = getAgentHostChatId(forkedChat.toString());
		const forkedResource = getAgentHostSessionResource(sessionResource).with({ fragment: forkedChatId });
		const initialMessage = capturedInitialMessage
			? await this._prepareForkInitialMessage(sessionResource, backendSession, capturedInitialMessage, token)
			: undefined;
		try {
			await this._config.connection.createChat(backendSession, forkedChat, {
				model: lastTurnModelSelection(protocolState),
				fork: { source: URI.parse(sourceChat), turnId },
				...(options?.title?.trim() ? { title: options.title } : {}),
				...(initialMessage ? { initialMessage } : {}),
			});
		} catch (error) {
			const failedBeforeCreation = error instanceof ProtocolError && (
				error.code === AhpErrorCodes.AlreadyExists
				|| error.code === JsonRpcErrorCodes.InvalidParams
				|| error.code === AhpErrorCodes.SessionNotFound
				|| error.code === AhpErrorCodes.ProviderNotFound
			);
			// Other RPC failures can arrive after the target was created.
			if (initialMessage && !failedBeforeCreation) {
				throw new ChatSessionForkError(forkedResource, error);
			}
			throw error;
		}

		// The chat is only addressable once the host has published it in the
		// session's chat catalog; hydrating the returned item before then
		// fails to resolve the fragment.
		let forkedSummary: ChatSummary;
		try {
			const sessionSubscription = this._ensureSessionSubscription(sessionUri);
			forkedSummary = await waitForState(
				observableFromSubscription(this, sessionSubscription).map(state =>
					state?.chats.find(summary => summary.resource === forkedChat.toString())),
				(summary): summary is ChatSummary => !!summary,
				undefined,
				token,
			);
		} catch (error) {
			// createChat succeeded, so an initial-message fork must retain the
			// frontend target even when catalog hydration/navigation cannot finish.
			// The outcome is deliberately unknown: do not restore or resend it.
			if (initialMessage) {
				throw new ChatSessionForkError(forkedResource, error);
			}
			throw error;
		}

		const now = Date.now();
		const forkedLabel = forkedSummary.title || chatModel?.title || localize('agentHost.forkedSessionLabel', "Forked Session");

		return {
			resource: forkedResource,
			label: forkedLabel,
			iconPath: getAgentSessionProviderIcon(this._config.sessionType),
			timing: { created: now, lastRequestStarted: now, lastRequestEnded: now },
		};
	}

	/**
	 * Prepares a fork's initial message with the same attachment conversion and
	 * client admission preflight as an ordinary turn. The generic fork contract
	 * deliberately carries only workbench intent; the AHP Message remains
	 * provider-owned here.
	 */
	private async _prepareForkInitialMessage(
		sessionResource: URI,
		backendSession: URI,
		captured: Message,
		token: CancellationToken,
	): Promise<Message> {
		this._shellInitSynchronizer.reconcile(backendSession);
		await this._workingDirectorySynchronizer.reconcile(backendSession, token);
		if (this._isInvocationAbandoned(token)) {
			throw new CancellationError();
		}
		await this._ensureActiveClient(sessionResource, backendSession, token);
		if (this._isInvocationAbandoned(token)) {
			throw new CancellationError();
		}

		return captured;
	}

	private _captureForkInitialMessage(
		sessionResource: URI,
		sourceState: ForkInitialMessageSource | undefined,
		intent: IChatSessionInitialMessage,
	): Message {
		const attachments = this._convertVariablesToAttachments(getChatSessionInitialMessageVariables(intent), sessionResource, intent.text);
		const sourceMessage = sourceState?.activeTurn?.message ?? sourceState?.turns.at(-1)?.message;
		return {
			...requestMessage(intent.text, attachments, undefined, false),
			...(sourceMessage?.model ? { model: sourceMessage.model } : {}),
			...(sourceMessage?.agent ? { agent: sourceMessage.agent } : {}),
		};
	}

	private async _ensureRequiredAuthentication(model: ModelSelection | undefined): Promise<ProtectedResourceMetadata[]> {
		const rootState = this._getRootState();
		const agentInfo = rootState?.agents.find(a => a.provider === this._config.provider);
		const protectedResources = agentInfo?.protectedResources ?? [];

		if (modelRequiresAgentAuthentication(agentInfo, model, rootState?.modelSources) && this._config.resolveAuthentication) {
			const authenticated = await this._config.resolveAuthentication(protectedResources);
			if (!authenticated) {
				throw new Error(localize('agentHost.authRequired', "Authentication is required to start a session. Please sign in and try again."));
			}
		}
		return protectedResources;
	}

	/** Creates a new backend session and subscribes to its state. */
	private async _createAndSubscribe(sessionResource: URI, model: ModelSelection | undefined, config?: Record<string, unknown>, importConversation?: IAgentHostImportConversation, onFailureStage?: (stage: AgentHostInvocationFailureStage) => void, cancellationToken: CancellationToken = CancellationToken.None): Promise<URI> {
		const requestedSession = this._resolveSessionUri(sessionResource, 'create');
		const initialMeta = this._provisionalService.getInitialSessionMetadata(sessionResource);
		const creation = this._resolveSessionCreation(sessionResource);
		const meta = creation?.metadata ? { ...initialMeta, ...creation.metadata } : initialMeta;

		this._logService.trace(`[AgentHost] Creating new session, model=${model?.id ?? '(default)'}, provider=${this._config.provider}`);

		onFailureStage?.('authentication');
		const protectedResources = await this._ensureRequiredAuthentication(model);

		onFailureStage?.('createSession');
		if (this._config.prepareSession) {
			const previousDirectory = this._resolveRequestedWorkingDirectory(sessionResource);
			await raceCancellationError(this._config.prepareSession(sessionResource, cancellationToken), cancellationToken);
			if (!isEqual(previousDirectory, this._resolveRequestedWorkingDirectory(sessionResource))) {
				this._disposeActiveClientEntry(sessionResource);
			}
		}
		const workingDirectories = this._resolveRequestedWorkingDirectories(sessionResource);
		if (this._isInvocationAbandoned(cancellationToken)) {
			throw new CancellationError();
		}
		if (this._config.provider === COPILOT_CLI_AGENT_PROVIDER_ID) {
			try {
				const pendingSync = this._sandboxSource.sync(this._config.connection);
				const sandboxSource = typeof pendingSync === 'string' || pendingSync === undefined
					? pendingSync
					: await raceCancellationError(pendingSync, cancellationToken);
				if (this._isInvocationAbandoned(cancellationToken)) {
					throw new CancellationError();
				}
				if (sandboxSource && !config?.[SessionConfigKey.SandboxSource]) {
					config = { ...config, [SessionConfigKey.SandboxSource]: sandboxSource };
				}
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				this._logService.error('[AgentHost] Failed to sync profile sandbox settings before creating session', error);
			}
		}
		if (config && Object.keys(config).length > 0) {
			const resolved = await raceCancellationError(this._config.connection.resolveSessionConfig({
				provider: this._config.provider,
				workingDirectory: workingDirectories?.[0],
				config,
			}), cancellationToken);
			const requestedKeys = Object.keys(config);
			config = filterSessionConfigValues(resolved.schema, {
				...resolved.values,
				...normalizeAgentHostApprovalConfig(this._configurationService, resolved, config),
			});
			const omitted = requestedKeys.filter(key => !Object.hasOwn(config!, key));
			if (omitted.length > 0) {
				this._logService.warn(`[AgentHost] Session configuration not advertised or writable: ${omitted.join(', ')}`);
			}
		}
		const activeClientEntry = this._ensureActiveClientEntry(sessionResource);
		await raceCancellationError(activeClientEntry.whenSettled(), cancellationToken);
		if (this._isInvocationAbandoned(cancellationToken)) {
			throw new CancellationError();
		}
		const activeClient = this._getCurrentActiveClient(sessionResource);

		// Opt in to bring-up progress (chiefly the lazy first-use SDK download)
		// so the editor window surfaces the same download notification the
		// Agents window does. The host echoes the download's own identity on
		// each frame; this token only records interest.
		const progressToken = generateUuid();

		let session: URI;
		try {
			this._logService.info(`[AgentHost] Sending createSession after eager state lookup: session=${requestedSession.toString()}, provider=${this._config.provider}, initialized=${!!this._config.connection.initializeResult.get()}`);
			session = await this._config.connection.createSession({
				session: requestedSession,
				_meta: meta,
				model,
				provider: this._config.provider,
				workingDirectories,
				config,
				importConversation,
				activeClient,
				progressToken,
			});
		} catch (err) {
			// If authentication is required (e.g. token expired), try interactive auth and retry once
			if (this._isAuthRequiredError(err) && this._config.resolveAuthentication) {
				onFailureStage?.('authentication');
				this._logService.info('[AgentHost] Authentication required, prompting user...');
				const authenticated = await this._config.resolveAuthentication(protectedResources);
				if (this._isInvocationAbandoned(cancellationToken)) {
					throw new CancellationError();
				}
				if (authenticated) {
					onFailureStage?.('createSession');
					session = await this._config.connection.createSession({
						session: requestedSession,
						_meta: meta,
						model,
						provider: this._config.provider,
						workingDirectories,
						config,
						importConversation,
						activeClient,
						progressToken,
					});
				} else {
					throw new Error(localize('agentHost.authRequired', "Authentication is required to start a session. Please sign in and try again."));
				}
			} else {
				throw err;
			}
		}
		this._provisionalService.clearSessionCreationMetadata(sessionResource);
		if (this._store.isDisposed) {
			throw new CancellationError();
		}

		if (requestedSession && !isEqual(session, requestedSession)) {
			throw new Error(`Agent host returned unexpected session URI. Expected ${requestedSession.toString()}, got ${session.toString()}`);
		}
		this._config.onSessionMaterialized?.(sessionResource);

		this._logService.trace(`[AgentHost] Created session: ${session.toString()}`);

		// Subscribe to the new session's state
		onFailureStage?.('subscribeSession');
		const newSub = this._ensureSessionSubscription(session.toString());
		this._configureActiveClientReconciliation(sessionResource, session, newSub);
		if (!this._getSessionState(session.toString())) {
			// Wait for the subscription to hydrate. `_whenSubscriptionHydrated`
			// settles on snapshot, error, or cancellation and attaches its
			// listeners before re-checking the value, closing the race where a
			// concurrent consumer (e.g. the chat-input picker) hydrates the
			// subscription between our check and the listener attachment. It
			// also settles on `onDidError` — a failed subscribe flips the
			// subscription via `setError`, which fires `onDidError` but NOT
			// `onDidChange`, so an `onDidChange`-only wait would hang for the
			// full turn timeout (issue #5242). The handler's lifetime token
			// settles the wait if this handler is disposed first, because
			// disposing a subscription does not fire either event.
			await this._whenSubscriptionHydrated(newSub, this._lifetime.token);
			if (this._store.isDisposed) {
				throw new CancellationError();
			}
		}

		const rawState = this._requireRawSessionState(session.toString());
		const chatURI = this._resolveChatUriFromState(sessionResource, rawState);
		this._setChatURI(sessionResource, chatURI);
		const chatSub = this._ensureChatSubscription(session.toString(), chatURI);
		this._activeSessions.get(sessionResource)?.setStateSubscriptions(newSub, chatSub);

		// Start syncing the chat model's pending requests and input to the protocol.
		this._ensurePendingMessageSubscription(sessionResource, session);
		this._ensureDraftSyncSubscription(sessionResource, session, chatURI);

		// Start watching for server-initiated turns on this session
		this._watchForServerInitiatedTurns(session, sessionResource);

		return session;
	}

	/**
	 * Keeps chat model and protocol pending messages synchronized in both directions.
	 * No-ops if already subscribed.
	 */
	private _ensurePendingMessageSubscription(sessionResource: URI, backendSession: URI): void {
		if (this._pendingMessageSubscriptions.has(sessionResource)) {
			return;
		}
		const chatModel = this._chatService?.getSession(sessionResource);
		if (chatModel) {
			const store = new DisposableStore();
			this._pendingMessageSubscriptions.set(sessionResource, store);
			store.add(toDisposable(() => this._localSteeringSubmissions.delete(sessionResource)));
			store.add(toDisposable(() => this._remotePendingVariableData.delete(sessionResource)));
			const chatURI = this._chatURIsBySessionResource.get(sessionResource);
			store.add(this._config.connection.onDidAction(envelope => {
				const action = envelope.action;
				if (envelope.channel === chatURI && envelope.origin?.clientId === this._config.connection.clientId && envelope.rejectionReason
					&& action.type === ActionType.ChatPendingMessageSet && action.kind === PendingMessageKind.Steering
					&& this._localSteeringSubmissions.get(sessionResource)?.delete(action.id)) {
					this._logService.warn(`[AgentHost] Steering message rejected: ${envelope.rejectionReason}`);
					this._applyRemotePendingMessages(sessionResource, backendSession);
				}
			}));

			// Hydrate first so the initial outbound diff cannot remove another client's messages.
			this._applyRemotePendingMessages(sessionResource, backendSession);

			store.add(chatModel.onDidChangePendingRequests(() => {
				this._syncPendingMessages(sessionResource, backendSession);
			}));
			this._syncPendingMessages(sessionResource, backendSession);

			const sessionStr = backendSession.toString();
			if (chatURI) {
				if (this._config.retainConsumedSteeringMessages) {
					const handoff = store.add(new AgentHostSteeringMessageHandoff(chatModel, this._ensureChatSubscription(sessionStr, chatURI)));
					this._steeringMessageHandoffs.set(chatURI, handoff);
					store.add(toDisposable(() => this._steeringMessageHandoffs.delete(chatURI)));
				}
				const onRemoteChange = () => this._applyRemotePendingMessages(sessionResource, backendSession);
				store.add(this._ensureSessionSubscription(sessionStr).onDidChange(onRemoteChange));
				store.add(this._ensureChatSubscription(sessionStr, chatURI).onDidChange(onRemoteChange));
			}
			return;
		}

		this._pendingMessageSubscriptions.set(sessionResource, this._chatService.onDidCreateModel(model => {
			if (!isEqual(model.sessionResource, sessionResource)) {
				return;
			}
			this._pendingMessageSubscriptions.deleteAndDispose(sessionResource);
			this._ensurePendingMessageSubscription(sessionResource, backendSession);
		}));
	}

	private _ensureDraftSyncSubscription(sessionResource: URI, backendSession: URI, chatKey: string): void {
		if (this._draftSyncSubscriptions.has(sessionResource)) {
			return;
		}
		const store = new DisposableStore();
		this._draftSyncSubscriptions.set(sessionResource, store);
		this._acquireOrWaitForSession(sessionResource, store).then(async chatModel => {
			if (!chatModel || store.isDisposed) {
				return;
			}
			const chatSubscription = this._ensureChatSubscription(backendSession.toString(), chatKey);
			if (chatSubscription.value === undefined) {
				const cts = new CancellationTokenSource();
				store.add(toDisposable(() => cts.dispose(true)));
				await this._whenSubscriptionHydrated(chatSubscription, cts.token);
			}
			if (store.isDisposed) {
				return;
			}
			const chatState = chatSubscription.value;
			if (!chatState || chatState instanceof Error) {
				throw chatState ?? new Error(`Agent host chat state did not hydrate: ${chatKey}`);
			}
			this._installDraftSync(sessionResource, chatModel, backendSession, chatKey, store);
		}).catch(err => {
			if (!store.isDisposed) {
				this._logService.error(`[AgentHost] Failed to initialize draft sync: ${sessionResource.toString()}`, err);
				this._draftSyncSubscriptions.deleteAndDispose(sessionResource);
			}
		});
	}

	private async _acquireOrWaitForSession(sessionResource: URI, owner: DisposableStore): Promise<IChatModel | undefined> {
		const existing = this._chatService.getSession(sessionResource);
		if (existing) {
			return existing;
		}
		const waitStore = owner.add(new DisposableStore());
		try {
			return await new Promise<IChatModel | undefined>(resolve => {
				waitStore.add(toDisposable(() => resolve(undefined)));
				waitStore.add(this._chatService.onDidCreateModel(model => {
					if (isEqual(model.sessionResource, sessionResource)) {
						resolve(model);
					}
				}));
			});
		} finally {
			waitStore.dispose();
		}
	}

	private _installDraftSync(sessionResource: URI, chatModel: IChatModel, backendSession: URI, chatKey: string, store: DisposableStore): void {
		const inputModel = chatModel.inputModel;
		if (!inputModel) {
			return;
		}
		const delayer = store.add(new Delayer<void>(AgentHostSessionHandler.DRAFT_SYNC_DEBOUNCE_MS));
		const chatSubscription = this._ensureChatSubscription(backendSession.toString(), chatKey);
		const readRemoteDraft = (): Message | undefined => {
			const value = chatSubscription.value;
			return value && !(value instanceof Error) ? value.draft : undefined;
		};
		const draftState = new DraftSyncState(readRemoteDraft());
		const initialInputState = inputModel.state.get();
		const hasLocalDraft = !!initialInputState && initialInputState.origin !== ChatInputStateOrigin.Remote && (
			initialInputState.inputText.length > 0
			|| initialInputState.attachments.length > 0
			|| initialInputState.mode.id !== ChatMode.Agent.id
			|| isInConversationModelChoice(initialInputState.selectedModelReason)
		);
		if (draftState.synced && !hasLocalDraft) {
			this._applyRemoteDraft(inputModel, sessionResource, draftState.synced);
		}
		const inputContent = (state: IChatModelInputState | undefined) => {
			const references = state?.contrib[ChatDynamicVariableModel.ID] as readonly IDynamicVariable[] | undefined;
			const positions = new PositionOffsetTransformer(state?.inputText ?? '');
			return {
				text: state?.inputText ?? '',
				// Parsing adds reference ranges and materializes ordinary references as attachments.
				attachments: state?.attachments.flatMap(attachment => {
					const reference = attachment.range && references?.find(reference => {
						if (reference.id !== attachment.id) {
							return false;
						}
						const range = positions.getOffsetRange(Range.lift(reference.range));
						return range.start === attachment.range?.start && range.endExclusive === attachment.range.endExclusive;
					});
					if (reference && !reference.isAttachmentReference && equals(reference.data, attachment.value) && equals(reference._meta, attachment._meta)) {
						return [];
					}
					return [{ ...attachment, range: reference?.isAttachmentReference ? undefined : attachment.range }];
				}) ?? [],
				mode: state?.mode.id ?? ChatMode.Agent.id,
				references: (references ?? []).map(reference => ({
					...reference,
					fullName: reference.fullName,
					icon: reference.icon,
					modelDescription: reference.modelDescription,
					promptText: reference.promptText,
					isFile: !!reference.isFile,
					isDirectory: !!reference.isDirectory,
					isAttachmentReference: !!reference.isAttachmentReference,
					_meta: reference._meta,
				})).sort((a, b) => Range.compareRangesUsingStarts(a.range, b.range) || a.id.localeCompare(b.id)),
			};
		};
		// The model that a draft with a model that was not chosen keeps: the one the channel holds, or the one a chat
		// with history is meant to run on, when the input shows another in its place until that model is offered again.
		const keptModel = (state: IChatModelInputState | undefined): ModelSelection | undefined => {
			if (draftState.remoteModel) {
				return draftState.remoteModel;
			}
			const intended = inputModel.intendedModel;
			return intended && intended.modelId !== state?.selectedModel?.identifier && chatModel.getRequests().length
				? this._createModelSelection(intended.modelId, intended.configuration)
				: undefined;
		};
		let initialDraft = hasLocalDraft ? this._inputStateToDraft(sessionResource, initialInputState) : undefined;
		const initialModel = initialDraft && !isInConversationModelChoice(initialInputState?.selectedModelReason) ? keptModel(initialInputState) : undefined;
		if (initialDraft && initialModel) {
			initialDraft = { ...initialDraft, model: initialModel };
		}
		let syncedInputState = !hasLocalDraft || equals(draftState.synced, initialDraft)
			? inputModel.state.get()
			: undefined;
		// The last `draft` object seen on the chat channel. Protocol state is
		// immutable, so an identical reference means the draft did not change —
		// letting the listener bail on a reference check instead of a deep
		// compare, which matters because it runs on every chat state change
		// (each streaming delta), not just draft changes.
		let lastRemoteDraft = draftState.synced;
		const syncDraft = (state: IChatModelInputState | undefined): void => {
			if (state?.origin === ChatInputStateOrigin.Remote) {
				return;
			}
			let draft = this._inputStateToDraft(sessionResource, state);
			syncedInputState = state;
			const chosen = isInConversationModelChoice(state?.selectedModelReason);
			// Don't overwrite the channel's model, or the one the chat is meant to run on, with one we only fell back to.
			const model = draft && !chosen ? keptModel(state) : undefined;
			if (draft && model) {
				draft = { ...draft, model };
			}
			if (!draftState.shouldPublish(draft, chosen)) {
				return;
			}

			this._config.connection.dispatch(chatKey, {
				type: ActionType.ChatDraftChanged,
				draft,
			});
		};
		store.add(autorun(reader => {
			const state = inputModel.state.read(reader);
			const delay = this._nextActionPrediction?.isServed(sessionResource) ? NEXT_ACTION_PREDICTION_DRAFT_SYNC_DEBOUNCE_MS : undefined;
			delayer.trigger(() => syncDraft(state), delay).catch(() => { /* delayer disposed */ });
		}));
		store.add(this._flushOnRequest(sessionResource, () => delayer.isTriggered() ? delayer.trigger(() => syncDraft(inputModel.state.get()), 0) : undefined));
		store.add(chatSubscription.onDidChange(() => {
			const remoteDraft = readRemoteDraft();
			if (remoteDraft === lastRemoteDraft) {
				return;
			}
			lastRemoteDraft = remoteDraft;
			if (equals(draftState.synced, remoteDraft)) {
				return;
			}
			const localState = inputModel.state.get();
			const modelChanged = isInConversationModelChoice(localState?.selectedModelReason) && (
				!isInConversationModelChoice(syncedInputState?.selectedModelReason)
				|| !equals(
					this._createModelSelection(syncedInputState?.selectedModel?.identifier, syncedInputState?.modelConfiguration),
					this._createModelSelection(localState?.selectedModel?.identifier, localState?.modelConfiguration),
				)
			);
			// Compare the applied input, not a potentially lossy protocol round trip.
			if (modelChanged || !equals(inputContent(syncedInputState), inputContent(localState))) {
				// Publish the pending local edit with incoming selections, unless this composer changed them too.
				if (remoteDraft) {
					const syncedAgent = draftState.synced?.agent?.uri;
					const takeAgent = remoteDraft.agent?.uri !== syncedAgent && this._inputStateToDraft(sessionResource, localState)?.agent?.uri === syncedAgent;
					const takeModel = !modelChanged && remoteDraft.model !== undefined && !equals(remoteDraft.model, draftState.synced?.model);
					if (takeAgent || takeModel) {
						const remote = this._draftToInputState(sessionResource, remoteDraft);
						const mode = takeAgent ? remote?.mode : undefined;
						const model = takeModel ? remote?.selectedModel : undefined;
						if (mode || model) {
							const selection = {
								...(mode ? { mode } : {}),
								...(model ? {
									selectedModel: { identifier: model.identifier, metadata: model.metadata },
									modelConfiguration: model.modelConfiguration,
									modelConfigurationIsTransient: false,
								} : {}),
							};
							draftState.applyRemote(remoteDraft);
							if (syncedInputState) {
								syncedInputState = { ...syncedInputState, ...selection };
							}
							inputModel.setState(selection);
						}
					}
				}
				return;
			}
			draftState.applyRemote(remoteDraft);
			this._applyRemoteDraft(inputModel, sessionResource, remoteDraft);
			syncedInputState = inputModel.state.get();
		}));
		store.add(toDisposable(() => {
			delayer.cancel();
			syncDraft(inputModel.state.get());
		}));
	}

	/** Applies a remote draft without replacing local input state the protocol does not carry. */
	private _applyRemoteDraft(inputModel: IInputModel, sessionResource: URI, draft: Message | undefined): void {
		if (!draft) {
			inputModel.setState({
				inputText: '',
				selections: [],
				attachments: [],
				contrib: { ...inputModel.state.get()?.contrib, [ChatDynamicVariableModel.ID]: [] },
				origin: ChatInputStateOrigin.Remote,
			});
			return;
		}
		const serializedState = this._draftToInputState(sessionResource, draft);
		if (!serializedState) {
			return;
		}
		const state = reviveSerializableInputState(serializedState);
		const partialState: Partial<IChatModelInputState> = {
			inputText: state.inputText,
			selections: state.selections,
			attachments: state.attachments,
			contrib: { ...inputModel.state.get()?.contrib, ...state.contrib },
			mode: state.mode,
			origin: ChatInputStateOrigin.Remote,
		};
		if (state.selectedModel) {
			partialState.selectedModel = state.selectedModel;
			partialState.modelConfiguration = state.modelConfiguration;
		} else {
			// The draft names a model that is not offered for now. When it is the model the chat is meant to run on, and the
			// input shows another in its place, the input is told so, and keeps waiting for it: told nothing, it takes the
			// model it shows meanwhile for the draft's. An input that still holds the chat's model keeps it, and its settings.
			const intended = inputModel.intendedModel;
			if (intended?.model && intended.modelId === this._toLanguageModelId(sessionResource, draft.model?.id) && inputModel.state.get()?.selectedModel?.identifier !== intended.modelId) {
				partialState.selectedModel = intended.model;
				partialState.modelConfiguration = draft.model?.config ?? intended.configuration;
				partialState.modelConfigurationIsTransient = intended.configurationIsTransient;
			}
		}
		inputModel.setState(partialState);
	}

	private _inputStateToDraft(sessionResource: URI, state: IChatModelInputState | undefined): Message | undefined {
		if (!state) {
			return undefined;
		}
		const model = this._createModelSelection(state.selectedModel?.identifier, state.modelConfiguration);
		const agentUri = [ChatMode.Agent.id, ChatMode.Ask.id, ChatMode.Edit.id].includes(state.mode.id) ? undefined : this._config.connection.resourceUris.toAgentHost(URI.parse(state.mode.id)).toString();
		const references = state.contrib[ChatDynamicVariableModel.ID] as readonly IDynamicVariable[] | undefined;
		const positions = new PositionOffsetTransformer(state.inputText);
		const variables = [...state.attachments];
		for (const reference of references ?? []) {
			const editorRange = Range.lift(reference.range);
			const range = positions.getOffsetRange(editorRange);
			if (range.isEmpty || !Range.equalsRange(positions.getRange(range), editorRange)) {
				continue;
			}
			const attachment = reference.isAttachmentReference ? state.attachments.find(attachment => attachment.id === reference.id) : undefined;
			if (reference.isAttachmentReference && !attachment) {
				continue;
			}
			const part = new ChatRequestDynamicVariablePart(
				range, editorRange, state.inputText.slice(range.start, range.endExclusive), reference.id,
				reference.modelDescription, reference.data, reference.fullName, reference.icon,
				reference.isFile, reference.isDirectory, reference._meta, reference.isAttachmentReference, reference.promptText,
			);
			const variable = attachment ? { ...attachment, range } : part.toVariableEntry();
			const attachmentIndex = variables.findIndex(candidate => candidate.id === variable.id && (
				(attachment && !candidate.range)
				|| (candidate.range?.start === range.start && candidate.range.endExclusive === range.endExclusive
					&& equals(candidate.value, variable.value) && equals(candidate._meta, variable._meta))
			));
			if (attachmentIndex >= 0) {
				variables[attachmentIndex] = variable;
			} else {
				variables.push(variable);
			}
		}
		const attachments = this._variableEntriesToAttachments(variables, sessionResource, state.inputText, false);
		if (!state.inputText && !model && !agentUri && attachments.length === 0) {
			return undefined;
		}
		const previous = this._getSessionState(this._resolveSessionUri(sessionResource).toString(), this._getChatURI(sessionResource))?.draft;
		const metadata = previous?.text === state.inputText ? readAgentMessageRoundTripMetadata(previous) : undefined;
		return {
			...requestMessage(state.inputText, attachments, metadata, false),
			...(model ? { model } : {}),
			...(agentUri ? { agent: { uri: agentUri } } : {}),
		};
	}

	/**
	 * Check if an error is an "authentication required" error.
	 * Checks for the AHP_AUTH_REQUIRED error code when available,
	 * with a message-based fallback for transports that don't preserve
	 * structured error codes (e.g. ProxyChannel).
	 */
	private _isAuthRequiredError(err: unknown): boolean {
		if (err instanceof ProtocolError && err.code === AHP_AUTH_REQUIRED) {
			return true;
		}
		if (err instanceof Error && err.message.includes('Authentication required')) {
			return true;
		}
		return false;
	}

	private _createModelSelection(languageModelIdentifier: string | undefined, modelConfiguration: Record<string, unknown> | undefined): ModelSelection | undefined {
		const rawModelId = this._extractRawModelId(languageModelIdentifier);
		if (!rawModelId) {
			return undefined;
		}

		// Forward model-specific config values as-is. Most pickers produce strings,
		// but a synthesized numeric picker (e.g. the context-size picker, whose enum
		// values are token counts) hands back a number; the protocol `config` bag
		// carries JSON primitives, so the selection survives into it (and is mapped
		// to the SDK context tier by the agent's `getCopilotContextTier`).
		const config: Record<string, JsonPrimitive> = {};
		for (const [key, value] of Object.entries(modelConfiguration ?? {})) {
			if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) {
				config[key] = value;
			}
		}

		return Object.keys(config).length > 0 ? { id: rawModelId, config } : { id: rawModelId };
	}

	private _draftToInputState(sessionResource: URI, draft: Message | undefined): ISerializableChatModelInputState | undefined {
		if (!draft) {
			return undefined;
		}
		const modelId = this._toLanguageModelId(sessionResource, draft.model?.id);
		const metadata = modelId ? this._languageModelsService.lookupLanguageModel(modelId) : undefined;
		const variableData = messageAttachmentsToVariableData(draft.attachments, this._config.connectionAuthority, draft.text, this._config.connection.resourceUris);
		const attachments: IChatRequestVariableEntry[] = [];
		const references: IDynamicVariable[] = [];
		const positions = new PositionOffsetTransformer(draft.text);
		for (const variable of variableData?.variables ?? []) {
			if (!variable.range) {
				attachments.push(variable);
				continue;
			}
			const range = Range.fromPositions(positions.getPosition(variable.range.start), positions.getPosition(variable.range.endExclusive));
			if (range.startLineNumber !== range.endLineNumber) {
				// Without a matching dynamic reference, the composer removes attachments that retain a parsed-reference range.
				attachments.push({ ...variable, range: undefined });
				continue;
			}
			if (variable.kind === 'file' || variable.kind === 'directory' || getAgentHostCompletionReferenceKind(variable)) {
				references.push({
					id: variable.id,
					range,
					fullName: variable.fullName ?? variable.name,
					icon: variable.icon,
					modelDescription: variable.modelDescription,
					isFile: variable.kind === 'file',
					isDirectory: variable.kind === 'directory',
					data: variable.value,
					_meta: variable._meta,
				});
			} else {
				const attachment = { ...variable, range: undefined };
				attachments.push(attachment);
				references.push(toAttachedContextDynamicVariable(attachment, range));
			}
		}
		const cursor = offsetToPosition(draft.text, draft.text.length);
		const draftAgentUri = draft.agent ? URI.parse(draft.agent.uri) : undefined;
		const agent = draftAgentUri && this._customizationService.getCustomAgents(sessionResource).find(agent => isEqual(URI.parse(agent.uri), draftAgentUri));
		return {
			attachments,
			contrib: { [ChatDynamicVariableModel.ID]: references },
			inputText: draft.text,
			mode: {
				id: draft.agent ? this._config.connection.resourceUris.fromAgentHost(URI.parse(draft.agent.uri)).toString() : ChatMode.Agent.id,
				kind: agent && readAgentCustomizationMeta(agent)['vscode.chatMode'] === 'ask' ? ChatModeKind.Ask : ChatModeKind.Agent,
			},
			selectedModel: modelId && metadata ? {
				identifier: modelId,
				metadata,
				...(draft.model?.config ? { modelConfiguration: draft.model.config } : {}),
			} : undefined,
			selections: [{
				selectionStartLineNumber: cursor.lineNumber,
				selectionStartColumn: cursor.column,
				positionLineNumber: cursor.lineNumber,
				positionColumn: cursor.column,
			}],
		};
	}

	/**
	 * Extracts the raw model id from a language-model service identifier.
	 * E.g. "agent-host-copilot:claude-sonnet-4-20250514" → "claude-sonnet-4-20250514".
	 * A foreign extension-host identifier (`${vendor}/${id}`) resolves to the
	 * same model as this host publishes it, or `undefined` when it offers none.
	 */
	private _extractRawModelId(languageModelIdentifier: string | undefined): string | undefined {
		if (!languageModelIdentifier) {
			return undefined;
		}
		const vendors = [this._config.sessionType, ...this._config.modelIdentifierAliases ?? []];
		for (const vendor of vendors) {
			const prefix = vendor + ':';
			if (languageModelIdentifier.startsWith(prefix)) {
				return languageModelIdentifier.substring(prefix.length);
			}
		}
		// A peer chat backed by another agent of this host selects from that agent's models.
		const targetSessionType = this._languageModelsService.lookupLanguageModel(languageModelIdentifier)?.targetChatSessionType;
		if (targetSessionType && languageModelIdentifier.startsWith(targetSessionType + ':')) {
			return languageModelIdentifier.substring(targetSessionType.length + 1);
		}
		// Such a chat keeps naming its model while that model is not offered, as a model router yet to be registered again.
		const { sessionType, provider } = this._config;
		if (sessionType.endsWith(provider)) {
			for (const agent of this._getRootState()?.agents ?? []) {
				const prefix = `${sessionType.slice(0, sessionType.length - provider.length)}${agent.provider}:`;
				if (languageModelIdentifier.startsWith(prefix)) {
					return languageModelIdentifier.substring(prefix.length);
				}
			}
		}
		if (languageModelIdentifier.includes('/')) {
			// Another pool's model, e.g. regular chat's: run it only as this host publishes that same model.
			const metadata = this._languageModelsService.lookupLanguageModel(languageModelIdentifier);
			const equivalent = metadata && findSameModel({ identifier: languageModelIdentifier, metadata }, getRegisteredLanguageModels(this._languageModelsService)
				.filter(model => vendors.some(vendor => model.identifier.startsWith(`${vendor}:`))));
			if (equivalent) {
				return this._extractRawModelId(equivalent.identifier);
			}
			this._logService.warn(`[AgentHost] Dropping foreign model identifier '${languageModelIdentifier}' for session type '${this._config.sessionType}': this host does not offer it.`);
			return undefined;
		}
		return languageModelIdentifier;
	}

	private _toLanguageModelId(sessionResource: URI, rawModelId: string | undefined): string | undefined {
		if (!rawModelId) {
			return undefined;
		}
		const prefix = `${this._getChatModelVendor(sessionResource)}:`;
		return rawModelId.startsWith(prefix) ? rawModelId : `${prefix}${rawModelId}`;
	}

	/**
	 * The language model vendor of the chat `sessionResource` names: its session type, or for a chat backed by another
	 * agent than its session's (e.g. one moved in from a session of that agent), the session type of that agent, whose
	 * models the chat selects from. A chat's turns name raw model ids of its own agent.
	 */
	private _getChatModelVendor(sessionResource: URI): string {
		const sessionType = getChatSessionType(sessionResource);
		if (!sessionType.endsWith(this._config.provider)) {
			return sessionType;
		}
		const chatProvider = this._getOtherAgentChatProvider(sessionResource);
		return chatProvider
			? `${sessionType.slice(0, sessionType.length - this._config.provider.length)}${chatProvider}`
			: sessionType;
	}

	/** The agent backing the chat `sessionResource` names, when its session's catalog advertises another than the session's. */
	private _getOtherAgentChatProvider(sessionResource: URI): string | undefined {
		// A chat is addressed by its fragment or, for a subagent chat, its query parameter: match the backend chat it
		// resolves to against the session's catalog.
		const backendSession = this._resolveSessionUri(sessionResource);
		const state = this._getRawSessionState(backendSession.toString());
		const chat = state && this._getChatURIOrDefault(sessionResource, backendSession, state);
		const chatProvider = chat !== undefined ? state?.chats.find(summary => summary.resource === chat)?.provider : undefined;
		return state && chatProvider && chatProvider !== state.provider ? chatProvider : undefined;
	}

	private _getTurnResponseDetails(sessionResource: URI, backendSession: URI, turn: Turn | undefined): string | undefined {
		const fallbackRawModelId = turn?.message?.model?.id ?? lastTurnModelSelection(this._getSessionState(backendSession.toString()))?.id;
		return turnToResponseDetails(turn, this._createTurnModelLookup(sessionResource, fallbackRawModelId));
	}

	/**
	 * Builds a per-turn model lookup that namespaces raw AHP model ids into
	 * chat-layer language-model ids and resolves human-readable display
	 * names via the registered language-model providers (so the chat UI's
	 * per-response footer can show e.g. "Claude Opus 4.7" instead of the
	 * raw model id). `fallbackRawModelId` is used when a turn's
	 * `usage?.model` is not yet set (e.g. older sessions or turns that
	 * never reported usage).
	 */
	private _createTurnModelLookup(sessionResource: URI, fallbackRawModelId: string | undefined, hideAutoExplainability: boolean | undefined = this._hideAutoExplainability.get()): TurnModelLookup {
		return this._createSelectedTurnModelLookup(sessionResource, fallbackRawModelId, fallbackRawModelId, hideAutoExplainability);
	}

	/** A {@link _createTurnModelLookup} whose reported model ids are read against the model the turn selected, if any. */
	private _createSelectedTurnModelLookup(sessionResource: URI, fallbackRawModelId: string | undefined, selectedRawModelId: string | undefined, hideAutoExplainability: boolean | undefined): TurnModelLookup {
		const resolveRaw = (rawModelId: string | undefined): string | undefined => rawModelId ?? fallbackRawModelId;
		// Dropping a BYOK model's provider is the Copilot runtime's convention; any other agent's reported id is taken as reported.
		const selectedCopilotByokModelId = selectedRawModelId && isByokLmAgentModelId(selectedRawModelId)
			&& (this._getOtherAgentChatProvider(sessionResource) ?? this._config.provider) === COPILOT_CLI_AGENT_PROVIDER_ID ? selectedRawModelId : undefined;
		const reported = (rawModelId: string | undefined) => resolveByokLmReportedModelId(rawModelId, selectedCopilotByokModelId);
		// Try the raw billed id and its dots-normalised form (slug mismatch:
		// `claude-sonnet-4-6` → `.6`) before falling back to the picked model.
		const lookupRawModel = (rawModelId: string | undefined): { identifier: string; model: ILanguageModelChatMetadata; resolvedFromRaw: true } | undefined => {
			const normalizedRaw = rawModelId?.replace(/-(\d+)$/, '.$1');
			for (const candidate of [rawModelId, normalizedRaw !== rawModelId ? normalizedRaw : undefined]) {
				const modelId = this._toLanguageModelId(sessionResource, candidate);
				if (!modelId) { continue; }
				const model = this._languageModelsService.lookupLanguageModel(modelId);
				if (model) { return { identifier: modelId, model, resolvedFromRaw: true }; }
			}
			return undefined;
		};
		const lookupModel = (rawModelId: string | undefined): { identifier: string; model: ILanguageModelChatMetadata; resolvedFromRaw: boolean } | undefined => {
			const rawModel = lookupRawModel(rawModelId);
			if (rawModel) {
				return rawModel;
			}
			const fallbackModelId = this._toLanguageModelId(sessionResource, fallbackRawModelId);
			if (fallbackModelId) {
				const model = this._languageModelsService.lookupLanguageModel(fallbackModelId);
				if (model) { return { identifier: fallbackModelId, model, resolvedFromRaw: false }; }
			}
			return undefined;
		};
		// Folds a routed pick back to Auto when explainability is hidden, so every
		// readout tells the same story.
		const resolveBilledModel = (rawModelId: string | undefined, usage: UsageInfo | undefined, responseModelId?: string) => {
			// Keyed off the reported routing decision so restored history only
			// rewrites turns that actually used Auto.
			const routed = !!readUsageInfoMeta(usage).autoModeResolved;
			const billedId = responseModelId ?? (routed && hideAutoExplainability ? AUTO_RAW_MODEL_ID : reported(rawModelId));
			return { billedId, resolved: responseModelId ? lookupRawModel(responseModelId) : lookupModel(billedId) };
		};
		const displayName = (resolved: { identifier: string; model: ILanguageModelChatMetadata }) => {
			const model = { identifier: resolved.identifier, metadata: resolved.model };
			return getLanguageModelDisplayNameWithSubscriptionSource(model, getLanguageModelDisplayNameWithProvider(model, this._languageModelsService));
		};
		// A Copilot HydraFusion model is one of Copilot Fusion's effort levels; without its published row, it still reads as Fusion.
		// Model ids are provider-scoped, so another provider's model of the same name keeps its own id.
		const isCopilotFusionTier = (rawModelId: string | undefined) => this._config.provider === COPILOT_CLI_AGENT_PROVIDER_ID && isCopilotHydraFusionModelId(rawModelId);
		const fusionModelName = (rawModelId: string) => localize({ key: 'agentHost.fusionTierResponseModelFallback', comment: ['{0} is an effort level of Copilot Fusion, e.g. Max'] }, "Copilot Fusion {0}", getFusionAutoModeTierLabel(rawModelId));
		// Whether this chat's Auto is presented as Copilot Fusion, as its host advertised.
		const isAutoFusion = () => !!lookupRawModel(AUTO_RAW_MODEL_ID)?.model.autoModelFusion;
		// On-device attribution: what actually ran, from the turn's usage, named from host status.
		const localTurn = (usage: UsageInfo | undefined) => this._localModels.getTurnPresentation(usage, fallbackRawModelId, rawModelId => {
			const resolved = lookupRawModel(rawModelId);
			return resolved && displayName(resolved);
		}, hideAutoExplainability, isAutoFusion());
		const lookup: TurnModelLookup = {
			forTurn: selected => selected === selectedRawModelId ? lookup : this._createSelectedTurnModelLookup(sessionResource, selected ?? fallbackRawModelId, selected, hideAutoExplainability),
			toLanguageModelId: (rawModelId) => this._toLanguageModelId(sessionResource, resolveRaw(rawModelId)),
			isFusionModel: rawModelId => this._config.provider === COPILOT_CLI_AGENT_PROVIDER_ID && isCopilotHydraFusionModelId(rawModelId),
			toActualModelId: rawModelId => lookupRawModel(reported(rawModelId))?.identifier ?? this._toLanguageModelId(sessionResource, reported(rawModelId)),
			toModelDisplayName: rawModelId => lookupRawModel(reported(rawModelId))?.model.name ?? this._localModels.getDisplayName(rawModelId) ?? (isCopilotFusionTier(rawModelId) ? fusionModelName(rawModelId) : undefined),
			toResponseDetails: (rawModelId, usage, responseModelId) => {
				const local = responseModelId ? undefined : localTurn(usage);
				if (local) {
					return formatTurnResponseDetails({ name: local.name, pricing: local.pricing }, undefined, usage);
				}
				const { billedId, resolved } = resolveBilledModel(rawModelId, usage, responseModelId);
				// resolvedFromRaw=false means we fell back to the picked model; surface billedModelId so
				// e.g. an "Auto" pick reads "Auto (raptor-mini)".
				const billedModelId = resolved && !resolved.resolvedFromRaw ? billedId : undefined;
				const isFusionTier = isCopilotFusionTier(responseModelId);
				const fusion = isFusionTier ? lookupRawModel(AUTO_RAW_MODEL_ID) : undefined;
				const fusionTier = fusion && responseModelId ? getFusionTierLabel(fusion.model, responseModelId) : undefined;
				// Token prices are model rates, not the credits consumed by this turn.
				const pricing = resolved?.model.multiplierNumeric !== undefined ? resolved.model.pricing : undefined;
				const responseModel = fusion && fusionTier ? {
					name: localize({ key: 'agentHost.fusionTierResponseModel', comment: ['{0} is the routing model, e.g. Copilot Fusion, and {1} its tier, e.g. Max'] }, "{0} {1}", displayName(fusion), fusionTier),
					pricing,
				} : resolved ? {
					name: displayName(resolved),
					pricing,
				} : isFusionTier && responseModelId ? { name: fusionModelName(responseModelId) } : undefined;
				return formatTurnResponseDetails(responseModel, billedModelId, usage);
			},
			toBilledModelInfo: usage => {
				const runtimeModelConfiguration = readAgentRuntimeModelConfiguration(usage);
				const localBilled = localTurn(usage)?.billed;
				if (localBilled) {
					// A fallback bills to the cloud model that answered, not the `-local` id Auto chose.
					const known = lookupRawModel(localBilled.rawModelId);
					const localModelId = known?.identifier ?? this._toLanguageModelId(sessionResource, localBilled.rawModelId);
					return localModelId ? { modelId: localModelId, modelName: known ? displayName(known) : localBilled.name, ...(runtimeModelConfiguration ? { runtimeModelConfiguration } : {}) } : undefined;
				}
				// Auto names the model it picked, which is the one worth showing.
				const chosenModel = readUsageInfoMeta(usage).autoModeResolved?.chosenModel;
				const { billedId, resolved } = resolveBilledModel(chosenModel ?? usage?.model, usage);
				const knownModel = resolved && (resolved.resolvedFromRaw || !billedId) ? resolved : undefined;
				const modelId = knownModel?.identifier ?? this._toLanguageModelId(sessionResource, billedId ?? fallbackRawModelId);
				const rawBilledId = billedId ?? fallbackRawModelId;
				const modelName = knownModel ? displayName(knownModel) : rawBilledId && isCopilotFusionTier(rawBilledId) ? fusionModelName(rawBilledId) : rawBilledId;
				return modelId && modelName ? { modelId, modelName, ...(runtimeModelConfiguration ? { runtimeModelConfiguration } : {}) } : undefined;
			},
			toAutoModeResolution: (usage, settlesPendingRow, previousRouted, decision) => {
				const routed = readUsageInfoMeta(usage).modelRouted;
				if (routed) {
					// A chat keeps its route when the route moves to another model, such as a family's newer version or a fallback.
					const switchedFrom = routed.kept && previousRouted && previousRouted.chosenModel !== routed.chosenModel ? previousRouted.chosenModel : routed.switchedFrom;
					const kept = routed.kept && !switchedFrom;
					// A turn with no effort ran on its model's default.
					const effortChangedFrom = kept && previousRouted && previousRouted.effort !== routed.effort ? { effort: previousRouted.effort } : undefined;
					// A turn that stayed on its model and effort has nothing new to report, but a row already showing "picking a model" still has to settle, and a decision still has its chat to open.
					if (kept && !effortChangedFrom && !settlesPendingRow && !decision) {
						return undefined;
					}
					const routedModel = lookupRawModel(routed.chosenModel);
					const previousModel = switchedFrom ? lookupRawModel(switchedFrom) : undefined;
					return {
						kind: 'autoModeResolution',
						resolved: { id: routed.chosenModel, name: routedModel ? displayName(routedModel) : routed.chosenModel },
						router: routed.routerLabel ?? routed.router,
						// Copilot Fusion as a router's fallback is known by its own name, which the model has.
						...(routed.routeName && routed.routeName !== MODEL_ROUTER_FUSION_FALLBACK ? { routeName: routed.routeName } : {}),
						preference: routed.preference,
						effort: routed.effort,
						...(routed.contextTokens ? { contextSize: routed.contextTokens } : {}),
						switchedFrom: switchedFrom && (previousModel ? displayName(previousModel) : switchedFrom),
						defaulted: routed.defaulted,
						kept: kept || undefined,
						...(effortChangedFrom ? { effortChangedFrom } : {}),
						...(decision ? { decisionChat: decision.chat, decisionRequestId: decision.turnId } : {}),
					};
				}
				if (isModelRouterModelId(fallbackRawModelId)) {
					// The router's picker row carries its display name.
					return { kind: 'autoModeResolution', router: lookupRawModel(fallbackRawModelId)?.model.name ?? modelRouterNameFromModelId(fallbackRawModelId) };
				}
				const resolution = readUsageInfoMeta(usage).autoModeResolved;
				const isAutoTurn = fallbackRawModelId === AUTO_RAW_MODEL_ID || !!resolution;
				// Also suppressed while the treatment is unknown; see the field.
				if (!isAutoTurn || hideAutoExplainability !== false) {
					return undefined;
				}
				if (!resolution) {
					// Router has not answered yet; Fusion's HydraFusion tiers never do.
					return lookupModel(fallbackRawModelId)?.model.autoModelFusion ? undefined : { kind: 'autoModeResolution' };
				}
				const fusion = isAutoFusion() ? { fusion: true } : {};
				const localRouted = localTurn(usage)?.routed;
				if (localRouted) {
					return { kind: 'autoModeResolution', resolved: localRouted, ...fusion };
				}
				const resolved = lookupRawModel(resolution.chosenModel);
				// Named the same way as the footer, so the two agree.
				const name = resolved && displayName(resolved);
				const resolutionPart = usageInfoToAutoModeResolution(usage, name);
				return resolutionPart && { ...resolutionPart, ...fusion };
			},
		};
		return lookup;
	}

	private _resolveRequestedWorkingDirectory(sessionResource: URI): URI | undefined {
		const configured = this._config.resolveWorkingDirectory?.(sessionResource);
		if (configured === null) {
			return undefined;
		}
		return configured
			?? this._newSessionFolderService?.getFolder(sessionResource)
			?? this._workingDirectoryResolver?.resolve(sessionResource)
			?? this._newSessionFolderService?.getDefaultFolder()
			?? this._workspaceContextService.getWorkspace().folders[0]?.uri;
	}

	private _getSensitiveEditLocations(sessionResource: URI): readonly IChatSensitiveEditLocation[] {
		return mergeChatSensitiveEditLocations(...this._resolveSessionWorkingDirectoryRoots(sessionResource).map(resource => {
			const overrides = { resource };
			return getChatSensitiveEditLocations(
				this._configurationService.getValue<unknown>(ChatHookFilesLocationsSettingId, overrides),
				this._configurationService.getValue<unknown>(ChatAgentFilesLocationsSettingId, overrides),
				this._configurationService.getValue<unknown>(ChatAgentSkillsLocationsSettingId, overrides),
			);
		}));
	}

	private _getNewSessionSensitiveEditLocationsConfig(sessionKey: string, sessionResource: URI): Record<string, readonly IChatSensitiveEditLocation[]> {
		const desired = this._getSensitiveEditLocations(sessionResource);
		this._assertedSensitiveEditLocations.set(sessionKey, desired);
		return desired.length > 0 ? { [SessionConfigKey.SensitiveEditLocations]: desired } : {};
	}

	/**
	 * The sensitive-edit locations to assert before a turn of an existing session, from its live state. Other clients of
	 * the session can compute different locations from their settings: on its first turn, or once its settings change, this
	 * client sets exactly its own; otherwise it only adds those missing, so that it never drops another client's.
	 */
	private _getSensitiveEditLocationsUpdate(sessionKey: string, sessionResource: URI, fallbackState: SessionState | undefined): Record<string, readonly IChatSensitiveEditLocation[]> {
		const key = SessionConfigKey.SensitiveEditLocations;
		const desired = this._getSensitiveEditLocations(sessionResource);
		const current = (this._getRawSessionState(sessionKey) ?? fallbackState)?.config?.values[key];
		const asserted = this._assertedSensitiveEditLocations.get(sessionKey);
		this._assertedSensitiveEditLocations.set(sessionKey, desired);
		const next = asserted && equals(asserted, desired) ? mergeChatSensitiveEditLocations(readChatSensitiveEditLocations(current), desired) : desired;
		return equals(current, next) || (current === undefined && next.length === 0) ? {} : { [key]: next };
	}

	/** `undefined` is preserved for createSession to let the host choose its working directories. */
	private _resolveRequestedWorkingDirectories(sessionResource: URI): readonly URI[] | undefined {
		const primary = this._resolveRequestedWorkingDirectory(sessionResource);
		// A session created in several folders names them, its working directory first. The trust gate before the
		// session is created reads them here too.
		const creation = this._resolveSessionCreation(sessionResource);
		if (primary && creation && creation.workingDirectories.length > 1 && isEqual(creation.workingDirectories[0], primary)) {
			return this._hostAddressableWorkingDirectories(creation.workingDirectories);
		}
		return this._hostAddressableWorkingDirectories(
			computeWorkingDirectories(primary, this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri), this._getRootState(), this._config.provider)
		);
	}

	private _resolveSessionCreation(sessionResource: URI): IAgentHostSessionCreation | undefined {
		// Optional call: partial resolvers registered by other session types may not implement it
		return this._isNewSessionResource(sessionResource) ? this._workingDirectoryResolver.resolveCreation?.(sessionResource) : undefined;
	}

	/** Matches the sessions provider's quick-chat and user-folder customization scopes. */
	private _resolveCustomizationScopeRoots(sessionResource: URI): readonly URI[] {
		const backendSession = this._resolveSessionUri(sessionResource);
		const state = this._getRawSessionState(backendSession.toString());
		if (readSessionWorkspaceless(state?._meta)) {
			return [];
		}
		const scratchFolders = readSessionScratchFolders(state?._meta).map(folder => this._config.connection.resourceUris.fromAgentHost(URI.parse(folder)));
		return this._resolveSessionWorkingDirectoryRoots(sessionResource)
			.filter(folder => !scratchFolders.some(scratch => isEqual(folder, scratch)));
	}

	/** Drop directories the host cannot address unless the local provider can read them back from this client. */
	private _hostAddressableWorkingDirectories(directories: readonly URI[] | undefined): readonly URI[] | undefined {
		const defaultDirectory = this._config.connection.initializeResult.get()?.defaultDirectory;
		if (!directories?.length || !defaultDirectory) {
			return directories;
		}
		const hostScheme = URI.isUri(defaultDirectory) ? URI.revive(defaultDirectory).scheme : URI.parse(defaultDirectory).scheme;
		const supportsVirtualWorkingDirectories = !this._environmentService.isSessionsWindow
			&& this._config.connection.clientConnectionKind === AgentHostClientConnectionKind.Local
			&& this._config.provider === COPILOT_CLI_AGENT_PROVIDER_ID;
		const addressable = directories.filter(directory => {
			const hostDirectory = this._config.connection.resourceUris.toAgentHost(directory);
			return hostDirectory.scheme === hostScheme || (supportsVirtualWorkingDirectories && isVirtualResource(hostDirectory));
		});
		if (addressable.length === directories.length) {
			return directories;
		}
		this._logService.warn(`[AgentHost] Host addresses '${hostScheme}' working directories; dropping ${directories.length - addressable.length} that it cannot use.`);
		return addressable.length > 0 ? addressable : undefined;
	}

	/**
	 * Scope roots always describe a concrete customization lookup. This differs
	 * from `_resolveRequestedWorkingDirectories`: its `undefined` is protocol
	 * meaningful and lets the host choose working directories for createSession.
	 *
	 * An existing session's roots are fixed at creation and persisted in its
	 * state, so they are read from there rather than recomputed from the current
	 * workspace — otherwise a single-folder session opened inside a multi-root
	 * workspace would pick up the other workspace folders. New sessions have no
	 * state yet, so they fall back to the workspace-derived set they will be
	 * created with.
	 */
	private _resolveSessionWorkingDirectoryRoots(sessionResource: URI): readonly URI[] {
		if (!this._isNewSessionResource(sessionResource)) {
			const own = this._existingSessionWorkingDirectories(sessionResource);
			// An empty set is meaningful (a workspace-less session), so only a
			// missing (`undefined`) result falls back to the workspace-derived set.
			if (own !== undefined) {
				return own;
			}
		}
		return this._resolveRequestedWorkingDirectories(sessionResource) ?? [];
	}

	/**
	 * The working directories an already-created session was started with, read
	 * from its authoritative (hydrated) state.
	 *
	 * Returns `undefined` when the session's working directories are absent — no
	 * hydrated state yet, or a session that inherits its directories — so callers
	 * fall back to the workspace-derived set. An explicit empty set is
	 * authoritative and returned as `[]`: a workspace-less session must not
	 * inherit the current workspace's roots. This mirrors the host-side
	 * `undefined` (inherit) vs `[]` (explicitly none) distinction.
	 */
	private _existingSessionWorkingDirectories(sessionResource: URI): readonly URI[] | undefined {
		const backendSession = this._resolveSessionUri(sessionResource);
		const dirs = this._getRawSessionState(backendSession.toString())?.workingDirectories;
		if (dirs === undefined) {
			return undefined;
		}
		// Share client-space scope identities with the sessions provider.
		return dirs.map(directory => this._config.connection.resourceUris.fromAgentHost(typeof directory === 'string' ? URI.parse(directory) : directory));
	}

	/**
	 * Resolves persisted workspace-trust roots, excluding a quick chat's internal scratch directory but not any added folders.
	 * New sessions and unresolved persisted roots fall back to the requested/workspace folders.
	 */
	private async _resolveSessionTrustFolders(sessionResource: URI, token: CancellationToken): Promise<{ readonly folders: readonly URI[]; readonly workspaceFile?: URI } | undefined> {
		if (!this._isNewSessionResource(sessionResource)) {
			// Read the authoritative session state once — prefer already-hydrated
			// handler-level state, otherwise the eager/connection-level state — so
			// the workspace-less marker and the persisted folders come from the same
			// snapshot, and the gate checks the session's real persisted folders, not
			// the current workspace (which, if it happens to be trusted, would
			// otherwise let an untrusted persisted folder resume without consent).
			const backendSession = this._resolveSessionUri(sessionResource);
			let state = this._getRawSessionState(backendSession.toString());
			if (state?.workingDirectories === undefined) {
				state = await this._readEagerlyCreatedSessionState(backendSession, token) ?? state;
			}
			if (state && (readSessionWorkspaceless(state._meta) || state.workingDirectories !== undefined)) {
				// Persisted folders are host URIs; map them to client space so a remote host's folders aren't gated as local ones.
				return this._withSavedWorkspaceFile(await resolveAgentHostSessionTrustFolders(state, this._workspaceTrustManagementService, resource => this._config.connection.resourceUris.fromAgentHost(resource)), state._meta);
			}
		}
		return this._withSavedWorkspaceFile(this._resolveRequestedWorkingDirectories(sessionResource) ?? [], this._resolveSessionCreation(sessionResource)?.metadata);
	}

	/** The folders and, as an editor window trusts a workspace, the saved workspace file the session is created in, unless the Agents window owns it. */
	private _withSavedWorkspaceFile(folders: readonly URI[] | undefined, meta: Record<string, unknown> | undefined): { readonly folders: readonly URI[]; readonly workspaceFile?: URI } | undefined {
		if (!folders) {
			return undefined;
		}
		const recorded = readSessionMultiRootMetadata(meta)?.workspaceFile;
		// Recorded in the host's URI space, as the folders are
		const workspaceFile = recorded ? this._config.connection.resourceUris.fromAgentHost(URI.parse(recorded)) : undefined;
		return { folders, workspaceFile: workspaceFile && isSessionWorkspaceFileTrustRequired(workspaceFile, this._environmentService) ? workspaceFile : undefined };
	}

	/**
	 * Ensures every local (file-scheme) folder the agent will run in is trusted
	 * before a session is spawned; returns `false` if the user declines any. Trust
	 * is checked for all folders in parallel and only untrusted folders are prompted
	 * for, one at a time.
	 */
	private async _ensureFoldersTrusted(folders: readonly URI[], workspaceFile: URI | undefined, onInteractionRequired: () => void): Promise<boolean> {
		const message = localize('agentHost.workspaceTrust', "AI features are currently only supported in trusted workspaces.");
		const localFolders = folders.filter(folder => folder.scheme === Schemas.file);
		const localWorkspaceFile = workspaceFile?.scheme === Schemas.file ? workspaceFile : undefined;
		if (localFolders.length === 0 && !localWorkspaceFile) {
			if (!this._workspaceTrustManagementService.isWorkspaceTrusted()) {
				onInteractionRequired();
			}
			return !!await this._workspaceTrustRequestService.requestWorkspaceTrust({ message });
		}

		// Check every folder's trust in parallel so an already-trusted session (the
		// common case) returns immediately without prompting or sequential awaits.
		const trustInfos = await Promise.all([...localFolders, ...localWorkspaceFile ? [localWorkspaceFile] : []].map(uri => this._workspaceTrustManagementService.getUriTrustInfo(uri)));
		const untrustedFolders = localFolders.filter((_, index) => !trustInfos[index].trusted);
		const isWorkspaceFileUntrusted = !!localWorkspaceFile && !trustInfos[localFolders.length].trusted;
		if (untrustedFolders.length === 0 && !isWorkspaceFileUntrusted) {
			return true;
		}

		// In Agents mode the chat is an agent session: its folders are asked for by name, all in one dialog, as a new
		// session asks for them, also those of the window's workspace. Those are trusted with the saved workspace file the
		// window shows them in, as trusting the workspace would trust them.
		if (this._agentsModeService.isActive) {
			const shownWorkspaceFile = this._workspaceContextService.getWorkspace().configuration;
			const sessionWorkspaceFile = localWorkspaceFile ?? (shownWorkspaceFile?.scheme === Schemas.file && isSessionWorkspaceFileTrustRequired(shownWorkspaceFile, this._environmentService)
				&& untrustedFolders.some(folder => this._workspaceContextService.getWorkspaceFolder(folder)) ? shownWorkspaceFile : undefined);
			const uri = untrustedFolders[0] ?? sessionWorkspaceFile;
			if (uri) {
				onInteractionRequired();
				return !!await this._workspaceTrustRequestService.requestResourcesTrust({ uri, uris: untrustedFolders, workspaceFile: sessionWorkspaceFile, ...getSessionFoldersTrustMessages() });
			}
		}

		// A folder in the open workspace is gated via whole-workspace trust (matching
		// extension-host chat); the others are asked for together, in one request.
		const workspaceFolders = untrustedFolders.filter(folder => this._workspaceContextService.getWorkspaceFolder(folder));
		const otherFolders = untrustedFolders.filter(folder => !this._workspaceContextService.getWorkspaceFolder(folder));
		if (workspaceFolders.length) {
			if (!this._workspaceTrustManagementService.isWorkspaceTrusted()) {
				onInteractionRequired();
			}
			if (!await this._workspaceTrustRequestService.requestWorkspaceTrust({ message })) {
				return false;
			}
		}
		// The saved workspace file is trusted with them, as an editor window trusts a workspace
		const uri = otherFolders[0] ?? (isWorkspaceFileUntrusted ? localWorkspaceFile : undefined);
		if (uri) {
			onInteractionRequired();
			return !!await this._workspaceTrustRequestService.requestResourcesTrust({ uri, uris: otherFolders, workspaceFile: localWorkspaceFile, message });
		}
		return true;
	}

	private _convertVariablesToAttachments(variables: readonly IChatRequestVariableEntry[], sessionResource: URI, message: string): MessageAttachment[] {
		const attachments = this._variableEntriesToAttachments(variables, sessionResource, message);
		const explicitCount = attachments.length;
		this._appendActiveEditorAttachments(attachments, variables, sessionResource, message);
		if (attachments.length !== explicitCount) {
			this._logService.trace(`[AgentHost] Forwarded ${attachments.length - explicitCount} active editor attachment(s); ${attachments.length} total`);
		}
		return attachments;
	}

	/**
	 * Forward the active editor (which the suggested-context flow omits in agent mode) as ambient context, deduped
	 * against files the user attached explicitly. Gated on
	 * {@link ChatConfiguration.ImplicitContextActiveEditor} (on by default, off in the Agents window).
	 * Unsaved handling lives in {@link _convertVariableToAttachment}.
	 */
	private _appendActiveEditorAttachments(attachments: MessageAttachment[], variables: readonly IChatRequestVariableEntry[], sessionResource: URI, message: string): void {
		if (!this._configurationService.getValue<boolean>(ChatConfiguration.ImplicitContextActiveEditor)) {
			return;
		}
		const implicitContext = this._chatWidgetService.getWidgetBySessionResource(sessionResource)?.input.implicitContext;
		if (!implicitContext) {
			return;
		}
		// Key on source entries (not produced attachments) so inlined unsaved buffers (no URI) still dedupe.
		const existingKeys = new Set<string>();
		for (const v of variables) {
			const key = this._fileEntryDedupeKey(v, sessionResource);
			if (key) {
				existingKeys.add(key);
			}
		}
		// Backends that read files from disk can't see an untitled buffer, so don't forward it as a
		// broken path unless we inline its live text below.
		const skipUntitled = !this._backendInlinesUnsavedEditors();
		for (const entry of implicitContext.values) {
			if (entry.value === undefined) {
				continue;
			}
			if (entry.uri?.scheme === Schemas.vscodeBrowser) {
				continue;
			}
			if (skipUntitled && entry.uri?.scheme === Schemas.untitled) {
				continue;
			}
			const key = this._fileEntryDedupeKey(entry, sessionResource);
			let forwardEntry = true;
			if (key) {
				if (existingKeys.has(key)) {
					forwardEntry = false;
				} else {
					existingKeys.add(key);
				}
			}
			if (forwardEntry) {
				const attachment = this._convertVariableToAttachment(entry, sessionResource, message);
				if (!Array.isArray(attachment) && attachment) {
					attachments.push(attachment);
				}
			}
			// The source may already be explicit context, but its output is a separate resource.
			this._appendNotebookCellOutputAttachment(attachments, entry, existingKeys);
		}
	}

	/** Add the stored outputs for an active notebook cell as a virtual JSON document. */
	private _appendNotebookCellOutputAttachment(attachments: MessageAttachment[], entry: IChatRequestVariableEntry, existingKeys: Set<string>): void {
		const value = entry.value;
		const uri = isLocation(value) ? value.uri : (value instanceof URI ? value : undefined);
		const cell = uri ? CellUri.parse(uri) : undefined;
		if (!cell) {
			return;
		}
		const outputUri = CellUri.generateCellPropertyUri(cell.notebook, cell.handle, Schemas.vscodeNotebookCellOutput);
		const outputKey = this._attachmentDedupeKey(outputUri.toString());
		if (existingKeys.has(outputKey)) {
			return;
		}
		existingKeys.add(outputKey);
		attachments.push({
			type: MessageAttachmentKind.Resource,
			uri: this._config.connection.resourceUris.toAgentHost(outputUri).toString(),
			label: `${entry.name} output.json`,
			displayKind: 'document',
		});
	}

	/** Dedupe identity for a file/implicit entry: rebased URI, suffixed with the range for a selection. */
	private _fileEntryDedupeKey(entry: IChatRequestVariableEntry, sessionResource: URI): string | undefined {
		if (entry.kind !== 'file' && entry.kind !== 'implicit') {
			return undefined;
		}
		const value = entry.value;
		const uri = isLocation(value) ? value.uri : (value instanceof URI ? value : undefined);
		if (!uri) {
			return undefined;
		}
		const selection = this._entrySelection(entry);
		return this._attachmentDedupeKey(this._rebaseAttachmentUri(uri, sessionResource).toString(), selection);
	}

	/** The selection range carried by a file/implicit entry, or `undefined` for whole-document references. */
	private _entrySelection(entry: IChatRequestVariableEntry): MessageEmbeddedResourceAttachment['selection'] {
		const location = this._entrySelectionLocation(entry);
		return location ? { range: this._toTextRange(location.range) } : undefined;
	}

	/** Dedupe identity: the bare URI for a whole document, suffixed with the range for a selection. */
	private _attachmentDedupeKey(uri: string, selection?: MessageResourceAttachment['selection']): string {
		if (!selection) {
			return uri;
		}
		const { start, end } = selection.range;
		return `${uri}#${start.line}:${start.character}-${end.line}:${end.character}`;
	}

	/** Backends that read files from disk need unsaved editor content embedded in attachments. */
	private _backendInlinesUnsavedEditors(): boolean {
		return isCopilotAgentHostProvider(this._config.provider) || this._config.provider === CODEX_AGENT_PROVIDER_ID;
	}

	/** A resource is unsaved when it's untitled or a saved file with in-memory (dirty) changes. */
	private _isUnsavedResource(uri: URI): boolean {
		return uri.scheme === Schemas.untitled || this._workingCopyService.isDirty(uri);
	}

	/**
	 * Inline the live (in-memory) text of an unsaved editor as an embedded resource so a path-reading backend still
	 * gets current content, preserving the entry's selection, range and `_meta`. Selection entries inline only the
	 * selected text; whole-document entries inline the full buffer. Returns `undefined` when no loaded text model is
	 * available or the inlined text exceeds {@link MAX_INLINED_UNSAVED_EDITOR_BYTES}.
	 */
	private _buildUnsavedEditorAttachment(uri: URI, v: IChatRequestVariableEntry, range: MessageAttachment['range']): MessageAttachment | undefined {
		const model = this._modelService.getModel(uri);
		if (!model) {
			return undefined;
		}
		const text = this._getUnsavedEditorAttachmentText(model, this._entryModelSelectionRange(v));
		const buffer = text === undefined ? undefined : VSBuffer.fromString(text);
		if (!buffer || buffer.byteLength > MAX_INLINED_UNSAVED_EDITOR_BYTES) {
			this._logService.trace(`[AgentHost] Skipping inline of unsaved editor ${uri.toString()}: exceeds ${MAX_INLINED_UNSAVED_EDITOR_BYTES} byte cap`);
			return undefined;
		}
		const selection = this._entrySelection(v);
		const sourceUri = this._toHostSourceFileUri(uri);
		const meta = sourceUri ? { ...v._meta, ...toAttachmentSourceUriMeta(sourceUri) } : v._meta;
		const attachment: MessageEmbeddedResourceAttachment = {
			type: MessageAttachmentKind.EmbeddedResource,
			label: v.name,
			displayKind: selection ? 'selection' : 'document',
			data: encodeBase64(buffer),
			contentType: 'text/plain',
		};
		if (selection) {
			attachment.selection = selection;
		}
		if (range) {
			attachment.range = range;
		}
		if (meta) {
			attachment._meta = meta;
		}
		return attachment;
	}

	/**
	 * The inline text to send for an unsaved editor: the selected text for a selection, else the whole buffer. Uses the
	 * model length APIs so an over-cap buffer is skipped (returns `undefined`) without ever being materialized.
	 */
	private _getUnsavedEditorAttachmentText(model: ITextModel, range: IRange | undefined): string | undefined {
		if (range) {
			const selection = model.validateRange(range);
			const selectionLength = model.getValueLengthInRange(selection);
			if (selectionLength > 0) {
				return selectionLength > MAX_INLINED_UNSAVED_EDITOR_BYTES ? undefined : model.getValueInRange(selection);
			}
		}
		return model.getValueLength() > MAX_INLINED_UNSAVED_EDITOR_BYTES ? undefined : model.getValue();
	}

	/** The editor range of a file/implicit selection entry, used to slice the live model; `undefined` otherwise. */
	private _entryModelSelectionRange(entry: IChatRequestVariableEntry): IRange | undefined {
		return this._entrySelectionLocation(entry)?.range;
	}

	/** The {@link Location} of a file/implicit entry that represents a selection, or `undefined` for whole documents. */
	private _entrySelectionLocation(entry: IChatRequestVariableEntry): Location | undefined {
		const value = entry.value;
		const isSelectionEntry = (entry.kind === 'file' || (entry.kind === 'implicit' && entry.isSelection)) && isLocation(value);
		return isSelectionEntry ? value as Location : undefined;
	}

	private _variableEntriesToAttachments(variables: readonly IChatRequestVariableEntry[], sessionResource: URI, messageText?: string, materializePastes = true): MessageAttachment[] {
		const attachments: MessageAttachment[] = [];
		for (const v of variables) {
			const attachment = this._convertVariableToAttachment(v, sessionResource, messageText, materializePastes);
			if (Array.isArray(attachment)) {
				attachments.push(...attachment);
			} else if (attachment) {
				attachments.push(attachment);
			}
		}
		if (attachments.length > 0) {
			this._logService.trace(`[AgentHost] Converted ${attachments.length} attachments from ${variables.length} explicit variables`);
		}
		return attachments;
	}

	private _convertVariableToAttachment(v: IChatRequestVariableEntry, sessionResource: URI, messageText: string | undefined, materializePastes = true): MessageAttachment | MessageAttachment[] | undefined {
		if (v.kind === 'generic' && isLocation(v.value) && !readAttachmentDetail(v)) {
			v = { ...v, kind: 'file', name: v.fullName ?? v.name };
		}
		const referenceRange = this._toAttachmentReferenceRange(messageText, v.range);
		// Copilot agents and Codex can't read unsaved content from disk, so inline the live buffer; drop unreadable schemes.
		if ((v.kind === 'file' || v.kind === 'implicit') && this._backendInlinesUnsavedEditors()) {
			const uri = isLocation(v.value) ? v.value.uri : (v.value instanceof URI ? v.value : undefined);
			if (uri && this._isUnsavedResource(uri)) {
				const embedded = this._buildUnsavedEditorAttachment(uri, v, referenceRange);
				if (embedded) {
					return embedded;
				}
				if (uri.scheme !== Schemas.file) {
					return undefined;
				}
			}
		}
		// File/implicit: a selection Location → 'selection'; a whole document/URI → 'document' (range dropped).
		if ((v.kind === 'file' || (v.kind === 'implicit' && v.isSelection)) && isLocation(v.value)) {
			const selectionAttachment = this._toSelectionAttachment(v.value, v.name, 'selection', sessionResource, v._meta, referenceRange);
			if (selectionAttachment && v.kind === 'file' && v.modelDescription && v.id.startsWith('debug-paused-location:')) {
				return [
					selectionAttachment,
					this._toDebugPausedLocationNoteAttachment(v.value.uri, v.value.range.startLineNumber, v.name, v.modelDescription, sessionResource),
				];
			}
			return selectionAttachment;
		}
		if (v.kind === 'implicit' && isLocation(v.value)) {
			return this._toResourceAttachment(v.value.uri, v.name, 'document', sessionResource, v._meta, referenceRange);
		}
		if ((v.kind === 'file' || v.kind === 'implicit') && v.value instanceof URI) {
			const resourceAttachment = this._toResourceAttachment(v.value, v.name, 'document', sessionResource, v._meta, referenceRange);
			if (resourceAttachment && v.kind === 'file' && v.modelDescription && v.id.startsWith('debug-paused-location:')) {
				return [
					resourceAttachment,
					this._toDebugPausedLocationNoteAttachment(v.value, undefined, v.name, v.modelDescription, sessionResource),
				];
			}
			return resourceAttachment;
		}
		if (v.kind === 'directory' && v.value instanceof URI) {
			return this._toResourceAttachment(v.value, v.name, 'directory', sessionResource, v._meta, referenceRange);
		}
		// Symbol: a Location with a 'symbol' display hint.
		if (v.kind === 'symbol' && isLocation(v.value)) {
			return this._toSelectionAttachment(v.value, v.name, 'symbol', sessionResource, v._meta, referenceRange);
		}
		// Prompt files (.prompt.md) — treated as a referenced document.
		if (v.kind === 'promptFile' && v.value instanceof URI) {
			return this._toResourceAttachment(v.value, v.name, 'document', sessionResource, v._meta, referenceRange);
		}
		// Image: send inline as base64 when we have the bytes; otherwise fall
		// back to a file resource reference.
		if (isImageVariableEntry(v)) {
			return this._toImageAttachment(v, sessionResource, referenceRange);
		}
		if (isAgentFeedbackVariableEntry(v)) {
			return this._toAgentFeedbackAttachment(v);
		}
		if (v.kind === 'sessionReference' && v.value instanceof URI) {
			const trajectoryPath = this._toSessionReferenceTrajectoryPath(v.value);
			if (!trajectoryPath) {
				return undefined;
			}
			return this._toSessionReferenceAttachments(v, v.value, trajectoryPath, referenceRange);
		}
		// Browser views are live pages rather than filesystem resources. Preserve
		// the page ID as model-readable context so the agent can address the page
		// with browser tools without trying to read the vscode-browser URI.
		if (isBrowserViewVariableEntry(v)) {
			return this._toSimpleAttachment(
				v.name,
				v.modelDescription ?? `Browser page: ${v.name}. The pageId is "${v.browserId}".`,
				{
					...v._meta,
					[BrowserViewAttachmentMetadataKey]: { browserId: v.browserId, browserUri: v.value.toString() },
				},
				BrowserViewAttachmentDisplayKind,
				referenceRange,
			);
		}
		if (isDebugVariableEntry(v)) {
			return this._toSimpleAttachment(
				v.fullName ?? v.name,
				formatDebugVariableSnapshot(v),
				{
					...v._meta,
					...toDebugVariableAttachmentMeta({
						id: v.id,
						expression: v.expression,
						value: v.value,
						...(v.type !== undefined ? { type: v.type } : {}),
					}),
				},
				DebugVariableAttachmentDisplayKind,
				referenceRange,
			);
		}
		if (isDebugSessionVariableEntry(v)) {
			return this._toDebugSessionAttachments(v, sessionResource, referenceRange);
		}
		if (isTestResultVariableEntry(v)) {
			return this._toTestResultAttachments(v, sessionResource, referenceRange);
		}
		if (v.kind === 'element') {
			const correlationId = getElementAttachmentCorrelationId(v) ?? v.id;
			const metadata = { ...v._meta, ...toElementAttachmentMeta(correlationId) };
			const elementAttachment = this._toSimpleAttachment(v.name, v.value, metadata, AgentHostElementAttachmentDisplayKind, referenceRange);
			const imageAttachment = this._toElementImageAttachment(v, sessionResource, metadata);
			return imageAttachment ? [elementAttachment, imageAttachment] : elementAttachment;
		}
		// Pasted text is materialized by the agent host so large payloads stay out of synchronized state.
		if (v.kind === 'paste') {
			return materializePastes
				? this._toEmbeddedTextAttachment(v.name, v.code, v._meta, referenceRange)
				: this._toSimpleAttachment(v.name, v.code, v._meta, undefined, referenceRange);
		}
		if (v.kind === 'promptText') {
			return this._toSimpleAttachment(v.name, v.value, v._meta, undefined, referenceRange);
		}
		if (v.kind === 'workspace') {
			return this._toSimpleAttachment(v.name, v.value, v._meta, 'workspace', referenceRange);
		}
		if (isChatTranscriptContextVariableEntry(v)) {
			return this._toSimpleAttachment(v.name, v.value, toChatTranscriptContextAttachmentMeta(v), ChatTranscriptContextAttachmentDisplayKind, referenceRange);
		}
		if (v.kind === 'string' && typeof v.value === 'string') {
			return this._toSimpleAttachment(v.name, v.value, v._meta, undefined, referenceRange);
		}
		if (v.kind === 'generic') {
			if (v.id.startsWith('debug-paused-location-note:') && typeof v.value === 'string') {
				return this._toSimpleAttachment(v.name, v.value, v._meta, DebugPausedLocationNoteDisplayKind, referenceRange);
			}
			const detail = readAttachmentDetail(v);
			if (detail) {
				const displayKind = detail.type.replaceAll('_', '-');
				return this._toSimpleAttachment(v.name, v.value instanceof URI ? v.value.toString() : typeof v.value === 'string' ? v.value : undefined, v._meta, displayKind, referenceRange);
			}
			if (typeof v.value === 'string') {
				return this._toSimpleAttachment(v.name, v.value, v._meta, undefined, referenceRange);
			}
			if (v.value instanceof URI && (v.value.scheme === Schemas.http || v.value.scheme === Schemas.https)) {
				return this._toSimpleAttachment(v.name, v.value.toString(), v._meta, undefined, referenceRange);
			}
		}
		const agentHostCompletionKind = getAgentHostCompletionReferenceKind(v);
		if (agentHostCompletionKind === AgentHostCompletionReferenceKind.Command) {
			return this._toSimpleAttachment(v.name, undefined, v._meta, 'command', referenceRange);
		}
		if (agentHostCompletionKind === AgentHostCompletionReferenceKind.Skill) {
			if (isUUID(v.id)) {
				this._logService.warn('[AgentHost] Skipping a legacy skill reference without a resource URI');
				return undefined;
			}
			return {
				type: MessageAttachmentKind.Resource,
				uri: this._config.connection.resourceUris.toAgentHost(URI.parse(v.id, true)).toString(),
				label: v.name,
				displayKind: 'skill',
				...(referenceRange ? { range: referenceRange } : {}),
				...(v._meta ? { _meta: v._meta } : {}),
			};
		}
		if (isChatReferenceVariableEntry(v)) {
			return this._toChatReferenceAttachment(v, referenceRange);
		}
		return undefined;
	}

	private _toDebugPausedLocationNoteAttachment(uri: URI, lineNumber: number | undefined, label: string, modelDescription: string, sessionResource: URI): MessageAttachment {
		const hostUri = this._config.connection.resourceUris.toAgentHost(this._rebaseAttachmentUri(uri, sessionResource));
		const formattedPath = hostUri.scheme === Schemas.file ? hostUri.fsPath : hostUri.toString();
		const location = lineNumber && lineNumber > 0 ? `${formattedPath}:${lineNumber}` : formattedPath;
		return this._toSimpleAttachment(
			label,
			`${modelDescription}: ${location}`,
			undefined,
			DebugPausedLocationNoteDisplayKind,
		);
	}

	private _toDebugSessionAttachments(v: IDebugSessionVariableEntry, sessionResource: URI, range: MessageAttachment['range'] | undefined): MessageAttachment | MessageAttachment[] {
		const formatUri = (uri: URI) => {
			const hostUri = this._config.connection.resourceUris.toAgentHost(this._rebaseAttachmentUri(uri, sessionResource));
			return hostUri.scheme === Schemas.file ? hostUri.fsPath : hostUri.toString();
		};
		const hasConsoleOutput = !!v.consoleOutput;
		const consoleAttachmentLabel = hasConsoleOutput
			? `${v.name} debug-console.log`
			: undefined;
		const hasStructuredSnapshot = !!(
			v.stoppedDetails
			|| v.callStack?.length
			|| v.breakpoints?.length
			|| v.watches?.length
			|| v.scopes?.length
			|| v.consoleOutput
		);
		const modelRepresentation = v.isRestoredAgentHostSnapshot
			? v.value
			: hasStructuredSnapshot
				? formatDebugSessionSnapshot(v, {
					formatUri,
					consoleAttachmentLabel,
				})
				: (v.modelDescription || v.value || formatDebugSessionSnapshot(v, { formatUri }));

		const metadata = {
			...v._meta,
			...toDebugSessionAttachmentMeta({
				debugSessionId: v.debugSessionId,
				sessionType: v.sessionType,
				sessionState: v.sessionState,
				...(v.requestType !== undefined ? { requestType: v.requestType } : {}),
				...(hasConsoleOutput ? { hasConsoleOutput: true } : {}),
			}),
		};

		const sessionAttachment = this._toSimpleAttachment(
			v.name,
			modelRepresentation,
			metadata,
			DebugSessionAttachmentDisplayKind,
			range,
		);

		if (v.consoleOutput && consoleAttachmentLabel) {
			const consoleAttachment: MessageEmbeddedResourceAttachment = {
				type: MessageAttachmentKind.EmbeddedResource,
				label: consoleAttachmentLabel,
				displayKind: DebugSessionConsoleAttachmentDisplayKind,
				data: encodeBase64(VSBuffer.fromString(v.consoleOutput)),
				contentType: 'text/plain',
				_meta: metadata,
			};
			return [sessionAttachment, consoleAttachment];
		}

		return sessionAttachment;
	}

	private _toTestResultAttachments(v: ITestResultVariableEntry, sessionResource: URI, range: MessageAttachment['range'] | undefined): MessageAttachment | MessageAttachment[] {
		const formatUri = (uri: URI) => {
			const hostUri = this._config.connection.resourceUris.toAgentHost(this._rebaseAttachmentUri(uri, sessionResource));
			return hostUri.scheme === Schemas.file ? hostUri.fsPath : hostUri.toString();
		};
		const shouldMaterializeOutput = !!v.rawOutput && v.rawOutput.length > MAX_INLINE_TEST_RESULT_OUTPUT_CHARS;
		const outputAttachmentLabel = shouldMaterializeOutput
			? `${v.testLabel || v.name} test-output.log`
			: undefined;
		const hasStructuredSnapshot = !!(
			v.uri
			|| v.failures?.length
			|| v.coverageSummary
			|| v.rawOutput
		);
		const modelRepresentation = v.isRestoredAgentHostSnapshot
			? v.value
			: hasStructuredSnapshot
				? formatTestResultSnapshot(v, {
					formatUri,
					outputAttachmentLabel,
				})
				: (v.modelDescription || v.value || formatTestResultSnapshot(v, { formatUri }));

		const metadata = {
			...v._meta,
			...toTestResultAttachmentMeta({
				id: v.id,
				resultId: v.resultId,
				...(v.testExtId !== undefined ? { testExtId: v.testExtId } : {}),
				testLabel: v.testLabel,
				...(v.passedCount !== undefined ? { passedCount: v.passedCount } : {}),
				...(v.failedCount !== undefined ? { failedCount: v.failedCount } : {}),
				...(v.skippedCount !== undefined ? { skippedCount: v.skippedCount } : {}),
				...(v.state !== undefined ? { state: v.state } : {}),
				...(shouldMaterializeOutput ? { hasOutput: true } : {}),
			}),
		};

		const resultAttachment = this._toSimpleAttachment(
			v.name,
			modelRepresentation,
			metadata,
			TestResultAttachmentDisplayKind,
			range,
		);

		if (shouldMaterializeOutput && v.rawOutput && outputAttachmentLabel) {
			const outputAttachment: MessageEmbeddedResourceAttachment = {
				type: MessageAttachmentKind.EmbeddedResource,
				label: outputAttachmentLabel,
				displayKind: TestResultOutputAttachmentDisplayKind,
				data: encodeBase64(VSBuffer.fromString(v.rawOutput)),
				contentType: 'text/plain',
				_meta: metadata,
			};
			return [resultAttachment, outputAttachment];
		}

		return resultAttachment;
	}

	private _toChatReferenceAttachment(v: IChatRequestChatReferenceVariableEntry, range?: MessageAttachment['range']): MessageAttachment {
		const attachment: MessageChatAttachment = {
			type: MessageAttachmentKind.Chat,
			resource: v.value.toString(),
			label: v.name,
		};
		if (v.endTurn !== undefined) {
			attachment.endTurn = v.endTurn;
		}
		if (range) {
			attachment.range = range;
		}
		if (v._meta) {
			attachment._meta = v._meta;
		}
		return attachment;
	}

	private _toElementImageAttachment(v: IElementVariableEntry, sessionResource: URI, metadata: Record<string, unknown>): MessageAttachment | undefined {
		if (v.imageData instanceof Uint8Array) {
			return {
				type: MessageAttachmentKind.EmbeddedResource,
				label: `${v.name} screenshot`,
				displayKind: 'image',
				data: encodeBase64(VSBuffer.wrap(v.imageData)),
				contentType: v.imageMimeType ?? 'image/png',
				_meta: metadata,
			};
		}
		if (URI.isUri(v.imageData)) {
			return this._toResourceAttachment(v.imageData, `${v.name} screenshot`, 'image', sessionResource, metadata);
		}
		return undefined;
	}

	private _toSessionReferenceAttachment(v: IChatRequestVariableEntry, sessionResource: URI, trajectoryPath: string, range?: MessageAttachment['range']): MessageAttachment {
		return this._toSimpleAttachment(
			v.name,
			toSessionReferenceModelRepresentation(v.name, sessionResource, trajectoryPath),
			{ ...(v._meta ?? {}), ...toSessionReferenceAttachmentMeta(sessionResource) },
			AgentHostSessionReferenceAttachmentDisplayKind,
			range
		);
	}

	private _toSessionReferenceAttachments(v: IChatRequestVariableEntry, sessionResource: URI, trajectoryPath: string, range?: MessageAttachment['range']): MessageAttachment[] {
		return [
			this._toSessionReferenceAttachment(v, sessionResource, trajectoryPath, range),
			this._toSessionReferenceTrajectoryAttachment(v, sessionResource, trajectoryPath),
		];
	}

	private _toSessionReferenceTrajectoryAttachment(v: IChatRequestVariableEntry, sessionResource: URI, trajectoryPath: string): MessageAttachment {
		return {
			type: MessageAttachmentKind.Resource,
			uri: URI.file(trajectoryPath).toString(),
			label: `${v.name} trajectory`,
			displayKind: AgentHostSessionReferenceTrajectoryAttachmentDisplayKind,
			_meta: { ...(v._meta ?? {}), ...toSessionReferenceAttachmentMeta(sessionResource) },
		};
	}

	private _toSessionReferenceTrajectoryPath(sessionResource: URI): string | undefined {
		// TODO: Support non-Copilot-CLI session references through IChatModel or a first-class AHP attachment path.
		// TODO: Support full EH-to-AH session porting for continue/resume flows.
		return buildHostLocalEventsPath(
			sessionResource,
			this._copilotHomeService.home,
			authority => this._remoteAgentHostService.connections.find(connection => agentHostAuthority(connection.address) === authority),
		);
	}

	private _toResourceAttachment(uri: URI, label: string, displayKind: string, sessionResource: URI, _meta: Record<string, unknown> | undefined, range?: MessageAttachment['range']): MessageAttachment | undefined {
		const attachmentUri = this._config.connection.resourceUris.toAgentHost(this._rebaseAttachmentUri(uri, sessionResource));
		const attachment: MessageAttachment = { type: MessageAttachmentKind.Resource, uri: attachmentUri.toString(), label, displayKind };
		if (range) {
			attachment.range = range;
		}
		if (_meta) {
			attachment._meta = _meta;
		}
		return attachment;
	}

	private _toSelectionAttachment(location: Location, label: string, displayKind: string, sessionResource: URI, _meta: Record<string, unknown> | undefined, range?: MessageAttachment['range']): MessageAttachment | undefined {
		const attachmentUri = this._config.connection.resourceUris.toAgentHost(this._rebaseAttachmentUri(location.uri, sessionResource));
		const attachment: MessageAttachment = {
			type: MessageAttachmentKind.Resource,
			uri: attachmentUri.toString(),
			label,
			displayKind,
			selection: { range: this._toTextRange(location.range) },
		};
		if (range) {
			attachment.range = range;
		}
		if (_meta) {
			attachment._meta = _meta;
		}
		if (!readAttachmentDetail(attachment)) {
			const model = this._modelService.getModel(location.uri);
			if (model && attachmentUri.scheme === Schemas.file) {
				return withAttachmentDetail(attachment, {
					type: 'selection',
					filePath: attachmentUri.fsPath,
					text: model.getValueInRange(location.range),
					displayName: label,
					selection: {
						start: { line: location.range.startLineNumber - 1, character: location.range.startColumn - 1 },
						end: { line: location.range.endLineNumber - 1, character: location.range.endColumn - 1 },
					},
				});
			}
		}
		return attachment;
	}

	/**
	 * Maps a client-space URI to the host-space `file:` URI it represents when the resource lives
	 * on the Agent Host's own filesystem, or `undefined` for client-only, virtual, or other-host
	 * resources. Maps the original URI directly (without worktree rebasing) because embedded bytes
	 * come from that original file, and allows UNC `file:` authorities on local hosts while keeping
	 * authority matching strict for remote mappings (#353150).
	 */
	private _toHostSourceFileUri(uri: URI): URI | undefined {
		const hostFileRoot = this._config.connection.resourceUris.fromAgentHost(URI.file('/'));
		if (uri.scheme !== hostFileRoot.scheme) {
			return undefined;
		}
		const isLocalFileMapping = hostFileRoot.scheme === Schemas.file && !hostFileRoot.authority;
		if (!isLocalFileMapping && !isEqualAuthority(uri.authority, hostFileRoot.authority)) {
			return undefined;
		}
		const hostUri = this._config.connection.resourceUris.toAgentHost(uri);
		return hostUri.scheme === Schemas.file && hostUri.path.length > 1 ? hostUri : undefined;
	}

	private _toImageAttachment(v: IImageVariableEntry, sessionResource: URI, range?: MessageAttachment['range']): MessageAttachment | undefined {
		const buffer = coerceImageBuffer(v.value);
		if (buffer) {
			// The bytes are authoritative: attached images often omit `mimeType`, and unresized ones keep their original encoding.
			const contentType = detectImageMimeType(buffer) ?? v.mimeType ?? 'image/png';
			const refUri = !v.isPasted ? v.references?.find(r => URI.isUri(r.reference))?.reference : undefined;
			const sourceUri = URI.isUri(refUri) ? this._toHostSourceFileUri(refUri) : undefined;
			const meta = sourceUri ? { ...v._meta, ...toAttachmentSourceUriMeta(sourceUri) } : v._meta;
			const attachment: MessageAttachment = {
				type: MessageAttachmentKind.EmbeddedResource,
				label: v.name,
				displayKind: 'image',
				data: encodeBase64(VSBuffer.wrap(buffer)),
				contentType,
			};
			if (range) {
				attachment.range = range;
			}
			if (meta) {
				attachment._meta = meta;
			}
			return attachment;
		}
		// No inline bytes — fall back to a file reference if one is available.
		const refUri = v.references?.find(r => URI.isUri(r.reference))?.reference;
		if (URI.isUri(refUri)) {
			return this._toResourceAttachment(refUri, v.name, 'image', sessionResource, v._meta, range);
		}
		return undefined;
	}

	private _toAgentFeedbackAttachment(v: IAgentFeedbackVariableEntry): MessageAttachment | MessageAttachment[] {
		// Agent-host sessions back their feedback with annotations on the
		// session's annotations channel. Emit one MessageAnnotationsAttachment
		// per comment, referencing the specific annotation id, so the agent can
		// read them via the `listComments` tool and act on exactly these
		// comments. Each item id is the annotation id.
		const annotationsResource = v.annotationsResource?.toString();
		if (annotationsResource && v.feedbackItems.length > 0) {
			return v.feedbackItems.map((item): MessageAnnotationsAttachment => {
				const itemMeta = {
					id: item.id,
					text: item.text,
					resourceUri: this._config.connection.resourceUris.toAgentHost(item.resourceUri).toString(),
					range: this._toTextRange(item.range),
					...(item.replies?.length ? { replies: [...item.replies] } : {}),
				};
				return {
					type: MessageAttachmentKind.Annotations,
					label: v.name,
					displayKind: AgentFeedbackAttachmentDisplayKind,
					resource: annotationsResource,
					annotationIds: [item.id],
					_meta: {
						...(v._meta ?? {}),
						[AgentFeedbackAttachmentMetadataKey]: {
							sessionResource: v.sessionResource.toString(),
							feedbackItems: [itemMeta],
						},
					},
				};
			});
		}

		// Fallback: no annotations channel resolved — send the feedback inline
		// as a single simple attachment carrying the model representation.
		const feedbackItems = v.feedbackItems.map(item => ({
			id: item.id,
			text: item.text,
			resourceUri: this._config.connection.resourceUris.toAgentHost(item.resourceUri).toString(),
			range: this._toTextRange(item.range),
			...(item.replies?.length ? { replies: [...item.replies] } : {}),
		}));
		return this._toSimpleAttachment(
			v.name,
			typeof v.value === 'string' ? v.value : undefined,
			{
				...(v._meta ?? {}),
				[AgentFeedbackAttachmentMetadataKey]: {
					sessionResource: v.sessionResource.toString(),
					feedbackItems,
				},
			},
			AgentFeedbackAttachmentDisplayKind,
		);
	}

	private _toSimpleAttachment(label: string, modelRepresentation: string | undefined, _meta: Record<string, unknown> | undefined, displayKind?: string, range?: MessageAttachment['range']): MessageAttachment {
		const attachment: MessageAttachment = { type: MessageAttachmentKind.Simple, label };
		if (modelRepresentation !== undefined) {
			attachment.modelRepresentation = modelRepresentation;
		}
		if (range) {
			attachment.range = range;
		}
		if (displayKind) {
			attachment.displayKind = displayKind;
		}
		if (_meta) {
			attachment._meta = _meta;
		}
		return attachment;
	}

	private _toEmbeddedTextAttachment(label: string, text: string, _meta: Record<string, unknown> | undefined, range?: MessageAttachment['range']): MessageEmbeddedResourceAttachment {
		const attachment: MessageEmbeddedResourceAttachment = {
			type: MessageAttachmentKind.EmbeddedResource,
			label,
			data: encodeBase64(VSBuffer.fromString(text)),
			contentType: 'text/plain',
		};
		if (range) {
			attachment.range = range;
		}
		if (_meta) {
			attachment._meta = _meta;
		}
		return attachment;
	}

	private _toAttachmentReferenceRange(messageText: string | undefined, range: IChatRequestVariableEntry['range']): MessageAttachment['range'] | undefined {
		if (!messageText || !range || range.start < 0 || range.endExclusive > messageText.length || range.start > range.endExclusive) {
			return undefined;
		}
		const start = offsetToPosition(messageText, range.start);
		const end = offsetToPosition(messageText, range.endExclusive);
		return {
			start: { line: start.lineNumber - 1, character: start.column - 1 },
			end: { line: end.lineNumber - 1, character: end.column - 1 },
		};
	}

	private _toTextRange(range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }) {
		return {
			start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
			end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
		};
	}

	/** Rebases client-space attachments from the requested workspace onto the host's resolved worktree. */
	private _rebaseAttachmentUri(uri: URI, sessionResource: URI): URI {
		const requestedDirectories = this._resolveRequestedWorkingDirectories(sessionResource);
		const requestedDir = requestedDirectories?.[0];
		if (!requestedDir) {
			return uri;
		}
		const hostRequestedDir = this._config.connection.resourceUris.toAgentHost(requestedDir);
		if (hostRequestedDir.scheme !== Schemas.file) {
			return uri;
		}
		const owningRequestedDirectory = findDeepestContainingWorkingDirectory(uri, requestedDirectories);
		if (!owningRequestedDirectory || !extUriBiasedIgnorePathCase.isEqual(owningRequestedDirectory, requestedDir)) {
			return uri;
		}
		const backendSession = this._resolveSessionUri(sessionResource);
		const rawResolvedDir = this._getSessionState(backendSession.toString())?.workingDirectories?.[0];
		const resolvedDir = typeof rawResolvedDir === 'string' ? URI.parse(rawResolvedDir) : rawResolvedDir;
		if (!resolvedDir || resolvedDir.scheme !== Schemas.file) {
			return uri;
		}
		if (extUriBiasedIgnorePathCase.isEqual(hostRequestedDir, resolvedDir)) {
			return uri;
		}
		const rel = extUriBiasedIgnorePathCase.relativePath(requestedDir, uri);
		if (rel === undefined) {
			return uri;
		}
		const rebasedUri = rel === '' ? resolvedDir : URI.joinPath(resolvedDir, ...rel.split('/'));
		return this._config.connection.resourceUris.fromAgentHost(rebasedUri);
	}

	// ---- Lifecycle ----------------------------------------------------------

	// ---- Session subscription helpers ----------------------------------------

	/**
	 * Get or create a session subscription. The first call for a given URI
	 * triggers a server subscribe; subsequent calls increment the refcount.
	 */
	private _ensureSessionSubscription(sessionUri: string): IAgentSubscription<SessionState> {
		let ref = this._sessionSubscriptions.get(sessionUri);
		if (ref?.object.value instanceof Error) {
			this._sessionSubscriptions.delete(sessionUri);
			ref.dispose();
			// The working-directory registration is replaced below, which disposes
			// it only after its replacement has taken over its pending folder edits.
			this._shellInitRegistrations.deleteAndDispose(sessionUri);
			ref = undefined;
		}
		if (!ref) {
			ref = this._config.connection.getSubscription(StateComponents.Session, URI.parse(sessionUri), 'AgentHostSessionHandler');
			this._sessionSubscriptions.set(sessionUri, ref);
			this._workingDirectoryRegistrations.set(sessionUri, this._workingDirectorySynchronizer.register({
				session: URI.parse(sessionUri),
				provider: this._config.provider,
				connection: this._config.connection,
				subscription: ref.object,
			}));
			if (this._config.connectionAuthority === LOCAL_AGENT_HOST_AUTHORITY) {
				this._shellInitRegistrations.set(sessionUri, this._shellInitSynchronizer.register(URI.parse(sessionUri), ref.object));
			}
		}
		return ref.object;
	}

	/**
	 * Get or create the default-chat subscription for a session. Mirrors the
	 * refcount lifecycle of {@link _ensureSessionSubscription}.
	 */
	private _ensureDefaultChatSubscription(sessionUri: string): IAgentSubscription<ChatState> {
		let ref = this._defaultChatSubscriptions.get(sessionUri);
		if (ref?.object.value instanceof Error) {
			this._defaultChatSubscriptions.delete(sessionUri);
			ref.dispose();
			ref = undefined;
		}
		if (!ref) {
			const state = this._requireRawSessionState(sessionUri);
			const defaultChat = state.defaultChat;
			if (!defaultChat) {
				throw new Error(`Session ${sessionUri} has no default chat`);
			}
			const chatUri = URI.parse(defaultChat.toString());
			ref = this._config.connection.getSubscription(StateComponents.Chat, chatUri, 'AgentHostSessionHandler');
			this._defaultChatSubscriptions.set(sessionUri, ref);
		}
		return ref.object;
	}

	/** Keeps a child subscription alive independently of its open editor. */
	private _retainSubagentChatSubscription(sessionUri: string, chatUri: string): IDisposable {
		this._subagentChatSubscriptionHolds.set(chatUri, (this._subagentChatSubscriptionHolds.get(chatUri) ?? 0) + 1);
		return toDisposable(() => {
			const remaining = (this._subagentChatSubscriptionHolds.get(chatUri) ?? 1) - 1;
			if (remaining > 0) {
				this._subagentChatSubscriptionHolds.set(chatUri, remaining);
			} else {
				this._subagentChatSubscriptionHolds.delete(chatUri);
				this._releaseChatSessionSubscriptions(sessionUri, chatUri);
			}
		});
	}

	/** Releases unused subscriptions without stranding sibling chats, observers, or in-flight hydration. */
	private _releaseChatSessionSubscriptions(sessionUri: string, chatUri: string | undefined): void {
		// Release this chat's own conversation subscription. The default chat's
		// subscription is keyed by session URI and torn down together with the
		// shared session subscription below; peer chats own a dedicated entry.
		if (chatUri !== undefined && chatUri !== this._getRawSessionState(sessionUri)?.defaultChat?.toString()
			&& !this._subagentChatSubscriptionHolds.has(chatUri)
			&& ![...this._chatURIsBySessionResource.values()].includes(chatUri)) {
			const chatRef = this._additionalChatSubscriptions.get(chatUri);
			if (chatRef) {
				this._additionalChatSubscriptions.delete(chatUri);
				chatRef.dispose();
			}
		}
		// Keep the shared session subscription alive while any sibling chat of
		// the same backend session is still active or hydrating.
		if (this._hasOtherSessionHold(sessionUri)) {
			return;
		}
		this._assertedSensitiveEditLocations.delete(sessionUri);
		const ref = this._sessionSubscriptions.get(sessionUri);
		if (ref) {
			this._sessionSubscriptions.delete(sessionUri);
			ref.dispose();
			this._workingDirectoryRegistrations.deleteAndDispose(sessionUri);
			this._shellInitRegistrations.deleteAndDispose(sessionUri);
		}
		const chatRef = this._defaultChatSubscriptions.get(sessionUri);
		if (chatRef) {
			this._defaultChatSubscriptions.delete(sessionUri);
			chatRef.dispose();
		}
	}

	/**
	 * Returns whether another chat session for the given backend session URI is
	 * still active or in the middle of hydrating its subscriptions, so the
	 * shared session subscription must be kept alive. Callers invoke this after
	 * removing their own entry from {@link _activeSessions}.
	 */
	private _hasOtherSessionHold(sessionUri: string): boolean {
		if ((this._hydratingChatSessions.get(sessionUri) ?? 0) > 0) {
			return true;
		}
		for (const resource of this._activeSessions.keys()) {
			if (this._resolveSessionUri(resource).toString() === sessionUri) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Read the current optimistic session state for a backend session URI,
	 * merged with its default chat so conversation contents (turns, active
	 * turn, pending/queued messages, input requests) are visible.
	 */
	/**
	 * Resolves once a subscription has received its first snapshot (its
	 * `value` is no longer `undefined`) — i.e. it has hydrated with state or
	 * an error. Resolves immediately if already hydrated or if cancellation
	 * is requested.
	 */
	private _whenSubscriptionHydrated<T>(sub: IAgentSubscription<T>, token: CancellationToken): Promise<void> {
		if (sub.value !== undefined || token.isCancellationRequested) {
			return Promise.resolve();
		}
		return new Promise<void>(resolve => {
			const store = new DisposableStore();
			const settle = () => { store.dispose(); resolve(); };
			store.add(sub.onDidChange(() => { if (sub.value !== undefined) { settle(); } }));
			const onDidError = sub.onDidError;
			if (onDidError) {
				store.add(onDidError(settle));
			}
			store.add(token.onCancellationRequested(settle));
			if (sub.value !== undefined) { settle(); }
		});
	}

	private _getSessionState(sessionUri: string, chatUri?: string): ISessionWithDefaultChat | undefined {
		const value = this._getRawSessionState(sessionUri);
		if (!value) {
			return undefined;
		}

		const defaultChat = value.defaultChat?.toString();
		const chatState = chatUri && chatUri !== defaultChat
			? this._getAdditionalChatState(chatUri)
			: this._getDefaultChatState(sessionUri);
		return mergeSessionWithDefaultChat(value, chatState);
	}

	private _isChatReadOnly(sessionUri: string, chatUri: string): boolean {
		const sessionState = this._getRawSessionState(sessionUri);
		if (!sessionState) {
			return true;
		}
		const chatState = chatUri === sessionState.defaultChat?.toString()
			? this._getDefaultChatState(sessionUri)
			: this._getAdditionalChatState(chatUri);
		return !chatState || isChatReadOnly(chatState.interactivity, (sessionState.status & SessionStatus.IsArchived) === SessionStatus.IsArchived);
	}

	/** The subscribed session whose state lists `chat`. */
	private _findChatOwner(chat: string): string | undefined {
		for (const session of this._sessionSubscriptions.keys()) {
			const state = this._getRawSessionState(session);
			if (state && (state.defaultChat?.toString() === chat || state.chats.some(summary => summary.resource.toString() === chat))) {
				return session;
			}
		}
		return undefined;
	}

	private _getRawSessionState(sessionUri: string): SessionState | undefined {
		const ref = this._sessionSubscriptions.get(sessionUri);
		const value = ref?.object.value;
		return value && !(value instanceof Error) ? value : undefined;
	}

	private _requireRawSessionState(sessionUri: string): SessionState {
		const state = this._getRawSessionState(sessionUri);
		if (!state) {
			throw new Error(`Session state is not hydrated for ${sessionUri}`);
		}
		return state;
	}

	private _requireDefaultChatUri(sessionUri: string): string {
		const defaultChat = this._requireRawSessionState(sessionUri).defaultChat;
		if (!defaultChat) {
			throw new Error(`Session ${sessionUri} has no default chat`);
		}
		return defaultChat.toString();
	}

	/** Read the current optimistic default-chat state for a backend session URI. */
	private _getDefaultChatState(sessionUri: string): ChatState | undefined {
		const ref = this._defaultChatSubscriptions.get(sessionUri);
		if (!ref) {
			return undefined;
		}
		const value = ref.object.value;
		return (value && !(value instanceof Error)) ? value : undefined;
	}

	/** Read the current optimistic state for an additional peer chat URI. */
	private _getAdditionalChatState(chatUri: string): ChatState | undefined {
		const ref = this._additionalChatSubscriptions.get(chatUri);
		if (!ref) {
			return undefined;
		}
		const value = ref.object.value;
		return (value && !(value instanceof Error)) ? value : undefined;
	}

	/**
	 * Get or create the subscription for an additional peer chat, keyed by the
	 * chat channel URI. Mirrors {@link _ensureDefaultChatSubscription} but for
	 * non-default chats so their conversation contents hydrate independently.
	 */
	private _ensureAdditionalChatSubscription(chatUri: string): IAgentSubscription<ChatState> {
		let ref = this._additionalChatSubscriptions.get(chatUri);
		if (ref?.object.value instanceof Error) {
			this._additionalChatSubscriptions.delete(chatUri);
			ref.dispose();
			ref = undefined;
		}
		if (!ref) {
			ref = this._config.connection.getSubscription(StateComponents.Chat, URI.parse(chatUri), 'AgentHostSessionHandler');
			this._additionalChatSubscriptions.set(chatUri, ref);
		}
		return ref.object;
	}

	/**
	 * Subscribe to the conversation channel of `sessionResource`'s chat and
	 * return the {@link IAgentSubscription}. Routes to the default-chat
	 * subscription (fragment-less resource) or to an additional peer chat.
	 */
	private _ensureChatSubscription(sessionUri: string, chatUri: string): IAgentSubscription<ChatState> {
		return chatUri === this._requireDefaultChatUri(sessionUri)
			? this._ensureDefaultChatSubscription(sessionUri)
			: this._ensureAdditionalChatSubscription(chatUri);
	}

	resolveChatResponseUri(sessionResource: URI, href: string, kind: 'link' | 'image'): string {
		const session = this._resolveSessionUri(sessionResource);
		const chatUri = this._getChatURIOrDefault(sessionResource, session);
		const directory = kind === 'image' || kind === 'link'
			? this._getSessionState(session.toString(), chatUri)?.workingDirectories?.[0]
			: undefined;
		const resolve = (target: string) => rewriteAgentHostLinkTarget(target, this._config.connectionAuthority, this._config.connection.resourceUris, directory ? URI.parse(directory) : undefined);
		const resolved = toVirtualWorkspaceLink(resolve(href), directory);
		const chat = chatUri === this._getRawSessionState(session.toString())?.defaultChat
			? this._getDefaultChatState(session.toString())
			: chatUri ? this._getAdditionalChatState(chatUri) : undefined;
		return (kind === 'image' ? resolveAgentHostToolResultImage(chat, resolved, resolve) : undefined) ?? resolved;
	}

	/**
	 * Read the current root state.
	 */
	private _getRootState(): RootState | undefined {
		const value = this._config.connection.rootState.value;
		return (value && !(value instanceof Error)) ? value : undefined;
	}

	override dispose(): void {
		this._lifetime.dispose(true);
		for (const [, session] of this._activeSessions) {
			session.dispose();
		}
		this._activeSessions.clear();
		for (const ref of this._sessionSubscriptions.values()) {
			ref.dispose();
		}
		this._sessionSubscriptions.clear();
		this._assertedSensitiveEditLocations.clear();
		for (const ref of this._defaultChatSubscriptions.values()) {
			ref.dispose();
		}
		this._defaultChatSubscriptions.clear();
		for (const ref of this._additionalChatSubscriptions.values()) {
			ref.dispose();
		}
		this._additionalChatSubscriptions.clear();
		this._subagentPresentation.clear();
		super.dispose();
	}
}

// =============================================================================
// Client-provided tool helpers
// =============================================================================

/**
 * Converts an internal {@link IToolResult} to a protocol
 * {@link import('../../../../../../platform/agentHost/common/state/protocol/state.js').ToolCallResult}.
 */
export function toolResultToProtocol(result: IToolResult, toolName: string): {
	success: boolean;
	pastTenseMessage: StringOrMarkdown;
	content?: ({ type: ToolResultContentType.Text; text: string } | { type: ToolResultContentType.EmbeddedResource; data: string; contentType: string })[];
	error?: { message: string };
} {
	const isError = !!result.toolResultError;
	const defaultPastTense = isError ? `${toolName} failed` : `Ran ${toolName}`;
	const pastTense: StringOrMarkdown = typeof result.toolResultMessage === 'string'
		? result.toolResultMessage
		: result.toolResultMessage
			? { markdown: result.toolResultMessage.value }
			: defaultPastTense;

	const content: ({ type: ToolResultContentType.Text; text: string } | { type: ToolResultContentType.EmbeddedResource; data: string; contentType: string })[] = [];
	for (const part of result.content) {
		if (part.kind === 'text') {
			content.push({ type: ToolResultContentType.Text, text: part.value });
		} else if (part.kind === 'promptTsx') {
			content.push({ type: ToolResultContentType.Text, text: stringifyPromptTsxPart(part) });
		} else if (part.kind === 'data') {
			content.push({
				type: ToolResultContentType.EmbeddedResource,
				data: encodeBase64(part.value.data),
				contentType: part.value.mimeType,
			});
		}
	}

	return {
		success: !isError,
		pastTenseMessage: pastTense,
		content: content.length > 0 ? content : undefined,
		error: isError
			? { message: typeof result.toolResultError === 'string' ? result.toolResultError : `${toolName} encountered an error` }
			: undefined,
	};
}
