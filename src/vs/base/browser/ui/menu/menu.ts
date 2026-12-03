/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getVisibleWCOTitlebarAreaRect, isFirefox } from '../../browser.js';
import { EventType as TouchEventType, Gesture } from '../../touch.js';
import { $, addDisposableListener, append, clearNode, Dimension, EventHelper, EventLike, EventType, getActiveElement, getDomNodeZoomLevel, getWindow, IDomNodePagePosition, isAncestor, isHTMLElement, isInShadowDOM, ModifierKeyEmitter } from '../../dom.js';
import { createStyleSheet } from '../../domStylesheets.js';
import { StandardKeyboardEvent } from '../../keyboardEvent.js';
import { StandardMouseEvent } from '../../mouseEvent.js';
import { ActionBar, ActionsOrientation, IActionViewItemProvider } from '../actionbar/actionbar.js';
import { ActionViewItem, BaseActionViewItem, IActionViewItemOptions } from '../actionbar/actionViewItems.js';
import { avoidWindowControlsOverlay } from '../contextview/windowControlsOverlay.js';
import { DomScrollableElement } from '../scrollbar/scrollableElement.js';
import { Action, EmptySubmenuAction, getActionForAltMode, IAction, IActionRunner, Separator, SubmenuAction } from '../../../common/actions.js';
import { RunOnceScheduler } from '../../../common/async.js';
import { Codicon } from '../../../common/codicons.js';
import { getCodiconFontCharacters } from '../../../common/codiconsUtil.js';
import { ThemeIcon } from '../../../common/themables.js';
import { Emitter, Event } from '../../../common/event.js';
import { stripIcons } from '../../../common/iconLabels.js';
import { KeyCode } from '../../../common/keyCodes.js';
import { ResolvedKeybinding } from '../../../common/keybindings.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { isLinux, isMacintosh } from '../../../common/platform.js';
import { ScrollbarVisibility, ScrollEvent } from '../../../common/scrollable.js';
import * as strings from '../../../common/strings.js';
import { AnchorAlignment, layout, LayoutAnchorMode, LayoutAnchorPosition } from '../../../common/layout.js';
import { CONTEXT_VIEW_CLOSE_ANIMATION_DURATION_VARIABLE, CONTEXT_VIEW_MENU_MOTION_BACKDROP_OPACITY_VARIABLE, CONTEXT_VIEW_MENU_MOTION_CLOSE_START_OPACITY_VARIABLE, CONTEXT_VIEW_MENU_MOTION_CLOSE_START_TRANSFORM_VARIABLE, CONTEXT_VIEW_MENU_MOTION_CLOSING_CLASS, CONTEXT_VIEW_MENU_MOTION_EASING, CONTEXT_VIEW_MENU_MOTION_OPEN_DURATION_MS, CONTEXT_VIEW_MENU_MOTION_SHADOW_VARIABLE } from '../contextview/contextview.js';

export const MENU_MNEMONIC_REGEX = /\(&([^\s&])\)|(^|[^&])&([^\s&])/;
export const MENU_ESCAPED_MNEMONIC_REGEX = /(&amp;)?(&amp;)([^\s&])/g;
const FROSTED_GLASS_MENU_OPEN_ANIMATION = 'frosted-glass-menu-motion-open';



export enum HorizontalDirection {
	Right,
	Left
}

export enum VerticalDirection {
	Above,
	Below
}

export interface IMenuDirection {
	horizontal: HorizontalDirection;
	vertical: VerticalDirection;
}

/** Where to show the content of a {@link MenuContentAction}, and the most it may occupy when it does not fit whole. */
export interface IMenuContentLayout {
	readonly top: number;
	readonly left: number;
	readonly maxWidth?: number;
	readonly maxHeight?: number;
}

/**
 * Places menu content that cannot fit beside its {@link row} on either side. Unlike a text submenu, which may
 * overlap its parent, the content opens below or above the row so the row and its trigger stay visible.
 * When neither fits whole, the content scrolls in the larger space, or in the whole window when that space
 * cannot show at least half of it.
 */
export function layoutMenuContentAround(windowDimensions: Dimension, content: Dimension, row: IDomNodePagePosition): IMenuContentLayout {
	const maxWidth = content.width > windowDimensions.width ? windowDimensions.width : undefined;
	const left = layout(windowDimensions.width, maxWidth ?? content.width, { position: LayoutAnchorPosition.Before, offset: row.left, size: row.width, mode: LayoutAnchorMode.ALIGN }).position;
	const vertical = layout(windowDimensions.height, content.height, { position: LayoutAnchorPosition.Before, offset: row.top, size: row.height });
	if (vertical.result !== 'overlap') {
		return { top: vertical.position, left, maxWidth };
	}
	const below = windowDimensions.height - row.top - row.height;
	const above = row.top;
	const space = Math.max(below, above);
	if (space < content.height / 2) {
		return { top: 0, left, maxWidth, maxHeight: windowDimensions.height };
	}
	return below >= above
		? { top: row.top + row.height, left, maxWidth, maxHeight: below }
		: { top: 0, left, maxWidth, maxHeight: above };
}

/**
 * Keeps open menu content that changed size at {@link position}, moving it only as far as it must to fit the window,
 * so the part under the pointer stays under it. Content larger than the window scrolls in the whole window.
 */
function keepMenuContentInWindow(windowDimensions: Dimension, content: Dimension, position: { readonly top: number; readonly left: number }): IMenuContentLayout {
	const maxWidth = content.width > windowDimensions.width ? windowDimensions.width : undefined;
	const maxHeight = content.height > windowDimensions.height ? windowDimensions.height : undefined;
	return {
		top: Math.max(0, Math.min(position.top, windowDimensions.height - (maxHeight ?? content.height))),
		left: Math.max(0, Math.min(position.left, windowDimensions.width - (maxWidth ?? content.width))),
		maxWidth,
		maxHeight,
	};
}

/**
 * Whether a pointer that moved from {@link from} to {@link to} is heading for {@link target}: `to` lies in the
 * triangle between `from` and the edge of `target` that faces it.
 */
