/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { alert, status } from '../../base/browser/ui/aria/aria.js';
import { Codicon } from '../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../base/common/keyCodes.js';
import { assertReturnsDefined } from '../../base/common/types.js';
import { localize, localize2 } from '../../nls.js';
import { Categories } from '../../platform/action/common/actionCommonCategories.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../platform/contextkey/common/contextkey.js';
import { Menus, SessionActivityBarGroup } from '../../workbench/contrib/sessions/browser/menus.js';
import { AgentsWindowMenus } from './agentsWindowMenus.js';
import { ServicesAccessor } from '../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../platform/keybinding/common/keybindingsRegistry.js';
import { registerIcon } from '../../platform/theme/common/iconRegistry.js';
import { CONTEXT_ACCESSIBILITY_MODE_ENABLED } from '../../platform/accessibility/common/accessibility.js';
import { TogglePanelAction } from '../../workbench/browser/parts/panel/panelActions.js';
import { LayoutDensityMenu } from '../../workbench/browser/actions/layoutDensityActions.js';
import { AuxiliaryBarVisibleContext, IsAuxiliaryWindowContext, IsWindowAlwaysOnTopContext, LayoutModeContext, MainEditorAreaVisibleContext, PanelVisibleContext, SideBarVisibleContext } from '../../workbench/common/contextkeys.js';
import { IAgentWorkbenchLayoutService } from './workbench.js';
import { SessionsWelcomeVisibleContext, DesktopLayoutContext, IsPhoneLayoutContext, SessionActivityBarSizeContext } from '../../workbench/contrib/sessions/common/contextkeys.js';
import { MenuActivityBarSize } from '../../workbench/browser/parts/activitybar/menuActivityBar.js';
import { setSessionActivityBarSize } from '../../workbench/browser/parts/sessions/sessionActivityBarHost.js';
import { IStorageService } from '../../platform/storage/common/storage.js';
import { CustomViewAllowsPanelContext, CustomViewVisibleContext, SessionActivityBarLayoutActionsContext } from '../common/agentsWindowContextKeys.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING, SESSION_ACTIVITY_BAR_SETTING, SESSIONS_FLOATING_DETAILS_SETTING, SESSIONS_DETAILS_POSITION_SETTING, SESSIONS_LAYOUT_EDGE_TABS_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, SessionsListAutoHide } from '../../workbench/contrib/sessions/common/sessionConfig.js';

MenuRegistry.appendMenuItem(MenuId.MenubarAppearanceMenu, {
	title: localize('detailsPosition', "Details Position"),
	submenu: Menus.DetailsPosition,
	group: '3_workbench_layout_move',
	order: 7,
	when: ContextKeyExpr.and(DesktopLayoutContext, IsPhoneLayoutContext.negate()),
});

for (const [position, title, menuTitle] of [
	['left', localize2('detailsLeft', "Move Details Left"), localize('detailsPositionLeft', "Left")],
	['right', localize2('detailsRight', "Move Details Right"), localize('detailsPositionRight', "Right")],
	['top', localize2('detailsTop', "Move Details Above Editor"), localize('detailsPositionAbove', "Above Editor")],
	['bottom', localize2('detailsBottom', "Move Details Below Editor"), localize('detailsPositionBelow', "Below Editor")],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: `workbench.action.agentSessions.detailsPosition.${position}`,
				title,
				category: Categories.View,
				f1: true,
				precondition: ContextKeyExpr.and(DesktopLayoutContext, IsPhoneLayoutContext.negate()),
				toggled: ContextKeyExpr.and(
					ContextKeyExpr.equals(`config.${SESSIONS_DETAILS_POSITION_SETTING}`, position),
					ContextKeyExpr.notEquals(`config.${SESSIONS_FLOATING_DETAILS_SETTING}`, true),
				),
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const configurationService = accessor.get(IConfigurationService);
			await configurationService.updateValue(SESSIONS_DETAILS_POSITION_SETTING, position);
			await configurationService.updateValue(SESSIONS_FLOATING_DETAILS_SETTING, false);
		}
	});
	const positionCommand = {
		...assertReturnsDefined(MenuRegistry.getCommand(`workbench.action.agentSessions.detailsPosition.${position}`)),
		title: menuTitle,
	};
	const positionOrder = position === 'top' ? 1 : position === 'bottom' ? 2 : position === 'left' ? 3 : 4;
	MenuRegistry.appendMenuItems([
		{ id: Menus.DetailsPosition, item: { command: positionCommand, order: positionOrder } },
		{ id: Menus.DetailsToggle, item: { command: positionCommand, group: '2_organize', order: positionOrder } },
	]);
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.agentSessions.toggleFloatingDetails',
			title: localize2('floatingDetails', "Floating Details Panel"),
			category: Categories.View,
			f1: true,
			precondition: ContextKeyExpr.and(DesktopLayoutContext, IsPhoneLayoutContext.negate()),
			toggled: ContextKeyExpr.equals(`config.${SESSIONS_FLOATING_DETAILS_SETTING}`, true),
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		return configurationService.updateValue(SESSIONS_FLOATING_DETAILS_SETTING, !configurationService.getValue<boolean>(SESSIONS_FLOATING_DETAILS_SETTING));
	}
});

