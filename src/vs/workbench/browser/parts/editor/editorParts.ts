/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { EditorGroupLayout, GroupActivationReason, GroupDirection, GroupLocation, GroupOrientation, GroupsArrangement, GroupsOrder, IAuxiliaryEditorPart, IEditorGroupContextKeyProvider, IEditorDropTargetDelegate, IEditorGroupsService, IEditorSideGroup, IEditorWorkingSet, IFindGroupScope, IMergeGroupOptions, IEditorWorkingSetOptions, IEditorWorkingSetScopeOptions, IEditorPart, IModalEditorPart, IEditorGroupActivationEvent, ICreateEditorPartOptions, IContentPart, IResolvedEditorWorkingSet, getWindowMainPart } from '../../../services/editor/common/editorGroupsService.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { EditorCloseContext, EditorsOrder, GroupIdentifier, IEditorPartOptions } from '../../../common/editor.js';
import { ISerializedNode } from '../../../../base/browser/ui/grid/gridview.js';
import { EditorGroupModel, isSerializedEditorGroupModel } from '../../../common/editor/editorGroupModel.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { deepClone } from '../../../../base/common/objects.js';
import { EditorPart, IEditorPartUIState, MainEditorPart } from './editorPart.js';
import { IEditorGroupView, IEditorPartsView } from './editor.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { distinct } from '../../../../base/common/arrays.js';
import { AuxiliaryEditorPart, AuxiliaryEditorPartImpl, IAuxiliaryEditorPartOpenOptions } from './auxiliaryEditorPart.js';
import { ModalEditorPart } from './modalEditorPart.js';
import { ContentPart } from './contentPart.js';
import { PART_GRID_CLASS } from './partGridClass.js';
import { MultiWindowParts } from '../../part.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { IStorageService, IStorageValueChangeEvent, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IAuxiliaryWindowService } from '../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ContextKeyValue, IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { addDisposableListener, EventType, getActiveElement, getWindow, getWindowById, IDimension, isAncestor, isAncestorOfActiveElement, isHTMLElement, onDidChangeFallbackActiveWindow } from '../../../../base/browser/dom.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { DeepPartial } from '../../../../base/common/types.js';
import { IStatusbarService } from '../../../services/statusbar/browser/statusbar.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IModalEditorPartOptions } from '../../../../platform/editor/common/editor.js';
import { EditorPartModalVisibleContext } from '../../../common/contextkeys.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorTransferVeto, showEditorTransferVeto } from './editorTransferVeto.js';

function isInPartGrid(element: Element | null): boolean {
	return !!element?.closest(`.${PART_GRID_CLASS}`);
}

interface IEditorPartsUIState {
	readonly auxiliary: IAuxiliaryEditorPartState[];
	readonly mru: number[];
	// main state is managed by the main part
}

interface IAuxiliaryEditorPartState extends IAuxiliaryEditorPartOpenOptions {
	readonly state: IEditorPartUIState;
}

interface IEditorWorkingSetState extends IEditorWorkingSet {
	readonly main: IEditorPartUIState;
	readonly auxiliary?: IEditorPartsUIState;
}

interface IModalEditorPartState {
	readonly maximized: boolean;
	readonly size?: { readonly width: number; readonly height: number };
	readonly position?: { readonly left: number; readonly top: number };
	readonly sidebarWidth?: number;
	readonly sidebarHidden?: boolean;
}

interface IEditorPartsMemento {
	'editorparts.state'?: IEditorPartsUIState;
	'editorparts.modalState'?: IModalEditorPartState;
}

export class EditorParts extends MultiWindowParts<EditorPart, IEditorPartsMemento> implements IEditorGroupsService, IEditorPartsView {

	declare readonly _serviceBrand: undefined;

	readonly mainPart: MainEditorPart;
	private readonly modalEditorVisibleContext: IContextKey<boolean>;

	// Most recently active parts across all windows. Multiple parts can
	// share the same window (e.g. main part and modal part both live in
	// the main window) so this list also acts as a per-window MRU when
	// filtered by document. See `getMostRecentlyActivePartByDocument`.
	private mostRecentActiveParts: EditorPart[];

	constructor(
		@IInstantiationService protected readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@IThemeService themeService: IThemeService,
		@IAuxiliaryWindowService private readonly auxiliaryWindowService: IAuxiliaryWindowService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@IDialogService private readonly dialogService: IDialogService
	) {
		super('workbench.editorParts', themeService, storageService);

		this._register(this.onDidChangeActiveGroup(group => this.lastActiveGroup = group));
		this.modalEditorVisibleContext = EditorPartModalVisibleContext.bindTo(this.contextKeyService);

		this.editorWorkingSets = (() => {
			const workingSetsRaw = this.storageService.get(EditorParts.EDITOR_WORKING_SETS_STORAGE_KEY, StorageScope.WORKSPACE);
			if (workingSetsRaw) {
				return JSON.parse(workingSetsRaw);
			}

			return [];
		})();

		const modalState = this.profileMemento[EditorParts.MODAL_EDITOR_STATE_STORAGE_KEY];
		if (modalState) {
			this.modalEditorMaximized = modalState.maximized;
			this.modalEditorSize = modalState.size;
			this.modalEditorPosition = modalState.position;
			this.modalEditorSidebarWidth = modalState.sidebarWidth;
			this.modalEditorSidebarHidden = modalState.sidebarHidden;
		}

		this.mainPart = this._register(this.createMainEditorPart());
		this._register(this.registerPart(this.mainPart));

		this.mostRecentActiveParts = [this.mainPart];

		this.restoreParts();
		this.registerListeners();
	}

	private registerListeners(): void {
		this._register(this.onDidChangeMementoValue(StorageScope.WORKSPACE, this._store)(e => this.onDidChangeMementoState(e)));
		this.whenReady.then(() => this.registerGroupsContextKeyListeners());

		// Without focus in any window, the active window and with it
		// the active group can change without a part getting focus
		this._register(onDidChangeFallbackActiveWindow(() => {
			if (this._parts.size > 1) {
				this._onDidActiveGroupChange.fire(this.activeGroup);
			}
		}));
	}

	protected createMainEditorPart(): MainEditorPart {
		return this.instantiationService.createInstance(MainEditorPart, this);
	}

	//#region Scoped Instantiation Services

	private readonly mapPartToInstantiationService = new Map<IEditorPart, IInstantiationService>();
	private modalPartInstantiationService: IInstantiationService | undefined;

