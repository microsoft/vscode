/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $, append, getActiveElement, IDimension } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { timeout } from '../../../base/common/async.js';
import { Codicon } from '../../../base/common/codicons.js';
import { Color } from '../../../base/common/color.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { Separator, toAction } from '../../../base/common/actions.js';
import { derived, observableValue } from '../../../base/common/observable.js';
import { AnchorAlignment } from '../../../base/common/layout.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { IHoverDelegate } from '../../../base/browser/ui/hover/hoverDelegate.js';
import { getBaseLayerHoverDelegate, setBaseLayerHoverDelegate } from '../../../base/browser/ui/hover/hoverDelegate2.js';
import { mock, upcastPartial } from '../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { IActionViewItemFactory, IActionViewItemService, NullActionViewItemService } from '../../../platform/actions/browser/actionViewItemService.js';
import { IMenu, IMenuActionOptions, IMenuChangeEvent, IMenuItem, IMenuService, isIMenuItem, MenuId, MenuItemAction, MenuRegistry, SubmenuItemAction } from '../../../platform/actions/common/actions.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextMenuMenuDelegate, IContextMenuService, IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../platform/hover/browser/hoverService.js';
import { INotificationService, NotificationsFilter, Severity } from '../../../platform/notification/common/notification.js';
import { asCssVariableName, DEFAULT_COLOR_CONFIG_VALUE } from '../../../platform/theme/common/colorUtils.js';
import { iconForeground } from '../../../platform/theme/common/colors/baseColors.js';
import { toolbarActiveBackground } from '../../../platform/theme/common/colors/editorColors.js';
import { listInactiveSelectionBackground } from '../../../platform/theme/common/colors/listColors.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { ILayoutService } from '../../../platform/layout/browser/layoutService.js';
import { workbenchInstantiationService } from '../../../workbench/test/browser/workbenchTestServices.js';
import { ChatViewSessionActivityBar, SessionActivityBar } from '../../../workbench/contrib/sessions/browser/parts/sessionActivityBar.js';
import { MenuActivityBar, MenuActivityBarSize } from '../../../workbench/browser/parts/activitybar/menuActivityBar.js';
import { InMemoryStorageService, IStorageService } from '../../../platform/storage/common/storage.js';
import { registerSessionActivityBarExternalHost, SESSION_ACTIVITY_BAR_COLUMN_WIDTH, setSessionActivityBarSize } from '../../../workbench/browser/parts/sessions/sessionActivityBarHost.js';
import { Menus, SessionActivityBarGroup } from '../../../workbench/contrib/sessions/browser/menus.js';
import { TogglePanelAction } from '../../../workbench/browser/parts/panel/panelActions.js';
import { IAgentWorkbenchLayoutService } from '../../browser/workbench.js';
import { AgentWorkbenchLayout } from '../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { SESSION_ACTIVITY_BAR_SETTING } from '../../../workbench/contrib/sessions/common/sessionConfig.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { sessionActivityBarChatActionContext } from '../../../workbench/contrib/sessions/common/contextkeys.js';
import { ISessionActivityBarActivityService, SessionActivityBarActivityService } from '../../../workbench/contrib/sessions/common/sessionActivityBarActivityService.js';
import { IconBadge, NumberBadge } from '../../../workbench/services/activity/common/activity.js';
import { TestContextViewService } from './testContextViewService.js';
import '../../../base/browser/ui/tree/media/tree.css';
import '../../../workbench/contrib/sessions/browser/parts/media/sessionView.css';
// eslint-disable-next-line local/code-import-patterns
import '../../../workbench/contrib/modernUI/browser/media/tabs.css';
// eslint-disable-next-line local/code-import-patterns
import '../../../workbench/contrib/modernUI/browser/media/connectedEditorTabs.css';
import { IsSessionsWindowContext, LayoutModeContext, NotificationsCenterVisibleContext } from '../../../workbench/common/contextkeys.js';
import { IWindowCommandContext } from '../../../workbench/common/windowCommandContext.js';
import { stubSessionsHostLayout } from './sessionsHostLayoutTestUtils.js';
import { ColorThemeData } from '../../../workbench/services/themes/common/colorThemeData.js';
import { ExtensionData } from '../../../workbench/services/themes/common/workbenchThemeService.js';
import { agentsActivityBarBackground, agentsBackground } from '../../../workbench/common/agentsColors.js';
import { ACTIVITY_BAR_ACTIVE_BACKGROUND, ACTIVITY_BAR_FOREGROUND, ACTIVITY_BAR_INACTIVE_FOREGROUND, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND, MODERN_ACTIVITY_BAR_ITEM_HOVER_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_HOVER_FOREGROUND, MODERN_TAB_ACTIVE_BACKGROUND, MODERN_TAB_ACTIVE_FOREGROUND, MODERN_TAB_HOVER_BACKGROUND } from '../../../workbench/common/theme.js';
import { getNotificationsActivityBarFocusRestorer, NotificationsActivityBarContribution, NotificationsActivityBarStatus } from '../../browser/notificationsActivityBar.contribution.js';
import { HIDE_NOTIFICATIONS_CENTER, INotificationsToastController, registerNotificationCommands, TOGGLE_NOTIFICATIONS_CENTER } from '../../../workbench/browser/parts/notifications/notificationsCommands.js';
import { NotificationsCenter } from '../../../workbench/browser/parts/notifications/notificationsCenter.js';
import { ConfigureNotificationsPositionAction } from '../../../workbench/browser/parts/notifications/notificationsActions.js';
import { NotificationsStatus } from '../../../workbench/browser/parts/notifications/notificationsStatus.js';
import { NotificationService } from '../../../workbench/services/notification/common/notificationService.js';
import { IStatusbarService } from '../../../workbench/services/statusbar/browser/statusbar.js';
import { NotificationsPosition, NotificationsSettings } from '../../../workbench/common/notifications.js';

interface ITestEntry {
	readonly id: string;
	readonly title: string;
	readonly icon: ThemeIcon;
	readonly submenu?: readonly { readonly id: string; readonly title: string }[];
	/** The menu group, `navigation` by default. */
	readonly group?: string;
	/** Whether the entry is checked, as when the side pane shows its editor. */
	readonly checked?: boolean;
	readonly hidden?: boolean;
	readonly when?: ContextKeyExpression;
}

const changes: ITestEntry = { id: 'test.changes', title: 'Changes', icon: Codicon.gitCompare };
const browser: ITestEntry = { id: 'test.browser', title: 'Browser', icon: Codicon.globe };
const canvas: ITestEntry = { id: 'test.canvas', title: 'Canvas', icon: Codicon.preview, submenu: [{ id: 'test.canvas.kusto', title: 'Kusto' }] };

