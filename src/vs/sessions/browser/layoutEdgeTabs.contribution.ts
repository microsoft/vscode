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
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../workbench/contrib/sessions/common/sessionCommands.js';
import { LayoutEdgeTabsPosition, SESSIONS_LAYOUT_EDGE_TABS_POSITION_SETTING, SESSIONS_LAYOUT_EDGE_TABS_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING } from '../../workbench/contrib/sessions/common/sessionConfig.js';
import { Parts } from '../../workbench/services/layout/browser/layoutService.js';
import { AgentWorkbenchLayout } from '../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { CustomViewVisibleContext } from '../common/agentsWindowContextKeys.js';
import { SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID, TOGGLE_SESSIONS_LIST_COMMAND_ID } from './layoutActions.js';
import { sessionsLayoutLinkedIcon } from './sessionsListSidePaneLink.contribution.js';
import { IAgentWorkbenchLayoutService, SidePaneWidth } from './workbench.js';

const edgeTabLeftIcon = registerIcon('sessions-layout-edge-tab-left', Codicon.chevronLeftCompact, localize('layoutEdgeTabLeftIcon', "Icon of the layout tabs of the Agents window that move a boundary of the chat to the left."));
const edgeTabRightIcon = registerIcon('sessions-layout-edge-tab-right', Codicon.chevronRightCompact, localize('layoutEdgeTabRightIcon', "Icon of the layout tabs of the Agents window that move a boundary of the chat to the right."));

/** What a segment of a layout edge tab does. */
export const enum LayoutEdgeTabAction {
	HideSessionsList = 'hideSessionsList',
	ShowSessionsList = 'showSessionsList',
	WidenChat = 'widenChat',
	WidenSidePanel = 'widenSidePanel',
	CloseSidePanel = 'closeSidePanel',
	OpenSidePanel = 'openSidePanel',
	OpenSidePanelWide = 'openSidePanelWide',
}

export interface ILayoutEdgeTabsState {
	readonly sessionsListVisible: boolean;
	readonly sidePaneVisible: boolean;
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
	/** Whether the tab sits at an outer edge of the chat because the part beyond it is hidden, rather than on a boundary with that part. */
	readonly edge: boolean;
	readonly segments: readonly ILayoutEdgeTabSegment[];
}

export interface ILayoutEdgeTabs {
	readonly left: ILayoutEdgeTab;
	readonly right: ILayoutEdgeTab;
}

/**
 * The tabs on the boundaries of the chat. A single chevron moves a boundary to the other width of the side pane, and a
 * double chevron moves it all the way: it closes the side pane, or opens it wide from the edge of the chat.
 */
export function getLayoutEdgeTabs(state: ILayoutEdgeTabsState): ILayoutEdgeTabs {
	const left: ILayoutEdgeTab = state.sessionsListVisible
		? { edge: false, segments: [{ action: LayoutEdgeTabAction.HideSessionsList, linked: false }] }
		: { edge: true, segments: [{ action: LayoutEdgeTabAction.ShowSessionsList, linked: state.linked && state.sidePaneVisible }] };
	const right: ILayoutEdgeTab = state.sidePaneVisible
		? {
			edge: false,
			segments: [
				...(state.sidePaneWidth ? [{ action: state.sidePaneWidth === 'wide' ? LayoutEdgeTabAction.WidenChat : LayoutEdgeTabAction.WidenSidePanel, linked: false }] : []),
				{ action: LayoutEdgeTabAction.CloseSidePanel, linked: state.linked && !state.sessionsListVisible },
			],
		}
		: {
			edge: true,
			segments: [
				{ action: LayoutEdgeTabAction.OpenSidePanel, linked: state.linked && state.sessionsListVisible },
				{ action: LayoutEdgeTabAction.OpenSidePanelWide, linked: state.linked && state.sessionsListVisible },
			],
		};
	return { left, right };
}

interface ILayoutEdgeTabActionPresentation {
	readonly icon: ThemeIcon;
	readonly double: boolean;
	readonly label: string;
	/** The command whose keybinding the tooltip shows. */
	readonly keybindingCommandId?: string;
	readonly linkDescription?: string;
}

function getActionPresentation(action: LayoutEdgeTabAction): ILayoutEdgeTabActionPresentation {
	switch (action) {
		case LayoutEdgeTabAction.HideSessionsList:
			return { icon: edgeTabLeftIcon, double: false, label: localize('layoutEdgeTab.hideSessionsList', "Hide Sessions List"), keybindingCommandId: TOGGLE_SESSIONS_LIST_COMMAND_ID };
		case LayoutEdgeTabAction.ShowSessionsList:
			return { icon: edgeTabRightIcon, double: false, label: localize('layoutEdgeTab.showSessionsList', "Show Sessions List"), keybindingCommandId: TOGGLE_SESSIONS_LIST_COMMAND_ID, linkDescription: localize('layoutEdgeTab.showSessionsListLinked', "Linked to the side panel: showing the Sessions list closes the side panel.") };
		case LayoutEdgeTabAction.WidenChat:
			return { icon: edgeTabRightIcon, double: false, label: localize('layoutEdgeTab.widenChat', "Widen Chat"), keybindingCommandId: SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID };
		case LayoutEdgeTabAction.WidenSidePanel:
			return { icon: edgeTabLeftIcon, double: false, label: localize('layoutEdgeTab.widenSidePanel', "Widen Side Panel"), keybindingCommandId: SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID };
		case LayoutEdgeTabAction.CloseSidePanel:
			return { icon: edgeTabRightIcon, double: true, label: localize('layoutEdgeTab.closeSidePanel', "Close Side Panel"), keybindingCommandId: TOGGLE_SIDE_PANEL_COMMAND_ID, linkDescription: localize('layoutEdgeTab.closeSidePanelLinked', "Linked to the Sessions list: closing the side panel shows the Sessions list that opening it hid.") };
		case LayoutEdgeTabAction.OpenSidePanel:
		case LayoutEdgeTabAction.OpenSidePanelWide: {
			const wide = action === LayoutEdgeTabAction.OpenSidePanelWide;
			return {
				icon: edgeTabLeftIcon,
				double: wide,
				label: wide ? localize('layoutEdgeTab.openSidePanelWide', "Open Side Panel Wide") : localize('layoutEdgeTab.openSidePanel', "Open Side Panel"),
				linkDescription: localize('layoutEdgeTab.openSidePanelLinked', "Linked to the Sessions list: opening the side panel hides the Sessions list."),
			};
		}
	}
}

