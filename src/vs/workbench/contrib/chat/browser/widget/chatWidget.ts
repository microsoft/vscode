/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chat.css';
import './media/chatAgentHover.css';
import './media/chatViewWelcome.css';
import * as dom from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { equals } from '../../../../../base/common/arrays.js';
import { disposableTimeout, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { CancellationError, ErrorNoTelemetry, isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { hash } from '../../../../../base/common/hash.js';
import { IMarkdownString, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, thenIfNotDisposed, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { filter } from '../../../../../base/common/objects.js';
import { autorun, constObservable, derived, IObservable, IReader, observableFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { extUri, isEqual } from '../../../../../base/common/resources.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { IChatOpenDiagnosticsService } from '../../common/chatOpenDiagnosticsService.js';
import { ChatPerfMark, clearChatMarks, markChat } from '../../common/chatPerf.js';
import { CloudSandboxSessionTrace } from '../../common/cloudSandboxSessionTrace.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { OffsetRange } from '../../../../../editor/common/core/ranges/offsetRange.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { CopyPasteController } from '../../../../../editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { localize } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { MenuId } from '../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { AgentHostClientConnectionKind } from '../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { isNextActionPredictionSteerMessage } from '../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { affectsAgentHostProviderPreference, IAgentHostService, isLocalAgentHostProviderDisabledByPolicy } from '../../../../../platform/agentHost/common/agentService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';

import { ITextResourceEditorInput } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { bindContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import product from '../../../../../platform/product/common/product.js';
import { Progress } from '../../../../../platform/progress/common/progress.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { asCssVariable } from '../../../../../platform/theme/common/colorRegistry.js';
import { SaveReason } from '../../../../common/editor.js';
import { ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ACTIVE_GROUP, IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { checkModeOption } from '../../common/chat.js';
import { IChatAgentAttachmentCapabilities, IChatAgentCommand, IChatAgentData, IChatAgentService, UserSelectedTools } from '../../common/participants/chatAgents.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { applyingChatEditsFailedContextKey, decidedChatEditingResourceContextKey, hasAppliedChatEditsContextKey, hasUndecidedChatEditingResourceContextKey, IChatEditingService, IChatEditingSession, inChatEditingSessionContextKey, ModifiedFileEntryState } from '../../common/editing/chatEditingService.js';
import { IChatLayoutService, toCssMaxContentWidth } from '../../common/widget/chatLayoutService.js';
import { IChatModel, IChatModelInputState, IChatResponseModel, logChangesToStateModel } from '../../common/model/chatModel.js';
import { isChatModelIdle } from '../../common/model/chatModelIdle.js';
import { ChatMode, getModeNameForTelemetry, IChatMode } from '../../common/chatModes.js';
import { chatAgentLeader, ChatRequestAgentPart, ChatRequestDynamicVariablePart, ChatRequestSlashCommandPart, ChatRequestSlashPromptPart, ChatRequestToolPart, ChatRequestToolSetPart, chatSubcommandLeader, formatChatQuestion, IParsedChatRequest } from '../../common/requestParser/chatParserTypes.js';
import { ChatRequestParser, IChatParserContext } from '../../common/requestParser/chatRequestParser.js';
import { getDynamicVariablesForWidget, getSelectedToolAndToolSetsForWidget } from '../attachments/chatVariables.js';
import { ChatWidgetPasteTarget } from '../attachments/chatWidgetPasteTarget.js';
import { ChatRequestQueueKind, ChatSendResult, ChatSendResultSent, IChatLocationData, IChatSendRequestOptions, IChatService, isChatFollowup } from '../../common/chatService/chatService.js';
import { getChatSessionTelemetryContext } from '../../common/chatService/chatServiceTelemetry.js';
import { getAgentHostProviderForTelemetry, IChatSessionsService, isAgentHostTarget, localChatSessionType, ResolvedChatSessionsExtensionPoint } from '../../common/chatSessionsService.js';
import { IChatSessionHistoryStatus } from '../../../../../platform/chat/common/chatSessionHistory.js';
import { ChatSessionArchiveActionWording, ChatSessionArchiveActionWordingSettingId, getChatSessionArchiveActionWording } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { IAgentHostPolicyContinuationService } from '../agentSessions/agentHost/agentHostPolicyContinuation.js';
import { logLocalChatMigrationOffered, type LocalChatMigrationTrigger } from '../agentSessions/agentHost/localChatMigrationTelemetry.js';
import { IChatSlashCommandResult, IChatSlashCommandService } from '../../common/participants/chatSlashCommands.js';
import { IChatTodoListService } from '../../common/tools/chatTodoListService.js';
import { recoverAttachmentMentions } from '../../common/attachments/chatInlineAttachments.js';
import { ChatRequestVariableSet, ChatSessionReferenceVariableId, IChatRequestTranscriptContextVariableEntry, IChatRequestVariableEntry, isPastedTextArtifact, isPromptFileVariableEntry, isPromptTextVariableEntry, isWorkspaceVariableEntry, PromptFileVariableKind, toPromptFileVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { ChatViewModel, IChatResponseViewModel, IChatScheduledRequestEditing, IChatScheduledRequestViewModel, IChatViewModelChangeEvent, isSuggestedRequestVM, isRequestVM, isResponseVM, isScheduledRequestVM } from '../../common/model/chatViewModel.js';
import { IChatSuggestedRequestService, NextActionPredictionEnabledSettingId, NextActionPredictionSuggestCommandId, NextActionPredictionSuggestOnRequestSettingId } from '../../common/sessionObserver/chatSessionObserver.js';
import { isCopilotAgentHostProvider } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { IUndoRedoService, UndoRedoElementType, UndoRedoGroup } from '../../../../../platform/undoRedo/common/undoRedo.js';
import { ChatMessageRole, IChatMessage } from '../../common/languageModels.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind, ChatPermissionLevel, CONTINUE_CHAT_IN_COPILOT_ACTION_ID, getAgentHostSessionResource, IResolvedNewChatSessionType, isLocalChatSessionSubjectToManagedPolicy, managedPolicyRequiresAgentHostMessage } from '../../common/constants.js';
import { IManagedSettingsService, requiresCopilotAgentHost } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { MarshalledId } from '../../../../../base/common/marshallingIds.js';
import { IChatGoalSummaryService } from '../chatGoalSummaryService.js';
import { ILanguageModelToolsService, isToolSet } from '../../common/tools/languageModelToolsService.js';
import { IHandOff, PromptHeader } from '../../common/promptSyntax/promptFileParser.js';
import { IPromptsService, PromptsStorage } from '../../common/promptSyntax/service/promptsService.js';
import { GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID, handleModeSwitch } from '../actions/chatActions.js';
import { captureOptimisticInput, IChatOptimisticInput } from './input/chatOptimisticInput.js';
import { ChatTreeItem, ChatViewPaneTarget, IChatAcceptInputOptions, IChatAccessibilityService, IChatBackgroundActivityPillSections, IChatCodeBlockInfo, IChatFileTreeInfo, IChatFindController, IChatListItemRendererOptions, IChatPasteTargetService, IChatRespondent, IChatWidget, IChatWidgetService, IChatWidgetViewContext, IChatWidgetViewModelChangeEvent, IChatWidgetViewOptions, IChatWidgetViewState, isIChatResourceViewContext, isIChatViewViewContext } from '../chat.js';
import { ChatAttachmentModel } from '../attachments/chatAttachmentModel.js';
import { IChatAttachmentResolveService } from '../attachments/chatAttachmentResolveService.js';
import { ChatDynamicVariableModel } from '../attachments/chatDynamicVariables.js';
import { ChatAttachmentsContentPart } from './chatContentParts/chatAttachmentsContentPart.js';
import { ChatSuggestNextWidget } from './chatContentParts/chatSuggestNextWidget.js';
import { ChatEditorOverflowWidgetsHost } from './chatEditorOverflowWidgetsHost.js';
import { ChatWindowBlurListener } from './chatWindowBlurListener.js';
import { resolveEditedRequestSelection } from './input/chatInputModelUtils.js';
import { ChatInputPart, IChatInputPartOptions, IChatInputStyles } from './input/chatInputPart.js';
import { getSandboxPlaceholder } from './input/editor/chatInputSandboxContribution.js';
import { setChatInputStackInputWorking } from './input/chatInputStack.js';
import { IChatListItemTemplate } from './chatListRenderer.js';
import { ChatListWidget } from './chatListWidget.js';
import { ChatFindWidget, IChatFindHost } from './chatFind/chatFindWidget.js';
import { ChatEditorOptions, SESSIONS_CHAT_CONTENT_HORIZONTAL_PADDING } from './chatOptions.js';
import { ChatViewWelcomePart, IChatViewWelcomeContent } from '../viewsWelcome/chatViewWelcomeController.js';
import { chatWelcomeContentRegistry } from '../viewsWelcome/chatWelcomeContent.js';
import { ChatCustomizationMigrationNotice, IChatCustomizationMigrationNoticeContext } from '../aiCustomization/chatCustomizationMigrationNotice.js';
import { hasImmutablePrimaryWorkingDirectory, resolveFolderPickerDecisionUpdate, IAgentHostNewSessionFolderService } from '../agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { IAgentHostCustomizationService } from '../agentSessions/agentHost/agentHostCustomizationService.js';
import { IChatTipService } from '../chatTipService.js';
import { ChatInputTipPresenter } from './input/chatInputTipPresenter.js';
import { isModelRouter } from '../languageModels/modelPickerPresentation.js';
import { ChatProgressSubPart } from './chatContentParts/chatProgressContentPart.js';
import { animateChatProgress } from './chatProgressAnimation.js';
import { IAgentSessionsService } from '../agentSessions/agentSessionsService.js';
import { isAgentSessionChild } from '../agentSessions/agentSessionsModel.js';
import { IChatDebugService } from '../../common/chatDebugService.js';
import { getChatSessionType } from '../../common/model/chatUri.js';
import { ICustomizationHarnessService } from '../../common/customizationHarnessService.js';
import { CHAT_READ_ONLY_BANNER_HEIGHT, ChatReadOnlyBanner, getArchivedChatReadOnlyBannerContent, IChatReadOnlyBannerContent } from './chatReadOnlyBanner.js';
import { ChatSubmitRequestOutcome, IChatSubmitRequestHandlerService, IChatSubmitRequestResult } from '../chatSubmitRequestHandlerService.js';
import { getChatPetListPadding, IChatPetPlatformOccupation } from './chatPetWidget.js';
import { IChatPetWidgetService } from './chatPetWidgetService.js';
import { IChatPetService } from '../chatPetService.js';
import { ChatPetAchievementIds, hasChatPetImageAttachment } from '../chatPetAchievements.js';
import { stopDictationForEditor } from '../speechToText/dictationSession.js';
import { ChatUserInteraction } from '../chatUserInteractionTelemetry.js';
import { ChatContentMarkdownRenderer } from './chatContentMarkdownRenderer.js';

const $ = dom.$;

export interface IChatWidgetStyles extends IChatInputStyles {
	readonly inputEditorBackground: string;
	readonly resultEditorBackground: string;
}

export interface IChatWidgetContrib extends IDisposable {

	readonly id: string;

	/**
	 * A piece of state which is related to the input editor of the chat widget.
	 * Takes in the `contrib` object that will be saved in the {@link IChatModelInputState}.
	 */
	getInputState?(contrib: Record<string, unknown>): void;

	/**
	 * Called with the result of getInputState when navigating input history.
	 */
	setInputState?(contrib: Readonly<Record<string, unknown>>): void;
}

interface IChatRequestInputOptions {
	input: string;
	attachedContext: ChatRequestVariableSet;
}

export interface IChatWidgetLocationOptions {
	location: ChatAgentLocation;

	resolveData?(): IChatLocationData | undefined;
}

export function isQuickChat(widget: IChatWidget): boolean {
	return isIChatResourceViewContext(widget.viewContext) && Boolean(widget.viewContext.isQuickChat);
}

function isInlineChat(widget: IChatWidget): boolean {
	return isIChatResourceViewContext(widget.viewContext) && Boolean(widget.viewContext.isInlineChat);
}

/** Whether the widget is a short-lived, single-task chat surface. */
function isTransientChat(widget: IChatWidget): boolean {
	return widget.location !== ChatAgentLocation.Chat || isInlineChat(widget) || isQuickChat(widget);
}

/** @param options.anywhere Whether the command may follow other text, such as whitespace; by default it starts the request. */
export function getImmediateSilentSlashCommandPart(parsedRequest: IParsedChatRequest, options?: { readonly anywhere?: boolean }): ChatRequestSlashCommandPart | undefined {
	return parsedRequest.parts.find((part): part is ChatRequestSlashCommandPart =>
		part instanceof ChatRequestSlashCommandPart
		&& (options?.anywhere || part.range.start === 0)
		&& part.slashCommand.executeImmediately === true
		&& part.slashCommand.silent === true
	);
}

export function shouldShowChatWelcome(itemCount: number | undefined, hasTranscriptOverlay: boolean): boolean | undefined {
	if (itemCount === undefined && !hasTranscriptOverlay) {
		return undefined;
	}
	return itemCount === 0 && !hasTranscriptOverlay;
}

export function shouldShowChatTip(itemCount: number | undefined, hasTranscriptOverlay: boolean, isLoading: boolean): boolean {
	return !isLoading && shouldShowChatWelcome(itemCount, hasTranscriptOverlay) === true;
}

function getSessionInputPlaceholder(respondent: IChatRespondent | undefined, contribution: ResolvedChatSessionsExtensionPoint | undefined, lockedAgent?: { displayName: string; name: string }): string | undefined {
	if (respondent) {
		return localize('chat.input.placeholder.respondent', "Chat with {0}", respondent.label);
	}
	const agent = lockedAgent ?? contribution;
	return contribution?.inputPlaceholder || (agent && localize('chat.input.placeholder.lockedToAgent', "Chat with {0}", agent.displayName || agent.name));
}

export async function saveAllBeforeChatSend(configurationService: IConfigurationService, editorService: IEditorService): Promise<void> {
	if (configurationService.getValue<boolean>(ChatConfiguration.SaveBeforeSend) !== false) {
		await editorService.saveAll({ includeUntitled: false, reason: SaveReason.EXPLICIT });
	}
}

/**
 * Settles the outcome of a `IChatService.sendRequest` call.
 *
 * A request that could not be handed over to the chat service is never accepted. Anything else is
 * accepted right away — a queued request is accepted the moment it enters the queue, which is
 * potentially long before it runs — so {@link onRequestAccepted} fires before the queued request
 * settles. Resolves with the request once it has actually been sent, or `undefined` if it never was.
 */
export async function acceptAndAwaitSentRequest(result: ChatSendResult, onRequestAccepted?: () => void): Promise<ChatSendResultSent | undefined> {
	if (ChatSendResult.isRejected(result)) {
		return undefined;
	}

	onRequestAccepted?.();

	const sent = ChatSendResult.isQueued(result) ? await result.deferred : result;
	return ChatSendResult.isSent(sent) ? sent : undefined;
}

/** How long {@link ChatWidget.revealRequest} waits for the chat to have the request. */
const REVEAL_REQUEST_TIMEOUT = 10_000;
/** How many pages of older history {@link ChatWidget.revealRequest} reads for the request. */
const REVEAL_REQUEST_MAX_HISTORY_PAGES = 10;
/** How long the next actions announcement waits, so that the status of the completed response is queued first. */
const SUGGEST_NEXT_ANNOUNCEMENT_DELAY = 500;

/** A request that {@link ChatWidget.revealRequest} shows once the chat has it. */
interface IPendingRequestReveal extends IDisposable {
	readonly requestId: string;
	readonly viewModel: ChatViewModel;
	/** The cursors of the pages of older history that were asked for. */
	readonly readCursors: Set<string>;
	loadingOlderHistory: boolean;
}

export function shouldUnlockChatPetRequestRevision(isEditing: boolean, isUserQuery: boolean): boolean {
	return isEditing && isUserQuery;
}

export function shouldUnlockChatPetQueueOrSteeringMessage(isUserQuery: boolean, queue: ChatRequestQueueKind | undefined): boolean {
	return isUserQuery && queue !== undefined;
}

type ChatHandoffClickEvent = {
	provider: string | undefined;
	fromAgent: string;
	toAgent: string;
	hasPrompt: boolean;
	autoSend: boolean;
};

type ChatHandoffClickClassification = {
	provider: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Identifies the agent implementation handling the associated chat session, such as copilotcli, claude, or codex.' };
	owner: 'digitarald';
	comment: 'Event fired when a user clicks on a handoff prompt in the chat suggest-next widget';
	fromAgent: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The agent/mode the user was in before clicking the handoff' };
	toAgent: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The agent/mode specified in the handoff' };
	hasPrompt: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the handoff includes a prompt' };
	autoSend: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the handoff automatically submits the request' };
};

type ChatHandoffWidgetShownEvent = {
	agent: string;
	handoffCount: number;
};

type ChatHandoffWidgetShownClassification = {
	owner: 'digitarald';
	comment: 'Event fired when the suggest-next widget is shown with handoff prompts';
	agent: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The current agent/mode that has handoffs defined' };
	handoffCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of handoff options shown to the user' };
};

type ChatPromptRunEvent = {
	storage: PromptsStorage;
	extensionId?: string;
	promptName?: string;
	promptNameHash?: string;
};

type ChatPromptRunClassification = {
	owner: 'digitarald';
	comment: 'Event fired when a prompt slash command is resolved into a follow instructions request';
	storage: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the prompt is stored (local, user, extension).' };
	extensionId?: { classification: 'PublicNonPersonalData'; purpose: 'FeatureInsight'; comment: 'Identifier of the extension that contributed the prompt, when applicable.' };
	promptName?: { classification: 'PublicNonPersonalData'; purpose: 'FeatureInsight'; comment: 'Name of the core or extension-contributed prompt.' };
	promptNameHash?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Hashed name of local or user prompt for privacy.' };
};

const supportsAllAttachments: Required<Omit<IChatAgentAttachmentCapabilities, 'terminalCommandPrefix'>> = {
	supportsFileAttachments: true,
	supportsToolAttachments: true,
	supportsMCPAttachments: true,
	supportsImageAttachments: true,
	supportsSearchResultAttachments: true,
	supportsInstructionAttachments: true,
	supportsSourceControlAttachments: true,
	supportsProblemAttachments: true,
	supportsSymbolAttachments: true,
	supportsTerminalAttachments: true,
	supportsPromptAttachments: true,
	supportsHandOffs: true,
	supportsCheckpoints: true,
};

const DISCLAIMER = localize('chatDisclaimer', "AI responses may be inaccurate");

/** Set on the container when {@link IChatWidgetViewOptions.persistentContentHeight} is, floating the persistent content. */
export const chatFloatingPersistentContentClass = 'chat-floating-persistent-content';

/** Set on the persistent-content container while it has visible content. */
export const chatPersistentContentVisibleClass = 'chat-persistent-content-visible';

/** Carries {@link IChatWidgetViewOptions.persistentContentHeight} to `chat.css`. */
export const chatPersistentContentHeightVariable = '--vscode-chat-persistent-content-height';

/** Computes the visual session state and whether its latest completion remains unvisited. */
export function computeChatSessionStateIndicatorState(input: {
	readonly requestNeedsInput: boolean;
	readonly isIdle: boolean;
	readonly containsFocus: boolean;
	readonly requestWasActive: boolean;
	readonly requestBecameActive: boolean;
	readonly hasUnvisitedCompletion: boolean;
}) {
	const state = input.requestNeedsInput ? 'needsInput' : input.isIdle ? 'idle' : 'inProgress';
	const requestActive = state !== 'idle';
	let hasUnvisitedCompletion = input.containsFocus ? false : input.hasUnvisitedCompletion;
	if (!requestActive && (input.requestWasActive || input.requestBecameActive)) {
		hasUnvisitedCompletion = !input.containsFocus;
	}

	return { state, requestActive, hasUnvisitedCompletion };
}

export interface IChatWidgetRequestAcceptedEvent {
	readonly sessionResource: URI;
	readonly result: ChatSendResult;
}

export class ChatWidget extends Disposable implements IChatWidget {

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	static readonly CONTRIBS: { new(...args: [IChatWidget, ...any]): IChatWidgetContrib }[] = [];

	private readonly _onDidSubmitAgent = this._register(new Emitter<{ agent: IChatAgentData; slashCommand?: IChatAgentCommand }>());
	readonly onDidSubmitAgent = this._onDidSubmitAgent.event;
	private readonly _onDidAcceptRequest = this._register(new Emitter<IChatWidgetRequestAcceptedEvent>());
	/** User input accepted by this widget for sending or queuing, excluding preserved-input background requests. */
	readonly onDidAcceptRequest = this._onDidAcceptRequest.event;
	private _submitHandlerInFlight = false;
	/** A submission that a pre-submit handler holds: another one meanwhile is not sent. */
	private _preSubmitInFlight = false;
	private _participantRedirectInFlight = false;

	private _onDidChangeAgent = this._register(new Emitter<{ agent: IChatAgentData; slashCommand?: IChatAgentCommand }>());
	readonly onDidChangeAgent = this._onDidChangeAgent.event;

	private _onDidFocus = this._register(new Emitter<void>());
	readonly onDidFocus = this._onDidFocus.event;

	/** Whether it sets the model of the session its first request made, which its view model change reports. */
	private _settingCommittedModel = false;
	private _onDidChangeViewModel = this._register(new Emitter<IChatWidgetViewModelChangeEvent>());
	readonly onDidChangeViewModel = this._onDidChangeViewModel.event;
	private readonly _onDidChangeDraft = this._register(new Emitter<void>());
	readonly onDidChangeDraft = this._onDidChangeDraft.event;

	private _onDidScroll = this._register(new Emitter<void>());
	readonly onDidScroll = this._onDidScroll.event;

	private _onDidAcceptInput = this._register(new Emitter<void>());
	readonly onDidAcceptInput = this._onDidAcceptInput.event;

	private _onDidHide = this._register(new Emitter<void>());
	readonly onDidHide = this._onDidHide.event;

	private _onDidShow = this._register(new Emitter<void>());
	readonly onDidShow = this._onDidShow.event;

	private _onDidChangeParsedInput = this._register(new Emitter<void>());
	readonly onDidChangeParsedInput = this._onDidChangeParsedInput.event;

	private _onDidChangeActiveInputEditor = this._register(new Emitter<void>());
	readonly onDidChangeActiveInputEditor = this._onDidChangeActiveInputEditor.event;

	private readonly _onWillMaybeChangeHeight = this._register(new Emitter<void>());
	readonly onWillMaybeChangeHeight: Event<void> = this._onWillMaybeChangeHeight.event;

	private _onDidChangeHeight = this._register(new Emitter<number>());
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	private readonly _onDidChangeContentHeight = this._register(new Emitter<void>());
	readonly onDidChangeContentHeight: Event<void> = this._onDidChangeContentHeight.event;

	private readonly _onDidLayout = this._register(new Emitter<{ width: number; height: number }>());
	readonly onDidLayout = this._onDidLayout.event;

	private _onDidChangeEmptyState = this._register(new Emitter<void>());
	readonly onDidChangeEmptyState = this._onDidChangeEmptyState.event;

	private readonly _onDidChangeFindableContent = this._register(new Emitter<void>());

	contribs: ReadonlyArray<IChatWidgetContrib> = [];

	private listContainer!: HTMLElement;
	private container!: HTMLElement;
	private _persistentContentHeight: number;
	private _chatPetListPadding = 0;
	private transcriptProgress: {
		readonly container: HTMLElement;
		readonly status: HTMLElement;
		readonly detail: HTMLElement;
		readonly link: Link;
		readonly part: ChatProgressSubPart;
		onDetail?: () => void;
		onCancel?: () => void;
	} | undefined;
	private readonly transcriptProgressPart = this._register(new MutableDisposable<DisposableStore>());
	private readonly transcriptProgressAction = observableValue<{ readonly label: string; readonly run: () => void } | undefined>(this, undefined);
	private readonly _pendingOptimisticInputs = observableValue<readonly IChatOptimisticInput[]>(this, []);
	/**
	 * The progress label of the latest submission that this widget acknowledged before it settled, such as a
	 * `/fork <prompt>`, while this widget shows the chat it was submitted in. See `IChatSlashCommandOptimisticInput`.
	 */
	readonly optimisticInputProgress: IObservable<string | undefined> = derived(this, reader => this._pendingOptimisticInputs.read(reader).at(-1)?.progressLabel);
	private readonly backgroundActivityPillSections = observableValue<IChatBackgroundActivityPillSections | undefined>(this, undefined);
	private transcriptProgressActive = false;
	private readonly transcriptProgressActiveContext: IContextKey<boolean>;
	private transcriptContext: HTMLElement | undefined;
	private readonly transcriptContextPart = this._register(new MutableDisposable<ChatAttachmentsContentPart>());
	private transcriptContextValue: IChatRequestTranscriptContextVariableEntry | undefined;

	get domNode() { return this.container; }

	private listWidget!: ChatListWidget;
	private _findController: ChatFindWidget | undefined;
	private inputPartMaxHeightOverride: number | undefined;

	private readonly visibilityTimeoutDisposable: MutableDisposable<IDisposable> = this._register(new MutableDisposable());
	private readonly visibilityAnimationFrameDisposable: MutableDisposable<IDisposable> = this._register(new MutableDisposable());

	private readonly inputPartDisposable: MutableDisposable<ChatInputPart> = this._register(new MutableDisposable());
	private readonly inlineInputPartDisposable: MutableDisposable<ChatInputPart> = this._register(new MutableDisposable());
	private readonly customizationMigrationNotice = this._register(new MutableDisposable<IDisposable>());

	private readonly mainPasteTargetRegistration = this._register(new MutableDisposable());
	private readonly inlinePasteTargetRegistration = this._register(new MutableDisposable());
	private _pasteTarget: ChatWidgetPasteTarget | undefined;

	/**
	 * Shared across the main and inline input parts: it resolves the active part
	 * through {@link input}, so one instance serves whichever is in use.
	 */
	private get pasteTarget(): ChatWidgetPasteTarget {
		return this._pasteTarget ??= new ChatWidgetPasteTarget(this);
	}
	private inputContainer!: HTMLElement;
	private focusedInputDOM!: HTMLElement;
	private editorOverflowWidgetsDomNode: HTMLElement | undefined;
	private editorOverflowWidgetsHost: ChatEditorOverflowWidgetsHost | undefined;
	private windowBlurListener: ChatWindowBlurListener | undefined;
	private editorOptions!: ChatEditorOptions;
	private readonly readOnlyBanner: ChatReadOnlyBanner | undefined;
	/** The banner message of a chat that is read-only for no more specific reason. */
	private readonly readOnlyBannerMessage: string;
	private readonly archiveActionWording: IObservable<ChatSessionArchiveActionWording>;
	private readonly policyRequiresAgentHost: IObservable<boolean>;
	private policyReadOnly = false;
	/** Whether the shown chat is read-only because it or its session is archived. */
	private archivedReadOnly = false;
	/** Local chats this view has reported as offered to be moved, each once. */
	private _reportedMigrationOffers: ResourceSet | undefined;

	private recentlyRestoredCheckpoint: boolean = false;
	private _requestEditSnapshot: { readonly input: string; readonly attachmentIds: ReadonlySet<string> } | undefined;
	private _requestEditCancellationPending = false;

	/** Suppresses auto-scroll for the duration of an inline request edit. */
	private readonly _editingAutoScrollHold = this._register(new MutableDisposable<IDisposable>());
	private readonly _requestReveal = this._register(new MutableDisposable<IPendingRequestReveal>());
	private readonly _revealedRequestAutoScrollHold = this._register(new MutableDisposable<IDisposable>());
	/** View-model changes are batched: whether some have not reached the list yet. */
	private _viewModelChangesPending = false;

	/** Listeners and the inline input's services that only live while a request is edited. */
	private readonly _editingDisposables = this._register(new MutableDisposable<DisposableStore>());
	private _scheduledRequestEdit: { id: string; state: IChatScheduledRequestEditing } | undefined;

	private welcomeMessageContainer!: HTMLElement;
	/** Content that contributions show in the center of the empty Chat, below the welcome message. */
	private readonly welcomeContentContainer = $('.chat-welcome-content');
	/** Below the content, as tall as the view above the widget, so the content centers on the whole view. */
	private readonly welcomeContentSpacer = $('.chat-welcome-content-spacer');
	private readonly _welcomeShown = observableValue(this, false);
	private readonly _welcomeContentHeight = observableValue(this, 0);
	/** Height of the content that contributions show in the center of the empty Chat, 0 when there is none. */
	readonly welcomeContentHeight: IObservable<number> = this._welcomeContentHeight;
	private readonly welcomePart: MutableDisposable<ChatViewWelcomePart> = this._register(new MutableDisposable());

	private readonly _gettingStartedTip = this._register(new MutableDisposable<ChatInputTipPresenter>());

	private readonly chatSuggestNextWidget: ChatSuggestNextWidget;
	private readonly suggestNextAnnouncement = this._register(new MutableDisposable());

	private bodyDimension: dom.Dimension | undefined;
	/** The size last passed to {@link layout}, before the maximum width is applied. */
	private requestedLayoutDimension: dom.Dimension | undefined;
	private maximumWidthOverride: number | undefined;
	private visibleChangeCount = 0;
	private requestInProgress: IContextKey<boolean>;
	private hasActiveRequest: IContextKey<boolean>;
	private agentInInput: IContextKey<boolean>;

	private readonly _visible = observableValue(this, false);
	get visible() { return this._visible.get(); }

	private suggestedRequests?: IChatSuggestedRequestService;
	private _sendingSuggestedRequests: Set<string> | undefined;

	private bindSuggestedRequests(viewModel: ChatViewModel, session: URI): void {
		const drafts = this.suggestedRequestService;
		this.suggestedRequests = drafts;
		viewModel.setSuggestedRequestSource(drafts);
		const announced = new Set<string>();
		const hasSuggestedRequests = ChatContextKeys.hasSuggestedRequest.bindTo(this.scopedContextKeyService);
		this.viewModelDisposables.add(toDisposable(() => hasSuggestedRequests.reset()));
		const report = () => {
			const current = drafts.getSuggestedRequests(session);
			hasSuggestedRequests.set(current.length > 0);
			const ids = new Set(current.map(draft => draft.id));
			for (const id of announced) {
				if (!ids.has(id)) {
					announced.delete(id);
				}
			}
			// A session with no turn yet (a new-session composer) shows no transcript, so no drafts.
			if (this._visible.get() && viewModel.model.hasRequests) {
				for (const d of current) {
					drafts.reportSuggestedRequestShown(d.id);
				}
				const newDraft = current.findLast(draft => !announced.has(draft.id));
				if (newDraft && dom.isAncestorOfActiveElement(this.domNode)) {
					status(newDraft.warning
						? localize('chat.suggestedRequestAvailableWarning', "{0} draft available: {1}. {2}", newDraft.label, newDraft.text, newDraft.warning)
						: localize('chat.suggestedRequestAvailableText', "{0} draft available: {1}", newDraft.label, newDraft.text));
					for (const draft of current) {
						announced.add(draft.id);
					}
				}
			}
		};
		this.viewModelDisposables.add(this.onDidFocus(report));
		this.viewModelDisposables.add(drafts.onDidChangeSuggestedRequests(uri => {
			if (isEqual(uri, session)) {
				report();
			}
		}));
		this.viewModelDisposables.add(autorun(reader => {
			this._visible.read(reader);
			report();
		}));
	}

	private _inputVisible = true;
	private _readOnly = false;
	/** The `editable` and `readOnly` renderer options last applied to the list. */
	private _rendererEditable: boolean | undefined;
	private _rendererReadOnly: boolean | undefined;
	/** Whether renderer options changed since the list rows were last rerendered. */
	private _listRowsStale = false;
	private readonly _draftOnly = observableValue(this, false);
	private readonly _inputVisibleObs = observableValue(this, true);
	/** Whether its input shows: not while the chat is read-only without it (see {@link setInputVisible}). */
	readonly inputVisible: IObservable<boolean> = this._inputVisibleObs;

	private _instructionFilesCheckPromise: Promise<boolean> | undefined;
	/** The selected custom agent's `welcome-message`, shown as the welcome while the chat is empty. */
	private _agentEmptyChatMessage: { readonly agentName: string; readonly markdown: IMarkdownString } | undefined;
	private _instructionFilesExist: boolean | undefined;

	private _isRenderingWelcome = false;
	private readonly _isLoading = observableValue(this, false);

	/**
	 * The session whose model was just bound, cleared by the first
	 * {@link onDidChangeItems} that renders it. Tracked by resource (rather than
	 * a flag) so the trace marks time-to-first-render for the model it belongs
	 * to, once, even when an outgoing model triggers a render while unbinding.
	 */
	private _pendingFirstRenderSessionResource: URI | undefined;

	// Coding agent locking state
	private _respondent: { readonly resource: URI; readonly respondent: IChatRespondent } | undefined;
	private _appliedInputPlaceholder = false;
	private _hasResponseIdentity = false;
	private _lockedAgent?: {
		id: string;
		name: string;
		prefix: string;
		displayName: string;
		agentHostProviderId?: string;
	};
	private readonly _lockedToCodingAgentContextKey: IContextKey<boolean>;
	private readonly _lockedCodingAgentIdContextKey: IContextKey<string>;
	private readonly _readOnlyContextKey: IContextKey<boolean>;
	private readonly _chatIsAgentHostSessionContextKey: IContextKey<boolean>;
	private readonly _chatAgentHostProviderIdContextKey: IContextKey<string>;
	private readonly _chatAgentHostHasImmutablePrimaryWorkingDirectoryContextKey: IContextKey<boolean>;
	private readonly _chatAgentHostFolderPickerVisibleContextKey: IContextKey<boolean>;
	/** The session resource the {@link _chatAgentHostFolderPickerVisibleContextKey} value currently reflects, so a transient `undefined` decision during provisional recreation retains the value instead of flashing the chip. */
	private _folderPickerDecisionSessionResource: URI | undefined;
	private readonly _chatSessionSupportsForkContextKey: IContextKey<boolean>;
	private readonly _chatSessionSupportsSideChatContextKey: IContextKey<boolean>;
	private readonly _chatSessionSupportsRenameContextKey: IContextKey<boolean>;
	private readonly _agentSupportsAttachmentsContextKey: IContextKey<boolean>;
	private readonly _sessionIsEmptyContextKey: IContextKey<boolean>;
	private readonly _hasPendingRequestsContextKey: IContextKey<boolean>;
	private readonly _sessionHasDebugDataContextKey: IContextKey<boolean>;
	private _attachmentCapabilities: IChatAgentAttachmentCapabilities = supportsAllAttachments;

	// Autopilot goal banner state — token source cancels in-flight goal-summary
	// requests when the user starts a new submission or the run completes.
	private _goalSummaryTokenSource: CancellationTokenSource | undefined;
	private _goalBannerDismissedForCurrentRequest = false;
	private readonly _goalBannerDismissListener = this._register(new MutableDisposable<IDisposable>());

	private readonly viewModelDisposables = this._register(new DisposableStore());
	private _viewModel: ChatViewModel | undefined;
	private _requestActiveForStateIndicator = false;
	private _hasUnvisitedCompletion = false;

	private set viewModel(viewModel: ChatViewModel | undefined) {
		if (this._viewModel === viewModel) {
			return;
		}

		const previousSessionResource = this._viewModel?.sessionResource;
		if (!viewModel && this._viewModel?.inputPlaceholder) {
			this._updateInputPlaceholder(undefined);
		}
		this.viewModelDisposables.clear();

		this._viewModel = viewModel;
		// The list must never keep the disposed view model: it still lists its chat's live pending requests.
		this.listWidget.setViewModel(viewModel);
		this._requestActiveForStateIndicator = false;
		this._hasUnvisitedCompletion = false;
		if (viewModel) {
			this.viewModelDisposables.add(viewModel);
			this.logService.debug(`ChatWidget#setViewModel: have viewModel session=${viewModel.sessionResource.toString()} requests=${viewModel.model.getRequests().length}`);

			// If switching to a model with a request in progress, play progress sound
			if (viewModel.model.requestInProgress.get()) {
				this.chatAccessibilityService.acceptRequest(viewModel.sessionResource, true, viewModel.model);
			}
		} else {
			this.logService.debug('ChatWidget#setViewModel: no viewModel');
		}

		this._onDidChangeViewModel.fire({ previousSessionResource, currentSessionResource: this._viewModel?.sessionResource, committed: this._settingCommittedModel || undefined });
		this.updateSessionStateIndicator();
	}

	get viewModel() {
		return this._viewModel;
	}

	resolveVoiceTarget(): URI | undefined {
		return this.viewOptions.resolveVoiceTarget ? this.viewOptions.resolveVoiceTarget() : this.viewModel?.sessionResource;
	}

	private readonly _editingSession = observableValue<IChatEditingSession | undefined>(this, undefined);
	private readonly _viewModelObs = observableFromEvent(this, this.onDidChangeViewModel, () => this.viewModel);
	// Requests must not retain the widget through this observable's debug owner.
	private readonly _requestToolsWidget = observableValue<ChatWidget | undefined>('requestToolsWidget', this);
	// Request-owned keys keep original tool sources alive only while their requests are retained.
	private _requestToolsSources = new WeakMap<object, IObservable<UserSelectedTools>>();

	/**
	 * Created once: the input is parsed as it changes, also while the widget's
	 * host tears down, when its instantiation service can already be disposed.
	 */
	private readonly requestParser: ChatRequestParser;

	private parsedChatRequest: IParsedChatRequest | undefined;
	get parsedInput() {
		if (this.parsedChatRequest === undefined) {
			if (!this.viewModel) {
				return { text: '', parts: [] };
			}

			this.parsedChatRequest = this.parseInputForEditor({
				selectedAgent: this._lastSelectedAgent,
				mode: this.input.currentModeKind,
				attachmentCapabilities: this.attachmentCapabilities,
				forcedAgent: this._lockedAgent?.id ? this.chatAgentService.getAgent(this._lockedAgent.id) : undefined,
				sessionType: getChatSessionType(this.viewModel.model.sessionResource)
			});
			this._onDidChangeParsedInput.fire();
		}

		return this.parsedChatRequest;
	}

	/**
	 * Parses the prompt that the input represents. Parts parsed from the text
	 * that an inline attachment pill stands for get the pill's range in the input.
	 */
	private parseInputForEditor(context: IChatParserContext): IParsedChatRequest {
		const parsed = this.requestParser.parseChatRequestWithReferences(getDynamicVariablesForWidget(this), getSelectedToolAndToolSetsForWidget(this), this.getInput(), this.location, context);
		return this.input.inlineAttachments?.rebaseParsedRequest(parsed) ?? parsed;
	}

	get scopedContextKeyService(): IContextKeyService {
		return this.contextKeyService;
	}

	private readonly _location: IChatWidgetLocationOptions;
	get location() {
		return this._location.location;
	}

	readonly viewContext: IChatWidgetViewContext;

	get supportsChangingModes(): boolean {
		return !!this.viewOptions.supportsChangingModes;
	}

	get locationData() {
		return this._location.resolveData?.();
	}

	constructor(
		location: ChatAgentLocation | IChatWidgetLocationOptions,
		viewContext: IChatWidgetViewContext | undefined,
		private readonly viewOptions: IChatWidgetViewOptions,
		private styles: IChatWidgetStyles,
		@ICodeEditorService private readonly codeEditorService: ICodeEditorService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IEditorService private readonly editorService: IEditorService,
		@IDialogService private readonly dialogService: IDialogService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatService private readonly chatService: IChatService,
		@IChatAgentService private readonly chatAgentService: IChatAgentService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IChatPasteTargetService private readonly chatPasteTargetService: IChatPasteTargetService,
		@IChatAccessibilityService private readonly chatAccessibilityService: IChatAccessibilityService,
		@ILogService private readonly logService: ILogService,
		@IChatSlashCommandService private readonly chatSlashCommandService: IChatSlashCommandService,
		@IChatEditingService chatEditingService: IChatEditingService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IPromptsService private readonly promptsService: IPromptsService,
		@ICustomizationHarnessService private readonly customizationHarnessService: ICustomizationHarnessService,
		@ILanguageModelToolsService private readonly toolsService: ILanguageModelToolsService,
		@IChatLayoutService private readonly chatLayoutService: IChatLayoutService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IChatTodoListService private readonly chatTodoListService: IChatTodoListService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@IChatAttachmentResolveService private readonly chatAttachmentResolveService: IChatAttachmentResolveService,
		@IChatTipService private readonly chatTipService: IChatTipService,
		@IChatDebugService private readonly chatDebugService: IChatDebugService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IChatGoalSummaryService private readonly chatGoalSummaryService: IChatGoalSummaryService,
		@IChatSubmitRequestHandlerService private readonly chatSubmitRequestHandlerService: IChatSubmitRequestHandlerService,
		@IChatPetService private readonly chatPetService: IChatPetService,
		@IChatPetWidgetService private readonly chatPetWidgetService: IChatPetWidgetService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IAgentHostCustomizationService private readonly _agentHostCustomizationService: IAgentHostCustomizationService,
		@IAgentHostNewSessionFolderService private readonly _agentHostNewSessionFolderService: IAgentHostNewSessionFolderService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IManagedSettingsService managedSettingsService: IManagedSettingsService,
		@ICommandService private readonly commandService: ICommandService,
		@IAgentHostPolicyContinuationService private readonly policyContinuationService: IAgentHostPolicyContinuationService,
		@IChatOpenDiagnosticsService private readonly chatOpenDiagnosticsService: IChatOpenDiagnosticsService,
		@IChatSuggestedRequestService private readonly suggestedRequestService: IChatSuggestedRequestService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IUndoRedoService private readonly undoRedoService: IUndoRedoService,
	) {
		super();
		this.requestParser = instantiationService.createInstance(ChatRequestParser);
		// The empty input names the key that asks Next Action Prediction for a suggestion, as it is bound now, once the chat has a session.
		this._register(Event.any(
			keybindingService.onDidUpdateKeybindings,
			Event.filter(configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(NextActionPredictionEnabledSettingId) || event.affectsConfiguration(NextActionPredictionSuggestOnRequestSettingId)),
			Event.filter(contextKeyService.onDidChangeContext, event => event.affectsSome(new Set([ChatContextKeys.chatSessionIsEmpty.key]))),
		)(() => this._applyInputPlaceholder()));
		this._persistentContentHeight = viewOptions.persistentContentHeight ?? 0;
		this.policyRequiresAgentHost = observableFromEvent(this, Event.any(
			managedSettingsService.onDidChangeManagedSettings,
			Event.filter(configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(ChatConfiguration.TemporaryDefaultToLocalHarness)),
		), () => requiresCopilotAgentHost(managedSettingsService, configurationService));

		this.readOnlyBanner = viewOptions.isSessionsWindow ? undefined : this._register(instantiationService.createInstance(ChatReadOnlyBanner));
		this.readOnlyBannerMessage = viewOptions.readOnlyBannerAtTop
			? localize('chatReadOnlyBanner.message', "This chat is read-only")
			: localize('chatReadOnlyBanner.archivedMessage', "Archived sessions are read-only.");
		this.archiveActionWording = observableFromEvent(this,
			Event.filter(configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(ChatSessionArchiveActionWordingSettingId)),
			() => getChatSessionArchiveActionWording(configurationService));
		this._lockedToCodingAgentContextKey = ChatContextKeys.lockedToCodingAgent.bindTo(this.contextKeyService);
		this._lockedCodingAgentIdContextKey = ChatContextKeys.lockedCodingAgentId.bindTo(this.contextKeyService);
		this._readOnlyContextKey = ChatContextKeys.readOnly.bindTo(this.contextKeyService);
		this._chatIsAgentHostSessionContextKey = ChatContextKeys.chatIsAgentHostSession.bindTo(this.contextKeyService);
		ChatContextKeys.inSessionsChat.bindTo(this.contextKeyService).set(!!viewOptions.isSessionsWindow);
		this._chatAgentHostProviderIdContextKey = ChatContextKeys.chatAgentHostProviderId.bindTo(this.contextKeyService);
		this._chatAgentHostHasImmutablePrimaryWorkingDirectoryContextKey = ChatContextKeys.chatAgentHostHasImmutablePrimaryWorkingDirectory.bindTo(this.contextKeyService);
		this._chatAgentHostFolderPickerVisibleContextKey = ChatContextKeys.chatAgentHostFolderPickerVisible.bindTo(this.contextKeyService);
		this._chatSessionSupportsForkContextKey = ChatContextKeys.chatSessionSupportsFork.bindTo(this.contextKeyService);
		this._chatSessionSupportsSideChatContextKey = ChatContextKeys.chatSessionSupportsSideChat.bindTo(this.contextKeyService);
		this._chatSessionSupportsRenameContextKey = ChatContextKeys.chatSessionSupportsRename.bindTo(this.contextKeyService);
		this._agentSupportsAttachmentsContextKey = ChatContextKeys.agentSupportsAttachments.bindTo(this.contextKeyService);
		const draftAttachmentCapabilities = viewOptions.draftAttachmentCapabilities;
		if (draftAttachmentCapabilities) {
			this._register(autorun(reader => this._updateSupportsAttachments(draftAttachmentCapabilities.read(reader) ?? this._attachmentCapabilities)));
		}
		this._sessionIsEmptyContextKey = ChatContextKeys.chatSessionIsEmpty.bindTo(this.contextKeyService);
		this._hasPendingRequestsContextKey = ChatContextKeys.hasPendingRequests.bindTo(this.contextKeyService);
		this._sessionHasDebugDataContextKey = ChatContextKeys.chatSessionHasDebugData.bindTo(this.contextKeyService);

		this._register(this.chatDebugService.onDidAddEvent(e => {
			const sessionResource = this.viewModel?.sessionResource;
			if (sessionResource && e.sessionResource.toString() === sessionResource.toString()) {
				this._sessionHasDebugDataContextKey.set(true);
			}
		}));

		// The folder picker's visibility depends on whether the locked Agent Host
		// provider pins an immutable primary working directory. That capability
		// hydrates after the agent host connects (and can reset on restart), and
		// `rootState` is a placeholder subscription whose `onDidChange` is
		// `Event.None` until then — so (re)bind on every start and listen for both
		// value and error transitions, mirroring agentHostSignedOutModelsNotification.
		const rootStateListeners = this._register(new DisposableStore());
		const bindRootState = () => {
			rootStateListeners.clear();
			const rootState = this._agentHostService.rootState;
			rootStateListeners.add(rootState.onDidChange(() => this._updateAgentHostWorkingDirectoryContextKeys(this._lockedAgent?.agentHostProviderId)));
			if (rootState.onDidError) {
				rootStateListeners.add(rootState.onDidError(() => this._updateAgentHostWorkingDirectoryContextKeys(this._lockedAgent?.agentHostProviderId)));
			}
			this._updateAgentHostWorkingDirectoryContextKeys(this._lockedAgent?.agentHostProviderId);
		};
		bindRootState();
		this._register(this._agentHostService.onAgentHostStart(bindRootState));

		// The harness may hide the Folder picker (and pin a primary) via a
		// per-session decision in `_meta` — e.g. Copilot auto-selects the sole
		// workspace folder carrying hooks. Read it from the customization service
		// (which already subscribes to the session's state) and recompute when it
		// changes or the widget rebinds to another session.
		this._register(this._agentHostCustomizationService.onDidChangeCustomizations(() => this._updateFolderPickerDecision()));
		this._register(this.onDidChangeViewModel(() => this._updateFolderPickerDecision()));

		this.viewContext = viewContext ?? {};

		const viewModelObs = this._viewModelObs;

		if (typeof location === 'object') {
			this._location = location;
		} else {
			this._location = { location };
		}

		ChatContextKeys.inChatSession.bindTo(contextKeyService).set(true);
		ChatContextKeys.location.bindTo(contextKeyService).set(this._location.location);
		ChatContextKeys.inQuickChat.bindTo(contextKeyService).set(isQuickChat(this));
		ChatContextKeys.findSupported.bindTo(contextKeyService).set(!!this.viewOptions.enableFind);
		this._register(this.onDidChangeViewModel(() => this._onDidChangeFindableContent.fire()));
		this.agentInInput = ChatContextKeys.inputHasAgent.bindTo(contextKeyService);
		this.requestInProgress = ChatContextKeys.requestInProgress.bindTo(contextKeyService);
		this.hasActiveRequest = ChatContextKeys.hasActiveRequest.bindTo(contextKeyService);
		this.transcriptProgressActiveContext = ChatContextKeys.transcriptProgressActive.bindTo(contextKeyService);

		this._register(this.chatEntitlementService.onDidChangeAnonymous(() => this.renderWelcomeViewContentIfNeeded()));

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('chat.tips.enabled')) {
				if (!this.configurationService.getValue<boolean>('chat.tips.enabled')) {
					this.clearGettingStartedTip();
				} else {
					this.updateChatViewVisibility();
				}
			}
			if (e.affectsConfiguration(ChatConfiguration.ProgressBorder)) {
				this.updateWorkingProgressBorder();
			}
			if (e.affectsConfiguration(ChatConfiguration.SessionStateIndicatorEnabled)) {
				this.updateWorkingProgressBorder();
				this.updateSessionStateIndicator();
			}
		}));

		this._register(this.accessibilityService.onDidChangeReducedMotion(() => {
			this.updateWorkingProgressBorder();
			this.rerenderListIfConnected();
		}));

		this._register(bindContextKey(decidedChatEditingResourceContextKey, contextKeyService, (reader) => {
			const currentSession = this._editingSession.read(reader);
			if (!currentSession) {
				return;
			}
			const entries = currentSession.entries.read(reader);
			const decidedEntries = entries.filter(entry => entry.state.read(reader) !== ModifiedFileEntryState.Modified);
			return decidedEntries.map(entry => entry.entryId);
		}));
		this._register(bindContextKey(hasUndecidedChatEditingResourceContextKey, contextKeyService, (reader) => {
			const currentSession = this._editingSession.read(reader);
			const entries = currentSession?.entries.read(reader) ?? []; // using currentSession here
			const decidedEntries = entries.filter(entry => entry.state.read(reader) === ModifiedFileEntryState.Modified);
			return decidedEntries.length > 0;
		}));
		this._register(bindContextKey(hasAppliedChatEditsContextKey, contextKeyService, (reader) => {
			const currentSession = this._editingSession.read(reader);
			if (!currentSession) {
				return false;
			}
			const entries = currentSession.entries.read(reader);
			return entries.length > 0;
		}));
		this._register(bindContextKey(inChatEditingSessionContextKey, contextKeyService, (reader) => {
			return this._editingSession.read(reader) !== null;
		}));
		this._register(bindContextKey(ChatContextKeys.chatEditingCanUndo, contextKeyService, (r) => {
			return this._editingSession.read(r)?.canUndo.read(r) || false;
		}));
		this._register(bindContextKey(ChatContextKeys.chatEditingCanRedo, contextKeyService, (r) => {
			return this._editingSession.read(r)?.canRedo.read(r) || false;
		}));
		this._register(bindContextKey(applyingChatEditsFailedContextKey, contextKeyService, (r) => {
			const chatModel = viewModelObs.read(r)?.model;
			const editingSession = this._editingSession.read(r);
			if (!editingSession || !chatModel) {
				return false;
			}
			const lastResponse = observableFromEvent(this, chatModel.onDidChange, () => chatModel.getRequests().at(-1)?.response).read(r);
			return lastResponse?.result?.errorDetails && !lastResponse?.result?.errorDetails.responseIsIncomplete;
		}));

		this._register(bindContextKey(ChatContextKeys.inputBlocked, contextKeyService, reader => this._draftOnly.read(reader) || (!this.viewOptions.hostSubmit && (viewModelObs.read(reader)?.model.isInputBlocked.read(reader) ?? false))));

		this.chatSuggestNextWidget = this._register(this.instantiationService.createInstance(ChatSuggestNextWidget));

		// Clear the autopilot goal banner whenever the active request finishes.
		this._register(autorun(r => {
			const viewModel = viewModelObs.read(r);
			const inProgress = viewModel?.model.requestInProgress.read(r) ?? false;
			if (!inProgress) {
				this._cancelGoalSummary();
				this.inputPartDisposable.value?.clearGoalBanner();
			}
		}));

		this._register(autorun(r => {
			const viewModel = viewModelObs.read(r);
			chatEditingService.editingSessionsObs.read(r);

			const session = viewModel ? chatEditingService.getEditingSession(viewModel.sessionResource) : undefined;
			this._editingSession.set(undefined, undefined);
			this.renderChatEditingSessionState(); // this is necessary to make sure we dispose previous buttons, etc.

			if (!session) {
				// none or for a different chat widget
				return;
			}

			const entries = session.entries.read(r);
			for (const entry of entries) {
				entry.state.read(r); // SIGNAL
			}

			this._editingSession.set(session, undefined);

			r.store.add(session.onDidDispose(() => {
				this._editingSession.set(undefined, undefined);
				this.renderChatEditingSessionState();
			}));
			r.store.add(this.inputEditor.onDidChangeModelContent(() => {
				if (this.getInput() === '') {
					this.refreshParsedInput();
				}
			}));
			this.renderChatEditingSessionState();
		}));

		this._register(this.codeEditorService.registerCodeEditorOpenHandler(async (input: ITextResourceEditorInput, _source: ICodeEditor | null, _sideBySide?: boolean): Promise<ICodeEditor | null> => {
			const resource = input.resource;
			if (resource.scheme !== Schemas.vscodeChatCodeBlock) {
				return null;
			}

			const responseId = resource.path.split('/').at(1);
			if (!responseId) {
				return null;
			}

			const item = this.viewModel?.getItems().find(item => item.id === responseId);
			if (!item) {
				return null;
			}

			// TODO: needs to reveal the chat view

			this.reveal(item);

			await timeout(0); // wait for list to actually render

			for (const codeBlockPart of this.listWidget.editorsInUse()) {
				if (extUri.isEqual(codeBlockPart.uri, resource, true)) {
					const editor = codeBlockPart.editor;

					let relativeTop = 0;
					const editorDomNode = editor.getDomNode();
					if (editorDomNode) {
						const row = dom.findParentWithClass(editorDomNode, 'monaco-list-row');
						if (row) {
							relativeTop = dom.getTopLeftOffset(editorDomNode).top - dom.getTopLeftOffset(row).top;
						}
					}

					if (input.options?.selection) {
						const editorSelectionTopOffset = editor.getTopForPosition(input.options.selection.startLineNumber, input.options.selection.startColumn);
						relativeTop += editorSelectionTopOffset;

						editor.focus();
						editor.setSelection({
							startLineNumber: input.options.selection.startLineNumber,
							startColumn: input.options.selection.startColumn,
							endLineNumber: input.options.selection.endLineNumber ?? input.options.selection.startLineNumber,
							endColumn: input.options.selection.endColumn ?? input.options.selection.startColumn
						});
					}

					this.reveal(item, relativeTop);

					return editor;
				}
			}
			return null;
		}));

		this._register(this.onDidChangeParsedInput(() => this.updateChatInputContext()));

		this._register(this.chatTodoListService.onDidUpdateTodos((sessionResource) => {
			if (isEqual(this.viewModel?.sessionResource, sessionResource)) {
				this.inputPart.renderChatTodoListWidget(sessionResource);
			}
		}));

	}

	private _lastSelectedAgent: IChatAgentData | undefined;
	set lastSelectedAgent(agent: IChatAgentData | undefined) {
		this.parsedChatRequest = undefined;
		this._lastSelectedAgent = agent;
		this._updateAgentCapabilitiesContextKeys(agent);
		this._onDidChangeParsedInput.fire();
	}

	get lastSelectedAgent(): IChatAgentData | undefined {
		return this._lastSelectedAgent;
	}

	private _updateAgentCapabilitiesContextKeys(agent: IChatAgentData | undefined): void {
		// Check if the agent has capabilities defined directly
		const capabilities = agent?.capabilities ?? (this._lockedAgent ? this.chatSessionsService.getCapabilitiesForSessionType(this._lockedAgent.id) : undefined);
		this._attachmentCapabilities = capabilities ?? supportsAllAttachments;
		this._updateSupportsAttachments(this.attachmentCapabilities);
	}

	private _updateSupportsAttachments(capabilities: IChatAgentAttachmentCapabilities): void {
		const supportsAttachments = Object.keys(filter(capabilities, (key, value) => value === true)).length > 0;
		this._agentSupportsAttachmentsContextKey.set(supportsAttachments);
	}

	/**
	 * Updates the context key that gates the multi-root folder picker: it is set
	 * only when the locked Agent Host provider pins an immutable primary working
	 * directory. Defaults to (and falls back to) `false`, so the picker stays
	 * hidden until the provider's capabilities are known.
	 */
	private _updateAgentHostWorkingDirectoryContextKeys(agentHostProviderId: string | undefined): void {
		this._chatAgentHostHasImmutablePrimaryWorkingDirectoryContextKey.set(
			!!agentHostProviderId && hasImmutablePrimaryWorkingDirectory(this._agentHostService.rootState.value, agentHostProviderId));
	}

	/**
	 * Applies the harness-owned Folder-picker decision for the current session:
	 * it sets the visibility context key from the decision and, when the decision
	 * pins a primary and the session is still empty, auto-selects that folder. The
	 * decision lives in the session's `_meta` and is surfaced by
	 * {@link IAgentHostCustomizationService}; the resolution itself lives in the
	 * pure {@link resolveFolderPickerDecisionUpdate} so it stays testable.
	 *
	 * The picker is hidden by default and only revealed once a decision says so,
	 * so it never flashes visible-then-hidden. A transient `undefined` decision
	 * for the *same* session is retained rather than reset, so the chip does not
	 * flicker while a folder change recreates the provisional session.
	 */
	private _updateFolderPickerDecision(): void {
		const sessionResource = this.viewModel?.sessionResource;
		const agentHostProviderId = this._lockedAgent?.agentHostProviderId;
		const decision = sessionResource && agentHostProviderId
			? this._agentHostCustomizationService.getFolderPickerDecision(sessionResource)
			: undefined;
		const update = resolveFolderPickerDecisionUpdate(
			sessionResource,
			agentHostProviderId,
			decision,
			this._folderPickerDecisionSessionResource,
			!!this.viewOptions.isSessionsWindow,
			(this.viewModel?.model.getRequests().length ?? 0) === 0,
			sessionResource ? this._agentHostNewSessionFolderService.getFolder(sessionResource) : undefined,
			this._uriIdentityService.extUri,
		);
		if (update.kind === 'noop') {
			return;
		}
		this._chatAgentHostFolderPickerVisibleContextKey.set(update.visible);
		this._folderPickerDecisionSessionResource = update.trackedSessionResource;
		// `setFolder` deliberately overrides any prior selection, since a hidden
		// picker leaves the user no way to choose.
		if (update.selectPrimary && sessionResource) {
			this._agentHostNewSessionFolderService.setFolder(sessionResource, update.selectPrimary);
		}
	}

	get supportsFileReferences(): boolean {
		return !!this.viewOptions.supportsFileReferences;
	}

	get supportsInputRequests(): boolean {
		return this.viewOptions.rendererOptions?.renderInputRequests !== false;
	}

	get rendersNativeComponents(): boolean {
		return !!this.viewOptions.rendererOptions?.renderNativeComponents;
	}

	get rendersInputOnTop(): boolean {
		return this.viewOptions.renderInputOnTop ?? false;
	}

	get attachmentCapabilities(): IChatAgentAttachmentCapabilities {
		return this.viewOptions.draftAttachmentCapabilities?.get() ?? this._attachmentCapabilities;
	}

	/**
	 * Either the inline input (when editing) or the main input part
	 */
	get input(): ChatInputPart {
		return this._scheduledRequestEdit || this.viewModel?.editing && this.configurationService.getValue<string>('chat.editRequests') !== 'input' ? this.inlineInputPart : this.inputPart;
	}

	/**
	 * The main input part at the buttom of the chat widget. Use `input` to get the active input (main or inline editing part).
	 */
	get inputPart(): ChatInputPart {
		return this.inputPartDisposable.value!;
	}

	private get inlineInputPart(): ChatInputPart {
		return this.inlineInputPartDisposable.value!;
	}

	private updateWorkingProgressBorder(): void {
		const inputPart = this.inputPartDisposable.value;
		if (!inputPart) {
			return;
		}
		const inputContainer = inputPart.inputContainerElement;
		if (!inputContainer) {
			return;
		}
		const enabled = this.configurationService.getValue<boolean>(ChatConfiguration.ProgressBorder) === true
			&& !this.accessibilityService.isMotionReduced()
			&& !isInlineChat(this);
		const inProgress = !!this.viewModel?.model.requestInProgress.get();
		const working = enabled && inProgress;
		inputContainer.classList.toggle('working', working);
		setChatInputStackInputWorking(inputContainer, working);
	}

	private isSessionStateIndicatorEnabled(): boolean {
		if (isInlineChat(this) || isQuickChat(this) || this.viewOptions.enableSessionStateIndicator !== true) {
			return false;
		}

		return this.configurationService.getValue<boolean>(ChatConfiguration.SessionStateIndicatorEnabled) === true;
	}

	/** Updates the whole-widget session state indicator. */
	private updateSessionStateIndicator(requestBecameActive = false): void {
		if (!this.container) {
			return;
		}

		const enabled = this.isSessionStateIndicatorEnabled();
		const model = this.viewModel?.model;
		const modelNeedsInput = !!model?.requestNeedsInput.get();
		const indicatorState = computeChatSessionStateIndicatorState({
			requestNeedsInput: modelNeedsInput,
			isIdle: !model || isChatModelIdle(model),
			containsFocus: this.container.ownerDocument.hasFocus() && dom.isAncestorOfActiveElement(this.container),
			requestWasActive: this._requestActiveForStateIndicator,
			requestBecameActive,
			hasUnvisitedCompletion: this._hasUnvisitedCompletion,
		});
		this._requestActiveForStateIndicator = indicatorState.requestActive;
		this._hasUnvisitedCompletion = indicatorState.hasUnvisitedCompletion;

		const needsInput = enabled && indicatorState.state === 'needsInput';
		const inProgress = enabled && indicatorState.state === 'inProgress';
		const idle = enabled && !needsInput && !inProgress;
		const idleUnvisited = idle && this._hasUnvisitedCompletion;

		this.container.classList.toggle('chat-session-state-indicator', enabled);
		this.container.classList.toggle('chat-state-needs-input', needsInput);
		this.container.classList.toggle('chat-state-in-progress', inProgress);
		this.container.classList.toggle('chat-state-idle', idle);
		this.container.classList.toggle('chat-state-idle-unvisited', idleUnvisited);
	}

	private markSessionStateIndicatorVisited(): void {
		if (!this._hasUnvisitedCompletion) {
			return;
		}

		this._hasUnvisitedCompletion = false;
		this.updateSessionStateIndicator();
	}

	get inputEditor(): ICodeEditor {
		return this.input.inputEditor;
	}

	get contentHeight(): number {
		return this.input.height.get() + this.listWidget.contentHeight + this.chatSuggestNextWidget.height;
	}

	get scrollTop(): number {
		return this.listWidget.scrollTop;
	}

	set scrollTop(value: number) {
		this.listWidget.scrollTop = value;
	}

	getViewState(): IChatWidgetViewState {
		const isAtBottom = this.listWidget.isScrolledToBottom;
		return {
			scrollTop: this.listWidget.scrollTop,
			isAtBottom,
			scrollAnchor: isAtBottom ? undefined : this.listWidget.getScrollAnchor(),
		};
	}

	restoreViewState(state: IChatWidgetViewState): void {
		if (state.isAtBottom) {
			this.listWidget.scrollToEnd();
		} else if (!state.scrollAnchor || !this.listWidget.revealScrollAnchor(state.scrollAnchor)) {
			this.listWidget.scrollTop = state.scrollTop;
		}
	}

	holdAutoScroll(): IDisposable {
		return this.listWidget.acquireAutoScrollHold();
	}

	get transcriptDomNode(): HTMLElement {
		return this.listWidget.domNode;
	}

	get scrollDownButtonDomNode(): HTMLElement {
		return this.listWidget.scrollDownButtonDomNode;
	}

	get stickyScrollDomNode(): HTMLElement | undefined {
		return this.listWidget.stickyScrollDomNode;
	}

	get onDidChangeStickyScrollDomNode(): Event<HTMLElement | undefined> {
		return this.listWidget.onDidChangeStickyScrollDomNode;
	}

	get scrollHeight(): number {
		return this.listWidget.scrollHeight;
	}
	get viewportHeight(): number {
		return this.listWidget.renderHeight;
	}

	get attachmentModel(): ChatAttachmentModel {
		return this.input.attachmentModel;
	}

	render(parent: HTMLElement, petMovementBounds?: HTMLElement, preferredPetHost?: IObservable<boolean>, setPetPlatformOccupation?: (occupation: IChatPetPlatformOccupation | undefined) => void): void {
		const viewId = isIChatViewViewContext(this.viewContext) ? this.viewContext.viewId : undefined;
		this.editorOptions = this._register(this.instantiationService.createInstance(ChatEditorOptions, viewId, this.styles.listForeground, this.styles.inputEditorBackground, this.styles.resultEditorBackground));
		const renderInputOnTop = this.viewOptions.renderInputOnTop ?? false;
		const renderFollowups = this.viewOptions.renderFollowups ?? !renderInputOnTop;
		const renderStyle = this.viewOptions.renderStyle;
		const renderInputToolbarBelowInput = this.viewOptions.renderInputToolbarBelowInput ?? false;

		this.container = dom.append(parent, $('.interactive-session'));
		const focusTracker = this._register(dom.trackFocus(this.container));
		this._register(focusTracker.onDidFocus(() => this.markSessionStateIndicatorVisited()));
		this._register(dom.addDisposableListener(this.container, dom.EventType.MOUSE_DOWN, () => this.markSessionStateIndicatorVisited()));
		this.windowBlurListener = this._register(new ChatWindowBlurListener(this.container, () => this.updateSessionStateIndicator()));
		this.updateSessionStateIndicator();
		this._applyPersistentContentHeight();
		this.editorOverflowWidgetsDomNode = this.viewOptions.editorOverflowWidgetsDomNode;
		if (!this.editorOverflowWidgetsDomNode) {
			this.editorOverflowWidgetsHost = this._register(new ChatEditorOverflowWidgetsHost(this.container, this.layoutService));
			this.editorOverflowWidgetsDomNode = this.editorOverflowWidgetsHost.element;
		}
		this.welcomeMessageContainer = dom.append(this.container, $('.chat-welcome-view-container', { style: 'display: none' }));
		this._register(dom.addStandardDisposableListener(this.welcomeMessageContainer, dom.EventType.CLICK, e => {
			// The contributed content has its own actions
			if (!dom.isAncestor(e.target, this.welcomeContentContainer)) {
				this.focusInput();
			}
		}));
		this.renderWelcomeContent();

		this._register(this.chatSuggestNextWidget.onDidChangeHeight(() => {
			if (this.bodyDimension) {
				this.doLayout(this.bodyDimension.height, this.bodyDimension.width);
			}
		}));
		this._register(this.chatSuggestNextWidget.onDidSelectPrompt(({ handoff, agentId, withAutopilot }) => {
			this.handleNextPromptSelection(handoff, agentId, withAutopilot);
		}));

		if (renderInputOnTop) {
			if (this.readOnlyBanner && !this.viewOptions.readOnlyBannerAtTop) {
				this.container.appendChild(this.readOnlyBanner.domNode);
			}
			this.createInput(this.container, { renderFollowups, renderStyle, renderInputToolbarBelowInput });
			if (this.readOnlyBanner && this.viewOptions.readOnlyBannerAtTop) {
				this.container.appendChild(this.readOnlyBanner.domNode);
			}
			this.listContainer = dom.append(this.container, $(`.interactive-list`));
		} else {
			if (this.readOnlyBanner && this.viewOptions.readOnlyBannerAtTop) {
				this.container.appendChild(this.readOnlyBanner.domNode);
			}
			this.listContainer = dom.append(this.container, $(`.interactive-list`));
			dom.append(this.container, this.chatSuggestNextWidget.domNode);
			dom.append(this.container, this.chatSuggestNextWidget.statusNode);
			if (this.readOnlyBanner && !this.viewOptions.readOnlyBannerAtTop) {
				this.container.appendChild(this.readOnlyBanner.domNode);
			}
			this.createInput(this.container, { renderFollowups, renderStyle, renderInputToolbarBelowInput });
		}

		if (this.viewOptions.renderChatPet !== false && this.location === ChatAgentLocation.Chat && !isInlineChat(this)) {
			const inputContainer = this.inputPart.inputContainerElement;
			const petHost = this.inputPart.element;
			const inputHasContent = observableFromEvent(this, this.inputEditor.onDidChangeModelContent, () => this.inputEditor.getValue().length > 0);
			this._register(this.chatPetWidgetService.register(this, {
				parent: petHost,
				dragBounds: inputContainer ?? petHost,
				movementBounds: petMovementBounds ?? parent,
				transition: this.viewOptions.isSessionsWindow ? 'fall' : undefined,
				model: this._viewModelObs.map(viewModel => viewModel?.model),
				hasInput: inputHasContent,
				inputChanged: this.inputEditor.onDidChangeModelContent,
				getPlatformTop: petCenterX => this.inputPart.getChatPetPlatformTop(petCenterX),
				getPlatforms: () => this.inputPart.getChatPetPlatforms(),
				onDidChangePlatform: this.inputPart.onDidChangeChatPetHorizontalPlatforms,
				setPlatformOccupation: setPetPlatformOccupation,
			}, preferredPetHost));
			const chatPetListPadding = derived(this, reader => getChatPetListPadding(this.chatPetService.enabled.read(reader), this._visible.read(reader), this.chatPetService.scale.read(reader)));
			this._register(autorun(reader => {
				this._chatPetListPadding = chatPetListPadding.read(reader);
				this._applyListPaddingBottom();
			}));
		}

		this.renderWelcomeViewContentIfNeeded();
		this.createList(this.listContainer, {
			editable: !isInlineChat(this) && !isQuickChat(this),
			contentHorizontalPadding: this.viewOptions.isSessionsWindow ? SESSIONS_CHAT_CONTENT_HORIZONTAL_PADDING : undefined,
			isSessionsChat: this.viewOptions.isSessionsWindow,
			...this.viewOptions.rendererOptions,
			renderStyle
		});

		if (this.viewOptions.enableFind) {
			const host: IChatFindHost = {
				transcriptDomNode: this.listWidget.domNode,
				activeModel: this._viewModelObs.map(viewModel => viewModel?.model),
				transcriptVisible: this._visible,
				getItems: () => this.viewModel?.getItems() ?? [],
				onDidChangeContent: this._onDidChangeFindableContent.event,
				hasElement: item => this.listWidget.hasElement(item),
				reveal: (item, relativeTop) => this.reveal(item, relativeTop),
				getTemplateDataForRequestId: (requestId) => this.getTemplateDataForRequestId(requestId),
				onDidRerenderRow: this.onDidRerenderRow,
				editorsInUse: () => this.listWidget.editorsInUse(),
				getCodeBlockInfoForEditor: uri => this.listWidget.getCodeBlockInfoForEditor(uri),
				getScrollTop: () => this.listWidget.scrollTop,
				setScrollTop: (scrollTop) => { this.listWidget.scrollTop = scrollTop; },
				getRenderHeight: () => this.listWidget.renderHeight,
				getViewportAnchorItemId: () => this.listWidget.lastVisibleItem?.id,
			};
			this._findController = this._register(this.instantiationService.createInstance(ChatFindWidget, host));
			// Focusing the Find widget must count as focusing this widget, so
			// focus-targeted commands (Escape, F3, toolbar actions) always
			// resolve to the pane the user is actually typing/searching in.
			this._register(this._findController.focusTracker.onDidFocus(() => this._onDidFocus.fire()));
			if (this.bodyDimension) {
				this._findController.layout(this.bodyDimension.width);
			}
		}

		// Forward wheel events that target the chat container itself (the margins
		// around the list and input) to the chat list.
		this._register(dom.addDisposableListener(this.container, dom.EventType.MOUSE_WHEEL, (e: IMouseWheelEvent) => {
			if (e.defaultPrevented || e.target !== this.container) {
				return;
			}

			this.listWidget.delegateScrollFromMouseWheelEvent(e);
		}));

		// Forward wheel events from the area around the chat widget (e.g. the
		// max-width margins in the classic VS Code chat view) to the chat list.
		this._register(dom.addDisposableListener(parent, dom.EventType.MOUSE_WHEEL, (e: IMouseWheelEvent) => {
			if (e.defaultPrevented) {
				return;
			}

			const target = e.target as Node | null;
			if (target && dom.isAncestor(target, this.container)) {
				return;
			}

			this.listWidget.delegateScrollFromMouseWheelEvent(e);
		}));

		if (this.viewOptions.firstRequestSummary) {
			this._register(autorun(reader => {
				this.listWidget.updateRendererOptions({ firstRequestSummary: this.viewOptions.firstRequestSummary?.read(reader) });
			}));
		}

		// Update the font family and size
		this._register(autorun(reader => {
			const fontFamily = this.chatLayoutService.fontFamily.read(reader);
			const fontSize = this.chatLayoutService.fontSize.read(reader);

			this.container.style.setProperty('--vscode-chat-font-family', fontFamily);
			this.container.style.fontSize = `${fontSize}px`;

			this.rerenderListIfConnected();
		}));

		// Update the maximum content width
		this._register(autorun(reader => {
			this.chatLayoutService.maxContentWidth.read(reader);
			this.relayoutForMaximumWidth();
		}));

		this._register(Event.runAndSubscribe(this.editorOptions.onDidChange, () => this.onDidStyleChange()));

		// Do initial render
		if (this.viewModel) {
			this.onDidChangeItems();
			this.listWidget.scrollToEnd();
		}

		this.contribs = ChatWidget.CONTRIBS.map(contrib => {
			try {
				return this._register(this.instantiationService.createInstance(contrib, this));
			} catch (err) {
				this.logService.error('Failed to instantiate chat widget contrib', toErrorMessage(err));
				return undefined;
			}
		}).filter(isDefined);

		this._register(this.chatWidgetService.register(this));
		this._register(this.observePromptAttachments());

		if (!this.focusedInputDOM) {
			this.focusedInputDOM = this.container.appendChild(dom.$('.focused-input-dom'));
		}
	}

	private observePromptAttachments(): IDisposable {
		const parsedInput = observableFromEvent(this.onDidChangeParsedInput, () => this.parsedInput);
		return autorun(r => {
			const input = parsedInput.read(r);

			const newPromptAttachments = new Map<string, IChatRequestVariableEntry>();
			const oldPromptAttachments = new Set<string>();

			// get all attachments, know those that are prompt-referenced
			for (const attachment of this.attachmentModel.attachments) {
				if (attachment.range) {
					oldPromptAttachments.add(attachment.id);
				}
			}

			// update/insert prompt-referenced attachments
			for (const part of input.parts) {
				if (part instanceof ChatRequestToolPart || part instanceof ChatRequestToolSetPart || part instanceof ChatRequestDynamicVariablePart) {
					const entry = part.toVariableEntry();
					if (part instanceof ChatRequestDynamicVariablePart && part.isAttachmentReference) {
						const attachment = this.attachmentModel.attachments.find(attachment => attachment.id === part.id);
						if (attachment && isPastedTextArtifact(attachment)) {
							newPromptAttachments.set(attachment.id, { ...attachment, range: part.range });
							oldPromptAttachments.delete(attachment.id);
						}
						continue;
					}
					newPromptAttachments.set(entry.id, entry);
					oldPromptAttachments.delete(entry.id);
				}
			}

			this.attachmentModel.updateContext(oldPromptAttachments, newPromptAttachments.values());
		});
	}

	focusInput(): void {
		// Read-only chats hide the input; focus the message list instead.
		if (!this._inputVisible) {
			if (this.listWidget.focusLastItem(true) < 0) {
				this.listWidget.focus();
			}
			this._onDidFocus.fire();
			return;
		}

		this.input.focus();

		// Sometimes focusing the input part is not possible,
		// but we'd like to be the last focused chat widget,
		// so we emit an optimistic onDidFocus event nonetheless.
		this._onDidFocus.fire();
	}

	focusTodosView(): boolean {
		if (!this.input.hasVisibleTodos()) {
			return false;
		}

		return this.input.focusTodoList();
	}

	toggleTodosViewFocus(): boolean {
		if (!this.input.hasVisibleTodos()) {
			return false;
		}

		if (this.input.isTodoListFocused()) {
			this.focusInput();
			return true;
		}

		return this.input.focusTodoList();
	}

	focusQuestionCarousel(): boolean {
		if (!this.input.questionCarousel) {
			return false;
		}

		return this.input.focusQuestionCarousel();
	}

	toggleQuestionCarouselFocus(): boolean {
		if (!this.input.questionCarousel) {
			return false;
		}

		if (this.input.isQuestionCarouselFocused()) {
			this.focusInput();
			return true;
		}

		return this.input.focusQuestionCarousel();
	}

	navigateToPreviousQuestion(): boolean {
		if (!this.input.questionCarousel) {
			return false;
		}

		return this.input.navigateToPreviousQuestion();
	}

	navigateToNextQuestion(): boolean {
		if (!this.input.questionCarousel) {
			return false;
		}

		return this.input.navigateToNextQuestion();
	}

	focusQuestionCarouselTerminal(): boolean {
		return this.input.focusQuestionCarouselTerminal();
	}

	hasInputFocus(): boolean {
		return this.input.hasFocus();
	}

	refreshParsedInput() {
		if (!this.viewModel) {
			return;
		}

		const previous = this.parsedChatRequest;
		const context = {
			selectedAgent: this._lastSelectedAgent,
			mode: this.input.currentModeKind,
			attachmentCapabilities: this.attachmentCapabilities,
			sessionType: getChatSessionType(this.viewModel.model.sessionResource),
			forcedAgent: this._lockedAgent?.id ? this.chatAgentService.getAgent(this._lockedAgent.id) : undefined,
		};
		this.parsedChatRequest = this.parseInputForEditor(context);
		if (!previous || !IParsedChatRequest.equals(previous, this.parsedChatRequest)) {
			this._onDidChangeParsedInput.fire();
		}
	}

	getSibling(item: ChatTreeItem, type: 'next' | 'previous'): ChatTreeItem | undefined {
		if (!isResponseVM(item)) {
			return;
		}
		const items = this.viewModel?.getItems();
		if (!items) {
			return;
		}
		const responseItems = items.filter(i => isResponseVM(i));
		const targetIndex = responseItems.indexOf(item);
		if (targetIndex === undefined) {
			return;
		}
		const indexToFocus = type === 'next' ? targetIndex + 1 : targetIndex - 1;
		if (indexToFocus < 0 || indexToFocus > responseItems.length - 1) {
			return;
		}
		return responseItems[indexToFocus];
	}

	async clear(resolvedSessionType?: IResolvedNewChatSessionType): Promise<void> {
		this.logService.debug('ChatWidget#clear');
		if (this._dynamicMessageLayoutData) {
			this._dynamicMessageLayoutData.enabled = true;
		}

		if (this.viewModel?.editing) {
			this.finishedEditing();
		}

		if (this.viewModel) {
			this.viewModel.resetInputPlaceholder();
		}
		if (this._lockedAgent) {
			this.lockToCodingAgent(this._lockedAgent.name, this._lockedAgent.displayName, this._lockedAgent.id, this._lockedAgent.agentHostProviderId);
		} else {
			this.unlockFromCodingAgent();
		}

		this.inputPart?.clearTodoListWidget(this.viewModel?.sessionResource, true);
		this.inputPart?.clearArtifactsWidget();
		this.chatSuggestNextWidget.hide();
		await this.viewOptions.clear?.(resolvedSessionType);
	}

	private onDidChangeItems(skipDynamicLayout?: boolean, changes?: readonly IChatViewModelChangeEvent[]) {
		if (this._scheduledRequestEdit && !this.viewModel?.getItems().some(item => isScheduledRequestVM(item) && item.editing === this._scheduledRequestEdit?.state)) {
			this.finishScheduledRequestEditing();
		}
		const editing = this.viewModel?.editing;
		if (editing && this.viewModel?.model.pendingRequestHandoffs.get().some(request => request.id === editing.id)) {
			this.finishedEditing();
			return;
		}
		if (this._visible.get() || !this.viewModel) {
			const items = this.viewModel?.getItems() ?? [];

			if (items.length > 0) {
				this.updateChatViewVisibility();
			} else {
				this.renderWelcomeViewContentIfNeeded();
			}

			this._onWillMaybeChangeHeight.fire();

			// Update list widget state and refresh
			this.listWidget.setVisibleChangeCount(this.visibleChangeCount);
			this.listWidget.refresh(changes);
			this._onDidChangeFindableContent.fire();

			if (this._pendingFirstRenderSessionResource && this.viewModel && isEqual(this.viewModel.sessionResource, this._pendingFirstRenderSessionResource)) {
				this._pendingFirstRenderSessionResource = undefined;
				this.logService.trace(`ChatWidget#firstRender: session=${this.viewModel.sessionResource.toString()} items=${items.length}`);
				CloudSandboxSessionTrace.get(this.viewModel.model)?.record('firstRender', { items: items.length });
				this.chatOpenDiagnosticsService.mark(this.viewModel.sessionResource, 'firstRender');
			}

			if (!skipDynamicLayout && this._dynamicMessageLayoutData) {
				this.layoutDynamicChatTreeItemMode();
			}

			this.renderFollowups();
		}
	}

	/**
	 * Updates the DOM visibility of welcome view and chat list immediately
	 */
	private updateChatViewVisibility(): void {
		const showWelcome = shouldShowChatWelcome(
			this.viewModel?.getItems().length,
			this.transcriptProgressActive || this.transcriptContextValue !== undefined,
		);
		if (showWelcome !== undefined) {
			dom.setVisibility(showWelcome, this.welcomeMessageContainer);
			dom.setVisibility(!showWelcome, this.listContainer);
			this._welcomeShown.set(showWelcome, undefined);

			// Re-evaluate the getting-started tip. When the empty state goes away the
			// presenter drops the cached tip so the next empty state picks a fresh
			// (rotated) one instead of re-showing the stale tip.
			this.renderGettingStartedTipIfNeeded();
		}

		// Only show welcome getting started until setup is completed
		this.container.classList.toggle(
			'chat-view-getting-started-disabled',
			this.chatEntitlementService.sentiment.completed || this.chatEntitlementService.hasByokModels);

		this._onDidChangeEmptyState.fire();
	}

	isEmpty(): boolean {
		return (this.viewModel?.getItems().length ?? 0) === 0;
	}

	setTranscriptProgress(message: string | undefined, ariaLabel = message, options?: { readonly complete?: boolean; readonly detail?: { readonly label: string; readonly run: () => void }; readonly onCancel?: () => void; readonly inTranscript?: boolean }): void {
		if (!this.transcriptProgress) {
			const container = dom.append(this.listContainer, $('.chat-transcript-progress'));
			container.hidden = true;
			const row = dom.append(container, $('.interactive-item-container'));
			const status = $('div', { role: 'status', 'aria-live': 'polite' });
			const part = this._register(this.instantiationService.createInstance(ChatProgressSubPart, status, Codicon.check, undefined));
			part.iconElement.setAttribute('aria-hidden', 'true');
			const detail = dom.append(part.domNode, $('span'));
			const link = this._register(this.instantiationService.createInstance(Link, detail, { label: '', href: '#' }, { opener: () => this.transcriptProgress?.onDetail?.() }));
			dom.append(row, part.domNode);
			this.transcriptProgress = { container, status, detail, link, part };
		}
		this.transcriptProgressPart.clear();
		dom.clearNode(this.transcriptProgress.status);
		if (message) {
			const store = new DisposableStore();
			this.transcriptProgressPart.value = store;
			store.add(animateChatProgress(this.transcriptProgress.part.domNode));
			const renderer = this.instantiationService.createInstance(ChatContentMarkdownRenderer);
			const renderedMessage = store.add(renderer.render(new MarkdownString().appendText(message)));
			renderedMessage.element.classList.add('progress-step');
			renderedMessage.element.setAttribute('aria-hidden', 'true');
			if (options?.detail) {
				this.transcriptProgress.link.link = { label: options.detail.label, href: '#' };
			}
			dom.append(this.transcriptProgress.status, renderedMessage.element);
		}
		this.transcriptProgress.part.domNode.classList.toggle('shimmer-progress', options?.complete !== true);
		this.transcriptProgress.part.domNode.classList.toggle('show-checkmarks', options?.complete === true);
		this.transcriptProgress.detail.hidden = !message || !options?.detail;
		this.transcriptProgress.status.setAttribute('aria-label', ariaLabel ?? '');
		this.transcriptProgress.container.hidden = message === undefined || !!options?.inTranscript;
		this.transcriptProgressAction.set(message && options?.inTranscript ? options.detail : undefined, undefined);
		this.transcriptProgress.onDetail = message ? options?.detail?.run : undefined;
		const wasPreparing = this.isTranscriptProgressActive;
		this.transcriptProgress.onCancel = message === undefined || options?.complete ? undefined : options?.onCancel;
		this.transcriptProgressActiveContext.set(this.isTranscriptProgressActive);
		if (wasPreparing !== this.isTranscriptProgressActive) {
			this.input.setInputEnabled(!this.isTranscriptProgressActive);
			this._readOnlyContextKey.set(this._readOnly || this.isTranscriptProgressActive);
			this._applyRendererEditable(!this._readOnly);
		}
		this.transcriptProgressActive = message !== undefined;
		this.container.classList.toggle('chat-transcript-progress-active', message !== undefined);
		this.updateChatViewVisibility();
		this._layoutListForInputHeight();
	}

	get isTranscriptProgressActive(): boolean {
		return !!this.transcriptProgress?.onCancel;
	}

	cancelTranscriptProgress(): boolean {
		const onCancel = this.transcriptProgress?.onCancel;
		if (!onCancel) {
			return false;
		}
		onCancel();
		return true;
	}

	setTranscriptContext(context: IChatRequestTranscriptContextVariableEntry | undefined): void {
		this.transcriptContextValue = context;
		if (!this.transcriptContext) {
			this.transcriptContext = dom.append(this.listContainer, $('.chat-transcript-context.chat-attached-context'));
			this.transcriptContext.hidden = true;
		}
		this.transcriptContext.hidden = context === undefined;
		if (context) {
			this.transcriptContextPart.value = this.instantiationService.createInstance(ChatAttachmentsContentPart, {
				variables: [context],
				sessionResource: this.viewModel?.sessionResource,
				domNode: this.transcriptContext,
			});
		} else {
			this.transcriptContextPart.clear();
			dom.clearNode(this.transcriptContext);
		}
		this.container.classList.toggle('chat-transcript-context-active', context !== undefined);
		this.updateChatViewVisibility();
	}

	/**
	 * Renders the welcome view content when needed.
	 */
	private renderWelcomeViewContentIfNeeded() {
		if (this._isRenderingWelcome) {
			return;
		}

		// The input part may not be rendered yet (or may have been disposed) when this is
		// called from async flows such as `lockToCodingAgent` / `unlockFromCodingAgent` that
		// run after `showModel` resolves. Bail out to avoid dereferencing an undefined input.
		if (!this.inputPartDisposable.value) {
			return;
		}

		this._isRenderingWelcome = true;
		try {
			if (this.viewOptions.renderStyle === 'compact' || this.viewOptions.renderStyle === 'minimal' || this.lifecycleService.willShutdown) {
				return;
			}

			const numItems = this.viewModel?.getItems().length ?? 0;
			if (!numItems) {
				const defaultAgent = this.chatAgentService.getDefaultAgent(this.location, this.input.currentModeKind);
				let additionalMessage: string | IMarkdownString | undefined;
				if (this.chatEntitlementService.anonymous && !this.chatEntitlementService.sentiment.completed) {
					const providers = product.defaultChatAgent.provider;
					additionalMessage = new MarkdownString(localize({ key: 'settings', comment: ['{Locked="]({2})"}', '{Locked="]({3})"}'] }, "By continuing with {0} Copilot, you agree to {1}'s [Terms]({2}) and [Privacy Statement]({3}).", providers.default.name, providers.default.name, product.defaultChatAgent.termsStatementUrl, product.defaultChatAgent.privacyStatementUrl), { isTrusted: true });
				} else {
					additionalMessage = defaultAgent?.metadata.additionalWelcomeMessage;
				}
				if (!additionalMessage && (!this._lockedAgent || this._lockedAgent.agentHostProviderId)) {
					additionalMessage = this._getGenerateInstructionsMessage();
				}
				const welcomeContent = this.getWelcomeViewContent(additionalMessage);
				if (!this.welcomePart.value || this.welcomePart.value.needsRerender(welcomeContent)) {
					dom.clearNode(this.welcomeMessageContainer);

					this.welcomePart.value = this.instantiationService.createInstance(
						ChatViewWelcomePart,
						welcomeContent,
						{
							location: this.location,
							isWidgetAgentWelcomeViewContent: this.input?.currentModeKind === ChatModeKind.Agent,
							// An agent's message offers its first (command) link as a button.
							firstLinkToButton: !!this._agentEmptyChatMessage,
						}
					);
					dom.append(this.welcomeMessageContainer, this.welcomePart.value.element, this.welcomeContentContainer, this.welcomeContentSpacer);
				}
			}

			this.updateChatViewVisibility();
		} finally {
			this._isRenderingWelcome = false;
		}
	}

	/**
	 * Centers the content in the center of the empty Chat on the whole view that
	 * hosts this widget, when the view shows more above the widget, such as sessions.
	 * The content moves down instead of overlapping what is above it.
	 * @param offset The height of the view above this widget.
	 */
	setWelcomeContentOffset(offset: number): void {
		this.welcomeContentSpacer.style.flexBasis = `${Math.max(0, offset)}px`;
	}

	private renderWelcomeContent(): void {
		if (this.viewOptions.renderStyle === 'compact' || this.viewOptions.renderStyle === 'minimal') {
			return;
		}
		const store = this._register(new DisposableStore());
		const visible = derived(this, reader => this._visible.read(reader) && this._welcomeShown.read(reader));
		const render = () => {
			store.clear();
			dom.clearNode(this.welcomeContentContainer);
			for (const contribution of chatWelcomeContentRegistry.get()) {
				const container = dom.append(this.welcomeContentContainer, $('.chat-welcome-content-item'));
				store.add(contribution.render(container, { widget: this, visible }));
			}
		};
		render();
		this._register(chatWelcomeContentRegistry.onDidChange(render));

		// Contributions render when their content applies, so the size tells whether there is any
		const observer = this._register(new dom.DisposableResizeObserver('chatWelcomeContent', () => this._welcomeContentHeight.set(this.welcomeContentContainer.offsetHeight, undefined), dom.getWindow(this.container)));
		this._register(observer.observe(this.welcomeContentContainer));
	}

	private renderGettingStartedTipIfNeeded(): void {
		this._gettingStartedTip.value?.update();
	}

	private _observeAgentEmptyChatMessage(input: ChatInputPart): IDisposable {
		return autorun(reader => {
			const mode = input.currentModeObs.read(reader);
			const name = mode.name.read(reader);
			const message = mode.isBuiltin ? undefined : mode.welcomeMessage?.read(reader);
			this._updateAgentEmptyChatMessage(name, message?.trim() ? message : undefined);
		});
	}

	private _updateAgentEmptyChatMessage(agentName: string, text: string | undefined): void {
		const current = this._agentEmptyChatMessage;
		if (text === current?.markdown.value && (!current || agentName === current.agentName)) {
			return;
		}
		this._agentEmptyChatMessage = text ? { agentName, markdown: new MarkdownString(text, { isTrusted: true, supportThemeIcons: true }) } : undefined;
		this.welcomeMessageContainer?.classList.toggle('chat-agent-empty-chat-message', !!this._agentEmptyChatMessage);
		this.renderWelcomeViewContentIfNeeded();
	}

	updateGettingStartedTip(): void {
		this.renderGettingStartedTipIfNeeded();
	}

	/**
	 * Whether this surface currently wants to show a getting-started tip. Mirrors
	 * the conditions under which the welcome view is shown, since the tip only
	 * belongs to the empty state of the standard chat layout.
	 */
	private isGettingStartedTipEligible(): boolean {
		if (typeof this.viewOptions.renderGettingStartedTip === 'function' && !this.viewOptions.renderGettingStartedTip()) {
			return false;
		}
		if (this.viewOptions.renderStyle === 'compact' || this.viewOptions.renderStyle === 'minimal') {
			return false;
		}
		if (!this.viewModel) {
			return false;
		}
		return shouldShowChatTip(this.viewModel.getItems().length, this.transcriptProgressActive || this.transcriptContextValue !== undefined, this._isLoading.get());
	}

	private clearGettingStartedTip(): void {
		this._gettingStartedTip.value?.clear();
	}


	private _getGenerateInstructionsMessage(): IMarkdownString {
		// Start checking for instruction files immediately if not already done
		if (!this._instructionFilesCheckPromise) {
			this._instructionFilesCheckPromise = this._checkForAgentInstructionFiles();
			// Use VS Code's idiomatic pattern for disposal-safe promise callbacks
			this._register(thenIfNotDisposed(this._instructionFilesCheckPromise, hasFiles => {
				this._instructionFilesExist = hasFiles;
				// Only re-render if the current view still doesn't have items and we're showing the welcome message
				const hasViewModelItems = this.viewModel?.getItems().length ?? 0;
				if (hasViewModelItems === 0) {
					this.renderWelcomeViewContentIfNeeded();
				}
			}));
		}

		// If we already know the result, use it
		if (this._instructionFilesExist === true) {
			// Don't show generate instructions message if files exist
			return new MarkdownString('');
		} else if (this._instructionFilesExist === false) {
			// Show generate instructions message if no files exist
			return new MarkdownString(localize(
				'chatWidget.instructions',
				"[Generate Agent Instructions]({0}) to onboard AI onto your codebase.",
				`command:${GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID}`
			), { isTrusted: { enabledCommands: [GENERATE_AGENT_INSTRUCTIONS_COMMAND_ID] } });
		}

		// While checking, don't show the generate instructions message
		return new MarkdownString('');
	}

	/**
	 * Checks if any agent instruction files (.github/copilot-instructions.md or AGENTS.md) exist in the workspace.
	 * Used to determine whether to show the "Generate Agent Instructions" hint.
	 *
	 * @returns true if instruction files exist OR if instruction features are disabled (to hide the hint)
	 */
	private async _checkForAgentInstructionFiles(): Promise<boolean> {
		try {
			return (await this.promptsService.listAgentInstructions(CancellationToken.None)).length > 0;
		} catch (error) {
			// On error, assume no instruction files exist to be safe
			this.logService.warn('[ChatWidget] Error checking for instruction files:', error);
			return false;
		}
	}

	private getWelcomeViewContent(additionalMessage: string | IMarkdownString | undefined): IChatViewWelcomeContent {
		if (this._agentEmptyChatMessage) {
			return { title: this._agentEmptyChatMessage.agentName, message: this._agentEmptyChatMessage.markdown, icon: Codicon.chatSparkle };
		}
		if (this.isLockedToCodingAgent && !this._lockedAgent?.agentHostProviderId) {
			// Check for provider-specific customizations from chat sessions service
			const contribution = this._lockedAgent ? this.chatSessionsService.getChatSessionContribution(this._lockedAgent.id) : undefined;
			const providerIcon = contribution?.icon;
			const providerTitle = contribution?.welcomeTitle;
			const providerMessage = contribution?.welcomeMessage;

			// Fallback to default messages if provider doesn't specify
			const message = providerMessage
				? new MarkdownString(providerMessage)
				: (this._lockedAgent?.prefix === '@copilot '
					? new MarkdownString(localize('copilotCodingAgentMessage', "This chat session will be forwarded to the {0} [coding agent]({1}) where work is completed in the background. ", this._lockedAgent.prefix, 'https://aka.ms/coding-agent-docs') + DISCLAIMER, { isTrusted: true })
					: new MarkdownString(localize('genericCodingAgentMessage', "This chat session will be forwarded to the {0} coding agent where work is completed in the background. ", this._lockedAgent?.prefix) + DISCLAIMER));

			return {
				title: providerTitle ?? localize('codingAgentTitle', "Delegate to {0}", this._lockedAgent?.prefix),
				message,
				icon: providerIcon ?? Codicon.sendToRemoteAgent,
				additionalMessage,
				useLargeIcon: !!providerIcon,
			};
		}

		let title: string;
		if (this.input.currentModeKind === ChatModeKind.Ask) {
			title = localize('chatDescription', "Ask about your code");
		} else if (this.input.currentModeKind === ChatModeKind.Edit) {
			title = localize('editsTitle', "Edit in context");
		} else {
			title = localize('agentTitle', "Build with Agent");
		}

		return {
			title,
			message: new MarkdownString(DISCLAIMER),
			icon: Codicon.chatSparkle,
			additionalMessage,
		};
	}

	private async renderChatEditingSessionState() {
		if (!this.input) {
			return;
		}
		this.input.renderChatEditingSessionState(this._editingSession.get() ?? null);
	}

	private async renderFollowups(): Promise<void> {
		const lastItem = this.listWidget.lastItem;
		if (lastItem && isResponseVM(lastItem) && lastItem.isComplete) {
			this.input.renderFollowups(lastItem.replyFollowups, lastItem);
		} else {
			this.input.renderFollowups(undefined, undefined);
		}
	}

	/**
	 * @param announce Whether to tell screen reader users when the actions appear. Only a response
	 * that just completed does; restored history and re-renders show them silently.
	 */
	private renderChatSuggestNextWidget(announce = false): void {
		if (this.lifecycleService.willShutdown) {
			return;
		}

		if (this._readOnly) {
			this.chatSuggestNextWidget.hide();
			return;
		}

		// Skip rendering in coding agent sessions unless the agent supports hand-offs
		if (this.isLockedToCodingAgent && !this._attachmentCapabilities.supportsHandOffs) {
			this.chatSuggestNextWidget.hide();
			return;
		}

		const items = this.viewModel?.getItems() ?? [];
		if (!items.length) {
			return;
		}

		const lastItem = items[items.length - 1];
		const lastResponseComplete = lastItem && isResponseVM(lastItem) && lastItem.isComplete;
		if (!lastResponseComplete || lastItem.isCanceled) {
			this.chatSuggestNextWidget.hide();
			return;
		}

		// Derive handoffs from the mode that generated the last response, not the current UI selection.
		// This ensures handoffs reflect what the response agent offers, regardless of mode picker state.
		// Fall back to the current mode picker for old sessions where modeInfo was not persisted.
		const modeInfo = lastItem.model.request?.modeInfo;
		const modes = this.input.currentChatModesObs.get();
		let responseMode: IChatMode | undefined;
		if (modeInfo?.modeInstructions?.name) {
			responseMode = modes.findModeByName(modeInfo.modeInstructions.name);
		} else if (modeInfo?.kind) {
			responseMode = modes.findModeById(modeInfo.kind);
		} else {
			responseMode = this.input.currentModeObs.get();
		}

		const handoffs = responseMode?.handOffs?.get();

		if (responseMode && handoffs && handoffs.length > 0) {
			// In Autopilot mode, automatically trigger the first auto-send handoff
			// so the plan flows seamlessly into implementation without user interaction.
			const permissionLevel = this.inputPart.currentModeInfo.permissionLevel;
			if (permissionLevel === ChatPermissionLevel.Autopilot) {
				const autoSendHandoff = handoffs.find(h => h.send);
				if (autoSendHandoff) {
					this.handleNextPromptSelection(autoSendHandoff);
					return;
				}
			}

			// Log telemetry only when widget transitions from hidden to visible
			const wasHidden = !this.chatSuggestNextWidget.isVisible;
			this.chatSuggestNextWidget.render(responseMode);

			if (wasHidden) {
				if (announce) {
					this.announceSuggestNextWidget();
				}
				this.telemetryService.publicLog2<ChatHandoffWidgetShownEvent, ChatHandoffWidgetShownClassification>('chat.handoffWidgetShown', {
					agent: getModeNameForTelemetry(responseMode),
					handoffCount: handoffs.length
				});
			}
		} else {
			this.chatSuggestNextWidget.hide();
		}

		// Trigger layout update
		if (this.bodyDimension) {
			this.doLayout(this.bodyDimension.height, this.bodyDimension.width);
		}
	}

	/** Shows the next steps widget when a response completes (not when its request starts). */
	private onDidCompleteRequest(): void {
		const lastRequest = this.viewModel?.model.getRequests().at(-1);
		const wasCancelled = lastRequest?.response?.isCanceled ?? false;
		if (wasCancelled) {
			// Clear todo list when request is cancelled
			this.inputPart?.clearTodoListWidget(this.viewModel?.sessionResource, true);
		}
		// Only show if response wasn't canceled
		this.renderChatSuggestNextWidget(true);

		// Mark the session as read when the request completes and the widget is visible
		if (this.visible && this.viewModel?.sessionResource) {
			this.agentSessionsService.getSession(this.viewModel.sessionResource)?.setRead(true);
		}
	}

	/** Tells screen reader users which actions appeared, unless the chat or the actions are not shown, or stop being shown first. */
	private announceSuggestNextWidget(): void {
		const viewModel = this.viewModel;
		const isShown = () => this.visible && this.viewModel === viewModel && this.chatSuggestNextWidget.height > 0;
		if (!isShown()) {
			return;
		}
		const pending = new DisposableStore();
		pending.add(disposableTimeout(() => {
			if (isShown()) {
				this.chatSuggestNextWidget.announce();
			}
		}, SUGGEST_NEXT_ANNOUNCEMENT_DELAY));
		pending.add(this.chatSuggestNextWidget.onDidChangeHeight(() => {
			if (!this.chatSuggestNextWidget.isVisible) {
				pending.dispose();
			}
		}));
		pending.add(this.onDidHide(() => pending.dispose()));
		this.suggestNextAnnouncement.value = pending;
	}

	private handleNextPromptSelection(handoff: IHandOff, agentId?: string, withAutopilot?: boolean): void {
		// Hide the widget after selection
		this.chatSuggestNextWidget.hide();

		// If starting with Autopilot, set permission level before submitting
		if (withAutopilot) {
			this.inputPart.setPermissionLevel(ChatPermissionLevel.Autopilot);
		}

		const promptToUse = handoff.prompt;

		// Log telemetry
		const currentMode = this.input.currentModeObs.get();
		const toMode = handoff.agent ? this.input.currentChatModesObs.get().findModeByName(handoff.agent) : undefined;
		this.telemetryService.publicLog2<ChatHandoffClickEvent, ChatHandoffClickClassification>('chat.handoffClicked', {
			provider: getAgentHostProviderForTelemetry(this.viewModel ? getChatSessionType(this.viewModel.model.sessionResource) : undefined, this.chatSessionsService),
			fromAgent: getModeNameForTelemetry(currentMode),
			toAgent: agentId || (toMode ? getModeNameForTelemetry(toMode) : ''),
			hasPrompt: Boolean(promptToUse),
			autoSend: Boolean(handoff.send)
		});

		this.executeHandoff(handoff, agentId).catch(e => {
			const target = agentId ?? handoff.agent ?? 'unknown';
			this.logService.error(`[Handoff] Failed to execute handoff '${handoff.label}' to '${target}'`, e);
		});
	}

	async executeHandoff(handoff: IHandOff, agentId?: string): Promise<void> {
		this.chatSuggestNextWidget.hide();

		const promptToUse = handoff.prompt;

		// If agentId is provided (from chevron dropdown), delegate to that chat session
		// Otherwise, switch to the handoff agent
		if (agentId) {
			// Delegate to chat session (e.g., @background or @cloud)
			this.input.setValue(`@${agentId} ${promptToUse}`, false);
			this.input.focus();
			// Auto-submit for delegated chat sessions
			this.acceptInput().catch(e => this.logService.error(`[Handoff] Failed to submit delegated handoff to '@${agentId}'`, e));
		} else if (handoff.agent) {
			// Regular handoff to specified agent
			const switched = await this._switchToAgentByName(handoff.agent);
			if (!switched) {
				this.logService.warn(`[Handoff] Did not execute handoff '${handoff.label}' to '${handoff.agent}' because switching agents was unsuccessful`);
				return;
			}
			// Switch to the specified model if provided
			const modelReady = handoff.model ? this.input.requestModelByQualifiedName([handoff.model]) : undefined;
			// Insert the handoff prompt into the input
			this.input.setValue(promptToUse, false);
			this.input.focus();

			// Auto-submit if send flag is true
			if (handoff.send) {
				if (modelReady && !await modelReady) {
					return;
				}
				this.acceptInput().catch(e => this.logService.error(`[Handoff] Failed to submit handoff to '${handoff.agent}'`, e));
			}
		}
	}

	async handleDelegationExitIfNeeded(sourceAgent: Pick<IChatAgentData, 'id' | 'name'> | undefined, targetAgent: IChatAgentData | undefined): Promise<void> {
		if (!this._shouldExitAfterDelegation(sourceAgent, targetAgent)) {
			return;
		}

		this.logService.debug(`[Delegation] Will exit after delegation: sourceAgent=${sourceAgent?.id}, targetAgent=${targetAgent?.id}`);
		try {
			await this._handleDelegationExit();
		} catch (e) {
			this.logService.error('[Delegation] Failed to handle delegation exit', e);
		}
	}

	private _shouldExitAfterDelegation(sourceAgent: Pick<IChatAgentData, 'id' | 'name'> | undefined, targetAgent: IChatAgentData | undefined): boolean {
		if (!targetAgent) {
			this.logService.debug('[Delegation] _shouldExitAfterDelegation: false (no targetAgent)');
			return false;
		}

		if (!this.configurationService.getValue<boolean>(ChatConfiguration.ExitAfterDelegation)) {
			this.logService.debug('[Delegation] _shouldExitAfterDelegation: false (ExitAfterDelegation config disabled)');
			return false;
		}

		// Never exit if the source and target are the same (that means that you're providing a follow up, etc.)
		// NOTE: sourceAgent would be the chatWidget's 'lockedAgent'
		if (sourceAgent && sourceAgent.id === targetAgent.id) {
			this.logService.debug('[Delegation] _shouldExitAfterDelegation: false (source and target agents are the same)');
			return false;
		}

		if (!isIChatViewViewContext(this.viewContext)) {
			this.logService.debug('[Delegation] _shouldExitAfterDelegation: false (not in chat view context)');
			return false;
		}

		const contribution = this.chatSessionsService.getChatSessionContribution(targetAgent.id);
		if (!contribution) {
			this.logService.debug(`[Delegation] _shouldExitAfterDelegation: false (no contribution found for targetAgent.id=${targetAgent.id})`);
			return false;
		}

		if (contribution.canDelegate !== true) {
			this.logService.debug(`[Delegation] _shouldExitAfterDelegation: false (contribution.canDelegate=${contribution.canDelegate}, expected true)`);
			return false;
		}

		this.logService.debug('[Delegation] _shouldExitAfterDelegation: true');
		return true;
	}

	/**
	 * Handles the exit of the panel chat when a delegation to another session occurs.
	 * Waits for the response to complete and any pending confirmations to be resolved,
	 * then clears the widget unless the final message is an error.
	 */
	private async _handleDelegationExit(): Promise<void> {
		const viewModel = this.viewModel;
		if (!viewModel) {
			this.logService.debug('[Delegation] _handleDelegationExit: no viewModel, returning');
			return;
		}

		const parentSessionResource = viewModel.sessionResource;
		this.logService.debug(`[Delegation] _handleDelegationExit: parentSessionResource=${parentSessionResource.toString()}`);

		// Check if response is complete, not pending confirmation, and has no error
		const checkIfShouldClear = (): boolean => {
			const items = viewModel.getItems();
			const lastItem = items[items.length - 1];
			if (lastItem && isResponseVM(lastItem) && lastItem.model && lastItem.isComplete && !lastItem.model.isPendingConfirmation.get()) {
				const hasError = Boolean(lastItem.result?.errorDetails);
				return !hasError;
			}
			return false;
		};

		if (checkIfShouldClear()) {
			this.logService.debug('[Delegation] Response complete, archiving session before clearing');
			// Archive BEFORE clearing to ensure session still exists in agentSessionsService
			await this.archiveLocalParentSession(parentSessionResource);
			await this.clear();
			return;
		}

		this.logService.debug('[Delegation] Waiting for response to complete...');
		const shouldClear = await new Promise<boolean>(resolve => {
			const disposable = viewModel.onDidChange(() => {
				const result = checkIfShouldClear();
				if (result) {
					cleanup();
					resolve(true);
				}
			});
			const timeout = setTimeout(() => {
				this.logService.debug('[Delegation] Timeout waiting for response to complete');
				cleanup();
				resolve(false);
			}, 30_000); // 30 second timeout
			const cleanup = () => {
				clearTimeout(timeout);
				disposable.dispose();
			};
		});

		if (shouldClear) {
			this.logService.debug('[Delegation] Response completed, archiving session before clearing');
			await this.archiveLocalParentSession(parentSessionResource);
			await this.clear();
		} else {
			this.logService.debug('[Delegation] Not clearing (timeout or error)');
		}
	}

	private async archiveLocalParentSession(sessionResource: URI): Promise<void> {
		// In the regular workbench, only archive local chat sessions.
		// In the sessions window, allow archiving any session type after delegation.
		if (getChatSessionType(sessionResource) !== localChatSessionType && !IsSessionsWindowContext.getValue(this.contextKeyService) && !this.viewOptions.isSessionsWindow) {
			return;
		}

		this.logService.debug(`[Delegation] archiveLocalParentSession: archiving session ${sessionResource.toString()}`);

		// Implicitly keep parent session's changes as they've now been delegated to the new agent.
		await this.chatService.getSession(sessionResource)?.editingSession?.accept();

		const session = this.agentSessionsService.getSession(sessionResource);
		if (session) {
			session.setArchived(true);
			this.logService.debug('[Delegation] archiveLocalParentSession: session archived successfully');
		} else {
			this.logService.warn(`[Delegation] archiveLocalParentSession: session not found in agentSessionsService for ${sessionResource.toString()}`);
		}
	}

	/**
	 * Mark the chat shown in this widget as read-only (non-interactive) or not.
	 * Read-only chats hide the composer and expose a context key so mutating
	 * actions (e.g. Start Over, Restore Checkpoint) are not offered.
	 */
	setReadOnly(readOnly: boolean, keepInputVisible = false, historyStatus: IChatSessionHistoryStatus | undefined = this.viewModel?.model.historyStatus?.get()): void {
		const wasReadOnly = this._readOnly;
		this._readOnly = readOnly;
		this._draftOnly.set(readOnly && keepInputVisible, undefined);
		this._readOnlyContextKey.set(readOnly || this.isTranscriptProgressActive);
		if (readOnly) {
			if (this.viewModel?.editing) {
				this.finishedEditing();
			}
			this.chatSuggestNextWidget.hide();
			if (this.hasInputFocus() && !keepInputVisible) {
				if (this.listWidget.focusLastItem(true) < 0) {
					this.listWidget.focus();
				}
			}
		} else if (wasReadOnly) {
			this.renderChatSuggestNextWidget();
		}
		this.readOnlyBanner?.setContent(this.getReadOnlyBannerContent(historyStatus));
		const wasBannerVisible = this.readOnlyBanner?.visible;
		this.readOnlyBanner?.setVisible(readOnly && (!keepInputVisible || !!historyStatus));
		const inputVisible = !readOnly || keepInputVisible;
		if (this._inputVisible === inputVisible && wasBannerVisible !== this.readOnlyBanner?.visible) {
			this._layoutListForInputHeight();
		}
		this.setInputVisible(inputVisible);
		// Authoritative over the lock/unlock `editable` toggles below.
		this._applyRendererEditable(!readOnly);
		// Rows only need a rerender when they were rendered with other options.
		if (this._listRowsStale) {
			this.rerenderListIfConnected();
		}
	}

	private _listRerenderPending = false;

	/**
	 * Re-renders the list rows. A detached or hidden list measures every row as 0px,
	 * so the rerender is deferred until a layout gives the list real dimensions.
	 */
	private rerenderListIfConnected(): void {
		if (!this.visible || !this.listWidget) {
			return;
		}
		const listDomNode = this.listWidget.domNode;
		if (listDomNode.isConnected && listDomNode.offsetHeight > 0) {
			this._listRerenderPending = false;
			this._listRowsStale = false;
			this.listWidget.rerender();
		} else {
			this._listRerenderPending = true;
		}
	}

	private flushPendingListRerender(): void {
		if (this._listRerenderPending) {
			this.rerenderListIfConnected();
		}
	}

	private getReadOnlyBannerContent(historyStatus: IChatSessionHistoryStatus | undefined): IChatReadOnlyBannerContent {
		const resource = this.viewModel?.sessionResource;
		if (this.policyReadOnly) {
			const message = localize('chatReadOnlyBanner.managedPolicy', "This chat is read-only because your organization requires the new Copilot experience.");
			if (!resource) {
				return { message, action: historyStatus?.action };
			}
			const hasRequests = this.viewModel?.model.hasRequests;
			const canMove = hasRequests && this._agentHostService.supportsConversationImport;
			return {
				message,
				action: {
					label: !hasRequests
						? localize('chatReadOnlyBanner.newCopilot', "New Copilot Chat")
						: canMove
							? localize('chatReadOnlyBanner.continueInCopilot', "Move to Copilot")
							: localize('chatReadOnlyBanner.continueWithTranscript', "Continue in Copilot"),
					tooltip: !hasRequests
						? localize('chatReadOnlyBanner.newDescription', "Start a new Copilot chat with your draft. Nothing will be sent automatically.")
						: canMove
							? localize('chatReadOnlyBanner.continueDescription', "Keep your conversation and draft in Copilot, then archive this chat. Nothing will be sent automatically.")
							: localize('chatReadOnlyBanner.continueWithTranscriptDescription', "Start a new Copilot chat with this conversation attached as context and your draft. This chat stays available. Nothing will be sent automatically."),
					run: () => this.moveLocalChatToCopilot(resource, 'manual'),
				},
			};
		}
		if (this.archivedReadOnly && resource) {
			const archived = getArchivedChatReadOnlyBannerContent(this.archiveActionWording.get(), () => this.restoreArchivedSession(resource));
			// Like the Agents window, keep history recovery available beside the restore action.
			return historyStatus?.kind === 'history' ? {
				message: localize('chatReadOnlyBanner.historyArchived', "{0} {1}", historyStatus.message, archived.message),
				action: historyStatus.action,
				secondaryAction: archived.action,
			} : archived;
		}
		return { message: historyStatus?.message ?? this.readOnlyBannerMessage, action: historyStatus?.action };
	}

	/**
	 * Restores the archived Agent Host session that owns the shown chat. Like the Agents window, an archived chat
	 * of a session that is not archived is restored on its own, and keeps its own archived state otherwise.
	 */
	private restoreArchivedSession(sessionResource: URI): void {
		const owner = this.agentSessionsService.getSession(getAgentHostSessionResource(sessionResource));
		const session = owner?.isArchived() ? owner : this.agentSessionsService.getSession(sessionResource);
		if (session?.isArchived() && (!isAgentSessionChild(session) || session.canArchive === true)) {
			session.setArchived(false);
		}
	}

	private observeSessionArchived(model: IChatModel): IObservable<boolean> {
		const agentHost = isAgentHostTarget(getChatSessionType(model.sessionResource));
		return isLocalChatSessionSubjectToManagedPolicy(model.sessionResource, model.initialLocation) || agentHost
			? observableFromEvent(this, this.agentSessionsService.model.onDidChangeSessions, () =>
				this.agentSessionsService.getSession(model.sessionResource)?.isArchived() === true
				|| (agentHost && this.agentSessionsService.getSession(getAgentHostSessionResource(model.sessionResource))?.isArchived() === true))
			: constObservable(false);
	}

	/** Moves a Local chat to Copilot, reporting whether it ran on its own or the user chose it. */
	private moveLocalChatToCopilot(sessionResource: URI, trigger: LocalChatMigrationTrigger): Promise<void> {
		return this.commandService.executeCommand<void>(CONTINUE_CHAT_IN_COPILOT_ACTION_ID, {
			$mid: MarshalledId.ChatViewContext, sessionResource, inputUri: this.input.inputUri, trigger,
		});
	}

	private updateReadOnlyState(model: IChatModel, archived: boolean, reader: IReader): void {
		const policyRequired = this.isPolicyRequired(model, reader);
		this.policyReadOnly = this.isPolicyReadOnly(policyRequired, archived);
		// Archiving makes an Agent Host chat read-only, which restoring its session undoes.
		this.archivedReadOnly = archived && isAgentHostTarget(getChatSessionType(model.sessionResource));
		if (this.archivedReadOnly && this.readOnlyBanner) {
			// The banner labels its restore action with the configured archive wording.
			this.archiveActionWording.read(reader);
		}
		const readOnly = model.isReadOnly.read(reader) || policyRequired || this.archivedReadOnly;
		this.setReadOnly(readOnly, !policyRequired && !archived && model.isInputBlocked.read(reader), model.historyStatus?.read(reader));
	}

	private isPolicyRequired(model: IChatModel, reader: IReader): boolean {
		return isLocalChatSessionSubjectToManagedPolicy(model.sessionResource, model.initialLocation) && this.policyRequiresAgentHost.read(reader);
	}

	/**
	 * An archived chat was already moved, unless the host cannot import history or
	 * runs on a remote (where earlier moves archived the source before remote import
	 * was supported); keep offering the manual action there without auto-moving.
	 */
	private isPolicyReadOnly(policyRequired: boolean, archived: boolean): boolean {
		return policyRequired && (!archived || !this._agentHostService.supportsConversationImport || this._agentHostService.clientConnectionKind === AgentHostClientConnectionKind.RemoteExtensionHost);
	}

	/**
	 * Reports, once per chat in this view, that a Local chat is offered to be moved because a policy requires Copilot.
	 * Whether the chat can import its conversation is only known once the host has started, and an offer counts only
	 * once the user can see it.
	 */
	private reportMigrationOffers(model: IChatModel, archived: IObservable<boolean>): IDisposable {
		return autorun(reader => {
			const isArchived = archived.read(reader);
			if (!this._visible.read(reader) || !this.isPolicyReadOnly(this.isPolicyRequired(model, reader), isArchived) || this._agentHostService.initializeResult?.read(reader) === undefined) {
				return;
			}
			const reported = this._reportedMigrationOffers ??= new ResourceSet();
			if (reported.has(model.sessionResource)) {
				return;
			}
			reported.add(model.sessionResource);
			logLocalChatMigrationOffered(this.telemetryService, {
				policyRequired: true,
				hasRequests: model.hasRequests,
				archived: isArchived,
				blockedReason: this._agentHostService.supportsConversationImport ? 'none' : 'importUnsupported',
				remoteExtensionHost: this._agentHostService.clientConnectionKind === AgentHostClientConnectionKind.RemoteExtensionHost,
				location: this.viewOptions.isSessionsWindow ? 'agentsWindow' : isIChatViewViewContext(this.viewContext) ? 'panel' : 'editor',
			});
		});
	}

	private autoMigratePolicySession(model: IChatModel, archived: IObservable<boolean>): IDisposable {
		const provider = model.sessionResource.scheme === 'agent-host-claude' ? 'claude' : model.sessionResource.scheme === 'agent-host-codex' ? 'codex' : undefined;
		// Without import support the action only attaches a transcript and keeps this
		// chat, so running it automatically would start another Copilot chat on every open.
		if (model.initialLocation !== ChatAgentLocation.Chat || (!provider && (this.viewOptions.isSessionsWindow || !isLocalChatSessionSubjectToManagedPolicy(model.sessionResource, model.initialLocation)))) {
			return Disposable.None;
		}
		const providerDisabled = provider ? observableFromEvent(Event.filter(this.configurationService.onDidChangeConfiguration, event => affectsAgentHostProviderPreference(event, true)), () => isLocalAgentHostProviderDisabledByPolicy(provider, this.configurationService)) : constObservable(true);
		const hasRequests = observableFromEvent(model.onDidChange, () => model.hasRequests);
		let attempted = false;
		return autorun(reader => {
			this._agentHostService.initializeResult?.read(reader);
			if (attempted || !this._visible.read(reader) || !this.policyRequiresAgentHost.read(reader) || !providerDisabled.read(reader) || archived.read(reader) || model.requestInProgress.read(reader) || !hasRequests.read(reader) || (!provider && !this._agentHostService.supportsConversationImport) || (provider && !model.isReadOnly.read(reader))) {
				return;
			}
			// Let the widget finish binding the transcript and restoring the draft first.
			reader.store.add(disposableTimeout(async () => {
				if (this.viewModel?.model !== model) {
					return;
				}
				attempted = true;
				const movingMessage = localize('chatReadOnlyBanner.movingToCopilot', "Moving this chat to Copilot…");
				if (this.readOnlyBanner) {
					this.readOnlyBanner.setContent({ ...this.readOnlyBanner.content, message: movingMessage });
				} else {
					status(movingMessage);
				}
				try {
					if (provider) {
						const run = () => this.policyContinuationService.continueInCopilot(model.sessionResource, 'automatic');
						await (this.readOnlyBanner ? this.readOnlyBanner.runAction(run) : run());
					} else {
						// Run through the banner so it shows the move in progress, but report it as automatic.
						await this.readOnlyBanner?.runAction(() => this.moveLocalChatToCopilot(model.sessionResource, 'automatic'));
					}
				} catch (error) {
					if (isCancellationError(error)) {
						if (this.viewModel?.model === model) {
							this.setReadOnly(this._readOnly);
							const historyStatus = model.historyStatus?.read(undefined);
							if (!this.readOnlyBanner && historyStatus) {
								status(historyStatus.message);
							}
						}
					} else {
						this.logService.error(provider ? 'Failed to automatically continue Agent Host chat in Copilot' : 'Failed to automatically move Local chat to Copilot', error);
						if (this.viewModel?.model === model) {
							const failedMessage = provider
								? localize('chatReadOnlyBanner.continueFailed', "Couldn't move this chat to Copilot. Use Continue in Copilot to try again.")
								: localize('chatReadOnlyBanner.moveFailed', "Couldn't move this chat to Copilot. Use Move to Copilot to try again.");
							if (this.readOnlyBanner) {
								this.readOnlyBanner.setContent({ ...this.readOnlyBanner.content, message: failedMessage });
							} else {
								status(failedMessage);
							}
						}
					}
				}
			}, 0));
		});
	}

	/**
	 * Applies the renderer's `editable` option, forcing it off while the chat is
	 * read-only so the lock/unlock transitions can never re-enable request
	 * editing on a read-only chat.
	 */
	private _applyRendererEditable(editable: boolean): void {
		const readOnly = this._readOnly || this.isTranscriptProgressActive;
		editable = editable && !readOnly;
		if (editable !== this._rendererEditable || readOnly !== this._rendererReadOnly) {
			this._rendererEditable = editable;
			this._rendererReadOnly = readOnly;
			this._listRowsStale = true;
		}
		this.listWidget?.updateRendererOptions({ editable, readOnly });
	}

	/**
	 * Show or hide the input part. Hidden inputs are removed from the DOM flow
	 * unless they contain persistent content. Used to render read-only chats
	 * without a composer while retaining input-adjacent status controls.
	 */
	setInputVisible(visible: boolean): void {
		const changed = this._inputVisible !== visible;
		this._inputVisible = visible;
		this._inputVisibleObs.set(visible, undefined);
		// Re-applied in `createInput` so a rebuilt input part keeps the correct visibility.
		this._applyInputVisibility();
		if (changed && this.bodyDimension) {
			this._layoutListForInputHeight();
		}
	}

	/**
	 * Updates the horizontal space reserved for chat item content and re-lays out embedded editors.
	 */
	setContentHorizontalPadding(contentHorizontalPadding: number): void {
		this.listWidget.updateRendererOptions({ contentHorizontalPadding });
		if (this.bodyDimension) {
			this._layoutListForInputHeight();
		}
	}

	/**
	 * Updates the horizontal padding that queued and steering messages have on top of that of every chat item,
	 * and re-lays out their embedded editors.
	 */
	setPendingRequestExtraHorizontalPadding(pendingRequestExtraHorizontalPadding: number): void {
		this.listWidget.updateRendererOptions({ pendingRequestExtraHorizontalPadding });
	}

	private _applyInputVisibility(): void {
		const inputElement = this.inputPartDisposable.value?.element;
		if (inputElement) {
			inputElement.classList.toggle('chat-input-hidden', !this._inputVisible);
			inputElement.style.display = '';
		}
	}

	setVisible(visible: boolean): void {
		const wasVisible = this._visible.get();
		this._visible.set(visible, undefined);
		this.visibleChangeCount++;
		this.listWidget.setVisible(visible);
		this.input.setVisible(visible);

		if (visible) {
			if (!wasVisible) {
				this.visibilityTimeoutDisposable.value = disposableTimeout(() => {
					// Progressive rendering paused while hidden, so start it up again.
					// Do it after a timeout because the container is not visible yet (it should be but offsetHeight returns 0 here)
					if (this._visible.get()) {
						this.onDidChangeItems(true);
						this.revealPendingRequest();
					}
				}, 0);

				this.visibilityAnimationFrameDisposable.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(this.listContainer), () => {
					this._onDidShow.fire();
				});
			}
		} else if (wasVisible) {
			this._onDidHide.fire();
		}
	}

	registerBackgroundActivityPillSections(sections: IChatBackgroundActivityPillSections): IDisposable {
		this.backgroundActivityPillSections.set(sections, undefined);
		return toDisposable(() => {
			if (this.backgroundActivityPillSections.get() === sections) {
				this.backgroundActivityPillSections.set(undefined, undefined);
			}
		});
	}

	private createList(listContainer: HTMLElement, options: IChatListItemRendererOptions): void {
		// Create a dom element to hold UI from editor widgets embedded in chat messages
		const overflowWidgetsContainer = document.createElement('div');
		overflowWidgetsContainer.classList.add('chat-overflow-widget-container', 'monaco-editor');
		listContainer.append(overflowWidgetsContainer);

		// Create chat list widget
		this.listWidget = this._register(this.instantiationService.createInstance(
			ChatListWidget,
			listContainer,
			{
				rendererOptions: {
					...options,
					readOnly: this._readOnly,
					progressMessageAction: this.transcriptProgressAction,
					backgroundActivityPillSections: {
						subagents: derived(reader => this.backgroundActivityPillSections.read(reader)?.subagents?.read(reader) ?? []),
						backgroundShells: derived(reader => this.backgroundActivityPillSections.read(reader)?.backgroundShells?.read(reader) ?? []),
					},
				},
				stickyProgress: !this.viewOptions.renderInputOnTop && options.renderStyle !== 'minimal',
				defaultElementHeight: this.viewOptions.defaultElementHeight ?? 200,
				overflowWidgetsDomNode: overflowWidgetsContainer,
				styles: {
					listForeground: this.styles.listForeground,
					listBackground: this.styles.listBackground,
					listShadow: this.styles.listShadow,
				},
				currentChatMode: () => this.input.currentModeKind,
				getWidget: () => this,
				filter: this.viewOptions.filter ? { filter: this.viewOptions.filter.bind(this.viewOptions) } : undefined,
				viewModel: this.viewModel,
				editorOptions: this.editorOptions,
				location: this.location,
				getSelectedModelRequestOptions: () => this.getSelectedModelRequestOptions(),
				getCurrentModeInfo: () => this.input.currentModeInfo,
				getEditingValue: () => this.input.getPromptText(),
				paddingBottom: this._getListPaddingBottom(),
				tabIndex: this.viewOptions.transcriptTabIndex,
			}
		));
		this.listWidget.setStickyProgressContainer(this.inputPart.persistentContentContainerElement);

		// Wire up ChatWidget-specific list widget events
		this._register(this.listWidget.onDidClickRequest(item => this.handleRequestClick(item)));

		this._register(this.listWidget.onDidRerender(item => {
			if (isScheduledRequestVM(item.currentElement) && item.currentElement.editing) {
				this.renderScheduledRequestInput(item, item.currentElement);
				return;
			}
			if (isRequestVM(item.currentElement) && this.configurationService.getValue<string>('chat.editRequests') !== 'input') {
				// Don't move the input into sticky scroll rows
				if (dom.findParentWithClass(item.rowContainer, 'monaco-tree-sticky-row')) {
					return;
				}
				if (!item.rowContainer.contains(this.inputContainer)) {
					item.requestTimestampContainer.before(this.inputContainer);
				}
				this.input.focus();
			}
		}));

		this._register(this.listWidget.onDidDispose(() => {
			this.focusedInputDOM.appendChild(this.inputContainer);
			this.input.focus();
		}));

		this._register(this.listWidget.onDidFocusOutside(() => {
			void this.cancelEditing();
		}));

		this._register(this.listWidget.onDidClickFollowup(item => {
			// is this used anymore?
			this.acceptInput(item.message);
		}));

		this._register(this.listWidget.onDidChangeContentHeight(() => {
			this._onDidChangeContentHeight.fire();
		}));

		this._register(this.listWidget.onDidFocus(() => {
			this._onDidFocus.fire();
		}));
		this._register(this.listWidget.onDidScroll(() => {
			this._onDidScroll.fire();
		}));
	}

	private handleRequestClick(item: IChatListItemTemplate): void {
		const currentElement = item.currentElement;
		if (dom.findParentWithClass(item.rowContainer, 'monaco-tree-sticky-row') && isRequestVM(currentElement)) {
			this.listWidget.reveal(currentElement, 0);
			const realTemplate = this.listWidget.getTemplateDataForRequestId(currentElement.id);
			if (realTemplate) {
				this.clickedRequest(realTemplate);
			}
			return;
		}
		this.clickedRequest(item);
	}

	takeSuggestedRequestIntoInput(id: string): void {
		const drafts = this.suggestedRequests;
		const draft = drafts?.getSuggestedRequest(id);
		if (!drafts || !draft || !isEqual(draft.session, this.viewModel?.sessionResource) || this.isInputSubmissionBlocked() || this._sendingSuggestedRequests?.has(id)
			|| this.viewModel?.editing || this._scheduledRequestEdit || this.getInput() || this.input.attachmentModel.attachments.length) {
			return;
		}
		if (drafts.takeForEditing(id)) {
			this.input.setValue(draft.text, false);
			this.refreshParsedInput();
			this.focusInput();
		}
	}

	startEditing(requestId: string): void {
		if (this._readOnly || this.isTranscriptProgressActive) {
			return;
		}

		const editedRequest = this.listWidget.getTemplateDataForRequestId(requestId);
		if (editedRequest) {
			this.clickedRequest(editedRequest);
		}
	}

	revealScheduledRequest(requestId: string): void {
		const request = this.viewModel?.getItems().find((item): item is IChatScheduledRequestViewModel => isScheduledRequestVM(item) && item.id === `scheduled:${requestId}`);
		if (!request?.editing || this._readOnly) {
			return;
		}

		// View-model changes are batched; refresh before revealing a newly edited, virtualized row.
		this.listWidget.refresh();
		this.listWidget.reveal(request);
		if (this._scheduledRequestEdit?.state === request.editing) {
			this.input.focus();
		}
	}

	private clickedRequest(item: IChatListItemTemplate) {

		const currentElement = item.currentElement;
		if (isRequestVM(currentElement) && isNextActionPredictionSteerMessage(currentElement.agentHostMetadata)) {
			return;
		}
		// A suggested request is no request of the model, so it is never edited in place: a click takes it
		// into the input to edit, as its Edit button and Tab do.
		if (isSuggestedRequestVM(currentElement)) {
			this.takeSuggestedRequestIntoInput(currentElement.id);
			return;
		}
		if (isRequestVM(currentElement) && !currentElement.isPendingRequestHandoff && !this.viewModel?.editing && !this._scheduledRequestEdit) {

			const requests = this.viewModel?.model.getRequests();
			if (!requests || !this.viewModel?.sessionResource) {
				return;
			}

			// this will only ever be true if we restored a checkpoint
			if (this.viewModel?.model.checkpoint) {
				this.recentlyRestoredCheckpoint = true;
			}

			this.viewModel?.model.setCheckpoint(currentElement.id);

			// set contexts and request to false
			const currentContext: IChatRequestVariableEntry[] = [];
			const addedContextIds = new Set<string>();
			const addToContext = (entry: IChatRequestVariableEntry) => {
				const dedupKey = entry.range ? `${entry.id}:${entry.range.start}-${entry.range.endExclusive}` : entry.id;
				if (addedContextIds.has(dedupKey) || isWorkspaceVariableEntry(entry)) {
					return;
				}
				if ((isPromptFileVariableEntry(entry) || isPromptTextVariableEntry(entry)) && entry.automaticallyAdded) {
					return;
				}
				addedContextIds.add(dedupKey);
				currentContext.push(entry);
			};
			for (let i = requests.length - 1; i >= 0; i -= 1) {
				const request = requests[i];
				if (request.id === currentElement.id) {
					request.setShouldBeBlocked(false); // unblocking just this request.
					request.attachedContext?.forEach(addToContext);
				}
			}
			currentElement.variables.forEach(addToContext);

			// set states
			this.viewModel?.setEditing(currentElement);
			const editingStore = this._editingDisposables.value = new DisposableStore();
			if (item?.contextKeyService) {
				ChatContextKeys.currentlyEditing.bindTo(item.contextKeyService).set(true);
			}

			const isEditingSentRequest = currentElement.pendingKind === undefined
				? ChatContextKeys.EditingRequestType.Sent
				: currentElement.pendingKind === ChatRequestQueueKind.Queued
					? ChatContextKeys.EditingRequestType.Queue
					: ChatContextKeys.EditingRequestType.Steer;
			const isInput = this.configurationService.getValue<string>('chat.editRequests') === 'input';
			this.inputPart?.setEditing(!!this.viewModel?.editing && isInput, isEditingSentRequest);

			if (!isInput) {
				this.createInlineInput(item, editingStore, isEditingSentRequest);
			} else {
				this.inputPart.element.classList.add('editing');
			}
			if (currentElement.modelId) {
				void this.input.requestModelByIdentifier(currentElement.modelId, currentElement.modelConfiguration);
			}

			this.inputPart.toggleChatInputOverlay(!isInput);
			if (currentContext.length > 0) {
				this.input.attachmentModel.addContext(...currentContext);
			}

			// rerenders
			this.inputPart.dnd.setDisabledOverlay(!isInput);
			this.input.renderAttachedContext();
			this.input.setValue(currentElement.messageText, false);

			// restore dynamic variables in the model so decorations and parsing work
			const dynamicVariableModel = this.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID);
			const editorModel = this.input.inputEditor.getModel();
			if (dynamicVariableModel && editorModel) {
				const modelTextLength = editorModel.getValueLength();
				for (const entry of currentContext) {
					if (entry.range) {
						if (entry.range.start >= entry.range.endExclusive) {
							continue;
						}

						if (entry.range.start < 0 || entry.range.endExclusive > modelTextLength) {
							continue;
						}

						const startPos = editorModel.getPositionAt(entry.range.start);
						const endPos = editorModel.getPositionAt(entry.range.endExclusive);
						dynamicVariableModel.addReference({
							id: entry.kind === 'sessionReference' ? ChatSessionReferenceVariableId : entry.id,
							range: new Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column),
							data: entry.value,
							fullName: entry.kind === 'sessionReference' ? entry.name : entry.fullName,
							icon: entry.icon,
							modelDescription: entry.modelDescription,
							_meta: entry._meta,
							isFile: entry.kind === 'file',
							isDirectory: entry.kind === 'directory',
						});
					}
				}

				// Attachments shown inline are mentioned in the request without a range of their own, so the
				// mentions restore their references, which tell attachments with the same name apart.
				if (this.input.inlineAttachments?.isEnabled && !isChatFollowup(currentElement.message)) {
					const restoredIds = new Set(currentContext.filter(entry => entry.range).map(entry => entry.id));
					for (const part of recoverAttachmentMentions(currentElement.message, currentElement.variables).parts) {
						if (part instanceof ChatRequestDynamicVariablePart && part.isAttachmentReference && !restoredIds.has(part.id) && part.range.endExclusive <= modelTextLength) {
							dynamicVariableModel.addReference({
								id: part.id,
								range: Range.fromPositions(editorModel.getPositionAt(part.range.start), editorModel.getPositionAt(part.range.endExclusive)),
								data: part.data,
								fullName: part.fullName,
								icon: part.icon,
								modelDescription: part.modelDescription,
								isFile: part.isFile,
								isDirectory: part.isDirectory,
								isAttachmentReference: true,
							});
						}
					}
				}
			}

			this._requestEditSnapshot = {
				input: this.getInput(),
				attachmentIds: this.input.attachmentModel.getAttachmentIDs(),
			};
			this._editingAutoScrollHold.value = this.listWidget.acquireAutoScrollHold();
			this.onDidChangeItems();
			this.input.inputEditor.focus();

			editingStore.add(this.inputPart.onDidClickOverlay(() => {
				if (this.viewModel?.editing && this.configurationService.getValue<string>('chat.editRequests') !== 'input') {
					void this.cancelEditing();
				}
			}));

			// listeners
			if (!isInput) {
				editingStore.add(this.inlineInputPart.inputEditor.onDidChangeModelContent(() => {
					this.listWidget.scrollToCurrentItem(currentElement);
				}));

				editingStore.add(this.inlineInputPart.inputEditor.onDidChangeCursorSelection((e) => {
					this.listWidget.scrollToCurrentItem(currentElement);
				}));
			}
		}

		type StartRequestEvent = { editRequestType: string };

		type StartRequestEventClassification = {
			owner: 'justschen';
			comment: 'Event used to gain insights into when edits are being pressed.';
			editRequestType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Current entry point for editing a request.' };
		};

		this.telemetryService.publicLog2<StartRequestEvent, StartRequestEventClassification>('chat.startEditingRequests', {
			editRequestType: this.configurationService.getValue<string>('chat.editRequests'),
		});
	}

	private createInlineInput(item: IChatListItemTemplate, store: DisposableStore, type: ChatContextKeys.EditingRequestType | undefined): void {
		this.inputContainer = dom.$('.chat-edit-input-container');
		item.requestTimestampContainer.before(this.inputContainer);
		this.createInput(this.inputContainer, undefined, store);
		if (this._respondent) {
			this.input.setModelSessionTypeOverride({ sessionType: this._respondent.respondent.modelSessionType }, this._respondent.resource);
		}
		this.input.setChatMode(this.inputPart.currentModeObs.get().id);
		this.input.setPermissionLevel(this.inputPart.currentModeInfo.permissionLevel ?? ChatPermissionLevel.Default);
		if (this._scheduledRequestEdit && this.inputPart.currentLanguageModel) {
			void this.input.requestModelByIdentifier(this.inputPart.currentLanguageModel, this.inputPart.getModelConfiguration(this.inputPart.currentLanguageModel));
		}
		this.input.setEditing(true, type);
		this._onDidChangeActiveInputEditor.fire();
	}

	private renderScheduledRequestInput(item: IChatListItemTemplate, request: IChatScheduledRequestViewModel): void {
		const state = request.editing!;
		const restoreFocus = item.scheduledRequestHadFocus;
		item.scheduledRequestHadFocus = false;
		if (this._scheduledRequestEdit?.state === state) {
			if (this.inputContainer.nextElementSibling !== item.requestTimestampContainer) {
				item.requestTimestampContainer.before(this.inputContainer);
			}
			if (restoreFocus) {
				item.scheduledRequestDisposables.add(dom.scheduleAtNextAnimationFrame(dom.getWindow(this.inputContainer), () => this.input.focus()));
			}
			return;
		}
		if (this.viewModel?.editing || this._readOnly) {
			return;
		}
		this._scheduledRequestEdit = { id: request.id, state };
		const store = this._editingDisposables.value = new DisposableStore();
		this.createInlineInput(item, store, undefined);
		const input = this.input;
		input.attachmentModel.addContext(...state.input?.attachments ?? []);
		input.setValue(state.text, false);
		if (state.input?.references) {
			this.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID)?.setInputState({ [ChatDynamicVariableModel.ID]: state.input.references });
		}
		this.inputPart.toggleChatInputOverlay(true);
		this.inputPart.dnd.setDisabledOverlay(true);
		this._editingAutoScrollHold.value = this.listWidget.acquireAutoScrollHold();
		store.add(Event.any(input.onDidChangeDraft, input.inputEditor.onDidChangeModelContent, input.attachmentModel.onDidChange)(() => {
			state.text = input.inputEditor.getValue();
			state.input = {
				inputText: state.text,
				attachments: [...input.attachmentModel.attachments],
				references: getDynamicVariablesForWidget(this),
			};
		}));
		store.add(this.inputPart.onDidClickOverlay(() => state.cancel()));
		store.add(autorun(reader => input.inputEditor.updateOptions({ readOnly: state.isSaving?.read(reader) ?? false })));
		store.add(dom.scheduleAtNextAnimationFrame(dom.getWindow(this.inputContainer), () => input.focus()));
	}

	private disposeInlineInput(): void {
		this.inputContainer.remove();
		this.inputContainer = dom.$('.empty-chat-state');
		this.inlinePasteTargetRegistration.clear();
		this.inlineInputPartDisposable.clear();
	}

	private finishScheduledRequestEditing(): void {
		this._scheduledRequestEdit = undefined;
		this._editingDisposables.clear();
		this._editingAutoScrollHold.clear();
		this.disposeInlineInput();
		this.inputPart.toggleChatInputOverlay(false);
		this.inputPart.dnd.setDisabledOverlay(false);
		this._onDidChangeActiveInputEditor.fire();
		this.inputPart.focus();
	}

	async cancelEditing(): Promise<void> {
		if (this._scheduledRequestEdit) {
			this._scheduledRequestEdit.state.cancel();
			return;
		}
		const editing = this.viewModel?.editing;
		if (!editing || this._requestEditCancellationPending) {
			return;
		}

		let confirmed = true;
		if (this._hasRequestEditChanges()) {
			this._requestEditCancellationPending = true;
			try {
				const result = await this.dialogService.confirm({
					type: 'warning',
					message: localize('chat.cancelEditing.confirm', "Discard Edits?"),
					detail: localize('chat.cancelEditing.confirmDetail', "Your changes to this request will be lost."),
					primaryButton: localize('chat.cancelEditing.discard', "Discard Edits"),
				});
				confirmed = result.confirmed;
			} finally {
				this._requestEditCancellationPending = false;
			}
		}

		if (this.viewModel?.editing !== editing) {
			return;
		}
		if (!confirmed) {
			this.input.focus();
			return;
		}

		this.finishedEditing();
	}

	private _hasRequestEditChanges(): boolean {
		const snapshot = this._requestEditSnapshot;
		if (!snapshot) {
			return false;
		}

		const attachmentIds = this.input.attachmentModel.getAttachmentIDs();
		return this.getInput() !== snapshot.input
			|| attachmentIds.size !== snapshot.attachmentIds.size
			|| [...attachmentIds].some(id => !snapshot.attachmentIds.has(id));
	}

	finishedEditing(completedEdit?: boolean): void {
		// reset states
		this._requestEditSnapshot = undefined;
		this._editingAutoScrollHold.clear();
		const editedRequest = this.listWidget.getTemplateDataForRequestId(this.viewModel?.editing?.id);
		if (this.recentlyRestoredCheckpoint) {
			this.recentlyRestoredCheckpoint = false;
		} else {
			this.viewModel?.model.setCheckpoint(undefined);
		}
		this.inputPart.dnd.setDisabledOverlay(false);
		if (editedRequest?.contextKeyService) {
			ChatContextKeys.currentlyEditing.bindTo(editedRequest.contextKeyService).set(false);
		}

		const isInput = this.configurationService.getValue<string>('chat.editRequests') === 'input';

		if (!isInput) {
			this.inputPart?.toggleChatInputOverlay(false);
			this.disposeInlineInput();
		}

		if (isInput) {
			this.inputPart.element.classList.remove('editing');
		}
		this.viewModel?.setEditing(undefined);
		this.inputPart?.setEditing(false, undefined);
		this._editingDisposables.clear();

		if (!isInput) {
			this._onDidChangeActiveInputEditor.fire();
		}

		this.onDidChangeItems();

		type CancelRequestEditEvent = {
			editRequestType: string;
			editCanceled: boolean;
		};

		type CancelRequestEventEditClassification = {
			owner: 'justschen';
			editRequestType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Current entry point for editing a request.' };
			editCanceled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Indicates whether the edit was canceled.' };
			comment: 'Event used to gain insights into when edits are being canceled.';
		};

		this.telemetryService.publicLog2<CancelRequestEditEvent, CancelRequestEventEditClassification>('chat.editRequestsFinished', {
			editRequestType: this.configurationService.getValue<string>('chat.editRequests'),
			editCanceled: !completedEdit
		});

		this.inputPart.focus();
	}

	private getWidgetViewKindTag(): string {
		if (!this.viewContext) {
			return 'editor';
		} else if (isIChatViewViewContext(this.viewContext)) {
			return 'view';
		} else {
			return 'quick';
		}
	}

	private createInput(container: HTMLElement, options?: { renderFollowups: boolean; renderStyle?: 'compact' | 'minimal'; renderInputToolbarBelowInput?: boolean }, store: DisposableStore = this._store): void {
		const scheduledEdit = this._scheduledRequestEdit;
		const commonConfig: IChatInputPartOptions = {
			renderFollowups: options?.renderFollowups ?? true,
			renderInputRequests: this.viewOptions.rendererOptions?.renderInputRequests,
			renderStyle: options?.renderStyle === 'minimal' ? 'compact' : options?.renderStyle,
			renderInputToolbarBelowInput: options?.renderInputToolbarBelowInput ?? false,
			renderSecondaryToolbar: this.viewOptions.renderSecondaryToolbar ?? true,
			renderStatusToolbar: this.viewOptions.renderStatusToolbar,
			menus: {
				executeToolbar: MenuId.ChatExecute,
				telemetrySource: 'chatWidget',
				...this.viewOptions.menus
			},
			editorOverflowWidgetsDomNode: this.editorOverflowWidgetsDomNode,
			enableImplicitContext: this.viewOptions.enableImplicitContext,
			renderWorkingSet: this.viewOptions.enableWorkingSet === 'explicit',
			supportsChangingModes: this.viewOptions.supportsChangingModes,
			dndContainer: this.viewOptions.dndContainer,
			dndChat: this.viewOptions.dndChat,
			inputEditorMinLines: this.viewOptions.inputEditorMinLines,
			inputEditorOptions: this.viewOptions.inputEditorOptions,
			inputEditorPadding: this.viewOptions.inputEditorPadding,
			isTransientChat: isTransientChat(this),
			widgetViewKindTag: this.getWidgetViewKindTag(),
			defaultMode: this.viewOptions.defaultMode,
			sessionTypePickerDelegate: this.viewOptions.sessionTypePickerDelegate,
			isSessionsWindow: this.viewOptions.isSessionsWindow,
			isSessionLoading: this.viewOptions.isSessionsWindow ? this._isLoading : undefined,
			sessionWorkingSet: this.viewOptions.sessionWorkingSet,
			inputPartHorizontalPadding: this.viewOptions.inputPartHorizontalPadding,
			hostModelSelection: this.viewOptions.hostModelSelection,
			deferredNotificationsEnabled: this.viewOptions.deferredNotificationsEnabled,
			ownsDraftVoiceSession: this.viewOptions.ownsDraftVoiceSession,
			hostSubmit: this.viewOptions.hostSubmit,
			sandboxToggleChecked: this.viewOptions.sandboxToggleChecked,
			inputPlaceholder: this.viewOptions.inputPlaceholder,
		};

		let input: ChatInputPart;
		if (scheduledEdit) {
			commonConfig.menus = { ...commonConfig.menus, executeToolbar: MenuId.ChatScheduledExecute };
			commonConfig.enableImplicitContext = false;
		}
		const isInlineEdit = !!this.viewModel?.editing || !!scheduledEdit;
		if (isInlineEdit) {
			const editedRequest = this.listWidget.getTemplateDataForRequestId(scheduledEdit?.id ?? this.viewModel?.editing?.id);
			const scopedInstantiationService = store.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, editedRequest?.contextKeyService])));
			input = this.inlineInputPartDisposable.value = scopedInstantiationService.createInstance(ChatInputPart,
				this.location,
				commonConfig,
				this.styles,
				true
			);
			this.inlinePasteTargetRegistration.value = this.chatPasteTargetService.registerTarget(input.inputUri, this.pasteTarget);
		} else {
			input = this.inputPartDisposable.value = this.instantiationService.createInstance(ChatInputPart,
				this.location,
				commonConfig,
				this.styles,
				false
			);
			this.mainPasteTargetRegistration.value = this.chatPasteTargetService.registerTarget(input.inputUri, this.pasteTarget);
			store.add(autorun(reader => {
				this.inputPart.height.read(reader);
				if (!this.listWidget) {
					// This is set up before the list/renderer are created
					return;
				}

				if (this.bodyDimension) {
					// Only re-layout the list/containers to match the new input
					// height. Do NOT re-call this.layout() here: the input part
					// has already laid itself out and re-entering inputPart.layout
					// creates a layout loop when the viewPane also reacts.
					this._layoutListForInputHeight();
				}

				this._onDidChangeContentHeight.fire();
			}));
		}

		input.render(container, '', this);
		if (!isInlineEdit) {
			this.listWidget?.setStickyProgressContainer(input.persistentContentContainerElement);
		}
		if (!isInlineEdit && this.viewOptions.inputPlaceholder) {
			input.inputEditor.updateOptions({ placeholder: this.viewOptions.inputPlaceholder });
		}
		// The migration notice and the tip belong to the empty state, which never applies while a request is edited.
		if (!isInlineEdit) {
			if (this.viewOptions.customizationMigrationNotice) {
				const noticeStore = new DisposableStore();
				this.customizationMigrationNotice.value = noticeStore;
				const emptyState = observableFromEvent(noticeStore, Event.any(this.onDidChangeEmptyState, this.onDidChangeViewModel), () => this.isEmpty());
				const noticeContext = derived<IChatCustomizationMigrationNoticeContext | undefined>(noticeStore, reader => {
					const viewModel = this._viewModelObs.read(reader);
					const sessionResource = viewModel?.sessionResource;
					if (!sessionResource) {
						return undefined;
					}
					const workspace = this.viewOptions.customizationMigrationNotice!.workspace.read(reader);
					return {
						sessionResource,
						workspace,
						projectRoot: workspace,
					};
				});
				noticeStore.add(this.instantiationService.createInstance(
					ChatCustomizationMigrationNotice,
					input.customizationMigrationNoticeContainerElement,
					noticeContext,
					emptyState,
					() => this.focusInput(),
					this.viewOptions.customizationMigrationNotice.onDidChangeAvailability,
					visible => input.setCustomizationMigrationNoticeVisible(visible),
					undefined,
				));
			} else {
				this.customizationMigrationNotice.clear();
			}
			if (this.viewOptions.renderGettingStartedTip !== false) {
				this._gettingStartedTip.value = this.instantiationService.createInstance(
					ChatInputTipPresenter,
					{
						container: input.gettingStartedTipContainerElement,
						isEligible: () => this.isGettingStartedTipEligible(),
						focusInput: () => this.focusInput(),
					},
					input.noticeHost,
				);
			}
		}
		// Keep read-only chats' composer hidden if the input part was rebuilt.
		this._applyInputVisibility();
		if (this.bodyDimension?.width) {
			input.layout(this.bodyDimension.width);
		}

		store.add(input.onDidLoadInputState(() => this.refreshParsedInput()));
		store.add(input.onDidChangeDraft(() => this._onDidChangeDraft.fire()));
		store.add(input.onDidFocus(() => this._onDidFocus.fire()));
		store.add(input.onDidAcceptFollowup(e => {
			if (!this.viewModel) {
				return;
			}

			let msg = '';
			if (e.followup.agentId && e.followup.agentId !== this.chatAgentService.getDefaultAgent(this.location, input.currentModeKind)?.id) {
				const agent = this.chatAgentService.getAgent(e.followup.agentId);
				if (!agent) {
					return;
				}

				this.lastSelectedAgent = agent;
				msg = `${chatAgentLeader}${agent.name} `;
				if (e.followup.subCommand) {
					msg += `${chatSubcommandLeader}${e.followup.subCommand} `;
				}
			} else if (!e.followup.agentId && e.followup.subCommand && this.chatSlashCommandService.hasCommand(e.followup.subCommand, getChatSessionType(this.viewModel.model.sessionResource))) {
				msg = `${chatSubcommandLeader}${e.followup.subCommand} `;
			}

			msg += e.followup.message;
			this.acceptInput(msg);

			if (!e.response) {
				// Followups can be shown by the welcome message, then there is no response associated.
				// At some point we probably want telemetry for these too.
				return;
			}

			this.chatService.notifyUserAction({
				sessionResource: this.viewModel.sessionResource,
				requestId: e.response.requestId,
				agentId: e.response.agent?.id,
				command: e.response.slashCommand?.name,
				result: e.response.result,
				action: {
					kind: 'followUp',
					followup: e.followup
				},
			});
		}));
		store.add(input.inputEditor.onDidChangeModelContent(() => {
			this.parsedChatRequest = undefined;
			this.updateChatInputContext();
		}));
		store.add(this.chatAgentService.onDidChangeAgents(() => {
			this.parsedChatRequest = undefined;
			// Tools agent loads -> welcome content changes
			this.renderWelcomeViewContentIfNeeded();
		}));
		store.add(input.onDidChangeCurrentChatMode(() => {
			this.renderWelcomeViewContentIfNeeded();
			this.refreshParsedInput();
			this.renderFollowups();
			this.renderChatSuggestNextWidget();
		}));
		// Also when the selected agent's file changes its `argument-hint` in place, or the sandbox toggles
		// (`bindSandboxPlaceholder` leaves a placeholder that names the suggestion key alone).
		store.add(autorun(reader => {
			input.currentModeObs.read(reader).argumentHint?.read(reader);
			input.sandboxToggleChecked.read(reader);
			this._applyInputPlaceholder();
		}));
		if (!isInlineEdit) {
			store.add(this._observeAgentEmptyChatMessage(input));
		}
		const foregroundSessionCountContextKeys = new Set([ChatContextKeys.foregroundSessionCount.key]);
		const hasByokModelsContextKeys = new Set([ChatEntitlementContextKeys.hasByokModels.key]);
		store.add(this.contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(foregroundSessionCountContextKeys) && this.isEmpty()) {
				this.renderGettingStartedTipIfNeeded();
			}
			if (e.affectsSome(hasByokModelsContextKeys)) {
				this.updateChatViewVisibility();
			}
		}));
		let previousModelIdentifier: string | undefined;
		store.add(autorun(reader => {
			const modelIdentifier = this.inputPart.selectedLanguageModel.read(reader)?.identifier;
			if (previousModelIdentifier === undefined) {
				previousModelIdentifier = modelIdentifier;
				return;
			}

			if (previousModelIdentifier === modelIdentifier) {
				return;
			}

			previousModelIdentifier = modelIdentifier;
			if (!this._gettingStartedTip.value?.current) {
				return;
			}

			// Re-selects the tip for the new model; promotion/rotation reaches the
			// rendered tip through `onDidNavigateTip`, so the result is unused here.
			this.chatTipService.getWelcomeTip(this.contextKeyService);
		}));

		store.add(autorun(r => {
			const toolSetIds = new Set<string>();
			const toolIds = new Set<string>();
			for (const [entry, enabled] of input.selectedToolsModel.entriesMap.read(r)) {
				if (enabled) {
					if (isToolSet(entry)) {
						toolSetIds.add(entry.id);
					} else {
						toolIds.add(entry.id);
					}
				}
			}
			const disabledTools = input.attachmentModel.attachments
				.filter(a => a.kind === 'tool' && !toolIds.has(a.id) || a.kind === 'toolset' && !toolSetIds.has(a.id))
				.map(a => a.id);

			input.attachmentModel.updateContext(disabledTools, Iterable.empty());
			this.refreshParsedInput();
		}));
	}

	private onDidStyleChange(): void {
		this.container.style.setProperty('--vscode-interactive-result-editor-background-color', this.editorOptions.configuration.resultEditor.backgroundColor?.toString() ?? '');
		this.container.style.setProperty('--vscode-interactive-session-foreground', asCssVariable(this.styles.listForeground));
		this.container.style.setProperty('--vscode-chat-list-background', asCssVariable(this.styles.listBackground));
	}

	/**
	 * Updates the widget's color styles after construction. Propagates the new
	 * list styles to the list widget, pushes the new color
	 * tokens into `editorOptions` so subscribers (code blocks, result/input editor
	 * backgrounds, container CSS variables) pick them up via `onDidChange`, and
	 * refreshes the CSS variables the chat container exposes for stylesheet rules.
	 */
	setStyles(styles: IChatWidgetStyles): void {
		const oldStyles = this.styles;
		this.styles = styles;

		// update list if needed
		const listColorsChanged =
			oldStyles.listBackground !== styles.listBackground ||
			oldStyles.listForeground !== styles.listForeground ||
			oldStyles.listShadow !== styles.listShadow;

		if (listColorsChanged) {
			this.listWidget?.setStyles({
				listForeground: styles.listForeground,
				listBackground: styles.listBackground,
				listShadow: styles.listShadow,
			});
		}

		// update editor colors if needed
		const editorColorsChanged =
			oldStyles.listForeground !== styles.listForeground ||
			oldStyles.inputEditorBackground !== styles.inputEditorBackground ||
			oldStyles.resultEditorBackground !== styles.resultEditorBackground;

		if (editorColorsChanged && this.container) {
			// Updating editorOptions fires onDidChange which triggers onDidStyleChange
			// and also propagates the new colors to subscribers like CodeBlockPart.
			this.editorOptions.setColors(styles.listForeground, styles.inputEditorBackground, styles.resultEditorBackground);
		} else if (listColorsChanged && this.container) {
			this.onDidStyleChange();
		}
	}

	setPersistentContentHeight(height: number | undefined): void {
		const persistentContentHeight = Math.max(0, height ?? 0);
		if (persistentContentHeight === this._persistentContentHeight) {
			return;
		}
		this._persistentContentHeight = persistentContentHeight;
		this._applyPersistentContentHeight();
	}

	private _applyPersistentContentHeight(): void {
		if (!this.container) {
			return;
		}
		const floatsPersistentContent = this._persistentContentHeight > 0;
		this.container.classList.toggle(chatFloatingPersistentContentClass, floatsPersistentContent);
		if (floatsPersistentContent) {
			this.container.style.setProperty(chatPersistentContentHeightVariable, `${this._persistentContentHeight}px`);
		} else {
			this.container.style.removeProperty(chatPersistentContentHeightVariable);
		}
		this._applyListPaddingBottom();
	}

	private _getListPaddingBottom(): number {
		return this._persistentContentHeight + this._chatPetListPadding;
	}

	private _applyListPaddingBottom(): void {
		this.listWidget?.setPaddingBottom(this._getListPaddingBottom());
	}

	/** Shows the session that its first request made of the one it shows, such as an untitled chat's committed session. */
	private setCommittedModel(model: IChatModel): void {
		this._settingCommittedModel = true;
		try {
			this.setModel(model);
		} finally {
			this._settingCommittedModel = false;
		}
	}

	setModel(model: IChatModel | undefined): void {
		if (!this.container || !this.inputPart) {
			// Widget hasn't finished rendering yet; skip rather than crash and
			// break the session view. Caller will re-invoke once rendered.
			this.logService.warn('ChatWidget#setModel called before render() completed');
			return;
		}

		const currentInputModel = this.viewModel?.model?.inputModel?.state?.get();
		if (!model) {
			this._pendingFirstRenderSessionResource = undefined;
			logChangesToStateModel(this.viewModel?.model?.inputModel, `ChatWidget.setModel to empty, old ${this.viewModel?.sessionResource.toString()}`, undefined, currentInputModel, this.logService);
			// Flush any unsent draft to the outgoing input model before we drop our
			// reference to it, so the host's `willDisposeModel` persistence sees it.
			this.inputPart.flushInputStateToModel();
			if (this.viewModel?.editing) {
				this.finishedEditing();
			}
			this.clearGettingStartedTip();
			this.viewModel = undefined;
			// No chat is bound, so nothing is revalidated: the outgoing chat keeps its own model.
			this._respondent = undefined;
			this.inputPart.setModelSessionTypeOverride(undefined, undefined, { revalidate: false });
			this._setResponseIdentity(undefined);
			this.updateWorkingProgressBorder();
			this.onDidChangeItems();
			this.requestInProgress.set(false);
			this.hasActiveRequest.set(false);
			this._hasPendingRequestsContextKey.set(false);
			this._chatSessionSupportsRenameContextKey.set(false);
			if (!this.viewOptions.isSessionsWindow) {
				this.policyReadOnly = false;
				this.archivedReadOnly = false;
				this.setReadOnly(false);
			}
			this.inputPart.refreshToolbars();
			return;
		}

		if (isEqual(model.sessionResource, this.viewModel?.sessionResource)) {
			return;
		}

		logChangesToStateModel(model.inputModel, `ChatWidget.setModel new ${model.sessionResource.toString()}, old ${this.viewModel?.sessionResource.toString()}`, model.inputModel.state.get(), currentInputModel, this.logService);
		// A respondent belongs to the chat it was set for: one set ahead for the incoming chat applies,
		// any other is dropped (the host sets one again for the next chat).
		const respondent = this._respondent && isEqual(this._respondent.resource, model.sessionResource) ? this._respondent.respondent : undefined;
		if (!respondent && this._respondent) {
			// The outgoing chat is still bound here: dropping its pool must not revalidate it against another.
			this._respondent = undefined;
			this.inputPart.setModelSessionTypeOverride(undefined, undefined, { revalidate: false });
		}
		this._setResponseIdentity(respondent);

		if (this.viewModel?.editing) {
			this.finishedEditing();
		}
		this.inputPart?.clearTodoListWidget(model.sessionResource, false);
		this.inputPart?.clearArtifactsWidget();
		this.chatSuggestNextWidget.hide();
		// A host-rendered tip must survive binding this widget's input model.
		if (this.viewOptions.renderGettingStartedTip !== false) {
			this.chatTipService.resetSession();
		}
		this.clearGettingStartedTip();

		// Set the input model on the inputPart before assigning this.viewModel. Assigning this.viewModel
		// fires onDidChangeViewModel, which ChatInputPart listens to and expects the input model to be initialized.
		// Pass input model reference to input part for state syncing
		this.inputPart.setInputModel(model.inputModel, model.getRequests().length === 0, model.sessionResource);

		this.viewModel = this.instantiationService.createInstance(ChatViewModel, model, undefined);
		this.bindSuggestedRequests(this.viewModel, model.sessionResource);
		const archived = this.observeSessionArchived(model);
		if (!this.viewOptions.isSessionsWindow) {
			this.viewModelDisposables.add(autorun(reader => this.updateReadOnlyState(model, archived.read(reader), reader)));
			this.viewModelDisposables.add(this.reportMigrationOffers(model, archived));
		}
		this.viewModelDisposables.add(this.autoMigratePolicySession(model, archived));

		CloudSandboxSessionTrace.get(model)?.record('widgetBound');
		this.chatOpenDiagnosticsService.mark(model.sessionResource, 'modelAttached');
		// Armed only once the list is bound, so a render triggered while the
		// outgoing model was torn down cannot consume it.
		this._pendingFirstRenderSessionResource = model.sessionResource;

		this._applyInputPlaceholder();

		this.viewModelDisposables.add(this.viewModel.onDidChange(() => this._viewModelChangesPending = true));
		this.viewModelDisposables.add(Event.runAndSubscribe(Event.accumulate(this.viewModel.onDidChange), (events => {
			this._viewModelChangesPending = false;
			if (!this.viewModel || this._store.isDisposed) {
				// See https://github.com/microsoft/vscode/issues/278969
				return;
			}

			this.requestInProgress.set(this.viewModel.model.requestInProgress.get());
			this.hasActiveRequest.set(this.viewModel.model.hasActiveRequest.get());
			this.updateWorkingProgressBorder();
			this.updateSessionStateIndicator(events?.some(e => e?.kind === 'addRequest') ?? false);

			// Update the editor's placeholder text when it changes in the view model
			if (events?.some(e => e?.kind === 'changePlaceholder')) {
				this._updateInputPlaceholder(this.viewModel.inputPlaceholder);
			}

			this.onDidChangeItems(undefined, events);
			if (events?.some(e => e?.kind === 'addRequest') && this.visible && !this.listWidget.isAutoScrollHeld) {
				this.listWidget.scrollToEnd();
			}
			this._revealedRequestAutoScrollHold.clear();
			this.revealPendingRequest();
		})));
		this.viewModelDisposables.add(this.viewModel.onDidDisposeModel(() => {
			// Ensure that view state is saved here, because we will load it again when a new model is assigned
			if (this.viewModel?.editing) {
				this.finishedEditing();
			}
			// Disposes the viewmodel and listeners
			this.viewModel = undefined;
			this.updateWorkingProgressBorder();
			this.onDidChangeItems();
			this._chatSessionSupportsRenameContextKey.set(false);
		}));
		this._sessionIsEmptyContextKey.set(model.getRequests().length === 0);
		this.viewModelDisposables.add(this.bindSessionCapabilities(model));
		this._sessionHasDebugDataContextKey.set(this.chatDebugService.getEvents(model.sessionResource).length > 0);
		let lastSteeringCount = 0;
		const updatePendingRequestKeys = (announceSteering: boolean) => {
			const pendingRequests = model.getPendingRequests();
			const pendingCount = pendingRequests.length;
			this._hasPendingRequestsContextKey.set(pendingCount > 0);
			const steeringCount = pendingRequests.filter(pending => pending.kind === ChatRequestQueueKind.Steering).length;
			if (announceSteering && steeringCount > 0 && lastSteeringCount === 0) {
				status(localize('chat.pendingRequests.steeringQueued', "Steering"));
			}
			lastSteeringCount = steeringCount;
		};
		updatePendingRequestKeys(false);
		this.viewModelDisposables.add(model.onDidChangePendingRequests(() => updatePendingRequestKeys(true)));

		this.refreshParsedInput();
		this.viewModelDisposables.add(model.onDidChange((e) => {
			if (e.kind === 'setAgent') {
				this._onDidChangeAgent.fire({ agent: e.agent, slashCommand: e.command });
				// Update capabilities context keys when agent changes
				this._updateAgentCapabilitiesContextKeys(e.agent);
			}
			if (e.kind === 'addRequest') {
				this._sessionIsEmptyContextKey.set(false);
				if (e.index === undefined) {
					this.inputPart?.clearTodoListWidget(this.viewModel?.sessionResource, false);
					this.chatSuggestNextWidget.hide();
				}
			}
			// Hide widget on request removal
			if (e.kind === 'removeRequest') {
				this.inputPart?.clearTodoListWidget(this.viewModel?.sessionResource, true);
				this.chatSuggestNextWidget.hide();
				this._sessionIsEmptyContextKey.set((this.viewModel?.model.getRequests().length ?? 0) === 0);
			}
			if (e.kind === 'completedRequest') {
				this.onDidCompleteRequest();
			}
		}));

		if (this.listWidget && this.visible) {
			this.onDidChangeItems();
			this.listWidget.scrollToEnd();
		}

		this.renderChatSuggestNextWidget();
		this.updateChatInputContext();
		this.input.renderChatTodoListWidget(this.viewModel.sessionResource);
		if (this.viewOptions.renderArtifactsWidget !== false) {
			this.input.renderArtifactsWidget(this.viewModel.sessionResource);
		}
		this.inputPart.refreshToolbars();
	}

	private bindSessionCapabilities(model: IChatModel): IDisposable {
		const sessionType = getChatSessionType(model.sessionResource);
		const store = new DisposableStore();
		store.add(Event.runAndSubscribe(this.chatSessionsService.onDidChangeAvailability, () => {
			// Saved history can bind before its live session contribution registers.
			if (sessionType !== localChatSessionType && !this._lockedAgent) {
				const contribution = this.chatSessionsService.getChatSessionContribution(sessionType);
				if (contribution) {
					this.lockToCodingAgent(contribution.name, contribution.displayName, sessionType, contribution.agentHostProviderId);
				}
			}
			const supportsFork = this.chatSessionsService.sessionSupportsFork(model.sessionResource);
			this._chatSessionSupportsForkContextKey.set(supportsFork);
			if (!this.viewOptions.supportsSideChat) {
				this._chatSessionSupportsSideChatContextKey.set(this.chatSessionsService.sessionSupportsSideChat(model.sessionResource));
			}
			const supportsRename = sessionType === localChatSessionType
				|| this.chatSessionsService.sessionSupportsRename(model.sessionResource);
			this._chatSessionSupportsRenameContextKey.set(supportsRename);
			this.listWidget?.updateRendererOptions({ supportsFork });
		}));
		const supportsSideChat = this.viewOptions.supportsSideChat;
		if (supportsSideChat) {
			store.add(autorun(reader => this._chatSessionSupportsSideChatContextKey.set(supportsSideChat.read(reader))));
		}
		return store;
	}

	setLoading(isLoading: boolean, resource?: URI, respondent?: IChatRespondent): void {
		this._isLoading.set(isLoading, undefined);
		// Preview the incoming chat's prompt without changing the agent lock or model pool before binding.
		if (!this.viewModel) {
			const sessionType = resource && getChatSessionType(resource);
			const contribution = sessionType && sessionType !== localChatSessionType ? this.chatSessionsService.getChatSessionContribution(sessionType) : undefined;
			const placeholder = getSessionInputPlaceholder(respondent, contribution);
			if (placeholder || this._appliedInputPlaceholder) {
				this._updateInputPlaceholder(placeholder, contribution?.agentHostProviderId);
				this._appliedInputPlaceholder = !!placeholder;
			}
		}
		this.renderGettingStartedTipIfNeeded();
	}

	getFocus(): ChatTreeItem | undefined {
		return this.listWidget.getFocus()[0] ?? undefined;
	}

	reveal(item: ChatTreeItem, relativeTop?: number): void {
		this.listWidget.reveal(item, relativeTop);
	}

	revealRequest(requestId: string): void {
		const viewModel = this._viewModel;
		if (!viewModel) {
			return;
		}
		const store = new DisposableStore();
		// Turns that arrive meanwhile do not scroll the transcript to its end.
		store.add(this.listWidget.acquireAutoScrollHold());
		store.add(disposableTimeout(() => this._requestReveal.clear(), REVEAL_REQUEST_TIMEOUT));
		this._requestReveal.value = { requestId, viewModel, readCursors: new Set(), loadingOlderHistory: false, dispose: () => store.dispose() };
		this.revealPendingRequest();
	}

	/** Called when the transcript may have gained the request to show: after a refresh, a page of older history, or becoming visible. */
	private revealPendingRequest(): void {
		const pending = this._requestReveal.value;
		if (!pending) {
			return;
		}
		if (pending.viewModel !== this._viewModel) {
			this._requestReveal.clear();
			return;
		}
		// A page of older history can arrive in steps: the steps after the one with the request would scroll past it.
		if (!this.visible || pending.loadingOlderHistory) {
			return;
		}
		const request = pending.viewModel.getItems().find(item => isRequestVM(item) && item.id === pending.requestId);
		if (!request) {
			void this.loadOlderHistoryToReveal(pending);
			return;
		}
		if (!this.listWidget.hasElement(request)) {
			// View-model changes are batched: the list does not have the row yet.
			this.listWidget.refresh();
		}
		// A batch of view-model changes that is pending scrolls to the end for a turn it adds: held until it has run.
		this._revealedRequestAutoScrollHold.value = this._viewModelChangesPending ? this.listWidget.acquireAutoScrollHold() : undefined;
		this._requestReveal.clear();
		this.listWidget.reveal(request, 0);
	}

	/** A chat with paged history has its latest turns only: reads the next older page, which may have the request. */
	private async loadOlderHistoryToReveal(pending: IPendingRequestReveal): Promise<void> {
		const model = pending.viewModel.model;
		const cursor = model.olderHistoryCursor?.get();
		if (pending.loadingOlderHistory || !model.loadOlderHistory || cursor === undefined || pending.readCursors.has(cursor) || model.olderHistoryUnavailable?.get()) {
			// The chat may still be restoring its turns: the reveal waits for them until it gives up.
			return;
		}
		if (pending.readCursors.size >= REVEAL_REQUEST_MAX_HISTORY_PAGES) {
			this._requestReveal.clear();
			return;
		}
		pending.readCursors.add(cursor);
		pending.loadingOlderHistory = true;
		try {
			await model.loadOlderHistory();
		} catch (error) {
			this.logService.warn('Failed to load older chat history', error);
		} finally {
			pending.loadingOlderHistory = false;
		}
		if (this._requestReveal.value === pending) {
			this.revealPendingRequest();
		}
	}

	/**
	 * The top offset of an item in transcript content space (same space as
	 * `scrollTop`/`scrollHeight`), or `undefined` if it is not in the list.
	 * Virtualization-safe for off-screen items (reads the layout height model).
	 */
	getElementTop(item: ChatTreeItem): number | undefined {
		return this.listWidget.getElementTop(item);
	}

	focus(item: ChatTreeItem): void {
		if (!this.listWidget.hasElement(item)) {
			return;
		}

		this.listWidget.focusItem(item);
	}

	setInputPlaceholder(placeholder: string): void {
		this.viewModel?.setInputPlaceholder(placeholder);
	}

	/**
	 * Presents the bound chat as answered by `respondent`, an agent other than the one its session
	 * type serves, or restores that agent's presentation. The input placeholder, response identity
	 * and selectable models follow the respondent; requests still go to the session type's agent.
	 */
	setRespondent(respondent: IChatRespondent | undefined, resource: URI | undefined = this.viewModel?.sessionResource): void {
		const next = respondent && resource ? { resource, respondent } : undefined;
		const previous = this._respondent;
		if (!next && previous && resource && !isEqual(previous.resource, resource)) {
			// Another chat having none says nothing about this one's; binding that chat drops it.
			return;
		}
		if (!!previous === !!next && isEqual(previous?.resource, next?.resource) && previous?.respondent.label === next?.respondent.label
			&& previous?.respondent.modelSessionType === next?.respondent.modelSessionType && previous?.respondent.icon.id === next?.respondent.icon.id) {
			return;
		}
		this._respondent = next;
		const bound = this.viewModel?.sessionResource;
		// Set ahead of binding (`resource` not yet bound), the pool applies from the chat's first model validation;
		// only a change for the bound chat revalidates it, so replacing the outgoing chat's pool never does.
		const forBound = !!bound && isEqual(next?.resource ?? previous?.resource, bound);
		this.inputPart.setModelSessionTypeOverride(next ? { sessionType: next.respondent.modelSessionType } : undefined, next?.resource ?? previous?.resource, { revalidate: forBound });
		if (!isEqual(next?.resource, bound) && !isEqual(previous?.resource, bound)) {
			return;
		}
		const boundRespondent = next && isEqual(next.resource, bound) ? next.respondent : undefined;
		this._setResponseIdentity(boundRespondent);
		if (previous && !boundRespondent) {
			this.viewModel?.resetInputPlaceholder();
		}
		this._applyInputPlaceholder();
		this.rerenderListIfConnected();
	}

	private _setResponseIdentity(respondent: IChatRespondent | undefined): void {
		// Only a change reaches the list, so chats that never have a respondent never touch its options.
		if (!respondent && !this._hasResponseIdentity) {
			return;
		}
		this._hasResponseIdentity = !!respondent;
		this.listWidget.updateRendererOptions({ responseIdentity: respondent ? { label: respondent.label, icon: respondent.icon } : undefined });
	}

	private _applyInputPlaceholder(): void {
		if (!this.viewModel) {
			return;
		}
		const pendingProgress = this.optimisticInputProgress.get();
		if (pendingProgress) {
			// Takes precedence over the host's placeholder: the composer was just cleared for this submission.
			this.inputEditor?.updateOptions({ placeholder: pendingProgress });
			this._appliedInputPlaceholder = true;
			return;
		}
		// The selected agent's own hint (`argument-hint`) is more specific; it is not the session's, so it stays out of the view model.
		const argumentHint = this.input.currentModeObs.get().argumentHint?.get();
		if (argumentHint) {
			this._updateInputPlaceholder(argumentHint);
			this._appliedInputPlaceholder = true;
			return;
		}
		// Routed through `_updateInputPlaceholder`, so a host-supplied placeholder still wins.
		const respondent = this._respondent && isEqual(this._respondent.resource, this.viewModel.sessionResource) ? this._respondent.respondent : undefined;
		const contribution = this._lockedAgent && this.chatSessionsService.getChatSessionContribution(this._lockedAgent.id);
		const placeholder = getSessionInputPlaceholder(respondent, contribution, this._lockedAgent);
		if (placeholder) {
			this.viewModel.setInputPlaceholder(placeholder);
			this._updateInputPlaceholder(placeholder);
			this._appliedInputPlaceholder = true;
		} else if (this.viewModel.inputPlaceholder) {
			this._updateInputPlaceholder(this.viewModel.inputPlaceholder);
			this._appliedInputPlaceholder = true;
		} else if (this._appliedInputPlaceholder) {
			// Clear only a placeholder this widget set, so a widget that never had one stays untouched.
			this._updateInputPlaceholder(undefined);
			this._appliedInputPlaceholder = false;
		}
	}

	/**
	 * Acknowledges a submission that settles later: its draft clears at once, and while this widget shows the chat it was
	 * submitted in, its progress shows until the returned disposable is disposed, or until this widget shows another chat,
	 * such as a fork.
	 */
	private _trackOptimisticInput(optimisticInput: IChatOptimisticInput): IDisposable {
		optimisticInput.acknowledge();
		// The input goes to another chat, such as a fork's, where nothing links it to what this chat's input took.
		this.suggestedRequests?.endTakes(optimisticInput.sessionResource);
		// A queued submission can start once this widget shows another chat.
		if (this._store.isDisposed || !isEqual(this.viewModel?.sessionResource, optimisticInput.sessionResource)) {
			return Disposable.None;
		}
		const store = new DisposableStore();
		this._pendingOptimisticInputs.set([...this._pendingOptimisticInputs.get(), optimisticInput], undefined);
		store.add(toDisposable(() => {
			const pending = this._pendingOptimisticInputs.get();
			const index = pending.indexOf(optimisticInput);
			this._pendingOptimisticInputs.set(pending.filter((_, i) => i !== index), undefined);
			if (!this._store.isDisposed) {
				this._applyInputPlaceholder();
			}
		}));
		store.add(Event.once(this.onDidChangeViewModel)(() => store.dispose()));
		this._applyInputPlaceholder();
		status(optimisticInput.progressLabel);
		return store;
	}

	resetInputPlaceholder(): void {
		this.viewModel?.resetInputPlaceholder();
	}

	/** Shows `placeholder` in the input, unless the host supplies its own. */
	private _updateInputPlaceholder(placeholder: string | undefined, agentHostProviderId = this.viewModel && this._lockedAgent?.agentHostProviderId): void {
		const base = this.viewOptions.inputPlaceholder ?? placeholder;
		const key = base && isCopilotAgentHostProvider(agentHostProviderId) && this.configurationService.getValue<boolean>(NextActionPredictionEnabledSettingId) === true
			&& this.configurationService.getValue<boolean>(NextActionPredictionSuggestOnRequestSettingId) !== false && this._sessionIsEmptyContextKey.get() === false ? this.keybindingService.lookupKeybinding(NextActionPredictionSuggestCommandId)?.getLabel() : undefined;
		const hinted = base && key ? localize('chat.input.placeholder.suggestHint', "{0} ({1} to suggest)", base, key) : base;
		this.inputEditor?.updateOptions({ placeholder: hinted && getSandboxPlaceholder(hinted, this.input.sandboxToggleChecked.get()) });
	}

	setInput(value = '', options?: { undoable: boolean }): void {
		const input = this.input;
		const model = options?.undoable ? input.inputEditor.getModel() : undefined;
		if (model?.getValueLength()) {
			const editor = input.inputEditor;
			const text = value.replace(/\r\n|\r|\n/g, model.getEOL());
			if (model.getValueLength() !== text.length || model.getValue() !== text) {
				model.pushStackElement();
				const variables = this.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID);
				const references = variables?.variables;
				let group: UndoRedoGroup | undefined;
				if (variables && references?.length) {
					// Clear references before replacing text so matching substrings never inherit the draft's metadata.
					group = new UndoRedoGroup();
					const target = new WeakRef(variables);
					const attachmentModel = new WeakRef(input.attachmentModel);
					const referencedIds = new Set(references.filter(ref => ref.isAttachmentReference).map(ref => ref.id));
					// Restore payloads without ranges: parsing each restored reference assigns its range and removes unreferenced ranges.
					const attachments = input.attachmentModel.attachments
						.filter(entry => entry.range && referencedIds.has(entry.id))
						.map(entry => ({ ...entry, range: undefined }));
					this.undoRedoService.pushElement({
						type: UndoRedoElementType.Resource,
						resource: model.uri,
						label: localize('chat.replaceInput', "Replace Chat Input"),
						code: 'chat.replaceInput',
						undo: () => {
							if (attachments.length) {
								attachmentModel.deref()?.addContext(...attachments);
							}
							target.deref()?.setInputState({ [ChatDynamicVariableModel.ID]: references });
						},
						redo: () => target.deref()?.setInputState({}),
					}, group);
					variables.setInputState({});
				}
				// The editor can be temporarily read-only during chat preparation.
				model.pushEditOperations(editor.getSelections(), [{ range: model.getFullModelRange(), text }],
					() => [Selection.fromPositions(model.getFullModelRange().getEndPosition())], group);
				model.pushStackElement();
			}
			editor.setPosition(model.getFullModelRange().getEndPosition());
		} else {
			input.setValue(value, false);
		}
		this.refreshParsedInput();
	}

	getInput(): string {
		return this.input.getPromptText();
	}

	getContrib<T extends IChatWidgetContrib>(id: string): T | undefined {
		return this.contribs.find(c => c.id === id) as T | undefined;
	}

	// Coding agent locking methods
	lockToCodingAgent(name: string, displayName: string, agentId: string, agentHostProviderId?: string): void {
		if (this._lockedAgent?.id === agentId && this._lockedAgent.name === name && this._lockedAgent.displayName === displayName && this._lockedAgent.agentHostProviderId === agentHostProviderId) {
			return;
		}

		this._lockedAgent = {
			id: agentId,
			name,
			prefix: `@${name} `,
			displayName,
			agentHostProviderId
		};
		this._lockedToCodingAgentContextKey.set(true);
		this._lockedCodingAgentIdContextKey.set(agentId);
		this._chatIsAgentHostSessionContextKey.set(!!agentHostProviderId);
		this._chatAgentHostProviderIdContextKey.set(agentHostProviderId ?? '');
		this._updateAgentHostWorkingDirectoryContextKeys(agentHostProviderId);
		this._updateFolderPickerDecision();
		this.renderWelcomeViewContentIfNeeded();
		// Update capabilities for the locked agent
		const agent = this.chatAgentService.getAgent(agentId);
		this._updateAgentCapabilitiesContextKeys(agent);
		const supportsCheckpoints = this._attachmentCapabilities.supportsCheckpoints ?? false;
		this._rendererEditable = supportsCheckpoints && !this._readOnly;
		this._listRowsStale = true;
		this.listWidget?.updateRendererOptions({ restorable: supportsCheckpoints, editable: this._rendererEditable, noFooter: false, progressMessageAtBottomOfResponse: true });
		this.rerenderListIfConnected();
	}

	unlockFromCodingAgent(): void {
		if (!this._lockedAgent) {
			return;
		}

		// Clear all state related to locking
		this._lockedAgent = undefined;
		this._lockedToCodingAgentContextKey.set(false);
		this._lockedCodingAgentIdContextKey.set('');
		this._chatIsAgentHostSessionContextKey.set(false);
		this._chatAgentHostProviderIdContextKey.set('');
		this._chatAgentHostHasImmutablePrimaryWorkingDirectoryContextKey.set(false);
		this._chatAgentHostFolderPickerVisibleContextKey.set(false);
		this._folderPickerDecisionSessionResource = undefined;
		this._chatSessionSupportsForkContextKey.set(false);
		this._chatSessionSupportsSideChatContextKey.set(false);
		this._chatSessionSupportsRenameContextKey.set(false);
		this._updateAgentCapabilitiesContextKeys(undefined);

		// Explicitly update the DOM to reflect unlocked state
		this.renderWelcomeViewContentIfNeeded();

		// Reset to default placeholder
		if (this.viewModel) {
			this.viewModel.resetInputPlaceholder();
		}
		this._updateInputPlaceholder(undefined);
		this._rendererEditable = !this._readOnly;
		this._listRowsStale = true;
		this.listWidget?.updateRendererOptions({ restorable: true, editable: this._rendererEditable, progressMessageAtBottomOfResponse: mode => mode !== ChatModeKind.Ask });
		this.rerenderListIfConnected();
	}

	get isReadOnly(): boolean {
		return this._readOnly || this.isTranscriptProgressActive;
	}

	get isLockedToCodingAgent(): boolean {
		return !!this._lockedAgent;
	}

	get lockedAgentId(): string | undefined {
		return this._lockedAgent?.id;
	}

	logInputHistory(): void {
		this.input.logInputHistory();
	}

	private getParticipantForLocalChat(query: string | undefined): IChatAgentData | undefined {
		const sessionResource = this.viewModel?.sessionResource;
		if (!sessionResource || this.location !== ChatAgentLocation.Chat || !isAgentHostTarget(getChatSessionType(sessionResource))) {
			return undefined;
		}
		const inputValue = query ?? this.getInput();
		if (!inputValue.trimStart().startsWith(chatAgentLeader) || IsSessionsWindowContext.getValue(this.contextKeyService) || this.viewOptions.isSessionsWindow) {
			return undefined;
		}
		const parsed = this.requestParser.parseChatRequest(sessionResource, inputValue, this.location, { selectedAgent: this._lastSelectedAgent });
		const participantPart = parsed.parts.find((part): part is ChatRequestAgentPart => part instanceof ChatRequestAgentPart);
		if (!participantPart || participantPart.agent.isCore || this.chatSessionsService.getChatSessionContribution(participantPart.agent.id)) {
			return undefined;
		}
		if (query === undefined && getDynamicVariablesForWidget(this).some(reference => Range.areIntersecting(reference.range, participantPart.editorRange))) {
			return undefined;
		}
		return participantPart.agent;
	}

	private async acceptParticipantInputInLocalChat(participant: IChatAgentData, query: string | undefined, options: IChatAcceptInputOptions = {}): Promise<IChatResponseModel | undefined> {
		if (this._participantRedirectInFlight) {
			this.logService.debug('ChatWidget: Participant redirect already in progress');
			return undefined;
		}
		if (this.policyRequiresAgentHost.get()) {
			throw new ErrorNoTelemetry(managedPolicyRequiresAgentHostMessage());
		}
		const source = this.viewModel;
		if (!source) {
			throw new CancellationError();
		}
		this._participantRedirectInFlight = true;
		try {
			if (!options.preserveInput) {
				await stopDictationForEditor(this.inputEditor);
			}
			if (this._store.isDisposed || this.viewModel !== source) {
				throw new CancellationError();
			}
			const inputValue = query ?? this.getInput();
			const attachedContext = options.preserveInput ? [] : (options.enableImplicitContext === false ? this.input.getAttachedContext() : this.input.getAttachedAndImplicitContext()).asArray();
			const references = !options.preserveInput && query === undefined ? getDynamicVariablesForWidget(this) : [];
			const mode = this.input.currentModeKind;
			const target = isIChatViewViewContext(this.viewContext) ? ChatViewPaneTarget : this.editorService.findEditors(source.sessionResource)[0]?.groupId ?? ACTIVE_GROUP;
			const localSession = this.chatService.startNewLocalSession(this.location, { debugOwner: 'ChatWidget#participant', sessionTypeSelectionReason: 'explicitOverride' });
			try {
				localSession.object.inputModel.setState({
					inputText: options.preserveInput ? '' : inputValue,
					attachments: attachedContext,
					contrib: { [ChatDynamicVariableModel.ID]: references },
				});
				const widget = await this.chatWidgetService.openSession(localSession.object.sessionResource, target, { pinned: true, preserveFocus: options.preserveFocus, explicitSessionType: localChatSessionType });
				if (!widget?.viewModel || !isEqual(widget.viewModel.sessionResource, localSession.object.sessionResource)) {
					throw new Error(localize('chat.participant.localSession.failed', "Could not start a Local chat for @{0}.", participant.name));
				}
				widget.lastSelectedAgent = participant;
				widget.input.setChatMode(participant.modes.includes(mode) ? mode : participant.modes[0]);
				status(localize('chat.participant.localSession', "Started a Local chat for @{0}.", participant.name));
				return await widget.acceptInput(options.preserveInput ? inputValue : undefined, { ...options, storeToHistory: options.storeToHistory ?? query === undefined, queue: undefined, cancelCurrentRequest: false });
			} finally {
				localSession.dispose();
			}
		} finally {
			this._participantRedirectInFlight = false;
		}
	}

	private _getAttachmentIds(): string[] {
		return this.input.getAttachedContext().asArray().map(attachment => attachment.id);
	}

	/** Captures the draft of a submitted slash command that declares `optimisticInput` and applies to this submission. */
	private _captureOptimisticInput(query: string | undefined, options: IChatAcceptInputOptions | undefined): IChatOptimisticInput | undefined {
		// Only a submission of the composer's own draft can own it.
		if (query || options?.preserveInput) {
			return undefined;
		}
		const sessionResource = this.viewModel?.sessionResource;
		const commandPart = sessionResource && this.parsedInput.parts.find((part): part is ChatRequestSlashCommandPart => part instanceof ChatRequestSlashCommandPart);
		const optimisticInput = commandPart?.slashCommand.optimisticInput;
		// Only a silent command reports its outcome here; see `IChatSlashCommandOptimisticInput`.
		if (!sessionResource || !commandPart || !optimisticInput || commandPart.slashCommand.silent !== true) {
			return undefined;
		}
		// The argument is read only when asked for, so a submission that never applies leaves the draft alone.
		const getInput = () => this.getInput();
		if (optimisticInput.appliesTo && !optimisticInput.appliesTo({ sessionResource, get argument() { return getInput().slice(commandPart.range.endExclusive); } })) {
			return undefined;
		}
		return captureOptimisticInput(this, this.chatService, this.chatWidgetService, optimisticInput.progressLabel);
	}

	private isInputSubmissionBlocked(): boolean {
		const modelInputBlocked = this.viewModel?.model.isInputBlocked.get() && !this.viewOptions.hostSubmit;
		return !!(this._readOnly || modelInputBlocked || this.isTranscriptProgressActive || this.input.hasPendingProgrammaticModelSelection || this.isSubmissionBlockedByManagedSettingsRefresh());
	}

	async acceptInput(query?: string, options?: IChatAcceptInputOptions): Promise<IChatResponseModel | undefined> {
		if (options?.suggestedRequestId && (this._scheduledRequestEdit || this.viewModel?.editing || this.viewOptions.hostSubmit)) {
			return undefined;
		}
		if (this._scheduledRequestEdit) {
			const editing = this._scheduledRequestEdit;
			if (await CopyPasteController.get(this.input.inputEditor)?.finishedPaste() === false || this._scheduledRequestEdit !== editing) {
				throw new CancellationError();
			}
			await editing.state.save();
			return undefined;
		}
		if (this.isInputSubmissionBlocked()) {
			return undefined;
		}
		if (!options?.preserveInput) {
			const input = this.input;
			const viewModel = this.viewModel;
			if (await CopyPasteController.get(input.inputEditor)?.finishedPaste() === false) {
				throw new CancellationError();
			}
			if (this._store.isDisposed || this.input !== input || this.viewModel !== viewModel) {
				throw new CancellationError();
			}
			if (this.isInputSubmissionBlocked()) {
				return undefined;
			}
		}
		const participant = !options?.suggestedRequestId && this.getParticipantForLocalChat(query);
		if (participant) {
			return this.acceptParticipantInputInLocalChat(participant, query, options);
		}
		// A slash command with `optimisticInput`, such as a `/fork <prompt>`, settles
		// elsewhere after this submission. Keep its captured draft until its silent
		// callback establishes whether it completed; other submissions retain their
		// existing eager-clear behavior.
		let optimisticInput: IChatOptimisticInput | undefined;
		const sessionResource = this.viewModel?.sessionResource;
		const modeInfo = this.input.currentModeInfo;
		const interaction = this.instantiationService.createInstance(ChatUserInteraction, {
			window: dom.getWindow(this.container),
			visible: this.visible,
			getSessionResource: () => sessionResource,
			context: {
				...(sessionResource ? getChatSessionTelemetryContext(sessionResource) : {}),
				location: this.location,
				permissionLevel: modeInfo.kind === ChatModeKind.Ask ? undefined : modeInfo.permissionLevel,
				chatMode: modeInfo.telemetryModeName ?? modeInfo.telemetryModeId,
			},
		});
		if (interaction.isActive) {
			this._store.add(interaction);
			interaction.addDisposable(interaction.onDidFinish(() => this._store.delete(interaction)));
			interaction.addDisposable(this.onDidHide(() => interaction.cancel('hidden')));
		}

		try {
			if (!options?.preserveInput) {
				// preserveInput submissions (e.g. /compact or programmatic maintenance
				// requests) leave the input draft untouched, so they must not stop an
				// unrelated dictation and flush its final transcript into that draft.
				await stopDictationForEditor(this.inputEditor);
			}
			// Dictation may flush its final transcript while stopping. Snapshot the
			// owned draft only after that update, immediately before submission.
			optimisticInput = this._captureOptimisticInput(query, options);

			if (this.viewModel) {
				markChat(this.viewModel.sessionResource, ChatPerfMark.RequestStart);
			}
			const response = await this._acceptInput(query ? { query } : undefined, options, (_response, kind) => {
				if (kind === 'queued') {
					interaction.cancel('queued');
				}
			}, optimisticInput);
			if (!response) {
				// Nothing is still running the command, so its outcome is settled.
				optimisticInput?.dispose();
				interaction.cancel('notDispatched');
				return undefined;
			}
			interaction.observeResponse(response, () => this);
			if (interaction.isActive) {
				interaction.addDisposable(this.onDidChangeViewModel(() => interaction.checkResponse()));
			}
			return response;
		} catch (error) {
			optimisticInput?.dispose();
			interaction.cancel(isCancellationError(error) ? 'cancelled' : 'error');
			throw error;
		}
	}

	async rerunLastRequest(): Promise<void> {
		if (this._readOnly || this.isTranscriptProgressActive || !this.viewModel || this.viewModel.model.isInputBlocked.get()) {
			return;
		}

		const sessionResource = this.viewModel.sessionResource;
		const lastRequest = this.chatService.getSession(sessionResource)?.getRequests().at(-1);
		if (!lastRequest) {
			return;
		}

		const options: IChatSendRequestOptions = {
			attempt: lastRequest.attempt + 1,
			location: this.location,
			...this.getSelectedModelRequestOptions(),
			modeInfo: this.input.currentModeInfo,
		};
		await this.chatService.resendRequest(lastRequest, options);
	}

	private _cancelGoalSummary(): void {
		this._goalSummaryTokenSource?.dispose(true);
		this._goalSummaryTokenSource = undefined;
	}

	private _maybeStartGoalSummary(prompt: string): void {
		const inputPart = this.inputPartDisposable.value;
		if (!inputPart) {
			return;
		}

		// The advanced autopilot goal banner is only supported in the local chat
		// harness. Agent-host backed sessions (Copilot CLI, Claude, Codex and the
		// local/remote agent hosts) must never render it.
		const sessionResource = this.viewModel?.model.sessionResource;
		const isLocalHarness = !!sessionResource && getChatSessionType(sessionResource) === localChatSessionType;
		const permissionLevel = inputPart.currentModeInfo?.permissionLevel;
		const goalModeOn = this.configurationService.getValue<boolean>(ChatConfiguration.AutopilotAdvancedEnabled) === true;
		if (!isLocalHarness || permissionLevel !== ChatPermissionLevel.Autopilot || !goalModeOn) {
			this._cancelGoalSummary();
			inputPart.clearGoalBanner();
			return;
		}

		// Reset per-request dismissal state and (re)bind the dismiss listener to the
		// current input part. A MutableDisposable disposes any prior binding, so this
		// stays correct even if the input part is recreated.
		this._goalBannerDismissedForCurrentRequest = false;
		this._goalBannerDismissListener.value = inputPart.onDidDismissGoalBanner(() => {
			this._goalBannerDismissedForCurrentRequest = true;
			this._cancelGoalSummary();
		});

		this._cancelGoalSummary();
		const cts = new CancellationTokenSource();
		this._goalSummaryTokenSource = cts;
		inputPart.showGoalBannerLoading();

		this.chatGoalSummaryService.summarize(prompt, cts.token).then(summary => {
			if (cts.token.isCancellationRequested || this._goalBannerDismissedForCurrentRequest) {
				return;
			}
			const current = this.inputPartDisposable.value;
			if (!current) {
				return;
			}
			if (summary) {
				current.setGoalBanner(summary);
			} else {
				current.clearGoalBanner();
			}
		}, () => {
			if (cts.token.isCancellationRequested) {
				return;
			}
			this.inputPartDisposable.value?.clearGoalBanner();
		});
	}

	/**
	 * @returns `false` when the prompt metadata requested an agent switch that the
	 * user cancelled, signalling that input submission should be aborted.
	 */
	private async _applyPromptFileIfSet(requestInput: IChatRequestInputOptions, sessionResource: URI): Promise<boolean> {
		// first check if the input has a prompt slash command
		const agentSlashPromptPart = this.parsedInput.parts.find((r): r is ChatRequestSlashPromptPart => r instanceof ChatRequestSlashPromptPart);
		if (!agentSlashPromptPart) {
			return true;
		}

		// Prompt slash commands are transformed out of the input before sendRequest.
		// Track them now so tip exclusions still update for commands like /init.
		this.chatTipService.recordSlashCommandUsage(agentSlashPromptPart.name);

		// need to resolve the slash command to get the prompt file
		const slashCommand = await this.customizationHarnessService.resolvePromptSlashCommand(agentSlashPromptPart.name, sessionResource, CancellationToken.None);
		if (!slashCommand) {
			return true;
		}

		const promptRunEvent: ChatPromptRunEvent = {
			storage: slashCommand.storage,
		};
		if (slashCommand.extension) {
			promptRunEvent.extensionId = slashCommand.extension.identifier.value;
			promptRunEvent.promptName = slashCommand.name;
		} else {
			promptRunEvent.promptNameHash = hash(slashCommand.name).toString(16);
		}
		this.telemetryService.publicLog2<ChatPromptRunEvent, ChatPromptRunClassification>('chat.promptRun', promptRunEvent);

		const parseResult = slashCommand.parsedPromptFile;
		if (!parseResult) {
			return true;
		}

		// add the prompt file to the context
		const refs = parseResult.body?.variableReferences.map(({ name, offset, fullLength }) => ({ name, range: new OffsetRange(offset, offset + fullLength) })) ?? [];
		const toolReferences = this.toolsService.toToolReferences(refs);
		requestInput.attachedContext.insertFirst(toPromptFileVariableEntry(parseResult.uri, PromptFileVariableKind.PromptFile, undefined, true, toolReferences));

		if (parseResult.header) {
			const applied = await this._applyPromptMetadata(parseResult.header, requestInput);
			if (!applied) {
				return false;
			}
		}

		return true;
	}

	private isSubmissionBlockedByManagedSettingsRefresh(): boolean {
		const blocked = this.input.isManagedSettingsRefreshBlocked;
		if (blocked) {
			this.logService.debug('ChatWidget: Submission blocked by managed settings refresh');
		}
		return blocked;
	}

	private async _acceptInput(query: { query: string } | undefined, options: IChatAcceptInputOptions = {}, onDidCreateResponse?: IChatSendRequestOptions['onDidCreateResponse'], optimisticInput?: IChatOptimisticInput): Promise<IChatResponseModel | undefined> {
		if (this.isTranscriptProgressActive || this.isSubmissionBlockedByManagedSettingsRefresh()) {
			return undefined;
		}
		if (!query && this.input.generating) {
			// if the user submits the input and generation finishes quickly, just submit it for them
			const generatingAutoSubmitWindow = 500;
			const start = Date.now();
			await this.input.generating;
			if (Date.now() - start > generatingAutoSubmitWindow) {
				return;
			}
		}

		while (!this._viewModel && !this._store.isDisposed) {
			await Event.toPromise(this.onDidChangeViewModel, this._store);
		}

		if (!this.viewModel || this.isSubmissionBlockedByManagedSettingsRefresh()) {
			return;
		}

		let savedBeforeSend = false;
		// Check if a custom submit handler wants to handle this submission
		if (this.viewOptions.submitHandler) {
			if (this._submitHandlerInFlight) {
				return;
			}
			this._submitHandlerInFlight = true;
			// The host's submit begins before the files save, which can take a while, such as with save participants
			const hostSubmit = this.viewOptions.hostSubmit?.beginSubmit?.();
			try {
				const inputValue = !query ? this.getInput() : query.query;
				await saveAllBeforeChatSend(this.configurationService, this.editorService);
				if (this.isSubmissionBlockedByManagedSettingsRefresh()) {
					return;
				}
				savedBeforeSend = true;
				const attachedContext = this.input.getAttachedContext().asArray();
				const handled = await this.viewOptions.submitHandler(inputValue, this.input.currentModeKind, attachedContext, options.isVoiceModeInput);
				if (handled) {
					return;
				}
			} finally {
				hostSubmit?.dispose();
				this._submitHandlerInFlight = false;
			}
		}

		const isUserQuery = !query;
		const inputValue = isUserQuery ? this.getInput() : query.query;
		// A command VS Code runs itself sends nothing to the agent, so it isn't the input's next submit and leaves its takes.
		const runsHere = isUserQuery && this.parsedInput.parts.some(part => part instanceof ChatRequestSlashCommandPart);
		let draft = options.suggestedRequestId ? this.suggestedRequests?.getSuggestedRequest(options.suggestedRequestId)
			: isUserQuery && !runsHere && !this.viewModel.editing && !options.preserveInput ? this.suggestedRequests?.editingSuggestedRequest(this.viewModel.sessionResource) : undefined;
		if (options.suggestedRequestId && (!draft || !isEqual(draft.session, this.viewModel.sessionResource) || draft.text !== inputValue)) {
			return;
		}
		if (this.isSubmissionBlockedByManagedSettingsRefresh()) {
			return;
		}
		// Immediate silent commands run before the ordinary request collection
		// below. Capture the source composer's context while it still belongs to
		// this input, so callbacks that create another session can retain it.
		const immediateCommandOptions: IChatSendRequestOptions = {
			attachedContext: options?.preserveInput
				? []
				: options?.enableImplicitContext === false ? this.input.getAttachedContext().asArray() : this.input.getAttachedAndImplicitContext().asArray(),
		};
		// While its chat is busy, such a command runs here, wherever it starts in the draft, until it settles. Its draft is acknowledged like a sent one.
		const onWillExecuteImmediately = optimisticInput && (() => {
			this.input.acceptInput(options.storeToHistory ?? isUserQuery, options.preserveFocus, true);
			return this._trackOptimisticInput(optimisticInput);
		});
		const isBusy = this.viewModel.model.hasActiveRequest.get();
		const immediateCommandResult = !options.suggestedRequestId && (isBusy || inputValue.startsWith(chatSubcommandLeader))
			? await this._tryExecuteImmediateSlashCommand(inputValue, isUserQuery ? this.parsedInput : undefined, immediateCommandOptions, onWillExecuteImmediately, !isBusy)
			: undefined;
		if (immediateCommandResult?.executed) {
			if (optimisticInput) {
				optimisticInput.complete();
			} else if (!immediateCommandResult.preserveInput) {
				this.setInput('');
			}
			return;
		}
		if (isUserQuery) {
			if (this._preSubmitInFlight) {
				// Submitted again while a handler holds the draft: that submission goes on once it answers
				return;
			}
			const sourceModel = this.viewModel.model;
			const sourceInput = this.input;
			const sourceAttachments = this._getAttachmentIds();
			let preSubmitResult: IChatSubmitRequestResult;
			this._preSubmitInFlight = true;
			try {
				preSubmitResult = await this.chatSubmitRequestHandlerService.tryHandle({
					sessionResource: this.viewModel.sessionResource,
					input: inputValue,
				});
			} finally {
				this._preSubmitInFlight = false;
			}
			// A handler that held the submission: where the widget closed, hid or moved to another chat meanwhile, or the
			// draft was edited, it is neither sent nor cleared, so the draft stays as it is with its own chat
			if (preSubmitResult.held && (this._store.isDisposed || !this.visible || this.input !== sourceInput || this.viewModel?.model !== sourceModel
				|| this.getInput() !== inputValue || !equals(this._getAttachmentIds(), sourceAttachments))) {
				return;
			}
			if (preSubmitResult.outcome === ChatSubmitRequestOutcome.Cancelled) {
				return;
			}
			if (preSubmitResult.outcome === ChatSubmitRequestOutcome.Handled) {
				this.setInput('');
				return;
			}
		}

		if (!savedBeforeSend) {
			await saveAllBeforeChatSend(this.configurationService, this.editorService);
		}
		if (this.isSubmissionBlockedByManagedSettingsRefresh()) {
			return;
		}

		if (!options.preserveInput) {
			// Would stop dictation the preserved draft may still be using.
			this._onDidAcceptInput.fire();
		}
		this.listWidget.setScrollLock(this.isLockedToCodingAgent || !!checkModeOption(this.input.currentModeKind, this.viewOptions.autoScroll));

		const requestInputs: IChatRequestInputOptions = {
			input: inputValue,
			// preserveInput means the input box holds an unrelated draft, so its
			// attachments belong to that draft and must not be sent with this query.
			attachedContext: options?.preserveInput
				? new ChatRequestVariableSet()
				: options?.enableImplicitContext === false ? this.input.getAttachedContext() : this.input.getAttachedAndImplicitContext(),
		};

		const attachedContext = this._getAttachedContextForConcurrentSlashCommand(options.preserveInput);
		if (!options.suggestedRequestId && await this._executeSlashCommandDuringRequest(requestInputs.input, { attachedContext }, isUserQuery, options.preserveFocus, optimisticInput)) {
			return;
		}
		const editingViewModel = this.viewModel;
		const isEditing = editingViewModel.editing;
		if (options.suggestedRequestId && (isEditing || this._scheduledRequestEdit)) {
			return;
		}
		const submittedFromEditing = shouldUnlockChatPetRequestRevision(isEditing !== undefined, isUserQuery);
		// Capture the inline pickers before `finishedEditing` tears them down.
		const isInlineEdit = isEditing && this.configurationService.getValue<string>('chat.editRequests') !== 'input';
		const editedModelRequestOptions = isInlineEdit ? this.getSelectedModelRequestOptions() : undefined;
		const editedModelId = editedModelRequestOptions?.userSelectedModelId;
		const modelToKeep = isUserQuery && !options.preserveInput && editedModelId && isEditing
			&& isEditing.pendingKind === undefined && editedModelId !== isEditing.modelId && this.input.hasUserSelectedModel
			? {
				id: editedModelId,
				configuration: editedModelRequestOptions?.userSelectedModelConfiguration,
				previousComposerModelId: this.inputPart.currentLanguageModel,
				composerModelSelectionRevision: this.inputPart.modelSelectionRevision,
			}
			: undefined;
		const editedModeKind = isInlineEdit ? this.input.currentModeKind : undefined;
		const editedModeInfo = isInlineEdit ? this.input.currentModeInfo : undefined;
		// Tools and instruction routing belong to the mode, so they come from the same editor at the
		// same moment.
		const editedModeRequestOptions = isInlineEdit ? this.getModeRequestOptions() : undefined;
		const editedInstructionRouting = isInlineEdit ? this._getInstructionRouting() : undefined;
		// Inline attachment pills keep their references in the input, which the request is parsed with. They are taken
		// before the input goes: the inline editor of an edited request is torn down, and the request that starts a new
		// session is parsed once the session exists, after the input was cleared.
		const editedReferences = isUserQuery && this.input.inlineAttachments?.isEnabled ? getDynamicVariablesForWidget(this, { forModel: true }) : undefined;
		let cancelledCurrentRequest = false;
		if (isEditing) {
			// Clear the carousel since the existing request is being replaced
			this.inputPart?.clearToolConfirmationCarousel();

			const editingPendingRequest = this.viewModel.editing!.pendingKind;
			if (editingPendingRequest !== undefined) {
				const editingRequestId = this.viewModel.editing!.id;
				this.chatService.removePendingRequest(this.viewModel.sessionResource, editingRequestId);
				if (!options.cancelCurrentRequest) {
					options.queue ??= editingPendingRequest;
				}
			} else {
				await this.chatService.cancelCurrentRequestForSession(this.viewModel.sessionResource, 'acceptInput-editing');
				cancelledCurrentRequest = true;
				options.queue = undefined;
			}

			// For agents that support checkpoints, preserve the checkpoint
			// through finishedEditing so blocked requests are removed below
			// and the agent host can dispatch a protocol truncation action.
			const preserveCheckpoint = this._lockedAgent && !!this._attachmentCapabilities.supportsCheckpoints;
			if (preserveCheckpoint) {
				this.recentlyRestoredCheckpoint = true;
			}
			this.finishedEditing(true);
			if (!preserveCheckpoint) {
				this.viewModel.model?.setCheckpoint(undefined);
			}
		}

		const model = this.viewModel.model;
		if (options.cancelCurrentRequest && model.hasActiveRequest.get() && !cancelledCurrentRequest) {
			await this.chatService.cancelCurrentRequestForSession(this.viewModel.sessionResource, 'acceptInput-stopAndSend');
			cancelledCurrentRequest = true;
			options.queue = undefined;
		}
		const requestInProgress = model.requestInProgress.get();
		// Cancel the request if the user chooses to take a different path.
		// This is a bit of a heuristic for the common case of tool confirmation+reroute.
		// But we don't do this if there are queued messages, because we would either
		// discard them or need a prompt (as in `confirmPendingRequestsBeforeSend`)
		// which could be a surprising behavior if the user finishes typing a steering
		// request just as confirmation is triggered.
		if (!options.cancelCurrentRequest && options.queue !== ChatRequestQueueKind.Queued && model.requestNeedsInput.get() && !model.getPendingRequests().length) {
			await this.chatService.cancelCurrentRequestForSession(this.viewModel.sessionResource, 'acceptInput-needsInput');
			options.queue ??= ChatRequestQueueKind.Queued;
		}
		if (requestInProgress && !options.cancelCurrentRequest) {
			options.queue ??= ChatRequestQueueKind.Queued;
		}
		if (!requestInProgress && !isEditing && !(await this.confirmPendingRequestsBeforeSend(model, options))) {
			return;
		}

		// process the prompt command
		// Skipped for preserveInput: parsedInput is the draft, and an agent switch can clear the session.
		if (!options.preserveInput) {
			const promptApplied = await this._applyPromptFileIfSet(requestInputs, this.viewModel.sessionResource);
			if (!promptApplied) {
				return;
			}
		}

		if (this.viewOptions.enableWorkingSet !== undefined && resolveEditedRequestSelection(editedModeKind, this.input.currentModeKind) === ChatModeKind.Edit) {
			const uniqueWorkingSetEntries = new ResourceSet(); // NOTE: this is used for bookkeeping so the UI can avoid rendering references in the UI that are already shown in the working set
			const editingSessionAttachedContext: ChatRequestVariableSet = requestInputs.attachedContext;

			// Collect file variables from previous requests before sending the request
			const previousRequests = this.viewModel.model.getRequests();
			for (const request of previousRequests) {
				for (const variable of request.variableData.variables) {
					if (URI.isUri(variable.value) && variable.kind === 'file') {
						const uri = variable.value;
						if (!uniqueWorkingSetEntries.has(uri)) {
							editingSessionAttachedContext.add(variable);
							uniqueWorkingSetEntries.add(variable.value);
						}
					}
				}
			}
			requestInputs.attachedContext = editingSessionAttachedContext;

			type ChatEditingWorkingSetClassification = {
				owner: 'joyceerhl';
				comment: 'Information about the working set size in a chat editing request';
				originalSize: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The number of files that the user tried to attach in their editing request.' };
				actualSize: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The number of files that were actually sent in their editing request.' };
			};
			type ChatEditingWorkingSetEvent = {
				originalSize: number;
				actualSize: number;
			};
			this.telemetryService.publicLog2<ChatEditingWorkingSetEvent, ChatEditingWorkingSetClassification>('chatEditing/workingSetSize', { originalSize: uniqueWorkingSetEntries.size, actualSize: uniqueWorkingSetEntries.size });
		}

		if (this.isSubmissionBlockedByManagedSettingsRefresh()) {
			return;
		}
		this.input.validateAgentMode();

		if (this.viewModel.model.checkpoint) {
			const requests = this.viewModel.model.getRequests();
			for (let i = requests.length - 1; i >= 0; i -= 1) {
				const request = requests[i];
				if (request.shouldBeBlocked.get() || request === this.viewModel.model.checkpoint) {
					this.chatService.removeRequest(this.viewModel.sessionResource, request.id);
				}
			}
			this.viewModel.model.setCheckpoint(undefined);
		}

		// Expand directory attachments: extract images as binary entries
		const resolvedImageVariables = await this._resolveDirectoryImageAttachments(requestInputs.attachedContext.asArray());
		if (this.isSubmissionBlockedByManagedSettingsRefresh()) {
			return;
		}
		const submittedWithImage = isUserQuery && hasChatPetImageAttachment([
			...requestInputs.attachedContext.asArray(),
			...resolvedImageVariables,
		]);
		const submittedSessionResource = this.viewModel.sessionResource;
		if (draft && !isEqual(draft.session, submittedSessionResource)) {
			return;
		}

		// For contributed session types, only collect automatic instructions when
		// the contribution explicitly opts in via autoAttachReferences.
		const contribution = this._lockedAgent ? this.chatSessionsService.getChatSessionContribution(this._lockedAgent.id) : undefined;
		const autoAttachEnabled = contribution ? contribution.autoAttachReferences === true : true;

		const modeKind = resolveEditedRequestSelection(editedModeKind, this.input.currentModeKind);
		const modeInfo = resolveEditedRequestSelection(editedModeInfo, this.input.currentModeInfo);
		const selectedModelRequestOptions = resolveEditedRequestSelection(editedModelRequestOptions, this.getSelectedModelRequestOptions());

		// The input's own send goes out without a steer it no longer holds, as when Next Action Prediction turned off meanwhile.
		if (draft && !options.suggestedRequestId && this.suggestedRequests?.editingSuggestedRequest(draft.session) !== draft) {
			draft = undefined;
		}
		// A suggested request goes out once, also when the user sends it again while it is on its way, and only while it is
		// still on offer or in the input: a discard, a withdrawal or another send of it in the meantime stops this one.
		if (draft && (this._sendingSuggestedRequests?.has(draft.id) || (this.suggestedRequests?.getSuggestedRequest(draft.id) !== draft && this.suggestedRequests?.editingSuggestedRequest(draft.session) !== draft))) {
			return;
		}
		if (draft) {
			(this._sendingSuggestedRequests ??= new Set()).add(draft.id);
		}
		const transcriptContext = this.transcriptContextValue;
		if (transcriptContext) {
			requestInputs.attachedContext.insertFirst(transcriptContext);
			this.setTranscriptContext(undefined);
		}
		let result: ChatSendResult;
		try {
			if (isUserQuery && !isEditing && !options.preserveInput) {
				this.viewOptions.validateInput?.(inputValue);
			}
			result = await this.chatService.sendRequest(this.viewModel.sessionResource, requestInputs.input, {
				...(draft ? { metadata: draft.requestMetadata } : {}),
				onDidCreateResponse,
				onDidExecuteSlashCommand: optimisticInput?.complete,
				...selectedModelRequestOptions,
				location: this.location,
				locationData: this._location.resolveData?.(),
				parserContext: { selectedAgent: this._lastSelectedAgent, mode: modeKind, attachmentCapabilities: this._lastSelectedAgent?.capabilities ?? this.attachmentCapabilities, references: editedReferences },
				attachedContext: requestInputs.attachedContext.asArray(),
				resolvedVariables: resolvedImageVariables,
				noCommandDetection: options?.noCommandDetection,
				isVoiceModeInput: options?.isVoiceModeInput,
				...resolveEditedRequestSelection(editedModeRequestOptions, this.getModeRequestOptions()),
				modeInfo,
				agentIdSilent: this._lockedAgent?.id,
				queue: options?.queue,
				fromInput: isUserQuery && !options.preserveInput && !runsHere,
				instructionContext: autoAttachEnabled ? {
					modeKind,
					...resolveEditedRequestSelection(editedInstructionRouting, this._getInstructionRouting()),
				} : undefined,
			});
		} catch (error) {
			if (transcriptContext) {
				this.setTranscriptContext(transcriptContext);
			}
			throw error;
		} finally {
			if (draft) {
				this._sendingSuggestedRequests?.delete(draft.id);
			}
		}

		if (ChatSendResult.isRejected(result)) {
			if (transcriptContext) {
				this.setTranscriptContext(transcriptContext);
			}
			if (result.newSessionResource) {
				const newModel = this.chatService.getSession(result.newSessionResource);
				if (newModel) {
					this.setCommittedModel(newModel);
				}
			}
			return;
		}
		if (draft) {
			this.suggestedRequests?.resolveSuggestedRequest(draft.id, options.queue === ChatRequestQueueKind.Steering ? 'steered' : options.queue === ChatRequestQueueKind.Queued ? 'queued' : 'sent');
		}

		if (modelToKeep && !this._store.isDisposed && this.viewModel === editingViewModel && !this.viewModel.editing
			&& this.inputPart.currentLanguageModel === modelToKeep.previousComposerModelId
			&& this.inputPart.modelSelectionRevision === modelToKeep.composerModelSelectionRevision) {
			if (!this.inputPart.switchModelByIdentifier(modelToKeep.id, false, true, modelToKeep.configuration)) {
				this.logService.debug('[ChatWidget] The model chosen for the revised request is no longer selectable in the composer');
			}
		}

		// visibility sync before firing events to hide the welcome view
		this.updateChatViewVisibility();
		this.input.acceptInput(options?.storeToHistory ?? isUserQuery, options?.preserveFocus, optimisticInput ? true : options?.preserveInput);

		if (!options.preserveInput) {
			// A maintenance command is not the user's goal.
			this._maybeStartGoalSummary(requestInputs.input);
		}

		const shouldUnlockQueueOrSteeringMessage = shouldUnlockChatPetQueueOrSteeringMessage(isUserQuery, options.queue);
		let optimisticInputProgress: IDisposable | undefined;
		let sent: ChatSendResultSent | undefined;
		try {
			sent = await acceptAndAwaitSentRequest(result, () => {
				if (!options.preserveInput) {
					this._onDidAcceptRequest.fire({ sessionResource: submittedSessionResource, result });
				}
				if (shouldUnlockQueueOrSteeringMessage) {
					this.chatPetService.unlockAchievement(ChatPetAchievementIds.QueueOrSteeringMessage);
				}
				// Acknowledge a sent submission at once: the draft clears now and comes back unless
				// the command completes. A queued one keeps its draft, as it may run where it reports
				// no outcome, such as in an agent host; while its chat is busy, it runs above instead.
				if (optimisticInput && ChatSendResult.isSent(result)) {
					optimisticInputProgress = this._trackOptimisticInput(optimisticInput);
				}
				options.onRequestAccepted?.();
			});
		} finally {
			if (!sent) {
				// A command that never ran, such as a discarded queued one: the caller releases its draft.
				optimisticInputProgress?.dispose();
			}
		}
		if (!sent) {
			return;
		}
		if (optimisticInput) {
			// The silent command settles after this method returns.
			sent.data.responseCompletePromise.finally(() => {
				optimisticInput.dispose();
				optimisticInputProgress?.dispose();
			});
		}
		if (isUserQuery) {
			this.chatPetService.unlockAchievement(ChatPetAchievementIds.FirstChatMessage);
		}
		if (submittedFromEditing) {
			this.chatPetService.unlockAchievement(ChatPetAchievementIds.RequestRevision);
		}
		if (submittedWithImage) {
			this.chatPetService.unlockAchievement(ChatPetAchievementIds.ImageRequest);
		}
		if (!options.preserveInput) {
			// Not a user submission; listeners would consume draft state. Also skips editor pinning.
			this._onDidSubmitAgent.fire({ agent: sent.data.agent, slashCommand: sent.data.slashCommand });
		}
		this.handleDelegationExitIfNeeded(this._lockedAgent, sent.data.agent);

		// If the session was replaced (untitled -> real contributed session), swap the widget's model
		if (sent.newSessionResource) {
			const newModel = this.chatService.getSession(sent.newSessionResource);
			if (newModel) {
				this.setCommittedModel(newModel);
			}
		}

		sent.data.responseCreatedPromise.then(() => {
			// Only start accessibility progress once a real request/response model exists.
			this.chatAccessibilityService.acceptRequest(submittedSessionResource);
			sent.data.responseCompletePromise.then(() => {
				const responses = this.viewModel?.getItems().filter(isResponseVM);
				const lastResponse = responses?.[responses.length - 1];
				this.chatAccessibilityService.acceptResponse(lastResponse, submittedSessionResource, options?.isVoiceInput);
				if (!options.preserveInput && lastResponse?.result?.nextQuestion) {
					const { prompt, participant, command } = lastResponse.result.nextQuestion;
					const question = formatChatQuestion(this.chatAgentService, this.location, prompt, participant, command);
					if (question) {
						this.input.setValue(question, false);
					}
				}
			});
		});

		return sent.data.responseCreatedPromise;
	}

	private _getAttachedContextForConcurrentSlashCommand(preserveInput: boolean | undefined): IChatRequestVariableEntry[] {
		return preserveInput ? [] : this.input.getAttachedContext().asArray();
	}

	private async _executeSlashCommandDuringRequest(input: string, requestOptions: IChatSendRequestOptions, storeToHistory: boolean, preserveFocus: boolean | undefined, optimisticInput?: IChatOptimisticInput): Promise<boolean> {
		const viewModel = this.viewModel;
		if (!viewModel?.model.hasActiveRequest.get()) {
			return false;
		}
		const parsedRequest = this.requestParser.parseChatRequest(
			viewModel.sessionResource,
			input,
			this.location,
			{
				selectedAgent: this._lastSelectedAgent,
				mode: this.input.currentModeKind,
				attachmentCapabilities: this.attachmentCapabilities,
				forcedAgent: this._lockedAgent?.id ? this.chatAgentService.getAgent(this._lockedAgent.id) : undefined,
			},
		);
		const commandPart = parsedRequest.parts.find((part): part is ChatRequestSlashCommandPart => part instanceof ChatRequestSlashCommandPart);
		if (!commandPart?.slashCommand.executeDuringRequest || commandPart.slashCommand.silent !== true) {
			return false;
		}

		const history: IChatMessage[] = [];
		for (const request of viewModel.model.getRequests()) {
			if (!request.response) {
				continue;
			}
			history.push({ role: ChatMessageRole.User, content: [{ type: 'text', value: request.message.text }] });
			history.push({ role: ChatMessageRole.Assistant, content: [{ type: 'text', value: request.response.response.toString() }] });
		}

		// An owned draft is acknowledged like a sent one, and returns if the command throws.
		this.input.acceptInput(storeToHistory, preserveFocus, optimisticInput ? true : undefined);
		const progress = optimisticInput && this._trackOptimisticInput(optimisticInput);
		const prompt = parsedRequest.text.slice(commandPart.range.endExclusive).trimStart();
		try {
			await this.chatSlashCommandService.executeCommand(
				commandPart.slashCommand.command,
				prompt,
				Progress.None,
				history,
				this.location,
				viewModel.sessionResource,
				CancellationToken.None,
				requestOptions,
				{ input },
			);
			optimisticInput?.complete();
			this.chatTipService.recordSlashCommandUsage(commandPart.slashCommand.command);
		} finally {
			progress?.dispose();
			clearChatMarks(viewModel.sessionResource);
		}
		return true;
	}

	// Resolve images from directory attachments to send as additional variables.
	private async _resolveDirectoryImageAttachments(attachments: IChatRequestVariableEntry[]): Promise<IChatRequestVariableEntry[]> {
		const imagePromises: Promise<IChatRequestVariableEntry[]>[] = [];

		for (const attachment of attachments) {
			if (attachment.kind === 'directory' && URI.isUri(attachment.value)) {
				imagePromises.push(
					this.chatAttachmentResolveService.resolveDirectoryImages(attachment.value)
				);
			}
		}

		if (imagePromises.length === 0) {
			return [];
		}

		const resolved = await Promise.all(imagePromises);
		return resolved.flat();
	}

	/**
	 * @param onWillExecuteOptimisticInput Given for a submission with optimistic input, which runs here wherever its
	 * command starts in the draft: queued instead, it could run where it reports no outcome, such as in an agent host.
	 * @param onlyBypassingRequest Whether to run only a command that bypasses the request, as while the chat is idle.
	 */
	private async _tryExecuteImmediateSlashCommand(input: string, parsedInput: IParsedChatRequest | undefined, requestOptions: IChatSendRequestOptions, onWillExecuteOptimisticInput?: () => IDisposable, onlyBypassingRequest?: boolean): Promise<{ readonly executed: boolean; readonly preserveInput: boolean }> {
		const viewModel = this.viewModel;
		if (!viewModel) {
			return { executed: false, preserveInput: false };
		}
		const parsedRequest = parsedInput ?? this.requestParser.parseChatRequestWithReferences(getDynamicVariablesForWidget(this), getSelectedToolAndToolSetsForWidget(this), input, this.location, {
			selectedAgent: this._lastSelectedAgent,
			mode: this.input.currentModeKind,
			attachmentCapabilities: this.attachmentCapabilities,
			forcedAgent: this._lockedAgent?.id ? this.chatAgentService.getAgent(this._lockedAgent.id) : undefined,
			sessionType: getChatSessionType(viewModel.model.sessionResource)
		});
		const commandPart = getImmediateSilentSlashCommandPart(parsedRequest, { anywhere: !!onWillExecuteOptimisticInput });
		if (!commandPart || onlyBypassingRequest && !commandPart.slashCommand.bypassesRequest) {
			return { executed: false, preserveInput: false };
		}

		const history: IChatMessage[] = [];
		for (const request of viewModel.model.getRequests()) {
			if (!request.response) {
				continue;
			}
			history.push({ role: ChatMessageRole.User, content: [{ type: 'text', value: request.message.text }] });
			history.push({ role: ChatMessageRole.Assistant, content: [{ type: 'text', value: request.response.response.toString() }] });
		}

		const command = commandPart.slashCommand.command;
		const execution = onWillExecuteOptimisticInput?.();
		let result: IChatSlashCommandResult | void;
		try {
			result = await this.chatSlashCommandService.executeCommand(
				command,
				input.slice(commandPart.range.endExclusive).trimStart(),
				new Progress(() => { }),
				history,
				this.location,
				viewModel.sessionResource,
				CancellationToken.None,
				requestOptions,
				{ input: parsedRequest.text },
			);
		} finally {
			execution?.dispose();
		}
		this.chatTipService.recordSlashCommandUsage(command);
		return { executed: true, preserveInput: result?.preserveInput === true };
	}

	private async confirmPendingRequestsBeforeSend(model: IChatModel, options: IChatAcceptInputOptions): Promise<boolean> {
		if (options.queue) {
			return true;
		}

		const hasPendingRequests = model.getPendingRequests().length > 0;
		if (!hasPendingRequests) {
			return true;
		}

		const promptResult = await this.dialogService.prompt({
			type: 'question',
			message: localize('chat.pendingRequests.prompt.message', "You already have pending requests."),
			detail: localize('chat.pendingRequests.prompt.detail', "Do you want to keep them in the queue or remove them before sending this message?"),
			buttons: [
				{
					label: localize('chat.pendingRequests.prompt.keep', "Keep Pending Requests"),
					run: () => 'keep'
				},
				{
					label: localize('chat.pendingRequests.prompt.remove', "Remove Pending Requests"),
					run: () => 'remove'
				}
			],
			cancelButton: true
		});

		if (!promptResult.result) {
			return false;
		}

		if (promptResult.result === 'remove') {
			for (const pendingRequest of [...model.getPendingRequests()]) {
				this.chatService.removePendingRequest(model.sessionResource, pendingRequest.request.id);
			}
		}

		return true;
	}

	// Keep the selected model and its editor-scoped configuration together so
	// resend/confirmation flows preserve custom per-model settings.
	getSelectedModelRequestOptions(): Pick<IChatSendRequestOptions, 'userSelectedModelId' | 'userSelectedModelConfiguration'> {
		const modelId = this.input.currentLanguageModel;
		const model = this.viewModel?.model;
		const intendedModel = model?.inputModel.intendedModel;
		// An inline request edit owns its selection independently of the main composer's intent.
		const isInlineEdit = this.viewModel?.editing && this.configurationService.getValue<string>('chat.editRequests') !== 'input';
		if (!isInlineEdit && this._lockedAgent?.agentHostProviderId && model?.getRequests().length && intendedModel && intendedModel.modelId !== modelId) {
			// The picker shows a stand-in for the model this conversation runs on. The stand-in is not sent, so the agent
			// host keeps the model its session is on. A model router is picked anew for each turn and is not that model:
			// a turn that left it out would skip the router and run on the last route's model. So the turn names the router.
			if (intendedModel.model && isModelRouter(intendedModel.model)) {
				return { userSelectedModelId: intendedModel.modelId, userSelectedModelConfiguration: this.input.getModelConfiguration(intendedModel.modelId) };
			}
			return { userSelectedModelId: undefined, userSelectedModelConfiguration: undefined };
		}
		return {
			userSelectedModelId: modelId,
			userSelectedModelConfiguration: modelId ? this.input.getModelConfiguration(modelId) : undefined,
		};
	}

	/** The tool and subagent routing of whichever input this is called on, for its current mode. */
	private _getInstructionRouting(): Pick<NonNullable<IChatSendRequestOptions['instructionContext']>, 'enabledTools' | 'enabledSubAgents'> {
		const isAgent = this.input.currentModeKind === ChatModeKind.Agent;
		return {
			enabledTools: isAgent ? this.input.selectedToolsModel.userSelectedTools.get() : undefined,
			enabledSubAgents: isAgent ? this.input.currentModeObs.get().agents?.get() : undefined,
		};
	}

	getModeRequestOptions(): Partial<IChatSendRequestOptions> {
		if (!this.inputPartDisposable.value) {
			return {};
		}

		const sessionResource = this.viewModel?.sessionResource;
		const capturedModeId = this.input.currentModeObs.get().id;
		const widgetReference = this._requestToolsWidget;
		const userSelectedTools = this.input.selectedToolsModel.userSelectedTools;
		const toolsKey = {};
		this._requestToolsSources.set(toolsKey, userSelectedTools);

		let lastToolsSnapshot = userSelectedTools.get();

		// When the widget has loaded a new session, return a snapshot of the tools for this session.
		// Only sync with the tools model when this session is shown with the same mode.
		const scopedTools = derived(reader => {
			const widget = widgetReference.read(reader);
			if (!widget) {
				return lastToolsSnapshot;
			}
			const activeSession = widget._viewModelObs.read(reader)?.sessionResource;
			const currentModeId = widget.input.currentModeObs.read(reader).id;
			if (isEqual(activeSession, sessionResource) && currentModeId === capturedModeId) {
				const tools = widget._requestToolsSources.get(toolsKey)?.read(reader);
				if (tools) {
					lastToolsSnapshot = tools;
				}
			}
			return lastToolsSnapshot;
		});

		return {
			modeInfo: this.input.currentModeInfo,
			userSelectedTools: scopedTools,
		};
	}

	getCodeBlockInfosForResponse(response: IChatResponseViewModel): IChatCodeBlockInfo[] {
		return this.listWidget.getCodeBlockInfosForResponse(response);
	}

	getCodeBlockInfoForEditor(uri: URI): IChatCodeBlockInfo | undefined {
		return this.listWidget.getCodeBlockInfoForEditor(uri);
	}

	getFileTreeInfosForResponse(response: IChatResponseViewModel): IChatFileTreeInfo[] {
		return this.listWidget.getFileTreeInfosForResponse(response);
	}

	getLastFocusedFileTreeForResponse(response: IChatResponseViewModel): IChatFileTreeInfo | undefined {
		return this.listWidget.getLastFocusedFileTreeForResponse(response);
	}

	getElementFromNode(node: HTMLElement): ChatTreeItem | undefined {
		return this.listWidget.getElementFromNode(node);
	}

	getFindController(): IChatFindController | undefined {
		return this._findController;
	}

	/** @internal Used by {@link ChatFindWidget} to locate a row's rendered template. Not part of `IChatWidget`. */
	getTemplateDataForRequestId(requestId: string | undefined): IChatListItemTemplate | undefined {
		return this.listWidget.getTemplateDataForRequestId(requestId);
	}

	/** @internal Used by {@link ChatFindWidget} to know when a row remounts. Not part of `IChatWidget`. */
	get onDidRerenderRow(): Event<IChatListItemTemplate> {
		return this.listWidget.onDidRerender;
	}

	focusResponseItem(lastFocused?: boolean): void {
		this.listWidget.focusLastItem(lastFocused);
	}

	setInputPartMaxHeightOverride(maxHeight: number | undefined): void {
		this.inputPartMaxHeightOverride = maxHeight;
	}

	/**
	 * Overrides the maximum content width from `chat.maxContentWidth`. Pass `undefined` to follow the setting again.
	 */
	setMaximumWidth(maximumWidth: number | undefined): void {
		this.maximumWidthOverride = maximumWidth;
		this.updateMaximumWidthStyle();
	}

	private get maximumWidth(): number {
		return this.maximumWidthOverride ?? this.chatLayoutService.maxContentWidth.get();
	}

	private relayoutForMaximumWidth(): void {
		// Inline chat is not width capped.
		if (this.viewOptions.renderStyle === 'minimal') {
			return;
		}
		this.updateMaximumWidthStyle();
		if (this._dynamicMessageLayoutData?.enabled) {
			// A content-sized widget measures its width from its container, which the stylesheet caps, and fits its height to its content.
			if (this.bodyDimension) {
				this.doLayout(this.bodyDimension.height, this.container.offsetWidth);
				this.layoutDynamicChatTreeItemMode();
			}
		} else if (this.requestedLayoutDimension) {
			this.layout(this.requestedLayoutDimension.height, this.requestedLayoutDimension.width);
		}
	}

	private updateMaximumWidthStyle(): void {
		// Inline chat is not width capped, so it keeps the stylesheet default.
		if (this.container && this.viewOptions.renderStyle !== 'minimal') {
			this.container.style.setProperty('--chat-max-content-width', toCssMaxContentWidth(this.maximumWidth));
		}
	}

	layout(height: number, width: number): void {
		this.requestedLayoutDimension = new dom.Dimension(width, height);
		this.doLayout(height, width);
	}

	/**
	 * Lays out the widget without recording the size as the host's, for relayouts with the already capped {@link bodyDimension}.
	 */
	private doLayout(height: number, width: number): void {
		width = Math.min(width, this.viewOptions.renderStyle === 'minimal' ? width : this.maximumWidth); // no min width of inline chat

		this.bodyDimension = new dom.Dimension(width, height);
		this.editorOverflowWidgetsHost?.update();
		this.windowBlurListener?.update();
		this._findController?.layout(width);

		if (this.viewModel?.editing || this._scheduledRequestEdit) {
			this.inlineInputPart?.layout(width);
		}

		const chatSuggestNextWidgetHeight = this.chatSuggestNextWidget.height;
		const inputMaxHeight = this._dynamicMessageLayoutData || this.location !== ChatAgentLocation.Chat
			? undefined
			: this.inputPartMaxHeightOverride !== undefined
				? Math.max(0, this.inputPartMaxHeightOverride - chatSuggestNextWidgetHeight - MIN_LIST_HEIGHT)
				: Math.max(0, height - chatSuggestNextWidgetHeight - MIN_LIST_HEIGHT);
		this.inputPart.setMaxHeight(inputMaxHeight);
		this.inputPart.layout(width);

		this._layoutListForInputHeight();
		this._onDidLayout.fire({ width, height });
	}

	/**
	 * Updates the widget's available space after the intrinsic input height changed.
	 * The input has already laid itself out, so this only resizes the list-side
	 * surfaces and must not call {@link ChatInputPart.layout}.
	 */
	layoutForInputHeight(height: number, width: number): void {
		this.requestedLayoutDimension = new dom.Dimension(width, height);
		width = Math.min(width, this.viewOptions.renderStyle === 'minimal' ? width : this.maximumWidth);
		this.bodyDimension = new dom.Dimension(width, height);
		this._layoutListForInputHeight();
	}

	/**
	 * Re-layout just the list, welcome container, and list container to match
	 * the current input-part height. Called both from {@link layout} and from
	 * the inputPart.height autorun so we never re-enter inputPart.layout when
	 * only the input height changed.
	 */
	private _layoutListForInputHeight(): void {
		if (!this.bodyDimension) {
			return;
		}

		const { height, width } = this.bodyDimension;
		const chatSuggestNextWidgetHeight = this.chatSuggestNextWidget.height;

		const inputHeight = this._inputVisible ? this.inputPart.height.get() : this.inputPart.element.offsetHeight;
		const readOnlyBannerHeight = this.readOnlyBanner?.visible ? CHAT_READ_ONLY_BANNER_HEIGHT : 0;
		const lastElementVisible = this.listWidget.isScrolledToBottom;
		const lastItem = this.listWidget.lastItem;

		const contentHeight = Math.max(0, height - inputHeight - readOnlyBannerHeight - chatSuggestNextWidgetHeight);
		this.listWidget.layout(contentHeight, width);
		this.flushPendingListRerender();

		this.welcomeMessageContainer.style.height = `${contentHeight}px`;

		const lastResponseIsRendering = isResponseVM(lastItem) && lastItem.renderData;
		if (lastElementVisible && !this.listWidget.isAutoScrollHeld && (!lastResponseIsRendering || checkModeOption(this.input.currentModeKind, this.viewOptions.autoScroll))) {
			this.listWidget.scrollToEnd();
		}
		this.listContainer.style.height = `${contentHeight}px`;

		this._onDidChangeHeight.fire(height);
	}

	private _dynamicMessageLayoutData?: { numOfMessages: number; maxHeight: number; enabled: boolean };

	// An alternative to layout, this allows you to specify the number of ChatTreeItems
	// you want to show, and the max height of the container. It will then layout the
	// tree to show that many items.
	// TODO@TylerLeonhardt: This could use some refactoring to make it clear which layout strategy is being used
	setDynamicChatTreeItemLayout(numOfChatTreeItems: number, maxHeight: number) {
		this._dynamicMessageLayoutData = { numOfMessages: numOfChatTreeItems, maxHeight, enabled: true };
		this._register(this.listWidget.onDidChangeItemHeight(() => this.layoutDynamicChatTreeItemMode()));

		const mutableDisposable = this._register(new MutableDisposable());
		this._register(this.listWidget.onDidScroll((e) => {
			// TODO@TylerLeonhardt this should probably just be disposed when this is disabled
			// and then set up again when it is enabled again
			if (!this._dynamicMessageLayoutData?.enabled) {
				return;
			}
			mutableDisposable.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(this.listContainer), () => {
				if (!e.scrollTopChanged || e.heightChanged || e.scrollHeightChanged) {
					return;
				}
				const renderHeight = e.height;
				const diff = e.scrollHeight - renderHeight - e.scrollTop;
				if (diff === 0) {
					return;
				}

				const possibleMaxHeight = (this._dynamicMessageLayoutData?.maxHeight ?? maxHeight);
				const width = this.bodyDimension?.width ?? this.container.offsetWidth;
				this.input.layout(width);
				const inputPartHeight = this.input.height.get();
				const chatSuggestNextWidgetHeight = this.chatSuggestNextWidget.height;
				const newHeight = Math.min(renderHeight + diff, possibleMaxHeight - inputPartHeight - chatSuggestNextWidgetHeight);
				this.doLayout(newHeight + inputPartHeight + chatSuggestNextWidgetHeight, width);
			});
		}));
	}

	updateDynamicChatTreeItemLayout(numOfChatTreeItems: number, maxHeight: number) {
		this._dynamicMessageLayoutData = { numOfMessages: numOfChatTreeItems, maxHeight, enabled: true };
		let hasChanged = false;
		let height = this.bodyDimension!.height;
		let width = this.bodyDimension!.width;
		if (maxHeight < this.bodyDimension!.height) {
			height = maxHeight;
			hasChanged = true;
		}
		const containerWidth = this.container.offsetWidth;
		if (this.bodyDimension?.width !== containerWidth) {
			width = containerWidth;
			hasChanged = true;
		}
		if (hasChanged) {
			this.doLayout(height, width);
		}
	}

	get isDynamicChatTreeItemLayoutEnabled(): boolean {
		return this._dynamicMessageLayoutData?.enabled ?? false;
	}

	set isDynamicChatTreeItemLayoutEnabled(value: boolean) {
		if (!this._dynamicMessageLayoutData) {
			return;
		}
		this._dynamicMessageLayoutData.enabled = value;
	}

	layoutDynamicChatTreeItemMode(): void {
		if (!this.viewModel || !this._dynamicMessageLayoutData?.enabled) {
			return;
		}

		const width = this.bodyDimension?.width ?? this.container.offsetWidth;
		this.input.layout(width);
		const inputHeight = this.input.height.get();
		const chatSuggestNextWidgetHeight = this.chatSuggestNextWidget.height;

		const totalMessages = this.viewModel.getItems();
		// grab the last N messages
		const messages = totalMessages.slice(-this._dynamicMessageLayoutData.numOfMessages);

		const needsRerender = messages.some(m => m.currentRenderedHeight === undefined);
		const listHeight = needsRerender
			? this._dynamicMessageLayoutData.maxHeight
			: messages.reduce((acc, message) => acc + message.currentRenderedHeight!, 0);

		this.doLayout(
			Math.min(
				// we add an additional 18px in order to show that there is scrollable content
				inputHeight + chatSuggestNextWidgetHeight + listHeight + (totalMessages.length > 2 ? 18 : 0),
				this._dynamicMessageLayoutData.maxHeight
			),
			width
		);

		if (needsRerender || !listHeight) {
			this.listWidget.scrollToEnd();
		}
	}

	saveState(): void {
		// no-op
	}

	getInputState(): IChatModelInputState | undefined {
		return this.input.getCurrentInputState();
	}

	private updateChatInputContext() {
		const currentAgent = this.parsedInput.parts.find(part => part instanceof ChatRequestAgentPart);
		this.agentInInput.set(!!currentAgent);
	}

	private async _switchToAgentByName(agentName: string): Promise<boolean> {
		const currentAgent = this.input.currentModeObs.get();

		// already on the target agent
		if (agentName === currentAgent.name.get()) {
			return true;
		}

		// Find the mode object to get its kind
		const agent = this.input.currentChatModesObs.get().findModeByName(agentName);
		if (!agent) {
			return false;
		}

		if (currentAgent.kind !== agent.kind) {
			const chatModeCheck = await this.instantiationService.invokeFunction(handleModeSwitch, currentAgent.kind, agent.kind, this.viewModel?.model.getRequests().length ?? 0, this.viewModel?.model);
			if (!chatModeCheck) {
				return false;
			}

			if (chatModeCheck.needToClearSession) {
				await this.clear();
			}
		}
		this.input.setChatMode(agent.id);
		return true;
	}

	/**
	 * @returns `false` when the agent switch was cancelled (e.g. user dismissed the
	 * mode-switch confirmation dialog), signalling that the caller should abort the
	 * current input submission.
	 */
	private async _applyPromptMetadata({ agent, tools, model }: PromptHeader, requestInput: IChatRequestInputOptions): Promise<boolean> {

		if (tools !== undefined && !agent && this.input.currentModeKind !== ChatModeKind.Agent) {
			agent = ChatMode.Agent.name.get();
		}
		// switch to appropriate agent if needed
		if (agent) {
			const switched = await this._switchToAgentByName(agent);
			if (!switched) {
				return false;
			}
		}

		// if not tools to enable are present, we are done
		if (tools !== undefined && this.input.currentModeKind === ChatModeKind.Agent) {
			const enablementMap = this.toolsService.toToolAndToolSetEnablementMap(tools, this.input.selectedLanguageModel.get()?.metadata);
			this.input.selectedToolsModel.set(enablementMap, true);
		}

		if (model !== undefined) {
			return this.input.requestModelByQualifiedName(model);
		}

		return true;
	}

	delegateScrollFromMouseWheelEvent(browserEvent: IMouseWheelEvent): void {
		this.listWidget.delegateScrollFromMouseWheelEvent(browserEvent);
	}

	override dispose(): void {
		this._requestToolsSources = new WeakMap();
		this._requestToolsWidget.set(undefined, undefined);
		super.dispose();
	}
}

export function layoutChatWidgetForInputHeight(widget: Pick<ChatWidget, 'setInputPartMaxHeightOverride' | 'layoutForInputHeight'>, inputMaxHeight: number | undefined, height: number, width: number): void {
	widget.setInputPartMaxHeightOverride(inputMaxHeight);
	widget.layoutForInputHeight(height, width);
}

const MIN_LIST_HEIGHT = 50;