suite('Sessions - Session Activity Bar', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	function createActivityBar(disposables: Pick<DisposableStore, 'add'>, initialEntries: readonly ITestEntry[], options?: {
		readonly realHovers?: boolean;
		readonly themeService?: TestThemeService;
		readonly observeContextChanges?: boolean;
		readonly actionViewItemService?: IActionViewItemService;
		readonly notificationService?: INotificationService;
		readonly realMenu?: boolean;
		readonly runCommand?: (id: string) => void;
		readonly notificationPosition?: NotificationsPosition;
	}) {
		const testStore = disposables.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, testStore);

		const root = append(mainWindow.document.body, $('.monaco-workbench'));
		testStore.add(toDisposable(() => root.remove()));
		const container = append(root, $('.content'));

		if (options?.themeService) {
			instantiationService.stub(IThemeService, options.themeService);
		}
		if (options?.actionViewItemService) {
			instantiationService.stub(IActionViewItemService, options.actionViewItemService);
		}
		if (options?.notificationService) {
			instantiationService.stub(INotificationService, options.notificationService);
		}

		const ran: string[] = [];
		const ranWith: { readonly id: string; readonly args: unknown[] }[] = [];
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override readonly onWillExecuteCommand = Event.None;
			override readonly onDidExecuteCommand = Event.None;
			override async executeCommand<R>(id: string, ...args: unknown[]): Promise<R | undefined> {
				ran.push(id);
				ranWith.push({ id, args });
				options?.runCommand?.(id);
				return undefined;
			}
		});
		instantiationService.stub(IAccessibilityService, new class extends mock<IAccessibilityService>() {
			override readonly onDidChangeScreenReaderOptimized = Event.None;
			override readonly onDidChangeReducedMotion = Event.None;
			override isScreenReaderOptimized(): boolean { return false; }
			override isMotionReduced(): boolean { return false; }
		});

		// Entries can be shown and hidden from the context menu, as menu items are.
		const hideActions = (entry: ITestEntry) => ({
			isHidden: !!entry.hidden,
			isModifiedFromDefault: !!entry.hidden,
			hide: toAction({ id: `hide.${entry.id}`, label: `Hide '${entry.title}'`, run: () => { } }),
			toggle: toAction({ id: `toggle.${entry.id}`, label: entry.title, checked: !entry.hidden, run: () => { } }),
		});
		const createEntryAction = (entry: ITestEntry, options: IMenuActionOptions | undefined) => {
			if (!entry.checked) {
				return instantiationService.createInstance(MenuItemAction, { id: entry.id, title: entry.title, icon: entry.icon }, undefined, options, hideActions(entry), undefined);
			}
			// The entry's toggled condition holds, as when the side pane shows its editor.
			const contextKeyService = new class extends mock<IContextKeyService>() {
				override contextMatchesRules(rules: ContextKeyExpression | undefined): boolean { return !!rules?.evaluate({ getValue: () => undefined }); }
			};
			return instantiationService.invokeFunction(accessor => new MenuItemAction({ id: entry.id, title: entry.title, icon: entry.icon, toggled: ContextKeyExpr.true() }, undefined, options, hideActions(entry), undefined, contextKeyService, accessor.get(ICommandService)));
		};

		let entries = initialEntries;
		let createdMenu: IMenu | undefined;
		const onDidChangeMenu = testStore.add(new Emitter<IMenuChangeEvent>());
		if (!options?.realMenu) {
			instantiationService.stub(IMenuService, new class extends mock<IMenuService>() {
				override createMenu(_id: MenuId, contextKeyService: IContextKeyService): IMenu {
					const menu: IMenu = {
						onDidChange: options?.observeContextChanges
							? Event.any(onDidChangeMenu.event, Event.map(contextKeyService.onDidChangeContext, () => ({ menu, isStructuralChange: true, isToggleChange: false, isEnablementChange: false })))
							: onDidChangeMenu.event,
						dispose: () => { },
						getActions: options => {
							const groups = new Map<string, (MenuItemAction | SubmenuItemAction)[]>();
							for (const entry of entries) {
								if (entry.when && !contextKeyService.contextMatchesRules(entry.when)) {
									continue;
								}
								const group = entry.group ?? 'navigation';
								groups.set(group, [...groups.get(group) ?? [], entry.submenu
									? new SubmenuItemAction({ submenu: MenuId.for(entry.id), title: entry.title, icon: entry.icon }, undefined, entry.submenu.map(item =>
										instantiationService.createInstance(MenuItemAction, { id: item.id, title: item.title }, undefined, options, undefined, undefined)), entry.checked)
									: createEntryAction(entry, options)]);
							}
							return [...groups];
						},
					};
					createdMenu = menu;
					return menu;
				}
			});
		} else {
			instantiationService.stub(IMenuService, testStore.add(instantiationService.createInstance(MenuService)));
		}

		let agentWorkbenchLayout = AgentWorkbenchLayout.Desktop;
		const onDidLayoutMainContainer = testStore.add(new Emitter<IDimension>());
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() {
			override readonly mainContainer = root;
			override readonly onDidLayoutMainContainer = onDidLayoutMainContainer.event;
			override get agentWorkbenchLayout() { return agentWorkbenchLayout; }
		});
		stubSessionsHostLayout(instantiationService);

		const contextViewService = new TestContextViewService();
		instantiationService.stub(IContextViewService, contextViewService);

		const contextMenus: string[] = [];
		const contextMenuActions: string[][] = [];
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override readonly onDidShowContextMenu = Event.None;
			override readonly onDidHideContextMenu = Event.None;
			override showContextMenu(delegate: IContextMenuMenuDelegate): void {
				contextMenus.push(delegate.menuId?.id ?? 'none');
				contextMenuActions.push((delegate.getActions?.() ?? []).map(action => action instanceof Separator ? '---' : `${action.checked ? '✓ ' : ''}${action.label}${action.enabled ? '' : ' (disabled)'}`));
			}
		});

		const configurationService = new TestConfigurationService({
			[SESSION_ACTIVITY_BAR_SETTING]: true,
			'workbench.hover.delay': 500,
			[NotificationsSettings.NOTIFICATIONS_POSITION]: options?.notificationPosition ?? NotificationsPosition.BOTTOM_RIGHT,
		});
		instantiationService.stub(IConfigurationService, configurationService);
		const contextKeyService = testStore.add(instantiationService.createInstance(ContextKeyService));
		instantiationService.stub(IContextKeyService, contextKeyService);
		if (options?.realMenu) {
			IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		}

		if (options?.realHovers) {
			instantiationService.stub(ILayoutService, upcastPartial<ILayoutService>({ activeContainer: root, mainContainer: root, getContainer: () => root, onDidLayoutContainer: Event.None }));
			const hoverService = testStore.add(instantiationService.createInstance(HoverService));
			instantiationService.stub(IHoverService, hoverService);
			const previousHoverDelegate = getBaseLayerHoverDelegate();
			setBaseLayerHoverDelegate(hoverService);
			testStore.add(toDisposable(() => setBaseLayerHoverDelegate(previousHoverDelegate)));
		}

		const activityService = testStore.add(new SessionActivityBarActivityService());
		instantiationService.stub(ISessionActivityBarActivityService, activityService);

		const activityBar = testStore.add(instantiationService.createInstance(SessionActivityBar, container));
		const storageService = instantiationService.get(IStorageService);
		return {
			root,
			activityBar,
			activityService,
			createDocked: () => {
				const host = append(root, $('.host'));
				host.style.cssText = 'width: 800px; height: 600px;';
				for (const [token, value] of [['spacing-size20', '2px'], ['spacing-size40', '4px'], ['spacing-size60', '6px'], ['spacing-size120', '12px'], ['spacing-size240', '24px'], ['strokeThickness', '1px']]) {
					host.style.setProperty(`--vscode-${token}`, value);
				}
				return testStore.add(instantiationService.createInstance(ChatViewSessionActivityBar, host));
			},
			setLayout: (layout: AgentWorkbenchLayout) => agentWorkbenchLayout = layout,
			layoutMainContainer: () => onDidLayoutMainContainer.fire({ width: 800, height: 600 }),
			ran,
			ranWith,
			contextKeyService,
			instantiationService,
			contextViewService,
			contextMenus,
			contextMenuActions,
			setSize: (size: MenuActivityBarSize) => setSessionActivityBarSize(storageService, size),
			label: (title: string) => activityBar.element.querySelector<HTMLElement>(`.action-label[aria-label^="${title}"]`)!,
			setEntries: (newEntries: readonly ITestEntry[]) => {
				entries = newEntries;
				onDidChangeMenu.fire({ menu: createdMenu!, isStructuralChange: true, isToggleChange: false, isEnablementChange: false });
			},
			setEnabled: (enabled: boolean) => {
				configurationService.setUserConfiguration(SESSION_ACTIVITY_BAR_SETTING, enabled);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectedKeys: new Set([SESSION_ACTIVITY_BAR_SETTING]), affectsConfiguration: (key: string) => key === SESSION_ACTIVITY_BAR_SETTING }));
			},
		};
	}

	function key(target: Element, keyCode: number, key: string): void {
		target.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));
	}

	function activateLastActivityBarEntry(entry: HTMLElement): void {
		// Select the entry through the toolbar because inactive Electron windows can skip native focus events.
		key(entry, 35, 'End');
		key(entry, 13, 'Enter');
		entry.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
	}

	function registerNotificationsContribution(disposables: Pick<DisposableStore, 'add'>): IActionViewItemService {
		let factory: IActionViewItemFactory | undefined;
		const service = new class extends NullActionViewItemService {
			override register(menu: MenuId, id: string | MenuId, provider: IActionViewItemFactory) {
				assert.strictEqual(menu, Menus.SessionActivityBar);
				assert.strictEqual(id, TOGGLE_NOTIFICATIONS_CENTER);
				factory = provider;
				return toDisposable(() => { factory = undefined; });
			}
			override lookUp(menu: MenuId, id: string | MenuId) {
				return menu === Menus.SessionActivityBar && id === TOGGLE_NOTIFICATIONS_CENTER ? factory : undefined;
			}
		}();
		disposables.add(new NotificationsActivityBarContribution(service));
		return service;
	}

	test('keeps resting and checked docked icons legible on the light Agents shell', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs', {
			[MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND]: '#ffffff',
			[MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND]: '#e4e6f122',
		});
		theme.settingsId = 'Visual Studio Light';
		theme.extensionData = ExtensionData.fromName('vscode', 'theme-defaults', true);
		const themeService = new TestThemeService(theme);
		const { root, activityBar } = createActivityBar(store, [changes, { ...browser, checked: true }], { themeService });
		root.classList.add('vs');
		root.style.backgroundColor = `var(${asCssVariableName(agentsBackground)})`;
		for (const [name, value] of [['spacing-size240', '24px'], ['spacing-size60', '6px'], ['strokeThickness', '1px']]) {
			root.style.setProperty(`--vscode-${name}`, value);
		}
		activityBar.setFloating(false);

		const resting = activityBar.element.querySelector<HTMLElement>('.codicon-git-compare')!;
		const checked = activityBar.element.querySelector<HTMLElement>('.action-label.checked')!;
		const palette = () => {
			const currentTheme = themeService.getColorTheme();
			for (const id of [agentsBackground, agentsActivityBarBackground, ACTIVITY_BAR_FOREGROUND, ACTIVITY_BAR_INACTIVE_FOREGROUND, ACTIVITY_BAR_ACTIVE_BACKGROUND, iconForeground, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND, toolbarActiveBackground]) {
				root.style.setProperty(asCssVariableName(id), currentTheme.getColor(id)?.toString() ?? '');
			}
			const parse = Color.Format.CSS.parse;
			const shell = parse(mainWindow.getComputedStyle(root).backgroundColor)!.makeOpaque(Color.white);
			const chatWindow = activityBar.element.closest('.agents-chat-window');
			const backdrop = chatWindow ? parse(mainWindow.getComputedStyle(chatWindow).backgroundColor)!.makeOpaque(shell) : shell;
			const rail = parse(mainWindow.getComputedStyle(activityBar.element).backgroundColor)!.makeOpaque(backdrop);
			const selectedStyle = mainWindow.getComputedStyle(checked, '::after');
			const selectedFill = parse(selectedStyle.backgroundColor)!;
			const selectedBackground = selectedFill.makeOpaque(rail);
			const restingColor = parse(mainWindow.getComputedStyle(resting).color)!;
			const checkedColor = parse(mainWindow.getComputedStyle(checked).color)!;
			return {
				colors: [restingColor.toString(), checkedColor.toString(), selectedFill.toString()],
				contrast: [restingColor.makeOpaque(rail).getContrastRatio(rail) >= 3, checkedColor.makeOpaque(selectedBackground).getContrastRatio(selectedBackground) >= 3],
				hasHighlight: parseFloat(selectedStyle.width) > 0 && parseFloat(selectedStyle.height) > 0,
				hasSelectionOutline: selectedStyle.outlineStyle === 'solid' && parseFloat(selectedStyle.outlineWidth) > 0,
			};
		};
		const customize = (colors: Parameters<ColorThemeData['setCustomColors']>[0]) => {
			theme.setCustomColors(colors);
			themeService.fireThemeChange();
			return palette();
		};
		const initial = palette();
		const darkRail = customize({ [agentsActivityBarBackground]: '#000000f0' });
		const midtoneRail = customize({ [agentsActivityBarBackground]: '#666666' });
		const transparentSelection = customize({ [agentsActivityBarBackground]: '#666666', [ACTIVITY_BAR_ACTIVE_BACKGROUND]: '#00000000' });
		const fillOnly = customize({ [ACTIVITY_BAR_ACTIVE_BACKGROUND]: '#e4e6f1' });
		const activeForegroundOnly = customize({ [MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND]: '#223344' });
		const inheritedInactive = customize({ [ACTIVITY_BAR_FOREGROUND]: '#00ff00' });
		const transparentToolbarFill = customize({ [toolbarActiveBackground]: '#00000000' });
		const inheritedListFill = customize({
			[MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND]: DEFAULT_COLOR_CONFIG_VALUE,
			[listInactiveSelectionBackground]: '#ffff00',
		});
		const restored = customize({});

		assert.deepStrictEqual({
			initial,
			darkRail: [darkRail.colors.slice(0, 2), darkRail.contrast],
			midtoneRail: [midtoneRail.colors[0], midtoneRail.contrast[0]],
			transparentSelection: [transparentSelection.colors, transparentSelection.contrast, transparentSelection.hasSelectionOutline],
			fillOnly: [fillOnly.colors, fillOnly.contrast],
			activeForegroundOnly: activeForegroundOnly.colors[1],
			inheritedInactive: inheritedInactive.colors[0],
			transparentToolbarFill: [transparentToolbarFill.colors.slice(1), transparentToolbarFill.contrast[1]],
			inheritedListFill: [inheritedListFill.colors.slice(1), inheritedListFill.contrast[1]],
			restored,
		}, {
			initial: { colors: ['#424242', '#424242', theme.getColor(toolbarActiveBackground)!.toString()], contrast: [true, true], hasHighlight: true, hasSelectionOutline: false },
			darkRail: [['rgba(255, 255, 255, 0.4)', '#ffffff'], [true, true]],
			midtoneRail: ['#ffffff', true],
			transparentSelection: [['#ffffff', '#ffffff', Color.transparent.toString()], [true, true], true],
			fillOnly: [['#424242', '#424242', '#e4e6f1'], [true, true]],
			activeForegroundOnly: '#223344',
			inheritedInactive: 'rgba(0, 255, 0, 0.4)',
			transparentToolbarFill: [['#424242', theme.getColor(MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND)!.toString()], true],
			inheritedListFill: [['#424242', '#ffff00'], true],
			restored: initial,
		});

		const aliasTheme = ColorThemeData.createUnloadedTheme('vs');
		aliasTheme.setCustomColors({
			[MODERN_TAB_ACTIVE_FOREGROUND]: '#ffffff',
			[MODERN_TAB_ACTIVE_BACKGROUND]: '#e4e6f1',
		});
		themeService.setTheme(aliasTheme);
		assert.deepStrictEqual(palette().colors.slice(1), ['#ffffff', '#e4e6f1']);

		const inheritedFillTheme = ColorThemeData.createUnloadedTheme('vs', { [MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND]: '#ffffff' });
		inheritedFillTheme.settingsId = 'Light+';
		inheritedFillTheme.extensionData = theme.extensionData;
		inheritedFillTheme.setCustomColors({ [MODERN_TAB_ACTIVE_BACKGROUND]: '#e4e6f1' });
		themeService.setTheme(inheritedFillTheme);
		assert.deepStrictEqual(palette().colors.slice(1), ['#424242', '#e4e6f1']);

		const extensionTheme = ColorThemeData.createUnloadedTheme('vs', {
			[MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND]: '#ffffff',
			[MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND]: '#e4e6f122',
		});
		extensionTheme.settingsId = 'Light+';
		extensionTheme.extensionData = ExtensionData.fromName('example', 'theme-defaults');
		themeService.setTheme(extensionTheme);
		assert.deepStrictEqual(palette().colors.slice(1), ['#ffffff', Color.fromHex('#e4e6f122').toString()]);

		const extensionFillTheme = ColorThemeData.createUnloadedTheme('vs', {
			[agentsActivityBarBackground]: '#acacac',
			[MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND]: '#acacac',
		});
		themeService.setTheme(extensionFillTheme);
		assert.deepStrictEqual(palette().colors.slice(1), ['#424242', '#acacac']);

		const chatWindow = append(root, $('.agents-chat-window'));
		chatWindow.style.backgroundColor = root.style.backgroundColor;
		append(chatWindow, activityBar.element);
		themeService.setTheme(theme);
		const translucentShell = customize({ [agentsBackground]: '#0000006b' });
		const opaqueSelectedFill = customize({ [agentsBackground]: '#ffffff80', [ACTIVITY_BAR_ACTIVE_BACKGROUND]: '#f3f3f3' });
		const opaqueRail = customize({ [agentsBackground]: '#0000006b', [agentsActivityBarBackground]: '#f3f3f3' });
		assert.deepStrictEqual({
			translucentShell: [translucentShell.colors[1], translucentShell.contrast[1]],
			opaqueSelectedFill: [opaqueSelectedFill.colors.slice(1), opaqueSelectedFill.contrast[1]],
			opaqueRail: [opaqueRail.colors[1], opaqueRail.contrast[1]],
		}, {
			translucentShell: ['#ffffff', true],
			opaqueSelectedFill: [['#424242', '#f3f3f3'], true],
			opaqueRail: ['#424242', true],
		});
	});

	test('preserves customized activity bar hover colors and restores the toolbar palette', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs', {
			[MODERN_ACTIVITY_BAR_ITEM_HOVER_FOREGROUND]: '#111111',
			[MODERN_ACTIVITY_BAR_ITEM_HOVER_BACKGROUND]: '#eeeeee'
		});
		const themeService = new TestThemeService(theme);
		const { root, activityBar } = createActivityBar(store, [changes], { themeService });
		activityBar.setFloating(false);
		for (const [name, value] of [
			['icon-foreground', '#ffffff'],
			['toolbar-hoverBackground', '#dddddd'],
			['modernActivityBarItem-hoverForeground', '#000000'],
			['modernActivityBarItem-hoverBackground', '#ffffff'],
		]) {
			root.style.setProperty(`--vscode-${name}`, value);
		}
		const palette = () => {
			const style = mainWindow.getComputedStyle(activityBar.element);
			return [
				style.getPropertyValue('--menu-activity-bar-hover-foreground').trim(),
				style.getPropertyValue('--menu-activity-bar-hover-background').trim(),
			];
		};
		const toolbar = palette();
		theme.setCustomColors({ [MODERN_ACTIVITY_BAR_ITEM_HOVER_FOREGROUND]: '#000000' });
		themeService.fireThemeChange();
		const customized = palette();
		theme.setCustomColors({ 'modernActivityBar.hoverBackground': '#ffffff' });
		themeService.fireThemeChange();
		const legacy = palette();
		theme.setCustomColors({});
		theme.setTransientColors({ [MODERN_ACTIVITY_BAR_ITEM_HOVER_FOREGROUND]: Color.fromHex('#000000') });
		themeService.fireThemeChange();
		const transient = palette();
		activityBar.setFloating(true);
		const floating = palette();
		activityBar.setFloating(false);
		theme.setTransientColors(undefined);
		themeService.fireThemeChange();
		assert.deepStrictEqual({ toolbar, customized, legacy, transient, floating, restored: palette() }, {
			toolbar: ['#ffffff', '#dddddd'],
			customized: ['#000000', '#ffffff'],
			legacy: ['#000000', '#ffffff'],
			transient: ['#000000', '#ffffff'],
			floating: ['currentColor', '#dddddd'],
			restored: ['#ffffff', '#dddddd'],
		});
	});

	for (const themeId of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
		test(`preserves inherited transient hover colors and restores the toolbar palette in ${themeId}`, () => {
			const theme = ColorThemeData.createUnloadedTheme(themeId, {});
			const themeService = new TestThemeService(theme);
			const { root, activityBar } = createActivityBar(store, [changes], { themeService });
			activityBar.setFloating(false);
			root.style.setProperty('--vscode-toolbar-hoverBackground', '#dddddd');
			const background = () => {
				root.style.setProperty('--vscode-modernActivityBarItem-hoverBackground', theme.getColor(MODERN_ACTIVITY_BAR_ITEM_HOVER_BACKGROUND)!.toString());
				return mainWindow.getComputedStyle(activityBar.element).getPropertyValue('--menu-activity-bar-hover-background').trim();
			};
			const toolbar = background();
			theme.setTransientColors({ [MODERN_TAB_HOVER_BACKGROUND]: Color.fromHex('#123456') });
			themeService.fireThemeChange();
			const inherited = background();
			theme.setTransientColors({ [MODERN_TAB_HOVER_BACKGROUND]: Color.fromHex('#654321') });
			themeService.fireThemeChange();
			const replaced = background();
			theme.setTransientColors(undefined);
			themeService.fireThemeChange();
			assert.deepStrictEqual({ toolbar, inherited, replaced, restored: background() }, {
				toolbar: '#dddddd',
				inherited: '#123456',
				replaced: '#654321',
				restored: '#dddddd',
			});
		});
	}

	test('does not subscribe to chat actions while the activity bar is disabled', () => {
		const { activityBar, setEnabled } = createActivityBar(store, [browser]);
		let subscriptions = 0;
		const actions = derived(reader => {
			subscriptions++;
			reader.store.add(toDisposable(() => subscriptions--));
			return [];
		});
		setEnabled(false);
		activityBar.setChatActions(actions);
		const disabled = subscriptions;
		setEnabled(true);
		const enabled = subscriptions;
		setEnabled(false);
		assert.deepStrictEqual({ disabled, enabled, disabledAgain: subscriptions }, { disabled: 0, enabled: 1, disabledAgain: 0 });
	});

	test('scopes chat actions to their bar and refreshes their labels and callbacks', async () => {
		const id = 'test.pullRequest';
		const entry = { id, title: 'Open Pull Request', icon: Codicon.gitPullRequest, group: SessionActivityBarGroup.SidePanel, when: sessionActivityBarChatActionContext(id) };
		const first = createActivityBar(store, [browser, entry]);
		const second = createActivityBar(store, [browser, entry]);
		const opened: number[] = [];
		const action = (number: number) => toAction({ id, label: `Open Pull Request #${number}`, class: ThemeIcon.asClassName(Codicon.gitPullRequest), run: () => { opened.push(number); } });
		const original = action(1);
		let originalIdReads = 0;
		Object.defineProperty(original, 'id', { get: () => { originalIdReads++; return id; } });
		const actions = observableValue('actions', [original]);
		first.activityBar.setChatActions(actions);
		first.label('Open Pull Request').click();
		key(first.label('Open Pull Request'), 35, 'End');
		actions.set([action(2)], undefined);
		originalIdReads = 0;
		const focusPreserved = getActiveElement() === first.label('Open Pull Request');
		key(first.label('Open Pull Request'), 13, 'Enter');
		first.label('Open Pull Request').dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		key(first.label('Open Pull Request'), 32, ' ');
		first.label('Open Pull Request').dispatchEvent(new KeyboardEvent('keyup', { key: ' ', keyCode: 32, bubbles: true, cancelable: true }));
		const updated = first.label('Open Pull Request').getAttribute('aria-label');
		const otherBar = !!second.activityBar.element.querySelector('.action-label[aria-label^="Open Pull Request"]');
		first.setEnabled(false);
		first.setEnabled(true);
		const restored = !!first.label('Open Pull Request');
		first.activityBar.setChatActions(undefined);
		await timeout(0);

		assert.deepStrictEqual({ opened, originalIdReads, updated, otherBar, restored, focusPreserved, cleared: !!first.label('Open Pull Request'), commands: first.ran }, {
			opened: [1, 2, 2], originalIdReads: 0, updated: 'Open Pull Request #2', otherBar: false, restored: true, focusPreserved: true, cleared: false, commands: [],
		});
	});

	test('keeps chat actions directly clickable when checked without adding dropdowns', () => {
		const id = 'test.issue';
		const { activityBar, label } = createActivityBar(store, [{
			id, title: 'Issues', icon: Codicon.issues, group: SessionActivityBarGroup.SidePanel, when: sessionActivityBarChatActionContext(id),
		}]);
		const ran: number[] = [];
		const action = (number: number, checked: boolean) => toAction({ id, label: 'Issues', checked, class: ThemeIcon.asClassName(Codicon.issues), run: () => { ran.push(number); } });
		const actions = observableValue('actions', [action(1, false)]);
		activityBar.setChatActions(actions);
		const primary = label('Issues');
		primary.click();
		actions.set([action(2, true)], undefined);
		const checked = { css: primary.classList.contains('checked'), pressed: primary.getAttribute('aria-pressed'), sameElement: primary === label('Issues') };
		primary.click();
		assert.deepStrictEqual({
			ran, checked, noDropdown: !activityBar.element.querySelector('.dropdown-action-container'),
		}, {
			ran: [1, 2], checked: { css: true, pressed: 'true', sameElement: true }, noDropdown: true,
		});
	});

	test('shows icon-only entries while enabled and has entries, outside the phone layout', () => {
		const { root, activityBar, setEntries, setEnabled } = createActivityBar(store, [changes, browser, canvas]);
		const displayed = () => mainWindow.getComputedStyle(activityBar.element).display !== 'none';

		const entries = [...activityBar.element.querySelectorAll<HTMLElement>('.action-label')].map(label => ({
			ariaLabel: label.getAttribute('aria-label'),
			icon: [...label.classList].find(className => className.startsWith('codicon-')),
			hasPopup: label.getAttribute('aria-haspopup'),
			text: label.textContent,
		}));
		const initial = displayed();
		setEnabled(false);
		const settingDisabled = displayed();
		setEnabled(true);
		const settingEnabled = displayed();
		setEntries([]);
		const noEntries = displayed();
		setEntries([browser]);
		const entriesAdded = displayed();
		root.classList.add('phone-layout');
		const phoneLayout = displayed();

		assert.deepStrictEqual({ entries, initial, settingDisabled, settingEnabled, noEntries, entriesAdded, phoneLayout }, {
			entries: [
				{ ariaLabel: 'Changes', icon: 'codicon-git-compare', hasPopup: null, text: '' },
				{ ariaLabel: 'Browser', icon: 'codicon-globe', hasPopup: null, text: '' },
				{ ariaLabel: 'Canvas', icon: 'codicon-preview', hasPopup: 'menu', text: '' },
			],
			initial: true,
			settingDisabled: false,
			settingEnabled: true,
			noEntries: false,
			entriesAdded: true,
			phoneLayout: false,
		});
	});

	test('shows the activity reported for an entry as a badge and in its label', () => {
		const { activityBar, activityService } = createActivityBar(store, [changes, browser]);
		const state = () => [...activityBar.element.querySelectorAll<HTMLElement>('.action-item')].map(item => {
			const badge = item.querySelector<HTMLElement>('.menu-activity-bar-badge')!;
			return {
				ariaLabel: item.querySelector('.action-label')!.getAttribute('aria-label'),
				badge: mainWindow.getComputedStyle(badge).display === 'none' ? undefined : badge.classList.contains('count') ? badge.textContent : 'dot',
			};
		});

		const initial = state();
		const dot = activityService.showActivity(changes.id, { badge: new IconBadge(Codicon.circleFilled, () => 'New changes') });
		const withDot = state();
		// Like the workbench activity bar, the badge overlaps the bottom-right corner of the 24px icon centered in the 36px entry.
		for (const [token, value] of [['spacing-size20', '2px'], ['spacing-size60', '6px'], ['spacing-size80', '8px'], ['spacing-size120', '12px'], ['spacing-size200', '20px'], ['spacing-size240', '24px'], ['strokeThickness', '1px']]) {
			activityBar.element.style.setProperty(`--vscode-${token}`, value);
		}
		const changesItem = activityBar.element.querySelector<HTMLElement>('.action-item')!;
		const itemBounds = changesItem.getBoundingClientRect();
		const badgeBounds = changesItem.querySelector('.menu-activity-bar-badge')!.getBoundingClientRect();
		const centerX = (badgeBounds.left + badgeBounds.right) / 2;
		const centerY = (badgeBounds.top + badgeBounds.bottom) / 2;
		const dotPlacement = {
			insideEntry: badgeBounds.left >= itemBounds.left && badgeBounds.right <= itemBounds.right && badgeBounds.top >= itemBounds.top && badgeBounds.bottom <= itemBounds.bottom,
			bottomRightQuadrant: centerX > (itemBounds.left + itemBounds.right) / 2 && centerY > (itemBounds.top + itemBounds.bottom) / 2,
			smallerThanEntry: badgeBounds.width < itemBounds.width / 2 && badgeBounds.height < itemBounds.height / 2,
		};
		const count = activityService.showActivity(browser.id, { badge: new NumberBadge(120, n => `${n} pages`) });
		const withCount = state();
		// The most recent activity is shown, not an aggregate of every activity.
		const moreRecentCount = activityService.showActivity(browser.id, { badge: new NumberBadge(3, n => `${n} tabs`) });
		const withMoreRecentCount = state();
		moreRecentCount.dispose();
		dot.dispose();
		count.dispose();
		const cleared = state();

		assert.deepStrictEqual({ initial, withDot, dotPlacement, withCount, withMoreRecentCount, cleared }, {
			initial: [{ ariaLabel: 'Changes', badge: undefined }, { ariaLabel: 'Browser', badge: undefined }],
			withDot: [{ ariaLabel: 'Changes - New changes', badge: 'dot' }, { ariaLabel: 'Browser', badge: undefined }],
			dotPlacement: { insideEntry: true, bottomRightQuadrant: true, smallerThanEntry: true },
			withCount: [{ ariaLabel: 'Changes - New changes', badge: 'dot' }, { ariaLabel: 'Browser - 120 pages', badge: '99+' }],
			withMoreRecentCount: [{ ariaLabel: 'Changes - New changes', badge: 'dot' }, { ariaLabel: 'Browser - 3 tabs', badge: '3' }],
			cleared: [{ ariaLabel: 'Changes', badge: undefined }, { ariaLabel: 'Browser', badge: undefined }],
		});
	});

	test('docks at the right of the chat area at a fixed distance below its top, with a grip, and shows only while active', () => {
		const { createDocked, root, setEntries } = createActivityBar(store, [changes, browser]);
		const docked = createDocked();
		const element = docked.element!;
		const state = () => {
			const style = mainWindow.getComputedStyle(element);
			const grip = element.querySelector<HTMLElement>('.session-activity-bar-drag-handle');
			return { displayed: style.display !== 'none', top: element.style.top, right: style.right, grip: !!grip && mainWindow.getComputedStyle(grip).display !== 'none' };
		};

		docked.layout(40, 400);
		const inactive = state().displayed;
		docked.setActive(true);
		const active = state();
		setEntries([changes, browser, canvas]);
		docked.layout(60, 400);
		const areaMoved = state().top;
		root.classList.add('phone-layout');
		const phoneLayout = state().displayed;
		root.classList.remove('phone-layout');
		docked.setActive(false);
		const deactivated = state().displayed;

		assert.deepStrictEqual({ inactive, active, areaMoved, phoneLayout, deactivated }, {
			inactive: false,
			active: { displayed: true, top: '44px', right: '2px', grip: true },
			areaMoved: '64px',
			phoneLayout: false,
			deactivated: false,
		});
	});

	test('floating beside the chat, drags up and down by its grip within the area, clear of the input, and double-clicking the grip resets it; docked in a column, it has no grip', () => {
		const { createDocked, root } = createActivityBar(store, [changes, browser]);
		const hostElement = append(root, $('.external-host'));
		const inColumn = observableValue('inColumn', false);
		store.add(registerSessionActivityBarExternalHost(root, { element: hostElement, active: inColumn, fullSize: true, setOccupied: () => { } }));
		const docked = createDocked();
		const element = docked.element!;
		const grip = element.querySelector<HTMLElement>('.session-activity-bar-drag-handle')!;
		const top = () => Number.parseFloat(element.style.top);
		const drag = (deltaY: number) => {
			const pointer = { pointerId: 1, button: 0, buttons: 1, bubbles: true, clientX: 0 };
			grip.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, clientY: 0 }));
			grip.dispatchEvent(new PointerEvent('pointermove', { ...pointer, clientY: deltaY }));
			grip.dispatchEvent(new PointerEvent('pointerup', { ...pointer, buttons: 0, clientY: deltaY }));
		};

		docked.layout(40, 400);
		docked.setActive(true);
		drag(50);
		const dragged = top();
		drag(2000);
		const bottomGap = 40 + 400 - top() - element.offsetHeight;
		docked.layout(40, 600);
		const bottomGapAfterAreaGrew = 40 + 600 - top() - element.offsetHeight;
		grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		const reset = top();
		inColumn.set(true, undefined);
		const inColumnState = { top: mainWindow.getComputedStyle(element).top, grip: mainWindow.getComputedStyle(grip).display !== 'none' };

		assert.deepStrictEqual({ dragged, bottomGap, bottomGapAfterAreaGrew, reset, inColumn: inColumnState }, {
			dragged: 94,
			bottomGap: 30,
			bottomGapAfterAreaGrew: 30,
			reset: 44,
			inColumn: { top: '0px', grip: false },
		});
	});

	test('renders two groups: the side panel toggle with the tab entries, then the terminal with the panel toggle', () => {
		const sidePanel: ITestEntry = { id: 'test.sidePanel', title: 'Toggle Side Panel', icon: Codicon.layoutSidebarRight, group: SessionActivityBarGroup.SidePanel };
		const terminal: ITestEntry = { id: 'test.terminal', title: 'Terminal', icon: Codicon.terminal, group: SessionActivityBarGroup.Panel };
		const panel: ITestEntry = { id: 'test.panel', title: 'Show Panel', icon: Codicon.layoutPanelOff, group: SessionActivityBarGroup.Panel };
		const { activityBar, ran, label } = createActivityBar(store, [sidePanel, { ...changes, group: SessionActivityBarGroup.SidePanel }, { ...browser, group: SessionActivityBarGroup.SidePanel }, terminal, panel]);
		const items = [...activityBar.element.querySelectorAll<HTMLElement>('.actions-container > .action-item')]
			.map(item => item.querySelector('.action-label.separator') ? '---' : item.querySelector('.action-label')?.getAttribute('aria-label'));
		label('Toggle Side Panel').click();

		assert.deepStrictEqual({ items, ran }, {
			items: ['Toggle Side Panel', 'Changes', 'Browser', '---', 'Terminal', 'Show Panel'],
			ran: ['test.sidePanel'],
		});
	});

	test('contributes Notifications after the Session Activity Bar entries', () => {
		store.add(new NotificationsActivityBarContribution(new NullActionViewItemService()));

		const item = MenuRegistry.getMenuItems(Menus.SessionActivityBar).find((item): item is IMenuItem => isIMenuItem(item) && item.command.id === TOGGLE_NOTIFICATIONS_CENTER);

		assert.ok(item);
		assert.deepStrictEqual({ group: item.group, title: item.command.title, icon: item.command.icon }, {
			group: SessionActivityBarGroup.Notifications,
			title: 'Notifications',
			icon: { id: 'sessions-notifications' },
		});
	});

	for (const initialFilter of [NotificationsFilter.OFF, NotificationsFilter.ERROR]) {
		test(`reflects Do Not Disturb in the Notifications entry, initially ${initialFilter === NotificationsFilter.ERROR ? 'on' : 'off'}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const testStore = store.add(new DisposableStore());
			try {
				const actionViewItemService = registerNotificationsContribution(testStore);
				const notificationService = testStore.add(new NotificationService(testStore.add(new InMemoryStorageService())));
				notificationService.setFilter(initialFilter);

				const item = MenuRegistry.getMenuItems(Menus.SessionActivityBar).find((item): item is IMenuItem => isIMenuItem(item) && item.command.id === TOGGLE_NOTIFICATIONS_CENTER);
				const icon = item?.command.icon;
				assert.ok(ThemeIcon.isThemeIcon(icon));
				const { root, activityBar, activityService, label, ran, contextKeyService } = createActivityBar(testStore, [{
					id: TOGGLE_NOTIFICATIONS_CENTER, title: 'Notifications', icon, group: SessionActivityBarGroup.Notifications,
				}], { actionViewItemService, notificationService, realHovers: true });
				NotificationsCenterVisibleContext.bindTo(contextKeyService).set(true);
				activityBar.setFloating(false);
				testStore.add(activityService.showActivity(TOGGLE_NOTIFICATIONS_CENTER, { badge: new NumberBadge(2, count => `${count} notifications`) }));

				const button = label('Notifications');
				button.focus();
				button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
				button.dispatchEvent(new MouseEvent('mouseenter'));
				await timeout(1000);
				const state = () => ({
					icon: [button.classList.contains('codicon'), button.classList.contains('codicon-sessions-notifications'), button.classList.contains('codicon-sessions-notifications-do-not-disturb')],
					label: button.getAttribute('aria-label'),
					pressed: button.getAttribute('aria-pressed'),
					hover: [...root.querySelectorAll('.monaco-hover')].map(element => element.textContent?.trim()),
					badge: activityBar.element.querySelector('.menu-activity-bar-badge')?.textContent,
					sameElement: button === label('Notifications'),
					focused: getActiveElement() === button,
				});
				const initial = state();
				notificationService.setFilter({ id: 'test.source', label: 'Test source', filter: NotificationsFilter.ERROR });
				notificationService.setFilter(NotificationsFilter.ERROR);
				await timeout(0);
				const muted = state();
				notificationService.setFilter(NotificationsFilter.OFF);
				await timeout(0);
				const unmutedWithSourceMuted = state();
				notificationService.setFilter(NotificationsFilter.ERROR);
				await timeout(0);
				const mutedAgain = state();
				button.click();
				activateLastActivityBarEntry(button);
				await timeout(0);

				const normal = {
					icon: [true, true, false], label: 'Notifications - 2 notifications', pressed: 'true', hover: ['Notifications - 2 notifications'],
					badge: '2', sameElement: true, focused: true,
				};
				const doNotDisturb = {
					icon: [true, false, true], label: 'Notifications - 2 notifications - Do Not Disturb Mode is Enabled', pressed: 'true',
					hover: ['Notifications - 2 notifications - Do Not Disturb Mode is Enabled'], badge: '2', sameElement: true, focused: true,
				};
				assert.deepStrictEqual({ initial, muted, unmutedWithSourceMuted, mutedAgain, ran }, {
					initial: initialFilter === NotificationsFilter.ERROR ? doNotDisturb : normal,
					muted: doNotDisturb,
					unmutedWithSourceMuted: normal,
					mutedAgain: doNotDisturb,
					ran: [TOGGLE_NOTIFICATIONS_CENTER, TOGGLE_NOTIFICATIONS_CENTER],
				});
			} finally {
				testStore.dispose();
			}
		}));
	}

	test('fixes the notification center position only in the Agents Window', () => {
		for (const { isAgentsWindow, notificationPosition } of [
			{ isAgentsWindow: true, notificationPosition: NotificationsPosition.BOTTOM_LEFT },
			{ isAgentsWindow: true, notificationPosition: NotificationsPosition.TOP_RIGHT },
			{ isAgentsWindow: false, notificationPosition: NotificationsPosition.BOTTOM_LEFT },
		]) {
			const testStore = store.add(new DisposableStore());
			const notificationService = testStore.add(new NotificationService(testStore.add(new InMemoryStorageService())));
			let notification: ReturnType<typeof notificationService.notify> | undefined;
			try {
				const actionViewItemService = registerNotificationsContribution(testStore);
				const { root, instantiationService } = createActivityBar(testStore, [], { actionViewItemService, notificationService, notificationPosition });
				if (isAgentsWindow) {
					root.classList.add('agent-sessions-workbench', 'session-activity-bar-column-visible');
					root.style.setProperty('--session-activity-bar-column-width', '34px');
				}

				const center = testStore.add(instantiationService.createInstance(NotificationsCenter, root, notificationService.model));
				notification = notificationService.notify({ severity: Severity.Info, message: 'Test notification' });
				center.show();

				const element = root.querySelector<HTMLElement>('.notifications-center')!;
				const positionControl = element.querySelector(`.notifications-center-header-toolbar [aria-label="${ConfigureNotificationsPositionAction.LABEL}"]`);
				assert.deepStrictEqual({
					bottomRight: element.classList.contains('bottom-right'),
					bottomLeft: element.classList.contains('bottom-left'),
					topRight: element.classList.contains('top-right'),
					topOffset: element.style.top,
					hasPositionControl: !!positionControl,
				}, {
					bottomRight: isAgentsWindow,
					bottomLeft: !isAgentsWindow,
					topRight: false,
					topOffset: '',
					hasPositionControl: !isAgentsWindow,
				});
			} finally {
				notification?.close();
				testStore.dispose();
			}
		}
	});

	test('restores focus to the notification entry across real menu rebuilds', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const testStore = store.add(new DisposableStore());
		try {
			const actionViewItemService = registerNotificationsContribution(testStore);
			const notificationService = testStore.add(new NotificationService(testStore.add(new InMemoryStorageService())));
			const { root, activityBar, instantiationService, label } = createActivityBar(testStore, [], {
				actionViewItemService, notificationService, realMenu: true,
				runCommand: id => {
					instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)?.handler(accessor));
				},
			});
			root.classList.add('agent-sessions-workbench');
			activityBar.setFloating(false);
			const center = testStore.add(instantiationService.createInstance(NotificationsCenter, root, notificationService.model));
			center.setFocusRestorerProvider(getNotificationsActivityBarFocusRestorer);
			const toasts = new class extends mock<INotificationsToastController>() {
				override hide(): void { }
			}();
			testStore.add(registerNotificationCommands(center, toasts, notificationService.model));
			const notification = notificationService.notify({ severity: Severity.Info, message: 'Test notification' });
			await timeout(250);
			const button = label('Notifications');
			button.focus();
			activateLastActivityBarEntry(button);
			await timeout(100);
			const afterOpen = {
				sameButton: button === label('Notifications'),
				pressed: label('Notifications').getAttribute('aria-pressed'),
				centerFocused: !!root.querySelector('.notifications-center')?.contains(getActiveElement()),
			};

			const menuItem = testStore.add(MenuRegistry.appendMenuItem(Menus.SessionActivityBar, {
				command: { id: 'test.rebuildNotificationsMenu', title: 'Rebuild', icon: Codicon.add },
				group: 'navigation',
			}));
			await timeout(250);
			const rebuilt = button !== label('Notifications');
			instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(HIDE_NOTIFICATIONS_CENTER)!.handler(accessor));
			const afterClose = getActiveElement() === label('Notifications');
			await timeout(100);
			const afterCloseSettles = getActiveElement() === label('Notifications');

			label('Notifications').focus();
			center.show();
			await timeout(100);
			menuItem.dispose();
			await timeout(250);
			notification.close();
			const afterLastRemoval = getActiveElement() === label('Notifications');

			const second = notificationService.notify({ severity: Severity.Info, message: 'Another notification' });
			label('Notifications').focus();
			center.show();
			const external = append(root, $('button'));
			external.focus();
			center.hide();
			const preservedExternalFocus = getActiveElement() === external;
			second.close();

			assert.deepStrictEqual({ afterOpen, rebuilt, afterClose, afterCloseSettles, afterLastRemoval, preservedExternalFocus }, {
				afterOpen: { sameButton: true, pressed: 'true', centerFocused: true },
				rebuilt: true,
				afterClose: true,
				afterCloseSettles: true,
				afterLastRemoval: true,
				preservedExternalFocus: true,
			});
		} finally {
			testStore.dispose();
		}
	}));

	test('shows real unread and progress activity, including in Do Not Disturb mode', () => {
		const actionViewItemService = registerNotificationsContribution(store);
		const notificationService = store.add(new NotificationService(store.add(new InMemoryStorageService())));
		const { activityBar, instantiationService, label } = createActivityBar(store, [], { actionViewItemService, notificationService, realMenu: true });
		activityBar.setFloating(false);
		instantiationService.stub(IStatusbarService, new class extends mock<IStatusbarService>() {
			override addEntry() { return { dispose() { }, update() { } }; }
		}());
		const status = store.add(instantiationService.createInstance(NotificationsStatus, notificationService.model));
		const activity = store.add(instantiationService.createInstance(NotificationsActivityBarStatus, status));
		const state = () => ({
			badge: !!activityBar.element.querySelector('.menu-activity-bar-badge.visible'),
			label: label('Notifications').getAttribute('aria-label'),
		});
		const empty = state();
		const notification = notificationService.notify({ severity: Severity.Info, message: 'Test notification' });
		const unread = state();
		notification.progress.infinite();
		const unreadAndProgress = state();
		status.update(false, true);
		const toastVisible = state();
		status.update(true, false);
		const centerVisible = state();
		status.update(false, false);
		const inProgress = state();
		notificationService.setFilter(NotificationsFilter.ERROR);
		const doNotDisturb = state();
		notification.progress.done();
		const complete = state();
		notification.close();
		activity.dispose();

		assert.deepStrictEqual({ empty, unread, unreadAndProgress, toastVisible, centerVisible, inProgress, doNotDisturb, complete }, {
			empty: { badge: false, label: 'Notifications' },
			unread: { badge: true, label: 'Notifications - 1 New Notification' },
			unreadAndProgress: { badge: true, label: 'Notifications - 1 New Notification (1 in progress)' },
			toastVisible: { badge: true, label: 'Notifications - 1 New Notification' },
			centerVisible: { badge: false, label: 'Notifications' },
			inProgress: { badge: true, label: 'Notifications - No New Notifications (1 in progress)' },
			doNotDisturb: { badge: true, label: 'Notifications - No New Notifications (1 in progress) - Do Not Disturb Mode is Enabled' },
			complete: { badge: false, label: 'Notifications - Do Not Disturb Mode is Enabled' },
		});
	});

	test('keeps unread activity when a previously read notification closes', () => {
		const actionViewItemService = registerNotificationsContribution(store);
		const notificationService = store.add(new NotificationService(store.add(new InMemoryStorageService())));
		const { activityBar, instantiationService, label } = createActivityBar(store, [], { actionViewItemService, notificationService, realMenu: true });
		activityBar.setFloating(false);
		instantiationService.stub(IStatusbarService, new class extends mock<IStatusbarService>() {
			override addEntry() { return { dispose() { }, update() { } }; }
		}());
		const status = store.add(instantiationService.createInstance(NotificationsStatus, notificationService.model));
		store.add(instantiationService.createInstance(NotificationsActivityBarStatus, status));
		const state = () => ({
			badge: !!activityBar.element.querySelector('.menu-activity-bar-badge.visible'),
			label: label('Notifications').getAttribute('aria-label'),
		});

		const read = notificationService.notify({ severity: Severity.Info, message: 'Read' });
		status.update(true, false);
		status.update(false, false);
		const unread = notificationService.notify({ severity: Severity.Info, message: 'Unread' });
		const anotherUnread = notificationService.notify({ severity: Severity.Info, message: 'Another unread' });
		read.close();
		const afterReadClosed = state();
		unread.close();
		const afterUnreadClosed = state();
		notificationService.notify({ severity: Severity.Info, message: 'Another unread' });
		const afterDuplicate = state();
		anotherUnread.close();
		const afterAllClosed = state();
		status.update(true, false);
		const readWhileOpen = notificationService.notify({ severity: Severity.Info, message: 'Read while open' });
		status.update(false, false);
		const lastUnread = notificationService.notify({ severity: Severity.Info, message: 'Last unread' });
		readWhileOpen.close();
		const afterOpenNotificationClosed = state();
		lastUnread.close();

		assert.deepStrictEqual({ afterReadClosed, afterUnreadClosed, afterDuplicate, afterAllClosed, afterOpenNotificationClosed }, {
			afterReadClosed: { badge: true, label: 'Notifications - 2 New Notifications' },
			afterUnreadClosed: { badge: true, label: 'Notifications - 1 New Notification' },
			afterDuplicate: { badge: true, label: 'Notifications - 1 New Notification' },
			afterAllClosed: { badge: false, label: 'Notifications' },
			afterOpenNotificationClosed: { badge: true, label: 'Notifications - 1 New Notification' },
		});
	});

	test('shows Notifications only while the activity bar is docked', () => {
		store.add(new NotificationsActivityBarContribution(new NullActionViewItemService()));
		const item = MenuRegistry.getMenuItems(Menus.SessionActivityBar).find((item): item is IMenuItem => isIMenuItem(item) && item.command.id === TOGGLE_NOTIFICATIONS_CENTER);
		assert.ok(item);
		const sidePanel: ITestEntry = { id: 'test.sidePanel', title: 'Side Panel', icon: Codicon.globe, group: SessionActivityBarGroup.SidePanel };
		const terminal: ITestEntry = { id: 'test.terminal', title: 'Terminal', icon: Codicon.terminal, group: SessionActivityBarGroup.Panel };
		const notifications: ITestEntry = { id: TOGGLE_NOTIFICATIONS_CENTER, title: 'Notifications', icon: Codicon.bell, group: SessionActivityBarGroup.Notifications, when: item.when };
		const { activityBar, contextKeyService, label, ran } = createActivityBar(store, [sidePanel, terminal, notifications], { observeContextChanges: true });
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		const items = () => [...activityBar.element.querySelectorAll<HTMLElement>('.actions-container > .action-item')]
			.map(element => element.querySelector('.action-label.separator') ? '---' : element.querySelector('.action-label')?.getAttribute('aria-label'));

		const floating = items();
		activityBar.setFloating(false);
		const docked = items();
		label('Notifications').click();
		activityBar.setFloating(true);
		const floatingAgain = items();
		activityBar.setFloating(false);
		const dockedAgain = items();

		assert.deepStrictEqual({ floating, docked, floatingAgain, dockedAgain, ran }, {
			floating: ['Side Panel', '---', 'Terminal'],
			docked: ['Side Panel', '---', 'Terminal', '---', 'Notifications'],
			floatingAgain: ['Side Panel', '---', 'Terminal'],
			dockedAgain: ['Side Panel', '---', 'Terminal', '---', 'Notifications'],
			ran: [TOGGLE_NOTIFICATIONS_CENTER],
		});
	});

	test('anchors the Notifications entry at the bottom of the docked activity bar', () => {
		store.add(new NotificationsActivityBarContribution(new NullActionViewItemService()));
		const otherBell: ITestEntry = { id: 'test.otherBell', title: 'Other Bell', icon: Codicon.bell, group: SessionActivityBarGroup.SidePanel };
		const notifications: ITestEntry = { id: TOGGLE_NOTIFICATIONS_CENTER, title: 'Notifications', icon: Codicon.bell, group: SessionActivityBarGroup.Notifications };
		const { activityBar, label } = createActivityBar(store, [otherBell, notifications]);
		activityBar.element.classList.add('docked');
		activityBar.element.style.height = '600px';

		const notificationItem = label('Notifications').closest<HTMLElement>('.action-item')!;
		const otherItem = label('Other Bell').closest<HTMLElement>('.action-item')!;
		assert.deepStrictEqual({
			notificationAtBottom: notificationItem.getBoundingClientRect().bottom > activityBar.element.getBoundingClientRect().bottom - 40,
			notificationMargin: Number.parseFloat(mainWindow.getComputedStyle(notificationItem).marginBlockStart) > 0,
			otherMargin: Number.parseFloat(mainWindow.getComputedStyle(otherItem).marginBlockStart),
		}, { notificationAtBottom: true, notificationMargin: true, otherMargin: 0 });
	});

	test('omits the docked Notifications divider without changing other groups', () => {
		store.add(new NotificationsActivityBarContribution(new NullActionViewItemService()));
		const sidePanel: ITestEntry = { id: 'test.sidePanel', title: 'Side Panel', icon: Codicon.globe, group: SessionActivityBarGroup.SidePanel };
		const terminal: ITestEntry = { id: 'test.terminal', title: 'Terminal', icon: Codicon.terminal, group: SessionActivityBarGroup.Panel };
		const github: ITestEntry = { id: 'test.github', title: 'GitHub', icon: Codicon.github, group: SessionActivityBarGroup.GitHub };
		const notifications: ITestEntry = { id: TOGGLE_NOTIFICATIONS_CENTER, title: 'Notifications', icon: Codicon.bell, group: SessionActivityBarGroup.Notifications, checked: true };
		const { activityBar, setEntries, label, ran } = createActivityBar(store, [sidePanel, terminal, notifications]);
		activityBar.element.classList.add('docked');
		activityBar.setFloating(false);

		const items = () => [...activityBar.element.querySelectorAll<HTMLElement>('.actions-container > .action-item')].flatMap(item => {
			const action = item.querySelector<HTMLElement>('.action-label');
			if (!action || mainWindow.getComputedStyle(action).display === 'none') {
				return [];
			}
			return [action.classList.contains('separator') ? '---' : action.getAttribute('aria-label')];
		});
		const snapshot = () => ({
			visibleItems: items(),
			footerDividers: activityBar.element.querySelectorAll('.notifications-activity-separator').length,
		});
		const withoutGitHub = snapshot();
		setEntries([sidePanel, terminal, github, notifications]);
		const withGitHub = snapshot();
		label('Notifications').click();
		setEntries([sidePanel, terminal, { ...github, hidden: true }, notifications]);
		const hiddenGitHub = snapshot();
		setEntries([sidePanel, terminal, github, { ...notifications, hidden: true }]);
		const withoutNotifications = snapshot();
		setEntries([notifications]);
		const onlyNotifications = snapshot();
		setEntries([sidePanel, terminal, github, notifications]);
		activityBar.setFloating(true);
		const floating = items();

		assert.deepStrictEqual({ withoutGitHub, withGitHub, hiddenGitHub, withoutNotifications, onlyNotifications, floating, ran }, {
			withoutGitHub: { visibleItems: ['Side Panel', '---', 'Terminal', 'Notifications'], footerDividers: 1 },
			withGitHub: { visibleItems: ['Side Panel', '---', 'Terminal', '---', 'GitHub', 'Notifications'], footerDividers: 1 },
			hiddenGitHub: { visibleItems: ['Side Panel', '---', 'Terminal', 'Notifications'], footerDividers: 1 },
			withoutNotifications: { visibleItems: ['Side Panel', '---', 'Terminal', '---', 'GitHub'], footerDividers: 0 },
			onlyNotifications: { visibleItems: ['Notifications'], footerDividers: 0 },
			floating: ['Side Panel', '---', 'Terminal', '---', 'GitHub', '---', 'Notifications'],
			ran: [TOGGLE_NOTIFICATIONS_CENTER],
		});
	});

	test('docked activity bar stays above the chat transcript sticky scroll', () => {
		const { createDocked } = createActivityBar(store, [changes, browser]);
		const docked = createDocked();
		const element = docked.element!;
		// The tree sticky-scroll surface that pins a scrolled chat request to the top of the transcript.
		const scrollable = append(append(element.parentElement!, $('.monaco-list')), $('.monaco-scrollable-element'));
		append(append(scrollable, $('.monaco-tree-sticky-container')), $('.sticky-row')).style.cssText = 'height: 300px; background: black;';
		docked.layout(0, 400);
		docked.setActive(true);

		const bounds = element.getBoundingClientRect();
		const topmost = mainWindow.document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);

		assert.deepStrictEqual(!!topmost && element.contains(topmost), true);
	});

	test('uses a slim shell with minimum-size buttons in a column of its own at the right edge, with an equal 2px gap on either side, the chat to its left', () => {
		const { createDocked } = createActivityBar(store, [changes, browser]);
		const docked = createDocked();
		docked.layout(0, 400);
		docked.setActive(true);
		const element = docked.element!;
		const host = element.parentElement!;
		// As the hosts lay it out: to the left of the column they keep.
		const chat = append(host, $('.chat-view.sessions-chat'));
		chat.style.cssText = `position: absolute; top: 0; left: 0; height: 100%; width: calc(100% - ${docked.reservedWidth.get()}px);`;
		const bounds = element.getBoundingClientRect();
		const button = element.querySelector<HTMLElement>('.action-label')!.getBoundingClientRect();
		const hostBounds = host.getBoundingClientRect();
		const chatBounds = chat.getBoundingClientRect();

		assert.deepStrictEqual({
			activityBarWidth: bounds.width,
			buttonSize: [button.width, button.height],
			column: docked.reservedWidth.get(),
			gaps: { chat: bounds.left - chatBounds.right, edge: hostBounds.right - bounds.right },
		}, {
			activityBarWidth: 30,
			buttonSize: [24, 24],
			column: SESSION_ACTIVITY_BAR_COLUMN_WIDTH,
			gaps: { chat: 2, edge: 2 },
		});
	});

	test('docked activity bar is only created in the desktop layout', () => {
		const { createDocked, setLayout } = createActivityBar(store, [changes]);
		const desktopActivityBar = createDocked();
		const desktop = { created: !!desktopActivityBar.element, reservedWidth: desktopActivityBar.reservedWidth.get() };
		setLayout(AgentWorkbenchLayout.Mobile);
		const mobileActivityBar = createDocked();
		const mobile = { created: !!mobileActivityBar.element, reservedWidth: mobileActivityBar.reservedWidth.get() };

		assert.deepStrictEqual({ desktop, mobile }, {
			desktop: { created: true, reservedWidth: SESSION_ACTIVITY_BAR_COLUMN_WIDTH },
			mobile: { created: false, reservedWidth: 0 },
		});
	});

	test('reserves room beside the chat whether or not the view is active, unless disabled or in the phone layout', () => {
		const { createDocked, setEnabled, root, layoutMainContainer } = createActivityBar(store, [changes]);
		const docked = createDocked();
		const reserved = () => docked.reservedWidth.get();

		const inactive = reserved();
		docked.setActive(true);
		const active = reserved();
		setEnabled(false);
		const disabled = reserved();
		setEnabled(true);
		root.classList.add('phone-layout');
		layoutMainContainer();
		const phoneLayout = reserved();

		assert.deepStrictEqual({ inactive, active, disabled, phoneLayout }, {
			inactive: SESSION_ACTIVITY_BAR_COLUMN_WIDTH,
			active: SESSION_ACTIVITY_BAR_COLUMN_WIDTH,
			disabled: 0,
			phoneLayout: 0,
		});
	});

	test('shows in a host outside the chat while the host is active, level with its top, which then keeps the column for it, also while the chat is hidden, and beside the chat again otherwise', () => {
		const { createDocked, root } = createActivityBar(store, [changes]);
		const hostElement = append(root, $('.external-host'));
		const active = observableValue('active', false);
		const occupied: boolean[] = [];
		store.add(registerSessionActivityBarExternalHost(root, { element: hostElement, active, setOccupied: (_occupant, value) => occupied.push(value) }));
		const docked = createDocked();
		const element = docked.element!;
		const state = () => ({ inHost: hostElement.contains(element), shown: !element.classList.contains('inactive'), reserved: docked.reservedWidth.get() });

		docked.layout(40, 400);
		docked.setActive(true);
		const besideChat = state();
		active.set(true, undefined);
		const hosted = { ...state(), top: element.style.top };
		docked.setActive(true, true);
		const chatHidden = state();
		active.set(false, undefined);
		const hostInactiveChatHidden = state();
		docked.setActive(true);
		const back = state();

		assert.deepStrictEqual({ besideChat, hosted, chatHidden, hostInactiveChatHidden, back, occupied: occupied.at(-1) }, {
			besideChat: { inHost: false, shown: true, reserved: SESSION_ACTIVITY_BAR_COLUMN_WIDTH },
			hosted: { inHost: true, shown: true, reserved: 0, top: '0px' },
			chatHidden: { inHost: true, shown: true, reserved: 0 },
			hostInactiveChatHidden: { inHost: false, shown: false, reserved: SESSION_ACTIVITY_BAR_COLUMN_WIDTH },
			back: { inHost: false, shown: true, reserved: SESSION_ACTIVITY_BAR_COLUMN_WIDTH },
			occupied: false,
		});
	});

	test('stays beside the chat while its host is turned off, as when the fixed column setting is off, and offers itself to the host whether it is on or off', () => {
		const { createDocked, root } = createActivityBar(store, [changes]);
		const hostElement = append(root, $('.external-host'));
		const active = observableValue('active', true);
		const enabled = observableValue('enabled', false);
		let offers = 0;
		store.add(registerSessionActivityBarExternalHost(root, { element: hostElement, active, enabled, offer: () => offers++, setOccupied: () => { } }));
		const docked = createDocked();
		const element = docked.element!;
		const state = () => ({ inHost: hostElement.contains(element), shown: !element.classList.contains('inactive'), reserved: docked.reservedWidth.get(), offered: offers > 0 });

		docked.layout(40, 400);
		const inactiveChat = state();
		docked.setActive(true);
		const off = state();
		offers = 0;
		enabled.set(true, undefined);
		const on = state();
		offers = 0;
		active.set(false, undefined);
		const hostInactive = state();

		assert.deepStrictEqual({ inactiveChat, off, on, hostInactive }, {
			inactiveChat: { inHost: false, shown: false, reserved: SESSION_ACTIVITY_BAR_COLUMN_WIDTH, offered: false },
			off: { inHost: false, shown: true, reserved: SESSION_ACTIVITY_BAR_COLUMN_WIDTH, offered: true },
			on: { inHost: true, shown: true, reserved: 0, offered: true },
			hostInactive: { inHost: false, shown: true, reserved: SESSION_ACTIVITY_BAR_COLUMN_WIDTH, offered: false },
		});
	});

	test('in the main window\'s column, fills the column from top to bottom after the gap between cards, with entries the size of the Modern UI workbench activity bar\'s at the normal size, and offers the context menu anywhere', () => {
		const { createDocked, root, contextMenus, setSize } = createActivityBar(store, [changes, browser]);
		setSize(MenuActivityBarSize.Normal);
		const hostElement = append(root, $('.session-activity-bar-column.session-activity-bar-host'));
		// As the workbench sizes the column: the gap between cards, then the bar.
		hostElement.style.cssText = `--agents-floating-panel-gap: 8px; --vscode-spacing-size80: 8px; --vscode-strokeThickness: 1px; position: relative; width: ${8 + MenuActivityBar.getWidth(false)}px; height: 200px;`;
		store.add(registerSessionActivityBarExternalHost(root, { element: hostElement, active: observableValue('active', true), fullSize: true, setOccupied: () => { } }));
		const docked = createDocked();
		docked.layout(40, 400);
		docked.setActive(true);
		const element = docked.element!;
		const bounds = element.getBoundingClientRect();
		const hostBounds = hostElement.getBoundingClientRect();
		const nearBottom = mainWindow.document.elementFromPoint(bounds.left + bounds.width / 2, bounds.bottom - 10)!;
		nearBottom.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }));

		assert.deepStrictEqual({
			fills: [bounds.top, bounds.bottom, bounds.left, bounds.right].map(Math.round),
			entry: (({ width, height }) => [width, height])(element.querySelector<HTMLElement>('.action-label:not(.separator)')!.getBoundingClientRect()),
			iconSize: mainWindow.getComputedStyle(element.querySelector<HTMLElement>('.action-label:not(.separator)')!).fontSize,
			bottomIsStrip: element.contains(nearBottom),
			menus: contextMenus,
		}, {
			fills: [hostBounds.top, hostBounds.bottom, hostBounds.left + 8, hostBounds.right].map(Math.round),
			entry: [36, 36],
			iconSize: '24px',
			bottomIsStrip: true,
			menus: ['SessionActivityBarContext'],
		});
	});

	test('in the main window\'s column, takes the size chosen for it, and beside a chat is always compact', () => {
		const { createDocked, root, setSize } = createActivityBar(store, [changes, browser]);
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		const hostElement = append(root, $('.session-activity-bar-column.session-activity-bar-host'));
		const inColumn = observableValue('inColumn', true);
		store.add(registerSessionActivityBarExternalHost(root, { element: hostElement, active: inColumn, fullSize: true, setOccupied: () => { } }));
		const docked = createDocked();
		docked.layout(0, 400);
		docked.setActive(true);
		const element = docked.element!;
		const state = () => {
			const [first, second] = [...element.querySelectorAll<HTMLElement>('.action-label:not(.separator)')].map(entry => entry.getBoundingClientRect());
			return { compact: element.classList.contains('size-compact'), floating: element.classList.contains('floating'), gap: second.top - first.bottom };
		};

		const initial = state();
		setSize(MenuActivityBarSize.Normal);
		const normalSize = state();
		inColumn.set(false, undefined);
		const besideChat = state();
		inColumn.set(true, undefined);
		const backInColumn = state();
		setSize(MenuActivityBarSize.Compact);
		const compact = state();
		root.classList.add('modern-ui-compact');
		const compactDensity = state();

		assert.deepStrictEqual({ initial, normalSize, besideChat, backInColumn, compact, compactDensity }, {
			initial: { compact: true, floating: false, gap: 4 },
			normalSize: { compact: false, floating: false, gap: 8 },
			besideChat: { compact: true, floating: true, gap: 0 },
			backInColumn: { compact: false, floating: false, gap: 8 },
			compact: { compact: true, floating: false, gap: 4 },
			compactDensity: { compact: true, floating: false, gap: 4 },
		});
	});

	test('aligns the docked strip with inset frames without horizontal movement and defaults to transparent customizable chrome', () => {
		const { createDocked, root } = createActivityBar(store, [changes, browser]);
		root.classList.add('agent-sessions-workbench', 'modern-ui-tabs');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-agentsWindow-panels-spacing', '4px');
		root.style.setProperty('--vscode-modernActivityBar-border', 'red');
		root.style.setProperty('--vscode-modernActivityBar-background', 'red');
		const hostElement = append(root, $('.session-activity-bar-column.session-activity-bar-host'));
		hostElement.style.cssText = '--vscode-spacing-size60: 6px; --vscode-spacing-size240: 24px; width: 38px; height: 200px;';
		store.add(registerSessionActivityBarExternalHost(root, { element: hostElement, active: observableValue('active', true), fullSize: true, setOccupied: () => { } }));
		const docked = createDocked();
		docked.layout(40, 400);
		docked.setActive(true);
		const element = docked.element!;
		const geometry = () => {
			const bounds = element.getBoundingClientRect();
			const hostBounds = hostElement.getBoundingClientRect();
			return {
				insets: [bounds.top - hostBounds.top, hostBounds.bottom - bounds.bottom, hostBounds.right - bounds.right],
				border: mainWindow.getComputedStyle(element).borderRightColor,
				background: mainWindow.getComputedStyle(element).backgroundColor,
			};
		};
		const open = geometry();
		root.classList.add('noeditorpane');
		const closed = geometry();
		root.classList.remove('noeditorpane');
		const reopened = geometry();
		root.classList.add('modern-ui-compact', 'hc-black');
		const compact = geometry();
		root.classList.remove('modern-ui-compact', 'hc-black');
		root.classList.add('hc-light');
		const highContrastLight = geometry();
		root.classList.remove('modern-ui-tabs');
		const legacy = geometry();
		root.style.setProperty('--vscode-agentsActivityBar-background', '#123456');
		root.style.setProperty('--vscode-agentsActivityBar-border', '#abcdef');
		const customized = geometry();
		root.style.removeProperty('--vscode-agentsActivityBar-background');
		root.style.removeProperty('--vscode-agentsActivityBar-border');
		const reset = geometry();

		assert.deepStrictEqual({ open, closed, reopened, compact, highContrastLight, legacy, customized, reset }, {
			open: { insets: [1, 1, 0], border: 'rgba(0, 0, 0, 0)', background: 'rgba(0, 0, 0, 0)' },
			closed: { insets: [1, 1, 0], border: 'rgba(0, 0, 0, 0)', background: 'rgba(0, 0, 0, 0)' },
			reopened: { insets: [1, 1, 0], border: 'rgba(0, 0, 0, 0)', background: 'rgba(0, 0, 0, 0)' },
			compact: { insets: [0, 0, 0], border: 'rgba(0, 0, 0, 0)', background: 'rgba(0, 0, 0, 0)' },
			highContrastLight: { insets: [1, 1, 0], border: 'rgba(0, 0, 0, 0)', background: 'rgba(0, 0, 0, 0)' },
			legacy: { insets: [0, 0, 0], border: 'rgba(0, 0, 0, 0)', background: 'rgba(0, 0, 0, 0)' },
			customized: { insets: [0, 0, 0], border: 'rgb(171, 205, 239)', background: 'rgb(18, 52, 86)' },
			reset: { insets: [0, 0, 0], border: 'rgba(0, 0, 0, 0)', background: 'rgba(0, 0, 0, 0)' },
		});
	});

	test('aligns the first docked control with the connected panel header icons as tab height and layout density change', () => {
		const { createDocked, root } = createActivityBar(store, [changes, browser]);
		root.classList.add('modern-ui-tabs', 'modern-ui-connected-editor-tabs');
		root.style.cssText = '--vscode-spacing-size20: 2px; --vscode-spacing-size40: 4px; --vscode-spacing-size60: 6px; --vscode-spacing-size80: 8px; --vscode-spacing-size200: 20px; --vscode-spacing-size240: 24px; --vscode-strokeThickness: 1px;';
		const editor = append(root, $('.part.editor'));
		editor.style.cssText = 'position: absolute; top: 0; width: 400px;';
		const group = append(append(editor, $('.content')), $('.editor-group-container.active'));
		const title = append(group, $('.title.tabs'));
		const row = append(title, $('.tabs-and-actions-container'));
		append(append(row, $('.tabs-container')), $('.tab'));
		const toolbars = append(row, $('.editor-toolbars'));
		const actions = append(toolbars, $('.editor-actions'));
		const actionBar = append(append(actions, $('.monaco-toolbar')), $('.monaco-action-bar'));
		const icon = append(append(append(actionBar, $('ul.actions-container')), $('li.action-item')), $('a.action-label.codicon'));
		const hostElement = append(root, $('.session-activity-bar-column.session-activity-bar-host'));
		hostElement.style.cssText = 'position: absolute; top: 0; width: 34px; height: 200px;';
		store.add(registerSessionActivityBarExternalHost(root, { element: hostElement, active: observableValue('active', true), fullSize: true, setOccupied: () => { } }));
		const docked = createDocked();
		docked.setActive(true);
		docked.layout(0, 200);
		const states = [false, true, false].map(compactDensity => {
			root.classList.toggle('modern-ui-compact', compactDensity);
			return [false, true, false].map(compactTabs => {
				root.classList.toggle('editor-tabs-compact-height', compactTabs);
				title.classList.toggle('compact-height', compactTabs);
				const control = docked.element!.querySelector<HTMLElement>('.action-label')!.getBoundingClientRect();
				const header = icon.getBoundingClientRect();
				return {
					offset: control.top + control.height / 2 - header.top - header.height / 2,
					center: control.top + control.height / 2 - hostElement.getBoundingClientRect().top,
				};
			});
		});

		assert.deepStrictEqual(states, Array.from({ length: 3 }, () => [
			{ offset: 0, center: 15.5 },
			{ offset: 0, center: 13.5 },
			{ offset: 0, center: 15.5 },
		]));
	});

	test('right-clicking an entry or the rest of the strip offers to hide the activity bar and lists the entries to show, the rest of the strip without the actions of an entry', () => {
		const { createDocked, contextMenus, contextMenuActions } = createActivityBar(store, [changes, browser]);
		const docked = createDocked();
		docked.layout(0, 400);
		docked.setActive(true);
		const element = docked.element!;
		const rightClick = (target: HTMLElement) => {
			const event = new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true });
			target.dispatchEvent(event);
			return event.defaultPrevented;
		};

		assert.deepStrictEqual({
			entry: rightClick(element.querySelector<HTMLElement>('.action-label[aria-label^="Browser"]')!),
			strip: rightClick(element),
			menus: contextMenus,
			actions: contextMenuActions,
		}, {
			entry: true,
			strip: true,
			menus: ['SessionActivityBarContext', 'SessionActivityBarContext'],
			actions: [
				['Configure Keybinding (disabled)', 'Hide \'Browser\'', '---', '✓ Changes', '✓ Browser'],
				['✓ Changes', '✓ Browser'],
			],
		});
	});

	test('shows the hover of the next entry instantly once one has shown, like the workbench activity bar', () => {
		const previous = getBaseLayerHoverDelegate();
		const delegates = new Set<IHoverDelegate>();
		setBaseLayerHoverDelegate({ ...previous, setupManagedHover: (delegate, ...args) => { delegates.add(delegate); return previous.setupManagedHover(delegate, ...args); } });
		store.add(toDisposable(() => setBaseLayerHoverDelegate(previous)));
		createActivityBar(store, [changes, browser]);

		// All entries share one delegate.
		assert.strictEqual(delegates.size, 1);
		const [delegate] = delegates;
		const firstDelay = delegate.delay;
		delegate.onDidHideHover?.();

		assert.deepStrictEqual({ firstDelayed: firstDelay !== 0, nextDelay: delegate.delay }, { firstDelayed: true, nextDelay: 0 });
	});

	test('runs an entry when clicked', async () => {
		const { label, ran } = createActivityBar(store, [changes, browser]);

		label('Browser').click();
		await timeout(0);

		assert.deepStrictEqual(ran, ['test.browser']);
	});

	test('shows a checked entry as pressed and hides what it shows when it is clicked or activated by keyboard', async () => {
		const files: ITestEntry = { id: 'test.files', title: 'Files', icon: Codicon.files, group: SessionActivityBarGroup.SidePanel, checked: true };
		const terminal: ITestEntry = { id: 'test.terminal', title: 'Terminal', icon: Codicon.terminal, group: SessionActivityBarGroup.Panel, checked: true };
		// The entries' groups determine what they hide, as registered in the menu.
		for (const entry of [files, terminal]) {
			store.add(MenuRegistry.appendMenuItem(Menus.SessionActivityBar, { command: { id: entry.id, title: entry.title }, group: entry.group }));
		}
		const { label, ran } = createActivityBar(store, [files, { ...browser, group: SessionActivityBarGroup.SidePanel }, terminal]);

		const state = (title: string) => ({ checked: label(title).classList.contains('checked'), pressed: label(title).getAttribute('aria-pressed') });
		const before = { files: state('Files'), browser: state('Browser'), terminal: state('Terminal') };
		for (const title of ['Files', 'Browser', 'Terminal']) {
			label(title).click();
			await timeout(0);
		}
		key(label('Files'), 36, 'Home');
		key(label('Files'), 13, 'Enter');
		// The action bar runs the focused entry when Enter is released.
		label('Files').dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		await timeout(0);

		assert.deepStrictEqual({ before, ran }, {
			before: { files: { checked: true, pressed: 'true' }, browser: { checked: false, pressed: null }, terminal: { checked: true, pressed: 'true' } },
			ran: [TOGGLE_SIDE_PANEL_COMMAND_ID, 'test.browser', TogglePanelAction.ID, TOGGLE_SIDE_PANEL_COMMAND_ID],
		});
	});

	test('shows a checked Canvas submenu as pressed', () => {
		const createCanvas = (checked: boolean): ITestEntry => ({
			...canvas,
			checked,
		});
		const inactive = createActivityBar(store, [createCanvas(false)]);
		const active = createActivityBar(store, [createCanvas(true)]);
		const state = (entry: ReturnType<typeof createActivityBar>) => {
			const element = entry.label('Canvas');
			return { checked: element.classList.contains('checked'), pressed: element.getAttribute('aria-pressed') };
		};

		assert.deepStrictEqual({ inactive: state(inactive), active: state(active) }, {
			inactive: { checked: false, pressed: 'false' },
			active: { checked: true, pressed: 'true' },
		});
	});

	test('in a window with layout modes, such as a chat window, a checked entry hides the editor parts of that window, and the entries of the panel\'s group toggle themselves: never the side panel or the panel of the main window', async () => {
		const files: ITestEntry = { id: 'test.files', title: 'Files', icon: Codicon.files, group: SessionActivityBarGroup.SidePanel, checked: true };
		const terminal: ITestEntry = { id: 'test.terminal', title: 'Terminal', icon: Codicon.terminal, group: SessionActivityBarGroup.Panel, checked: true };
		for (const entry of [files, terminal]) {
			store.add(MenuRegistry.appendMenuItem(Menus.SessionActivityBar, { command: { id: entry.id, title: entry.title }, group: entry.group }));
		}
		const { label, ran, contextKeyService } = createActivityBar(store, [files, terminal]);
		LayoutModeContext.bindTo(contextKeyService).set('sideBySide');

		for (const title of ['Files', 'Terminal']) {
			label(title).click();
			await timeout(0);
		}

		assert.deepStrictEqual(ran, ['workbench.action.chatWindow.toggleEditor', 'test.terminal']);
	});

	test('the entries run with the window they are in, which the window that has focus may not be yet: a chat window, or the main window, such as while a chat window has focus', async () => {
		const files: ITestEntry = { id: 'test.files', title: 'Files', icon: Codicon.files, group: SessionActivityBarGroup.SidePanel, checked: true };
		const terminal: ITestEntry = { id: 'test.terminal', title: 'Terminal', icon: Codicon.terminal, group: SessionActivityBarGroup.Panel };
		for (const entry of [files, terminal]) {
			store.add(MenuRegistry.appendMenuItem(Menus.SessionActivityBar, { command: { id: entry.id, title: entry.title }, group: entry.group }));
		}
		const { label, ranWith, contextKeyService } = createActivityBar(store, [files, terminal]);

		label('Terminal').click();
		await timeout(0);
		LayoutModeContext.bindTo(contextKeyService).set('sideBySide');
		for (const title of ['Terminal', 'Files']) {
			label(title).click();
			await timeout(0);
		}

		const context: IWindowCommandContext = { windowId: mainWindow.vscodeWindowId };
		assert.deepStrictEqual(ranWith, [
			{ id: 'test.terminal', args: [context] },
			{ id: 'test.terminal', args: [context] },
			{ id: 'workbench.action.chatWindow.toggleEditor', args: [context] },
		]);
	});

	test('opens the Canvas submenu to the left on hover, click, and keyboard, and runs its items', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { label, ran, contextViewService } = createActivityBar(store, [browser, canvas]);
		const canvasLabel = label('Canvas');
		const state = () => ({ shown: contextViewService.openSubmenu, expanded: canvasLabel.getAttribute('aria-expanded'), highlighted: canvasLabel.classList.contains('submenu-open') });

		canvasLabel.dispatchEvent(new MouseEvent('mouseenter'));
		await timeout(300);
		const afterHover = state();
		const preferredSide = contextViewService.delegate?.anchorAlignment === AnchorAlignment.RIGHT ? 'left' : 'right';
		contextViewService.hideContextView();

		canvasLabel.click();
		const afterClick = state();

		key(getActiveElement()!, 39, 'ArrowRight');
		const afterRightArrow = { ...state(), anchorFocused: getActiveElement() === canvasLabel };

		key(canvasLabel, 37, 'ArrowLeft');
		const afterLeftArrow = state();

		key(getActiveElement()!, 13, 'Enter');
		await timeout(0);
		const afterRun = { ...state(), ran };

		assert.deepStrictEqual({ afterHover, preferredSide, afterClick, afterRightArrow, afterLeftArrow, afterRun }, {
			afterHover: { shown: { items: ['Kusto'], focused: false }, expanded: 'true', highlighted: true },
			preferredSide: 'left',
			afterClick: { shown: { items: ['Kusto'], focused: true }, expanded: 'true', highlighted: true },
			afterRightArrow: { shown: undefined, expanded: 'false', highlighted: false, anchorFocused: true },
			afterLeftArrow: { shown: { items: ['Kusto'], focused: true }, expanded: 'true', highlighted: true },
			afterRun: { shown: undefined, expanded: 'false', highlighted: false, ran: ['test.canvas.kusto'] },
		});
	}));

	test('does not show the Canvas entry\'s hover over its submenu, nor after the pointer leaves, and shows it again after the submenu closes', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { root, label } = createActivityBar(store, [browser, canvas], { realHovers: true });
		const hover = () => [...root.querySelectorAll('.monaco-hover')].map(element => element.textContent?.trim());
		const enter = (target: HTMLElement) => {
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			target.dispatchEvent(new MouseEvent('mouseenter'));
		};
		const leave = (target: HTMLElement) => {
			target.dispatchEvent(new MouseEvent('mouseleave'));
			target.parentElement!.dispatchEvent(new MouseEvent('mouseleave'));
		};
		const browserLabel = label('Browser');
		const canvasLabel = label('Canvas');

		enter(canvasLabel);
		await timeout(1000);
		const hoveredUntilSubmenuOpens = { submenu: canvasLabel.getAttribute('aria-expanded'), hover: hover() };
		leave(canvasLabel);
		await timeout(1000);
		const afterLeaving = { submenu: canvasLabel.getAttribute('aria-expanded'), hover: hover() };

		enter(browserLabel);
		await timeout(1000);
		const browserHover = hover();
		leave(browserLabel);
		enter(canvasLabel);
		await timeout(0);
		const instantHoverAfterSubmenuClosed = hover();
		await timeout(300);
		const instantHoverOnceSubmenuOpens = { submenu: canvasLabel.getAttribute('aria-expanded'), hover: hover() };

		assert.deepStrictEqual({ hoveredUntilSubmenuOpens, afterLeaving, browserHover, instantHoverAfterSubmenuClosed, instantHoverOnceSubmenuOpens }, {
			hoveredUntilSubmenuOpens: { submenu: 'true', hover: [] },
			afterLeaving: { submenu: 'false', hover: [] },
			browserHover: ['Browser'],
			instantHoverAfterSubmenuClosed: ['Canvas'],
			instantHoverOnceSubmenuOpens: { submenu: 'true', hover: [] },
		});
	}));
});
