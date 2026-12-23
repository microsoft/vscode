/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ViewContainer, IViewsRegistry, IViewDescriptor, Extensions as ViewExtensions, IViewContainerModel, IAddedViewDescriptorRef, IViewDescriptorRef, IAddedViewDescriptorState, defaultViewIcon, VIEWS_LOG_ID, VIEWS_LOG_NAME, IViewStates, IViewContainerViewStates } from '../../../common/views.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { URI } from '../../../../base/common/uri.js';
import { coalesce, move } from '../../../../base/common/arrays.js';
import { isUndefined, isUndefinedOrNull } from '../../../../base/common/types.js';
import { isEqual } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IStringDictionary } from '../../../../base/common/collections.js';
import { ILogger, ILoggerService } from '../../../../platform/log/common/log.js';
import { CounterSet } from '../../../../base/common/map.js';
import { Lazy } from '../../../../base/common/lazy.js';
import { windowLogGroup } from '../../log/common/logConstants.js';

export function getViewsStateStorageId(viewContainerStorageId: string): string { return `${viewContainerStorageId}.hidden`; }

/**
 * The key under which a window keeps its own state of the views of the view containers in its workspace (see {@link IViewStates}).
 */
export const WINDOW_VIEW_STATES_STORAGE_KEY = 'views.windowViewStates';

/**
 * Returns the state of the views of view containers in a stored value, with only the view containers whose state is valid.
 */
export function parseViewStates(value: string): IViewStates {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return {};
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		return {};
	}
	const viewStates: Record<string, IViewContainerViewStates> = {};
	for (const [viewContainerId, viewContainerViewStates] of Object.entries(parsed)) {
		if (isViewContainerViewStates(viewContainerViewStates)) {
			viewStates[viewContainerId] = viewContainerViewStates;
		}
	}
	return viewStates;
}

let lastWindowViewStates: { readonly value: string; readonly viewStates: IViewStates } | undefined;

/**
 * Returns the window's own state of the views of view containers in a stored value, which is parsed once while it does not change, as all
 * view containers read it whenever one of them stores its state.
 */
export function parseWindowViewStates(value: string): IViewStates {
	if (lastWindowViewStates?.value !== value) {
		lastWindowViewStates = { value, viewStates: parseViewStates(value) };
	}
	return lastWindowViewStates.viewStates;
}

function isViewContainerViewStates(value: unknown): value is IViewContainerViewStates {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const { global, workspace } = value as Partial<IViewContainerViewStates>;
	return Array.isArray(global) && typeof workspace === 'object' && workspace !== null && !Array.isArray(workspace);
}

function getViewContainerViewStates(viewStates: IViewStates | undefined, viewContainerId: string): IViewContainerViewStates | undefined {
	return viewStates && Object.hasOwn(viewStates, viewContainerId) ? viewStates[viewContainerId] : undefined;
}

interface IStoredWorkspaceViewState {
	collapsed: boolean;
	isHidden: boolean;
	size?: number;
	order?: number;
}

interface IStoredGlobalViewState {
	id: string;
	isHidden: boolean;
	order?: number;
}

interface IViewDescriptorState {
	visibleGlobal: boolean | undefined;
	visibleWorkspace: boolean | undefined;
	collapsed: boolean | undefined;
	active: boolean;
	order?: number;
	size?: number;
}

class ViewDescriptorsState extends Disposable {

	private readonly workspaceViewsStateStorageId: string;
	private readonly globalViewsStateStorageId: string;
	private readonly state: Map<string, IViewDescriptorState>;

	private _onDidChangeStoredState = this._register(new Emitter<{ id: string; visible: boolean }[]>());
	readonly onDidChangeStoredState = this._onDidChangeStoredState.event;

	private readonly _onDidChangeWindowStoredState = this._register(new Emitter<ReadonlyMap<string, IViewDescriptorState>>());
	readonly onDidChangeWindowStoredState = this._onDidChangeWindowStoredState.event;

	/**
	 * The window's own state of the views of this view container as this view container saw it last, as JSON, `null` while the window has
	 * none for this view container, and `undefined` while the window shares the state of the profile and of its workspace.
	 */
	private windowViewStatesValue: string | undefined;

	private readonly logger: Lazy<ILogger>;

