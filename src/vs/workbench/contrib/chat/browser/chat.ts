/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IMouseWheelEvent } from '../../../../base/browser/mouseEvent.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../base/common/observable.js';
import { isMobile, isWeb } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { IPosition } from '../../../../editor/common/core/position.js';
import { IRange } from '../../../../editor/common/core/range.js';
import { Selection } from '../../../../editor/common/core/selection.js';
import { EditDeltaInfo } from '../../../../editor/common/textModelEditSource.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindings } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { PreferredGroup } from '../../../services/editor/common/editorService.js';
import type { IChatPillSection } from '../../../browser/chatPills.js';
import { IChatRequestVariableEntry } from '../common/attachments/chatVariableEntries.js';
import { IDynamicVariable } from '../common/attachments/chatVariables.js';
import { IChatAgentAttachmentCapabilities, IChatAgentCommand, IChatAgentData } from '../common/participants/chatAgents.js';
import { IChatModel, IChatResponseModel, IChatModelInputState } from '../common/model/chatModel.js';
import { IChatMode } from '../common/chatModes.js';
import { IParsedChatRequest } from '../common/requestParser/chatParserTypes.js';
import { IHandOff } from '../common/promptSyntax/promptFileParser.js';
import { CHAT_PROVIDER_ID } from '../common/participants/chatParticipantContribTypes.js';
import { ChatRequestQueueKind, IChatElicitationRequest, IChatLocationData, IChatSendRequestOptions } from '../common/chatService/chatService.js';
import { IChatResponseViewModel, IChatViewModel, ChatViewModelItem } from '../common/model/chatViewModel.js';
import { ChatAgentLocation, ChatModeKind, IResolvedNewChatSessionType } from '../common/constants.js';
import { ChatAttachmentModel } from './attachments/chatAttachmentModel.js';
import { IChatEditorOptions } from './widgetHosts/editor/chatEditor.js';
import { ChatInputPart, IChatInputHostModelSelection, IChatInputHostSubmit, IChatInputPartOptions } from './widget/input/chatInputPart.js';
import { IChatWidgetContrib } from './widget/chatWidget.js';
import { ICodeBlockActionContext, ICodeBlockRenderOptions } from './widget/chatContentParts/codeBlockPart.js';
import { AgentSessionTarget } from './agentSessions/agentSessions.js';
import type { IResolvedResponseSelection } from './responseSelectionResolver.js';
import type { IChatBackgroundShell } from '../../../common/chatBackgroundShell.js';

export { ChatOutline } from './chatOutline.js';

/**
 * Delegate interface for the session target picker.
 * Allows consumers to get and optionally set the active session provider.
 */
export interface ISessionTypePickerDelegate {
	getActiveSessionProvider(): AgentSessionTarget | undefined;
	/** Returns the chat session represented by this picker, when it is bound to one. */
	getSessionResource?(): URI | undefined;
	/**
	 * Optional setter for the active session provider.
	 * When provided, the picker will call this instead of executing the openNewChatSessionInPlace command.
	 * This allows the welcome view to maintain independent state from the main chat panel.
	 */
	setActiveSessionProvider?(provider: AgentSessionTarget): void;
	/**
	 * Optional getter for the pending delegation target - the target that will be used when submit is pressed.
	 */
	getPendingDelegationTarget?(): AgentSessionTarget | undefined;
	/**
	 * Optional setter for the pending delegation target.
	 * When a user selects a different session provider in a non-empty chat,
	 * this stores the target for delegation on the next submit instead of immediately creating a new session.
	 */
	setPendingDelegationTarget?(provider: AgentSessionTarget): void;
	/**
	 * Optional event that fires when the active session provider changes.
	 * When provided, listeners (like chatInputPart) can react to session type changes
	 * and update pickers accordingly.
	 */
	onDidChangeActiveSessionProvider?: Event<AgentSessionTarget>;
	/**
	 * Returns whether the current session's workspace has a git repository.
	 * Used to gate cloud delegation which requires a GitHub repository.
	 */
	hasGitRepository?(): boolean;
}

export const IChatWidgetService = createDecorator<IChatWidgetService>('chatWidgetService');

/**
 * Reveals the chat of a window that shows chat outside the Chat view, such as the Agents window, which shows the chat of
 * its active session; see {@link IChatWidgetService.registerWidgetRevealer}.
 */
export interface IChatWidgetRevealer {
	/**
	 * Reveals the widget that commands that do not name one, such as Open Chat, act on, focusing its input unless
	 * `preserveFocus` is true. `undefined` when the window has none, to reveal the last focused widget or the Chat view.
	 */
	revealWidget(preserveFocus: boolean | undefined): Promise<IChatWidget | undefined>;
}

export interface IChatWidgetService {

	readonly _serviceBrand: undefined;