function isPointerMovingToward(from: { readonly x: number; readonly y: number }, to: { readonly x: number; readonly y: number }, target: DOMRect): boolean {
	let edge: [number, number, number, number];
	if (target.left >= from.x) {
		edge = [target.left, target.top, target.left, target.bottom];
	} else if (target.right <= from.x) {
		edge = [target.right, target.top, target.right, target.bottom];
	} else if (target.top >= from.y) {
		edge = [target.left, target.top, target.right, target.top];
	} else if (target.bottom <= from.y) {
		edge = [target.left, target.bottom, target.right, target.bottom];
	} else {
		return false;
	}
	const [ax, ay, bx, by] = edge;
	const side = (x1: number, y1: number, x2: number, y2: number) => (x2 - x1) * (to.y - y1) - (y2 - y1) * (to.x - x1);
	const d1 = side(from.x, from.y, ax, ay);
	const d2 = side(ax, ay, bx, by);
	const d3 = side(bx, by, from.x, from.y);
	return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

export interface IMenuOptions {
	context?: unknown;
	actionViewItemProvider?: IActionViewItemProvider;
	actionRunner?: IActionRunner;
	getKeyBinding?: (action: IAction) => ResolvedKeybinding | undefined;
	/**
	 * Returns the title of the group an action belongs to. The menu shows the title of a group's
	 * first action as a header above the group, unless a separator with a label introduces it.
	 */
	getGroupTitle?: (action: IAction) => string | undefined;
	ariaLabel?: string;
	enableMnemonics?: boolean;
	anchorAlignment?: AnchorAlignment;
	expandDirection?: IMenuDirection;
	useEventAsContext?: boolean;
	submenuIds?: Set<string>;
	/** Shows each action's icon class in the leading column, where checked items show their checkmark. */
	actionIcons?: boolean;
}

export interface IMenuStyles {
	shadowColor: string | undefined;
	borderColor: string | undefined;
	foregroundColor: string | undefined;
	backgroundColor: string | undefined;
	selectionForegroundColor: string | undefined;
	selectionBackgroundColor: string | undefined;
	selectionBorderColor: string | undefined;
	separatorColor: string | undefined;
	scrollbarShadow: string | undefined;
	scrollbarSliderBackground: string | undefined;
	scrollbarSliderHoverBackground: string | undefined;
	scrollbarSliderActiveBackground: string | undefined;
}

export interface IMenuContent extends IDisposable {
	/**
	 * @param selectFirst `true` when opened by click or keyboard, so the first control should take focus.
	 * Pointer hover passes `false`, which keeps the pointer flow and only moves focus into the content.
	 */
	focus(selectFirst?: boolean): void;
	layout?(): void;
	/** Keeps the menu open while the window loses focus, for example while an operating system picker inserts text into the content. */
	retainOnWindowBlur?(): boolean;
}

export interface IMenuContentDelegate {
	close(): void;
	closeAll(): void;
	/** Positions the content again after its size changed. */
	layout?(): void;
}

/** HTML menus host the content as a submenu; native menus use the ordinary label, or {@link nativeLabel}, and action. */
export class MenuContentAction extends Action {
	constructor(
		id: string,
		label: string,
		readonly render: (container: HTMLElement, delegate: IMenuContentDelegate) => IMenuContent,
		run: () => Promise<void>,
		/** The label of a native menu, whose item opens the content on its own rather than as a submenu. */
		readonly nativeLabel?: string,
	) {
		super(id, label, undefined, true, run);
	}
}

export const unthemedMenuStyles: IMenuStyles = {
	shadowColor: undefined,
	borderColor: undefined,
	foregroundColor: undefined,
	backgroundColor: undefined,
	selectionForegroundColor: undefined,
	selectionBackgroundColor: undefined,
	selectionBorderColor: undefined,
	separatorColor: undefined,
	scrollbarShadow: undefined,
	scrollbarSliderBackground: undefined,
	scrollbarSliderHoverBackground: undefined,
	scrollbarSliderActiveBackground: undefined
};

interface ISubMenuData {
	parent: Menu;
	submenu?: Menu | IMenuContent;
}

export class Menu extends ActionBar {
	private mnemonics: Map<string, Array<BaseMenuActionViewItem>>;
	private scrollableElement: DomScrollableElement;
	private menuElement: HTMLElement;
	static globalStyleSheet: HTMLStyleElement;
	protected styleSheet: HTMLStyleElement | undefined;
	private readonly _onDidRequestClose = this._register(new Emitter<void>());
	private readonly parentData: ISubMenuData;

	override get onDidCancel(): Event<void> { return Event.any(super.onDidCancel, this._onDidRequestClose.event); }

	constructor(container: HTMLElement, actions: ReadonlyArray<IAction>, options: IMenuOptions, private readonly menuStyles: IMenuStyles, private readonly parentMenu?: Menu) {
		container.classList.add('monaco-menu-container');
		container.setAttribute('role', 'presentation');
		const menuElement = document.createElement('div');
		menuElement.classList.add('monaco-menu');
		menuElement.setAttribute('role', 'presentation');
		const actionIcons = !!options.actionIcons;

		super(menuElement, {
			orientation: ActionsOrientation.VERTICAL,
			actionViewItemProvider: action => this.doGetActionViewItem(action, options, this.parentData, actionIcons),
			context: options.context,
			actionRunner: options.actionRunner,
			ariaLabel: options.ariaLabel,
			ariaRole: 'menu',
			focusOnlyEnabledItems: true,
			triggerKeys: { keys: [KeyCode.Enter, ...(isMacintosh || isLinux ? [KeyCode.Space] : [])], keyDown: true }
		});

		this.menuElement = menuElement;

		this.actionsList.tabIndex = 0;

		this.initializeOrUpdateStyleSheet(container, menuStyles);

		this._register(Gesture.addTarget(menuElement));

		this._register(addDisposableListener(menuElement, EventType.KEY_DOWN, (e) => {
			if (isHTMLElement(e.target) && e.target.closest('.monaco-menu-content')) {
				return;
			}
			this.setKeyboardNavigation(true);
			const event = new StandardKeyboardEvent(e);

			// Stop tab navigation of menus
			if (event.equals(KeyCode.Tab)) {
				e.preventDefault();
			}
		}, true));

		if (options.enableMnemonics) {
			this._register(addDisposableListener(menuElement, EventType.KEY_DOWN, (e) => {
				const key = e.key.toLocaleLowerCase();
				const actions = this.mnemonics.get(key);
				if (actions !== undefined) {
					EventHelper.stop(e, true);

					if (actions.length === 1) {
						if (actions[0] instanceof SubmenuMenuActionViewItem && actions[0].container) {
							this.focusItemByElement(actions[0].container);
						}

						actions[0].onClick(e);
					}

					if (actions.length > 1) {
						const action = actions.shift();
						if (action && action.container) {
							this.focusItemByElement(action.container);
							actions.push(action);
						}

						this.mnemonics.set(key, actions);
					}
				}
			}));
		}

		if (isLinux) {
			this._register(addDisposableListener(menuElement, EventType.KEY_DOWN, e => {
				const event = new StandardKeyboardEvent(e);

				if (event.equals(KeyCode.Home) || event.equals(KeyCode.PageUp)) {
					this.focusedItem = this.viewItems.length - 1;
					this.focusNext();
					EventHelper.stop(e, true);
				} else if (event.equals(KeyCode.End) || event.equals(KeyCode.PageDown)) {
					this.focusedItem = 0;
					this.focusPrevious();
					EventHelper.stop(e, true);
				}
			}));
		}

		this._register(addDisposableListener(this.domNode, EventType.MOUSE_OUT, e => {
			const relatedTarget = e.relatedTarget as HTMLElement;
			if (!isAncestor(relatedTarget, this.domNode)) {
				// A pointer leaving the window, as for an operating system emoji picker, leaves focus in open content
				if (!relatedTarget && isAncestor(getActiveElement(), this.getOpenContentElement() ?? null)) {
					e.stopPropagation();
					return;
				}
				this.focusedItem = undefined;
				this.updateFocus();
				e.stopPropagation();
			}
		}));

		const resolveActionItem = (eventTarget: EventTarget | null): HTMLElement | undefined => {
			let target = eventTarget as HTMLElement | null;
			if (!target || !isAncestor(target, this.actionsList) || target === this.actionsList || target.closest('.monaco-menu-content')) {
				return undefined;
			}

			while (target.parentElement !== this.actionsList && target.parentElement !== null) {
				target = target.parentElement;
			}

			return target.classList.contains('action-item') ? target : undefined;
		};

		// Hover intent: while the pointer travels from a row toward its open content, the rows it crosses on
		// the way do not take the hover, so they neither focus nor close the content. A pause on a row hands it the hover.
		// The triangle's apex stays where the travel began, because single pointer steps are too coarse to aim with.
		let travelOrigin: { x: number; y: number } | undefined;
		let pendingHover: { target: EventTarget; x: number; y: number } | undefined;
		let replayingHover = false;
		const hoverIntent = this._register(new RunOnceScheduler(() => {
			const pending = pendingHover;
			pendingHover = undefined;
			if (pending) {
				travelOrigin = { x: pending.x, y: pending.y };
				// Replay even when the content closed meanwhile, since the pointer still rests on the row
				replayingHover = true;
				try {
					pending.target.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, clientX: pending.x, clientY: pending.y, movementX: 1 }));
				} finally {
					replayingHover = false;
				}
			}
		}, 300));
		const cancelHoverIntent = () => {
			pendingHover = undefined;
			hoverIntent.cancel();
		};
		this._register(addDisposableListener(this.actionsList, EventType.MOUSE_MOVE, e => {
			if (replayingHover || (e.movementX === 0 && e.movementY === 0)) {
				return;
			}
			const from = travelOrigin;
			const to = { x: e.clientX, y: e.clientY };
			const content = this.getOpenContentElement();
			const target = resolveActionItem(e.target);
			if (content && target && from && content.parentElement !== target && isPointerMovingToward(from, to, content.getBoundingClientRect())) {
				// The row is crossed on the way to the content; it takes the hover only if the pointer rests on it
				e.stopPropagation();
				pendingHover = { target: e.target!, x: to.x, y: to.y };
				hoverIntent.schedule();
			} else {
				travelOrigin = to;
				cancelHoverIntent();
			}
		}, true));
		this._register(addDisposableListener(menuElement, EventType.KEY_DOWN, cancelHoverIntent, true));
		this._register(addDisposableListener(this.domNode, EventType.MOUSE_OUT, e => {
			if (!isAncestor(e.relatedTarget as HTMLElement | null, this.domNode)) {
				travelOrigin = undefined;
				cancelHoverIntent();
			}
		}, true));

		this._register(addDisposableListener(this.actionsList, EventType.MOUSE_MOVE, e => {
			if (e.movementX === 0 && e.movementY === 0) {
				return;
			}
			const target = resolveActionItem(e.target);
			if (!target) {
				return;
			}
			this.setKeyboardNavigation(false);

			const lastFocusedItem = this.focusedItem;
			const withinFocusedItem = lastFocusedItem !== undefined && this.actionsList.children[lastFocusedItem] === target;
			// Moving within the focused item is the common case; skip the item lookup for it
			if (withinFocusedItem) {
				return;
			}

			this.setFocusedItem(target);

			if (lastFocusedItem !== this.focusedItem) {
				this.updateFocus();
			}
		}));

		this._register(addDisposableListener(this.actionsList, EventType.MOUSE_DOWN, e => {
			if (resolveActionItem(e.target)) {
				this.setKeyboardNavigation(false);
			}
		}, true));

		// Support touch on actions list to focus items (needed for submenus)
		this._register(Gesture.addTarget(this.actionsList));
		this._register(addDisposableListener(this.actionsList, TouchEventType.Tap, e => {
			const target = resolveActionItem(e.initialTarget);
			if (!target) {
				return;
			}
			this.setKeyboardNavigation(false);

			const lastFocusedItem = this.focusedItem;
			this.setFocusedItem(target);

			if (lastFocusedItem !== this.focusedItem) {
				this.updateFocus();
			}
		}));


		this.parentData = {
			parent: this
		};

		this.mnemonics = new Map<string, Array<BaseMenuActionViewItem>>();

		// Scroll Logic
		this.scrollableElement = this._register(new DomScrollableElement(menuElement, {
			alwaysConsumeMouseWheel: true,
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Visible,
			verticalScrollbarSize: 7,
			handleMouseWheel: true,
			useShadows: true
		}));

		const scrollElement = this.scrollableElement.getDomNode();
		scrollElement.style.position = '';

		this.styleScrollElement(scrollElement, menuStyles);

		// Support scroll on menu drag
		this._register(addDisposableListener(menuElement, TouchEventType.Change, e => {
			EventHelper.stop(e, true);

			const scrollTop = this.scrollableElement.getScrollPosition().scrollTop;
			this.scrollableElement.setScrollPosition({ scrollTop: scrollTop - e.translationY });
		}));

		this._register(addDisposableListener(scrollElement, EventType.MOUSE_UP, e => {
			// Absorb clicks in menu dead space https://github.com/microsoft/vscode/issues/63575
			// We do this on the scroll element so the scroll bar doesn't dismiss the menu either
			e.preventDefault();
		}));

		const window = getWindow(container);
		const containerZoom = getDomNodeZoomLevel(container);
		menuElement.style.maxHeight = `${Math.max(10, (window.innerHeight - container.getBoundingClientRect().top - 35) / containerZoom)}px`;

		this.push(cleanMenuActions(actions, options.submenuIds, options.getGroupTitle), { icon: true, label: true, isMenu: true });

		container.appendChild(this.scrollableElement.getDomNode());
		this.scrollableElement.scanDomNode();

		this.viewItems.filter(item => !(item instanceof MenuSeparatorActionViewItem)).forEach((item, index, array) => {
			(item as BaseMenuActionViewItem).updatePositionInSet(index + 1, array.length);
		});

		// Describe the items of a group by the group's header
		let headerId: string | undefined;
		for (const item of this.viewItems) {
			if (item instanceof MenuSeparatorActionViewItem) {
				headerId = item.headerId;
			} else if (headerId && item instanceof BaseMenuActionViewItem) {
				item.setDescribedBy(headerId);
			}
		}

		this._register(ModifierKeyEmitter.getInstance().event(() => {
			this.mnemonics.clear();
			for (const item of this.viewItems) {
				if (item instanceof BaseMenuActionViewItem) {
					item.updateAlternativeAction();
					if (options.enableMnemonics) {
						this._registerMnemonic(item);
					}
				}
			}
			this.scrollableElement.scanDomNode();
		}));
	}

	private setKeyboardNavigation(keyboardNavigation: boolean): void {
		this.menuElement.classList.toggle('keyboard-navigation', keyboardNavigation);
		this.menuElement.classList.toggle('mouse-navigation', !keyboardNavigation);
	}

	private initializeOrUpdateStyleSheet(container: HTMLElement, style: IMenuStyles): void {
		if (!this.styleSheet) {
			if (isInShadowDOM(container)) {
				this.styleSheet = createStyleSheet(container);
			} else {
				Menu.ensureGlobalStyleSheet();
				this.styleSheet = Menu.globalStyleSheet;
			}
		}
		this.styleSheet.textContent = getMenuWidgetCSS(style, isInShadowDOM(container));
	}

	/**
	 * Ensures the shared menu stylesheet exists, for content such as {@link MenuContentAction} panels shown without a menu.
	 * {@link style} fills it only when no menu has styled it yet.
	 */
	static ensureGlobalStyleSheet(style?: IMenuStyles): void {
		if (!Menu.globalStyleSheet) {
			Menu.globalStyleSheet = createStyleSheet();
			if (style) {
				Menu.globalStyleSheet.textContent = getMenuWidgetCSS(style, false);
			}
		}
	}

	private styleScrollElement(scrollElement: HTMLElement, style: IMenuStyles): void {

		const fgColor = style.foregroundColor ?? '';
		const bgColor = style.backgroundColor ?? '';
		const borderRadius = 'var(--vscode-cornerRadius-large)';

		scrollElement.style.borderRadius = borderRadius;
		scrollElement.style.color = fgColor;
		scrollElement.style.backgroundColor = bgColor;
	}

	override getContainer(): HTMLElement {
		return this.scrollableElement.getDomNode();
	}

	get onScroll(): Event<ScrollEvent> {
		return this.scrollableElement.onScroll;
	}

	get scrollOffset(): number {
		return this.menuElement.scrollTop;
	}

	/** Whether an open submenu or content asks to stay open while the window loses focus. */
	retainOnWindowBlur(): boolean {
		const submenu = this.parentData.submenu;
		if (!submenu) {
			return false;
		}
		return submenu instanceof Menu ? submenu.retainOnWindowBlur() : !!submenu.retainOnWindowBlur?.();
	}

	/** The element of the open {@link MenuContentAction} content, if any. */
	private getOpenContentElement(): HTMLElement | undefined {
		const submenu = this.parentData.submenu;
		if (!submenu || submenu instanceof Menu) {
			return undefined;
		}
		for (const item of this.viewItems) {
			const element = item instanceof SubmenuMenuActionViewItem ? item.getOpenContentElement() : undefined;
			if (element) {
				return element;
			}
		}
		return undefined;
	}

	close(): void {
		if (this.parentMenu) {
			this.parentMenu.close();
		} else {
			this._onDidRequestClose.fire();
		}
	}

	trigger(index: number): void {
		if (index <= this.viewItems.length && index >= 0) {
			const item = this.viewItems[index];
			if (item instanceof SubmenuMenuActionViewItem) {
				super.focus(index);
				item.open(true);
			} else if (item instanceof BaseMenuActionViewItem) {
				super.run(item._action, item._context);
			} else {
				return;
			}
		}
	}

	/**
	 * Returns the index of the item that shows the given action, or -1. It can differ from the action's
	 * index in the actions the menu was created with, since the menu adds group headers and removes
	 * redundant separators.
	 */
	indexOfAction(action: IAction): number {
		return this.viewItems.findIndex(item => (item instanceof BaseActionViewItem ? item._action : item.action) === action);
	}

	private focusItemByElement(element: HTMLElement) {
		const lastFocusedItem = this.focusedItem;
		this.setFocusedItem(element);

		if (lastFocusedItem !== this.focusedItem) {
			this.updateFocus();
		}
	}

	private setFocusedItem(element: HTMLElement): void {
		for (let i = 0; i < this.actionsList.children.length; i++) {
			const elem = this.actionsList.children[i];
			if (element === elem) {
				this.focusedItem = i;
				break;
			}
		}
	}

	protected override updateFocus(fromRight?: boolean): void {
		super.updateFocus(fromRight, true, true);

		if (typeof this.focusedItem !== 'undefined') {
			// Workaround for #80047 caused by an issue in chromium
			// https://bugs.chromium.org/p/chromium/issues/detail?id=414283
			// When that's fixed, just call this.scrollableElement.scanDomNode()
			this.scrollableElement.setScrollPosition({
				scrollTop: Math.round(this.menuElement.scrollTop)
			});
		}
	}

	private doGetActionViewItem(action: IAction, options: IMenuOptions, parentData: ISubMenuData, actionIcons: boolean): BaseActionViewItem {
		if (action instanceof Separator) {
			return new MenuSeparatorActionViewItem(options.context, action, { icon: true }, this.menuStyles);
		} else if (action instanceof SubmenuAction || action instanceof MenuContentAction) {
			const menuActionViewItem = new SubmenuMenuActionViewItem(action, action instanceof SubmenuAction ? action.actions : [], parentData, { ...options, submenuIds: new Set([...(options.submenuIds || []), action.id]) }, this.menuStyles, action instanceof MenuContentAction ? action : undefined);

			if (options.enableMnemonics) {
				this._registerMnemonic(menuActionViewItem);
			}

			return menuActionViewItem;
		} else {
			const menuItemOptions: IMenuItemOptions = {
				enableMnemonics: options.enableMnemonics,
				useEventAsContext: options.useEventAsContext,
				getKeyBinding: options.getKeyBinding,
				actionIcon: actionIcons,
			};

			const menuActionViewItem = new BaseMenuActionViewItem(options.context, action, menuItemOptions, this.menuStyles);

			if (options.enableMnemonics) {
				this._registerMnemonic(menuActionViewItem);
			}

			return menuActionViewItem;
		}
	}

	private _registerMnemonic(item: BaseMenuActionViewItem): void {
		const mnemonic = item.getMnemonic();
		if (mnemonic && item.isEnabled()) {
			const items = this.mnemonics.get(mnemonic);
			if (items) {
				items.push(item);
			} else {
				this.mnemonics.set(mnemonic, [item]);
			}
		}
	}
}

