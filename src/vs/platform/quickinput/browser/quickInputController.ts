/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../base/browser/dom.js';
import * as domStylesheetsJs from '../../../base/browser/domStylesheets.js';
import { ToolBar } from '../../../base/browser/ui/toolbar/toolbar.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { CountBadge } from '../../../base/browser/ui/countBadge/countBadge.js';
import { ProgressBar } from '../../../base/browser/ui/progressbar/progressbar.js';
import { disposableTimeout, Sequencer } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, dispose, toDisposable } from '../../../base/common/lifecycle.js';
import Severity from '../../../base/common/severity.js';
import { isString } from '../../../base/common/types.js';
import { isModifierKey } from '../../../base/common/keyCodes.js';
import { localize } from '../../../nls.js';
import { IInputBox, IInputOptions, IKeyMods, IPickOptions, IQuickInput, IQuickInputButton, IQuickNavigateConfiguration, IQuickPick, IQuickPickItem, IQuickWidget, QuickInputHideReason, QuickPickInput, QuickPickFocus, QuickInputType, IQuickTree, IQuickTreeItem, QuickInputAlignment } from '../common/quickInput.js';
import { QuickInputBox } from './quickInputBox.js';
import { QuickInputUI, Writeable, IQuickInputStyles, IQuickInputOptions, QuickPick, backButton, InputBox, Visibilities, QuickWidget, InQuickInputContextKey, QuickInputTypeContextKey, EndOfQuickInputBoxContextKey, QuickInputAlignmentContextKey } from './quickInput.js';
import { ILayoutService } from '../../layout/browser/layoutService.js';
import { mainWindow } from '../../../base/browser/window.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { IContextMenuService } from '../../contextview/browser/contextView.js';
import { QuickInputList } from './quickInputList.js';
import { IContextKey, IContextKeyService } from '../../contextkey/common/contextkey.js';
import './quickInputActions.js';
import { IObservable, autorun, observableValue } from '../../../base/common/observable.js';
import { StandardMouseEvent } from '../../../base/browser/mouseEvent.js';
import { IStorageService, StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { Platform, platform, setTimeout0 } from '../../../base/common/platform.js';
import { getWindowControlsStyle, WindowControlsStyle } from '../../window/common/window.js';
import { getZoomFactor } from '../../../base/browser/browser.js';
import { TriStateCheckbox, createToggleActionViewItemProvider } from '../../../base/browser/ui/toggle/toggle.js';
import { defaultCheckboxStyles } from '../../theme/browser/defaultStyles.js';
import { QuickInputTreeController } from './tree/quickInputTreeController.js';
import { QuickTree } from './tree/quickTree.js';
import { AnchorAlignment, AnchorPosition, IRect, layout2d } from '../../../base/common/layout.js';
import { getAnchorRect, IAnchor } from '../../../base/browser/ui/contextview/contextview.js';
import { Orientation, OrthogonalEdge, Sash, SashState } from '../../../base/browser/ui/sash/sash.js';
import { clamp } from '../../../base/common/numbers.js';
import { QUICK_INPUT_DEFAULT_HEIGHT_RATIO, QUICK_INPUT_ITEM_HEIGHT, QUICK_INPUT_LIST_SCROLL_INDICATOR_HEIGHT, QUICK_INPUT_MAX_HEIGHT_RATIO } from './quickInputConstants.js';

const $ = dom.$;

const VIEWSTATE_STORAGE_KEY = 'workbench.quickInput.viewState';
const QUICK_INPUT_MOTION_CLOSING_CLASS = 'quick-input-widget-closing';
const QUICK_INPUT_MOTION_SETTLED_CLASS = 'quick-input-widget-motion-settled';
const QUICK_INPUT_MOTION_OPEN_ANIMATION = 'quick-input-widget-open';
const QUICK_INPUT_OVERLAY_CLASS = 'quick-input-widget-overlay';
const QUICK_INPUT_CLOSE_ANIMATION_DURATION = 150;
const QUICK_INPUT_MOTION_ANCESTOR_CLASSES = ['modern-ui', 'monaco-enable-motion'];

type QuickInputViewState = {
	readonly top?: number;
	readonly left?: number;
	/** The width the user resized the quick input to, in pixels. */
	readonly width?: number;
	/** The height the user resized the list of the quick input to, in pixels. */
	readonly height?: number;
};

/** The view state for what the user customized, or `undefined` when nothing is. */
function toViewState(top: number | undefined, left: number | undefined, width: number | undefined, height: number | undefined): QuickInputViewState | undefined {
	return top === undefined && left === undefined && width === undefined && height === undefined ? undefined : { top, left, width, height };
}

/** Where the left and right edges of the quick input are, without its border, in the container of the quick input. */
type QuickInputEdges = {
	readonly left: number;
	readonly right: number;
};

/** The height of the list of the quick input, and the limits for resizing it. */
type QuickInputHeightLayout = {
	readonly height: number;
	/** The height asked for, which the content or the window may not have the room for. */
	readonly requestedHeight: number;
	readonly minHeight: number;
	readonly maxHeight: number;
};

type QuickInputOverlayLayoutCorrection = {
	readonly anchor: IRect;
	readonly left: number;
	readonly right: number;
	readonly top: number;
	readonly bottom: number;
	readonly width: number;
};

export class QuickInputController extends Disposable {
	private static readonly MAX_WIDTH = 600; // Max total width of quick input widget
	private static readonly MIN_CUSTOM_WIDTH = 300; // Min width the user can resize the quick input widget to

	private idPrefix: string;
	private ui: QuickInputUI | undefined;
	private dimension?: dom.IDimension;
	private titleBarOffset?: number;
	private overlayLayoutCorrection: QuickInputOverlayLayoutCorrection | undefined;
	private enabled = true;
	private readonly onDidAcceptEmitter = this._register(new Emitter<void>());
	private readonly onDidCustomEmitter = this._register(new Emitter<void>());
	private readonly onDidTriggerButtonEmitter = this._register(new Emitter<IQuickInputButton>());
	private keyMods: Writeable<IKeyMods> = { ctrlCmd: false, alt: false, shift: false };

	private controller: IQuickInput | null = null;
	get currentQuickInput() { return this.controller ?? undefined; }
	private readonly quickInputAnchorSequencer = new Sequencer();
	private quickInputAnchorScope: { readonly anchor: IQuickInput['anchor']; readonly anchorPosition: IQuickInput['anchorPosition']; consumed: boolean } | undefined;

	private _container: HTMLElement;
	get container() { return this._container; }

	private styles: IQuickInputStyles;

	private onShowEmitter = this._register(new Emitter<void>());
	readonly onShow = this.onShowEmitter.event;

	private onHideEmitter = this._register(new Emitter<void>());
	readonly onHide = this.onHideEmitter.event;

	private previousFocusElement?: HTMLElement;

	private viewState: QuickInputViewState | undefined;
	private dndController: QuickInputDragAndDropController | undefined;
	private resizeController: QuickInputResizeController | undefined;
	private readonly closeAnimation = this._register(new MutableDisposable<IDisposable>());
	private readonly anchorResizeObserver = this._register(new MutableDisposable<IDisposable>());
	private readonly anchorRects = new WeakMap<HTMLElement, IRect>();

	private readonly _alignment = observableValue<QuickInputAlignment>(this, 'top');
	readonly alignment: IObservable<QuickInputAlignment> = this._alignment;

	private readonly inQuickInputContext: IContextKey<boolean>;
	private readonly quickInputTypeContext: IContextKey<QuickInputType>;
	private readonly endOfQuickInputBoxContext: IContextKey<boolean>;

	constructor(
		private options: IQuickInputOptions,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IStorageService private readonly storageService: IStorageService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService
	) {
		super();

		this.inQuickInputContext = InQuickInputContextKey.bindTo(contextKeyService);
		this.quickInputTypeContext = QuickInputTypeContextKey.bindTo(contextKeyService);
		this.endOfQuickInputBoxContext = EndOfQuickInputBoxContextKey.bindTo(contextKeyService);

		this.idPrefix = options.idPrefix;
		this._container = options.container;
		this.styles = options.styles;
		this._register(Event.runAndSubscribe(dom.onDidRegisterWindow, ({ window, disposables }) => this.registerKeyModsListeners(window, disposables), { window: mainWindow, disposables: this._store }));
		// It is created as it is first used: windows registered before then, such as an auxiliary window opened earlier, need
		// their modifier keys tracked too, else accepting there never sees them (Alt+Enter to the side accepts as Enter).
		for (const { window, disposables } of dom.getWindows()) {
			if (window !== mainWindow) {
				this.registerKeyModsListeners(window, disposables);
			}
		}
		this._register(dom.onWillUnregisterWindow(window => {
			if (this.ui && dom.getWindow(this.ui.container) === window) {
				// The window this quick input is contained in is about to
				// close, so we have to make sure to reparent it back to an
				// existing parent to not loose functionality.
				// (https://github.com/microsoft/vscode/issues/195870)
				this.reparentUI(this.layoutService.mainContainer);
				this.layout(this.layoutService.mainContainerDimension, this.layoutService.mainContainerOffset.quickPickTop);
			}
		}));
		this.viewState = this.loadViewState();
	}

	private registerKeyModsListeners(window: Window, disposables: DisposableStore): void {
		const listener = (e: KeyboardEvent | MouseEvent) => {
			this.keyMods.ctrlCmd = e.ctrlKey || e.metaKey;
			this.keyMods.alt = e.altKey;
			this.keyMods.shift = e.shiftKey;
		};

		for (const event of [dom.EventType.KEY_DOWN, dom.EventType.KEY_UP, dom.EventType.MOUSE_DOWN]) {
			disposables.add(dom.addDisposableListener(window, event, listener, true));
		}
	}

	private getUI(showInActiveContainer?: boolean): QuickInputUI {
		if (this.ui) {
			// In order to support aux windows, re-parent the controller
			// if the original event is from a different document
			if (showInActiveContainer) {
				if (dom.getWindow(this._container) !== dom.getWindow(this.layoutService.activeContainer)) {
					this.reparentUI(this.layoutService.activeContainer);
					this.layout(this.layoutService.activeContainerDimension, this.layoutService.activeContainerOffset.quickPickTop);
				}
			}

			return this.ui;
		}

		const container = dom.append(this._container, $('.quick-input-widget.show-file-icons'));
		this._register(toDisposable(() => container.remove()));
		container.tabIndex = -1;
		container.style.display = 'none';
		this._register(dom.addDisposableListener(container, 'animationend', (e: AnimationEvent) => {
			if (e.target === container && e.animationName === QUICK_INPUT_MOTION_OPEN_ANIMATION) {
				this.settleOpenAnimation(container);
			}
		}));

		const styleSheet = domStylesheetsJs.createStyleSheet(container);

		const titleBar = dom.append(container, $('.quick-input-titlebar'));

		const leftActionBar = this._register(new ToolBar(titleBar, this.contextMenuService, {
			hoverDelegate: this.options.hoverDelegate,
			actionViewItemProvider: createToggleActionViewItemProvider(this.styles.toggle),
			icon: true,
			label: false,
			renderDropdownAsPopover: true
		}));
		leftActionBar.getElement().classList.add('quick-input-left-action-bar');

		const title = dom.append(titleBar, $('.quick-input-title'));

		const rightActionBar = this._register(new ToolBar(titleBar, this.contextMenuService, {
			hoverDelegate: this.options.hoverDelegate,
			actionViewItemProvider: createToggleActionViewItemProvider(this.styles.toggle),
			icon: true,
			label: false,
			renderDropdownAsPopover: true
		}));
		rightActionBar.getElement().classList.add('quick-input-right-action-bar');

		const headerContainer = dom.append(container, $('.quick-input-header'));

		const checkAll = this._register(new TriStateCheckbox(localize('quickInput.checkAll', "Toggle all checkboxes"), false, { ...defaultCheckboxStyles, size: 15 }));
		dom.append(headerContainer, checkAll.domNode);
		this._register(checkAll.onChange(() => {
			const checked = checkAll.checked;
			list.setAllVisibleChecked(checked === true);
		}));
		this._register(dom.addDisposableListener(checkAll.domNode, dom.EventType.CLICK, e => {
			if (e.x || e.y) { // Avoid 'click' triggered by 'space'...
				inputBox.setFocus();
			}
		}));

		const description2 = dom.append(headerContainer, $('.quick-input-description'));
		const inputContainer = dom.append(headerContainer, $('.quick-input-and-message'));
		const filterContainer = dom.append(inputContainer, $('.quick-input-filter'));

		const inputBox = this._register(new QuickInputBox(filterContainer, this.styles.inputBox, this.styles.toggle));
		inputBox.setAttribute('aria-describedby', `${this.idPrefix}message`);

		const visibleCountContainer = dom.append(filterContainer, $('.quick-input-visible-count'));
		visibleCountContainer.setAttribute('aria-live', 'polite');
		visibleCountContainer.setAttribute('aria-atomic', 'true');
		const visibleCount = this._register(new CountBadge(visibleCountContainer, { countFormat: localize({ key: 'quickInput.visibleCount', comment: ['This tells the user how many items are shown in a list of items to select from. The items can be anything. Currently not visible, but read by screen readers.'] }, "{0} Results") }, this.styles.countBadge));

		const countContainer = dom.append(filterContainer, $('.quick-input-count'));
		countContainer.setAttribute('aria-live', 'polite');
		const count = this._register(new CountBadge(countContainer, { countFormat: localize({ key: 'quickInput.countSelected', comment: ['This tells the user how many items are selected in a list of items to select from. The items can be anything.'] }, "{0} Selected") }, this.styles.countBadge));

		const inlineActionBar = this._register(new ToolBar(headerContainer, this.contextMenuService, {
			hoverDelegate: this.options.hoverDelegate,
			actionViewItemProvider: createToggleActionViewItemProvider(this.styles.toggle),
			icon: true,
			label: false,
			renderDropdownAsPopover: true
		}));
		inlineActionBar.getElement().classList.add('quick-input-inline-action-bar');

		const okContainer = dom.append(headerContainer, $('.quick-input-action'));
		const ok = this._register(new Button(okContainer, this.styles.button));
		ok.label = localize('ok', "OK");
		this._register(ok.onDidClick(e => {
			this.onDidAcceptEmitter.fire();
		}));

		const customButtonContainer = dom.append(headerContainer, $('.quick-input-action'));
		const customButton = this._register(new Button(customButtonContainer, { ...this.styles.button, supportIcons: true }));
		customButton.label = localize('custom', "Custom");
		this._register(customButton.onDidClick(e => {
			this.onDidCustomEmitter.fire();
		}));

		const message = dom.append(inputContainer, $(`#${this.idPrefix}message.quick-input-message`));

		const progressBar = this._register(new ProgressBar(container, this.styles.progressBar));
		progressBar.getContainer().classList.add('quick-input-progress');

		const widget = dom.append(container, $('.quick-input-html-widget'));
		widget.tabIndex = -1;

		const description1 = dom.append(container, $('.quick-input-description'));

		// List
		const listId = this.idPrefix + 'list';
		const list = this._register(this.instantiationService.createInstance(QuickInputList, container, this.options.hoverDelegate, this.options.linkOpenerDelegate, listId, this.styles, this.options.minimumItemHeight));
		// The item hover is positioned relative to the viewport, which requires that the
		// widget is not a containing block for it when it is measured
		this._register(list.onWillShowItemHover(() => this.settleOpenAnimation(container)));
		inputBox.setAttribute('aria-controls', listId);
		this._register(list.onDidChangeFocus(() => {
			if (inputBox.hasFocus()) {
				const activeDescendant = list.getActiveDescendant();
				if (activeDescendant) {
					inputBox.setAttribute('aria-activedescendant', activeDescendant);
					inputBox.setListFocusMode(true);
				} else {
					inputBox.removeAttribute('aria-activedescendant');
					inputBox.setListFocusMode(false);
				}
			}
		}));
		this._register(list.onChangedAllVisibleChecked(checked => {
			// TODO: Support tri-state checkbox when we remove the .indent property that is faking tree structure.
			checkAll.checked = checked;
		}));
		this._register(list.onChangedVisibleCount(c => {
			visibleCount.setCount(c);
		}));
		this._register(list.onChangedCheckedCount(c => {
			// TODO@TylerLeonhardt: Without this setTimeout, the screen reader will not read out
			// the final count of checked items correctly. Investigate a better way
			// to do this. ref https://github.com/microsoft/vscode/issues/258617
			setTimeout0(() => count.setCount(c));
		}));
		this._register(list.onLeave(() => {
			// Defer to avoid the input field reacting to the triggering key.
			// TODO@TylerLeonhardt https://github.com/microsoft/vscode/issues/203675
			setTimeout(() => {
				if (!this.controller) {
					return;
				}
				inputBox.setFocus();
				if (this.controller instanceof QuickPick && this.controller.canSelectMany) {
					list.clearFocus();
				}
			}, 0);
		}));
		this._register(list.onDidChangeContentHeight(() => this.updateLayout()));

		// Tree
		const tree = this._register(this.instantiationService.createInstance(
			QuickInputTreeController,
			container,
			this.options.hoverDelegate,
			this.styles,
			this.options.minimumItemHeight
		));
		this._register(tree.tree.onDidChangeFocus(() => {
			if (inputBox.hasFocus()) {
				const activeDescendant = tree.getActiveDescendant();
				if (activeDescendant) {
					inputBox.setAttribute('aria-activedescendant', activeDescendant);
					inputBox.setListFocusMode(true);
				} else {
					inputBox.removeAttribute('aria-activedescendant');
					inputBox.setListFocusMode(false);
				}
			}
		}));
		this._register(tree.onLeave(() => {
			// Defer to avoid the input field reacting to the triggering key.
			// TODO@TylerLeonhardt https://github.com/microsoft/vscode/issues/203675
			setTimeout(() => {
				if (!this.controller) {
					return;
				}
				inputBox.setFocus();
				tree.tree.setFocus([]);
			}, 0);
		}));
		// Wire up tree's accept event to the UI's accept emitter for non-pickable items
		this._register(tree.onDidAccept(() => {
			this.onDidAcceptEmitter.fire();
		}));
		this._register(tree.tree.onDidChangeContentHeight(() => this.updateLayout()));

		const focusTracker = dom.trackFocus(container);
		this._register(focusTracker);
		this._register(dom.addDisposableListener(container, dom.EventType.FOCUS, e => {
			const ui = this.getUI();
			if (dom.isAncestor(e.relatedTarget as HTMLElement, ui.inputContainer)) {
				const value = ui.inputBox.isSelectionAtEnd();
				if (this.endOfQuickInputBoxContext.get() !== value) {
					this.endOfQuickInputBoxContext.set(value);
				}
			}
			// Ignore focus events within container
			if (dom.isAncestor(e.relatedTarget as HTMLElement, ui.container)) {
				return;
			}
			this.inQuickInputContext.set(true);
			this.previousFocusElement = dom.isHTMLElement(e.relatedTarget) ? e.relatedTarget : undefined;
		}, true));
		this._register(focusTracker.onDidBlur(() => {
			if (!this.getUI().ignoreFocusOut && !this.options.ignoreFocusOut()) {
				this.hide(QuickInputHideReason.Blur);
			}
			this.inQuickInputContext.set(false);
			this.endOfQuickInputBoxContext.set(false);
			this.previousFocusElement = undefined;
		}));
		this._register(inputBox.onKeyDown(e => {
			const value = this.getUI().inputBox.isSelectionAtEnd();
			if (this.endOfQuickInputBoxContext.get() !== value) {
				this.endOfQuickInputBoxContext.set(value);
			}
			// Allow screen readers to read what's in the input
			// Note: this works for arrow keys and selection changes,
			// but not for deletions since that often triggers a
			// change in the list.
			// Don't remove aria-activedescendant when only modifier keys are pressed
			// to prevent screen reader re-announcements when users press Ctrl to silence speech.
			// See: https://github.com/microsoft/vscode/issues/271032
			if (!isModifierKey(e.keyCode)) {
				inputBox.removeAttribute('aria-activedescendant');
				// Reset ARIA popup mode to allow normal text editing with arrow keys
				inputBox.setListFocusMode(false);
			}
		}));
		this._register(dom.addDisposableListener(container, dom.EventType.FOCUS, (e: FocusEvent) => {
			inputBox.setFocus();
		}));

		// Drag and Drop support
		this.dndController = this._register(this.instantiationService.createInstance(
			QuickInputDragAndDropController,
			this._container,
			container,
			[
				{
					node: titleBar,
					includeChildren: true,
					excludeNodes: [leftActionBar.getElement(), rightActionBar.getElement()]
				},
				{
					node: headerContainer,
					includeChildren: false
				}
			],
			this.viewState
		));

		// DnD update layout
		this._register(autorun(reader => {
			const dndViewState = this.dndController?.dndViewState.read(reader);
			if (!dndViewState) {
				return;
			}

			if (dndViewState.top !== undefined && dndViewState.left !== undefined) {
				this.viewState = {
					...this.viewState,
					top: dndViewState.top,
					left: dndViewState.left
				};
			} else {
				// Reset position
				this.viewState = toViewState(undefined, undefined, this.viewState?.width, this.viewState?.height);
			}

			this.updateLayout();

			// Save position
			if (dndViewState.done) {
				this.saveViewState(this.viewState);
			}
		}));

		// Mirror DnD alignment into the stable observable
		this._register(autorun(reader => {
			this._alignment.set(this.dndController!.alignment.read(reader), undefined);
		}));

		// Resize support
		const resizeController = this.resizeController = this._register(new QuickInputResizeController(container));
		this._register(resizeController.onDidResize(edges => this.resizeToEdges(edges)));
		this._register(resizeController.onDidResizeHeight(height => this.resizeToHeight(height)));
		this._register(resizeController.onDidEndResize(() => this.saveSize()));
		this._register(resizeController.onDidReset(() => this.resetWidth()));
		this._register(resizeController.onDidResetHeight(() => this.resetHeight()));

		this.ui = {
			container,
			styleSheet,
			leftActionBar,
			titleBar,
			title,
			description1,
			description2,
			widget,
			rightActionBar,
			inlineActionBar,
			checkAll,
			inputContainer,
			filterContainer,
			inputBox,
			visibleCountContainer,
			visibleCount,
			countContainer,
			count,
			okContainer,
			ok,
			message,
			customButtonContainer,
			customButton,
			list,
			tree,
			progressBar,
			onDidAccept: this.onDidAcceptEmitter.event,
			onDidCustom: this.onDidCustomEmitter.event,
			onDidTriggerButton: this.onDidTriggerButtonEmitter.event,
			ignoreFocusOut: false,
			keyMods: this.keyMods,
			show: controller => this.show(controller),
			hide: () => this.hide(),
			setVisibilities: visibilities => this.setVisibilities(visibilities),
			setEnabled: enabled => this.setEnabled(enabled),
			setContextKey: contextKey => this.options.setContextKey(contextKey),
			linkOpenerDelegate: content => this.options.linkOpenerDelegate(content)
		};
		this.updateStyles();
		return this.ui;
	}

	private reparentUI(container: HTMLElement): void {
		if (this.ui) {
			this._container = container;
			dom.append(this._container, this.ui.container);
			this.dndController?.reparentUI(this._container);
		}
	}

	pick<T extends IQuickPickItem, O extends IPickOptions<T>>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options: IPickOptions<T> = {}, token: CancellationToken = CancellationToken.None): Promise<(O extends { canPickMany: true } ? T[] : T) | undefined> {
		type R = (O extends { canPickMany: true } ? T[] : T) | undefined;
		return new Promise<R>((doResolve, reject) => {
			let resolve = (result: R) => {
				resolve = doResolve;
				options.onKeyMods?.(input.keyMods);
				doResolve(result);
			};
			if (token.isCancellationRequested) {
				resolve(undefined);
				return;
			}
			const input = this.createQuickPick<T>({ useSeparators: true });
			let activeItem: T | undefined;
			const disposables = [
				input,
				input.onDidAccept(() => {
					if (input.canSelectMany) {
						resolve(<R>input.selectedItems.slice());
						input.hide();
					} else {
						const result = input.activeItems[0];
						if (result) {
							resolve(<R>result);
							input.hide();
						}
					}
				}),
				input.onDidChangeActive(items => {
					const focused = items[0];
					if (focused && options.onDidFocus) {
						options.onDidFocus(focused);
					}
				}),
				input.onDidChangeSelection(items => {
					if (!input.canSelectMany) {
						const result = items[0];
						if (result) {
							resolve(<R>result);
							input.hide();
						}
					}
				}),
				input.onDidTriggerItemButton(event => options.onDidTriggerItemButton && options.onDidTriggerItemButton({
					...event,
					removeItem: () => {
						const index = input.items.indexOf(event.item);
						if (index !== -1) {
							const items = input.items.slice();
							const removed = items.splice(index, 1);
							const activeItems = input.activeItems.filter(activeItem => activeItem !== removed[0]);
							const keepScrollPositionBefore = input.keepScrollPosition;
							input.keepScrollPosition = true;
							input.items = items;
							if (activeItems) {
								input.activeItems = activeItems;
							}
							input.keepScrollPosition = keepScrollPositionBefore;
						}
					}
				})),
				input.onDidTriggerSeparatorButton(event => options.onDidTriggerSeparatorButton?.(event)),
				input.onDidChangeValue(value => {
					if (activeItem && !value && (input.activeItems.length !== 1 || input.activeItems[0] !== activeItem)) {
						input.activeItems = [activeItem];
					}
				}),
				token.onCancellationRequested(() => {
					input.hide();
				}),
				input.onDidHide(() => {
					dispose(disposables);
					resolve(undefined);
				}),
			];
			input.title = options.title;
			if (options.value) {
				input.value = options.value;
			}
			input.canSelectMany = !!options.canPickMany;
			input.placeholder = options.placeHolder;
			input.prompt = options.prompt;
			input.ignoreFocusOut = !!options.ignoreFocusLost;
			input.matchOnDescription = !!options.matchOnDescription;
			input.matchOnDetail = !!options.matchOnDetail;
			if (options.sortByLabel !== undefined) {
				input.sortByLabel = options.sortByLabel;
			}
			input.matchOnLabel = (options.matchOnLabel === undefined) || options.matchOnLabel; // default to true
			input.quickNavigate = options.quickNavigate;
			input.hideInput = !!options.hideInput;
			input.contextKey = options.contextKey;
			input.anchor = options.anchor;
			input.anchorPosition = options.anchorPosition;
			input.busy = true;
			Promise.all([picks, options.activeItem])
				.then(([items, _activeItem]) => {
					activeItem = _activeItem;
					input.busy = false;
					input.items = items;
					if (input.canSelectMany) {
						input.selectedItems = items.filter(item => item.type !== 'separator' && item.picked) as T[];
					}
					if (activeItem) {
						input.activeItems = [activeItem];
					}
				});
			input.show();
			Promise.resolve(picks).then(undefined, err => {
				reject(err);
				input.hide();
			});
		});
	}

	private setValidationOnInput(input: IInputBox, validationResult: string | {
		content: string;
		severity: Severity;
	} | null | undefined) {
		if (validationResult && isString(validationResult)) {
			input.severity = Severity.Error;
			input.validationMessage = validationResult;
		} else if (validationResult && !isString(validationResult)) {
			input.severity = validationResult.severity;
			input.validationMessage = validationResult.content;
		} else {
			input.severity = Severity.Ignore;
			input.validationMessage = undefined;
		}
	}

	input(options: IInputOptions = {}, token: CancellationToken = CancellationToken.None): Promise<string | undefined> {
		return new Promise<string | undefined>((resolve) => {
			if (token.isCancellationRequested) {
				resolve(undefined);
				return;
			}
			const input = this.createInputBox();
			const validateInput = options.validateInput || (() => Promise.resolve(undefined));
			const onDidValueChange = Event.debounce(input.onDidChangeValue, (last, cur) => cur, 100);
			let validationValue = options.value || '';
			let validation = Promise.resolve(validateInput(validationValue));
			const disposables = [
				input,
				onDidValueChange(value => {
					if (value !== validationValue) {
						validation = Promise.resolve(validateInput(value));
						validationValue = value;
					}
					validation.then(result => {
						if (value === validationValue) {
							this.setValidationOnInput(input, result);
						}
					});
				}),
				input.onDidAccept(() => {
					const value = input.value;
					if (value !== validationValue) {
						validation = Promise.resolve(validateInput(value));
						validationValue = value;
					}
					validation.then(result => {
						if (!result || (!isString(result) && result.severity !== Severity.Error)) {
							resolve(value);
							input.hide();
						} else if (value === validationValue) {
							this.setValidationOnInput(input, result);
						}
					});
				}),
				token.onCancellationRequested(() => {
					input.hide();
				}),
				input.onDidHide(() => {
					dispose(disposables);
					resolve(undefined);
				}),
			];

			input.title = options.title;
			input.value = options.value || '';
			input.valueSelection = options.valueSelection;
			input.prompt = options.prompt;
			input.placeholder = options.placeHolder;
			input.password = !!options.password;
			input.ignoreFocusOut = !!options.ignoreFocusLost;
			input.anchor = options.anchor;
			input.anchorPosition = options.anchorPosition;
			input.show();
		});
	}

	backButton = backButton;

	createQuickPick<T extends IQuickPickItem>(options: { useSeparators: true }): IQuickPick<T, { useSeparators: true }>;
	createQuickPick<T extends IQuickPickItem>(options?: { useSeparators: boolean }): IQuickPick<T, { useSeparators: false }>;
	createQuickPick<T extends IQuickPickItem>(options: { useSeparators: boolean } = { useSeparators: false }): IQuickPick<T, { useSeparators: boolean }> {
		const ui = this.getUI(true);
		return new QuickPick<T, typeof options>(ui);
	}

	async withQuickInputAnchor<T>(anchor: IQuickInput['anchor'], anchorPosition: IQuickInput['anchorPosition'], operation: () => Promise<T>): Promise<T> {
		return this.quickInputAnchorSequencer.queue(async () => {
			const scope = { anchor, anchorPosition, consumed: false };
			this.quickInputAnchorScope = scope;
			try {
				return await operation();
			} finally {
				if (this.quickInputAnchorScope === scope) {
					this.quickInputAnchorScope = undefined;
				}
			}
		});
	}

	createInputBox(): IInputBox {
		const ui = this.getUI(true);
		return new InputBox(ui);
	}

	setAlignment(alignment: 'top' | 'center' | { top: number; left: number }): void {
		if (this.controller?.anchor || this.options.dockToBottom) {
			return; // anchored and docked inputs own their own positioning
		}
		this.dndController?.setAlignment(alignment);
	}

	/** Resizes the visible quick input by the given pixel dimensions, unless it is anchored or docked. */
	resize(widthChange: number, heightChange: number): void {
		if (!this.isResizable()) {
			return;
		}

		const { top, left, width, height } = this.viewState ?? {};
		const newWidth = this.getChangedWidth(widthChange) ?? width;
		const newHeight = this.resizeController!.getChangedHeight(heightChange) ?? height;
		if (newWidth !== width || newHeight !== height) {
			this.viewState = toViewState(top, left, newWidth, newHeight);
			this.updateLayout();
			this.saveSize();
		}
	}

	/** Resets the size of the visible quick input and keeps its position, unless it is anchored or docked. */
	resetSize(): void {
		if (this.isResizable()) {
			this.setSize(undefined, undefined);
		}
	}

	private isResizable(): boolean {
		return !!this.ui && this.isVisible() && !this.controller?.anchor && !this.options.dockToBottom;
	}

	createQuickWidget(): IQuickWidget {
		const ui = this.getUI(true);
		return new QuickWidget(ui);
	}

	createQuickTree<T extends IQuickTreeItem>(): IQuickTree<T> {
		const ui = this.getUI(true);
		return new QuickTree<T>(ui);
	}

	private show(controller: IQuickInput) {
		this.completeCloseAnimation();
		const anchorScope = this.quickInputAnchorScope;
		if (controller.type === QuickInputType.QuickPick && controller.anchor === undefined && anchorScope && !anchorScope.consumed) {
			anchorScope.consumed = true;
			controller.anchor = anchorScope.anchor;
			controller.anchorPosition = anchorScope.anchorPosition;
		}
		const ui = this.getUI(true);
		// Only a hidden widget plays the entrance animation when shown, a visible widget whose
		// controller is replaced stays settled so the animation does not replay
		if (ui.container.style.display === 'none') {
			ui.container.classList.remove(QUICK_INPUT_MOTION_SETTLED_CLASS);
		}
		const oldController = this.controller;
		this.controller = controller;
		oldController?.didHide();

		// Anchored controllers always render in the window that owns their anchor element.
		if (dom.isHTMLElement(controller.anchor)) {
			const anchorWindow = dom.getWindow(controller.anchor);
			if (dom.getWindow(this._container) !== anchorWindow) {
				this.reparentUI(this.layoutService.getContainer(anchorWindow));
			}
		}

		this.setEnabled(true);
		ui.leftActionBar.setActions([]);
		ui.title.textContent = '';
		ui.description1.textContent = '';
		ui.description2.textContent = '';
		dom.reset(ui.widget);
		ui.rightActionBar.setActions([]);
		ui.inlineActionBar.setActions([]);
		ui.checkAll.checked = false;
		// ui.inputBox.value = ''; Avoid triggering an event.
		ui.inputBox.placeholder = '';
		ui.inputBox.password = false;
		ui.inputBox.showDecoration(Severity.Ignore);
		ui.visibleCount.setCount(0);
		ui.count.setCount(0);
		ui.countContainer.style.right = '4px';
		dom.reset(ui.message);
		ui.progressBar.stop();
		ui.progressBar.getContainer().setAttribute('aria-hidden', 'true');
		ui.list.setElements([]);
		ui.list.matchOnDescription = false;
		ui.list.matchOnDetail = false;
		ui.list.matchOnLabel = true;
		ui.list.sortByLabel = true;
		ui.tree.updateFilterOptions({
			matchOnDescription: false,
			matchOnLabel: true
		});
		ui.tree.sortByLabel = true;
		ui.ignoreFocusOut = false;
		ui.inputBox.toggles = undefined;
		ui.inputBox.actions = undefined;
		ui.inputBox.setHeight(undefined);

		const backKeybindingLabel = this.options.backKeybindingLabel();
		backButton.tooltip = backKeybindingLabel ? localize('quickInput.backWithKeybinding', "Back ({0})", backKeybindingLabel) : localize('quickInput.back', "Back");

		this.overlayLayoutCorrection = undefined;
		const docked = !!this.options.dockToBottom;
		ui.container.classList.toggle(QUICK_INPUT_OVERLAY_CLASS, !docked && controller.anchorPosition === 'overlay');
		ui.container.style.display = '';
		this.updateLayout();
		this.observeAnchorResize(controller.anchor);
		this.dndController?.setEnabled(!controller.anchor && !docked);
		this.dndController?.layoutContainer();
		if (controller.anchor || docked) {
			// Anchored and docked quick inputs are not at the default top
			// location, so report them as custom-positioned.
			this._alignment.set('custom', undefined);
		} else {
			// Re-sync from DnD in case a previous anchored input left us stale.
			this._alignment.set(this.dndController?.alignment.get() ?? 'top', undefined);
		}
		this.onShowEmitter.fire();
		ui.inputBox.setFocus();
		this.quickInputTypeContext.set(controller.type);
	}

	/** Keeps an element-anchored input aligned when the anchor is resized after the input is shown. */
	private observeAnchorResize(anchor: IQuickInput['anchor']): void {
		this.anchorResizeObserver.clear();
		if (!dom.isHTMLElement(anchor)) {
			return;
		}
		const store = new DisposableStore();
		const observer = store.add(new dom.DisposableResizeObserver('QuickInputController.anchor', () => {
			this.overlayLayoutCorrection = undefined;
			this.updateLayout();
		}, dom.getWindow(anchor)));
		store.add(observer.observe(anchor));
		this.anchorResizeObserver.value = store;
	}

	isVisible(): boolean {
		return !!this.controller;
	}

	private setVisibilities(visibilities: Visibilities) {
		const ui = this.getUI();
		ui.titleBar.style.display = visibilities.title ? '' : 'none';
		ui.title.style.display = visibilities.title ? '' : 'none';
		ui.description1.style.display = visibilities.description && (visibilities.inputBox || visibilities.checkAll) ? '' : 'none';
		ui.description2.style.display = visibilities.description && !(visibilities.inputBox || visibilities.checkAll) ? '' : 'none';
		ui.checkAll.domNode.style.display = visibilities.checkAll ? '' : 'none';
		ui.inputContainer.style.display = visibilities.inputBox ? '' : 'none';
		ui.filterContainer.style.display = visibilities.inputBox ? '' : 'none';
		ui.visibleCountContainer.style.display = visibilities.visibleCount ? '' : 'none';
		ui.countContainer.style.display = visibilities.count ? '' : 'none';
		ui.okContainer.style.display = visibilities.ok ? '' : 'none';
		ui.customButtonContainer.style.display = visibilities.customButton ? '' : 'none';
		ui.message.style.display = visibilities.message ? '' : 'none';
		ui.progressBar.getContainer().style.display = visibilities.progressBar ? '' : 'none';
		ui.list.displayed = !!visibilities.list;
		ui.tree.displayed = !!visibilities.tree;
		ui.container.classList.toggle('show-checkboxes', !!visibilities.checkBox);
		ui.container.classList.toggle('hidden-input', !visibilities.inputBox && !visibilities.description);
		this.overlayLayoutCorrection = undefined;
		this.updateLayout(); // TODO
	}

	private setEnabled(enabled: boolean) {
		if (enabled !== this.enabled) {
			this.enabled = enabled;
			const ui = this.getUI();
			for (let i = 0; i < ui.leftActionBar.getItemsLength(); i++) {
				const action = ui.leftActionBar.getItemAction(i);
				if (action) {
					action.enabled = enabled;
				}
			}
			for (let i = 0; i < ui.rightActionBar.getItemsLength(); i++) {
				const action = ui.rightActionBar.getItemAction(i);
				if (action) {
					action.enabled = enabled;
				}
			}
			if (enabled) {
				ui.checkAll.enable();
			} else {
				ui.checkAll.disable();
			}
			ui.inputBox.enabled = enabled;
			ui.ok.enabled = enabled;
			ui.list.enabled = enabled;
		}
	}

	hide(reason?: QuickInputHideReason) {
		const controller = this.controller;
		if (!controller) {
			return;
		}
		controller.willHide(reason);
		this.anchorResizeObserver.clear();

		const container = this.ui?.container;
		// The active element of the container's own root: not the deep active element,
		// because focus inside a menu hosted in the container is in a nested shadow root
		const focusChanged = container && !dom.isAncestor((dom.getShadowRoot(container) ?? container.ownerDocument).activeElement, container);
		this.controller = null;
		this.onHideEmitter.fire();
		if (container) {
			if (!container.classList.contains(QUICK_INPUT_OVERLAY_CLASS) && dom.hasParentWithClass(container, QUICK_INPUT_MOTION_ANCESTOR_CLASSES)) {
				container.inert = true;
				container.classList.add(QUICK_INPUT_MOTION_CLOSING_CLASS);
				const animationDisposables = new DisposableStore();
				this.closeAnimation.value = animationDisposables;
				// CSS can suppress motion independently of the workbench classes.
				const [animation] = container.getAnimations();
				if (animation) {
					for (const event of ['finish', 'cancel']) {
						animationDisposables.add(dom.addDisposableListener(animation, event, () => this.completeCloseAnimation()));
					}
					animationDisposables.add(disposableTimeout(() => this.completeCloseAnimation(), QUICK_INPUT_CLOSE_ANIMATION_DURATION));
				} else {
					this.completeCloseAnimation();
				}
			} else {
				container.style.display = 'none';
			}
		}
		if (!focusChanged) {
			let currentElement = this.previousFocusElement;
			while (currentElement && !currentElement.offsetParent) {
				currentElement = currentElement.parentElement ?? undefined;
			}
			if (currentElement?.offsetParent) {
				currentElement.focus();
				this.previousFocusElement = undefined;
			} else {
				this.options.returnFocus();
			}
		}
		controller.didHide(reason);
	}

	private completeCloseAnimation(): void {
		if (!this.closeAnimation.value) {
			return;
		}

		this.closeAnimation.clear();
		const container = this.ui?.container;
		if (container) {
			container.inert = false;
			container.classList.remove(QUICK_INPUT_MOTION_CLOSING_CLASS);
			container.style.display = 'none';
		}
	}

	/**
	 * Ends the entrance animation of the widget early (or marks it as ended), so that the widget
	 * no longer establishes a containing block for fixed-position descendants such as item hovers.
	 */
	private settleOpenAnimation(container: HTMLElement): void {
		container.classList.add(QUICK_INPUT_MOTION_SETTLED_CLASS);
	}

	override dispose(): void {
		this.completeCloseAnimation();
		super.dispose();
	}

	focus() {
		if (this.isVisible()) {
			const ui = this.getUI();
			if (ui.inputBox.enabled) {
				ui.inputBox.setFocus();
			} else {
				ui.list.domFocus();
			}
		}
	}

	toggle() {
		if (!this.isVisible()) {
			return;
		}
		if (this.controller instanceof QuickPick && this.controller.canSelectMany) {
			this.getUI().list.toggleCheckbox();
		} else if (this.controller instanceof QuickTree) {
			this.getUI().tree.toggleCheckbox();
		}
	}

	toggleHover() {
		if (this.isVisible() && this.controller instanceof QuickPick) {
			this.getUI().list.toggleHover();
		}
	}

	navigate(next: boolean, quickNavigate?: IQuickNavigateConfiguration) {
		if (this.isVisible() && this.getUI().list.displayed) {
			this.getUI().list.focus(next ? QuickPickFocus.Next : QuickPickFocus.Previous);
			if (quickNavigate && this.controller instanceof QuickPick) {
				this.controller.quickNavigate = quickNavigate;
			}
		}
	}

	async accept(keyMods: IKeyMods = { alt: false, ctrlCmd: false, shift: false }) {
		// When accepting the item programmatically, it is important that
		// we update `keyMods` either from the provided set or unset it
		// because the accept did not happen from mouse or keyboard
		// interaction on the list itself
		this.keyMods.alt = keyMods.alt;
		this.keyMods.ctrlCmd = keyMods.ctrlCmd;
		this.keyMods.shift = keyMods.shift;

		this.onDidAcceptEmitter.fire();
	}

	async back() {
		this.onDidTriggerButtonEmitter.fire(this.backButton);
	}

	async cancel(reason?: QuickInputHideReason) {
		this.hide(reason);
	}

	layout(dimension: dom.IDimension, titleBarOffset: number): void {
		this.dimension = dimension;
		this.titleBarOffset = titleBarOffset;
		this.overlayLayoutCorrection = undefined;
		this.updateLayout();
	}

	private updateLayout() {
		if (this.ui && this.isVisible()) {
			const style = this.ui.container.style;
			let width = Math.min(this.dimension!.width * 0.62 /* golden cut */, QuickInputController.MAX_WIDTH);
			style.width = width + 'px';

			let listHeight = this.dimension!.height * QUICK_INPUT_DEFAULT_HEIGHT_RATIO;
			let maxListHeight = 0;
			let overlayAnchor: IRect | undefined;

			// Position
			if (this.options.dockToBottom) {
				// The container already excludes an on-screen keyboard, so the bottom edge stays visible.
				width = this.dimension!.width;
				listHeight = this.dimension!.height * 0.6;
				style.left = '0';
				style.right = '0';
				style.top = 'initial';
				style.bottom = '0';
				style.width = `${width}px`;
				style.height = '';
				if (this.controller?.type === QuickInputType.QuickWidget) {
					this.ui.widget.style.maxHeight = `${listHeight}px`;
					this.ui.widget.style.overflowY = 'auto';
				}
			} else if (this.controller?.anchor) {
				const target = this.controller.anchor as HTMLElement | IAnchor;
				const isElement = dom.isHTMLElement(target);
				const anchorWindow = isElement ? dom.getWindow(target) : dom.getActiveWindow();
				const container = this.layoutService.getContainer(anchorWindow).getBoundingClientRect();
				const verticalPadding = 6 + 26 + 16; // Accounts for input box and padding

				let anchor = getAnchorRect(target);
				if (isElement) {
					if (target.isConnected) {
						this.anchorRects.set(target, anchor);
					} else {
						// A virtualized row may replace the invoking control while its picker remains open.
						anchor = this.anchorRects.get(target) ?? anchor;
					}
				}
				let preferredAnchorPosition = AnchorPosition.ABOVE;
				let listHeightRatio = 0.2;
				let anchorMaxListHeight = 200;

				if (this.controller.anchorPosition === 'overlay') {
					overlayAnchor = anchor;
					this.ui.inputBox.setHeight(anchor.height);
					width = anchor.width;
					listHeightRatio = 0.4;
					anchor = { ...anchor, height: 0 };
					anchorMaxListHeight = Math.min(400, container.bottom - anchor.top - verticalPadding);
					preferredAnchorPosition = AnchorPosition.BELOW;
				} else {
					width = 380;
					preferredAnchorPosition = this.controller.anchorPosition === 'below' ? AnchorPosition.BELOW : AnchorPosition.ABOVE;
				}

				listHeight = this.dimension ? Math.min(this.dimension.height * listHeightRatio, anchorMaxListHeight) : anchorMaxListHeight;

				// Beware:
				// We need to add some extra pixels to the height to account for the input and padding.
				const anchorGap = this.controller.anchorPosition === 'overlay' ? 0 : 4;
				const containerHeight = Math.floor(listHeight) + verticalPadding + anchorGap;
				const { top, left, right, bottom, anchorAlignment, anchorPosition } = layout2d(container, { width, height: containerHeight }, anchor, { anchorPosition: preferredAnchorPosition });

				if (anchorAlignment === AnchorAlignment.RIGHT) {
					style.right = `${right}px`;
					style.left = 'initial';
				} else {
					style.left = `${left}px`;
					style.right = 'initial';
				}

				if (anchorPosition === AnchorPosition.ABOVE) {
					style.bottom = `${bottom + anchorGap}px`;
					style.top = 'initial';
				} else {
					style.top = `${top + anchorGap}px`;
					style.bottom = 'initial';
				}

				style.width = `${width}px`;
				style.height = '';
			} else {
				this.layoutFreely(width);
				({ listHeight, maxListHeight } = this.fitListHeight(listHeight));
			}

			if (overlayAnchor) {
				this.alignOverlayInput(overlayAnchor);
			}
			this.ui.inputBox.layout();
			this.ui.list.layout(listHeight);
			this.ui.tree.layout(listHeight);

			if (this.isResizable()) {
				// The quick input may have become too tall for where it is. Move it up as far as it has to.
				style.top = `${Math.max(0, Math.min(parseFloat(style.top), this.dimension!.height - this.ui.container.offsetHeight))}px`;
				this.resizeController?.layoutHeight({
					height: listHeight,
					requestedHeight: this.viewState?.height ?? (this.dimension!.height * QUICK_INPUT_DEFAULT_HEIGHT_RATIO),
					minHeight: Math.min(QUICK_INPUT_ITEM_HEIGHT, maxListHeight),
					maxHeight: maxListHeight
				});
			}
		}
	}

	/** Lays out a quick input that is neither docked nor anchored, at the position and width the user chose. */
	private layoutFreely(defaultWidth: number): void {
		const style = this.ui!.container.style;
		const { top, center } = this.getFreePosition();
		const { left, width } = this.viewState?.width === undefined
			? { left: this.viewState?.left === undefined ? center - (defaultWidth / 2) : this.fitLeft(center, defaultWidth), width: defaultWidth }
			: this.fitWidth(this.viewState.width);
		style.top = `${top}px`;
		style.left = `${Math.round(left)}px`;
		style.right = '';
		style.bottom = '';
		style.width = `${width}px`;
		style.height = '';
	}

	/** The top and the horizontal center, in pixels, of a quick input that is neither docked nor anchored. */
	private getFreePosition(): { readonly top: number; readonly center: number } {
		return {
			top: this.viewState?.top !== undefined ? Math.round(this.dimension!.height * this.viewState.top) : this.titleBarOffset!,
			center: this.dimension!.width * (this.viewState?.left ?? 0.5 /* center */),
		};
	}

	/**
	 * The left and right ends of the room that the window has, next to its controls, for a quick input that is neither docked
	 * nor anchored. The room is for the quick input without its border, as its width is.
	 */
	private getFreeBounds(): QuickInputEdges {
		const insets = this.dndController!.getWindowControlsInsets(this.getFreePosition().top);
		const border = this.ui!.container.offsetWidth - this.ui!.container.clientWidth;
		return { left: insets.left, right: Math.max(insets.left, this.dimension!.width - insets.right - border) };
	}

	/**
	 * The width and the left edge of a quick input that the user resized. The width comes first: it is the one asked for, down
	 * to a minimum and up to the room that the window has. The quick input then stays centered where it is as far as that width
	 * allows, and moves aside the rest of the way.
	 */
	private fitWidth(width: number): { readonly left: number; readonly width: number } {
		const bounds = this.getFreeBounds();
		const room = bounds.right - bounds.left;
		const fitted = clamp(width, Math.min(QuickInputController.MIN_CUSTOM_WIDTH, room), room);
		return { left: this.fitLeft(this.getFreePosition().center, fitted), width: fitted };
	}

	/** The left edge that centers a quick input of the given width where it is, as far as the window has the room for that. */
	private fitLeft(center: number, width: number): number {
		const bounds = this.getFreeBounds();
		return clamp(center - (width / 2), bounds.left, Math.max(bounds.left, bounds.right - width));
	}

	/**
	 * The height of the list, and the most it can have, in a quick input that is neither docked nor anchored: it is the one
	 * the user chose or the default, down to one row and up to what the content needs and the window has room for.
	 */
	private fitListHeight(defaultHeight: number): { readonly listHeight: number; readonly maxListHeight: number } {
		const { list, tree, container } = this.ui!;

		// The list is laid out in steps of a row, so round up: rows of another height, such as separators, need the rest too.
		const contentHeight = Math.ceil((list.displayed ? list.contentHeight : tree.displayed ? tree.tree.contentHeight : 0) / QUICK_INPUT_ITEM_HEIGHT) * QUICK_INPUT_ITEM_HEIGHT;
		// Measure everything around the list from how it is laid out now. Laying it out at another height for that would scroll it.
		const renderedHeight = list.displayed ? list.height : tree.displayed ? tree.tree.getHTMLElement().clientHeight : 0;
		const chromeHeight = container.clientHeight - renderedHeight;

		const maxListHeight = Math.max(0, Math.min(contentHeight, this.dimension!.height * QUICK_INPUT_MAX_HEIGHT_RATIO - chromeHeight - QUICK_INPUT_LIST_SCROLL_INDICATOR_HEIGHT));
		return { listHeight: clamp(this.viewState?.height ?? defaultHeight, Math.min(QUICK_INPUT_ITEM_HEIGHT, maxListHeight), maxListHeight), maxListHeight };
	}

	/** Gives the quick input the width between the edges that the user drags it to, as far as the window has the room for them. */
	private resizeToEdges({ left, right }: QuickInputEdges): void {
		const bounds = this.getFreeBounds();
		const width = Math.round(clamp(right, bounds.left, bounds.right) - clamp(left, bounds.left, bounds.right));
		this.viewState = toViewState(this.viewState?.top, this.viewState?.left, this.fitWidth(width).width, this.viewState?.height);
		this.updateLayout();
	}

	/** Gives the list of the quick input the height that the user drags it to. */
	private resizeToHeight(height: number): void {
		this.viewState = toViewState(this.viewState?.top, this.viewState?.left, this.viewState?.width, height);
		this.updateLayout();
	}

	/** The width after the given change, or `undefined` when the window or the minimum width leaves no room for it. */
	private getChangedWidth(change: number): number | undefined {
		const current = this.ui!.container.clientWidth;
		const { width } = this.fitWidth(current + change);
		return Math.sign(width - current) === Math.sign(change) && change !== 0 ? width : undefined;
	}

	/** Gives the quick input its default width again. */
	private resetWidth(): void {
		this.setSize(undefined, this.viewState?.height);
	}

	/** Gives the quick input its default height again. */
	private resetHeight(): void {
		this.setSize(this.viewState?.width, undefined);
	}

	private setSize(width: number | undefined, height: number | undefined): void {
		this.viewState = toViewState(this.viewState?.top, this.viewState?.left, width, height);
		this.updateLayout();
		// The default width is laid out around the center as it is. Where that no longer fits a quick input that
		// was moved, bring it back into the window, as when it is shown.
		this.dndController!.layoutContainer();
		this.saveSize();
	}

	/** Saves the size that the user chose, along with where the quick input is. */
	private saveSize(): void {
		this.dndController!.keepPosition();
		this.saveViewState(this.viewState);
	}

	private alignOverlayInput(anchor: IRect): void {
		const style = this.ui!.container.style;
		let correction = this.overlayLayoutCorrection;
		if (!correction || correction.anchor.left !== anchor.left || correction.anchor.top !== anchor.top || correction.anchor.width !== anchor.width || correction.anchor.height !== anchor.height) {
			this.ui!.inputBox.layout();
			const input = this.ui!.filterContainer.getBoundingClientRect();
			correction = this.overlayLayoutCorrection = {
				anchor,
				left: anchor.left - input.left,
				right: input.right - (anchor.left + anchor.width),
				top: anchor.top - input.top,
				bottom: input.bottom - (anchor.top + anchor.height),
				width: anchor.width - input.width,
			};
		}

		style.width = `${parseFloat(style.width) + correction.width}px`;
		if (style.left !== 'initial') {
			style.left = `${parseFloat(style.left) + correction.left}px`;
		} else {
			style.right = `${parseFloat(style.right) + correction.right}px`;
		}
		if (style.top !== 'initial') {
			style.top = `${parseFloat(style.top) + correction.top}px`;
		} else {
			style.bottom = `${parseFloat(style.bottom) + correction.bottom}px`;
		}
	}

	applyStyles(styles: IQuickInputStyles) {
		this.styles = styles;
		this.updateStyles();
	}

	private updateStyles() {
		if (this.ui) {
			const {
				quickInputTitleBackground, quickInputBackground, quickInputForeground, widgetBorder,
			} = this.styles.widget;
			this.ui.titleBar.style.backgroundColor = quickInputTitleBackground ?? '';
			this.ui.container.style.backgroundColor = quickInputBackground ?? '';
			this.ui.container.style.color = quickInputForeground ?? '';
			this.ui.container.style.border = widgetBorder ? `1px solid ${widgetBorder}` : '';
			this.ui.list.style(this.styles.list);
			this.ui.tree.tree.style(this.styles.list);

			const content: string[] = [];
			if (this.styles.pickerGroup.pickerGroupBorder) {
				content.push(`.quick-input-list .quick-input-list-entry { border-top-color:  ${this.styles.pickerGroup.pickerGroupBorder}; }`);
			}
			if (this.styles.pickerGroup.pickerGroupForeground) {
				content.push(`.quick-input-list .quick-input-list-separator { color:  ${this.styles.pickerGroup.pickerGroupForeground}; }`);
			}
			if (this.styles.pickerGroup.pickerGroupForeground) {
				content.push(`.quick-input-list .quick-input-list-separator-as-item { color: var(--vscode-descriptionForeground); }`);
			}

			if (this.styles.keybindingLabel.keybindingLabelBackground ||
				this.styles.keybindingLabel.keybindingLabelBorder ||
				this.styles.keybindingLabel.keybindingLabelBottomBorder ||
				this.styles.keybindingLabel.keybindingLabelShadow ||
				this.styles.keybindingLabel.keybindingLabelForeground) {
				content.push('.quick-input-list .monaco-keybinding > .monaco-keybinding-key {');
				if (this.styles.keybindingLabel.keybindingLabelBackground) {
					content.push(`background-color: ${this.styles.keybindingLabel.keybindingLabelBackground};`);
				}
				if (this.styles.keybindingLabel.keybindingLabelBorder) {
					// Order matters here. `border-color` must come before `border-bottom-color`.
					content.push(`border-color: ${this.styles.keybindingLabel.keybindingLabelBorder};`);
				}
				if (this.styles.keybindingLabel.keybindingLabelBottomBorder) {
					content.push(`border-bottom-color: ${this.styles.keybindingLabel.keybindingLabelBottomBorder};`);
				}
				if (this.styles.keybindingLabel.keybindingLabelShadow) {
					content.push(`box-shadow: inset 0 -1px 0 ${this.styles.keybindingLabel.keybindingLabelShadow};`);
				}
				if (this.styles.keybindingLabel.keybindingLabelForeground) {
					content.push(`color: ${this.styles.keybindingLabel.keybindingLabelForeground};`);
				}
				content.push('}');
			}

			const newStyles = content.join('\n');
			if (newStyles !== this.ui.styleSheet.textContent) {
				this.ui.styleSheet.textContent = newStyles;
			}
		}
	}

	private loadViewState(): QuickInputViewState | undefined {
		try {
			const data = JSON.parse(this.storageService.get(VIEWSTATE_STORAGE_KEY, StorageScope.APPLICATION, '{}'));
			const viewState: {
				top?: number;
				left?: number;
				width?: number;
				height?: number;
			} = {};
			if (Number.isFinite(data.top) && Number.isFinite(data.left)) {
				viewState.top = data.top;
				viewState.left = data.left;
			}
			if (Number.isFinite(data.width) && data.width > 0) {
				viewState.width = data.width;
			}
			if (Number.isFinite(data.height) && data.height > 0) {
				viewState.height = data.height;
			}
			if (Object.keys(viewState).length) {
				return viewState;
			}
		} catch { }

		return undefined;
	}

	private saveViewState(viewState: QuickInputViewState | undefined): void {
		const isMainWindow = this.layoutService.activeContainer === this.layoutService.mainContainer;
		if (!isMainWindow) {
			return;
		}

		if (viewState !== undefined) {
			this.storageService.store(VIEWSTATE_STORAGE_KEY, JSON.stringify(viewState), StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(VIEWSTATE_STORAGE_KEY, StorageScope.APPLICATION);
		}
	}
}

export interface IQuickInputControllerHost extends ILayoutService { }

class QuickInputDragAndDropController extends Disposable {
	readonly dndViewState = observableValue<{ top?: number; left?: number; done: boolean } | undefined>(this, undefined);

	private _enabled = true;

	/**
	 * Where the user or a command put the quick input. The view state can differ from it, as a window may not have the room
	 * for this position. It is kept apart so that the quick input returns to it when there is room again.
	 */
	private _chosenPosition: { readonly top?: number; readonly left?: number };

	private readonly _snapThreshold = 20;
	private readonly _snapLineHorizontalRatio = 0.25;

	private readonly _controlsOnLeft: boolean;
	private readonly _controlsOnRight: boolean;

	private readonly _quickInputAlignmentContext: IContextKey<'center' | 'top' | undefined>;
	private readonly _alignment = observableValue<QuickInputAlignment>(this, 'top');
	readonly alignment: IObservable<QuickInputAlignment> = this._alignment;

	constructor(
		private _container: HTMLElement,
		private readonly _quickInputContainer: HTMLElement,
		private _quickInputDragAreas: { node: HTMLElement; includeChildren: boolean; excludeNodes?: HTMLElement[] }[],
		initialViewState: QuickInputViewState | undefined,
		@ILayoutService private readonly _layoutService: ILayoutService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configurationService: IConfigurationService
	) {
		super();
		this._quickInputAlignmentContext = QuickInputAlignmentContextKey.bindTo(contextKeyService);
		const customWindowControls = getWindowControlsStyle(this.configurationService) === WindowControlsStyle.CUSTOM;

		// Do not allow the widget to overflow or underflow window controls.
		// Use CSS calculations to avoid having to force layout with `.clientWidth`
		this._controlsOnLeft = customWindowControls && platform === Platform.Mac;
		this._controlsOnRight = customWindowControls && (platform === Platform.Windows || platform === Platform.Linux);
		this._registerLayoutListener();
		this.registerMouseListeners();
		this._chosenPosition = { top: initialViewState?.top, left: initialViewState?.left };
		this.dndViewState.set({ ...this._chosenPosition, done: true }, undefined);
		// Initialize alignment from restored state. The exact snap alignment will
		// be refined in layoutContainer() once pixel dimensions are available.
		if (initialViewState?.top !== undefined && initialViewState?.left !== undefined) {
			this._setAlignmentState(undefined);
		}
	}

	reparentUI(container: HTMLElement): void {
		this._container = container;
	}

	layoutContainer(dimension = this._layoutService.activeContainerDimension): void {
		if (!this._enabled) {
			return;
		}

		const { top, left } = this._chosenPosition;
		if (top !== undefined && left !== undefined) {
			this._layout(top * dimension.height, left * dimension.width - this._quickInputContainer.clientWidth / 2);
		}
	}

	/** Makes the position that the quick input has now the one to return to. */
	keepPosition(): void {
		const state = this.dndViewState.get();
		this._chosenPosition = { top: state?.top, left: state?.left };
	}

	setEnabled(enabled: boolean): void {
		this._enabled = enabled;
		this._quickInputContainer.classList.toggle('no-drag', !enabled);
	}

	private _setAlignmentState(value: 'top' | 'center' | undefined): void {
		this._quickInputAlignmentContext.set(value);
		this._alignment.set(value ?? 'custom', undefined);
	}

	setAlignment(alignment: 'top' | 'center' | { top: number; left: number }, done = true): void {
		if (alignment === 'top') {
			this.dndViewState.set({
				top: this._getTopSnapValue() / this._container.clientHeight,
				left: (this._getCenterXSnapValue() + (this._quickInputContainer.clientWidth / 2)) / this._container.clientWidth,
				done
			}, undefined);
			this._setAlignmentState('top');
		} else if (alignment === 'center') {
			this.dndViewState.set({
				top: this._getCenterYSnapValue() / this._container.clientHeight,
				left: (this._getCenterXSnapValue() + (this._quickInputContainer.clientWidth / 2)) / this._container.clientWidth,
				done
			}, undefined);
			this._setAlignmentState('center');
		} else {
			this.dndViewState.set({ top: alignment.top, left: alignment.left, done }, undefined);
			this._setAlignmentState(undefined);
		}
		this.keepPosition();
	}

	private _registerLayoutListener() {
		this._register(Event.filter(this._layoutService.onDidLayoutContainer, e => e.container === this._container)((e) => this.layoutContainer(e.dimension)));
	}

	private registerMouseListeners(): void {
		const dragArea = this._quickInputContainer;

		// Double click
		this._register(dom.addDisposableGenericMouseUpListener(dragArea, (event: MouseEvent) => {
			if (!this._enabled) {
				return;
			}

			const originEvent = new StandardMouseEvent(dom.getWindow(dragArea), event);
			if (originEvent.detail !== 2) {
				return;
			}

			// Ignore event if the target is not the drag area
			const area = this._quickInputDragAreas.find(({ node, includeChildren }) => includeChildren ? dom.isAncestor(originEvent.target, node) : originEvent.target === node);
			if (!area || area.excludeNodes?.some(node => dom.isAncestor(originEvent.target, node))) {
				return;
			}

			this.dndViewState.set({ top: undefined, left: undefined, done: true }, undefined);
			this.keepPosition();
			this._setAlignmentState('top');
		}));

		// Mouse down
		this._register(dom.addDisposableGenericMouseDownListener(dragArea, (e: MouseEvent) => {
			if (!this._enabled) {
				return;
			}

			const activeWindow = dom.getWindow(this._layoutService.activeContainer);
			const originEvent = new StandardMouseEvent(activeWindow, e);

			// Ignore event if the target is not the drag area
			const area = this._quickInputDragAreas.find(({ node, includeChildren }) => includeChildren ? dom.isAncestor(originEvent.target, node) : originEvent.target === node);
			if (!area || area.excludeNodes?.some(node => dom.isAncestor(originEvent.target, node))) {
				return;
			}

			// Mouse position offset relative to dragArea
			const dragAreaRect = this._quickInputContainer.getBoundingClientRect();
			const dragOffsetX = originEvent.browserEvent.clientX - dragAreaRect.left;
			const dragOffsetY = originEvent.browserEvent.clientY - dragAreaRect.top;

			let isMovingQuickInput = false;
			const mouseMoveListener = dom.addDisposableGenericMouseMoveListener(activeWindow, (e: MouseEvent) => {
				const mouseMoveEvent = new StandardMouseEvent(activeWindow, e);
				mouseMoveEvent.preventDefault();

				if (!isMovingQuickInput) {
					isMovingQuickInput = true;
				}

				this._layout(e.clientY - dragOffsetY, e.clientX - dragOffsetX);
			});
			const mouseUpListener = dom.addDisposableGenericMouseUpListener(activeWindow, (e: MouseEvent) => {
				if (isMovingQuickInput) {
					// Save position
					const state = this.dndViewState.get();
					this.dndViewState.set({ top: state?.top, left: state?.left, done: true }, undefined);
					this.keepPosition();
				}

				// Dispose listeners
				mouseMoveListener.dispose();
				mouseUpListener.dispose();
			});
		}));
	}

	/** The space the window controls take at the left and right of a quick input whose top is at `top`. */
	getWindowControlsInsets(top: number): { readonly left: number; readonly right: number } {
		if (top >= this._layoutService.activeContainerOffset.top) {
			return { left: 0, right: 0 };
		}
		const zoomFactor = getZoomFactor(dom.getActiveWindow());
		return { left: this._controlsOnLeft ? 80 / zoomFactor : 0, right: this._controlsOnRight ? 140 / zoomFactor : 0 };
	}

	private _layout(topCoordinate: number, leftCoordinate: number) {
		const snapCoordinateYTop = this._getTopSnapValue();
		const snapCoordinateY = this._getCenterYSnapValue();
		const snapCoordinateX = this._getCenterXSnapValue();
		// Make sure the quick input is not moved outside the container
		topCoordinate = Math.max(0, Math.min(topCoordinate, this._container.clientHeight - this._quickInputContainer.offsetHeight));

		const insets = this.getWindowControlsInsets(topCoordinate);
		leftCoordinate = clamp(leftCoordinate, insets.left, Math.max(insets.left, this._container.clientWidth - this._quickInputContainer.offsetWidth - insets.right));

		const snappingToTop = Math.abs(topCoordinate - snapCoordinateYTop) < this._snapThreshold;
		topCoordinate = snappingToTop ? snapCoordinateYTop : topCoordinate;
		const snappingToCenter = Math.abs(topCoordinate - snapCoordinateY) < this._snapThreshold;
		topCoordinate = snappingToCenter ? snapCoordinateY : topCoordinate;
		const top = topCoordinate / this._container.clientHeight;

		// Make sure the quick input is not moved outside the container
		leftCoordinate = Math.max(0, Math.min(leftCoordinate, this._container.clientWidth - this._quickInputContainer.offsetWidth));
		const snappingToCenterX = Math.abs(leftCoordinate - snapCoordinateX) < this._snapThreshold;
		leftCoordinate = snappingToCenterX ? snapCoordinateX : leftCoordinate;

		const b = this._container.clientWidth;
		const c = this._quickInputContainer.clientWidth;
		const d = leftCoordinate;
		const left = (d + c / 2) / b;

		this.dndViewState.set({ top, left, done: false }, undefined);
		if (snappingToCenterX) {
			if (snappingToTop) {
				this._setAlignmentState('top');
				return;
			} else if (snappingToCenter) {
				this._setAlignmentState('center');
				return;
			}
		}
		this._setAlignmentState(undefined);
	}

	private _getTopSnapValue() {
		return this._layoutService.activeContainerOffset.quickPickTop;
	}

	private _getCenterYSnapValue() {
		return Math.round(this._container.clientHeight * this._snapLineHorizontalRatio);
	}

	private _getCenterXSnapValue() {
		return Math.round(this._container.clientWidth / 2) - Math.round(this._quickInputContainer.clientWidth / 2);
	}
}

/**
 * Lets the user resize the quick input by dragging its left, right or bottom edge or a bottom corner, or reset its width or
 * height by double-clicking one.
 * The edges are hidden in a quick input that cannot be moved (see `.no-drag` in quickInput.css), which has a size of its own.
 */
class QuickInputResizeController extends Disposable {
	private readonly _onDidResize = this._register(new Emitter<QuickInputEdges>());
	/** Fires with where the user drags the edges to: the dragged edge follows the pointer, and the other edge mirrors it. */
	readonly onDidResize = this._onDidResize.event;

	private readonly _onDidEndResize = this._register(new Emitter<void>());
	readonly onDidEndResize = this._onDidEndResize.event;

	private readonly _onDidReset = this._register(new Emitter<void>());
	readonly onDidReset = this._onDidReset.event;

	private readonly _onDidResizeHeight = this._register(new Emitter<number>());
	/** Fires with the height of the list that the user drags the bottom edge to. */
	readonly onDidResizeHeight = this._onDidResizeHeight.event;

	private readonly _onDidResetHeight = this._register(new Emitter<void>());
	readonly onDidResetHeight = this._onDidResetHeight.event;

	private readonly _leftSash: Sash;
	private readonly _rightSash: Sash;
	private readonly _bottomSash: Sash;
	private _heightLayout: QuickInputHeightLayout = { height: 0, requestedHeight: 0, minHeight: 0, maxHeight: 0 };

	constructor(quickInputContainer: HTMLElement) {
		super();
		this._leftSash = this._createEdge(quickInputContainer, 'left');
		this._rightSash = this._createEdge(quickInputContainer, 'right');
		this._bottomSash = this._createBottomEdge(quickInputContainer);
		this.layoutHeight(this._heightLayout);
	}

	/** Updates the height that the bottom edge resizes, and its limits. */
	layoutHeight(layout: QuickInputHeightLayout): void {
		this._heightLayout = layout;
		const { height, minHeight, maxHeight } = layout;
		const enabled = maxHeight > minHeight;
		this._bottomSash.state = !enabled ? SashState.Disabled
			: height <= minHeight ? SashState.AtMinimum
				: height >= maxHeight ? SashState.AtMaximum : SashState.Enabled;
		// The corners resize both ways
		this._bottomSash.orthogonalStartSash = enabled ? this._leftSash : undefined;
		this._bottomSash.orthogonalEndSash = enabled ? this._rightSash : undefined;
	}

	/** The height after the given change, or `undefined` when the content or the window leaves no room for it. */
	getChangedHeight(change: number, from = this._heightLayout): number | undefined {
		// Filtering can leave less content than the height asked for. Growing then has no visible effect, so keep that height.
		if (change === 0 || (from.requestedHeight > from.maxHeight && change > 0)) {
			return undefined;
		}
		const { minHeight, maxHeight } = this._heightLayout;
		const current = clamp(from.requestedHeight, from.minHeight, from.maxHeight);
		const changed = clamp(current + change, minHeight, maxHeight);
		return changed === current ? undefined : changed;
	}

	private _createBottomEdge(quickInputContainer: HTMLElement): Sash {
		const edge = dom.append(quickInputContainer, $('.quick-input-resize-edge.bottom'));
		const sash = this._register(new Sash(edge, { getHorizontalSashTop: () => 0 }, { orientation: Orientation.HORIZONTAL, orthogonalEdge: OrthogonalEdge.South }));
		sash.layout();

		let start = this._heightLayout;
		this._register(sash.onDidStart(() => start = this._heightLayout));
		this._register(sash.onDidChange(e => {
			// Back where the drag started, the height is the one from then
			const height = this.getChangedHeight(e.currentY - e.startY, start) ?? start.requestedHeight;
			if (height !== this._heightLayout.requestedHeight) {
				this._onDidResizeHeight.fire(height);
			}
		}));
		this._register(sash.onDidEnd(() => this._onDidEndResize.fire()));
		this._register(sash.onDidReset(() => this._onDidResetHeight.fire()));
		return sash;
	}

	private _createEdge(quickInputContainer: HTMLElement, side: 'left' | 'right'): Sash {
		// A zero-width strip that CSS pins to the edge, so the sash follows the edge without being laid out again
		const edge = dom.append(quickInputContainer, $(`.quick-input-resize-edge.${side}`));
		const sash = this._register(new Sash(edge, { getVerticalSashLeft: () => 0 }, { orientation: Orientation.VERTICAL }));
		sash.layout();

		let start: QuickInputEdges = { left: 0, right: 0 };
		this._register(sash.onDidStart(() => start = { left: quickInputContainer.offsetLeft, right: quickInputContainer.offsetLeft + quickInputContainer.clientWidth }));
		this._register(sash.onDidChange(e => {
			const outwards = (side === 'left' ? -1 : 1) * (e.currentX - e.startX);
			this._onDidResize.fire({ left: start.left - outwards, right: start.right + outwards });
		}));
		this._register(sash.onDidEnd(() => this._onDidEndResize.fire()));
		this._register(sash.onDidReset(() => this._onDidReset.fire()));
		return sash;
	}
}
