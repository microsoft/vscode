/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { escapeIcons, stripIcons } from '../../../../base/common/iconLabels.js';
import { unmnemonicLabel } from '../../../../base/common/labels.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { Schemas } from '../../../../base/common/network.js';
import Severity from '../../../../base/common/severity.js';
import { localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { hasNativeContextMenu, MenuSettings } from '../../../../platform/window/common/window.js';
import { ToggleSidebarVisibilityAction } from '../../../browser/actions/layoutActions.js';
import { LayoutDensityMenu } from '../../../browser/actions/layoutDensityActions.js';
import { ToggleAuxiliaryBarAction } from '../../../browser/parts/auxiliarybar/auxiliaryBarActions.js';
import { TogglePanelAction } from '../../../browser/parts/panel/panelActions.js';
import { workbenchConfigurationNodeBase } from '../../../common/configuration.js';
import { IsAuxiliaryWindowContext, LayoutModeContext, PanelVisibleContext, SecondarySideBarVisibleContext, SideBarVisibleContext } from '../../../common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IWorkbenchConfigurationService } from '../../../services/configuration/common/configuration.js';
import { LayoutSettings } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { LayoutSettingsFileSystemProvider } from './layoutSettingsFileSystemProvider.js';
import { ActiveNamedLayoutContext, DEFAULT_NAMED_LAYOUT_ID, HasNamedLayoutsContext, INamedLayout, INamedLayoutsService, NAMED_LAYOUTS_ENABLED_SETTING, NamedLayoutsEnabledContext } from './namedLayouts.js';
import { applyNamedLayoutSettingsAtStartup, initializeWindowViews, NamedLayoutSettingsStore, NamedLayoutsService } from './namedLayoutsService.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...workbenchConfigurationNodeBase,
	properties: {
		[NAMED_LAYOUTS_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			tags: ['experimental'],
			markdownDescription: localize('namedLayouts.enabled', "Controls whether the layout of a window can be saved as a named layout, and whether a window can switch between named layouts. A named layout contains the arrangement of the side bars, the panel and the editor groups, the views pinned to them, and the layout settings that it changes, such as whether editors show tabs. Changes made while a named layout is active are saved into that layout. While enabled, the layout control in the title bar is a single button with a menu of the layouts, in place of what `#workbench.layoutControl.type#` configures.")
		}
	}
});

registerSingleton(INamedLayoutsService, NamedLayoutsService, InstantiationType.Delayed);

const NamedLayoutActiveContext = ContextKeyExpr.and(NamedLayoutsEnabledContext, ActiveNamedLayoutContext.notEqualsTo(DEFAULT_NAMED_LAYOUT_ID));
const NamedLayoutsExistContext = ContextKeyExpr.and(NamedLayoutsEnabledContext, HasNamedLayoutsContext);

/**
 * The menu of the layout control in the title bar while named layouts are enabled.
 */
export const NamedLayoutsMenu = new MenuId('NamedLayoutsMenu');

const enum NamedLayoutsMenuGroup {
	Layouts = 'navigation',
	/** What the window shows, such as the side bars and the panel. */
	State = '1_state',
	Manage = '4_manage'
}

const namedLayoutsIcon = registerIcon('named-layouts-icon', Codicon.layout, localize('namedLayoutsIcon', "Icon of the layout control in the title bar while named layouts are enabled."));

function appendLayoutControlEntry(title: string, when?: ContextKeyExpression): IDisposable {
	return MenuRegistry.appendMenuItem(MenuId.LayoutControlMenu, {
		submenu: NamedLayoutsMenu,
		title,
		icon: namedLayoutsIcon,
		group: 'navigation',
		when: ContextKeyExpr.and(IsAuxiliaryWindowContext.negate(), NamedLayoutsEnabledContext, when)
	});
}

// Until the window restored and the button names the active layout, which binds its context key, the button has a generic title
appendLayoutControlEntry(localize('layoutControl', "Layout"), ActiveNamedLayoutContext.negate());

