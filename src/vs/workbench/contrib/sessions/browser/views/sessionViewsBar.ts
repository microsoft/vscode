/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Action, Separator } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { autorun, IObservable } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { isEmptySessionQuery, ISessionQuery, parseSessionQuery, SESSION_QUERY_FIELDS } from '../../common/sessionQuery.js';
import { ISessionTagsService } from '../sessionTagsService.js';
import { ALL_SESSIONS_VIEW_ID, ISessionView, ISessionViewsService } from '../sessionViewsService.js';

const $ = DOM.$;

/** What the views bar needs from the list it filters. */
export interface ISessionViewsBarHost {
	/** How many sessions the list would show with `query`, before presentation caps. */
	countSessions(query: ISessionQuery): number;
	/** Fires when the counts may have changed. */
	readonly onDidChangeSessions: Event<void>;
	/** The workspace labels of the listed sessions, for query completions. */
	getWorkspaceLabels(): readonly string[];
	focusList(): void;
}

type QueryPickItem = IQuickPickItem & { readonly save?: true; readonly insert?: string };

/**
 * Asks for a view query with completions, previewing it on the list while it is edited. Resolves to the query, or
 * `undefined` when cancelled.
 */
export async function pickSessionViewQuery(
	quickInputService: IQuickInputService,
	viewsService: ISessionViewsService,
	tagsService: ISessionTagsService,
	host: Pick<ISessionViewsBarHost, 'getWorkspaceLabels'>,
	title: string,
	initialQuery: string,
): Promise<string | undefined> {
	const store = new DisposableStore();
	const picker = store.add(quickInputService.createQuickPick<QueryPickItem>({ useSeparators: true }));
	picker.title = title;
	picker.placeholder = localize('viewQueryPlaceholder', "Filter like #agent-host priority:<=p1 ws:vscode is:unread updated:<3d");
	picker.value = initialQuery;
	picker.filterValue = () => '';
	picker.sortByLabel = false;
	picker.ignoreFocusOut = false;

	const suggestionsFor = (value: string): (QueryPickItem | IQuickPickSeparator)[] => {
		const lastSpace = value.lastIndexOf(' ');
		const token = value.substring(lastSpace + 1);
		const negated = token.startsWith('-');
		const prefix = (negated ? token.substring(1) : token).toLowerCase();
		const candidates: QueryPickItem[] = [];
		for (const tag of tagsService.knownTags.get()) {
			candidates.push({ label: `#${tag}`, insert: `#${tag}`, iconClass: ThemeIcon.asClassName(Codicon.tag) });
		}
		for (const priority of ['<=p1', 'p0', 'p1', 'p2', 'p3', 'none']) {
			candidates.push({ label: `priority:${priority}`, insert: `priority:${priority}`, iconClass: ThemeIcon.asClassName(Codicon.flame) });
		}
		for (const workspace of host.getWorkspaceLabels()) {
			candidates.push({ label: `ws:${workspace}`, insert: `ws:${workspace}`, iconClass: ThemeIcon.asClassName(Codicon.folder) });
		}
		for (const example of ['status:needs-input,error', 'status:working', 'is:unread', 'is:pinned', 'has:pr', 'pr:open', 'updated:<1d', 'updated:<3d', 'updated:>1w', 'harness:claude', 'env:cloud', 'OR']) {
			candidates.push({ label: example, insert: example, iconClass: ThemeIcon.asClassName(Codicon.filter) });
		}
		const matching = candidates
			.filter(candidate => candidate.insert!.toLowerCase().startsWith(prefix) && candidate.insert!.toLowerCase() !== prefix)
			.map(candidate => negated ? { ...candidate, label: `-${candidate.label}`, insert: `-${candidate.insert}` } : candidate)
			.slice(0, 40);
		const help = prefix ? [] : SESSION_QUERY_FIELDS.map(field => ({ label: field.examples[0], insert: field.examples[0], description: field.description, iconClass: ThemeIcon.asClassName(Codicon.lightbulb) }));
		return matching.length || help.length
			? [{ type: 'separator', label: localize('addFilter', "Add a filter (Enter inserts it)") }, ...(prefix ? matching : help)]
			: [];
	};

	const update = () => {
		const value = picker.value;
		const query = parseSessionQuery(value);
		picker.validationMessage = query.errors.length ? query.errors.join(' ') : undefined;
		const save: QueryPickItem = {
			save: true,
			label: localize('saveView', "Save View"),
			iconClass: ThemeIcon.asClassName(Codicon.check),
			description: isEmptySessionQuery(query) ? localize('allSessions', "all sessions") : value.trim(),
		};
		picker.items = [save, ...suggestionsFor(value)];
		picker.activeItems = [save];
		viewsService.setDraftQuery(value);
	};
	store.add(picker.onDidChangeValue(update));
	update();

	const result = await new Promise<string | undefined>(resolve => {
		store.add(picker.onDidAccept(() => {
			const active = picker.activeItems[0];
			if (active?.insert) {
				const value = picker.value;
				const lastSpace = value.lastIndexOf(' ');
				picker.value = `${value.substring(0, lastSpace + 1)}${active.insert} `;
				update();
				return;
			}
			resolve(picker.value.trim());
			picker.hide();
		}));
		store.add(picker.onDidHide(() => resolve(undefined)));
		picker.show();
	});
	viewsService.setDraftQuery(undefined);
	store.dispose();
	return result;
}