	getScopedInstantiationService(part: IEditorPart): IInstantiationService {

		// Main Part
		if (part === this.mainPart) {
			let mainPartInstantiationService = this.mapPartToInstantiationService.get(part);
			if (!mainPartInstantiationService) {
				mainPartInstantiationService = this.instantiationService.invokeFunction(accessor => {
					const editorService = accessor.get(IEditorService);
					const statusbarService = accessor.get(IStatusbarService);

					const mainPartInstantiationService = this._register(this.mainPart.scopedInstantiationService.createChild(new ServiceCollection(
						[IEditorService, editorService.createScoped(this.mainPart, this._store)],
						[IStatusbarService, statusbarService.createScoped(statusbarService, this._store)]
					)));
					this.mapPartToInstantiationService.set(part, mainPartInstantiationService);

					return mainPartInstantiationService;
				});
			}

			return mainPartInstantiationService;
		}

		// Modal Part (if opened)
		if (part === this.modalEditorPart && this.modalPartInstantiationService) {
			return this.modalPartInstantiationService;
		}

		// Each part has its own scoped instantiation service. A part that has none
		// (yet) falls back to the one of another part in the same window.
		const scopedInstantiationService = this.mapPartToInstantiationService.get(part) ?? Array.from(this.mapPartToInstantiationService).find(([candidate]) => candidate.windowId === part.windowId)?.[1];

		return scopedInstantiationService ?? this.instantiationService;
	}

	//#endregion

	//#region Auxiliary Editor Parts

	private readonly _onDidCreateAuxiliaryEditorPart = this._register(new Emitter<IAuxiliaryEditorPart>());
	readonly onDidCreateAuxiliaryEditorPart = this._onDidCreateAuxiliaryEditorPart.event;

	async createAuxiliaryEditorPart(options?: IAuxiliaryEditorPartOpenOptions): Promise<IAuxiliaryEditorPart> {
		const { part, instantiationService, disposables } = await this.instantiationService.createInstance(AuxiliaryEditorPart, this).create(this.getGroupsLabel(this.persistableParts.length), options);

		// Keep instantiation service
		this.mapPartToInstantiationService.set(part, instantiationService);
		disposables.add(toDisposable(() => this.mapPartToInstantiationService.delete(part)));

		// Events
		this._onDidAddGroup.fire(part.activeGroup);

		this._onDidCreateAuxiliaryEditorPart.fire(part);

		return part;
	}

	//#endregion

	//#region Content Parts

	getWindowMainPart(windowId: number): EditorPart {
		return getWindowMainPart(this, windowId) as EditorPart;
	}

	createEditorPart(options: ICreateEditorPartOptions): IContentPart {
		const disposables = new DisposableStore();
		const container = options.container as HTMLElement;

		// The instantiation service of the part's services is disposed after the part, as disposing it disposes the scoped
		// instantiation services of the part and its groups, which the part and what it shows use while they dispose.
		const servicesDisposables = new DisposableStore();
		// A collection of the part's own: the instantiation service adds itself to it, which in the collection of the caller,
		// such as shared by several parts, would make it the one of all that use that collection, beyond this part's life.
		const instantiationService = options.services ? servicesDisposables.add(this.instantiationService.createChild(options.services.clone())) : this.instantiationService;
		const part = instantiationService.createInstance(ContentPart, getWindow(container).vscodeWindowId, this, options);
		const registration = disposables.add(this.registerPart(part));
		disposables.add(part);
		part.create(container);

		// Keep instantiation service
		const scopedInstantiationService = this.instantiationService.invokeFunction(accessor => disposables.add(part.scopedInstantiationService.createChild(new ServiceCollection(
			[IEditorService, accessor.get(IEditorService).createScoped(part, disposables)]
		))));
		this.mapPartToInstantiationService.set(part, scopedInstantiationService);
		disposables.add(toDisposable(() => this.mapPartToInstantiationService.delete(part)));
		disposables.add(servicesDisposables);

		// Release the part on shutdown, also when its owner did not close it
		disposables.add(Event.once(this.lifecycleService.onDidShutdown)(() => disposables.dispose()));

		// Release the part once its owner closed it: it leaves the parts first,
		// then its groups are announced as removed, as those of a closing
		// auxiliary window are, so that nothing sees a part without groups
		disposables.add(Event.once(part.onDidRelease)(() => {
			const groups = part.getGroups(GroupsOrder.CREATION_TIME);
			registration.dispose();
			for (const group of groups) {
				this._onDidRemoveGroup.fire(group);
			}
			disposables.dispose();
		}));

		// Events
		for (const group of part.getGroups(GroupsOrder.CREATION_TIME)) {
			this._onDidAddGroup.fire(group);
		}

		return part;
	}

	//#endregion

	//#region Modal Editor Part

	private modalEditorPart: IModalEditorPart | undefined;
	get activeModalEditorPart(): IModalEditorPart | undefined { return this.modalEditorPart; }

	private modalEditorMaximized = false;
	private modalEditorSize: IDimension | undefined;
	private modalEditorPosition: { readonly left: number; readonly top: number } | undefined;
	private modalEditorSidebarWidth: number | undefined;
	private modalEditorSidebarHidden: boolean | undefined;

	// Tracks an in-flight creation so concurrent callers await and reuse the
	// same singleton instance instead of each racing to create their own.
	private modalEditorPartCreatePromise: Promise<IModalEditorPart> | undefined;

	async createModalEditorPart(options?: IModalEditorPartOptions): Promise<IModalEditorPart> {

		// Reuse existing modal editor part if it exists
		if (this.modalEditorPart) {
			this.modalEditorPart.updateOptions(options);

			return this.modalEditorPart;
		}

		// Another creation is already in flight: await it instead of starting
		// a second one, then apply this call's options to the shared instance
		if (this.modalEditorPartCreatePromise) {
			const part = await this.modalEditorPartCreatePromise;
			part.updateOptions(options);

			return part;
		}

		const createPromise = this.doCreateModalEditorPart(options).finally(() => {
			this.modalEditorPartCreatePromise = undefined;
		});
		this.modalEditorPartCreatePromise = createPromise;

		return createPromise;
	}

