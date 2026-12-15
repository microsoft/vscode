/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, isHTMLElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import {
	groupApplications, groupToggleSelects, IApplicationGroup, IApplicationRow, isGroupExpanded, selectAllKeys,
} from '../common/actionPlatformNewTaskForm.js';
import { selectionState } from '../common/actionPlatformTaskList.js';

export interface IApplicationSelection {
	apps: Set<string>;
	search: string;
	showSelected: boolean;
	expanded: Set<string>;
	fromIssueKey: string | undefined;
	touched: boolean;
}

export interface IApplicationSelectorHooks {
	didChangeSelection(): void;
	didToggleGroup(): void;
	chooseCandidate(key: string): void;
}

interface IGroupRef {
	readonly toggle: HTMLElement;
	readonly body: () => HTMLElement | undefined;
	readonly box: HTMLInputElement;
	readonly counter: HTMLElement;
	readonly visibleKeys: readonly string[];
	readonly allKeys: readonly string[];
}

function icon(parent: HTMLElement, codicon: ThemeIcon): HTMLElement {
	return append(parent, $(`span${ThemeIcon.asCSSSelector(codicon)}`));
}

/**
 * The Applications section of the New Task page: header, search, Show Selected and a tree of groups whose apps render only while the group is open.
 */
export class NewTaskApplicationSelector extends Disposable {

	readonly element: HTMLElement;

	private readonly countBadge: HTMLElement;
	private readonly selectAllButton: HTMLButtonElement;
	private readonly searchInput: HTMLInputElement;
	private readonly clearSearchButton: HTMLButtonElement;
	private readonly showToggle: HTMLButtonElement;
	private readonly noticeLine: HTMLElement;
	private readonly candidatesLine: HTMLElement;
	private readonly errorLine: HTMLElement;
	private readonly tree: HTMLElement;
	private readonly treeStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly candidateStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly groupRefs = new Map<string, IGroupRef>();
	private readonly appInputs = new Map<string, HTMLInputElement>();
	private readonly overrides = new Map<string, boolean>();
	private rows: readonly IApplicationRow[] = [];
	private loading = false;

	constructor(
		parent: HTMLElement,
		private readonly selection: IApplicationSelection,
		private readonly hooks: IApplicationSelectorHooks,
		private readonly hoverService: IHoverService,
	) {
		super();

		this.element = append(parent, $('.ap-nt-section'));

		const head = append(this.element, $('.ap-nt-section-head'));
		const title = append(head, $('span.ap-nt-label'));

		const heading = localize('actionPlatform.newTask.applications', "Applications");

		title.textContent = heading;
		this.countBadge = append(head, $('span.ap-nt-badge'));
		this.countBadge.setAttribute('aria-live', 'polite');
		append(head, $('span.ap-nt-spacer'));
		this.selectAllButton = this.link(head, () => this.selectAll());

		const clear = this.link(head, () => {
			this.selection.apps.clear();
			this.selection.touched = true;
			this.afterSelectionChange();
		});

		clear.textContent = localize('actionPlatform.newTask.clear', "Clear");

		const filters = append(this.element, $('.ap-nt-filters'));
		const search = append(filters, $('.ap-nt-search'));

		icon(search, Codicon.search);
		this.searchInput = append(search, $<HTMLInputElement>('input.ap-nt-search-input'));
		this.searchInput.placeholder = localize('actionPlatform.newTask.searchApps', "Search applications...");
		this.searchInput.setAttribute('aria-label', this.searchInput.placeholder);
		this.searchInput.value = selection.search;
		this.clearSearchButton = append(search, $<HTMLButtonElement>('button.ap-nt-icon-button.ap-nt-search-clear'));
		this.clearSearchButton.type = 'button';
		this.clearSearchButton.setAttribute('aria-label', localize('actionPlatform.newTask.clearSearch', "Clear Search"));
		icon(this.clearSearchButton, Codicon.close);
		this.clearSearchButton.hidden = !selection.search;
		this._register(addDisposableListener(this.searchInput, EventType.INPUT, () => this.setSearch(this.searchInput.value)));
		this._register(addDisposableListener(this.clearSearchButton, EventType.CLICK, () => {
			this.searchInput.value = '';
			this.setSearch('');
			this.searchInput.focus();
		}));

		this.showToggle = append(filters, $<HTMLButtonElement>('button.ap-nt-toggle'));
		this.showToggle.type = 'button';
		icon(this.showToggle, Codicon.check);
		append(this.showToggle, $('span')).textContent = localize('actionPlatform.newTask.showSelected', "Show Selected");
		this._register(addDisposableListener(this.showToggle, EventType.CLICK, () => {
			this.selection.showSelected = !this.selection.showSelected;
			this.renderTree();
		}));

		this.noticeLine = append(this.element, $('.ap-nt-notice'));
		this.noticeLine.hidden = true;
		this.candidatesLine = append(this.element, $('.ap-nt-notice'));
		this.candidatesLine.hidden = true;
		this.errorLine = append(this.element, $('.ap-nt-field-error'));
		this.errorLine.setAttribute('role', 'alert');
		this.tree = append(this.element, $('.ap-nt-apps'));
		this.tree.setAttribute('role', 'group');
		this.tree.setAttribute('aria-label', heading);
		this._register(addDisposableListener(this.tree, EventType.KEY_DOWN, e => this.onTreeKeyDown(e)));
		this.updateHeader();
	}

