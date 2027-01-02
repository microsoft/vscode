/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { IPixelRatioMonitor, PixelRatio } from '../../../../../base/browser/pixelRatio.js';
import { EventType as TouchEventType, GestureEvent } from '../../../../../base/browser/touch.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { ITreeContextMenuEvent, ITreeElement, ITreeFilter } from '../../../../../base/browser/ui/tree/tree.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { equals } from '../../../../../base/common/arrays.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { FuzzyScore } from '../../../../../base/common/filters.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Mimes } from '../../../../../base/common/mime.js';
import { Schemas } from '../../../../../base/common/network.js';
import { clamp } from '../../../../../base/common/numbers.js';
import { ScrollEvent } from '../../../../../base/common/scrollable.js';
import { compare } from '../../../../../base/common/strings.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { extractSelection } from '../../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable, asCssVariableWithDefault, editorWidgetBackground, editorWidgetBorder, iconForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { IEditorResolverService } from '../../../../services/editor/common/editorResolverService.js';
import { ResourceContextKey } from '../../../../common/contextkeys.js';
import { ExplorerFolderContext } from '../../../files/common/files.js';
import { katexContainerClassName } from '../../../markdown/common/markedKatexExtension.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatFollowup, IChatSendRequestOptions, IChatService } from '../../common/chatService/chatService.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind } from '../../common/constants.js';
import { WorkPresentationSettingId } from '../../../../../platform/agentHost/common/workPresentationConfiguration.js';
import { IChatRequestModeInfo } from '../../common/model/chatModel.js';
import { IChatRequestViewModel, IChatResponseViewModel, IChatViewModel, IChatViewModelChangeEvent, isSuggestedRequestVM, isRequestVM, isResponseVM, isScheduledRequestVM } from '../../common/model/chatViewModel.js';
import { PROMPT_TIMELINE_STICKY_SCROLL_SETTING } from '../../common/promptTimeline.js';
import { ChatAccessibilityProvider } from '../accessibility/chatAccessibilityProvider.js';
import { ChatTreeItem, IChatAccessibilityService, IChatCodeBlockInfo, IChatContextMenuActionContext, IChatFileTreeInfo, IChatListItemRendererOptions, IChatScrollAnchor, IChatWidget } from '../chat.js';
import { resolveResponseSelection } from '../responseSelectionResolver.js';
import { CodeBlockPart } from './chatContentParts/codeBlockPart.js';
import { ChatCollapsibleContentPart } from './chatContentParts/chatCollapsibleContentPart.js';
import { ChatListDelegate, ChatListItemRenderer, IChatListItemTemplate, IChatRendererDelegate, showsResponseToolbar } from './chatListRenderer.js';
import { cloneVisibleSelection, getLinkTarget, sanitizeChatClipboardFragment } from './chatClipboard.js';
import { ChatEditorOptions } from './chatOptions.js';
import { ChatPendingDragController } from './chatPendingDragAndDrop.js';

const CHAT_STICKY_SCROLL_TOP_PADDING = 8;
const CHAT_COLLAPSE_ANCHOR_PADDING = 16;
const chatScrollToLatestIcon = registerIcon('chat-scroll-to-bottom', Codicon.arrowDown, localize('chat.scrollToBottomIcon', "Icon for scrolling to the latest chat content."));

export interface IChatListWidgetStyles {
	listForeground?: string;
	listBackground?: string;
	listShadow?: string;
}

/**
 * Ref-counted suppression of auto-scrolling to the bottom. Holds compose, so
 * unrelated features (request editing, an open text selection) can suppress
 * concurrently without clobbering each other; auto-scroll resumes only once the
 * last hold is released.
 */
export class AutoScrollHolds {

	private _count = 0;

	get isHeld(): boolean {
		return this._count > 0;
	}

	acquire(): IDisposable {
		this._count++;
		// Idempotent so a double-dispose releases one hold rather than
		// decrementing past it and silently cancelling somebody else's.
		let released = false;
		return toDisposable(() => {
			if (!released) {
				released = true;
				this._count--;
			}
		});
	}
}

/**
 * Tracks when a user-triggered resize has remained stable across animation frames.
 */
export class UserToggleResizeState {

	private framesUntilSettled = 0;
	private transitionInProgress = false;

	constructor(private readonly requiredStableFrames: number) { }

	get isActive(): boolean {
		return this.transitionInProgress || this.framesUntilSettled > 0;
	}

	start(): void {
		this.framesUntilSettled = this.requiredStableFrames;
	}

	markResized(): void {
		if (this.isActive) {
			this.framesUntilSettled = this.requiredStableFrames;
		}
	}

	startTransition(): void {
		this.transitionInProgress = true;
	}

	endTransition(): void {
		this.transitionInProgress = false;
		this.framesUntilSettled = this.requiredStableFrames;
	}

	advanceFrame(): void {
		if (this.isActive) {
			this.framesUntilSettled--;
		}
	}
}

/**
 * The scroll position, in whole pixels, that puts a target back where it was.
 *
 * The list truncates a scroll position, and the two tops can differ by slightly less than a whole
 * number of pixels: layout places the distance the list moves its rows onto device pixels on a grid
 * of its own, so taking that distance off a measured top leaves a remainder. Rounding keeps a
 * position that comes out just short of a pixel from losing it.
 */
export function getAnchoredScrollTop(scrollTop: number, currentTargetTop: number, anchorTargetTop: number): number {
	return Math.round(scrollTop + currentTargetTop - anchorTargetTop);
}

/**
 * Computes the scroll-down state for the chat list, keeping two concerns decoupled:
 *
 * - `showButton`: whether the "scroll to bottom" affordance is shown. Driven purely by the actual
 *   scroll position so the user can always jump to the latest content when the view is not at the
 *   bottom — including during an auto-scroll (agent) turn where the view has fallen behind. See
 *   https://github.com/microsoft/vscode/issues/326952 (previously this was also suppressed by the
 *   scroll lock, hiding the button for the whole agent turn).
 * - `atBottom`: the `chat-list-at-bottom` visual state that reserves streaming-response padding.
 *   Intentionally still honours the scroll lock so padding during auto-scroll turns is unchanged.
 */
export function computeScrollDownState(isScrolledToBottom: boolean, scrollLock: boolean): { showButton: boolean; atBottom: boolean } {
	return {
		showButton: !isScrolledToBottom,
		atBottom: isScrolledToBottom || scrollLock,
	};
}

/**
 * The offset, in CSS pixels, that puts rows scrolled by `scrollTop` on whole device pixels.
 *
 * A scroll position is a whole number of CSS pixels, which is not a whole number of device pixels at a
 * fractional device pixel ratio. The scrolled rows and the content in them are each snapped to device
 * pixels on their own, so content that holds its place while the list scrolls under it, like progress
 * at the bottom of a growing response, is painted a pixel higher or lower from one scroll position to
 * the next.
 */
export function getScrollDevicePixelAlignment(scrollTop: number, pixelRatio: number): number {
	return scrollTop - Math.round(scrollTop * pixelRatio) / pixelRatio;
}

export function isChatBackgroundContextMenuTarget(target: Element | undefined): boolean {
	return !!target && !target.closest('.interactive-item-container, .scrollbar');
}

export function getChatContextMenuTargetContext(target: EventTarget | null): { isKatexElement: boolean; isBackground: boolean; linkTarget?: string } {
	const element = target instanceof Element ? target : undefined;
	const anchor = element?.closest('a');
	const linkTarget = anchor ? getLinkTarget(anchor) : undefined;
	return {
		isKatexElement: !!element?.closest(`.${katexContainerClassName}`),
		isBackground: isChatBackgroundContextMenuTarget(element),
		...(linkTarget ? { linkTarget } : {}),
	};
}

export function shouldShowChatLinkOpenWith(resource: URI, fileService: IFileService, editorResolverService: IEditorResolverService): boolean {
	return resource.scheme !== Schemas.http
		&& resource.scheme !== Schemas.https
		&& fileService.hasProvider(resource)
		&& editorResolverService.getEditors(resource).length > 0;
}

class UserToggleResizeTracker extends Disposable {

	private readonly state = new UserToggleResizeState(2);
	private readonly pendingFrame = this._register(new MutableDisposable<IDisposable>());

	constructor(
		target: HTMLElement,
		private restoreScrollPosition: (() => void) | undefined,
		private readonly onDidSettle: () => void,
		/** Set when the resize is an automatic collapse whose reserved scroll height must stay, not a reader's toggle. */
		readonly keepsReservation = false,
	) {
		super();

		const targetWindow = dom.getWindow(target);
		const resizeObserver = this._register(new dom.DisposableResizeObserver('ChatListWidget.userToggleResize', () => {
			this.state.markResized();
			this.scheduleFrame(targetWindow);
		}, targetWindow));
		this._register(resizeObserver.observe(target));
		this._register(dom.addDisposableListener(target, 'transitionrun', e => {
			if (e.propertyName === 'grid-template-rows') {
				this.state.startTransition();
				this.scheduleFrame(targetWindow);
			}
		}));
		const finishTransition = (e: TransitionEvent) => {
			if (e.propertyName === 'grid-template-rows') {
				this.state.endTransition();
				this.scheduleFrame(targetWindow);
			}
		};
		this._register(dom.addDisposableListener(target, 'transitionend', finishTransition));
		this._register(dom.addDisposableListener(target, 'transitioncancel', finishTransition));

		this.state.start();
		this.scheduleFrame(targetWindow);
	}

	restoreScrollAnchor(): void {
		this.restoreScrollPosition?.();
	}

