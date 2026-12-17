/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../base/browser/dom.js';
import { asCSSUrl } from '../../../base/browser/cssValue.js';
import { StandardKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { ActionBar } from '../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { getDefaultHoverDelegate } from '../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IListAccessibilityProvider } from '../../../base/browser/ui/list/listWidget.js';
import { Menu } from '../../../base/browser/ui/menu/menu.js';
import { Radio } from '../../../base/browser/ui/radio/radio.js';
import { DomScrollableElement } from '../../../base/browser/ui/scrollbar/scrollableElement.js';
import { toAction } from '../../../base/common/actions.js';
import { Codicon } from '../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../base/common/keyCodes.js';
import { decodeKeybinding } from '../../../base/common/keybindings.js';
import { Emitter } from '../../../base/common/event.js';
import { AnchorPosition } from '../../../base/common/layout.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWindows, OS } from '../../../base/common/platform.js';
import { ScrollbarVisibility } from '../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { IAccessibilityService } from '../../accessibility/common/accessibility.js';
import { IContextViewService } from '../../contextview/browser/contextView.js';
import { IHoverService } from '../../hover/browser/hover.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { IKeybindingService } from '../../keybinding/common/keybinding.js';
import { defaultButtonStyles, defaultMenuStyles } from '../../theme/browser/defaultStyles.js';
import { ActionList, IActionListDelegate, IActionListItem, IActionListOptions, IActionListUpdateOptions } from './actionList.js';
import { ACTION_WIDGET_ANIMATED_CLASS, ACTION_WIDGET_DROPDOWN_MOTION_CLASS, finishActionWidgetOpeningAnimation } from './actionWidgetMotion.js';
import './tabbedActionListWidget.css';

