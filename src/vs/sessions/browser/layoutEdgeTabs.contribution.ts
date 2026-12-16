/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/layoutEdgeTabs.css';
import { $, addDisposableListener, append, clearNode, DisposableResizeObserver, EventType, getWindow, scheduleAtNextAnimationFrame } from '../../base/browser/dom.js';
import { HoverStyle } from '../../base/browser/ui/hover/hover.js';
import { mainWindow } from '../../base/browser/window.js';
import { Codicon } from '../../base/common/codicons.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { clamp } from '../../base/common/numbers.js';
import { autorun } from '../../base/common/observable.js';
import { ThemeIcon } from '../../base/common/themables.js';
import { generateUuid } from '../../base/common/uuid.js';
import { localize } from '../../nls.js';
import { ICommandService } from '../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../platform/keybinding/common/keybinding.js';
import { registerIcon } from '../../platform/theme/common/iconRegistry.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../workbench/common/contributions.js';
import { SessionsWelcomeVisibleContext } from '../../workbench/contrib/sessions/common/contextkeys.js';
import { MAXIMIZE_EDITOR_AREA_COMMAND_ID, RESTORE_EDITOR_AREA_COMMAND_ID, TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../workbench/contrib/sessions/common/sessionCommands.js';
import { LayoutEdgeTabsPosition, SESSIONS_LAYOUT_EDGE_TABS_POSITION_SETTING, SESSIONS_LAYOUT_EDGE_TABS_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING } from '../../workbench/contrib/sessions/common/sessionConfig.js';
import { Parts } from '../../workbench/services/layout/browser/layoutService.js';
import { AgentWorkbenchLayout } from '../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { CustomViewVisibleContext } from '../common/agentsWindowContextKeys.js';
import { SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID, TOGGLE_SESSIONS_LIST_COMMAND_ID } from './layoutActions.js';
import { IAgentWorkbenchLayoutService, ISidePaneToggleOptions, SidePaneWidth } from './workbench.js';

const edgeTabLeftIcon = registerIcon('sessions-layout-edge-tab-left', Codicon.chevronLeftCompact, localize('layoutEdgeTabLeftIcon', "Icon of the layout tabs of the Agents window that move a boundary of the chat one step to the left."));
const edgeTabRightIcon = registerIcon('sessions-layout-edge-tab-right', Codicon.chevronRightCompact, localize('layoutEdgeTabRightIcon', "Icon of the layout tabs of the Agents window that move a boundary of the chat one step to the right."));
const edgeTabToLeftEdgeIcon = registerIcon('sessions-layout-edge-tab-to-left-edge', Codicon.arrowSmallLeft, localize('layoutEdgeTabToLeftEdgeIcon', "Icon of the layout tabs of the Agents window that move the boundary of the side panel to the left edge of the window, maximizing the side panel."));
const edgeTabToRightEdgeIcon = registerIcon('sessions-layout-edge-tab-to-right-edge', Codicon.arrowSmallRight, localize('layoutEdgeTabToRightEdgeIcon', "Icon of the layout tabs of the Agents window that move the boundary of the side panel to the right edge of the window, closing the side panel."));

/** What a segment of a layout edge tab does. */
export const enum LayoutEdgeTabAction {
	HideSessionsList = 'hideSessionsList',
	ShowSessionsList = 'showSessionsList',
	MaximizeSidePanel = 'maximizeSidePanel',
	RestoreSidePanel = 'restoreSidePanel',
	WidenChat = 'widenChat',
	WidenSidePanel = 'widenSidePanel',
	CloseSidePanel = 'closeSidePanel',
	OpenSidePanel = 'openSidePanel',
	OpenSidePanelMaximized = 'openSidePanelMaximized',
}

export interface ILayoutEdgeTabsState {
	readonly sessionsListVisible: boolean;
	readonly sidePaneVisible: boolean;
	/** Whether the side pane shows editor content, which it can maximize. */
	readonly sidePaneShowsEditor: boolean;
	readonly sidePaneMaximized: boolean;
	readonly sidePaneWidth: SidePaneWidth | undefined;
	/** Whether opening the side pane hides the Sessions list, as `sessions.sidePane.autoHideSessionsList` sets. */
	readonly linked: boolean;
}

export interface ILayoutEdgeTabSegment {
	readonly action: LayoutEdgeTabAction;
	/** Whether the action also shows or hides the part beyond the other boundary of the chat. */
	readonly linked: boolean;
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
 * The tabs on the boundaries of the chat, whose segments all move a boundary: a chevron moves it one step in its
 * direction, which hides or shows the Sessions list, swaps the widths of the chat and the side pane, restores a
 * maximized side pane or opens the side pane as it was left. An arrow to a bar moves the side pane's boundary to that
 * edge of the window: the left edge maximizes the side pane, the right edge closes it.
 */
export function getLayoutEdgeTabs(state: ILayoutEdgeTabsState): ILayoutEdgeTabs {
	if (state.sidePaneMaximized) {
		return {
			left: undefined,
			right: {
				edge: true,
				segments: [
					{ action: LayoutEdgeTabAction.RestoreSidePanel, linked: false },
					{ action: LayoutEdgeTabAction.CloseSidePanel, linked: false },
				],
			},
		};
	}
	const left: ILayoutEdgeTab = state.sessionsListVisible
		? { edge: false, segments: [{ action: LayoutEdgeTabAction.HideSessionsList, linked: false }] }
		: { edge: true, segments: [{ action: LayoutEdgeTabAction.ShowSessionsList, linked: state.linked && state.sidePaneVisible }] };
	const right: ILayoutEdgeTab = state.sidePaneVisible
		? {
			edge: false,
			segments: [
				...(state.sidePaneShowsEditor ? [{ action: LayoutEdgeTabAction.MaximizeSidePanel, linked: false }] : []),
				...(state.sidePaneWidth ? [{ action: state.sidePaneWidth === 'wide' ? LayoutEdgeTabAction.WidenChat : LayoutEdgeTabAction.WidenSidePanel, linked: false }] : []),
				{ action: LayoutEdgeTabAction.CloseSidePanel, linked: state.linked && !state.sessionsListVisible },
			],
		}
		: {
			edge: true,
			segments: [
				{ action: LayoutEdgeTabAction.OpenSidePanel, linked: state.linked && state.sessionsListVisible },
				{ action: LayoutEdgeTabAction.OpenSidePanelMaximized, linked: false },
			],
		};
	return { left, right };
}

interface ILayoutEdgeTabActionPresentation {
	readonly icon: ThemeIcon;
	/** The window edge that the icon's arrow points to, drawn as a bar beside it. */
	readonly toEdge?: 'left' | 'right';
	readonly label: string;
	/** The command whose keybinding the tooltip shows. */
	readonly keybindingCommandId?: string;
	readonly linkDescription?: string;
}

function getActionPresentation(action: LayoutEdgeTabAction): ILayoutEdgeTabActionPresentation {
	switch (action) {
		case LayoutEdgeTabAction.HideSessionsList:
			return { icon: edgeTabLeftIcon, label: localize('layoutEdgeTab.hideSessionsList', "Hide Sessions List"), keybindingCommandId: TOGGLE_SESSIONS_LIST_COMMAND_ID };
		case LayoutEdgeTabAction.ShowSessionsList:
			return { icon: edgeTabRightIcon, label: localize('layoutEdgeTab.showSessionsList', "Show Sessions List"), keybindingCommandId: TOGGLE_SESSIONS_LIST_COMMAND_ID, linkDescription: localize('layoutEdgeTab.showSessionsListLinked', "Linked to the side panel: showing the Sessions list closes the side panel.") };
		case LayoutEdgeTabAction.MaximizeSidePanel:
			return { icon: edgeTabToLeftEdgeIcon, toEdge: 'left', label: localize('layoutEdgeTab.maximizeSidePanel', "Maximize Side Panel"), keybindingCommandId: MAXIMIZE_EDITOR_AREA_COMMAND_ID };
		case LayoutEdgeTabAction.RestoreSidePanel:
			return { icon: edgeTabRightIcon, label: localize('layoutEdgeTab.restoreSidePanel', "Restore Side Panel"), keybindingCommandId: RESTORE_EDITOR_AREA_COMMAND_ID };
		case LayoutEdgeTabAction.WidenChat:
			return { icon: edgeTabRightIcon, label: localize('layoutEdgeTab.widenChat', "Widen Chat"), keybindingCommandId: SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID };
		case LayoutEdgeTabAction.WidenSidePanel:
			return { icon: edgeTabLeftIcon, label: localize('layoutEdgeTab.widenSidePanel', "Widen Side Panel"), keybindingCommandId: SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID };
		case LayoutEdgeTabAction.CloseSidePanel:
			return { icon: edgeTabToRightEdgeIcon, toEdge: 'right', label: localize('layoutEdgeTab.closeSidePanel', "Close Side Panel"), keybindingCommandId: TOGGLE_SIDE_PANEL_COMMAND_ID, linkDescription: localize('layoutEdgeTab.closeSidePanelLinked', "Linked to the Sessions list: closing the side panel shows the Sessions list that opening it hid.") };
		case LayoutEdgeTabAction.OpenSidePanel:
			return { icon: edgeTabLeftIcon, label: localize('layoutEdgeTab.openSidePanel', "Open Side Panel"), keybindingCommandId: TOGGLE_SIDE_PANEL_COMMAND_ID, linkDescription: localize('layoutEdgeTab.openSidePanelLinked', "Linked to the Sessions list: opening the side panel hides the Sessions list.") };
		case LayoutEdgeTabAction.OpenSidePanelMaximized:
			return { icon: edgeTabToLeftEdgeIcon, toEdge: 'left', label: localize('layoutEdgeTab.openSidePanelMaximized', "Open Side Panel Maximized") };
	}
}

interface IVerticalExtent {
	readonly top: number;
	readonly bottom: number;
}

/**
 * Tabs on the boundaries of the chat in the desktop Agents window that hide and show the Sessions list and the side
 * pane, swap the widths of the chat and the side pane, and maximize and restore the side pane. They are pointer
 * shortcuts for commands, so they stay out of the Tab order and keep the focus where it is.
 */
export class LayoutEdgeTabs extends Disposable {

	/** Distance of tabs at the top from the top of their boundary, below the headers of the chat and the side pane. */
	static readonly TOP_INSET = 48;
	/** Distance of tabs at the bottom from the bottom of their boundary, beside the chat input. */
	static readonly BOTTOM_INSET = 24;

	private readonly element: HTMLElement;
	private readonly leftTab: HTMLElement;
	private readonly rightTab: HTMLElement;
	private readonly renderedSegments = this._register(new DisposableStore());
	private readonly scheduledLayout = this._register(new MutableDisposable());
	private readonly hoverLifecycleOptions = { groupId: generateUuid() };
	private renderedTabs: string | undefined;

	constructor(
		private readonly container: HTMLElement,
		@IAgentWorkbenchLayoutService private readonly layoutService: IAgentWorkbenchLayoutService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ICommandService private readonly commandService: ICommandService,
		@IHoverService private readonly hoverService: IHoverService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super();

		this.element = append(container, $('.sessions-layout-edge-tabs'));
		this.leftTab = append(this.element, $('.sessions-layout-edge-tab'));
		this.rightTab = append(this.element, $('.sessions-layout-edge-tab'));
		this._register(toDisposable(() => this.element.remove()));

		const scheduleLayout = () => this.scheduleLayout();
		this._register(layoutService.onDidLayoutMainContainer(scheduleLayout));
		this._register(layoutService.onDidChangePartVisibility(scheduleLayout));
		this._register(layoutService.onDidChangeEditorMaximized(scheduleLayout));
		this._register(autorun(reader => {
			layoutService.viewportClass.read(reader);
			scheduleLayout();
		}));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(SESSIONS_LAYOUT_EDGE_TABS_POSITION_SETTING) || e.affectsConfiguration(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING)) {
				scheduleLayout();
			}
		}));
		const contextKeys = new Set([CustomViewVisibleContext.key, SessionsWelcomeVisibleContext.key]);
		this._register(contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(contextKeys)) {
				scheduleLayout();
			}
		}));
		// Dragging a sash resizes the parts beside it without laying out the window.
		const resizeObserver = this._register(new DisposableResizeObserver('LayoutEdgeTabs', scheduleLayout, getWindow(container)));
		for (const part of [Parts.SIDEBAR_PART, Parts.SESSIONS_PART, Parts.EDITOR_PART]) {
			const partContainer = layoutService.getContainer(mainWindow, part);
			if (partContainer) {
				this._register(resizeObserver.observe(partContainer));
			}
		}

		this.layout();
	}

	/** Shows the tabs for the current layout and places them on the boundaries of the chat. */
	layout(): void {
		this.scheduledLayout.clear();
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
		const position = this.configurationService.getValue<LayoutEdgeTabsPosition>(SESSIONS_LAYOUT_EDGE_TABS_POSITION_SETTING);
		if (!tabs.left) {
			this.leftTab.classList.add('hidden');
			this.place(this.rightTab, anchor.left, intersect(anchor, undefined), origin, position);
			return;
		}
		const sidebar = tabs.left.edge ? undefined : this.getPartRect(Parts.SIDEBAR_PART);
		const editor = tabs.right.edge ? undefined : this.getPartRect(Parts.EDITOR_PART);
		this.place(this.leftTab, sidebar ? (sidebar.right + anchor.left) / 2 : anchor.left, intersect(anchor, sidebar), origin, position);
		this.place(this.rightTab, editor ? (anchor.right + editor.left) / 2 : anchor.right, intersect(anchor, editor), origin, position);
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
			|| this.contextKeyService.getContextKeyValue<boolean>(CustomViewVisibleContext.key)
			|| this.contextKeyService.getContextKeyValue<boolean>(SessionsWelcomeVisibleContext.key)) {
			return undefined;
		}
		return getLayoutEdgeTabs({
			sessionsListVisible: layoutService.isVisible(Parts.SIDEBAR_PART),
			sidePaneVisible: layoutService.isSidePaneVisible(),
			sidePaneShowsEditor: layoutService.isVisible(Parts.EDITOR_PART, mainWindow),
			sidePaneMaximized,
			sidePaneWidth: layoutService.getSidePaneWidth(),
			linked: this.configurationService.getValue(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING) === true,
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
		this.renderedSegments.clear();
		this.renderTab(this.leftTab, tabs.left);
		this.renderTab(this.rightTab, tabs.right);
	}

	private renderTab(element: HTMLElement, tab: ILayoutEdgeTab | undefined): void {
		clearNode(element);
		element.classList.toggle('edge', !!tab?.edge);
		for (const segment of tab?.segments ?? []) {
			const presentation = getActionPresentation(segment.action);
			const linkDescription = segment.linked ? presentation.linkDescription : undefined;
			const button = append(element, $('button.sessions-layout-edge-tab-segment', {
				type: 'button',
				tabIndex: '-1',
				'aria-label': linkDescription ? localize('layoutEdgeTab.linkedAriaLabel', "{0}. {1}", presentation.label, linkDescription) : presentation.label,
			}));
			const icon = append(button, $('span.sessions-layout-edge-tab-icon', { 'aria-hidden': 'true' }));
			append(icon, $(ThemeIcon.asCSSSelector(presentation.icon)));
			if (presentation.toEdge) {
				icon.classList.add('to-edge', presentation.toEdge);
			}
			this.renderedSegments.add(this.hoverService.setupDelayedHover(button, () => ({ content: this.getTooltip(presentation, linkDescription), style: HoverStyle.Pointer }), this.hoverLifecycleOptions));
			// Keep the focus where it is, such as in the chat input.
			this.renderedSegments.add(addDisposableListener(button, EventType.MOUSE_DOWN, e => e.preventDefault()));
			this.renderedSegments.add(addDisposableListener(button, EventType.CLICK, () => this.run(segment.action).catch(onUnexpectedError)));
		}
	}

	private getTooltip(presentation: ILayoutEdgeTabActionPresentation, linkDescription: string | undefined): string {
		const keybinding = presentation.keybindingCommandId ? this.keybindingService.lookupKeybinding(presentation.keybindingCommandId)?.getLabel() : undefined;
		const title = keybinding ? localize('layoutEdgeTab.tooltipWithKeybinding', "{0} ({1})", presentation.label, keybinding) : presentation.label;
		return linkDescription ? localize('layoutEdgeTab.linkedTooltip', "{0}\n{1}", title, linkDescription) : title;
	}

	private place(tab: HTMLElement, x: number, extent: IVerticalExtent | undefined, origin: DOMRect, position: LayoutEdgeTabsPosition): void {
		tab.classList.remove('hidden');
		const width = tab.offsetWidth;
		const height = tab.offsetHeight;
		if (!extent || extent.bottom - extent.top < height) {
			tab.classList.add('hidden');
			return;
		}
		let top: number;
		switch (position) {
			case 'top':
				top = extent.top + LayoutEdgeTabs.TOP_INSET;
				break;
			case 'bottom':
				top = extent.bottom - LayoutEdgeTabs.BOTTOM_INSET - height;
				break;
			default:
				top = extent.top + (extent.bottom - extent.top - height) / 2;
		}
		top = clamp(top, extent.top, extent.bottom - height);
		tab.style.left = `${Math.round(clamp(x - width / 2, origin.left, origin.right - width) - origin.left)}px`;
		tab.style.top = `${Math.round(top - origin.top)}px`;
	}

	private async run(action: LayoutEdgeTabAction): Promise<void> {
		switch (action) {
			case LayoutEdgeTabAction.HideSessionsList:
			case LayoutEdgeTabAction.ShowSessionsList:
				await this.commandService.executeCommand(TOGGLE_SESSIONS_LIST_COMMAND_ID);
				break;
			case LayoutEdgeTabAction.MaximizeSidePanel:
				await this.commandService.executeCommand(MAXIMIZE_EDITOR_AREA_COMMAND_ID);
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
				// One step from the edge opens the side pane at its width; the arrow to the edge maximizes it.
				if (!this.layoutService.isSidePaneVisible()) {
					await this.commandService.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID, { restoreMaximized: false } satisfies ISidePaneToggleOptions);
				}
				break;
			case LayoutEdgeTabAction.OpenSidePanelMaximized:
				if (!this.layoutService.isSidePaneVisible()) {
					await this.commandService.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
				}
				// Reopening a side pane that was closed while maximized maximizes it again.
				if (!this.layoutService.isEditorMaximized()) {
					await this.commandService.executeCommand(MAXIMIZE_EDITOR_AREA_COMMAND_ID);
				}
				break;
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
				tabs.value = instantiationService.createInstance(LayoutEdgeTabs, layoutService.mainContainer);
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
