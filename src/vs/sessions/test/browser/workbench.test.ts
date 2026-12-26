/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, scheduleAtNextAnimationFrame } from '../../../base/browser/dom.js';
import { Direction, Grid, ISerializableView, ISerializedGrid, ISerializedNode, LayoutPriority, SerializableGrid, Sizing } from '../../../base/browser/ui/grid/grid.js';
import { toAction } from '../../../base/common/actions.js';
import { Emitter, Event as BaseEvent } from '../../../base/common/event.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { autorun, constObservable, IObservable, observableValue } from '../../../base/common/observable.js';
import { SashState } from '../../../base/browser/ui/sash/sash.js';
import { mainWindow } from '../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { TestView } from '../../../base/test/browser/ui/grid/util.js';
import { StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { Part } from '../../../workbench/browser/part.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, LayoutSettings, ModernUIDensity, PanelAlignment, Parts } from '../../../workbench/services/layout/browser/layoutService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestExperimentTriggerTelemetryService } from '../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, SESSIONS_LAYOUT_EDGE_TABS_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, SessionsListAutoHide } from '../../../workbench/contrib/sessions/common/sessionConfig.js';
import { DesktopChangesEditorTransitionContext } from '../../../workbench/contrib/sessions/common/contextkeys.js';
import { ActiveEditorContext } from '../../../workbench/common/contextkeys.js';
import { ViewContainerLocation } from '../../../workbench/common/views.js';
import { MockContextKeyService } from '../../../platform/keybinding/test/common/mockKeybindingService.js';
import { EmptyFileEditorInput } from '../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { DockedAuxiliaryBarController, IDockedAuxiliaryBarHost } from '../../browser/dockedAuxiliaryBarController.js';
import { upcastPartial } from '../../../base/test/common/mock.js';
import { IAuxiliaryWindow, IAuxiliaryWindowOpenEvent } from '../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { ContentPart } from '../../../workbench/browser/parts/editor/contentPart.js';
import { addAuxiliaryWindowContainers, ISidePaneState, ISidePaneToggleEvent, ISidePaneToggleOptions, LinkedLayoutChange, LinkedLayoutEffect, SidePaneWidth, Workbench } from '../../browser/workbench.js';
import { AgentWorkbenchLayout } from '../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { DesktopWorkbench, DockedEditorSizeMemento } from '../../browser/desktopWorkbench.js';
import { AGENTS_SIDE_PANE_MULTIPLE_TABS_CLASS, getSessionsPartFrameInset, getSidePaneFrameInset } from '../../../workbench/browser/parts/sessions/agentsPartCard.js';
import { SessionActivityBarColumn } from '../../../workbench/browser/parts/sessions/sessionActivityBarHost.js';
import { MenuActivityBar, MenuActivityBarSize } from '../../../workbench/browser/parts/activitybar/menuActivityBar.js';
import { DesktopMainEditorPart } from '../../browser/parts/desktopEditorPart.js';
import { MainEditorPart } from '../../browser/parts/editorPart.js';
import { EditorParts } from '../../browser/parts/editorParts.js';
import { DockedEditorInput } from '../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { EditorInputCapabilities, IEditorPartOptions, IEditorPartOptionsChangeEvent } from '../../../workbench/common/editor.js';
import { GroupDirection, GroupOrientation, IEditorGroupsService } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { SESSIONS_LIST_MINIMUM_WIDTH } from '../../browser/parts/sidebarPart.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { NotificationsFilter, Severity } from '../../../platform/notification/common/notification.js';
import { NotificationsList } from '../../../workbench/browser/parts/notifications/notificationsList.js';
import { DEFAULT_NOTIFICATION_ROW_HEIGHT, onDidChangeNotificationRowHeight, setNotificationRowHeight } from '../../../workbench/browser/parts/notifications/notificationsViewer.js';
import { NotificationViewItem } from '../../../workbench/common/notifications.js';
import { workbenchInstantiationService } from '../../../workbench/test/browser/workbenchTestServices.js';
import { DEFAULT_EDITOR_PART_OPTIONS, IEditorGroupViewOptions } from '../../../workbench/browser/parts/editor/editor.js';
import { EditorInput } from '../../../workbench/common/editor/editorInput.js';
import '../../../workbench/contrib/sessions/browser/parts/media/chatCompositeBar.css';
import '../../browser/mobile/media/mobileWorkbench.css';
import { TestDataTelemetryService } from '../../../platform/telemetry/test/common/testTelemetryService.js';

interface IViewSize { width: number; height: number }
type TestSerializedGrid = Omit<ISerializedGrid, 'root'> & { root: Extract<ISerializedNode, { type: 'branch' }> };

class TestPartView extends TestView implements ISerializableView {
	get priority(): LayoutPriority {
		return this.part === Parts.SESSIONS_PART ? LayoutPriority.High : LayoutPriority.Normal;
	}

	get snap(): boolean {
		return this.part === Parts.EDITOR_PART;
	}

	constructor(readonly part: Parts) {
		const minimumWidth = part === Parts.SESSIONS_PART || part === Parts.EDITOR_PART ? 300 : 0;
		super(minimumWidth, Number.POSITIVE_INFINITY, 0, Number.POSITIVE_INFINITY);
	}

	toJSON(): object {
		return { type: this.part };
	}
}

/** Minimal docked editor input for testing the desktop reveal policy. */
class TestDockedEditorInput extends DockedEditorInput {
	constructor() {
		super(upcastPartial<IEditorGroupsService>({ parts: [] }), upcastPartial<IWorkbenchLayoutService>({ onDidChangePartVisibility: BaseEvent.None, isVisible: () => true }));
	}
	override get typeId(): string { return 'test.dockedEditor'; }
	override get resource(): undefined { return undefined; }
}