/** Timing for the tab resize animation. Both tabs share it, or the strip bulges mid-way. */
const TAB_RESIZE_ANIMATION: KeyframeAnimationOptions = { duration: 300, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' };
const BODY_COLLAPSE_ANIMATION: KeyframeAnimationOptions = { duration: 200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' };

/** Switches tabs from anywhere in the popup, with the same keys as switching editor tabs. */
const NEXT_TAB_KEYBINDING = isMacintosh ? KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.RightArrow : KeyMod.CtrlCmd | KeyCode.PageDown;
const PREVIOUS_TAB_KEYBINDING = isMacintosh ? KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.LeftArrow : KeyMod.CtrlCmd | KeyCode.PageUp;
/** Leaves a details page, with the same keys as Go Back and the Quick Pick Back button. */
const DETAILS_BACK_KEYBINDING = isWindows ? KeyMod.Alt | KeyCode.LeftArrow : isMacintosh ? KeyMod.WinCtrl | KeyCode.Minus : KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Minus;

function getKeybindingLabel(keybindingService: IKeybindingService, keybinding: number): string | undefined {
	const decoded = decodeKeybinding(keybinding, OS);
	return (decoded && keybindingService.resolveKeybinding(decoded)[0]?.getLabel()) ?? undefined;
}

/** Labels for the keys a {@link TabbedActionListWidget} handles itself, for help text. */
export function getTabbedActionListKeybindingLabels(keybindingService: IKeybindingService): { readonly nextTab: string; readonly previousTab: string; readonly back: string } {
	return {
		nextTab: getKeybindingLabel(keybindingService, NEXT_TAB_KEYBINDING) ?? '',
		previousTab: getKeybindingLabel(keybindingService, PREVIOUS_TAB_KEYBINDING) ?? '',
		back: getKeybindingLabel(keybindingService, DETAILS_BACK_KEYBINDING) ?? '',
	};
}

/** The box a tab occupied, including the spacing that travels with its width. */
interface ITabBox {
	readonly width: number;
	readonly paddingLeft: string;
	readonly paddingRight: string;
	readonly columnGap: string;
}

function readTabBox(element: HTMLElement): ITabBox {
	const style = dom.getComputedStyle(element);
	return {
		width: element.getBoundingClientRect().width,
		paddingLeft: style.paddingLeft,
		paddingRight: style.paddingRight,
		// `normal` is the initial value and cannot be interpolated.
		columnGap: style.columnGap === 'normal' ? '0px' : style.columnGap,
	};
}

/**
 * Result of {@link ITabbedActionListShowOptions.createActionList}. The list
 * options are recomputed on every tab switch so callers can vary filter
 * visibility, width, etc. by tab.
 */
export interface ITabbedActionListBuildResult<T> {
	readonly items: readonly IActionListItem<T>[];
	readonly listOptions?: IActionListOptions;
}

/**
 * Describes one tab in a {@link TabbedActionListWidget}. The {@link id}
 * is the stable identity used everywhere the widget reasons about a
 * tab (initial selection, change events, `createActionList` callback);
 * {@link label}, {@link tooltip}, and {@link icon} are presentation only.
 */
export interface ITabDescriptor {
	/** Stable identifier used for tab identity and selection callbacks. */
	readonly id: string;
	/** Visible label. Defaults to {@link id}. Localize at the call site. */
	readonly label?: string;
	/** Hover tooltip. Defaults to {@link label} ?? {@link id}. */
	readonly tooltip?: string;
	/**
	 * Optional leading icon rendered before the label: a theme icon, or images for
	 * light and dark themes, e.g. one an extension contributed.
	 */
	readonly icon?: ThemeIcon | { readonly light: URI; readonly dark: URI };
}

/**
 * An icon button rendered at the trailing edge of the tab bar. Unlike a tab,
 * running it does not change the active tab.
 */
export interface ITabBarAction {
	/** Stable identifier for the action button. */
	readonly id: string;
	readonly icon: ThemeIcon;
	readonly tooltip: string;
	/** When true, the button is pushed to the far end of the tab bar. */
	readonly alignEnd?: boolean;
	/** When true, use the workbench hover instead of the button's native title. */
	readonly useManagedHover?: boolean;
	/** When true, the button renders in its pressed state. */
	readonly checked?: boolean;
	/** Keep focus on this action when a visible popup is rebuilt. */
	readonly preserveFocus?: boolean;
	/** When set, the button is disabled and its managed hover explains why instead of showing {@link tooltip}. */
	readonly disabledReason?: string;
	/** Attaches consumer-owned behavior for this rendered button's lifetime. */
	render?(button: HTMLElement): IDisposable;
	run(): void;
}

/**
 * Options for {@link TabbedActionListWidget.show}. The widget renders a
 * tab bar above an `ActionList` inside a single popup. Consumers describe
 * how to compute items for each tab; the widget handles tab switching and
 * lifecycle internally.
 */
export interface ITabbedActionListShowOptions<T> {
	/** Logical user / source identifier passed through to {@link ActionList}. */
	readonly user: string;
	/** Element the popup is anchored to. */
	readonly anchor: HTMLElement;
	/** Tabs rendered in order. */
	readonly tabs: readonly ITabDescriptor[];
	/** Initially active tab id. Must match an entry in {@link tabs}. */
	readonly initialTab: string;
	/** Computes a tab's list, or its resting contents when `forSizing` is true. */
	createActionList(activeTab: string, forSizing?: boolean): ITabbedActionListBuildResult<T>;
	/** Item delegate (selection, hide, focus). */
	readonly delegate: IActionListDelegate<T>;
	/** Optional accessibility provider passed to the underlying list. */
	readonly accessibilityProvider?: Partial<IListAccessibilityProvider<IActionListItem<T>>>;
	/** Optional fixed popup width. */
	readonly width?: number;
	/** Context view layer used when the picker must render above another context view. */
	readonly contextViewLayer?: number;
	/** Optional class name to add to the tab bar element (in addition to `.tabbed-action-list-tabbar`). Must be a single class. */
	readonly tabBarClassName?: string;
	/**
	 * Computes the class names on the popup's `.action-widget` element. Re-evaluated
	 * whenever the popup re-renders or its list is refreshed, so state that changes
	 * while the popup stays open is not replayed stale on a tab switch.
	 */
	readonly widgetClassNames?: (activeTab: string) => readonly string[];
	/** Attaches behavior scoped to the popup's `.action-widget` element for its lifetime. */
	renderWidget?(container: HTMLElement): IDisposable;
	/** Tab whose contents fix the popup's height, so switching tabs scrolls instead of resizing. */
	readonly sizingTab?: string;
	/** Budget the sizing tab's height for the rows, header and footer together, with room for controls even on short lists. */
	readonly fixedBody?: { readonly minHeight: number };
	/** Show the checked item's hover after the popup has been positioned. */
	readonly showCheckedItemHover?: boolean;
	/** Optional icon buttons rendered after the tabs. */
	readonly tabBarActions?: readonly ITabBarAction[];
	/**
	 * When tabs show their label beside their icon. `active` labels only the active tab,
	 * and a tab with no icon always shows its label. Defaults to `always`.
	 */
	readonly tabLabels?: 'always' | 'active' | 'never';
	/**
	 * Moves the tabs the tab bar has no room for into a menu, opened by a button with this
	 * label, e.g. "More Providers". The active tab always stays on the bar. When unset, every
	 * tab stays on the bar however many there are.
	 */
	readonly overflowLabel?: string;
	/**
	 * When true, the list's filter row is rendered inside the tab bar in place of the
	 * tabs, rather than as its own row below them.
	 */
	readonly filterInTabBar?: boolean;
	/** Whether the tabs and list are collapsed, leaving only the footer. Re-read on refresh. */
	readonly isBodyCollapsed?: () => boolean;
	/** Renders content pinned below the list, e.g. a persistent option row. */
	renderFooter?(container: HTMLElement, activeTab: string): IDisposable;
	/** Focuses a footer control when the body is collapsed. */
	focusFooter?(): void;
	/**
	 * Renders the body when the active tab has no items, e.g. a sign-in prompt.
	 * When it returns `undefined` the empty list is shown instead.
	 */
	renderEmpty?(container: HTMLElement, activeTab: string): IDisposable | undefined;
	/**
	 * Opens the focused item's details when Right Arrow is pressed in the list.
	 * Returns false when the item has no details.
	 */
	openItemDetails?(item: IActionListItem<T>): boolean;
}

export interface ITabbedActionListRefreshOptions extends IActionListUpdateOptions {
	readonly focusItemId?: string;
	/** Keeps the popup's measured size, for refreshes that only change item state such as a checked row. */
	readonly preserveSize?: boolean;
}

export interface ITabbedActionListDetailsOptions {
	readonly label: string;
	readonly backLabel: string;
	/** Renders a fixed heading beside an icon-only Back button. */
	renderHeader?(container: HTMLElement): IDisposable;
	render(container: HTMLElement): IDisposable;
	focus?(container: HTMLElement): void;
	restoreFocus?(): boolean;
	onBack?(): void;
}

/**
 * A widget that shows a tabbed action list in a context view popup
 */
export class TabbedActionListWidget extends Disposable {

	private readonly _onDidChangeTab = this._register(new Emitter<string>());
	readonly onDidChangeTab = this._onDidChangeTab.event;

	private readonly _onDidHide = this._register(new Emitter<void>());
	readonly onDidHide = this._onDidHide.event;

	private readonly _activePopup = this._register(new MutableDisposable());
	private _swappingTab = false;
	private _refreshActiveList: ((options?: ITabbedActionListRefreshOptions) => void) | undefined;
	private _showDetails: ((options: ITabbedActionListDetailsOptions) => void) | undefined;
	private _hideDetails: (() => void) | undefined;
	private _focusItemAction: ((itemId: string, actionId: string) => boolean) | undefined;
	private _focusItem: ((itemId: string) => boolean) | undefined;
	private _getFocusedItemId: (() => string | undefined) | undefined;
	private _detailsVisible = false;
	/** Boxes and labels from the last render, so the next one can animate from them. */
	private _previousTabBoxes: Map<string, ITabBox> | undefined;
	private _previousTabTexts: ReadonlyMap<string, string> | undefined;
	/** The tabs the last render moved into the overflow menu, and the bar width it fitted them to. */
	private _fittedTabs: { readonly width: number; readonly hidden: ReadonlySet<string> } | undefined;
	/** List height from {@link ITabbedActionListShowOptions.sizingTab}, recomputed when items change. */
	private _fixedListHeight: number | undefined;
	private _fixedPopupHeight: number | undefined;
	private _hasMeasuredSizingTab = false;
	/** Side of the anchor the popup opened on, kept across tab swaps so it cannot jump sides. */
	private _anchorPosition: AnchorPosition | undefined;

	get isVisible(): boolean {
		return !!this._activePopup.value;
	}

	get isShowingDetails(): boolean {
		return this._detailsVisible;
	}

	constructor(
		@IContextViewService private readonly _contextViewService: IContextViewService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IAccessibilityService private readonly _accessibilityService: IAccessibilityService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@IHoverService private readonly _hoverService: IHoverService,
	) {
		super();
	}

	/**
	 * Shows the popup anchored to {@link ITabbedActionListShowOptions.anchor}.
	 * If a popup is already visible, it is replaced in place.
	 */
	show<T>(options: ITabbedActionListShowOptions<T>): void {
		const isSwap = this.isVisible;
		const focusedElement = dom.getActiveElement();
		const focusedAction = isSwap && dom.isHTMLElement(focusedElement) && this._contextViewService.getContextViewElement().contains(focusedElement)
			? options.tabBarActions?.find(action => action.preserveFocus && action.id === focusedElement.dataset.id)
			: undefined;
		if (isSwap) {
			this._swappingTab = true;
			this._activePopup.value = undefined;
		} else {
			// A fresh popup has nothing to animate from, and its models may have changed.
			this._previousTabBoxes = undefined;
			this._previousTabTexts = undefined;
			this._fittedTabs = undefined;
			this._fixedListHeight = undefined;
			this._fixedPopupHeight = undefined;
			this._hasMeasuredSizingTab = false;
			this._anchorPosition = undefined;
		}

		let activeTab = options.initialTab;
		const popupDisposables = new DisposableStore();

		const hide = () => {
			if (this._activePopup.value === popupDisposables) {
				this._activePopup.value = undefined;
			}
		};

		// Reserve the disposable slot up-front so any synchronous hide
		// triggered during render (e.g. an immediate selection) finds the
		// expected disposable to clear.
		this._activePopup.value = popupDisposables;
		popupDisposables.add(toDisposable(() => {
			this._contextViewService.hideContextView();
		}));

		let listRef: ActionList<T> | undefined;

		this._contextViewService.showContextView({
			getAnchor: () => options.anchor,
			render: (container: HTMLElement) => {
				const renderDisposables = new DisposableStore();
				const detailsDisposables = renderDisposables.add(new MutableDisposable<DisposableStore>());
				/** A refresh asked for while the details page is open, run when it closes. */
				let pendingRefresh: ITabbedActionListRefreshOptions | undefined;

				const widget = dom.append(container, dom.$('.action-widget'));
				if (options.renderWidget) {
					renderDisposables.add(options.renderWidget(widget));
				}
				// Programmatic page focus can match :focus-visible even after a pointer click.
				renderDisposables.add(dom.addDisposableListener(widget, dom.EventType.KEY_DOWN, () => widget.classList.add('keyboard-navigation'), true));
				renderDisposables.add(dom.addDisposableListener(widget, dom.EventType.POINTER_DOWN, () => widget.classList.remove('keyboard-navigation'), true));
				if (options.width !== undefined) {
					widget.style.width = `${options.width}px`;
				}
				let widgetClassNames: readonly string[] = [];
				let hasRendered = false;
				const applyWidgetClassNames = () => {
					const next = (options.widgetClassNames?.(activeTab) ?? []).filter(className =>
						className !== ACTION_WIDGET_DROPDOWN_MOTION_CLASS || (hasRendered && !isSwap));
					const removed = widgetClassNames.filter(name => !next.includes(name));
					const added = next.filter(name => !widgetClassNames.includes(name));
					if (removed.length) {
						widget.classList.remove(...removed);
					}
					if (added.length) {
						widget.classList.add(...added);
					}
					widgetClassNames = next;
				};
				applyWidgetClassNames();

				// Intercept mouse-down events outside the picker so those clicks do not interact with controls behind it.
				const block = dom.append(container, dom.$('.context-view-block'));
				renderDisposables.add(dom.addDisposableGenericMouseDownListener(block, e => e.stopPropagation()));

				const main = dom.append(widget, dom.$('.tabbed-action-list-main'));
				const body = dom.append(main, dom.$('.tabbed-action-list-body'));
				const bodyContent = dom.append(body, dom.$('.tabbed-action-list-body-content'));
				const tabBar = dom.append(bodyContent, dom.$('.tabbed-action-list-tabbar'));
				if (options.tabBarClassName) {
					tabBar.classList.add(options.tabBarClassName);
				}
				// A consumer showing a filter hides the strip and takes its place, so the
				// trailing actions never move.
				const tabStrip = dom.append(tabBar, dom.$('.tabbed-action-list-tabstrip'));
				const filterSlot = dom.append(tabBar, dom.$('.tabbed-action-list-filter-slot'));

				const activateTab = (next: string) => {
					if (next === activeTab) {
						return;
					}
					activeTab = next;
					this._onDidChangeTab.fire(next);
					this.show({ ...options, initialTab: next });
				};

				// Kept aside so a tab that loses its label on the next swap can hold on to it
				// while it shrinks.
				const tabTexts = new Map(options.tabs.map(tab => {
					const label = tab.label ?? tab.id;
					// An image icon is drawn by the tab itself rather than through its text.
					const iconPrefix = tab.icon && ThemeIcon.isThemeIcon(tab.icon) ? `$(${tab.icon.id})` : '';
					const labelMode = options.tabLabels ?? 'always';
					const showsLabel = !tab.icon || labelMode === 'always' || (labelMode === 'active' && tab.id === activeTab);
					return [tab.id, showsLabel ? (iconPrefix ? `${iconPrefix} ${label}` : label) : iconPrefix] as const;
				}));

				const radio = renderDisposables.add(new Radio({
					items: options.tabs.map(tab => {
						const label = tab.label ?? tab.id;
						return { text: tabTexts.get(tab.id)!, tooltip: tab.tooltip ?? label, ariaLabel: label, isActive: tab.id === activeTab };
					}),
				}));
				tabStrip.appendChild(radio.domNode);
				options.tabs.forEach((tab, index) => {
					const element = radio.optionElements[index];
					if (element && tab.icon && !ThemeIcon.isThemeIcon(tab.icon)) {
						// A button only styles itself as a text button once it has text, which a tab
						// showing just its image never gets, so it would lose the other tabs' styling.
						element.classList.add('monaco-text-button', 'tabbed-action-list-tab-image-icon');
						element.style.setProperty('--tabbed-action-list-tab-icon-light', asCSSUrl(tab.icon.light));
						element.style.setProperty('--tabbed-action-list-tab-icon-dark', asCSSUrl(tab.icon.dark));
					}
				});
				renderDisposables.add(radio.onDidSelect(index => {
					const next = options.tabs[index];
					if (next) {
						activateTab(next.id);
					}
				}));

				// Lists the tabs the bar has no room for. It only shows while some are hidden.
				const overflowLabel = options.overflowLabel;
				const overflowButton = overflowLabel !== undefined ? dom.append(tabStrip, dom.$('button.tabbed-action-list-tabbar-action.tabbed-action-list-overflow')) : undefined;
				tabBar.classList.toggle('can-overflow-tabs', !!overflowButton);
				/** The tabs the bar has no room for, in tab order. */
				let overflowTabs: readonly ITabDescriptor[] = [];
				let overflowMenuHost: HTMLElement | undefined;
				const overflowMenu = renderDisposables.add(new MutableDisposable<DisposableStore>());
				const closeOverflowMenu = (restoreFocus: boolean) => {
					if (overflowMenu.value) {
						overflowMenu.clear();
						if (restoreFocus) {
							overflowButton?.focus();
						}
					}
				};
				if (overflowButton && overflowLabel !== undefined) {
					overflowButton.dataset.id = 'overflow';
					overflowButton.ariaLabel = overflowLabel;
					overflowButton.setAttribute('aria-haspopup', 'menu');
					overflowButton.setAttribute('aria-expanded', 'false');
					renderDisposables.add(this._hoverService.setupManagedHover(getDefaultHoverDelegate('element'), overflowButton, overflowLabel));
					dom.append(overflowButton, dom.$(`span${ThemeIcon.asCSSSelector(Codicon.more)}`));
					dom.hide(overflowButton);
					const openOverflowMenu = (focusFirstItem: boolean) => {
						const store = new DisposableStore();
						overflowMenu.value = store;
						overflowButton.classList.add('checked');
						overflowButton.setAttribute('aria-expanded', 'true');
						// A context menu would replace this popup, so the menu is hosted inside it instead.
						const host = overflowMenuHost = dom.append(tabBar, dom.$('.context-view.tabbed-action-list-overflow-menu'));
						store.add(toDisposable(() => {
							host.remove();
							overflowMenuHost = undefined;
							overflowButton.classList.remove('checked');
							overflowButton.setAttribute('aria-expanded', 'false');
						}));
						const menu = store.add(new Menu(host, overflowTabs.map(tab => toAction({
							id: tab.id,
							label: tab.label ?? tab.id,
							run: () => {
								closeOverflowMenu(false);
								activateTab(tab.id);
							},
						})), { ariaLabel: overflowLabel }, defaultMenuStyles));
						store.add(menu.onDidCancel(() => closeOverflowMenu(true)));
						store.add(menu.onDidBlur(() => closeOverflowMenu(false)));
						// Starts under the button, moved left as far as it takes to stay on the bar.
						host.style.left = `${Math.max(0, Math.min(overflowButton.offsetLeft, tabBar.clientWidth - host.offsetWidth))}px`;
						menu.focus(focusFirstItem);
					};
					// While the menu is open, pressing the button must not blur the menu, or the click reopens it.
					renderDisposables.add(dom.addDisposableListener(overflowButton, dom.EventType.MOUSE_DOWN, e => {
						if (overflowMenu.value) {
							e.preventDefault();
						}
					}));
					renderDisposables.add(dom.addDisposableListener(overflowButton, dom.EventType.CLICK, e => {
						dom.EventHelper.stop(e, true);
						if (overflowMenu.value) {
							closeOverflowMenu(true);
						} else {
							// A click from Enter or Space has no pointer, and moves straight to the first tab.
							openOverflowMenu(e.detail === 0);
						}
					}));
					renderDisposables.add(dom.addStandardDisposableListener(overflowButton, dom.EventType.KEY_DOWN, e => {
						if (e.keyCode === KeyCode.DownArrow && !overflowMenu.value) {
							dom.EventHelper.stop(e, true);
							openOverflowMenu(true);
						}
					}));
				}
				/** Fits the tabs to the bar's width, so none overflows it or squeezes the active tab's label. */
				let fittedWidth: number | undefined;
				const fitTabs = () => {
					// The tabs animate their widths on a switch, so the bar is only refitted when its own width changes.
					const width = tabBar.clientWidth;
					if (!overflowButton || width === fittedWidth) {
						return;
					}
					fittedWidth = width;
					// Refitting can hide the button or the menu holding focus, which must not leave the popup.
					const activeElement = dom.getActiveElement();
					const overflowHadFocus = activeElement === overflowButton || !!overflowMenuHost?.contains(activeElement);
					closeOverflowMenu(false);
					const elements = radio.optionElements;
					// A switch keeps the tabs the bar already hid, and may only hide more to make room for
					// the new active tab's label: a tab that appears where the user clicked reads as a misclick.
					const previous = this._fittedTabs;
					const keptHidden = previous?.width === width ? previous.hidden : undefined;
					const isHidden = (index: number) => elements[index].style.display === 'none';
					options.tabs.forEach((tab, index) => {
						if (tab.id !== activeTab && keptHidden?.has(tab.id)) {
							dom.hide(elements[index]);
						} else {
							dom.show(elements[index]);
						}
					});
					dom.hide(overflowButton);
					overflowTabs = [];
					// Nothing to fit while the strip is hidden, e.g. by a filter in its place.
					if (!tabStrip.getClientRects().length) {
						return;
					}
					// The tabs may not shrink while measuring, so they spill out of the radio, or the radio out of
					// the bar, by what does not fit. The radio itself may still shrink: sized as a share of the
					// strip, it would otherwise grow with it and overflow by more than its tabs do.
					for (const element of elements) {
						element.style.flexShrink = '0';
					}
					const overflows = () => radio.domNode.scrollWidth > radio.domNode.clientWidth + 1 || tabBar.scrollWidth > tabBar.clientWidth + 1;
					if (options.tabs.some((_, index) => isHidden(index)) || overflows()) {
						dom.show(overflowButton);
						for (let index = options.tabs.length - 1; index >= 0 && overflows(); index--) {
							if (options.tabs[index].id !== activeTab) {
								dom.hide(elements[index]);
							}
						}
						overflowTabs = options.tabs.filter((_, index) => isHidden(index));
						if (!overflowTabs.length) {
							dom.hide(overflowButton);
						}
					}
					for (const element of elements) {
						element.style.removeProperty('flex-shrink');
					}
					this._fittedTabs = { width, hidden: new Set(overflowTabs.map(tab => tab.id)) };
					if (overflowHadFocus) {
						if (overflowTabs.length) {
							overflowButton.focus();
						} else {
							radio.focusActiveItem();
						}
					}
				};
				if (overflowButton) {
					// The window can narrow or widen the popup, e.g. against its maximum width, without laying it out
					// again. Refitting resizes the bar, so it waits for the next frame rather than reentering the observer.
					const scheduledFit = renderDisposables.add(new MutableDisposable());
					const tabBarObserver = renderDisposables.add(new dom.DisposableResizeObserver('TabbedActionListWidget.tabBar', () => {
						scheduledFit.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(tabBar), () => fitTabs());
					}, dom.getWindow(tabBar)));
					renderDisposables.add(tabBarObserver.observe(tabBar));
				}
				let tabBarActionToFocus: HTMLElement | undefined;
				for (const tabAction of options.tabBarActions ?? []) {
					const container = tabAction.alignEnd ? tabBar : tabStrip;
					const button = dom.append(container, dom.$('button.tabbed-action-list-tabbar-action'));
					button.classList.toggle('align-end', !!tabAction.alignEnd);
					button.classList.toggle('checked', !!tabAction.checked);
					button.dataset.id = tabAction.id;
					if (tabAction === focusedAction) {
						tabBarActionToFocus = button;
					}
					button.ariaLabel = tabAction.tooltip;
					// `aria-disabled` rather than `disabled`, so the button stays focusable and hoverable to explain why.
					const disabledReason = tabAction.disabledReason;
					button.classList.toggle('disabled', !!disabledReason);
					if (disabledReason) {
						button.setAttribute('aria-disabled', 'true');
						button.setAttribute('aria-description', disabledReason);
					}
					const hover = disabledReason ?? tabAction.tooltip;
					// A disabled reason always uses a managed hover: a native title is easy to miss and never shows on keyboard focus.
					if (tabAction.useManagedHover || disabledReason) {
						renderDisposables.add(this._hoverService.setupManagedHover(getDefaultHoverDelegate('element'), button, hover));
					} else {
						button.title = hover;
					}
					// Only an action with a real on/off state announces as a toggle. A
					// momentary one would otherwise read as a toggle that is switched off.
					if (tabAction.checked !== undefined) {
						button.setAttribute('aria-pressed', String(tabAction.checked));
					}
					dom.append(button, dom.$(`span${ThemeIcon.asCSSSelector(tabAction.icon)}`));
					renderDisposables.add(dom.addDisposableListener(button, dom.EventType.CLICK, e => {
						dom.EventHelper.stop(e, true);
						if (!disabledReason) {
							tabAction.run();
						}
					}));
					renderDisposables.add(dom.addStandardDisposableListener(button, dom.EventType.KEY_DOWN, e => {
						if (e.equals(KeyCode.Enter)) {
							dom.EventHelper.stop(e, true);
							button.click();
						}
					}));
					if (tabAction.render) {
						renderDisposables.add(tabAction.render(button));
					}
				}

				// Built before the active tab's list because a consumer may hold per-tab state
				// while building, and the active tab has to be the one that keeps it.
				const sizingTab = options.tabs.find(tab => tab.id === options.sizingTab)?.id;
				const needsSizing = !this._hasMeasuredSizingTab && sizingTab !== undefined;
				const sizingBuild = needsSizing
					? options.createActionList(sizingTab, true)
					: undefined;

				const { items, listOptions } = options.createActionList(activeTab);
				const emptyBody = items.length === 0 ? this._renderEmptyBody(bodyContent, options, activeTab, renderDisposables) : undefined;
				const getExpandedPopupHeight = () => widget.offsetHeight - body.offsetHeight + bodyContent.offsetHeight;
				// Padding belongs to the popup's chrome, not the list's content height.
				const getChromeHeight = (listElement: HTMLElement) => getExpandedPopupHeight() - (emptyBody ? emptyBody.offsetHeight : dom.getContentHeight(listElement));
				const list = renderDisposables.add(this._instantiationService.createInstance(
					ActionList<T>,
					options.user,
					false,
					items,
					options.delegate,
					options.accessibilityProvider,
					{
						...listOptions,
						anchorPosition: this._anchorPosition ?? listOptions?.anchorPosition,
						// The tabs are part of the popup, so they have to fit beside the anchor too.
						getPopupChromeHeight: getChromeHeight,
					},
					options.anchor,
				));
				listRef = list;
				const measureSizing = (sizing: ITabbedActionListBuildResult<T>) => {
					const height = list.computeHeightForItems(sizing.items, sizing.listOptions?.collapsedByDefault, sizing.listOptions);
					return height ? Math.max(options.fixedBody?.minHeight ?? 0, height) : undefined;
				};
				this._focusItemAction = (itemId, actionId) => !body.inert && list.focusItemAction(itemId, actionId);
				this._focusItem = itemId => {
					if (body.inert) {
						return false;
					}
					list.focusItemById(itemId);
					return dom.isAncestorOfActiveElement(list.domNode);
				};
				this._getFocusedItemId = () => (list.getFocusedElement()?.item as { id?: string } | undefined)?.id;
				// Rebuilding has to ask the consumer again, since what the popup shows can
				// depend on state that changed while it stayed open.
				this._refreshActiveList = refreshOptions => {
					if (this._detailsVisible) {
						// Keep the popup's size and scroll position afterwards only if every deferred
						// request asked to, so a refresh that has to re-measure still does.
						pendingRefresh = {
							preserveSize: !!refreshOptions?.preserveSize && (!pendingRefresh || !!pendingRefresh.preserveSize),
							preserveScrollPosition: !!refreshOptions?.preserveScrollPosition && (!pendingRefresh || !!pendingRefresh.preserveScrollPosition),
						};
						return;
					}
					finishActionWidgetOpeningAnimation(widget);
					const hadFocus = dom.isAncestorOfActiveElement(widget);
					const bodyHeight = body.offsetHeight;
					if (options.isBodyCollapsed?.() && dom.isAncestorOfActiveElement(body)) {
						options.focusFooter?.();
					}
					if (body.inert !== !!options.isBodyCollapsed?.()) {
						// Refreshing must not anchor a hover against the body's old position.
						list.setHoverEnabled(false);
					}
					applyWidgetClassNames();
					const preserveSize = !!refreshOptions?.preserveSize;
					const sizing = sizingTab !== undefined && !preserveSize
						? options.createActionList(sizingTab, true)
						: undefined;
					const refreshed = options.createActionList(activeTab);
					if (list.headerContainer) {
						list.headerContainer.hidden = !refreshed.listOptions?.headerText;
					}
					const sizingHeight = sizing ? measureSizing(sizing) : undefined;
					const sizingChanged = !preserveSize && sizingHeight !== this._fixedListHeight;
					if (sizingChanged) {
						this._fixedListHeight = sizingHeight;
						this._fixedPopupHeight = undefined;
					}
					list.updateItems(refreshed.items, refreshOptions?.focusItemId, {
						focusFilter: refreshOptions?.focusFilter,
						preserveHover: refreshOptions?.preserveHover,
						preserveScrollPosition: refreshOptions?.preserveScrollPosition,
						animateItemMove: refreshOptions?.animateItemMove && !this._accessibilityService.isMotionReduced(),
					});
					if (sizingChanged) {
						layout();
						this._contextViewService.layout();
					}
					updateBodyCollapsed(bodyHeight);
					if (hadFocus && !dom.isAncestorOfActiveElement(widget)) {
						if (body.inert) {
							options.focusFooter?.();
						} else if (emptyBody) {
							radio.focusActiveItem();
						} else {
							list.focus();
						}
					}
				};
				renderDisposables.add(toDisposable(() => {
					this._refreshActiveList = undefined;
					this._showDetails = undefined;
					this._hideDetails = undefined;
					this._focusItemAction = undefined;
					this._focusItem = undefined;
					this._getFocusedItemId = undefined;
					this._detailsVisible = false;
				}));

				if (!emptyBody) {
					if (list.headerContainer) {
						bodyContent.appendChild(list.headerContainer);
					}
					if (list.filterContainer) {
						// The filter takes the tabs' place inside the bar, so the trailing
						// actions stay put and no extra row appears.
						(options.filterInTabBar ? filterSlot : bodyContent).appendChild(list.filterContainer);
					}
					bodyContent.appendChild(list.domNode);
					if (list.footerContainer) {
						bodyContent.appendChild(list.footerContainer);
					}
				}

				let footer: HTMLElement | undefined;
				if (options.renderFooter) {
					footer = dom.append(main, dom.$('.tabbed-action-list-footer'));
					renderDisposables.add(options.renderFooter(footer, activeTab));
				}

				// Measured from the sizing tab's own items, so every tab lands on the same
				// height however the popup opened.
				if (needsSizing) {
					const sizing = sizingBuild ?? { items, listOptions };
					this._fixedListHeight = measureSizing(sizing);
					this._hasMeasuredSizingTab = true;
				}

				const layout = () => {
					if (this._detailsVisible) {
						return;
					}
					let contentHeight = this._fixedListHeight;
					if (this._fixedPopupHeight !== undefined) {
						contentHeight = Math.max(0, this._fixedPopupHeight - getChromeHeight(list.domNode));
					} else if (options.fixedBody && contentHeight !== undefined) {
						const headerHeight = list.headerContainer ? dom.getTotalHeight(list.headerContainer) : 0;
						contentHeight = Math.max(0, Math.min(contentHeight, list.viewportMaxHeight) - headerHeight - (footer?.offsetHeight ?? 0));
					}
					const width = list.layout(0, contentHeight);
					widget.style.width = `${options.width ?? width}px`;
					fitTabs();
					if (emptyBody && this._fixedListHeight !== undefined) {
						emptyBody.style.minHeight = list.domNode.style.height;
					}
					if (this._fixedListHeight !== undefined && this._fixedPopupHeight === undefined) {
						this._fixedPopupHeight = getExpandedPopupHeight();
					}
				};
				layout();
				this._anchorPosition ??= list.anchorPosition;

				const bodyAnimation = renderDisposables.add(new MutableDisposable<DisposableStore>());
				const finishBodyAnimation = () => {
					bodyAnimation.clear();
					this._contextViewService.layout();
					list.setHoverEnabled(!body.inert);
				};
				const updateBodyCollapsed = (fromHeight?: number) => {
					const collapsed = !!options.isBodyCollapsed?.();
					if (body.inert === collapsed) {
						return;
					}
					bodyAnimation.clear();
					list.setHoverEnabled(false);
					body.inert = collapsed;
					body.classList.toggle('collapsed', collapsed);

					if (fromHeight !== undefined && !this._accessibilityService.isMotionReduced()) {
						const animationDisposables = new DisposableStore();
						bodyAnimation.value = animationDisposables;
						body.classList.add('animating');
						const animation = body.animate([
							{ height: `${fromHeight}px` },
							{ height: `${collapsed ? 0 : bodyContent.offsetHeight}px` },
						], BODY_COLLAPSE_ANIMATION);
						animationDisposables.add(toDisposable(() => {
							animation.cancel();
							body.classList.remove('animating');
						}));
						animationDisposables.add(dom.animate(dom.getWindow(body), () => this._contextViewService.layout()));
						animationDisposables.add(dom.addDisposableListener(animation, 'finish', finishBodyAnimation));
					}
					if (fromHeight !== undefined) {
						this._contextViewService.layout();
					}
					if (!bodyAnimation.value) {
						list.setHoverEnabled(!collapsed);
					}
				};
				updateBodyCollapsed();
				if (options.isBodyCollapsed) {
					renderDisposables.add(this._accessibilityService.onDidChangeReducedMotion(() => {
						if (this._accessibilityService.isMotionReduced()) {
							finishBodyAnimation();
						}
					}));
				}

				if (footer) {
					const observer = renderDisposables.add(new dom.DisposableResizeObserver('TabbedActionListWidget.footer', () => {
						if (this._detailsVisible) {
							return;
						}
						layout();
						this._contextViewService.layout();
					}, dom.getWindow(footer)));
					renderDisposables.add(observer.observe(footer, { box: 'border-box' }));
				}

				this._showDetails = details => {
					const previousFocus = dom.getActiveElement();
					const store = new DisposableStore();
					detailsDisposables.value = store;
					this._detailsVisible = true;
					bodyAnimation.clear();
					list.setHoverEnabled(false);
					main.style.width = `${main.offsetWidth}px`;
					const showAbove = list.anchorPosition === AnchorPosition.ABOVE
						|| (list.anchorPosition === undefined && widget.getBoundingClientRect().bottom <= options.anchor.getBoundingClientRect().top);

					const page = dom.append(widget, dom.$('.tabbed-action-list-details', { role: 'dialog', 'aria-label': details.label, tabindex: '-1' }));
					store.add(toDisposable(() => page.remove()));
					const header = dom.append(page, dom.$('.tabbed-action-list-details-header'));
					const backKeybinding = getKeybindingLabel(this._keybindingService, DETAILS_BACK_KEYBINDING);
					const backTitle = backKeybinding
						? localize('tabbedActionList.backWithKeybinding', "{0} ({1})", details.backLabel, backKeybinding)
						: details.backLabel;
					let back: ActionBar | Button;
					if (details.renderHeader) {
						back = store.add(new ActionBar(header, { ariaLabel: details.backLabel }));
						back.push(toAction({
							id: 'details.back',
							label: details.backLabel,
							tooltip: backTitle,
							class: ThemeIcon.asClassName(Codicon.arrowLeft),
							run: () => goBack(),
						}), { icon: true, label: false });
						store.add(details.renderHeader(header));
					} else {
						back = store.add(new Button(header, {
							...defaultButtonStyles,
							supportIcons: true,
							ariaLabel: backTitle,
							title: backTitle,
							buttonBackground: undefined,
							buttonBorder: undefined,
							buttonForeground: 'var(--vscode-foreground)',
							buttonHoverBackground: 'var(--vscode-toolbar-hoverBackground)',
						}));
						back.label = `$(${Codicon.arrowLeft.id}) ${details.backLabel}`;
						store.add(back.onDidClick(() => goBack()));
					}

					const viewport = dom.$('.tabbed-action-list-details-viewport');
					const content = dom.append(viewport, dom.$('.tabbed-action-list-details-content'));
					const scrollbar = store.add(new DomScrollableElement(viewport, {
						horizontal: ScrollbarVisibility.Hidden,
						vertical: ScrollbarVisibility.Auto,
					}));
					page.appendChild(scrollbar.getDomNode());
					store.add(details.render(content));
					// Details never make the popup shorter than its list, so opening them does not resize it;
					// longer details may grow it, up to a limit.
					const pageHeight = Math.max(main.offsetHeight, Math.min(400, header.offsetHeight + content.offsetHeight));
					const goBack = () => {
						this._detailsVisible = false;
						widget.classList.remove('showing-details');
						main.inert = false;
						main.removeAttribute('aria-hidden');
						main.style.removeProperty('width');
						detailsDisposables.clear();
						this._hideDetails = undefined;
						if (pendingRefresh) {
							const refreshOptions = pendingRefresh;
							pendingRefresh = undefined;
							this._refreshActiveList?.(refreshOptions);
						}
						layout();
						this._contextViewService.layout();
						list.setHoverEnabled(!body.inert);
						if (!details.restoreFocus?.()) {
							if (dom.isHTMLElement(previousFocus) && previousFocus.isConnected && main.contains(previousFocus) && !previousFocus.closest('[inert]')) {
								previousFocus.focus();
							}
							if (!dom.isAncestorOfActiveElement(main)) {
								if (body.inert) {
									options.focusFooter?.();
								} else {
									list.focus();
								}
							}
						}
						details.onBack?.();
					};
					this._hideDetails = goBack;
					store.add(dom.addDisposableListener(page, dom.EventType.KEY_DOWN, (event: KeyboardEvent) => {
						if (event.isComposing) {
							return;
						}
						if (event.key === 'Escape') {
							dom.EventHelper.stop(event, true);
							hide();
						} else if (new StandardKeyboardEvent(event).equals(DETAILS_BACK_KEYBINDING)) {
							dom.EventHelper.stop(event, true);
							goBack();
						} else if (event.key === 'PageDown' || event.key === 'PageUp') {
							dom.EventHelper.stop(event, true);
							scrollbar.setScrollPosition({ scrollTop: viewport.scrollTop + (event.key === 'PageDown' ? 1 : -1) * viewport.clientHeight });
						}
					}, true));
					store.add(dom.addDisposableListener(viewport, dom.EventType.SCROLL, () => scrollbar.scanDomNode()));
					const layoutDetails = () => {
						const targetWindow = dom.getWindow(page);
						const anchor = options.anchor.getBoundingClientRect();
						const available = showAbove ? anchor.top : targetWindow.innerHeight - anchor.bottom;
						const height = Math.max(0, Math.min(pageHeight, available / dom.getDomNodeZoomLevel(page) - 16));
						viewport.style.height = `${Math.max(0, height - header.offsetHeight)}px`;
						scrollbar.scanDomNode();
						this._contextViewService.layout();
					};
					const observer = store.add(new dom.DisposableResizeObserver('TabbedActionListWidget.details', () => {
						scrollbar.scanDomNode();
						this._contextViewService.layout();
					}, dom.getWindow(page)));
					store.add(observer.observe(content));
					store.add(observer.observe(page));
					store.add(dom.addDisposableListener(dom.getWindow(page), dom.EventType.RESIZE, layoutDetails));
					main.inert = true;
					main.setAttribute('aria-hidden', 'true');
					widget.classList.add('showing-details');
					layoutDetails();
					// Focusing before layout can scroll the anchor out of place.
					details.focus ? details.focus(page) : back.focus();
				};
				// Boxes are read before the animation starts, so they are the resting ones.
				const tabBoxes = this._measureTabBoxes(radio, options.tabs);
				renderDisposables.add(this._animateTabResize(radio, options.tabs, tabBoxes, tabTexts));
				this._previousTabBoxes = tabBoxes;
				this._previousTabTexts = tabTexts;
				if (tabBarActionToFocus) {
					tabBarActionToFocus.focus();
				} else if (body.inert) {
					options.focusFooter?.();
				} else if (emptyBody) {
					// The list is not in the DOM at all, so focusing it would drop focus
					// out of the popup. The active tab is the nearest thing to act on, and
					// it leads to the empty body's own action.
					radio.focusActiveItem();
				} else {
					list.focus();
				}

				// Keyboard nav. Bound to the popup widget so we don't
				// observe unrelated document-wide keypresses.
				renderDisposables.add(dom.addStandardDisposableListener(widget, 'keydown', e => {
					const target = e.target as HTMLElement | null;
					const onTabBar = !!target?.closest('.tabbed-action-list-tabbar');
					const onFooter = !!target?.closest('.tabbed-action-list-footer');
					const onEditable = !!target?.closest('input, textarea, [contenteditable="true"]');
					// The empty body and the hover panel carry controls of their own, e.g. a
					// sign-in button or the detail card's pin, and so do rows with a toolbar or
					// switch. Keys pressed there belong to those controls rather than to the list
					// sitting behind them.
					const onOwnControls = !!target?.closest('.tabbed-action-list-empty, .tabbed-action-list-overflow-menu, .action-list-submenu-panel, .tabbed-action-list-details, .action-list-item-toolbar, .action-list-item-inline-toggle');
					const listNavigation = !onTabBar && !onFooter && !onOwnControls;

					if (e.keyCode === KeyCode.Escape) {
						dom.EventHelper.stop(e, true);
						hide();
						return;
					}
					if (e.keyCode === KeyCode.Enter && listNavigation) {
						dom.EventHelper.stop(e, true);
						list.acceptSelected();
						return;
					}
					if (e.equals(KeyCode.Space) && listNavigation && !onEditable && target && list.domNode.contains(target)) {
						dom.EventHelper.stop(e, true);
						if (!list.toggleFocusedSection()) {
							list.acceptSelected();
						}
						return;
					}
					if (e.keyCode === KeyCode.UpArrow && listNavigation) {
						dom.EventHelper.stop(e, true);
						list.focusPrevious();
						return;
					}
					if (e.keyCode === KeyCode.DownArrow && listNavigation) {
						dom.EventHelper.stop(e, true);
						list.focusNext();
						return;
					}
					const switchTab = (delta: number) => {
						const currentIndex = options.tabs.findIndex(t => t.id === activeTab);
						if (currentIndex >= 0) {
							activateTab(options.tabs[(currentIndex + delta + options.tabs.length) % options.tabs.length].id);
						}
					};
					const tabDelta = e.equals(NEXT_TAB_KEYBINDING) ? 1 : e.equals(PREVIOUS_TAB_KEYBINDING) ? -1 : 0;
					if (tabDelta) {
						// Text fields keep their own keys, and the tabs are covered by details or a collapsed body.
						if (!onEditable && !this._detailsVisible && !body.inert) {
							dom.EventHelper.stop(e, true);
							switchTab(tabDelta);
						}
						return;
					}
					if (e.keyCode !== KeyCode.LeftArrow && e.keyCode !== KeyCode.RightArrow) {
						return;
					}
					if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || onFooter || onOwnControls || onEditable) {
						return;
					}
					// Left and Right move between tabs only on the tab bar. In the list they
					// belong to the rows: like a tree, Left collapses the focused row's section
					// and Right expands it from its toggle, while Right on any other row opens
					// that item's details.
					if (onTabBar) {
						dom.EventHelper.stop(e, true);
						switchTab(e.keyCode === KeyCode.RightArrow ? 1 : -1);
						return;
					}
					const focused = target && list.domNode.contains(target) ? list.getFocusedElement() : undefined;
					if (!focused) {
						return;
					}
					const handled = e.keyCode === KeyCode.LeftArrow
						? list.collapseFocusedSection()
						: focused.isSectionToggle
							? list.expandFocusedSection()
							: !!options.openItemDetails?.(focused);
					if (handled) {
						dom.EventHelper.stop(e, true);
					}
				}));

				// Dismiss when focus leaves the popup. Suppressed during a
				// tab swap so the teardown of the previous popup doesn't
				// take the new one down with it.
				const focusTracker = renderDisposables.add(dom.trackFocus(container));
				renderDisposables.add(focusTracker.onDidBlur(() => {
					if (this._swappingTab) {
						return;
					}
					const activeElement = dom.getActiveElement();
					if (activeElement && (dom.isAncestorUsingFlowTo(activeElement, container) || activeElement.closest('.action-widget-hover') || activeElement.closest('.action-list-submenu-panel'))) {
						return;
					}
					hide();
				}));

				hasRendered = true;
				applyWidgetClassNames();
				if (!isSwap) {
					widget.classList.add(ACTION_WIDGET_ANIMATED_CLASS);
				}
				return renderDisposables;
			},
			onHide: () => {
				listRef = undefined;
				// Skip consumer callbacks during a tab swap — we are about
				// to re-show with the same anchor, so the consumer should
				// not e.g. refocus the trigger button between hide and show.
				if (this._swappingTab) {
					return;
				}
				// External dismissal (Escape, click outside) — clear our
				// own tracker so `isVisible` reflects reality. Done before
				// firing consumer callbacks in case they re-show.
				if (this._activePopup.value === popupDisposables) {
					this._activePopup.value = undefined;
				}
				options.delegate.onHide?.();
				this._onDidHide.fire();
			},
			get anchorPosition() { return listRef?.anchorPosition; },
			layer: options.contextViewLayer,
		}, undefined, false);

		if (options.showCheckedItemHover && !options.isBodyCollapsed?.()) {
			listRef?.showHoverForCheckedItem();
		}

		if (isSwap) {
			this._swappingTab = false;
		}
	}

	/** Boxes of the currently rendered tabs, keyed by tab id. Tabs moved into the overflow menu have none. */
	private _measureTabBoxes(radio: Radio, tabs: readonly ITabDescriptor[]): Map<string, ITabBox> {
		const boxes = new Map<string, ITabBox>();
		const elements = radio.optionElements;
		for (let index = 0; index < tabs.length; index++) {
			const element = elements[index];
			if (element && element.style.display !== 'none') {
				boxes.set(tabs[index].id, readTabBox(element));
			}
		}
		return boxes;
	}

	/** Grows and shrinks the tabs from the boxes the previous render left them in. */
	private _animateTabResize(radio: Radio, tabs: readonly ITabDescriptor[], boxes: ReadonlyMap<string, ITabBox>, texts: ReadonlyMap<string, string>): IDisposable {
		const store = new DisposableStore();
		const previousBoxes = this._previousTabBoxes;
		const previousTexts = this._previousTabTexts;
		if (!previousBoxes || this._accessibilityService.isMotionReduced()) {
			return store;
		}
		const elements = radio.optionElements;
		for (let index = 0; index < tabs.length; index++) {
			const element = elements[index];
			const from = previousBoxes.get(tabs[index].id);
			const to = boxes.get(tabs[index].id);
			// A tab that is not laid out yet measures 0, which would animate it away.
			if (!element || !from || !to || to.width <= 0 || Math.abs(from.width - to.width) < 1) {
				continue;
			}
			const animation = element.animate([
				{ width: `${from.width}px`, paddingLeft: from.paddingLeft, paddingRight: from.paddingRight, columnGap: from.columnGap },
				{ width: `${to.width}px`, paddingLeft: to.paddingLeft, paddingRight: to.paddingRight, columnGap: to.columnGap },
			], TAB_RESIZE_ANIMATION);
			store.add(toDisposable(() => animation.cancel()));

			// Without its old label a closing tab drops the text at once and slides a lone
			// icon across the space it filled.
			const previousText = previousTexts?.get(tabs[index].id);
			const currentText = texts.get(tabs[index].id);
			if (to.width < from.width && previousText !== undefined && previousText !== currentText) {
				store.add(this._holdLabelWhileShrinking(radio, index, element, animation, previousText));
			}
		}
		return store;
	}

	/** Keeps a closing tab's label on screen, collapsed to nothing by the time it settles. */
	private _holdLabelWhileShrinking(radio: Radio, index: number, element: HTMLElement, animation: Animation, previousText: string): IDisposable {
		const store = new DisposableStore();
		store.add(radio.overrideOptionLabel(index, previousText));
		element.classList.add('label-collapsing');
		store.add(toDisposable(() => element.classList.remove('label-collapsing')));
		// The label has to reach zero width, or it still displaces the resting icon.
		const labelSpan = [...element.children].find((child): child is HTMLElement =>
			dom.isHTMLElement(child) && !child.classList.contains('codicon'));
		labelSpan?.animate([{ maxWidth: `${labelSpan.scrollWidth}px` }, { maxWidth: '0px' }], TAB_RESIZE_ANIMATION);
		animation.finished.then(() => store.dispose(), () => { });
		return store;
	}

	hide(): void {
		this._activePopup.value = undefined;
	}

	/**
	 * Rebuilds the active tab and remeasures its resting sizing contents without dismissing the popup.
	 * Focus is retained, and `preserveHover` keeps the live detail panel.
	 */
	refreshActiveList(options?: ITabbedActionListRefreshOptions): void {
		this._refreshActiveList?.(options);
	}

	/** Shows a drill-in page while retaining the list's filter, expansion, scroll, and focus state. */
	showDetails(options: ITabbedActionListDetailsOptions): void {
		this._showDetails?.(options);
	}

	hideDetails(): void {
		this._hideDetails?.();
	}

	focusItemAction(itemId: string, actionId: string): boolean {
		return this._focusItemAction?.(itemId, actionId) ?? false;
	}

	/** Focuses a list row by its item's `id`. Returns whether the list took focus. */
	focusItem(itemId: string): boolean {
		return this._focusItem?.(itemId) ?? false;
	}

	/** The `id` of the item of the active list's focused row, which Enter would act on. */
	get focusedItemId(): string | undefined {
		return this._getFocusedItemId?.();
	}

	/** Renders the caller's empty body, or nothing when it declines to handle the empty tab. */
	private _renderEmptyBody<T>(widget: HTMLElement, options: ITabbedActionListShowOptions<T>, activeTab: string, disposables: DisposableStore): HTMLElement | undefined {
		if (!options.renderEmpty) {
			return undefined;
		}
		const body = dom.append(widget, dom.$('.tabbed-action-list-empty'));
		const rendered = options.renderEmpty(body, activeTab);
		if (!rendered) {
			body.remove();
			return undefined;
		}
		disposables.add(rendered);
		return body;
	}

	override dispose(): void {
		this._activePopup.value = undefined;
		super.dispose();
	}
}