	cancelScrollRestoration(): void {
		this.restoreScrollPosition = undefined;
	}

	private scheduleFrame(targetWindow: Window): void {
		if (this.pendingFrame.value) {
			return;
		}

		this.pendingFrame.value = dom.scheduleAtNextAnimationFrame(targetWindow, () => {
			this.pendingFrame.clear();
			this.restoreScrollPosition?.();
			this.state.advanceFrame();
			if (this.state.isActive) {
				this.scheduleFrame(targetWindow);
			} else {
				this.onDidSettle();
			}
		});
	}
}

export interface IChatListWidgetOptions {
	/**
	 * Options for the list item renderer.
	 */
	readonly rendererOptions?: IChatListItemRendererOptions;

	/** Keeps persistent working progress visible when its inline position leaves the transcript viewport. */
	readonly stickyProgress?: boolean;

	/**
	 * Default height for list elements.
	 */
	readonly defaultElementHeight?: number;

	/**
	 * DOM node for overflow widgets (e.g., code editors).
	 */
	readonly overflowWidgetsDomNode?: HTMLElement;

	/**
	 * Optional style overrides for the list.
	 */
	readonly styles?: IChatListWidgetStyles;

	/**
	 * Callback to get the current chat mode.
	 */
	readonly currentChatMode?: () => ChatModeKind;

	/**
	 * View ID for editor options (used in ChatWidget context).
	 */
	readonly viewId?: string;

	/**
	 * Input editor background color key.
	 */
	readonly inputEditorBackground?: string;

	/**
	 * Result editor background color key.
	 */
	readonly resultEditorBackground?: string;

	/**
	 * Optional filter for the tree.
	 */
	readonly filter?: ITreeFilter<ChatTreeItem, FuzzyScore>;

	/**
	 * Initial view model.
	 */
	readonly viewModel?: IChatViewModel;

	/**
	 * Optional pre-created editor options.
	 * If provided, these will be used instead of creating new ones.
	 */
	readonly editorOptions?: ChatEditorOptions;

	/**
	 * The chat location (for rerun requests).
	 */
	readonly location?: ChatAgentLocation;

	/**
	 * Callback to get the selected language model request options (for rerun requests).
	 */
	readonly getSelectedModelRequestOptions?: () => Pick<IChatSendRequestOptions, 'userSelectedModelId' | 'userSelectedModelConfiguration'>;

	/**
	 * Callback to get current mode info (for rerun requests).
	 */
	readonly getCurrentModeInfo?: () => IChatRequestModeInfo | undefined;

	/**
	 * Callback to get the current editing input value.
	 */
	readonly getEditingValue?: () => string | undefined;

	/** The widget whose list this is, which shows the input requests, such as questions, of the chats it renders. */
	readonly getWidget?: () => IChatWidget | undefined;

	/** Scrollable space kept below the last item, for content floating over the list. */
	readonly paddingBottom?: number;

	/** Tab index applied to the transcript tree root. */
	readonly tabIndex?: 0 | -1;

	/** The device pixel ratio the list is shown at. Defaults to that of the window of the list. */
	readonly pixelRatio?: IPixelRatioMonitor;
}

interface IChatListRenderedState {
	readonly viewModel: IChatViewModel;
	readonly items: readonly ChatTreeItem[];
	/** Diff identities computed by the refresh, keyed by element. */
	readonly diffIds: ReadonlyMap<ChatTreeItem, string>;
	readonly consecutiveRequestIds: ReadonlySet<string>;
	readonly editing: IChatRequestViewModel | undefined;
	readonly visibleChangeCount: number;
	readonly settingChangeCounter: number;
}

/**
 * A reusable widget that encapsulates chat list/tree rendering.
 * This can be used in various contexts such as the main chat widget,
 * hover previews, etc.
 */
export class ChatListWidget extends Disposable {

	//#region Events

	private readonly _onDidScroll = this._register(new Emitter<ScrollEvent>());
	readonly onDidScroll: Event<ScrollEvent> = this._onDidScroll.event;

	private readonly _onDidChangeContentHeight = this._register(new Emitter<void>());
	readonly onDidChangeContentHeight: Event<void> = this._onDidChangeContentHeight.event;

	private readonly _onDidClickFollowup = this._register(new Emitter<IChatFollowup>());
	readonly onDidClickFollowup: Event<IChatFollowup> = this._onDidClickFollowup.event;

	private readonly _onDidFocus = this._register(new Emitter<void>());
	readonly onDidFocus: Event<void> = this._onDidFocus.event;

	private readonly _onDidChangeItemHeight = this._register(new Emitter<{ element: ChatTreeItem; height: number }>());
	/** Event fired when an item's height changes. Used for dynamic layout mode. */
	readonly onDidChangeItemHeight: Event<{ element: ChatTreeItem; height: number }> = this._onDidChangeItemHeight.event;

	/**
	 * Event fired when a request item is clicked.
	 */
	get onDidClickRequest(): Event<IChatListItemTemplate> {
		return this._renderer.onDidClickRequest;
	}

	/**
	 * Event fired when an item is re-rendered.
	 */
	get onDidRerender(): Event<IChatListItemTemplate> {
		return this._renderer.onDidRerender;
	}

	/**
	 * Event fired when a template is disposed.
	 */
	get onDidDispose(): Event<IChatListItemTemplate> {
		return this._renderer.onDidDispose;
	}

	/**
	 * Event fired when focus moves outside the editing area.
	 */
	get onDidFocusOutside(): Event<void> {
		return this._renderer.onDidFocusOutside;
	}

	//#endregion

	//#region Private fields

	private readonly _tree: WorkbenchObjectTree<ChatTreeItem, FuzzyScore>;
	private readonly _delegate: ChatListDelegate;
	private readonly _renderer: ChatListItemRenderer;

	private _viewModel: IChatViewModel | undefined;
	private readonly _historyNavigationFrame = this._register(new MutableDisposable());
	private _loadingHistoryFor: IChatViewModel | undefined;
	private _visible = true;
	private _lastItem: ChatTreeItem | undefined;
	/** What the last full {@link refresh} rendered, so response-only updates can skip diffing the whole transcript. */
	private _renderedState: IChatListRenderedState | undefined;
	private _mostRecentlyFocusedItemIndex: number = -1;
	private _scrollLock: boolean = true;
	private _autoScrollHolds = new AutoScrollHolds();
	private _settingChangeCounter: number = 0;
	private _visibleChangeCount: number = 0;
	private readonly _userToggleResizeTrackers = this._register(new DisposableMap<ChatTreeItem, UserToggleResizeTracker>());

	private readonly _container: HTMLElement;
	private _overlayClippingContainer: HTMLElement | undefined;
	private readonly _scrollDownButton: Button;
	private readonly _workingProgressContainer: HTMLElement | undefined;
	private readonly _stickyProgressLayout = this._register(new MutableDisposable<DisposableStore>());
	private readonly _pixelRatio: IPixelRatioMonitor;
	/** How far the rows are moved to be on whole device pixels, see {@link getScrollDevicePixelAlignment}. */
	private _scrollAlignment = 0;
	private readonly _lastItemIdContextKey: IContextKey<string[]>;
	private readonly _lastCompleteResponseIdContextKey: IContextKey<string[]>;
	private _lastCompleteResponseId: string | undefined;

	private readonly _location: ChatAgentLocation | undefined;
	private readonly _getSelectedModelRequestOptions: (() => Pick<IChatSendRequestOptions, 'userSelectedModelId' | 'userSelectedModelConfiguration'>) | undefined;
	private readonly _getCurrentModeInfo: (() => IChatRequestModeInfo | undefined) | undefined;
	private readonly _useTreeHierarchy: boolean;
	/** Scrollable space kept below the last item, see {@link IChatListWidgetOptions.paddingBottom}. */
	private _paddingBottom: number;
	private _effectivePaddingBottom: number;
	private _scrollHeightReservation: { response: IChatResponseViewModel; height: number } | undefined;
	private readonly _pendingScrollHeightRelease = this._register(new MutableDisposable<IDisposable>());
	/**
	 * Positions the scroll-down button once before the next paint. While a response streams, the
	 * button can be shown and hidden many times per frame as the content grows past the bottom and
	 * is revealed again, and each positioning reads layout.
	 */
	private readonly _scrollDownButtonPositionScheduler: dom.AnimationFrameScheduler;

	//#endregion

	//#region Properties

	get domNode(): HTMLElement {
		return this._container;
	}

	get scrollDownButtonDomNode(): HTMLElement {
		return this._scrollDownButton.element;
	}

	get stickyScrollDomNode(): HTMLElement | undefined {
		return this._tree.stickyScrollDomNode;
	}

	get onDidChangeStickyScrollDomNode(): Event<HTMLElement | undefined> {
		return this._tree.onDidChangeStickyScrollDomNode;
	}

	get scrollTop(): number {
		return this._tree.scrollTop;
	}

	set scrollTop(value: number) {
		this._tree.scrollTop = value;
	}

	get scrollHeight(): number {
		return this._tree.scrollHeight;
	}

	get renderHeight(): number {
		return this._tree.renderHeight;
	}

	get contentHeight(): number {
		return this._tree.contentHeight;
	}

	/**
	 * Whether the list is scrolled to the bottom.
	 */
	get isScrolledToBottom(): boolean {
		return this._tree.scrollTop + this._tree.renderHeight >= this._tree.scrollHeight - 2;
	}

	/**
	 * The last item in the list.
	 */
	get lastItem(): ChatTreeItem | undefined {
		return this._lastItem;
	}