interface IVerticalExtent {
	readonly top: number;
	readonly bottom: number;
}

/**
 * Tabs on the boundaries of the chat in the desktop Agents window that hide and show the Sessions list and the side
 * pane, and swap the widths of the chat and the side pane. They are pointer shortcuts for commands, so they stay out
 * of the Tab order and keep the focus where it is.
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
		const sessions = tabs && this.getPartRect(Parts.SESSIONS_PART);
		if (!tabs || !sessions) {
			this.element.classList.add('hidden');
			return;
		}
		this.element.classList.remove('hidden');
		this.render(tabs);

		const origin = this.container.getBoundingClientRect();
		const position = this.configurationService.getValue<LayoutEdgeTabsPosition>(SESSIONS_LAYOUT_EDGE_TABS_POSITION_SETTING);
		const sidebar = tabs.left.edge ? undefined : this.getPartRect(Parts.SIDEBAR_PART);
		const editor = tabs.right.edge ? undefined : this.getPartRect(Parts.EDITOR_PART);
		this.place(this.leftTab, sidebar ? (sidebar.right + sessions.left) / 2 : sessions.left, intersect(sessions, sidebar), origin, position);
		this.place(this.rightTab, editor ? (sessions.right + editor.left) / 2 : sessions.right, intersect(sessions, editor), origin, position);
	}

	private scheduleLayout(): void {
		if (!this.scheduledLayout.value) {
			this.scheduledLayout.value = scheduleAtNextAnimationFrame(getWindow(this.container), () => this.layout());
		}
	}

	private getTabs(): ILayoutEdgeTabs | undefined {
		const layoutService = this.layoutService;
		if (layoutService.viewportClass.get() === 'phone'
			|| layoutService.isEditorMaximized()
			|| !layoutService.isVisible(Parts.SESSIONS_PART)
			|| this.contextKeyService.getContextKeyValue<boolean>(CustomViewVisibleContext.key)
			|| this.contextKeyService.getContextKeyValue<boolean>(SessionsWelcomeVisibleContext.key)) {
			return undefined;
		}
		return getLayoutEdgeTabs({
			sessionsListVisible: layoutService.isVisible(Parts.SIDEBAR_PART),
			sidePaneVisible: layoutService.isSidePaneVisible(),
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

	private renderTab(element: HTMLElement, tab: ILayoutEdgeTab): void {
		clearNode(element);
		element.classList.toggle('edge', tab.edge);
		for (const segment of tab.segments) {
			const presentation = getActionPresentation(segment.action);
			const linkDescription = segment.linked ? presentation.linkDescription : undefined;
			const button = append(element, $('button.sessions-layout-edge-tab-segment', {
				type: 'button',
				tabIndex: '-1',
				'aria-label': linkDescription ? localize('layoutEdgeTab.linkedAriaLabel', "{0}. {1}", presentation.label, linkDescription) : presentation.label,
			}));
			button.classList.toggle('double', presentation.double);
			const icon = append(button, $('span.sessions-layout-edge-tab-icon', { 'aria-hidden': 'true' }));
			for (let i = presentation.double ? 2 : 1; i > 0; i--) {
				append(icon, $(ThemeIcon.asCSSSelector(presentation.icon)));
			}
			if (linkDescription) {
				const badge = append(button, $('span.sessions-layout-edge-tab-link', { 'aria-hidden': 'true' }));
				badge.classList.add(...ThemeIcon.asClassNameArray(sessionsLayoutLinkedIcon));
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
			case LayoutEdgeTabAction.WidenChat:
			case LayoutEdgeTabAction.WidenSidePanel:
				await this.commandService.executeCommand(SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID);
				break;
			case LayoutEdgeTabAction.CloseSidePanel:
				await this.commandService.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
				break;
			case LayoutEdgeTabAction.OpenSidePanel:
			case LayoutEdgeTabAction.OpenSidePanelWide:
				if (!this.layoutService.isSidePaneVisible()) {
					await this.commandService.executeCommand(TOGGLE_SIDE_PANEL_COMMAND_ID);
				}
				this.layoutService.setSidePaneWidth(action === LayoutEdgeTabAction.OpenSidePanelWide ? 'wide' : 'narrow');
				break;
		}
	}
}

/** The vertical extent that the chat shares with the part beside it, or the chat's own without one. */
function intersect(sessions: DOMRect, other: DOMRect | undefined): IVerticalExtent | undefined {
	const top = Math.max(sessions.top, other?.top ?? sessions.top);
	const bottom = Math.min(sessions.bottom, other?.bottom ?? sessions.bottom);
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