	/**
	 * Returns the most recently focused widget if any.
	 *
	 * ⚠️ Consider carefully if this is appropriate for your use case. If you
	 * can know what session you're interacting with, prefer {@link getWidgetBySessionResource}
	 * or similar methods to work nicely with multiple chat widgets.
	 */
	readonly lastFocusedWidget: IChatWidget | undefined;

	readonly onDidAddWidget: Event<IChatWidget>;
	readonly onDidRemoveWidget: Event<IChatWidget>;

	readonly onDidChangeWidgetVisibility: Event<IChatWidget>;

	/**
	 * Fires when a chat session is no longer open in any chat widget.
	 */
	readonly onDidBackgroundSession: Event<URI>;

	/**
	 * Fires when the focused chat widget changes.
	 */
	readonly onDidChangeFocusedWidget: Event<IChatWidget | undefined>;

	/**
	 * Fires when the focused chat session changes, either because the focused widget
	 * changed or because the focused widget loaded a different session.
	 */
	readonly onDidChangeFocusedSession: Event<void>;

	/**
	 * Reveals the widget, focusing its input unless `preserveFocus` is true.
	 */
	reveal(widget: IChatWidget, preserveFocus?: boolean): Promise<boolean>;

	/**
	 * Reveals the widget of a registered {@link IChatWidgetRevealer}, else the last active widget, or creates a new chat if
	 * necessary.
	 */
	revealWidget(preserveFocus?: boolean): Promise<IChatWidget | undefined>;

	/**
	 * Makes {@link revealWidget} reveal the widget that `revealer` reveals, before the last active widget or the Chat view.
	 */
	registerWidgetRevealer(revealer: IChatWidgetRevealer): IDisposable;

	/**
	 * Shows the host of the Chat view's chats ({@link IChatViewHostService}): the Chat view, or what replaces it. Resolves to the
	 * widget of the chat it shows.
	 */
	revealChatView(preserveFocus?: boolean): Promise<IChatWidget | undefined>;

	getAllWidgets(): ReadonlyArray<IChatWidget>;
	getWidgetByInputUri(uri: URI): IChatWidget | undefined;
	/** Opens or reveals a session, retaining its model while moving it between widgets. */
	openSession(sessionResource: URI, target?: typeof ChatViewPaneTarget, options?: IChatEditorOptions, token?: CancellationToken): Promise<IChatWidget | undefined>;
	openSession(sessionResource: URI, target?: PreferredGroup, options?: IChatEditorOptions, token?: CancellationToken): Promise<IChatWidget | undefined>;
	openSession(sessionResource: URI, target?: typeof ChatViewPaneTarget | PreferredGroup, options?: IChatEditorOptions, token?: CancellationToken): Promise<IChatWidget | undefined>;

	getWidgetBySessionResource(sessionResource: URI, options?: { readonly preferInputRequests?: boolean }): IChatWidget | undefined;

	/**
	 * Shows a request of a chat with {@link IChatWidget.revealRequest}, once a widget shows the chat: a chat that
	 * was just opened may not be bound to its widget yet. Another call replaces the one that is waiting.
	 */
	revealRequest(sessionResource: URI, requestId: string): void;

	getWidgetsByLocations(location: ChatAgentLocation): ReadonlyArray<IChatWidget>;

	/**
	 * An IChatWidget registers itself when created.
	 */
	register(newWidget: IChatWidget): IDisposable;
}

export const ChatViewPaneTarget = Symbol('ChatViewPaneTarget');

export const IQuickChatService = createDecorator<IQuickChatService>('quickChatService');
export interface IQuickChatService {
	readonly _serviceBrand: undefined;
	readonly onDidClose: Event<void>;
	readonly enabled: boolean;
	readonly focused: boolean;
	/** Defined when quick chat is open */
	readonly sessionResource?: URI;
	toggle(options?: IQuickChatOpenOptions): void;
	focus(): void;
	open(options?: IQuickChatOpenOptions): void;
	close(): void;
	openInChatView(): void;
}

export interface IQuickChatOpenOptions {
	/**
	 * The query for quick chat.
	 */
	query: string;
	/**
	 * Whether the query is partial and will await more input from the user.
	 */
	isPartialQuery?: boolean;
	/**
	 * An optional selection range to apply to the query text box.
	 */
	selection?: Selection;
}

export const IChatAccessibilityService = createDecorator<IChatAccessibilityService>('chatAccessibilityService');
export interface IChatAccessibilityService {
	readonly _serviceBrand: undefined;
	acceptRequest(uri: URI, skipRequestSignal?: boolean, model?: IChatModel): void;
	disposeRequest(requestId: URI): void;
	acceptResponse(response: IChatResponseViewModel | string | undefined, requestId: URI | undefined, isVoiceInput?: boolean): void;
	acceptElicitation(message: IChatElicitationRequest): void;
}

