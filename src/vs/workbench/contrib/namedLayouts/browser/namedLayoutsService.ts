/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, hasExternalFocus, isAncestorUsingFlowTo } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Sequencer } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createFileSystemProviderError, FileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IViewDescriptorService, IViewLocationCustomizations, IViewStates, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { IWorkbenchConfigurationService } from '../../../services/configuration/common/configuration.js';
import { parseLayoutSettings } from '../../../services/configuration/common/configurationModels.js';
import { EditorGroupLayout, GroupLayoutArgument, GroupOrientation, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IPartsLayoutState, IWorkbenchLayoutService, Parts, Position } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService, IPinnedViewContainerState } from '../../../services/panecomposite/browser/panecomposite.js';
import { captureEditorPlacement, IEditorPlacement, isEditorPlacement, restoreEditorPlacement } from './editorPlacement.js';
import { getLayoutSettingsResource, ILayoutSettingsStore } from './layoutSettingsFileSystemProvider.js';
import { DEFAULT_NAMED_LAYOUT_ID, INamedLayout, INamedLayoutsService, NAMED_LAYOUTS_ENABLED_SETTING } from './namedLayouts.js';

/**
 * The prefix of the keys that store the named layouts in the application storage, so that all profiles have the same layouts, which are
 * not synced. A layout stores its name, its settings and each part of its state under its own key, `<prefix><id>.name`, `<prefix><id>.settings`
 * and for example `<prefix><id>.sideBar`.
 */
const LAYOUT_STORAGE_KEY_PREFIX = 'workbench.namedLayouts.layout.';
const LAYOUT_NAME_STORAGE_KEY_SUFFIX = '.name';

/** The named layout that is active in the window of a workspace. */
const ACTIVE_LAYOUT_STORAGE_KEY = 'workbench.namedLayouts.activeLayout';

/**
 * The state of the default layout of the window of a workspace while a named layout is active. While the default layout is active,
 * the editor grid that it could not apply, until its editor groups change.
 */
const DEFAULT_LAYOUT_STORAGE_KEY = 'workbench.namedLayouts.defaultLayout';

/**
 * Where the editors of the main window of a workspace were when the window left each layout, by the identifier of the layout, so that
 * they move back when the layout applies again. They are stored for the workspace, as other workspaces have other editors.
 */
const EDITOR_PLACEMENTS_STORAGE_KEY = 'workbench.namedLayouts.editorPlacements';

/**
 * What a layout arranges. Each part is stored under its own key, and saving writes only the values that the window changed, so that
 * windows that save the same layout at the same time keep each other's changes. A value that the window does not have, such as a view
 * container of an extension that is not installed in its profile, stays as it is stored until the window changes it. A part that a
 * layout does not have keeps what it shows when the layout applies.
 */
interface INamedLayoutState {
	readonly sideBar?: IPartsLayoutState['sideBar'];
	readonly panel?: IPartsLayoutState['panel'];
	readonly auxiliaryBar?: IPartsLayoutState['auxiliaryBar'];

	/**
	 * The editor groups of the main window, with sizes as fractions of their row or column, so that resizing the window does not change them.
	 */
	readonly editorGroups?: EditorGroupLayout;

	/**
	 * The view containers of the bars of the parts in their order, with whether they are pinned. While a named layout is active, the
	 * window has its own, so that pinning a view container changes neither the other layouts nor the other windows of the profile,
	 * and they are saved into the layout as they change. Saving merges what the window changed, so that what another window changed of
	 * other view containers stays. A layout keeps the view containers that the window does not have, in their place.
	 */
	readonly sideBarPinnedViewContainers?: readonly IPinnedViewContainerState[];
	readonly panelPinnedViewContainers?: readonly IPinnedViewContainerState[];
	readonly auxiliaryBarPinnedViewContainers?: readonly IPinnedViewContainerState[];

	/**
	 * Where the user moved view containers and views. While a named layout is active, the window has its own, so that moving a view
	 * container or a view changes neither the other layouts nor the other windows of the profile, and they are saved into the layout as
	 * they change. Saving merges the view containers and views that the window moved, so that what another window moved stays, also the
	 * view containers and views that the window does not have. The default layout shares those of the profile.
	 */
	readonly viewLocations?: IViewLocationCustomizations;

	/**
	 * The state of the views of the view containers: whether the user hid each view, the order of the views, and whether each view is
	 * collapsed and its size. While a named layout is active, the window has its own, so that hiding, moving, collapsing or resizing a view
	 * changes neither the other layouts nor the other windows of the profile, and they are saved with the layout, as its parts are. Saving
	 * merges the view containers whose views the window changed, so that what another window changed of the others stays, also of view
	 * containers that the window does not have. The default layout shares the state of the profile and of the workspace.
	 */
	readonly viewStates?: IViewStates;
}

type NamedLayoutStateKey = keyof INamedLayoutState;

const NAMED_LAYOUT_STATE_KEYS: readonly NamedLayoutStateKey[] = ['sideBar', 'panel', 'auxiliaryBar', 'editorGroups', 'sideBarPinnedViewContainers', 'panelPinnedViewContainers', 'auxiliaryBarPinnedViewContainers', 'viewLocations', 'viewStates'];

/** The pinned view containers of a layout, with the locations of their bars. */
const PINNED_VIEW_CONTAINERS = [
	['sideBarPinnedViewContainers', ViewContainerLocation.Sidebar],
	['panelPinnedViewContainers', ViewContainerLocation.Panel],
	['auxiliaryBarPinnedViewContainers', ViewContainerLocation.AuxiliaryBar],
] as const;

/**
 * The values of the parts that changed, and the editor groups, pinned view containers, view locations and view states when they changed.
 */
interface INamedLayoutChanges {
	readonly sideBar?: Partial<IPartsLayoutState['sideBar']>;
	readonly panel?: Partial<IPartsLayoutState['panel']>;
	readonly auxiliaryBar?: Partial<IPartsLayoutState['auxiliaryBar']>;
	readonly editorGroups?: EditorGroupLayout;
	readonly sideBarPinnedViewContainers?: readonly IPinnedViewContainerState[];
	readonly panelPinnedViewContainers?: readonly IPinnedViewContainerState[];
	readonly auxiliaryBarPinnedViewContainers?: readonly IPinnedViewContainerState[];
	readonly viewLocations?: IViewLocationCustomizations;
	readonly viewStates?: IViewStates;
}

