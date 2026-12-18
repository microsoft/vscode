/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/layoutEdgeTabs.css';
import { getZoomFactor } from '../../base/browser/browser.js';
import { $, addDisposableListener, append, DisposableResizeObserver, EventType, getWindow, isHTMLElement, scheduleAtNextAnimationFrame } from '../../base/browser/dom.js';
import { ActionsOrientation } from '../../base/browser/ui/actionbar/actionbar.js';
import { createInstantHoverDelegate } from '../../base/browser/ui/hover/hoverDelegateFactory.js';
import { mainWindow } from '../../base/browser/window.js';
import { IAction, toAction } from '../../base/common/actions.js';
import { disposableTimeout } from '../../base/common/async.js';
import { Codicon } from '../../base/common/codicons.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { clamp } from '../../base/common/numbers.js';
import { autorun } from '../../base/common/observable.js';
import { ThemeIcon } from '../../base/common/themables.js';
import { localize } from '../../nls.js';
import { WorkbenchToolBar } from '../../platform/actions/browser/toolbar.js';
import { ICommandService } from '../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../platform/keybinding/common/keybinding.js';
import { registerIcon } from '../../platform/theme/common/iconRegistry.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../workbench/common/contributions.js';
import { RESTORE_EDITOR_AREA_COMMAND_ID, TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../workbench/contrib/sessions/common/sessionCommands.js';
import { SESSIONS_LAYOUT_EDGE_TABS_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING } from '../../workbench/contrib/sessions/common/sessionConfig.js';
import { Parts } from '../../workbench/services/layout/browser/layoutService.js';
import { AgentWorkbenchLayout } from '../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID, TOGGLE_SESSIONS_LIST_COMMAND_ID } from './layoutActions.js';
import { ILayoutEdgeTabsService } from './layoutEdgeTabsService.js';
import { IAgentWorkbenchLayoutService, ISidePaneToggleOptions, LinkedLayoutChange, LinkedLayoutEffect, SidePaneWidth } from './workbench.js';

const edgeTabLeftIcon = registerIcon('sessions-layout-edge-tab-left', Codicon.chevronLeftCompact, localize('layoutEdgeTabLeftIcon', "Icon of the layout tabs of the Agents window that move a boundary of the chat to the left. Doubled, it moves the boundary to its last stop."));
const edgeTabRightIcon = registerIcon('sessions-layout-edge-tab-right', Codicon.chevronRightCompact, localize('layoutEdgeTabRightIcon', "Icon of the layout tabs of the Agents window that move a boundary of the chat to the right. Doubled, it moves the boundary to its last stop."));

/** What a segment of a layout edge tab does. */
export const enum LayoutEdgeTabAction {
	HideSessionsList = 'hideSessionsList',
	ShowSessionsList = 'showSessionsList',
	RestoreSidePanel = 'restoreSidePanel',
	WidenChat = 'widenChat',
	WidenSidePanel = 'widenSidePanel',
	CloseSidePanel = 'closeSidePanel',
	OpenSidePanel = 'openSidePanel',
	OpenNarrowSidePanel = 'openNarrowSidePanel',
	OpenWideSidePanel = 'openWideSidePanel',
}

export interface ILayoutEdgeTabsState {
	readonly sessionsListVisible: boolean;
	readonly sidePaneVisible: boolean;
	readonly sidePaneMaximized: boolean;
	readonly sidePaneWidth: SidePaneWidth | undefined;
	/** Whether opening the closed side pane can give it either of the two widths, as it reopens with editor content that fits them. */
	readonly sidePaneOpensAtEitherWidth: boolean;
	/** What each change also does to the other of the Sessions list and the side pane, as `sessions.sidePane.autoHideSessionsList` links them. */
	readonly linkedEffects: { readonly [change in LinkedLayoutChange]?: LinkedLayoutEffect };
}

export interface ILayoutEdgeTabSegment {
	readonly action: LayoutEdgeTabAction;
	/** Whether the segment moves the boundary past the next stop to the last one in its direction, shown as a double chevron. */
	readonly double: boolean;
	/** What the action also does to the part beyond the other boundary of the chat, if anything. */
	readonly linkedEffect?: LinkedLayoutEffect;
}

export interface ILayoutEdgeTab {
	/**
	 * Whether the tab sits at an outer edge of the chat because the part beyond it is hidden, rather than on a boundary
	 * with that part. The tab of a maximized side pane sits at the side pane's left edge.
	 */
	readonly edge: boolean;
	readonly segments: readonly ILayoutEdgeTabSegment[];
}

export interface ILayoutEdgeTabs {
	/** The tab of the Sessions list, which a maximized side pane covers. */
	readonly left: ILayoutEdgeTab | undefined;
	readonly right: ILayoutEdgeTab;
}

/**
 * The tabs on the boundaries of the chat, whose segments move a boundary in the direction of their chevron. The
 * boundary of the Sessions list hides or shows it. The boundary of the side pane has three stops: the editor stop on
 * the left, where the side pane is wide enough for editor content, the panel stop on the right, where it is as narrow
 * as its Details or editor content allow, and the right edge of the window, where it is closed. Its tab offers the two
 * stops that the boundary is not at: a chevron moves it to the next stop and a double chevron to the last one. Only
 * where the window is too narrow for both stops can the boundary just move to the edge, and back from it. The title
 * of the side pane's editor area maximizes it; while it is maximized, a tab at its left edge restores it or closes it.
 */
export function getLayoutEdgeTabs(state: ILayoutEdgeTabsState): ILayoutEdgeTabs {
	const segment = (action: LayoutEdgeTabAction, double = false): ILayoutEdgeTabSegment => {
		const change = linkedLayoutChanges[action];
		const linkedEffect = change && state.linkedEffects[change];
		return linkedEffect ? { action, double, linkedEffect } : { action, double };
	};
	if (state.sidePaneMaximized) {
		return {
			left: undefined,
			right: { edge: true, segments: [segment(LayoutEdgeTabAction.RestoreSidePanel), segment(LayoutEdgeTabAction.CloseSidePanel, true)] },
		};
	}
	const left: ILayoutEdgeTab = state.sessionsListVisible
		? { edge: false, segments: [segment(LayoutEdgeTabAction.HideSessionsList)] }
		: { edge: true, segments: [segment(LayoutEdgeTabAction.ShowSessionsList)] };
	if (!state.sidePaneVisible) {
		return {
			left,
			right: {
				edge: true,
				segments: state.sidePaneOpensAtEitherWidth
					? [segment(LayoutEdgeTabAction.OpenNarrowSidePanel), segment(LayoutEdgeTabAction.OpenWideSidePanel, true)]
					: [segment(LayoutEdgeTabAction.OpenSidePanel)],
			},
		};
	}
	// The segment below the swap closes the side pane at either stop.
	const segments = state.sidePaneWidth === 'wide' ? [segment(LayoutEdgeTabAction.WidenChat), segment(LayoutEdgeTabAction.CloseSidePanel, true)]
		: state.sidePaneWidth === 'narrow' ? [segment(LayoutEdgeTabAction.WidenSidePanel), segment(LayoutEdgeTabAction.CloseSidePanel)]
			: [segment(LayoutEdgeTabAction.CloseSidePanel)];
	return { left, right: { edge: false, segments } };
}

/** The change of the Sessions list or the side pane that each action makes, which the other one can follow. */
const linkedLayoutChanges: { readonly [action in LayoutEdgeTabAction]?: LinkedLayoutChange } = {
	[LayoutEdgeTabAction.HideSessionsList]: 'hideSessionsList',
	[LayoutEdgeTabAction.ShowSessionsList]: 'showSessionsList',
	[LayoutEdgeTabAction.WidenChat]: 'moveSidePaneToPanelStop',
	[LayoutEdgeTabAction.WidenSidePanel]: 'moveSidePaneToEditorStop',
	[LayoutEdgeTabAction.CloseSidePanel]: 'closeSidePane',
	[LayoutEdgeTabAction.OpenSidePanel]: 'openSidePane',
	[LayoutEdgeTabAction.OpenNarrowSidePanel]: 'openSidePaneAtPanelStop',
	[LayoutEdgeTabAction.OpenWideSidePanel]: 'openSidePaneAtEditorStop',
};

/** The second line of a segment's tooltip and accessible name, which says what else its action does. */
function getLinkDescription(effect: LinkedLayoutEffect): string {
	switch (effect) {
		case 'hideSessionsList':
			return localize('layoutEdgeTab.hidesSessionsList', "Linked to the Sessions list: also hides the Sessions list to make room.");
		case 'showSessionsList':
			return localize('layoutEdgeTab.showsSessionsList', "Linked to the Sessions list: also shows the Sessions list that made room for the side panel.");
		case 'narrowSidePane':
			return localize('layoutEdgeTab.narrowsSidePanel', "Linked to the side panel: also narrows the side panel to make room.");
		case 'widenSidePane':
			return localize('layoutEdgeTab.widensSidePanel', "Linked to the side panel: also widens the side panel that made room for the Sessions list.");
		case 'closeSidePane':
			return localize('layoutEdgeTab.closesSidePanel', "Linked to the side panel: also closes the side panel to make room.");
		case 'reopenSidePane':
			return localize('layoutEdgeTab.reopensSidePanel', "Linked to the side panel: also reopens the side panel that made room for the Sessions list.");
	}
}

interface ILayoutEdgeTabActionPresentation {
	/** The direction in which the action moves a boundary, which its chevron points to. */
	readonly direction: 'left' | 'right';
	readonly label: string;
	/** The command that the segment runs, whose keybinding the tooltip shows and the context menu configures. */
	readonly commandId?: string;
}

function getActionPresentation(action: LayoutEdgeTabAction): ILayoutEdgeTabActionPresentation {
	switch (action) {
		case LayoutEdgeTabAction.HideSessionsList:
			return { direction: 'left', label: localize('layoutEdgeTab.hideSessionsList', "Hide Sessions List"), commandId: TOGGLE_SESSIONS_LIST_COMMAND_ID };
		case LayoutEdgeTabAction.ShowSessionsList:
			return { direction: 'right', label: localize('layoutEdgeTab.showSessionsList', "Show Sessions List"), commandId: TOGGLE_SESSIONS_LIST_COMMAND_ID };
		case LayoutEdgeTabAction.RestoreSidePanel:
			return { direction: 'right', label: localize('layoutEdgeTab.restoreSidePanel', "Restore Side Panel"), commandId: RESTORE_EDITOR_AREA_COMMAND_ID };
		case LayoutEdgeTabAction.WidenChat:
			return { direction: 'right', label: localize('layoutEdgeTab.widenChat', "Widen Chat"), commandId: SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID };
		case LayoutEdgeTabAction.WidenSidePanel:
			return { direction: 'left', label: localize('layoutEdgeTab.widenSidePanel', "Widen Side Panel"), commandId: SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID };
		case LayoutEdgeTabAction.CloseSidePanel:
			return { direction: 'right', label: localize('layoutEdgeTab.closeSidePanel', "Close Side Panel"), commandId: TOGGLE_SIDE_PANEL_COMMAND_ID };
		case LayoutEdgeTabAction.OpenSidePanel:
			return { direction: 'left', label: localize('layoutEdgeTab.openSidePanel', "Open Side Panel"), commandId: TOGGLE_SIDE_PANEL_COMMAND_ID };
		case LayoutEdgeTabAction.OpenNarrowSidePanel:
			return { direction: 'left', label: localize('layoutEdgeTab.openNarrowSidePanel', "Open Narrow Side Panel") };
		case LayoutEdgeTabAction.OpenWideSidePanel:
			return { direction: 'left', label: localize('layoutEdgeTab.openWideSidePanel', "Open Wide Side Panel") };
	}
}

interface IVerticalExtent {
	readonly top: number;
	readonly bottom: number;
}

interface IRect extends IVerticalExtent {
	readonly left: number;
	readonly right: number;
}

/** Where the pointer shows a tab and where it keeps showing it, in client coordinates. */
interface IRevealZones {
	/** The sash of the tab's boundary, along its whole length. */
	readonly sash: IRect;
	readonly tab: IRect;
}

function contains(rect: IRect, point: { readonly x: number; readonly y: number }, margin = 0): boolean {
	return point.x >= rect.left - margin && point.x <= rect.right + margin && point.y >= rect.top - margin && point.y <= rect.bottom + margin;
}

/**
 * The size of the sashes, of which the pointer shows a tab within half, plus {@link LayoutEdgeTabs.SASH_HOVER_MARGIN}, on
 * either side of its boundary.
 */
const SASH_SIZE_SETTING = 'workbench.sash.size';
/** The delay of the hover feedback of the sashes, after which a tab shows together with its sash's hover color. */
const SASH_HOVER_DELAY_SETTING = 'workbench.sash.hoverDelay';

/** Space between a tab and a control that it keeps clear of. */
const KEEP_CLEAR_GAP = 8;

/**
 * Moves a tab at `top` along its boundary out of the controls that overlap it: below them, or above them where the
 * boundary leaves no room below.
 */
function keepClear(top: number, height: number, left: number, right: number, extent: IVerticalExtent, controls: readonly DOMRect[]): number {
	const overlapping = controls.filter(control => control.left < right && left < control.right).sort((a, b) => a.top - b.top);
	const overlaps = (tabTop: number, control: DOMRect) => tabTop < control.bottom + KEEP_CLEAR_GAP && control.top - KEEP_CLEAR_GAP < tabTop + height;
	let below = top;
	for (const control of overlapping) {
		if (overlaps(below, control)) {
			below = control.bottom + KEEP_CLEAR_GAP;
		}
	}
	if (below + height <= extent.bottom) {
		return below;
	}
	let above = top;
	for (const control of overlapping.reverse()) {
		if (overlaps(above, control)) {
			above = control.top - KEEP_CLEAR_GAP - height;
		}
	}
	return above >= extent.top ? above : top;
}

/**
 * Tabs on the boundaries of the chat in the desktop Agents window that hide and show the Sessions list and the side
 * pane, move the boundary of the side pane between its stops, and restore a maximized side pane. They are pointer
 * shortcuts for commands, so their toolbars stay out of the Tab order and keep the focus where it is. They keep clear of
 * the controls at the edges of the chat that {@link ILayoutEdgeTabsService} names, such as its turn switcher. A tab shows
 * only while the pointer rests near the sash of its boundary or near the tab, so that it does not cover the content beside
 * the boundary.
 */
export class LayoutEdgeTabs extends Disposable {

	/** Distance of a tab below the middle of its boundary, which clears the grip that a sash draws there. */
	static readonly HANDLE_CLEARANCE = 12;
	/**
	 * How far around a tab the pointer shows it and keeps it showing, so that it is easy to find below the grip of the sash
	 * and to hit, while the rest of the boundary only takes the area around the sash and leaves the content beside it alone.
	 */
	static readonly HOVER_MARGIN = 24;
	/**
	 * How far on either side of the sash of a boundary, anywhere along it, the pointer shows the boundary's tab, so that it
	 * does not take aiming at the sash. The sash itself keeps its size.
	 */
	static readonly SASH_HOVER_MARGIN = 12;
	/** A boundary at most this far from an edge of the window takes in the rest of the way, which the pointer stops at. */
	static readonly WINDOW_EDGE_SNAP = 8;
	/** How long the pointer may be over a frame before it counts as gone, unless the frame reports it, as webviews do. */
	static readonly FRAME_REPORT_GRACE = 150;

	private readonly element: HTMLElement;
	private readonly leftTab: HTMLElement;
	private readonly rightTab: HTMLElement;
	private readonly leftToolBar: WorkbenchToolBar;
	private readonly rightToolBar: WorkbenchToolBar;
	private readonly scheduledLayout = this._register(new MutableDisposable());
	private readonly keptClearObservations = this._register(new DisposableMap<HTMLElement>());
	private readonly revealZones = new Map<HTMLElement, IRevealZones>();
	private readonly scheduledReveal = this._register(new MutableDisposable());
	/** The tab that {@link scheduledReveal} shows. */
	private tabToReveal: HTMLElement | undefined;
	/** The last position of the pointer in the window, in client coordinates, or undefined while it is elsewhere. */
	private pointer: { readonly x: number; readonly y: number } | undefined;
	/** Whether a mouse button is held at {@link pointer}, such as while dragging a sash, which shows no tab until released. */
	private pointerPressed = false;
	/** Whether {@link pointer} comes from content that reports the pointer itself, such as a webview. */
	private pointerFromEmbeddedContent = false;
	/** Treats the pointer as gone after it moved onto a frame that has not reported it since. */
	private readonly pointerOntoFrame = this._register(new MutableDisposable());
	/** The screen position of the window's client origin, as the last pointer event in the window gave it. */
	private screenOrigin: { readonly x: number; readonly y: number } | undefined;
	private renderedTabs: string | undefined;

	constructor(
		private readonly container: HTMLElement,
		/** Replaces the window's `ResizeObserver`, such as in tests. */
		resizeObserverCtor: typeof ResizeObserver | undefined,
		@IAgentWorkbenchLayoutService private readonly layoutService: IAgentWorkbenchLayoutService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@ILayoutEdgeTabsService private readonly layoutEdgeTabsService: ILayoutEdgeTabsService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		this.element = append(container, $('.sessions-layout-edge-tabs'));
		this.leftTab = append(this.element, $('.sessions-layout-edge-tab'));
		this.rightTab = append(this.element, $('.sessions-layout-edge-tab'));
		this._register(toDisposable(() => this.element.remove()));
		const hoverDelegate = this._register(createInstantHoverDelegate());
		const createToolBar = (tab: HTMLElement, ariaLabel: string) => this._register(instantiationService.createInstance(WorkbenchToolBar, tab, {
			orientation: ActionsOrientation.VERTICAL,
			ariaLabel,
			hoverDelegate,
			telemetrySource: 'layoutEdgeTabs',
		}));
		this.leftToolBar = createToolBar(this.leftTab, localize('layoutEdgeTab.sessionsListToolBar', "Sessions List Layout"));
		this.rightToolBar = createToolBar(this.rightTab, localize('layoutEdgeTab.sidePanelToolBar', "Side Panel Layout"));

		const scheduleLayout = () => this.scheduleLayout();
		this._register(layoutService.onDidLayoutMainContainer(scheduleLayout));
		this._register(layoutService.onDidChangePartVisibility(scheduleLayout));
		this._register(layoutService.onDidChangeEditorMaximized(scheduleLayout));
		this._register(autorun(reader => {
			layoutService.viewportClass.read(reader);
			scheduleLayout();
		}));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING) || e.affectsConfiguration(SASH_SIZE_SETTING)) {
				scheduleLayout();
			}
		}));
		// The tooltips name the keybindings.
		this._register(keybindingService.onDidUpdateKeybindings(() => {
			this.renderedTabs = undefined;
			scheduleLayout();
		}));
		// Dragging a sash resizes the parts beside it without laying out the window. Details docked beside the side
		// pane's editor content take a share of its width, which decides whether the widths can swap.
		const resizeObserver = this._register(new DisposableResizeObserver('LayoutEdgeTabs', scheduleLayout, getWindow(container), { resizeObserverCtor }));
		for (const part of [Parts.SIDEBAR_PART, Parts.SESSIONS_PART, Parts.EDITOR_PART, Parts.AUXILIARYBAR_PART]) {
			const partContainer = layoutService.getContainer(mainWindow, part);
			if (partContainer) {
				this._register(resizeObserver.observe(partContainer));
			}
		}
		// The controls that the tabs keep clear of move with the content of the chat without laying out the window,
		// such as a turn switcher that grows with the prompts and stays centered on the transcript as the input grows.
		this._register(autorun(reader => {
			const keptClear = layoutEdgeTabsService.keptClear.read(reader);
			for (const element of [...this.keptClearObservations.keys()]) {
				if (!keptClear.has(element)) {
					this.keptClearObservations.deleteAndDispose(element);
				}
			}
			for (const element of keptClear) {
				if (!this.keptClearObservations.has(element)) {
					const observations = new DisposableStore();
					observations.add(resizeObserver.observe(element));
					if (element.parentElement) {
						observations.add(resizeObserver.observe(element.parentElement));
					}
					this.keptClearObservations.set(element, observations);
				}
			}
			scheduleLayout();
		}));

		// The pointer shows a tab near it, so the window's pointer reaches the tabs before any handler can consume it.
		const targetWindow = getWindow(container);
		const clientPosition = (e: PointerEvent) => {
			const zoom = getZoomFactor(targetWindow);
			this.screenOrigin = { x: e.screenX - e.clientX * zoom, y: e.screenY - e.clientY * zoom };
			return { x: e.clientX, y: e.clientY };
		};
		this._register(addDisposableListener(targetWindow, EventType.POINTER_MOVE, (e: PointerEvent) => this.trackPointer(clientPosition(e), { pressed: e.pointerType === 'mouse' && e.buttons !== 0 }), true));
		// Touch and pens cannot hover, so pressing near a boundary shows its tab right away.
		this._register(addDisposableListener(targetWindow, EventType.POINTER_DOWN, (e: PointerEvent) => this.trackPointer(clientPosition(e), e.pointerType === 'mouse' ? { pressed: true } : { immediately: true }), true));
		this._register(addDisposableListener(targetWindow, EventType.POINTER_UP, (e: PointerEvent) => {
			if (e.pointerType === 'mouse') {
				this.trackPointer(clientPosition(e), { pressed: e.buttons !== 0 });
			}
		}, true));
		// The window gets no pointer moves while the pointer is outside it, over a native view such as the integrated
		// browser, or over a frame such as a webview, so a tab shown before would stay. Webviews report the pointer's
		// screen position instead, so that the area around a tab works over a webview beside it too. A frame gets a moment
		// to report the pointer before it counts as gone, and the window may only tell about a webview once the pointer
		// is over it already.
		this._register(addDisposableListener(targetWindow, 'pointerout', (e: PointerEvent) => {
			// Touch, and pens that cannot hover, also leave this way when their contact ends, which would hide the tab that they
			// showed; the next press elsewhere hides it.
			if (e.pointerType !== 'mouse') {
				return;
			}
			const to = e.relatedTarget;
			if (!to) {
				this.trackPointer(undefined, {});
			} else if (isHTMLElement(to) && (to.tagName === 'IFRAME' || to.tagName === 'WEBVIEW') && !this.pointerFromEmbeddedContent) {
				this.pointerOntoFrame.value = disposableTimeout(() => this.trackPointer(undefined, {}), LayoutEdgeTabs.FRAME_REPORT_GRACE);
				this.updateRevealedTab({});
			}
		}, true));
		this._register(layoutEdgeTabsService.onDidMovePointerOverEmbeddedContent(({ screenX, screenY, pressed }) => {
			if (this.screenOrigin) {
				const zoom = getZoomFactor(targetWindow);
				this.trackPointer({ x: (screenX - this.screenOrigin.x) / zoom, y: (screenY - this.screenOrigin.y) / zoom }, { pressed }, true);
			}
		}));

		this.layout();
	}

	/** Shows the tabs for the current layout and places them on the boundaries of the chat. */
	layout(): void {
		this.scheduledLayout.clear();
		this.revealZones.clear();
		try {
			this.layoutTabs();
		} finally {
			// A tab that moved away from the pointer, such as after one of its segments moved its boundary, hides.
			this.updateRevealedTab({});
		}
	}

	private layoutTabs(): void {
		const tabs = this.getTabs();
		// A maximized side pane covers the chat, so its tab sits at its own left edge.
		const anchor = tabs && this.getPartRect(tabs.left ? Parts.SESSIONS_PART : Parts.EDITOR_PART);
		if (!tabs || !anchor) {
			this.element.classList.add('hidden');
			return;
		}
		this.element.classList.remove('hidden');
		this.render(tabs);

		const origin = this.container.getBoundingClientRect();
		// Chats in auxiliary windows register their controls too, measured in their own window's viewport. A control that
		// `visibility` hides keeps its place, so that a tab does not move as hovering an inactive chat reveals the control.
		const keptClear = [...this.layoutEdgeTabsService.keptClear.get()]
			.filter(element => element.ownerDocument === this.container.ownerDocument)
			.map(element => element.getBoundingClientRect())
			.filter(rect => rect.width > 0 && rect.height > 0);
		if (!tabs.left) {
			this.leftTab.classList.add('hidden');
			this.place(this.rightTab, anchor.left, intersect(anchor, undefined), origin, keptClear);
			return;
		}
		const sidebar = tabs.left.edge ? undefined : this.getPartRect(Parts.SIDEBAR_PART);
		const editor = tabs.right.edge ? undefined : this.getPartRect(Parts.EDITOR_PART);
		this.place(this.leftTab, sidebar ? (sidebar.right + anchor.left) / 2 : anchor.left, intersect(anchor, sidebar), origin, keptClear);
		this.place(this.rightTab, editor ? (anchor.right + editor.left) / 2 : anchor.right, intersect(anchor, editor), origin, keptClear);
	}

	private scheduleLayout(): void {
		if (!this.scheduledLayout.value) {
			this.scheduledLayout.value = scheduleAtNextAnimationFrame(getWindow(this.container), () => this.layout());
		}
	}

	private getTabs(): ILayoutEdgeTabs | undefined {
		const layoutService = this.layoutService;
		const sidePaneMaximized = layoutService.isEditorMaximized();
		if (layoutService.viewportClass.get() === 'phone'
			|| (!sidePaneMaximized && !layoutService.isVisible(Parts.SESSIONS_PART))
			|| layoutService.isVisible(Parts.CUSTOM_VIEW_GRID_PART)) {
			return undefined;
		}
		const linkedEffects: { [change in LinkedLayoutChange]?: LinkedLayoutEffect } = {};
		for (const change of Object.values(linkedLayoutChanges)) {
			const effect = change && layoutService.getLinkedLayoutEffect(change);
			if (change && effect) {
				linkedEffects[change] = effect;
			}
		}
		return getLayoutEdgeTabs({
			sessionsListVisible: layoutService.isVisible(Parts.SIDEBAR_PART),
			sidePaneVisible: layoutService.isSidePaneVisible(),
			sidePaneMaximized,
			sidePaneWidth: layoutService.getSidePaneWidth(),
			sidePaneOpensAtEitherWidth: layoutService.canOpenSidePaneAtEitherWidth(),
			linkedEffects,
		});
	}

	private getPartRect(part: Parts): DOMRect | undefined {
		const rect = this.layoutService.getContainer(mainWindow, part)?.getBoundingClientRect();
		return rect && rect.width > 0 && rect.height > 0 ? rect : undefined;
	}

	private render(tabs: ILayoutEdgeTabs): void {
		const key = JSON.stringify(tabs);
		if (key === this.renderedTabs) {
			return;
		}
		this.renderedTabs = key;
		this.renderTab(this.leftTab, this.leftToolBar, tabs.left);
		this.renderTab(this.rightTab, this.rightToolBar, tabs.right);
	}

	private renderTab(element: HTMLElement, toolBar: WorkbenchToolBar, tab: ILayoutEdgeTab | undefined): void {
		element.classList.toggle('edge', !!tab?.edge);
		const actions: IAction[] = [];
		for (const segment of tab?.segments ?? []) {
			const presentation = getActionPresentation(segment.action);
			const icon = presentation.direction === 'left' ? edgeTabLeftIcon : edgeTabRightIcon;
			actions.push(toAction({
				id: presentation.commandId ?? `sessions.layoutEdgeTab.${segment.action}`,
				label: presentation.label,
				tooltip: this.getTooltip(presentation, segment.linkedEffect && getLinkDescription(segment.linkedEffect)),
				class: segment.double ? `${ThemeIcon.asClassName(icon)} double ${presentation.direction}` : ThemeIcon.asClassName(icon),
				run: () => this.run(segment.action),
			}));
		}
		toolBar.setActions(actions);
		// Commands cover the keyboard, so the tabs stay out of the Tab order like the sashes.
		toolBar.setFocusable(false);
	}

	private getTooltip(presentation: ILayoutEdgeTabActionPresentation, linkDescription: string | undefined): string {
		const keybinding = presentation.commandId ? this.keybindingService.lookupKeybinding(presentation.commandId)?.getLabel() : undefined;
		const title = keybinding ? localize('layoutEdgeTab.tooltipWithKeybinding', "{0} ({1})", presentation.label, keybinding) : presentation.label;
		return linkDescription ? localize('layoutEdgeTab.linkedTooltip', "{0}\n{1}", title, linkDescription) : title;
	}

	private place(tab: HTMLElement, x: number, extent: IVerticalExtent | undefined, origin: DOMRect, keptClear: readonly DOMRect[]): void {
		tab.classList.remove('hidden');
		const width = tab.offsetWidth;
		const height = tab.offsetHeight;
		if (!extent || extent.bottom - extent.top < height) {
			tab.classList.add('hidden');
			return;
		}
		let top = clamp((extent.top + extent.bottom) / 2 + LayoutEdgeTabs.HANDLE_CLEARANCE, extent.top, extent.bottom - height);
		const left = clamp(x - width / 2, origin.left, origin.right - width);
		top = keepClear(top, height, left, left + width, extent, keptClear);
		tab.style.left = `${Math.round(left - origin.left)}px`;
		tab.style.top = `${Math.round(top - origin.top)}px`;

		// The sash is centered on the boundary; the area around it reaches over the chat's scrollbar and into the side pane.
		const sashSize = clamp(this.configurationService.getValue<number>(SASH_SIZE_SETTING) ?? 4, 4, 20);
		const reach = sashSize / 2 + LayoutEdgeTabs.SASH_HOVER_MARGIN;
		// The pointer stops at the edges of a maximized window.
		const sashLeft = x - reach - origin.left <= LayoutEdgeTabs.WINDOW_EDGE_SNAP ? origin.left : x - reach;
		const sashRight = origin.right - (x + reach) <= LayoutEdgeTabs.WINDOW_EDGE_SNAP ? origin.right : x + reach;
		this.revealZones.set(tab, {
			sash: { left: sashLeft, right: sashRight, top: extent.top, bottom: extent.bottom },
			tab: { left, right: left + width, top, bottom: top + height },
		});
	}

	private trackPointer(pointer: { readonly x: number; readonly y: number } | undefined, { pressed = false, immediately = false }: { readonly pressed?: boolean; readonly immediately?: boolean }, fromEmbeddedContent = false): void {
		this.pointerOntoFrame.clear();
		this.pointerFromEmbeddedContent = fromEmbeddedContent;
		this.pointer = pointer;
		this.pointerPressed = pressed;
		this.updateRevealedTab({ immediately });
	}

	/**
	 * Hides a shown tab once the pointer is no longer on the sash of its boundary or near the tab, and shows the tab whose
	 * sash the pointer is on or that it is near, after the delay of the sashes' hover feedback unless `immediately`. A
	 * pressed mouse button, such as for dragging a scrollbar or selecting text, does not show a tab, nor does the pointer
	 * that moved onto a frame which has not reported it yet.
	 */
	private updateRevealedTab({ immediately = false }: { readonly immediately?: boolean }): void {
		const pointer = this.pointer;
		const onSashOrNearTab = (zones: IRevealZones | undefined) => !!pointer && !!zones && (contains(zones.sash, pointer) || contains(zones.tab, pointer, LayoutEdgeTabs.HOVER_MARGIN));
		for (const tab of [this.leftTab, this.rightTab]) {
			if (tab.classList.contains('revealed') && !onSashOrNearTab(this.revealZones.get(tab))) {
				tab.classList.remove('revealed');
			}
		}
		let toReveal = [this.leftTab, this.rightTab].find(tab => onSashOrNearTab(this.revealZones.get(tab)));
		if (toReveal?.classList.contains('revealed') || (this.pointerPressed && !immediately) || this.pointerOntoFrame.value) {
			toReveal = undefined;
		}
		if (toReveal === this.tabToReveal && !immediately) {
			return;
		}
		this.scheduledReveal.clear();
		this.tabToReveal = undefined;
		if (!toReveal) {
			return;
		}
		const tab = toReveal;
		const delay = immediately ? 0 : this.configurationService.getValue<number>(SASH_HOVER_DELAY_SETTING) ?? 0;
		if (delay > 0) {
			this.tabToReveal = tab;
			this.scheduledReveal.value = disposableTimeout(() => {
				this.tabToReveal = undefined;
				tab.classList.add('revealed');
			}, delay);
		} else {
			tab.classList.add('revealed');
		}
	}

	private async run(action: LayoutEdgeTabAction): Promise<void> {
		switch (action) {
			case LayoutEdgeTabAction.HideSessionsList:
			case LayoutEdgeTabAction.ShowSessionsList:
				await this.commandService.executeCommand(TOGGLE_SESSIONS_LIST_COMMAND_ID);
				break;
			case LayoutEdgeTabAction.RestoreSidePanel:
				await this.commandService.executeCommand(RESTORE_EDITOR_AREA_COMMAND_ID);
				break;
			case LayoutEdgeTabAction.WidenChat:
			case LayoutEdgeTabAction.WidenSidePanel:
				await this.commandService.executeCommand(SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID);
				break;
			case LayoutEdgeTabAction.CloseSidePanel:
				if (this.layoutService.isSidePaneVisible()) {
					await this.commandService.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
				}
				break;
			case LayoutEdgeTabAction.OpenSidePanel:
				if (!this.layoutService.isSidePaneVisible()) {
					await this.commandService.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID, { restoreMaximized: false } satisfies ISidePaneToggleOptions);
				}
				break;
			case LayoutEdgeTabAction.OpenNarrowSidePanel:
			case LayoutEdgeTabAction.OpenWideSidePanel: {
				// The stop that the boundary moves to decides the width, even for a side pane that closed while maximized, and
				// what the Sessions list makes room for.
				const stop = action === LayoutEdgeTabAction.OpenWideSidePanel ? 'wide' : 'narrow';
				if (!this.layoutService.isSidePaneVisible()) {
					await this.commandService.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID, { restoreMaximized: false, stop } satisfies ISidePaneToggleOptions);
				} else {
					this.layoutService.setSidePaneWidth(stop);
				}
				break;
			}
		}
	}
}