	private async doCreateModalEditorPart(options: IModalEditorPartOptions | undefined): Promise<IModalEditorPart> {
		this.modalEditorVisibleContext.set(true);
		let result;
		try {
			result = await this.instantiationService.createInstance(ModalEditorPart, this).create({
				...options,
				maximized: options?.maximized ?? this.modalEditorMaximized,
				size: options?.size ?? this.modalEditorSize,
				position: options?.position ?? this.modalEditorPosition,
				sidebar: options?.sidebar ? {
					...options.sidebar,
					sidebarWidth: options.sidebar.sidebarWidth ?? this.modalEditorSidebarWidth,
					sidebarHidden: options.sidebar.sidebarHidden ?? this.modalEditorSidebarHidden
				} : undefined
			});
		} catch (error) {
			this.modalEditorVisibleContext.set(false);
			throw error;
		}
		const { part, instantiationService, disposables } = result;

		// Keep instantiation service and reference to reuse
		this.modalEditorPart = part;
		this.modalPartInstantiationService = instantiationService;

		// Remember state on dispose to restore when opening next time
		disposables.add(toDisposable(() => {
			this.modalEditorMaximized = part.maximized;
			this.modalEditorSize = part.size;
			this.modalEditorPosition = part.position;
			if (part.hasSidebar) {
				this.modalEditorSidebarWidth = part.sidebarWidth;
				this.modalEditorSidebarHidden = part.sidebarHidden || undefined;
			}

			this.modalPartInstantiationService = undefined;
			this.modalEditorPart = undefined;
			this.modalEditorVisibleContext.set(false);
		}));

		// Events
		this._onDidAddGroup.fire(part.activeGroup);

		return part;
	}

	//#endregion

	//#region Registration

	private readonly partListeners = this._register(new DisposableMap<EditorPart>());
	private readonly windowFocusListeners = this._register(new DisposableMap<number /* window ID */>());

	override registerPart(part: EditorPart): IDisposable {
		const disposables = new DisposableStore();
		this.partListeners.set(part, disposables);
		disposables.add(super.registerPart(part));

		this.registerEditorPartListeners(part, disposables);
		this.registerWindowFocusListener(part.windowId);

		return toDisposable(() => this.partListeners.deleteAndDispose(part));
	}

	protected override unregisterPart(part: EditorPart): void {
		super.unregisterPart(part);

		if (!this.parts.some(candidate => candidate.windowId === part.windowId)) {
			this.windowFocusListeners.deleteAndDispose(part.windowId);
		}

		// Notify all parts about a groups label change
		// given it is computed based on the index

		this.persistableParts.forEach((part, index) => {
			if (part === this.mainPart) {
				return;
			}

			part.notifyGroupsLabelChange(this.getGroupsLabel(index));
		});
	}

	private registerEditorPartListeners(part: EditorPart, disposables: DisposableStore): void {
		disposables.add(part.onDidFocus(() => {
			this.doUpdateMostRecentActive(part, true);

			if (this._parts.size > 1) {
				// Either main or auxiliary editor part got focus
				// which we have to treat as a group change event.
				this._onDidActiveGroupChange.fire(this.activeGroup);
			}
		}));
		disposables.add(toDisposable(() => {
			this.doUpdateMostRecentActive(part);

			if (this.lastActiveGroup?.groupsView === part) {
				this.lastActiveGroup = undefined;
			}

			if (part.windowId !== mainWindow.vscodeWindowId || part.isTransient) {
				// An auxiliary editor part or a part owned by someone else is
				// closing which we have to treat as group change event for the
				// next editor part that becomes active.
				// Refs: https://github.com/microsoft/vscode/issues/257058
				this._onDidActiveGroupChange.fire(this.activeGroup);
			}
		}));

		disposables.add(part.onDidChangeActiveGroup(group => this._onDidActiveGroupChange.fire(group)));

		disposables.add(part.onDidAddGroup(group => this._onDidAddGroup.fire(group)));
		disposables.add(part.onDidRemoveGroup(group => this._onDidRemoveGroup.fire(group)));
		disposables.add(part.onDidMoveGroup(group => this._onDidMoveGroup.fire(group)));
		disposables.add(part.onDidActivateGroup(e => {
			// A part-close activation means a modal or auxiliary editor part is
			// closing and another part is being made the active one. Update our
			// MRU eagerly here so that downstream queries during the close flow
			// (e.g. `getPartByDocument` triggered by `onDidRemoveGroup` from the
			// closing part) see the new active part instead of the closing one
			// which has not yet been unregistered.
			if (e.reason === GroupActivationReason.PART_CLOSE) {
				this.doUpdateMostRecentActive(part, true);
			}

			this._onDidActivateGroup.fire(e);
		}));
		disposables.add(part.onDidChangeGroupMaximized(maximized => this._onDidChangeGroupMaximized.fire(maximized)));

		disposables.add(part.onDidChangeGroupIndex(group => this._onDidChangeGroupIndex.fire(group)));
		disposables.add(part.onDidChangeGroupLocked(group => this._onDidChangeGroupLocked.fire(group)));
	}

	/**
	 * Focus moving out of a part to elsewhere in the grid of the parts of a
	 * window, such as its title row, changes the active group of the window
	 * to its main part: announce it as for focus moving into a part. Focus
	 * arriving in a window outside its parts, from another window, changes
	 * the active group to that of the window: announce that too.
	 */
	private registerWindowFocusListener(windowId: number): void {
		const targetWindow = getWindowById(windowId)?.window;
		if (targetWindow && !this.windowFocusListeners.has(windowId)) {
			this.windowFocusListeners.set(windowId, addDisposableListener(targetWindow.document, EventType.FOCUS_IN, e => this.onDidFocusInWindow(targetWindow.document, e)));
		}
	}

	private lastActiveGroup: IEditorGroupView | undefined;

	private onDidFocusInWindow(document: Document, e: FocusEvent): void {
		if (!isHTMLElement(e.target)) {
			return;
		}

		const target = e.target;
		const documentParts = this.parts.filter(part => part.element?.ownerDocument === document && (part as IEditorPart) !== this.modalEditorPart);
		if (documentParts.some(part => { const container = part.getContainer(); return !!container && isAncestor(target, container); })) {
			return; // focus moving into a part is announced by the part
		}

		const activeGroup = this.activeGroup;
		if (activeGroup === this.lastActiveGroup) {
			return;
		}

		// Focus arriving from another window, such as by a click outside the editors of
		// this window, changes the active group wherever it lands. Within a window,
		// only focus in the grid of its parts does, and focus in an overlay, such as
		// a quick input, keeps the active part.
		const fromOtherWindow = !!this.lastActiveGroup && activeGroup.windowId !== this.lastActiveGroup.windowId;
		if (!fromOtherWindow && (documentParts.length < 2 || !isInPartGrid(target))) {
			return;
		}

		this._onDidActiveGroupChange.fire(activeGroup);
	}

	private doUpdateMostRecentActive(part: EditorPart, makeMostRecentlyActive?: boolean): void {
		const index = this.mostRecentActiveParts.indexOf(part);

		// Remove from MRU list
		if (index !== -1) {
			this.mostRecentActiveParts.splice(index, 1);
		}

		// Add to front as needed
		if (makeMostRecentlyActive) {
			this.mostRecentActiveParts.unshift(part);
		}
	}

