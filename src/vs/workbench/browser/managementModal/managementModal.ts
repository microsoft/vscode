/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../base/browser/dom.js';
import { createStyleSheet } from '../../../base/browser/domStylesheets.js';
import { StandardKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { IActionViewItem } from '../../../base/browser/ui/actionbar/actionbar.js';
import { BaseActionViewItem, IActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { status } from '../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { HoverStyle, IHoverLifecycleOptions } from '../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../base/browser/ui/inputbox/inputBox.js';
import { IVerticalSashLayoutProvider, Orientation, Sash, SashState } from '../../../base/browser/ui/sash/sash.js';
import { DomScrollableElement } from '../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ITableContextMenuEvent } from '../../../base/browser/ui/table/table.js';
import { IAction, IActionRunner, Separator, toAction } from '../../../base/common/actions.js';
import { disposableTimeout } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Codicon } from '../../../base/common/codicons.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { escapeIcons } from '../../../base/common/iconLabels.js';
import { KeyCode } from '../../../base/common/keyCodes.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize, localize2 } from '../../../nls.js';
import { EditorContextKeys } from '../../../editor/common/editorContextKeys.js';
import { MenuWorkbenchToolBar } from '../../../platform/actions/browser/toolbar.js';
import { Action2, IMenuActionOptions, MenuId, registerAction2 } from '../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { ResultKind } from '../../../platform/keybinding/common/keybindingResolver.js';
import { KeybindingWeight } from '../../../platform/keybinding/common/keybindingsRegistry.js';
import { RawWorkbenchListFocusContextKey, WorkbenchTable, WorkbenchTreeFindOpen, WorkbenchTreeStickyScrollFocused } from '../../../platform/list/browser/listService.js';
import { inQuickInputContext } from '../../../platform/quickinput/browser/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { IManagementModalColumn, IManagementModalRowAction, ManagementModalRowActionsRenderer } from './managementModalTable.js';
import './media/managementModal.css';

export type { IManagementModalColumn, IManagementModalColumnSort, IManagementModalRowAction } from './managementModalTable.js';

/** A management modal's detail panel or the draft form over it is open, so Escape closes that first. */
export const ManagementModalPanelOpenContext = new RawContextKey<boolean>('managementModalPanelOpen', false);

const CLOSE_PANEL_COMMAND_ID = 'workbench.action.managementModal.closePanel';
const HEADER_ROW_HEIGHT = 28;
const DEFAULT_ROW_HEIGHT = 32;

/** Borderless icon buttons for panel headers and filter bars; CSS supplies hover and focus. */
export const managementModalIconButtonStyles = { ...defaultButtonStyles, secondary: true, buttonSecondaryBorder: undefined, buttonSecondaryBackground: undefined, buttonSecondaryHoverBackground: undefined, buttonSecondaryForeground: undefined };

/** A destination in the navigation: a scope of the collection, which shows the table, or a page the consumer renders. */
export interface IManagementModalNavigationItem {
	readonly kind: 'collection' | 'page';
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	/** Shows a count after the label, set with {@link ManagementModalWidget.updateNavigationItem}. */
	readonly showsCount?: boolean;
	/** For pages: an extra class on the page's container, for the consumer's styles. */
	readonly className?: string;
}

export interface IManagementModalNavigationSeparator {
	readonly kind: 'separator';
}

/** One option of a segmented filter, such as All, Enabled and Disabled. */
export interface IManagementModalSegment {
	readonly id: string;
	readonly label: string;
	/** Says what the option shows, on hover and to screen readers. */
	readonly description: string;
}

/** Something about the collection that needs attention, such as loading, a failed refresh or an unreachable source. */
export interface IManagementModalNotice {
	readonly severity: 'progress' | 'info' | 'warning' | 'error';
	readonly text: string;
	/** What happened and what to do about it, for the hover and accessible text. */
	readonly details: string;
}

/** A message shown in place of the table's rows: an empty collection, no matches, loading or a failure. */
export interface IManagementModalCollectionMessage {
	readonly kind: 'empty' | 'noMatches' | 'loading' | 'error';
	readonly title: string;
	readonly description?: string;
	/** The next step, such as Create or Clear Filters. */
	readonly actions?: readonly IAction[];
}

/** The parts of the filter bar above the collection, in the order they appear. */
export type ManagementModalFilterBarItem =
	| { readonly kind: 'segments'; readonly ariaLabel: string; readonly segments: readonly IManagementModalSegment[]; readonly initial: string }
	| { readonly kind: 'facet'; readonly id: string; readonly allLabel: string }
	| { readonly kind: 'notices' }
	| { readonly kind: 'search'; readonly placeholder: string; readonly ariaLabel: string }
	| {
		readonly kind: 'custom';
		/** Each element this adds to the filter bar is one control, which leaves the tab order while the details cover all of it. */
		render(container: HTMLElement, instantiationService: IInstantiationService): IDisposable | void;
	};

export interface IManagementModalTableOptions<T> {
	/** The table's accessible name, such as "Automations. Columns: Name, Schedule." */
	readonly ariaLabel: string;
	/** Names the header row's table, such as "Automation columns". */
	readonly columnHeadersLabel: string;
	readonly columns: readonly IManagementModalColumn<T>[];
	readonly defaultSort: { readonly column: string; readonly descending: boolean };
	readonly rowHeight?: number;
	getId(row: T): string;
	/** The row's accessible name, which also feeds the Accessible View. */
	getAriaLabel(row: T): string;
	getKeyboardNavigationLabel(row: T): string;
	/** Buttons at the end of each row, shown on hover, selection or keyboard focus. */
	readonly rowActions?: { readonly width: number; getActions(row: T): readonly IManagementModalRowAction[] };
	/** Focusable controls the cell renderers register, so focus stays on the same control when rows update. */
	readonly rowControls?: ManagementModalRowControls;
	/** Shows the row's context menu; `onHide` returns focus to the table. */
	showContextMenu?(row: T, anchor: ITableContextMenuEvent<T>['anchor'], onHide: () => void): void;
}

export interface IManagementModalDetailsOptions<T> {
	/** Names the details region, such as "Automation details". */
	readonly ariaLabel: string;
	getTitle(row: T): string;
	getIcon(row: T): ThemeIcon;
	/** Fills the details content for the row; called whenever the row is shown or its data changes. */
	render(row: T): void;
	/** The details closed or their row went away. */
	clear?(): void;
	/** The panel's width changed. */
	didResize?(): void;
}

export interface IManagementModalOptions<T> {
	/** Extra classes on the root, for the consumer's own styles. */
	readonly className?: string;
	readonly navigation: {
		readonly ariaLabel: string;
		readonly items: readonly (IManagementModalNavigationItem | IManagementModalNavigationSeparator)[];
		readonly initial: string;
	};
	readonly filterBar: { readonly ariaLabel: string; readonly items: readonly ManagementModalFilterBarItem[] };
	readonly actions?: {
		readonly menuId: MenuId;
		readonly ariaLabel: string;
		readonly actionRunner?: IActionRunner;
		readonly menuOptions?: IMenuActionOptions;
		readonly actionViewItemProvider?: (action: IAction, options: IActionViewItemOptions, instantiationService: IInstantiationService) => IActionViewItem | undefined;
	};
	readonly table: IManagementModalTableOptions<T>;
	readonly details: IManagementModalDetailsOptions<T>;
	readonly form: { readonly icon?: ThemeIcon; readonly cancelLabel: string };
	/** Where the detail panel's width is kept when someone drags it. */
	readonly panelWidthStorageKey: string;
	/** Below this width the navigation, collection and details stack vertically. */
	readonly narrowWidth?: number;
	/** Binds the consumer's context keys before anything renders, so menus see them from the start. */
	initializeContext?(contextKeyService: IContextKeyService): void;
	/** Renders a navigation page into its container while it shows; the result is disposed when the page hides. */
	renderPage?(id: string, container: HTMLElement): IDisposable;
	/** Whether an item still exists even though the current filters hide it, so its details can come back. */
	hasItem?(id: string): boolean;
	/** Runs after each layout, so pages can lay out their own content. */
	didLayout?(): void;
}

/** Where the modal was, so reopening it can return there. */
export interface IManagementModalViewState {
	readonly navigation: string;
	readonly segment: string | undefined;
	readonly facets: { readonly [id: string]: string | undefined };
	readonly sort: string;
	readonly descending: boolean;
	readonly search: string;
	readonly selectedId: string | undefined;
}

/** A draft form opened inside the detail panel. */
export interface IManagementModalForm {
	readonly container: HTMLElement;
	readonly contextKeyService: IContextKeyService;
	/**
	 * Cancelled when the widget closes the form without saving: Escape, the form's Close button, choosing a destination,
	 * another form replacing it or the widget going away. The widget closes the form itself; stop any work it started.
	 */
	readonly token: CancellationToken;
	/** Closes the form; `saved` says whether it committed. Does nothing once the form has closed. */
	done(saved: boolean): void;
}

export interface IManagementModalFormOptions {
	/** Called once the form closes, through `done` or the widget, before focus moves. Not called once the widget is gone. */
	didClose?(saved: boolean): void;
	/** Moves focus after the form closes; return false to let the widget decide. */
	restoreFocus?(saved: boolean, opener: Element | null): boolean;
	/**
	 * Asked before Escape, the form's Close button or choosing a destination cancels the form, so a draft with changes
	 * can confirm first. Resolve false to keep the form open. Calls to {@link ManagementModalWidget.closeForm} ask too.
	 */
	canClose?(): Promise<boolean>;
}

/** Lets cell renderers register focusable controls by row and stable control ID, so focus can follow them across updates. */
export class ManagementModalRowControls {
	private readonly controls = new Map<string, Map<string, HTMLElement>>();
	private readonly identities = new WeakMap<HTMLElement, { readonly rowId: string; readonly controlId: string }>();

	/** Use a distinct, stable control ID for each control in a row; the default is suitable for a single control. */
	register(rowId: string, element: HTMLElement, controlId = ''): IDisposable {
		let row = this.controls.get(rowId);
		if (!row) {
			row = new Map();
			this.controls.set(rowId, row);
		}
		row.set(controlId, element);
		const identity = { rowId, controlId };
		this.identities.set(element, identity);
		return toDisposable(() => {
			if (this.identities.get(element) === identity) {
				this.identities.delete(element);
			}
			if (row.get(controlId) === element) {
				row.delete(controlId);
				if (!row.size && this.controls.get(rowId) === row) {
					this.controls.delete(rowId);
				}
			}
		});
	}

	get(rowId: string | undefined, controlId = ''): HTMLElement | undefined {
		return rowId === undefined ? undefined : this.controls.get(rowId)?.get(controlId);
	}

	getIdentity(element: Element | null): { readonly rowId: string; readonly controlId: string } | undefined {
		return dom.isHTMLElement(element) ? this.identities.get(element) : undefined;
	}
}

/** Which filter changed: the segmented filter, a facet (with its id) or the search. */
export interface IManagementModalFilterChange {
	readonly kind: 'segment' | 'facet' | 'search';
	readonly id?: string;
}

interface IOpenForm {
	readonly cancellation: CancellationTokenSource;
	readonly options: IManagementModalFormOptions | undefined;
	/** What had focus when the form opened, which gets it back when the form closes without saving. */
	readonly opener: Element | null;
}

interface ISortHeader {
	readonly column: string;
	readonly header: HTMLElement;
	readonly button: HTMLButtonElement;
	readonly icon: HTMLElement;
}

interface ILiveWidget {
	readonly domNode: HTMLElement;
	closeTopLayer(): boolean;
}

const liveWidgets = new Set<ILiveWidget>();

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CLOSE_PANEL_COMMAND_ID,
			title: localize2('managementModal.closePanel', "Close Details"),
			precondition: ManagementModalPanelOpenContext,
			// One step above each Close Modal Editor binding, yielding to the same widgets and pickers it yields to.
			keybinding: [{
				primary: KeyCode.Escape,
				weight: KeybindingWeight.WorkbenchContrib + 11,
				when: ContextKeyExpr.and(ManagementModalPanelOpenContext, EditorContextKeys.focus.toNegated(), RawWorkbenchListFocusContextKey.negate(), inQuickInputContext.negate()),
			}, {
				primary: KeyCode.Escape,
				weight: KeybindingWeight.EditorContrib,
				when: ContextKeyExpr.and(ManagementModalPanelOpenContext, EditorContextKeys.focus),
			}, {
				primary: KeyCode.Escape,
				weight: KeybindingWeight.WorkbenchContrib + 2,
				when: ContextKeyExpr.and(ManagementModalPanelOpenContext, RawWorkbenchListFocusContextKey, WorkbenchTreeFindOpen.negate(), WorkbenchTreeStickyScrollFocused.negate()),
			}],
		});
	}

	run(): void {
		const active = dom.getActiveElement();
		const widgets = [...liveWidgets];
		(widgets.find(widget => !!active && widget.domNode.contains(active)) ?? widgets.at(-1))?.closeTopLayer();
	}
});

