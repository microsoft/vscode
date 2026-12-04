/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { SessionsGrouping, SessionsSorting } from './views/sessionsListCommon.js';
import { ISessionsListFilterSnapshot } from './views/sessionsListFilters.js';

/** How the Sessions list shows its sessions, as a saved view keeps it: its grouping, sorting and display, and its filters. */
export interface ISessionsListViewState {
	readonly grouping: SessionsGrouping;
	readonly sorting: SessionsSorting;
	readonly separateGroupsAndWorkspaces: boolean;
	readonly compact: boolean;
	/** Whether archived sessions (Done, as the archive wording has it) show. */
	readonly showArchived: boolean;
	readonly filters: ISessionsListFilterSnapshot;
}

/** A named {@link ISessionsListViewState}, which the Sessions view's header switches to. */
export interface ISessionsListView {
	readonly id: string;
	readonly name: string;
	readonly state: ISessionsListViewState;
}

export const ISessionsListViewsService = createDecorator<ISessionsListViewsService>('sessionsListViewsService');

/**
 * The saved views of the Sessions list. They are machine state that every window on the device shares, as labels are,
 * whose ids the label filters of views keep.
 */
export interface ISessionsListViewsService {
	readonly _serviceBrand: undefined;

	readonly onDidChange: Event<void>;

	/** The views, by name. */
	getViews(): readonly ISessionsListView[];
	getView(viewId: string): ISessionsListView | undefined;
	/** Saves `state` as the view `name`, the one of that name, ignoring case, if there is one. */
	saveView(name: string, state: ISessionsListViewState): ISessionsListView;
	updateView(viewId: string, state: ISessionsListViewState): void;
	/** Renames a view: `false` when another view has that name. */
	renameView(viewId: string, name: string): boolean;
	deleteView(viewId: string): ISessionsListView | undefined;
	/** Restores a deleted view, as Undo does. */
	restoreView(view: ISessionsListView): void;
}

/** Whether two states show the sessions the same way, whatever the order of their filters. */
export function isSameSessionsListViewState(a: ISessionsListViewState, b: ISessionsListViewState): boolean {
	return JSON.stringify(normalizeState(a)) === JSON.stringify(normalizeState(b));
}

function normalizeState(state: ISessionsListViewState): ISessionsListViewState {
	return {
		grouping: state.grouping,
		sorting: state.sorting,
		separateGroupsAndWorkspaces: state.separateGroupsAndWorkspaces,
		compact: state.compact,
		showArchived: state.showArchived,
		filters: {
			excluded: [...state.filters.excluded].sort(([a], [b]) => a.localeCompare(b)),
			labels: [...state.filters.labels].sort(),
		},
	};
}

function normalizeViewName(name: string): string {
	return name.trim().toLocaleLowerCase();
}

/** The state of a stored view, or `undefined` when it is not one this build reads. */
function readState(value: unknown): ISessionsListViewState | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const state = value as Partial<ISessionsListViewState>;
	const grouping = Object.values(SessionsGrouping).find(candidate => candidate === state.grouping);
	const sorting = Object.values(SessionsSorting).find(candidate => candidate === state.sorting);
	const filters = state.filters;
	if (!grouping || !sorting || !filters || !Array.isArray(filters.excluded) || !Array.isArray(filters.labels)) {
		return undefined;
	}
	return normalizeState({
		grouping,
		sorting,
		separateGroupsAndWorkspaces: state.separateGroupsAndWorkspaces === true,
		compact: state.compact === true,
		showArchived: state.showArchived === true,
		filters: {
			excluded: filters.excluded.filter((entry): entry is [string, boolean] => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'boolean'),
			labels: filters.labels.filter((labelId): labelId is string => typeof labelId === 'string'),
		},
	});
}

export class SessionsListViewsService extends Disposable implements ISessionsListViewsService {

	declare readonly _serviceBrand: undefined;

	/** Shared by every window on the device and kept on the device, as labels are. */
	private static readonly STORAGE_KEY = 'sessionsListControl.views';

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _views = new Map<string, ISessionsListView>();

	constructor(
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this.load();
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, SessionsListViewsService.STORAGE_KEY, this._store)(e => {
			if (e.external) {
				this._views.clear();
				this.load();
				this._onDidChange.fire();
			}
		}));
	}

	getViews(): readonly ISessionsListView[] {
		return [...this._views.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
	}

	getView(viewId: string): ISessionsListView | undefined {
		return this._views.get(viewId);
	}

	saveView(name: string, state: ISessionsListViewState): ISessionsListView {
		const existing = this.findView(name);
		const view: ISessionsListView = { id: existing?.id ?? generateUuid(), name: existing?.name ?? name.trim(), state: normalizeState(state) };
		this._views.set(view.id, view);
		this.saveAndFire();
		return view;
	}

	updateView(viewId: string, state: ISessionsListViewState): void {
		const view = this._views.get(viewId);
		if (view) {
			this._views.set(viewId, { ...view, state: normalizeState(state) });
			this.saveAndFire();
		}
	}

	renameView(viewId: string, name: string): boolean {
		const view = this._views.get(viewId);
		const existing = this.findView(name);
		if (!view || !name.trim() || (existing && existing.id !== viewId)) {
			return false;
		}
		this._views.set(viewId, { ...view, name: name.trim() });
		this.saveAndFire();
		return true;
	}

	deleteView(viewId: string): ISessionsListView | undefined {
		const view = this._views.get(viewId);
		if (view) {
			this._views.delete(viewId);
			this.saveAndFire();
		}
		return view;
	}

	restoreView(view: ISessionsListView): void {
		this._views.set(view.id, view);
		this.saveAndFire();
	}

	private findView(name: string): ISessionsListView | undefined {
		const normalized = normalizeViewName(name);
		return [...this._views.values()].find(view => normalizeViewName(view.name) === normalized);
	}

	private load(): void {
		const raw = this.storageService.get(SessionsListViewsService.STORAGE_KEY, StorageScope.APPLICATION);
		if (!raw) {
			return;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return;
		}
		const views = parsed && typeof parsed === 'object' ? (parsed as { readonly views?: unknown }).views : undefined;
		if (!Array.isArray(views)) {
			return;
		}
		for (const candidate of views) {
			const state = readState(candidate?.state);
			if (state && typeof candidate.id === 'string' && typeof candidate.name === 'string') {
				this._views.set(candidate.id, { id: candidate.id, name: candidate.name, state });
			}
		}
	}

	private saveAndFire(): void {
		if (this._views.size === 0) {
			this.storageService.remove(SessionsListViewsService.STORAGE_KEY, StorageScope.APPLICATION);
		} else {
			this.storageService.store(SessionsListViewsService.STORAGE_KEY, JSON.stringify({ views: [...this._views.values()] }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		this._onDidChange.fire();
	}
}