export interface IChatCodeBlockInfo {
	readonly ownerMarkdownPartId: string;
	readonly codeBlockIndex: number;
	readonly elementId: string;
	readonly uri: URI | undefined;
	codemapperUri: URI | undefined;
	readonly chatSessionResource: URI | undefined;
	focus(): void;
	readonly isFocused?: boolean;
	/** Reveals hidden code without taking focus; returns whether its layout changed. */
	reveal?(): boolean;
	readonly languageId?: string | undefined;
	readonly editDeltaInfo?: EditDeltaInfo | undefined;
}

export interface IChatFileTreeInfo {
	treeDataId: string;
	treeIndex: number;
	focus(): void;
}

export type ChatTreeItem = ChatViewModelItem;

/** The actions of a suggested request's row in the chat list. */
export const ChatSuggestedRequestMenu = new MenuId('ChatSuggestedRequest');

export interface IChatContextMenuActionContext {
	readonly $chatContextMenu: true;
	readonly item: ChatTreeItem | null;
	readonly linkTarget?: string;
	readonly responseSelection?: IResolvedResponseSelection;
}

/** Whether a response shows only system notifications that render their timing inline, which hide the response's toolbar. */
export function isInlineTimingNotificationResponse(element: IChatResponseViewModel): boolean {
	return element.response.value.length > 0 && element.response.value.every(part => part.kind === 'systemNotification' && part.renderInlineTiming);
}

export function showsResponseToolbar(element: IChatResponseViewModel): boolean {
	return element.isComplete && !isInlineTimingNotificationResponse(element);
}

export function isChatContextMenuActionContext(context: unknown): context is IChatContextMenuActionContext {
	return typeof context === 'object' && context !== null && '$chatContextMenu' in context && context.$chatContextMenu === true;
}

export function unwrapChatContextMenuActionContext(context: unknown): unknown {
	return isChatContextMenuActionContext(context) ? context.item : context;
}

/** Who answers a chat, when that is not the agent its session type serves. */
export interface IChatResponseIdentity {
	readonly label: string;
	readonly icon: ThemeIcon;
}

/** An agent answering a chat in place of the one its session type serves. */
export interface IChatRespondent extends IChatResponseIdentity {
	/** The session type whose models the chat selects from; `undefined` while not known, when none are offered. */
	readonly modelSessionType: string | undefined;
}

/** In-progress work for the transcript status, independent of input-pill filters. */
export interface IChatBackgroundActivityPillSections {
	readonly subagents?: IObservable<readonly IChatPillSection[]>;
	/** Shell metadata; each transcript part owns its detail views. */
	readonly backgroundShells?: IObservable<readonly IChatBackgroundShell[]>;
}

export interface IChatListItemRendererOptions {
	readonly renderStyle?: 'compact' | 'minimal';
	readonly noHeader?: boolean;
	readonly noFooter?: boolean;
	readonly renderDetectedCommandsWithRequest?: boolean;
	readonly restorable?: boolean;
	readonly supportsFork?: boolean;
	readonly editable?: boolean;
	/** Whether the chat is read-only, independently of whether request editing is enabled. */
	readonly readOnly?: boolean;
	/** Whether to render questions, confirmations, and other requests for user input. Defaults to true. */
	readonly renderInputRequests?: boolean;
	readonly renderTextEditsAsSummary?: (uri: URI) => boolean;
	readonly referencesExpandedWhenEmptyResponse?: boolean | ((mode: ChatModeKind) => boolean);
	readonly progressMessageAtBottomOfResponse?: boolean | ((mode: ChatModeKind) => boolean);
	readonly progressMessageAction?: IObservable<{ readonly label: string; readonly run: () => void } | undefined>;
	readonly backgroundActivityPillSections?: IChatBackgroundActivityPillSections;
	readonly contentHorizontalPadding?: number;
	/** Whether the list shows a session chat, which behaves as in the Agents window, in whatever window. */
	readonly isSessionsChat?: boolean;
	/** Collapses the first request under this label without changing its message or attachments. */
	readonly firstRequestSummary?: string;
	/**
	 * Render options applied to code blocks in response markdown (e.g. force word-wrap
	 * so command/tool output pasted by the model wraps instead of overflowing).
	 */
	readonly codeBlockRenderOptions?: ICodeBlockRenderOptions;
	/** Enables isolated previews for explicit html-preview fences in responses. */
	readonly renderHtmlPreviews?: boolean;
	/** Enables native components for explicit vscode-ui fences in responses. */
	readonly renderNativeComponents?: boolean;
	/** Presents responses as coming from this identity instead of the responding agent's own. */
	readonly responseIdentity?: IChatResponseIdentity;
}

