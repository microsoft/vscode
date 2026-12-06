/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Menu, unthemedMenuStyles } from '../../../../../base/browser/ui/menu/menu.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter } from '../../../../../base/common/event.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestCommandService } from '../../../../../editor/test/browser/editorTestServices.js';
import { MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IsAuxiliaryWindowContext, PanelVisibleContext, SecondarySideBarVisibleContext, SideBarVisibleContext } from '../../../../common/contextkeys.js';
import { LayoutSettings } from '../../../../services/layout/browser/layoutService.js';
import { DEFAULT_NAMED_LAYOUT_ID, INamedLayout, INamedLayoutsService } from '../../browser/namedLayouts.js';
import { NamedLayoutsContribution, NamedLayoutsMenu, validateLayoutName } from '../../browser/namedLayouts.contribution.js';

suite('NamedLayoutsContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const defaultLayout: INamedLayout = { id: DEFAULT_NAMED_LAYOUT_ID, name: 'Default' };
	const debugLayout: INamedLayout = { id: 'debug', name: 'Debug' };

	/**
	 * A window with the given settings, whose named layouts service lists the default layout and Debug, which is active,
	 * and whose primary side bar is the only visible part. The contribution starts as the window restored.
	 */
	function createWindow(configuration: Record<string, unknown> = {}, auxiliaryWindow = false) {
		const configurationService = new TestConfigurationService({ [LayoutSettings.NAMED_LAYOUTS]: true, 'workbench.layoutControl.type': 'both', 'workbench.sideBar.location': 'left', ...configuration });
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		IsAuxiliaryWindowContext.bindTo(contextKeyService).set(auxiliaryWindow);
		SideBarVisibleContext.bindTo(contextKeyService).set(true);
		SecondarySideBarVisibleContext.bindTo(contextKeyService).set(false);
		PanelVisibleContext.bindTo(contextKeyService).set(false);

		const onDidChangeLayouts = store.add(new Emitter<void>());
		const onDidChangeActiveLayout = store.add(new Emitter<INamedLayout>());
		const state = { layouts: [defaultLayout, debugLayout], activeLayout: debugLayout };
		const namedLayoutsService = upcastPartial<INamedLayoutsService>({
			get layouts() { return state.layouts; },
			get activeLayout() { return state.activeLayout; },
			onDidChangeLayouts: onDidChangeLayouts.event,
			onDidChangeActiveLayout: onDidChangeActiveLayout.event,
			switchLayout: async (layout: INamedLayout) => {
				state.activeLayout = layout;
				onDidChangeActiveLayout.fire(layout);
				return true;
			}
		});
		/** Changes the layouts as another window does, keeping the active layout unless it is gone. */
		const changeLayouts = (layouts: INamedLayout[]) => {
			state.layouts = layouts;
			state.activeLayout = layouts.find(layout => layout.id === state.activeLayout.id) ?? defaultLayout;
			onDidChangeLayouts.fire();
		};

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(INamedLayoutsService, namedLayoutsService);
		const commandService = new TestCommandService(instantiationService);
		instantiationService.stub(ICommandService, commandService);
		const menuService = store.add(new MenuService(commandService, new MockKeybindingService(), store.add(new InMemoryStorageService())));

		const getActions = (id: MenuId) => {
			const instance = menuService.createMenu(id, contextKeyService);
			const groups = instance.getActions();
			instance.dispose();
			return groups.map(([, actions]) => actions);
		};
		/** The visible entries of a menu by group, as labels that mark checked entries and submenus. */
		const menu = (id: MenuId) => getActions(id).map(actions => actions.map(toLabel));
		const findAction = (id: MenuId, label: string) => getActions(id).flat().find(action => toLabel(action) === label) ?? assert.fail(`The menu has no entry ${label}.`);
		const findCommand = (id: MenuId, commandId: string) => getActions(id).flat().find(action => action.id === commandId) ?? assert.fail(`The menu has no entry for ${commandId}.`);
		const restore = () => store.add(instantiationService.createInstance(NamedLayoutsContribution));

		return { menu, findAction, findCommand, restore, changeLayouts };
	}

	/** The label that a custom context menu shows for an entry. */
	function customMenuLabel(action: MenuItemAction): string {
		const host = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		const menu = new Menu(host, [action], {}, unthemedMenuStyles);
		const label = host.querySelector('.action-label')?.textContent ?? '';
		menu.dispose();
		host.remove();
		return label;
	}

	function toLabel(action: MenuItemAction | SubmenuItemAction): string {
		return action instanceof SubmenuItemAction ? `${action.label} >` : `${action.label}${action.checked ? ' (checked)' : ''}`;
	}

	test('while named layouts are enabled, the layout control of the main window is a single button, in place of what workbench.layoutControl.type configures, which names the active layout once the window restored', () => {
		// The menu registry is global, so each window removes its button before the next window starts, as only one window runs per renderer
		const layoutControl = (configuration: Record<string, unknown>, auxiliaryWindow = false) => {
			const window = createWindow(configuration, auxiliaryWindow);
			const beforeRestored = window.menu(MenuId.LayoutControlMenu);
			const contribution = window.restore();
			const restored = window.menu(MenuId.LayoutControlMenu);
			window.changeLayouts([defaultLayout, { ...debugLayout, name: 'Review' }]);
			const renamed = window.menu(MenuId.LayoutControlMenu);
			contribution.dispose();
			return { beforeRestored, restored, renamed };
		};

		assert.deepStrictEqual({
			disabled: layoutControl({ [LayoutSettings.NAMED_LAYOUTS]: false }).restored,
			disabledMenu: layoutControl({ [LayoutSettings.NAMED_LAYOUTS]: false, 'workbench.layoutControl.type': 'menu' }).restored,
			enabled: layoutControl({}),
			enabledMenu: layoutControl({ 'workbench.layoutControl.type': 'menu' }).restored,
			auxiliaryWindow: layoutControl({}, true).restored.flat().filter(label => label.startsWith('Layout')),
		}, {
			disabled: [['Customize Layout...', 'Toggle Primary Side Bar (checked)', 'Toggle Panel', 'Toggle Secondary Side Bar']],
			disabledMenu: [['Configure Layout >']],
			enabled: {
				beforeRestored: [['Layout >']],
				restored: [['Layout: Debug >']],
				renamed: [['Layout: Review >']],
			},
			enabledMenu: [['Layout: Debug >']],
			auxiliaryWindow: [],
		});
	});

	test('the layouts menu lists the layouts with the active one checked, what the window shows and the actions that apply, and switches to a layout from its entry', async () => {
		const window = createWindow({ [LayoutSettings.MODERN_UI]: true });
		const contribution = window.restore();
		const debugActive = window.menu(NamedLayoutsMenu);

		await window.findAction(NamedLayoutsMenu, 'Default').run();
		const defaultActive = window.menu(NamedLayoutsMenu);

		window.changeLayouts([defaultLayout]);
		const withoutNamedLayouts = window.menu(NamedLayoutsMenu);
		contribution.dispose();

		const withoutModernUI = createWindow();
		withoutModernUI.restore();

		assert.deepStrictEqual({ debugActive, defaultActive, withoutNamedLayouts, withoutModernUI: withoutModernUI.menu(NamedLayoutsMenu)[1] }, {
			debugActive: [
				['Default', 'Debug (checked)'],
				['Primary Side Bar (checked)', 'Secondary Side Bar', 'Panel', 'Layout Density >'],
				['Save Layout', 'New Layout...', 'Rename Layout...', 'Customize Layout...', 'Delete Layout...'],
			],
			defaultActive: [
				['Default (checked)', 'Debug'],
				['Primary Side Bar (checked)', 'Secondary Side Bar', 'Panel', 'Layout Density >'],
				['New Layout...', 'Rename Layout...', 'Customize Layout...', 'Delete Layout...'],
			],
			withoutNamedLayouts: [
				['Default (checked)'],
				['Primary Side Bar (checked)', 'Secondary Side Bar', 'Panel', 'Layout Density >'],
				['New Layout...', 'Customize Layout...'],
			],
			withoutModernUI: ['Primary Side Bar (checked)', 'Secondary Side Bar', 'Panel'],
		});
	});

	test('the layouts menu shows the names of the layouts as they are, also with an ampersand, which a custom context menu takes for a mnemonic', () => {
		const researchLayout: INamedLayout = { id: 'research', name: 'R&D' };
		const rdLayout: INamedLayout = { id: 'rd', name: 'RD' };
		const entries = (configuration: Record<string, unknown>) => {
			const window = createWindow(configuration);
			const contribution = window.restore();
			window.changeLayouts([defaultLayout, researchLayout, rdLayout]);
			const actions = [researchLayout, rdLayout].map(layout => window.findCommand(NamedLayoutsMenu, `workbench.action.switchToLayout.${layout.id}`)).filter((action): action is MenuItemAction => action instanceof MenuItemAction);
			const result = actions.map(action => ({ title: action.label, shown: customMenuLabel(action) }));
			contribution.dispose();
			return result;
		};

		assert.deepStrictEqual({
			custom: entries({ window: { menuStyle: 'custom' } }).map(({ shown }) => shown),
			native: entries({ window: { menuStyle: 'native', titleBarStyle: 'native' } }).map(({ title }) => title),
		}, {
			custom: ['R&D', 'RD'],
			// A native context menu escapes the ampersands itself. On the web, context menus are always custom
			native: isWeb ? ['R&&D', 'RD'] : ['R&D', 'RD'],
		});
	});

	test('a layout name can\'t be empty, contain icon syntax, which menus strip and pickers render as an icon, or be the name of another layout', () => {
		const layouts = [defaultLayout, debugLayout];
		const validate = (value: string, layout?: INamedLayout) => validateLayoutName(layouts, value, layout) ?? 'valid';

		assert.deepStrictEqual({
			empty: validate('  '),
			icon: validate('$(gear) Setup'),
			onlyIcon: validate(' $(gear) '),
			escapedIcon: validate('\\$(gear) Setup'),
			dollar: validate('$ (gear) and $5'),
			otherLayout: validate('debug'),
			renamedLayout: validate(' Debug ', debugLayout),
			ampersand: validate('R&D'),
		}, {
			empty: 'Provide a name for the layout.',
			icon: 'A layout name can\'t contain icon syntax such as \\$(gear).',
			onlyIcon: 'A layout name can\'t contain icon syntax such as \\$(gear).',
			escapedIcon: 'valid',
			dollar: 'valid',
			otherLayout: 'A layout with the name debug already exists.',
			renamedLayout: 'valid',
			ampersand: 'valid',
		});
	});
});