	private link(container: HTMLElement, run: () => void): HTMLButtonElement {
		const button = append(container, $<HTMLButtonElement>('button.ap-nt-link'));

		button.type = 'button';
		this._register(addDisposableListener(button, EventType.CLICK, run));

		return button;
	}

	setRows(rows: readonly IApplicationRow[]): void {
		this.rows = rows;
		this.renderTree();
		this.updateHeader();
	}

	setLoading(loading: boolean): void {
		if (this.loading !== loading) {
			this.loading = loading;
			this.renderTree();
		}
	}

	setNotice(text: string | undefined): void {
		this.noticeLine.hidden = !text;
		this.noticeLine.textContent = text ?? '';
	}

	setError(text: string | undefined): void {
		this.errorLine.textContent = text ?? '';
	}

	setCandidates(keys: readonly string[]): void {
		this.candidateStore.clear();
		clearNode(this.candidatesLine);
		this.candidatesLine.hidden = !keys.length;

		if (!keys.length) {
			return;
		}

		const store = new DisposableStore();

		this.candidateStore.value = store;
		append(this.candidatesLine, $('span')).textContent = localize('actionPlatform.newTask.chooseApp', "Several applications use this repository. Choose one.");

		const list = append(this.candidatesLine, $('.ap-nt-candidates'));

		for (const key of keys) {
			const row = this.rows.find(candidate => candidate.key === key);
			const button = append(list, $<HTMLButtonElement>('button.ap-nt-chip'));

			button.type = 'button';
			button.textContent = row ? `${row.projectName} / ${row.appName}` : key;
			store.add(addDisposableListener(button, EventType.CLICK, () => this.hooks.chooseCandidate(key)));
		}
	}

	focusSearch(): void {
		this.searchInput.focus();
	}

	/**
	 * Refreshes the counters, the checkboxes and the header after the selection changed from outside.
	 */
	refresh(): void {
		if (this.selection.showSelected) {
			this.renderTree();
		} else {
			this.refreshState();
		}

		this.updateHeader();
	}

	private setSearch(value: string): void {
		this.selection.search = value;
		this.overrides.clear();
		this.clearSearchButton.hidden = !value;
		this.updateHeader();
		this.renderTree();
	}

	private selectAll(): void {
		for (const key of selectAllKeys(this.rows, this.selection.search)) {
			this.selection.apps.add(key);
		}

		this.selection.touched = true;
		this.afterSelectionChange();
	}

	private afterSelectionChange(): void {
		this.hooks.didChangeSelection();
		this.refresh();
	}

	private selectedCount(): number {
		return this.rows.filter(row => this.selection.apps.has(row.key)).length;
	}