const floatingDetailsCommand = {
	...assertReturnsDefined(MenuRegistry.getCommand('workbench.action.agentSessions.toggleFloatingDetails')),
	title: localize('detailsPositionFloating', "Floating"),
};
MenuRegistry.appendMenuItems([
	{ id: Menus.DetailsPosition, item: { command: floatingDetailsCommand, order: 5 } },
	{ id: Menus.DetailsToggle, item: { command: floatingDetailsCommand, group: '2_organize', order: 5 } },
]);

MenuRegistry.appendMenuItem(AgentsWindowMenus.TitleBarContext, {
	title: localize('layoutDensity', "Layout Density"),
	submenu: LayoutDensityMenu,
	group: '2_configuration',
	order: 8,
	when: IsPhoneLayoutContext.negate(),
});

export const TOGGLE_SESSION_ACTIVITY_BAR_COMMAND_ID = 'workbench.action.agentSessions.toggleSessionActivityBar';

// The Agents window shows the shared View > Appearance menu. Entries that do not
// apply here are hidden with `IsSessionsWindowContext` where they are contributed.
MenuRegistry.appendMenuItem(MenuId.MenubarViewMenu, {
	title: localize({ key: 'miAppearance', comment: ['&& denotes a mnemonic'] }, "&&Appearance"),
	submenu: MenuId.MenubarAppearanceMenu,
	group: '2_appearance',
	order: 1,
	when: DesktopLayoutContext,
});

MenuRegistry.appendMenuItem(MenuId.MenubarAppearanceMenu, {
	title: localize({ key: 'miLayoutDensity', comment: ['&& denotes a mnemonic'] }, "Layout &&Density"),
	submenu: LayoutDensityMenu,
	group: '3_workbench_layout_move',
	order: 6,
});

registerAction2(class ToggleSessionActivityBarAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_SESSION_ACTIVITY_BAR_COMMAND_ID,
			title: {
				...localize2('toggleSessionActivityBar', "Toggle Session Activity Bar"),
				mnemonicTitle: localize({ key: 'miSessionActivityBar', comment: ['&& denotes a mnemonic'] }, "Session &&Activity Bar"),
			},
			category: Categories.View,
			f1: true,
			precondition: DesktopLayoutContext,
			toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_SETTING}`, true),
			menu: {
				id: MenuId.MenubarAppearanceMenu,
				group: '2_workbench_layout',
				order: 4,
				when: DesktopLayoutContext,
			},
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		return configurationService.updateValue(SESSION_ACTIVITY_BAR_SETTING, !configurationService.getValue<boolean>(SESSION_ACTIVITY_BAR_SETTING));
	}
});

// The activity bar is only shown while enabled, so toggling from its own context menu hides it.
MenuRegistry.appendMenuItem(Menus.SessionActivityBarContext, {
	command: {
		id: TOGGLE_SESSION_ACTIVITY_BAR_COMMAND_ID,
		title: localize('hideSessionActivityBarShort', "Hide"),
	},
	group: '3_visibility',
	order: 0,
});

export const TOGGLE_SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_COMMAND_ID = 'workbench.action.agentSessions.toggleSessionActivityBarLayoutActions';

registerAction2(class ToggleSessionActivityBarLayoutActionsAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_COMMAND_ID,
			title: localize2('toggleSessionActivityBarLayoutActions', "Toggle Layout Actions in Session Activity Bar"),
			category: Categories.View,
			f1: true,
			precondition: ContextKeyExpr.and(DesktopLayoutContext, ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_SETTING}`, true)),
			toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`, true),
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		return configurationService.updateValue(SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING, !configurationService.getValue<boolean>(SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING));
	}
});

MenuRegistry.appendMenuItem(Menus.SessionActivityBarContext, {
	command: {
		id: TOGGLE_SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_COMMAND_ID,
		title: localize('showSessionActivityBarLayoutActions', "Show Layout Actions"),
		toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`, true),
	},
	group: '1_layoutActions',
	order: 0,
});

MenuRegistry.appendMenuItem(Menus.SessionActivityBarContext, {
	title: localize('sessionActivityBarSize', "Size"),
	submenu: Menus.SessionActivityBarSize,
	group: '2_configure',
	order: 1,
	// The column of a chat window always shows the bar at the chosen size; the main window's only while docked.
	when: ContextKeyExpr.and(DesktopLayoutContext, ContextKeyExpr.or(LayoutModeContext, ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`, true))),
});

export const TOGGLE_SESSION_ACTIVITY_BAR_FIXED_COLUMN_COMMAND_ID = 'workbench.action.agentSessions.toggleSessionActivityBarFixedColumn';

registerAction2(class ToggleSessionActivityBarFixedColumnAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_SESSION_ACTIVITY_BAR_FIXED_COLUMN_COMMAND_ID,
			title: localize2('toggleSessionActivityBarFixedColumn', "Toggle Session Activity Bar Docked or Floating"),
			category: Categories.View,
			f1: true,
			precondition: ContextKeyExpr.and(DesktopLayoutContext, ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_SETTING}`, true)),
			toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`, true),
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		return configurationService.updateValue(SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, !configurationService.getValue<boolean>(SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING));
	}
});

MenuRegistry.appendMenuItem(Menus.SessionActivityBarContext, {
	title: localize('sessionActivityBarPosition', "Position"),
	submenu: Menus.SessionActivityBarPosition,
	group: '2_configure',
	order: 0,
	// Chat windows always show the bar in a column of their own.
	when: ContextKeyExpr.and(DesktopLayoutContext, LayoutModeContext.toNegated()),
});

for (const [docked, order, title] of [
	[true, 0, localize2('sessionActivityBarPosition.docked', "Docked")],
	[false, 1, localize2('sessionActivityBarPosition.floating', "Floating")],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: `workbench.action.agentSessions.setSessionActivityBarPosition.${docked ? 'docked' : 'floating'}`,
				title,
				precondition: DesktopLayoutContext,
				toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`, docked),
				menu: { id: Menus.SessionActivityBarPosition, order },
			});
		}

		override run(accessor: ServicesAccessor): Promise<void> {
			return accessor.get(IConfigurationService).updateValue(SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, docked);
		}
	});
}

for (const [size, order, title] of [
	[MenuActivityBarSize.Normal, 0, localize2('sessionActivityBarSize.normal', "Normal")],
	[MenuActivityBarSize.Compact, 1, localize2('sessionActivityBarSize.compact', "Compact")],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: `workbench.action.agentSessions.setSessionActivityBarSize.${size}`,
				title,
				precondition: DesktopLayoutContext,
				toggled: SessionActivityBarSizeContext.isEqualTo(size),
				menu: { id: Menus.SessionActivityBarSize, order },
			});
		}

		override run(accessor: ServicesAccessor): void {
			setSessionActivityBarSize(accessor.get(IStorageService), size);
		}
	});
}