/** Creates a borderless icon button with a hover, styled like the modal's other icon buttons. */
export function createManagementModalIconButton(container: HTMLElement, hoverService: IHoverService, label: string, icon: ThemeIcon, store: DisposableStore, hoverLifecycleOptions?: IHoverLifecycleOptions): Button {
	const button = store.add(new Button(container, { ...managementModalIconButtonStyles, supportIcons: true, ariaLabel: label }));
	button.element.classList.add('management-modal-icon-button');
	button.label = `$(${icon.id})`;
	store.add(hoverService.setupDelayedHover(button.element, { content: label, style: HoverStyle.Pointer }, hoverLifecycleOptions));
	return button;
}

/** The accessibility help every management modal shares. Consumers add lines about their own content. */
export function getManagementModalAccessibilityHelp(): string[] {
	return [
		localize('managementModal.help.keyboard', "Use Tab and Shift+Tab to move between the navigation, the filters, search, the page actions, the column headers and the table. In the column headers, use Left and Right Arrow to move between columns, and Enter or Space to sort by one; choose it again to reverse the order. Use Down Arrow from search or a column header to enter the table, then Up and Down Arrow to move between rows."),
		localize('managementModal.help.details', "Enter opens the focused row's details beside the table, and Shift+F10 opens its context menu, which offers the same actions as the row's buttons. {0} closes a form first, then the details, then the modal.", '<keybinding:workbench.action.managementModal.closePanel>'),
	];
}

/** Whether an action's element, or the part of it its view item made focusable, is in the tab order. */
function hasTabStop(element: HTMLElement): boolean {
	// eslint-disable-next-line eslint-js/no-restricted-syntax -- Action view items keep their tab stop on the parts they render, and the toolbar exposes no API for it.
	return element.tabIndex >= 0 || element.querySelector('[tabindex="0"]') !== null;
}

/**
 * A management modal's content: navigation, a filter bar, a page header with the title, description and actions, a
 * sortable table or a page the consumer renders, and details beside the table with an optional draft form over them.
 * The modal editor host supplies the task title and Close; consumers supply the data, columns, menus and content.
 */
export class ManagementModalWidget<T> extends Disposable implements IVerticalSashLayoutProvider {
	readonly domNode: HTMLElement;
	readonly table: WorkbenchTable<T>;
	readonly scopedContextKeyService: IContextKeyService;
	readonly scopedInstantiationService: IInstantiationService;
	/** The detail panel's content, which the consumer fills in {@link IManagementModalDetailsOptions.render}. */
	readonly detailsContent: HTMLElement;

	private readonly _onDidChangeNavigation = this._register(new Emitter<string>());
	/** A destination was chosen, including the current one again. Set the title and rows here; the title is announced after. */
	readonly onDidChangeNavigation: Event<string> = this._onDidChangeNavigation.event;
	private readonly _onDidChangeFilter = this._register(new Emitter<IManagementModalFilterChange>());
	/** The segmented filter, a facet or the search changed. */
	readonly onDidChangeFilter: Event<IManagementModalFilterChange> = this._onDidChangeFilter.event;

	private readonly options: IManagementModalOptions<T>;
	private readonly main: HTMLElement;
	private readonly filterBar: HTMLElement;
	private readonly content: HTMLElement;
	private readonly heading: HTMLElement;
	private readonly description: HTMLElement;
	private readonly headerActions: HTMLElement | undefined;
	private readonly headerToolBar: MenuWorkbenchToolBar | undefined;
	/** Neighboring targets share a hover group, so moving between them shows the next hover without waiting again. */
	private readonly filterHovers: IHoverLifecycleOptions = { groupId: generateUuid() };
	private readonly tableHovers: IHoverLifecycleOptions = { groupId: generateUuid() };
	private readonly panelHovers: IHoverLifecycleOptions = { groupId: generateUuid() };
	/** Controls the details cover, kept out of the tab order while they're covered. */
	private readonly coveredControls = new Set<HTMLElement>();
	/** Watches the size of what the details can cover: a control that grows or shrinks moves the ones after it. */
	private readonly coverResizeObserver: dom.DisposableResizeObserver;
	private readonly coverObservations = this._register(new DisposableMap<Element>());
	/** Every header cell, sortable or not, to find the columns the details cover. */
	private readonly headerCells: HTMLElement[] = [];
	/** Hides the cells of columns the details cover, including rows the table renders later, so their controls leave the tab order too. */
	private readonly coverStyle: HTMLStyleElement;
	private readonly coverUpdate = this._register(new MutableDisposable());
	private coverUpdateScheduled = false;
	/** A covered control still had focus at the last update, so it's taken out once focus moves on. */
	private coverPending = false;
	/** Whether the last input was a key rather than a pointer, so only keyboard focus scrolls a row into view. */
	private focusFromKeyboard = false;
	private readonly collectionStatus: HTMLElement;
	private readonly collection: HTMLElement;
	private readonly collectionInner: HTMLElement;
	private readonly collectionScrollable: DomScrollableElement;
	private readonly collectionMessage: HTMLElement;
	private readonly collectionMessageRender = this._register(new DisposableStore());
	private readonly tableMinWidth: number;
	private readonly navigationItems = new Map<string, { readonly item: IManagementModalNavigationItem; readonly element: HTMLButtonElement; readonly count: HTMLElement | undefined }>();
	private readonly pages = new Map<string, HTMLElement>();
	private readonly pageRender = this._register(new MutableDisposable());
	private renderedPage: string | undefined;
	private readonly segments: { readonly id: string; readonly element: HTMLButtonElement; readonly count: HTMLElement }[] = [];
	private readonly facets = new Map<string, { readonly button: Button; readonly allLabel: string; values: readonly string[]; value: string | undefined }>();
	private readonly noticesContainer: HTMLElement | undefined;
	private readonly noticeItems: HTMLElement | undefined;
	private noticesText = '';
	private renderedNotices = '';
	private readonly search: InputBox | undefined;
	private readonly sortHeaders: ISortHeader[] = [];
	private readonly detail: HTMLElement;
	private readonly detailLayer: HTMLElement;
	private readonly detailHeader: HTMLElement;
	private readonly detailIcon: HTMLElement;
	private readonly detailTitle: HTMLElement;
	private readonly closeDetailButton: Button;
	private readonly detailFocusTargets = new Map<string, HTMLElement>();
	private readonly formLayer: HTMLElement;
	private readonly formTitle: HTMLElement;
	private readonly formHost: HTMLElement;
	private form: IOpenForm | undefined;
	private readonly pendingFocus = this._register(new MutableDisposable());
	private readonly sash: Sash;
	private panelWidth: number | undefined;
	private sashStartWidth = 0;
	private narrow = false;
	/** Whether there is more than one destination, so that the navigation shows. */
	private readonly hasNavigation: boolean;
	/** The main column's size at the last layout, so placing the sash doesn't measure it again after writes. */
	private mainSize: { readonly width: number; readonly height: number } | undefined;
	private readonly panelOpenContext: IContextKey<boolean>;