export interface IChatWidgetViewOptions {
	/** Whether this widget can host the chat pet. Defaults to true. */
	readonly renderChatPet?: boolean;
	readonly firstRequestSummary?: IObservable<string | undefined>;
	autoScroll?: boolean | ((mode: ChatModeKind) => boolean);
	renderInputOnTop?: boolean;
	/** Show the read-only status banner above the transcript instead of beside the composer. */
	readOnlyBannerAtTop?: boolean;
	renderFollowups?: boolean;
	/** Disable the legacy artifacts list when the host provides an artifacts pill. */
	renderArtifactsWidget?: boolean;
	renderStyle?: 'compact' | 'minimal';
	renderInputToolbarBelowInput?: boolean;
	/** Whether to create the toolbar backed by {@link MenuId.ChatInputSecondary}. */
	renderSecondaryToolbar?: boolean;
	/** Whether to create the toolbar backed by {@link MenuId.ChatInputStatus}. A host can render its own. */
	renderStatusToolbar?: boolean;
	/**
	 * Whether the widget shows the getting-started tip. `false` leaves the input's
	 * tip slot to the host, which may present its own tip there.
	 */
	renderGettingStartedTip?: boolean | (() => boolean);
	customizationMigrationNotice?: {
		readonly workspace: IObservable<URI | undefined>;
		readonly onDidChangeAvailability: (available: boolean) => void;
	};
	supportsFileReferences?: boolean;
	filter?: (item: ChatTreeItem) => boolean;
	/**
	 * Action triggered when 'clear' is called on the widget. The optional
	 * `resolvedSessionType` carries the already-resolved new session type and
	 * selection reason so the host does not recompute either value.
	 */
	clear?: (resolvedSessionType?: IResolvedNewChatSessionType) => Promise<void>;
	rendererOptions?: IChatListItemRendererOptions;
	menus?: {
		/**
		 * The menu that is inside the input editor, use for send, dictation
		 */
		executeToolbar?: MenuId;
		/**
		 * The menu rendered in the input's toolbar, for pickers such as model and mode.
		 * Defaults to {@link MenuId.ChatInput}.
		 */
		inputToolbar?: MenuId;
		/**
		 * The menu that next to the input editor, use for close, config etc
		 */
		inputSideToolbar?: MenuId;
		/**
		 * The telemetry source for all commands of this widget
		 */
		telemetrySource?: string;
	};
	defaultElementHeight?: number;
	editorOverflowWidgetsDomNode?: HTMLElement;
	enableImplicitContext?: boolean;
	enableWorkingSet?: 'explicit' | 'implicit';
	supportsChangingModes?: boolean;
	/** Side chat capability supplied by hosts that own their session model. */
	supportsSideChat?: IObservable<boolean>;
	dndContainer?: HTMLElement;
	/**
	 * Where the chat shows in {@link dndContainer}, when that also holds what takes dragged sessions itself, such as a
	 * sessions list beside the chat: the chat leaves those drags to it there. Defaults to all of `dndContainer`.
	 */
	dndChat?: HTMLElement;
	inputEditorMinLines?: number;
	inputEditorOptions?: IChatInputPartOptions['inputEditorOptions'];
	/** Vertical padding of the input editor. Defaults to the render style's padding. */
	inputEditorPadding?: { readonly top: number; readonly bottom: number };
	/** The input's placeholder, in place of the session's or a locked agent's. */
	inputPlaceholder?: string;
	defaultMode?: IChatMode;
	/**
	 * Optional delegate for the session target picker.
	 * When provided, allows the widget to maintain independent state for the selected session type.
	 * This is useful for contexts like the welcome view where target selection should not
	 * immediately open a new session.
	 */
	sessionTypePickerDelegate?: ISessionTypePickerDelegate;

	/**
	 * Optional handler for chat submission.
	 * When provided, this handler is called before the normal input acceptance flow.
	 * If it returns true (handled), the normal submission is skipped.
	 * This is useful for contexts like the welcome view where submission should
	 * redirect to a different workspace rather than executing locally.
	 *
	 * `attachedContext` carries the explicit attachments (paste/drop/pick) present
	 * on the input so a host that routes the request elsewhere can forward them
	 * instead of silently dropping them.
	 */
	submitHandler?: (query: string, mode: ChatModeKind, attachedContext?: IChatRequestVariableEntry[], isVoiceModeInput?: boolean) => Promise<boolean>;
	/** Revalidates a composer submission synchronously after preparation, immediately before dispatch. */
	validateInput?: (query: string) => void;
	/**
	 * Horizontal space the input part reserves around itself. Hosts that render the
	 * input flush with their own content set this to `0`.
	 */
	inputPartHorizontalPadding?: number;
	/** Model selection owned by the host instead of the input; see {@link IChatInputHostModelSelection}. */
	hostModelSelection?: IChatInputHostModelSelection;
	/** Attachment kinds accepted by a composer that sends to its own target rather than the widget's model. */
	readonly draftAttachmentCapabilities?: IObservable<IChatAgentAttachmentCapabilities | undefined>;
	/** Whether deferred notifications, such as promotions, may show in the input. Defaults to the input's own rule. */
	deferredNotificationsEnabled?: IObservable<boolean>;
	/**
	 * Whether this input owns a Voice Mode session that targets a draft the host
	 * has not created yet. Without it, such a session belongs to no chat input.
	 */
	ownsDraftVoiceSession?: IObservable<boolean>;
	/** Select a host-owned Voice Mode target instead of the widget's backing model. Undefined refuses capture. */
	resolveVoiceTarget?: () => URI | undefined;
	/**
	 * Submitting that a host sending through {@link submitHandler} takes part in;
	 * see {@link IChatInputHostSubmit}. The host, not the widget's chat model,
	 * then decides whether the input is blocked. Requests the widget sends itself
	 * are still checked by the chat service.
	 */
	hostSubmit?: IChatInputHostSubmit;
	/**
	 * Whether we are running in the sessions window.
	 * When true, the secondary toolbar (permissions picker) is hidden.
	 */
	isSessionsWindow?: boolean;

