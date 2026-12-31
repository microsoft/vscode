/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isAncestorUsingFlowTo, setParentFlowTo } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { IStringDictionary } from '../../../../../base/common/collections.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { IViewContainerViewStates, IViewDescriptorService, IViewLocationCustomizations, IViewStates, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IPaneComposite } from '../../../../common/panecomposite.js';
import { ILayoutSettings } from '../../../../services/configuration/common/configuration.js';
import { EditorGroupLayout, GroupLayoutArgument, GroupOrientation, IEditorGroup, IEditorGroupsService, IEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IPartsLayoutState, IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService, IPinnedViewContainerState } from '../../../../services/panecomposite/browser/panecomposite.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { NAMED_LAYOUTS_ENABLED_SETTING } from '../../browser/namedLayouts.js';
import { initializeWindowViews, NamedLayoutsService } from '../../browser/namedLayoutsService.js';

suite('NamedLayoutsService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const LAYOUT_STORAGE_KEY_PREFIX = 'workbench.namedLayouts.layout.';

	/** Gives the editors element of each window an ID of its own, as what shows outside of the editors flows to them by ID. */
	let editorsElementIds = 0;

	function partsState(sideBarVisible: boolean, panelPosition: Position, viewContainerId = 'workbench.view.explorer'): IPartsLayoutState {
		return {
			sideBar: { visible: sideBarVisible, size: 300, viewContainerId },
			panel: { visible: true, size: 250, position: panelPosition, maximized: false },
			auxiliaryBar: { visible: false, size: 300, maximized: false }
		};
	}

	const singleGroup: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{ size: 1 }] };
	const twoGroups: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{ size: 0.5 }, { size: 0.5 }] };
	const threeGroups: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{ size: 0.3333 }, { size: 0.3333 }, { size: 0.3333 }] };

	const explorer: IPinnedViewContainerState = { id: 'workbench.view.explorer', pinned: true };
	const search: IPinnedViewContainerState = { id: 'workbench.view.search', pinned: true };
	const gitlens: IPinnedViewContainerState = { id: 'gitlens', pinned: true };

	/** The pinned view containers of the profile, which a layout stores when the window does not change them. */
	const profilePinned = {
		sideBarPinnedViewContainers: [explorer, search],
		panelPinnedViewContainers: [{ id: 'terminal', pinned: true }],
		auxiliaryBarPinnedViewContainers: [],
	};

	/** View locations without a view container or a view that the user moved, as the profile has them unless a test moves one. */
	const noViewLocations: IViewLocationCustomizations = { viewContainerLocations: {}, viewLocations: {} };
	const noViewStates: IViewStates = {};

	function defaultLayoutState(storageService: TestStorageService): { editorGroups?: EditorGroupLayout } | null {
		return JSON.parse(storageService.get('workbench.namedLayouts.defaultLayout', StorageScope.WORKSPACE) ?? 'null');
	}

	/** A configuration service with the settings of the named layout that the window got last. */
	class TestLayoutConfigurationService extends TestConfigurationService {
		layoutSettings: ILayoutSettings | undefined;
		layoutConfiguration: IStringDictionary<unknown> = {};
		readonly onDidChangeLayoutSettings = Event.None;

		setLayoutSettings(layout: ILayoutSettings | undefined, lastKnownSettings?: IStringDictionary<unknown>): void {
			this.layoutSettings = layout;
			this.layoutConfiguration = layout ? lastKnownSettings ?? this.layoutConfiguration : {};
		}
	}

	/**
	 * An editor group of the main window with its editors, which are pinned and not sticky, as an editor group moves and opens them.
	 * Opening an editor shows it, which shows the editor area again over a maximized panel, as the layout does.
	 */
	class TestEditorGroup {
		private static nextId = 1;

		readonly id = TestEditorGroup.nextId++;
		readonly stickyCount = 0;
		editors: EditorInput[] = [];
		activeEditor: EditorInput | null = null;

		constructor(private readonly host: { focus(): void; showEditor(): void; onWillOpenEditor?(): void }) { }

		get count(): number { return this.editors.length; }
		getEditors(): EditorInput[] { return [...this.editors]; }
		getIndexOfEditor(editor: EditorInput): number { return this.editors.indexOf(editor); }
		isSticky(): boolean { return false; }
		focus(): void { this.host.focus(); }

		add(editor: EditorInput, index = this.editors.length): void {
			if (!this.editors.includes(editor)) {
				this.editors.splice(index, 0, editor);
			}
			this.activeEditor ??= editor;
		}

		moveEditor(editor: EditorInput, target: IEditorGroup, options?: IEditorOptions): boolean {
			assert.ok(target instanceof TestEditorGroup);
			this.editors = this.editors.filter(candidate => candidate !== editor);
			if (this.activeEditor === editor) {
				this.activeEditor = this.editors[0] ?? null;
			}
			target.add(editor, options?.index);
			return true;
		}

		async openEditor(editor: EditorInput): Promise<undefined> {
			this.host.onWillOpenEditor?.();
			this.add(editor);
			this.activeEditor = editor;
			this.host.showEditor();
			return undefined;
		}
	}

	function countGroups(groups: readonly GroupLayoutArgument[]): number {
		return groups.reduce((sum, group) => sum + (group.groups ? countGroups(group.groups) : 1), 0);
	}

	/** An editor on a file, as the window restores it: a new instance that shows the same. */
	function fileEditor(path: string): EditorInput {
		return upcastPartial<EditorInput>({ typeId: 'file', resource: URI.file(path), canMove: () => true, hasCapability: () => false });
	}

	/**
	 * A window whose parts and editor groups show what was applied last, and whose Zen mode hides the parts until it ends.
	 * A part keeps the view container that it shows when what applies has none that the window has. Applying editor groups
	 * restores a maximized panel, as it activates an editor group. A maximized editor group reports the size of all groups
	 * together, as the grid does. The bars of the parts show the pinned view containers of the window while it has its own,
	 * and else those of the profile. With `restore`, the window starts with that layout active, as stored, and with the
	 * arrangement that it restores itself. With `defaultLayout`, the stored state of the default layout. With
	 * `missingViewContainers`, the view containers that the window does not have. With `disabled`, named layouts are
	 * disabled, and with `sideBarWindowPinned`, the window has its own pinned view containers of the side bar, as stored
	 * for its workspace. With `otherViewContainers`, registered view containers that the pinned view containers of the bars do not
	 * have, which a bar adds, pinned, to those that the window gets. The layout service reports the window restored, including its
	 * editors, once `whenRestored` resolves. The editor groups have editors: applying fewer groups merges the editors of the others into
	 * the last one that stays, and applying more adds empty groups, as the editor part does. The editors of the main window are a DOM
	 * element, which has the focus when a group has it. Merging groups moves the focus out of the editors, onto the window, and
	 * activating or focusing a group or opening an editor shows the editor area again over a maximized panel, as the layout does.
	 */
	function createWindow(restore?: { layout: Record<string, unknown>; defaultLayout?: Record<string, unknown>; zenMode?: boolean; groupMaximized?: boolean; parts?: IPartsLayoutState; editorGroups?: EditorGroupLayout; missingViewContainers?: string[]; disabled?: boolean; sideBarWindowPinned?: IPinnedViewContainerState[]; windowViewLocations?: IViewLocationCustomizations; windowViewStates?: IViewStates; otherViewContainers?: string[]; whenRestored?: Promise<void> }) {
		const storageService = store.add(new TestStorageService());
		const configurationService = new TestLayoutConfigurationService({ [NAMED_LAYOUTS_ENABLED_SETTING]: !restore?.disabled });
		const onDidChangeZenMode = store.add(new Emitter<boolean>());
		const onDidChangeGroupMaximized = store.add(new Emitter<boolean>());
		const onDidChangeViewContainers = store.add(new Emitter<{ added: { container: ViewContainer; location: ViewContainerLocation }[]; removed: { container: ViewContainer; location: ViewContainerLocation }[] }>());
		const editorsElement = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		editorsElement.tabIndex = 0;
		editorsElement.id = `named-layouts-test-editors-${editorsElementIds++}`;
		store.add(toDisposable(() => editorsElement.remove()));
		/** Shows the editor area again over a maximized panel, as the layout does when an editor shows or a group activates. */
		const showEditor = () => {
			if (window.parts.panel.maximized) {
				window.parts = { ...window.parts, panel: { ...window.parts.panel, maximized: false } };
			}
		};
		const createGroup = () => new TestEditorGroup({ focus: () => { editorsElement.focus(); showEditor(); }, showEditor, onWillOpenEditor: () => window.onWillOpenEditor?.() });
		const groups = Array.from({ length: countGroups((restore?.editorGroups ?? singleGroup).groups) }, createGroup);
		const window = {
			parts: restore?.parts ?? partsState(true, Position.BOTTOM),
			partsApplied: 0,
			/** What changes as the parts apply, such as the sizes of the views, which resize with the parts. */
			onPartsApplied: undefined as (() => void) | undefined,
			missingViewContainers: new Set(restore?.missingViewContainers),
			/** The parts of the view containers that are not in the primary side bar by default. */
			viewContainerLocations: new Map<string, ViewContainerLocation>([['terminal', ViewContainerLocation.Panel]]),
			/** Where the user moved view containers and views for the profile, and for the window while it has its own. */
			profileViewLocations: noViewLocations,
			windowViewLocations: restore?.windowViewLocations,
			/** The state of the views of the view containers for the profile and the workspace, and for the window while it has its own. */
			profileViewStates: noViewStates,
			windowViewStates: restore?.windowViewStates,
			/** The state of the views as the window had it each time it applied, with how often the parts had applied then. */
			viewStatesApplied: [] as { viewStates: IViewStates | undefined; partsApplied: number }[],
			/** Whether the window got its own or shared view locations and state of the views, in order. */
			viewsGiven: [] as string[],
			/** Registered view containers that the pinned view containers of the bars do not have. */
			otherViewContainers: new Set(restore?.otherViewContainers),
			profilePinned: new Map<ViewContainerLocation, readonly IPinnedViewContainerState[]>([
				[ViewContainerLocation.Sidebar, profilePinned.sideBarPinnedViewContainers],
				[ViewContainerLocation.Panel, profilePinned.panelPinnedViewContainers],
				[ViewContainerLocation.AuxiliaryBar, profilePinned.auxiliaryBarPinnedViewContainers],
			]),
			windowPinned: new Map<ViewContainerLocation, readonly IPinnedViewContainerState[]>(restore?.sideBarWindowPinned ? [[ViewContainerLocation.Sidebar, restore.sideBarWindowPinned]] : []),
			editorGroups: restore?.editorGroups ?? singleGroup,
			editorGroupsApplied: 0,
			/** The editor groups with their editors, in the order in which they appear. */
			groups,
			activeGroup: groups[0],
			/** The editors of the main window, which have the focus when a group or what an editor shows outside of them, such as a webview, has it. */
			editorsElement,
			get editorFocused() {
				const activeElement = mainWindow.document.activeElement;
				return !!activeElement && isAncestorUsingFlowTo(activeElement, editorsElement);
			},
			/** Whether the main window is the active window, rather than a detached editor window. */
			mainWindowActive: true,
			/** Whether a window of the application has the focus, rather than another application. */
			appFocused: true,
			/** What happens as a group opens an editor, such as the user moving the focus elsewhere. */
			onWillOpenEditor: undefined as (() => void) | undefined,
			/** Whether an editor refuses to move, so that a layout with fewer editor groups does not apply. */
			editorMoveVetoed: false,
			zenMode: false,
			partsBeforeZenMode: undefined as IPartsLayoutState | undefined,
			groupMaximized: false,
		};

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IHostService, upcastPartial<IHostService>({ get hasFocus() { return window.appFocused; } }));
		instantiationService.stub(IExtensionService, { whenInstalledExtensionsRegistered: () => Promise.resolve(true) });
		const getViewLocations = () => window.windowViewLocations ?? window.profileViewLocations;
		/** The part of a view container where the window knows it: where the user moved it, or its default part when the window knows that. */
		const getKnownViewContainerLocation = (id: string): ViewContainerLocation | undefined => getViewLocations().viewContainerLocations[id] ?? window.viewContainerLocations.get(id);
		const getViewContainerLocation = (id: string) => getKnownViewContainerLocation(id) ?? ViewContainerLocation.Sidebar;
		/** Whether a view container is one that the window creates for views moved into a part of their own, which exists while the view locations have it. */
		const isGeneratedViewContainer = (id: string) => id.startsWith('workbench.views.service.');
		const hasViewContainer = (id: string) => !window.missingViewContainers.has(id) && (!isGeneratedViewContainer(id) || Object.hasOwn(getViewLocations().viewContainerLocations, id));
		const allLocations = [ViewContainerLocation.Sidebar, ViewContainerLocation.Panel, ViewContainerLocation.AuxiliaryBar];
		/**
		 * Changes the view locations of the window, and moves each view container whose part changes from one bar to the other, as the
		 * bars do: the bar of the part that it leaves drops it, and the bar of the part that it moves to adds it, pinned, last. A view
		 * container that the window no longer has only leaves its bar, and one that it now has is added to its bar. A part that shows a view
		 * container that leaves it closes it, and when the window no longer has the view container, the window learns of its removal last.
		 */
		const changeViewLocations = (change: () => void) => {
			const ids = () => new Set([...window.viewContainerLocations.keys(), ...Object.keys(getViewLocations().viewContainerLocations), ...allLocations.flatMap(location => getPinned(location).map(({ id }) => id))]);
			const before = new Map([...ids()].map(id => [id, { location: getViewContainerLocation(id), had: hasViewContainer(id) }]));
			change();
			const removed: { container: ViewContainer; location: ViewContainerLocation }[] = [];
			for (const id of new Set([...before.keys(), ...ids()])) {
				const from = before.get(id)?.location ?? window.viewContainerLocations.get(id) ?? ViewContainerLocation.Sidebar;
				const to = getViewContainerLocation(id);
				const has = hasViewContainer(id);
				if (window.missingViewContainers.has(id) || (from === to && has)) {
					continue;
				}
				// The part that shows it closes it
				const close = <T extends { readonly viewContainerId?: string }>(part: T, location: ViewContainerLocation): T => {
					if (location !== from || part.viewContainerId !== id) {
						return part;
					}
					if (!has) {
						onDidPaneCompositeClose.fire({ composite: upcastPartial<IPaneComposite>({ getId: () => id }), viewContainerLocation: from });
					}
					const { viewContainerId: _viewContainerId, ...rest } = part;
					return rest as T;
				};
				window.parts = { sideBar: close(window.parts.sideBar, ViewContainerLocation.Sidebar), panel: close(window.parts.panel, ViewContainerLocation.Panel), auxiliaryBar: close(window.parts.auxiliaryBar, ViewContainerLocation.AuxiliaryBar) };
				dropFromBar(id, from);
				if (has && !getPinned(to).some(viewContainer => viewContainer.id === id)) {
					setPinned(to, [...getPinned(to), { id, pinned: true }]);
				}
				if (!has && before.get(id)?.had) {
					removed.push({ container: upcastPartial<ViewContainer>({ id }), location: from });
				}
			}
			if (removed.length) {
				onDidChangeViewContainers.fire({ added: [], removed });
			}
		};
		const onDidChangeViewLocationCustomizations = store.add(new Emitter<void>());
		instantiationService.stub(IViewDescriptorService, {
			getViewContainerById: (id: string) => hasViewContainer(id) ? upcastPartial<ViewContainer>({ id }) : null,
			getViewContainerLocation: (viewContainer: ViewContainer) => getViewContainerLocation(viewContainer.id),
			getDefaultViewContainerLocation: (viewContainer: ViewContainer) => window.viewContainerLocations.get(viewContainer.id) ?? ViewContainerLocation.Sidebar,
			onDidChangeViewContainers: onDidChangeViewContainers.event,
			onDidChangeViewLocationCustomizations: onDidChangeViewLocationCustomizations.event,
			getViewLocationCustomizations: () => structuredClone(getViewLocations()),
			setWindowViewLocationCustomizations: (customizations: IViewLocationCustomizations | undefined) => {
				window.viewsGiven.push(customizations ? 'own view locations' : 'shared view locations');
				changeViewLocations(() => window.windowViewLocations = customizations && structuredClone(customizations));
			},
			isGeneratedViewContainer,
			// A view container that the window's own state does not have has the state that the window shared
			getViewStates: () => structuredClone({ ...window.profileViewStates, ...window.windowViewStates }),
			setWindowViewStates: (viewStates: IViewStates | undefined) => {
				window.viewsGiven.push(viewStates ? 'own view states' : 'shared view states');
				window.windowViewStates = viewStates && structuredClone(viewStates);
				window.viewStatesApplied.push({ viewStates: window.windowViewStates, partsApplied: window.partsApplied });
			},
		});
		/** Changes the state of the views of a view container, as the user does: in the window's own state while it has it, and else in that of the profile. */
		const changeViewStates = (viewContainerId: string, viewStates: IViewContainerViewStates) => {
			if (window.windowViewStates) {
				window.windowViewStates = { ...window.windowViewStates, [viewContainerId]: viewStates };
			} else {
				window.profileViewStates = { ...window.profileViewStates, [viewContainerId]: viewStates };
			}
		};
		/**
		 * Moves a view container to a part, or with `undefined`, back to its default part, or a view into a view container, or back into
		 * its default one, as the user does: the window stores it in its own view locations while it has them, and else in those of the profile.
		 */
		const moveViewContainer = (id: string, location: ViewContainerLocation | undefined) => moveTo('viewContainerLocations', id, location);
		const moveView = (id: string, viewContainerId: string | undefined) => moveTo('viewLocations', id, viewContainerId);
		const moveTo = (key: keyof IViewLocationCustomizations, id: string, to: ViewContainerLocation | string | undefined) => {
			changeViewLocations(() => {
				const { [id]: _from, ...others } = getViewLocations()[key];
				const locations = { ...getViewLocations(), [key]: to === undefined ? others : { ...others, [id]: to } };
				if (window.windowViewLocations) {
					window.windowViewLocations = locations;
				} else {
					window.profileViewLocations = locations;
				}
			});
			onDidChangeViewLocationCustomizations.fire();
		};
		const getPinned = (location: ViewContainerLocation) => window.windowPinned.get(location) ?? window.profilePinned.get(location)!;
		const onDidChangePinnedViewContainers = store.add(new Emitter<ViewContainerLocation>());
		/** Changes the pinned view containers that a bar shows, which are the window's own while it has them, as the bar or another window of the profile does. */
		const setPinned = (location: ViewContainerLocation, pinned: readonly IPinnedViewContainerState[]) => {
			(window.windowPinned.has(location) ? window.windowPinned : window.profilePinned).set(location, pinned);
			onDidChangePinnedViewContainers.fire(location);
		};
		const onDidPaneCompositeClose = store.add(new Emitter<{ composite: IPaneComposite; viewContainerLocation: ViewContainerLocation }>());
		instantiationService.stub(IPaneCompositePartService, {
			getPinnedViewContainers: (location: ViewContainerLocation) => [...getPinned(location)],
			setWindowPinnedViewContainers: (location: ViewContainerLocation, pinned: readonly IPinnedViewContainerState[] | undefined) => {
				if (pinned) {
					// The bar adds the registered view containers that they do not have, pinned, and stores them
					const added = [...window.otherViewContainers].filter(id => !window.missingViewContainers.has(id) && getViewContainerLocation(id) === location && !pinned.some(viewContainer => viewContainer.id === id));
					window.windowPinned.set(location, [...pinned, ...added.map(id => ({ id, pinned: true }))]);
				} else {
					window.windowPinned.delete(location);
				}
				onDidChangePinnedViewContainers.fire(location);
			},
			onDidPaneCompositeClose: onDidPaneCompositeClose.event,
			onDidChangePinnedViewContainers: onDidChangePinnedViewContainers.event,
		});
		/** Enables or disables named layouts, as the user does in the settings. */
		const setEnabled = async (enabled: boolean) => {
			await configurationService.setUserConfiguration(NAMED_LAYOUTS_ENABLED_SETTING, enabled);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === NAMED_LAYOUTS_ENABLED_SETTING }));
		};
		const toggleZenMode = () => {
			if (window.zenMode) {
				window.parts = window.partsBeforeZenMode!;
			} else {
				window.partsBeforeZenMode = window.parts;
				window.parts = { ...window.parts, sideBar: { ...window.parts.sideBar, visible: false }, panel: { ...window.parts.panel, visible: false } };
			}
			window.zenMode = !window.zenMode;
			onDidChangeZenMode.fire(window.zenMode);
		};
		/** A part shows the view container of what applies when the window has it in that part, and else keeps the one that it shows. */
		const showViewContainer = <T extends { readonly viewContainerId?: string }>(part: T, current: T, location: ViewContainerLocation): T => {
			if (part.viewContainerId && hasViewContainer(part.viewContainerId) && (getKnownViewContainerLocation(part.viewContainerId) ?? location) === location) {
				return part;
			}
			const { viewContainerId: _viewContainerId, ...rest } = part;
			return { ...rest, ...(current.viewContainerId ? { viewContainerId: current.viewContainerId } : {}) } as T;
		};
		instantiationService.stub(IWorkbenchLayoutService, {
			whenRestored: restore?.whenRestored ?? Promise.resolve(),
			getPartsLayoutState: () => window.parts,
			applyPartsLayoutState: (state: IPartsLayoutState) => {
				window.parts = {
					sideBar: showViewContainer(state.sideBar, window.parts.sideBar, ViewContainerLocation.Sidebar),
					panel: showViewContainer(state.panel, window.parts.panel, ViewContainerLocation.Panel),
					auxiliaryBar: showViewContainer(state.auxiliaryBar, window.parts.auxiliaryBar, ViewContainerLocation.AuxiliaryBar),
				};
				window.partsApplied++;
				window.onPartsApplied?.();
			},
			toggleZenMode,
			isZenModeActive: () => window.zenMode,
			onDidChangeZenMode: onDidChangeZenMode.event,
			getContainer: () => editorsElement,
			mainContainer: mainWindow.document.body,
			get activeContainer() { return window.mainWindowActive ? mainWindow.document.body : editorsElement; },
			isVisible: (part: Parts) => part !== Parts.EDITOR_PART || !window.parts.panel.maximized,
		});
		const toggleMaximizeGroup = () => {
			window.groupMaximized = !window.groupMaximized;
			onDidChangeGroupMaximized.fire(window.groupMaximized);
		};
		instantiationService.stub(IEditorGroupsService, {
			mainPart: upcastPartial<IEditorPart>({
				getLayout: () => {
					if (!window.groupMaximized) {
						return window.editorGroups;
					}
					const allGroups = window.editorGroups.groups.reduce((sum, group) => sum + (group.size ?? 0), 0);
					return { ...window.editorGroups, groups: window.editorGroups.groups.map((group, index) => index === 0 ? { ...group, size: allGroups } : group) };
				},
				applyLayout: (layout: EditorGroupLayout) => {
					if (window.editorMoveVetoed && layout.groups.length < window.editorGroups.groups.length) {
						return false;
					}
					window.editorGroups = layout;
					window.editorGroupsApplied++;
					window.groupMaximized = false;
					window.parts = { ...window.parts, panel: { ...window.parts.panel, maximized: false } };
					const count = countGroups(layout.groups);
					while (window.groups.length > count) {
						const merged = window.groups.pop()!;
						const last = window.groups[window.groups.length - 1];
						merged.editors.forEach(editor => last.add(editor));
						if (window.activeGroup === merged) {
							window.activeGroup = last;
						}
						if (window.editorFocused) {
							(mainWindow.document.activeElement as HTMLElement).blur();
						}
					}
					while (window.groups.length < count) {
						window.groups.push(createGroup());
					}
					return true;
				},
				getGroups: () => window.groups.map(group => upcastPartial<IEditorGroup>(group)),
				getGroup: (id: number) => {
					const group = window.groups.find(candidate => candidate.id === id);
					return group ? upcastPartial<IEditorGroup>(group) : undefined;
				},
				get activeGroup() { return upcastPartial<IEditorGroup>(window.activeGroup); },
				activateGroup: (group: IEditorGroup | number) => {
					window.activeGroup = window.groups.find(candidate => candidate.id === (typeof group === 'number' ? group : group.id))!;
					showEditor();
					return upcastPartial<IEditorGroup>(window.activeGroup);
				},
				hasMaximizedGroup: () => window.groupMaximized,
				toggleMaximizeGroup,
				onDidChangeGroupMaximized: onDidChangeGroupMaximized.event,
			})
		});

		/** The stored layouts, each with its name and the parts that are stored for it. */
		const storedLayouts = () => {
			const layouts = new Map<string, Record<string, unknown>>();
			for (const key of storageService.keys(StorageScope.APPLICATION).filter(key => key.startsWith(LAYOUT_STORAGE_KEY_PREFIX)).sort()) {
				const { id, part } = /^(?<id>.+)\.(?<part>\w+)$/.exec(key.slice(LAYOUT_STORAGE_KEY_PREFIX.length))!.groups!;
				const value = storageService.get(key, StorageScope.APPLICATION)!;
				layouts.set(id, { ...layouts.get(id), [part]: part === 'name' ? value : JSON.parse(value) });
			}
			return [...layouts.values()];
		};
		/** Stores a part as another window does. A string is stored as it is, so that it can be JSON that does not parse into what it says. */
		const storeFromOtherWindow = (id: string, part: string, value: unknown) => storageService.store(`${LAYOUT_STORAGE_KEY_PREFIX}${id}.${part}`, typeof value === 'string' ? value : JSON.stringify(value), StorageScope.APPLICATION, StorageTarget.MACHINE, true);
		/** Removes a layout as another window does, which removes its name first. */
		const removeFromOtherWindow = (id: string) => {
			const keys = storageService.keys(StorageScope.APPLICATION).filter(key => key.startsWith(`${LAYOUT_STORAGE_KEY_PREFIX}${id}.`));
			for (const key of keys.sort((a, b) => Number(b.endsWith('.name')) - Number(a.endsWith('.name')))) {
				storageService.remove(key, StorageScope.APPLICATION, true);
			}
		};
		/**
		 * Removes a view container of a part, as an extension is uninstalled or the profile switches. A part that shows it closes it, and
		 * opens the fallback in its place, or hides without one. Its bar unpins it, then drops it. All before the window learns of the removal,
		 * as the views service, the part and the bar do.
		 */
		const removeViewContainer = (id: string, location: ViewContainerLocation, fallback?: string) => {
			window.missingViewContainers.add(id);
			const remove = <T extends { readonly visible: boolean; readonly viewContainerId?: string; readonly maximized?: boolean }>(part: T): T => {
				if (!part.visible || part.viewContainerId !== id) {
					return part;
				}
				onDidPaneCompositeClose.fire({ composite: upcastPartial<IPaneComposite>({ getId: () => id }), viewContainerLocation: location });
				return fallback ? { ...part, viewContainerId: fallback } : { ...part, visible: false, ...(part.maximized !== undefined ? { maximized: false } : {}) };
			};
			const { sideBar, panel, auxiliaryBar } = window.parts;
			window.parts = location === ViewContainerLocation.Sidebar ? { ...window.parts, sideBar: remove(sideBar) } : location === ViewContainerLocation.Panel ? { ...window.parts, panel: remove(panel) } : { ...window.parts, auxiliaryBar: remove(auxiliaryBar) };
			dropFromBar(id, location);
			onDidChangeViewContainers.fire({ added: [], removed: [{ container: upcastPartial<ViewContainer>({ id }), location }] });
		};
		/** Drops a view container from the bar of a part, which unpins it first, storing each, as the bar does. */
		const dropFromBar = (id: string, location: ViewContainerLocation) => {
			if (getPinned(location).some(viewContainer => viewContainer.id === id && viewContainer.pinned)) {
				setPinned(location, getPinned(location).map(viewContainer => viewContainer.id === id ? { ...viewContainer, pinned: false } : viewContainer));
			}
			setPinned(location, getPinned(location).filter(viewContainer => viewContainer.id !== id));
		};
		/**
		 * Adds a view container to the bar of a part, as an extension is installed: the bar pins it last, before the window learns of it,
		 * or with `storedLater`, after, as a bar that was created again after the window listens after it.
		 */
		const addViewContainer = (id: string, location: ViewContainerLocation, storedLater = false) => {
			window.missingViewContainers.delete(id);
			if (location !== ViewContainerLocation.Sidebar) {
				window.viewContainerLocations.set(id, location);
			}
			const pin = () => setPinned(location, [...getPinned(location), { id, pinned: true }]);
			if (!storedLater) {
				pin();
			}
			onDidChangeViewContainers.fire({ added: [{ container: upcastPartial<ViewContainer>({ id }), location }], removed: [] });
			if (storedLater) {
				pin();
			}
		};

		if (restore) {
			storageService.store('workbench.namedLayouts.activeLayout', 'restored', StorageScope.WORKSPACE, StorageTarget.MACHINE);
			if (restore.defaultLayout) {
				storageService.store('workbench.namedLayouts.defaultLayout', JSON.stringify(restore.defaultLayout), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
			for (const [part, value] of Object.entries(restore.layout)) {
				storeFromOtherWindow('restored', part, value);
			}
			if (restore.zenMode) {
				toggleZenMode();
			}
			if (restore.groupMaximized) {
				toggleMaximizeGroup();
			}
		}

		const service = store.add(instantiationService.createInstance(NamedLayoutsService));

		return { service, window, storageService, configurationService, toggleZenMode, toggleMaximizeGroup, storedLayouts, storeFromOtherWindow, removeFromOtherWindow, removeViewContainer, addViewContainer, dropFromBar, getPinned, setPinned, setEnabled, createGroup, moveViewContainer, moveView, getViewContainerLocation, changeViewStates };
	}

	/** Collects the keys of the layouts that this window writes. */
	function trackWrites(storageService: TestStorageService): string[] {
		const written: string[] = [];
		const listenerStore = store.add(new DisposableStore());
		listenerStore.add(storageService.onDidChangeValue(StorageScope.APPLICATION, undefined, listenerStore)(e => {
			if (!e.external) {
				written.push(e.key.slice(LAYOUT_STORAGE_KEY_PREFIX.length));
			}
		}));
		return written;
	}

	test('creating a layout makes it the active layout, and switching saves the layout that was active and applies the other one, also the default layout', async () => {
		const { service, window, storageService, storedLayouts } = createWindow();

		const debug = (await service.createLayout('  Debug  '))!;
		window.parts = partsState(false, Position.RIGHT, 'workbench.view.debug');
		window.editorGroups = { orientation: GroupOrientation.HORIZONTAL, groups: [{ size: 330 }, { size: 330 }, { size: 1340 }] };

		await service.switchLayout(service.layouts[0]);
		const onDefault = { active: service.activeLayout.name, parts: window.parts, editorGroups: window.editorGroups, activeLayoutStored: storageService.get('workbench.namedLayouts.activeLayout', StorageScope.WORKSPACE) };

		await service.switchLayout(debug);
		const onDebug = { active: service.activeLayout.name, parts: window.parts, editorGroups: window.editorGroups, defaultLayout: JSON.parse(storageService.get('workbench.namedLayouts.defaultLayout', StorageScope.WORKSPACE)!) };

		const debugParts = partsState(false, Position.RIGHT, 'workbench.view.debug');
		const debugEditorGroups = { orientation: GroupOrientation.HORIZONTAL, groups: [{ size: 0.165 }, { size: 0.165 }, { size: 0.67 }] };
		assert.deepStrictEqual({ layouts: service.layouts.map(layout => layout.name), onDefault, onDebug, stored: storedLayouts() }, {
			layouts: ['Default', 'Debug'],
			onDefault: { active: 'Default', parts: partsState(true, Position.BOTTOM), editorGroups: singleGroup, activeLayoutStored: undefined },
			onDebug: { active: 'Debug', parts: debugParts, editorGroups: debugEditorGroups, defaultLayout: { ...partsState(true, Position.BOTTOM), editorGroups: singleGroup } },
			stored: [{ name: 'Debug', ...debugParts, editorGroups: debugEditorGroups, ...profilePinned, viewLocations: noViewLocations, viewStates: noViewStates }],
		});
	});

	test('switching back to a layout moves the editors back into the editor groups that they were in when the window of the workspace left it, with the focus in the editors when they had it, also to the default layout as the active layout is deleted, which drops where its editors were', async () => {
		const { service, window, storageService, createGroup } = createWindow();
		const [a, b, c] = ['/a', '/b', '/c'].map(fileEditor);
		window.groups[0].add(a);
		await window.groups[0].openEditor(b);
		const review = (await service.createLayout('Review'))!;
		const placement = () => ({
			groups: window.groups.map(group => group.editors.map(editor => editor.resource?.path)),
			activeEditors: window.groups.map(group => group.activeEditor?.resource?.path),
			activeGroup: window.groups.indexOf(window.activeGroup),
			editorFocused: window.editorFocused,
		});
		const storedPlacements = () => Object.keys(JSON.parse(storageService.get('workbench.namedLayouts.editorPlacements', StorageScope.WORKSPACE) ?? '{}'));

		// The user splits the editor area, moves an editor into the new group and works in it
		window.editorGroups = twoGroups;
		window.groups.push(createGroup());
		window.groups[0].moveEditor(b, upcastPartial<IEditorGroup>(window.groups[1]));
		window.activeGroup = window.groups[1];
		window.editorsElement.focus();

		await service.switchLayout(service.layouts[0]);
		const onDefault = placement();
		await window.groups[0].openEditor(c);
		await service.switchLayout(review);
		const onReview = { ...placement(), stored: storedPlacements() };
		await service.deleteLayout(review);

		assert.deepStrictEqual({ onDefault, onReview, afterDelete: { ...placement(), stored: storedPlacements() } }, {
			onDefault: { groups: [['/a', '/b']], activeEditors: ['/b'], activeGroup: 0, editorFocused: true },
			onReview: { groups: [['/a', '/c'], ['/b']], activeEditors: ['/a', '/b'], activeGroup: 1, editorFocused: true, stored: ['default', review.id] },
			afterDelete: { groups: [['/a', '/c', '/b']], activeEditors: ['/c'], activeGroup: 0, editorFocused: true, stored: ['default'] },
		});
	});

	test('the editors get the focus back only when they had it and it did not move elsewhere meanwhile, such as to a view while editors open, or to the editors of a detached window, also when it was in what an editor shows outside of the editors, such as a webview', async () => {
		const { service, window, createGroup } = createWindow();
		const [a, b] = ['/a', '/b'].map(fileEditor);
		window.groups[0].add(a);
		window.groups[0].add(b);
		const review = (await service.createLayout('Review'))!;
		window.editorGroups = twoGroups;
		window.groups.push(createGroup());
		window.groups[0].moveEditor(b, upcastPartial<IEditorGroup>(window.groups[1]));
		const focusTarget = (name: string) => {
			const element = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
			element.tabIndex = 0;
			element.dataset.name = name;
			store.add(toDisposable(() => element.remove()));
			return element;
		};
		const focused = () => (mainWindow.document.activeElement as HTMLElement | null)?.dataset.name ?? (window.editorFocused ? 'editors' : 'window');

		focusTarget('detached editors').focus();
		await service.switchLayout(service.layouts[0]);
		const fromDetachedWindow = focused();

		(mainWindow.document.activeElement as HTMLElement).blur();
		await service.switchLayout(review);
		const fromWindow = focused();

		const view = focusTarget('view');
		window.editorsElement.focus();
		window.onWillOpenEditor = () => view.focus();
		await service.switchLayout(service.layouts[0]);
		const movedWhileEditorsOpen = focused();

		// A webview shows outside of the editors, which it flows to
		window.onWillOpenEditor = undefined;
		await service.switchLayout(review);
		const webview = focusTarget('webview');
		setParentFlowTo(webview, window.editorsElement);
		webview.focus();
		await service.switchLayout(service.layouts[0]);

		assert.deepStrictEqual({ fromDetachedWindow, fromWindow, movedWhileEditorsOpen, fromWebview: focused() }, {
			fromDetachedWindow: 'detached editors',
			fromWindow: 'window',
			movedWhileEditorsOpen: 'view',
			fromWebview: 'editors',
		});
	});

	test('the group that was active becomes the active group again only while the main window is the window that has the focus, as activating a group brings its window to the front, also over another application', async () => {
		const { service, window, createGroup } = createWindow();
		const [a, b] = ['/a', '/b'].map(fileEditor);
		window.groups[0].add(a);
		window.groups[0].add(b);
		const review = (await service.createLayout('Review'))!;
		window.editorGroups = twoGroups;
		window.groups.push(createGroup());
		window.groups[0].moveEditor(b, upcastPartial<IEditorGroup>(window.groups[1]));
		window.activeGroup = window.groups[1];
		await service.switchLayout(service.layouts[0]);

		// The focus moves to a detached editor window while the editors open
		window.onWillOpenEditor = () => window.mainWindowActive = false;
		await service.switchLayout(review);
		const fromDetachedWindow = window.groups.indexOf(window.activeGroup);

		// The user activates the second group in the main window, and the focus moves to another application while the editors open
		window.onWillOpenEditor = undefined;
		window.mainWindowActive = true;
		window.activeGroup = window.groups[1];
		await service.switchLayout(service.layouts[0]);
		window.onWillOpenEditor = () => window.appFocused = false;
		await service.switchLayout(review);

		assert.deepStrictEqual({
			groups: window.groups.map(group => group.editors.map(editor => editor.resource?.path)),
			fromDetachedWindow,
			fromOtherApplication: window.groups.indexOf(window.activeGroup),
		}, { groups: [['/a'], ['/b']], fromDetachedWindow: 0, fromOtherApplication: 0 });
	});

	test('a switch to a layout that another window deletes while its editors move back leaves the window with the arrangement as its default layout, and reports that the layout is not active', async () => {
		const { service, window, storageService, removeFromOtherWindow, createGroup } = createWindow();
		const [a, b] = ['/a', '/b'].map(fileEditor);
		window.groups[0].add(a);
		const review = (await service.createLayout('Review'))!;
		window.editorGroups = twoGroups;
		window.groups.push(createGroup());
		window.groups[1].add(b);
		await service.switchLayout(service.layouts[0]);

		window.onWillOpenEditor = () => removeFromOtherWindow(review.id);
		const switched = await service.switchLayout(review);

		assert.deepStrictEqual({
			switched,
			active: service.activeLayout.name,
			activeLayoutStored: storageService.get('workbench.namedLayouts.activeLayout', StorageScope.WORKSPACE),
			layouts: service.layouts.map(layout => layout.name),
			groups: window.groups.length,
		}, { switched: false, active: 'Default', activeLayoutStored: undefined, layouts: ['Default'], groups: 2 });
	});

	test('a switch from a layout that another window deletes while the editors of the other layout move back makes the other layout active, and keeps the stored state of the default layout', async () => {
		const { service, window, storageService, removeFromOtherWindow, createGroup } = createWindow();
		const [a, b] = ['/a', '/b'].map(fileEditor);
		window.groups[0].add(a);
		window.groups[0].add(b);
		const review = (await service.createLayout('Review'))!;
		window.editorGroups = twoGroups;
		window.groups.push(createGroup());
		window.groups[0].moveEditor(b, upcastPartial<IEditorGroup>(window.groups[1]));
		await service.switchLayout(service.layouts[0]);
		const focus = (await service.createLayout('Focus'))!;

		window.onWillOpenEditor = () => removeFromOtherWindow(focus.id);
		const switched = await service.switchLayout(review);
		window.onWillOpenEditor = undefined;
		const onReview = { switched, active: service.activeLayout.name, groups: window.groups.length, defaultEditorGroups: defaultLayoutState(storageService)?.editorGroups };
		await service.switchLayout(service.layouts[0]);

		assert.deepStrictEqual({ onReview, groupsOnDefault: window.groups.length }, {
			onReview: { switched: true, active: 'Review', groups: 2, defaultEditorGroups: singleGroup },
			groupsOnDefault: 1,
		});
	});

	test('a layout applies its parts only once its editors moved back, as showing an editor shows the editor area again over a maximized panel, and the editors do not take the focus back while it is hidden, also as the active layout is deleted, and what changes meanwhile is not saved into the layout that was active', async () => {
		const { service, window, storageService, storedLayouts, createGroup } = createWindow();
		const [a, b] = ['/a', '/b'].map(fileEditor);
		const maximizedPanel = { ...partsState(true, Position.BOTTOM), panel: { ...partsState(true, Position.BOTTOM).panel, maximized: true } };

		// The default layout has two editor groups and a maximized panel; Review merges the groups and restores the panel
		window.groups[0].add(a);
		window.editorGroups = twoGroups;
		window.groups.push(createGroup());
		window.groups[1].add(b);
		window.parts = maximizedPanel;
		const review = (await service.createLayout('Review'))!;
		window.groups[1].moveEditor(b, upcastPartial<IEditorGroup>(window.groups[0]));
		window.groups.pop();
		window.editorGroups = singleGroup;
		window.parts = partsState(true, Position.BOTTOM);
		await service.saveLayout();

		// The window saves its state while the editors open, and the editors have the focus, which focusing them would show
		window.onWillOpenEditor = () => storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
		window.editorsElement.focus();
		await service.switchLayout(service.layouts[0]);
		const onDefault = { groups: window.groups.length, panelMaximized: window.parts.panel.maximized, reviewEditorGroups: storedLayouts()[0].editorGroups };
		await service.switchLayout(review);
		window.editorsElement.focus();
		await service.deleteLayout(review);

		assert.deepStrictEqual({ onDefault, afterDelete: { groups: window.groups.length, panelMaximized: window.parts.panel.maximized } }, {
			onDefault: { groups: 2, panelMaximized: true, reviewEditorGroups: singleGroup },
			afterDelete: { groups: 2, panelMaximized: true },
		});
	});

	test('saving writes only the values that this window changed, under the key of their part, so that what another window saves into the same layout is kept', async () => {
		const { service, window, storageService, storedLayouts, storeFromOtherWindow } = createWindow();
		const debug = (await service.createLayout('Debug'))!;
		const otherSideBar = { ...partsState(true, Position.BOTTOM).sideBar, size: 400 };
		const otherPanel = partsState(true, Position.RIGHT).panel;
		const otherEditorGroups = { orientation: GroupOrientation.VERTICAL, groups: [{ size: 0.5 }, { size: 0.5 }] };
		storeFromOtherWindow(debug.id, 'sideBar', otherSideBar);
		storeFromOtherWindow(debug.id, 'panel', otherPanel);
		storeFromOtherWindow(debug.id, 'editorGroups', otherEditorGroups);

		const written = trackWrites(storageService);
		window.parts = partsState(false, Position.BOTTOM);
		await service.saveLayout();

		assert.deepStrictEqual({ written, stored: storedLayouts() }, {
			written: [`${debug.id}.sideBar`],
			stored: [{ name: 'Debug', ...partsState(false, Position.BOTTOM), sideBar: { ...otherSideBar, visible: false }, panel: otherPanel, editorGroups: otherEditorGroups, ...profilePinned, viewLocations: noViewLocations, viewStates: noViewStates }],
		});
	});

	test('a layout keeps a view container that the window does not have, as its extension is not installed in the profile, while the window saves other changes of its part, until another view container opens there, and the window does not apply the part for it as it starts', async () => {
		const reviewSideBar = { visible: true, size: 300, viewContainerId: 'gitlens' };
		const { service, window, storedLayouts } = createWindow({ layout: { name: 'Review', ...partsState(true, Position.BOTTOM), sideBar: reviewSideBar }, missingViewContainers: ['gitlens'] });
		await service.saveLayout();
		const restored = { partsApplied: window.partsApplied, sideBar: window.parts.sideBar };

		window.parts = { ...window.parts, sideBar: { ...window.parts.sideBar, size: 400 } };
		await service.saveLayout();
		const resized = storedLayouts()[0].sideBar;

		window.parts = { ...window.parts, sideBar: { ...window.parts.sideBar, viewContainerId: 'workbench.view.search' } };
		await service.saveLayout();

		assert.deepStrictEqual({ restored, resized, replaced: storedLayouts()[0].sideBar }, {
			restored: { partsApplied: 0, sideBar: partsState(true, Position.BOTTOM).sideBar },
			resized: { ...reviewSideBar, size: 400 },
			replaced: { ...reviewSideBar, size: 400, viewContainerId: 'workbench.view.search' },
		});
	});

	test('a view container that goes away while its layout is active, as an extension is uninstalled or the profile switches, stays in the layout until another view container opens in its part, and shows when the layout next applies where the window has it', async () => {
		const { service, window, storedLayouts, removeViewContainer } = createWindow();
		const review = (await service.createLayout('Review'))!;
		window.parts = partsState(true, Position.BOTTOM, 'gitlens');
		await service.saveLayout();
		removeViewContainer('gitlens', ViewContainerLocation.Sidebar, 'workbench.view.explorer');
		await service.saveLayout();
		const kept = { shown: window.parts.sideBar.viewContainerId, stored: storedLayouts()[0].sideBar };

		window.missingViewContainers.delete('gitlens');
		await service.switchLayout(service.layouts[0]);
		await service.switchLayout(review);
		const shownAgain = window.parts.sideBar.viewContainerId;

		removeViewContainer('gitlens', ViewContainerLocation.Sidebar, 'workbench.view.explorer');
		window.parts = { ...window.parts, sideBar: { ...window.parts.sideBar, viewContainerId: 'workbench.view.search' } };
		await service.saveLayout();

		assert.deepStrictEqual({ kept, shownAgain, replaced: storedLayouts()[0].sideBar }, {
			kept: { shown: 'workbench.view.explorer', stored: partsState(true, Position.BOTTOM, 'gitlens').sideBar },
			shownAgain: 'gitlens',
			replaced: partsState(true, Position.BOTTOM, 'workbench.view.search').sideBar,
		});
	});

	test('a view container that the user opened before the view container of the layout goes away replaces it in the layout, as the part did not show the one that went away', async () => {
		const { service, window, storedLayouts, removeViewContainer } = createWindow();
		window.parts = partsState(true, Position.BOTTOM, 'gitlens');
		await service.createLayout('Review');
		window.parts = { ...window.parts, sideBar: { ...window.parts.sideBar, viewContainerId: 'workbench.view.extensions' } };

		removeViewContainer('gitlens', ViewContainerLocation.Sidebar, 'workbench.view.explorer');
		await service.saveLayout();

		assert.deepStrictEqual(storedLayouts()[0].sideBar, partsState(true, Position.BOTTOM, 'workbench.view.extensions').sideBar);
	});

	test('a view container that the user opened and that goes away before the layout is saved replaces the view container of the layout, also when its part hides, and keeps what another window saved, also the view container of the layout that goes away', async () => {
		const { service, window, storedLayouts, removeViewContainer, storeFromOtherWindow } = createWindow();
		const auxiliaryBar = { visible: true, size: 300, maximized: false, viewContainerId: 'workbench.view.chat' };
		const panel = { ...window.parts.panel, viewContainerId: 'extension.panel' };
		window.parts = { ...window.parts, panel, auxiliaryBar };
		const review = (await service.createLayout('Review'))!;
		window.parts = { ...window.parts, sideBar: { ...window.parts.sideBar, viewContainerId: 'gitlens' }, auxiliaryBar: { ...auxiliaryBar, viewContainerId: 'extension.chat' } };
		const panelOtherWindow = { ...panel, viewContainerId: 'terminal' };
		storeFromOtherWindow(review.id, 'panel', panelOtherWindow);
		storeFromOtherWindow(review.id, 'sideBar', { ...partsState(true, Position.BOTTOM).sideBar, size: 400 });

		removeViewContainer('gitlens', ViewContainerLocation.Sidebar, 'workbench.view.search');
		removeViewContainer('extension.chat', ViewContainerLocation.AuxiliaryBar);
		removeViewContainer('extension.panel', ViewContainerLocation.Panel, 'workbench.panel.output');
		await service.saveLayout();

		const { sideBar, panel: storedPanel, auxiliaryBar: storedAuxiliaryBar } = storedLayouts()[0];
		assert.deepStrictEqual({ sideBar, panel: storedPanel, auxiliaryBar: storedAuxiliaryBar }, {
			sideBar: { ...partsState(true, Position.BOTTOM, 'gitlens').sideBar, size: 400 },
			panel: panelOtherWindow,
			auxiliaryBar: { ...auxiliaryBar, viewContainerId: 'extension.chat' },
		});
	});

	test('a part that hides as its last view container goes away stays visible in the layout, and keeps the size that the user changed', async () => {
		const { service, window, storedLayouts, removeViewContainer } = createWindow();
		const auxiliaryBar = { visible: true, size: 300, maximized: true, viewContainerId: 'extension.chat' };
		window.parts = { ...window.parts, auxiliaryBar };
		await service.createLayout('Review');
		window.parts = { ...window.parts, auxiliaryBar: { ...auxiliaryBar, size: 400 } };

		removeViewContainer('extension.chat', ViewContainerLocation.AuxiliaryBar);
		await service.saveLayout();

		assert.deepStrictEqual({ hidden: !window.parts.auxiliaryBar.visible, stored: storedLayouts()[0].auxiliaryBar }, { hidden: true, stored: { ...auxiliaryBar, size: 400 } });
	});

	test('the pinned view containers of a named layout are the window\'s own while it is active, so that pinning one changes only the layout, and the default layout shares those of the profile, also as other windows change them', async () => {
		const { service, window, storedLayouts, getPinned, setPinned } = createWindow();
		const debug = (await service.createLayout('Debug'))!;
		const unpinnedSearch = [explorer, { ...search, pinned: false }];
		setPinned(ViewContainerLocation.Sidebar, unpinnedSearch);
		const onDebug = { shown: getPinned(ViewContainerLocation.Sidebar), profile: window.profilePinned.get(ViewContainerLocation.Sidebar) };

		await service.switchLayout(service.layouts[0]);
		const onDefault = { ownPinned: window.windowPinned.size, stored: storedLayouts()[0].sideBarPinnedViewContainers };

		// Another window of the profile pins a view container
		setPinned(ViewContainerLocation.Sidebar, [explorer, search, gitlens]);
		const sharedOnDefault = getPinned(ViewContainerLocation.Sidebar);
		await service.switchLayout(debug);
		const backOnDebug = getPinned(ViewContainerLocation.Sidebar);

		// Switching between named layouts gives the window the pinned view containers of the other one, which is not a change of either
		await service.createLayout('Review');
		setPinned(ViewContainerLocation.Sidebar, [{ ...search, pinned: false }, explorer]);
		await service.switchLayout(debug);
		const stored = Object.fromEntries(storedLayouts().map(layout => [layout.name, layout.sideBarPinnedViewContainers]));

		assert.deepStrictEqual({ onDebug, onDefault, sharedOnDefault, backOnDebug, stored }, {
			onDebug: { shown: unpinnedSearch, profile: [explorer, search] },
			onDefault: { ownPinned: 0, stored: unpinnedSearch },
			sharedOnDefault: [explorer, search, gitlens],
			backOnDebug: unpinnedSearch,
			stored: { Debug: unpinnedSearch, Review: [{ ...search, pinned: false }, explorer] },
		});
	});

	test('a layout keeps the pinned view containers that the window does not have in their place, while the window saves other changes of their bar, and the bar adding a view container that is registered is not a change of the layout', async () => {
		const { service, window, storedLayouts, setPinned, removeViewContainer, addViewContainer } = createWindow();
		window.profilePinned.set(ViewContainerLocation.Sidebar, [explorer, gitlens, search]);
		await service.createLayout('Review');
		const unpinnedSearch = { ...search, pinned: false };

		removeViewContainer('gitlens', ViewContainerLocation.Sidebar, 'workbench.view.explorer');
		setPinned(ViewContainerLocation.Sidebar, [explorer, unpinnedSearch]);
		await service.saveLayout();
		const unpinned = storedLayouts()[0].sideBarPinnedViewContainers;

		addViewContainer('gitlens', ViewContainerLocation.Sidebar);
		await service.saveLayout();

		assert.deepStrictEqual({ unpinned, readded: storedLayouts()[0].sideBarPinnedViewContainers }, {
			unpinned: [explorer, gitlens, unpinnedSearch],
			readded: [explorer, gitlens, unpinnedSearch],
		});
	});

	test('pinning, unpinning or moving a view container saves it into the active layout right away, so that it stays when the view container goes away before the layout is saved, and a bar adding a view container as it is registered does not change the layout, nor does a bar that dropped one overwrite what another window saves', async () => {
		const { service, window, storageService, storedLayouts, setPinned, removeViewContainer, addViewContainer, storeFromOtherWindow } = createWindow();
		window.profilePinned.set(ViewContainerLocation.Sidebar, [explorer, search, gitlens]);
		const review = (await service.createLayout('Review'))!;
		const movedUnpinned = [{ ...gitlens, pinned: false }, explorer, search];
		setPinned(ViewContainerLocation.Sidebar, movedUnpinned);
		const rightAway = storedLayouts()[0].sideBarPinnedViewContainers;

		removeViewContainer('gitlens', ViewContainerLocation.Sidebar, 'workbench.view.explorer');
		addViewContainer('extension.panel', ViewContainerLocation.Panel);
		await service.saveLayout();
		const { sideBarPinnedViewContainers, panelPinnedViewContainers } = storedLayouts()[0];

		const otherWindow = [{ ...gitlens, pinned: false }, explorer, { ...search, pinned: false }];
		storeFromOtherWindow(review.id, 'sideBarPinnedViewContainers', otherWindow);
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);

		assert.deepStrictEqual({ rightAway, sideBarPinnedViewContainers, panelPinnedViewContainers, afterClose: storedLayouts()[0].sideBarPinnedViewContainers }, {
			rightAway: movedUnpinned,
			sideBarPinnedViewContainers: movedUnpinned,
			panelPinnedViewContainers: profilePinned.panelPinnedViewContainers,
			afterClose: otherWindow,
		});
	});

	test('a bar unpinning a view container as it drops it, as the view container is deregistered or moves to another part, does not change the layout', async () => {
		const { service, window, storedLayouts, setPinned, removeViewContainer, dropFromBar } = createWindow();
		window.profilePinned.set(ViewContainerLocation.Sidebar, [explorer, search, gitlens]);
		await service.createLayout('Review');

		removeViewContainer('gitlens', ViewContainerLocation.Sidebar, 'workbench.view.explorer');
		// The user moves Search to the panel
		window.viewContainerLocations.set(search.id, ViewContainerLocation.Panel);
		dropFromBar(search.id, ViewContainerLocation.Sidebar);
		setPinned(ViewContainerLocation.Panel, [...profilePinned.panelPinnedViewContainers, search]);
		await service.saveLayout();

		const { sideBarPinnedViewContainers, panelPinnedViewContainers } = storedLayouts()[0];
		assert.deepStrictEqual({ sideBarPinnedViewContainers, panelPinnedViewContainers }, {
			sideBarPinnedViewContainers: [explorer, search, gitlens],
			panelPinnedViewContainers: profilePinned.panelPinnedViewContainers,
		});
	});

	test('moving a registered view container that the layout does not have, or one that the bar kept while it was not registered, changes the layout the first time', async () => {
		const extensionView = { id: 'extension.view', pinned: true };
		const kept = { id: 'extension.kept', pinned: true };
		const { service, window, storedLayouts, setPinned } = createWindow({ layout: { name: 'Review', sideBarPinnedViewContainers: [explorer, search, gitlens, kept] }, missingViewContainers: [gitlens.id, kept.id], otherViewContainers: [extensionView.id] });
		await service.saveLayout();

		// GitLens is installed: the bar shows it, as it kept it, without storing anything, and the user moves it to the top
		window.missingViewContainers.delete(gitlens.id);
		setPinned(ViewContainerLocation.Sidebar, [gitlens, explorer, search, kept, extensionView]);
		const gitlensMoved = storedLayouts()[0].sideBarPinnedViewContainers;

		// The bar added the registered view container that the layout does not have as the layout applied, which the user moves to the top
		setPinned(ViewContainerLocation.Sidebar, [extensionView, gitlens, explorer, search, kept]);
		const extensionViewMoved = storedLayouts()[0].sideBarPinnedViewContainers;

		// The other view container that the bar kept, also while the layout was saved, is installed, and the user moves it to the top
		window.missingViewContainers.delete(kept.id);
		setPinned(ViewContainerLocation.Sidebar, [kept, extensionView, gitlens, explorer, search]);

		assert.deepStrictEqual({ gitlensMoved, extensionViewMoved, keptMoved: storedLayouts()[0].sideBarPinnedViewContainers }, {
			gitlensMoved: [gitlens, kept, explorer, search, extensionView],
			extensionViewMoved: [extensionView, gitlens, kept, explorer, search],
			keptMoved: [kept, extensionView, gitlens, explorer, search],
		});
	});

	test('a view container that goes away does not save the pinned view containers of its bar over those that another window saved into the layout', async () => {
		const { service, window, storageService, storedLayouts, storeFromOtherWindow, removeViewContainer } = createWindow();
		const extensionPanel = { id: 'extension.panel', pinned: true };
		window.viewContainerLocations.set(extensionPanel.id, ViewContainerLocation.Panel);
		window.profilePinned.set(ViewContainerLocation.Sidebar, [explorer, search, gitlens]);
		window.profilePinned.set(ViewContainerLocation.Panel, [...profilePinned.panelPinnedViewContainers, extensionPanel]);
		// A registered view container that the profile does not have, which the bar adds as the window gets its own pinned view containers
		window.otherViewContainers.add('extension.view');
		const review = (await service.createLayout('Review'))!;

		// Another window with the layout active unpins Search and the terminal
		const sideBarOtherWindow = [explorer, { ...search, pinned: false }, gitlens];
		const panelOtherWindow = [{ id: 'terminal', pinned: false }, extensionPanel];
		storeFromOtherWindow(review.id, 'sideBarPinnedViewContainers', sideBarOtherWindow);
		storeFromOtherWindow(review.id, 'panelPinnedViewContainers', panelOtherWindow);

		// GitLens is uninstalled, and the bar drops it. The extension's view container in the panel goes away too, which the bar of the
		// hidden panel drops without storing, as it is not rendered
		removeViewContainer(gitlens.id, ViewContainerLocation.Sidebar);
		window.missingViewContainers.add(extensionPanel.id);
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);

		const { sideBarPinnedViewContainers, panelPinnedViewContainers } = storedLayouts()[0];
		assert.deepStrictEqual({ sideBarPinnedViewContainers, panelPinnedViewContainers }, { sideBarPinnedViewContainers: sideBarOtherWindow, panelPinnedViewContainers: panelOtherWindow });
	});

	test('pinning or moving a view container keeps what another window changed of the other view containers of the bar', async () => {
		const { service, window, storedLayouts, storeFromOtherWindow, setPinned } = createWindow();
		window.profilePinned.set(ViewContainerLocation.Sidebar, [explorer, search, gitlens]);
		const review = (await service.createLayout('Review'))!;

		// Another window with the layout active moves GitLens to the top and unpins Search
		storeFromOtherWindow(review.id, 'sideBarPinnedViewContainers', [gitlens, explorer, { ...search, pinned: false }]);

		// This window unpins the Explorer, then moves Search to the top
		setPinned(ViewContainerLocation.Sidebar, [{ ...explorer, pinned: false }, search, gitlens]);
		const unpinned = storedLayouts()[0].sideBarPinnedViewContainers;
		setPinned(ViewContainerLocation.Sidebar, [search, { ...explorer, pinned: false }, gitlens]);

		assert.deepStrictEqual({ unpinned, moved: storedLayouts()[0].sideBarPinnedViewContainers }, {
			unpinned: [gitlens, { ...explorer, pinned: false }, { ...search, pinned: false }],
			moved: [{ ...search, pinned: false }, { ...explorer, pinned: false }, gitlens],
		});
	});

	test('a window that starts without a named layout active, as named layouts are disabled or the active one was deleted, gives up its own view locations, its own state of the views and then its own pinned view containers before the workbench renders, so that the view containers that move do so while the bars have the window\'s own, and one that starts with a named layout active takes its own state of the views, also when it has none', () => {
		const viewStates: IViewStates = { 'workbench.view.explorer': { global: [{ id: 'outline', isHidden: true }], workspace: {} } };
		const initializesViews = (enabled: boolean, activeLayoutId: string | undefined, storedLayoutId: string | undefined) => {
			const storageService = store.add(new TestStorageService());
			if (activeLayoutId) {
				storageService.store('workbench.namedLayouts.activeLayout', activeLayoutId, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
			if (storedLayoutId) {
				storageService.store(`${LAYOUT_STORAGE_KEY_PREFIX}${storedLayoutId}.name`, 'Review', StorageScope.APPLICATION, StorageTarget.MACHINE);
			}
			const initialized: string[] = [];
			initializeWindowViews(storageService, new TestConfigurationService({ [NAMED_LAYOUTS_ENABLED_SETTING]: enabled }), upcastPartial<IViewDescriptorService>({
				setWindowViewLocationCustomizations: (customizations: IViewLocationCustomizations | undefined) => {
					if (!customizations) {
						initialized.push('view locations');
					}
				},
				getViewStates: () => viewStates,
				setWindowViewStates: (states: IViewStates | undefined) => {
					initialized.push(states === viewStates ? 'own view states' : !states ? 'view states' : 'other view states');
				},
			}), upcastPartial<IPaneCompositePartService>({
				setWindowPinnedViewContainers: (location: ViewContainerLocation, pinned: readonly IPinnedViewContainerState[] | undefined) => {
					if (!pinned) {
						initialized.push(`pinned view containers of ${location}`);
					}
				},
			}));
			return initialized;
		};
		const all = ['view locations', 'view states', ...[ViewContainerLocation.Sidebar, ViewContainerLocation.Panel, ViewContainerLocation.AuxiliaryBar].map(location => `pinned view containers of ${location}`)];

		assert.deepStrictEqual({
			disabled: initializesViews(false, 'review', 'review'),
			defaultLayout: initializesViews(true, undefined, 'review'),
			deletedLayout: initializesViews(true, 'review', 'other'),
			namedLayout: initializesViews(true, 'review', 'review'),
		}, { disabled: all, defaultLayout: all, deletedLayout: all, namedLayout: ['own view states'] });
	});

	test('while named layouts are disabled, the window shares the pinned view containers of the profile, also when it starts with a named layout active, and pinning does not change the layout, until they are enabled again', async () => {
		const unpinnedSearch = { ...search, pinned: false };
		const { service, window, storedLayouts, getPinned, setPinned, setEnabled } = createWindow({ layout: { name: 'Debug', sideBarPinnedViewContainers: [explorer] }, disabled: true, sideBarWindowPinned: [explorer] });
		await service.saveLayout();
		const ownAtStart = [...window.windowPinned.keys()];
		setPinned(ViewContainerLocation.Sidebar, [explorer, unpinnedSearch]);
		const whileDisabled = { profile: window.profilePinned.get(ViewContainerLocation.Sidebar), stored: storedLayouts()[0].sideBarPinnedViewContainers };

		await setEnabled(true);
		const whenEnabled = { own: [...window.windowPinned.keys()], shown: getPinned(ViewContainerLocation.Sidebar) };
		setPinned(ViewContainerLocation.Sidebar, [unpinnedSearch, explorer]);
		const savedWhenEnabled = storedLayouts()[0].sideBarPinnedViewContainers;

		await setEnabled(false);

		assert.deepStrictEqual({ ownAtStart, whileDisabled, whenEnabled, savedWhenEnabled, ownWhenDisabled: [...window.windowPinned.keys()], profile: window.profilePinned.get(ViewContainerLocation.Sidebar) }, {
			ownAtStart: [],
			whileDisabled: { profile: [explorer, unpinnedSearch], stored: [explorer] },
			whenEnabled: { own: [ViewContainerLocation.Sidebar, ViewContainerLocation.Panel, ViewContainerLocation.AuxiliaryBar], shown: [explorer] },
			savedWhenEnabled: [unpinnedSearch, explorer],
			ownWhenDisabled: [],
			profile: [explorer, unpinnedSearch],
		});
	});

	test('a bar that stores a registered view container only after the window learned of it, as a bar created again does, does not change the layout either', async () => {
		const { service, window, storedLayouts, removeViewContainer, addViewContainer } = createWindow();
		const unpinnedGitlens = { ...gitlens, pinned: false };
		window.profilePinned.set(ViewContainerLocation.Sidebar, [explorer, search, unpinnedGitlens]);
		await service.createLayout('Review');

		// The bar pins the view container again, as it is new to the bar
		removeViewContainer('gitlens', ViewContainerLocation.Sidebar, 'workbench.view.explorer');
		addViewContainer('gitlens', ViewContainerLocation.Sidebar, true);
		await service.saveLayout();

		assert.deepStrictEqual(storedLayouts()[0].sideBarPinnedViewContainers, [explorer, search, unpinnedGitlens]);
	});

	test('a named layout has its own view locations while it is active, so that moving a view container or a view changes only the layout, which saves it right away, also where the view container is in the bar of its new part, and neither the view locations nor the pinned view containers of the profile, and switching moves view containers before the parts apply, so that a part shows the view container that moved into it, and the default layout shares those of the profile', async () => {
		const { service, window, storedLayouts, getPinned, moveViewContainer, moveView, getViewContainerLocation } = createWindow();
		window.viewContainerLocations.set(search.id, ViewContainerLocation.Sidebar);
		window.parts = partsState(true, Position.BOTTOM, search.id);
		const debug = (await service.createLayout('Debug'))!;

		// The user moves Search to the panel and shows it there, opens the Explorer in the side bar, and moves the Outline view into Search
		moveViewContainer(search.id, ViewContainerLocation.Panel);
		moveView('outline', search.id);
		window.parts = { ...window.parts, sideBar: { ...window.parts.sideBar, viewContainerId: explorer.id }, panel: { ...window.parts.panel, viewContainerId: search.id } };
		const onDebug = { stored: storedLayouts()[0].viewLocations, storedPanel: storedLayouts()[0].panelPinnedViewContainers, sideBar: getPinned(ViewContainerLocation.Sidebar), panel: getPinned(ViewContainerLocation.Panel) };

		await service.switchLayout(service.layouts[0]);
		const onDefault = { search: getViewContainerLocation(search.id), sideBarShows: window.parts.sideBar.viewContainerId, panelShows: window.parts.panel.viewContainerId, own: window.windowViewLocations };

		await service.switchLayout(debug);
		const backOnDebug = { search: getViewContainerLocation(search.id), sideBarShows: window.parts.sideBar.viewContainerId, panelShows: window.parts.panel.viewContainerId, outline: window.windowViewLocations?.viewLocations.outline };

		const terminal = { id: 'terminal', pinned: true };
		assert.deepStrictEqual({ onDebug, onDefault, backOnDebug, profile: { viewLocations: window.profileViewLocations, sideBar: window.profilePinned.get(ViewContainerLocation.Sidebar), panel: window.profilePinned.get(ViewContainerLocation.Panel) } }, {
			onDebug: { stored: { viewContainerLocations: { [search.id]: ViewContainerLocation.Panel }, viewLocations: { outline: search.id } }, storedPanel: [terminal, search], sideBar: [explorer], panel: [terminal, search] },
			onDefault: { search: ViewContainerLocation.Sidebar, sideBarShows: search.id, panelShows: undefined, own: undefined },
			backOnDebug: { search: ViewContainerLocation.Panel, sideBarShows: explorer.id, panelShows: search.id, outline: search.id },
			profile: { viewLocations: noViewLocations, sideBar: [explorer, search], panel: [terminal] },
		});
	});

	test('a window that starts with a named layout active moves view containers where another window moved them meanwhile, also into a view container that another window created for views moved into a part of their own, which a part of the layout shows, and saving merges what the window moves into what is stored, so that what another window moved stays, also view containers that the window does not have', async () => {
		const missing = 'extension.missing';
		const scm = 'workbench.view.scm';
		const generated = 'workbench.views.service.panel.outline';
		const stored: IViewLocationCustomizations = { viewContainerLocations: { [missing]: ViewContainerLocation.Panel, [scm]: ViewContainerLocation.AuxiliaryBar, [generated]: ViewContainerLocation.Panel }, viewLocations: { outline: generated } };
		const panel = { ...partsState(true, Position.BOTTOM).panel, viewContainerId: 'terminal' };
		const { service, window, storedLayouts, storeFromOtherWindow, moveViewContainer, getViewContainerLocation } = createWindow({
			layout: { name: 'Review', viewLocations: stored, panel: { ...panel, viewContainerId: generated } },
			parts: { ...partsState(true, Position.BOTTOM), panel },
			windowViewLocations: { viewContainerLocations: { [missing]: ViewContainerLocation.Panel }, viewLocations: {} },
			missingViewContainers: [missing],
		});
		await service.saveLayout();
		const atStart = { scm: getViewContainerLocation(scm), panelShows: window.parts.panel.viewContainerId };

		// Another window moves the Run and Debug view container to the panel
		storeFromOtherWindow('restored', 'viewLocations', { ...stored, viewContainerLocations: { ...stored.viewContainerLocations, 'workbench.view.debug': ViewContainerLocation.Panel } });

		// This window moves Search to the panel, and Source Control back to its default part
		moveViewContainer(search.id, ViewContainerLocation.Panel);
		moveViewContainer(scm, undefined);

		assert.deepStrictEqual({ atStart, stored: storedLayouts()[0].viewLocations }, {
			atStart: { scm: ViewContainerLocation.AuxiliaryBar, panelShows: generated },
			stored: { viewContainerLocations: { [missing]: ViewContainerLocation.Panel, [generated]: ViewContainerLocation.Panel, 'workbench.view.debug': ViewContainerLocation.Panel, [search.id]: ViewContainerLocation.Panel }, viewLocations: { outline: generated } },
		});
	});

	test('saving keeps the location of a view container that the window created for views moved into a part of their own, and that it removed as the user moved the last of them out, while a view that another window moved into it is still in it, but not of a view container that the window moved back to its default part', async () => {
		const generated = 'workbench.views.service.panel.outline';
		const scm = 'workbench.view.scm';
		const viewLocations: IViewLocationCustomizations = { viewContainerLocations: { [generated]: ViewContainerLocation.Panel, [scm]: ViewContainerLocation.AuxiliaryBar }, viewLocations: { outline: generated } };
		const { service, storedLayouts, storeFromOtherWindow, moveView, moveViewContainer } = createWindow({ layout: { name: 'Review', viewLocations }, windowViewLocations: viewLocations });
		await service.saveLayout();

		// Another window moves the Timeline view next to Outline and their view container to the secondary side bar, and the npm Scripts view into Source Control
		storeFromOtherWindow('restored', 'viewLocations', { viewContainerLocations: { [generated]: ViewContainerLocation.AuxiliaryBar, [scm]: ViewContainerLocation.AuxiliaryBar }, viewLocations: { outline: generated, timeline: generated, npm: scm } });

		// This window moves Outline back to the Explorer, which removes its view container, and Source Control back to its default part
		moveView('outline', undefined);
		moveViewContainer(generated, undefined);
		moveViewContainer(scm, undefined);

		assert.deepStrictEqual(storedLayouts()[0].viewLocations, { viewContainerLocations: { [generated]: ViewContainerLocation.AuxiliaryBar }, viewLocations: { timeline: generated, npm: scm } });
	});

	test('saving keeps the location of a view container that the window created for views moved into a part of their own as the user moves a view into it after another window removed it, as the user moved the last of its views out there', async () => {
		const generated = 'workbench.views.service.panel.outline';
		const viewLocations: IViewLocationCustomizations = { viewContainerLocations: { [generated]: ViewContainerLocation.Panel }, viewLocations: { outline: generated } };
		const { service, storedLayouts, storeFromOtherWindow, moveView } = createWindow({ layout: { name: 'Review', viewLocations }, windowViewLocations: viewLocations });
		await service.saveLayout();

		// Another window moves Outline back to the Explorer, which removes its view container, and this window moves the Timeline view next to Outline
		storeFromOtherWindow('restored', 'viewLocations', noViewLocations);
		moveView('timeline', generated);

		assert.deepStrictEqual(storedLayouts()[0].viewLocations, { viewContainerLocations: { [generated]: ViewContainerLocation.Panel }, viewLocations: { timeline: generated } });
	});

	/** The state of the views of the Explorer with the given views hidden. */
	const explorerViews = (...hidden: string[]): IViewContainerViewStates => ({ global: ['outline', 'timeline'].map(id => ({ id, isHidden: hidden.includes(id) })), workspace: {} });

	test('a named layout has its own state of the views while it is active, which is saved with the layout and applies once its parts apply, so that hiding, moving, collapsing or resizing a view changes neither the other layouts nor the profile, and the default layout shares the state of the profile', async () => {
		const { service, window, storedLayouts, changeViewStates } = createWindow();
		window.profileViewStates = { explorer: explorerViews() };
		const debug = (await service.createLayout('Debug'))!;

		// The user hides Outline in the Debug layout, whose parts differ
		changeViewStates('explorer', explorerViews('outline'));
		window.parts = partsState(false, Position.RIGHT, 'workbench.view.debug');
		await service.switchLayout(service.layouts[0]);
		const onDefault = { own: window.windowViewStates, profile: window.profileViewStates, stored: storedLayouts()[0].viewStates };
		await service.switchLayout(debug);

		assert.deepStrictEqual({ onDefault, onDebug: window.windowViewStates, applied: window.viewStatesApplied }, {
			onDefault: { own: undefined, profile: { explorer: explorerViews() }, stored: { explorer: explorerViews('outline') } },
			onDebug: { explorer: explorerViews('outline') },
			applied: [
				{ viewStates: undefined, partsApplied: 0 },
				{ viewStates: { explorer: explorerViews() }, partsApplied: 0 },
				{ viewStates: undefined, partsApplied: 1 },
				{ viewStates: undefined, partsApplied: 1 },
				// Leaving the default layout, the window takes the state that it shares before the parts apply and resize the views
				{ viewStates: { explorer: explorerViews() }, partsApplied: 1 },
				{ viewStates: { explorer: explorerViews('outline') }, partsApplied: 2 },
				{ viewStates: { explorer: explorerViews('outline') }, partsApplied: 2 },
			],
		});
	});

	test('saving merges the view containers whose views the window changed into the stored state of the views, so that what another window changed of the views of other view containers stays, also of view containers that the window does not have', async () => {
		const scm: IViewContainerViewStates = { global: [{ id: 'scm', isHidden: false }], workspace: {} };
		const viewStates: IViewStates = { explorer: explorerViews(), scm };
		const { service, storedLayouts, storeFromOtherWindow, changeViewStates } = createWindow({ layout: { name: 'Review', viewStates }, windowViewStates: viewStates });
		await service.saveLayout();

		// Another window hides views of Source Control and of a view container that this window does not have, and this window hides Outline
		const otherWindow: IViewStates = { explorer: explorerViews(), scm: { global: [{ id: 'scm', isHidden: true }], workspace: {} }, missing: { global: [{ id: 'other', isHidden: true }], workspace: {} } };
		storeFromOtherWindow('restored', 'viewStates', otherWindow);
		changeViewStates('explorer', explorerViews('outline'));
		await service.saveLayout();

		assert.deepStrictEqual(storedLayouts()[0].viewStates, { ...otherWindow, explorer: explorerViews('outline') });
	});

	test('creating a layout from a named layout saves what changed in the named layout first, as switching does, so that it is there as the window returns to the named layout', async () => {
		const { service, window, storedLayouts, changeViewStates } = createWindow();
		window.profileViewStates = { explorer: explorerViews() };
		const focus = (await service.createLayout('Focus'))!;

		// The user hides Timeline and the side bar in Focus, and creates a layout before Focus is saved
		changeViewStates('explorer', explorerViews('timeline'));
		window.parts = partsState(false, Position.BOTTOM);
		await service.createLayout('Other');
		await service.switchLayout(focus);

		const changed = { sideBar: partsState(false, Position.BOTTOM).sideBar, viewStates: { explorer: explorerViews('timeline') } };
		assert.deepStrictEqual({ stored: Object.fromEntries(storedLayouts().map(({ name, sideBar, viewStates }) => [name, { sideBar, viewStates }])), onFocus: window.windowViewStates }, {
			stored: { Focus: changed, Other: changed },
			onFocus: { explorer: explorerViews('timeline') },
		});
	});

	test('disabling named layouts saves the state of the views into the active layout before the window shares that of the profile, and enabling them again gives the window that of the layout, also as another window changed it meanwhile, which a window that starts with the layout active applies too', async () => {
		const { service, window, storedLayouts, storeFromOtherWindow, changeViewStates, setEnabled } = createWindow({ layout: { name: 'Review', viewStates: { explorer: explorerViews('timeline') } }, windowViewStates: { explorer: explorerViews() } });
		await service.saveLayout();
		const started = window.windowViewStates;

		changeViewStates('explorer', explorerViews('outline'));
		await setEnabled(false);
		const disabled = { own: window.windowViewStates, stored: storedLayouts()[0].viewStates };
		storeFromOtherWindow('restored', 'viewStates', { explorer: explorerViews('outline', 'timeline') });
		window.viewsGiven.length = 0;
		await setEnabled(true);

		assert.deepStrictEqual({ started, disabled, enabled: window.windowViewStates, given: window.viewsGiven }, {
			started: { explorer: explorerViews('timeline') },
			disabled: { own: undefined, stored: { explorer: explorerViews('outline') } },
			enabled: { explorer: explorerViews('outline', 'timeline') },
			// View containers that move as the window gets its own view locations change the window's own state of the views
			given: ['own view states', 'own view locations', 'own view states'],
		});
	});

	test('a window that starts with a named layout active applies the state of the views of the layout once the parts of the layout applied, as the views resize with the parts, also when the window has the state of the layout', async () => {
		const explorerSized = (size: number): IViewStates => ({ explorer: { global: [], workspace: { outline: { collapsed: false, isHidden: false, size } } } });
		const { service, window } = createWindow({ layout: { name: 'Review', ...partsState(false, Position.RIGHT), viewStates: explorerSized(300) }, windowViewStates: explorerSized(300) });
		// The parts that the window restored differ from those of the layout, which another window changed, and the views resize as the parts apply
		window.onPartsApplied = () => window.windowViewStates = explorerSized(250);
		await service.saveLayout();

		assert.deepStrictEqual({ own: window.windowViewStates, applied: window.viewStatesApplied }, {
			own: explorerSized(300),
			applied: [{ viewStates: explorerSized(300), partsApplied: 1 }, { viewStates: explorerSized(300), partsApplied: 1 }],
		});
	});

	test('while named layouts are disabled, the window shares the view locations of the profile, also when it starts with a named layout active, and moving a view container changes the profile, until they are enabled again, which moves the view containers where the layout has them without changing the pinned view containers of the profile, and saves only what the window moves after that', async () => {
		const scm = 'workbench.view.scm';
		const debugViewLocations: IViewLocationCustomizations = { viewContainerLocations: { [search.id]: ViewContainerLocation.Panel }, viewLocations: {} };
		const { service, window, storedLayouts, storeFromOtherWindow, setEnabled, moveViewContainer, moveView, getViewContainerLocation } = createWindow({ layout: { name: 'Debug', viewLocations: debugViewLocations }, disabled: true, windowViewLocations: debugViewLocations });
		window.viewContainerLocations.set(search.id, ViewContainerLocation.Sidebar);
		await service.saveLayout();
		const locations = () => ({ search: getViewContainerLocation(search.id), scm: getViewContainerLocation(scm), own: !!window.windowViewLocations });
		const atStart = locations();
		moveViewContainer(scm, ViewContainerLocation.AuxiliaryBar);

		await setEnabled(true);
		const whenEnabled = locations();

		// Another window moves Search back to the side bar, and this window moves the Outline view into Search
		storeFromOtherWindow('restored', 'viewLocations', noViewLocations);
		moveView('outline', search.id);

		await setEnabled(false);

		assert.deepStrictEqual({ atStart, whenEnabled, whenDisabled: locations(), stored: storedLayouts()[0].viewLocations, storedPanel: storedLayouts()[0].panelPinnedViewContainers, profile: { viewLocations: window.profileViewLocations, pinned: Object.fromEntries(window.profilePinned) } }, {
			atStart: { search: ViewContainerLocation.Sidebar, scm: ViewContainerLocation.Sidebar, own: false },
			whenEnabled: { search: ViewContainerLocation.Panel, scm: ViewContainerLocation.Sidebar, own: true },
			whenDisabled: { search: ViewContainerLocation.Sidebar, scm: ViewContainerLocation.AuxiliaryBar, own: false },
			stored: { viewContainerLocations: {}, viewLocations: { outline: search.id } },
			storedPanel: undefined,
			profile: {
				viewLocations: { viewContainerLocations: { [scm]: ViewContainerLocation.AuxiliaryBar }, viewLocations: {} },
				pinned: { [ViewContainerLocation.Sidebar]: [explorer, search], [ViewContainerLocation.Panel]: [{ id: 'terminal', pinned: true }], [ViewContainerLocation.AuxiliaryBar]: [{ id: scm, pinned: true }] },
			},
		});
	});

	test('enabling named layouts again gives the window the view locations and the pinned view containers of the active layout without saving what the bars have meanwhile into it, as view containers that move change the bars', async () => {
		const debugViewLocations: IViewLocationCustomizations = { viewContainerLocations: { [search.id]: ViewContainerLocation.Panel }, viewLocations: {} };
		const terminal = { id: 'terminal', pinned: true };
		const { service, window, storedLayouts, getPinned, setPinned, setEnabled } = createWindow({ layout: { name: 'Debug', viewLocations: debugViewLocations, sideBarPinnedViewContainers: [explorer], panelPinnedViewContainers: [terminal, search] }, windowViewLocations: debugViewLocations, sideBarWindowPinned: [explorer] });
		window.viewContainerLocations.set(search.id, ViewContainerLocation.Sidebar);
		await service.saveLayout();
		await setEnabled(false);

		// The user unpins the Explorer for the profile
		setPinned(ViewContainerLocation.Sidebar, [{ ...explorer, pinned: false }, search]);
		await setEnabled(true);

		const { sideBarPinnedViewContainers, panelPinnedViewContainers } = storedLayouts()[0];
		assert.deepStrictEqual({ sideBarPinnedViewContainers, panelPinnedViewContainers, shown: getPinned(ViewContainerLocation.Sidebar) }, {
			sideBarPinnedViewContainers: [explorer],
			panelPinnedViewContainers: [terminal, search],
			shown: [explorer],
		});
	});

	test('a view container that the window gives up as named layouts are enabled again, as the view locations of the active layout do not have it, does not replace the view container that the layout stores for the part that showed it', async () => {
		const generated = 'workbench.views.service.panel.outline';
		const panel = { ...partsState(true, Position.BOTTOM).panel, viewContainerId: 'terminal' };
		const { service, window, storedLayouts, setEnabled } = createWindow({ layout: { name: 'Debug', viewLocations: noViewLocations, panel }, parts: { ...partsState(true, Position.BOTTOM), panel }, windowViewLocations: noViewLocations });
		await service.saveLayout();

		// While named layouts are disabled, the window has the view locations of the profile, which have Outline in a panel entry of its own, and the panel shows it
		window.profileViewLocations = { viewContainerLocations: { [generated]: ViewContainerLocation.Panel }, viewLocations: { outline: generated } };
		await setEnabled(false);
		window.parts = { ...window.parts, panel: { ...window.parts.panel, viewContainerId: generated } };
		await setEnabled(true);

		assert.deepStrictEqual({ panelShows: window.parts.panel.viewContainerId, stored: storedLayouts()[0].panel }, { panelShows: undefined, stored: panel });
	});

	test('the window saves the active layout periodically and as it closes, but not while named layouts are disabled, and not the parts that Zen mode hides', async () => {
		const { service, window, configurationService, storageService, toggleZenMode, storedLayouts } = createWindow();
		await service.createLayout('Debug');
		window.parts = partsState(false, Position.LEFT);
		const storedParts = () => {
			const { sideBar, panel, auxiliaryBar } = storedLayouts()[0];
			return { sideBar, panel, auxiliaryBar };
		};

		await configurationService.setUserConfiguration(NAMED_LAYOUTS_ENABLED_SETTING, false);
		storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const disabled = storedParts();

		await configurationService.setUserConfiguration(NAMED_LAYOUTS_ENABLED_SETTING, true);
		toggleZenMode();
		storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
		const inZenMode = storedParts();

		toggleZenMode();
		storageService.testEmitWillSaveState(WillSaveStateReason.NONE);
		const periodically = storedParts();

		window.parts = partsState(true, Position.RIGHT);
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const closing = storedParts();

		assert.deepStrictEqual({ disabled, inZenMode, periodically, closing }, {
			disabled: partsState(true, Position.BOTTOM),
			inZenMode: partsState(true, Position.BOTTOM),
			periodically: partsState(false, Position.LEFT),
			closing: partsState(true, Position.RIGHT),
		});
	});

	test('Zen mode ends before the window switches, so that the layout that was active saves its parts as they show outside of Zen mode', async () => {
		const { service, window, toggleZenMode, storedLayouts } = createWindow();
		const debug = (await service.createLayout('Debug'))!;
		window.parts = partsState(false, Position.RIGHT);

		toggleZenMode();
		await service.switchLayout(service.layouts[0]);
		await service.switchLayout(debug);

		assert.deepStrictEqual({ zenMode: window.zenMode, parts: window.parts, stored: storedLayouts()[0] }, {
			zenMode: false,
			parts: partsState(false, Position.RIGHT),
			stored: { name: 'Debug', ...partsState(false, Position.RIGHT), editorGroups: singleGroup, ...profilePinned, viewLocations: noViewLocations, viewStates: noViewStates },
		});
	});

	test('a switch applies the parts even when an editor refuses to move into fewer editor groups, and keeps the stored editor groups of the layout', async () => {
		const { service, window, storedLayouts } = createWindow();
		const debug = (await service.createLayout('Debug'))!;
		await service.switchLayout(service.layouts[0]);

		window.editorGroups = twoGroups;
		window.parts = partsState(false, Position.RIGHT);
		window.editorMoveVetoed = true;
		const switched = await service.switchLayout(debug);
		await service.saveLayout();

		assert.deepStrictEqual({ switched, active: service.activeLayout.name, parts: window.parts, editorGroups: window.editorGroups, stored: storedLayouts() }, {
			switched: true,
			active: 'Debug',
			parts: partsState(true, Position.BOTTOM),
			editorGroups: twoGroups,
			stored: [{ name: 'Debug', ...partsState(true, Position.BOTTOM), editorGroups: singleGroup, ...profilePinned, viewLocations: noViewLocations, viewStates: noViewStates }],
		});
	});

	test('the default layout keeps editor groups that do not apply, as an editor refuses to move, while its editor groups do not change, also as the window closes, and applies them when it next becomes active', async () => {
		const { service, window, storageService } = createWindow();
		const debug = (await service.createLayout('Debug'))!;
		window.editorGroups = twoGroups;
		window.editorMoveVetoed = true;
		await service.switchLayout(service.layouts[0]);
		const onDefault = window.editorGroups;

		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		await service.switchLayout(debug);
		const stored = defaultLayoutState(storageService)?.editorGroups;

		window.editorMoveVetoed = false;
		await service.switchLayout(service.layouts[0]);

		assert.deepStrictEqual({ onDefault, stored, editorGroups: window.editorGroups }, { onDefault: twoGroups, stored: singleGroup, editorGroups: singleGroup });
	});

	test('the default layout drops editor groups that did not apply once its editor groups change', async () => {
		const { service, window, storageService } = createWindow();
		const debug = (await service.createLayout('Debug'))!;
		window.editorGroups = twoGroups;
		window.editorMoveVetoed = true;
		await service.switchLayout(service.layouts[0]);
		window.editorGroups = threeGroups;
		await service.switchLayout(debug);

		assert.deepStrictEqual(defaultLayoutState(storageService)?.editorGroups, threeGroups);
	});

	test('deleting the active layout keeps the editor groups of the default layout that do not apply, until the window closes after its editor groups changed', async () => {
		const { service, window, storageService } = createWindow();
		const debug = (await service.createLayout('Debug'))!;
		window.editorGroups = twoGroups;
		window.editorMoveVetoed = true;
		await service.deleteLayout(debug);
		const kept = defaultLayoutState(storageService);

		window.editorGroups = threeGroups;
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);

		assert.deepStrictEqual({ kept, afterClose: defaultLayoutState(storageService) }, { kept: { editorGroups: singleGroup }, afterClose: null });
	});

	test('a window that starts with a named layout active applies what differs from it as it is stored, as part sizes are stored per profile and other windows can change the layout, but not editor groups that only differ by rounding', async () => {
		const restoredParts = partsState(false, Position.RIGHT, 'workbench.view.debug');
		const restoredEditorGroups = { orientation: GroupOrientation.HORIZONTAL, groups: [{ size: 0.5 }, { size: 0.5 }] };
		const { service, window } = createWindow({
			layout: { name: 'Debug', ...restoredParts, editorGroups: { orientation: GroupOrientation.HORIZONTAL, groups: [{ size: 0.503 }, { size: 0.497 }] } },
			editorGroups: restoredEditorGroups,
		});
		await service.saveLayout();

		assert.deepStrictEqual({ active: service.activeLayout.name, parts: window.parts, editorGroups: window.editorGroups, editorGroupsApplied: window.editorGroupsApplied }, {
			active: 'Debug',
			parts: restoredParts,
			editorGroups: restoredEditorGroups,
			editorGroupsApplied: 0,
		});
	});

	test('a window that starts with a named layout active applies it only once its editors restored, as editors still open into the editor groups that applying it can merge', async () => {
		const whenRestored = new DeferredPromise<void>();
		const restoredParts = partsState(false, Position.RIGHT, 'workbench.view.debug');
		const { service, window } = createWindow({ layout: { name: 'Debug', ...restoredParts, editorGroups: singleGroup }, editorGroups: twoGroups, whenRestored: whenRestored.p });
		await timeout(0);
		const beforeRestored = { parts: window.parts, editorGroups: window.editorGroups };

		whenRestored.complete();
		await service.saveLayout();

		assert.deepStrictEqual({ beforeRestored, parts: window.parts, editorGroups: window.editorGroups }, {
			beforeRestored: { parts: partsState(true, Position.BOTTOM), editorGroups: twoGroups },
			parts: restoredParts,
			editorGroups: singleGroup,
		});
	});

	test('a window that starts with a named layout active applies its editor groups before it compares the parts, as applying editor groups can restore a maximized part', async () => {
		const maximizedPanel = { ...partsState(true, Position.BOTTOM), panel: { ...partsState(true, Position.BOTTOM).panel, maximized: true } };
		const { service, window } = createWindow({ layout: { name: 'Debug', ...maximizedPanel, editorGroups: twoGroups }, parts: maximizedPanel });
		await service.saveLayout();

		assert.deepStrictEqual({ parts: window.parts, editorGroups: window.editorGroups }, { parts: maximizedPanel, editorGroups: twoGroups });
	});

	test('a window that starts in Zen mode applies the parts of its active layout when Zen mode ends, so that it saves only the parts that change after that', async () => {
		const restoredParts = partsState(false, Position.RIGHT, 'workbench.view.debug');
		const { service, window, toggleZenMode, storedLayouts, storeFromOtherWindow } = createWindow({ layout: { name: 'Debug', ...restoredParts, editorGroups: singleGroup }, zenMode: true });
		await service.saveLayout();
		const inZenMode = window.parts;

		const otherPanel = partsState(true, Position.LEFT).panel;
		storeFromOtherWindow('restored', 'panel', otherPanel);
		toggleZenMode();
		const afterZenMode = window.parts;

		const laterPanel = partsState(true, Position.TOP).panel;
		storeFromOtherWindow('restored', 'panel', laterPanel);
		await service.saveLayout();

		assert.deepStrictEqual({ inZenMode, afterZenMode, stored: storedLayouts() }, {
			inZenMode: { ...partsState(false, Position.BOTTOM), panel: { ...partsState(true, Position.BOTTOM).panel, visible: false } },
			afterZenMode: { ...restoredParts, panel: otherPanel },
			stored: [{ name: 'Debug', ...restoredParts, panel: laterPanel, editorGroups: singleGroup }],
		});
	});

	test('a window that starts in Zen mode gives the views the sizes that they had once the parts of its active layout apply as Zen mode ends, as the views resize with the parts', async () => {
		const explorerSized = (size: number): IViewStates => ({ explorer: { global: [], workspace: { outline: { collapsed: false, isHidden: false, size } } } });
		const { service, window, toggleZenMode } = createWindow({ layout: { name: 'Debug', ...partsState(false, Position.RIGHT, 'workbench.view.debug') }, zenMode: true, windowViewStates: explorerSized(300) });
		await service.saveLayout();

		// The views resize as the parts of the layout apply
		window.onPartsApplied = () => window.windowViewStates = explorerSized(250);
		window.viewStatesApplied.length = 0;
		toggleZenMode();

		assert.deepStrictEqual({ own: window.windowViewStates, applied: window.viewStatesApplied.map(({ viewStates }) => viewStates) }, { own: explorerSized(300), applied: [explorerSized(300)] });
	});

	test('while an editor group is maximized, the window does not save the editor groups, whose sizes the maximized group distorts, and restores the group before it creates a layout', async () => {
		const { service, window, storageService, toggleMaximizeGroup, storedLayouts } = createWindow();
		window.editorGroups = twoGroups;
		await service.createLayout('Debug');
		toggleMaximizeGroup();
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		await service.createLayout('Other');

		const editorGroups = Object.fromEntries(storedLayouts().map(layout => [layout.name, layout.editorGroups]));
		assert.deepStrictEqual({ editorGroups, groupMaximized: window.groupMaximized }, { editorGroups: { Debug: twoGroups, Other: twoGroups }, groupMaximized: false });
	});

	test('a window that starts with a maximized editor group keeps its editor groups, and once the group is restored, saves them only when they change', async () => {
		const { service, window, toggleMaximizeGroup, storedLayouts, storeFromOtherWindow } = createWindow({ layout: { name: 'Debug', editorGroups: threeGroups }, editorGroups: twoGroups, groupMaximized: true });
		await service.saveLayout();
		const editorGroupsApplied = window.editorGroupsApplied;

		toggleMaximizeGroup();
		storeFromOtherWindow('restored', 'editorGroups', singleGroup);
		await service.saveLayout();

		assert.deepStrictEqual({ editorGroupsApplied, stored: storedLayouts() }, { editorGroupsApplied: 0, stored: [{ name: 'Debug', editorGroups: singleGroup }] });
	});

	test('while named layouts are disabled, the window does not create, save, switch, rename or delete layouts, also when a command runs that the setting hides', async () => {
		const { service, window, configurationService, storedLayouts } = createWindow();
		const debug = (await service.createLayout('Debug'))!;
		window.parts = partsState(false, Position.LEFT);

		await configurationService.setUserConfiguration(NAMED_LAYOUTS_ENABLED_SETTING, false);
		const results = {
			created: await service.createLayout('Other'),
			saved: await service.saveLayout(),
			switched: await service.switchLayout(service.layouts[0]),
			renamed: await service.renameLayout(debug, 'Renamed'),
			deleted: await service.deleteLayout(debug),
		};

		assert.deepStrictEqual({ results, active: service.activeLayout.name, parts: window.parts, stored: storedLayouts() }, {
			results: { created: undefined, saved: false, switched: false, renamed: false, deleted: false },
			active: 'Debug',
			parts: partsState(false, Position.LEFT),
			stored: [{ name: 'Debug', ...partsState(true, Position.BOTTOM), editorGroups: singleGroup, ...profilePinned, viewLocations: noViewLocations, viewStates: noViewStates }],
		});
	});

	test('a deletion that waits for the window to restore does not delete the layout when named layouts are disabled meanwhile', async () => {
		const whenRestored = new DeferredPromise<void>();
		const { service, configurationService, storedLayouts } = createWindow({ layout: { name: 'Debug', ...partsState(false, Position.RIGHT) }, whenRestored: whenRestored.p });

		const deleted = service.deleteLayout(service.activeLayout);
		await timeout(0);
		await configurationService.setUserConfiguration(NAMED_LAYOUTS_ENABLED_SETTING, false);
		whenRestored.complete();

		assert.deepStrictEqual({ deleted: await deleted, stored: storedLayouts() }, {
			deleted: false,
			stored: [{ name: 'Debug', ...partsState(false, Position.RIGHT) }],
		});
	});

	test('deleting the active layout applies the default layout without saving the deleted one, and a layout that another window deletes leaves this window with its arrangement as its default layout', async () => {
		const { service, window, removeFromOtherWindow, storageService, storedLayouts } = createWindow();
		const scratch = (await service.createLayout('Scratch'))!;
		window.parts = partsState(false, Position.RIGHT);
		await service.deleteLayout(scratch);
		const deleted = { active: service.activeLayout.name, layouts: service.layouts.map(layout => layout.name), parts: window.parts, stored: storedLayouts() };

		const debug = (await service.createLayout('Debug'))!;
		window.parts = partsState(false, Position.LEFT);
		const activeLayouts: string[] = [];
		store.add(service.onDidChangeActiveLayout(layout => activeLayouts.push(layout.name)));
		removeFromOtherWindow(debug.id);
		const deletedElsewhere = {
			active: service.activeLayout.name,
			layouts: service.layouts.map(layout => layout.name),
			parts: window.parts,
			activeLayouts,
			defaultLayout: storageService.get('workbench.namedLayouts.defaultLayout', StorageScope.WORKSPACE),
			switched: await service.switchLayout(debug),
			renamed: await service.renameLayout(debug, 'Renamed'),
			stored: storedLayouts(),
		};

		assert.deepStrictEqual({ deleted, deletedElsewhere }, {
			deleted: { active: 'Default', layouts: ['Default'], parts: partsState(true, Position.BOTTOM), stored: [] },
			deletedElsewhere: { active: 'Default', layouts: ['Default'], parts: partsState(false, Position.LEFT), activeLayouts: ['Default'], defaultLayout: undefined, switched: false, renamed: false, stored: [] },
		});
	});

	test('a named layout gives the window its settings while it is active, also as the window starts and as another window changes or renames it, a new layout gets the settings of the active layout, and the default layout, disabling named layouts and deleting the layout remove them', async () => {
		const { service, configurationService, storageService, storeFromOtherWindow, setEnabled } = createWindow({ layout: { name: 'Debug', settings: '{ "workbench.editor.showTabs": "single" }' } });
		const current = () => ({ name: configurationService.layoutSettings?.name, settings: configurationService.layoutConfiguration });

		const onStart = current();
		storeFromOtherWindow('restored', 'settings', '{ "workbench.editor.showTabs": "none" }');
		storeFromOtherWindow('restored', 'name', 'Debugging');
		const changedInOtherWindow = current();

		const review = (await service.createLayout('Review'))!;
		const created = { ...current(), resource: configurationService.layoutSettings?.resource.toString() };
		await service.switchLayout(service.layouts[0]);
		const onDefault = current();
		await service.switchLayout(review);
		await setEnabled(false);
		const disabled = current();
		await setEnabled(true);
		const enabledAgain = current();
		await service.deleteLayout(review);

		assert.deepStrictEqual({ onStart, changedInOtherWindow, created, onDefault, disabled, enabledAgain, deleted: current(), storedSettings: storageService.get(`${LAYOUT_STORAGE_KEY_PREFIX}${review.id}.settings`, StorageScope.APPLICATION) }, {
			onStart: { name: 'Debug', settings: { 'workbench.editor.showTabs': 'single' } },
			changedInOtherWindow: { name: 'Debugging', settings: { 'workbench.editor.showTabs': 'none' } },
			created: { name: 'Review', settings: { 'workbench.editor.showTabs': 'none' }, resource: `vscode-layout-settings:/${review.id}/settings.json` },
			onDefault: { name: undefined, settings: {} },
			disabled: { name: undefined, settings: {} },
			enabledAgain: { name: 'Review', settings: { 'workbench.editor.showTabs': 'none' } },
			deleted: { name: undefined, settings: {} },
			storedSettings: undefined,
		});
	});

	test('enabling or disabling named layouts while the window still restores gives the window the settings of the active layout or removes them', async () => {
		const whenRestored = new DeferredPromise<void>();
		const { configurationService, setEnabled } = createWindow({ layout: { name: 'Debug', settings: '{ "workbench.editor.showTabs": "single" }' }, whenRestored: whenRestored.p });
		const current = () => ({ name: configurationService.layoutSettings?.name, settings: configurationService.layoutConfiguration });

		const onStart = current();
		await setEnabled(false);
		const disabled = current();
		await setEnabled(true);
		const enabledAgain = current();
		await whenRestored.complete();

		assert.deepStrictEqual({ onStart, disabled, enabledAgain }, {
			onStart: { name: 'Debug', settings: { 'workbench.editor.showTabs': 'single' } },
			disabled: { name: undefined, settings: {} },
			enabledAgain: { name: 'Debug', settings: { 'workbench.editor.showTabs': 'single' } },
		});
	});

	test('lists the default layout first and the others by name, also those that another window creates, and ignores what is stored that is not valid', async () => {
		const { service, window, storeFromOtherWindow } = createWindow();
		const zeta = (await service.createLayout('Zeta'))!;
		const renamed = await service.renameLayout(zeta, 'Beta');

		const otherPanel = partsState(true, Position.RIGHT).panel;
		storeFromOtherWindow('alpha', 'name', 'Alpha');
		storeFromOtherWindow('alpha', 'sideBar', { visible: true, size: -300 });
		storeFromOtherWindow('alpha', 'panel', otherPanel);
		storeFromOtherWindow('alpha', 'editorGroups', { orientation: GroupOrientation.HORIZONTAL, groups: [{ groups: [{ groups: [{}, {}] }] }] });
		storeFromOtherWindow('alpha', 'viewLocations', { viewContainerLocations: { [search.id]: 7 }, viewLocations: {} });
		storeFromOtherWindow('alpha', 'viewStates', { explorer: { global: [{ id: 'outline', isHidden: 'yes' }], workspace: {} } });
		storeFromOtherWindow('gamma', 'name', 'Gamma');
		storeFromOtherWindow('gamma', 'editorGroups', '{"orientation":0,"groups":[{"size":1e999},{"size":1}]}');
		storeFromOtherWindow('gamma', 'viewLocations', { viewContainerLocations: {}, viewLocations: { outline: 5 } });
		storeFromOtherWindow('gamma', 'viewStates', { explorer: { global: [], workspace: { outline: { collapsed: true, isHidden: false, size: -5 } } } });
		storeFromOtherWindow('orphan', 'sideBar', partsState(false, Position.BOTTOM).sideBar);
		storeFromOtherWindow('blank', 'name', '  ');
		storeFromOtherWindow('default', 'name', 'Other Default');
		const layouts = service.layouts.map(layout => layout.name);
		await service.switchLayout(service.layouts[1]);
		await service.switchLayout(service.layouts[3]);

		assert.deepStrictEqual({ renamed, layouts, parts: window.parts, editorGroups: window.editorGroups, viewLocations: window.windowViewLocations, viewStates: window.windowViewStates }, {
			renamed: true,
			layouts: ['Default', 'Alpha', 'Beta', 'Gamma'],
			parts: { ...partsState(true, Position.BOTTOM), panel: otherPanel },
			editorGroups: singleGroup,
			viewLocations: noViewLocations,
			viewStates: noViewStates,
		});
	});
});
