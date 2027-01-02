/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './agentSessions/agentHost/codexContinuation.contribution.js';
import './agentSessions/agentHost/computerUseSetup.contribution.js';
import './agentSessions/agentHost/localModel.contribution.js';
import './agentSessions/agentHost/agentHostToolApprovals.js';
import { getDefaultModelManagedDefaultDescription, getDefaultModelPolicyDescription } from '../common/modelSelection.js';
import { CODEX_CONTINUATION_DEFAULT_THRESHOLD } from '../../../services/agentHost/browser/codexContinuation.js';
import { CODEX_CONTINUATION_SETTING, CODEX_CONTINUATION_THRESHOLD_SETTING } from '../../../services/agentHost/browser/codexContinuationService.js';
import { Event } from '../../../../base/common/event.js';
import { createMarkdownCommandLink } from '../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
import { isMacintosh, isWeb } from '../../../../base/common/platform.js';
import { PolicyCategory } from '../../../../base/common/policy.js';
import { registerEditorFeature } from '../../../../editor/common/editorFeatures.js';
import * as nls from '../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ChatPetJumpGameAccessibleView } from './accessibility/chatPetJumpGameAccessibleView.js';
import { registerAction2 } from '../../../../platform/actions/common/actions.js';
import '../../../../platform/agentHost/browser/agentHostEnablementService.js';
import '../../../../platform/agentHost/common/agentHostEnablementService.js';
import { AgentHostAssistedApprovalInstructionsConfigKey, AgentHostAutoReplyEnabledConfigKey, AgentHostByokUtilityModelDefaultConfigKey, AgentHostEditAutoApprovePatternsConfigKey, AgentHostExternalSessionsMode, AgentHostGlobalAutoApproveEnabledConfigKey, AgentHostHooksEnabledConfigKey, AgentHostMcpGalleryServiceUrlConfigKey, AgentHostShowExternalSessionsConfigKey, AgentHostUtilitySmallModelConfigKey } from '../../../../platform/agentHost/common/agentHostSchema.js';
import '../../../../platform/agentHost/common/agentHostStarter.config.contribution.js';
import { AgentMergeSettingId } from '../../../../platform/agentHost/common/agentMerge.js';
import { AgentHostByokDirectEndpointsSettingId, AgentHostByokModelsEnabledSettingId, CodexPreferAgentHostEditorSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { AgentHostCopilotExecutionSubagentEnabledSettingId, AgentHostCopilotExecutionSubagentModelSettingId, AgentHostCopilotIncludeCoAuthoredBySettingId, AgentHostCopilotShellAuthenticationEnabledSettingId, AgentHostCopilotLocalMemoryEnabledSettingId, AgentHostCopilotMemoryModeSettingId, AgentHostCopilotModelCapabilityOverridesSettingId, AgentHostCopilotProgressUpdatesPromptSettingId, AgentHostCopilotRuntimePathSettingId, AgentHostCopilotSdkLogLevelSettingId, AgentHostCustomTerminalToolEnabledSettingId, AgentHostOpus48PromptEnabledSettingId, CopilotSearchSubagentEnabledSettingId, CopilotSearchSubagentGrepNudgeSettingId, CopilotSearchSubagentModelSettingId, CopilotExploreAgentEnabledSettingId, AgentHostShellToolInitScriptEnabledSettingId, CopilotAdaptivePromptCacheVariantSettingId, CopilotCompactionAtRunEndEnabledSettingId, CopilotContextManagementVariantSettingId, CopilotNextActionPredictionRolloutSettingId, CopilotHydraFusionHistoryScoringEnabledSettingId, CopilotProgrammaticToolCallingEnabledSettingId, CopilotSecurityReviewSecretDetectionEnabledSettingId, CopilotCodeReviewAgentEnabledSettingId, CopilotAutoModeTierOverrideSettingId, CopilotClaudeAdvisorEnabledSettingId, CopilotCliConfigKey, CopilotIndexedSearchEnabledSettingId, CopilotSkillCharBudgetSettingId, copilotAdaptivePromptCacheVariants, copilotMemoryModeValues, copilotSdkLogLevelSettingValues, DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL, DEFAULT_COPILOT_SKILL_CHAR_BUDGET, normalizeSkillCharBudget } from '../../../../platform/agentHost/common/copilotCliConfig.js';
import { copilotPolicyHelperConfigurationProperties } from './copilotPolicyHelperConfiguration.js';
import { imageGenerationConfigurationProperties } from '../../../../platform/agentHost/common/imageGenerationConfiguration.js';
import { getLocalModelSafetyDisclosure, LOCAL_MODEL_MIN_GPU_MEMORY_GB_PLACEHOLDER, LocalModelEnabledSettingId, LocalModelLlamaServerPathSettingId, LocalModelUseInAutoSettingId } from '../../../../platform/agentHost/common/localModel.js';
import '../../../services/agentHost/browser/localModelService.js';
import { ChatMicrosoftAuthenticationEnabledSettingId, ChatMicrosoftAuthenticationMode, DEFAULT_EDIT_AUTO_APPROVE_PATTERNS, mergeChatEditAutoApprovePatterns } from '../../../../platform/chat/common/chatSettings.js';
import { reasoningEffortLevels } from '../../../../platform/agentHost/common/reasoningEffort.js';
import { ChatSessionArchiveActionWordingSettingId } from '../../../../platform/chat/common/sessionArchiveActions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { AgentHostConfigurationSyncScope, EditPresentationTypes, Extensions as ConfigurationExtensions, ConfigurationScope, IConfigurationNode, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IJSONContributionRegistry, Extensions as JSONExtensions } from '../../../../platform/jsonschemas/common/jsonContributionRegistry.js';
import { DEFAULT_LOCAL_TRANSCRIPTION_MODEL } from '../../../../platform/localTranscription/common/localTranscription.js';
import { McpAccessValue, McpAutoStartValue, mcpAccessConfig, mcpAllowedServersConfig, mcpAppsEnabledConfig, mcpAutoStartConfig, mcpDeniedServersConfig, mcpGalleryServiceEnablementConfig, mcpGalleryServiceUrlConfig } from '../../../../platform/mcp/common/mcpManagement.js';
import { AgentNetworkFilterService, IAgentNetworkFilterService } from '../../../../platform/networkFilter/common/networkFilterService.js';
import { AgentNetworkDomainSettingId } from '../../../../platform/networkFilter/common/settings.js';
import { COPILOT_ALLOWED_MCP_SERVERS_KEY, COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG, COPILOT_ALLOW_MANAGED_HOOKS_ONLY_KEY, COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_CONFIG, COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_KEY, COPILOT_DEFAULT_PERMISSIONS_MODE_KEY, COPILOT_DENIED_MCP_SERVERS_KEY, COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY, COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY, COPILOT_ENABLED_PLUGINS_KEY, COPILOT_EXTRA_MARKETPLACES_KEY, COPILOT_MODEL_DEFAULT_MODE_KEY, COPILOT_MODEL_KEY, COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_KEY, COPILOT_TOP_LEVEL_MODEL_KEY, managedDefaultConfigurationValue, managedDefaultModelPolicyValue, managedSettingsDisabledValue, managedSettingValue } from '../../../../platform/policy/common/copilotManagedSettings.js';
import product from '../../../../platform/product/common/product.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { AgentSandboxSettingId } from '../../../../platform/sandbox/common/settings.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { type ConfigurationKeyValuePairs, Extensions, IConfigurationMigrationRegistry } from '../../../common/configuration.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../common/editor.js';
import { IWorkbenchAssignmentService } from '../../../services/assignment/common/assignmentService.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../services/editor/common/editorResolverService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { AddConfigurationType, AssistedTypes } from '../../mcp/browser/mcpCommandsAddConfiguration.js';
import { McpCollisionBehavior, allDiscoverySources, defaultDiscoverySourceEnablement, discoverySourceSettingsLabel, agentHostMcpLoginHintsSection, mcpDiscoverySection, mcpEnterpriseManagedAuthIdpSection, mcpServerCollisionBehaviorSection, mcpServerSamplingSection, mcpWorkspaceRootConfig } from '../../mcp/common/mcpConfiguration.js';
import { autoApprovePolicyValue, getDefaultConfigurationPolicyDescription } from '../common/agentHostConfigPolicy.js';
import { IChatVariablesService } from '../common/attachments/chatVariables.js';
import { IChatDebugService } from '../common/chatDebugService.js';
import { ChatDebugServiceImpl } from '../common/chatDebugServiceImpl.js';
import { ChatModeService, IChatMode, IChatModeService, IChatModes } from '../common/chatModes.js';
import { IChatService } from '../common/chatService/chatService.js';
import { ChatRequestOriginService, IChatRequestOriginService } from '../common/chatRequestOrigin.js';
import { ChatService } from '../common/chatService/chatServiceImpl.js';
import { chatNetworkDomainConfigurationMigrations, chatNetworkDomainConfigurationProperties } from './chatNetworkConfiguration.js';
import { IChatSessionsService } from '../common/chatSessionsService.js';
import { ChatSideChatService, IChatSideChatService } from '../common/chatSideChatService.js';
import { AgentsWindowGraphicVariant, AgentsWindowSectionStyle, BYOKUtilityModelDefault, ChatAIDisabledSettingId, ChatAgentLocation, ChatConfiguration, ChatClosedPromoNotification, ChatDefaultPermissionLevel, ChatNotificationMode, ChatPermissionLevel, WelcomePageCardSurface, WelcomeSignInStyle } from '../common/constants.js';
import { agentsWindowHandoffConfigurationProperties } from './agentSessionsConfiguration.js';
import { chatProgressConfigurationProperties, legacyChatThinkingConfigurationProperties } from './chatProgressConfiguration.js';
import { chatCustomizationsConfigurationMigrations, chatCustomizationsConfigurationProperties } from './aiCustomization/chatCustomizations.contribution.js';
import { customizationMarketplaceConfigurationProperties } from './aiCustomization/customizationMarketplaceConfiguration.js';
import { CodeMapperService, ICodeMapperService } from '../common/editing/chatCodeMapperService.js';
import { IChatEditingService } from '../common/editing/chatEditingService.js';
import { ChatSessionReviewPreferencesService, IChatSessionReviewPreferencesService } from '../common/editing/chatSessionReviewPreferences.js';
import { ILanguageModelIgnoredFilesService, LanguageModelIgnoredFilesService } from '../common/ignoredFiles.js';
import { ILanguageModelsService, LanguageModelsService } from '../common/languageModels.js';
import { ModelGatewaysSettingId } from '../common/modelGateway.js';
import { ChatTransferService, IChatTransferService } from '../common/model/chatTransferService.js';
import { ChatAgentNameService, ChatAgentService, IChatAgentNameService, IChatAgentService } from '../common/participants/chatAgents.js';
import { ChatSlashCommandService, IChatSlashCommandService } from '../common/participants/chatSlashCommands.js';
import { ISessionChatPillVisibilityService, SessionChatPillVisibility } from '../common/sessionChatPills.js';
import { AgentPluginDiscoveryPriority, IAgentPluginService, agentPluginDiscoveryRegistry } from '../common/plugins/agentPluginService.js';
import { ChatPromptFilesExtensionPointHandler } from '../common/promptSyntax/chatPromptFilesContribution.js';
import { PromptsConfig, isTildePath } from '../common/promptSyntax/config/config.js';
import { AGENTS_SOURCE_FOLDER, AGENT_FILE_EXTENSION, CLAUDE_AGENTS_SOURCE_FOLDER, COPILOT_USER_AGENTS_SOURCE_FOLDER, DEFAULT_HOOK_FILE_PATHS, DEFAULT_INSTRUCTIONS_SOURCE_FOLDERS, DEFAULT_SKILL_SOURCE_FOLDERS, INSTRUCTIONS_DEFAULT_SOURCE_FOLDER, INSTRUCTION_FILE_EXTENSION, LEGACY_MODE_DEFAULT_SOURCE_FOLDER, LEGACY_MODE_FILE_EXTENSION, PROMPT_DEFAULT_SOURCE_FOLDER, PROMPT_FILE_EXTENSION, SKILL_FILENAME } from '../common/promptSyntax/config/promptFileLocations.js';
import { HOOK_SCHEMA_URI, hookFileSchema } from '../common/promptSyntax/hookSchema.js';
import { AgentHostAgentDebugLogEnabledSettingId, AgentHostAgentDebugLogMaxEventsSettingId, getDocumentationUrl, PromptFileSource, PromptsType } from '../common/promptSyntax/promptTypes.js';
import { ICustomizationMigrationService } from '../common/promptSyntax/service/customizationMigrationService.js';
import { CustomizationMigrationTelemetryService, ICustomizationMigrationTelemetryService } from '../common/promptSyntax/service/customizationMigrationTelemetryService.js';
import { CustomizationMigrationService } from './aiCustomization/customizationMigrationServiceImpl.js';
import { IPromptsService } from '../common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../common/promptSyntax/service/promptsServiceImpl.js';
import { IChatExtensionCustomizationsService } from '../common/promptSyntax/service/chatExtensionCustomizationsService.js';
import { ChatExtensionCustomizationsService } from '../common/promptSyntax/service/chatExtensionCustomizationsServiceImpl.js';
import { IAgenticSkillsService, NullAgenticSkillsService } from '../common/promptSyntax/service/agenticSkillsService.js';
import { BuiltinToolsContribution } from '../common/tools/builtinTools/tools.js';
import { ChatArtifactsService, IChatArtifactsService } from '../common/tools/chatArtifactsService.js';
import { ChatTodoListService, IChatTodoListService } from '../common/tools/chatTodoListService.js';
import { ILanguageModelToolsConfirmationService } from '../common/tools/languageModelToolsConfirmationService.js';
import { LanguageModelToolsExtensionPointHandler } from '../common/tools/languageModelToolsContribution.js';
import { ILanguageModelToolsService } from '../common/tools/languageModelToolsService.js';
import { IVoiceChatService, VoiceChatService } from '../common/voiceChatService.js';
import '../common/widget/chatColors.js';
import { CHAT_DEFAULT_MAX_CONTENT_WIDTH, IChatLayoutService } from '../common/widget/chatLayoutService.js';
import { ChatResponseResourceFileSystemProvider, ChatResponseResourceWorkbenchContribution, IChatResponseResourceFileSystemProvider } from '../common/widget/chatResponseResourceFileSystemProvider.js';
import { ChatTerminalOutputTextModelService, ChatTerminalOutputTextModelWorkbenchContribution, IChatTerminalOutputTextModelService } from './agentSessions/agentHost/chatTerminalOutputTextModelContentProvider.js';
import { ChatWidgetHistoryService, IChatWidgetHistoryService } from '../common/widget/chatWidgetHistoryService.js';
import { registerChatAccessibilityActions } from './actions/chatAccessibilityActions.js';
import { AgentChatAccessibilityHelp, EditsChatAccessibilityHelp, PanelChatAccessibilityHelp, QuickChatAccessibilityHelp } from './actions/chatAccessibilityHelp.js';
import { ModeOpenChatGlobalAction, registerChatActions } from './actions/chatActions.js';
import { ChatAgentRecommendation } from './actions/chatAgentRecommendationActions.js';
import { CodeBlockActionRendering, registerChatCodeBlockActions, registerChatCodeCompareBlockActions } from './actions/chatCodeblockActions.js';
import { ChatContextContributions } from './actions/chatContext.js';
import { registerChatContextActions } from './actions/chatContextActions.js';
import { ChatCopyActionRendering, registerChatCopyActions } from './actions/chatCopyActions.js';
import { ChatModelFeedbackSurveyActionRendering, registerChatModelFeedbackSurveyActions } from './actions/chatModelFeedbackSurveyActions.js';
import { ChatHarnessSwitchFeedbackSurveyService, IChatHarnessSwitchFeedbackSurveyService } from './feedbackSurvey/chatHarnessSwitchFeedbackSurveyService.js';
import { ChatModelFeedbackSurveyService, IChatModelFeedbackSurveyService } from './feedbackSurvey/chatModelFeedbackSurveyService.js';
import { ChatModelFeedbackSurveyPromptContribution } from './feedbackSurvey/chatModelFeedbackSurveyPromptContribution.js';
import { registerChatDeveloperActions } from './actions/chatDeveloperActions.js';
import { registerChatElicitationActions } from './actions/chatElicitationActions.js';
import { registerChatExecuteActions } from './actions/chatExecuteActions.js';
import { registerChatFileTreeActions } from './actions/chatFileTreeActions.js';
import { registerChatFindActions } from './actions/chatFindActions.js';
import { ChatGettingStartedContribution } from './actions/chatGettingStarted.js';
import { registerChatExportActions } from './actions/chatImportExport.js';
import { registerLanguageModelActions } from './actions/chatLanguageModelActions.js';
import { registerMoveActions } from './actions/chatMoveActions.js';
import { registerNewChatActions } from './actions/chatNewActions.js';
import { registerChatOpenAgentDebugPanelAction } from './actions/chatOpenAgentDebugPanelAction.js';
import { registerChatPluginActions } from './actions/chatPluginActions.js';
import { registerChatPromptNavigationActions } from './actions/chatPromptNavigationActions.js';
import { registerChatQueueActions } from './actions/chatQueueActions.js';
import { registerQuickChatActions } from './actions/chatQuickInputActions.js';
import { registerChatSpeechToTextActions } from './actions/chatSpeechToTextActions.js';
import { registerChatTitleActions } from './actions/chatTitleActions.js';
import { registerChatToolActions } from './actions/chatToolActions.js';
import { ChatTransferContribution } from './actions/chatTransfer.js';
import { CONFIGURE_DICTATION_INSTRUCTIONS_ACTION_ID, registerConfigureSpeechInstructionsActions } from './actions/configureVoiceInstructionsAction.js';
import './agentSessions/agentSessions.contribution.js';
// Registers the chat resources setting, and the contribution point before extensions are read.
import './chatResources/chatResources.js';
import './chatResources/chatResourceContributions.js';
import { AgentHostChatDebugContribution } from './chatDebug/agentHostChatDebugProvider.js';
import { ChatDebugEditor } from './chatDebug/chatDebugEditor.js';
import { ChatDebugEditorInput, ChatDebugEditorInputSerializer } from './chatDebug/chatDebugEditorInput.js';
import { ChatGoalSummaryService, IChatGoalSummaryService } from './chatGoalSummaryService.js';
import { ChatUtilityModelService, IChatUtilityModelService } from '../common/chatUtilityModelService.js';
import { ChatThinkingTitleService, IChatThinkingTitleService } from '../common/chatThinkingTitleService.js';
import { CustomizationsTelemetryContribution, CustomizationsTelemetryService, ICustomizationsTelemetryService } from './aiCustomization/customizationsTelemetryService.js';
import { ChatSubmitRequestHandlerService, IChatSubmitRequestHandlerService } from './chatSubmitRequestHandlerService.js';
import { PromptsDebugContribution } from './promptsDebugContribution.js';
import { ChatCustomizationFileTelemetryContribution } from './promptSyntax/customizationFileTelemetry.js';
import { PromptLanguageFeaturesProvider } from './promptSyntax/promptFileContributions.js';
import { ChatSpeechToTextService, DICTATION_MAI_MODEL_ID, DictationSettingId, IChatSpeechToTextService } from './speechToText/chatSpeechToTextService.js';
import { IVoiceCodeTranscriptionClient, VoiceCodeTranscriptionClient } from './speechToText/voiceCodeTranscriptionClient.js';
import './telemetry/chatEditorTopologyTelemetry.js';
import './telemetry/chatModelCountTelemetry.js';
import { ChatToolRiskAssessmentService, IChatToolRiskAssessmentService } from './tools/chatToolRiskAssessmentService.js';
import { ClientToolSetsContribution } from './tools/clientToolSetsContribution.js';
import { RenameToolContribution } from './tools/renameTool.js';
import { UsagesToolContribution } from './tools/usagesTool.js';
import './voiceClient/micCaptureService.js';
import './voiceClient/ttsPlaybackService.js';
import './voiceClient/voiceClientService.js';
import './voiceClient/voiceSessionController.js';
import './voiceClient/voiceToolDispatchService.js';
import './voiceInputMode/voiceInputMode.js';
import { ChatVoiceInputModeAction, ChatVoiceInputModeToggleListenAction, registerVoiceInputModeSimulateActions } from './voiceInputMode/voiceInputModeActionViewItem.js';

import { ChatContextKeys } from '../common/actions/chatContextKeys.js';
import { AICustomizationManagementCommands } from '../common/aiCustomizationWorkspaceService.js';

import { ChatAccessibilityService } from './accessibility/chatAccessibilityService.js';
import './aiCustomization/aiCustomizationItemsModel.js';
import './aiCustomization/aiCustomizationManagement.contribution.js';
import './aiCustomization/aiCustomizationWorkspaceService.js';
import './aiCustomization/customizationHarnessService.js';
import './attachments/chatAttachmentModel.js';
import { ChatAttachmentResolveService, IChatAttachmentResolveService } from './attachments/chatAttachmentResolveService.js';
import { ChatContextPickService, IChatContextPickService } from './attachments/chatContextPickService.js';
import { ChatReferenceAttachmentWidgetContribution } from './attachments/chatReferenceAttachmentWidget.contribution.js';
import { TranscriptContextAttachmentWidgetContribution } from './attachments/transcriptContextAttachmentWidget.contribution.js';
import { ChatViewId, IChatAccessibilityService, IChatCodeBlockContextProviderService, IChatPasteTargetService, IChatWidgetService, IQuickChatService, isIChatResourceViewContext, isIChatViewViewContext } from './chat.js';
import { ChatEditingEditorAccessibility } from './chatEditing/chatEditingEditorAccessibility.js';
import { registerChatEditorActions } from './chatEditing/chatEditingEditorActions.js';
import { ChatEditingEditorContextKeys } from './chatEditing/chatEditingEditorContextKeys.js';
import { ChatEditingEditorOverlay } from './chatEditing/chatEditingEditorOverlay.js';
import { ChatEditingService } from './chatEditing/chatEditingServiceImpl.js';
import { ChatEditingNotebookFileSystemProviderContrib } from './chatEditing/notebook/chatEditingNotebookFileSystemProvider.js';
import './chatManagement/chatManagement.contribution.js';
import { ChatOutlineCreator } from './chatOutlineCreator.js';
import { ChatLanguageModelsDataContribution, LanguageModelsConfigurationService } from './languageModelsConfigurationService.js';
import { ChatMarkdownAnchorService, IChatMarkdownAnchorService } from './widget/chatContentParts/chatMarkdownAnchorService.js';
import { ChatLayoutService } from './widget/chatLayoutService.js';
import { ChatMcpAppEditor, ChatMcpAppEditorInput } from './widget/chatContentParts/toolInvocationParts/chatMcpAppEditor.js';
import './widget/input/chatInputNoticeHub.js';
import './widget/input/chatInputNotificationService.js';
import { ChatInputBoxContentProvider } from './widget/input/editor/chatEditorInputContentProvider.js';
import { ChatInputSessionLinkProvider } from './widget/input/editor/chatInputSessionLinkProvider.js';
import { ChatEditor, IChatEditorOptions } from './widgetHosts/editor/chatEditor.js';
import { ChatEditorInput, ChatEditorInputSerializer } from './widgetHosts/editor/chatEditorInput.js';

import { ILanguageModelsConfigurationService } from '../common/languageModelsConfiguration.js';
import { IAgentPluginRepositoryService } from '../common/plugins/agentPluginRepositoryService.js';
import { AgentPluginEnablementService, IAgentPluginEnablementService } from '../common/plugins/agentPluginEnablement.js';
import { AgentPluginService, ConfiguredAgentPluginDiscovery, CopilotCliAgentPluginDiscovery, ExtensionAgentPluginDiscovery, MarketplaceAgentPluginDiscovery } from '../common/plugins/agentPluginServiceImpl.js';
import { IPluginGitService } from '../common/plugins/pluginGitService.js';
import { IPluginInstallService } from '../common/plugins/pluginInstallService.js';
import { DEFAULT_PLUGIN_MARKETPLACE } from '../common/plugins/marketplaceReference.js';
import { IPluginMarketplaceService, PluginMarketplaceService } from '../common/plugins/pluginMarketplaceService.js';
import { IWorkspacePluginSettingsService, WorkspacePluginSettingsService } from '../common/plugins/workspacePluginSettingsService.js';
import { VALID_PROMPT_FOLDER_PATTERN } from '../common/promptSyntax/utils/promptFilesLocator.js';
import { IToolResultCompressor } from '../common/tools/toolResultCompressor.js';
import { ChatResponseAccessibleView } from './accessibility/chatResponseAccessibleView.js';
import { ChatTerminalOutputAccessibleView } from './accessibility/chatTerminalOutputAccessibleView.js';
import { ChatBackgroundShellOutputAccessibleView } from './accessibility/chatBackgroundShellOutputAccessibleView.js';
import { AgentPluginCommandsContribution } from './agentPluginCommands.js';
import { AgentPluginEditor } from './agentPluginEditor/agentPluginEditor.js';
import { AgentPluginEditorInput } from './agentPluginEditor/agentPluginEditorInput.js';
import { AgentPluginRepositoryService } from './agentPluginRepositoryService.js';
import { AgentHostImportConversationStore, IAgentHostImportConversationStore } from './agentSessions/agentHost/agentHostImportConversationStore.js';
import { AgentHostPolicyContinuationService, ContinueAgentHostChatInCopilotAction, IAgentHostPolicyContinuationService } from './agentSessions/agentHost/agentHostPolicyContinuation.js';
import { ISessionSummaryHoverService, SessionSummaryHoverService } from './agentSessions/sessionSummaryHoverService.js';
import { ChatDynamicVariableModel } from './attachments/chatDynamicVariables.js';
import { ChatImplicitContextContribution } from './attachments/chatImplicitContext.js';
import { ChatPasteTargetService } from './attachments/chatPasteTargetService.js';
import { ChatVariablesService } from './attachments/chatVariables.js';
import { ChatImageCarouselService, IChatImageCarouselService } from './chatImageCarouselService.js';
import { EditorChatUsageContribution } from './editorChatUsage.contribution.js';
import { CustomAgentUsageContribution } from './customAgentUsage.contribution.js';
import { ChatDailyUsageContribution } from './chatDailyUsage.contribution.js';
import { ChatOutputRendererService, IChatOutputRendererService } from './chatOutputItemRenderer.js';
import { ChatCompatibilityNotifier, ChatExtensionPointHandler } from './chatParticipant.contribution.js';
import { ChatPetAchievementsAccessibilityHelp, ChatPetContextContribution, ChatPetCustomizationAchievementContribution, ChatPetEditingAchievementContribution } from './chatPetAchievements.contribution.js';
import { ChatPetService, IChatPetService } from './chatPetService.js';
import { ChatPetWidgetService, IChatPetWidgetService } from './widget/chatPetWidgetService.js';
import { ChatPromoNotificationContribution } from './chatPromoNotification.js';
import { ChatExpNotificationContribution } from './expNotification/chatExpNotificationContribution.js';
import { ChatQuotaNotificationContribution } from './chatQuotaNotification.js';
import { ChatRepoInfoContribution } from './chatRepoInfo.js';
import { ChatSetupContribution, ChatTeardownContribution } from './chatSetup/chatSetupContributions.js';
import { ChatEntitlementSimulationContribution, SimulateChatEntitlementAction } from './chatSetup/chatEntitlementSimulation.js';
import { ChatMicrosoftSignInProbeContribution, ChatMicrosoftSignInProbeService, IChatMicrosoftSignInProbeService } from './chatSetup/chatSetupMicrosoftProbe.js';
import { ChatSessionOptionSlashCommandsContribution, ChatSlashCommandsContribution } from './chatSlashCommands.js';
import { BtwSlashCommandContribution } from './btwSlashCommand.js';
import { EditorSideChatProviderContribution } from './chatSideChatProvider.js';
import { AskSelectionInSideChatAction, EditorResponseSelectionSideChatContribution } from './responseSelectionSideChatController.js';
import { ChatStatusBarEntry } from './chatStatus/chatStatusEntry.js';
import { CodexStatusBarEntry } from './chatStatus/codexStatusEntry.js';
import { ChatTipService, IChatTipService } from './chatTipService.js';
import { ChatWindowNotifier } from './chatWindowNotifier.js';
import { AIChatCustomizationsUrlHandler } from './aiCustomization/aiCustomizationUrlHandler.js';
import { AgentPluginRecommendations } from './claudePluginRecommendations.js';
import { ChatCodeBlockContextProviderService } from './codeBlockContextProviderService.js';
import { ExploreAgentDefaultModel } from './exploreAgentDefaultModel.js';
import { ChatDefaultModelNames } from './chatDefaultModelNames.js';
import { HasByokModelsContribution } from './hasByokModelsContribution.js';
import { PlanAgentDefaultModel } from './planAgentDefaultModel.js';
import './planReviewFeedback/planReviewFeedbackEditorOverlay.js';
import { IPlanReviewFeedbackService, PlanReviewFeedbackService } from './planReviewFeedback/planReviewFeedbackService.js';
import { PluginAutoUpdate } from './pluginAutoUpdate.js';
import { BrowserPluginGitCommandService } from './pluginGitCommandService.js';
import { PluginInstallService } from './pluginInstallService.js';
import { PluginUrlHandler } from './pluginUrlHandler.js';
import './promptSyntax/promptCodingAgentActionContribution.js';
import { PromptToolsCodeLensProvider } from './promptSyntax/promptToolsCodeLensProvider.js';
import './promptSyntax/promptToolSetsCodeLensProvider.js';
import { PromptUrlHandler } from './promptSyntax/promptUrlHandler.js';
import './promptTimeline/promptTimeline.contribution.js';
import { LanguageModelToolsConfirmationService } from './tools/languageModelToolsConfirmationService.js';
import { LanguageModelToolsService, globalAutoApproveDescription } from './tools/languageModelToolsService.js';
import { ToolResultCompressorService } from './tools/toolResultCompressorService.js';
import { ConfigureToolSets, UserToolSetsContributions } from './tools/toolSetsContribution.js';
import { UtilityModelContribution, UtilitySmallModelContribution } from './utilityModelContribution.js';
import { ChatViewsWelcomeHandler } from './viewsWelcome/chatViewsWelcomeHandler.js';
import './widget/chatContentParts/chatSubagentOpenChat.js';
import { ChatFindAccessibilityHelp } from './widget/chatFind/chatFindAccessibilityHelp.js';
import { ChatWidget } from './widget/chatWidget.js';
import { ChatWidgetService } from './widget/chatWidgetService.js';
import { IChatSuggestedRequestService, IChatInputSuggestionService, IChatSessionAttentionService } from '../common/sessionObserver/chatSessionObserver.js';
import { ChatSuggestedRequestService } from './sessionObserver/chatSuggestedRequestService.js';
import { ChatInputSuggestionService, ChatInputSuggestionTakeContrib } from './sessionObserver/chatInputSuggestionService.js';
import { ChatSessionAttentionService } from './sessionObserver/chatSessionAttentionService.js';
import { IChatViewHostService } from './chatViewHost.js';
import { ChatViewHostService } from './widgetHosts/viewPane/chatViewHostService.js';
import { ChatQueuePickerRendering } from './widget/input/chatQueuePickerActionItem.js';
import './widget/input/editor/agentHostInputCompletions.js';
import './widget/input/editor/agentHostQuestionAnswerCompletions.js';
import './widget/input/editor/chatInputCommandArgumentHint.js';
import './widget/input/editor/chatInputCompletions.js';
import './widget/input/editor/chatInputEditorContrib.js';
import './widget/input/editor/chatInputEditorHover.js';
import { ChatPasteProvidersFeature } from './widget/input/editor/chatPasteProviders.js';
import { QuickChatService } from './widgetHosts/chatQuick.js';
import { IRepositoryPickerOptions, PICK_REPOSITORY_COMMAND_ID, RepositoryPicker } from './agentSessions/repositoryPicker.js';

CommandsRegistry.registerCommand('_chat.notifyQuestionCarouselAnswer', (accessor: ServicesAccessor, resolveId: string, answers?: import('../common/chatService/chatService.js').IChatQuestionAnswers) => {
	accessor.get(IChatService).notifyQuestionCarouselAnswer('', resolveId, answers);
});

CommandsRegistry.registerCommand(PICK_REPOSITORY_COMMAND_ID, async (accessor: ServicesAccessor, repositoriesCommand: string, options?: IRepositoryPickerOptions) => {
	if (typeof repositoriesCommand !== 'string' || !repositoriesCommand || repositoriesCommand === PICK_REPOSITORY_COMMAND_ID) {
		throw new Error('A repository search command is required');
	}
	const commandService = accessor.get(ICommandService);
	const store = new DisposableStore();
	try {
		const picker = store.add(accessor.get(IInstantiationService).createInstance(RepositoryPicker));
		return await picker.pickRepository(async query => {
			const repositories = await commandService.executeCommand<readonly string[]>(repositoriesCommand, query);
			if (!Array.isArray(repositories) || !repositories.every(repository => typeof repository === 'string')) {
				throw new Error('The repository search command did not return repository names');
			}
			return repositories;
		}, options ?? undefined); // `undefined` arrives as `null` over the extension host RPC
	} finally {
		store.dispose();
	}
});

const toolReferenceNameEnumValues: string[] = [];
const toolReferenceNameEnumDescriptions: string[] = [];

// Register JSON schema for hook files
const jsonContributionRegistry = Registry.as<IJSONContributionRegistry>(JSONExtensions.JSONContribution);
jsonContributionRegistry.registerSchema(HOOK_SCHEMA_URI, hookFileSchema);

// Register configuration
const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
const migrationsTabLink = createMarkdownCommandLink({
	id: AICustomizationManagementCommands.OpenEditor,
	text: nls.localize('chat.locations.migrate', "Migrations tab"),
	tooltip: nls.localize('chat.locations.migrate.tooltip', "Open the Migrations Tab"),
	arguments: [{ migration: true }],
});
configurationRegistry.registerConfiguration({
	id: 'chatSidebar',
	title: nls.localize('interactiveSessionConfigurationTitle', "Chat"),
	type: 'object',
	properties: {
		'chat.experimentalSessionsWindowOverride': {
			type: 'boolean',
			description: nls.localize('chat.experimentalSessionsWindowOverride', "When true, enables sessions-window-specific behavior for extensions."),
			default: false,
			tags: ['experimental'],
			agentsWindow: { default: true },
		},
		[ChatConfiguration.ExperimentalModePermissionsPicker]: {
			type: 'boolean',
			description: nls.localize('chat.experimentalModePermissionsPicker', "Shows mode and permissions in a combined picker with expandable permission choices for Copilot Agent Host sessions."),
			default: true,
			tags: ['experimental'],
		},
		'chat.fontSize': {
			type: 'number',
			description: nls.localize('chat.fontSize', "Controls the font size in pixels in chat messages and the chat input."),
			default: 13,
			minimum: 6,
			maximum: 100
		},
		'chat.fontFamily': {
			type: 'string',
			description: nls.localize('chat.fontFamily', "Controls the font family in chat messages."),
			default: 'default'
		},
		[ChatConfiguration.MaxContentWidth]: {
			type: 'number',
			markdownDescription: nls.localize('chat.maxContentWidth', "Controls the maximum width in pixels of chat messages and the chat input. Set to `0` to use the full available width."),
			default: CHAT_DEFAULT_MAX_CONTENT_WIDTH,
			minimum: 0
		},
		'dictation.enabled': {
			type: 'boolean',
			markdownDescription: nls.localize('dictation.enabled', "Enables dictation across the product (chat input, editor, and terminal). When enabled, a microphone button appears in the chat input and the dictation shortcut becomes available. Desktop uses the selected transcription model; web uses cloud transcription."),
			default: true,
			tags: ['experimental'],
			policy: {
				name: 'DictationEnabled',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.131',
				localization: {
					description: {
						key: 'dictation.enabled.policy',
						value: nls.localize('dictation.enabled.policy', "Controls whether dictation is available across the product (chat input, editor, and terminal).")
					}
				},
			}
		},
		'dictation.model': {
			type: 'string',
			enum: [
				DEFAULT_LOCAL_TRANSCRIPTION_MODEL,
				DICTATION_MAI_MODEL_ID,
			],
			enumItemLabels: [
				nls.localize('dictation.model.nemotronMultilingual.label', "Nemotron 3.5 ASR (Multilingual) — On-Device"),
				nls.localize('dictation.model.mai.label', "MAI — Cloud"),
			],
			markdownEnumDescriptions: [
				nls.localize('dictation.model.nemotronMultilingual', "NVIDIA Nemotron 3.5 multilingual streaming RNN-T, run on-device through Microsoft Foundry Local. Works offline; no audio leaves the device. Automatic language selection follows the Voice Mode language setting; when that setting is Automatic, dictation uses the configured display language when supported, then the system or browser locale, with model detection as a fallback. Downloaded on first use and cached on disk."),
				nls.localize('dictation.model.mai', "Cloud transcription through the same Microsoft AI voice service used by Voice Mode. Requires a network connection and GitHub sign-in; audio is streamed to the service."),
			],
			markdownDescription: nls.localize('dictation.model', "The model used for dictation. On-device models download on first use and run locally through Microsoft Foundry Local; the cloud option streams audio to the Microsoft AI voice service. On the web, user and default on-device selections use cloud transcription because local transcription is unsupported. If policy requires on-device transcription, dictation is unavailable on the web."),
			default: isWeb ? DICTATION_MAI_MODEL_ID : DEFAULT_LOCAL_TRANSCRIPTION_MODEL,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			policy: {
				name: 'DictationModel',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.136',
				localization: {
					description: {
						key: 'dictation.model.policy',
						value: nls.localize('dictation.model.policy', "Controls the transcription model used for dictation.")
					},
					enumDescriptions: [
						{
							key: 'dictation.model.nemotronMultilingual.policy',
							value: nls.localize('dictation.model.nemotronMultilingual.policy', "Use the on-device transcription model. Audio does not leave the device.")
						},
						{
							key: 'dictation.model.mai.policy',
							value: nls.localize('dictation.model.mai.policy', "Use the cloud transcription service. Audio is streamed to the service.")
						},
					]
				},
			}
		},
		[DictationSettingId.ShowTranscript]: {
			type: 'boolean',
			markdownDescription: nls.localize('dictation.showTranscript', "Controls whether the transcript is shown while dictating. The final transcript is inserted when dictation ends."),
			default: true,
			tags: ['experimental']
		},
		[DictationSettingId.ShowButton]: {
			type: 'boolean',
			markdownDescription: nls.localize('dictation.showButton', "Controls whether the dictation microphone button is shown in the chat input. When hidden, dictation can still be started with its keyboard shortcut."),
			default: true,
			tags: ['experimental']
		},
		'dictation.experimental.llmCleanup': {
			type: 'boolean',
			markdownDescription: nls.localize('dictation.experimental.llmCleanup', "Experimental: when dictation ends, the final transcript is passed through a small language model to restore punctuation, capitalization, paragraphs, and lists. Requires Copilot to be enabled; the transcript is sent to the language model for cleanup. Falls back to the raw transcript when no model is available. Use [dictation instructions](command:{0}) to customize terminology and formatting.", CONFIGURE_DICTATION_INSTRUCTIONS_ACTION_ID),
			default: true,
			tags: ['experimental'],
			policy: {
				name: 'DictationLLMCleanup',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.136',
				localization: {
					description: {
						key: 'dictation.experimental.llmCleanup.policy',
						value: nls.localize('dictation.experimental.llmCleanup.policy', "Controls whether final dictation transcripts are sent to a language model for cleanup.")
					}
				},
			}
		},
		'dictation.experimental.llmCleanupModel': {
			type: 'string',
			enum: ['auto', 'copilot-utility-small', 'gpt-5.6-luna'],
			markdownDescription: nls.localize('dictation.experimental.llmCleanupModel', "Controls the language model used for experimental dictation cleanup. `auto` follows the experiment-provided default."),
			default: 'auto',
			tags: ['experimental'],
			experiment: {
				mode: 'auto'
			}
		},
		'chat.editor.fontSize': {
			type: 'number',
			description: nls.localize('interactiveSession.editor.fontSize', "Controls the font size in pixels in chat codeblocks."),
			default: isMacintosh ? 12 : 14,
		},
		'chat.editor.fontFamily': {
			type: 'string',
			description: nls.localize('interactiveSession.editor.fontFamily', "Controls the font family in chat codeblocks."),
			default: 'default'
		},
		'chat.editor.fontWeight': {
			type: 'string',
			description: nls.localize('interactiveSession.editor.fontWeight', "Controls the font weight in chat codeblocks."),
			default: 'default'
		},
		'chat.editor.wordWrap': {
			type: 'string',
			description: nls.localize('interactiveSession.editor.wordWrap', "Controls whether lines should wrap in chat codeblocks."),
			default: 'off',
			enum: ['on', 'off']
		},
		'chat.editor.lineHeight': {
			type: 'number',
			description: nls.localize('interactiveSession.editor.lineHeight', "Controls the line height in pixels in chat codeblocks. Use 0 to compute the line height from the font size."),
			default: 0
		},
		[ChatConfiguration.AgentStatusEnabled]: {
			type: 'string',
			enum: ['hidden', 'badge', 'compact'],
			enumDescriptions: [
				nls.localize('chat.agentsControl.hidden', "The agent status indicator is hidden from the title bar."),
				nls.localize('chat.agentsControl.badge', "Shows the agent status as a badge next to the command center."),
				nls.localize('chat.agentsControl.compact', "Replaces the command center search box with a compact agent status indicator and unified chat widget."),
			],
			markdownDescription: nls.localize('chat.agentsControl.enabled', "Controls how the 'Agent Status' indicator appears in the title bar command center. When set to `hidden`, the indicator is not shown. Other values show the indicator and automatically enable {0}. The unread and in-progress session indicators require {1} to be enabled.", '`#window.commandCenter#`', '`#chat.viewSessions.enabled#`'),
			default: 'compact',
			tags: ['experimental']
		},
		[ChatConfiguration.UnifiedAgentsBar]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.unifiedAgentsBar.enabled', "Replaces the command center search box with a unified chat and search widget."),
			default: false,
			tags: ['experimental']
		},
		[ChatConfiguration.AgentSessionProjectionEnabled]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentSessionProjection.enabled', "Controls whether Agent Session Projection mode is enabled for reviewing agent sessions in a focused workspace."),
			default: false,
			tags: ['experimental'],
		},
		[ChatConfiguration.ShowExternalAgentSessions]: {
			type: 'string',
			enum: [AgentHostExternalSessionsMode.None, AgentHostExternalSessionsMode.Recent, AgentHostExternalSessionsMode.Last24Hours, AgentHostExternalSessionsMode.Last7Days, AgentHostExternalSessionsMode.Last30Days],
			enumDescriptions: [
				nls.localize('chat.agentSessions.showExternal.none', "Do not show external sessions."),
				nls.localize('chat.agentSessions.showExternal.recent', "Show the 2 most recently updated external sessions from the last 7 days, hiding any that are older than your 2 newest local sessions."),
				nls.localize('chat.agentSessions.showExternal.last24Hours', "Show external sessions updated in the last 24 hours."),
				nls.localize('chat.agentSessions.showExternal.last7Days', "Show external sessions updated in the last 7 days."),
				nls.localize('chat.agentSessions.showExternal.last30Days', "Show external sessions updated in the last 30 days."),
			],
			default: AgentHostExternalSessionsMode.Last7Days,
			markdownDescription: nls.localize('chat.agentSessions.showExternal', "Controls which external agent sessions are shown. External sessions are sessions that were created in a different application and have not received a message from this application yet."),
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostShowExternalSessionsConfigKey },
		},
		[ChatConfiguration.SaveBeforeSend]: {
			type: 'boolean',
			description: nls.localize('chat.saveBeforeSend', "Controls whether all dirty editors except untitled editors are saved before sending a chat message."),
			default: true,
		},
		'chat.implicitContext.enabled': {
			type: 'object',
			description: nls.localize('chat.implicitContext.enabled.1', "Enables automatically using the active editor as chat context for specified chat locations."),
			additionalProperties: {
				type: 'string',
				enum: ['never', 'first', 'always'],
				description: nls.localize('chat.implicitContext.value', "The value for the implicit context."),
				enumDescriptions: [
					nls.localize('chat.implicitContext.value.never', "Implicit context is never enabled."),
					nls.localize('chat.implicitContext.value.first', "Implicit context is enabled for the first interaction."),
					nls.localize('chat.implicitContext.value.always', "Implicit context is always enabled.")
				]
			},
			default: {
				'panel': 'always',
			},
			tags: ['experimental'],
			experiment: {
				mode: 'startup'
			},
			agentsWindow: { default: { 'panel': 'never' } },
		},
		'chat.implicitContext.suggestedContext': {
			type: 'boolean',
			markdownDescription: nls.localize('chat.implicitContext.suggestedContext', "Controls whether the new implicit context flow is shown. In Ask and Edit modes, the context will automatically be included. When using an agent, context will be suggested as an attachment. Selections are always included as context."),
			default: true,
			agentsWindow: { default: false },
		},
		'chat.implicitContext.includeActiveEditor': {
			type: 'boolean',
			markdownDescription: nls.localize('chat.implicitContext.includeActiveEditor', "When enabled, the active editor is automatically forwarded as context, even when it would otherwise only be suggested. Selections and explicitly attached files are always included regardless of this setting.\n\nNote: this setting currently only applies to Agent Host sessions (such as Copilot)."),
			default: true,
			tags: ['experimental'],
			agentsWindow: { default: false },
		},
		'chat.editing.autoAcceptDelay': {
			type: 'number',
			markdownDescription: nls.localize('chat.editing.autoAcceptDelay', "Delay after which changes made by chat are automatically accepted. Values are in seconds, `0` means disabled and `100` seconds is the maximum."),
			default: 0,
			minimum: 0,
			maximum: 100
		},
		'chat.editing.confirmEditRequestRemoval': {
			type: 'boolean',
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: nls.localize('chat.editing.confirmEditRequestRemoval', "Whether to show a confirmation before removing a request and its associated edits."),
			default: true,
		},
		'chat.editing.confirmEditRequestRetry': {
			type: 'boolean',
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: nls.localize('chat.editing.confirmEditRequestRetry', "Whether to show a confirmation before retrying a request and its associated edits."),
			default: true,
		},
		'chat.editing.explainChanges.enabled': {
			type: 'boolean',
			markdownDescription: nls.localize('chat.editing.explainChanges.enabled', "Controls whether the Explain button in the Chat panel and the Explain Changes context menu in the SCM view are shown. This is an experimental feature."),
			default: false,
			tags: ['experimental'],
			experiment: {
				mode: 'auto'
			}
		},
		[ChatConfiguration.RevealNextChangeOnResolve]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.editing.revealNextChangeOnResolve', "Controls whether the editor automatically reveals the next change after keeping or undoing a chat edit."),
			default: true,
		},
		[ChatConfiguration.OpenChangedFileInDiffEditor]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.editing.openChangedFileInDiffEditor.modifier', "Controls whether selecting a file in the changed files list of a chat response opens it in a diff editor showing the changes made by chat, or in a regular editor. Holding `{0}` while selecting the file opens it with the opposite behavior.", isMacintosh ? 'Option' : 'Alt'),
			default: true,
		},
		[ChatConfiguration.ReviewInDiffEditor]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.editing.reviewInDiffEditor', "Controls whether files changed by chat open in a diff editor instead of a regular editor that shows the changes inline. Applies when opening a file from the working set above the chat input or when navigating between changed files. The diff editor follows `#diffEditor.renderSideBySide#`."),
			default: false,
		},
		[ChatConfiguration.EditorWorkingSetEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.editor.workingSet.enabled', "Show Agent Host session changes as a working set above the chat input instead of the Changes pill in the editor window. Use its context menu to enable or disable Keep and Undo in both the working set and the editor, or choose Show Pill to turn this setting off. View All Edits opens all changed files in a diff editor. Hosts without a session changeset keep the Changes pill. Local and other chat harnesses are unaffected."),
			default: true,
			tags: ['experimental'],
			agentsWindow: { default: false, readOnly: true },
		},
		'chat.tips.enabled': {
			type: 'boolean',
			scope: ConfigurationScope.APPLICATION,
			description: nls.localize('chat.tips.enabled', "Controls whether tips are shown above user messages in chat. New tips are added frequently, so this is a helpful way to stay up to date with the latest features."),
			default: true,
		},
		'chat.upvoteAnimation': {
			type: 'string',
			enum: ['off', 'confetti', 'floatingThumbs', 'pulseWave', 'radiantLines'],
			enumDescriptions: [
				nls.localize('chat.upvoteAnimation.off', "No animation is shown."),
				nls.localize('chat.upvoteAnimation.confetti', "Shows a confetti burst animation around the thumbs up button."),
				nls.localize('chat.upvoteAnimation.floatingThumbs', "Shows floating thumbs up icons rising from the button."),
				nls.localize('chat.upvoteAnimation.pulseWave', "Shows expanding pulse rings from the button."),
				nls.localize('chat.upvoteAnimation.radiantLines', "Shows radiant lines emanating from the button."),
			],
			description: nls.localize('chat.upvoteAnimation', "Controls whether an animation is shown when clicking the thumbs up button on a chat response."),
			default: 'floatingThumbs',
		},
		'chat.experimental.detectParticipant.enabled': {
			type: 'boolean',
			deprecationMessage: nls.localize('chat.experimental.detectParticipant.enabled.deprecated', "This setting is deprecated. Please use `chat.detectParticipant.enabled` instead."),
			description: nls.localize('chat.experimental.detectParticipant.enabled', "Enables chat participant autodetection for panel chat."),
			default: null
		},
		[ChatConfiguration.IncrementalRendering]: {
			type: 'boolean',
			description: nls.localize('chat.experimental.incrementalRendering.enabled', "Enables incremental rendering with optional block-level animation when streaming chat responses."),
			default: false,
			tags: ['experimental'],
		},
		[ChatConfiguration.RichLinks]: {
			type: 'boolean',
			description: nls.localize('chat.experimental.richLinks.enabled', "Controls whether supported links in chat are rendered as rich links with live metadata. Enabling this may make authenticated requests to services such as GitHub."),
			default: false,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.IncrementalRenderingStyle]: {
			type: 'string',
			enum: ['none', 'fade', 'rise', 'blur', 'scale', 'slide', 'reveal'],
			enumDescriptions: [
				nls.localize('chat.experimental.incrementalRendering.animationStyle.none', "No animation. Content appears instantly."),
				nls.localize('chat.experimental.incrementalRendering.animationStyle.fade', "Simple opacity fade from 0 to 1."),
				nls.localize('chat.experimental.incrementalRendering.animationStyle.rise', "Content fades in while rising upward."),
				nls.localize('chat.experimental.incrementalRendering.animationStyle.blur', "Content fades in from a blurred state."),
				nls.localize('chat.experimental.incrementalRendering.animationStyle.scale', "Content scales up from slightly smaller."),
				nls.localize('chat.experimental.incrementalRendering.animationStyle.slide', "Content slides in from the left."),
				nls.localize('chat.experimental.incrementalRendering.animationStyle.reveal', "Content reveals top-to-bottom with a soft gradient edge."),
			],
			description: nls.localize('chat.experimental.incrementalRendering.animationStyle', "Controls the animation style for incremental rendering."),
			default: 'fade',
			tags: ['experimental'],
		},
		[ChatConfiguration.IncrementalRenderingBuffering]: {
			type: 'string',
			enum: ['off', 'word', 'paragraph'],
			enumDescriptions: [
				nls.localize('chat.experimental.incrementalRendering.buffering.off', "Renders content immediately as tokens arrive."),
				nls.localize('chat.experimental.incrementalRendering.buffering.word', "Reveals content word by word."),
				nls.localize('chat.experimental.incrementalRendering.buffering.paragraph', "Buffers content until a paragraph break before rendering."),
			],
			description: nls.localize('chat.experimental.incrementalRendering.buffering', "Controls how content is buffered before rendering during incremental rendering. Lower buffering levels render faster but may show incomplete sentences or partially formed markdown."),
			default: 'word',
			tags: ['experimental'],
		},
		[ChatConfiguration.CollapseCompletedResponses]: {
			type: 'boolean',
			description: nls.localize('chat.agent.collapseCompletedResponses', "Controls whether completed chat responses collapse intermediate work while keeping the final response visible."),
			default: true,
		},
		'chat.detectParticipant.enabled': {
			type: 'boolean',
			description: nls.localize('chat.detectParticipant.enabled', "Enables chat participant autodetection for panel chat."),
			default: true
		},
		[ChatConfiguration.ExperimentalStickyScrollEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.experimental.stickyScroll.enabled', "Controls whether chat requests use experimental tree-based sticky scroll instead of the sticky prompt header."),
			default: true,
			tags: ['experimental'],
		},
		[ChatConfiguration.InlineReferencesStyle]: {
			type: 'string',
			enum: ['box', 'link'],
			enumDescriptions: [
				nls.localize('chat.inlineReferences.style.box', "Display file and symbol references as boxed widgets with icons."),
				nls.localize('chat.inlineReferences.style.link', "Display file and symbol references as simple blue links without icons.")
			],
			description: nls.localize('chat.inlineReferences.style', "Controls how file and symbol references are displayed in chat messages."),
			default: 'box'
		},
		[ChatConfiguration.InlineAttachmentsEnabled]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.inlineAttachments.enabled', "Controls whether context attached to the chat input, such as files, folders, images, symbols, tools, and pull requests, is shown as pills inline with the prompt text at the position where it was added, instead of above the input. Each inline attachment behaves like a single character: move the cursor across it, select it, or delete it like text. Sent requests show the same pills inline, and still show attached images as thumbnails above their text. The prompt sent to the model mentions each pill by its attachment's name and location, and attaches each attachment once, however often it is mentioned."),
			default: true,
			tags: ['experimental'],
		},
		[ChatConfiguration.EditorAssociations]: {
			type: 'object',
			markdownDescription: nls.localize('chat.editorAssociations', "Configure [glob patterns](https://aka.ms/vscode-glob-patterns) to editors for opening files from chat (for example `\"*.md\": \"vscode.markdown.preview.editor\"`)."),
			additionalProperties: {
				type: 'string'
			},
			default: {
			}
		},
		[ChatConfiguration.NotifyWindowOnConfirmation]: {
			type: 'string',
			enum: ['off', 'windowNotFocused', 'always'],
			enumDescriptions: [
				nls.localize('chat.notifyWindowOnConfirmation.off', "Never show OS notifications for confirmations."),
				nls.localize('chat.notifyWindowOnConfirmation.windowNotFocused', "Show OS notifications for confirmations when the window is not focused."),
				nls.localize('chat.notifyWindowOnConfirmation.always', "Always show OS notifications for confirmations, even when the window is focused."),
			],
			description: nls.localize('chat.notifyWindowOnConfirmation', "Controls whether a chat session should present the user with an OS notification when a confirmation or question needs attention. This includes a window badge as well as notification toast."),
			default: 'windowNotFocused',
		},
		[ChatConfiguration.AutoReply]: {
			default: false,
			markdownDescription: nls.localize('chat.autoReply.description', "Automatically skip question carousels by telling the agent that the user is not available and to use its best judgment. This is an advanced setting and can lead to unintended choices or actions based on incomplete context."),
			type: 'boolean',
			scope: ConfigurationScope.APPLICATION_MACHINE,
			tags: ['experimental', 'advanced'],
			agentHost: { key: AgentHostAutoReplyEnabledConfigKey },
		},
		[ChatConfiguration.AutopilotAdvancedEnabled]: {
			type: 'boolean',
			restricted: true,
			markdownDescription: nls.localize('chat.autopilot.advanced.enabled', "Enables **Advanced Autopilot**, a single switch that turns on all advanced Autopilot behaviors that delegate more of the loop to the agent. Currently, after each Autopilot turn a small, fast model evaluates whether your original request is complete; if not, Autopilot keeps working using that evaluation as guidance for the next turn, instead of relying on the agent to signal completion itself."),
			default: false,
			tags: ['experimental'],
		},
		[ChatConfiguration.DefaultPermissionLevel]: {
			type: 'string',
			restricted: true,
			tags: ['chatPermissions'],
			enum: [ChatPermissionLevel.Default, ChatPermissionLevel.AutoApprove, ChatPermissionLevel.Autopilot],
			enumItemLabels: [
				nls.localize('chat.permissions.default.default.label', "Default Permissions"),
				nls.localize('chat.permissions.default.autoApprove.label', "Bypass Approvals"),
				nls.localize('chat.permissions.default.autopilot.label', "Autopilot (Preview)"),
			],
			enumDescriptions: [
				nls.localize('chat.permissions.default.default.description', "Start new chat sessions with Default Permissions."),
				nls.localize('chat.permissions.default.autoApprove.description', "Start new chat sessions in Bypass Approvals mode."),
				nls.localize('chat.permissions.default.autopilot.description', "Start new chat sessions in Autopilot mode."),
			],
			description: nls.localize('chat.permissions.default.settingDescription', "Controls the default permissions picker mode for new local chat sessions. You can still change the permission mode per session, and each session remembers the permission mode that was used. If your organization disables auto approval, new sessions use Default Permissions."),
			default: ChatPermissionLevel.Default,
		},
		[ChatConfiguration.DefaultConfiguration]: {
			type: 'object',
			restricted: true,
			tags: ['chatPermissions'],
			additionalProperties: false,
			properties: {
				mode: {
					type: 'string',
					enum: ['interactive', 'plan', 'autopilot'],
					enumDescriptions: [
						nls.localize('chat.defaultConfiguration.mode.interactive', "Interactive — step-by-step collaboration."),
						nls.localize('chat.defaultConfiguration.mode.plan', "Plan — plan first, execute when ready."),
						nls.localize('chat.defaultConfiguration.mode.autopilot', "Autopilot — autonomously iterate from start to finish."),
					],
					default: 'interactive',
					description: nls.localize('chat.defaultConfiguration.mode.description', "The starting mode for new agent sessions."),
				},
				approvals: {
					type: 'string',
					enum: [ChatDefaultPermissionLevel.Manual, ChatDefaultPermissionLevel.Assisted, ChatDefaultPermissionLevel.AllowAll],
					enumDescriptions: [
						nls.localize('chat.defaultConfiguration.approvals.manual', "Manual permissions — asks when approval settings don't apply."),
						nls.localize('chat.defaultConfiguration.approvals.assisted', "Assisted permissions — evaluates risk before running tools."),
						nls.localize('chat.defaultConfiguration.approvals.allowAll', "Allow All — runs tool calls without asking."),
					],
					default: ChatDefaultPermissionLevel.Manual,
					description: nls.localize('chat.defaultConfiguration.approvals.description', "The starting approval behavior for new agent sessions. If your organization disables auto approval, new sessions use Manual permissions."),
				},
			},
			default: { mode: 'interactive', approvals: ChatDefaultPermissionLevel.Manual },
			markdownDescription: nls.localize('chat.defaultConfiguration.settingDescription', "Controls the default configuration for new agent sessions (such as Copilot). You can still change the mode and approval behavior per session, and each session remembers what was used."),
			policyValueDescription: getDefaultConfigurationPolicyDescription,
			policy: {
				name: 'ChatDefaultConfiguration',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.144',
				value: managedDefaultConfigurationValue,
				managedSettings: {
					[COPILOT_DEFAULT_PERMISSIONS_MODE_KEY]: { type: 'string' },
					[COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY]: { type: 'boolean' },
					[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.defaultConfiguration.policy',
						value: nls.localize('chat.defaultConfiguration.policy', "Sets the default configuration for new agent sessions, as a JSON object with an optional \"mode\" (\"interactive\", \"plan\", or \"autopilot\") and \"approvals\" (\"manual\", \"assisted\", or \"allowAll\"). Users can still change them for each session.")
					}
				},
			},
		},
		[ChatConfiguration.DefaultModel]: {
			type: 'string',
			default: '',
			markdownDescription: nls.localize('chat.defaultModel.description', "The default model for new chat conversations. Use \"auto\" to let Copilot pick a model, a model family name (such as \"opus\" or \"gemini\") to use the latest available model in that family, or a full model id. An organization-managed default takes precedence over your saved preference, unless your organization lets your saved preference apply first. You can still switch the model within a conversation; each new conversation starts at the effective default."),
			policyValueDescription: policyValue => getDefaultModelPolicyDescription(policyValue, ChatDefaultModelNames.nameModel),
			managedDefaultDescription: managedSettings => getDefaultModelManagedDefaultDescription(managedSettings, ChatDefaultModelNames.nameModel),
			experiment: {
				mode: 'auto'
			},
			policy: {
				name: 'ChatDefaultModel',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedDefaultModelPolicyValue,
				managedSettings: {
					[COPILOT_MODEL_KEY]: { type: 'string' },
					[COPILOT_TOP_LEVEL_MODEL_KEY]: { type: 'string' },
					[COPILOT_MODEL_DEFAULT_MODE_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.defaultModel.policy',
						value: nls.localize('chat.defaultModel.policy', "Sets the default chat model for new conversations. Accepts \"auto\", a model family name (such as \"opus\" or \"gemini\"), or a full model id. Users can still switch the model within a conversation.")
					}
				},
			},
		},
		[ChatConfiguration.GlobalAutoApprove]: {
			default: false,
			markdownDescription: globalAutoApproveDescription.value,
			type: 'boolean',
			scope: ConfigurationScope.APPLICATION_MACHINE,
			restricted: true,
			tags: ['experimental', 'chatPermissions'],
			agentHost: { key: AgentHostGlobalAutoApproveEnabledConfigKey },
			policy: {
				name: 'ChatToolsAutoApprove',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.99',
				value: autoApprovePolicyValue,
				managedSettings: {
					[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'autoApprove3.description',
						value: nls.localize('autoApprove3.description', 'Global auto approve also known as "YOLO mode" disables manual approval completely for all tools in all workspaces, allowing the agent to act fully autonomously. This is extremely dangerous and is *never* recommended, even containerized environments like Codespaces and Dev Containers have user keys forwarded into the container that could be compromised.\n\nThis feature disables critical security protections and makes it much easier for an attacker to compromise the machine.\n\nNote: This setting only controls tool approval and does not prevent the agent from asking questions. To automatically answer agent questions, use the `#chat.autoReply#` setting.')
					}
				},
			}
		},
		[ChatConfiguration.AssistedPermissionsInstructions]: {
			type: 'string',
			default: '',
			editPresentation: EditPresentationTypes.Multiline,
			description: nls.localize('chat.permissions.assisted.instructions', "Custom instructions for the reviewer that decides which tool calls can run without asking when a Copilot session uses Assisted permissions. They take precedence over the reviewer's default guidance but cannot override permission rules, organization policy, or the sandbox, and they are not sent to the agent. Leave empty to use the default guidance."),
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			tags: ['chatPermissions'],
			agentHost: { key: AgentHostAssistedApprovalInstructionsConfigKey },
		},
		[ChatConfiguration.SessionSyncEnabled]: {
			default: false,
			markdownDescription: nls.localize('chat.sessionSync.enabled', "Enable session sync to GitHub.com. When enabled, Copilot session data is synced to your GitHub account for cross-device access and richer insights. Requires `#github.copilot.chat.localIndex.enabled#` to be enabled and `#telemetry.telemetryLevel#` to be set to `all`."),
			type: 'boolean',
			tags: ['experimental'],
			experiment: {
				mode: 'auto'
			},
			agentHost: {
				key: CopilotCliConfigKey.SessionSyncEnabled,
				scope: AgentHostConfigurationSyncScope.Local,
				derivedKeys: {
					[CopilotCliConfigKey.SessionSyncPolicy]: (_value, policy) => policy === false ? 'disabled' : policy === true ? 'enabled' : 'unmanaged',
				},
			},
			policy: {
				name: 'CopilotSessionSync',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.121',
				value: (policyData) => policyData.cloud_session_storage_enabled === false ? false : undefined,
				localization: {
					description: {
						key: 'chat.sessionSync.enabled.policy',
						value: nls.localize('chat.sessionSync.enabled.policy', "Enable session sync to GitHub.com for cross-device Copilot session history. When disabled by organization policy, session data is kept local only."),
					}
				},
			},
		},
		[ChatConfiguration.SessionSyncExcludeRepositories]: {
			type: 'array',
			items: { type: 'string' },
			default: [],
			markdownDescription: nls.localize('chat.sessionSync.excludeRepositories', "Repository patterns to exclude from session sync. Use exact `owner/repo` names or glob patterns like `my-org/*`. Sessions from matching repositories will only be stored locally."),
			tags: ['experimental', 'advanced'],
			agentHost: { key: CopilotCliConfigKey.SessionSyncExcludeRepositories, scope: AgentHostConfigurationSyncScope.Local },
		},
		[ChatConfiguration.AutoApproveEdits]: {
			default: DEFAULT_EDIT_AUTO_APPROVE_PATTERNS,
			restricted: true,
			tags: ['chatPermissions'],
			markdownDescription: nls.localize('chat.tools.autoApprove.edits', "Controls whether edits made by the agent are automatically approved. The default is to approve all edits except those made to certain files which have the potential to cause immediate unintended side-effects, such as `**/.vscode/*.json`.\n\nSet to `true` to automatically approve edits to matching files, `false` to always require explicit approval. The last pattern matching a given file will determine whether the edit is automatically approved."),
			type: 'object',
			additionalProperties: {
				type: 'boolean',
			},
			scope: ConfigurationScope.APPLICATION,
			agentHost: {
				key: AgentHostEditAutoApprovePatternsConfigKey,
				transform: mergeChatEditAutoApprovePatterns,
			},
		},
		[ChatConfiguration.AutoApprovedUrls]: {
			restricted: true,
			tags: ['chatPermissions'],
			default: {
				'https://code.visualstudio.com': true,
				'https://github.com/microsoft/vscode/wiki/*': true,
			},
			markdownDescription: nls.localize('chat.tools.fetchPage.approvedUrls', "Controls which URLs are automatically approved when requested by chat tools. Keys are URL patterns and values can be `true` to approve both requests and responses, `false` to deny, or an object with `approveRequest` and `approveResponse` properties for granular control.\n\nExamples:\n- `\"https://example.com\": true` - Approve all requests to example.com\n- `\"https://*.example.com\": true` - Approve all requests to any subdomain of example.com\n- `\"https://example.com/api/*\": { \"approveRequest\": true, \"approveResponse\": false }` - Approve requests but not responses for example.com/api paths"),
			type: 'object',
			additionalProperties: {
				oneOf: [
					{ type: 'boolean' },
					{
						type: 'object',
						properties: {
							approveRequest: { type: 'boolean' },
							approveResponse: { type: 'boolean' }
						}
					}
				]
			}
		},
		[ChatConfiguration.EligibleForAutoApproval]: {
			default: {},
			restricted: true,
			tags: ['chatPermissions'],
			markdownDescription: nls.localize('chat.tools.eligibleForAutoApproval', 'Controls which tools are eligible for automatic approval. Tools set to \'false\' will always present a confirmation and will never offer the option to auto-approve. The default behavior (or setting a tool to \'true\') may result in the tool offering auto-approval options.'),
			type: 'object',
			propertyNames: {
				enum: toolReferenceNameEnumValues,
				enumDescriptions: toolReferenceNameEnumDescriptions,
			},
			additionalProperties: {
				type: 'boolean',
			},
			examples: [
				{
					'fetch': false,
					'runTask': false
				}
			],
			policy: {
				name: 'ChatToolsEligibleForAutoApproval',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.107',
				localization: {
					description: {
						key: 'chat.tools.eligibleForAutoApproval',
						value: nls.localize('chat.tools.eligibleForAutoApproval', 'Controls which tools are eligible for automatic approval. Tools set to \'false\' will always present a confirmation and will never offer the option to auto-approve. The default behavior (or setting a tool to \'true\') may result in the tool offering auto-approval options.')
					}
				},
			}
		},
		[ChatConfiguration.ArtifactsEnabled]: {
			default: false,
			description: nls.localize('chat.artifacts.enabled', "Controls whether the artifacts view is available in chat."),
			type: 'boolean',
			tags: ['experimental']
		},
		[ChatConfiguration.ArtifactsRulesByMimeType]: {
			default: {
				'image/*': { groupName: 'Screenshots', onlyShowGroup: true }
			},
			description: nls.localize('chat.artifacts.rules.byMimeType', "Rules for extracting artifacts from tool results by MIME type. Maps MIME type patterns (e.g. 'image/*') to group configuration."),
			type: 'object',
			additionalProperties: {
				type: 'object',
				properties: {
					groupName: { type: 'string', description: nls.localize('chat.artifacts.rules.groupName', "Display name for the artifact group.") },
					onlyShowGroup: { type: 'boolean', description: nls.localize('chat.artifacts.rules.onlyShowGroup', "When true, show only the group header instead of individual items.") }
				},
				required: ['groupName']
			},
			tags: ['experimental']
		},
		[ChatConfiguration.ArtifactsRulesByFilePath]: {
			default: {
				'**/*plan*.md': { groupName: 'Plans' }
			},
			description: nls.localize('chat.artifacts.rules.byFilePath', "Rules for extracting artifacts from written files by file path pattern. Maps glob patterns to group configuration."),
			type: 'object',
			additionalProperties: {
				type: 'object',
				properties: {
					groupName: { type: 'string', description: nls.localize('chat.artifacts.rules.byFilePath.groupName', "Display name for the artifact group.") },
					onlyShowGroup: { type: 'boolean', description: nls.localize('chat.artifacts.rules.byFilePath.onlyShowGroup', "When true, show only the group header instead of individual items.") }
				},
				required: ['groupName']
			},
			tags: ['experimental']
		},
		[ChatConfiguration.ArtifactsRulesByMemoryFilePath]: {
			default: {
				'**/*plan*.md': { groupName: 'Plans' }
			},
			description: nls.localize('chat.artifacts.rules.byMemoryFilePath', "Rules for extracting artifacts from memory tool calls by memory file path pattern. Maps glob patterns to group configuration."),
			type: 'object',
			additionalProperties: {
				type: 'object',
				properties: {
					groupName: { type: 'string', description: nls.localize('chat.artifacts.rules.byMemoryFilePath.groupName', "Display name for the artifact group.") },
					onlyShowGroup: { type: 'boolean', description: nls.localize('chat.artifacts.rules.byMemoryFilePath.onlyShowGroup', "When true, show only the group header instead of individual items.") }
				},
				required: ['groupName']
			},
			tags: ['experimental']
		},
		'chat.undoRequests.restoreInput': {
			default: true,
			markdownDescription: nls.localize('chat.undoRequests.restoreInput', "Controls whether the input of the chat should be restored when an undo request is made. The input will be filled with the text of the request that was restored."),
			type: 'boolean',
		},
		'chat.editRequests': {
			markdownDescription: nls.localize('chat.editRequests', "Enables editing of requests in the chat. This allows you to change the request content and resubmit it to the model."),
			type: 'string',
			enum: ['inline', 'hover', 'input', 'none'],
			default: 'inline',
		},
		[ChatConfiguration.PasteAsAttachmentThreshold]: {
			markdownDescription: nls.localize('chat.pasteAsAttachmentThreshold', "The number of characters a paste must exceed before it is added to the chat input as an attachment instead of being inserted inline. Set this to a very large number to always paste inline."),
			type: 'number',
			minimum: 0,
			default: 10000,
		},
		[ChatConfiguration.ChatViewSessionsEnabled]: {
			type: 'boolean',
			default: true,
			description: nls.localize('chat.viewSessions.enabled', "Show chat agent sessions when chat is empty or to the side when chat view is wide enough."),
			agentsWindow: { default: false },
		},
		[ChatConfiguration.ChatViewSessionsOrientation]: {
			type: 'string',
			enum: ['stacked', 'sideBySide'],
			enumDescriptions: [
				nls.localize('chat.viewSessions.orientation.stacked', "Display chat sessions vertically stacked above the chat input unless a chat session is visible."),
				nls.localize('chat.viewSessions.orientation.sideBySide', "Display chat sessions side by side if space is sufficient, otherwise fallback to stacked above the chat input unless a chat session is visible.")
			],
			default: 'sideBySide',
			description: nls.localize('chat.viewSessions.orientation', "Controls the orientation of the chat agent sessions view when it is shown alongside the chat."),
		},
		[ChatConfiguration.ChatViewProgressBadgeEnabled]: {
			type: 'boolean',
			default: false,
			description: nls.localize('chat.viewProgressBadge.enabled', "Show a progress badge on the chat view when an agent session is in progress that is opened in that view."),
		},
		[ChatSessionArchiveActionWordingSettingId]: {
			type: 'string',
			enum: ['archive', 'done'],
			enumDescriptions: [
				nls.localize('chat.experimental.sessionArchiveActionWording.archive', "Use Archive, Archive All, Unarchive, and Unarchive All."),
				nls.localize('chat.experimental.sessionArchiveActionWording.done', "Use Mark as Done, Mark All as Done, Restore, and Restore All."),
			],
			default: 'done',
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			description: nls.localize('chat.experimental.sessionArchiveActionWording', "Controls the wording and icons used by actions that archive and unarchive chat sessions, as well as the label of the archived sessions section."),
		},
		[ChatConfiguration.AgentsHandoffTipMode]: {
			type: 'string',
			enum: ['hidden', 'default', 'custom'],
			enumDescriptions: [
				nls.localize('chat.agentsHandoffTip.mode.hidden', "Never show the handoff tip."),
				nls.localize('chat.agentsHandoffTip.mode.default', "Show the handoff tip with the default description."),
				nls.localize('chat.agentsHandoffTip.mode.custom', "Show the handoff tip with an alternate description."),
			],
			default: 'hidden',
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			description: nls.localize('chat.agentsHandoffTip.mode', "Controls the tip shown above the chat input offering to continue eligible agent sessions in the Agents Window."),
			deprecationMessage: nls.localize('chat.agentsHandoffTip.deprecated', "Use chat.agentsWindowBanner.enabled instead."),
		},
		[ChatConfiguration.BtwTipEnabled]: {
			type: 'boolean',
			default: true,
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			markdownDescription: nls.localize('chat.btwTip.enabled', "Controls whether the Agents Window shows a tip about using `/btw` to ask side questions."),
		},
		[ChatConfiguration.AutomateTipEnabled]: {
			type: 'boolean',
			default: false,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			markdownDescription: nls.localize('chat.automateTip.enabled', "Controls whether the Agents Window shows a tip about using `/automate` to create recurring automations."),
		},
		[ChatConfiguration.SendInBackgroundTipEnabled]: {
			type: 'boolean',
			default: false,
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			description: nls.localize('chat.sendInBackgroundTip.enabled', "Controls whether the Agents Window shows a tip about starting new sessions in the background."),
		},
		[ChatConfiguration.ComputerUseTipEnabled]: {
			type: 'boolean',
			default: true,
			experiment: { mode: 'startup' },
			description: nls.localize('chat.computerUseTip.enabled', "Controls whether chat tips can suggest turning on Computer Use in Copilot agent host chats where it is off."),
		},
		[CodexPreferAgentHostEditorSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.editor.codex.preferAgentHost', "When enabled, Codex sessions opened from the regular workbench (sidebar chat) run inside the agent host process using the Codex App Server instead of the OpenAI extension. Only one Codex implementation surfaces per window. Requires `#chat.agentHost.codexAgent.enabled#`."),
			default: true,
			experiment: { mode: 'startup' },
		},
		[CODEX_CONTINUATION_SETTING]: {
			type: 'boolean',
			default: false,
			included: false,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			description: nls.localize('chat.experimental.codexContinuation.enabled', "Offer to continue eligible Codex conversations with GitHub Copilot when nearing a ChatGPT usage limit."),
		},
		[CODEX_CONTINUATION_THRESHOLD_SETTING]: {
			type: 'number',
			default: CODEX_CONTINUATION_DEFAULT_THRESHOLD,
			minimum: 0,
			maximum: 100,
			included: false,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			description: nls.localize('chat.experimental.codexContinuation.thresholdPercent', "Minimum percentage of the five-hour or weekly ChatGPT usage limit consumed before offering to continue eligible Codex conversations with GitHub Copilot."),
		},
		[ChatConfiguration.ChatContextUsageEnabled]: {
			type: 'boolean',
			default: true,
			description: nls.localize('chat.contextUsage.enabled', "Show the context window usage indicator in the chat input."),
		},
		[ChatConfiguration.Verbose]: {
			type: 'boolean',
			default: true,
			description: nls.localize('chat.verbose', "Show request and completion timestamps. Hover over a completion timestamp to show the elapsed response time."),
		},
		...chatProgressConfigurationProperties,
		[ChatConfiguration.SessionStateIndicatorEnabled]: {
			type: 'boolean',
			default: false,
			markdownDescription: nls.localize('chat.experimental.sessionStateIndicator.enabled', "Enable state indicators around chat editor sessions that are in progress, need attention, or have an unvisited completion. Customize the borders with `chat.sessionStateIndicator.inProgressBorder`, `chat.sessionStateIndicator.needsInputBorder`, and `chat.sessionStateIndicator.unvisitedBorder` in `#workbench.colorCustomizations#`."),
			tags: ['experimental'],
		},
		[ChatConfiguration.NotifyWindowOnResponseReceived]: {
			type: 'string',
			enum: ['off', 'windowNotFocused', 'always'],
			enumDescriptions: [
				nls.localize('chat.notifyWindowOnResponseReceived.off', "Never show OS notifications for responses."),
				nls.localize('chat.notifyWindowOnResponseReceived.windowNotFocused', "Show OS notifications for responses when the window is not focused."),
				nls.localize('chat.notifyWindowOnResponseReceived.always', "Always show OS notifications for responses, even when the window is focused."),
			],
			default: 'windowNotFocused',
			description: nls.localize('chat.notifyWindowOnResponseReceived', "Controls whether a chat session should present the user with an OS notification when a response is received. This includes a window badge as well as notification toast."),
		},
		'chat.checkpoints.enabled': {
			type: 'boolean',
			default: true,
			description: nls.localize('chat.checkpoints.enabled', "Enables checkpoints in chat. Checkpoints allow you to restore the chat to a previous state."),
		},
		'chat.checkpoints.showFileChanges': {
			type: 'boolean',
			description: nls.localize('chat.checkpoints.showFileChanges', "Controls whether to show chat checkpoint file changes."),
			default: false
		},
		[mcpAccessConfig]: {
			type: 'string',
			description: nls.localize('chat.mcp.access', "Controls access to installed Model Context Protocol servers."),
			enum: [
				McpAccessValue.None,
				McpAccessValue.Registry,
				McpAccessValue.All
			],
			enumDescriptions: [
				nls.localize('chat.mcp.access.none', "No access to MCP servers."),
				nls.localize('chat.mcp.access.registry', "Allows access to MCP servers listed in the registry that VS Code is connected to."),
				nls.localize('chat.mcp.access.any', "Allow access to any installed MCP server.")
			],
			default: McpAccessValue.All,
			policy: {
				name: 'ChatMCP',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.99',
				value: (policyData) => {
					if (policyData.mcp === false) {
						return McpAccessValue.None;
					}
					if (policyData.mcpAccess === 'registry_only') {
						return McpAccessValue.Registry;
					}
					return undefined;
				},
				localization: {
					description: {
						key: 'chat.mcp.access',
						value: nls.localize('chat.mcp.access', "Controls access to installed Model Context Protocol servers.")
					},
					enumDescriptions: [
						{
							key: 'chat.mcp.access.none', value: nls.localize('chat.mcp.access.none', "No access to MCP servers."),
						},
						{
							key: 'chat.mcp.access.registry', value: nls.localize('chat.mcp.access.registry', "Allows access to MCP servers listed in the registry that VS Code is connected to."),
						},
						{
							key: 'chat.mcp.access.any', value: nls.localize('chat.mcp.access.any', "Allow access to any installed MCP server.")
						}
					]
				},
			}
		},
		[mcpAllowedServersConfig]: {
			type: ['array', 'null'],
			items: {
				type: 'object',
				additionalProperties: false,
				properties: {
					serverName: { type: 'string', minLength: 1, description: nls.localize('chat.mcp.allowedServers.serverName', "Match a server by its literal configured name. For local servers, names apply only when this allowlist has no command entries; for remote servers, only when it has no URL entries.") },
					serverUrl: { type: 'string', minLength: 1, description: nls.localize('chat.mcp.allowedServers.serverUrl', "Match a remote server by its URL, with case-insensitive scheme and host and a case-sensitive path. Supports `*` wildcards; a pattern with no path matches any path. Environment variable references expand on the host that connects to the server.") },
					serverCommand: { type: 'array', minItems: 1, items: { type: 'string' }, description: nls.localize('chat.mcp.allowedServers.serverCommand', "Match a local server by its exact command followed by its arguments, in order. Environment variable references expand on the host that runs the server.") },
				},
				oneOf: [
					{ required: ['serverName'] },
					{ required: ['serverUrl'] },
					{ required: ['serverCommand'] },
				],
			},
			markdownDescription: nls.localize('chat.mcp.allowedServers', "Enterprise-managed allowlist that controls which Model Context Protocol servers may be installed and run. When enforced by enterprise policy, this list replaces registry-only access restrictions, but MCP disablement and deny rules still apply. Local servers must match a command entry when any command entries exist; remote servers must match a URL entry when any URL entries exist. Otherwise, servers may match a literal name entry. An empty list allows no servers. If omitted, no allowlist restriction applies; the access setting (including registry-only access) and deny list still apply. Gallery checks evaluate available installation candidates; the selected command or URL is checked again after resolution. Delivered via enterprise policy for governance; this setting is not surfaced to end users."),
			default: null,
			scope: ConfigurationScope.APPLICATION,
			// Governance-only: delivered via the `ChatAllowedMcpServers` enterprise policy and hidden
			// from the Settings UI so it is not configurable by end users.
			included: false,
			policy: {
				name: 'ChatAllowedMcpServers',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.130',
				value: managedSettingValue(COPILOT_ALLOWED_MCP_SERVERS_KEY),
				managedSettings: {
					[COPILOT_ALLOWED_MCP_SERVERS_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.mcp.allowedServers.policy',
						value: nls.localize('chat.mcp.allowedServers.policy', "Allowlist of Model Context Protocol servers. When set, only servers matching an entry may be installed or run; omit entirely to allow all servers (subject to the deny list).")
					}
				},
			}
		},
		[mcpDeniedServersConfig]: {
			type: ['array', 'null'],
			items: {
				type: 'object',
				additionalProperties: false,
				properties: {
					serverName: { type: 'string', minLength: 1, description: nls.localize('chat.mcp.deniedServers.serverName', "Match a server by its configured name.") },
					serverUrl: { type: 'string', minLength: 1, description: nls.localize('chat.mcp.deniedServers.serverUrl', "Match a remote server by its URL, with case-insensitive scheme and host and a case-sensitive path. Supports `*` wildcards; a pattern with no path matches any path. Environment variable references expand on the host that connects to the server.") },
					serverCommand: { type: 'array', minItems: 1, items: { type: 'string' }, description: nls.localize('chat.mcp.deniedServers.serverCommand', "Match a local server by its exact command followed by its arguments, in order. Environment variable references expand on the host that runs the server.") },
				},
				oneOf: [
					{ required: ['serverName'] },
					{ required: ['serverUrl'] },
					{ required: ['serverCommand'] },
				],
			},
			markdownDescription: nls.localize('chat.mcp.deniedServers', "Enterprise-managed denylist of Model Context Protocol servers. Servers matching any entry are unconditionally blocked from being installed or run, even if they also match the allow list — deny rules always take precedence. Servers can be matched by name, remote URL pattern (with `*` wildcards), or local command invocation. Delivered via enterprise policy for governance; this setting is not surfaced to end users."),
			default: null,
			scope: ConfigurationScope.APPLICATION,
			// Governance-only: delivered via the `ChatDeniedMcpServers` enterprise policy and hidden
			// from the Settings UI so it is not configurable by end users.
			included: false,
			policy: {
				name: 'ChatDeniedMcpServers',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.130',
				value: managedSettingValue(COPILOT_DENIED_MCP_SERVERS_KEY),
				managedSettings: {
					[COPILOT_DENIED_MCP_SERVERS_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.mcp.deniedServers.policy',
						value: nls.localize('chat.mcp.deniedServers.policy', "Denylist of Model Context Protocol servers. Servers matching any entry are blocked from being installed or run, even if they also match the allow list; deny rules always take precedence.")
					}
				},
			}
		},
		[COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_CONFIG]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			included: false,
			description: nls.localize('chat.mcp.allowManagedServersOnly', "Use only the enterprise-managed MCP allowlist when deciding which servers may run."),
			policy: {
				name: 'ChatAllowManagedMcpServersOnly',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.132',
				value: managedSettingValue(COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_KEY),
				managedSettings: {
					[COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_KEY]: { type: 'boolean' },
				},
				localization: {
					description: {
						key: 'chat.mcp.allowManagedServersOnly.policy',
						value: nls.localize('chat.mcp.allowManagedServersOnly.policy', "Use only the enterprise-managed MCP allowlist when deciding which servers may run.")
					}
				},
			}
		},
		[mcpAutoStartConfig]: {
			type: 'string',
			description: nls.localize('chat.mcp.autostart', "Controls whether MCP servers should be automatically started when the chat messages are submitted."),
			default: McpAutoStartValue.NewAndOutdated,
			enum: [
				McpAutoStartValue.Never,
				McpAutoStartValue.OnlyNew,
				McpAutoStartValue.NewAndOutdated
			],
			enumDescriptions: [
				nls.localize('chat.mcp.autostart.never', "Never automatically start MCP servers."),
				nls.localize('chat.mcp.autostart.onlyNew', "Only automatically start new MCP servers that have never been run."),
				nls.localize('chat.mcp.autostart.newAndOutdated', "Automatically start new and outdated MCP servers that are not yet running.")
			],
			tags: ['experimental'],
		},
		[mcpAppsEnabledConfig]: {
			type: 'boolean',
			description: nls.localize('chat.mcp.ui.enabled', "Controls whether MCP servers can provide custom UI for tool invocations."),
			default: true,
			tags: ['experimental'],
		},
		[agentHostMcpLoginHintsSection]: {
			type: 'object',
			default: { defaults: {}, servers: {} },
			scope: ConfigurationScope.APPLICATION,
			additionalProperties: false,
			properties: {
				defaults: {
					type: 'object',
					additionalProperties: { type: 'string' },
					description: nls.localize('chat.agentHost.mcp.loginHints.defaults', "Default login hints for Agent Host MCP servers, keyed by authentication provider ID (for example, 'microsoft')."),
				},
				servers: {
					type: 'object',
					additionalProperties: { type: 'string' },
					description: nls.localize('chat.agentHost.mcp.loginHints.servers', "Account hints keyed by the configured Agent Host MCP server name. These override provider defaults."),
				},
			},
			markdownDescription: nls.localize('chat.agentHost.mcp.loginHints', "Preferred signed-in accounts for MCP servers in Agent Host sessions. Does not apply to the standard VS Code MCP runtime. Hints select existing sessions only; they are not forwarded to new sign-ins and do not grant account access. Per-server hints take precedence over remembered preferences, then provider defaults."),
		},
		[mcpEnterpriseManagedAuthIdpSection]: {
			type: 'object',
			default: {},
			scope: ConfigurationScope.APPLICATION,
			tags: ['preview', 'experimental'],
			additionalProperties: false,
			included: false,
			properties: {
				issuer: {
					type: 'string',
					format: 'uri',
					markdownDescription: nls.localize('mcp.enterpriseManagedAuth.idp.issuer', "The OAuth/OIDC issuer URL of the SSO authorization server. Must be an `https://` URL."),
				},
				clientId: {
					type: 'string',
					markdownDescription: nls.localize('mcp.enterpriseManagedAuth.idp.clientId', "The OAuth client ID registered with the SSO issuer for this device."),
				},
				clientSecret: {
					type: 'string',
					markdownDescription: nls.localize('mcp.enterpriseManagedAuth.idp.clientSecret', "The OAuth client secret paired with `clientId`. Intended for local development only."),
				},
			},
			markdownDescription: nls.localize('mcp.enterpriseManagedAuth.idp', "(Preview) The OAuth/OIDC IdP configuration used for enterprise-managed Model Context Protocol (MCP) servers. Typically delivered via enterprise policy (Windows Group Policy / macOS managed preferences / Linux `/etc/vscode/policy.json`); developers may hand-edit `settings.json` for local testing. Properties: `issuer` (HTTPS URL), `clientId`, `clientSecret`."),
			policy: {
				name: 'McpEnterpriseManagedAuthIdp',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.122',
				localization: {
					description: {
						key: 'mcp.enterpriseManagedAuth.idp.policy',
						value: nls.localize('mcp.enterpriseManagedAuth.idp.policy', "The OAuth/OIDC IdP configuration used for enterprise-managed Model Context Protocol (MCP) server authentication."),
					}
				}
			},
		},
		[mcpServerCollisionBehaviorSection]: {
			type: 'string',
			description: nls.localize('chat.mcp.collisionBehavior', "Controls behavior when multiple MCP servers are discovered with the same name. 'disable' disables lower-priority duplicates. 'suffix' appends numeric suffixes to disambiguate."),
			enum: [
				McpCollisionBehavior.Disable,
				McpCollisionBehavior.Suffix,
			],
			enumDescriptions: [
				nls.localize('chat.mcp.collisionBehavior.disable', "Disable lower-priority servers with duplicate names."),
				nls.localize('chat.mcp.collisionBehavior.suffix', "Append numeric suffixes to servers with duplicate names."),
			],
			default: McpCollisionBehavior.Disable,
		},
		[mcpServerSamplingSection]: {
			type: 'object',
			description: nls.localize('chat.mcp.serverSampling', "Configures which models are exposed to MCP servers for sampling (making model requests in the background). This setting can be edited in a graphical way under the `{0}` command.", 'MCP: ' + nls.localize('mcp.list', 'List Servers')),
			scope: ConfigurationScope.RESOURCE,
			additionalProperties: {
				type: 'object',
				properties: {
					allowedDuringChat: {
						type: 'boolean',
						description: nls.localize('chat.mcp.serverSampling.allowedDuringChat', "Whether this server is allowed to make sampling requests during its tool calls in a chat session."),
						default: true,
					},
					allowedOutsideChat: {
						type: 'boolean',
						description: nls.localize('chat.mcp.serverSampling.allowedOutsideChat', "Whether this server is allowed to make sampling requests outside of a chat session."),
						default: false,
					},
					allowedModels: {
						type: 'array',
						items: {
							type: 'string',
							description: nls.localize('chat.mcp.serverSampling.model', "A model the MCP server has access to."),
						},
					}
				}
			},
		},
		[AssistedTypes[AddConfigurationType.NuGetPackage].enabledConfigKey]: {
			type: 'boolean',
			description: nls.localize('chat.mcp.assisted.nuget.enabled.description', "Enables NuGet packages for AI-assisted MCP server installation. Used to install MCP servers by name from the central registry for .NET packages (NuGet.org)."),
			default: false,
			tags: ['experimental'],
			experiment: {
				mode: 'startup'
			}
		},
		[ChatConfiguration.ExtensionToolsEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.extensionToolsEnabled', "Enable using tools contributed by third-party extensions. These tools are also disabled when your organization disables MCP."),
			default: true,
			policy: {
				name: 'ChatAgentExtensionTools',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.99',
				localization: {
					description: {
						key: 'chat.extensionToolsEnabled',
						value: nls.localize('chat.extensionToolsEnabled', "Enable using tools contributed by third-party extensions. These tools are also disabled when your organization disables MCP.")
					}
				},
			}
		},
		[ChatConfiguration.PluginsEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.plugins.enabled', "Enable agent plugin integration in chat."),
			default: true,
			policy: {
				name: 'ChatPluginsEnabled',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.116',
				localization: {
					description: {
						key: 'chat.plugins.enabled',
						value: nls.localize('chat.plugins.enabled', "Enable agent plugin integration in chat."),
					}
				},
			},
		},
		[ChatConfiguration.PluginLocations]: {
			type: 'object',
			additionalProperties: { type: 'boolean' },
			restricted: true,
			markdownDescription: nls.localize('chat.pluginLocations', "Plugin directories to discover. Each key is a path that points directly to a plugin folder, and the value enables (`true`) or disables (`false`) it. Paths can be absolute, relative to the workspace root, or start with `~/` for the user's home directory."),
			scope: ConfigurationScope.MACHINE,
			tags: ['experimental'],
		},
		[ChatConfiguration.EnabledPlugins]: {
			type: 'object',
			additionalProperties: { type: 'boolean' },
			markdownDescription: nls.localize('chat.plugins.enabledPlugins', "Controls which [agent plugins](https://aka.ms/vscode-agent-plugins) are enabled or disabled. Keys are plugin IDs in `<plugin>@<marketplace>` form (where marketplace is defined in {1}); values enable (`true`) or disable (`false`) the plugin. Discovered alongside the path-keyed entries in {0}. When set by policy, entries are additive: plugins mapped to `true` are enabled in addition to the user's own plugins, and only plugins mapped to `false` are blocked from loading.", `\`#${ChatConfiguration.PluginLocations}#\``, `\`#${ChatConfiguration.PluginMarketplaces}#\``),
			scope: ConfigurationScope.APPLICATION,
			policy: {
				name: 'ChatEnabledPlugins',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.122',
				value: managedSettingValue(COPILOT_ENABLED_PLUGINS_KEY),
				managedSettings: {
					[COPILOT_ENABLED_PLUGINS_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.plugins.enabledPlugins.policy',
						value: nls.localize('chat.plugins.enabledPlugins.policy', "Plugin enablement. Keys are plugin IDs in `{plugin}@{marketplace}` form; values enable or disable the plugin."),
					}
				},
			},
		},
		[ChatConfiguration.PluginMarketplaces]: {
			type: 'array',
			items: {
				type: 'string',
			},
			markdownDescription: nls.localize('chat.plugins.marketplaces', "Plugin marketplaces to query. Entries may be GitHub shorthand (`owner/repo` or `owner/repo#ref`), direct Git repository URIs (`https://...git`, `ssh://...git`, or `git@host:path.git`, each optionally suffixed with `#ref`), or local repository URIs (`file:///...`). Equivalent GitHub shorthand and URI entries are deduplicated."),
			default: [DEFAULT_PLUGIN_MARKETPLACE],
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
		},
		[ChatConfiguration.ExtraMarketplaces]: {
			// Policy-only delivery slot for enterprise-managed marketplace entries (via the
			// `ChatExtraMarketplaces` policy). Consumers union this with `chat.plugins.marketplaces`.
			//
			// Stored as a named string map. Explicit update overrides are JSON-encoded
			// inside the value string so the Settings Editor can use its inline object renderer.
			// This ensures:
			//   - The Settings Editor (ComplexObject renderer) can display entries inline when
			//     managed by policy, rather than only showing "Edit in settings.json".
			//   - Marketplace names are preserved for `enabledPlugins["plugin@<name>"]` resolution.
			//
			type: 'object',
			additionalProperties: { type: ['string'] as ['string'] },
			default: {},
			scope: ConfigurationScope.APPLICATION,
			included: false,
			markdownDescription: nls.localize('chat.plugins.extraMarketplaces', "Enterprise-managed additional plugin marketplaces. Unioned with {0}. An entry's `autoUpdate` value overrides {1} for plugins from that marketplace.", `\`#${ChatConfiguration.PluginMarketplaces}#\``, '`#extensions.autoUpdate#`'),
			policy: {
				name: 'ChatExtraMarketplaces',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.122',
				value: managedSettingValue(COPILOT_EXTRA_MARKETPLACES_KEY),
				managedSettings: {
					[COPILOT_EXTRA_MARKETPLACES_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.plugins.extraMarketplaces.policy',
						value: nls.localize('chat.plugins.extraMarketplaces.policy', "Additional plugin marketplaces to query. Keys are marketplace names; values are GitHub shorthand (`owner/repo[#ref]`) or Git URIs (`{url}[#ref]`), optionally with an enterprise-managed auto-update override."),
					}
				},
			},
		},
		[COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			included: false,
			description: nls.localize('chat.customizations.strictPluginOnlyCustomization', "Blocks standalone user and workspace skills, agents, hooks, instructions, and MCP servers while keeping eligible plugin customizations available. When delivered through Copilot managed settings, also blocks executable Copilot extensions from user, workspace, and session directories."),
			policy: {
				name: 'ChatStrictPluginOnlyCustomization',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.132',
				value: managedSettingValue(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_KEY),
				managedSettings: {
					[COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_KEY]: { type: 'boolean' },
				},
				localization: {
					description: {
						key: 'chat.customizations.strictPluginOnlyCustomization.policy',
						value: nls.localize('chat.customizations.strictPluginOnlyCustomization.policy', "Blocks standalone user and workspace skills, agents, hooks, instructions, and MCP servers while keeping eligible plugin customizations available. When delivered through Copilot managed settings, also blocks executable Copilot extensions from user, workspace, and session directories.")
					}
				},
			}
		},
		[COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			included: false,
			description: nls.localize('chat.hooks.allowManagedOnly', "Allows hooks only from enterprise-managed sources and plugins force-enabled by policy."),
			policy: {
				name: 'ChatAllowManagedHooksOnly',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.132',
				value: managedSettingValue(COPILOT_ALLOW_MANAGED_HOOKS_ONLY_KEY),
				managedSettings: {
					[COPILOT_ALLOW_MANAGED_HOOKS_ONLY_KEY]: { type: 'boolean' },
				},
				localization: {
					description: {
						key: 'chat.hooks.allowManagedOnly.policy',
						value: nls.localize('chat.hooks.allowManagedOnly.policy', "Allows hooks only from enterprise-managed sources and plugins force-enabled by policy.")
					}
				},
			}
		},
		[ChatConfiguration.AgentEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.agent.enabled.description', "When enabled, agent mode can be activated from chat and tools in agentic contexts with side effects can be used."),
			default: true,
			order: 1,
			policy: {
				name: 'ChatAgentMode',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.99',
				value: (policyData) => policyData.chat_agent_enabled === false ? false : undefined,
				localization: {
					description: {
						key: 'chat.agent.enabled.description',
						value: nls.localize('chat.agent.enabled.description', "When enabled, agent mode can be activated from chat and tools in agentic contexts with side effects can be used."),
					}
				}
			}
		},
		[AgentNetworkDomainSettingId.NetworkFilter]: {
			markdownDescription: nls.localize('chat.agent.networkFilter', "When enabled, network access by agent tools (fetch tool, integrated browser) is restricted according to {0} and {1}. Domain filtering is also applied to those tools when {2} is enabled.\n\nChanges may not take full effect until VS Code is restarted.", `\`#${AgentNetworkDomainSettingId.AllowedNetworkDomains}#\``, `\`#${AgentNetworkDomainSettingId.DeniedNetworkDomains}#\``, `\`#${AgentSandboxSettingId.AgentSandboxEnabled}#\``),
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			policy: {
				name: 'ChatAgentNetworkFilter',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.116',
				localization: {
					description: {
						key: 'chat.agent.networkFilter',
						value: nls.localize('chat.agent.networkFilter', "When enabled, network access by agent tools (fetch tool, integrated browser) is restricted according to {0} and {1}. Domain filtering is also applied to those tools when {2} is enabled.\n\nChanges may not take full effect until VS Code is restarted.", `\`#${AgentNetworkDomainSettingId.AllowedNetworkDomains}#\``, `\`#${AgentNetworkDomainSettingId.DeniedNetworkDomains}#\``, `\`#${AgentSandboxSettingId.AgentSandboxEnabled}#\``),
					}
				}
			}
		},
		...chatNetworkDomainConfigurationProperties,
		[ChatConfiguration.DefaultNewSessionMode]: {
			type: 'string',
			description: nls.localize('chat.newSession.defaultMode', "The default mode for new chat sessions. When empty, the chat view's default mode is used."),
			default: '',
		},
		[ChatConfiguration.AgentHostDebugLogsDefaultExportLocation]: {
			type: 'string',
			pattern: '^((\\/|\\\\\\\\|[a-zA-Z]:\\\\).*)?$',
			patternErrorMessage: nls.localize('chat.agentHost.debugLogs.defaultExportLocation.error', "The default Agent Host debug-log export location must be an absolute path (for example, C:\\\\myFolder or /myFolder)."),
			description: nls.localize('chat.agentHost.debugLogs.defaultExportLocation', "The default folder for archives and folders created by the Developer: Export Agent Host Debug Logs command. When empty or unavailable, the default file-dialog location is used."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
			ignoreSync: true,
			tags: ['advanced'],
		},
		[ModelGatewaysSettingId]: {
			type: 'array',
			default: [],
			scope: ConfigurationScope.APPLICATION,
			ignoreSync: true,
			disallowConfigurationDefault: true,
			tags: ['experimental', 'advanced'],
			markdownDescription: nls.localize('chat.modelGateways', "Model gateways that VS Code can sign in to for Copilot agent hosts. Run **Chat: Manage Model Gateways** to approve a host for this window. The host calls the gateway directly. Requires `#{0}#`. Never include credentials here.", AgentHostByokModelsEnabledSettingId),
			policy: {
				name: 'ChatModelGateways',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.152',
				localization: {
					description: {
						key: 'chat.modelGateways.policy',
						value: nls.localize('chat.modelGateways.policy', "Sets the model gateways available for sign-in in VS Code. Supply a JSON array of gateway names, HTTPS base URLs, API formats, authentication options and model lists. The array replaces the user list. An empty array disables gateway sign-in. This policy does not grant access, enable BYOK or restrict other providers. Do not include credentials."),
					},
				},
			},
			items: {
				type: 'object',
				required: ['name', 'baseUrl', 'wireApi', 'authentication', 'models'],
				additionalProperties: false,
				properties: {
					name: { type: 'string', minLength: 1 },
					baseUrl: { type: 'string', pattern: '^https://', description: nls.localize('modelGateway.url', "HTTPS base URL, including the API version path, without the inference operation.") },
					wireApi: { type: 'string', enum: ['responses', 'completions'] },
					headers: { type: 'object', additionalProperties: { type: 'string' }, description: nls.localize('modelGateway.headers', "Non-secret routing headers, visible to all clients of the agent host.") },
					authentication: {
						type: 'object', additionalProperties: false, required: ['providerId', 'clientId', 'scopes'],
						properties: {
							providerId: { type: 'string', description: nls.localize('modelGateway.providerId', "Use microsoft for Entra ID. Other providers must declare support for the authorization server and client ID using the proposed authIssuers API.") },
							clientId: { type: 'string', minLength: 1 },
							tenantId: { type: 'string', description: nls.localize('modelGateway.tenantId', "Tenant GUID for Microsoft Entra ID.") },
							authorizationServer: { type: 'string', pattern: '^https://', description: nls.localize('modelGateway.issuer', "Issuer URL for other authentication providers.") },
							scopes: { type: 'array', minItems: 1, items: { type: 'string' } },
						},
					},
					models: {
						type: 'array', minItems: 1,
						items: {
							type: 'object', required: ['id'], additionalProperties: false,
							properties: {
								id: { type: 'string' }, name: { type: 'string' }, toolCalling: { type: 'boolean' }, vision: { type: 'boolean' },
								maxInputTokens: { type: 'integer', minimum: 1 }, maxOutputTokens: { type: 'integer', minimum: 1 }, maxContextWindowTokens: { type: 'integer', minimum: 1 },
								reasoningEfforts: { type: 'array', items: { type: 'string' } }, defaultReasoningEffort: { type: 'string' },
							},
						},
					},
				},
			},
		},
		[AgentHostByokDirectEndpointsSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.byokModels.directEndpoints.enabled', "When enabled, BYOK models that the Copilot agent can call directly are registered with local and remote agent hosts, which then call their endpoints with the provider group's API key, or for an Azure provider without a key, your Microsoft account's sign-in token, instead of sending each request through VS Code. Remote agent hosts call these endpoints from their own machine, so `localhost` and private network addresses refer to that machine and its network. Over a relayed connection, they only get the models when VS Code can encrypt the keys so that only the agent host can read them. Models whose settings cannot be applied this way, such as model options or request headers that may carry credentials, keep the current behavior. Requires `#{0}#`.", AgentHostByokModelsEnabledSettingId),
			default: false,
			// A workspace can't decide where API keys go.
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			// Turning it off ends turns on its models, so an assignment only takes effect on startup.
			experiment: { mode: 'startup' },
		},
		[AgentHostAgentDebugLogEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.agentDebugLog.enabled', "Enable agent debug logging for agent host sessions: surface their debug events in the agent debug panel. Takes effect immediately; only sessions that run while this is enabled are captured."),
			default: false,
			tags: ['experimental', 'advanced'],
			experiment: {
				mode: 'startup'
			},
		},
		[AgentHostAgentDebugLogMaxEventsSettingId]: {
			type: 'number',
			minimum: 10,
			markdownDescription: nls.localize('chat.agentHost.agentDebugLog.maxEventsInMemory', "Maximum number of debug events kept in memory per agent host session for the agent debug panel. Older events beyond this limit are dropped from the in-memory buffer, which also lowers the totals (such as token usage) shown in the panel overview."),
			default: 10000,
			tags: ['experimental', 'advanced'],
			experiment: {
				mode: 'startup'
			},
		},
		[AgentHostCustomTerminalToolEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.customTerminalTool.enabled', "When enabled, Copilot SDK sessions use the Agent Host terminal tool override instead of the SDK's default terminal behavior. Not supported on Windows, where sessions use the SDK's terminal and sandbox runtime."),
			default: false,
			restricted: true,
			tags: ['experimental', 'advanced'],
			policy: {
				name: 'ChatAgentHostCustomTerminalTool',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.137',
				value: managedSettingsDisabledValue,
				localization: {
					description: {
						key: 'chat.agentHost.customTerminalTool.enabled.policy',
						value: nls.localize('chat.agentHost.customTerminalTool.enabled.policy', "Enable the Agent Host custom terminal tool override for Copilot SDK sessions."),
					}
				}
			},
		},
		[AgentHostShellToolInitScriptEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.shellTool.initScript.enabled', "When enabled, Copilot SDK sessions load your shell profile (`~/.bashrc` on macOS and Linux, PowerShell profiles on Windows) and activate the Python environment selected for the workspace before each shell command. Python activation requires the Python Environments extension with `#python-envs.terminal.autoActivationType#` set to `shellStartup`. Local windows only."),
			default: false,
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[AgentHostCopilotSdkLogLevelSettingId]: {
			type: 'string',
			enum: [...copilotSdkLogLevelSettingValues],
			enumDescriptions: [
				nls.localize('chat.agentHost.copilotSdk.logLevel.info', "Log informational messages. Running VS Code with trace logging still enables all Copilot SDK runtime diagnostics."),
				nls.localize('chat.agentHost.copilotSdk.logLevel.trace', "Log all Copilot SDK runtime diagnostics."),
			],
			markdownDescription: nls.localize('chat.agentHost.copilotSdk.logLevel', "Controls the log level for the Copilot SDK runtime used by the local agent host. Changing this setting restarts the Copilot SDK client; active sessions are reloaded when next used."),
			default: 'info',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
		},
		[AgentHostCopilotRuntimePathSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.agentHost.copilot.runtimePath', "Absolute path to a local `copilot-runtime` executable. The bundled Copilot SDK wrapper remains in use. Empty uses the bundled runtime. Changing this setting restarts the Copilot SDK client after active turns finish."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
			ignoreSync: true,
			tags: ['experimental', 'advanced'],
			included: false,
			agentHost: {
				key: CopilotCliConfigKey.RuntimePath,
				scope: AgentHostConfigurationSyncScope.Local,
			},
		},
		...copilotPolicyHelperConfigurationProperties,
		[CopilotClaudeAdvisorEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.claudeAdvisor.enabled', "When enabled, Copilot Agent Host sessions using a supported Claude model can call the provider-native Advisor tool. Changing this setting restarts the Copilot SDK client after active turns finish."),
			default: false,
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotIndexedSearchEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.indexedSearch.enabled', "Controls whether local Copilot Agent Host sessions can use indexed search (tgrep) when the agent searches code in large local Git repositories. Indexed search builds an index for each repository clone, which uses disk space and runs background maintenance. When disabled, the agent's searches read files directly with ripgrep instead. Changing this setting restarts the Copilot SDK client after active turns finish."),
			default: true,
			experiment: { mode: 'auto' },
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotSearchSubagentEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.searchSubagent.enabled', "When enabled, local Copilot Agent Host sessions are offered the Copilot runtime's search subagent tool for codebase search. Applies to sessions when they launch or resume."),
			default: false,
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotSearchSubagentGrepNudgeSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.searchSubagent.grepNudge.enabled', "When enabled, Copilot Agent Host defers at most one grep search per user message during the first two user messages when the search subagent is enabled and available. Further grep calls proceed through normal permissions without another nudge. Does not affect searches inside subagents."),
			default: false,
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotSearchSubagentModelSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.copilot.searchSubagent.model', "CAPI model ID to use for the search subagent in local Copilot Agent Host sessions when `#chat.copilot.searchSubagent.enabled#` is enabled. Empty uses the runtime default. An unavailable model makes the search tool unavailable. Changing this setting restarts the Copilot SDK client after active turns finish."),
			default: '',
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotExploreAgentEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.exploreAgent.enabled', "When enabled, local Copilot Agent Host sessions can use the runtime's built-in Explore agent, independently of `#chat.copilot.searchSubagent.enabled#`. Applies to sessions when they launch or resume. Does not disable custom agents named Explore."),
			default: true,
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[AgentHostCopilotExecutionSubagentEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.copilot.executionSubagent.enabled', "When enabled, local Copilot Agent Host sessions opt into the Copilot runtime's execution subagent. The runtime's experiment assignments may override this default. When the runtime implementation is available, the extension-native execution tool is excluded from that session. This is independent of `#github.copilot.chat.executionSubagent.enabled#`, which controls the extension-native implementation. Changing this setting restarts the Copilot runtime after active turns finish."),
			default: false,
			experiment: { mode: 'startup' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[AgentHostCopilotExecutionSubagentModelSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.agentHost.copilot.executionSubagent.model', "Default model ID for the Copilot runtime's execution subagent. Empty inherits the parent session model. The runtime's experiment assignments may override this default. This does not affect the extension-native execution subagent's model. An unavailable model disables the runtime execution subagent. Changing this setting restarts the Copilot runtime after active turns finish."),
			default: DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL,
			experiment: { mode: 'startup' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[AgentHostOpus48PromptEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.opus48Prompt.enabled', "When enabled, Copilot SDK sessions running a Claude Opus 4.8 model apply Opus 4.8-tuned system-prompt section overrides on top of the default system message."),
			default: false,
			tags: ['experimental', 'advanced'],
		},
		[CopilotAdaptivePromptCacheVariantSettingId]: {
			type: 'string',
			enum: ['', ...copilotAdaptivePromptCacheVariants],
			markdownEnumDescriptions: [
				nls.localize('chat.copilot.adaptivePromptCache.variant.default', "Use the runtime default."),
				nls.localize('chat.copilot.adaptivePromptCache.variant.off', "Every request uses a 5-minute prompt cache lifetime."),
				nls.localize('chat.copilot.adaptivePromptCache.variant.ttlSelect', "After a warm-up, a request that follows an expired cache is cached for 1 hour; other requests use 5 minutes."),
				nls.localize('chat.copilot.adaptivePromptCache.variant.ttlSelectRefresh', "As `ttl_select`, with a longer warm-up, and an idle 1-hour cache is refreshed before it expires, for up to four hours."),
				nls.localize('chat.copilot.adaptivePromptCache.variant.ttlSelectRefreshKeepalive', "As `ttl_select_refresh`, and an idle 5-minute cache is also kept warm every 4.5 minutes, for up to 18 minutes."),
			],
			markdownDescription: nls.localize('chat.copilot.adaptivePromptCache.variant', "Selects how Copilot SDK sessions using Claude models choose a 5-minute or 1-hour prompt cache lifetime for each request. A 1-hour lifetime avoids rewriting the whole conversation into the cache after a pause, at a higher cache write price; keeping a cache warm sends background requests while the session is idle. Applies to new and resumed sessions."),
			default: '',
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotCompactionAtRunEndEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.copilot.compactionAtRunEnd.enabled', "When enabled, Copilot SDK sessions start a due conversation compaction as soon as the agent finishes its reply, while the prompt cache is still warm, instead of when the next message is sent. Applies to new and resumed sessions."),
			default: false,
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotContextManagementVariantSettingId]: {
			type: 'string',
			description: nls.localize('chat.copilot.contextManagement.variant', "Selects an experimental context management variant for Copilot SDK sessions."),
			default: '',
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotNextActionPredictionRolloutSettingId]: {
			type: ['boolean', 'null'],
			description: nls.localize('chat.copilot.nextActionPrediction.rollout', "Turns the Copilot runtime's Next Action Prediction rollout on or off for Copilot SDK sessions, overriding its default in both directions. Unset leaves the runtime's default. Applies to new and resumed sessions."),
			default: null,
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotHydraFusionHistoryScoringEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.copilot.hydraFusion.historyScoring.enabled', "When enabled, Copilot SDK sessions using HydraFusion send the previous user messages with each routing request, so short follow-ups such as \"go ahead\" are scored in the context of the task instead of on their own. Applies to new and resumed sessions."),
			default: false,
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotSecurityReviewSecretDetectionEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.securityReview.secretDetection.enabled', "When enabled, `/security-review` in Copilot SDK sessions also runs a purpose-built secret detection model alongside the existing analysis to find unstructured credentials, such as passwords without a recognizable token format. Requires preview features to be allowed by your organization. Applies to new and resumed sessions."),
			default: false,
			tags: ['preview'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotProgrammaticToolCallingEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.programmaticToolCalling.enabled', "Let Copilot write and run a short, sandboxed program to chain multiple tool calls and return only the final result, reducing round trips and context noise. Every tool call still follows your normal permissions. Applies to new and resumed sessions."),
			default: false,
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
			agentHost: { key: CopilotCliConfigKey.ProgrammaticToolCalling },
		},
		[CopilotCodeReviewAgentEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.codeReviewAgent.enabled', "When enabled, `/review` in Copilot SDK sessions hands off to the built-in Copilot code review agent, which reviews local changes with several independent reviewers, the way Copilot code review reviews pull requests. Requires preview features to be allowed by your organization. Applies to new and resumed sessions."),
			default: false,
			tags: ['preview'],
			experiment: { mode: 'auto' },
			scope: ConfigurationScope.APPLICATION,
		},
		[AgentHostCopilotProgressUpdatesPromptSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.copilot.progressUpdatesPrompt.enabled', "When enabled, Copilot SDK sessions running a GPT model or Auto are asked to send a brief user-visible update before their first tool call and while they work. Applies to new and resumed sessions."),
			default: false,
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[AgentHostCopilotIncludeCoAuthoredBySettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.copilot.includeCoAuthoredBy', "Controls whether Copilot Agent Host sessions, such as those in the Agents window, add a `Co-authored-by: Copilot` trailer to the commits they create. Takes effect when a session starts or resumes."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			agentHost: { key: CopilotCliConfigKey.IncludeCoAuthoredBy },
		},
		[AgentHostCopilotShellAuthenticationEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.copilot.shellAuthentication.enabled', "Controls whether Copilot Agent Host sessions ask in chat for the passwords, passphrases, and confirmations that `sudo -A`, `ssh`, and `git` request. The answer goes only to that program and isn't sent to the model. Takes effect when a session starts or resumes."),
			default: true,
			tags: ['experimental'],
			scope: ConfigurationScope.APPLICATION,
			agentHost: { key: CopilotCliConfigKey.ShellAuthentication },
		},
		[CopilotSkillCharBudgetSettingId]: {
			type: 'number',
			description: nls.localize('chat.copilot.skillCharBudget', "Maximum number of characters available for skill descriptions in the Copilot SDK system message."),
			default: DEFAULT_COPILOT_SKILL_CHAR_BUDGET,
			minimum: 1,
			experiment: { mode: 'startup' },
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			agentHost: {
				key: CopilotCliConfigKey.SkillCharBudget,
				transform: value => normalizeSkillCharBudget(typeof value === 'number' ? value : undefined),
				scope: AgentHostConfigurationSyncScope.Local,
			},
		},
		...imageGenerationConfigurationProperties,
		[LocalModelEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.copilot.localModel.enabled', "When enabled, offers on-device models to download and run on this device with llama.cpp. Offered only on devices with a GPU that has about {0} GB of memory or more. Changing this setting restarts the local Copilot runtime after active turns finish. {1}", LOCAL_MODEL_MIN_GPU_MEMORY_GB_PLACEHOLDER, getLocalModelSafetyDisclosure()),
			default: false,
			scope: ConfigurationScope.APPLICATION_MACHINE,
			tags: ['experimental', 'preview'],
		},
		[LocalModelUseInAutoSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.copilot.localModel.useInAuto', "When enabled, Auto can route turns to the active on-device model, with cloud fallback. Takes effect immediately. {0}", getLocalModelSafetyDisclosure()),
			default: false,
			scope: ConfigurationScope.APPLICATION_MACHINE,
			tags: ['experimental', 'preview'],
		},
		[LocalModelLlamaServerPathSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.copilot.localModel.llamaServerPath', "Absolute path to a `llama-server` executable for on-device models. VS Code doesn't install llama.cpp: install a build that supports your model, then set this to its `llama-server`."),
			default: '',
			scope: ConfigurationScope.MACHINE,
			tags: ['experimental', 'advanced'],
		},
		[AgentHostCopilotLocalMemoryEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.memory.local.enabled', "When enabled, local Copilot Agent Host sessions store [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) in the repository's `.github/copilot-memories.jsonl` file instead of GitHub's cloud memory service. The file is part of the working tree, so commits made by the agent or the Agents window can include it. Requires a GitHub-hosted repository. **Note:** your Copilot Memory settings and organization policies on GitHub don't apply, and user-scoped memories are unavailable. Changing this setting restarts the Copilot SDK client after active turns finish."),
			default: false,
			scope: ConfigurationScope.APPLICATION_MACHINE,
			tags: ['preview', 'experimental'],
		},
		[AgentHostCopilotMemoryModeSettingId]: {
			type: 'string',
			enum: [...copilotMemoryModeValues],
			enumDescriptions: [
				nls.localize('chat.copilot.memory.mode.systemPrompt', "Place retrieved memories in the system prompt."),
				nls.localize('chat.copilot.memory.mode.userPrompt', "Place retrieved memories in generated user messages instead of the system prompt."),
			],
			markdownDescription: nls.localize('chat.copilot.memory.mode', "Controls where Copilot Agent Host sessions place retrieved [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) when sending a request to the model. Applies to new and resumed sessions."),
			default: 'system-prompt',
			experiment: { mode: 'auto' },
			tags: ['experimental', 'advanced'],
			scope: ConfigurationScope.APPLICATION,
		},
		[CopilotAutoModeTierOverrideSettingId]: {
			type: ['string', 'null'],
			markdownDescription: nls.localize('chat.copilot.autoModeTierOverride', "Override Auto's \"Optimize for\" preference for evals and debugging. Accepts `efficiency`, `balance`, or `intelligence` in both Copilot Chat and Copilot SDK sessions; `fast` is extension-only. Set to `null` to clear."),
			default: null,
			tags: ['advanced'],
		},
		[AgentHostCopilotModelCapabilityOverridesSettingId]: {
			type: 'object',
			markdownDescription: nls.localize('chat.agentHost.copilot.modelCapabilityOverrides', "Per-model overrides for Copilot Agent Host sessions. Use `*` to match every model. Supports model family, reasoning effort, tool filters, model capabilities, and YAML prompt overrides."),
			additionalProperties: {
				type: 'object',
				properties: {
					family: {
						type: 'string',
						description: nls.localize('chat.agentHost.copilot.modelCapabilityOverrides.family', "Route the model to another family's tuned system prompt and tool profile (e.g. `claude-opus-4.8`). The model id sent to the runtime is unaffected, so the session still runs on the selected model."),
					},
					reasoningEffort: {
						type: 'string',
						enum: [...reasoningEffortLevels],
						description: nls.localize('chat.agentHost.copilot.modelCapabilityOverrides.reasoningEffort', "Reasoning effort for sessions on this model, overriding the model picker's effort level. Use the `*` entry to set it for every model. Unrecognized values are ignored."),
					},
					availableTools: {
						type: 'array',
						items: { type: 'string' },
						description: nls.localize('chat.agentHost.copilot.modelCapabilityOverrides.availableTools', "When set, only matching tools are available to sessions on this model. Patterns: bare tool names, `builtin:*` or `builtin:<name>` (Copilot runtime tools), `mcp:*` or `mcp:<name>` (MCP server tools), and `custom:*` or `custom:<name>` (every tool VS Code registers with the SDK, including the agent host's own terminal tools); a bare `*` expands to all three sources."),
					},
					excludedTools: {
						type: 'array',
						items: { type: 'string' },
						description: nls.localize('chat.agentHost.copilot.modelCapabilityOverrides.excludedTools', "Tools disabled for sessions on this model; same pattern syntax as `availableTools` and takes precedence over it. Note that `custom:*` and a bare `*` also disable the agent host's own terminal tools registered with the SDK."),
					},
					modelCapabilities: {
						type: 'object',
						additionalProperties: true,
						description: nls.localize('chat.agentHost.copilot.modelCapabilityOverrides.modelCapabilities', "Per-property model capability overrides passed through to the Copilot SDK's `modelCapabilities` session field (e.g. `{ \"supports\": { \"vision\": false }, \"limits\": { \"max_context_window_tokens\": 64000 } }`), deep-merged over the runtime's resolved defaults for this model. Applied when the session launches or resumes."),
					},
					promptOverrideString: {
						type: 'string',
						description: nls.localize('chat.agentHost.copilot.modelCapabilityOverrides.promptOverrideString', "Inline YAML containing `systemPrompt` and/or `toolDescriptions` overrides. Takes precedence over `promptOverrideFile`. A system prompt replaces all Agent Host and SDK prompt sections and guardrails."),
					},
					promptOverrideFile: {
						type: 'string',
						description: nls.localize('chat.agentHost.copilot.modelCapabilityOverrides.promptOverrideFile', "Path to a YAML file containing `systemPrompt` and/or `toolDescriptions` overrides. Ignored when `promptOverrideString` is configured."),
					},
				},
			},
			default: {},
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
		},
		[ChatMicrosoftAuthenticationEnabledSettingId]: {
			type: 'string',
			enum: [ChatMicrosoftAuthenticationMode.Auto, ChatMicrosoftAuthenticationMode.Always, ChatMicrosoftAuthenticationMode.Never],
			enumDescriptions: [
				nls.localize('chat.microsoftAuthentication.enabled.auto', "Offer \"Continue with Microsoft\" only when a Microsoft work or school account on this device is linked to a GitHub account. This is checked silently in the background: Microsoft may record a sign-in, and the GitHub access used for the check is revoked when possible."),
				nls.localize('chat.microsoftAuthentication.enabled.always', "Always offer \"Continue with Microsoft\", without checking for a linked account."),
				nls.localize('chat.microsoftAuthentication.enabled.never', "Never offer \"Continue with Microsoft\", and never check for a linked account."),
			],
			markdownDescription: nls.localize('chat.microsoftAuthentication.enabled', "Controls when sign-in surfaces, such as the sign-in dialog and the welcome screen, offer \"Continue with Microsoft\". Signing in with Microsoft exchanges your Microsoft account for the GitHub access your organization has linked to it. The resulting GitHub sign-in lasts for the current window session only and is not saved."),
			default: ChatMicrosoftAuthenticationMode.Never,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			// Rolled out through experimentation. `auto` rather than `startup`, so that pulling the
			// treatment stops the background check in running windows too. A dialog reads the value
			// once when it opens, so an open dialog never changes underneath the user.
			experiment: { mode: 'auto' }
		},
		[ChatConfiguration.ToolConfirmationCarousel]: {
			type: 'boolean',
			description: nls.localize('chat.tools.confirmationCarousel', "When enabled, tool confirmations are shown in a carousel above the input, including confirmations from subagents and earlier responses."),
			default: true,
		},
		[ChatConfiguration.ToolRiskAssessmentEnabled]: {
			type: 'boolean',
			restricted: true,
			tags: ['chatPermissions'],
			description: nls.localize('chat.tools.riskAssessment.enabled', "When enabled, tool confirmations show an LLM-generated risk level (Safe / Caution / Review carefully) and a short explanation."),
			default: true,
			experiment: {
				mode: 'auto'
			},
		},
		[ChatConfiguration.ToolRiskAssessmentModel]: {
			type: 'string',
			restricted: true,
			description: nls.localize('chat.tools.riskAssessment.model', "The language model id used to generate tool risk assessments. Should be a small, fast model."),
			default: 'copilot-utility-small',
			tags: ['experimental', 'advanced', 'chatPermissions'],
			experiment: {
				mode: 'auto'
			},
		},
		[ChatConfiguration.PlanAgentDefaultModel]: {
			type: 'string',
			description: nls.localize('chat.planAgent.defaultModel.description', "Select the default language model to use for the Plan agent from the available providers."),
			default: '',
			enum: PlanAgentDefaultModel.modelIds,
			enumItemLabels: PlanAgentDefaultModel.modelLabels,
			markdownEnumDescriptions: PlanAgentDefaultModel.modelDescriptions
		},
		[ChatConfiguration.ExploreAgentDefaultModel]: {
			type: 'string',
			description: nls.localize('chat.exploreAgent.defaultModel.description', "Select the default language model to use for the Explore subagent from the available providers."),
			default: '',
			enum: ExploreAgentDefaultModel.modelIds,
			enumItemLabels: ExploreAgentDefaultModel.modelLabels,
			markdownEnumDescriptions: ExploreAgentDefaultModel.modelDescriptions
		},
		[ChatConfiguration.BYOKUtilityModelDefault]: {
			type: 'string',
			restricted: true,
			markdownDescription: nls.localize('chat.byokUtilityModelDefault.description', "Controls the default model used by built-in utility flows when the selected main agent model is a bring your own key (BYOK) model. This setting has no effect when the selected main agent model is provided by GitHub Copilot. A specific model configured in {0} or {1} takes precedence.", '`#chat.utilityModel#`', '`#chat.utilitySmallModel#`'),
			enum: [BYOKUtilityModelDefault.None, BYOKUtilityModelDefault.MainAgent, BYOKUtilityModelDefault.Copilot],
			enumItemLabels: [
				nls.localize('chat.byokUtilityModelDefault.none.label', "None"),
				nls.localize('chat.byokUtilityModelDefault.mainAgent.label', "Main Agent Model"),
				nls.localize('chat.byokUtilityModelDefault.copilot.label', "GitHub Copilot"),
			],
			markdownEnumDescriptions: [
				nls.localize('chat.byokUtilityModelDefault.none.description', "Do not use a default utility model."),
				nls.localize('chat.byokUtilityModelDefault.mainAgent.description', "Use the selected BYOK main agent model."),
				nls.localize('chat.byokUtilityModelDefault.copilot.description', "Use the default GitHub Copilot utility models."),
			],
			default: BYOKUtilityModelDefault.Copilot,
			agentHost: { key: AgentHostByokUtilityModelDefaultConfigKey, scope: AgentHostConfigurationSyncScope.Local },
		},
		[ChatConfiguration.UtilityModel]: {
			type: 'string',
			description: nls.localize('chat.utilityModel.description', "Override the language model used by built-in utility flows. Leave empty to use the configured default behavior."),
			default: '',
			enum: UtilityModelContribution.modelIds,
			enumItemLabels: UtilityModelContribution.modelLabels,
			markdownEnumDescriptions: UtilityModelContribution.modelDescriptions
		},
		[ChatConfiguration.UtilitySmallModel]: {
			type: 'string',
			restricted: true,
			description: nls.localize('chat.utilitySmallModel.description', "Override the language model used by built-in small/fast utility flows. A fast and inexpensive model is recommended. Leave empty to use the configured default behavior."),
			default: '',
			enum: UtilitySmallModelContribution.modelIds,
			enumItemLabels: UtilitySmallModelContribution.modelLabels,
			markdownEnumDescriptions: UtilitySmallModelContribution.modelDescriptions,
			agentHost: { key: AgentHostUtilitySmallModelConfigKey, scope: AgentHostConfigurationSyncScope.Local },
		},
		[ChatConfiguration.RequestQueueingDefaultAction]: {
			type: 'string',
			enum: ['queue', 'steer'],
			enumDescriptions: [
				nls.localize('chat.requestQueuing.defaultAction.queue', "Queue the message to send after the current request completes."),
				nls.localize('chat.requestQueuing.defaultAction.steer', "Steer the current request by sending the message immediately, signaling the current request to yield."),
			],
			description: nls.localize('chat.requestQueuing.defaultAction.description', "Controls which action is the default for the queue button when a request is in progress."),
			default: 'steer',
		},
		[ChatConfiguration.EnableMath]: {
			type: 'boolean',
			description: nls.localize('chat.mathEnabled.description', "Enable math rendering in chat responses using KaTeX."),
			default: true,
		},
		[ChatConfiguration.HtmlPreviewEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.htmlPreview.enabled.description', "Render explicit html-preview code blocks as inline HTML previews in the Agents window. When disabled, these blocks are shown as source code."),
			default: true,
		},
		[ChatConfiguration.NativeComponentsEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.nativeComponents.enabled.description', "Render explicit vscode-ui code blocks as native visuals, such as metrics, tables, and bar charts, in Agents window responses. When disabled, these blocks are shown as source code."),
			default: true,
			tags: ['experimental'],
		},
		[ChatConfiguration.ShowCodeBlockProgressAnimation]: {
			type: 'boolean',
			description: nls.localize('chat.codeBlock.showProgressAnimation.description', "When applying edits, show a progress animation in the code block pill. If disabled, shows the progress percentage instead."),
			default: true,
			tags: ['experimental'],
		},
		[mcpDiscoverySection]: {
			type: 'object',
			properties: Object.fromEntries(allDiscoverySources.map(k => [k, { type: 'boolean', description: discoverySourceSettingsLabel[k] }])),
			additionalProperties: false,
			default: { ...defaultDiscoverySourceEnablement },
			markdownDescription: nls.localize('mcp.discovery.enabled', "Configures discovery of Model Context Protocol servers from configuration from various other applications. The GitHub Copilot CLI configuration is discovered by default; other applications must be enabled explicitly."),
		},
		[mcpWorkspaceRootConfig]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.WINDOW,
			tags: ['experimental'],
			markdownDescription: nls.localize('mcp.workspaceRootConfig.enabled', "Offer the workspace root `.mcp.json` file when adding MCP servers manually. When `.vscode/mcp.json` exists, choose which file to add to. Marketplace installations continue to use `.vscode/mcp.json`. Existing `.mcp.json` files can be opened and read independently of this setting."),
		},
		[mcpGalleryServiceEnablementConfig]: {
			type: 'boolean',
			default: false,
			tags: ['preview'],
			description: nls.localize('chat.mcp.gallery.enabled', "Enables the default Marketplace for Model Context Protocol (MCP) servers."),
			included: product.quality === 'stable'
		},
		[mcpGalleryServiceUrlConfig]: {
			type: 'string',
			description: nls.localize('mcp.gallery.serviceUrl', "Configure the MCP Gallery service URL to connect to"),
			default: '',
			scope: ConfigurationScope.APPLICATION,
			tags: ['usesOnlineServices', 'advanced'],
			included: false,
			// Installation is only offered by the local agent host, which downloads this gallery's server cards itself.
			agentHost: { key: AgentHostMcpGalleryServiceUrlConfigKey, scope: AgentHostConfigurationSyncScope.Local },
			policy: {
				name: 'McpGalleryServiceUrl',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.101',
				value: (policyData) => policyData.mcpRegistryUrl,
				localization: {
					description: {
						key: 'mcp.gallery.serviceUrl',
						value: nls.localize('mcp.gallery.serviceUrl', "Configure the MCP Gallery service URL to connect to"),
					}
				}
			},
		},
		[PromptsConfig.INSTRUCTIONS_LOCATION_KEY]: {
			type: 'object',
			title: nls.localize(
				'chat.instructions.config.locations.title',
				"Instructions File Locations",
			),
			markdownDescription: nls.localize(
				'chat.instructions.config.locations.description2',
				"Specify location(s) of instructions files (`*{0}`) that can be attached in Chat sessions. [Learn More]({1}).\n\nRelative paths are resolved from the root folder(s) of your workspace.\n\nLocations configured here are only observed by the Local agent harness. Other harnesses running in VS Code receive instructions from all additional locations configured here, in addition to their built-in locations. To use instructions with independent agent harnesses, such as Copilot CLI, review the {2} in the Agent Customizations editor to migrate them to supported locations.",
				INSTRUCTION_FILE_EXTENSION,
				getDocumentationUrl(PromptsType.instructions),
				migrationsTabLink,
			),
			default: {
				...DEFAULT_INSTRUCTIONS_SOURCE_FOLDERS.map((folder) => ({ [folder.path]: true })).reduce((acc, curr) => ({ ...acc, ...curr }), {}),
			},
			additionalProperties: { type: 'boolean' },
			propertyNames: {
				pattern: VALID_PROMPT_FOLDER_PATTERN,
				patternErrorMessage: nls.localize('chat.instructionsLocations.invalidPath', "Paths must be relative or start with '~/'. Absolute paths and '\\' separators are not supported. Glob patterns are deprecated and will be removed in future versions."),
			},
			restricted: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions'],
			examples: [
				{
					[DEFAULT_INSTRUCTIONS_SOURCE_FOLDERS[0].path]: true,
				},
				{
					[INSTRUCTIONS_DEFAULT_SOURCE_FOLDER]: true,
					'/Users/vscode/repos/instructions': true,
				},
			],
		},
		[PromptsConfig.PROMPT_LOCATIONS_KEY]: {
			type: 'object',
			title: nls.localize(
				'chat.reusablePrompts.config.locations.title',
				"Prompt File Locations",
			),
			markdownDescription: nls.localize(
				'chat.reusablePrompts.config.locations.description',
				"Specify location(s) of reusable prompt files (`*{0}`) that can be run in Chat sessions. [Learn More]({1}).\n\nRelative paths are resolved from the root folder(s) of your workspace.\n\nThis setting is only used by the Local agent harness.",
				PROMPT_FILE_EXTENSION,
				getDocumentationUrl(PromptsType.prompt),
			),
			default: {
				[PROMPT_DEFAULT_SOURCE_FOLDER]: true,
			},
			markdownDeprecationMessage: nls.localize('chat.reusablePrompts.config.locations.deprecated', "This setting and the Local agent harness will be removed in a future release. Review the {0} in the Agent Customizations editor to convert prompt files into skills.", migrationsTabLink),
			deprecationMessageSeverity: 'info',
			additionalProperties: { type: 'boolean' },
			unevaluatedProperties: { type: 'boolean' },
			propertyNames: {
				pattern: VALID_PROMPT_FOLDER_PATTERN,
				patternErrorMessage: nls.localize('chat.promptFileLocations.invalidPath', "Paths must be relative or start with '~/'. Absolute paths and '\\' separators are not supported. Glob patterns are deprecated and will be removed in future versions."),
			},
			restricted: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions'],
			examples: [
				{
					[PROMPT_DEFAULT_SOURCE_FOLDER]: true,
				},
				{
					[PROMPT_DEFAULT_SOURCE_FOLDER]: true,
					'/Users/vscode/repos/prompts': true,
				},
			],
		},
		[PromptsConfig.MODE_LOCATION_KEY]: {
			type: 'object',
			title: nls.localize(
				'chat.mode.config.locations.title',
				"Mode File Locations",
			),
			markdownDescription: nls.localize(
				'chat.mode.config.locations.description',
				"Specify location(s) of custom chat mode files (`*{0}`). [Learn More]({1}).\n\nRelative paths are resolved from the root folder(s) of your workspace.\n\nThis setting is only used by the Local agent harness.",
				LEGACY_MODE_FILE_EXTENSION,
				getDocumentationUrl(PromptsType.agent),
			),
			default: {
				[LEGACY_MODE_DEFAULT_SOURCE_FOLDER]: true,
			},
			markdownDeprecationMessage: nls.localize('chat.mode.config.locations.deprecated2', "This setting and the Local agent harness will be removed in a future release. Chat modes are now called custom agents and are located in `.github/agents`. Review the {0} in the Agent Customizations editor to move them into supported locations.", migrationsTabLink),
			deprecationMessageSeverity: 'info',
			additionalProperties: { type: 'boolean' },
			unevaluatedProperties: { type: 'boolean' },
			restricted: true,
			tags: ['experimental', 'prompts', 'reusable prompts', 'prompt snippets', 'instructions'],
			examples: [
				{
					[LEGACY_MODE_DEFAULT_SOURCE_FOLDER]: true,
				},
				{
					[LEGACY_MODE_DEFAULT_SOURCE_FOLDER]: true,
					'/Users/vscode/repos/chatmodes': true,
				},
			],
		},
		[PromptsConfig.AGENTS_LOCATION_KEY]: {
			type: 'object',
			title: nls.localize(
				'chat.agents.config.locations.title',
				"Agent File Locations",
			),
			markdownDescription: nls.localize(
				'chat.agents.config.locations.description2',
				"Specify location(s) of custom agent files (`*{0}`). [Learn More]({1}).\n\nRelative paths are resolved from the root folder(s) of your workspace.\n\nLocations configured here are only observed by the Local agent harness. Other harnesses running in VS Code receive agents from all additional locations configured here, in addition to their built-in locations. To use agents with independent agent harnesses, such as Copilot CLI, review the {2} in the Agent Customizations editor to migrate them to supported locations.",
				AGENT_FILE_EXTENSION,
				getDocumentationUrl(PromptsType.agent),
				migrationsTabLink,
			),
			default: {
				[AGENTS_SOURCE_FOLDER]: true,
				[CLAUDE_AGENTS_SOURCE_FOLDER]: true,
				[COPILOT_USER_AGENTS_SOURCE_FOLDER]: true,
			},
			additionalProperties: { type: 'boolean' },
			propertyNames: {
				pattern: VALID_PROMPT_FOLDER_PATTERN,
				patternErrorMessage: nls.localize('chat.agentLocations.invalidPath', "Paths must be relative or start with '~/'. Absolute paths and '\\' separators are not supported."),
			},
			restricted: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions'],
			examples: [
				{
					[AGENTS_SOURCE_FOLDER]: true,
				},
				{
					[AGENTS_SOURCE_FOLDER]: true,
					'my-agents': true,
					'../shared-agents': true,
					'~/.copilot/agents': true,
				},
			],
		},
		[PromptsConfig.USE_AGENT_MD]: {
			type: 'boolean',
			title: nls.localize('chat.useAgentMd.title', "Use AGENTS.md file",),
			markdownDescription: nls.localize('chat.useAgentMd.description', "Controls whether instructions from `AGENTS.md` file found in a workspace roots are attached to all chat requests. This setting is only used by the Local agent harness.",),
			default: true,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions']
		},
		[PromptsConfig.USE_NESTED_AGENT_MD]: {
			type: 'boolean',
			title: nls.localize('chat.useNestedAgentMd.title', "Use nested AGENTS.md files",),
			markdownDescription: nls.localize('chat.useNestedAgentMd.description', "Controls whether instructions from nested `AGENTS.md` files found in the workspace are listed in all chat requests. The language model can load these skills on-demand if the `read` tool is available. This setting is only used by the Local agent harness.",),
			default: false,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['experimental', 'prompts', 'reusable prompts', 'prompt snippets', 'instructions']
		},
		[PromptsConfig.USE_CLAUDE_MD]: {
			type: 'boolean',
			title: nls.localize('chat.useClaudeMd.title', "Use CLAUDE.md file",),
			markdownDescription: nls.localize('chat.useClaudeMd.description', "Controls whether instructions from `CLAUDE.md` file found in workspace roots, .claude and ~/.claude folder are attached to all chat requests. This setting is only used by the Local agent harness.",),
			default: true,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions']
		},
		[PromptsConfig.USE_AGENT_SKILLS]: {
			type: 'boolean',
			title: nls.localize('chat.useAgentSkills.title', "Use Agent skills",),
			markdownDescription: nls.localize('chat.useAgentSkills.description', "Controls whether skills are provided as specialized capabilities to the chat requests. Skills are loaded from the folders configured in `#chat.agentSkillsLocations#`. The language model can load these skills on-demand if the `read` tool is available. Learn more about [Agent Skills](https://aka.ms/vscode-agent-skills). This setting is only used by the Local agent harness.",),
			default: true,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions']
		},
		[PromptsConfig.USE_SKILL_ADHERENCE_PROMPT]: {
			type: 'boolean',
			title: nls.localize('chat.useSkillAdherencePrompt.title', "Use Skill Adherence Prompt",),
			markdownDescription: nls.localize('chat.useSkillAdherencePrompt.description', "Controls whether a stronger skill adherence prompt is used that encourages the model to immediately invoke skills when relevant rather than just announcing them. This setting is only used by the Local agent harness."),
			default: false,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['experimental', 'prompts', 'reusable prompts', 'prompt snippets', 'instructions'],
			experiment: {
				mode: 'auto'
			}
		},
		[PromptsConfig.INCLUDE_APPLYING_INSTRUCTIONS]: {
			type: 'boolean',
			title: nls.localize('chat.includeApplyingInstructions.title', "Include Applying Instructions",),
			markdownDescription: nls.localize('chat.includeApplyingInstructions.description', "Controls whether instructions with a matching 'applyTo' attribute are automatically included in chat requests. This setting is only used by the Local agent harness.",),
			default: true,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions']
		},
		[PromptsConfig.INCLUDE_REFERENCED_INSTRUCTIONS]: {
			type: 'boolean',
			title: nls.localize('chat.includeReferencedInstructions.title', "Include Referenced Instructions",),
			markdownDescription: nls.localize('chat.includeReferencedInstructions.description', "Controls whether referenced instructions are automatically included in chat requests. This setting is only used by the Local agent harness.",),
			default: false,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions']
		},
		[PromptsConfig.USE_CUSTOMIZATIONS_IN_PARENT_REPOS]: {
			type: 'boolean',
			title: nls.localize('chat.useCustomizationsInParentRepos.title', "Use Customizations in Parent Repositories",),
			markdownDescription: nls.localize('chat.useCustomizationsInParentRepos.description', "Controls whether to use chat customization files in parent repositories. This setting is only used by the Local agent harness.",),
			default: false,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions']
		},
		[PromptsConfig.SKILLS_LOCATION_KEY]: {
			type: 'object',
			title: nls.localize('chat.agentSkillsLocations.title', "Agent Skills Locations",),
			markdownDescription: nls.localize(
				'chat.agentSkillsLocations.description2',
				"Specify location(s) of agent skills (`{0}`) that can be used in Chat Sessions. [Learn More]({1}).\n\nEach path should contain skill subfolders with SKILL.md files (e.g., add `my-skills` if you have `my-skills/skillA/SKILL.md`). Relative paths are resolved from the root folder(s) of your workspace.\n\nLocations configured here are only observed by the Local agent harness. Other harnesses running in VS Code receive skills from all additional locations configured here, in addition to their built-in locations. To use skills with independent agent harnesses, such as Copilot CLI, review the {2} in the Agent Customizations editor to migrate them to supported locations.",
				SKILL_FILENAME,
				getDocumentationUrl(PromptsType.skill),
				migrationsTabLink,
			),
			default: {
				...DEFAULT_SKILL_SOURCE_FOLDERS.map((folder) => ({ [folder.path]: true })).reduce((acc, curr) => ({ ...acc, ...curr }), {}),
			},
			additionalProperties: { type: 'boolean' },
			propertyNames: {
				pattern: VALID_PROMPT_FOLDER_PATTERN,
				patternErrorMessage: nls.localize('chat.agentSkillsLocations.invalidPath', "Paths must be relative or start with '~/'. Absolute paths and '\\' separators are not supported."),
			},
			restricted: true,
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions'],
			examples: [
				{
					[DEFAULT_SKILL_SOURCE_FOLDERS[0].path]: true,
				},
				{
					[DEFAULT_SKILL_SOURCE_FOLDERS[0].path]: true,
					'my-skills': true,
					'../shared-skills': true,
					'~/.custom/skills': true,
				},
			],
		},
		[PromptsConfig.HOOKS_LOCATION_KEY]: {
			type: 'object',
			title: nls.localize('chat.hookFilesLocations.title', "Hook File Locations",),
			markdownDescription: nls.localize(
				'chat.hookFilesLocations.description',
				"Specify paths to hook configuration files that define custom shell commands to execute at strategic points in an agent's workflow. [Learn More]({0}).\n\nRelative paths are resolved from the root folder(s) of your workspace. Supports Copilot hooks (`*.json`) and Claude Code hooks (`settings.json`, `settings.local.json`).\n\nThis setting is only used by the Local agent harness.",
				getDocumentationUrl(PromptsType.hook),
			),
			default: {
				...DEFAULT_HOOK_FILE_PATHS.map((f) => ({ [f.path]: true })).reduce((acc, curr) => ({ ...acc, ...curr }), {}),
			},
			additionalProperties: { type: 'boolean' },
			propertyNames: {
				pattern: VALID_PROMPT_FOLDER_PATTERN,
				patternErrorMessage: nls.localize('chat.hookFilesLocations.invalidPath', "Paths must be relative or start with '~/'. Absolute paths and '\\' separators are not supported."),
			},
			restricted: true,
			tags: ['preview', 'prompts', 'hooks', 'agent'],
			examples: [
				{
					[DEFAULT_HOOK_FILE_PATHS[0].path]: true,
				},
				{
					[DEFAULT_HOOK_FILE_PATHS[0].path]: true,
					'custom-hooks/hooks.json': true,
				},
			],
			agentsWindow: { default: { '.claude/settings.local.json': false, '.claude/settings.json': false, '~/.claude/settings.json': false } },
		},
		[PromptsConfig.USE_CHAT_HOOKS]: {
			type: 'boolean',
			title: nls.localize('chat.useHooks.title', "Use Chat Hooks",),
			markdownDescription: nls.localize('chat.useHooks.description', "Controls whether chat hooks are executed at strategic points during an agent's workflow. The Local agent harness loads hooks from the files configured in `#chat.hookFilesLocations#`. In Copilot sessions, turning this off stops repository hooks, user hooks in `~/.copilot`, plugin hooks and hooks in custom agents from the next message. Hooks set by your organization's policy, and hooks of plugins it requires, still run. Copilot sessions use this setting from user settings or policy, not from workspace settings.",),
			default: true,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['preview', 'prompts', 'hooks', 'agent'],
			agentHost: { key: AgentHostHooksEnabledConfigKey },
			policy: {
				name: 'ChatHooks',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.109',
				value: (policyData) => policyData.chat_preview_features_enabled === false ? false : undefined,
				localization: {
					description: {
						key: 'chat.useHooks.description',
						value: nls.localize('chat.useHooks.description', "Controls whether chat hooks are executed at strategic points during an agent's workflow. The Local agent harness loads hooks from the files configured in `#chat.hookFilesLocations#`. In Copilot sessions, turning this off stops repository hooks, user hooks in `~/.copilot`, plugin hooks and hooks in custom agents from the next message. Hooks set by your organization's policy, and hooks of plugins it requires, still run. Copilot sessions use this setting from user settings or policy, not from workspace settings.",)
					}
				},
			}
		},
		[ChatConfiguration.HooksShowWarnings]: {
			type: 'boolean',
			title: nls.localize('chat.hooks.showWarnings.title', "Show Hook Warnings",),
			markdownDescription: nls.localize('chat.hooks.showWarnings.description', "Controls whether the chat shows a warning when a hook fails to start, exits with an error, or reports a warning. This setting is only used by the Copilot harness.",),
			default: product.quality !== 'stable',
			tags: ['preview', 'hooks', 'agent'],
		},
		[PromptsConfig.USE_CLAUDE_HOOKS]: {
			type: 'boolean',
			title: nls.localize('chat.useClaudeHooks.title', "Use Claude Hooks",),
			markdownDescription: nls.localize('chat.useClaudeHooks.description', "Controls whether hooks from Claude configuration files can execute. When disabled, only Copilot-format hooks are used. Hooks are loaded from the files configured in `#chat.hookFilesLocations#`. This setting is only used by the Local agent harness.",),
			default: false,
			restricted: true,
			disallowConfigurationDefault: true,
			tags: ['preview', 'prompts', 'hooks', 'agent']
		},
		[PromptsConfig.PROMPT_FILES_SUGGEST_KEY]: {
			type: 'object',
			scope: ConfigurationScope.RESOURCE,
			title: nls.localize(
				'chat.promptFilesRecommendations.title',
				"Prompt File Recommendations",
			),
			markdownDescription: nls.localize(
				'chat.promptFilesRecommendations.description',
				"Configure which prompt files to recommend in the chat welcome view. Each key is a prompt file name, and the value can be `true` to always recommend, `false` to never recommend, or a [when clause](https://aka.ms/vscode-when-clause) expression like `resourceExtname == .js` or `resourceLangId == markdown`.",
			),
			default: {},
			additionalProperties: {
				oneOf: [
					{ type: 'boolean' },
					{ type: 'string' }
				]
			},
			tags: ['prompts', 'reusable prompts', 'prompt snippets', 'instructions'],
			examples: [
				{
					'plan': true,
					'a11y-audit': 'resourceExtname == .html',
					'document': 'resourceLangId == markdown'
				}
			],
		},
		[ChatConfiguration.TodosShowWidget]: {
			type: 'boolean',
			default: true,
			description: nls.localize('chat.tools.todos.showWidget', "Controls whether to show the todo list widget above the chat input. When enabled, the widget displays todo items created by the agent and updates as progress is made."),
		},
		...legacyChatThinkingConfigurationProperties,
		[ChatConfiguration.SimpleTerminalCollapsible]: {
			type: 'boolean',
			default: true,
			markdownDescription: nls.localize('chat.tools.terminal.simpleCollapsible', "When enabled, terminal tool calls are always displayed in a collapsible container with a simplified view."),
			tags: ['experimental'],
		},
		[ChatConfiguration.TerminalOutputReflow]: {
			type: 'boolean',
			default: true,
			description: nls.localize('chat.tools.terminal.outputReflow', "Controls whether terminal output in chat reflows to fit the available width. When disabled, previews use the terminal's column count, or 80 columns when no terminal is available, and scroll horizontally when needed. This does not resize the terminal running the command."),
		},
		[ChatConfiguration.CompressOutputEnabled]: {
			type: 'boolean',
			default: false,
			markdownDescription: nls.localize('chat.tools.compressOutput.enabled', "Post-process tool output (for example `git diff`, `ls -l`, or `npm install`) to reduce token usage before it is sent to the model."),
			tags: ['preview'],
			experiment: {
				mode: 'auto'
			}
		},
		[ChatConfiguration.AutoExpandToolFailures]: {
			type: 'boolean',
			default: true,
			markdownDescription: nls.localize('chat.tools.autoExpandFailures', "When enabled, terminal tool failures are automatically expanded in the chat UI to show error details."),
		},
		[ChatAIDisabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.disableAIFeatures', "Disable and hide built-in AI features provided by GitHub Copilot, including chat and inline suggestions."),
			default: false,
			scope: ConfigurationScope.WINDOW,
		},
		[ChatConfiguration.CopilotCliCommandEnabled]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilotCliCommand.enabled', "Controls whether integrated terminals include the `copilot` command that ships with VS Code. The command runs GitHub Copilot CLI and offers to install it when it's missing. A GitHub Copilot CLI that you installed yourself isn't affected."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			policy: {
				name: 'CopilotCliCommand',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.143',
				localization: {
					description: {
						key: 'chat.copilotCliCommand.enabled.policy',
						value: nls.localize('chat.copilotCliCommand.enabled.policy', "Controls whether VS Code provides the copilot command for GitHub Copilot CLI. When disabled, VS Code setup on Windows and the Linux DEB and RPM packages don't add the command to PATH and remove the entry they added, VS Code doesn't install GitHub Copilot CLI, and integrated terminals don't include the command. A GitHub Copilot CLI that was installed separately isn't affected."),
					}
				},
			}
		},
		[ChatConfiguration.TitleBarSignInEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.titleBar.signIn.enabled', "Controls whether the Copilot Sign In button is shown in the title bar when signed out. When disabled, the Sign In affordance falls back to the status bar."),
			default: true,
		},
		[ChatConfiguration.WelcomePageSignInEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.welcomePage.signIn.enabled', "Controls whether the Welcome page shows a GitHub sign-in button instead of the Agents window button when signed out."),
			default: true,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.WelcomePageSignInStyle]: {
			type: 'string',
			enum: [WelcomeSignInStyle.Button, WelcomeSignInStyle.CopilotCard, WelcomeSignInStyle.GitHubCard, WelcomeSignInStyle.CompactCard, WelcomeSignInStyle.ModelsCard, WelcomeSignInStyle.GitHubModelsCard, WelcomeSignInStyle.CopilotModelsCard, WelcomeSignInStyle.CompactModelsCard],
			enumDescriptions: [
				nls.localize('chat.welcomePage.signIn.style.button', "Show a sign-in button."),
				nls.localize('chat.welcomePage.signIn.style.copilotCard', "Show a card that lists what GitHub Copilot does, with a sign-in button."),
				nls.localize('chat.welcomePage.signIn.style.githubCard', "Show a card that lists what working with GitHub brings, such as pull requests, issues and GitHub Copilot, with a sign-in button."),
				nls.localize('chat.welcomePage.signIn.style.compactCard', "Show a card that sums up what signing in brings in one sentence, with a sign-in button."),
				nls.localize('chat.welcomePage.signIn.style.modelsCard', "Show a card that leads with the AI models that GitHub Copilot offers, then agents and GitHub, with a sign-in button."),
				nls.localize('chat.welcomePage.signIn.style.githubModelsCard', "Show a card that lists what working with GitHub brings, including GitHub Copilot with the AI models it offers, with a sign-in button."),
				nls.localize('chat.welcomePage.signIn.style.copilotModelsCard', "Show a card that lists what GitHub Copilot does, including the AI models it offers, with a sign-in button."),
				nls.localize('chat.welcomePage.signIn.style.compactModelsCard', "Show a card that sums up what signing in brings in one sentence, including the AI models that GitHub Copilot offers, with a sign-in button."),
			],
			markdownDescription: nls.localize('chat.welcomePage.signIn.style', "Controls how the Welcome page asks you to sign in with GitHub when signed out. Applies only while {0} is enabled.", '`#chat.welcomePage.signIn.enabled#`'),
			default: WelcomeSignInStyle.Button,
			tags: ['advanced', 'experimental'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.WelcomePageAgentsWindowGraphic]: {
			type: 'string',
			enum: [AgentsWindowGraphicVariant.None, AgentsWindowGraphicVariant.WindowComparison, AgentsWindowGraphicVariant.Banner],
			enumDescriptions: [
				nls.localize('chat.welcomePage.agentsWindowGraphic.none', "Show no graphic."),
				nls.localize('chat.welcomePage.agentsWindowGraphic.windowComparison', "Show the editor window and the Agents window side by side, above the Agents window button."),
				nls.localize('chat.welcomePage.agentsWindowGraphic.banner', "Show a banner at the top of the page that describes the Agents window next to a picture of it, with a button that opens it."),
			],
			description: nls.localize('chat.welcomePage.agentsWindowGraphic', "Controls which graphic explains the Agents window on the Welcome page. Graphics are only shown when signed in."),
			default: AgentsWindowGraphicVariant.Banner,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.WelcomePageAgentsWindowSectionStyle]: {
			type: 'string',
			enum: [AgentsWindowSectionStyle.None, AgentsWindowSectionStyle.Card, AgentsWindowSectionStyle.Outline, AgentsWindowSectionStyle.Tint, AgentsWindowSectionStyle.Band, AgentsWindowSectionStyle.Separator],
			enumDescriptions: [
				nls.localize('chat.welcomePage.agentsWindowSectionStyle.none', "Don't set the section apart."),
				nls.localize('chat.welcomePage.agentsWindowSectionStyle.card', "Show the section on a subtle surface, like the walkthrough tiles."),
				nls.localize('chat.welcomePage.agentsWindowSectionStyle.outline', "Outline the section with a subtle border."),
				nls.localize('chat.welcomePage.agentsWindowSectionStyle.tint', "Show the section on a surface tinted with the accent color."),
				nls.localize('chat.welcomePage.agentsWindowSectionStyle.band', "Show the section on a subtle surface across the width of the page's content."),
				nls.localize('chat.welcomePage.agentsWindowSectionStyle.separator', "Separate the section from the rest of the page with lines above and below it."),
			],
			markdownDescription: nls.localize('chat.welcomePage.agentsWindowSectionStyle', "Controls how the Agents window graphic, its captions and the Agents window button are set apart from the rest of the Welcome page. Applies only while {0} is `windowComparison`.", '`#chat.welcomePage.agentsWindowGraphic#`'),
			default: AgentsWindowSectionStyle.Outline,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.WelcomePageCardSurface]: {
			type: 'string',
			enum: [WelcomePageCardSurface.Neutral, WelcomePageCardSurface.Tint],
			enumDescriptions: [
				nls.localize('chat.welcomePage.cardSurface.neutral', "Show the cards on a neutral surface, like the walkthrough tiles."),
				nls.localize('chat.welcomePage.cardSurface.tint', "Show the cards on a surface tinted with the accent color."),
			],
			markdownDescription: nls.localize('chat.welcomePage.cardSurface', "Controls the surface of the Welcome page's cards that promote a feature: the Agents window banner, shown while {0} is `banner`, and the sign-in cards, shown while {1} is a card.", '`#chat.welcomePage.agentsWindowGraphic#`', '`#chat.welcomePage.signIn.style#`'),
			default: WelcomePageCardSurface.Neutral,
			tags: ['advanced', 'experimental'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.TitleBarOpenInAgentsWindowEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.titleBar.openInAgentsWindow.enabled', "Controls whether the Open in Agents Window button is shown in the title bar."),
			default: true,
		},
		[ChatConfiguration.TitleBarOpenInAgentsWindowRevealCurrentSession]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: nls.localize('chat.titleBar.openInAgentsWindow.revealCurrentSession', "Open the chat you are working on when using the Open in Agents Window button in the title bar, if the Agents Window can show it. When disabled, show the New Session view instead. Requires `#chat.titleBar.openInAgentsWindow.enabled#`."),
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		...agentsWindowHandoffConfigurationProperties,
		'chat.approvedAccountOrganizations': {
			type: 'array',
			items: { type: 'string' },
			description: nls.localize('chat.approvedAccountOrganizations', "List of GitHub organization logins whose members are permitted to use AI features. When set to a non-empty list, AI features are disabled until the user signs into a GitHub account that belongs to one of the specified organizations and account-level policy data has been resolved. Set to '*' to allow any authenticated GitHub or GitHub Enterprise account."),
			default: [],
			included: false,
			policy: {
				name: 'ChatApprovedAccountOrganizations',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.118',
				localization: {
					description: {
						key: 'chat.approvedAccountOrganizations.policy.description',
						value: nls.localize('chat.approvedAccountOrganizations.policy.description', "Setting this policy to a non-empty list activates the Approved Account gate: all AI features are disabled until the user signs into a GitHub account whose organizations intersect this list AND the account-side policy data has resolved. Comparison is case-insensitive. Use '*' as a wildcard to accept any signed-in GitHub or GHE account (use this for GHE deployments where the organization list is not surfaced).")
					}
				}
			}
		},
		'chat.allowAnonymousAccess': { // TODO@bpasero remove me eventually
			type: 'boolean',
			description: nls.localize('chat.allowAnonymousAccess', "Controls whether anonymous access is allowed in chat."),
			default: false,
			included: false,
			tags: ['experimental'],
			experiment: {
				mode: 'auto'
			}
		},
		[ChatConfiguration.GrowthNotificationEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.growthNotification', "Controls whether to show a growth notification in the agent sessions view to encourage new users to try Copilot."),
			default: false,
			tags: ['experimental'],
			experiment: {
				mode: 'auto'
			}
		},
		[ChatConfiguration.ChatClosedPromoNotification]: {
			type: 'string',
			enum: [ChatClosedPromoNotification.None, ChatClosedPromoNotification.CopilotIconPopup],
			enumItemLabels: [
				nls.localize('chat.closedPromoNotification.none.label', "None"),
				nls.localize('chat.closedPromoNotification.copilotIconPopup.label', "Copilot Icon Popup"),
			],
			enumDescriptions: [
				nls.localize('chat.closedPromoNotification.none.description', "Do not show a promo on the Copilot icon when Chat is closed."),
				nls.localize('chat.closedPromoNotification.copilotIconPopup.description', "Show a promo tooltip when hovering or clicking the Copilot status icon while Chat is closed. Viewing the offer clears its indicator; the offer remains available for the current window session. Choosing Try dismisses the offer and its chat banner."),
			],
			description: nls.localize('chat.closedPromoNotification', "Controls whether a live model promo is shown on the Copilot icon when Chat is closed. When explicitly set, this overrides the experiment without an experiment lookup. Otherwise, eligible promos use the experiment treatment."),
			default: ChatClosedPromoNotification.None,
			tags: ['experimental'],
		},
		[ChatConfiguration.RestoreLastPanelSession]: {
			type: 'boolean',
			description: nls.localize('chat.restoreLastPanelSession', "Controls whether the last session is restored in panel after restart."),
			default: false
		},
		[ChatConfiguration.ExitAfterDelegation]: {
			type: 'boolean',
			description: nls.localize('chat.exitAfterDelegation', "Controls whether the chat panel automatically exits after delegating a request to another session."),
			default: false,
			tags: ['preview'],
		},
		'chat.extensionUnification.enabled': {
			type: 'boolean',
			description: nls.localize('chat.extensionUnification.enabled', "Enables the unification of GitHub Copilot extensions. When enabled, all GitHub Copilot functionality is served from the GitHub Copilot Chat extension. When disabled, the GitHub Copilot and GitHub Copilot Chat extensions operate independently."),
			default: true,
			tags: ['experimental'],
			experiment: {
				mode: 'auto'
			}
		},
		[ChatConfiguration.SubagentsAllowInvocationsFromSubagents]: {
			type: 'boolean',
			description: nls.localize('chat.subagents.allowInvocationsFromSubagents', "Allow subagents to invoke subagents."),
			markdownDescription: nls.localize('chat.subagents.allowInvocationsFromSubagents.md', "Controls whether subagents can invoke other subagents. When enabled, nesting is limited to a maximum depth of 5."),
			default: false,
			experiment: {
				mode: 'auto'
			}
		},
		[ChatConfiguration.SubagentsShowCreditUsage]: {
			type: 'boolean',
			description: nls.localize('chat.subagents.showCreditUsage', "Controls whether AI credit usage is shown next to the duration for subagents."),
			default: false,
		},
		[ChatConfiguration.ModelLogos]: {
			type: 'boolean',
			description: nls.localize('chat.modelLogos.enabled', "Controls whether chat shows the logo of a model's provider where it names the model at work: on subagents, and when Auto or Copilot Fusion picks a model."),
			default: true,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.TerminalAgentHostEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.terminal.agentHost.enabled', "Controls whether Terminal Chat is backed by the Agent Host instead of the extension host. Applied on startup."),
			default: false,
			tags: ['experimental'],
			experiment: {
				mode: 'startup'
			}
		},
		[ChatConfiguration.InlineChatAgentHostEnabled]: {
			type: 'boolean',
			description: nls.localize('chat.inlineChat.agentHost.enabled', "Controls whether editor inline chat is backed by the Agent Host instead of the extension host. Applied on startup."),
			default: false,
			tags: ['experimental'],
			experiment: {
				mode: 'startup'
			}
		},
		[ChatConfiguration.CollectInstructionsInExtension]: {
			type: 'boolean',
			description: nls.localize('chat.experimental.collectInstructionsInExtension', "When enabled, automatic instruction collection (.instructions.md, agent instructions, customizations index) is performed by the GitHub Copilot Chat extension instead of the core workbench."),
			default: false,
			tags: ['experimental'],
		},
		...chatCustomizationsConfigurationProperties,
		[ChatConfiguration.ChatCustomizationsStructuredPreviewEnabled]: {
			type: 'boolean',
			tags: ['preview'],
			description: nls.localize('chat.customizations.structuredPreview.enabled', "Controls whether the Chat Customizations editor shows a structured preview for markdown customization files (agents, skills, instructions, prompts). When disabled, the editor always opens the raw markdown in the embedded code editor."),
			default: false,
		},
		...customizationMarketplaceConfigurationProperties,
		[ChatConfiguration.ChatCustomizationsPromptMigrationEnabled]: {
			type: 'boolean',
			tags: ['experimental'],
			description: nls.localize('chat.customizations.promptMigration.enabled', "Controls whether the Chat Customizations editor offers to convert prompt files into skills for agent-host harnesses, which ignore prompt files. When disabled, the migration card and sidebar shortcut are hidden."),
			default: true,
		},
		[ChatConfiguration.ChatCustomizationsMigrationEnabled]: {
			type: 'boolean',
			tags: ['experimental'],
			description: nls.localize('chat.customizations.migration.enabled', "Controls whether VS Code shows customization migration actions, hints, compatibility badges, and compatibility details for the active Agent Host harness."),
			default: true,
			experiment: { mode: 'auto' },
		},
		[ChatConfiguration.ChatCustomizationsUserDataMigrationEnabled]: {
			type: 'boolean',
			tags: ['experimental'],
			description: nls.localize('chat.customizations.userDataMigration.enabled', "Controls whether the Chat Customizations editor offers to move agents and instructions stored in user data to the active agent-host harness, which ignores the user data location. When disabled, the migration card and sidebar shortcut are hidden."),
			default: false,
		},
		[ChatConfiguration.ChatCustomizationsLocationsMigrationEnabled]: {
			type: 'boolean',
			tags: ['experimental'],
			description: nls.localize('chat.customizations.locationsMigration.enabled', "Controls whether the Chat Customizations editor offers to move agents, instructions, and skills from configured locations that are not supported by the active agent-host harness. When disabled, the migration card and sidebar shortcut are hidden."),
			default: false,
		},
		[ChatConfiguration.ChatCustomizationsMcpServerMigrationEnabled]: {
			type: 'boolean',
			tags: ['experimental'],
			description: nls.localize('chat.customizations.mcpServerMigration.enabled', "Controls whether VS Code shows MCP server migration actions, hints, compatibility badges, and compatibility details. Migration moves eligible workspace MCP servers out of .vscode/mcp.json and into a .mcp.json file at the workspace root, where the active agent-host harness discovers them directly."),
			default: false,
		},
	}
});
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(
		ChatEditor,
		ChatEditorInput.EditorID,
		nls.localize('chat', "Chat")
	),
	[
		new SyncDescriptor(ChatEditorInput)
	]
);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(
		ChatMcpAppEditor,
		ChatMcpAppEditor.ID,
		nls.localize('chatMcpApp', "MCP App")
	),
	[
		new SyncDescriptor(ChatMcpAppEditorInput)
	]
);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(
		ChatDebugEditor,
		ChatDebugEditorInput.ID,
		nls.localize('chatDebug', "Debug View")
	),
	[
		new SyncDescriptor(ChatDebugEditorInput)
	]
);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(
		AgentPluginEditor,
		AgentPluginEditor.ID,
		nls.localize('agentPlugin', "Agent Plugin")
	),
	[
		new SyncDescriptor(AgentPluginEditorInput)
	]
);
function isStringKeyedObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function migrateChatDefaultConfiguration(value: unknown): Record<string, unknown> | undefined {
	if (!isStringKeyedObject(value)) {
		return undefined;
	}
	let approvals: ChatDefaultPermissionLevel;
	switch (value.approvals) {
		case ChatPermissionLevel.Default:
			approvals = ChatDefaultPermissionLevel.Manual;
			break;
		case ChatPermissionLevel.AutoApprove:
			approvals = ChatDefaultPermissionLevel.AllowAll;
			break;
		default:
			return undefined;
	}
	return { ...value, approvals };
}

/** Maps the retired boolean form of the Agent Merge merge setting onto its enum. */
function migrateAgentMergeMergePullRequest(value: unknown): unknown {
	return typeof value === 'boolean' ? (value ? 'always' : 'never') : value;
}

Registry.as<IConfigurationMigrationRegistry>(Extensions.ConfigurationMigration).registerConfigurationMigrations([
	...chatNetworkDomainConfigurationMigrations,
	...chatCustomizationsConfigurationMigrations,
	{
		key: 'chat.agentSessions.defaultConfiguration',
		migrateFn: (value, _accessor) => ([
			['chat.agentSessions.defaultConfiguration', { value: undefined }],
			[ChatConfiguration.DefaultConfiguration, { value: migrateChatDefaultConfiguration(value) ?? value }]
		])
	},
	{
		key: ChatConfiguration.DefaultConfiguration,
		migrateFn: value => ({ value: migrateChatDefaultConfiguration(value) ?? value })
	},
	{
		key: 'chat.experimental.autoApprovals.enabled',
		migrateFn: () => ({ value: undefined })
	},
	{
		key: 'chat.assistedPermissions.enabled',
		migrateFn: () => ({ value: undefined })
	},
	// The removed session catalog setting was application-scoped, so stale values
	// can also live in the application settings file.
	...['chat.agentSessions.sessionCatalog.enabled', 'chat.agentHost.sessionCatalog.enabled'].map(key => ({
		key,
		includeApplication: true,
		migrateFn: () => ({ value: undefined })
	})),
	{
		key: 'chat.experimental.detectParticipant.enabled',
		migrateFn: (value, _accessor) => ([
			['chat.experimental.detectParticipant.enabled', { value: undefined }],
			['chat.detectParticipant.enabled', { value: value !== false }]
		])
	},
	{
		key: 'chat.useCopilotModelsForUtilityModels',
		migrateFn: (value: unknown, valueAccessor) => {
			const result: ConfigurationKeyValuePairs = [['chat.useCopilotModelsForUtilityModels', { value: undefined }]];
			if (typeof value === 'boolean' && valueAccessor(ChatConfiguration.BYOKUtilityModelDefault) === undefined) {
				result.push([ChatConfiguration.BYOKUtilityModelDefault, { value: value ? BYOKUtilityModelDefault.Copilot : BYOKUtilityModelDefault.None }]);
			}
			return result;
		}
	},
	{
		key: 'chat.useClaudeSkills',
		migrateFn: (value, _accessor) => ([
			['chat.useClaudeSkills', { value: undefined }],
			['chat.useAgentSkills', { value }]
		])
	},
	{
		key: mcpDiscoverySection,
		migrateFn: (value: unknown) => {
			if (typeof value === 'boolean') {
				return { value: Object.fromEntries(allDiscoverySources.map(k => [k, value])) };
			}

			return { value };
		}
	},
	{
		key: ChatConfiguration.ShowExternalAgentSessions,
		migrateFn: (value: unknown) => ({
			value: value === 'all'
				? AgentHostExternalSessionsMode.Last30Days
				: value,
		})
	},
	{
		key: ChatConfiguration.NotifyWindowOnConfirmation,
		migrateFn: (value: unknown) => {
			if (value === true) {
				return { value: ChatNotificationMode.WindowNotFocused };
			} else if (value === false) {
				return { value: ChatNotificationMode.Off };
			}
			return [];
		}
	},
	{
		key: ChatConfiguration.NotifyWindowOnResponseReceived,
		migrateFn: (value: unknown) => {
			if (value === true) {
				return { value: ChatNotificationMode.WindowNotFocused };
			} else if (value === false) {
				return { value: ChatNotificationMode.Off };
			}
			return [];
		}
	},
	{
		key: 'chat.plugins.paths',
		migrateFn: (value: unknown, _accessor) => ([
			['chat.plugins.paths', { value: undefined }],
			[ChatConfiguration.PluginLocations, { value }]
		])
	},
	// Agent Merge settings dropped the `agentHost` segment from their ids. Without
	// this an explicit opt-out (for example `fixCI: false`) would silently revert to
	// the permissive default for sessions that already have Agent Merge enabled.
	...Object.values(AgentMergeSettingId).map(settingId => {
		const legacyKey = settingId.replace(/^chat\./, 'chat.agentHost.');
		return {
			key: legacyKey,
			migrateFn: (value: unknown, accessor: (key: string) => unknown): ConfigurationKeyValuePairs => {
				const pairs: ConfigurationKeyValuePairs = [[legacyKey, { value: undefined }]];
				// Never clobber an explicitly configured new key (e.g. after settings
				// sync brought both keys across versions).
				if (accessor(settingId) === undefined) {
					pairs.push([settingId, { value: settingId === AgentMergeSettingId.MergePullRequest ? migrateAgentMergeMergePullRequest(value) : value }]);
				}
				return pairs;
			}
		};
	}),
	{
		// `chat.agentMerge.mergePullRequest` became a three-way enum. An explicit
		// `true` must keep merging rather than fall back to the `never` default.
		key: AgentMergeSettingId.MergePullRequest,
		migrateFn: (value: unknown): ConfigurationKeyValuePairs => {
			if (typeof value !== 'boolean') {
				return [];
			}
			return [[AgentMergeSettingId.MergePullRequest, { value: migrateAgentMergeMergePullRequest(value) }]];
		}
	},
	{
		// The on-device dictation runtime moved to Foundry Local; the old
		// transformers.js/onnxruntime model IDs no longer resolve and would fail
		// with an unknown-model error. Map any explicitly-stored legacy value to
		// the new default so existing users keep working. Also migrate the setting
		// from its old `chat.speechToText.model` id to `dictation.model`.
		key: 'chat.speechToText.model',
		migrateFn: (value: unknown, accessor) => {
			const legacyModelIds = [
				'onnx-community/whisper-tiny',
				'onnx-community/whisper-base',
				'onnx-community/whisper-small',
				'onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4',
				'nemotron-speech-streaming-en-0.6b',
			];
			const migrated = (typeof value === 'string' && legacyModelIds.includes(value))
				? DEFAULT_LOCAL_TRANSCRIPTION_MODEL
				: value;
			const pairs: ConfigurationKeyValuePairs = [['chat.speechToText.model', { value: undefined }]];
			// Never clobber an explicitly configured new key (e.g. after settings
			// sync brought both keys across versions).
			if (accessor('dictation.model') === undefined) {
				pairs.push(['dictation.model', { value: migrated }]);
			}
			return pairs;
		}
	},
	{
		// Existing users may have the former English-only default stored
		// explicitly. Move them to the multilingual replacement as well.
		key: 'dictation.model',
		migrateFn: value => ({
			value: value === 'nemotron-speech-streaming-en-0.6b'
				? DEFAULT_LOCAL_TRANSCRIPTION_MODEL
				: value
		})
	},
	{
		// Dictation settings were regrouped under the top-level `dictation.*`
		// namespace (they govern dictation across chat, editor, and terminal).
		key: 'chat.speechToText.enabled',
		migrateFn: (value: unknown, accessor) => {
			const pairs: ConfigurationKeyValuePairs = [['chat.speechToText.enabled', { value: undefined }]];
			if (accessor('dictation.enabled') === undefined) {
				pairs.push(['dictation.enabled', { value }]);
			}
			return pairs;
		}
	},
	{
		// `chat.speechToText.mode` was removed (the shortcut is always tap-toggle /
		// hold-to-talk); clear it so it does not linger as an unknown setting.
		key: 'chat.speechToText.mode',
		migrateFn: () => ([['chat.speechToText.mode', { value: undefined }]])
	},
]);

class ChatResolverContribution extends Disposable {

	static readonly ID = 'workbench.contrib.chatResolver';

	private readonly _editorRegistrations = this._register(new DisposableMap<string>());

	constructor(
		@IChatSessionsService chatSessionsService: IChatSessionsService,
		@IEditorResolverService private readonly editorResolverService: IEditorResolverService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();

		this._registerEditor(Schemas.vscodeChatEditor);
		this._registerEditor(Schemas.vscodeLocalChatSession);

		this._register(chatSessionsService.onDidChangeContentProviderSchemes((e) => {
			for (const scheme of e.added) {
				this._registerEditor(scheme);
			}
			for (const scheme of e.removed) {
				this._editorRegistrations.deleteAndDispose(scheme);
			}
		}));

		for (const scheme of chatSessionsService.getContentProviderSchemes()) {
			this._registerEditor(scheme);
		}
	}

	private _registerEditor(scheme: string): void {
		this._editorRegistrations.set(scheme, this.editorResolverService.registerEditor(`${scheme}:**/**`,
			{
				id: ChatEditorInput.EditorID,
				label: nls.localize('chat', "Chat"),
				priority: RegisteredEditorPriority.builtin
			},
			{
				singlePerResource: true,
				canSupportResource: resource => resource.scheme === scheme,
			},
			{
				createEditorInput: ({ resource, options }) => {
					return {
						editor: this.instantiationService.createInstance(ChatEditorInput, resource, options as IChatEditorOptions),
						options
					};
				}
			}
		));
	}
}

class CopilotTelemetryContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.copilotTelemetry';

	constructor(
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
	) {
		super();

		this.updateCommonProperties();

		this._register(this.chatEntitlementService.onDidChangeEntitlement(() => {
			this.updateCommonProperties();
		}));
	}

	private updateCommonProperties(): void {
		const copilotTrackingId = this.chatEntitlementService.copilotTrackingId;
		if (copilotTrackingId) {
			// __GDPR__COMMON__ "common.copilotTrackingId" : { "endPoint": "GoogleAnalyticsID", "classification": "EndUserPseudonymizedInformation", "purpose": "BusinessInsight", "comment": "The anonymized Copilot analytics tracking ID from the entitlement API." }
			this.telemetryService.setCommonProperty('common.copilotTrackingId', copilotTrackingId);
		}

		if (this.chatEntitlementService.isInternal) {
			this.telemetryService.setCommonProperty('common.msftInternal', true);
		}
	}
}

class ChatDebugResolverContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatDebugResolver';

	constructor(
		@IEditorResolverService editorResolverService: IEditorResolverService,
	) {
		editorResolverService.registerEditor(
			`${ChatDebugEditorInput.RESOURCE.scheme}:**/**`,
			{
				id: ChatDebugEditorInput.ID,
				label: nls.localize('chatDebug', "Debug View"),
				priority: RegisteredEditorPriority.exclusive
			},
			{
				singlePerResource: true,
				canSupportResource: resource => resource.scheme === ChatDebugEditorInput.RESOURCE.scheme
			},
			{
				createEditorInput: () => {
					return {
						editor: ChatDebugEditorInput.instance,
						options: { pinned: true }
					};
				}
			}
		);
	}
}

class ChatAgentSettingContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatAgentSetting';
	private readonly newChatButtonExperimentIcon;

	constructor(
		@IWorkbenchAssignmentService private readonly experimentService: IWorkbenchAssignmentService,
		@IChatEntitlementService private readonly entitlementService: IChatEntitlementService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
	) {
		super();
		this.newChatButtonExperimentIcon = ChatContextKeys.newChatButtonExperimentIcon.bindTo(this.contextKeyService);
		this.registerMaxRequestsSetting();
		this.registerNewChatButtonIcon();
		this.registerDefaultModeSetting();
	}


	private registerMaxRequestsSetting(): void {
		let lastNode: IConfigurationNode | undefined;
		const registerMaxRequestsSetting = () => {
			const treatmentId = this.entitlementService.entitlement === ChatEntitlement.Free ?
				'chatAgentMaxRequestsFree' :
				'chatAgentMaxRequestsPro';
			this.experimentService.getTreatment<number>(treatmentId).then((value) => {
				const node: IConfigurationNode = {
					id: 'chatSidebar',
					title: nls.localize('interactiveSessionConfigurationTitle', "Chat"),
					type: 'object',
					properties: {
						'chat.agent.maxRequests': {
							type: 'number',
							markdownDescription: nls.localize('chat.agent.maxRequests', "The maximum number of requests to allow per-turn when using an agent. When the limit is reached, will ask to confirm to continue."),
							default: value ?? 50,
							order: 2,
							agentsWindow: { default: 1000 },
						},
					}
				};
				configurationRegistry.updateConfigurations({ remove: lastNode ? [lastNode] : [], add: [node] });
				lastNode = node;
			});
		};
		this._register(Event.runAndSubscribe(Event.debounce(this.entitlementService.onDidChangeEntitlement, () => { }, 1000), () => registerMaxRequestsSetting()));
	}

	private registerNewChatButtonIcon(): void {
		this.experimentService.getTreatment<string>('chatNewButtonIcon').then((value) => {
			const supportedValues = ['copilot', 'new-session', 'comment'];
			if (typeof value === 'string' && supportedValues.includes(value)) {
				this.newChatButtonExperimentIcon.set(value);
			} else {
				this.newChatButtonExperimentIcon.reset();
			}
		});
	}

	private registerDefaultModeSetting(): void {
		this.experimentService.getTreatment<string>('chatDefaultNewSessionMode').then(value => {
			const node: IConfigurationNode = {
				id: 'chatSidebar',
				title: nls.localize('interactiveSessionConfigurationTitle', "Chat"),
				type: 'object',
				properties: {
					[ChatConfiguration.DefaultNewSessionMode]: {
						type: 'string',
						description: nls.localize('chat.newSession.defaultMode', "The default mode for new chat sessions. When empty, the chat view's default mode is used."),
						default: typeof value === 'string' ? value : '',
					}
				}
			};
			configurationRegistry.updateConfigurations({ add: [node], remove: [] });
		});
	}
}

class ChatForegroundSessionCountContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatForegroundSessionCount';

	private readonly foregroundSessionCountContextKey: IContextKey<number>;

	constructor(
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IViewsService private readonly viewsService: IViewsService,
	) {
		super();
		this.foregroundSessionCountContextKey = ChatContextKeys.foregroundSessionCount.bindTo(this.contextKeyService);

		this._register(this.chatWidgetService.onDidAddWidget(() => {
			this.updateForegroundSessionCount();
		}));

		this._register(this.chatWidgetService.onDidChangeWidgetVisibility(() => {
			this.updateForegroundSessionCount();
		}));

		this._register(Event.filter(this.viewsService.onDidChangeViewVisibility, e => e.id === ChatViewId)(() => {
			this.updateForegroundSessionCount();
		}));

		this.updateForegroundSessionCount();
	}

	private updateForegroundSessionCount(): void {
		let count = this.viewsService.isViewVisible(ChatViewId) ? 1 : 0;

		for (const widget of this.chatWidgetService.getWidgetsByLocations(ChatAgentLocation.Chat)) {
			if (!widget.visible) {
				continue;
			}

			if (isIChatViewViewContext(widget.viewContext)) {
				continue;
			}

			if (isIChatResourceViewContext(widget.viewContext) && widget.viewContext.isQuickChat) {
				continue;
			}

			count++;
		}

		this.foregroundSessionCountContextKey.set(count);
	}
}