interface IMenuItemOptions extends IActionViewItemOptions {
	readonly enableMnemonics?: boolean;
	readonly getKeyBinding?: IMenuOptions['getKeyBinding'];
	/** Shows the action's icon class in the leading column, unless the item is checked. */
	readonly actionIcon?: boolean;
}

class BaseMenuActionViewItem extends BaseActionViewItem {

	public container: HTMLElement | undefined;

	protected override options: IMenuItemOptions;
	protected item: HTMLElement | undefined;

	private runOnceToEnableMouseUp: RunOnceScheduler;
	private label: HTMLElement | undefined;
	private check: HTMLElement | undefined;
	private actionIconElement: HTMLElement | undefined;
	private mnemonic: string | undefined;
	private cssClass: string;
	private _displayedAction: IAction;
	private _keybinding: HTMLElement | undefined;

	override get action(): IAction {
		return this._displayedAction;
	}

	constructor(ctx: unknown, action: IAction, options: IMenuItemOptions, protected readonly menuStyle: IMenuStyles) {
		options = {
			...options,
			isMenu: true,
			icon: options.icon !== undefined ? options.icon : false,
			label: options.label !== undefined ? options.label : true,
		};
		super(action, action, options);

		this._displayedAction = getActionForAltMode(action, ModifierKeyEmitter.getInstance().keyStatus);
		this.options = options;
		this.cssClass = '';

		// Set mnemonic
		if (this.options.label && options.enableMnemonics) {
			const label = this.action.label;
			if (label) {
				const matches = MENU_MNEMONIC_REGEX.exec(label);
				if (matches) {
					this.mnemonic = (!!matches[1] ? matches[1] : matches[3]).toLocaleLowerCase();
				}
			}
		}

		// Add mouse up listener later to avoid accidental clicks
		this.runOnceToEnableMouseUp = new RunOnceScheduler(() => {
			if (!this.element) {
				return;
			}

			this._register(addDisposableListener(this.element, EventType.MOUSE_UP, e => {
				// removed default prevention as it conflicts
				// with BaseActionViewItem #101537
				// add back if issues arise and link new issue
				EventHelper.stop(e, true);

				// See https://developer.mozilla.org/en-US/Add-ons/WebExtensions/Interact_with_the_clipboard
				// > Writing to the clipboard
				// > You can use the "cut" and "copy" commands without any special
				// permission if you are using them in a short-lived event handler
				// for a user action (for example, a click handler).

				// => to get the Copy and Paste context menu actions working on Firefox,
				// there should be no timeout here
				if (isFirefox) {
					const mouseEvent = new StandardMouseEvent(getWindow(this.element), e);

					// Allowing right click to trigger the event causes the issue described below,
					// but since the solution below does not work in FF, we must disable right click
					if (mouseEvent.rightButton) {
						return;
					}

					this.onClick(e);
				}

				// In all other cases, set timeout to allow context menu cancellation to trigger
				// otherwise the action will destroy the menu and a second context menu
				// will still trigger for right click.
				else {
					setTimeout(() => {
						this.onClick(e);
					}, 0);
				}
			}));

			this._register(addDisposableListener(this.element, EventType.CONTEXT_MENU, e => {
				EventHelper.stop(e, true);
			}));
		}, 100);

		this._register(this.runOnceToEnableMouseUp);
	}