	/**
	 * Whether the input shows its session's changes as a working set: as set, also while {@link isSessionsWindow} is set,
	 * such as for a session's chat outside the Agents window; unset, as the editor window's chat does. Never in the Agents
	 * window.
	 */
	sessionWorkingSet?: boolean;

	/** Checked state of a permissions picker hosted outside the chat input. */
	readonly sandboxToggleChecked?: IObservable<boolean>;

	/** Tab index for the transcript tree root. Use `-1` to exclude it from sequential keyboard navigation while preserving programmatic focus. */
	transcriptTabIndex?: 0 | -1;

	/** Whether this host supports the experimental session state indicator. Defaults to false. */
	enableSessionStateIndicator?: boolean;

	/** Enables the transcript Find widget (`Ctrl/Cmd+F`) for this chat widget. Off by default. */
	enableFind?: boolean;

	/**
	 * Height of the content this host mounts into
	 * {@link ChatInputPart.persistentContentContainerElement}. Setting it floats that
	 * content above the input, so the transcript scrolls underneath it, and reserves
	 * the same space below the transcript. Must match the content's rendered height.
	 */
	persistentContentHeight?: number;
}

export interface IChatViewViewContext {
	viewId: string;
}

export function isIChatViewViewContext(context: IChatWidgetViewContext): context is IChatViewViewContext {
	return typeof (context as IChatViewViewContext).viewId === 'string';
}

export interface IChatResourceViewContext {
	isQuickChat?: boolean;
	isInlineChat?: boolean;
}

export function isIChatResourceViewContext(context: IChatWidgetViewContext): context is IChatResourceViewContext {
	return !isIChatViewViewContext(context);
}

export type IChatWidgetViewContext = IChatViewViewContext | IChatResourceViewContext | {};

export interface IChatAcceptInputOptions {
	noCommandDetection?: boolean;
	isVoiceInput?: boolean;
	isVoiceModeInput?: boolean;
	enableImplicitContext?: boolean; // defaults to true
	// Whether to store the input to history. This defaults to 'true' if the input
	// box's current content is being accepted, or 'false' if a specific input
	// is being submitted to the widget.
	storeToHistory?: boolean;
	/**
	 * When set, queues this message to be sent after the current request completes.
	 * If Steering, also sets yieldRequested on any active request to signal it should wrap up.
	 */
	queue?: ChatRequestQueueKind;
	suggestedRequestId?: string;
	/**
	 * Cancels the current request before sending this message instead of falling back to queueing.
	 */
	cancelCurrentRequest?: boolean;
	preserveFocus?: boolean;
	/** Keeps the input box contents and attachments after submitting a programmatic query, and omits them from it. The query itself is sent as-is: prompt slash commands in it are not resolved. */
	preserveInput?: boolean;
	/**
	 * Called once the request has been handed over to the chat service, i.e. it was either sent
	 * right away or queued because another request is in progress. Callers that must not wait for
	 * a queued request to actually run should use this instead of awaiting `acceptInput`, which
	 * only resolves once the request has been sent.
	 */
	onRequestAccepted?: () => void;
}

export interface IChatWidgetViewModelChangeEvent {
	readonly previousSessionResource: URI | undefined;
	readonly currentSessionResource: URI | undefined;
	/** Whether the widget shows the session that its first request made of the one it showed, such as a new chat's. */
	readonly committed?: boolean;
}

/**
 * Visual presentation state restored when a widget is rebound to a chat.
 * Composer data such as text, attachments, mode, and model belongs in {@link IChatModelInputState}.
 */
export interface IChatWidgetViewState {
	readonly scrollTop: number;
	readonly isAtBottom?: boolean;
	/** The row at the top of the viewport. Unlike `scrollTop`, it lands on the same content when the rows above it haven't been measured yet. */
	readonly scrollAnchor?: IChatScrollAnchor;
}

