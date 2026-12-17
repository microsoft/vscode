/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../base/browser/dom.js';
import { BaseActionViewItem, IActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { ITableRenderer } from '../../../../base/browser/ui/table/table.js';
import { IAction, toAction } from '../../../../base/common/actions.js';
import { timeout } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IMenuService, MenuId, MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../platform/actions/common/menuService.js';
import { ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { getManagementModalAccessibilityHelp, IManagementModalFilterChange, IManagementModalOptions, ManagementModalPanelOpenContext, ManagementModalRowControls, ManagementModalWidget } from '../../../browser/managementModal/managementModal.js';
import { workbenchInstantiationService } from '../workbenchTestServices.js';

interface IItem {
	readonly id: string;
	readonly name: string;
	readonly size: number;
	readonly kind: 'a' | 'b';
}

const items: readonly IItem[] = [
	{ id: 'two', name: 'Bravo', size: 2, kind: 'a' },
	{ id: 'one', name: 'Alpha', size: 3, kind: 'b' },
	{ id: 'three', name: 'Charlie', size: 1, kind: 'a' },
];

interface ICellTemplate {
	readonly cell: HTMLElement;
	readonly store: DisposableStore;
}

class TestCellRenderer implements ITableRenderer<IItem, ICellTemplate> {
	readonly templateId: string;
	constructor(private readonly column: 'name' | 'size' | 'kind', private readonly controls?: ManagementModalRowControls) {
		this.templateId = `test-${column}`;
	}
	renderTemplate(container: HTMLElement): ICellTemplate {
		return { cell: dom.append(container, dom.$('.management-modal-cell')), store: new DisposableStore() };
	}
	renderElement(item: IItem, _index: number, template: ICellTemplate): void {
		template.store.clear();
		dom.clearNode(template.cell);
		if (this.column === 'kind' && this.controls) {
			const button = dom.append(template.cell, dom.$<HTMLButtonElement>('button.test-control', { type: 'button' }));
			button.textContent = item.kind;
			template.store.add(this.controls.register(item.id, button));
			const other = dom.append(template.cell, dom.$<HTMLButtonElement>('button.test-control-other', { type: 'button' }));
			other.textContent = `Other ${item.kind}`;
			template.store.add(this.controls.register(item.id, other, 'other'));
			return;
		}
		template.cell.textContent = String(item[this.column]);
	}
	disposeElement(_item: IItem, _index: number, template: ICellTemplate): void {
		template.store.clear();
	}
	disposeTemplate(template: ICellTemplate): void {
		template.store.dispose();
	}
}

function press(element: Element, keyCode: number): void {
	const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
	Object.defineProperty(event, 'keyCode', { get: () => keyCode });
	element.dispatchEvent(event);
}

const enum Key { Enter = 13, Space = 32, End = 35, Home = 36, Left = 37, Up = 38, Right = 39, Down = 40 }

const testActionsMenu = new MenuId('ManagementModalTestActions');

/** A page action with parts of fixed widths, such as a split button's action and dropdown, each taking focus. */
class TestActionViewItem extends BaseActionViewItem {
	private readonly parts: HTMLButtonElement[] = [];

	constructor(action: IAction, options: IActionViewItemOptions, private readonly widths: readonly number[]) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.style.display = 'flex';
		for (const width of this.widths) {
			const part = dom.append(container, dom.$<HTMLButtonElement>('button.test-action-part', { type: 'button' }));
			part.style.cssText = `flex: none; box-sizing: border-box; width: ${width}px; padding: 0; border: none;`;
			part.tabIndex = -1;
			this.parts.push(part);
		}
	}

	override focus(fromRight?: boolean): void {
		const part = fromRight ? this.parts.at(-1) : this.parts[0];
		if (part) {
			part.tabIndex = 0;
			part.focus();
		}
	}

	override blur(): void {
		this.setFocusable(false);
	}

	override setFocusable(focusable: boolean): void {
		for (const [index, part] of this.parts.entries()) {
			part.tabIndex = focusable && index === 0 ? 0 : -1;
		}
	}
}

/** Puts an action in the test menu; {@link testActionsOptions} renders it with the widths given for its label. */
function addTestAction(store: Pick<DisposableStore, 'add'>, label: string, order: number): void {
	store.add(MenuRegistry.appendMenuItem(testActionsMenu, { command: { id: `test.${label}`, title: label }, group: 'navigation', order }));
}

function testActionsOptions(widths: { readonly [label: string]: readonly number[] }): NonNullable<IManagementModalOptions<IItem>['actions']> {
	return { menuId: testActionsMenu, ariaLabel: 'Item actions', actionViewItemProvider: (action, options) => new TestActionViewItem(action, options, widths[action.label] ?? []) };
}

/** Where an element sits against the open details, so a test can check it covers what it means to. */
function placement(element: HTMLElement): 'clear' | 'partly under' | 'under' {
	const edge = element.closest('.management-modal')!.querySelector<HTMLElement>('.management-modal-detail')!.getBoundingClientRect().left;
	const bounds = element.getBoundingClientRect();
	return bounds.right <= edge ? 'clear' : bounds.left >= edge ? 'under' : 'partly under';
}

suite('ManagementModalWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(overrides: Partial<IManagementModalOptions<IItem>> = {}, width = 1000, nameMinimumWidth = 120, kindMinimumWidth = 80, rowHeight?: number) {
		const container = dom.append(dom.getActiveDocument().body, dom.$('div'));
		container.style.width = `${width}px`;
		container.style.height = '500px';
		store.add(toDisposable(() => container.remove()));
		const services = workbenchInstantiationService(undefined, store);
		services.stub(IContextKeyService, store.add(services.createInstance(ContextKeyService)));
		services.stub(IMenuService, store.add(services.createInstance(MenuService)));
		const menus: IContextMenuMenuDelegate[] = [];
		services.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuMenuDelegate): void { menus.push(delegate); }
		}());
		const controls = new ManagementModalRowControls();
		const log: string[] = [];
		const rendered: string[] = [];
		let pages = 0;
		const ran: string[] = [];
		const contextMenus: string[] = [];
		let rows: readonly IItem[] = items;
		const widget: ManagementModalWidget<IItem> = store.add(services.createInstance(ManagementModalWidget<IItem>, container, {
			navigation: {
				ariaLabel: 'Sections',
				initial: 'all',
				items: [
					{ kind: 'page', id: 'history', label: 'History', icon: Codicon.history, className: 'test-history' },
					{ kind: 'separator' },
					{ kind: 'collection', id: 'all', label: 'All items', icon: Codicon.listFlat, showsCount: true },
					{ kind: 'collection', id: 'a', label: 'Kind A', icon: Codicon.symbolClass, showsCount: true },
				],
			},
			filterBar: {
				ariaLabel: 'Item filters',
				items: [
					{ kind: 'segments', ariaLabel: 'Filter by state', initial: 'all', segments: [{ id: 'all', label: 'All', description: 'Every item' }, { id: 'big', label: 'Big', description: 'Big items' }, { id: 'small', label: 'Small', description: 'Small items' }] },
					{ kind: 'facet', id: 'kind', allLabel: 'All kinds' },
					{ kind: 'notices' },
					{ kind: 'search', placeholder: 'Search items', ariaLabel: 'Search items' },
				],
			},
			table: {
				ariaLabel: 'Items',
				rowHeight,
				columnHeadersLabel: 'Item columns',
				defaultSort: { column: 'name', descending: false },
				columns: [
					{ id: 'name', label: 'Name', weight: 0.5, minimumWidth: nameMinimumWidth, renderer: new TestCellRenderer('name'), sort: { compare: (a, b, descending) => (descending ? -1 : 1) * a.name.localeCompare(b.name), ascendingLabel: 'A to Z', descendingLabel: 'Z to A' } },
					{ id: 'size', label: 'Size', weight: 0.3, minimumWidth: 80, renderer: new TestCellRenderer('size'), sort: { compare: (a, b, descending) => (descending ? b.size - a.size : a.size - b.size), ascendingLabel: 'smallest first', descendingLabel: 'largest first', defaultDescending: true } },
					{ id: 'kind', label: 'Kind', weight: 0.2, minimumWidth: kindMinimumWidth, renderer: new TestCellRenderer('kind', controls) },
				],
				getId: item => item.id,
				getAriaLabel: item => `${item.name}, size ${item.size}`,
				getKeyboardNavigationLabel: item => item.name,
				rowControls: controls,
				rowActions: {
					width: 48,
					getActions: item => [
						{ id: 'run', icon: Codicon.play, label: 'Run', ariaLabel: `Run ${item.name}`, enabled: item.id !== 'three', run: () => ran.push(item.id) },
						{ id: 'more', icon: Codicon.ellipsis, label: 'More Actions', ariaLabel: `More actions for ${item.name}`, enabled: true, run: () => ran.push(`more:${item.id}`) },
					],
				},
				showContextMenu: (item, _anchor, onHide) => { contextMenus.push(item.id); onHide(); },
			},
			details: {
				ariaLabel: 'Item details',
				getTitle: item => item.name,
				getIcon: () => Codicon.listFlat,
				render: item => {
					rendered.push(item.id);
					dom.clearNode(widget.detailsContent);
					const button = dom.append(widget.detailsContent, dom.$<HTMLButtonElement>('button.test-detail-action', { type: 'button' }));
					button.textContent = `Open ${item.name}`;
					widget.trackDetailsFocus('open', button);
				},
				clear: () => log.push('clear'),
			},
			form: { cancelLabel: 'Cancel' },
			panelWidthStorageKey: 'test.managementModal.panelWidth',
			renderPage: (_id, page) => {
				pages++;
				dom.append(page, dom.$('p')).textContent = 'History page';
				return toDisposable(() => { log.push('page disposed'); dom.clearNode(page); });
			},
			hasItem: id => rows.some(item => item.id === id),
			...overrides,
		}));
		const filters: IManagementModalFilterChange[] = [];
		const navigations: string[] = [];
		store.add(widget.onDidChangeFilter(change => filters.push(change)));
		store.add(widget.onDidChangeNavigation(id => {
			navigations.push(id);
			widget.setTitle(id === 'history' ? 'History' : 'Items', 'Description');
		}));
		widget.selectNavigation(widget.navigationId);
		const setRows = (next: readonly IItem[]) => {
			rows = next;
			widget.setRows(next);
		};
		setRows(items);
		widget.layout();
		const names = () => widget.visibleRows.map(item => item.name);
		const header = (label: string) => [...container.querySelectorAll<HTMLElement>('.monaco-table-th')].find(element => element.textContent === label)!;
		const sortButton = (label: string) => header(label).querySelector<HTMLButtonElement>('.management-modal-sort-header')!;
		const row = (index: number) => container.querySelectorAll<HTMLElement>('.management-modal-collection .monaco-list-row')[index];
		return { container, widget, controls, log, rendered, pages: () => pages, ran, contextMenus, menus, filters, navigations, setRows, names, header, sortButton, row };
	}

	test('renders the navigation, filters, title and rows in the default sort', () => {
		const { container, names } = create();
		const navigation = container.querySelector('nav.management-modal-nav')!;
		assert.deepStrictEqual({
			navigation: navigation.getAttribute('aria-label'),
			items: [...navigation.querySelectorAll<HTMLElement>('.management-modal-nav-item')].map(item => [item.textContent, item.getAttribute('aria-current')]),
			separators: navigation.querySelectorAll('[role="separator"]').length,
			filters: [container.querySelector('.management-modal-filters')!.getAttribute('role'), container.querySelector('.management-modal-filters')!.getAttribute('aria-label')],
			segments: [...container.querySelectorAll<HTMLElement>('.management-modal-segment')].map(segment => [segment.dataset.segment, segment.getAttribute('aria-checked'), segment.tabIndex]),
			title: container.querySelector('.management-modal-titles h2')!.textContent,
			rows: names(),
		}, {
			navigation: 'Sections',
			items: [['History', null], ['All items', 'page'], ['Kind A', null]],
			separators: 1,
			filters: ['group', 'Item filters'],
			segments: [['all', 'true', 0], ['big', 'false', -1], ['small', 'false', -1]],
			title: 'Items',
			rows: ['Alpha', 'Bravo', 'Charlie'],
		});
	});

	test('a single destination has no navigation to show, and focus goes to the search, or to the table or the page without one', () => {
		const single = (kind: 'collection' | 'page') => ({ navigation: { ariaLabel: 'Sections', initial: 'all', items: [{ kind, id: 'all', label: 'All items', icon: Codicon.listFlat }] } });
		const withoutSearch = { filterBar: { ariaLabel: 'Item filters', items: [] } };
		const focused = (overrides: Partial<IManagementModalOptions<IItem>>) => {
			const { container, widget } = create(overrides);
			widget.focus();
			const active = dom.getActiveElement();
			return {
				navigation: container.querySelector<HTMLElement>('.management-modal-nav')!.hidden,
				focus: active === widget.searchInputElement ? 'search' : active && widget.table.getHTMLElement().contains(active) ? 'table' : active?.classList.contains('management-modal-page') ? 'page' : 'elsewhere',
			};
		};
		assert.deepStrictEqual({
			collection: focused(single('collection')),
			withoutSearch: focused({ ...single('collection'), ...withoutSearch }),
			page: focused({ ...single('page'), ...withoutSearch }),
		}, {
			collection: { navigation: true, focus: 'search' },
			withoutSearch: { navigation: true, focus: 'table' },
			page: { navigation: true, focus: 'page' },
		});
	});

	test('sorts by a column in its natural direction first, then reverses, and marks the sorted header', () => {
		const { names, sortButton, header } = create();
		sortButton('Size').click();
		const first = { rows: names(), sort: header('Size').getAttribute('aria-sort'), name: header('Name').getAttribute('aria-sort') };
		sortButton('Size').click();
		const second = { rows: names(), sort: header('Size').getAttribute('aria-sort') };
		assert.deepStrictEqual({ first, second, kindButton: header('Kind').querySelector('.management-modal-sort-header'), kindRole: header('Kind').getAttribute('role') }, {
			first: { rows: ['Alpha', 'Bravo', 'Charlie'], sort: 'descending', name: null },
			second: { rows: ['Charlie', 'Bravo', 'Alpha'], sort: 'ascending' },
			kindButton: null,
			kindRole: 'columnheader',
		});
	});

	test('column headers move with arrow keys, Home and End, sort with Enter and Space, and enter the table with Down', () => {
		const { container, widget, names, sortButton } = create();
		const name = sortButton('Name');
		name.focus();
		press(name, Key.Right);
		const afterRight = dom.getActiveElement()?.textContent;
		press(dom.getActiveElement()!, Key.End);
		const afterEnd = dom.getActiveElement()?.textContent;
		press(dom.getActiveElement()!, Key.Home);
		const afterHome = dom.getActiveElement()?.textContent;
		press(dom.getActiveElement()!, Key.Enter);
		const afterEnter = names();
		press(sortButton('Name'), Key.Space);
		const afterSpace = names();
		press(sortButton('Name'), Key.Down);
		assert.deepStrictEqual({ afterRight, afterEnd, afterHome, afterEnter, afterSpace, tableFocused: widget.table.getHTMLElement().contains(dom.getActiveElement()), focus: widget.table.getFocus() }, {
			afterRight: 'Size', afterEnd: 'Size', afterHome: 'Name',
			afterEnter: ['Charlie', 'Bravo', 'Alpha'], afterSpace: ['Alpha', 'Bravo', 'Charlie'],
			tableFocused: true, focus: [0],
		});
		assert.ok(container.isConnected);
	});

	test('reports which filter changed; segments move with arrow keys and facets only show when items differ', () => {
		const { container, widget, filters } = create();
		const segments = [...container.querySelectorAll<HTMLElement>('.management-modal-segment')];
		segments[0].focus();
		press(segments[0], Key.Right);
		const facet = container.querySelector<HTMLElement>('.management-modal-facet')!;
		const hiddenWithOne = (widget.setFacetValues('kind', ['a']), facet.hidden);
		widget.setFacetValues('kind', ['b', 'a']);
		widget.setFacet('kind', 'b');
		const label = facet.getAttribute('aria-label');
		widget.setFacetValues('kind', ['a', 'c']);
		widget.searchValue = 'alp';
		assert.deepStrictEqual({ filters, segment: widget.segmentId, focused: dom.getActiveElement()?.textContent, hiddenWithOne, shown: !facet.hidden, label, staleCleared: widget.getFacet('kind') }, {
			filters: [{ kind: 'segment' }, { kind: 'facet', id: 'kind' }, { kind: 'search' }],
			segment: 'big',
			focused: 'Big',
			hiddenWithOne: true,
			shown: true,
			label: 'Filter: b',
			staleCleared: undefined,
		});
	});

	test('segment radios navigate with Up and Down as well as Left and Right', () => {
		const { container, widget } = create();
		const segments = [...container.querySelectorAll<HTMLElement>('.management-modal-segment')];
		segments[0].focus();
		press(segments[0], Key.Up);
		const up = widget.segmentId;
		press(segments[2], Key.Down);
		assert.deepStrictEqual({ up, down: widget.segmentId, focused: dom.getActiveElement() === segments[0] }, { up: 'small', down: 'all', focused: true });
	});

	test('custom filter resources are disposed with the widget', () => {
		let disposed = false;
		const { widget } = create({
			filterBar: { ariaLabel: 'Filters', items: [{ kind: 'custom', render: () => toDisposable(() => { disposed = true; }) }] },
		});
		widget.dispose();
		assert.strictEqual(disposed, true);
	});

	test('Down Arrow from search enters the table at its first row', () => {
		const { container, widget } = create();
		const input = container.querySelector<HTMLInputElement>('.management-modal-search input')!;
		input.focus();
		press(input, Key.Down);
		assert.deepStrictEqual({ inTable: widget.table.getHTMLElement().contains(dom.getActiveElement()), focus: widget.table.getFocus() }, { inTable: true, focus: [0] });
	});

	test('a page replaces the collection and filters, renders once while it shows, and is disposed when another destination shows', () => {
		const { container, widget, pages, log, navigations } = create();
		widget.selectNavigation('history');
		widget.selectNavigation('history');
		const page = container.querySelector<HTMLElement>('.management-modal-page.test-history')!;
		const onPage = { pages: pages(), text: page.textContent, pageHidden: page.hidden, collectionHidden: container.querySelector<HTMLElement>('.management-modal-collection')!.hidden, filtersHidden: container.querySelector<HTMLElement>('.management-modal-filters')!.hidden };
		widget.selectNavigation('a');
		assert.deepStrictEqual({ onPage, pageHidden: page.hidden, log, navigations, focusTarget: (widget.selectNavigation('history'), widget.focus(), dom.getActiveElement()?.textContent) }, {
			onPage: { pages: 1, text: 'History page', pageHidden: false, collectionHidden: true, filtersHidden: true },
			pageHidden: true,
			log: ['page disposed'],
			navigations: ['all', 'history', 'history', 'a', 'history'],
			focusTarget: 'History',
		});
	});

	test('details open beside the table, follow updates to their row, and Escape closes the form, then the details', () => {
		const { container, widget, rendered, setRows } = create();
		widget.openDetails('one');
		const detail = container.querySelector<HTMLElement>('.management-modal-detail')!;
		const open = { hidden: detail.hidden, label: detail.getAttribute('aria-label'), title: detail.querySelector('.management-modal-panel-title')!.textContent, panelOpen: widget.scopedContextKeyService.getContextKeyValue(ManagementModalPanelOpenContext.key) };
		setRows(items.map(item => item.id === 'one' ? { ...item, name: 'Alpha renamed' } : item));
		const renamed = detail.querySelector('.management-modal-panel-title')!.textContent;
		const form = widget.openForm('Edit Alpha')!;
		const stacked = detail.classList.contains('stacked');
		const closedForm = widget.closeTopLayer();
		const cancelled = form.token.isCancellationRequested;
		form.done(false);
		const closedDetails = widget.closeTopLayer();
		assert.deepStrictEqual({ open, renamed, stacked, closedForm, cancelled, closedDetails, hidden: detail.hidden, nothingLeft: widget.closeTopLayer(), rendered }, {
			open: { hidden: false, label: 'Item details', title: 'Alpha', panelOpen: true },
			renamed: 'Alpha renamed',
			stacked: true,
			closedForm: true,
			cancelled: true,
			closedDetails: true,
			hidden: true,
			nothingLeft: false,
			rendered: ['one', 'one'],
		});
	});

	test('details hide while filters hide their row, come back with it, and close for good when it is removed', () => {
		const { container, widget, setRows } = create();
		widget.openDetails('two');
		const detail = container.querySelector<HTMLElement>('.management-modal-detail')!;
		widget.setRows(items.filter(item => item.id !== 'two'));
		const filtered = { hidden: detail.hidden, selected: widget.selectedId };
		widget.setRows(items);
		const back = detail.hidden;
		setRows(items.filter(item => item.id !== 'two'));
		assert.deepStrictEqual({ filtered, back, removed: { hidden: detail.hidden, selected: widget.selectedId } }, {
			filtered: { hidden: true, selected: 'two' },
			back: false,
			removed: { hidden: true, selected: undefined },
		});
	});

	test('clicking outside the details closes them without moving focus, and leaves details a filter hides alone', () => {
		const { container, widget } = create();
		const detail = container.querySelector<HTMLElement>('.management-modal-detail')!;
		const segment = container.querySelector<HTMLElement>('.management-modal-segment')!;
		const search = container.querySelector<HTMLInputElement>('.management-modal-search input')!;
		widget.openDetails('two');
		widget.setRows(items.filter(item => item.id !== 'two'));
		segment.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		widget.setRows(items);
		const hiddenByFilter = { selected: widget.selectedId, back: !detail.hidden };
		search.focus();
		segment.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		assert.deepStrictEqual({ hiddenByFilter, closed: { selected: widget.selectedId, hidden: detail.hidden, focusStayed: dom.getActiveElement() === search } }, {
			hiddenByFilter: { selected: 'two', back: true },
			closed: { selected: undefined, hidden: true, focusStayed: true },
		});
	});

	test('controls the details cover leave the tab order until the details close, and a focused one keeps focus until it moves on', async () => {
		const { container, widget } = create();
		const search = container.querySelector<HTMLElement>('.management-modal-search')!;
		const segments = container.querySelector<HTMLElement>('.management-modal-segments')!;
		// The Kind column sits fully under the details at this width, so the control each row renders in it hides too.
		const kindControl = () => container.querySelector<HTMLElement>('.test-control')!;
		const covered = () => ({ search: search.inert, segments: segments.inert, kindColumn: dom.getWindow(container).getComputedStyle(kindControl()).visibility === 'hidden' });
		widget.openDetails('one');
		await timeout(0);
		const open = covered();
		widget.closeDetails();
		const closed = covered();
		search.querySelector('input')!.focus();
		widget.openDetails('one');
		await timeout(0);
		const focused = covered();
		widget.table.domFocus();
		// The test window never has focus, so the browser sends no focus events; send the one it would.
		widget.table.getHTMLElement().dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		await timeout(0);
		const movedOn = covered();
		widget.closeDetails();
		assert.deepStrictEqual({ open, closed, focused, movedOn }, {
			open: { search: true, segments: false, kindColumn: true },
			closed: { search: false, segments: false, kindColumn: false },
			focused: { search: false, segments: false, kindColumn: true },
			movedOn: { search: true, segments: false, kindColumn: true },
		});
	});

	test('a visible sort header remains tabbable when the sorted header is covered', async () => {
		const { widget, header, sortButton } = create({}, 800);
		sortButton('Size').click();
		widget.openDetails('one');
		await timeout(50);
		const covered = { sortedInert: header('Size').inert, nameTab: sortButton('Name').tabIndex, sizeTab: sortButton('Size').tabIndex };
		widget.closeDetails();
		assert.deepStrictEqual({ covered, restored: [sortButton('Name').tabIndex, sortButton('Size').tabIndex] }, {
			covered: { sortedInert: true, nameTab: 0, sizeTab: -1 },
			restored: [-1, 0],
		});
	});

	test('coverage updates as the collection scrolls and columns resize', async () => {
		const { container, widget, header } = create({}, 1000, 500, 450);
		const viewport = container.querySelector<HTMLElement>('.management-modal-collection-viewport')!;
		const sizeCoverage = () => ({
			header: header('Size').inert,
			cell: dom.getWindow(container).getComputedStyle(container.querySelector<HTMLElement>('.monaco-table-td[data-col-index="1"]')!).visibility,
		});
		widget.openDetails('one');
		await timeout(50);
		const before = sizeCoverage();
		viewport.scrollLeft = viewport.scrollWidth;
		viewport.dispatchEvent(new Event('scroll'));
		await timeout(50);
		const scrolled = sizeCoverage();
		viewport.scrollLeft = 0;
		viewport.dispatchEvent(new Event('scroll'));
		await timeout(50);
		const restored = sizeCoverage();
		const resizedWidget = create({}, 800);
		resizedWidget.widget.openDetails('one');
		await timeout(50);
		const beforeResize = resizedWidget.header('Size').inert;
		resizedWidget.widget.table.resizeColumn(0, 20);
		await timeout(50);
		assert.deepStrictEqual({ before, scrolled, restored, beforeResize, resized: resizedWidget.header('Size').inert }, {
			before: { header: true, cell: 'hidden' },
			scrolled: { header: false, cell: 'visible' },
			restored: { header: true, cell: 'hidden' },
			beforeResize: true,
			resized: false,
		});
	});

	test('in a segmented filter the details cover in part, only the covered segments leave, and arrow keys and the tab stop skip them', async () => {
		const { container, widget } = create();
		const group = container.querySelector<HTMLElement>('.management-modal-segments')!;
		const segments = [...container.querySelectorAll<HTMLElement>('.management-modal-segment')];
		const state = () => ({ group: group.inert, inert: segments.map(segment => segment.inert), tabStops: segments.map(segment => segment.tabIndex) });
		// Wide segments reach under the details: Small entirely, Big in part.
		for (const segment of segments) {
			segment.style.width = '220px';
		}
		widget.openDetails('one');
		await timeout(50);
		const partly = { placements: segments.map(placement), ...state() };
		widget.setSegment('small');
		const checkedCovered = state();
		segments[0].focus();
		press(segments[0], Key.Left);
		const left = { segment: widget.segmentId, focused: dom.getActiveElement() === segments[1] };
		press(segments[1], Key.Right);
		const right = { segment: widget.segmentId, focused: dom.getActiveElement() === segments[0] };
		widget.setSegment('small');
		// Narrower segments come out from under the details, and the checked one takes the tab stop back.
		for (const segment of segments) {
			segment.style.width = '';
		}
		await timeout(50);
		const narrower = state();
		widget.closeDetails();
		assert.deepStrictEqual({ partly, checkedCovered, left, right, narrower }, {
			partly: { placements: ['clear', 'partly under', 'under'], group: false, inert: [false, false, true], tabStops: [0, -1, -1] },
			checkedCovered: { group: false, inert: [false, false, true], tabStops: [0, -1, -1] },
			left: { segment: 'big', focused: true },
			right: { segment: 'all', focused: true },
			narrower: { group: false, inert: [false, false, false], tabStops: [-1, -1, 0] },
		});
	});

	test('a focused control keeps focus while the rest of its covered group leaves, and leaves too once focus leaves the widget', async () => {
		const { container, widget } = create();
		const group = container.querySelector<HTMLElement>('.management-modal-segments')!;
		const segments = [...container.querySelectorAll<HTMLElement>('.management-modal-segment')];
		const outside = dom.append(dom.getActiveDocument().body, dom.$<HTMLButtonElement>('button', { type: 'button' }));
		store.add(toDisposable(() => outside.remove()));
		const state = () => ({ group: group.inert, inert: segments.map(segment => segment.inert) });
		// The whole filter sits under the details.
		group.style.marginLeft = '480px';
		segments[1].focus();
		widget.openDetails('one');
		await timeout(50);
		const focused = { placements: segments.map(placement), ...state() };
		outside.focus();
		// The test window never has focus, so the browser sends no focus events; send the one it would.
		segments[1].dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		await timeout(0);
		const left = state();
		widget.closeDetails();
		assert.deepStrictEqual({ focused, left }, {
			focused: { placements: ['under', 'under', 'under'], group: false, inert: [true, false, true] },
			left: { group: true, inert: [false, false, false] },
		});
	});

	test('page actions the details cover in part keep those in view in reach, a split action as a whole, and arrow keys and the tab stop skip the rest', async () => {
		const widths = { first: [60], split: [80, 30], third: [300] };
		Object.keys(widths).forEach((label, order) => addTestAction(store, label, order));
		const { container, widget } = create({ actions: testActionsOptions(widths) });
		const actions = container.querySelector<HTMLElement>('.management-modal-actions')!;
		const items = [...actions.querySelectorAll<HTMLElement>('.action-item')];
		const parts = [...actions.querySelectorAll<HTMLElement>('.test-action-part')];
		const focusedPart = () => parts.indexOf(dom.getActiveElement() as HTMLElement);
		const key = (keyCode: Key) => {
			press(dom.getActiveElement()!, keyCode);
			return focusedPart();
		};
		const state = () => ({ group: actions.inert, inert: items.map(item => item.inert), tabStops: parts.map(part => part.tabIndex) });
		// The last action has the tab stop when the details cover it, while focus is elsewhere.
		parts[0].focus();
		key(Key.Home);
		key(Key.End);
		widget.focusSearch();
		widget.openDetails('one');
		await timeout(50);
		const partly = { placements: items.map(placement), ...state() };
		parts[0].focus();
		const navigation = [key(Key.Home), key(Key.Right), key(Key.Right), key(Key.Left), key(Key.End)];
		widget.closeDetails();
		assert.deepStrictEqual({ partly, navigation, closed: state() }, {
			partly: { placements: ['clear', 'partly under', 'under'], group: false, inert: [false, false, true], tabStops: [0, -1, -1, -1] },
			navigation: [0, 1, 0, 2, 2],
			closed: { group: false, inert: [false, false, false], tabStops: [-1, -1, 0, -1] },
		});
	});

	test('page actions leave as a whole once the details cover them all, except one with focus until focus moves on, and are measured again as their menu changes', async () => {
		const widths = { wide: [420], first: [60], second: [60] };
		addTestAction(store, 'first', 1);
		addTestAction(store, 'second', 2);
		const { container, widget } = create({ actions: testActionsOptions(widths) });
		const actions = container.querySelector<HTMLElement>('.management-modal-actions')!;
		const outside = dom.append(dom.getActiveDocument().body, dom.$<HTMLButtonElement>('button', { type: 'button' }));
		store.add(toDisposable(() => outside.remove()));
		const state = () => ({ group: actions.inert, inert: [...actions.querySelectorAll<HTMLElement>('.action-item')].map(item => item.inert) });
		const second = actions.querySelectorAll<HTMLElement>('.test-action-part')[1];
		second.focus();
		widget.openDetails('one');
		await timeout(50);
		const focused = { placements: [...actions.querySelectorAll<HTMLElement>('.action-item')].map(placement), ...state() };
		outside.focus();
		// The test window never has focus, so the browser sends no focus events; send the one it would.
		second.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		await timeout(0);
		const movedOn = state();
		// A wide action comes first and reaches out from under the details.
		addTestAction(store, 'wide', 0);
		await timeout(150);
		const items = [...actions.querySelectorAll<HTMLElement>('.action-item')];
		const rebuilt = { placements: items.map(placement), ...state(), tabStops: [...actions.querySelectorAll<HTMLElement>('.test-action-part')].map(part => part.tabIndex) };
		widget.closeDetails();
		assert.deepStrictEqual({ focused, movedOn, rebuilt }, {
			focused: { placements: ['under', 'under'], group: false, inert: [true, false] },
			movedOn: { group: true, inert: [false, false] },
			rebuilt: { placements: ['partly under', 'under', 'under'], group: false, inert: [false, true, true], tabStops: [0, -1, -1] },
		});
	});

	test('text-only overflowing details expose a named scroll region, and remove its tab stop when content shrinks', async () => {
		const { widget } = create();
		widget.openDetails('one');
		dom.clearNode(widget.detailsContent);
		const text = dom.append(widget.detailsContent, dom.$('p'));
		text.textContent = 'Long details '.repeat(2000);
		await timeout(50);
		const overflowing = {
			overflow: widget.detailsContent.scrollHeight > widget.detailsContent.clientHeight,
			tabIndex: widget.detailsContent.tabIndex,
			role: widget.detailsContent.getAttribute('role'),
			label: widget.detailsContent.getAttribute('aria-label'),
		};
		text.textContent = 'Short details';
		await timeout(50);
		assert.deepStrictEqual({ overflowing, shortTabIndex: widget.detailsContent.getAttribute('tabindex') }, {
			overflowing: { overflow: true, tabIndex: 0, role: 'region', label: 'Item details content' },
			shortTabIndex: null,
		});
	});

	test('a control in a row scrolled partly out of view brings the row into view when it gets keyboard focus, not pointer focus', () => {
		const { container, widget, setRows } = create();
		setRows(Array.from({ length: 40 }, (_, index): IItem => ({ id: `item-${index}`, name: `Item ${String(index).padStart(2, '0')}`, size: index, kind: 'a' })));
		widget.table.scrollTop = 12;
		const control = container.querySelector<HTMLElement>('.monaco-list-row[data-index="0"] .test-control')!;
		// The test window never has focus, so the browser sends no focus events; send the ones it would.
		control.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		control.focus();
		control.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		const pointer = widget.table.scrollTop;
		control.blur();
		control.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
		control.focus();
		control.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		assert.deepStrictEqual({ pointer, keyboard: widget.table.scrollTop }, { pointer: 12, keyboard: 0 });
	});

	test('rows changing while details show beside the table leave the layout alone, and stacked details lay it out again', () => {
		let layouts = 0;
		const wide = create({ didLayout: () => layouts++ });
		layouts = 0;
		wide.widget.openDetails('one');
		for (const query of ['a', 'al', 'alp']) {
			wide.widget.searchValue = query;
			wide.setRows(items);
		}
		wide.widget.closeDetails();
		const beside = layouts;
		const narrow = create({ didLayout: () => layouts++ }, 600);
		layouts = 0;
		narrow.widget.openDetails('one');
		assert.deepStrictEqual({ beside, stacked: layouts, rendered: wide.rendered }, { beside: 0, stacked: 1, rendered: ['one', 'one', 'one', 'one'] });
	});

	test('a re-render gives focus back to the same control in the details', () => {
		const { container, widget } = create();
		widget.openDetails('one');
		container.querySelector<HTMLButtonElement>('.test-detail-action')!.focus();
		widget.refreshDetails();
		assert.deepStrictEqual({ focused: dom.getActiveElement()?.textContent, key: widget.getDetailsFocusKey() }, { focused: 'Open Alpha', key: 'open' });
	});

	test('removing a selected row clears covered search before restoring details focus', async () => {
		const { container, widget, setRows } = create();
		widget.openDetails('one');
		await timeout(50);
		const search = container.querySelector<HTMLElement>('.management-modal-search')!;
		const wasCovered = search.inert;
		container.querySelector<HTMLButtonElement>('.test-detail-action')!.focus();
		setRows(items.filter(item => item.id !== 'one'));
		assert.deepStrictEqual({
			wasCovered,
			covered: search.inert,
			focused: dom.getActiveElement() === widget.searchInputElement,
		}, { wasCovered: true, covered: false, focused: true });
	});

	test('a re-render restores lost untracked details focus without stealing deliberate focus', () => {
		let moveFocus = false;
		const { widget } = create({
			details: {
				ariaLabel: 'Item details',
				getTitle: item => item.name,
				getIcon: () => Codicon.listFlat,
				render: () => {
					dom.clearNode(widget.detailsContent);
					if (moveFocus) {
						widget.getNavigationElement('a')!.focus();
					}
					dom.append(widget.detailsContent, dom.$<HTMLButtonElement>('button.test-untracked', { type: 'button' }));
				},
			},
		});
		widget.openDetails('one');
		widget.detailsContent.querySelector<HTMLElement>('.test-untracked')!.focus();
		widget.refreshDetails();
		const closeFocused = dom.getActiveElement()?.getAttribute('aria-label');
		const moved = widget.getNavigationElement('a')!;
		widget.detailsContent.querySelector<HTMLElement>('.test-untracked')!.focus();
		moveFocus = true;
		widget.refreshDetails();
		assert.deepStrictEqual({ closeFocused, moved: dom.getActiveElement() === moved }, { closeFocused: 'Close Details', moved: true });
	});

	test('closing the form returns focus to its opener when cancelled, to the table when saved, and stays put once focus moved on', async () => {
		const { container, widget } = create();
		const opener = container.querySelector<HTMLElement>('.management-modal-nav-item')!;
		const closed: boolean[] = [];
		const openWithFocus = () => {
			opener.focus();
			const form = widget.openForm('New item', { didClose: saved => closed.push(saved) })!;
			dom.append(form.container, dom.$<HTMLInputElement>('input')).focus();
			return form;
		};
		openWithFocus().done(false);
		await timeout(0);
		const afterCancel = dom.getActiveElement() === opener;
		openWithFocus().done(true);
		await timeout(0);
		const afterSave = widget.table.getHTMLElement().contains(dom.getActiveElement());
		// Choosing another destination takes focus and cancels the form, which reports done afterwards.
		const form = openWithFocus();
		const destination = widget.getNavigationElement('a')!;
		destination.focus();
		form.done(false);
		await timeout(0);
		assert.deepStrictEqual({ afterCancel, afterSave, movedOn: dom.getActiveElement() === destination, closed, form: widget.hasForm }, { afterCancel: true, afterSave: true, movedOn: true, closed: [false, true, false], form: false });
	});

	test('a form saved on a page returns focus to the page\'s navigation item', async () => {
		const { widget } = create();
		widget.selectNavigation('history');
		const form = widget.openForm('New item')!;
		dom.append(form.container, dom.$<HTMLInputElement>('input')).focus();
		form.done(true);
		await timeout(0);
		assert.strictEqual(dom.getActiveElement(), widget.getNavigationElement('history'));
	});

	test('a hidden form opener falls back to the table when cancelled', async () => {
		const { container, widget } = create();
		const opener = container.querySelector<HTMLElement>('.management-modal-nav-item')!;
		opener.focus();
		const form = widget.openForm('Edit')!;
		dom.append(form.container, dom.$<HTMLInputElement>('input')).focus();
		opener.style.visibility = 'hidden';
		form.done(false);
		await timeout(0);
		assert.strictEqual(widget.table.getHTMLElement().contains(dom.getActiveElement()), true);
	});

	test('a form protecting a draft is asked before Escape, Close or another destination discards it', async () => {
		const { container, widget } = create();
		let keep = true;
		let asked = 0;
		const form = widget.openForm('Edit Alpha', { canClose: async () => { asked++; return !keep; } })!;
		widget.closeTopLayer();
		container.querySelector<HTMLElement>('.management-modal-panel-layer.form .monaco-button')!.click();
		widget.getNavigationElement('a')!.click();
		await timeout(0);
		const kept = { cancelled: form.token.isCancellationRequested, form: widget.hasForm, navigation: widget.navigationId };
		keep = false;
		widget.getNavigationElement('a')!.click();
		await timeout(0);
		const discarded = { cancelled: form.token.isCancellationRequested, navigation: widget.navigationId };
		form.done(false);
		assert.deepStrictEqual({ asked, kept, discarded }, {
			asked: 4,
			kept: { cancelled: false, form: true, navigation: 'all' },
			discarded: { cancelled: true, navigation: 'a' },
		});
	});

	test('navigation does not discard a replacement form while the previous form asks to close', async () => {
		const { widget } = create();
		let approve!: (value: boolean) => void;
		const first = widget.openForm('First', { canClose: () => new Promise(resolve => { approve = resolve; }) })!;
		widget.getNavigationElement('a')!.click();
		const replacement = widget.openForm('Replacement', { canClose: async () => false })!;
		approve(true);
		await timeout(0);
		assert.deepStrictEqual({ firstCancelled: first.token.isCancellationRequested, replacementCancelled: replacement.token.isCancellationRequested, navigation: widget.navigationId }, {
			firstCancelled: true, replacementCancelled: false, navigation: 'all',
		});
	});

	test('navigation rechecks the form after cancellation before changing destination', async () => {
		const { widget } = create();
		const first = widget.openForm('First', { canClose: async () => true })!;
		const replacements: NonNullable<ReturnType<typeof widget.openForm>>[] = [];
		store.add(first.token.onCancellationRequested(() => {
			queueMicrotask(() => {
				const replacement = widget.openForm('Replacement', { canClose: async () => false });
				if (replacement) {
					replacements.push(replacement);
				}
			});
		}));
		widget.getNavigationElement('a')!.click();
		await timeout(0);
		assert.deepStrictEqual({ replacementOpen: replacements.length === 1, replacementCancelled: replacements[0]?.token.isCancellationRequested, navigation: widget.navigationId }, {
			replacementOpen: true, replacementCancelled: false, navigation: 'all',
		});
	});

	test('Escape, Close and choosing a destination close a form that ignores its token', async () => {
		const { container, widget } = create();
		const opener = container.querySelector<HTMLElement>('.management-modal-nav-item')!;
		const layer = container.querySelector<HTMLElement>('.management-modal-panel-layer.form')!;
		const closed: string[] = [];
		const open = (name: string) => {
			opener.focus();
			const form = widget.openForm(name, { didClose: saved => closed.push(`${name}: ${saved}`) })!;
			dom.append(form.container, dom.$<HTMLInputElement>('input')).focus();
			return form;
		};
		const state = (form: ReturnType<typeof open>) => ({ open: widget.hasForm, layerHidden: layer.hidden, cancelled: form.token.isCancellationRequested });
		const escaped = open('escape');
		widget.closeTopLayer();
		const afterEscape = state(escaped);
		await timeout(0);
		const focusReturned = dom.getActiveElement() === opener;
		// Reporting done once the widget closed the form changes nothing.
		escaped.done(false);
		const dismissed = open('close');
		container.querySelector<HTMLElement>('.management-modal-panel-layer.form .monaco-button')!.click();
		const afterClose = state(dismissed);
		const navigated = open('navigate');
		widget.getNavigationElement('a')!.click();
		assert.deepStrictEqual({ afterEscape, focusReturned, afterClose, afterNavigation: { ...state(navigated), navigation: widget.navigationId }, closed }, {
			afterEscape: { open: false, layerHidden: true, cancelled: true },
			focusReturned: true,
			afterClose: { open: false, layerHidden: true, cancelled: true },
			afterNavigation: { open: false, layerHidden: true, cancelled: true, navigation: 'a' },
			closed: ['escape: false', 'close: false', 'navigate: false'],
		});
	});

	test('a form reporting done from its cancellation closes once, its other listeners still hear it, and a form its close opens keeps focus', async () => {
		const { container, widget } = create();
		const heard: string[] = [];
		const closed: boolean[] = [];
		let next: HTMLInputElement | undefined;
		container.querySelector<HTMLElement>('.management-modal-nav-item')!.focus();
		const form = widget.openForm('Edit', {
			didClose: saved => {
				closed.push(saved);
				next = dom.append(widget.openForm('Next')!.container, dom.$<HTMLInputElement>('input'));
				next.focus();
			},
		})!;
		store.add(form.token.onCancellationRequested(() => form.done(false)));
		store.add(form.token.onCancellationRequested(() => heard.push('listener')));
		dom.append(form.container, dom.$<HTMLInputElement>('input')).focus();
		widget.closeTopLayer();
		await timeout(0);
		assert.deepStrictEqual({ closed, heard, open: widget.hasForm, focusedNext: !!next && dom.getActiveElement() === next }, {
			closed: [false], heard: ['listener'], open: true, focusedNext: true,
		});
	});

	test('replacing a form cancels it once, keeping a form opened as it closes until the widget goes away', () => {
		const { widget } = create();
		const forms: NonNullable<ReturnType<typeof widget.openForm>>[] = [];
		const closed: number[] = [];
		// Each form opens another as it's cancelled, up to a limit that unbounded replacement would reach.
		const open = () => {
			const index = forms.length;
			const form = widget.openForm(`Form ${index}`, { didClose: () => closed.push(index) });
			if (form) {
				forms.push(form);
				store.add(form.token.onCancellationRequested(() => {
					if (forms.length < 5) {
						open();
					}
				}));
			}
		};
		open();
		const replacement = widget.openForm('Replacement');
		const replaced = { replacement: !!replacement, forms: forms.length, closed: [...closed], cancelled: forms.map(form => form.token.isCancellationRequested) };
		widget.dispose();
		assert.deepStrictEqual({ replaced, disposed: { forms: forms.length, closed, cancelled: forms.map(form => form.token.isCancellationRequested), open: widget.hasForm } }, {
			replaced: { replacement: false, forms: 2, closed: [0], cancelled: [true, false] },
			disposed: { forms: 2, closed: [0], cancelled: [true, true], open: false },
		});
	});

	test('choosing another destination cancels the form and clears the details', () => {
		const { widget, log } = create();
		widget.openDetails('one');
		const form = widget.openForm('Edit')!;
		widget.selectNavigation('a');
		form.done(false);
		assert.deepStrictEqual({ cancelled: form.token.isCancellationRequested, selected: widget.selectedId, cleared: log.includes('clear') }, { cancelled: true, selected: undefined, cleared: true });
	});

	test('saves and restores its place: destination, filters, sort, search and the selected item', () => {
		const first = create();
		first.widget.selectNavigation('a');
		first.widget.setSegment('small');
		first.widget.setFacetValues('kind', ['a', 'b']);
		first.widget.setFacet('kind', 'a');
		first.sortButton('Size').click();
		first.widget.searchValue = 'br';
		first.widget.openDetails('two');
		const state = first.widget.getViewState();
		const second = create();
		second.widget.setFacetValues('kind', ['a', 'b']);
		second.widget.restoreViewState(state);
		assert.deepStrictEqual({ state, restored: { ...second.widget.getViewState(), selectedId: state.selectedId } }, {
			state: { navigation: 'a', segment: 'small', facets: { kind: 'a' }, sort: 'size', descending: true, search: 'br', selectedId: 'two' },
			restored: { navigation: 'a', segment: 'small', facets: { kind: 'a' }, sort: 'size', descending: true, search: 'br', selectedId: 'two' },
		});
	});

	test('focus stays on each registered control in a row while the rows update', () => {
		const { widget, controls, setRows } = create();
		controls.get('one')!.focus();
		setRows(items.map(item => ({ ...item })));
		const first = dom.getActiveElement() === controls.get('one');
		const text = dom.getActiveElement()?.textContent;
		controls.get('one', 'other')!.focus();
		setRows(items.map(item => ({ ...item })));
		assert.deepStrictEqual({ first, text, second: dom.getActiveElement() === controls.get('one', 'other'), focus: widget.table.getFocus() }, { first: true, text: 'b', second: true, focus: [0] });
	});

	test('focus falls back to navigation when a row disappears without a search box', () => {
		const { widget, controls, setRows } = create({ filterBar: { ariaLabel: 'Filters', items: [] } });
		controls.get('one')!.focus();
		setRows([]);
		assert.strictEqual(dom.getActiveElement(), widget.getNavigationElement('all'));
	});

	test('cell text inherits the configured row height', () => {
		const { container } = create({}, 1000, 120, 80, 48);
		const cell = container.querySelector<HTMLElement>('.management-modal-cell')!;
		assert.strictEqual(dom.getWindow(container).getComputedStyle(cell).lineHeight, '48px');
	});

	test('row actions run without opening details, focus their row, and stay disabled when they can\'t run', () => {
		const { widget, ran, row } = create();
		const buttons = (index: number) => [...row(index).querySelectorAll<HTMLButtonElement>('.management-modal-row-action')];
		buttons(1)[0].click();
		buttons(2)[0].click();
		buttons(0)[1].click();
		assert.deepStrictEqual({
			ran, selected: widget.selectedId, focus: widget.table.getFocus(),
			labels: buttons(2).map(button => [button.getAttribute('aria-label'), button.disabled, button.tabIndex]),
		}, {
			ran: ['two', 'more:one'], selected: undefined, focus: [0],
			labels: [['Run Charlie', true, -1], ['More actions for Charlie', false, -1]],
		});
	});

	test('a row\'s context menu selects it and returns focus to the table when it closes', () => {
		const { widget, contextMenus, row } = create();
		row(2).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
		assert.deepStrictEqual({ contextMenus, focus: widget.table.getFocus(), selection: widget.table.getSelection(), tableFocused: widget.table.getHTMLElement().contains(dom.getActiveElement()) }, { contextMenus: ['three'], focus: [2], selection: [2], tableFocused: true });
	});

	test('a collection message replaces the table and offers its next step', () => {
		const { container, widget } = create();
		let created = 0;
		widget.setRows([]);
		widget.setCollectionMessage({ kind: 'empty', title: 'No items yet', description: 'Create one.', actions: [toAction({ id: 'create', label: 'Create Item', run: () => { created++; } })] });
		const message = container.querySelector<HTMLElement>('.management-modal-collection-message')!;
		message.querySelector<HTMLElement>('.monaco-button')!.click();
		const shown = { hidden: message.hidden, role: message.getAttribute('role'), text: message.textContent, tableHidden: container.querySelector('.management-modal-collection')!.classList.contains('has-message'), created };
		widget.setCollectionMessage(undefined);
		assert.deepStrictEqual({ shown, hiddenAfter: message.hidden }, {
			shown: { hidden: false, role: 'status', text: 'No items yetCreate one.Create Item', tableHidden: true, created: 1 },
			hiddenAfter: true,
		});
	});

	test('notices show in the filter bar with their details for the hover and the Accessible View', () => {
		const { container, widget } = create();
		widget.setNotices([{ severity: 'warning', text: 'One source is unavailable', details: 'Reconnect it, then try again.' }, { severity: 'progress', text: 'Loading...', details: 'Loading items.' }]);
		assert.deepStrictEqual({
			items: [...container.querySelectorAll<HTMLElement>('.management-modal-notice')].map(item => [item.classList.contains('warning') ? 'warning' : item.classList.contains('progress') ? 'progress' : '', item.textContent]),
			live: container.querySelector('.management-modal-notice-items')!.getAttribute('aria-live'),
			content: widget.getCollectionAccessibilityContent(),
		}, {
			items: [['warning', 'One source is unavailable'], ['progress', 'Loading...']],
			live: 'polite',
			content: ['Items', 'Reconnect it, then try again.\n\nLoading items.', 'Alpha, size 3', 'Bravo, size 2', 'Charlie, size 1'],
		});
	});

	test('stacks the navigation, collection and details at narrow widths', () => {
		const { widget } = create({}, 600);
		assert.strictEqual(widget.domNode.classList.contains('narrow'), true);
	});

	test('the table\'s scrollbar follows when focus scrolls a table wider than the modal sideways', () => {
		const { container } = create({}, 300);
		const viewport = container.querySelector<HTMLElement>('.management-modal-collection-viewport')!;
		const slider = () => container.querySelector<HTMLElement>('.management-modal-collection > .monaco-scrollable-element > .scrollbar.horizontal > .slider')!.style.left;
		const before = slider();
		// As the browser does when focus lands on a cell past the right edge; it sends the scroll event later.
		viewport.scrollLeft = viewport.scrollWidth;
		viewport.dispatchEvent(new Event('scroll'));
		assert.deepStrictEqual({ scrolled: viewport.scrollLeft > 0, before, sliderMoved: slider() !== before }, { scrolled: true, before: '0px', sliderMoved: true });
	});

	test('names its regions for screen readers and shares its accessibility help', () => {
		const { container } = create();
		const headerTable = container.querySelector<HTMLElement>('.monaco-table .monaco-split-view2')!;
		assert.deepStrictEqual({
			headerTable: [headerTable.getAttribute('role'), headerTable.getAttribute('aria-label')],
			actionsHeader: container.querySelectorAll<HTMLElement>('.monaco-table-th')[3].getAttribute('aria-label'),
			sortDescription: container.querySelector<HTMLElement>('.management-modal-sort-header')!.getAttribute('aria-description'),
			help: getManagementModalAccessibilityHelp().map(line => line.includes('<keybinding:workbench.action.managementModal.closePanel>')),
		}, {
			headerTable: ['table', 'Item columns'],
			actionsHeader: 'Actions',
			sortDescription: 'Sorted by Name, A to Z. Select to sort Z to A.',
			help: [false, true],
		});
	});

	test('a facet shows icon syntax in a value as text', () => {
		const { container, widget } = create();
		widget.setFacetValues('kind', ['$(alert) a', 'b']);
		widget.setFacet('kind', '$(alert) a');
		const facet = container.querySelector<HTMLElement>('.management-modal-facet')!;
		assert.deepStrictEqual({ literal: facet.textContent?.includes('$(alert)'), icons: [...facet.querySelectorAll('.codicon')].map(icon => icon.className.includes('codicon-alert') ? 'alert' : 'chevron') }, { literal: true, icons: ['chevron'] });
	});

	test('sorts and shows a large collection without rendering every row', () => {
		const { container, widget, setRows } = create();
		const many = Array.from({ length: 5000 }, (_, index): IItem => ({ id: `item-${index}`, name: `Item ${String(index).padStart(4, '0')}`, size: (index * 7919) % 5000, kind: index % 2 ? 'a' : 'b' }));
		setRows(many);
		widget.sortBy('size');
		assert.deepStrictEqual({ length: widget.table.length, first: widget.visibleRows[0].size, last: widget.visibleRows.at(-1)!.size, renderedFew: container.querySelectorAll('.management-modal-collection .monaco-list-row').length < 100 }, { length: 5000, first: 4999, last: 0, renderedFew: true });
	});

	test('removes its DOM when disposed', () => {
		const { container, widget } = create();
		widget.dispose();
		assert.strictEqual(container.querySelector('.management-modal'), null);
	});
});