	override render(container: HTMLElement): void {
		super.render(container);

		if (!this.element) {
			return;
		}

		this.container = container;

		this.item = append(this.element, $('a.action-menu-item'));
		if (this._action.id === Separator.ID) {
			// A separator is a presentation item
			this.item.setAttribute('role', 'presentation');
		} else {
			this.item.setAttribute('role', 'menuitem');
			if (this.mnemonic) {
				this.item.setAttribute('aria-keyshortcuts', `${this.mnemonic}`);
			}
		}

		this.check = append(this.item, $('span.menu-item-check' + ThemeIcon.asCSSSelector(Codicon.menuSelection)));
		this.check.setAttribute('role', 'none');

		this.label = append(this.item, $('span.action-label'));

		if (this.options.label && (this.options.getKeyBinding || this.options.keybinding)) {
			this._keybinding = append(this.item, $('span.keybinding'));
		}

		// Adds mouse up listener to actually run the action
		this.runOnceToEnableMouseUp.schedule();

		this.updateClass();
		this.updateLabel();
		this.updateTooltip();
		this.updateEnabled();
		this.updateChecked();

		this.applyStyle();
	}

	updateAlternativeAction(): void {
		const action = getActionForAltMode(this._action, ModifierKeyEmitter.getInstance().keyStatus);
		if (action !== this._displayedAction) {
			this._displayedAction = action;
			this.updateLabel();
			this.updateClass();
			this.updateEnabled();
			this.updateChecked();
		}
	}

	override blur(): void {
		super.blur();
		this.applyStyle();
	}

	override focus(): void {
		super.focus();

		this.item?.focus();

		this.applyStyle();
	}

	updatePositionInSet(pos: number, setSize: number): void {
		if (this.item) {
			this.item.setAttribute('aria-posinset', `${pos}`);
			this.item.setAttribute('aria-setsize', `${setSize}`);
		}
	}

	setDescribedBy(id: string): void {
		this.item?.setAttribute('aria-describedby', id);
	}

	protected override updateLabel(): void {
		if (!this.label) {
			return;
		}

		if (this.options.label) {
			clearNode(this.label);
			this.mnemonic = undefined;
			this.item?.removeAttribute('aria-keyshortcuts');
			this.label.removeAttribute('aria-label');
			if (this._keybinding) {
				const keybinding = this.options.getKeyBinding?.(this.action)?.getLabel() ?? this.options.keybinding;
				this._keybinding.textContent = keybinding ?? '';
				this._keybinding.hidden = !keybinding;
			}

			let label = stripIcons(this.action.label);
			if (label) {
				const cleanLabel = cleanMnemonic(label);
				if (!this.options.enableMnemonics) {
					label = cleanLabel;
				}

				this.label.setAttribute('aria-label', cleanLabel.replace(/&&/g, '&'));

				const matches = MENU_MNEMONIC_REGEX.exec(label);

				if (matches) {
					label = strings.escape(label);

					// This is global, reset it
					MENU_ESCAPED_MNEMONIC_REGEX.lastIndex = 0;
					let escMatch = MENU_ESCAPED_MNEMONIC_REGEX.exec(label);

					// We can't use negative lookbehind so if we match our negative and skip
					while (escMatch && escMatch[1]) {
						escMatch = MENU_ESCAPED_MNEMONIC_REGEX.exec(label);
					}

					const replaceDoubleEscapes = (str: string) => str.replace(/&amp;&amp;/g, '&amp;');

					if (escMatch) {
						this.label.append(
							strings.ltrim(replaceDoubleEscapes(label.substr(0, escMatch.index)), ' '),
							$('u', { 'aria-hidden': 'true' },
								escMatch[3]),
							strings.rtrim(replaceDoubleEscapes(label.substr(escMatch.index + escMatch[0].length)), ' '));
					} else {
						this.label.textContent = replaceDoubleEscapes(label).trim();
					}

					this.mnemonic = (!!matches[1] ? matches[1] : matches[3]).toLocaleLowerCase();
					this.item?.setAttribute('aria-keyshortcuts', this.mnemonic);
				} else {
					this.label.textContent = label.replace(/&&/g, '&').trim();
				}
			}
		}
	}

	protected override updateTooltip(): void {
		// menus should function like native menus and they do not have tooltips
	}

	protected override updateClass(): void {
		if (this.options.actionIcon && this.item) {
			this.actionIconElement?.remove();
			this.actionIconElement = undefined;
			const iconClass = this.action.class;
			if (iconClass) {
				this.actionIconElement = $('span.menu-item-icon', { 'aria-hidden': 'true' });
				this.actionIconElement.classList.add(...iconClass.split(' ').filter(c => !!c));
				this.item.insertBefore(this.actionIconElement, this.label ?? null);
			}
		}
		if (this.cssClass && this.label) {
			this.label.classList.remove(...this.cssClass.split(' '));
		}
		if (this.options.icon && this.label) {
			this.cssClass = this.action.class || '';
			this.label.classList.add('icon');
			if (this.cssClass) {
				this.label.classList.add(...this.cssClass.split(' '));
			}
			this.updateEnabled();
		} else if (this.label) {
			this.label.classList.remove('icon');
		}
	}

	protected override updateEnabled(): void {
		if (this.action.enabled) {
			if (this.element) {
				this.element.classList.remove('disabled');
				this.element.removeAttribute('aria-disabled');
			}

			if (this.item) {
				this.item.classList.remove('disabled');
				this.item.removeAttribute('aria-disabled');
				this.item.tabIndex = 0;
			}
		} else {
			if (this.element) {
				this.element.classList.add('disabled');
				this.element.setAttribute('aria-disabled', 'true');
			}

			if (this.item) {
				this.item.classList.add('disabled');
				this.item.setAttribute('aria-disabled', 'true');
			}
		}
	}

	protected override updateChecked(): void {
		if (!this.item) {
			return;
		}

		const checked = this.action.checked;
		this.item.classList.toggle('checked', !!checked);
		if (checked !== undefined) {
			this.item.setAttribute('role', 'menuitemcheckbox');
			this.item.setAttribute('aria-checked', checked ? 'true' : 'false');
		} else {
			this.item.setAttribute('role', 'menuitem');
			this.item.setAttribute('aria-checked', '');
		}
	}

	getMnemonic(): string | undefined {
		return this.mnemonic;
	}

	protected applyStyle(): void {
		const isSelected = this.element && this.element.classList.contains('focused');
		const fgColor = isSelected && this.menuStyle.selectionForegroundColor ? this.menuStyle.selectionForegroundColor : this.menuStyle.foregroundColor;
		const bgColor = isSelected && this.menuStyle.selectionBackgroundColor ? this.menuStyle.selectionBackgroundColor : undefined;
		const outline = isSelected && this.menuStyle.selectionBorderColor ? `1px solid ${this.menuStyle.selectionBorderColor}` : '';
		const outlineOffset = isSelected && this.menuStyle.selectionBorderColor ? `-1px` : '';

		if (this.item) {
			this.item.style.color = fgColor ?? '';
			this.item.style.backgroundColor = bgColor ?? '';
			this.item.style.outline = outline;
			this.item.style.outlineOffset = outlineOffset;
		}

		if (this.check) {
			this.check.style.color = fgColor ?? '';
		}
	}
}

class SubmenuMenuActionViewItem extends BaseMenuActionViewItem {
	private mysubmenu: Menu | IMenuContent | null = null;
	private submenuContainer: HTMLElement | undefined;
	/** Where the open content was placed, so it stays there when its size changes. */
	private contentPosition: { top: number; left: number } | undefined;
	private submenuIndicator: HTMLElement | undefined;
	private readonly submenuDisposables = this._register(new DisposableStore());
	private mouseOver: boolean = false;
	private showScheduler: RunOnceScheduler;
	private hideScheduler: RunOnceScheduler;
	private expandDirection: IMenuDirection;

	constructor(
		action: IAction,
		private submenuActions: ReadonlyArray<IAction>,
		private parentData: ISubMenuData,
		private submenuOptions: IMenuOptions,
		menuStyles: IMenuStyles,
		private readonly contentAction?: MenuContentAction,
	) {
		super(action, action, submenuOptions, menuStyles);

		this.expandDirection = submenuOptions && submenuOptions.expandDirection !== undefined ? submenuOptions.expandDirection : { horizontal: HorizontalDirection.Right, vertical: VerticalDirection.Below };

		this.showScheduler = this._register(new RunOnceScheduler(() => {
			if (this.mouseOver) {
				this.cleanupExistingSubmenu(false);
				this.createSubmenu(false);
			}
		}, 250));

		this.hideScheduler = this._register(new RunOnceScheduler(() => {
			if (this.element && (!isAncestor(getActiveElement(), this.element) && this.parentData.submenu === this.mysubmenu)) {
				this.parentData.parent.focus(false);
				this.cleanupExistingSubmenu(true);
			}
		}, 750));
	}