	/**
	 * Parts that take part in window state, working sets and labels. Transient parts
	 * are owned by someone else who is responsible for their lifecycle and state.
	 */
	private get persistableParts(): EditorPart[] {
		return this.parts.filter(part => !part.isTransient);
	}

	private getGroupsLabel(index: number): string {
		return localize('groupLabel', "Window {0}", index + 1);
	}

	//#endregion

	//#region Helpers

	protected override getPartByDocument(document: Document): EditorPart {
		// Multiple editor parts can share the same document, for example
		// the main part and a modal part both live in the main window.

		const documentParts = this.parts.filter(part => part.element?.ownerDocument === document);
		if (documentParts.length > 1) {

			// The closest part that contains the focused element
			const activeElement = getActiveElement();
			let focusedPart: EditorPart | undefined;
			let focusedContainer: HTMLElement | undefined;
			for (const part of documentParts) {
				const container = part.getContainer();
				if (container && isAncestor(activeElement, container) && (!focusedContainer || isAncestor(container, focusedContainer))) {
					focusedPart = part;
					focusedContainer = container;
				}
			}

			if (focusedPart) {
				return focusedPart;
			}

			// Focus elsewhere in the grid of the parts, such as in its title row:
			// the main part of the window, which is the first part created in it
			if (isInPartGrid(activeElement)) {
				return documentParts[0];
			}

			// Otherwise, such as with focus in a quick input or a dialog,
			// the part that was active last
			return this.mostRecentActiveParts.find(part => documentParts.includes(part)) ?? documentParts[0];
		}

		return super.getPartByDocument(document);
	}

	override getPart(group: IEditorGroupView | GroupIdentifier): EditorPart;
	override getPart(element: HTMLElement): EditorPart;
	override getPart(groupOrElement: IEditorGroupView | GroupIdentifier | HTMLElement): EditorPart {
		if (this._parts.size > 1) {
			if (isHTMLElement(groupOrElement)) {
				const element = groupOrElement;

				// Several parts can share a document, so prefer the closest part containing the element.
				// A part owned by someone else is also found by its own root, any other part by the
				// document as before.
				let closestPart: EditorPart | undefined;
				let closestContainer: HTMLElement | undefined;
				for (const part of this._parts) {
					const container = part.getContainer();
					if (!container || !isAncestor(element, container) || (container === element && !part.isTransient)) {
						continue;
					}

					if (!closestContainer || isAncestor(container, closestContainer)) {
						closestPart = part;
						closestContainer = container;
					}
				}

				if (closestPart) {
					return closestPart;
				}

				return this.getPartByDocument(element.ownerDocument);
			} else {
				const group = groupOrElement;

				let id: GroupIdentifier;
				if (typeof group === 'number') {
					id = group;
				} else {
					id = group.id;
				}

				for (const part of this._parts) {
					if (part.hasGroup(id)) {
						return part;
					}
				}
			}
		}

		return this.mainPart;
	}

	//#endregion

	//#region Lifecycle / State

	private static readonly EDITOR_PARTS_UI_STATE_STORAGE_KEY = 'editorparts.state';
	private static readonly MODAL_EDITOR_STATE_STORAGE_KEY = 'editorparts.modalState';

	private readonly workspaceMemento = this.getMemento(StorageScope.WORKSPACE, StorageTarget.USER);
	private readonly profileMemento = this.getMemento(StorageScope.PROFILE, StorageTarget.MACHINE);

	private _isReady = false;
	get isReady(): boolean { return this._isReady; }

	private readonly whenReadyPromise = new DeferredPromise<void>();
	readonly whenReady = this.whenReadyPromise.p;

	private readonly whenRestoredPromise = new DeferredPromise<void>();
	readonly whenRestored = this.whenRestoredPromise.p;

	private async restoreParts(): Promise<void> {

		// Join on the main part being ready to pick
		// the right moment to begin restoring.
		// The main part is automatically being created
		// as part of the overall startup process.
		await this.mainPart.whenReady;

		// Only attempt to restore auxiliary editor parts
		// when the main part did restore, unless a subclass opts in
		// to restoring floating auxiliary windows independently.
		if (this.shouldRestoreAuxiliaryParts()) {
			const state = this.loadState();
			if (state) {
				await this.restoreState(state);
			}
		}

		const mostRecentActivePart = this.mostRecentActiveParts.at(0);
		mostRecentActivePart?.activeGroup.focus();

		this._isReady = true;
		this.whenReadyPromise.complete();

		// Await restored
		await Promise.allSettled(this.parts.map(part => part.whenRestored));
		this.whenRestoredPromise.complete();
	}

	protected shouldRestoreAuxiliaryParts(): boolean {
		return this.mainPart.willRestoreState;
	}

	private loadState(): IEditorPartsUIState | undefined {
		return this.workspaceMemento[EditorParts.EDITOR_PARTS_UI_STATE_STORAGE_KEY];
	}

	protected override saveState(): void {
		const state = this.createState();
		if (state.auxiliary.length === 0) {
			delete this.workspaceMemento[EditorParts.EDITOR_PARTS_UI_STATE_STORAGE_KEY];
		} else {
			this.workspaceMemento[EditorParts.EDITOR_PARTS_UI_STATE_STORAGE_KEY] = state;
		}

		this.saveModalState();
	}

	private saveModalState(): void {

		// Also capture state from any currently open modal editor part
		if (this.modalEditorPart) {
			this.modalEditorMaximized = this.modalEditorPart.maximized;
			this.modalEditorSize = this.modalEditorPart.size;
			this.modalEditorPosition = this.modalEditorPart.position;
			if (this.modalEditorPart.hasSidebar) {
				this.modalEditorSidebarWidth = this.modalEditorPart.sidebarWidth;
				this.modalEditorSidebarHidden = this.modalEditorPart.sidebarHidden || undefined;
			}
		}

		// Only persist when there is meaningful state to restore.
		// When all values are at their defaults (not maximized, no
		// custom size or position), we delete the key to avoid
		// storing unnecessary data.
		if (this.modalEditorMaximized || this.modalEditorSize || this.modalEditorPosition || this.modalEditorSidebarWidth || this.modalEditorSidebarHidden) {
			this.profileMemento[EditorParts.MODAL_EDITOR_STATE_STORAGE_KEY] = {
				maximized: this.modalEditorMaximized,
				size: this.modalEditorSize ? { width: this.modalEditorSize.width, height: this.modalEditorSize.height } : undefined,
				position: this.modalEditorPosition,
				sidebarWidth: this.modalEditorSidebarWidth,
				sidebarHidden: this.modalEditorSidebarHidden,
			};
		} else {
			delete this.profileMemento[EditorParts.MODAL_EDITOR_STATE_STORAGE_KEY];
		}
	}

