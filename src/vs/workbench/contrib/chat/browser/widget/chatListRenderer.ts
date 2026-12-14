/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { renderFormattedText } from '../../../../../base/browser/formattedTextRenderer.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { IActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { alert } from '../../../../../base/browser/ui/aria/aria.js';
import { ButtonBar } from '../../../../../base/browser/ui/button/button.js';
import { createInstantHoverDelegate, getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { HoverStyle, IManagedHover } from '../../../../../base/browser/ui/hover/hover.js';
import { CachedListVirtualDelegate, IListElementRenderDetails } from '../../../../../base/browser/ui/list/list.js';
import { IStickyScrollNodeSourceRange } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { ActionRunner, IAction, toAction } from '../../../../../base/common/actions.js';
import { coalesce, distinct } from '../../../../../base/common/arrays.js';
import { findLast } from '../../../../../base/common/arraysFind.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { renderScheduledRequestAbsoluteTime, renderScheduledRequestTime } from './chatScheduledRequestTime.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { canceledName } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { FuzzyScore } from '../../../../../base/common/filters.js';
import { IMarkdownString, MarkdownString, escapeMarkdownSyntaxTokens } from '../../../../../base/common/htmlContent.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, dispose, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { rewriteMarkdownLinks } from '../../../../../base/common/markdownLinks.js';
import { marked } from '../../../../../base/common/marked/marked.js';
import { ScrollEvent } from '../../../../../base/common/scrollable.js';
import { FileAccess, Schemas } from '../../../../../base/common/network.js';
import { clamp, formatTokenCount } from '../../../../../base/common/numbers.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { MenuEntryActionViewItem, createActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { MenuId, MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IMarkdownRenderer } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { isDark } from '../../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { isCopilotAgentHostSessionType } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { isCreateChatTool, isCreateSessionTool, isSendMessageTool } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { isNextActionPredictionSteerMessage } from '../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { CodiconActionViewItem } from '../../../notebook/browser/view/cellParts/cellActionView.js';
import { annotateSpecialMarkdownContent, extractSubAgentInvocationIdFromText, hasCodeblockUriTag, hasEditCodeblockUriTag } from '../../common/widget/annotations.js';
import { checkModeOption } from '../../common/chat.js';
import { IChatAgentMetadata } from '../../common/participants/chatAgents.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatProgressResponseContent, IChatTextEditGroup } from '../../common/model/chatModel.js';
import { chatSubcommandLeader, IParsedChatRequest } from '../../common/requestParser/chatParserTypes.js';
import { TerminalToolId } from '../../common/tools/terminalToolIds.js';
import { ChatAgentVoteDirection, ChatErrorLevel, ChatRequestQueueKind, ElicitationState, IChatConfirmation, IChatContentReference, IChatDisabledClaudeHooksPart, IChatElicitationRequest, IChatElicitationRequestSerialized, IChatExtensionsContent, IChatExternalEdit, IChatFollowup, IChatHookPart, IChatMarkdownContent, IChatMcpServersStarting, IChatMcpServersStartingSerialized, IChatMultiDiffData, IChatMultiDiffDataSerialized, IChatPlanReview, IChatPlanReviewResult, IChatPullRequestContent, IChatQuestionAnswerValue, IChatQuestionAnswers, IChatQuestionCarousel, IChatService, IChatTask, IChatTaskSerialized, IChatThinkingPart, IChatToolInvocation, IChatToolInvocationSerialized, IChatTreeData, IChatUndoStop, IChatUsageModelTotal, isChatFollowup, formatCopilotCredits, formatCopilotCreditsLabel } from '../../common/chatService/chatService.js';
import { getFusionPassAnswerIndex, getFusionPassCreditRows, type FusionPassStatus, type IFusionPassCreditRow, type IFusionPassState } from '../../common/chatFusionPasses.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { getModelProviderLogo } from './input/modelPicker/modelProviderIcons.js';
import { ChatPlanReviewData } from '../../common/model/chatProgressTypes/chatPlanReviewData.js';
import { ChatQuestionCarouselData, maskPasswordAnswers } from '../../common/model/chatProgressTypes/chatQuestionCarouselData.js';
import { localChatSessionType } from '../../common/chatSessionsService.js';
import { getChatSessionType } from '../../common/model/chatUri.js';
import { getExplicitFileOrImageAttachmentSummary, IChatRequestVariableEntry, isExplicitFileOrImageVariableEntry, isPasteVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { getStickyScrollTargetItem, IChatChangesSummaryPart, IChatCodeCitations, IChatErrorDetailsPart, IChatReferences, IChatRendererContent, IChatRequestViewModel, IChatResponseViewModel, IChatViewModel, IChatWorkingProgress, isRequestVM, isResponseVM, IChatPendingDividerViewModel, isPendingDividerVM, IChatTurnPillsPart, IChatScheduledRequestViewModel, isScheduledRequestVM, IChatSuggestedRequestViewModel, isSuggestedRequestVM } from '../../common/model/chatViewModel.js';
import { getNWords } from '../../common/model/chatWordCounter.js';
import { CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, ChatAgentLocation, ChatConfiguration, ChatModeKind, ChatProgressAnimation, ChatProgressVerbosity, ChatResponseStats, CollapsedToolsDisplayMode, ThinkingDisplayMode } from '../../common/constants.js';
import { getConfiguredProgressAnimation } from './chatWorkingLogo.js';
import { formatChatRequestTimestamp, formatChatResponseDetails, formatChatResponseElapsedTime } from '../../common/chatProgressFormatting.js';
import { ClickAnimation } from '../../../../../base/browser/ui/animations/animations.js';
import { ForkConversationActionId } from '../actions/chatForkActions.js';
import { MarkHelpfulActionId } from '../actions/chatTitleActions.js';
import { focusChatModelFeedbackSurveyAction } from '../actions/chatModelFeedbackSurveyActions.js';
import { ChatSuggestedRequestMenu, ChatTreeItem, IChatCodeBlockInfo, IChatFileTreeInfo, IChatListItemRendererOptions, IChatResponseIdentity, IChatWidget, IChatWidgetService } from '../chat.js';
import { getCompactCodicon } from '../chatIcons.js';
import { stripSystemNotificationWrapper } from '../chatRequestText.js';
import { ChatModelFeedbackSurveyWidget } from '../feedbackSurvey/chatModelFeedbackSurveyWidget.js';
import { AgentHostSnapshotController } from '../agentSessions/agentHost/agentHostSnapshotController.js';
import { RestoreCheckpointActionId, StartOverActionId } from '../chatEditing/chatEditingActions.js';
import { ChatForkActionViewItem } from './chatForkActionViewItem.js';
import { ChatRestoreCheckpointActionViewItem } from './chatRestoreCheckpointActionViewItem.js';
import { ChatAgentHover, getChatAgentHoverOptions } from './chatAgentHover.js';
import { ChatContentMarkdownRenderer } from './chatContentMarkdownRenderer.js';
import { ChatAgentCommandContentPart } from './chatContentParts/chatAgentCommandContentPart.js';
import { ChatAgentMergeContentPart, getAgentMergeRequestSummary } from './chatContentParts/chatAgentMergeContentPart.js';
import { ChatArtifactActionContentPart, getArtifactRequestPresentation } from './chatContentParts/chatArtifactActionContentPart.js';
import { ChatAnonymousRateLimitedPart } from './chatContentParts/chatAnonymousRateLimitedPart.js';
import { ChatAttachmentsContentPart } from './chatContentParts/chatAttachmentsContentPart.js';
import { ChatAutoModeResolutionContentPart } from './chatContentParts/chatAutoModeResolutionContentPart.js';
import { ChatModelRouterDecisionContentPart } from './chatContentParts/chatModelRouterDecisionContentPart.js';
import { ChangesSummaryFileListPool, ChatCheckpointFileChangesSummaryContentPart } from './chatContentParts/chatChangesSummaryPart.js';
import { ChatTurnPillsContentPart, IChatTurnPillsDisclosureState } from './chatContentParts/chatTurnPillsPart.js';
import { ChatCodeCitationContentPart } from './chatContentParts/chatCodeCitationContentPart.js';
import { ChatCollapsibleContentPart } from './chatContentParts/chatCollapsibleContentPart.js';
import { areChatCommandsEnabled, ChatCommandButtonContentPart } from './chatContentParts/chatCommandContentPart.js';
import { ChatConfirmationContentPart } from './chatContentParts/chatConfirmationContentPart.js';
import { DiffEditorPool, EditorPool } from './chatContentParts/chatContentCodePools.js';
import { IChatContentPart, IChatContentPartDiffData, IChatContentPartRenderContext, InlineTextModelCollection } from './chatContentParts/chatContentParts.js';
import { ChatElicitationContentPart } from './chatContentParts/chatElicitationContentPart.js';
import { ChatErrorConfirmationContentPart } from './chatContentParts/chatErrorConfirmationPart.js';
import { ChatErrorContentPart } from './chatContentParts/chatErrorContentPart.js';
import { ChatPlanReviewPart } from './chatContentParts/chatPlanReviewPart.js';
import { ChatQuestionCarouselPart } from './chatContentParts/chatQuestionCarouselPart.js';
import { ChatExtensionsContentPart } from './chatContentParts/chatExtensionsContentPart.js';
import { ChatMarkdownContentPart, codeblockHasClosingBackticks } from './chatContentParts/chatMarkdownContentPart.js';
import { ChatMcpServersInteractionContentPart } from './chatContentParts/chatMcpServersInteractionContentPart.js';
import { getChatNativeComponentsRenderer, IChatNativeComponentsRenderer } from './chatContentParts/chatNativeComponents.js';
import { getChatWorkPresentationRenderer, IChatWorkPresentationRenderer } from './chatContentParts/chatWorkPresentation.js';
import { ChatMcpAuthenticationContentPart } from './chatContentParts/chatMcpAuthenticationContentPart.js';
import { ChatMcpServersStartingContentPart } from './chatContentParts/chatMcpServersStartingContentPart.js';
import { ChatDisabledClaudeHooksContentPart } from './chatContentParts/chatDisabledClaudeHooksContentPart.js';
import { ChatMultiDiffContentPart } from './chatContentParts/chatMultiDiffContentPart.js';
import { ChatProgressContentPart, ChatWorkingProgressContentPart } from './chatContentParts/chatProgressContentPart.js';
import { ChatPullRequestContentPart } from './chatContentParts/chatPullRequestContentPart.js';
import { ChatQuotaExceededPart } from './chatContentParts/chatQuotaExceededPart.js';
import { ChatCollapsibleListContentPart, ChatUsedReferencesListContentPart, CollapsibleListPool } from './chatContentParts/chatReferencesContentPart.js';
import { ChatRequestOriginPart } from './chatContentParts/chatRequestOriginPart.js';
import { ChatTaskContentPart } from './chatContentParts/chatTaskContentPart.js';
import { ChatSystemNotificationContentPart } from './chatContentParts/chatSystemNotificationContentPart.js';
import { hasPersistentChatResponseFooterAction } from './chatResponseFooterActions.js';
import { ChatTextEditContentPart } from './chatContentParts/chatTextEditContentPart.js';
import { ChatThinkingContentPart, getEffectiveThinkingDisplayMode } from './chatContentParts/chatThinkingContentPart.js';
import { ChatThinkingTitleController } from './chatThinkingTitleController.js';
import { ChatLayoutTrace, ChatLayoutTraceMethod } from './chatLayoutTrace.js';
import { aggregateChatEditDiffs, ChatEditStatsButton } from './chatContentParts/chatEditStatsButton.js';
import { ChatSubagentContentPart } from './chatContentParts/chatSubagentContentPart.js';
import { ChatFusionPassContentPart, fusionPassRowOwnsOutput, getFusionPassCreditInputs, getFusionPassStepRole, isFusionPassOutputContent, isFusionPassToolInvocation, setFusionPassResponseNodeRole, type FusionPassResponseNodeRole } from './chatContentParts/chatFusionPassContentPart.js';
import { createModelProviderLogo } from './chatContentParts/chatModelProviderLogo.js';
import { ChatTreeContentPart, TreePool } from './chatContentParts/chatTreeContentPart.js';
import { ChatWorkspaceEditContentPart } from './chatContentParts/chatWorkspaceEditContentPart.js';
import { ChatExternalEditContentPart } from './chatContentParts/chatExternalEditContentPart.js';
import { ChatToolInvocationPart } from './chatContentParts/toolInvocationParts/chatToolInvocationPart.js';
import { ChatImageGenerationBatchPart } from './chatContentParts/chatImageGenerationBatchPart.js';
import { ChatInlineAttachmentRenderer, ChatMarkdownDecorationsRenderer } from './chatContentParts/chatMarkdownDecorationsRenderer.js';
import { ChatInputSessionLinkDetector, linkSessionMentions } from './input/editor/chatInputSessionLinkProvider.js';
import { getInlineRequestAttachments, recoverAttachmentMentions } from '../../common/attachments/chatInlineAttachments.js';
import { ChatEditorOptions } from './chatOptions.js';
import { ChatInputNotificationWidget } from './input/chatInputNotificationWidget.js';
import { ChatCodeBlockContentProvider, CodeBlockPart } from './chatContentParts/codeBlockPart.js';
import { autorun, autorunHandleChanges, autorunPerKeyedItem, autorunSelfDisposable, constObservable, derived, IObservable, observableFromEvent, observableSignal, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { ChatHookContentPart } from './chatContentParts/chatHookContentPart.js';
import { ChatPendingDragController } from './chatPendingDragAndDrop.js';
import { HookType } from '../../common/promptSyntax/hookTypes.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { AccessibilityWorkbenchSettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { getImageGenerationBatch, isActiveBackgroundTerminalToolInvocation, isAskQuestionsToolInvocation, isCarouselToolConfirmation, isImageGenerationToolInProgress, isImageGenerationToolInvocation, isMcpToolInvocation } from './chatContentParts/toolInvocationParts/chatToolPartUtilities.js';
import { isToolResultInputOutputDetails } from '../../common/tools/languageModelToolsService.js';
import { isAgentHostTarget } from '../agentSessions/agentSessions.js';

const $ = dom.$;

const COPILOT_USERNAME = 'GitHub Copilot';
const WORKING_CAUGHT_UP_DEBOUNCE_MS = 750;
const DEFAULT_CHAT_ITEM_HORIZONTAL_PADDING = 40;

export interface IChatListItemTemplate {
	transcriptNotice?: ChatInputNotificationWidget;
	currentElement?: ChatTreeItem;
	renderedReadOnly?: boolean;
	renderedInputRequests?: boolean;
	renderedHtmlPreviews?: boolean;
	/** The native components renderer the template was rendered with, if native components were on. */
	renderedNativeComponents?: IChatNativeComponentsRenderer;
	/** The work presentation renderer the template was rendered with, if presentations were on. */
	renderedWorkPresentations?: IChatWorkPresentationRenderer;
	renderedPersistentProgress?: boolean;
	renderedStickyProgress?: boolean;
	/** The persistent progress verbosity the template was rendered with, if persistent progress was on. */
	renderedProgressVerbosity?: ChatProgressVerbosity;
	/**
	 * The parts that are currently rendered in the template. Note that these are purposely not added to elementDisposables-
	 * they are disposed in a separate cycle after diffing with the next content to render.
	 */
	renderedParts?: IChatContentPart[];
	/**
	 * Tool parts that have been moved out of a thinking part into the row's value
	 * container. Their lifecycle matches `renderedParts` (cleared by
	 * `clearRenderedParts`), not `elementDisposables` which is cleared on
	 * virtualization recycle.
	 */
	movedOutToolParts?: DisposableMap<string, IDisposable>;
	/**
	 * Element used to track whether the template is mounted in the DOM.
	 */
	renderedPartsMounted?: boolean;
	renderedContent?: ReadonlyArray<IChatRendererContent>;
	completedResponseDisclosure?: HTMLDetailsElement;
	completedResponseCollapseStartIndex?: number;
	completedResponseCollapseEndIndex?: number;
	completedResponseStepCount?: number;
	completedResponseDisclosureOpen?: boolean;
	wasResponseComplete?: boolean;
	readonly completedResponseDisclosureDisposables: DisposableStore;
	readonly scheduledRequestDisposables: DisposableStore;
	scheduledRequestHadFocus?: boolean;
	scheduledRequestAnchor?: HTMLElement;
	/**
	 * Token-usage breakdown hover for the response footer's model/credits stat.
	 * Template-scoped because the focusable footer container is reused across
	 * element renders, allowing its managed hover to be updated in place.
	 */
	readonly responseTokenStatsHover: MutableDisposable<IManagedHover>;

	/** Drag handle element for reordering pending requests, if currently rendered. */
	dragHandle?: HTMLElement;

	readonly rowContainer: HTMLElement;
	/** Height allocated by the list for the currently rendered row. */
	allocatedHeight?: number;
	lastMeasuredHeight?: number;
	readonly titleToolbar?: MenuWorkbenchToolBar;
	readonly header?: HTMLElement;
	readonly footerToolbar: MenuWorkbenchToolBar;
	readonly footerToolbarContainer: HTMLElement;
	readonly footerDetailsContainer: HTMLElement;
	readonly avatarContainer: HTMLElement;
	readonly username: HTMLElement;
	readonly detail: HTMLElement;
	readonly value: HTMLElement;
	stickyScrollSource?: HTMLElement;
	readonly requestTimestampContainer: HTMLElement;
	readonly contextKeyService: IContextKeyService;
	readonly instantiationService: IInstantiationService;
	readonly templateDisposables: IDisposable;
	readonly elementDisposables: DisposableStore;
	readonly agentHover: ChatAgentHover;
	readonly requestHover: HTMLElement;
	readonly disabledOverlay: HTMLElement;
	readonly checkpointToolbar: MenuWorkbenchToolBar;
	readonly checkpointRestoreToolbar: MenuWorkbenchToolBar;
	readonly checkpointContainer: HTMLElement;
	readonly checkpointRestoreContainer: HTMLElement;
	/** Inline model feedback survey shown beneath the footer, when an experiment offers one. */
	readonly feedbackSurveyWidget: ChatModelFeedbackSurveyWidget;
}

interface IPendingProgressContent extends IDisposable {
	readonly fragment: DocumentFragment;
}

function escapeMarkdownLinkLabel(label: string): string {
	return label.replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
}

export function buildPlanReviewProgressContent(review: IChatPlanReview, message: string): MarkdownString {
	const renderedAsUsed = !!review.isUsed;
	const data = renderedAsUsed && !review.data?.rejected ? review.data : undefined;
	const overall = data?.feedbackOverall?.trim();
	const inlineMd = data?.feedbackInlineMarkdown?.trim();
	const feedbackMarkdown = [overall, inlineMd].filter(value => !!value).join('\n\n')
		|| data?.feedback?.trim();

	const content = new MarkdownString(undefined, { supportThemeIcons: true });
	content.appendText(message);
	if (feedbackMarkdown) {
		content.appendMarkdown('\n\n');
		content.appendMarkdown(feedbackMarkdown);
	}

	if (renderedAsUsed) {
		const reviewContent = review.content.trim();
		const planUri = review.planUri ? URI.revive(review.planUri) : undefined;
		if (reviewContent || planUri) {
			content.appendMarkdown('\n\n');
			if (reviewContent) {
				content.appendMarkdown(reviewContent);
			}
			if (planUri) {
				if (reviewContent) {
					content.appendMarkdown('\n\n');
				}
				const planFileName = basename(planUri);
				const label = planFileName
					? localize('chat.planReview.openFullPlanFile', "Open full plan file ({0})", planFileName)
					: localize('chat.planReview.openFullPlan', "Open full plan file");
				const planWidgetUri = planUri.with({ query: planUri.query ? `${planUri.query}&vscodeLinkType=file` : 'vscodeLinkType=file' });
				content.appendMarkdown(`[${escapeMarkdownLinkLabel(label)}](${planWidgetUri.toString(true)})`);
			}
		}
	}
	return content;
}

interface IItemHeightChangeParams {
	element: ChatTreeItem;
	height: number;
}

export function shouldScheduleInitialHeightChange(normalizedHeight: number, allocatedHeight: number | undefined): boolean {
	return typeof allocatedHeight !== 'number' || normalizedHeight > allocatedHeight;
}

export function getFinalResponseStartIndex(content: ReadonlyArray<IChatRendererContent>, allowSingleToolGap = false): number | undefined {
	// A Copilot Fusion response's answer is the closing text of its answer pass.
	const fusionAnswer = getFusionPassAnswerRange(content);
	if (fusionAnswer === null) {
		return undefined;
	}
	const start = fusionAnswer?.start ?? 0;
	let index = (fusionAnswer?.end ?? content.length) - 1;
	while (index >= start) {
		const part = content[index];
		if (part.kind === 'markdownContent' && part.content.value.length) {
			break;
		}
		index--;
	}

	if (index < start) {
		return undefined;
	}

	index = getMarkdownRunStartIndex(content, index, start);
	if (!allowSingleToolGap) {
		return index;
	}

	// A final tool call, and the reasoning around it, can separate a detailed answer from its closing summary.
	// So can the routing notice of the model call that wrote the summary, such as an autopilot continuation.
	let gapStartIndex = index;
	let toolCount = 0;
	let hasRoutingNotice = false;
	while (gapStartIndex > start) {
		const previous = content[gapStartIndex - 1];
		if (previous.kind === 'toolInvocation' || previous.kind === 'toolInvocationSerialized') {
			toolCount++;
		} else if (previous.kind === 'autoModeResolution') {
			hasRoutingNotice = true;
		} else if (previous.kind !== 'thinking') {
			break;
		}
		gapStartIndex--;
	}
	if (toolCount > 1 || (toolCount === 0 && !hasRoutingNotice)) {
		return index;
	}
	const answerStartIndex = getMarkdownRunStartIndex(content, gapStartIndex, start);
	// Edit code blocks render as pills among the tool calls, so on their own they are work rather than an answer.
	return content.slice(answerStartIndex, gapStartIndex).some(part => !isEditOnlyMarkdown(part)) ? answerStartIndex : index;
}

function getMarkdownRunStartIndex(content: ReadonlyArray<IChatRendererContent>, index: number, start = 0): number {
	while (index > start && content[index - 1].kind === 'markdownContent') {
		index--;
	}
	return index;
}

/** A Copilot Fusion pass's status, as its row reads it. */
function getFusionPassStatus(part: IChatToolInvocation | IChatToolInvocationSerialized): FusionPassStatus {
	const data = part.toolSpecificData;
	return (data?.kind === 'subagent' ? data.phaseStatus : undefined) ?? (IChatToolInvocation.isComplete(part) ? 'succeeded' : 'running');
}

/**
 * The output range of the Copilot Fusion pass whose output became a completed response's answer.
 * `undefined` without passes; `null` when no main pass succeeded or that pass wrote no text.
 */
function getFusionPassAnswerRange(content: ReadonlyArray<IChatRendererContent>): { readonly start: number; readonly end: number } | null | undefined {
	const rowIndexes: number[] = [];
	const passes: IFusionPassState[] = [];
	content.forEach((part, index) => {
		if (isFusionPassToolInvocation(part)) {
			rowIndexes.push(index);
		}
	});
	if (!rowIndexes.length) {
		return undefined;
	}
	rowIndexes.forEach((rowIndex, pass) => {
		const row = content[rowIndex];
		if (isFusionPassToolInvocation(row)) {
			const output = content.slice(rowIndex + 1, rowIndexes[pass + 1] ?? content.length);
			passes.push({
				id: row.toolCallId,
				status: getFusionPassStatus(row),
				scope: row.toolSpecificData.fusionPass.scope,
				hasOutput: output.some(part => part.kind === 'markdownContent' && part.content.value.trim().length > 0 && !isEditOnlyMarkdown(part)),
			});
		}
	});
	const answerIndex = getFusionPassAnswerIndex(passes, true);
	if (answerIndex === undefined || !passes[answerIndex].hasOutput) {
		return null;
	}
	return { start: rowIndexes[answerIndex] + 1, end: rowIndexes[answerIndex + 1] ?? content.length };
}

/** Whether the Markdown holds edit code blocks and no other content. */
function isEditOnlyMarkdown(part: IChatRendererContent): boolean {
	if (part.kind !== 'markdownContent') {
		return false;
	}
	if (part.codeblockUri?.isEdit) {
		return true;
	}
	return hasEditCodeblockUriTag(part.content.value)
		&& marked.lexer(part.content.value).every(token => token.type === 'space' || (token.type === 'code' && hasEditCodeblockUriTag(token.text)));
}

function isKeptVisiblePart(part: IChatContentPart | undefined): boolean {
	return part instanceof ChatModelRouterDecisionContentPart
		|| (part instanceof ChatAutoModeResolutionContentPart || part instanceof ChatSystemNotificationContentPart) && part.keepVisible;
}

function isSessionCreatedOutcomeTool(part: IChatRendererContent): boolean {
	return (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized')
		&& part.toolSpecificData?.kind === 'sessionCreated';
}

function getSessionCreatedOutcomeLink(part: IChatRendererContent): string | undefined {
	return (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && part.toolSpecificData?.kind === 'sessionCreated'
		? part.toolSpecificData.openLink
		: undefined;
}

function getFinalResponseLinkTargets(content: ReadonlyArray<IChatRendererContent>): ReadonlySet<string> {
	const targets = new Set<string>();
	const finalResponseStartIndex = getFinalResponseStartIndex(content);
	if (finalResponseStartIndex === undefined) {
		return targets;
	}

	for (let index = finalResponseStartIndex; index < content.length; index++) {
		const part = content[index];
		if (part.kind !== 'markdownContent') {
			break;
		}
		rewriteMarkdownLinks(part.content.value, {
			rewriteLink: token => {
				if (token.type === 'link') {
					targets.add(token.href);
				}
				return undefined;
			}
		});
	}
	return targets;
}

export function getFinalResponseStartIndexAfterMovingResponseOutcomeTools(content: ReadonlyArray<IChatRendererContent>, allowSingleToolGap = false): number | undefined {
	const finalResponseStartIndex = getFinalResponseStartIndex(content, allowSingleToolGap);
	if (finalResponseStartIndex === undefined) {
		return undefined;
	}

	let movedToolCount = 0;
	for (let index = 0; index < finalResponseStartIndex; index++) {
		if (isSessionCreatedOutcomeTool(content[index])) {
			movedToolCount++;
		}
	}
	return finalResponseStartIndex - movedToolCount;
}

export function isFinalResponseRendered(content: ReadonlyArray<IChatRendererContent>, finalResponseStartIndex: number | undefined): boolean {
	return finalResponseStartIndex !== undefined && content[finalResponseStartIndex]?.kind === 'markdownContent';
}

export function moveResponseOutcomeToolsAfterFinalResponse(content: ReadonlyArray<IChatRendererContent>): IChatRendererContent[] {
	const outcomeTools = content.filter(isSessionCreatedOutcomeTool);
	if (outcomeTools.length === 0) {
		return [...content];
	}
	const responseLinkTargets = outcomeTools.some(part => getSessionCreatedOutcomeLink(part) !== undefined)
		? getFinalResponseLinkTargets(content)
		: undefined;
	const seenSessionLinks = new Set<string>();
	const uniqueOutcomeTools = outcomeTools.filter(part => {
		const openLink = getSessionCreatedOutcomeLink(part);
		if (openLink === undefined) {
			return true;
		}
		if (responseLinkTargets?.has(openLink) || seenSessionLinks.has(openLink)) {
			return false;
		}
		seenSessionLinks.add(openLink);
		return true;
	});

	const finalResponseStartIndex = getFinalResponseStartIndexAfterMovingResponseOutcomeTools(content);
	if (finalResponseStartIndex === undefined) {
		return [...content];
	}

	const reordered = content.filter(part => !isSessionCreatedOutcomeTool(part));
	let insertionIndex = finalResponseStartIndex;
	while (reordered[insertionIndex]?.kind === 'markdownContent') {
		insertionIndex++;
	}
	reordered.splice(insertionIndex, 0, ...uniqueOutcomeTools);
	return reordered;
}

/**
 * Moves the passes after a completed Copilot Fusion run's answer pass, with their output, to just before the answer,
 * which starts at `answerStart` when given. The response's own parts after them, such as closing notices, stay after it.
 */
export function moveFusionPassRowsBeforeFinalResponse(content: ReadonlyArray<IChatRendererContent>, answerStart?: IChatRendererContent): IChatRendererContent[] {
	const answer = getFusionPassAnswerRange(content);
	const knownStartIndex = answer && answerStart ? content.indexOf(answerStart) : -1;
	const answerStartIndex = !answer ? undefined : knownStartIndex >= answer.start && knownStartIndex < answer.end ? knownStartIndex : getFinalResponseStartIndex(content, true);
	if (!answer || answerStartIndex === undefined || answer.end === content.length) {
		return [...content];
	}
	const laterPasses: IChatRendererContent[] = [];
	const responseParts: IChatRendererContent[] = [];
	for (const part of content.slice(answer.end)) {
		(isFusionPassToolInvocation(part) || isFusionPassOutputContent(part) ? laterPasses : responseParts).push(part);
	}
	return [...content.slice(0, answerStartIndex), ...laterPasses, ...content.slice(answerStartIndex, answer.end), ...responseParts];
}

/**
 * A completed response's content in the order it renders, and Find indexes it: session outcomes after the answer and
 * a Copilot Fusion run's later passes before it, around the answer found before the outcomes move.
 */
export function orderCompletedResponseContent(content: ReadonlyArray<IChatRendererContent>): IChatRendererContent[] {
	const answerStartIndex = getFusionPassAnswerRange(content) ? getFinalResponseStartIndex(content, true) : undefined;
	return moveFusionPassRowsBeforeFinalResponse(moveResponseOutcomeToolsAfterFinalResponse(content), answerStartIndex === undefined ? undefined : content[answerStartIndex]);
}

/** Where the final response starts in a completed response's rendered content, which leads with the references slot. */
export function getRenderedFinalResponseStartIndex(responseContent: ReadonlyArray<IChatRendererContent>): number | undefined {
	const answerStartIndex = getFinalResponseStartIndex(responseContent, true);
	if (answerStartIndex === undefined) {
		return undefined;
	}
	const index = orderCompletedResponseContent(responseContent).indexOf(responseContent[answerStartIndex]);
	return index < 0 ? undefined : index + 1;
}

export function formatCompletedResponseDisclosureLabel(stepCount: number, elapsedMs: number | undefined): string {
	const elapsed = formatChatResponseElapsedTime(elapsedMs);
	if (stepCount === 1) {
		return elapsed
			? localize('chat.responseCompletedOneStepIn', "Completed 1 step in {0}", elapsed)
			: localize('chat.responseCompletedOneStep', "Completed 1 step");
	}
	return elapsed
		? localize('chat.responseCompletedStepsIn', "Completed {0} steps in {1}", stepCount, elapsed)
		: localize('chat.responseCompletedSteps', "Completed {0} steps", stepCount);
}

export function getVisibleCompletedResponseItemCount(nodes: ReadonlyArray<Node>): number {
	let visibleItemCount = 0;
	let followsPassWithOutput = false;
	for (const node of nodes) {
		if (dom.isHTMLElement(node) && (node.hidden || node.style.display === 'none')) {
			continue;
		}
		// A Copilot Fusion pass is one step: its output belongs to its row.
		const passRole = dom.isHTMLElement(node) ? getFusionPassStepRole(node, followsPassWithOutput) : undefined;
		if (passRole === 'passRow') {
			visibleItemCount++;
			followsPassWithOutput = fusionPassRowOwnsOutput(node as HTMLElement);
			continue;
		}
		if (passRole === 'passOutput') {
			continue;
		}
		if (dom.isHTMLElement(node) && node.classList.contains('chat-tool-chain') && !node.classList.contains('chat-tool-chain-collapsible')) {
			const content = Array.from(node.children).find(child => child.classList.contains('chat-thinking-collapsible'));
			if (content) {
				visibleItemCount += getVisibleCompletedResponseItemCount(Array.from(content.children));
			}
		} else {
			visibleItemCount++;
		}
	}
	return visibleItemCount;
}

/**
 * The AI credits of a Copilot Fusion response shown inline, per step and model, with the total they add up to.
 */
export interface IResponseFusionPassCredits {
	readonly rows: readonly IFusionPassCreditRow[];
	readonly total: number;
	/** Whether each model is led by its provider's logo, as `chat.modelLogos.enabled` says. */
	readonly showModelLogos?: boolean;
}

/**
 * Response details shown when hovering the response footer's model and credits
 * stat. Provider call-level token reports are aggregated by model for the whole
 * turn. A Copilot Fusion response shown inline lists its AI credits per step and
 * model first, then the total.
 *
 * Returns `undefined` when the provider reported no totals, in which case no
 * hover should be shown at all. The result doubles as managed-hover content and
 * carries a footer label with exact counts but no completion time, since the
 * verbose footer already includes it in its accessible name.
 */
export function formatResponseTokenStats(modelTotals: readonly IChatUsageModelTotal[] | undefined, completedAt?: number, fusionPassCredits?: IResponseFusionPassCredits): { readonly markdown: MarkdownString; readonly markdownNotSupportedFallback: string; readonly footerAriaLabel: string } | undefined {
	if (!modelTotals?.length && !fusionPassCredits?.rows.length) {
		return undefined;
	}

	const title = localize('chat.responseTokenStats.title', "Response details");
	const markdown = new MarkdownString();
	markdown.appendMarkdown(`**${escapeMarkdownSyntaxTokens(title)}**\n\n`);

	const formatInputTokens = (count: number | string) => localize('chat.responseTokenStats.input', "Input tokens: {0}", count);
	const formatOutputTokens = (count: number | string) => localize('chat.responseTokenStats.output', "Output tokens: {0}", count);
	const formatCachedInputTokens = (count: number | string) => localize('chat.responseTokenStats.cachedInput', "Cached input tokens: {0}", count);
	const tokenDetailsAriaParts: string[] = [];
	const completion = formatChatRequestTimestamp(completedAt);
	let completed: string | undefined;
	if (completion) {
		completed = localize('chat.responseTokenStats.completed', "Completed: {0}", completion.fullText);
		markdown.appendMarkdown(`${escapeMarkdownSyntaxTokens(completed)}\n\n`);
	}

	if (fusionPassCredits?.rows.length) {
		markdown.supportThemeIcons = true;
		const escapeCell = (text: string) => escapeMarkdownSyntaxTokens(text).replace(/\|/g, '\\|');
		markdown.appendMarkdown(`| ${escapeCell(localize('chat.responseTokenStats.fusionStep', "Step"))} | ${escapeCell(localize('chat.responseTokenStats.fusionModel', "Model"))} | ${escapeCell(localize('chat.responseTokenStats.fusionCredits', "AI credits"))} |\n|:--|:--|--:|\n`);
		for (const row of fusionPassCredits.rows) {
			const logo = fusionPassCredits.showModelLogos === false ? undefined
				: row.isRouting ? Codicon.copilot : getModelProviderLogo(row.modelName, row.model || undefined, undefined);
			const icon = logo ? `$(${logo.id}) ` : '';
			const credits = formatCopilotCredits(row.credits);
			markdown.appendMarkdown(`| ${escapeCell(row.label)} | ${icon}${escapeCell(row.modelName)} | ${escapeCell(credits)} |\n`);
			tokenDetailsAriaParts.push(localize('chat.responseTokenStats.fusionRow', "{0}, {1}: {2}", row.label, row.modelName, formatCopilotCreditsLabel(row.credits)));
		}
		const total = localize('chat.responseTokenStats.fusionTotal', "AI credits: {0}", formatCopilotCredits(fusionPassCredits.total));
		markdown.appendMarkdown(`\n**${escapeMarkdownSyntaxTokens(total)}**\n\n`);
		tokenDetailsAriaParts.push(total);
	}

	for (const total of modelTotals ?? []) {
		const model = localize('chat.responseTokenStats.model', "Model: {0}", total.model);
		const input = formatInputTokens(formatTokenCount(total.inputTokens));
		markdown.appendMarkdown(`${escapeMarkdownSyntaxTokens(model)}\n\n`);
		markdown.appendMarkdown(`- ${escapeMarkdownSyntaxTokens(input)}\n`);

		const exactInput = formatInputTokens(total.inputTokens);
		tokenDetailsAriaParts.push(model, exactInput);
		if (total.cachedTokens > 0) {
			const cachedInput = formatCachedInputTokens(formatTokenCount(total.cachedTokens));
			const exactCachedInput = formatCachedInputTokens(total.cachedTokens);
			markdown.appendMarkdown(`- ${escapeMarkdownSyntaxTokens(cachedInput)}\n`);
			tokenDetailsAriaParts.push(exactCachedInput);
		}
		const output = formatOutputTokens(formatTokenCount(total.outputTokens));
		const exactOutput = formatOutputTokens(total.outputTokens);
		markdown.appendMarkdown(`- ${escapeMarkdownSyntaxTokens(output)}\n`);
		tokenDetailsAriaParts.push(exactOutput);
		markdown.appendMarkdown('\n');
	}

	const footerAriaLabel = [title, ...tokenDetailsAriaParts].join('. ');
	const markdownNotSupportedFallback = [title, completed, ...tokenDetailsAriaParts].filter(value => value !== undefined).join('. ');
	return { markdown, markdownNotSupportedFallback, footerAriaLabel };
}

/**
 * The response details a Copilot Fusion response's footer opens: one row per step and model, with the provider's
 * logo and the AI credits, then the total the rows add up to.
 */
export function renderFusionPassCreditsWidget(credits: IResponseFusionPassCredits): HTMLElement {
	const widget = $('.chat-fusion-credits');
	dom.append(widget, $('span.chat-fusion-credits-title', undefined, localize('chat.responseTokenStats.title', "Response details")));
	dom.append(widget, $('span.chat-fusion-credits-column', undefined, localize('chat.responseTokenStats.fusionCredits', "AI credits")));
	for (const row of credits.rows) {
		dom.append(widget, $('span.chat-fusion-credits-step', undefined, row.label));
		const model = dom.append(widget, $('span.chat-fusion-credits-model'));
		const logo = credits.showModelLogos === false ? undefined
			: row.isRouting ? Codicon.copilot : getModelProviderLogo(row.modelName, row.model || undefined, undefined);
		if (logo) {
			model.appendChild(createModelProviderLogo(logo));
		}
		dom.append(model, $('span.chat-fusion-credits-model-name', undefined, row.modelName));
		dom.append(widget, $('span.chat-fusion-credits-amount', undefined, formatCopilotCredits(row.credits)));
	}
	dom.append(widget, $('.chat-fusion-credits-divider', { 'aria-hidden': 'true' }));
	dom.append(widget, $('span.chat-fusion-credits-total-label', undefined, localize('chat.responseTokenStats.fusionTotalLabel', "Total")));
	dom.append(widget, $('span.chat-fusion-credits-total', undefined, formatCopilotCredits(credits.total)));
	return widget;
}

export function shouldCollapseCompletedResponsePart(part: IChatRendererContent): boolean {
	return (part.kind !== 'toolInvocation' && part.kind !== 'toolInvocationSerialized')
		|| (!isImageGenerationToolInvocation(part) && !toolInvocationHasMcpAppData(part) && !(isParentSubagentTool(part) && isActiveSubagentToolInvocation(part)));
}

export function getCompletedResponseCollapseEndIndex(content: ReadonlyArray<IChatRendererContent>, finalResponseStartIndex: number): number {
	const activeSubagentGroups = new Set<string>();
	for (const part of content) {
		if ((part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && isActiveSubagentToolInvocation(part)) {
			if (part.subAgentInvocationId && part.toolSpecificData?.kind === 'subagent' && part.toolSpecificData.hasStarted === false) {
				continue;
			}
			const groupId = getSubagentId(part);
			if (groupId) {
				activeSubagentGroups.add(groupId);
			}
		}
	}
	for (let index = 0; index < finalResponseStartIndex; index++) {
		const part = content[index];
		// Descendant tools share their root subagent's rendered card.
		const hasActiveSubagent = (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized')
			&& !part.subAgentInvocationId && activeSubagentGroups.has(part.toolCallId);
		if (hasActiveSubagent || !shouldCollapseCompletedResponsePart(part)) {
			return index;
		}
	}
	return finalResponseStartIndex;
}

/** Match the list's nearest-pixel measurement for image responses so refreshes do not shift them. */
function roundChatItemHeight(element: ChatTreeItem, height: number): number {
	const hasImageGeneration = isResponseVM(element) && element.response.value.some(part =>
		(part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && isImageGenerationToolInvocation(part));
	return hasImageGeneration ? Math.round(height) : Math.ceil(height);
}

/** How a freshly measured row height should be reconciled against the tree's known height. */
export type ChatItemHeightUpdateKind = 'none' | 'fire' | 'scheduleInitial' | 'deferReMeasure';

export interface IChatItemHeightUpdate {
	/** Value to store back into the element's `currentRenderedHeight`. */
	readonly nextRenderedHeight: number | undefined;
	/** Whether/how to notify the tree of the new height. */
	readonly kind: ChatItemHeightUpdateKind;
	/** The height to notify with (meaningful when `kind` is `fire` or `scheduleInitial`). */
	readonly height: number;
}

/**
 * Decide how a freshly measured, normalized row height should be reconciled against the height
 * the tree currently knows about (`currentRenderedHeight`).
 *
 * `isBeingRendered` is `true` when the measurement arrives *synchronously* during the tree's
 * `renderElement` call; in that case the tree must not be notified re-entrantly.
 *
 * See https://github.com/microsoft/vscode/issues/326952: when notification is suppressed,
 * `currentRenderedHeight` must remain unchanged so an identical deferred measurement is not
 * deduplicated before it reaches the tree.
 */
export function reconcileChatItemHeight(
	normalizedHeight: number,
	currentRenderedHeight: number | undefined,
	isBeingRendered: boolean,
	allocatedHeight: number | undefined,
): IChatItemHeightUpdate {
	if (normalizedHeight === currentRenderedHeight) {
		return { nextRenderedHeight: currentRenderedHeight, kind: 'none', height: normalizedHeight };
	}

	if (isBeingRendered) {
		// Suppress the re-entrant notification and DO NOT advance `currentRenderedHeight` (the tree
		// was never told). Schedule a deferred re-measure so the height reaches the tree once this
		// row is done rendering, instead of relying on a later async measurement that could be
		// deduped by the "unchanged" check above.
		return { nextRenderedHeight: currentRenderedHeight, kind: 'deferReMeasure', height: normalizedHeight };
	}

	if (typeof currentRenderedHeight === 'number') {
		return { nextRenderedHeight: normalizedHeight, kind: 'fire', height: normalizedHeight };
	}

	// First measurements that already fit are just initialization. Only schedule a first update
	// when the row would otherwise clip newly rendered content.
	if (!shouldScheduleInitialHeightChange(normalizedHeight, allocatedHeight)) {
		return { nextRenderedHeight: normalizedHeight, kind: 'none', height: normalizedHeight };
	}

	return { nextRenderedHeight: normalizedHeight, kind: 'scheduleInitial', height: normalizedHeight };
}

/**
 * Renders the response footer: completion timestamp, the model/credits stat, and
 * the response's working time when `workingTime` is given.
 * `tokenStatsAriaLabel` is folded into the container's accessible name so the
 * token breakdown offered on hover is also available to screen readers.
 */
export function renderChatResponseDetails(container: HTMLElement, details: string | undefined, completedAt: number | undefined, elapsedMs: number | undefined, verbose: boolean, tokenStatsAriaLabel?: string, workingTime?: string): HTMLElement | undefined {
	dom.clearNode(container);
	container.classList.remove('chat-response-flip-active', 'chat-response-flip-down', 'chat-response-flip-reset');

	const completion = verbose ? formatChatRequestTimestamp(completedAt) : undefined;
	const elapsed = completion ? formatChatResponseElapsedTime(elapsedMs) : undefined;
	const alternate = completion?.isRelative
		? formatChatResponseDetails(elapsed, completion.fullText)
		: elapsed;
	const hasDetails = !!formatChatResponseDetails(details, completion?.text) || !!workingTime;

	let completedAtElement: HTMLElement | undefined;
	if (completion) {
		const timing = dom.append(container, $('span.chat-response-timing'));
		completedAtElement = dom.append(timing, $('time.chat-response-completed-at', { datetime: completion.dateTime }, completion.text));
		if (alternate) {
			dom.append(timing, $('span.chat-response-alternate', undefined, alternate));
		}
		timing.classList.toggle('has-alternate', !!alternate);
	}
	if (completion && details) {
		dom.append(container, $('span.chat-response-details-separator', { 'aria-hidden': 'true' }, '\u2022'));
	}
	if (details) {
		dom.append(container, $('span.chat-response-model-details', undefined, details));
	}
	if (workingTime) {
		if (completion || details) {
			dom.append(container, $('span.chat-response-details-separator', { 'aria-hidden': 'true' }, '\u2022'));
		}
		dom.append(container, $('span.chat-response-working-time', undefined, workingTime));
	}

	const accessibleTiming = completion
		? localize('chatResponseCompletedAt', "Completed {0}", completion.fullText)
		: undefined;
	const accessibleElapsed = elapsed ?? workingTime
		? localize('chatResponseElapsed', "Elapsed time {0}", elapsed ?? workingTime)
		: undefined;
	container.ariaLabel = [accessibleTiming, accessibleElapsed, details, tokenStatsAriaLabel].filter(Boolean).join(', ');
	container.classList.toggle('hidden', !hasDetails);
	container.tabIndex = hasDetails ? 0 : -1;
	return completedAtElement;
}

export function renderChatRequestTimestamp(container: HTMLElement, timestamp: number | undefined): { readonly element: HTMLElement; readonly hoverText?: string } | undefined {
	const formatted = formatChatRequestTimestamp(timestamp);
	if (!formatted) {
		return undefined;
	}

	if (!formatted.isRelative) {
		const element = dom.append(container, $('time.chat-request-timestamp', {
			datetime: formatted.dateTime,
			'aria-label': localize('chatRequestSentAt', "Sent {0}", formatted.fullText),
			tabindex: 0,
		}, formatted.text));
		return { element, hoverText: formatted.fullText };
	}

	const element = dom.append(container, $('span.chat-request-timestamp', {
		'aria-label': localize('chatRequestSentAt', "Sent {0}", formatted.fullText),
		tabindex: 0,
	}));
	const timing = dom.append(element, $('span.chat-request-timing.has-alternate'));
	dom.append(timing, $('time.chat-request-relative', { datetime: formatted.dateTime }, formatted.text));
	dom.append(timing, $('time.chat-request-full-date', { datetime: formatted.dateTime }, formatted.fullText));
	return { element };
}

export function shouldRenderInitialProgressiveContentImmediately(isComplete: boolean, hasMarkdownParts: boolean, hasRenderData: boolean): boolean {
	return !isComplete && hasMarkdownParts && !hasRenderData;
}

export function shouldStartNewCollapsedThinkingGroup(displayMode: ThinkingDisplayMode, existingGroup: 'reasoning' | 'items', incomingGroup: 'reasoning' | 'items'): boolean {
	return displayMode === ThinkingDisplayMode.Collapsed && existingGroup !== incomingGroup;
}

export function shouldCreateGroupedThinkingPart(collapsedToolsMode: CollapsedToolsDisplayMode, separatedFromReasoning: boolean): boolean {
	return collapsedToolsMode === CollapsedToolsDisplayMode.Always || separatedFromReasoning;
}

function isTimedThinkingPart(part: IChatRendererContent | undefined): part is IChatThinkingPart {
	return part?.kind === 'thinking' && (part.reasoningStartedAt !== undefined || part.reasoningDurationMs !== undefined);
}

function isReasoningTimingBoundary(part: IChatRendererContent | undefined): boolean {
	return !!part && !isNestedSubagentContent(part)
		&& (part.kind === 'markdownContent' || part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized');
}

export function shouldShowFileChangesSummaryForSettings(isComplete: boolean, isLocalSession: boolean, showFileChanges: boolean): boolean {
	return isComplete && isLocalSession && showFileChanges;
}

export function shouldShowTurnPillsSummary(isComplete: boolean, isAgentHostSession: boolean): boolean {
	return isComplete && isAgentHostSession;
}

export function shouldPinToolInvocationToThinking(state: IChatToolInvocation.StateKind, hasConfirmationMessages: boolean, hasMcpAppData: boolean): boolean {
	return !hasMcpAppData
		&& state !== IChatToolInvocation.StateKind.WaitingForConfirmation
		&& state !== IChatToolInvocation.StateKind.WaitingForPostApproval
		&& state !== IChatToolInvocation.StateKind.WaitingForAuthentication
		&& !hasConfirmationMessages;
}

function toolInvocationHasMcpAppData(toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized): boolean {
	return toolInvocation.toolSpecificData?.kind === 'input' && !!toolInvocation.toolSpecificData.mcpAppData;
}

const forceVerboseLayoutTracing = false
	// || Boolean("TRUE") // causes a linter warning so that it cannot be pushed
	;

interface IPendingChatItemHeightUpdate extends IDisposable {
	readonly element: ChatTreeItem;
	remeasure: boolean;
	initialHeight?: number;
}

export interface IChatRendererDelegate {
	container: HTMLElement;
	/** Lazily provides an anchor that clips content overlays below floating UI such as the sticky header. */
	readonly getOverlayClippingContainer?: () => HTMLElement;
	getListLength(): number;
	/** The id of the last complete response that shows its toolbar, whose persistent actions keep that toolbar visible. */
	getLastCompleteResponseId?(): string | undefined;
	currentChatMode(): ChatModeKind;
	isStickyScrollEnabled(): boolean;
	isScrolledToBottom?(): boolean;
	refreshStickyScroll(): void;
	readonly stickyScrollTopPadding: number;
	getEditingValue?(): string | undefined;
	preserveScrollPosition?(target: HTMLElement): void;
	onDidFinishProgressCollapse?(): void;
	/** The widget whose list this renders, which shows the input requests, such as questions, of the chats it renders. */
	readonly getWidget?: () => IChatWidget | undefined;

	readonly onDidScroll?: Event<ScrollEvent>;
}

const mostRecentResponseClassName = 'chat-most-recent-response';
/** Marks the last complete response while its toolbar has a persistent action, which keeps the toolbar visible also when other rows follow it. */
const persistentFooterClassName = 'chat-persistent-footer';
const progressScrollTargetClassName = 'chat-progress-scroll-target';

/** Whether a response shows only system notifications that render their timing inline, which hide the response's toolbar. */
export function isInlineTimingNotificationResponse(element: IChatResponseViewModel): boolean {
	return element.response.value.length > 0 && element.response.value.every(part => part.kind === 'systemNotification' && part.renderInlineTiming);
}

/** Whether a response shows its toolbar: it is complete, and not only system notifications with inline timing. */
export function showsResponseToolbar(element: IChatResponseViewModel): boolean {
	return element.isComplete && !isInlineTimingNotificationResponse(element);
}

export function shouldHideChatUserIdentity(username: string, sessionResource: URI, isResponse: boolean, isSessionsWindow: boolean, isSystemInitiatedRequest: boolean): boolean {
	const sessionType = getChatSessionType(sessionResource);
	return username === COPILOT_USERNAME ||
		(isResponse && isCopilotAgentHostSessionType(sessionType)) ||
		isSessionsWindow ||
		isSystemInitiatedRequest;
}

function upvoteAnimationSettingToEnum(value: string | undefined): ClickAnimation | undefined {
	switch (value) {
		case 'confetti': return ClickAnimation.Confetti;
		case 'floatingThumbs': return ClickAnimation.FloatingIcons;
		case 'pulseWave': return ClickAnimation.PulseWave;
		case 'radiantLines': return ClickAnimation.RadiantLines;
		default: return undefined;
	}
}

export function isAnchorTarget(target: EventTarget | null): boolean {
	return dom.isHTMLElement(target) && !!target.closest('a');
}

type PersistentBackgroundToolInvocation = IChatToolInvocation | IChatToolInvocationSerialized;

interface IPersistentBackgroundToolCacheEntry {
	processedPartCount: number;
	lastProcessedPart: IChatProgressResponseContent | undefined;
	readonly toolInvocations: PersistentBackgroundToolInvocation[];
}

class PersistentBackgroundResponseActivity extends Disposable {
	private readonly cache: IPersistentBackgroundToolCacheEntry = {
		processedPartCount: 0,
		lastProcessedPart: undefined,
		toolInvocations: [],
	};
	private readonly toolObservers = this._register(new DisposableMap<IChatToolInvocation>());
	activity: IPersistentBackgroundActivity = { activeSubagentCount: 0, activeBackgroundTerminalCount: 0 };

	constructor(
		private readonly response: IChatResponseViewModel,
		private readonly onDidChange: (previous: IPersistentBackgroundActivity, current: IPersistentBackgroundActivity) => void,
	) {
		super();
		this.refresh(false);
		this._register(response.model.onDidChange(() => this.refresh(true)));
	}

	private refresh(notify: boolean): void {
		const parts = this.response.response.value;
		const retainedPrefix = this.cache.processedPartCount <= parts.length
			&& (this.cache.processedPartCount === 0 || this.cache.lastProcessedPart === parts[this.cache.processedPartCount - 1]);
		if (!retainedPrefix) {
			this.cache.processedPartCount = 0;
			this.cache.lastProcessedPart = undefined;
			this.cache.toolInvocations.length = 0;
			this.toolObservers.clearAndDisposeAll();
		}
		for (let index = this.cache.processedPartCount; index < parts.length; index++) {
			const part = parts[index];
			if (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') {
				this.cache.toolInvocations.push(part);
				if (part.kind === 'toolInvocation') {
					let initialized = false;
					this.toolObservers.set(part, autorun(reader => {
						part.state.read(reader);
						part.toolSpecificDataKind.read(reader);
						if (initialized) {
							this.refresh(true);
						}
						initialized = true;
					}));
				}
			}
		}
		this.cache.processedPartCount = parts.length;
		this.cache.lastProcessedPart = parts.at(-1);
		const previous = this.activity;
		const current = getPersistentBackgroundActivity(this.cache.toolInvocations);
		if (previous.activeSubagentCount === current.activeSubagentCount
			&& previous.activeBackgroundTerminalCount === current.activeBackgroundTerminalCount) {
			return;
		}
		this.activity = current;
		if (notify) {
			this.onDidChange(previous, current);
		}
	}
}

class PersistentBackgroundActivityTracker extends Disposable {
	private readonly responses = this._register(new DisposableMap<IChatResponseViewModel, PersistentBackgroundResponseActivity>());
	private activeSubagentCount = 0;
	private activeBackgroundTerminalCount = 0;

	constructor(
		private readonly viewModel: IChatViewModel,
		private readonly onDidChange: () => void,
	) {
		super();
		this.reconcileResponses();
		this._register(viewModel.model.onDidChange(event => {
			if (event.kind === 'addRequest'
				|| event.kind === 'addResponse'
				|| event.kind === 'removeRequest'
				|| event.kind === 'initialize'
				|| event.kind === 'setHidden') {
				this.reconcileResponses();
			}
		}));
		const backgroundShellCount = viewModel.model.backgroundShellCount;
		if (backgroundShellCount) {
			this._register(autorun(reader => {
				backgroundShellCount.read(reader);
				this.onDidChange();
			}));
		}
	}

	getActivity(response: IChatResponseViewModel): IPersistentBackgroundActivity {
		return this.ensureResponse(response).activity;
	}

	getInheritedActivity(response: IChatResponseViewModel): IPersistentBackgroundActivity {
		const current = this.ensureResponse(response).activity;
		return {
			activeSubagentCount: this.activeSubagentCount - current.activeSubagentCount,
			activeBackgroundTerminalCount: this.activeBackgroundTerminalCount - current.activeBackgroundTerminalCount,
		};
	}

	private reconcileResponses(): void {
		const currentResponses = new Set(this.viewModel.getItems().filter(isResponseVM));
		for (const [response, entry] of this.responses) {
			if (!currentResponses.has(response)) {
				this.updateTotals(entry.activity, { activeSubagentCount: 0, activeBackgroundTerminalCount: 0 });
				this.responses.deleteAndDispose(response);
			}
		}
		for (const response of currentResponses) {
			this.ensureResponse(response);
		}
	}

	private ensureResponse(response: IChatResponseViewModel): PersistentBackgroundResponseActivity {
		let entry = this.responses.get(response);
		if (!entry) {
			entry = new PersistentBackgroundResponseActivity(response, (previous, current) => this.updateTotals(previous, current));
			this.responses.set(response, entry);
			this.updateTotals({ activeSubagentCount: 0, activeBackgroundTerminalCount: 0 }, entry.activity);
		}
		return entry;
	}

	private updateTotals(previous: IPersistentBackgroundActivity, current: IPersistentBackgroundActivity): void {
		if (previous.activeSubagentCount === current.activeSubagentCount
			&& previous.activeBackgroundTerminalCount === current.activeBackgroundTerminalCount) {
			return;
		}
		this.activeSubagentCount += current.activeSubagentCount - previous.activeSubagentCount;
		this.activeBackgroundTerminalCount += current.activeBackgroundTerminalCount - previous.activeBackgroundTerminalCount;
		this.onDidChange();
	}
}

class ChatWorkingProgressAnchor implements IChatContentPart {
	readonly domNode = dom.$('.chat-working-progress-anchor');

	constructor(private _part: ChatWorkingProgressContentPart | undefined, private readonly onDispose: () => void) { }

	get part(): ChatWorkingProgressContentPart | undefined {
		return this._part;
	}

	hasSameContent(other: IChatRendererContent, followingContent: IChatRendererContent[], element: ChatTreeItem): boolean {
		return this._part?.hasSameContent(other, followingContent, element) ?? false;
	}

	dispose(): void {
		this._part = undefined;
		this.onDispose();
	}
}

export class ChatListItemRenderer extends Disposable implements ITreeRenderer<ChatTreeItem, FuzzyScore, IChatListItemTemplate> {
	static readonly ID = 'item';

	private readonly codeBlocksByResponseId = new Map<string, IChatCodeBlockInfo[]>();
	private readonly codeBlocksByEditorUri = new ResourceMap<IChatCodeBlockInfo>();
	/** Re-applies a rendered part's code block registrations, which `disposeElement` drops when the row is virtualized. */
	private readonly codeBlockRegistrationsByPart = new WeakMap<IChatContentPart, () => void>();

	private readonly fileTreesByResponseId = new Map<string, IChatFileTreeInfo[]>();
	private readonly focusedFileTreesByResponseId = new Map<string, number>();

	private readonly templateDataByRequestId = new Map<string, IChatListItemTemplate>();
	private readonly responseTemplateDataByRequestId = new Map<string, IChatListItemTemplate>();
	private readonly stickyScrollTemplateDataByRequestId = new Map<string, IChatListItemTemplate>();
	private readonly hoveredRequestBubbleByRequestId = new Map<string, HTMLElement>();
	private readonly stickyScrollSourceWidthRatioByRequestId = new Map<string, number>();
	private readonly appliedStickyScrollWidthRatioByBubble = new WeakMap<HTMLElement, number>();
	private readonly stickyScrollSourceRangesByRequestId = new Map<string, IStickyScrollNodeSourceRange | null>();
	private readonly stickyScrollRequestContentById = new Map<string, {
		contentKey: string;
		content: string | undefined;
		variables: IChatRequestViewModel['variables'];
		isEditing: boolean;
		hasContent: boolean;
	}>();
	private readonly pendingStickyScrollSourceRangePass = this._register(new MutableDisposable<IDisposable>());
	private runningStickyScrollSourceRangePass = false;
	private forceStickyScrollRefreshAfterPass = false;
	private readonly pendingStickyScrollStateRefresh = this._register(new MutableDisposable<IDisposable>());
	private readonly templateDataByRow = new WeakMap<HTMLElement, IChatListItemTemplate>();
	private readonly pendingProgressContent = this._register(new DisposableMap<IChatListItemTemplate, IPendingProgressContent>());
	private readonly pendingWorkingProgressUpdates = new WeakMap<IChatListItemTemplate, { element: IChatResponseViewModel }>();
	private readonly thinkingPartOwners = new WeakMap<IChatContentPart, ChatThinkingContentPart>();
	/** Active thinking in the prefix already visited by each synchronous render pass. */
	private readonly thinkingRenderPasses = new WeakMap<readonly IChatContentPart[], { endIndex: number; active: ChatThinkingContentPart[] }>();
	/** The rendered nodes of each template marked as the response's own for its Copilot Fusion pass rows. */
	private readonly fusionPassResponseNodes = new WeakMap<IChatListItemTemplate, ReadonlySet<HTMLElement>>();
	/** Subagent markdown items by the no-content shim that stands in for them, so a re-render can retire the previous revision. */
	private readonly subagentEditItems = new WeakMap<IChatContentPart, { subagentPart: ChatSubagentContentPart; partId: string }>();
	private readonly subagentDisclosureObservers = new WeakMap<ChatSubagentContentPart, DisposableMap<string>>();
	private readonly toolConfirmationObservation = this._register(new MutableDisposable());
	private readonly stickyProgressObservation = this._register(new MutableDisposable<DisposableStore>());
	private readonly stickyProgressPart = this._register(new MutableDisposable<ChatWorkingProgressContentPart>());
	private readonly pendingStickyProgressUpdate = this._register(new MutableDisposable());
	private stickyProgressContainer: HTMLElement | undefined;
	private stickyProgressResponse: IChatResponseViewModel | undefined;
	private stickyProgressAnchor: ChatWorkingProgressAnchor | undefined;
	private isWorkingProgressOutsideViewport: ((response: IChatResponseViewModel, anchor: HTMLElement | undefined) => boolean) | undefined;
	private workingProgressScrollAlignment = 0;

	/** Track pending question carousels by session resource for auto-skip on chat submission */
	private readonly pendingQuestionCarousels = new ResourceMap<Set<ChatQuestionCarouselPart>>();
	private readonly _notifiedQuestionCarousels = new Set<string>();
	private readonly workingProgressConfirmationEndListeners = new WeakSet<IChatToolInvocation>();
	private _onDidChangeInputRequestWidgets: Event<void> | undefined;
	/**
	 * The watch of each question and plan review this docked in a widget's input, which the docked form owns: it lives as long
	 * as the input holds the form, also where this renderer goes first, such as a list without a widget of its own.
	 */
	private readonly dockedInputRequestWatches = new WeakMap<IChatContentPart, { isStale(): boolean }>();

	private readonly chatContentMarkdownRenderer: IMarkdownRenderer;
	private readonly markdownDecorationsRenderer: ChatMarkdownDecorationsRenderer;
	protected readonly _onDidClickFollowup = this._register(new Emitter<IChatFollowup>());
	readonly onDidClickFollowup: Event<IChatFollowup> = this._onDidClickFollowup.event;

	private readonly _onDidClickRerunWithAgentOrCommandDetection = this._register(new Emitter<{ readonly sessionResource: URI; readonly requestId: string }>());
	readonly onDidClickRerunWithAgentOrCommandDetection = this._onDidClickRerunWithAgentOrCommandDetection.event;


	private readonly _onDidClickRequest = this._register(new Emitter<IChatListItemTemplate>());
	readonly onDidClickRequest: Event<IChatListItemTemplate> = this._onDidClickRequest.event;
	private readonly scheduledRequestActionRunner = this._register(new ActionRunner());

	private readonly _onDidRerender = this._register(new Emitter<IChatListItemTemplate>());
	readonly onDidRerender: Event<IChatListItemTemplate> = this._onDidRerender.event;

	private readonly _onDidDispose = this._register(new Emitter<IChatListItemTemplate>());
	readonly onDidDispose: Event<IChatListItemTemplate> = this._onDidDispose.event;

	private readonly _onDidFocusOutside = this._register(new Emitter<void>());
	readonly onDidFocusOutside: Event<void> = this._onDidFocusOutside.event;

	protected readonly _onDidChangeItemHeight = this._register(new Emitter<IItemHeightChangeParams>());
	readonly onDidChangeItemHeight: Event<IItemHeightChangeParams> = this._onDidChangeItemHeight.event;

	private readonly _onDidUpdateViewModel = this._register(new Emitter<void>());

	/** Shared by the attachment pills of requests, so that moving between them shows the next preview right away. */
	private readonly _requestAttachmentHoverDelegate = this._register(createInstantHoverDelegate());

	private readonly _editorPool: EditorPool;
	private readonly _toolEditorPool: EditorPool;
	private readonly _diffEditorPool: DiffEditorPool;
	private readonly _treePool: TreePool;
	private readonly _contentReferencesListPool: CollapsibleListPool;
	private readonly _changesSummaryFileListPool: ChangesSummaryFileListPool;

	private _currentLayoutWidth = observableValue(this, 0);
	private _isVisible = true;
	private _elementBeingRendered: ChatTreeItem | undefined;
	private _onDidChangeVisibility = this._register(new Emitter<boolean>());

	private readonly _inlineTextModels: InlineTextModelCollection;
	private readonly _sessionLinkDetector: ChatInputSessionLinkDetector;
	private readonly _thinkingTitles: ChatThinkingTitleController;
	private readonly layoutTrace: ChatLayoutTrace;
	private readonly pendingHeightUpdates = this._register(new DisposableMap<IChatListItemTemplate, IPendingChatItemHeightUpdate>());

	/** Whether we have already logged the incremental-rendering telemetry event for this renderer instance. */
	private _incrementalRenderingTelemetryLogged = false;

	/**
	 * Prevents re-announcement of already rendered chat progress
	 * by screen readers
	 */
	private readonly _announcedToolProgressKeys = new Set<string>();
	private readonly persistentBackgroundActivityTracker = this._register(new MutableDisposable<PersistentBackgroundActivityTracker>());

	constructor(
		editorOptions: ChatEditorOptions,
		private rendererOptions: IChatListItemRendererOptions,
		private readonly delegate: IChatRendererDelegate,
		overflowWidgetsDomNode: HTMLElement | undefined,
		private viewModel: IChatViewModel | undefined,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@IProductService productService: IProductService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IThemeService private readonly themeService: IThemeService,
		@ICommandService private readonly commandService: ICommandService,
		@IHoverService private readonly hoverService: IHoverService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@IChatService private readonly chatService: IChatService,
		@IAccessibilitySignalService private readonly accessibilitySignalService: IAccessibilitySignalService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this._sessionLinkDetector = new ChatInputSessionLinkDetector(productService.urlProtocol, logService);
		this._register(this.scheduledRequestActionRunner.onDidRun(event => {
			if (event.error) {
				this.notificationService.error(event.error);
			}
		}));
		this.layoutTrace = this._register(new ChatLayoutTrace(() => performance.now(), logService));
		this.persistentBackgroundActivityTracker.value = viewModel ? new PersistentBackgroundActivityTracker(viewModel, () => this.updateWorkingProgressForBackgroundActivity()) : undefined;

		this.chatContentMarkdownRenderer = this.instantiationService.createInstance(ChatContentMarkdownRenderer);
		this.markdownDecorationsRenderer = this._register(this.instantiationService.createInstance(ChatMarkdownDecorationsRenderer));
		this._editorPool = this._register(this.instantiationService.createInstance(EditorPool, editorOptions, delegate, overflowWidgetsDomNode, true));
		this._toolEditorPool = this._register(this.instantiationService.createInstance(EditorPool, editorOptions, delegate, overflowWidgetsDomNode, true));
		this._diffEditorPool = this._register(this.instantiationService.createInstance(DiffEditorPool, editorOptions, delegate, overflowWidgetsDomNode, true));
		this._treePool = this._register(this.instantiationService.createInstance(TreePool, this._onDidChangeVisibility.event));
		this._contentReferencesListPool = this._register(this.instantiationService.createInstance(CollapsibleListPool, this._onDidChangeVisibility.event, undefined, undefined));
		this._changesSummaryFileListPool = this._register(this.instantiationService.createInstance(ChangesSummaryFileListPool, undefined));

		this._inlineTextModels = this._register(this.instantiationService.createInstance(InlineTextModelCollection));
		this._thinkingTitles = this._register(this.instantiationService.createInstance(ChatThinkingTitleController, delegate.container, () => delegate.stickyScrollTopPadding, undefined));
		this._register(this.instantiationService.createInstance(ChatCodeBlockContentProvider));
		// Auto-skip pending question carousels when user submits a new chat message
		this._register(this.chatService.onDidSubmitRequest(e => {
			const carousels = this.pendingQuestionCarousels.get(e.chatSessionResource);
			if (carousels) {
				for (const carousel of carousels) {
					carousel.skip();
				}
				carousels.clear();
			}
		}));

		// Auto-skip all pending question carousels when auto-reply is enabled mid-session
		this._register(this.configService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.AutoReply) && this.configService.getValue<boolean>(ChatConfiguration.AutoReply)) {
				for (const [, carousels] of this.pendingQuestionCarousels) {
					for (const carousel of carousels) {
						carousel.skip();
					}
					carousels.clear();
				}
			}
		}));
		this.observeToolConfirmations();
	}

	private _pendingDragController: ChatPendingDragController | undefined;

	set pendingDragController(controller: ChatPendingDragController) {
		this._pendingDragController = controller;
	}

	/** Who responses are presented as coming from, when not the responding agent. */
	get responseIdentity(): IChatResponseIdentity | undefined {
		return this.rendererOptions.responseIdentity;
	}

	public updateOptions(options: IChatListItemRendererOptions): void {
		const wasReadOnly = this.rendererOptions.readOnly;
		const renderedInputRequests = this.rendererOptions.renderInputRequests;
		this.rendererOptions = { ...this.rendererOptions, ...options };
		if (wasReadOnly !== this.rendererOptions.readOnly || renderedInputRequests !== this.rendererOptions.renderInputRequests) {
			this.observeToolConfirmations();
		}
		this.updateStickyProgressContent();
	}

	/** Whether the list shows a session chat, which behaves as in the Agents window, in whatever window shows it. */
	private get isSessionsChat(): boolean {
		return this.environmentService.isSessionsWindow || !!this.rendererOptions.isSessionsChat;
	}

	get templateId(): string {
		return ChatListItemRenderer.ID;
	}

	editorsInUse(): Iterable<CodeBlockPart> {
		return Iterable.concat(this._editorPool.inUse(), this._toolEditorPool.inUse());
	}



	private traceLayout(method: ChatLayoutTraceMethod, message: () => string, index?: number) {
		if (forceVerboseLayoutTracing) {
			this.logService.info(`ChatListItemRenderer#${method}: ${message()}`);
		} else {
			this.layoutTrace.trace(method, message, index);
		}
	}

	private fireItemHeightChange(template: IChatListItemTemplate, measuredHeight?: number): boolean {
		if (this._store.isDisposed || !template.currentElement || !template.rowContainer.isConnected) {
			return false;
		}

		if (dom.findParentWithClass(template.rowContainer, 'monaco-tree-sticky-row')) {
			return false;
		}

		const pending = this.pendingHeightUpdates.get(template);
		if (template.currentElement === this._elementBeingRendered && pending?.element === template.currentElement && pending.remeasure) {
			return false;
		}

		if (isRequestVM(template.currentElement)) {
			this.scheduleStickyScrollSourceRangePass(true);
		}

		const height = measuredHeight ?? template.rowContainer.getBoundingClientRect().height;
		if (height === 0 || !height) {
			return false;
		}

		template.lastMeasuredHeight = height;
		const element = template.currentElement;
		const normalizedHeight = roundChatItemHeight(element, height);
		this.updateWorkingProgressRounding(template, height);
		const update = reconcileChatItemHeight(
			normalizedHeight,
			element.currentRenderedHeight,
			element === this._elementBeingRendered,
			template.allocatedHeight,
		);
		element.currentRenderedHeight = update.nextRenderedHeight;

		if (update.kind === 'fire') {
			this.pendingHeightUpdates.deleteAndDispose(template);
			this._onDidChangeItemHeight.fire({ element, height: update.height });
			return true;
		} else if (update.kind === 'scheduleInitial') {
			this.scheduleItemHeightChange(template, element, update.height);
		} else if (update.kind === 'deferReMeasure') {
			this.scheduleItemHeightChange(template, element);
		}
		return false;
	}

	private scheduleItemHeightChange(template: IChatListItemTemplate, element: ChatTreeItem, initialHeight?: number): void {
		let pending = this.pendingHeightUpdates.get(template);
		if (!pending || pending.element !== element) {
			const store = new DisposableStore();
			pending = { element, remeasure: false, dispose: () => store.dispose() };
			this.pendingHeightUpdates.set(template, pending);
			const update = pending;
			store.add(dom.scheduleAtNextAnimationFrame(dom.getWindow(template.rowContainer), () => {
				this.pendingHeightUpdates.deleteAndDispose(template);
				if (template.currentElement !== element || !template.rowContainer.isConnected) {
					return;
				}
				const notified = update.remeasure && this.fireItemHeightChange(template);
				if (!notified && update.initialHeight !== undefined && element.currentRenderedHeight === update.initialHeight && element !== this._elementBeingRendered) {
					this._onDidChangeItemHeight.fire({ element, height: update.initialHeight });
				}
			}));
		}
		if (initialHeight === undefined) {
			pending.remeasure = true;
		} else {
			pending.initialHeight = initialHeight;
		}
	}

	private updateWorkingProgressRounding(template: IChatListItemTemplate, measuredHeight: number): void {
		if (!template.renderedPersistentProgress || !template.currentElement || !isResponseVM(template.currentElement) || !template.rowContainer.isConnected) {
			return;
		}
		const progress = this.getWorkingProgressContentPart(template);
		if (!progress) {
			return;
		}
		const rounding = `${roundChatItemHeight(template.currentElement, measuredHeight) - measuredHeight}px`;
		if (progress.domNode.style.getPropertyValue('--chat-response-height-rounding') !== rounding) {
			progress.domNode.style.setProperty('--chat-response-height-rounding', rounding);
		}
		this.updateWorkingProgressScrollAlignment(progress);
	}

	/**
	 * Tells working progress how far the list moved its rows to put them on whole device pixels. Progress
	 * that holds its place at the bottom of the list moves back by as much, so that it stays where it is.
	 */
	setWorkingProgressScrollAlignment(alignment: number): void {
		if (alignment === this.workingProgressScrollAlignment) {
			return;
		}
		this.workingProgressScrollAlignment = alignment;
		for (const template of this.templateDataByRequestId.values()) {
			const progress = this.getWorkingProgressContentPart(template);
			if (progress) {
				this.updateWorkingProgressScrollAlignment(progress);
			}
		}
	}

	private updateWorkingProgressScrollAlignment(progress: ChatWorkingProgressContentPart): void {
		const alignment = this.workingProgressScrollAlignment ? `${this.workingProgressScrollAlignment}px` : '';
		if (progress.domNode.style.getPropertyValue('--chat-list-scroll-alignment') !== alignment) {
			progress.domNode.style.setProperty('--chat-list-scroll-alignment', alignment);
		}
	}

	/**
	 * Compute a rate to render at in words/s.
	 */
	private getProgressiveRenderRate(element: IChatResponseViewModel): number {
		const enum Rate {
			Min = 40,
			Max = 2000,
		}

		const minAfterComplete = 80;

		const rate = element.contentUpdateTimings?.impliedWordLoadRate;
		if (element.isComplete) {
			if (typeof rate === 'number') {
				return clamp(rate, minAfterComplete, Rate.Max);
			} else {
				return minAfterComplete;
			}
		}

		if (typeof rate === 'number') {
			return clamp(rate, Rate.Min, Rate.Max);
		}

		return 8;
	}

	getCodeBlockInfosForResponse(response: IChatResponseViewModel): IChatCodeBlockInfo[] {
		const codeBlocks = this.codeBlocksByResponseId.get(response.id);
		return codeBlocks ?? [];
	}

	getStickyScrollSourceRange(element: ChatTreeItem, defaultRange: IStickyScrollNodeSourceRange): IStickyScrollNodeSourceRange | undefined {
		if (!isRequestVM(element)
			|| element.isSystemInitiated
			|| !!element.confirmation
			|| !this.requestHasStickyScrollContent(element)) {
			return undefined;
		}

		const sourceRange = this.stickyScrollSourceRangesByRequestId.get(element.id);
		if (sourceRange) {
			return sourceRange;
		}
		return this.stickyScrollSourceRangesByRequestId.has(element.id) ? undefined : { ...defaultRange, estimated: true };
	}

	refreshStickyScrollSourceRanges(invalidateRejected = false): void {
		if (this.measureStickyScrollSourceRanges(invalidateRejected)) {
			this.scheduleStickyScrollStateRefresh();
		}
	}

	/**
	 * Measures all rendered request rows and returns whether any source range changed.
	 */
	private measureStickyScrollSourceRanges(invalidateRejected = false): boolean {
		if (!this.delegate.isStickyScrollEnabled()) {
			this.stickyScrollSourceRangesByRequestId.clear();
			this.stickyScrollSourceWidthRatioByRequestId.clear();
			return false;
		}

		if (invalidateRejected) {
			for (const [requestId, sourceRange] of this.stickyScrollSourceRangesByRequestId) {
				if (sourceRange === null) {
					this.stickyScrollSourceRangesByRequestId.delete(requestId);
				}
			}
		}

		let changed = false;
		for (const templateData of this.templateDataByRequestId.values()) {
			if (isRequestVM(templateData.currentElement)) {
				changed = this.updateStickyScrollSourceRange(templateData.currentElement, templateData) || changed;
			}
		}
		for (const templateData of this.stickyScrollTemplateDataByRequestId.values()) {
			if (isRequestVM(templateData.currentElement)) {
				changed = this.updateStickyScrollSourceRange(templateData.currentElement, templateData) || changed;
			}
		}
		return changed;
	}

	updateViewModel(viewModel: IChatViewModel | undefined): void {
		this.toolConfirmationObservation.clear();
		this.stickyProgressObservation.clear();
		this.clearStickyProgress();
		this.viewModel = viewModel;
		this.persistentBackgroundActivityTracker.value = viewModel ? new PersistentBackgroundActivityTracker(viewModel, () => this.updateWorkingProgressForBackgroundActivity()) : undefined;
		this._announcedToolProgressKeys.clear();
		this._notifiedQuestionCarousels.clear();
		this.codeBlocksByEditorUri.clear();
		this.codeBlocksByResponseId.clear();
		this.fileTreesByResponseId.clear();
		this.focusedFileTreesByResponseId.clear();
		this.responseTemplateDataByRequestId.clear();
		this.templateDataByRequestId.clear();
		this.stickyScrollTemplateDataByRequestId.clear();
		this.hoveredRequestBubbleByRequestId.clear();
		this.stickyScrollSourceWidthRatioByRequestId.clear();
		this.stickyScrollSourceRangesByRequestId.clear();
		this.stickyScrollRequestContentById.clear();

		// Fire the viewModel update first so template listeners can dispose
		// their rendered content parts and release pool items back. Only then
		// clear the pools so all released items are caught.
		this._onDidUpdateViewModel.fire();
		this._editorPool.clear();
		this._toolEditorPool.clear();
		this._diffEditorPool.clear();
		this._treePool.clear();
		this._contentReferencesListPool.clear();
		this._changesSummaryFileListPool.clear();
		this.observeToolConfirmations();
		this.observeStickyProgress();
	}

	setWorkingProgressContainer(container: HTMLElement, isOutsideViewport: (response: IChatResponseViewModel, anchor: HTMLElement | undefined) => boolean): void {
		this.stickyProgressContainer = container;
		this.isWorkingProgressOutsideViewport = isOutsideViewport;
		this.observeStickyProgress();
	}

	private clearStickyProgress(): void {
		this.pendingStickyProgressUpdate.clear();
		const anchor = this.stickyProgressAnchor?.domNode;
		const part = this.stickyProgressPart.value;
		if (anchor?.isConnected && part && anchor.contains(part.domNode)) {
			// Keep the inline footprint until the response renderer replaces its footer.
			anchor.style.height = `${anchor.getBoundingClientRect().height}px`;
		}
		part?.domNode.remove();
		this.stickyProgressPart.clear();
		this.stickyProgressResponse = undefined;
		this.stickyProgressAnchor?.dispose();
		this.stickyProgressAnchor = undefined;
		this.stickyProgressContainer?.classList.add('hidden');
	}

	private observeStickyProgress(): void {
		this.stickyProgressObservation.clear();
		const viewModel = this.viewModel;
		if (!viewModel || !this.stickyProgressContainer) {
			return;
		}
		const store = new DisposableStore();
		this.stickyProgressObservation.value = store;
		store.add(toDisposable(() => this.clearStickyProgress()));
		store.add(Event.once(viewModel.onDidDisposeModel)(() => store.dispose()));
		const changed = observableSignalFromEvent(this, Event.any(viewModel.onDidChange, this.configService.onDidChangeConfiguration));
		const coalescedChange = observableSignal(this);
		let hasPendingChange = false;
		store.add(autorunHandleChanges({
			changeTracker: {
				createChangeSummary: () => undefined,
				// A response can change many times in one task, and each update reads all of its parts.
				handleChange: context => {
					if (context.didChange(coalescedChange) || this.getStickyProgressResponse() !== this.stickyProgressResponse) {
						return true;
					}
					if (!hasPendingChange) {
						hasPendingChange = true;
						queueMicrotask(() => {
							hasPendingChange = false;
							if (!store.isDisposed) {
								coalescedChange.trigger(undefined);
							}
						});
					}
					return false;
				},
			},
		}, reader => {
			coalescedChange.read(reader);
			changed.read(reader);
			const response = viewModel.getItems().findLast(isResponseVM);
			response?.model.isIncomplete.read(reader);
			viewModel.model.backgroundShellCount?.read(reader);
			for (const part of response?.response.value ?? []) {
				if (part.kind === 'toolInvocation' || part.kind === 'elicitation2') {
					part.state.read(reader);
				}
			}
			this.updateStickyProgressContent();
		}));
	}

	private isStickyProgressEnabled(): boolean {
		return !!this.stickyProgressContainer && this.isPersistentProgressEnabled()
			&& this.configService.getValue<boolean>(ChatConfiguration.ProgressBorder) !== true;
	}

	/** The response whose working progress stays visible while scrolling: the latest one, while it is in progress. */
	private getStickyProgressResponse(): IChatResponseViewModel | undefined {
		const response = this.viewModel?.getItems().findLast(isResponseVM);
		return response && !response.isComplete && !response.isCanceled && this.isStickyProgressEnabled() ? response : undefined;
	}

	private updateStickyProgressContent(): void {
		const container = this.stickyProgressContainer;
		const response = this.getStickyProgressResponse();
		if (this._store.isDisposed || !container || !response) {
			this.clearStickyProgress();
			return;
		}
		const progress = this.getPersistentWorkingProgress(response, annotateSpecialMarkdownContent(response.response.value));
		const responseChanged = this.stickyProgressResponse !== response;
		if (responseChanged) {
			this.clearStickyProgress();
			this.stickyProgressPart.value = this.instantiationService.createInstance(ChatWorkingProgressContentPart, progress, this.chatContentMarkdownRenderer, {
				element: response,
				elementIndex: this.viewModel?.getItems().indexOf(response) ?? 0,
				container,
				content: [progress],
				contentIndex: 0,
				suppressProgressShimmer: true,
				editorPool: this._editorPool,
				diffEditorPool: this._diffEditorPool,
				currentWidth: this._currentLayoutWidth,
				onDidChangeVisibility: this._onDidChangeVisibility.event,
				progressMessageAction: this.rendererOptions.progressMessageAction,
				backgroundActivityPillSections: this.rendererOptions.backgroundActivityPillSections,
				inlineTextModels: this._inlineTextModels,
				codeBlockStartIndex: 0,
				treeStartIndex: 0,
			});
			this.stickyProgressResponse = response;
			container.classList.remove('hidden');
		}
		const contentChanged = this.stickyProgressPart.value?.updateWorkingContent(progress.content, progress.isActive, progress.announce, progress.progressStep, progress.showDelayedProgressMessage, progress.imageGeneration, progress.backgroundActivity);
		// Rendering, scrolling and layout handle movement when the status itself is unchanged.
		if (responseChanged || contentChanged) {
			this.updateStickyProgress();
		}
	}

	/**
	 * Places the working progress once before the next paint. Rendering and scrolling can happen
	 * many times per frame while a response streams, and each placement reads layout.
	 */
	scheduleStickyProgressUpdate(): void {
		const container = this.stickyProgressContainer;
		if (this.pendingStickyProgressUpdate.value || !container || !this.stickyProgressPart.value) {
			return;
		}
		this.pendingStickyProgressUpdate.value = dom.runAtThisOrScheduleAtNextAnimationFrame(dom.getWindow(container), () => {
			this.pendingStickyProgressUpdate.clear();
			this.updateStickyProgress();
		});
	}

	updateStickyProgress(): void {
		this.pendingStickyProgressUpdate.clear();
		const container = this.stickyProgressContainer;
		const response = this.stickyProgressResponse;
		const part = this.stickyProgressPart.value;
		if (!container || !response || !part) {
			return;
		}
		const anchor = this.stickyProgressAnchor?.domNode;
		const inlineAnchor = anchor?.isConnected ? anchor : undefined;
		const sticky = this.isWorkingProgressOutsideViewport?.(response, inlineAnchor);
		if (sticky) {
			this.moveWorkingProgress(container);
		} else if (inlineAnchor && this._isVisible) {
			this.moveWorkingProgress(inlineAnchor);
			inlineAnchor.style.height = '';
		} else if (!this._isVisible) {
			this.moveWorkingProgress(undefined);
		}
	}

	private moveWorkingProgress(parent: HTMLElement | undefined): void {
		const part = this.stickyProgressPart.value;
		if (!part || part.domNode.parentElement === parent) {
			return;
		}
		const activeElement = dom.getActiveElement();
		const focusedElement = dom.isHTMLElement(activeElement) && part.domNode.contains(activeElement) ? activeElement : undefined;
		const anchor = this.stickyProgressAnchor?.domNode;
		if (anchor?.isConnected && anchor.contains(part.domNode)) {
			anchor.style.height = `${anchor.getBoundingClientRect().height}px`;
		}
		if (parent) {
			parent.appendChild(part.domNode);
		} else {
			part.domNode.remove();
		}
		if (focusedElement?.isConnected && dom.getActiveElement() !== focusedElement) {
			focusedElement.focus({ preventScroll: true });
		}
	}

	/** Discovers approvals even when their owning response is outside the virtualized transcript. */
	private observeToolConfirmations(): void {
		this.toolConfirmationObservation.clear();
		const viewModel = this.viewModel;
		if (!viewModel || this.rendererOptions.readOnly || this.rendererOptions.renderInputRequests === false) {
			return;
		}

		const store = new DisposableStore();
		this.toolConfirmationObservation.value = store;
		store.add(Event.once(viewModel.onDidDisposeModel)(() => store.dispose()));
		const responses = observableFromEvent(this, viewModel.onDidChange, () => viewModel.getItems().filter(isResponseVM));
		const editing = observableFromEvent(this, viewModel.onDidChangeEditing, () => !!viewModel.editing);
		const enabled = observableFromEvent(this, this.configService.onDidChangeConfiguration, () => this.configService.getValue<boolean>(ChatConfiguration.ToolConfirmationCarousel));
		// Only the renderer of the widget that docks the chat's input requests registers its tool approvals there, and removes them
		const widget = observableFromEvent(this, this.onDidChangeInputRequestWidgets(), () => this.getDockingWidget(viewModel.sessionResource));

		store.add(autorunPerKeyedItem(responses, response => response.id, (_id, response$, responseStore) => {
			const response = response$.get();
			const changed = observableSignalFromEvent(this, response.model.onDidChange);
			const pendingTools = derived(reader => {
				changed.read(reader);
				if (!enabled.read(reader) || editing.read(reader) || !response.model.isPendingConfirmation.read(reader)) {
					return [];
				}
				return response.response.value.filter((part): part is IChatToolInvocation =>
					part.kind === 'toolInvocation' && !isParentSubagentTool(part) && isCarouselToolConfirmation(part, part.state.read(reader)));
			});
			responseStore.add(autorunPerKeyedItem(pendingTools, tool => tool.toolCallId, (_toolCallId, tool$, toolStore) => {
				toolStore.add(autorun(reader => {
					const targetWidget = widget.read(reader);
					const tool = tool$.read(reader);
					if (targetWidget) {
						reader.store.add(this.addModelToolConfirmation(response, tool, targetWidget));
					}
				}));
			}));
		}));
	}

	private addModelToolConfirmation(response: IChatResponseViewModel, tool: IChatToolInvocation, widget: IChatWidget): IDisposable {
		const parent = response.response.value.find(part =>
			(part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && part.toolCallId === tool.subAgentInvocationId);
		const subagentData = (parent?.kind === 'toolInvocation' || parent?.kind === 'toolInvocationSerialized') && parent.toolSpecificData?.kind === 'subagent'
			? parent.toolSpecificData
			: undefined;
		const subagentTitle = tool.subAgentInvocationId ? subagentData?.description ?? localize('confirmationSubagent', "Subagent") : undefined;
		// The subagent as the list renders it now, where it does
		const getSubagentPart = (subAgentInvocationId: string) => subAgentInvocationId ? this.getSubagentPart(this.getTemplateDataForRequestId(response.id)?.renderedParts, subAgentInvocationId) : undefined;
		const revealSubagent = (subAgentInvocationId: string) => {
			const chatResource = getSubagentPart(subAgentInvocationId)?.getChatResource() ?? subagentData?.chatResource;
			if (this.isSessionsChat && chatResource) {
				void this.commandService.executeCommand(CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, { chatResource });
			} else {
				// The response, which renders its row where the list does not, then the subagent in it
				widget.reveal(response);
				getSubagentPart(subAgentInvocationId)?.domNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
			}
		};
		const revealSubagentLabel = this.isSessionsChat && subagentTitle
			? localize('openSubagentChat', "Open {0} Chat", subagentTitle)
			: undefined;
		const context: IChatContentPartRenderContext = {
			element: response,
			focusInput: () => this.getFocusWidget(response.sessionResource)?.focusInput(),
			elementIndex: this.viewModel?.getItems().indexOf(response) ?? 0,
			container: this.delegate.container,
			content: [tool],
			contentIndex: 0,
			editorPool: this._editorPool,
			diffEditorPool: this._diffEditorPool,
			currentWidth: this._currentLayoutWidth,
			onDidChangeVisibility: this._onDidChangeVisibility.event,
			inlineTextModels: this._inlineTextModels,
			codeBlockStartIndex: 0,
			treeStartIndex: 0,
		};
		const factory = this.createCarouselToolPartFactory(context, context.codeBlockStartIndex);
		const inputPart = widget.inputPart;
		inputPart.addToolToConfirmationCarousel(tool, factory, tool.subAgentInvocationId, subagentTitle, revealSubagent, revealSubagentLabel);
		for (const template of this.templateDataByRequestId.values()) {
			this.updateWorkingProgress(template);
		}
		return toDisposable(() => inputPart.removeToolFromConfirmationCarousel(tool, response.sessionResource));
	}

	getCodeBlockInfoForEditor(uri: URI): IChatCodeBlockInfo | undefined {
		return this.codeBlocksByEditorUri.get(uri);
	}

	getFileTreeInfosForResponse(response: IChatResponseViewModel): IChatFileTreeInfo[] {
		const fileTrees = this.fileTreesByResponseId.get(response.id);
		return fileTrees ?? [];
	}

	getLastFocusedFileTreeForResponse(response: IChatResponseViewModel): IChatFileTreeInfo | undefined {
		const fileTrees = this.fileTreesByResponseId.get(response.id);
		const lastFocusedFileTreeIndex = this.focusedFileTreesByResponseId.get(response.id);
		if (fileTrees?.length && lastFocusedFileTreeIndex !== undefined && lastFocusedFileTreeIndex < fileTrees.length) {
			return fileTrees[lastFocusedFileTreeIndex];
		}
		return undefined;
	}

	getTemplateDataForRequestId(requestId?: string): IChatListItemTemplate | undefined {
		if (!requestId) {
			return undefined;
		}
		const templateData = this.templateDataByRequestId.get(requestId);
		if (templateData && templateData.currentElement?.id === requestId) {
			return templateData;
		}
		if (templateData) {
			this.templateDataByRequestId.delete(requestId);
		}
		return undefined;
	}

	setVisible(visible: boolean): void {
		this._isVisible = visible;
		this._thinkingTitles.setVisible(visible);
		this._onDidChangeVisibility.fire(visible);
	}

	layout(width: number): void {
		const newWidth = width - (this.rendererOptions.contentHorizontalPadding ?? DEFAULT_CHAT_ITEM_HORIZONTAL_PADDING);
		if (newWidth !== this._currentLayoutWidth.get()) {
			this._currentLayoutWidth.set(newWidth, undefined);
			for (const editor of this._editorPool.inUse()) {
				editor.layout(newWidth);
			}
			for (const toolEditor of this._toolEditorPool.inUse()) {
				toolEditor.layout(newWidth);
			}
			for (const diffEditor of this._diffEditorPool.inUse()) {
				diffEditor.layout(newWidth);
			}
			this.stickyScrollSourceWidthRatioByRequestId.clear();
			this.stickyScrollSourceRangesByRequestId.clear();
			// Refresh before the tree observes the invalidated ranges and renders estimated sticky rows.
			this.measureStickyScrollSourceRanges();
		}
	}

	/**
	 * Returns the currently rendered chat item containing the node.
	 */
	getElementFromNode(node: HTMLElement): ChatTreeItem | undefined {
		let current: HTMLElement | null = node;
		while (current && this.delegate.container.contains(current)) {
			const element = this.templateDataByRow.get(current)?.currentElement;
			if (element) {
				return element;
			}
			current = current.parentElement;
		}
		return undefined;
	}

	renderTemplate(container: HTMLElement): IChatListItemTemplate {
		const templateDisposables = new DisposableStore();
		const disabledOverlay = dom.append(container, $('.chat-row-disabled-overlay'));
		const rowContainer = dom.append(container, $('.interactive-item-container'));
		if (this.rendererOptions.renderStyle === 'compact') {
			rowContainer.classList.add('interactive-item-compact');
		}

		let headerParent = rowContainer;
		let valueParent = rowContainer;
		let detailContainerParent: HTMLElement | undefined;

		if (this.rendererOptions.renderStyle === 'minimal') {
			rowContainer.classList.add('interactive-item-compact');
			rowContainer.classList.add('minimal');
			// -----------------------------------------------------
			//  icon | details
			//       | references
			//       | value
			// -----------------------------------------------------
			const lhsContainer = dom.append(rowContainer, $('.column.left'));
			const rhsContainer = dom.append(rowContainer, $('.column.right'));

			headerParent = lhsContainer;
			detailContainerParent = rhsContainer;
			valueParent = rhsContainer;
		}

		const header = dom.append(headerParent, $('.header'));
		const contextKeyService = templateDisposables.add(this.contextKeyService.createScoped(rowContainer));
		const scopedInstantiationService = templateDisposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, contextKeyService])));

		const requestHover = dom.append(rowContainer, $('.request-hover'));
		let titleToolbar: MenuWorkbenchToolBar | undefined;
		if (this.rendererOptions.noHeader) {
			header.classList.add('hidden');
		} else {
			titleToolbar = templateDisposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, requestHover, MenuId.ChatMessageTitle, {
				menuOptions: {
					shouldForwardArgs: true
				},
				toolbarOptions: {
					shouldInlineSubmenu: submenu => submenu.actions.length <= 1
				},
			}));
		}
		this.hoverHidden(requestHover);

		const checkpointContainer = dom.append(rowContainer, $('.checkpoint-container'));
		dom.append(checkpointContainer, $('.checkpoint-line-left'));

		const checkpointToolbar = templateDisposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, checkpointContainer, MenuId.ChatMessageCheckpoint, {
			actionViewItemProvider: (action, options) => {
				if (action instanceof MenuItemAction) {
					if (action.item.id === RestoreCheckpointActionId || action.item.id === StartOverActionId) {
						const isStartOver = action.item.id === StartOverActionId;
						const cancelLabel = isStartOver
							? localize('chat.startOver.cancelTooltip', "Cancel starting over")
							: localize('chat.restoreCheckpoint.cancelTooltip', "Cancel restoring this checkpoint");
						const confirmTooltip = isStartOver
							? localize('chat.startOver.confirmTooltip', "Confirm starting over and discarding all edits")
							: localize('chat.restoreCheckpoint.confirmTooltip', "Confirm restoring this checkpoint and discarding later edits");
						return this.instantiationService.createInstance(ChatRestoreCheckpointActionViewItem, action, { hoverDelegate: options.hoverDelegate }, (context: unknown) => this.discardEditsActionNeedsConfirmation(context), cancelLabel, confirmTooltip);
					}
					if (action.item.id === ForkConversationActionId) {
						return this.instantiationService.createInstance(ChatForkActionViewItem, action, { hoverDelegate: options.hoverDelegate });
					}
					return this.instantiationService.createInstance(CodiconActionViewItem, action, { hoverDelegate: options.hoverDelegate });
				}
				return undefined;
			},
			renderDropdownAsChildElement: true,
			menuOptions: {
				shouldForwardArgs: true
			},
			toolbarOptions: {
				shouldInlineSubmenu: submenu => submenu.actions.length <= 1
			},
		}));

		dom.append(checkpointContainer, $('.checkpoint-line-right'));

		const user = dom.append(header, $('.user'));
		const avatarContainer = dom.append(user, $('.avatar-container'));
		const username = dom.append(user, $('h3.username'));
		username.tabIndex = 0;
		const detailContainer = dom.append(detailContainerParent ?? user, $('span.detail-container'));
		const detail = dom.append(detailContainer, $('span.detail'));
		dom.append(detailContainer, $('span.chat-animated-ellipsis'));
		const value = dom.append(valueParent, $('.value'));
		const requestTimestampContainer = dom.append(valueParent, $('.chat-request-timestamp-container'));
		const elementDisposables = templateDisposables.add(new DisposableStore());
		const completedResponseDisclosureDisposables = templateDisposables.add(new DisposableStore());
		const scheduledRequestDisposables = templateDisposables.add(new DisposableStore());
		const responseTokenStatsHover = templateDisposables.add(new MutableDisposable<IManagedHover>());

		const footerToolbarContainer = dom.append(rowContainer, $('.chat-footer-toolbar'));
		if (this.rendererOptions.noFooter) {
			footerToolbarContainer.classList.add('hidden');
		}

		const footerToolbar = templateDisposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, footerToolbarContainer, MenuId.ChatMessageFooter, {
			menuOptions: { shouldForwardArgs: true, renderShortTitle: true },
			toolbarOptions: { shouldInlineSubmenu: submenu => submenu.actions.length <= 1 },
			actionViewItemProvider: (action: IAction, options: IActionViewItemOptions) => {
				if (action instanceof MenuItemAction && action.item.id === MarkHelpfulActionId) {
					const animation = upvoteAnimationSettingToEnum(this.configService.getValue<string>('chat.upvoteAnimation'));
					return scopedInstantiationService.createInstance(MenuEntryActionViewItem, action, {
						...options,
						onClickAnimation: animation,
						onDidTriggerClickAnimation: animation === ClickAnimation.Confetti
							? () => this.accessibilitySignalService.playSignal(AccessibilitySignal.confetti)
							: undefined
					});
				}
				return createActionViewItem(scopedInstantiationService, action, options);
			}
		}));

		// Insert the details container into the toolbar's internal element structure
		const footerDetailsContainer = dom.append(footerToolbar.getElement(), $('.chat-footer-details'));
		footerDetailsContainer.tabIndex = 0;

		// Sits below the footer toolbar so opening a survey never moves the footer icons.
		const feedbackSurveyContainer = dom.append(rowContainer, $('.chat-feedback-survey-widget.hidden'));
		const feedbackSurveyWidget = templateDisposables.add(scopedInstantiationService.createInstance(ChatModelFeedbackSurveyWidget, feedbackSurveyContainer, () => focusChatModelFeedbackSurveyAction(footerToolbar)));

		const checkpointRestoreContainer = dom.append(rowContainer, $('.checkpoint-restore-container'));
		dom.append(checkpointRestoreContainer, $('.checkpoint-line-left'));
		const label = dom.append(checkpointRestoreContainer, $('span.checkpoint-label-text'));
		label.textContent = localize('checkpointRestore', 'Checkpoint Restored');
		const dot = dom.append(checkpointRestoreContainer, $('span.checkpoint-dot-separator'));
		dot.textContent = '\u00B7';
		dot.setAttribute('aria-hidden', 'true');
		const checkpointRestoreToolbar = templateDisposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, checkpointRestoreContainer, MenuId.ChatMessageRestoreCheckpoint, {
			actionViewItemProvider: (action, options) => {
				if (action instanceof MenuItemAction) {
					return this.instantiationService.createInstance(CodiconActionViewItem, action, { hoverDelegate: options.hoverDelegate });
				}
				return undefined;
			},
			renderDropdownAsChildElement: true,
			menuOptions: {
				shouldForwardArgs: true
			},
			toolbarOptions: {
				shouldInlineSubmenu: submenu => submenu.actions.length <= 1
			},
		}));

		dom.append(checkpointRestoreContainer, $('.checkpoint-line-right'));


		const agentHover = templateDisposables.add(this.instantiationService.createInstance(ChatAgentHover));
		const hoverContent = () => {
			if (isResponseVM(template.currentElement) && template.currentElement.agent && !template.currentElement.agent.isDefault) {
				agentHover.setAgent(template.currentElement.agent.id);
				return agentHover.domNode;
			}

			return undefined;
		};
		const hoverOptions = getChatAgentHoverOptions(() => isResponseVM(template.currentElement) ? template.currentElement.agent : undefined, this.commandService);
		templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), user, hoverContent, hoverOptions));
		templateDisposables.add(dom.addDisposableListener(user, dom.EventType.KEY_DOWN, e => {
			const ev = new StandardKeyboardEvent(e);
			if ((ev.equals(KeyCode.Space) || ev.equals(KeyCode.Enter)) && !isAnchorTarget(e.target)) {
				const content = hoverContent();
				if (content) {
					this.hoverService.showInstantHover({ content, target: user, trapFocus: true, actions: hoverOptions.actions }, true);
				}
			} else if (ev.equals(KeyCode.Escape)) {
				this.hoverService.hideHover();
			}
		}));
		const connectionObserver = document.createElement('connection-observer') as dom.ConnectionObserverElement;
		dom.append(container, connectionObserver);
		const template: IChatListItemTemplate = { header, avatarContainer, requestHover, username, detail, value, requestTimestampContainer, rowContainer, elementDisposables, templateDisposables, contextKeyService, instantiationService: scopedInstantiationService, agentHover, titleToolbar, footerToolbar, footerToolbarContainer, footerDetailsContainer, disabledOverlay, checkpointToolbar, checkpointRestoreToolbar, checkpointContainer, checkpointRestoreContainer, completedResponseDisclosureDisposables, scheduledRequestDisposables, responseTokenStatsHover, feedbackSurveyWidget };
		this.templateDataByRow.set(rowContainer, template);
		// The persistent actions of the toolbar appear once its menu updates, after the row rendered.
		templateDisposables.add(footerToolbar.onDidChangeMenuItems(() => this.updatePersistentFooter(template)));

		templateDisposables.add(this._onDidUpdateViewModel.event(() => {
			if (!template.currentElement || !this.viewModel?.sessionResource || !isEqual(template.currentElement.sessionResource, this.viewModel.sessionResource)) {
				this.clearRenderedParts(template);
			}
		}));

		templateDisposables.add(dom.addDisposableListener(disabledOverlay, dom.EventType.CLICK, e => {
			if (!this.viewModel?.editing) {
				return;
			}
			const current = template.currentElement;
			if (!current || current.id === this.viewModel.editing.id) {
				return;
			}

			if (disabledOverlay.classList.contains('disabled')) {
				e.preventDefault();
				e.stopPropagation();
				this._onDidFocusOutside.fire();
			}
		}));

		const resizeObserver = templateDisposables.add(new dom.DisposableResizeObserver('ChatListItemRenderer.itemHeight', (entries) => {
			const entry = entries[0];
			if (entry) {
				this.fireItemHeightChange(template, entry.borderBoxSize.at(0)?.blockSize);
			}
		}));
		const resizeObservation = templateDisposables.add(new MutableDisposable<IDisposable>());
		connectionObserver.onDidConnect = () => {
			resizeObservation.value = resizeObserver.observe(rowContainer);
			// A row that moves in the DOM without rendering again, as when the workbench moves the part that shows the chat,
			// remounts its parts so that their webviews load again. The list renders a row right after attaching it, which
			// remounts them itself
			queueMicrotask(() => {
				if (!templateDisposables.isDisposed) {
					this.remountRenderedParts(template);
				}
			});
		};
		connectionObserver.onDidDisconnect = () => {
			template.renderedPartsMounted = false;
			resizeObservation.clear();
		};
		if (rowContainer.isConnected) {
			connectionObserver.onDidConnect();
		}

		return template;
	}

	/**
	 * Determines whether an action at the given chat item would discard file
	 * edits that the user should confirm in-place.
	 */
	private discardEditsActionNeedsConfirmation(context: unknown): boolean {
		if (!isRequestVM(context) && !isResponseVM(context)) {
			return false;
		}

		const requestId = isRequestVM(context) ? context.id : context.requestId;
		const model = this.chatService.getSession(context.sessionResource);
		const session = model?.editingSession;
		if (!model || !(session instanceof AgentHostSnapshotController)) {
			return false;
		}

		const requests = model.getRequests();
		const index = requests.findIndex(request => request.id === requestId);
		if (index === -1) {
			return false;
		}

		return requests.slice(index).some(request => session.hasEditsInRequest(request.id));
	}

	renderElement(node: ITreeNode<ChatTreeItem, FuzzyScore>, index: number, templateData: IChatListItemTemplate, details?: IListElementRenderDetails): void {
		templateData.allocatedHeight = details?.height;
		this._elementBeingRendered = node.element;
		try {
			this.renderChatTreeItem(node.element, index, templateData);
			if (templateData.lastMeasuredHeight !== undefined) {
				// Reuse layout's fractional height; ResizeObserver updates it before paint when the row changes size.
				this.updateWorkingProgressRounding(templateData, templateData.lastMeasuredHeight);
			}
		} finally {
			this._elementBeingRendered = undefined;
		}
	}

	/**
	 * Dispose the rendered parts in the template, which aren't done in disposeElement
	 * so they can be reused when a new render is started.
	 */
	private clearRenderedParts(templateData: IChatListItemTemplate): void {
		templateData.scheduledRequestDisposables.clear();
		templateData.scheduledRequestHadFocus = false;
		templateData.scheduledRequestAnchor = undefined;
		this.pendingProgressContent.deleteAndDispose(templateData);
		this.removeCompletedResponseDisclosure(templateData);
		this.fusionPassResponseNodes.delete(templateData);
		if (templateData.renderedParts) {
			dispose(coalesce(templateData.renderedParts));
			templateData.renderedParts = undefined;
			templateData.renderedContent = undefined;
			dom.clearNode(templateData.value);
		} else if (isPendingDividerVM(templateData.currentElement) || isScheduledRequestVM(templateData.currentElement) || isSuggestedRequestVM(templateData.currentElement)) {
			dom.clearNode(templateData.value);
		}
		templateData.stickyScrollSource = undefined;

		templateData.movedOutToolParts?.dispose();
		templateData.movedOutToolParts = undefined;

		// This template item is no longer in use, or having another element rendered into it,
		// clear the context on toolbars so it doesn't retain the viewmodel.
		if (templateData.titleToolbar) {
			templateData.titleToolbar.context = undefined;
		}
		templateData.footerToolbar.context = undefined;
		templateData.checkpointToolbar.context = undefined;
		templateData.checkpointRestoreToolbar.context = undefined;
		templateData.currentElement = undefined;
		templateData.renderedReadOnly = undefined;
		templateData.renderedInputRequests = undefined;
		templateData.renderedHtmlPreviews = undefined;
		templateData.renderedNativeComponents = undefined;
		templateData.renderedWorkPresentations = undefined;
		templateData.renderedPersistentProgress = undefined;
		templateData.renderedStickyProgress = undefined;
		templateData.renderedProgressVerbosity = undefined;
		templateData.completedResponseDisclosureOpen = undefined;
		templateData.completedResponseCollapseEndIndex = undefined;
		templateData.wasResponseComplete = undefined;
	}

	/**
	 * Keeps the toolbar of the last complete response visible while it has a persistent action. A recycled row may still
	 * show the actions of its previous response until its menu updates, so only the last complete response qualifies.
	 */
	private updatePersistentFooter(templateData: IChatListItemTemplate): void {
		const element = templateData.currentElement;
		const persistent = isResponseVM(element) && element.id === this.delegate.getLastCompleteResponseId?.()
			&& hasPersistentChatResponseFooterAction(commandId => templateData.footerToolbar.hasPrimaryOrSubmenuAction(commandId));
		templateData.rowContainer.classList.toggle(persistentFooterClassName, persistent);
	}

	private renderChatTreeItem(element: ChatTreeItem, index: number, templateData: IChatListItemTemplate): void {
		const sameScheduledRequest = isScheduledRequestVM(element) && templateData.currentElement?.id === element.id;
		const wasScheduledEditing = sameScheduledRequest && templateData.rowContainer.classList.contains('scheduled-request-editing');
		const hadScheduledFocus = sameScheduledRequest && (templateData.scheduledRequestHadFocus || dom.isAncestorOfActiveElement(templateData.rowContainer));
		templateData.scheduledRequestHadFocus = false;
		templateData.scheduledRequestDisposables.clear();
		const pendingHeightUpdate = this.pendingHeightUpdates.get(templateData);
		// Rebuilding the same row must still deliver its pending initial height.
		if (pendingHeightUpdate && pendingHeightUpdate.element !== element) {
			this.pendingHeightUpdates.deleteAndDispose(templateData);
		}
		const readOnly = !!this.rendererOptions.readOnly;
		const renderInputRequests = this.rendererOptions.renderInputRequests !== false;
		const renderHtmlPreviews = !!this.rendererOptions.renderHtmlPreviews && this.configService.getValue<boolean>(ChatConfiguration.HtmlPreviewEnabled) === true;
		const nativeComponents = this.rendererOptions.renderNativeComponents ? getChatNativeComponentsRenderer(this.configService) : undefined;
		const workPresentations = this.rendererOptions.renderNativeComponents ? getChatWorkPresentationRenderer(this.configService) : undefined;
		const persistentProgress = this.rendererOptions.renderStyle !== 'minimal' && this.isPersistentProgressEnabled();
		const stickyProgress = this.isStickyProgressEnabled();
		const progressVerbosity = persistentProgress ? this.getPersistentProgressVerbosity() : undefined;
		if (templateData.currentElement && (templateData.currentElement.id !== element.id || templateData.renderedReadOnly !== readOnly || templateData.renderedInputRequests !== renderInputRequests || templateData.renderedHtmlPreviews !== renderHtmlPreviews || templateData.renderedNativeComponents !== nativeComponents || templateData.renderedWorkPresentations !== workPresentations || templateData.renderedPersistentProgress !== persistentProgress || templateData.renderedStickyProgress !== stickyProgress || templateData.renderedProgressVerbosity !== progressVerbosity)) {
			this.traceLayout('renderChatTreeItem', () => `Rendering a different element or presentation state into the template, index=${index}`, index);
			const mappedTemplateData = this.templateDataByRequestId.get(templateData.currentElement.id);
			if (mappedTemplateData && (mappedTemplateData.currentElement?.id !== templateData.currentElement.id)) {
				this.templateDataByRequestId.delete(templateData.currentElement.id);
			}

			this.clearRenderedParts(templateData);
		}

		templateData.currentElement = element;
		templateData.renderedReadOnly = readOnly;
		templateData.renderedInputRequests = renderInputRequests;
		templateData.renderedHtmlPreviews = renderHtmlPreviews;
		templateData.renderedNativeComponents = nativeComponents;
		templateData.renderedWorkPresentations = workPresentations;
		templateData.renderedPersistentProgress = persistentProgress;
		templateData.renderedStickyProgress = stickyProgress;
		templateData.renderedProgressVerbosity = progressVerbosity;
		// Don't update the template map for sticky scroll renders - their templates
		// get disposed independently and would leave stale references.
		if (!dom.findParentWithClass(templateData.rowContainer, 'monaco-tree-sticky-row')) {
			this.templateDataByRequestId.set(element.id, templateData);
		}

		// Clear pending-related classes and drag handle from previous renders
		// Do this before element-type checks to ensure dividers also get cleaned up
		templateData.rowContainer.classList.remove('pending-item', 'pending-divider', 'pending-request', 'suggested-request', 'scheduled-request', 'scheduled-request-editing', 'chat-pending-dragging', 'terminal-command-request', 'chat-system-notification-response', persistentFooterClassName);
		templateData.dragHandle?.remove();
		templateData.dragHandle = undefined;
		delete templateData.rowContainer.dataset.pendingRequestId;
		delete templateData.rowContainer.dataset.pendingKind;

		const rowRoot = templateData.rowContainer.parentElement?.parentElement?.parentElement;
		rowRoot?.classList.toggle('request', isRequestVM(element) || isScheduledRequestVM(element) || isSuggestedRequestVM(element));
		rowRoot?.classList.toggle('response', isResponseVM(element));

		// Handle pending divider with simplified rendering
		if (isPendingDividerVM(element)) {
			this.renderPendingDivider(element, templateData);
			return;
		}
		if (isScheduledRequestVM(element)) {
			this.renderScheduledRequest(element, templateData, element.editing ? !wasScheduledEditing || hadScheduledFocus : hadScheduledFocus);
			return;
		}
		if (isSuggestedRequestVM(element)) {
			this.renderSuggestedRequest(element, templateData);
			return;
		}

		const kind = isRequestVM(element) ? 'request' :
			isResponseVM(element) ? 'response' :
				isPendingDividerVM(element) ? 'pendingDivider' :
					'welcome';
		this.traceLayout('renderElement', () => `${kind}, index=${index}`, index);

		ChatContextKeys.isResponse.bindTo(templateData.contextKeyService).set(isResponseVM(element));
		ChatContextKeys.itemId.bindTo(templateData.contextKeyService).set(element.id);
		ChatContextKeys.isRequest.bindTo(templateData.contextKeyService).set(isRequestVM(element) && !element.isPendingRequestHandoff);
		ChatContextKeys.isFirstRequest.bindTo(templateData.contextKeyService).set(isRequestVM(element) && this.viewModel?.model.getRequests()[0]?.id === element.id);
		ChatContextKeys.isPendingRequest.bindTo(templateData.contextKeyService).set(isRequestVM(element) && !!element.pendingKind && !element.isPendingRequestHandoff);
		ChatContextKeys.responseDetectedAgentCommand.bindTo(templateData.contextKeyService).set(isResponseVM(element) && element.agentOrSlashCommandDetected);
		if (isResponseVM(element)) {
			ChatContextKeys.responseSupportsIssueReporting.bindTo(templateData.contextKeyService).set(!!element.agent?.metadata.supportIssueReporting);
			ChatContextKeys.responseVote.bindTo(templateData.contextKeyService).set(element.vote === ChatAgentVoteDirection.Up ? 'up' : element.vote === ChatAgentVoteDirection.Down ? 'down' : '');
			templateData.feedbackSurveyWidget.render(element);
			if (!readOnly && isAgentHostTarget(getChatSessionType(element.sessionResource)) && this.viewModel?.model.getRequests()[0]?.id === element.requestId
				&& !dom.findParentWithClass(templateData.rowContainer, 'monaco-tree-sticky-row')) {
				const widget = this.chatWidgetService.getWidgetBySessionResource(element.sessionResource);
				if (widget && widget.transcriptDomNode.contains(this.delegate.container) && !templateData.transcriptNotice) {
					const notice = templateData.elementDisposables.add(this.instantiationService.createInstance(ChatInputNotificationWidget, {
						placement: 'transcript', inputUri: widget.input.inputUri, sessionResource: constObservable(element.sessionResource), focusInput: () => widget.focusInput(),
					}));
					templateData.transcriptNotice = notice;
					templateData.elementDisposables.add(toDisposable(() => { templateData.transcriptNotice = undefined; }));
					templateData.rowContainer.prepend(notice.domNode);
				}
			}
		} else {
			ChatContextKeys.responseVote.bindTo(templateData.contextKeyService).set('');
			templateData.feedbackSurveyWidget.render(undefined);
		}

		if (templateData.titleToolbar) {
			templateData.titleToolbar.context = element;
		}
		templateData.footerToolbar.context = element;

		const rendersInlineSystemNotificationTiming = isResponseVM(element) && isInlineTimingNotificationResponse(element);
		const responseTimingListeners = templateData.elementDisposables.add(new MutableDisposable());
		const updateResponseDetails = () => {
			const inlineTimingContainer = rendersInlineSystemNotificationTiming
				? templateData.renderedParts?.findLast(part => part instanceof ChatSystemNotificationContentPart)?.inlineTimingContainer
				: undefined;
			const responseDetailsContainer = inlineTimingContainer ?? templateData.footerDetailsContainer;
			if (rendersInlineSystemNotificationTiming) {
				renderChatResponseDetails(templateData.footerDetailsContainer, undefined, undefined, undefined, false);
			}
			const details = isResponseVM(element) && !rendersInlineSystemNotificationTiming ? element.result?.details : undefined;
			// A Copilot Fusion response shown inline lists the AI credits of each step and model.
			const fusionPassCredits = isResponseVM(element) && !rendersInlineSystemNotificationTiming ? this.getFusionPassCredits(element) : undefined;
			// Providers report usage asynchronously, often after the footer has already
			// rendered, so the breakdown is recomputed on every render pass. Sessions
			// whose provider reports no totals get no hover rather than an empty one.
			const tokenStats = isResponseVM(element)
				&& !rendersInlineSystemNotificationTiming
				? formatResponseTokenStats(element.model.usage?.modelTotals, element.model.completionTimestamp, fusionPassCredits)
				: undefined;
			const responseStats = this.configService.getValue<ChatResponseStats>(ChatConfiguration.ResponseStats);
			const workingTime = isResponseVM(element) && !rendersInlineSystemNotificationTiming && element.isComplete
				&& responseStats !== ChatResponseStats.Off && Object.values(ChatResponseStats).includes(responseStats)
				? formatChatResponseElapsedTime(element.model.elapsedMs)
				: undefined;
			const completedAtElement = renderChatResponseDetails(
				responseDetailsContainer,
				details,
				isResponseVM(element) ? element.model.completionTimestamp : undefined,
				// The working time already shows, so the timestamp does not flip to it as well.
				isResponseVM(element) && !rendersInlineSystemNotificationTiming && !workingTime ? element.model.elapsedMs : undefined,
				isResponseVM(element) && this.configService.getValue<boolean>(ChatConfiguration.Verbose),
				tokenStats?.footerAriaLabel,
				workingTime,
			);
			// The container (rather than the stat span) is the hover target because it
			// is the focusable element, which keeps the breakdown reachable by keyboard
			// as well as by pointer. It is created once per template and survives the
			// re-render above, so an existing hover is updated in place: replacing it
			// would re-key the hover service's target map and leave the container
			// unregistered for `workbench.action.showHover`.
			const tokenStatsHover = templateData.responseTokenStatsHover;
			// A Copilot Fusion response's footer opens the AI credits of its steps instead of the token counts.
			const hoverContent = fusionPassCredits ? renderFusionPassCreditsWidget(fusionPassCredits) : tokenStats;
			templateData.footerDetailsContainer.classList.toggle('chat-response-details-fusion-credits', !!fusionPassCredits);
			if (!hoverContent) {
				tokenStatsHover.clear();
			} else if (tokenStatsHover.value) {
				tokenStatsHover.value.update(hoverContent);
			} else {
				tokenStatsHover.value = this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), templateData.footerDetailsContainer, hoverContent);
			}
			if (!completedAtElement) {
				responseTimingListeners.clear();
				return;
			}

			const listeners = new DisposableStore();
			responseTimingListeners.value = listeners;
			let responseTimingBounds: DOMRect | undefined;
			listeners.add(dom.addDisposableListener(completedAtElement, dom.EventType.MOUSE_ENTER, e => {
				const bounds = completedAtElement.getBoundingClientRect();
				responseTimingBounds = bounds;
				responseDetailsContainer.classList.add('chat-response-flip-reset');
				responseDetailsContainer.classList.remove('chat-response-flip-active');
				responseDetailsContainer.classList.toggle('chat-response-flip-down', e.clientY < bounds.top + bounds.height / 2);
				void responseDetailsContainer.offsetWidth;
				responseDetailsContainer.classList.remove('chat-response-flip-reset');
				void responseDetailsContainer.offsetWidth;
				responseDetailsContainer.classList.add('chat-response-flip-active');
			}));
			listeners.add(dom.addDisposableListener(responseDetailsContainer, dom.EventType.MOUSE_MOVE, e => {
				if (responseTimingBounds && (e.clientX < responseTimingBounds.left || e.clientX > responseTimingBounds.right || e.clientY < responseTimingBounds.top || e.clientY > responseTimingBounds.bottom)) {
					responseTimingBounds = undefined;
					responseDetailsContainer.classList.remove('chat-response-flip-active');
				}
			}));
			listeners.add(dom.addDisposableListener(responseDetailsContainer, dom.EventType.MOUSE_LEAVE, () => {
				responseTimingBounds = undefined;
				responseDetailsContainer.classList.remove('chat-response-flip-active');
			}));
			listeners.add(dom.addDisposableListener(responseDetailsContainer, dom.EventType.FOCUS, () => {
				responseDetailsContainer.classList.remove('chat-response-flip-active', 'chat-response-flip-down');
			}));
		};

		ChatContextKeys.responseHasError.bindTo(templateData.contextKeyService).set(isResponseVM(element) && !!element.errorDetails);
		const isFiltered = !!(isResponseVM(element) && element.errorDetails?.responseIsFiltered);
		ChatContextKeys.responseIsFiltered.bindTo(templateData.contextKeyService).set(isFiltered);

		const location = this.chatWidgetService.getWidgetBySessionResource(element.sessionResource)?.location;
		templateData.rowContainer.classList.toggle('editing-session', location === ChatAgentLocation.Chat);
		templateData.rowContainer.classList.toggle('interactive-request', isRequestVM(element));
		templateData.rowContainer.classList.toggle('interactive-response', isResponseVM(element));
		templateData.rowContainer.classList.toggle('chat-system-notification-response', rendersInlineSystemNotificationTiming);
		const persistentProgressEnabled = isResponseVM(element) && this.isPersistentProgressEnabled();
		const progressMessageAtBottomOfResponse = this.shouldRenderProgressAtBottomOfResponse();
		templateData.rowContainer.classList.toggle('show-detail-progress', isResponseVM(element) && !element.isComplete && !element.progressMessages.length && !progressMessageAtBottomOfResponse);
		templateData.rowContainer.classList.toggle('chat-progress-reservable', isResponseVM(element) && !element.isComplete && !!progressMessageAtBottomOfResponse);
		templateData.rowContainer.classList.toggle('chat-persistent-progress', persistentProgressEnabled);

		// Toggle show-checkmarks class at the container level for the accessibility setting,
		// so child content parts can use CSS descendant selectors instead of each subscribing individually.
		const updateContainerCheckmarks = () => templateData.rowContainer.classList.toggle('show-checkmarks', !!this.configService.getValue<boolean>(AccessibilityWorkbenchSettingId.ShowChatCheckmarks));
		updateContainerCheckmarks();
		const updateVerboseDetails = () => templateData.rowContainer.classList.toggle('show-verbose-details', !!this.configService.getValue<boolean>(ChatConfiguration.Verbose));
		updateVerboseDetails();
		templateData.elementDisposables.add(this.configService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AccessibilityWorkbenchSettingId.ShowChatCheckmarks)) {
				updateContainerCheckmarks();
			}
			if (e.affectsConfiguration(ChatConfiguration.Verbose)) {
				updateVerboseDetails();
				updateResponseDetails();
			}
			if (e.affectsConfiguration(ChatConfiguration.ResponseStats)) {
				updateResponseDetails();
			}
			if (e.affectsConfiguration(ChatConfiguration.CollapseCompletedResponses) && isResponseVM(element)) {
				this.updateCompletedResponseDisclosure(element, templateData.renderedContent ?? [], templateData, false);
			}
		}));

		if (!this.rendererOptions.noHeader) {
			this.renderAvatar(element, templateData);
		}

		const isSystemInitiatedRequest = isRequestVM(element) && !!element.isSystemInitiated;
		// A steer the user's assistant applied is never edited or resent as the user's own message.
		const isAssistantSteer = isRequestVM(element) && isNextActionPredictionSteerMessage(element.agentHostMetadata);

		// A chat answered by another agent than its session type's presents that agent, which is not the session type's.
		const responseIdentity = isResponseVM(element) ? this.rendererOptions.responseIdentity : undefined;
		templateData.username.textContent = responseIdentity?.label ?? element.username;
		const hideChatUserIdentity = responseIdentity
			? this.isSessionsChat
			: shouldHideChatUserIdentity(element.username, element.sessionResource, isResponseVM(element), this.isSessionsChat, isSystemInitiatedRequest);
		templateData.username.classList.toggle('hidden', hideChatUserIdentity);
		templateData.avatarContainer.classList.toggle('hidden', hideChatUserIdentity);

		this.hoverHidden(templateData.requestHover);
		dom.clearNode(templateData.detail);
		dom.clearNode(templateData.requestTimestampContainer);
		if (isResponseVM(element)) {
			this.renderDetail(element, templateData);
		}

		templateData.checkpointToolbar.context = element;
		const supportsForkOrRestoration = this.rendererOptions.supportsFork || (this.rendererOptions.restorable ?? true);
		const checkpointEnabled = this.configService.getValue<boolean>(ChatConfiguration.CheckpointsEnabled)
			&& supportsForkOrRestoration;
		const isPendingRequest = isRequestVM(element) && !!element.pendingKind;
		const transcriptItems = this.viewModel?.getItems() ?? [];
		const isConsecutiveRequest = isRequestVM(element) && isRequestVM(transcriptItems[index - 1]);
		const isStickyScrollRow = !!dom.findParentWithClass(templateData.rowContainer, 'monaco-tree-sticky-row');

		templateData.checkpointContainer.classList.toggle('hidden', isStickyScrollRow || isResponseVM(element) || isPendingRequest || isConsecutiveRequest || isSystemInitiatedRequest || !(checkpointEnabled));

		// Force toolbars to synchronously re-evaluate after context key changes
		// to avoid size measurement issues from the debounced menu update.
		templateData.footerToolbar.refresh();
		templateData.checkpointToolbar.refresh();
		templateData.checkpointRestoreToolbar.refresh();

		// Track response template data by request ID for cross-row hover effects
		if (isResponseVM(element)) {
			this.responseTemplateDataByRequestId.set(element.requestId, templateData);
			templateData.elementDisposables.add(toDisposable(() => this.responseTemplateDataByRequestId.delete(element.requestId)));
		}

		// unified hovering
		if (!isPendingRequest) {
			const setGroupHover = (hovered: boolean) => {
				const requestId = isRequestVM(element) ? element.id : isResponseVM(element) ? element.requestId : undefined;
				if (!requestId) {
					return;
				}
				const reqData = this.templateDataByRequestId.get(requestId);
				const resData = this.responseTemplateDataByRequestId.get(requestId);
				reqData?.rowContainer.classList.toggle('group-hovered', hovered);
				reqData?.checkpointContainer.classList.toggle('group-hovered', hovered);
				resData?.rowContainer.classList.toggle('group-hovered', hovered);
			};
			const hoverTargets = isResponseVM(element)
				? [templateData.value, templateData.footerToolbarContainer]
				: [templateData.rowContainer];
			const isHoverTarget = (target: EventTarget | null) => dom.isHTMLElement(target) && hoverTargets.some(hoverTarget => hoverTarget.contains(target));
			for (const hoverTarget of hoverTargets) {
				templateData.elementDisposables.add(dom.addDisposableListener(hoverTarget, dom.EventType.MOUSE_ENTER, () => setGroupHover(true)));
				templateData.elementDisposables.add(dom.addDisposableListener(hoverTarget, dom.EventType.MOUSE_LEAVE, e => {
					if (!isHoverTarget(e.relatedTarget)) {
						setGroupHover(false);
					}
				}));
			}
			templateData.elementDisposables.add(toDisposable(() => setGroupHover(false)));
		}

		// Only show restore container when we have a checkpoint and not editing, and not a pending request.
		const shouldShowRestore = !isStickyScrollRow && this.viewModel?.model.checkpoint && !this.viewModel?.editing && (index === this.delegate.getListLength() - 1) && !isPendingRequest;
		templateData.checkpointRestoreContainer.classList.toggle('hidden', !(shouldShowRestore && checkpointEnabled));

		const editing = !isStickyScrollRow && element.id === this.viewModel?.editing?.id;
		const isInput = this.configService.getValue<string>('chat.editRequests') === 'input';

		templateData.elementDisposables.add(autorun(r => {
			const shouldBeBlocked = element.shouldBeBlocked.read(r);
			templateData.disabledOverlay.classList.toggle('disabled', shouldBeBlocked && !editing && this.viewModel?.editing !== undefined);
		}));
		templateData.rowContainer.classList.toggle('editing', editing && !isInput);
		templateData.rowContainer.classList.toggle('editing-input', editing && isInput);
		templateData.requestHover.classList.toggle('editing', editing && isInput);
		templateData.requestHover.classList.toggle('hidden', (!!this.viewModel?.editing && !editing) || isResponseVM(element) || !this.rendererOptions.editable || isSystemInitiatedRequest || isAssistantSteer);
		templateData.requestHover.classList.toggle('expanded', this.configService.getValue<string>('chat.editRequests') === 'hover');
		templateData.requestHover.classList.toggle('checkpoints-enabled', checkpointEnabled);
		templateData.elementDisposables.add(dom.addStandardDisposableListener(templateData.rowContainer, dom.EventType.CLICK, (e) => {
			const current = templateData.currentElement;
			if (current && this.viewModel?.editing && current.id !== this.viewModel.editing.id) {
				e.stopPropagation();
				e.preventDefault();
				this._onDidFocusOutside.fire();
			}
		}));

		// Overlay click listener removed: overlay is non-interactive in cancel-on-any-row mode.

		templateData.rowContainer.classList.toggle(mostRecentResponseClassName, index === this.delegate.getListLength() - 1);
		this.updatePersistentFooter(templateData);
		templateData.rowContainer.classList.toggle('confirmation-message', isRequestVM(element) && !!element.confirmation);

		// The streaming/progressive-rendering target is the last non-pending item, so the active
		// response keeps rendering (and the view keeps following it) even when queued or steering
		// rows are shown below it.
		const isStickyScrollTargetItem = getStickyScrollTargetItem(transcriptItems) === element;
		templateData.rowContainer.classList.toggle(progressScrollTargetClassName, isResponseVM(element) && isStickyScrollTargetItem);

		// TODO: @justschen decide if we want to hide the header for requests or not
		const shouldShowHeader = (isResponseVM(element) && !this.rendererOptions.noHeader) && !isSystemInitiatedRequest;
		templateData.header?.classList.toggle('header-disabled', !shouldShowHeader);

		if (isRequestVM(element) && element.confirmation) {
			this.renderConfirmationAction(element, templateData);
		}

		// Do a progressive render if
		// - This is the last non-pending response in the list
		// - And it has some content
		// - And the response is not complete
		//   - Or, we previously started a progressive rendering of this element (if the element is complete, we will finish progressive rendering with a very fast rate)
		const incrementalRendering = this.configService.getValue<boolean>(ChatConfiguration.IncrementalRendering);
		if (isResponseVM(element) && isStickyScrollTargetItem && (!element.isComplete || element.renderData)) {
			this.traceLayout('renderElement', () => `start progressive render, index=${index}`, index);

			if (incrementalRendering && !element.renderData) {
				// Incremental rendering: event-driven flow, no timer.
				// renderElement is called each time the model changes, so
				// this method runs on every content update.
				this.logIncrementalRenderingTelemetry();
				this.doIncrementalRender(element, index, templateData);
			} else {
				const timer = templateData.elementDisposables.add(new dom.WindowIntervalTimer());
				const runProgressiveRender = (initial?: boolean) => {
					try {
						if (this.doNextProgressiveRender(element, index, templateData, !!initial)) {
							timer.cancel();
						}
					} catch (err) {
						// Kill the timer if anything went wrong, avoid getting stuck in a nasty rendering loop.
						timer.cancel();
						this.logService.error(err);
					}
				};
				timer.cancelAndSet(runProgressiveRender, 50, dom.getWindow(templateData.rowContainer));
				runProgressiveRender(true);
			}
		} else {
			if (isResponseVM(element)) {
				// When incremental rendering was active during this response,
				// notify any active morpher that the stream is complete
				// so it switches to a fast drain rate before we render.
				if (incrementalRendering) {
					const rate = this.getProgressiveRenderRate(element);
					this._updateMorpherRate(templateData, rate, true);
				}
				this.renderChatResponseBasic(element, index, templateData);
			} else if (isRequestVM(element)) {
				this.renderChatRequest(element, index, templateData);
				// Measuring here would force a synchronous layout for every row rendered in the same frame.
				// Until the batched measurement runs, the estimated default range is used.
				this.scheduleStickyScrollSourceRangePass(false);
			}
		}
		updateResponseDetails();
		templateData.renderedPartsMounted = true;
	}

	private preparePendingItem(templateData: IChatListItemTemplate): void {
		ChatContextKeys.isRequest.bindTo(templateData.contextKeyService).set(false);
		ChatContextKeys.isResponse.bindTo(templateData.contextKeyService).set(false);
		ChatContextKeys.isPendingRequest.bindTo(templateData.contextKeyService).set(false);
		ChatContextKeys.isFirstRequest.bindTo(templateData.contextKeyService).set(false);
		templateData.rowContainer.classList.add('pending-item');
		templateData.rowContainer.classList.remove('interactive-request', 'interactive-response', 'pending-request', 'editing');

		// Hide header elements not applicable to pending divider
		templateData.avatarContainer.classList.add('hidden');
		templateData.username.classList.add('hidden');
		templateData.requestHover.classList.add('hidden');
		templateData.checkpointContainer.classList.add('hidden');
		templateData.checkpointRestoreContainer.classList.add('hidden');
		templateData.footerToolbar.getElement().classList.add('hidden');
		if (templateData.titleToolbar) {
			templateData.titleToolbar.getElement().classList.add('hidden');
		}

		dom.clearNode(templateData.value);
		dom.clearNode(templateData.detail);
		dom.clearNode(templateData.requestTimestampContainer);
	}

	private renderScheduledRequest(element: IChatScheduledRequestViewModel, templateData: IChatListItemTemplate, focus: boolean): void {
		this.preparePendingItem(templateData);
		const store = templateData.scheduledRequestDisposables;
		templateData.rowContainer.classList.add('scheduled-request', 'interactive-request', 'pending-request');
		if (element.editing) {
			templateData.scheduledRequestHadFocus = focus;
			templateData.rowContainer.classList.add('scheduled-request-editing', 'editing');
			this.renderScheduledRequestEditor(element, templateData);
			return;
		}
		const content = dom.append(templateData.value, dom.$('.rendered-markdown'));
		templateData.scheduledRequestAnchor = content;
		const header = dom.append(content, dom.$('.scheduled-request-header'));
		dom.append(header, dom.$('span.codicon.codicon-clock', { 'aria-hidden': 'true' }));
		const description = dom.append(header, dom.$('span.scheduled-request-description', undefined, element.description));
		if (element.runAt) {
			description.classList.add('scheduled-request-time');
			dom.clearNode(description);
			const relative = dom.append(description, dom.$('time.scheduled-request-from-now', { datetime: element.runAt }));
			const exact = dom.append(description, dom.$('time.scheduled-request-exact', { datetime: element.runAt, 'aria-hidden': 'true' }));
			store.add(renderScheduledRequestTime(element.runAt, relative, label => relative.textContent = label));
			store.add(renderScheduledRequestAbsoluteTime(element.runAt, exact, label => exact.textContent = label));
		}
		const toolbarContainer = dom.append(templateData.rowContainer, dom.$('.request-hover.scheduled-request-actions'));
		store.add(toDisposable(() => toolbarContainer.remove()));
		const toolbar = store.add(this.instantiationService.createInstance(WorkbenchToolBar, toolbarContainer, {
			ariaLabel: localize('scheduledRequestActions', "Scheduled Message Actions"),
			actionRunner: this.scheduledRequestActionRunner,
		}));
		toolbar.context = content;
		toolbar.setActions([...element.actions]);
		dom.append(content, dom.$('.scheduled-request-text', undefined, element.text));
		if (element.attachments.length) {
			dom.append(content, dom.$('.scheduled-request-attachments', undefined,
				localize('scheduledRequestAttachments', "Attachments: {0}", element.attachments.join(', '))));
		}
		content.tabIndex = 0;
		if (focus) {
			this.focusScheduledRequest(templateData, content);
		}
		const editAction = element.editAction;
		if (editAction?.enabled && this.rendererOptions.editable && !this.rendererOptions.readOnly && this.configService.getValue<string>('chat.editRequests') !== 'none') {
			store.add(dom.addDisposableListener(templateData.rowContainer, dom.EventType.KEY_DOWN, event => {
				if (event.target !== content && event.target !== templateData.rowContainer) {
					return;
				}
				const key = new StandardKeyboardEvent(event);
				if (key.equals(KeyCode.Enter) || key.equals(KeyCode.Space)) {
					event.preventDefault();
					event.stopPropagation();
					void this.scheduledRequestActionRunner.run(editAction);
				}
			}));
			if (this.configService.getValue<string>('chat.editRequests') === 'inline') {
				content.classList.add('clickable');
				store.add(dom.addDisposableListener(content, dom.EventType.CLICK, event => {
					const selection = dom.getWindow(content).getSelection();
					if (selection && !selection.isCollapsed && selection.toString().length > 0) {
						return;
					}
					event.preventDefault();
					event.stopPropagation();
					void this.scheduledRequestActionRunner.run(editAction);
				}));
				store.add(this.hoverService.setupDelayedHover(content, {
					content: localize('scheduledRequestEdit', "Click to Edit Message and Send Time"),
					style: HoverStyle.Pointer,
				}));
			}
		}
	}

	private renderSuggestedRequest(element: IChatSuggestedRequestViewModel, templateData: IChatListItemTemplate): void {
		this.preparePendingItem(templateData);
		// Cleared before each render of the row, as for a scheduled request.
		const store = templateData.scheduledRequestDisposables;
		templateData.rowContainer.classList.add('suggested-request', 'interactive-request');
		const content = dom.append(templateData.value, dom.$('.rendered-markdown'));
		const header = dom.append(content, dom.$('.suggested-request-header'));
		dom.append(header, dom.$(`span${ThemeIcon.asCSSSelector(Codicon.sparkle)}`, { 'aria-hidden': 'true' }));
		const label = dom.append(header, dom.$('span.suggested-request-label', undefined, element.label));
		label.title = localize('suggestedRequestDividerTooltip', "A suggested message: edit it, steer with it or queue it. It is never sent on its own.");
		if (element.warning) {
			const warning = dom.append(header, dom.$(`span.suggested-request-warning${ThemeIcon.asCSSSelector(Codicon.warning)}`));
			warning.title = element.warning;
			warning.setAttribute('aria-label', element.warning);
		}
		// Its actions stay in the row, clear of the rows around it.
		const toolbar = store.add(templateData.instantiationService.createInstance(MenuWorkbenchToolBar, dom.append(header, dom.$('.suggested-request-actions')), ChatSuggestedRequestMenu, { menuOptions: { shouldForwardArgs: true } }));
		toolbar.context = element;
		const text = dom.append(content, dom.$('.suggested-request-text', undefined, element.text));
		content.tabIndex = 0;
		if (!this.rendererOptions.editable) {
			return;
		}
		// A click on its text or Enter on the row takes it into the input to edit, as its Edit action and Tab do.
		store.add(dom.addDisposableListener(text, dom.EventType.CLICK, () => this._onDidClickRequest.fire(templateData)));
		store.add(dom.addDisposableListener(templateData.rowContainer, dom.EventType.KEY_DOWN, e => {
			const ev = new StandardKeyboardEvent(e);
			if ((e.target === content || e.target === templateData.rowContainer) && (ev.equals(KeyCode.Enter) || ev.equals(KeyCode.Space))) {
				ev.preventDefault();
				ev.stopPropagation();
				this._onDidClickRequest.fire(templateData);
			}
		}));
	}

	private renderScheduledRequestEditor(element: IChatScheduledRequestViewModel, templateData: IChatListItemTemplate): void {
		const editing = element.editing!;
		const store = templateData.scheduledRequestDisposables;
		const container = dom.append(templateData.requestTimestampContainer, dom.$('.scheduled-request-editor'));
		templateData.scheduledRequestAnchor = container;
		const retainedAttachments = editing.retainedAttachments ?? (editing.input ? [] : element.attachments);
		if (retainedAttachments.length) {
			dom.append(container, dom.$('.scheduled-request-attachments', undefined,
				localize('scheduledRequestAttachments', "Attachments: {0}", retainedAttachments.join(', '))));
		}
		const actions = dom.append(container, dom.$('.scheduled-request-editor-actions'));
		const buttons = store.add(new ButtonBar(actions));
		const cancel = buttons.addButton({ secondary: true });
		cancel.label = localize('scheduledRequestCancelEdit', "Cancel");
		cancel.element.classList.add('scheduled-request-cancel');
		const save = buttons.addButton({ ...defaultButtonStyles, supportIcons: true, title: true });
		save.element.classList.add('scheduled-request-save-label');
		const time = buttons.addButton({ ...defaultButtonStyles, supportIcons: true, title: localize('scheduledRequestChangeTime', "Change Send Time") });
		time.label = '$(chevron-down-compact)';
		time.element.classList.add('scheduled-request-edit-time');
		time.element.setAttribute('aria-haspopup', 'dialog');
		const split = dom.append(actions, dom.$('.scheduled-request-save'));
		split.append(save.element, dom.$('span.scheduled-request-save-separator', { 'aria-hidden': 'true' }), time.element);
		store.add(renderScheduledRequestAbsoluteTime(editing.runAt, save.element, label => {
			const sendLabel = localize('scheduledRequestSendAt', "Send {0}", label);
			save.label = sendLabel;
			save.setAriaLabel(sendLabel);
			time.setAriaLabel(localize('scheduledRequestEditTime', "Change send time, {0}", label));
		}));
		let busy = false;
		const saveAction = toAction({
			id: 'scheduledRequest.save', label: localize('scheduledRequestSave', "Save"),
			run: async () => {
				if (busy) {
					return;
				}
				busy = true;
				save.enabled = cancel.enabled = time.enabled = false;
				try {
					await editing.save();
				} finally {
					busy = false;
					save.enabled = cancel.enabled = time.enabled = true;
				}
			},
		});
		store.add(time.onDidClick(() => { void this.scheduledRequestActionRunner.run(editing.selectTime, time.element); }));
		store.add(save.onDidClick(() => { void this.scheduledRequestActionRunner.run(saveAction); }));
		store.add(cancel.onDidClick(() => editing.cancel()));
		store.add(autorun(reader => {
			save.enabled = cancel.enabled = time.enabled = !editing.isSaving?.read(reader);
		}));
		this._onDidRerender.fire(templateData);
	}

	private focusScheduledRequest(templateData: IChatListItemTemplate, element: HTMLElement): void {
		templateData.scheduledRequestHadFocus = true;
		// Tree rows can be detached while rendering. Restore focus after reattachment.
		templateData.scheduledRequestDisposables.add(dom.scheduleAtNextAnimationFrame(dom.getWindow(element), () => {
			templateData.scheduledRequestHadFocus = false;
			element.focus();
		}));
	}

	private renderPendingDivider(element: IChatPendingDividerViewModel, templateData: IChatListItemTemplate): void {
		this.preparePendingItem(templateData);
		templateData.rowContainer.classList.add('pending-divider');

		const dividerContent = dom.$('.pending-divider-content');
		const label = dom.append(dividerContent, dom.$('span.pending-divider-label'));

		if (element.dividerKind === 'scheduled') {
			label.textContent = localize('scheduledDivider', "Scheduled");
		} else if (element.dividerKind === ChatRequestQueueKind.Steering) {
			if (element.isSystemInitiated) {
				label.textContent = localize('systemNotificationDivider', "System notification");
				label.title = localize('systemNotificationDividerTooltip', "System notification will be sent after the next tool call happens");
			} else {
				label.textContent = localize('steeringDivider', "Steering");
				label.title = localize('steeringDividerTooltip', "Steering message will be sent after the next tool call happens");
			}
		} else {
			label.textContent = localize('queuedDivider', "Queued");
			label.title = localize('queuedDividerTooltip', "Queued messages will be sent after the current request completes");
		}

		templateData.value.appendChild(dividerContent);
	}

	private renderDetail(element: IChatResponseViewModel, templateData: IChatListItemTemplate): void {
		dom.clearNode(templateData.detail);

		if (element.agentOrSlashCommandDetected) {
			const msg = element.slashCommand ? localize('usedAgentSlashCommand', "used {0} [[(rerun without)]]", `${chatSubcommandLeader}${element.slashCommand.name}`) : localize('usedAgent', "[[(rerun without)]]");
			dom.reset(templateData.detail, renderFormattedText(msg, {
				actionHandler: {
					disposables: templateData.elementDisposables,
					callback: (content) => {
						this._onDidClickRerunWithAgentOrCommandDetection.fire(element);
					},
				}
			}, $('span.agentOrSlashCommandDetected')));

		} else if (this.rendererOptions.renderStyle !== 'minimal' && !element.isComplete && !this.shouldRenderProgressAtBottomOfResponse()) {
			templateData.detail.textContent = localize('working', "Working");
		}
	}

	private isPersistentProgressEnabled(): boolean {
		return this.rendererOptions.renderStyle !== 'minimal'
			&& getConfiguredProgressAnimation(this.configService, this.logService) !== ChatProgressAnimation.Off;
	}

	/** The persistent progress verbosity setting, treating unknown values as the Compact default. */
	private getPersistentProgressVerbosity(): ChatProgressVerbosity {
		const verbosity = this.configService.getValue<ChatProgressVerbosity>(ChatConfiguration.PersistentProgressVerbosity);
		return verbosity === ChatProgressVerbosity.Verbose || verbosity === ChatProgressVerbosity.Conversation ? verbosity : ChatProgressVerbosity.Compact;
	}

	/** Whether persistent progress collapses reasoning and tool calls together into conversation sections. */
	private isConversationProgress(): boolean {
		return this.isPersistentProgressEnabled() && this.getPersistentProgressVerbosity() === ChatProgressVerbosity.Conversation;
	}

	private shouldRenderProgressAtBottomOfResponse(): boolean {
		return this.isPersistentProgressEnabled() || !!checkModeOption(this.delegate.currentChatMode(), this.rendererOptions.progressMessageAtBottomOfResponse);
	}

	private getCollapsedToolsMode(): CollapsedToolsDisplayMode {
		return this.isPersistentProgressEnabled() ? CollapsedToolsDisplayMode.Always : this.configService.getValue<CollapsedToolsDisplayMode>('chat.agent.thinking.collapsedTools');
	}

	private renderConfirmationAction(element: IChatRequestViewModel, templateData: IChatListItemTemplate) {
		dom.clearNode(templateData.detail);
		if (element.confirmation) {
			dom.append(templateData.detail, $('span.codicon.codicon-check', { 'aria-hidden': 'true' }));
			dom.append(templateData.detail, $('span.confirmation-text', undefined, localize('chatConfirmationAction', 'Selected "{0}"', element.confirmation)));
			templateData.header?.classList.remove('header-disabled');
			templateData.header?.classList.add('partially-disabled');
		}
	}

	private renderAvatar(element: ChatTreeItem, templateData: IChatListItemTemplate): void {
		if (isPendingDividerVM(element)) {
			return;
		}
		let icon: URI | ThemeIcon;
		if (isResponseVM(element)) {
			icon = this.rendererOptions.responseIdentity?.icon ?? this.getAgentIcon(element.agent?.metadata);
		} else if (isRequestVM(element)) {
			icon = element.avatarIcon ?? Codicon.account;
		} else {
			icon = Codicon.account;
		}
		if (icon instanceof URI) {
			const avatarIcon = dom.$<HTMLImageElement>('img.icon');
			avatarIcon.src = FileAccess.uriToBrowserUri(icon).toString(true);
			templateData.avatarContainer.replaceChildren(dom.$('.avatar', undefined, avatarIcon));
		} else {
			const avatarIcon = dom.$(ThemeIcon.asCSSSelector(templateData.rowContainer.classList.contains('interactive-item-compact') ? getCompactCodicon(icon) : icon));
			templateData.avatarContainer.replaceChildren(dom.$('.avatar.codicon-avatar', undefined, avatarIcon));
		}
	}

	private getAgentIcon(agent: IChatAgentMetadata | undefined): URI | ThemeIcon {
		if (agent?.themeIcon) {
			return agent.themeIcon;
		} else if (agent?.iconDark && isDark(this.themeService.getColorTheme().type)) {
			return agent.iconDark;
		} else if (agent?.icon) {
			return agent.icon;
		} else {
			return Codicon.chatSparkle;
		}
	}

	private renderChatResponseBasic(element: IChatResponseViewModel, index: number, templateData: IChatListItemTemplate) {
		templateData.rowContainer.classList.toggle('chat-response-loading', (isResponseVM(element) && !element.isComplete));

		this.finalizeCompletedResponseParts(element, templateData);

		const content: IChatRendererContent[] = [];
		const isFiltered = !!element.errorDetails?.responseIsFiltered;
		if (!isFiltered) {
			// Always add the references to avoid shifting the content parts when a reference is added, and having to re-diff all the content.
			// The part will hide itself if the list is empty.
			content.push({ kind: 'references', references: element.contentReferences });
			const responseContent = annotateSpecialMarkdownContent(element.response.value);
			content.push(...(element.isComplete ? orderCompletedResponseContent(responseContent) : responseContent));
			if (element.codeCitations.length) {
				content.push({ kind: 'codeCitations', citations: element.codeCitations });
			}
		}

		if (element.model.response === element.model.entireResponse && !element.isCanceled && element.errorDetails?.message && element.errorDetails.message !== canceledName) {
			content.push({ kind: 'errorDetails', errorDetails: element.errorDetails, isLast: getStickyScrollTargetItem(this.viewModel?.getItems() ?? []) === element });
		}

		const fileChangesSummaryPart = this.getChatFileChangesSummaryPart(element);
		if (fileChangesSummaryPart) {
			content.push(fileChangesSummaryPart);
		}

		const turnPillsPart = this.getChatTurnPillsPart(element);
		if (turnPillsPart) {
			content.push(turnPillsPart);
		}

		const workingProgress = this.shouldShowWorkingProgress(element, content, false, templateData);
		if (workingProgress) {
			content.push(workingProgress);
		}

		const diff = this.diff(templateData.renderedParts ?? [], content, element);
		this.renderChatContentDiff(diff, content, element, index, templateData);
		this.finalizeCompletedResponseParts(element, templateData);
	}

	private finalizeCompletedResponseParts(element: IChatResponseViewModel, templateData: IChatListItemTemplate): void {
		if (!element.isComplete && !element.isCanceled) {
			return;
		}
		const lastThinking = this.getLastThinkingPart(templateData.renderedParts);
		if (lastThinking?.domNode && lastThinking.getIsActive()) {
			if (lastThinking.isToolChain) {
				lastThinking.collapseContentWhenUnfocused();
			}
			lastThinking.finalizeTitleIfDefault();
			lastThinking.markAsInactive();
			if (templateData.renderedPersistentProgress) {
				this.deferProgressContent(lastThinking, templateData);
			}
		}
		this.finalizeAllSubagentParts(templateData, true);
	}

	private shouldShowWorkingProgress(element: IChatResponseViewModel, partsToRender: IChatRendererContent[], moreContentAvailable: boolean, templateData: IChatListItemTemplate): IChatWorkingProgress | undefined {
		if (this.rendererOptions.renderStyle === 'minimal') {
			return undefined;
		}

		if (element.isComplete) {
			return moreContentAvailable && this.isPersistentProgressEnabled()
				? templateData.renderedContent?.findLast(part => part.kind === 'working')
				: undefined;
		}

		if (this.isPersistentProgressEnabled()) {
			// Inline and pinned presentations share progress state, not the markdown reveal budget.
			const progressContent = this.isStickyProgressEnabled() ? annotateSpecialMarkdownContent(element.response.value) : partsToRender;
			return element.isCanceled ? undefined : this.getPersistentWorkingProgress(element, progressContent);
		}

		if (element.agentOrSlashCommandDetected || !checkModeOption(this.delegate.currentChatMode(), this.rendererOptions.progressMessageAtBottomOfResponse)) {
			return undefined;
		}

		// Legacy progress stays with the blocking plan review instead of adding a second row.
		if (partsToRender.some(part => part.kind === 'planReview' && !part.isUsed)) {
			return undefined;
		}

		if (endsWithActiveSubagentContent(partsToRender)) {
			return undefined;
		}

		// Subagent approvals are surfaced by their pill and the input carousel, including out-of-band requests.
		if (isResponseVM(element)) {
			const widget = this.getInputRequestWidget(element.sessionResource);
			if (widget?.inputPart.hasActiveToolConfirmationCarousel) {
				const nonSubagentConfirmationCount = this.getPendingToolConfirmationCount(partsToRender, false);
				if (nonSubagentConfirmationCount > 0) {
					return {
						kind: 'working',
						content: new MarkdownString().appendText(this.getConfirmationPendingLabel(nonSubagentConfirmationCount))
					};
				}
				return undefined;
			}
		}

		if (isWaitingForMcpServers(partsToRender)) {
			return undefined;
		}

		const workingParts = getWorkingProgressRelevantParts(partsToRender);
		const lastPart = findLastMeaningfulPart(workingParts);
		const endsWithCompletedQuestion = endsWithCompletedQuestionInteraction(workingParts);

		// Don't show working if a streaming tool invocation is already present
		if (workingParts.some(part => part.kind === 'toolInvocation' && IChatToolInvocation.isStreaming(part))) {
			return undefined;
		}

		// Don't show working spinner when there's an in-progress MCP tool - MCP tools have their own progress indicator
		if (workingParts.some(part => part.kind === 'toolInvocation' && !IChatToolInvocation.isComplete(part) && isMcpToolInvocation(part))) {
			return undefined;
		}

		// A trailing empty thinking marker ends the open thinking section, so the section's own
		// activity indicators no longer stand in for the response-level progress.
		const sectionFinished = isEmptyThinkingPart(workingParts.at(-1));
		const hasIncompleteTool = workingParts.some(part => part.kind === 'toolInvocation' && !IChatToolInvocation.isComplete(part));

		// never show working progress when there is an active thinking piece
		const lastThinking = this.getLastThinkingPart(templateData.renderedParts);
		if (lastThinking && !endsWithCompletedQuestion && !sectionFinished) {
			return undefined;
		}

		// Never show working when the last part is a tool invocation that is attached to thinking,
		// or *will be* attached to thinking during the upcoming render pass
		if (lastPart && (lastPart.kind === 'toolInvocation' || lastPart.kind === 'toolInvocationSerialized') && !sectionFinished) {
			if (lastPart.isAttachedToThinking) {
				return undefined;
			}

			const isEffectivelyHiddenToolInvocation = IChatToolInvocation.isEffectivelyHidden(lastPart);
			const collapsedToolsMode = this.configService.getValue<CollapsedToolsDisplayMode>('chat.agent.thinking.collapsedTools');
			if (!isEffectivelyHiddenToolInvocation && collapsedToolsMode !== CollapsedToolsDisplayMode.Off && this.shouldPinPart(lastPart, isResponseVM(element) ? element : undefined)) {
				return undefined;
			}
		}

		const hasRenderedThinkingPart = (templateData.renderedParts ?? []).some(part => part instanceof ChatThinkingContentPart);
		const hasEditPillMarkdown = workingParts.some(part => part.kind === 'markdownContent' && this.hasEditCodeblockUri(part));
		if (hasRenderedThinkingPart && hasEditPillMarkdown && !sectionFinished) {
			return undefined;
		}

		if (
			!lastPart ||
			lastPart.kind === 'references' ||
			(lastPart.kind === 'markdownContent' && !moreContentAvailable && this.hasBeenCaughtUpLongEnough(element)) ||
			((lastPart.kind === 'toolInvocation' || lastPart.kind === 'toolInvocationSerialized') && (IChatToolInvocation.isComplete(lastPart) || IChatToolInvocation.isEffectivelyHidden(lastPart))) ||
			((lastPart.kind === 'textEditGroup' || lastPart.kind === 'notebookEditGroup') && lastPart.done && !hasIncompleteTool) ||
			(lastPart.kind === 'externalEdit' && !hasIncompleteTool) ||
			(lastPart.kind === 'progressTask' && lastPart.deferred.isSettled) ||
			endsWithCompletedQuestion ||
			(sectionFinished && !hasIncompleteTool) ||
			lastPart.kind === 'mcpServersStarting' ||
			lastPart.kind === 'mcpAuthenticationRequired' ||
			lastPart.kind === 'mcpServersStartingSlow' ||
			lastPart.kind === 'disabledClaudeHooks' ||
			lastPart.kind === 'hook'
		) {
			return { kind: 'working' };
		}

		return undefined;
	}

	private getPersistentWorkingProgress(element: IChatResponseViewModel, partsToRender: readonly IChatRendererContent[]): IChatWorkingProgress {
		const pendingConfirmationCount = partsToRender.filter(part => {
			if (part.kind !== 'toolInvocation' || part.presentation === 'hidden') {
				return false;
			}
			const state = part.state.get().type;
			return state === IChatToolInvocation.StateKind.WaitingForConfirmation || state === IChatToolInvocation.StateKind.WaitingForPostApproval;
		}).length;
		const widget = this.getInputRequestWidget(element.sessionResource);
		const state = getPersistentProgressState(partsToRender, pendingConfirmationCount, !!widget?.inputPart.hasActiveToolConfirmationCarousel);
		switch (state) {
			case 'planReview':
				return {
					kind: 'working',
					content: new MarkdownString().appendText(localize('persistentProgress.planReviewRequired', "Plan review required")),
					isActive: true,
					announce: true,
				};
			case 'question':
				return {
					kind: 'working',
					content: new MarkdownString().appendText(localize('persistentProgress.waitingForResponse', "Waiting for your response")),
					isActive: true,
					announce: true,
				};
			case 'confirmation':
				return {
					kind: 'working',
					content: new MarkdownString().appendText(this.getConfirmationPendingLabel(Math.max(1, pendingConfirmationCount))),
					isActive: true,
					announce: true,
				};
			case 'imageGeneration':
				return {
					kind: 'working',
					imageGeneration: true,
					isActive: true,
					announce: 'polite',
					showDelayedProgressMessage: false,
				};
			case 'active': {
				const currentBackgroundActivity = this.persistentBackgroundActivityTracker.value?.getActivity(element) ?? getPersistentBackgroundActivity(partsToRender);
				const inheritedBackgroundActivity = this.persistentBackgroundActivityTracker.value?.getInheritedActivity(element)
					?? { activeSubagentCount: 0, activeBackgroundTerminalCount: 0 };
				const backgroundActivity = {
					activeSubagentCount: inheritedBackgroundActivity.activeSubagentCount + currentBackgroundActivity.activeSubagentCount,
					activeBackgroundTerminalCount: this.viewModel?.model.backgroundShellCount?.get() ?? inheritedBackgroundActivity.activeBackgroundTerminalCount + currentBackgroundActivity.activeBackgroundTerminalCount,
				};
				const activityLabel = getPersistentActivityLabel(partsToRender, undefined, backgroundActivity);
				const progressLabel = activityLabel ?? getTrailingProgressLabel(partsToRender);
				return {
					kind: 'working',
					content: progressLabel,
					isActive: true,
					announce: activityLabel ? 'polite' : false,
					progressStep: element.response.value.length,
					showDelayedProgressMessage: !activityLabel,
					backgroundActivity: backgroundActivity.activeSubagentCount > 0 || backgroundActivity.activeBackgroundTerminalCount > 0 ? {
						subagents: formatPersistentBackgroundActivityLabel({ ...backgroundActivity, activeBackgroundTerminalCount: 0 }),
						backgroundShells: formatPersistentBackgroundActivityLabel({ ...backgroundActivity, activeSubagentCount: 0 }),
					} : undefined,
				};
			}
		}
	}

	private getPendingToolConfirmationCount(parts: ReadonlyArray<IChatRendererContent | IChatProgressResponseContent>, includeSubagentConfirmations: boolean): number {
		return parts.filter(part => part.kind === 'toolInvocation' && isCarouselToolConfirmation(part) && isSubagentToolInvocation(part) === includeSubagentConfirmations).length;
	}

	private getConfirmationPendingLabel(count: number): string {
		return count === 1 ?
			localize('confirmationPending', "1 confirmation pending") :
			localize('confirmationsPending', "{0} confirmations pending", count);
	}

	private removeWorkingProgressContentPart(templateData: IChatListItemTemplate): void {
		const renderedParts = templateData.renderedParts;
		if (!renderedParts) {
			return;
		}

		for (let i = renderedParts.length - 1; i >= 0; i--) {
			const part = renderedParts[i];
			if (this.asWorkingProgressPart(part)) {
				part.dispose();
				part.domNode?.remove();
				renderedParts.splice(i, 1);
				this.fireItemHeightChange(templateData);
				return;
			}
		}
	}

	private updateWorkingProgressForBackgroundActivity(): void {
		this.updateStickyProgressContent();
		if (!this.isPersistentProgressEnabled()) {
			return;
		}
		for (const templateData of this.responseTemplateDataByRequestId.values()) {
			this.updateWorkingProgress(templateData);
		}
	}

	private updateWorkingProgress(templateData: IChatListItemTemplate): void {
		const originalElement = templateData.currentElement;
		if (!isResponseVM(originalElement) || this._store.isDisposed
			|| (this.isPersistentProgressEnabled() && (originalElement.isComplete || originalElement.isCanceled))
			|| this.pendingWorkingProgressUpdates.get(templateData)?.element === originalElement) {
			return;
		}

		// Coalesce tool autoruns without mutating renderedParts during renderChatContentDiff.
		const update = { element: originalElement };
		this.pendingWorkingProgressUpdates.set(templateData, update);
		queueMicrotask(() => {
			if (this.pendingWorkingProgressUpdates.get(templateData) !== update) {
				return;
			}
			this.pendingWorkingProgressUpdates.delete(templateData);
			if (this._store.isDisposed || templateData.currentElement !== originalElement) {
				return;
			}
			this.doUpdateWorkingProgress(templateData);
		});
	}

	private doUpdateWorkingProgress(templateData: IChatListItemTemplate): void {
		const element = templateData.currentElement;
		if (!isResponseVM(element)) {
			return;
		}

		const persistentProgress = this.isPersistentProgressEnabled();
		if (persistentProgress && (element.isComplete || element.isCanceled)) {
			return;
		}
		const workingProgressPart = this.getWorkingProgressContentPart(templateData);
		if (persistentProgress) {
			const progress = this.getPersistentWorkingProgress(element, annotateSpecialMarkdownContent(element.response.value));
			if (!workingProgressPart || workingProgressPart.updateWorkingContent(progress.content, progress.isActive, progress.announce, progress.progressStep, progress.showDelayedProgressMessage, progress.imageGeneration, progress.backgroundActivity)) {
				this.fireItemHeightChange(templateData);
			}
			return;
		}

		const pendingConfirmationCount = this.getPendingToolConfirmationCount(element.response.value, false);
		if (pendingConfirmationCount === 0) {
			this.removeWorkingProgressContentPart(templateData);
			return;
		}

		if (workingProgressPart) {
			workingProgressPart.updateWorkingContent(new MarkdownString().appendText(this.getConfirmationPendingLabel(pendingConfirmationCount)));
		}
	}

	private refreshProgressAfterInteraction(context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): void {
		this.updateStickyProgressContent();
		const element = context.element;
		const renderedParts = templateData.renderedParts;
		queueMicrotask(() => {
			if (!this.isPersistentProgressEnabled() || !isResponseVM(element) || element.isComplete || element.isCanceled) {
				return;
			}
			this.renderRowAgain(element, context.elementIndex, templateData, renderedParts);
		});
	}

	/** Renders the row of `element` in `templateData` again, where it still renders the parts `renderedParts` it rendered. */
	private renderRowAgain(element: IChatResponseViewModel, index: number, templateData: IChatListItemTemplate, renderedParts: IChatListItemTemplate['renderedParts']): void {
		if (this._store.isDisposed || templateData.currentElement !== element || templateData.renderedParts !== renderedParts) {
			return;
		}
		if (element.renderData) {
			this.doNextProgressiveRender(element, index, templateData, true);
		} else if (this.configService.getValue<boolean>(ChatConfiguration.IncrementalRendering)) {
			this.doIncrementalRender(element, index, templateData);
		} else {
			this.renderChatResponseBasic(element, index, templateData);
		}
		this.fireItemHeightChange(templateData);
	}

	private getWorkingProgressContentPart(templateData: IChatListItemTemplate): ChatWorkingProgressContentPart | undefined {
		const renderedParts = templateData.renderedParts;
		if (!renderedParts) {
			return undefined;
		}

		for (let i = renderedParts.length - 1; i >= 0; i--) {
			const part = renderedParts[i];
			const workingPart = this.asWorkingProgressPart(part);
			if (workingPart) {
				return workingPart;
			}
		}

		return undefined;
	}

	private asWorkingProgressPart(part: IChatContentPart | undefined): ChatWorkingProgressContentPart | undefined {
		return part instanceof ChatWorkingProgressAnchor ? part.part : part instanceof ChatWorkingProgressContentPart ? part : undefined;
	}

	private getWorkingProgressNode(template: IChatListItemTemplate): HTMLElement | undefined {
		return template.renderedParts?.findLast(part => !!this.asWorkingProgressPart(part))?.domNode;
	}

	/**
	 * Tool parts hosted by the confirmation carousel live in the input part, outside the response, so
	 * they must not carry persistent-progress presentation such as the gutter icon, and they render
	 * the confirmation that the transcript copy defers to them.
	 */
	private createCarouselToolPartFactory(context: IChatContentPartRenderContext, codeBlockStartIndex: number): (tool: IChatToolInvocation) => ChatToolInvocationPart {
		const carouselContext: IChatContentPartRenderContext = { ...context, suppressProgressShimmer: undefined, inToolConfirmationCarousel: true };
		return tool => this.instantiationService.createInstance(
			ChatToolInvocationPart, tool, carouselContext,
			this.chatContentMarkdownRenderer, this._contentReferencesListPool,
			this._toolEditorPool, () => this._currentLayoutWidth.get(),
			this._announcedToolProgressKeys,
			codeBlockStartIndex
		);
	}

	/** Whether the carousel above the input should host the tool's confirmation right now. */
	private shouldRouteConfirmationToCarousel(toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized, state?: IChatToolInvocation.State): boolean {
		return isCarouselToolConfirmation(toolInvocation, state) && !this.viewModel?.editing;
	}

	private createUpdateWorkingProgressOnConfirmationEnd(toolInvocation: IChatToolInvocation, templateData: IChatListItemTemplate): IDisposable | undefined {
		if (this.workingProgressConfirmationEndListeners.has(toolInvocation)) {
			return undefined;
		}

		this.workingProgressConfirmationEndListeners.add(toolInvocation);
		let wasWaitingForConfirmation = false;
		const disposable = autorun(reader => {
			const currentState = toolInvocation.state.read(reader);
			const isWaitingForConfirmation = currentState.type === IChatToolInvocation.StateKind.WaitingForConfirmation;
			if (wasWaitingForConfirmation && !isWaitingForConfirmation) {
				this.updateWorkingProgress(templateData);
				this.workingProgressConfirmationEndListeners.delete(toolInvocation);
				disposable.dispose();
			}
			wasWaitingForConfirmation = isWaitingForConfirmation;
		});

		return toDisposable(() => {
			this.workingProgressConfirmationEndListeners.delete(toolInvocation);
			disposable.dispose();
		});
	}

	private hasBeenCaughtUpLongEnough(element: IChatResponseViewModel): boolean {
		const lastRenderTime = element.renderData?.lastRenderTime;
		if (typeof lastRenderTime !== 'number' || lastRenderTime === 0) {
			return false;
		}
		return (Date.now() - lastRenderTime) >= WORKING_CAUGHT_UP_DEBOUNCE_MS;
	}

	/**
	 * Returns the last part that visually contributes to the response, skipping
	 * empty markdown placeholders.
	 */
	/**
	 * True while we have caught up to streamed markdown but are still within the
	 * {@link WORKING_CAUGHT_UP_DEBOUNCE_MS} window before the working indicator
	 * should appear. The progressive render loop keeps polling in this state so
	 * the indicator can still surface after a genuine pause, instead of being
	 * dropped when the loop would otherwise stop (the debounce itself avoids
	 * flicker during normal token streaming).
	 */
	private isWorkingProgressDebouncePending(element: IChatResponseViewModel, partsToRender: readonly IChatRendererContent[]): boolean {
		if (element.isComplete) {
			return false;
		}
		// The indicator is already showing, so there is nothing pending.
		if (partsToRender.some(part => part.kind === 'working')) {
			return false;
		}
		// Only the streamed-markdown "caught up" case is gated behind the debounce.
		return findLastMeaningfulPart(getWorkingProgressRelevantParts(partsToRender))?.kind === 'markdownContent' && !this.hasBeenCaughtUpLongEnough(element);
	}

	private getChatFileChangesSummaryPart(element: IChatResponseViewModel): IChatChangesSummaryPart | undefined {
		if (this.shouldShowPillsSummary(element) || !this.shouldShowFileChangesSummary(element)) {
			return undefined;
		}
		// Agent host sessions compute their per-turn changes server-side and
		// supply them via IChatResponseFileChangesService; the summary part
		// resolves them asynchronously and self-hides when the turn produced no
		// edits. Other sessions surface diff data through the chat editing
		// session, which only has data when the response carries text/notebook
		// edit groups — so skip the summary for those unless such a group is
		// present.
		const sessionType = getChatSessionType(element.sessionResource);
		if (!isAgentHostTarget(sessionType) &&
			!element.model.entireResponse.value.some(part => part.kind === 'textEditGroup' || part.kind === 'notebookEditGroup')) {
			return undefined;
		}

		return { kind: 'changesSummary', requestId: element.requestId, sessionResource: element.sessionResource };
	}

	private getChatTurnPillsPart(element: IChatResponseViewModel): IChatTurnPillsPart | undefined {
		// The turn status pills mirror the floating pills shown above the input
		// while the turn streams. They are opt-in per pill, only apply to agent
		// host sessions (which supply authoritative per-turn changes via
		// IChatResponseFileChangesService) and, like the pills above the input,
		// appear once the turn is complete.
		if (!this.shouldShowPillsSummary(element)) {
			return undefined;
		}
		return {
			kind: 'turnPills',
			requestId: element.requestId,
			sessionResource: element.sessionResource,
			isLastTurn: element.session.model.lastRequest?.id === element.requestId,
		};
	}

	private readonly requestDisclosureState = new WeakMap<IChatRequestViewModel, boolean>();

	private renderChatRequest(element: IChatRequestViewModel, index: number, templateData: IChatListItemTemplate) {
		templateData.stickyScrollSource = undefined;
		templateData.rowContainer.classList.toggle('chat-response-loading', false);
		templateData.rowContainer.classList.toggle('pending-request', !!element.pendingKind);
		templateData.rowContainer.classList.toggle('system-initiated-request', !!element.isSystemInitiated);
		templateData.rowContainer.classList.toggle('terminal-command-request', !element.isSystemInitiated && element.isTerminalCommand);

		// System-initiated requests render as compact progress-style messages
		if (element.isSystemInitiated) {
			this.renderSystemInitiatedRequest(element, templateData);
			return;
		}

		if (element.pendingKind && !element.isPendingRequestHandoff && this._pendingDragController) {
			templateData.rowContainer.dataset.pendingRequestId = element.id;
			templateData.rowContainer.dataset.pendingKind = element.pendingKind;

			const sameKindCount = (this.viewModel?.model.getPendingRequests() ?? []).filter(p => p.kind === element.pendingKind).length;
			if (sameKindCount > 1) {
				const handle = dom.$('.chat-pending-drag-handle' + ThemeIcon.asCSSSelector(Codicon.gripper));
				templateData.rowContainer.prepend(handle);
				templateData.dragHandle = handle;
				this._pendingDragController.attachDragHandle(element, handle, templateData.rowContainer, templateData.elementDisposables);
			}
		}

		const isStickyScrollRow = !!dom.findParentWithClass(templateData.rowContainer, 'monaco-tree-sticky-row');
		const isFirstRequest = this.viewModel?.model.getRequests()[0]?.id === element.id;
		const requestSummary = isFirstRequest && !element.confirmation && !element.pendingKind && this.viewModel?.editing?.id !== element.id
			? this.rendererOptions.firstRequestSummary
			: undefined;
		if (element.id === this.viewModel?.editing?.id && !isStickyScrollRow) {
			this._onDidRerender.fire(templateData);
		}

		const isAssistantSteer = isNextActionPredictionSteerMessage(element.agentHostMetadata);
		if (!element.isPendingRequestHandoff && !isAssistantSteer && this.configService.getValue<string>('chat.editRequests') !== 'none' && this.rendererOptions.editable) {
			templateData.elementDisposables.add(dom.addDisposableListener(templateData.rowContainer, dom.EventType.KEY_DOWN, e => {
				const ev = new StandardKeyboardEvent(e);
				if (ev.equals(KeyCode.Space) || ev.equals(KeyCode.Enter)) {
					if (this.viewModel?.editing?.id !== element.id) {
						ev.preventDefault();
						ev.stopPropagation();
						this._onDidClickRequest.fire(templateData);
					}
				}
			}));
		}

		let content: IChatRendererContent[] = [];
		// Attachments shown as pills inline with the request text are not repeated above it, except images:
		// a pill only refers to its image, while the thumbnail above shows that the image is attached.
		const inlineAttachments = this.getInlineRequestAttachments(element);
		const inlineAttachmentIds = new Set(Array.from(inlineAttachments.values(), attachment => attachment.id));
		const variables = inlineAttachmentIds.size ? element.variables.filter(variable => variable.kind === 'image' || !inlineAttachmentIds.has(variable.id)) : element.variables;
		const explicitFileOrImageVariables = variables.filter(isExplicitFileOrImageVariableEntry);
		const explicitImageVariables = explicitFileOrImageVariables.filter(variable => variable.kind === 'image');
		const explicitFileOrDirectoryVariables = variables.filter(variable => variable.kind === 'file' || variable.kind === 'directory' || isPasteVariableEntry(variable));
		const otherVariables = variables.filter(variable => !isExplicitFileOrImageVariableEntry(variable) && !isPasteVariableEntry(variable));
		const isStickyAndEditing = !element.confirmation && isStickyScrollRow && element.id === this.viewModel?.editing?.id;
		if (!element.confirmation && !isStickyAndEditing) {
			const requestMarkdown = isStickyScrollRow && requestSummary ? new MarkdownString(requestSummary) : this.getRequestMarkdown(element, explicitFileOrImageVariables, new Set(inlineAttachments.keys()));
			if (requestMarkdown) {
				content = [{ content: requestMarkdown, kind: 'markdownContent' }];
			}

			if (this.rendererOptions.renderStyle === 'minimal' && !element.isComplete) {
				templateData.value.classList.add('inline-progress');
				templateData.elementDisposables.add(toDisposable(() => templateData.value.classList.remove('inline-progress')));
				content.push({ content: new MarkdownString('<span></span>', { supportHtml: true }), kind: 'markdownContent' });
			} else {
				templateData.value.classList.remove('inline-progress');
			}
		}

		dom.clearNode(templateData.value);
		if (!isStickyScrollRow && (element.origin || isFirstRequest)) {
			const requestOriginPart = this.instantiationService.createInstance(ChatRequestOriginPart, element.sessionResource, element.origin);
			templateData.value.appendChild(requestOriginPart.domNode);
			templateData.elementDisposables.add(requestOriginPart);
		}
		if (!isStickyScrollRow && isAssistantSteer) {
			const label = dom.append(templateData.value, dom.$('.chat-request-steered-by-assistant'));
			dom.append(label, dom.$(`span${ThemeIcon.asCSSSelector(Codicon.sparkle)}`)).setAttribute('aria-hidden', 'true');
			dom.append(label, dom.$('span')).textContent = localize('chat.request.steeredByAssistant', "Steered by your assistant");
		}
		const parts: IChatContentPart[] = [];
		let hasRequestContent = !!requestSummary;
		if (!isStickyScrollRow) {
			const explicitImageAttachmentsPart = explicitImageVariables.length ? this.renderAttachments(explicitImageVariables, element.sessionResource, element.contentReferences, element.modelId, templateData, element.resolvedModelId) : undefined;
			if (explicitImageAttachmentsPart?.domNode) {
				explicitImageAttachmentsPart.domNode.classList.add('chat-request-attachment-cards', 'chat-request-image-attachments');
				templateData.value.appendChild(explicitImageAttachmentsPart.domNode);
				templateData.elementDisposables.add(explicitImageAttachmentsPart);
				hasRequestContent = true;
			}
			const explicitFileAttachmentsPart = explicitFileOrDirectoryVariables.length ? this.renderAttachments(explicitFileOrDirectoryVariables, element.sessionResource, element.contentReferences, element.modelId, templateData) : undefined;
			if (explicitFileAttachmentsPart?.domNode) {
				explicitFileAttachmentsPart.domNode.classList.add('chat-request-attachment-cards', 'chat-request-file-attachments');
				explicitFileAttachmentsPart.domNode.style.display = 'flex';
				explicitFileAttachmentsPart.domNode.style.flexDirection = 'column';
				explicitFileAttachmentsPart.domNode.style.alignItems = 'flex-end';
				explicitFileAttachmentsPart.domNode.style.flexWrap = 'nowrap';
				templateData.value.appendChild(explicitFileAttachmentsPart.domNode);
				templateData.elementDisposables.add(explicitFileAttachmentsPart);
				hasRequestContent = true;
			}
			if (otherVariables.length) {
				const otherAttachmentsPart = this.renderAttachments(otherVariables, element.sessionResource, element.contentReferences, element.modelId, templateData);
				if (otherAttachmentsPart.domNode) {
					templateData.value.appendChild(otherAttachmentsPart.domNode);
					hasRequestContent = true;
				}
				templateData.elementDisposables.add(otherAttachmentsPart);
			}
		}
		let contentContainer = templateData.value;
		if (requestSummary && !isStickyScrollRow) {
			const details = dom.append(contentContainer, dom.$<HTMLDetailsElement>('details.chat-request-disclosure'));
			const summary = dom.append(details, dom.$('summary', undefined, requestSummary));
			details.open = this.requestDisclosureState.get(element) ?? false;
			const updateExpansionState = () => {
				this.requestDisclosureState.set(element, details.open);
				summary.setAttribute('aria-expanded', String(details.open));
			};
			updateExpansionState();
			templateData.elementDisposables.add(dom.addDisposableListener(details, 'toggle', updateExpansionState));
			templateData.elementDisposables.add(dom.addDisposableListener(summary, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				if (keyboardEvent.equals(KeyCode.Enter) || keyboardEvent.equals(KeyCode.Space)) {
					event.stopPropagation();
				}
			}));
			templateData.elementDisposables.add(dom.addDisposableListener(summary, dom.EventType.CLICK, event => {
				event.preventDefault();
				event.stopPropagation();
				details.dispatchEvent(new CustomEvent(ChatCollapsibleContentPart.userToggleEvent, { bubbles: true }));
				details.open = !details.open;
				updateExpansionState();
			}));
			contentContainer = details;
			templateData.stickyScrollSource = summary;
		}

		if (isStickyAndEditing) {
			const store = new DisposableStore();
			templateData.elementDisposables.add(store);

			const editingText = this.delegate.getEditingValue?.() || '';
			const editingTextContent = dom.$('span', undefined, editingText);

			const container = dom.$('.rendered-markdown');
			const innerContent = dom.$('.chat-request-text');
			innerContent.classList.add('sticky-editing');
			innerContent.appendChild(editingTextContent);
			container.appendChild(innerContent);

			if (this.rendererOptions.renderStyle === 'minimal' && !element.isComplete) {
				templateData.value.classList.add('inline-progress');
				templateData.elementDisposables.add(toDisposable(() => templateData.value.classList.remove('inline-progress')));
				container.appendChild(dom.$('span'));
			} else {
				templateData.value.classList.remove('inline-progress');
			}

			container.tabIndex = 0;
			if (!element.isPendingRequestHandoff && !isAssistantSteer && this.configService.getValue<string>('chat.editRequests') === 'inline' && this.rendererOptions.editable) {
				container.classList.add('clickable');
				store.add(dom.addDisposableListener(container, dom.EventType.CLICK, (e: MouseEvent) => {
					if (this.viewModel?.editing?.id === element.id) {
						return;
					}

					const selection = dom.getWindow(templateData.rowContainer).getSelection();
					if (selection && !selection.isCollapsed && selection.toString().length > 0) {
						return;
					}

					e.preventDefault();
					e.stopPropagation();
					this._onDidClickRequest.fire(templateData);
				}));
				store.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), container, localize('requestMarkdownPartTitle', "Click to Edit"), { trapFocus: true }));
			}
			store.add(dom.addDisposableListener(container, dom.EventType.FOCUS, () => {
				this.hoverVisible(templateData.requestHover);
			}));
			store.add(dom.addDisposableListener(container, dom.EventType.BLUR, () => {
				this.hoverHidden(templateData.requestHover);
			}));

			contentContainer.appendChild(container);
			templateData.stickyScrollSource = container;
			const editingTextPart: IChatContentPart = {
				domNode: container,
				hasSameContent: other => other.kind === 'markdownContent',
				dispose: () => store.dispose(),
				addDisposable: disposable => store.add(disposable),
			};
			parts.push(editingTextPart);
		}

		let inlineSlashCommandRendered = false;
		let codeBlockStartIndex = 0;
		content.forEach((data, contentIndex) => {
			const context: IChatContentPartRenderContext = {
				element,
				readOnly: this.rendererOptions.readOnly,
				renderInputRequests: this.rendererOptions.renderInputRequests,
				focusInput: () => this.getFocusWidget(element.sessionResource)?.focusInput(),
				elementIndex: index,
				contentIndex: contentIndex,
				content: content,
				container: templateData.rowContainer,
				getOverlayClippingContainer: this.delegate.getOverlayClippingContainer,
				editorPool: this._editorPool,
				diffEditorPool: this._diffEditorPool,
				currentWidth: this._currentLayoutWidth,
				onDidChangeVisibility: this._onDidChangeVisibility.event,
				inlineTextModels: this._inlineTextModels,
				codeBlockStartIndex,
				treeStartIndex: 0, // no trees in requests
			};
			const newPart = this.renderChatContentPart(data, templateData, context);
			if (newPart) {
				if (data.kind === 'markdownContent' && newPart.domNode) {
					templateData.stickyScrollSource ??= newPart.domNode;
				}
				if (isStickyScrollRow && data.kind === 'markdownContent' && newPart.domNode) {
					const firstBlock = newPart.domNode.firstElementChild;
					newPart.domNode.classList.toggle('chat-request-has-more', !!firstBlock?.nextElementSibling);
				}

				if (!isStickyScrollRow
					&& this.rendererOptions.renderDetectedCommandsWithRequest
					&& !inlineSlashCommandRendered
					&& element.agentOrSlashCommandDetected && element.slashCommand
					&& data.kind === 'markdownContent' // TODO this is fishy but I didn't find a better way to render on the same inline as the MD request part
				) {
					if (newPart.domNode) {
						newPart.domNode.style.display = 'inline-flex';
					}
					const cmdPart = this.instantiationService.createInstance(ChatAgentCommandContentPart, element.slashCommand, () => this._onDidClickRerunWithAgentOrCommandDetection.fire({ sessionResource: element.sessionResource, requestId: element.id }));
					contentContainer.appendChild(cmdPart.domNode);
					parts.push(cmdPart);
					inlineSlashCommandRendered = true;
				}

				if (newPart.domNode && !newPart.domNode.parentElement) {
					contentContainer.appendChild(newPart.domNode);
				}
				parts.push(newPart);
				codeBlockStartIndex += newPart.codeblocks?.length ?? 0;
			}
		});

		if (templateData.renderedParts) {
			dispose(templateData.renderedParts);
		}
		templateData.renderedParts = parts;
		if (isStickyScrollRow && templateData.stickyScrollSource) {
			// Restore the cached width before the tree measures or paints the new sticky row.
			this.updateStickyScrollRequestWidth(element.id, templateData.stickyScrollSource);
		}
		if (isStickyScrollRow && this.stickyScrollTemplateDataByRequestId.get(element.id) !== templateData) {
			this.stickyScrollTemplateDataByRequestId.set(element.id, templateData);
			templateData.elementDisposables.add(toDisposable(() => {
				if (this.stickyScrollTemplateDataByRequestId.get(element.id) === templateData) {
					this.stickyScrollTemplateDataByRequestId.delete(element.id);
				}
			}));
		}
		const stickyScrollSourcePart = parts.find(part => part.domNode === templateData.stickyScrollSource);
		if (stickyScrollSourcePart?.addDisposable && templateData.stickyScrollSource?.classList.contains('clickable')) {
			stickyScrollSourcePart.addDisposable(this.registerSynchronizedRequestBubbleHover(element.id, templateData, templateData.stickyScrollSource));
		}

		hasRequestContent ||= parts.some(part => !!part.domNode);
		if (!isStickyScrollRow && !element.pendingKind && !element.confirmation && this.rendererOptions.renderStyle !== 'minimal' && hasRequestContent) {
			const timestamp = renderChatRequestTimestamp(templateData.requestTimestampContainer, element.requestTimestamp);
			if (timestamp?.hoverText) {
				templateData.elementDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), timestamp.element, timestamp.hoverText));
			} else if (timestamp) {
				let requestTimingBounds: DOMRect | undefined;
				templateData.elementDisposables.add(dom.addDisposableListener(timestamp.element, dom.EventType.MOUSE_OVER, e => {
					const target = dom.isHTMLElement(e.target) ? e.target.closest('.chat-request-relative') : undefined;
					if (!dom.isHTMLElement(target) || !timestamp.element.contains(target)) {
						return;
					}
					const bounds = target.getBoundingClientRect();
					requestTimingBounds = bounds;
					timestamp.element.classList.add('chat-request-flip-reset');
					timestamp.element.classList.remove('chat-request-flip-active');
					timestamp.element.classList.toggle('chat-request-flip-down', e.clientY < bounds.top + bounds.height / 2);
					void timestamp.element.offsetWidth;
					timestamp.element.classList.remove('chat-request-flip-reset');
					void timestamp.element.offsetWidth;
					timestamp.element.classList.add('chat-request-flip-active');
				}));
				templateData.elementDisposables.add(dom.addDisposableListener(timestamp.element, dom.EventType.MOUSE_MOVE, e => {
					if (requestTimingBounds && (e.clientX < requestTimingBounds.left || e.clientX > requestTimingBounds.right || e.clientY < requestTimingBounds.top || e.clientY > requestTimingBounds.bottom)) {
						requestTimingBounds = undefined;
						timestamp.element.classList.remove('chat-request-flip-active');
					}
				}));
				templateData.elementDisposables.add(dom.addDisposableListener(timestamp.element, dom.EventType.MOUSE_LEAVE, () => {
					requestTimingBounds = undefined;
					timestamp.element.classList.remove('chat-request-flip-active');
				}));
				templateData.elementDisposables.add(dom.addDisposableListener(timestamp.element, dom.EventType.FOCUS, () => {
					timestamp.element.classList.remove('chat-request-flip-active', 'chat-request-flip-down');
				}));
			}
		}
	}

	/**
	 * @param inlineAttachmentParts The parts of the request whose attachments are
	 * shown as pills inline with its text, see {@link getInlineRequestAttachments}.
	 */
	private getRequestMarkdown(element: IChatRequestViewModel, explicitFileOrImageVariables = element.variables.filter(isExplicitFileOrImageVariableEntry), inlineAttachmentParts?: ReadonlySet<number>): MarkdownString | undefined {
		const markdown = isChatFollowup(element.message)
			? new MarkdownString(element.message.message)
			: this.markdownDecorationsRenderer.convertParsedRequestToMarkdown(element.sessionResource, linkSessionMentions(this.getRenderedRequestMessage(element.message, element.variables), this._sessionLinkDetector), inlineAttachmentParts);
		const attachmentSummary = !element.messageText.trim() && !explicitFileOrImageVariables.length
			? getExplicitFileOrImageAttachmentSummary(element.variables)
			: undefined;
		return markdown.value.trim() ? markdown : attachmentSummary ? new MarkdownString(attachmentSummary) : undefined;
	}

	/**
	 * The message of a request as it is rendered. With inline attachments, a
	 * request whose history kept its text but not its references, as an agent
	 * host's history does, gets the mentions of its attachments back as
	 * references, which show as pills.
	 */
	private getRenderedRequestMessage(message: IParsedChatRequest, variables: readonly IChatRequestVariableEntry[]): IParsedChatRequest {
		return this.configService.getValue<boolean>(ChatConfiguration.InlineAttachmentsEnabled) ? recoverAttachmentMentions(message, variables) : message;
	}

	/**
	 * The attachments of a request that are shown as pills inline with its text
	 * when {@link ChatConfiguration.InlineAttachmentsEnabled} is enabled, by the
	 * index of the part of the request that stands for them.
	 */
	private getInlineRequestAttachments(element: IChatRequestViewModel): ReadonlyMap<number, IChatRequestVariableEntry> {
		if (isChatFollowup(element.message) || !this.configService.getValue<boolean>(ChatConfiguration.InlineAttachmentsEnabled)) {
			return new Map();
		}
		return getInlineRequestAttachments(this.getRenderedRequestMessage(element.message, element.variables).parts, element.variables, element.message.text);
	}

	private createInlineRequestAttachmentRenderer(element: IChatRequestViewModel): ChatInlineAttachmentRenderer | undefined {
		const attachments = this.getInlineRequestAttachments(element);
		if (!attachments.size) {
			return undefined;
		}
		return (partIndex, store) => {
			const attachment = attachments.get(partIndex);
			if (!attachment) {
				return undefined;
			}
			const part = store.add(this.instantiationService.createInstance(ChatAttachmentsContentPart, {
				variables: [attachment],
				sessionResource: element.sessionResource,
				contentReferences: element.contentReferences,
				modelId: element.modelId,
				resolvedModelId: element.resolvedModelId,
				domNode: dom.$('span.chat-attached-context.chat-request-inline-attachment'),
				hoverDelegate: this._requestAttachmentHoverDelegate,
			}));
			// Clicking the text of a request edits it, while clicking a pill is for the pill alone.
			if (part.domNode) {
				store.add(dom.addDisposableListener(part.domNode, dom.EventType.CLICK, e => e.stopPropagation()));
			}
			return part.domNode;
		};
	}

	private requestHasStickyScrollContent(element: IChatRequestViewModel): boolean {
		const isEditing = element.id === this.viewModel?.editing?.id;
		const editingValue = isEditing ? this.delegate.getEditingValue?.() ?? '' : undefined;
		const contentKey = isEditing ? `editing:${editingValue}` : element.dataId;
		const cached = this.stickyScrollRequestContentById.get(element.id);
		if (cached?.contentKey === contentKey) {
			return cached.hasContent;
		}

		const content = isEditing ? editingValue : this.getRequestMarkdown(element)?.value;
		const variables = element.variables;
		const hasContent = !!content?.trim();
		this.stickyScrollRequestContentById.set(element.id, { contentKey, content, variables, isEditing, hasContent });
		if (!cached || cached.content !== content || cached.variables !== variables || cached.isEditing !== isEditing) {
			this.stickyScrollSourceWidthRatioByRequestId.delete(element.id);
			this.stickyScrollSourceRangesByRequestId.delete(element.id);
		}
		return hasContent;
	}

	private updateStickyScrollSourceRange(element: IChatRequestViewModel, templateData: IChatListItemTemplate): boolean {
		// Returns whether a non-sticky source range changed; sticky row updates schedule their own refresh.
		if (!this.delegate.isStickyScrollEnabled()
			|| templateData.currentElement !== element) {
			return false;
		}

		const stickyScrollRow = dom.findParentWithClass(templateData.rowContainer, 'monaco-tree-sticky-row');
		const isStickyScrollRow = !!stickyScrollRow;
		const requestBubble = templateData.stickyScrollSource;
		if (!requestBubble?.textContent?.trim()) {
			this.rejectStickyScrollSourceRange(element.id, isStickyScrollRow);
			return false;
		}
		if (isStickyScrollRow && !templateData.rowContainer.isConnected) {
			templateData.elementDisposables.add(dom.scheduleAtNextAnimationFrame(dom.getWindow(templateData.rowContainer), () => {
				if (templateData.currentElement === element && templateData.rowContainer.isConnected) {
					this.updateStickyScrollSourceRange(element, templateData);
				}
			}));
			return false;
		}
		if (isStickyScrollRow) {
			this.updateStickyScrollRequestWidth(element.id, requestBubble);
		}

		const requestBounds = requestBubble.getBoundingClientRect();
		if (isStickyScrollRow) {
			const stickyRowBounds = stickyScrollRow.getBoundingClientRect();
			const visibleWidth = Math.min(requestBounds.right, stickyRowBounds.right) - Math.max(requestBounds.left, stickyRowBounds.left);
			const visibleHeight = Math.min(requestBounds.bottom, stickyRowBounds.bottom) - Math.max(requestBounds.top, stickyRowBounds.top);
			if (visibleHeight <= 0 || visibleWidth <= 0) {
				this.rejectStickyScrollSourceRange(element.id, true);
				return false;
			}

			const previousRange = this.stickyScrollSourceRangesByRequestId.get(element.id);
			const stickyNodeHeight = this.delegate.stickyScrollTopPadding + requestBounds.height;
			if (!previousRange || previousRange.stickyNodeHeight !== stickyNodeHeight) {
				this.stickyScrollSourceRangesByRequestId.set(element.id, {
					start: previousRange?.start ?? 0,
					end: previousRange?.end ?? this.delegate.stickyScrollTopPadding + requestBounds.height,
					stickyNodeHeight,
				});
				this.scheduleStickyScrollStateRefresh();
			}
			return false;
		}

		this.updateStickyScrollSourceWidthRatio(element.id, requestBubble, requestBounds.width);
		const rowBounds = templateData.rowContainer.getBoundingClientRect();
		const start = Math.max(0, requestBounds.top - rowBounds.top - this.delegate.stickyScrollTopPadding);
		const end = requestBounds.bottom - rowBounds.top;
		if (requestBounds.height <= 0 || end <= start) {
			return false;
		}

		const previousRange = this.stickyScrollSourceRangesByRequestId.get(element.id);
		this.stickyScrollSourceRangesByRequestId.set(element.id, { start, end, stickyNodeHeight: previousRange?.stickyNodeHeight });
		return previousRange?.start !== start || previousRange.end !== end;
	}

	private updateStickyScrollRequestWidth(requestId: string, requestBubble: HTMLElement): void {
		const widthRatio = this.stickyScrollSourceWidthRatioByRequestId.get(requestId);
		if (widthRatio !== undefined) {
			if (this.appliedStickyScrollWidthRatioByBubble.get(requestBubble) !== widthRatio) {
				requestBubble.style.boxSizing = 'border-box';
				requestBubble.style.width = `${widthRatio * 100}%`;
				requestBubble.style.maxWidth = 'none';
				this.appliedStickyScrollWidthRatioByBubble.set(requestBubble, widthRatio);
			}
		} else if (this.appliedStickyScrollWidthRatioByBubble.delete(requestBubble)) {
			requestBubble.style.removeProperty('box-sizing');
			requestBubble.style.removeProperty('width');
			requestBubble.style.removeProperty('max-width');
		}
	}

	private updateStickyScrollSourceWidthRatio(requestId: string, requestBubble: HTMLElement, requestWidth: number): void {
		const requestParentWidth = requestBubble.parentElement?.getBoundingClientRect().width;
		if (requestWidth > 0 && requestParentWidth && requestParentWidth > 0) {
			this.stickyScrollSourceWidthRatioByRequestId.set(requestId, requestWidth / requestParentWidth);
		} else {
			this.stickyScrollSourceWidthRatioByRequestId.delete(requestId);
		}
	}

	private registerSynchronizedRequestBubbleHover(requestId: string, templateData: IChatListItemTemplate, requestBubble: HTMLElement): IDisposable {
		const disposables = new DisposableStore();
		const setHovered = (hovered: boolean) => {
			if (hovered) {
				this.hoveredRequestBubbleByRequestId.set(requestId, requestBubble);
			} else if (this.hoveredRequestBubbleByRequestId.get(requestId) === requestBubble) {
				this.hoveredRequestBubbleByRequestId.delete(requestId);
			} else {
				return;
			}
			this.updateSynchronizedRequestBubbleHover(requestId);
		};
		disposables.add(dom.addDisposableListener(requestBubble, dom.EventType.MOUSE_ENTER, () => setHovered(true)));
		disposables.add(dom.addDisposableListener(requestBubble, dom.EventType.MOUSE_LEAVE, () => setHovered(false)));
		if (requestBubble.matches(':hover')) {
			setHovered(true);
		} else {
			this.updateSynchronizedRequestBubbleHover(requestId);
		}
		disposables.add(toDisposable(() => {
			setHovered(false);
			templateData.rowContainer.classList.remove('request-bubble-hovered');
		}));
		return disposables;
	}

	private updateSynchronizedRequestBubbleHover(requestId: string): void {
		const hovered = this.hoveredRequestBubbleByRequestId.has(requestId);
		this.templateDataByRequestId.get(requestId)?.rowContainer.classList.toggle('request-bubble-hovered', hovered);
		this.stickyScrollTemplateDataByRequestId.get(requestId)?.rowContainer.classList.toggle('request-bubble-hovered', hovered);
	}

	private rejectStickyScrollSourceRange(requestId: string, refreshStickyScroll: boolean): void {
		const alreadyRejected = this.stickyScrollSourceRangesByRequestId.get(requestId) === null;
		this.stickyScrollSourceRangesByRequestId.set(requestId, null);
		if (refreshStickyScroll && !alreadyRejected) {
			this.scheduleStickyScrollStateRefresh();
		}
	}

	/**
	 * Schedules the single per-frame sticky scroll source range pass. Measuring rows while they render
	 * would force a synchronous layout per row, so all reads are batched here after the writes. When
	 * `forceRefresh` is set, sticky scroll is refreshed even if no range changed. A pending pass is shared:
	 * requesting a forced refresh upgrades it instead of queueing a second pass.
	 */
	private scheduleStickyScrollSourceRangePass(forceRefresh: boolean): void {
		// A MutableDisposable assigned after disposal would not be cancelled, so late callers must not schedule.
		if (this._store.isDisposed || !this.delegate.isStickyScrollEnabled()) {
			return;
		}

		this.forceStickyScrollRefreshAfterPass ||= forceRefresh;
		if (this.pendingStickyScrollSourceRangePass.value) {
			return;
		}

		// Run in the current frame when already inside one, so a newly rendered row is not painted with an estimated range.
		// Passes requested by the pass itself (through the sticky refresh re-rendering rows) wait for the next frame,
		// otherwise an oscillating range would keep appending passes to the running frame.
		const schedule = this.runningStickyScrollSourceRangePass ? dom.scheduleAtNextAnimationFrame : dom.runAtThisOrScheduleAtNextAnimationFrame;
		this.pendingStickyScrollSourceRangePass.value = schedule(dom.getWindow(this.delegate.container), () => {
			this.pendingStickyScrollSourceRangePass.clear();
			const forceRefresh = this.forceStickyScrollRefreshAfterPass;
			this.forceStickyScrollRefreshAfterPass = false;

			this.runningStickyScrollSourceRangePass = true;
			try {
				// Apply the measured ranges in the same frame instead of queueing another frame.
				if (this.measureStickyScrollSourceRanges() || forceRefresh) {
					this.delegate.refreshStickyScroll();
				}
			} finally {
				this.runningStickyScrollSourceRangePass = false;
			}
		});
	}

	private scheduleStickyScrollStateRefresh(): void {
		if (this._store.isDisposed) {
			return;
		}
		this.pendingStickyScrollStateRefresh.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(this.delegate.container), () => {
			this.delegate.refreshStickyScroll();
		});
	}

	private renderSystemInitiatedRequest(element: IChatRequestViewModel, templateData: IChatListItemTemplate) {
		dom.clearNode(templateData.value);
		if (templateData.renderedParts) {
			dispose(templateData.renderedParts);
		}
		templateData.renderedParts = [];

		const artifactRequest = getArtifactRequestPresentation(element);
		if (artifactRequest) {
			const part = templateData.elementDisposables.add(this.instantiationService.createInstance(ChatArtifactActionContentPart, artifactRequest, element.messageText, element.requestTimestamp));
			templateData.value.appendChild(part.domNode);
			return;
		}

		// Agent Merge drives its turns with a machine-facing state block, which
		// gets summarized instead of being shown to the user verbatim.
		const agentMerge = getAgentMergeRequestSummary(element);
		if (agentMerge) {
			const agentMergePart = this.instantiationService.createInstance(ChatAgentMergeContentPart, agentMerge, element.sessionResource, this.chatContentMarkdownRenderer, element.requestTimestamp);
			templateData.elementDisposables.add(agentMergePart);
			templateData.value.appendChild(agentMergePart.domNode);
			return;
		}

		const label = stripSystemNotificationWrapper(element.systemInitiatedLabel ?? element.messageText);
		const notificationPart = this.instantiationService.createInstance(
			ChatSystemNotificationContentPart,
			{ kind: 'systemNotification', content: new MarkdownString(label) },
			this.chatContentMarkdownRenderer,
			{ parentSessionResource: element.sessionResource.toString() },
		);
		templateData.elementDisposables.add(notificationPart);
		templateData.value.appendChild(notificationPart.domNode);
	}

	/**
	 * Smooth streaming render path — event-driven, rAF-batched.
	 *
	 * Does a render pass that feeds the full content through
	 * `getNextProgressiveRenderContent` → `diff` → `renderChatContentDiff`,
	 * where the morpher intercepts markdown appends and schedules
	 * rAF-batched re-renders through the standard markdown pipeline.
	 *
	 * Called on every `renderElement` invocation (which fires each time
	 * the model changes). On completion/cancellation the morpher's
	 * content is already correctly rendered, so we do a final diff pass
	 * (not a destructive re-render) to finalize non-markdown parts like
	 * thinking indicators, error details, and code citations.
	 */
	private doIncrementalRender(element: IChatResponseViewModel, index: number, templateData: IChatListItemTemplate): void {
		if (!this._isVisible) {
			return;
		}

		// Always update the word buffer's reveal rate, including on the
		// completion pass so the buffer switches to a fast drain rate.
		const rate = this.getProgressiveRenderRate(element);
		this._updateMorpherRate(templateData, rate, element.isComplete || element.isCanceled);

		if (element.isCanceled || element.isComplete) {
			// The morpher has already rendered the markdown content
			// correctly through the standard pipeline. Clear renderData
			// and do a final diff pass to pick up non-markdown parts
			// (error details, code citations, thinking finalization)
			// without tearing down what the morpher built.
			element.renderData = undefined;
			templateData.rowContainer.classList.toggle('chat-response-loading', false);
			this.renderChatResponseBasic(element, index, templateData);
			return;
		}

		templateData.rowContainer.classList.toggle('chat-response-loading', true);

		const contentForThisTurn = this.getNextProgressiveRenderContent(element, templateData);
		const partsToRender = this.diff(templateData.renderedParts ?? [], contentForThisTurn.content, element);
		const contentIsAlreadyRendered = partsToRender.every(part => part === null);
		if (!contentIsAlreadyRendered) {
			this.renderChatContentDiff(partsToRender, contentForThisTurn.content, element, index, templateData);
		} else {
			this.remountRenderedParts(templateData);
		}
	}

	/**
	 * Notifies retained parts that their row is back in the DOM, and restores the code block
	 * registrations that `disposeElement` dropped while it was virtualized. Rendering a content diff
	 * already does both, so this only covers the progressive paths that skip it because nothing changed.
	 */
	private remountRenderedParts(templateData: IChatListItemTemplate): void {
		if (templateData.renderedPartsMounted || !templateData.renderedParts || !templateData.rowContainer.isConnected) {
			return;
		}

		templateData.renderedPartsMounted = true;
		for (const part of templateData.renderedParts) {
			if (part) {
				this.remountRenderedPart(part);
			}
		}
	}

	/**
	 * Re-applies a retained part's code block registrations and tells it that it was remounted, so
	 * code block navigation works as soon as the row is back rather than after the next re-render.
	 */
	private remountRenderedPart(part: IChatContentPart): void {
		this.codeBlockRegistrationsByPart.get(part)?.();
		part.onDidRemount?.();
	}

	/**
	 * Propagate the stream's word-rate estimate to any active morpher's
	 * word buffer so it reveals content at the model's speed.
	 */
	private _updateMorpherRate(templateData: IChatListItemTemplate, rate: number, isComplete: boolean): void {
		const renderedParts = templateData.renderedParts;
		if (!renderedParts) {
			return;
		}
		for (const part of renderedParts) {
			if (part instanceof ChatMarkdownContentPart) {
				part.updateStreamRate(rate, isComplete);
			}
		}
	}

	private logIncrementalRenderingTelemetry(): void {
		if (this._incrementalRenderingTelemetryLogged) {
			return;
		}
		this._incrementalRenderingTelemetryLogged = true;

		type IncrementalRenderingSettingsEvent = {
			animationStyle: string;
			buffering: string;
		};
		type IncrementalRenderingSettingsClassification = {
			animationStyle: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The animation style selected for incremental rendering.' };
			buffering: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The buffering mode selected for incremental rendering.' };
			owner: 'pwang347';
			comment: 'Tracks which incremental rendering settings are in use.';
		};
		this.telemetryService.publicLog2<IncrementalRenderingSettingsEvent, IncrementalRenderingSettingsClassification>('chatIncrementalRenderingSettings', {
			animationStyle: this.configService.getValue<string>(ChatConfiguration.IncrementalRenderingStyle) ?? 'none',
			buffering: this.configService.getValue<string>(ChatConfiguration.IncrementalRenderingBuffering) ?? 'word',
		});
	}

	/**
	 *	@returns true if progressive rendering should be considered complete- the element's data is fully rendered or the view is not visible
	 */
	private doNextProgressiveRender(element: IChatResponseViewModel, index: number, templateData: IChatListItemTemplate, isInRenderElement: boolean): boolean {
		if (!this._isVisible) {
			return true;
		}

		if (element.isCanceled) {
			this.traceLayout('doNextProgressiveRender', () => `canceled, index=${index}`, index);
			element.renderData = undefined;
			this.renderChatResponseBasic(element, index, templateData);
			return true;
		}

		templateData.rowContainer.classList.toggle('chat-response-loading', true);
		this.traceLayout('doNextProgressiveRender', () => `START progressive render, index=${index}`, index);
		const contentForThisTurn = this.getNextProgressiveRenderContent(element, templateData);
		if (element.isComplete && !contentForThisTurn.moreContentAvailable) {
			this.traceLayout('doNextProgressiveRender', () => `END progressive render, index=${index} and clearing renderData, response is complete`, index);
			element.renderData = undefined;
			this.renderChatResponseBasic(element, index, templateData);
			return true;
		}
		const partsToRender = this.diff(templateData.renderedParts ?? [], contentForThisTurn.content, element);

		const contentIsAlreadyRendered = partsToRender.every(part => part === null);
		if (contentIsAlreadyRendered) {
			if (!element.isComplete) {
				this.remountRenderedParts(templateData);
			}
			if (contentForThisTurn.moreContentAvailable) {
				// The content that we want to render in this turn is already rendered, but there is more content to render on the next tick
				this.traceLayout('doNextProgressiveRender', () => 'not rendering any new content this tick, but more available');
				return false;
			} else if (this.isWorkingProgressDebouncePending(element, contentForThisTurn.content)) {
				// Caught up to the streamed markdown, but still within the working
				// indicator debounce window. Keep the render loop alive so the
				// indicator can appear after a genuine pause instead of being dropped
				// when the loop would otherwise stop here.
				return false;
			} else {
				// Nothing new to render, stop rendering until next model update
				return true;
			}
		}

		// Do an actual progressive render
		this.traceLayout('doNextProgressiveRender', () => `doing progressive render, ${partsToRender.length} parts to render`);
		this.renderChatContentDiff(partsToRender, contentForThisTurn.content, element, index, templateData);

		return false;
	}

	private appendResponseContent(templateData: IChatListItemTemplate, node: HTMLElement | DocumentFragment, retainedProgress = this.isPersistentProgressEnabled() ? this.getWorkingProgressNode(templateData) : undefined): void {
		const pending = this.pendingProgressContent.get(templateData);
		if (pending) {
			pending.fragment.appendChild(node);
		} else {
			templateData.value.insertBefore(node, retainedProgress?.parentElement === templateData.value ? retainedProgress : null);
		}
	}

	hasPendingProgressContent(element: IChatResponseViewModel): boolean {
		for (const templateData of this.pendingProgressContent.keys()) {
			if (templateData.currentElement === element) {
				return true;
			}
		}
		return false;
	}

	private deferProgressContent(thinking: ChatThinkingContentPart, templateData: IChatListItemTemplate): void {
		if (this.pendingProgressContent.has(templateData)) {
			return;
		}
		const animation = thinking.getPendingCollapseAnimation();
		if (!animation) {
			return;
		}
		// Keep streaming updates off-DOM until the preceding preview has settled.
		const fragment = document.createDocumentFragment();
		const pending: IPendingProgressContent = Object.assign(toDisposable(() => fragment.replaceChildren()), { fragment });
		this.pendingProgressContent.set(templateData, pending);
		void this.finishProgressCollapse(templateData, pending, animation);
	}

	private async finishProgressCollapse(templateData: IChatListItemTemplate, pending: IPendingProgressContent, animation: Promise<void>): Promise<void> {
		try {
			await animation;
		} catch (error) {
			this.logService.error('ChatListItemRenderer: error waiting for progress collapse', error);
		}
		if (this.pendingProgressContent.get(templateData) !== pending || this._store.isDisposed) {
			return;
		}
		this.flushPendingProgressContent(templateData);
		if (templateData.rowContainer.isConnected) {
			this.fireItemHeightChange(templateData);
		}
		this.delegate.onDidFinishProgressCollapse?.();
	}

	private flushPendingProgressContent(templateData: IChatListItemTemplate): void {
		const pending = this.pendingProgressContent.get(templateData);
		if (!pending) {
			return;
		}
		this.pendingProgressContent.deleteAndLeak(templateData);
		try {
			const renderedParts = templateData.renderedParts ?? [];
			const pendingParts = renderedParts.filter(part => part?.domNode && pending.fragment.contains(part.domNode));
			const renderedNodes = new Set<Node>(coalesce(renderedParts.map(part => part?.domNode)));
			for (const [index, part] of renderedParts.entries()) {
				if (part?.domNode?.parentNode === pending.fragment) {
					const nodes = [part.domNode];
					// A promoted single tool precedes its retained group marker.
					let preceding = part.domNode.previousSibling;
					while (dom.isHTMLElement(preceding) && !renderedNodes.has(preceding)) {
						nodes.unshift(preceding);
						preceding = preceding.previousSibling;
					}
					for (const node of nodes) {
						this.insertRebuiltContentPart(node, index, templateData);
					}
				}
			}
			this.appendResponseContent(templateData, pending.fragment);
			if (templateData.rowContainer.isConnected) {
				for (const part of pendingParts) {
					this.remountRenderedPart(part);
				}
			} else {
				templateData.renderedPartsMounted = false;
			}
			const element = templateData.currentElement;
			if (isResponseVM(element)) {
				this.updateCompletedResponseDisclosure(element, templateData.renderedContent ?? [], templateData, templateData.wasResponseComplete === false && element.isComplete);
				templateData.wasResponseComplete = element.isComplete;
			}
		} finally {
			pending.dispose();
		}
	}

	private renderChatContentDiff(partsToRender: ReadonlyArray<IChatRendererContent | null>, contentForThisTurn: ReadonlyArray<IChatRendererContent>, element: IChatResponseViewModel, elementIndex: number, templateData: IChatListItemTemplate): void {
		const renderedParts = templateData.renderedParts ?? [];
		templateData.renderedParts = renderedParts;
		templateData.renderedContent = contentForThisTurn;
		const retainedProgress = this.isPersistentProgressEnabled() ? this.getWorkingProgressNode(templateData) : undefined;
		// Insert new content before the retained footer so its animation is never detached and restarted.
		const appendContent = (node: HTMLElement) => this.appendResponseContent(templateData, node, retainedProgress);
		const activeElement = dom.getActiveElement();
		const focusedContent = dom.isHTMLElement(activeElement) && templateData.value.contains(activeElement) ? activeElement : undefined;
		const invalidatedThinkingParts = new Map<ChatThinkingContentPart, { expanded: boolean; hadFocus: boolean; replacements: Set<ChatThinkingContentPart> }>();
		for (const [index, part] of partsToRender.entries()) {
			if (part && (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && isParentSubagentTool(part)) {
				const owner = this.getThinkingPartOwner(renderedParts[index]);
				if (owner && !invalidatedThinkingParts.has(owner)) {
					invalidatedThinkingParts.set(owner, { expanded: owner.expanded.get(), hadFocus: owner.domNode.contains(activeElement), replacements: new Set() });
				}
			}
		}
		const retainedToolParts = new DisposableMap<string, IDisposable>();
		const batchedSubagentParts = new Set<ChatSubagentContentPart>();
		let replacementFocusPart: ChatSubagentContentPart | undefined;
		let regroupedTool = false;
		const restoreRegroupedToolFocus = () => {
			if (regroupedTool && focusedContent?.isConnected && dom.getActiveElement() !== focusedContent) {
				focusedContent.focus({ preventScroll: true });
			}
		};
		let codeBlockStartIndex = 0;
		let treeStartIndex = 0;
		let displacedWorkingPart: IChatContentPart | undefined;
		const thinkingRenderPass: { endIndex: number; active: ChatThinkingContentPart[] } = { endIndex: 0, active: [] };
		const renderParts = () => partsToRender.forEach((partToRender, contentIndex) => {
			// Accumulate counts from the part that ended up at the previous index
			if (contentIndex > 0) {
				const prevPart = renderedParts[contentIndex - 1];
				if (prevPart) {
					codeBlockStartIndex += prevPart.codeblocks?.length ?? 0;
					if (prevPart instanceof ChatTreeContentPart) {
						treeStartIndex++;
					}
					if (prevPart instanceof ChatThinkingContentPart && prevPart.getIsActive()) {
						thinkingRenderPass.active.push(prevPart);
					}
				}
			}
			thinkingRenderPass.endIndex = contentIndex;

			const alreadyRenderedPart = templateData.renderedParts?.[contentIndex];
			if (partToRender?.kind === 'progressMessage' && alreadyRenderedPart instanceof ChatProgressContentPart
				&& alreadyRenderedPart.tryUpdateProgress(partToRender, contentForThisTurn.slice(contentIndex + 1), element)) {
				renderedParts[contentIndex] = alreadyRenderedPart;
				return;
			}
			const thinkingPartOwner = this.getThinkingPartOwner(alreadyRenderedPart);
			const rebuildThinkingGroup = thinkingPartOwner && invalidatedThinkingParts.get(thinkingPartOwner);
			if (rebuildThinkingGroup) {
				partToRender = contentForThisTurn[contentIndex];
			}

			if (!partToRender) {
				// null=no change
				if (!templateData.renderedPartsMounted && alreadyRenderedPart) {
					this.remountRenderedPart(alreadyRenderedPart);
				}
				return;
			}

			const pinToThinking = partToRender.kind === 'toolInvocation' || partToRender.kind === 'toolInvocationSerialized'
				? this.shouldGroupToolInvocation(contentForThisTurn, contentIndex, element)
				: this.shouldPinPart(partToRender, element);
			const toolPartToPreserve = this.isPersistentProgressEnabled() && pinToThinking
				&& alreadyRenderedPart instanceof ChatToolInvocationPart
				&& (partToRender.kind === 'toolInvocation' || partToRender.kind === 'toolInvocationSerialized')
				&& alreadyRenderedPart.toolCallId === partToRender.toolCallId
				? alreadyRenderedPart : undefined;

			if (this.isPersistentProgressEnabled() && partToRender.kind === 'working') {
				const retainedPart = displacedWorkingPart ?? alreadyRenderedPart;
				const workingPart = this.asWorkingProgressPart(retainedPart);
				if (retainedPart && workingPart) {
					if (alreadyRenderedPart && alreadyRenderedPart !== retainedPart) {
						alreadyRenderedPart.dispose();
						alreadyRenderedPart.domNode?.remove();
					}
					workingPart.updateWorkingContent(partToRender.content, partToRender.isActive, partToRender.announce, partToRender.progressStep, partToRender.showDelayedProgressMessage, partToRender.imageGeneration, partToRender.backgroundActivity);
					renderedParts[contentIndex] = retainedPart;
					displacedWorkingPart = undefined;
					return;
				}
			}

			if (partToRender.kind === 'working' && displacedWorkingPart?.hasSameContent(partToRender, contentForThisTurn.slice(contentIndex + 1), element)) {
				renderedParts[contentIndex] = displacedWorkingPart;
				displacedWorkingPart = undefined;
				return;
			}

			// keep existing thinking part instance during streaming and update it in place
			const workingPartToPreserve = this.asWorkingProgressPart(alreadyRenderedPart)
				&& partToRender.kind !== 'working'
				&& contentForThisTurn.slice(contentIndex + 1).some(part => part.kind === 'working')
				? alreadyRenderedPart : undefined;
			if (alreadyRenderedPart) {
				if (!rebuildThinkingGroup && partToRender.kind === 'thinking' && alreadyRenderedPart instanceof ChatThinkingContentPart && !alreadyRenderedPart.isToolChain) {
					if (!Array.isArray(partToRender.value)) {
						alreadyRenderedPart.updateThinking(partToRender);
					}
					renderedParts[contentIndex] = alreadyRenderedPart;
					return;
				} else if (!rebuildThinkingGroup && alreadyRenderedPart instanceof ChatThinkingContentPart
					&& (!this.isPersistentProgressEnabled() || (partToRender.kind !== 'working' && (this.isConversationProgress() || alreadyRenderedPart.isToolChain === (partToRender.kind !== 'thinking'))))
					&& pinToThinking) {
					// keep existing thinking part if we are pinning it (combining tool calls into it)
					renderedParts[contentIndex] = alreadyRenderedPart;
					return;
				}

				// Preserve rendered code blocks even when incremental streaming animations are disabled.
				if (partToRender.kind === 'markdownContent'
					&& alreadyRenderedPart instanceof ChatMarkdownContentPart
					&& !rebuildThinkingGroup
				) {
					if (alreadyRenderedPart.tryIncrementalUpdate(partToRender)) {
						renderedParts[contentIndex] = alreadyRenderedPart;
						if (!templateData.renderedPartsMounted) {
							this.remountRenderedPart(alreadyRenderedPart);
						}
						return;
					}
				}

				if (workingPartToPreserve) {
					displacedWorkingPart = workingPartToPreserve;
				} else if (toolPartToPreserve) {
					retainedToolParts.set(toolPartToPreserve.toolCallId, toolPartToPreserve);
					regroupedTool = true;
				} else {
					alreadyRenderedPart.dispose();
				}

				// Retire the subagent's previous edit revision before appending its replacement.
				const subagentEditItem = this.subagentEditItems.get(alreadyRenderedPart);
				if (subagentEditItem) {
					subagentEditItem.subagentPart.removeEditItemByPartId(subagentEditItem.partId);
				}

				// Replace old DOM from thinking wrapper to prevent accumulation
				// of duplicate entries when re-rendering pinned parts.
				if (alreadyRenderedPart.domNode) {
					const thinkingToolWrapper = dom.findParentWithClass(alreadyRenderedPart.domNode, 'chat-thinking-tool-wrapper');
					if (thinkingToolWrapper) {
						thinkingToolWrapper.replaceWith(alreadyRenderedPart.domNode);
					}
				}
			}

			const context: IChatContentPartRenderContext = {
				element,
				readOnly: this.rendererOptions.readOnly,
				renderInputRequests: this.rendererOptions.renderInputRequests,
				focusInput: () => this.getFocusWidget(element.sessionResource)?.focusInput(),
				elementIndex: elementIndex,
				content: contentForThisTurn,
				contentIndex: contentIndex,
				suppressProgressShimmer: this.isPersistentProgressEnabled() && this.rendererOptions.renderStyle !== 'minimal',
				registerThinkingTitle: (header, getRequest, acceptTitle, newlyCompleted) => this._thinkingTitles.register(header, getRequest, acceptTitle, newlyCompleted),
				isConversation: this.isConversationProgress(),
				progressMessageAction: this.rendererOptions.progressMessageAction,
				backgroundActivityPillSections: this.rendererOptions.backgroundActivityPillSections,
				onWillCollapse: this.delegate.preserveScrollPosition,
				container: templateData.rowContainer,
				getOverlayClippingContainer: this.delegate.getOverlayClippingContainer,
				editorPool: this._editorPool,
				diffEditorPool: this._diffEditorPool,
				currentWidth: this._currentLayoutWidth,
				onDidChangeVisibility: this._onDidChangeVisibility.event,
				inlineTextModels: this._inlineTextModels,
				codeBlockStartIndex,
				treeStartIndex,
			};

			const renderPart = () => {
				const newPart = this.renderChatContentPart(partToRender, templateData, context, batchedSubagentParts, retainedToolParts);
				if (newPart?.domNode) {
					// Lets a Copilot Fusion pass row tell its pass's output from the response's own parts that follow it.
					newPart.domNode.dataset.chatPartKind = partToRender.kind;
				}
				if (newPart && rebuildThinkingGroup) {
					const newThinkingOwner = this.getThinkingPartOwner(newPart);
					if (newThinkingOwner) {
						rebuildThinkingGroup.replacements.add(newThinkingOwner);
					}
					if (rebuildThinkingGroup.hadFocus && newPart instanceof ChatSubagentContentPart) {
						replacementFocusPart ??= newPart;
					}
				}
				return newPart;
			};

			// combine tool invocations into thinking part if needed. render the tool, but do not replace the working spinner with the new part's dom node since it is already inside the thinking part.
			const lastThinking = this.getLastThinkingPart(renderedParts, contentIndex);
			if (lastThinking && (partToRender.kind === 'toolInvocation' || partToRender.kind === 'toolInvocationSerialized' || partToRender.kind === 'markdownContent' || partToRender.kind === 'textEditGroup' || partToRender.kind === 'externalEdit' || partToRender.kind === 'hook') && pinToThinking) {
				if (alreadyRenderedPart instanceof ChatMarkdownContentPart) {
					lastThinking.removeEditPillByPartId(alreadyRenderedPart.codeblocksPartId);
				}

				const newPart = renderPart();
				if (newPart) {
					renderedParts[contentIndex] = newPart;
					// Collapsed mode can create a new group instead of appending to the preceding thinking part.
					if (newPart instanceof ChatThinkingContentPart && !newPart.domNode.parentElement) {
						if (this.pendingProgressContent.has(templateData)) {
							appendContent(newPart.domNode);
						} else if (alreadyRenderedPart?.domNode?.parentElement && (!rebuildThinkingGroup || templateData.value.contains(alreadyRenderedPart.domNode))) {
							alreadyRenderedPart.domNode.before(newPart.domNode);
						} else if (rebuildThinkingGroup) {
							this.insertRebuiltContentPart(newPart.domNode, contentIndex, templateData, retainedProgress);
						} else {
							appendContent(newPart.domNode);
						}
					}
					if (!toolPartToPreserve && (!this.isPersistentProgressEnabled() || !workingPartToPreserve)) {
						alreadyRenderedPart?.domNode?.remove();
					}
				}
				restoreRegroupedToolFocus();
				return;
			}

			const newPart = renderPart();
			if (newPart) {
				renderedParts[contentIndex] = newPart;
				// Maybe the part can't be rendered in this context, but this shouldn't really happen
				try {
					if (toolPartToPreserve && newPart.domNode) {
						this.insertRebuiltContentPart(newPart.domNode, contentIndex, templateData, retainedProgress);
						if (!newPart.domNode.contains(toolPartToPreserve.domNode)) {
							toolPartToPreserve.domNode.remove();
						}
					} else if (this.pendingProgressContent.has(templateData) && newPart.domNode && !newPart.domNode.parentElement) {
						appendContent(newPart.domNode);
						if (!workingPartToPreserve) {
							alreadyRenderedPart?.domNode?.remove();
						}
					} else if (alreadyRenderedPart?.domNode && (!rebuildThinkingGroup || templateData.value.contains(alreadyRenderedPart.domNode))) {
						if (newPart.domNode) {
							if (workingPartToPreserve) {
								alreadyRenderedPart.domNode.before(newPart.domNode);
							} else {
								alreadyRenderedPart.domNode.replaceWith(newPart.domNode);
							}
						} else {
							if (!workingPartToPreserve) {
								alreadyRenderedPart.domNode.remove();
							}
						}
					} else if (newPart.domNode && !newPart.domNode.parentElement) {
						// Only append if not already attached somewhere else (e.g. inside a thinking wrapper)
						if (rebuildThinkingGroup) {
							this.insertRebuiltContentPart(newPart.domNode, contentIndex, templateData, retainedProgress);
						} else {
							appendContent(newPart.domNode);
						}
					}

				} catch (err) {
					this.logService.error('ChatListItemRenderer#renderChatContentDiff: error replacing part', err);
				}
			} else if (!this.isPersistentProgressEnabled() || !workingPartToPreserve) {
				alreadyRenderedPart?.domNode?.remove();
			}
			restoreRegroupedToolFocus();
		});
		const previousThinkingRenderPass = this.thinkingRenderPasses.get(renderedParts);
		this.thinkingRenderPasses.set(renderedParts, thinkingRenderPass);
		try {
			if (invalidatedThinkingParts.size > 0) {
				for (const [index, content] of contentForThisTurn.entries()) {
					const owner = this.getThinkingPartOwner(renderedParts[index]);
					if (owner && invalidatedThinkingParts.has(owner) && !partsToRender[index] && (content.kind === 'toolInvocation' || content.kind === 'toolInvocationSerialized')) {
						const part = owner.detachToolPart(content.toolCallId);
						if (part) {
							retainedToolParts.set(content.toolCallId, part);
						}
					}
				}
			}
			renderParts();
			if (element.isComplete) {
				this.finalizeAllSubagentParts(templateData);
			}
			for (const { expanded, replacements } of invalidatedThinkingParts.values()) {
				for (const part of replacements) {
					if (expanded) {
						part.expandContent();
					} else {
						part.collapseContent();
					}
				}
			}
			if (replacementFocusPart || regroupedTool) {
				if (focusedContent?.isConnected) {
					if (dom.getActiveElement() !== focusedContent) {
						focusedContent.focus({ preventScroll: true });
					}
				} else {
					replacementFocusPart?.focus();
				}
			}
		} finally {
			if (previousThinkingRenderPass) {
				this.thinkingRenderPasses.set(renderedParts, previousThinkingRenderPass);
			} else {
				this.thinkingRenderPasses.delete(renderedParts);
			}
			retainedToolParts.dispose();
			for (const subagentPart of batchedSubagentParts) {
				try {
					subagentPart.endToolPresentationBatch();
				} catch (error) {
					this.logService.error('ChatListItemRenderer#renderChatContentDiff: error flushing subagent presentation', error);
				}
			}
		}
		displacedWorkingPart?.dispose();
		displacedWorkingPart?.domNode?.remove();

		// Delete previously rendered parts that are removed
		for (let i = partsToRender.length; i < renderedParts.length; i++) {
			const part = renderedParts[i];
			if (part) {
				part.dispose();
				part.domNode?.remove();
				delete renderedParts[i];
			}
		}

		if (!this.pendingProgressContent.has(templateData)) {
			const animateCollapse = templateData.wasResponseComplete === false && element.isComplete;
			this.updateCompletedResponseDisclosure(element, contentForThisTurn, templateData, animateCollapse);
			templateData.wasResponseComplete = element.isComplete;
		}
		this.scheduleStickyProgressUpdate();
	}

	private insertRebuiltContentPart(node: HTMLElement, contentIndex: number, templateData: IChatListItemTemplate, retainedProgress?: HTMLElement): void {
		const followingPart = templateData.renderedParts?.slice(contentIndex + 1)
			.find(part => part?.domNode && templateData.value.contains(part.domNode));
		let anchor = followingPart?.domNode;
		while (anchor?.parentElement && anchor.parentElement !== templateData.value) {
			anchor = anchor.parentElement;
		}
		this.appendResponseContent(templateData, node, anchor?.parentElement === templateData.value ? anchor : retainedProgress);
	}

	/** Marks where a completed Copilot Fusion response's answer starts, and its session outcomes, which pass rows never own. */
	private updateFusionPassOwnership(element: IChatResponseViewModel, content: ReadonlyArray<IChatRendererContent>, templateData: IChatListItemTemplate): void {
		const renderedParts = templateData.renderedParts ?? [];
		const passRows = renderedParts.filter((part): part is ChatFusionPassContentPart => part instanceof ChatFusionPassContentPart);
		const marked = this.fusionPassResponseNodes.get(templateData);
		if (!passRows.length && !marked) {
			return;
		}
		const getRoot = (index: number) => {
			let node = renderedParts[index]?.domNode;
			while (node?.parentElement && node.parentElement !== templateData.value && node.parentElement !== templateData.completedResponseDisclosure) {
				node = node.parentElement;
			}
			return node?.parentElement ? node : undefined;
		};
		const roles = new Map<HTMLElement, FusionPassResponseNodeRole>();
		content.forEach((part, index) => {
			const node = passRows.length && isSessionCreatedOutcomeTool(part) ? renderedParts[index]?.domNode : undefined;
			// Session tools are never grouped (`shouldPinPart`); one nested in a subagent's card stays with that handed-off pass.
			if (node && node === getRoot(index)) {
				roles.set(node, 'outcome');
			}
		});
		const answerStartIndex = passRows.length && element.isComplete ? getRenderedFinalResponseStartIndex(annotateSpecialMarkdownContent(element.response.value)) : undefined;
		const answerStart = answerStartIndex !== undefined && isFinalResponseRendered(content, answerStartIndex) ? getRoot(answerStartIndex) : undefined;
		if (answerStart) {
			roles.set(answerStart, 'answerStart');
		}
		// Nodes marked before may since have been replaced or removed; unmarking a detached node is harmless.
		for (const node of marked ?? []) {
			if (!roles.has(node)) {
				setFusionPassResponseNodeRole(node, undefined);
			}
		}
		for (const [node, role] of roles) {
			setFusionPassResponseNodeRole(node, role);
		}
		if (roles.size) {
			this.fusionPassResponseNodes.set(templateData, new Set(roles.keys()));
		} else {
			this.fusionPassResponseNodes.delete(templateData);
		}
		for (const row of passRows) {
			row.updateOwnedOutput(element.isComplete);
		}
	}

	private updateCompletedResponseDisclosure(element: IChatResponseViewModel, content: ReadonlyArray<IChatRendererContent>, templateData: IChatListItemTemplate, animateCollapse: boolean): void {
		if (this.pendingProgressContent.has(templateData)) {
			return;
		}
		// Every path that settles the rendered content, including a flush of held progress, marks the answer for pass rows first.
		this.updateFusionPassOwnership(element, content, templateData);
		const activeElement = dom.getActiveElement();
		const restoreSummaryFocus = templateData.completedResponseDisclosure?.firstElementChild?.contains(activeElement) ?? false;
		const focusedContent = dom.isHTMLElement(activeElement) && templateData.value.contains(activeElement) && !restoreSummaryFocus
			? activeElement
			: undefined;
		if (!element.isComplete || !this.configService.getValue<boolean>(ChatConfiguration.CollapseCompletedResponses)) {
			this.removeCompletedResponseDisclosure(templateData);
			templateData.completedResponseDisclosureOpen = undefined;
			return;
		}

		const finalResponseStartIndex = getRenderedFinalResponseStartIndex(annotateSpecialMarkdownContent(element.response.value));
		if (finalResponseStartIndex === undefined || !isFinalResponseRendered(content, finalResponseStartIndex) || finalResponseStartIndex === 0 || !content.slice(0, finalResponseStartIndex).some(part => part.kind !== 'references' || part.references.length > 0)) {
			this.removeCompletedResponseDisclosure(templateData);
			return;
		}
		const finalResponsePart = templateData.renderedParts?.[finalResponseStartIndex];
		// The preserved response can span several markdown parts, so wait for whichever is still revealing its text.
		const revealingPart = templateData.renderedParts?.slice(finalResponseStartIndex)
			.find((part): part is ChatMarkdownContentPart => part instanceof ChatMarkdownContentPart && !part.isRenderComplete);
		if (!(finalResponsePart instanceof ChatMarkdownContentPart) || revealingPart) {
			this.removeCompletedResponseDisclosure(templateData);
			if (revealingPart) {
				templateData.completedResponseDisclosureDisposables.add(Event.once(revealingPart.onDidFinishRendering)(() => {
					this.updateCompletedResponseDisclosure(element, content, templateData, false);
				}));
			}
			return;
		}

		const collapseEndIndex = getCompletedResponseCollapseEndIndex(content, finalResponseStartIndex);
		if (collapseEndIndex === 0) {
			this.removeCompletedResponseDisclosure(templateData);
			return;
		}
		const workspaceTransitionIndex = content.findIndex(part => part.kind === 'systemNotification' && part.presentation === 'workspaceTransition');
		const collapseStartIndex = workspaceTransitionIndex >= 0 && workspaceTransitionIndex < collapseEndIndex
			? workspaceTransitionIndex + 1
			: 0;

		const collapseEndNode = templateData.renderedParts?.[collapseEndIndex]?.domNode;
		if (!collapseEndNode) {
			this.removeCompletedResponseDisclosure(templateData);
			return;
		}
		// Warnings that opt in stay visible above the disclosure instead of being folded into the steps.
		const warningIndexes = new Set<number>();
		const warningNodes = new Set<Node>();
		for (let index = collapseStartIndex; index < collapseEndIndex; index++) {
			const part = content[index];
			const warningNode = part?.kind === 'warning' && part.keepVisibleWhenCollapsed ? templateData.renderedParts?.[index]?.domNode : undefined;
			if (warningNode && (warningNode.parentElement === templateData.value || warningNode.parentElement === templateData.completedResponseDisclosure)) {
				warningIndexes.add(index);
				warningNodes.add(warningNode);
			}
		}

		let existingDisclosure = templateData.completedResponseDisclosure;
		if (existingDisclosure?.contains(collapseEndNode)) {
			this.removeCompletedResponseDisclosure(templateData);
			existingDisclosure = undefined;
		}

		let collapseEndRoot = collapseEndNode;
		while (collapseEndRoot.parentElement && collapseEndRoot.parentElement !== templateData.value) {
			collapseEndRoot = collapseEndRoot.parentElement;
		}
		if (collapseEndRoot.parentElement !== templateData.value) {
			this.removeCompletedResponseDisclosure(templateData);
			return;
		}

		if (existingDisclosure
			&& templateData.completedResponseCollapseStartIndex === collapseStartIndex
			&& templateData.completedResponseCollapseEndIndex === collapseEndIndex
			&& existingDisclosure.nextSibling === collapseEndRoot
			&& templateData.renderedParts?.slice(collapseStartIndex, collapseEndIndex).every((part, offset) => !part?.domNode || isKeptVisiblePart(part) || existingDisclosure.contains(part.domNode) !== warningIndexes.has(collapseStartIndex + offset))
			// Chain rows can be removed after completion (hidden tools flush on the next frame), so the
			// label must follow the rows that are actually left.
			&& getVisibleCompletedResponseItemCount(Array.from(existingDisclosure.children).filter(child => child.tagName !== 'SUMMARY')) === templateData.completedResponseStepCount
		) {
			return;
		}

		this.removeCompletedResponseDisclosure(templateData);
		const valueChildren = Array.from(templateData.value.childNodes);
		const collapseEndChildIndex = valueChildren.indexOf(collapseEndRoot);
		let collapseStartChildIndex = 0;
		const workspaceTransitionNode = workspaceTransitionIndex >= 0 ? templateData.renderedParts?.[workspaceTransitionIndex]?.domNode : undefined;
		if (workspaceTransitionNode) {
			let workspaceTransitionRoot = workspaceTransitionNode;
			while (workspaceTransitionRoot.parentElement && workspaceTransitionRoot.parentElement !== templateData.value) {
				workspaceTransitionRoot = workspaceTransitionRoot.parentElement;
			}
			const workspaceTransitionChildIndex = valueChildren.indexOf(workspaceTransitionRoot);
			if (workspaceTransitionChildIndex >= 0 && workspaceTransitionChildIndex < collapseEndChildIndex) {
				collapseStartChildIndex = workspaceTransitionChildIndex + 1;
			}
		}
		// Router lines and router notices stay visible above the disclosure, wherever the live turn drew them.
		const keepVisible = new Set<Node>();
		templateData.renderedParts?.forEach(part => {
			let node = isKeptVisiblePart(part) ? part.domNode : undefined;
			while (node?.parentElement && node.parentElement !== templateData.value) {
				node = node.parentElement;
			}
			if (node) {
				keepVisible.add(node);
			}
		});
		const nodesToCollapse = valueChildren.slice(collapseStartChildIndex, collapseEndChildIndex).filter(node => !warningNodes.has(node) && !keepVisible.has(node));
		const stepCount = getVisibleCompletedResponseItemCount(nodesToCollapse);
		if (stepCount < 2) {
			const nextPart = templateData.renderedParts?.[collapseEndIndex];
			if (restoreSummaryFocus && nextPart instanceof ChatSubagentContentPart) {
				nextPart.focus();
			}
			return;
		}

		const details = document.createElement('details');
		details.classList.add('completed-response-disclosure');
		// Conversation progress discloses the steps like one of its sections, with the chevron leading the label.
		const leadingChevron = templateData.renderedProgressVerbosity === ChatProgressVerbosity.Conversation;
		details.classList.toggle('completed-response-conversation', leadingChevron);
		const summary = details.appendChild(document.createElement('summary'));
		summary.classList.add('completed-response-summary', 'chat-used-context-label');
		const button = summary.appendChild($('span.monaco-button.monaco-text-button.monaco-icon-button'));
		const label = $('span.monaco-button-mdlabel');
		const chevron = $('span.chat-collapsible-hover-chevron', { 'aria-hidden': 'true' });
		chevron.classList.add(...ThemeIcon.asClassNameArray(Codicon.chevronRightCompact));
		button.append(...(leadingChevron ? [chevron, label] : [label, chevron]));
		const disclosureLabel = formatCompletedResponseDisclosureLabel(stepCount, element.model.elapsedMs);
		label.textContent = disclosureLabel;
		templateData.completedResponseDisclosureDisposables.add(this.hoverService.setupDelayedHover(label, { content: disclosureLabel }));

		if (templateData.renderedPersistentProgress) {
			const diffButton = templateData.completedResponseDisclosureDisposables.add(new MutableDisposable<ChatEditStatsButton>());
			const diffSources = this.getCompletedResponseDiffSources(templateData.renderedParts?.slice(collapseStartIndex, collapseEndIndex) ?? []);
			templateData.completedResponseDisclosureDisposables.add(autorun(reader => {
				const diff = aggregateChatEditDiffs(diffSources.map(source => source.read(reader)));
				const hasChanges = (diff.added > 0 || diff.removed > 0) && diff.resources.length > 0;
				summary.classList.toggle('chat-completed-response-with-edits', hasChanges);
				if (hasChanges) {
					if (!diffButton.value) {
						diffButton.value = this.instantiationService.createInstance(ChatEditStatsButton, summary, localize('chat.completedResponse.changes.title', "Response File Changes"), 'chat-edit-stats');
						if (!leadingChevron) {
							summary.appendChild(chevron);
						}
					}
					diffButton.value.setDiff(diff);
					summary.setAttribute('aria-label', localize('chat.completedResponse.withEdits', "{0}, {1} lines added, {2} lines deleted", disclosureLabel, diff.added, diff.removed));
				} else {
					const restoreFocus = diffButton.value?.element.contains(dom.getActiveElement());
					diffButton.clear();
					if (!leadingChevron) {
						button.appendChild(chevron);
					}
					summary.removeAttribute('aria-label');
					if (restoreFocus) {
						summary.focus({ preventScroll: true });
					}
				}
			}));
		}

		const keepOpenForFocus = !!focusedContent && nodesToCollapse.some(node => node.contains(focusedContent));
		const shouldAnimateInitialCollapse = animateCollapse
			&& !keepOpenForFocus
			&& !this.accessibilityService.isMotionReduced()
			&& templateData.completedResponseDisclosureOpen === undefined;
		if (keepOpenForFocus) {
			templateData.completedResponseDisclosureOpen = true;
		}
		details.open = templateData.completedResponseDisclosureOpen ?? shouldAnimateInitialCollapse;
		const updateExpansionState = () => {
			summary.setAttribute('aria-expanded', String(details.open));
			chevron.classList.toggle('expanded', details.open);
		};
		updateExpansionState();

		templateData.value.insertBefore(details, collapseEndRoot);
		details.append(...nodesToCollapse);
		templateData.completedResponseDisclosure = details;
		templateData.completedResponseCollapseStartIndex = collapseStartIndex;
		templateData.completedResponseCollapseEndIndex = collapseEndIndex;
		templateData.completedResponseStepCount = stepCount;
		if (restoreSummaryFocus) {
			summary.focus({ preventScroll: true });
		} else if (focusedContent?.isConnected) {
			focusedContent.focus({ preventScroll: true });
		}
		templateData.completedResponseDisclosureDisposables.add(dom.addDisposableListener(details, 'toggle', () => {
			templateData.completedResponseDisclosureOpen = details.open;
			updateExpansionState();
		}));

		// Unlike the `ChatCollapsibleContentPart`-based collapsibles, this disclosure is a plain
		// `<details>` built here, so it has to announce user toggles itself. Without the
		// announcement `ChatListWidget` treats the expansion like streamed content and auto-scrolls
		// to the new end of the transcript, which pushes the summary off the top of the viewport
		// instead of keeping it anchored and growing downwards.
		templateData.completedResponseDisclosureDisposables.add(dom.addDisposableListener(summary, dom.EventType.CLICK, () => {
			details.dispatchEvent(new CustomEvent(ChatCollapsibleContentPart.userToggleEvent, { bubbles: true }));
		}));

		if (shouldAnimateInitialCollapse) {
			const targetWindow = dom.getWindow(details);
			const animationFrame = targetWindow.requestAnimationFrame(() => {
				if (templateData.completedResponseDisclosure === details && details.open) {
					details.open = false;
				}
			});
			templateData.completedResponseDisclosureDisposables.add(toDisposable(() => targetWindow.cancelAnimationFrame(animationFrame)));
		}
	}

	/**
	 * Every part inside a completed response's collapsed range that contributes file edits, each
	 * exactly once: grouped items are represented by the chain or subagent that owns them, which
	 * can appear at several indices when hooks or tools were appended to it.
	 */
	private getCompletedResponseDiffSources(parts: ReadonlyArray<IChatContentPart | undefined>): IObservable<IChatContentPartDiffData>[] {
		const sources = new Map<IChatContentPart, IObservable<IChatContentPartDiffData>>();
		const emptyDiff: IChatContentPartDiffData = { added: 0, removed: 0, resources: [] };
		for (const part of parts) {
			if (!part || sources.has(part)) {
				continue;
			}
			if (part instanceof ChatThinkingContentPart || part instanceof ChatSubagentContentPart) {
				sources.set(part, part.diffData);
			} else if ((part instanceof ChatMarkdownContentPart || part instanceof ChatExternalEditContentPart) && !this.thinkingPartOwners.has(part)) {
				sources.set(part, observableFromEvent(this, part.onDidChangeDiff, () => part.diffData ?? emptyDiff));
			}
		}
		return [...sources.values()];
	}

	private removeCompletedResponseDisclosure(templateData: IChatListItemTemplate): void {
		templateData.completedResponseDisclosureDisposables.clear();
		const details = templateData.completedResponseDisclosure;
		if (!details) {
			return;
		}

		const activeElement = dom.getActiveElement();
		const focusedContent = dom.isHTMLElement(activeElement) && details.contains(activeElement) && !details.firstElementChild?.contains(activeElement)
			? activeElement
			: undefined;
		while (details.childNodes.length > 1) {
			details.before(details.childNodes[1]);
		}
		details.remove();
		if (focusedContent?.isConnected) {
			focusedContent.focus({ preventScroll: true });
		}
		templateData.completedResponseDisclosure = undefined;
		templateData.completedResponseCollapseStartIndex = undefined;
		templateData.completedResponseCollapseEndIndex = undefined;
		templateData.completedResponseStepCount = undefined;
	}

	/**
	 * Returns all content parts that should be rendered, and trimmed markdown content. We will diff this with the current rendered set.
	 */
	private getNextProgressiveRenderContent(element: IChatResponseViewModel, templateData: IChatListItemTemplate): { content: IChatRendererContent[]; moreContentAvailable: boolean } {
		const data = this.getDataForProgressiveRender(element);

		// When incremental rendering is enabled, skip word-counting for markdown.
		// The morpher's own buffer + rAF loop is the sole rate limiter.
		const incrementalRendering = this.configService.getValue<boolean>(ChatConfiguration.IncrementalRendering) === true;

		const responseContent = annotateSpecialMarkdownContent(element.response.value);
		const renderableResponse = element.isComplete ? orderCompletedResponseContent(responseContent) : responseContent;

		this.traceLayout('getNextProgressiveRenderContent', () => `Want to render ${data.numWordsToRender} at ${data.rate} words/s, counting...`);
		let numNeededWords = data.numWordsToRender;
		const partsToRender: IChatRendererContent[] = [];

		// Always add the references to avoid shifting the content parts when a reference is added, and having to re-diff all the content.
		// The part will hide itself if the list is empty.
		partsToRender.push({ kind: 'references', references: element.contentReferences });

		let moreContentAvailable = false;
		for (let i = 0; i < renderableResponse.length; i++) {
			const part = renderableResponse[i];
			if (part.kind === 'markdownContent' && !incrementalRendering) {
				const wordCountResult = getNWords(part.content.value, numNeededWords);
				this.traceLayout('getNextProgressiveRenderContent', () => `  Chunk ${i}: Want to render ${numNeededWords} words and found ${wordCountResult.returnedWordCount} words. Total words in chunk: ${wordCountResult.totalWordCount}`);
				numNeededWords -= wordCountResult.returnedWordCount;

				if (wordCountResult.isFullString) {
					partsToRender.push(part);

					// Consumed full markdown chunk- need to ensure that all following non-markdown parts are rendered
					for (const nextPart of renderableResponse.slice(i + 1)) {
						if (nextPart.kind !== 'markdownContent') {
							i++;
							partsToRender.push(nextPart);
						} else {
							break;
						}
					}
				} else {
					// Only taking part of this markdown part
					moreContentAvailable = true;
					const previousPart = templateData.renderedContent?.[partsToRender.length];
					// Word counting can omit a closing fence that was already rendered before the next words arrived.
					const value = previousPart?.kind === 'markdownContent'
						&& previousPart.content.value.length > wordCountResult.value.length
						&& part.content.value.startsWith(previousPart.content.value)
						? previousPart.content.value
						: wordCountResult.value;
					partsToRender.push({ ...part, content: new MarkdownString(value, part.content) });
				}

				if (numNeededWords <= 0) {
					// Collected all words and following non-markdown parts if needed, done
					if (renderableResponse.slice(i + 1).some(part => part.kind === 'markdownContent')) {
						moreContentAvailable = true;
					}
					break;
				}
			} else {
				partsToRender.push(part);
			}
		}

		const lastWordCount = element.contentUpdateTimings?.lastWordCount ?? 0;
		const newRenderedWordCount = data.numWordsToRender - numNeededWords;
		const bufferWords = lastWordCount - newRenderedWordCount;
		this.traceLayout('getNextProgressiveRenderContent', () => `Want to render ${data.numWordsToRender} words. Rendering ${newRenderedWordCount} words. Buffer: ${bufferWords} words`);
		if (newRenderedWordCount > 0 && newRenderedWordCount !== element.renderData?.renderedWordCount) {
			// Only update lastRenderTime when we actually render new content
			element.renderData = { lastRenderTime: Date.now(), renderedWordCount: newRenderedWordCount, renderedParts: partsToRender };
		}

		const workingProgress = this.shouldShowWorkingProgress(element, partsToRender, moreContentAvailable, templateData);
		if (workingProgress) {
			partsToRender.push(workingProgress);
		}

		const fileChangesSummaryPart = this.getChatFileChangesSummaryPart(element);
		if (fileChangesSummaryPart) {
			partsToRender.push(fileChangesSummaryPart);
		}

		const turnPillsPart = this.getChatTurnPillsPart(element);
		if (turnPillsPart) {
			partsToRender.push(turnPillsPart);
		}

		return { content: partsToRender, moreContentAvailable };
	}

	private shouldShowFileChangesSummary(element: IChatResponseViewModel): boolean {
		// Only show file changes summary for local sessions - background sessions already have their own file changes part
		const sessionType = getChatSessionType(element.sessionResource);
		const isLocalSession = sessionType === localChatSessionType || isAgentHostTarget(sessionType);
		return shouldShowFileChangesSummaryForSettings(
			element.isComplete,
			isLocalSession,
			this.configService.getValue<boolean>('chat.checkpoints.showFileChanges'),
		);
	}

	private shouldShowPillsSummary(element: IChatResponseViewModel): boolean {
		return shouldShowTurnPillsSummary(
			element.isComplete,
			isAgentHostTarget(getChatSessionType(element.sessionResource)),
		);
	}

	private getDataForProgressiveRender(element: IChatResponseViewModel) {
		const hasMarkdownParts = element.response.value.some(part => part.kind === 'markdownContent' && part.content.value.trim().length > 0);
		if (shouldRenderInitialProgressiveContentImmediately(element.isComplete, hasMarkdownParts, element.renderData !== undefined)) {
			/**
			 * None of the markdown in the ongoing response has been rendered yet,
			 * so we should render all existing parts without animation.
			 */
			return {
				numWordsToRender: Number.MAX_SAFE_INTEGER,
				rate: Number.MAX_SAFE_INTEGER
			};
		}

		const renderData = element.renderData ?? { lastRenderTime: 0, renderedWordCount: 0 };

		const rate = this.getProgressiveRenderRate(element);
		const numWordsToRender = renderData.lastRenderTime === 0 ?
			1 :
			renderData.renderedWordCount +
			// Additional words to render beyond what's already rendered
			Math.floor((Date.now() - renderData.lastRenderTime) / 1000 * rate);

		return {
			numWordsToRender,
			rate
		};
	}

	private diff(renderedParts: ReadonlyArray<IChatContentPart>, contentToRender: ReadonlyArray<IChatRendererContent>, element: ChatTreeItem): ReadonlyArray<IChatRendererContent | null> {
		const diff: (IChatRendererContent | null)[] = [];
		const imageContent = isResponseVM(element) ? element.response.value : contentToRender;
		for (let i = 0; i < contentToRender.length; i++) {
			const content = contentToRender[i];
			const renderedPart = renderedParts[i];
			if (content.kind === 'thinking') {
				this.getThinkingPartOwner(renderedPart)?.updateReasoningTiming(content);
			}
			const promotesStandaloneTool = (content.kind === 'toolInvocation' || content.kind === 'toolInvocationSerialized')
				&& (isParentSubagentTool(content) || isImageGenerationToolInvocation(content)) && !!this.getThinkingPartOwner(renderedPart);
			const groupsStandaloneTool = renderedPart instanceof ChatToolInvocationPart
				&& this.isPersistentProgressEnabled()
				&& this.getPersistentProgressVerbosity() === ChatProgressVerbosity.Compact
				&& this.shouldGroupToolInvocation(contentToRender, i, element);
			const groupsImageTool = renderedPart instanceof ChatToolInvocationPart
				&& (content.kind === 'toolInvocation' || content.kind === 'toolInvocationSerialized')
				&& isImageGenerationToolInvocation(content)
				&& getImageGenerationBatch(imageContent, content.toolCallId).length > 1;

			if (promotesStandaloneTool || groupsStandaloneTool || groupsImageTool || !renderedPart || !renderedPart.hasSameContent(content, contentToRender.slice(i + 1), element)) {
				diff.push(content);
			} else {
				// null -> no change
				diff.push(null);
			}
		}

		return diff;
	}

	private getThinkingPartOwner(part: IChatContentPart | undefined): ChatThinkingContentPart | undefined {
		return part instanceof ChatThinkingContentPart ? part : part && this.thinkingPartOwners.get(part);
	}

	private hasEditCodeblockUri(part: IChatRendererContent): boolean {
		if (part.kind !== 'markdownContent') {
			return false;
		}
		return !!part.codeblockUri?.isEdit || hasEditCodeblockUriTag(part.content.value);
	}

	private isCodeblockComplete(part: IChatRendererContent, element: ChatTreeItem): boolean {
		if (part.kind !== 'markdownContent') {
			return true;
		}
		return !!part.codeblockUri || !isResponseVM(element) || element.isComplete || codeblockHasClosingBackticks(part.content.value);
	}

	// todo @justschen initially split up each of the checks to easily see what should be pinned/not pinned, we can probably consolidate this down by a lot once we're more confident in the logic.
	private shouldPinPart(part: IChatRendererContent, element?: IChatResponseViewModel): boolean {
		const collapsedToolsMode = this.getCollapsedToolsMode();

		// thinking and working content are always pinned (they are the thinking container itself)
		if (part.kind === 'thinking' || part.kind === 'working') {
			return true;
		}

		// should not finalize thinking
		if (part.kind === 'undoStop') {
			return true;
		}

		// only tool related hooks will be inside thinking containers.
		if (part.kind === 'hook') {
			if (part.subAgentInvocationId) {
				return false;
			}
			return part.hookType === HookType.PreToolUse || part.hookType === HookType.PostToolUse;
		}

		if (collapsedToolsMode === CollapsedToolsDisplayMode.Off) {
			return false;
		}

		// is an edit related part
		if (this.hasEditCodeblockUri(part) || part.kind === 'textEditGroup' || part.kind === 'externalEdit') {
			return true;
		}

		// Don't pin MCP tools + for CLI specficially, we parse tool name since CLI tools are "external" tools.
		const isMcpTool = (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && isMcpToolInvocation(part);
		if (isMcpTool) {
			return false;
		}

		// don't pin Mermaid tools since it has rendered output
		const isMermaidTool = (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && part.toolId.toLowerCase().includes('mermaid');
		if (isMermaidTool) {
			return false;
		}

		// don't pin ask questions tool invocations
		const isAskQuestionsTool = (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && isAskQuestionsToolInvocation(part);
		if (isAskQuestionsTool) {
			return false;
		}

		// Don't pin subagent tools to thinking parts - they have their own grouping
		if ((part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && isSubagentToolInvocation(part)) {
			return false;
		}

		// Don't pin session-created tools (create_session / create_chat) — their
		// "Open Session" button must stay visible, not hidden inside a collapsed
		// thinking group. Keyed on toolId so this holds while the tool streams too
		// (before `toolSpecificData` is set on completion).
		if ((part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && (isCreateSessionTool(part.toolId) || isCreateChatTool(part.toolId) || isSendMessageTool(part.toolId))) {
			return false;
		}

		if ((part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized')
			&& isImageGenerationToolInvocation(part)) {
			return false;
		}

		// only pin terminal tools based on settings
		const isTerminalTool = (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && part.toolSpecificData?.kind === 'terminal';
		const isContributedTerminalToolInvocation = element
			&& (element.sessionResource.scheme !== Schemas.vscodeChatInput && getChatSessionType(element.sessionResource) !== localChatSessionType) // contributed sessions
			&& part.kind === 'toolInvocationSerialized' && part.toolSpecificData?.kind === 'terminal'; // contributed serialized terminal tool invocations data
		if (isTerminalTool && !isContributedTerminalToolInvocation) {
			// don't pin terminals with confirmation
			if (part.kind === 'toolInvocation' && IChatToolInvocation.getConfirmationMessages(part)) {
				return false;
			}
			const terminalToolsInThinking = this.configService.getValue<boolean>(ChatConfiguration.TerminalToolsInThinking);
			return !!terminalToolsInThinking;
		}

		if (part.kind === 'toolInvocation') {
			const state = part.state.get();
			return shouldPinToolInvocationToThinking(state.type, !!IChatToolInvocation.getConfirmationMessages(part), toolInvocationHasMcpAppData(part));
		}

		if (part.kind === 'toolInvocationSerialized') {
			return !toolInvocationHasMcpAppData(part);
		}

		return false;
	}

	private shouldGroupToolInvocation(content: ReadonlyArray<IChatRendererContent>, contentIndex: number, element: ChatTreeItem): boolean {
		const tool = content[contentIndex];
		if ((tool.kind !== 'toolInvocation' && tool.kind !== 'toolInvocationSerialized')
			|| !isResponseVM(element)
			|| IChatToolInvocation.isEffectivelyHidden(tool)
			|| !this.shouldPinPart(tool, element)) {
			return false;
		}
		// Only Compact leaves a lone tool standalone; other layouts group every pinnable tool.
		if (!this.isPersistentProgressEnabled() || this.getPersistentProgressVerbosity() !== ChatProgressVerbosity.Compact) {
			return true;
		}

		for (const direction of [-1, 1]) {
			for (let index = contentIndex + direction; index >= 0 && index < content.length; index += direction) {
				const part = content[index];
				if (part.kind === 'undoStop' || part.kind === 'working' || isNestedSubagentContent(part)) {
					continue;
				}
				if (part.kind === 'thinking' || !this.shouldPinPart(part, element)) {
					break;
				}
				if ((part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && IChatToolInvocation.isEffectivelyHidden(part)) {
					continue;
				}
				return true;
			}
		}
		return false;
	}

	private getLastThinkingPart(renderedParts: ReadonlyArray<IChatContentPart> | undefined, endIndex = renderedParts?.length ?? 0): ChatThinkingContentPart | undefined {
		if (!renderedParts || renderedParts.length === 0) {
			return undefined;
		}

		const renderPass = this.thinkingRenderPasses.get(renderedParts);
		if (renderPass?.endIndex === endIndex) {
			while (renderPass.active.length && !renderPass.active.at(-1)!.getIsActive()) {
				renderPass.active.pop();
			}
			return renderPass.active.at(-1);
		}

		// Search backwards for the most recent active thinking part
		for (let i = Math.min(endIndex, renderedParts.length) - 1; i >= 0; i--) {
			const part = renderedParts[i];
			if (part instanceof ChatThinkingContentPart && part.getIsActive()) {
				return part;
			}
		}

		return undefined;
	}

	private getLastThinkingPartForGroupedItem(context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): { part: ChatThinkingContentPart | undefined; separatedFromReasoning: boolean } {
		const lastThinking = this.getLastThinkingPart(templateData.renderedParts, context.contentIndex);
		if (lastThinking?.hasActiveReasoningTiming() && !isReasoningTimingBoundary(context.content[context.contentIndex])) {
			return { part: lastThinking, separatedFromReasoning: false };
		}
		const displayMode = getEffectiveThinkingDisplayMode(this.configService, this.contextKeyService, context.readOnly);
		// Conversation sections keep tool calls with the reasoning around them.
		if (lastThinking && !context.isConversation && (this.isPersistentProgressEnabled() ? !lastThinking.isToolChain : lastThinking.hasReasoningContent() && shouldStartNewCollapsedThinkingGroup(displayMode, 'reasoning', 'items'))) {
			this.finalizeCurrentThinkingPart(context, templateData);
			return { part: undefined, separatedFromReasoning: true };
		}
		return { part: lastThinking, separatedFromReasoning: false };
	}

	/**
	 * Determines if a thinking part at the given content index is "look-ahead complete".
	 * A thinking part is look-ahead complete if there are subsequent parts that will NOT
	 * be pinned to it, meaning we know this thinking part is already done even though
	 * the overall response is still in progress.
	 */
	private isThinkingLookAheadComplete(context: IChatContentPartRenderContext, element?: IChatResponseViewModel): boolean {
		// If element is already complete, no need for look-ahead
		if (element?.isComplete) {
			return true;
		}

		// Look at all parts after the current content index
		for (let i = context.contentIndex + 1; i < context.content.length; i++) {
			const nextPart = context.content[i];
			if (context.suppressProgressShimmer && nextPart.kind === 'working') {
				continue;
			}
			// Nested subagent content is grouped into its own block, so it says nothing about
			// whether the parent's thinking has ended.
			if (isNestedSubagentContent(nextPart)) {
				continue;
			}
			const currentPart = context.content[context.contentIndex];
			if (isTimedThinkingPart(currentPart) && currentPart.reasoningDurationMs === undefined && !isReasoningTimingBoundary(nextPart)) {
				continue;
			}
			if (context.suppressProgressShimmer && !context.isConversation && nextPart.kind !== 'undoStop'
				&& (context.content[context.contentIndex]?.kind === 'thinking') !== (nextPart.kind === 'thinking')) {
				return true;
			}
			// If there's any part that would NOT be pinned to the thinking part,
			// then this thinking part is already complete
			if (!this.shouldPinPart(nextPart, element)) {
				return true;
			}
		}

		return false;
	}

	/** The AI credits per step and model of a Copilot Fusion response shown inline, for its details. */
	private getFusionPassCredits(element: IChatResponseViewModel): IResponseFusionPassCredits | undefined {
		const parts = element.response.value as ReadonlyArray<IChatRendererContent>;
		if (!parts.some(isFusionPassToolInvocation)) {
			return undefined;
		}
		const languageModelsService = this.instantiationService.invokeFunction(accessor => accessor.get(ILanguageModelsService));
		const inputs = getFusionPassCreditInputs(parts, languageModelsService, element.sessionResource);
		const total = element.model.usage?.copilotCredits;
		const rows = getFusionPassCreditRows(inputs, total);
		return rows ? {
			rows,
			total: Math.round(rows.reduce((sum, row) => sum + row.credits, 0) * 10) / 10,
			showModelLogos: this.configService.getValue<boolean>(ChatConfiguration.ModelLogos) !== false,
		} : undefined;
	}

	private getSubagentPart(renderedParts: ReadonlyArray<IChatContentPart> | undefined, subAgentInvocationId?: string): ChatSubagentContentPart | undefined {
		if (!renderedParts || renderedParts.length === 0) {
			return undefined;
		}

		// Search backwards for the most recent subagent part
		for (let i = renderedParts.length - 1; i >= 0; i--) {
			const part = renderedParts[i];
			if (part instanceof ChatSubagentContentPart) {
				// If looking for a specific ID, return the part with that ID regardless of active state
				if (subAgentInvocationId && part.subAgentInvocationId === subAgentInvocationId) {
					return part;
				}
				// If no ID specified, only return active parts
				if (!subAgentInvocationId && part.getIsActive()) {
					return part;
				}
			}
		}

		return undefined;
	}

	private finalizeAllSubagentParts(templateData: IChatListItemTemplate, force: boolean = false): void {
		if (!templateData.renderedParts) {
			return;
		}

		// Finalize all active subagent parts (there can be multiple parallel subagents)
		// Skip subagents that still have tools waiting for confirmation
		for (const part of templateData.renderedParts) {
			if (part instanceof ChatSubagentContentPart && part.getIsActive() && (force || !part.shouldRemainActive()) && (force || !part.hasToolsWaitingForConfirmation)) {
				part.markAsInactive(force);
			}
		}
	}

	private handleSubagentToolGrouping(toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized, subagentId: string, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate, codeBlockStartIndex: number, batchedSubagentParts?: Set<ChatSubagentContentPart>): IChatContentPart {
		const lastSubagent = this.getSubagentPart(templateData.renderedParts, subagentId);
		if (lastSubagent) {
			// The tool joins a subagent block that is already in the flow, so it is not a boundary for the
			// reasoning or tool chain the parent keeps streaming alongside a background subagent.
			this.watchSubagentDisclosure(toolInvocation, lastSubagent, context, templateData);
			this.beginSubagentToolPresentationBatch(lastSubagent, batchedSubagentParts);
			// Enable carousel mode before appendToolInvocation creates an inline part.
			this.maybeRouteSubagentToolToCarousel(toolInvocation, lastSubagent, context, templateData, codeBlockStartIndex);

			// Append to existing subagent part with matching ID
			// But skip the parent subagent tool itself - we only want child tools
			if (!isParentSubagentTool(toolInvocation)) {
				lastSubagent.appendToolInvocation(toolInvocation, codeBlockStartIndex);
				return this.renderNoContent(other =>
					(other.kind === 'toolInvocation' || other.kind === 'toolInvocationSerialized')
					&& other.toolCallId === toolInvocation.toolCallId);
			}
			return lastSubagent;
		}

		// A new subagent block ends any active thinking part since subagent tools have their own grouping
		this.finalizeCurrentThinkingPart(context, templateData);

		// Create a new subagent part - it will extract description/agentName/prompt and watch for completion
		const subagentPart = this.instantiationService.createInstance(
			ChatSubagentContentPart,
			subagentId,
			toolInvocation,
			context,
			this.chatContentMarkdownRenderer,
			this._contentReferencesListPool,
			this._toolEditorPool,
			() => this._currentLayoutWidth.get(),
			this._announcedToolProgressKeys,
		);
		this.watchSubagentDisclosure(toolInvocation, subagentPart, context, templateData);
		this.beginSubagentToolPresentationBatch(subagentPart, batchedSubagentParts);
		// Enable carousel mode before appendToolInvocation creates an inline part.
		this.maybeRouteSubagentToolToCarousel(toolInvocation, subagentPart, context, templateData, codeBlockStartIndex);

		// Don't append the parent subagent tool itself - its description is already shown in the title
		// Only append child tools (those with subAgentInvocationId)
		if (!isParentSubagentTool(toolInvocation)) {
			subagentPart.appendToolInvocation(toolInvocation, codeBlockStartIndex);
		}

		return subagentPart;
	}

	private watchSubagentDisclosure(toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized, subagentPart: ChatSubagentContentPart, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): void {
		if (toolInvocation.kind !== 'toolInvocation' || !isResponseVM(context.element)) {
			return;
		}
		let observers = this.subagentDisclosureObservers.get(subagentPart);
		if (!observers) {
			observers = new DisposableMap<string>();
			subagentPart.addDisposable(observers);
			this.subagentDisclosureObservers.set(subagentPart, observers);
		}
		const element = context.element;
		let wasActive = isActiveSubagentToolInvocation(toolInvocation);
		// Parent finalization can clear activity before the child's first turn.
		let wasStarted = toolInvocation.toolSpecificData?.kind === 'subagent' && toolInvocation.toolSpecificData.hasStarted === true;
		observers.set(toolInvocation.toolCallId, autorun(reader => {
			if (!IChatToolInvocation.isComplete(toolInvocation) || toolInvocation.toolSpecificData?.kind === 'subagent') {
				toolInvocation.state.read(reader);
			}
			toolInvocation.toolSpecificDataKind.read(reader);
			const isActive = isActiveSubagentToolInvocation(toolInvocation);
			const hasStarted = toolInvocation.toolSpecificData?.kind === 'subagent' && toolInvocation.toolSpecificData.hasStarted === true;
			if (isActive === wasActive && hasStarted === wasStarted) {
				return;
			}
			wasActive = isActive;
			wasStarted = hasStarted;
			if (element.isComplete && templateData.currentElement === element && this._elementBeingRendered !== element) {
				this.updateCompletedResponseDisclosure(element, templateData.renderedContent ?? [], templateData, false);
				this.fireItemHeightChange(templateData);
			}
		}));
	}

	private beginSubagentToolPresentationBatch(subagentPart: ChatSubagentContentPart, batchedSubagentParts: Set<ChatSubagentContentPart> | undefined): void {
		if (batchedSubagentParts && !batchedSubagentParts.has(subagentPart)) {
			batchedSubagentParts.add(subagentPart);
			subagentPart.beginToolPresentationBatch();
		}
	}

	/** Routes subagent confirmations to the input carousel and leaves a placeholder inline. */
	private maybeRouteSubagentToolToCarousel(
		toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized,
		subagentPart: ChatSubagentContentPart,
		context: IChatContentPartRenderContext,
		templateData: IChatListItemTemplate,
		codeBlockStartIndex: number,
	): void {
		// A preview, such as an agent session's hover, leaves the chat's input requests to the widget that shows the chat
		if (context.renderInputRequests === false || this.rendererOptions.readOnly || !this.configService.getValue<boolean>(ChatConfiguration.ToolConfirmationCarousel)) {
			return;
		}
		if (toolInvocation.kind !== 'toolInvocation' || !isResponseVM(context.element)) {
			return;
		}
		if (isParentSubagentTool(toolInvocation) || toolInvocation.presentation === 'hidden' || isMcpToolInvocation(toolInvocation)) {
			return;
		}

		const sessionResource = context.element.sessionResource;
		const widget = this.getInputRequestWidget(sessionResource);
		if (!widget) {
			return;
		}

		const subAgentInvocationId = subagentPart.subAgentInvocationId;

		// The carousel of the widget that docks the chat's input requests now, which the tool confirmation observation adds the
		// subagent's approvals to, and keeps them in as that widget changes
		const navigateToCarousel = (targetSubAgentId: string) => {
			this.getInputRequestWidget(sessionResource)?.inputPart.activateCarouselForSubagent(targetSubAgentId);
		};

		const addToolToCarousel = (tool: IChatToolInvocation) => {
			const listener = this.createUpdateWorkingProgressOnConfirmationEnd(tool, templateData);
			if (listener) {
				templateData.elementDisposables.add(listener);
			}
		};
		// The subagent keeps hiding inline confirmations and showing its placeholder whenever the
		// carousel setting is on, matching the transcript parts, even if editing defers the routing.
		const shouldUseCarouselForTool = (tool: IChatToolInvocation, state: IChatToolInvocation.State) =>
			!!this.configService.getValue<boolean>(ChatConfiguration.ToolConfirmationCarousel) &&
			isCarouselToolConfirmation(tool, state);

		subagentPart.enableCarouselMode(navigateToCarousel, addToolToCarousel, shouldUseCarouselForTool, widget.inputPart.onDidChangeActiveConfirmationSubagent);
		subagentPart.setConfirmationActive(widget.inputPart.activeConfirmationSubagentId === subAgentInvocationId);

		if (shouldUseCarouselForTool(toolInvocation, toolInvocation.state.get())) {
			addToolToCarousel(toolInvocation);
		}
	}

	private finalizeCurrentThinkingPart(context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): void {
		const lastThinking = this.getLastThinkingPart(templateData.renderedParts, context.contentIndex);
		if (lastThinking) {
			if (lastThinking.hasActiveReasoningTiming() && !isReasoningTimingBoundary(context.content[context.contentIndex])
				&& !(isResponseVM(context.element) && context.element.isComplete)) {
				return;
			}
			this.finalizeThinkingPart(lastThinking, context, templateData);
		}
	}

	/** Ends a thinking section the same way arriving answer text does. */
	private finalizeThinkingPart(thinking: ChatThinkingContentPart, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): void {
		if (context.suppressProgressShimmer) {
			// A persistent preview collapses on its own as content streams in, so wait for a keyboard
			// user to leave it rather than making the content they are on inert. Conversation sections
			// start collapsed, so one that is open was opened by the user and stays open.
			if (!context.isConversation) {
				thinking.collapseContentWhenUnfocused();
			}
		} else if (getEffectiveThinkingDisplayMode(this.configService, this.contextKeyService, context.readOnly) === ThinkingDisplayMode.CollapsedPreview) {
			thinking.collapseContent();
		}
		thinking.finalizeTitleIfDefault();
		thinking.resetId();
		thinking.markAsInactive();
		if (context.suppressProgressShimmer) {
			this.deferProgressContent(thinking, templateData);
		}
	}

	/**
	 * The one widget that docks the input requests of the chat of `sessionResource` in its input, such as its questions, plan
	 * reviews and tool approvals, of all the widgets that can show them and show the chat: the one focused last, else a visible
	 * one, else any. Every renderer agrees on it, so a request is docked once; the other widgets that show the chat render it
	 * in their list ({@link getDockingWidget}). It changes as {@link onDidChangeInputRequestWidgets} fires.
	 */
	private getInputRequestWidget(sessionResource: URI): IChatWidget | undefined {
		const shows = (widget: IChatWidget) => widget.supportsInputRequests !== false && isEqual(widget.viewModel?.sessionResource, sessionResource);
		const lastFocused = this.chatWidgetService.lastFocusedWidget;
		if (lastFocused && shows(lastFocused)) {
			return lastFocused;
		}
		return this.chatWidgetService.getAllWidgets().find(widget => shows(widget) && widget.visible)
			?? this.chatWidgetService.getWidgetBySessionResource(sessionResource, { preferInputRequests: true });
	}

	/**
	 * The widget in whose input this renders the input requests of the chat of `sessionResource`: the one that docks them
	 * ({@link getInputRequestWidget}), unless this renders the list of another widget that shows the chat, which renders them
	 * in its list instead.
	 */
	private getDockingWidget(sessionResource: URI): IChatWidget | undefined {
		const docking = this.getInputRequestWidget(sessionResource);
		const own = this.delegate.getWidget?.();
		return own && own !== docking && isEqual(own.viewModel?.sessionResource, sessionResource) ? undefined : docking;
	}

	/** The widget whose input to focus once an input request of the chat of `sessionResource` is done: the one the user is in. */
	private getFocusWidget(sessionResource: URI): IChatWidget | undefined {
		const own = this.delegate.getWidget?.();
		return own && isEqual(own.viewModel?.sessionResource, sessionResource) ? own : this.getInputRequestWidget(sessionResource);
	}

	/**
	 * Fires as the widget that docks a chat's input requests can change: as widgets come and go, are focused or shown, or show
	 * another chat. It listens to the widgets only while something listens to it, such as the watch of a docked form, which
	 * can outlive this renderer.
	 */
	private onDidChangeInputRequestWidgets(): Event<void> {
		if (!this._onDidChangeInputRequestWidgets) {
			let listeners: DisposableStore | undefined;
			const emitter = new Emitter<void>({
				onWillAddFirstListener: () => {
					listeners = new DisposableStore();
					const viewModelListeners = listeners.add(new DisposableMap<IChatWidget>());
					const track = (widget: IChatWidget) => viewModelListeners.set(widget, widget.onDidChangeViewModel(() => emitter.fire()));
					this.chatWidgetService.getAllWidgets().forEach(track);
					listeners.add(this.chatWidgetService.onDidAddWidget(widget => {
						track(widget);
						emitter.fire();
					}));
					listeners.add(this.chatWidgetService.onDidRemoveWidget(widget => {
						viewModelListeners.deleteAndDispose(widget);
						emitter.fire();
					}));
					listeners.add(Event.any(this.chatWidgetService.onDidChangeFocusedWidget, this.chatWidgetService.onDidChangeWidgetVisibility)(() => emitter.fire()));
				},
				onDidRemoveLastListener: () => {
					listeners?.dispose();
					listeners = undefined;
				},
			});
			this._onDidChangeInputRequestWidgets = emitter.event;
		}
		return this._onDidChangeInputRequestWidgets;
	}

	/**
	 * Whether `request` is settled: answered, skipped or dismissed, through any widget that shows its chat, or elsewhere. Its
	 * model part tells; an extension's question, which is not one of the model's own, is settled as the chat service hears
	 * its answer.
	 */
	private observeInputRequestUsed(request: IChatQuestionCarousel | IChatPlanReview, element: IChatResponseViewModel): IObservable<boolean> {
		if (request instanceof ChatQuestionCarouselData || request instanceof ChatPlanReviewData) {
			return request.used;
		}
		if (request.kind === 'questionCarousel' && request.resolveId) {
			const resolveId = request.resolveId;
			return observableFromEvent(this, Event.filter(this.chatService.onDidReceiveQuestionCarouselAnswer, e => e.requestId === element.requestId && e.resolveId === resolveId), () => !!request.isUsed);
		}
		return constObservable(!!request.isUsed);
	}

	/**
	 * Watches `request`, which this rendered for `widget` to dock in its input, else in the list: once it is settled anywhere,
	 * or another widget docks the chat's input requests, `clear` lets go of what `widget` docked, and the row that renders it
	 * renders it again, such as in the list instead, or as its summary. `isStale` then tells the row's part so.
	 */
	private watchInputRequest(request: IChatQuestionCarousel | IChatPlanReview, element: IChatResponseViewModel, context: IChatContentPartRenderContext, widget: IChatWidget | undefined, clear: () => void): IDisposable & { isStale(): boolean } {
		const used = this.observeInputRequestUsed(request, element);
		const docking = observableFromEvent(this, this.onDidChangeInputRequestWidgets(), () => this.getDockingWidget(element.sessionResource));
		// A request that is not one of the model's own can be settled where nothing tells: its row renders it again as it next renders
		const renderedUsed = !!request.isUsed;
		let stale = false;
		let disposed = false;
		const watch = autorun(reader => {
			const isUsed = used.read(reader);
			if (stale || (!isUsed && docking.read(reader) === widget)) {
				return;
			}
			stale = true;
			clear();
			const templateData = this.getTemplateDataForRequestId(element.id);
			if (templateData) {
				const renderedParts = templateData.renderedParts;
				queueMicrotask(() => this.renderRowAgain(element, context.elementIndex, templateData, renderedParts));
			}
		});
		return {
			dispose: () => {
				disposed = true;
				watch.dispose();
			},
			// Also once what it watches is gone, such as a form its widget's input let go of as it showed no chat for a while
			isStale: () => stale || disposed || renderedUsed !== !!request.isUsed,
		};
	}

	/**
	 * The one watch of `part`, a question or plan review this docked in its widget's input, which `create` makes the first
	 * time: it lives as long as the input holds the form, whichever rows render the request meanwhile, such as a row whose
	 * template is used for another response, and goes as the input lets go of it, such as as its widget shows another chat.
	 */
	private watchDockedInputRequest(part: IChatContentPart, create: () => IDisposable & { isStale(): boolean }): { isStale(): boolean } {
		let watch = this.dockedInputRequestWatches.get(part);
		if (!watch) {
			const created = create();
			this.dockedInputRequestWatches.set(part, created);
			if (part.addDisposable) {
				part.addDisposable(created);
			} else {
				this._register(created);
			}
			watch = created;
		}
		return watch;
	}

	private renderChatContentPart(content: IChatRendererContent, templateData: IChatListItemTemplate, context: IChatContentPartRenderContext, batchedSubagentParts?: Set<ChatSubagentContentPart>, retainedToolParts?: DisposableMap<string, IDisposable>): IChatContentPart | undefined {
		try {
			if (context.renderInputRequests === false && (
				content.kind === 'confirmation' || content.kind === 'questionCarousel' || content.kind === 'planReview'
				|| content.kind === 'elicitation2' || content.kind === 'elicitationSerialized'
				|| content.kind === 'mcpServersStarting' || content.kind === 'mcpAuthenticationRequired'
			)) {
				return this.renderNoContent(other => other.kind === content.kind);
			}
			if (isEmptyThinkingPart(content)) {
				const renderedParts = templateData.renderedParts;
				const renderPass = renderedParts && this.thinkingRenderPasses.get(renderedParts);
				const precedingParts = renderPass?.endIndex === context.contentIndex ? [...renderPass.active] : renderedParts?.slice(0, context.contentIndex) ?? [];
				for (const part of precedingParts) {
					if (part instanceof ChatThinkingContentPart && part.getIsActive()) {
						// The marker only ends the reasoning; a conversation section continues with the tool calls that follow.
						if (context.isConversation) {
							part.resetId();
						} else {
							this.finalizeThinkingPart(part, context, templateData);
						}
					}
				}
				return this.renderNoContent(other => isEmptyThinkingPart(other));
			}

			const isResponseElement = isResponseVM(context.element);
			const shouldPin = this.shouldPinPart(content, isResponseElement ? context.element : undefined);

			// Finalize the active thinking part for this element when the response is complete.
			// Scoped to the current element's templateData to avoid finalizing thinking parts
			// belonging to other (still-streaming) responses during scroll re-renders.
			if (context.element.isComplete && !shouldPin) {
				const elementTemplateData = this.getTemplateDataForRequestId(context.element.id);
				if (elementTemplateData?.renderedParts) {
					this.finalizeCurrentThinkingPart(context, elementTemplateData);
				}
			}

			if (content.kind === 'treeData') {
				return this.renderTreeData(content, templateData, context);
			} else if (content.kind === 'multiDiffData') {
				return this.renderMultiDiffData(content, templateData, context);
			} else if (content.kind === 'progressMessage') {
				return this.instantiationService.createInstance(ChatProgressContentPart, content, this.chatContentMarkdownRenderer, context, undefined, undefined, undefined, undefined, content.shimmer, undefined);
			} else if (content.kind === 'systemNotification') {
				this.finalizeCurrentThinkingPart(context, templateData);
				return this.instantiationService.createInstance(ChatSystemNotificationContentPart, content, this.chatContentMarkdownRenderer, { parentSessionResource: context.element.sessionResource.toString(), commandsEnabled: areChatCommandsEnabled(context) });
			} else if (content.kind === 'working') {
				if (this.isStickyProgressEnabled() && context.element === this.viewModel?.getItems().findLast(isResponseVM)) {
					this.updateStickyProgressContent();
					const part = this.stickyProgressPart.value;
					if (part) {
						const anchor = new ChatWorkingProgressAnchor(part, () => {
							if (this.stickyProgressAnchor === anchor) {
								this.stickyProgressAnchor = undefined;
								this.updateStickyProgress();
							}
						});
						this.stickyProgressAnchor = anchor;
						if (part.domNode.isConnected) {
							anchor.domNode.style.height = `${part.domNode.getBoundingClientRect().height}px`;
						} else {
							anchor.domNode.appendChild(part.domNode);
						}
						return anchor;
					}
				}
				return this.instantiationService.createInstance(ChatWorkingProgressContentPart, content, this.chatContentMarkdownRenderer, context);
			} else if (content.kind === 'progressTask' || content.kind === 'progressTaskSerialized') {
				return this.renderProgressTask(content, templateData, context);
			} else if (content.kind === 'command') {
				return this.instantiationService.createInstance(ChatCommandButtonContentPart, content, context);
			} else if (content.kind === 'textEditGroup') {
				return this.renderTextEdit(context, content, templateData);
			} else if (content.kind === 'confirmation') {
				return this.renderConfirmation(context, content, templateData);
			} else if (content.kind === 'warning') {
				return this.instantiationService.createInstance(ChatErrorContentPart, content.isError ? ChatErrorLevel.Error : ChatErrorLevel.Warning, content.content, content, this.chatContentMarkdownRenderer);
			} else if (content.kind === 'info') {
				return this.instantiationService.createInstance(ChatErrorContentPart, ChatErrorLevel.Info, content.content, content, this.chatContentMarkdownRenderer);
			} else if (content.kind === 'hook') {
				return this.renderHookPart(content, context, templateData, batchedSubagentParts);
			} else if (content.kind === 'markdownContent') {
				return this.renderMarkdown(content, templateData, context);
			} else if (content.kind === 'references') {
				// Only show references for chat participants, not agents
				if (isResponseVM(context.element) && context.element.agent?.isDefault && !context.element.agent.modes.includes(ChatModeKind.Ask)) {
					return this.renderNoContent(other => other.kind === content.kind);
				}
				return this.renderContentReferencesListData(content, undefined, context, templateData);
			} else if (content.kind === 'codeCitations') {
				return this.renderCodeCitations(content, context, templateData);
			} else if (content.kind === 'toolInvocation' || content.kind === 'toolInvocationSerialized') {
				return this.renderToolInvocation(content, context, templateData, batchedSubagentParts, retainedToolParts);
			} else if (content.kind === 'extensions') {
				return this.renderExtensionsContent(content, context, templateData);
			} else if (content.kind === 'pullRequest') {
				return this.renderPullRequestContent(content, context, templateData);
			} else if (content.kind === 'undoStop') {
				return this.renderUndoStop(content);
			} else if (content.kind === 'errorDetails') {
				return this.renderChatErrorDetails(context, content, templateData);
			} else if (content.kind === 'elicitation2' || content.kind === 'elicitationSerialized') {
				return this.renderElicitation(context, content, templateData);
			} else if (content.kind === 'questionCarousel') {
				return this.renderQuestionCarousel(context, content, templateData);
			} else if (content.kind === 'planReview') {
				return this.renderPlanReview(context, content, templateData);
			} else if (content.kind === 'changesSummary') {
				return this.renderChangesSummary(content, context, templateData);
			} else if (content.kind === 'turnPills') {
				return this.renderTurnPills(content, context);
			} else if (content.kind === 'mcpServersStarting') {
				return this.renderMcpServersInteractionRequired(content, context, templateData);
			} else if (content.kind === 'mcpAuthenticationRequired') {
				return this.instantiationService.createInstance(ChatMcpAuthenticationContentPart, content, context, {
					onDidAuthenticate: () => this.refreshProgressAfterInteraction(context, templateData),
					onDidRemoveFocusedAction: () => this.getFocusWidget(context.element.sessionResource)?.focusInput(),
				});
			} else if (content.kind === 'mcpServersStartingSlow') {
				return this.instantiationService.createInstance(ChatMcpServersStartingContentPart, content, {
					showSpinner: !context.suppressProgressShimmer,
					onDidFinishStarting: () => this.showWorkingProgressAfterMcp(context, templateData),
					onDidRemoveFocusedAction: () => this.getFocusWidget(context.element.sessionResource)?.focusInput(),
				});
			} else if (content.kind === 'disabledClaudeHooks') {
				return this.renderDisabledClaudeHooks(content, context);
			} else if (content.kind === 'thinking') {
				return this.renderThinkingPart(content, context, templateData);
			} else if (content.kind === 'workspaceEdit') {
				return this.instantiationService.createInstance(ChatWorkspaceEditContentPart, content, context, this.chatContentMarkdownRenderer);
			} else if (content.kind === 'externalEdit') {
				return this.renderExternalEdit(content, context, templateData);
			} else if (content.kind === 'autoModeResolution') {
				// A row that never resolved (cancelled or errored turn) has nothing
				// left to say, so drop it instead of leaving a stuck "Auto routing task".
				if (!content.resolved && context.element.isComplete) {
					return this.renderNoContent(other => other.kind === content.kind && !other.resolved);
				}
				if (content.resolved && content.decisionChat) {
					return this.instantiationService.createInstance(ChatModelRouterDecisionContentPart, { ...content, decisionChat: content.decisionChat }, context);
				}
				return this.instantiationService.createInstance(ChatAutoModeResolutionContentPart, content, context);
			}

			return this.renderNoContent(other => content.kind === other.kind);
		} catch (err) {
			alert(`Chat error: ${toErrorMessage(err, false)}`);
			this.logService.error('ChatListItemRenderer#renderChatContentPart: error rendering content', toErrorMessage(err, true));
			const errorPart = this.instantiationService.createInstance(ChatErrorContentPart, ChatErrorLevel.Error, new MarkdownString(localize('renderFailMsg', "Failed to render content") + `: ${toErrorMessage(err, false)}`), content, this.chatContentMarkdownRenderer);
			return {
				dispose: () => errorPart.dispose(),
				domNode: errorPart.domNode,
				hasSameContent: (other => content.kind === other.kind),
			};
		}
	}

	private showWorkingProgressAfterMcp(context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): void {
		const originalElement = context.element;
		const originalRenderedParts = templateData.renderedParts;
		queueMicrotask(() => {
			if (!isResponseVM(originalElement) || templateData.currentElement !== originalElement || originalElement.isComplete || originalElement.isCanceled) {
				return;
			}

			if (!originalRenderedParts || templateData.renderedParts !== originalRenderedParts || originalRenderedParts.some(part => this.asWorkingProgressPart(part))) {
				return;
			}

			this.renderChatResponseBasic(originalElement, context.elementIndex, templateData);
			this.fireItemHeightChange(templateData);
		});
	}

	override dispose(): void {
		this._announcedToolProgressKeys.clear();
		super.dispose();
	}


	private renderChatErrorDetails(context: IChatContentPartRenderContext, content: IChatErrorDetailsPart, templateData: IChatListItemTemplate): IChatContentPart {
		if (!isResponseVM(context.element)) {
			return this.renderNoContent(other => content.kind === other.kind);
		}

		const isLast = content.isLast;
		if (content.errorDetails.isQuotaExceeded) {
			const renderedError = this.instantiationService.createInstance(ChatQuotaExceededPart, context.element, content, this.chatContentMarkdownRenderer);
			return renderedError;
		} else if (content.errorDetails.isRateLimited && this.chatEntitlementService.anonymous) {
			const renderedError = this.instantiationService.createInstance(ChatAnonymousRateLimitedPart, content);
			return renderedError;
		} else if (content.errorDetails.confirmationButtons && isLast) {
			const level = content.errorDetails.level ?? ChatErrorLevel.Error;
			const errorConfirmation = this.instantiationService.createInstance(ChatErrorConfirmationContentPart, level, new MarkdownString(content.errorDetails.message), content, content.errorDetails.confirmationButtons, this.chatContentMarkdownRenderer, context);
			return errorConfirmation;
		} else {
			const level = content.errorDetails.level ?? ChatErrorLevel.Error;
			return this.instantiationService.createInstance(ChatErrorContentPart, level, new MarkdownString(content.errorDetails.message), content, this.chatContentMarkdownRenderer);
		}
	}

	private renderUndoStop(content: IChatUndoStop) {
		return this.renderNoContent(other => other.kind === content.kind && other.id === content.id);
	}

	private renderNoContent(equals: (other: IChatRendererContent, followingContent: IChatRendererContent[], element: ChatTreeItem) => boolean, thinkingPartOwner?: ChatThinkingContentPart): IChatContentPart {
		const part: IChatContentPart = {
			dispose: () => { },
			domNode: undefined,
			hasSameContent: equals,
		};
		if (thinkingPartOwner) {
			this.thinkingPartOwners.set(part, thinkingPartOwner);
		}
		return part;
	}

	private renderTreeData(content: IChatTreeData, templateData: IChatListItemTemplate, context: IChatContentPartRenderContext): IChatContentPart {
		const data = content.treeData;
		const treePart = this.instantiationService.createInstance(ChatTreeContentPart, data, this._treePool);

		if (isResponseVM(context.element)) {
			const fileTreeFocusInfo = {
				treeDataId: data.uri.toString(),
				treeIndex: context.treeStartIndex,
				focus() {
					treePart.domFocus();
				}
			};

			// TODO@roblourens there's got to be a better way to navigate trees
			treePart.addDisposable(treePart.onDidFocus(() => {
				this.focusedFileTreesByResponseId.set(context.element.id, fileTreeFocusInfo.treeIndex);
			}));

			const fileTrees = this.fileTreesByResponseId.get(context.element.id) ?? [];
			fileTrees.push(fileTreeFocusInfo);
			this.fileTreesByResponseId.set(context.element.id, distinct(fileTrees, (v) => v.treeDataId));
			treePart.addDisposable(toDisposable(() => this.fileTreesByResponseId.set(context.element.id, fileTrees.filter(v => v.treeDataId !== data.uri.toString()))));
		}

		return treePart;
	}

	private renderMultiDiffData(content: IChatMultiDiffData | IChatMultiDiffDataSerialized, templateData: IChatListItemTemplate, context: IChatContentPartRenderContext): IChatContentPart {
		const multiDiffPart = this.instantiationService.createInstance(ChatMultiDiffContentPart, content, context.element);
		return multiDiffPart;
	}

	private renderContentReferencesListData(references: IChatReferences, labelOverride: string | undefined, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): ChatCollapsibleListContentPart {
		const referencesPart = this.instantiationService.createInstance(ChatUsedReferencesListContentPart, references.references, labelOverride, context, this._contentReferencesListPool, { expandedWhenEmptyResponse: checkModeOption(this.delegate.currentChatMode(), this.rendererOptions.referencesExpandedWhenEmptyResponse) });

		return referencesPart;
	}

	private renderCodeCitations(citations: IChatCodeCitations, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): ChatCodeCitationContentPart {
		const citationsPart = this.instantiationService.createInstance(ChatCodeCitationContentPart, citations, context);
		return citationsPart;
	}

	private handleRenderedCodeblocks(element: ChatTreeItem, part: IChatContentPart, codeBlockStartIndex: number, templateData: IChatListItemTemplate): void {
		if (!part.addDisposable || part.codeblocksPartId === undefined) {
			return;
		}

		const registrations = new MutableDisposable<DisposableStore>();
		part.addDisposable(registrations);
		const updateCodeblocks = () => {
			// A retained part can re-render after its row was virtualized - with incremental
			// rendering its queued render can even land after the response was re-rendered into
			// another template. Only the template that currently owns the element may rewrite
			// these registrations, so a detached row cannot claim entries that belong to the
			// template that replaced it and then delete them when it is recycled.
			if (this.templateDataByRequestId.get(element.id) !== templateData) {
				return;
			}

			registrations.clear();
			const store = new DisposableStore();
			registrations.value = store;
			const codeblocks = part.codeblocks?.slice() ?? [];
			const codeBlocksByResponseId = this.codeBlocksByResponseId.get(element.id) ?? [];
			this.codeBlocksByResponseId.set(element.id, codeBlocksByResponseId);
			store.add(toDisposable(() => {
				const codeBlocksByResponseId = this.codeBlocksByResponseId.get(element.id);
				if (codeBlocksByResponseId) {
					codeblocks.forEach((info, i) => {
						const codeblock = codeBlocksByResponseId[codeBlockStartIndex + i];
						if (codeblock?.ownerMarkdownPartId === part.codeblocksPartId) {
							delete codeBlocksByResponseId[codeBlockStartIndex + i];
						}
					});
				}
			}));

			codeblocks.forEach((info, i) => {
				codeBlocksByResponseId[codeBlockStartIndex + i] = info;
				const uri = info.uri;
				if (uri) {
					this.codeBlocksByEditorUri.set(uri, info);
					store.add(toDisposable(() => {
						const codeblock = this.codeBlocksByEditorUri.get(uri);
						if (codeblock?.ownerMarkdownPartId === part.codeblocksPartId) {
							this.codeBlocksByEditorUri.delete(uri);
						}
					}));
				}
			});
		};
		updateCodeblocks();
		this.codeBlockRegistrationsByPart.set(part, updateCodeblocks);
		if (part instanceof ChatMarkdownContentPart) {
			part.addDisposable(part.onDidChangeCodeblocks(updateCodeblocks));
		}
	}

	private renderToolInvocation(toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate, batchedSubagentParts?: Set<ChatSubagentContentPart>, retainedToolParts?: DisposableMap<string, IDisposable>): IChatContentPart | undefined {
		if (context.suppressProgressShimmer && isAskQuestionsToolInvocation(toolInvocation)) {
			const state = toolInvocation.kind === 'toolInvocation' ? toolInvocation.state.get() : undefined;
			const resultDetails = IChatToolInvocation.resultDetails(toolInvocation);
			const hasError = !!IChatToolInvocation.resultError(toolInvocation) || (isToolResultInputOutputDetails(resultDetails) && resultDetails.isError);
			const isCancelled = state?.type === IChatToolInvocation.StateKind.Cancelled || (toolInvocation.kind === 'toolInvocationSerialized' && !toolInvocation.isComplete);
			if (!hasError && !isCancelled && (!state || !isBlockingToolState(state.type))) {
				if (!getSubagentId(toolInvocation)) {
					this.finalizeCurrentThinkingPart(context, templateData);
				}
				return this.renderNoContent(other => other === toolInvocation
					&& (other.kind === 'toolInvocationSerialized' || other.state.get() === state));
			}
		}

		if (IChatToolInvocation.isEffectivelyHidden(toolInvocation)) {
			return this.renderNoContent(other =>
				(other.kind === 'toolInvocation' || other.kind === 'toolInvocationSerialized')
				&& other.toolCallId === toolInvocation.toolCallId
				&& IChatToolInvocation.isEffectivelyHidden(other));
		}

		const codeBlockStartIndex = context.codeBlockStartIndex;

		// A Copilot Fusion pass shown inline is a row of its own, never grouped with tools or a subagent's work.
		if (isFusionPassToolInvocation(toolInvocation) && isResponseVM(context.element)) {
			toolInvocation.isAttachedToThinking = false;
			this.finalizeCurrentThinkingPart(context, templateData);
			return this.instantiationService.createInstance(ChatFusionPassContentPart, toolInvocation, context, this.chatContentMarkdownRenderer);
		}

		// Subagent tools are grouped into their own block, so unlike a tool that joins the parent's flow
		// they must not end the thinking part the parent keeps streaming alongside a background subagent.
		const subagentId = getSubagentId(toolInvocation);
		if (subagentId && isResponseVM(context.element)) {
			toolInvocation.isAttachedToThinking = false;
			return this.handleSubagentToolGrouping(toolInvocation, subagentId, context, templateData, codeBlockStartIndex, batchedSubagentParts);
		}

		if (isResponseVM(context.element) && isImageGenerationToolInvocation(toolInvocation)) {
			const response = context.element;
			const batch = getImageGenerationBatch(response.response.value, toolInvocation.toolCallId);
			if (batch.length > 1) {
				this.finalizeCurrentThinkingPart(context, templateData);
				if (batch[0].toolCallId !== toolInvocation.toolCallId) {
					return this.renderNoContent(other => other === toolInvocation
						&& getImageGenerationBatch(response.response.value, toolInvocation.toolCallId).some((tool, index) => index > 0 && tool === other));
				}
				const batchPart = this.instantiationService.createInstance(ChatImageGenerationBatchPart, toolInvocation, context, response, (tool, blockIndex) => {
					const part = this.instantiationService.createInstance(ChatToolInvocationPart, tool, { ...context, inImageGenerationBatch: true }, this.chatContentMarkdownRenderer, this._contentReferencesListPool, this._toolEditorPool, () => this._currentLayoutWidth.get(), this._announcedToolProgressKeys, blockIndex);
					part.addDisposable(part.onDidChangeHeight(() => {
						this.fireItemHeightChange(templateData);
						this.updateWorkingProgress(templateData);
					}));
					this.handleRenderedCodeblocks(response, part, blockIndex, templateData);
					return part;
				});
				batchPart.addDisposable(batchPart.onDidChangeHeight(() => {
					this.fireItemHeightChange(templateData);
					this.updateWorkingProgress(templateData);
				}));
				return batchPart;
			}
		}

		if (this.getCollapsedToolsMode() === CollapsedToolsDisplayMode.Off) {
			this.finalizeCurrentThinkingPart(context, templateData);
		}

		// Factory that creates the tool invocation part with all necessary setup
		const retainedPart = retainedToolParts?.get(toolInvocation.toolCallId);
		const partToReuse = retainedPart instanceof ChatToolInvocationPart ? retainedPart : undefined;
		let lazilyCreatedPart: ChatToolInvocationPart | undefined = partToReuse;
		const createToolPart = () => {
			lazilyCreatedPart = partToReuse ?? this.instantiationService.createInstance(ChatToolInvocationPart, toolInvocation, context, this.chatContentMarkdownRenderer, this._contentReferencesListPool, this._toolEditorPool, () => this._currentLayoutWidth.get(), this._announcedToolProgressKeys, codeBlockStartIndex);
			if (!partToReuse) {
				lazilyCreatedPart.addDisposable(lazilyCreatedPart.onDidChangeHeight(() => this.fireItemHeightChange(templateData)));
				if (context.suppressProgressShimmer && toolInvocation.kind === 'toolInvocation') {
					let wasPending = false;
					let wasGeneratingImage = false;
					lazilyCreatedPart.addDisposable(autorun(reader => {
						const state = toolInvocation.state.read(reader);
						const isPending = isBlockingToolState(state.type);
						const isGeneratingImage = isImageGenerationToolInProgress(toolInvocation, state);
						if (isPending !== wasPending || isGeneratingImage !== wasGeneratingImage) {
							wasPending = isPending;
							wasGeneratingImage = isGeneratingImage;
							this.updateWorkingProgress(templateData);
						}
					}));
				}
				this.handleRenderedCodeblocks(context.element, lazilyCreatedPart, codeBlockStartIndex, templateData);
			}
			return { domNode: lazilyCreatedPart.domNode, disposable: lazilyCreatedPart, part: lazilyCreatedPart, isVisible: lazilyCreatedPart.isVisible };
		};

		// handling for when we want to put tool invocations inside a thinking part
		const collapsedToolsMode = this.getCollapsedToolsMode();
		if (isResponseVM(context.element) && collapsedToolsMode !== CollapsedToolsDisplayMode.Off) {
			const { part: lastThinking, separatedFromReasoning } = this.getLastThinkingPartForGroupedItem(context, templateData);
			const shouldGroup = this.shouldGroupToolInvocation(context.content, context.contentIndex, context.element);

			// create thinking part if it doesn't exist yet
			if (!lastThinking && !IChatToolInvocation.isEffectivelyHidden(toolInvocation) && shouldGroup && shouldCreateGroupedThinkingPart(collapsedToolsMode, separatedFromReasoning)) {
				const thinkingPart = this.renderThinkingPart({
					kind: 'thinking',
				}, context, templateData);

				if (thinkingPart instanceof ChatThinkingContentPart) {
					const preserveFocus = partToReuse && dom.isAncestorOfActiveElement(partToReuse.domNode);
					// Append using factory - thinking part decides whether to render lazily
					toolInvocation.isAttachedToThinking = true;
					thinkingPart.appendItem(createToolPart, toolInvocation.toolId, toolInvocation, templateData.value, undefined, partToReuse);
					if (preserveFocus) {
						thinkingPart.expandContent();
					}
					retainedToolParts?.deleteAndLeak(toolInvocation.toolCallId);
					this.setupConfirmationTransitionWatcher(toolInvocation, thinkingPart, () => lazilyCreatedPart, createToolPart, context, templateData);
				}

				return thinkingPart;
			}

			if (shouldGroup) {
				if (lastThinking && !IChatToolInvocation.isEffectivelyHidden(toolInvocation)) {
					// Append using factory - thinking part decides whether to render lazily
					toolInvocation.isAttachedToThinking = true;
					lastThinking.appendItem(createToolPart, toolInvocation.toolId, toolInvocation, templateData.value, undefined, partToReuse);
					retainedToolParts?.deleteAndLeak(toolInvocation.toolCallId);
					this.setupConfirmationTransitionWatcher(toolInvocation, lastThinking, () => lazilyCreatedPart, createToolPart, context, templateData);
					return this.renderNoContent((other, followingContent, element) => lazilyCreatedPart ?
						lazilyCreatedPart.hasSameContent(other, followingContent, element) :
						toolInvocation.kind === other.kind, lastThinking);
				}
			} else {
				this.finalizeCurrentThinkingPart(context, templateData);
			}
		}

		// For cases not handled above (no thinking part, no subagent, etc.), create the part now
		const { part } = createToolPart();
		retainedToolParts?.deleteAndLeak(toolInvocation.toolCallId);
		// Watch for future confirmation transitions. The carousel of the widget that docks the chat's input requests hosts
		// the confirmation, as the tool confirmation observation puts it there, and the part keeps its transcript copy hidden.
		if (context.renderInputRequests !== false && this.configService.getValue<boolean>(ChatConfiguration.ToolConfirmationCarousel) &&
			toolInvocation.kind === 'toolInvocation' && isResponseVM(context.element) &&
			!isMcpToolInvocation(toolInvocation) && this.getInputRequestWidget(context.element.sessionResource)) {
			part.addDisposable(autorun(reader => {
				const state = toolInvocation.state.read(reader);
				if (!this.shouldRouteConfirmationToCarousel(toolInvocation, state)) {
					this.updateWorkingProgress(templateData);
				}
			}));
		}

		return part;
	}

	// watch for confirmation part transition when tool invocation is streaming
	private setupConfirmationTransitionWatcher(
		toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized,
		thinkingPart: ChatThinkingContentPart,
		getCreatedPart: () => ChatToolInvocationPart | undefined,
		createToolPart: () => { domNode: HTMLElement; disposable: ChatToolInvocationPart; part: ChatToolInvocationPart },
		context: IChatContentPartRenderContext,
		templateData: IChatListItemTemplate
	): void {
		if (context.renderInputRequests === false || toolInvocation.kind !== 'toolInvocation') {
			return;
		}

		const moveConfirmationWidgetOutOfThinking = (): ChatToolInvocationPart => {
			const createdPart = getCreatedPart();
			toolInvocation.isAttachedToThinking = false;
			let part: ChatToolInvocationPart;
			if (createdPart?.domNode) {
				part = createdPart;
				const wrapper = createdPart.domNode.parentElement;
				if (wrapper?.classList.contains('chat-thinking-tool-wrapper')) {
					wrapper.remove();
				}
				this.appendResponseContent(templateData, createdPart.domNode);
				// Decrement thinking part counters for the materialized item that was moved out.
				// removeMaterializedItem detaches the part from the thinking part's ownership
				// without disposing it, so transfer ownership to the template's moved-out
				// store which shares the lifecycle of `renderedParts`.
				thinkingPart.removeMaterializedItem(toolInvocation.toolCallId);
				(templateData.movedOutToolParts ??= new DisposableMap()).set(toolInvocation.toolCallId, createdPart);
			} else {
				thinkingPart.removeLazyItem(toolInvocation.toolId, toolInvocation.toolCallId);
				const { domNode, part: createdPart } = createToolPart();
				part = createdPart;
				(templateData.movedOutToolParts ??= new DisposableMap()).set(toolInvocation.toolCallId, createdPart);
				this.appendResponseContent(templateData, domNode);
			}
			this.finalizeCurrentThinkingPart(context, templateData);

			// if the thinking part is now completely empty (no tools, no thinking text)
			if (thinkingPart.isEffectivelyEmpty()) {
				thinkingPart.domNode?.remove();
				thinkingPart.dispose();
			}

			return part;
		};

		const isWorkingState = (type: IChatToolInvocation.StateKind) =>
			type === IChatToolInvocation.StateKind.Streaming || type === IChatToolInvocation.StateKind.Executing;

		const tryRouteConfirmationToCarousel = (): boolean => {
			if (!this.configService.getValue<boolean>(ChatConfiguration.ToolConfirmationCarousel) ||
				!isResponseVM(context.element) ||
				!isCarouselToolConfirmation(toolInvocation)) {
				return false;
			}

			if (!this.getInputRequestWidget(context.element.sessionResource)) {
				return false;
			}

			// The moved-out part keeps its transcript copy hidden while the carousel of the widget that docks the chat's input
			// requests hosts the confirmation, as the tool confirmation observation puts it there.
			const part = moveConfirmationWidgetOutOfThinking();

			part.addDisposable(autorun(reader => {
				const currentState = toolInvocation.state.read(reader);
				if (!this.shouldRouteConfirmationToCarousel(toolInvocation, currentState)) {
					this.updateWorkingProgress(templateData);
				}
			}));

			return true;
		};

		const currentState = toolInvocation.state.get();
		if (toolInvocationHasMcpAppData(toolInvocation)) {
			moveConfirmationWidgetOutOfThinking();
			return;
		}

		if (currentState.type === IChatToolInvocation.StateKind.WaitingForConfirmation) {
			if (!tryRouteConfirmationToCarousel()) {
				moveConfirmationWidgetOutOfThinking();
			}
			return;
		}
		if (currentState.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
			moveConfirmationWidgetOutOfThinking();
			return;
		}

		if (!isWorkingState(currentState.type)) {
			return;
		}

		let didMoveToolOut = false;
		const disposable = autorun(reader => {
			const state = toolInvocation.state.read(reader);
			toolInvocation.toolSpecificDataKind.read(reader);
			if (toolInvocationHasMcpAppData(toolInvocation)) {
				if (didMoveToolOut) {
					return;
				}
				didMoveToolOut = true;
				disposable.dispose();
				moveConfirmationWidgetOutOfThinking();
				return;
			}
			if (state.type === IChatToolInvocation.StateKind.WaitingForConfirmation || state.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
				if (didMoveToolOut) {
					return;
				}
				didMoveToolOut = true;
				disposable.dispose();
				if (state.type !== IChatToolInvocation.StateKind.WaitingForConfirmation || !tryRouteConfirmationToCarousel()) {
					moveConfirmationWidgetOutOfThinking();
				}
			}
		});

		thinkingPart.addDisposable(disposable);
	}

	private renderExtensionsContent(extensionsContent: IChatExtensionsContent, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): IChatContentPart | undefined {
		const part = this.instantiationService.createInstance(ChatExtensionsContentPart, extensionsContent);
		return part;
	}

	private renderHookPart(hookPart: IChatHookPart, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate, batchedSubagentParts?: Set<ChatSubagentContentPart>): IChatContentPart {
		if (!(hookPart.stopReason || hookPart.systemMessage)) {
			return this.renderNoContent(other => other.kind === 'hook' && other.hookType === hookPart.hookType);
		}

		if (hookPart.subAgentInvocationId) {
			const subagentPart = this.getSubagentPart(templateData.renderedParts, hookPart.subAgentInvocationId);
			if (subagentPart) {
				this.beginSubagentToolPresentationBatch(subagentPart, batchedSubagentParts);
				subagentPart.appendHookItem(() => {
					const part = this.instantiationService.createInstance(ChatHookContentPart, hookPart, context);
					return { domNode: part.domNode, disposable: part };
				}, hookPart);
				return this.renderNoContent(other => other.kind === 'hook' && other.hookType === hookPart.hookType && other.subAgentInvocationId === hookPart.subAgentInvocationId);
			}
		}

		// Only pin preTool/postTool hooks into the thinking part
		const shouldPinToThinking = hookPart.hookType === HookType.PreToolUse || hookPart.hookType === HookType.PostToolUse;
		if (shouldPinToThinking) {
			const hookTitle = hookPart.stopReason
				? (hookPart.toolDisplayName
					? localize('hook.thinking.blocked', "Blocked {0}", hookPart.toolDisplayName)
					: localize('hook.thinking.blockedGeneric', "Blocked by hook"))
				: (hookPart.toolDisplayName
					? localize('hook.thinking.warning', "Used {0}, but received a warning", hookPart.toolDisplayName)
					: localize('hook.thinking.warningGeneric', "Tool call received a warning"));

			let { part: thinkingPart } = this.getLastThinkingPartForGroupedItem(context, templateData);
			if (!thinkingPart) {
				// Create a thinking part if one doesn't exist yet (e.g. hook arrives before/with its tool in the same turn)
				const newThinking = this.renderThinkingPart({ kind: 'thinking' }, context, templateData);
				if (newThinking instanceof ChatThinkingContentPart) {
					thinkingPart = newThinking;
				}
			}

			if (thinkingPart) {
				thinkingPart.appendItem(() => {
					const part = this.instantiationService.createInstance(ChatHookContentPart, hookPart, context);
					return { domNode: part.domNode, disposable: part };
				}, hookTitle, undefined, templateData.value);
				return thinkingPart;
			}
		}

		const part = this.instantiationService.createInstance(ChatHookContentPart, hookPart, context);
		return part;
	}

	private renderPullRequestContent(pullRequestContent: IChatPullRequestContent, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): IChatContentPart | undefined {
		const part = this.instantiationService.createInstance(ChatPullRequestContentPart, pullRequestContent, context);
		return part;
	}

	private renderProgressTask(task: IChatTask | IChatTaskSerialized, templateData: IChatListItemTemplate, context: IChatContentPartRenderContext): IChatContentPart | undefined {
		if (!isResponseVM(context.element)) {
			return;
		}

		this.finalizeCurrentThinkingPart(context, templateData);

		const taskPart = this.instantiationService.createInstance(ChatTaskContentPart, task, this._contentReferencesListPool, this.chatContentMarkdownRenderer, context);
		return taskPart;
	}


	private renderConfirmation(context: IChatContentPartRenderContext, confirmation: IChatConfirmation, templateData: IChatListItemTemplate): IChatContentPart {
		const part = this.instantiationService.createInstance(ChatConfirmationContentPart, confirmation, context);
		return part;
	}

	private renderElicitation(context: IChatContentPartRenderContext, elicitation: IChatElicitationRequest | IChatElicitationRequestSerialized, templateData: IChatListItemTemplate): IChatContentPart {
		if (elicitation.kind === 'elicitationSerialized' ? elicitation.isHidden : elicitation.isHidden?.get()) {
			return this.renderNoContent(other => elicitation.kind === other.kind);
		}

		this.finalizeCurrentThinkingPart(context, templateData);

		const part = this.instantiationService.createInstance(ChatElicitationContentPart, elicitation, context);
		if (elicitation.kind === 'elicitation2' && this.isPersistentProgressEnabled()) {
			part.addDisposable(autorunSelfDisposable(reader => {
				if (elicitation.state.read(reader) !== ElicitationState.Pending) {
					reader.dispose();
					this.refreshProgressAfterInteraction(context, templateData);
				}
			}));
		}
		return part;
	}

	private renderQuestionCarousel(context: IChatContentPartRenderContext, carousel: IChatQuestionCarousel, templateData: IChatListItemTemplate): IChatContentPart {
		this.finalizeCurrentThinkingPart(context, templateData);
		this._notifyOnQuestionCarousel(context, carousel);

		// Backfill terminal correlation on the carousel from the originating request.
		// This keeps focus button / send_to_terminal correlation working even when
		// askQuestions couldn't stamp terminalId during tool execution.
		if (!carousel.terminalId && isResponseVM(context.element)) {
			const responseElement = context.element;
			const model = this.chatService.getSession(responseElement.sessionResource);
			const request = model?.getRequests().find(r => r.id === responseElement.requestId);
			if (request?.terminalExecutionId) {
				carousel.terminalId = request.terminalExecutionId;
				this.logService.trace(`ChatListItemRenderer#renderQuestionCarousel: backfilled terminalId=${carousel.terminalId} for request=${responseElement.requestId}`);
			} else {
				this.logService.trace(`ChatListItemRenderer#renderQuestionCarousel: no terminalExecutionId to backfill for request=${responseElement.requestId}`);
			}
		}

		const widget = isResponseVM(context.element) ? this.getDockingWidget(context.element.sessionResource) : undefined;
		// Only auto-focus if the chat input is empty AND focus is already within the chat widget
		// This prevents stealing focus from other VS Code UI (editor, terminal, etc.)
		const shouldAutoFocus = !!widget && dom.isAncestorOfActiveElement(widget.domNode) && widget.getInput() === '';
		const responseId = isResponseVM(context.element) ? context.element.requestId : undefined;
		const carouselKey = carousel.resolveId ?? `${responseId ?? ''}_${context.contentIndex}`;

		const handleSubmit = async (answers: Map<string, IChatQuestionAnswerValue> | undefined, part: ChatQuestionCarouselPart, byUser?: boolean) => {
			if (carousel.isUsed) {
				// Voice can answer the same form, so a queued click may land after it
				// has been submitted. Applying it would replace the spoken answer and
				// notify the extension twice.
				return;
			}
			// Mark the carousel as used and store the answers
			const answersRecord: IChatQuestionAnswers | undefined = answers ? Object.fromEntries(answers) : undefined;
			const storedAnswers = maskPasswordAnswers(carousel.questions, answersRecord);
			carousel.data = storedAnswers ?? {};
			carousel.isUsed = true;
			if (carousel instanceof ChatQuestionCarouselData) {
				carousel.draftAnswers = undefined;
				carousel.draftCurrentIndex = undefined;
				carousel.submittedByUser = byUser === true;
				carousel.completion.complete({ answers: answersRecord });
			}

			// Notify the extension about the carousel answers to resolve the deferred promise
			if (isResponseVM(context.element) && carousel.resolveId) {
				this.chatService.notifyQuestionCarouselAnswer(context.element.requestId, carousel.resolveId, storedAnswers);
			}

			// Remove from pending carousels
			this.removeCarouselFromTracking(context, part);

			// Clear from input part (clear only the submitted carousel by its key)
			widget?.input.clearQuestionCarousel(undefined, carouselKey);
			this.refreshProgressAfterInteraction(context, templateData);
		};

		// If carousel is already used or response is complete/canceled, render summary inline in the list
		const responseIsComplete = isResponseVM(context.element) && context.element.isComplete;
		const inputPartHasCarousel = widget?.input.questionCarousel !== undefined;

		if (carousel.isUsed || responseIsComplete) {
			if (responseIsComplete && !carousel.isUsed && isResponseVM(context.element) && carousel.resolveId) {
				carousel.data = {};
				carousel.isUsed = true;
				if (carousel instanceof ChatQuestionCarouselData) {
					carousel.draftAnswers = undefined;
					carousel.draftCurrentIndex = undefined;
					carousel.completion.complete({ answers: undefined });
				}
				this.chatService.notifyQuestionCarouselAnswer(context.element.requestId, carousel.resolveId, undefined);
				this.pendingQuestionCarousels.get(context.element.sessionResource)?.clear();
			}

			// Clear the carousel from the input area once it has been answered or when the
			// whole response completes. `carousel.isUsed` covers externally completed
			// flows (for example, a remote answer winning over the local input UI).
			if (inputPartHasCarousel) {
				if (carousel.isUsed) {
					widget?.input.clearQuestionCarousel(undefined, carouselKey);
				} else if (responseIsComplete && responseId) {
					widget?.input.clearQuestionCarousel(responseId);
				}
			}

			const part = this.instantiationService.createInstance(ChatQuestionCarouselPart, carousel, context, {
				shouldAutoFocus: false,
				onSubmit: async (answers, byUser) => handleSubmit(answers, part, byUser)
			});
			return part;
		}

		// Watch the pending carousel: once it is settled anywhere, or another widget docks it, its row renders it again
		const element = isResponseVM(context.element) ? context.element : undefined;
		const createWatch = (response: IChatResponseViewModel) => this.watchInputRequest(carousel, response, context, widget, () => widget?.input.clearQuestionCarousel(undefined, carouselKey));
		let watch: { isStale(): boolean } | undefined;
		const isStale = () => !!watch?.isStale();

		// Render the active carousel in the input part (above the input box, not while editing)
		const isEditing = !!this.viewModel?.editing;
		const part = isEditing ? undefined : widget?.input.renderQuestionCarousel(carousel, context, {
			shouldAutoFocus,
			isStale,
			onSubmit: async (answers, byUser) => handleSubmit(answers, part!, byUser)
		});

		// Render it in the list where this does not dock it, such as where another widget that shows the chat docks it
		if (!part) {
			const fallbackPart = this.instantiationService.createInstance(ChatQuestionCarouselPart, carousel, context, {
				shouldAutoFocus,
				isStale,
				onSubmit: async (answers, byUser) => handleSubmit(answers, fallbackPart, byUser)
			});
			if (element) {
				const inlineWatch = createWatch(element);
				watch = inlineWatch;
				fallbackPart.addDisposable(inlineWatch);
			}
			return fallbackPart;
		}
		if (element) {
			watch = this.watchDockedInputRequest(part, () => createWatch(element));
		}

		// Track the carousel for auto-skip when user submits a new message
		// Only add tracking if not already tracked (prevents duplicate tracking on re-render)
		if (isResponseVM(context.element) && carousel.allowSkip && !carousel.isUsed) {
			let carousels = this.pendingQuestionCarousels.get(context.element.sessionResource);
			if (!carousels) {
				carousels = new Set();
				this.pendingQuestionCarousels.set(context.element.sessionResource, carousels);
			}
			if (!carousels.has(part)) {
				carousels.add(part);

				// Clean up when the part is disposed
				part.addDisposable({ dispose: () => this.removeCarouselFromTracking(context, part) });
			}
		}

		// Return a placeholder that will re-render as a summary when the carousel is used or response is complete/stopped
		const placeholder = this.renderNoContent((other, _followingContent, element) => {
			// Re-render (return false) if:
			// - carousel was used/submitted
			// - response is complete (stopped)
			// - another widget docks it now, or this widget let go of it, such as as it showed no chat for a while
			if (carousel.isUsed || (isResponseVM(element) && element.isComplete) || isStale()) {
				return false;
			}
			// Use resolveId for comparison instead of object identity to handle re-rendering during scrolling
			if (other.kind === 'questionCarousel') {
				const otherCarousel = other as IChatQuestionCarousel;
				// Compare by resolveId if available, otherwise fall back to object identity
				if (carousel.resolveId && otherCarousel.resolveId) {
					return carousel.resolveId === otherCarousel.resolveId;
				}
				return other === carousel;
			}
			return false;
		});
		return placeholder;
	}

	private _getCarouselStableKey(context: IChatContentPartRenderContext, carousel: IChatQuestionCarousel): string | undefined {
		const requestId = isResponseVM(context.element) ? context.element.requestId : undefined;
		if (!requestId || !carousel.resolveId) {
			return undefined;
		}
		return `${requestId}::${carousel.resolveId}`;
	}

	private _notifyOnQuestionCarousel(context: IChatContentPartRenderContext, carousel: IChatQuestionCarousel): void {
		if (carousel.isUsed) {
			return;
		}

		// Only notify once per carousel to avoid duplicate toasts on rerender.
		// Use a stable key based on requestId + resolveId instead of object identity.
		const stableKey = this._getCarouselStableKey(context, carousel);
		if (stableKey ? this._notifiedQuestionCarousels.has(stableKey) : false) {
			return;
		}
		// Alert screen readers with the question
		const questionCount = carousel.questions.length;
		const question = carousel.questions.length > 0 && carousel.questions[0].message ? carousel.questions[0].message : localize('chat.questionCarouselNeedsInputSR', "Chat input required.");
		const stringQuestion = typeof question === 'string' ? question : question.value;
		const alertMessage = questionCount === 1
			? localize('chat.questionCarouselAlertOne', "Chat input required (1 question): {0}", stringQuestion)
			: localize('chat.questionCarouselAlertMany', "Chat input required ({0} questions): {1}", questionCount, stringQuestion);
		this.accessibilityService.alert(alertMessage);
		if (stableKey) {
			this._notifiedQuestionCarousels.add(stableKey);
		}

		// Play accessibility signal regardless of notification setting
		const signalMessage = questionCount === 1
			? localize('chat.questionCarouselSignalOne', "Chat needs your input (1 question).")
			: localize('chat.questionCarouselSignalMany', "Chat needs your input ({0} questions).", questionCount);
		this.accessibilitySignalService.playSignal(AccessibilitySignal.chatUserActionRequired, { allowManyInParallel: true, customAlertMessage: signalMessage });

		// OS toast notification is handled by ChatWindowNotifier
	}

	private renderPlanReview(context: IChatContentPartRenderContext, review: IChatPlanReview, templateData: IChatListItemTemplate): IChatContentPart {
		const widget = isResponseVM(context.element) ? this.getDockingWidget(context.element.sessionResource) : undefined;
		const responseId = isResponseVM(context.element) ? context.element.requestId : undefined;
		const reviewKey = review.resolveId ?? `${responseId ?? ''}_${context.contentIndex}`;

		// A pending plan review blocks the agent on user input, so stop any
		// active thinking part — parity with elicitation / question carousel.
		this.finalizeCurrentThinkingPart(context, templateData);

		const handleSubmit = (result: IChatPlanReviewResult) => {
			// Another widget that shows the chat may have settled it already: its result stands
			if (review.isUsed) {
				return;
			}
			review.data = result;
			review.isUsed = true;
			if (review instanceof ChatPlanReviewData) {
				review.submittedByUser = true;
				review.completion.complete(result);
			}
			widget?.input.clearPlanReview(undefined, reviewKey);
			this.refreshProgressAfterInteraction(context, templateData);
		};

		// Once the response is complete without a user response, mark the
		// review as used and clear any docked widget. This matches the
		// no-answer cancellation path in ChatToolConfirmationCarouselPart.
		const responseIsComplete = isResponseVM(context.element) && context.element.isComplete;
		if (responseIsComplete && !review.isUsed) {
			review.isUsed = true;
			if (review instanceof ChatPlanReviewData) {
				review.completion.complete(undefined);
			}
		}
		// Always clear the docked widget once the response is complete —
		// `isUsed` may already be true if the response was cancelled (see
		// `ChatResponseModel.cancel()` → `ChatPlanReviewData.dismiss()`),
		// in which case the branch above is skipped but the widget above
		// the input still needs to go.
		if (responseIsComplete && responseId) {
			widget?.input.clearPlanReview(responseId);
		}

		// Build the inline progress message. While pending: "Plan review
		// required" with a spinner. Once answered: the action that was
		// taken (e.g. "Approved plan", "Provided feedback"). The actual
		// feedback text is rendered as a separate markdown block beneath
		// rather than collapsed onto the progress line.
		const renderProgress = (isStale?: () => boolean): IChatContentPart => {
			if (context.suppressProgressShimmer && !review.isUsed) {
				return this.renderNoContent(other => other === review && !review.isUsed && !isStale?.());
			}
			const message = this.getPlanReviewProgressMessage(review);
			if (!message) {
				return this.renderNoContent(other => other.kind === 'planReview' && !(!review.isUsed && isStale?.()));
			}
			// Capture the used state at render time. `other` and `review`
			// are typically the same mutable object, so comparing
			// `other.isUsed` against `review.isUsed` would always match.
			// Snapshotting here lets `hasSameContent` detect the
			// pending → used transition and trigger a re-render.
			const renderedAsUsed = !!review.isUsed;
			const isPending = !renderedAsUsed;
			const content = buildPlanReviewProgressContent(review, message);
			const progressPart = this.instantiationService.createInstance(
				ChatProgressContentPart,
				{ content },
				this.chatContentMarkdownRenderer,
				context,
				/* forceShowSpinner */ isPending,
				/* forceShowMessage */ true,
				/* icon */ isPending ? undefined : Codicon.check,
				undefined,
				/* shimmer */ isPending,
				undefined,
			);
			return {
				domNode: progressPart.domNode,
				dispose: () => progressPart.dispose(),
				hasSameContent: (other, _followingContent, _element) => {
					if (other.kind !== 'planReview') {
						return false;
					}
					// Re-render when the used state flips so we transition
					// from "Plan review required" to the final action label.
					if (!!review.isUsed !== renderedAsUsed) {
						return false;
					}
					// Another widget docks it now, or this widget let go of it, while still pending: render it again
					if (!review.isUsed && isStale?.()) {
						return false;
					}
					if (review.resolveId && other.resolveId) {
						return review.resolveId === other.resolveId;
					}
					return other === review;
				},
			};
		};

		// If the review has been answered (or the response is complete), the
		// docked widget is gone. Render only the final progress line.
		if (review.isUsed) {
			return renderProgress();
		}

		// Watch the pending review: once it is settled anywhere, or another widget docks it, its row renders it again
		const element = isResponseVM(context.element) ? context.element : undefined;
		const createWatch = (response: IChatResponseViewModel) => this.watchInputRequest(review, response, context, widget, () => widget?.input.clearPlanReview(undefined, reviewKey));
		let watch: { isStale(): boolean } | undefined;
		const isStale = () => !!watch?.isStale();

		// Dock the active review above the chat input (not while editing).
		const isEditing = !!this.viewModel?.editing;
		const dockedPart = isEditing ? undefined : widget?.input.renderPlanReview(review, context, {
			onSubmit: handleSubmit,
		});

		// Render it in the list where this does not dock it, such as where another widget that shows the chat docks it
		if (!dockedPart) {
			const fallbackPart = this.instantiationService.createInstance(ChatPlanReviewPart, review, context, {
				onSubmit: handleSubmit,
				isStale,
			});
			if (element) {
				const inlineWatch = createWatch(element);
				watch = inlineWatch;
				fallbackPart.addDisposable(inlineWatch);
			}
			return fallbackPart;
		}
		if (element) {
			watch = this.watchDockedInputRequest(dockedPart, () => createWatch(element));
		}

		return renderProgress(isStale);
	}

	private getPlanReviewProgressMessage(review: IChatPlanReview): string | undefined {
		if (!review.isUsed) {
			return localize('chat.planReview.required', "Plan review required");
		}
		const result = review.data;
		if (!result) {
			return undefined;
		}
		if (result.rejected) {
			return localize('chat.planReview.rejected', "Rejected plan");
		}
		if (result.feedback) {
			return localize('chat.planReview.feedback', "Provided feedback");
		}
		const action = review.actions.find(a => a.label === result.action);
		if (action?.permissionLevel === 'autopilot') {
			return localize('chat.planReview.autopilot', "Started implementation with Autopilot");
		}
		return localize('chat.planReview.approved', "Approved plan");
	}

	private removeCarouselFromTracking(context: IChatContentPartRenderContext, part: ChatQuestionCarouselPart): void {
		if (isResponseVM(context.element)) {
			const carousels = this.pendingQuestionCarousels.get(context.element.sessionResource);
			if (carousels) {
				carousels.delete(part);
			}
		}
	}

	private renderChangesSummary(content: IChatChangesSummaryPart, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): IChatContentPart {
		const part = this.instantiationService.createInstance(ChatCheckpointFileChangesSummaryContentPart, content, context, this._changesSummaryFileListPool);
		return part;
	}

	private readonly turnPillsDisclosureState = new WeakMap<IChatRequestViewModel | IChatResponseViewModel, IChatTurnPillsDisclosureState>();

	private renderTurnPills(content: IChatTurnPillsPart, context: IChatContentPartRenderContext): IChatContentPart {
		let disclosureState = this.turnPillsDisclosureState.get(context.element);
		if (!disclosureState) {
			disclosureState = { open: false };
			this.turnPillsDisclosureState.set(context.element, disclosureState);
		}
		return this.instantiationService.createInstance(ChatTurnPillsContentPart, content, context, this._changesSummaryFileListPool, disclosureState);
	}

	private renderAttachments(variables: readonly IChatRequestVariableEntry[], sessionResource: URI, contentReferences: ReadonlyArray<IChatContentReference> | undefined, modelId: string | undefined, templateData: IChatListItemTemplate, resolvedModelId?: string) {
		return this.instantiationService.createInstance(ChatAttachmentsContentPart, {
			variables,
			sessionResource,
			contentReferences,
			modelId,
			resolvedModelId,
			domNode: undefined,
			hoverDelegate: this._requestAttachmentHoverDelegate,
		});
	}

	private renderTextEdit(context: IChatContentPartRenderContext, chatTextEdit: IChatTextEditGroup, templateData: IChatListItemTemplate): IChatContentPart {
		const textEditPart = this.instantiationService.createInstance(ChatTextEditContentPart, chatTextEdit, context, this.rendererOptions, this._diffEditorPool, this._currentLayoutWidth.get());
		return textEditPart;
	}

	private renderExternalEdit(content: IChatExternalEdit, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): IChatContentPart {
		const editPart = this.instantiationService.createInstance(ChatExternalEditContentPart, content, context);
		const partId = `externalEdit-${content.uri.toString()}-${content.undoStopId ?? ''}`;
		if (content.subAgentInvocationId && isResponseVM(context.element)) {
			const subagentPart = this.getSubagentPart(templateData.renderedParts, content.subAgentInvocationId);
			if (subagentPart) {
				subagentPart.appendEditItem(() => ({ domNode: editPart.domNode, disposable: editPart }), partId, editPart, editPart);
				const shim = this.renderNoContent((other, followingContent, element) =>
					other.kind === 'externalEdit' && other.undoStopId === content.undoStopId && editPart.hasSameContent(other, followingContent, element));
				this.subagentEditItems.set(shim, { subagentPart, partId });
				return shim;
			}
		}

		// Pin the pill into the surrounding thinking part so diff stats bubble
		// up into the thinking title. The list renderer pinning logic above
		// already routes externalEdit kinds through this path.
		const collapsedToolsMode = this.getCollapsedToolsMode();
		if (isResponseVM(context.element) && collapsedToolsMode !== CollapsedToolsDisplayMode.Off && this.shouldPinPart(content, context.element)) {
			const { part: lastThinking, separatedFromReasoning } = this.getLastThinkingPartForGroupedItem(context, templateData);
			if (!lastThinking && shouldCreateGroupedThinkingPart(collapsedToolsMode, separatedFromReasoning)) {
				const thinkingPart = this.renderThinkingPart({ kind: 'thinking' }, context, templateData);
				if (thinkingPart instanceof ChatThinkingContentPart) {
					// New thinking part owns the edit pill via eagerDisposable.
					// We return the thinking part (not editPart) so renderedParts
					// stores the thinking part — no double ownership.
					thinkingPart.appendItem(
						() => ({ domNode: editPart.domNode, disposable: editPart }),
						partId,
						content,
						templateData.value,
						editPart,
						editPart,
					);
				}
				return thinkingPart;
			}
			if (lastThinking) {
				// Thinking part takes ownership via eagerDisposable; we return
				// a no-content shim so renderedParts does not also own editPart
				// (that would double-dispose).
				lastThinking.appendItem(
					() => ({ domNode: editPart.domNode, disposable: editPart }),
					partId,
					content,
					templateData.value,
					editPart,
					editPart,
				);
				return this.renderNoContent(other => other.kind === content.kind, lastThinking);
			}
		}

		return editPart;
	}

	private renderMarkdown(markdown: IChatMarkdownContent, templateData: IChatListItemTemplate, context: IChatContentPartRenderContext): IChatContentPart {
		const element = context.element;
		const isBlankMarkdown = !markdown.content.value.trim();
		// Don't finalize thinking if the markdown has an incomplete codeblock with a
		// vscode_codeblock_uri tag — the isEdit annotation may not have arrived yet.
		// Only check codeblocks that contain a URI tag to avoid catching regular non-edit codeblocks.
		const hasPendingEditCodeblock = isResponseVM(element) && !element.isComplete
			&& hasCodeblockUriTag(markdown.content.value)
			&& !codeblockHasClosingBackticks(markdown.content.value);
		if (!markdown.codeblockUri?.subAgentInvocationId && !this.hasEditCodeblockUri(markdown) && !isBlankMarkdown && !hasPendingEditCodeblock) {
			this.finalizeCurrentThinkingPart(context, templateData);
		}
		const fillInIncompleteTokens = isResponseVM(element) && (!element.isComplete || element.isCanceled || element.errorDetails?.responseIsFiltered || element.errorDetails?.responseIsIncomplete || !!element.renderData);
		const codeBlockStartIndex = context.codeBlockStartIndex;
		const markdownPart = templateData.instantiationService.createInstance(ChatMarkdownContentPart, markdown, context, this._editorPool, fillInIncompleteTokens, codeBlockStartIndex, this.chatContentMarkdownRenderer, undefined, () => this._currentLayoutWidth.get(), {
			codeBlockRenderOptions: this.rendererOptions.codeBlockRenderOptions,
			renderHtmlPreviews: templateData.renderedHtmlPreviews,
			nativeComponents: templateData.renderedNativeComponents,
			workPresentations: templateData.renderedWorkPresentations,
			renderInlineAttachment: isRequestVM(element) ? this.createInlineRequestAttachmentRenderer(element) : undefined,
		});
		markdownPart.addDisposable(markdownPart.onDidChangeHeight(() => this.fireItemHeightChange(templateData)));
		if (isRequestVM(element)) {
			markdownPart.domNode.tabIndex = 0;
			if (!element.isPendingRequestHandoff && !isNextActionPredictionSteerMessage(element.agentHostMetadata) && this.configService.getValue<string>('chat.editRequests') === 'inline' && this.rendererOptions.editable) {
				markdownPart.domNode.classList.add('clickable');
				markdownPart.addDisposable(dom.addDisposableListener(markdownPart.domNode, dom.EventType.CLICK, (e: MouseEvent) => {
					if (this.viewModel?.editing?.id === element.id) {
						return;
					}

					if (isAnchorTarget(e.target)) {
						return;
					}
					const clickedElement = e.target as HTMLElement;

					// Don't handle if there's a text selection in the window
					const selection = dom.getWindow(templateData.rowContainer).getSelection();
					if (selection && !selection.isCollapsed && selection.toString().length > 0) {
						return;
					}

					// Don't handle if there's a selection in code block
					const monacoEditor = dom.findParentWithClass(clickedElement, 'monaco-editor');
					if (monacoEditor) {
						const editorPart = Array.from(this.editorsInUse()).find(editor =>
							editor.element.contains(monacoEditor));

						if (editorPart?.editor.getSelection()?.isEmpty() === false) {
							return;
						}
					}

					e.preventDefault();
					e.stopPropagation();
					this._onDidClickRequest.fire(templateData);
				}));
				markdownPart.addDisposable(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), markdownPart.domNode, localize('requestMarkdownPartTitle', "Click to Edit"), { trapFocus: true }));
			}
			markdownPart.addDisposable(dom.addDisposableListener(markdownPart.domNode, dom.EventType.FOCUS, () => {
				this.hoverVisible(templateData.requestHover);
			}));
			markdownPart.addDisposable(dom.addDisposableListener(markdownPart.domNode, dom.EventType.BLUR, () => {
				this.hoverHidden(templateData.requestHover);
			}));
		}

		if (!dom.findParentWithClass(templateData.rowContainer, 'monaco-tree-sticky-row')) {
			this.handleRenderedCodeblocks(element, markdownPart, codeBlockStartIndex, templateData);
		}

		const isComplete = this.isCodeblockComplete(markdown, context.element);
		if (isResponseVM(context.element)) {
			const subAgentInvocationId = markdown.codeblockUri?.subAgentInvocationId ?? extractSubAgentInvocationIdFromText(markdown.content.value);
			if (subAgentInvocationId) {
				const subagentPart = this.getSubagentPart(templateData.renderedParts, subAgentInvocationId);
				if (subagentPart && markdownPart?.domNode && isComplete) {
					subagentPart.appendEditItem(
						() => ({ domNode: markdownPart.domNode, disposable: markdownPart }),
						markdownPart.codeblocksPartId,
						markdownPart,
						markdownPart,
					);
					const shim = this.renderNoContent(other =>
						other.kind === 'markdownContent'
						&& other.content.value === markdown.content.value
						&& (other.codeblockUri?.subAgentInvocationId ?? extractSubAgentInvocationIdFromText(other.content.value)) === subAgentInvocationId
						&& other.codeblockUri === markdown.codeblockUri);
					this.subagentEditItems.set(shim, { subagentPart, partId: markdownPart.codeblocksPartId });
					return shim;
				}
			}
		}

		const collapsedToolsMode = this.getCollapsedToolsMode();
		if (isResponseVM(context.element) && collapsedToolsMode !== CollapsedToolsDisplayMode.Off) {
			const shouldPin = this.shouldPinPart(markdown, context.element);
			if (markdownPart?.domNode && shouldPin && isComplete) {
				// create thinking part if it doesn't exist yet
				const { part: lastThinking, separatedFromReasoning } = this.getLastThinkingPartForGroupedItem(context, templateData);
				if (!lastThinking && shouldCreateGroupedThinkingPart(collapsedToolsMode, separatedFromReasoning)) {
					const thinkingPart = this.renderThinkingPart({
						kind: 'thinking',
					}, context, templateData);

					if (thinkingPart instanceof ChatThinkingContentPart) {
						// Factory wrapping already-created markdown part
						thinkingPart.appendItem(
							() => ({ domNode: markdownPart.domNode, disposable: markdownPart }),
							markdownPart.codeblocksPartId,
							markdown,
							templateData.value,
							markdownPart,
							markdownPart,
						);
					}

					return thinkingPart;
				}

				if (lastThinking) {
					// Factory wrapping already-created markdown part.
					// No eagerDisposable needed here because the markdownPart is returned
					// from this method and tracked directly in renderedParts, so it will
					// be disposed by clearRenderedParts.
					lastThinking.appendItem(
						() => ({ domNode: markdownPart.domNode, disposable: markdownPart }),
						markdownPart.codeblocksPartId,
						markdown,
						templateData.value,
						markdownPart
					);
					this.thinkingPartOwners.set(markdownPart, lastThinking);
				}
			} else if (!shouldPin && !isBlankMarkdown && !hasPendingEditCodeblock) {
				this.finalizeCurrentThinkingPart(context, templateData);
			}
		}

		return markdownPart;
	}

	renderThinkingPart(content: IChatThinkingPart, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): IChatContentPart {
		// TODO @justschen @karthiknadig: remove this when OSWE moves off commentary channel
		if (!content.id) {
			content.id = Date.now().toString();
		}

		// Determine if this thinking part is already complete based on look-ahead
		// (i.e., there are subsequent parts that won't be pinned to this thinking part)
		const element = isResponseVM(context.element) ? context.element : undefined;
		const streamingCompleted = this.isThinkingLookAheadComplete(context, element);
		const toolChain = !!context.suppressProgressShimmer && !context.isConversation && context.content[context.contentIndex]?.kind !== 'thinking';
		const thinkingContext = toolChain ? { ...context, isToolChain: true } : context;
		const lastThinkingPart = this.getLastThinkingPart(templateData.renderedParts, context.contentIndex);
		if (lastThinkingPart && !context.isConversation && (context.suppressProgressShimmer ? lastThinkingPart.isToolChain !== toolChain
			: lastThinkingPart.hasGroupedItems() && shouldStartNewCollapsedThinkingGroup(getEffectiveThinkingDisplayMode(this.configService, this.contextKeyService, context.readOnly), 'items', 'reasoning'))) {
			this.finalizeCurrentThinkingPart(context, templateData);
		}

		// if array, we do a naive part by part rendering for now
		if (Array.isArray(content.value)) {
			if (content.value.length < 1) {
				const lastThinking = this.getLastThinkingPart(templateData.renderedParts, context.contentIndex);
				lastThinking?.finalizeTitleIfDefault();
				return this.renderNoContent(other => content.kind === other.kind, lastThinking);
			}
			// A conversation section keeps collecting reasoning between response text.
			let lastPart: IChatContentPart | undefined = context.isConversation ? this.getLastThinkingPart(templateData.renderedParts, context.contentIndex) : undefined;
			for (const item of content.value) {
				if (item) {
					const itemContent = { ...content, value: item };
					const lastThinkingPart = lastPart instanceof ChatThinkingContentPart && lastPart.getIsActive() ? lastPart : undefined;
					if (lastThinkingPart) {
						lastThinkingPart.setupThinkingContainer(itemContent, content);
					} else {
						const itemPart = templateData.instantiationService.createInstance(ChatThinkingContentPart, itemContent, thinkingContext, this.chatContentMarkdownRenderer, streamingCompleted);
						itemPart.setThinkingPartSource(itemContent, content);
						lastPart = itemPart;
					}
				}
			}
			return lastPart ?? this.renderNoContent(other => content.kind === other.kind);
			// non-array, handle case where we are currently thinking vs. starting a new thinking part
		} else {
			const lastActiveThinking = this.getLastThinkingPart(templateData.renderedParts, context.contentIndex);
			if (lastActiveThinking) {
				lastActiveThinking.setupThinkingContainer(content);
				return lastActiveThinking;
			} else {
				const part = templateData.instantiationService.createInstance(ChatThinkingContentPart, content, thinkingContext, this.chatContentMarkdownRenderer, streamingCompleted);
				return part;
			}

		}
	}

	disposeElement(node: ITreeNode<ChatTreeItem, FuzzyScore>, index: number, templateData: IChatListItemTemplate, details?: IListElementRenderDetails): void {
		this.traceLayout('disposeElement', () => `Disposing element, index=${index}`, index);
		this.pendingHeightUpdates.deleteAndDispose(templateData);
		this.pendingWorkingProgressUpdates.delete(templateData);
		if (details?.onScroll && node.element === this.stickyProgressResponse) {
			// Relocate before the list detaches the row and drops keyboard focus.
			this.moveWorkingProgress(this.stickyProgressContainer);
		}
		templateData.scheduledRequestHadFocus = !details?.onScroll && isScheduledRequestVM(node.element)
			&& (templateData.scheduledRequestHadFocus || dom.isAncestorOfActiveElement(templateData.rowContainer));
		templateData.elementDisposables.clear();
		templateData.scheduledRequestDisposables.clear();
		templateData.scheduledRequestAnchor = undefined;
		const ownsElementMappings = this.templateDataByRequestId.get(node.element.id) === templateData;

		if (templateData.currentElement && !this.viewModel?.editing) {
			// Only delete if the map currently points to this template instance,
			// to avoid removing the main row's entry when a sticky scroll row is disposed.
			const mapped = this.templateDataByRequestId.get(templateData.currentElement.id);
			if (mapped === templateData) {
				this.templateDataByRequestId.delete(templateData.currentElement.id);
			}
		}

		// These maps are only read for the focused response which is always visible,
		// so we can clean up entries for elements that leave the viewport.
		if (ownsElementMappings) {
			const codeBlocks = this.codeBlocksByResponseId.get(node.element.id);
			if (codeBlocks) {
				for (const info of codeBlocks) {
					if (info?.uri) {
						this.codeBlocksByEditorUri.delete(info.uri);
					}
				}
				this.codeBlocksByResponseId.delete(node.element.id);
			}
		}
		this.fileTreesByResponseId.delete(node.element.id);
		this.focusedFileTreesByResponseId.delete(node.element.id);

		if (isRequestVM(node.element) && node.element.id === this.viewModel?.editing?.id && details?.onScroll) {
			this._onDidDispose.fire(templateData);
		}

		// Don't retain the toolbar context which includes chat viewmodels
		if (templateData.titleToolbar) {
			templateData.titleToolbar.context = undefined;
		}
		templateData.footerToolbar.context = undefined;
		templateData.checkpointToolbar.context = undefined;
		templateData.checkpointRestoreToolbar.context = undefined;
		// The footer hover is template-scoped, so it outlives the element unless
		// released here; a virtualized row would otherwise keep showing (and
		// retaining) the previous element's token breakdown.
		templateData.responseTokenStatsHover.clear();
	}

	private renderMcpServersInteractionRequired(content: IChatMcpServersStarting | IChatMcpServersStartingSerialized, context: IChatContentPartRenderContext, templateData: IChatListItemTemplate): IChatContentPart {
		return this.instantiationService.createInstance(ChatMcpServersInteractionContentPart, content, context);
	}

	private renderDisabledClaudeHooks(content: IChatDisabledClaudeHooksPart, context: IChatContentPartRenderContext): IChatContentPart {
		return this.instantiationService.createInstance(ChatDisabledClaudeHooksContentPart, context);
	}

	disposeTemplate(templateData: IChatListItemTemplate): void {
		this.pendingHeightUpdates.deleteAndDispose(templateData);
		this.pendingWorkingProgressUpdates.delete(templateData);
		this.clearRenderedParts(templateData);
		templateData.templateDisposables.dispose();
	}

	private hoverVisible(requestHover: HTMLElement) {
		requestHover.style.opacity = '1';
	}

	private hoverHidden(requestHover: HTMLElement) {
		requestHover.style.opacity = '0';
	}

}

export class ChatListDelegate extends CachedListVirtualDelegate<ChatTreeItem> {
	constructor(
		private readonly defaultElementHeight: number,
	) {
		super();
	}

	protected estimateHeight(element: ChatTreeItem): number {
		// currentRenderedHeight is not load-bearing here- probably if it's ever set, then the superclass cache will have the height.
		return element.currentRenderedHeight ?? this.defaultElementHeight;
	}

	getTemplateId(element: ChatTreeItem): string {
		return ChatListItemRenderer.ID;
	}

	hasDynamicHeight(element: ChatTreeItem): boolean {
		return true;
	}

	getMeasuredHeight(element: ChatTreeItem): number | undefined {
		return this.getCachedHeight(element);
	}
}

/**
 * Check if a tool invocation is the parent subagent tool (the tool that spawns a subagent).
 * A parent subagent tool has subagent toolSpecificData but no subAgentInvocationId.
 */
function isParentSubagentTool(invocation: IChatToolInvocation | IChatToolInvocationSerialized): boolean {
	return invocation.toolSpecificData?.kind === 'subagent' && !invocation.subAgentInvocationId;
}

/**
 * Get the subagent invocation ID for grouping tools.
 * For parent subagent tools, use their toolCallId.
 * For child tools, use their subAgentInvocationId.
 */
function getSubagentId(invocation: IChatToolInvocation | IChatToolInvocationSerialized): string | undefined {
	if (isParentSubagentTool(invocation)) {
		return invocation.toolCallId;
	}
	return invocation.subAgentInvocationId;
}

/**
 * Check if a tool invocation is part of a subagent (either parent or child).
 */
function isSubagentToolInvocation(invocation: IChatToolInvocation | IChatToolInvocationSerialized): boolean {
	return !!getSubagentId(invocation);
}

function isActiveSubagentToolInvocation(invocation: IChatToolInvocation | IChatToolInvocationSerialized): boolean {
	// A Copilot Fusion pass shown inline is a step of the response, not a subagent.
	return invocation.toolSpecificData?.kind === 'subagent'
		&& !invocation.toolSpecificData.fusionPass
		&& (invocation.toolSpecificData.isActive ?? !IChatToolInvocation.isComplete(invocation));
}

export function getWorkingProgressRelevantParts(parts: readonly IChatRendererContent[]): IChatRendererContent[] {
	return parts.filter(part => {
		if (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') {
			return !isSubagentToolInvocation(part);
		}
		if (part.kind === 'hook' || part.kind === 'externalEdit') {
			return !part.subAgentInvocationId;
		}
		return part.kind !== 'markdownContent' || !(part.codeblockUri?.subAgentInvocationId ?? extractSubAgentInvocationIdFromText(part.content.value));
	});
}

export function endsWithActiveSubagentContent(parts: readonly IChatRendererContent[]): boolean {
	const lastPart = findLastMeaningfulPart(parts.filter(part => !isNestedSubagentContent(part)
		&& !((part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') && IChatToolInvocation.isEffectivelyHidden(part))));
	if (!lastPart || (lastPart.kind !== 'toolInvocation' && lastPart.kind !== 'toolInvocationSerialized')) {
		return false;
	}
	return isActiveSubagentToolInvocation(lastPart);
}

function isNestedSubagentContent(part: IChatRendererContent): boolean {
	if (part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized') {
		return !!part.subAgentInvocationId;
	}
	if (part.kind === 'hook' || part.kind === 'externalEdit') {
		return !!part.subAgentInvocationId;
	}
	return part.kind === 'markdownContent' && !!(part.codeblockUri?.subAgentInvocationId ?? extractSubAgentInvocationIdFromText(part.content.value));
}

export function endsWithCompletedQuestionInteraction(parts: readonly IChatRendererContent[]): boolean {
	const lastPart = findLastMeaningfulPart(parts);
	if (!lastPart) {
		return false;
	}
	if (lastPart.kind === 'questionCarousel') {
		return !!lastPart.isUsed;
	}
	return (lastPart.kind === 'toolInvocation' || lastPart.kind === 'toolInvocationSerialized')
		&& isAskQuestionsToolInvocation(lastPart)
		&& IChatToolInvocation.isComplete(lastPart);
}

export type PersistentProgressState = 'active' | 'question' | 'confirmation' | 'planReview' | 'imageGeneration';

/** Tool states that block the response on the user rather than on the model. */
export function isBlockingToolState(state: IChatToolInvocation.StateKind): boolean {
	return state === IChatToolInvocation.StateKind.WaitingForConfirmation
		|| state === IChatToolInvocation.StateKind.WaitingForPostApproval
		|| state === IChatToolInvocation.StateKind.WaitingForAuthentication;
}

export function getPersistentProgressState(parts: readonly IChatRendererContent[], pendingConfirmationCount: number, hasActiveConfirmationCarousel: boolean): PersistentProgressState {
	if (parts.some(part => part.kind === 'planReview' && !part.isUsed)) {
		return 'planReview';
	}
	let answeredQuestionAfter = false;
	for (let index = parts.length - 1; index >= 0; index--) {
		const part = parts[index];
		if (part.kind === 'questionCarousel') {
			if (!part.isUsed) {
				return 'question';
			}
			answeredQuestionAfter = true;
		} else if ((part.kind === 'toolInvocation' || part.kind === 'toolInvocationSerialized')
			&& isAskQuestionsToolInvocation(part)
			&& !IChatToolInvocation.isComplete(part)
			&& !IChatToolInvocation.isStreaming(part)
			&& !answeredQuestionAfter) {
			return 'question';
		}
	}
	if (pendingConfirmationCount > 0
		|| hasActiveConfirmationCarousel
		|| parts.some(part => part.kind === 'elicitation2' && part.state.get() === ElicitationState.Pending)
		|| parts.some(part => part.kind === 'confirmation' && !part.isUsed)) {
		return 'confirmation';
	}
	if (getWorkingProgressRelevantParts(parts).some(part => part.kind === 'toolInvocation' && isImageGenerationToolInProgress(part))) {
		return 'imageGeneration';
	}
	return 'active';
}

export function isWaitingForMcpServers(parts: readonly IChatRendererContent[]): boolean {
	return parts.some(part => part.kind === 'mcpServersStartingSlow' && part.servers.get().length > 0);
}

/**
 * The participant-authored progress text a persistent footer should show instead of a generic
 * working phrase. Only trailing progress messages qualify: they are hidden once anything follows
 * them, so the footer is their only surface. A pending progress task keeps its own visible row
 * (and announcement), so repeating it here would show the text twice.
 */
export function getTrailingProgressLabel(parts: readonly IChatRendererContent[]): IMarkdownString | undefined {
	const lastPart = parts.at(-1);
	return lastPart?.kind === 'progressMessage' ? lastPart.content : undefined;
}

/** Copilot CLI shell tools that read from a background shell session, matched like {@link isReadAgentToolInvocation}. */
const BACKGROUND_TERMINAL_READ_TOOL_NAMES: readonly string[] = [TerminalToolId.GetTerminalOutput, 'read_bash', 'read_powershell'];

export interface IPersistentBackgroundActivity {
	readonly activeSubagentCount: number;
	readonly activeBackgroundTerminalCount: number;
}

export function getPersistentBackgroundActivity(parts: readonly IChatRendererContent[]): IPersistentBackgroundActivity {
	const activeSubagents = new Set<string>();
	const activeBackgroundTerminals = new Set<string>();
	for (const part of parts) {
		if (part.kind !== 'toolInvocation' && part.kind !== 'toolInvocationSerialized') {
			continue;
		}
		if (isActiveSubagentToolInvocation(part)) {
			activeSubagents.add(part.toolCallId);
		}
		if (isActiveBackgroundTerminalToolInvocation(part)) {
			activeBackgroundTerminals.add(part.toolCallId);
		}
	}
	return {
		activeSubagentCount: activeSubagents.size,
		activeBackgroundTerminalCount: activeBackgroundTerminals.size,
	};
}

function matchesToolName(invocation: IChatToolInvocation | IChatToolInvocationSerialized, name: string): boolean {
	return invocation.toolId === name || invocation.toolId.endsWith(`__${name}`);
}

/** Whether the tool call blocks the parent until a background agent reports back. */
function isReadAgentToolInvocation(invocation: IChatToolInvocation | IChatToolInvocationSerialized): boolean {
	return matchesToolName(invocation, 'read_agent');
}

/** Whether the tool call blocks the parent on output from a background terminal. */
function isReadTerminalToolInvocation(invocation: IChatToolInvocation | IChatToolInvocationSerialized): boolean {
	return BACKGROUND_TERMINAL_READ_TOOL_NAMES.some(name => matchesToolName(invocation, name));
}

/**
 * Content that reflects the parent's own activity. Nested subagent content, markers, and hidden
 * tools say nothing about whether the parent is working or waiting.
 */
function isParentFlowContent(part: IChatRendererContent): boolean {
	if (isNestedSubagentContent(part)) {
		return false;
	}
	switch (part.kind) {
		case 'working':
		case 'undoStop':
		case 'references':
		case 'codeCitations':
			return false;
		case 'toolInvocation':
		case 'toolInvocationSerialized':
			return !IChatToolInvocation.isEffectivelyHidden(part);
		case 'markdownContent':
			return part.content.value.trim().length > 0;
		default:
			return true;
	}
}

/** Reports known background work independently of the parent's flow, falling back to explicit blocking reads. */
export function getPersistentActivityLabel(
	parts: readonly IChatRendererContent[],
	inheritedActivity: IPersistentBackgroundActivity = { activeSubagentCount: 0, activeBackgroundTerminalCount: 0 },
	currentActivity = getPersistentBackgroundActivity(parts),
	backgroundShellCount?: number,
): IMarkdownString | undefined {
	const activityLabel = formatPersistentBackgroundActivityLabel({
		activeSubagentCount: inheritedActivity.activeSubagentCount + currentActivity.activeSubagentCount,
		activeBackgroundTerminalCount: backgroundShellCount ?? inheritedActivity.activeBackgroundTerminalCount + currentActivity.activeBackgroundTerminalCount,
	});
	if (activityLabel) {
		return new MarkdownString().appendText(activityLabel);
	}
	const lastPart = findLast(parts, isParentFlowContent);
	if (!lastPart) {
		return undefined;
	}
	const pendingTool = (lastPart.kind === 'toolInvocation' || lastPart.kind === 'toolInvocationSerialized') && !IChatToolInvocation.isComplete(lastPart) ? lastPart : undefined;
	if (pendingTool && isReadTerminalToolInvocation(pendingTool)) {
		return new MarkdownString().appendText(localize('persistentProgress.waitingForTerminal', "Waiting for terminal output"));
	}
	if (pendingTool && isReadAgentToolInvocation(pendingTool)) {
		return new MarkdownString().appendText(localize('persistentProgress.waitingForSubagent', "Waiting for 1 subagent"));
	}
	return undefined;
}

function formatPersistentBackgroundActivityLabel(activity: IPersistentBackgroundActivity): string | undefined {
	const subagentDescription = activity.activeSubagentCount === 1
		? localize('persistentProgress.oneSubagent', "1 subagent")
		: activity.activeSubagentCount > 1
			? localize('persistentProgress.subagents', "{0} subagents", activity.activeSubagentCount)
			: undefined;
	const backgroundCommandDescription = activity.activeBackgroundTerminalCount === 1
		? localize('persistentProgress.oneBackgroundCommand', "1 background command")
		: activity.activeBackgroundTerminalCount > 1
			? localize('persistentProgress.backgroundCommands', "{0} background commands", activity.activeBackgroundTerminalCount)
			: undefined;
	if (subagentDescription && backgroundCommandDescription) {
		return localize('persistentProgress.runningBackgroundWork', "{0} and {1} running", subagentDescription, backgroundCommandDescription);
	}
	if (subagentDescription) {
		return activity.activeSubagentCount === 1
			? localize('persistentProgress.oneSubagentRunning', "1 subagent running")
			: localize('persistentProgress.subagentsRunning', "{0} subagents running", activity.activeSubagentCount);
	}
	if (backgroundCommandDescription) {
		return activity.activeBackgroundTerminalCount === 1
			? localize('persistentProgress.oneBackgroundCommandRunning', "1 background command running")
			: localize('persistentProgress.backgroundCommandsRunning', "{0} background commands running", activity.activeBackgroundTerminalCount);
	}
	return undefined;
}

function isEmptyThinkingPart(part: IChatRendererContent | undefined): boolean {
	return part?.kind === 'thinking' && (part.value === '' || (Array.isArray(part.value) && part.value.length === 0));
}

function findLastMeaningfulPart(parts: readonly IChatRendererContent[]): IChatRendererContent | undefined {
	for (let i = parts.length - 1; i >= 0; i--) {
		const part = parts[i];
		if (isEmptyThinkingPart(part)) {
			continue;
		}
		if (part.kind !== 'markdownContent' || part.content.value.trim().length > 0) {
			return part;
		}
	}
	return undefined;
}