suite('Sessions - Workbench', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('the editor parts of a window of content parts, such as a chat window, show while the editor part of the main window hides; those of an editor window follow it', () => {
		// A chat window is built of content parts; an editor window has an editor part of its own.
		const chatWindow = { vscodeWindowId: 2 } as Window & { vscodeWindowId: number };
		const editorWindow = { vscodeWindowId: 3 } as Window & { vscodeWindowId: number };
		const workbench: { isVisible(part: Parts, targetWindow?: Window): boolean } = Object.assign(Object.create(Workbench.prototype), {
			_effectiveVisible: () => false,
			layoutPolicy: { viewportClass: { get: () => 'desktop' } },
			editorGroupService: { parts: [Object.assign(Object.create(ContentPart.prototype), { windowId: 2 }), { windowId: 3 }] },
		});
		assert.deepStrictEqual({
			mainEditor: workbench.isVisible(Parts.EDITOR_PART, mainWindow),
			mainEditorWithoutWindow: workbench.isVisible(Parts.EDITOR_PART),
			chatWindowEditor: workbench.isVisible(Parts.EDITOR_PART, chatWindow),
			chatWindowPanel: workbench.isVisible(Parts.PANEL_PART, chatWindow),
			editorWindowEditor: workbench.isVisible(Parts.EDITOR_PART, editorWindow),
		}, { mainEditor: false, mainEditorWithoutWindow: false, chatWindowEditor: true, chatWindowPanel: false, editorWindowEditor: false });
	});

	test('leaves native resize to the host window while retaining iOS and mobile viewport listeners', () => {
		const viewport = mainWindow.visualViewport;
		assert.ok(viewport);
		const results = [false, true].map(isIOSWindow => {
			const listeners = store.add(new DisposableStore());
			let layouts = 0;
			let viewportClass: 'phone' | 'tablet' | 'desktop' = 'desktop';
			const workbench: { registerLayoutListeners(isIOSWindow: boolean): void } = Object.assign(Object.create(Workbench.prototype), {
				parent: document.createElement('div'),
				_register: <T extends IDisposable>(disposable: T) => listeners.add(disposable),
				layout: () => layouts++,
				layoutPolicy: { viewportClass: { get: () => viewportClass } },
			});
			workbench.registerLayoutListeners(isIOSWindow);
			mainWindow.dispatchEvent(new Event('resize'));
			const native = layouts;
			viewport.dispatchEvent(new Event('resize'));
			const desktopVisual = layouts;
			viewportClass = 'phone';
			viewport.dispatchEvent(new Event('resize'));
			const phoneVisual = layouts;
			viewportClass = 'tablet';
			viewport.dispatchEvent(new Event('resize'));
			const tabletVisual = layouts;
			listeners.dispose();
			mainWindow.dispatchEvent(new Event('resize'));
			viewport.dispatchEvent(new Event('resize'));
			return { isIOSWindow, native, desktopVisual, phoneVisual, tabletVisual, afterDisposal: layouts };
		});
		assert.deepStrictEqual(results, [
			{ isIOSWindow: false, native: 0, desktopVisual: 0, phoneVisual: 1, tabletVisual: 2, afterDisposal: 2 },
			{ isIOSWindow: true, native: 1, desktopVisual: 1, phoneVisual: 1, tabletVisual: 1, afterDisposal: 1 },
		]);
	});

	test('constrains main container height to the visual viewport for phone and tablet classes only', () => {
		const viewportClasses: readonly ('phone' | 'tablet' | 'desktop')[] = ['phone', 'tablet', 'desktop'];
		const results = viewportClasses.map(viewportClass => {
			const fakeWindow: { document: { body: object }; visualViewport: { height: number }; window?: object } = {
				document: { body: {} },
				visualViewport: { height: 860 },
			};
			fakeWindow.window = fakeWindow;
			const mainContainer = document.createElement('div');
			let laidOutDimension: { width: number; height: number } | undefined;
			const workbench: { layout(): void } = Object.assign(Object.create(Workbench.prototype), {
				parent: {
					clientWidth: 800,
					clientHeight: 1280,
					ownerDocument: { defaultView: fakeWindow },
				},
				mainContainer,
				mainWindowFullscreen: false,
				_previousViewportClass: viewportClass,
				layoutPolicy: {
					update: () => { },
					viewportClass: { get: () => viewportClass },
				},
				isModernUICompact: () => false,
				logService: { trace: () => { } },
				_layoutGrid: () => { },
				_attachSidePane: () => { },
				_layoutSidePane: () => { },
				layoutMobileSidebar: () => { },
				handleContainerDidLayout: (_container: HTMLElement, dimension: { width: number; height: number }) => {
					laidOutDimension = { width: dimension.width, height: dimension.height };
				},
			});
			workbench.layout();
			return {
				viewportClass,
				width: laidOutDimension?.width,
				height: laidOutDimension?.height,
				styleHeight: mainContainer.style.height,
				phoneLayout: mainContainer.classList.contains('phone-layout'),
			};
		});
		assert.deepStrictEqual(results, [
			{ viewportClass: 'phone', width: 800, height: 860, styleHeight: '860px', phoneLayout: true },
			{ viewportClass: 'tablet', width: 800, height: 860, styleHeight: '860px', phoneLayout: false },
			{ viewportClass: 'desktop', width: 800, height: 1280, styleHeight: '1280px', phoneLayout: false },
		]);
	});

	// Real Workbench methods invoked against a prototype-chained fake harness so
	// the protected layout hooks dispatch to the base (grid) or DesktopWorkbench
	// (docked) override, exactly as at runtime.
	const setEditorHidden = Reflect.get(Workbench.prototype, 'setEditorHidden') as (this: ITestWorkbench, hidden: boolean, explicit?: boolean) => void;
	const setAuxiliaryBarHidden = Reflect.get(Workbench.prototype, 'setAuxiliaryBarHidden') as (this: ITestWorkbench, hidden: boolean) => void;
	const setAuxiliaryBarHiddenForResize = Reflect.get(Workbench.prototype, 'setAuxiliaryBarHiddenForResize') as (this: ITestWorkbench, hidden: boolean) => void;
	const setSideBarHidden = Reflect.get(Workbench.prototype, 'setSideBarHidden') as (this: ITestWorkbench, hidden: boolean) => void;
	const handleDidCloseEditor = Reflect.get(Workbench.prototype, 'handleDidCloseEditor') as (this: ITestWorkbench) => void;
	const setEditorMaximized = Reflect.get(Workbench.prototype, 'setEditorMaximized') as (this: IMaximizeTestHarness, maximized: boolean) => void;
	const onEditorNodeResized = Reflect.get(DesktopWorkbench.prototype, '_onEditorNodeResized') as (this: ITestWorkbench, nodeWidth: number) => void;
	const onGridDidChange = Reflect.get(DesktopWorkbench.prototype, '_onGridDidChange') as (this: ITestWorkbench) => void;
	const onEditorPartGridVisibilityChange = Reflect.get(DesktopWorkbench.prototype, '_onEditorPartGridVisibilityChange') as (this: ITestWorkbench, visible: boolean) => void;
	const persistedEditorWidth = Reflect.get(DesktopWorkbench.prototype, '_persistedEditorWidth') as (this: ITestWorkbench, editorGridWidth: number | undefined) => number | undefined;
	const rememberAttachedEditorMaximizedState = Reflect.get(Workbench.prototype, 'rememberAttachedEditorMaximizedState') as (this: IWorkbenchTestHarness) => void;
	const restoreAttachedEditorMaximizedState = Reflect.get(Workbench.prototype, 'restoreAttachedEditorMaximizedState') as (this: IWorkbenchTestHarness) => void;
	const loadPartVisibility = Reflect.get(Workbench.prototype, '_loadPartVisibility') as (this: IWorkbenchTestHarness, storageService: { get(): string | undefined; remove(): void }) => { editor?: boolean; auxiliaryBar?: boolean; sidebar?: boolean };
	const savePartVisibility = Reflect.get(Workbench.prototype, '_savePartVisibility') as (this: IWorkbenchTestHarness) => void;
	const applyPersistedPartVisibility = Reflect.get(Workbench.prototype, '_applyPersistedPartVisibility') as (this: IWorkbenchTestHarness) => void;
	const revealEditorOnOpen = Reflect.get(Workbench.prototype, 'revealEditorOnOpen') as (this: IWillOpenTestHarness, e: { groupId: number; editor: unknown }) => void;
	const revealEditorOnOpenDesktop = Reflect.get(DesktopWorkbench.prototype, 'revealEditorOnOpen') as (this: IWillOpenTestHarness, e: { groupId: number; editor: unknown }) => void;
	const createDesktopGridDescriptor = Reflect.get(Workbench.prototype, 'createDesktopGridDescriptor') as (this: IGridDescriptorTestHarness, width: number, height: number) => TestSerializedGrid;
	const loadPanelAlignment = Reflect.get(Workbench.prototype, '_loadPanelAlignment') as (this: Pick<IPanelAlignmentTestHarness, 'agentWorkbenchLayout'>, storageService: { get(key: string, scope: StorageScope): string | undefined }) => PanelAlignment;
	const setPanelAlignment = Workbench.prototype.setPanelAlignment as (this: IPanelAlignmentTestHarness, alignment: PanelAlignment) => void;
	const registerEditorPaneVisibilityClass = Reflect.get(Workbench.prototype, '_registerEditorPaneVisibilityClass') as (this: object, editorPart: { readonly onDidVisibilityChange: BaseEvent<boolean> }) => void;
	const registerGridMaximizationListener = Reflect.get(Workbench.prototype, '_registerGridMaximizationListener') as (this: {
		workbenchGrid: Pick<Grid, 'onDidChangeViewMaximized'>;
		_register<T extends IDisposable>(disposable: T): T;
		_fireDidChangePartVisibility(partId: Parts, visible: boolean): void;
		isVisible(part: Parts): boolean;
	}) => void;
	const updateSessionsSidePaneDivider = Reflect.get(Workbench.prototype, '_updateSessionsSidePaneDivider') as (this: { workbenchGrid: { element: HTMLElement }; sessionsPartView: ISerializableView; editorPartView: ISerializableView }) => void;
	const toggleMaximizedPanel = Workbench.prototype.toggleMaximizedPanel as (this: IPanelMaximizationTestHarness) => void;
	const savePartSizes = Reflect.get(Workbench.prototype, '_savePartSizes') as (this: ISavePartSizesTestHarness) => void;
	const isEditorPaneVisible = Workbench.prototype.isEditorPaneVisible as (this: ITestWorkbench) => boolean;
	const isDesktopEditorPaneVisible = DesktopWorkbench.prototype.isEditorPaneVisible as (this: ITestWorkbench) => boolean;
	const toggleSecondarySideBarDesktop = DesktopWorkbench.prototype.toggleSecondarySideBar as (this: ITestWorkbench) => void;
	const isSecondarySideBarVisibleDesktop = DesktopWorkbench.prototype.isSecondarySideBarVisible as (this: ITestWorkbench) => boolean;
	const toggleSidePane = DesktopWorkbench.prototype.toggleSidePane as (this: ITestWorkbench, options?: ISidePaneToggleOptions) => boolean;
	const canOpenSidePaneAtEitherWidth = DesktopWorkbench.prototype.canOpenSidePaneAtEitherWidth as (this: ITestWorkbench) => boolean;
	const setAutoHideSessionsList = Workbench.prototype.setAutoHideSessionsList as (this: ITestWorkbench, mode: SessionsListAutoHide) => void;
	const getLinkedLayoutEffect = Workbench.prototype.getLinkedLayoutEffect as (this: ITestWorkbench, change: LinkedLayoutChange) => LinkedLayoutEffect | undefined;
	const toggleSessionsList = Workbench.prototype.toggleSessionsList as (this: ITestWorkbench) => boolean;
	const getSidePaneWidth = DesktopWorkbench.prototype.getSidePaneWidth as (this: ITestWorkbench) => SidePaneWidth | undefined;
	const setSidePaneWidth = DesktopWorkbench.prototype.setSidePaneWidth as (this: ITestWorkbench, width: SidePaneWidth) => void;
	const setDockedAuxiliaryBarWidth = DesktopWorkbench.prototype.setDockedAuxiliaryBarWidth as (this: ITestWorkbench, width: number) => void;
	const suppressEditorPartAutoVisibility = Workbench.prototype.suppressEditorPartAutoVisibility as (this: ITestWorkbench) => IDisposable;
	const hideSidePane = Workbench.prototype.hideSidePane as (this: ITestWorkbench) => void;
	const captureSidePaneComposition = Workbench.prototype.captureSidePaneComposition as (this: ITestWorkbench) => ISidePaneState;
	const restoreSidePaneComposition = Workbench.prototype.restoreSidePaneComposition as (this: ITestWorkbench, composition: ISidePaneState) => void;
	const applyCustomViewGridVisibility = Reflect.get(Workbench.prototype, '_applyCustomViewGridVisibility') as (this: ITestWorkbench, descriptor: object | undefined, isPhoneLayout?: boolean) => void;
	const setSessionsHidden = Reflect.get(Workbench.prototype, 'setSessionsHidden') as (this: ITestWorkbench, hidden: boolean) => void;
	const setPanelHidden = Reflect.get(Workbench.prototype, 'setPanelHidden') as (this: ITestWorkbench, hidden: boolean) => void;
	const updateMobileCustomViewNavigation = Reflect.get(Workbench.prototype, '_updateMobileCustomViewNavigation') as (this: ITestWorkbench) => void;
	const isVisible = Workbench.prototype.isVisible as (this: ITestWorkbench, part: Parts) => boolean;
	const toggleSecondarySideBar = Workbench.prototype.toggleSecondarySideBar as (this: ITestWorkbench) => void;
	const restoreSessionsPartOnActivation = Reflect.get(Workbench.prototype, '_restoreSessionsPartOnActivation') as (this: ITestWorkbench) => void;
	const restoreEditorPartOnActivation = Reflect.get(Workbench.prototype, '_restoreEditorPartOnActivation') as (this: ITestWorkbench) => void;
	const layoutGrid = Reflect.get(Workbench.prototype, '_layoutGrid') as (this: IContainerResizeTestHarness) => void;
	const layoutDesktopGrid = Reflect.get(DesktopWorkbench.prototype, '_layoutGrid') as (this: IContainerResizeTestHarness) => void;
	const preserveSessionsEditorRatio = Reflect.get(DesktopWorkbench.prototype, '_preserveSessionsEditorRatio') as (this: IProportionalResizeTestHarness, previousSessionsWidth: number, previousEditorWidth: number) => void;
	const registerEditorPartFocus = Reflect.get(Workbench.prototype, 'registerEditorPartFocus') as (this: {
		editorGroupService: {
			mainPart: {
				readonly onDidFocus: BaseEvent<void>;
			};
		};
		_register<T extends IDisposable>(disposable: T): T;
		_restoreEditorPartOnActivation(): void;
	}) => void;
	const registerNotificationRowHeight = Reflect.get(Workbench.prototype, 'registerNotificationRowHeight') as (this: {
		layoutPolicy: { isPhoneLayout: IObservable<boolean> };
		_register<T extends IDisposable>(disposable: T): T;
	}) => void;
	const logWindowLayout = Reflect.get(Workbench.prototype, 'logWindowLayout') as (this: ITestWorkbench, telemetryService: TestDataTelemetryService) => void;

	// --- Harness ------------------------------------------------------------

	interface ITestWorkbench {
		partVisibility: { sidebar: boolean; auxiliaryBar: boolean; editor: boolean; panel: boolean; sessions: boolean; customViewGrid: boolean };
		auxiliaryBarPartView: object;
		_savedPartSizes: { sidebar?: number; auxiliaryBar?: number; editor?: number; sessions?: number; panel?: number; sidePaneChatShare?: number; sidePanePanelStop?: boolean };
		_editorMaximized: boolean;
		_editorRevealedExplicitly: boolean;
		_editorPartAutoVisibilitySuppressionCount: number;
		_restoreAttachedEditorMaximizedOnShow: boolean;
		_restoreSidePaneEditorMaximizedOnShow: boolean;
		_hasAppliedInitialEditorSplit: boolean;
		_dockedAuxiliaryBarWidth: number;
		_syncingEditorVisibility: boolean;
		_memento: DockedEditorSizeMemento;
		readonly resizes: IViewSize[];
		readonly distributions: object[];
		readonly visibilityChanges: boolean[];
		readonly events: IPartVisibilityChangeEvent[];
		readonly classToggles: { name: string; force: boolean }[];
		readonly counts: { save: number; layout: number };
		readonly sidePaneReveals: boolean[];
		readonly focusedParts: Parts[];
		readonly renderedCustomViews: (object | undefined)[];
		readonly gridVisibility: Map<object, boolean>;
		readonly mobileNavLayers: string[];
		readonly focusedSessions: number;
		readonly customViewTransitionSteps: string[];
		readonly sidePaneToggleEvents: ('will' | { readonly did: ISidePaneToggleEvent })[];
		layoutPolicy: { viewportClass: { get(): string } };
		sessionsPartView: object;
		panelPartView: object;
		customViewGridPartView: object;
		editorPartView: object;
		workbenchGrid: {
			getViewSize(view: object): IViewSize;
			isViewVisible(view: object): boolean;
			resizeView(view: object, size: IViewSize): void;
		};
		paneCompositeService: {
			getActivePaneComposite(): object | undefined;
			hideActivePaneComposite(): void;
		};
		setEditorHidden(hidden: boolean, explicit?: boolean): void;
		setAuxiliaryBarHidden(hidden: boolean): void;
		setEditorMaximized(maximized: boolean): void;
	}

	interface IGridDescriptorTestHarness extends ITestWorkbench {
		_panelAlignment: PanelAlignment;
		_customViewAllowsPanel?: boolean;
		_customViewPanelVisible?: boolean;
		_savedPartSizes: { sidebar?: number; auxiliaryBar?: number; auxiliaryBarHeight?: number; editor?: number; sessions?: number; panel?: number };
		layoutPolicy: {
			getPartSizes(width: number, height: number): { sideBarSize: number; auxiliaryBarSize: number; panelSize: number };
			viewportClass: { get(): string };
		};
		titleBarPartView: { minimumHeight: number };
	}

	interface IPanelAlignmentTestHarness {
		agentWorkbenchLayout: AgentWorkbenchLayout;
		/** Whether the side pane shows, which the alignment keeps answering while it moves the grid's views. */
		isEditorPaneVisible?(): boolean;
		_panelAlignment: PanelAlignment;
		partVisibility: { customViewGrid: boolean };
		_customViewAllowsPanel: boolean;
		_customViewPanelVisible?: boolean;
		_panelMaximizedEditorState?: { width: number | undefined };
		_maximumEditorDimensionsOverride?: IViewSize;
		panelPartView: object;
		editorPartView: object;
		sessionsPartView: object;
		customViewGridPartView: object;
		workbenchGrid: {
			element?: HTMLElement;
			isViewVisible(view: object): boolean;
			isViewMaximized(view: object): boolean;
			getViewSize(view: object): IViewSize;
			getViewCachedVisibleSize(view: object): number | undefined;
			setViewVisible?(view: object, visible: boolean): void;
			moveView(view: object, size: number | Sizing, referenceView: object, direction: Direction): void;
			resizeView(view: object, size: IViewSize): void;
			exitMaximizedView(): void;
		};
		mainContainer: { classList: { toggle(name: string, force: boolean): void } };
		getMaximumEditorDimensions(container: object): IViewSize;
		storageService: { store(key: string, value: string, scope: StorageScope, target: StorageTarget): void };
		_onDidChangePanelAlignment: { fire(alignment: PanelAlignment): void };
		_runWithEditorResizeSyncSuspended(fn: () => void): void;
		_layoutGrid(): void;
		hasFocus(part: Parts): boolean;
		focusPart(part: Parts): void;
	}

	interface IPanelMaximizationTestHarness {
		_panelMaximizedEditorState?: { width: number | undefined };
		focusPart(part: Parts): void;
		panelPartView: object;
		editorPartView: object;
		titleBarPartView: object;
		sideBarPartView: object;
		workbenchGrid: {
			isViewMaximized(view: object): boolean;
			isViewVisible(view: object): boolean;
			getViewSize(view: object): IViewSize;
			maximizeView(view: object, hiddenViews: object[]): void;
			resizeView(view: object, size: IViewSize): void;
			exitMaximizedView(): void;
		};
		_runWithEditorResizeSyncSuspended(fn: () => void): void;
		isPanelMaximized(): boolean;
	}

	type PartTopology = Parts | PartTopology[];

	function getPartTopology(node: ISerializedNode): PartTopology {
		if (node.type === 'leaf') {
			return (node.data as { type: Parts }).type;
		}
		return node.data.map(getPartTopology);
	}

	interface IProportionalResizeTestHarness {
		partVisibility: { auxiliaryBar: boolean };
		sessionsPartView: { minimumWidth: number };
		editorPartView: { minimumWidth: number };
		workbenchGrid: {
			getViewSize(view: object): IViewSize;
			resizeView(view: object, size: IViewSize): void;
		};
		_runWithEditorResizeSyncSuspended(fn: () => void): void;
	}

	interface IContainerResizeTestHarness extends IProportionalResizeTestHarness {
		partVisibility: { sidebar: boolean; editor: boolean; auxiliaryBar: boolean };
		mobileTopBarElement: undefined;
		layoutPolicy: { viewportClass: { get(): string } };
		_mainContainerDimension: IViewSize;
		workbenchGrid: IProportionalResizeTestHarness['workbenchGrid'] & {
			isViewVisible(view: object): boolean;
			layout(width: number, height: number): void;
		};
	}

	interface ISavePartSizesTestHarness {
		editorPartView: object;
		sessionsPartView: object;
		sideBarPartView: object;
		auxiliaryBarPartView: object;
		panelPartView: object;
		partVisibility: { sidebar: boolean; auxiliaryBar: boolean; editor: boolean; panel: boolean; sessions: boolean };
		_savedPartSizes: { editor?: number };
		_dockedAuxiliaryBarWidth: number;
		_memento: DockedEditorSizeMemento;
		logService: undefined;
		workbenchGrid: {
			getViewSize(view: object): IViewSize;
			getViewCachedVisibleSize(view: object): number | undefined;
		};
		storageService: { store(key: string, value: string, ...rest: unknown[]): void };
	}

	interface IHostOptions {
		single?: boolean;
		partVisibility?: Partial<ITestWorkbench['partVisibility']>;
		sessionsWidth?: number;
		windowWidth?: number;
		editorWidth?: number;
		sideBarWidth?: number;
		panelHeight?: number;
		panelHeightOnEditorShow?: number;
		dockedWidth?: number;
		customViewEditorSize?: IViewSize;
		customViewAuxiliaryBarSize?: IViewSize;
		hasAppliedInitialEditorSplit?: boolean;
		/** Use the real `setEditorMaximized` instead of the no-op stub. */
		editorMaximize?: boolean;
		suppressionCount?: number;
		focusedPart?: Parts;
		editorGroupService?: { mainPart: { groups: readonly { isEmpty: boolean }[] } };
		viewDescriptorService?: {
			getDefaultViewContainer(...args: unknown[]): { id: string } | undefined;
			getViewContainerById?(id: string): { hideIfEmpty: boolean } | null;
			getViewContainerModel?(container: object): { activeViewDescriptors: readonly object[] };
		};
	}

	function createHost(options: IHostOptions = {}): ITestWorkbench {
		const editorPartView = { minimumWidth: 300 };
		const sessionsPartView = { minimumWidth: 300 };
		const sideBarPartView = {};
		const auxiliaryBarPartView = {};
		const panelPartView = {};
		const customViewGridPartView = {};
		const resizes: IViewSize[] = [];
		const distributions: object[] = [];
		const visibilityChanges: boolean[] = [];
		const events: IPartVisibilityChangeEvent[] = [];
		const classToggles: { name: string; force: boolean }[] = [];
		const counts = { save: 0, layout: 0 };
		const sidePaneReveals: boolean[] = [];
		const focusedParts: Parts[] = [];
		const renderedCustomViews: (object | undefined)[] = [];
		const gridVisibility = new Map<object, boolean>();
		const mobileNavLayers: string[] = [];
		const customViewTransitionSteps: string[] = [];
		let focusedSessions = 0;
		let sessionsContentVisible = true;
		const sidePaneToggleEvents: ('will' | { did: ISidePaneToggleEvent })[] = [];
		const notifyPartVisibility = (view: object, visible: boolean) => notifyPartVisibilityOn(host as unknown as ITestWorkbench, view, visible);
		let editorNodeVisible = (options.partVisibility?.editor ?? false) || (options.partVisibility?.auxiliaryBar ?? true);
		let sideBarNodeVisible = options.partVisibility?.sidebar ?? true;
		const viewSizes = new Map<object, IViewSize>([
			[editorPartView, { width: options.editorWidth ?? 0, height: 800 }],
			[sessionsPartView, { width: options.sessionsWidth ?? 1000, height: 800 }],
			[sideBarPartView, { width: options.sideBarWidth ?? 280, height: 800 }],
			[auxiliaryBarPartView, { width: 300, height: 800 }],
			[panelPartView, { width: 1000, height: options.panelHeight ?? 300 }],
		]);

		const partVisibility = { sidebar: true, auxiliaryBar: true, editor: false, panel: false, sessions: true, customViewGrid: false, ...options.partVisibility };
		const host = {
			editorPartView,
			sessionsPartView,
			sideBarPartView,
			auxiliaryBarPartView,
			panelPartView,
			customViewGridPartView,
			_editorPartContainer: undefined,
			mainContainer: { classList: { toggle: (name: string, force: boolean) => { classToggles.push({ name, force }); } } },
			partVisibility,
			workbenchGrid: {
				width: options.windowWidth ?? 1000,
				layout: () => { },
				getViewSize: (view: object) => viewSizes.get(view) ?? { width: 0, height: 0 },
				getViewCachedVisibleSize: (view: object) => viewSizes.get(view)?.width,
				isViewVisible: (view: object) => view === editorPartView ? editorNodeVisible : true,
				hasMaximizedView: () => false,
				exitMaximizedView: () => { },
				setViewVisible: (view: object, visible: boolean, sizing?: { type: string }) => {
					if (view === customViewGridPartView) {
						customViewTransitionSteps.push(`grid:customView:${visible}`);
					} else if (view === sessionsPartView) {
						customViewTransitionSteps.push(`grid:sessions:${visible}`);
					}
					if (view === editorPartView) {
						editorNodeVisible = visible;
						if (visible && partVisibility.editor && options.panelHeightOnEditorShow !== undefined) {
							viewSizes.set(panelPartView, { width: 1000, height: options.panelHeightOnEditorShow });
						}
					} else if (view === sideBarPartView && sideBarNodeVisible !== visible) {
						const sideBarWidth = viewSizes.get(sideBarPartView)!.width;
						const sessionsSize = viewSizes.get(sessionsPartView)!;
						viewSizes.set(sessionsPartView, {
							width: sessionsSize.width + (visible ? -sideBarWidth : sideBarWidth),
							height: sessionsSize.height,
						});
						sideBarNodeVisible = visible;
					} else if (view === customViewGridPartView && visible) {
						if (options.customViewEditorSize) {
							viewSizes.set(editorPartView, options.customViewEditorSize);
						}
						if (options.customViewAuxiliaryBarSize) {
							viewSizes.set(auxiliaryBarPartView, options.customViewAuxiliaryBarSize);
						}
					}
					gridVisibility.set(view, visible);
					visibilityChanges.push(visible);
					if (visible && sizing?.type === 'distribute') {
						distributions.push(view);
					}
					notifyPartVisibility(view, visible);
				},
				resizeView: (view: object, size: IViewSize) => {
					resizes.push(size);
					viewSizes.set(view, size);
					if (view === editorPartView && partVisibility.editor && options.panelHeightOnEditorShow !== undefined) {
						viewSizes.set(panelPartView, { width: 1000, height: options.panelHeightOnEditorShow });
					}
				},
			},
			_mainContainerDimension: { width: options.windowWidth ?? 1000, height: 800 },
			layoutPolicy: { viewportClass: { get: () => 'desktop' } },
			agentWorkbenchLayout: options.single ? AgentWorkbenchLayout.Desktop : AgentWorkbenchLayout.Mobile,
			_hasAppliedInitialEditorSplit: options.hasAppliedInitialEditorSplit ?? false,
			_savedPartSizes: {},
			_editorRevealedExplicitly: false,
			_editorMaximized: false,
			_panelAlignment: 'justify',
			_editorPartAutoVisibilitySuppressionCount: options.suppressionCount ?? 0,
			_restoreAttachedEditorMaximizedOnShow: false,
			_restoreSidePaneEditorMaximizedOnShow: false,
			configurationService: new TestConfigurationService(),
			editorGroupService: options.editorGroupService,
			paneCompositeService: {
				getActivePaneComposite: () => undefined,
				hideActivePaneComposite: () => { },
				getLastActivePaneCompositeId: () => undefined,
				openPaneComposite: () => { },
			},
			viewDescriptorService: options.viewDescriptorService ?? { getDefaultViewContainer: () => undefined },
			// docked bookkeeping
			_dockedAuxiliaryBarWidth: options.dockedWidth ?? DockedAuxiliaryBarController.DEFAULT_WIDTH,
			_syncingEditorVisibility: false,
			_memento: new DockedEditorSizeMemento(),
			// stubs for the heavy base helpers the hooks call
			_savePartVisibility: () => { counts.save++; },
			_fireDidChangePartVisibility: (partId: Parts, visible: boolean, source?: 'resize') => { events.push({ partId, visible, ...(source ? { source } : {}) }); },
			_onDidRevealSidePane: { fire: () => { sidePaneReveals.push(true); } },
			_onDidChangeEditorMaximized: { fire: () => { } },
			_onWillToggleSidePane: { fire: () => { sidePaneToggleEvents.push('will'); } },
			_onDidToggleSidePane: { fire: (event: ISidePaneToggleEvent) => { sidePaneToggleEvents.push({ did: event }); } },
			_notifyContainerDidLayout: () => { },
			_layoutDockedAuxBar: () => { counts.layout++; },
			layoutMobileSidebar: () => { },
			...(options.editorMaximize ? {} : { setEditorMaximized: () => { } }),
			hasFocus: (part: Parts) => options.focusedPart === part,
			focusPart: (part: Parts) => { focusedParts.push(part); },
			layout: () => { },
			mobileNavStack: {
				has: (layer: string) => mobileNavLayers.includes(layer),
				push: (layer: string) => { mobileNavLayers.push(layer); },
				popSilently: (layer: string) => { mobileNavLayers.splice(mobileNavLayers.indexOf(layer), 1); },
			},
			customViewGridPartService: { setView: (descriptor: object | undefined) => { renderedCustomViews.push(descriptor); }, focusActiveView: () => { } },
			_customViewVisibleKey: { set: () => { } },
			_customViewAllowsPanelKey: { set: () => { } },
			_customViewAllowsPanel: false,
			_customViewPanelVisible: false,
			sessionsPartService: {
				focusNewSessionSlot: () => { focusedSessions++; },
				setContentVisible: (visible: boolean) => {
					if (sessionsContentVisible !== visible) {
						sessionsContentVisible = visible;
						customViewTransitionSteps.push(`content:${visible}`);
					}
				},
			},
			sessionsService: { focusActiveSession: () => { focusedSessions++; } },
			// captures
			resizes,
			distributions,
			visibilityChanges,
			events,
			classToggles,
			counts,
			sidePaneReveals,
			focusedParts,
			renderedCustomViews,
			gridVisibility,
			mobileNavLayers,
			customViewTransitionSteps,
			sidePaneToggleEvents,
			get focusedSessions() { return focusedSessions; },
		};

		Object.setPrototypeOf(host, options.single ? DesktopWorkbench.prototype : Workbench.prototype);
		return host as unknown as ITestWorkbench;
	}

	// The real SplitView calls `Part.setVisible` when a view's grid visibility
	// changes, which the workbench maps back onto the desired part visibility.
	// Reproduce that feedback so tests catch state being overwritten by it.
	function notifyPartVisibilityOn(host: ITestWorkbench, view: object, visible: boolean): void {
		if ((host as unknown as { _applyingCustomViewGridVisibility: boolean })._applyingCustomViewGridVisibility) {
			return;
		}
		if (view === host.sessionsPartView) {
			setSessionsHidden.call(host, !visible);
		} else if (view === host.panelPartView) {
			setPanelHidden.call(host, !visible);
		} else if (view === host.auxiliaryBarPartView) {
			host.setAuxiliaryBarHidden(!visible);
		}
	}

	// --- Notifications ------------------------------------------------------

	test('logs the selected Agents window layout', () => {
		const telemetryService = new TestDataTelemetryService();

		logWindowLayout.call(createHost(), telemetryService);
		logWindowLayout.call(createHost({ single: true }), telemetryService);

		assert.deepStrictEqual(telemetryService.events, [
			{ name: 'agents/windowLayout', data: { layout: 'mobile' } },
			{ name: 'agents/windowLayout', data: { layout: 'sidePane' } },
		]);
	});

	test('uses touch-sized notification rows on phone layouts', () => {
		setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT);
		const registeredDisposables = store.add(new DisposableStore());
		const isPhoneLayout = observableValue('isPhoneLayout', false);
		const rowHeights: number[] = [];
		store.add(onDidChangeNotificationRowHeight(height => rowHeights.push(height)));

		store.add(toDisposable(() => setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT)));
		registerNotificationRowHeight.call({
			layoutPolicy: { isPhoneLayout },
			_register: disposable => registeredDisposables.add(disposable),
		});

		isPhoneLayout.set(true, undefined);
		isPhoneLayout.set(false, undefined);
		registeredDisposables.dispose();

		assert.deepStrictEqual(rowHeights, [34, 56, 34, 42]);
	});

	test('keeps phone notification actions visible below a two-line prompt', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.phone-layout.mobile-workbench'));
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = 'position: fixed; top: 0; left: 0; width: 320px; --vscode-spacing-size80: 8px; --vscode-spacing-size120: 12px; --vscode-spacing-size160: 16px;';
		registerNotificationRowHeight.call({ layoutPolicy: { isPhoneLayout: constObservable(true) }, _register: disposable => store.add(disposable) });
		const list = store.add(workbenchInstantiationService(undefined, store).createInstance(NotificationsList, root, {}));
		const notification = NotificationViewItem.create({
			severity: Severity.Error, message: 'Cannot connect to the selected environment.',
			actions: { primary: [toAction({ id: 'retry', label: 'Retry', run: () => { } })] },
		}, { global: NotificationsFilter.OFF, sources: new Map() })!;
		store.add(toDisposable(() => notification.close()));
		list.show();
		list.layout(320);
		list.updateNotificationsList(0, 0, [notification]);

		const button = root.querySelector<HTMLElement>('.monaco-button')!;
		const dismiss = root.querySelector<HTMLElement>('.notification-list-item-toolbar-container .action-label')!;
		const message = root.querySelector<HTMLElement>('.notification-list-item-message')!;
		const range = mainWindow.document.createRange();
		range.selectNodeContents(button);
		const label = range.getBoundingClientRect();
		const bounds = button.getBoundingClientRect();
		const hasFullTarget = (element: HTMLElement) => {
			const { left, top, width, height } = element.getBoundingClientRect();
			return width >= 44 && height >= 44 && [top + 1, top + height - 1].every(y => element.contains(mainWindow.document.elementFromPoint(left + width / 2, y)));
		};
		range.selectNodeContents(message.firstElementChild!);
		const prompt = range.getBoundingClientRect();
		const messageBounds = message.getBoundingClientRect();
		assert.deepStrictEqual({
			promptLines: range.getClientRects().length,
			promptVisible: prompt.top >= messageBounds.top && prompt.bottom <= Math.min(messageBounds.bottom, bounds.top),
			centeredLabel: Math.abs(label.top + label.bottom - bounds.top - bounds.bottom) <= 4 && Math.abs(label.left + label.right - bounds.left - bounds.right) <= 2,
			retryTarget: hasFullTarget(button),
			dismissTarget: hasFullTarget(dismiss),
		}, {
			promptLines: 2, promptVisible: true, centeredLabel: true, retryTarget: true, dismissTarget: true,
		});
	});

	test('centers notification content in touch-sized phone rows', () => {
		const root = document.createElement('div');
		root.className = 'agent-sessions-workbench phone-layout';
		const list = document.createElement('div');
		list.className = 'notifications-list-container';
		const item = document.createElement('div');
		item.className = 'notification-list-item';
		const mainRow = document.createElement('div');
		mainRow.className = 'notification-list-item-main-row';
		item.appendChild(mainRow);
		list.appendChild(item);
		root.appendChild(list);
		document.body.appendChild(root);

		store.add(toDisposable(() => root.remove()));
		assert.strictEqual(mainWindow.getComputedStyle(mainRow).alignItems, 'center');
	});

	test('keeps the bottom panel inset when the primary sidebar is hidden', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench'));
		root.style.cssText = 'width: 800px; --vscode-agents-layout-floatingPanelGap: 4px;';
		const panel = append(root, $('.part.panel'));
		panel.style.transition = 'none';
		const gaps = (classes: string) => {
			root.className = `monaco-workbench agent-sessions-workbench ${classes}`;
			const rootBounds = root.getBoundingClientRect();
			const panelBounds = panel.getBoundingClientRect();
			return {
				left: panelBounds.left - rootBounds.left,
				right: rootBounds.right - panelBounds.right,
			};
		};

		store.add(toDisposable(() => root.remove()));
		assert.deepStrictEqual({
			sidebarVisible: gaps('panel-alignment-justify'),
			sidebarHidden: gaps('nosidebar panel-alignment-justify'),
			sidebarHiddenCentered: gaps('nosidebar panel-alignment-center'),
			phone: gaps('nosidebar phone-layout panel-alignment-justify'),
		}, {
			sidebarVisible: { left: 0, right: 0 },
			sidebarHidden: { left: 4, right: 0 },
			sidebarHiddenCentered: { left: 4, right: 4 },
			phone: { left: 0, right: 0 },
		});
	});

	test('matches only the Agents cards next to macOS window corners', () => {
		const root = document.createElement('div');
		root.style.cssText = '--vscode-cornerRadius-large: 8px; --vscode-agents-layout-floatingPanelGap: 4px; --vscode-strokeThickness: 1px; --window-zoom-factor: 1;';
		const grid = document.createElement('div');
		grid.className = 'monaco-grid-view';
		root.appendChild(grid);
		const createPart = (classes: string) => {
			const part = document.createElement('div');
			part.className = `part ${classes}`;
			grid.appendChild(part);
			return part;
		};
		const sessions = createPart('sessionspart sessions-chat-surface agents-part-card agents-card-surface');
		const sessionView = document.createElement('div');
		sessionView.className = 'session-view session-grid-bottom-left session-grid-bottom-right';
		sessions.appendChild(sessionView);
		const internalSessionView = document.createElement('div');
		internalSessionView.className = 'session-view';
		sessions.appendChild(internalSessionView);
		const customView = createPart('customviewgrid agents-part-card agents-card-surface');
		const editor = createPart('editor');
		const auxiliaryBar = createPart('auxiliarybar');
		const panel = createPart('panel');
		const activityBar = createPart('session-activity-bar-column').appendChild(document.createElement('div'));
		activityBar.className = 'session-activity-bar docked';
		const connectedTabs = 'modern-ui-tabs modern-ui-connected-editor-tabs';
		const corners = (part: HTMLElement, classes: string, pseudoElement?: string) => {
			root.className = `monaco-workbench agent-sessions-workbench mac macos-tahoe ${classes}`;
			const style = mainWindow.getComputedStyle(part, pseudoElement);
			return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius];
		};
		document.body.appendChild(root);

		store.add(toDisposable(() => root.remove()));
		assert.deepStrictEqual({
			sessions: corners(sessions, 'nopanel noeditorpane'),
			sessionsWithoutSidebar: corners(sessions, 'nopanel noeditorpane nosidebar'),
			sessionsBesideEditor: corners(sessions, 'nopanel noauxiliarybar'),
			sessionsBesideEditorWithoutSidebar: corners(sessions, 'nopanel noauxiliarybar nosidebar'),
			sessionView: corners(sessionView, `${connectedTabs} nopanel noeditorpane`),
			sessionViewWithoutSidebar: corners(sessionView, `${connectedTabs} nopanel noeditorpane nosidebar`),
			sessionViewBesideEditor: corners(sessionView, `${connectedTabs} nopanel noauxiliarybar`),
			sessionViewBesideEditorWithoutSidebar: corners(sessionView, `${connectedTabs} nopanel noauxiliarybar nosidebar`),
			sessionViewAbovePanel: corners(sessionView, `${connectedTabs} noeditorpane nosidebar`),
			sessionViewBorder: corners(sessionView, `${connectedTabs} nopanel noeditorpane nosidebar`, '::after'),
			internalSessionView: corners(internalSessionView, `${connectedTabs} nopanel noeditorpane nosidebar`),
			sessionViewWithoutConnectedTabs: corners(sessionView, 'modern-ui-tabs nopanel noeditorpane nosidebar'),
			sessionViewWithoutModernTabs: corners(sessionView, 'modern-ui-connected-editor-tabs nopanel noeditorpane nosidebar'),
			customView: corners(customView, 'nopanel noeditorpane nosessionspart'),
			editor: corners(editor, 'nopanel noauxiliarybar'),
			dockedEditor: corners(editor, 'nopanel dock-detail-panel'),
			editorBesideDetails: corners(editor, 'nopanel'),
			details: corners(auxiliaryBar, 'nopanel'),
			detailsWithoutEditor: corners(auxiliaryBar, 'nopanel nomaineditorarea'),
			sessionsAbovePanel: corners(sessions, 'noeditorpane'),
			editorAbovePanel: corners(editor, 'noauxiliarybar'),
			panel: corners(panel, ''),
			panelWithoutSidebar: corners(panel, 'nosidebar'),
			centeredPanel: corners(panel, 'panel-alignment-center dock-detail-panel'),
			centeredPanelWithoutSidebar: corners(panel, 'panel-alignment-center dock-detail-panel nosidebar'),
			centeredEditor: corners(editor, 'panel-alignment-center dock-detail-panel'),
			centeredPanelWithoutSidePane: corners(panel, 'panel-alignment-center dock-detail-panel noeditorpane'),
			activityBar: corners(activityBar, 'nopanel noeditorpane session-activity-bar-column-visible'),
			activityBarBesidePanel: corners(activityBar, 'session-activity-bar-column-visible'),
			sessionsBesideActivityBar: corners(sessions, 'nopanel noeditorpane session-activity-bar-column-visible'),
			sessionViewBesideActivityBar: corners(sessionView, `${connectedTabs} nopanel noeditorpane session-activity-bar-column-visible`),
			editorBesideActivityBar: corners(editor, 'nopanel noauxiliarybar session-activity-bar-column-visible'),
			panelBesideActivityBar: corners(panel, 'session-activity-bar-column-visible'),
		}, {
			sessions: ['8px', '8px', '12px', '8px'],
			sessionsWithoutSidebar: ['8px', '8px', '12px', '12px'],
			sessionsBesideEditor: ['8px', '8px', '8px', '8px'],
			sessionsBesideEditorWithoutSidebar: ['8px', '8px', '8px', '12px'],
			sessionView: ['7px', '7px', '11px', '7px'],
			sessionViewWithoutSidebar: ['7px', '7px', '11px', '11px'],
			sessionViewBesideEditor: ['7px', '7px', '7px', '7px'],
			sessionViewBesideEditorWithoutSidebar: ['7px', '7px', '7px', '11px'],
			sessionViewAbovePanel: ['7px', '7px', '7px', '7px'],
			sessionViewBorder: ['7px', '7px', '11px', '11px'],
			internalSessionView: ['7px', '7px', '7px', '7px'],
			sessionViewWithoutConnectedTabs: ['7px', '7px', '11px', '11px'],
			sessionViewWithoutModernTabs: ['0px', '0px', '0px', '0px'],
			customView: ['8px', '8px', '12px', '8px'],
			editor: ['8px', '8px', '12px', '8px'],
			dockedEditor: ['8px', '8px', '12px', '8px'],
			editorBesideDetails: ['8px', '0px', '0px', '8px'],
			details: ['0px', '8px', '12px', '0px'],
			detailsWithoutEditor: ['8px', '8px', '12px', '8px'],
			sessionsAbovePanel: ['8px', '8px', '8px', '8px'],
			editorAbovePanel: ['8px', '8px', '8px', '8px'],
			panel: ['8px', '8px', '12px', '8px'],
			panelWithoutSidebar: ['8px', '8px', '12px', '12px'],
			centeredPanel: ['8px', '8px', '8px', '8px'],
			centeredPanelWithoutSidebar: ['8px', '8px', '8px', '12px'],
			centeredEditor: ['8px', '8px', '12px', '8px'],
			centeredPanelWithoutSidePane: ['8px', '8px', '12px', '8px'],
			activityBar: ['0px', '0px', '12px', '0px'],
			activityBarBesidePanel: ['0px', '0px', '12px', '0px'],
			sessionsBesideActivityBar: ['8px', '8px', '8px', '8px'],
			sessionViewBesideActivityBar: ['7px', '7px', '7px', '7px'],
			editorBesideActivityBar: ['8px', '8px', '8px', '8px'],
			panelBesideActivityBar: ['8px', '8px', '8px', '8px'],
		});
	});

	test('draws the compact separator between the cards and the Session Activity Bar column', () => {
		const root = append(document.body, $('div'));
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-agentsPanel-border: rgb(1, 2, 3); --vscode-agentsActivityBar-border: transparent;';
		const activityBar = append(root, $('.session-activity-bar-column.session-activity-bar-host'));
		const strip = append(activityBar, $('.menu-activity-bar.session-activity-bar.docked'));
		store.add(toDisposable(() => root.remove()));
		const separator = (classes: string) => {
			root.className = `monaco-workbench agent-sessions-workbench ${classes}`;
			return mainWindow.getComputedStyle(strip).borderLeft;
		};

		assert.deepStrictEqual({
			compact: separator('modern-ui-compact'),
			compactHighContrastDark: separator('modern-ui-compact hc-black'),
			compactHighContrastLight: separator('modern-ui-compact hc-light'),
			defaultDensity: separator(''),
		}, {
			compact: '1px solid rgb(1, 2, 3)',
			compactHighContrastDark: '1px solid rgba(0, 0, 0, 0)',
			compactHighContrastLight: '1px solid rgba(0, 0, 0, 0)',
			defaultDensity: '1px solid rgba(0, 0, 0, 0)',
		});
	});

	test('keeps Agents window corner geometry native-only and zoom-aware', () => {
		const root = document.createElement('div');
		root.style.cssText = '--vscode-cornerRadius-large: 8px; --vscode-agents-layout-floatingPanelGap: 4px; --vscode-strokeThickness: 1px;';
		const card = document.createElement('div');
		card.className = 'part sessionspart sessions-chat-surface agents-part-card agents-card-surface';
		const sessionView = document.createElement('div');
		sessionView.className = 'session-view session-grid-bottom-left session-grid-bottom-right';
		card.appendChild(sessionView);
		root.appendChild(card);
		document.body.appendChild(root);
		const radius = (classes: string, zoomFactor = 1) => {
			root.className = `monaco-workbench agent-sessions-workbench modern-ui-tabs modern-ui-connected-editor-tabs nopanel noeditorpane ${classes}`;
			root.style.setProperty('--window-zoom-factor', String(zoomFactor));
			return [
				mainWindow.getComputedStyle(card).borderBottomRightRadius,
				mainWindow.getComputedStyle(sessionView).borderBottomRightRadius,
			];
		};

		store.add(toDisposable(() => root.remove()));
		assert.deepStrictEqual({
			tahoe: radius('mac macos-tahoe'),
			olderMacOS: radius('mac'),
			zoomedIn: radius('mac macos-tahoe', 2),
			zoomedOut: radius('mac macos-tahoe', 0.5),
			clamped: radius('mac macos-tahoe', 4),
			highContrast: radius('mac macos-tahoe hc-black'),
			fullscreen: radius('mac macos-tahoe fullscreen'),
			web: radius('mac macos-tahoe web'),
			phone: radius('mac macos-tahoe phone-layout'),
			windows: radius('windows'),
			linux: radius('linux'),
		}, {
			tahoe: ['12px', '11px'],
			olderMacOS: ['6px', '5px'],
			zoomedIn: ['4px', '3px'],
			zoomedOut: ['28px', '27px'],
			clamped: ['0px', '0px'],
			highContrast: ['12px', '11px'],
			fullscreen: ['8px', '7px'],
			web: ['8px', '7px'],
			phone: ['0px', '0px'],
			windows: ['8px', '7px'],
			linux: ['8px', '7px'],
		});
	});

	// --- Editor split / reveal ---------------------------------------------

	test('activating a minimized Sessions or Editor Part resizes its sibling to minimum width', () => {
		const sessionsMinimized = createHost({ sessionsWidth: 300, editorWidth: 700, partVisibility: { editor: true } });
		const editorMinimized = createHost({ sessionsWidth: 700, editorWidth: 300, partVisibility: { editor: true } });
		const desktopSessionsMinimized = createHost({ single: true, sessionsWidth: 300, editorWidth: 800, dockedWidth: 250, partVisibility: { editor: true, auxiliaryBar: true } });
		const desktopEditorMinimized = createHost({ single: true, sessionsWidth: 700, editorWidth: 550, dockedWidth: 250, partVisibility: { editor: true, auxiliaryBar: true } });
		// While Swap Chat and Side Panel Widths is available, that minimum width is the side pane's panel stop.
		const desktopEditorAtPanelStop = Object.assign(createHost({ single: true, sessionsWidth: 700, editorWidth: 550, dockedWidth: 250, partVisibility: { editor: true, auxiliaryBar: true } }), {
			configurationService: new TestConfigurationService({ [SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING]: 'adaptive' }),
		});
		const neitherMinimized = createHost({ sessionsWidth: 301, editorWidth: 301, partVisibility: { editor: true } });
		const editorHidden = createHost({ sessionsWidth: 300, editorWidth: 700, partVisibility: { editor: false } });

		restoreSessionsPartOnActivation.call(sessionsMinimized);
		restoreEditorPartOnActivation.call(editorMinimized);
		restoreSessionsPartOnActivation.call(desktopSessionsMinimized);
		restoreEditorPartOnActivation.call(desktopEditorMinimized);
		restoreEditorPartOnActivation.call(desktopEditorAtPanelStop);
		restoreSessionsPartOnActivation.call(neitherMinimized);
		restoreEditorPartOnActivation.call(neitherMinimized);
		restoreSessionsPartOnActivation.call(editorHidden);

		assert.deepStrictEqual([
			sessionsMinimized.resizes,
			editorMinimized.resizes,
			desktopSessionsMinimized.resizes,
			desktopEditorMinimized.resizes,
			desktopEditorAtPanelStop.resizes,
			neitherMinimized.resizes,
			editorHidden.resizes,
		], [
			[{ width: 300, height: 800 }],
			[{ width: 300, height: 800 }],
			[{ width: 550, height: 800 }],
			[{ width: 300, height: 800 }],
			[],
			[],
			[],
		]);
	});

	test('restores a minimized Editor when the main editor part receives focus', () => {
		const disposables = store.add(new DisposableStore());
		const editorPartFocused = store.add(new Emitter<void>());
		let restores = 0;
		const restoreCounts: number[] = [];
		const host = {
			editorGroupService: {
				mainPart: {
					onDidFocus: editorPartFocused.event,
				},
			},
			_register: <T extends IDisposable>(disposable: T) => disposables.add(disposable),
			_restoreEditorPartOnActivation: () => restores++,
		};

		registerEditorPartFocus.call(host);
		editorPartFocused.fire();
		restoreCounts.push(restores);
		disposables.dispose();
		editorPartFocused.fire();
		restoreCounts.push(restores);

		assert.deepStrictEqual(restoreCounts, [1, 1]);
	});

	test('tracks editor pane visibility across editor and auxiliary bar changes', () => {
		const host = createHost({ partVisibility: { editor: false, auxiliaryBar: true } });

		setAuxiliaryBarHidden.call(host, true);
		const hidden = isEditorPaneVisible.call(host);
		setEditorHidden.call(host, false);
		const editorVisible = isEditorPaneVisible.call(host);
		setEditorHidden.call(host, true);
		const closed = isEditorPaneVisible.call(host);

		assert.deepStrictEqual({
			hidden,
			editorVisible,
			closed,
			noEditorPaneClasses: host.classToggles.filter(toggle => toggle.name === 'noeditorpane'),
		}, {
			hidden: false,
			editorVisible: true,
			closed: false,
			noEditorPaneClasses: [
				{ name: 'noeditorpane', force: true },
				{ name: 'noeditorpane', force: false },
				{ name: 'noeditorpane', force: true },
			],
		});
	});

	test('updates the editor pane class when the grid shows or hides the side pane node', () => {
		const disposables = new DisposableStore();
		const editorPartVisibility = disposables.add(new Emitter<boolean>());
		const classToggles: string[] = [];
		let editorNodeVisible = false;
		const host = {
			workbenchGrid: { isViewVisible: () => editorNodeVisible },
			editorPartView: {},
			mainContainer: { classList: { toggle: (name: string, force: boolean) => classToggles.push(`${name}:${force}`) } },
			_register: <T extends IDisposable>(disposable: T) => disposables.add(disposable),
			_updateEditorPaneVisibilityClass: Reflect.get(Workbench.prototype, '_updateEditorPaneVisibilityClass'),
			isEditorPaneVisible: isDesktopEditorPaneVisible,
		};

		registerEditorPaneVisibilityClass.call(host, { onDidVisibilityChange: editorPartVisibility.event });
		editorNodeVisible = true;
		editorPartVisibility.fire(true);
		editorNodeVisible = false;
		editorPartVisibility.fire(false);
		disposables.dispose();

		assert.deepStrictEqual(classToggles, ['noeditorpane:false', 'noeditorpane:true']);
	});

	test('reads the desktop editor grid node visibility', () => {
		const host = createHost({ single: true, partVisibility: { editor: false, auxiliaryBar: true } }) as ITestWorkbench & {
			workbenchGrid: { isViewVisible(view: object): boolean };
		};
		host.workbenchGrid.isViewVisible = () => false;

		assert.strictEqual(isDesktopEditorPaneVisible.call(host), false);
	});

	test('desktop secondary sidebar toggle controls the whole side pane', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: true }, focusedPart: Parts.EDITOR_PART });

		toggleSecondarySideBarDesktop.call(host);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			secondarySideBarVisible: isSecondarySideBarVisibleDesktop.call(host),
			focusedParts: host.focusedParts,
			toggleEvents: host.sidePaneToggleEvents,
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
			secondarySideBarVisible: false,
			focusedParts: [Parts.SESSIONS_PART],
			toggleEvents: [
				'will',
				{ did: { before: { editor: true, auxiliaryBar: true }, after: { editor: false, auxiliaryBar: false } } },
			],
		});
	});

	test('side pane toggle restores the editor and auxiliary bar visibility from before hide', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: false } });

		toggleSidePane.call(host);
		toggleSidePane.call(host);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			revealCount: host.sidePaneReveals.length,
		}, {
			editorVisible: true,
			auxiliaryBarVisible: false,
			revealCount: 1,
		});
	});

	test('a closed side pane can open at either stop when the two are far enough apart', () => {
		const closed = (host: ITestWorkbench) => {
			toggleSidePane.call(host);
			return canOpenSidePaneAtEitherWidth.call(host);
		};
		const withEditor = (sessionsWidth: number) => createHost({ single: true, sideBarWidth: 280, sessionsWidth, editorWidth: 620, partVisibility: { sidebar: true, editor: true, auxiliaryBar: false } });
		const linked = (host: ITestWorkbench) => {
			Object.assign(host, { restored: true });
			setAutoHideSessionsList.call(host, 'always');
			return host;
		};

		// The panel stop of editor content is its 300px minimum, and of Details their 300px; at the editor stop, the chat
		// keeps 30% of the width that it shares with the side pane, at least 420px.
		assert.deepStrictEqual({
			roomForBoth: closed(withEditor(1000)),
			detailsOnly: closed(createHost({ single: true, sessionsWidth: 1000, partVisibility: { sidebar: true, editor: false, auxiliaryBar: true } })),
			tooNarrow: closed(withEditor(800)),
			// Opening the side pane hides the Sessions list, whose 280px make room for both.
			roomFromSessionsList: closed(linked(withEditor(800))),
		}, {
			roomForBoth: true,
			detailsOnly: true,
			tooNarrow: false,
			roomFromSessionsList: true,
		});
	});

	test('desktop side pane toggle closes the whole side pane and restores maximization when reopened', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: true } });
		const maximizedStates: boolean[] = [];
		host._editorMaximized = true;
		host.setEditorMaximized = maximized => {
			maximizedStates.push(maximized);
			host._editorMaximized = maximized;
		};

		const visibleAfterHide = toggleSidePane.call(host);
		const hiddenState = {
			visible: visibleAfterHide,
			editorVisible: host.partVisibility.editor,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			editorMaximized: host._editorMaximized,
		};
		const visibleAfterShow = toggleSidePane.call(host);

		assert.deepStrictEqual({
			hiddenState,
			visibleAfterShow,
			restoredEditorVisible: host.partVisibility.editor,
			restoredAuxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			editorMaximized: host._editorMaximized,
			maximizedStates,
		}, {
			hiddenState: {
				visible: false,
				editorVisible: false,
				auxiliaryBarVisible: false,
				editorMaximized: false,
			},
			visibleAfterShow: true,
			restoredEditorVisible: true,
			restoredAuxiliaryBarVisible: true,
			editorMaximized: true,
			maximizedStates: [false, true],
		});
	});

	test('desktop side pane toggle can reopen a side pane that closed while maximized at its width', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: true } });
		const maximizedStates: boolean[] = [];
		host._editorMaximized = true;
		host.setEditorMaximized = maximized => {
			maximizedStates.push(maximized);
			host._editorMaximized = maximized;
		};

		toggleSidePane.call(host);
		const visible = toggleSidePane.call(host, { restoreMaximized: false });

		assert.deepStrictEqual({ visible, editorMaximized: host._editorMaximized, maximizedStates }, {
			visible: true,
			editorMaximized: false,
			maximizedStates: [false],
		});
	});

	test('captureSidePaneComposition reads the current composition without changing visibility', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: false } });

		const composition = captureSidePaneComposition.call(host);

		assert.deepStrictEqual({
			composition,
			editorVisible: host.partVisibility.editor,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			resizes: host.resizes,
			visibilityChanges: host.visibilityChanges,
			events: host.events,
		}, {
			composition: { editor: true, auxiliaryBar: false },
			editorVisible: true,
			auxiliaryBarVisible: false,
			resizes: [],
			visibilityChanges: [],
			events: [],
		});
	});

	test('captureSidePaneComposition reads a fully closed side pane without reopening it', () => {
		const host = createHost({ single: true, partVisibility: { editor: false, auxiliaryBar: false } });

		const composition = captureSidePaneComposition.call(host);

		assert.deepStrictEqual({
			composition,
			visibilityChanges: host.visibilityChanges,
		}, {
			composition: { editor: false, auxiliaryBar: false },
			visibilityChanges: [],
		});
	});

	test('restoreSidePaneComposition reopens a different owner composition and reveals the side pane once', () => {
		const host = createHost({ single: true, dockedWidth: 300, editorWidth: 900, partVisibility: { editor: false, auxiliaryBar: false } });

		const ownerA = captureSidePaneComposition.call(host);
		restoreSidePaneComposition.call(host, { editor: false, auxiliaryBar: true });
		const ownerB = captureSidePaneComposition.call(host);
		restoreSidePaneComposition.call(host, ownerA);

		assert.deepStrictEqual({
			ownerA,
			ownerB,
			editorVisible: host.partVisibility.editor,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			hideOrder: host.events.map(event => ({ partId: event.partId, visible: event.visible })),
			revealCount: host.sidePaneReveals.length,
		}, {
			ownerA: { editor: false, auxiliaryBar: false },
			ownerB: { editor: false, auxiliaryBar: true },
			editorVisible: false,
			auxiliaryBarVisible: false,
			hideOrder: [
				{ partId: Parts.AUXILIARYBAR_PART, visible: true },
				{ partId: Parts.AUXILIARYBAR_PART, visible: false },
			],
			revealCount: 1,
		});
	});

	test('restoreSidePaneComposition applies every Editor/Details composition in order and restores shared widths', () => {
		const host = createHost({ single: true, dockedWidth: 300, editorWidth: 900, partVisibility: { editor: false, auxiliaryBar: false } });
		host._savedPartSizes = { editor: 900 };
		const sharedEditorWidthBefore = host.workbenchGrid.getViewSize(host.editorPartView).width;

		const compositions: ISidePaneState[] = [
			{ editor: true, auxiliaryBar: true },
			{ editor: false, auxiliaryBar: true },
			{ editor: true, auxiliaryBar: false },
			{ editor: false, auxiliaryBar: false },
		];
		const observed: ISidePaneState[] = [];
		for (const composition of compositions) {
			restoreSidePaneComposition.call(host, composition);
			observed.push(captureSidePaneComposition.call(host));
		}

		const sharedEditorWidthAfter = host.workbenchGrid.getViewSize(host.editorPartView).width;

		assert.deepStrictEqual({
			observed,
			sharedEditorWidthBefore,
			sharedEditorWidthAfter,
		}, {
			observed: compositions,
			sharedEditorWidthBefore: 900,
			sharedEditorWidthAfter: 900,
		});
	});

	test('restoreSidePaneComposition hides Editor before Details and shows Editor before Details', () => {
		const host = createHost({ single: true, dockedWidth: 300, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } });

		restoreSidePaneComposition.call(host, { editor: false, auxiliaryBar: false });
		const hideOrder = host.events.map(event => event.partId);
		host.events.length = 0;

		restoreSidePaneComposition.call(host, { editor: true, auxiliaryBar: true });
		const showOrder = host.events.map(event => event.partId);

		assert.deepStrictEqual({ hideOrder, showOrder }, {
			hideOrder: [Parts.EDITOR_PART, Parts.AUXILIARYBAR_PART],
			showOrder: [Parts.EDITOR_PART, Parts.AUXILIARYBAR_PART],
		});
	});

	test('restoreSidePaneComposition is a no-op when the requested composition already matches', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: false } });

		restoreSidePaneComposition.call(host, { editor: true, auxiliaryBar: false });

		assert.deepStrictEqual({
			events: host.events,
			visibilityChanges: host.visibilityChanges,
			revealCount: host.sidePaneReveals.length,
		}, {
			events: [],
			visibilityChanges: [],
			revealCount: 0,
		});
	});

	test('updates the desktop editor pane class after the grid node visibility changes', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: false } });

		setEditorHidden.call(host, true);

		assert.deepStrictEqual(
			host.classToggles.filter(toggle => toggle.name === 'noeditorpane'),
			[{ name: 'noeditorpane', force: true }]
		);
	});

	test('applies an even editor split the first time the editor is revealed', () => {
		const host = createHost({ sessionsWidth: 1000, windowWidth: 1000 });

		setEditorHidden.call(host, false);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			appliedSplit: host._hasAppliedInitialEditorSplit,
			visibilityChanges: host.visibilityChanges,
			resizes: host.resizes,
		}, {
			editorVisible: true,
			appliedSplit: true,
			visibilityChanges: [true],
			resizes: [{ width: 500, height: 800 }],
		});
	});

	test('desktop sidebar visibility leaves the editor width unchanged', () => {
		const host = createHost({ single: true, sideBarWidth: 280, editorWidth: 620, partVisibility: { sidebar: true, editor: true, auxiliaryBar: true } });

		setSideBarHidden.call(host, true);
		const widthsAfterHide = {
			sessions: host.workbenchGrid.getViewSize(host.sessionsPartView).width,
			editor: host.workbenchGrid.getViewSize(host.editorPartView).width,
		};
		setSideBarHidden.call(host, false);

		assert.deepStrictEqual({
			sidebarVisible: host.partVisibility.sidebar,
			visibilityChanges: host.visibilityChanges,
			widthsAfterHide,
			sessionsWidth: host.workbenchGrid.getViewSize(host.sessionsPartView).width,
			editorWidth: host.workbenchGrid.getViewSize(host.editorPartView).width,
			resizes: host.resizes,
			layoutCount: host.counts.layout,
		}, {
			sidebarVisible: true,
			visibilityChanges: [false, true],
			widthsAfterHide: { sessions: 1280, editor: 620 },
			sessionsWidth: 1000,
			editorWidth: 620,
			resizes: [],
			layoutCount: 0,
		});
	});

	test('standard layout sidebar hide does not grow the editor', () => {
		const host = createHost({ sideBarWidth: 280, editorWidth: 620, partVisibility: { sidebar: true, editor: true, auxiliaryBar: true } });

		setSideBarHidden.call(host, true);

		assert.deepStrictEqual({
			sidebarVisible: host.partVisibility.sidebar,
			visibilityChanges: host.visibilityChanges,
			resizes: host.resizes,
		}, {
			sidebarVisible: false,
			visibilityChanges: [false],
			resizes: [],
		});
	});

	test('sidebar visibility does not change the grid width passed to layout', () => {
		const layoutCalls: IViewSize[] = [];
		const host: IContainerResizeTestHarness = {
			partVisibility: { sidebar: true, editor: false, auxiliaryBar: false },
			mobileTopBarElement: undefined,
			layoutPolicy: { viewportClass: { get: () => 'desktop' } },
			_mainContainerDimension: { width: 1200, height: 800 },
			sessionsPartView: { minimumWidth: 300 },
			editorPartView: { minimumWidth: 300 },
			workbenchGrid: {
				getViewSize: () => ({ width: 0, height: 0 }),
				resizeView: () => { },
				isViewVisible: () => true,
				layout: (width, height) => { layoutCalls.push({ width, height }); },
			},
			_runWithEditorResizeSyncSuspended: fn => fn(),
		};
		Object.setPrototypeOf(host, Workbench.prototype);

		layoutGrid.call(host);
		host.partVisibility.sidebar = false;
		layoutGrid.call(host);

		assert.deepStrictEqual(layoutCalls, [
			{ width: 1196, height: 796 },
			{ width: 1196, height: 796 },
		]);
	});

	test('lays out the activity bar with equal gaps beside frames and the window edge regardless of panel spacing', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.modern-ui-tabs.modern-ui-connected-editor-tabs.dock-detail-panel.panel-alignment-justify.session-activity-bar-column-visible'));
		root.style.cssText = 'position: relative; width: 800px; height: 200px; --vscode-strokeThickness: 1px;';
		store.add(toDisposable(() => root.remove()));
		const frame = append(root, $('div'));
		frame.style.cssText = 'position: absolute; top: 0; height: 100px;';
		const panelRow = append(root, $('div'));
		panelRow.style.cssText = 'position: absolute; top: 100px; height: 100px;';
		const panel = append(panelRow, $('.part.panel'));
		panel.style.transition = 'none';
		const column = store.add(new SessionActivityBarColumn(constObservable(true)));
		append(root, column.element);
		const strip = append(column.element, $('.session-activity-bar.docked'));
		strip.style.width = '30px';
		let spacing = 4;
		const host = {
			mainContainer: root,
			sessionActivityBarColumn: column,
			layoutDensity: ModernUIDensity.Default,
			layoutPolicy: { viewportClass: { get: () => 'desktop' } },
			_mainContainerDimension: { width: 800, height: 200 },
			isEditorPaneVisible: () => !root.classList.contains('noeditorpane'),
			getPanelSpacing: () => host.layoutDensity === ModernUIDensity.Compact ? 0 : spacing,
			workbenchGrid: {
				layout: (width: number, height: number) => {
					const inset = host.isEditorPaneVisible() ? getSidePaneFrameInset(root, host.getPanelSpacing()) : getSessionsPartFrameInset(root, host.getPanelSpacing());
					column.element.style.cssText = `position: absolute; left: ${width - column.minimumWidth}px; width: ${column.minimumWidth}px; height: ${height}px;`;
					frame.style.width = `${width - column.minimumWidth - inset}px`;
					panelRow.style.width = `${width - column.minimumWidth}px`;
				},
			},
		};
		Object.setPrototypeOf(host, Workbench.prototype);
		const layout = Reflect.get(Workbench.prototype, '_layoutGrid') as (this: typeof host) => void;
		const gaps = (classes: string, compact = false) => {
			root.classList.remove('noeditorpane', AGENTS_SIDE_PANE_MULTIPLE_TABS_CLASS, 'modern-ui-compact');
			root.classList.add(...classes.split(' '));
			host.layoutDensity = compact ? ModernUIDensity.Compact : ModernUIDensity.Default;
			root.style.setProperty('--vscode-agentsWindow-panels-spacing', `${spacing}px`);
			layout.call(host);
			const bounds = strip.getBoundingClientRect();
			return { gaps: [bounds.left - frame.getBoundingClientRect().right, bounds.left - panel.getBoundingClientRect().right, root.getBoundingClientRect().right - bounds.right], right: bounds.right };
		};

		const snapshots = [0, 1, 4, 7, 16].map(value => {
			spacing = value;
			return {
				open: gaps(AGENTS_SIDE_PANE_MULTIPLE_TABS_CLASS),
				closed: gaps('noeditorpane'),
				reopened: gaps(AGENTS_SIDE_PANE_MULTIPLE_TABS_CLASS),
			};
		});
		const defaultGap = { gaps: [4, 4, 4], right: root.getBoundingClientRect().right - 4 };
		assert.deepStrictEqual({
			snapshots,
			compact: gaps('modern-ui-compact', true),
		}, {
			snapshots: [0, 1, 4, 7, 16].map(() => ({ open: defaultGap, closed: defaultGap, reopened: defaultGap })),
			compact: { gaps: [0, 0, 0], right: root.getBoundingClientRect().right },
		});
	});

	test('applies layout density at startup and relayouts changes without changing phone gutters', async () => {
		const configuration = new TestConfigurationService({
			[LayoutSettings.MODERN_UI]: false,
			[LayoutSettings.MODERN_UI_DENSITY]: ModernUIDensity.Compact,
		});
		store.add(configuration.onDidChangeConfigurationEmitter);
		let viewport = 'desktop';
		const layouts: { width: number; height: number; compact: boolean }[] = [];
		const host = {
			layoutDensity: ModernUIDensity.Default,
			layoutPolicy: { viewportClass: { get: () => viewport } },
			_mainContainerDimension: { width: 1200, height: 800 },
			mobileTopBarElement: undefined,
			workbenchGrid: undefined as { layout(width: number, height: number): void } | undefined,
			layout: () => layoutGridForDensity.call(host),
		};
		Object.setPrototypeOf(host, Workbench.prototype);
		const layoutGridForDensity = Reflect.get(Workbench.prototype, '_layoutGrid') as (this: typeof host) => void;
		const updateDensity = Reflect.get(Workbench.prototype, 'updateLayoutDensity') as (this: typeof host, configuration: IConfigurationService) => void;
		const isCompact = Workbench.prototype.isModernUICompact as (this: typeof host) => boolean;

		updateDensity.call(host, configuration);
		const startup = { compact: isCompact.call(host), layouts: layouts.length };
		host.workbenchGrid = { layout: (width, height) => layouts.push({ width, height, compact: isCompact.call(host) }) };
		host.layout();
		await configuration.setUserConfiguration(LayoutSettings.MODERN_UI_DENSITY, ModernUIDensity.Default);
		updateDensity.call(host, configuration);
		await configuration.setUserConfiguration(LayoutSettings.MODERN_UI_DENSITY, ModernUIDensity.Compact);
		updateDensity.call(host, configuration);
		await configuration.setUserConfiguration(LayoutSettings.MODERN_UI, true);
		updateDensity.call(host, configuration);
		viewport = 'phone';
		host.layout();
		await configuration.setUserConfiguration(LayoutSettings.MODERN_UI_DENSITY, ModernUIDensity.Default);
		updateDensity.call(host, configuration);
		viewport = 'desktop';
		host.layout();

		assert.deepStrictEqual({ startup, layouts }, {
			startup: { compact: true, layouts: 0 },
			layouts: [
				{ width: 1200, height: 800, compact: true },
				{ width: 1196, height: 796, compact: false },
				{ width: 1200, height: 800, compact: true },
				{ width: 1200, height: 800, compact: false },
				{ width: 1200, height: 800, compact: false },
				{ width: 1196, height: 796, compact: false },
			],
		});
	});

	test('desktop sidebar visibility leaves a detail-only pane width unchanged', () => {
		const host = createHost({ single: true, sideBarWidth: 280, editorWidth: 620, dockedWidth: 300, partVisibility: { sidebar: true, editor: false, auxiliaryBar: true } });

		setSideBarHidden.call(host, true);
		setSideBarHidden.call(host, false);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			detailWidth: host._dockedAuxiliaryBarWidth,
			resizes: host.resizes,
			layoutCount: host.counts.layout,
		}, {
			editorVisible: false,
			detailWidth: 300,
			resizes: [],
			layoutCount: 0,
		});
	});

	function createAutoHideSessionsListHost(partVisibility: Partial<ITestWorkbench['partVisibility']>, focusedPart?: Parts): ITestWorkbench {
		const host = createHost({ single: true, sideBarWidth: 280, sessionsWidth: 1000, editorWidth: 620, focusedPart, partVisibility: { sidebar: true, ...partVisibility } });
		Object.assign(host, { restored: true });
		setAutoHideSessionsList.call(host, 'always');
		return host;
	}

	/** Makes the grid give the width that the side pane takes or gives up to the chat beside it. */
	function keepSharedWidth(host: ITestWorkbench): ITestWorkbench {
		const resizeView = host.workbenchGrid.resizeView;
		host.workbenchGrid.resizeView = (view, size) => {
			if (view === host.editorPartView) {
				const sharedWidth = host.workbenchGrid.getViewSize(host.sessionsPartView).width + host.workbenchGrid.getViewSize(host.editorPartView).width;
				resizeView(host.sessionsPartView, { width: sharedWidth - size.width, height: size.height });
			}
			resizeView(view, size);
		};
		return host;
	}

	/** Resizes the side pane as the user does by dragging the sash of its boundary with the chat. */
	function dragSidePane(host: ITestWorkbench, width: number): void {
		Object.assign(host, { _resizingByUser: true });
		try {
			host.workbenchGrid.resizeView(host.editorPartView, { width, height: 800 });
			onEditorNodeResized.call(host, width);
		} finally {
			Object.assign(host, { _resizingByUser: false });
		}
	}

	test('auto-hides the Sessions list while a side pane the user opened shows, keeping the chat readable', () => {
		const host = createAutoHideSessionsListHost({ editor: true, auxiliaryBar: false }, Parts.SIDEBAR_PART);
		toggleSidePane.call(host);

		toggleSidePane.call(host);
		const opened = {
			sessionsListVisible: host.partVisibility.sidebar,
			// The chat keeps 30% of the 1900px that the Sessions part and the side pane share without the Sessions list.
			editorWidth: host.workbenchGrid.getViewSize(host.editorPartView).width,
		};
		// A programmatic composition change passes through a closed side pane.
		restoreSidePaneComposition.call(host, { editor: false, auxiliaryBar: true });
		const sessionsListVisibleWithDetailsOnly = host.partVisibility.sidebar;
		toggleSidePane.call(host);

		assert.deepStrictEqual({
			opened,
			sessionsListVisibleWithDetailsOnly,
			sessionsListVisibleAfterClose: host.partVisibility.sidebar,
			focusedParts: host.focusedParts,
		}, {
			opened: { sessionsListVisible: false, editorWidth: 1330 },
			sessionsListVisibleWithDetailsOnly: false,
			sessionsListVisibleAfterClose: true,
			focusedParts: [Parts.EDITOR_PART],
		});
	});

	test('shows the Sessions list again at its own width when the opening side pane squeezes it first, as in a single row', () => {
		const scenario = (showAgain: (host: ITestWorkbench) => void) => {
			const host = createAutoHideSessionsListHost({ editor: true, auxiliaryBar: false });
			toggleSidePane.call(host);
			const sideBarPartView: object = Reflect.get(host, 'sideBarPartView');
			const grid = host.workbenchGrid as ITestWorkbench['workbenchGrid'] & { setViewVisible(view: object, visible: boolean): void };
			const setViewVisible = grid.setViewVisible;
			// With the center panel alignment, the Sessions list, the chat and the side pane share one row, so revealing
			// the side pane shrinks the chat to its minimum and then the Sessions list, whose squeezed width the grid keeps.
			grid.setViewVisible = (view, visible) => {
				setViewVisible(view, visible);
				if (view === host.editorPartView && visible) {
					grid.resizeView(sideBarPartView, { width: 170, height: 800 });
				}
			};
			toggleSidePane.call(host);
			grid.setViewVisible = setViewVisible;

			let saved: { sidebar?: number } | undefined;
			Object.assign(host, { _detailsPosition: 'right', storageService: { store: (_key: string, value: string) => { saved = JSON.parse(value); } } });
			Object.assign(host.workbenchGrid, { getViewCachedVisibleSize: (view: object) => host.workbenchGrid.getViewSize(view).width });
			savePartSizes.call(host as unknown as ISavePartSizesTestHarness);
			showAgain(host);
			return { savedWhileHidden: saved?.sidebar, shown: host.partVisibility.sidebar, width: grid.getViewSize(sideBarPartView).width };
		};

		assert.deepStrictEqual({
			closingTheSidePane: scenario(host => toggleSidePane.call(host)),
			togglingTheSessionsList: scenario(host => toggleSessionsList.call(host)),
		}, {
			closingTheSidePane: { savedWhileHidden: 280, shown: true, width: 280 },
			togglingTheSessionsList: { savedWhileHidden: 280, shown: true, width: 280 },
		});
	});

	test('leaves the Sessions list to session-switch restores and to the user', () => {
		const host = createAutoHideSessionsListHost({ editor: false, auxiliaryBar: false });

		const sessionSwitch = suppressEditorPartAutoVisibility.call(host);
		setEditorHidden.call(host, false);
		sessionSwitch.dispose();
		const sessionsListVisibleAfterSessionSwitch = host.partVisibility.sidebar;
		setEditorHidden.call(host, true);

		setEditorHidden.call(host, false, true);
		const sessionsListVisibleAfterOpen = host.partVisibility.sidebar;
		setSideBarHidden.call(host, false);
		setSideBarHidden.call(host, true);
		setEditorHidden.call(host, true);

		assert.deepStrictEqual({
			sessionsListVisibleAfterSessionSwitch,
			sessionsListVisibleAfterOpen,
			sessionsListVisibleAfterClose: host.partVisibility.sidebar,
		}, {
			sessionsListVisibleAfterSessionSwitch: true,
			sessionsListVisibleAfterOpen: false,
			sessionsListVisibleAfterClose: false,
		});
	});

	test('shows the Sessions list again when a session switch closes the side pane that hid it', () => {
		const host = createAutoHideSessionsListHost({ editor: true, auxiliaryBar: false });
		toggleSidePane.call(host);
		toggleSidePane.call(host);
		const sessionsListVisibleWhileOpen = host.partVisibility.sidebar;

		const sessionSwitch = suppressEditorPartAutoVisibility.call(host);
		setEditorHidden.call(host, true);
		sessionSwitch.dispose();

		assert.deepStrictEqual({ sessionsListVisibleWhileOpen, sessionsListVisibleAfterSwitch: host.partVisibility.sidebar }, {
			sessionsListVisibleWhileOpen: false,
			sessionsListVisibleAfterSwitch: true,
		});
	});

	test('sizes the side pane for editor content that toggle listeners reveal after a Details-only reopen', () => {
		const host = createAutoHideSessionsListHost({ editor: false, auxiliaryBar: true });
		toggleSidePane.call(host);
		// The focused chat's own last-open composition shows editor content too.
		Object.assign(host, {
			_onDidToggleSidePane: {
				fire: (event: ISidePaneToggleEvent) => {
					if (event.after.auxiliaryBar && !event.after.editor) {
						restoreSidePaneComposition.call(host, { editor: true, auxiliaryBar: true });
					}
				}
			}
		});
		toggleSidePane.call(host);

		assert.deepStrictEqual({
			sessionsListVisible: host.partVisibility.sidebar,
			editor: host.partVisibility.editor,
			// The chat keeps 30% of the 1913px that it shares with the side pane, instead of the editor reappearing at 633px.
			editorWidth: host.workbenchGrid.getViewSize(host.editorPartView).width,
		}, {
			sessionsListVisible: false,
			editor: true,
			editorWidth: 1339,
		});
	});

	test('moves the side pane between its panel and editor stops, remembering the panel stop and returning to the automatic editor stop without the Sessions list', () => {
		const swap = (host: ITestWorkbench, widths: readonly SidePaneWidth[]) => {
			const states = [];
			for (const width of [undefined, ...widths]) {
				if (width) {
					setSidePaneWidth.call(host, width);
				}
				states.push({ width: getSidePaneWidth.call(host), editorWidth: host.workbenchGrid.getViewSize(host.editorPartView).width, chatShare: host._savedPartSizes.sidePaneChatShare, panelStop: host._savedPartSizes.sidePanePanelStop });
			}
			return states;
		};

		// Beside the Sessions list, the chat and the side pane share 1620px.
		const besideSessionsList = swap(keepSharedWidth(createHost({ single: true, sessionsWidth: 1000, editorWidth: 620, partVisibility: { sidebar: true, editor: true, auxiliaryBar: false } })), ['wide', 'narrow']);
		// Without the Sessions list, they share 1900px, and the side pane opened at the editor stop.
		const withoutSessionsList = keepSharedWidth(createAutoHideSessionsListHost({ editor: true, auxiliaryBar: false }));
		toggleSidePane.call(withoutSessionsList);
		toggleSidePane.call(withoutSessionsList);
		const withoutSessionsListStates = swap(withoutSessionsList, ['narrow', 'wide']);
		const tooNarrow = getSidePaneWidth.call(createHost({ single: true, sessionsWidth: 500, editorWidth: 300, partVisibility: { sidebar: true, editor: true, auxiliaryBar: false } }));
		// Details fill a side pane without editor content, also at the editor stop, where re-applying their width keeps it.
		const detailsOnly = keepSharedWidth(Object.assign(createHost({ single: true, sessionsWidth: 1000, editorWidth: 300, partVisibility: { sidebar: true, editor: false, auxiliaryBar: true } }), { _detailsPosition: 'right' }));
		const detailsOnlyStates = swap(detailsOnly, ['wide']);
		setDockedAuxiliaryBarWidth.call(detailsOnly, 300);
		detailsOnlyStates.push({ width: getSidePaneWidth.call(detailsOnly), editorWidth: detailsOnly.workbenchGrid.getViewSize(detailsOnly.editorPartView).width, chatShare: detailsOnly._savedPartSizes.sidePaneChatShare, panelStop: detailsOnly._savedPartSizes.sidePanePanelStop });
		// The active editor can need more than the editor part's minimum, such as the Settings editor.
		const widerEditor = keepSharedWidth(createHost({ single: true, sessionsWidth: 1000, editorWidth: 620, partVisibility: { sidebar: true, editor: true, auxiliaryBar: false } }));
		Object.assign(widerEditor.editorPartView, { minimumWidth: 500 });
		const widerEditorStates = swap(widerEditor, ['narrow']);
		const tooNarrowForAWiderEditor = createHost({ single: true, sessionsWidth: 500, editorWidth: 500, partVisibility: { sidebar: true, editor: true, auxiliaryBar: false } });
		Object.assign(tooNarrowForAWiderEditor.editorPartView, { minimumWidth: 500 });

		const unremembered = { chatShare: undefined, panelStop: undefined };
		assert.deepStrictEqual({ besideSessionsList, withoutSessionsList: withoutSessionsListStates, tooNarrow, detailsOnly: detailsOnlyStates, widerEditor: widerEditorStates, tooNarrowForAWiderEditor: getSidePaneWidth.call(tooNarrowForAWiderEditor) }, {
			besideSessionsList: [
				{ width: 'narrow', editorWidth: 620, ...unremembered },
				// The chat keeps 30% of the shared width, at least 420px.
				{ width: 'wide', editorWidth: 1134, ...unremembered },
				// Editor content is as narrow as its minimum width.
				{ width: 'narrow', editorWidth: 300, ...unremembered },
			],
			withoutSessionsList: [
				{ width: 'wide', editorWidth: 1330, ...unremembered },
				{ width: 'narrow', editorWidth: 300, chatShare: undefined, panelStop: true },
				{ width: 'wide', editorWidth: 1330, ...unremembered },
			],
			// The editor stop would leave the side pane within 100px of its panel stop.
			tooNarrow: undefined,
			detailsOnly: [
				{ width: 'narrow', editorWidth: 300, ...unremembered },
				{ width: 'wide', editorWidth: 880, ...unremembered },
				{ width: 'wide', editorWidth: 880, ...unremembered },
			],
			widerEditor: [
				{ width: 'narrow', editorWidth: 620, ...unremembered },
				{ width: 'narrow', editorWidth: 500, ...unremembered },
			],
			// The editor stop at 580px would leave the side pane within 100px of the editor's 500px.
			tooNarrowForAWiderEditor: undefined,
		});
	});

	test('moves the side pane to its panel stop also where only a dragged width leaves its editor stop apart from it', () => {
		// The chat and the side pane share 1000px without the Sessions list, beside 300px Details.
		const host = keepSharedWidth(Object.assign(createHost({ single: true, sessionsWidth: 300, editorWidth: 700, dockedWidth: 300, partVisibility: { sidebar: false, editor: true, auxiliaryBar: true } }), { _detailsPosition: 'right', restored: true }));
		setAutoHideSessionsList.call(host, 'always');
		host._savedPartSizes = { ...host._savedPartSizes, sidePaneChatShare: 0.3 };
		const before = getSidePaneWidth.call(host);
		setSidePaneWidth.call(host, 'narrow');

		assert.deepStrictEqual({ before, editorWidth: host.workbenchGrid.getViewSize(host.editorPartView).width, after: getSidePaneWidth.call(host) }, {
			// The dragged share leaves the chat 300px, 100px apart from the 600px panel stop; 420px would not.
			before: 'wide',
			editorWidth: 600,
			// The panel stop replaces the dragged width, so the window leaves no stops apart.
			after: undefined,
		});
	});

	test('choosing a stop returns later openings to it, the panel stop as chosen and the editor stop at its automatic width instead of a width that the user dragged', () => {
		const host = keepSharedWidth(createAutoHideSessionsListHost({ editor: true, auxiliaryBar: false }));
		toggleSidePane.call(host);
		toggleSidePane.call(host);
		const reopened = () => {
			toggleSidePane.call(host);
			toggleSidePane.call(host);
			return { editorWidth: host.workbenchGrid.getViewSize(host.editorPartView).width, chatShare: host._savedPartSizes.sidePaneChatShare, panelStop: host._savedPartSizes.sidePanePanelStop };
		};

		// The chat and the side pane share 1900px without the Sessions list. The user drags the chat to 40%.
		dragSidePane(host, 1140);
		const dragged = reopened();
		setSidePaneWidth.call(host, 'narrow');
		const panelStop = reopened();
		dragSidePane(host, 950);
		const draggedAfterThePanelStop = reopened();
		setSidePaneWidth.call(host, 'wide');
		const editorStop = reopened();

		assert.deepStrictEqual({ dragged, panelStop, draggedAfterThePanelStop, editorStop }, {
			dragged: { editorWidth: 1140, chatShare: 0.4, panelStop: undefined },
			panelStop: { editorWidth: 300, chatShare: undefined, panelStop: true },
			draggedAfterThePanelStop: { editorWidth: 950, chatShare: 0.5, panelStop: undefined },
			// The chat keeps 30% of the 1900px; the dragged width no longer moves the editor stop.
			editorStop: { editorWidth: 1330, chatShare: undefined, panelStop: undefined },
		});
	});

	test('remembers only the user\'s own resizes of the side pane, not a layout such as restoring a minimized chat on activation', () => {
		const { host, grid, editor } = createDesktopGridHost({ windowWidth: 1400, detailsPosition: 'right' });
		Object.assign(host, { restored: true });
		setAutoHideSessionsList.call(host, 'always');
		host.setEditorHidden(false);
		// The user drags the chat to its 300px minimum.
		Object.assign(host, { _resizingByUser: true });
		grid.resizeView(editor, { width: 1100 });
		Object.assign(host, { _resizingByUser: false });
		const dragged = host._savedPartSizes.sidePaneChatShare;
		// Activating the minimized chat squeezes the side pane to its minimum instead.
		restoreSessionsPartOnActivation.call(host);

		assert.deepStrictEqual({ dragged, afterActivation: host._savedPartSizes.sidePaneChatShare, editorWidth: grid.getViewSize(editor).width }, {
			dragged: 300 / 1400,
			afterActivation: 300 / 1400,
			editorWidth: 300,
		});
	});

	test('reuses the chat share that the user sets while the Sessions list is auto-hidden', () => {
		const host = createAutoHideSessionsListHost({ editor: true, auxiliaryBar: false });
		toggleSidePane.call(host);
		toggleSidePane.call(host);

		// The user drags the chat to 40% of the 1900px that it shares with the side pane.
		host.workbenchGrid.resizeView(host.sessionsPartView, { width: 760, height: 800 });
		dragSidePane(host, 1140);
		toggleSidePane.call(host);
		// The window is wider when the side pane opens again: they share 2400px without the Sessions list.
		host.workbenchGrid.resizeView(host.sessionsPartView, { width: 980, height: 800 });
		toggleSidePane.call(host);

		assert.deepStrictEqual({
			chatShare: host._savedPartSizes.sidePaneChatShare,
			editorWidth: host.workbenchGrid.getViewSize(host.editorPartView).width,
		}, {
			chatShare: 0.4,
			editorWidth: 1440,
		});
	});

	test('the editor stop uses a dragged share only while it leaves the chat less than half and the stops apart', () => {
		const host = keepSharedWidth(createAutoHideSessionsListHost({ editor: true, auxiliaryBar: false }));
		toggleSidePane.call(host);
		toggleSidePane.call(host);
		// Choosing a stop is not remembered here, as with the edge tabs at `never`, so it keeps the dragged share.
		setAutoHideSessionsList.call(host, 'never');
		// The chat and the side pane share 1900px without the Sessions list.
		const stopWith = (share: number, width: SidePaneWidth) => {
			host._savedPartSizes = { ...host._savedPartSizes, sidePaneChatShare: share };
			setSidePaneWidth.call(host, width);
			return host.workbenchGrid.getViewSize(host.editorPartView).width;
		};
		const editorStopWith = (share: number) => stopWith(share, 'wide');
		const quarter = editorStopWith(0.25);
		const pastHalf = editorStopWith(1600 / 1900);
		// Beside an editor that needs 900px, the share would leave the editor stop within 100px of the panel stop.
		Object.assign(host.editorPartView, { minimumWidth: 900 });
		const besideAWiderEditor = [stopWith(0.49, 'narrow'), stopWith(0.49, 'wide')];

		assert.deepStrictEqual({ quarter, pastHalf, besideAWiderEditor }, {
			quarter: 1425,
			pastHalf: 1330,
			besideAWiderEditor: [900, 1330],
		});
	});

	test('toggling the Sessions list closes the side pane and reopens only a side pane that the list took the place of', () => {
		const host = createAutoHideSessionsListHost({ editor: true, auxiliaryBar: false });
		const savedMarkers: boolean[] = [];
		Object.assign(host, { _savePartVisibility: () => savedMarkers.push(Reflect.get(host, '_sidebarHiddenForSidePane')) });
		toggleSidePane.call(host);
		toggleSidePane.call(host);
		const state = () => ({ sessionsList: host.partVisibility.sidebar, editor: host.partVisibility.editor });

		const toggles = [toggleSessionsList.call(host)];
		const shown = state();
		toggles.push(toggleSessionsList.call(host));
		const hidden = { ...state(), persistedHiddenForSidePane: savedMarkers.at(-1) };
		// Closing the side pane shows the Sessions list in its place.
		toggleSidePane.call(host);
		const sidePaneClosed = state();
		toggles.push(toggleSessionsList.call(host));
		// A Sessions list that shows beside a closed side pane on its own hides on its own.
		const unlinked = createAutoHideSessionsListHost({ editor: false, auxiliaryBar: false });
		toggleSessionsList.call(unlinked);

		assert.deepStrictEqual({
			toggles,
			shown,
			hidden,
			sidePaneClosed,
			hiddenAfterSidePaneClosed: state(),
			hiddenOnItsOwn: { sessionsList: unlinked.partVisibility.sidebar, editor: unlinked.partVisibility.editor },
		}, {
			toggles: [true, false, false],
			shown: { sessionsList: true, editor: false },
			hidden: { sessionsList: false, editor: true, persistedHiddenForSidePane: true },
			sidePaneClosed: { sessionsList: true, editor: false },
			hiddenAfterSidePaneClosed: { sessionsList: false, editor: true },
			hiddenOnItsOwn: { sessionsList: false, editor: false },
		});
	});

	/** A desktop host of the adaptive link, with a 280px Sessions list whose width the chat takes or gives up as it shows or hides. */
	function createAdaptiveHost(sessionsWidth: number, editorWidth: number, partVisibility: Partial<ITestWorkbench['partVisibility']>): ITestWorkbench {
		const host = keepSharedWidth(createHost({ single: true, sideBarWidth: 280, sessionsWidth, editorWidth, partVisibility: { sidebar: true, ...partVisibility } }));
		Object.assign(host, { restored: true });
		setAutoHideSessionsList.call(host, 'adaptive');
		return host;
	}

	// The test grid does not give the chat the width of a side pane that closes.
	const describeLayout = (host: ITestWorkbench) => host.partVisibility.editor || host.partVisibility.auxiliaryBar
		? { sessionsList: host.partVisibility.sidebar, chat: host.workbenchGrid.getViewSize(host.sessionsPartView).width, sidePane: host.workbenchGrid.getViewSize(host.editorPartView).width }
		: { sessionsList: host.partVisibility.sidebar, sidePane: 'closed' };

	test('the adaptive link opens the side pane beside the Sessions list where the chat and the editor keep their widths', () => {
		const opened = (sessionsWidth: number, editorWidth: number, partVisibility: Partial<ITestWorkbench['partVisibility']>, mode: SessionsListAutoHide = 'adaptive', remembered?: { sidePaneChatShare?: number; sidePanePanelStop?: boolean }) => {
			const host = createAdaptiveHost(sessionsWidth, editorWidth, partVisibility);
			setAutoHideSessionsList.call(host, mode);
			toggleSidePane.call(host);
			if (remembered) {
				host._savedPartSizes = { ...host._savedPartSizes, ...remembered };
			}
			toggleSidePane.call(host);
			return describeLayout(host);
		};
		const editor = { editor: true, auxiliaryBar: false };
		const detailsOnly = { editor: false, auxiliaryBar: true };

		// The chat and the side pane share 1600px or 1200px beside the Sessions list.
		assert.deepStrictEqual({
			editorBesideSessionsList: opened(1300, 300, editor),
			editorInPlaceOfSessionsList: opened(900, 300, editor),
			detailsBesideSessionsList: opened(700, 300, detailsOnly),
			detailsInPlaceOfSessionsList: opened(400, 300, detailsOnly),
			rememberedAtThePanelStop: opened(900, 300, editor, 'adaptive', { sidePaneChatShare: 0.75 }),
			chosePanelStop: opened(900, 300, editor, 'adaptive', { sidePanePanelStop: true }),
			always: opened(1300, 300, editor, 'always'),
		}, {
			// At the editor stop beside the Sessions list, the chat keeps 30% and the editor gets 1120px of the 900px it needs.
			editorBesideSessionsList: { sessionsList: true, chat: 480, sidePane: 1120 },
			// There it would get 780px, so the Sessions list hides and the side pane takes 70% of the 1480px.
			editorInPlaceOfSessionsList: { sessionsList: false, chat: 444, sidePane: 1036 },
			detailsBesideSessionsList: { sessionsList: true, chat: 700, sidePane: 300 },
			// The chat would keep only 400px of the 420px it needs.
			detailsInPlaceOfSessionsList: { sessionsList: false, chat: 680, sidePane: 300 },
			// The remembered share leaves the chat 75% of the 1200px, more than the 420px it needs.
			rememberedAtThePanelStop: { sessionsList: true, chat: 900, sidePane: 300 },
			// The panel stop that the user chose leaves the chat 900px.
			chosePanelStop: { sessionsList: true, chat: 900, sidePane: 300 },
			always: { sessionsList: false, chat: 564, sidePane: 1316 },
		});
	});

	test('opening the side pane at a stop makes room for it at that stop in the adaptive link', () => {
		const opened = (stop: SidePaneWidth) => {
			const host = createAdaptiveHost(900, 300, { editor: true, auxiliaryBar: false });
			toggleSidePane.call(host);
			const sessionsListHides: boolean[] = [];
			const setSideBarHiddenForSidePane = Reflect.get(Workbench.prototype, '_setSideBarHiddenForSidePane') as (this: ITestWorkbench, hidden: boolean) => void;
			Object.assign(host, {
				_setSideBarHiddenForSidePane(this: ITestWorkbench, hidden: boolean) {
					sessionsListHides.push(hidden);
					setSideBarHiddenForSidePane.call(this, hidden);
				},
			});
			toggleSidePane.call(host, { stop });
			return { ...describeLayout(host), sessionsListHides };
		};

		// The chat and the side pane share 1200px beside the Sessions list.
		assert.deepStrictEqual({ narrow: opened('narrow'), wide: opened('wide') }, {
			// The chat keeps 900px beside the 300px panel stop, so the Sessions list stays throughout.
			narrow: { sessionsList: true, chat: 900, sidePane: 300, sessionsListHides: [] },
			// At the editor stop, the editor would get only 780px beside it.
			wide: { sessionsList: false, chat: 444, sidePane: 1036, sessionsListHides: [true] },
		});
	});

	test('the adaptive link checks editor content at the width that a dragged share opens it at, also where the editor stop falls back to its automatic width', () => {
		// The chat and the side pane share 2720px beside the Sessions list and 1000px Details.
		const host = keepSharedWidth(Object.assign(createHost({ single: true, sideBarWidth: 280, sessionsWidth: 1420, editorWidth: 1300, dockedWidth: 1000, partVisibility: { sidebar: true, editor: true, auxiliaryBar: true } }), { _detailsPosition: 'right', restored: true }));
		setAutoHideSessionsList.call(host, 'adaptive');
		toggleSidePane.call(host);
		host._savedPartSizes = { ...host._savedPartSizes, sidePaneChatShare: 0.49 };
		toggleSidePane.call(host);

		// At the share, the editor would get 387px beside the list, so the list hides and the share applies to 3000px.
		assert.deepStrictEqual(describeLayout(host), { sessionsList: false, chat: 1470, sidePane: 1530 });
	});

	test('showing the Sessions list in the adaptive link leaves the side pane where the chat keeps its width, else narrows it to its panel stop, else closes it, and hiding the list again undoes that', () => {
		const shownAndHidden = (sessionsWidth: number, editorWidth: number) => {
			const host = createAdaptiveHost(sessionsWidth, editorWidth, { sidebar: false, editor: true, auxiliaryBar: false });
			const effectOfShowing = getLinkedLayoutEffect.call(host, 'showSessionsList');
			toggleSessionsList.call(host);
			const shown = describeLayout(host);
			const effectOfHiding = getLinkedLayoutEffect.call(host, 'hideSessionsList');
			toggleSessionsList.call(host);
			return { effectOfShowing, shown, effectOfHiding, hidden: describeLayout(host), sessionsListHiddenForSidePane: Reflect.get(host, '_sidebarHiddenForSidePane') };
		};

		assert.deepStrictEqual({
			keep: shownAndHidden(1000, 900),
			narrow: shownAndHidden(600, 1300),
			close: shownAndHidden(450, 450),
		}, {
			// The chat keeps 720px beside the 280px Sessions list.
			keep: {
				effectOfShowing: undefined, shown: { sessionsList: true, chat: 720, sidePane: 900 },
				effectOfHiding: undefined, hidden: { sessionsList: false, chat: 1000, sidePane: 900 }, sessionsListHiddenForSidePane: false,
			},
			// It would keep 320px, so the side pane moves to its 300px panel stop, and back to its 1300px with the list hidden.
			narrow: {
				effectOfShowing: 'narrowSidePane', shown: { sessionsList: true, chat: 1320, sidePane: 300 },
				effectOfHiding: 'widenSidePane', hidden: { sessionsList: false, chat: 600, sidePane: 1300 }, sessionsListHiddenForSidePane: true,
			},
			// Even at the panel stop, it would keep only 320px. Reopened without the Sessions list, the side pane goes to its editor stop.
			close: {
				effectOfShowing: 'closeSidePane', shown: { sessionsList: true, sidePane: 'closed' },
				effectOfHiding: 'reopenSidePane', hidden: { sessionsList: false, chat: 420, sidePane: 480 }, sessionsListHiddenForSidePane: true,
			},
		});
	});

	test('hiding the Sessions list in the adaptive link widens the narrowed side pane back to its width before the list showed, also as the grid lays it out, but keeps a width that the user set', () => {
		const hiddenAgain = (dragTo?: number) => {
			const host = createAdaptiveHost(600, 1300, { sidebar: false, editor: true, auxiliaryBar: false });
			const grid = host.workbenchGrid as ITestWorkbench['workbenchGrid'] & { setViewVisible(view: object, visible: boolean): void };
			const sideBarPartView = Reflect.get(host, 'sideBarPartView');
			const setViewVisible = grid.setViewVisible;
			grid.setViewVisible = (view, visible) => {
				setViewVisible(view, visible);
				if (view === sideBarPartView) {
					// Like the real grid, showing or hiding the Sessions list also takes or gives width to the side pane.
					const width = grid.getViewSize(host.editorPartView).width + (visible ? -100 : 100);
					grid.resizeView(host.editorPartView, { width, height: 800 });
					onEditorNodeResized.call(host, width);
				}
			};
			toggleSessionsList.call(host);
			if (dragTo !== undefined) {
				dragSidePane(host, dragTo);
			}
			toggleSessionsList.call(host);
			return describeLayout(host);
		};

		assert.deepStrictEqual({ widenedBack: hiddenAgain(), draggedInBetween: hiddenAgain(450) }, {
			widenedBack: { sessionsList: false, chat: 600, sidePane: 1300 },
			draggedInBetween: { sessionsList: false, chat: 1350, sidePane: 550 },
		});
	});

	test('moving the side pane to its editor stop in the adaptive link hides the Sessions list where the editor needs its width, and to its panel stop shows the list again', () => {
		// The chat and the side pane at its panel stop share 1200px beside the Sessions list.
		const host = createAdaptiveHost(900, 300, { editor: true, auxiliaryBar: false });
		const steps = [{ ...describeLayout(host), effectOfWidening: getLinkedLayoutEffect.call(host, 'moveSidePaneToEditorStop') }];
		setSidePaneWidth.call(host, 'wide');
		steps.push({ ...describeLayout(host), effectOfWidening: getLinkedLayoutEffect.call(host, 'moveSidePaneToPanelStop') });
		setSidePaneWidth.call(host, 'narrow');
		steps.push({ ...describeLayout(host), effectOfWidening: undefined });

		assert.deepStrictEqual(steps, [
			{ sessionsList: true, chat: 900, sidePane: 300, effectOfWidening: 'hideSessionsList' },
			{ sessionsList: false, chat: 444, sidePane: 1036, effectOfWidening: 'showSessionsList' },
			{ sessionsList: true, chat: 900, sidePane: 300, effectOfWidening: undefined },
		]);
	});

	test('the adaptive link predicts whether opening the closed side pane hides the Sessions list, at either stop', () => {
		const effects = (sessionsWidth: number, mode: SessionsListAutoHide = 'adaptive') => {
			const host = createAdaptiveHost(sessionsWidth, 300, { editor: true, auxiliaryBar: false });
			toggleSidePane.call(host);
			setAutoHideSessionsList.call(host, mode);
			return (['openSidePane', 'openSidePaneAtPanelStop', 'openSidePaneAtEditorStop'] as const).map(change => getLinkedLayoutEffect.call(host, change));
		};

		// The closed side pane takes its width from the chat beside the Sessions list.
		assert.deepStrictEqual({ wide: effects(1600), narrow: effects(1200), tooNarrowForThePanelStop: effects(700), always: effects(1600, 'always'), never: effects(1200, 'never') }, {
			wide: [undefined, undefined, undefined],
			narrow: ['hideSessionsList', undefined, 'hideSessionsList'],
			tooNarrowForThePanelStop: ['hideSessionsList', 'hideSessionsList', 'hideSessionsList'],
			always: ['hideSessionsList', 'hideSessionsList', 'hideSessionsList'],
			never: [undefined, undefined, undefined],
		});
	});

	test('editor content that appears beside Details in an open side pane hides the Sessions list in the adaptive link only where it needs the width', () => {
		const revealed = (sessionsWidth: number) => {
			const host = Object.assign(createAdaptiveHost(sessionsWidth, 300, { editor: false, auxiliaryBar: true }), { _detailsPosition: 'right' });
			setEditorHidden.call(host, false);
			return describeLayout(host);
		};

		// Beside the 300px Details, the editor needs 900px at the editor stop.
		assert.deepStrictEqual({ wide: revealed(1900), narrow: revealed(900) }, {
			wide: { sessionsList: true, chat: 660, sidePane: 1540 },
			narrow: { sessionsList: false, chat: 444, sidePane: 1036 },
		});
	});

	test('hiding Details of a side pane that shows only them fits the editor content that takes their place in the adaptive link', () => {
		const hidden = (sessionsWidth: number) => {
			const host = Object.assign(createAdaptiveHost(sessionsWidth, 300, { editor: false, auxiliaryBar: true }), { _detailsPosition: 'right' });
			setAuxiliaryBarHidden.call(host, true);
			return describeLayout(host);
		};

		// At the editor stop of the 1600px, the editor gets 1120px without the Details that it replaces, not 820px beside them.
		assert.deepStrictEqual({ fits: hidden(1300), tooNarrow: hidden(900) }, {
			fits: { sessionsList: true, chat: 480, sidePane: 1120 },
			tooNarrow: { sessionsList: false, chat: 444, sidePane: 1036 },
		});
	});

	test('editor content that closes in an open side pane shows the Sessions list that it hid in the adaptive link where the remaining Details leave the chat its width', () => {
		const closed = (sessionsWidth: number, mode: SessionsListAutoHide = 'adaptive', detailsPosition = 'right') => {
			const host = Object.assign(createAdaptiveHost(sessionsWidth, 300, { editor: false, auxiliaryBar: true }), { _detailsPosition: detailsPosition });
			setEditorHidden.call(host, false);
			const revealed = describeLayout(host);
			setAutoHideSessionsList.call(host, mode);
			setEditorHidden.call(host, true);
			return { revealed, closed: describeLayout(host) };
		};

		assert.deepStrictEqual({ fits: closed(900), tooNarrow: closed(400), always: closed(900, 'always'), detailsBelow: closed(900, 'adaptive', 'bottom') }, {
			// Beside the 300px Details and the 280px Sessions list, the chat keeps 900px of the 1480px.
			fits: { revealed: { sessionsList: false, chat: 444, sidePane: 1036 }, closed: { sessionsList: true, chat: 900, sidePane: 300 } },
			// It would keep only 400px of the 980px. Revealed, editor content and Details need 600px.
			tooNarrow: { revealed: { sessionsList: false, chat: 380, sidePane: 600 }, closed: { sessionsList: false, chat: 680, sidePane: 300 } },
			always: { revealed: { sessionsList: false, chat: 444, sidePane: 1036 }, closed: { sessionsList: false, chat: 1180, sidePane: 300 } },
			// Details docked below editor content keep the side pane's width, which leaves the chat only 164px beside the list.
			detailsBelow: { revealed: { sessionsList: false, chat: 444, sidePane: 1036 }, closed: { sessionsList: false, chat: 444, sidePane: 1036 } },
		});
	});

	test('a session-switch restore that passes through Details keeps the width that the adaptive link narrowed the side pane from', () => {
		const host = Object.assign(createAdaptiveHost(600, 1300, { sidebar: false, editor: true, auxiliaryBar: false }), { _detailsPosition: 'right' });
		toggleSessionsList.call(host);
		const narrowed = describeLayout(host);
		// Like switching to a Details-only draft and back, which applies each composition with editor auto-visibility suppressed.
		Object.assign(host, { _editorPartAutoVisibilitySuppressionCount: 1 });
		setAuxiliaryBarHidden.call(host, false);
		setEditorHidden.call(host, true);
		setEditorHidden.call(host, false);
		setAuxiliaryBarHidden.call(host, true);
		Object.assign(host, { _editorPartAutoVisibilitySuppressionCount: 0 });
		toggleSessionsList.call(host);

		assert.deepStrictEqual({ narrowed, hidden: describeLayout(host) }, {
			narrowed: { sessionsList: true, chat: 1320, sidePane: 300 },
			hidden: { sessionsList: false, chat: 600, sidePane: 1300 },
		});
	});

	test('double-clicking the boundary of the chat and the side pane swaps the side pane\'s stops with the edge tabs or while the Sessions list auto-hides for it, else balances the chat against editor content', () => {
		const doubleClickedTwice = (sessionsWidth: number, settings: Record<string, unknown> = {}) => {
			const host = keepSharedWidth(Object.assign(createHost({ single: true, sessionsWidth, editorWidth: 620, dockedWidth: 300, partVisibility: { sidebar: false, editor: true, auxiliaryBar: true } }), {
				_detailsPosition: 'right',
				configurationService: new TestConfigurationService(settings),
			}));
			const widths = [];
			for (let i = 0; i < 2; i++) {
				// Like the grid, which resizes the side pane to the width it prefers.
				host.workbenchGrid.resizeView(host.editorPartView, { width: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(host)!, height: 800 });
				widths.push(host.workbenchGrid.getViewSize(host.editorPartView).width);
			}
			return widths;
		};

		// The chat and the side pane share 1620px, and the panel stop is the editor's 300px beside the 300px Details.
		assert.deepStrictEqual({
			edgeTabs: doubleClickedTwice(1000, { [SESSIONS_LAYOUT_EDGE_TABS_SETTING]: true }),
			adaptive: doubleClickedTwice(1000, { [SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING]: 'adaptive' }),
			always: doubleClickedTwice(1000, { [SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING]: true }),
			never: doubleClickedTwice(1000, { [SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING]: 'never' }),
			tooNarrowForTheStops: doubleClickedTwice(480, { [SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING]: 'adaptive' }),
		}, {
			edgeTabs: [1134, 600],
			adaptive: [1134, 600],
			always: [1134, 600],
			never: [960, 960],
			// The 1100px leave the editor stop within 100px of the panel stop.
			tooNarrowForTheStops: [700, 700],
		});
	});

	test('desktop descriptor uses the docked detail width for a detail-only first open', () => {
		const host = createHost({ single: true, dockedWidth: 300, partVisibility: { editor: false, auxiliaryBar: true } }) as IGridDescriptorTestHarness;
		host.layoutPolicy = {
			getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
			viewportClass: { get: () => 'desktop' },
		};
		host.titleBarPartView = { minimumHeight: 30 };

		const descriptor = createDesktopGridDescriptor.call(host, 1200, 800);
		const contentSection = descriptor.root.data[1] as { data: readonly unknown[] };
		const rightSection = contentSection.data[1] as { data: readonly unknown[] };
		const topRightSection = rightSection.data[0] as { data: readonly unknown[] };
		const editorNode = topRightSection.data[1] as { size: number; visible: boolean };

		assert.deepStrictEqual({ size: editorNode.size, visible: editorNode.visible }, { size: 300, visible: true });
	});

	test('desktop descriptor supports spanning and chat-aligned panels, with the Session Activity Bar column, hidden, last in the content row', () => {
		const topology = (alignment: PanelAlignment, withColumn = false) => {
			const host = createHost({ single: true }) as IGridDescriptorTestHarness & { _panelAlignment: PanelAlignment; sessionActivityBarColumn?: { minimumWidth: number } };
			host._panelAlignment = alignment;
			host.sessionActivityBarColumn = withColumn ? { minimumWidth: 34 } : undefined;
			host.layoutPolicy = {
				getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
				viewportClass: { get: () => 'desktop' },
			};
			host.titleBarPartView = { minimumHeight: 30 };
			const root = createDesktopGridDescriptor.call(host, 1200, 800).root;
			const contentRow = root.type === 'branch' ? root.data[1] : undefined;
			const last = contentRow?.type === 'branch' ? contentRow.data.at(-1) : undefined;
			return withColumn ? { last: last?.type === 'leaf' ? last.data : undefined, size: last?.size, visible: last?.visible } : getPartTopology(root);
		};

		assert.deepStrictEqual({
			justify: topology('justify'),
			center: topology('center'),
			justifyColumn: topology('justify', true),
			centerColumn: topology('center', true),
		}, {
			justifyColumn: { last: { type: SessionActivityBarColumn.ID }, size: 34, visible: false },
			centerColumn: { last: { type: SessionActivityBarColumn.ID }, size: 34, visible: false },
			justify: [
				Parts.TITLEBAR_PART,
				[
					Parts.SIDEBAR_PART,
					[
						[Parts.SESSIONS_PART, Parts.EDITOR_PART, Parts.CUSTOM_VIEW_GRID_PART],
						Parts.PANEL_PART,
					],
				],
			],
			center: [
				Parts.TITLEBAR_PART,
				[
					Parts.SIDEBAR_PART,
					[Parts.SESSIONS_PART, Parts.PANEL_PART],
					Parts.EDITOR_PART,
					Parts.CUSTOM_VIEW_GRID_PART,
				],
			],
		});
	});

	test('the Session Activity Bar column is inactive in the phone layout and while a custom view replaces the Sessions Part', () => {
		const viewportClass = observableValue<string>('viewportClass', 'desktop');
		const activeCustomViewOpen = observableValue<object | undefined>('activeCustomViewOpen', undefined);
		const host = { layoutPolicy: { viewportClass }, customViewService: { activeCustomViewOpen } };
		const active = (Reflect.get(Workbench.prototype, '_isSessionActivityBarColumnActive') as (this: typeof host) => IObservable<boolean>).call(host);

		const desktop = active.get();
		activeCustomViewOpen.set({}, undefined);
		const customViewOpen = active.get();
		activeCustomViewOpen.set(undefined, undefined);
		const customViewClosed = active.get();
		viewportClass.set('phone', undefined);
		const phone = active.get();

		assert.deepStrictEqual({ desktop, customViewOpen, customViewClosed, phone }, { desktop: true, customViewOpen: false, customViewClosed: true, phone: false });
	});

	test('the Session Activity Bar column is turned on by its fixed column setting, and logs its experiment trigger once a strip would show in it whether the setting is on or off', () => {
		const configurationService = new TestConfigurationService({ [SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING]: false });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const telemetryService = new TestExperimentTriggerTelemetryService();
		const host = { configurationService, telemetryService, _isSessionActivityBarColumnActive: () => constObservable(true) };
		const column = (Reflect.get(Workbench.prototype, '_createSessionActivityBarColumn') as (this: typeof host) => SessionActivityBarColumn).call(host);
		store.add(column);
		const enabled = column.enabled;
		const watch = store.add(new DisposableStore());
		watch.add(autorun(reader => enabled.read(reader)));

		const off = enabled.get();
		const triggersBeforeOffer = [...telemetryService.triggers];
		column.offer();
		const triggersWhileOff = [...telemetryService.triggers];
		configurationService.setUserConfiguration(SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, true);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING }));
		const on = enabled.get();
		column.offer();

		assert.deepStrictEqual({ off, triggersBeforeOffer, triggersWhileOff, on, triggers: telemetryService.triggers }, {
			off: false,
			triggersBeforeOffer: [],
			triggersWhileOff: [`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`],
			on: true,
			triggers: [`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`],
		});
	});

	test('hides the Session Activity Bar dock while a view is maximized and restores it afterward', async () => {
		const column = store.add(new SessionActivityBarColumn(constObservable(true)));
		const onDidChangeViewMaximized = store.add(new Emitter<boolean>());
		const changes: boolean[] = [];
		const widths: number[] = [];
		const relayoutDockStates: boolean[] = [];
		let visible = false;
		let maximized = false;
		const mainContainer = document.createElement('div');
		const size = MenuActivityBarSize.Normal;
		const host = {
			sessionActivityBarColumn: column,
			sessionActivityBarSize: constObservable(size),
			mainContainer,
			layoutPolicy: { viewportClass: { get: () => 'desktop' } },
			isEditorPaneVisible: () => false,
			getPanelSpacing: () => 4,
			_register: <T extends IDisposable>(disposable: T) => store.add(disposable),
			workbenchGrid: {
				hasMaximizedView: () => maximized,
				isViewVisible: () => visible,
				setViewVisible: (_view: object, value: boolean) => { visible = value; changes.push(value); },
				getViewSize: () => ({ width: 34, height: 600 }),
				resizeView: (_view: object, size: IViewSize) => widths.push(size.width),
				getViews: () => ({
					view: { layout: () => relayoutDockStates.push(mainContainer.classList.contains('session-activity-bar-column-visible')) },
					box: { width: 1, height: 1, top: 0, left: 0 }
				}),
				onDidChangeViewMaximized: onDidChangeViewMaximized.event,
			},
		};
		Object.setPrototypeOf(host, Workbench.prototype);
		const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		(Reflect.get(Workbench.prototype, '_registerSessionActivityBarColumn') as (this: typeof host) => void).call(host);
		const [first, second] = [{}, {}];

		// A chat switch: one strip leaves as another enters.
		column.setOccupied(first, true);
		column.setOccupied(first, false);
		column.setOccupied(second, true);
		const beforeFrame = [...changes];
		await nextFrame();
		const shown = [...changes];
		const classWhileShown = mainContainer.classList.contains('session-activity-bar-column-visible');
		maximized = true;
		onDidChangeViewMaximized.fire(true);
		const whileMaximized = [...changes];
		const classWhileMaximized = mainContainer.classList.contains('session-activity-bar-column-visible');
		maximized = false;
		onDidChangeViewMaximized.fire(false);
		const classAfterRestore = mainContainer.classList.contains('session-activity-bar-column-visible');
		column.setOccupied(second, false);
		await nextFrame();

		assert.deepStrictEqual({ beforeFrame, shown, whileMaximized, restored: changes, widths, relayoutDockStates, classWhileShown, classWhileMaximized, classAfterRestore, classWhenHidden: mainContainer.classList.contains('session-activity-bar-column-visible') }, {
			widths: [MenuActivityBar.getWidth(false, size) + 4],
			relayoutDockStates: [false, true],
			classWhileShown: true,
			classWhileMaximized: false,
			classAfterRestore: true,
			classWhenHidden: false,
			beforeFrame: [],
			shown: [true],
			whileMaximized: [true],
			restored: [true, false],
		});
	});

	test('refreshes the dock width when closing and reopening the editor-only side pane without a window resize', async () => {
		const column = store.add(new SessionActivityBarColumn(constObservable(true)));
		const base = createHost({ single: true, editorWidth: 500, partVisibility: { editor: true, auxiliaryBar: false, panel: true } });
		const grid = base.workbenchGrid;
		const host = Object.assign(base, {
			sessionActivityBarColumn: column,
			mainContainer: $('.monaco-workbench.agent-sessions-workbench.modern-ui-tabs.modern-ui-connected-editor-tabs.dock-detail-panel.agents-side-pane-multiple-tabs'),
			getPanelSpacing: () => 1,
			_register: <T extends IDisposable>(disposable: T) => store.add(disposable),
			workbenchGrid: {
				...grid,
				isViewVisible: (view: object) => view === column || grid.isViewVisible(view),
				onDidChangeViewMaximized: BaseEvent.None,
			},
		});
		(Reflect.get(Workbench.prototype, '_registerSessionActivityBarColumn') as (this: typeof host) => void).call(host);
		column.setOccupied({}, true);
		const nextWidth = async () => {
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			return column.minimumWidth;
		};
		const open = await nextWidth();
		host.setEditorHidden(true);
		const closed = await nextWidth();
		host.setEditorHidden(false);
		const reopened = await nextWidth();
		const stripWidth = MenuActivityBar.getWidth(false, MenuActivityBarSize.Compact);
		assert.deepStrictEqual({ open, closed, reopened }, { open: stripWidth + 4, closed: stripWidth + 3, reopened: stripWidth + 4 });
	});

	test('main grid keeps the Activity Bar column independent of panel spacing while preserving exterior gutters', () => {
		const column = store.add(new SessionActivityBarColumn(constObservable(true)));
		const layouts: { width: number; height: number; column: number }[] = [];
		let spacing = 0;
		let compact = false;
		const chosenSize = observableValue('activityBarSize', MenuActivityBarSize.Compact);
		const host = {
			mainContainer: $('.monaco-workbench.modern-ui-tabs.noeditorpane'),
			_mainContainerDimension: { width: 1000, height: 600 },
			sessionActivityBarColumn: column,
			sessionActivityBarSize: chosenSize,
			_gridGutter: () => compact ? 0 : 4,
			getPanelSpacing: () => compact ? 0 : spacing,
			isModernUICompact: () => compact,
			isEditorPaneVisible: () => false,
			workbenchGrid: { layout: (width: number, height: number) => layouts.push({ width, height, column: column.minimumWidth }) },
		};
		Object.setPrototypeOf(host, Workbench.prototype);
		const layout = () => (Reflect.get(Workbench.prototype, '_layoutGrid') as (this: typeof host) => void).call(host);
		for (spacing of [0, 1, 16]) {
			layout();
		}
		chosenSize.set(MenuActivityBarSize.Normal, undefined);
		layout();
		compact = true;
		layout();
		assert.deepStrictEqual(layouts, [
			...[0, 1, 16].map(gap => ({ width: 996, height: 596, column: MenuActivityBar.getWidth(false, MenuActivityBarSize.Compact) + 4 - Math.min(1, gap) })),
			{ width: 996, height: 596, column: MenuActivityBar.getWidth(false, MenuActivityBarSize.Normal) + 3 },
			{ width: 1000, height: 600, column: MenuActivityBar.getWidth(true, MenuActivityBarSize.Normal) },
		]);
	});

	test('detail positioning preserves the workbench topology and does not resize or move the side panel', () => {
		for (const alignment of ['justify', 'center'] as const) {
			const host = Object.assign(createHost({ single: true, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true, panel: true } }), {
				_panelAlignment: alignment,
				layoutPolicy: {
					getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 300, panelSize: 250 }),
					viewportClass: { get: () => 'desktop' },
				},
				titleBarPartView: { minimumHeight: 30 },
			});
			const topology = getPartTopology(createDesktopGridDescriptor.call(host, 1800, 1000).root);
			const setPosition = Reflect.get(Workbench.prototype, 'setDetailsPosition') as (this: ITestWorkbench, position: 'left' | 'right' | 'top' | 'bottom') => void;
			for (const position of ['top', 'bottom', 'left', 'right'] as const) {
				setPosition.call(host, position);
				assert.deepStrictEqual({
					topology: getPartTopology(createDesktopGridDescriptor.call(host, 1800, 1000).root),
					size: host.workbenchGrid.getViewSize(host.editorPartView), resizes: host.resizes,
				}, { topology, size: { width: 900, height: 800 }, resizes: [] });
			}
		}
	});

	test('floating panel captions use the registered view name instead of the workspace title', () => {
		let activeId: string | undefined = 'files';
		const host = {
			auxiliaryBar: {
				getActivePaneComposite: () => activeId ? { getId: () => activeId, getTitle: () => 'agent-sessions (Workspace)' } : undefined,
				getPaneComposite: (id: string) => ({ name: id === 'files' ? 'Files' : 'Changes' }),
			},
		};
		const getTitle = Reflect.get(DesktopMainEditorPart.prototype, '_getFloatingPanelTitle') as (this: typeof host) => string;
		const files = getTitle.call(host);
		activeId = 'changes';
		const changes = getTitle.call(host);
		activeId = undefined;
		assert.deepStrictEqual({ files, changes, empty: getTitle.call(host) }, { files: 'Files', changes: 'Changes', empty: 'Details' });
	});

	test('floating details do not reduce persisted editor width or trigger width-based editor hiding', () => {
		const host = Object.assign(createHost({ single: true, editorWidth: 320, partVisibility: { editor: true, auxiliaryBar: true } }), { _auxiliaryBarFloating: true });
		onEditorNodeResized.call(host, 220);
		assert.deepStrictEqual({ width: persistedEditorWidth.call(host, 320), editor: host.partVisibility.editor, events: host.events }, {
			width: 320, editor: true, events: [],
		});
	});

	for (const position of ['left', 'right', 'top', 'bottom'] as const) {
		test(`layout sizing targets floating details instead of the remembered ${position} docked geometry`, () => {
			let floatingSize: IViewSize = { width: 300, height: 400 };
			const host = Object.assign(createHost({ single: true, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } }), {
				_detailsPosition: position,
				_auxiliaryBarFloating: true,
				_dockedAuxiliaryBarHeight: 240,
				editorGroupService: {
					mainPart: {
						floatingDetails: {
							getSize: () => ({ ...floatingSize }),
							setSize: (size: IViewSize) => { floatingSize = { ...size }; },
						},
					},
				},
			});
			const getSize = Reflect.get(Workbench.prototype, 'getSize') as (this: typeof host, part: Parts) => IViewSize;
			const setSize = Reflect.get(Workbench.prototype, 'setSize') as (this: typeof host, part: Parts, size: IViewSize) => void;
			const resize = Reflect.get(Workbench.prototype, 'resizePart') as (this: typeof host, part: Parts, width: number, height: number) => void;
			const initial = getSize.call(host, Parts.AUXILIARYBAR_PART);
			resize.call(host, Parts.AUXILIARYBAR_PART, 60, 60);
			const increased = getSize.call(host, Parts.AUXILIARYBAR_PART);
			setSize.call(host, Parts.AUXILIARYBAR_PART, { width: 280, height: 320 });
			const set = getSize.call(host, Parts.AUXILIARYBAR_PART);
			assert.deepStrictEqual({
				initial, increased, set,
				docked: [host._dockedAuxiliaryBarWidth, host._dockedAuxiliaryBarHeight],
				gridResizes: host.resizes,
			}, {
				initial: { width: 300, height: 400 }, increased: { width: 360, height: 460 },
				set: { width: 280, height: 320 }, docked: [300, 240], gridResizes: [],
			});
		});
	}

	test('publishes floating-details mode changes after updating the layout state', () => {
		const changes = store.add(new Emitter<boolean>());
		const host = {
			agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
			_auxiliaryBarFloating: false,
			_onDidChangeAuxiliaryBarFloating: changes,
			workbenchGrid: undefined,
			isAuxiliaryBarFloating(): boolean { return this._auxiliaryBarFloating; },
		};
		const events: { enabled: boolean; state: boolean }[] = [];
		store.add(changes.event(enabled => events.push({ enabled, state: host.isAuxiliaryBarFloating() })));
		const setFloating = Reflect.get(Workbench.prototype, 'setAuxiliaryBarFloating') as (this: typeof host, enabled: boolean) => void;
		for (const enabled of [false, true, true, false]) {
			setFloating.call(host, enabled);
		}
		host.agentWorkbenchLayout = AgentWorkbenchLayout.Mobile;
		setFloating.call(host, true);
		assert.deepStrictEqual({ events, enabled: host.isAuxiliaryBarFloating() }, {
			events: [{ enabled: true, state: true }, { enabled: false, state: false }], enabled: false,
		});
	});

	test('stacked detail composition changes do not resize the side-panel node', () => {
		const host = Object.assign(createHost({ single: true, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } }), {
			_detailsPosition: 'bottom',
		});
		host.setEditorHidden(true);
		host.setEditorHidden(false);
		host.setAuxiliaryBarHidden(true);
		host.setAuxiliaryBarHidden(false);
		assert.deepStrictEqual({ resizes: host.resizes, editor: host.partVisibility.editor, details: host.partVisibility.auxiliaryBar }, {
			resizes: [], editor: true, details: true,
		});
	});

	for (const position of ['top', 'bottom'] as const) {
		test(`${position} layout restores a closed side pane after grid deserialization`, () => {
			const results = [];
			for (const savedWidth of [740, undefined, 120]) {
				for (const editorVisible of [true, false]) {
					const host = Object.assign(createHost({
						single: true,
						windowWidth: 1800,
						partVisibility: { sidebar: false, editor: false, auxiliaryBar: false },
					}), {
						_detailsPosition: position,
						_panelAlignment: 'justify' as PanelAlignment,
						_savedPartSizes: { editor: savedWidth },
						layoutPolicy: {
							getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 300, panelSize: 250 }),
							viewportClass: { get: () => 'desktop' },
						},
						titleBarPartView: { minimumHeight: 30 },
					});
					const views = new Map<Parts, TestPartView>();
					const grid = store.add(SerializableGrid.deserialize<ISerializableView>(createDesktopGridDescriptor.call(host, 1800, 800), {
						fromJSON: ({ type }: { type: Parts }) => {
							const view = store.add(new TestPartView(type));
							views.set(type, view);
							return view;
						},
					}, { proportionalLayout: false }));
					grid.layout(1800, 800);
					const getView = (part: Parts) => {
						const view = views.get(part);
						assert.ok(view);
						return view;
					};
					Object.assign(host, {
						workbenchGrid: grid,
						editorPartView: getView(Parts.EDITOR_PART),
						sessionsPartView: getView(Parts.SESSIONS_PART),
						sideBarPartView: getView(Parts.SIDEBAR_PART),
						panelPartView: getView(Parts.PANEL_PART),
						customViewGridPartView: getView(Parts.CUSTOM_VIEW_GRID_PART),
					});
					restoreSidePaneComposition.call(host, { editor: editorVisible, auxiliaryBar: true });
					const initialWidth = grid.getViewSize(getView(Parts.EDITOR_PART)).width;
					let reopenedWidth: number | undefined;
					if (!editorVisible) {
						grid.resizeView(getView(Parts.EDITOR_PART), { width: 560, height: grid.getViewSize(getView(Parts.EDITOR_PART)).height });
						restoreSidePaneComposition.call(host, { editor: false, auxiliaryBar: false });
						restoreSidePaneComposition.call(host, { editor: false, auxiliaryBar: true });
						reopenedWidth = grid.getViewSize(getView(Parts.EDITOR_PART)).width;
					}
					results.push({
						savedWidth, editorVisible, width: initialWidth, reopenedWidth,
						composition: captureSidePaneComposition.call(host),
					});
				}
			}
			assert.deepStrictEqual(results, results.map(result => ({
				...result,
				width: result.savedWidth === 740 ? 740 : 600,
				reopenedWidth: result.editorVisible ? undefined : 560,
				composition: { editor: result.editorVisible, auxiliaryBar: true },
			})));
		});
	}

	test('persists visible stacked Details-only width without replacing horizontal editor-content preferences', () => {
		const results = ['left', 'right', 'top', 'bottom'].map(position => {
			let saved: { editor?: number } | undefined;
			const host = Object.assign(createHost({
				single: true, editorWidth: 900, partVisibility: { editor: false, auxiliaryBar: true },
			}), {
				_detailsPosition: position,
				_savedPartSizes: { editor: 600 },
				storageService: { store: (_key: string, value: string) => { saved = JSON.parse(value); } },
			});
			Object.assign(host.workbenchGrid, { getViewCachedVisibleSize: (view: object) => host.workbenchGrid.getViewSize(view).width });
			savePartSizes.call(host as unknown as ISavePartSizesTestHarness);
			return saved?.editor;
		});
		assert.deepStrictEqual(results, [600, 600, 900, 900]);
	});

	test('desktop container resize preserves the sessions/editor ratio', () => {
		const sessionsPartView = { minimumWidth: 300 };
		const editorPartView = { minimumWidth: 300 };
		const sizes = new Map<object, IViewSize>([
			[sessionsPartView, { width: 900, height: 700 }],
			[editorPartView, { width: 600, height: 700 }],
		]);
		const resizes: IViewSize[] = [];
		const host: IProportionalResizeTestHarness = {
			partVisibility: { auxiliaryBar: false },
			sessionsPartView,
			editorPartView,
			workbenchGrid: {
				getViewSize: view => sizes.get(view)!,
				resizeView: (view, size) => {
					const previousEditorWidth = sizes.get(view)!.width;
					resizes.push(size);
					sizes.set(view, size);
					sizes.set(sessionsPartView, {
						width: sizes.get(sessionsPartView)!.width - (size.width - previousEditorWidth),
						height: size.height,
					});
				},
			},
			_runWithEditorResizeSyncSuspended: fn => fn(),
		};
		Object.setPrototypeOf(host, DesktopWorkbench.prototype);

		preserveSessionsEditorRatio.call(host, 600, 600);

		assert.deepStrictEqual({
			sessions: sizes.get(sessionsPartView),
			editor: sizes.get(editorPartView),
			resizes,
		}, {
			sessions: { width: 750, height: 700 },
			editor: { width: 750, height: 700 },
			resizes: [{ width: 750, height: 700 }],
		});
	});

	test('desktop detail-only container resize preserves the detail width', () => {
		const sessionsPartView = { minimumWidth: 300 };
		const editorPartView = { minimumWidth: 300 };
		const sizes = new Map<object, IViewSize>([
			[sessionsPartView, { width: 900, height: 700 }],
			[editorPartView, { width: 300, height: 700 }],
		]);
		const resizes: IViewSize[] = [];
		const host: IContainerResizeTestHarness = {
			partVisibility: { sidebar: true, editor: false, auxiliaryBar: true },
			mobileTopBarElement: undefined,
			layoutPolicy: { viewportClass: { get: () => 'desktop' } },
			_mainContainerDimension: { width: 1800, height: 800 },
			sessionsPartView,
			editorPartView,
			workbenchGrid: {
				getViewSize: view => sizes.get(view)!,
				isViewVisible: () => true,
				layout: () => sizes.set(sessionsPartView, { width: 1200, height: 700 }),
				resizeView: (_view, size) => resizes.push(size),
			},
			_runWithEditorResizeSyncSuspended: fn => fn(),
		};
		Object.setPrototypeOf(host, DesktopWorkbench.prototype);

		layoutDesktopGrid.call(host);

		assert.deepStrictEqual({
			sessions: sizes.get(sessionsPartView),
			detail: sizes.get(editorPartView),
			resizes,
		}, {
			sessions: { width: 1200, height: 700 },
			detail: { width: 300, height: 700 },
			resizes: [],
		});
	});

	test('desktop descriptor retains a persisted detail-only width below the default', () => {
		const host = createHost({ single: true, dockedWidth: 220, partVisibility: { editor: false, auxiliaryBar: true } }) as IGridDescriptorTestHarness;
		host.layoutPolicy = {
			getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
			viewportClass: { get: () => 'desktop' },
		};
		host.titleBarPartView = { minimumHeight: 30 };

		const descriptor = createDesktopGridDescriptor.call(host, 1200, 800);
		const contentSection = descriptor.root.data[1] as { data: readonly unknown[] };
		const rightSection = contentSection.data[1] as { data: readonly unknown[] };
		const topRightSection = rightSection.data[0] as { data: readonly unknown[] };
		const editorNode = topRightSection.data[1] as { size: number; visible: boolean };

		assert.deepStrictEqual({ size: editorNode.size, visible: editorNode.visible }, { size: 220, visible: true });
	});

	test('desktop descriptor restores an editor-only side pane at its saved width (no detail subtraction)', () => {
		// Round-trip guard for the compounding-shrink bug: an Editor-only session
		// (detail closed) persists its pure editor-content width, and the descriptor
		// must reconstruct the node at exactly that width (no detail added, none lost).
		const host = createHost({ single: true, windowWidth: 1600, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: false } }) as IGridDescriptorTestHarness;
		host._savedPartSizes = { editor: 900 };
		host.layoutPolicy = {
			getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
			viewportClass: { get: () => 'desktop' },
		};
		host.titleBarPartView = { minimumHeight: 30 };

		const descriptor = createDesktopGridDescriptor.call(host, 1600, 800);
		const contentSection = descriptor.root.data[1] as { data: readonly unknown[] };
		const rightSection = contentSection.data[1] as { data: readonly unknown[] };
		const topRightSection = rightSection.data[0] as { data: readonly unknown[] };
		const editorNode = topRightSection.data[1] as { size: number; visible: boolean };

		assert.deepStrictEqual({ size: editorNode.size, visible: editorNode.visible }, { size: 900, visible: true });
	});

	test('desktop descriptor falls back to the default when the saved editor width is corrupt (0 / sub-minimum)', () => {
		// Regression for the reload-300 bug: a `0` (or sub-minimum) editor width could be
		// persisted when the high-priority sessions part squeezed the editor node. The
		// descriptor must treat it as missing and use the default, not build a 0-width
		// node that the grid then clamps to its 300px minimum.
		const build = (savedEditor: number | undefined) => {
			const host = createHost({ single: true, windowWidth: 1600, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: false } }) as IGridDescriptorTestHarness;
			host._savedPartSizes = savedEditor === undefined ? {} : { editor: savedEditor };
			host.layoutPolicy = {
				getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
				viewportClass: { get: () => 'desktop' },
			};
			host.titleBarPartView = { minimumHeight: 30 };
			const descriptor = createDesktopGridDescriptor.call(host, 1600, 800);
			const contentSection = descriptor.root.data[1] as { data: readonly unknown[] };
			const rightSection = contentSection.data[1] as { data: readonly unknown[] };
			const topRightSection = rightSection.data[0] as { data: readonly unknown[] };
			return (topRightSection.data[1] as { size: number }).size;
		};

		assert.deepStrictEqual({
			corruptZero: build(0),
			subMinimum: build(120),
			missing: build(undefined),
			validSaved: build(750),
		}, {
			corruptZero: 533,
			subMinimum: 533,
			missing: 533,
			validSaved: 750,
		});
	});

	test('_savePartSizes persists the editor width without reading the docked aux bar from the grid (desktop)', () => {
		// Regression for the reload-losing-resize bug: in desktop the docked
		// auxiliary bar is NOT a grid view (it lives inside the editor node), so its
		// width must come from the docked layout state, never the grid. The grid here
		// throws "View not found" for the aux view to prove `_savePartSizes` never
		// reads it — otherwise the save would abort and the editor width would be lost.
		const stored: Record<string, string> = {};
		const editorView = {}, sessionsView = {}, sideBarView = {}, auxView = {}, panelView = {};
		const viewSizes = new Map<object, IViewSize>([
			[editorView, { width: 1164, height: 700 }],
			[sessionsView, { width: 618, height: 700 }],
			[sideBarView, { width: 300, height: 700 }],
			[panelView, { width: 1000, height: 200 }],
		]);
		const host = {
			editorPartView: editorView,
			sessionsPartView: sessionsView,
			sideBarPartView: sideBarView,
			auxiliaryBarPartView: auxView,
			panelPartView: panelView,
			partVisibility: { sidebar: true, auxiliaryBar: true, editor: true, panel: false, sessions: true },
			_savedPartSizes: { editor: 500 },
			_dockedAuxiliaryBarWidth: 300,
			_memento: new DockedEditorSizeMemento(),
			logService: undefined,
			workbenchGrid: {
				getViewSize: (view: object) => {
					const size = viewSizes.get(view);
					if (!size) { throw new Error('View not found'); }
					return size;
				},
				getViewCachedVisibleSize: (view: object) => {
					if (view === auxView) { throw new Error('View not found'); }
					return viewSizes.get(view)?.width;
				},
			},
			storageService: { store: (key: string, value: string) => { stored[key] = value; } },
		};
		Object.setPrototypeOf(host, DesktopWorkbench.prototype);

		savePartSizes.call(host as unknown as ISavePartSizesTestHarness);

		const sizes = JSON.parse(stored['workbench.sessions.partSizes']);
		assert.deepStrictEqual({
			editor: sizes.editor,
			sessions: sizes.sessions,
			auxiliaryBar: sizes.auxiliaryBar,
		}, {
			editor: 864,
			sessions: 618,
			auxiliaryBar: 300,
		});
	});

	test('_savePartSizes keeps detail width and height independent of editor width', () => {
		let saved: object | undefined;
		const host = Object.assign(createHost({
			single: true, editorWidth: 1400, sessionsWidth: 1400,
			partVisibility: { editor: true, auxiliaryBar: true, panel: true, sidebar: true },
		}), {
			_detailsPosition: 'bottom',
			_dockedAuxiliaryBarHeight: 280,
			_savedPartSizes: { editor: 600, sessions: 620 },
			storageService: { store: (_key: string, value: string) => { saved = JSON.parse(value); } },
		});
		savePartSizes.call(host as unknown as ISavePartSizesTestHarness);
		assert.deepStrictEqual(saved, { editor: 1400, sessions: 1400, sidebar: 280, auxiliaryBar: 300, auxiliaryBarHeight: 280, panel: 300 });
	});

	for (const position of ['top', 'bottom'] as const) {
		test(`${position} layout captures the latest editor-only width before closing and preserves valid widths after a squeeze`, () => {
			const persisted = [900, 200].map(editorWidth => {
				let saved: { editor?: number } | undefined;
				const host = Object.assign(createHost({
					single: true, editorWidth, partVisibility: { editor: true, auxiliaryBar: false },
				}), {
					_detailsPosition: position,
					_savedPartSizes: { editor: 600 },
					storageService: { store: (_key: string, value: string) => { saved = JSON.parse(value); } },
				});
				Object.assign(host.workbenchGrid, { getViewCachedVisibleSize: (view: object) => host.workbenchGrid.getViewSize(view).width });
				host.setEditorHidden(true);
				savePartSizes.call(host as unknown as ISavePartSizesTestHarness);
				return saved?.editor;
			});
			assert.deepStrictEqual(persisted, [900, 600]);
		});
	}

	test('_savePartSizes preserves the last valid editor width after the detail-only node closes (desktop)', () => {
		// The cached detail-only node width must not replace the last valid Editor-content width.
		const stored: Record<string, string> = {};
		const editorView = {}, sessionsView = {}, sideBarView = {}, auxView = {}, panelView = {};
		const viewSizes = new Map<object, IViewSize>([
			[editorView, { width: 300, height: 700 }],
			[sessionsView, { width: 1182, height: 700 }],
			[sideBarView, { width: 300, height: 700 }],
			[panelView, { width: 1000, height: 200 }],
		]);
		const host = {
			editorPartView: editorView,
			sessionsPartView: sessionsView,
			sideBarPartView: sideBarView,
			auxiliaryBarPartView: auxView,
			panelPartView: panelView,
			partVisibility: { sidebar: true, auxiliaryBar: false, editor: false, panel: false, sessions: true },
			_savedPartSizes: { editor: 520 },
			_dockedAuxiliaryBarWidth: 300,
			_memento: new DockedEditorSizeMemento(),
			logService: undefined,
			workbenchGrid: {
				getViewSize: (view: object) => {
					const size = viewSizes.get(view);
					if (!size) { throw new Error('View not found'); }
					return size;
				},
				getViewCachedVisibleSize: (view: object) => {
					if (view === auxView) { throw new Error('View not found'); }
					return viewSizes.get(view)?.width;
				},
			},
			storageService: { store: (key: string, value: string) => { stored[key] = value; } },
		};
		Object.setPrototypeOf(host, DesktopWorkbench.prototype);

		savePartSizes.call(host as unknown as ISavePartSizesTestHarness);

		const sizes = JSON.parse(stored['workbench.sessions.partSizes']);
		assert.strictEqual(sizes.editor, 520);
	});

	test('_savePartSizes uses the cached hidden Editor width in the base layout', () => {
		const stored: Record<string, string> = {};
		const editorView = {}, sessionsView = {}, sideBarView = {}, auxView = {}, panelView = {};
		const viewSizes = new Map<object, IViewSize>([
			[editorView, { width: 850, height: 700 }],
			[sessionsView, { width: 632, height: 700 }],
			[sideBarView, { width: 300, height: 700 }],
			[auxView, { width: 300, height: 700 }],
			[panelView, { width: 1000, height: 200 }],
		]);
		const host = {
			editorPartView: editorView,
			sessionsPartView: sessionsView,
			sideBarPartView: sideBarView,
			auxiliaryBarPartView: auxView,
			panelPartView: panelView,
			partVisibility: { sidebar: true, auxiliaryBar: false, editor: false, panel: false, sessions: true },
			_savedPartSizes: { editor: 520 },
			_dockedAuxiliaryBarWidth: 0,
			_memento: new DockedEditorSizeMemento(),
			logService: undefined,
			workbenchGrid: {
				getViewSize: (view: object) => viewSizes.get(view) ?? { width: 0, height: 0 },
				getViewCachedVisibleSize: (view: object) => viewSizes.get(view)?.width,
			},
			storageService: { store: (key: string, value: string) => { stored[key] = value; } },
		};
		Object.setPrototypeOf(host, Workbench.prototype);

		savePartSizes.call(host as unknown as ISavePartSizesTestHarness);

		const sizes = JSON.parse(stored['workbench.sessions.partSizes']);
		assert.strictEqual(sizes.editor, 850);
	});


	test('showing docked detail with hidden editor restores the preferred detail width instead of cached node width', () => {
		const host = createHost({ single: true, editorWidth: 640, dockedWidth: 300, partVisibility: { editor: false, auxiliaryBar: false } });

		setAuxiliaryBarHidden.call(host, false);

		assert.deepStrictEqual({
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			editorVisible: host.partVisibility.editor,
			resizes: host.resizes,
			visibilityChanges: host.visibilityChanges,
			events: host.events,
			layoutCount: host.counts.layout,
		}, {
			auxiliaryBarVisible: true,
			editorVisible: false,
			resizes: [{ width: 300, height: 800 }],
			visibilityChanges: [true],
			events: [{ partId: Parts.AUXILIARYBAR_PART, visible: true }],
			layoutCount: 1,
		});
	});

	test('reapplying a docked width retains the exact user width in a detail-only node', () => {
		const host = createHost({ single: true, dockedWidth: 220, editorWidth: 220, partVisibility: { editor: false, auxiliaryBar: true } });
		const setDockedAuxiliaryBarWidth = DesktopWorkbench.prototype.setDockedAuxiliaryBarWidth as (this: ITestWorkbench, width: number) => void;

		setDockedAuxiliaryBarWidth.call(host, 220);

		assert.deepStrictEqual({
			dockedWidth: host._dockedAuxiliaryBarWidth,
			resizes: host.resizes,
			layoutCount: host.counts.layout,
		}, {
			dockedWidth: 220,
			resizes: [{ width: 220, height: 800 }],
			layoutCount: 1,
		});
	});

	test('persisted editor width excludes the detail only when the detail is visible', () => {
		// The persisted editor width represents editor content; the descriptor adds
		// Details back when reconstructing the shared side-pane node.
		const withDetail = createHost({ single: true, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: true } });
		const editorOnly = createHost({ single: true, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: false } });

		assert.deepStrictEqual({
			withDetail: persistedEditorWidth.call(withDetail, 900),
			editorOnly: persistedEditorWidth.call(editorOnly, 900),
		}, {
			withDetail: 600,
			editorOnly: 900,
		});
	});

	test('left details use horizontal sizing and preserve editor width across visibility changes', () => {
		const host = Object.assign(createHost({ single: true, editorWidth: 900, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: true } }), {
			_detailsPosition: 'left',
			_editorPartContainer: { clientWidth: 900, clientHeight: 800 },
		});
		const getSize = Reflect.get(Workbench.prototype, 'getSize') as (this: typeof host, part: Parts) => IViewSize;
		const resize = Reflect.get(Workbench.prototype, 'resizePart') as (this: typeof host, part: Parts, width: number, height: number) => void;
		resize.call(host, Parts.AUXILIARYBAR_PART, 60, 60);
		const resized = getSize.call(host, Parts.AUXILIARYBAR_PART);
		const persisted = persistedEditorWidth.call(host, 900);
		host.setEditorHidden(true);
		const hidden = host.workbenchGrid.getViewSize(host.editorPartView).width;
		host.setEditorHidden(false);
		assert.deepStrictEqual({ resized, persisted, hidden, restored: host.workbenchGrid.getViewSize(host.editorPartView).width }, {
			resized: { width: 360, height: 800 }, persisted: 540, hidden: 360, restored: 900,
		});
	});

	test('does not re-apply the even split on later editor reveals', () => {
		const host = createHost({ sessionsWidth: 1000, hasAppliedInitialEditorSplit: true });

		setEditorHidden.call(host, false);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			visibilityChanges: host.visibilityChanges,
			resizes: host.resizes,
		}, {
			editorVisible: true,
			visibilityChanges: [true],
			resizes: [],
		});
	});

	test('clamps the even editor split to a minimum width', () => {
		const host = createHost({ sessionsWidth: 400, windowWidth: 400 });

		setEditorHidden.call(host, false);

		assert.deepStrictEqual(host.resizes, [{ width: 300, height: 800 }]);
	});

	test('relayouts the docked detail panel when the editor visibility changes', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, hasAppliedInitialEditorSplit: true });

		setEditorHidden.call(host, false);
		setEditorHidden.call(host, true);

		assert.deepStrictEqual({
			layoutCount: host.counts.layout,
			visibilityChanges: host.visibilityChanges,
		}, {
			layoutCount: 2,
			visibilityChanges: [true, true],
		});
	});

	test('fires editor visibility changes when docked editor content is hidden or shown', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, hasAppliedInitialEditorSplit: true, partVisibility: { editor: true, auxiliaryBar: true } });

		setEditorHidden.call(host, true);
		setEditorHidden.call(host, false);

		assert.deepStrictEqual(host.events, [
			{ partId: Parts.EDITOR_PART, visible: false },
			{ partId: Parts.EDITOR_PART, visible: true },
		]);
	});

	test('maps a native sash-drag collapse of the detail-only node onto hiding the auxiliary bar, like the sessions list', () => {
		const host = createHost({ single: true, partVisibility: { editor: false, auxiliaryBar: true } });

		onEditorPartGridVisibilityChange.call(host, false);

		assert.deepStrictEqual({
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			events: host.events,
		}, {
			auxiliaryBarVisible: false,
			events: [{ partId: Parts.AUXILIARYBAR_PART, visible: false, source: 'resize' }],
		});
	});

	test('reveals the detail-only panel again when the collapsed node is dragged back open', () => {
		const host = createHost({ single: true, partVisibility: { editor: false, auxiliaryBar: true } });

		onEditorPartGridVisibilityChange.call(host, false);
		onEditorPartGridVisibilityChange.call(host, true);

		assert.deepStrictEqual({
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			events: host.events,
		}, {
			auxiliaryBarVisible: true,
			events: [
				{ partId: Parts.AUXILIARYBAR_PART, visible: false, source: 'resize' },
				{ partId: Parts.AUXILIARYBAR_PART, visible: true, source: 'resize' },
			],
		});
	});

	test('ignores the shared node grid visibility while editor content is visible', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: true } });

		onEditorPartGridVisibilityChange.call(host, false);

		assert.deepStrictEqual({ auxiliaryBarVisible: host.partVisibility.auxiliaryBar, events: host.events }, { auxiliaryBarVisible: true, events: [] });
	});

	test('fires onDidRevealSidePane only when the side pane transitions from fully hidden to visible', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, partVisibility: { editor: false, auxiliaryBar: false } });
		const counts: number[] = [];

		// From fully closed, revealing the editor fires the reveal.
		setEditorHidden.call(host, false);
		counts.push(host.sidePaneReveals.length);
		// The aux bar then also showing does NOT fire again — the pane is already visible.
		setAuxiliaryBarHidden.call(host, false);
		counts.push(host.sidePaneReveals.length);
		// Fully close the pane (hide the aux first while the editor is still visible, then
		// the editor) so it reaches the fully-hidden state without an auto-reveal.
		setAuxiliaryBarHidden.call(host, true);
		setEditorHidden.call(host, true);
		counts.push(host.sidePaneReveals.length);
		// Revealing again from fully hidden fires a second time.
		setEditorHidden.call(host, false);
		counts.push(host.sidePaneReveals.length);

		assert.deepStrictEqual(counts, [1, 1, 1, 2]);
	});

	test('fires onDidRevealSidePane once in the base layout when the side pane becomes visible', () => {
		const host = createHost({ sessionsWidth: 1000, partVisibility: { editor: false, auxiliaryBar: false } });

		setAuxiliaryBarHidden.call(host, false);
		setEditorHidden.call(host, false);

		assert.strictEqual(host.sidePaneReveals.length, 1);
	});

	test('shrinks the docked editor node to the detail width when hiding the editor', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, hasAppliedInitialEditorSplit: true, dockedWidth: 320, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } });

		setEditorHidden.call(host, true);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			visibilityChanges: host.visibilityChanges,
			resizes: host.resizes,
		}, {
			editorVisible: false,
			visibilityChanges: [true],
			resizes: [{ width: 320, height: 800 }],
		});
	});

	test('retains the exact dragged detail width when hiding Editor', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, hasAppliedInitialEditorSplit: true, dockedWidth: 220, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } });

		setEditorHidden.call(host, true);

		assert.deepStrictEqual(host.resizes, [{ width: 220, height: 800 }]);
	});

	// --- [Scenario 5] editor auto-reveal on open ---------------------------

	interface IWillOpenTestHarness {
		_editorPartAutoVisibilitySuppressionCount: number;
		readonly _isEditorPartAutoVisibilitySuppressed: boolean;
		partVisibility: { editor: boolean; auxiliaryBar: boolean };
		editorGroupService: { mainPart: { groups: { id: number }[] } };
		isRestored(): boolean;
		isAuxiliaryBarFloating(): boolean;
		setEditorHidden(hidden: boolean, explicit?: boolean): void;
		restoreAttachedEditorMaximizedState(): void;
	}

	function createWillOpenHarness(overrides?: Partial<IWillOpenTestHarness>): { harness: IWillOpenTestHarness; setEditorHiddenCalls: { hidden: boolean; explicit?: boolean }[] } {
		const setEditorHiddenCalls: { hidden: boolean; explicit?: boolean }[] = [];
		const harness: IWillOpenTestHarness = {
			_editorPartAutoVisibilitySuppressionCount: 0,
			get _isEditorPartAutoVisibilitySuppressed() { return this._editorPartAutoVisibilitySuppressionCount > 0; },
			partVisibility: { editor: false, auxiliaryBar: false },
			editorGroupService: { mainPart: { groups: [{ id: 1 }] } },
			isRestored: () => true,
			isAuxiliaryBarFloating: () => false,
			setEditorHidden: (hidden, explicit) => setEditorHiddenCalls.push({ hidden, explicit }),
			restoreAttachedEditorMaximizedState: () => { },
			...overrides,
		};
		return { harness, setEditorHiddenCalls };
	}

	test('[Scenario 5] base revealEditorOnOpen reveals a hidden editor on open', () => {
		const { harness, setEditorHiddenCalls } = createWillOpenHarness({ partVisibility: { editor: false, auxiliaryBar: true } });

		revealEditorOnOpen.call(harness, { groupId: 1, editor: { typeId: 'workbench.editors.files.fileEditorInput' } });

		assert.deepStrictEqual(setEditorHiddenCalls, [{ hidden: false, explicit: true }]);
	});

	test('[Scenario 5] base revealEditorOnOpen does not reveal when the open targets a non-main-part group', () => {
		const { harness, setEditorHiddenCalls } = createWillOpenHarness();

		revealEditorOnOpen.call(harness, { groupId: 99, editor: { typeId: 'workbench.editors.files.fileEditorInput' } });

		assert.deepStrictEqual(setEditorHiddenCalls, []);
	});

	test('[Scenario 5] base revealEditorOnOpen does not reveal while editor-part auto-visibility is suppressed', () => {
		const { harness, setEditorHiddenCalls } = createWillOpenHarness({ _editorPartAutoVisibilitySuppressionCount: 1 });

		revealEditorOnOpen.call(harness, { groupId: 1, editor: { typeId: 'workbench.editors.files.fileEditorInput' } });

		assert.deepStrictEqual(setEditorHiddenCalls, []);
	});

	test('docked editors are excluded from the editor limit (prevents managed-tab open/close loop)', () => {
		// The managed Changes/Files tabs are pinned but not sticky, so a per-group
		// editor limit of 1 would otherwise evict them and the managed-tab
		// reconciliation would reopen them, hanging the renderer. Docked inputs opt
		// out of the limit so they are never auto-closed.
		const dockedEditor = store.add(new TestDockedEditorInput());

		assert.strictEqual(dockedEditor.hasCapability(EditorInputCapabilities.ExcludeFromEditorLimit), true);
	});

	test('[Scenario 5] desktop does not reveal a docked editor while the detail panel is open and the editor is closed', () => {
		// Re-activating a docked-detail editor (closing a neighbouring tab, or
		// clicking the tab) while the detail panel already shows its content must
		// not reveal the closed editor area.
		const dockedEditor = store.add(new TestDockedEditorInput());
		const { harness, setEditorHiddenCalls } = createWillOpenHarness({ partVisibility: { editor: false, auxiliaryBar: true } });

		revealEditorOnOpenDesktop.call(harness, { groupId: 1, editor: dockedEditor });
		assert.deepStrictEqual(setEditorHiddenCalls, []);
	});

	test('[Scenario 5] desktop reveals a docked editor when the detail panel is closed', () => {
		// With the whole side pane closed (detail panel hidden), opening a docked
		// editor must reveal the editor area so its content becomes visible.
		const dockedEditor = store.add(new TestDockedEditorInput());
		const { harness, setEditorHiddenCalls } = createWillOpenHarness({ partVisibility: { editor: false, auxiliaryBar: false } });

		revealEditorOnOpenDesktop.call(harness, { groupId: 1, editor: dockedEditor });
		assert.deepStrictEqual(setEditorHiddenCalls, [{ hidden: false, explicit: true }]);
	});

	test('[Scenario 5] desktop reveals a non-docked editor even while the detail panel is open', () => {
		const { harness, setEditorHiddenCalls } = createWillOpenHarness({ partVisibility: { editor: false, auxiliaryBar: true } });

		revealEditorOnOpenDesktop.call(harness, { groupId: 1, editor: { typeId: 'workbench.editors.files.fileEditorInput' } });

		assert.deepStrictEqual(setEditorHiddenCalls, [{ hidden: false, explicit: true }]);
	});

	test('part navigation reveals floating details before focusing their composite', () => {
		const calls: string[] = [];
		const host = {
			_prepareAuxiliaryBarFocus: () => calls.push('reveal'),
			paneCompositeService: { getActivePaneComposite: () => ({ focus: () => calls.push('focus') }) },
		};
		const focus = Reflect.get(Workbench.prototype, 'focusPart') as (this: typeof host, part: Parts) => void;
		focus.call(host, Parts.AUXILIARYBAR_PART);
		assert.deepStrictEqual(calls, ['reveal', 'focus']);
	});

	test('only item opens originating in floating details notify the preview controller', () => {
		const root = append(mainWindow.document.body, $('div'));
		store.add(toDisposable(() => root.remove()));
		const details = append(root, $('div'));
		const tree = append(details, $('button'));
		const outside = append(root, $('button'));
		const calls: number[] = [];
		const part = {
			groups: [{ id: 1 }],
			auxiliaryBar: { getContainer: () => details },
			handleEditorOpeningFromDetails: () => calls.push(1),
		};
		const { harness } = createWillOpenHarness({
			partVisibility: { editor: true, auxiliaryBar: true },
			isAuxiliaryBarFloating: () => true,
			editorGroupService: { mainPart: part },
		});
		const editor = { typeId: 'workbench.editors.files.fileEditorInput' };
		tree.focus();
		revealEditorOnOpenDesktop.call(harness, { groupId: 99, editor });
		harness._editorPartAutoVisibilitySuppressionCount = 1;
		revealEditorOnOpenDesktop.call(harness, { groupId: 1, editor });
		harness._editorPartAutoVisibilitySuppressionCount = 0;
		revealEditorOnOpenDesktop.call(harness, { groupId: 1, editor: store.add(new TestDockedEditorInput()) });
		revealEditorOnOpenDesktop.call(harness, { groupId: 1, editor });
		outside.focus();
		revealEditorOnOpenDesktop.call(harness, { groupId: 1, editor });
		assert.deepStrictEqual(calls, [1, 1]);
	});

	test('[reload] desktop does not reveal Editor for restored tabs before workbench restore completes', () => {
		const { harness, setEditorHiddenCalls } = createWillOpenHarness({
			partVisibility: { editor: false, auxiliaryBar: true },
			isRestored: () => false,
		});

		revealEditorOnOpenDesktop.call(harness, { groupId: 1, editor: { typeId: 'workbench.editors.files.fileEditorInput' } });

		assert.deepStrictEqual(setEditorHiddenCalls, []);
	});

	test('restores the docked editor node size when showing after hide', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, hasAppliedInitialEditorSplit: true, dockedWidth: 320, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } });

		setEditorHidden.call(host, true);
		setEditorHidden.call(host, false);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			visibilityChanges: host.visibilityChanges,
			resizes: host.resizes,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			editorVisible: true,
			visibilityChanges: [true, true],
			resizes: [
				{ width: 320, height: 800 },
				{ width: 900, height: 800 },
			],
			snapshot: undefined,
		});
	});

	test('preserves side pane width when hiding editor before details and restoring both', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, hasAppliedInitialEditorSplit: true, dockedWidth: 300, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } });
		host._editorPartAutoVisibilitySuppressionCount++;

		setEditorHidden.call(host, true);
		setAuxiliaryBarHidden.call(host, true);
		setAuxiliaryBarHidden.call(host, false);
		setEditorHidden.call(host, false);

		assert.deepStrictEqual({
			persistedEditorWidth: host._savedPartSizes.editor,
			resizes: host.resizes,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			persistedEditorWidth: 600,
			resizes: [
				{ width: 300, height: 800 },
				{ width: 300, height: 800 },
				{ width: 900, height: 800 },
			],
			snapshot: undefined,
		});
	});

	test('hideSidePane hides Editor before Details and preserves the editor width', () => {
		const host = createHost({ single: true, dockedWidth: 300, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } });

		hideSidePane.call(host);

		assert.deepStrictEqual({
			visibility: {
				editor: host.partVisibility.editor,
				auxiliaryBar: host.partVisibility.auxiliaryBar,
			},
			hideOrder: host.events.filter(event => !event.visible).map(event => event.partId),
			persistedEditorWidth: host._savedPartSizes.editor,
		}, {
			visibility: {
				editor: false,
				auxiliaryBar: false,
			},
			hideOrder: [Parts.EDITOR_PART, Parts.AUXILIARYBAR_PART],
			persistedEditorWidth: 600,
		});
	});

	test('suppresses docked editor reveal sync while hiding the editor', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, hasAppliedInitialEditorSplit: true, dockedWidth: 320, editorWidth: 900, partVisibility: { editor: true, auxiliaryBar: true } });
		// Any grid mutation re-enters reveal-sync; it must be a no-op while suspended.
		const grid = (host as unknown as { workbenchGrid: { setViewVisible(view: object, visible: boolean): void } }).workbenchGrid;
		const setViewVisible = grid.setViewVisible;
		grid.setViewVisible = (view, visible) => {
			setViewVisible(view, visible);
			onEditorNodeResized.call(host, 900);
		};

		setEditorHidden.call(host, true);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			resizes: host.resizes,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			editorVisible: false,
			events: [{ partId: Parts.EDITOR_PART, visible: false }],
			resizes: [{ width: 320, height: 800 }],
			snapshot: { width: 900, height: 800 },
		});
	});

	test('reset width survives whole-pane close, New Session Files-only, and file open', () => {
		const host = createHost({
			single: true,
			dockedWidth: 300,
			editorWidth: 908,
			partVisibility: { editor: true, auxiliaryBar: true }
		});

		hideSidePane.call(host);
		toggleSidePane.call(host);

		host._editorPartAutoVisibilitySuppressionCount++;
		setEditorHidden.call(host, true);
		host._editorPartAutoVisibilitySuppressionCount--;
		const filesOnlyWidth = host.workbenchGrid.getViewSize(host.editorPartView).width;

		setEditorHidden.call(host, false);

		assert.deepStrictEqual({
			persistedEditorWidth: host._savedPartSizes.editor,
			filesOnlyWidth,
			fileOpenWidth: host.workbenchGrid.getViewSize(host.editorPartView).width,
			editorVisible: host.partVisibility.editor,
			detailsVisible: host.partVisibility.auxiliaryBar,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			persistedEditorWidth: 608,
			filesOnlyWidth: 300,
			fileOpenWidth: 908,
			editorVisible: true,
			detailsVisible: true,
			snapshot: undefined,
		});
	});

	test('Existing Editor-only width survives repeated New Session Files-only transitions', () => {
		const host = createHost({
			single: true,
			sessionsWidth: 754,
			editorWidth: 758,
			dockedWidth: 300,
			hasAppliedInitialEditorSplit: true,
			partVisibility: { editor: true, auxiliaryBar: false }
		});
		const existingWidths: number[] = [];

		for (let i = 0; i < 2; i++) {
			hideSidePane.call(host);
			toggleSidePane.call(host);
			setAuxiliaryBarHidden.call(host, false);

			host._editorPartAutoVisibilitySuppressionCount++;
			setEditorHidden.call(host, true);
			host._editorPartAutoVisibilitySuppressionCount--;

			host._editorPartAutoVisibilitySuppressionCount++;
			setAuxiliaryBarHidden.call(host, true);
			setEditorHidden.call(host, false);
			host._editorPartAutoVisibilitySuppressionCount--;

			existingWidths.push(host.workbenchGrid.getViewSize(host.editorPartView).width);
		}

		assert.deepStrictEqual({
			existingWidths,
			editorVisible: host.partVisibility.editor,
			detailsVisible: host.partVisibility.auxiliaryBar,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			existingWidths: [758, 758],
			editorVisible: true,
			detailsVisible: false,
			snapshot: undefined,
		});
	});

	test('restores the remembered global editor width on reveal instead of the default split (cross-session)', () => {
		// Session A had the side pane at a user-chosen width; another session closed the
		// whole pane. Part sizes are workbench-global, so switching back must restore that
		// width, not reset to the equal split. The width is remembered in `_savedPartSizes`.
		const host = createHost({ single: true, sessionsWidth: 1000, windowWidth: 1000, hasAppliedInitialEditorSplit: true, dockedWidth: 300, editorWidth: 520, partVisibility: { editor: true, auxiliaryBar: false } });

		// Close the whole side pane (aux already hidden) — this captures 520 as the
		// remembered global width and collapses the node.
		setEditorHidden.call(host, true);
		const rememberedWidth = host._savedPartSizes.editor;
		const resizesBeforeReveal = host.resizes.length;

		// Reveal (switch back): restores the remembered 520, not the equal split (500).
		setEditorHidden.call(host, false);
		const revealResizes = host.resizes.slice(resizesBeforeReveal);

		assert.deepStrictEqual({
			rememberedWidth,
			editorVisible: host.partVisibility.editor,
			revealResizes,
		}, {
			rememberedWidth: 520,
			editorVisible: true,
			revealResizes: [{ width: 520, height: 800 }],
		});
	});

	test('desktop editor part delegates sash reset width to the layout service', () => {
		const preferredWidthGetter = Object.getOwnPropertyDescriptor(DesktopMainEditorPart.prototype, 'preferredWidth')!.get!;
		const preferredWidth = preferredWidthGetter.call({ agentWorkbenchLayoutService: { getPreferredEditorPartWidth: () => 850 } });

		assert.strictEqual(preferredWidth, 850);
	});

	test('desktop sash reset balances Sessions and editor content after reserving Details', () => {
		const medium = createHost({ single: true, sessionsWidth: 700, editorWidth: 700, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: true } });
		const wide = createHost({ single: true, sessionsWidth: 900, editorWidth: 700, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: true } });
		const wideDetails = createHost({ single: true, sessionsWidth: 750, editorWidth: 750, dockedWidth: 600, partVisibility: { editor: true, auxiliaryBar: true } });
		const constrained = createHost({ single: true, sessionsWidth: 350, editorWidth: 350, dockedWidth: 600, partVisibility: { editor: true, auxiliaryBar: true } });
		const tooNarrow = createHost({ single: true, sessionsWidth: 250, editorWidth: 250, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: true } });
		const comfortableEditor = createHost({ single: true, sessionsWidth: 500, editorWidth: 900, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: true } });
		const detailsHidden = createHost({ single: true, sessionsWidth: 700, editorWidth: 700, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: false } });
		const editorHidden = createHost({ single: true, sessionsWidth: 1100, editorWidth: 300, dockedWidth: 420, partVisibility: { editor: false, auxiliaryBar: true } });

		assert.deepStrictEqual({
			medium: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(medium),
			wide: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(wide),
			wideDetails: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(wideDetails),
			constrained: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(constrained),
			tooNarrow: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(tooNarrow),
			comfortableEditor: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(comfortableEditor),
			detailsHidden: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(detailsHidden),
			editorHidden: DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(editorHidden),
		}, {
			medium: 850,
			wide: 950,
			wideDetails: 1050,
			constrained: 650,
			tooNarrow: 400,
			comfortableEditor: 850,
			detailsHidden: undefined,
			editorHidden: DockedAuxiliaryBarController.DEFAULT_WIDTH,
		});
	});

	test('closing Details after a balanced sash reset leaves the side-pane boundary unchanged', () => {
		const host = createHost({ single: true, sessionsWidth: 560, editorWidth: 840, dockedWidth: 280, partVisibility: { editor: true, auxiliaryBar: true } });

		const resetWidth = DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(host);
		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual({
			resetWidth,
			resizes: host.resizes,
		}, {
			resetWidth: 840,
			resizes: [],
		});
	});

	test('hiding Details after a balanced reset leaves a later sash resize unchanged', () => {
		const host = createHost({ single: true, sessionsWidth: 560, editorWidth: 840, dockedWidth: 280, partVisibility: { editor: true, auxiliaryBar: true } });
		DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(host);
		host.workbenchGrid.resizeView(host.sessionsPartView, { width: 800, height: 800 });
		host.workbenchGrid.resizeView(host.editorPartView, { width: 1200, height: 800 });
		host.resizes.length = 0;

		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual(host.resizes, []);
	});

	test('manual sash resize does not make hiding Details move the side-pane boundary', () => {
		const host = createHost({ single: true, sessionsWidth: 560, editorWidth: 840, dockedWidth: 280, partVisibility: { editor: true, auxiliaryBar: true } });
		DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(host);
		host.workbenchGrid.resizeView(host.sessionsPartView, { width: 700, height: 800 });
		host.workbenchGrid.resizeView(host.editorPartView, { width: 700, height: 800 });
		host.resizes.length = 0;

		onEditorNodeResized.call(host, 700);
		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual(host.resizes, []);
	});

	for (const [previous, viewport, maximized, layoutScope] of [['desktop', 'desktop', true, 'chat'], ['desktop', 'phone', false, 'chat'], ['desktop', 'phone', true, 'session-shared'], ['desktop', 'phone', true, 'chat'], ['phone', 'phone', true, 'chat']] as const) {
		const keepsEditorHidden = previous === 'desktop' && viewport === 'phone' && maximized && layoutScope === 'chat';
		test(`hiding Details of a Details-only side pane ${previous === viewport ? `in the ${viewport} layout` : 'as the phone layout starts'} ${maximized ? `while a pane is maximized in ${layoutScope} ` : ''}${keepsEditorHidden ? 'keeps the Editor hidden' : 'reveals the Editor'}`, () => {
			const host = createHost({ single: true, partVisibility: { editor: false, auxiliaryBar: true } });
			Object.assign(host, {
				_previousViewportClass: previous,
				layoutPolicy: { viewportClass: { get: () => viewport } },
				sessionsPartService: { isPaneMaximized: constObservable(maximized) },
				chatLayoutPresentation: { configured: layoutScope },
			});

			setAuxiliaryBarHidden.call(host, true);

			assert.deepStrictEqual({ editor: host.partVisibility.editor, auxiliaryBar: host.partVisibility.auxiliaryBar }, { editor: !keepsEditorHidden, auxiliaryBar: false });
		});
	}

	test('hiding Details after Editor restores the captured side-pane width', () => {
		const host = createHost({ single: true, sessionsWidth: 560, editorWidth: 840, dockedWidth: 280, partVisibility: { editor: true, auxiliaryBar: true } });
		DesktopWorkbench.prototype.getPreferredEditorPartWidth.call(host);

		setEditorHidden.call(host, true, true);
		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual(host.resizes, [
			{ width: 280, height: 800 },
			{ width: 840, height: 800 },
		]);
	});

	test('desktop editor part is a snap view only while editor content is hidden (docked detail-only)', () => {
		const snapGetter = Object.getOwnPropertyDescriptor(DesktopMainEditorPart.prototype, 'snap')!.get!;
		const call = (editorVisible: boolean) => snapGetter.call({ agentWorkbenchLayoutService: { isVisible: () => editorVisible } });

		assert.deepStrictEqual({ editorHidden: call(false), editorVisible: call(true) }, { editorHidden: true, editorVisible: false });
	});

	test('desktop editor part minimumWidth matches the sessions-list minimum while editor content is hidden (docked detail-only)', () => {
		const minimumWidthGetter = Object.getOwnPropertyDescriptor(DesktopMainEditorPart.prototype, 'minimumWidth')!.get!;
		const minimumWidth = minimumWidthGetter.call({ agentWorkbenchLayoutService: { isVisible: () => false } });

		assert.strictEqual(minimumWidth, SESSIONS_LIST_MINIMUM_WIDTH);
	});

	test('desktop editor part hosts breadcrumbs in the group header (scoped to the Agents Window)', () => {
		// Breadcrumbs render inside the full-width header row between the tab bar
		// and the editor content only in the desktop Agents Window. The mobile
		// editor part must keep its default (below-tabs) placement.
		const getOptions = Reflect.get(DesktopMainEditorPart.prototype, 'getGroupViewOptions') as () => IEditorGroupViewOptions;
		const options = getOptions.call({});

		assert.deepStrictEqual({
			showHeader: options.showHeader,
			useModernUITabs: options.useModernUITabs,
			headerPrimary: options.menuIds?.headerPrimary,
			headerSecondary: options.menuIds?.headerSecondary,
			headerLayout: options.menuIds?.headerLayout,
		}, {
			showHeader: true,
			useModernUITabs: true,
			headerPrimary: Menus.SessionsEditorHeaderPrimary,
			headerSecondary: Menus.SessionsEditorHeaderSecondary,
			headerLayout: Menus.SessionsEditorHeaderLayout,
		});
	});

	test('desktop reserves the header for the visible docked tabs and spans it only while the group shows the Changes tab', () => {
		const getOptions = Reflect.get(DesktopMainEditorPart.prototype, 'getGroupViewOptions') as () => IEditorGroupViewOptions;
		const store = new DisposableStore();
		try {
			let editorVisible = true;
			// The docked editor that is not the Files tab.
			const changes = store.add(new class extends TestDockedEditorInput {
				override get editorId(): string { return 'test.changesEditor'; }
			}());
			const files = store.add(new EmptyFileEditorInput(undefined, upcastPartial<IWorkbenchLayoutService>({ onDidChangePartVisibility: BaseEvent.None, isVisible: () => true }), upcastPartial<IEditorGroupsService>({ parts: [] })));
			const text = store.add(new class extends EditorInput {
				override get typeId(): string { return 'test.textEditorInput'; }
				override get editorId(): string { return 'test.textEditor'; }
				override get resource(): undefined { return undefined; }
			}());
			const groupContextKeyService = store.add(new MockContextKeyService());
			const shownEditor = ActiveEditorContext.bindTo(groupContextKeyService);
			const transition = DesktopChangesEditorTransitionContext.bindTo(groupContextKeyService);
			const createOptions = (activeGroup: { scopedContextKeyService: MockContextKeyService; editors: EditorInput[] } | undefined) => getOptions.call({
				activeGroup,
				agentWorkbenchLayoutService: {
					isVisible: (part: Parts) => part === Parts.AUXILIARYBAR_PART || part === Parts.EDITOR_PART && editorVisible,
				},
				_showsChangesHeader: Reflect.get(DesktopMainEditorPart.prototype, '_showsChangesHeader'),
			});
			const options = createOptions({ scopedContextKeyService: groupContextKeyService, editors: [changes, files, text] });
			// The group publishes the editor it shows only once opening it completes.
			const header = (activeEditor: EditorInput | undefined, shown: EditorInput | undefined) => {
				if (shown?.editorId) {
					shownEditor.set(shown.editorId);
				} else {
					shownEditor.reset();
				}
				return { reserved: options.reserveHeaderSpace?.(activeEditor), spans: options.headerSpansContentInset?.(activeEditor) };
			};

			const editorShown = {
				changes: header(changes, changes),
				openingChangesFromText: header(changes, text),
				openingTextFromChanges: header(text, changes),
				files: header(files, files),
				text: header(text, text),
			};
			editorVisible = false;
			const editorHidden = {
				changes: header(changes, changes),
				openingChangesFromFiles: header(changes, files),
				files: header(files, files),
			};
			transition.set(true);
			const duringChangesTransition = header(undefined, undefined);
			const beforeActiveGroup = createOptions(undefined).reserveHeaderSpace?.(undefined);

			// Other docked tabs, such as Files, reserve the header only while the editor content is visible, and don't span it.
			assert.deepStrictEqual({ editorShown, editorHidden, duringChangesTransition, beforeActiveGroup }, {
				editorShown: {
					changes: { reserved: true, spans: true },
					openingChangesFromText: { reserved: true, spans: false },
					openingTextFromChanges: { reserved: true, spans: true },
					files: { reserved: true, spans: false },
					text: { reserved: false, spans: false },
				},
				editorHidden: {
					changes: { reserved: true, spans: true },
					openingChangesFromFiles: { reserved: false, spans: false },
					files: { reserved: false, spans: false },
				},
				duringChangesTransition: { reserved: true, spans: true },
				beforeActiveGroup: false,
			});
		} finally {
			store.dispose();
		}
	});

	test('desktop editor part chooses the tab override from the visible composition', () => {
		const getOverride = Reflect.get(DesktopMainEditorPart.prototype, '_getShowTabsOverride') as (
			configuredShowTabs: 'multiple' | 'single' | 'none',
			editorVisible: boolean,
			auxiliaryBarVisible: boolean
		) => 'multiple' | 'single' | undefined;

		assert.deepStrictEqual({
			auxiliaryBarOnlyMultiple: getOverride('multiple', false, true),
			auxiliaryBarOnlySingle: getOverride('single', false, true),
			auxiliaryBarOnlyNone: getOverride('none', false, true),
			editorAndAuxiliaryBarSingle: getOverride('single', true, true),
			editorOnlyNone: getOverride('none', true, false),
			fullyHiddenMultiple: getOverride('multiple', false, false),
		}, {
			auxiliaryBarOnlyMultiple: 'multiple',
			auxiliaryBarOnlySingle: 'multiple',
			auxiliaryBarOnlyNone: 'multiple',
			editorAndAuxiliaryBarSingle: undefined,
			editorOnlyNone: 'single',
			fullyHiddenMultiple: undefined,
		});
	});

	test('desktop editor part tracks effective tab presentation through its content lifecycle', async () => {
		interface ITabsPresentationLifecycleHarness {
			readonly partOptions: IEditorPartOptions;
			readonly onDidChangeEditorPartOptions: BaseEvent<IEditorPartOptionsChangeEvent>;
			readonly agentWorkbenchLayoutService: { readonly mainContainer: HTMLElement; layout(): void };
			readonly _tabsPresentationRelayout: MutableDisposable<IDisposable>;
			_updateTabsOverride(): void;
			_register<T extends IDisposable>(disposable: T): T;
			_registerGroupRelayoutListeners(): never;
		}

		const root = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench'));
		const disposables = new DisposableStore();
		const optionsEmitter = disposables.add(new Emitter<IEditorPartOptionsChangeEvent>());
		const relayout = disposables.add(new MutableDisposable<IDisposable>());
		const originalCreateContentArea = Reflect.get(MainEditorPart.prototype, 'createContentArea');
		const stopAfterTabsLifecycle = new Error('Tabs lifecycle registered');
		let partOptions: IEditorPartOptions = { ...DEFAULT_EDITOR_PART_OPTIONS, showTabs: 'single' };
		let layouts = 0;

		Reflect.set(MainEditorPart.prototype, 'createContentArea', function (this: { element: HTMLElement }, parent: HTMLElement) {
			this.element = parent;
			return parent;
		});
		store.add(toDisposable(() => {
			Reflect.set(MainEditorPart.prototype, 'createContentArea', originalCreateContentArea);
			disposables.dispose();
			root.remove();
		}));
		const editorPart = Object.assign(Object.create(DesktopMainEditorPart.prototype), {
			onDidChangeEditorPartOptions: optionsEmitter.event,
			agentWorkbenchLayoutService: {
				mainContainer: root,
				layout: () => layouts++,
			},
			_tabsPresentationRelayout: relayout,
			_updateTabsOverride: () => { },
			_register<T extends IDisposable>(disposable: T): T {
				return disposables.add(disposable);
			},
			_registerGroupRelayoutListeners(): never {
				throw stopAfterTabsLifecycle;
			},
		}) as ITabsPresentationLifecycleHarness;
		Object.defineProperty(editorPart, 'partOptions', { get: () => partOptions });
		const createContentArea = Reflect.get(DesktopMainEditorPart.prototype, 'createContentArea') as (this: ITabsPresentationLifecycleHarness, parent: HTMLElement) => HTMLElement;
		let thrown: unknown;
		try {
			createContentArea.call(editorPart, root);
		} catch (error) {
			thrown = error;
		}

		const states = [{
			showTabs: partOptions.showTabs,
			multipleTabsClass: root.classList.contains(AGENTS_SIDE_PANE_MULTIPLE_TABS_CLASS),
			layouts,
		}];
		for (const showTabs of ['multiple', 'single'] as const) {
			const oldPartOptions = partOptions;
			partOptions = { ...partOptions, showTabs };
			optionsEmitter.fire({ oldPartOptions, newPartOptions: partOptions });
			await new Promise<void>(resolve => disposables.add(scheduleAtNextAnimationFrame(mainWindow, resolve)));
			states.push({
				showTabs,
				multipleTabsClass: root.classList.contains(AGENTS_SIDE_PANE_MULTIPLE_TABS_CLASS),
				layouts,
			});
		}

		assert.deepStrictEqual({ thrown, states }, {
			thrown: stopAfterTabsLifecycle,
			states: [
				{ showTabs: 'single', multipleTabsClass: false, layouts: 0 },
				{ showTabs: 'multiple', multipleTabsClass: true, layouts: 1 },
				{ showTabs: 'single', multipleTabsClass: false, layouts: 2 },
			],
		});
	});

	test('desktop editor part initializes tabs from restored visibility at content creation', () => {
		interface ITabsOverrideLifecycleHarness {
			configurationService: { getValue(): 'single' };
			agentWorkbenchLayoutService: { isVisible(part: Parts): boolean };
			_enforcedShowTabs: 'multiple' | 'single' | undefined;
			_tabsOverride: { value: IDisposable | undefined };
			enforcePartOptions(options: { showTabs: 'multiple' | 'single' }): IDisposable;
			_updateTabsOverride(): void;
		}

		const updateTabsOverride = Reflect.get(DesktopMainEditorPart.prototype, '_updateTabsOverride') as (this: ITabsOverrideLifecycleHarness) => void;
		const createContentArea = Reflect.get(DesktopMainEditorPart.prototype, 'createContentArea') as (this: ITabsOverrideLifecycleHarness, parent: HTMLElement) => HTMLElement;
		const effectiveModeAtContentCreation = (constructorEditorVisible: boolean, restoredEditorVisible: boolean): 'multiple' | 'single' => {
			let editorVisible = constructorEditorVisible;
			let enforcedShowTabs: 'multiple' | 'single' | undefined;
			const stopBeforeContentCreation = new Error('Tabs initialized');
			const editorPart = Object.assign(Object.create(DesktopMainEditorPart.prototype), {
				configurationService: { getValue: () => 'single' as const },
				agentWorkbenchLayoutService: {
					isVisible: (part: Parts) => part === Parts.EDITOR_PART ? editorVisible : part === Parts.AUXILIARYBAR_PART,
				},
				_enforcedShowTabs: undefined,
				_tabsOverride: { value: undefined },
				enforcePartOptions: (options: { showTabs: 'multiple' | 'single' }) => {
					enforcedShowTabs = options.showTabs;
					return { dispose: () => { } };
				},
				_updateTabsOverride() {
					updateTabsOverride.call(this);
					throw stopBeforeContentCreation;
				},
			}) as ITabsOverrideLifecycleHarness;

			editorVisible = restoredEditorVisible;
			let thrown: unknown;
			try {
				createContentArea.call(editorPart, mainWindow.document.createElement('div'));
			} catch (error) {
				thrown = error;
			}
			assert.strictEqual(thrown, stopBeforeContentCreation);
			return enforcedShowTabs ?? 'single';
		};

		assert.deepStrictEqual({
			restoredEditorVisible: effectiveModeAtContentCreation(false, true),
			restoredDetailsOnly: effectiveModeAtContentCreation(true, false),
		}, {
			restoredEditorVisible: 'single',
			restoredDetailsOnly: 'multiple',
		});
	});

	test('desktop editor part rejects editor group creation and multi-group layouts', () => {
		const group = {};
		const addGroup = Reflect.get(DesktopMainEditorPart.prototype, 'addGroup') as (location: object, direction: GroupDirection) => object;
		const applyLayout = Reflect.get(DesktopMainEditorPart.prototype, 'applyLayout') as (layout: { orientation: GroupOrientation; groups: object[] }) => void;

		assert.deepStrictEqual({
			addGroupResult: addGroup.call({ assertGroupView: () => group }, group, GroupDirection.RIGHT),
			multiGroupLayoutRejected: (() => {
				applyLayout.call({}, { orientation: GroupOrientation.HORIZONTAL, groups: [{}, {}] });
				return true;
			})(),
		}, {
			addGroupResult: group,
			multiGroupLayoutRejected: true,
		});
	});

	test('desktop editor parts reject cross-part group moves and copies', () => {
		const mainPart = Object.create(DesktopMainEditorPart.prototype) as DesktopMainEditorPart;
		const auxiliaryPart = {};
		const mainGroup = {};
		const auxiliaryGroup = {};
		const involvesDesktopMainPart = Reflect.get(EditorParts.prototype, 'involvesDesktopMainPart') as (group: object, location: object) => boolean;
		const host = {
			mainPart,
			getPart: (group: object) => group === mainGroup ? mainPart : auxiliaryPart,
			resolveGroup: (group: object) => group,
			involvesDesktopMainPart,
		};
		const moveGroup = Reflect.get(EditorParts.prototype, 'moveGroup') as (group: object, location: object, direction: GroupDirection) => object;
		const copyGroup = Reflect.get(EditorParts.prototype, 'copyGroup') as (group: object, location: object, direction: GroupDirection) => object;

		assert.deepStrictEqual({
			moveFromMain: moveGroup.call(host, mainGroup, auxiliaryGroup, GroupDirection.RIGHT),
			moveToMain: moveGroup.call(host, auxiliaryGroup, mainGroup, GroupDirection.RIGHT),
			copyFromMain: copyGroup.call(host, mainGroup, auxiliaryGroup, GroupDirection.RIGHT),
			copyToMain: copyGroup.call(host, auxiliaryGroup, mainGroup, GroupDirection.RIGHT),
		}, {
			moveFromMain: mainGroup,
			moveToMain: auxiliaryGroup,
			copyFromMain: mainGroup,
			copyToMain: auxiliaryGroup,
		});
	});

	test('desktop editor retains restored editors when collapsing restored groups', () => {
		const firstEditor = { id: 'first' };
		const secondEditor = { id: 'second' };
		const activeGroup = { editors: [secondEditor], activeEditor: secondEditor };
		const sourceGroup = { editors: [firstEditor], activeEditor: firstEditor };
		const host = {
			count: 2,
			activeGroup,
			groups: [sourceGroup, activeGroup],
			mergeAllGroups(target: typeof activeGroup) {
				target.editors.unshift(...sourceGroup.editors);
				this.groups = [target];
				this.count = 1;
			},
		};
		const ensureSingleEditorGroup = Reflect.get(DesktopMainEditorPart.prototype, '_ensureSingleEditorGroup') as () => void;

		ensureSingleEditorGroup.call(host);

		assert.deepStrictEqual({
			groupCount: host.count,
			editors: host.activeGroup.editors.map(editor => editor.id),
			activeEditor: host.activeGroup.activeEditor.id,
		}, {
			groupCount: 1,
			editors: ['first', 'second'],
			activeEditor: 'second',
		});
	});

	function createDesktopGridHost(options: IHostOptions & { detailsPosition: 'right' | 'bottom'; savedEditorWidth?: number; savedPartSizes?: { sidebar?: number; auxiliaryBar?: number; editor?: number; sessions?: number; panel?: number } }) {
		const windowWidth = options.windowWidth ?? 900;
		const host = Object.assign(createHost({
			...options,
			single: true,
			windowWidth,
			partVisibility: { sidebar: false, editor: false, auxiliaryBar: false, ...options.partVisibility },
		}), {
			_detailsPosition: options.detailsPosition,
			_panelAlignment: 'justify' as PanelAlignment,
			_savedPartSizes: options.savedPartSizes ?? { editor: options.savedEditorWidth },
			isModernUICompact: () => true,
			layoutPolicy: {
				getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 300, panelSize: 250 }),
				viewportClass: { get: () => 'desktop' },
			},
			titleBarPartView: { minimumHeight: 30 },
		});
		const views = new Map<Parts, TestPartView>();
		const grid = store.add(SerializableGrid.deserialize<ISerializableView>(createDesktopGridDescriptor.call(host, windowWidth, 800), {
			fromJSON: ({ type }: { type: Parts }) => {
				const view = store.add(new TestPartView(type));
				views.set(type, view);
				return view;
			},
		}, { proportionalLayout: false }));
		grid.layout(windowWidth, 800);
		const editor = views.get(Parts.EDITOR_PART)!;
		const sessions = views.get(Parts.SESSIONS_PART)!;
		const sideBar = views.get(Parts.SIDEBAR_PART)!;
		const panel = views.get(Parts.PANEL_PART)!;
		Object.assign(host, {
			workbenchGrid: grid,
			editorPartView: editor,
			sessionsPartView: sessions,
			sideBarPartView: sideBar,
			panelPartView: panel,
		});
		store.add(editor.onDidLayout(({ width }) => onEditorNodeResized.call(host, width)));
		return {
			host, grid, editor, sessions,
			resizeWindow: (width: number) => {
				Object.assign(host, { _mainContainerDimension: { width, height: 800 } });
				layoutDesktopGrid.call(host as unknown as IContainerResizeTestHarness);
			},
		};
	}

	test('a resized desktop editor restores on activation after Sessions minimizes it', () => {
		const { host, grid, editor, sessions } = createDesktopGridHost({ windowWidth: 900, detailsPosition: 'right' });
		host.setEditorHidden(false);
		const initial = grid.getViewSize(editor).width;
		restoreEditorPartOnActivation.call(host);
		const untouched = grid.getViewSize(editor).width;
		grid.resizeView(editor, { width: 600 });
		restoreSessionsPartOnActivation.call(host);
		const minimized = grid.getViewSize(editor).width;
		restoreEditorPartOnActivation.call(host);

		assert.deepStrictEqual({ initial, untouched, minimized, restored: grid.getViewSize(editor).width, sessions: grid.getViewSize(sessions).width }, {
			initial: 300, untouched: 300, minimized: 300, restored: 600, sessions: 300,
		});
	});

	test('viewport-clamped untouched default stays stable on focus while a resized pane still restores', () => {
		const run = (manualResizeWidth: number | undefined) => {
			const { host, grid, editor, resizeWindow } = createDesktopGridHost({ windowWidth: 1200, detailsPosition: 'right' });
			host.setEditorHidden(false);
			const opened = grid.getViewSize(editor).width;
			if (manualResizeWidth !== undefined) {
				grid.resizeView(editor, { width: manualResizeWidth });
			}
			resizeWindow(880);
			const afterShrink = grid.getViewSize(editor).width;
			restoreEditorPartOnActivation.call(host);
			return { opened, afterShrink, afterFocus: grid.getViewSize(editor).width };
		};

		assert.deepStrictEqual({
			untouched: run(undefined),
			resized: run(360),
		}, {
			untouched: { opened: 400, afterShrink: 300, afterFocus: 300 },
			resized: { opened: 400, afterShrink: 300, afterFocus: 580 },
		});
	});

	test('activation distinguishes a restored minimum width from an untouched startup default', () => {
		const results = [undefined, 300].map(savedEditorWidth => {
			const { host, grid, editor } = createDesktopGridHost({
				windowWidth: 900,
				detailsPosition: 'right',
				partVisibility: { editor: true },
				savedEditorWidth,
			});
			restoreEditorPartOnActivation.call(host);
			return grid.getViewSize(editor).width;
		});
		assert.deepStrictEqual(results, [300, 600]);
	});

	test('untouched default intent survives save and reload without blocking minimized-pane restoration', () => {
		const roundTrip = (minimizeViaSessions: boolean) => {
			const stored: Record<string, string> = {};
			const first = createDesktopGridHost({ windowWidth: 900, detailsPosition: 'right' });
			first.host.setEditorHidden(false);
			if (minimizeViaSessions) {
				first.grid.resizeView(first.editor, { width: 600 });
				restoreSessionsPartOnActivation.call(first.host);
			}
			Object.assign(first.host, {
				storageService: { store: (key: string, value: string) => { stored[key] = value; } },
			});
			savePartSizes.call(first.host as unknown as ISavePartSizesTestHarness);
			const persisted = JSON.parse(stored['workbench.sessions.partSizes']);

			const reloaded = createDesktopGridHost({
				windowWidth: 900,
				detailsPosition: 'right',
				partVisibility: { editor: true },
				savedPartSizes: persisted,
			});
			const restoredWidth = reloaded.grid.getViewSize(reloaded.editor).width;
			restoreEditorPartOnActivation.call(reloaded.host);
			return {
				persistedEditor: persisted.editor,
				restoredWidth,
				afterFocus: reloaded.grid.getViewSize(reloaded.editor).width,
			};
		};

		assert.deepStrictEqual({
			untouched: roundTrip(false),
			minimized: roundTrip(true),
		}, {
			untouched: { persistedEditor: undefined, restoredWidth: 300, afterFocus: 300 },
			minimized: { persistedEditor: 300, restoredWidth: 300, afterFocus: 600 },
		});
	});

	for (const restored of [false, true]) {
		test(`first Editor reveal refreshes untouched stacked Details defaults after window growth (${restored ? 'restored' : 'revealed'} Details)`, () => {
			const results = [];
			for (const savedWidth of [undefined, 0, 120, 420]) {
				for (const manualWidth of [undefined, 380]) {
					const { host, grid, editor, resizeWindow } = createDesktopGridHost({
						windowWidth: 900,
						detailsPosition: 'bottom',
						partVisibility: { auxiliaryBar: restored },
						savedEditorWidth: savedWidth,
					});
					if (!restored) {
						host.setAuxiliaryBarHidden(false);
					}
					const initial = grid.getViewSize(editor).width;
					if (manualWidth !== undefined) {
						grid.resizeView(editor, { width: manualWidth });
					}
					resizeWindow(1440);
					const beforeReveal = grid.getViewSize(editor).width;
					host.setEditorHidden(false);
					const revealed = grid.getViewSize(editor).width;
					restoreEditorPartOnActivation.call(host);
					results.push({ savedWidth, manualWidth, initial, beforeReveal, revealed, focused: grid.getViewSize(editor).width });
				}
			}
			assert.deepStrictEqual(results, [
				{ savedWidth: undefined, manualWidth: undefined, initial: 300, beforeReveal: 300, revealed: 480, focused: 480 },
				{ savedWidth: undefined, manualWidth: 380, initial: 300, beforeReveal: 380, revealed: 380, focused: 380 },
				{ savedWidth: 0, manualWidth: undefined, initial: 300, beforeReveal: 300, revealed: 480, focused: 480 },
				{ savedWidth: 0, manualWidth: 380, initial: 300, beforeReveal: 380, revealed: 380, focused: 380 },
				{ savedWidth: 120, manualWidth: undefined, initial: 300, beforeReveal: 300, revealed: 480, focused: 480 },
				{ savedWidth: 120, manualWidth: 380, initial: 300, beforeReveal: 380, revealed: 380, focused: 380 },
				{ savedWidth: 420, manualWidth: undefined, initial: 420, beforeReveal: 420, revealed: 420, focused: 420 },
				{ savedWidth: 420, manualWidth: 380, initial: 420, beforeReveal: 380, revealed: 380, focused: 380 },
			]);
		});
	}

	test('defaults the desktop side pane to at most a third of the workbench', () => {
		const results = [];
		for (const position of ['right', 'bottom'] as const) {
			for (const windowWidth of [900, 1440, 2400]) {
				const { host, grid, editor } = createDesktopGridHost({
					windowWidth,
					detailsPosition: position,
					partVisibility: { sidebar: true },
				});
				host.setEditorHidden(false);
				const opened = grid.getViewSize(editor).width;
				restoreEditorPartOnActivation.call(host);
				const focused = grid.getViewSize(editor).width;
				grid.resizeView(editor, { width: 720, height: 800 });
				const resized = grid.getViewSize(editor).width;
				host.setEditorHidden(true);
				host.setEditorHidden(false);
				results.push({ position, windowWidth, opened, focused, resized, reopened: grid.getViewSize(editor).width });
			}
		}
		assert.deepStrictEqual(results, [
			{ position: 'right', windowWidth: 900, opened: 300, focused: 300, resized: 320, reopened: 320 },
			{ position: 'right', windowWidth: 1440, opened: 480, focused: 480, resized: 720, reopened: 720 },
			{ position: 'right', windowWidth: 2400, opened: 600, focused: 600, resized: 720, reopened: 720 },
			{ position: 'bottom', windowWidth: 900, opened: 300, focused: 300, resized: 320, reopened: 320 },
			{ position: 'bottom', windowWidth: 1440, opened: 480, focused: 480, resized: 720, reopened: 720 },
			{ position: 'bottom', windowWidth: 2400, opened: 600, focused: 600, resized: 720, reopened: 720 },
		]);
	});

	test('first reveal reserves horizontal Details beside the default editor content width', () => {
		const results = [];
		for (const position of ['left', 'right', 'top', 'bottom'] as const) {
			for (const floating of [false, true]) {
				const host = Object.assign(createHost({
					single: true,
					windowWidth: 1440,
					dockedWidth: 220,
					editorWidth: position === 'left' || position === 'right' ? 220 : 600,
					partVisibility: { editor: false, auxiliaryBar: true },
				}), {
					_detailsPosition: position,
					_auxiliaryBarFloating: floating,
				});
				host.setEditorHidden(false);
				const width = host.workbenchGrid.getViewSize(host.editorPartView).width;
				results.push({ position, floating, width, content: persistedEditorWidth.call(host, width) });
			}
		}
		assert.deepStrictEqual(results, [
			{ position: 'left', floating: false, width: 700, content: 480 },
			{ position: 'left', floating: true, width: 480, content: 480 },
			{ position: 'right', floating: false, width: 700, content: 480 },
			{ position: 'right', floating: true, width: 480, content: 480 },
			{ position: 'top', floating: false, width: 600, content: 600 },
			{ position: 'top', floating: true, width: 600, content: 600 },
			{ position: 'bottom', floating: false, width: 600, content: 600 },
			{ position: 'bottom', floating: true, width: 600, content: 600 },
		]);
	});

	test('applies the default width when revealing the docked editor with no captured width even after the initial split', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, windowWidth: 1300, hasAppliedInitialEditorSplit: true, dockedWidth: 300, editorWidth: 300, partVisibility: { editor: false, auxiliaryBar: true } });

		setEditorHidden.call(host, false);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			visibilityChanges: host.visibilityChanges,
			resizes: host.resizes,
		}, {
			editorVisible: true,
			visibilityChanges: [true],
			resizes: [{ width: 733, height: 800 }],
		});
	});

	test('restores a captured docked editor width instead of applying the default width', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, hasAppliedInitialEditorSplit: true, dockedWidth: 300, partVisibility: { editor: false, auxiliaryBar: true } });
		host._memento.dockedEditorSizeBeforeHide = { width: 720, height: 800 };

		setEditorHidden.call(host, false);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			visibilityChanges: host.visibilityChanges,
			resizes: host.resizes,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			editorVisible: true,
			visibilityChanges: [true],
			resizes: [{ width: 720, height: 800 }],
			snapshot: undefined,
		});
	});

	test('reopening the whole side pane uses the default instead of restoring a cramped width', () => {
		const host = createHost({ single: true, sessionsWidth: 1360, windowWidth: 1360, hasAppliedInitialEditorSplit: true, dockedWidth: 300, editorWidth: 40, partVisibility: { editor: true, auxiliaryBar: false } });

		setEditorHidden.call(host, true);
		const afterClose = {
			snapshot: host._memento.dockedEditorSizeBeforeHide,
			resizes: [...host.resizes],
		};

		setEditorHidden.call(host, false);

		assert.deepStrictEqual({
			afterClose,
			editorVisible: host.partVisibility.editor,
			resizes: host.resizes,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			afterClose: {
				snapshot: undefined,
				resizes: [],
			},
			editorVisible: true,
			resizes: [{ width: 453, height: 800 }],
			snapshot: undefined,
		});
	});

	// --- Docked editor hide-sync (grid sash / editor part layout) -----------

	test('does not inspect a transient grid while editor resize sync is suspended', () => {
		const host = createHost({ single: true });
		let inspectedGrid = false;
		host._syncingEditorVisibility = true;
		host.workbenchGrid.getViewSize = () => {
			inspectedGrid = true;
			throw new Error('Grid view is temporarily detached');
		};

		onGridDidChange.call(host);

		assert.strictEqual(inspectedGrid, false);
	});

	test('does not reveal the docked editor when the grid sash widens the node while only the detail is shown', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 305 });
		host._memento.dockedEditorSizeBeforeHide = { width: 900, height: 800 };

		onGridDidChange.call(host);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			layoutCount: host.counts.layout,
			saveCount: host.counts.save,
			classToggles: host.classToggles,
			resizes: host.resizes,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			editorVisible: false,
			events: [],
			layoutCount: 0,
			saveCount: 0,
			classToggles: [],
			resizes: [],
			snapshot: { width: 900, height: 800 },
		});
	});

	test('does not reveal the docked editor from editor part layout width while only the detail is shown', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 300 });
		host._memento.dockedEditorSizeBeforeHide = { width: 900, height: 800 };

		onEditorNodeResized.call(host, 305);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			layoutCount: host.counts.layout,
			saveCount: host.counts.save,
			snapshot: host._memento.dockedEditorSizeBeforeHide,
		}, {
			editorVisible: false,
			events: [],
			layoutCount: 0,
			saveCount: 0,
			snapshot: { width: 900, height: 800 },
		});
	});

	test('does not reveal the docked editor when the sash widens the node enough to fit the editor beside the detail', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 500, partVisibility: { editor: false, auxiliaryBar: true } });

		onEditorNodeResized.call(host, 500);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			layoutCount: host.counts.layout,
			saveCount: host.counts.save,
			classToggles: host.classToggles,
		}, {
			editorVisible: false,
			events: [],
			layoutCount: 0,
			saveCount: 0,
			classToggles: [],
		});
	});

	test('does not reveal the docked editor while widening the node from a grid layout change', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 499, partVisibility: { editor: false, auxiliaryBar: true } });

		onGridDidChange.call(host);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			layoutCount: host.counts.layout,
			saveCount: host.counts.save,
		}, {
			editorVisible: false,
			events: [],
			layoutCount: 0,
			saveCount: 0,
		});
	});

	test('does not reveal the docked editor from a widen while the detail is also hidden', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 650, partVisibility: { editor: false, auxiliaryBar: false } });

		onEditorNodeResized.call(host, 650);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			layoutCount: host.counts.layout,
			saveCount: host.counts.save,
		}, {
			editorVisible: false,
			events: [],
			layoutCount: 0,
			saveCount: 0,
		});
	});

	test('keeps docked editor hidden when editor part layout width leaves only detail width', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 220 });

		onEditorNodeResized.call(host, 224);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			layoutCount: host.counts.layout,
			saveCount: host.counts.save,
		}, {
			editorVisible: false,
			events: [],
			layoutCount: 0,
			saveCount: 0,
		});
	});

	test('keeps docked editor hidden when grid sash leaves only detail width', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 224 });

		onGridDidChange.call(host);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			layoutCount: host.counts.layout,
			saveCount: host.counts.save,
		}, {
			editorVisible: false,
			events: [],
			layoutCount: 0,
			saveCount: 0,
		});
	});

	test('keeps details visible when window or sash resize leaves too little room for both panes', () => {
		const windowResize = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 600, partVisibility: { editor: true, auxiliaryBar: true } });
		const sashResize = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 599, partVisibility: { editor: true, auxiliaryBar: true } });

		onEditorNodeResized.call(windowResize, 599);
		onGridDidChange.call(sashResize);

		assert.deepStrictEqual({
			windowResize: {
				editorVisible: windowResize.partVisibility.editor,
				detailVisible: windowResize.partVisibility.auxiliaryBar,
				events: windowResize.events,
				layoutCount: windowResize.counts.layout,
				saveCount: windowResize.counts.save,
			},
			sashResize: {
				editorVisible: sashResize.partVisibility.editor,
				detailVisible: sashResize.partVisibility.auxiliaryBar,
				events: sashResize.events,
				layoutCount: sashResize.counts.layout,
				saveCount: sashResize.counts.save,
			},
		}, {
			windowResize: {
				editorVisible: true,
				detailVisible: true,
				events: [],
				layoutCount: 0,
				saveCount: 0,
			},
			sashResize: {
				editorVisible: true,
				detailVisible: true,
				events: [],
				layoutCount: 0,
				saveCount: 0,
			},
		});
	});

	test('keeps editor content visible when a wide Details preference is constrained', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 600, editorWidth: 600, partVisibility: { editor: true, auxiliaryBar: true } });

		onEditorNodeResized.call(host, 600);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			detailVisible: host.partVisibility.auxiliaryBar,
			events: host.events,
			layoutCount: host.counts.layout,
		}, {
			editorVisible: true,
			detailVisible: true,
			events: [],
			layoutCount: 0,
		});
	});

	test('does not hide docked editor when node is squeezed but detail is also hidden', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 600, partVisibility: { editor: true, auxiliaryBar: false } });

		onEditorNodeResized.call(host, 304);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			events: host.events,
			layoutCount: host.counts.layout,
			saveCount: host.counts.save,
		}, {
			editorVisible: true,
			events: [],
			layoutCount: 0,
			saveCount: 0,
		});
	});

	test('collapses the editor without hiding details when the outer sash reaches the detail width', () => {
		const host = createHost({ single: true, sessionsWidth: 1000, dockedWidth: 300, editorWidth: 600, partVisibility: { editor: true, auxiliaryBar: true } });
		host._editorRevealedExplicitly = true;

		onEditorNodeResized.call(host, 224);

		assert.deepStrictEqual({
			editorVisible: host.partVisibility.editor,
			detailVisible: host.partVisibility.auxiliaryBar,
			editorRevealedExplicitly: host._editorRevealedExplicitly,
		}, {
			editorVisible: false,
			detailVisible: true,
			editorRevealedExplicitly: false,
		});
	});

	// --- DockedAuxiliaryBarController --------------------------------------

	test('aligns docked details with the editor header row', () => {
		const editorContainer = document.createElement('div');
		const auxiliaryBarContainer = document.createElement('div');
		const layouts: { height: number; top: number }[] = [];
		let tabsHeight = 33;

		Object.defineProperties(editorContainer, {
			clientHeight: { value: 600 },
			clientTop: { value: 1 },
		});
		editorContainer.getBoundingClientRect = () => ({
			width: 800,
			height: 600,
			top: 0,
			right: 800,
			bottom: 600,
			left: 0,
			x: 0,
			y: 0,
			toJSON: () => undefined,
		});

		const auxiliaryBarPart = {
			getContainer: () => auxiliaryBarContainer,
			layout: (_width: number, height: number, top: number) => layouts.push({ height, top }),
		} as unknown as Part;
		const host: IDockedAuxiliaryBarHost = {
			getPosition: () => 'right',
			getHeight: () => 240, setHeight: () => { }, getEditorContentTop: () => 65,
			getWidth: () => 260,
			setWidth: () => { },
			isEditorAreaVisible: () => true,
			isEditorVisible: () => true,
			isAuxiliaryBarVisible: () => true,
			hideAuxiliaryBar: () => { },
			setEditorContentInsets: () => { },
			getTabsHeight: () => tabsHeight,
		};
		const controller = new DockedAuxiliaryBarController(editorContainer, auxiliaryBarPart, host);

		controller.layout();
		tabsHeight = 62;
		controller.layout();

		assert.deepStrictEqual({
			layouts,
			style: {
				top: auxiliaryBarContainer.style.top,
				height: auxiliaryBarContainer.style.height,
			},
			visualTop: editorContainer.clientTop + Number.parseInt(auxiliaryBarContainer.style.top, 10),
		}, {
			layouts: [
				{ height: 567, top: 33 },
				{ height: 538, top: 62 },
			],
			style: {
				top: '62px',
				height: '538px',
			},
			visualTop: 63,
		});

		controller.dispose();
	});

	test('positions spanned docked details below the header reserved when the content inset is applied', () => {
		const editorContainer = document.createElement('div');
		const auxiliaryBarContainer = document.createElement('div');
		const layouts: { height: number; top: number }[] = [];
		let inset = 0;

		Object.defineProperty(editorContainer, 'clientHeight', { value: 600 });
		editorContainer.getBoundingClientRect = () => ({
			width: 800,
			height: 600,
			top: 0,
			right: 800,
			bottom: 600,
			left: 0,
			x: 0,
			y: 0,
			toJSON: () => undefined,
		});

		const auxiliaryBarPart = {
			getContainer: () => auxiliaryBarContainer,
			layout: (_width: number, height: number, top: number) => layouts.push({ height, top }),
		} as unknown as Part;
		const host: IDockedAuxiliaryBarHost = {
			getPosition: () => 'right',
			getHeight: () => 240,
			setHeight: () => { },
			getWidth: () => 260,
			setWidth: () => { },
			isEditorAreaVisible: () => true,
			isEditorVisible: () => true,
			isAuxiliaryBarVisible: () => true,
			hideAuxiliaryBar: () => { },
			// Docking the details insets the editor content, which reserves the spanning header.
			setEditorContentInsets: right => inset = right,
			getTabsHeight: () => 33,
			getEditorContentTop: () => inset > 0 ? 65 : 33,
			headerSpansDetails: () => true,
		};
		const controller = new DockedAuxiliaryBarController(editorContainer, auxiliaryBarPart, host);

		controller.layout();

		assert.deepStrictEqual({
			layouts,
			style: { top: auxiliaryBarContainer.style.top, height: auxiliaryBarContainer.style.height },
		}, {
			layouts: [{ height: 535, top: 65 }],
			style: { top: '65px', height: '535px' },
		});

		controller.dispose();
	});

	test('fills the narrowed docked detail node and disables its overlay sash when editor content is hidden', () => {

		const editorContainer = document.createElement('div');
		const auxiliaryBarContainer = document.createElement('div');
		const layouts: { width: number; height: number; top: number; left: number }[] = [];
		const insets: number[] = [];
		const persistedWidths: number[] = [];
		let editorVisible = true;
		let editorWidth = 800;

		Object.defineProperty(editorContainer, 'clientWidth', { get: () => editorWidth });
		Object.defineProperty(editorContainer, 'clientHeight', { value: 600 });
		Object.defineProperty(editorContainer, 'clientTop', { value: 1 });
		editorContainer.getBoundingClientRect = () => ({
			width: editorWidth,
			height: 600,
			top: 0,
			right: editorWidth,
			bottom: 600,
			left: 0,
			x: 0,
			y: 0,
			toJSON: () => undefined,
		});

		const auxiliaryBarPart = {
			getContainer: () => auxiliaryBarContainer,
			layout: (width: number, height: number, top: number, left: number) => {
				layouts.push({ width, height, top, left });
			},
		} as unknown as Part;
		const host: IDockedAuxiliaryBarHost = {
			getPosition: () => 'right',
			getHeight: () => 240, setHeight: () => { }, getEditorContentTop: () => 65,
			getWidth: () => 260,
			setWidth: width => persistedWidths.push(width),
			isEditorAreaVisible: () => true,
			isEditorVisible: () => editorVisible,
			isAuxiliaryBarVisible: () => true,
			hideAuxiliaryBar: () => { },
			setEditorContentInsets: px => insets.push(px),
			getTabsHeight: () => 34,
		};
		const controller = new DockedAuxiliaryBarController(editorContainer, auxiliaryBarPart, host);

		controller.layout();
		editorWidth = 260;
		editorVisible = false;
		controller.layout();

		const sash = Reflect.get(controller, '_sash') as { state: SashState };
		const sashLayoutProvider = Reflect.get(sash, 'layoutProvider') as { getVerticalSashLeft(): number };
		assert.deepStrictEqual({
			insets,
			persistedWidths,
			layouts,
			style: {
				top: auxiliaryBarContainer.style.top,
				right: auxiliaryBarContainer.style.right,
				width: auxiliaryBarContainer.style.width,
				height: auxiliaryBarContainer.style.height,
			},
			sashState: sash?.state,
			sashLeft: sashLayoutProvider.getVerticalSashLeft(),
		}, {
			insets: [260, 260],
			persistedWidths: [],
			layouts: [
				{ width: 260, height: 566, top: 34, left: 540 },
				{ width: 260, height: 566, top: 34, left: 0 },
			],
			style: {
				top: '34px',
				right: '0px',
				width: '260px',
				height: '566px',
			},
			// The grid sash owns resizing/collapsing here; the overlay sash must be disabled.
			sashState: SashState.Disabled,
			sashLeft: 0,
		});

		controller.dispose();
	});

	test('uses persisted docked detail width when editor content is visible', () => {
		const editorContainer = document.createElement('div');
		const auxiliaryBarContainer = document.createElement('div');
		const layouts: { width: number; height: number; top: number; left: number }[] = [];
		const insets: number[] = [];

		Object.defineProperty(editorContainer, 'clientWidth', { value: 800 });
		Object.defineProperty(editorContainer, 'clientHeight', { value: 600 });
		editorContainer.getBoundingClientRect = () => ({
			width: 800,
			height: 600,
			top: 0,
			right: 800,
			bottom: 600,
			left: 0,
			x: 0,
			y: 0,
			toJSON: () => undefined,
		});

		const auxiliaryBarPart = {
			getContainer: () => auxiliaryBarContainer,
			layout: (width: number, height: number, top: number, left: number) => {
				layouts.push({ width, height, top, left });
			},
		} as unknown as Part;
		const host: IDockedAuxiliaryBarHost = {
			getPosition: () => 'right',
			getHeight: () => 240, setHeight: () => { }, getEditorContentTop: () => 65,
			getWidth: () => 260,
			setWidth: () => { },
			isEditorAreaVisible: () => true,
			isEditorVisible: () => true,
			isAuxiliaryBarVisible: () => true,
			hideAuxiliaryBar: () => { },
			setEditorContentInsets: px => insets.push(px),
			getTabsHeight: () => 35,
		};
		const controller = new DockedAuxiliaryBarController(editorContainer, auxiliaryBarPart, host);

		controller.layout();

		const sash = Reflect.get(controller, '_sash') as { state: SashState } | undefined;
		assert.deepStrictEqual({
			insets,
			layouts,
			style: {
				width: auxiliaryBarContainer.style.width,
				height: auxiliaryBarContainer.style.height,
			},
			sashState: sash?.state,
		}, {
			insets: [260],
			layouts: [{ width: 260, height: 565, top: 35, left: 540 }],
			style: {
				width: '260px',
				height: '565px',
			},
			sashState: SashState.Enabled,
		});

		controller.dispose();
	});

	test('keeps the rendered detail width while the outer pane grows until the editor is comfortable', () => {
		const editorContainer = document.createElement('div');
		const auxiliaryBarContainer = document.createElement('div');
		const layouts: { editorWidth: number; auxiliaryBarWidth: number }[] = [];
		let editorWidth = 1200;

		Object.defineProperty(editorContainer, 'clientWidth', { get: () => editorWidth });
		Object.defineProperty(editorContainer, 'clientHeight', { value: 600 });
		editorContainer.getBoundingClientRect = () => ({
			width: editorWidth,
			height: 600,
			top: 0,
			right: editorWidth,
			bottom: 600,
			left: 0,
			x: 0,
			y: 0,
			toJSON: () => undefined,
		});

		const auxiliaryBarPart = {
			getContainer: () => auxiliaryBarContainer,
			layout: (auxiliaryBarWidth: number) => layouts.push({ editorWidth: editorWidth - auxiliaryBarWidth, auxiliaryBarWidth }),
		} as unknown as Part;
		const host: IDockedAuxiliaryBarHost = {
			getPosition: () => 'right',
			getHeight: () => 240, setHeight: () => { }, getEditorContentTop: () => 65,
			getWidth: () => 820,
			setWidth: () => { },
			isEditorAreaVisible: () => true,
			isEditorVisible: () => true,
			isAuxiliaryBarVisible: () => true,
			hideAuxiliaryBar: () => { },
			setEditorContentInsets: () => { },
			getTabsHeight: () => 35,
		};
		const controller = new DockedAuxiliaryBarController(editorContainer, auxiliaryBarPart, host);

		for (editorWidth of [1200, 700, 900, 1300, 1400, 1500]) {
			controller.layout();
		}

		assert.deepStrictEqual(layouts, [
			{ editorWidth: 380, auxiliaryBarWidth: 820 },
			{ editorWidth: 300, auxiliaryBarWidth: 400 },
			{ editorWidth: 500, auxiliaryBarWidth: 400 },
			{ editorWidth: 900, auxiliaryBarWidth: 400 },
			{ editorWidth: 1000, auxiliaryBarWidth: 400 },
			{ editorWidth: 1000, auxiliaryBarWidth: 500 },
		]);

		controller.dispose();
	});

	test('keeps the docked detail at its minimum width while editor content yields', () => {
		assert.deepStrictEqual({
			comfortable: DockedAuxiliaryBarController.getEffectiveWidth(300, 800),
			constrained: DockedAuxiliaryBarController.getEffectiveWidth(300, 500),
			containerBelowMinimum: DockedAuxiliaryBarController.getEffectiveWidth(300, 180),
		}, {
			comfortable: 300,
			constrained: DockedAuxiliaryBarController.MIN_WIDTH,
			containerBelowMinimum: 180,
		});
	});

	test('hides the docked detail panel when its sash collapses to zero width', () => {
		const editorContainer = document.createElement('div');
		const auxiliaryBarContainer = document.createElement('div');
		let hideCount = 0;
		const persistedWidths: number[] = [];

		Object.defineProperty(editorContainer, 'clientWidth', { value: 800 });
		Object.defineProperty(editorContainer, 'clientHeight', { value: 600 });
		editorContainer.getBoundingClientRect = () => ({
			width: 800,
			height: 600,
			top: 0,
			right: 800,
			bottom: 600,
			left: 0,
			x: 0,
			y: 0,
			toJSON: () => undefined,
		});

		const auxiliaryBarPart = {
			getContainer: () => auxiliaryBarContainer,
			layout: () => { },
		} as unknown as Part;
		const host: IDockedAuxiliaryBarHost = {
			getPosition: () => 'right',
			getHeight: () => 240, setHeight: () => { }, getEditorContentTop: () => 65,
			getWidth: () => 260,
			setWidth: width => persistedWidths.push(width),
			isEditorAreaVisible: () => true,
			isEditorVisible: () => true,
			isAuxiliaryBarVisible: () => true,
			hideAuxiliaryBar: () => hideCount++,
			setEditorContentInsets: () => { },
			getTabsHeight: () => 35,
		};
		const controller = new DockedAuxiliaryBarController(editorContainer, auxiliaryBarPart, host);

		controller.layout();
		const sash = Reflect.get(controller, '_sash');
		const start = Reflect.get(sash, '_onDidStart') as { fire(e: unknown): void };
		const change = Reflect.get(sash, '_onDidChange') as { fire(e: unknown): void };
		start.fire({ startX: 0, currentX: 0, startY: 0, currentY: 0, altKey: false });
		change.fire({ startX: 0, currentX: 270, startY: 0, currentY: 0, altKey: false });

		assert.deepStrictEqual({ hideCount, persistedWidths }, { hideCount: 1, persistedWidths: [] });

		controller.dispose();
	});

	// --- Last-editor close ---------------------------------------------------

	test('docked last editor close is delegated to the lifecycle strategy', () => {
		const editorHiddenCalls: { hidden: boolean; suppression: number }[] = [];
		const auxHiddenCalls: { hidden: boolean; suppression: number }[] = [];
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: true }, editorGroupService: { mainPart: { groups: [{ isEmpty: true }] } } });
		host.setEditorHidden = hidden => {
			editorHiddenCalls.push({ hidden, suppression: host._editorPartAutoVisibilitySuppressionCount });
			host.partVisibility.editor = !hidden;
		};
		host.setAuxiliaryBarHidden = hidden => {
			auxHiddenCalls.push({ hidden, suppression: host._editorPartAutoVisibilitySuppressionCount });
			host.partVisibility.auxiliaryBar = !hidden;
		};

		handleDidCloseEditor.call(host);

		assert.deepStrictEqual({
			editorHiddenCalls,
			auxHiddenCalls,
			visibility: host.partVisibility,
			suppression: host._editorPartAutoVisibilitySuppressionCount,
		}, {
			editorHiddenCalls: [],
			auxHiddenCalls: [],
			visibility: {
				sidebar: true,
				auxiliaryBar: true,
				editor: true,
				panel: false,
				sessions: true,
				customViewGrid: false,
			},
			suppression: 0,
		});
	});

	test('docked last editor close leaves a detail-only composition to the lifecycle strategy', () => {
		const editorHiddenCalls: boolean[] = [];
		const auxHiddenCalls: { hidden: boolean; suppression: number }[] = [];
		const host = createHost({ single: true, partVisibility: { editor: false, auxiliaryBar: true }, editorGroupService: { mainPart: { groups: [{ isEmpty: true }] } } });
		host.setEditorHidden = hidden => {
			editorHiddenCalls.push(hidden);
			host.partVisibility.editor = !hidden;
		};
		host.setAuxiliaryBarHidden = hidden => {
			auxHiddenCalls.push({ hidden, suppression: host._editorPartAutoVisibilitySuppressionCount });
			host.partVisibility.auxiliaryBar = !hidden;
		};

		handleDidCloseEditor.call(host);

		assert.deepStrictEqual({
			editorHiddenCalls,
			auxHiddenCalls,
			editorVisible: host.partVisibility.editor,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
		}, {
			editorHiddenCalls: [],
			auxHiddenCalls: [],
			editorVisible: false,
			auxiliaryBarVisible: true,
		});
	});

	// --- Attached editor maximized state -----------------------------------

	interface IWorkbenchTestHarness {
		partVisibility: { sidebar: boolean; auxiliaryBar: boolean; editor: boolean; panel: boolean; sessions: boolean };
		layoutPolicy: { viewportClass: { get(): 'phone' | 'tablet' | 'desktop' } };
		storageService: { store(...args: unknown[]): void };
		agentWorkbenchLayout: AgentWorkbenchLayout;
		_loadPartVisibility(storageService: unknown): { editor?: boolean; auxiliaryBar?: boolean; sidebar?: boolean; sidebarHiddenForSidePane?: boolean; panel?: boolean };
		_sidebarHiddenForSidePane?: boolean;
		_editorPartAutoVisibilitySuppressionCount: number;
		_editorMaximized: boolean;
		_restoreAttachedEditorMaximizedOnShow: boolean;
		setEditorMaximized(maximized: boolean): void;
		_savePartVisibility(): void;
	}

	function createWorkbenchHarness(): IWorkbenchTestHarness {
		return {
			partVisibility: { sidebar: true, auxiliaryBar: true, editor: true, panel: false, sessions: true },
			layoutPolicy: { viewportClass: { get: () => 'desktop' } },
			storageService: { store: () => { } },
			agentWorkbenchLayout: AgentWorkbenchLayout.Mobile,
			_loadPartVisibility: () => ({}),
			_editorPartAutoVisibilitySuppressionCount: 0,
			_editorMaximized: false,
			_restoreAttachedEditorMaximizedOnShow: false,
			setEditorMaximized: () => { },
			_savePartVisibility: () => { },
		};
	}

	test('restores attached editor maximized state when the auxiliary bar stays visible', () => {
		const maximizedStates: boolean[] = [];
		const workbench = createWorkbenchHarness();
		workbench._editorMaximized = true;
		workbench.setEditorMaximized = maximized => maximizedStates.push(maximized);

		rememberAttachedEditorMaximizedState.call(workbench);

		workbench._editorMaximized = false;
		restoreAttachedEditorMaximizedState.call(workbench);

		assert.deepStrictEqual(maximizedStates, [true]);
		assert.strictEqual(workbench._restoreAttachedEditorMaximizedOnShow, false);
	});

	test('does not restore attached editor maximized state once the auxiliary bar is hidden', () => {
		const maximizedStates: boolean[] = [];
		const workbench = createWorkbenchHarness();
		workbench._editorMaximized = true;
		workbench.setEditorMaximized = maximized => maximizedStates.push(maximized);

		rememberAttachedEditorMaximizedState.call(workbench);

		workbench._editorMaximized = false;
		workbench.partVisibility.auxiliaryBar = false;
		restoreAttachedEditorMaximizedState.call(workbench);

		assert.deepStrictEqual(maximizedStates, []);
		assert.strictEqual(workbench._restoreAttachedEditorMaximizedOnShow, false);
	});

	test('does not restore after the auxiliary bar is hidden and shown again before reopen', () => {
		const maximizedStates: boolean[] = [];
		const host = createHost({ single: true, partVisibility: { editor: true, auxiliaryBar: true } });
		host._editorMaximized = true;
		(host as unknown as IWorkbenchTestHarness).setEditorMaximized = maximized => maximizedStates.push(maximized);

		rememberAttachedEditorMaximizedState.call(host as unknown as IWorkbenchTestHarness);
		setAuxiliaryBarHidden.call(host, true);
		setAuxiliaryBarHidden.call(host, false);

		host._editorMaximized = false;
		restoreAttachedEditorMaximizedState.call(host as unknown as IWorkbenchTestHarness);

		assert.deepStrictEqual(maximizedStates, []);
		assert.strictEqual(host._restoreAttachedEditorMaximizedOnShow, false);
	});

	// --- Docked auxiliary bar visibility -----------------------------------

	test('docked auxiliary bar takes its toggle width from the editor area', () => {
		const host = createHost({ single: true, sessionsWidth: 720, editorWidth: 640, dockedWidth: 280, partVisibility: { editor: true, auxiliaryBar: false } });

		setAuxiliaryBarHidden.call(host, false);
		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual({
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			sessionsWidth: host.workbenchGrid.getViewSize(host.sessionsPartView).width,
			editorWidth: host.workbenchGrid.getViewSize(host.editorPartView).width,
			resizes: host.resizes,
		}, {
			auxiliaryBarVisible: false,
			sessionsWidth: 720,
			editorWidth: 640,
			resizes: [],
		});
	});

	test('docked auxiliary bar leaves a wide editor node unchanged when toggled', () => {
		const host = createHost({ single: true, editorWidth: 900, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: false } });

		setAuxiliaryBarHidden.call(host, false);
		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual(host.resizes, []);
	});

	test('[reload] restoring docked auxiliary bar uses the persisted combined width without cumulative growth', () => {
		const host = createHost({
			single: true,
			editorWidth: 900,
			dockedWidth: 300,
			suppressionCount: 1,
			partVisibility: { editor: true, auxiliaryBar: false }
		});
		host._savedPartSizes.editor = 900;

		setAuxiliaryBarHidden.call(host, false);
		setAuxiliaryBarHiddenForResize.call(host, true);
		setAuxiliaryBarHidden.call(host, false);

		assert.deepStrictEqual(host.resizes, []);
	});

	test('docked auxiliary bar returns its full width to the editor area when hidden', () => {
		const host = createHost({ single: true, editorWidth: 420, dockedWidth: 300, partVisibility: { editor: true, auxiliaryBar: false } });

		setAuxiliaryBarHidden.call(host, false);
		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual(host.resizes, []);
	});

	test('docked auxiliary bar hide reveals hidden editor content', () => {
		const editorHiddenCalls: boolean[] = [];
		const host = createHost({ single: true, partVisibility: { editor: false, auxiliaryBar: true } });
		host.setEditorHidden = hidden => {
			editorHiddenCalls.push(hidden);
			host.partVisibility.editor = !hidden;
		};

		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual({
			editorHiddenCalls,
			editorVisible: host.partVisibility.editor,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			gridVisible: host.visibilityChanges,
		}, {
			editorHiddenCalls: [false],
			editorVisible: true,
			auxiliaryBarVisible: false,
			gridVisible: [true],
		});
	});

	test('docked auxiliary bar hide does not reveal editor while side pane toggle is suppressed', () => {
		const editorHiddenCalls: boolean[] = [];
		const host = createHost({ single: true, suppressionCount: 1, partVisibility: { editor: false, auxiliaryBar: true } });
		host.setEditorHidden = hidden => {
			editorHiddenCalls.push(hidden);
			host.partVisibility.editor = !hidden;
		};

		setAuxiliaryBarHidden.call(host, true);

		assert.deepStrictEqual({
			editorHiddenCalls,
			editorVisible: host.partVisibility.editor,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			gridVisible: host.visibilityChanges,
		}, {
			editorHiddenCalls: [],
			editorVisible: false,
			auxiliaryBarVisible: false,
			gridVisible: [false],
		});
	});

	test('docked auxiliary bar show does not force-open an empty (gated-off) container', () => {
		const openedContainers: string[] = [];
		// The resolved default container is `hideIfEmpty` with no active views
		// (e.g. Changes/Files gated off for a workspace-less quick chat).
		const host = createHost({
			single: true,
			partVisibility: { editor: true, auxiliaryBar: false },
			viewDescriptorService: {
				getDefaultViewContainer: () => ({ id: 'empty.container' }),
				getViewContainerById: () => ({ hideIfEmpty: true }),
				getViewContainerModel: () => ({ activeViewDescriptors: [] }),
			},
		});
		(host as unknown as { paneCompositeService: { openPaneComposite(id: string): void } }).paneCompositeService.openPaneComposite = (id: string) => { openedContainers.push(id); };

		setAuxiliaryBarHidden.call(host, false);

		assert.deepStrictEqual(openedContainers, [], 'must not force-open an empty container in docked mode');
	});

	test('docked auxiliary bar show opens a container that has active views', () => {
		const openedContainers: string[] = [];
		// The resolved default container has an active view descriptor, so it has
		// content to render and must be opened normally.
		const host = createHost({
			single: true,
			partVisibility: { editor: true, auxiliaryBar: false },
			viewDescriptorService: {
				getDefaultViewContainer: () => ({ id: 'active.container' }),
				getViewContainerById: () => ({ hideIfEmpty: true }),
				getViewContainerModel: () => ({ activeViewDescriptors: [{}] }),
			},
		});
		(host as unknown as { paneCompositeService: { openPaneComposite(id: string): void } }).paneCompositeService.openPaneComposite = (id: string) => { openedContainers.push(id); };

		setAuxiliaryBarHidden.call(host, false);

		assert.deepStrictEqual(openedContainers, ['active.container'], 'must open a container that has active views');
	});

	// --- Editor maximize/un-maximize ---------------------------------------

	interface IMaximizeTestHarness {
		partVisibility: { sidebar: boolean; auxiliaryBar: boolean; editor: boolean; panel: boolean; sessions: boolean };
		readonly editorPartView: object;
		readonly workbenchGrid: {
			getViewSize(view: object): IViewSize;
			resizeView(view: object, size: IViewSize): void;
		};
		_editorMaximized: boolean;
		_editorLastNonMaximizedVisibility?: object;
		_editorLastNonMaximizedSize?: IViewSize;
		readonly _onDidChangeEditorMaximized: { fire(): void };
		_layoutSidePane(): void;
		setEditorHidden(hidden: boolean): void;
		setSideBarHidden(hidden: boolean): void;
		setSessionsHidden(hidden: boolean): void;
		setAuxiliaryBarHidden(hidden: boolean): void;
	}

	test('restores editor size and auxiliary bar visibility when un-maximizing', () => {
		const editorPartView = {};
		const resizes: IViewSize[] = [];
		const auxiliaryBarHiddenCalls: boolean[] = [];
		let editorSize = { width: 700, height: 800 };
		const harness: IMaximizeTestHarness = {
			partVisibility: { sidebar: true, auxiliaryBar: false, editor: true, panel: false, sessions: true },
			editorPartView,
			workbenchGrid: {
				getViewSize: () => editorSize,
				resizeView: (_view, size) => { resizes.push(size); editorSize = size; },
			},
			_editorMaximized: false,
			_onDidChangeEditorMaximized: { fire: () => { } },
			_layoutSidePane: () => { },
			setEditorHidden: () => { },
			setSideBarHidden: hidden => { harness.partVisibility.sidebar = !hidden; },
			setSessionsHidden: hidden => { harness.partVisibility.sessions = !hidden; },
			setAuxiliaryBarHidden: hidden => { auxiliaryBarHiddenCalls.push(hidden); harness.partVisibility.auxiliaryBar = !hidden; },
		};

		setEditorMaximized.call(harness, true);

		// While maximized the layout controller forces the Changes view (auxiliary
		// bar) visible, which shrinks the editor.
		harness.partVisibility.auxiliaryBar = true;
		editorSize = { width: 500, height: 800 };

		setEditorMaximized.call(harness, false);

		assert.deepStrictEqual({
			auxiliaryBarHiddenCalls,
			resizes,
			auxiliaryBarVisible: harness.partVisibility.auxiliaryBar,
			sidebarVisible: harness.partVisibility.sidebar,
			sessionsVisible: harness.partVisibility.sessions,
		}, {
			auxiliaryBarHiddenCalls: [true],
			resizes: [{ width: 700, height: 800 }],
			auxiliaryBarVisible: false,
			sidebarVisible: true,
			sessionsVisible: true,
		});
	});

	// --- Panel visibility ---------------------------------------------------

	test('restores only supported desktop panel alignment', () => {
		const storageService = (value: string | undefined) => ({ get: () => value });

		assert.deepStrictEqual({
			desktopCenter: loadPanelAlignment.call({ agentWorkbenchLayout: AgentWorkbenchLayout.Desktop }, storageService('center')),
			desktopUnsupported: loadPanelAlignment.call({ agentWorkbenchLayout: AgentWorkbenchLayout.Desktop }, storageService('left')),
			mobileCenter: loadPanelAlignment.call({ agentWorkbenchLayout: AgentWorkbenchLayout.Mobile }, storageService('center')),
		}, {
			desktopCenter: 'center',
			desktopUnsupported: 'justify',
			mobileCenter: 'justify',
		});
	});

	test('switches and persists desktop panel alignment without changing sizes', () => {
		const panelPartView = {};
		const editorPartView = {};
		const sessionsPartView = {};
		const customViewGridPartView = {};
		const moves: { view: string; size: number | object; reference: string; direction: Direction }[] = [];
		const resizes: { view: string; size: IViewSize }[] = [];
		const stores: { key: string; value: string; scope: StorageScope; target: StorageTarget }[] = [];
		const events: PanelAlignment[] = [];
		const classToggles: { name: string; force: boolean }[] = [];
		const focusedParts: Parts[] = [];
		const editorDimensionOverrides: (IViewSize | undefined)[] = [];
		const maximizedExitSuspensionStates: boolean[] = [];
		let editorResizeSyncSuspended = false;
		let panelMaximized = false;
		let layoutCount = 0;
		const viewNames = new Map<object, string>([
			[panelPartView, 'panel'],
			[editorPartView, 'editor'],
			[sessionsPartView, 'sessions'],
			[customViewGridPartView, 'customViewGrid'],
		]);
		const host: IPanelAlignmentTestHarness = {
			isEditorPaneVisible: () => true,
			agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
			_panelAlignment: 'justify',
			partVisibility: { customViewGrid: false },
			_customViewAllowsPanel: false,
			panelPartView,
			editorPartView,
			sessionsPartView,
			customViewGridPartView,
			workbenchGrid: {
				isViewVisible: () => true,
				isViewMaximized: () => panelMaximized,
				getViewSize: view => view === panelPartView ? { width: 1200, height: 320 } : { width: 640, height: 800 },
				getViewCachedVisibleSize: () => undefined,
				moveView: (view, size, referenceView, direction) => {
					editorDimensionOverrides.push(host._maximumEditorDimensionsOverride);
					moves.push({
						view: viewNames.get(view)!,
						size,
						reference: viewNames.get(referenceView)!,
						direction,
					});
				},
				resizeView: (view, size) => {
					editorDimensionOverrides.push(host._maximumEditorDimensionsOverride);
					resizes.push({ view: viewNames.get(view)!, size });
				},
				exitMaximizedView: () => {
					maximizedExitSuspensionStates.push(editorResizeSyncSuspended);
					panelMaximized = false;
				},
			},
			mainContainer: { classList: { toggle: (name, force) => classToggles.push({ name, force }) } },
			getMaximumEditorDimensions: () => ({ width: 1200, height: 500 }),
			storageService: { store: (key, value, scope, target) => stores.push({ key, value, scope, target }) },
			_onDidChangePanelAlignment: { fire: alignment => events.push(alignment) },
			_runWithEditorResizeSyncSuspended: fn => {
				editorResizeSyncSuspended = true;
				try {
					fn();
				} finally {
					editorResizeSyncSuspended = false;
				}
			},
			_layoutGrid: () => layoutCount++,
			hasFocus: part => part === Parts.PANEL_PART,
			focusPart: part => focusedParts.push(part),
		};
		Object.setPrototypeOf(host, Workbench.prototype);

		setPanelAlignment.call(host, 'center');
		panelMaximized = true;
		host._panelMaximizedEditorState = { width: 720 };
		setPanelAlignment.call(host, 'justify');
		setPanelAlignment.call(host, 'left');

		assert.deepStrictEqual({
			alignment: host._panelAlignment,
			moves,
			resizes,
			stores,
			events,
			classToggles,
			focusedParts,
			editorDimensionOverrides,
			maximizedExitSuspensionStates,
			layoutCount,
		}, {
			alignment: 'justify',
			moves: [
				{ view: 'panel', size: 320, reference: 'sessions', direction: Direction.Down },
				{ view: 'editor', size: 720, reference: 'sessions', direction: Direction.Right },
				{ view: 'customViewGrid', size: 640, reference: 'editor', direction: Direction.Right },
			],
			resizes: [
				{ view: 'sessions', size: { width: 640, height: 800 } },
				{ view: 'editor', size: { width: 720, height: 800 } },
			],
			stores: [
				{ key: 'workbench.sessions.panelAlignment', value: 'center', scope: StorageScope.PROFILE, target: StorageTarget.USER },
				{ key: 'workbench.sessions.panelAlignment', value: 'justify', scope: StorageScope.PROFILE, target: StorageTarget.USER },
			],
			events: ['center', 'justify'],
			classToggles: [
				{ name: 'panel-alignment-justify', force: false },
				{ name: 'panel-alignment-center', force: true },
				{ name: 'panel-alignment-center', force: false },
				{ name: 'panel-alignment-justify', force: true },
			],
			focusedParts: [Parts.PANEL_PART, Parts.PANEL_PART],
			editorDimensionOverrides: [
				{ width: 1200, height: 500 },
				{ width: 1200, height: 500 },
				{ width: 1200, height: 500 },
				{ width: 1200, height: 500 },
				{ width: 1200, height: 500 },
			],
			maximizedExitSuspensionStates: [true],
			layoutCount: 2,
		});
	});

	test('answers whether the side pane shows while the panel aligns, as the grid moves the editor beside the Sessions Part', () => {
		const store = new DisposableStore();
		try {
			const host = createHost({ single: true, partVisibility: { sidebar: true, editor: true, auxiliaryBar: false, panel: true } }) as IGridDescriptorTestHarness & { _panelAlignment: PanelAlignment };
			host._panelAlignment = 'justify';
			host._savedPartSizes = { editor: 500 };
			host.layoutPolicy = {
				getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
				viewportClass: { get: () => 'desktop' },
			};
			host.titleBarPartView = { minimumHeight: 30 };
			const views = new Map<Parts, TestPartView>();
			const grid = store.add(SerializableGrid.deserialize<ISerializableView>(createDesktopGridDescriptor.call(host, 1200, 800), {
				fromJSON: ({ type }: { type: Parts }) => {
					const view = store.add(new TestPartView(type));
					views.set(type, view);
					return view;
				},
			}, { proportionalLayout: false }));
			grid.layout(1200, 800);
			const view = (part: Parts) => views.get(part)!;
			let moving = false;
			const alignmentHost = {
				agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
				_panelAlignment: 'justify' as PanelAlignment,
				partVisibility: { editor: true, auxiliaryBar: false, sidebar: true, sessions: true, panel: true, customViewGrid: false },
				panelPartView: view(Parts.PANEL_PART),
				sessionsPartView: view(Parts.SESSIONS_PART),
				editorPartView: view(Parts.EDITOR_PART),
				customViewGridPartView: view(Parts.CUSTOM_VIEW_GRID_PART),
				workbenchGrid: {
					element: undefined,
					isViewVisible: (candidate: ISerializableView) => grid.isViewVisible(candidate),
					isViewMaximized: (candidate: ISerializableView) => grid.isViewMaximized(candidate),
					hasMaximizedView: () => grid.hasMaximizedView(),
					getViewSize: (candidate: ISerializableView) => grid.getViewSize(candidate),
					getViewCachedVisibleSize: (candidate: ISerializableView) => grid.getViewCachedVisibleSize(candidate),
					setViewVisible: (candidate: ISerializableView, visible: boolean) => grid.setViewVisible(candidate, visible),
					moveView: (candidate: ISerializableView, size: number | Sizing, reference: ISerializableView, direction: Direction) => {
						moving = true;
						try {
							grid.moveView(candidate, size, reference, direction);
						} finally {
							moving = false;
						}
					},
					resizeView: (candidate: ISerializableView, size: IViewSize) => grid.resizeView(candidate, size),
					exitMaximizedView: () => grid.exitMaximizedView(),
				},
				mainContainer: { classList: { toggle: () => { } } },
				getMaximumEditorDimensions: () => ({ width: 1200, height: 500 }),
				storageService: { store: () => { } },
				_onDidChangePanelAlignment: { fire: () => { } },
				_runWithEditorResizeSyncSuspended: (fn: () => void) => fn(),
				_layoutGrid: () => grid.layout(1200, 800),
				hasFocus: () => false,
				focusPart: () => { },
			};
			Object.setPrototypeOf(alignmentHost, DesktopWorkbench.prototype);
			// As the Sessions Part does as the grid lays it out, also halfway through a move: it reads whether the side pane shows.
			let aligning: PanelAlignment | undefined;
			const answers: string[] = [];
			store.add(view(Parts.SESSIONS_PART).onDidLayout(() => {
				if (moving) {
					try {
						answers.push(`${aligning}: ${isDesktopEditorPaneVisible.call(alignmentHost as never)}`);
					} catch (error) {
						answers.push(`${aligning}: ${error instanceof Error ? error.message : error}`);
					}
				}
			}));

			const alignments: PanelAlignment[] = [];
			for (const alignment of ['center', 'justify', 'center', 'justify'] as PanelAlignment[]) {
				aligning = alignment;
				setPanelAlignment.call(alignmentHost as never, alignment);
				alignments.push(alignmentHost._panelAlignment);
			}

			assert.deepStrictEqual({ alignments, answers: [...new Set(answers)], editorVisible: grid.isViewVisible(view(Parts.EDITOR_PART)) }, {
				alignments: ['center', 'justify', 'center', 'justify'],
				// What showed as the move started, never an error.
				answers: ['center: true', 'justify: true'],
				editorVisible: true,
			});
		} finally {
			store.dispose();
		}
	});

	test('keeps editor resize sync suspended while restoring detail-only panel maximization', () => {
		const host = createHost({
			single: true,
			partVisibility: { editor: false, auxiliaryBar: true, panel: true },
		}) as ITestWorkbench & IPanelAlignmentTestHarness;
		let panelMaximized = true;
		let editorDetached = false;
		const detailVisibilityCallbacks: boolean[] = [];
		const gridChangeSuspensionStates: boolean[] = [];
		const getViewSize = (view: object): IViewSize => {
			if (view === host.editorPartView && editorDetached) {
				throw new Error('Invalid grid element');
			}
			if (view === host.panelPartView) {
				return { width: 1200, height: 320 };
			}
			if (view === host.editorPartView) {
				return { width: 300, height: 800 };
			}
			return { width: 640, height: 800 };
		};
		const fireGridChangeWhileEditorIsDetached = () => {
			gridChangeSuspensionStates.push(host._syncingEditorVisibility);
			editorDetached = true;
			try {
				onGridDidChange.call(host);
			} finally {
				editorDetached = false;
			}
		};
		host._panelAlignment = 'center';
		host._panelMaximizedEditorState = { width: 300 };
		host.workbenchGrid = {
			isViewVisible: () => true,
			isViewMaximized: view => view === host.panelPartView && panelMaximized,
			getViewSize,
			getViewCachedVisibleSize: () => undefined,
			setViewVisible: () => { },
			moveView: () => fireGridChangeWhileEditorIsDetached(),
			resizeView: () => {
				gridChangeSuspensionStates.push(host._syncingEditorVisibility);
				onGridDidChange.call(host);
			},
			exitMaximizedView: () => {
				panelMaximized = false;
				detailVisibilityCallbacks.push(true);
				onEditorPartGridVisibilityChange.call(host, true);
			},
		};
		host.getMaximumEditorDimensions = () => ({ width: 1200, height: 500 });
		host.storageService = { store: () => { } };
		host._onDidChangePanelAlignment = { fire: () => { } };
		host._layoutGrid = () => { };

		detailVisibilityCallbacks.push(false);
		onEditorPartGridVisibilityChange.call(host, false);
		setPanelAlignment.call(host, 'justify');

		assert.deepStrictEqual({
			alignment: host._panelAlignment,
			auxiliaryBarVisible: host.partVisibility.auxiliaryBar,
			detailVisibilityCallbacks,
			gridChangeSuspensionStates,
			panelMaximized,
		}, {
			alignment: 'justify',
			auxiliaryBarVisible: true,
			detailVisibilityCallbacks: [false, true],
			gridChangeSuspensionStates: [true, true, true, true, true],
			panelMaximized: false,
		});
	});

	test('marks the Sessions and side-pane divider in initial and reparented grid DOM', () => {
		const localStore = new DisposableStore();
		const root = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.panel-alignment-center'));
		store.add(toDisposable(() => {
			root.remove();
			localStore.dispose();
		}));
		const descriptorHost = createHost({
			single: true,
			windowWidth: 1200,
			partVisibility: { sidebar: true, editor: true, auxiliaryBar: true, panel: true },
		}) as IGridDescriptorTestHarness;
		descriptorHost._panelAlignment = 'center';
		descriptorHost.layoutPolicy = {
			getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
			viewportClass: { get: () => 'desktop' },
		};
		descriptorHost.titleBarPartView = { minimumHeight: 30 };

		const views = new Map<Parts, TestPartView>();
		const grid = localStore.add(SerializableGrid.deserialize(createDesktopGridDescriptor.call(descriptorHost, 1200, 800), {
			fromJSON: ({ type }: { type: Parts }) => {
				const view = localStore.add(new TestPartView(type));
				view.element.classList.add('part');
				if (type === Parts.SESSIONS_PART) {
					view.element.classList.add('sessionspart');
				} else if (type === Parts.EDITOR_PART) {
					view.element.classList.add('editor');
				}
				views.set(type, view);
				return view;
			},
		}, { proportionalLayout: false }));
		root.appendChild(grid.element);
		grid.layout(1200, 800);

		const sessionsPartView = views.get(Parts.SESSIONS_PART)!;
		const editorPartView = views.get(Parts.EDITOR_PART)!;
		const markerHost = { workbenchGrid: grid, sessionsPartView, editorPartView };
		updateSessionsSidePaneDivider.call(markerHost);
		localStore.add(grid.onDidChange(() => updateSessionsSidePaneDivider.call(markerHost)));

		const getDividerPosition = () => {
			const divider = grid.element.querySelector<HTMLElement>('.sessions-side-pane-divider');
			assert.ok(divider);
			const splitView = divider.closest<HTMLElement>('.monaco-split-view2.horizontal');
			assert.ok(splitView);
			const viewContainer = splitView.querySelector<HTMLElement>(':scope > .monaco-scrollable-element > .split-view-container');
			const sashContainer = splitView.querySelector<HTMLElement>(':scope > .sash-container');
			assert.ok(viewContainer);
			assert.ok(sashContainer);
			const splitViews = Array.from(viewContainer.children);
			const sashes = Array.from(sashContainer.children);
			return {
				dividerCount: grid.element.querySelectorAll('.sessions-side-pane-divider').length,
				dividerIndex: sashes.indexOf(divider),
				sessionsIndex: splitViews.findIndex(view => view.contains(sessionsPartView.element)),
				editorIndex: splitViews.findIndex(view => view.contains(editorPartView.element)),
			};
		};

		const centered = getDividerPosition();
		const getView = (view: object): TestPartView => {
			if (!(view instanceof TestPartView)) {
				throw new Error('Expected a test part view');
			}
			return view;
		};
		const alignmentHost: IPanelAlignmentTestHarness = {
			isEditorPaneVisible: () => true,
			agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
			_panelAlignment: 'center',
			partVisibility: { customViewGrid: false },
			_customViewAllowsPanel: false,
			panelPartView: views.get(Parts.PANEL_PART)!,
			sessionsPartView,
			editorPartView,
			customViewGridPartView: views.get(Parts.CUSTOM_VIEW_GRID_PART)!,
			workbenchGrid: {
				element: grid.element,
				isViewVisible: view => grid.isViewVisible(getView(view)),
				isViewMaximized: view => grid.isViewMaximized(getView(view)),
				getViewSize: view => grid.getViewSize(getView(view)),
				getViewCachedVisibleSize: view => grid.getViewCachedVisibleSize(getView(view)),
				moveView: (view, size, referenceView, direction) => grid.moveView(getView(view), size, getView(referenceView), direction),
				resizeView: (view, size) => grid.resizeView(getView(view), size),
				exitMaximizedView: () => grid.exitMaximizedView(),
			},
			mainContainer: root,
			getMaximumEditorDimensions: () => ({ width: 1200, height: 500 }),
			storageService: { store: () => { } },
			_onDidChangePanelAlignment: { fire: () => { } },
			_runWithEditorResizeSyncSuspended: fn => fn(),
			_layoutGrid: () => grid.layout(1200, 800),
			hasFocus: () => false,
			focusPart: () => { },
		};
		Object.setPrototypeOf(alignmentHost, Workbench.prototype);
		setPanelAlignment.call(alignmentHost, 'justify');

		assert.deepStrictEqual({ centered, justified: getDividerPosition() }, {
			centered: { dividerCount: 1, dividerIndex: 1, sessionsIndex: 1, editorIndex: 2 },
			justified: { dividerCount: 1, dividerIndex: 0, sessionsIndex: 0, editorIndex: 1 },
		});
	});

	test('restores the focused grid descendant after panel alignment reparents it', () => {
		const root = append(mainWindow.document.body, $('.agent-sessions-workbench'));
		const sessionsContainer = append(root, $('.part.sessionspart'));
		const input = append(sessionsContainer, $('input'));
		const panelPartView = {};
		const editorPartView = {};
		const sessionsPartView = {};
		const customViewGridPartView = {};
		const focusedParts: Parts[] = [];
		let reparented = false;
		const host: IPanelAlignmentTestHarness = {
			isEditorPaneVisible: () => true,
			agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
			_panelAlignment: 'justify',
			partVisibility: { customViewGrid: false },
			_customViewAllowsPanel: false,
			panelPartView,
			editorPartView,
			sessionsPartView,
			customViewGridPartView,
			workbenchGrid: {
				element: root,
				isViewVisible: () => true,
				isViewMaximized: () => false,
				getViewSize: view => view === panelPartView ? { width: 1200, height: 320 } : { width: 640, height: 800 },
				getViewCachedVisibleSize: () => undefined,
				moveView: () => {
					if (!reparented) {
						reparented = true;
						sessionsContainer.remove();
						root.appendChild(sessionsContainer);
					}
				},
				resizeView: () => { },
				exitMaximizedView: () => { },
			},
			mainContainer: root,
			getMaximumEditorDimensions: () => ({ width: 1200, height: 500 }),
			storageService: { store: () => { } },
			_onDidChangePanelAlignment: { fire: () => { } },
			_runWithEditorResizeSyncSuspended: fn => fn(),
			_layoutGrid: () => { },
			hasFocus: part => part === Parts.SESSIONS_PART,
			focusPart: part => focusedParts.push(part),
		};
		Object.setPrototypeOf(host, Workbench.prototype);

		store.add(toDisposable(() => root.remove()));
		input.focus();
		setPanelAlignment.call(host, 'center');

		assert.deepStrictEqual({
			activeElement: mainWindow.document.activeElement,
			focusedParts,
		}, {
			activeElement: input,
			focusedParts: [],
		});
	});

	test('panel maximization moves focus from the editor and preserves its restorable width', () => {
		const root = append(mainWindow.document.body, $('.agent-sessions-workbench'));
		store.add(toDisposable(() => root.remove()));
		const panelPartView = { element: append(root, $('.part.panel')) };
		const editorPartView = { element: append(root, $('.part.editor')) };
		const input = append(editorPartView.element, $('input'));
		const terminal = append(panelPartView.element, $('textarea'));
		const titleBarPartView = {};
		const sideBarPartView = {};
		const calls: string[] = [];
		const resizes: IViewSize[] = [];
		let editorVisible = true;
		let editorResizeSyncSuspended = false;
		let maximized = false;
		const host: IPanelMaximizationTestHarness = {
			focusPart: part => {
				if (part === Parts.PANEL_PART) {
					terminal.focus();
				}
			},
			panelPartView,
			editorPartView,
			titleBarPartView,
			sideBarPartView,
			workbenchGrid: {
				isViewMaximized: view => view === panelPartView && maximized,
				isViewVisible: view => view === editorPartView && editorVisible,
				getViewSize: () => ({ width: 578, height: 800 }),
				maximizeView: () => {
					calls.push(`maximize:${editorResizeSyncSuspended}`);
					maximized = true;
				},
				resizeView: (view, size) => {
					calls.push(`resize:${view === editorPartView}:${editorResizeSyncSuspended}`);
					resizes.push(size);
				},
				exitMaximizedView: () => {
					calls.push(`restore:${editorResizeSyncSuspended}`);
					maximized = false;
				},
			},
			_runWithEditorResizeSyncSuspended: fn => {
				editorResizeSyncSuspended = true;
				try {
					fn();
				} finally {
					editorResizeSyncSuspended = false;
				}
			},
			isPanelMaximized: () => maximized,
		};

		input.focus();
		toggleMaximizedPanel.call(host);
		assert.strictEqual(mainWindow.document.activeElement, terminal);
		const visibleEditorState = host._panelMaximizedEditorState;
		toggleMaximizedPanel.call(host);
		const restoredEditorState = host._panelMaximizedEditorState;
		editorVisible = false;
		toggleMaximizedPanel.call(host);
		const hiddenEditorState = host._panelMaximizedEditorState;

		assert.deepStrictEqual({
			calls,
			resizes,
			visibleEditorState,
			restoredEditorState,
			hiddenEditorState,
		}, {
			calls: ['maximize:true', 'restore:true', 'resize:true:true', 'maximize:true'],
			resizes: [{ width: 578, height: 800 }],
			visibleEditorState: { width: 578 },
			restoredEditorState: undefined,
			hiddenEditorState: { width: undefined },
		});
	});

	test('forwards panel maximization after the Grid commits its state', () => {
		const localStore = store.add(new DisposableStore());
		const panel = localStore.add(new TestView(50, Number.MAX_VALUE, 50, Number.MAX_VALUE));
		const editor = localStore.add(new TestView(50, Number.MAX_VALUE, 50, Number.MAX_VALUE));
		const grid = localStore.add(new Grid(panel));
		grid.addView(editor, Sizing.Distribute, panel, Direction.Up);
		grid.layout(800, 600);
		const notifications: { partId: Parts; visible: boolean; maximized: boolean }[] = [];
		const host = {
			workbenchGrid: grid,
			_register: <T extends IDisposable>(disposable: T) => localStore.add(disposable),
			_fireDidChangePartVisibility: (partId: Parts, visible: boolean) => {
				notifications.push({ partId, visible, maximized: grid.hasMaximizedView() });
			},
			isVisible: () => true,
		};
		registerGridMaximizationListener.call(host);

		grid.maximizeView(panel);
		grid.exitMaximizedView();

		assert.deepStrictEqual(notifications, [
			{ partId: Parts.PANEL_PART, visible: true, maximized: true },
			{ partId: Parts.PANEL_PART, visible: true, maximized: false },
		]);
	});

	test('round trips a detail-only pane and preserves hidden views through panel maximization', () => {
		const store = new DisposableStore();
		try {
			const host = createHost({ single: true, partVisibility: { sidebar: false, editor: false, auxiliaryBar: true, panel: true } }) as IGridDescriptorTestHarness;
			host.layoutPolicy = {
				getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
				viewportClass: { get: () => 'desktop' },
			};
			host.titleBarPartView = { minimumHeight: 30 };

			const descriptor = createDesktopGridDescriptor.call(host, 1200, 800);
			const views = new Map<Parts, TestPartView>();
			const grid = store.add(SerializableGrid.deserialize(descriptor, {
				fromJSON: ({ type }: { type: Parts }) => {
					const view = store.add(new TestPartView(type));
					views.set(type, view);
					return view;
				},
			}, { proportionalLayout: false }));
			grid.layout(1200, 800);

			const getView = (view: object): TestPartView => {
				if (!(view instanceof TestPartView)) {
					throw new Error('Expected a test part view');
				}
				return view;
			};
			const alignmentHost: IPanelAlignmentTestHarness = {
				isEditorPaneVisible: () => true,
				agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
				_panelAlignment: 'justify',
				partVisibility: { customViewGrid: false },
				_customViewAllowsPanel: false,
				panelPartView: views.get(Parts.PANEL_PART)!,
				sessionsPartView: views.get(Parts.SESSIONS_PART)!,
				editorPartView: views.get(Parts.EDITOR_PART)!,
				customViewGridPartView: views.get(Parts.CUSTOM_VIEW_GRID_PART)!,
				workbenchGrid: {
					isViewVisible: view => grid.isViewVisible(getView(view)),
					isViewMaximized: view => grid.isViewMaximized(getView(view)),
					getViewSize: view => grid.getViewSize(getView(view)),
					getViewCachedVisibleSize: view => grid.getViewCachedVisibleSize(getView(view)),
					moveView: (view, size, referenceView, direction) => grid.moveView(getView(view), size, getView(referenceView), direction),
					resizeView: (view, size) => grid.resizeView(getView(view), size),
					exitMaximizedView: () => grid.exitMaximizedView(),
				},
				mainContainer: { classList: { toggle: () => { } } },
				getMaximumEditorDimensions: () => ({ width: 1200, height: 500 }),
				storageService: { store: () => { } },
				_onDidChangePanelAlignment: { fire: () => { } },
				_runWithEditorResizeSyncSuspended: fn => fn(),
				_layoutGrid: () => grid.layout(1200, 800),
				hasFocus: () => false,
				focusPart: () => { },
			};
			Object.setPrototypeOf(alignmentHost, Workbench.prototype);

			const getDimensions = () => ({
				sessionsWidth: grid.getViewSize(views.get(Parts.SESSIONS_PART)!).width,
				sidePaneWidth: grid.getViewSize(views.get(Parts.EDITOR_PART)!).width,
				panelHeight: grid.getViewSize(views.get(Parts.PANEL_PART)!).height,
				sidebarVisible: grid.isViewVisible(views.get(Parts.SIDEBAR_PART)!),
				customViewVisible: grid.isViewVisible(views.get(Parts.CUSTOM_VIEW_GRID_PART)!),
				panelMaximized: grid.isViewMaximized(views.get(Parts.PANEL_PART)!),
			});
			const initialDimensions = getDimensions();
			setPanelAlignment.call(alignmentHost, 'center');
			const center = getPartTopology(grid.serialize().root);
			const centerDimensions = getDimensions();
			grid.maximizeView(views.get(Parts.PANEL_PART)!, [views.get(Parts.TITLEBAR_PART)!, views.get(Parts.SIDEBAR_PART)!]);
			grid.exitMaximizedView();
			const restoredCenterDimensions = getDimensions();
			grid.maximizeView(views.get(Parts.PANEL_PART)!, [views.get(Parts.TITLEBAR_PART)!, views.get(Parts.SIDEBAR_PART)!]);
			alignmentHost._panelMaximizedEditorState = { width: centerDimensions.sidePaneWidth };
			setPanelAlignment.call(alignmentHost, 'justify');
			const justifyDimensions = getDimensions();

			assert.deepStrictEqual({
				center,
				justify: getPartTopology(grid.serialize().root),
				dimensions: { initial: initialDimensions, center: centerDimensions, restoredCenter: restoredCenterDimensions, justify: justifyDimensions },
			}, {
				center: [
					Parts.TITLEBAR_PART,
					[
						Parts.SIDEBAR_PART,
						[Parts.SESSIONS_PART, Parts.PANEL_PART],
						Parts.EDITOR_PART,
						Parts.CUSTOM_VIEW_GRID_PART,
					],
				],
				justify: [
					Parts.TITLEBAR_PART,
					[
						Parts.SIDEBAR_PART,
						[
							[Parts.SESSIONS_PART, Parts.EDITOR_PART, Parts.CUSTOM_VIEW_GRID_PART],
							Parts.PANEL_PART,
						],
					],
				],
				dimensions: {
					initial: { ...initialDimensions },
					center: { ...initialDimensions },
					restoredCenter: { ...initialDimensions },
					justify: { ...initialDimensions },
				},
			});
		} finally {
			store.dispose();
		}
	});

	test('round trips panel alignment while a custom view covers the sessions and editor', () => {
		const descriptorHost = createHost({ single: true, partVisibility: { sidebar: true, sessions: false, editor: false, auxiliaryBar: false, panel: true, customViewGrid: true } }) as IGridDescriptorTestHarness;
		descriptorHost._customViewAllowsPanel = true;
		descriptorHost._customViewPanelVisible = true;
		descriptorHost.layoutPolicy = {
			getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
			viewportClass: { get: () => 'desktop' },
		};
		descriptorHost.titleBarPartView = { minimumHeight: 30 };
		const views = new Map<Parts, TestPartView>();
		const grid = store.add(SerializableGrid.deserialize(createDesktopGridDescriptor.call(descriptorHost, 1200, 800), {
			fromJSON: ({ type }: { type: Parts }) => {
				const view = store.add(new TestPartView(type));
				views.set(type, view);
				return view;
			},
		}, { proportionalLayout: false }));
		grid.layout(1200, 800);
		const getView = (view: object): TestPartView => {
			if (!(view instanceof TestPartView)) {
				throw new Error('Expected a test part view');
			}
			return view;
		};
		const host: IPanelAlignmentTestHarness = {
			agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
			isEditorPaneVisible: () => false,
			_panelAlignment: 'justify',
			partVisibility: { customViewGrid: true },
			_customViewAllowsPanel: true,
			_customViewPanelVisible: true,
			panelPartView: views.get(Parts.PANEL_PART)!,
			sessionsPartView: views.get(Parts.SESSIONS_PART)!,
			editorPartView: views.get(Parts.EDITOR_PART)!,
			customViewGridPartView: views.get(Parts.CUSTOM_VIEW_GRID_PART)!,
			workbenchGrid: {
				isViewVisible: view => grid.isViewVisible(getView(view)),
				isViewMaximized: view => grid.isViewMaximized(getView(view)),
				getViewSize: view => grid.getViewSize(getView(view)),
				getViewCachedVisibleSize: view => grid.getViewCachedVisibleSize(getView(view)),
				moveView: (view, size, referenceView, direction) => grid.moveView(getView(view), size, getView(referenceView), direction),
				resizeView: (view, size) => grid.resizeView(getView(view), size),
				exitMaximizedView: () => grid.exitMaximizedView(),
			},
			mainContainer: { classList: { toggle: () => { } } },
			getMaximumEditorDimensions: () => ({ width: 1200, height: 500 }),
			storageService: { store: () => { } },
			_onDidChangePanelAlignment: { fire: () => { } },
			_runWithEditorResizeSyncSuspended: fn => fn(),
			_layoutGrid: () => grid.layout(1200, 800),
			hasFocus: () => false,
			focusPart: () => { },
		};
		Object.setPrototypeOf(host, Workbench.prototype);
		const snapshot = () => ({
			topology: getPartTopology(grid.serialize().root),
			panel: grid.getViewSize(views.get(Parts.PANEL_PART)!),
			customView: grid.getViewSize(views.get(Parts.CUSTOM_VIEW_GRID_PART)!),
			sidebar: grid.getViewSize(views.get(Parts.SIDEBAR_PART)!),
		});
		const initial = snapshot();
		setPanelAlignment.call(host, 'center');
		setPanelAlignment.call(host, 'justify');

		assert.deepStrictEqual(snapshot(), initial);
	});

	test('desktop restores the bottom panel height after navigating through Quick Chat', () => {
		const desktop = createHost({ single: true, panelHeight: 520, panelHeightOnEditorShow: 77, partVisibility: { panel: true, editor: true, auxiliaryBar: true } });

		desktop._editorPartAutoVisibilitySuppressionCount = 1;
		setPanelHidden.call(desktop, true);
		setEditorHidden.call(desktop, true);
		desktop.setAuxiliaryBarHidden(true);
		desktop._editorPartAutoVisibilitySuppressionCount = 0;
		setPanelHidden.call(desktop, false);
		desktop.setAuxiliaryBarHidden(false);
		setEditorHidden.call(desktop, false);

		assert.strictEqual(desktop.workbenchGrid.getViewSize(desktop.panelPartView).height, 520);
	});

	// --- Custom view grid ---------------------------------------------------

	test('showing a custom view hides the sessions grid, editor, side panel and panel', () => {
		const host = createHost({ partVisibility: { editor: true, auxiliaryBar: true, panel: true, sessions: true } });
		const descriptor = {};

		applyCustomViewGridVisibility.call(host, descriptor);

		assert.deepStrictEqual({
			renderedCustomViews: host.renderedCustomViews,
			customViewGridVisible: isVisible.call(host, Parts.CUSTOM_VIEW_GRID_PART),
			sessions: isVisible.call(host, Parts.SESSIONS_PART),
			editor: isVisible.call(host, Parts.EDITOR_PART),
			auxiliaryBar: isVisible.call(host, Parts.AUXILIARYBAR_PART),
			panel: isVisible.call(host, Parts.PANEL_PART),
			sideBar: isVisible.call(host, Parts.SIDEBAR_PART),
			gridNodes: {
				customViewGrid: host.gridVisibility.get(host.customViewGridPartView),
				sessions: host.gridVisibility.get(host.sessionsPartView),
				editor: host.gridVisibility.get(host.editorPartView),
				panel: host.gridVisibility.get(host.panelPartView),
			},
			events: host.events,
			focusedParts: host.focusedParts,
		}, {
			renderedCustomViews: [descriptor],
			customViewGridVisible: true,
			sessions: false,
			editor: false,
			auxiliaryBar: false,
			panel: false,
			sideBar: true,
			gridNodes: {
				customViewGrid: true,
				sessions: false,
				editor: false,
				panel: false,
			},
			events: [
				{ partId: Parts.CUSTOM_VIEW_GRID_PART, visible: true },
				{ partId: Parts.SESSIONS_PART, visible: false },
				{ partId: Parts.EDITOR_PART, visible: false },
				{ partId: Parts.AUXILIARYBAR_PART, visible: false },
				{ partId: Parts.PANEL_PART, visible: false },
			],
			focusedParts: [Parts.CUSTOM_VIEW_GRID_PART],
		});
	});

	test('a desktop custom view starts with the panel closed and does not change the session panel preference', () => {
		const host = createHost({ single: true, partVisibility: { panel: true, sessions: true } });
		const descriptor = { id: 'view' };

		applyCustomViewGridVisibility.call(host, descriptor);
		const initialPanelVisible = isVisible.call(host, Parts.PANEL_PART);
		setPanelHidden.call(host, false);
		const explicitlyOpened = isVisible.call(host, Parts.PANEL_PART);
		applyCustomViewGridVisibility.call(host, { id: 'other' });
		const otherViewPanelVisible = isVisible.call(host, Parts.PANEL_PART);
		applyCustomViewGridVisibility.call(host, undefined);

		assert.deepStrictEqual({
			initialPanelVisible,
			explicitlyOpened,
			otherViewPanelVisible,
			sessionPanelRestored: isVisible.call(host, Parts.PANEL_PART),
			savedPreferences: host.counts.save,
		}, {
			initialPanelVisible: false,
			explicitlyOpened: true,
			otherViewPanelVisible: false,
			sessionPanelRestored: true,
			savedPreferences: 0,
		});
	});

	test('a phone custom view keeps the panel closed even when the panel command runs', () => {
		const host = createHost({ single: true, partVisibility: { panel: true, sessions: true } });

		applyCustomViewGridVisibility.call(host, { id: 'view' }, true);
		setPanelHidden.call(host, false);

		assert.strictEqual(isVisible.call(host, Parts.PANEL_PART), false);
	});

	test('startup does not open the remembered session panel over a restored custom view', () => {
		const host = createHost({
			single: true,
			partVisibility: { sidebar: false, panel: true, auxiliaryBar: false, sessions: true },
			viewDescriptorService: { getDefaultViewContainer: () => ({ id: 'default' }) },
		});
		const opened: ViewContainerLocation[] = [];
		Object.assign(host.paneCompositeService, {
			openPaneComposite: (_id: string, location: ViewContainerLocation) => { opened.push(location); },
		});
		applyCustomViewGridVisibility.call(host, { id: 'view' });
		const restoreParts = Reflect.get(Workbench.prototype, 'restoreParts') as (this: ITestWorkbench) => void;
		restoreParts.call(host);

		assert.deepStrictEqual(opened, []);
	});
	test('a centered panel only moves below a custom view once it shows there, next to shown views, preserving editor constraints', () => {
		const host = createHost({ single: true, partVisibility: { editor: true, panel: true, sessions: true } }) as ITestWorkbench & IPanelAlignmentTestHarness;
		host._panelAlignment = 'center';
		host.paneCompositeService.getActivePaneComposite = () => ({});
		host.paneCompositeService.hideActivePaneComposite = () => { };
		host.storageService = { store: () => { } };
		host._onDidChangePanelAlignment = { fire: () => { } };
		host._layoutGrid = () => { };
		const moves: string[] = [];
		host.workbenchGrid.moveView = (_view, _size, referenceView) => {
			// The grid sizes the panel's new column from the view it splits, which is empty while that view is hidden.
			const target = `${referenceView === host.customViewGridPartView ? 'customView' : 'sessions'}${host.gridVisibility.get(referenceView) === false ? ' (hidden)' : ''}`;
			moves.push(host._maximumEditorDimensionsOverride ? target : `${target} (unconstrained)`);
		};
		const step = (name: string, fn: () => void) => {
			fn();
			return `${name}: ${moves.splice(0).join(', ') || 'none'}`;
		};

		const steps = [
			step('open', () => applyCustomViewGridVisibility.call(host, { id: 'view' })),
			step('show panel', () => setPanelHidden.call(host, false)),
			step('hide and show panel', () => { setPanelHidden.call(host, true); setPanelHidden.call(host, false); }),
			step('switch view', () => applyCustomViewGridVisibility.call(host, { id: 'other' })),
			step('close', () => applyCustomViewGridVisibility.call(host, undefined)),
			step('open and close', () => { applyCustomViewGridVisibility.call(host, { id: 'view' }); applyCustomViewGridVisibility.call(host, undefined); }),
			step('center the panel in a custom view', () => {
				host._panelAlignment = 'justify';
				applyCustomViewGridVisibility.call(host, { id: 'view' });
				setPanelAlignment.call(host, 'center');
			}),
			step('close after centering', () => applyCustomViewGridVisibility.call(host, undefined)),
		];

		assert.deepStrictEqual({ steps, overrideAfterMoves: host._maximumEditorDimensionsOverride }, {
			steps: [
				'open: none',
				'show panel: customView',
				'hide and show panel: none',
				'switch view: none',
				'close: sessions',
				'open and close: none',
				'center the panel in a custom view: customView',
				'close after centering: sessions',
			],
			overrideAfterMoves: undefined,
		});
	});

	test('a custom view leaves the heights of the chat and the centered panel below it as they were', () => {
		const host = createHost({ single: true, partVisibility: { sidebar: true, sessions: true, editor: false, auxiliaryBar: false, panel: true } }) as IGridDescriptorTestHarness & IPanelAlignmentTestHarness;
		host._panelAlignment = 'center';
		host.layoutPolicy = {
			getPartSizes: () => ({ sideBarSize: 280, auxiliaryBarSize: 340, panelSize: 300 }),
			viewportClass: { get: () => 'desktop' },
		};
		host.titleBarPartView = { minimumHeight: 30 };
		const views = new Map<Parts, TestPartView>();
		const grid = store.add(SerializableGrid.deserialize(createDesktopGridDescriptor.call(host, 1200, 800), {
			fromJSON: ({ type }: { type: Parts }) => {
				const view = store.add(new TestPartView(type));
				views.set(type, view);
				return view;
			},
		}, { proportionalLayout: false }));
		grid.layout(1200, 800);
		// Views the grid does not hold, such as the docked side panel, stay hidden.
		const gridView = (view: object) => view instanceof TestPartView ? view : undefined;
		Object.assign(host, {
			_panelBelowCustomView: false,
			sessionsPartView: views.get(Parts.SESSIONS_PART),
			panelPartView: views.get(Parts.PANEL_PART),
			editorPartView: views.get(Parts.EDITOR_PART),
			customViewGridPartView: views.get(Parts.CUSTOM_VIEW_GRID_PART),
			workbenchGrid: {
				getViewSize: (view: object) => { const v = gridView(view); return v ? grid.getViewSize(v) : { width: 0, height: 0 }; },
				isViewVisible: (view: object) => { const v = gridView(view); return !!v && grid.isViewVisible(v); },
				getViewCachedVisibleSize: (view: object) => { const v = gridView(view); return v ? grid.getViewCachedVisibleSize(v) : undefined; },
				setViewVisible: (view: object, visible: boolean) => { const v = gridView(view); if (v) { grid.setViewVisible(v, visible); } },
				resizeView: (view: object, size: IViewSize) => { const v = gridView(view); if (v) { grid.resizeView(v, size); } },
			},
		});
		const heights = () => ({ sessions: grid.getViewSize(views.get(Parts.SESSIONS_PART)!).height, panel: grid.getViewSize(views.get(Parts.PANEL_PART)!).height });

		const initial = heights();
		applyCustomViewGridVisibility.call(host, { id: 'view' });
		applyCustomViewGridVisibility.call(host, undefined);

		assert.deepStrictEqual(heights(), initial);
	});

	test('responsive panel availability changes preserve focus outside the panel', () => {
		const host = createHost({ single: true, focusedPart: Parts.EDITOR_PART, partVisibility: { panel: true, sessions: true } });
		const descriptor = { id: 'view' };
		applyCustomViewGridVisibility.call(host, descriptor, false);
		host.focusedParts.splice(0);

		applyCustomViewGridVisibility.call(host, descriptor, true);

		assert.deepStrictEqual(host.focusedParts, []);
	});

	test('closing the panel from a custom view returns focus to that view', () => {
		const host = createHost({ single: true, focusedPart: Parts.PANEL_PART, partVisibility: { panel: true, sessions: true } });
		host.paneCompositeService.getActivePaneComposite = () => ({});
		host.paneCompositeService.hideActivePaneComposite = () => { };
		applyCustomViewGridVisibility.call(host, { id: 'view' });
		setPanelHidden.call(host, false);

		setPanelHidden.call(host, true);

		assert.strictEqual(host.focusedParts.at(-1), Parts.CUSTOM_VIEW_GRID_PART);
	});

	test('opening and closing a custom view swaps the real grid cards without vertical motion', async () => {
		const disposables = store.add(new DisposableStore());
		const root = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.noeditorpane.noauxiliarybar.nopanel.nocustomviewgrid'));
		disposables.add(toDisposable(() => root.remove()));
		root.style.cssText = 'position: fixed; top: 0; left: 0; width: 800px; height: 600px;';
		const sessionsPartView = disposables.add(new TestPartView(Parts.SESSIONS_PART));
		sessionsPartView.element.classList.add('part', 'sessionspart', 'agents-part-card', 'agents-card-surface');
		const customViewGridPartView = disposables.add(new TestPartView(Parts.CUSTOM_VIEW_GRID_PART));
		customViewGridPartView.element.classList.add('part', 'customviewgridpart', 'agents-part-card', 'agents-card-surface');
		const grid = disposables.add(new Grid(sessionsPartView));
		grid.addView(customViewGridPartView, Sizing.Distribute, sessionsPartView, Direction.Right);
		grid.setViewVisible(customViewGridPartView, false);
		root.appendChild(grid.element);
		grid.layout(800, 600);

		const isCardView = (view: object): view is TestPartView => view === sessionsPartView || view === customViewGridPartView;
		const host = createHost({ partVisibility: { editor: false, auxiliaryBar: false, panel: false, sessions: true } });
		Object.assign(host, {
			mainContainer: root,
			sessionsPartView,
			customViewGridPartView,
			workbenchGrid: {
				getViewSize: (view: object) => isCardView(view) ? grid.getViewSize(view) : { width: 0, height: 600 },
				isViewVisible: (view: object) => isCardView(view) && grid.isViewVisible(view),
				setViewVisible: (view: object, visible: boolean) => {
					if (isCardView(view)) {
						grid.setViewVisible(view, visible);
					}
				},
				resizeView: (view: object, size: IViewSize) => {
					if (isCardView(view)) {
						grid.resizeView(view, size);
					}
				},
			},
		});
		const nextFrame = () => new Promise<void>(resolve => disposables.add(scheduleAtNextAnimationFrame(mainWindow, resolve)));
		await nextFrame();
		sessionsPartView.element.getAnimations().forEach(animation => animation.finish());
		await nextFrame();
		const initialTop = sessionsPartView.element.getBoundingClientRect().top;

		applyCustomViewGridVisibility.call(host, {});
		await nextFrame();
		const opened = {
			topDelta: customViewGridPartView.element.getBoundingClientRect().top - initialTop,
			animations: customViewGridPartView.element.getAnimations().length,
			sessionsVisible: grid.isViewVisible(sessionsPartView),
			customViewVisible: grid.isViewVisible(customViewGridPartView),
		};
		customViewGridPartView.element.getAnimations().forEach(animation => animation.finish());

		applyCustomViewGridVisibility.call(host, undefined);
		await nextFrame();
		const restored = {
			topDelta: sessionsPartView.element.getBoundingClientRect().top - initialTop,
			animations: sessionsPartView.element.getAnimations().length,
			sessionsVisible: grid.isViewVisible(sessionsPartView),
			customViewVisible: grid.isViewVisible(customViewGridPartView),
		};

		assert.deepStrictEqual({ opened, restored }, {
			opened: { topDelta: 0, animations: 0, sessionsVisible: false, customViewVisible: true },
			restored: { topDelta: 0, animations: 0, sessionsVisible: true, customViewVisible: false },
		});
	});

	test('suspends session content throughout the custom view grid swap', () => {
		const host = createHost();

		applyCustomViewGridVisibility.call(host, {});
		applyCustomViewGridVisibility.call(host, undefined);

		assert.deepStrictEqual(host.customViewTransitionSteps, [
			'content:false',
			'grid:customView:true',
			'grid:sessions:false',
			'grid:sessions:true',
			'grid:customView:false',
			'content:true',
		]);
	});

	test('keeps session content suspended when a custom view opens before grid creation', () => {
		const host = createHost();
		Object.assign(host, { workbenchGrid: undefined });

		applyCustomViewGridVisibility.call(host, {});
		const whileShown = [...host.customViewTransitionSteps];
		applyCustomViewGridVisibility.call(host, undefined);

		assert.deepStrictEqual({
			whileShown,
			afterHide: host.customViewTransitionSteps,
		}, {
			whileShown: ['content:false'],
			afterHide: ['content:false', 'content:true'],
		});
	});

	test('hiding the custom view restores the desired part visibility, including changes made while it was shown', () => {
		const host = createHost({ partVisibility: { editor: true, auxiliaryBar: true, panel: false, sessions: true } });

		applyCustomViewGridVisibility.call(host, {});

		// The layout controller reacts to a session switch while the custom view is
		// up: the desired state changes but nothing is rendered.
		setEditorHidden.call(host, true);
		const whileShown = {
			editor: isVisible.call(host, Parts.EDITOR_PART),
			editorNode: host.gridVisibility.get(host.editorPartView),
		};

		applyCustomViewGridVisibility.call(host, undefined);

		assert.deepStrictEqual({
			whileShown,
			customViewGridVisible: isVisible.call(host, Parts.CUSTOM_VIEW_GRID_PART),
			renderedCustomViewCount: host.renderedCustomViews.length,
			lastRenderedCustomView: host.renderedCustomViews[host.renderedCustomViews.length - 1],
			sessions: isVisible.call(host, Parts.SESSIONS_PART),
			editor: isVisible.call(host, Parts.EDITOR_PART),
			auxiliaryBar: isVisible.call(host, Parts.AUXILIARYBAR_PART),
			panel: isVisible.call(host, Parts.PANEL_PART),
			focusedSessions: host.focusedSessions,
		}, {
			whileShown: { editor: false, editorNode: false },
			customViewGridVisible: false,
			renderedCustomViewCount: 2,
			lastRenderedCustomView: undefined,
			sessions: true,
			editor: false,
			auxiliaryBar: true,
			panel: false,
			focusedSessions: 1,
		});
	});

	test('hiding the custom view restores the user-sized side pane', () => {
		const host = createHost({
			editorWidth: 694,
			customViewEditorSize: { width: 300, height: 600 },
			customViewAuxiliaryBarSize: { width: 150, height: 600 },
			partVisibility: { editor: true, auxiliaryBar: true, sessions: true }
		});

		applyCustomViewGridVisibility.call(host, {});
		const sizesWhileShown = {
			editor: host.workbenchGrid.getViewSize(host.editorPartView),
			auxiliaryBar: host.workbenchGrid.getViewSize(host.auxiliaryBarPartView),
		};
		applyCustomViewGridVisibility.call(host, undefined);

		assert.deepStrictEqual({
			sizesWhileShown,
			restoredEditorSize: host.workbenchGrid.getViewSize(host.editorPartView),
			restoredAuxiliaryBarSize: host.workbenchGrid.getViewSize(host.auxiliaryBarPartView),
			resizes: host.resizes,
		}, {
			sizesWhileShown: {
				editor: { width: 300, height: 600 },
				auxiliaryBar: { width: 150, height: 600 },
			},
			restoredEditorSize: { width: 694, height: 600 },
			restoredAuxiliaryBarSize: { width: 300, height: 600 },
			resizes: [
				{ width: 300, height: 600 },
				{ width: 694, height: 600 },
			],
		});
	});

	test('swapping to another custom view re-renders and focuses it without touching the layout', () => {
		const host = createHost({ partVisibility: { editor: true, auxiliaryBar: true, sessions: true } });
		const first = {};
		const second = {};

		applyCustomViewGridVisibility.call(host, first);
		const eventsAfterShow = host.events.length;
		applyCustomViewGridVisibility.call(host, second);

		assert.deepStrictEqual({
			renderedCustomViews: host.renderedCustomViews,
			customViewGridVisible: isVisible.call(host, Parts.CUSTOM_VIEW_GRID_PART),
			sessions: isVisible.call(host, Parts.SESSIONS_PART),
			eventsAfterSwap: host.events.length - eventsAfterShow,
			focusedParts: host.focusedParts,
		}, {
			renderedCustomViews: [first, second],
			customViewGridVisible: true,
			sessions: false,
			eventsAfterSwap: 0,
			focusedParts: [Parts.CUSTOM_VIEW_GRID_PART, Parts.CUSTOM_VIEW_GRID_PART],
		});
	});

	test('tracks the custom view in the phone navigation stack and drops it when leaving phone layout', () => {
		const host = createHost();
		host.layoutPolicy.viewportClass.get = () => 'phone';

		applyCustomViewGridVisibility.call(host, {});
		const onPhone = [...host.mobileNavLayers];

		// Rotating back to a desktop-class viewport must not leave a stale entry behind.
		host.layoutPolicy.viewportClass.get = () => 'desktop';
		updateMobileCustomViewNavigation.call(host);

		assert.deepStrictEqual({ onPhone, afterLeavingPhone: host.mobileNavLayers }, {
			onPhone: ['customView'],
			afterLeavingPhone: [],
		});
	});

	test('the secondary side bar toggle is inert while a custom view is shown', () => {
		const host = createHost({ partVisibility: { auxiliaryBar: true } });

		applyCustomViewGridVisibility.call(host, {});
		toggleSecondarySideBar.call(host);

		assert.strictEqual(host.partVisibility.auxiliaryBar, true);
	});

	test('showing a custom view un-maximizes the editor so the sessions grid owns the row again on hide', () => {
		const host = createHost({ editorMaximize: true, partVisibility: { editor: true, auxiliaryBar: true, sessions: true } });
		setEditorMaximized.call(host as unknown as IMaximizeTestHarness, true);

		applyCustomViewGridVisibility.call(host, {});
		const whileShown = {
			editorMaximized: host._editorMaximized,
			sessions: isVisible.call(host, Parts.SESSIONS_PART),
			customViewGrid: isVisible.call(host, Parts.CUSTOM_VIEW_GRID_PART),
		};

		applyCustomViewGridVisibility.call(host, undefined);

		assert.deepStrictEqual({
			whileShown,
			sessions: isVisible.call(host, Parts.SESSIONS_PART),
			customViewGrid: isVisible.call(host, Parts.CUSTOM_VIEW_GRID_PART),
		}, {
			whileShown: { editorMaximized: false, sessions: false, customViewGrid: true },
			sessions: true,
			customViewGrid: false,
		});
	});

	// --- Persistence gating -------------------------------------------------

	test('does not restore saved desktop part visibility on phone layout', () => {
		let getCalled = false;
		const workbench = createWorkbenchHarness();
		workbench.layoutPolicy.viewportClass.get = () => 'phone';
		const storageService = {
			get: () => {
				getCalled = true;
				return JSON.stringify({ editor: true, auxiliaryBar: true, sidebar: true });
			},
			remove: () => { },
		};

		const restored = loadPartVisibility.call(workbench, storageService);

		assert.deepStrictEqual(restored, {});
		assert.strictEqual(getCalled, false);
	});

	test('restores saved desktop part visibility outside phone layout', () => {
		const workbench = createWorkbenchHarness();
		workbench.layoutPolicy.viewportClass.get = () => 'desktop';
		const storageService = {
			get: () => JSON.stringify({ editor: true, auxiliaryBar: false, sidebar: false }),
			remove: () => { },
		};

		const restored = loadPartVisibility.call(workbench, storageService);

		assert.deepStrictEqual(restored, { editor: true, auxiliaryBar: false, sidebar: false });
	});

	test('does not persist part visibility on phone layout', () => {
		let storeCalled = false;
		const workbench = createWorkbenchHarness();
		workbench.layoutPolicy.viewportClass.get = () => 'phone';
		workbench.storageService.store = () => {
			storeCalled = true;
		};

		savePartVisibility.call(workbench);

		assert.strictEqual(storeCalled, false);
	});

	test('restores saved panel visibility only in desktop mode', () => {
		function restoredPanel(desktop: boolean): boolean {
			const workbench = createWorkbenchHarness();
			workbench.agentWorkbenchLayout = desktop ? AgentWorkbenchLayout.Desktop : AgentWorkbenchLayout.Mobile;
			workbench.partVisibility.panel = false;
			workbench._loadPartVisibility = () => ({ panel: true });

			applyPersistedPartVisibility.call(workbench);
			return workbench.partVisibility.panel;
		}

		assert.deepStrictEqual(
			{ desktop: restoredPanel(true), mobile: restoredPanel(false) },
			{ desktop: true, mobile: false }
		);
	});

	test('restores a Sessions list that a side pane hid once that side pane was closed before reload', () => {
		function restoredSessionsList(editorVisible: boolean) {
			const workbench = createWorkbenchHarness();
			workbench._loadPartVisibility = () => ({ editor: editorVisible, auxiliaryBar: false, sidebar: false, sidebarHiddenForSidePane: true });

			applyPersistedPartVisibility.call(workbench);
			return { visible: workbench.partVisibility.sidebar, hiddenForSidePane: workbench._sidebarHiddenForSidePane };
		}

		assert.deepStrictEqual(
			{ sidePaneOpen: restoredSessionsList(true), sidePaneClosed: restoredSessionsList(false) },
			{ sidePaneOpen: { visible: false, hiddenForSidePane: true }, sidePaneClosed: { visible: true, hiddenForSidePane: false } }
		);
	});

	test('persists panel visibility only in desktop mode', () => {
		function persistedPanel(desktop: boolean): boolean | undefined {
			const workbench = createWorkbenchHarness();
			workbench.agentWorkbenchLayout = desktop ? AgentWorkbenchLayout.Desktop : AgentWorkbenchLayout.Mobile;
			workbench.partVisibility.panel = true;
			let stored: { panel?: boolean } | undefined;
			workbench.storageService.store = (_key, value) => { stored = JSON.parse(String(value)); };

			savePartVisibility.call(workbench);
			return stored?.panel;
		}

		assert.deepStrictEqual(
			{ desktop: persistedPanel(true), mobile: persistedPanel(false) },
			{ desktop: true, mobile: undefined }
		);
	});

	test('adds the container of each auxiliary window that opens, as the standard workbench does, so that what tracks every container tracks it too', () => {
		const opened = store.add(new Emitter<IAuxiliaryWindowOpenEvent>());
		const added = store.add(new Emitter<{ container: HTMLElement; disposables: DisposableStore }>());
		const containers: HTMLElement[] = [];
		const releasedWithWindow: boolean[] = [];
		store.add(added.event(({ container, disposables }) => {
			containers.push(container);
			disposables.add(toDisposable(() => releasedWithWindow.push(true)));
		}));
		store.add(addAuxiliaryWindowContainers({ onDidOpenAuxiliaryWindow: opened.event }, added));
		const container = document.createElement('div');
		const windowDisposables = new DisposableStore();
		opened.fire({ window: upcastPartial<IAuxiliaryWindow>({ container }), disposables: windowDisposables });
		windowDisposables.dispose();
		assert.deepStrictEqual({ added: containers.map(candidate => candidate === container), releasedWithWindow }, { added: [true], releasedWithWindow: [true] });
	});
});
