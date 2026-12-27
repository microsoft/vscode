/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, getActiveElement } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { Codicon } from '../../../base/common/codicons.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { hasKey } from '../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { IMenuItem, isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../platform/instantiation/common/instantiation.js';
import { ContextKeyExpr, ContextKeyValue, IContext } from '../../../platform/contextkey/common/contextkey.js';
import { CONTEXT_ACCESSIBILITY_MODE_ENABLED } from '../../../platform/accessibility/common/accessibility.js';
import { ToggleAuxiliaryBarAction } from '../../../workbench/browser/parts/auxiliarybar/auxiliaryBarActions.js';
import { LayoutDensityMenu } from '../../../workbench/browser/actions/layoutDensityActions.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext, IsWindowAlwaysOnTopContext, LayoutModeContext, SecondarySideBarVisibleContext } from '../../../workbench/common/contextkeys.js';
import { KeyCode, KeyMod } from '../../../base/common/keyCodes.js';
import { decodeKeybinding } from '../../../base/common/keybindings.js';
import { OperatingSystem } from '../../../base/common/platform.js';
import { KeybindingsRegistry } from '../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeybindingResolver, ResultKind } from '../../../platform/keybinding/common/keybindingResolver.js';
import { ResolvedKeybindingItem } from '../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { DesktopLayoutContext } from '../../../workbench/contrib/sessions/common/contextkeys.js';
import { TogglePanelAction } from '../../../workbench/browser/parts/panel/panelActions.js';
import { IWorkbenchLayoutService, LayoutSettings, Parts } from '../../../workbench/services/layout/browser/layoutService.js';
import { DesktopWorkbench } from '../../browser/desktopWorkbench.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { AgentsWindowMenus } from '../../browser/agentsWindowMenus.js';
import { TOGGLE_SESSION_ACTIVITY_BAR_COMMAND_ID, TOGGLE_SESSION_ACTIVITY_BAR_FIXED_COLUMN_COMMAND_ID, TOGGLE_SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_COMMAND_ID } from '../../browser/layoutActions.js';
import { SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING, SESSION_ACTIVITY_BAR_SETTING, SESSIONS_FLOATING_DETAILS_SETTING, SESSIONS_DETAILS_POSITION_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING } from '../../../workbench/contrib/sessions/common/sessionConfig.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { upcastPartial } from '../../../base/test/common/mock.js';
import { CustomViewAllowsPanelContext, CustomViewVisibleContext } from '../../common/agentsWindowContextKeys.js';

const TOGGLE_PANEL_ACTION_ID = 'workbench.action.togglePanel';
const LEGACY_TOGGLE_PANEL_ALIGNMENT_ACTION_ID = 'workbench.action.agentSessions.togglePanelAlignment';

// Dynamic imports (layering rules disallow static ones here), awaited while this file loads so that their
// permanent registrations are in place before any suite runs instead of being registered by this suite.
await Promise.all([
	import('../../contrib/editor/browser/editor.contribution.js'),
	import('../../contrib/terminal/browser/sessionsTerminalContribution.js'),
	import('../../contrib/chat/browser/chat.contribution.js'),
	// Every browser contribution to the shared View > Appearance menu, so that an
	// entry that does not apply to the Agents window fails the menu snapshot below.
	import('../../../workbench/browser/actions/layoutActions.js'),
	import('../../../workbench/browser/workbench.zenMode.contribution.js'),
	import('../../../workbench/browser/parts/activitybar/activitybarPart.js'),
	import('../../../editor/contrib/stickyScroll/browser/stickyScrollContribution.js'),
	import('../../../workbench/browser/actions/windowActions.js'),
	import('../../../workbench/browser/parts/titlebar/titlebarActions.js'),
	import('../../../workbench/browser/parts/editor/breadcrumbsControl.js'),
	import('../../../workbench/contrib/codeEditor/browser/toggleMinimap.js'),
	import('../../../workbench/contrib/codeEditor/browser/toggleRenderWhitespace.js'),
	import('../../../workbench/contrib/codeEditor/browser/toggleRenderControlCharacter.js'),
]);

suite('Sessions - Layout Actions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('offers shared layout density commands in the title bar menu and the desktop View > Appearance menu', () => {
		const parents = [AgentsWindowMenus.TitleBarContext, MenuId.MenubarAppearanceMenu, MenuId.MenubarViewMenu].map(menu =>
			MenuRegistry.getMenuItems(menu).filter(isISubmenuItem).find(item => item.submenu === LayoutDensityMenu));
		const options = MenuRegistry.getMenuItems(LayoutDensityMenu).filter(isIMenuItem);

		assert.deepStrictEqual({
			parents: parents.map(item => item && ({ title: item.title, group: item.group, when: item.when?.serialize() })),
			options: options.map(item => ({
				id: item.command.id,
				registered: !!CommandsRegistry.getCommand(item.command.id),
				toggled: item.command.toggled,
			})),
		}, {
			parents: [
				{ title: 'Layout Density', group: '2_configuration', when: '!sessionsIsPhoneLayout' },
				{ title: 'Layout &&Density', group: '3_workbench_layout_move', when: undefined },
				undefined,
			],
			options: ['default', 'compact'].map(density => ({
				id: `workbench.action.setLayoutDensity.${density}`,
				registered: true,
				toggled: ContextKeyExpr.equals(`config.${LayoutSettings.MODERN_UI_DENSITY}`, density),
			})),
		});
	});

	test('offers the modes of hiding the Sessions list when the side panel opens in a submenu, which booleans of the earlier setting check too', () => {
		const parents = [AgentsWindowMenus.TitleBarContext, MenuId.MenubarAppearanceMenu, Menus.SessionActivityBarContext].map(menu =>
			MenuRegistry.getMenuItems(menu).filter(isISubmenuItem).find(item => item.submenu === Menus.SessionsListAutoHide));
		const options = MenuRegistry.getMenuItems(Menus.SessionsListAutoHide).filter(isIMenuItem);
		const checked = (value: ContextKeyValue) => {
			const context: IContext = { getValue: <T extends ContextKeyValue>(key: string) => (key === `config.${SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING}` ? value : undefined) as T | undefined };
			return options.filter(item => {
				const toggled = item.command.toggled;
				return toggled && (hasKey(toggled, { condition: true }) ? toggled.condition : toggled).evaluate(context);
			}).map(item => item.command.title);
		};

		assert.deepStrictEqual({
			parents: parents.map(item => item && item.group),
			options: options.map(item => ({ title: item.command.title, registered: !!CommandsRegistry.getCommand(item.command.id) })),
			checked: ['never', 'adaptive', 'always', false, true].map(checked),
		}, {
			parents: ['2_configuration', '2_workbench_layout', '1_layoutActions'],
			options: [{ title: 'Never', registered: true }, { title: 'When Space Is Needed', registered: true }, { title: 'Always', registered: true }],
			checked: [['Never'], ['When Space Is Needed'], ['Always'], ['Never'], ['Always']],
		});
	});

	test('custom views hide the title-bar panel toggle without disabling its command', () => {
		const panelItems = MenuRegistry.getMenuItems(AgentsWindowMenus.TitleBarSessionMenu)
			.filter(isIMenuItem)
			.filter(item => item.command.id === TOGGLE_PANEL_ACTION_ID);
		const context: IContext = {
			getValue: <T extends ContextKeyValue>(key: string) => ({
				[CustomViewVisibleContext.key]: true,
				[CustomViewAllowsPanelContext.key]: true,
			})[key] as T | undefined,
		};

		assert.deepStrictEqual([false, true].map(visible => {
			const values: Record<string, ContextKeyValue> = {
				[CustomViewVisibleContext.key]: true,
				[CustomViewAllowsPanelContext.key]: true,
				panelVisible: visible,
			};
			const customViewContext: IContext = { getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined };
			return panelItems.map(item => ({
				visible: item.when?.evaluate(customViewContext) !== false,
				enabled: item.command.precondition?.evaluate(context) !== false,
			}));
		}), [
			[{ visible: false, enabled: true }, { visible: false, enabled: true }],
			[{ visible: false, enabled: true }, { visible: false, enabled: true }],
		]);
	});

	// The side panel toggle registers with its layout controller; see baseSessionLayoutController.test.ts.
	test('shared View > Appearance menu shows only the entries that apply to the desktop Agents window', () => {
		const agentsWindow: Record<string, ContextKeyValue> = { isSessionsWindow: true, agentSessionsDesktopLayout: true };
		const context: IContext = { getValue: <T extends ContextKeyValue>(key: string) => agentsWindow[key] as T | undefined };
		const describe = (menu: MenuId) => MenuRegistry.getMenuItems(menu)
			.filter(item => item.when?.evaluate(context) !== false)
			.map(item => isIMenuItem(item)
				? `${item.group}: ${item.command.id}${CommandsRegistry.getCommand(item.command.id) ? '' : ' (unregistered)'}`
				: `${item.group}: submenu ${item.submenu.id}`)
			.sort();

		assert.deepStrictEqual({
			viewMenu: MenuRegistry.getMenuItems(MenuId.MenubarViewMenu).filter(isISubmenuItem).filter(item => item.submenu === MenuId.MenubarAppearanceMenu && item.when?.evaluate(context) !== false).map(item => item.when?.serialize()),
			appearance: describe(MenuId.MenubarAppearanceMenu),
			panelAlignment: describe(MenuId.PanelAlignmentMenu),
		}, {
			viewMenu: ['agentSessionsDesktopLayout'],
			appearance: [
				'1_toggle_view: workbench.action.toggleFullScreen',
				`2_workbench_layout: submenu ${Menus.SessionsListAutoHide.id}`,
				`2_workbench_layout: ${TOGGLE_SESSION_ACTIVITY_BAR_COMMAND_ID}`,
				'2_workbench_layout: workbench.action.agentToggleSidebarVisibility',
				`2_workbench_layout: ${TOGGLE_PANEL_ACTION_ID}`,
				`3_workbench_layout_move: submenu ${LayoutDensityMenu.id}`,
				`3_workbench_layout_move: submenu ${MenuId.PanelAlignmentMenu.id}`,
				`3_workbench_layout_move: submenu ${Menus.DetailsPosition.id}`,
				'4_editor: breadcrumbs.toggle',
				'4_editor: editor.action.toggleMinimap',
				'4_editor: editor.action.toggleRenderControlCharacter',
				'4_editor: editor.action.toggleStickyScroll',
				`4_editor: submenu ${MenuId.EditorRenderWhitespaceSubmenu.id}`,
			],
			panelAlignment: [
				'undefined: workbench.action.alignPanelCenter',
				'undefined: workbench.action.alignPanelJustify',
			],
		});
	});

	test('Cmd/Ctrl+B toggles the Agents window\'s side bar in its main window and nothing in a chat window, which has no side bar of its own, while it still toggles VS Code\'s', () => {
		const keyOn = (os: OperatingSystem) => {
			const rules = KeybindingsRegistry.getDefaultKeybindingsForOS(os);
			const resolver = new KeybindingResolver(rules.flatMap(rule => rule.keybinding && rule.command
				? USLayoutResolvedKeybinding.resolveKeybinding(rule.keybinding, os).map(resolved => new ResolvedKeybindingItem(resolved, rule.command, rule.commandArgs, rule.when ?? undefined, true, null, false))
				: []), [], () => { });
			const [key] = USLayoutResolvedKeybinding.resolveKeybinding(decodeKeybinding(KeyMod.CtrlCmd | KeyCode.KeyB, os)!, os);
			const resolve = (values: Record<string, ContextKeyValue>) => {
				const result = resolver.resolve({ getValue: <T extends ContextKeyValue>(name: string) => values[name] as T | undefined }, [], key.getDispatchChords()[0]!);
				return result.kind === ResultKind.KbFound ? result.commandId : undefined;
			};
			const agentsWindow = { [IsSessionsWindowContext.key]: true, chatIsEnabled: true };
			const vsCodeRule = rules.find(rule => rule.command === 'workbench.action.toggleSidebarVisibility')!;
			return {
				key: key.getUserSettingsLabel(),
				agentsWindow: resolve(agentsWindow),
				chatWindow: resolve({ ...agentsWindow, [IsAuxiliaryWindowContext.key]: true, [LayoutModeContext.key]: 'sideBySide' }),
				// The Agents window's rule is not registered in VS Code, where VS Code's own rule claims the key
				vsCodeWindow: vsCodeRule.when?.evaluate({ getValue: () => undefined }) !== false && vsCodeRule.keybinding?.getHashCode() === decodeKeybinding(KeyMod.CtrlCmd | KeyCode.KeyB, os)!.getHashCode(),
			};
		};
		const expected = (key: string) => ({ key, agentsWindow: 'workbench.action.agentToggleSidebarVisibility', chatWindow: undefined, vsCodeWindow: true });

		assert.deepStrictEqual({
			macOS: keyOn(OperatingSystem.Macintosh),
			linux: keyOn(OperatingSystem.Linux),
			windows: keyOn(OperatingSystem.Windows),
		}, {
			macOS: expected('cmd+b'),
			linux: expected('ctrl+b'),
			windows: expected('ctrl+b'),
		});
	});

	test('Increase Current View Size targets floating tree and header focus rather than the containing editor', () => {
		const root = append(mainWindow.document.body, $('div'));
		store.add(toDisposable(() => root.remove()));
		const editor = append(root, $('div'));
		const details = append(editor, $('div'));
		const tree = append(details, $('button'));
		const header = append(editor, $('button'));
		const text = append(editor, $('button'));
		const host = {
			partVisibility: { editor: true, auxiliaryBar: true },
			isAuxiliaryBarFloating: () => true,
			editorGroupService: { mainPart: { floatingDetails: { hasFocus: () => getActiveElement() === header } } },
			getContainer: (_window: Window, part: Parts) => part === Parts.EDITOR_PART ? editor : part === Parts.AUXILIARYBAR_PART ? details : undefined,
		};
		Object.setPrototypeOf(host, DesktopWorkbench.prototype);
		const hasFocus = Reflect.get(DesktopWorkbench.prototype, 'hasFocus') as (this: typeof host, part: Parts) => boolean;
		const resized: Parts[] = [];
		const layout = upcastPartial<IWorkbenchLayoutService>({
			mainContainer: root, activeContainer: root,
			hasFocus: part => hasFocus.call(host, part),
			resizePart: part => { resized.push(part); },
		});
		const accessor = upcastPartial<ServicesAccessor>({ get: <T>() => layout as T });
		const command = CommandsRegistry.getCommand('workbench.action.increaseViewSize');
		assert.ok(command);
		for (const target of [tree, header, text]) {
			target.focus();
			command.handler(accessor);
		}
		assert.deepStrictEqual(resized, [Parts.AUXILIARYBAR_PART, Parts.AUXILIARYBAR_PART, Parts.EDITOR_PART]);
	});

	test('offers the Details Position submenu in View > Appearance, not in the title bar context menu or the editor More Actions menu', () => {
		const desktop: Record<string, ContextKeyValue> = { agentSessionsDesktopLayout: true };
		const context: IContext = { getValue: <T extends ContextKeyValue>(key: string) => desktop[key] as T | undefined };
		// The editor toolbar offers the positions in the dropdown of Toggle Details instead.
		const menus = [AgentsWindowMenus.TitleBarContext, Menus.SessionsEditorTitle, MenuId.MenubarAppearanceMenu].filter(menu => MenuRegistry.getMenuItems(menu)
			.filter(isISubmenuItem)
			.some(item => item.submenu === Menus.DetailsPosition && item.when?.evaluate(context) !== false));

		assert.deepStrictEqual(menus.map(menu => menu.id), [MenuId.MenubarAppearanceMenu.id]);
	});

	test('offers floating alongside docked detail positions with only the active layout checked', async () => {
		const configuration = new class extends TestConfigurationService {
			override updateValue(key: string, value: unknown): Promise<void> {
				return this.setUserConfiguration(key, value);
			}
		}({ [SESSIONS_DETAILS_POSITION_SETTING]: 'right', [SESSIONS_FLOATING_DETAILS_SETTING]: false });
		const accessor = upcastPartial<ServicesAccessor>({ get: <T>() => configuration as T });
		const options = MenuRegistry.getMenuItems(Menus.DetailsPosition).filter(isIMenuItem).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
		const checked = () => {
			const values: Record<string, ContextKeyValue> = {
				[`config.${SESSIONS_DETAILS_POSITION_SETTING}`]: configuration.getValue(SESSIONS_DETAILS_POSITION_SETTING),
				[`config.${SESSIONS_FLOATING_DETAILS_SETTING}`]: configuration.getValue(SESSIONS_FLOATING_DETAILS_SETTING),
			};
			const context: IContext = { getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined };
			return options.filter(item => {
				const toggled = item.command.toggled;
				return toggled && (hasKey(toggled, { condition: true }) ? toggled.condition : toggled).evaluate(context);
			}).map(item => item.command.id);
		};
		await CommandsRegistry.getCommand('workbench.action.agentSessions.detailsPosition.top')!.handler(accessor);
		const top = checked();
		await CommandsRegistry.getCommand('workbench.action.agentSessions.detailsPosition.bottom')!.handler(accessor);
		const bottom = checked();
		await CommandsRegistry.getCommand('workbench.action.agentSessions.toggleFloatingDetails')!.handler(accessor);
		const enabled = [configuration.getValue(SESSIONS_DETAILS_POSITION_SETTING), configuration.getValue(SESSIONS_FLOATING_DETAILS_SETTING)];
		const floating = checked();
		await CommandsRegistry.getCommand('workbench.action.agentSessions.detailsPosition.left')!.handler(accessor);
		const left = { checked: checked(), floating: configuration.getValue(SESSIONS_FLOATING_DETAILS_SETTING) };
		await CommandsRegistry.getCommand('workbench.action.agentSessions.detailsPosition.right')!.handler(accessor);
		assert.deepStrictEqual({
			enabled,
			top, bottom, floating, left, right: checked(),
			reset: [configuration.getValue(SESSIONS_DETAILS_POSITION_SETTING), configuration.getValue(SESSIONS_FLOATING_DETAILS_SETTING)],
			options: options.map(item => item.command.id),
			menuLabels: options.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value),
			paletteLabels: options.map(item => {
				const title = MenuRegistry.getCommand(item.command.id)!.title;
				return typeof title === 'string' ? title : title.value;
			}),
			separateEntries: [AgentsWindowMenus.TitleBarContext, Menus.SessionsEditorTitle, MenuId.MenubarAppearanceMenu].flatMap(menu =>
				MenuRegistry.getMenuItems(menu).filter(isIMenuItem).filter(item => item.command.id === 'workbench.action.agentSessions.toggleFloatingDetails')),
			// The dropdown of the Toggle Details split button offers the same entries, after the view modes the Changes editor adds.
			toggleDetailsDropdown: MenuRegistry.getMenuItems(Menus.DetailsToggle).filter(isIMenuItem).filter(item => item.group === '2_organize')
				.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(item => ({ group: item.group, command: item.command })),
		}, {
			enabled: ['bottom', true],
			top: ['workbench.action.agentSessions.detailsPosition.top'],
			bottom: ['workbench.action.agentSessions.detailsPosition.bottom'],
			floating: ['workbench.action.agentSessions.toggleFloatingDetails'],
			left: { checked: ['workbench.action.agentSessions.detailsPosition.left'], floating: false },
			right: ['workbench.action.agentSessions.detailsPosition.right'],
			reset: ['right', false],
			options: [
				...['top', 'bottom', 'left', 'right'].map(position => `workbench.action.agentSessions.detailsPosition.${position}`),
				'workbench.action.agentSessions.toggleFloatingDetails',
			],
			menuLabels: ['Above Editor', 'Below Editor', 'Left', 'Right', 'Floating'],
			paletteLabels: ['Move Details Above Editor', 'Move Details Below Editor', 'Move Details Left', 'Move Details Right', 'Floating Details Panel'],
			separateEntries: [],
			toggleDetailsDropdown: options.map(item => ({ group: '2_organize', command: item.command })),
		});
	});

	test('toggles the session activity bar setting from the desktop View > Appearance menu', async () => {
		const item = MenuRegistry.getMenuItems(MenuId.MenubarAppearanceMenu)
			.filter(isIMenuItem)
			.find(item => item.command.id === TOGGLE_SESSION_ACTIVITY_BAR_COMMAND_ID);
		const appearance = MenuRegistry.getMenuItems(MenuId.MenubarViewMenu).filter(isISubmenuItem).find(item => item.submenu === MenuId.MenubarAppearanceMenu);
		const configurationService = new class extends TestConfigurationService {
			override updateValue(key: string, value: unknown): Promise<void> {
				return this.setUserConfiguration(key, value);
			}
		}({ [SESSION_ACTIVITY_BAR_SETTING]: true });
		const accessor = upcastPartial<ServicesAccessor>({ get: <T>() => configurationService as T });
		const run = async () => {
			await CommandsRegistry.getCommand(TOGGLE_SESSION_ACTIVITY_BAR_COMMAND_ID)!.handler(accessor);
			return configurationService.getValue(SESSION_ACTIVITY_BAR_SETTING);
		};

		assert.deepStrictEqual({
			appearance: { title: appearance?.title, group: appearance?.group, when: appearance?.when?.serialize() },
			group: item?.group,
			when: item?.when?.serialize(),
			toggled: item?.command.toggled,
			afterFirstRun: await run(),
			afterSecondRun: await run(),
		}, {
			appearance: { title: '&&Appearance', group: '2_appearance', when: 'agentSessionsDesktopLayout' },
			group: '2_workbench_layout',
			when: 'agentSessionsDesktopLayout',
			toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_SETTING}`, true),
			afterFirstRun: false,
			afterSecondRun: true,
		});
	});

	test('groups the session activity bar context menu into its layout actions, its position and size, and hiding it, and sets its position from a submenu', async () => {
		const items = MenuRegistry.getMenuItems(Menus.SessionActivityBarContext)
			.map(item => ({ group: item.group, order: item.order, title: isIMenuItem(item) ? item.command.title : `${item.title} >` }))
			.sort((first, second) => (first.group ?? '').localeCompare(second.group ?? '') || (first.order ?? 0) - (second.order ?? 0))
			.map(({ group, title }) => `${group}: ${title}`);
		const positions = MenuRegistry.getMenuItems(Menus.SessionActivityBarPosition).filter(isIMenuItem)
			.sort((first, second) => (first.order ?? 0) - (second.order ?? 0))
			.map(item => ({ id: item.command.id, title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value, toggled: item.command.toggled }));
		const configurationService = new class extends TestConfigurationService {
			override updateValue(key: string, value: unknown): Promise<void> {
				return this.setUserConfiguration(key, value);
			}
		}({ [SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING]: true, [SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING]: true });
		const accessor = upcastPartial<ServicesAccessor>({ get: <T>() => configurationService as T });
		const run = async (commandId: string, setting: string) => {
			await CommandsRegistry.getCommand(commandId)!.handler(accessor);
			return configurationService.getValue(setting);
		};

		assert.deepStrictEqual({
			items,
			positions,
			layoutActions: [await run(TOGGLE_SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_COMMAND_ID, SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING), await run(TOGGLE_SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_COMMAND_ID, SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING)],
			position: [await run(positions[1].id, SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING), await run(positions[0].id, SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING)],
			toggledFromCommandPalette: await run(TOGGLE_SESSION_ACTIVITY_BAR_FIXED_COLUMN_COMMAND_ID, SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING),
		}, {
			items: [
				'1_layoutActions: Show Layout Actions',
				'1_layoutActions: Hide Sessions List When Side Panel Opens >',
				'2_configure: Position >',
				'2_configure: Size >',
				'3_visibility: Hide',
			],
			positions: [
				{ id: 'workbench.action.agentSessions.setSessionActivityBarPosition.docked', title: 'Docked', toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`, true) },
				{ id: 'workbench.action.agentSessions.setSessionActivityBarPosition.floating', title: 'Floating', toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`, false) },
			],
			layoutActions: [false, true],
			position: [false, true],
			toggledFromCommandPalette: false,
		});
	});

	test('shows Position in the main window only, and Size in the main window while docked and always in a chat window, whose column always shows the bar', () => {
		const submenus = MenuRegistry.getMenuItems(Menus.SessionActivityBarContext).filter(isISubmenuItem);
		const shown = (values: Record<string, unknown>) => submenus
			.filter(item => item.when?.evaluate({ getValue: <T>(key: string) => values[key] as T }) ?? true)
			.map(item => typeof item.title === 'string' ? item.title : item.title.value)
			.sort();
		const desktop = { [DesktopLayoutContext.key]: true };
		const fixedColumn = `config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`;

		assert.deepStrictEqual({
			mainWindowDocked: shown({ ...desktop, [fixedColumn]: true }),
			mainWindowFloating: shown({ ...desktop, [fixedColumn]: false }),
			chatWindow: shown({ ...desktop, [fixedColumn]: false, [LayoutModeContext.key]: 'sideBySide' }),
		}, {
			mainWindowDocked: ['Position', 'Size'],
			mainWindowFloating: ['Position'],
			chatWindow: ['Size'],
		});
	});

	test('hides the session activity bar from its context menu and toggles it from the chat background menus', () => {
		const find = (menu: MenuId) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(item => item.command.id === TOGGLE_SESSION_ACTIVITY_BAR_COMMAND_ID);
		const describe = (item: ReturnType<typeof find>) => ({ title: item?.command.title, toggled: item?.command.toggled, group: item?.group, when: item?.when?.serialize() });

		assert.deepStrictEqual({
			activityBar: describe(find(Menus.SessionActivityBarContext)),
			chat: describe(find(MenuId.ChatContext)),
			newSession: describe(find(Menus.SessionChatBackgroundContext)),
		}, {
			activityBar: { title: 'Hide', toggled: undefined, group: '3_visibility', when: undefined },
			chat: { title: 'Session Activity Bar', toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_SETTING}`, true), group: 'zz_view', when: 'agentSessionsDesktopLayout && chatContextMenuIsBackground && isSessionsWindow && !sessionsIsPhoneLayout' },
			newSession: { title: 'Session Activity Bar', toggled: ContextKeyExpr.equals(`config.${SESSION_ACTIVITY_BAR_SETTING}`, true), group: 'zz_view', when: 'agentSessionsDesktopLayout && isSessionsWindow && !sessionsIsPhoneLayout' },
		});
	});

	test('shows the panel toggle below the tab entries of the session activity bar only while it can show there', () => {
		const find = (menu: MenuId) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).filter(item => item.command.id === TogglePanelAction.ID);
		const titleBar = find(AgentsWindowMenus.TitleBarSessionMenu).find(item => item.command.title === 'Show Panel');
		const activityBar = find(Menus.SessionActivityBar).find(item => item.command.title === 'Show Panel');
		// Where the toggle shows in each layout, for a hidden panel and a closed welcome view in the main window.
		const base: Record<string, ContextKeyValue> = { agentSessionsDesktopLayout: true, [`config.${SESSION_ACTIVITY_BAR_SETTING}`]: true, [`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`]: true };
		const scenarios: Record<string, Record<string, ContextKeyValue>> = {
			layoutActions: base,
			layoutActionsOff: { ...base, [`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`]: false },
			docked: { ...base, [`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`]: false, [`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`]: true },
			dockedActivityBarOff: { ...base, [`config.${SESSION_ACTIVITY_BAR_SETTING}`]: false, [`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`]: true },
			dockedEditorMaximized: { ...base, editorMaximized: true, [`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`]: true },
			activityBarOff: { ...base, [`config.${SESSION_ACTIVITY_BAR_SETTING}`]: false },
			// The activity bar is hidden with the Sessions part while the editor is maximized, and in the phone layout.
			editorMaximized: { ...base, editorMaximized: true },
			phoneLayout: { ...base, sessionsIsPhoneLayout: true },
		};
		const shows = (item: IMenuItem | undefined, values: Record<string, ContextKeyValue>) => !!item && item.when?.evaluate({ getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined } satisfies IContext) !== false;
		const placement = Object.fromEntries(Object.entries(scenarios).map(([name, values]) => [name, [
			...(shows(titleBar, values) ? ['titleBar'] : []),
			...(shows(activityBar, values) ? ['activityBar'] : []),
		]]));

		assert.deepStrictEqual({ activityBarItems: find(Menus.SessionActivityBar).map(item => ({ title: item.command.title, group: item.group, order: item.order })), placement }, {
			activityBarItems: [{ title: 'Show Panel', group: '2_panel', order: 1 }, { title: 'Hide Panel', group: '2_panel', order: 1 }],
			placement: {
				layoutActions: ['activityBar'],
				layoutActionsOff: ['titleBar'],
				docked: ['titleBar'],
				dockedActivityBarOff: ['titleBar'],
				dockedEditorMaximized: ['titleBar'],
				activityBarOff: ['titleBar'],
				editorMaximized: ['titleBar'],
				// The phone layout has its own panel controls.
				phoneLayout: [],
			},
		});
	});

	test('always-on-top toggle action is contributed to TitleBarRight', () => {
		const items = MenuRegistry.getMenuItems(AgentsWindowMenus.TitleBarRightLayout);
		const menuItems = items.filter(isIMenuItem);

		const toggleAlwaysOnTop = menuItems.find(item => item.command.id === 'workbench.action.toggleWindowAlwaysOnTop');

		assert.ok(toggleAlwaysOnTop, 'toggleWindowAlwaysOnTop should be contributed to TitleBarRight');
		assert.strictEqual(toggleAlwaysOnTop.group, 'navigation');
	});

	test('shows the always-on-top toggle in floating windows, and in the main window only while it is on top', () => {
		const toggleAlwaysOnTop = MenuRegistry.getMenuItems(AgentsWindowMenus.TitleBarRightLayout).filter(isIMenuItem).find(item => item.command.id === 'workbench.action.toggleWindowAlwaysOnTop');
		const shows = (values: Record<string, ContextKeyValue>) => toggleAlwaysOnTop?.when?.evaluate({ getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined } satisfies IContext) !== false;
		const onTop = { [IsWindowAlwaysOnTopContext.key]: true };
		const floating = { [IsAuxiliaryWindowContext.key]: true };
		const chatWindow = { [IsAuxiliaryWindowContext.key]: true, [LayoutModeContext.key]: 'sideBySide' };

		assert.deepStrictEqual({
			mainWindow: shows({}),
			mainWindowOnTop: shows(onTop),
			floatingWindow: shows(floating),
			floatingWindowOnTop: shows({ ...floating, ...onTop }),
			chatWindowOnTop: shows({ ...chatWindow, ...onTop }),
		}, {
			mainWindow: false,
			mainWindowOnTop: true,
			floatingWindow: true,
			floatingWindowOnTop: true,
			chatWindowOnTop: false,
		});
	});

	test('screen reader optimized action uses a title bar toolbar menu', () => {
		const item = MenuRegistry.getMenuItems(AgentsWindowMenus.TitleBarAccessibility)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'editor.action.toggleScreenReaderAccessibilityMode');

		assert.deepStrictEqual({
			title: item?.command.title,
			tooltip: item?.command.tooltip,
			when: item?.when?.serialize(),
		}, {
			title: 'Screen Reader Optimized',
			tooltip: 'Disable Screen Reader Optimized Mode',
			when: `${CONTEXT_ACCESSIBILITY_MODE_ENABLED.key} && !sessionsIsPhoneLayout`,
		});
	});

	test('bottom panel layout action replaces the terminal action in the session title bar', () => {
		const items = MenuRegistry.getMenuItems(AgentsWindowMenus.TitleBarSessionMenu).filter(isIMenuItem);
		const panelActions = items
			.filter(item => item.command.id === TOGGLE_PANEL_ACTION_ID)
			.map(item => ({
				group: item.group,
				order: item.order,
				icon: ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : undefined,
				hasToggledState: Boolean(item.command.toggled),
			}))
			.sort((a, b) => (a.icon ?? '').localeCompare(b.icon ?? ''));

		assert.deepStrictEqual({
			commandRegistered: Boolean(CommandsRegistry.getCommand(TOGGLE_PANEL_ACTION_ID)),
			panelActions,
			terminalActionPresent: items.some(item => item.command.id === 'agentSession.openInTerminal'),
		}, {
			commandRegistered: true,
			panelActions: [
				{
					group: 'navigation',
					order: 10,
					icon: Codicon.layoutPanel.id,
					hasToggledState: false,
				},
				{
					group: 'navigation',
					order: 10,
					icon: Codicon.layoutPanelOff.id,
					hasToggledState: false,
				},
			],
			terminalActionPresent: false,
		});
	});

	test('bottom panel does not expose the legacy alignment toggle in the overflow menu', () => {
		const alignmentItems = MenuRegistry.getMenuItems(MenuId.ViewTitle)
			.filter(isIMenuItem)
			.filter(item => item.command.id === LEGACY_TOGGLE_PANEL_ALIGNMENT_ACTION_ID);
		const panelTitleAlignmentItems = MenuRegistry.getMenuItems(AgentsWindowMenus.PanelTitle)
			.filter(isIMenuItem)
			.filter(item => item.command.id === LEGACY_TOGGLE_PANEL_ALIGNMENT_ACTION_ID);

		assert.deepStrictEqual({
			commandRegistered: Boolean(CommandsRegistry.getCommand(LEGACY_TOGGLE_PANEL_ALIGNMENT_ACTION_ID)),
			viewTitleAlignmentItemCount: alignmentItems.length,
			panelTitleAlignmentItemCount: panelTitleAlignmentItems.length,
		}, {
			commandRegistered: false,
			viewTitleAlignmentItemCount: 0,
			panelTitleAlignmentItemCount: 0,
		});
	});

	test('core auxiliary bar command delegates to the layout service', async () => {
		let calls = 0;
		const command = CommandsRegistry.getCommand(ToggleAuxiliaryBarAction.ID);
		assert.ok(command);
		const layoutService = {
			toggleSecondarySideBar: () => {
				calls++;
			},
		};
		const accessor = {
			get: () => layoutService,
		} as ServicesAccessor;

		await command.handler(accessor);

		assert.strictEqual(calls, 1);
	});

	test('core auxiliary bar command toggled state uses semantic secondary sidebar visibility', () => {
		const action = new ToggleAuxiliaryBarAction();
		const toggled = action.desc.toggled;
		assert.ok(toggled && hasKey(toggled, { condition: true }));

		assert.strictEqual(toggled.condition.serialize(), SecondarySideBarVisibleContext.key);
	});

	test('desktop Hide/Show Editor remain registered but are always hidden', () => {
		const layoutItems = MenuRegistry.getMenuItems(MenuId.EditorTitleLayout)
			.filter(isIMenuItem);
		const actionState = (id: string) => layoutItems
			.filter(item => item.command.id === id)
			.map(item => ({
				group: item.group,
				order: item.order,
				icon: ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : undefined,
				when: item.when?.serialize(),
			}));

		assert.deepStrictEqual({
			hideCommandRegistered: Boolean(CommandsRegistry.getCommand('workbench.action.agentSessions.hideMainEditorPart')),
			showCommandRegistered: Boolean(CommandsRegistry.getCommand('workbench.action.agentSessions.showMainEditorPart')),
			hide: actionState('workbench.action.agentSessions.hideMainEditorPart'),
			show: actionState('workbench.action.agentSessions.showMainEditorPart'),
		}, {
			hideCommandRegistered: true,
			showCommandRegistered: true,
			hide: [{ group: 'navigation', order: 20, icon: Codicon.rightPanelHide.id, when: 'false' }],
			show: [{ group: 'navigation', order: 20, icon: Codicon.rightPanelShow.id, when: 'false' }],
		});

		const headerIds = MenuRegistry.getMenuItems(Menus.SessionsEditorHeaderLayout).filter(isIMenuItem).map(item => item.command.id);
		assert.ok(!headerIds.includes('workbench.action.agentSessions.hideMainEditorPart'));
		assert.ok(!headerIds.includes('workbench.action.agentSessions.showMainEditorPart'));

		// Add File as Context stays an editor action, not a group-header layout action.
		const editorTitleIds = MenuRegistry.getMenuItems(Menus.SessionsEditorTitle).filter(isIMenuItem).map(item => item.command.id);
		assert.ok(editorTitleIds.includes('workbench.action.agentSessions.addFileAsContext'));
		assert.ok(!layoutItems.some(item => item.command.id === 'workbench.action.agentSessions.addFileAsContext'));
	});

	test('Hide Editor unconditionally reveals the auxiliary bar so the pane always lands in Detail only', async () => {
		const command = CommandsRegistry.getCommand('workbench.action.agentSessions.hideMainEditorPart');
		assert.ok(command);

		const calls: Array<{ hidden: boolean; part: Parts }> = [];
		const layoutService = {
			setPartHidden: (hidden: boolean, part: Parts) => calls.push({ hidden, part }),
		};
		const accessor = { get: () => layoutService } as ServicesAccessor;

		await command.handler(accessor);

		// The New/Existing Session strategy's detail-panel mapping, not this action, decides what the panel shows.
		assert.deepStrictEqual(calls, [
			{ hidden: false, part: Parts.AUXILIARYBAR_PART },
			{ hidden: true, part: Parts.EDITOR_PART },
			{ hidden: false, part: Parts.SIDEBAR_PART },
		]);
	});
});