MenuRegistry.appendMenuItems([
	{
		id: NamedLayoutsMenu,
		item: {
			command: { id: ToggleSidebarVisibilityAction.ID, title: localize('primarySideBar', "Primary Side Bar"), toggled: SideBarVisibleContext, precondition: LayoutModeContext.negate() },
			group: NamedLayoutsMenuGroup.State,
			order: 1
		}
	}, {
		id: NamedLayoutsMenu,
		item: {
			command: { id: ToggleAuxiliaryBarAction.ID, title: localize('secondarySideBar', "Secondary Side Bar"), toggled: SecondarySideBarVisibleContext },
			group: NamedLayoutsMenuGroup.State,
			order: 2
		}
	}, {
		id: NamedLayoutsMenu,
		item: {
			command: { id: TogglePanelAction.ID, title: localize('panel', "Panel"), toggled: PanelVisibleContext },
			group: NamedLayoutsMenuGroup.State,
			order: 3
		}
	}, {
		id: NamedLayoutsMenu,
		item: {
			title: localize('layoutDensity', "Layout Density"),
			submenu: LayoutDensityMenu,
			group: NamedLayoutsMenuGroup.State,
			order: 4,
			when: ContextKeyExpr.equals(`config.${LayoutSettings.MODERN_UI}`, true)
		}
	}, {
		id: NamedLayoutsMenu,
		item: {
			command: { id: 'workbench.action.customizeLayout', title: localize('customizeLayout', "Customize Layout...") },
			group: NamedLayoutsMenuGroup.Manage,
			order: 4
		}
	}
]);

/**
 * Creates the named layouts service as the window restored, so that the active named layout saves the changes of the window
 * periodically and as it closes, and keeps the context keys of the named layouts up to date. Names the active layout in the title
 * of the button of the layout control in the title bar, and lists the layouts in its menu, with the active layout checked.
 */
export class NamedLayoutsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.namedLayouts';

	private readonly layoutControlEntry = this._register(new MutableDisposable());
	private layoutControlTitle: string | undefined;
	private readonly layoutEntries = this._register(new MutableDisposable<DisposableStore>());

	/** Whether context menus, such as the menu of the layout control, are native, which escape the ampersands of their labels themselves. */
	private nativeContextMenu: boolean;

	constructor(
		@INamedLayoutsService private readonly namedLayoutsService: INamedLayoutsService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();

		this.nativeContextMenu = hasNativeContextMenu(configurationService);
		if (isMacintosh) {
			// Like the context menu service, which switches between native and custom menus without a restart only on macOS
			this._register(configurationService.onDidChangeConfiguration(e => {
				const nativeContextMenu = hasNativeContextMenu(configurationService);
				if (e.affectsConfiguration(MenuSettings.MenuStyle) && nativeContextMenu !== this.nativeContextMenu) {
					this.nativeContextMenu = nativeContextMenu;
					this.registerLayoutEntries();
				}
			}));
		}

		const activeNamedLayout = ActiveNamedLayoutContext.bindTo(contextKeyService);
		const hasNamedLayouts = HasNamedLayoutsContext.bindTo(contextKeyService);
		const update = () => {
			activeNamedLayout.set(namedLayoutsService.activeLayout.id);
			hasNamedLayouts.set(namedLayoutsService.layouts.length > 1);
			this.updateLayoutControlEntry();
		};
		update();
		this.registerLayoutEntries();
		this._register(namedLayoutsService.onDidChangeActiveLayout(update));
		this._register(namedLayoutsService.onDidChangeLayouts(() => {
			update();
			this.registerLayoutEntries();
		}));
	}

	private updateLayoutControlEntry(): void {
		// The title of the button is its hover and its accessible name
		const title = localize('activeLayoutControl', "Layout: {0}", this.namedLayoutsService.activeLayout.name);
		if (title !== this.layoutControlTitle) {
			this.layoutControlTitle = title;
			this.layoutControlEntry.value = appendLayoutControlEntry(title);
		}
	}

	private registerLayoutEntries(): void {
		// The entries of a layout keep their command identifiers, so the previous entries are unregistered first
		this.layoutEntries.clear();
		const store = new DisposableStore();
		this.namedLayoutsService.layouts.forEach((layout, index) => {
			const id = `workbench.action.switchToLayout.${layout.id}`;
			store.add(CommandsRegistry.registerCommand(id, () => switchToLayout(this.namedLayoutsService, layout)));
			store.add(MenuRegistry.appendMenuItem(NamedLayoutsMenu, {
				// A custom menu takes an ampersand for a mnemonic, so that a layout named R&D would show as RD
				command: { id, title: this.nativeContextMenu ? layout.name : unmnemonicLabel(layout.name), toggled: ActiveNamedLayoutContext.isEqualTo(layout.id) },
				group: NamedLayoutsMenuGroup.Layouts,
				order: index
			}));
		});
		this.layoutEntries.value = store;
	}
}

registerWorkbenchContribution2(NamedLayoutsContribution.ID, NamedLayoutsContribution, WorkbenchPhase.AfterRestored);

/**
 * Gives up the window's own view locations and pinned view containers before the workbench renders, unless a named layout is active, which
 * gives the window its own state of the views instead (see {@link initializeWindowViews}), and gives the window the settings of the active
 * named layout. Serves the settings of the named layouts as files, which the configuration service reads and the Settings editor writes.
 * The named layouts service is created only after the window restored.
 */
class NamedLayoutsStartupContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.namedLayoutsStartup';

	constructor(
		@IStorageService storageService: IStorageService,
		@IWorkbenchConfigurationService configurationService: IWorkbenchConfigurationService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IPaneCompositePartService paneCompositePartService: IPaneCompositePartService,
		@IFileService fileService: IFileService,
		@ILogService logService: ILogService,
	) {
		super();

		const settingsProvider = this._register(new LayoutSettingsFileSystemProvider(new NamedLayoutSettingsStore(storageService)));
		this._register(fileService.registerProvider(Schemas.vscodeLayoutSettings, settingsProvider));
		this._register(storageService.onDidChangeValue(StorageScope.APPLICATION, undefined, this._store)(e => {
			if (NamedLayoutSettingsStore.isSettingsStorageKey(e.key)) {
				settingsProvider.refresh();
			}
		}));

		initializeWindowViews(storageService, configurationService, viewDescriptorService, paneCompositePartService);
		applyNamedLayoutSettingsAtStartup(configurationService, storageService, logService);
	}
}

registerWorkbenchContribution2(NamedLayoutsStartupContribution.ID, NamedLayoutsStartupContribution, WorkbenchPhase.BlockStartup);

interface ILayoutPickItem extends IQuickPickItem {
	readonly layout: INamedLayout;
}

async function pickLayout(quickInputService: IQuickInputService, namedLayoutsService: INamedLayoutsService, layouts: readonly INamedLayout[], placeHolder: string): Promise<INamedLayout | undefined> {
	const activeLayout = namedLayoutsService.activeLayout;
	const items: ILayoutPickItem[] = layouts.map(layout => ({ label: layout.name, description: layout.id === activeLayout.id ? localize('activeLayout', "Active") : undefined, layout }));
	const pick = await quickInputService.pick(items, { placeHolder, activeItem: items.find(item => item.layout.id === activeLayout.id) });

	return pick?.layout;
}

/**
 * Returns why a name can't be the name of a layout, or `undefined` if it can. Menus strip icon syntax such as `$(gear)` from their
 * entries and pickers render it as an icon, so a layout name can't contain it.
 */