	/**
	 * The bottom-most item intersecting the viewport, or `undefined` when the list is empty.
	 * Reads the layout height model, so it resolves independently of which rows are mounted.
	 */
	get lastVisibleItem(): ChatTreeItem | undefined {
		const items = this._viewModel?.getItems();
		if (!items?.length) {
			return undefined;
		}
		const viewportBottom = this._tree.scrollTop + this._tree.renderHeight;
		// Walking back from the end settles in a step or two for the common case of a
		// transcript sitting at the bottom.
		for (let index = items.length - 1; index >= 0; index--) {
			const top = this.getElementTop(items[index]);
			if (top !== undefined && top <= viewportBottom) {
				return items[index];
			}
		}
		return items[0];
	}



	//#endregion

	constructor(
		container: HTMLElement,
		options: IChatListWidgetOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IChatService private readonly chatService: IChatService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatAccessibilityService private readonly chatAccessibilityService: IChatAccessibilityService,
		@IFileService private readonly fileService: IFileService,
		@IEditorResolverService private readonly editorResolverService: IEditorResolverService,
		@IMenuService private readonly menuService: IMenuService,
	) {
		super();

		this._viewModel = options.viewModel;
		this._location = options.location;
		this._getSelectedModelRequestOptions = options.getSelectedModelRequestOptions;
		this._getCurrentModeInfo = options.getCurrentModeInfo;
		this._useTreeHierarchy = !options.filter;
		this._paddingBottom = options.paddingBottom ?? 0;
		this._effectivePaddingBottom = this._paddingBottom;
		this._lastItemIdContextKey = ChatContextKeys.lastItemId.bindTo(this.contextKeyService);
		this._lastCompleteResponseIdContextKey = ChatContextKeys.lastCompleteResponseId.bindTo(this.contextKeyService);
		this._container = container;
		this._scrollDownButtonPositionScheduler = this._register(new dom.AnimationFrameScheduler(this._container, () => this.updateScrollDownButtonPosition()));

		// Toggle link-style for inline reference widgets based on configuration (single listener for all widgets)
		const updateInlineReferencesStyle = () => {
			const style = this.configurationService.getValue<string>(ChatConfiguration.InlineReferencesStyle);
			this._container.classList.toggle('chat-inline-references-link-style', style === 'link');
		};
		updateInlineReferencesStyle();
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.InlineReferencesStyle)) {
				updateInlineReferencesStyle();
			}
		}));

		const scopedInstantiationService = this._register(this.instantiationService.createChild(
			new ServiceCollection([IContextKeyService, this.contextKeyService])
		));

		// Create overflow widgets container
		const overflowWidgetsContainer = options.overflowWidgetsDomNode ?? document.createElement('div');
		if (!options.overflowWidgetsDomNode) {
			overflowWidgetsContainer.classList.add('chat-overflow-widget-container', 'monaco-editor');
			this._container.append(overflowWidgetsContainer);
			this._register(toDisposable(() => overflowWidgetsContainer.remove()));
		}

		// Create editor options (use provided or create new)
		const editorOptions = options.editorOptions ?? this._register(scopedInstantiationService.createInstance(
			ChatEditorOptions,
			options.viewId,
			'foreground',
			options.inputEditorBackground ?? 'chat.requestEditor.background',
			options.resultEditorBackground ?? 'chat.responseEditor.background'
		));

		// Create delegate
		this._delegate = scopedInstantiationService.createInstance(
			ChatListDelegate,
			options.defaultElementHeight ?? 200
		);

		// Create renderer delegate
		const rendererDelegate: IChatRendererDelegate = {
			getListLength: () => this._tree.getListRenderCount(null),
			getLastCompleteResponseId: () => this._lastCompleteResponseId,
			onDidScroll: this.onDidScroll,
			container: this._container,
			getOverlayClippingContainer: () => this.getOverlayClippingContainer(),
			currentChatMode: options.currentChatMode ?? (() => ChatModeKind.Ask),
			isStickyScrollEnabled: () => this.isTreeStickyScrollEnabled(),
			isScrolledToBottom: () => this.isScrolledToBottom,
			refreshStickyScroll: () => this._tree.refreshStickyScroll(),
			stickyScrollTopPadding: CHAT_STICKY_SCROLL_TOP_PADDING,
			getEditingValue: options.getEditingValue,
			getWidget: options.getWidget,
			preserveScrollPosition: target => this.preserveScrollPosition(target),
			onDidFinishProgressCollapse: () => this.updateBottomPadding(),
		};

		// Create renderer
		this._renderer = this._register(scopedInstantiationService.createInstance(
			ChatListItemRenderer,
			editorOptions,
			options.rendererOptions ?? {},
			rendererDelegate,
			overflowWidgetsContainer,
			this._viewModel,
		));

		// Wire up renderer events
		this._register(this._renderer.onDidClickFollowup(item => {
			this._onDidClickFollowup.fire(item);
		}));

		this._register(this._renderer.onDidChangeItemHeight(e => {
			this._updateElementHeight(e.element, e.height);
			this._onDidChangeItemHeight.fire(e);
		}));

		// Handle rerun with agent or command detection internally
		this._register(this._renderer.onDidClickRerunWithAgentOrCommandDetection(e => {
			const request = this.chatService.getSession(e.sessionResource)?.getRequests().find(candidate => candidate.id === e.requestId);
			if (request) {
				const sendOptions: IChatSendRequestOptions = {
					noCommandDetection: true,
					attempt: request.attempt + 1,
					location: this._location,
					...this._getSelectedModelRequestOptions?.(),
					modeInfo: this._getCurrentModeInfo?.(),
				};
				this.chatAccessibilityService.acceptRequest(e.sessionResource);
				this.chatService.resendRequest(request, sendOptions).catch(e => this.logService.error('FAILED to rerun request', e));
			}
		}));

		// Create drag-and-drop controller for reordering pending requests
		this._renderer.pendingDragController = this._register(
			scopedInstantiationService.createInstance(ChatPendingDragController, this._container, () => this._viewModel)
		);

		// Create tree
		const styles = options.styles ?? {};
		this._tree = this._register(scopedInstantiationService.createInstance(
			WorkbenchObjectTree<ChatTreeItem, FuzzyScore>,
			'ChatList',
			this._container,
			this._delegate,
			[this._renderer],
			{
				identityProvider: { getId: (e: ChatTreeItem) => e.id },
				horizontalScrolling: false,
				alwaysConsumeMouseWheel: false,
				supportDynamicHeights: true,
				paddingBottom: this._paddingBottom,
				hideTwistiesOfChildlessElements: true,
				enableStickyScroll: this.isTreeStickyScrollEnabled(),
				stickyScrollMaxItemCount: 1,
				stickyScrollMaxNodeHeight: 150,
				stickyScrollNodeSourceRangeProvider: (element, defaultRange) => this._renderer.getStickyScrollSourceRange(element, defaultRange),
				indent: 0,
				expandOnDoubleClick: false,
				expandOnlyOnTwistieClick: true,
				allowNonCollapsibleParents: true,
				renderIndentGuides: RenderIndentGuides.None,
				findWidgetEnabled: false,
				accessibilityProvider: this.instantiationService.createInstance(ChatAccessibilityProvider, () => this._renderer.responseIdentity),
				keyboardNavigationLabelProvider: {
					getKeyboardNavigationLabel: (e: ChatTreeItem) =>
						isRequestVM(e) ? e.message : isResponseVM(e) ? e.response.value : ''
				},
				setRowLineHeight: false,
				scrollToActiveElement: true,
				filter: options.filter,
				overrideStyles: {
					listFocusBackground: styles.listBackground,
					listInactiveFocusBackground: styles.listBackground,
					listActiveSelectionBackground: styles.listBackground,
					listFocusAndSelectionBackground: styles.listBackground,
					listInactiveSelectionBackground: styles.listBackground,
					listHoverBackground: styles.listBackground,
					listBackground: styles.listBackground,
					listFocusForeground: styles.listForeground,
					listHoverForeground: styles.listForeground,
					listInactiveFocusForeground: styles.listForeground,
					listInactiveSelectionForeground: styles.listForeground,
					listActiveSelectionForeground: styles.listForeground,
					listFocusAndSelectionForeground: styles.listForeground,
					listActiveSelectionIconForeground: undefined,
					listInactiveSelectionIconForeground: undefined,
					treeStickyScrollBackground: styles.listBackground,
					treeStickyScrollBorder: undefined,
					treeStickyScrollShadow: styles.listShadow,
				}
			}
		));
		if (options.stickyProgress) {
			const progress = this._workingProgressContainer = dom.append(this._container, dom.$('.chat-sticky-progress.interactive-item-container.chat-persistent-progress.hidden'));
			this._register(toDisposable(() => progress.remove()));
			this._renderer.setWorkingProgressContainer(progress, (response, anchor) => {
				if (!this._visible || this._tree.renderHeight <= 0 || !progress.isConnected || !this._tree.hasElement(response)) {
					return false;
				}
				const viewport = this._tree.getHTMLElement().getBoundingClientRect();
				const stickyHeader = this._tree.stickyScrollDomNode?.getBoundingClientRect();
				const top = stickyHeader?.height ? Math.max(viewport.top, stickyHeader.bottom) : viewport.top;
				const bottom = Math.min(viewport.bottom, progress.getBoundingClientRect().bottom);
				if (bottom <= viewport.top) {
					return false;
				}
				if (anchor) {
					const bounds = anchor.getBoundingClientRect();
					return bounds.bottom > bottom || bounds.top < top;
				}
				const responseTop = this._tree.getElementTop(response);
				if (responseTop === undefined) {
					return false;
				}
				const responseBottom = responseTop + (response.currentRenderedHeight ?? this._delegate.getHeight(response)) - this._tree.scrollTop + viewport.top;
				return responseBottom > bottom || responseBottom <= top;
			});
		}
		if (options.tabIndex !== undefined) {
			this._tree.getHTMLElement().tabIndex = options.tabIndex;
		}

		// Create scroll-down button
		const scrollToBottomLabel = localize('chat.scrollToLatest', "Scroll to Latest");
		const scrollToBottomBackground = asCssVariable(editorWidgetBackground);
		this._scrollDownButton = this._register(new Button(this._container, {
			...defaultButtonStyles,
			title: scrollToBottomLabel,
			ariaLabel: scrollToBottomLabel,
			buttonBackground: scrollToBottomBackground,
			buttonForeground: asCssVariable(iconForeground),
			buttonHoverBackground: scrollToBottomBackground,
			buttonBorder: asCssVariableWithDefault(editorWidgetBorder, 'transparent'),
			supportIcons: true,
		}));
		this._scrollDownButton.element.classList.add('chat-scroll-down');
		this._scrollDownButton.label = `$(${chatScrollToLatestIcon.id})`;
		for (const child of this._scrollDownButton.element.children) {
			if (child.classList.contains('codicon')) {
				child.setAttribute('aria-hidden', 'true');
			}
		}
		this._scrollDownButton.element.style.display = 'none'; // Hidden by default

		this._register(this._scrollDownButton.onDidClick(() => {
			this.cancelUserToggleScrollRestoration();
			this.setScrollLock(true);
			this.scrollToEnd();
		}));

		// Wire up tree events

		this._pixelRatio = options.pixelRatio ?? PixelRatio.getInstance(dom.getWindow(this._container));
		this._register(this._pixelRatio.onDidChange(() => this.updateScrollAlignment()));

		// Handle content height changes (fires high-level event, internal scroll handling)
		this._register(this._tree.onDidChangeContentHeight(() => {
			this.updateStickyProgress();
			this._onDidChangeContentHeight.fire();
		}));

		this._register(this._tree.onDidFocus(() => {
			this._onDidFocus.fire();
		}));

		// Handle focus changes internally (update mostRecentlyFocusedItemIndex)
		this._register(this._tree.onDidChangeFocus(() => {
			const focused = this.getFocus();
			if (focused && focused.length > 0) {
				const focusedItem = focused[0];
				const items = this.getItems();
				const idx = items.findIndex(i => i === focusedItem);
				if (idx !== -1) {
					this._mostRecentlyFocusedItemIndex = idx;
				}
			}
		}));

		// Handle scroll events (fire public event and manage scroll-down button)
		this._register(this._tree.onDidScroll((e) => {
			this._renderer.scheduleStickyProgressUpdate();
			this._onDidScroll.fire(e);
			this.updateScrollDownButtonVisibility();
		}));

		// Set initial at-bottom state (scrollLock defaults to true)
		this.updateScrollDownButtonVisibility();

		this._register(dom.addDisposableListener(this._container, ChatCollapsibleContentPart.userToggleEvent, e => {
			if (!dom.isHTMLElement(e.target)) {
				return;
			}

			const element = this._renderer.getElementFromNode(e.target);
			if (element) {
				this.trackUserToggleResize(element, e.target);
			}
		}));
		this._register(dom.addDisposableListener(this._container, ChatCollapsibleContentPart.keepReaderPlaceEvent, e => {
			const hiding = (e as CustomEvent<{ readonly hiding?: readonly HTMLElement[] }>).detail?.hiding ?? [];
			if (!dom.isHTMLElement(e.target)) {
				return;
			}

			const element = this._renderer.getElementFromNode(e.target);
			if (element) {
				this.keepReaderPlace(element, e.target, hiding);
			}
		}));
		this._register(dom.addDisposableListener(this._tree.getHTMLElement(), dom.EventType.WHEEL, e => {
			this.cancelUserToggleScrollRestoration();
			if (e.deltaY < 0 && !e.ctrlKey && !e.shiftKey) {
				this.scheduleOlderHistory();
			}
		}, { capture: true, passive: true }));
		this._register(dom.addDisposableListener(this._tree.getHTMLElement(), TouchEventType.Change, e => {
			if ((e as GestureEvent).translationY > 0) {
				this.scheduleOlderHistory();
			}
		}, true));
		this._register(dom.addDisposableListener(this._container, dom.EventType.POINTER_DOWN, e => {
			this.cancelUserToggleScrollRestoration();
			if (dom.isHTMLElement(e.target) && e.target.closest('.scrollbar.vertical')) {
				this.scheduleOlderHistory(this.scrollTop);
			}
		}, true));
		this._register(dom.addDisposableListener(this._container, dom.EventType.POINTER_MOVE, e => {
			if (e.buttons === 1 && e.movementY < 0 && dom.isHTMLElement(e.target) && e.target.closest('.scrollbar.vertical')) {
				this.scheduleOlderHistory();
			}
		}, true));
		this._register(dom.addDisposableListener(this._container, dom.EventType.KEY_DOWN, e => {
			const keyCode = new StandardKeyboardEvent(e).keyCode;
			if (e.target === this._tree.getHTMLElement() && (keyCode === KeyCode.UpArrow || keyCode === KeyCode.PageUp || keyCode === KeyCode.Home)) {
				this.scheduleOlderHistory();
			}
			if (keyCode === KeyCode.UpArrow
				|| keyCode === KeyCode.DownArrow
				|| keyCode === KeyCode.PageUp
				|| keyCode === KeyCode.PageDown
				|| keyCode === KeyCode.Home
				|| keyCode === KeyCode.End) {
				this.cancelUserToggleScrollRestoration();
			}
		}, true));

		// Handle context menu internally
		this._register(this._tree.onContextMenu(e => {
			this.handleContextMenu(e);
		}));

		this._register(dom.addDisposableListener(this._container, 'copy', e => this.handleCopy(e)));

		this._register(this.configurationService.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled) || e.affectsConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING)) {
				this._renderer.refreshStickyScrollSourceRanges(true);
				this._tree.updateOptions({ enableStickyScroll: this.isTreeStickyScrollEnabled() });
			}
			if (e.affectsConfiguration(ChatConfiguration.EditRequests)
				|| e.affectsConfiguration(ChatConfiguration.CheckpointsEnabled)
				|| e.affectsConfiguration(ChatConfiguration.RichLinks)
				|| e.affectsConfiguration(ChatConfiguration.HtmlPreviewEnabled)
				|| e.affectsConfiguration(ChatConfiguration.NativeComponentsEnabled)
				|| e.affectsConfiguration(WorkPresentationSettingId)
				|| e.affectsConfiguration(ChatAIDisabledSettingId)
				|| e.affectsConfiguration(ChatConfiguration.ProgressBorder)
				|| e.affectsConfiguration(ChatConfiguration.PersistentProgress)
				|| e.affectsConfiguration(ChatConfiguration.PersistentProgressVerbosity)) {
				this._settingChangeCounter++;
				this.refresh();
			}
		}));
	}

	//#region Internal event handlers

	protected getOverlayClippingContainer(): HTMLElement {
		if (!this._overlayClippingContainer) {
			// Even an empty positioned anchor changes text compositing, so only attach it for overlays.
			const container = this._overlayClippingContainer = dom.append(this._tree.getHTMLElement(), dom.$('.chat-list-overlay-clip'));
			const updateOverlayClip = () => {
				container.style.top = `${this._tree.stickyScrollDomNode?.offsetHeight ?? 0}px`;
			};
			const overlayClipObserver = this._register(new dom.DisposableResizeObserver('ChatListWidget.overlayClip', updateOverlayClip, dom.getWindow(this._container)));
			const stickyScrollObservation = this._register(new MutableDisposable<IDisposable>());
			const observeStickyScroll = (node: HTMLElement | undefined) => {
				stickyScrollObservation.value = node ? overlayClipObserver.observe(node) : undefined;
				updateOverlayClip();
			};
			this._register(this._tree.onDidChangeStickyScrollDomNode(observeStickyScroll));
			observeStickyScroll(this._tree.stickyScrollDomNode);
		}
		return this._overlayClippingContainer;
	}

	/**
	 * Rewrites the rich-text flavor of a copied selection so links that only resolve here
	 * don't paste as `vscode-file:` targets or local paths. Selections whose links all resolve
	 * elsewhere are left to the browser, which keeps the styling other apps rely on.
	 */
	private handleCopy(e: ClipboardEvent): void {
		const selection = dom.getWindow(this._container).getSelection();
		if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !e.clipboardData) {
			return;
		}

		// Cloning a range never yields the anchors around it, so ask the selection what it
		// touches: otherwise a selection inside a link looks clean while the browser still
		// copies the enclosing anchor.
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const touched = Array.from(this._container.querySelectorAll('a, img'))
			.filter(element => selection.containsNode(element, true));
		if (!touched.length) {
			return;
		}

		const ranges: Range[] = [];
		for (let i = 0; i < selection.rangeCount; i++) {
			const range = selection.getRangeAt(i);
			if (!dom.isAncestor(range.commonAncestorContainer, this._container)) {
				return;
			}
			ranges.push(range);
		}

		const fragments = ranges.map(range => cloneVisibleSelection(range, this._container));
		if (!fragments.map(fragment => sanitizeChatClipboardFragment(fragment)).some(Boolean)) {
			return;
		}

		const holder = dom.$('div');
		for (const fragment of fragments) {
			holder.appendChild(fragment);
		}

		e.clipboardData.setData(Mimes.text, selection.toString());
		e.clipboardData.setData(Mimes.html, holder.innerHTML);
		e.preventDefault();
	}

	/**
	 * Update scroll-down button visibility based on scroll position and scroll lock.
	 */
	private updateScrollDownButtonVisibility(): void {
		const isScrolledToBottom = this.isScrolledToBottom;
		const { showButton, atBottom } = computeScrollDownState(isScrolledToBottom, this._scrollLock);
		const button = this._scrollDownButton.element;
		const wasShown = button.style.display !== 'none';
		// Use an explicit `flex` (the `.monaco-button` default) rather than '' when showing: the
		// stylesheet applies `display: none` to `.interactive-session .chat-scroll-down`, so clearing
		// the inline style would let that rule win and keep the button hidden.
		button.style.display = showButton ? 'flex' : 'none';
		this._container.classList.toggle('chat-list-at-bottom', atBottom);
		this._container.classList.toggle('chat-list-scrolled-to-bottom', isScrolledToBottom);
		this.updateScrollAlignment();
		// Scrolling cannot move the progress row; layout and its resize observer reposition a shown button.
		if (showButton !== wasShown) {
			this._scrollDownButtonPositionScheduler.schedule();
		}
	}

	/**
	 * Keeps the rows on whole device pixels while the list is scrolled to the bottom, where progress
	 * holds its place as the response grows above it. The stylesheet moves the rows by the alignment,
	 * and the progress back by as much.
	 */
	private updateScrollAlignment(): void {
		const alignment = this.isScrolledToBottom ? getScrollDevicePixelAlignment(this._tree.scrollTop, this._pixelRatio.value) : 0;
		if (alignment === this._scrollAlignment) {
			return;
		}
		this._scrollAlignment = alignment;
		if (alignment) {
			this._tree.getHTMLElement().style.setProperty('--chat-list-scroll-alignment', `${alignment}px`);
		} else {
			this._tree.getHTMLElement().style.removeProperty('--chat-list-scroll-alignment');
		}
		this._renderer.setWorkingProgressScrollAlignment(alignment);
	}

	/**
	 * The top of content in the rows at the scroll position alone, without the alignment of the rows to
	 * device pixels. Scroll positions are computed from it, and are whole CSS pixels.
	 */
	private getScrolledTop(element: HTMLElement): number {
		return element.getBoundingClientRect().top - this._scrollAlignment;
	}

	private updateStickyProgress(): void {
		this._renderer.updateStickyProgress();
		this.updateScrollDownButtonPosition();
	}

	/**
	 * Centers the scroll-down button on the sticky progress row, which keeps its slot above the
	 * input even while no progress is shown.
	 */
	private updateScrollDownButtonPosition(): void {
		this._scrollDownButtonPositionScheduler.cancel();
		const button = this._scrollDownButton.element;
		const progress = this._workingProgressContainer;
		let bottom = '';
		if (this._visible && progress?.isConnected && button.style.display !== 'none') {
			const bounds = progress.getBoundingClientRect();
			if (bounds.height > 0) {
				const viewport = this._container.getBoundingClientRect();
				const buttonHeight = button.offsetHeight;
				const centeredBottom = viewport.bottom - (bounds.top + bounds.bottom) / 2 - buttonHeight / 2;
				bottom = `${clamp(centeredBottom, 0, Math.max(0, viewport.height - buttonHeight))}px`;
			}
		}
		if (button.style.bottom !== bottom) {
			button.style.bottom = bottom;
		}
	}

	/**
	 * Handle context menu events.
	 */
	private handleContextMenu(e: ITreeContextMenuEvent<ChatTreeItem | null>): void {
		e.browserEvent.preventDefault();
		e.browserEvent.stopPropagation();

		const selected = e.element;
		if (isScheduledRequestVM(selected)) {
			this.contextMenuService.showContextMenu({
				getAnchor: () => e.anchor,
				getActions: () => [...selected.actions],
				getActionsContext: () => this._renderer.getTemplateDataForRequestId(selected.id)?.scheduledRequestAnchor,
			});
			return;
		}

		const targetContext = getChatContextMenuTargetContext(e.browserEvent.target);
		const linkTarget = targetContext.linkTarget;
		let linkUri: URI | undefined;
		if (linkTarget) {
			try {
				linkUri = URI.parse(linkTarget);
			} catch (error) {
				this.logService.debug('Unable to parse chat context menu link', error);
			}
		}
		const hasAvailableEditors = !!linkUri && shouldShowChatLinkOpenWith(linkUri, this.fileService, this.editorResolverService);
		let fileResource = linkUri
			&& linkUri.scheme !== Schemas.http && linkUri.scheme !== Schemas.https
			&& this.fileService.hasProvider(linkUri) ? extractSelection(linkUri).uri : undefined;
		if (fileResource?.query) {
			const params = new URLSearchParams(fileResource.query);
			if (params.has('vscodeLinkType')) {
				params.delete('vscodeLinkType');
				fileResource = fileResource.with({ query: params.toString() });
			}
		}
		const selection = resolveResponseSelection({ domNode: this._container, getElementFromNode: node => this.getElementFromNode(node) });
		const responseSelection = selection?.response === selected ? selection : undefined;

		const scopedContextKeyService = this.contextKeyService.createOverlay([
			[ChatContextKeys.isResponse.key, isResponseVM(selected)],
			[ChatContextKeys.responseIsFiltered.key, isResponseVM(selected) && !!selected.errorDetails?.responseIsFiltered],
			[ChatContextKeys.isKatexMathElement.key, targetContext.isKatexElement],
			[ChatContextKeys.contextMenuIsBackground.key, targetContext.isBackground],
			[ChatContextKeys.contextMenuHasLink.key, !!linkTarget],
			[ChatContextKeys.contextMenuHasAvailableEditors.key, hasAvailableEditors],
			[ChatContextKeys.contextMenuHasResponseSelection.key, !!responseSelection],
			[ResourceContextKey.Scheme.key, fileResource?.scheme],
			[ResourceContextKey.HasResource.key, !!fileResource],
			[ResourceContextKey.IsFileSystemResource.key, !!fileResource],
			[ExplorerFolderContext.key, !!fileResource?.path.endsWith('/')],
		]);
		const actionContext: IChatContextMenuActionContext = {
			$chatContextMenu: true,
			item: selected,
			linkTarget,
			responseSelection,
		};
		this.contextMenuService.showContextMenu({
			contextKeyService: scopedContextKeyService,
			getAnchor: () => e.anchor,
			getActionsContext: () => actionContext,
			getActions: () => {
				const groups = new Map(this.menuService.getMenuActions(MenuId.ChatContext, scopedContextKeyService, { shouldForwardArgs: true }));
				if (fileResource) {
					for (const [group, actions] of this.menuService.getMenuActions(MenuId.ChatInlineResourceAnchorContext, scopedContextKeyService, { arg: fileResource })) {
						groups.set(group, [...(groups.get(group) ?? []), ...actions]);
					}
				}
				const sortedGroups = [...groups].sort(([a], [b]) => a === b ? 0 : a === 'navigation' ? -1 : b === 'navigation' ? 1 : compare(a, b));
				return getFlatContextMenuActions(sortedGroups);
			},
		});
	}

	//#endregion

	//#region ViewModel methods

	/**
	 * Set the view model for the list to render.
	 */
	setViewModel(viewModel: IChatViewModel | undefined): void {
		if (this._viewModel !== viewModel) {
			this.clearScrollHeightReservation();
			this._historyNavigationFrame.clear();
			this._loadingHistoryFor = undefined;
		}
		this._viewModel = viewModel;
		this._renderedState = undefined;
		this._renderer.updateViewModel(viewModel);
	}

	/**
	 * Refresh the list from the current view model.
	 * Uses internal state for diff identity calculation.
	 *
	 * @param changes The view model changes that caused this refresh, when known. If they only
	 * report changed responses and the list of items is unchanged, only those responses are
	 * diffed instead of the whole transcript.
	 */
	refresh(changes?: readonly IChatViewModelChangeEvent[]): void {
		if (!this._viewModel) {
			this._tree.setChildren(null, []);
			this._lastItem = undefined;
			this._renderedState = undefined;
			this._lastItemIdContextKey.set([]);
			this._lastCompleteResponseId = undefined;
			this._lastCompleteResponseIdContextKey.set([]);
			return;
		}

		const items = this._viewModel.getItems();
		// A response completes without changing the items, so update this before only the changed responses are refreshed.
		// When it moves to another response, both rows re-render for their toolbar's visibility.
		const lastCompleteResponseId = items.findLast(item => isResponseVM(item) && showsResponseToolbar(item))?.id;
		const lastCompleteResponseChanged = lastCompleteResponseId !== this._lastCompleteResponseId;
		this._lastCompleteResponseId = lastCompleteResponseId;
		this._lastCompleteResponseIdContextKey.set(lastCompleteResponseId ? [lastCompleteResponseId] : []);
		if (changes?.length && !lastCompleteResponseChanged && this.refreshChangedResponses(this._viewModel, items, changes)) {
			return;
		}

		const consecutiveRequestIds = new Set(items.flatMap((item, index) => isRequestVM(item) && isRequestVM(items[index - 1]) ? [item.id] : []));
		this._lastItem = items.at(-1);
		this._lastItemIdContextKey.set(this._lastItem ? [this._lastItem.id] : []);

		const treeItems = this._useTreeHierarchy
			? this.createRequestTreeItems(items)
			: items.map(item => ({ element: item, collapsed: false, collapsible: false }));

		const editing = this._viewModel.editing;
		const diffIds = new Map<ChatTreeItem, string>();
		const previousFirst = this._renderedState?.items[0];
		const anchor = previousFirst && items[0] !== previousFirst && items.includes(previousFirst) ? this.getScrollAnchor() : undefined;

		const updateTree = () => {
			this._tree.setChildren(null, treeItems, {
				diffDepth: 1,
				diffIdentityProvider: {
					getId: element => {
						let id = diffIds.get(element);
						if (id === undefined) {
							id = this.getDiffIdentity(element, editing, consecutiveRequestIds);
							diffIds.set(element, id);
						}
						return id;
					},
				}
			});
		};
		if (anchor) {
			updateTree();
			this.revealScrollAnchor(anchor);
		} else {
			this._withPersistedAutoScroll(updateTree);
		}

		this._renderedState = {
			viewModel: this._viewModel,
			items,
			diffIds,
			consecutiveRequestIds,
			editing,
			visibleChangeCount: this._visibleChangeCount,
			settingChangeCounter: this._settingChangeCounter,
		};
	}

	/**
	 * Re-diffs only the responses reported by {@link changes}, under their requests, when nothing
	 * else that feeds the diff identity changed since the last full refresh. Returns `false`
	 * when a full refresh is needed.
	 */
	private refreshChangedResponses(viewModel: IChatViewModel, items: readonly ChatTreeItem[], changes: readonly IChatViewModelChangeEvent[]): boolean {
		const rendered = this._renderedState;
		if (!this._useTreeHierarchy || !rendered || rendered.viewModel !== viewModel
			|| rendered.editing !== viewModel.editing
			|| rendered.visibleChangeCount !== this._visibleChangeCount
			|| rendered.settingChangeCounter !== this._settingChangeCounter
			|| !equals(rendered.items, items)) {
			return false;
		}

		const requests = new Set<IChatRequestViewModel>();
		for (const change of changes) {
			if (change?.kind !== 'changeResponse' || !this._tree.hasElement(change.response)) {
				return false;
			}
			const request = this._tree.getParentElement(change.response);
			if (!isRequestVM(request)) {
				return false;
			}
			requests.add(request);
		}

		// A response change can also change its request's identity, for example when the response
		// completes or gains content references. The request row is a root node, so diff it fully.
		for (const request of requests) {
			if (rendered.diffIds.get(request) !== this.getDiffIdentity(request, rendered.editing, rendered.consecutiveRequestIds)) {
				return false;
			}
		}

		const diffIdentityProvider = { getId: (element: ChatTreeItem) => this.getDiffIdentity(element, rendered.editing, rendered.consecutiveRequestIds) };
		this._withPersistedAutoScroll(() => {
			for (const request of requests) {
				const children: ITreeElement<ChatTreeItem>[] = [];
				for (let i = items.indexOf(request) + 1; i < items.length && isResponseVM(items[i]); i++) {
					children.push({ element: items[i], collapsed: false, collapsible: false });
				}
				this._tree.setChildren(request, children, { diffIdentityProvider });
			}
		});
		return true;
	}

	/** The diff identity of an element; when it changes, a refresh replaces and re-renders its row. */
	private getDiffIdentity(element: ChatTreeItem, editing: IChatRequestViewModel | undefined, consecutiveRequestIds: ReadonlySet<string>): string {
		const baseId = (isRequestVM(element) || isResponseVM(element) || isScheduledRequestVM(element) || isSuggestedRequestVM(element)) ? element.dataId : element.id;
		const disablement = (isRequestVM(element) || isResponseVM(element)) ? element.shouldBeRemovedOnSend : undefined;
		const isLastItem = element.id === this._lastItem?.id;
		// Per-element editing state: only re-render items whose editing role changed
		const isEditTarget = isRequestVM(element) && editing?.id === element.id;
		const isBlocked = (isRequestVM(element) || isResponseVM(element)) ? element.shouldBeBlocked.get() : false;
		return baseId +
			// If a response is in the process of progressive rendering, we need to ensure that it will
			// be re-rendered so progressive rendering is restarted, even if the model wasn't updated.
			`${isResponseVM(element) && element.renderData ? `_${this._visibleChangeCount}` : ''}` +
			// Re-render once content references are loaded
			(isResponseVM(element) ? `_${element.contentReferences.length}` : '') +
			// Re-render if element becomes hidden due to undo/redo
			`_${disablement ? `${disablement.afterUndoStop || '1'}` : '0'}` +
			// Re-render the request being edited and requests whose blocked state changed
			`_${isEditTarget ? 'edit' : ''}` +
			`_${isBlocked ? 'blocked' : ''}` +
			// Re-render requests when editing starts/stops (for hover button visibility, click handlers)
			(isRequestVM(element) ? `_${editing ? '1' : '0'}` : '') +
			`_${consecutiveRequestIds.has(element.id) ? 'consecutive' : ''}` +
			// Re-render the old and new tail rows when the list grows or shrinks.
			`_${isLastItem ? 'last' : ''}` +
			// Re-render the old and new last complete responses, whose persistent actions keep their toolbars visible.
			`_${element.id === this._lastCompleteResponseId ? 'lastComplete' : ''}` +
			// Re-render all if invoked by setting change
			`_setting${this._settingChangeCounter}` +
			// Rerender request if we got new content references in the response
			// since this may change how we render the corresponding attachments in the request
			(isRequestVM(element) && element.contentReferences ? `_${element.contentReferences?.length}` : '');
	}

	/**
	 * Set scroll lock state.
	 */
	setScrollLock(value: boolean): void {
		this._scrollLock = value;
		this.updateScrollDownButtonVisibility();
	}

	/**
	 * Get scroll lock state.
	 */
	get scrollLock(): boolean {
		return this._scrollLock;
	}

	/**
	 * Set the visible change count (for diff identity).
	 */
	setVisibleChangeCount(value: number): void {
		this._visibleChangeCount = value;
	}

	/**
	 * Scroll to reveal an element if editing.
	 */
	scrollToCurrentItem(currentElement: IChatRequestViewModel): void {
		if (!this._viewModel?.editing || !currentElement) {
			return;
		}
		if (!this._tree.hasElement(currentElement)) {
			return;
		}
		const relativeTop = this._tree.getRelativeTop(currentElement);
		if (relativeTop === null || relativeTop < 0 || relativeTop > 1) {
			this._tree.reveal(currentElement, 0);
		}
	}

	//#endregion

	//#region Tree methods

	/**
	 * Rerender the tree.
	 */
	rerender(): void {
		this._tree.rerender();
		this._renderer.refreshStickyScrollSourceRanges(true);
		this._tree.rerenderStickyScroll();
	}

	private getItems(): ChatTreeItem[] {
		const items: ChatTreeItem[] = [];
		const root = this._tree.getNode(null);
		const collect = (children: Iterable<typeof root>) => {
			for (const child of children) {
				if (child.visible && child.element) {
					items.push(child.element);
				}
				if (!child.collapsed) {
					collect(child.children);
				}
			}
		};
		collect(root.children);
		return items;
	}

	private createRequestTreeItems(items: readonly ChatTreeItem[]): ITreeElement<ChatTreeItem>[] {
		const treeItems: ITreeElement<ChatTreeItem>[] = [];
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (isRequestVM(item)) {
				const children: ITreeElement<ChatTreeItem>[] = [];
				while (i + 1 < items.length && isResponseVM(items[i + 1])) {
					i++;
					children.push({ element: items[i], collapsed: false, collapsible: false });
				}
				treeItems.push({
					element: item,
					collapsed: false,
					collapsible: false,
					children,
				});
			} else {
				treeItems.push({ element: item, collapsed: false, collapsible: false });
			}
		}
		return treeItems;
	}

	private isTreeStickyScrollEnabled(): boolean {
		return this._useTreeHierarchy
			&& this.configurationService.getValue<boolean>(PROMPT_TIMELINE_STICKY_SCROLL_SETTING) === true
			&& this.configurationService.getValue<boolean>(ChatConfiguration.ExperimentalStickyScrollEnabled) === true;
	}


	/**
	 * Delegate scroll events from a mouse wheel event to the tree.
	 */
	delegateScrollFromMouseWheelEvent(event: IMouseWheelEvent): void {
		this.cancelUserToggleScrollRestoration();
		this._tree.delegateScrollFromMouseWheelEvent(event);
		if (event.deltaY < 0 && !event.ctrlKey && !event.shiftKey) {
			this.scheduleOlderHistory();
		}
	}

	private scheduleOlderHistory(beforeScrollbarClick?: number): void {
		const viewModel = this._viewModel;
		if (!viewModel?.model.loadOlderHistory || !this._visible || this._historyNavigationFrame.value || this._loadingHistoryFor === viewModel) {
			return;
		}
		// Check after native list navigation, including gestures at the edge that emit no scroll event.
		this._historyNavigationFrame.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(this._container), async () => {
			this._historyNavigationFrame.clear();
			if (!this._visible || this._viewModel !== viewModel || this.scrollTop > this.renderHeight / 2
				|| (beforeScrollbarClick !== undefined && this.scrollTop >= beforeScrollbarClick)) {
				return;
			}
			this._loadingHistoryFor = viewModel;
			try {
				await viewModel.model.loadOlderHistory?.();
			} catch (error) {
				if (this._viewModel === viewModel && !this._store.isDisposed) {
					this.logService.warn('Failed to load older chat history', error);
					status(localize('chat.olderHistoryFailed', "Could not load earlier messages. Navigate up to retry."));
				}
			} finally {
				if (this._loadingHistoryFor === viewModel) {
					this._loadingHistoryFor = undefined;
				}
			}
		});
	}

	/**
	 * Whether the tree has a specific element.
	 */
	hasElement(element: ChatTreeItem): boolean {
		return this._tree.hasElement(element);
	}

	/**
	 * Update the height of an element.
	 */
	private _updateElementHeight(element: ChatTreeItem, height?: number): void {
		if (this._tree.hasElement(element) && this._visible) {
			// A refresh must reuse the resized height, not the measurement taken before image loading.
			if (height !== undefined) {
				this._delegate.setDynamicHeight(element, height);
			}
			const userToggleResizeTracker = this._userToggleResizeTrackers.get(element);
			if (userToggleResizeTracker) {
				const scrollTop = this._tree.scrollTop;
				const previousContentHeight = this._tree.contentHeight;
				const reservation = this._scrollHeightReservation;
				this._tree.updateElementHeight(element, height);
				if (reservation && this._scrollHeightReservation === reservation && !userToggleResizeTracker.keepsReservation) {
					// Manual collapses must not refill the space reserved by an automatic collapse.
					reservation.height -= Math.max(0, previousContentHeight - this._tree.contentHeight);
				}
				this.updateBottomPadding(scrollTop);
				userToggleResizeTracker.restoreScrollAnchor();
				return;
			}
			this._withPersistedAutoScroll(() => {
				this._tree.updateElementHeight(element, height);
			});
		}
	}

	private preserveScrollPosition(target: HTMLElement): void {
		if (!this._container.contains(target)) {
			return;
		}
		const response = this._renderer.getElementFromNode(target);
		if (!response || !isResponseVM(response) || response.isComplete || response.isCanceled) {
			return;
		}
		const viewport = this._tree.getHTMLElement().getBoundingClientRect();
		const sticky = this._tree.stickyScrollDomNode?.getBoundingClientRect();
		// Leave the normal item gap below the pinned prompt and its shadow.
		const viewportTop = sticky?.height ? Math.max(viewport.top, sticky.bottom + CHAT_COLLAPSE_ANCHOR_PADDING) : viewport.top;
		const bounds = target.getBoundingClientRect();
		if (bounds.top < viewport.bottom && bounds.bottom > viewportTop) {
			const maximumScrollHeight = this._tree.scrollTop + this.getScrolledTop(target) - viewportTop + this._tree.renderHeight;
			this._scrollHeightReservation = { response, height: Math.min(this._tree.scrollHeight, maximumScrollHeight) };
			this._pendingScrollHeightRelease.clear();
		}
	}

	private clearScrollHeightReservation(): void {
		this._scrollHeightReservation = undefined;
		this._pendingScrollHeightRelease.clear();
		this.updateBottomPadding();
	}

	private updateBottomPadding(scrollTop = this._tree.scrollTop): void {
		const reservation = this._scrollHeightReservation;
		if (reservation && !this._tree.hasElement(reservation.response)) {
			this._scrollHeightReservation = undefined;
		} else if (reservation
			&& (reservation.response.isComplete || reservation.response.isCanceled)
			&& !this._renderer.hasPendingProgressContent(reservation.response)
			&& !this._userToggleResizeTrackers.has(reservation.response)
			&& !this._pendingScrollHeightRelease.value) {
			// Measure the flushed content before releasing space; pending collapse content remains off-DOM.
			this._pendingScrollHeightRelease.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(this._container), () => {
				this._pendingScrollHeightRelease.clear();
				if (this._scrollHeightReservation === reservation && !this._renderer.hasPendingProgressContent(reservation.response)) {
					this.clearScrollHeightReservation();
				}
			});
		}
		const minimumScrollHeight = this._scrollHeightReservation?.height ?? 0;
		const paddingBottom = Math.max(this._paddingBottom, Math.min(this._tree.renderHeight, minimumScrollHeight - this._tree.contentHeight));
		if (paddingBottom !== this._effectivePaddingBottom) {
			this._effectivePaddingBottom = paddingBottom;
			if (paddingBottom === this._paddingBottom) {
				this._scrollHeightReservation = undefined;
			}
			this._tree.updateOptions({ paddingBottom });
		}
		if (paddingBottom > this._paddingBottom) {
			// Updating item heights can clamp the scroll position before the reserved space is applied.
			this._tree.scrollTop = Math.min(scrollTop, minimumScrollHeight - this._tree.renderHeight);
		}
	}

	private trackUserToggleResize(element: ChatTreeItem, target: HTMLElement): void {
		if (this._scrollHeightReservation?.response === element) {
			this._pendingScrollHeightRelease.clear();
		}
		const anchorTargetTop = this.isScrolledToBottom ? this.getScrolledTop(target) : undefined;
		const restoreScrollPosition = anchorTargetTop === undefined ? undefined : () => {
			if (target.isConnected) {
				this._tree.scrollTop = getAnchoredScrollTop(this._tree.scrollTop, this.getScrolledTop(target), anchorTargetTop);
			}
		};
		const tracker: UserToggleResizeTracker = new UserToggleResizeTracker(target, restoreScrollPosition, () => {
			if (this._userToggleResizeTrackers.get(element) === tracker) {
				this._userToggleResizeTrackers.deleteAndDispose(element);
				this.updateBottomPadding();
			}
		});
		this._userToggleResizeTrackers.set(element, tracker);
	}

	private cancelUserToggleScrollRestoration(): void {
		for (const tracker of this._userToggleResizeTrackers.values()) {
			tracker.cancelScrollRestoration();
		}
	}

	/**
	 * Keeps the reader's place while a row hides or shows content that follows it: the bottom stays
	 * pinned, or the row at the top of the view stays put. When that row is about to be hidden, the
	 * row hiding it takes its place at the top of the view.
	 */
	private keepReaderPlace(element: ChatTreeItem, row: HTMLElement, hiding: readonly HTMLElement[]): void {
		const container = row.parentElement;
		if (!container || this.isScrolledToBottom) {
			return;
		}
		const viewport = this._tree.getHTMLElement().getBoundingClientRect();
		const sticky = this._tree.stickyScrollDomNode?.getBoundingClientRect();
		const viewportTop = sticky?.height ? Math.max(viewport.top, sticky.bottom) : viewport.top;
		let anchor: HTMLElement | undefined;
		let anchorTop = 0;
		for (const child of container.children) {
			if (!dom.isHTMLElement(child)) {
				continue;
			}
			const bounds = child.getBoundingClientRect();
			if (bounds.height === 0 || bounds.bottom <= viewportTop) {
				continue;
			}
			if (hiding.includes(child)) {
				anchor = row;
				anchorTop = Math.max(viewportTop, row.getBoundingClientRect().top);
			} else {
				anchor = child;
				anchorTop = bounds.top;
			}
			break;
		}
		if (!anchor || anchorTop >= viewport.bottom) {
			return;
		}
		const anchorTargetTop = anchorTop - this._scrollAlignment;
		const isStreaming = isResponseVM(element) && !element.isComplete && !element.isCanceled;
		if (hiding.length && isStreaming) {
			// While the response streams, what follows a closed pass is often shorter than the view, so the scroll height
			// is reserved until the response completes, as for the list's other automatic collapses; otherwise the view
			// would settle elsewhere instead of keeping the reader's row in place.
			const height = this._tree.scrollTop + this.getScrolledTop(anchor) - anchorTargetTop + this._tree.renderHeight;
			if (this._scrollHeightReservation?.response !== element || this._scrollHeightReservation.height < height) {
				this._scrollHeightReservation = { response: element, height };
			}
			this._pendingScrollHeightRelease.clear();
		}
		const target = anchor;
		const tracker: UserToggleResizeTracker = new UserToggleResizeTracker(container, () => {
			if (target.isConnected) {
				this._tree.scrollTop = getAnchoredScrollTop(this._tree.scrollTop, this.getScrolledTop(target), anchorTargetTop);
			}
		}, () => {
			if (this._userToggleResizeTrackers.get(element) === tracker) {
				this._userToggleResizeTrackers.deleteAndDispose(element);
				this.updateBottomPadding();
			}
		}, isStreaming);
		this._userToggleResizeTrackers.set(element, tracker);
	}

	/**
	 * Scroll to reveal an element.
	 */
	reveal(element: ChatTreeItem, relativeTop?: number): void {
		this._tree.reveal(element, relativeTop);
	}

	/**
	 * The top offset of an element in transcript content space (same space as
	 * `scrollTop`/`scrollHeight`), or `undefined` if it is not in the list. Reads
	 * the layout height model, so it also resolves off-screen elements.
	 */
	getElementTop(element: ChatTreeItem): number | undefined {
		if (!this._tree.hasElement(element)) {
			return undefined;
		}
		return this._tree.getElementTop(element);
	}

	/**
	 * The row at the top of the viewport and how far the viewport is scrolled past its top.
	 */
	getScrollAnchor(): IChatScrollAnchor | undefined {
		const items = this.getItems();
		const scrollTop = this._tree.scrollTop;
		// Row tops increase in list order, so the row at the top is the last one that starts at or above the viewport top.
		let anchor: { item: ChatTreeItem; top: number } | undefined;
		for (let low = 0, high = items.length - 1; low <= high;) {
			const middle = (low + high) >> 1;
			const top = this.getElementTop(items[middle]);
			if (top === undefined) {
				return undefined;
			}
			if (top <= scrollTop) {
				anchor = { item: items[middle], top };
				low = middle + 1;
			} else {
				high = middle - 1;
			}
		}
		if (!anchor) {
			return undefined;
		}
		const offset = scrollTop - anchor.top;
		if (isRequestVM(anchor.item)) {
			return { requestId: anchor.item.id, kind: 'request', offset };
		}
		if (isResponseVM(anchor.item)) {
			return { requestId: anchor.item.requestId, kind: 'response', offset };
		}
		return undefined;
	}

	/**
	 * Scrolls the row of a {@link getScrollAnchor scroll anchor} to the top of the viewport, then past its top by
	 * the anchor's offset. Returns `false` when the row is no longer in the list.
	 */
	revealScrollAnchor(anchor: IChatScrollAnchor): boolean {
		const item = this.getItems().find(item => anchor.kind === 'response'
			? isResponseVM(item) && item.requestId === anchor.requestId
			: isRequestVM(item) && item.id === anchor.requestId);
		const top = item && this.getElementTop(item);
		if (!item || top === undefined) {
			return false;
		}
		// Rows above the anchor keep estimated heights until they render, so an offset from the top of the transcript
		// would land elsewhere. Aligning the anchor first renders and measures it without moving it, so the offset into
		// it is exact.
		this._tree.scrollTop = top;
		this._tree.scrollTop = (this.getElementTop(item) ?? top) + anchor.offset;
		return true;
	}

	/**
	 * Get the focused elements.
	 */
	getFocus(): ChatTreeItem[] {
		return this._tree.getFocus().filter((e): e is ChatTreeItem => e !== null);
	}

	/**
	 * Set the focused elements.
	 */
	setFocus(elements: ChatTreeItem[]): void {
		this._tree.setFocus(elements);
	}

	focusItem(item: ChatTreeItem): void {
		if (!this.hasElement(item)) {
			return;
		}
		this._tree.setFocus([item]);
		this._tree.domFocus();
	}

	/**
	 * Focus the last item in the list. Returns the index of the focused item.
	 * @param useMostRecentlyFocusedIndex If true, use the mostRecentlyFocusedIndex if valid
	 */
	focusLastItem(useMostRecentlyFocusedIndex?: boolean): number {
		const items = this.getItems();
		if (items.length === 0) {
			return -1;
		}

		let focusIndex: number;
		if (useMostRecentlyFocusedIndex && this._mostRecentlyFocusedItemIndex >= 0 && this._mostRecentlyFocusedItemIndex < items.length) {
			focusIndex = this._mostRecentlyFocusedItemIndex;
		} else {
			focusIndex = items.length - 1;
		}

		this._tree.setFocus([items[focusIndex]]);
		this._tree.domFocus();
		return focusIndex;
	}

	/**
	 * Scroll the list to reveal the last item.
	 */
	scrollToEnd(): void {
		this.clearScrollHeightReservation();
		this.revealLastItem();
	}

	private revealLastItem(): void {
		// Reveal the tree's actual last visible item rather than the held `_lastItem`. `reveal` reliably
		// scrolls all the way down even while item heights are still settling (see #234089)
		const lastElement = this.getItems().at(-1);
		if (lastElement) {
			const offset = Math.max(lastElement.currentRenderedHeight ?? 0, 1e6);
			this._tree.reveal(lastElement, offset);
			// Revealing can remeasure offscreen rows; include their updated heights and bottom padding.
			this._tree.scrollTop = this._tree.scrollHeight;
		}
	}

	/**
	 * Suppresses auto-scrolling to the bottom until the returned disposable is
	 * disposed. Holds compose, so unrelated features (request editing, an open
	 * text selection) can suppress concurrently without clobbering each other;
	 * auto-scroll resumes only once the last hold is released.
	 */
	acquireAutoScrollHold(): IDisposable {
		return this._autoScrollHolds.acquire();
	}

	/** Whether any {@link acquireAutoScrollHold} hold is currently active. */
	get isAutoScrollHeld(): boolean {
		return this._autoScrollHolds.isHeld;
	}

	private _withPersistedAutoScroll(fn: () => void): void {
		const wasScrolledToBottom = !this.isAutoScrollHeld && this.isScrolledToBottom;
		const scrollTop = this._tree.scrollTop;
		if (wasScrolledToBottom) {
			this._tree.withScrollAnchorAtBottom(fn);
		} else {
			fn();
		}
		this.updateBottomPadding(scrollTop);
		if (wasScrolledToBottom) {
			this.revealLastItem();
		}
	}

	/**
	 * Focus the list.
	 */
	focus(): void {
		this._tree.domFocus();
	}

	/**
	 * Get the DOM focus state.
	 */
	isDOMFocused(): boolean {
		return this._tree.isDOMFocused();
	}

	//#endregion

	//#region Renderer methods

	/**
	 * Get code block info for a response.
	 */
	getCodeBlockInfosForResponse(response: IChatResponseViewModel): IChatCodeBlockInfo[] {
		return this._renderer.getCodeBlockInfosForResponse(response);
	}

	/**
	 * Get code block info by URI.
	 */
	getCodeBlockInfoForEditor(uri: URI): IChatCodeBlockInfo | undefined {
		return this._renderer.getCodeBlockInfoForEditor(uri);
	}

	/**
	 * Get file tree info for a response.
	 */
	getFileTreeInfosForResponse(response: IChatResponseViewModel): IChatFileTreeInfo[] {
		return this._renderer.getFileTreeInfosForResponse(response);
	}

	/**
	 * Get the last focused file tree for a response.
	 */
	getLastFocusedFileTreeForResponse(response: IChatResponseViewModel): IChatFileTreeInfo | undefined {
		return this._renderer.getLastFocusedFileTreeForResponse(response);
	}

	/**
	 * Get editors currently in use.
	 */
	editorsInUse(): Iterable<CodeBlockPart> {
		return this._renderer.editorsInUse();
	}



	/**
	 * Get template data for a request ID.
	 */
	getTemplateDataForRequestId(requestId: string | undefined): IChatListItemTemplate | undefined {
		if (!requestId) {
			return undefined;
		}
		return this._renderer.getTemplateDataForRequestId(requestId);
	}

	/**
	 * Returns the currently rendered chat item containing the node.
	 */
	getElementFromNode(node: HTMLElement): ChatTreeItem | undefined {
		return this._renderer.getElementFromNode(node);
	}

	/**
	 * Update renderer options.
	 */
	updateRendererOptions(options: IChatListItemRendererOptions): void {
		this._renderer.updateOptions(options);
		if (Object.hasOwn(options, 'firstRequestSummary')) {
			const request = this._viewModel?.getItems().find(isRequestVM);
			if (request && this._tree.hasElement(request)) {
				this._tree.rerender(request);
			}
		}
	}

	setStickyProgressContainer(container: HTMLElement): void {
		const progress = this._workingProgressContainer;
		if (!progress || progress.parentElement === container) {
			return;
		}
		const activeElement = dom.getActiveElement();
		const focusedElement = dom.isHTMLElement(activeElement) && progress.contains(activeElement) ? activeElement : undefined;
		container.prepend(progress);
		if (focusedElement) {
			focusedElement.focus({ preventScroll: true });
		}
		const store = new DisposableStore();
		this._stickyProgressLayout.value = store;
		const observer = store.add(new dom.DisposableResizeObserver('ChatListWidget.stickyProgress', () => this.updateStickyProgress(), dom.getWindow(container)));
		store.add(observer.observe(container));
		store.add(observer.observe(progress));
		this.updateStickyProgress();
	}

	setPaddingBottom(paddingBottom: number): void {
		const value = Math.max(0, paddingBottom);
		if (value === this._paddingBottom) {
			return;
		}
		const wasScrolledToBottom = this.isScrolledToBottom;
		this._paddingBottom = value;
		this.updateBottomPadding();
		this.updateStickyProgress();
		if (wasScrolledToBottom) {
			this.revealLastItem();
		}
	}

	/**
	 * Update the list/tree color overrides, including the sticky-scroll surface.
	 */
	setStyles(styles: IChatListWidgetStyles): void {
		this._tree.updateOptions({
			overrideStyles: {
				listFocusBackground: styles.listBackground,
				listInactiveFocusBackground: styles.listBackground,
				listActiveSelectionBackground: styles.listBackground,
				listFocusAndSelectionBackground: styles.listBackground,
				listInactiveSelectionBackground: styles.listBackground,
				listHoverBackground: styles.listBackground,
				listBackground: styles.listBackground,
				listFocusForeground: styles.listForeground,
				listHoverForeground: styles.listForeground,
				listInactiveFocusForeground: styles.listForeground,
				listInactiveSelectionForeground: styles.listForeground,
				listActiveSelectionForeground: styles.listForeground,
				listFocusAndSelectionForeground: styles.listForeground,
				listActiveSelectionIconForeground: undefined,
				listInactiveSelectionIconForeground: undefined,
				treeStickyScrollBackground: styles.listBackground,
				treeStickyScrollBorder: undefined,
				treeStickyScrollShadow: styles.listShadow,
			}
		});
	}

	/**
	 * Set the visibility of the list.
	 */
	setVisible(visible: boolean): void {
		this._visible = visible;
		this._renderer.setVisible(visible);
		this.updateStickyProgress();
	}

	/**
	 * Layout the list.
	 */
	layout(height: number, width: number): void {
		this._tree.layout(height, width);
		this._renderer.layout(width ?? this._container.clientWidth);
		this.updateBottomPadding();
		this.updateStickyProgress();
		this._tree.refreshStickyScroll();
	}

	//#endregion

}