/**
 * Given builtin and custom modes, returns only the custom mode IDs that should have actions registered.
 * Custom modes whose names conflict with builtin modes are excluded.
 * If there are name collisions among custom modes, the later mode in the list wins.
 */
function getCustomModesWithUniqueNames(builtinModes: readonly IChatMode[], customModes: readonly IChatMode[]): Set<string> {
	const customModeIds = new Set<string>();
	const builtinNames = new Set(builtinModes.map(mode => mode.name.get()));
	const customNameToId = new Map<string, string>();

	for (const mode of customModes) {
		const modeName = mode.name.get();

		// Skip custom modes that conflict with builtin mode names
		if (builtinNames.has(modeName)) {
			continue;
		}

		// If there is a name collision among custom modes, the later one in the list wins
		const existingId = customNameToId.get(modeName);
		if (existingId) {
			customModeIds.delete(existingId);
		}

		customNameToId.set(modeName, mode.id);
		customModeIds.add(mode.id);
	}

	return customModeIds;
}

/**
 * Workbench contribution to register actions for custom chat modes via events
 */
class ChatAgentActionsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatAgentActions';

	private readonly _modeActionDisposables = new DisposableMap<string>();

	constructor(
		@IChatModeService _chatModeService: IChatModeService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
	) {
		super();
		this._store.add(this._modeActionDisposables);

		const focusedWidget = observableFromEvent(this, this.chatWidgetService.onDidChangeFocusedSession, () => this.chatWidgetService.lastFocusedWidget);
		this._register(autorun(reader => {
			const chatModes = focusedWidget.read(reader)?.input.currentChatModesObs.read(reader);
			this._syncModeActions(chatModes);
		}));
	}

	private _syncModeActions(chatModes: IChatModes | undefined): void {
		if (!chatModes) {
			this._modeActionDisposables.clearAndDisposeAll();
			return;
		}

		const { builtin, custom } = chatModes;
		const currentModeIds = getCustomModesWithUniqueNames(builtin, custom);

		// Remove modes that no longer exist and those replaced by modes later in the list with same name.
		for (const modeId of this._modeActionDisposables.keys()) {
			if (!currentModeIds.has(modeId)) {
				this._modeActionDisposables.deleteAndDispose(modeId);
			}
		}

		// Register new modes.
		for (const mode of custom) {
			if (currentModeIds.has(mode.id) && !this._modeActionDisposables.has(mode.id)) {
				this._registerModeAction(mode);
			}
		}
	}

	private _registerModeAction(mode: IChatMode): void {
		const actionClass = class extends ModeOpenChatGlobalAction {
			constructor() {
				super(mode);
			}
		};
		this._modeActionDisposables.set(mode.id, registerAction2(actionClass));
	}
}

class HookSchemaAssociationContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.hookSchemaAssociation';

	private readonly _registrations = this._register(new DisposableStore());

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IPathService private readonly _pathService: IPathService,
	) {
		super();
		this._updateAssociations();
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PromptsConfig.HOOKS_LOCATION_KEY)) {
				this._updateAssociations();
			}
		}));
	}

	private async _updateAssociations(): Promise<void> {
		this._registrations.clear();

		const folders = PromptsConfig.promptSourceFolders(this._configurationService, PromptsType.hook);
		const userHomeUri = await this._pathService.userHome();
		const userHome = userHomeUri.fsPath ?? userHomeUri.path;

		for (const folder of folders) {
			// Skip Claude settings files — they use a different schema format
			if (folder.source === PromptFileSource.ClaudeWorkspace || folder.source === PromptFileSource.ClaudeWorkspaceLocal || folder.source === PromptFileSource.ClaudePersonal) {
				continue;
			}

			// Expand tilde paths to absolute paths so the JSON language service can match them
			const resolvedPath = isTildePath(folder.path)
				? userHome + folder.path.substring(1)
				: folder.path;

			// If it's a specific .json file, use it directly; otherwise treat as directory
			const glob = resolvedPath.toLowerCase().endsWith('.json')
				? resolvedPath
				: `${resolvedPath}/*.json`;

			this._registrations.add(
				jsonContributionRegistry.registerSchemaAssociation(HOOK_SCHEMA_URI, glob)
			);
		}
	}
}

class ToolReferenceNamesContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.toolReferenceNames';

	constructor(
		@ILanguageModelToolsService private readonly _languageModelToolsService: ILanguageModelToolsService,
	) {
		super();
		this._updateToolReferenceNames();
		this._register(this._languageModelToolsService.onDidChangeTools(() => this._updateToolReferenceNames()));
	}

	private _updateToolReferenceNames(): void {
		const tools =
			Array.from(this._languageModelToolsService.getAllToolsIncludingDisabled())
				.filter((tool): tool is typeof tool & { toolReferenceName: string } => typeof tool.toolReferenceName === 'string')
				.sort((a, b) => a.toolReferenceName.localeCompare(b.toolReferenceName));
		toolReferenceNameEnumValues.length = 0;
		toolReferenceNameEnumDescriptions.length = 0;
		for (const tool of tools) {
			toolReferenceNameEnumValues.push(tool.toolReferenceName);
			toolReferenceNameEnumDescriptions.push(nls.localize(
				'chat.toolReferenceName.description',
				"{0} - {1}",
				tool.toolReferenceName,
				tool.userDescription || tool.displayName
			));
		}
		configurationRegistry.notifyConfigurationSchemaUpdated({
			id: 'chatSidebar',
			properties: {
				[ChatConfiguration.EligibleForAutoApproval]: {}
			}
		});
	}
}