	constructor(
		viewContainerStorageId: string,
		private readonly viewContainerId: string,
		private readonly viewContainerName: string,
		@IStorageService private readonly storageService: IStorageService,
		@ILoggerService loggerService: ILoggerService,
	) {
		super();

		this.logger = new Lazy(() => loggerService.createLogger(VIEWS_LOG_ID, { name: VIEWS_LOG_NAME, group: windowLogGroup }));

		this.globalViewsStateStorageId = getViewsStateStorageId(viewContainerStorageId);
		this.workspaceViewsStateStorageId = viewContainerStorageId;
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, this.globalViewsStateStorageId, this._store)(() => this.onDidStorageChange()));
		this._register(this.storageService.onDidChangeValue(StorageScope.WORKSPACE, WINDOW_VIEW_STATES_STORAGE_KEY, this._store)(() => this.onDidChangeWindowViewStates()));

		this.windowViewStatesValue = this.getWindowViewStatesValue();
		this.state = this.initialize();

	}

	set(id: string, state: IViewDescriptorState): void {
		this.state.set(id, state);
	}

	/**
	 * Sets the states of views that the view container does not have, such as views that are not registered, to those of a stored state,
	 * and forgets those that it does not have, so that such a view gets the stored state, or else its defaults, once the view container
	 * has it.
	 */
	setOtherStates(states: ReadonlyMap<string, IViewDescriptorState>, has: (id: string) => boolean): void {
		for (const id of [...this.state.keys()]) {
			if (!has(id) && !states.has(id)) {
				this.state.delete(id);
			}
		}
		for (const [id, state] of states) {
			if (!has(id)) {
				this.state.set(id, state);
			}
		}
	}

	get(id: string): IViewDescriptorState | undefined {
		return this.state.get(id);
	}

	updateState(viewDescriptors: ReadonlyArray<IViewDescriptor>): void {
		this.updateWorkspaceState(viewDescriptors);
		this.updateGlobalState(viewDescriptors);
	}

	private updateWorkspaceState(viewDescriptors: ReadonlyArray<IViewDescriptor>): void {
		const storedViewsStates = this.getStoredWorkspaceState();
		for (const viewDescriptor of viewDescriptors) {
			const viewState = this.get(viewDescriptor.id);
			if (viewState) {
				storedViewsStates[viewDescriptor.id] = {
					collapsed: !!viewState.collapsed,
					isHidden: !viewState.visibleWorkspace,
					size: viewState.size,
					order: viewDescriptor.workspace && viewState ? viewState.order : undefined
				};
			}
		}

		if (Object.keys(storedViewsStates).length > 0) {
			if (!this.updateWindowViewStates(viewStates => ({ ...viewStates, workspace: storedViewsStates }))) {
				this.storageService.store(this.workspaceViewsStateStorageId, JSON.stringify(storedViewsStates), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
		} else if (!this.updateWindowViewStates(viewStates => ({ ...viewStates, workspace: {} }))) {
			this.storageService.remove(this.workspaceViewsStateStorageId, StorageScope.WORKSPACE);
		}
	}

	private updateGlobalState(viewDescriptors: ReadonlyArray<IViewDescriptor>): void {
		const storedGlobalState = this.getStoredGlobalState();
		for (const viewDescriptor of viewDescriptors) {
			const state = this.get(viewDescriptor.id);
			storedGlobalState.set(viewDescriptor.id, {
				id: viewDescriptor.id,
				isHidden: state && viewDescriptor.canToggleVisibility ? !state.visibleGlobal : false,
				order: !viewDescriptor.workspace && state ? state.order : undefined
			});
		}
		this.setStoredGlobalState(storedGlobalState);
	}

	private onDidStorageChange(): void {
		if (this.globalViewsStatesValue !== this.getStoredGlobalViewsStatesValue() /* This checks if current window changed the value or not */) {
			this._globalViewsStatesValue = undefined;
			const storedViewsVisibilityStates = this.getStoredGlobalState();
			const storedWorkspaceViewsStates = this.getStoredWorkspaceState();
			const changedStates: { id: string; visible: boolean }[] = [];
			for (const [id, storedState] of storedViewsVisibilityStates) {
				const state = this.get(id);
				if (state) {
					if (state.visibleGlobal !== !storedState.isHidden) {
						if (!storedState.isHidden) {
							this.logger.value.trace(`View visibility state changed: ${id} is now visible`, this.viewContainerName);
						}
						changedStates.push({ id, visible: !storedState.isHidden });
					}
				} else {
					const workspaceViewState: IStoredWorkspaceViewState | undefined = storedWorkspaceViewsStates[id];
					this.set(id, {
						active: false,
						visibleGlobal: !storedState.isHidden,
						visibleWorkspace: isUndefined(workspaceViewState?.isHidden) ? undefined : !workspaceViewState?.isHidden,
						collapsed: workspaceViewState?.collapsed,
						order: workspaceViewState?.order,
						size: workspaceViewState?.size,
					});
				}
			}
			if (changedStates.length) {
				this._onDidChangeStoredState.fire(changedStates);
				// Update the in memory state after firing the event
				// so that the views can update their state accordingly
				for (const changedState of changedStates) {
					const state = this.get(changedState.id);
					if (state) {
						state.visibleGlobal = changedState.visible;
					}
				}
			}
		}
	}

	/**
	 * Applies the state of the views as the window's own state of them changes, such as when it switches named layouts, or gives up its own
	 * state, which makes it share the state of the profile and of its workspace again. Not as this view container stores its state, nor as
	 * another view container stores its own.
	 */
	private onDidChangeWindowViewStates(): void {
		const windowViewStatesValue = this.getWindowViewStatesValue();
		if (windowViewStatesValue === this.windowViewStatesValue) {
			return;
		}
		this.windowViewStatesValue = windowViewStatesValue;
		this._globalViewsStatesValue = undefined;
		const viewStates = new Map<string, IViewDescriptorState>();
		this.addStoredWorkspaceStates(viewStates, this.getStoredWorkspaceState());
		this.addStoredGlobalStates(viewStates, this.getStoredGlobalState());
		this.addSharedStatesOfMissingViews(viewStates);
		this._onDidChangeWindowStoredState.fire(viewStates);
	}

	/**
	 * Adds the state that the window shares of each view that the window's own state of this view container does not have, as the view was
	 * registered after the state was stored, while the window has its own state of this view container.
	 */
	private addSharedStatesOfMissingViews(viewStates: Map<string, IViewDescriptorState>): void {
		if (!getViewContainerViewStates(this.readWindowViewStates(), this.viewContainerId)) {
			return;
		}
		const sharedViewStates = new Map<string, IViewDescriptorState>();
		this.addStoredWorkspaceStates(sharedViewStates, JSON.parse(this.storageService.get(this.workspaceViewsStateStorageId, StorageScope.WORKSPACE, '{}')));
		this.addStoredGlobalStates(sharedViewStates, this.parseStoredGlobalState(this.storageService.get(this.globalViewsStateStorageId, StorageScope.PROFILE, '[]')).state);
		for (const [id, state] of sharedViewStates) {
			if (!viewStates.has(id)) {
				viewStates.set(id, state);
			}
		}
	}

	private initialize(): Map<string, IViewDescriptorState> {
		const viewStates = new Map<string, IViewDescriptorState>();
		this.addStoredWorkspaceStates(viewStates, this.getStoredWorkspaceState());

		// Migrate to `viewletStateStorageId`
		const value = this.storageService.get(this.globalViewsStateStorageId, StorageScope.WORKSPACE, '[]');
		const { state: workspaceVisibilityStates } = this.parseStoredGlobalState(value);
		if (workspaceVisibilityStates.size > 0) {
			for (const { id, isHidden } of workspaceVisibilityStates.values()) {
				const viewState = viewStates.get(id);
				// Not migrated to `viewletStateStorageId`
				if (viewState) {
					if (isUndefined(viewState.visibleWorkspace)) {
						viewState.visibleWorkspace = !isHidden;
					}
				} else {
					viewStates.set(id, {
						active: false,
						collapsed: undefined,
						visibleGlobal: undefined,
						visibleWorkspace: !isHidden,
					});
				}
			}
			this.storageService.remove(this.globalViewsStateStorageId, StorageScope.WORKSPACE);
		}

		const { state, hasDuplicates } = this.parseStoredGlobalState(this.globalViewsStatesValue);
		if (hasDuplicates) {
			this.setStoredGlobalState(state);
		}
		this.addStoredGlobalStates(viewStates, state);
		// As the window's own state applies when it switches to it
		this.addSharedStatesOfMissingViews(viewStates);
		return viewStates;
	}

	private addStoredWorkspaceStates(viewStates: Map<string, IViewDescriptorState>, workspaceViewsStates: IStringDictionary<IStoredWorkspaceViewState>): void {
		for (const id of Object.keys(workspaceViewsStates)) {
			const workspaceViewState = workspaceViewsStates[id];
			viewStates.set(id, {
				active: false,
				visibleGlobal: undefined,
				visibleWorkspace: isUndefined(workspaceViewState.isHidden) ? undefined : !workspaceViewState.isHidden,
				collapsed: workspaceViewState.collapsed,
				order: workspaceViewState.order,
				size: workspaceViewState.size,
			});
		}
	}

	private addStoredGlobalStates(viewStates: Map<string, IViewDescriptorState>, state: Map<string, IStoredGlobalViewState>): void {
		for (const { id, isHidden, order } of state.values()) {
			const viewState = viewStates.get(id);
			if (viewState) {
				viewState.visibleGlobal = !isHidden;
				if (!isUndefined(order)) {
					viewState.order = order;
				}
			} else {
				viewStates.set(id, {
					active: false,
					visibleGlobal: !isHidden,
					order,
					collapsed: undefined,
					visibleWorkspace: undefined,
				});
			}
		}
	}

	/**
	 * Returns the state of the views of this view container as stored: the window's own while it has it for this view container, else the
	 * state of the profile and of the workspace.
	 */
	getStoredViewStates(): IViewContainerViewStates {
		return { global: [...this.getStoredGlobalState().values()], workspace: this.getStoredWorkspaceState() };
	}

	private getStoredWorkspaceState(): IStringDictionary<IStoredWorkspaceViewState> {
		const windowViewStates = getViewContainerViewStates(this.readWindowViewStates(), this.viewContainerId);
		if (windowViewStates) {
			return { ...windowViewStates.workspace };
		}
		return JSON.parse(this.storageService.get(this.workspaceViewsStateStorageId, StorageScope.WORKSPACE, '{}'));
	}

	private getStoredGlobalState(): Map<string, IStoredGlobalViewState> {
		return this.parseStoredGlobalState(this.globalViewsStatesValue).state;
	}

	private setStoredGlobalState(storedGlobalState: Map<string, IStoredGlobalViewState>): void {
		this.globalViewsStatesValue = JSON.stringify([...storedGlobalState.values()]);
	}

	private parseStoredGlobalState(value: string): { state: Map<string, IStoredGlobalViewState>; hasDuplicates: boolean } {
		const storedValue: Array<string | IStoredGlobalViewState> = JSON.parse(value);
		let hasDuplicates = false;
		const state = storedValue.reduce((result, storedState) => {
			if (typeof storedState === 'string' /* migration */) {
				hasDuplicates = hasDuplicates || result.has(storedState);
				result.set(storedState, { id: storedState, isHidden: true });
			} else {
				hasDuplicates = hasDuplicates || result.has(storedState.id);
				result.set(storedState.id, storedState);
			}
			return result;
		}, new Map<string, IStoredGlobalViewState>());
		return { state, hasDuplicates };
	}

	private _globalViewsStatesValue: string | undefined;
	private get globalViewsStatesValue(): string {
		if (!this._globalViewsStatesValue) {
			this._globalViewsStatesValue = this.getStoredGlobalViewsStatesValue();
		}

		return this._globalViewsStatesValue;
	}

	private set globalViewsStatesValue(globalViewsStatesValue: string) {
		if (this.globalViewsStatesValue !== globalViewsStatesValue) {
			this._globalViewsStatesValue = globalViewsStatesValue;
			this.setStoredGlobalViewsStatesValue(globalViewsStatesValue);
		}
	}

	private getStoredGlobalViewsStatesValue(): string {
		const windowViewStates = getViewContainerViewStates(this.readWindowViewStates(), this.viewContainerId);
		if (windowViewStates) {
			return JSON.stringify(windowViewStates.global);
		}
		return this.storageService.get(this.globalViewsStateStorageId, StorageScope.PROFILE, '[]');
	}

	private setStoredGlobalViewsStatesValue(value: string): void {
		if (!this.updateWindowViewStates(viewStates => ({ ...viewStates, global: JSON.parse(value) }))) {
			this.storageService.store(this.globalViewsStateStorageId, value, StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	/**
	 * Returns the window's own state of the views of the view containers, or `undefined` while it shares the state of the profile and
	 * of its workspace.
	 */
	private readWindowViewStates(): IViewStates | undefined {
		const value = this.storageService.get(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE);
		return value === undefined ? undefined : parseWindowViewStates(value);
	}

	private getWindowViewStatesValue(): string | undefined {
		const windowViewStates = this.readWindowViewStates();
		return windowViewStates ? JSON.stringify(getViewContainerViewStates(windowViewStates, this.viewContainerId) ?? null) : undefined;
	}

	/**
	 * Stores the state of the views of this view container into the window's own state, starting from the state that the window shared
	 * while it has none for this view container.
	 * @returns whether the window has its own state.
	 */
	private updateWindowViewStates(update: (viewStates: IViewContainerViewStates) => IViewContainerViewStates): boolean {
		const windowViewStates = this.readWindowViewStates();
		if (!windowViewStates) {
			return false;
		}
		const viewStates = update(getViewContainerViewStates(windowViewStates, this.viewContainerId) ?? {
			global: [...this.parseStoredGlobalState(this.storageService.get(this.globalViewsStateStorageId, StorageScope.PROFILE, '[]')).state.values()],
			workspace: JSON.parse(this.storageService.get(this.workspaceViewsStateStorageId, StorageScope.WORKSPACE, '{}')),
		});
		this.windowViewStatesValue = JSON.stringify(viewStates);
		this.storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ ...windowViewStates, [this.viewContainerId]: viewStates }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		return true;
	}

}

interface IViewDescriptorItem {
	viewDescriptor: IViewDescriptor;
	state: IViewDescriptorState;
	/** When the model added the view, which orders views that have no order otherwise, as they are registered. */
	added: number;
}

export class ViewContainerModel extends Disposable implements IViewContainerModel {

	private readonly contextKeys = new CounterSet<string>();
	private viewDescriptorItems: IViewDescriptorItem[] = [];
	private viewDescriptorsState: ViewDescriptorsState;

	// Container Info
	private _title!: string;
	get title(): string { return this._title; }

	private _icon: URI | ThemeIcon | undefined;
	get icon(): URI | ThemeIcon | undefined { return this._icon; }

	private _keybindingId: string | undefined;
	get keybindingId(): string | undefined { return this._keybindingId; }

	private _onDidChangeContainerInfo = this._register(new Emitter<{ title?: boolean; icon?: boolean; keybindingId?: boolean }>());
	readonly onDidChangeContainerInfo = this._onDidChangeContainerInfo.event;

	// All View Descriptors
	get allViewDescriptors(): ReadonlyArray<IViewDescriptor> { return this.viewDescriptorItems.map(item => item.viewDescriptor); }
	private _onDidChangeAllViewDescriptors = this._register(new Emitter<{ added: ReadonlyArray<IViewDescriptor>; removed: ReadonlyArray<IViewDescriptor> }>());
	readonly onDidChangeAllViewDescriptors = this._onDidChangeAllViewDescriptors.event;

	// Active View Descriptors
	get activeViewDescriptors(): ReadonlyArray<IViewDescriptor> { return this.viewDescriptorItems.filter(item => item.state.active).map(item => item.viewDescriptor); }
	private _onDidChangeActiveViewDescriptors = this._register(new Emitter<{ added: ReadonlyArray<IViewDescriptor>; removed: ReadonlyArray<IViewDescriptor> }>());
	readonly onDidChangeActiveViewDescriptors = this._onDidChangeActiveViewDescriptors.event;

	// Visible View Descriptors
	get visibleViewDescriptors(): ReadonlyArray<IViewDescriptor> { return this.viewDescriptorItems.filter(item => this.isViewDescriptorVisible(item)).map(item => item.viewDescriptor); }

	private _onDidAddVisibleViewDescriptors = this._register(new Emitter<IAddedViewDescriptorRef[]>());
	readonly onDidAddVisibleViewDescriptors: Event<IAddedViewDescriptorRef[]> = this._onDidAddVisibleViewDescriptors.event;

	private _onDidRemoveVisibleViewDescriptors = this._register(new Emitter<IViewDescriptorRef[]>());
	readonly onDidRemoveVisibleViewDescriptors: Event<IViewDescriptorRef[]> = this._onDidRemoveVisibleViewDescriptors.event;

	private _onDidMoveVisibleViewDescriptors = this._register(new Emitter<{ from: IViewDescriptorRef; to: IViewDescriptorRef }>());
	readonly onDidMoveVisibleViewDescriptors: Event<{ from: IViewDescriptorRef; to: IViewDescriptorRef }> = this._onDidMoveVisibleViewDescriptors.event;

	private readonly _onDidChangeVisibleViewDescriptorStates = this._register(new Emitter<void>());
	readonly onDidChangeVisibleViewDescriptorStates = this._onDidChangeVisibleViewDescriptorStates.event;

	/** Whether the model applies the stored state of the views, which it does not store again (see {@link applyStoredStates}). */
	private applyingStoredStates = false;

	/** How many views the model added, which orders views that have no order otherwise. */
	private addedViewDescriptors = 0;

	private readonly logger: Lazy<ILogger>;

	constructor(
		readonly viewContainer: ViewContainer,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ILoggerService loggerService: ILoggerService,
	) {
		super();

		this.logger = new Lazy(() => loggerService.createLogger(VIEWS_LOG_ID, { name: VIEWS_LOG_NAME, group: windowLogGroup }));

		this._register(Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(this.contextKeys))(() => this.onDidChangeContext()));
		this.viewDescriptorsState = this._register(instantiationService.createInstance(ViewDescriptorsState, viewContainer.storageId || `${viewContainer.id}.state`, viewContainer.id, typeof viewContainer.title === 'string' ? viewContainer.title : viewContainer.title.original));
		this._register(this.viewDescriptorsState.onDidChangeStoredState(items => this.updateVisibility(items)));
		this._register(this.viewDescriptorsState.onDidChangeWindowStoredState(states => this.applyStoredStates(states)));

		this.updateContainerInfo();
	}

	/**
	 * Returns the state of the views as stored: the window's own while it has it for this view container, else the state of the profile
	 * and of the workspace.
	 */
	getStoredViewStates(): IViewContainerViewStates {
		return this.viewDescriptorsState.getStoredViewStates();
	}

	private updateContainerInfo(): void {
		/* Use default container info if one of the visible view descriptors belongs to the current container by default */
		const useDefaultContainerInfo = this.viewContainer.alwaysUseContainerInfo || this.visibleViewDescriptors.length === 0 || this.visibleViewDescriptors.some(v => Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).getViewContainer(v.id) === this.viewContainer);
		let title: string;
		if (useDefaultContainerInfo) {
			title = typeof this.viewContainer.title === 'string' ? this.viewContainer.title : this.viewContainer.title.value;
		} else {
			const firstDescriptor = this.visibleViewDescriptors[0];
			const fallbackTitle = firstDescriptor?.containerTitle || firstDescriptor?.name?.value || '';
			title = (this.visibleViewDescriptors.length === 1 && firstDescriptor?.singleViewPaneContainerTitle) || fallbackTitle;
		}
		let titleChanged: boolean = false;
		if (this._title !== title) {
			this._title = title;
			titleChanged = true;
		}

		const icon = useDefaultContainerInfo ? this.viewContainer.icon : this.visibleViewDescriptors[0]?.containerIcon || defaultViewIcon;
		let iconChanged: boolean = false;
		if (!this.isEqualIcon(icon)) {
			this._icon = icon;
			iconChanged = true;
		}

		const keybindingId = this.viewContainer.openCommandActionDescriptor?.id ?? this.activeViewDescriptors.find(v => v.openCommandActionDescriptor)?.openCommandActionDescriptor?.id;
		let keybindingIdChanged: boolean = false;
		if (this._keybindingId !== keybindingId) {
			this._keybindingId = keybindingId;
			keybindingIdChanged = true;
		}

		if (titleChanged || iconChanged || keybindingIdChanged) {
			this._onDidChangeContainerInfo.fire({ title: titleChanged, icon: iconChanged, keybindingId: keybindingIdChanged });
		}
	}

	private isEqualIcon(icon: URI | ThemeIcon | undefined): boolean {
		if (URI.isUri(icon)) {
			return URI.isUri(this._icon) && isEqual(icon, this._icon);
		} else if (ThemeIcon.isThemeIcon(icon)) {
			return ThemeIcon.isThemeIcon(this._icon) && ThemeIcon.isEqual(icon, this._icon);
		}
		return icon === this._icon;
	}

	isVisible(id: string): boolean {
		const viewDescriptorItem = this.viewDescriptorItems.find(v => v.viewDescriptor.id === id);
		if (!viewDescriptorItem) {
			throw new Error(`Unknown view ${id}`);
		}
		return this.isViewDescriptorVisible(viewDescriptorItem);
	}

	/**
	 * Whether the view is visible once its `when` clause is satisfied, i.e. whether the user has not hidden it.
	 */
	isVisibleWhenActive(id: string): boolean {
		return this.isViewDescriptorVisibleWhenActive(this.find(id).viewDescriptorItem);
	}

	setVisible(id: string, visible: boolean): void {
		this.updateVisibility([{ id, visible }]);
	}

	private updateVisibility(viewDescriptors: { id: string; visible: boolean }[]): void {
		// First: Update and remove the view descriptors which are asked to be hidden
		const viewDescriptorItemsToHide = coalesce(viewDescriptors.filter(({ visible }) => !visible)
			.map(({ id }) => this.findAndIgnoreIfNotFound(id)));
		const removed: IViewDescriptorRef[] = [];
		// A view that is not active, as its `when` clause is not satisfied, hides without being removed, and its state is stored here
		let hidInactive = false;
		for (const { viewDescriptorItem, visibleIndex } of viewDescriptorItemsToHide) {
			const wasVisibleWhenActive = this.isViewDescriptorVisibleWhenActive(viewDescriptorItem);
			if (this.updateViewDescriptorItemVisibility(viewDescriptorItem, false)) {
				removed.push({ viewDescriptor: viewDescriptorItem.viewDescriptor, index: visibleIndex });
			} else if (wasVisibleWhenActive && !this.isViewDescriptorVisibleWhenActive(viewDescriptorItem)) {
				hidInactive = true;
			}
		}
		if (removed.length) {
			this.broadCastRemovedVisibleViewDescriptors(removed);
		} else if (hidInactive) {
			this.updateState(`Hid views that are not active in ${this.viewContainer.id}`);
		}

		// Second: Update and add the view descriptors which are asked to be shown
		const added: IAddedViewDescriptorRef[] = [];
		for (const { id, visible } of viewDescriptors) {
			if (!visible) {
				continue;
			}
			const foundViewDescriptor = this.findAndIgnoreIfNotFound(id);
			if (!foundViewDescriptor) {
				continue;
			}
			const { viewDescriptorItem, visibleIndex } = foundViewDescriptor;
			if (this.updateViewDescriptorItemVisibility(viewDescriptorItem, true)) {
				added.push({ index: visibleIndex, viewDescriptor: viewDescriptorItem.viewDescriptor, size: viewDescriptorItem.state.size, collapsed: !!viewDescriptorItem.state.collapsed });
			}
		}
		if (added.length) {
			this.broadCastAddedVisibleViewDescriptors(added);
		}
	}

	private updateViewDescriptorItemVisibility(viewDescriptorItem: IViewDescriptorItem, visible: boolean): boolean {
		if (!viewDescriptorItem.viewDescriptor.canToggleVisibility) {
			return false;
		}
		if (this.isViewDescriptorVisibleWhenActive(viewDescriptorItem) === visible) {
			return false;
		}
		const wasVisible = this.isViewDescriptorVisible(viewDescriptorItem);

		// update visibility
		if (viewDescriptorItem.viewDescriptor.workspace) {
			viewDescriptorItem.state.visibleWorkspace = visible;
		} else {
			viewDescriptorItem.state.visibleGlobal = visible;
			if (visible) {
				this.logger.value.trace(`Showing view ${viewDescriptorItem.viewDescriptor.id} in the container ${this.viewContainer.id}`);
			}
		}

		// return `true` only if visibility is changed, which it is not for a view that is not active, as its `when` clause is not satisfied
		return this.isViewDescriptorVisible(viewDescriptorItem) !== wasVisible;
	}

	isCollapsed(id: string): boolean {
		return !!this.find(id).viewDescriptorItem.state.collapsed;
	}

	setCollapsed(id: string, collapsed: boolean): void {
		const { viewDescriptorItem } = this.find(id);
		if (viewDescriptorItem.state.collapsed !== collapsed) {
			viewDescriptorItem.state.collapsed = collapsed;
		}
		if (!this.applyingStoredStates) {
			this.viewDescriptorsState.updateState(this.allViewDescriptors);
		}
	}

	getSize(id: string): number | undefined {
		return this.find(id).viewDescriptorItem.state.size;
	}

	setSizes(newSizes: readonly { id: string; size: number }[]): void {
		for (const { id, size } of newSizes) {
			const { viewDescriptorItem } = this.find(id);
			if (viewDescriptorItem.state.size !== size) {
				viewDescriptorItem.state.size = size;
			}
		}
		this.viewDescriptorsState.updateState(this.allViewDescriptors);
	}

	move(from: string, to: string): void {
		const fromIndex = this.viewDescriptorItems.findIndex(v => v.viewDescriptor.id === from);
		const toIndex = this.viewDescriptorItems.findIndex(v => v.viewDescriptor.id === to);

		const fromViewDescriptor = this.viewDescriptorItems[fromIndex];
		const toViewDescriptor = this.viewDescriptorItems[toIndex];

		move(this.viewDescriptorItems, fromIndex, toIndex);

		for (let index = 0; index < this.viewDescriptorItems.length; index++) {
			this.viewDescriptorItems[index].state.order = index;
		}

		this.broadCastMovedViewDescriptors({ index: fromIndex, viewDescriptor: fromViewDescriptor.viewDescriptor }, { index: toIndex, viewDescriptor: toViewDescriptor.viewDescriptor });
	}

	add(addedViewDescriptorStates: IAddedViewDescriptorState[]): void {
		const addedItems: IViewDescriptorItem[] = [];
		for (const addedViewDescriptorState of addedViewDescriptorStates) {
			const viewDescriptor = addedViewDescriptorState.viewDescriptor;

			if (viewDescriptor.when) {
				for (const key of viewDescriptor.when.keys()) {
					this.contextKeys.add(key);
				}
			}

			let state = this.viewDescriptorsState.get(viewDescriptor.id);
			if (state) {
				// set defaults if not set
				if (viewDescriptor.workspace) {
					state.visibleWorkspace = isUndefinedOrNull(addedViewDescriptorState.visible) ? (isUndefinedOrNull(state.visibleWorkspace) ? !viewDescriptor.hideByDefault : state.visibleWorkspace) : addedViewDescriptorState.visible;
				} else {
					const isVisible = state.visibleGlobal;
					state.visibleGlobal = isUndefinedOrNull(addedViewDescriptorState.visible) ? (isUndefinedOrNull(state.visibleGlobal) ? !viewDescriptor.hideByDefault : state.visibleGlobal) : addedViewDescriptorState.visible;
					if (state.visibleGlobal && !isVisible) {
						this.logger.value.trace(`Added view ${viewDescriptor.id} in the container ${this.viewContainer.id} and showing it.`, `${isVisible}`, `${viewDescriptor.hideByDefault}`, `${addedViewDescriptorState.visible}`);
					}
				}
				state.collapsed = isUndefinedOrNull(addedViewDescriptorState.collapsed) ? (isUndefinedOrNull(state.collapsed) ? !!viewDescriptor.collapsed : state.collapsed) : addedViewDescriptorState.collapsed;
			} else {
				state = {
					active: false,
					visibleGlobal: isUndefinedOrNull(addedViewDescriptorState.visible) ? !viewDescriptor.hideByDefault : addedViewDescriptorState.visible,
					visibleWorkspace: isUndefinedOrNull(addedViewDescriptorState.visible) ? !viewDescriptor.hideByDefault : addedViewDescriptorState.visible,
					collapsed: isUndefinedOrNull(addedViewDescriptorState.collapsed) ? !!viewDescriptor.collapsed : addedViewDescriptorState.collapsed,
				};
			}
			this.viewDescriptorsState.set(viewDescriptor.id, state);
			state.active = this.contextKeyService.contextMatchesRules(viewDescriptor.when);
			addedItems.push({ viewDescriptor, state, added: this.addedViewDescriptors++ });
		}
		this.viewDescriptorItems.push(...addedItems);
		this.viewDescriptorItems.sort(this.compareViewDescriptors.bind(this));
		this._onDidChangeAllViewDescriptors.fire({ added: addedItems.map(({ viewDescriptor }) => viewDescriptor), removed: [] });

		const addedActiveItems: { viewDescriptorItem: IViewDescriptorItem; visible: boolean }[] = [];
		for (const viewDescriptorItem of addedItems) {
			if (viewDescriptorItem.state.active) {
				addedActiveItems.push({ viewDescriptorItem, visible: this.isViewDescriptorVisible(viewDescriptorItem) });
			}
		}
		if (addedActiveItems.length) {
			this._onDidChangeActiveViewDescriptors.fire(({ added: addedActiveItems.map(({ viewDescriptorItem }) => viewDescriptorItem.viewDescriptor), removed: [] }));
		}

		const addedVisibleDescriptors: IAddedViewDescriptorRef[] = [];
		for (const { viewDescriptorItem, visible } of addedActiveItems) {
			if (visible && this.isViewDescriptorVisible(viewDescriptorItem)) {
				const { visibleIndex } = this.find(viewDescriptorItem.viewDescriptor.id);
				addedVisibleDescriptors.push({ index: visibleIndex, viewDescriptor: viewDescriptorItem.viewDescriptor, size: viewDescriptorItem.state.size, collapsed: !!viewDescriptorItem.state.collapsed });
			}
		}
		this.broadCastAddedVisibleViewDescriptors(addedVisibleDescriptors);

		// Views added hidden on purpose, such as moved views the user hid, are not broadcast, so store their state here
		if (!addedVisibleDescriptors.length && addedViewDescriptorStates.some(({ visible }) => visible === false)) {
			this.updateState(`Added hidden views:${addedItems.map(({ viewDescriptor }) => viewDescriptor.id).join(',')} in ${this.viewContainer.id}`);
		}
	}

	remove(viewDescriptors: IViewDescriptor[]): void {
		const removed: IViewDescriptor[] = [];
		const removedItems: IViewDescriptorItem[] = [];
		const removedActiveDescriptors: IViewDescriptor[] = [];
		const removedVisibleDescriptors: IViewDescriptorRef[] = [];

		for (const viewDescriptor of viewDescriptors) {
			if (viewDescriptor.when) {
				for (const key of viewDescriptor.when.keys()) {
					this.contextKeys.delete(key);
				}
			}
			const index = this.viewDescriptorItems.findIndex(i => i.viewDescriptor.id === viewDescriptor.id);
			if (index !== -1) {
				removed.push(viewDescriptor);
				const viewDescriptorItem = this.viewDescriptorItems[index];
				if (viewDescriptorItem.state.active) {
					removedActiveDescriptors.push(viewDescriptorItem.viewDescriptor);
				}
				if (this.isViewDescriptorVisible(viewDescriptorItem)) {
					const { visibleIndex } = this.find(viewDescriptorItem.viewDescriptor.id);
					removedVisibleDescriptors.push({ index: visibleIndex, viewDescriptor: viewDescriptorItem.viewDescriptor });
				}
				removedItems.push(viewDescriptorItem);
			}
		}

		// update state
		removedItems.forEach(item => this.viewDescriptorItems.splice(this.viewDescriptorItems.indexOf(item), 1));

		this.broadCastRemovedVisibleViewDescriptors(removedVisibleDescriptors);
		if (removedActiveDescriptors.length) {
			this._onDidChangeActiveViewDescriptors.fire(({ added: [], removed: removedActiveDescriptors }));
		}
		if (removed.length) {
			this._onDidChangeAllViewDescriptors.fire({ added: [], removed });
		}
	}

	private onDidChangeContext(): void {
		const addedActiveItems: { item: IViewDescriptorItem; visibleWhenActive: boolean }[] = [];
		const removedActiveItems: IViewDescriptorItem[] = [];

		for (const item of this.viewDescriptorItems) {
			const wasActive = item.state.active;
			const isActive = this.contextKeyService.contextMatchesRules(item.viewDescriptor.when);
			if (wasActive !== isActive) {
				if (isActive) {
					addedActiveItems.push({ item, visibleWhenActive: this.isViewDescriptorVisibleWhenActive(item) });
				} else {
					removedActiveItems.push(item);
				}
			}
		}

		const removedVisibleDescriptors: IViewDescriptorRef[] = [];
		for (const item of removedActiveItems) {
			if (this.isViewDescriptorVisible(item)) {
				const { visibleIndex } = this.find(item.viewDescriptor.id);
				removedVisibleDescriptors.push({ index: visibleIndex, viewDescriptor: item.viewDescriptor });
			}
		}

		// Update the State
		removedActiveItems.forEach(item => item.state.active = false);
		addedActiveItems.forEach(({ item }) => item.state.active = true);

		this.broadCastRemovedVisibleViewDescriptors(removedVisibleDescriptors);

		if (addedActiveItems.length || removedActiveItems.length) {
			this._onDidChangeActiveViewDescriptors.fire(({ added: addedActiveItems.map(({ item }) => item.viewDescriptor), removed: removedActiveItems.map(item => item.viewDescriptor) }));
		}

		const addedVisibleDescriptors: IAddedViewDescriptorRef[] = [];
		for (const { item, visibleWhenActive } of addedActiveItems) {
			if (visibleWhenActive && this.isViewDescriptorVisible(item)) {
				const { visibleIndex } = this.find(item.viewDescriptor.id);
				addedVisibleDescriptors.push({ index: visibleIndex, viewDescriptor: item.viewDescriptor, size: item.state.size, collapsed: !!item.state.collapsed });
			}
		}
		this.broadCastAddedVisibleViewDescriptors(addedVisibleDescriptors);
	}

	private broadCastAddedVisibleViewDescriptors(added: IAddedViewDescriptorRef[]): void {
		if (added.length) {
			this._onDidAddVisibleViewDescriptors.fire(added.sort((a, b) => a.index - b.index));
			this.updateState(`Added views:${added.map(v => v.viewDescriptor.id).join(',')} in ${this.viewContainer.id}`);
		}
	}

	private broadCastRemovedVisibleViewDescriptors(removed: IViewDescriptorRef[]): void {
		if (removed.length) {
			this._onDidRemoveVisibleViewDescriptors.fire(removed.sort((a, b) => b.index - a.index));
			this.updateState(`Removed views:${removed.map(v => v.viewDescriptor.id).join(',')} from ${this.viewContainer.id}`);
		}
	}

	private broadCastMovedViewDescriptors(from: IViewDescriptorRef, to: IViewDescriptorRef): void {
		this._onDidMoveVisibleViewDescriptors.fire({ from, to });
		this.updateState(`Moved view ${from.viewDescriptor.id} to ${to.viewDescriptor.id} in ${this.viewContainer.id}`);
	}

	private updateState(reason: string): void {
		this.logger.value.trace(reason);
		if (!this.applyingStoredStates) {
			this.viewDescriptorsState.updateState(this.allViewDescriptors);
		}
		this.updateContainerInfo();
	}

	/**
	 * Applies the state of the views as the window's own state changes, such as when it switches named layouts: whether each view is
	 * visible, also the order of the views, unlike as another window changes the state that the window shares, and whether each view is
	 * collapsed and its size. A view that the state does not have gets its defaults. The state is not stored again, as it is what is stored.
	 */
	private applyStoredStates(states: ReadonlyMap<string, IViewDescriptorState>): void {
		this.applyingStoredStates = true;
		try {
			this.viewDescriptorsState.setOtherStates(states, id => this.viewDescriptorItems.some(({ viewDescriptor }) => viewDescriptor.id === id));
			const getStoredState = (viewDescriptor: IViewDescriptor): IViewDescriptorState => states.get(viewDescriptor.id)
				?? { active: false, visibleGlobal: !viewDescriptor.hideByDefault, visibleWorkspace: !viewDescriptor.hideByDefault, collapsed: !!viewDescriptor.collapsed };
			// A view whose stored state does not have whether it is visible, as it has the state of the other scope only, such as a view per
			// workspace that the workspace never stored, gets its default, as when it is registered
			const isStoredVisible = (viewDescriptor: IViewDescriptor): boolean => {
				const storedState = getStoredState(viewDescriptor);
				return (viewDescriptor.workspace ? storedState.visibleWorkspace : storedState.visibleGlobal) ?? !viewDescriptor.hideByDefault;
			};
			const applyCollapsedAndSize = () => {
				for (const { viewDescriptor, state } of this.viewDescriptorItems) {
					const storedState = getStoredState(viewDescriptor);
					state.size = storedState.size;
					state.collapsed = isUndefinedOrNull(storedState.collapsed) ? !!viewDescriptor.collapsed : storedState.collapsed;
				}
			};

			// Views hide at their index in the order that the view container shows
			this.updateVisibility(this.viewDescriptorItems.filter(({ viewDescriptor }) => isStoredVisible(viewDescriptor) === false).map(({ viewDescriptor }) => ({ id: viewDescriptor.id, visible: false })));

			for (const { viewDescriptor, state } of this.viewDescriptorItems) {
				state.order = getStoredState(viewDescriptor).order;
			}
			applyCollapsedAndSize();
			this.viewDescriptorItems.sort(this.compareViewDescriptors.bind(this));

			// Views show in the new order, at their index in it
			this.updateVisibility(this.viewDescriptorItems.filter(({ viewDescriptor }) => isStoredVisible(viewDescriptor) === true).map(({ viewDescriptor }) => ({ id: viewDescriptor.id, visible: true })));

			// What a view pane container restores of views as others hide and show, such as the collapsed state of a view that it merged, yields to the stored state
			applyCollapsedAndSize();
			this.updateContainerInfo();
			// Also when the views have the state that applies: what a view pane container shows of them can differ, such as a pane that it
			// merged, which it shows expanded, and collapses again as other views show, unless the state that applies has its view expanded
			this._onDidChangeVisibleViewDescriptorStates.fire();
		} finally {
			this.applyingStoredStates = false;
		}
	}

	private isViewDescriptorVisible(viewDescriptorItem: IViewDescriptorItem): boolean {
		if (!viewDescriptorItem.state.active) {
			return false;
		}
		return this.isViewDescriptorVisibleWhenActive(viewDescriptorItem);
	}

	private isViewDescriptorVisibleWhenActive(viewDescriptorItem: IViewDescriptorItem): boolean {
		if (viewDescriptorItem.viewDescriptor.workspace) {
			return !!viewDescriptorItem.state.visibleWorkspace;
		}
		return !!viewDescriptorItem.state.visibleGlobal;
	}

	private find(id: string): { index: number; visibleIndex: number; viewDescriptorItem: IViewDescriptorItem } {
		const result = this.findAndIgnoreIfNotFound(id);
		if (result) {
			return result;
		}
		throw new Error(`view descriptor ${id} not found`);
	}

	private findAndIgnoreIfNotFound(id: string): { index: number; visibleIndex: number; viewDescriptorItem: IViewDescriptorItem } | undefined {
		for (let i = 0, visibleIndex = 0; i < this.viewDescriptorItems.length; i++) {
			const viewDescriptorItem = this.viewDescriptorItems[i];
			if (viewDescriptorItem.viewDescriptor.id === id) {
				return { index: i, visibleIndex, viewDescriptorItem: viewDescriptorItem };
			}
			if (this.isViewDescriptorVisible(viewDescriptorItem)) {
				visibleIndex++;
			}
		}
		return undefined;
	}

	private compareViewDescriptors(a: IViewDescriptorItem, b: IViewDescriptorItem): number {
		if (a.viewDescriptor.id === b.viewDescriptor.id) {
			return 0;
		}

		return (this.getViewOrder(a) - this.getViewOrder(b)) || this.getGroupOrderResult(a.viewDescriptor, b.viewDescriptor) || (a.added - b.added);
	}

	private getViewOrder(viewDescriptorItem: IViewDescriptorItem): number {
		const viewOrder = typeof viewDescriptorItem.state.order === 'number' ? viewDescriptorItem.state.order : viewDescriptorItem.viewDescriptor.order;
		return typeof viewOrder === 'number' ? viewOrder : Number.MAX_VALUE;
	}

	private getGroupOrderResult(a: IViewDescriptor, b: IViewDescriptor) {
		if (!a.group || !b.group) {
			return 0;
		}

		if (a.group === b.group) {
			return 0;
		}

		return a.group < b.group ? -1 : 1;
	}
}