	override render(container: HTMLElement): void {
		super.render(container);

		if (!this.element) {
			return;
		}

		if (this.item) {
			this.item.classList.add('monaco-submenu-item');
			this.item.tabIndex = 0;
			this.item.setAttribute('aria-haspopup', this.contentAction ? 'dialog' : 'true');
			this.updateAriaExpanded('false');
			this.submenuIndicator = append(this.item, $('span.submenu-indicator' + ThemeIcon.asCSSSelector(Codicon.menuSubmenu)));
			this.submenuIndicator.setAttribute('aria-hidden', 'true');
		}

		this._register(addDisposableListener(this.element, EventType.KEY_UP, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.RightArrow) || event.equals(KeyCode.Enter)) {
				EventHelper.stop(e, true);

				this.createSubmenu(true);
			}
		}));

		this._register(addDisposableListener(this.element, EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);

			if (getActiveElement() === this.item) {
				if (event.equals(KeyCode.RightArrow) || event.equals(KeyCode.Enter)) {
					EventHelper.stop(e, true);
				}
			}
		}));

		this._register(addDisposableListener(this.element, EventType.MOUSE_MOVE, e => {
			if (e.movementX === 0 && e.movementY === 0) {
				return;
			}

			if (!this.mouseOver) {
				this.mouseOver = true;

				this.showScheduler.schedule();
			}
		}));

		this._register(addDisposableListener(this.element, EventType.MOUSE_LEAVE, e => {
			this.mouseOver = false;
		}));

		this._register(addDisposableListener(this.element, EventType.FOCUS_OUT, e => {
			if (this.element && !isAncestor(getActiveElement(), this.element)) {
				this.hideScheduler.schedule();
			}
		}));

		this._register(this.parentData.parent.onScroll(e => {
			if (this.parentData.submenu === this.mysubmenu) {
				if (e.scrollTopChanged || e.scrollLeftChanged) {
					this.parentData.parent.focus(false);
					this.cleanupExistingSubmenu(true);
				} else {
					this._layoutSubmenu();
				}
			}
		}));
	}

	protected override updateEnabled(): void {
		if (this.contentAction || this.action instanceof MenuContentAction) {
			super.updateEnabled();
		}
		// override on submenu entry
		// native menus do not observe enablement on sumbenus
		// we mimic that behavior
	}

	open(selectFirst?: boolean): void {
		this.cleanupExistingSubmenu(false);
		this.createSubmenu(selectFirst);
	}

	/** The element of this item's content while it is open. */
	getOpenContentElement(): HTMLElement | undefined {
		return this.contentAction && this.mysubmenu && this.parentData.submenu === this.mysubmenu ? this.submenuContainer : undefined;
	}

	override onClick(e: EventLike): void {
		// stop clicking from trying to run an action
		EventHelper.stop(e, true);

		this.cleanupExistingSubmenu(false);
		this.createSubmenu(true);
	}

	private cleanupExistingSubmenu(force: boolean): void {
		if (this.parentData.submenu && (force || (this.parentData.submenu !== this.mysubmenu))) {

			// disposal may throw if the submenu has already been removed
			try {
				this.parentData.submenu.dispose();
			} catch { }

			this.parentData.submenu = undefined;
			this.updateAriaExpanded('false');
			if (this.submenuContainer) {
				this.submenuDisposables.clear();
				this.submenuContainer = undefined;
			}
			this.contentPosition = undefined;
		}
	}

	private calculateSubmenuMenuLayout(windowDimensions: Dimension, submenu: Dimension, entry: IDomNodePagePosition, expandDirection: IMenuDirection): { top: number; left: number } {
		const ret = { top: 0, left: 0 };

		// Start with horizontal
		ret.left = layout(windowDimensions.width, submenu.width, { position: expandDirection.horizontal === HorizontalDirection.Right ? LayoutAnchorPosition.Before : LayoutAnchorPosition.After, offset: entry.left, size: entry.width }).position;

		// We don't have enough room to layout the menu fully, so we are overlapping the menu
		if (ret.left >= entry.left && ret.left < entry.left + entry.width) {
			if (entry.left + 10 + submenu.width <= windowDimensions.width) {
				ret.left = entry.left + 10;
			}

			entry.top += 10;
			entry.height = 0;
		}

		// Now that we have a horizontal position, try layout vertically
		ret.top = layout(windowDimensions.height, submenu.height, { position: LayoutAnchorPosition.Before, offset: entry.top, size: 0 }).position;

		// We didn't have enough room below, but we did above, so we shift down to align the menu
		if (ret.top + submenu.height === entry.top && ret.top + entry.height + submenu.height <= windowDimensions.height) {
			ret.top += entry.height;
		}

		return ret;
	}

	private createSubmenu(selectFirstItem = true): void {
		if (!this.element || (this.contentAction && !this.action.enabled)) {
			return;
		}

		if (!this.parentData.submenu) {
			// Finish scale motion before computing viewport-relative submenu coordinates.
			const parentContainer = this.parentData.parent.getContainer();
			const animationRoot = parentContainer.parentElement ?? parentContainer;
			for (const animation of animationRoot.getAnimations({ subtree: true })) {
				if (animation instanceof getWindow(parentContainer).CSSAnimation && animation.animationName === FROSTED_GLASS_MENU_OPEN_ANIMATION) {
					animation.finish();
				}
			}
			this.updateAriaExpanded('true');
			this.submenuContainer = append(this.element, $('div.monaco-submenu'));
			this.submenuContainer.classList.add('menubar-menu-items-holder', 'context-view');

			// Set the top value of the menu container before construction
			// This allows the menu constructor to calculate the proper max height
			this.submenuContainer.style.position = 'fixed';
			this.submenuContainer.style.top = '0';
			this.submenuContainer.style.left = '0';
			// Fix to #263546, for submenu of treeView view/item/context z-index issue - ensure submenu appears above other elements
			this.submenuContainer.style.zIndex = '1';

			if (this.contentAction) {
				const container = this.submenuContainer;
				container.classList.add('monaco-menu-content');
				this.submenuDisposables.add(toDisposable(() => container.remove()));
				const close = () => {
					const parent = this.parentData.parent;
					const index = parent.indexOfAction(this._action);
					parent.focus(index >= 0 ? index : undefined);
					this.cleanupExistingSubmenu(true);
				};
				const content = this.contentAction.render(container, { close, closeAll: () => this.parentData.parent.close(), layout: () => this._layoutSubmenu() });
				const contentLifetime = this.submenuDisposables.add(toDisposable(() => content.dispose()));
				this.parentData.submenu = {
					focus: (selectFirst?: boolean) => content.focus(selectFirst),
					layout: () => content.layout?.(),
					retainOnWindowBlur: () => !!content.retainOnWindowBlur?.(),
					dispose: () => {
						contentLifetime.dispose();
						this.submenuDisposables.clear();
						this.submenuContainer = undefined;
						this.mysubmenu = null;
						this.updateAriaExpanded('false');
					},
				};
				for (const type of [EventType.KEY_DOWN, EventType.KEY_UP, EventType.KEY_PRESS, EventType.MOUSE_DOWN, EventType.MOUSE_UP, EventType.CLICK, EventType.MOUSE_MOVE, EventType.MOUSE_OVER, EventType.MOUSE_OUT, EventType.WHEEL, TouchEventType.Tap]) {
					this.submenuDisposables.add(addDisposableListener(container, type, e => e.stopPropagation()));
				}
				this.submenuDisposables.add(addDisposableListener(container, EventType.KEY_DOWN, e => {
					if (new StandardKeyboardEvent(e).equals(KeyCode.Escape)) {
						EventHelper.stop(e, true);
						close();
					}
				}));
				// A pointer that leaves the content closes it after a grace period, unless it comes back or rests on the
				// row's trigger. Content opened from the keyboard stays open until the pointer has moved inside it. A pointer
				// outside the window, as over an operating system emoji picker, keeps the content open until it comes back.
				let pointerInside = false;
				let pointerOutsideWindow = false;
				const leaveDismissal = this.submenuDisposables.add(new RunOnceScheduler(() => {
					if (this.parentData.submenu !== this.mysubmenu || pointerOutsideWindow) {
						return;
					}
					if (this.mouseOver) {
						// Check again once the pointer has left the trigger
						leaveDismissal.schedule();
					} else if (isAncestor(getActiveElement(), container)) {
						close();
					} else {
						this.cleanupExistingSubmenu(true);
					}
				}, 300));
				this.submenuDisposables.add(addDisposableListener(container, EventType.MOUSE_MOVE, e => {
					if (e.movementX !== 0 || e.movementY !== 0) {
						pointerInside = true;
						leaveDismissal.cancel();
					}
				}));
				this.submenuDisposables.add(addDisposableListener(container, EventType.MOUSE_ENTER, () => leaveDismissal.cancel()));
				this.submenuDisposables.add(addDisposableListener(container, EventType.MOUSE_LEAVE, () => {
					if (pointerInside) {
						leaveDismissal.schedule();
					}
				}));
				// The window sees the pointer cross its edge before the content stops these events
				const targetWindow = getWindow(container);
				this.submenuDisposables.add(addDisposableListener(targetWindow, EventType.MOUSE_OUT, e => {
					if (!e.relatedTarget) {
						pointerOutsideWindow = true;
					}
				}, true));
				this.submenuDisposables.add(addDisposableListener(targetWindow, EventType.MOUSE_OVER, e => {
					if (!pointerOutsideWindow) {
						return;
					}
					pointerOutsideWindow = false;
					if (pointerInside && !isAncestor(e.target as Node | null, container)) {
						leaveDismissal.schedule();
					}
				}, true));
				this.mysubmenu = this.parentData.submenu;
				this.contentPosition = undefined;
				this._layoutSubmenu();
				this.mysubmenu.focus(selectFirstItem);
				return;
			}

			const submenu = new Menu(this.submenuContainer, this.submenuActions.length ? this.submenuActions : [new EmptySubmenuAction()], this.submenuOptions, this.menuStyle, this.parentData.parent);
			this.parentData.submenu = submenu;

			this._layoutSubmenu();

			this.submenuDisposables.add(addDisposableListener(this.submenuContainer, EventType.KEY_UP, e => {
				const event = new StandardKeyboardEvent(e);
				if (event.equals(KeyCode.LeftArrow)) {
					EventHelper.stop(e, true);

					this.parentData.parent.focus();

					this.cleanupExistingSubmenu(true);
				}
			}));

			this.submenuDisposables.add(addDisposableListener(this.submenuContainer, EventType.KEY_DOWN, e => {
				const event = new StandardKeyboardEvent(e);
				if (event.equals(KeyCode.LeftArrow)) {
					EventHelper.stop(e, true);
				}
			}));


			this.submenuDisposables.add(submenu.onDidCancel(() => {
				this.parentData.parent.focus();

				this.cleanupExistingSubmenu(true);
			}));

			submenu.focus(selectFirstItem);

			this.mysubmenu = this.parentData.submenu;
		} else {
			if (this.parentData.submenu instanceof Menu) {
				this.parentData.submenu.focus(false);
			} else {
				this.parentData.submenu.focus();
			}
		}
	}

	private _layoutSubmenu(): void {
		if (!this.element || !this.submenuContainer) {
			return;
		}
		this.submenuContainer.style.top = '0';
		this.submenuContainer.style.left = '0';
		if (this.contentAction) {
			this.submenuContainer.style.maxWidth = '';
			this.submenuContainer.style.maxHeight = '';
			this.submenuContainer.style.overflow = '';
			// Content such as an icon grid only takes its size in layout; measuring it before would place it for a size it never has
			if (this.mysubmenu && !(this.mysubmenu instanceof Menu)) {
				this.mysubmenu.layout?.();
			}
		}
		const window = getWindow(this.element);
		const computedStyles = window.getComputedStyle(this.parentData.parent.domNode);
		const submenuZoom = getDomNodeZoomLevel(this.submenuContainer);
		const paddingTop = (parseFloat(computedStyles.paddingTop || '0') || 0) * submenuZoom;
		const entryBox = this.element.getBoundingClientRect();
		const entryBoxUpdated = {
			top: entryBox.top - paddingTop,
			left: entryBox.left,
			height: entryBox.height + 2 * paddingTop,
			width: entryBox.width
		};
		const viewBox = this.submenuContainer.getBoundingClientRect();
		const windowDimensions = new Dimension(window.innerWidth, window.innerHeight);
		let layoutResult: IMenuContentLayout;
		if (this.contentAction && this.contentPosition) {
			layoutResult = keepMenuContentInWindow(windowDimensions, Dimension.lift(viewBox), this.contentPosition);
		} else if (this.contentAction && layout(windowDimensions.width, viewBox.width, { position: this.expandDirection.horizontal === HorizontalDirection.Right ? LayoutAnchorPosition.Before : LayoutAnchorPosition.After, offset: entryBoxUpdated.left, size: entryBoxUpdated.width }).result === 'overlap') {
			// Content has no room beside its row; overlapping like a text submenu would cover the row that opened it
			layoutResult = layoutMenuContentAround(windowDimensions, Dimension.lift(viewBox), entryBox);
		} else {
			layoutResult = this.calculateSubmenuMenuLayout(windowDimensions, Dimension.lift(viewBox), entryBoxUpdated, this.expandDirection);
			if (this.contentAction && viewBox.height > windowDimensions.height) {
				layoutResult = { ...layoutResult, maxHeight: windowDimensions.height };
			}
		}
		const size = { width: Math.min(viewBox.width, layoutResult.maxWidth ?? Infinity), height: Math.min(viewBox.height, layoutResult.maxHeight ?? Infinity) };
		const { top, left } = avoidWindowControlsOverlay(
			getVisibleWCOTitlebarAreaRect(window),
			{ top: 0, left: 0, width: window.innerWidth, height: window.innerHeight },
			size,
			layoutResult
		);
		if (layoutResult.maxWidth !== undefined || layoutResult.maxHeight !== undefined) {
			// The content does not fit whole, so it scrolls within the space it has
			this.submenuContainer.style.maxWidth = layoutResult.maxWidth !== undefined ? `${layoutResult.maxWidth / submenuZoom}px` : '';
			this.submenuContainer.style.maxHeight = layoutResult.maxHeight !== undefined ? `${layoutResult.maxHeight / submenuZoom}px` : '';
			this.submenuContainer.style.overflow = 'auto';
		}
		this.submenuContainer.style.left = `${(left - viewBox.left) / submenuZoom}px`;
		this.submenuContainer.style.top = `${(top - viewBox.top) / submenuZoom}px`;
		if (this.contentAction && this.mysubmenu && !(this.mysubmenu instanceof Menu)) {
			this.contentPosition = { top, left };
			this.mysubmenu.layout?.();
		}
	}

	private updateAriaExpanded(value: string): void {
		if (this.item) {
			this.item?.setAttribute('aria-expanded', value);
		}
	}

	protected override applyStyle(): void {
		super.applyStyle();

		const isSelected = this.element && this.element.classList.contains('focused');
		const fgColor = isSelected && this.menuStyle.selectionForegroundColor ? this.menuStyle.selectionForegroundColor : this.menuStyle.foregroundColor;

		if (this.submenuIndicator) {
			this.submenuIndicator.style.color = fgColor ?? '';
		}
	}

	override dispose(): void {
		super.dispose();

		this.hideScheduler.dispose();

		if (this.mysubmenu) {
			this.mysubmenu.dispose();
			this.mysubmenu = null;
		}

		if (this.submenuContainer) {
			this.submenuContainer = undefined;
		}
	}
}