/**
 * Forces the eager {@link ChatSpeechToTextService} to instantiate at startup so
 * it can publish the `chatSpeechToTextConfigured` context key that gates the
 * dictation (mic) button. Registered singletons are created lazily on first
 * access, so without this the key would never be set and the button never shows.
 */
class ChatSpeechToTextInitContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatSpeechToTextInit';

	constructor(
		@IChatSpeechToTextService _chatSpeechToTextService: IChatSpeechToTextService,
	) {
		// Injecting the service is enough to construct it.
	}
}

AccessibleViewRegistry.register(new ChatTerminalOutputAccessibleView());
AccessibleViewRegistry.register(new ChatBackgroundShellOutputAccessibleView());
AccessibleViewRegistry.register(new ChatResponseAccessibleView());
AccessibleViewRegistry.register(new PanelChatAccessibilityHelp());
AccessibleViewRegistry.register(new QuickChatAccessibilityHelp());
AccessibleViewRegistry.register(new EditsChatAccessibilityHelp());
AccessibleViewRegistry.register(new AgentChatAccessibilityHelp());
AccessibleViewRegistry.register(new ChatFindAccessibilityHelp());
AccessibleViewRegistry.register(new ChatPetAchievementsAccessibilityHelp());
AccessibleViewRegistry.register(new ChatPetJumpGameAccessibleView(AccessibleViewType.Help));
AccessibleViewRegistry.register(new ChatPetJumpGameAccessibleView(AccessibleViewType.View));