	private createState(): IEditorPartsUIState {
		return {
			auxiliary: this.persistableParts
				.map(part => ({ part, auxiliaryWindow: this.auxiliaryWindowService.getWindow(part.windowId) }))
				.filter(({ auxiliaryWindow }) => auxiliaryWindow !== undefined)
				.map(({ part, auxiliaryWindow }) => ({
					state: part.createState(),
					...auxiliaryWindow!.createState(),
					...(part instanceof AuxiliaryEditorPartImpl && part.compactAllowsSplit ? { compactAllowsSplit: true } : {})
				})),
			mru: this.mostRecentActiveParts.filter(part => !part.isTransient).map(part => this.persistableParts.indexOf(part))
		};
	}

	private async restoreState(state: IEditorPartsUIState): Promise<void> {
		if (state.auxiliary.length) {
			const auxiliaryEditorPartPromises: Promise<IAuxiliaryEditorPart>[] = [];

			// Create auxiliary editor parts
			for (const auxiliaryEditorPartState of state.auxiliary) {
				auxiliaryEditorPartPromises.push(this.createAuxiliaryEditorPart(auxiliaryEditorPartState));
			}

			// Await creation
			await Promise.allSettled(auxiliaryEditorPartPromises);

			// Update MRU list
			const persistableParts = this.persistableParts;
			const restoredParts = state.mru.length === persistableParts.length ? state.mru.map(index => persistableParts[index]) : [...persistableParts];

			// Transient parts keep their position relative to each other and to the
			// restored parts, so that restoring never makes them the most recent ones.
			const previousParts = this.mostRecentActiveParts;
			const mergedParts = previousParts.map(part => part.isTransient ? part : restoredParts.shift()).filter((part): part is EditorPart => !!part);
			this.mostRecentActiveParts = [...mergedParts, ...restoredParts];

			// Await ready
			await Promise.allSettled(this.parts.map(part => part.whenReady));
		}
	}

	get hasRestorableState(): boolean {
		return this.persistableParts.some(part => part.hasRestorableState);
	}

	private onDidChangeMementoState(e: IStorageValueChangeEvent): void {
		if (e.external && e.scope === StorageScope.WORKSPACE) {
			this.reloadMemento(e.scope);

			const state = this.loadState();
			if (state) {
				this.applyState(state);
			}
		}
	}

	private async applyState(state: IEditorPartsUIState | 'empty', options?: IEditorWorkingSetOptions): Promise<boolean> {
		const mainWindowOnly = options?.scope === 'mainWindow';

		// Before closing windows, try to close as many editors as
		// possible, but skip over those that would trigger a dialog
		// (for example when being dirty). This is to be able to have
		// them merge into the main part.

		const closeContext = options?.switchesEditors ? EditorCloseContext.SWITCH : undefined;
		for (const part of this.parts) {
			if (part === this.mainPart || part.isTransient) {
				continue; // main part takes care on its own and transient parts are managed by their owner
			}
			if (mainWindowOnly && part.windowId !== mainWindow.vscodeWindowId) {
				continue; // leave floating auxiliary windows untouched while still closing main-window modals
			}

			for (const group of part.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE)) {
				await group.closeAllEditors({ excludeConfirming: true, force: true, context: closeContext });
			}

			const closed = (part as unknown as IAuxiliaryEditorPart).close({ preserveFocus: options?.preserveFocus, closeContext }); // will move remaining editors to main part
			if (!closed) {
				return false; // this indicates that closing was vetoed
			}
		}

		// Restore auxiliary state unless we are in an empty state or scoped to the main window
		if (!mainWindowOnly && state !== 'empty') {
			await this.restoreState(state);
		}

