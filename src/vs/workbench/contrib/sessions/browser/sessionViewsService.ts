/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { derived, IObservable, ISettableObservable, observableValue, transaction } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISessionQuery, parseSessionQuery } from '../common/sessionQuery.js';

/** A saved filter of the Sessions list, which the user switches to like a tab. */
export interface ISessionView {
	readonly id: string;
	readonly label: string;
	/** A {@link ISessionQuery} in its text form. */
	readonly query: string;
	/** Codicon id. */
	readonly icon?: string;
	/** Sections the list by priority while the view shows, instead of the list's grouping. */
	readonly groupBy?: 'priority';
}

export const ALL_SESSIONS_VIEW_ID = 'all';
export const FOCUS_SESSIONS_VIEW_ID = 'focus';

export const ISessionViewsService = createDecorator<ISessionViewsService>('sessionViewsService');

/** The saved views of the Sessions list and the one it shows. Profile-local presentation state, like pins. */
export interface ISessionViewsService {
	readonly _serviceBrand: undefined;
	/** The views in their order; the first is always All, which filters nothing. */
	readonly views: IObservable<readonly ISessionView[]>;
	readonly activeView: IObservable<ISessionView>;
	/** A query typed in the query bar on top of the active view, not saved until the user saves it. */
	readonly draftQuery: IObservable<string | undefined>;
	/** The query the list applies: the draft query when there is one, else the active view's. */
	readonly effectiveQuery: IObservable<ISessionQuery>;
	setActiveView(id: string): void;
	setDraftQuery(query: string | undefined): void;
	createView(label: string, query: string, icon?: string): ISessionView;
	updateView(id: string, change: Partial<Pick<ISessionView, 'label' | 'query' | 'icon' | 'groupBy'>>): void;
	deleteView(id: string): void;
	moveView(id: string, index: number): void;
	/** Adds views, such as from a development catalog, when the profile has never changed its views. */
	seed(views: readonly Omit<ISessionView, 'id'>[]): void;
}

function getPresetViews(): ISessionView[] {
	return [
		{ id: ALL_SESSIONS_VIEW_ID, label: localize('view.all', "All Sessions"), query: '', icon: 'list-flat' },
		{ id: FOCUS_SESSIONS_VIEW_ID, label: localize('view.focus', "Focus"), query: 'priority:<=p1 OR status:needs-input,error OR is:pinned', icon: 'target', groupBy: 'priority' },
	];
}

/** Starting points offered when creating a view, rather than tabs everyone gets. */
export function getSessionViewTemplates(): readonly Omit<ISessionView, 'id'>[] {
	return [
		{ label: localize('template.needsMe', "Needs Me"), query: 'status:needs-input,error OR is:unread', icon: 'bell-dot' },
		{ label: localize('template.untriaged', "Untriaged"), query: 'priority:none -is:quick updated:<1w', icon: 'inbox' },
		{ label: localize('template.stale', "Stale"), query: 'updated:>1w -is:pinned', icon: 'history' },
		{ label: localize('template.prsOpen', "Open Pull Requests"), query: 'pr:open', icon: 'git-pull-request' },
	];
}

export class SessionViewsService extends Disposable implements ISessionViewsService {

	declare readonly _serviceBrand: undefined;

	private static readonly VIEWS_KEY = 'sessions.prototype.sessionViews';
	private static readonly ACTIVE_VIEW_KEY = 'sessions.prototype.activeSessionView';

	private readonly _views: ISettableObservable<readonly ISessionView[]>;
	private readonly _activeViewId: ISettableObservable<string>;
	private readonly _draftQuery = observableValue<string | undefined>(this, undefined);