export class NamedLayoutsService extends Disposable implements INamedLayoutsService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeLayouts = this._register(new Emitter<void>());
	readonly onDidChangeLayouts = this._onDidChangeLayouts.event;

	private readonly _onDidChangeActiveLayout = this._register(new Emitter<INamedLayout>());
	readonly onDidChangeActiveLayout = this._onDidChangeActiveLayout.event;

	private readonly defaultLayout: INamedLayout = { id: DEFAULT_NAMED_LAYOUT_ID, name: localize('defaultLayout', "Default") };

	private storedLayouts: readonly INamedLayout[];
	private activeLayoutId: string;

	/**
	 * The state of the active layout as this window started with it, applied or saved it last. Saving writes only what differs from it,
	 * so that what another window saved into the same layout meanwhile is kept. Undefined until the window restored its layout. Its
	 * pinned view containers are those that the bars have, also those that are not registered in their parts, so that a view container
	 * that is registered later has its place, and saving compares only those that are registered (see {@link saveChanges}).
	 */
	private baseline: INamedLayoutState | undefined;

	/**
	 * The view containers that the bars stored as this service saw them last, so that it tells a view container that a bar adds, as the
	 * view container is registered in its part, from what the user changes (see {@link onDidChangePinnedViewContainers}).
	 */
	private readonly lastBarViewContainers = new Map<ViewContainerLocation, ReadonlySet<string>>();

	/** Whether this service is giving the bars pinned view containers, which is not a change that the user made. */
	private settingWindowPinnedViewContainers = false;

	/** Whether this service is giving the window view locations, which move view containers into other bars, which is not a change that the user made. */
	private settingWindowViewLocations = false;

	/**
	 * View containers that a part closed after they were deregistered: the part showed them, and opened another one in their place, or
	 * hid as it had no other one left. The part closes them while they are deregistered, before this service learns of it.
	 */
	private readonly closedDeregisteredViewContainers = new Set<string>();

	/** Switches and other changes of the layouts run one after another. */
	private readonly sequencer = new Sequencer();

	/** Whether a layout is applied to become the active layout, which waits for its editors to move back (see {@link activateLayout}). */
	private activatingLayout = false;

	/** Resolves once the parts restored their view containers and the editor groups their editors, as the window starts, and the window applied its active layout. */
	private readonly whenRestored: Promise<void>;

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IEditorGroupsService private readonly editorGroupService: IEditorGroupsService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchConfigurationService private readonly configurationService: IWorkbenchConfigurationService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@IPaneCompositePartService private readonly paneCompositePartService: IPaneCompositePartService,
		@IExtensionService extensionService: IExtensionService,
		@ILogService private readonly logService: ILogService,
		@IHostService private readonly hostService: IHostService,
	) {
		super();

		this.storedLayouts = this.readStoredLayouts();
		const activeLayoutId = this.storageService.get(ACTIVE_LAYOUT_STORAGE_KEY, StorageScope.WORKSPACE);
		this.activeLayoutId = activeLayoutId && this.storedLayouts.some(layout => layout.id === activeLayoutId) ? activeLayoutId : DEFAULT_NAMED_LAYOUT_ID;
		if (activeLayoutId && this.activeLayoutId === DEFAULT_NAMED_LAYOUT_ID) {
			// The active layout was deleted in another window: the window keeps its arrangement as its default layout
			this.storeActiveLayoutId();
		}
		this.applyLayoutSettings();

		// The `Restored` phase can start before slow editors restored, while editors still open into groups that applying a layout could merge
		this.whenRestored = Promise.all([this.layoutService.whenRestored, extensionService.whenInstalledExtensionsRegistered()]).then(() => {
			if (this.isEnabled() && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID) {
				// Part sizes are stored per profile, and other windows can have changed the active layout, so the window applies what differs from it
				this.applyChanges(this.readLayoutState(this.activeLayoutId));
			}
			this.updateWindowViewLocations();
			this.updateWindowViewStates();
			this.updateWindowPinnedViewContainers();
			this.baseline = this.captureBaseline();
		});

		this._register(this.layoutService.onDidChangeZenMode(active => {
			if (!active) {
				this.onDidEndZenMode();
			}
		}));

		this._register(this.editorGroupService.mainPart.onDidChangeGroupMaximized(maximized => {
			if (!maximized) {
				this.onDidRestoreMaximizedGroup();
			}
		}));

		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, undefined, this._store)(e => {
			if (e.external && e.key.startsWith(LAYOUT_STORAGE_KEY_PREFIX)) {
				this.onDidChangeStoredLayouts();
			}
		}));

		this._register(this.paneCompositePartService.onDidPaneCompositeClose(({ composite }) => {
			if (!this.viewDescriptorService.getViewContainerById(composite.getId())) {
				this.closedDeregisteredViewContainers.add(composite.getId());
			}
		}));
		this._register(this.viewDescriptorService.onDidChangeViewContainers(({ removed }) => this.onDidRemoveViewContainers(removed)));
		this._register(this.paneCompositePartService.onDidChangePinnedViewContainers(location => this.onDidChangePinnedViewContainers(location)));
		this._register(this.viewDescriptorService.onDidChangeViewLocationCustomizations(() => this.onDidChangeViewLocations()));

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(NAMED_LAYOUTS_ENABLED_SETTING)) {
				if (this.baseline) {
					this.onDidChangeEnablement();
				} else {
					// The window still restores: it has the settings of the active layout already, and gets its pinned view containers once restored
					this.applyLayoutSettings();
				}
			}
		}));

		// Storage also asks to save state periodically while the window is idle, so that changes are kept when the window does not close normally
		this._register(this.storageService.onWillSaveState(() => {
			if (this.isEnabled()) {
				this.saveActiveLayout();
			}
		}));
	}

	get layouts(): readonly INamedLayout[] {
		return [this.defaultLayout, ...[...this.storedLayouts].sort((a, b) => a.name.localeCompare(b.name))];
	}

	get activeLayout(): INamedLayout {
		return this.storedLayouts.find(layout => layout.id === this.activeLayoutId) ?? this.defaultLayout;
	}

	createLayout(name: string): Promise<INamedLayout | undefined> {
		return this.sequencer.queue(async () => {
			await this.whenRestored;
			if (!this.isEnabled()) {
				return undefined;
			}
			this.showFullArrangement();

			// The default layout is the window's own layout, so it keeps what the window shows, and a named layout saves what changed in it
			const state = this.captureState();
			if (this.activeLayoutId === DEFAULT_NAMED_LAYOUT_ID) {
				this.storeDefaultLayoutState(this.captureDefaultLayoutState());
			} else {
				this.saveActiveLayout();
			}
			this.storeEditorPlacement();

			const layout: INamedLayout = { id: generateUuid(), name: toLayoutName(name) };
			this.storeLayoutState(layout.id, state);
			// A layout created from a named layout looks the same, also in the settings that the named layout defines
			const settings = this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID ? this.storageService.get(layoutStorageKey(this.activeLayoutId, 'settings'), StorageScope.APPLICATION) : undefined;
			if (settings !== undefined) {
				this.storageService.store(layoutStorageKey(layout.id, 'settings'), settings, StorageScope.APPLICATION, StorageTarget.MACHINE);
			}
			// Other windows list a layout once it has a name, so the name is stored last
			this.storageService.store(layoutStorageKey(layout.id, 'name'), layout.name, StorageScope.APPLICATION, StorageTarget.MACHINE);
			this.storedLayouts = this.readStoredLayouts();
			this.setActiveLayout(layout.id);
			this._onDidChangeLayouts.fire();

			return layout;
		});
	}

	switchLayout(layout: INamedLayout): Promise<boolean> {
		return this.sequencer.queue(async () => {
			await this.whenRestored;
			if (!this.isEnabled()) {
				return false;
			}
			if (layout.id === this.activeLayoutId) {
				return true;
			}
			if (layout.id !== DEFAULT_NAMED_LAYOUT_ID && !this.hasStoredLayout(layout.id)) {
				return false; // deleted in another window meanwhile
			}

			this.showFullArrangement();
			if (this.activeLayoutId === DEFAULT_NAMED_LAYOUT_ID) {
				this.storeDefaultLayoutState(this.captureDefaultLayoutState());
			} else {
				this.saveActiveLayout();
			}
			this.storeEditorPlacement();

			const editorHadFocus = this.hasMainEditorFocus();
			const switched = await this.activateLayout(layout.id);
			this.restoreEditorFocus(editorHadFocus);

			return switched;
		});
	}

	saveLayout(): Promise<boolean> {
		return this.sequencer.queue(async () => {
			await this.whenRestored;
			if (!this.isEnabled()) {
				return false;
			}
			this.saveActiveLayout();
			return true;
		});
	}

	renameLayout(layout: INamedLayout, name: string): Promise<boolean> {
		return this.sequencer.queue(async () => {
			if (!this.isEnabled() || !this.hasStoredLayout(layout.id)) {
				return false;
			}

			this.storageService.store(layoutStorageKey(layout.id, 'name'), toLayoutName(name), StorageScope.APPLICATION, StorageTarget.MACHINE);
			this.storedLayouts = this.readStoredLayouts();
			this.applyLayoutSettings();
			this._onDidChangeLayouts.fire();

			return true;
		});
	}

	deleteLayout(layout: INamedLayout): Promise<boolean> {
		return this.sequencer.queue(async () => {
			if (layout.id === DEFAULT_NAMED_LAYOUT_ID) {
				throw new Error('The default layout cannot be deleted.');
			}
			await this.whenRestored;
			if (!this.isEnabled()) {
				return false;
			}

			if (layout.id === this.activeLayoutId) {
				this.showFullArrangement();
				const editorHadFocus = this.hasMainEditorFocus();
				await this.activateLayout(DEFAULT_NAMED_LAYOUT_ID);
				this.restoreEditorFocus(editorHadFocus);
			}

			// Other windows stop listing a layout once it has no name, so the name is removed first
			for (const key of ['name', ...NAMED_LAYOUT_STATE_KEYS, 'settings'] as const) {
				this.storageService.remove(layoutStorageKey(layout.id, key), StorageScope.APPLICATION);
			}
			this.storedLayouts = this.readStoredLayouts();
			// Where the editors were for the layout is dropped as the layout no longer exists
			this.storeEditorPlacements(this.readEditorPlacements());
			this._onDidChangeLayouts.fire();

			return true;
		});
	}

	private onDidChangeStoredLayouts(): void {
		const layouts = this.layouts;
		this.storedLayouts = this.readStoredLayouts();
		// A layout that becomes active gets its settings as it does, also when the layout that was active was deleted meanwhile
		if (!this.activatingLayout) {
			if (!this.storedLayouts.some(layout => layout.id === this.activeLayoutId) && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID) {
				// The active layout was deleted in another window: the window keeps its arrangement as its default layout
				this.setActiveLayout(DEFAULT_NAMED_LAYOUT_ID);
			} else {
				// Another window can have renamed the active layout or changed its settings
				this.applyLayoutSettings();
			}
		}
		if (!equals(layouts, this.layouts)) {
			this._onDidChangeLayouts.fire();
		}
	}

	/**
	 * What a part changes as a view container that it shows is deregistered, as an extension is uninstalled or the profile switches, is not
	 * a change of the layout: it opens another view container, or hides as it has no other one left. The layout keeps the view container and
	 * the part visible, until the user opens another view container in that part. A part that showed another view container keeps it, which
	 * the user opened, and which replaces the deregistered one in the layout. When the deregistered view container is one that the user
	 * opened since the layout applied or was saved, it replaces the view container of the layout right away, as the part no longer shows it.
	 * Not when this service deregisters it as it gives the window view locations that do not have it, such as when named layouts are enabled
	 * again, which is no change that the user made: the layout keeps its view container.
	 */
	private onDidRemoveViewContainers(removed: readonly { readonly container: ViewContainer; readonly location: ViewContainerLocation }[]): void {
		const shown = removed.filter(({ container }) => this.closedDeregisteredViewContainers.has(container.id));
		this.closedDeregisteredViewContainers.clear();

		// Zen mode hides the parts, which still report the view container that they showed last
		const parts = this.layoutService.getPartsLayoutState();
		const baseline = this.baseline;
		if (!parts || !baseline || !shown.length) {
			return;
		}

		const withShown = <T extends { readonly viewContainerId?: string }>(part: T | undefined, location: ViewContainerLocation): T | undefined => {
			const id = shown.find(viewContainer => viewContainer.location === location)?.container.id;
			return part && id ? { ...part, viewContainerId: id } : undefined;
		};
		const sideBarShown = withShown(baseline.sideBar, ViewContainerLocation.Sidebar);
		const panelShown = withShown(baseline.panel, ViewContainerLocation.Panel);
		const auxiliaryBarShown = withShown(baseline.auxiliaryBar, ViewContainerLocation.AuxiliaryBar);
		const shownParts: INamedLayoutState = {
			...(sideBarShown ? { sideBar: sideBarShown } : {}),
			...(panelShown ? { panel: panelShown } : {}),
			...(auxiliaryBarShown ? { auxiliaryBar: auxiliaryBarShown } : {}),
		};
		const opened = getChanges(shownParts, baseline);
		if ((opened.sideBar || opened.panel || opened.auxiliaryBar) && !this.settingWindowViewLocations && this.isEnabled() && this.hasStoredLayout(this.activeLayoutId)) {
			this.storeLayoutState(this.activeLayoutId, withChanges(this.readLayoutState(this.activeLayoutId), opened, shownParts));
		}

		const rebase = <T extends { readonly visible: boolean }>(part: T | undefined, current: T, location: ViewContainerLocation): T | undefined => {
			if (!part || !shown.some(viewContainer => viewContainer.location === location)) {
				return part;
			}
			// A part that hid keeps its size and position, which the user can have changed
			const keys = current.visible ? ['viewContainerId'] : ['viewContainerId', 'visible', 'maximized'];
			return { ...part, ...Object.fromEntries(Object.entries(current).filter(([key]) => keys.includes(key))) };
		};
		const sideBar = rebase(baseline.sideBar, parts.sideBar, ViewContainerLocation.Sidebar);
		const panel = rebase(baseline.panel, parts.panel, ViewContainerLocation.Panel);
		const auxiliaryBar = rebase(baseline.auxiliaryBar, parts.auxiliaryBar, ViewContainerLocation.AuxiliaryBar);
		this.baseline = {
			...baseline,
			...(sideBar ? { sideBar } : {}),
			...(panel ? { panel } : {}),
			...(auxiliaryBar ? { auxiliaryBar } : {}),
		};
	}

	/**
	 * While named layouts are disabled, the window shares the pinned view containers, the view locations and the state of the views of the
	 * profile and has no layout settings. Once they are enabled again, it has those of the active named layout again, as they are stored.
	 * The state of the views is saved into the active named layout before the window gives up its own, as it is saved with the layout.
	 */
	private onDidChangeEnablement(): void {
		this.applyLayoutSettings();
		if (!this.baseline || !this.isEnabled() || this.activeLayoutId === DEFAULT_NAMED_LAYOUT_ID) {
			if (this.baseline && !this.isEnabled() && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID) {
				this.saveChanges(this.baseline, { viewStates: this.viewDescriptorService.getViewStates() });
			}
			this.updateWindowViewLocations();
			this.updateWindowViewStates();
			this.updateWindowPinnedViewContainers();
			return;
		}

		const state = this.readLayoutState(this.activeLayoutId);
		// View containers that move change the state of their views, such as the sizes of the views, which changes the window's own state
		// rather than the state of the profile and of the workspace that the window shared, as when it switches layouts
		this.setWindowViewStates(this.viewDescriptorService.getViewStates());
		this.setWindowViewLocations(state.viewLocations ?? this.viewDescriptorService.getViewLocationCustomizations());
		this.setWindowViewStates(state.viewStates ?? this.viewDescriptorService.getViewStates());
		for (const [key, location] of PINNED_VIEW_CONTAINERS) {
			this.setWindowPinnedViewContainers(location, state[key] ?? this.paneCompositePartService.getPinnedViewContainers(location));
		}
		this.baseline = { ...this.baseline, ...this.captureBarPinnedViewContainers(), viewLocations: this.viewDescriptorService.getViewLocationCustomizations(), viewStates: this.viewDescriptorService.getViewStates() };
	}

	/**
	 * Saves the pinned view containers into the active named layout as they change, rather than when the layout is saved, so that a change
	 * that comes before does not get lost: a bar drops a view container that is deregistered, which the user can have unpinned or moved.
	 * The layout keeps the view containers that a bar drops, as it keeps those that the window does not have. A view container that a bar
	 * adds is not a change of the layout: a bar adds a view container, pinned, as it is registered in its part, which this service can
	 * learn of before or after. A view container that the bar had before, also one that was not registered, is not one that it adds, so
	 * that what the user changes of it, also the first time that the bar stores it, is a change. Nor is one that the user moved into the
	 * part, where the user put it is a change. While this service gives the window view locations, the bars change as view containers move,
	 * which is not a change either: the window takes its baseline from the bars afterwards.
	 */
	private onDidChangePinnedViewContainers(location: ViewContainerLocation): void {
		const previous = this.lastBarViewContainers.get(location);
		this.lastBarViewContainers.set(location, this.getBarViewContainers(location));
		const current = this.paneCompositePartService.getPinnedViewContainers(location);
		const key = PINNED_VIEW_CONTAINERS.find(([, pinnedLocation]) => pinnedLocation === location)?.[0];
		const pinned = key && this.baseline?.[key];
		if (!key || !pinned || !previous || this.settingWindowPinnedViewContainers || this.settingWindowViewLocations) {
			return;
		}

		const added = new Set(current.filter(({ id }) => !previous.has(id) && this.isRegisteredIn(id, location) && !this.isMovedInto(id, location)).map(({ id }) => id));
		if (added.size) {
			this.baseline = { ...this.baseline, [key]: withRegisteredViewContainers(pinned, current, added) };
		}
		if (this.baseline && this.isEnabled() && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID) {
			this.saveChanges(this.baseline, this.capturePinnedViewContainers());
		}
	}

	/**
	 * Saves where view containers and views are into the active named layout as the user moves them, as for the pinned view containers,
	 * so that a move is kept also when named layouts are disabled before the layout is saved, which gives the window those of the profile.
	 */
	private onDidChangeViewLocations(): void {
		if (this.baseline && this.isEnabled() && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID) {
			this.saveChanges(this.baseline, { viewLocations: this.viewDescriptorService.getViewLocationCustomizations() });
		}
	}

	/**
	 * Writes the values of the active named layout that this window changed since {@link baseline} into what is stored, each part
	 * under its own key. The default layout is what the window shows, so it only drops an editor grid that it kept once the editor
	 * groups change.
	 */
	private saveActiveLayout(): void {
		if (!this.baseline) {
			return;
		}

		const baseline = this.baseline;
		const current = this.captureState();
		if (this.activeLayoutId === DEFAULT_NAMED_LAYOUT_ID) {
			if (getChanges({ editorGroups: current.editorGroups }, baseline).editorGroups) {
				this.storageService.remove(DEFAULT_LAYOUT_STORAGE_KEY, StorageScope.WORKSPACE);
			}
			return;
		}

		this.saveChanges(baseline, current);
	}

	/**
	 * Writes the values of a state that differ from the baseline into what is stored for the active named layout, and takes them into the baseline.
	 * The pinned view containers and the view locations that changed are merged into those that are stored (see {@link mergePinnedViewContainers}
	 * and {@link mergeViewLocations}).
	 */
	private saveChanges(baseline: INamedLayoutState, current: INamedLayoutState): void {
		if (!this.hasStoredLayout(this.activeLayoutId)) {
			return;
		}

		// Only the view containers that are registered in their parts compare: a view container that is deregistered or moves to another
		// part is not a change, and the stored layout keeps it as it is
		const registeredBaseline = { ...baseline, ...this.getRegisteredPinnedViewContainers(baseline) };
		const changes = getChanges({ ...current, ...this.getRegisteredPinnedViewContainers(current) }, registeredBaseline);
		const stored = this.readLayoutState(this.activeLayoutId);
		this.storeLayoutState(this.activeLayoutId, {
			...withChanges(stored, changes, current),
			...withPinnedViewContainerChanges(stored, registeredBaseline, changes),
			...(changes.viewLocations ? { viewLocations: mergeViewLocations(stored.viewLocations, baseline.viewLocations, changes.viewLocations, id => this.viewDescriptorService.isGeneratedViewContainer(id)) } : {}),
			...(changes.viewStates ? { viewStates: mergeViewStates(stored.viewStates, baseline.viewStates, changes.viewStates) } : {}),
		});
		const bars = this.captureBarPinnedViewContainers();
		this.baseline = {
			...baseline,
			...withChanges(baseline, changes, current),
			// The pinned view containers as the bars have them, without those that only the stored layout keeps, so that a bar that
			// does not change does not differ from the baseline
			...(changes.sideBarPinnedViewContainers ? { sideBarPinnedViewContainers: bars.sideBarPinnedViewContainers } : {}),
			...(changes.panelPinnedViewContainers ? { panelPinnedViewContainers: bars.panelPinnedViewContainers } : {}),
			...(changes.auxiliaryBarPinnedViewContainers ? { auxiliaryBarPinnedViewContainers: bars.auxiliaryBarPinnedViewContainers } : {}),
			...(changes.viewLocations ? { viewLocations: changes.viewLocations } : {}),
			...(changes.viewStates ? { viewStates: changes.viewStates } : {}),
		};
	}

	/**
	 * Applies a layout and makes it the active layout once its editors moved back (see {@link applyLayoutState}). Until then, the layout
	 * that was active, which is saved, stays the active layout, also when another window deletes it: making the default layout active
	 * meanwhile would drop the stored state of the default layout, and take what the window shows midway as its baseline.
	 * @returns whether the layout is active, which it is not when another window deleted it meanwhile: the window then keeps its
	 * arrangement as its default layout.
	 */
	private async activateLayout(layoutId: string): Promise<boolean> {
		this.activatingLayout = true;
		try {
			if (layoutId === DEFAULT_NAMED_LAYOUT_ID) {
				await this.applyDefaultLayout();
				return true;
			}
			await this.applyLayoutState(layoutId, this.readLayoutState(layoutId));
			const exists = this.hasStoredLayout(layoutId);
			this.setActiveLayout(exists ? layoutId : DEFAULT_NAMED_LAYOUT_ID);
			return exists;
		} finally {
			this.activatingLayout = false;
		}
	}

	/**
	 * Applies the stored state of the default layout, with where the editors were when the window left it, and makes it the active
	 * layout. While it is active, its state is what the window shows, except for an editor grid that does not apply, as an editor
	 * cannot move into fewer editor groups: the default layout keeps that grid until its editor groups change.
	 */
	private async applyDefaultLayout(): Promise<void> {
		const state = this.readDefaultLayoutState();
		const applied = await this.applyLayoutState(DEFAULT_NAMED_LAYOUT_ID, state ?? {});
		this.setActiveLayout(DEFAULT_NAMED_LAYOUT_ID);
		if (!applied && state?.editorGroups) {
			this.storeDefaultLayoutState({ editorGroups: state.editorGroups });
		}
	}

	/**
	 * Returns the state of the default layout as the window shows it, with the editor grid that it kept when it could not
	 * apply it, unless the editor groups changed since.
	 */
	private captureDefaultLayoutState(): INamedLayoutState {
		const state = this.captureState();
		const keptEditorGroups = this.readDefaultLayoutState()?.editorGroups;
		if (keptEditorGroups && this.baseline && !getChanges({ editorGroups: state.editorGroups }, this.baseline).editorGroups) {
			return { ...state, editorGroups: keptEditorGroups };
		}
		return state;
	}

	private setActiveLayout(id: string): void {
		this.activeLayoutId = id;
		this.storeActiveLayoutId();
		this.applyLayoutSettings();
		this.updateWindowViewLocations();
		this.updateWindowViewStates();
		this.updateWindowPinnedViewContainers();
		this.baseline = this.captureBaseline();
		this._onDidChangeActiveLayout.fire(this.activeLayout);
	}

	/**
	 * Gives the window the settings of the active named layout, or none while the default layout is active or named layouts are disabled.
	 */
	private applyLayoutSettings(): void {
		applyNamedLayoutSettings(this.configurationService, this.storageService, this.logService, this.isEnabled() ? this.activeLayoutId : undefined);
	}

	/**
	 * While a named layout is active, the bars of the parts have pinned view containers of the window's own, which are saved into the
	 * layout, so that pinning a view container changes neither the other layouts nor the other windows of the profile. While the
	 * default layout is active, and while named layouts are disabled, the bars share the pinned view containers of the profile, as
	 * without named layouts.
	 */
	private updateWindowPinnedViewContainers(): void {
		const own = this.isEnabled() && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID;
		for (const [, location] of PINNED_VIEW_CONTAINERS) {
			this.setWindowPinnedViewContainers(location, own ? this.paneCompositePartService.getPinnedViewContainers(location) : undefined);
		}
	}

	private setWindowPinnedViewContainers(location: ViewContainerLocation, pinnedViewContainers: readonly IPinnedViewContainerState[] | undefined): void {
		this.settingWindowPinnedViewContainers = true;
		try {
			this.paneCompositePartService.setWindowPinnedViewContainers(location, pinnedViewContainers);
		} finally {
			this.settingWindowPinnedViewContainers = false;
		}
		this.lastBarViewContainers.set(location, this.getBarViewContainers(location));
	}

	/**
	 * While a named layout is active, the window has its own view locations, which are saved into the layout, so that moving a view
	 * container or a view changes neither the other layouts nor the other windows of the profile. While the default layout is active,
	 * and while named layouts are disabled, the window shares those of the profile, as without named layouts. Call it before
	 * {@link updateWindowPinnedViewContainers}, so that view containers that move back to where the profile has them move while the
	 * bars still have the window's own pinned view containers.
	 */
	private updateWindowViewLocations(): void {
		const own = this.isEnabled() && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID;
		this.setWindowViewLocations(own ? this.viewDescriptorService.getViewLocationCustomizations() : undefined);
	}

	/**
	 * Gives the window its own view locations, or with `undefined`, makes it share those of the profile. A view container that moves to
	 * another part moves to another bar, and the bars store what they show, so the window gets its own pinned view containers first,
	 * so that a view container that moves does not change those of the profile.
	 */
	private setWindowViewLocations(viewLocations: IViewLocationCustomizations | undefined): void {
		if (viewLocations) {
			for (const [, location] of PINNED_VIEW_CONTAINERS) {
				this.setWindowPinnedViewContainers(location, this.paneCompositePartService.getPinnedViewContainers(location));
			}
		}
		this.settingWindowViewLocations = true;
		try {
			this.viewDescriptorService.setWindowViewLocationCustomizations(viewLocations);
		} finally {
			this.settingWindowViewLocations = false;
		}
	}

	/**
	 * While a named layout is active, the window has its own state of the views, which is saved with the layout, so that hiding, moving,
	 * collapsing or resizing a view changes neither the other layouts nor the other windows of the profile. While the default layout is
	 * active, and while named layouts are disabled, the window shares the state of the profile and of its workspace, as without named layouts.
	 */
	private updateWindowViewStates(): void {
		const own = this.isEnabled() && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID;
		this.setWindowViewStates(own ? this.viewDescriptorService.getViewStates() : undefined);
	}

	/**
	 * Gives the window its own state of the views, which applies, or with `undefined`, makes it share the state of the profile and of its
	 * workspace again.
	 */
	private setWindowViewStates(viewStates: IViewStates | undefined): void {
		this.viewDescriptorService.setWindowViewStates(viewStates);
	}

	private captureState(): INamedLayoutState {
		// Zen mode hides the parts, and a maximized editor group hides the other groups: what they show then is not the layout's
		const parts = this.layoutService.isZenModeActive() ? undefined : this.layoutService.getPartsLayoutState();
		const editorPart = this.editorGroupService.mainPart;

		return {
			...(parts ? { sideBar: parts.sideBar, panel: parts.panel, auxiliaryBar: parts.auxiliaryBar } : {}),
			...(editorPart.hasMaximizedGroup() ? {} : { editorGroups: toFractions(editorPart.getLayout()) }),
			...this.capturePinnedViewContainers(),
			viewLocations: this.viewDescriptorService.getViewLocationCustomizations(),
			viewStates: this.viewDescriptorService.getViewStates(),
		};
	}

	private capturePinnedViewContainers(): Pick<INamedLayoutState, typeof PINNED_VIEW_CONTAINERS[number][0]> {
		return {
			sideBarPinnedViewContainers: this.getPinnedViewContainers(ViewContainerLocation.Sidebar),
			panelPinnedViewContainers: this.getPinnedViewContainers(ViewContainerLocation.Panel),
			auxiliaryBarPinnedViewContainers: this.getPinnedViewContainers(ViewContainerLocation.AuxiliaryBar),
		};
	}

	/**
	 * Returns the state as the window shows it, with the pinned view containers as the bars have them (see {@link baseline}).
	 */
	private captureBaseline(): INamedLayoutState {
		return { ...this.captureState(), ...this.captureBarPinnedViewContainers() };
	}

	/**
	 * Returns the pinned view containers as the bars have them, also those that are not registered in their parts.
	 */
	private captureBarPinnedViewContainers(): Pick<INamedLayoutState, typeof PINNED_VIEW_CONTAINERS[number][0]> {
		return {
			sideBarPinnedViewContainers: this.paneCompositePartService.getPinnedViewContainers(ViewContainerLocation.Sidebar),
			panelPinnedViewContainers: this.paneCompositePartService.getPinnedViewContainers(ViewContainerLocation.Panel),
			auxiliaryBarPinnedViewContainers: this.paneCompositePartService.getPinnedViewContainers(ViewContainerLocation.AuxiliaryBar),
		};
	}

	/**
	 * Returns the pinned view containers of the bar of a part for the view containers that are registered in that part. A bar keeps
	 * others, such as those of extensions that are not installed, and unpins a view container before it drops it, as the view container
	 * is deregistered or moves to another part. They are not the user's to change: the stored layout keeps them as they are.
	 */
	private getPinnedViewContainers(location: ViewContainerLocation): IPinnedViewContainerState[] {
		return this.paneCompositePartService.getPinnedViewContainers(location).filter(({ id }) => this.isRegisteredIn(id, location));
	}

	/**
	 * Returns the pinned view containers of a state, each with only the view containers that are registered in its part (see {@link getPinnedViewContainers}).
	 */
	private getRegisteredPinnedViewContainers(state: INamedLayoutState): INamedLayoutState {
		const registered = (pinned: readonly IPinnedViewContainerState[] | undefined, location: ViewContainerLocation) => pinned?.filter(({ id }) => this.isRegisteredIn(id, location));
		const sideBarPinnedViewContainers = registered(state.sideBarPinnedViewContainers, ViewContainerLocation.Sidebar);
		const panelPinnedViewContainers = registered(state.panelPinnedViewContainers, ViewContainerLocation.Panel);
		const auxiliaryBarPinnedViewContainers = registered(state.auxiliaryBarPinnedViewContainers, ViewContainerLocation.AuxiliaryBar);
		return {
			...(sideBarPinnedViewContainers ? { sideBarPinnedViewContainers } : {}),
			...(panelPinnedViewContainers ? { panelPinnedViewContainers } : {}),
			...(auxiliaryBarPinnedViewContainers ? { auxiliaryBarPinnedViewContainers } : {}),
		};
	}

	private isRegisteredIn(id: string, location: ViewContainerLocation): boolean {
		const viewContainer = this.viewDescriptorService.getViewContainerById(id);
		return !!viewContainer && this.viewDescriptorService.getViewContainerLocation(viewContainer) === location;
	}

	/**
	 * Whether a view container is in another part than it was in when the window took its baseline, as the user moved it into this part.
	 * A view container that the window creates as the user moves a view into a part of its own is in its default part.
	 */
	private isMovedInto(id: string, location: ViewContainerLocation): boolean {
		const viewContainer = this.viewDescriptorService.getViewContainerById(id);
		const baselineLocation = this.baseline?.viewLocations?.viewContainerLocations[id] ?? (viewContainer ? this.viewDescriptorService.getDefaultViewContainerLocation(viewContainer) : null);
		return baselineLocation !== location;
	}

	/**
	 * Returns the view containers that the bar of a part stores, also those that are not registered, which it keeps. A bar stores the
	 * registered view containers that it adds to the pinned view containers that the window gets, so that they are those that it shows.
	 */
	private getBarViewContainers(location: ViewContainerLocation): Set<string> {
		return new Set(this.paneCompositePartService.getPinnedViewContainers(location).map(({ id }) => id));
	}

	/**
	 * Applies what of a state differs from what the window shows, so that the rest, such as the editor grid, stays as it is.
	 * A maximized editor group keeps the editor grid as it is. A view container that the window does not have does not count,
	 * as the part would show what it shows.
	 */
	private applyChanges(state: INamedLayoutState): void {
		// Changing the editor groups can restore a maximized part, so the parts compare with what shows after that
		const current = this.captureState();
		this.applyState(current.editorGroups ? getChangedParts({ editorGroups: state.editorGroups }, current) : {});

		// The view locations apply before the parts compare, as they create the view containers that a window created for views moved
		// into a part of their own, which a part can show
		this.applyState(getChangedParts({ viewLocations: state.viewLocations }, this.captureState()));

		// The state of the views of the layout, or else the window's as it is before the parts apply, such as when Zen mode ends
		const viewStates = state.viewStates ?? this.viewDescriptorService.getViewStates();

		const withoutMissingViewContainer = <T extends { readonly viewContainerId?: string }>(part: T): Omit<T, 'viewContainerId'> => {
			if (!part.viewContainerId || this.viewDescriptorService.getViewContainerById(part.viewContainerId)) {
				return part;
			}
			const { viewContainerId: _viewContainerId, ...rest } = part;
			return rest;
		};
		this.applyState(getChangedParts({
			...(state.sideBar ? { sideBar: withoutMissingViewContainer(state.sideBar) } : {}),
			...(state.panel ? { panel: withoutMissingViewContainer(state.panel) } : {}),
			...(state.auxiliaryBar ? { auxiliaryBar: withoutMissingViewContainer(state.auxiliaryBar) } : {}),
			sideBarPinnedViewContainers: state.sideBarPinnedViewContainers,
			panelPinnedViewContainers: state.panelPinnedViewContainers,
			auxiliaryBarPinnedViewContainers: state.auxiliaryBarPinnedViewContainers,
		}, this.captureState()));

		// The state of the views compares once the parts have their sizes, as the views resize with the parts, which changes the window's
		// own state also when it has the state of the layout: the sizes that the views had then apply again
		this.applyState(getChangedParts({ viewStates }, this.captureState()));
	}

	/**
	 * @returns whether the editor groups of the state applied, which they do not when an editor cannot move into fewer groups.
	 */
	private applyState(state: INamedLayoutState): boolean {
		// Changing the editor groups can restore a maximized part, so the parts apply last
		const editorGroupsApplied = this.applyEditorGroups(state);
		this.applyParts(state);
		return editorGroupsApplied;
	}

	/**
	 * Applies the state of a layout that becomes active: its editor grid, then where the editors of the main window were when the
	 * window left the layout last, if the grid applied, and then its parts, as showing an editor shows the editor area again, such
	 * as over a maximized panel. The editors show before the parts apply, so until the layout is active, the window has no baseline:
	 * what changes meanwhile is a change of neither the layout that was active, which is saved, nor of this one.
	 * @returns whether the editor groups of the state applied, which they do not when an editor cannot move into fewer groups.
	 */
	private async applyLayoutState(layoutId: string, state: INamedLayoutState): Promise<boolean> {
		this.baseline = undefined;
		if (this.activeLayoutId === DEFAULT_NAMED_LAYOUT_ID) {
			// What changes of the state of the views as the layout applies, such as the sizes of the views as the parts resize, changes the
			// window's own state rather than the state of the profile and of the workspace that the default layout shares
			this.setWindowViewStates(this.viewDescriptorService.getViewStates());
		}
		const editorGroupsApplied = this.applyEditorGroups(state);
		const placement = editorGroupsApplied ? this.readEditorPlacements().get(layoutId) : undefined;
		if (placement) {
			await restoreEditorPlacement(this.editorGroupService.mainPart, placement, () => this.isMainWindowFocused());
		}
		if (layoutId === DEFAULT_NAMED_LAYOUT_ID) {
			// The default layout shares the view locations of the profile, which its parts can show
			this.setWindowViewLocations(undefined);
		}
		this.applyParts(state);
		if (layoutId === DEFAULT_NAMED_LAYOUT_ID) {
			// And the state of the views of the profile and of the workspace, once its parts have their sizes
			this.setWindowViewStates(undefined);
		}
		return editorGroupsApplied;
	}

	private applyEditorGroups(state: INamedLayoutState): boolean {
		return state.editorGroups ? this.editorGroupService.mainPart.applyLayout(state.editorGroups) : true;
	}

	private applyParts(state: INamedLayoutState): void {
		// View containers move first, so that each part can show its view container, and the bars then get the pinned view containers
		// of the parts that the view containers are in
		if (state.viewLocations) {
			this.setWindowViewLocations(state.viewLocations);
		}

		// Zen mode hides the parts: a window that starts in Zen mode applies them when it ends
		const parts = this.layoutService.isZenModeActive() ? undefined : this.layoutService.getPartsLayoutState();
		if (parts && (state.sideBar || state.panel || state.auxiliaryBar)) {
			this.layoutService.applyPartsLayoutState({
				sideBar: state.sideBar ?? parts.sideBar,
				panel: state.panel ?? parts.panel,
				auxiliaryBar: state.auxiliaryBar ?? parts.auxiliaryBar
			});
		}

		for (const [key, location] of PINNED_VIEW_CONTAINERS) {
			const pinnedViewContainers = state[key];
			if (pinnedViewContainers) {
				this.setWindowPinnedViewContainers(location, pinnedViewContainers);
			}
		}

		// The state of the views applies once the parts have their sizes, which the sizes of the views are for
		if (state.viewStates) {
			this.setWindowViewStates(state.viewStates);
		}
	}

	/**
	 * A window that starts in Zen mode has no parts in its baseline, as Zen mode hides them. When Zen mode ends, it applies the parts
	 * of the active layout, which other windows can have changed meanwhile, and takes them into its baseline, so that saving writes
	 * only the parts that change after that.
	 */
	private onDidEndZenMode(): void {
		if (!this.baseline || this.baseline.sideBar || this.baseline.panel || this.baseline.auxiliaryBar) {
			return;
		}

		if (this.isEnabled() && this.activeLayoutId !== DEFAULT_NAMED_LAYOUT_ID) {
			const { sideBar, panel, auxiliaryBar } = this.readLayoutState(this.activeLayoutId);
			this.applyChanges({ sideBar, panel, auxiliaryBar });
		}

		const { sideBar, panel, auxiliaryBar } = this.captureState();
		this.baseline = { ...this.baseline, sideBar, panel, auxiliaryBar };
	}

	/**
	 * A window that starts with a maximized editor group has no editor grid in its baseline, as the maximized group hides the
	 * others. When the group is restored, the window takes its editor grid into its baseline, so that saving writes the grid
	 * only once it changes after that.
	 */
	private onDidRestoreMaximizedGroup(): void {
		if (!this.baseline || this.baseline.editorGroups) {
			return;
		}

		this.baseline = { ...this.baseline, editorGroups: this.captureState().editorGroups };
	}

	private isEnabled(): boolean {
		return this.configurationService.getValue(NAMED_LAYOUTS_ENABLED_SETTING) === true;
	}

	/**
	 * Ends Zen mode and restores a maximized editor group, which hide parts of the window's arrangement, so that the layout that is
	 * active is saved as it shows without them.
	 */
	private showFullArrangement(): void {
		if (this.layoutService.isZenModeActive()) {
			this.layoutService.toggleZenMode();
		}
		if (this.editorGroupService.mainPart.hasMaximizedGroup()) {
			this.editorGroupService.mainPart.toggleMaximizeGroup();
		}
	}

	private readStoredLayouts(): INamedLayout[] {
		const layouts: INamedLayout[] = [];
		for (const key of this.storageService.keys(StorageScope.APPLICATION)) {
			const id = key.startsWith(LAYOUT_STORAGE_KEY_PREFIX) && key.endsWith(LAYOUT_NAME_STORAGE_KEY_SUFFIX) ? key.slice(LAYOUT_STORAGE_KEY_PREFIX.length, -LAYOUT_NAME_STORAGE_KEY_SUFFIX.length) : undefined;
			const name = id && id !== DEFAULT_NAMED_LAYOUT_ID ? this.storageService.get(key, StorageScope.APPLICATION)?.trim() : undefined;
			if (id && name) {
				layouts.push({ id, name });
			}
		}
		return layouts;
	}

	private hasStoredLayout(id: string): boolean {
		return hasStoredLayout(this.storageService, id);
	}

	private readLayoutState(id: string): INamedLayoutState {
		return toNamedLayoutState(key => parse(this.storageService.get(layoutStorageKey(id, key), StorageScope.APPLICATION)));
	}

	private storeLayoutState(id: string, state: INamedLayoutState): void {
		for (const key of NAMED_LAYOUT_STATE_KEYS) {
			const value = state[key];
			if (value) {
				this.storageService.store(layoutStorageKey(id, key), JSON.stringify(value), StorageScope.APPLICATION, StorageTarget.MACHINE);
			}
		}
	}

	private storeActiveLayoutId(): void {
		if (this.activeLayoutId === DEFAULT_NAMED_LAYOUT_ID) {
			// While the default layout is active, its state is what the window shows
			this.storageService.remove(ACTIVE_LAYOUT_STORAGE_KEY, StorageScope.WORKSPACE);
			this.storageService.remove(DEFAULT_LAYOUT_STORAGE_KEY, StorageScope.WORKSPACE);
		} else {
			this.storageService.store(ACTIVE_LAYOUT_STORAGE_KEY, this.activeLayoutId, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	private readDefaultLayoutState(): INamedLayoutState | undefined {
		const value = parse(this.storageService.get(DEFAULT_LAYOUT_STORAGE_KEY, StorageScope.WORKSPACE));
		return isRecord(value) ? toNamedLayoutState(key => value[key]) : undefined;
	}

	private storeDefaultLayoutState({ sideBar, panel, auxiliaryBar, editorGroups }: INamedLayoutState): void {
		// The default layout shares the pinned view containers, the view locations and the state of the views of the profile
		this.storageService.store(DEFAULT_LAYOUT_STORAGE_KEY, JSON.stringify({ sideBar, panel, auxiliaryBar, editorGroups }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/** Stores where the editors of the main window are for the active layout, as the window leaves it. */
	private storeEditorPlacement(): void {
		const placements = this.readEditorPlacements();
		placements.set(this.activeLayoutId, captureEditorPlacement(this.editorGroupService.mainPart));
		this.storeEditorPlacements(placements);
	}

	/**
	 * Whether the main window is the window that has the focus, also when an embedded component of it has the focus, such as the
	 * integrated browser. Activating an editor group of the main window brings the main window to the front, which it should not
	 * over another window, also not over another application.
	 */
	private isMainWindowFocused(): boolean {
		return (this.hostService.hasFocus || hasExternalFocus()) && this.layoutService.activeContainer === this.layoutService.mainContainer;
	}

	/**
	 * Whether the focus is in the editors of the main window, also in what an editor shows outside of them, such as a webview. Layouts
	 * arrange the main window, so the editors of a detached editor window do not count.
	 */
	private hasMainEditorFocus(): boolean {
		const container = this.layoutService.getContainer(mainWindow, Parts.EDITOR_PART);
		const activeElement = getActiveElement();
		return !!container && !!activeElement && isAncestorUsingFlowTo(activeElement, container);
	}

	/**
	 * Focuses the active editor group of the main window when its editors had the focus before the window switched layouts, unless
	 * the focus moved elsewhere meanwhile: applying an editor grid that merges the group that has the focus leaves it on the window.
	 * Not while the layout hides the editor area, such as with a maximized panel, as focusing a group would show it again.
	 */
	private restoreEditorFocus(editorHadFocus: boolean): void {
		if (editorHadFocus && this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow) && (this.hasMainEditorFocus() || getActiveElement() === mainWindow.document.body)) {
			this.editorGroupService.mainPart.activeGroup.focus();
		}
	}

	/** Returns the stored editor placements of the default layout and of the named layouts that exist, as windows of other workspaces can have deleted others. */
	private readEditorPlacements(): Map<string, IEditorPlacement> {
		const placements = new Map<string, IEditorPlacement>();
		const value = parse(this.storageService.get(EDITOR_PLACEMENTS_STORAGE_KEY, StorageScope.WORKSPACE));
		if (isRecord(value)) {
			for (const [id, placement] of Object.entries(value)) {
				if ((id === DEFAULT_NAMED_LAYOUT_ID || this.hasStoredLayout(id)) && isEditorPlacement(placement)) {
					placements.set(id, placement);
				}
			}
		}
		return placements;
	}

	private storeEditorPlacements(placements: ReadonlyMap<string, IEditorPlacement>): void {
		if (placements.size) {
			this.storageService.store(EDITOR_PLACEMENTS_STORAGE_KEY, JSON.stringify(Object.fromEntries(placements)), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(EDITOR_PLACEMENTS_STORAGE_KEY, StorageScope.WORKSPACE);
		}
	}
}

function layoutStorageKey(id: string, key: NamedLayoutStateKey | 'name' | 'settings'): string {
	return `${LAYOUT_STORAGE_KEY_PREFIX}${id}.${key}`;
}

function hasStoredLayout(storageService: IStorageService, id: string): boolean {
	return id !== DEFAULT_NAMED_LAYOUT_ID && !!storageService.get(layoutStorageKey(id, 'name'), StorageScope.APPLICATION)?.trim();
}

/**
 * Returns the named layout that is active in the window, `undefined` while the default layout is active or named layouts are disabled.
 */
function getActiveNamedLayoutId(storageService: IStorageService, configurationService: IConfigurationService): string | undefined {
	const activeLayoutId = storageService.get(ACTIVE_LAYOUT_STORAGE_KEY, StorageScope.WORKSPACE);
	return configurationService.getValue(NAMED_LAYOUTS_ENABLED_SETTING) === true && activeLayoutId && hasStoredLayout(storageService, activeLayoutId) ? activeLayoutId : undefined;
}

/**
 * Stores the settings of each named layout with the layout, under its own key, as the content of its settings file.
 * A layout that has no settings stored has none.
 */
export class NamedLayoutSettingsStore implements ILayoutSettingsStore {

	constructor(private readonly storageService: IStorageService) { }

	getSettings(layoutId: string): string | undefined {
		return hasStoredLayout(this.storageService, layoutId) ? this.storageService.get(layoutStorageKey(layoutId, 'settings'), StorageScope.APPLICATION, '{}') : undefined;
	}

	setSettings(layoutId: string, content: string): void {
		if (!hasStoredLayout(this.storageService, layoutId)) {
			throw createFileSystemProviderError(localize('unknownLayoutSettings', "The layout does not exist."), FileSystemProviderErrorCode.FileNotFound);
		}
		this.storageService.store(layoutStorageKey(layoutId, 'settings'), content, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	/**
	 * Whether the given key of the application storage stores the name or the settings of a named layout.
	 */
	static isSettingsStorageKey(key: string): boolean {
		return key.startsWith(LAYOUT_STORAGE_KEY_PREFIX) && (key.endsWith(LAYOUT_NAME_STORAGE_KEY_SUFFIX) || key.endsWith('.settings'));
	}
}

/**
 * Gives the window the settings of the given named layout, which take precedence over user and workspace settings in this window,
 * or none without a named layout.
 */
function applyNamedLayoutSettings(configurationService: IWorkbenchConfigurationService, storageService: IStorageService, logService: ILogService, layoutId: string | undefined): void {
	const name = layoutId && hasStoredLayout(storageService, layoutId) ? storageService.get(layoutStorageKey(layoutId, 'name'), StorageScope.APPLICATION)!.trim() : undefined;
	if (!layoutId || !name) {
		configurationService.setLayoutSettings(undefined);
		return;
	}

	const resource = getLayoutSettingsResource(layoutId);
	const content = storageService.get(layoutStorageKey(layoutId, 'settings'), StorageScope.APPLICATION, '{}');
	configurationService.setLayoutSettings({ name, resource }, parseLayoutSettings(content, resource.toString(), logService));
}

/**
 * Gives a window that starts with a named layout active the settings of the layout, before the workbench renders, so that it does not
 * show the settings without the layout first. The named layouts service is created only after the window restored.
 */
export function applyNamedLayoutSettingsAtStartup(configurationService: IWorkbenchConfigurationService, storageService: IStorageService, logService: ILogService): void {
	applyNamedLayoutSettings(configurationService, storageService, logService, getActiveNamedLayoutId(storageService, configurationService));
}

/**
 * While no named layout is active in a window, as named layouts are disabled or the active one was deleted in another window, the window
 * shares the view locations, the state of the views and the pinned view containers of the profile. A window that still has its own, from
 * a named layout that was active, gives them up as it starts, before the bars read their pinned view containers as the workbench renders,
 * so that the window does not show them until the named layouts service is created. The view locations go first, so that a view container
 * that moves back to where the profile has it moves while the bars still have the window's own pinned view containers.
 *
 * While a named layout is active, the window has its own state of the views from the start, which is a copy of the state that it shares
 * when it has none, as it closed while named layouts were disabled, so that what changes as the workbench restores, such as the sizes of
 * the views as the parts get their sizes, and as the layout applies once the window restored, does not change the shared state that the
 * default layout keeps.
 */
export function initializeWindowViews(storageService: IStorageService, configurationService: IConfigurationService, viewDescriptorService: IViewDescriptorService, paneCompositePartService: IPaneCompositePartService): void {
	if (getActiveNamedLayoutId(storageService, configurationService)) {
		viewDescriptorService.setWindowViewStates(viewDescriptorService.getViewStates());
		return;
	}

	viewDescriptorService.setWindowViewLocationCustomizations(undefined);
	viewDescriptorService.setWindowViewStates(undefined);
	for (const [, location] of PINNED_VIEW_CONTAINERS) {
		paneCompositePartService.setWindowPinnedViewContainers(location, undefined);
	}
}

function toLayoutName(name: string): string {
	const layoutName = name.trim();
	if (!layoutName) {
		throw new Error('A layout needs a name.');
	}
	return layoutName;
}

/**
 * Returns the layout of editor groups with the sizes of the groups in each row or column as fractions of their sum.
 * Applying a layout sizes the groups in proportion to their sizes. The fractions keep four decimals, so that they
 * still add up to one and applying them gives the same sizes, up to whole pixels.
 */
function toFractions(layout: EditorGroupLayout): EditorGroupLayout {
	const toGroups = (groups: readonly GroupLayoutArgument[]): GroupLayoutArgument[] => {
		const total = groups.reduce((sum, group) => sum + (group.size ?? 0), 0);
		return groups.map(group => ({
			...(total && group.size ? { size: Math.round(group.size / total * 10000) / 10000 } : {}),
			...(group.groups ? { groups: toGroups(group.groups) } : {})
		}));
	};

	return { orientation: layout.orientation, groups: toGroups(layout.groups) };
}

/**
 * Whether two layouts of editor groups have the same rows and columns, with sizes that differ by less than a hundredth,
 * as applying a layout sizes the groups in whole pixels.
 */
function isSameEditorGroupLayout(layout: EditorGroupLayout, other: EditorGroupLayout | undefined): boolean {
	const isSameGroups = (groups: readonly GroupLayoutArgument[], otherGroups: readonly GroupLayoutArgument[] | undefined): boolean => {
		if (!otherGroups || groups.length !== otherGroups.length) {
			return false;
		}
		return groups.every((group, index) => {
			const otherGroup = otherGroups[index];
			return Math.abs((group.size ?? 0) - (otherGroup.size ?? 0)) < 0.01 && (group.groups ? isSameGroups(group.groups, otherGroup.groups) : !otherGroup.groups);
		});
	};

	return !!other && layout.orientation === other.orientation && isSameGroups(layout.groups, other.groups);
}

/**
 * Returns the values of a part that differ from another part, or undefined when none differ. A value that the part does not have,
 * such as a view container when it shows none, does not differ.
 */
function getPartChanges<T extends object>(part: T, other: T | undefined): Partial<T> | undefined {
	const changes = Object.entries(part).filter(([key, value]) => !equals(value, other?.[key as keyof T]));
	return changes.length ? Object.fromEntries(changes) as Partial<T> : undefined;
}

/**
 * Returns the values of the parts of a state that differ from another state, and the editor groups, pinned view containers and view
 * locations when they differ.
 */
function getChanges(state: INamedLayoutState, other: INamedLayoutState): INamedLayoutChanges {
	const sideBar = state.sideBar && getPartChanges(state.sideBar, other.sideBar);
	const panel = state.panel && getPartChanges(state.panel, other.panel);
	const auxiliaryBar = state.auxiliaryBar && getPartChanges(state.auxiliaryBar, other.auxiliaryBar);
	const differs = <T>(value: T | undefined, otherValue: T | undefined): value is T => value !== undefined && !equals(value, otherValue);

	return {
		...(sideBar ? { sideBar } : {}),
		...(panel ? { panel } : {}),
		...(auxiliaryBar ? { auxiliaryBar } : {}),
		...(state.editorGroups && !isSameEditorGroupLayout(state.editorGroups, other.editorGroups) ? { editorGroups: state.editorGroups } : {}),
		...(differs(state.sideBarPinnedViewContainers, other.sideBarPinnedViewContainers) ? { sideBarPinnedViewContainers: state.sideBarPinnedViewContainers } : {}),
		...(differs(state.panelPinnedViewContainers, other.panelPinnedViewContainers) ? { panelPinnedViewContainers: state.panelPinnedViewContainers } : {}),
		...(differs(state.auxiliaryBarPinnedViewContainers, other.auxiliaryBarPinnedViewContainers) ? { auxiliaryBarPinnedViewContainers: state.auxiliaryBarPinnedViewContainers } : {}),
		...(differs(state.viewLocations, other.viewLocations) ? { viewLocations: state.viewLocations } : {}),
		...(differs(state.viewStates, other.viewStates) ? { viewStates: state.viewStates } : {}),
	};
}

/**
 * Returns the parts of a state that have values that differ from another state, and the editor groups, pinned view containers and view
 * locations when they differ.
 */
function getChangedParts(state: INamedLayoutState, other: INamedLayoutState): INamedLayoutState {
	const changes = getChanges(state, other);

	return {
		...(changes.sideBar ? { sideBar: state.sideBar } : {}),
		...(changes.panel ? { panel: state.panel } : {}),
		...(changes.auxiliaryBar ? { auxiliaryBar: state.auxiliaryBar } : {}),
		...(changes.editorGroups ? { editorGroups: changes.editorGroups } : {}),
		...(changes.sideBarPinnedViewContainers ? { sideBarPinnedViewContainers: changes.sideBarPinnedViewContainers } : {}),
		...(changes.panelPinnedViewContainers ? { panelPinnedViewContainers: changes.panelPinnedViewContainers } : {}),
		...(changes.auxiliaryBarPinnedViewContainers ? { auxiliaryBarPinnedViewContainers: changes.auxiliaryBarPinnedViewContainers } : {}),
		...(changes.viewLocations ? { viewLocations: changes.viewLocations } : {}),
		...(changes.viewStates ? { viewStates: changes.viewStates } : {}),
	};
}

/**
 * Returns what of a state changed: each part with the values that changed, or as it is now when the state does not have the part,
 * and the editor groups when they changed.
 */
function withChanges(state: INamedLayoutState, changes: INamedLayoutChanges, current: INamedLayoutState): INamedLayoutState {
	const withPartChanges = <T extends object>(part: T | undefined, partChanges: Partial<T> | undefined, currentPart: T | undefined): T | undefined => {
		if (!partChanges) {
			return undefined;
		}
		return part ? { ...part, ...partChanges } : currentPart;
	};
	const sideBar = withPartChanges(state.sideBar, changes.sideBar, current.sideBar);
	const panel = withPartChanges(state.panel, changes.panel, current.panel);
	const auxiliaryBar = withPartChanges(state.auxiliaryBar, changes.auxiliaryBar, current.auxiliaryBar);

	return {
		...(sideBar ? { sideBar } : {}),
		...(panel ? { panel } : {}),
		...(auxiliaryBar ? { auxiliaryBar } : {}),
		...(changes.editorGroups ? { editorGroups: changes.editorGroups } : {}),
	};
}

/**
 * Returns the pinned view containers that changed since a baseline, each merged into those of a stored state (see {@link mergePinnedViewContainers}).
 */
function withPinnedViewContainerChanges(stored: INamedLayoutState, baseline: INamedLayoutState, changes: INamedLayoutChanges): INamedLayoutState {
	return {
		...(changes.sideBarPinnedViewContainers ? { sideBarPinnedViewContainers: mergePinnedViewContainers(stored.sideBarPinnedViewContainers, baseline.sideBarPinnedViewContainers, changes.sideBarPinnedViewContainers) } : {}),
		...(changes.panelPinnedViewContainers ? { panelPinnedViewContainers: mergePinnedViewContainers(stored.panelPinnedViewContainers, baseline.panelPinnedViewContainers, changes.panelPinnedViewContainers) } : {}),
		...(changes.auxiliaryBarPinnedViewContainers ? { auxiliaryBarPinnedViewContainers: mergePinnedViewContainers(stored.auxiliaryBarPinnedViewContainers, baseline.auxiliaryBarPinnedViewContainers, changes.auxiliaryBarPinnedViewContainers) } : {}),
	};
}

/**
 * Returns stored pinned view containers with what a window changed of them since its baseline, so that what another window changed of
 * the other view containers stays, as for the values of a part: the view containers that the window pinned, unpinned or added, and its
 * order only when it reordered the view containers. A view container that the window no longer has, as it was deregistered or moved
 * to another part, is not a change, and the stored view containers that the window does not have stay in their place.
 */
function mergePinnedViewContainers(stored: readonly IPinnedViewContainerState[] | undefined, baseline: readonly IPinnedViewContainerState[] | undefined, current: readonly IPinnedViewContainerState[]): IPinnedViewContainerState[] {
	if (!stored || !baseline) {
		return withPinnedViewContainers(stored, current);
	}

	const changed = current.filter(viewContainer => baseline.find(({ id }) => id === viewContainer.id)?.pinned !== viewContainer.pinned);
	const getChanged = (id: string) => changed.find(viewContainer => viewContainer.id === id);
	const commonOrder = (pinned: readonly IPinnedViewContainerState[], other: readonly IPinnedViewContainerState[]) => pinned.filter(({ id }) => other.some(viewContainer => viewContainer.id === id)).map(({ id }) => id);
	if (!equals(commonOrder(current, baseline), commonOrder(baseline, current))) {
		// The window's order, with whether the view containers that it did not pin or unpin are pinned as stored
		return withPinnedViewContainers(stored, current.map(viewContainer => getChanged(viewContainer.id) ?? { ...viewContainer, pinned: stored.find(({ id }) => id === viewContainer.id)?.pinned ?? viewContainer.pinned }));
	}

	// The stored order, with the view containers that the window added, each after the one that it follows
	const result = stored.map(viewContainer => {
		const changedViewContainer = getChanged(viewContainer.id);
		return changedViewContainer ? { ...viewContainer, pinned: changedViewContainer.pinned } : viewContainer;
	});
	current.forEach((viewContainer, index) => {
		if (!result.some(({ id }) => id === viewContainer.id)) {
			result.splice(index === 0 ? 0 : result.findIndex(({ id }) => id === current[index - 1].id) + 1, 0, viewContainer);
		}
	});
	return result;
}

/**
 * Returns stored view locations with the view containers and views that a window moved since its baseline, so that what another window
 * moved of the others stays, also the view containers and views that the window does not have, as for the values of a part. A view
 * container or a view that the window moved back to where it is by default is removed from them. A view container that a window created
 * for views moved into a part of their own keeps its location while a view of the merged locations is in it, as without it, no window
 * could create it again: one window removes it as the user moves the last of its views out, while another can move another view into it.
 * Its location is the stored one, as another window can have moved it, else the one of the baseline: a view container that the window
 * has with the location of its baseline, the merged locations have unless another window removed it, and one that the window moved
 * or created since, they have anyway.
 * @param isGeneratedViewContainer whether a view container is one that windows create for views moved into a part of their own.
 */
function mergeViewLocations(stored: IViewLocationCustomizations | undefined, baseline: IViewLocationCustomizations | undefined, current: IViewLocationCustomizations, isGeneratedViewContainer: (id: string) => boolean): IViewLocationCustomizations {
	if (!stored || !baseline) {
		return current;
	}

	const merge = <T>(storedEntries: { readonly [id: string]: T }, baselineEntries: { readonly [id: string]: T }, currentEntries: { readonly [id: string]: T }) => {
		const result = new Map(Object.entries(storedEntries));
		for (const id of new Set([...Object.keys(baselineEntries), ...Object.keys(currentEntries)])) {
			const value = Object.hasOwn(currentEntries, id) ? currentEntries[id] : undefined;
			if (value !== (Object.hasOwn(baselineEntries, id) ? baselineEntries[id] : undefined)) {
				if (value === undefined) {
					result.delete(id);
				} else {
					result.set(id, value);
				}
			}
		}
		return Object.fromEntries(result);
	};
	const viewContainerLocations = merge(stored.viewContainerLocations, baseline.viewContainerLocations, current.viewContainerLocations);
	const viewLocations = merge(stored.viewLocations, baseline.viewLocations, current.viewLocations);
	for (const viewContainerId of new Set(Object.values(viewLocations))) {
		if (!Object.hasOwn(viewContainerLocations, viewContainerId) && isGeneratedViewContainer(viewContainerId)) {
			const locations = [stored, baseline].find(candidate => Object.hasOwn(candidate.viewContainerLocations, viewContainerId));
			if (locations) {
				viewContainerLocations[viewContainerId] = locations.viewContainerLocations[viewContainerId];
			}
		}
	}
	return { viewContainerLocations, viewLocations };
}

/**
 * Returns the stored state of the views with the view containers whose views a window changed since its baseline, so that what another
 * window changed of the views of the others stays, also of view containers that the window does not have. The views of a view container
 * stay together, as their order is one of the whole view container.
 */
function mergeViewStates(stored: IViewStates | undefined, baseline: IViewStates | undefined, current: IViewStates): IViewStates {
	if (!stored || !baseline) {
		return current;
	}

	const result: Record<string, IViewStates[string]> = { ...stored };
	for (const [viewContainerId, viewStates] of Object.entries(current)) {
		if (!equals(viewStates, Object.hasOwn(baseline, viewContainerId) ? baseline[viewContainerId] : undefined)) {
			result[viewContainerId] = viewStates;
		}
	}
	return result;
}

/**
 * Returns pinned view containers in which the given view containers, which a bar added, are as the bar adds them, pinned, at the index
 * where the bar has them, so that the user unpinning one is a change. The other view containers stay as they are.
 */
function withRegisteredViewContainers(pinned: readonly IPinnedViewContainerState[], current: readonly IPinnedViewContainerState[], ids: ReadonlySet<string>): IPinnedViewContainerState[] {
	const result = pinned.filter(({ id }) => !ids.has(id));
	current.forEach((viewContainer, index) => {
		if (ids.has(viewContainer.id)) {
			result.splice(Math.min(index, result.length), 0, { ...viewContainer, pinned: true });
		}
	});
	return result;
}

/**
 * Returns the pinned view containers of a bar as they are now, with the view containers that only a state has, such as those of
 * extensions that are not installed in the profile, each after the view container that it follows in the state.
 */
function withPinnedViewContainers(state: readonly IPinnedViewContainerState[] | undefined, current: readonly IPinnedViewContainerState[]): IPinnedViewContainerState[] {
	const result = [...current];
	let index = 0;
	for (const viewContainer of state ?? []) {
		const currentIndex = result.findIndex(({ id }) => id === viewContainer.id);
		if (currentIndex === -1) {
			result.splice(index++, 0, viewContainer);
		} else {
			index = currentIndex + 1;
		}
	}
	return result;
}

function parse(value: string | undefined): unknown {
	if (!value) {
		return undefined;
	}

	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns the parts of a state that are valid, so that a part that is not valid keeps what it shows when the state applies.
 */
function toNamedLayoutState(read: (key: NamedLayoutStateKey) => unknown): INamedLayoutState {
	const sideBar = read('sideBar');
	const panel = read('panel');
	const auxiliaryBar = read('auxiliaryBar');
	const editorGroups = read('editorGroups');
	const sideBarPinnedViewContainers = read('sideBarPinnedViewContainers');
	const panelPinnedViewContainers = read('panelPinnedViewContainers');
	const auxiliaryBarPinnedViewContainers = read('auxiliaryBarPinnedViewContainers');
	const viewLocations = read('viewLocations');
	const viewStates = read('viewStates');

	return {
		...(isSideBarState(sideBar) ? { sideBar } : {}),
		...(isPanelState(panel) ? { panel } : {}),
		...(isAuxiliaryBarState(auxiliaryBar) ? { auxiliaryBar } : {}),
		...(isEditorGroupLayout(editorGroups) ? { editorGroups } : {}),
		...(isPinnedViewContainers(sideBarPinnedViewContainers) ? { sideBarPinnedViewContainers } : {}),
		...(isPinnedViewContainers(panelPinnedViewContainers) ? { panelPinnedViewContainers } : {}),
		...(isPinnedViewContainers(auxiliaryBarPinnedViewContainers) ? { auxiliaryBarPinnedViewContainers } : {}),
		...(isViewLocations(viewLocations) ? { viewLocations } : {}),
		...(isViewStates(viewStates) ? { viewStates } : {}),
	};
}

function isPinnedViewContainers(value: unknown): value is IPinnedViewContainerState[] {
	return Array.isArray(value) && value.every(item => isRecord(item) && typeof item.id === 'string' && typeof item.pinned === 'boolean' && (item.order === undefined || typeof item.order === 'number'));
}

function isViewLocations(value: unknown): value is IViewLocationCustomizations {
	return isRecord(value)
		&& isRecord(value.viewContainerLocations) && Object.values(value.viewContainerLocations).every(location => location === ViewContainerLocation.Sidebar || location === ViewContainerLocation.Panel || location === ViewContainerLocation.AuxiliaryBar)
		&& isRecord(value.viewLocations) && Object.values(value.viewLocations).every(viewContainerId => typeof viewContainerId === 'string');
}

/** Whether a value is the state of the views of view containers, with the values that a view container stores for each of its views. */
function isViewStates(value: unknown): value is IViewStates {
	const isOrder = (order: unknown) => order === undefined || typeof order === 'number';
	return isRecord(value) && Object.values(value).every(viewStates => isRecord(viewStates)
		&& Array.isArray(viewStates.global) && viewStates.global.every(state => isRecord(state) && typeof state.id === 'string' && typeof state.isHidden === 'boolean' && isOrder(state.order))
		&& isRecord(viewStates.workspace) && Object.values(viewStates.workspace).every(state => isRecord(state) && typeof state.collapsed === 'boolean' && typeof state.isHidden === 'boolean' && (state.size === undefined || isSize(state.size)) && isOrder(state.order)));
}

/** Whether a value is a size that can apply. Stored JSON can have sizes such as `1e999`, which parse as infinite. */
function isSize(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Whether a value has what each part stores. */
function hasPartState(value: unknown): value is Record<string, unknown> {
	return isRecord(value) && typeof value.visible === 'boolean' && isSize(value.size) && (value.viewContainerId === undefined || typeof value.viewContainerId === 'string');
}

function isSideBarState(value: unknown): value is IPartsLayoutState['sideBar'] {
	return hasPartState(value);
}

function isPanelState(value: unknown): value is IPartsLayoutState['panel'] {
	return hasPartState(value) && typeof value.maximized === 'boolean' && [Position.LEFT, Position.RIGHT, Position.BOTTOM, Position.TOP].includes(value.position as Position);
}

function isAuxiliaryBarState(value: unknown): value is IPartsLayoutState['auxiliaryBar'] {
	return hasPartState(value) && typeof value.maximized === 'boolean';
}

function isGroupLayoutArgument(value: unknown): value is GroupLayoutArgument {
	// The grid turns a nested row or column with fewer than two groups into a single group, so the groups in it would not count
	return isRecord(value) && (value.size === undefined || isSize(value.size)) && (value.groups === undefined || isGroupLayoutArguments(value.groups, 2));
}

function isGroupLayoutArguments(value: unknown, minimumLength: number): value is GroupLayoutArgument[] {
	return Array.isArray(value) && value.length >= minimumLength && value.every(isGroupLayoutArgument);
}

function isEditorGroupLayout(value: unknown): value is EditorGroupLayout {
	return isRecord(value) && (value.orientation === GroupOrientation.HORIZONTAL || value.orientation === GroupOrientation.VERTICAL) && isGroupLayoutArguments(value.groups, 1);
}
