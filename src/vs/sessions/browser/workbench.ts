/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../workbench/browser/style.js';
import './media/style.css';
import './media/workbench.css';
import './media/phoneLayout.css';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { Emitter, Event, setGlobalLeakWarningThreshold } from '../../base/common/event.js';
import { addDisposableGenericMouseDownListener, addDisposableListener, EventType, getActiveDocument, getActiveElement, getClientArea, getWindow, getWindowId, getWindows, IDimension, isAncestorUsingFlowTo, isHTMLElement, size, Dimension, runWhenWindowIdle, scheduleAtNextAnimationFrame } from '../../base/browser/dom.js';
import { DeferredPromise, RunOnceScheduler } from '../../base/common/async.js';
import { isFullscreen, onDidChangeFullscreen, isChrome, isFirefox, isSafari } from '../../base/browser/browser.js';
import { mark } from '../../base/common/performance.js';
import { onUnexpectedError, setUnexpectedErrorHandler } from '../../base/common/errors.js';
import { isWindows, isLinux, isWeb, isNative, isMacintosh, isIOS } from '../../base/common/platform.js';
import { Parts, Position, PanelAlignment, IWorkbenchLayoutService, SINGLE_WINDOW_PARTS, MULTI_WINDOW_PARTS, IPartVisibilityChangeEvent, positionToString, LayoutSettings, ModernUIDensity, IPartsLayoutState } from '../../workbench/services/layout/browser/layoutService.js';
import { ILayoutOffsetInfo } from '../../platform/layout/browser/layoutService.js';
import { Part, moveEditorFocusToPanel, relayoutWorkbenchParts, updateSashEndpoints } from '../../workbench/browser/part.js';
import { Direction, ISerializableView, ISerializedGrid, ISerializedLeafNode, ISerializedNode, IViewSize, Orientation, SerializableGrid, Sizing } from '../../base/browser/ui/grid/grid.js';
import { IEditorGroupsService } from '../../workbench/services/editor/common/editorGroupsService.js';
import { ContentPart } from '../../workbench/browser/parts/editor/contentPart.js';
import { IEditorService } from '../../workbench/services/editor/common/editorService.js';
import { IPaneCompositePartService } from '../../workbench/services/panecomposite/browser/panecomposite.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../workbench/common/views.js';
import { createUnexpectedErrorHandler, ILogService } from '../../platform/log/common/log.js';
import { IInstantiationService, refineServiceDecorator, ServicesAccessor } from '../../platform/instantiation/common/instantiation.js';
import { ITitleService } from '../../workbench/services/title/browser/titleService.js';
import { mainWindow, CodeWindow } from '../../base/browser/window.js';
import { coalesce } from '../../base/common/arrays.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import { getSingletonServiceDescriptors } from '../../platform/instantiation/common/extensions.js';
import { ILifecycleService, LifecyclePhase, WillShutdownEvent } from '../../workbench/services/lifecycle/common/lifecycle.js';
import { IAuxiliaryWindowService } from '../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { IStorageService, WillSaveStateReason, StorageScope, StorageTarget } from '../../platform/storage/common/storage.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { IHostService } from '../../workbench/services/host/browser/host.js';
import { IDialogService } from '../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../platform/notification/common/notification.js';
import { NotificationService } from '../../workbench/services/notification/common/notificationService.js';
import { IHoverService, WorkbenchHoverDelegate } from '../../platform/hover/browser/hover.js';
import { setHoverDelegateFactory } from '../../base/browser/ui/hover/hoverDelegateFactory.js';
import { setBaseLayerHoverDelegate } from '../../base/browser/ui/hover/hoverDelegate2.js';
import { Registry } from '../../platform/registry/common/platform.js';
import { IWorkbenchContributionsRegistry, Extensions as WorkbenchExtensions } from '../../workbench/common/contributions.js';
import { IEditorFactoryRegistry, EditorExtensions, IEditorWillOpenEvent } from '../../workbench/common/editor.js';
import { alert, setARIAContainer, status } from '../../base/browser/ui/aria/aria.js';
import { localize } from '../../nls.js';
import { FontMeasurements } from '../../editor/browser/config/fontMeasurements.js';
import { createBareFontInfoFromRawSettings } from '../../editor/common/config/fontInfoFromSettings.js';
import { WorkbenchContextKeysHandler } from '../../workbench/browser/contextkeys.js';
import { PixelRatio } from '../../base/browser/pixelRatio.js';
import { AccessibilityProgressSignalScheduler } from '../../platform/accessibilitySignal/browser/progressAccessibilitySignalScheduler.js';
import { setProgressAccessibilitySignalScheduler } from '../../base/browser/ui/progressbar/progressAccessibilitySignal.js';
import { AccessibleViewRegistry } from '../../platform/accessibility/browser/accessibleViewRegistry.js';
import { NotificationAccessibleView } from '../../workbench/browser/parts/notifications/notificationAccessibleView.js';
import { NotificationsCenter } from '../../workbench/browser/parts/notifications/notificationsCenter.js';
import { NotificationsAlerts } from '../../workbench/browser/parts/notifications/notificationsAlerts.js';
import { NotificationsStatus } from '../../workbench/browser/parts/notifications/notificationsStatus.js';
import { registerNotificationCommands } from '../../workbench/browser/parts/notifications/notificationsCommands.js';
import { CommandsRegistry } from '../../platform/commands/common/commands.js';
import { NotificationsToasts } from '../../workbench/browser/parts/notifications/notificationsToasts.js';
import { COMPACT_NOTIFICATION_ROW_HEIGHT, DEFAULT_NOTIFICATION_ROW_HEIGHT, setNotificationRowHeight } from '../../workbench/browser/parts/notifications/notificationsViewer.js';
import { IMarkdownRendererService } from '../../platform/markdown/browser/markdownRenderer.js';
import { EditorMarkdownCodeBlockRenderer } from '../../editor/browser/widget/markdownRenderer/browser/editorMarkdownCodeBlockRenderer.js';
import { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';
import { TitleService } from './parts/titlebarPart.js';
import { EDITOR_PART_DEFAULT_WIDTH, EDITOR_PART_MINIMUM_WIDTH } from '../../workbench/browser/parts/sessions/editorPartSizing.js';
import { IContextKey, IContextKeyService } from '../../platform/contextkey/common/contextkey.js';
import { IsPhoneLayoutContext, DesktopLayoutContext, SessionActivityBarSizeContext } from '../../workbench/contrib/sessions/common/contextkeys.js';
import { MenuActivityBarSize } from '../../workbench/browser/parts/activitybar/menuActivityBar.js';
import { CustomViewAllowsPanelContext, CustomViewVisibleContext, EditorMaximizedContext } from '../common/agentsWindowContextKeys.js';
import { SessionsLayoutPolicy, ViewportClass } from './layoutPolicy.js';
import { ChatLayoutPresentation } from '../common/chatLayout.js';
import { AGENTS_CARD_SURFACE_CLASS, AGENTS_PART_CARD_CLASS, getSessionsPartFrameInset, getSidePaneFrameInset } from '../../workbench/browser/parts/sessions/agentsPartCard.js';
import { MobileNavigationStack } from './mobileNavigationStack.js';
import { CLOSE_MOBILE_SIDEBAR_DRAWER_COMMAND_ID, registerMobileSheetNavigation } from '../../workbench/contrib/sessions/browser/mobile/mobileSheetNavigation.js';
import { MobileTitlebarPart } from './parts/mobile/mobileTitlebarPart.js';
import { observeSessionActivityBarSize, registerSessionActivityBarExternalHost, SessionActivityBarColumn } from '../../workbench/browser/parts/sessions/sessionActivityBarHost.js';
import { getMobileViewportDimension, IMobileVisualViewport } from './parts/mobile/mobileVisualViewport.js';
import { autorun, derived, IObservable } from '../../base/common/observable.js';
import { ISessionsService } from '../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsPartService } from '../../workbench/services/sessions/browser/sessionsPartService.js';
import { ICustomViewService, ICustomViewDescriptor } from '../../workbench/contrib/sessions/browser/customView.js';
import { ICustomViewGridPartService } from '../services/customView/browser/customViewGridPartService.js';
import { ISessionsSetUpService } from './sessionsSetUpService.js';
import { AGENTS_FLOATING_PANEL_GAP } from '../../workbench/contrib/sessions/common/layoutConstants.js';
import { DetailsPosition, SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, SessionsListAutoHide } from '../../workbench/contrib/sessions/common/sessionConfig.js';
import { observableConfigValue } from '../../platform/observable/common/platformObservableUtils.js';
import { logSettingExperimentTrigger } from '../../platform/telemetry/common/experimentTrigger.js';
import { IThemeService } from '../../platform/theme/common/themeService.js';
import { ISizeService } from '../../platform/theme/common/sizeService.js';
import { agentsPanelsSpacing } from '../../platform/theme/common/sizeRegistry.js';
import { ITelemetryService } from '../../platform/telemetry/common/telemetry.js';
import { createMainWindowInstantiationService } from '../../workbench/services/sessions/browser/sessionHost.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService, ISessionsHostSidePane } from '../../workbench/services/sessions/browser/sessionsHostLayoutService.js';

// Two virtual rows share the item padding and button focus margins around 44px touch targets.
const PHONE_NOTIFICATION_ROW_HEIGHT = 56;
const SESSIONS_SIDE_PANE_DIVIDER_CLASS = 'sessions-side-pane-divider';
/** On the main container while the Session Activity Bar column shows. */
const SESSION_ACTIVITY_BAR_COLUMN_VISIBLE_CLASS = 'session-activity-bar-column-visible';

type SessionsWindowLayoutEvent = {
	layout: string;
};

type SessionsWindowLayoutClassification = {
	owner: 'sandy081';
	comment: 'Tracks the layout selected when an Agents window opens.';
	layout: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The Agents window layout selected at startup: mobile or sidePane.' };
};

//#region Workbench Options

export interface IWorkbenchOptions {
	/**
	 * Extra classes to be added to the workbench container.
	 */
	extraClasses?: string[];

	/** Wires the docked notification entry without importing it into the phone bundle. */
	connectNotificationsActivityBar?: (instantiationService: IInstantiationService, center: NotificationsCenter, status: NotificationsStatus) => IDisposable;
}

//#endregion

//#region Layout Classes

enum LayoutClasses {
	MODERN_UI_COMPACT = 'modern-ui-compact',
	MODERN_UI_TABS = 'modern-ui-tabs',
	MODERN_UI_NOTIFICATIONS_DIALOGS = 'modern-ui-notifications-dialogs',
	SIDEBAR_HIDDEN = 'nosidebar',
	MAIN_EDITOR_AREA_HIDDEN = 'nomaineditorarea',
	PANEL_HIDDEN = 'nopanel',
	AUXILIARYBAR_HIDDEN = 'noauxiliarybar',
	EDITOR_PANE_HIDDEN = 'noeditorpane',
	SESSIONS_HIDDEN = 'nosessionspart',
	CUSTOM_VIEW_GRID_HIDDEN = 'nocustomviewgrid',
	STATUSBAR_HIDDEN = 'nostatusbar',
	SHELL_GRADIENT_BACKGROUND = 'shell-gradient-background',
	FULLSCREEN = 'fullscreen',
	MAXIMIZED = 'maximized',
	PHONE_LAYOUT = 'phone-layout'
}

//#endregion

//#region Part Visibility State

/** Visibility of each workbench part in the Agents window layout. */
export interface IPartVisibilityState {
	sidebar: boolean;
	auxiliaryBar: boolean;
	editor: boolean;
	panel: boolean;
	sessions: boolean;
	customViewGrid: boolean;
}

interface IPartSizesState {
	sidebar?: number;
	auxiliaryBar?: number;
	sessions?: number;
	editor?: number;
	auxiliaryBarHeight?: number;
	panel?: number;
	/** The chat's share of the width it shares with the side pane, as the user last dragged it while the Sessions list auto-hid. */
	sidePaneChatShare?: number;
	/** Whether the user last chose the side pane's panel stop, rather than the editor stop or a width they dragged. */
	sidePanePanelStop?: boolean;
}

/** Opaque per-transition capture returned by `Workbench._prepareSideBarResize`. */
export interface ISideBarResizeContext { }

/** Current visibility state of the side pane and its constituent parts. */
export interface ISidePaneState {
	readonly editor: boolean;
	readonly auxiliaryBar: boolean;
}

/** Side-pane visibility before and after a completed toggle. */
export interface ISidePaneToggleEvent {
	readonly before: ISidePaneState;
	readonly after: ISidePaneState;
}

type AgentPanelAlignment = 'center' | 'justify';

/**
 * A stop of the side pane beside the chat, named by its width: narrow at the panel stop, which suits Details, and wide
 * at the editor stop, which suits editor content.
 */
export type SidePaneWidth = 'wide' | 'narrow';

export interface ISidePaneToggleOptions {
	/** Whether reopening a side pane that closed while its editor area was maximized maximizes it again. Defaults to true. */
	readonly restoreMaximized?: boolean;
	/**
	 * The stop that a closed side pane opens at, as {@link IAgentWorkbenchLayoutService.setSidePaneWidth} moves it there.
	 * The Sessions list makes room for the side pane at that stop.
	 */
	readonly stop?: SidePaneWidth;
}

/** A change of the Sessions list or the side pane that the other can follow, as `sessions.sidePane.autoHideSessionsList` links them. */
export type LinkedLayoutChange =
	| 'showSessionsList'
	| 'hideSessionsList'
	| 'openSidePane'
	| 'openSidePaneAtPanelStop'
	| 'openSidePaneAtEditorStop'
	| 'moveSidePaneToPanelStop'
	| 'moveSidePaneToEditorStop'
	| 'closeSidePane';

/** What the other of the Sessions list and the side pane does along with a {@link LinkedLayoutChange}. */
export type LinkedLayoutEffect = 'hideSessionsList' | 'showSessionsList' | 'narrowSidePane' | 'widenSidePane' | 'closeSidePane' | 'reopenSidePane';

//#endregion

export interface IAgentWorkbenchLayoutService extends IWorkbenchLayoutService, IDockedEditorLayout {
	getDetailsPosition(): DetailsPosition;
	setDetailsPosition(position: DetailsPosition): void;
	isAuxiliaryBarFloating(): boolean;
	setAuxiliaryBarFloating(floating: boolean): void;
	readonly onDidChangeAuxiliaryBarFloating: Event<boolean>;

	/**
	 * Sets how a user opening the side pane and showing the Sessions list make room for each other, as
	 * {@link SessionsListAutoHide} describes. A Sessions list hidden this way shows again when the side pane closes, even
	 * after this is set to `never`.
	 */
	setAutoHideSessionsList(mode: SessionsListAutoHide): void;

	isEditorMaximized(): boolean;
	setEditorMaximized(maximized: boolean): void;
	isEditorPaneVisible(): boolean;

	/** Whether the side pane (editor area and/or auxiliary bar) is visible. */
	isSidePaneVisible(): boolean;

	/** Fired synchronously before the side pane starts toggling. */
	readonly onWillToggleSidePane: Event<void>;

	/** Fired synchronously after the side pane finishes toggling. */
	readonly onDidToggleSidePane: Event<ISidePaneToggleEvent>;

	/**
	 * Toggle the side pane — the editor area and auxiliary bar as one surface.
	 * Closing hides both; re-opening restores the parts visible when it was last
	 * closed, falling back to the layout's default reopen parts. Empty surfaces
	 * are never revealed, and a maximized desktop editor collapses fully.
	 * Returns whether the side pane is now visible.
	 */
	toggleSidePane(options?: ISidePaneToggleOptions): boolean;

	/** Hides the side pane as one semantic transition. */
	hideSidePane(): void;

	/**
	 * Toggles the Sessions list as a user action and returns whether it is now visible. While the Sessions list
	 * auto-hides for the side pane, showing it makes room by closing the side pane, or in the adaptive link by narrowing
	 * it to its panel stop or leaving it where the chat keeps enough width; hiding it again reopens or widens the side
	 * pane that showing it closed or narrowed.
	 */
	toggleSessionsList(): boolean;

	/**
	 * What `change` also does to the other of the Sessions list and the side pane in the current layout, if anything, so
	 * that the controls making it can say so.
	 */
	getLinkedLayoutEffect(change: LinkedLayoutChange): LinkedLayoutEffect | undefined;

	/**
	 * Which of its two stops the side pane is nearer. At the panel stop, it is as wide as its Details when it shows only
	 * Details, or as narrow as its editor content allows. At the editor stop, the chat keeps the share of their width that
	 * the user last dragged while it is less than half and leaves the stops apart, else 30% and at least 420px. Undefined while
	 * the side pane is closed or maximized, or the two stops are too close.
	 */
	getSidePaneWidth(): SidePaneWidth | undefined;

	/**
	 * Moves the side pane to one of its two stops, as {@link getSidePaneWidth} describes. Later openings keep the choice:
	 * the panel stop as such, and the editor stop at its automatic width, which a width that the user dragged no longer moves.
	 */
	setSidePaneWidth(width: SidePaneWidth): void;

	/**
	 * Whether opening the closed side pane can give it either stop of {@link getSidePaneWidth}: the stops are not too
	 * close for what it reopens with and the width it will share with the chat. Session layouts can still change what
	 * shows once it opens.
	 */
	canOpenSidePaneAtEitherWidth(): boolean;

	captureSidePaneComposition(): ISidePaneState;

	restoreSidePaneComposition(composition: ISidePaneState): void;

	readonly onDidChangeEditorMaximized: Event<void>;

	/** The concrete Agents workbench presentation selected at startup. */
	readonly agentWorkbenchLayout: AgentWorkbenchLayout;
	readonly chatLayoutPresentation: ChatLayoutPresentation;

	/** The current viewport class, optionally fixed by the composing entry point. */
	readonly viewportClass: IObservable<ViewportClass>;
	readonly initialViewportClass?: ViewportClass;

	/**
	 * Suppresses the automatic editor part show/hide that normally fires from
	 * `editorService.onWillOpenEditor` / `onDidCloseEditor`. Use this around
	 * programmatic editor operations (e.g. applying a working set) so that the
	 * editor part visibility is not changed as a side-effect. Dispose the
	 * returned handle to release the suppression. Calls nest via a counter.
	 */
	suppressEditorPartAutoVisibility(): IDisposable;

	/** Whether programmatic editor operations currently suppress automatic side-pane visibility. */
	isEditorPartAutoVisibilitySuppressed(): boolean;

	/**
	 * Changes docked detail visibility in response to a sash resize without
	 * persisting it as an explicit user visibility preference.
	 */
	setAuxiliaryBarHiddenForResize(hidden: boolean): void;
}

/**
 * Docked-editor (desktop detail panel) concerns of the layout service, kept
 * separate from the general contract so features that do not care about the
 * docked layout are not coupled to it.
 */
export interface IDockedEditorLayout {
	handleDockedEditorPartLayout(nodeWidth: number): void;

	/**
	 * Fired when the side pane (the docked editor part and/or the auxiliary-bar
	 * detail panel) transitions from *fully hidden* to visible — i.e. the user
	 * opens the side pane. It fires regardless of how the pane is opened (the
	 * toggle action, revealing an editor, or revealing the detail). Consumers
	 * decide what to do from the current editor group state (e.g. populate the
	 * default managed tabs only when no real editor is open).
	 */
	readonly onDidRevealSidePane: Event<void>;

	/**
	 * Whether the editor's current visible state was produced by an explicit user
	 * reveal (opening an editor, or toggling the detail panel off).
	 */
	isEditorRevealedExplicitly(): boolean;

	/**
	 * Reveals the (possibly hidden) editor part as an explicit user action. Use for
	 * deliberate opens like the session-header Changes pill or opening a file diff.
	 */
	revealEditorPartExplicitly(): void;

	/**
	 * The docked auxiliary bar (detail panel) width, owned by the workbench's
	 * desktop layout state and read/written by the docked controller that the
	 * editor part owns. Trivial in the mobile layout.
	 */
	getDockedAuxiliaryBarWidth(): number;
	setDockedAuxiliaryBarWidth(width: number): void;
	getDockedAuxiliaryBarHeight(): number;
	setDockedAuxiliaryBarHeight(height: number): void;
	/**
	 * Resets the side pane's boundary with the chat, as double-clicking it does: where Swap Chat and Side Panel Widths is
	 * available and the side pane has its two stops, moves it to the other stop, as the command does. Returns the
	 * editor-part width that the grid resizes it to.
	 */
	getPreferredEditorPartWidth(): number | undefined;
}

export const IAgentWorkbenchLayoutService = refineServiceDecorator<IWorkbenchLayoutService, IAgentWorkbenchLayoutService>(IWorkbenchLayoutService);

export { CLOSE_MOBILE_SIDEBAR_DRAWER_COMMAND_ID };

/**
 * Fires `onDidAddContainer` with the container of each auxiliary window that opens, until the window closes, as the
 * standard workbench's layout does.
 */
export function addAuxiliaryWindowContainers(auxiliaryWindowService: Pick<IAuxiliaryWindowService, 'onDidOpenAuxiliaryWindow'>, onDidAddContainer: Emitter<{ container: HTMLElement; disposables: DisposableStore }>): IDisposable {
	return auxiliaryWindowService.onDidOpenAuxiliaryWindow(({ window, disposables }) => {
		onDidAddContainer.fire({ container: window.container, disposables: disposables.add(new DisposableStore()) });
	});
}

export abstract class Workbench extends Disposable implements IAgentWorkbenchLayoutService, ISessionsHostLayoutService {

	declare readonly _serviceBrand: undefined;
	abstract readonly agentWorkbenchLayout: AgentWorkbenchLayout;

	//#region Lifecycle Events

	private readonly _onWillShutdown = this._register(new Emitter<WillShutdownEvent>());
	readonly onWillShutdown = this._onWillShutdown.event;

	private readonly _onDidShutdown = this._register(new Emitter<void>());
	readonly onDidShutdown = this._onDidShutdown.event;

	//#endregion

	//#region Events

	private readonly _onDidChangeZenMode = this._register(new Emitter<boolean>());
	readonly onDidChangeZenMode = this._onDidChangeZenMode.event;

	private readonly _onDidChangeMainEditorCenteredLayout = this._register(new Emitter<boolean>());
	readonly onDidChangeMainEditorCenteredLayout = this._onDidChangeMainEditorCenteredLayout.event;

	private readonly _onDidChangePanelAlignment = this._register(new Emitter<PanelAlignment>());
	readonly onDidChangePanelAlignment = this._onDidChangePanelAlignment.event;

	private readonly _onDidChangeWindowMaximized = this._register(new Emitter<{ windowId: number; maximized: boolean }>());
	readonly onDidChangeWindowMaximized = this._onDidChangeWindowMaximized.event;

	private readonly _onDidChangePanelPosition = this._register(new Emitter<string>());
	readonly onDidChangePanelPosition = this._onDidChangePanelPosition.event;

	private readonly _onDidChangePartVisibility = this._register(new Emitter<IPartVisibilityChangeEvent>());
	readonly onDidChangePartVisibility = this._onDidChangePartVisibility.event;

	private readonly _onWillToggleSidePane = this._register(new Emitter<void>());
	readonly onWillToggleSidePane = this._onWillToggleSidePane.event;

	private readonly _onDidToggleSidePane = this._register(new Emitter<ISidePaneToggleEvent>());
	readonly onDidToggleSidePane = this._onDidToggleSidePane.event;

	private readonly _onDidRevealSidePane = this._register(new Emitter<void>());
	readonly onDidRevealSidePane = this._onDidRevealSidePane.event;

	private readonly _onDidChangeNotificationsVisibility = this._register(new Emitter<boolean>());
	readonly onDidChangeNotificationsVisibility = this._onDidChangeNotificationsVisibility.event;

	private readonly _onDidChangeAuxiliaryBarMaximized = this._register(new Emitter<void>());
	readonly onDidChangeAuxiliaryBarMaximized = this._onDidChangeAuxiliaryBarMaximized.event;
	readonly onDidChangeAuxiliaryBarMaximizeHidden = Event.None;

	private readonly _onDidChangeAuxiliaryBarFloating = this._register(new Emitter<boolean>());
	readonly onDidChangeAuxiliaryBarFloating = this._onDidChangeAuxiliaryBarFloating.event;

	private readonly _onDidChangeEditorMaximized = this._register(new Emitter<void>());
	readonly onDidChangeEditorMaximized = this._onDidChangeEditorMaximized.event;

	private readonly _onDidLayoutMainContainer = this._register(new Emitter<IDimension>());
	readonly onDidLayoutMainContainer = this._onDidLayoutMainContainer.event;

	private readonly _onDidLayoutActiveContainer = this._register(new Emitter<IDimension>());
	readonly onDidLayoutActiveContainer = this._onDidLayoutActiveContainer.event;

	private readonly _onDidLayoutContainer = this._register(new Emitter<{ container: HTMLElement; dimension: IDimension }>());
	readonly onDidLayoutContainer = this._onDidLayoutContainer.event;

	private readonly _onDidAddContainer = this._register(new Emitter<{ container: HTMLElement; disposables: DisposableStore }>());
	readonly onDidAddContainer = this._onDidAddContainer.event;

	private readonly _onDidChangeActiveContainer = this._register(new Emitter<void>());
	readonly onDidChangeActiveContainer = this._onDidChangeActiveContainer.event;

	//#endregion

	//#region Properties

	readonly mainContainer = document.createElement('div');
	private panelSpacing = AGENTS_FLOATING_PANEL_GAP;

	get activeContainer(): HTMLElement {
		return this.getContainerFromDocument(getActiveDocument());
	}

	get containers(): Iterable<HTMLElement> {
		const containers: HTMLElement[] = [];
		for (const { window } of getWindows()) {
			containers.push(this.getContainerFromDocument(window.document));
		}
		return containers;
	}

	private getContainerFromDocument(targetDocument: Document): HTMLElement {
		if (targetDocument === this.mainContainer.ownerDocument) {
			return this.mainContainer;
		} else {
			// eslint-disable-next-line eslint-js/no-restricted-syntax
			return targetDocument.body.getElementsByClassName('monaco-workbench')[0] as HTMLElement;
		}
	}

	private _mainContainerDimension!: IDimension;
	get mainContainerDimension(): IDimension { return this._mainContainerDimension; }

	get activeContainerDimension(): IDimension {
		return this.getContainerDimension(this.activeContainer);
	}

	private getContainerDimension(container: HTMLElement): IDimension {
		if (container === this.mainContainer) {
			return this.mainContainerDimension;
		} else {
			return getClientArea(container);
		}
	}

	get mainContainerOffset(): ILayoutOffsetInfo {
		return this.computeContainerOffset();
	}

	get activeContainerOffset(): ILayoutOffsetInfo {
		return this.computeContainerOffset();
	}

	private computeContainerOffset(): ILayoutOffsetInfo {
		let top = 0;
		let quickPickTop = 0;

		if (this.isVisible(Parts.TITLEBAR_PART, mainWindow)) {
			top = this.getPart(Parts.TITLEBAR_PART).maximumHeight;
			quickPickTop = top;
		} else if (this.mobileTopBarElement) {
			// On phone layout the MobileTitlebarPart replaces the titlebar
			top = this.mobileTopBarElement.offsetHeight;
			quickPickTop = top;
		}

		return { top, quickPickTop };
	}

	//#endregion

	//#region State

	private readonly parts = new Map<string, Part>();
	private layoutDensity = ModernUIDensity.Default;
	protected workbenchGrid!: SerializableGrid<ISerializableView>;

	private titleBarPartView!: ISerializableView;
	protected sideBarPartView!: ISerializableView;
	private panelPartView!: ISerializableView;
	protected auxiliaryBarPartView!: ISerializableView;
	protected editorPartView!: ISerializableView;

	protected sessionsPartView!: ISerializableView;
	protected customViewGridPartView!: ISerializableView;
	/** The column at the right of the side pane that the Session Activity Bar of the active chat shows in, in the desktop layout. */
	private sessionActivityBarColumn: SessionActivityBarColumn | undefined;
	private _scheduleSessionActivityBarColumnLayout: (() => void) | undefined;
	/** The size of the Session Activity Bar in {@link sessionActivityBarColumn}, chosen from its context menu. */
	private sessionActivityBarSize: IObservable<MenuActivityBarSize> | undefined;
	private sessionActivityBarSizeKey: IContextKey<string> | undefined;
	private _sessionsSidePaneDivider: HTMLElement | undefined;

	/** The editor part container; the auxiliary bar is docked inside it. */
	protected _editorPartContainer: HTMLElement | undefined;
	/** `true` while the editor's current visible state was produced by an explicit user reveal. */
	protected _editorRevealedExplicitly = false;

	protected readonly partVisibility: IPartVisibilityState = {
		sidebar: true,
		auxiliaryBar: true,
		editor: false,
		panel: false,
		sessions: true,
		customViewGrid: false
	};

	private mainWindowFullscreen = false;
	private readonly maximized = new Set<number>();
	protected readonly layoutPolicy = this._register(this.createLayoutPolicy());
	chatLayoutPresentation!: ChatLayoutPresentation;
	get viewportClass(): IObservable<ViewportClass> {
		return this.layoutPolicy.viewportClass;
	}
	protected readonly mobileNavStack = this._register(new MobileNavigationStack());
	protected mobileTopBarElement: HTMLElement | undefined;
	private focusMobileTopBar: (() => void) | undefined;
	protected readonly mobileTopBarDisposables = this._register(new DisposableStore());

	private _editorMaximized = false;
	private _panelAlignment: AgentPanelAlignment = 'justify';
	private _detailsPosition: DetailsPosition = 'right';
	private _auxiliaryBarFloating = false;
	private _panelMaximizedEditorState: { width: number | undefined } | undefined;
	private _maximumEditorDimensionsOverride: IDimension | undefined;
	private _customViewVisibleKey!: IContextKey<boolean>;
	private _customViewAllowsPanelKey!: IContextKey<boolean>;
	private _customViewAllowsPanel = false;
	private _customViewId: string | undefined;
	private _customViewPanelVisible = false;
	/** Whether the centered panel was moved below the custom view, which only happens once it shows there. */
	private _panelBelowCustomView = false;
	/** Guards the grid updates that show/hide the custom view from feeding back into the desired part visibility. */
	private _applyingCustomViewGridVisibility = false;
	private _customViewCoveredPartWidths: { editor?: number; auxiliaryBar?: number } | undefined;
	private _editorLastNonMaximizedVisibility: IPartVisibilityState | undefined;
	private _editorLastNonMaximizedSize: IViewSize | undefined;
	private _restoreAttachedEditorMaximizedOnShow = false;
	protected _editorPartAutoVisibilitySuppressionCount = 0;
	protected _hasAppliedInitialEditorSplit = false;
	private _sidePaneStateBeforeHide: ISidePaneState | undefined;
	private _restoreSidePaneEditorMaximizedOnShow = false;
	protected _sessionsListAutoHide: SessionsListAutoHide = 'never';
	/** Whether the Sessions list is hidden only because the side pane opened, so it shows again when the side pane closes. */
	protected _sidebarHiddenForSidePane = false;
	private _updatingSidebarForSidePane = false;
	/**
	 * Whether the side pane is closed only because the Sessions list took its place, as the user showed the list or
	 * closing the side pane showed it, so it reopens when the list hides again.
	 */
	private _sidePaneHiddenForSidebar = false;
	/**
	 * The editor node width of a side pane that showing the Sessions list narrowed to its panel stop (`to`), and the width
	 * it had before (`from`), which hiding the list again restores. Only the adaptive link narrows the side pane.
	 */
	protected _sidePaneNarrowedForSidebar: { readonly from: number; readonly to: number } | undefined;
	/** While Details hide, editor content that their hiding reveals waits to fit the side pane until they are gone. */
	private _deferringSidePaneEditorContentFit = false;
	/** The stop that the side pane that is opening goes to, which the Sessions list makes room for. */
	private _sidePaneOpeningStop: SidePaneWidth | undefined;
	private _togglingSessionsList = false;
	/** The Sessions list width when the side pane last started to open from closed, before revealing it could squeeze the list. */
	private _sidebarWidthBeforeSidePaneReveal: number | undefined;
	/**
	 * The width the user gave the Sessions list while it is hidden only because the side pane opened. In a single row, as
	 * with the center panel alignment, the opening side pane shrinks the chat and then the Sessions list before it hides,
	 * so the grid would show the list again at the squeezed width.
	 */
	private _sidebarWidthHiddenForSidePane: number | undefined;
	protected readonly _defaultSidePaneState: ISidePaneState = { editor: true, auxiliaryBar: true };

	private readonly restoredPromise = new DeferredPromise<void>();
	readonly whenRestored = this.restoredPromise.p;
	private restored = false;

	readonly openedDefaultEditors = false;

	protected _savedPartSizes: IPartSizesState = {};

	//#endregion

	private static readonly _PART_VISIBILITY_KEY = 'workbench.sessions.partVisibility';
	private static readonly _PART_SIZES_KEY = 'workbench.sessions.partSizes';
	private static readonly _PANEL_ALIGNMENT_KEY = 'workbench.sessions.panelAlignment';

	//#region Services

	protected editorGroupService!: IEditorGroupsService;
	private titleService!: ITitleService;
	private editorService!: IEditorService;
	private paneCompositeService!: IPaneCompositePartService;
	private viewDescriptorService!: IViewDescriptorService;
	private sessionsService!: ISessionsService;
	protected sessionsPartService!: ISessionsPartService;
	private customViewService!: ICustomViewService;
	private customViewGridPartService!: ICustomViewGridPartService;
	private instantiationService!: IInstantiationService;
	private storageService!: IStorageService;
	protected configurationService!: IConfigurationService;
	private telemetryService!: ITelemetryService;

	//#endregion

	constructor(
		protected readonly parent: HTMLElement,
		private readonly options: IWorkbenchOptions | undefined,
		private readonly serviceCollection: ServiceCollection,
		private readonly logService: ILogService
	) {
		super();

		// Sessions-scoped mobile viewport tweaks. These are applied here
		// (rather than in the shared workbench.html) so that the regular
		// code-web workbench — which does not handle safe-area insets — is
		// not affected on notched mobile devices.
		// The viewport `<meta>` tag is injected by the shared workbench.html,
		// so we cannot use dom.ts `h()` to create it. Look it up by tag name
		// and filter by the `name` attribute to avoid a selector query.
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const metaElements = mainWindow.document.head.getElementsByTagName('meta');
		let viewportMeta: HTMLMetaElement | undefined;
		for (let i = 0; i < metaElements.length; i++) {
			if (metaElements[i].name === 'viewport') {
				viewportMeta = metaElements[i];
				break;
			}
		}
		if (viewportMeta && !viewportMeta.content.includes('viewport-fit=')) {
			viewportMeta.content = `${viewportMeta.content}, viewport-fit=cover`;
		}

		// Perf: measure workbench startup time
		mark('code/willStartWorkbench');

		this.registerErrorHandler(logService);
	}

	/** Called during construction so an entry-owned workbench can fix its viewport class. */
	protected createLayoutPolicy(): SessionsLayoutPolicy {
		return new SessionsLayoutPolicy();
	}

	//#region Error Handling

	private registerErrorHandler(logService: ILogService): void {
		// Increase stack trace limit for better errors stacks
		if (!isFirefox) {
			Error.stackTraceLimit = 100;
		}

		// Listen on unhandled rejection events
		// Note: intentionally not registered as disposable to handle
		//       errors that can occur during shutdown phase.
		mainWindow.addEventListener('unhandledrejection', (event) => {
			// See https://developer.mozilla.org/en-US/docs/Web/API/PromiseRejectionEvent
			onUnexpectedError(event.reason);

			// Prevent the printing of this event to the console
			event.preventDefault();
		});

		// Install handler for unexpected errors
		setUnexpectedErrorHandler(createUnexpectedErrorHandler(logService));
	}

	//#endregion

	//#region Startup

	startup(): IInstantiationService {
		try {
			// Configure emitter leak warning threshold
			this._register(setGlobalLeakWarningThreshold(175));

			// Services
			const instantiationService = this.initServices(this.serviceCollection);

			instantiationService.invokeFunction(accessor => {
				const lifecycleService = accessor.get(ILifecycleService);
				const storageService = accessor.get(IStorageService);
				const configurationService = accessor.get(IConfigurationService);
				const sizeService = accessor.get(ISizeService);
				const themeService = accessor.get(IThemeService);
				const updatePanelSpacing = () => {
					const spacing = sizeService.getSize(agentsPanelsSpacing, themeService.getColorTheme())!.value;
					if (spacing !== this.panelSpacing) {
						this.panelSpacing = spacing;
						if (this.workbenchGrid) {
							this.layout();
							relayoutWorkbenchParts(this.workbenchGrid);
							this._layoutSidePane();
						}
					}
				};
				updatePanelSpacing();
				this._register(sizeService.onDidChangeSizes(updatePanelSpacing));
				this.chatLayoutPresentation = this._register(new ChatLayoutPresentation(configurationService, this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop, this.layoutPolicy.isPhoneLayout));
				const hostService = accessor.get(IHostService);
				const hoverService = accessor.get(IHoverService);
				const dialogService = accessor.get(IDialogService);
				const notificationService = accessor.get(INotificationService) as NotificationService;
				const markdownRendererService = accessor.get(IMarkdownRendererService);

				// The configuration service is created before the workbench services
				// and needs the instantiation service to report settings write errors.
				if (typeof (configurationService as IConfigurationService & { acquireInstantiationService?(i: IInstantiationService): void }).acquireInstantiationService === 'function') {
					(configurationService as IConfigurationService & { acquireInstantiationService(i: IInstantiationService): void }).acquireInstantiationService(instantiationService);
				}

				// Set code block renderer for markdown rendering
				markdownRendererService.setDefaultCodeBlockRenderer(instantiationService.createInstance(EditorMarkdownCodeBlockRenderer));

				// Default Hover Delegate must be registered before creating any workbench/layout components
				setHoverDelegateFactory((placement, enableInstantHover) => instantiationService.createInstance(WorkbenchHoverDelegate, placement, { instantHover: enableInstantHover }, {}));
				setBaseLayerHoverDelegate(hoverService);

				// Layout
				this.initLayout(accessor);

				// Registries - this creates and registers all parts
				Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).start(accessor);
				Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).start(accessor);

				// Context Keys
				this._register(instantiationService.createInstance(WorkbenchContextKeysHandler));

				// Editor Maximized Context Key
				const editorMaximizedContext = EditorMaximizedContext.bindTo(accessor.get(IContextKeyService));
				this._register(this.onDidChangeEditorMaximized(() => {
					editorMaximizedContext.set(this.isEditorMaximized());
				}));

				// Phone Layout Context Key
				const contextKeyService = accessor.get(IContextKeyService);
				const isPhoneLayoutCtx = IsPhoneLayoutContext.bindTo(contextKeyService);
				this._register(autorun(reader => {
					isPhoneLayoutCtx.set(this.layoutPolicy.viewportClass.read(reader) === 'phone');
				}));

				DesktopLayoutContext.bindTo(contextKeyService).set(this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop);
				this.logWindowLayout(accessor.get(ITelemetryService));

				// Virtual keyboard tracking (visualViewport): publishes the
				// keyboard height as an observable, mirrors it onto the
				// `--vscode-keyboard-height` CSS variable on the main
				// container, and drives the `KeyboardVisibleContext`
				// context key. The service is an eager singleton, so
				// resolving it here is what triggers its constructor —
				// the registry hands ownership/disposal to the
				// instantiation service so we don't `_register` it.
				accessor.get(IMobileVisualViewport);

				// Orientation changes produce a window `resize` event which
				// is already handled by `registerLayoutListeners()`. No
				// separate matchMedia listener is needed — the previous
				// implementation caused a redundant second layout.

				// Register Listeners
				this.registerListeners(lifecycleService, storageService, configurationService, hostService, dialogService);

				// Render Workbench
				this.renderWorkbench(instantiationService, notificationService, storageService, configurationService);

				// Workbench Layout
				this.createWorkbenchLayout();

				// Create mobile navigation after grid exists (so DOM order is correct)
				if (this.layoutPolicy.viewportClass.get() === 'phone') {
					this.createMobileTitlebar();
				}

				// Workbench Management
				this.createWorkbenchManagement(instantiationService);

				// Layout
				this.layout();

				// Restore
				this.restore(lifecycleService);
			});

			return instantiationService;
		} catch (error) {
			onUnexpectedError(error);

			throw error; // rethrow because this is a critical issue we cannot handle properly here
		}
	}

	private logWindowLayout(telemetryService: ITelemetryService): void {
		telemetryService.publicLog2<SessionsWindowLayoutEvent, SessionsWindowLayoutClassification>('agents/windowLayout', {
			layout: this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop ? 'sidePane' : 'mobile'
		});
	}

	private initServices(serviceCollection: ServiceCollection): IInstantiationService {
		// Layout Service
		serviceCollection.set(IAgentWorkbenchLayoutService, this);
		serviceCollection.set(ISessionsHostLayoutService, this);

		// Title Service - agent sessions titlebar with dedicated part overrides
		serviceCollection.set(ITitleService, new SyncDescriptor(TitleService, []));

		// All Contributed Services
		const contributedServices = getSingletonServiceDescriptors();
		for (const [id, descriptor] of contributedServices) {
			serviceCollection.set(id, descriptor);
		}

		const instantiationService = new InstantiationService(serviceCollection, true);

		// Wrap up
		instantiationService.invokeFunction(accessor => {
			const lifecycleService = accessor.get(ILifecycleService);
			lifecycleService.phase = LifecyclePhase.Ready;
		});

		return instantiationService;
	}

	private registerListeners(lifecycleService: ILifecycleService, storageService: IStorageService, configurationService: IConfigurationService, hostService: IHostService, dialogService: IDialogService): void {
		// Command: close the mobile sidebar drawer (no-op outside phone layout).
		// Routes through the proper close path so the mobile nav/history stack
		// stays in sync (avoids extra Android back-button presses).
		this._register(CommandsRegistry.registerCommand(CLOSE_MOBILE_SIDEBAR_DRAWER_COMMAND_ID, () => {
			if (this.layoutPolicy.viewportClass.get() === 'phone') {
				this.closeMobileSidebarDrawer();
			}
		}));

		// Configuration changes
		this.updateLayoutDensity(configurationService);
		this._register(configurationService.onDidChangeConfiguration(e => {
			this.updateFontAliasing(e, configurationService);
			if (e.affectsConfiguration(LayoutSettings.MODERN_UI_DENSITY)) {
				this.updateLayoutDensity(configurationService);
			}
		}));

		// Font Info
		if (isNative) {
			this._register(storageService.onWillSaveState(e => {
				if (e.reason === WillSaveStateReason.SHUTDOWN) {
					this.storeFontInfo(storageService);
				}
			}));
		} else {
			this._register(lifecycleService.onWillShutdown(() => this.storeFontInfo(storageService)));
		}

		// Part Sizes — persist current grid sizes so they are restored on reload
		this._register(storageService.onWillSaveState(() => this._savePartSizes()));

		// Lifecycle
		this._register(lifecycleService.onWillShutdown(event => this._onWillShutdown.fire(event)));
		this._register(lifecycleService.onDidShutdown(() => {
			this._onDidShutdown.fire();
			this.dispose();
		}));

		// Flush storage on window focus loss
		this._register(hostService.onDidChangeFocus(focus => {
			if (!focus) {
				storageService.flush();
			}
		}));

		// Dialogs showing/hiding
		this._register(dialogService.onWillShowDialog(() => this.mainContainer.classList.add('modal-dialog-visible')));
		this._register(dialogService.onDidShowDialog(() => this.mainContainer.classList.remove('modal-dialog-visible')));
	}

	//#region Font Aliasing and Caching

	private fontAliasing: 'default' | 'antialiased' | 'none' | 'auto' | undefined;

	private updateFontAliasing(e: IConfigurationChangeEvent | undefined, configurationService: IConfigurationService) {
		if (!isMacintosh) {
			return; // macOS only
		}

		if (e && !e.affectsConfiguration('workbench.fontAliasing')) {
			return;
		}

		const aliasing = configurationService.getValue<'default' | 'antialiased' | 'none' | 'auto'>('workbench.fontAliasing');
		if (this.fontAliasing === aliasing) {
			return;
		}

		this.fontAliasing = aliasing;

		// Remove all
		const fontAliasingValues: (typeof aliasing)[] = ['antialiased', 'none', 'auto'];
		this.mainContainer.classList.remove(...fontAliasingValues.map(value => `monaco-font-aliasing-${value}`));

		// Add specific
		if (fontAliasingValues.some(option => option === aliasing)) {
			this.mainContainer.classList.add(`monaco-font-aliasing-${aliasing}`);
		}
	}

	private restoreFontInfo(storageService: IStorageService, configurationService: IConfigurationService): void {
		const storedFontInfoRaw = storageService.get('editorFontInfo', StorageScope.APPLICATION);
		if (storedFontInfoRaw) {
			try {
				const storedFontInfo = JSON.parse(storedFontInfoRaw);
				if (Array.isArray(storedFontInfo)) {
					FontMeasurements.restoreFontInfo(mainWindow, storedFontInfo);
				}
			} catch (err) {
				/* ignore */
			}
		}

		FontMeasurements.readFontInfo(mainWindow, createBareFontInfoFromRawSettings(configurationService.getValue('editor'), PixelRatio.getInstance(mainWindow).value));
	}

	private storeFontInfo(storageService: IStorageService): void {
		const serializedFontInfo = FontMeasurements.serializeFontInfo(mainWindow);
		if (serializedFontInfo) {
			storageService.store('editorFontInfo', JSON.stringify(serializedFontInfo), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
	}

	private _loadPartVisibility(storageService: IStorageService): { editor?: boolean; auxiliaryBar?: boolean; sidebar?: boolean; sidebarHiddenForSidePane?: boolean; panel?: boolean } {
		if (this.layoutPolicy.viewportClass.get() === 'phone') {
			return {};
		}

		const raw = storageService.get(Workbench._PART_VISIBILITY_KEY, StorageScope.WORKSPACE);
		if (raw) {
			try {
				return JSON.parse(raw);
			} catch {
				// Corrupted data — remove the bad key so we don't keep warning on every startup
				storageService.remove(Workbench._PART_VISIBILITY_KEY, StorageScope.WORKSPACE);
			}
		}
		return {};
	}

	private _loadPanelAlignment(storageService: IStorageService): AgentPanelAlignment {
		if (this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop && storageService.get(Workbench._PANEL_ALIGNMENT_KEY, StorageScope.PROFILE) === 'center') {
			return 'center';
		}
		return 'justify';
	}

	/**
	 * Overlays the persisted part visibility on top of the current
	 * (layout-policy default) `partVisibility` state. Must run before the
	 * `WorkbenchContextKeysHandler` reads the initial visibility so that
	 * context keys like `auxiliaryBarVisible` reflect the restored state on
	 * reload rather than the hardcoded defaults.
	 */
	private _applyPersistedPartVisibility(): void {
		const savedPartVisibility = this._loadPartVisibility(this.storageService);
		this.partVisibility.editor = savedPartVisibility.editor ?? this.partVisibility.editor;
		this.partVisibility.auxiliaryBar = savedPartVisibility.auxiliaryBar ?? this.partVisibility.auxiliaryBar;
		this.partVisibility.sidebar = savedPartVisibility.sidebar ?? this.partVisibility.sidebar;
		this._sidebarHiddenForSidePane = savedPartVisibility.sidebarHiddenForSidePane === true && !this.partVisibility.sidebar;
		if (this._sidebarHiddenForSidePane && !this.partVisibility.editor && !this.partVisibility.auxiliaryBar) {
			// The side pane that hid the Sessions list was closed without showing it again.
			this.partVisibility.sidebar = true;
			this._sidebarHiddenForSidePane = false;
		}
		// The desktop layout governs the bottom panel at the workbench level
		// (like the side pane), so its visibility is restored here. The mobile
		// layout remembers the panel per session and never persists it here.
		if (this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop) {
			this.partVisibility.panel = savedPartVisibility.panel ?? this.partVisibility.panel;
		}
	}

	protected _savePartVisibility(): void {
		if (this.layoutPolicy.viewportClass.get() === 'phone') {
			return;
		}

		this.storageService.store(Workbench._PART_VISIBILITY_KEY, JSON.stringify({
			editor: this.partVisibility.editor,
			auxiliaryBar: this.partVisibility.auxiliaryBar,
			sidebar: this.partVisibility.sidebar,
			sidebarHiddenForSidePane: this._sidebarHiddenForSidePane || undefined,
			// Only the desktop layout persists panel visibility at the workbench
			// level; the mobile layout tracks it per session instead.
			panel: this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop ? this.partVisibility.panel : undefined,
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private _loadPartSizes(storageService: IStorageService): IPartSizesState {
		const raw = storageService.get(Workbench._PART_SIZES_KEY, StorageScope.WORKSPACE);
		if (raw) {
			try {
				return JSON.parse(raw);
			} catch {
				// Corrupted data — remove the bad key so we don't keep warning on every startup
				storageService.remove(Workbench._PART_SIZES_KEY, StorageScope.WORKSPACE);
			}
		}
		return {};
	}

	private _savePartSizes(): void {
		if (!this.workbenchGrid) {
			return;
		}

		// The editor-part grid node hosts the docked auxiliary bar in desktop, so
		// it is "visible" whenever the editor OR the detail is shown. Use the node's
		// real visibility (not just `partVisibility.editor`) so a Detail-only session
		// records its *current* collapsed node width — reading the stale cached visible
		// size (wide) here would restore a wide node on reload and flicker the editor
		// open via the width-based reveal-sync. Mobile layout is unaffected
		// (`_editorNodeVisible` returns `partVisibility.editor` there).
		const editorNodeVisible = this._editorNodeShouldBeVisible();
		const editorGridWidth = this._persistedGridViewSize(this.editorPartView, 'width', editorNodeVisible);
		let editorWidth = this._persistedEditorWidth(editorGridWidth);
		const savedEditorWidth = this._getSavedEditorWidth();

		const detailsPosition = this.getDetailsPosition();
		const visibleStackedDetails = editorNodeVisible && this.partVisibility.auxiliaryBar && (detailsPosition === 'top' || detailsPosition === 'bottom');
		// Only visible stacked Details share a user-sized editor width while editor content is hidden.
		if (this._isEditorPartAtDefaultWidth || (this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop && !this.partVisibility.editor && !visibleStackedDetails) || editorWidth === undefined || editorWidth < EDITOR_PART_MINIMUM_WIDTH) {
			editorWidth = savedEditorWidth;
		} else {
			// Track the latest good width so a later shutdown-time squeeze falls back to it.
			this._savedPartSizes = { ...this._savedPartSizes, editor: editorWidth };
		}

		const sizes: IPartSizesState = {
			sidebar: this._sidebarWidthHiddenForSidePane ?? this._persistedGridViewSize(this.sideBarPartView, 'width', this.partVisibility.sidebar),
			auxiliaryBar: this._persistedGridViewSize(this.auxiliaryBarPartView, 'width', this._effectiveVisible(Parts.AUXILIARYBAR_PART)),
			sessions: this._persistedGridViewSize(this.sessionsPartView, 'width', this._effectiveVisible(Parts.SESSIONS_PART)),
			editor: editorWidth,
			auxiliaryBarHeight: this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop ? this.getDockedAuxiliaryBarHeight() : undefined,
			panel: this._persistedGridViewSize(this.panelPartView, 'height', this._effectiveVisible(Parts.PANEL_PART)),
			sidePaneChatShare: this._savedPartSizes.sidePaneChatShare,
			sidePanePanelStop: this._savedPartSizes.sidePanePanelStop,
		};

		this.storageService.store(Workbench._PART_SIZES_KEY, JSON.stringify(sizes), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	//#endregion

	private renderWorkbench(instantiationService: IInstantiationService, notificationService: NotificationService, storageService: IStorageService, configurationService: IConfigurationService): void {
		// ARIA & Signals
		setARIAContainer(this.mainContainer);
		setProgressAccessibilitySignalScheduler((msDelayTime: number, msLoopTime?: number) => instantiationService.createInstance(AccessibilityProgressSignalScheduler, msDelayTime, msLoopTime));

		// Initialize viewport classification before building layout classes
		const initialDimension = getClientArea(this.parent);
		this.layoutPolicy.update(initialDimension.width, initialDimension.height);

		// Apply initial part visibility from layout policy (phone hides sidebar, etc.)
		const visibilityDefaults = this.layoutPolicy.getPartVisibilityDefaults();
		this.partVisibility.sidebar = visibilityDefaults.sidebar;
		this.partVisibility.auxiliaryBar = visibilityDefaults.auxiliaryBar;
		this.partVisibility.panel = visibilityDefaults.panel;
		this.partVisibility.sessions = visibilityDefaults.sessions;
		this.partVisibility.editor = visibilityDefaults.editor;
		this._applyPersistedPartVisibility();

		// Load saved grid part sizes — these will be consumed when building the
		// grid descriptor so editor/sidebar/auxbar/panel restore to their previous
		// dimensions across reloads.
		this._savedPartSizes = this._loadPartSizes(storageService);
		if (this._sidebarHiddenForSidePane) {
			this._sidebarWidthHiddenForSidePane = this._savedPartSizes.sidebar;
		}
		if (this._savedPartSizes.auxiliaryBar !== undefined) {
			this._restoreAuxiliaryBarWidth(this._savedPartSizes.auxiliaryBar);
		}
		if (this._savedPartSizes.auxiliaryBarHeight !== undefined) {
			this._restoreAuxiliaryBarHeight(this._savedPartSizes.auxiliaryBarHeight);
		}

		// State specific classes
		const platformClass = isWindows ? 'windows' : isLinux ? 'linux' : 'mac';
		const workbenchClasses = coalesce([
			'monaco-workbench',
			'agent-sessions-workbench',
			LayoutClasses.MODERN_UI_TABS,
			LayoutClasses.MODERN_UI_NOTIFICATIONS_DIALOGS,
			// LayoutClasses.SHELL_GRADIENT_BACKGROUND,
			platformClass,
			isWeb ? 'web' : undefined,
			isChrome ? 'chromium' : isFirefox ? 'firefox' : isSafari ? 'safari' : undefined,
			...this.getLayoutClasses(),
			...(this.options?.extraClasses ? this.options.extraClasses : [])
		]);

		this.mainContainer.classList.add(...workbenchClasses);

		// Apply font aliasing
		this.updateFontAliasing(undefined, configurationService);

		// Warm up font cache information before building up too many dom elements
		this.restoreFontInfo(storageService, configurationService);

		// Create Parts (editor starts hidden and is shown when an editor opens)
		for (const { id, role, classes } of [
			{ id: Parts.TITLEBAR_PART, role: 'none', classes: ['titlebar'] },
			{ id: Parts.SIDEBAR_PART, role: 'none', classes: ['sidebar', 'left'] },
			{ id: Parts.AUXILIARYBAR_PART, role: 'none', classes: ['auxiliarybar', 'basepanel', 'right'] },
			{ id: Parts.PANEL_PART, role: 'none', classes: ['panel', 'basepanel', positionToString(this.getPanelPosition())] },
		]) {
			const partContainer = this.createPartContainer(id, role, classes);

			mark(`code/willCreatePart/${id}`);
			this.getPart(id).create(partContainer);
			mark(`code/didCreatePart/${id}`);
		}

		// Create Editor Part (hidden by default)
		this.createEditorPart();

		// Create Sessions Part
		this.createSessionsPart();

		// Create Custom View Grid Part (hidden by default)
		this.createCustomViewGridPart();

		// Notification Handlers
		this.createNotificationsHandlers(instantiationService, notificationService);

		// Add Workbench to DOM
		this.parent.appendChild(this.mainContainer);
	}

	private createMobileTitlebar(): void {
		this.mobileTopBarDisposables.clear();
		const mobileTitlebar = this.mobileTopBarDisposables.add(this.createMobileTitlebarPart(this.mainWindowInstantiationService));
		this.mobileTopBarElement = mobileTitlebar.element;
		this.focusMobileTopBar = () => mobileTitlebar.focus();
		this.mobileTopBarDisposables.add(toDisposable(() => this.focusMobileTopBar = undefined));

		// Hamburger: toggle sidebar drawer overlay
		this.mobileTopBarDisposables.add(mobileTitlebar.onDidClickHamburger(() => {
			this.toggleMobileSidebarDrawer();
		}));

		// New session: open new chat view and dismiss the sidebar drawer
		// so the new session view becomes visible. createMobileTitlebar() is
		// only invoked in phone layout, so closing the drawer here is safe.
		this.mobileTopBarDisposables.add(mobileTitlebar.onDidClickNewSession(() => {
			this.sessionsService.openNewSession();
			this.closeMobileSidebarDrawer();
			this.sessionsService.focusActiveSession();
		}));
	}

	private _mainWindowInstantiationService: IInstantiationService | undefined;
	/** The instantiation service of the main window's parts, created once. */
	private get mainWindowInstantiationService(): IInstantiationService {
		return this._mainWindowInstantiationService ??= this._register(createMainWindowInstantiationService(this.instantiationService));
	}

	protected createMobileTitlebarPart(instantiationService: IInstantiationService): MobileTitlebarPart {
		return instantiationService.createInstance(MobileTitlebarPart, this.mainContainer);
	}

	private toggleMobileSidebarDrawer(): void {
		const isOpen = this.partVisibility.sidebar;
		if (isOpen) {
			this.closeMobileSidebarDrawer();
		} else {
			this.openMobileSidebarDrawer();
		}
	}

	private openMobileSidebarDrawer(): void {
		// Track the drawer so the Android back button dismisses it.
		// Must come before setSideBarHidden(false) so layoutMobileSidebar() sees
		// the drawer state.
		if (!this.mobileNavStack.has('sidebar')) {
			this.mobileNavStack.push('sidebar');
		}

		// Show sidebar in grid — the actual drawer dimensions are applied by
		// layoutMobileSidebar() from within layout(), which uses the full
		// viewport width below the mobile top bar on phone. The toggle button
		// in the top bar remains visible and is used to close the drawer.
		this.setSideBarHidden(false);
	}

	private closeMobileSidebarDrawer(): void {
		// Hide sidebar in grid
		this.setSideBarHidden(true);

		// A UI-initiated close removes its entry without invoking the close
		// handler again. The Back path has already removed it.
		if (this.mobileNavStack.has('sidebar')) {
			this.mobileNavStack.popSilently('sidebar');
		}
	}

	private createNotificationsHandlers(
		instantiationService: IInstantiationService,
		notificationService: NotificationService
	): void {
		this.registerNotificationRowHeight();

		// Instantiate Notification components
		const notificationsCenter = this._register(instantiationService.createInstance(NotificationsCenter, this.mainContainer, notificationService.model));
		const notificationsToasts = this._register(instantiationService.createInstance(NotificationsToasts, this.mainContainer, notificationService.model));
		this._register(instantiationService.createInstance(NotificationsAlerts, notificationService.model));
		const notificationsStatus = this._register(instantiationService.createInstance(NotificationsStatus, notificationService.model));
		if (this.options?.connectNotificationsActivityBar) {
			this._register(this.options.connectNotificationsActivityBar(instantiationService, notificationsCenter, notificationsStatus));
		}

		// Visibility
		this._register(notificationsCenter.onDidChangeVisibility(() => {
			notificationsStatus.update(notificationsCenter.isVisible, notificationsToasts.isVisible);
			notificationsToasts.update(notificationsCenter.isVisible);
		}));

		this._register(notificationsToasts.onDidChangeVisibility(() => {
			notificationsStatus.update(notificationsCenter.isVisible, notificationsToasts.isVisible);
		}));

		// Register Commands
		this._register(registerNotificationCommands(notificationsCenter, notificationsToasts, notificationService.model));

		// Register notification accessible view
		AccessibleViewRegistry.register(new NotificationAccessibleView());

		// Register with Layout
		this.registerNotifications({
			onDidChangeNotificationsVisibility: Event.map(
				Event.any(notificationsToasts.onDidChangeVisibility, notificationsCenter.onDidChangeVisibility),
				() => notificationsToasts.isVisible || notificationsCenter.isVisible
			)
		});
	}

	private registerNotificationRowHeight(): void {
		this._register(autorun(reader => {
			setNotificationRowHeight(this.layoutPolicy.isPhoneLayout.read(reader) ? PHONE_NOTIFICATION_ROW_HEIGHT : COMPACT_NOTIFICATION_ROW_HEIGHT);
		}));
		this._register(toDisposable(() => setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT)));
	}

	private createPartContainer(id: string, role: string, classes: string[]): HTMLElement {
		const part = document.createElement('div');
		part.classList.add('part', ...classes);
		part.id = id;
		part.setAttribute('role', role);
		return part;
	}

	private createEditorPart(): void {
		const editorPartContainer = document.createElement('div');
		editorPartContainer.classList.add('part', 'editor');
		editorPartContainer.id = Parts.EDITOR_PART;
		editorPartContainer.setAttribute('role', 'main');
		this._register(addDisposableListener(editorPartContainer, EventType.FOCUS_IN, () => this._restoreEditorPartOnActivation()));
		this._register(addDisposableGenericMouseDownListener(editorPartContainer, () => this._restoreEditorPartOnActivation()));
		this._editorPartContainer = editorPartContainer;

		mark('code/willCreatePart/workbench.parts.editor');
		this.getPart(Parts.EDITOR_PART).create(editorPartContainer, { restorePreviousState: false });
		mark('code/didCreatePart/workbench.parts.editor');

		this.mainContainer.appendChild(editorPartContainer);
	}

	private createSessionsPart(): void {
		const sessionsPartContainer = document.createElement('div');
		sessionsPartContainer.classList.add('part', 'sessionspart', 'basepanel', 'right', AGENTS_PART_CARD_CLASS, AGENTS_CARD_SURFACE_CLASS);
		sessionsPartContainer.id = Parts.SESSIONS_PART;
		sessionsPartContainer.setAttribute('role', 'main');
		this._register(addDisposableListener(sessionsPartContainer, EventType.FOCUS_IN, () => this._restoreSessionsPartOnActivation()));
		this._register(addDisposableGenericMouseDownListener(sessionsPartContainer, () => this._restoreSessionsPartOnActivation()));

		mark(`code/willCreatePart/${Parts.SESSIONS_PART}`);
		this.getPart(Parts.SESSIONS_PART).create(sessionsPartContainer);
		mark(`code/didCreatePart/${Parts.SESSIONS_PART}`);

		this.mainContainer.appendChild(sessionsPartContainer);
	}

	private _restoreSessionsPartOnActivation(): void {
		if (!this.workbenchGrid || !this.isVisible(Parts.EDITOR_PART, mainWindow)) {
			return;
		}

		this._restoreMinimizedPartOnActivation(this.sessionsPartView, this.editorPartView);
	}

	private _restoreEditorPartOnActivation(): void {
		if (!this.workbenchGrid || !this.isVisible(Parts.EDITOR_PART, mainWindow) || !this.isVisible(Parts.SESSIONS_PART)) {
			return;
		}

		if (this._isEditorPartAtDefaultWidth || this._isSidePaneMinimumWidthAStop()) {
			return;
		}

		this._restoreMinimizedPartOnActivation(this.editorPartView, this.sessionsPartView);
	}

	/** Whether the side pane rests at its minimum width as a stop, which activating it there keeps instead of widening it. */
	protected _isSidePaneMinimumWidthAStop(): boolean {
		return false;
	}

	private _restoreMinimizedPartOnActivation(target: ISerializableView, sibling: ISerializableView): void {
		const targetSize = this.workbenchGrid.getViewSize(target);
		if (targetSize.width !== this._minimumPartWidthForActivation(target)) {
			return;
		}

		const siblingSize = this.workbenchGrid.getViewSize(sibling);
		const siblingMinimumWidth = this._minimumPartWidthForActivation(sibling);
		if (siblingSize.width > siblingMinimumWidth) {
			this.workbenchGrid.resizeView(sibling, { width: siblingMinimumWidth, height: siblingSize.height });
		}
	}

	protected _minimumPartWidthForActivation(view: ISerializableView): number {
		return view.minimumWidth;
	}

	private createCustomViewGridPart(): void {
		const customViewGridPartContainer = document.createElement('div');
		customViewGridPartContainer.classList.add('part', 'customviewgridpart', 'basepanel', 'right', AGENTS_PART_CARD_CLASS, AGENTS_CARD_SURFACE_CLASS);
		customViewGridPartContainer.id = Parts.CUSTOM_VIEW_GRID_PART;
		customViewGridPartContainer.setAttribute('role', 'main');

		mark(`code/willCreatePart/${Parts.CUSTOM_VIEW_GRID_PART}`);
		this.getPart(Parts.CUSTOM_VIEW_GRID_PART).create(customViewGridPartContainer);
		mark(`code/didCreatePart/${Parts.CUSTOM_VIEW_GRID_PART}`);

		this.mainContainer.appendChild(customViewGridPartContainer);
	}

	private restore(lifecycleService: ILifecycleService): void {
		// Update perf marks
		mark('code/didStartWorkbench');
		performance.measure('perf: workbench create & restore', 'code/didLoadWorkbenchMain', 'code/didStartWorkbench');

		// Restore parts (open default view containers)
		this.restoreParts();

		// Restore the sessions that were visible in the grid.
		void this.sessionsService.restoreVisibleSessions().catch(e => {
			this.logService.error('[Workbench] restoreVisibleSessions failed', e);
		});

		// Set lifecycle phase to `Restored`
		lifecycleService.phase = LifecyclePhase.Restored;

		// Mark as restored
		this.setRestored();

		// Set lifecycle phase to `Eventually` after a short delay and when idle (min 2.5sec, max 5sec)
		const eventuallyPhaseScheduler = this._register(new RunOnceScheduler(() => {
			this._register(runWhenWindowIdle(mainWindow, () => lifecycleService.phase = LifecyclePhase.Eventually, 2500));
		}, 2500));
		eventuallyPhaseScheduler.schedule();
	}

	private restoreParts(): void {
		// Open default view containers for each visible part
		const partsToRestore: { location: ViewContainerLocation; visible: boolean }[] = [
			{ location: ViewContainerLocation.Sidebar, visible: this.partVisibility.sidebar },
			{ location: ViewContainerLocation.Panel, visible: this._effectiveVisible(Parts.PANEL_PART) },
			{ location: ViewContainerLocation.AuxiliaryBar, visible: this.partVisibility.auxiliaryBar },
		];

		for (const { location, visible } of partsToRestore) {
			if (visible) {
				const defaultViewContainer = this.viewDescriptorService.getDefaultViewContainer(location);
				if (defaultViewContainer) {
					this.paneCompositeService.openPaneComposite(defaultViewContainer.id, location);
				}
			}
		}
	}

	//#endregion

	//#region Initialization

	private registerEditorTabHeightClass(): void {
		const updateCompactHeight = () => this.mainContainer.classList.toggle('editor-tabs-compact-height', this.editorGroupService.partOptions.tabHeight === 'compact');
		updateCompactHeight();
		this._register(this.editorGroupService.onDidChangeEditorPartOptions(updateCompactHeight));
	}

	private registerEditorPartFocus(): void {
		// Browser and Canvas focus can remain in a native WebContentsView, so restore from the
		// editor part's focus event instead of waiting for their deferred DOM focus proxy.
		this._register(this.editorGroupService.mainPart.onDidFocus(() => this._restoreEditorPartOnActivation()));
	}

	initLayout(accessor: ServicesAccessor): void {
		// Services - accessing these triggers their instantiation
		// which creates and registers the parts
		this.editorGroupService = accessor.get(IEditorGroupsService);
		this.registerEditorTabHeightClass();
		this.registerEditorPartFocus();
		this.editorService = accessor.get(IEditorService);
		this.paneCompositeService = accessor.get(IPaneCompositePartService);
		this.viewDescriptorService = accessor.get(IViewDescriptorService);
		this.sessionsService = accessor.get(ISessionsService);
		// Forces eager creation of the sessions part so it registers itself with the
		// layout service before renderWorkbench() looks it up via getPart().
		this.sessionsPartService = accessor.get(ISessionsPartService);
		this.customViewService = accessor.get(ICustomViewService);
		// Same for the custom view grid part.
		this.customViewGridPartService = accessor.get(ICustomViewGridPartService);
		this.instantiationService = accessor.get(IInstantiationService);
		this.storageService = accessor.get(IStorageService);
		this.configurationService = accessor.get(IConfigurationService);
		this.telemetryService = accessor.get(ITelemetryService);
		this._panelAlignment = this._loadPanelAlignment(this.storageService);
		this.titleService = accessor.get(ITitleService);

		// Auxiliary windows add their containers, as in the standard workbench's layout, so that what tracks every
		// container, such as the idle receding of sash grippers, tracks them too.
		this._register(addAuxiliaryWindowContainers(accessor.get(IAuxiliaryWindowService), this._onDidAddContainer));

		// Resolve the desktop layout mode once (reload to toggle).
		this.layoutPolicy.setDesktop(this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop);

		// Register layout listeners
		this.registerLayoutListeners();

		// A custom view replaces the sessions grid (and the editor and side panel)
		// for as long as it is shown. On the desktop layout it keeps the panel.
		const contextKeyService = accessor.get(IContextKeyService);
		this._customViewVisibleKey = CustomViewVisibleContext.bindTo(contextKeyService);
		this._customViewAllowsPanelKey = CustomViewAllowsPanelContext.bindTo(contextKeyService);
		this.sessionActivityBarSizeKey = SessionActivityBarSizeContext.bindTo(accessor.get(IContextKeyService));
		// Derived so that viewport changes that keep the phone state do not reapply the custom view and move focus.
		const isPhoneLayout = derived(reader => this.layoutPolicy.viewportClass.read(reader) === 'phone');
		this._register(autorun(reader => {
			this._applyCustomViewGridVisibility(this.customViewService.activeCustomViewOpen.read(reader)?.descriptor, isPhoneLayout.read(reader));
		}));

		// Editor opens should only affect the main editor part when
		// they actually target one of the main editor groups. Modal
		// opens stay neutral. Programmatic opens that suppress auto
		// visibility (e.g. working set application) are ignored.
		// The base handler reveals a hidden editor for any such open;
		// `DesktopWorkbench` overrides `revealEditorOnOpen` to keep a
		// docked-detail editor (Changes/Files) from revealing the editor area
		// while the detail panel is already showing its content.
		this._register(this.editorService.onWillOpenEditor(e => this.revealEditorOnOpen(e)));

		// Hide editor part when last editor closes
		this._register(this.editorService.onDidCloseEditor(() => this.handleDidCloseEditor()));

		// Initialize layout state (must be done before createWorkbenchLayout)
		this._mainContainerDimension = getClientArea(this.parent, new Dimension(800, 600));
		this.layoutPolicy.update(this._mainContainerDimension.width, this._mainContainerDimension.height);

		// Update part visibility based on final viewport classification
		const visDefaults = this.layoutPolicy.getPartVisibilityDefaults();
		this.partVisibility.sidebar = visDefaults.sidebar;
		this.partVisibility.auxiliaryBar = visDefaults.auxiliaryBar;
		this.partVisibility.panel = visDefaults.panel;
		this.partVisibility.sessions = visDefaults.sessions;
		this.partVisibility.editor = visDefaults.editor;

		// Overlay the persisted visibility now so that the context keys handler
		// (created right after initLayout) initializes part-visibility context
		// keys (e.g. auxiliaryBarVisible) from the restored state rather than the
		// defaults. Without this, the editor-title toggle icon is wrong on reload.
		this._applyPersistedPartVisibility();
	}

	private areAllGroupsInMainPartEmpty(): boolean {
		for (const group of this.editorGroupService.mainPart.groups) {
			if (!group.isEmpty) {
				return false;
			}
		}
		return true;
	}

	protected revealEditorOnOpen(e: IEditorWillOpenEvent): void {
		if (this._editorPartAutoVisibilitySuppressionCount > 0) {
			return;
		}

		const group = this.editorGroupService.mainPart.groups.find(g => g.id === e.groupId);
		if (!group) {
			return;
		}

		if (!this.partVisibility.editor) {
			this.setEditorHidden(false, /* explicit */ true);
			this.restoreAttachedEditorMaximizedState();
		}
	}

	private handleDidCloseEditor(): void {
		if (this._editorPartAutoVisibilitySuppressionCount > 0 || !this.areAllGroupsInMainPartEmpty()) {
			return;
		}

		this._handleAllEditorsClosed();
	}

	suppressEditorPartAutoVisibility(): IDisposable {
		this._editorPartAutoVisibilitySuppressionCount++;
		let disposed = false;
		return toDisposable(() => {
			if (disposed) {
				return;
			}
			disposed = true;
			this._editorPartAutoVisibilitySuppressionCount--;
			// Programmatic changes may pass through a closed side pane, so only the settled state shows the Sessions list.
			this._showSidebarIfSidePaneClosed();
		});
	}

	protected rememberAttachedEditorMaximizedState(): void {
		this._restoreAttachedEditorMaximizedOnShow = this._editorMaximized && this.partVisibility.auxiliaryBar;
	}

	private restoreAttachedEditorMaximizedState(): void {
		const shouldRestore = this._restoreAttachedEditorMaximizedOnShow && this.partVisibility.auxiliaryBar;
		this._restoreAttachedEditorMaximizedOnShow = false;

		if (shouldRestore) {
			this.setEditorMaximized(true);
		}
	}

	//#region Side-pane layout hooks (mobile grid defaults; overridden by DesktopWorkbench)

	protected _fireDidChangePartVisibility(partId: Parts, visible: boolean, source?: 'resize'): void {
		this._onDidChangePartVisibility.fire({ partId, visible, source });
	}

	protected _notifyContainerDidLayout(): void {
		this.handleContainerDidLayout(this.mainContainer, this._mainContainerDimension);
	}

	protected _setMainEditorAreaHidden(hidden: boolean): void {
		this.mainContainer.classList.toggle(LayoutClasses.MAIN_EDITOR_AREA_HIDDEN, hidden);
	}

	/**
	 * Handles a change in the editor-part grid view's visibility. In the mobile
	 * layout the editor part is a standalone grid view, so its view visibility *is*
	 * the editor visibility — map it to `setEditorHidden` and raise the part event.
	 * Desktop overrides this: its editor-part grid view also hosts the docked
	 * auxiliary bar, so the view can become visible purely to show the detail while
	 * the editor content stays hidden; it fires its own editor-part events instead.
	 */
	protected _onEditorPartGridVisibilityChange(visible: boolean): void {
		this.setEditorHidden(!visible);
		this._onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible });
	}

	isEditorPartAutoVisibilitySuppressed(): boolean {
		return this._isEditorPartAutoVisibilitySuppressed;
	}

	protected get _isEditorPartAutoVisibilitySuppressed(): boolean {
		return this._editorPartAutoVisibilitySuppressionCount > 0;
	}

	/** Toggles the container marker class for the side-pane layout. */
	protected _applyLayoutContainerClass(): void {
		this.mainContainer.classList.toggle('dock-detail-panel', false);
	}

	/** Width the auxiliary bar occupies when visible (for max-editor-dimension math). */
	protected _auxiliaryBarLayoutWidth(): number {
		return this.workbenchGrid ? this.workbenchGrid.getViewSize(this.auxiliaryBarPartView).width : 0;
	}

	protected _auxiliaryBarViewSize(): IViewSize {
		if (!this.workbenchGrid || !this.auxiliaryBarPartView) {
			return { width: 0, height: 0 };
		}
		return this.workbenchGrid.getViewSize(this.auxiliaryBarPartView);
	}

	protected _setAuxiliaryBarViewSize(size: IViewSize): void {
		if (this.auxiliaryBarPartView) {
			this.workbenchGrid.resizeView(this.auxiliaryBarPartView, size);
		}
	}

	protected _resizeAuxiliaryBarBy(deltaWidth: number, deltaHeight: number): void {
		if (!this.auxiliaryBarPartView) {
			return;
		}
		const currentSize = this.workbenchGrid.getViewSize(this.auxiliaryBarPartView);
		this.workbenchGrid.resizeView(this.auxiliaryBarPartView, {
			width: currentSize.width + deltaWidth,
			height: currentSize.height + deltaHeight
		});
	}

	protected _restoreAuxiliaryBarWidth(_width: number): void { }
	protected _restoreAuxiliaryBarHeight(_height: number): void { }

	/**
	 * Reads a part's size from the workbench grid for persistence. For visible
	 * parts, the current view size; for hidden parts, the grid's cached visible
	 * size (the size it had the last time it was shown) so toggling visibility
	 * later restores the same dimensions. Overridden by the desktop layout for
	 * its docked auxiliary bar, which is not a grid view.
	 */
	protected _persistedGridViewSize(view: ISerializableView, dimension: 'width' | 'height', visible: boolean): number | undefined {
		if (visible) {
			return this.workbenchGrid.getViewSize(view)[dimension];
		}
		return this.workbenchGrid.getViewCachedVisibleSize(view);
	}

	protected _persistedEditorWidth(editorGridWidth: number | undefined): number | undefined {
		return editorGridWidth;
	}

	protected _defaultSideBarSize(policySideBarSize: number): number {
		return policySideBarSize;
	}

	protected get _defaultEditorPartWidth(): number {
		return EDITOR_PART_DEFAULT_WIDTH;
	}

	protected get _isEditorPartAtDefaultWidth(): boolean {
		return false;
	}

	protected _getSavedEditorWidth(): number | undefined {
		const savedWidth = this._savedPartSizes.editor;
		return savedWidth !== undefined && savedWidth >= EDITOR_PART_MINIMUM_WIDTH ? savedWidth : undefined;
	}

	protected _editorNodeSize(effectiveEditorWidth: number, _effectiveAuxBarWidth: number): number {
		return effectiveEditorWidth;
	}

	protected _editorNodeVisible(editorVisible: boolean, _auxBarVisible: boolean): boolean {
		return editorVisible;
	}

	protected _topRightSectionChildren(sessionsNode: ISerializedNode, editorNode: ISerializedNode, auxiliaryBarNode: ISerializedNode, customViewGridNode: ISerializedNode): ISerializedNode[] {
		return [sessionsNode, editorNode, auxiliaryBarNode, customViewGridNode];
	}

	/** Attach any per-layout controllers once the editor part container exists. */
	protected _attachSidePane(): void { }
	/** Lay out any docked overlay. */
	protected _layoutSidePane(): void { }
	protected _prepareAuxiliaryBarFocus(): void { }
	/** React to a whole-grid change (e.g. a sash drag) after the grid rebuilds. */
	protected _onGridDidChange(): void { }
	/** React to the editor grid node being resized to `nodeWidth`. */
	protected _onEditorNodeResized(_nodeWidth: number): void { }

	/** Run editor-node work with the reveal-sync suspended (no-op for the grid layout). */
	protected _runWithEditorResizeSyncSuspended(fn: () => void): void {
		fn();
	}

	protected _applyEditorVisibility(hidden: boolean): void {
		const shouldApplyEvenSplit = !hidden && !this._hasAppliedInitialEditorSplit;

		// Capture the main-area width (the sessions part occupies it fully while the
		// editor is hidden) before revealing, so the even split can halve it.
		const mainAreaWidth = this.workbenchGrid.getViewSize(this.sessionsPartView).width;

		this.workbenchGrid.setViewVisible(this.editorPartView, this._editorNodeShouldBeVisible());

		if (shouldApplyEvenSplit) {
			this._hasAppliedInitialEditorSplit = true;
			this._applyEditorSplitSize(mainAreaWidth);
		}
	}

	protected _onWillHideAuxiliaryBar(_hidden: boolean): void { }

	protected _applyAuxiliaryBarVisibility(hidden: boolean, _source?: 'resize'): void {
		// Skipped before the grid exists: during startup the layout controller (a
		// BlockRestore contribution) runs before createWorkbenchLayout(), so the
		// visibility is recorded in partVisibility and applied when the grid is built.
		if (this.workbenchGrid) {
			this.workbenchGrid.setViewVisible(this.auxiliaryBarPartView, this._effectiveVisible(Parts.AUXILIARYBAR_PART));
		}
	}

	protected _shouldOpenAuxiliaryPaneComposite(_containerId: string): boolean {
		return true;
	}

	protected _handleAllEditorsClosed(): void {
		if (this.partVisibility.editor) {
			this.rememberAttachedEditorMaximizedState();
			this.setEditorHidden(true);
		}
	}

	protected _prepareSideBarResize(_hidden: boolean): ISideBarResizeContext {
		return {};
	}

	protected _applySideBarResize(_hidden: boolean, _context: ISideBarResizeContext): void { }

	//#endregion

	private registerLayoutListeners(isIOSWindow = isIOS): void {
		// Fullscreen changes
		this._register(onDidChangeFullscreen(windowId => {
			if (windowId === getWindowId(mainWindow)) {
				this.mainWindowFullscreen = isFullscreen(mainWindow);
				this.updateFullscreenClass();
				this.layout();
			}
		}));

		// NativeWindow / BrowserWindow owns resize, except on iOS where it observes the visual viewport.
		if (isIOSWindow) {
			this._register(addDisposableListener(mainWindow, 'resize', () => this.layout()));
		}

		const visualViewport = getWindow(this.parent).visualViewport;
		if (visualViewport && !isIOSWindow) {
			this._register(addDisposableListener(visualViewport, 'resize', () => {
				if (this.layoutPolicy.viewportClass.get() === 'phone') {
					this.layout();
				}
			}));
		}
	}

	private updateFullscreenClass(): void {
		if (this.mainWindowFullscreen) {
			this.mainContainer.classList.add(LayoutClasses.FULLSCREEN);
		} else {
			this.mainContainer.classList.remove(LayoutClasses.FULLSCREEN);
		}
	}

	//#endregion

	//#region Workbench Layout Creation

	createWorkbenchLayout(): void {
		this._applyLayoutContainerClass();

		const titleBar = this.getPart(Parts.TITLEBAR_PART);
		const editorPart = this.getPart(Parts.EDITOR_PART);
		const panelPart = this.getPart(Parts.PANEL_PART);
		const auxiliaryBarPart = this.getPart(Parts.AUXILIARYBAR_PART);
		const sideBar = this.getPart(Parts.SIDEBAR_PART);
		const sessionsPart = this.getPart(Parts.SESSIONS_PART);
		const customViewGridPart = this.getPart(Parts.CUSTOM_VIEW_GRID_PART);

		// View references for parts in the grid
		this.titleBarPartView = titleBar;
		this.sideBarPartView = sideBar;
		this.panelPartView = panelPart;
		this.auxiliaryBarPartView = auxiliaryBarPart;
		this.sessionsPartView = sessionsPart;
		this.customViewGridPartView = customViewGridPart;
		this.editorPartView = editorPart;

		const viewMap: { [key: string]: ISerializableView } = {
			[Parts.TITLEBAR_PART]: this.titleBarPartView,
			[Parts.PANEL_PART]: this.panelPartView,
			[Parts.SIDEBAR_PART]: this.sideBarPartView,
			[Parts.AUXILIARYBAR_PART]: this.auxiliaryBarPartView,
			[Parts.SESSIONS_PART]: this.sessionsPartView,
			[Parts.CUSTOM_VIEW_GRID_PART]: this.customViewGridPartView,
			[Parts.EDITOR_PART]: this.editorPartView
		};

		if (this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop) {
			const column = this.sessionActivityBarColumn = this._register(this._createSessionActivityBarColumn());
			const updateColumnWidth = () => this.mainContainer.style.setProperty('--session-activity-bar-column-width', `${column.minimumWidth}px`);
			this._register(column.onDidChange(updateColumnWidth));
			updateColumnWidth();
			const size = this.sessionActivityBarSize = observeSessionActivityBarSize(this, this.storageService, this._register(new DisposableStore()));
			this._register(autorun(reader => {
				const value = size.read(reader);
				this.sessionActivityBarSizeKey?.set(value);
				column.setLayout(this._sessionActivityBarColumnGap(), this.isModernUICompact(), value);
			}));
			viewMap[SessionActivityBarColumn.ID] = column;
			this._register(registerSessionActivityBarExternalHost(this.mainContainer, column));
		}

		const fromJSON = ({ type }: { type: string }) => viewMap[type];
		const workbenchGrid = SerializableGrid.deserialize(
			this.createGridDescriptor(),
			{ fromJSON },
			{ proportionalLayout: false }
		);

		this.mainContainer.prepend(workbenchGrid.element);
		this.mainContainer.setAttribute('role', 'application');
		this.workbenchGrid = workbenchGrid;
		this.workbenchGrid.edgeSnapping = this.mainWindowFullscreen;
		this._updateSessionsSidePaneDivider();
		this._register(this.workbenchGrid.onDidChange(() => {
			this._updateSessionsSidePaneDivider();
			this._onGridDidChange();
		}));
		this._registerGridMaximizationListener();
		this._registerSessionActivityBarColumn();

		// If the editor is restored visible, it already has an established
		// width, so a later reveal must not force an even split over it.
		this._hasAppliedInitialEditorSplit = this.partVisibility.editor;

		this._registerEditorPaneVisibilityClass(editorPart);

		// Listen for part visibility changes (for parts in grid)
		for (const part of [titleBar, panelPart, sideBar, auxiliaryBarPart, sessionsPart, editorPart]) {
			this._register(part.onDidVisibilityChange(visible => {
				// A custom view renders over these parts without changing what the layout
				// wants them to be, so its grid updates must not feed back into the
				// desired state — otherwise there is nothing left to restore.
				if (this._applyingCustomViewGridVisibility) {
					return;
				}

				// The editor part's grid-view visibility is fully owned by
				// `_onEditorPartGridVisibilityChange`: in the mobile layout it maps to
				// the editor visibility and raises the part-visibility event; desktop
				// (whose editor-part view also hosts the docked auxiliary bar) overrides it
				// so the shared node becoming visible for the detail neither reveals the
				// editor content nor fires a bogus editor-part-visible event.
				if (part === editorPart) {
					this._onEditorPartGridVisibilityChange(visible);
					this.handleContainerDidLayout(this.mainContainer, this._mainContainerDimension);
					return;
				}

				if (part === sideBar) {
					this.setSideBarHidden(!visible);
				} else if (part === panelPart) {
					this.setPanelHidden(!visible);
				} else if (part === auxiliaryBarPart) {
					this.setAuxiliaryBarHidden(!visible);
				} else if (part === sessionsPart) {
					this.setSessionsHidden(!visible);
				}

				this._onDidChangePartVisibility.fire({ partId: part.getId(), visible });
				this.handleContainerDidLayout(this.mainContainer, this._mainContainerDimension);
			}));
		}

		this._register(registerMobileSheetNavigation(this.mainContainer, dismiss => this.mobileNavStack.registerSheet(dismiss)));

		// Wire up mobile nav stack: back-button pops close the corresponding part
		this._register(this.mobileNavStack.onDidPop(layer => {
			switch (layer) {
				case 'sidebar':
					this.closeMobileSidebarDrawer();
					break;
				case 'panel':
					this.setPanelHidden(true);
					break;
				case 'auxbar':
					this.setAuxiliaryBarHidden(true);
					break;
				case 'customView':
					this.customViewService.hideCustomView();
					break;
				case 'editor':
					this.returnFromMobileEditor();
					break;
			}
		}));
	}

	protected returnFromMobileEditor(): void {
		this.setEditorHidden(true);
		this.sessionsService.focusActiveSession();
	}

	/**
	 * Updates the side pane class as soon as the grid shows or hides the side pane's node, which is before the grid lays
	 * out that node and the parts beside it, whose frame insets depend on the class.
	 */
	private _registerEditorPaneVisibilityClass(editorPart: { readonly onDidVisibilityChange: Event<boolean> }): void {
		this._register(editorPart.onDidVisibilityChange(() => this._updateEditorPaneVisibilityClass()));
	}

	private _registerGridMaximizationListener(): void {
		this._register(this.workbenchGrid.onDidChangeViewMaximized(() => {
			this._fireDidChangePartVisibility(Parts.PANEL_PART, this.isVisible(Parts.PANEL_PART));
		}));
	}

	/**
	 * The Session Activity Bar column, turned on by {@link SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}, whose experiment
	 * triggers once a shown strip would show in the column, whether the setting is on or off.
	 */
	private _createSessionActivityBarColumn(): SessionActivityBarColumn {
		return new SessionActivityBarColumn(
			this._isSessionActivityBarColumnActive(),
			observableConfigValue(SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, false, this.configurationService),
			() => logSettingExperimentTrigger(this.telemetryService, SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING),
		);
	}

	/**
	 * Whether the strip of the active chat shows in the Session Activity Bar column: not in the phone layout, and not while
	 * a custom view replaces the Sessions Part, which then returns the strip to its hidden chat and releases the column.
	 */
	protected _isSessionActivityBarColumnActive(): IObservable<boolean> {
		return derived(reader => this.layoutPolicy.viewportClass.read(reader) !== 'phone' && !this.customViewService.activeCustomViewOpen.read(reader));
	}

	/**
	 * Shows the Session Activity Bar column while the strip of the active chat is in it. Applied on the next frame, so a
	 * strip that leaves as another enters, such as while switching chats, does not move the parts beside the column, and
	 * so the grid does not change while it is laying out the view whose strip moves. Not while a view is maximized, which
	 * changing the visibility of a view would end: applied once it is not.
	 */
	private _registerSessionActivityBarColumn(): void {
		const column = this.sessionActivityBarColumn;
		if (!column) {
			return;
		}
		const scheduler = this._register(new MutableDisposable());
		const apply = (maximizationChanged = false) => {
			scheduler.clear();
			const occupied = column.occupied.get();
			const maximized = this.workbenchGrid.hasMaximizedView();
			const dockVisible = occupied && !maximized;
			const dockVisibilityChanged = this.mainContainer.classList.contains(SESSION_ACTIVITY_BAR_COLUMN_VISIBLE_CLASS) !== dockVisible;
			this.mainContainer.classList.toggle(SESSION_ACTIVITY_BAR_COLUMN_VISIBLE_CLASS, dockVisible);
			if (maximized) {
				if (maximizationChanged && dockVisibilityChanged) {
					relayoutWorkbenchParts(this.workbenchGrid);
				}
				return;
			}
			this._updateSessionActivityBarColumnLayout(column);
			if (this.workbenchGrid.isViewVisible(column) !== occupied) {
				this.workbenchGrid.setViewVisible(column, occupied);
				// It shows at the width it had when it hid, which the gap may have changed since.
				if (occupied) {
					this.workbenchGrid.resizeView(column, { width: column.minimumWidth, height: this.workbenchGrid.getViewSize(column).height });
				}
			} else if (maximizationChanged && dockVisibilityChanged) {
				relayoutWorkbenchParts(this.workbenchGrid);
			}
		};
		const schedule = this._scheduleSessionActivityBarColumnLayout = () => {
			scheduler.value ??= scheduleAtNextAnimationFrame(getWindow(this.mainContainer), apply);
		};
		this._register(autorun(reader => {
			column.occupied.read(reader);
			schedule();
		}));
		this._register(this.workbenchGrid.onDidChangeViewMaximized(() => apply(true)));
	}

	private _updateSessionsSidePaneDivider(): void {
		this._sessionsSidePaneDivider?.classList.remove(SESSIONS_SIDE_PANE_DIVIDER_CLASS);
		this._sessionsSidePaneDivider = undefined;

		const sessionsElement = this.sessionsPartView.element;
		const editorElement = this.editorPartView.element;
		let splitView = sessionsElement.closest<HTMLElement>('.monaco-split-view2.horizontal');

		while (splitView && this.workbenchGrid.element.contains(splitView)) {
			const scrollableElement = Array.from(splitView.children).find(element => element.classList.contains('monaco-scrollable-element'));
			const viewContainer = scrollableElement
				? Array.from(scrollableElement.children).find(element => element.classList.contains('split-view-container'))
				: undefined;
			const sashContainer = Array.from(splitView.children).find(element => element.classList.contains('sash-container'));
			if (viewContainer && sashContainer) {
				const views = Array.from(viewContainer.children).filter(isHTMLElement);
				const sessionsIndex = views.findIndex(view => view.contains(sessionsElement));
				const editorIndex = views.findIndex(view => view.contains(editorElement));
				if (sessionsIndex >= 0 && editorIndex === sessionsIndex + 1) {
					const sashes = Array.from(sashContainer.children).filter(isHTMLElement);
					this._sessionsSidePaneDivider = sashes[sessionsIndex];
					this._sessionsSidePaneDivider?.classList.add(SESSIONS_SIDE_PANE_DIVIDER_CLASS);
					return;
				}
			}

			splitView = splitView.parentElement?.closest<HTMLElement>('.monaco-split-view2.horizontal') ?? null;
		}
	}

	createWorkbenchManagement(instantiationService: IInstantiationService): void {
		// Welcome — must be created early in layout so the widget can gate
		// other UI until sign-in / chat setup is complete.
		instantiationService.invokeFunction(accessor => accessor.get(ISessionsSetUpService));
	}

	/**
	 * Creates the grid descriptor for the Agent Sessions layout.
	 *
	 * Structure (horizontal orientation):
	 * - Sidebar (left, spans full height from top to bottom)
	 * - Right section (vertical):
	 *   - Titlebar (top of right section)
	 *   - Chat Bar | Editor | Auxiliary Bar
	 *   - Panel below either the Chat Bar or the entire main region
	 */
	private createGridDescriptor(): ISerializedGrid {
		const { width, height } = this._mainContainerDimension;

		return this.createDesktopGridDescriptor(width, height);
	}

	/**
	 * Standard multi-part layout for all viewport classes.
	 * On phone, the titlebar is hidden via CSS and a MobileTitlebarPart
	 * is prepended before the grid. Sidebar/panel/auxbar are hidden
	 * in the grid via partVisibility defaults.
	 */
	private createDesktopGridDescriptor(width: number, height: number): ISerializedGrid {

		// Default sizes from layout policy
		const sizes = this.layoutPolicy.getPartSizes(width, height);
		// For hidden parts, still provide a reasonable cached size for when they're shown later.
		// Saved sizes from a previous session take precedence over policy defaults.
		const defaultSideBarSize = this._defaultSideBarSize(sizes.sideBarSize);
		const sideBarSize = this._savedPartSizes.sidebar
			?? (this.partVisibility.sidebar ? defaultSideBarSize : Math.max(defaultSideBarSize, 250));
		const defaultAuxiliaryBarSize = this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop
			? this.getDockedAuxiliaryBarWidth()
			: sizes.auxiliaryBarSize;
		const auxiliaryBarSize = this._savedPartSizes.auxiliaryBar
			?? (this.partVisibility.auxiliaryBar ? defaultAuxiliaryBarSize : Math.max(defaultAuxiliaryBarSize, 300));
		const panelSize = this._savedPartSizes.panel
			?? (this.partVisibility.panel ? sizes.panelSize : Math.max(sizes.panelSize, 250));
		// Fall back to a comfortable default when there is no saved editor width — or
		// when a stale/corrupt sub-minimum value (e.g. a `0` persisted while the editor
		// node was transiently squeezed to nothing by the high-priority sessions part)
		// was stored. A plain `?? 600` would let `0` through and build the editor node at
		// `0`, which the grid then clamps to its 300px minimum on every reload.
		const editorSize = this._getSavedEditorWidth() ?? this._defaultEditorPartWidth;
		const titleBarHeight = this.titleBarPartView?.minimumHeight ?? 30;

		// Calculate right section width — when sidebar is hidden it takes no space
		const effectiveSideBarWidth = this.partVisibility.sidebar ? sideBarSize : 0;
		const rightSectionWidth = Math.max(0, width - effectiveSideBarWidth);
		const effectiveAuxBarWidth = this.partVisibility.auxiliaryBar ? auxiliaryBarSize : 0;
		const effectiveEditorWidth = this.partVisibility.editor ? editorSize : 0;
		// Prefer the saved chat bar width so the user's preferred chat bar size
		// is preserved across reloads. Fall back to the remainder of the right
		// section, which the grid distributes proportionally when the saved
		// sizes don't fit the current container.
		const sessionsWidth = this._savedPartSizes.sessions
			?? Math.max(0, rightSectionWidth - effectiveAuxBarWidth - effectiveEditorWidth);

		const contentHeight = Math.max(0, height - titleBarHeight);
		const topRightHeight = Math.max(0, contentHeight - panelSize);

		const isPhone = this.layoutPolicy.viewportClass.get() === 'phone';

		const titleBarNode: ISerializedLeafNode = {
			type: 'leaf',
			data: { type: Parts.TITLEBAR_PART },
			size: titleBarHeight,
			visible: !isPhone
		};

		const sideBarNode: ISerializedLeafNode = {
			type: 'leaf',
			data: { type: Parts.SIDEBAR_PART },
			size: sideBarSize,
			visible: this.partVisibility.sidebar
		};

		const sessionsNode: ISerializedLeafNode = {
			type: 'leaf',
			data: { type: Parts.SESSIONS_PART },
			size: sessionsWidth,
			visible: this._effectiveVisible(Parts.SESSIONS_PART)
		};

		// Mutually exclusive with the sessions part (and the editor / auxiliary bar /
		// panel), so it always claims the full row when it is visible.
		const customViewGridNode: ISerializedLeafNode = {
			type: 'leaf',
			data: { type: Parts.CUSTOM_VIEW_GRID_PART },
			size: rightSectionWidth,
			visible: this.partVisibility.customViewGrid
		};

		const editorNode: ISerializedLeafNode = {
			type: 'leaf',
			data: { type: Parts.EDITOR_PART },
			size: this._editorNodeSize(effectiveEditorWidth, effectiveAuxBarWidth),
			visible: this._editorNodeShouldBeVisible()
		};

		const auxiliaryBarNode: ISerializedLeafNode = {
			type: 'leaf',
			data: { type: Parts.AUXILIARYBAR_PART },
			size: auxiliaryBarSize,
			visible: this._effectiveVisible(Parts.AUXILIARYBAR_PART)
		};

		const panelNode: ISerializedLeafNode = {
			type: 'leaf',
			data: { type: Parts.PANEL_PART },
			size: panelSize,
			visible: this._effectiveVisible(Parts.PANEL_PART)
		};

		// The last column of the content row, at the right of the side pane, or of the chat while the side pane is
		// closed; shown once the strip of the active chat is in it.
		const sessionActivityBarColumnNodes: ISerializedLeafNode[] = this.sessionActivityBarColumn ? [{
			type: 'leaf',
			data: { type: SessionActivityBarColumn.ID },
			size: this.sessionActivityBarColumn.minimumWidth,
			visible: false
		}] : [];

		// Top right section: Chat Bar | Editor [| Auxiliary Bar] | Custom View Grid (horizontal).
		// When docked, the auxiliary bar is inside the editor part and
		// omitted from the grid; otherwise it is its own trailing grid column.
		const topRightSection: ISerializedNode = {
			type: 'branch',
			data: this._topRightSectionChildren(sessionsNode, editorNode, auxiliaryBarNode, customViewGridNode),
			size: topRightHeight
		};

		if (this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop && this.getPanelAlignment() === 'center') {
			const chatColumn: ISerializedNode = {
				type: 'branch',
				data: [
					{ ...sessionsNode, size: topRightHeight },
					panelNode,
				],
				size: sessionsWidth,
				visible: sessionsNode.visible === false && panelNode.visible === false ? false : undefined,
			};

			return {
				root: {
					type: 'branch',
					size: width,
					data: [
						titleBarNode,
						{
							type: 'branch',
							data: [
								sideBarNode,
								...this._topRightSectionChildren(chatColumn, editorNode, auxiliaryBarNode, customViewGridNode),
								...sessionActivityBarColumnNodes,
							],
							size: contentHeight,
						}
					]
				},
				orientation: Orientation.VERTICAL,
				width,
				height
			};
		}

		// Right section: Top Right | Panel (vertical)
		const rightSection: ISerializedNode = {
			type: 'branch',
			data: [topRightSection, panelNode],
			size: rightSectionWidth
		};

		// Content section: Sidebar | Right section (horizontal)
		const contentSection: ISerializedNode = {
			type: 'branch',
			data: [sideBarNode, rightSection, ...sessionActivityBarColumnNodes],
			size: contentHeight
		};

		const result: ISerializedGrid = {
			root: {
				type: 'branch',
				size: width,
				data: [
					titleBarNode,
					contentSection
				]
			},
			orientation: Orientation.VERTICAL,
			width,
			height
		};

		return result;
	}

	//#endregion

	//#region Layout Methods

	protected _previousViewportClass: string | undefined;

	layout(): void {
		const layoutViewportDimension = getClientArea(
			this.mainWindowFullscreen ? mainWindow.document.body : this.parent
		);

		// Update viewport classification and toggle mobile CSS classes
		const previousClass = this._previousViewportClass;
		this.layoutPolicy.update(layoutViewportDimension.width, layoutViewportDimension.height);
		const currentClass = this.layoutPolicy.viewportClass.get();
		this._mainContainerDimension = currentClass === 'phone'
			? getMobileViewportDimension(layoutViewportDimension, getWindow(this.parent).visualViewport)
			: layoutViewportDimension;
		this.mainContainer.classList.toggle(LayoutClasses.PHONE_LAYOUT, currentClass === 'phone');
		this.mainContainer.classList.toggle(LayoutClasses.MODERN_UI_COMPACT, this.isModernUICompact());

		// When viewport class changes at runtime (e.g., device emulation toggle),
		// update part visibility and create/destroy mobile components
		if (previousClass !== undefined && previousClass !== currentClass) {
			if (currentClass === 'phone' && !this.mobileTopBarElement) {
				this.createMobileTitlebar();
				// Hide titlebar in grid on phone (replaced by MobileTitlebarPart)
				this.workbenchGrid.setViewVisible(this.titleBarPartView, false);
				// On phone, only chat is visible — hide everything else first
				const defaults = this.layoutPolicy.getPartVisibilityDefaults();
				if (this.partVisibility.sidebar !== defaults.sidebar) {
					this.setSideBarHidden(!defaults.sidebar);
				}
				if (this.partVisibility.auxiliaryBar !== defaults.auxiliaryBar) {
					this.setAuxiliaryBarHidden(!defaults.auxiliaryBar);
				}
				if (this.partVisibility.panel !== defaults.panel) {
					this.setPanelHidden(!defaults.panel);
				}
			} else if (currentClass !== 'phone' && this.mobileTopBarElement) {
				// Remove mobile components when leaving phone layout
				this.mobileTopBarDisposables.clear();
				this.mobileTopBarElement = undefined;
				// Restore titlebar in grid
				this.workbenchGrid.setViewVisible(this.titleBarPartView, true);
				// Restore desktop part visibility
				const defaults = this.layoutPolicy.getPartVisibilityDefaults();
				if (this.partVisibility.sidebar !== defaults.sidebar) {
					this.setSideBarHidden(!defaults.sidebar);
				}
				if (this.partVisibility.sessions !== defaults.sessions) {
					this.setSessionsHidden(!defaults.sessions);
				}
				if (this.partVisibility.auxiliaryBar !== defaults.auxiliaryBar) {
					this.setAuxiliaryBarHidden(!defaults.auxiliaryBar);
				}
				if (this.partVisibility.panel !== defaults.panel) {
					this.setPanelHidden(!defaults.panel);
				}
			}

			// Re-run updateStyles() on pane composite parts so that
			// mobile Part subclasses can re-apply or clear card-chrome
			// inline styles based on the new `.phone-layout` class.
			for (const partId of [Parts.SESSIONS_PART, Parts.CUSTOM_VIEW_GRID_PART, Parts.SIDEBAR_PART, Parts.AUXILIARYBAR_PART, Parts.PANEL_PART]) {
				this.parts.get(partId)?.updateStyles();
			}

			this._updateMobileCustomViewNavigation();
		}
		this._previousViewportClass = currentClass;

		this.logService.trace(`Workbench#layout, height: ${this._mainContainerDimension.height}, width: ${this._mainContainerDimension.width}`);

		size(this.mainContainer, this._mainContainerDimension.width, this._mainContainerDimension.height);


		this._layoutGrid();

		// Dock + layout the auxiliary bar inside the editor part so the
		// editor tab bar spans the full width above both.
		this._attachSidePane();
		this._layoutSidePane();

		this.layoutMobileSidebar();

		// Emit as event
		this.handleContainerDidLayout(this.mainContainer, this._mainContainerDimension);
	}

	/** The fixed density-specific gutter at the exterior grid edges. */
	private _gridGutter(): number {
		return this.layoutPolicy.viewportClass.get() === 'phone' || this.isModernUICompact() ? 0 : AGENTS_FLOATING_PANEL_GAP;
	}

	private _sessionActivityBarColumnGap(): number {
		const spacing = this.getPanelSpacing();
		const frameInset = this.isEditorPaneVisible() ? getSidePaneFrameInset(this.mainContainer, spacing) : getSessionsPartFrameInset(this.mainContainer, spacing);
		return Math.max(0, this._gridGutter() - frameInset);
	}

	private _updateSessionActivityBarColumnLayout(column: SessionActivityBarColumn): void {
		column.setLayout(this._sessionActivityBarColumnGap(), this.isModernUICompact(), this.sessionActivityBarSize?.get() ?? MenuActivityBarSize.Compact);
	}

	protected _layoutGrid(): void {
		const mobileTopBarHeight = this.mobileTopBarElement?.offsetHeight ?? 0;
		// Keep the desktop grid margin stable when sidebar visibility changes.
		const gridGutterW = this._gridGutter();
		const gridGutterH = gridGutterW;
		if (this.sessionActivityBarColumn) {
			this._updateSessionActivityBarColumnLayout(this.sessionActivityBarColumn);
		}
		this.workbenchGrid.layout(
			this._mainContainerDimension.width - gridGutterW,
			this._mainContainerDimension.height - mobileTopBarHeight - gridGutterH
		);
	}

	handleDockedEditorPartLayout(nodeWidth: number): void {
		this._onEditorNodeResized(nodeWidth);
	}

	isEditorRevealedExplicitly(): boolean {
		return this._editorRevealedExplicitly;
	}

	revealEditorPartExplicitly(): void {
		// Preserve the distinction from automatic layout-driven reveals.
		// Re-assert the flag even when already visible (the early-return in
		// setEditorHidden would otherwise skip it).
		this._editorRevealedExplicitly = true;
		this.setEditorHidden(false, /* explicit */ true);
	}

	getDockedAuxiliaryBarWidth(): number {
		return 0;
	}

	setDockedAuxiliaryBarWidth(_width: number): void { }

	getDockedAuxiliaryBarHeight(): number {
		return 0;
	}

	setDockedAuxiliaryBarHeight(_height: number): void { }

	getPreferredEditorPartWidth(): number | undefined {
		return undefined;
	}

	private layoutMobileSidebar(): void {
		const sidebarContainer = this.getContainer(mainWindow, Parts.SIDEBAR_PART);
		const sidebarPart = this.getPart(Parts.SIDEBAR_PART);
		if (!sidebarContainer) {
			return;
		}

		// On phone the sidebar renders as a full-viewport overlay drawer.
		// Geometry is fully expressed in CSS — see
		// `mobileChatShell.css` (split-view-view fills the grid) and
		// `sidebarPart.css` (drawer animation, z-index). We avoid setting
		// inline position/size styles here because writing them after the
		// grid has already laid out and painted the sidebar causes a
		// visible one-frame snap on toggle.
		const isPhone = this.layoutPolicy.viewportClass.get() === 'phone';
		if (!isPhone || !this.partVisibility.sidebar) {
			sidebarContainer.classList.remove('mobile-overlay-sidebar');
			return;
		}

		sidebarContainer.classList.add('mobile-overlay-sidebar');

		// Re-layout the sidebar Part with the drawer's content dimensions
		// so its internal composite/list sizing matches the CSS-positioned
		// drawer (grid area minus the mobile top bar).
		const topBarHeight = this.mobileTopBarElement?.offsetHeight ?? 48;
		const drawerWidth = this._mainContainerDimension.width;
		const drawerHeight = Math.max(0, this._mainContainerDimension.height - topBarHeight);
		sidebarPart.layout(drawerWidth, drawerHeight, topBarHeight, 0);
	}

	private handleContainerDidLayout(container: HTMLElement, dimension: IDimension): void {
		if (container === this.mainContainer && this.workbenchGrid) {
			updateSashEndpoints(this.workbenchGrid.element, !this.isModernUICompact() && this.layoutPolicy.viewportClass.get() !== 'phone');
		}
		this._onDidLayoutContainer.fire({ container, dimension });
		if (container === this.mainContainer) {
			this._onDidLayoutMainContainer.fire(dimension);
		}
		if (container === this.activeContainer) {
			this._onDidLayoutActiveContainer.fire(dimension);
		}
	}

	isFloatingPanelsEnabled(): boolean {
		return false; // the agents window has its own floating card design
	}

	private updateLayoutDensity(configurationService: IConfigurationService): void {
		const density = configurationService.getValue<ModernUIDensity>(LayoutSettings.MODERN_UI_DENSITY);
		if (this.layoutDensity !== density) {
			this.layoutDensity = density;
			if (this.workbenchGrid) {
				this.layout();
			}
		}
	}

	isModernUICompact(): boolean {
		return this.layoutDensity === ModernUIDensity.Compact && this.layoutPolicy.viewportClass.get() !== 'phone';
	}

	getPanelSpacing(): number {
		return this.isModernUICompact() || this.layoutPolicy.viewportClass.get() === 'phone' ? 0 : this.panelSpacing;
	}

	getLayoutClasses(): string[] {
		return coalesce([
			!this.partVisibility.sidebar ? LayoutClasses.SIDEBAR_HIDDEN : undefined,
			!this._effectiveVisible(Parts.EDITOR_PART) ? LayoutClasses.MAIN_EDITOR_AREA_HIDDEN : undefined,
			!this._effectiveVisible(Parts.PANEL_PART) ? LayoutClasses.PANEL_HIDDEN : undefined,
			!this._effectiveVisible(Parts.AUXILIARYBAR_PART) ? LayoutClasses.AUXILIARYBAR_HIDDEN : undefined,
			!this.isEditorPaneVisible() ? LayoutClasses.EDITOR_PANE_HIDDEN : undefined,
			!this._effectiveVisible(Parts.SESSIONS_PART) ? LayoutClasses.SESSIONS_HIDDEN : undefined,
			!this.partVisibility.customViewGrid ? LayoutClasses.CUSTOM_VIEW_GRID_HIDDEN : undefined,
			LayoutClasses.STATUSBAR_HIDDEN, // agents window never has a status bar
			this.mainWindowFullscreen ? LayoutClasses.FULLSCREEN : undefined,
			this.layoutPolicy.viewportClass.get() === 'phone' ? LayoutClasses.PHONE_LAYOUT : undefined,
			`panel-alignment-${this.getPanelAlignment()}`,
			this.isModernUICompact() ? LayoutClasses.MODERN_UI_COMPACT : undefined,
		]);
	}

	/** The Agents workbench always docks a side pane beside the sessions. */
	get sidePane(): ISessionsHostSidePane { return this; }

	isEditorPaneVisible(): boolean {
		return this._effectiveVisible(Parts.EDITOR_PART) || this._effectiveVisible(Parts.AUXILIARYBAR_PART);
	}

	private _updateEditorPaneVisibilityClass(): void {
		const hidden = !this.isEditorPaneVisible();
		const classes = this.mainContainer.classList;
		if (this._scheduleSessionActivityBarColumnLayout && classes.contains(LayoutClasses.EDITOR_PANE_HIDDEN) !== hidden) {
			// A visibility callback may run inside Grid layout; resize the column after it settles.
			this._scheduleSessionActivityBarColumnLayout();
		}
		classes.toggle(LayoutClasses.EDITOR_PANE_HIDDEN, hidden);
	}

	//#endregion

	//#region Part Management

	registerPart(part: Part): IDisposable {
		const id = part.getId();
		this.parts.set(id, part);
		return toDisposable(() => this.parts.delete(id));
	}

	getPart(key: Parts): Part {
		const part = this.parts.get(key);
		if (!part) {
			throw new Error(`Unknown part ${key}`);
		}
		return part;
	}

	hasFocus(part: Parts): boolean {
		const container = part === Parts.TITLEBAR_PART && this.mobileTopBarElement ? this.mobileTopBarElement : this.getContainer(mainWindow, part);
		if (!container) {
			return false;
		}

		const activeElement = getActiveElement();
		if (!activeElement) {
			return false;
		}

		return isAncestorUsingFlowTo(activeElement, container);
	}

	focusPart(part: MULTI_WINDOW_PARTS, targetWindow: Window): void;
	focusPart(part: SINGLE_WINDOW_PARTS): void;
	focusPart(part: Parts, targetWindow: Window = mainWindow): void {
		if (part === Parts.TITLEBAR_PART && this.focusMobileTopBar && targetWindow === mainWindow) {
			this.focusMobileTopBar();
			return;
		}
		switch (part) {
			case Parts.EDITOR_PART:
				this.editorGroupService.activeGroup.focus();
				break;
			case Parts.PANEL_PART:
				this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.Panel)?.focus();
				break;
			case Parts.SIDEBAR_PART:
				this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.Sidebar)?.focus();
				break;
			case Parts.AUXILIARYBAR_PART:
				this._prepareAuxiliaryBarFocus();
				this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)?.focus();
				break;
			case Parts.SESSIONS_PART:
				// TODO: focus chat bar content once it is wired up
				this.getPart(Parts.SESSIONS_PART).getContainer()?.focus();
				break;
			case Parts.CUSTOM_VIEW_GRID_PART:
				this.customViewGridPartService.focusActiveView();
				break;
			default: {
				const container = this.getContainer(targetWindow, part);
				container?.focus();
			}
		}
	}

	focus(): void {
		this.focusPart(Parts.SESSIONS_PART);
	}

	//#endregion

	//#region Container Methods

	getContainer(targetWindow: Window): HTMLElement;
	getContainer(targetWindow: Window, part: Parts): HTMLElement | undefined;
	getContainer(targetWindow: Window, part?: Parts): HTMLElement | undefined {
		if (typeof part === 'undefined') {
			return this.getContainerFromDocument(targetWindow.document);
		}

		if (targetWindow === mainWindow) {
			return this.parts.get(part)?.getContainer();
		}

		if (part === Parts.EDITOR_PART || part === Parts.TITLEBAR_PART) {
			const container = this.getContainerFromDocument(targetWindow.document);
			const partCandidate = part === Parts.EDITOR_PART ? this.editorGroupService.getPart(container) : this.titleService.getPart(container);
			if (partCandidate instanceof Part) {
				return partCandidate.getContainer();
			}
		}

		return undefined;
	}

	whenContainerStylesLoaded(_window: CodeWindow): Promise<void> | undefined {
		return undefined;
	}

	//#endregion

	//#region Part Visibility

	isActivityBarHidden(): boolean {
		return true; // No activity bar in this layout
	}

	/**
	 * Parts a visible custom view replaces. While the custom view grid is shown
	 * these keep their desired (per-session) visibility state but are not
	 * rendered, so hiding the custom view restores whatever the layout
	 * controller last asked for — including changes made while it was shown.
	 */
	private static readonly _CUSTOM_VIEW_EXCLUSIVE_PARTS = [
		Parts.SESSIONS_PART,
		Parts.EDITOR_PART,
		Parts.AUXILIARYBAR_PART,
		Parts.PANEL_PART
	] as const;

	/** The desired visibility of a part, ignoring any custom view showing over it. */
	private _desiredVisible(part: Parts): boolean {
		switch (part) {
			case Parts.SESSIONS_PART:
				return this.partVisibility.sessions;
			case Parts.EDITOR_PART:
				return this.partVisibility.editor;
			case Parts.AUXILIARYBAR_PART:
				return this.partVisibility.auxiliaryBar;
			case Parts.PANEL_PART:
				return this.partVisibility.panel;
			default:
				return false;
		}
	}

	/** Whether a part is actually rendered right now. */
	protected _effectiveVisible(part: Parts): boolean {
		if (part === Parts.PANEL_PART && this.partVisibility.customViewGrid) {
			return this._customViewAllowsPanel && this._customViewPanelVisible;
		}
		if (!this._desiredVisible(part)) {
			return false;
		}
		return !this.partVisibility.customViewGrid;
	}

	/**
	 * Whether the editor grid node should be shown. In the desktop layout the
	 * node also hosts the docked auxiliary bar, so it follows both parts.
	 */
	protected _editorNodeShouldBeVisible(): boolean {
		return this._editorNodeVisible(this._effectiveVisible(Parts.EDITOR_PART), this._effectiveVisible(Parts.AUXILIARYBAR_PART));
	}

	/** Whether `targetWindow` is built of content parts, such as a chat window, rather than of an editor part of its own. */
	private _hasContentParts(targetWindow: Window): boolean {
		const windowId = getWindowId(targetWindow);
		return !!this.editorGroupService?.parts.some(part => part.windowId === windowId && part instanceof ContentPart);
	}

	isVisible(part: SINGLE_WINDOW_PARTS): boolean;
	isVisible(part: MULTI_WINDOW_PARTS, targetWindow: Window): boolean;
	isVisible(part: Parts, targetWindow?: Window): boolean {
		if (targetWindow && targetWindow !== mainWindow && part === Parts.EDITOR_PART && this._hasContentParts(targetWindow)) {
			// The editor parts of a window built of content parts, such as a chat window, show whether this window's editor
			// part shows or not. Those of editor windows follow this window's, as before.
			return true;
		}
		switch (part) {
			case Parts.TITLEBAR_PART:
				// On phone layout the grid titlebar is hidden (replaced by MobileTitlebarPart)
				return this.layoutPolicy.viewportClass.get() !== 'phone';
			case Parts.SIDEBAR_PART:
				return this.partVisibility.sidebar;
			case Parts.AUXILIARYBAR_PART:
			case Parts.EDITOR_PART:
			case Parts.PANEL_PART:
			case Parts.SESSIONS_PART:
				return this._effectiveVisible(part);
			case Parts.CUSTOM_VIEW_GRID_PART:
				return this.partVisibility.customViewGrid;
			case Parts.ACTIVITYBAR_PART:
			case Parts.STATUSBAR_PART:
			case Parts.BANNER_PART:
			default:
				return false;
		}
	}

	setPartHidden(hidden: boolean, part: Parts): void {
		switch (part) {
			case Parts.SIDEBAR_PART:
				this.setSideBarHidden(hidden);
				break;
			case Parts.AUXILIARYBAR_PART:
				this.setAuxiliaryBarHidden(hidden);
				break;
			case Parts.EDITOR_PART:
				this.setEditorHidden(hidden);
				break;
			case Parts.PANEL_PART:
				this.setPanelHidden(hidden);
				break;
			case Parts.SESSIONS_PART:
				this.setSessionsHidden(hidden);
				break;
		}
	}

	toggleSecondarySideBar(): void {
		// The side panel is replaced by the custom view grid while one is shown.
		if (this.partVisibility.customViewGrid) {
			return;
		}

		const visible = !this.isSecondarySideBarVisible();
		this.setAuxiliaryBarHidden(!visible);
		alert(visible
			? localize('auxiliaryBarVisible', "Secondary Side Bar shown")
			: localize('auxiliaryBarHidden', "Secondary Side Bar hidden"));
	}

	isSecondarySideBarVisible(): boolean {
		return this.isVisible(Parts.AUXILIARYBAR_PART);
	}

	isSidePaneVisible(): boolean {
		const { editor, auxiliaryBar } = this._getSidePaneState();
		return editor || auxiliaryBar;
	}

	toggleSidePane(options?: ISidePaneToggleOptions): boolean {
		const stop = options?.stop && !this.isSidePaneVisible() ? options.stop : undefined;
		this._sidePaneOpeningStop = stop;
		let visible: boolean;
		try {
			visible = this._toggleSidePaneComposition(options);
		} finally {
			this._sidePaneOpeningStop = undefined;
		}
		if (stop && visible) {
			this.setSidePaneWidth(stop);
		}
		return visible;
	}

	private _toggleSidePaneComposition(options: ISidePaneToggleOptions | undefined): boolean {
		const sidePaneHadFocus = this.hasFocus(Parts.EDITOR_PART) || this.hasFocus(Parts.AUXILIARYBAR_PART);
		const stateBeforeToggle = this._getSidePaneState();
		const editorWasMaximized = this.isEditorMaximized();
		this._onWillToggleSidePane.fire();
		let revealedWithoutEditor = false;
		try {
			// Exit maximize before toggling so any restored parts are included in the
			// visibility transition rather than reappearing after the side pane hides.
			if (editorWasMaximized) {
				this.setEditorMaximized(false);
			}

			const visible = !this.isSidePaneVisible();
			if (!visible) {
				this._restoreSidePaneEditorMaximizedOnShow = editorWasMaximized;
			}
			const suppressEditorPartAutoVisibility = this.suppressEditorPartAutoVisibility();
			try {
				// Hide in the reverse order of show so grid sizing restores correctly.
				if (visible) {
					const restore = this._sidePaneStateBeforeHide ?? this._defaultSidePaneState;
					this.setEditorHidden(!restore.editor, false, true);
					this._setAuxiliaryBarHidden(!restore.auxiliaryBar, undefined, true);
				} else {
					this._sidePaneStateBeforeHide = this._getSidePaneState();
					this.setEditorHidden(true);
					this._setAuxiliaryBarHidden(true, undefined, true);
				}
			} finally {
				suppressEditorPartAutoVisibility.dispose();
			}
			if (!stateBeforeToggle.editor && !stateBeforeToggle.auxiliaryBar && this.isSidePaneVisible()) {
				// Reveal calls above explicitly skip notification; notify once after the
				// complete editor/aux composition has settled.
				this._onSidePaneRevealed();
				revealedWithoutEditor = !this.partVisibility.editor;
			}
			if (visible) {
				const restoreEditorMaximized = this._restoreSidePaneEditorMaximizedOnShow;
				this._restoreSidePaneEditorMaximizedOnShow = false;
				if (restoreEditorMaximized && options?.restoreMaximized !== false) {
					this.setEditorMaximized(true);
				}
			}
		} finally {
			this._onDidToggleSidePane.fire({ before: stateBeforeToggle, after: this._getSidePaneState() });
		}
		if (revealedWithoutEditor && this.partVisibility.editor) {
			// Listeners can reopen the focused chat's own composition, revealing editor content after the Details-only reveal.
			if (this._sessionsListAutoHide === 'adaptive') {
				this._fitSidePaneEditorContent();
			} else if (!this.partVisibility.sidebar && this._isSessionsListLinkedToSidePane()) {
				this._sizeRevealedSidePane();
			}
		}

		const visible = this.isSidePaneVisible();
		if (!visible && sidePaneHadFocus) {
			this.focusPart(Parts.SESSIONS_PART);
		}
		return visible;
	}

	hideSidePane(): void {
		if (this.isSidePaneVisible()) {
			this.toggleSidePane();
		}
	}

	/** The parts that toggling the closed side pane reopens. */
	protected _getSidePaneReopenState(): ISidePaneState {
		return this._sidePaneStateBeforeHide ?? this._defaultSidePaneState;
	}

	captureSidePaneComposition(): ISidePaneState {
		return this._getSidePaneState();
	}

	restoreSidePaneComposition(composition: ISidePaneState): void {
		const before = this._getSidePaneState();
		if (before.editor === composition.editor && before.auxiliaryBar === composition.auxiliaryBar) {
			return;
		}

		const suppressEditorPartAutoVisibility = this.suppressEditorPartAutoVisibility();
		try {
			this.setEditorHidden(!composition.editor, false, true);
			this._setAuxiliaryBarHidden(!composition.auxiliaryBar, undefined, true);
		} finally {
			suppressEditorPartAutoVisibility.dispose();
		}

		if (!before.editor && !before.auxiliaryBar && (composition.editor || composition.auxiliaryBar)) {
			this._onSidePaneRevealed();
		}
	}

	private _getSidePaneState(): ISidePaneState {
		const editor = this.isVisible(Parts.EDITOR_PART, mainWindow);
		const auxiliaryBar = this.isVisible(Parts.AUXILIARYBAR_PART);
		return { editor, auxiliaryBar };
	}

	private setSideBarHidden(hidden: boolean): void {
		if (this.partVisibility.sidebar === !hidden) {
			return;
		}

		// Any other change hands the Sessions list back to the user.
		if (!this._updatingSidebarForSidePane) {
			this._sidebarHiddenForSidePane = false;
		}
		if (!this._togglingSessionsList) {
			this._sidePaneHiddenForSidebar = false;
			this._sidePaneNarrowedForSidebar = undefined;
		}

		const resizeContext = this._prepareSideBarResize(hidden);

		this.partVisibility.sidebar = !hidden;
		this.mainContainer.classList.toggle(LayoutClasses.SIDEBAR_HIDDEN, hidden);

		// Propagate to grid
		this.workbenchGrid.setViewVisible(
			this.sideBarPartView,
			!hidden,
		);
		if (!hidden && !this._togglingSessionsList) {
			this._restoreSidebarWidthHiddenForSidePane();
		}

		this._applySideBarResize(hidden, resizeContext);

		// If sidebar becomes hidden, also hide the current active pane composite
		if (hidden && this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.Sidebar)) {
			this.paneCompositeService.hideActivePaneComposite(ViewContainerLocation.Sidebar);
		}

		// If sidebar becomes visible, show last active Viewlet or default viewlet
		if (!hidden && !this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.Sidebar)) {
			const viewletToOpen = this.paneCompositeService.getLastActivePaneCompositeId(ViewContainerLocation.Sidebar) ??
				this.viewDescriptorService.getDefaultViewContainer(ViewContainerLocation.Sidebar)?.id;
			if (viewletToOpen) {
				this.paneCompositeService.openPaneComposite(viewletToOpen, ViewContainerLocation.Sidebar);
			}
		}

		this.layoutMobileSidebar();
		this._savePartVisibility();
		this._layoutGrid();
	}

	setAuxiliaryBarHidden(hidden: boolean): void {
		this._setAuxiliaryBarHidden(hidden);
	}

	setAuxiliaryBarHiddenForResize(hidden: boolean): void {
		this._setAuxiliaryBarHidden(hidden, 'resize');
	}

	private _setAuxiliaryBarHidden(hidden: boolean, source?: 'resize', skipSidePaneReveal: boolean = false): void {
		if (this.partVisibility.auxiliaryBar === !hidden) {
			return;
		}

		const sidePaneWasClosed = !this.partVisibility.editor && !this.partVisibility.auxiliaryBar;
		if (!hidden && sidePaneWasClosed) {
			this._captureSidebarWidthBeforeSidePaneReveal();
		}

		if (hidden) {
			this._restoreAttachedEditorMaximizedOnShow = false;
		}

		// Hiding Details can reveal editor content in their place, which fits the side pane once only it remains.
		const editorHiddenBefore = !this.partVisibility.editor;
		this._deferringSidePaneEditorContentFit = hidden;
		try {
			this._onWillHideAuxiliaryBar(hidden);
		} finally {
			this._deferringSidePaneEditorContentFit = false;
		}

		this.partVisibility.auxiliaryBar = !hidden;
		this.mainContainer.classList.toggle(LayoutClasses.AUXILIARYBAR_HIDDEN, !this._effectiveVisible(Parts.AUXILIARYBAR_PART));

		this._applyAuxiliaryBarVisibility(hidden, source);
		this._updateEditorPaneVisibilityClass();

		// If auxiliary bar becomes hidden, also hide the current active pane composite
		if (hidden && this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)) {
			this.paneCompositeService.hideActivePaneComposite(ViewContainerLocation.AuxiliaryBar);
		}

		// If auxiliary bar becomes visible, show last active pane composite or default
		if (!hidden && !this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)) {
			const paneCompositeToOpen = this.paneCompositeService.getLastActivePaneCompositeId(ViewContainerLocation.AuxiliaryBar) ??
				this.viewDescriptorService.getDefaultViewContainer(ViewContainerLocation.AuxiliaryBar)?.id;
			if (paneCompositeToOpen && this._shouldOpenAuxiliaryPaneComposite(paneCompositeToOpen)) {
				this.paneCompositeService.openPaneComposite(paneCompositeToOpen, ViewContainerLocation.AuxiliaryBar);
			}
		}

		if (!source) {
			this._savePartVisibility();
		}

		if (!hidden && sidePaneWasClosed && !skipSidePaneReveal) {
			this._onSidePaneRevealed();
		}
		if (hidden) {
			this._showSidebarIfSidePaneClosed();
			if (editorHiddenBefore && this.partVisibility.editor) {
				this._fitSidePaneEditorContent();
			}
		}
	}

	/**
	 * Whether the given auxiliary-bar view container currently has content to show
	 * (mirrors `IViewsService.isViewContainerActive`: a `hideIfEmpty` container is
	 * only active once it has at least one active view descriptor). Used to avoid
	 * presenting an empty docked detail panel.
	 */
	protected _isAuxViewContainerActive(containerId: string): boolean {
		const viewContainer = this.viewDescriptorService.getViewContainerById(containerId);
		if (!viewContainer) {
			return false;
		}
		if (!viewContainer.hideIfEmpty) {
			return true;
		}
		return this.viewDescriptorService.getViewContainerModel(viewContainer).activeViewDescriptors.length > 0;
	}

	setEditorHidden(hidden: boolean, explicit: boolean = false, skipSidePaneReveal: boolean = false): void {
		if (this.partVisibility.editor === !hidden) {
			return;
		}

		const sidePaneWasClosed = !this.partVisibility.editor && !this.partVisibility.auxiliaryBar;
		if (!hidden && sidePaneWasClosed) {
			this._captureSidebarWidthBeforeSidePaneReveal();
		}
		const panelSizeBeforeEditorReveal = !hidden && this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop && this._effectiveVisible(Parts.PANEL_PART)
			? this.workbenchGrid.getViewSize(this.panelPartView)
			: undefined;

		// Track whether this visible state was an explicit user reveal.
		this._editorRevealedExplicitly = !hidden && explicit;

		this._runWithEditorResizeSyncSuspended(() => {
			// If hiding the editor while maximized
			if (hidden && this._editorMaximized) {
				this.setEditorMaximized(false);
			}

			this.partVisibility.editor = !hidden;
			this.mainContainer.classList.toggle(LayoutClasses.MAIN_EDITOR_AREA_HIDDEN, !this._effectiveVisible(Parts.EDITOR_PART));

			if (this.editorPartView) {
				this._applyEditorVisibility(hidden);
			}
			this._updateEditorPaneVisibilityClass();

			this._savePartVisibility();
		});
		if (panelSizeBeforeEditorReveal) {
			this.workbenchGrid.resizeView(this.panelPartView, panelSizeBeforeEditorReveal);
		}

		if (!hidden && sidePaneWasClosed && !skipSidePaneReveal) {
			this._onSidePaneRevealed();
		} else if (!hidden && !sidePaneWasClosed) {
			// Editor content appears beside Details in a side pane that is already open.
			this._fitSidePaneEditorContent();
		}
		if (hidden) {
			this._showSidebarIfSidePaneClosed();
			this._fitSidePaneWithoutEditorContent();
		}
	}

	/**
	 * Fires when the side pane (editor part and/or auxiliary bar) transitions from
	 * fully hidden to visible.
	 */
	protected _onSidePaneRevealed(): void {
		this._sidePaneHiddenForSidebar = false;
		this._hideSidebarForRevealedSidePane();
		this._sidebarWidthBeforeSidePaneReveal = undefined;
		this._onDidRevealSidePane.fire();
	}

	private _captureSidebarWidthBeforeSidePaneReveal(): void {
		this._sidebarWidthBeforeSidePaneReveal = this.partVisibility.sidebar && this.workbenchGrid
			? this.workbenchGrid.getViewSize(this.sideBarPartView).width
			: undefined;
	}

	setAutoHideSessionsList(mode: SessionsListAutoHide): void {
		this._sessionsListAutoHide = mode;
		if (mode !== 'adaptive') {
			this._sidePaneNarrowedForSidebar = undefined;
		}
	}

	toggleSessionsList(): boolean {
		const visible = !this.partVisibility.sidebar;
		const linked = this._isSessionsListLinkedToSidePane();
		const sidePaneVisible = this.isSidePaneVisible();
		// Read before the grid lays out the side pane at the width that the Sessions list gives up or takes.
		const narrowedForSidebar = this._sidePaneNarrowedForSidebar;
		// Planned before the Sessions list takes its width from the chat, and from the side pane where the grid gives it some.
		const room = linked && visible && sidePaneVisible ? this._roomForSessionsList() : undefined;
		const sidePaneWidth = room === 'narrow' ? this.workbenchGrid.getViewSize(this.editorPartView).width : undefined;
		this._togglingSessionsList = true;
		try {
			this.setSideBarHidden(!visible);
		} finally {
			this._togglingSessionsList = false;
		}
		if (room === 'close') {
			this.toggleSidePane();
			this._sidePaneHiddenForSidebar = !this.isSidePaneVisible();
			if (this._sidePaneHiddenForSidebar) {
				status(localize('sidePaneHiddenForSessionsList', "Side panel closed while the Sessions list is shown"));
			}
		} else if (room === 'narrow' && sidePaneWidth !== undefined) {
			this._sidePaneNarrowedForSidebar = this._narrowSidePaneForSessionsList(sidePaneWidth);
			if (this._sidePaneNarrowedForSidebar) {
				status(localize('sidePaneNarrowedForSessionsList', "Side panel narrowed while the Sessions list is shown"));
			}
		} else if (linked && !visible && this._sidePaneHiddenForSidebar && !sidePaneVisible) {
			this._sidePaneHiddenForSidebar = false;
			if (this.toggleSidePane()) {
				// Closing this side pane shows the Sessions list again, as when the user opened it.
				this._sidebarHiddenForSidePane = true;
				this._savePartVisibility();
				status(localize('sidePaneShownForHiddenSessionsList', "Side panel reopened"));
			}
		} else if (linked && !visible && sidePaneVisible && narrowedForSidebar) {
			this._sidePaneNarrowedForSidebar = undefined;
			this._widenSidePaneForSessionsList(narrowedForSidebar.from);
			// Closing this side pane shows the Sessions list again, as when it hid for the side pane.
			this._sidebarHiddenForSidePane = true;
			this._savePartVisibility();
			status(localize('sidePaneWidenedForHiddenSessionsList', "Side panel widened"));
		}
		if (visible) {
			// Once the side pane that showing the list closed or narrowed gave its width back.
			this._restoreSidebarWidthHiddenForSidePane();
		}
		return visible;
	}

	/** How the open side pane makes room for the Sessions list to show beside it: as it is, at its panel stop, or closed. */
	private _roomForSessionsList(): 'keep' | 'narrow' | 'close' {
		return this._sessionsListAutoHide === 'adaptive' ? this._sidePaneRoomForSessionsList() : 'close';
	}

	getLinkedLayoutEffect(change: LinkedLayoutChange): LinkedLayoutEffect | undefined {
		const sessionsListVisible = this.partVisibility.sidebar;
		const sidePaneVisible = this.isSidePaneVisible();
		if (change === 'closeSidePane') {
			return sidePaneVisible && this._sidebarHiddenForSidePane ? 'showSessionsList' : undefined;
		}
		if (!this._isSessionsListLinkedToSidePane()) {
			return undefined;
		}
		const adaptive = this._sessionsListAutoHide === 'adaptive';
		switch (change) {
			case 'showSessionsList': {
				const room = !sessionsListVisible && sidePaneVisible ? this._roomForSessionsList() : 'keep';
				return room === 'close' ? 'closeSidePane' : room === 'narrow' ? 'narrowSidePane' : undefined;
			}
			case 'hideSessionsList':
				if (sessionsListVisible && !sidePaneVisible && this._sidePaneHiddenForSidebar) {
					return 'reopenSidePane';
				}
				return sessionsListVisible && sidePaneVisible && this._sidePaneNarrowedForSidebar ? 'widenSidePane' : undefined;
			case 'openSidePane':
			case 'openSidePaneAtPanelStop':
			case 'openSidePaneAtEditorStop': {
				const stop = change === 'openSidePaneAtPanelStop' ? 'narrow' : change === 'openSidePaneAtEditorStop' ? 'wide' : undefined;
				return sessionsListVisible && !sidePaneVisible && (!adaptive || this._closedSidePaneNeedsSessionsListWidth(stop)) ? 'hideSessionsList' : undefined;
			}
			case 'moveSidePaneToPanelStop':
				return adaptive && sidePaneVisible && !sessionsListVisible && this._sidebarHiddenForSidePane && this._sessionsListFitsBesidePanelStop() ? 'showSessionsList' : undefined;
			case 'moveSidePaneToEditorStop':
				return adaptive && sidePaneVisible && sessionsListVisible && this._sidePaneNeedsSessionsListWidth('wide') ? 'hideSessionsList' : undefined;
		}
	}

	/** The width that the Sessions list has, or that it takes when it shows. */
	protected _sessionsListWidthToShow(): number {
		if (this.partVisibility.sidebar) {
			return this.workbenchGrid.getViewSize(this.sideBarPartView).width;
		}
		return this._sidebarWidthHiddenForSidePane
			?? this.workbenchGrid.getViewCachedVisibleSize(this.sideBarPartView)
			?? this._defaultSideBarSize(this.layoutPolicy.getPartSizes(this.mainContainerDimension.width, this.mainContainerDimension.height).sideBarSize);
	}

	/** Gives the Sessions list back the width it had when the side pane hid it, once it shows again. */
	private _restoreSidebarWidthHiddenForSidePane(): void {
		const width = this._sidebarWidthHiddenForSidePane;
		this._sidebarWidthHiddenForSidePane = undefined;
		if (width === undefined || !this.partVisibility.sidebar || !this.workbenchGrid) {
			return;
		}
		const size = this.workbenchGrid.getViewSize(this.sideBarPartView);
		if (size.width < width) {
			this._runWithEditorResizeSyncSuspended(() => this.workbenchGrid.resizeView(this.sideBarPartView, { width, height: size.height }));
		}
	}

	/** Whether toggling the Sessions list and opening the side pane make room for each other, as `sessions.sidePane.autoHideSessionsList` sets. */
	protected _isSessionsListLinkedToSidePane(): boolean {
		return this._sessionsListAutoHide !== 'never'
			&& this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop
			&& this.isRestored()
			&& !!this.workbenchGrid
			&& !this._editorMaximized
			&& !this.partVisibility.customViewGrid
			&& this.layoutPolicy.viewportClass.get() !== 'phone';
	}

	/**
	 * Makes room for a side pane the user opened: hides the Sessions list, in the adaptive link only where the side pane
	 * needs its width, and lets the layout size the side pane. Session-switch restores, which suppress editor
	 * auto-visibility, do not hide the Sessions list.
	 */
	private _hideSidebarForRevealedSidePane(): void {
		if (!this._isSessionsListLinkedToSidePane() || this._isEditorPartAutoVisibilitySuppressed) {
			return;
		}
		// The side pane that the user opens, or opens editor content in, is sized afresh.
		this._sidePaneNarrowedForSidebar = undefined;
		if (this.partVisibility.sidebar && (this._sessionsListAutoHide !== 'adaptive' || this._sidePaneNeedsSessionsListWidth(this._sidePaneOpeningStop))) {
			this._hideSidebarForSidePane();
		}
		this._sizeRevealedSidePane();
	}

	/**
	 * In the adaptive link, makes room for editor content that appears in an open side pane, such as a file opened from
	 * the Files view beside it, as if the side pane opened with it.
	 */
	private _fitSidePaneEditorContent(): void {
		if (this._sessionsListAutoHide !== 'adaptive' || !this.partVisibility.editor || this._deferringSidePaneEditorContentFit) {
			return;
		}
		this._hideSidebarForRevealedSidePane();
	}

	/**
	 * In the adaptive link, shows the Sessions list that the side pane hid once editor content closes in it and the
	 * remaining Details leave the chat its width beside the list, as wide as the side pane stays. Session-switch restores
	 * leave the list alone.
	 */
	private _fitSidePaneWithoutEditorContent(): void {
		if (this._sessionsListAutoHide !== 'adaptive' || this.partVisibility.editor || !this.partVisibility.auxiliaryBar || this._isEditorPartAutoVisibilitySuppressed || !this._isSessionsListLinkedToSidePane()) {
			return;
		}
		// A width that the Sessions list narrowed the side pane from was for its editor content.
		this._sidePaneNarrowedForSidebar = undefined;
		// Details docked above or below editor content keep the side pane's width when it closes.
		if (this._sidebarHiddenForSidePane && this._sidePaneRoomForSessionsList() === 'keep') {
			this._showSidebarHiddenForSidePane();
		}
	}

	/** Hides the Sessions list to make room for the side pane, until the side pane closes or leaves it the width. */
	protected _hideSidebarForSidePane(): void {
		if (!this.partVisibility.sidebar) {
			return;
		}
		const sidebarHadFocus = this.hasFocus(Parts.SIDEBAR_PART);
		this._sidebarWidthHiddenForSidePane = Math.max(this.workbenchGrid.getViewSize(this.sideBarPartView).width, this._sidebarWidthBeforeSidePaneReveal ?? 0);
		this._sidebarHiddenForSidePane = true;
		this._setSideBarHiddenForSidePane(true);
		if (sidebarHadFocus) {
			if (this.partVisibility.editor) {
				this.focusPart(Parts.EDITOR_PART, mainWindow);
			} else {
				this.focusPart(Parts.AUXILIARYBAR_PART);
			}
		}
		status(localize('sessionsListHiddenForSidePane', "Sessions list hidden while the side panel is open"));
	}

	/** Shows the Sessions list that the side pane hid, now that the side pane leaves it the width. */
	protected _showSidebarHiddenForSidePane(): void {
		if (!this._sidebarHiddenForSidePane || this.partVisibility.sidebar) {
			return;
		}
		this._sidebarHiddenForSidePane = false;
		this._setSideBarHiddenForSidePane(false);
		status(localize('sessionsListShownBesideSidePane', "Sessions list shown beside the side panel"));
	}

	/**
	 * Shows the Sessions list again once the side pane that hid it is fully closed, also by a
	 * session switch: switching never reopens a closed side pane, so the list would stay hidden.
	 */
	private _showSidebarIfSidePaneClosed(): void {
		// Compositions that pass through a closed side pane while they apply, such as switching sessions, keep it.
		if (!this.partVisibility.editor && !this.partVisibility.auxiliaryBar && !this._isEditorPartAutoVisibilitySuppressed) {
			this._sidePaneNarrowedForSidebar = undefined;
		}
		if (!this._sidebarHiddenForSidePane
			|| this._isEditorPartAutoVisibilitySuppressed
			|| this.partVisibility.editor
			|| this.partVisibility.auxiliaryBar
			|| !this.workbenchGrid
			|| this.layoutPolicy.viewportClass.get() === 'phone') {
			return;
		}
		this._sidebarHiddenForSidePane = false;
		this._setSideBarHiddenForSidePane(false);
		// While linked, the Sessions list took the side pane's place, so hiding it reopens the side pane.
		this._sidePaneHiddenForSidebar = this._isSessionsListLinkedToSidePane();
		status(localize('sessionsListShownForClosedSidePane', "Sessions list shown"));
	}

	private _setSideBarHiddenForSidePane(hidden: boolean): void {
		this._updatingSidebarForSidePane = true;
		try {
			this.setSideBarHidden(hidden);
		} finally {
			this._updatingSidebarForSidePane = false;
		}
	}

	/** Sizes a side pane the user opened while the Sessions list auto-hides for it. */
	protected _sizeRevealedSidePane(): void { }

	// The adaptive link of the Sessions list and the side pane measures them; layouts without it make room as `always`.

	/**
	 * Whether the open side pane needs the Sessions list's width beside a readable chat: at `stop`, or else as it shows,
	 * where editor content goes to the editor stop.
	 */
	protected _sidePaneNeedsSessionsListWidth(_stop?: SidePaneWidth): boolean {
		return true;
	}

	/** Like {@link _sidePaneNeedsSessionsListWidth} for the closed side pane, with what it reopens with. */
	protected _closedSidePaneNeedsSessionsListWidth(_stop?: SidePaneWidth): boolean {
		return true;
	}

	/** How the open side pane makes room for the hidden Sessions list to show beside it in the adaptive link. */
	protected _sidePaneRoomForSessionsList(): 'keep' | 'narrow' | 'close' {
		return 'close';
	}

	/** Whether the hidden Sessions list fits beside the open side pane once the side pane moves to its panel stop. */
	protected _sessionsListFitsBesidePanelStop(): boolean {
		return false;
	}

	/**
	 * Narrows the open side pane to its panel stop to make room for the Sessions list, and returns the width it had before
	 * the list showed, `from`, and its width now.
	 */
	protected _narrowSidePaneForSessionsList(_from: number): { readonly from: number; readonly to: number } | undefined {
		return undefined;
	}

	/** Gives the side pane back the width that {@link _narrowSidePaneForSessionsList} took for the Sessions list. */
	protected _widenSidePaneForSessionsList(_width: number): void { }

	getSidePaneWidth(): SidePaneWidth | undefined {
		return undefined;
	}

	setSidePaneWidth(_width: SidePaneWidth): void { }

	canOpenSidePaneAtEitherWidth(): boolean {
		return false;
	}

	/**
	 * Sizes the editor part when it is first revealed from a hidden state, so it
	 * opens as a comfortable split with the sessions part rather than at its
	 * minimum/restored width. The default grid layout splits the main area evenly;
	 * layouts with different sizing (e.g. the desktop side pane) override this.
	 */
	protected _applyEditorSplitSize(mainAreaWidth: number): void {
		const targetEditorWidth = Math.max(EDITOR_PART_MINIMUM_WIDTH, Math.floor(mainAreaWidth / 2));
		const currentEditorSize = this.workbenchGrid.getViewSize(this.editorPartView);
		this.workbenchGrid.resizeView(this.editorPartView, {
			width: targetEditorWidth,
			height: currentEditorSize.height
		});
	}

	private setPanelHidden(hidden: boolean): void {
		const customViewVisible = this.partVisibility.customViewGrid;
		if ((customViewVisible ? this._customViewPanelVisible : this.partVisibility.panel) === !hidden) {
			return;
		}

		// If hiding and the panel is maximized, exit maximized state first
		if (hidden && this.workbenchGrid.hasMaximizedView()) {
			this.workbenchGrid.exitMaximizedView();
		}

		const panelHadFocus = !hidden || this.hasFocus(Parts.PANEL_PART);

		if (customViewVisible) {
			this._customViewPanelVisible = !hidden;
		} else {
			this.partVisibility.panel = !hidden;
		}
		this.mainContainer.classList.toggle(LayoutClasses.PANEL_HIDDEN, !this._effectiveVisible(Parts.PANEL_PART));

		// Propagate to grid
		if (customViewVisible && this._effectiveVisible(Parts.PANEL_PART)) {
			this._placeCenteredPanel(true);
		}
		this.workbenchGrid.setViewVisible(
			this.panelPartView,
			this._effectiveVisible(Parts.PANEL_PART),
		);

		// If panel becomes hidden, also hide the current active pane composite
		if (hidden && this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.Panel)) {
			this.paneCompositeService.hideActivePaneComposite(ViewContainerLocation.Panel);

			// Focus the chat bar when hiding the panel if it had focus
			if (panelHadFocus) {
				this.focusPart(this.partVisibility.customViewGrid ? Parts.CUSTOM_VIEW_GRID_PART : Parts.SESSIONS_PART);
			}
		}

		// If panel becomes visible, show last active panel or default and focus it
		if (!hidden) {
			if (!this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.Panel)) {
				const panelToOpen = this.paneCompositeService.getLastActivePaneCompositeId(ViewContainerLocation.Panel) ??
					this.viewDescriptorService.getDefaultViewContainer(ViewContainerLocation.Panel)?.id;
				if (panelToOpen) {
					this.paneCompositeService.openPaneComposite(panelToOpen, ViewContainerLocation.Panel);
				}
			}

			// A custom view is showing over the panel, so it must not take focus.
			if (this._effectiveVisible(Parts.PANEL_PART)) {
				this.focusPart(Parts.PANEL_PART);
			}
		}

		// The desktop layout governs the panel at the workbench level, so its
		// visibility persists across reloads (like the side pane). The mobile
		// layout remembers it per session and never persists it here.
		if (!customViewVisible && this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop) {
			this._savePartVisibility();
		}
	}

	private setSessionsHidden(hidden: boolean): void {
		if (this.partVisibility.sessions === !hidden) {
			return;
		}

		this.partVisibility.sessions = !hidden;
		this.mainContainer.classList.toggle(LayoutClasses.SESSIONS_HIDDEN, !this._effectiveVisible(Parts.SESSIONS_PART));

		// Propagate to grid
		this.workbenchGrid.setViewVisible(this.sessionsPartView, this._effectiveVisible(Parts.SESSIONS_PART));
	}

	/**
	 * Shows or hides the custom view grid. The custom view grid and the sessions
	 * grid are mutually exclusive and exactly one of them owns the row, so hiding
	 * the custom view always brings the sessions grid back (together with the side
	 * panel and panel state the layout wants for the active session). The parts it
	 * covers keep their desired visibility while it is shown, so the restore
	 * reflects whatever the layout controller last asked for.
	 */
	private _applyCustomViewGridVisibility(descriptor: ICustomViewDescriptor | undefined, isPhoneLayout = this.layoutPolicy.viewportClass.get() === 'phone'): void {
		const visible = !!descriptor;
		const allowsPanel = visible && this.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop && !isPhoneLayout;
		const wasCustomViewVisible = this.partVisibility.customViewGrid;
		const customViewAllowedPanel = this._customViewAllowsPanel;
		const customViewVisibilityChanged = visible !== wasCustomViewVisible;
		const customViewChanged = customViewVisibilityChanged || descriptor?.id !== this._customViewId;
		if (!customViewChanged && this._customViewAllowsPanel === allowsPanel) {
			// Swapping one custom view for another only changes what is rendered.
			this.customViewGridPartService.setView(descriptor);
			if (visible) {
				this.focusPart(Parts.CUSTOM_VIEW_GRID_PART);
			}
			return;
		}

		const wasVisible = Workbench._CUSTOM_VIEW_EXCLUSIVE_PARTS.map(part => this._effectiveVisible(part));

		// A maximized editor owns the row instead of the sessions grid, which would
		// leave the row without an owner once the custom view goes away.
		if (visible && !wasCustomViewVisible && this._editorMaximized) {
			this.setEditorMaximized(false);
		}

		if (visible && !wasCustomViewVisible && this.workbenchGrid) {
			this._customViewCoveredPartWidths = {
				editor: this._editorNodeShouldBeVisible() ? this.workbenchGrid.getViewSize(this.editorPartView).width : undefined,
				auxiliaryBar: this._effectiveVisible(Parts.AUXILIARYBAR_PART) ? this._auxiliaryBarViewSize().width : undefined,
			};
		}

		// Suspend chat content before any custom view transition can trigger layout.
		this.sessionsPartService.setContentVisible(false);
		this.customViewGridPartService.setView(descriptor);
		this.partVisibility.customViewGrid = visible;
		this._customViewAllowsPanel = allowsPanel;
		this._customViewId = descriptor?.id;
		if (customViewChanged) {
			this._customViewPanelVisible = false;
		}
		this._customViewVisibleKey.set(visible);
		this._customViewAllowsPanelKey.set(allowsPanel);

		if (!this.workbenchGrid) {
			this.sessionsPartService.setContentVisible(!visible);
			return; // still starting up; the grid descriptor picks this state up
		}

		this._applyingCustomViewGridVisibility = true;
		try {
			// Suspended so the desktop width sync cannot read the transient node
			// widths as a sash drag and write back the desired visibility.
			this._runWithEditorResizeSyncSuspended(() => {
				// One pass, revealing before hiding so the row never goes empty in between.
				if (visible) {
					this.workbenchGrid.setViewVisible(this.customViewGridPartView, true);
					this._applyExclusivePartVisibility();
				} else {
					this._applyExclusivePartVisibility();
					this._placeCenteredPanel(false);
					this.workbenchGrid.setViewVisible(this.customViewGridPartView, false);
					this._restoreCustomViewCoveredPartWidths();
				}
			});
		} finally {
			this.sessionsPartService.setContentVisible(!visible);
			this._applyingCustomViewGridVisibility = false;
		}

		this._updateExclusiveLayoutClasses();
		this.mainContainer.classList.toggle(LayoutClasses.CUSTOM_VIEW_GRID_HIDDEN, !visible);
		this._updateMobileCustomViewNavigation();

		// Mirror the reveal-before-hide order of the grid updates.
		if (visible) {
			this._fireDidChangePartVisibility(Parts.CUSTOM_VIEW_GRID_PART, true);
		}
		Workbench._CUSTOM_VIEW_EXCLUSIVE_PARTS.forEach((part, index) => {
			const nowVisible = this._effectiveVisible(part);
			if (nowVisible !== wasVisible[index]) {
				this._fireDidChangePartVisibility(part, nowVisible);
			}
		});
		if (!visible) {
			this._fireDidChangePartVisibility(Parts.CUSTOM_VIEW_GRID_PART, false);
		}

		this.layout();

		if (visible && (customViewVisibilityChanged || (customViewAllowedPanel && !allowsPanel && this.hasFocus(Parts.PANEL_PART)))) {
			this.focusPart(Parts.CUSTOM_VIEW_GRID_PART);
		} else if (customViewVisibilityChanged) {
			this.sessionsService.focusActiveSession();
		}
	}

	/**
	 * The centered panel shares a column with the chat, or with the custom view
	 * once it shows there. Moving it lays out the grid again, and most custom view
	 * visits never show the panel, so it only moves when it has to. It only moves
	 * next to a shown view: the grid sizes the new column from the view it splits,
	 * which is empty while that view is hidden.
	 */
	private _placeCenteredPanel(belowCustomView: boolean): void {
		if (this.getPanelAlignment() !== 'center' || this._panelBelowCustomView === belowCustomView) {
			return;
		}

		const previousMaximumEditorDimensionsOverride = this._maximumEditorDimensionsOverride;
		try {
			this._runWithEditorResizeSyncSuspended(() => {
				this._maximumEditorDimensionsOverride ??= this.getMaximumEditorDimensions(this.mainContainer);
				const panelTarget = belowCustomView ? this.customViewGridPartView : this.sessionsPartView;
				this.workbenchGrid.moveView(this.panelPartView, this._viewMoveSizing(this.panelPartView, 'height'), panelTarget, Direction.Down);
				this._panelBelowCustomView = belowCustomView;
			});
		} finally {
			this._maximumEditorDimensionsOverride = previousMaximumEditorDimensionsOverride;
		}
	}

	private _restoreCustomViewCoveredPartWidths(): void {
		const widths = this._customViewCoveredPartWidths;
		this._customViewCoveredPartWidths = undefined;

		if (widths?.auxiliaryBar && this._effectiveVisible(Parts.AUXILIARYBAR_PART)) {
			this._setAuxiliaryBarViewSize({ ...this._auxiliaryBarViewSize(), width: widths.auxiliaryBar });
		}
		if (widths?.editor && this._editorNodeShouldBeVisible()) {
			this.workbenchGrid.resizeView(this.editorPartView, { ...this.workbenchGrid.getViewSize(this.editorPartView), width: widths.editor });
		}
	}

	private _applyExclusivePartVisibility(): void {
		// The centered panel shares a column with the chat. Hiding the chat first
		// would grow the panel over the column, and it would come back that tall.
		const sessionsVisible = this._effectiveVisible(Parts.SESSIONS_PART);
		if (sessionsVisible) {
			this.workbenchGrid.setViewVisible(this.sessionsPartView, true);
		}
		this.workbenchGrid.setViewVisible(this.panelPartView, this._effectiveVisible(Parts.PANEL_PART));
		if (!sessionsVisible) {
			this.workbenchGrid.setViewVisible(this.sessionsPartView, false);
		}
		this._applyEditorAreaVisibility();
	}

	/** Pushes the editor and auxiliary bar node visibility into the grid. */
	protected _applyEditorAreaVisibility(): void {
		this.workbenchGrid.setViewVisible(this.editorPartView, this._editorNodeShouldBeVisible());
		this.workbenchGrid.setViewVisible(this.auxiliaryBarPartView, this._effectiveVisible(Parts.AUXILIARYBAR_PART));
	}

	private _updateExclusiveLayoutClasses(): void {
		this.mainContainer.classList.toggle(LayoutClasses.SESSIONS_HIDDEN, !this._effectiveVisible(Parts.SESSIONS_PART));
		this.mainContainer.classList.toggle(LayoutClasses.MAIN_EDITOR_AREA_HIDDEN, !this._effectiveVisible(Parts.EDITOR_PART));
		this.mainContainer.classList.toggle(LayoutClasses.AUXILIARYBAR_HIDDEN, !this._effectiveVisible(Parts.AUXILIARYBAR_PART));
		this.mainContainer.classList.toggle(LayoutClasses.PANEL_HIDDEN, !this._effectiveVisible(Parts.PANEL_PART));
		this._updateEditorPaneVisibilityClass();
	}

	/** Keeps the Android back button in sync with a shown custom view. */
	private _updateMobileCustomViewNavigation(): void {
		const tracked = this.layoutPolicy.viewportClass.get() === 'phone' && this.partVisibility.customViewGrid;
		if (tracked === this.mobileNavStack.has('customView')) {
			return;
		}

		if (tracked) {
			this.mobileNavStack.push('customView');
		} else {
			this.mobileNavStack.popSilently('customView');
		}
	}

	//#endregion

	//#region Position Methods

	getSideBarPosition(): Position {
		return Position.LEFT; // Always left in this layout
	}

	setChatPartAnchor(): void {
		// This layout has no chat part
	}

	getChatPartPosition(): Position.LEFT {
		return Position.LEFT;
	}

	getDetailsPosition(): DetailsPosition {
		return this._detailsPosition === 'left' || this._detailsPosition === 'top' || this._detailsPosition === 'bottom' ? this._detailsPosition : 'right';
	}

	setDetailsPosition(position: DetailsPosition): void {
		if (this.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop || position === this.getDetailsPosition()) {
			return;
		}
		this._detailsPosition = position;
		if (this.workbenchGrid) {
			this._layoutSidePane();
			this._notifyContainerDidLayout();
		}
	}

	isAuxiliaryBarFloating(): boolean {
		return this._auxiliaryBarFloating === true;
	}

	setAuxiliaryBarFloating(floating: boolean): void {
		if (this.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop || floating === this.isAuxiliaryBarFloating()) {
			return;
		}
		this._auxiliaryBarFloating = floating;
		this._onDidChangeAuxiliaryBarFloating.fire(floating);
		if (this.workbenchGrid) {
			this._layoutSidePane();
			this._notifyContainerDidLayout();
		}
	}

	getPanelPosition(): Position {
		return Position.BOTTOM; // Always bottom in this layout
	}

	setPanelPosition(_position: Position): void {
		// No-op: Panel position is fixed in this layout
	}

	getPanelAlignment(): PanelAlignment {
		return this._panelAlignment;
	}

	setPanelAlignment(alignment: PanelAlignment): void {
		if (
			this.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop
			|| (alignment !== 'center' && alignment !== 'justify')
			|| alignment === this._panelAlignment
		) {
			return;
		}

		const exitMaximizedPanel = alignment === 'justify' && this.isPanelMaximized();
		const activeElement = getActiveElement();
		const focusedGridElement = isHTMLElement(activeElement) && this.workbenchGrid.element?.contains(activeElement) ? activeElement : undefined;
		const focusedPart = [Parts.PANEL_PART, Parts.EDITOR_PART, Parts.AUXILIARYBAR_PART, Parts.SESSIONS_PART].find(part => this.hasFocus(part)) as SINGLE_WINDOW_PARTS | undefined;
		const previousAlignment = this._panelAlignment;
		const previousMaximumEditorDimensionsOverride = this._maximumEditorDimensionsOverride;
		const maximizedEditorWidth = exitMaximizedPanel ? this._panelMaximizedEditorState?.width : undefined;
		try {
			this._runWithEditorResizeSyncSuspended(() => {
				if (exitMaximizedPanel) {
					this.workbenchGrid.exitMaximizedView();
				}
				this._maximumEditorDimensionsOverride ??= this.getMaximumEditorDimensions(this.mainContainer);
				this._editorPaneVisibleWhileGridMoves = this.isEditorPaneVisible();
				if (alignment === 'center') {
					const panelSize = this._viewMoveSizing(this.panelPartView, 'height');
					// A custom view hides the chat, and the panel only moves next to a shown view.
					const belowCustomView = this.partVisibility.customViewGrid;
					this.workbenchGrid.moveView(this.panelPartView, panelSize, belowCustomView ? this.customViewGridPartView : this.sessionsPartView, Direction.Down);
					this._panelBelowCustomView = belowCustomView;
				} else {
					const sessionsWidth = this.workbenchGrid.isViewVisible(this.sessionsPartView)
						? this.workbenchGrid.getViewSize(this.sessionsPartView).width
						: undefined;
					const editorSize = maximizedEditorWidth ?? this._viewMoveSizing(this.editorPartView, 'width');
					const customViewGridSize = this._viewMoveSizing(this.customViewGridPartView, 'width');
					if (this._panelBelowCustomView) {
						this.workbenchGrid.moveView(this.sessionsPartView, this._viewMoveSizing(this.sessionsPartView, 'width'), this.customViewGridPartView, Direction.Left);
						this._panelBelowCustomView = false;
					}
					this.workbenchGrid.moveView(this.editorPartView, editorSize, this.sessionsPartView, Direction.Right);
					this.workbenchGrid.moveView(this.customViewGridPartView, customViewGridSize, this.editorPartView, Direction.Right);
					if (typeof sessionsWidth === 'number') {
						this.workbenchGrid.resizeView(this.sessionsPartView, {
							width: sessionsWidth,
							height: this.workbenchGrid.getViewSize(this.sessionsPartView).height,
						});
					}
					if (typeof editorSize === 'number') {
						this.workbenchGrid.resizeView(this.editorPartView, {
							width: editorSize,
							height: this.workbenchGrid.getViewSize(this.editorPartView).height,
						});
					}
				}
				this.mainContainer.classList.toggle(`panel-alignment-${previousAlignment}`, false);
				this.mainContainer.classList.toggle(`panel-alignment-${alignment}`, true);
				this._layoutGrid();
			});
		} catch (error) {
			this.mainContainer.classList.toggle(`panel-alignment-${alignment}`, false);
			this.mainContainer.classList.toggle(`panel-alignment-${previousAlignment}`, true);
			throw error;
		} finally {
			this._maximumEditorDimensionsOverride = previousMaximumEditorDimensionsOverride;
			this._editorPaneVisibleWhileGridMoves = undefined;
			if (exitMaximizedPanel) {
				this._panelMaximizedEditorState = undefined;
			}
		}

		this._panelAlignment = alignment;
		this.storageService.store(Workbench._PANEL_ALIGNMENT_KEY, alignment, StorageScope.PROFILE, StorageTarget.USER);
		this._onDidChangePanelAlignment.fire(alignment);

		if (focusedGridElement?.isConnected) {
			focusedGridElement.focus();
		} else if (focusedPart) {
			this.focusPart(focusedPart);
		}
	}

	/**
	 * Whether the side pane showed as the panel started to align, while the grid moves its views. The grid lays out its views
	 * between the steps of a move, and they read from it, such as the Sessions Part whether the side pane shows: the grid
	 * cannot answer for a view it has taken out until the move is done, so they read what was before.
	 */
	protected _editorPaneVisibleWhileGridMoves: boolean | undefined;

	private _viewMoveSizing(view: ISerializableView, dimension: 'width' | 'height'): number | Sizing {
		if (this.workbenchGrid.isViewVisible(view)) {
			return this.workbenchGrid.getViewSize(view)[dimension];
		}

		const currentSize = this.workbenchGrid.getViewSize(view)[dimension];
		return Sizing.Invisible(this.workbenchGrid.getViewCachedVisibleSize(view) ?? currentSize);
	}

	//#endregion

	//#region Size Methods

	getSize(part: Parts): IViewSize {
		if (part === Parts.AUXILIARYBAR_PART) {
			return this._auxiliaryBarViewSize();
		}
		const view = this.getPartView(part);
		if (!view) {
			return { width: 0, height: 0 };
		}
		return this.workbenchGrid.getViewSize(view);
	}

	setSize(part: Parts, size: IViewSize): void {
		if (part === Parts.AUXILIARYBAR_PART) {
			this._setAuxiliaryBarViewSize(size);
			return;
		}
		const view = this.getPartView(part);
		if (view) {
			this.workbenchGrid.resizeView(view, size);
		}
	}

	resizePart(part: Parts, sizeChangeWidth: number, sizeChangeHeight: number): void {
		if (part === Parts.AUXILIARYBAR_PART) {
			this._resizeAuxiliaryBarBy(sizeChangeWidth, sizeChangeHeight);
			return;
		}
		const view = this.getPartView(part);
		if (!view) {
			return;
		}

		const currentSize = this.workbenchGrid.getViewSize(view);
		this.workbenchGrid.resizeView(view, {
			width: currentSize.width + sizeChangeWidth,
			height: currentSize.height + sizeChangeHeight
		});
	}

	private getPartView(part: Parts): ISerializableView | undefined {
		switch (part) {
			case Parts.TITLEBAR_PART:
				return this.titleBarPartView;
			case Parts.SIDEBAR_PART:
				return this.sideBarPartView;
			case Parts.AUXILIARYBAR_PART:
				return this.auxiliaryBarPartView;
			case Parts.EDITOR_PART:
				return this.editorPartView;
			case Parts.PANEL_PART:
				return this.panelPartView;
			case Parts.SESSIONS_PART:
				return this.sessionsPartView;
			case Parts.CUSTOM_VIEW_GRID_PART:
				return this.customViewGridPartView;
			default:
				return undefined;
		}
	}

	getMaximumEditorDimensions(_container: HTMLElement): IDimension {
		if (this._maximumEditorDimensionsOverride) {
			return this._maximumEditorDimensionsOverride;
		}

		// Return the available space for editor (excluding other parts)
		const sidebarWidth = this.partVisibility.sidebar ? this.workbenchGrid.getViewSize(this.sideBarPartView).width : 0;
		const auxiliaryBarWidth = this.partVisibility.auxiliaryBar
			? this._auxiliaryBarLayoutWidth()
			: 0;
		const panelHeight = this.partVisibility.panel ? this.workbenchGrid.getViewSize(this.panelPartView).height : 0;
		const titleBarHeight = this.workbenchGrid.getViewSize(this.titleBarPartView).height;

		return new Dimension(
			this._mainContainerDimension.width - sidebarWidth - auxiliaryBarWidth,
			this._mainContainerDimension.height - titleBarHeight - panelHeight
		);
	}

	//#endregion

	//#region Unsupported Features (No-ops)

	toggleMaximizedPanel(): void {
		if (!this.workbenchGrid) {
			return;
		}

		if (this.isPanelMaximized()) {
			const editorWidth = this._panelMaximizedEditorState?.width;
			this._runWithEditorResizeSyncSuspended(() => {
				this.workbenchGrid.exitMaximizedView();
				if (typeof editorWidth === 'number') {
					this.workbenchGrid.resizeView(this.editorPartView, {
						width: editorWidth,
						height: this.workbenchGrid.getViewSize(this.editorPartView).height
					});
				}
			});
			this._panelMaximizedEditorState = undefined;
		} else {
			const editorState = {
				width: this.workbenchGrid.isViewVisible(this.editorPartView)
					? this.workbenchGrid.getViewSize(this.editorPartView).width
					: undefined
			};
			this._runWithEditorResizeSyncSuspended(() => {
				this.workbenchGrid.maximizeView(this.panelPartView, [this.titleBarPartView, this.sideBarPartView]);
			});
			this._panelMaximizedEditorState = editorState;
			moveEditorFocusToPanel(this, this.editorPartView, this.panelPartView);
		}
	}

	isPanelMaximized(): boolean {
		if (!this.workbenchGrid) {
			return false;
		}

		return this.workbenchGrid.isViewMaximized(this.panelPartView);
	}

	readonly onDidChangeChatPartVisibility: Event<boolean> = Event.None;

	hasChatPart(): boolean {
		return false;
	}

	isEditorHiddenByChat(): boolean {
		return false;
	}

	setEditorHiddenByChat(_hidden: boolean): void { }

	toggleMaximizedAuxiliaryBar(): void {
		// No-op: Maximize not supported in this layout
	}

	setAuxiliaryBarMaximized(_maximized: boolean): boolean {
		return false; // Maximize not supported
	}

	isAuxiliaryBarMaximized(): boolean {
		return false; // Maximize not supported
	}

	hideAuxiliaryBarMaximize(): IDisposable {
		return Disposable.None; // Maximize not supported
	}

	isAuxiliaryBarMaximizeHidden(): boolean {
		return false; // Maximize not supported
	}

	getPartsLayoutState(): undefined {
		return undefined; // Applying an arrangement of the parts is not supported in this layout
	}

	applyPartsLayoutState(_state: IPartsLayoutState): void {
		// No-op: Applying an arrangement of the parts is not supported in this layout
	}

	isEditorMaximized(): boolean {
		return this._editorMaximized;
	}

	setEditorMaximized(maximized: boolean): void {
		if (maximized === this._editorMaximized) {
			return;
		}

		if (maximized) {
			// Save current visibility state
			this._editorLastNonMaximizedVisibility = {
				sidebar: this.partVisibility.sidebar,
				auxiliaryBar: this.partVisibility.auxiliaryBar,
				editor: this.partVisibility.editor,
				panel: this.partVisibility.panel,
				sessions: this.partVisibility.sessions,
				customViewGrid: this.partVisibility.customViewGrid,
			};

			// Save the editor part size so it can be restored on un-maximize.
			// While maximized the layout controller forces the auxiliary bar
			// (Changes) visible, which shrinks the editor; without restoring the
			// size the editor would not return to its previous width.
			this._editorLastNonMaximizedSize = this.editorPartView
				? this.workbenchGrid.getViewSize(this.editorPartView)
				: undefined;

			// Ensure editor is visible
			if (!this.partVisibility.editor) {
				this.setEditorHidden(false);
			}

			// Hide all other content parts
			if (this.partVisibility.sidebar) {
				this.setSideBarHidden(true);
			}
			if (this.partVisibility.sessions) {
				this.setSessionsHidden(true);
			}

			this._editorMaximized = true;
		} else {
			const state = this._editorLastNonMaximizedVisibility;
			const size = this._editorLastNonMaximizedSize;
			this._editorLastNonMaximizedSize = undefined;

			// Restore previous visibility state, including the auxiliary bar
			// (which the layout controller forced visible while maximized).
			this.setSideBarHidden(!state?.sidebar);
			this.setSessionsHidden(!state?.sessions);
			this.setAuxiliaryBarHidden(!state?.auxiliaryBar);

			this._editorMaximized = false;

			// Restore the editor part width captured before maximizing.
			if (this.editorPartView && size) {
				this.workbenchGrid.resizeView(this.editorPartView, size);
			}
			this._layoutSidePane();
		}

		this._onDidChangeEditorMaximized.fire();
	}

	toggleZenMode(): void {
		// No-op: Zen mode not supported in this layout
	}

	isZenModeActive(): boolean {
		return false;
	}

	toggleMenuBar(): void {
		// No-op: Menu bar toggle not supported in this layout
	}

	isMainEditorLayoutCentered(): boolean {
		return false; // Centered layout not supported
	}

	centerMainEditorLayout(_active: boolean): void {
		// No-op: Centered layout not supported in this layout
	}

	hasMainWindowBorder(): boolean {
		return false;
	}

	getMainWindowBorderRadius(): string | undefined {
		return undefined;
	}

	//#endregion

	//#region Window Maximized State

	isWindowMaximized(targetWindow: Window): boolean {
		return this.maximized.has(getWindowId(targetWindow));
	}

	updateWindowMaximizedState(targetWindow: Window, maximized: boolean): void {
		const windowId = getWindowId(targetWindow);
		if (maximized) {
			this.maximized.add(windowId);
			if (targetWindow === mainWindow) {
				this.mainContainer.classList.add(LayoutClasses.MAXIMIZED);
			}
		} else {
			this.maximized.delete(windowId);
			if (targetWindow === mainWindow) {
				this.mainContainer.classList.remove(LayoutClasses.MAXIMIZED);
			}
		}

		this._onDidChangeWindowMaximized.fire({ windowId, maximized });
	}

	//#endregion

	//#region Neighbor Parts

	getVisibleNeighborPart(part: Parts, direction: Direction): Parts | undefined {
		if (!this.workbenchGrid) {
			return undefined;
		}

		const view = this.getPartView(part);
		if (!view) {
			return undefined;
		}

		const neighbor = this.workbenchGrid.getNeighborViews(view, direction, false);
		if (neighbor.length === 0) {
			return undefined;
		}

		const neighborView = neighbor[0];

		if (neighborView === this.titleBarPartView) {
			return Parts.TITLEBAR_PART;
		}
		if (neighborView === this.sideBarPartView) {
			return Parts.SIDEBAR_PART;
		}
		if (neighborView === this.auxiliaryBarPartView) {
			return Parts.AUXILIARYBAR_PART;
		}
		if (neighborView === this.editorPartView) {
			return Parts.EDITOR_PART;
		}
		if (neighborView === this.panelPartView) {
			return Parts.PANEL_PART;
		}
		if (neighborView === this.sessionsPartView) {
			return Parts.SESSIONS_PART;
		}

		return undefined;
	}

	//#endregion

	//#region Restore

	isRestored(): boolean {
		return this.restored;
	}

	setRestored(): void {
		this.restored = true;
		this.restoredPromise.complete();
	}

	//#endregion

	//#region Notifications Registration

	registerNotifications(delegate: { onDidChangeNotificationsVisibility: Event<boolean> }): void {
		this._register(delegate.onDidChangeNotificationsVisibility(visible => this._onDidChangeNotificationsVisibility.fire(visible)));
	}

	//#endregion
}