/** A transcript row and how far the viewport is scrolled past its top. */
export interface IChatScrollAnchor {
	/** The ID of the request, or of the request that the response answers. Response IDs can change when a chat is restored. */
	readonly requestId: string;
	readonly kind: 'request' | 'response';
	readonly offset: number;
}

export const CHAT_WIDGET_VIEW_STATE_CACHE_LIMIT = 100;

export interface IChatWidget {
	/** Whether cancellable transcript preparation is blocking new submissions. */
	readonly isTranscriptProgressActive?: boolean;
	/** Cancels transcript preparation and returns whether it handled cancellation. */
	cancelTranscriptProgress?(): boolean;
	readonly domNode: HTMLElement;
	/** DOM node of the scrollable transcript area, excluding the input part. */
	readonly transcriptDomNode: HTMLElement;
	readonly visible: boolean;
	readonly onDidChangeViewModel: Event<IChatWidgetViewModelChangeEvent>;
	readonly onDidAcceptInput: Event<void>;
	readonly onDidHide: Event<void>;
	readonly onDidShow: Event<void>;
	readonly onDidSubmitAgent: Event<{ agent: IChatAgentData; slashCommand?: IChatAgentCommand }>;
	readonly onDidChangeAgent: Event<{ agent: IChatAgentData; slashCommand?: IChatAgentCommand }>;
	readonly onDidChangeParsedInput: Event<void>;
	readonly onDidChangeActiveInputEditor: Event<void>;
	readonly onDidFocus: Event<void>;
	/** Fires when the user types or pastes into the main input or attaches context, but not when the input is restored or set programmatically. */
	readonly onDidChangeDraft: Event<void>;
	readonly onDidScroll: Event<void>;
	readonly location: ChatAgentLocation;
	readonly viewContext: IChatWidgetViewContext;
	readonly viewModel: IChatViewModel | undefined;
	/** Resolve this input's live Voice Mode destination, selecting its host-owned draft when applicable. */
	resolveVoiceTarget(): URI | undefined;
	readonly inputEditor: ICodeEditor;
	readonly supportsFileReferences: boolean;
	/** Whether this widget can host question and confirmation controls. Defaults to true. */
	readonly supportsInputRequests?: boolean;
	/** Whether this widget shows native components in responses while they are enabled. Defaults to false. */
	readonly rendersNativeComponents?: boolean;
	/** Whether the input part is rendered above the transcript instead of below it (quick chat, composer-style widgets). */
	readonly rendersInputOnTop: boolean;
	readonly attachmentCapabilities: IChatAgentAttachmentCapabilities;
	readonly parsedInput: IParsedChatRequest;
	readonly isReadOnly: boolean;
	readonly isLockedToCodingAgent: boolean;
	readonly lockedAgentId: string | undefined;
	lastSelectedAgent: IChatAgentData | undefined;
	readonly scopedContextKeyService: IContextKeyService;
	readonly input: ChatInputPart;
	/** The main input part at the bottom of the widget. Unlike `input`, this always returns the main input, not the inline editing input. */
	readonly inputPart: ChatInputPart;
	readonly attachmentModel: ChatAttachmentModel;
	readonly locationData?: IChatLocationData;
	readonly contribs: readonly IChatWidgetContrib[];

	readonly supportsChangingModes: boolean;