	private navigation: string;
	private segment: string | undefined;
	private sortColumn: string;
	private sortDescending: boolean;
	private allRows: readonly T[] = [];
	private rows: T[] = [];
	private selected: string | undefined;
	/** The item whose details are rendered, so `clear` runs once when they go away or change. */
	private renderedDetails: string | undefined;

	constructor(
		container: HTMLElement,
		options: IManagementModalOptions<T>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IContextViewService contextViewService: IContextViewService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IHoverService private readonly hoverService: IHoverService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this.options = options;
		this.navigation = options.navigation.initial;
		this.sortColumn = options.table.defaultSort.column;
		this.sortDescending = options.table.defaultSort.descending;
		this.domNode = dom.append(container, dom.$('.management-modal'));
		if (options.className) {
			this.domNode.classList.add(...options.className.split(' '));
		}
		this._register(toDisposable(() => this.domNode.remove()));
		this.coverStyle = createStyleSheet(this.domNode);
		liveWidgets.add(this);
		this._register(toDisposable(() => liveWidgets.delete(this)));
		this._register(toDisposable(() => {
			if (this.form) {
				this.discardForm(this.form);
			}
		}));
		// Focused buttons swallow Escape, so take the close-panel keybinding before they see it, as the modal part does for its own.
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			const resolved = keybindingService.softDispatch(keyboardEvent, keyboardEvent.target);
			if (resolved.kind === ResultKind.KbFound && resolved.commandId === CLOSE_PANEL_COMMAND_ID && !resolved.isBubble) {
				const shouldPreventDefault = keybindingService.dispatchEvent(keyboardEvent, keyboardEvent.target);
				keyboardEvent.stopPropagation();
				if (shouldPreventDefault) {
					keyboardEvent.preventDefault();
				}
			}
		}, true));
		const scopedContextKeyService = this.scopedContextKeyService = this._register(contextKeyService.createScoped(this.domNode));
		const scopedInstantiationService = this.scopedInstantiationService = this._register(instantiationService.createChild(new ServiceCollection([IContextKeyService, scopedContextKeyService])));
		this.panelOpenContext = ManagementModalPanelOpenContext.bindTo(scopedContextKeyService);
		options.initializeContext?.(scopedContextKeyService);
		const storedWidth = storageService.getNumber(options.panelWidthStorageKey, StorageScope.PROFILE);
		this.panelWidth = storedWidth && storedWidth >= this.panelMinWidth ? storedWidth : undefined;

		// Navigation: pages and scopes of the collection.
		const navigation = dom.append(this.domNode, dom.$('nav.management-modal-nav', { 'aria-label': options.navigation.ariaLabel }));
		for (const entry of options.navigation.items) {
			if (entry.kind === 'separator') {
				dom.append(navigation, dom.$('.management-modal-nav-separator', { role: 'separator' }));
				continue;
			}
			const element = dom.append(navigation, dom.$<HTMLButtonElement>('button.management-modal-nav-item', { type: 'button' }));
			element.dataset.id = entry.id;
			dom.append(element, renderIcon(entry.icon)).setAttribute('aria-hidden', 'true');
			dom.append(element, dom.$('span.management-modal-nav-label')).textContent = entry.label;
			const count = entry.showsCount ? dom.append(element, dom.$('span.management-modal-nav-count')) : undefined;
			this.navigationItems.set(entry.id, { item: entry, element, count });
			this._register(dom.addDisposableListener(element, dom.EventType.CLICK, () => this.chooseNavigation(entry.id)));
		}
		// One destination is nowhere to navigate to: its space goes to the collection.
		this.hasNavigation = this.navigationItems.size > 1;
		navigation.hidden = !this.hasNavigation;

		// Main column: the filter bar, the page and the details over it.
		this.main = dom.append(this.domNode, dom.$('.management-modal-main'));
		this.filterBar = dom.append(this.main, dom.$('.management-modal-filters', { role: 'group', 'aria-label': options.filterBar.ariaLabel }));
		for (const item of options.filterBar.items) {
			switch (item.kind) {
				case 'segments':
					this.segment = item.initial;
					this.createSegments(item.ariaLabel, item.segments);
					break;
				case 'facet': {
					const button = this._register(new Button(this.filterBar, { ...managementModalIconButtonStyles, supportIcons: true }));
					button.element.classList.add('management-modal-facet');
					button.element.dataset.facet = item.id;
					button.element.hidden = true;
					this.facets.set(item.id, { button, allLabel: item.allLabel, values: [], value: undefined });
					this._register(button.onDidClick(() => this.showFacetMenu(item.id)));
					break;
				}
				case 'notices':
					this.noticesContainer = dom.append(this.filterBar, dom.$('.management-modal-notices.empty'));
					this.noticeItems = dom.append(this.noticesContainer, dom.$('.management-modal-notice-items', { role: 'status', 'aria-live': 'polite' }));
					this._register(this.hoverService.setupDelayedHover(this.noticeItems, () => ({ content: this.noticesText, style: HoverStyle.Pointer }), this.filterHovers));
					break;
				case 'search': {
					const searchContainer = dom.append(this.filterBar, dom.$('.management-modal-search'));
					const search = this.search = this._register(new InputBox(searchContainer, contextViewService, {
						placeholder: item.placeholder,
						ariaLabel: item.ariaLabel,
						inputBoxStyles: defaultInputBoxStyles,
					}));
					this._register(search.onDidChange(() => this._onDidChangeFilter.fire({ kind: 'search' })));
					this._register(dom.addDisposableListener(search.inputElement, dom.EventType.KEY_DOWN, event => {
						if (new StandardKeyboardEvent(event).keyCode === KeyCode.DownArrow) {
							dom.EventHelper.stop(event, true);
							this.table.domFocus();
							this.table.focusFirst();
						}
					}));
					break;
				}
				case 'custom': {
					const disposable = item.render(this.filterBar, scopedInstantiationService);
					if (disposable) {
						this._register(disposable);
					}
					break;
				}
			}
		}

		this.content = dom.append(this.main, dom.$('.management-modal-content'));
		const header = dom.append(this.content, dom.$('.management-modal-header'));
		const titles = dom.append(header, dom.$('.management-modal-titles'));
		this.heading = dom.append(titles, dom.$('h2.management-modal-title'));
		this.description = dom.append(titles, dom.$('p.management-modal-description'));
		const actions = options.actions;
		if (actions) {
			this.headerActions = dom.append(header, dom.$('.management-modal-actions'));
			this.headerToolBar = this._register(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, this.headerActions, actions.menuId, {
				ariaLabel: actions.ariaLabel,
				actionRunner: actions.actionRunner,
				menuOptions: actions.menuOptions,
				actionViewItemProvider: actions.actionViewItemProvider && ((action, itemOptions) => actions.actionViewItemProvider!(action, itemOptions, scopedInstantiationService)),
			}));
		}
		// The count and the collection's state, for screen readers; the filter bar shows notices visually.
		this.collectionStatus = dom.append(this.content, dom.$('.management-modal-collection-status', { role: 'status' }));
		this.collection = dom.append(this.content, dom.$('.management-modal-collection'));
		const viewport = dom.$('.management-modal-collection-viewport');
		this.collectionInner = dom.append(viewport, dom.$('.management-modal-collection-inner'));
		this.collectionScrollable = this._register(new DomScrollableElement(viewport, {
			horizontal: ScrollbarVisibility.Auto,
			vertical: ScrollbarVisibility.Hidden,
			useShadows: false,
			scrollYToX: true,
			horizontalScrollbarSize: 10,
		}));
		this.collection.appendChild(this.collectionScrollable.getDomNode());
		// Focus moving to a cell scrolls a table wider than the modal sideways on its own, so the scrollbar follows it.
		this._register(dom.addDisposableListener(viewport, dom.EventType.SCROLL, () => {
			if (this.collectionScrollable.getScrollPosition().scrollLeft !== viewport.scrollLeft) {
				this.collectionScrollable.setScrollPosition({ scrollLeft: viewport.scrollLeft });
			}
			this.updateCoveredControls();
		}));
		this._register(this.collectionScrollable.onScroll(event => {
			if (event.scrollLeftChanged) {
				this.updateCoveredControls();
			}
		}));
		this.collectionMessage = dom.append(this.content, dom.$('.management-modal-collection-message'));
		this.collectionMessage.hidden = true;
		for (const { item } of this.navigationItems.values()) {
			if (item.kind === 'page') {
				const page = dom.append(this.content, dom.$('.management-modal-page'));
				if (item.className) {
					page.classList.add(...item.className.split(' '));
				}
				page.hidden = true;
				this.pages.set(item.id, page);
			}
		}

		const table = options.table;
		const rowActions = table.rowActions;
		const actionsRenderer = rowActions && new ManagementModalRowActionsRenderer<T>(row => rowActions.getActions(row), row => this.focusRow(row), hoverService, this.tableHovers);
		const columns = [
			...table.columns.map(column => ({
				id: column.id, label: column.label, weight: column.weight, minimumWidth: column.minimumWidth, maximumWidth: column.maximumWidth,
				templateId: column.renderer.templateId, project: (row: T) => row,
			})),
			...(rowActions && actionsRenderer ? [{
				id: 'actions', label: '', weight: 0, minimumWidth: rowActions.width, maximumWidth: rowActions.width,
				templateId: actionsRenderer.templateId, project: (row: T) => row,
			}] : []),
		];
		this.tableMinWidth = columns.reduce((width, column) => width + column.minimumWidth, 0);
		this.table = this._register(scopedInstantiationService.createInstance(WorkbenchTable<T>, 'ManagementModalTable', this.collectionInner, {
			headerRowHeight: HEADER_ROW_HEIGHT, getHeight: () => table.rowHeight ?? DEFAULT_ROW_HEIGHT,
		}, columns, [...table.columns.map(column => column.renderer), ...(actionsRenderer ? [actionsRenderer] : [])], {
			identityProvider: { getId: row => table.getId(row) },
			accessibilityProvider: { getWidgetAriaLabel: () => table.ariaLabel, getAriaLabel: row => table.getAriaLabel(row) },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: row => table.getKeyboardNavigationLabel(row) },
			multipleSelectionSupport: false,
			openOnSingleClick: true,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
		}));
		this.createSortHeaders();

		// Details: over the table instead of narrowing it, with a draft form stacked on top.
		this.detail = dom.append(this.main, dom.$('section.management-modal-detail', { 'aria-label': options.details.ariaLabel }));
		this.detail.hidden = true;
		// Clicking outside the details closes them, and what was clicked takes focus; selecting another row opens its
		// details instead. Details a filter hides stay, so they come back with their row.
		this._register(dom.addDisposableListener(this.main, dom.EventType.MOUSE_DOWN, event => {
			const target = event.target;
			if (this.selected && !this.detail.hidden && !this.form && dom.isHTMLElement(target) && !this.detail.contains(target) && !target.closest('.monaco-list-row, .monaco-sash')) {
				this.closeDetails(false);
			}
		}));
		// A covered control that had focus leaves the tab order once focus moves on, to another control or out of the widget.
		for (const type of [dom.EventType.FOCUS_IN, dom.EventType.FOCUS_OUT]) {
			this._register(dom.addDisposableListener(this.domNode, type, () => {
				if (this.coverPending) {
					this.updateCoveredControls();
				}
			}));
		}
		this.detailLayer = dom.append(this.detail, dom.$('.management-modal-panel-layer.details'));
		this.detailHeader = dom.append(this.detailLayer, dom.$('.management-modal-panel-header'));
		this.detailIcon = dom.append(this.detailHeader, dom.$('span.management-modal-panel-icon'));
		this.detailTitle = dom.append(this.detailHeader, dom.$('h3.management-modal-panel-title'));
		const closeDetailsLabel = localize('managementModal.closeDetails', "Close Details");
		this.closeDetailButton = this._register(new Button(this.detailHeader, { ...managementModalIconButtonStyles, supportIcons: true, ariaLabel: closeDetailsLabel }));
		this.closeDetailButton.element.classList.add('management-modal-icon-button');
		this.closeDetailButton.label = `$(${Codicon.close.id})`;
		this._register(this.hoverService.setupDelayedHover(this.closeDetailButton.element, { content: closeDetailsLabel, style: HoverStyle.Pointer }, this.panelHovers));
		this._register(this.closeDetailButton.onDidClick(() => this.closeDetails()));
		this.detailsContent = dom.append(this.detailLayer, dom.$('.management-modal-detail-content', { role: 'region', 'aria-label': localize('managementModal.detailsContent', "{0} content", options.details.ariaLabel) }));
		const detailScrollUpdate = this._register(new MutableDisposable());
		const updateDetailScrollability = () => {
			detailScrollUpdate.value = disposableTimeout(() => {
				if (this.detailsContent.scrollHeight > this.detailsContent.clientHeight || this.detailsContent.scrollWidth > this.detailsContent.clientWidth) {
					this.detailsContent.tabIndex = 0;
				} else if (dom.getActiveElement() === this.detailsContent) {
					this.detailsContent.tabIndex = -1;
				} else {
					this.detailsContent.removeAttribute('tabindex');
				}
			}, 0);
		};
		this._register(dom.addDisposableListener(this.detailsContent, dom.EventType.BLUR, event => {
			if (event.relatedTarget && this.detailsContent.tabIndex === -1) {
				this.detailsContent.removeAttribute('tabindex');
			}
		}));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.FOCUS_IN, event => {
			if (event.target !== this.detailsContent && this.detailsContent.getAttribute('tabindex') === '-1') {
				this.detailsContent.removeAttribute('tabindex');
			}
		}));
		const detailResizeObserver = this._register(new dom.DisposableResizeObserver('ManagementModalDetails', updateDetailScrollability, dom.getWindow(this.domNode)));
		this._register(detailResizeObserver.observe(this.detailsContent));
		const detailChildren = this._register(new DisposableStore());
		const observeDetailChildren = () => {
			detailChildren.clear();
			for (const child of this.detailsContent.children) {
				detailChildren.add(detailResizeObserver.observe(child));
			}
			updateDetailScrollability();
		};
		this._register(dom.sharedMutationObserver.observe(this.detailsContent, this._store, { childList: true, subtree: true, characterData: true })(observeDetailChildren));
		observeDetailChildren();
		this.formLayer = dom.append(this.detail, dom.$('.management-modal-panel-layer.form'));
		const formHeader = dom.append(this.formLayer, dom.$('.management-modal-panel-header'));
		dom.append(formHeader, renderIcon(options.form.icon ?? Codicon.edit)).classList.add('management-modal-panel-icon');
		this.formTitle = dom.append(formHeader, dom.$('h3.management-modal-panel-title'));
		const cancelForm = this._register(new Button(formHeader, { ...managementModalIconButtonStyles, supportIcons: true, ariaLabel: options.form.cancelLabel }));
		cancelForm.element.classList.add('management-modal-icon-button');
		cancelForm.label = `$(${Codicon.close.id})`;
		this._register(this.hoverService.setupDelayedHover(cancelForm.element, { content: options.form.cancelLabel, style: HoverStyle.Pointer }, this.panelHovers));
		this._register(cancelForm.onDidClick(() => void this.closeForm()));
		this.formHost = dom.append(this.formLayer, dom.$('.management-modal-form-host'));
		this.sash = this._register(new Sash(this.main, this, { orientation: Orientation.VERTICAL }));
		this.sash.state = SashState.Disabled;
		this._register(this.sash.onDidStart(() => { this.sashStartWidth = this.currentPanelWidth(); }));
		this._register(this.sash.onDidChange(event => {
			this.panelWidth = this.clampPanelWidth(this.sashStartWidth + event.startX - event.currentX);
			this.layoutPanel();
		}));
		this._register(this.sash.onDidEnd(() => {
			if (this.panelWidth !== undefined) {
				this.storageService.store(options.panelWidthStorageKey, this.panelWidth, StorageScope.PROFILE, StorageTarget.USER);
			}
		}));
		this._register(this.sash.onDidReset(() => {
			this.panelWidth = undefined;
			this.storageService.remove(options.panelWidthStorageKey, StorageScope.PROFILE);
			this.layoutPanel();
		}));

		this._register(this.table.onDidOpen(event => {
			if (event.element) {
				this.openDetails(table.getId(event.element));
			}
		}));
		// Tab can reach a control in a row the table has scrolled partly out of view, so that row scrolls fully into view.
		// Pointer focus leaves the table where it is, so a row never moves under a click.
		const targetWindow = dom.getWindow(this.domNode);
		this._register(dom.addDisposableListener(targetWindow, dom.EventType.KEY_DOWN, () => { this.focusFromKeyboard = true; }, true));
		this._register(dom.addDisposableListener(targetWindow, dom.EventType.POINTER_DOWN, () => { this.focusFromKeyboard = false; }, true));
		this._register(dom.addDisposableListener(this.table.getHTMLElement(), dom.EventType.FOCUS_IN, event => {
			const target = event.target;
			const row = dom.isHTMLElement(target) ? target.closest<HTMLElement>('.monaco-list-row') : null;
			const index = row && row !== target ? Number(row.dataset.index) : NaN;
			if (this.focusFromKeyboard && Number.isInteger(index)) {
				this.table.reveal(index);
			}
		}));
		this._register(this.table.onContextMenu(event => {
			const row = event.element;
			if (row === undefined || !table.showContextMenu) {
				return;
			}
			const index = this.rows.indexOf(row);
			this.table.setFocus([index]);
			this.table.setSelection([index]);
			table.showContextMenu(row, event.anchor, () => this.table.domFocus());
		}));
		const resizeObserver = this._register(new dom.DisposableResizeObserver('ManagementModal', () => this.layout(), dom.getWindow(this.domNode)));
		this._register(resizeObserver.observe(this.domNode));
		// What the details cover changes as columns and controls change size, such as with a new count or label, since each
		// moves the ones after it, and as menus and their actions render again.
		this.coverResizeObserver = this._register(new dom.DisposableResizeObserver('ManagementModalCover', () => this.updateCoveredControls(), dom.getWindow(this.domNode)));
		for (const header of this.headerCells) {
			this._register(this.coverResizeObserver.observe(header));
		}
		const observeCoverTargets = () => {
			this.observeCoverTargets();
			this.updateCoveredControls();
		};
		this._register(dom.sharedMutationObserver.observe(this.filterBar, this._store, { childList: true })(observeCoverTargets));
		if (this.headerActions) {
			this._register(dom.sharedMutationObserver.observe(this.headerActions, this._store, { childList: true, subtree: true })(observeCoverTargets));
		}
		this.observeCoverTargets();
		this.updateNavigation();
	}

	// --- Navigation

	get navigationId(): string {
		return this.navigation;
	}

	private get navigationItem(): IManagementModalNavigationItem | undefined {
		return this.navigationItems.get(this.navigation)?.item;
	}

	/** Whether the current destination shows the collection rather than a page. */
	get showsCollection(): boolean {
		return this.navigationItem?.kind !== 'page';
	}

	/**
	 * Shows a destination, closing the details and any form, and renders its page. Consumers call this once they're
	 * ready, with {@link navigationId} for the first destination. A new destination's title is announced.
	 */
	selectNavigation(id: string): void {
		if (!this.navigationItems.has(id)) {
			return;
		}
		const changed = this.navigation !== id;
		this.navigation = id;
		this.showNavigation(changed);
	}

	/** Someone chose a destination: a form protecting a draft is asked first. */
	private chooseNavigation(id: string): void {
		if (!this.form?.options?.canClose) {
			this.selectNavigation(id);
			return;
		}
		// A form opened while the previous one closed keeps the current destination.
		void this.closeForm().then(closed => {
			if (closed && !this._store.isDisposed && !this.form) {
				this.selectNavigation(id);
			}
		});
	}

	private showNavigation(announce: boolean): void {
		this.selected = undefined;
		if (this.form) {
			this.discardForm(this.form);
		}
		this.updateNavigation();
		const item = this.navigationItem;
		if (item?.kind === 'page') {
			const container = this.pages.get(item.id);
			if (container && this.renderedPage !== item.id) {
				this.pageRender.clear();
				this.renderedPage = item.id;
				this.pageRender.value = this.options.renderPage?.(item.id, container);
			}
		} else {
			this.renderedPage = undefined;
			this.pageRender.clear();
		}
		this._onDidChangeNavigation.fire(this.navigation);
		this.renderDetails();
		// The collection may have been hidden behind a page, so it takes its size again.
		this.layout();
		if (announce && this.heading.textContent) {
			status(this.heading.textContent);
		}
	}

	private updateNavigation(): void {
		const item = this.navigationItem;
		const page = item?.kind === 'page' ? this.pages.get(item.id) : undefined;
		this.domNode.dataset.navigation = this.navigation;
		this.collection.hidden = !!page;
		this.collectionStatus.hidden = !!page;
		this.filterBar.hidden = !!page;
		this.collectionMessage.hidden = !!page || this.collectionMessage.childElementCount === 0;
		for (const [id, { element }] of this.navigationItems) {
			if (id === this.navigation) {
				element.setAttribute('aria-current', 'page');
			} else {
				element.removeAttribute('aria-current');
			}
		}
		for (const container of this.pages.values()) {
			container.hidden = container !== page;
		}
	}

	/** Updates a navigation item's count and accessible name. */
	updateNavigationItem(id: string, update: { readonly count?: string; readonly ariaLabel?: string }): void {
		const entry = this.navigationItems.get(id);
		if (!entry) {
			return;
		}
		if (entry.count && update.count !== undefined) {
			entry.count.textContent = update.count;
		}
		if (update.ariaLabel !== undefined) {
			entry.element.setAttribute('aria-label', update.ariaLabel);
		}
	}

	getNavigationElement(id: string): HTMLElement | undefined {
		return this.navigationItems.get(id)?.element;
	}

	// --- Header

	/** Sets the page title and description. Choosing another destination announces the title. */
	setTitle(title: string, description: string): void {
		this.heading.textContent = title;
		this.description.textContent = description;
	}

	// --- Filters

	private createSegments(ariaLabel: string, segments: readonly IManagementModalSegment[]): void {
		const container = dom.append(this.filterBar, dom.$('.management-modal-segments', { role: 'radiogroup', 'aria-label': ariaLabel }));
		for (const segment of segments) {
			const element = dom.append(container, dom.$<HTMLButtonElement>('button.management-modal-segment', { type: 'button', role: 'radio' }));
			element.dataset.segment = segment.id;
			element.setAttribute('aria-description', segment.description);
			dom.append(element, dom.$('span.management-modal-segment-label')).textContent = segment.label;
			const count = dom.append(element, dom.$('span.management-modal-segment-count'));
			this.segments.push({ id: segment.id, element, count });
			this._register(this.hoverService.setupDelayedHover(element, { content: segment.description, style: HoverStyle.Pointer }, this.filterHovers));
			this._register(dom.addDisposableListener(element, dom.EventType.CLICK, () => this.setSegment(segment.id)));
			this._register(dom.addDisposableListener(element, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				const step = keyboardEvent.keyCode === KeyCode.RightArrow || keyboardEvent.keyCode === KeyCode.DownArrow ? 1
					: keyboardEvent.keyCode === KeyCode.LeftArrow || keyboardEvent.keyCode === KeyCode.UpArrow ? -1 : 0;
				if (step) {
					dom.EventHelper.stop(event, true);
					// Segments under the details are out of reach until they close.
					const reachable = this.segments.filter(candidate => candidate.element === element || !this.coveredControls.has(candidate.element));
					const next = reachable[(reachable.findIndex(candidate => candidate.element === element) + step + reachable.length) % reachable.length];
					this.setSegment(next.id);
					next.element.focus();
				}
			}));
		}
		this.updateSegments();
	}

	get segmentId(): string | undefined {
		return this.segment;
	}

	setSegment(id: string): void {
		if (!this.segments.some(segment => segment.id === id)) {
			return;
		}
		this.segment = id;
		this.updateSegments();
		this._onDidChangeFilter.fire({ kind: 'segment' });
	}

	/** Shows how many items each segment would list. */
	setSegmentCounts(counts: { readonly [id: string]: number }): void {
		for (const { id, count } of this.segments) {
			count.textContent = String(counts[id] ?? 0);
		}
		this.updateSegments();
	}

	private updateSegments(): void {
		for (const { id, element } of this.segments) {
			element.setAttribute('aria-checked', String(id === this.segment));
		}
		this.updateSegmentTabStop();
	}

	/** The checked segment is the tab stop, or while the details cover it, the first segment they leave in reach. */
	private updateSegmentTabStop(): void {
		const reachable = this.segments.filter(segment => !this.coveredControls.has(segment.element));
		const tabStop = reachable.find(segment => segment.id === this.segment) ?? reachable[0];
		for (const { element } of this.segments) {
			const tabIndex = element === tabStop?.element ? 0 : -1;
			if (element.tabIndex !== tabIndex) {
				element.tabIndex = tabIndex;
			}
		}
	}

	getFacet(id: string): string | undefined {
		return this.facets.get(id)?.value;
	}

	/** Sets a facet's choice, or clears it with `undefined`. */
	setFacet(id: string, value: string | undefined): void {
		const facet = this.facets.get(id);
		if (!facet) {
			return;
		}
		facet.value = value;
		this.renderFacet(facet);
		this._onDidChangeFilter.fire({ kind: 'facet', id });
	}

	/**
	 * Sets the values a facet can filter by. The facet shows only when there are at least two, and forgets a choice that
	 * no longer matches any.
	 */
	setFacetValues(id: string, values: readonly string[]): void {
		const facet = this.facets.get(id);
		if (!facet) {
			return;
		}
		facet.values = [...values].sort((first, second) => first.localeCompare(second));
		if (facet.value !== undefined && !facet.values.includes(facet.value)) {
			facet.value = undefined;
		}
		this.renderFacet(facet);
	}

	private renderFacet(facet: { readonly button: Button; readonly allLabel: string; readonly values: readonly string[]; readonly value: string | undefined }): void {
		const label = facet.value ?? facet.allLabel;
		const hidden = facet.values.length < 2;
		if (facet.button.element.hidden !== hidden) {
			facet.button.element.hidden = hidden;
			// The filters after it move, maybe under the details or out from under them.
			this.updateCoveredControls();
		}
		// Values are data, such as a folder name, so icon syntax in them stays text.
		facet.button.label = `${escapeIcons(label)} $(${Codicon.chevronDown.id})`;
		facet.button.element.classList.toggle('active', facet.value !== undefined);
		facet.button.element.setAttribute('aria-label', localize('managementModal.facetFilter', "Filter: {0}", label));
	}

	private showFacetMenu(id: string): void {
		const facet = this.facets.get(id);
		if (!facet) {
			return;
		}
		const current = facet.value;
		this.contextMenuService.showContextMenu({
			getAnchor: () => facet.button.element,
			getActions: () => [
				toAction({ id: `managementModal.facet.${id}.all`, label: facet.allLabel, checked: current === undefined, run: () => this.setFacet(id, undefined) }),
				new Separator(),
				...facet.values.map(value => toAction({ id: `managementModal.facet.${id}.${value}`, label: value, checked: current === value, run: () => this.setFacet(id, value) })),
			],
		});
	}

	/** Shows each notice in the filter bar, with its details on hover. */
	setNotices(notices: readonly IManagementModalNotice[]): void {
		if (!this.noticesContainer || !this.noticeItems) {
			return;
		}
		this.noticesText = notices.map(notice => notice.details).join('\n\n');
		const rendered = JSON.stringify(notices.map(notice => [notice.severity, notice.text]));
		if (rendered === this.renderedNotices) {
			return;
		}
		this.renderedNotices = rendered;
		dom.clearNode(this.noticeItems);
		for (const notice of notices) {
			const element = dom.append(this.noticeItems, dom.$(`span.management-modal-notice.${notice.severity}`));
			const icon = notice.severity === 'progress' ? ThemeIcon.modify(Codicon.loading, 'spin') : notice.severity === 'error' ? Codicon.error : notice.severity === 'warning' ? Codicon.warning : Codicon.info;
			dom.append(element, renderIcon(icon)).setAttribute('aria-hidden', 'true');
			dom.append(element, dom.$('span.management-modal-notice-text')).textContent = notice.text;
		}
		this.noticesContainer.classList.toggle('empty', !notices.length);
	}

	/** The notices' details, for the Accessible View. */
	get noticesDetails(): string {
		return this.noticesText;
	}

	get searchValue(): string {
		return this.search?.value ?? '';
	}

	set searchValue(value: string) {
		if (this.search) {
			this.search.value = value;
		}
	}

	focusSearch(): void {
		this.search?.focus();
	}

	/** The search box's input, such as a place for focus to fall back to. */
	get searchInputElement(): HTMLElement | undefined {
		return this.search?.inputElement;
	}

	// --- Collection

	/** The rows the table shows, in their sorted order. */
	get visibleRows(): readonly T[] {
		return this.rows;
	}

	/**
	 * Shows the rows that pass the consumer's filters, in the current sort order. Focus stays on the row, or on a
	 * registered control in it, and the open details follow their row.
	 */
	setRows(rows: readonly T[]): void {
		const table = this.options.table;
		this.allRows = rows;
		const activeElement = dom.getActiveElement();
		const inHeader = this.sortHeaders.some(header => header.button === activeElement);
		const hadFocus = !!activeElement && !inHeader && this.table.getHTMLElement().contains(activeElement);
		const control = table.rowControls?.getIdentity(activeElement);
		const focusedId = control?.rowId ?? this.table.getFocusedElements().map(row => table.getId(row))[0];
		this.rows = this.sortRows(rows);
		this.table.splice(0, this.table.length, this.rows);
		this.updateSortHeaders();
		const focus = this.rows.findIndex(row => table.getId(row) === focusedId);
		if (focus >= 0) {
			this.table.setFocus([focus]);
		}
		const selected = this.rows.findIndex(row => table.getId(row) === this.selected);
		this.table.setSelection(selected >= 0 ? [selected] : []);
		if (hadFocus) {
			const replacement = table.rowControls?.get(control?.rowId, control?.controlId);
			if (replacement && replacement.isConnected && !replacement.hasAttribute('disabled')) {
				replacement.focus();
			} else if (this.rows.length) {
				this.table.domFocus();
				if (focus < 0) {
					this.table.focusFirst();
				}
			} else {
				this.focus();
			}
		}
		this.renderDetails();
	}

	private sortRows(rows: readonly T[]): T[] {
		const column = this.options.table.columns.find(candidate => candidate.id === this.sortColumn);
		const sorted = [...rows];
		if (column?.sort) {
			const sort = column.sort;
			sorted.sort((first, second) => sort.compare(first, second, this.sortDescending));
		}
		return sorted;
	}

	/** Says how many items the table shows, for screen readers, as a polite status. */
	setCollectionStatus(text: string): void {
		this.collectionStatus.textContent = text;
	}

	get collectionStatusText(): string {
		return this.collectionStatus.textContent ?? '';
	}

	/** Shows a message in place of the table, such as an empty collection or loading, or hides it with `undefined`. */
	setCollectionMessage(message: IManagementModalCollectionMessage | undefined): void {
		const hadMessage = this.collection.classList.contains('has-message');
		this.collectionMessageRender.clear();
		dom.clearNode(this.collectionMessage);
		this.collection.classList.toggle('has-message', !!message);
		if (!message) {
			this.collectionMessage.hidden = true;
			if (hadMessage) {
				// The table shows again in the space the message had.
				this.layout();
			}
			return;
		}
		this.collectionMessage.hidden = !this.showsCollection;
		this.collectionMessage.dataset.kind = message.kind;
		this.collectionMessage.setAttribute('role', message.kind === 'error' ? 'alert' : 'status');
		if (message.kind === 'loading') {
			dom.append(this.collectionMessage, renderIcon(ThemeIcon.modify(Codicon.loading, 'spin'))).setAttribute('aria-hidden', 'true');
		}
		dom.append(this.collectionMessage, dom.$('h3.management-modal-collection-message-title')).textContent = message.title;
		if (message.description) {
			dom.append(this.collectionMessage, dom.$('p.management-modal-collection-message-description')).textContent = message.description;
		}
		if (message.actions?.length) {
			const buttons = dom.append(this.collectionMessage, dom.$('.management-modal-collection-message-actions'));
			for (const [index, action] of message.actions.entries()) {
				const button = this.collectionMessageRender.add(new Button(buttons, { ...defaultButtonStyles, secondary: index > 0 }));
				button.label = action.label;
				button.enabled = action.enabled;
				this.collectionMessageRender.add(button.onDidClick(() => action.run()));
			}
		}
		this.layout();
	}

	private focusRow(row: T): void {
		const index = this.rows.indexOf(row);
		if (index >= 0) {
			this.table.setFocus([index]);
		}
	}

	/** Focuses, selects and reveals a row the table shows. */
	revealRow(id: string): boolean {
		const index = this.rows.findIndex(row => this.options.table.getId(row) === id);
		if (index < 0) {
			return false;
		}
		this.table.setFocus([index]);
		this.table.setSelection([index]);
		this.table.reveal(index);
		return true;
	}

	// --- Sorting

	get sort(): { readonly column: string; readonly descending: boolean } {
		return { column: this.sortColumn, descending: this.sortDescending };
	}

	/** Sorts by a column in its natural direction first; choosing the same column again reverses it. */
	sortBy(columnId: string): void {
		const column = this.options.table.columns.find(candidate => candidate.id === columnId);
		if (!column?.sort) {
			return;
		}
		this.sortDescending = this.sortColumn === columnId ? !this.sortDescending : !!column.sort.defaultDescending;
		this.sortColumn = columnId;
		this.setRows(this.allRows);
		status(localize('managementModal.sortChanged', "Sorted by {0}, {1}.", column.label, this.sortDirectionLabel(column, this.sortDescending)));
	}

	private sortDirectionLabel(column: IManagementModalColumn<T>, descending: boolean): string {
		return descending ? column.sort!.descendingLabel : column.sort!.ascendingLabel;
	}

	private sortHeaderDescription(column: IManagementModalColumn<T>): string {
		return column.id === this.sortColumn
			? localize('managementModal.sortedBy', "Sorted by {0}, {1}. Select to sort {2}.", column.label, this.sortDirectionLabel(column, this.sortDescending), this.sortDirectionLabel(column, !this.sortDescending))
			: localize('managementModal.sortBy', "Sort by {0}, {1}", column.label, this.sortDirectionLabel(column, !!column.sort!.defaultDescending));
	}

	/** Turns the base table's column headers into buttons that sort by that column. */
	private createSortHeaders(): void {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- The base table renders its header cells and exposes no API for them.
		const headers = this.table.getHTMLElement().querySelectorAll<HTMLElement>('.monaco-table-th');
		this.headerCells.push(...headers);
		// The rows are a list, so the header row gets its own table semantics for the column headers' sort state.
		const headerRow = headers[0]?.closest<HTMLElement>('.split-view-container');
		const headerTable = headers[0]?.closest<HTMLElement>('.monaco-split-view2');
		if (headerRow && headerTable) {
			headerTable.setAttribute('role', 'table');
			headerTable.setAttribute('aria-label', this.options.table.columnHeadersLabel);
			headerRow.setAttribute('role', 'row');
		}
		for (const [index, header] of [...headers].entries()) {
			const column = this.options.table.columns[index];
			if (!column) {
				// The row actions column has no visible title.
				header.setAttribute('role', 'columnheader');
				header.setAttribute('aria-label', localize('managementModal.actionsColumn', "Actions"));
				continue;
			}
			dom.clearNode(header);
			header.setAttribute('role', 'columnheader');
			header.dataset.column = column.id;
			if (!column.sort) {
				dom.append(header, dom.$('span.management-modal-column-label')).textContent = column.label;
				continue;
			}
			const button = dom.append(header, dom.$<HTMLButtonElement>('button.management-modal-sort-header', { type: 'button' }));
			dom.append(button, dom.$('span.management-modal-sort-label')).textContent = column.label;
			const icon = dom.append(button, dom.$('span.management-modal-sort-icon'));
			icon.setAttribute('aria-hidden', 'true');
			const entry: ISortHeader = { column: column.id, header, button, icon };
			this.sortHeaders.push(entry);
			this._register(this.hoverService.setupDelayedHover(button, () => ({ content: this.sortHeaderDescription(column), style: HoverStyle.Pointer }), this.tableHovers));
			this._register(dom.addDisposableListener(button, dom.EventType.CLICK, () => this.sortBy(column.id)));
			this._register(dom.addDisposableListener(button, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				// Headers under the details are out of reach until they close.
				const reachable = this.sortHeaders.filter(candidate => candidate === entry || !this.coveredControls.has(candidate.header));
				const position = reachable.indexOf(entry);
				const target = keyboardEvent.keyCode === KeyCode.RightArrow ? position + 1
					: keyboardEvent.keyCode === KeyCode.LeftArrow ? position - 1
						: keyboardEvent.keyCode === KeyCode.Home ? 0
							: keyboardEvent.keyCode === KeyCode.End ? reachable.length - 1 : undefined;
				if (target !== undefined) {
					dom.EventHelper.stop(event, true);
					reachable[(target + reachable.length) % reachable.length].button.focus();
				} else if (keyboardEvent.keyCode === KeyCode.Enter || keyboardEvent.keyCode === KeyCode.Space) {
					// The table's list keybindings would otherwise take Enter and Space from its header.
					dom.EventHelper.stop(event, true);
					this.sortBy(column.id);
				} else if (keyboardEvent.keyCode === KeyCode.DownArrow) {
					dom.EventHelper.stop(event, true);
					this.table.domFocus();
					if (!this.table.getFocus().length) {
						this.table.focusFirst();
					}
				}
			}));
		}
		this.updateSortHeaders();
	}

	private updateSortHeaders(): void {
		this.updateSortHeaderTabStop();
		for (const { column: columnId, header, button, icon } of this.sortHeaders) {
			const column = this.options.table.columns.find(candidate => candidate.id === columnId)!;
			const active = columnId === this.sortColumn;
			header.classList.toggle('sorted', active);
			if (active) {
				header.setAttribute('aria-sort', this.sortDescending ? 'descending' : 'ascending');
			} else {
				header.removeAttribute('aria-sort');
			}
			button.setAttribute('aria-description', this.sortHeaderDescription(column));
			icon.className = `management-modal-sort-icon ${ThemeIcon.asClassName(active && this.sortDescending ? Codicon.arrowDown : Codicon.arrowUp)}`;
		}
	}

	private updateSortHeaderTabStop(): void {
		const tabStop = this.sortHeaders.find(entry => entry.column === this.sortColumn && !this.coveredControls.has(entry.header))
			?? this.sortHeaders.find(entry => !this.coveredControls.has(entry.header));
		for (const entry of this.sortHeaders) {
			const tabIndex = entry === tabStop ? 0 : -1;
			if (entry.button.tabIndex !== tabIndex) {
				entry.button.tabIndex = tabIndex;
			}
		}
	}

	// --- Details

	get selectedId(): string | undefined {
		return this.selected;
	}

	/** Opens the details of a row; they show while the table lists it. */
	openDetails(id: string): void {
		this.selected = id;
		this.renderDetails();
	}

	/** Closes the details and returns focus to the table, unless a click elsewhere is taking it. */
	closeDetails(focusTable = true): void {
		this.selected = undefined;
		this.renderDetails(false);
		if (focusTable) {
			this.table.domFocus();
		}
	}

	/** Forgets the open details without moving focus, such as when their item went away. */
	clearSelection(): void {
		if (this.selected) {
			this.selected = undefined;
			this.renderDetails();
		}
	}

	/** Re-renders the open details, such as after the selected item's data changed. */
	refreshDetails(): void {
		this.renderDetails();
	}

	/** Puts an element in the details header, before Close Details. */
	addDetailsHeaderElement(element: HTMLElement): void {
		this.detailHeader.insertBefore(element, this.closeDetailButton.element);
	}

	/** Names a focusable control in the details, so a re-render can give focus to its replacement. */
	trackDetailsFocus(key: string, element: HTMLElement): void {
		element.dataset.focusKey = key;
		this.detailFocusTargets.set(key, element);
	}

	untrackDetailsFocus(key: string): void {
		this.detailFocusTargets.delete(key);
	}

	/** The tracked control in the details that has focus. */
	getDetailsFocusKey(): string | undefined {
		const active = dom.getActiveElement();
		return dom.isHTMLElement(active) && this.detailLayer.contains(active) ? active.closest<HTMLElement>('[data-focus-key]')?.dataset.focusKey : undefined;
	}

	/** Gives focus back to the control a re-render replaced, or to Close Details when it's gone. */
	restoreDetailsFocus(key: string | undefined): void {
		if (!key || this.getDetailsFocusKey() === key) {
			return;
		}
		const replacement = this.detailFocusTargets.get(key);
		// A button that is briefly disabled keeps focus, so it is back in place when it's enabled again.
		if (replacement?.isConnected && !replacement.hasAttribute('disabled')) {
			replacement.focus();
		} else if (!dom.isAncestorOfActiveElement(this.detailLayer)) {
			this.closeDetailButton.focus();
		}
	}

	/** @param keepFocus Gives focus to search when the details had it and close, unless the caller moves it itself. */
	private renderDetails(keepFocus = true): void {
		const table = this.options.table;
		const details = this.options.details;
		const row = this.showsCollection ? this.rows.find(candidate => table.getId(candidate) === this.selected) : undefined;
		const hadDetailFocus = dom.isAncestorOfActiveElement(this.detailLayer);
		const focusKey = this.getDetailsFocusKey();
		const wasShown = !this.detail.hidden;
		this.detailFocusTargets.clear();
		this.detailLayer.classList.toggle('visible', row !== undefined);
		this.detail.hidden = row === undefined && !this.form;
		if (row === undefined) {
			const removed = !!this.selected && this.showsCollection && !(this.options.hasItem?.(this.selected) ?? false);
			if (removed) {
				this.selected = undefined;
			}
			if (this.renderedDetails !== undefined) {
				this.renderedDetails = undefined;
				details.clear?.();
			}
			this.updatePanel(false);
			// Clear covered controls before restoring focus to the collection.
			if (wasShown || !this.detail.hidden) {
				this.layoutPanel();
			}
			if (hadDetailFocus && keepFocus) {
				this.focus();
			} else if (removed) {
				// A confirmation dialog returns focus to the removed panel, so give it to the table instead.
				this.pendingFocus.value = disposableTimeout(() => {
					const active = dom.getActiveElement();
					if (!active || active === active.ownerDocument.body) {
						this.table.domFocus();
					}
				}, 50);
			}
			return;
		}
		const rowId = table.getId(row);
		if (this.renderedDetails !== undefined && this.renderedDetails !== rowId) {
			details.clear?.();
		}
		this.renderedDetails = rowId;
		dom.clearNode(this.detailIcon);
		dom.append(this.detailIcon, renderIcon(details.getIcon(row)));
		this.detailTitle.textContent = details.getTitle(row);
		details.render(row);
		this.updatePanel(false);
		// Stacked details take room from the table, so it lays out again. Beside the table they only need placing when
		// they open; updates to rows while they show leave the layout as it is.
		if (this.narrow) {
			this.layout();
		} else if (!wasShown) {
			this.layoutPanel();
		}
		const active = dom.getActiveElement();
		if (hadDetailFocus && (!active || active === active.ownerDocument.body)) {
			if (focusKey) {
				this.restoreDetailsFocus(focusKey);
			} else {
				this.closeDetailButton.focus();
			}
		}
	}

	// --- Draft form

	/**
	 * Opens a draft form over the details, closing any form already open without asking it; call {@link closeForm}
	 * first when that form may protect a draft. Returns undefined once the widget is gone, or when another form opened
	 * as that one closed, which stays open.
	 */
	openForm(title: string, options?: IManagementModalFormOptions): IManagementModalForm | undefined {
		if (this._store.isDisposed || !this.domNode.isConnected) {
			return undefined;
		}
		if (this.form) {
			this.discardForm(this.form);
			// Discarding once keeps replacement bounded, even when each closing form opens another.
			if (this.form || this._store.isDisposed) {
				return undefined;
			}
		}
		this.pendingFocus.clear();
		const form: IOpenForm = { cancellation: new CancellationTokenSource(), options, opener: dom.getActiveElement() };
		this.form = form;
		this.formTitle.textContent = title;
		dom.clearNode(this.formHost);
		this.updatePanel();
		return {
			container: this.formHost,
			contextKeyService: this.scopedContextKeyService,
			token: form.cancellation.token,
			done: (saved: boolean) => {
				// From a cancellation listener, disposing would skip the listeners after it; discardForm disposes it once they've run.
				if (!form.cancellation.token.isCancellationRequested) {
					form.cancellation.dispose();
				}
				this.finishForm(form, saved);
			},
		};
	}

	/** Discards the form: cancels its token, so its consumer can stop, and closes it as `done(false)` does. */
	private discardForm(form: IOpenForm): void {
		// A form already being discarded, such as one replaced from its own cancellation listener, only needs closing.
		if (!form.cancellation.token.isCancellationRequested) {
			form.cancellation.cancel();
			form.cancellation.dispose();
		}
		this.finishForm(form, false);
	}

	/** Closes the form once, whether its consumer reports done or the widget discards it. */
	private finishForm(form: IOpenForm, saved: boolean): void {
		if (this.form !== form) {
			return;
		}
		this.form = undefined;
		if (this._store.isDisposed) {
			return;
		}
		// Focus comes back only when the form had it, or lost it as it closed; choosing a destination, for one,
		// has already moved it.
		const active = dom.getActiveElement();
		const restoreFocus = dom.isAncestorOfActiveElement(this.formLayer) || !active || active === active.ownerDocument.body;
		this.updatePanel();
		form.options?.didClose?.(saved);
		// A form opened as this one closed keeps focus.
		if (!restoreFocus || this.form || this._store.isDisposed) {
			return;
		}
		// The form finishes disposing after it closes, which drops focus; return it to
		// whatever opened the form, or to the table, or on a page to its navigation item.
		const { options, opener } = form;
		this.pendingFocus.value = disposableTimeout(() => {
			if (options?.restoreFocus?.(saved, opener)) {
				return;
			}
			if (dom.isHTMLElement(opener) && opener.isConnected && this.domNode.contains(opener) && !saved) {
				opener.focus();
				if (dom.getActiveElement() === opener) {
					return;
				}
			}
			if (this.showsCollection) {
				this.table.domFocus();
			} else {
				this.focus();
			}
		}, 0);
	}

	get hasForm(): boolean {
		return !!this.form;
	}

	/**
	 * Closes the open form, asking it first when it protects a draft ({@link IManagementModalFormOptions.canClose}).
	 * Resolves whether no form is open any more.
	 */
	async closeForm(): Promise<boolean> {
		const form = this.form;
		if (!form) {
			return true;
		}
		if (form.options?.canClose && !await form.options.canClose()) {
			return false;
		}
		if (this.form === form) {
			this.discardForm(form);
		}
		return !this.form;
	}

	/** Escape closes the form on top first, then the details. */
	closeTopLayer(): boolean {
		if (this.form) {
			void this.closeForm();
			return true;
		}
		if (this.selected) {
			this.closeDetails();
			return true;
		}
		return false;
	}

	private updatePanel(layout = true): void {
		const detailsOpen = !this.detail.hidden && this.detailLayer.classList.contains('visible');
		const formOpen = !!this.form;
		this.detail.hidden = !detailsOpen && !formOpen;
		this.detail.classList.toggle('stacked', detailsOpen && formOpen);
		this.detail.classList.toggle('form-only', !detailsOpen && formOpen);
		this.formLayer.hidden = !formOpen;
		this.detailLayer.setAttribute('aria-hidden', String(formOpen));
		this.detailLayer.toggleAttribute('inert', formOpen);
		this.panelOpenContext.set(!this.detail.hidden);
		if (layout) {
			this.layoutPanel();
		}
	}

	// --- View state and focus

	getViewState(): IManagementModalViewState {
		const facets: { [id: string]: string | undefined } = {};
		for (const [id, facet] of this.facets) {
			facets[id] = facet.value;
		}
		return {
			navigation: this.navigation, segment: this.segment, facets, sort: this.sortColumn, descending: this.sortDescending,
			search: this.searchValue, selectedId: this.selected,
		};
	}

	/**
	 * Returns to a saved place: the destination, filters, sort and search. The details reopen once the consumer calls
	 * {@link openDetails} for {@link IManagementModalViewState.selectedId}, when its item has loaded.
	 */
	restoreViewState(state: IManagementModalViewState): void {
		if (state.segment !== undefined && this.segments.some(segment => segment.id === state.segment)) {
			this.segment = state.segment;
			this.updateSegments();
		}
		for (const [id, facet] of this.facets) {
			facet.value = state.facets[id];
			this.renderFacet(facet);
		}
		if (this.options.table.columns.some(column => column.id === state.sort && column.sort)) {
			this.sortColumn = state.sort;
			this.sortDescending = state.descending;
		}
		this.searchValue = state.search;
		this.selectNavigation(this.navigationItems.has(state.navigation) ? state.navigation : this.navigation);
	}

	/**
	 * Focuses the search on the collection, or the current destination in the navigation on a page. Without navigation
	 * to focus, as with a single destination, the table or the page takes it.
	 */
	focus(): void {
		if (this.showsCollection && this.search) {
			this.search.focus();
		} else if (this.hasNavigation) {
			this.navigationItems.get(this.navigation)?.element.focus();
		} else if (this.showsCollection) {
			this.table.domFocus();
		} else {
			const page = this.pages.get(this.navigation);
			if (page) {
				// A page is not in the tab order, as what it holds is.
				page.tabIndex = -1;
				page.focus();
			}
		}
	}

	/** The title, notices, status and rows, in reading order, for the Accessible View. */
	getCollectionAccessibilityContent(): string[] {
		const table = this.options.table;
		return [this.heading.textContent ?? '', this.noticesText, this.collectionStatusText, ...this.rows.map(row => table.getAriaLabel(row))].filter(Boolean);
	}

	// --- Layout

	private get panelMinWidth(): number {
		return 320;
	}

	getVerticalSashLeft(): number {
		const mainWidth = this.mainSize?.width ?? this.main.clientWidth;
		return mainWidth - this.currentPanelWidth(mainWidth);
	}

	getVerticalSashHeight(): number {
		return this.mainSize?.height ?? this.main.clientHeight;
	}

	private clampPanelWidth(width: number, mainWidth = this.main.clientWidth): number {
		// The table always shows 200 px to the left of the panel, so the panel reads as being over the table.
		const max = Math.max(this.panelMinWidth, mainWidth - 200);
		return Math.round(Math.min(max, Math.max(this.panelMinWidth, width)));
	}

	private currentPanelWidth(mainWidth = this.main.clientWidth): number {
		const width = this.clampPanelWidth(this.panelWidth ?? mainWidth * 0.45, mainWidth);
		// Forms need more room than details.
		return this.form ? this.clampPanelWidth(Math.max(width, 580), mainWidth) : width;
	}

	private layoutPanel(mainWidth = this.mainSize?.width): void {
		const width = this.narrow || this.detail.hidden ? '' : `${this.currentPanelWidth(mainWidth)}px`;
		const resized = this.detail.style.width !== width;
		if (resized) {
			this.detail.style.width = width;
		}
		this.sash.state = this.narrow || this.detail.hidden ? SashState.Disabled : SashState.Enabled;
		this.sash.layout();
		if (resized && !this.detail.hidden) {
			this.options.details.didResize?.();
		}
		this.updateCoveredControls();
	}

	/**
	 * Beside the table, the details cover the end of the filter bar, the page actions and the last columns. The controls
	 * they cover entirely leave the tab order and the accessibility tree, so keyboard focus never lands out of sight; they
	 * come back when the details close. In a group they cover in part, such as the state filter or the page actions, the
	 * controls still in view stay in reach, and arrow keys skip the covered ones. Measuring waits until this task's layout
	 * writes are done.
	 */
	private updateCoveredControls(): void {
		if (this.detail.hidden || this.narrow) {
			this.coverUpdate.clear();
			this.coverUpdateScheduled = false;
			this.coverPending = false;
			for (const element of this.coveredControls) {
				element.toggleAttribute('inert', false);
			}
			this.coveredControls.clear();
			this.setCoveredColumns([]);
			this.updateSegmentTabStop();
			this.updateSortHeaderTabStop();
			return;
		}
		if (!this.coverUpdateScheduled) {
			this.coverUpdateScheduled = true;
			this.coverUpdate.value = disposableTimeout(() => {
				this.coverUpdateScheduled = false;
				this.coverControls();
			}, 0);
		}
	}

	private coverControls(): void {
		if (this.detail.hidden || this.narrow) {
			return;
		}
		this.coverPending = false;
		const edge = this.detail.getBoundingClientRect().left;
		// Whether the details cover all of the element, or undefined when it doesn't show.
		const measure = (element: HTMLElement): boolean | undefined => {
			const bounds = element.getBoundingClientRect();
			return bounds.width > 0 ? bounds.left >= edge - 1 : undefined;
		};
		const covered = new Set<HTMLElement>();
		// A group the details cover entirely leaves as a whole; otherwise each control in it they cover entirely leaves,
		// so the rest stay in reach. Taking focus away would drop it on the page, so whatever has focus keeps it until
		// focus moves on, while the rest of its group leaves.
		const cover = (element: HTMLElement, controls: readonly HTMLElement[] = []) => {
			const shown = controls.map(control => ({ control, covered: measure(control) })).filter(entry => entry.covered !== undefined);
			if (shown.length ? shown.every(entry => entry.covered) : measure(element)) {
				if (!dom.isAncestorOfActiveElement(element)) {
					covered.add(element);
					return;
				}
				this.coverPending = true;
			}
			for (const { control } of shown.filter(entry => entry.covered)) {
				if (dom.isAncestorOfActiveElement(control)) {
					this.coverPending = true;
				} else {
					covered.add(control);
				}
			}
		};
		for (const child of this.filterBar.children) {
			// The notices are a live region, so they stay in the accessibility tree to keep announcing.
			if (dom.isHTMLElement(child) && child !== this.noticesContainer) {
				cover(child, this.segments.filter(segment => segment.element.parentElement === child).map(segment => segment.element));
			}
		}
		if (this.headerActions) {
			// Each action is one control, so a split button stays in reach while any of it shows.
			cover(this.headerActions, this.getHeaderActionItems().map(item => item.element));
		}
		for (const { header } of this.sortHeaders) {
			cover(header);
		}
		for (const element of this.coveredControls) {
			if (!covered.has(element)) {
				element.toggleAttribute('inert', false);
				this.coveredControls.delete(element);
			}
		}
		for (const element of covered) {
			if (!this.coveredControls.has(element)) {
				element.toggleAttribute('inert', true);
				this.coveredControls.add(element);
			}
		}
		const active = dom.getActiveElement();
		const activeColumn = dom.isHTMLElement(active) ? active.closest<HTMLElement>('.monaco-table-td')?.dataset.colIndex : undefined;
		const columns: string[] = [];
		for (const cell of this.headerCells) {
			const column = cell.dataset.colIndex;
			if (column === undefined || !measure(cell)) {
				continue;
			}
			if (column === activeColumn) {
				this.coverPending = true;
			} else {
				columns.push(column);
			}
		}
		this.setCoveredColumns(columns);
		this.updateSegmentTabStop();
		this.updateSortHeaderTabStop();
		this.updateHeaderActionsTabStop();
	}

	/** The page actions, without their separators, in the order they show. */
	private getHeaderActionItems(): { readonly index: number; readonly element: HTMLElement }[] {
		const toolbar = this.headerToolBar;
		const items: { readonly index: number; readonly element: HTMLElement }[] = [];
		for (let index = 0; toolbar && index < toolbar.getItemsLength(); index++) {
			const element = toolbar.getItemElement(index);
			if (element && toolbar.getItemAction(index)?.id !== Separator.ID) {
				items.push({ index, element });
			}
		}
		return items;
	}

	/**
	 * Once the details cover the page action that has the tab stop and focus is elsewhere, the first action in reach gets
	 * it, the way the toolbar gives it out when its actions change; the action bar skips inert actions. Tab then still
	 * reaches the actions in view.
	 */
	private updateHeaderActionsTabStop(): void {
		const toolbar = this.headerToolBar;
		if (!toolbar || !this.headerActions || this.headerActions.inert || dom.isAncestorOfActiveElement(this.headerActions)) {
			return;
		}
		const items = this.getHeaderActionItems();
		const reachable = items.filter(item => !item.element.inert);
		if (!reachable.length || reachable.length === items.length || reachable.some(item => hasTabStop(item.element))) {
			return;
		}
		toolbar.setFocusable(false);
		toolbar.setFocusable(true);
		// That's the first enabled one; when none in reach is enabled, the first in reach gets it, as when they rendered.
		if (!reachable.some(item => hasTabStop(item.element))) {
			const viewItem = toolbar.getItemViewItem(reachable[0].index);
			if (viewItem instanceof BaseActionViewItem) {
				viewItem.setFocusable(true);
			}
		}
	}

	/** Watches the size of the controls the details can cover, and of the page actions as they render again. */
	private observeCoverTargets(): void {
		const targets = new Set<Element>([...this.filterBar.children, ...this.segments.map(segment => segment.element), ...this.getHeaderActionItems().map(item => item.element)]);
		for (const element of [...this.coverObservations.keys()]) {
			if (!targets.has(element)) {
				this.coverObservations.deleteAndDispose(element);
			}
		}
		for (const element of targets) {
			if (!this.coverObservations.has(element)) {
				this.coverObservations.set(element, this.coverResizeObserver.observe(element));
			}
		}
	}

	/** Hides the table cells of the given columns, which sit fully under the details. */
	private setCoveredColumns(columns: readonly string[]): void {
		const rules = columns.length ? `${columns.map(column => `.monaco-table.${this.table.domId} .monaco-table-td[data-col-index="${column}"]`).join(',\n')} { visibility: hidden; }` : '';
		if (this.coverStyle.textContent !== rules) {
			this.coverStyle.textContent = rules;
		}
	}

	layout(): void {
		// Reads come before writes, so a layout costs one reflow unless the narrow arrangement changes.
		const narrow = this.domNode.clientWidth < (this.options.narrowWidth ?? 760);
		if (narrow !== this.narrow) {
			this.narrow = narrow;
			this.domNode.classList.toggle('narrow', narrow);
		}
		const containerWidth = this.collection.clientWidth;
		const containerHeight = this.collection.clientHeight;
		this.mainSize = { width: this.main.clientWidth, height: this.main.clientHeight };
		const width = Math.max(this.tableMinWidth, containerWidth);
		const height = Math.max(100, containerHeight - (width > containerWidth ? 10 : 0));
		dom.size(this.collectionInner, width, height);
		this.table.layout(height, width);
		this.collectionScrollable.scanDomNode();
		this.layoutPanel(this.mainSize.width);
		this.options.didLayout?.();
	}
}