	private updateHeader(): void {
		const searching = !!this.selection.search.trim();

		this.countBadge.textContent = localize('actionPlatform.newTask.selectedCount', "{0} selected", this.selectedCount());
		this.selectAllButton.textContent = searching
			? localize('actionPlatform.newTask.selectAllMatches', "Select All Matches")
			: localize('actionPlatform.newTask.selectAll', "Select All");
		this.showToggle.setAttribute('aria-pressed', String(this.selection.showSelected));
		this.showToggle.classList.toggle('active', this.selection.showSelected);
	}

	private renderTree(): void {
		const store = new DisposableStore();
		const scrollTop = this.tree.scrollTop;

		this.treeStore.value = store;
		this.groupRefs.clear();
		this.appInputs.clear();
		clearNode(this.tree);

		if (this.loading) {
			append(this.tree, $('.ap-nt-empty')).textContent = localize('actionPlatform.newTask.loadingApps', "Loading applications...");

			return;
		}

		if (!this.rows.length) {
			append(this.tree, $('.ap-nt-empty')).textContent = localize('actionPlatform.newTask.noApps', "No cloned applications. Clone an app from the Workspaces page first.");

			return;
		}

		const groups = groupApplications(this.rows, { search: this.selection.search, showSelected: this.selection.showSelected, selected: this.selection.apps });

		if (!groups.length) {
			append(this.tree, $('.ap-nt-empty')).textContent = this.selection.search.trim()
				? localize('actionPlatform.newTask.noMatch', "No applications match \"{0}\".", this.selection.search.trim())
				: localize('actionPlatform.newTask.noneSelected', "No applications selected.");

			return;
		}

		for (const group of groups) {
			this.renderGroup(group, store);
		}

		this.tree.scrollTop = scrollTop;
	}

	private renderGroup(group: IApplicationGroup<IApplicationRow>, store: DisposableStore): void {
		const visibleKeys = group.apps.map(app => app.key);
		const allKeys = this.rows.filter(row => row.projectName === group.project).map(row => row.key);
		const section = append(this.tree, $('.ap-nt-group'));
		const head = append(section, $('.ap-nt-group-head'));
		const toggle = append(head, $<HTMLButtonElement>('button.ap-nt-group-toggle'));
		const chevron = icon(toggle, Codicon.chevronRight);
		const folder = icon(toggle, Codicon.folder);
		const bodyStore = store.add(new MutableDisposable<DisposableStore>());
		const label = append(head, $('label.ap-nt-check.ap-nt-group-check'));
		const box = append(label, $<HTMLInputElement>('input'));
		let body: HTMLElement | undefined;

		toggle.type = 'button';
		toggle.dataset.nav = 'group';
		toggle.dataset.project = group.project;
		append(toggle, $('span.ap-nt-group-name')).textContent = group.project;

		const counter = append(toggle, $('span.ap-nt-count'));

		box.type = 'checkbox';
		box.dataset.nav = 'group-check';
		box.setAttribute('aria-label', localize('actionPlatform.newTask.selectGroup', "Select all applications of {0}", group.project));
		this.groupRefs.set(group.project, { toggle, body: () => body, box, counter, visibleKeys, allKeys });
		this.updateGroup(group.project);

		const setExpanded = (expanded: boolean) => {
			toggle.setAttribute('aria-expanded', String(expanded));
			toggle.setAttribute('aria-label', expanded
				? localize('actionPlatform.newTask.collapse', "Collapse {0}", group.project)
				: localize('actionPlatform.newTask.expand', "Expand {0}", group.project));
			chevron.className = ThemeIcon.asClassName(expanded ? Codicon.chevronDown : Codicon.chevronRight);
			folder.className = ThemeIcon.asClassName(expanded ? Codicon.folderOpened : Codicon.folder);
			section.classList.toggle('expanded', expanded);

			if (expanded && !body) {
				const itemsStore = new DisposableStore();

				bodyStore.value = itemsStore;
				body = this.renderApps(section, group, itemsStore);
			} else if (!expanded && body) {
				body.remove();
				body = undefined;
				bodyStore.clear();
			}
		};
		const isExpanded = () => this.overrides.get(group.project) ?? isGroupExpanded(group.project, this.selection.expanded, this.selection.search);

		setExpanded(isExpanded());
		store.add(addDisposableListener(toggle, EventType.CLICK, () => {
			const expanded = !isExpanded();

			if (this.selection.search.trim()) {
				this.overrides.set(group.project, expanded);
			} else {
				this.setStoredExpansion(group.project, expanded);
			}

			setExpanded(expanded);
		}));
		store.add(addDisposableListener(box, EventType.CHANGE, () => {
			const select = groupToggleSelects(visibleKeys, this.selection.apps);

			for (const key of visibleKeys) {
				if (select) {
					this.selection.apps.add(key);
				} else {
					this.selection.apps.delete(key);
				}
			}

			this.selection.touched = true;
			this.afterSelectionChange();
		}));
	}