	getContrib<T extends IChatWidgetContrib>(id: string): T | undefined;
	reveal(item: ChatTreeItem): void;
	/**
	 * Shows a request of the chat at the top of the transcript once the chat has it, reading earlier pages of its
	 * history for it. Another call replaces the one that is waiting.
	 */
	revealRequest(requestId: string): void;
	focus(item: ChatTreeItem): void;
	getSibling(item: ChatTreeItem, type: 'next' | 'previous'): ChatTreeItem | undefined;
	getFocus(): ChatTreeItem | undefined;
	/** Replaces the input, optionally keeping the existing draft in the undo history. */
	setInput(query?: string, options?: { undoable: boolean }): void;
	getInput(): string;
	refreshParsedInput(): void;
	/** Floats persistent input content and reserves matching space below the transcript. */
	setPersistentContentHeight(height: number | undefined): void;
	/** Shares the host's background activity dropdowns with the transcript's running status. */
	registerBackgroundActivityPillSections(sections: IChatBackgroundActivityPillSections): IDisposable;
	logInputHistory(): void;
	acceptInput(query?: string, options?: IChatAcceptInputOptions): Promise<IChatResponseModel | undefined>;
	getSelectedModelRequestOptions(): Pick<IChatSendRequestOptions, 'userSelectedModelId' | 'userSelectedModelConfiguration'>;
	startEditing(requestId: string): void;
	takeSuggestedRequestIntoInput(id: string): void;
	/** Reveals and focuses the active inline editor for a scheduler-owned request ID. */
	revealScheduledRequest(requestId: string): void;
	cancelEditing(): Promise<void>;
	finishedEditing(completedEdit?: boolean): void;
	rerunLastRequest(): Promise<void>;
	setInputPlaceholder(placeholder: string): void;
	resetInputPlaceholder(): void;
	/**
	 * Focuses the response item in the list.
	 * @param lastFocused Focuses the most recently focused response. Otherwise, focuses the last response.
	 */
	focusResponseItem(lastFocused?: boolean): void;
	focusInput(): void;
	/**
	 * Focuses the Todos view in the chat widget.
	 * @returns Whether the operation succeeded (i.e., the Todos view was focused).
	 */
	focusTodosView(): boolean;
	/**
	 * Toggles focus between the Todos view and the previous focus target in the chat widget.
	 * @returns Whether the operation succeeded (i.e., the focus was toggled).
	 */
	toggleTodosViewFocus(): boolean;
	/**
	 * Focuses the question carousel in the chat widget.
	 * @returns Whether the operation succeeded (i.e., the question carousel was focused).
	 */
	focusQuestionCarousel(): boolean;
	/**
	 * Toggles focus between the question carousel and the chat input.
	 * @returns Whether the operation succeeded (i.e., the focus was toggled).
	 */
	toggleQuestionCarouselFocus(): boolean;
	/**
	 * Navigates to the previous question in the question carousel.
	 * @returns Whether the operation succeeded (i.e., a previous question exists).
	 */
	navigateToPreviousQuestion(): boolean;
	/**
	 * Navigates to the next question in the question carousel.
	 * @returns Whether the operation succeeded (i.e., a next question exists).
	 */
	navigateToNextQuestion(): boolean;
	/**
	 * Focuses the terminal associated with the active question carousel.
	 * @returns Whether the operation succeeded (i.e., a terminal was found and focused).
	 */
	focusQuestionCarouselTerminal(): boolean;
	hasInputFocus(): boolean;
	getModeRequestOptions(): Partial<IChatSendRequestOptions>;
	getCodeBlockInfoForEditor(uri: URI): IChatCodeBlockInfo | undefined;
	getCodeBlockInfosForResponse(response: IChatResponseViewModel): IChatCodeBlockInfo[];
	getFileTreeInfosForResponse(response: IChatResponseViewModel): IChatFileTreeInfo[];
	getLastFocusedFileTreeForResponse(response: IChatResponseViewModel): IChatFileTreeInfo | undefined;
	/**
	 * Returns the currently rendered chat item containing the node, if any.
	 */
	getElementFromNode(node: HTMLElement): ChatTreeItem | undefined;
	/**
	 * Suppresses auto-scrolling the transcript to the bottom until the returned
	 * disposable is disposed. Holds compose, so concurrent callers do not
	 * clobber each other.
	 */
	holdAutoScroll(): IDisposable;
	clear(resolvedSessionType?: IResolvedNewChatSessionType): Promise<void>;
	getInputState(): IChatModelInputState | undefined;
	getViewState(): IChatWidgetViewState;
	restoreViewState(state: IChatWidgetViewState): void;
	lockToCodingAgent(name: string, displayName: string, agentId?: string, agentHostProviderId?: string): void;
	unlockFromCodingAgent(): void;
	handleDelegationExitIfNeeded(sourceAgent: Pick<IChatAgentData, 'id' | 'name'> | undefined, targetAgent: IChatAgentData | undefined): Promise<void>;
	executeHandoff(handoff: IHandOff, agentId?: string): Promise<void>;

	delegateScrollFromMouseWheelEvent(event: IMouseWheelEvent): void;

	/** Returns the widget's transcript Find controller, or `undefined` if `enableFind` was not set. */
	getFindController(): IChatFindController | undefined;
}

/** Minimal surface used to route `Ctrl/Cmd+F` and Find Next/Previous to a chat widget's transcript Find widget. */
export interface IChatFindController {
	readonly visible: boolean;
	/** Shows the Find widget, optionally seeding the query and focusing the input. */
	show(seedText?: string, focus?: boolean): void;
	hide(): void;
	next(): void;
	previous(): void;
	toggleCaseSensitive(): void;
	toggleWholeWord(): void;
	toggleRegex(): void;
	/** Focuses the Find widget's last-focused element (defaults to the input). */
	focus(): void;
}

export function isResponseSelectionSupported(platform = { isWeb, isMobile }): boolean {
	return !(platform.isWeb && platform.isMobile);
}