export function validateLayoutName(layouts: readonly INamedLayout[], value: string, layout?: INamedLayout): string | undefined {
	const name = value.trim();
	if (!name) {
		return localize('layoutNameEmpty', "Provide a name for the layout.");
	}
	if (stripIcons(name) !== name) {
		return localize('layoutNameIcon', "A layout name can't contain icon syntax such as {0}.", escapeIcons('$(gear)'));
	}
	if (layouts.some(otherLayout => otherLayout.id !== layout?.id && otherLayout.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
		return localize('layoutNameExists', "A layout with the name {0} already exists.", name);
	}
	return undefined;
}

async function inputLayoutName(quickInputService: IQuickInputService, namedLayoutsService: INamedLayoutsService, prompt: string, layout?: INamedLayout): Promise<string | undefined> {
	const validate = (value: string) => validateLayoutName(namedLayoutsService.layouts, value, layout);

	const disposables = new DisposableStore();
	const input = disposables.add(quickInputService.createInputBox());
	input.prompt = prompt;
	input.placeholder = localize('layoutName', "Layout name");
	input.value = layout?.name ?? '';
	input.severity = Severity.Error;
	try {
		return await new Promise<string | undefined>(resolve => {
			disposables.add(input.onDidChangeValue(value => {
				input.validationMessage = validate(value);
			}));
			disposables.add(input.onDidAccept(() => {
				// Another window can have created a layout with the name since it was typed
				input.validationMessage = validate(input.value);
				if (!input.validationMessage) {
					resolve(input.value.trim());
					input.hide();
				}
			}));
			disposables.add(input.onDidHide(() => resolve(undefined)));
			input.show();
		});
	} finally {
		disposables.dispose();
	}
}

/**
 * Announces that a layout that could not be switched to or renamed no longer exists. While named layouts are disabled, it still exists.
 */
function announceIfDeleted(namedLayoutsService: INamedLayoutsService, layout: INamedLayout): void {
	if (!namedLayoutsService.layouts.some(otherLayout => otherLayout.id === layout.id)) {
		status(localize('layoutNoLongerExists', "The layout {0} no longer exists.", layout.name));
	}
}

async function switchToLayout(namedLayoutsService: INamedLayoutsService, layout: INamedLayout): Promise<void> {
	if (layout.id === namedLayoutsService.activeLayout.id) {
		return;
	}
	if (await namedLayoutsService.switchLayout(layout)) {
		status(localize('switchedLayout', "Switched to layout {0}.", layout.name));
	} else {
		announceIfDeleted(namedLayoutsService, layout);
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.switchLayout',
			title: localize2('switchLayout', "Switch Layout..."),
			category: Categories.View,
			precondition: NamedLayoutsEnabledContext,
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const namedLayoutsService = accessor.get(INamedLayoutsService);

		const layout = await pickLayout(quickInputService, namedLayoutsService, namedLayoutsService.layouts, localize('switchLayoutPlaceholder', "Select the layout to switch to"));
		if (layout) {
			await switchToLayout(namedLayoutsService, layout);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.switchToDefaultLayout',
			title: localize2('switchToDefaultLayout', "Switch to Default Layout"),
			category: Categories.View,
			precondition: NamedLayoutActiveContext,
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const namedLayoutsService = accessor.get(INamedLayoutsService);

		const defaultLayout = namedLayoutsService.layouts[0];
		if (await namedLayoutsService.switchLayout(defaultLayout)) {
			status(localize('switchedToDefaultLayout', "Switched to layout {0}.", defaultLayout.name));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.newLayout',
			title: localize2('newLayout', "New Layout..."),
			metadata: { description: localize2('newLayout.description', "Creates a named layout from the current layout of the window and makes it the active layout.") },
			category: Categories.View,
			precondition: NamedLayoutsEnabledContext,
			f1: true,
			menu: { id: NamedLayoutsMenu, group: NamedLayoutsMenuGroup.Manage, order: 2 }
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const namedLayoutsService = accessor.get(INamedLayoutsService);

		const name = await inputLayoutName(quickInputService, namedLayoutsService, localize('newLayoutPrompt', "Name of the new layout, created from the current layout of the window"));
		if (name) {
			const layout = await namedLayoutsService.createLayout(name);
			if (layout) {
				status(localize('createdLayout', "Created layout {0} and switched to it.", layout.name));
			}
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.saveLayout',
			title: localize2('saveLayout', "Save Layout"),
			metadata: { description: localize2('saveLayout.description', "Saves the changes of the active layout right away. They are also saved periodically, and when the window switches to another layout or closes.") },
			category: Categories.View,
			precondition: NamedLayoutActiveContext,
			// The active layout saves its changes periodically, so the command is only in the Command Palette, to save them right away
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const namedLayoutsService = accessor.get(INamedLayoutsService);

		if (await namedLayoutsService.saveLayout()) {
			status(localize('savedLayout', "Saved layout {0}.", namedLayoutsService.activeLayout.name));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.renameLayout',
			title: localize2('renameLayout', "Rename Layout..."),
			category: Categories.View,
			precondition: NamedLayoutsExistContext,
			f1: true,
			menu: { id: NamedLayoutsMenu, group: NamedLayoutsMenuGroup.Manage, order: 3, when: NamedLayoutsExistContext }
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const namedLayoutsService = accessor.get(INamedLayoutsService);

		const layout = await pickLayout(quickInputService, namedLayoutsService, namedLayoutsService.layouts.slice(1), localize('renameLayoutPlaceholder', "Select the layout to rename"));
		if (!layout) {
			return;
		}

		const name = await inputLayoutName(quickInputService, namedLayoutsService, localize('renameLayoutPrompt', "New name of the layout {0}", layout.name), layout);
		if (name && name !== layout.name) {
			if (await namedLayoutsService.renameLayout(layout, name)) {
				status(localize('renamedLayout', "Renamed layout {0} to {1}.", layout.name, name));
			} else {
				announceIfDeleted(namedLayoutsService, layout);
			}
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.deleteLayout',
			title: localize2('deleteLayout', "Delete Layout..."),
			category: Categories.View,
			precondition: NamedLayoutsExistContext,
			f1: true,
			menu: { id: NamedLayoutsMenu, group: NamedLayoutsMenuGroup.Manage, order: 5, when: NamedLayoutsExistContext }
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const dialogService = accessor.get(IDialogService);
		const namedLayoutsService = accessor.get(INamedLayoutsService);

		const layout = await pickLayout(quickInputService, namedLayoutsService, namedLayoutsService.layouts.slice(1), localize('deleteLayoutPlaceholder', "Select the layout to delete"));
		if (!layout) {
			return;
		}

		const { confirmed } = await dialogService.confirm({
			message: localize('deleteLayoutConfirmation', "Do you want to delete the layout {0}?", layout.name),
			detail: layout.id === namedLayoutsService.activeLayout.id ? localize('deleteActiveLayoutDetail', "It is the active layout, so the window switches to the default layout.") : undefined,
			primaryButton: localize({ key: 'deleteLayoutButton', comment: ['&& denotes a mnemonic'] }, "&&Delete")
		});
		if (confirmed && await namedLayoutsService.deleteLayout(layout)) {
			status(localize('deletedLayout', "Deleted layout {0}.", layout.name));
		}
	}
});