/** Suggests a name for a view from its query, like "#agent-host P0-P1". */
function suggestViewName(query: string): string {
	return query.replace(/priority:<=?p(\d)/gi, (_match, p) => `P0-P${p}`).replace(/\s+/g, ' ').trim().substring(0, 40);
}

export async function createSessionView(quickInputService: IQuickInputService, viewsService: ISessionViewsService, tagsService: ISessionTagsService, host: Pick<ISessionViewsBarHost, 'getWorkspaceLabels'>, initialQuery = ''): Promise<ISessionView | undefined> {
	const query = await pickSessionViewQuery(quickInputService, viewsService, tagsService, host, localize('newViewTitle', "New View: Filter"), initialQuery);
	if (query === undefined) {
		return undefined;
	}
	const name = await quickInputService.input({
		title: localize('newViewNameTitle', "New View: Name"),
		value: suggestViewName(query),
		prompt: localize('newViewNamePrompt', "Name of the view, shown in the views bar"),
		validateInput: async value => value.trim() ? undefined : localize('nameRequired', "Give the view a name."),
	});
	if (!name?.trim()) {
		return undefined;
	}
	const view = viewsService.createView(name.trim(), query);
	viewsService.setActiveView(view.id);
	return view;
}

/**
 * A row of saved views above the Sessions list, like the tabs of a database: each filters the list with its query and
 * shows how many sessions it holds.
 */
export class SessionViewsBar extends Disposable {

	readonly element: HTMLElement;
	private readonly pills = this._register(new DisposableStore());
	private pillElements: HTMLElement[] = [];

	constructor(
		container: HTMLElement,
		private readonly host: ISessionViewsBarHost,
		visible: IObservable<boolean>,
		@ISessionViewsService private readonly viewsService: ISessionViewsService,
		@ISessionTagsService private readonly tagsService: ISessionTagsService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super();
		this.element = DOM.append(container, $('.session-views-bar', { role: 'tablist', 'aria-label': localize('sessionViews', "Session Views") }));
		this._register(autorun(reader => {
			const show = visible.read(reader);
			this.element.style.display = show ? '' : 'none';
			if (show) {
				this.viewsService.views.read(reader);
				this.viewsService.activeView.read(reader);
				this.viewsService.draftQuery.read(reader);
				this.tagsService.entries.read(reader);
				this.render();
			}
		}));
		this._register(host.onDidChangeSessions(() => {
			if (this.element.style.display !== 'none') {
				this.render();
			}
		}));
		this._register(DOM.addDisposableListener(this.element, DOM.EventType.KEY_DOWN, e => this.onKeyDown(new StandardKeyboardEvent(e))));
	}