/**
 * Binds a freshly loaded model to a chat widget, preserving any text the user
 * typed into the input while the session was still loading (the input stays
 * editable during the async load, and binding would otherwise reset it to the
 * session's own draft). See #325323.
 *
 * @param inputBeforeLoad Input value captured when the load window started, used
 * as a baseline so a previous session's leftover draft is not mistaken for newly
 * typed text.
 * @param setModel Callback that performs the actual `setModel` binding.
 */
export function setModelPreservingInputTypedWhileLoading(widget: IChatWidget, inputBeforeLoad: string, setModel: () => void): void {
	const typedWhileLoading = widget.getInput();
	setModel();
	// Restore only genuinely new text onto a session that has no draft of its own,
	// so we never clobber a persisted draft or carry over a leftover draft.
	if (typedWhileLoading && typedWhileLoading !== inputBeforeLoad && !widget.getInput()) {
		widget.setInput(typedWhileLoading);
	}
}


export interface ICodeBlockActionContextProvider {
	getCodeBlockContext(editor?: ICodeEditor): ICodeBlockActionContext | undefined;
}

export const IChatCodeBlockContextProviderService = createDecorator<IChatCodeBlockContextProviderService>('chatCodeBlockContextProviderService');
export interface IChatCodeBlockContextProviderService {
	readonly _serviceBrand: undefined;
	readonly providers: ICodeBlockActionContextProvider[];
	registerProvider(provider: ICodeBlockActionContextProvider, id: string): IDisposable;
}

export const ChatViewId = `workbench.panel.chat.view.${CHAT_PROVIDER_ID}`;
export const ChatViewContainerId = 'workbench.panel.chat';

/** The default keybindings of {@link ChatViewContainerId}, which toggles the Chat view. */
export const ChatViewOpenKeybindings: IKeybindings = {
	primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyI,
	mac: {
		primary: KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.KeyI
	}
};

export const HasInstalledAgentPluginsContext = new RawContextKey<boolean>('hasInstalledAgentPlugins', false);
export const InstalledAgentPluginsViewId = 'workbench.views.agentPlugins.installed';

/**
 * A surface that can receive chat context attachments.
 */
export interface IChatAttachmentTarget {
	readonly attachments: readonly IChatRequestVariableEntry[];

	/**
	 * @param dropPosition Where in the target's input the attachments were
	 * dropped, see {@link getDropPosition}.
	 */
	addAttachments(entries: readonly IChatRequestVariableEntry[], dropPosition?: IPosition): void;

	/**
	 * The position in the target's input at a point in the window where
	 * attachments are dropped, when the target places attachments in its input,
	 * as it does for inline attachment pills.
	 */
	getDropPosition?(clientX: number, clientY: number): IPosition | undefined;
}

/**
 * A chat input surface that paste providers can attach context to. Implemented
 * by both the workbench chat widget and the Agents window composer so the paste
 * pipeline does not depend on {@link IChatWidget}.
 */
export interface IChatPasteTarget extends IChatAttachmentTarget {

	/** Scopes resources created for this input, so they are cleaned up with the session. */
	readonly sessionResource: URI;

	/** Inline references currently present in the input. */
	readonly inlineReferences: readonly IDynamicVariable[];

	/**
	 * The prompt that a copied range of the input stands for when the input
	 * shows attachments as pills inline with the prompt, with the references in
	 * it relative to the copied text, and the attachments of pills outside the
	 * range, which the copy leaves out. `undefined` when the input does not
	 * show attachments inline.
	 */
	getCopiedInlinePrompt?(ranges: readonly IRange[]): { readonly text: string; readonly references: readonly IDynamicVariable[]; readonly excludedAttachmentIds: ReadonlySet<string> } | undefined;

	removeAttachments(ids: readonly string[]): void;

	/** Attaches `entry` and binds it to the inline `text` inserted at `range`. */
	addInlineAttachment(entry: IChatRequestVariableEntry, text: string, range: IRange): void;

	/** Adds an inline reference that is not backed by an attachment, such as a symbol. */
	addInlineReference(reference: IDynamicVariable): void;

	/** Whether pasting `text` over `range` would turn the input into a terminal command. */
	isTerminalCommandPaste(text: string, range: IRange): boolean;
}

export const IChatPasteTargetService = createDecorator<IChatPasteTargetService>('chatPasteTargetService');

export interface IChatPasteTargetService {
	readonly _serviceBrand: undefined;

	registerTarget(inputUri: URI, target: IChatPasteTarget): IDisposable;

	getTarget(inputUri: URI): IChatPasteTarget | undefined;
}

export const UpdateAgentPluginsCommandId = 'workbench.agentPlugins.checkForUpdates';
export const ForceUpdateAgentPluginsCommandId = 'workbench.agentPlugins.forceUpdate';
export const RefreshAgentPluginMarketplacesCommandId = 'workbench.agentPlugins.refreshMarketplaces';
export const UpdatingAgentPluginsContext = new RawContextKey<boolean>('agentPluginsUpdating', false);
