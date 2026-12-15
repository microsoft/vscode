/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { addDisposableListener } from '../../../../../../base/browser/dom.js';
import { pauseCSSAnimationsWhenHidden } from '../../../../../../base/browser/animationSync.js';
import { DEFAULT_FONT_FAMILY } from '../../../../../../base/browser/fonts.js';
import { IHistoryNavigationWidget } from '../../../../../../base/browser/history.js';
import { hasModifierKeys, StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { IActionViewItem } from '../../../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem, BaseActionViewItem, IActionViewItemOptions } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import * as aria from '../../../../../../base/browser/ui/aria/aria.js';
import { ButtonWithIcon } from '../../../../../../base/browser/ui/button/button.js';
import { createInstantHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { ToggleMenuAction } from '../../../../../../base/browser/ui/toolbar/toolbar.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { equals as arraysEqual } from '../../../../../../base/common/arrays.js';
import { DeferredPromise, RunOnceScheduler } from '../../../../../../base/common/async.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IStringDictionary } from '../../../../../../base/common/collections.js';
import { isDefined } from '../../../../../../base/common/types.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { onUnexpectedError } from '../../../../../../base/common/errors.js';
import { Iterable } from '../../../../../../base/common/iterator.js';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { Lazy } from '../../../../../../base/common/lazy.js';
import { combinedDisposable, Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { MarshalledId } from '../../../../../../base/common/marshallingIds.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { mixin } from '../../../../../../base/common/objects.js';
import { autorun, constObservable, derived, derivedOpts, IObservable, IReader, ISettableObservable, ITransaction, observableFromEvent, observableSignalFromEvent, observableValue, transaction } from '../../../../../../base/common/observable.js';
import { isMacintosh, isWeb, OS } from '../../../../../../base/common/platform.js';
import { AgentSandboxEnabledSettingValue, AgentSandboxSettingId, isAgentSandboxEnabledValue, isTerminalSandboxSupported } from '../../../../../../platform/sandbox/common/settings.js';
import { IRemoteAgentService } from '../../../../../services/remote/common/remoteAgentService.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { ScrollbarVisibility } from '../../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IEditorConstructionOptions } from '../../../../../../editor/browser/config/editorConfiguration.js';
import { EditorExtensionsRegistry } from '../../../../../../editor/browser/editorExtensions.js';
import { CodeEditorWidget } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { EditorOption, EditorOptions, IEditorOptions, IEditorScrollbarOptions } from '../../../../../../editor/common/config/editorOptions.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../../../editor/common/config/fontInfo.js';
import { IDimension } from '../../../../../../editor/common/core/2d/dimension.js';
import { IPosition } from '../../../../../../editor/common/core/position.js';
import { IRange, Range } from '../../../../../../editor/common/core/range.js';
import { isLocation } from '../../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../../../editor/common/services/resolverService.js';
import { CopyPasteController } from '../../../../../../editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { DropIntoEditorController } from '../../../../../../editor/contrib/dropOrPasteInto/browser/dropIntoEditorController.js';
import { ContentHoverController } from '../../../../../../editor/contrib/hover/browser/contentHoverController.js';
import { GlyphHoverController } from '../../../../../../editor/contrib/hover/browser/glyphHoverController.js';
import { LinkDetector } from '../../../../../../editor/contrib/links/browser/links.js';
import { SuggestController } from '../../../../../../editor/contrib/suggest/browser/suggestController.js';
import { localize } from '../../../../../../nls.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { MenuWorkbenchButtonBar } from '../../../../../../platform/actions/browser/buttonbar.js';
import { IActionViewItemService, type IActionViewItemFactory } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { getFlatActionBarActions, MenuEntryActionViewItem } from '../../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { IMenu, IMenuService, MenuId, MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { ChatQueuePickerActionItem } from './chatQueuePickerActionItem.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { registerAndCreateHistoryNavigationContext } from '../../../../../../platform/history/browser/contextScopedHistoryWidget.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchList } from '../../../../../../platform/list/browser/listService.js';
import { canLog, ILogService, LogLevel } from '../../../../../../platform/log/common/log.js';
import { ObservableMemento, observableMemento } from '../../../../../../platform/observable/common/observableMemento.js';
import { inheritAutoTierConfiguration } from '../../../../../../platform/agentHost/common/autoModeTiers.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { IManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { bindContextKey, observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { IVoiceModeOnboardingService } from '../../../../agentsVoice/browser/voiceModeOnboarding.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { ISharedWebContentExtractorService } from '../../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { ISCMService } from '../../../../scm/common/scm.js';
import { IWorkbenchLayoutService, Position } from '../../../../../services/layout/browser/layoutService.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../../common/views.js';
import { ResourceLabels } from '../../../../../browser/labels.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { AccountPolicyGateState, AccountPolicyGateUnsatisfiedReason, IAccountPolicyGateService } from '../../../../../services/policies/common/accountPolicyService.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { AccessibilityVerbositySettingId } from '../../../../accessibility/browser/accessibilityConfiguration.js';
import { AccessibilityCommandId } from '../../../../accessibility/common/accessibilityCommands.js';
import { getSimpleCodeEditorWidgetOptions, getSimpleEditorOptions, setupSimpleEditorSelectionStyling } from '../../../../codeEditor/browser/simpleEditorOptions.js';
import { IChatViewTitleActionContext } from '../../../common/actions/chatActions.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { ChatRequestVariableSet, getImageAttachmentLimit, IChatRequestVariableEntry, isPastedTextArtifact, isAgentHostCompletionVariableEntry, isBrowserViewVariableEntry, isDebugSessionVariableEntry, isElementVariableEntry, isExplicitFileOrImageVariableEntry, isImageVariableEntry, isNotebookOutputVariableEntry, isPasteVariableEntry, isPromptFileVariableEntry, isPromptTextVariableEntry, isSCMHistoryItemChangeRangeVariableEntry, isSCMHistoryItemChangeVariableEntry, isSCMHistoryItemVariableEntry, isTestResultVariableEntry, OmittedState } from '../../../common/attachments/chatVariableEntries.js';
import { ChatMode, getModeNameForTelemetry, IChatMode, IChatModes, IChatModeService } from '../../../common/chatModes.js';
import { IChatFollowup, IChatPlanReview, IChatQuestionCarousel, IChatService, IChatToolInvocation } from '../../../common/chatService/chatService.js';
import { getAgentHostProviderForTelemetry, IChatSessionProviderOptionGroup, IChatSessionProviderOptionItem, IChatSessionsService, isAgentHostTarget, localChatSessionType, SessionType } from '../../../common/chatSessionsService.js';
import { getStoredSelectedModel, storeSelectedModel } from '../../../common/chatSelectedModel.js';
import { CHAT_ATTACH_CONTEXT_ACTION_ID, ChatAgentLocation, ChatConfiguration, ChatModeKind, ChatPermissionLevel, isChatPermissionLevel } from '../../../common/constants.js';
import { isAutoApprovePolicyRestricted, isAutoApproveValuePolicyRestricted } from '../../../common/agentHostConfigPolicy.js';
import { IChatEditingSession, IEditSessionEntryDiff, IModifiedFileEntry, ModifiedFileEntryState } from '../../../common/editing/chatEditingService.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, isAutoLanguageModel } from '../../../common/languageModels.js';
import { ChatInputModelSelectionController, IChatInputModelSelectionRuntime } from './chatInputModelSelectionController.js';
import { ChatSessionWorkingSet, ChatSessionWorkingSetKeptChanges, IChatSessionWorkingSetKeep, IChatSessionWorkingSetUndo } from './chatSessionWorkingSet.js';
import { ChatModelConfigurationStore } from './chatModelConfigurationStore.js';
import { AgentHostAutoTierScope } from '../../agentSessions/agentHost/agentHostAutoTierScope.js';
import { ChatModelSelectionDiagnostics } from './chatModelSelectionDiagnostics.js';
import { deserializeUntitledInputAttachments, deserializeUntitledInputState, serializeUntitledInputAttachments, serializeUntitledInputState } from './chatInputStatePersistence.js';
import { ChatInputStateOrigin, IChatModel, IChatModelInputState, IChatRequestModeInfo, IChatRequestModel, IInputModel, IIntendedModelHolder, IntendedModelSlot, logChangesToStateModel } from '../../../common/model/chatModel.js';
import { getDefaultModelPreference, getRegisteredLanguageModels, IDefaultModelPreference, isInConversationModelChoice, ModelSelectionReason, resolveConfiguredModel, resolveModelIdentifierFromLanguageModels, RestoredModelReason } from '../../../common/modelSelection.js';
import { filterModelsForSession, getNextModelInCycle, hasModelsTargetingSession, isModelHiddenInPicker, isModelSupportedForInlineChat, isModelSupportedForMode, isNewConversation, isSessionStarted, mergeModelsWithCache, shouldDropAgnosticDraftModel, shouldResetOnModelListChange, shouldRestorePerTypeModelOnSessionSwitch } from './chatInputModelUtils.js';
import { getChatSessionType, isUntitledChatSession, LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { IChatResponseViewModel, isResponseVM } from '../../../common/model/chatViewModel.js';
import { IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ILanguageModelToolsService } from '../../../common/tools/languageModelToolsService.js';
import { IChatLayoutService } from '../../../common/widget/chatLayoutService.js';
import { ChatHistoryNavigator } from '../../../common/widget/chatWidgetHistoryService.js';
import { ChatEditingSessionSubmitAction, ChatSessionPrimaryPickerAction, ChatSubmitAction, createChatInputToolbarContext, OpenDelegationPickerAction, OpenModelPickerAction, OpenModePickerAction, OpenPermissionPickerAction, OpenSessionTargetPickerAction } from '../../actions/chatExecuteActions.js';
import { ChatVoiceInputModeAction, VoiceInputModeActionViewItem } from '../../voiceInputMode/voiceInputModeActionViewItem.js';
import { ChatCustomizationsActionViewItem, ChatCustomizationsHover } from '../../aiCustomization/chatCustomizationsHover.js';
import { AICustomizationManagementCommands } from '../../../common/aiCustomizationWorkspaceService.js';
import { ChatSpeechToTextConnectingAction, ChatSpeechToTextPreparingAction, ToggleChatSpeechToTextAction } from '../../actions/chatSpeechToTextActions.js';
import { DictationActionViewItem } from '../../speechToText/dictationActionViewItem.js';
import { DictationDownloadActionViewItem } from '../../speechToText/dictationDownloadActionViewItem.js';
import { ChatSpeechToTextState, IChatSpeechToTextService } from '../../speechToText/chatSpeechToTextService.js';
import { IDictationOnboardingService } from '../../speechToText/dictationOnboarding.js';
import { isDictationActiveForEditor, notifyDictationSubmitted, onDidChangeDictationEditor } from '../../speechToText/dictationSession.js';
import { VoiceModeActionViewItem } from '../../voiceClient/voiceModeActionViewItem.js';
import { isVoiceSessionActiveForInput, IVoiceSessionController } from '../../voiceClient/voiceSessionController.js';
import { AgentSessionProviders, AgentSessionTarget, getAgentSessionProvider } from '../../agentSessions/agentSessions.js';
import { getAgentSessionPullRequestContextValue } from '../../agentSessions/agentSessionsModel.js';
import { IAgentSessionsService } from '../../agentSessions/agentSessionsService.js';
import { ChatAttachmentModel } from '../../attachments/chatAttachmentModel.js';
import { IChatAttachmentWidgetInstance, IChatAttachmentWidgetRegistry } from '../../attachments/chatAttachmentWidgetRegistry.js';
import { GitHubResourceDetailsResolver } from '../../../../github/browser/githubResourceDetails.js';
import { DefaultChatAttachmentWidget, DebugSessionAttachmentWidget, ElementChatAttachmentWidget, FileAttachmentWidget, ImageAttachmentWidget, BrowserViewAttachmentWidget, NotebookCellOutputChatAttachmentWidget, PasteAttachmentWidget, PromptFileAttachmentWidget, PromptTextAttachmentWidget, SCMHistoryItemAttachmentWidget, SCMHistoryItemChangeAttachmentWidget, SCMHistoryItemChangeRangeAttachmentWidget, TerminalCommandAttachmentWidget, TestResultAttachmentWidget, ToolSetOrToolItemAttachmentWidget } from '../../attachments/chatAttachmentWidgets.js';
import { ChatImplicitContexts } from '../../attachments/chatImplicitContext.js';
import { ImplicitContextAttachmentWidget, isImplicitContextAlreadyAttached } from '../../attachments/implicitContextAttachment.js';
import { getAddedImageIds, IChatUserImageAttachmentService } from '../../attachments/chatUserImageAttachments.js';
import { IChatWidget, IChatWidgetService, IChatWidgetViewModelChangeEvent, ISessionTypePickerDelegate, isIChatResourceViewContext, isIChatViewViewContext } from '../../chat.js';
import { ChatEditingShowChangesAction, ViewPreviousEditsAction } from '../../chatEditing/chatEditingActions.js';
import { resizeImage } from '../../chatImageUtils.js';
import { ChatSessionPickerActionItem, IChatSessionPickerDelegate } from '../../chatSessions/chatSessionPickerActionItem.js';
import { AgentHostChatInputPicker, AgentHostChatInputPickerActionViewItem } from '../../agentSessions/agentHost/agentHostChatInputPicker.js';
import { getAgentHostPickerProperty, OpenAgentHostAutoApprovePickerAction, OpenAgentHostCodexApprovalsPickerAction, OpenAgentHostModePickerAction, OpenAgentHostPermissionModePickerAction, OpenAgentHostFolderPickerAction } from '../../agentSessions/agentHost/agentHostChatInputPicker.contribution.js';
import { AgentHostCheckoutBranchPicker } from '../../agentSessions/agentHost/agentHostCheckoutBranchPicker.js';
import { AgentHostFolderPickerActionItem } from '../../agentSessions/agentHost/agentHostFolderPickerActionItem.js';
import { createNewWorktreeCheckboxViewItem, ToggleAgentHostNewWorktreeAction } from '../../agentSessions/agentHost/agentHostNewWorktreeToggle.js';
import { IChatPhoneInputPresenter, MobileChatInputCombinedPickerActionItem } from './chatPhoneInputPresenter.js';
import { IChatContextService } from '../../contextContrib/chatContextService.js';
import { IDisposableReference } from '../chatContentParts/chatCollections.js';
import { ChatPlanReviewPart, IChatPlanReviewPartOptions } from '../chatContentParts/chatPlanReviewPart.js';
import { ChatQuestionCarouselPart, IChatQuestionCarouselOptions } from '../chatContentParts/chatQuestionCarouselPart.js';
import { ChatToolConfirmationCarouselPart, RevealSubagentCallback, ToolInvocationPartFactory } from '../chatContentParts/toolInvocationParts/chatToolConfirmationCarouselPart.js';
import { ChatToolInvocationPart } from '../chatContentParts/toolInvocationParts/chatToolInvocationPart.js';
import { IChatContentPartRenderContext } from '../chatContentParts/chatContentParts.js';
import { CollapsibleListPool, IChatCollapsibleListItem } from '../chatContentParts/chatReferencesContentPart.js';
import { ChatTodoListWidget } from '../chatContentParts/chatTodoListWidget.js';
import { ChatArtifactsWidget } from '../chatArtifactsWidget.js';
import { handleTerminalCommandPaste, isTerminalCommandInput, isTerminalCommandPaste as isTerminalCommandPasteContent } from '../../chatTerminalCommandPaste.js';
import { ChatDynamicVariableModel } from '../../attachments/chatDynamicVariables.js';
import { IDynamicVariable } from '../../../common/attachments/chatVariables.js';
import { ChatInlineAttachments } from './editor/chatInlineAttachments.js';
import { bindChatInputInlineSuggestions } from './editor/chatInputInlineSuggestions.js';
import { isInlineAttachmentCandidate } from '../../../common/attachments/chatInlineAttachments.js';
import { ChatDragAndDrop } from '../chatDragAndDrop.js';
import { getChatPetStackPlatform, IChatPetPlatform } from '../chatPetWidget.js';
import { ChatFollowups } from './chatFollowups.js';
import { IChatInputNotificationContext, IChatInputNotificationService } from './chatInputNotificationService.js';
import { ChatGoalBannerWidget } from './chatGoalBannerWidget.js';
import { ChatInputNotificationWidget, IChatInputNotificationModelSelection } from './chatInputNotificationWidget.js';
import { ChatInputNoticeHost, ChatInputNoticeLane } from './chatInputNoticeHost.js';
import { registerChatInputOnboardingHosts } from './chatInputOnboardingHosts.js';
import { IChatInputNoticeHubService } from './chatInputNoticeHub.js';
import { IChatInputPickerOptions, trackChatInputPickerFocus } from './chatInputPickerActionItem.js';
import { ChatInputPickerResponsiveLayout, IChatInputPickerResponsiveLayoutItem, isChatInputPickerResponsiveState } from './chatInputPickerResponsiveLayout.js';
import { chatInputStackClass, chatInputStackSlotClass, chatInputSurfaceStackClass, chatInputSurfaceStackSlotClass, ChatInputStackSlot, setChatInputStackInputFocused, setChatInputStackSlot } from './chatInputStack.js';
import { ChatSessionArchiveNudge, IChatSessionArchiveNudgeOptions } from './chatSessionArchiveNudge.js';
import { ChatSelectedTools } from './chatSelectedTools.js';
import { ChatPetAchievementIds, didExplicitlySwitchChatPetModel } from '../../chatPetAchievements.js';
import { IChatPetService } from '../../chatPetService.js';
import { DelegationSessionPickerActionItem } from './delegationSessionPickerActionItem.js';
import { ModelPickerActionItem, IModelPickerDelegate, IModelPickerPresentationOptions } from './modelPicker/modelPickerActionItem.js';
import { withoutFusionEffortLevel } from './modelPicker/modelPickerModelConfig.js';
import { getChatSessionTelemetryContext, getChatSessionTelemetryIds } from '../../../common/chatService/chatServiceTelemetry.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { createAgentPickerInAttachContext, IModePickerDelegate, ModePickerActionItem } from './modePickerActionItem.js';
import { IPermissionPickerDelegate, PermissionPickerActionItem } from './permissionPickerActionItem.js';
import { SessionTypePickerActionItem } from './sessionTargetPickerActionItem.js';
import { ChatContextUsageWidget } from '../../widgetHosts/viewPane/chatContextUsageWidget.js';
import { Target } from '../../../common/promptSyntax/promptTypes.js';
import { getAgentModelPolicyError, IAgentModelPreferences, resolveAgentModelPreference, resolveAgentModelPreferences, resolveAgentReasoningEffort } from '../../../common/promptSyntax/languageProviders/promptModelResolver.js';
import { matchesSessionType } from '../../../common/promptSyntax/service/promptsService.js';
import { ConfigureToolsAction } from '../../actions/chatToolActions.js';
import { InlineCompletionsController } from '../../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { bindSandboxPlaceholder } from './editor/chatInputSandboxContribution.js';
import { PlaceholderTextContribution } from '../../../../../../editor/contrib/placeholderText/browser/placeholderTextContribution.js';
import { SESSIONS_CHAT_CONTENT_HORIZONTAL_PADDING } from '../chatOptions.js';
import { isIChatSessionFileChange2 } from '../../../../../common/chatSessionFileChange.js';

const $ = dom.$;

const INPUT_EDITOR_MAX_HEIGHT = 250;
// Keep enough vertical space for inline attachment pills.
const INPUT_EDITOR_MIN_LINE_HEIGHT = 20;
const INPUT_EDITOR_PADDING = { compact: { top: 2, bottom: 2 }, default: { top: 12, bottom: 12 } };
const CachedLanguageModelsKey = 'chat.cachedLanguageModels.v2';
const PERMISSION_LEVEL_OPTION_ID = 'permissionLevel';
const CHAT_INPUT_COMPACT_PICKER_WIDTH = 22;
/** What the row of an input with inline toolbars leaves free beside its editor: the gaps between them and its end padding, as in chat.css. */
const INLINE_TOOLBARS_ROW_SPACING = 14;
/** After switching the session type, the new session renders the session target picker again in quick succession; after this much quiet it is done. */
const SESSION_TARGET_PICKER_SETTLE_DELAY = 100;
/**
 * How long after switching the session type the session target picker that the
 * switch opens stays open while the new session renders it again, and how long
 * to wait for the first render before opening it anyway.
 */
const SESSION_TARGET_PICKER_RENDER_TIMEOUT = 2000;

export function getChatInputEditorMetrics(options: IChatInputPartOptions['inputEditorOptions'], defaultFontSize: number): { fontSize: number; lineHeight: number } {
	const fontSize = options?.fontSize ?? defaultFontSize;
	return { fontSize, lineHeight: options?.lineHeight ?? Math.max(INPUT_EDITOR_MIN_LINE_HEIGHT, fontSize * 1.5) };
}

export function getToolbarPickerResponsiveItems(
	toolbar: MenuWorkbenchToolBar,
	compactStates: ReadonlyMap<string, ISettableObservable<boolean>>,
	minimalStates?: ReadonlyMap<string, ISettableObservable<boolean>>,
	excludedActionId?: string,
): IChatInputPickerResponsiveLayoutItem[] {
	const items: IChatInputPickerResponsiveLayoutItem[] = [];
	const visibleActionIds = new Set<string>();

	for (let index = 0; index < toolbar.getItemsLength(); index++) {
		const action = toolbar.getItemAction(index);
		const state = action && compactStates.get(action.id);
		const minimalState = action && minimalStates?.get(action.id);
		const viewItem = toolbar.getItemViewItem(index);
		const viewItemState = isChatInputPickerResponsiveState(viewItem) ? viewItem : undefined;
		if (!action || action.id === excludedActionId || (!state && !viewItemState)) {
			continue;
		}
		visibleActionIds.add(action.id);
		const element = toolbar.getItemElement(index);
		items.push({
			element,
			canShrink: action.id === OpenModelPickerAction.ID,
			isCompact: () => viewItemState?.isCompact() ?? state!.get(),
			isMinimal: minimalState ? () => minimalState.get() : undefined,
			setCompact: compact => {
				state?.set(compact, undefined);
				viewItemState?.setCompact(compact);
				element?.classList.toggle('compact-picker', compact);
			},
			setMinimal: minimalState ? minimal => minimalState.set(minimal, undefined) : undefined,
		});
	}

	for (const [actionId, state] of compactStates) {
		if (actionId !== excludedActionId && !visibleActionIds.has(actionId)) {
			const minimalState = minimalStates?.get(actionId);
			items.push({
				element: undefined,
				isCompact: () => state.get(),
				isMinimal: minimalState ? () => minimalState.get() : undefined,
				setCompact: compact => state.set(compact, undefined),
				setMinimal: minimalState ? minimal => minimalState.set(minimal, undefined) : undefined,
			});
		}
	}

	return items;
}

/** The toolbar's items that keep their width, such as icon-only actions: its lane fits only while they do too. */
function getToolbarFixedResponsiveItems(toolbar: MenuWorkbenchToolBar, compactStates: ReadonlyMap<string, ISettableObservable<boolean>>): IChatInputPickerResponsiveLayoutItem[] {
	const items: IChatInputPickerResponsiveLayoutItem[] = [];
	for (let index = 0; index < toolbar.getItemsLength(); index++) {
		const action = toolbar.getItemAction(index);
		if (!action || action.id === ToggleMenuAction.ID || compactStates.has(action.id) || isChatInputPickerResponsiveState(toolbar.getItemViewItem(index))) {
			continue;
		}
		items.push({ element: toolbar.getItemElement(index), isCompact: () => true, setCompact: () => { } });
	}
	return items;
}

type ShowableActionViewItem = IActionViewItem & { show(anchor?: HTMLElement): void };

function isShowableActionViewItem(item: IActionViewItem | undefined): item is ShowableActionViewItem {
	return !!item && 'show' in item && typeof item.show === 'function';
}

function createOverflowAction(action: IAction, run: () => void): IAction {
	return {
		id: action.id,
		label: action.label,
		tooltip: action.tooltip,
		class: action.class,
		enabled: action.enabled,
		checked: action.checked,
		run,
	};
}

export interface IChatInputStyles {
	overlayBackground: string;
	listForeground: string;
	listBackground: string;
	listShadow?: string;
}

/** Raised pet surfaces and an optional container whose edge replaces its inset controls. */
export interface IChatPetHorizontalPlatformProvider {
	readonly onDidChange: Event<void>;
	getElements(): readonly HTMLElement[];
	getBaseElement?(): HTMLElement | undefined;
	getJumpGameElement?(): HTMLElement | undefined;
}

export interface IChatInputPartOptions {
	readonly sandboxToggleChecked?: IObservable<boolean>;
	readonly inputPlaceholder?: string;
	defaultMode?: IChatMode;
	renderFollowups: boolean;
	/** Whether to host input requests, including those routed by another widget. Defaults to true. */
	renderInputRequests?: boolean;
	renderStyle?: 'compact';
	renderInputToolbarBelowInput: boolean;
	/**
	 * Shows Add Context and the execute toolbar in line with the input's text while it fits on one line, and
	 * below it once it does not. The mode and model pickers then show in the secondary toolbar, below the input.
	 */
	inlineInputToolbars?: boolean;
	renderSecondaryToolbar?: boolean;
	/** Whether to create the toolbar backed by {@link MenuId.ChatInputStatus}. A host can render its own. */
	renderStatusToolbar?: boolean;
	menus: {
		executeToolbar: MenuId;
		telemetrySource: string;
		inputToolbar?: MenuId;
		inputSideToolbar?: MenuId;
	};
	editorOverflowWidgetsDomNode?: HTMLElement;
	renderWorkingSet: boolean;
	enableImplicitContext?: boolean;
	supportsChangingModes?: boolean;
	dndContainer?: HTMLElement;
	/** See {@link IChatWidgetViewOptions.dndChat}. */
	dndChat?: HTMLElement;
	inputEditorMinLines?: number;
	inputEditorOptions?: Pick<IEditorOptions, 'fontSize' | 'lineHeight'>;
	/** Vertical padding of the input editor. Defaults to the render style's padding. */
	inputEditorPadding?: { readonly top: number; readonly bottom: number };
	/** Quick-suggestion behavior for the input editor. Defaults to disabled. */
	inputEditorQuickSuggestions?: IEditorOptions['quickSuggestions'];
	/**
	 * Whether deferred notifications, such as promotions, may show. Defaults to
	 * this input's own rule, which holds them back during a first chat session.
	 */
	deferredNotificationsEnabled?: IObservable<boolean>;
	/** Whether this input owns a Voice Mode session that targets a draft. Defaults to never. */
	ownsDraftVoiceSession?: IObservable<boolean>;
	/** Whether this input is a transient surface (inline, terminal, or quick chat). */
	isTransientChat?: boolean;
	widgetViewKindTag: string;
	/**
	 * Optional delegate for the session target picker.
	 * When provided, allows the input part to maintain independent state for the selected session type.
	 */
	sessionTypePickerDelegate?: ISessionTypePickerDelegate;
	/**
	 * Optional action view item provider for host-owned secondary toolbar
	 * chips registered on {@link MenuId.ChatInputSecondary}. Used by the
	 * automations dialog so per-instance state can stay outside the shared
	 * chat input part while still using menu-driven rendering.
	 */
	secondaryToolbarActionViewItemProvider?: (action: IAction, options?: IActionViewItemOptions) => IActionViewItem | undefined;
	/**
	 * Opens a host-owned secondary picker when its toolbar action moves into overflow.
	 * Returns true when the action was handled.
	 */
	secondaryToolbarOverflowActionHandler?: (actionId: string, anchor: HTMLElement) => boolean;
	/**
	 * When true, suppress the autorun that switches the current language
	 * model to a mode's declared preferred model (`IChatMode.model`).
	 * Used by the automations dialog so opening "New Automation" always
	 * defaults to the picker's default (auto) regardless of which mode
	 * the dialog opens with.
	 *
	 * User-initiated model picks (clicking the model picker, cycle
	 * keybindings, etc.) are unaffected.
	 */
	suppressModePreferredModel?: boolean;
	/**
	 * When true, model picks via the picker do not write to global storage.
	 * Note: `switchToNextModel` keybindings still persist globally.
	 */
	suppressModelPersistence?: boolean;
	/**
	 * Whether we are running in the sessions window.
	 * When true, the secondary toolbar (permissions picker) is hidden.
	 */
	isSessionsWindow?: boolean;
	/**
	 * Whether it shows its session's working set: as set, also while {@link isSessionsWindow} is set; unset, where it renders
	 * the working set ({@link renderWorkingSet}) outside a sessions window's chat. Never in the Agents window.
	 */
	sessionWorkingSet?: boolean;
	/**
	 * Total horizontal gutter (in pixels) reserved outside the input box when
	 * computing the editor width. Defaults account for the `.interactive-input-part`
	 * margin used by the panel/sessions chat. Hosts that override that margin (e.g.
	 * the automations dialog, which renders the composer flush with its form column)
	 * can pass `0` so the editor fills the box and its scrollbar sits at the edge.
	 */
	inputPartHorizontalPadding?: number;
	/** Model selection owned by the host instead of this input; see {@link IChatInputHostModelSelection}. */
	hostModelSelection?: IChatInputHostModelSelection;
	/** Submitting that the host takes part in; see {@link IChatInputHostSubmit}. */
	hostSubmit?: IChatInputHostSubmit;
}

/**
 * Model selection that a host owns instead of the chat input, such as a composer
 * whose models come from a session provider. The host's current model is the
 * input's model, and the input's model commands, keybindings and notifications
 * act on the host's selection. The input does not apply a mode's preferred
 * model or remember picks for other inputs.
 */
export interface IChatInputHostModelSelection extends IChatInputNotificationModelSelection {
	switchToNextModel(): void;
	switchToNextPinnedModel(): void;
	switchModel(model: Pick<ILanguageModelChatMetadata, 'vendor' | 'id' | 'family'>): void;
}

/**
 * How a host that sends requests itself, such as a composer that sends to a
 * session provider, takes part in submitting the input.
 */
export interface IChatInputHostSubmit {
	/**
	 * Whether the host currently allows submitting, in addition to the input's own
	 * checks. The host also decides whether its session's options are valid, so
	 * the input does not check them.
	 */
	readonly canSubmit: IObservable<boolean>;
	/** Whether the host has content to send even when the input is empty, such as feedback it sends along. */
	readonly hasContent?: IObservable<boolean>;
	/** Label shown on the submit button, for sends that do more than send one request. */
	readonly label?: IObservable<string | undefined>;
	/**
	 * Called as the input submits to the host, before it saves the dirty files it saves before sending and calls the
	 * host's `submitHandler`; the returned disposable is disposed as that submit ends, also when it fails.
	 */
	beginSubmit?(): IDisposable;
	/** Show the host label instead of the submit icon. */
	readonly labelOnly?: IObservable<boolean>;
}

export interface IWorkingSetEntry {
	uri: URI;
}

export const enum ChatWidgetLocation {
	SidebarLeft = 'sidebarLeft',
	SidebarRight = 'sidebarRight',
	Panel = 'panel',
	Editor = 'editor',
}

export interface IChatWidgetLocationInfo {
	readonly location: ChatWidgetLocation;
	readonly isMaximized: boolean;
}

export interface IChatModeChangeEvent {
	readonly isUserInitiated: boolean;
}

const LEGACY_SHARED_INPUT_STATE_TAGS = new Set(['view', 'editor', 'quick']);

function getInputStateStorageKey(widgetViewKindTag: string): string {
	// Legacy tags (the original chat composer surfaces) historically shared
	// a single storage key. Keep them on that key so we don't invalidate
	// existing user drafts. New surfaces (e.g. the automations dialog) get
	// a per-tag key so their input state does not bleed into or out of the
	// chat composer.
	if (LEGACY_SHARED_INPUT_STATE_TAGS.has(widgetViewKindTag)) {
		return 'chat.untitledInputState';
	}
	return `chat.untitledInputState.${widgetViewKindTag}`;
}

function createEmptyInputStateMemento(widgetViewKindTag: string) {
	return observableMemento<IChatModelInputState | undefined>({
		defaultValue: undefined,
		key: getInputStateStorageKey(widgetViewKindTag),
		toStorage: serializeUntitledInputState,
		fromStorage(value) {
			const obj = deserializeUntitledInputState(value);
			if (obj.selectedModel && !obj.selectedModel.metadata.isDefaultForLocation) {
				// Migrate old `isDefault` to `isDefaultForLocation`
				type OldILanguageModelChatMetadata = ILanguageModelChatMetadata & { isDefault?: boolean };
				const oldIsDefault = (obj.selectedModel.metadata as OldILanguageModelChatMetadata).isDefault;
				const isDefaultForLocation = { [ChatAgentLocation.Chat]: Boolean(oldIsDefault) };
				mixin(obj.selectedModel.metadata, { isDefaultForLocation: isDefaultForLocation } satisfies Partial<ILanguageModelChatMetadata>);
				delete (obj.selectedModel.metadata as OldILanguageModelChatMetadata).isDefault;
			}
			return obj;
		},
	});
}

const emptyInputAttachments = observableMemento<readonly IChatRequestVariableEntry[]>({
	defaultValue: [],
	key: 'chat.untitledInputAttachments',
	toStorage: serializeUntitledInputAttachments,
	fromStorage: deserializeUntitledInputAttachments,
});

interface IChatToolConfirmationCarouselEntry extends IDisposable {
	readonly part: ChatToolConfirmationCarouselPart;
}

/** A session's file changes registered for the session working set. */
interface ISessionFileChanges {
	readonly changes: IObservable<readonly IEditSessionEntryDiff[] | undefined>;
	readonly undo: IObservable<IChatSessionWorkingSetUndo | undefined>;
	/** Keeps changes in the session, or `undefined` to remember kept changes in the workbench. */
	readonly keep: IObservable<IChatSessionWorkingSetKeep | undefined>;
	/** Opens all the changes in the session's own Changes editor, resolving to whether it did. */
	readonly openAll?: () => Promise<boolean>;
}

export class ChatInputPart extends Disposable implements IHistoryNavigationWidget {
	private static _counter = 0;

	private _workingSetCollapsed = observableValue('chatInputPart.workingSetCollapsed', true);
	private readonly _chatInputTodoListWidget = this._register(new MutableDisposable<ChatTodoListWidget>());
	private readonly _chatArtifactsWidget = this._register(new MutableDisposable<ChatArtifactsWidget>());
	private readonly _chatQuestionCarouselWidgets = this._register(new DisposableMap<string, ChatQuestionCarouselPart>());
	private readonly _questionCarouselResponseIds = new Map<string, string>();
	private readonly _questionCarouselSessionResources = new Map<string, URI>();
	private _hasQuestionCarouselContextKey: IContextKey<boolean> | undefined;
	private readonly _chatPlanReviewWidgets = this._register(new DisposableMap<string, ChatPlanReviewPart>());
	private readonly _planReviewResponseIds = new Map<string, string>();
	private readonly _planReviewSessionResources = new Map<string, URI>();
	private readonly _chatToolConfirmationCarousels = this._register(new DisposableMap<string, IChatToolConfirmationCarouselEntry>());
	private readonly _onDidChangeActiveConfirmationSubagent = this._register(new Emitter<string | undefined>());
	readonly onDidChangeActiveConfirmationSubagent = this._onDidChangeActiveConfirmationSubagent.event;
	private readonly _chatEditingTodosDisposables = this._register(new DisposableStore());
	private _lastEditingSessionResource: URI | undefined;

	private _onDidLoadInputState: Emitter<void> = this._register(new Emitter());
	readonly onDidLoadInputState: Event<void> = this._onDidLoadInputState.event;
	private readonly _onDidChangeDraft = this._register(new Emitter<void>());
	readonly onDidChangeDraft = this._onDidChangeDraft.event;
	private readonly _toolbarRelayoutScheduler = this._register(new RunOnceScheduler(() => {
		this.layoutForToolbarChange();
	}, 0));

	private _onDidFocus = this._register(new Emitter<void>());
	readonly onDidFocus: Event<void> = this._onDidFocus.event;

	private _onDidBlur = this._register(new Emitter<void>());
	readonly onDidBlur: Event<void> = this._onDidBlur.event;

	private _onDidChangeContext = this._register(new Emitter<{ removed?: IChatRequestVariableEntry[]; added?: IChatRequestVariableEntry[] }>());
	readonly onDidChangeContext: Event<{ removed?: IChatRequestVariableEntry[]; added?: IChatRequestVariableEntry[] }> = this._onDidChangeContext.event;

	private _onDidAcceptFollowup = this._register(new Emitter<{ followup: IChatFollowup; response: IChatResponseViewModel | undefined }>());
	readonly onDidAcceptFollowup: Event<{ followup: IChatFollowup; response: IChatResponseViewModel | undefined }> = this._onDidAcceptFollowup.event;

	private _onDidClickOverlay = this._register(new Emitter<void>());
	readonly onDidClickOverlay: Event<void> = this._onDidClickOverlay.event;

	private readonly _attachmentModel: ChatAttachmentModel;
	private _widget?: IChatWidget;
	public get attachmentModel(): ChatAttachmentModel {
		return this._attachmentModel;
	}

	readonly selectedToolsModel: ChatSelectedTools;

	public getAttachedContext() {
		const contextArr = new ChatRequestVariableSet();
		contextArr.add(...this.attachmentModel.attachments, ...this.chatContextService.getWorkspaceContextItems());
		return contextArr;
	}

	public getAttachedAndImplicitContext(): ChatRequestVariableSet {

		const contextArr = this.getAttachedContext();

		if (this.implicitContext) {
			const implicitChatVariables = this.implicitContext.enabledBaseEntries(this.configurationService.getValue<boolean>('chat.implicitContext.suggestedContext'));
			contextArr.add(...implicitChatVariables);
		}
		return contextArr;
	}

	private _indexOfLastAttachedContextDeletedWithKeyboard: number = -1;
	private _indexOfLastOpenedContext: number = -1;

	private _implicitContext: ChatImplicitContexts | undefined;
	public get implicitContext(): ChatImplicitContexts | undefined {
		return this._implicitContext;
	}

	private _hasFileAttachmentContextKey: IContextKey<boolean>;

	private readonly _onDidChangeVisibility = this._register(new Emitter<boolean>());
	private readonly _notificationHostVisible = observableValue(this, false);
	private readonly _contextResourceLabels: ResourceLabels;

	private readonly inputEditorMaxHeight: number;
	private singleLine = false;
	/** Whether {@link IChatInputPartOptions.inlineInputToolbars} applies to this input. */
	readonly inlineInputToolbars: boolean;
	/** Whether the toolbars that share the text's row show below it instead, as the text needs more than one line. */
	private inlineToolbarsBelowText = false;
	/** Width the toolbars take from the text's row. */
	private inlineToolbarsWidth = 0;
	/** The text and editor width that last wrapped beside the toolbars, which is not laid out beside them again. */
	private inlineTextOverflow: { readonly versionId: number; readonly editorWidth: number } | undefined;
	private inputEditorHeight: number = 0;
	private ignoreInputEditorContentSizeChanges = false;
	private _maxHeight: number | undefined;
	private container!: HTMLElement;

	private inputSideToolbarContainer?: HTMLElement;
	private secondaryToolbarContainer!: HTMLElement;
	private secondaryToolbar!: MenuWorkbenchToolBar;
	private statusToolbarContainer!: HTMLElement;

	private followupsContainer!: HTMLElement;
	private readonly followupsDisposables: DisposableStore = this._register(new DisposableStore());

	private attachmentsContainer!: HTMLElement;

	private chatInputOverlay!: HTMLElement;
	private readonly overlayClickListener: MutableDisposable<IDisposable> = this._register(new MutableDisposable<IDisposable>());

	private attachedContextContainer!: HTMLElement;
	private readonly attachedContextDisposables: MutableDisposable<DisposableStore> = this._register(new MutableDisposable<DisposableStore>());
	/** The elements of the attachments that show above the input, by the id of the attachment. */
	private readonly attachedContextElements = new Map<string, HTMLElement>();

	private chatEditingSessionWidgetContainer!: HTMLElement;
	private chatInputTodoListWidgetContainer!: HTMLElement;
	private chatArtifactsWidgetContainer!: HTMLElement;
	private chatGettingStartedTipContainer!: HTMLElement;
	private chatAttachmentHintContainer!: HTMLElement;
	private chatQuestionCarouselContainer!: HTMLElement;
	private chatPlanReviewContainer!: HTMLElement;
	private chatToolConfirmationCarouselContainer!: HTMLElement;
	private chatInputNotificationContainer!: HTMLElement;
	private chatGoalBannerContainer!: HTMLElement;
	private chatCustomizationMigrationNoticeContainer!: HTMLElement;
	private persistentContentContainer!: HTMLElement;
	private sessionArchiveNudgeContainer: HTMLElement | undefined;
	private sessionArchiveNudgeOptions: IChatSessionArchiveNudgeOptions | undefined;
	private readonly sessionArchiveNudgeWidget = this._register(new MutableDisposable<ChatSessionArchiveNudge>());
	private readonly _chatPetHorizontalPlatformProviders = new Set<IChatPetHorizontalPlatformProvider>();
	private readonly _onDidChangeChatPetHorizontalPlatforms = this._register(new Emitter<void>());
	readonly onDidChangeChatPetHorizontalPlatforms = this._onDidChangeChatPetHorizontalPlatforms.event;
	private inputContainer!: HTMLElement;
	private inputEnabled = true;
	private readonly _notificationWidget = this._register(new MutableDisposable<ChatInputNotificationWidget>());
	private readonly _goalBannerWidget = this._register(new MutableDisposable<ChatGoalBannerWidget>());
	private readonly _onDidDismissGoalBanner = this._register(new Emitter<void>());
	/** Fired when the user dismisses the autopilot goal banner. */
	readonly onDidDismissGoalBanner: Event<void> = this._onDidDismissGoalBanner.event;

	private contextUsageWidget?: ChatContextUsageWidget;
	private contextUsageWidgetContainer!: HTMLElement;
	private contextUsageWidgetHome!: HTMLElement;
	private inputEditorTrailingSpace = 0;
	private readonly _contextUsageDisposables = this._register(new MutableDisposable<DisposableStore>());

	get inputContainerElement(): HTMLElement | undefined {
		return this.inputContainer;
	}

	get attachmentsContainerElement(): HTMLElement {
		return this.attachmentsContainer;
	}

	placeContextUsageWidget(container?: HTMLElement): void {
		(container ?? this.contextUsageWidgetHome).append(this.contextUsageWidgetContainer);
	}

	/** Reserves horizontal space at the trailing edge of the input editor. */
	setInputEditorTrailingSpace(width: number): void {
		const trailingSpace = Math.max(0, width);
		if (this.inputEditorTrailingSpace === trailingSpace) {
			return;
		}

		this.inputEditorTrailingSpace = trailingSpace;
		this.layoutForToolbarChange();
	}

	/**
	 * Lays the input editor out exactly one line tall, whatever its content or minimum lines: longer
	 * content scrolls inside it.
	 */
	setSingleLine(singleLine: boolean): void {
		if (this.singleLine === singleLine) {
			return;
		}
		this.singleLine = singleLine;
		if (typeof this.cachedWidth === 'number') {
			this._layout(this.cachedWidth);
		}
	}

	get customizationMigrationNoticeContainerElement(): HTMLElement {
		return this.chatCustomizationMigrationNoticeContainer;
	}

	setCustomizationMigrationNoticeVisible(visible: boolean): void {
		setChatInputStackSlot(this.chatCustomizationMigrationNoticeContainer, visible ? ChatInputStackSlot.Standalone : ChatInputStackSlot.Empty);
	}

	get inputToolbarElement(): HTMLElement {
		return this.inputActionsToolbar.getElement();
	}

	get executeToolbarElement(): HTMLElement {
		return this.executeToolbar.getElement();
	}

	get attachContextButtonElement(): HTMLElement | undefined {
		const element = this.attachContextActionViewItem?.element;
		return element?.isConnected ? element : undefined;
	}

	private readonly _onDidChangeAttachContextButton = this._register(new Emitter<void>());
	readonly onDidChangeAttachContextButton = this._onDidChangeAttachContextButton.event;
	get onDidActivateAttachContext(): Event<void> {
		return Event.map(Event.filter(Event.any(
			this.inputActionsToolbar.actionRunner.onWillRun,
			this.executeToolbar.actionRunner.onWillRun,
		), event => event.action.id === CHAT_ATTACH_CONTEXT_ACTION_ID), () => undefined);
	}

	setInputToolbarAriaLabel(label: string): void {
		this.inputActionsToolbar.setAriaLabel(label);
	}

	get persistentContentContainerElement(): HTMLElement {
		return this.persistentContentContainer;
	}

	get hasSessionArchiveNudge(): boolean {
		return !!this.sessionArchiveNudgeWidget.value;
	}

	setSessionArchiveNudge(options: IChatSessionArchiveNudgeOptions | undefined): void {
		this.sessionArchiveNudgeOptions = options;
		if (!this.sessionArchiveNudgeContainer) {
			return;
		}

		if (!options) {
			const restoreFocus = this.sessionArchiveNudgeWidget.value && dom.isAncestorOfActiveElement(this.sessionArchiveNudgeWidget.value.domNode);
			this.sessionArchiveNudgeWidget.clear();
			if (restoreFocus) {
				this.focus();
			}
			return;
		}

		const widgetOptions: IChatSessionArchiveNudgeOptions = {
			...options,
			onDismiss: () => {
				this.focus();
				this.setSessionArchiveNudge(undefined);
				options.onDismiss();
			},
		};
		if (this.sessionArchiveNudgeWidget.value) {
			this.sessionArchiveNudgeWidget.value.setOptions(widgetOptions);
		} else {
			const widget = this.sessionArchiveNudgeWidget.value = this.instantiationService.createInstance(ChatSessionArchiveNudge, widgetOptions);
			this.sessionArchiveNudgeContainer.appendChild(widget.domNode);
		}
	}

	get gettingStartedTipContainerElement(): HTMLElement {
		return this.chatGettingStartedTipContainer;
	}

	/** The slot above the input for a hint about the attachments that the user just added. */
	get attachmentHintContainerElement(): HTMLElement {
		return this.chatAttachmentHintContainer;
	}

	/** Arbitrates which notice occupies the area above this input. */
	readonly noticeHost = this._register(new ChatInputNoticeHost(() => this.focus()));

	/** Registers raised platforms associated with this input. */
	registerChatPetHorizontalPlatformProvider(provider: IChatPetHorizontalPlatformProvider): IDisposable {
		this._chatPetHorizontalPlatformProviders.add(provider);
		const store = new DisposableStore();
		store.add(provider.onDidChange(() => this._onDidChangeChatPetHorizontalPlatforms.fire()));
		store.add(toDisposable(() => {
			this._chatPetHorizontalPlatformProviders.delete(provider);
			this._onDidChangeChatPetHorizontalPlatforms.fire();
		}));
		this._onDidChangeChatPetHorizontalPlatforms.fire();
		return store;
	}

	getChatPetPlatformTop(petCenterX?: number): number {
		const stack = getChatPetStackPlatform(this.container, this.inputContainer, this.persistentContentContainer);
		if (petCenterX === undefined) {
			return stack.top;
		}
		return this.getChatPetPlatforms()
			.filter(platform => petCenterX >= platform.left && petCenterX <= platform.right)
			.reduce((top, platform) => Math.min(top, platform.top), stack.top);
	}

	getChatPetPlatforms(): readonly IChatPetPlatform[] {
		const platforms = [getChatPetStackPlatform(this.container, this.inputContainer, this.persistentContentContainer)];
		const inputTop = this.inputContainer.getBoundingClientRect().top;
		const elements = new Set<HTMLElement>();
		const jumpGameElements = new Set<HTMLElement>();
		const containers: HTMLElement[] = [];
		for (const provider of this._chatPetHorizontalPlatformProviders) {
			for (const element of provider.getElements()) {
				elements.add(element);
			}
			const jumpGameElement = provider.getJumpGameElement?.();
			if (jumpGameElement) {
				jumpGameElements.add(jumpGameElement);
			}
			const baseElement = provider.getBaseElement?.();
			if (baseElement) {
				containers.push(baseElement);
				elements.add(baseElement);
			}
		}
		for (const element of elements) {
			if (!element.checkVisibility({ checkVisibilityCSS: true }) || containers.some(container => container !== element && container.contains(element))) {
				continue;
			}
			const bounds = element.getBoundingClientRect();
			if (bounds.width > 0 && bounds.height > 0 && bounds.top <= inputTop) {
				platforms.push({ left: bounds.left, right: bounds.right, top: bounds.top, element, isDefault: containers.includes(element), ...(jumpGameElements.has(element) ? { supportsJumpGame: true } : {}) });
			}
		}
		return platforms;
	}

	readonly height = observableValue<number>(this, 0);

	private _inputEditor!: CodeEditorWidget;
	private _inputEditorElement!: HTMLElement;
	private _forceVisibleScrollbarUntilAccept = false;

	// Reference to the input model for syncing input state
	private _inputModel: IInputModel | undefined;
	// Session resource of the currently bound _inputModel. Used for diagnostic
	// logging so we can detect writes that target a different session than the
	// one the widget viewModel is currently showing (cyclic-ref window).
	private _inputModelSessionResource: URI | undefined;
	/** Tracks model intent while no conversation is bound, including while editing a request inline. */
	private readonly _unboundIntent = new IntendedModelSlot();

	/**
	 * Whether the session being switched to should restore the model remembered for its type.
	 * Latched while the switch is in flight because the decision is made before the view model
	 * arrives and acted on after. Held here rather than in the shared selection controller: it
	 * describes this widget's handshake, not what a conversation runs on.
	 */
	private _restorePerTypeModel = false;

	/** Whoever speaks for the intended model right now: the bound conversation, else this input part. */
	private get _intentHolder(): IIntendedModelHolder {
		return this._inputModel ?? this._unboundIntent;
	}

	/**
	 * Whether a model arriving from the conversation's draft state is that conversation's own
	 * choice.
	 *
	 * The draft state records which model, never who chose it — it is shared content, synced to
	 * peers and the agent host. The conversation's intended model does record the authority, and it
	 * is local to this client and outlives `clearState`, so a draft model matching an intent this
	 * conversation established by choice is a restored choice rather than carried over. Anything else
	 * stays provisional, which is what lets `chat.defaultModel` seed a new session that merely
	 * inherited the previous one's model.
	 */
	private _restoreReasonFor(model: ILanguageModelChatMetadataAndIdentifier): RestoredModelReason {
		const intended = this._intentHolder.intendedModel;
		return intended?.modelId === model.identifier && isInConversationModelChoice(intended.reason)
			? ModelSelectionReason.RestoredChoice
			: ModelSelectionReason.SessionRestore;
	}

	// Disposables for model observation
	private readonly _modelSyncDisposables = this._register(new DisposableStore());
	private readonly _currentChatModes = this._register(new MutableDisposable<IChatModes & IDisposable>());

	// Flag to prevent circular updates between view and model
	private _isSyncingToOrFromInputModel = false;
	private _isRestoringAttachments = false;

	// Debounced scheduler for syncing text changes
	private readonly _syncTextDebounced: RunOnceScheduler;

	private executeToolbar!: MenuWorkbenchToolBar;
	private inputActionsToolbar!: MenuWorkbenchToolBar;
	private _inputPickerResponsiveLayout: ChatInputPickerResponsiveLayout | undefined;
	private readonly _pickerFocusListeners = this._register(new MutableDisposable());
	private readonly _workingBorderAnimations = this._register(new MutableDisposable());
	private readonly _workingBorderAnimationRestart = this._register(new MutableDisposable());
	private _secondaryPickerResponsiveLayout: ChatInputPickerResponsiveLayout | undefined;



	get inputEditor() {
		return this._inputEditor;
	}

	private _inlineAttachments: ChatInlineAttachments | undefined;

	/** The attachments shown as pills inline with the prompt, once the input is rendered. */
	get inlineAttachments(): ChatInlineAttachments | undefined {
		return this._inlineAttachments;
	}

	/**
	 * The prompt the input represents. It differs from the input editor's text
	 * when inline attachment pills stand for text, see {@link ChatInlineAttachments}.
	 */
	getPromptText(): string {
		return this._inlineAttachments?.project()?.text ?? this._inputEditor.getValue();
	}

	setHistoryKey(historyKey: string | undefined): void {
		this.history.setHistoryKey(historyKey);
	}

	readonly dnd: ChatDragAndDrop;

	private history: ChatHistoryNavigator;
	private historyNavigationBackwardsEnablement!: IContextKey<boolean>;
	private historyNavigationForewardsEnablement!: IContextKey<boolean>;
	private inputModel: ITextModel | undefined;
	private inputEditorHasText: IContextKey<boolean>;
	private inputEditorHasSendableContent: IContextKey<boolean>;
	private chatCursorAtTop: IContextKey<boolean>;
	private inputEditorHasFocus: IContextKey<boolean>;
	private currentlyEditingInputKey!: IContextKey<boolean>;
	private editingSentRequestKey!: IContextKey<ChatContextKeys.EditingRequestType | undefined>;
	private chatModeKindKey: IContextKey<ChatModeKind>;
	private chatModeNameKey: IContextKey<string>;
	private chatModelIdKey: IContextKey<string>;
	private withinEditSessionKey: IContextKey<boolean>;
	private filePartOfEditSessionKey: IContextKey<boolean>;
	private chatSessionHasOptions: IContextKey<boolean>;
	private chatSessionOptionsValid: IContextKey<boolean>;
	private agentSessionTypeKey: IContextKey<string>;
	private chatSessionSupportsDelegationKey: IContextKey<boolean>;
	private chatHasPendingDelegationTargetKey: IContextKey<boolean>;
	private chatSessionHasCustomAgentTarget: IContextKey<boolean>;
	private chatSessionHasTargetedModels: IContextKey<boolean>;
	private modelWidget: ModelPickerActionItem | undefined;
	private modeWidget: ModePickerActionItem | undefined;
	private readonly _agentPickerInAttachContext: IObservable<boolean>;
	private modePickerMenu: IMenu | undefined;
	private attachContextActionViewItem: MenuEntryActionViewItem | undefined;
	private permissionWidget: PermissionPickerActionItem | undefined;
	private readonly sandboxToggleSource = observableValue<IObservable<boolean> | undefined>(this, undefined);
	readonly sandboxToggleChecked = derived(this, reader => (this.options.sandboxToggleChecked ?? this.sandboxToggleSource.read(reader))?.read(reader) ?? false);

	private readonly localSandboxToggleAvailable = observableValue(this, false);
	private readonly localSandboxSetting: IObservable<AgentSandboxEnabledSettingValue>;
	private readonly localSandboxToggleChecked = derived(this, reader => this.localSandboxToggleAvailable.read(reader) && isAgentSandboxEnabledValue(this.localSandboxSetting.read(reader)));
	private _localSandboxSupported = false;
	private readonly permissionWidgetDisposeListener = this._register(new MutableDisposable<IDisposable>());
	private readonly agentHostPickers = new Map<string, AgentHostChatInputPicker>();
	private readonly overflowPickerWidget = this._register(new MutableDisposable<IDisposable>());
	private sessionTargetWidget: SessionTypePickerActionItem | undefined;
	/**
	 * Opens the session target picker after switching the session type, once the
	 * toolbar stops rendering it again, which closes a picker that was open.
	 */
	private readonly sessionTargetPickerOpening = this._register(new MutableDisposable<RunOnceScheduler>());
	private sessionTargetPickerOpeningUntil = 0;
	private delegationWidget: DelegationSessionPickerActionItem | undefined;
	private readonly chatSessionPickerWidgets = this._register(new DisposableMap<string, ChatSessionPickerActionItem>());
	private chatSessionPickerContainer: HTMLElement | undefined;
	private _lastSessionPickerAction: MenuItemAction | undefined;
	private _lastSessionPickerOptions: IChatInputPickerOptions | undefined;
	private readonly _chatSessionOptionEmitters = this._register(new DisposableMap<string, Emitter<IChatSessionProviderOptionItem>>());

	/**
	 * Scoped context key service for this chat input part.
	 * Used to isolate option group context keys to this specific chat input instance.
	 */
	private _scopedContextKeyService: IContextKeyService | undefined;

	/**
	 * Map of option group ID to its context key.
	 * Keys follow the pattern `chatSessionOption.<groupId>` and hold the currently selected option item ID.
	 */
	private readonly _optionContextKeys: Map<string, IContextKey<string>> = new Map();

	private readonly _modelSelectionDiagnostics: ChatModelSelectionDiagnostics;
	private readonly _modelSelectionController: ChatInputModelSelectionController;
	private readonly _currentLanguageModel: IObservable<ILanguageModelChatMetadataAndIdentifier | undefined>;
	private _lastAnnouncedModelId: string | undefined;
	private readonly _modelSelectionRuntime: IChatInputModelSelectionRuntime;

	/**
	 * The last result of {@link getAllMergedModels}, with the contributed vendors it was merged for.
	 * Cleared when the models or the persisted cache change.
	 */
	private _mergedModels: { readonly vendors: string; readonly models: readonly ILanguageModelChatMetadataAndIdentifier[] } | undefined;

	/**
	 * Per-editor store of each model's configuration (e.g. context size, thinking
	 * effort), persisted to a `(location, sessionType)`-scoped storage bucket.
	 * Cleared on session-type change so the next read re-seeds from the new
	 * bucket. See issue #320393.
	 */
	private readonly _modelConfigStore: ChatModelConfigurationStore;
	private _modelSelectionRevision = 0;

	get currentLanguageModel() {
		return this._currentLanguageModel.get()?.identifier;
	}

	/** Changes when this input makes an explicit model or model configuration choice. */
	get modelSelectionRevision(): number {
		return this._modelSelectionRevision;
	}

	get hasUserSelectedModel(): boolean {
		const intended = this._intentHolder.intendedModel;
		return intended?.reason === ModelSelectionReason.UserSelection && intended.modelId === this.currentLanguageModel;
	}

	get selectedLanguageModel(): IObservable<ILanguageModelChatMetadataAndIdentifier | undefined> {
		return this._currentLanguageModel;
	}

	get onDidChangeUserSelectedModel() {
		return this._modelSelectionController.onDidChangeUserSelectedModel;
	}

	/** Models the current input can select. */
	get availableLanguageModels(): readonly ILanguageModelChatMetadataAndIdentifier[] {
		return this.getModels();
	}

	private _onDidChangeCurrentChatMode: Emitter<IChatModeChangeEvent> = this._register(new Emitter<IChatModeChangeEvent>());
	readonly onDidChangeCurrentChatMode: Event<IChatModeChangeEvent> = this._onDidChangeCurrentChatMode.event;

	private readonly _currentModeObservable: ISettableObservable<IChatMode>;
	private readonly _currentChatModesObservable: ISettableObservable<IChatModes>;
	private readonly _currentPermissionLevel: ISettableObservable<ChatPermissionLevel>;
	private permissionLevelKey: IContextKey<ChatPermissionLevel>;

	public get currentModeKind(): ChatModeKind {
		const mode = this._currentModeObservable.get();
		return mode.kind === ChatModeKind.Agent && !this.agentService.hasToolsAgent ?
			ChatModeKind.Edit :
			mode.kind;
	}

	public get currentModeObs(): IObservable<IChatMode> {
		return this._currentModeObservable;
	}

	public get currentChatModesObs(): IObservable<IChatModes> {
		return this._currentChatModesObservable;
	}

	public get currentModeInfo(): IChatRequestModeInfo {
		const mode = this._currentModeObservable.get();
		const modeId: 'ask' | 'agent' | 'edit' | 'custom' | undefined = mode.isBuiltin ? this.currentModeKind : 'custom';

		const modeInstructions = mode.modeInstructions?.get();
		return {
			kind: this.currentModeKind,
			isBuiltin: mode.isBuiltin,
			modeInstructions: modeInstructions ? {
				uri: mode.uri?.get(),
				name: mode.name.get(),
				content: modeInstructions.content,
				toolReferences: this.toolService.toToolReferences(modeInstructions.toolReferences),
				allowedSubagents: mode.agents?.get(),
				metadata: modeInstructions.metadata,
				isBuiltin: mode.isBuiltin
			} : undefined,
			telemetryModeId: modeId,
			telemetryModeName: getModeNameForTelemetry(mode),
			applyCodeBlockSuggestionId: undefined,
			permissionLevel: this._currentPermissionLevel.get(),
		};
	}

	private cachedWidth: number | undefined;
	private cachedExecuteToolbarWidth: number | undefined;
	private cachedInputToolbarWidth: number | undefined;

	readonly inputUri: URI = URI.parse(`${Schemas.vscodeChatInput}:input-${ChatInputPart._counter++}`);

	private _workingSetLinesAddedSpan = new Lazy(() => dom.$('.working-set-lines-added'));
	private _workingSetLinesRemovedSpan = new Lazy(() => dom.$('.working-set-lines-removed'));

	private readonly _chatEditsActionsDisposables: DisposableStore = this._register(new DisposableStore());
	private readonly _chatEditsDisposables: DisposableStore = this._register(new DisposableStore());
	private readonly _renderingChatEdits = this._register(new MutableDisposable());
	private readonly _sessionFileChanges = observableValue<ISessionFileChanges | undefined>(this, undefined);
	private readonly _sessionWorkingSetView = this._register(new MutableDisposable<DisposableStore>());
	private _sessionWorkingSet: ChatSessionWorkingSet | undefined;
	private readonly _sessionWorkingSetDiffs = observableValue<readonly IEditSessionEntryDiff[]>(this, []);
	private readonly _sessionWorkingSetCollapsed = observableValue(this, true);
	private readonly _sessionWorkingSetKeptChanges = new Lazy(() => this._register(this.instantiationService.createInstance(ChatSessionWorkingSetKeptChanges)));
	private _lastSessionWorkingSetResource: URI | undefined;

	private _chatEditsListPool: CollapsibleListPool;
	private _chatEditList: IDisposableReference<WorkbenchList<IChatCollapsibleListItem>> | undefined;
	get selectedElements(): URI[] {
		const edits = [];
		const editsList = this._chatEditList?.object;
		const selectedElements = editsList?.getSelectedElements() ?? [];
		for (const element of selectedElements) {
			if (element.kind === 'reference' && URI.isUri(element.reference)) {
				edits.push(element.reference);
			}
		}
		return edits;
	}

	/**
	 * Gets the pending delegation target if one is set.
	 * This is used when the user changes the session target picker to a different provider
	 * but hasn't submitted yet, so the delegation will happen on submit.
	 */
	public get pendingDelegationTarget(): AgentSessionTarget | undefined {
		return this._pendingDelegationTarget;
	}

	/**
	 * Number consumers holding the 'generating' lock.
	 */
	private _generating?: { rc: number; defer: DeferredPromise<void> };

	private _emptyInputState: ObservableMemento<IChatModelInputState | undefined>;
	private _emptyInputAttachments: ObservableMemento<readonly IChatRequestVariableEntry[]>;
	private _chatSessionIsEmpty = false;
	private readonly _pendingDelegationTargetObservable = observableValue<AgentSessionTarget | undefined>(this, undefined);
	private get _pendingDelegationTarget(): AgentSessionTarget | undefined { return this._pendingDelegationTargetObservable.get(); }
	private set _pendingDelegationTarget(value: AgentSessionTarget | undefined) { this._pendingDelegationTargetObservable.set(value, undefined); }

	private readonly _currentSessionTypeObservable = observableValue<string | undefined>(this, undefined);
	private get _currentSessionType(): string | undefined { return this._readModelSessionTypeOverride() ?? this._currentSessionTypeObservable.get(); }
	/**
	 * The session type whose models the bound chat selects from when it differs from its resource's
	 * (a chat answered by another agent of its session). Scoped to that chat so a rebound input drops it.
	 */
	private readonly _modelSessionTypeOverride = observableValue<{ readonly resource: URI; readonly sessionType: string | undefined } | undefined>(this, undefined);
	private set _currentSessionType(value: string | undefined) { this._currentSessionTypeObservable.set(value, undefined); }

	/** The session type (harness) whose models this input selects from. */
	get modelTargetSessionType(): string | undefined { return this._currentSessionType ?? this.getCurrentSessionType(); }
	private readonly _currentSessionResourceObservable = observableValue<URI | undefined>(this, undefined);
	private readonly _currentSessionModelObservable = observableValue<IChatModel | undefined>(this, undefined);
	private readonly _deferredNotificationsEnabled = observableValue(this, true);
	private readonly _notificationAvailableLanguageModels = observableValue<readonly ILanguageModelChatMetadataAndIdentifier[]>(this, []);
	private readonly _notificationModelState = derived(this, reader => {
		const models = this._notificationAvailableLanguageModels.read(reader);
		const currentModel = this.selectedLanguageModel.read(reader);
		return {
			currentModel: models.find(model => model.identifier === currentModel?.identifier),
			models,
			agentModelPolicyError: getAgentModelPolicyError(this.getAgentModelPreferences(reader), currentModel?.identifier, models),
		};
	});
	private _isFirstWorkbenchSession: boolean | undefined;

	/** Whether the session this input is bound to already has a request. */
	private readonly _sessionStarted = derived(this, reader => {
		const model = this._currentSessionModelObservable.read(reader);
		return isSessionStarted(!!model, !!model?.lastRequestObs.read(reader));
	});

	private readonly _notificationModelTargetChatSessionType = derived(this, reader =>
		this._pendingDelegationTargetObservable.read(reader)
		?? this._readModelSessionTypeOverride(reader)
		?? this._currentSessionTypeObservable.read(reader)
		?? this.getCurrentSessionType()
	);
	constructor(
		// private readonly editorOptions: ChatEditorOptions, // TODO this should be used
		private readonly location: ChatAgentLocation,
		private readonly options: IChatInputPartOptions,
		styles: IChatInputStyles,
		private readonly inline: boolean,
		@IModelService private readonly modelService: IModelService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatLayoutService private readonly chatLayoutService: IChatLayoutService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@ILogService private readonly logService: ILogService,
		@IManagedSettingsService private readonly managedSettingsService: IManagedSettingsService,
		@IFileService private readonly fileService: IFileService,
		@IEditorService private readonly editorService: IEditorService,
		@IThemeService private readonly themeService: IThemeService,
		@ITextModelService private readonly textModelResolverService: ITextModelService,
		@IStorageService private readonly storageService: IStorageService,
		@IDialogService private readonly dialogService: IDialogService,
		@IChatAgentService private readonly agentService: IChatAgentService,
		@ISharedWebContentExtractorService private readonly sharedWebExtracterService: ISharedWebContentExtractorService,
		@IChatEntitlementService private readonly entitlementService: IChatEntitlementService,
		@IChatModeService private readonly chatModeService: IChatModeService,
		@ILanguageModelToolsService private readonly toolService: ILanguageModelToolsService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
		@IChatContextService private readonly chatContextService: IChatContextService,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IChatSpeechToTextService private readonly speechToTextService: IChatSpeechToTextService,
		@IDictationOnboardingService private readonly dictationOnboardingService: IDictationOnboardingService,
		@IChatInputNoticeHubService private readonly chatInputNoticeHubService: IChatInputNoticeHubService,
		@IChatUserImageAttachmentService private readonly userImageAttachmentService: IChatUserImageAttachmentService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ISCMService private readonly scmService: ISCMService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@IChatAttachmentWidgetRegistry private readonly _chatAttachmentWidgetRegistry: IChatAttachmentWidgetRegistry,
		@IChatInputNotificationService private readonly chatInputNotificationService: IChatInputNotificationService,
		@IChatPhoneInputPresenter private readonly chatPhoneInputPresenter: IChatPhoneInputPresenter,
		@IVoiceModeOnboardingService private readonly voiceModeOnboardingService: IVoiceModeOnboardingService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IVoiceSessionController private readonly voiceSessionController: IVoiceSessionController,
		@IChatService private readonly chatService: IChatService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IChatPetService private readonly chatPetService: IChatPetService,
		@IActionViewItemService private readonly actionViewItemService: IActionViewItemService,
		@IAccountPolicyGateService private readonly accountPolicyGateService: IAccountPolicyGateService,
		@IRemoteAgentService remoteAgentService: IRemoteAgentService,
		@IAgentHostConnectionsService private readonly agentHostConnectionsService: IAgentHostConnectionsService,
		@IMenuService private readonly menuService: IMenuService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IActionWidgetService private readonly actionWidgetService: IActionWidgetService,
	) {
		super();
		// Registered before anything else here, so every listener below reads the models after the change.
		// Vendors coming and going are caught by `getAllMergedModels` comparing the vendors it merged for.
		this._register(Event.any<unknown>(
			this.languageModelsService.onDidChangeLanguageModels,
			this.storageService.onDidChangeValue(StorageScope.APPLICATION, CachedLanguageModelsKey, this._store),
		)(() => this._mergedModels = undefined));
		this.inlineInputToolbars = !!this.options.inlineInputToolbars
			&& this.options.renderStyle !== 'compact'
			&& !this.options.renderInputToolbarBelowInput
			&& this.options.renderSecondaryToolbar !== false
			&& !this.options.isSessionsWindow
			&& !this.environmentService.isSessionsWindow;
		ChatContextKeys.inputToolbarsInline.bindTo(contextKeyService).set(this.inlineInputToolbars);
		this.localSandboxSetting = observableConfigValue<AgentSandboxEnabledSettingValue>(AgentSandboxSettingId.AgentSandboxEnabled, false, this.configurationService);
		remoteAgentService.getEnvironment().then(environment => {
			if (this._store.isDisposed) {
				return;
			}
			this._localSandboxSupported = isTerminalSandboxSupported(environment?.os ?? OS);
			this.updateLocalSandboxToggleAvailability(this.getCurrentSessionResource());
			this.permissionWidget?.refresh();
		}, onUnexpectedError);
		this._modelSelectionDiagnostics = new ChatModelSelectionDiagnostics(this.logService, this.storageService, () => ({
			surface: 'workbench',
			location: this.location,
			modelTarget: this.getSelectedModelTarget(),
			sessionKey: this.getCurrentSessionType(),
			conversationKey: this._inputModelSessionResource?.toString(),
			metadata: { widgetViewKind: this.options.widgetViewKindTag },
		}));
		this._modelSelectionRuntime = {
			getCurrentSessionType: () => this.modelTargetSessionType,
			isEmpty: () => !this._inputModel || this._chatSessionIsEmpty,
			getModels: sessionType => this.getModelsForSessionType(sessionType),
			getAllModels: () => this.getAllMergedModels(),
			// A session type with its own models must not be defaulted over while they are still
			// loading, or the pick lands on the general catalog instead.
			isAwaitingSessionModels: sessionType => this.chatSessionsService.requiresCustomModelsForSessionType(sessionType)
				&& !hasModelsTargetingSession(this.getAllMergedModels(), sessionType),
			// Judged on live models only: the cache would make a retired model look published.
			isModelAbsenceConclusive: modelId => {
				const liveModels = getRegisteredLanguageModels(this.languageModelsService);
				return resolveModelIdentifierFromLanguageModels(liveModels, modelId, this.languageModelsService, liveModels).kind === 'unavailable';
			},
			getConfiguredModelValue: () => this.getDefaultModelPreference().configured,
			getPersonalDefaultModelValue: () => this.getDefaultModelPreference().personal,
			getOrganizationFallbackModelValue: () => this.getDefaultModelPreference().organizationFallback,
			// Workbench chat runs a mode, and can be shown inline, so both bear on what it can run.
			isModelSupportedHere: model => isModelSupportedForMode(model, this.currentModeKind) && isModelSupportedForInlineChat(model, this.location),
			getDeclaredDefaultModel: models => models.find(model => model.metadata.isDefaultForLocation[this.location]),
			subscribeToModelChanges: listener => this.languageModelsService.onDidChangeLanguageModels(listener),
			getBoundConversationKey: () => this._inputModelSessionResource?.toString(),
			getIntentHolder: () => this._intentHolder,
			restoreModelConfiguration: (modelId, configuration, persist) => this.restoreModelConfiguration(modelId, configuration, persist),
			applyModel: () => {
				if (this.cachedWidth) {
					this.layout(this.cachedWidth);
				}
				this._syncInputStateToModel();
			},
		};
		this._modelSelectionController = this._register(new ChatInputModelSelectionController(this._modelSelectionRuntime, this._modelSelectionDiagnostics));
		const hostModelSelection = this.options.hostModelSelection;
		this._currentLanguageModel = hostModelSelection
			? derived(this, reader => hostModelSelection.state.read(reader).currentModel)
			: this._modelSelectionController.currentModel;
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(event => {
			this._modelSelectionDiagnostics.logStorageChange(event, this._currentLanguageModel.get()?.identifier);
		}));

		this._modelConfigStore = this._register(new ChatModelConfigurationStore(
			() => this.getModelConfigurationStorageKey(),
			() => this._modelSelectionRuntime.isEmpty(),
			!isWeb && !this.environmentService.remoteAuthority
				? this._register(this.instantiationService.createInstance(AgentHostAutoTierScope, true)).allowed
				: constObservable(false),
			this.languageModelsService,
			this.storageService,
			managedSettingsService,
			this.logService,
		));

		// Initialize debounced text sync scheduler
		this._syncTextDebounced = this._register(new RunOnceScheduler(() => {
			logChangesToStateModel(this._inputModel, `[DEBOUNCE] _syncTextDebounced fired -> _syncInputStateToModel in ${this._currentSessionKey}`, undefined, this._inputModel?.state.get(), this.logService);
			this._syncInputStateToModel();
		}, 150));
		this._emptyInputState = this._register(createEmptyInputStateMemento(this.options.widgetViewKindTag)(StorageScope.WORKSPACE, StorageTarget.USER, this.storageService));
		this._emptyInputAttachments = this._register(emptyInputAttachments(StorageScope.WORKSPACE, StorageTarget.USER, this.storageService));

		this._contextResourceLabels = this._register(this.instantiationService.createInstance(ResourceLabels, { onDidChangeVisibility: this._onDidChangeVisibility.event }));
		this._currentModeObservable = observableValue<IChatMode>('currentMode', this.options.defaultMode ?? ChatMode.Agent);
		const localModes = this.chatModeService.createModes(LocalChatSessionUri.getNewSessionUri());
		this._currentChatModes.value = localModes;
		this._currentChatModesObservable = observableValue<IChatModes>('currentChatModes', localModes);
		this._agentPickerInAttachContext = createAgentPickerInAttachContext(this._createModePickerDelegate(), this.configurationService, this.telemetryService);
		this._currentPermissionLevel = observableValue<ChatPermissionLevel>('permissionLevel', this.getDefaultPermissionLevel());
		const languageModelListChanged = observableSignalFromEvent(this, Event.any(
			this.languageModelsService.onDidChangeLanguageModels,
			this.languageModelsService.onDidChangeModelVisibility,
		));
		this._register(autorun(reader => {
			languageModelListChanged.read(reader);
			const sessionType = this._notificationModelTargetChatSessionType.read(reader);
			this._currentModeObservable.read(reader);
			this.getAgentModelPreferences(reader);
			this._notificationAvailableLanguageModels.set(this.getModelsForSessionType(sessionType), undefined);
		}));
		this._register(this.editorService.onDidActiveEditorChange(() => {
			this._indexOfLastOpenedContext = -1;
			this.refreshChatSessionPickers();
		}));

		this.registerChatSessionPickerListeners();

		// Listen for session type changes from the welcome page delegate
		if (this.options.sessionTypePickerDelegate?.onDidChangeActiveSessionProvider) {
			this._register(this.options.sessionTypePickerDelegate.onDidChangeActiveSessionProvider(async (newSessionType) => {
				// Seed the destination type before the welcome widget asynchronously replaces its outgoing view model.
				this._currentSessionType = newSessionType;
				this.getVisibleOptionGroupsModeAndUpdateContextKeys(this.getCurrentSessionResource());
				this.agentSessionTypeKey.set(newSessionType);
				this.chatSessionSupportsDelegationKey.set(this.chatSessionsService.supportsDelegationForSessionType(newSessionType));
				this.updateWidgetLockStateFromSessionType(newSessionType);
				this.checkModeInSessionPool(newSessionType);
				this._modelSelectionController.revalidateForSessionType(() => this.initSelectedModel());
				this.refreshChatSessionPickers();
			}));
		}

		this._attachmentModel = this._register(this.instantiationService.createInstance(ChatAttachmentModel));
		const attachmentModel = this._attachmentModel;
		this._register(this._attachmentModel.onDidChange(() => {
			if (this._chatSessionIsEmpty) {
				this._emptyInputAttachments.set(this._attachmentModel.attachments, undefined);
			}
			this._syncInputStateToModel();
		}));
		// Capture model-configuration changes into the draft input state immediately,
		// mirroring how a model selection is synced in `setCurrentLanguageModel`. Without
		// this, a config-only change would not reach the draft state until some other
		// sync-triggering event, so an autosave/serialize in between could persist a stale
		// snapshot that overwrites the newer config on reopen. The `_syncFromModel` guard
		// and the store's redundant-update short-circuit prevent feedback loops on restore.
		this._register(this._modelConfigStore.onDidChange(() => this._syncInputStateToModel()));
		this._register(this._modelConfigStore.onDidSelectConfiguration(modelId => {
			const model = this._currentLanguageModel.get();
			if (model?.identifier === modelId) {
				this.setCurrentLanguageModel(model, true, false);
			} else {
				this._modelSelectionRevision++;
			}
		}));
		this.selectedToolsModel = this._register(this.instantiationService.createInstance(ChatSelectedTools, this.currentModeObs, this._currentLanguageModel));
		this.dnd = this._register(this.instantiationService.createInstance(ChatDragAndDrop, () => this._widget, {
			get attachments() { return attachmentModel.attachments; },
			addAttachments: (entries: readonly IChatRequestVariableEntry[], dropPosition?: IPosition) => {
				if (dropPosition && entries.some(isInlineAttachmentCandidate)) {
					// The pills of inline attachments are inserted at the cursor.
					this._inputEditor.setPosition(dropPosition);
				}
				const before = attachmentModel.attachments;
				attachmentModel.addContext(...entries);
				this.userImageAttachmentService.didAttachImages({ inputUri: this.inputUri, attachmentIds: getAddedImageIds(before, attachmentModel.attachments), gesture: 'drop' });
			},
			getDropPosition: (clientX: number, clientY: number) => this._inlineAttachments?.isEnabled ? this._inlineAttachments.getPositionAtClientPoint(clientX, clientY) : undefined,
		}, styles));

		this.inputEditorMaxHeight = this.options.renderStyle === 'compact' ? INPUT_EDITOR_MAX_HEIGHT / 3 : INPUT_EDITOR_MAX_HEIGHT;

		this.inputEditorHasText = ChatContextKeys.inputHasText.bindTo(contextKeyService);
		this.inputEditorHasSendableContent = ChatContextKeys.inputHasSendableContent.bindTo(contextKeyService);
		this.chatCursorAtTop = ChatContextKeys.inputCursorAtTop.bindTo(contextKeyService);
		this.inputEditorHasFocus = ChatContextKeys.inputHasFocus.bindTo(contextKeyService);
		this._hasQuestionCarouselContextKey = ChatContextKeys.Editing.hasQuestionCarousel.bindTo(contextKeyService);
		this.chatModeKindKey = ChatContextKeys.chatModeKind.bindTo(contextKeyService);
		this.chatModeNameKey = ChatContextKeys.chatModeName.bindTo(contextKeyService);
		this._register(this.bindAgentPickerPlacement());
		this.chatModelIdKey = ChatContextKeys.chatModelId.bindTo(contextKeyService);
		this.permissionLevelKey = ChatContextKeys.chatPermissionLevel.bindTo(contextKeyService);
		this.permissionLevelKey.set(this._currentPermissionLevel.get());
		this.withinEditSessionKey = ChatContextKeys.withinEditSessionDiff.bindTo(contextKeyService);
		this.filePartOfEditSessionKey = ChatContextKeys.filePartOfEditSession.bindTo(contextKeyService);
		this.chatSessionHasOptions = ChatContextKeys.chatSessionHasModels.bindTo(contextKeyService);
		this.chatSessionOptionsValid = ChatContextKeys.chatSessionOptionsValid.bindTo(contextKeyService);
		this.agentSessionTypeKey = ChatContextKeys.agentSessionType.bindTo(contextKeyService);
		this.chatSessionSupportsDelegationKey = ChatContextKeys.chatSessionSupportsDelegation.bindTo(contextKeyService);
		this.chatHasPendingDelegationTargetKey = ChatContextKeys.hasPendingDelegationTarget.bindTo(contextKeyService);

		// Initialize agentSessionType from delegate if available
		if (this.options.sessionTypePickerDelegate?.getActiveSessionProvider) {
			const initialSessionType = this.options.sessionTypePickerDelegate.getActiveSessionProvider();
			if (initialSessionType) {
				this.agentSessionTypeKey.set(initialSessionType);
				this.chatSessionSupportsDelegationKey.set(this.chatSessionsService.supportsDelegationForSessionType(initialSessionType));
			}
		}
		this.chatSessionHasCustomAgentTarget = ChatContextKeys.chatSessionHasCustomAgentTarget.bindTo(contextKeyService);
		this.chatSessionHasTargetedModels = ChatContextKeys.chatSessionHasTargetedModels.bindTo(contextKeyService);

		this.history = this._register(this.instantiationService.createInstance(ChatHistoryNavigator, this.location));

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			const newOptions: IEditorOptions = {};
			if (e.affectsConfiguration(ChatConfiguration.GlobalAutoApprove)) {
				this.setPermissionLevel(this._currentPermissionLevel.get());
			}
			if (e.affectsConfiguration(ChatConfiguration.DefaultPermissionLevel)) {
				if (this._chatSessionIsEmpty) {
					this.setPermissionLevel(this.getDefaultPermissionLevel());
				}
			}
			if (e.affectsConfiguration(ChatConfiguration.DefaultModel)) {
				// The configured default model (e.g. enterprise policy
				// `chat.defaultModel`) can arrive after this widget was
				// constructed — desktop policy values are delivered asynchronously
				// from the main process, so `initSelectedModel` may have read an empty
				// value at startup. Re-apply it to a fresh empty session when it lands.
				// A policy is also removed after managed settings report the organization's
				// new default mode, so the defaults are reconciled here too.
				this._modelSelectionController.reconcileDefaults();
			}
			if (e.affectsConfiguration(AccessibilityVerbositySettingId.Chat)) {
				newOptions.ariaLabel = this._getAriaLabel();
			}
			if (e.affectsConfiguration('editor.wordSegmenterLocales')) {
				newOptions.wordSegmenterLocales = this.configurationService.getValue<string | string[]>('editor.wordSegmenterLocales');
			}
			if (e.affectsConfiguration('editor.autoClosingBrackets')) {
				newOptions.autoClosingBrackets = this.configurationService.getValue('editor.autoClosingBrackets');
			}
			if (e.affectsConfiguration('editor.autoClosingQuotes')) {
				newOptions.autoClosingQuotes = this.configurationService.getValue('editor.autoClosingQuotes');
			}
			if (e.affectsConfiguration('editor.autoSurround')) {
				newOptions.autoSurround = this.configurationService.getValue('editor.autoSurround');
			}

			this.inputEditor.updateOptions(newOptions);
		}));
		this._register(this.managedSettingsService.onDidChangeManagedSettings(() => {
			// Unless the organization's model is enforced, it arrives through managed settings rather
			// than `chat.defaultModel`, without a configuration change.
			this._modelSelectionController.reconcileDefaults();
		}));

		this._chatEditsListPool = this._register(this.instantiationService.createInstance(CollapsibleListPool, this._onDidChangeVisibility.event, MenuId.ChatEditingWidgetModifiedFilesToolbar, { verticalScrollMode: ScrollbarVisibility.Visible }));

		this._hasFileAttachmentContextKey = ChatContextKeys.hasFileAttachments.bindTo(contextKeyService);

		this.initSelectedModel();

		const contributedModelSessionType = derived(this, reader => {
			const resource = this._currentSessionResourceObservable.read(reader);
			return resource ? this.chatSessionsService.getChatSessionContribution(getChatSessionType(resource))?.modelSessionType?.(resource, reader) : undefined;
		});
		this._register(autorun(reader => {
			if (this.options.hostModelSelection) {
				return;
			}
			const target = contributedModelSessionType.read(reader);
			const resource = this._currentSessionResourceObservable.read(reader);
			if (resource && (target !== undefined || this.chatSessionsService.getChatSessionContribution(getChatSessionType(resource))?.modelSessionType)) {
				this.revalidateContributedModelPool();
			}
		}));

		this._register(this._onDidChangeCurrentChatMode.event(() => {
			this._modelSelectionController.ensureCurrentModelSupported();
		}));

		const updateAfterModelListChange = (reconcileSelection: boolean) => {
			const modelIdentifier = this._currentLanguageModel.get()?.identifier;
			const models = this.getModels();
			if (canLog(this.logService.getLevel(), LogLevel.Debug)) {
				const mergedModels = this.getAllMergedModels();
				const filteredModels = filterModelsForSession(models, this.getCurrentSessionType(), this.currentModeKind, this.location);
				const messageparts: string[] = [
					`resetting current language model due to model list change from ${modelIdentifier}`,
					`this._widget?.viewModel?.model.sessionResource = ${this._widget?.viewModel?.model.sessionResource?.toString()}`,
					`this.currentModeKind = ${this.currentModeKind}`,
					`this.getCurrentSessionType = ${this.getCurrentSessionType()}`,
					`this._currentSessionType = ${this._currentSessionType}`,
					`shouldResetOnModelListChange(modelIdentifier, models) = ${shouldResetOnModelListChange(modelIdentifier, models)}`,
					`vendors: ${this.languageModelsService.getVendors().map(v => v.vendor).join(', ')}`,
					`hiddenModelIds: ${this.languageModelsService.getHiddenModelIds().join(', ')}`,
					`model identifiers: ${models.map(m => m.identifier).join(', ')}`,
					`model target Session Types: ${models.map(m => m.metadata.targetChatSessionType || '').join(', ')}`,
					`model metadataid: ${models.map(m => m.metadata.id).join(', ')}`,
					`merged.model identifiers: ${mergedModels.map(m => m.identifier).join(', ')}`,
					`merged.model target Session Types: ${mergedModels.map(m => m.metadata.targetChatSessionType || '').join(', ')}`,
					`merged.model metadataid: ${mergedModels.map(m => m.metadata.id).join(', ')}`,
					`filtered.model identifiers: ${filteredModels.map(m => m.identifier).join(', ')}`,
					`filtered.model target Session Types: ${filteredModels.map(m => m.metadata.targetChatSessionType || '').join(', ')}`,
					`filtered.model metadataid: ${filteredModels.map(m => m.metadata.id).join(', ')}`,
				];
				if (this.getCurrentSessionType() !== SessionType.CopilotCLI) {
					const delegateSessionType = this.options.sessionTypePickerDelegate?.getActiveSessionProvider?.();
					if (delegateSessionType) {
						messageparts.push(`delegateSessionType = ${delegateSessionType}`);
					}
					const sessionResource = this._widget?.viewModel?.model.sessionResource;
					messageparts.push(`current session resource = ${sessionResource}`);
				}

				logChangesToStateModel(this._inputModel, messageparts.join(', '), undefined, undefined, this.logService);
			}
			if (reconcileSelection) {
				this._modelSelectionController.reconcileModelListChange(models);
			}
			// The available-model set changed: re-evaluate whether sending is
			// possible (a `requiresCustomModels` session may now have, or have
			// lost, its models).
			this._updateInputContentContextKeys();
		};
		this._register(this.languageModelsService.onDidChangeLanguageModels(() => updateAfterModelListChange(false)));
		this._register(this.languageModelsService.onDidChangeModelVisibility(() => updateAfterModelListChange(true)));

		this._register(this.onDidChangeCurrentChatMode(() => {
			this.accessibilityService.alert(this._currentModeObservable.get().label.get());
			if (this._inputEditor) {
				this._inputEditor.updateOptions({ ariaLabel: this._getAriaLabel() });
			}
			this.setImplicitContextEnablement();
		}));
		this._register(autorun(reader => {
			this._updateSelectedModel(this._currentLanguageModel.read(reader));
		}));
		this._register(autorun(r => {
			const mode = this._currentModeObservable.read(r);
			this.chatModeKindKey.set(mode.kind);
			this.chatModeNameKey.set(mode.name.read(r));
			if (this.options.suppressModePreferredModel || this.options.hostModelSelection) {
				return;
			}
			const models = mode.model?.read(r);
			const effort = mode.reasoningEffort?.read(r);
			this.applyModeModelPreference(models, effort);
		}));
		this._register(autorun(reader => {
			languageModelListChanged.read(reader);
			const preferences = this.getAgentModelPreferences(reader);
			const currentModel = this._currentLanguageModel.read(reader);
			if (preferences?.required && !this.options.hostModelSelection) {
				const models = this.getModels();
				if (!models.some(model => model.identifier === currentModel?.identifier)) {
					const preferred = resolveAgentModelPreference(preferences.models, models);
					if (preferred) {
						this.setCurrentLanguageModel(preferred, true, false);
						this.applyAgentReasoningEffort(preferred, this._currentModeObservable.read(reader).reasoningEffort?.read(reader));
					}
				}
			}
			this._updateInputContentContextKeys();
		}));

		this.registerChatModeValidation();
	}

	private setImplicitContextEnablement() {
		if (this.implicitContext && this.configurationService.getValue<boolean>('chat.implicitContext.suggestedContext')) {
			this.implicitContext.setEnabled(this._currentModeObservable.get().name.get().toLowerCase() === 'ask');
		}
	}

	public setIsWithinEditSession(inInsideDiff: boolean, isFilePartOfEditSession: boolean) {
		this.withinEditSessionKey.set(inInsideDiff);
		this.filePartOfEditSessionKey.set(isFilePartOfEditSession);
	}

	private getSelectedModelTarget(): string | undefined {
		// The same session type the model is validated against, including before a chat is bound.
		const sessionType = this.modelTargetSessionType;
		return sessionType && this.sessionTypeHasOwnModelPool(sessionType) ? sessionType : undefined;
	}

	/**
	 * True when the session type owns its own model pool (either declared via `requiresCustomModels`,
	 * or some registered model already targets it). Keeps storage keys stable before targeted models are published.
	 */
	private sessionTypeHasOwnModelPool(sessionType: string): boolean {
		return this.chatSessionsService.requiresCustomModelsForSessionType(sessionType)
			|| hasModelsTargetingSession(this.getAllMergedModels(), sessionType);
	}

	private initSelectedModel() {
		// Drop the per-editor configuration snapshot so the next read re-seeds
		// from the new (location, sessionType)-scoped storage bucket.
		this._modelConfigStore.clear();

		// The decision itself is reported structurally by `ChatModelSelectionDiagnostics`
		// (`event=initialize`), which carries the storage key, session and conversation already.
		const storedSelection = getStoredSelectedModel(this.storageService, this.location, this.getSelectedModelTarget());
		this._modelSelectionController.initialize(storedSelection);
	}

	public setEditing(enabled: boolean, editingSentRequest: ChatContextKeys.EditingRequestType | undefined) {
		this.currentlyEditingInputKey?.set(enabled);
		this.editingSentRequestKey?.set(editingSentRequest);
	}

	public switchModel(modelMetadata: Pick<ILanguageModelChatMetadata, 'vendor' | 'id' | 'family'>) {
		if (this.options.hostModelSelection) {
			this.options.hostModelSelection.switchModel(modelMetadata);
			return;
		}
		const models = this.getModels();
		const model = models.find(m => m.metadata.vendor === modelMetadata.vendor && m.metadata.id === modelMetadata.id && m.metadata.family === modelMetadata.family);
		if (model) {
			this.setCurrentLanguageModel(model, true);
		}
	}

	/**
	 * Switch to a model by its identifier. Returns true if a matching model
	 * was found and applied.
	 *
	 * The remembered profile preference is updated only when both
	 * `isUserAction` and `storeSelection` are true.
	 */
	public switchModelByIdentifier(identifier: string, storeSelection: boolean = false, isUserAction: boolean = false, configuration?: IStringDictionary<unknown>): boolean {
		const models = this.getModels();
		const model = models.find(m => m.identifier === identifier);
		if (model) {
			this.restoreModelConfiguration(identifier, configuration, false);
			if (isUserAction) {
				this.setCurrentLanguageModel(model, true, storeSelection);
			} else {
				this._applyProgrammaticLanguageModel(model);
			}
			return true;
		}
		return false;
	}

	public switchModelByQualifiedName(qualifiedModelNames: readonly string[], reasoningEffort?: string): boolean {
		const model = resolveAgentModelPreference(qualifiedModelNames, this.getModels());
		if (model) {
			this.applyAgentReasoningEffort(model, reasoningEffort);
			this._applyProgrammaticLanguageModel(model);
			return true;
		}
		this.logService.warn(`[chat] None of the models "${qualifiedModelNames.join(', ')}" found. Use a model ID or "<name> (<vendor>)", e.g. "GPT-4o (copilot)".`);
		return false;
	}

	private applyModeModelPreference(models: readonly string[] | undefined, effort: string | undefined): void {
		if (models) {
			this.switchModelByQualifiedName(models, effort);
		} else if (effort) {
			const model = this._currentLanguageModel.read(undefined);
			if (model) {
				this.applyAgentReasoningEffort(model, effort);
			}
		}
	}

	private applyAgentReasoningEffort(model: ILanguageModelChatMetadataAndIdentifier, effort: string | undefined): void {
		const configuration = resolveAgentReasoningEffort(effort, model.metadata);
		if (configuration) {
			this.restoreModelConfiguration(model.identifier, configuration, false);
		}
	}

	public requestModelByIdentifier(identifier: string, configuration?: IStringDictionary<unknown>): Promise<boolean> {
		this.restoreModelConfiguration(identifier, configuration, false);
		return this._requestProgrammaticLanguageModel(() => this.getModels().find(model => model.identifier === identifier));
	}

	public requestModelByQualifiedName(qualifiedModelNames: readonly string[]): Promise<boolean> {
		return this._requestProgrammaticLanguageModel(() => resolveAgentModelPreference(qualifiedModelNames, this.getModels()));
	}

	get hasPendingProgrammaticModelSelection(): boolean {
		return !this.options.hostModelSelection && this._modelSelectionController.hasPendingProgrammaticSelection();
	}


	public switchToNextModel(): void {
		if (this.options.hostModelSelection) {
			this.options.hostModelSelection.switchToNextModel();
			return;
		}
		const nextModel = getNextModelInCycle(this.getModels(), this._currentLanguageModel.get()?.identifier);
		if (nextModel) {
			this.setCurrentLanguageModel(nextModel, true);
		}
	}

	public switchToNextPinnedModel(): void {
		if (this.options.hostModelSelection) {
			this.options.hostModelSelection.switchToNextPinnedModel();
			return;
		}
		const nextModel = getNextModelInCycle(this.getModels(), this._currentLanguageModel.get()?.identifier, this.languageModelsService.getPinnedModelIds());
		if (nextModel) {
			this.setCurrentLanguageModel(nextModel, true);
		}
	}

	/** Exact desktop picker owned by this input; combined phone sheets have no search contract. */
	public getModelPickerControl(): ReturnType<ModelPickerActionItem['getModelPickerControl']> {
		return this.chatPhoneInputPresenter.enabled.get() ? undefined : this.modelWidget?.getModelPickerControl();
	}

	public openModelPicker(): void {
		if (this.options.hostModelSelection) {
			this.options.hostModelSelection.openPicker();
			return;
		}
		if (this.chatPhoneInputPresenter.enabled.get()) {
			this._showCombinedPhonePickerSheet('model');
			return;
		}
		this.modelWidget?.show();
	}

	/** The Agent Host mode or permissions picker in the input toolbar, if it is rendered. */
	public getAgentHostPicker(property: SessionConfigKey.Mode | SessionConfigKey.AutoApprove): Pick<AgentHostChatInputPicker, 'triggerElement' | 'menuElement' | 'combinesPermissions' | 'showSection' | 'hideMenu'> | undefined {
		const picker = this.agentHostPickers.get(property);
		return picker?.triggerElement?.isConnected ? picker : undefined;
	}

	public get isAgentPickerInAttachContextMenu(): boolean {
		return this._agentPickerInAttachContext.get() && !!this.getModePickerAction();
	}

	private getModePickerAction(): MenuItemAction | undefined {
		return this.modePickerMenu?.getActions({ shouldForwardArgs: true })
			.flatMap(([, actions]) => actions)
			.find((action): action is MenuItemAction => action.id === OpenModePickerAction.ID && action instanceof MenuItemAction);
	}

	private bindAgentPickerPlacement(): IDisposable {
		return bindContextKey(ChatContextKeys.agentPickerInAttachContext, this.contextKeyService, reader => {
			const inAttachContext = this._agentPickerInAttachContext.read(reader);
			if (inAttachContext && this.modeWidget?.isFocused()) {
				this.focus();
			}
			return inAttachContext;
		});
	}

	public openModePicker(anchor?: HTMLElement): void {
		if (this.chatPhoneInputPresenter.enabled.get()) {
			this._showCombinedPhonePickerSheet('mode');
			return;
		}
		if (this.modeWidget?.isConnected) {
			this.modeWidget.show(anchor ?? (this.isAgentPickerInAttachContextMenu ? this.attachContextButtonElement : undefined));
		} else {
			const action = this.getModePickerAction();
			if (!action) {
				return;
			}
			const picker = this.instantiationService.createInstance(ModePickerActionItem, action, this._createModePickerDelegate(), {
				compact: constObservable(false),
				actionContext: this._widget ? { widget: this._widget } : undefined,
				getOverflowAnchor: () => this.inputActionsToolbar.getElement(),
			});
			this.overflowPickerWidget.value = picker;
			picker.render(dom.$('.chat-overflow-picker-item'));
			picker.show(anchor ?? this.attachContextButtonElement ?? this.inputActionsToolbar.getElement());
		}
	}

	private _showCombinedPhonePickerSheet(initialSection: 'mode' | 'model'): void {
		const target = this.inputActionsToolbar.getElement();
		this.chatPhoneInputPresenter
			.showCombinedModeAndModelSheet(target, {
				kind: 'delegates',
				initialSection,
				modeDelegate: this._createModePickerDelegate(),
				modelDelegate: this._createModelPickerDelegate(),
			})
			.catch(err => this.logService.error('[ChatInputPart] phone picker sheet failed', err));
	}

	private _createModelPickerDelegate(): IModelPickerDelegate {
		return {
			currentModel: this._currentLanguageModel,
			setModel: (model: ILanguageModelChatMetadataAndIdentifier) => {
				const previousModelIdentifier = this._currentLanguageModel.get()?.identifier;
				this.setCurrentLanguageModel(model, true, !this.options.suppressModelPersistence && !this.options.hostModelSelection);
				if (didExplicitlySwitchChatPetModel(previousModelIdentifier, model.identifier)) {
					this.chatPetService.unlockAchievement(ChatPetAchievementIds.ModelSwitch);
				}
				this.renderAttachedContext();
			},
			setModelProgrammatically: (model: ILanguageModelChatMetadataAndIdentifier) => {
				// Not stored: the pick it stands in for is, and is presented the same way when restored.
				this._modelSelectionController.applyEquivalentSelection(model);
				this.renderAttachedContext();
			},
			getModels: () => this.getModels(),
			getAgentModelPreferences: () => this.getAgentModelPreferences(),
			getChatSessionId: () => {
				const resource = this._widget?.viewModel?.sessionResource;
				return resource ? getChatSessionTelemetryContext(resource).chatSessionId : undefined;
			},
			getAgentSessionId: () => {
				const resource = this._widget?.viewModel?.sessionResource;
				return resource ? getChatSessionTelemetryIds(resource, this.agentHostConnectionsService).agentSessionId : undefined;
			},
			getProvider: () => getAgentHostProviderForTelemetry(this.getCurrentSessionType(), this.chatSessionsService),
			getSessionType: () => this.modelTargetSessionType,
			isCacheWarm: () => (this._widget?.viewModel?.model.getRequests().length ?? 0) > 0,
			getPresentationOptions: () => this._getModelPickerPresentationOptions(),
			// Inline chat, editor or terminal, offers no Copilot Fusion effort level: the host runs Fusion at its fast tier there.
			modelConfiguration: this.location === ChatAgentLocation.EditorInline || this.location === ChatAgentLocation.Terminal
				? withoutFusionEffortLevel(this._modelConfigStore, modelId => this.languageModelsService.lookupLanguageModel(modelId))
				: this._modelConfigStore,
		};
	}

	private _getModelPickerPresentationOptions(): IModelPickerPresentationOptions {
		const sessionType = this.getCurrentSessionType();
		const useRichPicker = !sessionType || sessionType === localChatSessionType || isAgentHostTarget(sessionType);
		return {
			showManageModelsAction: useRichPicker,
			showUnavailableFeatured: useRichPicker && !this.getAgentModelPreferences()?.required,
			showAutoModel: this._showAutoModel(),
			showModelIcon: this.options.isSessionsWindow || !this._usesHarnessProviderIcon(),
		};
	}

	private _usesHarnessProviderIcon(): boolean {
		const sessionType = this.getCurrentSessionType();
		return sessionType === SessionType.Codex
			|| sessionType === SessionType.AgentHostClaude
			|| sessionType === SessionType.AgentHostCodex;
	}

	/**
	 * Returns this editor's snapshot of the given model's configuration (e.g.
	 * context size, thinking effort), scoped to this editor rather than the
	 * profile-global value. Delegates to {@link ChatModelConfigurationStore}.
	 * See issue #320393.
	 */
	getModelConfiguration(modelId: string): IStringDictionary<unknown> | undefined {
		return this._modelConfigStore.getModelConfiguration(modelId);
	}

	/**
	 * Restores a model's configuration captured in a session's persisted input
	 * state. Called when the selected model is restored from session history so
	 * the configuration follows the model through the same resolution hierarchy.
	 * No-op for sessions that pre-date configuration capture (no value stored).
	 */
	private restoreModelConfiguration(modelId: string, modelConfiguration: IStringDictionary<unknown> | undefined, persist = true): void {
		if (modelConfiguration) {
			this._modelConfigStore.restoreModelConfiguration(modelId, modelConfiguration, persist);
		}
	}

	private getModelConfigurationStorageKey(): string {
		const sessionType = this._currentSessionType;
		if (sessionType && this.sessionTypeHasOwnModelPool(sessionType)) {
			return `chat.modelConfiguration.${this.location}.${sessionType}`;
		}
		return `chat.modelConfiguration.${this.location}`;
	}

	private _createModePickerDelegate(): IModePickerDelegate {
		return {
			currentMode: this._currentModeObservable,
			currentChatModes: this._currentChatModesObservable,
			sessionResource: () => this._widget?.viewModel?.sessionResource,
			supportsAttachContext: !this.environmentService.isSessionsWindow && !this.options.isSessionsWindow && !this.inline && this.location === ChatAgentLocation.Chat,
			// Direct setter for hosts that embed `ChatInputPart` without
			// registering an `IChatWidget` (e.g. the automations dialog).
			// The picker only calls this when `sessionResource()` is
			// `undefined`; real chat widgets keep the command path.
			setMode: (mode: IChatMode) => this.setChatMode2(mode, true),
			customAgentTarget: () => {
				const sessionResource = this._widget?.viewModel?.model.sessionResource;
				return (sessionResource && this.chatSessionsService.getCustomAgentTargetForSessionType(getChatSessionType(sessionResource))) ?? Target.Undefined;
			},
		};
	}

	public openPermissionPicker(): void {
		this.permissionWidget?.show();
	}

	public setPermissionLevel(level: ChatPermissionLevel): void {
		level = this.getPermittedPermissionLevel(level);
		this._currentPermissionLevel.set(level, undefined);
		this.permissionLevelKey.set(level);
		this.permissionWidget?.refresh();
		const sessionResource = this.getCurrentSessionResource();
		if (sessionResource) {
			this.chatSessionsService.setSessionOption(sessionResource, PERMISSION_LEVEL_OPTION_ID, level);
		}
		// Log first so the upcoming _syncInputStateToModel write can be attributed
		// to a permission-level change (which also indirectly writes selectedModel).
		logChangesToStateModel(this._inputModel, `setPermissionLevel -> _syncInputStateToModel (level=${level}, currentLanguageModel=${this._currentLanguageModel.get()?.identifier}) in ${this._currentSessionKey}`, undefined, undefined, this.logService);
		this._syncInputStateToModel();
	}

	private getDefaultPermissionLevel(): ChatPermissionLevel {
		const level = this.configurationService.getValue<string>(ChatConfiguration.DefaultPermissionLevel);
		return isChatPermissionLevel(level) ? level : ChatPermissionLevel.Default;
	}

	private getPermittedPermissionLevel(level: ChatPermissionLevel): ChatPermissionLevel {
		if (isAutoApproveValuePolicyRestricted(level, isAutoApprovePolicyRestricted(this.configurationService))) {
			return ChatPermissionLevel.Default;
		}
		return level;
	}

	public openSessionTargetPicker(): void {
		this.sessionTargetWidget?.show();
	}

	/**
	 * Picks a session type in the session target picker, as if the user selected it.
	 * @param options.openPicker Then opens the picker, so the user sees where session
	 * types are picked. After a switch, it opens once the new session rendered it.
	 * @returns `switched` when it started a session of that type, `selected` when
	 * the type was already selected, or `undefined` when the picker does not offer it.
	 */
	public selectSessionTarget(type: AgentSessionTarget, options?: { readonly openPicker?: boolean }): 'switched' | 'selected' | undefined {
		const result = this.sessionTargetWidget?.selectSessionType(type);
		if (options?.openPicker) {
			if (result === 'switched') {
				this.sessionTargetPickerOpeningUntil = Date.now() + SESSION_TARGET_PICKER_RENDER_TIMEOUT;
				const opening = this.sessionTargetPickerOpening.value = new RunOnceScheduler(() => this.openSessionTargetPicker(), SESSION_TARGET_PICKER_RENDER_TIMEOUT);
				opening.schedule();
			} else {
				this.openSessionTargetPicker();
			}
		}
		return result;
	}

	/**
	 * The toolbar rendered the session target picker again, which closes it. After
	 * a switch, it opens once the toolbar settles, and opens again when the toolbar
	 * closes it shortly after, unless the user closed it.
	 */
	private reopenSessionTargetPickerAfterRender(): void {
		const opening = this.sessionTargetPickerOpening.value;
		if (!opening) {
			return;
		}
		if (Date.now() > this.sessionTargetPickerOpeningUntil) {
			this.sessionTargetPickerOpening.clear();
		} else if (opening.isScheduled() || this.actionWidgetService.isVisible) {
			opening.schedule(SESSION_TARGET_PICKER_SETTLE_DELAY);
		}
	}

	public openDelegationPicker(): void {
		this.delegationWidget?.show();
	}

	public openChatSessionPicker(): void {
		// Open the first available picker widget
		const firstWidget = this.chatSessionPickerWidgets?.values()?.next().value;
		firstWidget?.show();
	}

	/**
	 * Create picker widgets for all option groups available for the current session type.
	 */
	private createChatSessionPickerWidgets(action: MenuItemAction, pickerOptions?: IChatInputPickerOptions): ChatSessionPickerActionItem[] {
		this._lastSessionPickerAction = action;
		this._lastSessionPickerOptions = pickerOptions;

		const sessionResource = this.getCurrentSessionResource();
		const visibleOptionGroups = this.getVisibleOptionGroupsModeAndUpdateContextKeys(sessionResource);
		if (!visibleOptionGroups.length) {
			return [];
		}

		const effectiveSessionType = this.getEffectiveSessionType(sessionResource);
		if (!effectiveSessionType) {
			return [];
		}

		this.chatSessionPickerWidgets.clearAndDisposeAll();

		const widgets: ChatSessionPickerActionItem[] = [];
		for (const optionGroup of visibleOptionGroups) {
			const initialItem = this.getCurrentOptionForGroup(optionGroup.id);
			const initialState = { group: optionGroup, item: initialItem };

			// Create delegate for this option group
			const itemDelegate: IChatSessionPickerDelegate = {
				getCurrentOption: () => this.getCurrentOptionForGroup(optionGroup.id),
				onDidChangeOption: this.getOrCreateOptionEmitter(optionGroup.id).event,
				setOption: (option: IChatSessionProviderOptionItem) => {
					// Update context key for this option group
					this.updateOptionContextKey(optionGroup.id, option.id);
					this.getOrCreateOptionEmitter(optionGroup.id).fire(option);

					// Notify session if we have one (not in welcome view before session creation)
					const sessionResource = this._widget?.viewModel?.model.sessionResource;
					if (sessionResource) {
						this.chatSessionsService.setSessionOption(sessionResource, optionGroup.id, option);
					}

					// Refresh pickers to re-evaluate visibility of other option groups
					this.refreshChatSessionPickers();
				},
				getOptionGroup: () => {
					const groups = this.chatSessionsService.getOptionGroupsForSessionType(effectiveSessionType);
					return groups?.find(g => g.id === optionGroup.id);
				},
				getSessionResource: () => {
					return this._widget?.viewModel?.model.sessionResource;
				}
			};

			const widget = this.instantiationService.createInstance(ChatSessionPickerActionItem, action, initialState, itemDelegate, pickerOptions);
			this.chatSessionPickerWidgets.set(optionGroup.id, widget);
			widgets.push(widget);
		}

		return widgets;
	}

	/**
	 * Set the input model reference for syncing input state
	 *
	 * Note: We have a cyclic ref between ChatInputPart and ChatWidget,
	 * When we invoke setInputModel, the property _widget is not set. Hence we don't have the SessionResource.
	 * As a result, in this method when syncFromModel is called, the model state is not applied to the UI.
	 * Instead, the defaults are computed and the model is updated with default values. Thereby blowing away model information.
	 * Setting Widget and then calling this doesn't work either because the widget also relies on ChatInputPart (hence cyclic ref).
	 * Solution is to pass the SessionResource as an argument to this method.
	*/
	setInputModel(model: IInputModel, chatSessionIsEmpty: boolean, forSessionResource: URI): void {
		const conversationChanged = !!this._inputModelSessionResource && !isEqual(this._inputModelSessionResource, forSessionResource);
		// Pass the OUTGOING session's input state as oldState so we can see what
		// model the previous session was holding right before we swap it out.
		logChangesToStateModel(this._inputModel, `setInputModel for ${forSessionResource.toString()} (chatSessionIsEmpty=${chatSessionIsEmpty}, outgoing._inputModel=${this._inputModel ? 'present' : 'undefined'})`, model.state.get(), this._inputModel?.state.get(), this.logService);
		// Flush current state to the outgoing model before switching,
		// so it preserves the latest permission level and other picker state.
		if (this._inputModel) {
			logChangesToStateModel(this._inputModel, `[FLUSH-PRE] setInputModel pre-flush boundInputModelSession=${this._inputModelSessionResource?.toString()} widgetSession=${this._currentSessionKey} incoming=${forSessionResource.toString()}`, undefined, this._inputModel.state.get(), this.logService);
			this._syncInputStateToModel();
		}
		if (conversationChanged) {
			this._modelConfigStore.clear();
		}

		this._currentSessionType = getChatSessionType(forSessionResource);
		// The incoming chat model lands with the view model change; drop the outgoing one now so
		// session-scoped notices are never judged against the model this input is letting go of.
		this._currentSessionModelObservable.set(undefined, undefined);
		this._inputModel = model;
		this._inputModelSessionResource = forSessionResource;
		this._modelSyncDisposables.clear();
		const chatModes = this.chatModeService.createModes(forSessionResource);
		this._currentChatModes.value = chatModes;
		this._currentChatModesObservable.set(chatModes, undefined);
		this.selectedToolsModel.resetSessionEnablementState();
		this._chatSessionIsEmpty = isNewConversation(forSessionResource, chatSessionIsEmpty);
		// A session that was just opened starts with no explicit in-conversation model
		// pick, so the configured default (e.g. enterprise policy) is again allowed
		// to win for a new empty conversation.
		// Compute the model-selection decisions for this session switch. They are applied while the
		// input and view model finish wiring together, then cleared in the view-model-change finally.
		const ownsPool = !!this._currentSessionType && this.sessionTypeHasOwnModelPool(this._currentSessionType);
		const hadIncomingModel = !!model.state.get()?.selectedModel;
		this._modelSelectionController.beginConversationSwitch();
		this._restorePerTypeModel = shouldRestorePerTypeModelOnSessionSwitch(this._chatSessionIsEmpty, ownsPool, hadIncomingModel);

		if (this._chatSessionIsEmpty) {
			const persistedState = model.state.get() ? undefined : this._getPersistedEmptyInputState(conversationChanged);
			if (persistedState) {
				model.setState(persistedState);
				this._syncFromModel(persistedState, forSessionResource);
			}
			this._setEmptyModelState();

			// The default mode setting may be registered asynchronously by TAS,
			// and custom modes (like Plan) load asynchronously from prompt files.
			// Re-apply when either becomes available.
			this._modelSyncDisposables.add(this.configurationService.onDidChangeConfiguration(e => {
				if (this._chatSessionIsEmpty && e.affectsConfiguration(ChatConfiguration.DefaultNewSessionMode)) {
					this._setEmptyModelState();
				}
			}));
			this._modelSyncDisposables.add(this._currentChatModesObservable.get().onDidChange(() => {
				if (this._chatSessionIsEmpty) {
					this._setEmptyModelState();
				}
			}));
		}

		// [AUTORUN-REG] Log the moment the model->view autorun is registered, so we can see
		// whether widget.viewModel still points at the OUTGOING session at registration time
		// (which would cause the very first run to be flagged stale and skipped).
		const widgetViewModelSession = this._widget?.viewModel?.model.sessionResource;
		const isStaleAtRegistration = !!widgetViewModelSession && !isEqual(widgetViewModelSession, forSessionResource);
		logChangesToStateModel(this._inputModel, `[AUTORUN-REG] registering model->view autorun for ${forSessionResource.toString()}, widgetSession=${this._currentSessionKey}, widgetViewModelSession=${widgetViewModelSession?.toString()}, isStaleAtRegistration=${isStaleAtRegistration}, model.state.selectedModel=${model.state.get()?.selectedModel?.identifier}, _currentLanguageModel=${this._currentLanguageModel.get()?.identifier}`, undefined, undefined, this.logService);

		// Observe changes from model and sync to view
		this._modelSyncDisposables.add(autorun(reader => {
			let state = model.state.read(reader);
			let message = `syncing from model for ${forSessionResource.toString()} in ${this._currentSessionKey}`;
			if (!state && this._chatSessionIsEmpty) {
				state = this._getPersistedEmptyInputState(conversationChanged);
				message = `syncing from empty input state for ${forSessionResource.toString()}`;
				if (state) {
					const resolved = this.resolveDraftModel(state.selectedModel, this._currentSessionType, false);
					if (resolved.changed) {
						state = { ...state, selectedModel: resolved.model, modelConfiguration: undefined };
					}
				}
			}
			// Detect autorun firing for a session that is no longer the widget's
			// active session - indicates a late/stale model.state.read() landed for
			// the outgoing session.
			const widgetSessionResource = this._widget?.viewModel?.model.sessionResource;
			const isStaleSession =
				!!this._inputModelSessionResource && !isEqual(this._inputModelSessionResource, forSessionResource);
			if (isStaleSession) {
				message = `[STALE-SESSION-AUTORUN] ${message} (widget now on ${widgetSessionResource?.toString()}, ${this._inputModelSessionResource?.toString()}, ${forSessionResource.toString()} is old)`;
			}
			// Untracked read: we only want a snapshot for the log, not a dependency
			// that would re-trigger this autorun.
			const prevState = this._inputModel?.state.read(undefined);
			logChangesToStateModel(this._inputModel, message, state, prevState, this.logService);

			// A stale autorun must NOT write the outgoing session's model into the
			// shared _currentLanguageModel — doing so overwrites the active session's
			// selection (e.g. flips it to Auto). The active session has its own autorun
			// that syncs the correct model.
			if (isStaleSession) {
				return;
			}
			this._syncFromModel(state, forSessionResource);
		}));
		if (conversationChanged) {
			this._modelConfigStore.notifyConversationChanged();
		}
	}

	private _getPersistedEmptyInputState(inheritModelConfiguration = false): IChatModelInputState | undefined {
		let state = this._emptyInputState.read(undefined);
		if (!state) {
			return undefined;
		}

		const persistedAttachments = this._emptyInputAttachments.read(undefined);
		state = {
			...state,
			attachments: persistedAttachments.length > 0 ? persistedAttachments : state.attachments,
		};

		const resolved = this.resolveDraftModel(state.selectedModel, this._currentSessionType, true);
		if (resolved.changed) {
			state = { ...state, selectedModel: resolved.model, modelConfiguration: undefined };
		}
		if (inheritModelConfiguration && isAutoLanguageModel(state.selectedModel)) {
			state = { ...state, modelConfiguration: inheritAutoTierConfiguration(state.modelConfiguration) };
		}

		return state;
	}

	private _setEmptyModelState() {
		logChangesToStateModel(this._inputModel, `setting empty model state for ${this._widget?.viewModel?.sessionResource.toString()} in ${this._currentSessionKey}`, undefined, undefined, this.logService);
		const currentLevel = this._inputModel?.state?.get()?.permissionLevel;
		if (currentLevel === undefined || !isChatPermissionLevel(currentLevel)) {
			this.setPermissionLevel(this.getDefaultPermissionLevel());
		}

		if (this.entitlementService.anonymous) {
			// Be deterministic for anonymous users to support
			// agentic flows with default model.
			this.setChatMode(ChatModeKind.Agent, false);
			this._modelSelectionController.ensureCurrentModelSupported();
			return;
		}

		const rawDefaultMode = this.configurationService.getValue<string>(ChatConfiguration.DefaultNewSessionMode);
		if (typeof rawDefaultMode === 'string') {
			const defaultMode = rawDefaultMode.trim();
			if (defaultMode) {
				const defaultModeLower = defaultMode.toLowerCase();
				const modes = this._currentChatModesObservable.get();
				const resolved = modes.findModeById(defaultMode)
					?? modes.findModeByName(defaultMode)
					?? modes.custom.find(m => m.name.get().toLowerCase() === defaultModeLower);
				if (resolved) {
					this.logService.trace(`[ChatInputPart] Applying default mode from setting: ${defaultMode} -> ${resolved.id}`);
					this.setChatMode(resolved.id, false);
					this._modelSelectionController.ensureCurrentModelSupported();
				}
			}
		}
	}

	/**
	 * Sync from model to view (when model state changes)
	 */
	private _syncFromModel(state: IChatModelInputState | undefined, forSessionResource: URI): void {
		// Prevent circular updates
		if (this._isSyncingToOrFromInputModel) {
			return;
		}

		try {
			this._isSyncingToOrFromInputModel = true;

			// Sync mode
			if (state) {
				const currentMode = this._currentModeObservable.get();
				if (currentMode.id !== state.mode.id) {
					this.setChatMode(state.mode.id, false);
				}
			}

			// Sync selected model - validate it belongs to the current session's model pool
			if (state?.selectedModel) {
				const sessionType = getChatSessionType(forSessionResource);
				this._modelSelectionController.syncFromConversationState(state.selectedModel, state.modelConfiguration, sessionType, forSessionResource.toString(), state.origin === ChatInputStateOrigin.Remote, this._restoreReasonFor(state.selectedModel), state.modelConfigurationIsTransient);
			} else if (state) {
				// state exists but state.selectedModel is undefined - sync is a NO-OP,
				// but record it so we can see when a session's persisted state lost its model.
				this._modelSelectionDiagnostics.report('conversation-state-without-model', {
					conversation: forSessionResource.toString(),
					currentModel: this._currentLanguageModel.get()?.identifier,
				});
			}

			// Sync attachments
			const currentAttachments = this._attachmentModel.attachments;
			if (!state) {
				this._attachmentModel.clear();
			} else if (!arraysEqual(currentAttachments, state.attachments)) {
				this._attachmentModel.clearAndSetContext(...state.attachments);
			}

			// Sync input text
			if (this._inputEditor) {
				this._inputEditor.setValue(state?.inputText || '');
				if (state?.selections.length) {
					this._inputEditor.setSelections(state.selections);
				}
			}

			// Sync permission level (skip if global auto-approve is on, so the picker stays unchanged)
			if (!this.configurationService.getValue<boolean>(ChatConfiguration.GlobalAutoApprove)) {
				const targetLevel = this.getPermittedPermissionLevel(state?.permissionLevel ?? ChatPermissionLevel.Default);
				if (this._currentPermissionLevel.get() !== targetLevel) {
					this._currentPermissionLevel.set(targetLevel, undefined);
					this.permissionLevelKey.set(targetLevel);
					this.permissionWidget?.refresh();
				}
			}

			if (state) {
				this._widget?.contribs.forEach(contrib => {
					contrib.setInputState?.(state.contrib);
				});
			}
		} finally {
			this._isSyncingToOrFromInputModel = false;
			this._syncTextDebounced.cancel();
		}
	}

	/**
	 * Sync current input state to the input model
	 */
	private _syncInputStateToModel(storeMode = false): void {
		if (this._isSyncingToOrFromInputModel) {
			return;
		}

		this._isSyncingToOrFromInputModel = true;
		const state = this.getCurrentInputState();
		const savedMode = this._getSavedAgentHostMode();
		if (!storeMode && savedMode) {
			state.mode = savedMode;
		}
		if (this._chatSessionIsEmpty) {
			this._emptyInputState.set(state, undefined);
		}
		// Pass the actual newState and the previous state so model-identifier
		// transitions (including transitions to/from undefined) are visible.
		const prevState = this._inputModel?.state.get();
		logChangesToStateModel(this._inputModel, `_syncInputStateToModel boundInputModelSession=${this._inputModelSessionResource?.toString()} widgetSession=${this._currentSessionKey} mismatch=${this._inputModelSessionResource?.toString() !== this._currentSessionKey}`, state, prevState, this.logService);
		this._inputModel?.setState(state);
		this._isSyncingToOrFromInputModel = false;

		// Some picker label changed size; re-evaluate toolbar overflow
		queueMicrotask(() => (this.inlineInputToolbars ? this.secondaryToolbar : this.inputActionsToolbar)?.relayout());
	}

	/**
	 * Flush the current input state to the bound input model. Use this before
	 * the host releases its model reference (e.g. on session switch) to ensure
	 * an unsent draft is captured by `willDisposeModel` persistence.
	 */
	public flushInputStateToModel(): void {
		if (this._inputModel) {
			this._syncInputStateToModel();
		}
	}

	private _updateSelectedModel(model: ILanguageModelChatMetadataAndIdentifier | undefined): void {
		this.chatModelIdKey.set(model?.metadata.id.toLowerCase() ?? '');
		this.contextUsageWidget?.setSelectedModel(model?.identifier);
		if (model?.metadata.name && model.identifier !== this._lastAnnouncedModelId) {
			this._lastAnnouncedModelId = model.identifier;
			this.accessibilityService.alert(model.metadata.name);
		}
		this._inputEditor?.updateOptions({ ariaLabel: this._getAriaLabel() });
	}

	public setCurrentLanguageModel(model: ILanguageModelChatMetadataAndIdentifier, isUserAction = false, storeSelection: boolean = isUserAction) {
		const policyError = getAgentModelPolicyError(this.getAgentModelPreferences(), model.identifier, this.getModels());
		if (isUserAction && policyError) {
			this.logService.warn('[ChatInputPart] Rejected model selection outside the selected agent model list');
			throw new Error(policyError);
		}
		if (isUserAction) {
			this._modelSelectionRevision++;
		}
		const persistSelection = isUserAction && storeSelection;
		this._modelSelectionDiagnostics.report('set-model', {
			model: model.identifier,
			isUserAction,
			persistSelection,
			available: this.getModels().length,
		}, 'info');
		const apply = () => {
			if (this.cachedWidth) {
				this.layout(this.cachedWidth);
			}
			this._syncInputStateToModel();
		};
		this._modelSelectionController.applySelection(model, apply, isUserAction);
		// Not in `apply`, which is skipped when the picker shows an equivalent in place of this model.
		if (persistSelection) {
			storeSelectedModel(this.storageService, this.location, this.getSelectedModelTarget(), model.identifier);
		}
	}

	private _applyProgrammaticLanguageModel(model: ILanguageModelChatMetadataAndIdentifier): void {
		this._modelSelectionController.applyProgrammaticSelection(model);
	}

	private _requestProgrammaticLanguageModel(resolveModel: () => ILanguageModelChatMetadataAndIdentifier | undefined): Promise<boolean> {
		const result = this._modelSelectionController.requestProgrammaticSelection(
			resolveModel,
			this._inputModelSessionResource?.toString(),
		);
		this._updateInputContentContextKeys();
		void result.finally(() => this._updateInputContentContextKeys());
		return result;
	}

	/**
	 * By ID- prefer this method
	 */
	setChatMode(mode: ChatModeKind | string, storeSelection = true, isUserInitiated = false): void {
		if (!this.options.supportsChangingModes) {
			return;
		}

		const modes = this._currentChatModesObservable.get();
		let mode2 = modes.findModeById(mode) ??
			modes.findModeByName(mode) ??
			modes.findModeById(ChatModeKind.Agent) ??
			ChatMode.Ask;
		if (!this.isManagedSettingsRefreshBlocked) {
			if (mode2.kind === ChatModeKind.Agent && !this.configurationService.getValue<boolean>(ChatConfiguration.AgentEnabled)) {
				mode2 = modes.custom.find(mode => mode.kind === ChatModeKind.Ask) ?? ChatMode.Ask;
			} else if (mode2.id === ChatMode.Ask.id) {
				mode2 = modes.custom.find(mode => mode.kind === ChatModeKind.Ask) ?? mode2;
			}
		}
		this.setChatMode2(mode2, storeSelection, isUserInitiated);
	}

	private setChatMode2(mode: IChatMode, storeSelection = true, isUserInitiated = false): void {
		if (!this.options.supportsChangingModes) {
			return;
		}

		this._currentModeObservable.set(mode, undefined);
		this._onDidChangeCurrentChatMode.fire({ isUserInitiated });

		if (storeSelection) {
			// Sync to model (mode is now persisted in the model's input state)
			// Log first so the upcoming _syncInputStateToModel write can be attributed
			// to a mode change.
			logChangesToStateModel(this._inputModel, `setChatMode2 -> _syncInputStateToModel (mode=${mode.id}, storeSelection=${storeSelection}, isUserInitiated=${isUserInitiated}, currentLanguageModel=${this._currentLanguageModel.get()?.identifier}) in ${this._currentSessionKey}`, undefined, undefined, this.logService);
			this._syncInputStateToModel(true);
		}
	}

	/**
	 * Get all models merged from live and cache, without session/mode filtering.
	 * This is the canonical source for the full model pool, including cached models
	 * that bridge startup races when live models haven't loaded yet.
	 *
	 * Read for every row of the model picker, so the merge is kept until one of its inputs
	 * changes. Returns a fresh array, which callers may sort or filter in place.
	 */
	private getAllMergedModels(): ILanguageModelChatMetadataAndIdentifier[] {
		const contributedVendors = new Set(this.languageModelsService.getVendors().map(v => v.vendor));
		// Context keys decide which vendors are contributed, and they change without a model event.
		const vendors = [...contributedVendors].join('\n');
		if (this._mergedModels?.vendors !== vendors) {
			this._mergedModels = { vendors, models: this.computeMergedModels(contributedVendors) };
		}
		return [...this._mergedModels.models];
	}

	private computeMergedModels(contributedVendors: Set<string>): ILanguageModelChatMetadataAndIdentifier[] {
		const cachedModels = this.storageService.getObject<ILanguageModelChatMetadataAndIdentifier[]>(CachedLanguageModelsKey, StorageScope.APPLICATION, []);
		const liveModels = this.languageModelsService.getLanguageModelIds()
			.map(modelId => ({ identifier: modelId, metadata: this.languageModelsService.lookupLanguageModel(modelId)! }));

		const resolvedVendors = new Set<string>();
		for (const v of contributedVendors) {
			if (this.languageModelsService.hasResolvedVendor(v)) {
				resolvedVendors.add(v);
			}
		}
		const models = mergeModelsWithCache(liveModels, cachedModels, contributedVendors, resolvedVendors);
		// Persist whenever we have any authoritative information — either live
		// models, or at least one resolved vendor (so cache eviction sticks).
		if (liveModels.length > 0 || resolvedVendors.size > 0) {
			this.storageService.store(CachedLanguageModelsKey, models, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		return models;
	}

	private getModels(): ILanguageModelChatMetadataAndIdentifier[] {
		return this.getModelsForSessionType(this.getCurrentSessionType());
	}

	private getAgentModelPreferences(reader?: IReader): IAgentModelPreferences | undefined {
		const mode = reader ? this._currentModeObservable.read(reader) : this._currentModeObservable.get();
		const models = reader ? mode.model?.read(reader) : mode.model?.get();
		const policy = reader ? mode.modelPolicy?.read(reader) : mode.modelPolicy?.get();
		const uri = reader ? mode.uri?.read(reader) : mode.uri?.get();
		const name = reader ? mode.name.read(reader) : mode.name.get();
		return models?.length ? { models, required: policy === 'required', source: uri ? { name, uri } : undefined } : undefined;
	}

	/**
	 * True when the current session type can fall back to the synthetic "Auto"
	 * model. Defaults to `true` when no session type is set. See
	 * {@link hasNoAvailableModel} for the "nothing to send with" state, which
	 * additionally requires an empty model list.
	 */
	private _showAutoModel(): boolean {
		if (this.getAgentModelPreferences()?.required) {
			return false;
		}
		if (this._readBoundModelPoolOverride() && this._readModelSessionTypeOverride() === undefined) {
			return false;
		}
		const sessionType = this.getCurrentSessionType();
		return !sessionType || this.chatSessionsService.supportsAutoModelForSessionType(sessionType);
	}

	/**
	 * True when the current session type cannot fall back to the Auto model
	 * and no models are available to it — e.g. the Claude agent host for a
	 * Copilot Free / Student user. In this state there is no model to send a
	 * request with, so sending is blocked.
	 */
	private hasNoAvailableModel(): boolean {
		return !this._showAutoModel() && this.getModels().length === 0;
	}

	private getModelsForSessionType(sessionType: string | undefined): ILanguageModelChatMetadataAndIdentifier[] {
		// A chat answered by another agent whose pool is not known yet offers nothing rather than its session type's models.
		const poolOverride = this._readBoundModelPoolOverride();
		if (poolOverride && poolOverride.sessionType === undefined) {
			return [];
		}
		const allModels = this.getAllMergedModels();

		// Session owns a pool but no targeted models registered yet: return empty so callers don't treat general-pool models as valid.
		// Agent-host session types all require custom models, which is what keeps a chat answered by another agent of the host
		// (see setModelSessionTypeOverride) on an empty pool, rather than general or another agent's models, while its models load.
		if (sessionType
			&& this.chatSessionsService.requiresCustomModelsForSessionType(sessionType)
			&& !hasModelsTargetingSession(allModels, sessionType)) {
			return [];
		}

		allModels.sort((a, b) => a.metadata.name.localeCompare(b.metadata.name));

		const sessionFiltered = filterModelsForSession(allModels, sessionType, this.currentModeKind, this.location);
		const visible = sessionFiltered.filter(m => !isModelHiddenInPicker(m, id => this.languageModelsService.isModelHidden(id)));
		const preferences = this.getAgentModelPreferences();
		return preferences?.required ? resolveAgentModelPreferences(preferences.models, visible) : visible;
	}

	/**
	 * Get the chat session type for the current session, if any.
	 *
	 * Once a real session exists, the session resource is the authoritative
	 * source for which models are valid. The picker delegate only describes the
	 * welcome/new-session selection, which may not match the session that was
	 * ultimately created (e.g. an agent-host pick that fell back to an
	 * in-process `local` session). Preferring the delegate in that case lets an
	 * agent-host model leak into a local session's pool, so we only consult the
	 * delegate when there is no session yet (the welcome view has no view model).
	 */
	private getCurrentSessionType(): string | undefined {
		const sessionResource = this._widget?.viewModel?.model.sessionResource;
		if (sessionResource) {
			return this._readModelSessionTypeOverride() ?? getChatSessionType(sessionResource);
		}
		return this.options.sessionTypePickerDelegate?.getActiveSessionProvider?.();
	}

	get boundSessionResource(): URI | undefined {
		return this._inputModelSessionResource ?? this._widget?.viewModel?.model.sessionResource;
	}

	private _readBoundModelPoolOverride(reader?: IReader): { readonly sessionType: string | undefined } | undefined {
		const override = this._modelSessionTypeOverride.read(reader);
		const resource = this.boundSessionResource;
		if (override && isEqual(override.resource, resource)) {
			return override;
		}
		const resolve = resource && this.chatSessionsService.getChatSessionContribution(getChatSessionType(resource))?.modelSessionType;
		if (resolve && resource) {
			this._currentSessionResourceObservable.read(reader);
			return { sessionType: resolve(resource, reader) };
		}
		return undefined;
	}

	private _readModelSessionTypeOverride(reader?: IReader): string | undefined {
		return this._readBoundModelPoolOverride(reader)?.sessionType;
	}

	private revalidateContributedModelPool(): void {
		const current = this._currentLanguageModel.get();
		if (!current || !this.getModels().some(model => model.identifier === current.identifier)) {
			this._modelSelectionController.revalidateForSessionType(() => this.initSelectedModel());
		}
	}

	/**
	 * Selects models for the chat at `resource` (the bound one by default) from another session type's
	 * pool than its resource's, for a chat answered by another agent than its session type serves.
	 * `{ sessionType: undefined }` means that agent's pool is not known yet, so nothing is selectable;
	 * `undefined` restores the resource's own pool. Another pool's models are never offered.
	 * Set for a chat before it binds, the pool applies from its first model validation.
	 */
	setModelSessionTypeOverride(override: { readonly sessionType: string | undefined } | undefined, resource: URI | undefined = this.boundSessionResource, options?: { readonly revalidate?: boolean }): void {
		const next = override && resource ? { resource, sessionType: override.sessionType } : undefined;
		const current = this._modelSessionTypeOverride.get();
		if (!!current === !!next && current?.sessionType === next?.sessionType && isEqual(current?.resource, next?.resource)) {
			return;
		}
		this._modelSessionTypeOverride.set(next, undefined);
		// Only the chat bound to the view revalidates; an input still holding an outgoing chat's model, or none, keeps it.
		const viewResource = this._widget?.viewModel?.model.sessionResource;
		const affectsBound = !!viewResource && (isEqual(current?.resource, viewResource) || isEqual(next?.resource, viewResource));
		if (options?.revalidate !== false && affectsBound) {
			this._modelSelectionController.revalidateForSessionType(() => this.initSelectedModel());
		}
	}

	/**
	 * Reset the current mode when it is not valid for the current session type.
	 */
	private checkModeInSessionPool(sessionType?: string): void {
		if (!sessionType) {
			const sessionResource = this._widget?.viewModel?.model.sessionResource;
			if (!sessionResource) {
				return;
			}
			sessionType = getChatSessionType(sessionResource);
		}

		const currentMode = this._currentModeObservable.get();
		if (currentMode.id === ChatMode.Agent.id) {
			return;
		}
		if (!matchesSessionType(currentMode.sessionTypes, sessionType)) {
			this.setChatMode(ChatModeKind.Agent, false);
			return;
		}

		const customAgentTarget = this.chatSessionsService.getCustomAgentTargetForSessionType(sessionType);
		if (!customAgentTarget || customAgentTarget === Target.Undefined) {
			return;
		}
		if (currentMode.isBuiltin) {
			this.setChatMode(ChatModeKind.Agent, false);
			return;
		}

		const modeTarget = currentMode.target.get();
		if (modeTarget !== customAgentTarget && modeTarget !== Target.Undefined) {
			this.setChatMode(ChatModeKind.Agent, false);
		}
	}

	private setCurrentLanguageModelToDefault(forSessionType?: string) {
		this._modelSelectionController.selectDefault(forSessionType ?? this.getCurrentSessionType());
	}

	/**
	 * Where a new conversation's default model comes from: `chat.defaultModel` (which may be forced
	 * by enterprise policy), or, when the organization lets them, the user's saved value and last
	 * pick ahead of the organization's model.
	 */
	private getDefaultModelPreference(): IDefaultModelPreference {
		return getDefaultModelPreference(this.configurationService, this.managedSettingsService.getManagedSettings());
	}

	/**
	 * The model a draft should open on: the draft's own, unless it belongs to another session's
	 * pool, and always superseded by a configured default.
	 */
	private resolveDraftModel(
		draftModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		sessionTypeForValidation: string | undefined,
		validatePool: boolean,
	): { readonly model: ILanguageModelChatMetadataAndIdentifier | undefined; readonly changed: boolean } {
		let model = draftModel;
		if (validatePool && shouldDropAgnosticDraftModel(model, this.getAllMergedModels(), sessionTypeForValidation)) {
			model = undefined;
		}
		const { personal, configured } = this.getDefaultModelPreference();
		if (personal || configured) {
			const pool = this.getModelsForSessionType(this._currentSessionType ?? this.getCurrentSessionType());
			model = resolveConfiguredModel(personal, pool) ?? resolveConfiguredModel(configured, pool);
		}
		return { model, changed: model?.identifier !== draftModel?.identifier };
	}

	/**
	 * Re-seeds from storage when the current model is absent from the destination session's pool,
	 * restoring the preference remembered for that pool.
	 */
	private reinitializeIfOutsidePool(initialize: () => void): void {
		const currentModel = this._modelSelectionController.currentModel.get();
		const pool = this.getModelsForSessionType(this._currentSessionType ?? this.getCurrentSessionType());
		if (!currentModel || pool.some(model => model.identifier === currentModel.identifier)) {
			return;
		}
		initialize();
		this._modelSelectionController.ensureCurrentModelSupported();
	}

	private _createDraftChangeListeners(): DisposableStore {
		const store = new DisposableStore();
		store.add(this._inputEditor.onDidType(() => this._onDidChangeDraft.fire()));
		store.add(this._inputEditor.onDidPaste(() => this._onDidChangeDraft.fire()));
		store.add(this._inputEditor.onDidCompositionEnd(() => this._onDidChangeDraft.fire()));
		store.add(this._attachmentModel.onDidChange(event => {
			if (event.added.length > 0 && !this._isSyncingToOrFromInputModel && !this._isRestoringAttachments) {
				this._onDidChangeDraft.fire();
			}
		}));
		return store;
	}

	/**
	 * Get the current input state for history
	 */
	public getCurrentInputState(): IChatModelInputState {
		const mode = this._currentModeObservable.get();
		const selectedModel = this._currentLanguageModel.get();
		const state: IChatModelInputState = {
			inputText: this._inputEditor?.getValue() ?? '',
			attachments: this._attachmentModel.attachments,
			mode: {
				id: mode.id,
				kind: mode.kind
			},
			selectedModel,
			modelConfiguration: selectedModel ? this._modelConfigStore.getModelConfiguration(selectedModel.identifier) : undefined,
			modelConfigurationIsTransient: selectedModel ? this._modelConfigStore.isModelConfigurationTransient(selectedModel.identifier) : undefined,
			selectedModelReason: selectedModel ? this._modelSelectionController.selectionReason : undefined,
			selections: this._inputEditor?.getSelections() || [],
			permissionLevel: this._currentPermissionLevel.get(),
			contrib: {},
		};

		for (const contrib of this._widget?.contribs || Iterable.empty()) {
			contrib.getInputState?.(state.contrib);
		}

		// Persist the prompt that inline attachment pills stand for, rather than their anchors.
		const isActiveInput = this._widget?.inputEditor === this._inputEditor;
		const references = isActiveInput ? state.contrib[ChatDynamicVariableModel.ID] as IDynamicVariable[] | undefined : undefined;
		const projection = this._inlineAttachments?.project(references ?? []);
		if (projection) {
			return {
				...state,
				inputText: projection.text,
				selections: ChatInlineAttachments.projectSelections(state.selections, projection),
				contrib: isActiveInput ? { ...state.contrib, [ChatDynamicVariableModel.ID]: projection.references } : state.contrib,
			};
		}

		return state;
	}

	private _getAriaLabel(): string {
		const verbose = this.configurationService.getValue<boolean>(AccessibilityVerbositySettingId.Chat);
		let kbLabel;
		if (verbose) {
			kbLabel = this.keybindingService.lookupKeybinding(AccessibilityCommandId.OpenAccessibilityHelp)?.getLabel();
		}
		const mode = this._currentModeObservable.get();

		// Include model information if available
		const modelName = this._currentLanguageModel.get()?.metadata.name;
		const modelInfo = modelName ? localize('chatInput.model', ", {0}. ", modelName) : '';

		let modeLabel = '';
		if (!mode.isBuiltin && mode.kind !== ChatModeKind.Ask) {
			const mode = this.currentModeObs.get();
			modeLabel = localize('chatInput.mode.custom', "({0}), {1}", mode.label.get(), mode.description.get());
		} else {
			switch (this.currentModeKind) {
				case ChatModeKind.Agent:
					modeLabel = localize('chatInput.mode.agent', "(Agent), edit files in your workspace.");
					break;
				case ChatModeKind.Edit:
					modeLabel = localize('chatInput.mode.edit', "(Edit), edit files in your workspace.");
					break;
				case ChatModeKind.Ask:
				default:
					modeLabel = localize('chatInput.mode.ask', "(Ask), ask questions or type / for topics.");
					break;
			}
		}
		if (verbose) {
			return kbLabel
				? localize('actions.chat.accessibiltyHelp', "Chat Input {0}{1} Press Enter to send out the request. Use {2} for Chat Accessibility Help.", modeLabel, modelInfo, kbLabel)
				: localize('chatInput.accessibilityHelpNoKb', "Chat Input {0}{1} Press Enter to send out the request. Use the Chat Accessibility Help command for more information.", modeLabel, modelInfo);
		} else {
			return localize('chatInput.accessibilityHelp', "Chat Input {0}{1}.", modeLabel, modelInfo);
		}
	}

	private registerChatModeValidation(): void {
		this._register(autorun(reader => {
			const modes = this._currentChatModesObservable.read(reader);
			reader.store.add(modes.onDidChange(() => {
				this.validateCurrentChatMode();
				this._restorePersistedCustomModeIfAvailable();
			}));
		}));
		this._register(this.accountPolicyGateService.onDidChangeGateInfo(() => this.validateCurrentChatMode()));
		this.validateCurrentChatMode();
	}

	get isManagedSettingsRefreshBlocked(): boolean {
		const gateInfo = this.accountPolicyGateService.gateInfo;
		return gateInfo.state === AccountPolicyGateState.Restricted
			&& gateInfo.reason === AccountPolicyGateUnsatisfiedReason.ManagedSettingsRefresh;
	}

	/**
	 * The same custom agent can change its ID, e.g. from a synced copy to its source file while an agent host session starts.
	 * Agent names are not unique, so only a single custom agent with the removed agent's name counts as its replacement.
	 */
	private findReplacementCustomAgent(removed: IChatMode, modes: IChatModes): IChatMode | undefined {
		if (removed.isBuiltin) {
			return undefined;
		}
		const sameName = modes.custom.filter(mode => mode.name.get() === removed.name.get());
		return sameName.length === 1 ? sameName[0] : undefined;
	}

	private validateCurrentChatMode() {
		// The refresh gate blocks AI use; it must not replace the user's persisted agent selection.
		if (this.isManagedSettingsRefreshBlocked) {
			return;
		}
		const currentMode = this._currentModeObservable.get();
		const modes = this._currentChatModesObservable.get();
		const validMode = modes.findModeById(currentMode.id) ?? this.findReplacementCustomAgent(currentMode, modes);
		const isAgentModeEnabled = this.configurationService.getValue<boolean>(ChatConfiguration.AgentEnabled);
		const storeFallback = !this._getSavedAgentHostMode();
		if (!validMode) {
			this.setChatMode(isAgentModeEnabled ? ChatModeKind.Agent : ChatModeKind.Ask, storeFallback);
			return;
		}
		if (validMode.id !== currentMode.id) {
			// Store the new ID, so that syncing from the input model does not bring back the old one.
			this.setChatMode(validMode.id);
			return;
		}
		if (validMode.kind !== currentMode.kind) {
			this.setChatMode(validMode.id);
			return;
		}
		if (currentMode.kind === ChatModeKind.Agent && !isAgentModeEnabled) {
			this.setChatMode(ChatModeKind.Ask, storeFallback);
			return;
		}
		if (currentMode.id === ChatMode.Ask.id) {
			const askMode = this._currentChatModesObservable.get().custom.find(mode => mode.kind === ChatModeKind.Ask);
			if (askMode) {
				this.setChatMode(askMode.id, storeFallback);
			}
		}
	}

	/** The saved agent can outlive its entry in the composer catalog. */
	private _getSavedAgentHostMode(): IChatModelInputState['mode'] | undefined {
		const resource = this._inputModelSessionResource;
		if (!resource || !isAgentHostTarget(resource.scheme) || isUntitledChatSession(resource)
			|| !(this.environmentService.isSessionsWindow || this.options.isSessionsWindow)) {
			return undefined;
		}
		const mode = this._inputModel?.state.get()?.mode;
		return mode && ![ChatMode.Agent.id, ChatMode.Ask.id, ChatMode.Edit.id].includes(mode.id) ? mode : undefined;
	}

	/**
	 * Re-apply the session's own persisted custom agent once its mode becomes available.
	 *
	 * A restored agent-host session persists its selected custom agent in `mode`, but the agent
	 * host's custom modes only register after the backend connects. Until then `setChatMode` falls
	 * back to the builtin Agent, so when the custom modes arrive (`modes.onDidChange`) re-apply the
	 * persisted custom agent. Builtin/default modes are handled by {@link validateCurrentChatMode}.
	 */
	private _restorePersistedCustomModeIfAvailable(): void {
		const persistedMode = this._inputModel?.state.get()?.mode;
		if (!persistedMode) {
			return;
		}
		const modes = this._currentChatModesObservable.get();
		const found = modes.findModeById(persistedMode.id) ?? modes.findModeByName(persistedMode.id);
		if (found && !found.isBuiltin && this._currentModeObservable.get().id !== found.id) {
			this.setChatMode(found.id, false);
		}
	}

	logInputHistory(): void {
		const historyStr = this.history.values.map(entry => JSON.stringify(entry)).join('\n');
		this.logService.info(`[${this.location}] Chat input history:`, historyStr);
	}

	setVisible(visible: boolean): void {
		this._notificationHostVisible.set(visible, undefined);
		this._onDidChangeVisibility.fire(visible);
	}

	/** If consumers are busy generating the chat input, returns the promise resolved when they finish */
	get generating() {
		return this._generating?.defer.p;
	}

	/** Disables the input submissions buttons until the disposable is disposed. */
	startGenerating(): IDisposable {
		this.logService.trace('ChatWidget#startGenerating');
		if (this._generating) {
			this._generating.rc++;
		} else {
			this._generating = { rc: 1, defer: new DeferredPromise<void>() };
		}

		return toDisposable(() => {
			this.logService.trace('ChatWidget#doneGenerating');
			if (this._generating && !--this._generating.rc) {
				this._generating.defer.complete();
				this._generating = undefined;
			}
		});
	}

	get element(): HTMLElement {
		return this.container;
	}

	async showPreviousValue(): Promise<void> {
		if (this.history.isAtStart()) {
			return;
		}

		const state = this.getCurrentInputState();
		if (state.inputText || state.attachments.length) {
			this.history.overlay(state);
		}
		this.navigateHistory(true);
	}

	async showNextValue(): Promise<void> {
		if (this.history.isAtEnd()) {
			return;
		}

		const state = this.getCurrentInputState();
		if (state.inputText || state.attachments.length) {
			this.history.overlay(state);
		}
		this.navigateHistory(false);
	}

	/**
	 * Restores attachments to the input, re-fetching image binary data as needed.
	 */
	async restoreAttachments(attachments: readonly IChatRequestVariableEntry[]): Promise<void> {
		let restored = [...attachments];

		if (restored.length > 0) {
			restored = (await Promise.all(restored.map(async (attachment) => {
				if (isImageVariableEntry(attachment) && !attachment.value && attachment.references?.length && URI.isUri(attachment.references[0].reference)) {
					const currReference = attachment.references[0].reference;
					try {
						const imageBinary = currReference.toString(true).startsWith('http') ? await this.sharedWebExtracterService.readImage(currReference, CancellationToken.None) : (await this.fileService.readFile(currReference)).value;
						if (!imageBinary) {
							return undefined;
						}
						const newAttachment = { ...attachment };
						newAttachment.value = (isImageVariableEntry(attachment) && attachment.isPasted) ? imageBinary.buffer : await resizeImage(imageBinary.buffer);
						return newAttachment;
					} catch (err) {
						this.logService.error('Failed to fetch and reference.', err);
						return undefined;
					}
				}
				return attachment;
			}))).filter(isDefined);
		}

		this._isRestoringAttachments = true;
		try {
			this._attachmentModel.clearAndSetContext(...restored);
		} finally {
			this._isRestoringAttachments = false;
		}
	}

	private async navigateHistory(previous: boolean): Promise<void> {
		const historyEntry = previous ?
			this.history.previous() : this.history.next();

		// Attachments are restored before the text and references that their pills stand for.
		const inlineAttachmentsSuspension = this._inlineAttachments?.suspend();
		try {
			await this.restoreAttachments(historyEntry?.attachments ?? []);

			const inputText = historyEntry?.inputText ?? '';
			const contribData = historyEntry?.contrib ?? {};
			aria.status(inputText);
			this.setValue(inputText, true);
			this._widget?.contribs.forEach(contrib => {
				contrib.setInputState?.(contribData);
			});
		} finally {
			inlineAttachmentsSuspension?.dispose();
		}
		this._onDidLoadInputState.fire();

		const model = this._inputEditor.getModel();
		if (!model) {
			return;
		}

		if (previous) {
			// When navigating to previous history, always position cursor at the start (line 1, column 1)
			// This ensures that pressing up again will continue to navigate history
			this._inputEditor.setPosition({ lineNumber: 1, column: 1 });
		} else {
			this._inputEditor.setPosition(getLastPosition(model));
		}
	}

	setValue(value: string, transient: boolean): void {
		this.inputEditor.setValue(value);
		// always leave cursor at the end
		const model = this.inputEditor.getModel();
		if (model) {
			this.inputEditor.setPosition(getLastPosition(model));
		}
	}

	focus() {
		if (this.inputEnabled) {
			this._inputEditor.focus();
		} else {
			this.executeToolbar.focus();
		}
	}

	/** Disable draft editing without disabling Stop; in-place composers can retain focus in the read-only editor. */
	setInputEnabled(enabled: boolean, preserveFocus = false): void {
		// Only disabling moves focus, off the inert editor. Re-enabling never takes focus back: the editor
		// still reports focus for a moment after it moved elsewhere, such as to a picker the send opened.
		const moveFocus = !enabled && !preserveFocus && this.hasFocus();
		this.inputEnabled = enabled;
		this._inputEditor.updateOptions({ readOnly: !enabled });
		this._inputEditorElement.inert = !enabled && !preserveFocus;
		this.attachmentsContainer.inert = !enabled;
		this.inputActionsToolbar.getElement().inert = !enabled;
		this.secondaryToolbarContainer.inert = !enabled;
		this.dnd.setDisabledOverlay(!enabled);
		if (moveFocus) {
			this.focus();
		}
	}

	hasFocus(): boolean {
		return this._inputEditor.hasWidgetFocus();
	}

	focusTodoList(): boolean {
		return this._chatInputTodoListWidget.value?.focus() ?? false;
	}

	isTodoListFocused(): boolean {
		return this._chatInputTodoListWidget.value?.hasFocus() ?? false;
	}

	hasVisibleTodos(): boolean {
		return this._chatInputTodoListWidget.value?.hasTodos() ?? false;
	}

	/**
	 * Reset the input and update history.
	 * @param userQuery If provided, this will be added to the history. Followups and programmatic queries should not be passed.
	 */
	async acceptInput(isUserQuery?: boolean, preserveFocus?: boolean, preserveInput?: boolean): Promise<void> {
		if (isUserQuery) {
			const userQuery = this.getCurrentInputState();
			this.history.append(this._getFilteredEntry(userQuery));
		}

		this.resetScrollbarVisibilityAfterAccept();

		// Auto-dismiss notifications that requested it. Scope to this input's
		// session so a message here doesn't hide notifications for other sessions.
		this.chatInputNotificationService.handleMessageSent(this.getNotificationContext());

		if (this._chatSessionIsEmpty) {
			this._chatSessionIsEmpty = false;
			this._emptyInputState.set(undefined, undefined);
			this._emptyInputAttachments.set([], undefined);
		}

		if (preserveInput) {
			// The editor holds an unrelated user draft: keep it, and leave any pending
			// dictation un-finalized since the draft is neither sent nor cleared.
			if (!preserveFocus) {
				this._inputEditor.focus();
			}
			return;
		}

		// Clear attached context, fire event to clear input state, and clear the input editor
		// Measure any pending dictation accuracy against the text actually being
		// sent, before the editor is cleared below.
		notifyDictationSubmitted(this._inputEditor);
		logChangesToStateModel(this._inputModel, `[ACCEPT] acceptInput -> attachmentModel.clear() in ${this._currentSessionKey}`, undefined, this._inputModel?.state.get(), this.logService);
		this.attachmentModel.clear();
		this._onDidLoadInputState.fire();
		if (this.accessibilityService.isScreenReaderOptimized() && isMacintosh) {
			this._acceptInputForVoiceover();
		} else if (preserveFocus) {
			this._inputEditor.setValue('');
		} else {
			this._inputEditor.focus();
			this._inputEditor.setValue('');
		}
	}

	validateAgentMode(): void {
		if (this.isManagedSettingsRefreshBlocked) {
			return;
		}
		if (!this.agentService.hasToolsAgent && this._currentModeObservable.get().kind === ChatModeKind.Agent) {
			this.setChatMode(ChatModeKind.Edit);
		}
	}

	// A function that filters out specifically the `value` property of the attachment.
	private _getFilteredEntry(inputState: IChatModelInputState): IChatModelInputState {
		const attachmentsWithoutImageValues = inputState.attachments.map(attachment => {
			if (isImageVariableEntry(attachment) && attachment.references?.length && attachment.value) {
				const newAttachment = { ...attachment };
				newAttachment.value = undefined;
				return newAttachment;
			}
			return attachment;
		});

		return { ...inputState, attachments: attachmentsWithoutImageValues };
	}

	private _acceptInputForVoiceover(): void {
		const domNode = this._inputEditor.getDomNode();
		if (!domNode) {
			return;
		}
		// Remove the input editor from the DOM temporarily to prevent VoiceOver
		// from reading the cleared text (the request) to the user.
		domNode.remove();
		this._inputEditor.setValue('');
		this._inputEditorElement.appendChild(domNode);
		this._inputEditor.focus();
	}

	private _handleAttachedContextChange() {
		this._hasFileAttachmentContextKey.set(Boolean(this._attachmentModel.attachments.find(a => a.kind === 'file')));
		this._updateInputContentContextKeys();
		this.renderAttachedContext();
	}

	private _updateInputContentContextKeys(): void {
		const inputHasText = !!this._inputEditor?.getModel()?.getValue().trim();
		this.inputEditorHasText.set(inputHasText);
		const hostSubmit = this.options.hostSubmit;
		const hasSendableContent = inputHasText || this._attachmentModel.attachments.some(isExplicitFileOrImageVariableEntry) || !!hostSubmit?.hasContent?.get();
		// Block sending when the session type has no usable model (and can't
		// fall back to Auto): there is nothing to send the request with. A host
		// that owns model selection reports that through `canSubmit` instead.
		const hasUsableModel = !!this.options.hostModelSelection || (!this.hasNoAvailableModel() && !this.hasPendingProgrammaticModelSelection
			&& !getAgentModelPolicyError(this.getAgentModelPreferences(), this._currentLanguageModel.get()?.identifier, this.getModels()));
		this.inputEditorHasSendableContent.set(hasSendableContent && hasUsableModel && (hostSubmit?.canSubmit.get() ?? true));
	}

	private getOrCreateOptionEmitter(optionGroupId: string): Emitter<IChatSessionProviderOptionItem> {
		let emitter = this._chatSessionOptionEmitters.get(optionGroupId);
		if (!emitter) {
			emitter = new Emitter<IChatSessionProviderOptionItem>();
			this._chatSessionOptionEmitters.set(optionGroupId, emitter);
		}
		return emitter;
	}

	/**
	 * Get or create a context key for an option group.
	 * Context keys follow the pattern `chatSessionOption.<groupId>`.
	 */
	private getOrCreateOptionContextKey(optionGroupId: string): IContextKey<string> | undefined {
		if (!this._scopedContextKeyService) {
			return undefined;
		}
		let contextKey = this._optionContextKeys.get(optionGroupId);
		if (!contextKey) {
			const rawKey = new RawContextKey<string>(`chatSessionOption.${optionGroupId}`, '');
			contextKey = rawKey.bindTo(this._scopedContextKeyService);
			this._optionContextKeys.set(optionGroupId, contextKey);
		}
		return contextKey;
	}

	/**
	 * Update the context key for an option group with the current selection.
	 * This enables `when` expressions on other option groups to react to changes.
	 */
	private updateOptionContextKey(optionGroupId: string, optionItemId: string): void {
		const normalizedOptionId = optionItemId.trim();
		const contextKey = this.getOrCreateOptionContextKey(optionGroupId);
		if (contextKey) {
			contextKey.set(normalizedOptionId);
		}
	}

	/**
	 * Evaluate whether an option group should be visible based on its `when` expression.
	 * Returns true if the option group should be visible, false otherwise.
	 */
	private evaluateOptionGroupVisibility(optionGroup: { id: string; when?: string }): boolean {
		if (!optionGroup.when) {
			return true; // No condition means always visible
		}

		if (!this._scopedContextKeyService) {
			return true; // No context key service yet, default to visible
		}

		const expr = ContextKeyExpr.deserialize(optionGroup.when);
		if (!expr) {
			return true; // Invalid expression defaults to visible
		}

		return this._scopedContextKeyService.contextMatchesRules(expr);
	}

	/**
	 * Computes which option groups should be visible for the current session.
	 *
	 * A picker should show if and only if:
	 * 1. We can determine a session type (from session context OR delegate)
	 * 2. That session type has option groups registered
	 * 3. At least one option group has items AND passes its `when` clause
	 *
	 * This method also updates the `chatSessionHasOptions` context key, which controls
	 * whether the picker action is shown in the toolbar via its `when` clause.
	 */
	private getVisibleOptionGroupsModeAndUpdateContextKeys(sessionResource: URI | undefined): IChatSessionProviderOptionGroup[] {
		const sessionType = this.getEffectiveSessionType(sessionResource);
		const customAgentTarget = sessionType ? this.chatSessionsService.getCustomAgentTargetForSessionType(sessionType) : Target.Undefined;
		this.chatSessionHasCustomAgentTarget.set(customAgentTarget !== Target.Undefined);

		// Check if this session type requires custom models
		const requiresCustomModels = sessionType && this.chatSessionsService.requiresCustomModelsForSessionType(sessionType);
		this.chatSessionHasTargetedModels.set(!!requiresCustomModels);

		const visibleOptionGroups = this.getVisibleOptionGroups(sessionResource);
		this.updateLocalSandboxToggleAvailability(sessionResource);
		this.permissionWidget?.refresh();
		if (!visibleOptionGroups.length) {
			this.chatSessionHasOptions.set(false);
			this.chatSessionOptionsValid.set(true);
			// Session type may have changed whether a usable model exists; keep
			// the send-enablement context key in sync.
			this._updateInputContentContextKeys();
			return [];
		}

		// A host that submits for itself decides whether its session's options are valid.
		const allOptionsValid = this.options.hostSubmit || !sessionResource ? true : this.areAllOptionsValid(sessionResource, visibleOptionGroups);

		this.chatSessionHasOptions.set(true);
		this.chatSessionOptionsValid.set(allOptionsValid);

		// Session type may have changed whether a usable model exists; keep the
		// send-enablement context key in sync.
		this._updateInputContentContextKeys();

		return visibleOptionGroups;
	}

	private getCurrentSessionResource() {
		return this._widget?.viewModel?.model.sessionResource;
	}

	private getTerminalCommandPrefix(): string | undefined {
		// The terminal command prefix is a static per-session-type capability
		// advertised by the agent host. The input uses it (on the live text) to
		// switch to monospace and warn on command pastes.
		const sessionResource = this.getCurrentSessionResource();
		return sessionResource ? this.chatSessionsService.getCapabilitiesForSessionType(getChatSessionType(sessionResource))?.terminalCommandPrefix : undefined;
	}

	isTerminalCommandPaste(pastedText: string, range: IRange): boolean {
		const model = this._inputEditor.getModel();
		const prefix = this.getTerminalCommandPrefix();
		if (!model || !prefix) {
			return false;
		}
		return isTerminalCommandPasteContent({
			prefix,
			pastedText,
			currentValue: model.getValue(),
			selectionStartOffset: model.getOffsetAt(Range.getStartPosition(range)),
			selectionEndOffset: model.getOffsetAt(Range.getEndPosition(range)),
		});
	}

	private bindInputEditorFontSize(): IDisposable {
		return autorun(reader => {
			const fontSize = this.chatLayoutService.fontSize.read(reader);
			this._inputEditor.updateOptions(getChatInputEditorMetrics(this.options.inputEditorOptions, fontSize));
		});
	}

	private updateInputEditorFontFamily(): void {
		if (!this._inputEditor) {
			return;
		}

		const isCommand = isTerminalCommandInput(this._inputEditor.getModel()?.getLineContent(1) || '', this.getTerminalCommandPrefix());
		this._inputEditor.updateOptions({ fontFamily: isCommand ? EDITOR_FONT_DEFAULTS.fontFamily : DEFAULT_FONT_FAMILY });
	}

	private handleTerminalCommandPaste(e: ClipboardEvent): void {
		handleTerminalCommandPaste(e, this._inputEditor, this.getTerminalCommandPrefix(), this.dialogService, this.storageService);
	}

	private areAllOptionsValid(sessionResource: URI, visibleOptionGroups: readonly IChatSessionProviderOptionGroup[]): boolean {
		for (const optionGroup of visibleOptionGroups) {
			const currentOption = this.chatSessionsService.getSessionOption(sessionResource, optionGroup.id);
			if (currentOption) {
				const currentOptionId = typeof currentOption === 'string' ? currentOption : currentOption.id;
				// TODO: @osortega @joshspicer should we add a `placeHolder` item to option groups to straighten this check?
				if (!optionGroup.items.some(item => item.id === currentOptionId) && typeof currentOption === 'string') {
					return false;
				}
			}
		}
		return true;
	}

	private getAllOptionsGroups(sessionResource: URI | undefined): IChatSessionProviderOptionGroup[] {
		// - Panel/Editor: Use actual session's type (ctx available)
		// - Welcome view: Use delegate's type (ctx may not exist yet)
		const delegateSessionType = this.options.sessionTypePickerDelegate?.getActiveSessionProvider?.();
		const effectiveSessionType = delegateSessionType ?? (sessionResource ? getChatSessionType(sessionResource) : undefined);
		if (!effectiveSessionType) {
			return [];
		}

		// Step 2: Get option groups for this session type
		const allOptionGroups = this.chatSessionsService.getOptionGroupsForSessionType(effectiveSessionType);
		return allOptionGroups ?? [];
	}

	private getVisibleOptionGroups(sessionResource: URI | undefined): IChatSessionProviderOptionGroup[] {
		const allOptionGroups = this.getAllOptionsGroups(sessionResource);
		if (!allOptionGroups.length) {
			return [];
		}

		// Update context keys with current option values before evaluating `when` clauses.
		// This ensures interdependent `when` expressions work correctly.
		if (sessionResource) {
			for (const optionGroup of allOptionGroups) {
				const currentOption = this.chatSessionsService.getSessionOption(sessionResource, optionGroup.id);
				if (currentOption) {
					const optionId = typeof currentOption === 'string' ? currentOption : currentOption.id;
					this.updateOptionContextKey(optionGroup.id, optionId);
				}
			}
		}

		// Filter to visible groups (has items AND passes `when` clause AND session has option configured).
		// Permissions-kind groups are not rendered as standalone pickers; their items are surfaced
		// inside the chat permission picker instead (see `getActiveExtensionPermissionGroup`).
		const visibleGroups = new Map<string, IChatSessionProviderOptionGroup>();
		for (const optionGroup of allOptionGroups) {
			if (optionGroup.kind === 'permissions') {
				continue;
			}
			const hasItems = optionGroup.items.length > 0 || (optionGroup.commands || []).length > 0;
			const passesWhenClause = this.evaluateOptionGroupVisibility(optionGroup);

			// Only show picker if the session has this option configured once a real session exists.
			// In the welcome view (no `ctx` yet), treat groups as eligible so they can be rendered.
			const sessionHasOption = !sessionResource || this.chatSessionsService.getSessionOption(sessionResource, optionGroup.id) !== undefined;

			if (hasItems && passesWhenClause && sessionHasOption) {
				visibleGroups.set(optionGroup.id, optionGroup);
			}
		}

		return Array.from(visibleGroups.values());
	}

	private updateLocalSandboxToggleAvailability(resource: URI | undefined): void {
		this.localSandboxToggleAvailable.set(this._localSandboxSupported && this.getEffectiveSessionType(resource) === SessionType.Local && !this.getActiveExtensionPermissionGroup(resource), undefined);
	}

	/**
	 * Returns the permissions-kind option group contributed by the active session provider, if any.
	 * Items from this group are surfaced inside the chat permission picker, replacing the
	 * built-in `ChatPermissionLevel` items. Honors the same visibility predicates as
	 * {@link getVisibleOptionGroups} so that `when` clauses are respected.
	 *
	 * If the provider declares more than one permissions-kind group (which the API forbids),
	 * the first one wins.
	 */
	private getActiveExtensionPermissionGroup(sessionResource: URI | undefined): IChatSessionProviderOptionGroup | undefined {
		const allOptionGroups = this.getAllOptionsGroups(sessionResource);
		return allOptionGroups.find(g =>
			g.kind === 'permissions'
			&& g.items.length > 0
			&& this.evaluateOptionGroupVisibility(g)
		);
	}

	private registerChatSessionPickerListeners(): void {
		// A history-backed chat can open before its live session contribution is registered.
		this._register(this.chatSessionsService.onDidChangeAvailability(() => this.refreshChatSessionPickers()));
		this._register(this.chatSessionsService.onDidChangeSessionOptions(e => {
			const sessionResource = this._widget?.viewModel?.model.sessionResource;
			if (sessionResource && isEqual(sessionResource, e.sessionResource)) {
				this.refreshChatSessionPickers();
			}
		}));
		this._register(this.chatSessionsService.onDidChangeOptionGroups(chatSessionType => {
			const sessionResource = this._widget?.viewModel?.model.sessionResource;
			if (sessionResource) {
				const delegateSessionType = this.options.sessionTypePickerDelegate?.getActiveSessionProvider?.();
				if (getChatSessionType(sessionResource) === chatSessionType || delegateSessionType === chatSessionType) {
					this.refreshChatSessionPickers();
				}
			}
		}));
	}

	/**
	 * Refresh all registered option groups for the current chat session.
	 * Fires events for each option group with their current selection.
	 */
	private refreshChatSessionPickers(): void {
		// Use the shared helper to compute visibility and update context keys
		const sessionResource = this.getCurrentSessionResource();
		const allOptionsGroups = this.getAllOptionsGroups(sessionResource);
		const visibleOptionGroups = this.getVisibleOptionGroupsModeAndUpdateContextKeys(sessionResource);
		if (!allOptionsGroups.length || !visibleOptionGroups.length) {
			// No visible options - helper already updated context keys
			this.hideAllSessionPickerWidgets();
			return;
		}

		// Check if widgets need recreation (different set of visible groups)
		const currentWidgetGroupIds = new Set(this.chatSessionPickerWidgets.keys());
		const needsRecreation =
			currentWidgetGroupIds.size !== visibleOptionGroups.length ||
			!visibleOptionGroups.every(group => currentWidgetGroupIds.has(group.id));

		if (needsRecreation && this._lastSessionPickerAction && this.chatSessionPickerContainer) {
			const widgets = this.createChatSessionPickerWidgets(this._lastSessionPickerAction, this._lastSessionPickerOptions);
			dom.clearNode(this.chatSessionPickerContainer);
			for (const widget of widgets) {
				const container = dom.$('.action-item.chat-sessionPicker-item');
				widget.render(container);
				this.chatSessionPickerContainer.appendChild(container);
			}
		}

		if (this.chatSessionPickerContainer) {
			this.chatSessionPickerContainer.style.display = '';
		}

		// Fire option change events for existing widgets to sync their state
		// (only if we have a session context - in welcome view, options aren't persisted yet)
		if (sessionResource) {
			for (const [optionGroupId] of this.chatSessionPickerWidgets) {
				const currentOption = this.chatSessionsService.getSessionOption(sessionResource, optionGroupId);
				if (currentOption) {
					const optionGroup = allOptionsGroups.find(g => g.id === optionGroupId);
					if (optionGroup) {
						const currentOptionId = typeof currentOption === 'string' ? currentOption : currentOption.id;
						const item = optionGroup.items.find((m: IChatSessionProviderOptionItem) => m.id === currentOptionId);
						// If currentOption is an object (not a string ID), it represents a complete option item and should be used directly.
						// Otherwise, if it's a string ID, look up the corresponding item and use that.
						if (item && typeof currentOption === 'string') {
							this.getOrCreateOptionEmitter(optionGroupId).fire(item);
						} else if (typeof currentOption !== 'string') {
							this.getOrCreateOptionEmitter(optionGroupId).fire(currentOption);
						}

					}
				}
			}
		}
	}

	private hideAllSessionPickerWidgets(): void {
		if (this.chatSessionPickerContainer) {
			this.chatSessionPickerContainer.style.display = 'none';
		}
	}

	/**
	 * Get the current option for a specific option group.
	 * Returns undefined if the session doesn't have this option configured.
	 */
	private getCurrentOptionForGroup(optionGroupId: string): IChatSessionProviderOptionItem | undefined {
		const sessionResource = this._widget?.viewModel?.model.sessionResource;
		if (!sessionResource) {
			return;
		}

		// Only return an option if the session has it configured
		if (this.chatSessionsService.getSessionOption(sessionResource, optionGroupId) === undefined) {
			return;
		}

		const effectiveSessionType = this.getEffectiveSessionType(sessionResource);
		const optionGroups = effectiveSessionType ? this.chatSessionsService.getOptionGroupsForSessionType(effectiveSessionType) : undefined;
		const optionGroup = optionGroups?.find(g => g.id === optionGroupId);
		if (!optionGroup || optionGroup.items.length === 0) {
			return;
		}

		const currentOptionValue = this.chatSessionsService.getSessionOption(sessionResource, optionGroupId);
		if (!currentOptionValue) {
			const defaultItem = optionGroup.items.find(item => item.default);
			return defaultItem;
		}

		if (typeof currentOptionValue === 'string') {
			const normalizedOptionId = currentOptionValue.trim();
			return optionGroup.items.find(m => m.id === normalizedOptionId);
		} else {
			return currentOptionValue as IChatSessionProviderOptionItem;
		}

	}

	private hasWorkspaceScmRepository(): boolean {
		const folders = this.workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			return false;
		}
		for (const repo of this.scmService.repositories) {
			if (repo.provider.rootUri && this.workspaceContextService.getWorkspaceFolder(repo.provider.rootUri)) {
				return true;
			}
		}
		return false;
	}

	private getEffectiveSessionType(sessionResource: URI | undefined): string | undefined {
		return this.options.sessionTypePickerDelegate?.getActiveSessionProvider?.() ?? (sessionResource ? getChatSessionType(sessionResource) : undefined);
	}

	/**
	 * Updates the agentSessionType context key based on delegate or actual session.
	 */
	private updateAgentSessionTypeContextKey(): void {
		const sessionResource = this._widget?.viewModel?.model.sessionResource;

		// Determine effective session type:
		// - If we have a delegate with a setter (e.g., welcome page), use the delegate's session type
		// - Otherwise, use the actual session's type
		const delegate = this.options.sessionTypePickerDelegate;
		const delegateSessionType = delegate?.setActiveSessionProvider && delegate?.getActiveSessionProvider?.();
		const sessionType = delegateSessionType || (sessionResource ? getChatSessionType(sessionResource) : '');

		this.agentSessionTypeKey.set(sessionType);
		this.chatSessionSupportsDelegationKey.set(this.chatSessionsService.supportsDelegationForSessionType(sessionType));
	}

	/**
	 * Updates the widget lock state based on a session type.
	 * Local sessions unlock from coding agent mode, while remote/cloud sessions lock to coding agent mode.
	 */
	private updateWidgetLockStateFromSessionType(sessionType: string): void {
		if (sessionType === localChatSessionType) {
			this._widget?.unlockFromCodingAgent();
			return;
		}

		const contribution = this.chatSessionsService.getChatSessionContribution(sessionType);
		if (contribution) {
			this._widget?.lockToCodingAgent(contribution.name, contribution.displayName, contribution.type, contribution.agentHostProviderId);
		} else {
			this._widget?.unlockFromCodingAgent();
		}
	}

	/**
	 * Resolves the session type of the active chat session for the delegation picker.
	 */
	private getActiveSessionTypeForDelegation(): AgentSessionTarget | undefined {
		const sessionResource = this._widget?.viewModel?.sessionResource;
		// TODO: Remove hardcoded providers from core
		return sessionResource ? (getAgentSessionProvider(sessionResource) ?? getChatSessionType(sessionResource)) : undefined;
	}

	/**
	 * Selects (or clears) the pending delegation target. While a target is pending, the widget
	 * locks to the target agent and the `hasPendingDelegationTarget` context key hides the
	 * agent and model pickers. Re-selecting the active session clears the pending target and
	 * restores the pickers.
	 */
	private setPendingDelegationTarget(provider: AgentSessionTarget): void {
		const isActive = this.getActiveSessionTypeForDelegation() === provider;
		this._pendingDelegationTarget = isActive ? undefined : provider;
		this.chatHasPendingDelegationTargetKey.set(!!this._pendingDelegationTarget);
		this.updateWidgetLockStateFromSessionType(provider);
		this.updateAgentSessionTypeContextKey();
		this.refreshChatSessionPickers();
	}

	/**
	 * Ensures the notification widget is instantiated and appended to the notification container.
	 */
	private ensureNotificationWidget(): void {
		if (!this._notificationWidget.value) {
			// Fall back to `getCurrentSessionType()` so the session-type
			// picker delegate is consulted before any real session exists
			// (e.g. empty workspace + Copilot CLI selected). Without
			// this fallback, `_currentSessionType` stays undefined until
			// the user creates a session and `sessionTypes`-gated
			// notifications never render.
			this._notificationWidget.value = this.instantiationService.createInstance(ChatInputNotificationWidget, {
				hostVisible: this._notificationHostVisible,
				inputUri: this.inputUri,
				modelTargetChatSessionType: this._notificationModelTargetChatSessionType,
				sessionResource: this._currentSessionResourceObservable,
				deferredNotificationsEnabled: this.options.deferredNotificationsEnabled ?? this._deferredNotificationsEnabled,
				isTransientChat: constObservable(this.options.isTransientChat ?? false),
				sessionStarted: this._sessionStarted,
				modelSelection: this.options.hostModelSelection ?? {
					state: this._notificationModelState,
					openPicker: () => this.openModelPicker(),
					selectModel: modelIdentifier => this.selectNotificationModel(modelIdentifier),
					applyModelConfiguration: (modelIdentifier, values) => this.applyNotificationModelConfiguration(modelIdentifier, values),
				},
				onDidChangeVisibility: (visible, focusTarget) => this.noticeHost.setOccupied(ChatInputNoticeLane.Notification, visible, focusTarget),
				focusInput: () => this.focus(),
			});
			this._notificationWidget.value.attachTo(this.chatInputNotificationContainer);
		}
	}

	private getNotificationContext(): IChatInputNotificationContext {
		return {
			inputUri: this.inputUri,
			sessionType: this._notificationModelTargetChatSessionType.get(),
			sessionResource: this._currentSessionResourceObservable.get(),
			deferredNotificationsEnabled: (this.options.deferredNotificationsEnabled ?? this._deferredNotificationsEnabled).get(),
			isTransientChat: this.options.isTransientChat ?? false,
			sessionStarted: this._sessionStarted.get(),
			modelState: (this.options.hostModelSelection?.state ?? this._notificationModelState).get(),
		};
	}

	private selectNotificationModel(identifier: string): boolean {
		const model = this._notificationModelState.get().models.find(model => model.identifier === identifier);
		if (!model) {
			return false;
		}
		this.setCurrentLanguageModel(model, true, !this._pendingDelegationTarget);
		return true;
	}

	/**
	 * The store is scoped to the active session, so while a delegation is pending the write
	 * would land on the source session rather than the target the models belong to.
	 */
	private async applyNotificationModelConfiguration(modelIdentifier: string, values: IStringDictionary<unknown>): Promise<void> {
		if (this._pendingDelegationTarget) {
			return;
		}
		await this._modelConfigStore.setModelConfiguration(modelIdentifier, values);
	}

	/**
	 * Lazy-instantiate the goal banner widget on first use.
	 */
	private ensureGoalBannerWidget(): ChatGoalBannerWidget {
		if (!this._goalBannerWidget.value) {
			// The `_goalBannerWidget` MutableDisposable owns and disposes the widget;
			// do not also `_register` it here to avoid a double-dispose.
			const widget = new ChatGoalBannerWidget();
			this._register(widget.onDismiss(() => this._onDidDismissGoalBanner.fire()));
			this._goalBannerWidget.value = widget;
			widget.attachTo(this.chatGoalBannerContainer);
		}
		return this._goalBannerWidget.value;
	}

	/** Shows the autopilot goal banner with a loading state. */
	showGoalBannerLoading(): void {
		this.ensureGoalBannerWidget().setLoading();
	}

	/** Updates the goal banner with the given summary text. */
	setGoalBanner(summary: string): void {
		this.ensureGoalBannerWidget().setGoal(summary);
	}

	/** Hides the goal banner. */
	clearGoalBanner(): void {
		this._goalBannerWidget.value?.clear();
	}

	/**
	 * Shows the context usage details popup and focuses it.
	 * @returns Whether the details were successfully shown.
	 */
	showContextUsageDetails(): boolean {
		return this.contextUsageWidget?.showDetails() ?? false;
	}

	/**
	 * Updates the context usage widget based on the current model.
	 */
	private updateContextUsageWidget(): void {
		this._contextUsageDisposables.clear();

		const model = this._widget?.viewModel?.model;
		if (!model || !this.contextUsageWidget) {
			return;
		}

		const store = new DisposableStore();
		this._contextUsageDisposables.value = store;
		let lastRequest = model.lastRequest;
		const previousResponseListeners = store.add(new DisposableMap<string>());
		const observePreviousResponse = (request: IChatRequestModel | undefined) => {
			if (request?.response) {
				previousResponseListeners.set(request.id, request.response.onDidChange(() => this.contextUsageWidget?.updateSessionCost(model.sessionCost)));
			}
		};
		for (const request of model.getRequests().slice(0, -1)) {
			observePreviousResponse(request);
		}

		store.add(model.onDidChange(e => {
			if (e.kind === 'addRequest') {
				if (e.replacedRequest) {
					previousResponseListeners.deleteAndDispose(e.replacedRequest.id);
				}
				if (lastRequest !== model.lastRequest && lastRequest !== e.replacedRequest) {
					observePreviousResponse(lastRequest);
				}
				if (e.request !== model.lastRequest) {
					observePreviousResponse(e.request);
				}
				lastRequest = model.lastRequest;
				this.contextUsageWidget?.update(model.lastRequest);
			} else if (e.kind === 'removeRequest') {
				previousResponseListeners.deleteAndDispose(e.requestId);
				if (lastRequest !== model.lastRequest) {
					lastRequest = model.lastRequest;
					if (lastRequest) {
						previousResponseListeners.deleteAndDispose(lastRequest.id);
					}
					this.contextUsageWidget?.update(lastRequest);
				}
				this.contextUsageWidget?.updateSessionCost(model.sessionCost);
			} else if (e.kind === 'setSessionCost') {
				this.contextUsageWidget?.updateSessionCost(model.sessionCost);
			} else if (e.kind === 'completedRequest') {
				this.contextUsageWidget?.update(model.lastRequest);
			}
		}));

		// Re-render when language models arrive (needed on reload — model
		// metadata providing context window size may not be registered yet).
		store.add(this.languageModelsService.onDidChangeLanguageModels(() => {
			const lastRequest = model.lastRequest;
			if (lastRequest?.modelId) {
				this.contextUsageWidget?.update(lastRequest);
			}
		}));

		// Initial update
		this.contextUsageWidget.update(model.lastRequest);
	}

	/** Refreshes controls after the incoming session's context keys have all been applied. */
	refreshToolbars(): void {
		this.inputActionsToolbar?.refresh();
		this.executeToolbar?.refresh();
		this.secondaryToolbar?.refresh();
		this.updateChatSessionPickerContainer();
		this._toolbarRelayoutScheduler.schedule();
	}

	private updateChatSessionPickerContainer(): void {
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		this.chatSessionPickerContainer = this.inputActionsToolbar?.getElement().querySelector<HTMLElement>('.chat-sessionPicker-container')
			// eslint-disable-next-line eslint-js/no-restricted-syntax
			?? this.secondaryToolbar?.getElement().querySelector<HTMLElement>('.chat-sessionPicker-container')
			?? undefined;
	}

	private handleViewModelChange(e: IChatWidgetViewModelChangeEvent): void {
		this.updateDeferredNotificationsEligibility(e);
		transaction(observableTransaction => {
			try {
				this.updateInputEditorFontFamily();
				this.resetPendingDelegationForViewModelChange(observableTransaction);
				this.refreshViewModelScopedState();
				this.clearQuestionCarouselIfSessionChanged(e);
				this.clearPlanReviewIfSessionChanged(e);
				// Swap the visible tool confirmation carousel for the new session
				this._syncToolConfirmationCarouselForSession();
				this.reconcileSessionTypeForViewModelChange(e, observableTransaction);
			} finally {
				// Always finish the session switch, even on an exception before this point, so an
				// explicit user model pick after the switch persists normally.
				this._restorePerTypeModel = false;
			}
		});

		// Runs after the incoming view model is assigned so model resolution uses the incoming session pool.
		this._modelSelectionController.applyConfiguredDefault();
	}

	private updateDeferredNotificationsEligibility(e?: IChatWidgetViewModelChangeEvent): void {
		if (this.environmentService.isSessionsWindow || this.options.isSessionsWindow) {
			this._deferredNotificationsEnabled.set(true, undefined);
			return;
		}

		this._isFirstWorkbenchSession ??= !this.chatService.hasSessions();
		if (
			this._isFirstWorkbenchSession
			&& e?.previousSessionResource
			&& e.currentSessionResource
			&& !isEqual(e.previousSessionResource, e.currentSessionResource)
			&& !isUntitledChatSession(e.previousSessionResource)
		) {
			this._isFirstWorkbenchSession = false;
		}
		this._deferredNotificationsEnabled.set(!this._isFirstWorkbenchSession, undefined);
	}

	private resetPendingDelegationForViewModelChange(transaction: ITransaction): void {
		this._pendingDelegationTargetObservable.set(undefined, transaction);
		this.chatHasPendingDelegationTargetKey.set(false);
	}

	private refreshViewModelScopedState(): void {
		// Update agentSessionType when view model changes
		this.updateAgentSessionTypeContextKey();
		this.refreshChatSessionPickers();
		this.ensureNotificationWidget();
		this.updateContextUsageWidget();
	}

	private clearQuestionCarouselIfSessionChanged(e: IChatWidgetViewModelChangeEvent): void {
		let hasMatchingResource = false;
		if (e.currentSessionResource) {
			for (const r of this._questionCarouselSessionResources.values()) {
				if (isEqual(r, e.currentSessionResource)) {
					hasMatchingResource = true;
					break;
				}
			}
		}
		if (this._questionCarouselSessionResources.size > 0 && (!e.currentSessionResource || !hasMatchingResource)) {
			this.clearQuestionCarousel();
		}
	}

	private clearPlanReviewIfSessionChanged(e: IChatWidgetViewModelChangeEvent): void {
		let hasMatchingPlanReviewResource = false;
		if (e.currentSessionResource) {
			for (const r of this._planReviewSessionResources.values()) {
				if (isEqual(r, e.currentSessionResource)) {
					hasMatchingPlanReviewResource = true;
					break;
				}
			}
		}
		if (this._planReviewSessionResources.size > 0 && (!e.currentSessionResource || !hasMatchingPlanReviewResource)) {
			this.clearPlanReview();
		}
	}

	private reconcileSessionTypeForViewModelChange(e: IChatWidgetViewModelChangeEvent, transaction: ITransaction): void {
		this._currentSessionResourceObservable.set(e.currentSessionResource, transaction);
		this._currentSessionModelObservable.set(this._widget?.viewModel?.model, transaction);
		// Track the current session type and re-initialize model selection
		// when the session type changes (different session types may have
		// different model pools via targetChatSessionType).
		const newSessionType = this.getCurrentSessionType();
		if (e.currentSessionResource && this._currentSessionType && newSessionType !== this._currentSessionType) {
			logChangesToStateModel(this._inputModel, `[CVVM].1 onDidChangeViewModel -> session change: ${this._currentSessionType} -> ${newSessionType} in ${this._currentSessionKey}, ${e.currentSessionResource.toString()}`, undefined, this._inputModel?.state.get(), this.logService);
			this._currentSessionTypeObservable.set(newSessionType, transaction);
			this.initSelectedModel();
			// Mode first: model validity depends on the mode (agent-capable models are a subset),
			// so validating the model against the outgoing mode would judge it by the wrong rule.
			this.checkModeInSessionPool();
			this._modelSelectionController.ensureCurrentModelSupported();
		} else if (e.currentSessionResource) {
			logChangesToStateModel(this._inputModel, `[CVVM].2 onDidChangeViewModel -> session change: ${this._currentSessionType} -> ${newSessionType} in ${this._currentSessionKey}, ${e.currentSessionResource.toString()}`, undefined, this._inputModel?.state.get(), this.logService);
			this._currentSessionTypeObservable.set(newSessionType, transaction);
			this.restorePerTypeModelAfterViewModelAssignment();
			// Re-initialize from storage first so the user's previous selection for
			// this pool is restored
			this.reinitializeIfOutsidePool(() => this.initSelectedModel());
		}
	}

	private restorePerTypeModelAfterViewModelAssignment(): void {
		// Fresh untitled own-pool session: `setInputModel` pre-advanced `_currentSessionType`
		// before this event, so the branch above can't detect it. The view model is now
		// assigned, so `getCurrentSessionType()` is correct and it is safe to restore the
		// remembered per-session-type model. Automatic restores update conversation state only;
		// the remembered preference is written exclusively by explicit user picks.
		// If the remembered model has not loaded yet, skip pool validation so the picker does not
		// move away from the model that will be applied when it appears.
		if (this._restorePerTypeModel) {
			this.initSelectedModel();
			if (!this._modelSelectionController.hasPendingProgrammaticSelection() && !this._modelSelectionController.isAwaitingRememberedModel()) {
				this._modelSelectionController.ensureCurrentModelSupported();
			}
		}
	}

	render(container: HTMLElement, initialValue: string, widget: IChatWidget) {
		this._widget = widget;
		this.updateDeferredNotificationsEligibility();
		this._currentSessionResourceObservable.set(widget.viewModel?.sessionResource, undefined);
		this._currentSessionModelObservable.set(widget.viewModel?.model, undefined);
		this.getVisibleOptionGroupsModeAndUpdateContextKeys(this.getCurrentSessionResource());

		// Initialize lock state when rendering with a pre-selected session provider (e.g., welcome view restore)
		const delegate = this.options.sessionTypePickerDelegate;
		if (delegate?.setActiveSessionProvider && delegate?.getActiveSessionProvider) {
			const initialSessionType = delegate.getActiveSessionProvider();
			if (initialSessionType) {
				this.updateWidgetLockStateFromSessionType(initialSessionType);
			}
		}

		this._register(widget.onDidChangeViewModel(e => this.handleViewModelChange(e)));
		this._register(autorun(reader => {
			const report = this._currentSessionModelObservable.read(reader)?.modelConfigurationState?.read(reader);
			this._modelConfigStore.setSessionModelConfiguration(report);
		}));

		let elements;
		if (this.options.renderStyle === 'compact') {
			elements = dom.h(`.interactive-input-part.${chatInputSurfaceStackClass}`, [
				dom.h('.chat-input-persistent-content@persistentContentContainer'),
				dom.h(`.chat-session-archive-nudge-container.${chatInputSurfaceStackSlotClass}@sessionArchiveNudgeContainer`),
				dom.h(`.interactive-input-and-edit-session.${chatInputSurfaceStackClass}`, [
					dom.h(`.chat-plan-review-widget-container.${chatInputSurfaceStackSlotClass}@chatPlanReviewContainer`),
					dom.h(`.chat-question-carousel-widget-container.${chatInputSurfaceStackSlotClass}@chatQuestionCarouselContainer`),
					dom.h(`.chat-tool-confirmation-carousel-container.${chatInputSurfaceStackSlotClass}@chatToolConfirmationCarouselContainer`),
					dom.h(`.${chatInputStackClass}`, [
						dom.h(`.chat-customization-migration-notice-container.${chatInputStackSlotClass}@chatCustomizationMigrationNoticeContainer`),
						dom.h(`.chat-input-notification-container.${chatInputStackSlotClass}@chatInputNotificationContainer`),
						dom.h(`.voice-mode-onboarding-container.${chatInputStackSlotClass}@voiceModeOnboardingContainer`),
						dom.h(`.dictation-onboarding-container.${chatInputStackSlotClass}@dictationOnboardingContainer`),
						dom.h(`.chat-goal-banner-container.${chatInputStackSlotClass}@chatGoalBannerContainer`),
						dom.h('.chat-todo-list-widget-container@chatInputTodoListWidgetContainer'),
						dom.h('.chat-artifacts-widget-container@chatArtifactsWidgetContainer'),
						dom.h('.chat-editing-session@chatEditingSessionWidgetContainer'),
						dom.h(`.chat-attachment-hint-container.${chatInputStackSlotClass}@chatAttachmentHintContainer`),
						dom.h(`.chat-getting-started-tip-container.${chatInputStackSlotClass}@chatGettingStartedTipContainer`),
						dom.h('.interactive-input-and-side-toolbar@inputAndSideToolbar', [
							dom.h('.chat-input-container@inputContainer', [
								dom.h('.chat-editor-container@editorContainer'),
								dom.h('.chat-input-toolbars@inputToolbars'),
							]),
						]),
					]),
					dom.h('.chat-secondary-toolbar@secondaryToolbar', [
						dom.h('.chat-responsive-picker-container@responsivePickerContainer'),
						dom.h('.chat-context-usage-container@contextUsageWidgetContainer'),
						dom.h('.chat-input-status-container@statusToolbarContainer'),
					]),
					dom.h(`.chat-attachments-container.${chatInputSurfaceStackSlotClass}@attachmentsContainer`, [
						dom.h('.chat-attached-context@attachedContextContainer'),
					]),
					dom.h(`.interactive-input-followups.${chatInputSurfaceStackSlotClass}@followupsContainer`),
				])
			]);
		} else {
			elements = dom.h(`.interactive-input-part.${chatInputSurfaceStackClass}`, [
				dom.h('.chat-input-persistent-content@persistentContentContainer'),
				dom.h(`.chat-session-archive-nudge-container.${chatInputSurfaceStackSlotClass}@sessionArchiveNudgeContainer`),
				dom.h(`.chat-plan-review-widget-container.${chatInputSurfaceStackSlotClass}@chatPlanReviewContainer`),
				dom.h(`.chat-question-carousel-widget-container.${chatInputSurfaceStackSlotClass}@chatQuestionCarouselContainer`),
				dom.h(`.chat-tool-confirmation-carousel-container.${chatInputSurfaceStackSlotClass}@chatToolConfirmationCarouselContainer`),
				dom.h(`.interactive-input-followups.${chatInputSurfaceStackSlotClass}@followupsContainer`),
				dom.h(`.${chatInputStackClass}`, [
					dom.h(`.chat-customization-migration-notice-container.${chatInputStackSlotClass}@chatCustomizationMigrationNoticeContainer`),
					dom.h(`.chat-input-notification-container.${chatInputStackSlotClass}@chatInputNotificationContainer`),
					dom.h(`.voice-mode-onboarding-container.${chatInputStackSlotClass}@voiceModeOnboardingContainer`),
					dom.h(`.dictation-onboarding-container.${chatInputStackSlotClass}@dictationOnboardingContainer`),
					dom.h(`.chat-goal-banner-container.${chatInputStackSlotClass}@chatGoalBannerContainer`),
					dom.h('.chat-todo-list-widget-container@chatInputTodoListWidgetContainer'),
					dom.h('.chat-artifacts-widget-container@chatArtifactsWidgetContainer'),
					dom.h('.chat-editing-session@chatEditingSessionWidgetContainer'),
					dom.h(`.chat-attachment-hint-container.${chatInputStackSlotClass}@chatAttachmentHintContainer`),
					dom.h(`.chat-getting-started-tip-container.${chatInputStackSlotClass}@chatGettingStartedTipContainer`),
					dom.h('.interactive-input-and-side-toolbar@inputAndSideToolbar', [
						dom.h('.chat-input-container@inputContainer', [
							dom.h('.chat-attachments-container@attachmentsContainer', [
								dom.h('.chat-attached-context@attachedContextContainer'),
							]),
							dom.h('.chat-editor-container@editorContainer'),
							dom.h('.chat-input-toolbars@inputToolbars'),
						]),
					]),
				]),
				dom.h('.chat-secondary-toolbar@secondaryToolbar', [
					dom.h('.chat-responsive-picker-container@responsivePickerContainer'),
					dom.h('.chat-context-usage-container@contextUsageWidgetContainer'),
					dom.h('.chat-input-status-container@statusToolbarContainer'),
				]),
			]);
		}
		this.container = elements.root;
		this.persistentContentContainer = elements.persistentContentContainer;
		this.sessionArchiveNudgeContainer = elements.sessionArchiveNudgeContainer;
		this.chatInputOverlay = dom.$('.chat-input-overlay');
		this.chatCustomizationMigrationNoticeContainer = elements.chatCustomizationMigrationNoticeContainer;
		container.append(this.container);
		this._pickerFocusListeners.value = trackChatInputPickerFocus(this.container);
		this.container.append(this.chatInputOverlay);
		this.container.classList.toggle('compact', this.options.renderStyle === 'compact');
		this.container.classList.toggle('inline-toolbars', this.inlineInputToolbars);

		// Create a scoped context key service for option group visibility expressions
		// This isolates chatSessionOption.* context keys to this specific chat input instance
		this._scopedContextKeyService = this._register(this.contextKeyService.createScoped(this.container));
		const archiveNudgeContextKeyService = this._register(this.contextKeyService.createScoped(this.sessionArchiveNudgeContainer));
		ChatContextKeys.inChatInput.bindTo(archiveNudgeContextKeyService).set(true);

		this.followupsContainer = elements.followupsContainer;
		const inputAndSideToolbar = elements.inputAndSideToolbar; // The chat input and toolbar to the right
		const inputContainer = elements.inputContainer; // The chat editor, attachments, and toolbars
		this.inputContainer = inputContainer;
		dom.append(inputContainer, dom.$('.chat-input-working-border', { 'aria-hidden': 'true' }));
		dom.append(inputContainer, dom.$('.chat-input-working-border.chat-input-working-border-glow', { 'aria-hidden': 'true' }));
		this._workingBorderAnimations.value = pauseCSSAnimationsWhenHidden(inputContainer, {
			pausedClass: 'chat-input-anim-paused',
			subtree: true,
			animationNames: new Set(['chat-input-working-border-spin']),
		});
		const editorContainer = elements.editorContainer;
		this.attachmentsContainer = elements.attachmentsContainer;
		this.attachedContextContainer = elements.attachedContextContainer;
		const toolbarsContainer = elements.inputToolbars;
		// Add Context leads the text, so its toolbar comes before the editor.
		const inputToolbarContainer = this.inlineInputToolbars ? dom.$('.chat-input-toolbars.chat-input-leading-toolbars') : toolbarsContainer;
		if (inputToolbarContainer !== toolbarsContainer) {
			editorContainer.before(inputToolbarContainer);
		}
		this.secondaryToolbarContainer = elements.secondaryToolbar;
		const responsivePickerContainer = elements.responsivePickerContainer;
		if (this.options.renderStyle === 'compact') {
			this.secondaryToolbarContainer.style.display = 'none';
		}
		this.chatEditingSessionWidgetContainer = elements.chatEditingSessionWidgetContainer;
		this.chatInputTodoListWidgetContainer = elements.chatInputTodoListWidgetContainer;
		this.chatArtifactsWidgetContainer = elements.chatArtifactsWidgetContainer;
		this.chatGettingStartedTipContainer = elements.chatGettingStartedTipContainer;
		this.chatAttachmentHintContainer = elements.chatAttachmentHintContainer;
		this.chatQuestionCarouselContainer = elements.chatQuestionCarouselContainer;
		this.chatPlanReviewContainer = elements.chatPlanReviewContainer;
		this.chatToolConfirmationCarouselContainer = elements.chatToolConfirmationCarouselContainer;
		dom.hide(this.chatToolConfirmationCarouselContainer);
		this._register(this.chatInputNoticeHubService.registerHost(this.noticeHost, this.container));
		this.chatInputNotificationContainer = elements.chatInputNotificationContainer;
		this._register(registerChatInputOnboardingHosts(
			this.noticeHost,
			{ voice: elements.voiceModeOnboardingContainer, dictation: elements.dictationOnboardingContainer },
			this.container,
			() => this.focus(),
			this.voiceModeOnboardingService,
			this.dictationOnboardingService,
		));
		this.chatGoalBannerContainer = elements.chatGoalBannerContainer;
		this.contextUsageWidgetContainer = elements.contextUsageWidgetContainer;
		this.statusToolbarContainer = elements.statusToolbarContainer;
		this.contextUsageWidgetHome = this.options.renderStyle === 'compact' ? toolbarsContainer : this.secondaryToolbarContainer;

		if (this.options.renderStyle === 'compact') {
			this.contextUsageWidgetHome.prepend(this.contextUsageWidgetContainer);
		}

		// Context usage widget — will be positioned in the toolbar after toolbars are created
		this.contextUsageWidget = this._register(this.instantiationService.createInstance(ChatContextUsageWidget));
		this.contextUsageWidget.setChatWidget(widget);
		this.contextUsageWidget.setSelectedModel(this._currentLanguageModel.get()?.identifier);
		this.contextUsageWidget.setModelConfigurationResolver(
			modelId => this.getModelConfiguration(modelId),
			this._modelConfigStore.onDidChange,
		);
		this.contextUsageWidgetContainer.appendChild(this.contextUsageWidget.domNode);

		if (this.options.enableImplicitContext && !this._implicitContext) {
			this._implicitContext = this._register(
				this.instantiationService.createInstance(ChatImplicitContexts),
			);
			this.setImplicitContextEnablement();

			this._register(this._implicitContext.onDidChangeValue(() => {
				this._indexOfLastAttachedContextDeletedWithKeyboard = -1;
				this._handleAttachedContextChange();
			}));
		} else if (!this.options.enableImplicitContext && this._implicitContext) {
			this._implicitContext?.dispose();
			this._implicitContext = undefined;
		}

		this.ensureNotificationWidget();

		this._register(this._attachmentModel.onDidChange((e) => {
			if (e.added.length > 0) {
				this._indexOfLastAttachedContextDeletedWithKeyboard = -1;
			}
			this._handleAttachedContextChange();
		}));

		this.renderChatEditingSessionState(null);

		// Only the input itself takes drags ahead of the pane around it, not the widgets stacked on it, such as notices.
		const dndTarget = this.options.dndContainer ?? container;
		this.dnd.addOverlay(dndTarget, dndTarget, this.inputContainer, this.options.dndChat ?? dndTarget);

		const inputScopedContextKeyService = this._register(this.contextKeyService.createScoped(inputContainer));
		ChatContextKeys.inChatInput.bindTo(inputScopedContextKeyService).set(true);
		this.currentlyEditingInputKey = ChatContextKeys.currentlyEditingInput.bindTo(inputScopedContextKeyService);
		this.editingSentRequestKey = ChatContextKeys.editingRequestType.bindTo(this.contextKeyService);
		const scopedInstantiationService = this._register(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, inputScopedContextKeyService])));

		const { historyNavigationBackwardsEnablement, historyNavigationForwardsEnablement } = this._register(registerAndCreateHistoryNavigationContext(inputScopedContextKeyService, this));
		this.historyNavigationBackwardsEnablement = historyNavigationBackwardsEnablement;
		this.historyNavigationForewardsEnablement = historyNavigationForwardsEnablement;

		const options: IEditorConstructionOptions = {
			...getSimpleEditorOptions(this.configurationService),
			// Monaco measures the font during construction, before the live font-size binding runs.
			...getChatInputEditorMetrics(this.options.inputEditorOptions, this.chatLayoutService.fontSize.get()),
		};
		options.overflowWidgetsDomNode = this.options.editorOverflowWidgetsDomNode;
		options.pasteAs = EditorOptions.pasteAs.defaultValue;
		options.readOnly = false;
		options.ariaLabel = this._getAriaLabel();
		options.fontFamily = DEFAULT_FONT_FAMILY;
		options.padding = this._getInputEditorPadding();
		options.cursorWidth = 1;
		options.wrappingStrategy = 'advanced';
		options.bracketPairColorization = { enabled: false };
		// Respect user's editor settings for auto-closing and auto-surrounding behavior
		options.autoClosingBrackets = this.configurationService.getValue('editor.autoClosingBrackets');
		options.autoClosingQuotes = this.configurationService.getValue('editor.autoClosingQuotes');
		options.autoSurround = this.configurationService.getValue('editor.autoSurround');
		options.quickSuggestions = this.options.inputEditorQuickSuggestions ?? false;
		options.suggest = {
			showIcons: true,
			showSnippets: false,
			showWords: true,
			showStatusBar: false,
			insertMode: 'insert',
			fitWidthToDetails: true,
			reopenOnDelete: true,
		};
		options.scrollbar = this.options.renderStyle === 'compact'
			? { ...(options.scrollbar ?? {}), vertical: 'hidden' }
			: {
				...(options.scrollbar ?? {}),
				vertical: 'auto',
				verticalScrollbarSize: 7,
			};
		options.stickyScroll = { enabled: false };

		this._inputEditorElement = dom.append(editorContainer, $(chatInputEditorContainerSelector));
		const editorOptions = getSimpleCodeEditorWidgetOptions();
		editorOptions.contributions?.push(...EditorExtensionsRegistry.getSomeEditorContributions([ContentHoverController.ID, GlyphHoverController.ID, DropIntoEditorController.ID, CopyPasteController.ID, LinkDetector.ID, InlineCompletionsController.ID, PlaceholderTextContribution.ID]));
		this._inputEditor = this._register(scopedInstantiationService.createInstance(CodeEditorWidget, this._inputEditorElement, options, editorOptions));
		this._register(this.bindInputEditorFontSize());
		this._register(bindChatInputInlineSuggestions(this._inputEditor, this.configurationService));
		// Same precedence as the widget's placeholder: the host's, then the selected agent's hint, then the session's.
		this._register(bindSandboxPlaceholder(this._inputEditor, () => (!this.inline && this.options.inputPlaceholder) || this.currentModeObs.get().argumentHint?.get() || widget.viewModel?.inputPlaceholder, this.sandboxToggleChecked));
		this.updateInputEditorFontFamily();
		this._register(addDisposableListener(this._inputEditorElement, dom.EventType.PASTE, e => this.handleTerminalCommandPaste(e), true));

		const hoverDelegate = this._register(createInstantHoverDelegate());
		const getWidget = () => this._widget;
		const getSessionResource = () => this._inputModelSessionResource ?? this._widget?.viewModel?.sessionResource;
		this._inlineAttachments = this._register(this.instantiationService.createInstance(ChatInlineAttachments, this._inputEditor, this._attachmentModel, {
			get widget() { return getWidget(); },
			get sessionResource() { return getSessionResource(); },
			createAttachmentWidget: (attachment, container, attachmentOptions) => this.createAttachmentWidget(attachment, container, { ...attachmentOptions, hoverDelegate }),
			removeAttachments: (attachments, explicit) => this.removeInlineAttachments(attachments, explicit),
			resetDragState: () => this.dnd.resetDragState(),
		}));
		this._register(this._inlineAttachments.onDidChange(() => this.renderAttachedContext()));
		// Pills render with the current model and file icon theme, as the attachments above the input do.
		const inlineAttachments = this._inlineAttachments;
		this._register(autorun(reader => {
			this._currentLanguageModel.read(reader);
			inlineAttachments.refresh();
		}));
		this._register(this.themeService.onDidFileIconThemeChange(() => inlineAttachments.refresh()));
		// A pill that starts a row leaves no text to click in front of, so clicking the padding beside a row of the input places
		// the cursor at that end of the row, as clicking beside the row in the editor does.
		this._register(dom.addDisposableListener(inputContainer, dom.EventType.MOUSE_DOWN, e => {
			if (e.button !== 0 || (e.target !== inputContainer && e.target !== editorContainer) || !inlineAttachments.isEnabled) {
				return;
			}
			const editorBox = this._inputEditorElement.getBoundingClientRect();
			const layout = this._inputEditor.getLayoutInfo();
			const contentLeft = editorBox.left + layout.contentLeft;
			const contentRight = contentLeft + layout.contentWidth;
			if (e.clientY < editorBox.top || e.clientY >= editorBox.bottom || (e.clientX >= contentLeft && e.clientX < contentRight)) {
				return;
			}
			const position = inlineAttachments.getPositionAtClientPoint(e.clientX < contentLeft ? contentLeft + 1 : contentRight - 1, e.clientY);
			if (position) {
				// The click would otherwise take focus away from the input.
				e.preventDefault();
				this._inputEditor.setPosition(position, 'mouse');
				this._inputEditor.focus();
			}
		}));

		const dictationRecording = ChatContextKeys.speechToTextRecording.bindTo(this.contextKeyService);
		const dictationPreparing = ChatContextKeys.speechToTextPreparing.bindTo(this.contextKeyService);
		const isDictationInputActive = observableFromEvent(
			this,
			Event.any(this.speechToTextService.onDidChangeState, this.speechToTextService.onDidChangePreparingModel, onDidChangeDictationEditor),
			() => isDictationActiveForEditor(this._inputEditor),
		);
		const updateDictationContextKeys = () => {
			const active = isDictationActiveForEditor(this._inputEditor);
			dictationRecording.set(active && this.speechToTextService.state === ChatSpeechToTextState.Recording);
			dictationPreparing.set(active && this.speechToTextService.isPreparingModel);
		};
		this._register(Event.any(this.speechToTextService.onDidChangeState, this.speechToTextService.onDidChangePreparingModel, onDidChangeDictationEditor)(updateDictationContextKeys));
		updateDictationContextKeys();

		SuggestController.get(this._inputEditor)?.forceRenderingAbove();
		options.overflowWidgetsDomNode?.classList.add('hideSuggestTextIcons');
		this._inputEditorElement.classList.add('hideSuggestTextIcons');

		// Prevent Enter key from creating new lines - but respect user's custom keybindings
		// Only prevent default behavior if ChatSubmitAction is bound to Enter AND its precondition is met
		this._register(this._inputEditor.onKeyDown((e) => {
			if (e.keyCode === KeyCode.Enter && !hasModifierKeys(e)) {
				// Check if ChatSubmitAction has a keybinding for plain Enter in the current context
				// This respects user's custom keybindings that disable the submit action
				for (const keybinding of this.keybindingService.lookupKeybindings(ChatSubmitAction.ID)) {
					const chords = keybinding.getDispatchChords();
					const isPlainEnter = chords.length === 1 && chords[0] === '[Enter]';
					if (isPlainEnter) {
						// Do NOT call stopPropagation() so the keybinding service can still process this event
						e.preventDefault();
						break;
					}
				}
			}
		}));

		const hostSubmit = this.options.hostSubmit;
		if (hostSubmit) {
			this._register(autorun(reader => {
				hostSubmit.canSubmit.read(reader);
				hostSubmit.hasContent?.read(reader);
				this._updateInputContentContextKeys();
			}));
		}

		this._register(this._inputEditor.onDidChangeModelContent(() => {
			const currentHeight = Math.min(this._inputEditor.getContentHeight(), this._effectiveInputEditorMaxHeight);
			// Toolbars below the text return beside it once it fits there, which need not change its height.
			if (currentHeight !== this.inputEditorHeight || this.inlineToolbarsBelowText) {
				this.inputEditorHeight = currentHeight;
				// Directly update editor layout - ResizeObserver will notify parent about height change
				if (this.cachedWidth) {
					this._layout(this.cachedWidth);
				}
			}

			this._updateInputContentContextKeys();

			// Update monospace state as the command prefix is typed/removed.
			this.updateInputEditorFontFamily();

			// Debounced sync to model for text changes
			this._syncTextDebounced.schedule();
		}));
		this._register(this._createDraftChangeListeners());
		this._register(this._inputEditor.onDidContentSizeChange(e => {
			if (e.contentHeightChanged && !this.ignoreInputEditorContentSizeChanges) {
				this.inputEditorHeight = !this.inline ? e.contentHeight : this.inputEditorHeight;
				// Directly update editor layout - ResizeObserver will notify parent about height change
				if (this.cachedWidth) {
					this._layout(this.cachedWidth);
				}
			}
		}));
		this._register(this._inputEditor.onDidFocusEditorText(() => {
			this.inputEditorHasFocus.set(true);
			this._onDidFocus.fire();
			inputContainer.classList.toggle('focused', true);
			setChatInputStackInputFocused(inputContainer, true);
		}));
		this._register(this._inputEditor.onDidBlurEditorText(() => {
			this.inputEditorHasFocus.set(false);
			inputContainer.classList.toggle('focused', false);
			setChatInputStackInputFocused(inputContainer, false);

			this._onDidBlur.fire();
		}));
		this._register(this._inputEditor.onDidBlurEditorWidget(() => {
			CopyPasteController.get(this._inputEditor)?.clearWidgets();
			DropIntoEditorController.get(this._inputEditor)?.clearWidgets();
		}));

		const { location } = this.getWidgetLocationInfo(widget);
		const focusedWidget = observableFromEvent(this, this.chatWidgetService.onDidChangeFocusedSession, () => this.chatWidgetService.lastFocusedWidget);
		const voiceSessionResource = observableFromEvent(this, widget.onDidChangeViewModel, () => widget.viewModel?.sessionResource);
		const isVoiceInputActive = derived(this, reader => focusedWidget.read(reader) === widget);
		const isVoiceSessionActive = derived(this, reader => {
			const target = this.voiceSessionController.targetSession.read(reader);
			const hasDraftTarget = this.voiceSessionController.hasDraftTarget.read(reader);
			const resource = voiceSessionResource.read(reader);
			return isVoiceSessionActiveForInput(isVoiceInputActive.read(reader), target, hasDraftTarget, resource, this.options.ownsDraftVoiceSession?.read(reader));
		});

		const inputPickerCompactStates = new Map<string, ISettableObservable<boolean>>();
		const inputPickerMinimalStates = new Map<string, ISettableObservable<boolean>>();
		const secondaryPickerCompactStates = new Map<string, ISettableObservable<boolean>>();
		const secondaryPickerMinimalStates = new Map<string, ISettableObservable<boolean>>();
		const inputOverflowPickerHandlers = new Map<string, (anchor: HTMLElement) => void>();
		const secondaryOverflowPickerHandlers = new Map<string, (anchor: HTMLElement) => void>();
		const getCompactState = (states: Map<string, ISettableObservable<boolean>>, actionId: string): ISettableObservable<boolean> => {
			let state = states.get(actionId);
			if (!state) {
				state = observableValue(this, false);
				states.set(actionId, state);
			}
			return state;
		};
		const getInputPickerOptions = (actionId: string): IChatInputPickerOptions => ({
			getOverflowAnchor: () => this.inputActionsToolbar.getElement(),
			actionContext: { widget },
			compact: getCompactState(inputPickerCompactStates, actionId),
			minimal: actionId === OpenModelPickerAction.ID ? getCompactState(inputPickerMinimalStates, actionId) : undefined,
		});
		const getSecondaryPickerOptions = (actionId: string): IChatInputPickerOptions => ({
			getOverflowAnchor: () => this.secondaryToolbar.getElement(),
			actionContext: { widget },
			compact: getCompactState(secondaryPickerCompactStates, actionId),
			minimal: actionId === OpenModelPickerAction.ID ? getCompactState(secondaryPickerMinimalStates, actionId) : undefined,
		});
		const showOverflowPicker = (factory: () => ShowableActionViewItem | undefined, anchor: HTMLElement): void => {
			const item = factory();
			if (!item) {
				return;
			}
			this.overflowPickerWidget.value = item;
			item.render(dom.$('.chat-overflow-picker-item'));
			item.show(anchor);
		};
		const showRegisteredOverflowPicker = (factory: IActionViewItemFactory, action: IAction, anchor: HTMLElement): boolean => {
			const item = factory(action, { hoverDelegate }, this.instantiationService, dom.getWindow(anchor).vscodeWindowId);
			if (!isShowableActionViewItem(item)) {
				item?.dispose();
				return false;
			}
			this.overflowPickerWidget.value = item;
			item.render(dom.$('.chat-overflow-picker-item'));
			item.show(anchor);
			return true;
		};
		const getOverflowAction = (
			action: IAction,
			menuId: MenuId,
			handlers: ReadonlyMap<string, (anchor: HTMLElement) => void>,
			getAnchor: () => HTMLElement | undefined,
			fallbackAnchor: HTMLElement,
			hostHandler?: (actionId: string, anchor: HTMLElement) => boolean,
		): IAction => {
			const handler = handlers.get(action.id);
			const registeredFactory = this.actionViewItemService.lookUp(menuId, action.id);
			if (!handler && !hostHandler && !registeredFactory) {
				return action;
			}
			return createOverflowAction(action, () => {
				const overflowAnchor = getAnchor();
				const anchor = overflowAnchor ?? fallbackAnchor;
				dom.getWindow(anchor).setTimeout(() => {
					overflowAnchor?.focus();
					if (handler) {
						handler(anchor);
					} else if (hostHandler?.(action.id, anchor)) {
						return;
					} else if (registeredFactory && showRegisteredOverflowPicker(registeredFactory, action, anchor)) {
						return;
					} else {
						void action.run(createChatInputToolbarContext(widget));
					}
				}, 0);
			});
		};

		const shorterChatInputActionIds = new Set<string>([
			OpenModePickerAction.ID,
			ConfigureToolsAction.ID,
		]);
		const getInputActionMinWidth = (action: IAction): number | undefined => {
			if (action.id === OpenModelPickerAction.ID) {
				return this.modelWidget?.minimumWidth ?? 60;
			}
			if (shorterChatInputActionIds.has(action.id)) {
				return CHAT_INPUT_COMPACT_PICKER_WIDTH;
			}
			return inputPickerCompactStates.get(action.id)?.get() ? CHAT_INPUT_COMPACT_PICKER_WIDTH : undefined;
		};

		this._register(dom.addStandardDisposableListener(toolbarsContainer, dom.EventType.CLICK, e => this.inputEditor.focus()));
		if (inputToolbarContainer !== toolbarsContainer) {
			this._register(dom.addStandardDisposableListener(inputToolbarContainer, dom.EventType.CLICK, e => this.inputEditor.focus()));
		}
		this._register(dom.addStandardDisposableListener(this.attachmentsContainer, dom.EventType.CLICK, e => this.inputEditor.focus()));
		const inputToolbarMenu = this.options.menus.inputToolbar ?? MenuId.ChatInput;
		// Retain the original menu eligibility when placement removes the toolbar action.
		const modePickerContext = this.contextKeyService.createOverlay([[ChatContextKeys.agentPickerInAttachContext.key, false]]);
		this.modePickerMenu = this._register(this.menuService.createMenu(this.inlineInputToolbars ? MenuId.ChatInputSecondary : inputToolbarMenu, modePickerContext));
		const createModelPicker = (action: MenuItemAction, pickerOptions: IChatInputPickerOptions, overflowPickerHandlers: Map<string, (anchor: HTMLElement) => void>): ModelPickerActionItem => {
			if (!this._currentLanguageModel.get()) {
				this._modelSelectionDiagnostics.report('no-model-at-toolbar-build', {}, 'info');
				this.setCurrentLanguageModelToDefault();
			}

			const itemDelegate: IModelPickerDelegate = this._createModelPickerDelegate();
			const createPicker = () => this.instantiationService.createInstance(ModelPickerActionItem, action, itemDelegate, pickerOptions);
			overflowPickerHandlers.set(action.id, anchor => showOverflowPicker(createPicker, anchor));
			return this.modelWidget = createPicker();
		};
		const createModePicker = (action: MenuItemAction, pickerOptions: IChatInputPickerOptions, overflowPickerHandlers: Map<string, (anchor: HTMLElement) => void>): ModePickerActionItem => {
			const delegate: IModePickerDelegate = this._createModePickerDelegate();
			const createPicker = () => this.instantiationService.createInstance(ModePickerActionItem, action, delegate, pickerOptions);
			overflowPickerHandlers.set(action.id, anchor => showOverflowPicker(createPicker, anchor));
			return this.modeWidget = createPicker();
		};
		this.inputActionsToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, this.options.renderInputToolbarBelowInput ? this.attachmentsContainer : inputToolbarContainer, inputToolbarMenu, {
			telemetrySource: this.options.menus.telemetrySource,
			menuOptions: { shouldForwardArgs: true },
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
			hoverDelegate,
			// In line with the text, the toolbar holds no pickers that could collapse
			responsiveBehavior: this.inlineInputToolbars ? undefined : {
				enabled: true,
				kind: 'last',
				minItems: 2,
				actionMinWidth: 48,
				// Let the pickers yield to the execute toolbar so that a narrow
				// input never pushes the send button out of view.
				reserveMinWidth: false,
				getActionMinWidth: getInputActionMinWidth,
				allowOverflow: () => this._inputPickerResponsiveLayout?.areAllItemsCompact() === true,
				getOverflowAction: (action, getAnchor) => getOverflowAction(action, inputToolbarMenu, inputOverflowPickerHandlers, getAnchor, inputToolbarContainer),
			},
			actionViewItemProvider: (action, options) => {
				if (action.id === CHAT_ATTACH_CONTEXT_ACTION_ID && action instanceof MenuItemAction) {
					return this.attachContextActionViewItem = this.instantiationService.createInstance(MenuEntryActionViewItem, action, options);
				}
				// Phone-layout branch: when an agents-window phone presenter
				// is active, replace the desktop Mode + Model pickers with a
				// single chip that opens a unified bottom sheet. The Mode
				// action is hidden so its slot is not duplicated; the chip
				// (mounted on the Model action's slot) opens both pickers
				// from one tap. Mirrors the empty new-chat experience in
				// `vs/sessions` (see `MobileChatInputConfigPicker`).
				if (this.chatPhoneInputPresenter.enabled.get()) {
					if (action.id === OpenModelPickerAction.ID && action instanceof MenuItemAction) {
						if (!this._currentLanguageModel.get()) {
							this.setCurrentLanguageModelToDefault();
						}
						const modelDelegate = this._createModelPickerDelegate();
						const modeDelegate = this._createModePickerDelegate();
						return this.chatPhoneInputPresenter.createActionViewItem?.(action, modeDelegate, modelDelegate)
							?? this.instantiationService.createInstance(MobileChatInputCombinedPickerActionItem, action, modeDelegate, modelDelegate);
					} else if (action.id === OpenModePickerAction.ID && action instanceof MenuItemAction) {
						return new HiddenActionViewItem(action);
					}
				}

				if (action.id === OpenModelPickerAction.ID && action instanceof MenuItemAction) {
					return createModelPicker(action, getInputPickerOptions(action.id), inputOverflowPickerHandlers);
				} else if (action.id === OpenModePickerAction.ID && action instanceof MenuItemAction) {
					return createModePicker(action, getInputPickerOptions(action.id), inputOverflowPickerHandlers);
				} else if ((action.id === OpenSessionTargetPickerAction.ID || action.id === OpenDelegationPickerAction.ID) && action instanceof MenuItemAction) {
					// Use provided delegate if available, otherwise create default delegate
					const delegate: ISessionTypePickerDelegate = this.options.sessionTypePickerDelegate ?? {
						getActiveSessionProvider: () => {
							return this.getActiveSessionTypeForDelegation();
						},
						getSessionResource: () => this._currentSessionResourceObservable.get(),
						getPendingDelegationTarget: () => {
							return this._pendingDelegationTarget;
						},
						setPendingDelegationTarget: (provider: AgentSessionTarget) => {
							this.setPendingDelegationTarget(provider);
						},
						hasGitRepository: () => this.hasWorkspaceScmRepository(),
					};
					const isWelcomeViewMode = !!this.options.sessionTypePickerDelegate?.setActiveSessionProvider;
					const Picker = (action.id === OpenSessionTargetPickerAction.ID || isWelcomeViewMode) ? SessionTypePickerActionItem : DelegationSessionPickerActionItem;
					const createPicker = () => this.instantiationService.createInstance(Picker, action, location === ChatWidgetLocation.Editor ? 'editor' : 'sidebar', delegate, getInputPickerOptions(action.id), this.inputUri);
					inputOverflowPickerHandlers.set(action.id, anchor => showOverflowPicker(createPicker, anchor));
					const picker = createPicker();
					if (picker instanceof DelegationSessionPickerActionItem) {
						this.delegationWidget = picker;
					} else {
						this.sessionTargetWidget = picker;
						this.reopenSessionTargetPickerAfterRender();
					}
					return picker;
				} else if (action.id === ChatSessionPrimaryPickerAction.ID && action instanceof MenuItemAction) {
					const createPicker = () => {
						// Cloud sessions render their option-group pickers (e.g. branch) on the primary toolbar
						const widgets = this.createChatSessionPickerWidgets(action, getInputPickerOptions(action.id));
						return widgets.length === 0 ? undefined : this.instantiationService.createInstance(ChatSessionPickersContainerActionItem, action, widgets);
					};
					inputOverflowPickerHandlers.set(action.id, anchor => showOverflowPicker(createPicker, anchor));
					return createPicker() ?? new HiddenActionViewItem(action);
				}
				return undefined;
			}
		}));
		this.inputActionsToolbar.getElement().classList.add('chat-input-toolbar');
		this.inputActionsToolbar.context = createChatInputToolbarContext(widget);
		this._register(this.inputActionsToolbar.onDidChangeMenuItems(() => {
			this._onDidChangeAttachContextButton.fire();
			this.updateChatSessionPickerContainer();
			if (this.cachedWidth && typeof this.cachedInputToolbarWidth === 'number' && this.cachedInputToolbarWidth !== this.inputActionsToolbar.getItemsWidth()) {
				this._toolbarRelayoutScheduler.schedule();
			}
		}));
		// When the phone-input presenter flips between enabled/disabled (e.g.
		// device rotation crossing the phone breakpoint), the action view item
		// provider above will return different items. Force the toolbar to
		// re-evaluate its items so the chip / desktop pickers swap in.
		let lastPhoneEnabled = this.chatPhoneInputPresenter.enabled.get();
		this._register(autorun(reader => {
			const enabled = this.chatPhoneInputPresenter.enabled.read(reader);
			if (enabled !== lastPhoneEnabled) {
				lastPhoneEnabled = enabled;
				this.inputActionsToolbar.refresh();
				this.updateChatSessionPickerContainer();
			}
		}));
		const secondaryExecuteMenu = this._register(this.menuService.createMenu(MenuId.ChatExecuteSecondary, this.contextKeyService));
		const secondaryExecuteActions = () => getFlatActionBarActions(secondaryExecuteMenu.getActions({ shouldForwardArgs: true }));
		const hasSecondaryExecuteActions = ChatContextKeys.hasSecondaryExecuteActions.bindTo(this.contextKeyService);
		hasSecondaryExecuteActions.set(secondaryExecuteActions().length > 0);
		this._register(toDisposable(() => hasSecondaryExecuteActions.reset()));
		this._register(secondaryExecuteMenu.onDidChange(() => {
			hasSecondaryExecuteActions.set(secondaryExecuteActions().length > 0);
			this.executeToolbar?.refresh();
		}));
		this.executeToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, toolbarsContainer, this.options.menus.executeToolbar, {
			telemetrySource: this.options.menus.telemetrySource,
			menuOptions: {
				shouldForwardArgs: true
			},
			hoverDelegate,
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
			actionViewItemProvider: (action, options) => {
				if (action.id === AICustomizationManagementCommands.OpenEditor && action instanceof MenuItemAction) {
					return this.instantiationService.createInstance(ChatCustomizationsActionViewItem, action, options, this.instantiationService.createInstance(ChatCustomizationsHover), 'chatInput', undefined, false, undefined);
				}
				if (action.id === CHAT_ATTACH_CONTEXT_ACTION_ID && action instanceof MenuItemAction) {
					return this.attachContextActionViewItem = this.instantiationService.createInstance(MenuEntryActionViewItem, action, options);
				}
				if (action.id === ChatVoiceInputModeAction.ID) {
					return this.instantiationService.createInstance(VoiceInputModeActionViewItem, action, {
						isActive: isVoiceInputActive,
						isDictationActive: isDictationInputActive,
						isVoiceActive: isVoiceSessionActive,
					});
				}
				if ((action.id === ChatSubmitAction.ID || action.id === ChatEditingSessionSubmitAction.ID) && action instanceof MenuItemAction) {
					const hasSecondaryActions = secondaryExecuteActions().length > 0;
					const submitLabel = this.options.hostSubmit?.label;
					const submitLabelOnly = this.options.hostSubmit?.labelOnly;
					const createPrimaryAction = () => this.instantiationService.createInstance(class extends MenuEntryActionViewItem {
						override render(container: HTMLElement): void {
							super.render(container);
							container.classList.toggle('chat-submit-button', !hasSecondaryActions);
							if (submitLabel) {
								const labelElement = dom.append(container, dom.$('span.chat-submit-button-label'));
								labelElement.setAttribute('aria-hidden', 'true');
								this._register(autorun(reader => {
									const label = submitLabel.read(reader);
									const labelOnly = !!label && !!submitLabelOnly?.read(reader);
									labelElement.textContent = label ?? '';
									if (this.label) {
										this.label.textContent = labelOnly ? label : '';
									}
									container.classList.toggle('labeled', !!label);
									container.classList.toggle('label-only', labelOnly);
									if (hasSecondaryActions) {
										container.parentElement?.classList.toggle('chat-submit-button-label-only', labelOnly);
									}
									container.classList.toggle('chat-submit-button', !hasSecondaryActions || !!label);
									this.updateAriaLabel();
									this.updateTooltip();
								}));
							}
						}

						protected override updateAriaLabel(): void {
							super.updateAriaLabel();
							const label = submitLabel?.get();
							if (label) {
								this.label?.setAttribute('aria-label', label);
							}
						}

						protected override getTooltip(): string {
							return submitLabelOnly?.get() && submitLabel?.get() || super.getTooltip();
						}
					}, action, options);
					return hasSecondaryActions
						? this.instantiationService.createInstance(ChatQueuePickerActionItem, action, { ...options, primaryAction: createPrimaryAction() })
						: createPrimaryAction();
				}
				if ((action.id === ChatSpeechToTextPreparingAction.ID || action.id === ChatSpeechToTextConnectingAction.ID) && action instanceof MenuItemAction) {
					return this.instantiationService.createInstance(DictationDownloadActionViewItem, action, options);
				}
				if (action.id === ToggleChatSpeechToTextAction.ID && action instanceof MenuItemAction) {
					return this.instantiationService.createInstance(DictationActionViewItem, action, options, isDictationInputActive);
				}
				// Voice Mode mic button: add a right-click context menu (Select
				// Microphone / Disable Voice Mode) mirroring dictation. While
				// listening the toolbar swaps the start action for the
				// push-to-talk stop action, so cover both so the menu stays put.
				if ((action.id === 'agentsVoice.startVoiceInChat' || action.id === 'agentsVoice.pttStopInChat') && action instanceof MenuItemAction) {
					return this.instantiationService.createInstance(VoiceModeActionViewItem, action, options);
				}
				return undefined;
			},
		}));
		this.executeToolbar.getElement().classList.add('chat-execute-toolbar');
		this.executeToolbar.context = createChatInputToolbarContext(widget);
		// The lone dictation / Voice Mode control drops its circular border and
		// only regains it when both share the row (see the matching rules in
		// chat.css). Count the voice-input actions from the toolbar's action
		// model — matching the same icon set the CSS keys off — rather than
		// querying the DOM.
		const voiceInputActionIconClasses = new Set([
			Codicon.micCompact, Codicon.micFilled, Codicon.micDownloadCompact,
			Codicon.voiceModeCompact, Codicon.loadingCompact, Codicon.debugDisconnectCompact,
		].map(icon => ThemeIcon.asClassName(icon)));
		const updateVoiceInputActionBorder = () => {
			let voiceInputActionCount = 0;
			for (let i = 0; ; i++) {
				const action = this.executeToolbar.getItemAction(i);
				if (!action) {
					break;
				}
				if (action.class && voiceInputActionIconClasses.has(action.class)) {
					voiceInputActionCount++;
				}
			}
			this.executeToolbar.getElement().classList.toggle('chat-voice-input-actions-multiple', voiceInputActionCount > 1);
		};
		updateVoiceInputActionBorder();
		this._register(this.executeToolbar.onDidChangeMenuItems(() => {
			this._onDidChangeAttachContextButton.fire();
			updateVoiceInputActionBorder();
			if (this.cachedWidth && typeof this.cachedExecuteToolbarWidth === 'number' && this.cachedExecuteToolbarWidth !== this.executeToolbar.getItemsWidth()) {
				this._toolbarRelayoutScheduler.schedule();
			}
		}));
		if (this.options.menus.inputSideToolbar) {
			const toolbarSide = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, inputAndSideToolbar, this.options.menus.inputSideToolbar, {
				telemetrySource: this.options.menus.telemetrySource,
				menuOptions: {
					shouldForwardArgs: true
				},
				hoverDelegate
			}));
			this.inputSideToolbarContainer = toolbarSide.getElement();
			toolbarSide.getElement().classList.add('chat-side-toolbar');
			toolbarSide.context = createChatInputToolbarContext(widget);
		}

		// Secondary toolbar (permissions) — below the input box.
		// Compact-capable pickers use their 22px control width as the responsive
		// floor so icon-only items do not retain empty space from the labeled form.
		// The tunnel-sharing toggle has no chevron and can collapse further.
		const secondaryPickerMinWidths = new Map<string, number>([
			[OpenSessionTargetPickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[OpenDelegationPickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[OpenPermissionPickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[ChatSessionPrimaryPickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[OpenAgentHostModePickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			['sessions.agentHost.runningSessionModePicker', CHAT_INPUT_COMPACT_PICKER_WIDTH],
			['sessions.agentHost.runningSessionConfigPicker', CHAT_INPUT_COMPACT_PICKER_WIDTH],
			['sessions.agentHost.runningSessionPermissionModePicker', CHAT_INPUT_COMPACT_PICKER_WIDTH],
			['sessions.agentHost.runningSessionCodexApprovalsPicker', CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[OpenAgentHostAutoApprovePickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[OpenAgentHostPermissionModePickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[OpenAgentHostCodexApprovalsPickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[OpenAgentHostFolderPickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[OpenModePickerAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			[ConfigureToolsAction.ID, CHAT_INPUT_COMPACT_PICKER_WIDTH],
			['sessions.tunnelHost.toggleSharing', 16],
		]);
		const checkoutBranchContainer = dom.$('.chat-secondary-generic-chips');
		const checkoutBranchPicker = this.options.renderSecondaryToolbar !== false
			? this._register(this.instantiationService.createInstance(AgentHostCheckoutBranchPicker, widget))
			: undefined;
		checkoutBranchPicker?.render(checkoutBranchContainer);
		const getSecondaryToolbarAvailableWidth = (): number => {
			const laneWidth = responsivePickerContainer.getBoundingClientRect().width;
			if (checkoutBranchContainer.parentElement !== responsivePickerContainer || checkoutBranchContainer.getClientRects().length === 0) {
				return laneWidth;
			}
			const gap = Number.parseFloat(dom.getWindow(responsivePickerContainer).getComputedStyle(responsivePickerContainer).columnGap) || 0;
			return Math.max(0, laneWidth - checkoutBranchContainer.getBoundingClientRect().width - gap);
		};
		const agentHostPermissions = this._register(new MutableDisposable<AgentHostChatInputPicker>());
		let folderPicker: AgentHostFolderPickerActionItem | undefined;
		if (this.options.renderSecondaryToolbar !== false) {
			this.secondaryToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, responsivePickerContainer, MenuId.ChatInputSecondary, {
				telemetrySource: this.options.menus.telemetrySource,
				menuOptions: { shouldForwardArgs: true },
				hiddenItemStrategy: HiddenItemStrategy.NoHide,
				hoverDelegate,
				responsiveBehavior: {
					enabled: true,
					kind: 'all',
					minItems: 1,
					actionMinWidth: 48,
					// A folder chip that always shows its name needs its width, which it does not give up as compact pickers do
					getActionMinWidth: action => (action.id === OpenAgentHostFolderPickerAction.ID ? folderPicker?.getMinimumWidth() : undefined)
						?? (action.id === OpenModelPickerAction.ID ? this.modelWidget?.minimumWidth ?? 60 : undefined)
						?? secondaryPickerMinWidths.get(action.id) ?? (secondaryPickerCompactStates.get(action.id)?.get() ? 22 : undefined),
					observedElement: responsivePickerContainer,
					getAvailableWidth: getSecondaryToolbarAvailableWidth,
					allowOverflow: () => this._secondaryPickerResponsiveLayout?.areAllItemsCompact() === true,
					getOverflowAction: (action, getAnchor) => getOverflowAction(action, MenuId.ChatInputSecondary, secondaryOverflowPickerHandlers, getAnchor, responsivePickerContainer, this.options.secondaryToolbarOverflowActionHandler),
				},
				actionViewItemProvider: (action, options) => {
					const agentHostPickerProperty = getAgentHostPickerProperty(action.id);
					const customSecondaryItem = this.options.secondaryToolbarActionViewItemProvider?.(action, options);
					if (customSecondaryItem) {
						getCompactState(secondaryPickerCompactStates, action.id);
						return customSecondaryItem;
					}
					if (action.id === OpenModelPickerAction.ID && action instanceof MenuItemAction) {
						return createModelPicker(action, getSecondaryPickerOptions(action.id), secondaryOverflowPickerHandlers);
					} else if (action.id === OpenModePickerAction.ID && action instanceof MenuItemAction) {
						return createModePicker(action, getSecondaryPickerOptions(action.id), secondaryOverflowPickerHandlers);
					} else if ((action.id === OpenSessionTargetPickerAction.ID || action.id === OpenDelegationPickerAction.ID) && action instanceof MenuItemAction) {
						const delegate: ISessionTypePickerDelegate = this.options.sessionTypePickerDelegate ?? {
							getActiveSessionProvider: () => {
								return this.getActiveSessionTypeForDelegation();
							},
							getSessionResource: () => this._currentSessionResourceObservable.get(),
							getPendingDelegationTarget: () => {
								return this._pendingDelegationTarget;
							},
							setPendingDelegationTarget: (provider: AgentSessionTarget) => {
								this.setPendingDelegationTarget(provider);
							},
							hasGitRepository: () => this.hasWorkspaceScmRepository(),
						};
						const isWelcomeViewMode = !!this.options.sessionTypePickerDelegate?.setActiveSessionProvider;
						const Picker = (action.id === OpenSessionTargetPickerAction.ID || isWelcomeViewMode) ? SessionTypePickerActionItem : DelegationSessionPickerActionItem;
						const createPicker = () => this.instantiationService.createInstance(Picker, action, location === ChatWidgetLocation.Editor ? 'editor' : 'sidebar', delegate, getSecondaryPickerOptions(action.id), this.inputUri);
						secondaryOverflowPickerHandlers.set(action.id, anchor => showOverflowPicker(createPicker, anchor));
						const picker = createPicker();
						if (picker instanceof DelegationSessionPickerActionItem) {
							this.delegationWidget = picker;
						} else {
							this.sessionTargetWidget = picker;
							this.reopenSessionTargetPickerAfterRender();
						}
						return picker;
					} else if (action.id === OpenPermissionPickerAction.ID && action instanceof MenuItemAction) {
						const delegate: IPermissionPickerDelegate = {
							currentPermissionLevel: this._currentPermissionLevel,
							setPermissionLevel: (level: ChatPermissionLevel) => {
								this.setPermissionLevel(level);
							},
							getExtensionPermissions: () => {
								const sessionResource = this.getCurrentSessionResource();
								const group = this.getActiveExtensionPermissionGroup(sessionResource);
								if (!group) {
									return undefined;
								}
								const current = sessionResource ? this.chatSessionsService.getSessionOption(sessionResource, group.id) : undefined;
								const defaultId = group.selected?.id ?? group.items.find(i => i.default)?.id;
								const rawSelectedId = current === undefined
									? defaultId
									: typeof current === 'string' ? current : current.id;
								const selectedId = rawSelectedId !== undefined && group.items.some(i => i.id === rawSelectedId)
									? rawSelectedId
									: defaultId;
								const sessionType = sessionResource
									? getChatSessionType(sessionResource)
									: (this.options.sessionTypePickerDelegate?.getActiveSessionProvider?.() ?? '');
								return { sessionType, groupId: group.id, items: group.items, selectedId };
							},
							setExtensionPermission: (groupId: string, item: IChatSessionProviderOptionItem) => {
								this.updateOptionContextKey(groupId, item.id);
								this.getOrCreateOptionEmitter(groupId).fire(item);
								const sessionResource = this.getCurrentSessionResource();
								if (sessionResource) {
									this.chatSessionsService.setSessionOption(sessionResource, groupId, item);
								}
								this.permissionWidget?.refresh();
							},
							isSandboxToggleApplicable: () => this.localSandboxToggleAvailable.get(),
							sandboxEnabled: this.localSandboxToggleChecked,
						};
						const createPicker = () => this.instantiationService.createInstance(PermissionPickerActionItem, action, delegate, getSecondaryPickerOptions(action.id));
						secondaryOverflowPickerHandlers.set(action.id, anchor => showOverflowPicker(createPicker, anchor));
						const widget = createPicker();
						this.permissionWidget = widget;
						this.permissionWidgetDisposeListener.value = widget.onDidDispose(() => {
							if (this.permissionWidget === widget) {
								this.permissionWidget = undefined;
							}
							this.permissionWidgetDisposeListener.clear();
						});
						return widget;
					} else if (agentHostPickerProperty && action instanceof MenuItemAction) {
						if (this.options.isSessionsWindow) {
							return new HiddenActionViewItem(action);
						}
						getCompactState(secondaryPickerCompactStates, action.id);
						const createPicker = () => this.instantiationService.createInstance(AgentHostChatInputPicker, widget, agentHostPickerProperty);
						const retainPicker = action.id === OpenAgentHostAutoApprovePickerAction.ID;
						const picker = retainPicker ? agentHostPermissions.value ?? (agentHostPermissions.value = createPicker()) : createPicker();
						secondaryOverflowPickerHandlers.set(action.id, anchor => {
							if (retainPicker) {
								picker.show(anchor);
							} else {
								const overflowPicker = createPicker();
								this.overflowPickerWidget.value = overflowPicker;
								overflowPicker.show(anchor);
							}
						});
						this.agentHostPickers.set(agentHostPickerProperty, picker);
						return new AgentHostChatInputPickerActionViewItem(action, picker, () => {
							if (this.agentHostPickers.get(agentHostPickerProperty) === picker) {
								this.agentHostPickers.delete(agentHostPickerProperty);
							}
						}, retainPicker);
					} else if (action.id === ToggleAgentHostNewWorktreeAction.ID) {
						return createNewWorktreeCheckboxViewItem(action, options, this.instantiationService);
					} else if (action.id === OpenAgentHostFolderPickerAction.ID && action instanceof MenuItemAction) {
						if (this.options.isSessionsWindow) {
							return new HiddenActionViewItem(action);
						}
						const createPicker = () => this.instantiationService.createInstance(AgentHostFolderPickerActionItem, action, widget, getSecondaryPickerOptions(action.id));
						secondaryOverflowPickerHandlers.set(action.id, anchor => showOverflowPicker(createPicker, anchor));
						folderPicker = createPicker();
						return folderPicker;
					} else if (action.id === ChatSessionPrimaryPickerAction.ID && action instanceof MenuItemAction) {
						const createPicker = () => {
							const widgets = this.createChatSessionPickerWidgets(action, getSecondaryPickerOptions(action.id));
							return widgets.length === 0 ? undefined : this.instantiationService.createInstance(ChatSessionPickersContainerActionItem, action, widgets);
						};
						secondaryOverflowPickerHandlers.set(action.id, anchor => showOverflowPicker(createPicker, anchor));
						return createPicker() ?? new HiddenActionViewItem(action);
					}
					return undefined;
				}
			}));
			this.secondaryToolbar.getElement().classList.add('chat-secondary-input-toolbar');
			this.secondaryToolbar.context = createChatInputToolbarContext(widget);
			this._register(Event.runAndSubscribe(this.secondaryToolbar.onDidChangeMenuItems, () => {
				if (!this.secondaryToolbar.hasPrimaryAction(OpenAgentHostAutoApprovePickerAction.ID)) {
					agentHostPermissions.clear();
				}
				this.sandboxToggleSource.set(agentHostPermissions.value?.sandboxToggleChecked ?? (this.secondaryToolbar.hasPrimaryAction(OpenPermissionPickerAction.ID) ? this.localSandboxToggleChecked : undefined), undefined);
			}));
		}
		dom.append(responsivePickerContainer, checkoutBranchContainer);
		if (this.options.renderSecondaryToolbar !== false) {
			this._register(this.secondaryToolbar.onDidChangeMenuItems(() => {
				this.updateChatSessionPickerContainer();
			}));
		}

		// Extension-contributed status indicators; non-responsive so items don't collapse.
		if (this.options.renderStatusToolbar !== false) {
			const statusToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, this.statusToolbarContainer, MenuId.ChatInputStatus, {
				telemetrySource: this.options.menus.telemetrySource,
				menuOptions: { shouldForwardArgs: true },
				hiddenItemStrategy: HiddenItemStrategy.NoHide,
				hoverDelegate,
			}));
			statusToolbar.getElement().classList.add('chat-input-status-toolbar');
			statusToolbar.context = createChatInputToolbarContext(widget);
		}

		const inputToolbarElement = this.inputActionsToolbar.getElement();
		this._inputPickerResponsiveLayout = this._register(new ChatInputPickerResponsiveLayout('ChatInputPart.primaryPicker', inputToolbarElement, {
			getItems: () => getToolbarPickerResponsiveItems(this.inputActionsToolbar, inputPickerCompactStates, inputPickerMinimalStates, this._agentPickerInAttachContext.get() ? OpenModePickerAction.ID : undefined),
			hasOverflow: () => this.inputActionsToolbar.hasOverflow(),
			relayout: () => this.inputActionsToolbar.relayout(),
		}));

		const getSecondaryToolbarResponsiveItems = (): IChatInputPickerResponsiveLayoutItem[] => {
			const pickers = getToolbarPickerResponsiveItems(this.secondaryToolbar, secondaryPickerCompactStates, secondaryPickerMinimalStates, this._agentPickerInAttachContext.get() ? OpenModePickerAction.ID : undefined);
			if (!this.inlineInputToolbars) {
				return pickers;
			}
			// The model picker, at the end of the row, truncates its name while the pickers before it compact.
			return [
				...pickers.map(picker => picker.canShrink ? { ...picker, compactsLast: true } : picker),
				...getToolbarFixedResponsiveItems(this.secondaryToolbar, secondaryPickerCompactStates),
			];
		};
		if (this.options.renderSecondaryToolbar !== false) {
			this._secondaryPickerResponsiveLayout = this._register(new ChatInputPickerResponsiveLayout('ChatInputPart.secondaryPicker', responsivePickerContainer, {
				getItems: () => [
					...getSecondaryToolbarResponsiveItems(),
					...(checkoutBranchPicker?.getCompactableElements() ?? [])
						.map(element => ({
							element,
							isCompact: () => element.classList.contains('compact-picker'),
							setCompact: (compact: boolean) => element.classList.toggle('compact-picker', compact),
						})),
				],
				hasOverflow: () => this.secondaryToolbar.hasOverflow(),
				relayout: () => this.secondaryToolbar.relayout(),
			}));
		}

		this._inputPickerResponsiveLayout.layout();
		this._secondaryPickerResponsiveLayout?.layout();

		let inputModel = this.modelService.getModel(this.inputUri);
		let createdInputModel: ITextModel | undefined;
		if (!inputModel) {
			inputModel = createdInputModel = this.modelService.createModel('', null, this.inputUri, false);
		}

		const inputModelReference = this.textModelResolverService.createModelReference(this.inputUri);
		if (createdInputModel) {
			const model = createdInputModel;
			this._register(toDisposable(() => {
				// Keep the model alive until reference acquisition settles. Otherwise
				// immediate widget disposal can remove it while TextResourceEditorModel
				// is still resolving the existing model handle.
				void inputModelReference.then(
					() => model.dispose(),
					() => model.dispose()
				);
			}));
		}
		inputModelReference.then(ref => {
			// make sure to hold a reference so that the model doesn't get disposed by the text model service
			if (this._store.isDisposed) {
				ref.dispose();
				return;
			}
			this._register(ref);
		}, error => {
			// Disposal can race the asynchronous reference acquisition when a chat
			// widget closes immediately after rendering.
			if (!this._store.isDisposed) {
				onUnexpectedError(error);
			}
		});

		this.inputModel = inputModel;
		this.inputModel.updateOptions({ bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false } });
		this._inputEditor.setModel(this.inputModel);
		if (initialValue) {
			this.inputModel.setValue(initialValue);
			const lineNumber = this.inputModel.getLineCount();
			this._inputEditor.setPosition({ lineNumber, column: this.inputModel.getLineMaxColumn(lineNumber) });
		}

		const onDidChangeCursorPosition = () => {
			const model = this._inputEditor.getModel();
			if (!model) {
				return;
			}

			const position = this._inputEditor.getPosition();
			if (!position) {
				return;
			}

			const atTop = position.lineNumber === 1 && position.column === 1;
			this.chatCursorAtTop.set(atTop);

			this.historyNavigationBackwardsEnablement.set(atTop);
			this.historyNavigationForewardsEnablement.set(position.equals(getLastPosition(model)));

			// Sync cursor and selection to model
			this._syncInputStateToModel();
		};
		this._register(this._inputEditor.onDidChangeCursorPosition(e => onDidChangeCursorPosition()));
		onDidChangeCursorPosition();

		this._register(this.themeService.onDidFileIconThemeChange(() => {
			this.renderAttachedContext();
		}));

		this.renderAttachedContext();

		this.setSessionArchiveNudge(this.sessionArchiveNudgeOptions);

		// Defer only the carousel max-height update to the next animation
		// frame. That write changes a descendant whose height flexes back
		// up into `this.container` (the observed element), which is what
		// trips the browser's "ResizeObserver loop completed with
		// undelivered notifications" warning under bursty input (see
		// #316509). Publishing `this.height` stays synchronous because its
		// autorun consumers re-layout siblings/ancestors of the input
		// container, not the container itself, so they do not feed back
		// into the same observation phase.
		const updateCarouselMaxHeightScheduler = this._register(new dom.AnimationFrameScheduler(this.container, () => this.updateToolConfirmationCarouselMaxHeight()));
		const inputResizeObserver = this._register(new dom.DisposableResizeObserver('ChatInputPart.containerHeight', () => {
			updateCarouselMaxHeightScheduler.schedule();
			const newHeight = this.container.offsetHeight;
			this.height.set(newHeight, undefined);
		}));
		this._register(inputResizeObserver.observe(this.container));

		if (this.options.renderStyle === 'compact') {
			const toolbarsResizeObserver = this._register(new dom.DisposableResizeObserver('ChatInputPart.compactToolbars', () => {
				// Recalculate the shared width without changing the editor's height.
				this.layoutForToolbarChange();
			}));
			this._register(toolbarsResizeObserver.observe(toolbarsContainer));
		}

		if (this.inlineInputToolbars) {
			const toolbarsResizeObserver = this._register(new dom.DisposableResizeObserver('ChatInputPart.inlineToolbars', () => {
				if (this.updateInlineToolbarsWidth() && typeof this.cachedWidth === 'number') {
					this._layout(this.cachedWidth);
				}
			}, dom.getWindow(this.container)));
			this._register(toolbarsResizeObserver.observe(this.inputActionsToolbar.getElement()));
			this._register(toolbarsResizeObserver.observe(this.executeToolbar.getElement()));
		}
	}

	public toggleChatInputOverlay(editing: boolean): void {
		this.chatInputOverlay.classList.toggle('disabled', editing);
		if (editing) {
			this.overlayClickListener.value = dom.addStandardDisposableListener(this.chatInputOverlay, dom.EventType.CLICK, e => {
				e.preventDefault();
				e.stopPropagation();
				this._onDidClickOverlay.fire();
			});
		} else {
			this.overlayClickListener.clear();
		}
	}

	/** Returns the element that shows the attachment above the input, while it does. */
	getAttachmentElement(id: string): HTMLElement | undefined {
		return this.attachedContextElements.get(id);
	}

	public renderAttachedContext() {
		const container = this.attachedContextContainer;
		const store = new DisposableStore();
		this.attachedContextDisposables.value = store;

		dom.clearNode(container);
		this.attachedContextElements.clear();

		store.add(dom.addStandardDisposableListener(this.attachmentsContainer, dom.EventType.KEY_DOWN, (e: StandardKeyboardEvent) => {
			this.handleAttachmentNavigation(e);
		}));

		// Completion references (agent-host skills/commands) render as inline
		// decorations rather than attachment pills, so exclude them. Re-index
		// contiguously over the rendered pills so the focus bookkeeping (which
		// stores/compares indices and counts) stays aligned with the visible pills
		// and not the model, which may contain non-rendered entries.
		const renderableAttachments = this.getRenderableAttachments();
		// Attachments shown as pills inline with the prompt are not repeated above it.
		const attachments = renderableAttachments
			.filter(attachment => !this.isAttachmentShownInline(attachment))
			.map((attachment, index): [number, IChatRequestVariableEntry] => [index, attachment]);
		const hasAttachments = Boolean(attachments.length);

		// Render implicit context (active editor in Ask mode, or selection)
		let hasImplicitContext = false;
		const isSuggestedEnabled = this.configurationService.getValue<boolean>('chat.implicitContext.suggestedContext');
		const hasVisibleImplicitContext = isSuggestedEnabled
			? this._implicitContext?.hasValue ?? false
			: this._implicitContext?.values.some(v => v.enabled || v.isSelection) ?? false;
		if (this._implicitContext && hasVisibleImplicitContext) {
			const isAttachmentAlreadyAttached = (targetUri: URI | undefined, targetRange: IRange | undefined, targetHandle: number | undefined): boolean => {
				return isImplicitContextAlreadyAttached(this._attachmentModel.attachments, targetUri, targetRange, targetHandle);
			};
			const implicitContextWidget = this.instantiationService.createInstance(
				ImplicitContextAttachmentWidget,
				() => this._widget,
				isAttachmentAlreadyAttached,
				this._implicitContext,
				this._contextResourceLabels,
				this._attachmentModel,
				container,
			);
			store.add(implicitContextWidget);
			hasImplicitContext = implicitContextWidget.hasRenderedContexts;
		}

		dom.setVisibility(Boolean(this.options.renderInputToolbarBelowInput || hasAttachments || hasImplicitContext), this.attachmentsContainer);
		dom.setVisibility(hasAttachments || hasImplicitContext, this.attachedContextContainer);
		if (!attachments.length) {
			this._indexOfLastAttachedContextDeletedWithKeyboard = -1;
			this._indexOfLastOpenedContext = -1;
		}

		// Mark images that exceed the model-specific per-request limit so they render with a warning
		const maxImagesPerRequest = getImageAttachmentLimit(this._currentLanguageModel.get()?.metadata);
		const imageAttachments = renderableAttachments.filter(isImageVariableEntry);
		if (maxImagesPerRequest !== undefined && imageAttachments.length > maxImagesPerRequest) {
			const excessCount = imageAttachments.length - maxImagesPerRequest;
			for (let i = 0; i < excessCount; i++) {
				const attachment = imageAttachments[i];
				if (attachment.omittedState === OmittedState.NotOmitted || attachment.omittedState === OmittedState.ImageLimitExceeded) {
					attachment.omittedState = OmittedState.ImageLimitExceeded;
				}
			}
			for (let i = excessCount; i < imageAttachments.length; i++) {
				if (imageAttachments[i].omittedState === OmittedState.ImageLimitExceeded) {
					imageAttachments[i].omittedState = OmittedState.NotOmitted;
				}
			}
		} else {
			for (const a of imageAttachments) {
				if (a.omittedState === OmittedState.ImageLimitExceeded) {
					a.omittedState = OmittedState.NotOmitted;
				}
			}
		}


		for (const [index, attachment] of attachments) {
			const shouldFocusClearButton = index === Math.min(this._indexOfLastAttachedContextDeletedWithKeyboard, attachments.length - 1) && this._indexOfLastAttachedContextDeletedWithKeyboard > -1;
			const attachmentWidget = this.createAttachmentWidget(attachment, container, { shouldFocusClearButton, supportsDeletion: true });
			this.attachedContextElements.set(attachment.id, attachmentWidget.element);

			if (shouldFocusClearButton) {
				attachmentWidget.element.focus();
			}

			if (index === Math.min(this._indexOfLastOpenedContext, attachments.length - 1)) {
				attachmentWidget.element.focus();
			}

			store.add(attachmentWidget);
			store.add(attachmentWidget.onDidDelete(e => {
				this.handleAttachmentDeletion(e, index, attachment);
			}));

			store.add(attachmentWidget.onDidOpen(e => {
				this.handleAttachmentOpen(index, attachment);
			}));
		}

		this._indexOfLastOpenedContext = -1;
	}

	/**
	 * Creates the pill for an attachment, using the widget that matches its kind.
	 * Used for the attachments above the input and for inline attachment pills.
	 */
	createAttachmentWidget(attachment: IChatRequestVariableEntry, container: HTMLElement, options: { shouldFocusClearButton: boolean; supportsDeletion: boolean; gitHubResourceDetailsResolver?: GitHubResourceDetailsResolver; hoverDelegate?: IHoverDelegate }): IChatAttachmentWidgetInstance {
		const resource = URI.isUri(attachment.value) ? attachment.value : isLocation(attachment.value) ? attachment.value.uri : undefined;
		const range = isLocation(attachment.value) ? attachment.value.range : undefined;
		const widgetOptions = { ...options, isCurrentInput: true };
		const lm = this._currentLanguageModel.get();
		if (attachment.kind === 'tool' || attachment.kind === 'toolset') {
			return this.instantiationService.createInstance(ToolSetOrToolItemAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (resource && isNotebookOutputVariableEntry(attachment)) {
			return this.instantiationService.createInstance(NotebookCellOutputChatAttachmentWidget, resource, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isPromptFileVariableEntry(attachment)) {
			return this.instantiationService.createInstance(PromptFileAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isPromptTextVariableEntry(attachment)) {
			return this.instantiationService.createInstance(PromptTextAttachmentWidget, attachment, undefined, widgetOptions, container, this._contextResourceLabels);
		} else if (resource && (attachment.kind === 'file' || attachment.kind === 'directory')) {
			return this.instantiationService.createInstance(FileAttachmentWidget, resource, range, attachment, undefined, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (attachment.kind === 'terminalCommand') {
			return this.instantiationService.createInstance(TerminalCommandAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isImageVariableEntry(attachment)) {
			// On desktop, the images of the input can be marked up: right away, or from the Images Preview.
			const imageEditor = this._chatAttachmentWidgetRegistry.imageEditor;
			const imageOptions = imageEditor ? { ...widgetOptions, markUp: () => imageEditor.edit(this._attachmentModel, attachment) } : widgetOptions;
			return this.instantiationService.createInstance(ImageAttachmentWidget, resource, attachment, lm, imageOptions, container, this._contextResourceLabels);
		} else if (isElementVariableEntry(attachment)) {
			return this.instantiationService.createInstance(ElementChatAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isPasteVariableEntry(attachment)) {
			return this.instantiationService.createInstance(PasteAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isSCMHistoryItemVariableEntry(attachment)) {
			return this.instantiationService.createInstance(SCMHistoryItemAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isSCMHistoryItemChangeVariableEntry(attachment)) {
			return this.instantiationService.createInstance(SCMHistoryItemChangeAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isSCMHistoryItemChangeRangeVariableEntry(attachment)) {
			return this.instantiationService.createInstance(SCMHistoryItemChangeRangeAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isBrowserViewVariableEntry(attachment)) {
			return this.instantiationService.createInstance(BrowserViewAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isDebugSessionVariableEntry(attachment)) {
			return this.instantiationService.createInstance(DebugSessionAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		} else if (isTestResultVariableEntry(attachment)) {
			return this.instantiationService.createInstance(TestResultAttachmentWidget, attachment, lm, widgetOptions, container, this._contextResourceLabels);
		}
		// The bound input model's session owns these attachments: restoring them renders before the widget's view model switches to it.
		// The inline request-edit input part has no bound input model and falls back to the widget's session.
		return this._chatAttachmentWidgetRegistry.createWidget(attachment, widgetOptions, container, this._inputModelSessionResource ?? this._widget?.viewModel?.sessionResource)
			?? this.instantiationService.createInstance(DefaultChatAttachmentWidget, resource, range, attachment, undefined, lm, widgetOptions, container, this._contextResourceLabels);
	}

	/**
	 * Removes the inline reference bound to a deleted attachment, including one
	 * trailing space, so the input is not left with a token that resolves to
	 * nothing. The dynamic variable model drops the reference once its text goes.
	 */
	private removeInlineReferenceText(attachment: IChatRequestVariableEntry): void {
		if (!attachment.range || !isPastedTextArtifact(attachment)) {
			return;
		}
		const model = this._inputEditor.getModel();
		const reference = this._widget?.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID)?.variables
			.find(variable => variable.id === attachment.id);
		if (!model || !reference) {
			return;
		}
		const range = Range.lift(reference.range);
		const endColumn = model.getValueInRange(new Range(range.endLineNumber, range.endColumn, range.endLineNumber, range.endColumn + 1)) === ' '
			? range.endColumn + 1
			: range.endColumn;
		this._inputEditor.executeEdits('chatRemoveAttachmentReference', [{
			range: new Range(range.startLineNumber, range.startColumn, range.endLineNumber, endColumn),
			text: '',
		}]);
	}

	private handleAttachmentDeletion(e: KeyboardEvent | unknown, index: number, attachment: IChatRequestVariableEntry) {
		// Set focus to the next attached context item if deletion was triggered by a keystroke (vs a mouse click)
		if (dom.isKeyboardEvent(e)) {
			this._indexOfLastAttachedContextDeletedWithKeyboard = index;
		}

		this._attachmentModel.delete(attachment.id);
		this.removeInlineReferenceText(attachment);
		this.disableImplicitContextOf(attachment);

		if (this.getRenderableAttachments().length === 0) {
			this.focus();
		}

		this._onDidChangeContext.fire({ removed: [attachment] });
		this.renderAttachedContext();
	}

	/**
	 * Removes the attachments of inline attachment pills that were removed from
	 * the input, see {@link ChatInlineAttachments}.
	 *
	 * @param explicit Whether the user removed the pills, rather than undoing their addition.
	 */
	private removeInlineAttachments(attachments: readonly IChatRequestVariableEntry[], explicit: boolean): void {
		this._attachmentModel.delete(...attachments.map(attachment => attachment.id));
		if (explicit) {
			for (const attachment of attachments) {
				this.disableImplicitContextOf(attachment);
			}
		}
		this._onDidChangeContext.fire({ removed: [...attachments] });
	}

	/** Stops sending the file of a removed attachment as implicit context, as it was removed on purpose. */
	private disableImplicitContextOf(attachment: IChatRequestVariableEntry): void {
		if (this.configurationService.getValue<boolean>('chat.implicitContext.enableImplicitContext')) {
			// if currently opened file is deleted, do not show implicit context
			for (const implicitContext of (this._implicitContext?.values || [])) {
				const implicitValue = URI.isUri(implicitContext?.value) && URI.isUri(attachment.value) && isEqual(implicitContext.value, attachment.value);

				if (implicitContext?.isFile && implicitValue) {
					implicitContext.enabled = false;
				}
			}
		}
	}

	/**
	 * The attachments that are rendered as pills in the input. Agent-host
	 * completion entries (skills/commands) live in the model so their `_meta`
	 * reaches the outgoing message, but they are shown as inline decorations
	 * rather than pills, so they are excluded here.
	 */
	private getRenderableAttachments(): IChatRequestVariableEntry[] {
		return this.attachmentModel.attachments.filter(attachment => !isAgentHostCompletionVariableEntry(attachment));
	}

	/**
	 * Whether an attachment is shown as a pill inline with the prompt, see
	 * {@link ChatInlineAttachments}.
	 */
	private isAttachmentShownInline(attachment: IChatRequestVariableEntry): boolean {
		return !!this._inlineAttachments?.isShownInline(attachment);
	}

	private handleAttachmentOpen(index: number, attachment: IChatRequestVariableEntry): void {
		this._indexOfLastOpenedContext = index;
		this._indexOfLastAttachedContextDeletedWithKeyboard = -1;

		if (this.getRenderableAttachments().length === 0) {
			this.focus();
		}
	}

	private handleAttachmentNavigation(e: StandardKeyboardEvent): void {
		if (!e.equals(KeyCode.LeftArrow) && !e.equals(KeyCode.RightArrow)) {
			return;
		}

		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const attachments = Array.from(this.attachedContextContainer.querySelectorAll('.chat-attached-context-attachment'));
		if (!attachments.length) {
			return;
		}

		const activeElement = dom.getWindow(this.attachmentsContainer).document.activeElement;
		const currentIndex = attachments.findIndex(attachment => attachment === activeElement);
		let newIndex = currentIndex;

		if (e.equals(KeyCode.LeftArrow)) {
			newIndex = currentIndex > 0 ? currentIndex - 1 : attachments.length - 1;
		} else if (e.equals(KeyCode.RightArrow)) {
			newIndex = currentIndex < attachments.length - 1 ? currentIndex + 1 : 0;
		}

		if (newIndex !== -1) {
			const nextElement = attachments[newIndex] as HTMLElement;
			nextElement.focus();
			e.preventDefault();
			e.stopPropagation();
		}
	}

	async renderChatTodoListWidget(chatSessionResource: URI) {

		const isTodoWidgetEnabled = this.configurationService.getValue<boolean>(ChatConfiguration.TodosShowWidget) !== false;
		if (!isTodoWidgetEnabled) {
			return;
		}

		if (!this._chatInputTodoListWidget.value) {
			const widget = this._chatEditingTodosDisposables.add(this.instantiationService.createInstance(ChatTodoListWidget));
			this._chatInputTodoListWidget.value = widget;

			dom.clearNode(this.chatInputTodoListWidgetContainer);
			widget.attachTo(this.chatInputTodoListWidgetContainer);
		}

		this._chatInputTodoListWidget.value.render(chatSessionResource);
	}

	clearTodoListWidget(sessionResource: URI | undefined, force: boolean): void {
		this._chatInputTodoListWidget.value?.clear(sessionResource, force);
	}

	renderArtifactsWidget(chatSessionResource: URI): void {
		if (!this.configurationService.getValue<boolean>(ChatConfiguration.ArtifactsEnabled)) {
			return;
		}

		if (!this._chatArtifactsWidget.value) {
			const widget = this._register(this.instantiationService.createInstance(ChatArtifactsWidget));
			this._chatArtifactsWidget.value = widget;
			dom.clearNode(this.chatArtifactsWidgetContainer);
			widget.attachTo(this.chatArtifactsWidgetContainer);
		}
		this._chatArtifactsWidget.value.setSessionResource(chatSessionResource);
	}

	clearArtifactsWidget(): void {
		this._chatArtifactsWidget.value?.setSessionResource(undefined);
	}

	renderQuestionCarousel(carousel: IChatQuestionCarousel, context: IChatContentPartRenderContext | undefined, options: IChatQuestionCarouselOptions): ChatQuestionCarouselPart | undefined {
		if (this.options.renderInputRequests === false) {
			return undefined;
		}
		if (!context && !carousel.resolveId) {
			throw new Error('A question carousel without response context must provide a resolveId.');
		}

		const carouselKey = carousel.resolveId ?? `${context && isResponseVM(context.element) ? context.element.requestId : ''}_${context?.contentIndex ?? 0}`;

		// If a carousel with the same key already exists, return it
		const existing = this._chatQuestionCarouselWidgets.get(carouselKey);
		if (existing) {
			return existing;
		}

		// Track the response id and session for this carousel
		if (context && isResponseVM(context.element)) {
			this._questionCarouselResponseIds.set(carouselKey, context.element.requestId);
			this._questionCarouselSessionResources.set(carouselKey, context.element.sessionResource);
		}

		const part = this.instantiationService.createInstance(ChatQuestionCarouselPart, carousel, context, { ...options, editorOverflowWidgetsDomNode: this.options.editorOverflowWidgetsDomNode });
		this._chatQuestionCarouselWidgets.set(carouselKey, part);
		this._hasQuestionCarouselContextKey?.set(true);

		dom.append(this.chatQuestionCarouselContainer, part.domNode);

		return part;
	}

	clearQuestionCarousel(responseId?: string, resolveId?: string): void {
		if (resolveId !== undefined) {
			// Remove a specific carousel by resolveId
			const part = this._chatQuestionCarouselWidgets.get(resolveId);
			if (part) {
				part.domNode.remove();
				this._chatQuestionCarouselWidgets.deleteAndDispose(resolveId);
			}
			this._questionCarouselResponseIds.delete(resolveId);
			this._questionCarouselSessionResources.delete(resolveId);
		} else if (responseId !== undefined) {
			// Remove all carousels associated with a given responseId
			for (const [key, rid] of this._questionCarouselResponseIds) {
				if (rid === responseId) {
					const part = this._chatQuestionCarouselWidgets.get(key);
					if (part) {
						part.domNode.remove();
						this._chatQuestionCarouselWidgets.deleteAndDispose(key);
					}
					this._questionCarouselResponseIds.delete(key);
					this._questionCarouselSessionResources.delete(key);
				}
			}
		} else {
			// Clear all carousels
			this._chatQuestionCarouselWidgets.clearAndDisposeAll();
			this._questionCarouselResponseIds.clear();
			this._questionCarouselSessionResources.clear();
			dom.clearNode(this.chatQuestionCarouselContainer);
		}
		this._hasQuestionCarouselContextKey?.set(this._chatQuestionCarouselWidgets.size > 0);
	}

	get questionCarousel(): ChatQuestionCarouselPart | undefined {
		// Return the focused carousel, or the first one
		for (const part of this._chatQuestionCarouselWidgets.values()) {
			if (part.hasFocus()) {
				return part;
			}
		}
		return this._chatQuestionCarouselWidgets.size > 0 ? this._chatQuestionCarouselWidgets.values().next().value : undefined;
	}

	focusQuestionCarousel(): boolean {
		const carousel = this.questionCarousel;
		if (carousel) {
			carousel.focus();
			return true;
		}
		return false;
	}

	isQuestionCarouselFocused(): boolean {
		for (const part of this._chatQuestionCarouselWidgets.values()) {
			if (part.hasFocus()) {
				return true;
			}
		}
		return false;
	}

	navigateToPreviousQuestion(): boolean {
		const carousel = this.questionCarousel;
		return carousel?.navigateToPreviousQuestion() ?? false;
	}

	navigateToNextQuestion(): boolean {
		const carousel = this.questionCarousel;
		return carousel?.navigateToNextQuestion() ?? false;
	}

	focusQuestionCarouselTerminal(): boolean {
		const carousel = this.questionCarousel;
		return carousel?.focusTerminal() ?? false;
	}

	// --- Plan Review ---

	renderPlanReview(review: IChatPlanReview, context: IChatContentPartRenderContext, options: IChatPlanReviewPartOptions): ChatPlanReviewPart | undefined {
		if (this.options.renderInputRequests === false) {
			return undefined;
		}
		const key = review.resolveId ?? `${isResponseVM(context.element) ? context.element.requestId : ''}_${context.contentIndex}`;

		const existing = this._chatPlanReviewWidgets.get(key);
		if (existing) {
			return existing;
		}

		if (isResponseVM(context.element)) {
			this._planReviewResponseIds.set(key, context.element.requestId);
			this._planReviewSessionResources.set(key, context.element.sessionResource);
		}

		const part = this.instantiationService.createInstance(ChatPlanReviewPart, review, context, options);
		this._chatPlanReviewWidgets.set(key, part);
		dom.append(this.chatPlanReviewContainer, part.domNode);

		return part;
	}

	clearPlanReview(responseId?: string, resolveId?: string): void {
		if (resolveId !== undefined) {
			const part = this._chatPlanReviewWidgets.get(resolveId);
			if (part) {
				part.domNode.remove();
				this._chatPlanReviewWidgets.deleteAndDispose(resolveId);
			}
			this._planReviewResponseIds.delete(resolveId);
			this._planReviewSessionResources.delete(resolveId);
		} else if (responseId !== undefined) {
			for (const [key, rid] of this._planReviewResponseIds) {
				if (rid === responseId) {
					const part = this._chatPlanReviewWidgets.get(key);
					if (part) {
						part.domNode.remove();
						this._chatPlanReviewWidgets.deleteAndDispose(key);
					}
					this._planReviewResponseIds.delete(key);
					this._planReviewSessionResources.delete(key);
				}
			}
		} else {
			this._chatPlanReviewWidgets.clearAndDisposeAll();
			this._planReviewResponseIds.clear();
			this._planReviewSessionResources.clear();
			dom.clearNode(this.chatPlanReviewContainer);
		}
	}

	get planReview(): ChatPlanReviewPart | undefined {
		return this._chatPlanReviewWidgets.size > 0 ? this._chatPlanReviewWidgets.values().next().value : undefined;
	}

	// --- Tool Confirmation Carousel ---

	private get _currentSessionKey(): string | undefined {
		return this._widget?.viewModel?.model.sessionResource.toString();
	}

	private get _currentToolConfirmationCarousel(): ChatToolConfirmationCarouselPart | undefined {
		const key = this._currentSessionKey;
		return key ? this._chatToolConfirmationCarousels.get(key)?.part : undefined;
	}

	renderToolConfirmationCarousel(tool: IChatToolInvocation, factory: ToolInvocationPartFactory, subAgentInvocationId?: string, subagentTitle?: string, revealSubagent?: RevealSubagentCallback, revealSubagentLabel?: string, toolPart?: ChatToolInvocationPart): ChatToolConfirmationCarouselPart | undefined {
		if (this.options.renderInputRequests === false) {
			return undefined;
		}
		const existing = this._currentToolConfirmationCarousel;
		if (existing) {
			existing.addToolInvocation(tool, subAgentInvocationId, subagentTitle, revealSubagent, revealSubagentLabel, toolPart, factory);
			this.updateToolConfirmationCarouselMaxHeight();
			return existing;
		}

		const key = this._currentSessionKey;
		if (!key) {
			throw new Error('Cannot render tool confirmation carousel without an active session');
		}

		const part = new ChatToolConfirmationCarouselPart(factory, [], revealSubagent, revealSubagentLabel, subAgentInvocationId, subagentTitle);
		part.addToolInvocation(tool, subAgentInvocationId, subagentTitle, revealSubagent, revealSubagentLabel, toolPart, factory);
		const capturedKey = key;
		const activeSubagentListener = part.onDidChangeActiveSubagent(id => {
			if (this._currentSessionKey === capturedKey) {
				this._onDidChangeActiveConfirmationSubagent.fire(id);
			}
		});
		const emptyListener = Event.once(part.onDidEmpty)(() => {
			this._chatToolConfirmationCarousels.deleteAndDispose(capturedKey);
			if (this._currentSessionKey === capturedKey) {
				this._onDidChangeActiveConfirmationSubagent.fire(undefined);
				dom.clearNode(this.chatToolConfirmationCarouselContainer);
				dom.hide(this.chatToolConfirmationCarouselContainer);
			}
		});
		const disposable = combinedDisposable(part, activeSubagentListener, emptyListener);
		this._chatToolConfirmationCarousels.set(key, { part, dispose: () => disposable.dispose() });
		if (this._currentSessionKey === capturedKey) {
			this._onDidChangeActiveConfirmationSubagent.fire(part.activeSubAgentInvocationId);
		}
		dom.append(this.chatToolConfirmationCarouselContainer, part.domNode);
		dom.show(this.chatToolConfirmationCarouselContainer);
		this.updateToolConfirmationCarouselMaxHeight();

		return part;
	}

	addToolToConfirmationCarousel(tool: IChatToolInvocation, factory: ToolInvocationPartFactory, subAgentInvocationId?: string, subagentTitle?: string, revealSubagent?: RevealSubagentCallback, revealSubagentLabel?: string, toolPart?: ChatToolInvocationPart): void {
		const existing = this._currentToolConfirmationCarousel;
		if (existing) {
			existing.addToolInvocation(tool, subAgentInvocationId, subagentTitle, revealSubagent, revealSubagentLabel, toolPart, factory);
			this.updateToolConfirmationCarouselMaxHeight();
		} else {
			this.renderToolConfirmationCarousel(tool, factory, subAgentInvocationId, subagentTitle, revealSubagent, revealSubagentLabel, toolPart);
		}
	}

	removeToolFromConfirmationCarousel(tool: IChatToolInvocation, sessionResource: URI): void {
		this._chatToolConfirmationCarousels.get(sessionResource.toString())?.part.removeToolInvocation(tool);
	}

	get activeConfirmationSubagentId(): string | undefined {
		return this._currentToolConfirmationCarousel?.activeSubAgentInvocationId;
	}

	get activeToolConfirmation(): IChatToolInvocation | undefined {
		return this._currentToolConfirmationCarousel?.activeToolConfirmation;
	}

	acceptActiveToolConfirmation(): void {
		this._currentToolConfirmationCarousel?.acceptActiveConfirmation();
	}

	/**
	 * Navigates the carousel to the first pending tool from the given subagent.
	 */
	activateCarouselForSubagent(subAgentInvocationId: string): void {
		this._currentToolConfirmationCarousel?.activateFirstToolForSubagent(subAgentInvocationId);
	}

	hasToolInConfirmationCarousel(toolCallId: string): boolean {
		return this._currentToolConfirmationCarousel?.hasToolInvocation(toolCallId) ?? false;
	}

	get hasActiveToolConfirmationCarousel(): boolean {
		const carousel = this._currentToolConfirmationCarousel;
		return !!carousel && carousel.pendingCount > 0;
	}

	clearToolConfirmationCarousel(): void {
		const key = this._currentSessionKey;
		if (key) {
			this._chatToolConfirmationCarousels.deleteAndDispose(key);
		}
		this._onDidChangeActiveConfirmationSubagent.fire(undefined);
		dom.clearNode(this.chatToolConfirmationCarouselContainer);
		dom.hide(this.chatToolConfirmationCarouselContainer);
	}

	/**
	 * Swaps the visible tool confirmation carousel when switching sessions.
	 */
	private _syncToolConfirmationCarouselForSession(): void {
		dom.clearNode(this.chatToolConfirmationCarouselContainer);
		const carousel = this._currentToolConfirmationCarousel;
		if (carousel && carousel.pendingCount > 0) {
			dom.append(this.chatToolConfirmationCarouselContainer, carousel.domNode);
			dom.show(this.chatToolConfirmationCarouselContainer);
			this.updateToolConfirmationCarouselMaxHeight();
		} else {
			dom.hide(this.chatToolConfirmationCarouselContainer);
		}
		this._onDidChangeActiveConfirmationSubagent.fire(carousel?.activeSubAgentInvocationId);
	}

	setWorkingSetCollapsed(collapsed: boolean): void {
		transaction(tx => {
			this._workingSetCollapsed.set(collapsed, tx);
			this._sessionWorkingSetCollapsed.set(collapsed, tx);
		});
	}

	/**
	 * Provides the session's file changes to the session working set, `undo`
	 * when the session can undo its changes to single files, and `keep` when
	 * the session keeps changes itself, and `openAll` when the session opens all its changes in an editor of its own.
	 */
	registerSessionFileChanges(changes: IObservable<readonly IEditSessionEntryDiff[] | undefined>, undo: IObservable<IChatSessionWorkingSetUndo | undefined> = constObservable(undefined), keep: IObservable<IChatSessionWorkingSetKeep | undefined> = constObservable(undefined), openAll?: () => Promise<boolean>): IDisposable {
		const source: ISessionFileChanges = { changes, undo, keep, openAll };
		this._sessionFileChanges.set(source, undefined);
		return toDisposable(() => {
			if (this._sessionFileChanges.get() === source) {
				this._sessionFileChanges.set(undefined, undefined);
			}
		});
	}

	/**
	 * The files the session working set shows: the registered session file changes, without those the input kept itself,
	 * such as for a host without Accept Changes. None while the working set doesn't show.
	 */
	get sessionWorkingSetDiffs(): IObservable<readonly IEditSessionEntryDiff[]> {
		return this._sessionWorkingSetDiffs;
	}

	get hasSessionWorkingSet(): boolean {
		return !!this._sessionWorkingSetView.value;
	}

	/**
	 * The session working set this input shows in place of the editing
	 * session's, which the editing session's working set commands run on.
	 */
	get sessionWorkingSet(): ChatSessionWorkingSet | undefined {
		return this._sessionWorkingSet;
	}

	/** Whether the session working set offers Undo for the session's changes. */
	get hasSessionWorkingSetUndo(): boolean {
		return this.hasSessionWorkingSet && !!this._sessionFileChanges.get()?.undo.get();
	}

	/**
	 * Whether this input can show the session working set, as its
	 * `sessionWorkingSet` option says, or by default where it renders the
	 * working set outside a sessions window's chat. Only the editor window
	 * offers it; the Agents window doesn't, even in a chat editor.
	 */
	get supportsSessionWorkingSet(): boolean {
		return (this.options.sessionWorkingSet ?? (this.options.renderWorkingSet && !this.options.isSessionsWindow)) && !this.environmentService.isSessionsWindow;
	}

	renderChatEditingSessionState(chatEditingSession: IChatEditingSession | null) {
		if (!this._sessionWorkingSetView.value) {
			this.setChatEditingSessionVisible(Boolean(chatEditingSession));
		}

		if (chatEditingSession) {
			if (!isEqual(chatEditingSession.chatSessionResource, this._lastEditingSessionResource)) {
				this._workingSetCollapsed.set(true, undefined);
			}
			this._lastEditingSessionResource = chatEditingSession.chatSessionResource;
		}
		const sessionResource = this._widget?.viewModel?.sessionResource ?? chatEditingSession?.chatSessionResource;
		if (!isEqual(sessionResource, this._lastSessionWorkingSetResource)) {
			// Like the editing session's working set, each session's starts collapsed.
			this._sessionWorkingSetCollapsed.set(true, undefined);
			this._lastSessionWorkingSetResource = sessionResource;
		}

		const modifiedEntries = derivedOpts<IModifiedFileEntry[]>({ equalsFn: arraysEqual }, r => {
			// Background chat sessions render the working set based on the session files, and not the editing session
			const sessionResource = chatEditingSession?.chatSessionResource ?? this._widget?.viewModel?.model.sessionResource;
			if (sessionResource && getChatSessionType(sessionResource) === AgentSessionProviders.Background) {
				return [];
			}

			return chatEditingSession?.entries.read(r).filter(entry => entry.state.read(r) === ModifiedFileEntryState.Modified) || [];
		});

		const editSessionEntries = derived((reader): IChatCollapsibleListItem[] => {
			const seenEntries = new ResourceSet();
			const entries: IChatCollapsibleListItem[] = [];
			for (const entry of modifiedEntries.read(reader)) {
				if (entry.state.read(reader) !== ModifiedFileEntryState.Modified) {
					continue;
				}

				if (!seenEntries.has(entry.modifiedURI)) {
					seenEntries.add(entry.modifiedURI);
					const linesAdded = entry.linesAdded?.read(reader);
					const linesRemoved = entry.linesRemoved?.read(reader);
					entries.push({
						reference: entry.modifiedURI,
						state: ModifiedFileEntryState.Modified,
						kind: 'reference',
						options: {
							status: undefined,
							diffMeta: { added: linesAdded ?? 0, removed: linesRemoved ?? 0 },
							isDeletion: !!entry.isDeletion,
							originalUri: entry.isDeletion ? entry.originalURI : undefined,
						}
					});
				}
			}

			entries.sort((a, b) => {
				if (a.kind === 'reference' && b.kind === 'reference') {
					if (a.state === b.state || a.state === undefined || b.state === undefined) {
						return a.reference.toString().localeCompare(b.reference.toString());
					}
					return a.state - b.state;
				}
				return 0;
			});

			return entries;
		});

		const sessionFileChanges = observableFromEvent(
			this,
			this.agentSessionsService.model.onDidChangeSessions,
			() => {
				const sessionResource = this._widget?.viewModel?.model?.sessionResource;
				if (!sessionResource) {
					return Iterable.empty();
				}
				const model = this.agentSessionsService.getSession(sessionResource);
				return model?.changes instanceof Array ? model.changes : Iterable.empty();
			},
		);

		const sessionFiles = derived(reader =>
			sessionFileChanges.read(reader).map((entry): IChatCollapsibleListItem => ({
				reference: isIChatSessionFileChange2(entry)
					? entry.modifiedUri ?? entry.uri
					: entry.modifiedUri,
				state: ModifiedFileEntryState.Accepted,
				kind: 'reference',
				options: {
					diffMeta: { added: entry.insertions, removed: entry.deletions },
					isDeletion: entry.modifiedUri === undefined,
					originalUri: entry.originalUri,
					status: undefined
				}
			}))
		);

		const shouldRender = derived(reader =>
			editSessionEntries.read(reader).length > 0 || sessionFiles.read(reader).length > 0);

		const showSessionWorkingSet = observableConfigValue(ChatConfiguration.EditorWorkingSetEnabled, false, this.configurationService);
		const sessionDiffs = derived(reader => this._sessionFileChanges.read(reader)?.changes.read(reader));
		const canRenderSessionWorkingSet = derived(reader => this.supportsSessionWorkingSet
			&& showSessionWorkingSet.read(reader)
			&& sessionDiffs.read(reader) !== undefined);

		this._renderingChatEdits.value = autorun(reader => {
			if (canRenderSessionWorkingSet.read(reader)) {
				if (!this._sessionWorkingSetView.value) {
					this._chatEditsActionsDisposables.clear();
					this._chatEditsDisposables.clear();
					this._chatEditList = undefined;
					dom.clearNode(this.chatEditingSessionWidgetContainer);

					const store = this._sessionWorkingSetView.value = new DisposableStore();
					const sessionKeep = derived(r => this._sessionFileChanges.read(r)?.keep.read(r));
					const workingSet = store.add(this.instantiationService.createInstance(ChatSessionWorkingSet, this._sessionWorkingSetDiffs, this._sessionWorkingSetCollapsed, {
						editingSession: () => this._widget?.viewModel?.model.editingSession,
						keep: async (diffs, automatic) => {
							const keep = sessionKeep.read(undefined);
							if (keep) {
								return keep.keep(diffs, automatic);
							} else if (this._lastSessionWorkingSetResource) {
								// The working set outlives session switches, so it keeps changes in the current session.
								this._sessionWorkingSetKeptChanges.value.keep(this._lastSessionWorkingSetResource, diffs);
								return true;
							}
							return false;
						},
						keepEnabled: derived(r => sessionKeep.read(r)?.enabled.read(r) ?? true),
						undo: derived(r => this._sessionFileChanges.read(r)?.undo.read(r)),
						openAll: async () => !!await this._sessionFileChanges.read(undefined)?.openAll?.(),
					}, () => this.focus()));
					this.chatEditingSessionWidgetContainer.appendChild(workingSet.domNode);
					this._sessionWorkingSet = workingSet;
					store.add(workingSet.onDidFocus(() => this._onDidFocus.fire()));
					store.add(toDisposable(() => {
						const restoreFocus = dom.isAncestorOfActiveElement(workingSet.domNode);
						this._sessionWorkingSet = undefined;
						workingSet.domNode.remove();
						this._sessionWorkingSetDiffs.set([], undefined);
						if (restoreFocus) {
							this.focus();
						}
					}));
				}
				reader.store.add(autorun(r => {
					const changes = sessionDiffs.read(r) ?? [];
					// A session that keeps changes itself leaves them out of its changes.
					const keptInWorkbench = !this._sessionFileChanges.read(r)?.keep.read(r);
					const diffs = sessionResource && keptInWorkbench ? this._sessionWorkingSetKeptChanges.value.filter(sessionResource, changes, r) : changes;
					this._sessionWorkingSetDiffs.set(diffs, undefined);
					const visible = diffs.length > 0;
					if (!visible && dom.isAncestorOfActiveElement(this.chatEditingSessionWidgetContainer)) {
						this.focus();
					}
					this.setChatEditingSessionVisible(visible);
				}));
			} else if (this.options.renderWorkingSet && shouldRender.read(reader)) {
				this._sessionWorkingSetView.clear();
				this.renderChatEditingSessionWithEntries(
					reader.store,
					chatEditingSession,
					editSessionEntries,
					sessionFiles
				);
			} else {
				this._sessionWorkingSetView.clear();
				dom.clearNode(this.chatEditingSessionWidgetContainer);
				this._chatEditsDisposables.clear();
				this._chatEditList = undefined;
				this.setChatEditingSessionVisible(false);
			}
		});
	}

	/** Show or hide the working set, and report the same to the stack. */
	private setChatEditingSessionVisible(visible: boolean): void {
		dom.setVisibility(visible, this.chatEditingSessionWidgetContainer);
		setChatInputStackSlot(this.chatEditingSessionWidgetContainer, visible ? ChatInputStackSlot.Docked : ChatInputStackSlot.Empty);
	}

	private renderChatEditingSessionWithEntries(
		store: DisposableStore,
		chatEditingSession: IChatEditingSession | null,
		editSessionEntriesObs: IObservable<readonly IChatCollapsibleListItem[]>,
		sessionEntriesObs: IObservable<readonly IChatCollapsibleListItem[]>
	) {
		// Summary of number of files changed
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const innerContainer = this.chatEditingSessionWidgetContainer.querySelector('.chat-editing-session-container.show-file-icons') as HTMLElement ?? dom.append(this.chatEditingSessionWidgetContainer, $('.chat-editing-session-container.show-file-icons'));

		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const overviewRegion = innerContainer.querySelector('.chat-editing-session-overview') as HTMLElement ?? dom.append(innerContainer, $('.chat-editing-session-overview'));
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const overviewTitle = overviewRegion.querySelector('.working-set-title') as HTMLElement ?? dom.append(overviewRegion, $('.working-set-title'));

		// Clear out the previous actions (if any)
		this._chatEditsActionsDisposables.clear();

		// Chat editing session actions
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const actionsContainer = overviewRegion.querySelector('.chat-editing-session-actions') as HTMLElement ?? dom.append(overviewRegion, $('.chat-editing-session-actions'));

		const sessionResource = chatEditingSession?.chatSessionResource || this._widget?.viewModel?.model.sessionResource;

		const scopedContextKeyService = this._chatEditsActionsDisposables.add(this.contextKeyService.createScoped(actionsContainer));
		if (sessionResource) {
			scopedContextKeyService.createKey(ChatContextKeys.agentSessionType.key, getChatSessionType(sessionResource));

			// Metadata can arrive after first render, so track it rather than sampling once.
			const sessionPullRequest = observableFromEvent(
				this,
				this.agentSessionsService.model.onDidChangeSessions,
				() => {
					const session = this.agentSessionsService.getSession(sessionResource);
					return session ? getAgentSessionPullRequestContextValue(session) : '';
				},
			);
			this._chatEditsActionsDisposables.add(bindContextKey(ChatContextKeys.agentSessionPullRequest, scopedContextKeyService, r => sessionPullRequest.read(r)));
		}

		this._chatEditsActionsDisposables.add(bindContextKey(ChatContextKeys.hasAgentSessionChanges, scopedContextKeyService, r => !!sessionEntriesObs.read(r)?.length));

		const scopedInstantiationService = this._chatEditsActionsDisposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, scopedContextKeyService])));

		// Working set
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const workingSetContainer = innerContainer.querySelector('.chat-editing-session-list') as HTMLElement ?? dom.append(innerContainer, $('.chat-editing-session-list'));

		const button = this._chatEditsActionsDisposables.add(new ButtonWithIcon(overviewTitle, {
			supportIcons: true,
			secondary: true,
			ariaLabel: localize('chatEditingSession.toggleWorkingSet', 'Toggle changed files.'),
		}));

		const topLevelStats = derived(reader => {
			const entries = editSessionEntriesObs.read(reader);
			const sessionEntries = sessionEntriesObs.read(reader);

			let added = 0, removed = 0;

			if (entries.length > 0) {
				for (const entry of entries) {
					if (entry.kind === 'reference' && entry.options?.diffMeta) {
						added += entry.options.diffMeta.added;
						removed += entry.options.diffMeta.removed;
					}
				}
			} else {
				for (const entry of sessionEntries) {
					if (entry.kind === 'reference' && entry.options?.diffMeta) {
						added += entry.options.diffMeta.added;
						removed += entry.options.diffMeta.removed;
					}
				}
			}

			const files = entries.length > 0 ? entries.length : sessionEntries.length;
			const topLevelIsSessionMenu = entries.length === 0 && sessionEntries.length > 0;
			const shouldShowEditingSession = entries.length > 0 || sessionEntries.length > 0;

			return { files, added, removed, shouldShowEditingSession, topLevelIsSessionMenu };
		});

		const topLevelIsSessionMenu = topLevelStats.map(t => t.topLevelIsSessionMenu);

		store.add(autorun(reader => {
			const isSessionMenu = topLevelIsSessionMenu.read(reader);
			reader.store.add(scopedInstantiationService.createInstance(MenuWorkbenchButtonBar, actionsContainer, isSessionMenu ? MenuId.ChatEditingSessionChangesToolbar : MenuId.ChatEditingWidgetToolbar, {
				telemetrySource: this.options.menus.telemetrySource,
				small: true,
				menuOptions: sessionResource ? (isSessionMenu ? {
					args: [sessionResource, this.agentSessionsService.getSession(sessionResource)?.metadata],
				} : {
					arg: {
						$mid: MarshalledId.ChatViewContext,
						sessionResource,
						inputUri: this.inputUri,
					} satisfies IChatViewTitleActionContext,
				}) : undefined,
				disableWhileRunning: isSessionMenu,
				buttonConfigProvider: (action) => {
					if (action.id === ChatEditingShowChangesAction.ID || action.id === ViewPreviousEditsAction.Id) {
						return { showIcon: true, showLabel: false, isSecondary: true };
					}
					// The cloud-agent "Open pull request" action renders icon-only; its sibling
					// "Create pull request" action keeps its text label.
					if (action.id === 'github.copilot.chat.cloudSessions.openPullRequestForTask') {
						return { showIcon: true, showLabel: false };
					}
					return undefined;
				}
			}));
		}));

		store.add(autorun(reader => {
			const { files, added, removed, shouldShowEditingSession } = topLevelStats.read(reader);

			const buttonLabel = files === 1
				? localize('chatEditingSession.oneFile', '1 file changed')
				: localize('chatEditingSession.manyFiles', '{0} files changed', files);

			button.label = buttonLabel;
			button.element.setAttribute('aria-label', localize('chatEditingSession.ariaLabelWithCounts', '{0}, {1} lines added, {2} lines removed', buttonLabel, added, removed));

			this._workingSetLinesAddedSpan.value.textContent = `+${added}`;
			this._workingSetLinesRemovedSpan.value.textContent = `-${removed}`;

			this.setChatEditingSessionVisible(shouldShowEditingSession);
		}));

		const countsContainer = dom.$('.working-set-line-counts');
		button.element.appendChild(countsContainer);
		countsContainer.appendChild(this._workingSetLinesAddedSpan.value);
		countsContainer.appendChild(this._workingSetLinesRemovedSpan.value);

		const toggleWorkingSet = () => {
			this._workingSetCollapsed.set(!this._workingSetCollapsed.get(), undefined);
		};

		this._chatEditsActionsDisposables.add(button.onDidClick(toggleWorkingSet));
		this._chatEditsActionsDisposables.add(addDisposableListener(overviewRegion, 'click', e => {
			if (e.defaultPrevented) {
				return;
			}
			const target = e.target as HTMLElement;
			if (target.closest('.monaco-button')) {
				return;
			}
			toggleWorkingSet();
		}));

		this._chatEditsActionsDisposables.add(autorun(reader => {
			const collapsed = this._workingSetCollapsed.read(reader);
			button.icon = collapsed ? Codicon.chevronRight : Codicon.chevronDown;
			workingSetContainer.classList.toggle('collapsed', collapsed);
		}));

		if (!this._chatEditList) {
			this._chatEditList = this._chatEditsListPool.get();
			const list = this._chatEditList.object;
			this._chatEditsDisposables.add(this._chatEditList);
			this._chatEditsDisposables.add(list.onDidFocus(() => {
				this._onDidFocus.fire();
			}));
			this._chatEditsDisposables.add(list.onDidOpen(async (e) => {
				if (e.element?.kind === 'reference' && URI.isUri(e.element.reference)) {
					const modifiedFileUri = e.element.reference;
					const originalUri = e.element.options?.originalUri;

					if (e.element.options?.isDeletion && originalUri) {
						await this.editorService.openEditor({
							resource: originalUri, // instead of modified, because modified will not exist
							options: e.editorOptions
						}, e.sideBySide ? SIDE_GROUP : ACTIVE_GROUP);
						return;
					}

					// If there's a originalUri, open as diff editor
					if (originalUri) {
						await this.editorService.openEditor({
							original: { resource: originalUri },
							modified: { resource: modifiedFileUri },
							options: e.editorOptions
						}, e.sideBySide ? SIDE_GROUP : ACTIVE_GROUP);
						return;
					}

					const entry = chatEditingSession?.getEntry(modifiedFileUri);
					const input = this.configurationService.getValue<boolean>(ChatConfiguration.ReviewInDiffEditor) && entry?.state.get() === ModifiedFileEntryState.Modified
						? { original: { resource: entry.originalURI }, modified: { resource: entry.modifiedURI }, options: e.editorOptions }
						: { resource: modifiedFileUri, options: e.editorOptions };

					const pane = await this.editorService.openEditor(input, e.sideBySide ? SIDE_GROUP : ACTIVE_GROUP);

					if (pane) {
						entry?.getEditorIntegration(pane).reveal(true, e.editorOptions.preserveFocus);
					}
				}
			}));
			this._chatEditsDisposables.add(addDisposableListener(list.getHTMLElement(), 'click', e => {
				if (!this.hasFocus()) {
					this._onDidFocus.fire();
				}
			}, true));
			dom.append(workingSetContainer, list.getHTMLElement());
			dom.append(innerContainer, workingSetContainer);
		}

		store.add(autorun(reader => {
			const editEntries = editSessionEntriesObs.read(reader);
			const sessionFileEntries = sessionEntriesObs.read(reader);

			// Combine edit session entries with session file changes. At the moment, we
			// we can combine these two arrays since local chat sessions use edit session
			// entries, while background chat sessions use session file changes.
			const allEntries = editEntries.concat(sessionFileEntries);

			const maxItemsShown = 6;
			const itemsShown = Math.min(allEntries.length, maxItemsShown);
			const height = itemsShown * 22;
			const list = this._chatEditList!.object;
			list.layout(height);
			list.getHTMLElement().style.height = `${height}px`;
			list.splice(0, list.length, allEntries);
			workingSetContainer.classList.toggle('overflowing', allEntries.length > maxItemsShown);
		}));
	}

	async renderFollowups(items: IChatFollowup[] | undefined, response: IChatResponseViewModel | undefined): Promise<void> {
		if (!this.options.renderFollowups) {
			return;
		}
		this.followupsDisposables.clear();
		dom.clearNode(this.followupsContainer);

		if (items && items.length > 0) {
			this.followupsDisposables.add(this.instantiationService.createInstance<typeof ChatFollowups<IChatFollowup>, ChatFollowups<IChatFollowup>>(ChatFollowups, this.followupsContainer, items, this.location, undefined, followup => this._onDidAcceptFollowup.fire({ followup, response })));
		}
	}

	/**
	 * Sets the maximum height budget for the input part. The editor height will be
	 * clamped so it does not grow beyond what this budget allows after accounting
	 * for non-editor chrome such as attachments, toolbars, and widgets.
	 */
	setMaxHeight(maxHeight: number | undefined): void {
		this._maxHeight = maxHeight;
		this.updateToolConfirmationCarouselMaxHeight();
	}

	private updateToolConfirmationCarouselMaxHeight(): void {
		const carousel = this._currentToolConfirmationCarousel;
		if (!carousel) {
			return;
		}

		if (this._maxHeight === undefined) {
			carousel.setMaxHeight(undefined);
			return;
		}

		const carouselHeight = this.chatToolConfirmationCarouselContainer.offsetHeight;
		const otherInputHeight = Math.max(0, this.container.offsetHeight - carouselHeight);
		carousel.setMaxHeight(this._maxHeight - otherInputHeight);
	}

	/**
	 * Layout the input part with the given width. Height is intrinsic - determined by content
	 * and detected via ResizeObserver, which updates `inputPartHeight` for the parent to observe.
	 */
	layout(width: number) {
		this.cachedWidth = width;
		this._updateWorkingProgressAnimationDuration(width);
		this.updateInlineToolbarsWidth();

		const result = this._layout(width);
		this._inputPickerResponsiveLayout?.layout();
		this._secondaryPickerResponsiveLayout?.layout();
		return result;
	}

	private layoutForToolbarChange(): void {
		if (typeof this.cachedWidth === 'number') {
			// Text in line with the toolbars can wrap as they change, which changes the editor's height.
			this._layout(this.cachedWidth, true, !this.inlineInputToolbars);
		}
	}

	/** Measures the width that the toolbars in line with the text take from its row. Returns whether it changed. */
	private updateInlineToolbarsWidth(): boolean {
		if (!this.inlineInputToolbars) {
			return false;
		}
		const toolbarsWidth = this.inputActionsToolbar.getElement().getBoundingClientRect().width + this.executeToolbar.getElement().getBoundingClientRect().width;
		const width = Math.ceil(toolbarsWidth) + INLINE_TOOLBARS_ROW_SPACING;
		if (width === this.inlineToolbarsWidth) {
			return false;
		}
		this.inlineToolbarsWidth = width;
		return true;
	}

	/**
	 * Shows the toolbars in line with the text while it fits on one line beside them, and below it otherwise.
	 * Returns the editor's width: `availableWidth`, less what the toolbars take while they are beside the text.
	 */
	private layoutInlineToolbars(availableWidth: number): number {
		const inlineEditorWidth = Math.max(0, availableWidth - this.inlineToolbarsWidth);
		this.inlineToolbarsBelowText = this.needsInlineToolbarsBelowText(inlineEditorWidth);
		this.inputContainer.classList.toggle('multiline', this.inlineToolbarsBelowText);
		return this.inlineToolbarsBelowText ? availableWidth : inlineEditorWidth;
	}

	private needsInlineToolbarsBelowText(inlineEditorWidth: number): boolean {
		const model = this._inputEditor.getModel();
		if (!model || model.getValueLength() === 0) {
			return false;
		}
		if (model.getLineCount() > 1) {
			return true;
		}

		const wraps = this._inputEditor.getContentHeight() > this.singleLineInputEditorHeight;
		if (!this.inlineToolbarsBelowText) {
			// The content height tells only once the editor is laid out beside the toolbars, which the next layout follows.
			if (!wraps || this.previousInputEditorDimension?.width !== inlineEditorWidth) {
				return false;
			}
			this.inlineTextOverflow = { versionId: model.getVersionId(), editorWidth: inlineEditorWidth };
			return true;
		}

		const overflow = this.inlineTextOverflow;
		if (wraps || (overflow && overflow.versionId === model.getVersionId() && inlineEditorWidth <= overflow.editorWidth)) {
			return true;
		}

		// Wrapping leaves room for the scrollbar and breaks up to a character early, so leave a margin for both.
		const layoutInfo = this._inputEditor.getLayoutInfo();
		const wrappingMargin = layoutInfo.verticalScrollbarWidth + 2 * this._inputEditor.getOption(EditorOption.fontInfo).typicalHalfwidthCharacterWidth;
		const inlineTextWidth = inlineEditorWidth - (layoutInfo.width - layoutInfo.contentWidth) - wrappingMargin;
		const textWidth = this._inputEditor.getWidthOfLine(1);
		return textWidth < 0 || textWidth > inlineTextWidth;
	}

	/**
	 * Scale the working/progress border comet animation duration with
	 * the input width so the comet's perceived linear travel speed (the
	 * rate it sweeps along the perimeter in px/sec) stays roughly
	 * constant. A fixed cycle time made wide inputs feel sluggish, but
	 * an aggressive inverse curve made narrow inputs feel slow because
	 * their cycle was clamped while the comet had little distance to
	 * cover. Sub-linear scaling with width (`sqrt(width)`) plus tight
	 * clamps keeps both extremes looking lively.
	 */
	private _lastAnimDurationS: number | undefined;
	private _updateWorkingProgressAnimationDuration(width: number): void {
		if (!this.inputContainer) {
			return;
		}
		// Sub-linear scaling: cycle time grows with width but tapers off
		// so wide inputs still feel snappy. Tuned so ~400px → ~1.7s and
		// ~1000px → ~2.3s rather than ~4s.
		const MIN_DURATION_S = 1.4;
		const MAX_DURATION_S = 2.5;
		const safeWidth = Math.max(50, width);
		const raw = 0.55 + 0.075 * Math.sqrt(safeWidth);
		const duration = Math.min(MAX_DURATION_S, Math.max(MIN_DURATION_S, raw));

		// Skip no-op updates (e.g. repeated layout calls during steady state).
		if (this._lastAnimDurationS !== undefined && Math.abs(this._lastAnimDurationS - duration) < 0.05) {
			return;
		}
		this._lastAnimDurationS = duration;
		this.inputContainer.style.setProperty('--chat-input-anim-duration', `${duration.toFixed(2)}s`);

		// CSS animations capture animation-duration at start time and most
		// browsers do not re-pick up values that come from a custom
		// property mid-flight. If the comet is currently spinning, restart
		// it on the next animation frame so style and layout changes can
		// batch without forcing a synchronous reflow. Toggling the .working
		// class would cancel the in-flight indicator state, so instead we
		// briefly flip a marker class that the CSS uses to swap
		// animation-name.
		if (this.inputContainer.classList.contains('working')) {
			const inputContainer = this.inputContainer;
			inputContainer.classList.add('chat-input-anim-restart');
			this._workingBorderAnimationRestart.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(inputContainer), () => {
				this._workingBorderAnimationRestart.clear();
				inputContainer.classList.remove('chat-input-anim-restart');
			});
		}
	}

	private get singleLineInputEditorHeight(): number {
		const padding = this._getInputEditorPadding();
		return this._inputEditor.getOption(EditorOption.lineHeight) + padding.top + padding.bottom;
	}

	private get inputEditorMinHeight(): number | undefined {
		const padding = this._getInputEditorPadding();
		return this.options.inputEditorMinLines ? this.options.inputEditorMinLines * this._inputEditor.getOption(EditorOption.lineHeight) + padding.top + padding.bottom : undefined;
	}

	private get _effectiveInputEditorMaxHeight(): number {
		const minEditorHeight = this.inputEditorMinHeight ?? this.singleLineInputEditorHeight;
		if (this._maxHeight === undefined) {
			return Math.max(minEditorHeight, this.inputEditorMaxHeight);
		}

		// Compute non-editor height from the cached container height (updated by ResizeObserver)
		// minus the current editor height. This avoids a forced reflow from reading offsetHeight.
		const currentEditorHeight = this.previousInputEditorDimension?.height ?? 0;
		const nonEditorHeight = Math.max(0, this.height.get() - currentEditorHeight);
		const budgetForEditor = this._maxHeight - nonEditorHeight;

		// Floor the budget so the editor keeps at least one usable line. See #322523.
		return Math.max(minEditorHeight, Math.min(this.inputEditorMaxHeight, Math.max(0, budgetForEditor)));
	}

	private previousInputEditorDimension: IDimension | undefined;
	private _layout(width: number, allowRecurse = true, preserveInputEditorHeight = false): void {
		const data = this.getLayoutData();

		const followupsWidth = width - data.inputPartHorizontalPadding;
		this.followupsContainer.style.width = `${followupsWidth}px`;

		const initialEditorScrollWidth = this._inputEditor.getScrollWidth();
		const availableEditorWidth = Math.max(0, width - data.inputPartHorizontalPadding - data.editorBorder - data.inputPartHorizontalPaddingInside - data.toolbarsWidth - data.sideToolbarWidth - this.inputEditorTrailingSpace);
		const newEditorWidth = this.inlineInputToolbars ? this.layoutInlineToolbars(availableEditorWidth) : availableEditorWidth;
		const effectiveMaxHeight = this._effectiveInputEditorMaxHeight;
		const contentHeight = preserveInputEditorHeight && this.previousInputEditorDimension
			? this.previousInputEditorDimension.height
			: this._inputEditor.getContentHeight();
		const clampedContentHeight = Math.min(contentHeight, effectiveMaxHeight);
		const inputEditorHeight = this.singleLine
			? this.singleLineInputEditorHeight
			: this.inputEditorMinHeight ? Math.min(Math.max(this.inputEditorMinHeight, clampedContentHeight), effectiveMaxHeight) : clampedContentHeight;
		const newDimension = { width: newEditorWidth, height: inputEditorHeight };
		if (!this.previousInputEditorDimension || (this.previousInputEditorDimension.width !== newDimension.width || this.previousInputEditorDimension.height !== newDimension.height)) {
			// This layout call has side-effects that are hard to understand. eg if we are calling this inside a onDidChangeContent handler, this can trigger the next onDidChangeContent handler
			// to be invoked, and we have a lot of these on this editor. Only doing a layout this when the editor size has actually changed makes it much easier to follow.
			// Set first: a content size change during this layout lays out again, from this dimension.
			this.previousInputEditorDimension = newDimension;
			this.ignoreInputEditorContentSizeChanges = preserveInputEditorHeight;
			try {
				this._inputEditor.layout(newDimension);
			} finally {
				this.ignoreInputEditorContentSizeChanges = false;
			}
		}

		if (allowRecurse && initialEditorScrollWidth < 10) {
			// This is probably the initial layout. Now that the editor is layed out with its correct width, it should report the correct contentHeight
			return this._layout(width, false, preserveInputEditorHeight);
		}
	}

	private _getInputEditorPadding(): { readonly top: number; readonly bottom: number } {
		return this.options.inputEditorPadding ?? (this.options.renderStyle === 'compact' ? INPUT_EDITOR_PADDING.compact : INPUT_EDITOR_PADDING.default);
	}

	private getLayoutData() {

		// ###########################################################################
		// #                                                                         #
		// #    CHANGING THIS METHOD HAS RENDERING IMPLICATIONS FOR THE CHAT VIEW    #
		// #    IF YOU MAKE CHANGES HERE, PLEASE TEST THE CHAT VIEW THOROUGHLY:      #
		// #    - produce various chat responses                                     #
		// #    - click the response to get a focus outline                          #
		// #    - ensure the outline is not cut off at the bottom                    #
		// #                                                                         #
		// ###########################################################################

		const inputSideToolbarWidth = this.inputSideToolbarContainer ? dom.getTotalWidth(this.inputSideToolbarContainer) : 0;

		const getToolbarsWidthCompact = () => {
			const toolbarItemGap = 4;
			const executeToolbarWidth = this.cachedExecuteToolbarWidth = this.executeToolbar.getItemsWidth();
			const inputToolbarWidth = this.cachedInputToolbarWidth = this.inputActionsToolbar.getItemsWidth();
			const executeToolbarPadding = (this.executeToolbar.getItemsLength() - 1) * toolbarItemGap;
			const inputToolbarPadding = this.inputActionsToolbar.getItemsLength() ? (this.inputActionsToolbar.getItemsLength() - 1) * toolbarItemGap : 0;
			const contextUsageWidth = dom.getTotalWidth(this.contextUsageWidgetContainer);
			const inputToolbarsPadding = 12; // pdading between input toolbar/execute toolbar/contextUsage.
			return executeToolbarWidth + executeToolbarPadding + contextUsageWidth + (this.options.renderInputToolbarBelowInput ? 0 : inputToolbarWidth + inputToolbarPadding + inputToolbarsPadding);
		};

		return {
			editorBorder: 2,
			// The sessions window pads `.interactive-input-part` by 24px on each side
			// (vs the default 12px margin) so the input box aligns with the chat
			// content cards. The editor width is computed here, so it must account
			// for the same 48px total horizontal gutter or the editor overflows its
			// container and renders wider than the message content above it.
			inputPartHorizontalPadding: this.options.inputPartHorizontalPadding ?? (this.options.renderStyle === 'compact' ? 16 : (this.options.isSessionsWindow ? SESSIONS_CHAT_CONTENT_HORIZONTAL_PADDING : 24)),
			inputPartHorizontalPaddingInside: this.options.renderStyle === 'compact' ? 12 : 10,
			toolbarsWidth: this.options.renderStyle === 'compact' ? getToolbarsWidthCompact() : 0,
			sideToolbarWidth: inputSideToolbarWidth > 0 ? inputSideToolbarWidth + 4 /*gap*/ : 0,
		};
	}

	/**
	 * Gets the location of the chat widget and whether that location is maximized.
	 */
	private getWidgetLocationInfo(widget: IChatWidget): IChatWidgetLocationInfo {
		// Editor context (quick chat, inline chat, etc.)
		if (isIChatResourceViewContext(widget.viewContext)) {
			return { location: ChatWidgetLocation.Editor, isMaximized: false };
		}

		// View context - determine actual location from view descriptor service
		if (isIChatViewViewContext(widget.viewContext)) {
			const viewLocation = this.viewDescriptorService.getViewLocationById(widget.viewContext.viewId);
			const sideBarPosition = this.layoutService.getSideBarPosition();

			switch (viewLocation) {
				case ViewContainerLocation.Panel:
					return {
						location: ChatWidgetLocation.Panel,
						isMaximized: this.layoutService.isPanelMaximized(),
					};
				case ViewContainerLocation.AuxiliaryBar:
					// AuxiliaryBar is on the opposite side of the primary sidebar
					return {
						location: sideBarPosition === Position.LEFT ? ChatWidgetLocation.SidebarRight : ChatWidgetLocation.SidebarLeft,
						isMaximized: this.layoutService.isAuxiliaryBarMaximized(),
					};
				case ViewContainerLocation.Sidebar:
				default:
					// Primary sidebar follows its configured position
					// Note: Primary sidebar cannot be maximized, so always false
					return {
						location: sideBarPosition === Position.LEFT ? ChatWidgetLocation.SidebarLeft : ChatWidgetLocation.SidebarRight,
						isMaximized: false,
					};
			}
		}

		// Fallback for unknown contexts
		return { location: ChatWidgetLocation.Editor, isMaximized: false };
	}

	private getDefaultScrollbarOptions(): IEditorScrollbarOptions {
		const scrollbar = this._inputEditor.getRawOptions().scrollbar ?? {};
		return this.options.renderStyle === 'compact'
			? { ...scrollbar, vertical: 'hidden' }
			: { ...scrollbar, vertical: 'auto', verticalScrollbarSize: 7 };
	}

	private getVisibleScrollbarOptions(): IEditorScrollbarOptions {
		const scrollbar = this._inputEditor.getRawOptions().scrollbar ?? {};
		return this.options.renderStyle === 'compact'
			? { ...scrollbar, vertical: 'hidden' }
			: { ...scrollbar, vertical: 'visible', verticalScrollbarSize: 7 };
	}

	private updateInputEditorScrollbarOptions(): void {
		this._inputEditor.updateOptions({
			scrollbar: this._forceVisibleScrollbarUntilAccept
				? this.getVisibleScrollbarOptions()
				: this.getDefaultScrollbarOptions()
		});
	}

	showScrollbarUntilAccept(): void {
		this._forceVisibleScrollbarUntilAccept = true;
		this.updateInputEditorScrollbarOptions();
	}

	private resetScrollbarVisibilityAfterAccept(): void {
		if (!this._forceVisibleScrollbarUntilAccept) {
			return;
		}

		this._forceVisibleScrollbarUntilAccept = false;
		this.updateInputEditorScrollbarOptions();
	}
}


function getLastPosition(model: ITextModel): IPosition {
	return { lineNumber: model.getLineCount(), column: model.getLineLength(model.getLineCount()) + 1 };
}

const chatInputEditorContainerSelector = '.interactive-input-editor';
setupSimpleEditorSelectionStyling(chatInputEditorContainerSelector);

type ChatSessionPickerWidget = ChatSessionPickerActionItem;

class ChatSessionPickersContainerActionItem extends ActionViewItem {
	constructor(
		action: IAction,
		private readonly widgets: ChatSessionPickerWidget[],
		options?: IActionViewItemOptions
	) {
		super(null, action, options ?? {});
	}

	override render(container: HTMLElement): void {
		container.classList.add('chat-sessionPicker-container');
		for (const widget of this.widgets) {
			const itemContainer = dom.$('.action-item.chat-sessionPicker-item');
			widget.render(itemContainer);
			container.appendChild(itemContainer);
		}
	}

	show(): void {
		this.widgets[0]?.show();
	}

	override dispose(): void {
		for (const widget of this.widgets) {
			widget.dispose();
		}
		super.dispose();
	}
}

class HiddenActionViewItem extends BaseActionViewItem {
	constructor(action: IAction) {
		super(undefined, action);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.style.display = 'none';
	}
}