class MenuSeparatorActionViewItem extends ActionViewItem {

	private static headerIdPool = 0;

	/** The id of the element that labels the group after a separator with a label. */
	readonly headerId: string | undefined;

	constructor(context: unknown, action: IAction, options: IActionViewItemOptions, private readonly menuStyles: IMenuStyles) {
		super(context, action, options);
		this.headerId = action.label ? `monaco-menu-header-${MenuSeparatorActionViewItem.headerIdPool++}` : undefined;
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if (this.label) {
			this.label.style.borderBottomColor = this.menuStyles.separatorColor ? `${this.menuStyles.separatorColor}` : '';
		}
		if (this.headerId && this.element) {
			// Items of the group reference the header with `aria-describedby`
			this.element.classList.add('menu-header');
			append(this.element, $('div.menu-header-title', undefined, $('span', { id: this.headerId }, this.action.label)));
		}
	}

	protected override updateAriaLabel(): void {
		// A separator and its header are presentational
	}
}

/**
 * Removes submenu cycles and leading, trailing, and consecutive separators, and introduces each
 * group with a separator labeled with its title: the label of the separator before the group, or
 * else the group title of its first action. A separator with a label is kept at the start, and of
 * consecutive separators where one has a label, the last is kept since it introduces the actions
 * that follow.
 */
function cleanMenuActions(actions: ReadonlyArray<IAction>, submenuIds: ReadonlySet<string> | undefined, getGroupTitle: IMenuOptions['getGroupTitle']): IAction[] {
	const result: IAction[] = [];
	let separator: Separator | undefined;
	for (const action of actions) {
		if (submenuIds?.has(action.id)) {
			console.warn(`Found submenu cycle: ${action.id}`);
		} else if (action instanceof Separator) {
			if (!separator || separator.label || action.label) {
				separator = action;
			}
		} else {
			const isGroupStart = !!separator || result.length === 0;
			const title = separator?.label || (isGroupStart ? getGroupTitle?.(action) : undefined);
			if (title) {
				result.push(separator?.label ? separator : new Separator(title));
			} else if (separator && result.length > 0) {
				result.push(separator);
			}
			separator = undefined;
			result.push(action);
		}
	}
	return result;
}

export function cleanMnemonic(label: string): string {
	const regex = MENU_MNEMONIC_REGEX;

	const matches = regex.exec(label);
	if (!matches) {
		return label;
	}

	const mnemonicInText = !matches[1];

	return label.replace(regex, mnemonicInText ? '$2$3' : '').trim();
}

export function formatRule(c: ThemeIcon) {
	const fontCharacter = getCodiconFontCharacters()[c.id];
	return `.codicon-${c.id}:before { content: '\\${fontCharacter.toString(16)}'; }`;
}