/** The vertical extent that a part shares with the part beside it, or its own without one. */
function intersect(part: DOMRect, other: DOMRect | undefined): IVerticalExtent | undefined {
	const top = Math.max(part.top, other?.top ?? part.top);
	const bottom = Math.min(part.bottom, other?.bottom ?? part.bottom);
	return bottom > top ? { top, bottom } : undefined;
}

class LayoutEdgeTabsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.layoutEdgeTabs';

	constructor(
		@IAgentWorkbenchLayoutService layoutService: IAgentWorkbenchLayoutService,
		@IConfigurationService configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		if (layoutService.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop) {
			return;
		}

		const tabs = this._register(new MutableDisposable<LayoutEdgeTabs>());
		const update = () => {
			if (configurationService.getValue(SESSIONS_LAYOUT_EDGE_TABS_SETTING) !== true) {
				tabs.clear();
			} else if (!tabs.value) {
				tabs.value = instantiationService.createInstance(LayoutEdgeTabs, layoutService.mainContainer, undefined);
			}
		};
		update();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(SESSIONS_LAYOUT_EDGE_TABS_SETTING)) {
				update();
			}
		}));
	}
}

registerWorkbenchContribution2(LayoutEdgeTabsContribution.ID, LayoutEdgeTabsContribution, WorkbenchPhase.AfterRestored);