// Register Icons
const panelCloseIcon = registerIcon('agent-panel-close', Codicon.close, localize('agentPanelCloseIcon', "Icon to close the panel."));
const sidebarToggleClosedIcon = registerIcon('agent-sidebar-toggle-closed', Codicon.layoutSidebarLeftOff, localize('agentSidebarToggleClosedIcon', "Icon for the sessions sidebar when closed."));
const sidebarToggleOpenIcon = registerIcon('agent-sidebar-toggle-open', Codicon.layoutSidebarLeft, localize('agentSidebarToggleOpenIcon', "Icon for the sessions sidebar when open."));

export const TOGGLE_SESSIONS_LIST_COMMAND_ID = 'workbench.action.agentToggleSidebarVisibility';

class ToggleSidebarVisibilityAction extends Action2 {

	static readonly ID = TOGGLE_SESSIONS_LIST_COMMAND_ID;

	constructor() {
		super({
			id: ToggleSidebarVisibilityAction.ID,
			title: {
				...localize2('toggleSidebar', 'Toggle Side Bar'),
				mnemonicTitle: localize({ key: 'miPrimarySideBar', comment: ['&& denotes a mnemonic'] }, "Primary &&Side Bar"),
			},
			icon: sidebarToggleClosedIcon,
			toggled: {
				condition: SideBarVisibleContext,
				icon: sidebarToggleOpenIcon,
			},
			metadata: {
				description: localize('openAndCloseSidebar', 'Open/Show and Close/Hide Sidebar'),
			},
			category: Categories.View,
			f1: true,
			// Not in a chat window, which has no side bar of its own: neither its key nor the Command Palette toggles the
			// main window's.
			precondition: LayoutModeContext.negate(),
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				primary: KeyMod.CtrlCmd | KeyCode.KeyB,
			},
			menu: [
				{
					id: AgentsWindowMenus.TitleBarLeftLayout,
					group: 'navigation',
					order: 0,
					when: ContextKeyExpr.and(IsAuxiliaryWindowContext.toNegated(), SessionsWelcomeVisibleContext.toNegated())
				},
				{
					id: MenuId.MenubarAppearanceMenu,
					group: '2_workbench_layout',
					order: 1,
				}
			]
		});
	}

	run(accessor: ServicesAccessor): void {
		const layoutService = accessor.get(IAgentWorkbenchLayoutService);
		const isVisible = layoutService.toggleSessionsList();

		// Announce visibility change to screen readers
		const alertMessage = isVisible
			? localize('sidebarVisible', "Primary Side Bar shown")
			: localize('sidebarHidden', "Primary Side Bar hidden");
		alert(alertMessage);
	}
}

registerAction2(ToggleSidebarVisibilityAction);

const autoHideSessionsListTitle = localize('autoHideSessionsList', "Hide Sessions List When Side Panel Opens");

MenuRegistry.appendMenuItems([
	{ id: MenuId.MenubarAppearanceMenu, item: { title: autoHideSessionsListTitle, submenu: Menus.SessionsListAutoHide, group: '2_workbench_layout', order: 2.5, when: DesktopLayoutContext } },
	{
		// The context menu of the title bar, which also holds the Sessions list and side panel toggles.
		id: AgentsWindowMenus.TitleBarContext,
		item: { title: autoHideSessionsListTitle, submenu: Menus.SessionsListAutoHide, group: '2_configuration', order: 7, when: ContextKeyExpr.and(DesktopLayoutContext, IsPhoneLayoutContext.negate(), IsAuxiliaryWindowContext.toNegated()) },
	},
	{
		// While the Session Activity Bar holds the side panel toggle.
		id: Menus.SessionActivityBarContext,
		item: { title: autoHideSessionsListTitle, submenu: Menus.SessionsListAutoHide, group: '1_layoutActions', order: 1, when: ContextKeyExpr.and(SessionActivityBarLayoutActionsContext, IsAuxiliaryWindowContext.toNegated()) },
	},
]);