registerEditorFeature(ChatInputBoxContentProvider);
registerEditorFeature(PromptToolsCodeLensProvider);
registerEditorFeature(ChatInputSessionLinkProvider);
Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ChatEditorInput.TypeID, ChatEditorInputSerializer);
Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ChatDebugEditorInput.ID, ChatDebugEditorInputSerializer);

registerWorkbenchContribution2(CopilotTelemetryContribution.ID, CopilotTelemetryContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(EditorChatUsageContribution.ID, EditorChatUsageContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(CustomAgentUsageContribution.ID, CustomAgentUsageContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatDailyUsageContribution.ID, ChatDailyUsageContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatSpeechToTextInitContribution.ID, ChatSpeechToTextInitContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatResolverContribution.ID, ChatResolverContribution, WorkbenchPhase.BlockStartup);
registerWorkbenchContribution2(ChatDebugResolverContribution.ID, ChatDebugResolverContribution, WorkbenchPhase.BlockStartup);
registerWorkbenchContribution2(PromptsDebugContribution.ID, PromptsDebugContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(AgentHostChatDebugContribution.ID, AgentHostChatDebugContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatLanguageModelsDataContribution.ID, ChatLanguageModelsDataContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatSlashCommandsContribution.ID, ChatSlashCommandsContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(BtwSlashCommandContribution.ID, BtwSlashCommandContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(EditorSideChatProviderContribution.ID, EditorSideChatProviderContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatSessionOptionSlashCommandsContribution.ID, ChatSessionOptionSlashCommandsContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatOutlineCreator.ID, ChatOutlineCreator, WorkbenchPhase.AfterRestored);

registerWorkbenchContribution2(ChatExtensionPointHandler.ID, ChatExtensionPointHandler, WorkbenchPhase.BlockStartup);
registerWorkbenchContribution2(LanguageModelToolsExtensionPointHandler.ID, LanguageModelToolsExtensionPointHandler, WorkbenchPhase.BlockStartup);
registerWorkbenchContribution2(ChatPromptFilesExtensionPointHandler.ID, ChatPromptFilesExtensionPointHandler, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatCompatibilityNotifier.ID, ChatCompatibilityNotifier, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(CodeBlockActionRendering.ID, CodeBlockActionRendering, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatCopyActionRendering.ID, ChatCopyActionRendering, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatModelFeedbackSurveyActionRendering.ID, ChatModelFeedbackSurveyActionRendering, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatModelFeedbackSurveyPromptContribution.ID, ChatModelFeedbackSurveyPromptContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatImplicitContextContribution.ID, ChatImplicitContextContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatViewsWelcomeHandler.ID, ChatViewsWelcomeHandler, WorkbenchPhase.BlockStartup);
registerWorkbenchContribution2(ChatGettingStartedContribution.ID, ChatGettingStartedContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatSetupContribution.ID, ChatSetupContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatEntitlementSimulationContribution.ID, ChatEntitlementSimulationContribution, WorkbenchPhase.AfterRestored);
registerAction2(SimulateChatEntitlementAction);
registerWorkbenchContribution2(ChatMicrosoftSignInProbeContribution.ID, ChatMicrosoftSignInProbeContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatQuotaNotificationContribution.ID, ChatQuotaNotificationContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatPromoNotificationContribution.ID, ChatPromoNotificationContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatExpNotificationContribution.ID, ChatExpNotificationContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(HasByokModelsContribution.ID, HasByokModelsContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatTeardownContribution.ID, ChatTeardownContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatStatusBarEntry.ID, ChatStatusBarEntry, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(CodexStatusBarEntry.ID, CodexStatusBarEntry, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(BuiltinToolsContribution.ID, BuiltinToolsContribution, WorkbenchPhase.Eventually);
// Agent Host turns wait for AfterRestored contributions, and only get client tools that belong to a tool set.
registerWorkbenchContribution2(ClientToolSetsContribution.ID, ClientToolSetsContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(UsagesToolContribution.ID, UsagesToolContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(RenameToolContribution.ID, RenameToolContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatAgentSettingContribution.ID, ChatAgentSettingContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatForegroundSessionCountContribution.ID, ChatForegroundSessionCountContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(CustomizationsTelemetryContribution.ID, CustomizationsTelemetryContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatAgentActionsContribution.ID, ChatAgentActionsContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(HookSchemaAssociationContribution.ID, HookSchemaAssociationContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ToolReferenceNamesContribution.ID, ToolReferenceNamesContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatAgentRecommendation.ID, ChatAgentRecommendation, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatEditingEditorAccessibility.ID, ChatEditingEditorAccessibility, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatQueuePickerRendering.ID, ChatQueuePickerRendering, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatEditingEditorOverlay.ID, ChatEditingEditorOverlay, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatEditingEditorContextKeys.ID, ChatEditingEditorContextKeys, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatTransferContribution.ID, ChatTransferContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatContextContributions.ID, ChatContextContributions, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(PromptUrlHandler.ID, PromptUrlHandler, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(PluginUrlHandler.ID, PluginUrlHandler, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(AIChatCustomizationsUrlHandler.ID, AIChatCustomizationsUrlHandler, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatEditingNotebookFileSystemProviderContrib.ID, ChatEditingNotebookFileSystemProviderContrib, WorkbenchPhase.BlockStartup);
registerWorkbenchContribution2(ChatResponseResourceWorkbenchContribution.ID, ChatResponseResourceWorkbenchContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatTerminalOutputTextModelWorkbenchContribution.ID, ChatTerminalOutputTextModelWorkbenchContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(UserToolSetsContributions.ID, UserToolSetsContributions, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(PromptLanguageFeaturesProvider.ID, PromptLanguageFeaturesProvider, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatCustomizationFileTelemetryContribution.ID, ChatCustomizationFileTelemetryContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatWindowNotifier.ID, ChatWindowNotifier, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatRepoInfoContribution.ID, ChatRepoInfoContribution, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(AgentPluginRecommendations.ID, AgentPluginRecommendations, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(AgentPluginCommandsContribution.ID, AgentPluginCommandsContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(PluginAutoUpdate.ID, PluginAutoUpdate, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(ChatReferenceAttachmentWidgetContribution.ID, ChatReferenceAttachmentWidgetContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(TranscriptContextAttachmentWidgetContribution.ID, TranscriptContextAttachmentWidgetContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatPetContextContribution.ID, ChatPetContextContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(ChatPetCustomizationAchievementContribution.ID, ChatPetCustomizationAchievementContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ChatPetEditingAchievementContribution.ID, ChatPetEditingAchievementContribution, WorkbenchPhase.AfterRestored);

registerChatActions();
registerChatAccessibilityActions();
registerChatCopyActions();
registerChatModelFeedbackSurveyActions();
registerChatOpenAgentDebugPanelAction();
registerChatCodeBlockActions();
registerChatCodeCompareBlockActions();
registerChatFileTreeActions();
registerChatPromptNavigationActions();
registerChatTitleActions();
registerChatExecuteActions();
registerChatFindActions();
registerAction2(ChatVoiceInputModeAction);
registerAction2(ChatVoiceInputModeToggleListenAction);
registerVoiceInputModeSimulateActions();
registerChatSpeechToTextActions();
registerConfigureSpeechInstructionsActions();
registerChatQueueActions();
registerQuickChatActions();
registerChatExportActions();
registerMoveActions();
registerNewChatActions();
registerChatContextActions();
registerChatDeveloperActions();
registerChatEditorActions();
registerChatElicitationActions();
registerChatToolActions();
registerLanguageModelActions();
registerChatPluginActions();
registerAction2(ConfigureToolSets);
registerEditorFeature(ChatPasteProvidersFeature);

agentPluginDiscoveryRegistry.register(new SyncDescriptor(ConfiguredAgentPluginDiscovery), AgentPluginDiscoveryPriority.Configured);
agentPluginDiscoveryRegistry.register(new SyncDescriptor(MarketplaceAgentPluginDiscovery), AgentPluginDiscoveryPriority.Marketplace);
agentPluginDiscoveryRegistry.register(new SyncDescriptor(ExtensionAgentPluginDiscovery), AgentPluginDiscoveryPriority.Extension);
agentPluginDiscoveryRegistry.register(new SyncDescriptor(CopilotCliAgentPluginDiscovery), AgentPluginDiscoveryPriority.CopilotCli);

registerSingleton(IChatResponseResourceFileSystemProvider, ChatResponseResourceFileSystemProvider, InstantiationType.Delayed);
registerSingleton(IChatTerminalOutputTextModelService, ChatTerminalOutputTextModelService, InstantiationType.Delayed);
registerSingleton(IChatSpeechToTextService, ChatSpeechToTextService, InstantiationType.Eager);
registerSingleton(IVoiceCodeTranscriptionClient, VoiceCodeTranscriptionClient, InstantiationType.Delayed);
registerSingleton(IChatTransferService, ChatTransferService, InstantiationType.Delayed);
registerSingleton(IChatService, ChatService, InstantiationType.Delayed);
registerSingleton(IChatWidgetService, ChatWidgetService, InstantiationType.Delayed);
registerSingleton(IChatSuggestedRequestService, ChatSuggestedRequestService, InstantiationType.Delayed);
registerSingleton(IChatInputSuggestionService, ChatInputSuggestionService, InstantiationType.Delayed);
registerSingleton(IChatSessionAttentionService, ChatSessionAttentionService, InstantiationType.Delayed);
registerSingleton(IChatViewHostService, ChatViewHostService, InstantiationType.Delayed);
registerSingleton(ISessionChatPillVisibilityService, SessionChatPillVisibility, InstantiationType.Delayed);
registerSingleton(IChatSessionReviewPreferencesService, ChatSessionReviewPreferencesService, InstantiationType.Delayed);
registerSingleton(IChatPasteTargetService, ChatPasteTargetService, InstantiationType.Delayed);
registerSingleton(IChatSideChatService, ChatSideChatService, InstantiationType.Delayed);
registerSingleton(IChatRequestOriginService, ChatRequestOriginService, InstantiationType.Delayed);
registerSingleton(IChatHarnessSwitchFeedbackSurveyService, ChatHarnessSwitchFeedbackSurveyService, InstantiationType.Delayed);
registerSingleton(IChatModelFeedbackSurveyService, ChatModelFeedbackSurveyService, InstantiationType.Delayed);
registerSingleton(IChatPetService, ChatPetService, InstantiationType.Delayed);
registerSingleton(IChatPetWidgetService, ChatPetWidgetService, InstantiationType.Delayed);
registerSingleton(IQuickChatService, QuickChatService, InstantiationType.Delayed);
registerSingleton(IChatAccessibilityService, ChatAccessibilityService, InstantiationType.Delayed);
registerSingleton(IChatWidgetHistoryService, ChatWidgetHistoryService, InstantiationType.Delayed);
registerSingleton(ILanguageModelsConfigurationService, LanguageModelsConfigurationService, InstantiationType.Delayed);
registerSingleton(ILanguageModelsService, LanguageModelsService, InstantiationType.Delayed);
registerSingleton(IChatSlashCommandService, ChatSlashCommandService, InstantiationType.Delayed);
registerSingleton(IChatAgentService, ChatAgentService, InstantiationType.Delayed);
registerSingleton(IChatAgentNameService, ChatAgentNameService, InstantiationType.Delayed);
registerSingleton(IChatVariablesService, ChatVariablesService, InstantiationType.Delayed);
registerSingleton(IAgentPluginEnablementService, AgentPluginEnablementService, InstantiationType.Delayed);
registerSingleton(IAgentPluginService, AgentPluginService, InstantiationType.Delayed);
registerSingleton(IPluginMarketplaceService, PluginMarketplaceService, InstantiationType.Delayed);
registerSingleton(IWorkspacePluginSettingsService, WorkspacePluginSettingsService, InstantiationType.Delayed);
registerSingleton(IAgentPluginRepositoryService, AgentPluginRepositoryService, InstantiationType.Delayed);
registerSingleton(IPluginGitService, BrowserPluginGitCommandService, InstantiationType.Delayed);
registerSingleton(IPluginInstallService, PluginInstallService, InstantiationType.Delayed);
registerSingleton(ILanguageModelToolsService, LanguageModelToolsService, InstantiationType.Delayed);
registerSingleton(IToolResultCompressor, ToolResultCompressorService, InstantiationType.Delayed);
registerSingleton(ILanguageModelToolsConfirmationService, LanguageModelToolsConfirmationService, InstantiationType.Delayed);
registerSingleton(IChatToolRiskAssessmentService, ChatToolRiskAssessmentService, InstantiationType.Delayed);
registerSingleton(IChatGoalSummaryService, ChatGoalSummaryService, InstantiationType.Delayed);
registerSingleton(IChatSubmitRequestHandlerService, ChatSubmitRequestHandlerService, InstantiationType.Delayed);
registerSingleton(IVoiceChatService, VoiceChatService, InstantiationType.Delayed);
registerSingleton(IChatCodeBlockContextProviderService, ChatCodeBlockContextProviderService, InstantiationType.Delayed);
registerSingleton(ICodeMapperService, CodeMapperService, InstantiationType.Delayed);
registerSingleton(IChatEditingService, ChatEditingService, InstantiationType.Delayed);
registerSingleton(IChatMarkdownAnchorService, ChatMarkdownAnchorService, InstantiationType.Delayed);
registerSingleton(IChatUtilityModelService, ChatUtilityModelService, InstantiationType.Delayed);
registerSingleton(IChatThinkingTitleService, ChatThinkingTitleService, InstantiationType.Delayed);
registerSingleton(IAgentNetworkFilterService, AgentNetworkFilterService, InstantiationType.Delayed);
registerSingleton(ILanguageModelIgnoredFilesService, LanguageModelIgnoredFilesService, InstantiationType.Delayed);
registerSingleton(IPromptsService, PromptsService, InstantiationType.Delayed);
registerSingleton(IChatExtensionCustomizationsService, ChatExtensionCustomizationsService, InstantiationType.Delayed);
registerSingleton(IAgenticSkillsService, NullAgenticSkillsService, InstantiationType.Delayed);
registerSingleton(ICustomizationMigrationService, CustomizationMigrationService, InstantiationType.Delayed);
registerSingleton(ICustomizationMigrationTelemetryService, CustomizationMigrationTelemetryService, InstantiationType.Delayed);
registerSingleton(ICustomizationsTelemetryService, CustomizationsTelemetryService, InstantiationType.Delayed);
registerSingleton(IChatContextPickService, ChatContextPickService, InstantiationType.Delayed);
registerSingleton(IChatModeService, ChatModeService, InstantiationType.Delayed);
registerSingleton(IChatAttachmentResolveService, ChatAttachmentResolveService, InstantiationType.Delayed);
registerSingleton(IChatTodoListService, ChatTodoListService, InstantiationType.Delayed);
registerSingleton(IChatArtifactsService, ChatArtifactsService, InstantiationType.Delayed);
registerSingleton(IChatOutputRendererService, ChatOutputRendererService, InstantiationType.Delayed);
registerSingleton(IChatLayoutService, ChatLayoutService, InstantiationType.Delayed);
registerSingleton(IPlanReviewFeedbackService, PlanReviewFeedbackService, InstantiationType.Delayed);
registerSingleton(IChatTipService, ChatTipService, InstantiationType.Delayed);
registerSingleton(IChatDebugService, ChatDebugServiceImpl, InstantiationType.Delayed);
registerSingleton(IChatImageCarouselService, ChatImageCarouselService, InstantiationType.Delayed);
registerSingleton(IAgentHostImportConversationStore, AgentHostImportConversationStore, InstantiationType.Delayed);
registerSingleton(IAgentHostPolicyContinuationService, AgentHostPolicyContinuationService, InstantiationType.Delayed);
registerAction2(ContinueAgentHostChatInCopilotAction);
registerSingleton(ISessionSummaryHoverService, SessionSummaryHoverService, InstantiationType.Delayed);
registerSingleton(IChatMicrosoftSignInProbeService, ChatMicrosoftSignInProbeService, InstantiationType.Delayed);

ChatWidget.CONTRIBS.push(ChatDynamicVariableModel);
ChatWidget.CONTRIBS.push(ChatInputSuggestionTakeContrib);
ChatWidget.CONTRIBS.push(EditorResponseSelectionSideChatContribution);
registerAction2(AskSelectionInSideChatAction);