	private setStoredExpansion(project: string, expanded: boolean): void {
		if (expanded) {
			this.selection.expanded.add(project);
		} else {
			this.selection.expanded.delete(project);
		}

		this.hooks.didToggleGroup();
	}

	private renderApps(section: HTMLElement, group: IApplicationGroup<IApplicationRow>, store: DisposableStore): HTMLElement {
		const grid = append(section, $('.ap-nt-grid'));

		for (const row of group.apps) {
			const item = append(grid, $('label.ap-nt-check.ap-nt-app'));
			const check = append(item, $<HTMLInputElement>('input'));
			const tooltip = row.repository ? `${group.project} / ${row.appName}\n${row.repository}` : `${group.project} / ${row.appName}`;

			check.type = 'checkbox';
			check.checked = this.selection.apps.has(row.key);
			check.dataset.nav = 'app';
			append(item, $('span.ap-nt-app-name')).textContent = row.appName;
			this.appInputs.set(row.key, check);

			if (row.key === this.selection.fromIssueKey) {
				append(item, $('span.ap-nt-badge.ap-nt-from-issue')).textContent = localize('actionPlatform.newTask.fromIssue', "From issue");
			}

			item.classList.toggle('selected', check.checked);
			store.add(this.hoverService.setupDelayedHover(item, { content: tooltip }));
			store.add(addDisposableListener(check, EventType.CHANGE, () => {
				if (check.checked) {
					this.selection.apps.add(row.key);
				} else {
					this.selection.apps.delete(row.key);
				}

				this.selection.touched = true;
				this.afterSelectionChange();
			}));
		}

		return grid;
	}

	private updateGroup(project: string): void {
		const ref = this.groupRefs.get(project);

		if (!ref) {
			return;
		}

		const state = selectionState(ref.visibleKeys, this.selection.apps);

		ref.box.checked = state === 'all';
		ref.box.indeterminate = state === 'some';
		ref.box.setAttribute('aria-checked', state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false');
		ref.counter.textContent = `${ref.allKeys.filter(key => this.selection.apps.has(key)).length}/${ref.allKeys.length}`;
	}

	private refreshState(): void {
		for (const project of this.groupRefs.keys()) {
			this.updateGroup(project);
		}

		for (const [key, input] of this.appInputs) {
			input.checked = this.selection.apps.has(key);
			input.closest('.ap-nt-app')?.classList.toggle('selected', input.checked);
		}
	}

	private navItems(): HTMLElement[] {
		const items: HTMLElement[] = [];

		for (const ref of this.groupRefs.values()) {
			items.push(ref.toggle);

			for (const item of ref.body()?.children ?? []) {
				if (isHTMLElement(item.firstElementChild)) {
					items.push(item.firstElementChild);
				}
			}
		}

		return items;
	}

	private onTreeKeyDown(e: KeyboardEvent): void {
		const target = e.target as HTMLElement;

		if (!target.dataset.nav) {
			return;
		}

		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			const items = this.navItems();
			const owner = [...this.groupRefs.values()].find(ref => ref.box === target);
			const current = owner ? owner.toggle : target;
			const next = items[items.indexOf(current) + (e.key === 'ArrowDown' ? 1 : -1)];

			if (next) {
				e.preventDefault();
				next.focus();
			}
		} else if (target.dataset.nav === 'group' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
			const expanded = target.getAttribute('aria-expanded') === 'true';

			if (expanded === (e.key === 'ArrowLeft')) {
				e.preventDefault();
				target.click();
			}
		}
	}
}