for (const [mode, title, menuTitle, order] of [
	['never', localize2('autoHideSessionsListNever', "Hide Sessions List When Side Panel Opens: Never"), localize('autoHideSessionsListNeverItem', "Never"), 1],
	['adaptive', localize2('autoHideSessionsListAdaptive', "Hide Sessions List When Side Panel Opens: When Space Is Needed"), localize('autoHideSessionsListAdaptiveItem', "When Space Is Needed"), 2],
	['always', localize2('autoHideSessionsListAlways', "Hide Sessions List When Side Panel Opens: Always"), localize('autoHideSessionsListAlwaysItem', "Always"), 3],
] as const) {
	const id = `workbench.action.agentSessions.autoHideSessionsList.${mode}`;
	const setting = `config.${SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING}`;
	// The setting was a boolean, whose `true` and `false` check `always` and `never`. Context keys compare `true` by truthiness.
	const toggled = mode === 'never' ? ContextKeyExpr.or(ContextKeyExpr.equals(setting, 'never'), ContextKeyExpr.not(setting))
		: mode === 'adaptive' ? ContextKeyExpr.equals(setting, 'adaptive')
			: ContextKeyExpr.and(ContextKeyExpr.has(setting), ContextKeyExpr.notEquals(setting, 'never'), ContextKeyExpr.notEquals(setting, 'adaptive'));
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id,
				title,
				category: Categories.View,
				f1: true,
				precondition: ContextKeyExpr.and(DesktopLayoutContext, IsPhoneLayoutContext.negate()),
				toggled,
			});
		}

		override run(accessor: ServicesAccessor): Promise<void> {
			return accessor.get(IConfigurationService).updateValue(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, mode satisfies SessionsListAutoHide);
		}
	});
	MenuRegistry.appendMenuItem(Menus.SessionsListAutoHide, {
		command: { ...assertReturnsDefined(MenuRegistry.getCommand(id)), title: menuTitle },
		order,
	});
}

export const SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID = 'workbench.action.agentSessions.swapChatAndSidePanelWidths';

registerAction2(class SwapChatAndSidePanelWidthsAction extends Action2 {
	constructor() {
		super({
			id: SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID,
			title: localize2('swapChatAndSidePanelWidths', "Swap Chat and Side Panel Widths"),
			category: Categories.View,
			f1: true,
			// Mirrors `isSidePaneStopSwapEnabled`: with the experimental layout edge tabs, whose swap chevron runs it, or while the
			// Sessions list auto-hides for the side pane. The setting was a boolean, and context keys compare `true` by
			// truthiness. The side pane has its stops also while it shows only Details.
			precondition: ContextKeyExpr.and(
				ContextKeyExpr.or(
					ContextKeyExpr.equals(`config.${SESSIONS_LAYOUT_EDGE_TABS_SETTING}`, true),
					ContextKeyExpr.and(ContextKeyExpr.has(`config.${SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING}`), ContextKeyExpr.notEquals(`config.${SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING}`, 'never')),
				),
				DesktopLayoutContext, IsPhoneLayoutContext.negate(), LayoutModeContext.negate(), ContextKeyExpr.or(MainEditorAreaVisibleContext, AuxiliaryBarVisibleContext), CustomViewVisibleContext.negate()),
		});
	}

	override run(accessor: ServicesAccessor): void {
		const layoutService = accessor.get(IAgentWorkbenchLayoutService);
		const width = layoutService.getSidePaneWidth();
		if (!width) {
			status(localize('chatAndSidePanelWidthsNotSwapped', "The chat and side panel widths cannot be swapped at this size"));
			return;
		}
		const newWidth = width === 'wide' ? 'narrow' : 'wide';
		layoutService.setSidePaneWidth(newWidth);
		status(newWidth === 'wide' ? localize('sidePanelWidened', "Side panel widened") : localize('chatWidened', "Chat widened"));
	}
});