	private render(): void {
		this.pills.clear();
		DOM.clearNode(this.element);
		this.pillElements = [];
		const active = this.viewsService.activeView.get();
		const drafting = this.viewsService.draftQuery.get() !== undefined;
		for (const view of this.viewsService.views.get()) {
			const selected = view.id === active.id;
			const query = parseSessionQuery(view.query);
			const count = this.host.countSessions(query);
			const pill = DOM.append(this.element, $('button.session-view-pill', {
				role: 'tab',
				'aria-selected': String(selected),
				tabindex: selected ? '0' : '-1',
				'aria-label': localize('viewPillLabel', "{0}, {1} sessions", view.label, count),
			}));
			this.pillElements.push(pill);
			pill.classList.toggle('selected', selected);
			pill.classList.toggle('drafting', selected && drafting);
			if (view.icon) {
				DOM.append(pill, renderIcon(ThemeIcon.fromId(view.icon)));
			}
			DOM.append(pill, $('span.session-view-pill-label', undefined, view.label));
			if (view.id !== ALL_SESSIONS_VIEW_ID || count === 0) {
				DOM.append(pill, $('span.session-view-pill-count', undefined, String(count)));
			}
			this.pills.add(this.hoverService.setupDelayedHover(pill, {
				content: view.query
					? localize('viewHover', "{0}: {1}\nRight-click to edit, rename or delete.", view.label, view.query)
					: localize('viewHoverAll', "All sessions, unfiltered"),
			}));
			this.pills.add(DOM.addDisposableListener(pill, DOM.EventType.CLICK, () => this.viewsService.setActiveView(view.id)));
			this.pills.add(DOM.addDisposableListener(pill, DOM.EventType.DBLCLICK, () => this.editQuery(view)));
			this.pills.add(DOM.addDisposableListener(pill, DOM.EventType.CONTEXT_MENU, e => {
				DOM.EventHelper.stop(e, true);
				this.showContextMenu(view, e);
			}));
		}
		const add = DOM.append(this.element, $('button.session-view-pill.session-view-add', { 'aria-label': localize('newView', "New View..."), tabindex: '-1' }));
		this.pillElements.push(add);
		DOM.append(add, renderIcon(Codicon.add));
		this.pills.add(this.hoverService.setupDelayedHover(add, { content: localize('newViewHover', "New View...") }));
		this.pills.add(DOM.addDisposableListener(add, DOM.EventType.CLICK, () => this.newView()));
	}

	private onKeyDown(e: StandardKeyboardEvent): void {
		const pills = this.pillElements;
		const index = pills.indexOf(e.target as HTMLElement);
		if (index < 0) {
			return;
		}
		if (e.equals(KeyCode.RightArrow) || e.equals(KeyCode.LeftArrow)) {
			const next = pills[(index + (e.equals(KeyCode.RightArrow) ? 1 : pills.length - 1)) % pills.length];
			next.focus();
			DOM.EventHelper.stop(e, true);
		} else if (e.equals(KeyCode.DownArrow)) {
			this.host.focusList();
			DOM.EventHelper.stop(e, true);
		}
	}

	private showContextMenu(view: ISessionView, e: MouseEvent): void {
		const actions = [
			new Action('sessionView.edit', localize('editViewQuery', "Edit Filter..."), undefined, view.id !== ALL_SESSIONS_VIEW_ID, () => this.editQuery(view)),
			new Action('sessionView.rename', localize('renameView', "Rename..."), undefined, view.id !== ALL_SESSIONS_VIEW_ID, () => this.rename(view)),
			new Action('sessionView.duplicate', localize('duplicateView', "Duplicate..."), undefined, true, () => createSessionView(this.quickInputService, this.viewsService, this.tagsService, this.host, view.query)),
			new Separator(),
			new Action('sessionView.delete', localize('deleteView', "Delete View"), undefined, view.id !== ALL_SESSIONS_VIEW_ID, async () => this.viewsService.deleteView(view.id)),
		];
		this.contextMenuService.showContextMenu({
			getAnchor: () => ({ x: e.clientX, y: e.clientY }),
			getActions: () => actions,
		});
	}

	async newView(initialQuery = ''): Promise<void> {
		await createSessionView(this.quickInputService, this.viewsService, this.tagsService, this.host, initialQuery);
	}

	async editQuery(view: ISessionView): Promise<void> {
		if (view.id === ALL_SESSIONS_VIEW_ID) {
			return this.newView();
		}
		this.viewsService.setActiveView(view.id);
		const query = await pickSessionViewQuery(this.quickInputService, this.viewsService, this.tagsService, this.host, localize('editViewTitle', "Edit View '{0}'", view.label), view.query);
		if (query !== undefined) {
			this.viewsService.updateView(view.id, { query });
		}
	}

	private async rename(view: ISessionView): Promise<void> {
		const name = await this.quickInputService.input({
			title: localize('renameViewTitle', "Rename View"),
			value: view.label,
			validateInput: async value => value.trim() ? undefined : localize('nameRequired', "Give the view a name."),
		});
		if (name?.trim()) {
			this.viewsService.updateView(view.id, { label: name.trim() });
		}
	}
}