		return true;
	}

	//#endregion

	//#region Working Sets

	private static readonly EDITOR_WORKING_SETS_STORAGE_KEY = 'editor.workingSets';

	private editorWorkingSets: IEditorWorkingSetState[];

	saveWorkingSet(name: string, options?: IEditorWorkingSetScopeOptions): IEditorWorkingSet {
		const workingSet: IEditorWorkingSetState = {
			id: generateUuid(),
			name,
			main: this.mainPart.createState(),
			auxiliary: options?.scope === 'mainWindow' ? undefined : this.createState()
		};

		this.editorWorkingSets.push(workingSet);

		this.saveWorkingSets();

		return {
			id: workingSet.id,
			name: workingSet.name
		};
	}

	getWorkingSets(): IEditorWorkingSet[] {
		return this.editorWorkingSets.map(workingSet => ({ id: workingSet.id, name: workingSet.name }));
	}

	resolveWorkingSet(workingSet: IEditorWorkingSet): IResolvedEditorWorkingSet | undefined {
		const state = this.editorWorkingSets[this.indexOfWorkingSet(workingSet) ?? -1];
		if (!state) {
			return undefined;
		}

		const editors: EditorInput[] = [];
		let activeEditor: EditorInput | undefined;
		let complete = true;
		const canonicalOf = (editor: EditorInput): EditorInput => {
			const existing = editors.find(candidate => candidate.matches(editor));
			if (existing) {
				if (existing !== editor) {
					this.disposeUnshownEditors([editor]);
				}
				return existing;
			}
			editors.push(editor);
			return editor;
		};
		const collect = (node: ISerializedNode): void => {
			if (node.type === 'branch') {
				node.data.forEach(collect);
				return;
			}

			if (!isSerializedEditorGroupModel(node.data)) {
				return;
			}
			const model = this.instantiationService.createInstance(EditorGroupModel, deepClone(node.data));
			try {
				const groupEditors = model.getEditors(EditorsOrder.SEQUENTIAL);
				complete &&= groupEditors.length === node.data.editors.length;
				const groupActiveEditor = model.activeEditor ?? undefined;
				for (const editor of groupEditors) {
					const canonical = canonicalOf(editor);
					if (node.data.id === state.main.activeGroup && editor === groupActiveEditor) {
						activeEditor = canonical;
					}
				}
			} finally {
				model.dispose();
			}
		};
		try {
			collect(state.main.serializedGrid.root);
		} catch (error) {
			this.disposeUnshownEditors(editors);
			throw error;
		}

		if (!complete) {
			this.disposeUnshownEditors(editors);
			return undefined;
		}

		return { editors, activeEditor, dispose: () => this.disposeUnshownEditors(editors) };
	}

	private disposeUnshownEditors(editors: readonly EditorInput[]): void {
		for (const editor of editors) {
			if (!this.groups.some(group => group.contains(editor, { strictEquals: true }))) {
				editor.dispose();
			}
		}
	}

	deleteWorkingSet(workingSet: IEditorWorkingSet): void {
		const index = this.indexOfWorkingSet(workingSet);
		if (typeof index === 'number') {
			this.editorWorkingSets.splice(index, 1);

			this.saveWorkingSets();
		}
	}

	private applyingWorkingSets = 0;
	get isApplyingWorkingSet(): boolean { return this.applyingWorkingSets > 0; }

	private readonly _onDidChangeApplyingWorkingSet = this._register(new Emitter<boolean>());
	readonly onDidChangeApplyingWorkingSet = this._onDidChangeApplyingWorkingSet.event;

	async applyWorkingSet(workingSet: IEditorWorkingSet | 'empty', options?: IEditorWorkingSetOptions): Promise<boolean> {
		if (this.applyingWorkingSets++ === 0) {
			this._onDidChangeApplyingWorkingSet.fire(true);
		}
		try {
			return await this.doApplyWorkingSet(workingSet, options);
		} finally {
			if (--this.applyingWorkingSets === 0) {
				this._onDidChangeApplyingWorkingSet.fire(false);
			}
		}
	}

	private async doApplyWorkingSet(workingSet: IEditorWorkingSet | 'empty', options?: IEditorWorkingSetOptions): Promise<boolean> {
		let workingSetState: IEditorWorkingSetState | 'empty' | undefined;
		if (workingSet === 'empty') {
			workingSetState = 'empty';
		} else {
			workingSetState = this.editorWorkingSets[this.indexOfWorkingSet(workingSet) ?? -1];
		}

		if (!workingSetState) {
			return false;
		}

		const mainWindowOnly = options?.scope === 'mainWindow';
		const isParticipatingPart = (part: EditorPart) => !part.isTransient && (!mainWindowOnly || part.windowId === mainWindow.vscodeWindowId);

		// Applying removes the editors in place, so focus that is inside of an editor
		// part would be lost: it is recovered afterwards if it ended up lost or still in an editor.
		const isEditorFocus = () => this.parts.some(part => {
			const container = part.getContainer();
			return isParticipatingPart(part) && !!container && isAncestorOfActiveElement(container);
		});

		// Apply state: begin with auxiliary windows first because it helps to keep
		// editors around that need confirmation by moving them into the main part.
		// Also, in rare cases, the auxiliary part may not be able to apply the state
		// for certain editors that cannot move to the main part.
		const applied = await this.applyState(workingSetState === 'empty' ? workingSetState : (workingSetState.auxiliary ?? 'empty'), options);
		if (!applied) {
			return false;
		}
		await this.mainPart.applyState(workingSetState === 'empty' ? workingSetState : workingSetState.main, options, options?.switchesEditors ? EditorCloseContext.SWITCH : undefined);

		// Restore Focus unless instructed otherwise
		{
			const mostRecentActivePart = this.mostRecentActiveParts.find(isParticipatingPart); // parts owned by someone else are not part of working sets
			if (mostRecentActivePart) {
				await mostRecentActivePart.whenReady;

				// The editors of the new state open without being awaited: focus can only reach
				// the active editor once it is there.
				await mostRecentActivePart.activeGroup.whenRestored;

				// With preserved focus, only recover focus that is lost or still in an editor
				// part: the user may have moved it elsewhere while the state was applied.
				const activeElement = getActiveElement();
				const lostFocus = !activeElement || (activeElement === activeElement.ownerDocument.body && (!mainWindowOnly || activeElement.ownerDocument === mainWindow.document));
				if (!options?.preserveFocus || lostFocus || isEditorFocus()) {
					mostRecentActivePart.activeGroup.focus();
				}
			}
		}

		return true;
	}

	private indexOfWorkingSet(workingSet: IEditorWorkingSet): number | undefined {
		for (let i = 0; i < this.editorWorkingSets.length; i++) {
			if (this.editorWorkingSets[i].id === workingSet.id) {
				return i;
			}
		}

		return undefined;
	}

	private saveWorkingSets(): void {
		this.storageService.store(EditorParts.EDITOR_WORKING_SETS_STORAGE_KEY, JSON.stringify(this.editorWorkingSets), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	//#endregion

	//#region Events

	private readonly _onDidActiveGroupChange = this._register(new Emitter<IEditorGroupView>());
	readonly onDidChangeActiveGroup = this._onDidActiveGroupChange.event;

	private readonly _onDidAddGroup = this._register(new Emitter<IEditorGroupView>());
	readonly onDidAddGroup = this._onDidAddGroup.event;

	private readonly _onDidRemoveGroup = this._register(new Emitter<IEditorGroupView>());
	readonly onDidRemoveGroup = this._onDidRemoveGroup.event;

	private readonly _onDidMoveGroup = this._register(new Emitter<IEditorGroupView>());
	readonly onDidMoveGroup = this._onDidMoveGroup.event;

	private readonly _onDidActivateGroup = this._register(new Emitter<IEditorGroupActivationEvent>());
	readonly onDidActivateGroup = this._onDidActivateGroup.event;

	private readonly _onDidChangeGroupIndex = this._register(new Emitter<IEditorGroupView>());
	readonly onDidChangeGroupIndex = this._onDidChangeGroupIndex.event;

	private readonly _onDidChangeGroupLocked = this._register(new Emitter<IEditorGroupView>());
	readonly onDidChangeGroupLocked = this._onDidChangeGroupLocked.event;

	private readonly _onDidChangeGroupMaximized = this._register(new Emitter<boolean>());
	readonly onDidChangeGroupMaximized = this._onDidChangeGroupMaximized.event;

	//#endregion

	//#region Group Management

	get activeGroup(): IEditorGroupView {
		return this.activePart.activeGroup;
	}

	get sideGroup(): IEditorSideGroup {
		return this.activePart.sideGroup;
	}

	get supportsSplitting(): boolean {
		return this.activePart.supportsSplitting;
	}

	get groups(): IEditorGroupView[] {
		return this.getGroups();
	}

	get count(): number {
		return this.groups.length;
	}

	getGroups(order = GroupsOrder.CREATION_TIME): IEditorGroupView[] {
		if (this._parts.size > 1) {
			let parts: EditorPart[];
			switch (order) {
				case GroupsOrder.GRID_APPEARANCE: // we currently do not have a way to compute by appearance over multiple windows
				case GroupsOrder.CREATION_TIME:
					parts = this.parts;
					break;
				case GroupsOrder.MOST_RECENTLY_ACTIVE:
					parts = distinct([...this.mostRecentActiveParts, ...this.parts]); // always ensure all parts are included
					break;
			}

			return parts.flatMap(part => part.getGroups(order));
		}

		return this.mainPart.getGroups(order);
	}

	getGroup(identifier: GroupIdentifier): IEditorGroupView | undefined {
		if (this._parts.size > 1) {
			for (const part of this._parts) {
				const group = part.getGroup(identifier);
				if (group) {
					return group;
				}
			}
		}

		return this.mainPart.getGroup(identifier);
	}

	private assertGroupView(group: IEditorGroupView | GroupIdentifier): IEditorGroupView {
		let groupView: IEditorGroupView | undefined;
		if (typeof group === 'number') {
			groupView = this.getGroup(group);
		} else {
			groupView = group;
		}

		if (!groupView) {
			throw new Error('Invalid editor group provided!');
		}

		return groupView;
	}

	activateGroup(group: IEditorGroupView | GroupIdentifier): IEditorGroupView {
		return this.getPart(group).activateGroup(group);
	}

	getSize(group: IEditorGroupView | GroupIdentifier): { width: number; height: number } {
		return this.getPart(group).getSize(group);
	}

	resizeGroup(group: IEditorGroupView | GroupIdentifier, direction: GroupDirection, amount: number): void {
		this.getPart(group).resizeGroup(group, direction, amount);
	}

	setSize(group: IEditorGroupView | GroupIdentifier, size: { width: number; height: number }): void {
		this.getPart(group).setSize(group, size);
	}

	arrangeGroups(arrangement: GroupsArrangement, group: IEditorGroupView | GroupIdentifier = this.activePart.activeGroup): void {
		this.getPart(group).arrangeGroups(arrangement, group);
	}

	toggleMaximizeGroup(group: IEditorGroupView | GroupIdentifier = this.activePart.activeGroup): void {
		this.getPart(group).toggleMaximizeGroup(group);
	}

	toggleExpandGroup(group: IEditorGroupView | GroupIdentifier = this.activePart.activeGroup): void {
		this.getPart(group).toggleExpandGroup(group);
	}

	restoreGroup(group: IEditorGroupView | GroupIdentifier): IEditorGroupView {
		return this.getPart(group).restoreGroup(group);
	}

	applyLayout(layout: EditorGroupLayout): boolean {
		return this.activePart.applyLayout(layout);
	}

	getLayout(): EditorGroupLayout {
		return this.activePart.getLayout();
	}

	get orientation() {
		return this.activePart.orientation;
	}

	setGroupOrientation(orientation: GroupOrientation): void {
		this.activePart.setGroupOrientation(orientation);
	}

	findGroup(scope: IFindGroupScope, source: IEditorGroupView | GroupIdentifier = this.activeGroup, wrap?: boolean): IEditorGroupView | undefined {
		const sourcePart = this.getPart(source);
		if (this._parts.size > 1) {
			const groups = this.getGroups(GroupsOrder.GRID_APPEARANCE);

			// Ensure that FIRST/LAST dispatches globally over all parts
			if (scope.location === GroupLocation.FIRST || scope.location === GroupLocation.LAST) {
				return scope.location === GroupLocation.FIRST ? groups[0] : groups[groups.length - 1];
			}

			// Try to find in target part first without wrapping
			const group = sourcePart.findGroup(scope, source, false);
			if (group) {
				return group;
			}

			// Ensure that NEXT/PREVIOUS dispatches globally over all parts
			if (scope.location === GroupLocation.NEXT || scope.location === GroupLocation.PREVIOUS) {
				const sourceGroup = this.assertGroupView(source);
				const index = groups.indexOf(sourceGroup);

				if (scope.location === GroupLocation.NEXT) {
					let nextGroup: IEditorGroupView | undefined = groups[index + 1];
					if (!nextGroup && wrap) {
						nextGroup = groups[0];
					}

					return nextGroup;
				} else {
					let previousGroup: IEditorGroupView | undefined = groups[index - 1];
					if (!previousGroup && wrap) {
						previousGroup = groups[groups.length - 1];
					}

					return previousGroup;
				}
			}
		}

		return sourcePart.findGroup(scope, source, wrap);
	}

	addGroup(location: IEditorGroupView | GroupIdentifier, direction: GroupDirection): IEditorGroupView {
		return this.getPart(location).addGroup(location, direction);
	}

	removeGroup(group: IEditorGroupView | GroupIdentifier): void {
		this.getPart(group).removeGroup(group);
	}

	moveGroup(group: IEditorGroupView | GroupIdentifier, location: IEditorGroupView | GroupIdentifier, direction: GroupDirection): IEditorGroupView {
		return this.getPart(group).moveGroup(group, location, direction);
	}

	mergeGroup(group: IEditorGroupView | GroupIdentifier, target: IEditorGroupView | GroupIdentifier, options?: IMergeGroupOptions): boolean {
		return this.getPart(group).mergeGroup(group, target, options);
	}

	mergeAllGroups(target: IEditorGroupView | GroupIdentifier, options?: IMergeGroupOptions): boolean {
		return this.activePart.mergeAllGroups(target, options);
	}

	copyGroup(group: IEditorGroupView | GroupIdentifier, location: IEditorGroupView | GroupIdentifier, direction: GroupDirection): IEditorGroupView {
		return this.getPart(group).copyGroup(group, location, direction);
	}

	createEditorDropTarget(container: HTMLElement, delegate: IEditorDropTargetDelegate): IDisposable {
		return this.getPart(container).createEditorDropTarget(container, delegate);
	}

	//#endregion

	//#region Editor Group Context Key Handling

	private readonly globalContextKeys = new Map<string, IContextKey<ContextKeyValue>>();
	/**
	 * The context keys bound to each group's scoped context key service. Keyed by the group as well as its id: restoring
	 * a state can create a group with the id of a group that is still being removed.
	 */
	private readonly scopedContextKeys = new Map<GroupIdentifier, { readonly group: IEditorGroupView; readonly keys: Map<string, IContextKey<ContextKeyValue>> }>();

	private registerGroupsContextKeyListeners(): void {
		this._register(this.onDidChangeActiveGroup(() => this.updateGlobalContextKeys()));
		this.groups.forEach(group => this.registerGroupContextKeyProvidersListeners(group));
		this._register(this.onDidAddGroup(group => this.registerGroupContextKeyProvidersListeners(group)));
		this._register(this.onDidRemoveGroup(group => {
			// Unless a group with its id already took its place.
			if (this.scopedContextKeys.get(group.id)?.group === group) {
				this.scopedContextKeys.delete(group.id);
				this.registeredContextKeys.delete(group.id);
			}
			if (this.contextKeyProviderGroups.get(group.id) === group) {
				this.contextKeyProviderGroups.delete(group.id);
				this.contextKeyProviderDisposables.deleteAndDispose(group.id);
			}
		}));
	}

	private updateGlobalContextKeys(): void {
		const activeGroupScopedContextKeys = this.scopedContextKeys.get(this.activeGroup.id)?.keys;
		if (!activeGroupScopedContextKeys) {
			return;
		}

		for (const [key, globalContextKey] of this.globalContextKeys) {
			const scopedContextKey = activeGroupScopedContextKeys.get(key);
			if (scopedContextKey) {
				globalContextKey.set(scopedContextKey.get());
			} else {
				globalContextKey.reset();
			}
		}
	}

	showTransferVeto(veto: IEditorTransferVeto): void {
		showEditorTransferVeto(this.dialogService, veto);
	}

	bind<T extends ContextKeyValue>(contextKey: RawContextKey<T>, group: IEditorGroupView): IContextKey<T> {

		// Ensure we only bind to the same context key once globaly
		let globalContextKey = this.globalContextKeys.get(contextKey.key);
		if (!globalContextKey) {
			globalContextKey = contextKey.bindTo(this.contextKeyService);
			this.globalContextKeys.set(contextKey.key, globalContextKey);
		}

		// Ensure we only bind to the same context key once per group
		const groupScopedContextKeys = this.ensureScopedContextKeys(group);
		let scopedContextKey = groupScopedContextKeys.keys.get(contextKey.key);
		if (!scopedContextKey) {
			scopedContextKey = contextKey.bindTo(group.scopedContextKeyService);
			groupScopedContextKeys.keys.set(contextKey.key, scopedContextKey);
		}

		const that = this;
		return {
			get(): T | undefined {
				return scopedContextKey.get() as T | undefined;
			},
			set(value: T): void {
				if (that.activeGroup === group) {
					globalContextKey.set(value);
				}
				scopedContextKey.set(value);
			},
			reset(): void {
				if (that.activeGroup === group) {
					globalContextKey.reset();
				}
				scopedContextKey.reset();
			},
		};
	}

	private ensureScopedContextKeys(group: IEditorGroupView): { readonly group: IEditorGroupView; readonly keys: Map<string, IContextKey<ContextKeyValue>> } {
		let groupScopedContextKeys = this.scopedContextKeys.get(group.id);
		if (groupScopedContextKeys?.group !== group) {
			groupScopedContextKeys = { group, keys: new Map<string, IContextKey<ContextKeyValue>>() };
			this.scopedContextKeys.set(group.id, groupScopedContextKeys);

			// Provider bindings of a replaced owner point to its disposed scope
			this.registeredContextKeys.delete(group.id);
		}

		return groupScopedContextKeys;
	}

	private readonly contextKeyProviders = new Map<string, IEditorGroupContextKeyProvider<ContextKeyValue>>();
	private readonly registeredContextKeys = new Map<GroupIdentifier, Map<string, IContextKey>>();

	registerContextKeyProvider<T extends ContextKeyValue>(provider: IEditorGroupContextKeyProvider<T>): IDisposable {
		if (this.contextKeyProviders.has(provider.contextKey.key) || this.globalContextKeys.has(provider.contextKey.key)) {
			throw new Error(`A context key provider for key ${provider.contextKey.key} already exists.`);
		}

		this.contextKeyProviders.set(provider.contextKey.key, provider);

		const setContextKeyForGroups = () => {
			for (const group of this.groups) {
				this.updateRegisteredContextKey(group, provider);
			}
		};

		// Run initially and on change
		setContextKeyForGroups();
		const onDidChange = provider.onDidChange?.(() => setContextKeyForGroups());

		return toDisposable(() => {
			onDidChange?.dispose();

			this.globalContextKeys.delete(provider.contextKey.key);
			this.scopedContextKeys.forEach(scopedContextKeys => scopedContextKeys.keys.delete(provider.contextKey.key));

			this.contextKeyProviders.delete(provider.contextKey.key);
			this.registeredContextKeys.forEach(registeredContextKeys => registeredContextKeys.delete(provider.contextKey.key));
		});
	}

	private readonly contextKeyProviderDisposables = this._register(new DisposableMap<GroupIdentifier, IDisposable>());
	private readonly contextKeyProviderGroups = new Map<GroupIdentifier, IEditorGroupView>();
	private registerGroupContextKeyProvidersListeners(group: IEditorGroupView): void {

		// Update context keys from providers for the group when its active editor changes
		const disposable = group.onDidActiveEditorChange(() => {
			for (const contextKeyProvider of this.contextKeyProviders.values()) {
				this.updateRegisteredContextKey(group, contextKeyProvider);
			}
		});

		this.contextKeyProviderDisposables.set(group.id, disposable);
		this.contextKeyProviderGroups.set(group.id, group);
	}

	private updateRegisteredContextKey<T extends ContextKeyValue>(group: IEditorGroupView, provider: IEditorGroupContextKeyProvider<T>): void {

		// Get the group scoped context keys for the provider
		// If the providers context key has not yet been bound
		// to the group, do so now.

		this.ensureScopedContextKeys(group);
		let groupRegisteredContextKeys = this.registeredContextKeys.get(group.id);
		if (!groupRegisteredContextKeys) {
			groupRegisteredContextKeys = new Map<string, IContextKey>();
			this.registeredContextKeys.set(group.id, groupRegisteredContextKeys);
		}

		let scopedRegisteredContextKey = groupRegisteredContextKeys.get(provider.contextKey.key);
		if (!scopedRegisteredContextKey) {
			scopedRegisteredContextKey = this.bind(provider.contextKey, group);
			groupRegisteredContextKeys.set(provider.contextKey.key, scopedRegisteredContextKey);
		}

		// Set the context key value for the group context
		scopedRegisteredContextKey.set(provider.getGroupContextKeyValue(group));
	}

	//#endregion

	//#region Main Editor Part Only

	get partOptions() { return this.mainPart.partOptions; }
	get onDidChangeEditorPartOptions() { return this.mainPart.onDidChangeEditorPartOptions; }

	enforcePartOptions(options: DeepPartial<IEditorPartOptions>): IDisposable {
		return this.mainPart.enforcePartOptions(options);
	}

	//#endregion
}

registerSingleton(IEditorGroupsService, EditorParts, InstantiationType.Eager);