export function getMenuWidgetCSS(style: IMenuStyles, isForShadowDom: boolean): string {
	const borderColor = style.borderColor ?? 'var(--vscode-menu-border)';
	const menuShadow = `var(--vscode-shadow-lg${style.shadowColor ? `, 0 0 12px ${style.shadowColor}` : ''})`;
	const frostedGlassWorkbenchSelector = '.monaco-workbench.modern-ui-frosted-glass:not(.hc-black):not(.hc-light)';
	const frostedGlassMenuSelector = `${isForShadowDom ? `:host-context(${frostedGlassWorkbenchSelector})` : frostedGlassWorkbenchSelector} .monaco-menu-container`;
	const frostedGlassMotionWorkbenchSelector = `${frostedGlassWorkbenchSelector}.monaco-enable-motion`;
	const frostedGlassMotionMenuSelector = `${isForShadowDom ? `:host-context(${frostedGlassMotionWorkbenchSelector})` : frostedGlassMotionWorkbenchSelector} .monaco-menu-container:not(.monaco-submenu)`;
	let result = /* css */`
.monaco-menu {
	font-size: 13px;
	border-radius: var(--vscode-cornerRadius-large);
	border: var(--vscode-strokeThickness) solid ${borderColor};
	min-width: 160px;
}

${formatRule(Codicon.menuSelection)}
${formatRule(Codicon.menuSubmenu)}

.monaco-menu .monaco-action-bar {
	text-align: right;
	overflow: hidden;
	white-space: nowrap;
}

.monaco-menu .monaco-action-bar .actions-container {
	display: flex;
	margin: 0 auto;
	padding: 0;
	width: 100%;
	justify-content: flex-end;
}

.monaco-menu .monaco-action-bar.vertical .actions-container {
	display: inline-block;
}

.monaco-menu .monaco-action-bar.reverse .actions-container {
	flex-direction: row-reverse;
}

.monaco-menu .monaco-action-bar .action-item {
	cursor: pointer;
	display: inline-block;
	transition: transform 50ms ease;
	position: relative;  /* DO NOT REMOVE - this is the key to preventing the ghosting icon bug in Chrome 42 */
}

.monaco-menu .monaco-action-bar .action-item.disabled {
	cursor: default;
}

.monaco-menu .monaco-action-bar .action-item .icon,
.monaco-menu .monaco-action-bar .action-item .codicon {
	display: inline-block;
}

.monaco-menu .monaco-action-bar .action-item .codicon {
	display: flex;
	align-items: center;
}

.monaco-menu .monaco-action-bar .action-label {
	font-size: 11px;
	margin-right: 4px;
}

.monaco-menu .monaco-action-bar .action-item.disabled .action-label,
.monaco-menu .monaco-action-bar .action-item.disabled .action-label:hover {
	color: var(--vscode-disabledForeground);
}

/* Vertical actions */

.monaco-menu .monaco-action-bar.vertical {
	text-align: left;
}

.monaco-menu .monaco-action-bar.vertical .action-item {
	display: block;
}

.monaco-menu .monaco-action-bar.vertical .action-label.separator {
	display: block;
	border-bottom: 1px solid var(--vscode-menu-separatorBackground);
	padding-top: 1px;
	padding: 30px;
}

.monaco-menu .secondary-actions .monaco-action-bar .action-label {
	margin-left: 6px;
}

/* Action Items */
.monaco-menu .monaco-action-bar .action-item.select-container {
	overflow: hidden; /* somehow the dropdown overflows its container, we prevent it here to not push */
	flex: 1;
	max-width: 170px;
	min-width: 60px;
	display: flex;
	align-items: center;
	justify-content: center;
	margin-right: 10px;
}

.monaco-menu .monaco-action-bar.vertical {
	margin-left: 0;
	overflow: visible;
}

.monaco-menu .monaco-action-bar.vertical .actions-container {
	display: block;
}

.monaco-menu .monaco-action-bar.vertical .action-item {
	padding: 0;
	transform: none;
	display: flex;
}

.monaco-menu .monaco-action-bar.vertical .action-item.active {
	transform: none;
}

.monaco-menu .monaco-action-bar.vertical .action-menu-item {
	flex: 1 1 auto;
	display: flex;
	align-items: center;
	position: relative;
	border-radius: var(--vscode-cornerRadius-medium);
}

.monaco-menu .monaco-action-bar.vertical .action-menu-item:hover .keybinding,
.monaco-menu .monaco-action-bar.vertical .action-menu-item:focus .keybinding {
	opacity: unset;
}

.monaco-menu .monaco-action-bar.vertical .action-label {
	flex: 1 1 auto;
	text-decoration: none;
	padding: 0 1em;
	background: none;
	font-size: 12px;
	line-height: 1;
}

.monaco-menu .monaco-action-bar.vertical .keybinding,
.monaco-menu .monaco-action-bar.vertical .submenu-indicator {
	display: inline-block;
	flex: 2 1 auto;
	padding: 0 1em;
	text-align: right;
	font-size: 12px;
	line-height: 1;
	opacity: 0.7;
}

.monaco-menu .monaco-action-bar.vertical .submenu-indicator {
	height: 100%;
}

.monaco-menu .monaco-action-bar.vertical .submenu-indicator.codicon {
	font-size: 16px !important;
	display: flex;
	align-items: center;
}

.monaco-menu .monaco-action-bar.vertical .submenu-indicator.codicon::before {
	margin-left: auto;
	margin-right: -20px;
}

.monaco-menu .monaco-action-bar.vertical .action-item.disabled .keybinding,
.monaco-menu .monaco-action-bar.vertical .action-item.disabled .submenu-indicator {
	opacity: 0.4;
}

.monaco-menu .monaco-action-bar.vertical .action-label:not(.separator) {
	display: inline-block;
	box-sizing: border-box;
	margin: 0;
}

.monaco-menu .monaco-action-bar.vertical .action-item {
	position: static;
	overflow: visible;
}

.monaco-menu .monaco-action-bar.vertical .action-item .monaco-submenu {
	position: absolute;
}

.monaco-menu .monaco-action-bar.vertical .action-label.separator {
	width: 100%;
	height: 0px !important;
	opacity: 1;
}

.monaco-menu .monaco-action-bar.vertical .action-label.separator.text {
	padding: 0.7em 1em 0.1em 1em;
	font-weight: bold;
	opacity: 1;
}

.monaco-menu .monaco-action-bar.vertical .action-label:hover {
	color: inherit;
}

.monaco-menu .monaco-action-bar.vertical .menu-item-check {
	position: absolute;
	visibility: hidden;
	width: 1em;
	height: 100%;
}

.monaco-menu .monaco-action-bar.vertical .action-menu-item.checked .menu-item-check {
	visibility: visible;
	display: flex;
	align-items: center;
	justify-content: center;
}

/* An action's icon shares the checkmark's leading column and the row's foreground; a checked item shows its checkmark instead */
.monaco-menu .monaco-action-bar.vertical .menu-item-icon {
	position: absolute;
	width: 2em;
	height: 100%;
	display: flex;
	align-items: center;
	justify-content: center;
	font-size: var(--vscode-codiconFontSize, 16px);
	color: inherit;
}

.monaco-menu .monaco-action-bar.vertical .action-menu-item.checked .menu-item-icon {
	display: none;
}

.monaco-menu-container {
	border-radius: var(--vscode-cornerRadius-large);
}

/* Context Menu */

.context-view.monaco-menu-container {
	${CONTEXT_VIEW_MENU_MOTION_SHADOW_VARIABLE}: ${menuShadow};
	outline: 0;
	border: none;
	-webkit-app-region: no-drag;
	box-shadow: var(${CONTEXT_VIEW_MENU_MOTION_SHADOW_VARIABLE});
	overflow: hidden;
}

.context-view.monaco-menu-container:not(.monaco-submenu) {
	animation: fadeIn 0.083s linear;
}

@supports (backdrop-filter: blur(12px)) and (background-color: color-mix(in srgb, black 92%, transparent)) {
	@media (prefers-reduced-transparency: no-preference) and (forced-colors: none) {
		${frostedGlassMenuSelector} {
			--vscode-menu-background: transparent;
			isolation: isolate;
			animation: none;
			box-shadow: none;
			overflow: visible;
			transform-origin: top left;
		}

		${frostedGlassMenuSelector}.right {
			transform-origin: top right;
		}

		${frostedGlassMenuSelector}.top {
			transform-origin: bottom left;
		}

		${frostedGlassMenuSelector}.top.right {
			transform-origin: bottom right;
		}

		${frostedGlassMenuSelector} > .monaco-scrollable-element {
			will-change: auto;
			box-shadow: var(${CONTEXT_VIEW_MENU_MOTION_SHADOW_VARIABLE});
			transform-origin: inherit;
		}

		${frostedGlassMotionMenuSelector}:not(.${CONTEXT_VIEW_MENU_MOTION_CLOSING_CLASS}) > .monaco-scrollable-element,
		${frostedGlassMotionMenuSelector}:not(.${CONTEXT_VIEW_MENU_MOTION_CLOSING_CLASS})::before {
			animation: ${FROSTED_GLASS_MENU_OPEN_ANIMATION} ${CONTEXT_VIEW_MENU_MOTION_OPEN_DURATION_MS}ms ${CONTEXT_VIEW_MENU_MOTION_EASING} backwards;
		}

		${frostedGlassMotionMenuSelector}.${CONTEXT_VIEW_MENU_MOTION_CLOSING_CLASS}::before {
			animation: frosted-glass-menu-motion-close var(${CONTEXT_VIEW_CLOSE_ANIMATION_DURATION_VARIABLE}) ${CONTEXT_VIEW_MENU_MOTION_EASING} both;
		}

		${frostedGlassMotionMenuSelector}.${CONTEXT_VIEW_MENU_MOTION_CLOSING_CLASS} > .monaco-scrollable-element {
			animation: context-view-menu-motion-close var(${CONTEXT_VIEW_CLOSE_ANIMATION_DURATION_VARIABLE}) ${CONTEXT_VIEW_MENU_MOTION_EASING} both;
			pointer-events: none;
		}

		@keyframes ${FROSTED_GLASS_MENU_OPEN_ANIMATION} {
			from {
				transform: scale(0.97);
			}
			to {
				transform: scale(1);
			}
		}

		@keyframes frosted-glass-menu-motion-close {
			from {
				opacity: var(${CONTEXT_VIEW_MENU_MOTION_CLOSE_START_OPACITY_VARIABLE}, 1);
				transform: var(${CONTEXT_VIEW_MENU_MOTION_CLOSE_START_TRANSFORM_VARIABLE}, scale(1));
			}
			to {
				opacity: 0;
				transform: scale(0.99);
			}
		}

		${frostedGlassMenuSelector}::before {
			content: '';
			position: absolute;
			inset: 0;
			z-index: -1;
			border-radius: inherit;
			pointer-events: none;
			transform-origin: inherit;
			background-color: color-mix(in srgb, var(--modern-ui-solid-menu-background) var(${CONTEXT_VIEW_MENU_MOTION_BACKDROP_OPACITY_VARIABLE}, 0%), var(--modern-ui-glass-menu-background));
			backdrop-filter: blur(12px);
		}
	}
}

.context-view.monaco-menu-container :focus,
.context-view.monaco-menu-container .monaco-action-bar.vertical:focus,
.context-view.monaco-menu-container .monaco-action-bar.vertical :focus {
	outline: 0;
}

.hc-black .context-view.monaco-menu-container,
.hc-light .context-view.monaco-menu-container,
:host-context(.hc-black) .context-view.monaco-menu-container,
:host-context(.hc-light) .context-view.monaco-menu-container {
	${CONTEXT_VIEW_MENU_MOTION_SHADOW_VARIABLE}: none;
	box-shadow: none;
}

.hc-black .monaco-menu .monaco-action-bar.vertical .action-item.focused,
.hc-light .monaco-menu .monaco-action-bar.vertical .action-item.focused,
:host-context(.hc-black) .monaco-menu .monaco-action-bar.vertical .action-item.focused,
:host-context(.hc-light) .monaco-menu .monaco-action-bar.vertical .action-item.focused {
	background: none;
}

/* Show the menu item selection border only for keyboard navigation. Pointer-driven focus typically does not set :focus-visible, so suppress the border in that case. */
.monaco-menu .monaco-action-bar.vertical .action-menu-item:focus:not(:focus-visible) {
	outline: none !important;
	outline-offset: 0 !important;
}

/* High contrast themes show a solid selection border for keyboard focus. Pointer navigation overrides it with the dashed hover boundary below. The duplicated .monaco-menu raises specificity above the keyboard-only suppression rule above so this wins independent of declaration order. */
.hc-black .monaco-menu.monaco-menu .monaco-action-bar.vertical .action-item.focused > .action-menu-item,
.hc-light .monaco-menu.monaco-menu .monaco-action-bar.vertical .action-item.focused > .action-menu-item {
	outline: var(--vscode-strokeThickness, 1px) solid var(--vscode-menu-selectionBorder) !important;
	outline-offset: calc(-1 * var(--vscode-strokeThickness, 1px)) !important;
}

.hc-black .monaco-menu.monaco-menu.mouse-navigation .monaco-action-bar.vertical .action-item.focused:is(:hover, .hovered) > .action-menu-item,
.hc-light .monaco-menu.monaco-menu.mouse-navigation .monaco-action-bar.vertical .action-item.focused:is(:hover, .hovered) > .action-menu-item {
	outline-style: dashed !important;
	outline-color: var(--vscode-contrastActiveBorder, var(--vscode-menu-selectionBorder)) !important;
}

.hc-black .monaco-menu.monaco-menu.mouse-navigation .monaco-action-bar.vertical .action-item.focused > .action-menu-item:is([aria-expanded='true'], [aria-pressed='true']),
.hc-light .monaco-menu.monaco-menu.mouse-navigation .monaco-action-bar.vertical .action-item.focused > .action-menu-item:is([aria-expanded='true'], [aria-pressed='true']) {
	outline-style: solid !important;
}

/* Keep :host-context separate because WebKit otherwise rejects the valid selectors above. */
:host-context(.hc-black) .monaco-menu.monaco-menu .monaco-action-bar.vertical .action-item.focused > .action-menu-item,
:host-context(.hc-light) .monaco-menu.monaco-menu .monaco-action-bar.vertical .action-item.focused > .action-menu-item {
	outline: var(--vscode-strokeThickness, 1px) solid var(--vscode-menu-selectionBorder) !important;
	outline-offset: calc(-1 * var(--vscode-strokeThickness, 1px)) !important;
}

:host-context(.hc-black) .monaco-menu.monaco-menu.mouse-navigation .monaco-action-bar.vertical .action-item.focused:is(:hover, .hovered) > .action-menu-item,
:host-context(.hc-light) .monaco-menu.monaco-menu.mouse-navigation .monaco-action-bar.vertical .action-item.focused:is(:hover, .hovered) > .action-menu-item {
	outline-style: dashed !important;
	outline-color: var(--vscode-contrastActiveBorder, var(--vscode-menu-selectionBorder)) !important;
}

:host-context(.hc-black) .monaco-menu.monaco-menu.mouse-navigation .monaco-action-bar.vertical .action-item.focused > .action-menu-item:is([aria-expanded='true'], [aria-pressed='true']),
:host-context(.hc-light) .monaco-menu.monaco-menu.mouse-navigation .monaco-action-bar.vertical .action-item.focused > .action-menu-item:is([aria-expanded='true'], [aria-pressed='true']) {
	outline-style: solid !important;
}

/* Vertical Action Bar Styles */

.monaco-menu .monaco-action-bar.vertical {
	padding: 4px 0;
}

.monaco-menu .monaco-action-bar.vertical .action-menu-item {
	height: var(--vscode-spacing-size240, 24px);
	margin: 0 var(--vscode-spacing-size40, 4px);
}

.monaco-menu .monaco-action-bar.vertical .action-label:not(.separator),
.monaco-menu .monaco-action-bar.vertical .keybinding {
	font-size: inherit;
	padding: 0 2em;
	max-height: 100%;
}

.monaco-menu .monaco-action-bar.vertical .menu-item-check {
	font-size: inherit;
	width: 2em;
}

.monaco-menu .monaco-action-bar.vertical .action-label.separator {
	font-size: inherit;
	margin: 5px 0 !important;
	padding: 0;
	border-radius: 0;
}

.linux .monaco-menu .monaco-action-bar.vertical .action-label.separator,
:host-context(.linux) .monaco-menu .monaco-action-bar.vertical .action-label.separator {
	margin-left: 0;
	margin-right: 0;
}

/* Group headers: a separator with a label. The title aligns with the labels of the menu items. */
.monaco-menu .monaco-action-bar.vertical .action-item.menu-header {
	flex-direction: column;
	align-items: stretch;
}

.monaco-menu .monaco-action-bar.vertical .action-item.menu-header:first-child > .action-label.separator {
	display: none;
}

.monaco-menu .monaco-action-bar.vertical .menu-header-title {
	display: flex;
	align-items: center;
	height: 20px;
	margin: 0 4px;
	padding: 0 2em;
	color: var(--vscode-descriptionForeground);
}

.monaco-menu .monaco-action-bar.vertical .menu-header-title > span {
	font-size: var(--vscode-fontSize-label2);
	font-weight: var(--vscode-fontWeight-regular);
}

.monaco-menu .monaco-action-bar.vertical .submenu-indicator {
	font-size: 60%;
	padding: 0 1.8em;
}

.linux .monaco-menu .monaco-action-bar.vertical .submenu-indicator,
:host-context(.linux) .monaco-menu .monaco-action-bar.vertical .submenu-indicator {
	height: 100%;
	mask-size: 10px 10px;
	-webkit-mask-size: 10px 10px;
}

.monaco-menu .action-item {
	cursor: default;
}`;

	if (isForShadowDom) {
		// Only define scrollbar styles when used inside shadow dom,
		// otherwise leave their styling to the global workbench styling.
		result += `
			/* Arrows */
			.monaco-scrollable-element > .scrollbar > .scra {
				cursor: pointer;
				font-size: 11px !important;
			}

			.monaco-scrollable-element > .visible {
				opacity: 1;

				/* Background rule added for IE9 - to allow clicks on dom node */
				background:rgba(0,0,0,0);

				transition: opacity 100ms linear;
			}
			.monaco-scrollable-element > .invisible {
				opacity: 0;
				pointer-events: none;
			}
			.monaco-scrollable-element > .invisible.fade {
				transition: opacity 800ms linear;
			}

			/* Scrollable Content Inset Shadow */
			.monaco-scrollable-element > .shadow {
				position: absolute;
				display: none;
			}
			.monaco-scrollable-element > .shadow.top {
				display: block;
				top: 0;
				left: 3px;
				height: 3px;
				width: 100%;
			}
			.monaco-scrollable-element > .shadow.left {
				display: block;
				top: 3px;
				left: 0;
				height: 100%;
				width: 3px;
			}
			.monaco-scrollable-element > .shadow.top-left-corner {
				display: block;
				top: 0;
				left: 0;
				height: 3px;
				width: 3px;
			}
			/* Fix for https://github.com/microsoft/vscode/issues/103170 */
			.monaco-menu .action-item .monaco-submenu {
				z-index: 1;
			}
		`;

		// Scrollbars
		const scrollbarShadowColor = style.scrollbarShadow;
		if (scrollbarShadowColor) {
			result += `
				.monaco-scrollable-element > .shadow.top {
					box-shadow: ${scrollbarShadowColor} 0 6px 6px -6px inset;
				}

				.monaco-scrollable-element > .shadow.left {
					box-shadow: ${scrollbarShadowColor} 6px 0 6px -6px inset;
				}

				.monaco-scrollable-element > .shadow.top.left {
					box-shadow: ${scrollbarShadowColor} 6px 6px 6px -6px inset;
				}
			`;
		}

		const scrollbarSliderBackgroundColor = style.scrollbarSliderBackground;
		if (scrollbarSliderBackgroundColor) {
			result += `
				.monaco-scrollable-element > .scrollbar > .slider {
					background: ${scrollbarSliderBackgroundColor};
				}
			`;
		}

		const scrollbarSliderHoverBackgroundColor = style.scrollbarSliderHoverBackground;
		if (scrollbarSliderHoverBackgroundColor) {
			result += `
				.monaco-scrollable-element > .scrollbar > .slider:hover {
					background: ${scrollbarSliderHoverBackgroundColor};
				}
			`;
		}

		const scrollbarSliderActiveBackgroundColor = style.scrollbarSliderActiveBackground;
		if (scrollbarSliderActiveBackgroundColor) {
			result += `
				.monaco-scrollable-element > .scrollbar > .slider.active {
					background: ${scrollbarSliderActiveBackgroundColor};
				}
			`;
		}
	}

	return result;
}