MenuRegistry.appendMenuItem(AgentsWindowMenus.TitleBarAccessibility, {
	command: {
		id: 'editor.action.toggleScreenReaderAccessibilityMode',
		title: localize('screenReaderOptimizedBadge', "Screen Reader Optimized"),
		tooltip: localize('disableScreenReaderOptimizedMode', "Disable Screen Reader Optimized Mode"),
	},
	group: 'navigation',
	order: 0,
	when: ContextKeyExpr.and(CONTEXT_ACCESSIBILITY_MODE_ENABLED, IsPhoneLayoutContext.negate())
});

// The Session Activity Bar hosts these toggles in place of the title bar while it shows its layout actions.
const titleBarPanelWhen = ContextKeyExpr.and(
	IsAuxiliaryWindowContext.toNegated(),
	SessionsWelcomeVisibleContext.toNegated(),
	IsPhoneLayoutContext.negate(),
	CustomViewVisibleContext.negate(),
	SessionActivityBarLayoutActionsContext.negate(),
);
const sessionActivityBarPanelWhen = ContextKeyExpr.and(IsAuxiliaryWindowContext.toNegated(), SessionActivityBarLayoutActionsContext);
const panelAvailable = ContextKeyExpr.or(CustomViewVisibleContext.negate(), CustomViewAllowsPanelContext);

const showPanelCommand = {
	id: TogglePanelAction.ID,
	title: localize('showPanel', "Show Panel"),
	icon: Codicon.layoutPanelOff,
	precondition: panelAvailable
};
const hidePanelCommand = {
	id: TogglePanelAction.ID,
	title: localize('hidePanel', "Hide Panel"),
	icon: Codicon.layoutPanel,
	precondition: panelAvailable
};

MenuRegistry.appendMenuItem(AgentsWindowMenus.TitleBarSessionMenu, {
	command: showPanelCommand,
	group: 'navigation',
	order: 10,
	when: ContextKeyExpr.and(titleBarPanelWhen, PanelVisibleContext.toNegated())
});

MenuRegistry.appendMenuItem(AgentsWindowMenus.TitleBarSessionMenu, {
	command: hidePanelCommand,
	group: 'navigation',
	order: 10,
	when: ContextKeyExpr.and(titleBarPanelWhen, PanelVisibleContext)
});

MenuRegistry.appendMenuItem(Menus.SessionActivityBar, {
	command: showPanelCommand,
	group: SessionActivityBarGroup.Panel,
	order: 1,
	when: ContextKeyExpr.and(sessionActivityBarPanelWhen, PanelVisibleContext.toNegated())
});

MenuRegistry.appendMenuItem(Menus.SessionActivityBar, {
	command: hidePanelCommand,
	group: SessionActivityBarGroup.Panel,
	order: 1,
	when: ContextKeyExpr.and(sessionActivityBarPanelWhen, PanelVisibleContext)
});

MenuRegistry.appendMenuItem(AgentsWindowMenus.PanelTitle, {
	command: {
		id: 'workbench.action.closePanel',
		title: localize('closePanel', "Hide Panel"),
		icon: panelCloseIcon
	},
	group: 'navigation',
	order: 2
});

// Window controls: always-on-top. Floating windows always show the toggle, the main window only while it is on.
MenuRegistry.appendMenuItem(AgentsWindowMenus.TitleBarRightLayout, {
	command: {
		id: 'workbench.action.toggleWindowAlwaysOnTop',
		title: localize('toggleWindowAlwaysOnTop', "Toggle Always on Top"),
		icon: Codicon.pin,
		toggled: {
			condition: IsWindowAlwaysOnTopContext,
			icon: Codicon.pinned,
		},
	},
	// Not in windows with layout modes, such as chat windows, whose title bars show their layout actions there.
	when: ContextKeyExpr.or(
		ContextKeyExpr.and(IsAuxiliaryWindowContext, LayoutModeContext.toNegated()),
		ContextKeyExpr.and(IsAuxiliaryWindowContext.toNegated(), IsWindowAlwaysOnTopContext)
	),
	group: 'navigation',
	order: 0
});