	readonly views: IObservable<readonly ISessionView[]>;
	readonly activeView: IObservable<ISessionView>;
	readonly draftQuery: IObservable<string | undefined> = this._draftQuery;
	readonly effectiveQuery: IObservable<ISessionQuery>;

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._views = observableValue<readonly ISessionView[]>(this, this._readViews() ?? getPresetViews());
		this._activeViewId = observableValue(this, this._storageService.get(SessionViewsService.ACTIVE_VIEW_KEY, StorageScope.PROFILE) ?? ALL_SESSIONS_VIEW_ID);
		this.views = this._views;
		this.activeView = derived(this, reader => {
			const views = this._views.read(reader);
			const id = this._activeViewId.read(reader);
			return views.find(view => view.id === id) ?? views[0];
		});
		this.effectiveQuery = derived(this, reader => parseSessionQuery(this._draftQuery.read(reader) ?? this.activeView.read(reader).query));
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, SessionViewsService.VIEWS_KEY, this._store)(e => {
			if (e.external) {
				this._views.set(this._readViews() ?? getPresetViews(), undefined);
			}
		}));
	}

	private _readViews(): ISessionView[] | undefined {
		const raw = this._storageService.get(SessionViewsService.VIEWS_KEY, StorageScope.PROFILE);
		if (!raw) {
			return undefined;
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!Array.isArray(parsed)) {
				throw new Error('Invalid session views.');
			}
			const views = parsed.filter((view): view is ISessionView => !!view && typeof view.id === 'string' && typeof view.label === 'string' && typeof view.query === 'string');
			// All always comes first, as the way back to an unfiltered list.
			const all = views.find(view => view.id === ALL_SESSIONS_VIEW_ID) ?? getPresetViews()[0];
			return [all, ...views.filter(view => view.id !== ALL_SESSIONS_VIEW_ID)];
		} catch (error) {
			this._logService.warn('Unable to restore session views.', error);
			return undefined;
		}
	}

	private _writeViews(views: readonly ISessionView[]): void {
		this._views.set(views, undefined);
		this._storageService.store(SessionViewsService.VIEWS_KEY, JSON.stringify(views), StorageScope.PROFILE, StorageTarget.USER);
	}

	setActiveView(id: string): void {
		transaction(tx => {
			this._draftQuery.set(undefined, tx);
			this._activeViewId.set(id, tx);
		});
		this._storageService.store(SessionViewsService.ACTIVE_VIEW_KEY, id, StorageScope.PROFILE, StorageTarget.USER);
	}

	setDraftQuery(query: string | undefined): void {
		this._draftQuery.set(query, undefined);
	}

	createView(label: string, query: string, icon?: string): ISessionView {
		const view: ISessionView = { id: generateUuid(), label, query, ...(icon ? { icon } : {}) };
		this._writeViews([...this._views.get(), view]);
		return view;
	}

	updateView(id: string, change: Partial<Pick<ISessionView, 'label' | 'query' | 'icon' | 'groupBy'>>): void {
		this._writeViews(this._views.get().map(view => view.id === id ? { ...view, ...change } : view));
	}

	deleteView(id: string): void {
		if (id === ALL_SESSIONS_VIEW_ID) {
			return;
		}
		this._writeViews(this._views.get().filter(view => view.id !== id));
		if (this._activeViewId.get() === id) {
			this.setActiveView(ALL_SESSIONS_VIEW_ID);
		}
	}

	moveView(id: string, index: number): void {
		const views = [...this._views.get()];
		const from = views.findIndex(view => view.id === id);
		if (from <= 0) {
			return;
		}
		const [view] = views.splice(from, 1);
		views.splice(Math.max(1, Math.min(index, views.length)), 0, view);
		this._writeViews(views);
	}

	seed(views: readonly Omit<ISessionView, 'id'>[]): void {
		if (this._storageService.get(SessionViewsService.VIEWS_KEY, StorageScope.PROFILE) !== undefined) {
			return;
		}
		this._writeViews([...this._views.get(), ...views.map(view => ({ ...view, id: generateUuid() }))]);
	}
}

registerSingleton(ISessionViewsService, SessionViewsService, InstantiationType.Delayed);
