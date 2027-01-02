/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getWindow, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { OverlayLayoutElement } from '../../../../../base/browser/overlayLayoutElement.js';
import { ActionBar, ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { CenteredViewLayout } from '../../../../../base/browser/ui/centered/centeredViewLayout.js';
import { HorizontalDirection, Menu, unthemedMenuStyles, VerticalDirection } from '../../../../../base/browser/ui/menu/menu.js';
import { MenuBar } from '../../../../../base/browser/ui/menu/menubar.js';
import { Orientation } from '../../../../../base/browser/ui/sash/sash.js';
import { DEFAULT_PANE_HEADER_SIZE, Pane, setGlobalPaneHeaderSize } from '../../../../../base/browser/ui/splitview/paneview.js';
import { DEFAULT_SCROLLBAR_SIZE, ScrollableElement, setGlobalDefaultScrollbarSize } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Action, Separator } from '../../../../../base/common/actions.js';
import { Color } from '../../../../../base/common/color.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { combinedDisposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ConfigurationTarget, IConfigurationOverrides, IConfigurationService, IConfigurationUpdateOverrides } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpression, ContextKeyValue } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { activeContrastBorder, editorBackground, Extensions as ColorRegistryExtensions, IColorRegistry, listHoverBackground, listHoverForeground, listInactiveSelectionBackground, listInactiveSelectionForeground, oneOf, opaque, transparent } from '../../../../../platform/theme/common/colorRegistry.js';
import { foreground } from '../../../../../platform/theme/common/colors/baseColors.js';
import { Extensions as ThemeServiceExtensions, IThemingRegistry } from '../../../../../platform/theme/common/themeService.js';
import { EDITOR_BORDER, EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND, EDITOR_GROUP_HEADER_TABS_BACKGROUND, MODERN_ACTIVITY_BAR_BACKGROUND, MODERN_ACTIVITY_BAR_BORDER, MODERN_ACTIVITY_BAR_INACTIVE_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND, MODERN_ACTIVITY_BAR_ITEM_HOVER_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_HOVER_FOREGROUND, MODERN_EDITOR_TAB_ACTIVE_ACTION_BACKGROUND, MODERN_EDITOR_TAB_ACTIVE_BACKGROUND, MODERN_EDITOR_TAB_ACTIVE_FOREGROUND, MODERN_EDITOR_TAB_ACTIVE_HOVER_ACTION_BACKGROUND, MODERN_EDITOR_TAB_ACTIVE_HOVER_BACKGROUND, MODERN_EDITOR_TAB_HOVER_ACTION_BACKGROUND, MODERN_EDITOR_TAB_HOVER_BACKGROUND, MODERN_EDITOR_TAB_HOVER_FOREGROUND, MODERN_EDITOR_TAB_INACTIVE_BACKGROUND, MODERN_EDITOR_TAB_SELECTED_ACTION_BACKGROUND, MODERN_PANEL_BORDER, MODERN_SASH_GRIP_FOREGROUND, MODERN_SIDE_BAR_BACKGROUND, MODERN_SIDE_BAR_BORDER, MODERN_SIDE_BAR_FOREGROUND, MODERN_TAB_ACTIVE_BACKGROUND, MODERN_TAB_ACTIVE_FOREGROUND, MODERN_TAB_HOVER_BACKGROUND, MODERN_TAB_HOVER_FOREGROUND, MODERN_UI_INACTIVE_SHELL_BACKGROUND, MODERN_UI_SHELL_BACKGROUND, PANEL_SECTION_BORDER, PANEL_SECTION_HEADER_BORDER, PANEL_TITLE_CONNECTED_TABS_BORDER, SIDE_BAR_SECTION_HEADER_BORDER, SURFACE_BORDER, TAB_ACTIVE_BACKGROUND, TAB_ACTIVE_BORDER, TAB_ACTIVE_BORDER_TOP, TAB_ACTIVE_FOREGROUND, TAB_BORDER, TAB_DIVIDER, TAB_HOVER_BACKGROUND, TAB_HOVER_BORDER, TAB_HOVER_FOREGROUND, TAB_INACTIVE_BACKGROUND, TAB_INACTIVE_FOREGROUND, TAB_LAST_PINNED_BORDER, TAB_SELECTED_BACKGROUND, TAB_UNFOCUSED_ACTIVE_BACKGROUND, TAB_UNFOCUSED_HOVER_BACKGROUND, TAB_UNFOCUSED_INACTIVE_BACKGROUND, TITLE_BAR_ACTIVE_BACKGROUND, TITLE_BAR_INACTIVE_BACKGROUND } from '../../../../common/theme.js';
import { TestEnvironmentService, TestLayoutService, TestLifecycleService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ActivityBarPosition, LayoutSettings, ModernUIDensity, ModernUIEditorTabStyle } from '../../../../services/layout/browser/layoutService.js';
import { TitleBarVisibleContext } from '../../../../common/contextkeys.js';
import { MainStatusbarPart } from '../../../../browser/parts/statusbar/statusbarPart.js';
import { StatusbarAlignment } from '../../../../services/statusbar/browser/statusbar.js';
import { PRESERVE_MERGED_WORKSPACE_NAME_CASE_CLASS, PRESERVE_WORKSPACE_NAME_CASE_CLASS, shouldPreserveWorkspaceNameCase } from '../../../files/browser/views/explorerView.js';
import { URI } from '../../../../../base/common/uri.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { ColorThemeData } from '../../../../services/themes/common/colorThemeData.js';
import { generateColorThemeCSS } from '../../../../services/themes/browser/colorThemeCss.js';
import '../../../../browser/media/style.css';
import '../../../../browser/media/part.css';
import '../../../../browser/media/floatingPanels.css';
import '../../../../../base/browser/ui/menu/menubar.css';
import '../../../../browser/parts/activitybar/media/activityaction.css';
import '../../../../browser/parts/editor/media/multieditortabscontrol.css';
import '../../../../browser/parts/editor/media/modalEditorPart.css';
import '../../../../browser/parts/media/paneCompositePart.css';
import '../../../../browser/parts/sidebar/media/sidebarpart.css';
import '../../../../browser/parts/auxiliarybar/media/auxiliaryBarPart.css';
import '../../../chat/browser/widget/media/chatViewWelcome.css';
import '../../../chat/browser/widget/media/chat.css';
import '../../../chat/browser/widget/input/media/chatInputStack.css';
import '../../../sessions/browser/chat/media/chatView.css';
import '../../browser/media/sidebarColors.css';
import '../../../../browser/parts/statusbar/media/statusbarpart.css';
import '../../../../browser/parts/titlebar/media/menubarControl.css';
import { ModernUIContribution } from '../../browser/modernUI.contribution.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IAuxiliaryWindow, IAuxiliaryWindowService } from '../../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import '../../../../browser/parts/notifications/media/notificationsCenter.css';
import '../../../../browser/parts/notifications/media/notificationsToasts.css';
import { DEFAULT_NOTIFICATION_ROW_HEIGHT, onDidChangeNotificationRowHeight, setNotificationRowHeight } from '../../../../browser/parts/notifications/notificationsViewer.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';

class ModernUITestPane extends Pane {

	constructor() {
		super({ title: 'Test', minimumBodySize: 0, maximumBodySize: 0 });
		this.render();
	}

	protected renderHeader(container: HTMLElement): void { }
	protected renderBody(container: HTMLElement): void { }
	protected layoutBody(height: number, width: number): void { }
}

class ModernUITestLayoutService extends TestLayoutService {

	override mainContainer = document.createElement('div');
	override containers = [this.mainContainer];
	override activeContainer = this.mainContainer;

	readonly onDidAddContainerEmitter = new Emitter<{ container: HTMLElement; disposables: DisposableStore }>();
	override readonly onDidAddContainer = this.onDidAddContainerEmitter.event;
	layoutCount = 0;

	override layout(): void {
		this.layoutCount++;
	}

	addContainer(container: HTMLDivElement, disposables: DisposableStore): void {
		this.containers.push(container);
		this.onDidAddContainerEmitter.fire({ container, disposables });
	}
}

class ModernUITestAuxiliaryWindowService extends mock<IAuxiliaryWindowService>() {

	readonly auxiliaryWindow = new class extends mock<IAuxiliaryWindow>() {
		layoutCount = 0;

		override layout(): void {
			this.layoutCount++;
		}
	};

	override getWindow(): IAuxiliaryWindow {
		return this.auxiliaryWindow;
	}
}

function appendElement(parent: HTMLElement, className: string): HTMLElement {
	const element = document.createElement('div');
	element.className = className;
	parent.appendChild(element);
	return element;
}

/**
 * Returns the corner radii, in pixels, of the clip that an element's `overflow` applies to its content: its padding
 * edge, whose radii are its border radii less its border widths. Returns `undefined` when the element doesn't clip.
 */
function getContentClipRadii(element: HTMLElement): number[] | undefined {
	const style = getWindow(element).getComputedStyle(element);
	if (style.overflow !== 'hidden') {
		return undefined;
	}
	return [
		[style.borderTopLeftRadius, style.borderLeftWidth],
		[style.borderTopRightRadius, style.borderRightWidth],
		[style.borderBottomRightRadius, style.borderRightWidth],
		[style.borderBottomLeftRadius, style.borderLeftWidth],
	].map(([radius, width]) => Math.max(0, parseFloat(radius) - parseFloat(width)));
}

function createEditorTabLabel(parent: HTMLElement, extraClasses?: string): { label: HTMLElement; name: HTMLElement; description: HTMLElement } {
	const label = appendElement(parent, `tab-label monaco-icon-label codicon codicon-settings${extraClasses ? ` ${extraClasses}` : ''}`);
	const labelContainer = appendElement(label, 'monaco-icon-label-container');
	const nameContainer = appendElement(labelContainer, 'monaco-icon-name-container');
	const name = document.createElement('a');
	name.className = 'label-name';
	nameContainer.appendChild(name);
	const descriptionContainer = appendElement(labelContainer, 'monaco-icon-description-container');
	const description = document.createElement('span');
	description.className = 'label-description';
	descriptionContainer.appendChild(description);
	return { label, name, description };
}

function createCompositeAction(root: HTMLElement, titleHeight: number, checked: boolean, icon = false): { actionItem: HTMLElement; actionLabel: HTMLElement; indicator: HTMLElement } {
	root.style.setProperty('--vscode-spacing-size20', '2px');
	root.style.setProperty('--vscode-spacing-size40', '4px');
	root.style.setProperty('--vscode-spacing-size60', '6px');
	root.style.setProperty('--vscode-spacing-size100', '10px');
	root.style.setProperty('--vscode-spacing-size160', '16px');
	root.style.setProperty('--vscode-spacing-size240', '24px');
	root.style.setProperty('--vscode-spacing-size280', '28px');
	root.style.setProperty('--vscode-spacing-size320', '32px');
	root.style.setProperty('--vscode-spacing-size360', '36px');
	root.style.setProperty('--vscode-fontWeight-regular', '400');
	root.style.setProperty('--vscode-fontWeight-semiBold', '600');
	const part = appendElement(root, 'part pane-composite-part');
	const title = appendElement(part, 'title has-composite-bar');
	title.style.height = `${titleHeight}px`;
	const compositeBarContainer = appendElement(title, 'composite-bar-container');
	const compositeBar = appendElement(compositeBarContainer, 'composite-bar');
	const actionBar = appendElement(compositeBar, 'monaco-action-bar');
	const actionsContainer = appendElement(actionBar, 'actions-container');
	const actionItem = appendElement(actionsContainer, `action-item${checked ? ' checked' : ''}${icon ? ' icon' : ''}`);
	actionItem.tabIndex = 0;
	const actionLabel = appendElement(actionItem, 'action-label');
	const indicator = appendElement(actionItem, 'active-item-indicator');
	appendElement(indicator, 'tab-connected-edge');
	appendElement(actionItem, 'tab-divider');
	return { actionItem, actionLabel, indicator };
}

suite('ModernUIContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const colorRegistry = Registry.as<IColorRegistry>(ColorRegistryExtensions.ColorContribution);
	const themingRegistry = Registry.as<IThemingRegistry>(ThemeServiceExtensions.ThemingContribution);

	test('shows layout density options in the Settings menu only when Modern UI is enabled, and while named layouts are enabled only without the layout control in the title bar, whose layouts menu has them', () => {
		const parent = MenuRegistry.getMenuItems(MenuId.GlobalActivity)
			.filter(isISubmenuItem)
			.find(item => (typeof item.title === 'string' ? item.title : item.title.value) === 'Layout Density');
		const options = parent ? MenuRegistry.getMenuItems(parent.submenu).filter(isIMenuItem) : [];
		const context = (modernUI: boolean, density: ModernUIDensity, namedLayouts = false, layoutControl = true, titleBarVisible = true) => ({
			getValue: <T extends ContextKeyValue = ContextKeyValue>(key: string) => (
				key === `config.${LayoutSettings.MODERN_UI}` ? modernUI
					: key === `config.${LayoutSettings.MODERN_UI_DENSITY}` ? density
						: key === `config.${LayoutSettings.NAMED_LAYOUTS}` ? namedLayouts
							: key === `config.${LayoutSettings.LAYOUT_ACTIONS}` ? layoutControl
								: key === TitleBarVisibleContext.key ? titleBarVisible
									: undefined
			) as T,
		});

		assert.deepStrictEqual({
			parent: parent && {
				group: parent.group,
				order: parent.order,
				visibleWhenEnabled: parent.when?.evaluate(context(true, ModernUIDensity.Default)),
				visibleWhenDisabled: parent.when?.evaluate(context(false, ModernUIDensity.Default)),
				visibleWithNamedLayouts: parent.when?.evaluate(context(true, ModernUIDensity.Default, true)),
				visibleWithNamedLayoutsWithoutLayoutControl: parent.when?.evaluate(context(true, ModernUIDensity.Default, true, false)),
				visibleWithNamedLayoutsWithoutTitleBar: parent.when?.evaluate(context(true, ModernUIDensity.Default, true, true, false)),
			},
			options: options.map(item => ({
				title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
				checkedForDefault: getToggledExpression(item.command.toggled)?.evaluate(context(true, ModernUIDensity.Default)),
				checkedForCompact: getToggledExpression(item.command.toggled)?.evaluate(context(true, ModernUIDensity.Compact)),
			})),
		}, {
			parent: {
				group: '2_configuration',
				order: 8,
				visibleWhenEnabled: true,
				visibleWhenDisabled: false,
				visibleWithNamedLayouts: false,
				visibleWithNamedLayoutsWithoutLayoutControl: true,
				visibleWithNamedLayoutsWithoutTitleBar: true,
			},
			options: [
				{ title: 'Default', checkedForDefault: true, checkedForCompact: false },
				{ title: 'Compact', checkedForDefault: false, checkedForCompact: true },
			],
		});
	});

	function getToggledExpression(toggled: ContextKeyExpression | { condition: ContextKeyExpression } | undefined): ContextKeyExpression | undefined {
		return toggled ? (toggled as { condition?: ContextKeyExpression }).condition ?? toggled as ContextKeyExpression : undefined;
	}

	test('updates the layout density from the Settings menu', async () => {
		const updates: { key: string; value: unknown; target: ConfigurationTarget | IConfigurationOverrides | IConfigurationUpdateOverrides | undefined }[] = [];
		const updateComplete = new DeferredPromise<void>();
		const configurationService = new class extends TestConfigurationService {
			override updateValue(key: string, value: unknown, target?: ConfigurationTarget | IConfigurationOverrides | IConfigurationUpdateOverrides): Promise<void> {
				updates.push({ key, value, target });
				return updateComplete.p;
			}
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: false });
		const parent = MenuRegistry.getMenuItems(MenuId.GlobalActivity)
			.filter(isISubmenuItem)
			.find(item => (typeof item.title === 'string' ? item.title : item.title.value) === 'Layout Density');
		assert.ok(parent);
		const compactOption = MenuRegistry.getMenuItems(parent.submenu)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'workbench.action.setLayoutDensity.compact');
		assert.ok(compactOption);
		const command = CommandsRegistry.getCommand(compactOption.command.id);
		assert.ok(command);

		let commandCompleted = false;
		const commandCompletion = Promise.resolve(instantiationService.invokeFunction(accessor => command.handler(accessor))).then(() => commandCompleted = true);
		await Promise.resolve();
		const commandCompletedBeforeUpdate = commandCompleted;
		updateComplete.complete();
		await commandCompletion;

		assert.deepStrictEqual({
			updates,
			commandCompletedBeforeUpdate,
			commandCompleted,
		}, {
			updates: [{
				key: LayoutSettings.MODERN_UI_DENSITY,
				value: ModernUIDensity.Compact,
				target: undefined,
			}],
			commandCompletedBeforeUpdate: false,
			commandCompleted: true,
		});
	});

	test('applies startup density and relayouts when density or enablement changes', async () => {
		const configurationService = new TestConfigurationService({
			[LayoutSettings.MODERN_UI]: true,
			[LayoutSettings.MODERN_UI_DENSITY]: ModernUIDensity.Compact,
			[LayoutSettings.MODERN_UI_UPPERCASE_VIEW_HEADERS]: true,
		});

		store.add(configurationService.onDidChangeConfigurationEmitter);
		const layoutService = new ModernUITestLayoutService();
		store.add(layoutService.onDidAddContainerEmitter);
		const auxiliaryWindowService = new ModernUITestAuxiliaryWindowService();
		store.add(new ModernUIContribution(configurationService, layoutService, auxiliaryWindowService, store.add(new TestLifecycleService())));
		const pane = store.add(new ModernUITestPane());
		const paneView = document.createElement('div');
		paneView.classList.add('monaco-pane-view');
		paneView.appendChild(pane.element);
		layoutService.mainContainer.appendChild(paneView);
		document.body.appendChild(layoutService.mainContainer);
		store.add(toDisposable(() => layoutService.mainContainer.remove()));

		const auxiliaryContainer = document.createElement('div');
		auxiliaryContainer.classList.add('floating-panels');
		auxiliaryContainer.style.cssText = 'position: fixed; left: 10px; top: 10px; width: 400px; height: 200px;';
		document.body.appendChild(auxiliaryContainer);
		store.add(toDisposable(() => auxiliaryContainer.remove()));
		const auxiliaryDisposables = store.add(new DisposableStore());
		layoutService.addContainer(auxiliaryContainer, auxiliaryDisposables);

		const cell = document.createElement('div');
		cell.className = 'split-view-view';
		cell.style.cssText = 'position: relative; width: 100%; height: 100%;';
		auxiliaryContainer.appendChild(cell);
		const part = document.createElement('div');
		part.className = 'part editor floating-editor-outer-right';
		part.style.cssText = 'position: relative; width: calc(100% - 4px); height: 100%; border: 1px solid black;';
		cell.appendChild(part);
		const scrollableContent = document.createElement('div');
		scrollableContent.style.cssText = 'width: 100%; height: 100%;';
		const scrollable = store.add(new ScrollableElement(scrollableContent, { vertical: ScrollbarVisibility.Auto }));
		const scrollableNode = scrollable.getDomNode();
		scrollableNode.style.cssText = 'position: relative; width: 100%; height: 100%; overflow: hidden;';
		part.appendChild(scrollableNode);
		scrollable.setScrollDimensions({ width: 394, height: 198, scrollWidth: 394, scrollHeight: 1000 });
		const edgeX = auxiliaryContainer.getBoundingClientRect().right - 0.5;
		const edgeY = auxiliaryContainer.getBoundingClientRect().top + 20;
		const edgeTarget = document.elementFromPoint(edgeX, edgeY);
		assert.ok(edgeTarget);
		const edgePointerDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: edgeX, clientY: edgeY });
		edgeTarget.dispatchEvent(edgePointerDown);
		edgeTarget.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: edgeX, clientY: edgeY }));

		const startupState = {
			mainEnabled: layoutService.mainContainer.classList.contains('modern-ui'),
			mainCompact: layoutService.mainContainer.classList.contains('modern-ui-compact'),
			mainTabsEnabled: layoutService.mainContainer.classList.contains('modern-ui-tabs'),
			mainNotificationsDialogsEnabled: layoutService.mainContainer.classList.contains('modern-ui-notifications-dialogs'),
			mainUppercaseViewHeaders: layoutService.mainContainer.classList.contains('modern-ui-uppercase-view-headers'),
			auxiliaryEnabled: auxiliaryContainer.classList.contains('modern-ui'),
			auxiliaryCompact: auxiliaryContainer.classList.contains('modern-ui-compact'),
			auxiliaryTabsEnabled: auxiliaryContainer.classList.contains('modern-ui-tabs'),
			auxiliaryNotificationsDialogsEnabled: auxiliaryContainer.classList.contains('modern-ui-notifications-dialogs'),
			auxiliaryUppercaseViewHeaders: auxiliaryContainer.classList.contains('modern-ui-uppercase-view-headers'),
			auxiliaryEdgeScrollbarHandled: edgePointerDown.defaultPrevented,
			paneHeaderSize: pane.minimumSize,
			paneHeaderLineHeight: getWindow(pane.draggableElement!).getComputedStyle(pane.draggableElement!).lineHeight,
			paneHeaderInlineLineHeight: pane.draggableElement!.style.lineHeight,
			layoutCount: layoutService.layoutCount,
			auxiliaryLayoutCount: auxiliaryWindowService.auxiliaryWindow.layoutCount,
		};

		await configurationService.setUserConfiguration(LayoutSettings.MODERN_UI_DENSITY, ModernUIDensity.Default);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === LayoutSettings.MODERN_UI_DENSITY,
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([LayoutSettings.MODERN_UI_DENSITY]),
			change: { keys: [LayoutSettings.MODERN_UI_DENSITY], overrides: [] }
		});
		const defaultDensityState = {
			mainCompact: layoutService.mainContainer.classList.contains('modern-ui-compact'),
			auxiliaryCompact: auxiliaryContainer.classList.contains('modern-ui-compact'),
			paneHeaderSize: pane.minimumSize,
			paneHeaderLineHeight: getWindow(pane.draggableElement!).getComputedStyle(pane.draggableElement!).lineHeight,
			layoutCount: layoutService.layoutCount,
			auxiliaryLayoutCount: auxiliaryWindowService.auxiliaryWindow.layoutCount,
		};

		await configurationService.setUserConfiguration(LayoutSettings.MODERN_UI, false);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === LayoutSettings.MODERN_UI,
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([LayoutSettings.MODERN_UI]),
			change: { keys: [LayoutSettings.MODERN_UI], overrides: [] }
		});

		assert.deepStrictEqual({
			startupState,
			defaultDensityState,
			mainEnabledAfterToggle: layoutService.mainContainer.classList.contains('modern-ui'),
			mainCompactAfterToggle: layoutService.mainContainer.classList.contains('modern-ui-compact'),
			mainTabsEnabledAfterToggle: layoutService.mainContainer.classList.contains('modern-ui-tabs'),
			mainNotificationsDialogsEnabledAfterToggle: layoutService.mainContainer.classList.contains('modern-ui-notifications-dialogs'),
			mainUppercaseViewHeadersAfterToggle: layoutService.mainContainer.classList.contains('modern-ui-uppercase-view-headers'),
			auxiliaryEnabledAfterToggle: auxiliaryContainer.classList.contains('modern-ui'),
			auxiliaryCompactAfterToggle: auxiliaryContainer.classList.contains('modern-ui-compact'),
			auxiliaryTabsEnabledAfterToggle: auxiliaryContainer.classList.contains('modern-ui-tabs'),
			auxiliaryNotificationsDialogsEnabledAfterToggle: auxiliaryContainer.classList.contains('modern-ui-notifications-dialogs'),
			auxiliaryUppercaseViewHeadersAfterToggle: auxiliaryContainer.classList.contains('modern-ui-uppercase-view-headers'),
			paneHeaderSizeAfterToggle: pane.minimumSize,
			paneHeaderLineHeightAfterToggle: getWindow(pane.draggableElement!).getComputedStyle(pane.draggableElement!).lineHeight,
			paneHeaderInlineLineHeightAfterToggle: pane.draggableElement!.style.lineHeight,
			layoutCountAfterToggle: layoutService.layoutCount,
			auxiliaryLayoutCountAfterToggle: auxiliaryWindowService.auxiliaryWindow.layoutCount,
		}, {
			startupState: {
				mainEnabled: true,
				mainCompact: true,
				mainTabsEnabled: true,
				mainNotificationsDialogsEnabled: true,
				mainUppercaseViewHeaders: true,
				auxiliaryEnabled: true,
				auxiliaryCompact: true,
				auxiliaryTabsEnabled: true,
				auxiliaryNotificationsDialogsEnabled: true,
				auxiliaryUppercaseViewHeaders: true,
				auxiliaryEdgeScrollbarHandled: true,
				paneHeaderSize: 28,
				paneHeaderLineHeight: '28px',
				paneHeaderInlineLineHeight: '',
				layoutCount: 0,
				auxiliaryLayoutCount: 0,
			},
			defaultDensityState: {
				mainCompact: false,
				auxiliaryCompact: false,
				paneHeaderSize: 28,
				paneHeaderLineHeight: '28px',
				layoutCount: 1,
				auxiliaryLayoutCount: 1,
			},
			mainEnabledAfterToggle: false,
			mainCompactAfterToggle: false,
			mainTabsEnabledAfterToggle: false,
			mainNotificationsDialogsEnabledAfterToggle: false,
			mainUppercaseViewHeadersAfterToggle: false,
			auxiliaryEnabledAfterToggle: false,
			auxiliaryCompactAfterToggle: false,
			auxiliaryTabsEnabledAfterToggle: false,
			auxiliaryNotificationsDialogsEnabledAfterToggle: false,
			auxiliaryUppercaseViewHeadersAfterToggle: false,
			paneHeaderSizeAfterToggle: 22,
			paneHeaderLineHeightAfterToggle: '22px',
			paneHeaderInlineLineHeightAfterToggle: '',
			layoutCountAfterToggle: 2,
			auxiliaryLayoutCountAfterToggle: 2,
		});
	});

	test('switches connected editor tabs across windows and cleans up on disable and disposal', async () => {
		const configurationService = new TestConfigurationService({
			[LayoutSettings.MODERN_UI]: true,
			[LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE]: ModernUIEditorTabStyle.Connected,
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const layoutService = new ModernUITestLayoutService();
		store.add(layoutService.onDidAddContainerEmitter);
		const auxiliaryWindowService = new ModernUITestAuxiliaryWindowService();
		const contribution = store.add(new ModernUIContribution(configurationService, layoutService, auxiliaryWindowService, store.add(new TestLifecycleService())));
		const auxiliaryContainer = document.createElement('div');
		const getState = () => ({
			connected: layoutService.containers.map(container => container.classList.contains('modern-ui-connected-editor-tabs')),
			modernTabs: layoutService.containers.map(container => container.classList.contains('modern-ui-tabs')),
			layoutCount: layoutService.layoutCount,
			auxiliaryLayoutCount: auxiliaryWindowService.auxiliaryWindow.layoutCount,
		});
		const update = async (key: string, value: boolean | ModernUIEditorTabStyle) => {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: setting => setting === key,
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
			});
		};

		const startup = getState();
		layoutService.addContainer(auxiliaryContainer, store.add(new DisposableStore()));
		const auxiliaryStartup = getState();
		await update(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Pill);
		const pill = getState();
		await update(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Connected);
		const connected = getState();
		await update(LayoutSettings.MODERN_UI, false);
		const disabled = getState();
		await update(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Pill);
		const changedWhileDisabled = getState();
		await update(LayoutSettings.MODERN_UI, true);
		const reenabled = getState();
		await update(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Connected);
		contribution.dispose();

		assert.deepStrictEqual({
			startup, auxiliaryStartup, pill, connected, disabled, changedWhileDisabled, reenabled, disposed: getState(),
		}, {
			startup: { connected: [true], modernTabs: [true], layoutCount: 0, auxiliaryLayoutCount: 0 },
			auxiliaryStartup: { connected: [true, true], modernTabs: [true, true], layoutCount: 0, auxiliaryLayoutCount: 0 },
			pill: { connected: [false, false], modernTabs: [true, true], layoutCount: 1, auxiliaryLayoutCount: 1 },
			connected: { connected: [true, true], modernTabs: [true, true], layoutCount: 2, auxiliaryLayoutCount: 2 },
			disabled: { connected: [false, false], modernTabs: [false, false], layoutCount: 3, auxiliaryLayoutCount: 3 },
			changedWhileDisabled: { connected: [false, false], modernTabs: [false, false], layoutCount: 3, auxiliaryLayoutCount: 3 },
			reenabled: { connected: [false, false], modernTabs: [true, true], layoutCount: 4, auxiliaryLayoutCount: 4 },
			disposed: { connected: [false, false], modernTabs: [false, false], layoutCount: 5, auxiliaryLayoutCount: 5 },
		});
	});

	test('marks compact connected editor tabs and relayouts when the editor tab height changes', async () => {
		const configurationService = new TestConfigurationService({
			[LayoutSettings.MODERN_UI]: true,
			[LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE]: ModernUIEditorTabStyle.Connected,
			'window.density.editorTabHeight': 'compact',
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const layoutService = new ModernUITestLayoutService();
		store.add(layoutService.onDidAddContainerEmitter);
		const contribution = store.add(new ModernUIContribution(configurationService, layoutService, new ModernUITestAuxiliaryWindowService(), store.add(new TestLifecycleService())));
		const getState = () => ({
			compactConnected: layoutService.containers.map(container => container.classList.contains('modern-ui-compact-connected-editor-tabs')),
			layoutCount: layoutService.layoutCount,
		});
		const update = async (key: string, value: string) => {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: setting => setting === key,
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
			});
		};

		const startup = getState();
		await update('window.density.editorTabHeight', 'default');
		const defaultHeight = getState();
		await update(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Pill);
		const pill = getState();
		await update('window.density.editorTabHeight', 'compact');
		const compactPill = getState();
		await update(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Connected);
		const compactConnected = getState();
		contribution.dispose();

		assert.deepStrictEqual({
			startup, defaultHeight, pill, compactPill, compactConnected, disposed: getState(),
		}, {
			startup: { compactConnected: [true], layoutCount: 0 },
			defaultHeight: { compactConnected: [false], layoutCount: 1 },
			pill: { compactConnected: [false], layoutCount: 2 },
			compactPill: { compactConnected: [false], layoutCount: 2 },
			compactConnected: { compactConnected: [true], layoutCount: 3 },
			disposed: { compactConnected: [false], layoutCount: 3 },
		});
	});

	test('leaves its classes and sizes in place when disposed as the window closes', () => {
		const configurationService = new TestConfigurationService({
			[LayoutSettings.MODERN_UI]: true,
			[LayoutSettings.MODERN_UI_DENSITY]: ModernUIDensity.Compact,
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const layoutService = new ModernUITestLayoutService();
		store.add(layoutService.onDidAddContainerEmitter);
		const lifecycleService = store.add(new TestLifecycleService());
		const contribution = new ModernUIContribution(configurationService, layoutService, new ModernUITestAuxiliaryWindowService(), lifecycleService);
		// What the contribution leaves behind would otherwise apply to the tests that follow
		store.add(toDisposable(() => {
			setGlobalDefaultScrollbarSize(DEFAULT_SCROLLBAR_SIZE);
			setNotificationRowHeight(DEFAULT_NOTIFICATION_ROW_HEIGHT);
			setGlobalPaneHeaderSize(DEFAULT_PANE_HEADER_SIZE);
		}));
		let notificationRowHeightChanges = 0;
		store.add(onDidChangeNotificationRowHeight(() => notificationRowHeightChanges++));

		lifecycleService.willShutdown = true;
		contribution.dispose();

		assert.deepStrictEqual({
			classes: [...layoutService.mainContainer.classList].filter(className => className.startsWith('modern-ui')),
			notificationRowHeightChanges,
		}, {
			classes: ['modern-ui', 'modern-ui-compact', 'modern-ui-tabs', 'modern-ui-notifications-dialogs'],
			notificationRowHeightChanges: 0,
		});
	});

	test('insets multi diff file rows like Explorer rows in both layout densities', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench';
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const panes = appendElement(root, 'monaco-pane-view');
		const pane = appendElement(panes, 'pane-body explorer-folders-view');
		const explorerRow = appendElement(pane, 'monaco-list-row');
		const files = appendElement(root, 'multi-diff-editor-with-file-list-files');
		const fileRow = appendElement(files, 'monaco-list-row');
		const read = (row: HTMLElement) => {
			const style = getWindow(row).getComputedStyle(row);
			return { left: style.left, right: style.right };
		};
		const state = (classes: string) => {
			root.className = `monaco-workbench ${classes}`;
			return { explorer: read(explorerRow), files: read(fileRow) };
		};
		assert.deepStrictEqual({
			standard: state(''),
			modern: state('modern-ui'),
			compact: state('modern-ui modern-ui-compact'),
		}, {
			standard: {
				explorer: { left: '0px', right: '0px' },
				files: { left: '0px', right: '0px' },
			},
			modern: {
				explorer: { left: '4px', right: '4px' },
				files: { left: '4px', right: '4px' },
			},
			compact: {
				explorer: { left: '2px', right: '2px' },
				files: { left: '2px', right: '2px' },
			},
		});
	});

	test('supports isolated notification and dialog presentation', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-notifications-dialogs';
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size60', '6px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		root.style.setProperty('--vscode-spacing-size360', '36px');
		root.style.setProperty('--vscode-cornerRadius-large', '8px');
		root.style.setProperty('--modern-ui-notifications-inline-inset', '12px');
		root.style.setProperty('--modern-ui-notifications-block-start-inset', '24px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const notificationList = appendElement(root, 'notifications-list-container');
		const notification = appendElement(notificationList, 'notification-list-item');
		const notificationsCenter = appendElement(root, 'notifications-center');
		const centerList = appendElement(notificationsCenter, 'notifications-list-container');
		const centerRow = appendElement(centerList, 'monaco-list-row');
		const topNotificationsCenter = appendElement(root, 'notifications-center top-right');
		const notificationsToasts = appendElement(root, 'notifications-toasts');
		const topNotificationsToasts = appendElement(root, 'notifications-toasts top-right');
		const toastContainer = appendElement(notificationsToasts, 'notification-toast-container');
		const toast = appendElement(toastContainer, 'notification-toast');
		const toastList = appendElement(toast, 'notifications-list-container');
		const toastRow = appendElement(toastList, 'monaco-list-row');
		const lastToastContainer = appendElement(notificationsToasts, 'notification-toast-container');
		const lastToast = appendElement(lastToastContainer, 'notification-toast');
		const dialog = appendElement(root, 'monaco-dialog-box');

		const targetWindow = getWindow(root);
		const notificationStyle = targetWindow.getComputedStyle(notification);
		const notificationsCenterStyle = targetWindow.getComputedStyle(notificationsCenter);
		const centerRowStyle = targetWindow.getComputedStyle(centerRow);
		const topNotificationsCenterStyle = targetWindow.getComputedStyle(topNotificationsCenter);
		const notificationsToastsStyle = targetWindow.getComputedStyle(notificationsToasts);
		const topNotificationsToastsStyle = targetWindow.getComputedStyle(topNotificationsToasts);
		const toastStyle = targetWindow.getComputedStyle(toast);
		const toastRowStyle = targetWindow.getComputedStyle(toastRow);
		const lastToastStyle = targetWindow.getComputedStyle(lastToast);
		const dialogStyle = targetWindow.getComputedStyle(dialog);

		assert.deepStrictEqual({
			notificationPadding: notificationStyle.padding,
			notificationsCenterRight: notificationsCenterStyle.right,
			notificationsCenterBottom: notificationsCenterStyle.bottom,
			notificationsCenterRadius: notificationsCenterStyle.borderRadius,
			centerRowRadius: centerRowStyle.borderRadius,
			topNotificationsCenterTop: topNotificationsCenterStyle.top,
			notificationsToastsRight: notificationsToastsStyle.right,
			notificationsToastsBottom: notificationsToastsStyle.bottom,
			notificationsToastsRadius: notificationsToastsStyle.borderRadius,
			topNotificationsToastsTop: topNotificationsToastsStyle.top,
			toastRadius: toastStyle.borderRadius,
			toastMarginBottom: toastStyle.marginBottom,
			lastToastMarginBottom: lastToastStyle.marginBottom,
			toastRowRadius: toastRowStyle.borderRadius,
			dialogPadding: dialogStyle.padding,
			dialogMinWidth: dialogStyle.minWidth,
		}, {
			notificationPadding: '6px 2px',
			notificationsCenterRight: '12px',
			notificationsCenterBottom: '36px',
			notificationsCenterRadius: '8px',
			centerRowRadius: '0px 0px 8px 8px',
			topNotificationsCenterTop: '24px',
			notificationsToastsRight: '8px',
			notificationsToastsBottom: '32px',
			notificationsToastsRadius: '8px',
			topNotificationsToastsTop: '20px',
			toastRadius: '8px',
			toastMarginBottom: '0px',
			lastToastMarginBottom: '4px',
			toastRowRadius: '8px',
			dialogPadding: '4px',
			dialogMinWidth: '440px',
		});
	});

	test('uses part-specific pane colors and only draws panel header separators in vertical layouts', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui';
		root.style.setProperty('--vscode-sideBar-background', '#FF8888');
		root.style.setProperty('--vscode-sideBarSectionHeader-border', '#FF0000');
		root.style.setProperty('--vscode-panel-background', '#8888FF');
		root.style.setProperty('--vscode-panelSectionHeader-border', '#0000FF');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const sideBarPaneView = appendElement(appendElement(root, 'part sidebar'), 'monaco-pane-view');
		const firstSideBarPane = store.add(new ModernUITestPane());
		appendElement(sideBarPaneView, 'split-view-view').appendChild(firstSideBarPane.element);

		const followingSideBarPane = store.add(new ModernUITestPane());
		appendElement(sideBarPaneView, 'split-view-view').appendChild(followingSideBarPane.element);

		const panel = appendElement(root, 'part panel');
		const verticalPaneView = appendElement(panel, 'monaco-pane-view');
		const firstVerticalPane = store.add(new ModernUITestPane());
		firstVerticalPane.style({
			dropBackground: undefined,
			headerForeground: undefined,
			headerBackground: '#FFFFFF',
			headerBorder: '#00FF00',
			leftBorder: undefined,
		});
		appendElement(verticalPaneView, 'split-view-view').appendChild(firstVerticalPane.element);

		const followingVerticalPane = store.add(new ModernUITestPane());
		followingVerticalPane.style({
			dropBackground: undefined,
			headerForeground: undefined,
			headerBackground: '#FFFFFF',
			headerBorder: '#00FF00',
			leftBorder: undefined,
		});
		appendElement(verticalPaneView, 'split-view-view').appendChild(followingVerticalPane.element);

		const horizontalPaneView = appendElement(panel, 'monaco-pane-view');
		const firstHorizontalPane = store.add(new ModernUITestPane());
		firstHorizontalPane.orientation = Orientation.HORIZONTAL;
		firstHorizontalPane.style({
			dropBackground: undefined,
			headerForeground: undefined,
			headerBackground: undefined,
			headerBorder: undefined,
			leftBorder: '#FF0000',
		});
		appendElement(horizontalPaneView, 'split-view-view').appendChild(firstHorizontalPane.element);

		const followingHorizontalPane = store.add(new ModernUITestPane());
		followingHorizontalPane.orientation = Orientation.HORIZONTAL;
		followingHorizontalPane.style({
			dropBackground: undefined,
			headerForeground: undefined,
			headerBackground: undefined,
			headerBorder: undefined,
			leftBorder: '#FF0000',
		});
		appendElement(horizontalPaneView, 'split-view-view').appendChild(followingHorizontalPane.element);

		const targetWindow = getWindow(root);
		assert.deepStrictEqual({
			sideBarPaneBackground: targetWindow.getComputedStyle(followingSideBarPane.element).backgroundColor,
			sideBarHeaderBackground: targetWindow.getComputedStyle(followingSideBarPane.draggableElement!).backgroundColor,
			sideBarHeaderSeparatorColor: targetWindow.getComputedStyle(followingSideBarPane.draggableElement!, '::before').backgroundColor,
			panelPaneBackground: targetWindow.getComputedStyle(followingVerticalPane.element).backgroundColor,
			panelHeaderBackground: targetWindow.getComputedStyle(followingVerticalPane.draggableElement!).backgroundColor,
			panelHeaderSeparatorColor: targetWindow.getComputedStyle(followingVerticalPane.draggableElement!, '::before').backgroundColor,
			firstVerticalHeaderSeparatorVisible: targetWindow.getComputedStyle(firstVerticalPane.draggableElement!, '::before').display !== 'none',
			followingVerticalHeaderSeparatorVisible: targetWindow.getComputedStyle(followingVerticalPane.draggableElement!, '::before').display !== 'none',
			followingVerticalHeaderBorderTopWidth: targetWindow.getComputedStyle(followingVerticalPane.draggableElement!).borderTopWidth,
			firstHorizontalHeaderSeparatorVisible: targetWindow.getComputedStyle(firstHorizontalPane.draggableElement!, '::before').display !== 'none',
			followingHorizontalHeaderSeparatorVisible: targetWindow.getComputedStyle(followingHorizontalPane.draggableElement!, '::before').display !== 'none',
			followingHorizontalPaneBorderLeftWidth: targetWindow.getComputedStyle(followingHorizontalPane.element).borderLeftWidth,
			followingHorizontalPaneBorderLeftColor: targetWindow.getComputedStyle(followingHorizontalPane.element).borderLeftColor,
		}, {
			sideBarPaneBackground: 'rgb(255, 136, 136)',
			sideBarHeaderBackground: 'rgb(255, 136, 136)',
			sideBarHeaderSeparatorColor: 'rgb(255, 0, 0)',
			panelPaneBackground: 'rgb(136, 136, 255)',
			panelHeaderBackground: 'rgb(136, 136, 255)',
			panelHeaderSeparatorColor: 'rgb(0, 0, 255)',
			firstVerticalHeaderSeparatorVisible: false,
			followingVerticalHeaderSeparatorVisible: true,
			followingVerticalHeaderBorderTopWidth: '0px',
			firstHorizontalHeaderSeparatorVisible: false,
			followingHorizontalHeaderSeparatorVisible: false,
			followingHorizontalPaneBorderLeftWidth: '1px',
			followingHorizontalPaneBorderLeftColor: 'rgb(255, 0, 0)',
		});
	});

	test('falls back to the surface border for pane header separators', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui';
		root.style.setProperty('--vscode-surface-border', '#123456');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const sideBarPaneView = appendElement(appendElement(root, 'part sidebar'), 'monaco-pane-view');
		const firstSideBarPane = store.add(new ModernUITestPane());
		appendElement(sideBarPaneView, 'split-view-view').appendChild(firstSideBarPane.element);
		const followingSideBarPane = store.add(new ModernUITestPane());
		appendElement(sideBarPaneView, 'split-view-view').appendChild(followingSideBarPane.element);

		const panelPaneView = appendElement(appendElement(root, 'part panel'), 'monaco-pane-view');
		const firstPanelPane = store.add(new ModernUITestPane());
		appendElement(panelPaneView, 'split-view-view').appendChild(firstPanelPane.element);
		const followingPanelPane = store.add(new ModernUITestPane());
		appendElement(panelPaneView, 'split-view-view').appendChild(followingPanelPane.element);

		const targetWindow = getWindow(root);
		assert.deepStrictEqual({
			sideBarHeaderSeparatorColor: targetWindow.getComputedStyle(followingSideBarPane.draggableElement!, '::before').backgroundColor,
			panelHeaderSeparatorColor: targetWindow.getComputedStyle(followingPanelPane.draggableElement!, '::before').backgroundColor,
		}, {
			sideBarHeaderSeparatorColor: 'rgb(18, 52, 86)',
			panelHeaderSeparatorColor: 'rgb(18, 52, 86)',
		});
	});

	test('provides opaque default colors for high contrast pane dividers', () => {
		const getDividerState = (theme: ColorThemeData) => {
			const dividerColors = [
				theme.getColor(SIDE_BAR_SECTION_HEADER_BORDER),
				theme.getColor(PANEL_SECTION_HEADER_BORDER),
				theme.getColor(PANEL_SECTION_BORDER),
			];

			return {
				areDefined: dividerColors.map(color => color !== undefined),
				areOpaque: dividerColors.map(color => color?.isOpaque()),
			};
		};

		assert.deepStrictEqual({
			hcDark: getDividerState(ColorThemeData.createUnloadedTheme('hc-black')),
			hcLight: getDividerState(ColorThemeData.createUnloadedTheme('hc-light')),
		}, {
			hcDark: {
				areDefined: [true, true, true],
				areOpaque: [true, true, true],
			},
			hcLight: {
				areDefined: [true, true, true],
				areOpaque: [true, true, true],
			},
		});
	});

	test('respects customized high contrast pane dividers', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui hc-black';
		root.style.setProperty('--vscode-contrastBorder', '#6FC3DF');
		root.style.setProperty('--vscode-sideBarSectionHeader-border', '#6F7783');
		root.style.setProperty('--vscode-panelSectionHeader-border', '#6F7783');
		root.style.setProperty('--vscode-panelSection-border', '#6F7783');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const sideBarPaneView = appendElement(appendElement(root, 'part sidebar'), 'monaco-pane-view');
		const firstSideBarPane = store.add(new ModernUITestPane());
		appendElement(sideBarPaneView, 'split-view-view').appendChild(firstSideBarPane.element);
		const followingSideBarPane = store.add(new ModernUITestPane());
		appendElement(sideBarPaneView, 'split-view-view').appendChild(followingSideBarPane.element);

		const panelPaneView = appendElement(appendElement(root, 'part panel'), 'monaco-pane-view');
		const firstPanelPane = store.add(new ModernUITestPane());
		appendElement(panelPaneView, 'split-view-view').appendChild(firstPanelPane.element);
		const followingPanelPane = store.add(new ModernUITestPane());
		appendElement(panelPaneView, 'split-view-view').appendChild(followingPanelPane.element);

		const horizontalPanelPane = store.add(new ModernUITestPane());
		horizontalPanelPane.orientation = Orientation.HORIZONTAL;
		horizontalPanelPane.style({
			dropBackground: undefined,
			headerForeground: undefined,
			headerBackground: undefined,
			headerBorder: undefined,
			leftBorder: 'var(--vscode-panelSection-border)',
		});
		appendElement(panelPaneView, 'split-view-view').appendChild(horizontalPanelPane.element);

		const targetWindow = getWindow(root);
		const getDividerColors = () => ({
			sideBarHeaderSeparatorColor: targetWindow.getComputedStyle(followingSideBarPane.draggableElement!, '::before').backgroundColor,
			panelHeaderSeparatorColor: targetWindow.getComputedStyle(followingPanelPane.draggableElement!, '::before').backgroundColor,
			horizontalPanelSeparatorColor: targetWindow.getComputedStyle(horizontalPanelPane.element).borderLeftColor,
		});
		const dark = getDividerColors();
		root.classList.replace('hc-black', 'hc-light');
		const light = getDividerColors();
		const expected = {
			sideBarHeaderSeparatorColor: 'rgb(111, 119, 131)',
			panelHeaderSeparatorColor: 'rgb(111, 119, 131)',
			horizontalPanelSeparatorColor: 'rgb(111, 119, 131)',
		};
		assert.deepStrictEqual({ dark, light }, { dark: expected, light: expected });
	});

	test('toggles uppercase view headers without relayout', async () => {
		const configurationService = new TestConfigurationService({
			[LayoutSettings.MODERN_UI]: true,
			[LayoutSettings.MODERN_UI_UPPERCASE_VIEW_HEADERS]: false,
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const layoutService = new ModernUITestLayoutService();
		store.add(layoutService.onDidAddContainerEmitter);
		store.add(new ModernUIContribution(configurationService, layoutService, new ModernUITestAuxiliaryWindowService(), store.add(new TestLifecycleService())));

		layoutService.mainContainer.classList.add('monaco-workbench');
		const paneView = appendElement(layoutService.mainContainer, 'monaco-pane-view');
		const paneHeader = appendElement(appendElement(paneView, 'pane'), 'pane-header');
		const paneTitle = appendElement(paneHeader, 'title');

		const explorerPart = appendElement(layoutService.mainContainer, `part ${PRESERVE_MERGED_WORKSPACE_NAME_CASE_CLASS}`);
		explorerPart.dataset.activeComposite = 'workbench.views.service.sidebar.custom';
		const explorerTitleLabel = appendElement(appendElement(explorerPart, 'title'), 'title-label');
		const explorerTitle = document.createElement('h2');
		explorerTitleLabel.appendChild(explorerTitle);
		const explorerPaneHeader = appendElement(appendElement(appendElement(explorerPart, 'monaco-pane-view'), `pane ${PRESERVE_WORKSPACE_NAME_CASE_CLASS}`), 'pane-header');
		appendElement(explorerPaneHeader, 'icon codicon-explorer-view-icon');
		const explorerPaneTitle = appendElement(explorerPaneHeader, 'title');
		const multiViewPart = appendElement(layoutService.mainContainer, 'part');
		multiViewPart.dataset.activeComposite = 'workbench.views.service.sidebar.multiView';
		const multiViewTitleLabel = appendElement(appendElement(multiViewPart, 'title'), 'title-label');
		const multiViewTitle = document.createElement('h2');
		multiViewTitleLabel.appendChild(multiViewTitle);
		const multiViewExplorerPaneHeader = appendElement(appendElement(appendElement(multiViewPart, 'monaco-pane-view'), `pane ${PRESERVE_WORKSPACE_NAME_CASE_CLASS}`), 'pane-header');
		appendElement(multiViewExplorerPaneHeader, 'icon codicon-explorer-view-icon');
		const multiViewExplorerPaneTitle = appendElement(multiViewExplorerPaneHeader, 'title');
		const extensionsPart = appendElement(layoutService.mainContainer, 'part');
		const extensionsTitleLabel = appendElement(appendElement(extensionsPart, 'title'), 'title-label');
		const extensionsTitle = document.createElement('h2');
		extensionsTitleLabel.appendChild(extensionsTitle);
		const panelTab = createCompositeAction(layoutService.mainContainer, 35, true).actionLabel;

		document.body.appendChild(layoutService.mainContainer);
		store.add(toDisposable(() => layoutService.mainContainer.remove()));
		const targetWindow = getWindow(layoutService.mainContainer);
		const beforeToggle = {
			classApplied: layoutService.mainContainer.classList.contains('modern-ui-uppercase-view-headers'),
			paneTitleTransform: targetWindow.getComputedStyle(paneTitle).textTransform,
			explorerTitleTransform: targetWindow.getComputedStyle(explorerTitle).textTransform,
			explorerPaneTitleTransform: targetWindow.getComputedStyle(explorerPaneTitle).textTransform,
			multiViewTitleTransform: targetWindow.getComputedStyle(multiViewTitle).textTransform,
			multiViewExplorerPaneTitleTransform: targetWindow.getComputedStyle(multiViewExplorerPaneTitle).textTransform,
			extensionsTitleTransform: targetWindow.getComputedStyle(extensionsTitle).textTransform,
			panelTabTransform: targetWindow.getComputedStyle(panelTab).textTransform,
			layoutCount: layoutService.layoutCount,
		};

		await configurationService.setUserConfiguration(LayoutSettings.MODERN_UI_UPPERCASE_VIEW_HEADERS, true);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === LayoutSettings.MODERN_UI_UPPERCASE_VIEW_HEADERS,
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([LayoutSettings.MODERN_UI_UPPERCASE_VIEW_HEADERS]),
			change: { keys: [LayoutSettings.MODERN_UI_UPPERCASE_VIEW_HEADERS], overrides: [] }
		});

		assert.deepStrictEqual({
			beforeToggle,
			classApplied: layoutService.mainContainer.classList.contains('modern-ui-uppercase-view-headers'),
			paneTitleTransform: targetWindow.getComputedStyle(paneTitle).textTransform,
			explorerTitleTransform: targetWindow.getComputedStyle(explorerTitle).textTransform,
			explorerPaneTitleTransform: targetWindow.getComputedStyle(explorerPaneTitle).textTransform,
			multiViewTitleTransform: targetWindow.getComputedStyle(multiViewTitle).textTransform,
			multiViewExplorerPaneTitleTransform: targetWindow.getComputedStyle(multiViewExplorerPaneTitle).textTransform,
			extensionsTitleTransform: targetWindow.getComputedStyle(extensionsTitle).textTransform,
			panelTabTransform: targetWindow.getComputedStyle(panelTab).textTransform,
			layoutCount: layoutService.layoutCount,
		}, {
			beforeToggle: {
				classApplied: false,
				paneTitleTransform: 'capitalize',
				explorerTitleTransform: 'none',
				explorerPaneTitleTransform: 'none',
				multiViewTitleTransform: 'capitalize',
				multiViewExplorerPaneTitleTransform: 'none',
				extensionsTitleTransform: 'capitalize',
				panelTabTransform: 'none',
				layoutCount: 0,
			},
			classApplied: true,
			paneTitleTransform: 'uppercase',
			explorerTitleTransform: 'uppercase',
			explorerPaneTitleTransform: 'uppercase',
			multiViewTitleTransform: 'uppercase',
			multiViewExplorerPaneTitleTransform: 'uppercase',
			extensionsTitleTransform: 'uppercase',
			panelTabTransform: 'uppercase',
			layoutCount: 0,
		});
	});

	test('Explorer title casing follows the workspace name decision', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui';

		function createExplorerTitles(workbenchState: WorkbenchState, configuration: URI | null) {
			const preserveCase = shouldPreserveWorkspaceNameCase(workbenchState, testIWorkspace({ id: 'test', folders: [], configuration }), TestEnvironmentService);
			const part = appendElement(root, preserveCase ? `part ${PRESERVE_MERGED_WORKSPACE_NAME_CASE_CLASS}` : 'part');
			const mergedTitle = document.createElement('h2');
			appendElement(appendElement(part, 'title'), 'title-label').appendChild(mergedTitle);
			const paneHeader = appendElement(appendElement(appendElement(part, 'monaco-pane-view'), preserveCase ? `pane ${PRESERVE_WORKSPACE_NAME_CASE_CLASS}` : 'pane'), 'pane-header');
			appendElement(paneHeader, 'icon codicon-explorer-view-icon');
			const paneTitle = appendElement(paneHeader, 'title');
			return { mergedTitle, paneTitle };
		}

		const untitled = createExplorerTitles(WorkbenchState.WORKSPACE, joinPath(TestEnvironmentService.untitledWorkspacesHome, '1234', 'workspace.json'));
		const named = createExplorerTitles(WorkbenchState.WORKSPACE, URI.file('/some/path/myWorkspace.code-workspace'));
		const folder = createExplorerTitles(WorkbenchState.FOLDER, null);

		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const targetWindow = getWindow(root);
		const transforms = () => ({
			untitledMerged: targetWindow.getComputedStyle(untitled.mergedTitle).textTransform,
			untitledPane: targetWindow.getComputedStyle(untitled.paneTitle).textTransform,
			namedMerged: targetWindow.getComputedStyle(named.mergedTitle).textTransform,
			namedPane: targetWindow.getComputedStyle(named.paneTitle).textTransform,
			folderMerged: targetWindow.getComputedStyle(folder.mergedTitle).textTransform,
			folderPane: targetWindow.getComputedStyle(folder.paneTitle).textTransform,
		});

		const defaultTransforms = transforms();
		root.classList.add('modern-ui-uppercase-view-headers');

		assert.deepStrictEqual({
			defaultTransforms,
			uppercaseTransforms: transforms(),
		}, {
			defaultTransforms: {
				untitledMerged: 'capitalize',
				untitledPane: 'capitalize',
				namedMerged: 'none',
				namedPane: 'none',
				folderMerged: 'none',
				folderPane: 'none',
			},
			uppercaseTransforms: {
				untitledMerged: 'uppercase',
				untitledPane: 'uppercase',
				namedMerged: 'uppercase',
				namedPane: 'uppercase',
				folderMerged: 'uppercase',
				folderPane: 'uppercase',
			},
		});
	});

	test('pane composite actions fill regular and Agents headers', () => {
		const regularRoot = document.createElement('div');
		regularRoot.className = 'monaco-workbench modern-ui modern-ui-tabs';
		document.body.appendChild(regularRoot);
		store.add(toDisposable(() => regularRoot.remove()));
		// Taller container than the fixed 32px Modern UI height, so the fixed height is verified rather than a 100% fallback.
		const regular = createCompositeAction(regularRoot, 40, true);
		const regularIcon = createCompositeAction(regularRoot, 40, true, true);
		const regularIconBadge = appendElement(regularIcon.actionItem, 'badge compact');
		const regularIconBadgeContent = appendElement(regularIconBadge, 'badge-content');
		regularIcon.actionItem.insertBefore(regularIconBadge, regularIcon.indicator);

		const agentsRoot = document.createElement('div');
		agentsRoot.className = 'monaco-workbench modern-ui-tabs';
		document.body.appendChild(agentsRoot);
		store.add(toDisposable(() => agentsRoot.remove()));
		const agents = createCompositeAction(agentsRoot, 35, false);
		const agentsIcon = createCompositeAction(agentsRoot, 35, true, true);
		const agentsIconBadge = appendElement(agentsIcon.actionItem, 'badge compact');
		const agentsIconBadgeContent = appendElement(agentsIconBadge, 'badge-content');
		agentsIcon.actionItem.insertBefore(agentsIconBadge, agentsIcon.indicator);

		const targetWindow = getWindow(agents.actionItem);
		const agentsIconTargetBounds = agentsIcon.actionItem.getBoundingClientRect();
		const agentsIconIndicatorBounds = agentsIcon.indicator.getBoundingClientRect();
		assert.deepStrictEqual({
			regularTargetHeight: targetWindow.getComputedStyle(regular.actionItem).height,
			regularIndicatorHeight: targetWindow.getComputedStyle(regular.indicator).height,
			regularIconBadgeTop: targetWindow.getComputedStyle(regularIconBadgeContent).top,
			regularIconBadgeRight: targetWindow.getComputedStyle(regularIconBadgeContent).right,
			agentsTargetHeight: targetWindow.getComputedStyle(agents.actionItem).height,
			agentsIndicatorHeight: targetWindow.getComputedStyle(agents.indicator).height,
			agentsIconTargetHeight: targetWindow.getComputedStyle(agentsIcon.actionItem).height,
			agentsIconIndicatorHeight: targetWindow.getComputedStyle(agentsIcon.indicator).height,
			agentsIconIndicatorTopInset: agentsIconIndicatorBounds.top - agentsIconTargetBounds.top,
			agentsIconIndicatorBottomInset: agentsIconTargetBounds.bottom - agentsIconIndicatorBounds.bottom,
			agentsIconBadgeTop: targetWindow.getComputedStyle(agentsIconBadgeContent).top,
			agentsIconBadgeRight: targetWindow.getComputedStyle(agentsIconBadgeContent).right,
		}, {
			regularTargetHeight: '32px',
			regularIndicatorHeight: '24px',
			regularIconBadgeTop: '13px',
			regularIconBadgeRight: '2px',
			agentsTargetHeight: '35px',
			agentsIndicatorHeight: '24px',
			agentsIconTargetHeight: '35px',
			agentsIconIndicatorHeight: '24px',
			agentsIconIndicatorTopInset: 5.5,
			agentsIconIndicatorBottomInset: 5.5,
			agentsIconBadgeTop: '13px',
			agentsIconBadgeRight: '2px',
		});
	});

	test('panel title tabs drop the classic 1px title border so the 32px pills center in the 32px bar', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const { actionItem } = createCompositeAction(root, 32, true);
		actionItem.closest('.part')?.classList.add('panel', 'basepanel', 'bottom');
		actionItem.closest('.title')?.classList.add('composite', 'has-composite-bar');

		const title = actionItem.closest('.title')!;
		const classicBorder = document.createElement('style');
		classicBorder.textContent = '.monaco-workbench .part.panel.bottom .composite.title { border-top: 1px solid; }';
		root.prepend(classicBorder);
		const targetWindow = getWindow(title);
		// Assert only what this fix owns; other layout values would be brittle.
		assert.deepStrictEqual({
			titleBorderTopWidth: targetWindow.getComputedStyle(title).borderTopWidth,
			titleBorderTopStyle: targetWindow.getComputedStyle(title).borderTopStyle,
			actionItemBorderTop: targetWindow.getComputedStyle(actionItem).borderTopWidth,
		}, {
			titleBorderTopWidth: '0px',
			titleBorderTopStyle: 'none',
			actionItemBorderTop: '4px',
		});
	});

	test('pane composite actions use regular label weight', () => {
		const regularRoot = document.createElement('div');
		regularRoot.className = 'monaco-workbench modern-ui modern-ui-tabs';
		document.body.appendChild(regularRoot);
		store.add(toDisposable(() => regularRoot.remove()));
		const regular = createCompositeAction(regularRoot, 40, true);
		const auxiliary = createCompositeAction(regularRoot, 40, true);
		auxiliary.actionItem.closest('.part')?.classList.add('auxiliarybar');

		const agentsRoot = document.createElement('div');
		agentsRoot.className = 'monaco-workbench modern-ui-tabs';
		document.body.appendChild(agentsRoot);
		store.add(toDisposable(() => agentsRoot.remove()));
		const agents = createCompositeAction(agentsRoot, 35, true);

		const targetWindow = getWindow(regular.actionLabel);
		assert.deepStrictEqual({
			regularLabelWeight: targetWindow.getComputedStyle(regular.actionLabel).fontWeight,
			auxiliaryLabelWeight: targetWindow.getComputedStyle(auxiliary.actionLabel).fontWeight,
			agentsLabelWeight: targetWindow.getComputedStyle(agents.actionLabel).fontWeight,
		}, {
			regularLabelWeight: '400',
			auxiliaryLabelWeight: '400',
			agentsLabelWeight: '400',
		});
	});

	for (const theme of ['', 'vs', 'hc-black', 'hc-light']) {
		test(`connects text and icon pane tabs to their own surfaces (${theme || 'vs-dark'})`, () => {
			const root = document.createElement('div');
			root.className = `monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs ${theme}`;
			for (const [name, value] of Object.entries({
				'--vscode-strokeThickness': '1px',
				'--vscode-cornerRadius-small': '4px',
				'--vscode-cornerRadius-medium': '6px',
				'--vscode-sideBar-background': '#123456',
				'--vscode-panel-background': '#654321',
				'--vscode-modernPanel-border': '#778899',
				'--vscode-activityBarTop-activeBorder': '#ffffff',
				'--vscode-contrastBorder': '#abcdef',
				'--modern-ui-connected-tab-strip-background': '#223344',
			})) {
				root.style.setProperty(name, value);
			}
			document.body.appendChild(root);
			store.add(toDisposable(() => root.remove()));

			const actual = [];
			const expected = [];
			for (const partClass of ['sidebar', 'panel', 'auxiliarybar']) {
				for (const headerClass of ['title', 'header-or-footer header', 'header-or-footer footer']) {
					for (const icon of [false, true]) {
						const { actionItem, actionLabel, indicator } = createCompositeAction(root, 32, true, icon);
						const part = actionItem.closest('.part')!;
						part.classList.add(partClass);
						const title = actionItem.closest<HTMLElement>('.title')!;
						title.className = headerClass === 'title' ? 'title has-composite-bar' : headerClass;
						actionLabel.classList.toggle('codicon', icon);
						const targetWindow = getWindow(root);
						const style = targetWindow.getComputedStyle(indicator);
						const edgeStyle = targetWindow.getComputedStyle(indicator.querySelector('.tab-connected-edge')!);
						const shoulder = targetWindow.getComputedStyle(indicator, '::before');
						const footer = headerClass.endsWith('footer');
						const toolbar = appendElement(title, 'title-actions');
						actual.push({
							partClass, headerClass, icon,
							targetHeight: actionItem.getBoundingClientRect().height,
							capHeight: indicator.getBoundingClientRect().height,
							padding: [targetWindow.getComputedStyle(actionItem).paddingLeft, targetWindow.getComputedStyle(actionItem).paddingRight],
							capInlineInset: [style.left, style.right],
							iconWidth: icon ? actionItem.getBoundingClientRect().width : undefined,
							background: style.backgroundColor,
							borderColor: edgeStyle.borderTopColor,
							strokeClip: edgeStyle.clipPath,
							shoulderColor: shoulder.borderBottomColor,
							borderBottom: style.borderBottomWidth,
							firstEdge: [style.borderLeftWidth, style.borderTopLeftRadius, shoulder.content],
							transform: style.transform,
							shoulder: [shoulder.display, shoulder.width, shoulder.borderBottomRightRadius, shoulder.borderBottomWidth],
							strip: targetWindow.getComputedStyle(title).backgroundImage,
							bodySeam: targetWindow.getComputedStyle(title).boxShadow,
							toolbar: targetWindow.getComputedStyle(toolbar).backgroundColor,
							pointerEvents: style.pointerEvents,
						});
						expected.push({
							partClass, headerClass, icon,
							targetHeight: 32,
							capHeight: 32,
							padding: icon ? ['10px', '10px'] : ['16px', '16px'],
							capInlineInset: ['0px', '0px'],
							iconWidth: icon ? 36 : undefined,
							background: partClass === 'panel' ? 'rgb(101, 67, 33)' : 'rgb(18, 52, 86)',
							borderColor: theme.startsWith('hc-') ? 'rgb(171, 205, 239)' : 'rgb(119, 136, 153)',
							strokeClip: 'inset(0px 0px 7px)',
							shoulderColor: theme.startsWith('hc-') ? 'rgb(171, 205, 239)' : 'rgb(119, 136, 153)',
							borderBottom: '0px',
							firstEdge: ['0px', '0px', 'none'],
							transform: footer ? 'matrix(1, 0, 0, -1, 0, 0)' : 'none',
							shoulder: ['block', '7px', '7px', '1px'],
							strip: 'linear-gradient(rgb(34, 51, 68), rgb(34, 51, 68))',
							bodySeam: `${theme.startsWith('hc-') ? 'rgb(171, 205, 239)' : 'rgb(119, 136, 153)'} 0px ${footer ? '1px' : '-1px'} 0px 0px inset`,
							toolbar: 'rgba(0, 0, 0, 0)',
							pointerEvents: 'none',
						});
					}
				}
			}
			assert.deepStrictEqual(actual, expected);
		});
	}

	test('connected pane geometry switches with the option without changing inactive tabs or Agents headers', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs';
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-cornerRadius-medium', '6px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const active = createCompositeAction(root, 32, true);
		const inactive = createCompositeAction(root, 32, false, true);
		const targetWindow = getWindow(root);
		const state = () => [active, inactive].map(({ indicator }) => {
			const style = targetWindow.getComputedStyle(indicator);
			return { height: style.height, radius: style.borderRadius, transform: style.transform };
		});
		const pill = state();
		root.classList.add('modern-ui-connected-editor-tabs');
		const connected = state();
		root.classList.add('agent-sessions-workbench');
		const agents = state();
		root.classList.remove('agent-sessions-workbench', 'modern-ui');
		const disabled = state();
		root.classList.add('modern-ui');
		root.classList.remove('modern-ui-connected-editor-tabs');
		assert.deepStrictEqual({ pill, connected, agents, disabled, restored: state() }, {
			pill: [{ height: '24px', radius: '4px', transform: 'matrix(1, 0, 0, 1, 0, -12)' }, { height: '24px', radius: '4px', transform: 'matrix(1, 0, 0, 1, 0, -12)' }],
			connected: [{ height: '32px', radius: '0px 7px 0px 0px', transform: 'none' }, { height: '24px', radius: '4px', transform: 'matrix(1, 0, 0, 1, -12, -12)' }],
			agents: pill,
			disabled: pill,
			restored: pill,
		});
	});

	test('legacy and Agents underline colors are retained while Pill underlines stay hidden', () => {
		const actual = [];
		for (const classes of [
			'monaco-workbench',
			'monaco-workbench modern-ui modern-ui-tabs',
			'monaco-workbench modern-ui-tabs modern-ui-connected-editor-tabs agent-sessions-workbench',
		]) {
			const root = document.createElement('div');
			root.className = classes;
			root.style.setProperty('--vscode-activityBarTop-activeBorder', '#ffffff');
			document.body.appendChild(root);
			store.add(toDisposable(() => root.remove()));
			for (const partClass of ['sidebar', 'auxiliarybar']) {
				const { actionItem, indicator } = createCompositeAction(root, 32, true, true);
				actionItem.closest('.part')!.classList.add(partClass);
				actionItem.closest('.title')!.className = 'header-or-footer footer';
				const style = getWindow(root).getComputedStyle(indicator, '::before');
				actual.push(root.classList.contains('modern-ui') ? style.display : style.borderBottomColor);
			}
		}
		assert.deepStrictEqual(actual, [
			'rgb(255, 255, 255)', 'rgb(255, 255, 255)',
			'none', 'none',
			'rgb(255, 255, 255)', 'rgb(255, 255, 255)',
		]);
	});

	test('connected pane styling leaves standalone view titles untinted', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs hc-black';
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-cornerRadius-medium', '6px');
		root.style.setProperty('--modern-ui-connected-tab-strip-background', '#223344');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const { actionItem, indicator } = createCompositeAction(root, 32, true, true);
		const targetWindow = getWindow(root);
		const actual = {
			strip: targetWindow.getComputedStyle(actionItem.closest('.title')!).backgroundImage,
			shoulder: targetWindow.getComputedStyle(indicator, '::before').display,
			height: targetWindow.getComputedStyle(indicator).height,
		};
		actionItem.closest('.title')!.classList.remove('has-composite-bar');
		assert.deepStrictEqual({ ...actual, standaloneBackground: targetWindow.getComputedStyle(actionItem.closest('.title')!).backgroundImage }, {
			strip: 'linear-gradient(rgb(34, 51, 68), rgb(34, 51, 68))',
			shoulder: 'block',
			height: '32px',
			standaloneBackground: 'none',
		});
	});

	test('connected pane overflow controls retain their original width', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const { actionItem } = createCompositeAction(root, 32, false, true);
		actionItem.setAttribute('aria-haspopup', 'true');
		assert.strictEqual(actionItem.getBoundingClientRect().width, 28);
	});

	test('connected pane dividers match editor colors and only separate inactive tabs', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-tab-divider', '#223344');
		root.style.setProperty('--activity-bar-action-gap', '8px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const first = createCompositeAction(root, 32, false);
		const actions = first.actionItem.parentElement!;
		const items = [first.actionItem];
		for (let index = 0; index < 4; index++) {
			const item = appendElement(actions, 'action-item');
			appendElement(item, 'tab-divider');
			items.push(item);
		}
		items[4].setAttribute('aria-haspopup', 'true');
		const targetWindow = getWindow(root);
		const displays = () => items.map(item => targetWindow.getComputedStyle(item.querySelector('.tab-divider')!).display);
		const allInactive = displays();
		items[0].classList.add('checked');
		const firstSelected = displays();
		items[0].classList.remove('checked');
		items[2].classList.add('checked');
		const middleSelected = displays();
		const divider = items[1].querySelector('.tab-divider')!;
		const horizontal = targetWindow.getComputedStyle(divider);
		const horizontalStyle = { width: horizontal.width, height: horizontal.height, color: horizontal.backgroundColor, pointerEvents: horizontal.pointerEvents };
		const container = first.actionItem.closest('.composite-bar-container')!;
		container.classList.add('dragged-over');
		const dragging = displays();
		container.classList.remove('dragged-over');
		root.classList.remove('modern-ui-connected-editor-tabs');
		const pill = displays();
		root.classList.add('modern-ui-connected-editor-tabs', 'agent-sessions-workbench');
		const agents = displays();
		root.classList.remove('agent-sessions-workbench');

		const bar = first.actionItem.closest<HTMLElement>('.composite-bar')!;
		const part = first.actionItem.closest<HTMLElement>('.part')!;
		part.className = 'part activitybar left';
		const content = appendElement(part, 'content');
		content.appendChild(bar);
		assert.deepStrictEqual({
			allInactive, firstSelected, middleSelected, dragging, pill, agents,
			horizontal: horizontalStyle,
			verticalDisplays: displays(),
		}, {
			allInactive: ['none', 'block', 'block', 'block', 'none'],
			firstSelected: ['none', 'none', 'block', 'block', 'none'],
			middleSelected: ['none', 'block', 'none', 'none', 'none'],
			dragging: ['none', 'none', 'none', 'none', 'none'],
			pill: ['none', 'none', 'none', 'none', 'none'],
			agents: ['none', 'none', 'none', 'none', 'none'],
			horizontal: { width: '1px', height: '16px', color: 'rgb(34, 51, 68)', pointerEvents: 'none' },
			verticalDisplays: ['none', 'none', 'none', 'none', 'none'],
		});
	});

	test('connected pane caps share the card stroke and only the first tab omits its leading edge', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs floating-panels';
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-cornerRadius-medium', '6px');
		root.style.setProperty('--vscode-cornerRadius-large', '8px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const actual = [];
		const expected = [];
		for (const footer of [false, true]) {
			const { actionItem, indicator } = createCompositeAction(root, 32, true);
			const part = actionItem.closest<HTMLElement>('.part')!;
			part.classList.add('panel');
			part.style.width = '200px';
			const header = actionItem.closest<HTMLElement>('.title')!;
			if (footer) {
				header.className = 'header-or-footer footer';
			}
			const targetWindow = getWindow(root);
			const capture = () => {
				const style = targetWindow.getComputedStyle(indicator.querySelector('.tab-connected-edge')!);
				const shoulder = targetWindow.getComputedStyle(indicator, '::before');
				const frame = part.getBoundingClientRect();
				const cap = indicator.getBoundingClientRect();
				return {
					frameEdge: footer ? cap.bottom - frame.bottom : cap.top - frame.top,
					leftInset: cap.left - frame.left,
					height: cap.height,
					leadingStroke: style.borderLeftWidth,
					leadingRadius: style.borderTopLeftRadius,
					leadingShoulder: shoulder.content,
				};
			};
			actual.push(capture());
			expected.push({ frameEdge: 0, leftInset: 1, height: 33, leadingStroke: '0px', leadingRadius: '7px 8px', leadingShoulder: 'none' });

			const previous = document.createElement('div');
			previous.className = 'action-item';
			actionItem.before(previous);
			const middle = capture();
			actual.push({ leadingStroke: middle.leadingStroke, leadingRadius: middle.leadingRadius, leadingShoulder: middle.leadingShoulder });
			expected.push({ leadingStroke: '1px', leadingRadius: '7px', leadingShoulder: '""' });
		}
		assert.deepStrictEqual(actual, expected);
	});

	test('floating connected headers follow the card frame across layout changes', () => {
		const actual = [];
		const expected = [];
		for (const partClass of ['sidebar', 'auxiliarybar', 'panel']) {
			for (const stripClass of ['composite title has-composite-bar', 'header-or-footer header']) {
				if (partClass === 'sidebar' && stripClass.startsWith('composite')) {
					continue;
				}
				const root = document.createElement('div');
				root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs floating-panels noactivitybar hc-black';
				root.style.cssText = 'position: absolute; left: 20px; top: 20px; width: 240px; height: 120px; --vscode-strokeThickness: 1px; --vscode-cornerRadius-small: 4px; --vscode-cornerRadius-medium: 6px; --vscode-cornerRadius-large: 8px; --vscode-surface-border: #778899; --vscode-modernPanel-border: #778899; --vscode-contrastBorder: #abcdef; --vscode-focusBorder: #13579b;';
				document.body.appendChild(root);
				store.add(toDisposable(() => root.remove()));

				const { actionItem, indicator } = createCompositeAction(appendElement(root, 'monaco-grid-view'), 32, true, stripClass.startsWith('header'));
				const part = actionItem.closest<HTMLElement>('.part')!;
				part.classList.add(partClass);
				if (partClass !== 'sidebar') {
					part.classList.add('basepanel', partClass === 'panel' ? 'bottom' : 'right');
				}
				part.style.cssText = 'position: relative; width: 200px; height: 96px;';
				const strip = actionItem.closest<HTMLElement>('.title')!;
				strip.className = stripClass;
				const edge = indicator.querySelector<HTMLElement>('.tab-connected-edge')!;
				edge.style.pointerEvents = 'auto';
				const targetWindow = getWindow(root);
				const geometry = () => {
					const partStyle = targetWindow.getComputedStyle(part);
					const capStyle = targetWindow.getComputedStyle(indicator);
					const edgeStyle = targetWindow.getComputedStyle(edge);
					const frame = part.getBoundingClientRect();
					return {
						borderBoxClip: partStyle.overflow === 'clip' && partStyle.getPropertyValue('overflow-clip-margin') === 'border-box'
							|| partStyle.overflow === 'visible' && partStyle.clipPath.startsWith('inset('),
						stripRadius: targetWindow.getComputedStyle(strip).borderTopLeftRadius,
						capRadius: capStyle.borderTopLeftRadius,
						capBackgroundClip: capStyle.backgroundClip,
						edgeClip: edgeStyle.clipPath,
						edgeColor: edgeStyle.borderTopColor,
						perimeterVisible: targetWindow.document.elementFromPoint(frame.left + 16.5, frame.top + 0.5) === edge,
					};
				};
				const rounded = geometry();
				actionItem.focus();
				// Electron can retain document.activeElement while its window is inactive, so CSS :focus does not match.
				const hasCssFocus = actionItem.matches(':focus');
				const focusedStyle = targetWindow.getComputedStyle(indicator);
				const focused = {
					active: targetWindow.document.activeElement === actionItem,
					outline: hasCssFocus ? [focusedStyle.outlineStyle, focusedStyle.outlineWidth, focusedStyle.outlineColor] : undefined,
					capRadius: focusedStyle.borderTopLeftRadius,
				};
				actionItem.blur();
				root.classList.add('modern-ui-compact');
				const compact = geometry();
				root.classList.remove('modern-ui-compact', 'modern-ui-connected-editor-tabs');
				const pill = targetWindow.getComputedStyle(part).overflow;
				root.classList.add('modern-ui-connected-editor-tabs', 'agent-sessions-workbench');
				const agents = targetWindow.getComputedStyle(part).overflow;
				actual.push({ partClass, stripClass, rounded, focused, compact, pill, agents });
				expected.push({
					partClass, stripClass,
					rounded: { borderBoxClip: true, stripRadius: '8px', capRadius: '7px 8px', capBackgroundClip: 'padding-box', edgeClip: 'inset(0px 0px 7px 7px)', edgeColor: 'rgb(171, 205, 239)', perimeterVisible: true },
					focused: { active: true, outline: hasCssFocus ? ['solid', '1px', 'rgb(19, 87, 155)'] : undefined, capRadius: '7px 8px' },
					compact: { borderBoxClip: true, stripRadius: '0px', capRadius: '0px', capBackgroundClip: 'border-box', edgeClip: 'inset(0px 0px 7px)', edgeColor: 'rgb(171, 205, 239)', perimeterVisible: true },
					pill: 'hidden',
					agents: 'hidden',
				});
			}
		}
		assert.deepStrictEqual(actual, expected);
	});

	test('plain floating titles follow the sidebar card frame', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-connected-editor-tabs floating-panels');
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-cornerRadius-large: 8px; --vscode-spacing-size40: 4px; --vscode-spacing-sizeNone: 0px;';
		store.add(toDisposable(() => root.remove()));
		const part = appendElement(appendElement(root, 'monaco-grid-view'), 'part pane-composite-part sidebar left');
		const title = appendElement(part, 'title');
		const targetWindow = getWindow(root);
		const capture = (strip: HTMLElement) => {
			const partStyle = targetWindow.getComputedStyle(part);
			const stripStyle = targetWindow.getComputedStyle(strip);
			return {
				part: [partStyle.borderTopLeftRadius, partStyle.borderTopRightRadius],
				strip: [stripStyle.borderTopLeftRadius, stripStyle.borderTopRightRadius],
			};
		};

		const withActivityBar = capture(title);
		root.classList.add('noactivitybar');
		const withoutActivityBar = capture(title);
		root.classList.add('modern-ui-compact');
		const compact = capture(title);
		root.classList.remove('modern-ui-compact');
		const header = appendElement(part, 'header-or-footer header');
		part.prepend(header);
		const withTopHeader = { header: capture(header), title: capture(title) };

		assert.deepStrictEqual({ withActivityBar, withoutActivityBar, compact, withTopHeader }, {
			withActivityBar: { part: ['0px', '8px'], strip: ['0px', '8px'] },
			withoutActivityBar: { part: ['8px', '8px'], strip: ['8px', '8px'] },
			compact: { part: ['0px', '0px'], strip: ['0px', '0px'] },
			withTopHeader: {
				header: { part: ['8px', '8px'], strip: ['8px', '8px'] },
				title: { part: ['8px', '8px'], strip: ['0px', '0px'] },
			},
		});
	});

	test('frame-touching caps follow Activity Bar and native window corners', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs floating-panels noactivitybar';
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-cornerRadius-small: 4px; --vscode-cornerRadius-medium: 6px; --vscode-cornerRadius-large: 8px; --modern-ui-window-corner-radius: 16px;';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const header = createCompositeAction(root, 32, true);
		const footer = createCompositeAction(root, 32, true);
		const part = header.actionItem.closest<HTMLElement>('.part')!;
		part.className = 'part pane-composite-part sidebar left floating-part-outer-left floating-part-outer-bottom';
		header.actionItem.closest<HTMLElement>('.title')!.className = 'header-or-footer header';
		const footerStrip = appendElement(part, 'header-or-footer footer');
		footerStrip.appendChild(footer.actionItem.closest<HTMLElement>('.composite-bar-container')!);
		const targetWindow = getWindow(root);
		const fallback = targetWindow.getComputedStyle(part).overflow === 'visible';
		const capture = () => ({
			radii: [
				targetWindow.getComputedStyle(header.indicator).borderTopLeftRadius,
				targetWindow.getComputedStyle(footer.indicator).borderTopLeftRadius,
			],
			clip: targetWindow.getComputedStyle(part).clipPath,
		});
		const actual = [capture()];
		root.classList.remove('noactivitybar');
		actual.push(capture());
		root.classList.add('mac', 'nostatusbar');
		actual.push(capture());
		root.classList.add('fullscreen');
		actual.push(capture());
		root.classList.remove('fullscreen');
		part.classList.replace('left', 'right');
		part.classList.replace('floating-part-outer-left', 'floating-part-outer-right');
		actual.push(capture());
		root.classList.add('web');
		actual.push(capture());
		root.classList.add('modern-ui-compact');
		actual.push(capture());
		const clip = (value: string) => fallback ? value : 'none';
		assert.deepStrictEqual(actual, [
			{ radii: ['7px 8px', '7px 8px'], clip: clip('inset(0px round 8px)') },
			{ radii: ['0px', '0px'], clip: clip('inset(0px round 0px 8px 8px 0px)') },
			{ radii: ['0px', '15px 16px'], clip: clip('inset(0px round 0px 8px 8px 16px)') },
			{ radii: ['0px', '0px'], clip: clip('inset(0px round 0px 8px 8px 0px)') },
			{ radii: ['7px 8px', '7px 8px'], clip: clip('inset(0px round 8px 0px 16px 8px)') },
			{ radii: ['7px 8px', '7px 8px'], clip: clip('inset(0px round 8px 0px 0px 8px)') },
			{ radii: ['0px', '0px'], clip: clip('inset(0px)') },
		]);
	});

	test('repaints the connected pane frame without clipping content overlays', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs floating-panels noactivitybar';
		root.style.cssText = 'position: absolute; top: 20px; left: 20px; width: 600px; height: 200px; --vscode-strokeThickness: 1px; --vscode-cornerRadius-medium: 6px; --vscode-cornerRadius-large: 8px; --vscode-toolsPanel-cornerRadius: 8px; --vscode-primarySideBar-cornerRadius: 8px; --modern-ui-floating-card-stroke-width: 1px; --vscode-modernPanel-border: #778899; --vscode-surface-border: #778899;';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const targetWindow = getWindow(root);
		const createPart = (className: string, left: number) => {
			const part = appendElement(root, `part pane-composite-part ${className}`);
			part.style.cssText = `position: absolute; top: 0; left: ${left}px; width: 240px; height: 120px; margin: 0;`;
			const content = appendElement(part, 'content');
			content.style.cssText = 'position: absolute; top: 32px; left: 1px; width: 238px; height: 87px;';
			return { part, content };
		};
		const panel = createPart('panel', 0);
		const completion = appendElement(panel.content, 'workbench-suggest-widget');
		const panelBounds = panel.part.getBoundingClientRect();
		completion.style.cssText = `display: block; position: fixed; z-index: 40; top: ${panelBounds.top + 8}px; left: ${panelBounds.left + 80}px; width: 60px; height: 12px;`;
		const sidebar = createPart('sidebar left', 300);
		const progress = appendElement(sidebar.content, 'monaco-progress-container');
		const sidebarBounds = sidebar.part.getBoundingClientRect();
		progress.style.cssText = `position: fixed; z-index: 5; top: ${sidebarBounds.top + 8}px; left: ${sidebarBounds.left + 80}px; width: 60px; height: 12px;`;
		const frame = () => {
			const corner = (pseudo: '::before' | '::after') => {
				const style = targetWindow.getComputedStyle(panel.part, pseudo);
				return {
					borderBottomWidth: style.borderBottomWidth,
					borderBottomLeftRadius: style.borderBottomLeftRadius,
					borderBottomRightRadius: style.borderBottomRightRadius,
					height: style.height,
					width: style.width,
					zIndex: style.zIndex,
				};
			};
			return {
				left: corner('::before'),
				right: corner('::after'),
			};
		};
		const overlays = {
			completion: targetWindow.document.elementFromPoint(panelBounds.left + 100, panelBounds.top + 14) === completion,
			progress: targetWindow.document.elementFromPoint(sidebarBounds.left + 100, sidebarBounds.top + 14) === progress,
			panelContentClip: targetWindow.getComputedStyle(panel.content).clipPath,
			sidebarContentClip: targetWindow.getComputedStyle(sidebar.content).clipPath,
		};
		const rounded = frame();
		appendElement(panel.part, 'workbench-suggest-widget').style.display = 'none';
		const withTrailingOverlay = frame();
		root.style.setProperty('--vscode-toolsPanel-cornerRadius', '2px');
		const customized = frame();
		panel.part.classList.add('has-footer');
		const footer = appendElement(panel.part, 'header-or-footer footer');
		const withFooter = {
			frame: frame(),
			footerRadii: [
				targetWindow.getComputedStyle(footer).borderBottomLeftRadius,
				targetWindow.getComputedStyle(footer).borderBottomRightRadius,
			],
		};
		root.classList.add('modern-ui-compact');
		panel.part.classList.remove('has-footer');
		const compact = frame();
		const visibleFrame = (radius: string) => ({
			left: {
				borderBottomWidth: '1px',
				borderBottomLeftRadius: radius,
				borderBottomRightRadius: '0px',
				height: radius,
				width: radius,
				zIndex: '4',
			},
			right: {
				borderBottomWidth: '1px',
				borderBottomLeftRadius: '0px',
				borderBottomRightRadius: radius,
				height: radius,
				width: radius,
				zIndex: '4',
			},
		});
		const hiddenFrame = {
			left: {
				borderBottomWidth: '0px',
				borderBottomLeftRadius: '0px',
				borderBottomRightRadius: '0px',
				height: 'auto',
				width: 'auto',
				zIndex: 'auto',
			},
			right: {
				borderBottomWidth: '0px',
				borderBottomLeftRadius: '0px',
				borderBottomRightRadius: '0px',
				height: 'auto',
				width: 'auto',
				zIndex: 'auto',
			},
		};

		assert.deepStrictEqual({ overlays, rounded, withTrailingOverlay, customized, withFooter, compact }, {
			overlays: {
				completion: true,
				progress: true,
				panelContentClip: 'none',
				sidebarContentClip: 'none',
			},
			rounded: visibleFrame('8px'),
			withTrailingOverlay: visibleFrame('8px'),
			customized: visibleFrame('2px'),
			withFooter: {
				frame: hiddenFrame,
				footerRadii: ['2px', '2px'],
			},
			compact: hiddenFrame,
		});
	});

	test('lower frame repaints align with the card border rather than its padding edge', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-connected-editor-tabs floating-panels');
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-cornerRadius-large: 8px; --vscode-modernPanel-border: #778899; --vscode-surface-border: #778899; --window-corner-radius: 20px; --vscode-spacing-size40: 4px;';
		store.add(toDisposable(() => root.remove()));
		const targetWindow = getWindow(root);
		root.style.setProperty('--window-device-pixel-ratio', String(targetWindow.devicePixelRatio));
		const actual = [];
		const expected = [];

		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const className of ['panel bottom', 'sidebar left', 'sidebar right', 'auxiliarybar']) {
				const part = appendElement(root, `part pane-composite-part ${className} floating-part-outer-left floating-part-outer-right floating-part-outer-bottom`);
				part.style.cssText = 'position: relative; width: 240px; height: 120px;';
				for (const radius of ['0px', '2px', '8px', '16px']) {
					for (const token of ['toolsPanel', 'primarySideBar', 'secondarySideBar']) {
						root.style.setProperty(`--vscode-${token}-cornerRadius`, radius);
					}
					for (const zoom of [1, 1.25, 1.5, 2]) {
						root.style.zoom = String(zoom);
						root.style.setProperty('--window-device-pixel-ratio', String(targetWindow.devicePixelRatio * zoom));
						for (const nativeWindow of [false, true]) {
							root.classList.toggle('mac', nativeWindow);
							root.classList.toggle('nostatusbar', nativeWindow);
							const frame = targetWindow.getComputedStyle(part);
							const left = targetWindow.getComputedStyle(part, '::before');
							const right = targetWindow.getComputedStyle(part, '::after');
							const aligned = (offset: number) => Math.abs(offset) < 1 / 64;
							const state = { theme, className, radius, zoom, nativeWindow };
							actual.push({
								...state,
								left: aligned(parseFloat(frame.borderLeftWidth) + parseFloat(left.left) - parseFloat(left.width) - parseFloat(left.borderLeftWidth)),
								right: aligned(parseFloat(frame.borderRightWidth) + parseFloat(right.right) - parseFloat(right.width) - parseFloat(right.borderRightWidth)),
								bottom: [left, right].map(corner => aligned(parseFloat(frame.borderBottomWidth) + parseFloat(corner.bottom) - parseFloat(corner.height) - parseFloat(corner.borderBottomWidth))),
								boxSizing: [left.boxSizing, right.boxSizing],
								translate: [left.translate, right.translate],
								radii: [left.borderBottomLeftRadius, right.borderBottomRightRadius],
							});
							expected.push({
								...state,
								left: true,
								right: true,
								bottom: [true, true],
								boxSizing: ['content-box', 'content-box'],
								translate: ['-100% 100%', '100% 100%'],
								radii: [frame.borderBottomLeftRadius, frame.borderBottomRightRadius],
							});
						}
					}
				}
				part.remove();
			}
			root.classList.remove(theme, 'mac', 'nostatusbar');
		}

		assert.deepStrictEqual(actual, expected);
	});

	test('floating connected caps follow their semantic corner-radius customizations', () => {
		const actual = [];
		const expected = [];
		for (const { partClass, token, radius, capRadius } of [
			{ partClass: 'panel', token: '--vscode-toolsPanel-cornerRadius', radius: '0px', capRadius: '0px' },
			{ partClass: 'sidebar', token: '--vscode-primarySideBar-cornerRadius', radius: '2px', capRadius: '1px 2px' },
			{ partClass: 'auxiliarybar', token: '--vscode-secondarySideBar-cornerRadius', radius: '4px', capRadius: '3px 4px' },
		]) {
			const root = document.createElement('div');
			root.className = 'monaco-workbench modern-ui modern-ui-connected-editor-tabs floating-panels noactivitybar';
			root.style.cssText = `--vscode-strokeThickness: 1px; --vscode-cornerRadius-large: 8px; ${token}: ${radius};`;
			document.body.appendChild(root);
			store.add(toDisposable(() => root.remove()));

			const { actionItem, indicator } = createCompositeAction(root, 32, true);
			const part = actionItem.closest<HTMLElement>('.part')!;
			part.classList.add(partClass);
			const targetWindow = getWindow(root);
			const partStyle = targetWindow.getComputedStyle(part);
			const frameRadius = partStyle.borderTopLeftRadius;
			const clipPath = partStyle.overflow === 'visible' ? partStyle.clipPath : 'not-applicable';
			actual.push({
				frameRadius,
				capRadius: targetWindow.getComputedStyle(indicator).borderTopLeftRadius,
				clipPath,
			});
			expected.push({
				frameRadius: radius,
				capRadius,
				clipPath: partStyle.overflow === 'visible' ? (radius === '0px' ? 'inset(0px)' : `inset(0px round ${radius})`) : 'not-applicable',
			});
		}
		assert.deepStrictEqual(actual, expected);
	});

	test('floating connected footers paint through the strip without covering the card perimeter', () => {
		const actual = [];
		const expected = [];
		for (const partClass of ['sidebar', 'auxiliarybar']) {
			for (const compact of [false, true]) {
				for (const theme of ['', 'hc-black', 'hc-light']) {
					const root = document.createElement('div');
					root.className = `monaco-workbench modern-ui modern-ui-tabs floating-panels noactivitybar ${theme}${compact ? ' modern-ui-compact' : ''}`;
					root.style.cssText = 'position: absolute; left: 20px; top: 20px; width: 240px; height: 100px;';
					for (const [name, value] of Object.entries({
						'--vscode-strokeThickness': '1px',
						'--vscode-spacing-sizeNone': '0px',
						'--vscode-spacing-size40': '4px',
						'--vscode-cornerRadius-small': '4px',
						'--vscode-cornerRadius-medium': '6px',
						'--vscode-cornerRadius-large': '8px',
						'--vscode-sideBar-background': '#123456',
						'--vscode-surface-background': '#123456',
						'--vscode-surface-border': '#778899',
						'--vscode-modernPanel-border': '#778899',
						'--vscode-contrastBorder': '#abcdef',
						'--modern-ui-connected-tab-strip-background': '#223344',
					})) {
						root.style.setProperty(name, value);
					}
					document.body.appendChild(root);
					store.add(toDisposable(() => root.remove()));

					const { actionItem, indicator } = createCompositeAction(appendElement(root, 'monaco-grid-view'), 32, true, true);
					const part = actionItem.closest<HTMLElement>('.part')!;
					part.classList.add(partClass);
					part.style.cssText = 'position: relative; width: 200px;';
					const footer = actionItem.closest<HTMLElement>('.title')!;
					footer.className = 'header-or-footer footer';
					const content = appendElement(part, 'content');
					content.style.height = '32px';
					footer.before(content);
					const joinProbe = appendElement(indicator, 'join-probe');
					joinProbe.style.cssText = 'position: absolute; top: calc(100% - 1px); left: 16px; width: 1px; height: 1px; pointer-events: auto;';
					const outsideProbe = appendElement(part, 'outside-probe');
					outsideProbe.style.cssText = 'position: absolute; top: 16px; left: calc(100% + 1px); width: 1px; height: 1px;';
					const targetWindow = getWindow(root);
					const edge = indicator.querySelector<HTMLElement>('.tab-connected-edge')!;
					const clips = () => ({
						card: targetWindow.getComputedStyle(part).overflow,
						footer: targetWindow.getComputedStyle(footer).overflow,
					});
					const isVisible = (element: HTMLElement) => {
						const bounds = element.getBoundingClientRect();
						return targetWindow.document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2) === element;
					};
					const pill = clips();
					root.classList.add('modern-ui-connected-editor-tabs');
					const edgeStyle = targetWindow.getComputedStyle(edge);
					const edgeColor = edgeStyle.borderTopColor;
					const edgePointerEvents = edgeStyle.pointerEvents;
					edge.style.pointerEvents = 'auto';
					const frame = part.getBoundingClientRect();
					const footerBounds = footer.getBoundingClientRect();
					const joinBounds = joinProbe.getBoundingClientRect();
					const edgeAt = (x: number) => targetWindow.document.elementFromPoint(x, frame.bottom - 0.5) === edge;
					const connected = {
						perimeterVisible: edgeAt(frame.left + 16.5),
						cornerStrokeVisible: edgeAt(frame.left + 4.5),
						edgeColor,
						edgePointerEvents,
						joinVisible: isVisible(joinProbe),
						joinAtContentEdge: joinBounds.top === footerBounds.top,
						spillClipped: !isVisible(outsideProbe),
						cardRadius: targetWindow.getComputedStyle(part).borderRadius,
					};
					indicator.scrollIntoView({ block: 'nearest', inline: 'nearest' });
					const scroll = [part.scrollLeft, part.scrollTop];
					const previous = appendElement(actionItem.parentElement!, 'action-item icon');
					actionItem.before(previous);
					const middle = {
						edgeColor: targetWindow.getComputedStyle(edge).borderTopColor,
						edgeClip: targetWindow.getComputedStyle(edge).clipPath,
						perimeterVisible: edgeAt(edge.getBoundingClientRect().left + 16.5),
					};
					root.classList.add('agent-sessions-workbench');
					const agents = clips();
					root.classList.remove('agent-sessions-workbench', 'modern-ui-connected-editor-tabs');
					actual.push({ partClass, compact, theme, pill, connected, scroll, middle, agents, restored: clips() });
					const legacyClips = { card: 'hidden', footer: 'hidden' };
					const expectedEdgeColor = theme ? 'rgb(171, 205, 239)' : 'rgb(119, 136, 153)';
					expected.push({
						partClass, compact, theme,
						pill: legacyClips,
						connected: {
							perimeterVisible: true,
							cornerStrokeVisible: compact,
							edgeColor: expectedEdgeColor,
							edgePointerEvents: 'none',
							joinVisible: true,
							joinAtContentEdge: true,
							spillClipped: true,
							cardRadius: compact ? '0px' : '8px',
						},
						scroll: [0, 0],
						middle: { edgeColor: expectedEdgeColor, edgeClip: 'inset(0px 0px 7px)', perimeterVisible: true },
						agents: legacyClips,
						restored: legacyClips,
					});
				}
			}
		}
		assert.deepStrictEqual(actual, expected);
	});

	test('selected horizontal tab shoulders retain their shape through focus and blur', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-cornerRadius-medium', '6px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const actual = [];
		for (const position of ['header', 'footer']) {
			const { actionItem, indicator } = createCompositeAction(root, 32, true, true);
			actionItem.closest('.part')!.classList.add('sidebar');
			actionItem.closest('.title')!.className = `header-or-footer ${position}`;
			const previous = appendElement(actionItem.parentElement!, 'action-item icon');
			actionItem.before(previous);
			const targetWindow = getWindow(root);
			const capture = () => ['::before', '::after'].map(pseudo => {
				const style = targetWindow.getComputedStyle(indicator, pseudo);
				return { radius: style.borderRadius, top: style.top, bottom: style.bottom };
			});
			const initial = capture();
			actionItem.focus();
			assert.strictEqual(document.activeElement, actionItem);
			const focused = capture();
			actionItem.blur();
			actual.push({ initial, focused, blurred: capture() });
		}
		const shoulders = [
			{ radius: '0px 0px 7px', top: '24px', bottom: '0px' },
			{ radius: '0px 0px 0px 7px', top: '24px', bottom: '0px' },
		];
		assert.deepStrictEqual(actual, [
			{ initial: shoulders, focused: shoulders, blurred: shoulders },
			{ initial: shoulders, focused: shoulders, blurred: shoulders },
		]);
	});

	test('the first horizontal tab retains its leading edge while a compact menu precedes it', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-cornerRadius-medium', '6px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const actual = [];
		for (const position of ['header', 'footer']) {
			const { actionItem, indicator } = createCompositeAction(root, 32, true, true);
			actionItem.closest('.part')!.classList.add('sidebar');
			actionItem.closest('.title')!.className = `header-or-footer ${position}`;
			const bar = actionItem.closest<HTMLElement>('.composite-bar')!;
			const targetWindow = getWindow(root);
			const capture = () => ({
				radius: targetWindow.getComputedStyle(indicator).borderTopLeftRadius,
				stroke: targetWindow.getComputedStyle(indicator.querySelector('.tab-connected-edge')!).borderLeftWidth,
				shoulder: targetWindow.getComputedStyle(indicator, '::before').content,
			});
			const initial = capture();
			const menu = document.createElement('div');
			menu.className = 'menubar compact';
			menu.style.width = '38px';
			menu.style.flexShrink = '0';
			bar.before(menu);
			const menuVisible = capture();
			menu.remove();
			actual.push({ initial, menuVisible, menuRemoved: capture() });
		}
		const frameEdge = { radius: '0px', stroke: '0px', shoulder: 'none' };
		const freestanding = { radius: '7px', stroke: '1px', shoulder: '""' };
		assert.deepStrictEqual(actual, [
			{ initial: frameEdge, menuVisible: freestanding, menuRemoved: frameEdge },
			{ initial: frameEdge, menuVisible: freestanding, menuRemoved: frameEdge },
		]);
	});

	test('pane caps use the same convex radius as editor tabs', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs floating-panels';
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const strip = appendElement(title, 'tabs-and-actions-container');
		const tabs = appendElement(strip, 'tabs-container');
		const editorFill = appendElement(appendElement(tabs, 'tab active'), 'tab-fill');
		const paneFill = createCompositeAction(root, 32, true).indicator;
		const targetWindow = getWindow(root);
		const actual = ['6px', '8px'].map(radius => {
			root.style.setProperty('--vscode-cornerRadius-medium', radius);
			return [
				targetWindow.getComputedStyle(editorFill).borderTopRightRadius,
				targetWindow.getComputedStyle(paneFill).borderTopRightRadius,
			];
		});
		assert.deepStrictEqual(actual, [['7px', '7px'], ['9px', '9px']]);
	});

	test('connected tabs leave the default Activity Bar selection unchanged', () => {
		for (const { compact, baseWidth } of [
			{ compact: false, baseWidth: 36 },
			{ compact: false, baseWidth: 28 },
			{ compact: true, baseWidth: 36 },
			{ compact: true, baseWidth: 28 },
		]) {
			for (const side of ['left', 'right']) {
				for (const theme of ['', 'hc-black', 'hc-light']) {
					const root = document.createElement('div');
					root.className = `monaco-workbench modern-ui modern-ui-tabs floating-panels ${theme}${compact ? ' modern-ui-compact' : ''}`;
					root.style.display = 'inline-flex';
					for (const [name, value] of Object.entries({
						'--vscode-spacing-sizeNone': '0px',
						'--vscode-spacing-size20': '2px',
						'--vscode-spacing-size40': '4px',
						'--vscode-spacing-size80': '8px',
						'--vscode-strokeThickness': '1px',
						'--vscode-cornerRadius-small': '4px',
						'--vscode-cornerRadius-medium': '6px',
						'--activity-bar-width': `${baseWidth}px`,
						'--activity-bar-action-height': `${baseWidth}px`,
						'--vscode-sideBar-background': '#123456',
						'--vscode-modernActivityBarItem-activeBackground': '#234567',
						'--vscode-modernPanel-border': '#778899',
						'--vscode-contrastBorder': '#abcdef',
					})) {
						root.style.setProperty(name, value);
					}
					document.body.appendChild(root);
					store.add(toDisposable(() => root.remove()));
					const activityBar = appendElement(root, `part activitybar ${side}`);
					activityBar.classList.toggle('compact', baseWidth === 28);
					const content = appendElement(activityBar, 'content');
					const actionBar = appendElement(appendElement(content, 'composite-bar'), 'monaco-action-bar vertical');
					const actions = appendElement(actionBar, 'actions-container');
					const item = appendElement(actions, 'action-item checked');
					appendElement(item, 'action-label codicon');
					const indicator = appendElement(item, 'active-item-indicator');
					appendElement(indicator, 'tab-connected-edge');
					const targetWindow = getWindow(root);
					const capture = () => {
						const style = targetWindow.getComputedStyle(indicator);
						const bounds = indicator.getBoundingClientRect();
						return {
							size: [bounds.width, bounds.height],
							radius: style.borderRadius,
							background: style.backgroundColor,
							outline: style.outline,
							overflow: targetWindow.getComputedStyle(activityBar).overflow,
							frameOverlay: targetWindow.getComputedStyle(activityBar, '::after').content,
							shoulder: targetWindow.getComputedStyle(indicator, '::after').content,
						};
					};
					const pill = capture();
					root.classList.add('modern-ui-connected-editor-tabs');
					const connected = capture();
					root.classList.remove('modern-ui-connected-editor-tabs');
					assert.deepStrictEqual({ connected, restored: capture() }, { connected: pill, restored: pill });
				}
			}
		}
	});

	test('connected icon hover fills remain square and centered in top and bottom strips', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const actual = ['title', 'header-or-footer header', 'header-or-footer footer'].map(headerClass => {
			const { actionItem, actionLabel, indicator } = createCompositeAction(root, 32, false, true);
			actionItem.closest('.title')!.className = headerClass;
			actionLabel.style.width = '16px';
			actionLabel.style.height = '16px';
			const fill = indicator.getBoundingClientRect();
			const label = actionLabel.getBoundingClientRect();
			return {
				size: [fill.width, fill.height],
				centerOffset: [fill.left + fill.width / 2 - label.left - label.width / 2, fill.top + fill.height / 2 - label.top - label.height / 2],
			};
		});
		assert.deepStrictEqual(actual, [
			{ size: [24, 24], centerOffset: [0, 0] },
			{ size: [24, 24], centerOffset: [0, 0] },
			{ size: [24, 24], centerOffset: [0, 0] },
		]);
	});

	test('pane composite overflow uses the icon foreground', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs';
		root.style.setProperty('--vscode-icon-foreground', '#123456');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const overflow = createCompositeAction(root, 40, false, true);
		overflow.actionLabel.classList.add('codicon', 'codicon-more');
		overflow.actionLabel.style.color = 'rgba(231, 231, 231, 0.6)';

		assert.strictEqual(getWindow(overflow.actionLabel).getComputedStyle(overflow.actionLabel).color, 'rgb(18, 52, 86)');
	});

	test('preserves Modern UI activity indicators, badges and horizontal pane dividers', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs';
		root.style.setProperty('--activity-bar-action-height', '36px');
		root.style.setProperty('--activity-bar-width', '36px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-modernActivityBarItem-activeBackground', '#123456');
		root.style.setProperty('--vscode-modernActivityBarItem-activeForeground', '#abcdef');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const activityBar = appendElement(root, 'activitybar');
		const content = appendElement(activityBar, 'content');
		const compositeBar = appendElement(content, 'composite-bar');
		const actionBar = appendElement(compositeBar, 'monaco-action-bar');
		const actionItem = appendElement(appendElement(actionBar, 'actions-container'), 'action-item checked');
		const activityLabel = appendElement(actionItem, 'action-label codicon');
		const indicator = appendElement(actionItem, 'active-item-indicator');
		const badgeContent = appendElement(appendElement(actionItem, 'badge'), 'badge-content');
		const agentsRoot = document.createElement('div');
		agentsRoot.className = 'monaco-workbench modern-ui-tabs';
		agentsRoot.style.setProperty('--vscode-modernTab-activeBackground', '#654321');
		agentsRoot.style.setProperty('--vscode-modernTab-activeForeground', '#fedcba');
		document.body.appendChild(agentsRoot);
		store.add(toDisposable(() => agentsRoot.remove()));
		const horizontalAction = createCompositeAction(agentsRoot, 35, true, true);
		horizontalAction.actionLabel.classList.add('codicon');

		const part = appendElement(root, 'part pane-composite-part');
		const header = appendElement(part, 'header-or-footer header');
		const footer = appendElement(part, 'header-or-footer footer');

		const targetWindow = getWindow(root);
		assert.deepStrictEqual({
			activityColorsRegistered: [MODERN_ACTIVITY_BAR_BACKGROUND, MODERN_ACTIVITY_BAR_INACTIVE_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND, MODERN_ACTIVITY_BAR_ITEM_HOVER_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_HOVER_FOREGROUND].map(id => colorRegistry.getColors().some(color => color.id === id)),
			indicatorBackground: targetWindow.getComputedStyle(indicator).backgroundColor,
			activityLabelColor: targetWindow.getComputedStyle(activityLabel).color,
			horizontalIndicatorBackground: targetWindow.getComputedStyle(horizontalAction.indicator).backgroundColor,
			horizontalLabelColor: targetWindow.getComputedStyle(horizontalAction.actionLabel).color,
			indicatorWidth: targetWindow.getComputedStyle(indicator).width,
			indicatorHeight: targetWindow.getComputedStyle(indicator).height,
			indicatorBorderRadius: targetWindow.getComputedStyle(indicator).borderRadius,
			badgeTop: targetWindow.getComputedStyle(badgeContent).top,
			badgeWidth: targetWindow.getComputedStyle(badgeContent).width,
			badgeHeight: targetWindow.getComputedStyle(badgeContent).height,
			headerBorderWidth: targetWindow.getComputedStyle(header).borderBottomWidth,
			headerOverflow: targetWindow.getComputedStyle(header).overflow,
			footerBorderWidth: targetWindow.getComputedStyle(footer).borderTopWidth,
		}, {
			activityColorsRegistered: [true, true, true, true, true, true],
			indicatorBackground: 'rgb(18, 52, 86)',
			activityLabelColor: 'rgb(171, 205, 239)',
			horizontalIndicatorBackground: 'rgb(101, 67, 33)',
			horizontalLabelColor: 'rgb(254, 220, 186)',
			indicatorWidth: '32px',
			indicatorHeight: '32px',
			indicatorBorderRadius: '4px',
			badgeTop: '18px',
			badgeWidth: '16px',
			badgeHeight: '16px',
			headerBorderWidth: '0px',
			headerOverflow: 'visible',
			footerBorderWidth: '0px',
		});
	});

	test('centers activity bar items within floating navigation rails', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-compact floating-panels';
		root.style.display = 'inline-flex';
		root.style.setProperty('--activity-bar-action-height', '36px');
		root.style.setProperty('--activity-bar-width', '36px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const leftActivityBar = appendElement(root, 'part activitybar left');
		const leftContent = appendElement(leftActivityBar, 'content');
		const leftActionBar = appendElement(appendElement(leftContent, 'composite-bar'), 'monaco-action-bar');
		const leftAction = appendElement(leftActionBar, 'action-item checked');
		appendElement(leftAction, 'action-label codicon');
		const leftIndicator = appendElement(leftAction, 'active-item-indicator');
		const leftSideBar = appendElement(root, 'part sidebar');
		leftSideBar.style.width = '60px';

		const rightSideBar = appendElement(root, 'part sidebar');
		rightSideBar.style.width = '60px';
		const rightActivityBar = appendElement(root, 'part activitybar right');
		const rightContent = appendElement(rightActivityBar, 'content');
		const rightActionBar = appendElement(appendElement(rightContent, 'composite-bar'), 'monaco-action-bar');
		const rightAction = appendElement(rightActionBar, 'action-item checked');
		appendElement(rightAction, 'action-label codicon');
		const rightIndicator = appendElement(rightAction, 'active-item-indicator');

		const leftActivityBounds = leftActivityBar.getBoundingClientRect();
		const leftActionBounds = leftAction.getBoundingClientRect();
		const leftSideBarBounds = leftSideBar.getBoundingClientRect();
		const leftIndicatorBounds = leftIndicator.getBoundingClientRect();
		const rightSideBarBounds = rightSideBar.getBoundingClientRect();
		const rightActionBounds = rightAction.getBoundingClientRect();
		const rightIndicatorBounds = rightIndicator.getBoundingClientRect();
		const rightActivityBounds = rightActivityBar.getBoundingClientRect();
		const rootBounds = root.getBoundingClientRect();

		assert.deepStrictEqual({
			left: {
				actionWidth: leftActionBounds.width,
				actionCenterOffset: leftActionBounds.left + leftActionBounds.width / 2 - (leftActivityBounds.left + leftActivityBounds.width / 2),
				windowMargin: leftActivityBounds.left - rootBounds.left,
				panelGap: leftSideBarBounds.left - leftActivityBounds.right,
				indicatorPanelPadding: leftSideBarBounds.left - leftIndicatorBounds.right,
			},
			right: {
				actionWidth: rightActionBounds.width,
				actionCenterOffset: rightActionBounds.left + rightActionBounds.width / 2 - (rightActivityBounds.left + rightActivityBounds.width / 2),
				windowMargin: rootBounds.right - rightActivityBounds.right,
				panelGap: rightActivityBounds.left - rightSideBarBounds.right,
				indicatorPanelPadding: rightIndicatorBounds.left - rightSideBarBounds.right,
			},
		}, {
			left: {
				actionWidth: 36,
				actionCenterOffset: 0,
				windowMargin: 0,
				panelGap: 0,
				indicatorPanelPadding: 4,
			},
			right: {
				actionWidth: 36,
				actionCenterOffset: 0,
				windowMargin: 0,
				panelGap: 0,
				indicatorPanelPadding: 4,
			},
		});
	});

	test('centers default density activity bar items and meets the side bar flush', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.display = 'inline-flex';
		root.style.setProperty('--activity-bar-action-height', '36px');
		root.style.setProperty('--activity-bar-width', '36px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size60', '6px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const appendActivityAction = (position: 'left' | 'right') => {
			const activityBar = appendElement(root, `part activitybar ${position}`);
			const content = appendElement(activityBar, 'content');
			const actionBar = appendElement(appendElement(content, 'composite-bar'), 'monaco-action-bar');
			const action = appendElement(actionBar, 'action-item checked');
			appendElement(action, 'action-label codicon');
			return { activityBar, action };
		};

		const left = appendActivityAction('left');
		const leftSideBar = appendElement(root, 'part sidebar left');
		leftSideBar.style.width = '60px';
		const rightSideBar = appendElement(root, 'part sidebar right');
		rightSideBar.style.width = '60px';
		const right = appendActivityAction('right');

		const rootBounds = root.getBoundingClientRect();
		const leftActivityBounds = left.activityBar.getBoundingClientRect();
		const leftActionBounds = left.action.getBoundingClientRect();
		const leftSideBarBounds = leftSideBar.getBoundingClientRect();
		const rightSideBarBounds = rightSideBar.getBoundingClientRect();
		const rightActivityBounds = right.activityBar.getBoundingClientRect();
		const rightActionBounds = right.action.getBoundingClientRect();

		assert.deepStrictEqual({
			left: {
				actionWidth: leftActionBounds.width,
				actionCenterOffset: leftActionBounds.left + leftActionBounds.width / 2 - (leftActivityBounds.left + leftActivityBounds.width / 2),
				windowMargin: leftActivityBounds.left - rootBounds.left,
				seamGap: leftSideBarBounds.left - leftActivityBounds.right,
			},
			right: {
				actionWidth: rightActionBounds.width,
				actionCenterOffset: rightActionBounds.left + rightActionBounds.width / 2 - (rightActivityBounds.left + rightActivityBounds.width / 2),
				windowMargin: rootBounds.right - rightActivityBounds.right,
				seamGap: rightActivityBounds.left - rightSideBarBounds.right,
			},
			railWidths: [leftActivityBounds.width, rightActivityBounds.width],
		}, {
			// The rail carries the cluster's 4px perimeter gutter on the window side, meets the
			// side bar flush on the other, and centers the icon column in its own 8px lane —
			// which is independent of the gutter, so the card stays 44px wide.
			left: { actionWidth: 36, actionCenterOffset: 0, windowMargin: 4, seamGap: 0 },
			right: { actionWidth: 36, actionCenterOffset: 0, windowMargin: 4, seamGap: 0 },
			railWidths: [44, 44],
		});
	});

	test('rounds activity bar corners exposed by horizontal panels', () => {
		const root = document.createElement('div');
		root.style.setProperty('--vscode-cornerRadius-large', '8px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const leftActivityBar = appendElement(root, 'part activitybar left');
		const rightActivityBar = appendElement(root, 'part activitybar right');
		const targetWindow = getWindow(root);
		const corners = (layoutClasses: string) => {
			root.className = `monaco-workbench modern-ui floating-panels ${layoutClasses}`;
			const leftStyle = targetWindow.getComputedStyle(leftActivityBar);
			const rightStyle = targetWindow.getComputedStyle(rightActivityBar);
			return {
				left: [leftStyle.borderTopLeftRadius, leftStyle.borderTopRightRadius, leftStyle.borderBottomRightRadius, leftStyle.borderBottomLeftRadius],
				right: [rightStyle.borderTopLeftRadius, rightStyle.borderTopRightRadius, rightStyle.borderBottomRightRadius, rightStyle.borderBottomLeftRadius],
			};
		};

		assert.deepStrictEqual({
			bottomLeft: corners('panel-position-bottom panel-alignment-left'),
			bottomRight: corners('panel-position-bottom panel-alignment-right'),
			bottomJustify: corners('panel-position-bottom panel-alignment-justify'),
			bottomCenter: corners('panel-position-bottom panel-alignment-center'),
			topLeft: corners('panel-position-top panel-alignment-left'),
			topRight: corners('panel-position-top panel-alignment-right'),
			topJustify: corners('panel-position-top panel-alignment-justify'),
			hiddenPanel: corners('panel-position-bottom panel-alignment-justify nopanel'),
			compact: corners('modern-ui-compact panel-position-bottom panel-alignment-justify'),
		}, {
			bottomLeft: { left: ['8px', '0px', '8px', '8px'], right: ['0px', '8px', '8px', '0px'] },
			bottomRight: { left: ['8px', '0px', '0px', '8px'], right: ['0px', '8px', '8px', '8px'] },
			bottomJustify: { left: ['8px', '0px', '8px', '8px'], right: ['0px', '8px', '8px', '8px'] },
			bottomCenter: { left: ['8px', '0px', '0px', '8px'], right: ['0px', '8px', '8px', '0px'] },
			topLeft: { left: ['8px', '8px', '0px', '8px'], right: ['0px', '8px', '8px', '0px'] },
			topRight: { left: ['8px', '0px', '0px', '8px'], right: ['8px', '8px', '8px', '0px'] },
			topJustify: { left: ['8px', '8px', '0px', '8px'], right: ['8px', '8px', '8px', '0px'] },
			hiddenPanel: { left: ['8px', '0px', '0px', '8px'], right: ['0px', '8px', '8px', '0px'] },
			compact: { left: ['0px', '0px', '0px', '0px'], right: ['0px', '0px', '0px', '0px'] },
		});
	});

	test('keeps a gutter between horizontal panels and the right activity bar', () => {
		const root = document.createElement('div');
		root.style.display = 'inline-flex';
		root.style.setProperty('--activity-bar-width', '36px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const panel = appendElement(root, 'part panel bottom');
		panel.style.width = '100px';
		const activityBar = appendElement(root, 'part activitybar right');
		const gap = (layoutClasses: string) => {
			root.className = `monaco-workbench modern-ui floating-panels panel-position-bottom ${layoutClasses}`;
			const panelStyle = getWindow(panel).getComputedStyle(panel);
			const activityBarStyle = getWindow(activityBar).getComputedStyle(activityBar);
			return {
				gap: activityBar.getBoundingClientRect().left - panel.getBoundingClientRect().right,
				panelMarginRight: panelStyle.marginRight,
				activityBarMarginLeft: activityBarStyle.marginLeft,
			};
		};

		assert.deepStrictEqual({
			justified: gap('panel-alignment-justify'),
			rightAligned: gap('panel-alignment-right'),
			sideBarHidden: gap('panel-alignment-justify nosidebar'),
			compact: gap('panel-alignment-justify modern-ui-compact'),
		}, {
			justified: { gap: 4, panelMarginRight: '4px', activityBarMarginLeft: '0px' },
			rightAligned: { gap: 4, panelMarginRight: '4px', activityBarMarginLeft: '0px' },
			sideBarHidden: { gap: 4, panelMarginRight: '0px', activityBarMarginLeft: '4px' },
			compact: { gap: 0, panelMarginRight: '0px', activityBarMarginLeft: '0px' },
		});
	});

	test('centers status bar items within the band that shows the status bar background', () => {
		const measure = (className: string, statusbarHeight: number, statusbarClassName = '', gapAbove = 0) => {
			const root = document.createElement('div');
			root.className = className;
			root.style.setProperty('--vscode-spacing-sizeNone', '0px');
			root.style.setProperty('--vscode-spacing-size20', '2px');
			root.style.setProperty('--vscode-spacing-size40', '4px');
			root.style.setProperty('--vscode-spacing-size60', '6px');
			document.body.appendChild(root);
			store.add(toDisposable(() => root.remove()));

			const statusbar = appendElement(root, `part statusbar ${statusbarClassName}`.trim());
			statusbar.style.width = '240px';
			statusbar.style.height = `${statusbarHeight}px`;
			const items = appendElement(statusbar, 'left-items items-container');
			const item = appendElement(items, 'statusbar-item left');
			const label = appendElement(item, 'statusbar-item-label');

			const statusbarBounds = statusbar.getBoundingClientRect();
			const itemBounds = item.getBoundingClientRect();
			const labelBounds = label.getBoundingClientRect();
			const statusbarStyle = getWindow(statusbar).getComputedStyle(statusbar);

			return {
				paddingTop: statusbarStyle.paddingTop,
				paddingBottom: statusbarStyle.paddingBottom,
				itemHeight: itemBounds.height,
				labelHeight: labelBounds.height,
				centerOffset: itemBounds.top + itemBounds.height / 2 - (statusbarBounds.top - gapAbove + statusbarBounds.bottom) / 2,
			};
		};

		assert.deepStrictEqual({
			defaultDensity: measure('monaco-workbench modern-ui floating-panels', 28),
			defaultDensityShellColored: measure('monaco-workbench modern-ui floating-panels', 28, 'matches-shell-background', 4),
			compactDensity: measure('monaco-workbench modern-ui modern-ui-compact floating-panels', 26),
			compactDensityShellColored: measure('monaco-workbench modern-ui modern-ui-compact floating-panels', 26, 'matches-shell-background'),
			classic: measure('monaco-workbench', 22),
		}, {
			defaultDensity: { paddingTop: '2px', paddingBottom: '2px', itemHeight: 24, labelHeight: 24, centerOffset: 0 },
			defaultDensityShellColored: { paddingTop: '0px', paddingBottom: '4px', itemHeight: 24, labelHeight: 24, centerOffset: 0 },
			compactDensity: { paddingTop: '2px', paddingBottom: '2px', itemHeight: 22, labelHeight: 22, centerOffset: 0 },
			compactDensityShellColored: { paddingTop: '2px', paddingBottom: '2px', itemHeight: 22, labelHeight: 22, centerOffset: 0 },
			classic: { paddingTop: '0px', paddingBottom: '0px', itemHeight: 22, labelHeight: 22, centerOffset: 0 },
		});
	});

	test('preserves status bar item margin exceptions across layout densities', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels');
		root.style.cssText = '--vscode-spacing-size20: 2px; --vscode-spacing-size40: 4px;';
		store.add(toDisposable(() => root.remove()));
		const statusbar = appendElement(root, 'part statusbar');
		const items = appendElement(statusbar, 'left-items items-container');

		const measure = (compact: boolean, itemClasses: string) => {
			root.classList.toggle('modern-ui-compact', compact);
			const item = appendElement(items, `statusbar-item ${itemClasses}`);
			const label = appendElement(item, 'statusbar-item-label');
			const style = getWindow(label).getComputedStyle(label);
			const margins = [style.marginLeft, style.marginRight];
			item.remove();
			return margins;
		};

		const scenarios = {
			simple: '',
			splitLeft: 'compact-left',
			splitMiddle: 'compact-left compact-right',
			splitRight: 'compact-right',
			colored: 'has-background-color',
			coloredSplitLeft: 'has-background-color compact-left',
			coloredSplitRight: 'has-background-color compact-right',
		};
		const measureDensity = (compact: boolean) => Object.fromEntries(
			Object.entries(scenarios).map(([name, classes]) => [name, measure(compact, classes)])
		);

		assert.deepStrictEqual({
			defaultDensity: measureDensity(false),
			compactDensity: measureDensity(true),
		}, {
			defaultDensity: {
				simple: ['3px', '3px'],
				splitLeft: ['0px', '5px'],
				splitMiddle: ['0px', '0px'],
				splitRight: ['5px', '0px'],
				colored: ['0px', '0px'],
				coloredSplitLeft: ['0px', '0px'],
				coloredSplitRight: ['0px', '0px'],
			},
			compactDensity: {
				simple: ['2px', '2px'],
				splitLeft: ['0px', '5px'],
				splitMiddle: ['0px', '0px'],
				splitRight: ['5px', '0px'],
				colored: ['0px', '0px'],
				coloredSplitLeft: ['0px', '0px'],
				coloredSplitRight: ['0px', '0px'],
			},
		});
	});

	test('keeps colored edge item hover surfaces flush with symmetric label padding', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels');
		root.style.cssText = '--vscode-spacing-sizeNone: 0px; --vscode-spacing-size40: 4px; --vscode-spacing-size60: 6px; --vscode-spacing-size80: 8px;';
		store.add(toDisposable(() => root.remove()));
		const statusbar = appendElement(root, 'part statusbar');
		const items = appendElement(statusbar, 'left-items items-container');

		const measure = (compact: boolean, alignment: 'left' | 'right', colored: boolean, joinedClass?: 'compact-left' | 'compact-right') => {
			root.classList.toggle('modern-ui-compact', compact);
			const edgeClass = alignment === 'left' ? 'first-visible-item' : 'last-visible-item';
			const item = appendElement(items, `statusbar-item ${alignment} ${edgeClass}${colored ? ' has-background-color' : ''}${joinedClass ? ` ${joinedClass}` : ''}`);
			const label = appendElement(item, 'statusbar-item-label');
			const itemStyle = getWindow(item).getComputedStyle(item);
			const labelStyle = getWindow(label).getComputedStyle(label);
			const geometry = {
				itemPaddingLeft: itemStyle.paddingLeft,
				itemPaddingRight: itemStyle.paddingRight,
				labelPaddingLeft: labelStyle.paddingLeft,
				labelPaddingRight: labelStyle.paddingRight,
			};
			item.remove();
			return geometry;
		};

		assert.deepStrictEqual({
			defaultDensity: {
				standardLeftLeadingPadding: (() => {
					const geometry = measure(false, 'left', false);
					return [geometry.itemPaddingLeft, geometry.labelPaddingLeft];
				})(),
				coloredLeft: measure(false, 'left', true),
				coloredLeftJoinedRight: measure(false, 'left', true, 'compact-right'),
				coloredRight: measure(false, 'right', true),
				coloredRightJoinedLeft: measure(false, 'right', true, 'compact-left'),
			},
			compactDensity: {
				coloredLeft: measure(true, 'left', true),
				coloredLeftJoinedRight: measure(true, 'left', true, 'compact-right'),
				coloredRight: measure(true, 'right', true),
				coloredRightJoinedLeft: measure(true, 'right', true, 'compact-left'),
			},
		}, {
			defaultDensity: {
				standardLeftLeadingPadding: ['0px', '6px'],
				coloredLeft: { itemPaddingLeft: '0px', itemPaddingRight: '0px', labelPaddingLeft: '6px', labelPaddingRight: '6px' },
				coloredLeftJoinedRight: { itemPaddingLeft: '0px', itemPaddingRight: '0px', labelPaddingLeft: '6px', labelPaddingRight: '6px' },
				coloredRight: { itemPaddingLeft: '0px', itemPaddingRight: '0px', labelPaddingLeft: '6px', labelPaddingRight: '6px' },
				coloredRightJoinedLeft: { itemPaddingLeft: '0px', itemPaddingRight: '0px', labelPaddingLeft: '6px', labelPaddingRight: '6px' },
			},
			compactDensity: {
				coloredLeft: { itemPaddingLeft: '0px', itemPaddingRight: '0px', labelPaddingLeft: '4px', labelPaddingRight: '4px' },
				coloredLeftJoinedRight: { itemPaddingLeft: '0px', itemPaddingRight: '0px', labelPaddingLeft: '4px', labelPaddingRight: '4px' },
				coloredRight: { itemPaddingLeft: '0px', itemPaddingRight: '0px', labelPaddingLeft: '4px', labelPaddingRight: '4px' },
				coloredRightJoinedLeft: { itemPaddingLeft: '0px', itemPaddingRight: '0px', labelPaddingLeft: '4px', labelPaddingRight: '4px' },
			},
		});
	});

	test('compact status bar keeps its horizontal padding independently of the panel perimeter', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-compact floating-panels');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		store.add(toDisposable(() => root.remove()));
		const statusbar = appendElement(root, 'part statusbar');
		const padding = (activitybarClasses: string) => {
			root.className = `monaco-workbench modern-ui modern-ui-compact floating-panels ${activitybarClasses}`;
			const style = getWindow(statusbar).getComputedStyle(statusbar);
			return [style.paddingLeft, style.paddingRight];
		};

		assert.deepStrictEqual({
			activitybarVisible: padding(''),
			activitybarCompact: padding('activitybar-compact'),
			activitybarHidden: padding('noactivitybar'),
			compactActivitybarHidden: padding('activitybar-compact noactivitybar'),
		}, {
			activitybarVisible: ['8px', '8px'],
			activitybarCompact: ['4px', '4px'],
			activitybarHidden: ['4px', '4px'],
			compactActivitybarHidden: ['4px', '4px'],
		});
	});

	test('uses frame clipping for docked status bar corners and keeps floating corners concentric with the native frame', () => {
		const root = appendElement(document.body, 'monaco-workbench');
		store.add(toDisposable(() => root.remove()));
		const statusbar = appendElement(root, 'part statusbar');
		const leftItems = appendElement(statusbar, 'items-container left-items');
		const left = appendElement(leftItems, 'statusbar-item left first-visible-item');
		const leftLabel = appendElement(left, 'statusbar-item-label');
		const inner = appendElement(leftItems, 'statusbar-item left');
		const innerLabel = appendElement(inner, 'statusbar-item-label');
		const right = appendElement(appendElement(statusbar, 'items-container right-items'), 'statusbar-item right last-visible-item');
		const rightLabel = appendElement(right, 'statusbar-item-label');
		const measure = (classes: string, horizontal: boolean) => {
			root.className = `monaco-workbench modern-ui ${classes}`;
			statusbar.classList.toggle('activitybar-horizontal', horizontal);
			root.style.cssText = '--vscode-cornerRadius-small: 4px; --vscode-spacing-sizeNone: 0px; --vscode-spacing-size20: 2px; --vscode-spacing-size40: 4px; --vscode-spacing-size120: 12px; --window-corner-radius: 16px;';
			const style = (element: HTMLElement) => getWindow(element).getComputedStyle(element);
			return [
				style(left).borderBottomLeftRadius,
				style(leftLabel).borderBottomLeftRadius,
				style(right).borderBottomRightRadius,
				style(rightLabel).borderBottomRightRadius,
			];
		};
		const standard = ['4px', '4px', '4px', '4px'];
		const floating = ['12px 14px', '12px 14px', '12px 14px', '12px 14px'];
		const docked = ['0px', '0px', '0px', '0px'];

		assert.deepStrictEqual({
			dockedHorizontal: measure('mac noactivitybar', true),
			dockedVertical: measure('mac', false),
			dockedHidden: measure('mac noactivitybar', false),
			floatingHorizontal: measure('mac floating-panels noactivitybar', true),
			floatingCompactHorizontal: measure('mac floating-panels modern-ui-compact noactivitybar', true),
			floatingVerticalLeft: measure('mac floating-panels', false),
			floatingVerticalRight: measure('mac floating-panels activitybar-right', false),
			floatingCompactRail: measure('mac floating-panels activitybar-compact', false),
			floatingCompactDensityVertical: measure('mac floating-panels modern-ui-compact', false),
			floatingHidden: measure('mac floating-panels noactivitybar', false),
			fullscreen: measure('mac floating-panels noactivitybar fullscreen', true),
			web: measure('mac floating-panels noactivitybar web', true),
			nonMac: measure('floating-panels noactivitybar', true),
			inner: (() => {
				measure('mac floating-panels noactivitybar', true);
				return [getWindow(inner).getComputedStyle(inner).borderBottomLeftRadius, getWindow(innerLabel).getComputedStyle(innerLabel).borderBottomLeftRadius];
			})(),
		}, {
			dockedHorizontal: docked,
			dockedVertical: standard,
			dockedHidden: standard,
			floatingHorizontal: floating,
			floatingCompactHorizontal: floating,
			floatingVerticalLeft: standard,
			floatingVerticalRight: standard,
			floatingCompactRail: standard,
			floatingCompactDensityVertical: standard,
			floatingHidden: standard,
			fullscreen: standard,
			web: standard,
			nonMac: standard,
			inner: ['4px', '4px'],
		});
	});

	test('updates status bar edge corners when the activity bar position changes', async () => {
		const configurationService = new TestConfigurationService({
			[LayoutSettings.ACTIVITY_BAR_LOCATION]: ActivityBarPosition.TOP,
		});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		const root = appendElement(document.body, 'monaco-workbench modern-ui mac floating-panels noactivitybar');
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = '--vscode-cornerRadius-small: 4px; --vscode-spacing-sizeNone: 0px; --vscode-spacing-size20: 2px; --vscode-spacing-size40: 4px; --vscode-spacing-size120: 12px; --window-corner-radius: 16px;';
		const container = appendElement(root, 'part statusbar');
		const entries = store.add(new DisposableStore());
		const part = store.add(instantiationService.createInstance(MainStatusbarPart));
		part.create(container);
		entries.add(part.addEntry({ name: 'Left', text: 'Left', ariaLabel: 'Left' }, 'test.left', StatusbarAlignment.LEFT, 1));
		entries.add(part.addEntry({ name: 'Right', text: 'Right', ariaLabel: 'Right' }, 'test.right', StatusbarAlignment.RIGHT, 1));
		const left = container.querySelector<HTMLElement>('.statusbar-item.left');
		const right = container.querySelector<HTMLElement>('.statusbar-item.right');
		assert.ok(left && right);

		const measure = () => [
			getWindow(left).getComputedStyle(left).borderBottomLeftRadius,
			getWindow(right).getComputedStyle(right).borderBottomRightRadius,
		];
		const radii = [measure()];
		for (const position of [ActivityBarPosition.DEFAULT, ActivityBarPosition.HIDDEN, ActivityBarPosition.BOTTOM]) {
			await configurationService.setUserConfiguration(LayoutSettings.ACTIVITY_BAR_LOCATION, position);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([LayoutSettings.ACTIVITY_BAR_LOCATION]),
				change: { keys: [LayoutSettings.ACTIVITY_BAR_LOCATION], overrides: [] },
				affectsConfiguration: key => key === LayoutSettings.ACTIVITY_BAR_LOCATION,
			});
			radii.push(measure());
		}

		assert.deepStrictEqual(radii, [
			['12px 14px', '12px 14px'],
			['4px', '4px'],
			['4px', '4px'],
			['12px 14px', '12px 14px'],
		]);
	});

	test('aligns status bar edge icons with activity icons symmetrically across densities', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels');
		root.style.cssText = 'position: relative; width: 400px; height: 200px; --vscode-spacing-sizeNone: 0px; --vscode-spacing-size20: 2px; --vscode-spacing-size40: 4px; --vscode-spacing-size60: 6px; --vscode-spacing-size80: 8px; --vscode-spacing-size120: 12px;';
		store.add(toDisposable(() => root.remove()));
		const activitybar = appendElement(root, 'part activitybar left');
		activitybar.style.cssText = 'position: absolute; top: 0; left: 0;';
		const content = appendElement(activitybar, 'content');
		const composite = appendElement(content, 'composite-bar');
		const actionbar = appendElement(composite, 'monaco-action-bar');
		const action = appendElement(appendElement(actionbar, 'actions-container'), 'action-item');
		const activityIcon = appendElement(action, 'action-label codicon codicon-settings-gear');
		const statusbar = appendElement(root, 'part statusbar');
		statusbar.style.cssText = 'position: absolute; bottom: 0; width: 400px;';
		const leftItems = appendElement(statusbar, 'items-container left-items');
		const rightItems = appendElement(statusbar, 'items-container right-items');
		const createEdgeIcon = (items: HTMLElement, classes: string) => {
			const item = appendElement(items, `statusbar-item ${classes}`);
			const label = appendElement(item, 'statusbar-item-label');
			const icon = appendElement(label, 'codicon codicon-source-control');
			icon.style.cssText = 'width: 16px; flex-shrink: 0;';
			return { item, icon };
		};
		const left = createEdgeIcon(leftItems, 'left first-visible-item');
		const right = createEdgeIcon(rightItems, 'right last-visible-item');
		const center = (element: HTMLElement) => {
			const bounds = element.getBoundingClientRect();
			return bounds.left + bounds.width / 2;
		};
		const measure = (compactDensity: boolean, compactActivitybar: boolean) => {
			root.classList.toggle('modern-ui-compact', compactDensity);
			root.classList.toggle('activitybar-compact', compactActivitybar);
			activitybar.classList.toggle('compact', compactActivitybar);
			activitybar.style.setProperty('--activity-bar-width', compactActivitybar ? '28px' : '36px');
			const measureEdges = (classes: string) => {
				left.item.className = `statusbar-item left first-visible-item ${classes}`;
				right.item.className = `statusbar-item right last-visible-item ${classes}`;
				const bounds = statusbar.getBoundingClientRect();
				return {
					leftOffset: center(left.icon) - center(activityIcon),
					rightOffset: bounds.right - center(right.icon) - (center(activityIcon) - bounds.left),
				};
			};
			return {
				standard: measureEdges(''),
				colored: measureEdges('has-background-color'),
				joined: measureEdges('has-background-color compact-left compact-right'),
			};
		};
		const aligned = {
			standard: { leftOffset: 0, rightOffset: 0 },
			colored: { leftOffset: 0, rightOffset: 0 },
			joined: { leftOffset: 0, rightOffset: 0 },
		};

		assert.deepStrictEqual({
			defaultDensity: measure(false, false),
			defaultDensityCompactActivitybar: measure(false, true),
			compactDensity: measure(true, false),
			compactDensityCompactActivitybar: measure(true, true),
		}, {
			defaultDensity: aligned,
			defaultDensityCompactActivitybar: aligned,
			compactDensity: aligned,
			compactDensityCompactActivitybar: aligned,
		});
	});

	test('keeps floating rail overlays anchored to the viewport', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.height = '200px';
		root.style.display = 'inline-flex';
		root.style.setProperty('--activity-bar-action-height', '36px');
		root.style.setProperty('--activity-bar-width', '36px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size60', '6px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const activityBar = appendElement(root, 'part activitybar left');
		const content = appendElement(activityBar, 'content');
		const menubar = appendElement(content, 'menubar compact');
		const menuButton = appendElement(menubar, 'menubar-menu-button open');
		const menu = appendElement(menuButton, 'menubar-menu-items-holder monaco-menu-container');
		menu.style.top = '120px';
		menu.style.left = '240px';
		menu.style.width = '200px';
		menu.style.height = '160px';

		const activityBarBounds = activityBar.getBoundingClientRect();
		const menuBounds = menu.getBoundingClientRect();
		const menuBarStyle = getWindow(menubar).getComputedStyle(menubar);

		assert.deepStrictEqual({
			position: getWindow(menu).getComputedStyle(menu).position,
			menuBarHeight: menubar.clientHeight,
			menuBarComputedHeight: menuBarStyle.height,
			menuBarDisplay: menuBarStyle.display,
			menuBarPaddingTop: menuBarStyle.paddingTop,
			top: menuBounds.top,
			left: menuBounds.left,
			width: menuBounds.width,
			leavesRail: menuBounds.left > activityBarBounds.right,
		}, {
			position: 'fixed',
			menuBarHeight: 39,
			menuBarComputedHeight: '39px',
			menuBarDisplay: 'flex',
			menuBarPaddingTop: '3px',
			top: 120,
			left: 240,
			width: 200,
			leavesRail: true,
		});
	});

	for (const { name, classes, gap, applicationScrollbarZIndex } of [
		{ name: 'default density', classes: 'modern-ui floating-panels', gap: 8, applicationScrollbarZIndex: '0' },
		{ name: 'compact density', classes: 'modern-ui floating-panels modern-ui-compact', gap: 4, applicationScrollbarZIndex: '0' },
		{ name: 'compact activity bar', classes: 'modern-ui floating-panels activitybar-compact', gap: 0, applicationScrollbarZIndex: '0' },
		{ name: 'classic layout', classes: '', gap: 0, applicationScrollbarZIndex: '11' },
	]) {
		test(`keeps compact application menu spacing independent of the activity rail in ${name}`, async () => {
			const root = document.createElement('div');
			root.className = `monaco-workbench ${classes}`;
			root.style.height = '400px';
			root.style.setProperty('--activity-bar-width', '36px');
			root.style.setProperty('--activity-bar-action-height', '36px');
			root.style.setProperty('--activity-bar-action-gap', `${gap}px`);
			root.style.setProperty('--vscode-spacing-sizeNone', '0px');
			root.style.setProperty('--vscode-spacing-size20', '2px');
			root.style.setProperty('--vscode-spacing-size40', '4px');
			root.style.setProperty('--vscode-spacing-size60', '6px');
			root.style.setProperty('--vscode-spacing-size80', '8px');
			document.body.appendChild(root);
			const disposables = new DisposableStore();
			store.add(combinedDisposable(disposables, toDisposable(() => root.remove())));

			const activityBar = appendElement(root, `part activitybar left${name === 'compact activity bar' ? ' compact' : ''}`);
			const content = appendElement(activityBar, 'content');
			const menubar = appendElement(content, 'menubar');
			const rail = disposables.add(new ActionBar(appendElement(content, 'composite-bar'), { orientation: ActionsOrientation.VERTICAL }));
			rail.push([
				disposables.add(new Action('explorer', 'Explorer')),
				disposables.add(new Action('search', 'Search')),
			]);
			const actions = [
				disposables.add(new Action('undo', 'Undo')),
				disposables.add(new Action('redo', 'Redo')),
				new Separator(),
				disposables.add(new Action('cut', 'Cut')),
				disposables.add(new Action('copy', 'Copy')),
			];
			const menuBar = new MenuBar(menubar, {
				visibility: 'compact',
				compactMode: { horizontal: HorizontalDirection.Right, vertical: VerticalDirection.Below },
			}, unthemedMenuStyles);
			disposables.add(combinedDisposable(toDisposable(() => menuBar.blur()), menuBar));
			menuBar.push([
				{ label: 'Edit', actions },
				{ label: 'View', actions: [] },
				{ label: 'Help', actions: [] },
			]);
			menuBar.update();
			await new Promise<void>(resolve => disposables.add(scheduleAtNextAnimationFrame(getWindow(root), () => resolve())));
			menuBar.toggleFocus();
			menubar.querySelector<HTMLElement>('.menubar-menu-button')!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));

			const applicationMenu = menubar.querySelector<HTMLElement>('.monaco-menu');
			assert.ok(applicationMenu);
			applicationMenu.querySelector<HTMLElement>('.action-menu-item')!.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', keyCode: 39, bubbles: true }));
			const submenu = applicationMenu.querySelector<HTMLElement>('.monaco-submenu .monaco-menu');
			assert.ok(submenu);
			const applicationScrollableElement = applicationMenu.parentElement;
			assert.ok(applicationScrollableElement);
			const applicationScrollbar = applicationScrollableElement.querySelector<HTMLElement>(':scope > .scrollbar.vertical');
			assert.ok(applicationScrollbar);
			applicationScrollbar.classList.add('visible');
			const submenuContainer = submenu.closest<HTMLElement>('.monaco-submenu');
			assert.ok(submenuContainer);
			const submenuScrollableElement = submenu.parentElement;
			assert.ok(submenuScrollableElement);
			const submenuScrollbar = submenuScrollableElement.querySelector<HTMLElement>(':scope > .scrollbar.vertical');
			assert.ok(submenuScrollbar);
			submenuScrollbar.classList.add('visible');

			const referenceHost = appendElement(root, 'reference-menu');
			disposables.add(new Menu(referenceHost, actions, {}, unthemedMenuStyles));
			const referenceMenu = referenceHost.querySelector<HTMLElement>('.monaco-menu')!;
			const menuGeometry = (menu: HTMLElement) => {
				const items = [...menu.querySelector('.actions-container')!.children];
				const top = items[0].getBoundingClientRect().top;
				return items.map(item => ({
					height: item.getBoundingClientRect().height,
					offset: item.getBoundingClientRect().top - top,
					marginTop: getWindow(menu).getComputedStyle(item).marginTop,
				}));
			};
			const applicationRows = menuGeometry(applicationMenu);
			const railItems = content.querySelectorAll<HTMLElement>('.composite-bar .action-item');
			assert.deepStrictEqual({
				railGap: getWindow(root).getComputedStyle(railItems[1]).marginTop,
				applicationMargins: applicationRows.map(row => row.marginTop),
				applicationRowStep: applicationRows[1].offset,
				applicationScrollbarZIndex: getWindow(applicationScrollbar).getComputedStyle(applicationScrollbar).zIndex,
				submenu: menuGeometry(submenu),
				submenuContainerZIndex: getWindow(submenuContainer).getComputedStyle(submenuContainer).zIndex,
				submenuScrollbarZIndex: getWindow(submenuScrollbar).getComputedStyle(submenuScrollbar).zIndex,
			}, {
				railGap: `${gap}px`,
				applicationMargins: ['0px', '0px', '0px'],
				applicationRowStep: 24,
				applicationScrollbarZIndex,
				submenu: menuGeometry(referenceMenu),
				submenuContainerZIndex: '1',
				submenuScrollbarZIndex: '11',
			});
		});
	}

	test('styles focused and open compact application menu states', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.setProperty('--activity-bar-action-height', '36px');
		root.style.setProperty('--vscode-codiconFontSize', '16px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-menubar-selectionBorder', '#123456');
		root.style.setProperty('--vscode-modernActivityBarItem-hoverBackground', '#234567');
		root.style.setProperty('--vscode-modernActivityBarItem-hoverForeground', '#345678');
		root.style.setProperty('--vscode-modernActivityBarItem-activeBackground', '#456789');
		root.style.setProperty('--vscode-modernActivityBarItem-activeForeground', '#56789a');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const activityBar = appendElement(root, 'part activitybar left');
		const content = appendElement(activityBar, 'content');
		const menubar = appendElement(content, 'menubar compact');
		const menuButton = appendElement(menubar, 'menubar-menu-button');
		menuButton.tabIndex = 0;
		const target = appendElement(menuButton, 'menubar-menu-title toolbar-toggle-more');
		const targetWindow = getWindow(target);
		const targetStyles = () => {
			const style = targetWindow.getComputedStyle(target);
			return {
				buttonBackgroundColor: targetWindow.getComputedStyle(menuButton).backgroundColor,
				backgroundColor: style.backgroundColor,
				color: style.color,
				outlineColor: style.outlineColor,
				outlineStyle: style.outlineStyle,
				outlineWidth: style.outlineWidth,
			};
		};

		// The headless runner cannot activate :focus; .open exercises the shared focus/open selectors.
		menuButton.classList.add('open');
		const focusAndOpen = targetStyles();
		root.classList.add('hc-black');
		root.style.setProperty('--vscode-menubar-selectionBorder', '#abcdef');
		const highContrastFocusAndOpen = targetStyles();

		assert.deepStrictEqual({
			fontSize: targetWindow.getComputedStyle(target).fontSize,
			focusAndOpen,
			highContrastFocusAndOpen,
		}, {
			fontSize: '16px',
			focusAndOpen: {
				buttonBackgroundColor: 'rgba(0, 0, 0, 0)',
				backgroundColor: 'rgb(69, 103, 137)',
				color: 'rgb(86, 120, 154)',
				outlineColor: 'rgb(18, 52, 86)',
				outlineStyle: 'solid',
				outlineWidth: '1px',
			},
			highContrastFocusAndOpen: {
				buttonBackgroundColor: 'rgba(0, 0, 0, 0)',
				backgroundColor: 'rgb(69, 103, 137)',
				color: 'rgb(86, 120, 154)',
				outlineColor: 'rgb(171, 205, 239)',
				outlineStyle: 'solid',
				outlineWidth: '1px',
			},
		});
	});

	test('uses the editor surface border color', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.setProperty('--vscode-editor-border', '#123456');
		root.style.setProperty('--vscode-surface-border', '#654321');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const grid = appendElement(root, 'monaco-grid-view');
		const editor = appendElement(grid, 'part editor');
		const contribution = colorRegistry.getColors().find(color => color.id === EDITOR_BORDER);

		assert.deepStrictEqual({
			registeredDefault: contribution?.defaults,
			borderColor: getWindow(editor).getComputedStyle(editor).borderColor,
		}, {
			registeredDefault: SURFACE_BORDER,
			borderColor: 'rgb(18, 52, 86)',
		});
	});

	test('compact editor tab strips meet the shared left border without an extra inset', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs floating-panels');
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-spacing-sizeNone: 0px; --vscode-spacing-size40: 4px; --vscode-editor-border: #123456; --vscode-editorGroup-border: #123456;';
		store.add(toDisposable(() => root.remove()));
		const grid = appendElement(root, 'monaco-grid-view');
		const editor = appendElement(grid, 'part editor editor-tabs-multiple');
		editor.style.cssText = 'width: 500px; height: 300px;';
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		appendElement(title, 'tabs-and-actions-container');
		const modalEditor = appendElement(grid, 'part editor modal-editor-part');
		modalEditor.style.border = '1px solid';
		const auxiliaryContainer = appendElement(root, 'auxiliary-container');
		const auxiliaryEditor = appendElement(appendElement(auxiliaryContainer, 'monaco-grid-view'), 'part editor');
		const targetWindow = getWindow(root);

		for (const theme of ['vs-dark', 'vs', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const connected of [false, true]) {
				root.classList.toggle('modern-ui-connected-editor-tabs', connected);
				const measure = (compact: boolean, outerLeft: boolean) => {
					root.classList.toggle('modern-ui-compact', compact);
					editor.classList.toggle('floating-editor-outer-left', outerLeft);
					const style = targetWindow.getComputedStyle(editor);
					return {
						tabStripInset: title.getBoundingClientRect().left - editor.getBoundingClientRect().left,
						borderWidths: [style.borderLeftWidth, style.borderRightWidth, style.borderTopWidth, style.borderBottomWidth],
						modalLeftBorder: targetWindow.getComputedStyle(modalEditor).borderLeftWidth,
						auxiliaryLeftBorder: targetWindow.getComputedStyle(auxiliaryEditor).borderLeftWidth,
					};
				};
				const framed = {
					tabStripInset: 1,
					borderWidths: ['1px', '1px', '1px', '1px'],
					modalLeftBorder: '1px',
					auxiliaryLeftBorder: '1px',
				};
				assert.deepStrictEqual({
					default: measure(false, false),
					compactShared: measure(true, false),
					compactOuter: measure(true, true),
					restoredDefault: measure(false, false),
				}, {
					default: framed,
					compactShared: { ...framed, tabStripInset: 0, borderWidths: ['0px', '1px', '1px', '1px'] },
					compactOuter: framed,
					restoredDefault: framed,
				}, `${theme}, connected: ${connected}`);
			}
			root.classList.remove(theme);
		}
	});

	test('uses the modern activity bar border color', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.setProperty('--vscode-modernActivityBar-border', '#123456');
		root.style.setProperty('--vscode-surface-border', '#654321');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const grid = appendElement(root, 'monaco-grid-view');
		const activityBar = appendElement(grid, 'part activitybar left');
		const sideBar = appendElement(grid, 'part sidebar left');
		const contribution = colorRegistry.getColors().find(color => color.id === MODERN_ACTIVITY_BAR_BORDER);

		assert.deepStrictEqual({
			registeredDefault: contribution?.defaults,
			activityBarBorder: getWindow(activityBar).getComputedStyle(activityBar).borderColor,
			// The other cards keep the shared surface border, minus the edge they give up
			// to the rail as the shared seam.
			sideBarBorder: getWindow(sideBar).getComputedStyle(sideBar).borderColor,
		}, {
			registeredDefault: SURFACE_BORDER,
			activityBarBorder: 'rgb(18, 52, 86)',
			sideBarBorder: 'rgb(101, 67, 33) rgb(101, 67, 33) rgb(101, 67, 33) rgba(0, 0, 0, 0)',
		});
	});

	test('uses the modern panel border color', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.setProperty('--vscode-modernPanel-border', '#123456');
		root.style.setProperty('--vscode-surface-border', '#654321');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const grid = appendElement(root, 'monaco-grid-view');
		const panel = appendElement(grid, 'part panel bottom');
		const contribution = colorRegistry.getColors().find(color => color.id === MODERN_PANEL_BORDER);
		const panelBorder = getWindow(panel).getComputedStyle(panel).borderColor;

		root.classList.add('modern-ui-compact');

		assert.deepStrictEqual({
			registeredDefault: contribution?.defaults,
			panelBorder,
			compactPanelStroke: getWindow(panel).getComputedStyle(panel).getPropertyValue('--modern-ui-floating-card-stroke-color'),
		}, {
			registeredDefault: SURFACE_BORDER,
			panelBorder: 'rgb(18, 52, 86)',
			compactPanelStroke: '#123456',
		});
	});

	test('uses optional modern side bar colors only while Modern UI is enabled', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels');
		root.style.cssText = [
			'--vscode-sideBar-background: #111111',
			'--vscode-sideBar-foreground: #EEEEEE',
			'--vscode-surface-background: #333333',
			'--vscode-surface-foreground: #DDDDDD',
			'--vscode-surface-border: #555555',
			'--vscode-modernSideBar-background: #123456',
			'--vscode-modernSideBar-foreground: #FFFFFF',
			'--vscode-modernSideBar-border: #345678',
			'--vscode-strokeThickness: 1px',
		].join(';');
		store.add(toDisposable(() => root.remove()));

		const sideBar = appendElement(root, 'part sidebar left');
		const auxiliaryBar = appendElement(root, 'part auxiliarybar right');
		const sideBarColorProbe = appendElement(sideBar, 'side-bar-color-probe');
		sideBarColorProbe.style.cssText = 'background-color: var(--vscode-sideBar-background); color: var(--vscode-sideBar-foreground);';
		const auxiliaryColorProbe = appendElement(auxiliaryBar, 'side-bar-color-probe');
		auxiliaryColorProbe.style.cssText = 'background-color: var(--vscode-sideBar-background); color: var(--vscode-sideBar-foreground);';
		const targetWindow = getWindow(root);
		const contributionDefaults = [MODERN_SIDE_BAR_BACKGROUND, MODERN_SIDE_BAR_FOREGROUND, MODERN_SIDE_BAR_BORDER]
			.map(id => colorRegistry.getColors().find(color => color.id === id)?.defaults);
		const readColors = () => ({
			sideBarBackground: targetWindow.getComputedStyle(sideBar).backgroundColor,
			sideBarForeground: targetWindow.getComputedStyle(sideBar).color,
			sideBarProbe: [
				targetWindow.getComputedStyle(sideBarColorProbe).backgroundColor,
				targetWindow.getComputedStyle(sideBarColorProbe).color,
			],
			auxiliaryBackground: targetWindow.getComputedStyle(auxiliaryBar).backgroundColor,
			auxiliaryForeground: targetWindow.getComputedStyle(auxiliaryBar).color,
			auxiliaryProbe: [
				targetWindow.getComputedStyle(auxiliaryColorProbe).backgroundColor,
				targetWindow.getComputedStyle(auxiliaryColorProbe).color,
			],
			sideBarBorder: targetWindow.getComputedStyle(sideBar).borderColor,
			auxiliaryBorder: targetWindow.getComputedStyle(auxiliaryBar).borderColor,
		});

		assert.deepStrictEqual({
			contributionDefaults,
			customized: readColors(),
			compactStroke: (() => {
				root.classList.add('modern-ui-compact');
				return targetWindow.getComputedStyle(sideBar).getPropertyValue('--modern-ui-floating-card-stroke-color').trim();
			})(),
		}, {
			contributionDefaults: Array.from({ length: 3 }, () => ({ dark: null, light: null, hcDark: null, hcLight: null })),
			customized: {
				sideBarBackground: 'rgb(18, 52, 86)',
				sideBarForeground: 'rgb(255, 255, 255)',
				sideBarProbe: ['rgb(18, 52, 86)', 'rgb(255, 255, 255)'],
				auxiliaryBackground: 'rgb(18, 52, 86)',
				auxiliaryForeground: 'rgb(255, 255, 255)',
				auxiliaryProbe: ['rgb(18, 52, 86)', 'rgb(255, 255, 255)'],
				sideBarBorder: 'rgb(52, 86, 120) rgb(52, 86, 120) rgb(52, 86, 120) rgba(0, 0, 0, 0)',
				auxiliaryBorder: 'rgb(52, 86, 120)',
			},
			compactStroke: '#345678',
		});

		root.classList.remove('modern-ui-compact');
		root.style.setProperty('--vscode-modernSideBar-background', 'var(--vscode-modernSideBar-background)');
		root.style.setProperty('--vscode-modernSideBar-foreground', 'var(--vscode-modernSideBar-foreground)');
		root.style.setProperty('--vscode-modernSideBar-border', 'var(--vscode-modernSideBar-border)');
		assert.deepStrictEqual(readColors(), {
			sideBarBackground: 'rgb(51, 51, 51)',
			sideBarForeground: 'rgb(238, 238, 238)',
			sideBarProbe: ['rgb(17, 17, 17)', 'rgb(238, 238, 238)'],
			auxiliaryBackground: 'rgb(17, 17, 17)',
			auxiliaryForeground: 'rgb(238, 238, 238)',
			auxiliaryProbe: ['rgb(17, 17, 17)', 'rgb(238, 238, 238)'],
			sideBarBorder: 'rgb(85, 85, 85) rgb(85, 85, 85) rgb(85, 85, 85) rgba(0, 0, 0, 0)',
			auxiliaryBorder: 'rgb(85, 85, 85)',
		});

		root.style.setProperty('--vscode-modernSideBar-background', '#123456');
		root.style.setProperty('--vscode-modernSideBar-foreground', '#FFFFFF');
		root.style.setProperty('--vscode-modernSideBar-border', '#345678');
		root.classList.remove('modern-ui');
		assert.deepStrictEqual({
			sideBarBackground: targetWindow.getComputedStyle(sideBar).backgroundColor,
			sideBarForeground: targetWindow.getComputedStyle(sideBar).color,
			sideBarProbe: [
				targetWindow.getComputedStyle(sideBarColorProbe).backgroundColor,
				targetWindow.getComputedStyle(sideBarColorProbe).color,
			],
			auxiliaryBackground: targetWindow.getComputedStyle(auxiliaryBar).backgroundColor,
			sideBarBorder: targetWindow.getComputedStyle(sideBar).borderColor,
			auxiliaryBorder: targetWindow.getComputedStyle(auxiliaryBar).borderColor,
		}, {
			sideBarBackground: 'rgb(51, 51, 51)',
			sideBarForeground: 'rgb(221, 221, 221)',
			sideBarProbe: ['rgb(17, 17, 17)', 'rgb(238, 238, 238)'],
			auxiliaryBackground: 'rgb(17, 17, 17)',
			sideBarBorder: 'rgb(85, 85, 85) rgb(85, 85, 85) rgb(85, 85, 85) rgba(0, 0, 0, 0)',
			auxiliaryBorder: 'rgb(85, 85, 85)',
		});

		const standardRoot = appendElement(document.body, 'monaco-workbench modern-ui');
		standardRoot.style.cssText = root.style.cssText;
		store.add(toDisposable(() => standardRoot.remove()));
		const standardSideBar = appendElement(standardRoot, 'part sidebar');
		const standardAuxiliaryBar = appendElement(standardRoot, 'part auxiliarybar');
		assert.deepStrictEqual([
			standardSideBar,
			standardAuxiliaryBar,
		].map(part => ({
			background: targetWindow.getComputedStyle(part).backgroundColor,
			foreground: targetWindow.getComputedStyle(part).color,
			border: targetWindow.getComputedStyle(part).borderColor,
		})), [
			{ background: 'rgb(18, 52, 86)', foreground: 'rgb(255, 255, 255)', border: 'rgb(52, 86, 120)' },
			{ background: 'rgb(18, 52, 86)', foreground: 'rgb(255, 255, 255)', border: 'rgb(52, 86, 120)' },
		]);

		standardRoot.style.removeProperty('--vscode-modernSideBar-foreground');
		standardRoot.style.removeProperty('--vscode-sideBar-foreground');
		standardRoot.style.setProperty('--vscode-foreground', '#ABCDEF');
		assert.deepStrictEqual([standardSideBar, standardAuxiliaryBar].map(part => targetWindow.getComputedStyle(part).color), ['rgb(171, 205, 239)', 'rgb(171, 205, 239)']);
		standardRoot.classList.add('floating-panels');
		assert.deepStrictEqual([standardSideBar, standardAuxiliaryBar].map(part => targetWindow.getComputedStyle(part).color), ['rgb(221, 221, 221)', 'rgb(221, 221, 221)']);
	});

	test('composites translucent modern side bar backgrounds once and restores the theme', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', {
			'sideBar.background': '#101010',
			'editor.background': '#FFFFFF',
		});
		const style = document.createElement('style');
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));
		const root = appendElement(document.body, 'sidebar-compositing-theme monaco-workbench modern-ui floating-panels');
		store.add(toDisposable(() => root.remove()));
		const surfaces = ['sidebar', 'auxiliarybar'].map(part => {
			const sidebar = appendElement(root, `part ${part}`);
			sidebar.style.backgroundColor = '#101010';
			const pane = appendElement(appendElement(sidebar, 'monaco-pane-view'), 'pane');
			const rows = appendElement(pane, 'monaco-list-rows');
			rows.style.backgroundColor = 'var(--vscode-sideBar-background)';
			return [sidebar, pane, rows];
		});
		const read = (customizations: { [id: string]: string }, modern: boolean) => {
			theme.setCustomColors(customizations);
			style.textContent = generateColorThemeCSS(theme, '.sidebar-compositing-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			root.classList.toggle('modern-ui', modern);
			return surfaces.map(elements => elements.map(element => getWindow(element).getComputedStyle(element).backgroundColor));
		};

		assert.deepStrictEqual({
			original: read({}, true),
			translucent: read({ [MODERN_SIDE_BAR_BACKGROUND]: '#FF000080' }, true),
			changedBase: read({ [MODERN_SIDE_BAR_BACKGROUND]: '#FF000080', 'sideBar.background': '#000000' }, true),
			opaque: read({ [MODERN_SIDE_BAR_BACKGROUND]: '#123456' }, true),
			legacy: read({ [MODERN_SIDE_BAR_BACKGROUND]: '#FF000080' }, false),
			restored: read({}, true),
		}, {
			original: Array.from({ length: 2 }, () => Array(3).fill('rgb(16, 16, 16)')),
			translucent: Array.from({ length: 2 }, () => Array(3).fill('rgb(135, 7, 7)')),
			changedBase: Array.from({ length: 2 }, () => Array(3).fill('rgb(128, 0, 0)')),
			opaque: Array.from({ length: 2 }, () => Array(3).fill('rgb(18, 52, 86)')),
			legacy: Array.from({ length: 2 }, () => ['rgb(16, 16, 16)', 'rgba(0, 0, 0, 0)', 'rgb(16, 16, 16)']),
			restored: Array.from({ length: 2 }, () => Array(3).fill('rgb(16, 16, 16)')),
		});
	});

	test('preserves floating side bar defaults when modern side bar colors are unset', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs', {
			'sideBar.background': '#101010',
			'editor.background': '#FFFFFF',
		});
		const style = document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, '.sidebar-default-background-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));
		const root = appendElement(document.body, 'sidebar-default-background-theme monaco-workbench modern-ui floating-panels');
		store.add(toDisposable(() => root.remove()));
		const sideBar = appendElement(root, 'part sidebar');
		const auxiliaryBar = appendElement(root, 'part auxiliarybar');
		const sideBarContent = appendElement(sideBar, 'content');
		const auxiliaryBarContent = appendElement(auxiliaryBar, 'content');

		assert.deepStrictEqual([
			getWindow(sideBar).getComputedStyle(sideBar).backgroundColor,
			getWindow(sideBarContent).getComputedStyle(sideBarContent).backgroundColor,
			getWindow(auxiliaryBar).getComputedStyle(auxiliaryBar).backgroundColor,
			getWindow(auxiliaryBarContent).getComputedStyle(auxiliaryBarContent).backgroundColor,
		], [
			'rgb(255, 255, 255)',
			'rgb(16, 16, 16)',
			'rgb(16, 16, 16)',
			'rgb(16, 16, 16)',
		]);
	});

	test('draws the modern side bar border on the inner edge of docked side bars', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', {});
		const style = document.createElement('style');
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));
		const root = appendElement(document.body, 'sidebar-border-theme monaco-workbench modern-ui');
		store.add(toDisposable(() => root.remove()));
		const parts = [['sidebar', 'left'], ['auxiliarybar', 'right'], ['sidebar', 'right'], ['auxiliarybar', 'left']].map(([part, position]) => {
			const element = appendElement(root, `part ${part} ${position}`);
			// Mirror the inline styles the parts set when no legacy side bar border exists.
			element.style.borderLeftStyle = 'none';
			element.style.borderRightStyle = 'none';
			element.style.borderLeftWidth = '0px';
			element.style.borderRightWidth = '0px';
			return element;
		});
		const read = (customizations: { [id: string]: string }, classes: string) => {
			theme.setCustomColors(customizations);
			style.textContent = generateColorThemeCSS(theme, '.sidebar-border-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			root.className = `sidebar-border-theme monaco-workbench ${classes}`;
			return parts.map(part => {
				const computed = getWindow(part).getComputedStyle(part);
				return `${computed.borderLeftWidth} ${computed.borderLeftStyle} | ${computed.borderRightWidth} ${computed.borderRightStyle} ${computed.borderRightStyle === 'solid' ? computed.borderRightColor : computed.borderLeftStyle === 'solid' ? computed.borderLeftColor : ''}`.trim();
			});
		};
		const geometry = (values: string[]) => values.map(value => value.replace(/ rgba?\(.*\)$/, ''));

		const none = Array(4).fill('0px none | 0px none');
		assert.deepStrictEqual({
			unset: read({}, 'modern-ui'),
			border: read({ [MODERN_SIDE_BAR_BORDER]: '#FF0000' }, 'modern-ui'),
			// Floating cards draw their own border; the docked inner-edge rule must not change it.
			floatingUnchanged: geometry(read({ [MODERN_SIDE_BAR_BORDER]: '#FF0000' }, 'modern-ui floating-panels')).join() === geometry(read({}, 'modern-ui floating-panels')).join(),
			legacy: read({ [MODERN_SIDE_BAR_BORDER]: '#FF0000' }, ''),
		}, {
			unset: none,
			border: [
				'0px none | 1px solid rgb(255, 0, 0)',
				'1px solid | 0px none rgb(255, 0, 0)',
				'1px solid | 0px none rgb(255, 0, 0)',
				'0px none | 1px solid rgb(255, 0, 0)',
			],
			floatingUnchanged: true,
			legacy: none,
		});
	});

	test('preserves separately themed side bar titles, section headers, and sticky scroll', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs', {
			'modernSideBar.background': '#101010',
			'modernSideBar.foreground': '#FFFFFF',
			'sideBar.background': '#EEEEEE',
			'sideBarTitle.background': '#EEEEEE',
			'sideBarTitle.foreground': '#222222',
			'sideBarSectionHeader.foreground': '#333333',
			'sideBarStickyScroll.background': '#DDDDDD',
		});
		const style = document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, '.sidebar-details-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));
		const root = appendElement(document.body, 'sidebar-details-theme monaco-workbench modern-ui floating-panels');
		store.add(toDisposable(() => root.remove()));

		assert.deepStrictEqual(['sidebar', 'auxiliarybar'].map(part => {
			const sidebar = appendElement(root, `part ${part}`);
			const title = appendElement(sidebar, 'title');
			title.style.color = 'var(--vscode-sideBarTitle-foreground)';
			title.style.backgroundColor = 'var(--vscode-sideBarTitle-background)';
			const header = appendElement(appendElement(appendElement(sidebar, 'monaco-pane-view'), 'pane'), 'pane-header');
			header.style.color = 'var(--vscode-sideBarSectionHeader-foreground)';
			const sticky = appendElement(sidebar, 'monaco-tree-sticky-container');
			sticky.style.backgroundColor = 'var(--vscode-sideBarStickyScroll-background)';
			const getStyle = (element: HTMLElement) => getWindow(element).getComputedStyle(element);
			return [getStyle(title).backgroundColor, getStyle(title).color, getStyle(header).backgroundColor, getStyle(header).color, getStyle(sticky).backgroundColor];
		}), Array.from({ length: 2 }, () => ['rgb(238, 238, 238)', 'rgb(34, 34, 34)', 'rgb(238, 238, 238)', 'rgb(51, 51, 51)', 'rgb(221, 221, 221)']));
	});

	test('matches Agents window chat input bottom spacing in both densities', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		store.add(toDisposable(() => root.remove()));

		const agentsRoot = appendElement(document.body, 'monaco-workbench agent-sessions-workbench modern-ui');
		agentsRoot.style.setProperty('--vscode-spacing-size40', '4px');
		agentsRoot.style.setProperty('--vscode-spacing-size240', '24px');
		store.add(toDisposable(() => agentsRoot.remove()));

		const createInput = (session: HTMLElement) => {
			const input = appendElement(session, 'interactive-input-part chat-input-surface-stack');
			const stack = appendElement(input, 'chat-input-stack');
			appendElement(stack, 'chat-input-container').style.height = '100px';
			const toolbar = appendElement(input, 'chat-secondary-toolbar');
			appendElement(toolbar, 'chat-responsive-picker-container').style.height = '22px';
			return { input, toolbar };
		};
		const inputs = ['chat-editor-relative', 'part auxiliarybar'].map(className =>
			createInput(appendElement(appendElement(root, className), 'interactive-session'))
		);
		const agentsSession = appendElement(appendElement(agentsRoot, 'part sessionspart'), 'interactive-session');
		inputs.push(createInput(agentsSession));
		const inlineContainer = appendElement(appendElement(appendElement(inputs[0].input.parentElement!, 'interactive-list'), 'interactive-request'), 'chat-edit-input-container');
		inputs.push(createInput(inlineContainer));
		const read = () => inputs.map(({ input, toolbar }) => ({
			paddingBottom: getWindow(input).getComputedStyle(input).paddingBottom,
			bottomGap: input.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().bottom,
		}));
		const defaultDensity = read();
		root.classList.add('modern-ui-compact');
		const compactDensity = read();
		root.classList.remove('modern-ui-compact');
		const restoredDefaultDensity = read();
		root.classList.remove('modern-ui');

		const expectedModern = [
			{ paddingBottom: '4px', bottomGap: 4 },
			{ paddingBottom: '0px', bottomGap: 0 },
			{ paddingBottom: '4px', bottomGap: 4 },
			{ paddingBottom: '0px', bottomGap: 0 },
		];
		assert.deepStrictEqual({ defaultDensity, compactDensity, restoredDefaultDensity, classic: read() }, {
			defaultDensity: expectedModern,
			compactDensity: expectedModern,
			restoredDefaultDensity: expectedModern,
			classic: [
				{ paddingBottom: '4px', bottomGap: 4 },
				{ paddingBottom: '4px', bottomGap: 4 },
				{ paddingBottom: '4px', bottomGap: 4 },
				{ paddingBottom: '4px', bottomGap: 4 },
			],
		});
	});

	test('preserves inherited header colors and themes chat welcome titles in side bars', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels');
		root.style.cssText = [
			'--vscode-foreground: #222222',
			'--vscode-surface-foreground: #444444',
			'--vscode-sideBar-background: #EEEEEE',
			'--vscode-modernSideBar-background: #101010',
			'--vscode-modernSideBar-foreground: #FFFFFF',
		].join(';');
		store.add(toDisposable(() => root.remove()));

		const surfaces = ['sidebar', 'auxiliarybar'].map(part => {
			const sidebar = appendElement(root, `part ${part}`);
			const title = appendElement(appendElement(appendElement(sidebar, 'title'), 'title-label'), 'label');
			const header = appendElement(appendElement(appendElement(sidebar, 'monaco-pane-view'), 'pane'), 'pane-header');
			header.style.color = 'var(--vscode-sideBarSectionHeader-foreground)';
			const icon = appendElement(header, 'icon');
			icon.style.color = 'var(--vscode-sideBarSectionHeader-foreground, var(--vscode-foreground))';
			const welcome = appendElement(appendElement(sidebar, 'chat-welcome-view'), 'chat-welcome-view-title');
			return { title, header, icon, welcome };
		});
		const panel = appendElement(root, 'part panel');
		const panelWelcome = appendElement(appendElement(panel, 'chat-welcome-view'), 'chat-welcome-view-title');
		const read = () => surfaces.map(({ title, header, icon, welcome }) => ({
			title: getWindow(title).getComputedStyle(title).color,
			header: getWindow(header).getComputedStyle(header).color,
			icon: getWindow(icon).getComputedStyle(icon).color,
			welcome: getWindow(welcome).getComputedStyle(welcome).color,
		}));
		const floating = read();
		const panelColor = getWindow(panelWelcome).getComputedStyle(panelWelcome).color;
		root.style.setProperty('--vscode-sideBarSectionHeader-foreground', '#777777');
		const explicitHeader = read();
		root.style.removeProperty('--vscode-sideBarSectionHeader-foreground');
		root.style.setProperty('--vscode-sideBar-foreground', '#555555');
		for (const { title } of surfaces) {
			title.style.color = '#999999';
		}
		const explicitTitle = read();
		root.style.removeProperty('--vscode-sideBar-foreground');
		for (const { title } of surfaces) {
			title.style.removeProperty('color');
		}
		root.classList.remove('floating-panels');
		const docked = read();
		root.style.removeProperty('--vscode-modernSideBar-foreground');
		const unset = read();
		root.style.setProperty('--vscode-modernSideBar-foreground', '#FFFFFF');
		root.classList.remove('modern-ui');
		const legacy = read();

		const expected = (title: string, header: string, icon: string, welcome: string) => Array.from({ length: 2 }, () => ({ title, header, icon, welcome }));
		assert.deepStrictEqual({ floating, panelColor, explicitHeader, explicitTitle, docked, unset, legacy }, {
			floating: expected('rgb(68, 68, 68)', 'rgb(68, 68, 68)', 'rgb(34, 34, 34)', 'rgb(255, 255, 255)'),
			panelColor: 'rgb(34, 34, 34)',
			explicitHeader: expected('rgb(68, 68, 68)', 'rgb(119, 119, 119)', 'rgb(119, 119, 119)', 'rgb(255, 255, 255)'),
			explicitTitle: expected('rgb(153, 153, 153)', 'rgb(85, 85, 85)', 'rgb(34, 34, 34)', 'rgb(255, 255, 255)'),
			docked: expected('rgb(34, 34, 34)', 'rgb(34, 34, 34)', 'rgb(34, 34, 34)', 'rgb(255, 255, 255)'),
			unset: expected('rgb(34, 34, 34)', 'rgb(34, 34, 34)', 'rgb(34, 34, 34)', 'rgb(34, 34, 34)'),
			legacy: expected('rgb(34, 34, 34)', 'rgb(34, 34, 34)', 'rgb(34, 34, 34)', 'rgb(34, 34, 34)'),
		});
	});

	test('connected side bar tab outlines follow an explicit side bar border', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs floating-panels noactivitybar');
		root.style.cssText = [
			'--vscode-strokeThickness: 1px',
			'--vscode-cornerRadius-small: 4px',
			'--vscode-cornerRadius-medium: 6px',
			'--vscode-cornerRadius-large: 8px',
			'--vscode-sideBar-background: #111111',
			'--vscode-modernPanel-border: #223344',
			'--vscode-surface-border: #223344',
			'--vscode-contrastBorder: #AABBCC',
		].join(';');
		store.add(toDisposable(() => root.remove()));

		const tabs = ['sidebar', 'auxiliarybar', 'panel'].flatMap(partClass => ['header', 'footer'].map(position => {
			const { actionItem, indicator } = createCompositeAction(root, 32, true);
			const part = actionItem.closest<HTMLElement>('.part')!;
			part.classList.add(partClass);
			const title = actionItem.closest<HTMLElement>('.title')!;
			title.className = `header-or-footer ${position}`;
			actionItem.before(appendElement(actionItem.parentElement!, 'action-item'));
			return { part, title, indicator, edge: indicator.querySelector<HTMLElement>('.tab-connected-edge')! };
		}));
		const targetWindow = getWindow(root);
		const colors = () => tabs.map(({ part, title, indicator, edge }) => ({
			frame: targetWindow.getComputedStyle(part).borderTopColor,
			edge: targetWindow.getComputedStyle(edge).borderTopColor,
			shoulder: targetWindow.getComputedStyle(indicator, '::after').borderBottomColor,
			seam: targetWindow.getComputedStyle(title).boxShadow,
		}));
		const expected = (side: string, panel: string, sideFrame: string, panelFrame: string) => tabs.map(({ part, title }) => {
			const sidebar = !part.classList.contains('panel');
			const color = sidebar ? side : panel;
			const frame = sidebar ? sideFrame : panelFrame;
			const offset = title.classList.contains('footer') ? '1px' : '-1px';
			return { frame, edge: color, shoulder: color, seam: `${color} 0px ${offset} 0px 0px inset` };
		});
		const normal = 'rgb(34, 51, 68)';
		const contrast = 'rgb(170, 187, 204)';
		const custom = 'rgb(52, 86, 120)';
		const tabOutline = 'rgb(120, 86, 52)';
		for (const theme of ['', 'vs', 'hc-black', 'hc-light']) {
			root.classList.remove('vs', 'hc-black', 'hc-light');
			if (theme) {
				root.classList.add(theme);
			}
			const legacy = theme.startsWith('hc-') ? contrast : normal;
			assert.deepStrictEqual(colors(), expected(legacy, legacy, normal, normal), `${theme}: defaults`);
			root.style.setProperty('--vscode-modernSideBar-border', '#345678');
			assert.deepStrictEqual(colors(), expected(custom, legacy, custom, normal), `${theme}: customized`);
			root.style.setProperty('--vscode-sideBarTitle-connectedTabsBorder', '#785634');
			assert.deepStrictEqual(colors(), expected(tabOutline, legacy, custom, normal), `${theme}: independent tab outline`);
			root.style.removeProperty('--vscode-modernSideBar-border');
			assert.deepStrictEqual(colors(), expected(tabOutline, legacy, normal, normal), `${theme}: restored frame`);
			root.style.removeProperty('--vscode-sideBarTitle-connectedTabsBorder');
			assert.deepStrictEqual(colors(), expected(legacy, legacy, normal, normal), `${theme}: restored`);
		}
	});

	test('connected editor and pane tab outlines use the panel border', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		for (const [name, value] of Object.entries({
			'--vscode-editorGroupHeader-tabsBorder': '#111111',
			'--vscode-modernPanel-border': '#222222',
			'--vscode-contrastBorder': '#333333',
		})) {
			root.style.setProperty(name, value);
		}
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const group = appendElement(appendElement(appendElement(root, 'part editor'), 'content'), 'editor-group-container');
		const parts = ['sidebar', 'auxiliarybar', 'panel'].map(part => appendElement(root, `part ${part}`));
		const borders = () => [group, ...parts].map(element => getWindow(root).getComputedStyle(element).getPropertyValue('--modern-ui-connected-tab-border').trim());

		const defaults = borders();
		root.classList.add('agent-sessions-workbench');
		const agents = borders()[0];
		root.classList.remove('agent-sessions-workbench');
		root.style.removeProperty('--vscode-modernPanel-border');
		const fallback = borders()[0];
		root.style.setProperty('--vscode-modernPanel-border', '#222222');
		root.style.setProperty('--modern-ui-editor-tab-custom-border', '#555555');
		const customized = borders();
		root.classList.add('hc-black');
		const highContrast = borders();

		assert.deepStrictEqual({ defaults, agents, fallback, customized, highContrast }, {
			defaults: ['#222222', '#222222', '#222222', '#222222'],
			agents: '#111111',
			fallback: '#111111',
			customized: ['#555555', '#222222', '#222222', '#222222'],
			highContrast: ['#333333', '#333333', '#333333', '#333333'],
		});
	});

	test('connected pane tab outlines can be customized independently of their frames and each other', () => {
		const root = appendElement(document.body, 'panel-outline-theme monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs floating-panels noactivitybar');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));
		const group = appendElement(appendElement(appendElement(root, 'part editor'), 'content'), 'editor-group-container');
		const tabs = ['panel', 'sidebar', 'auxiliarybar'].flatMap(partClass => ['header', 'footer'].map(position => {
			const { actionItem, indicator } = createCompositeAction(root, 32, true);
			const part = actionItem.closest<HTMLElement>('.part')!;
			part.classList.add(partClass);
			const title = actionItem.closest<HTMLElement>('.title')!;
			title.className = `header-or-footer ${position}`;
			actionItem.before(appendElement(actionItem.parentElement!, 'action-item'));
			return { part, title, indicator, edge: indicator.querySelector<HTMLElement>('.tab-connected-edge')! };
		}));
		const targetWindow = getWindow(root);
		const read = () => ({
			editor: targetWindow.getComputedStyle(group).getPropertyValue('--modern-ui-connected-tab-border').trim(),
			tabs: tabs.map(({ part, title, indicator, edge }) => ({
				frame: targetWindow.getComputedStyle(part).borderTopColor,
				edge: targetWindow.getComputedStyle(edge).borderTopColor,
				shoulder: targetWindow.getComputedStyle(indicator, '::after').borderBottomColor,
				seam: targetWindow.getComputedStyle(title).boxShadow,
			})),
		});
		const snapshot = (editor: string, panel: string, side: string, frame: string) => ({
			editor,
			tabs: tabs.map(({ part, title }) => {
				const isPanel = part.classList.contains('panel');
				const color = isPanel ? panel : side;
				const offset = title.classList.contains('footer') ? '1px' : '-1px';
				return { frame: isPanel ? frame : 'rgb(34, 34, 34)', edge: color, shoulder: color, seam: `${color} 0px ${offset} 0px 0px inset` };
			}),
		});
		const normal = 'rgb(34, 34, 34)';
		const changedFrame = 'rgb(68, 68, 68)';
		const contrast = 'rgb(51, 51, 51)';
		const custom = 'rgb(85, 85, 85)';
		const themed = 'rgb(102, 102, 102)';
		const sideCustom = 'rgb(119, 119, 119)';
		const sideThemed = 'rgb(136, 136, 136)';
		for (const themeId of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.remove('vs', 'vs-dark', 'hc-black', 'hc-light');
			root.classList.add(themeId);
			const hc = themeId.startsWith('hc-');
			const theme = ColorThemeData.createUnloadedTheme(themeId, {
				[MODERN_PANEL_BORDER]: '#222222',
				[SURFACE_BORDER]: '#222222',
				'contrastBorder': '#333333',
				'editorGroupHeader.tabsBorder': '#111111',
			});
			const colors = (customizations: Record<string, string>) => {
				theme.setCustomColors(customizations);
				style.textContent = generateColorThemeCSS(theme, '.panel-outline-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
				return read();
			};
			const defaultOutline = hc ? contrast : normal;
			const editor = hc ? '#333333' : '#222222';
			assert.deepStrictEqual([
				colors({}),
				colors({ [PANEL_TITLE_CONNECTED_TABS_BORDER]: '#555555' }),
				colors({ 'sideBarTitle.connectedTabsBorder': '#777777' }),
				colors({ [PANEL_TITLE_CONNECTED_TABS_BORDER]: '#555555', 'sideBarTitle.connectedTabsBorder': '#777777' }),
				colors({ [PANEL_TITLE_CONNECTED_TABS_BORDER]: '#555555', [MODERN_PANEL_BORDER]: '#444444' }),
				colors({}),
			], [
				snapshot(editor, defaultOutline, defaultOutline, normal),
				snapshot(editor, custom, defaultOutline, normal),
				snapshot(editor, defaultOutline, sideCustom, normal),
				snapshot(editor, custom, sideCustom, normal),
				snapshot(hc ? '#333333' : '#444444', custom, hc ? contrast : changedFrame, changedFrame),
				snapshot(editor, defaultOutline, defaultOutline, normal),
			], themeId);

			const themedColor = ColorThemeData.createUnloadedTheme(themeId, {
				[MODERN_PANEL_BORDER]: '#222222',
				[SURFACE_BORDER]: '#222222',
				'contrastBorder': '#333333',
				'editorGroupHeader.tabsBorder': '#111111',
				[PANEL_TITLE_CONNECTED_TABS_BORDER]: '#666666',
				'sideBarTitle.connectedTabsBorder': '#888888',
			});
			const themedColors = (customizations: Record<string, string>) => {
				themedColor.setCustomColors(customizations);
				style.textContent = generateColorThemeCSS(themedColor, '.panel-outline-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
				return read();
			};
			assert.deepStrictEqual([
				themedColors({}),
				themedColors({ [PANEL_TITLE_CONNECTED_TABS_BORDER]: '#555555', 'sideBarTitle.connectedTabsBorder': '#777777' }),
				themedColors({}),
			], [
				snapshot(editor, themed, sideThemed, normal),
				snapshot(editor, custom, sideCustom, normal),
				snapshot(editor, themed, sideThemed, normal),
			], themeId);
		}
	});

	test('connected editor tab borders respect explicit color customizations', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs', {
			[MODERN_PANEL_BORDER]: '#222222',
			'editorGroupHeader.tabsBorder': '#111111',
			[TAB_BORDER]: '#333333',
		});
		const style = document.createElement('style');
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));
		const root = appendElement(document.body, 'connected-outline-theme monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const group = appendElement(appendElement(appendElement(root, 'part editor'), 'content'), 'editor-group-container');
		const border = (customizations: { [id: string]: string }) => {
			theme.setCustomColors(customizations);
			style.textContent = generateColorThemeCSS(theme, '.connected-outline-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return getWindow(group).getComputedStyle(group).getPropertyValue('--modern-ui-connected-tab-border').trim();
		};

		assert.deepStrictEqual([
			border({}),
			border({ [MODERN_PANEL_BORDER]: '#444444' }),
			border({ 'editorGroupHeader.tabsBorder': '#555555' }),
			border({ [TAB_BORDER]: '#666666' }),
			border({ 'editorGroupHeader.tabsBorder': '#555555', [TAB_BORDER]: '#666666' }),
			border({}),
		], ['#222222', '#444444', '#555555', '#666666', '#666666', '#222222']);
	});

	test('uses the modern UI shell background color', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.setProperty('--vscode-modernUI-shellBackground', '#123456');
		root.style.setProperty('--vscode-titleBar-activeBackground', '#654321');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const grid = appendElement(root, 'monaco-grid-view');
		const contribution = colorRegistry.getColors().find(color => color.id === MODERN_UI_SHELL_BACKGROUND);
		const inactiveContribution = colorRegistry.getColors().find(color => color.id === MODERN_UI_INACTIVE_SHELL_BACKGROUND);

		assert.deepStrictEqual({
			registeredDefault: contribution?.defaults,
			registeredInactiveDefault: inactiveContribution?.defaults,
			workbenchBackground: getWindow(root).getComputedStyle(root).backgroundColor,
			gridBackground: getWindow(grid).getComputedStyle(grid).backgroundColor,
		}, {
			registeredDefault: TITLE_BAR_ACTIVE_BACKGROUND,
			registeredInactiveDefault: TITLE_BAR_INACTIVE_BACKGROUND,
			workbenchBackground: 'rgb(18, 52, 86)',
			gridBackground: 'rgb(18, 52, 86)',
		});
	});

	test('uses opaque surface border defaults', () => {
		const darkTheme = ColorThemeData.createUnloadedTheme('vs-dark');
		const lightTheme = ColorThemeData.createUnloadedTheme('vs');
		const darkSurfaceBorder = darkTheme.getColor(SURFACE_BORDER);
		const darkEditorBorder = darkTheme.getColor(EDITOR_BORDER);
		const lightSurfaceBorder = lightTheme.getColor(SURFACE_BORDER);
		const lightEditorBorder = lightTheme.getColor(EDITOR_BORDER);

		assert.deepStrictEqual({
			darkSurfaceBorderIsOpaque: darkSurfaceBorder?.isOpaque(),
			darkEditorBorderIsOpaque: darkEditorBorder?.isOpaque(),
			darkEditorBorderMatchesSurface: darkEditorBorder?.equals(darkSurfaceBorder ?? null),
			lightSurfaceBorderIsOpaque: lightSurfaceBorder?.isOpaque(),
			lightEditorBorderIsOpaque: lightEditorBorder?.isOpaque(),
			lightEditorBorderMatchesSurface: lightEditorBorder?.equals(lightSurfaceBorder ?? null),
		}, {
			darkSurfaceBorderIsOpaque: true,
			darkEditorBorderIsOpaque: true,
			darkEditorBorderMatchesSurface: true,
			lightSurfaceBorderIsOpaque: true,
			lightEditorBorderIsOpaque: true,
			lightEditorBorderMatchesSurface: true,
		});
	});

	test('inherits the customized activity bar background when inactive', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark');
		theme.setCustomColors({ [MODERN_ACTIVITY_BAR_BACKGROUND]: '#123456' });

		assert.deepStrictEqual({
			background: theme.getColor(MODERN_ACTIVITY_BAR_BACKGROUND)?.toString(),
			inactiveBackground: theme.getColor(MODERN_ACTIVITY_BAR_INACTIVE_BACKGROUND)?.toString(),
		}, {
			background: '#123456',
			inactiveBackground: '#123456',
		});
	});

	test('supports deprecated modern activity bar item colors', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark');
		const deprecatedColorIds = [
			'modernActivityBar.activeBackground',
			'modernActivityBar.activeForeground',
			'modernActivityBar.hoverBackground',
			'modernActivityBar.hoverForeground',
		];
		theme.setCustomColors({
			[deprecatedColorIds[0]]: '#112233',
			[deprecatedColorIds[1]]: '#223344',
			[deprecatedColorIds[2]]: '#334455',
			[deprecatedColorIds[3]]: '#445566',
		});

		const itemColorIds = [
			MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND,
			MODERN_ACTIVITY_BAR_ITEM_ACTIVE_FOREGROUND,
			MODERN_ACTIVITY_BAR_ITEM_HOVER_BACKGROUND,
			MODERN_ACTIVITY_BAR_ITEM_HOVER_FOREGROUND,
		];
		assert.deepStrictEqual({
			itemColorIds,
			resolvedColors: itemColorIds.map(id => theme.getColor(id)?.toString()),
			deprecated: deprecatedColorIds.map(id => Boolean(colorRegistry.getColors().find(color => color.id === id)?.deprecationMessage)),
		}, {
			itemColorIds: [
				'modernActivityBarItem.activeBackground',
				'modernActivityBarItem.activeForeground',
				'modernActivityBarItem.hoverBackground',
				'modernActivityBarItem.hoverForeground',
			],
			resolvedColors: ['#112233', '#223344', '#334455', '#445566'],
			deprecated: [true, true, true, true],
		});
	});

	test('keeps collapsed primary side bar grips only while the activity bar can anchor them', () => {
		const grips = (rootClassName: string) => {
			const root = document.createElement('div');
			root.className = rootClassName;
			document.body.appendChild(root);
			store.add(toDisposable(() => root.remove()));

			const grid = appendElement(root, 'monaco-grid-view');
			const leftPrimarySideBarSash = appendElement(grid, 'monaco-sash vertical minimum primary-sidebar-sash');
			const rightPrimarySideBarSash = appendElement(grid, 'monaco-sash vertical maximum primary-sidebar-sash');
			const minimumAuxiliaryBarSash = appendElement(grid, 'monaco-sash vertical minimum');
			const maximumAuxiliaryBarSash = appendElement(grid, 'monaco-sash vertical maximum');
			const panelSash = appendElement(grid, 'monaco-sash horizontal maximum');
			const targetWindow = getWindow(root);

			return {
				leftPrimarySideBarGrip: targetWindow.getComputedStyle(leftPrimarySideBarSash, '::after').content,
				rightPrimarySideBarGrip: targetWindow.getComputedStyle(rightPrimarySideBarSash, '::after').content,
				minimumAuxiliaryBarGrip: targetWindow.getComputedStyle(minimumAuxiliaryBarSash, '::after').content,
				maximumAuxiliaryBarGrip: targetWindow.getComputedStyle(maximumAuxiliaryBarSash, '::after').content,
				panelGrip: targetWindow.getComputedStyle(panelSash, '::after').content,
			};
		};

		assert.deepStrictEqual({
			// The rail stands alone as its own card, so the reveal sash sits in a real gap.
			activityBarVisible: grips('monaco-workbench modern-ui nosidebar nopanel'),
			// Nothing left on that edge to gap against.
			activityBarHidden: grips('monaco-workbench modern-ui nosidebar noactivitybar nopanel'),
		}, {
			activityBarVisible: {
				leftPrimarySideBarGrip: '\"\"',
				rightPrimarySideBarGrip: '\"\"',
				minimumAuxiliaryBarGrip: '\"\"',
				maximumAuxiliaryBarGrip: '\"\"',
				panelGrip: 'none',
			},
			activityBarHidden: {
				leftPrimarySideBarGrip: 'none',
				rightPrimarySideBarGrip: 'none',
				minimumAuxiliaryBarGrip: '\"\"',
				maximumAuxiliaryBarGrip: '\"\"',
				panelGrip: 'none',
			},
		});
	});

	for (const modernUI of [false, true]) {
		test(`modal editor keeps one concentric rounded clip with Modern UI ${modernUI ? 'enabled' : 'disabled'}`, () => {
			const root = appendElement(document.body, `monaco-workbench${modernUI ? ' modern-ui floating-panels' : ''}`);
			root.style.cssText = '--vscode-cornerRadius-large: 8px; --vscode-editorWidget-border: #778899; --vscode-shadow-xl: 0 8px 32px #0008;';
			store.add(toDisposable(() => root.remove()));
			const block = appendElement(root, 'monaco-modal-editor-block');
			const resizable = appendElement(block, 'modal-editor-resizable');
			const sash = appendElement(resizable, 'monaco-sash vertical');
			const shadow = appendElement(resizable, 'modal-editor-shadow');
			const part = appendElement(shadow, 'part editor modal-editor-part');
			const header = appendElement(part, 'modal-editor-header');
			const navigation = appendElement(header, 'modal-editor-navigation');
			const sidebar = appendElement(part, 'modal-editor-sidebar');
			const content = appendElement(part, 'content');
			const targetWindow = getWindow(root);
			const roundedClips = (element: HTMLElement) => {
				const clips = [];
				for (let ancestor: HTMLElement | null = element; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
					const style = targetWindow.getComputedStyle(ancestor);
					if (style.overflow === 'hidden' && parseFloat(style.borderRadius) > 0) {
						clips.push(ancestor.className);
					}
				}
				return clips;
			};
			const states = [false, true].map(hasSidebar => {
				part.classList.toggle('has-sidebar', hasSidebar);
				const frame = targetWindow.getComputedStyle(part);
				return {
					hasSidebar,
					contentClipRadii: [
						[frame.borderTopLeftRadius, frame.borderLeftWidth],
						[frame.borderTopRightRadius, frame.borderRightWidth],
						[frame.borderBottomRightRadius, frame.borderRightWidth],
						[frame.borderBottomLeftRadius, frame.borderLeftWidth],
					].map(([radius, width]) => parseFloat(radius) - parseFloat(width)),
					shadowOverflow: targetWindow.getComputedStyle(shadow).overflow,
					shadowPainted: targetWindow.getComputedStyle(shadow).boxShadow !== 'none',
					contentRadius: targetWindow.getComputedStyle(content).borderRadius,
					contentOverflow: targetWindow.getComputedStyle(content).overflow,
					clips: [header, sidebar, content].map(roundedClips),
					sashClips: roundedClips(sash),
					navigationOverflow: targetWindow.getComputedStyle(navigation).overflow,
				};
			});
			assert.deepStrictEqual(states, [false, true].map(hasSidebar => ({
				hasSidebar,
				contentClipRadii: [7, 7, 7, 7],
				shadowOverflow: 'visible',
				shadowPainted: true,
				contentRadius: '0px',
				contentOverflow: 'hidden',
				clips: Array.from({ length: 3 }, () => [`part editor modal-editor-part${hasSidebar ? ' has-sidebar' : ''}`]),
				sashClips: [],
				navigationOverflow: 'hidden',
			})));
		});
	}

	test('modal editor sashes hide grips without changing resize affordances', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui';
		root.style.setProperty('--vscode-sash-hoverBorder', '#123456');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const workbenchSash = appendElement(appendElement(root, 'monaco-grid-view'), 'monaco-sash vertical');
		const modal = appendElement(root, 'monaco-modal-editor-block');
		const resizable = appendElement(modal, 'modal-editor-resizable');
		const verticalSash = appendElement(resizable, 'monaco-sash vertical');
		const horizontalSash = appendElement(resizable, 'monaco-sash horizontal');
		const sashes = [verticalSash, horizontalSash];
		const targetWindow = getWindow(root);
		const restingGrips = sashes.map(sash => targetWindow.getComputedStyle(sash, '::after').content);

		verticalSash.classList.add('hover');
		horizontalSash.classList.add('active');

		assert.deepStrictEqual({
			workbenchGrip: targetWindow.getComputedStyle(workbenchSash, '::after').content,
			restingGrips,
			interactiveGrips: sashes.map(sash => targetWindow.getComputedStyle(sash, '::after').content),
			pointerEvents: sashes.map(sash => targetWindow.getComputedStyle(sash).pointerEvents),
			cursors: sashes.map(sash => targetWindow.getComputedStyle(sash).cursor),
			highlights: sashes.map(sash => targetWindow.getComputedStyle(sash, '::before').backgroundColor),
		}, {
			workbenchGrip: '""',
			restingGrips: ['none', 'none'],
			interactiveGrips: ['none', 'none'],
			pointerEvents: ['auto', 'auto'],
			cursors: ['ew-resize', 'ns-resize'],
			highlights: ['rgb(18, 52, 86)', 'rgb(18, 52, 86)'],
		});
	});

	test('only the sashes between top-level parts are styled as card boundaries', () => {
		const sashStyles = (layoutState: string) => {
			const root = appendElement(document.body, `monaco-workbench modern-ui floating-panels ${layoutState}`);
			root.style.cssText = '--vscode-spacing-size40: 4px; --vscode-spacing-sizeNone: 0px; --vscode-sash-size: 4px; --vscode-sash-hover-size: 4px;';
			store.add(toDisposable(() => root.remove()));

			const grid = appendElement(root, 'monaco-grid-view');
			const widget = appendElement(root, 'widget-above-the-grid');
			const gridOfWidget = appendElement(widget, 'monaco-grid-view');
			const targetWindow = getWindow(root);
			const styles = (sashes: Record<string, HTMLElement>) => Object.entries(sashes).map(([name, sash]) => {
				const highlight = targetWindow.getComputedStyle(sash, '::before');
				return {
					name,
					grip: targetWindow.getComputedStyle(sash, '::after').content !== 'none',
					offset: targetWindow.getComputedStyle(sash).transform !== 'none',
					highlightInsets: [highlight.top, highlight.right, highlight.bottom, highlight.left].join(' '),
				};
			});

			return {
				betweenParts: styles({
					vertical: appendElement(grid, 'monaco-sash vertical'),
					horizontal: appendElement(grid, 'monaco-sash horizontal maximum'),
				}),
				elsewhere: styles({
					withinPart: appendElement(appendElement(grid, 'part'), 'monaco-sash vertical'),
					withinPartOutsideGrid: appendElement(appendElement(root, 'part'), 'monaco-sash vertical'),
					verticalInWidget: appendElement(widget, 'monaco-sash vertical'),
					horizontalInWidget: appendElement(widget, 'monaco-sash horizontal maximum'),
					verticalInGridOfWidget: appendElement(gridOfWidget, 'monaco-sash vertical'),
					horizontalInGridOfWidget: appendElement(gridOfWidget, 'monaco-sash horizontal maximum'),
				}),
			};
		};
		const layoutStates = ['', 'top-window-edge', 'nostatusbar', 'floating-panel-outer-left', 'floating-panel-outer-right', 'nopanel'];
		const unstyled = (name: string) => ({ name, grip: false, offset: false, highlightInsets: '0px 0px 0px 0px' });

		assert.deepStrictEqual({
			betweenParts: sashStyles('').betweenParts,
			elsewhere: layoutStates.map(layoutState => sashStyles(layoutState).elsewhere),
		}, {
			betweenParts: [
				{ name: 'vertical', grip: true, offset: true, highlightInsets: '0px 0px 4px 0px' },
				{ name: 'horizontal', grip: true, offset: true, highlightInsets: '0px -2px 0px 2px' },
			],
			elsewhere: layoutStates.map(() => [
				unstyled('withinPart'),
				unstyled('withinPartOutsideGrid'),
				unstyled('verticalInWidget'),
				unstyled('horizontalInWidget'),
				unstyled('verticalInGridOfWidget'),
				unstyled('horizontalInGridOfWidget'),
			]),
		});
	});

	test('compact density hides sash grips', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-compact';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const grid = appendElement(root, 'monaco-grid-view');
		const verticalSash = appendElement(grid, 'monaco-sash vertical');
		const horizontalSash = appendElement(grid, 'monaco-sash horizontal');
		const targetWindow = getWindow(root);

		assert.deepStrictEqual({
			verticalGrip: targetWindow.getComputedStyle(verticalSash, '::after').content,
			horizontalGrip: targetWindow.getComputedStyle(horizontalSash, '::after').content,
		}, {
			verticalGrip: 'none',
			horizontalGrip: 'none',
		});
	});

	test('sash grips use the modern sash grip color', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui';
		root.style.setProperty('--vscode-modernSash-gripForeground', '#123456');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const grid = appendElement(root, 'monaco-grid-view');
		const verticalSash = appendElement(grid, 'monaco-sash vertical');
		const horizontalSash = appendElement(grid, 'monaco-sash horizontal');
		const targetWindow = getWindow(root);
		const verticalStyle = targetWindow.getComputedStyle(verticalSash, '::after');
		const horizontalStyle = targetWindow.getComputedStyle(horizontalSash, '::after');
		const contribution = colorRegistry.getColors().find(color => color.id === MODERN_SASH_GRIP_FOREGROUND);

		assert.deepStrictEqual({
			registeredDefaults: contribution?.defaults,
			verticalDot: verticalStyle.backgroundColor,
			// The outer two dots are drawn with `box-shadow` and so read `currentColor`.
			verticalShadowColor: horizontalStyle.color,
			horizontalDot: horizontalStyle.backgroundColor,
			restingOpacity: verticalStyle.opacity,
		}, {
			registeredDefaults: {
				dark: transparent(foreground, 0.4),
				light: transparent(foreground, 0.4),
				hcDark: foreground,
				hcLight: foreground,
			},
			verticalDot: 'rgb(18, 52, 86)',
			verticalShadowColor: 'rgb(18, 52, 86)',
			horizontalDot: 'rgb(18, 52, 86)',
			restingOpacity: '1',
		});
	});

	test('compact vertical sash highlights meet both panel edges', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-compact floating-panels';
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const verticalSash = appendElement(appendElement(root, 'monaco-grid-view'), 'monaco-sash vertical');
		const targetWindow = getWindow(root);
		const attachedStyle = targetWindow.getComputedStyle(verticalSash, '::before');
		const attachedInsets = [attachedStyle.top, attachedStyle.bottom];

		root.classList.add('top-window-edge');
		const exposedStyle = targetWindow.getComputedStyle(verticalSash, '::before');

		assert.deepStrictEqual({
			attachedInsets,
			exposedTopInset: exposedStyle.top,
		}, {
			attachedInsets: ['0px', '0px'],
			exposedTopInset: '0px',
		});
	});

	test('default density top panel keeps the outer bottom gutter when maximized', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const panel = appendElement(root, 'part panel top');
		const maximizedPanel = appendElement(root, 'part panel top floating-part-outer-bottom');
		const targetWindow = getWindow(root);

		assert.deepStrictEqual({
			panelBottomMargin: targetWindow.getComputedStyle(panel).marginBottom,
			maximizedPanelBottomMargin: targetWindow.getComputedStyle(maximizedPanel).marginBottom,
		}, {
			panelBottomMargin: '0px',
			maximizedPanelBottomMargin: '4px',
		});
	});

	test('clips notebook overlay corners to match editor cards across layout densities', () => {
		const root = appendElement(document.body, 'monaco-workbench');
		root.style.setProperty('--vscode-cornerRadius-large', '8px');
		store.add(toDisposable(() => root.remove()));
		const anchor = appendElement(root, 'notebook-anchor');
		anchor.style.cssText = 'position: fixed; left: 100px; top: 100px; width: 100px; height: 100px;';
		const overlay = store.add(new OverlayLayoutElement());
		overlay.content.className = 'notebookOverlay notebook-editor';
		root.appendChild(overlay.root);
		overlay.setAnchorElement(anchor);
		const output = appendElement(overlay.content, 'notebook-test-output');
		// Hit-test the overlay itself; WebKit ignores ancestor radii when targeting a child.
		output.style.cssText = 'width: 100%; height: 100%; pointer-events: none;';
		const overflowHost = appendElement(root, 'notebook-overflow-widget-container monaco-editor');
		const targetWindow = getWindow(root);
		const state = (classes: string, modal = false) => {
			root.className = `monaco-workbench ${classes}`;
			overlay.content.classList.toggle('notebook-overlay-modal', modal);
			const bounds = overlay.content.getBoundingClientRect();
			const coversPoint = (x: number, y: number) => overlay.content.contains(targetWindow.document.elementFromPoint(x, y));
			const style = targetWindow.getComputedStyle(overlay.content);
			return {
				radius: style.borderRadius,
				overflow: style.overflow,
				bottomLeftClipped: !coversPoint(bounds.left + 0.5, bounds.bottom - 0.5),
				bottomRightClipped: !coversPoint(bounds.right - 0.5, bounds.bottom - 0.5),
				centerVisible: coversPoint(bounds.left + bounds.width / 2, bounds.bottom - 0.5),
				overflowHostRadius: targetWindow.getComputedStyle(overflowHost).borderRadius,
			};
		};

		assert.deepStrictEqual({
			classic: state(''),
			modern: state('modern-ui floating-panels'),
			compact: state('modern-ui floating-panels modern-ui-compact'),
			auxiliary: state('modern-ui'),
			compactAuxiliary: state('modern-ui modern-ui-compact'),
			compactModal: state('modern-ui floating-panels modern-ui-compact', true),
			returningToCompact: state('modern-ui floating-panels modern-ui-compact'),
		}, {
			classic: { radius: '0px', overflow: 'hidden', bottomLeftClipped: false, bottomRightClipped: false, centerVisible: true, overflowHostRadius: '0px' },
			modern: { radius: '8px', overflow: 'hidden', bottomLeftClipped: true, bottomRightClipped: true, centerVisible: true, overflowHostRadius: '0px' },
			compact: { radius: '0px', overflow: 'hidden', bottomLeftClipped: false, bottomRightClipped: false, centerVisible: true, overflowHostRadius: '0px' },
			auxiliary: { radius: '8px', overflow: 'hidden', bottomLeftClipped: true, bottomRightClipped: true, centerVisible: true, overflowHostRadius: '0px' },
			compactAuxiliary: { radius: '8px', overflow: 'hidden', bottomLeftClipped: true, bottomRightClipped: true, centerVisible: true, overflowHostRadius: '0px' },
			compactModal: { radius: '8px', overflow: 'hidden', bottomLeftClipped: true, bottomRightClipped: true, centerVisible: true, overflowHostRadius: '0px' },
			returningToCompact: { radius: '0px', overflow: 'hidden', bottomLeftClipped: false, bottomRightClipped: false, centerVisible: true, overflowHostRadius: '0px' },
		});
	});

	test('editor tab-strip clipping follows the inside of the floating frame', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels');
		root.style.cssText = 'position: absolute; left: 20px; top: 20px; --vscode-strokeThickness: 1px; --vscode-cornerRadius-large: 8px; --vscode-editorGroup-border: #778899; --vscode-spacing-size40: 4px; --vscode-spacing-sizeNone: 0px;';
		store.add(toDisposable(() => root.remove()));
		const editor = appendElement(appendElement(root, 'monaco-grid-view'), 'part editor');
		editor.style.cssText = 'width: 200px; height: 100px;';
		const content = appendElement(editor, 'content');
		content.style.cssText = 'width: 100%; height: 100%;';
		const group = appendElement(content, 'editor-group-container');
		store.add(new CenteredViewLayout(content, {
			element: group,
			minimumWidth: 0,
			maximumWidth: Number.POSITIVE_INFINITY,
			minimumHeight: 0,
			maximumHeight: Number.POSITIVE_INFINITY,
			onDidChange: Event.None,
			layout: () => { },
		}));
		const title = appendElement(group, 'title tabs');
		const strip = appendElement(title, 'tabs-and-actions-container');
		strip.style.cssText = 'width: 100%; height: 32px;';
		const strokeProbe = appendElement(root, '');
		strokeProbe.style.cssText = 'border: var(--modern-ui-floating-card-stroke-width) solid;';
		const targetWindow = getWindow(root);
		const states = [];
		for (const zoom of [1, 1.25, 1.5]) {
			root.style.zoom = `${zoom}`;
			root.style.setProperty('--window-device-pixel-ratio', String(targetWindow.devicePixelRatio * zoom));
			for (const radius of [0, 1, 8, 16]) {
				root.style.setProperty('--vscode-editorArea-cornerRadius', `${radius}px`);
				for (const compact of [false, true, false]) {
					root.classList.toggle('modern-ui-compact', compact);
					// The frame clips the tab strip to its padding edge, the curve inside its stroke...
					const clipRadius = getContentClipRadii(editor)?.[0];
					const concentricRadius = compact ? 0 : Math.max(0, radius - parseFloat(targetWindow.getComputedStyle(strokeProbe).borderTopWidth));
					const contentStyle = targetWindow.getComputedStyle(content);
					states.push({
						zoom, radius, compact,
						concentric: clipRadius !== undefined && Math.abs(clipRadius - concentricRadius) < 0.001,
						// ...so the content rounds no second clip inside it.
						contentRadius: contentStyle.borderRadius,
						overflow: contentStyle.overflow,
						tabStripPresent: content.contains(strip),
					});
				}
			}
		}
		assert.deepStrictEqual(states, states.map(state => ({ ...state, concentric: true, contentRadius: '0px', overflow: 'hidden', tabStripPresent: true })));
	});

	test('compact auxiliary window editors keep their outer radius', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-compact';
		root.style.setProperty('--vscode-cornerRadius-large', '8px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const grid = appendElement(root, 'monaco-grid-view');
		const editor = appendElement(grid, 'part editor');

		assert.deepStrictEqual(getWindow(editor).getComputedStyle(editor).borderRadius, '8px');
	});

	test('matches exposed macOS window corners without changing internal card corners', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels mac macos-tahoe nostatusbar noactivitybar');
		root.style.cssText = '--vscode-cornerRadius-large: 8px; --vscode-spacing-size40: 4px; --vscode-spacing-sizeNone: 0px; --vscode-strokeThickness: 1px; --vscode-editorGroup-border: #778899; --window-zoom-factor: 1;';
		store.add(toDisposable(() => root.remove()));
		const grid = appendElement(root, 'monaco-grid-view');
		const editor = appendElement(grid, 'part editor floating-editor-outer-left floating-editor-outer-right floating-editor-outer-bottom');
		const elements = {
			leftActivityBar: appendElement(grid, 'part activitybar left'),
			rightActivityBar: appendElement(grid, 'part activitybar right'),
			sidebar: appendElement(grid, 'part sidebar left floating-part-outer-left floating-part-outer-bottom'),
			auxiliaryBar: appendElement(grid, 'part auxiliarybar right floating-part-outer-right floating-part-outer-bottom'),
			panel: appendElement(grid, 'part panel bottom floating-part-outer-left floating-part-outer-right floating-part-outer-bottom'),
			editor,
			editorContent: appendElement(editor, 'content'),
			webview: appendElement(root, 'webview-overlay-content webview-overlay-outer-left webview-overlay-outer-right webview-overlay-outer-bottom'),
			modalWebview: appendElement(root, 'webview-overlay-content webview-overlay-modal'),
			internalPanel: appendElement(grid, 'part panel bottom floating-part-outer-bottom'),
			sidebarAbovePanel: appendElement(grid, 'part sidebar left floating-part-outer-left'),
		};

		assert.deepStrictEqual({
			...Object.fromEntries(Object.entries(elements).map(([name, element]) => {
				const style = getWindow(element).getComputedStyle(element);
				return [name, [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius]];
			})),
			editorContentClip: getContentClipRadii(editor)?.map(radius => `${radius}px`),
		}, {
			leftActivityBar: ['8px', '0px', '0px', '12px'],
			rightActivityBar: ['0px', '8px', '12px', '0px'],
			sidebar: ['8px', '8px', '8px', '12px'],
			auxiliaryBar: ['8px', '8px', '12px', '8px'],
			panel: ['8px', '8px', '12px', '12px'],
			editor: ['8px', '8px', '12px', '12px'],
			// The card clips the editor's content inside its stroke, so the content rounds no second clip inside it.
			editorContent: ['0px', '0px', '0px', '0px'],
			editorContentClip: ['7px', '7px', '11px', '11px'],
			webview: ['8px', '8px', '11px', '11px'],
			modalWebview: ['8px', '8px', '8px', '8px'],
			internalPanel: ['8px', '8px', '8px', '8px'],
			sidebarAbovePanel: ['8px', '8px', '8px', '8px'],
		});
	});

	test('keeps macOS corner radii in sync with zoom, window borders and chrome', () => {
		const root = appendElement(document.body, 'monaco-workbench');
		root.style.cssText = '--vscode-cornerRadius-large: 8px; --vscode-spacing-size40: 4px; --vscode-spacing-sizeNone: 0px; --vscode-strokeThickness: 1px; --window-border-color: white;';
		store.add(toDisposable(() => root.remove()));
		const panel = appendElement(root, 'part panel bottom floating-part-outer-right floating-part-outer-bottom');
		const radius = (classes: string, zoomFactor = 1) => {
			root.className = `monaco-workbench modern-ui floating-panels ${classes}`;
			root.style.setProperty('--window-zoom-factor', String(zoomFactor));
			return getWindow(panel).getComputedStyle(panel).borderBottomRightRadius;
		};

		assert.deepStrictEqual({
			tahoe: radius('mac macos-tahoe nostatusbar'),
			olderMacOS: radius('mac nostatusbar'),
			windowBorder: radius('mac macos-tahoe nostatusbar border hc-black'),
			zoomedIn: radius('mac macos-tahoe nostatusbar', 2),
			zoomedOut: radius('mac macos-tahoe nostatusbar', 0.5),
			clamped: radius('mac macos-tahoe nostatusbar', 4),
			statusBar: radius('mac macos-tahoe'),
			fullscreen: radius('mac macos-tahoe nostatusbar fullscreen'),
			compact: radius('mac macos-tahoe nostatusbar modern-ui-compact'),
			web: radius('mac macos-tahoe nostatusbar web'),
			windows: radius('windows nostatusbar'),
			linux: radius('linux nostatusbar'),
		}, {
			tahoe: '12px',
			olderMacOS: '6px',
			windowBorder: '11px',
			zoomedIn: '4px',
			zoomedOut: '28px',
			clamped: '0px',
			statusBar: '8px',
			fullscreen: '8px',
			compact: '0px',
			web: '8px',
			windows: '8px',
			linux: '8px',
		});
	});

	test('compact painted dividers match native borders at display and window zoom scales', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels modern-ui-compact');
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-surface-border: #334455; --vscode-spacing-size40: 4px; --vscode-spacing-sizeNone: 0px;';
		store.add(toDisposable(() => root.remove()));
		const grid = appendElement(root, 'monaco-grid-view');
		const parts = [
			'activitybar left',
			'sidebar left',
			'panel bottom',
			'auxiliarybar right',
			'editor',
		].map(className => appendElement(grid, `part ${className}`));
		const results = [];
		const cases = [
			{ zoom: 0.5, pixelRatio: 0.5, stroke: 2 },
			{ zoom: 0.8, pixelRatio: 0.8, stroke: 1.25 },
			{ zoom: 1, pixelRatio: 1, stroke: 1 },
			{ zoom: 1, pixelRatio: 1.25, stroke: 0.8 },
			{ zoom: 1, pixelRatio: 1.5, stroke: 2 / 3 },
			{ zoom: 1.5, pixelRatio: 1.5, stroke: 2 / 3 },
			{ zoom: 1.5, pixelRatio: 3, stroke: 1 },
			{ zoom: 1.728, pixelRatio: 2.16, stroke: 2 / 2.16 },
			{ zoom: 1.728, pixelRatio: 3.456, stroke: 3 / 3.456 },
			{ zoom: 2, pixelRatio: 2.5, stroke: 0.8 },
			{ zoom: 2.48832, pixelRatio: 4.97664, stroke: 4 / 4.97664 },
		];
		const strokeWidths = (part: HTMLElement) => getWindow(part).getComputedStyle(part).backgroundSize.split(', ')
			.map((size, index) => Number.parseFloat(size.split(' ')[index % 2 === 0 ? 1 : 0]));
		for (const { zoom, pixelRatio, stroke } of cases) {
			root.style.setProperty('--window-zoom-factor', String(zoom));
			root.style.setProperty('--window-device-pixel-ratio', String(pixelRatio));
			for (const part of parts) {
				const widths = strokeWidths(part);
				results.push({
					part: part.className,
					zoom, pixelRatio,
					fourEdges: widths.length === 4,
					matchesExpectedStroke: widths.every(width => Math.abs(width - stroke) < 1 / 64),
				});
			}
		}
		root.style.setProperty('--window-device-pixel-ratio', String(getWindow(root).devicePixelRatio));
		const reference = appendElement(root, 'native-border-reference');
		reference.style.border = 'var(--vscode-strokeThickness) solid transparent';
		const nativeWidth = Number.parseFloat(getWindow(reference).getComputedStyle(reference).borderRightWidth);
		assert.deepStrictEqual({
			results,
			matchesNativeBorder: parts.every(part => strokeWidths(part).every(width => Math.abs(width - nativeWidth) < 1 / 64)),
		}, {
			results: results.map(result => ({ ...result, fourEdges: true, matchesExpectedStroke: true })),
			matchesNativeBorder: true,
		});
	});

	test('compact density keeps the panel cluster flush and square', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-compact floating-panels';
		root.style.setProperty('--vscode-cornerRadius-large', '8px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-sizeNone', '0px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-surface-border', '#123456');
		root.style.setProperty('--vscode-editor-border', '#654321');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const grid = appendElement(root, 'monaco-grid-view');
		const activityBar = appendElement(grid, 'part activitybar left');
		const sideBar = appendElement(grid, 'part sidebar floating-part-outer-left floating-part-outer-top floating-part-outer-bottom');
		const panel = appendElement(grid, 'part panel');
		const auxiliaryBar = appendElement(grid, 'part auxiliarybar floating-part-outer-right floating-part-outer-top floating-part-outer-bottom');
		const editor = appendElement(grid, 'part editor floating-editor-outer-left floating-editor-outer-right floating-editor-outer-top floating-editor-outer-bottom');
		const editorContent = appendElement(editor, 'content');
		const webviewOverlayContent = appendElement(root, 'webview-overlay-content webview-overlay-outer-left webview-overlay-outer-right webview-overlay-outer-top webview-overlay-outer-bottom');
		const modalWebviewOverlayContent = appendElement(root, 'webview-overlay-content webview-overlay-modal');
		const targetWindow = getWindow(root);
		const activityBarStyle = targetWindow.getComputedStyle(activityBar);
		const sideBarStyle = targetWindow.getComputedStyle(sideBar);
		const panelStyle = targetWindow.getComputedStyle(panel);
		const auxiliaryBarStyle = targetWindow.getComputedStyle(auxiliaryBar);
		const editorStyle = targetWindow.getComputedStyle(editor);
		const editorContentStyle = targetWindow.getComputedStyle(editorContent);
		const webviewOverlayContentStyle = targetWindow.getComputedStyle(webviewOverlayContent);
		const modalWebviewOverlayContentStyle = targetWindow.getComputedStyle(modalWebviewOverlayContent);

		assert.deepStrictEqual({
			activityBar: {
				corners: [activityBarStyle.borderTopLeftRadius, activityBarStyle.borderTopRightRadius, activityBarStyle.borderBottomRightRadius, activityBarStyle.borderBottomLeftRadius],
				cornerBorderCount: activityBarStyle.backgroundImage.split('radial-gradient').length - 1,
			},
			sideBar: {
				margin: [sideBarStyle.marginTop, sideBarStyle.marginRight, sideBarStyle.marginBottom, sideBarStyle.marginLeft],
				corners: [sideBarStyle.borderTopLeftRadius, sideBarStyle.borderTopRightRadius, sideBarStyle.borderBottomRightRadius, sideBarStyle.borderBottomLeftRadius],
				borderColor: sideBarStyle.borderColor,
				allBorderBackgroundsUseBorderBox: sideBarStyle.backgroundOrigin.split(', ').every(origin => origin === 'border-box'),
				cornerBorderCount: sideBarStyle.backgroundImage.split('radial-gradient').length - 1,
			},
			panel: {
				corners: [panelStyle.borderTopLeftRadius, panelStyle.borderTopRightRadius, panelStyle.borderBottomRightRadius, panelStyle.borderBottomLeftRadius],
				borderColor: panelStyle.borderColor,
				allBorderBackgroundsUseBorderBox: panelStyle.backgroundOrigin.split(', ').every(origin => origin === 'border-box'),
				cornerBorderCount: panelStyle.backgroundImage.split('radial-gradient').length - 1,
			},
			auxiliaryBar: {
				corners: [auxiliaryBarStyle.borderTopLeftRadius, auxiliaryBarStyle.borderTopRightRadius, auxiliaryBarStyle.borderBottomRightRadius, auxiliaryBarStyle.borderBottomLeftRadius],
				cornerBorderCount: auxiliaryBarStyle.backgroundImage.split('radial-gradient').length - 1,
			},
			editor: {
				margin: [editorStyle.marginTop, editorStyle.marginRight, editorStyle.marginBottom, editorStyle.marginLeft],
				corners: [editorStyle.borderTopLeftRadius, editorStyle.borderTopRightRadius, editorStyle.borderBottomRightRadius, editorStyle.borderBottomLeftRadius],
				borderColor: editorStyle.borderColor,
				allBorderBackgroundsUseBorderBox: editorStyle.backgroundOrigin.split(', ').every(origin => origin === 'border-box'),
				cornerBorderCount: editorStyle.backgroundImage.split('radial-gradient').length - 1,
			},
			editorContentRadius: editorContentStyle.borderRadius,
			webviewOverlayCorners: [webviewOverlayContentStyle.borderTopLeftRadius, webviewOverlayContentStyle.borderTopRightRadius, webviewOverlayContentStyle.borderBottomRightRadius, webviewOverlayContentStyle.borderBottomLeftRadius],
			modalWebviewOverlayRadius: modalWebviewOverlayContentStyle.borderRadius,
		}, {
			activityBar: {
				corners: ['0px', '0px', '0px', '0px'],
				cornerBorderCount: 0,
			},
			sideBar: {
				margin: ['0px', '0px', '0px', '0px'],
				corners: ['0px', '0px', '0px', '0px'],
				borderColor: 'rgba(0, 0, 0, 0)',
				allBorderBackgroundsUseBorderBox: true,
				cornerBorderCount: 0,
			},
			panel: {
				corners: ['0px', '0px', '0px', '0px'],
				borderColor: 'rgba(0, 0, 0, 0)',
				allBorderBackgroundsUseBorderBox: true,
				cornerBorderCount: 0,
			},
			auxiliaryBar: {
				corners: ['0px', '0px', '0px', '0px'],
				cornerBorderCount: 0,
			},
			editor: {
				margin: ['0px', '0px', '0px', '0px'],
				corners: ['0px', '0px', '0px', '0px'],
				borderColor: 'rgba(0, 0, 0, 0)',
				allBorderBackgroundsUseBorderBox: true,
				cornerBorderCount: 0,
			},
			editorContentRadius: '0px',
			webviewOverlayCorners: ['0px', '0px', '0px', '0px'],
			modalWebviewOverlayRadius: '8px',
		});
	});

	test('compact perimeter stays flush with hidden window chrome and restores the default density', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui floating-panels');
		root.style.cssText = '--vscode-cornerRadius-large: 8px; --vscode-spacing-size40: 4px; --vscode-spacing-sizeNone: 0px;';
		store.add(toDisposable(() => root.remove()));
		const grid = appendElement(root, 'monaco-grid-view');
		const parts = [
			'activitybar left',
			'activitybar right',
			'sidebar floating-part-outer-left floating-part-outer-top floating-part-outer-bottom',
			'auxiliarybar floating-part-outer-right floating-part-outer-top floating-part-outer-bottom',
			'panel top floating-part-outer-left floating-part-outer-right floating-part-outer-top floating-part-outer-bottom',
			'panel bottom floating-part-outer-left floating-part-outer-right floating-part-outer-top floating-part-outer-bottom',
			'editor floating-editor-outer-left floating-editor-outer-right floating-editor-outer-top floating-editor-outer-bottom',
		].map(className => appendElement(grid, `part ${className}`));
		const readGeometry = () => parts.map(part => {
			const style = getWindow(part).getComputedStyle(part);
			return { margin: style.margin, radius: style.borderRadius };
		});
		const defaultGeometry = readGeometry();

		for (const chromeClasses of ['', 'top-window-edge', 'nostatusbar', 'top-window-edge nostatusbar']) {
			root.className = `monaco-workbench modern-ui floating-panels modern-ui-compact ${chromeClasses}`;
			assert.deepStrictEqual(readGeometry(), parts.map(() => ({ margin: '0px', radius: '0px' })), chromeClasses);
		}

		root.className = 'monaco-workbench modern-ui floating-panels';
		assert.deepStrictEqual(readGeometry(), defaultGeometry);
	});

	test('uses the editor background for the connected surface', () => {
		const backgrounds = [
			{ editor: '#1f1f1f', tab: '#ffffff17' },
			{ editor: '#ffffff', tab: '#2468ac' },
			{ editor: '#1f1f1f', tab: '#00000000' },
		].map(({ editor, tab }) => {
			const theme = ColorThemeData.createUnloadedTheme('vs-dark', {
				[editorBackground]: editor,
				[MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: tab,
			});
			const css = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return /--modern-ui-connected-tab-surface: (?<background>[^;]+);/.exec(css)?.groups?.background;
		});

		assert.deepStrictEqual(backgrounds, ['#1f1f1f', '#ffffff', '#1f1f1f']);
	});

	test('uses legacy background customizations for connected tabs', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', {
			[editorBackground]: '#000000',
			[EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#111111',
		});
		theme.setCustomColors({
			[TAB_ACTIVE_BACKGROUND]: '#123456',
			[TAB_UNFOCUSED_ACTIVE_BACKGROUND]: '#234567',
			[TAB_INACTIVE_BACKGROUND]: '#345678',
			[TAB_UNFOCUSED_INACTIVE_BACKGROUND]: '#456789',
			[TAB_HOVER_BACKGROUND]: '#56789A',
			[TAB_UNFOCUSED_HOVER_BACKGROUND]: '#6789AB',
		});

		const style = document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, '.legacy-connected-tab-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));

		const root = appendElement(document.body, 'legacy-connected-tab-theme monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		store.add(toDisposable(() => root.remove()));
		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const createGroup = (active: boolean) => {
			const group = appendElement(content, `editor-group-container${active ? ' active' : ''}`);
			const title = appendElement(group, 'title tabs');
			const tabs = appendElement(appendElement(title, 'tabs-and-actions-container'), 'tabs-container');
			const activeTab = appendElement(tabs, 'tab active');
			const activeFill = appendElement(activeTab, 'tab-fill');
			const inactiveFill = appendElement(appendElement(tabs, 'tab'), 'tab-fill');
			const upperTab = appendElement(tabs, 'tab connected-tab-upper-row');
			const upperHoverProbe = appendElement(upperTab, 'upper-hover-probe');
			upperHoverProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-hover-background)';
			const upperUnfocusedHoverProbe = appendElement(upperTab, 'upper-unfocused-hover-probe');
			upperUnfocusedHoverProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-unfocused-hover-background)';
			const upperUnfocusedActionProbe = appendElement(upperTab, 'upper-unfocused-action-probe');
			upperUnfocusedActionProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-action-unfocused-hover-background)';
			const hoverProbe = appendElement(title, 'hover-probe');
			hoverProbe.style.backgroundColor = `var(--modern-ui-editor-tab-${active ? '' : 'unfocused-'}hover-background)`;
			const activeHoverProbe = appendElement(title, 'active-hover-probe');
			activeHoverProbe.style.backgroundColor = 'var(--modern-ui-connected-tab-active-hover-background)';
			return { activeFill, inactiveFill, upperHoverProbe, upperUnfocusedHoverProbe, upperUnfocusedActionProbe, hoverProbe, activeHoverProbe };
		};
		const activeGroup = createGroup(true);
		const unfocusedGroup = createGroup(false);
		const targetWindow = getWindow(root);
		const colors = (group: ReturnType<typeof createGroup>) => ({
			active: targetWindow.getComputedStyle(group.activeFill).backgroundColor,
			inactive: targetWindow.getComputedStyle(group.inactiveFill).backgroundColor,
			upperHover: targetWindow.getComputedStyle(group.upperHoverProbe).backgroundColor,
			upperUnfocusedHover: targetWindow.getComputedStyle(group.upperUnfocusedHoverProbe).backgroundColor,
			upperUnfocusedAction: targetWindow.getComputedStyle(group.upperUnfocusedActionProbe).backgroundColor,
			hover: targetWindow.getComputedStyle(group.hoverProbe).backgroundColor,
			activeHover: targetWindow.getComputedStyle(group.activeHoverProbe).backgroundColor,
		});

		assert.deepStrictEqual({
			activeGroup: colors(activeGroup),
			unfocusedGroup: colors(unfocusedGroup),
		}, {
			activeGroup: {
				active: 'rgb(18, 52, 86)',
				inactive: 'rgb(52, 86, 120)',
				upperHover: 'rgb(86, 120, 154)',
				upperUnfocusedHover: 'rgb(103, 137, 171)',
				upperUnfocusedAction: 'rgb(103, 137, 171)',
				hover: 'rgb(86, 120, 154)',
				activeHover: 'rgb(86, 120, 154)',
			},
			unfocusedGroup: {
				active: 'rgb(35, 69, 103)',
				inactive: 'rgb(69, 103, 137)',
				upperHover: 'rgb(86, 120, 154)',
				upperUnfocusedHover: 'rgb(103, 137, 171)',
				upperUnfocusedAction: 'rgb(103, 137, 171)',
				hover: 'rgb(103, 137, 171)',
				activeHover: 'rgb(103, 137, 171)',
			},
		});
	});

	test('uses legacy border customizations for connected tabs', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--modern-ui-editor-tab-custom-active-border-top', '#123456');
		root.style.setProperty('--modern-ui-editor-tab-custom-unfocused-active-border-top', '#234567');
		root.style.setProperty('--vscode-tab-selectedBorderTop', '#56789a');
		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const createGroup = (active: boolean) => {
			const group = appendElement(content, `editor-group-container${active ? ' active' : ''}`);
			const title = appendElement(group, 'title tabs');
			const tabs = appendElement(appendElement(title, 'tabs-and-actions-container'), 'tabs-container');
			const activeTab = appendElement(tabs, 'tab active connected-tab-top-row tab-border-top tab-border-bottom');
			activeTab.style.setProperty('--tab-border-top-color', active ? '#123456' : '#234567');
			activeTab.style.setProperty('--tab-border-bottom-color', active ? '#345678' : '#456789');
			const activeFill = appendElement(activeTab, 'tab-fill');
			const activeEdge = appendElement(activeTab, 'tab-connected-edge');
			const activeTopBorder = appendElement(activeTab, 'tab-border-top-container');
			const activeBottomBorder = appendElement(activeTab, 'tab-border-bottom-container');
			const selectedTab = appendElement(tabs, 'tab selected tab-border-top');
			selectedTab.style.setProperty('--tab-border-top-color', '#56789a');
			const selectedFill = appendElement(selectedTab, 'tab-fill');
			const selectedTopBorder = appendElement(selectedTab, 'tab-border-top-container');
			return { activeFill, activeEdge, activeTopBorder, activeBottomBorder, selectedFill, selectedTopBorder };
		};
		const activeGroup = createGroup(true);
		const unfocusedGroup = createGroup(false);
		const targetWindow = getWindow(root);
		const borderStyles = (group: ReturnType<typeof createGroup>) => {
			const activeTop = targetWindow.getComputedStyle(group.activeTopBorder);
			const activeBottom = targetWindow.getComputedStyle(group.activeBottomBorder);
			const selectedTop = targetWindow.getComputedStyle(group.selectedTopBorder);
			return {
				activeTop: [activeTop.display, targetWindow.getComputedStyle(group.activeFill).borderTopColor, targetWindow.getComputedStyle(group.activeEdge).borderTopColor],
				activeBottom: [activeBottom.display, activeBottom.backgroundColor],
				selectedTop: [selectedTop.display, targetWindow.getComputedStyle(group.selectedFill).borderTopColor],
			};
		};

		assert.deepStrictEqual({
			activeGroup: borderStyles(activeGroup),
			unfocusedGroup: borderStyles(unfocusedGroup),
		}, {
			activeGroup: {
				activeTop: ['none', 'rgba(0, 0, 0, 0)', 'rgb(18, 52, 86)'],
				activeBottom: ['block', 'rgb(52, 86, 120)'],
				selectedTop: ['none', 'rgb(86, 120, 154)'],
			},
			unfocusedGroup: {
				activeTop: ['none', 'rgba(0, 0, 0, 0)', 'rgb(35, 69, 103)'],
				activeBottom: ['block', 'rgb(69, 103, 137)'],
				selectedTop: ['none', 'rgb(86, 120, 154)'],
			},
		});
	});

	test('uses explicitly customized selected borders only when the active top border is absent', () => {
		const root = appendElement(document.body, 'selected-border-fallback monaco-workbench modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		root.appendChild(style);
		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const indicators = [true, false].map(active => {
			const group = appendElement(content, `editor-group-container${active ? ' active' : ''}`);
			const title = appendElement(group, 'title tabs');
			const tabs = appendElement(appendElement(title, 'tabs-and-actions-container'), 'tabs-container');
			const tab = appendElement(tabs, 'tab active selected tab-border-top');
			appendElement(tab, 'tab-fill');
			appendElement(tab, 'tab-border-top-container');
			return appendElement(tab, 'tab-connected-edge');
		});
		const cases: { colors: Record<string, string>; customizations: Record<string, string>; expected: string[] }[] = [
			{ colors: {}, customizations: {}, expected: ['rgb(37, 37, 38)', 'rgb(37, 37, 38)'] },
			{ colors: {}, customizations: { 'tab.selectedBorderTop': '#a3e635' }, expected: ['rgb(163, 230, 53)', 'rgb(163, 230, 53)'] },
			{ colors: { 'tab.activeBorderTop': '#3994bc' }, customizations: { 'tab.selectedBorderTop': '#a3e635' }, expected: ['rgb(37, 37, 38)', 'rgb(37, 37, 38)'] },
			{ colors: {}, customizations: { 'tab.selectedBorderTop': '#a3e635', 'tab.activeBorderTop': '#22d3ee', 'tab.unfocusedActiveBorderTop': '#c084fc' }, expected: ['rgb(34, 211, 238)', 'rgb(192, 132, 252)'] },
			{ colors: {}, customizations: { 'tab.selectedBorderTop': '#a3e635', 'tab.activeBorderTop': '#00000000' }, expected: ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'] },
		];
		const actual = cases.map(({ colors, customizations }) => {
			const theme = ColorThemeData.createUnloadedTheme('vs-dark', colors);
			theme.setCustomColors(customizations);
			style.textContent = generateColorThemeCSS(theme, '.selected-border-fallback', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return indicators.map(indicator => getWindow(indicator).getComputedStyle(indicator).borderTopColor);
		});
		assert.deepStrictEqual(actual, cases.map(testCase => testCase.expected));
	});

	test('preserves hover action customization on connected wrapped and separate pinned rows', () => {
		const root = appendElement(document.body, 'upper-action-customization monaco-workbench modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		root.appendChild(style);
		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const probes = [true, false].flatMap(active => {
			const group = appendElement(content, `editor-group-container${active ? ' active' : ''}`);
			return ['single', 'wrapped', 'pinned'].map(layout => {
				const title = appendElement(group, `title tabs${layout === 'pinned' ? ' two-tab-bars' : ''}`);
				const row = appendElement(title, `tabs-and-actions-container${layout === 'wrapped' ? ' wrapping' : ''}`);
				const tabs = appendElement(row, 'tabs-container');
				const tab = appendElement(tabs, `tab${layout === 'single' ? '' : ' connected-tab-upper-row'}`);
				const probe = appendElement(tab, 'action-hover-probe');
				probe.style.backgroundColor = `var(--modern-ui-editor-tab-action-${active ? '' : 'unfocused-'}hover-background)`;
				return probe;
			});
		});
		const actual = [false, true].map(customizeAction => {
			const theme = ColorThemeData.createUnloadedTheme('vs-dark');
			theme.setCustomColors({
				[MODERN_EDITOR_TAB_HOVER_BACKGROUND]: '#7c2d12',
				...(customizeAction ? { [MODERN_EDITOR_TAB_HOVER_ACTION_BACKGROUND]: '#5a1f0c' } : {}),
			});
			style.textContent = generateColorThemeCSS(theme, '.upper-action-customization', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return probes.map(probe => getWindow(probe).getComputedStyle(probe).backgroundColor);
		});
		assert.deepStrictEqual(actual, [Array(6).fill('rgb(124, 45, 18)'), Array(6).fill('rgb(90, 31, 12)')]);
	});

	test('uses separate connected strip and border colors without changing the editor group header', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		root.appendChild(style);
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const headerProbe = appendElement(title, 'header-color-probe');
		headerProbe.style.backgroundColor = 'var(--vscode-editorGroupHeader-tabsBackground)';
		const tabs = appendElement(row, 'tabs-container');
		appendElement(tabs, 'tab');
		const tab = appendElement(tabs, 'tab active');
		const fill = appendElement(tab, 'tab-fill');
		const edge = appendElement(tab, 'tab-connected-edge');
		const actions = appendElement(tab, 'tab-actions');
		const action = appendElement(actions, 'action-label');
		action.tabIndex = 0;
		action.focus();
		const targetWindow = getWindow(root);
		const results = ['#2468ac', '#ff000080', '#00000000'].map(color => {
			const theme = ColorThemeData.createUnloadedTheme('vs', {
				[editorBackground]: '#ffffff',
				'editorGroup.border': '#123456',
				'editorGroupHeader.tabsBorder': '#445566',
				[MODERN_PANEL_BORDER]: '#778899',
				'editorGroupHeader.tabsBackground': '#eeeeee',
				[EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#ddeeff',
				[MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#abcdef',
			});
			theme.setCustomColors({
				[MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: color,
				[TAB_ACTIVE_BACKGROUND]: '#654321',
			});
			style.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return {
				surface: [
					targetWindow.getComputedStyle(fill).backgroundColor,
					targetWindow.getComputedStyle(edge).borderTopColor,
					targetWindow.getComputedStyle(fill, '::before').borderRightColor,
					targetWindow.getComputedStyle(fill, '::after').borderLeftColor,
					targetWindow.getComputedStyle(row, '::after').backgroundColor,
					targetWindow.getComputedStyle(actions).backgroundColor,
				],
				header: targetWindow.getComputedStyle(headerProbe).backgroundColor,
				strip: targetWindow.getComputedStyle(row).backgroundColor,
				editorSplitBorder: theme.getColor('editorGroup.border')?.toString(),
			};
		});

		assert.deepStrictEqual(results, [
			{ surface: ['rgb(36, 104, 172)', ...Array(4).fill('rgb(119, 136, 153)'), 'rgba(0, 0, 0, 0)'], header: 'rgb(238, 238, 238)', strip: 'rgb(221, 238, 255)', editorSplitBorder: '#123456' },
			{ surface: ['rgba(255, 0, 0, 0.5)', ...Array(4).fill('rgb(119, 136, 153)'), 'rgba(0, 0, 0, 0)'], header: 'rgb(238, 238, 238)', strip: 'rgb(221, 238, 255)', editorSplitBorder: '#123456' },
			{ surface: ['rgba(0, 0, 0, 0)', ...Array(4).fill('rgb(119, 136, 153)'), 'rgba(0, 0, 0, 0)'], header: 'rgb(238, 238, 238)', strip: 'rgb(221, 238, 255)', editorSplitBorder: '#123456' },
		]);
	});

	test('keeps the shared connected strip on the standard header background outside Modern UI', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		root.appendChild(style);
		const stripProbe = appendElement(root, 'strip-color-probe');
		stripProbe.style.backgroundColor = 'var(--modern-ui-connected-tab-strip-background)';
		const hoverProbe = appendElement(root, 'hover-color-probe');
		hoverProbe.style.backgroundColor = 'var(--modern-ui-connected-tab-upper-hover-background)';
		const theme = ColorThemeData.createUnloadedTheme('vs', {
			[editorBackground]: '#ffffff',
			[EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#f8f8f8',
			[EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#e5e5e5',
			[MODERN_EDITOR_TAB_HOVER_BACKGROUND]: '#00000080',
		});
		style.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		const targetWindow = getWindow(root);
		const colors = () => ({
			strip: targetWindow.getComputedStyle(stripProbe).backgroundColor,
			hover: targetWindow.getComputedStyle(hoverProbe).backgroundColor,
		});

		const shared = colors();
		root.classList.add('modern-ui');
		const editor = colors();

		assert.deepStrictEqual({ shared, editor }, {
			shared: { strip: 'rgb(248, 248, 248)', hover: 'rgb(123, 123, 123)' },
			editor: { strip: 'rgb(229, 229, 229)', hover: 'rgb(114, 114, 114)' },
		});
	});

	test('applies a customized tabs background to the connected editor strip unless the connected background is customized too', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		root.appendChild(style);
		const editor = appendElement(root, 'part editor');
		const strip = appendElement(editor, 'modern-ui-editor-tab-strip');
		const panel = appendElement(root, 'part panel pane-composite-part');
		const panelTitle = appendElement(panel, 'title has-composite-bar');
		const targetWindow = getWindow(root);
		const colors = (customColors: Record<string, string>) => {
			const theme = ColorThemeData.createUnloadedTheme('vs', {
				[editorBackground]: '#ffffff',
				[EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#f8f8f8',
				[EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#e5e5e5',
			});
			theme.setCustomColors(customColors);
			style.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return {
				editor: targetWindow.getComputedStyle(strip).backgroundColor,
				panel: targetWindow.getComputedStyle(panelTitle).backgroundImage,
			};
		};

		assert.deepStrictEqual([
			colors({}),
			colors({ [EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#ae0e0e' }),
			colors({ [EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#ae0e0e', [EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#123456' }),
		], [
			{ editor: 'rgb(229, 229, 229)', panel: 'linear-gradient(rgb(229, 229, 229), rgb(229, 229, 229))' },
			{ editor: 'rgb(174, 14, 14)', panel: 'linear-gradient(rgb(229, 229, 229), rgb(229, 229, 229))' },
			{ editor: 'rgb(18, 52, 86)', panel: 'linear-gradient(rgb(18, 52, 86), rgb(18, 52, 86))' },
		]);
	});

	test('uses connected editor strip colors for shared tabs and the Agents panel', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui-tabs modern-ui-connected-editor-tabs agent-sessions-workbench');
		store.add(toDisposable(() => root.remove()));
		const style = appendElement(root, 'theme');
		const themeStyle = document.createElement('style');
		style.appendChild(themeStyle);
		const strip = appendElement(root, 'modern-ui-editor-tab-strip');
		const panel = appendElement(root, 'part panel bottom panel-labels');
		const panelProbe = appendElement(panel, 'panel-strip-probe');
		panelProbe.style.backgroundColor = 'var(--modern-ui-connected-tab-strip-background)';
		const colors = (customizations: Record<string, string>) => {
			const theme = ColorThemeData.createUnloadedTheme('vs', {
				[editorBackground]: '#ffffff',
				[EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#f8f8f8',
				[EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#e5e5e5',
			});
			theme.setCustomColors(customizations);
			themeStyle.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return [getWindow(strip).getComputedStyle(strip).backgroundColor, getWindow(panelProbe).getComputedStyle(panelProbe).backgroundColor];
		};

		assert.deepStrictEqual([
			colors({}),
			colors({ [EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#ae0e0e' }),
			colors({ [EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#ae0e0e', [EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#123456' }),
			colors({}),
		], [
			['rgb(229, 229, 229)', 'rgb(229, 229, 229)'],
			['rgb(174, 14, 14)', 'rgb(174, 14, 14)'],
			['rgb(18, 52, 86)', 'rgb(18, 52, 86)'],
			['rgb(229, 229, 229)', 'rgb(229, 229, 229)'],
		]);
	});

	test('shared tab dividers follow editor tab states', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui-tabs');
		root.style.setProperty('--vscode-tab-divider', '#123456');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-spacing-size160', '16px');
		store.add(toDisposable(() => root.remove()));
		const list = appendElement(root, 'modern-ui-editor-tab-list');
		const first = appendElement(list, 'modern-ui-editor-tab active');
		const second = appendElement(list, 'modern-ui-editor-tab');
		const divider = () => ({
			content: getWindow(second).getComputedStyle(second, '::before').content,
			color: getWindow(second).getComputedStyle(second, '::before').backgroundColor,
		});
		const pill = divider();
		root.classList.add('modern-ui-connected-editor-tabs');
		const connectedActive = divider();
		first.classList.remove('active');
		const connectedInactive = divider();
		root.classList.add('hc-black');
		const highContrast = divider();

		assert.deepStrictEqual({ pill, connectedActive, connectedInactive, highContrast }, {
			pill: { content: '""', color: 'rgb(18, 52, 86)' },
			connectedActive: { content: 'none', color: 'rgba(0, 0, 0, 0)' },
			connectedInactive: { content: '""', color: 'rgb(18, 52, 86)' },
			highContrast: { content: 'none', color: 'rgba(0, 0, 0, 0)' },
		});
	});

	test('keeps selected pill surfaces visible beneath transparent tab actions', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		root.appendChild(style);
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container wrapping');
		const tabs = appendElement(row, 'tabs-container');
		const tab = appendElement(tabs, 'tab connected-tab-upper-row');
		const fill = appendElement(tab, 'tab-fill');
		const hoverProbe = appendElement(tab, 'hover-color-probe');
		hoverProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-hover-background)';
		const actions = appendElement(tab, 'tab-actions');
		const action = appendElement(actions, 'action-label');
		action.tabIndex = 0;
		action.focus();
		const targetWindow = getWindow(root);

		for (const { themeId, strip, hover, expected } of [
			{ themeId: 'vs-dark', strip: '#202020', hover: '#ffffff80', expected: 'rgb(143, 143, 143)' },
			{ themeId: 'vs', strip: '#eeeeee', hover: '#00000080', expected: 'rgb(118, 118, 118)' },
			{ themeId: 'vs', strip: '#eeeeee', hover: '#2468ac', expected: 'rgb(36, 104, 172)' },
			{ themeId: 'vs-dark', strip: '#202020', hover: '#ffffff00', expected: 'rgb(32, 32, 32)' },
			{ themeId: 'hc-black', strip: '#000000', hover: '#ffffff', expected: 'rgb(255, 255, 255)' },
			{ themeId: 'hc-light', strip: '#ffffff', hover: '#000000', expected: 'rgb(0, 0, 0)' },
		]) {
			const theme = ColorThemeData.createUnloadedTheme(themeId, {
				[editorBackground]: '#112233',
				'editorGroupHeader.tabsBackground': strip,
				[MODERN_EDITOR_TAB_HOVER_BACKGROUND]: hover,
			});
			style.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			const highContrast = themeId.startsWith('hc-');
			for (const compact of [false, true]) {
				root.className = `monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs ${themeId}`;
				title.classList.toggle('compact-height', compact);
				for (const focusedGroup of [false, true]) {
					group.classList.toggle('active', focusedGroup);
					for (const actionsLeft of [false, true]) {
						tab.classList.toggle('tab-actions-left', actionsLeft);
						for (const active of [false, true]) {
							tab.classList.toggle('active', active);
							const stripColor = targetWindow.getComputedStyle(row).backgroundColor;
							assert.deepStrictEqual({
								fill: targetWindow.getComputedStyle(fill).backgroundColor,
								hover: targetWindow.getComputedStyle(hoverProbe).backgroundColor,
								actions: targetWindow.getComputedStyle(actions).backgroundColor,
							}, {
								fill: active ? 'rgb(17, 34, 51)' : highContrast ? 'rgba(0, 0, 0, 0)' : stripColor,
								hover: expected,
								actions: 'rgba(0, 0, 0, 0)',
							}, `${themeId}, ${hover}, compact: ${compact}, focused group: ${focusedGroup}, actions left: ${actionsLeft}, active: ${active}`);
						}
					}
				}
			}
		}
	});

	test('composites translucent connected strip colors only once', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		root.appendChild(style);
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const tabs = appendElement(row, 'tabs-container');
		const tab = appendElement(tabs, 'tab');
		const fill = appendElement(tab, 'tab-fill');
		const actions = appendElement(tab, 'tab-actions');
		const action = appendElement(actions, 'action-label');
		action.tabIndex = 0;
		const stickyMask = appendElement(row, 'sticky-tabs-background');
		const addTab = appendElement(tabs, 'tabs-bar-add-tab');
		const targetWindow = getWindow(root);
		for (const [strip, expected] of [
			['#ffffff80', 'rgb(143, 143, 143)'],
			['#ffffff00', 'rgb(32, 32, 32)'],
			['#abcdef', 'rgb(171, 205, 239)'],
			[undefined, 'rgb(32, 32, 32)'],
		]) {
			for (const themeId of strip ? ['vs-dark', 'vs', 'hc-black', 'hc-light'] : ['hc-black', 'hc-light']) {
				root.className = `monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs ${themeId}`;
				const theme = ColorThemeData.createUnloadedTheme(themeId, {
					[editorBackground]: '#202020',
					...(strip ? { 'editorGroupHeader.tabsBackground': strip } : {}),
				});
				style.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
				action.focus();
				const highContrast = themeId.startsWith('hc-');
				for (const wrapped of [false, true]) {
					row.classList.toggle('wrapping', wrapped);
					assert.deepStrictEqual({
						strip: [row, stickyMask, addTab].map(element => targetWindow.getComputedStyle(element).backgroundColor),
						addBacking: targetWindow.getComputedStyle(addTab, '::before').backgroundColor,
						fill: targetWindow.getComputedStyle(fill).backgroundColor,
						actionMask: highContrast ? targetWindow.getComputedStyle(actions).backgroundColor : undefined,
					}, {
						strip: [expected, expected, 'rgba(0, 0, 0, 0)'],
						addBacking: expected,
						fill: highContrast ? 'rgba(0, 0, 0, 0)' : expected,
						actionMask: highContrast ? 'rgba(0, 0, 0, 0)' : undefined,
					}, `${themeId}, ${strip}, wrapped: ${wrapped}`);
				}
			}
		}
	});

	test('retains the empty root connected editor frame in high contrast', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-cornerRadius-large: 8px; --vscode-focusBorder: #ffaa00; --vscode-contrastBorder: #00aaff; --vscode-modernPanel-border: #00ffff;';
		const editor = appendElement(root, 'part editor editor-tabs-multiple');
		const content = appendElement(editor, 'content empty');
		const group = appendElement(content, 'editor-group-container empty active');
		const title = appendElement(group, 'title tabs');
		const body = appendElement(group, 'editor-container');
		const targetWindow = getWindow(root);
		for (const theme of ['vs-dark', 'vs', 'hc-black', 'hc-light']) {
			root.className = `monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs ${theme}`;
			for (const floating of [false, true]) {
				root.classList.toggle('floating-panels', floating);
				for (const empty of [false, true, false]) {
					content.classList.toggle('empty', empty);
					group.classList.toggle('empty', empty);
					const frame = targetWindow.getComputedStyle(group, '::after');
					const hasFrame = theme.startsWith('hc-');
					assert.deepStrictEqual({
						frame: frame.content,
						border: hasFrame ? [frame.borderTopWidth, frame.borderTopColor, frame.borderRadius, frame.pointerEvents] : undefined,
						hiddenHosts: empty ? [title, body].map(element => targetWindow.getComputedStyle(element).display) : undefined,
					}, {
						frame: hasFrame ? '""' : 'none',
						border: hasFrame ? ['1px', 'rgb(0, 255, 255)', '8px', 'none'] : undefined,
						hiddenHosts: empty ? ['none', 'none'] : undefined,
					}, `${theme}, floating: ${floating}, empty: ${empty}`);
				}
			}
		}
	});

	test('preserves upper-row pill gutters for wrapped and pinned rows', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = '--vscode-spacing-size20: 2px; --vscode-cornerRadius-small: 4px; --vscode-strokeThickness: 1px;';
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const tabs = appendElement(row, 'tabs-container');
		const tab = appendElement(tabs, 'tab active connected-tab-upper-row');
		const fill = appendElement(tab, 'tab-fill');
		for (const pinnedRow of [false, true]) {
			title.classList.toggle('two-tab-bars', pinnedRow);
			row.classList.toggle('wrapping', !pinnedRow);
			for (const rowEnd of ['', 'last-in-row', 'connected-tab-right-edge']) {
				tab.className = `tab active connected-tab-upper-row ${rowEnd}`;
				const style = getWindow(fill).getComputedStyle(fill);
				assert.deepStrictEqual(
					[style.left, style.right],
					['2px', '2px'],
					`pinned row: ${pinnedRow}, row end: ${rowEnd}`
				);
			}
		}
	});

	test('hidden connected close slots do not intercept pointer input', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs tab-actions-reserve-space');
		const tabs = appendElement(title, 'tabs-container');
		const tab = appendElement(tabs, 'tab sizing-fit');
		const actions = appendElement(tab, 'tab-actions');
		const action = appendElement(actions, 'action-label');
		action.tabIndex = 0;
		const targetWindow = getWindow(root);
		for (const state of ['', 'active', 'dirty', 'sticky', 'focus', '']) {
			action.blur();
			tab.className = `tab sizing-fit ${state === 'focus' ? '' : state}`;
			if (state === 'focus') {
				action.focus();
			}
			assert.deepStrictEqual([targetWindow.getComputedStyle(actions).pointerEvents, targetWindow.getComputedStyle(action).pointerEvents],
				Array(2).fill(state ? 'auto' : 'none'), state || 'hidden');
		}
	});

	test('raises active connected sticky shoulders above peers but below scrollbars', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const scrollable = appendElement(row, 'monaco-scrollable-element');
		const scrollbar = appendElement(scrollable, 'scrollbar');
		const tabs = appendElement(scrollable, 'tabs-container');
		const active = appendElement(tabs, 'tab');
		const peer = appendElement(tabs, 'tab');
		const targetWindow = getWindow(root);
		for (const sizing of ['fit', 'shrink', 'fixed']) {
			for (const sticky of ['compact', 'shrink']) {
				active.className = `tab active sticky sizing-${sizing} sticky-${sticky}`;
				peer.className = `tab sticky sizing-${sizing} sticky-${sticky}`;
				for (const disabled of [false, true]) {
					tabs.classList.toggle('disable-sticky-tabs', disabled);
					assert.deepStrictEqual([active, peer, scrollbar].map(element => targetWindow.getComputedStyle(element).zIndex),
						[disabled ? 'auto' : '9', disabled ? 'auto' : '8', '11']);
				}
			}
		}
	});

	test('preserves a single HC frame in every tab mode without changing the outer card geometry', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs floating-panels');
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = '--vscode-editor-border: #123456; --vscode-editorGroup-border: #123456; --vscode-modernPanel-border: #00ffff; --vscode-focusBorder: #ffaa00; --vscode-strokeThickness: 1px; --vscode-cornerRadius-large: 8px;';
		const grid = appendElement(root, 'monaco-grid-view');
		const editor = appendElement(grid, 'part editor floating-editor-outer-left floating-editor-outer-top');
		editor.style.cssText = 'width: 500px; height: 350px;';
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title');
		appendElement(group, 'editor-container');
		const geometry = () => [editor, content].map(element => {
			const bounds = element.getBoundingClientRect();
			return [bounds.x, bounds.y, bounds.width, bounds.height];
		});
		for (const floating of [false, true]) {
			root.classList.toggle('floating-panels', floating);
			const baseline = geometry();
			for (const theme of ['vs-dark', 'vs', 'hc-black', 'hc-light']) {
				root.classList.remove('vs-dark', 'vs', 'hc-black', 'hc-light');
				root.classList.add(theme);
				for (const connected of [false, true]) {
					root.classList.toggle('modern-ui-connected-editor-tabs', connected);
					for (const compact of [false, true]) {
						root.classList.toggle('modern-ui-compact', compact);
						for (const showTabs of ['multiple', 'single', 'none', 'multiple']) {
							editor.classList.toggle('editor-tabs-multiple', showTabs === 'multiple');
							title.classList.toggle('tabs', showTabs === 'multiple');
							const style = getWindow(editor).getComputedStyle(editor);
							const groupFrame = getWindow(group).getComputedStyle(group, '::after');
							const connectedFrame = connected && showTabs === 'multiple';
							const sharedCard = connectedFrame && theme.startsWith('hc-');
							assert.deepStrictEqual({
								geometry: geometry(),
								border: [style.borderTopWidth, style.borderLeftWidth, style.borderColor],
								compactStroke: floating && compact ? style.getPropertyValue('--modern-ui-floating-card-stroke-color').trim() : undefined,
								groupFrame: [groupFrame.content, groupFrame.borderLeftWidth, groupFrame.borderTopWidth, groupFrame.borderRadius],
							}, {
								geometry: baseline,
								border: ['1px', '1px', floating && compact ? 'rgba(0, 0, 0, 0)' : sharedCard ? 'rgb(0, 255, 255)' : 'rgb(18, 52, 86)'],
								compactStroke: floating && compact ? connectedFrame && theme.startsWith('hc-') ? '#00ffff' : '#123456' : undefined,
								groupFrame: sharedCard ? ['none', '1px', '1px', '8px'] : ['none', '0px', '0px', '0px'],
							}, `${theme}, floating: ${floating}, connected: ${connected}, compact: ${compact}, showTabs: ${showTabs}`);
						}
					}
				}
			}
		}
	});

	test('connects HC group borders without moving content when themes or active groups change', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = 'width: 500px; color: #cccccc; --vscode-spacing-size20: 2px; --vscode-spacing-size40: 4px; --vscode-cornerRadius-small: 4px; --vscode-cornerRadius-large: 8px; --vscode-strokeThickness: 1px;';
		const themeStyle = document.createElement('style');
		root.appendChild(themeStyle);
		const editor = appendElement(root, 'part editor editor-tabs-multiple');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const tabs = appendElement(row, 'tabs-container');
		const firstFill = appendElement(appendElement(tabs, 'tab first-in-row'), 'tab-fill');
		const tab = appendElement(tabs, 'tab active connected-tab-top-row');
		tab.style.width = '120px';
		const fill = appendElement(tab, 'tab-fill');
		const { label, name } = createEditorTabLabel(tab);
		name.textContent = 'main.ts';
		const breadcrumbs = appendElement(title, 'breadcrumbs-below-tabs');
		breadcrumbs.style.height = '22px';
		const header = appendElement(title, 'editor-group-header');
		header.style.height = '32px';
		const body = appendElement(group, 'editor-container');
		body.style.height = '240px';
		const targetWindow = getWindow(root);
		const geometry = () => [row, tab, fill, label, breadcrumbs, header, body].map(element => {
			const bounds = element.getBoundingClientRect();
			return [bounds.x, bounds.y, bounds.width, bounds.height];
		});
		let baseline: number[][] | undefined;
		for (const themeType of ['vs-dark', 'vs', 'hc-black', 'hc-light']) {
			root.classList.remove('vs-dark', 'vs', 'hc-black', 'hc-light');
			root.classList.add(themeType);
			const theme = ColorThemeData.createUnloadedTheme(themeType, {
				[editorBackground]: '#333333',
				'editorGroupHeader.tabsBorder': '#252526',
				focusBorder: '#ffaa00',
				contrastBorder: '#888888',
				[MODERN_PANEL_BORDER]: '#00ffff',
			});
			themeStyle.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			baseline ??= geometry();
			for (const active of [true, false]) {
				group.classList.toggle('active', active);
				const highContrast = themeType.startsWith('hc-');
				const border = highContrast ? (active ? 'rgb(255, 170, 0)' : 'rgb(136, 136, 136)') : 'rgb(0, 255, 255)';
				const frame = targetWindow.getComputedStyle(group, '::after');
				assert.deepStrictEqual({
					geometry: geometry(),
					firstBorderLeftWidth: targetWindow.getComputedStyle(firstFill).borderLeftWidth,
					cap: [targetWindow.getComputedStyle(fill).borderTopColor, targetWindow.getComputedStyle(fill).borderLeftColor],
					shoulders: [
						[targetWindow.getComputedStyle(fill, '::before').borderRightColor, targetWindow.getComputedStyle(fill, '::before').borderBottomColor],
						[targetWindow.getComputedStyle(fill, '::after').borderLeftColor, targetWindow.getComputedStyle(fill, '::after').borderBottomColor],
					],
					separator: targetWindow.getComputedStyle(row, '::after').backgroundColor,
					frame: [frame.content, frame.borderLeftWidth, frame.borderBottomWidth, frame.borderTopWidth, highContrast ? frame.borderLeftColor : undefined, frame.borderRadius, frame.pointerEvents],
					headerBackground: targetWindow.getComputedStyle(header).backgroundColor,
				}, {
					geometry: baseline,
					firstBorderLeftWidth: '1px',
					cap: ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'],
					shoulders: [[border, border], [border, border]],
					separator: border,
					frame: highContrast ? ['""', '1px', '1px', '1px', 'rgb(0, 255, 255)', '8px', 'none'] : ['none', '0px', '0px', '0px', undefined, '0px', 'auto'],
					headerBackground: 'rgb(51, 51, 51)',
				}, `${themeType}, active group: ${active}`);
			}
		}
	});

	test('uses the panel border for the connected HC frame in a multi-tab modal editor', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = '--vscode-focusBorder: #ffaa00; --vscode-contrastBorder: #888888; --vscode-modernPanel-border: #00ffff; --vscode-editorWidget-border: #888888; --vscode-strokeThickness: 1px; --vscode-cornerRadius-large: 8px;';
		const modalBlock = appendElement(root, 'monaco-modal-editor-block');
		const editor = appendElement(modalBlock, 'part editor editor-tabs-multiple modal-editor-part');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const tabs = appendElement(row, 'tabs-container');
		appendElement(appendElement(tabs, 'tab'), 'tab-fill');
		const activeTab = appendElement(tabs, 'tab active connected-tab-top-row');
		const activeFill = appendElement(activeTab, 'tab-fill');
		appendElement(group, 'editor-container');
		const targetWindow = getWindow(root);
		for (const theme of ['hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const active of [true, false]) {
				group.classList.toggle('active', active);
				const frame = targetWindow.getComputedStyle(group, '::after');
				assert.deepStrictEqual({
					tabCount: tabs.children.length,
					activeCap: targetWindow.getComputedStyle(activeFill).borderTopColor,
					groupFrame: [frame.content, frame.borderTopWidth, frame.borderTopColor, frame.borderRadius],
					modalBorderWidth: targetWindow.getComputedStyle(editor).borderTopWidth,
				}, {
					tabCount: 2,
					activeCap: 'rgba(0, 0, 0, 0)',
					groupFrame: ['""', '1px', 'rgb(0, 255, 255)', '8px'],
					modalBorderWidth: '1px',
				}, `${theme}, active group: ${active}`);
			}
			root.classList.remove(theme);
		}
	});

	test('reserves the connected terminal shoulder without moving tab content', () => {
		const root = document.createElement('div');
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size60', '6px');
		root.style.setProperty('--vscode-spacing-size200', '20px');
		root.style.setProperty('--vscode-spacing-size240', '24px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--modern-ui-connected-tab-surface', '#333333');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const tabs = appendElement(row, 'tabs-container');
		const tab = appendElement(tabs, 'tab first-in-row connected-tab-last');
		tab.style.position = 'relative';
		tab.style.width = '120px';
		const fill = appendElement(tab, 'tab-fill');
		const { label, name } = createEditorTabLabel(tab);
		name.textContent = 'main.ts';
		const actionInsetProbe = appendElement(tab, 'action-inset-probe');
		actionInsetProbe.style.position = 'absolute';
		actionInsetProbe.style.width = 'var(--modern-ui-connected-tab-action-inset, 0px)';
		const actionPaddingProbe = appendElement(tab, 'action-padding-probe');
		actionPaddingProbe.style.position = 'absolute';
		actionPaddingProbe.style.width = 'var(--modern-ui-tab-action-padding, 0px)';
		const targetWindow = getWindow(root);

		for (const classes of ['', 'modern-ui', 'modern-ui modern-ui-connected-editor-tabs', 'modern-ui-connected-editor-tabs']) {
			for (const theme of ['vs-dark', 'vs', 'hc-black', 'hc-light']) {
				root.className = `monaco-workbench modern-ui-tabs ${classes} ${theme}`;
				const connected = classes.includes('modern-ui-connected-editor-tabs');
				const sharesEditorFrame = connected && classes.split(' ').includes('modern-ui');
				for (const activeGroup of [true, false]) {
					group.classList.toggle('active', activeGroup);
					for (const compact of [true, false]) {
						title.classList.toggle('compact-height', compact);
						tab.classList.remove('active');
						const tabBounds = tab.getBoundingClientRect();
						const labelBounds = label.getBoundingClientRect();
						const fillBounds = fill.getBoundingClientRect();
						tab.classList.add('active');
						const activeFillBounds = fill.getBoundingClientRect();
						const activeFillStyle = targetWindow.getComputedStyle(fill);
						const shoulderWidth = targetWindow.getComputedStyle(fill, '::after').width;
						const activeTabStyle = targetWindow.getComputedStyle(tab);

						assert.deepStrictEqual({
							tabBounds: tab.getBoundingClientRect().toJSON(),
							labelBounds: label.getBoundingClientRect().toJSON(),
							fillExpansion: [
								fillBounds.top - activeFillBounds.top,
								fillBounds.left - activeFillBounds.left,
								activeFillBounds.right - fillBounds.right,
							],
							actionInset: actionInsetProbe.getBoundingClientRect().width,
							actionPadding: actionPaddingProbe.getBoundingClientRect().width,
							marginRight: activeTabStyle.marginRight,
							topRadius: activeFillStyle.borderTopLeftRadius,
						}, {
							tabBounds: tabBounds.toJSON(),
							labelBounds: labelBounds.toJSON(),
							fillExpansion: connected ? [sharesEditorFrame ? 4.5 : 3.5, 2, 2] : [0, 0, 0],
							actionInset: connected ? (compact ? sharesEditorFrame ? 4.5 : 4 : sharesEditorFrame ? 6.5 : 6) : 0,
							actionPadding: connected ? (compact ? sharesEditorFrame ? 28.5 : 28 : sharesEditorFrame ? 30.5 : 30) : 0,
							marginRight: connected ? `${Number.parseFloat(shoulderWidth) + 1}px` : '0px',
							topRadius: connected ? '0px' : '4px',
						}, JSON.stringify({ classes, theme, activeGroup, compact }));
					}
				}
			}
		}
	});

	test('HC active multi-selection keeps one cap outline without an inner frame', () => {
		const root = document.createElement('div');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-contrastActiveBorder', '#ff0000');
		root.style.setProperty('--vscode-focusBorder', '#00ff00');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const tabs = appendElement(row, 'tabs-container');
		const tab = appendElement(tabs, 'tab active');
		tab.style.width = '120px';
		tab.style.height = '32px';
		const fill = appendElement(tab, 'tab-fill');
		const edge = appendElement(tab, 'tab-connected-edge');
		const indicator = appendElement(tab, 'tab-border-top-container');
		const targetWindow = getWindow(root);

		for (const theme of ['hc-black', 'hc-light']) {
			root.className = `monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs ${theme}`;
			tab.className = 'tab active';
			const bounds = fill.getBoundingClientRect().toJSON();
			const ordinaryOutline = targetWindow.getComputedStyle(fill).outlineStyle;
			tab.classList.add('selected', 'multi-selected');
			const selectedStyle = targetWindow.getComputedStyle(fill);
			const indicatorStyle = targetWindow.getComputedStyle(indicator);
			assert.deepStrictEqual({
				ordinaryOutline,
				outline: selectedStyle.outlineStyle,
				capColor: targetWindow.getComputedStyle(edge).borderRightColor,
				borders: [indicatorStyle.borderTopWidth, indicatorStyle.borderRightWidth, indicatorStyle.borderBottomWidth, indicatorStyle.borderLeftWidth],
				bounds: fill.getBoundingClientRect().toJSON(),
			}, { ordinaryOutline: 'none', outline: 'none', capColor: 'rgb(255, 0, 0)', borders: ['0px', '0px', '0px', '0px'], bounds }, theme);
		}
	});

	test('matches connected cap and shoulder radii for the outside stroke and omits the first outer shoulder', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-cornerRadius-medium', '6px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-focusBorder', '#ffaa00');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const tabs = appendElement(title, 'tabs-container');
		const firstTab = appendElement(tabs, 'tab active first-in-row');
		const firstFill = appendElement(firstTab, 'tab-fill');
		const middleTab = appendElement(tabs, 'tab');
		const middleFill = appendElement(middleTab, 'tab-fill');
		appendElement(appendElement(tabs, 'tab'), 'tab-fill');
		const targetWindow = getWindow(root);
		const getShoulders = (fill: HTMLElement) => [
			targetWindow.getComputedStyle(fill, '::before').content,
			targetWindow.getComputedStyle(fill, '::after').content,
		];

		const firstShoulders = getShoulders(firstFill);
		firstTab.classList.remove('active');
		middleTab.classList.add('active');
		const leftShoulderStyle = targetWindow.getComputedStyle(middleFill, '::before');
		const rightShoulderStyle = targetWindow.getComputedStyle(middleFill, '::after');

		assert.deepStrictEqual({
			firstTab: firstShoulders,
			middleTab: {
				shoulders: getShoulders(middleFill),
				capRadii: [targetWindow.getComputedStyle(middleFill).borderTopLeftRadius, targetWindow.getComputedStyle(middleFill).borderTopRightRadius],
				backgroundClip: targetWindow.getComputedStyle(middleFill).backgroundClip,
				radii: [leftShoulderStyle.borderBottomRightRadius, rightShoulderStyle.borderBottomLeftRadius],
				sizes: [
					[leftShoulderStyle.width, leftShoulderStyle.height],
					[rightShoulderStyle.width, rightShoulderStyle.height],
				],
			},
		}, {
			firstTab: ['none', '""'],
			middleTab: {
				shoulders: ['""', '""'],
				capRadii: ['7px', '7px'],
				backgroundClip: 'border-box',
				radii: ['7px', '7px'],
				sizes: [['7px', '7px'], ['7px', '7px']],
			},
		});
	});

	test('aligns single-row connected caps while retaining wrapped gutters', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size200', '20px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		root.style.setProperty('--vscode-cornerRadius-medium', '6px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const gridView = appendElement(root, 'monaco-grid-view');
		const editor = appendElement(gridView, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const singleTitle = appendElement(group, 'title tabs connected-tabs-labels');
		const singleRow = appendElement(singleTitle, 'tabs-and-actions-container');
		const singleTabs = appendElement(singleRow, 'tabs-container');
		const inactiveSingleTab = appendElement(singleTabs, 'tab');
		const inactiveSingleFill = appendElement(inactiveSingleTab, 'tab-fill');
		const activeSingleTab = appendElement(singleTabs, 'tab active');
		const activeSingleFill = appendElement(activeSingleTab, 'tab-fill');
		const title = appendElement(group, 'title tabs connected-tabs-labels');
		const row = appendElement(title, 'tabs-and-actions-container wrapping');
		const tabs = appendElement(row, 'tabs-container');
		const upperTab = appendElement(tabs, 'tab active connected-tab-upper-row connected-tab-top-row first-in-row');
		const upperFill = appendElement(upperTab, 'tab-fill');
		const inactiveBottomTab = appendElement(tabs, 'tab');
		const inactiveBottomFill = appendElement(inactiveBottomTab, 'tab-fill');
		const activeBottomTab = appendElement(tabs, 'tab active');
		const activeBottomFill = appendElement(activeBottomTab, 'tab-fill');
		const targetWindow = getWindow(root);
		row.classList.remove('wrapping');
		const nonWrappedTopFrame = {
			fillInlineStart: targetWindow.getComputedStyle(upperFill).left,
			borderTopLeftRadius: targetWindow.getComputedStyle(upperFill).borderTopLeftRadius,
			borderBottomLeftRadius: targetWindow.getComputedStyle(upperFill).borderBottomLeftRadius,
		};
		row.classList.add('wrapping');
		const geometry = (tab: HTMLElement, fill: HTMLElement) => {
			const tabStyle = targetWindow.getComputedStyle(tab);
			const fillStyle = targetWindow.getComputedStyle(fill);
			return {
				tabBorders: [tabStyle.borderTopWidth, tabStyle.borderBottomWidth],
				fillInsets: [fillStyle.top, fillStyle.bottom],
				fillInlineStart: fillStyle.left,
			};
		};

		assert.deepStrictEqual({
			nonWrappedTopFrame,
			rowPaddingTop: targetWindow.getComputedStyle(row).paddingTop,
			actionReservationMatches: targetWindow.getComputedStyle(upperTab).paddingRight === targetWindow.getComputedStyle(activeBottomTab).paddingRight,
			separatorSlots: [targetWindow.getComputedStyle(singleTabs).paddingBottom, targetWindow.getComputedStyle(tabs).paddingBottom],
			separatorOffsets: [targetWindow.getComputedStyle(singleRow, '::after').bottom, targetWindow.getComputedStyle(row, '::after').bottom],
			topFrame: {
				borderColors: [targetWindow.getComputedStyle(upperFill).borderTopColor, targetWindow.getComputedStyle(upperFill).borderLeftColor],
				borderTopLeftRadius: targetWindow.getComputedStyle(upperFill).borderTopLeftRadius,
				borderWidths: [targetWindow.getComputedStyle(upperFill).borderTopWidth, targetWindow.getComputedStyle(upperFill).borderLeftWidth],
			},
			upper: geometry(upperTab, upperFill),
			inactive: {
				single: geometry(inactiveSingleTab, inactiveSingleFill),
				wrappedBottom: geometry(inactiveBottomTab, inactiveBottomFill),
			},
			active: {
				single: geometry(activeSingleTab, activeSingleFill),
				wrappedBottom: geometry(activeBottomTab, activeBottomFill),
			},
		}, {
			nonWrappedTopFrame: { fillInlineStart: '2px', borderTopLeftRadius: '4px', borderBottomLeftRadius: '4px' },
			rowPaddingTop: '2px',
			actionReservationMatches: true,
			separatorSlots: ['1px', '1px'],
			separatorOffsets: ['0px', '0px'],
			topFrame: { borderColors: ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'], borderTopLeftRadius: '4px', borderWidths: ['1px', '1px'] },
			upper: { tabBorders: ['0px', '0px'], fillInsets: ['2px', '2px'], fillInlineStart: '2px' },
			inactive: {
				single: { tabBorders: ['0px', '0px'], fillInsets: ['3.5px', '3.5px'], fillInlineStart: '2px' },
				wrappedBottom: { tabBorders: ['0px', '0px'], fillInsets: ['2px', '2px'], fillInlineStart: '2px' },
			},
			active: {
				single: { tabBorders: ['0px', '0px'], fillInsets: ['-1px', '-1px'], fillInlineStart: '0px' },
				wrappedBottom: { tabBorders: ['0px', '0px'], fillInsets: ['2px', '-1px'], fillInlineStart: '0px' },
			},
		});
	});

	test('shares the high contrast outer frame while retaining upper-row outlines', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-cornerRadius-small: 4px; --vscode-spacing-size20: 2px; --vscode-focusBorder: #ffaa00;';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const gridView = appendElement(root, 'monaco-grid-view');
		const editor = appendElement(gridView, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const row = appendElement(title, 'tabs-and-actions-container');
		const tabs = appendElement(row, 'tabs-container');
		const tab = appendElement(tabs, 'tab active connected-tab-top-row first-in-row');
		const fill = appendElement(tab, 'tab-fill');
		const targetWindow = getWindow(root);
		const outlines = [];
		for (const theme of ['hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const upperRow of [false, true]) {
				row.classList.toggle('wrapping', upperRow);
				tab.classList.toggle('connected-tab-upper-row', upperRow);
				const style = targetWindow.getComputedStyle(fill);
				outlines.push({ theme, upperRow, top: style.borderTopColor, left: style.borderLeftColor });
			}
			root.classList.remove(theme);
		}
		assert.deepStrictEqual(outlines, [
			{ theme: 'hc-black', upperRow: false, top: 'rgba(0, 0, 0, 0)', left: 'rgba(0, 0, 0, 0)' },
			{ theme: 'hc-black', upperRow: true, top: 'rgb(255, 170, 0)', left: 'rgb(255, 170, 0)' },
			{ theme: 'hc-light', upperRow: false, top: 'rgba(0, 0, 0, 0)', left: 'rgba(0, 0, 0, 0)' },
			{ theme: 'hc-light', upperRow: true, top: 'rgb(255, 170, 0)', left: 'rgb(255, 170, 0)' },
		]);
	});

	test('upper connected pills reserve top accents for customizations and retain HC outlines', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		root.style.cssText = '--vscode-strokeThickness: 1px; --vscode-spacing-size20: 2px; --vscode-spacing-size40: 4px; --vscode-cornerRadius-small: 4px; --vscode-cornerRadius-medium: 6px; --vscode-focusBorder: #ffaa00; --vscode-contrastBorder: #00ffff; --modern-ui-editor-tab-custom-border: #445566;';
		const group = appendElement(appendElement(appendElement(root, 'part editor'), 'content'), 'editor-group-container');
		const tabs = appendElement(appendElement(appendElement(group, 'title tabs'), 'tabs-and-actions-container'), 'tabs-container');
		const tab = appendElement(tabs, 'tab active connected-tab-upper-row tab-border-top');
		tab.style.cssText = 'width: 160px; height: 28px;';
		const fill = appendElement(tab, 'tab-fill');
		const targetWindow = getWindow(root);
		const measurements = [];
		const expected = [];
		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const active of [false, true]) {
				group.classList.toggle('active', active);
				for (const customized of [false, true]) {
					const before = fill.getBoundingClientRect().toJSON();
					if (customized) {
						root.style.setProperty('--modern-ui-editor-tab-custom-active-border-top', '#112233');
						root.style.setProperty('--modern-ui-editor-tab-custom-unfocused-active-border-top', '#445566');
					} else {
						root.style.removeProperty('--modern-ui-editor-tab-custom-active-border-top');
						root.style.removeProperty('--modern-ui-editor-tab-custom-unfocused-active-border-top');
					}
					const style = targetWindow.getComputedStyle(fill);
					const borders = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor];
					const context = { theme, active, customized };
					measurements.push({ ...context, borders, geometryStable: JSON.stringify(before) === JSON.stringify(fill.getBoundingClientRect().toJSON()) });
					const transparent = 'rgba(0, 0, 0, 0)';
					const border = theme.startsWith('hc-') ? active ? 'rgb(255, 170, 0)' : 'rgb(0, 255, 255)' : transparent;
					expected.push({ ...context, borders: theme.startsWith('hc-') ? Array(4).fill(border) : [customized ? active ? 'rgb(17, 34, 51)' : 'rgb(68, 85, 102)' : transparent, transparent, transparent, transparent], geometryStable: true });
				}
			}
			root.classList.remove(theme);
		}
		assert.deepStrictEqual(measurements, expected);
	});

	test('keeps the right shoulder curved and the left edge straight at row boundaries', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const tabs = appendElement(title, 'tabs-container');
		appendElement(appendElement(tabs, 'tab'), 'tab-fill');
		const rowEndTab = appendElement(tabs, 'tab active last-in-row');
		const rowEndFill = appendElement(rowEndTab, 'tab-fill');
		const rowEndEdge = appendElement(rowEndTab, 'tab-connected-edge');
		const rowStartTab = appendElement(tabs, 'tab first-in-row');
		const rowStartFill = appendElement(rowStartTab, 'tab-fill');
		const rowStartEdge = appendElement(rowStartTab, 'tab-connected-edge');
		appendElement(appendElement(tabs, 'tab'), 'tab-fill');
		const targetWindow = getWindow(root);
		const getEdges = (fill: HTMLElement, edge: HTMLElement) => ({
			shoulders: [
				targetWindow.getComputedStyle(fill, '::before').content,
				targetWindow.getComputedStyle(fill, '::after').content,
			],
			masks: [
				targetWindow.getComputedStyle(edge, '::before').content,
				targetWindow.getComputedStyle(edge, '::after').content,
			],
		});

		const rowEnd = getEdges(rowEndFill, rowEndEdge);
		rowEndTab.classList.remove('active');
		rowStartTab.classList.add('active');

		assert.deepStrictEqual({
			rowEnd,
			rowStart: getEdges(rowStartFill, rowStartEdge),
		}, {
			rowEnd: {
				shoulders: ['""', '""'],
				masks: ['none', 'none'],
			},
			rowStart: {
				shoulders: ['none', '""'],
				masks: ['none', 'none'],
			},
		});
	});

	test('extends the connected sticky mask through its owned strip separator', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--modern-ui-connected-tab-border', '#123456');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		group.style.setProperty('--modern-ui-connected-tab-border', '#123456');
		const title = appendElement(group, 'title tabs');
		const tabsAndActions = appendElement(title, 'tabs-and-actions-container');
		const scrollable = appendElement(tabsAndActions, 'monaco-scrollable-element');
		scrollable.style.position = 'relative';
		scrollable.style.width = '250px';
		scrollable.style.height = '33px';
		const stickyBackground = appendElement(scrollable, 'sticky-tabs-background');
		stickyBackground.style.width = '84px';
		const scrollableBounds = scrollable.getBoundingClientRect();
		const stickyBounds = stickyBackground.getBoundingClientRect();
		const stickyStyle = getWindow(root).getComputedStyle(stickyBackground);

		assert.deepStrictEqual({
			top: stickyStyle.top,
			bottom: stickyStyle.bottom,
			height: stickyBounds.height,
			separatorHeight: scrollableBounds.bottom - stickyBounds.bottom,
			borderBottomWidth: stickyStyle.borderBottomWidth,
		}, {
			top: '0px',
			bottom: '0px',
			height: 33,
			separatorHeight: 0,
			borderBottomWidth: '1px',
		});
	});

	test('centers connected actions within their action surface in every theme', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs';
		root.style.setProperty('--vscode-spacing-size20', '2px');
		root.style.setProperty('--vscode-cornerRadius-small', '4px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container active');
		const title = appendElement(group, 'title tabs');
		const tabs = appendElement(title, 'tabs-container');
		const createTabAction = (className: string) => {
			const tab = appendElement(tabs, `tab active ${className}`);
			appendElement(tab, 'tab-fill');
			const actions = appendElement(tab, 'tab-actions');
			const actionBar = appendElement(actions, 'monaco-action-bar');
			const actionsContainer = appendElement(actionBar, 'actions-container');
			const actionItem = appendElement(actionsContainer, 'action-item');
			const actionLabel = appendElement(actionItem, 'action-label codicon');
			actionLabel.tabIndex = 0;
			return { actions, actionBar, actionsContainer, actionLabel };
		};
		const right = createTabAction('');
		const left = createTabAction('tab-actions-left');
		const targetWindow = getWindow(root);
		const getActionStyle = (action: typeof right) => {
			action.actionLabel.focus();
			return {
				radius: targetWindow.getComputedStyle(action.actions).borderRadius,
				alignment: targetWindow.getComputedStyle(action.actionsContainer).justifyContent,
				targetWidth: targetWindow.getComputedStyle(action.actions).width,
				actionBarWidth: targetWindow.getComputedStyle(action.actionBar).width,
			};
		};

		const connected = {
			right: getActionStyle(right),
			left: getActionStyle(left),
		};
		root.classList.add('hc-black');
		const highContrast = {
			right: getActionStyle(right),
			left: getActionStyle(left),
		};

		assert.deepStrictEqual({ connected, highContrast }, {
			connected: {
				right: { radius: '0px 4px 0px 0px', alignment: 'center', targetWidth: '24px', actionBarWidth: '24px' },
				left: { radius: '4px 0px 0px', alignment: 'center', targetWidth: '24px', actionBarWidth: '24px' },
			},
			highContrast: {
				right: { radius: '0px 4px 0px 0px', alignment: 'center', targetWidth: '24px', actionBarWidth: '24px' },
				left: { radius: '4px 0px 0px', alignment: 'center', targetWidth: '24px', actionBarWidth: '24px' },
			},
		});
	});

	test('uses the registered modern tab colors', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui-tabs';
		root.style.setProperty('--vscode-modernTab-activeBackground', '#123456');
		root.style.setProperty('--vscode-modernTab-activeForeground', '#abcdef');
		root.style.setProperty('--vscode-modernTab-hoverBackground', '#654321');
		root.style.setProperty('--vscode-modernTab-hoverForeground', '#fedcba');
		root.style.setProperty('--vscode-modernEditorTab-activeActionBackground', '#102030');
		root.style.setProperty('--vscode-modernEditorTab-activeBackground', '#234567');
		root.style.setProperty('--vscode-modernEditorTab-activeForeground', '#bcdef0');
		root.style.setProperty('--vscode-modernEditorTab-activeHoverActionBackground', '#203040');
		root.style.setProperty('--vscode-modernEditorTab-activeHoverBackground', '#456789');
		root.style.setProperty('--vscode-modernEditorTab-inactiveBackground', '#345678');
		root.style.setProperty('--vscode-modernEditorTab-hoverActionBackground', '#302010');
		root.style.setProperty('--vscode-modernEditorTab-hoverBackground', '#765432');
		root.style.setProperty('--vscode-modernEditorTab-hoverForeground', '#edcba9');
		root.style.setProperty('--vscode-modernEditorTab-selectedActionBackground', '#554433');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const paneAction = createCompositeAction(root, 35, true);
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const editorGroupContainer = appendElement(content, 'editor-group-container');
		const title = appendElement(editorGroupContainer, 'title');
		const tabsContainer = appendElement(title, 'tabs-container');
		const tab = appendElement(tabsContainer, 'tab active');
		const tabFill = appendElement(tab, 'tab-fill');
		const tabLabel = appendElement(tab, 'tab-label');
		const tabLabelAnchor = document.createElement('a');
		tabLabel.appendChild(tabLabelAnchor);
		const inactiveTab = appendElement(tabsContainer, 'tab');
		const inactiveTabFill = appendElement(inactiveTab, 'tab-fill');
		const selectedTab = appendElement(tabsContainer, 'tab selected');
		const selectedTabActions = appendElement(selectedTab, 'tab-actions');
		const selectedTabAction = appendElement(selectedTabActions, 'action-label');
		selectedTabAction.tabIndex = 0;
		const hoverColorProbe = appendElement(root, 'hover-color-probe');
		hoverColorProbe.style.backgroundColor = 'var(--modern-ui-tab-hover-background)';
		hoverColorProbe.style.color = 'var(--vscode-modernTab-hoverForeground)';
		const editorHoverColorProbe = appendElement(root, 'editor-hover-color-probe');
		editorHoverColorProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-hover-background)';
		editorHoverColorProbe.style.color = 'var(--modern-ui-editor-tab-hover-foreground)';
		const editorActiveHoverColorProbe = appendElement(root, 'editor-active-hover-color-probe');
		editorActiveHoverColorProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-active-hover-background)';
		const activeActionColorProbe = appendElement(root, 'active-action-color-probe');
		activeActionColorProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-action-active-background)';
		const activeHoverActionColorProbe = appendElement(root, 'active-hover-action-color-probe');
		activeHoverActionColorProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-action-active-hover-background)';
		const hoverActionColorProbe = appendElement(root, 'hover-action-color-probe');
		hoverActionColorProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-action-hover-background)';
		const settingsEditor = appendElement(root, 'settings-editor');
		const settingsTabsWidget = appendElement(settingsEditor, 'settings-tabs-widget');
		const settingsActionBar = appendElement(settingsTabsWidget, 'monaco-action-bar');
		const settingsActionItem = appendElement(settingsActionBar, 'action-item');
		const settingsActionLabel = appendElement(settingsActionItem, 'action-label checked');
		const activeColor = colorRegistry.getColors().find(color => color.id === MODERN_TAB_ACTIVE_BACKGROUND);
		const activeForeground = colorRegistry.getColors().find(color => color.id === MODERN_TAB_ACTIVE_FOREGROUND);
		const hoverColor = colorRegistry.getColors().find(color => color.id === MODERN_TAB_HOVER_BACKGROUND);
		const hoverForeground = colorRegistry.getColors().find(color => color.id === MODERN_TAB_HOVER_FOREGROUND);
		const editorActiveColor = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_ACTIVE_BACKGROUND);
		const editorActiveActionColor = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_ACTIVE_ACTION_BACKGROUND);
		const editorActiveForeground = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_ACTIVE_FOREGROUND);
		const editorActiveHoverColor = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_ACTIVE_HOVER_BACKGROUND);
		const editorActiveHoverActionColor = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_ACTIVE_HOVER_ACTION_BACKGROUND);
		const editorConnectedStripColor = colorRegistry.getColors().find(color => color.id === EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND);
		const editorInactiveColor = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_INACTIVE_BACKGROUND);
		const editorHoverColor = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_HOVER_BACKGROUND);
		const editorHoverActionColor = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_HOVER_ACTION_BACKGROUND);
		const editorHoverForeground = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_HOVER_FOREGROUND);
		const editorSelectedActionColor = colorRegistry.getColors().find(color => color.id === MODERN_EDITOR_TAB_SELECTED_ACTION_BACKGROUND);
		selectedTabAction.focus();

		assert.deepStrictEqual({
			registeredColors: [MODERN_TAB_ACTIVE_BACKGROUND, MODERN_TAB_ACTIVE_FOREGROUND, MODERN_TAB_HOVER_BACKGROUND, MODERN_TAB_HOVER_FOREGROUND].map(id => colorRegistry.getColors().some(color => color.id === id)),
			activeDefault: activeColor?.defaults,
			activeForegroundDefault: activeForeground?.defaults,
			hoverDefault: hoverColor?.defaults,
			hoverForegroundDefault: hoverForeground?.defaults,
			editorRegisteredColors: [MODERN_EDITOR_TAB_ACTIVE_ACTION_BACKGROUND, MODERN_EDITOR_TAB_ACTIVE_BACKGROUND, MODERN_EDITOR_TAB_ACTIVE_FOREGROUND, MODERN_EDITOR_TAB_ACTIVE_HOVER_ACTION_BACKGROUND, MODERN_EDITOR_TAB_ACTIVE_HOVER_BACKGROUND, EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND, MODERN_EDITOR_TAB_INACTIVE_BACKGROUND, MODERN_EDITOR_TAB_HOVER_ACTION_BACKGROUND, MODERN_EDITOR_TAB_HOVER_BACKGROUND, MODERN_EDITOR_TAB_HOVER_FOREGROUND, MODERN_EDITOR_TAB_SELECTED_ACTION_BACKGROUND].map(id => colorRegistry.getColors().some(color => color.id === id)),
			editorDefaults: [editorActiveActionColor?.defaults, editorActiveColor?.defaults, editorActiveForeground?.defaults, editorActiveHoverActionColor?.defaults, editorActiveHoverColor?.defaults, editorConnectedStripColor?.defaults, editorInactiveColor?.defaults, editorHoverActionColor?.defaults, editorHoverColor?.defaults, editorHoverForeground?.defaults, editorSelectedActionColor?.defaults],
			paneTabBackground: getWindow(paneAction.indicator).getComputedStyle(paneAction.indicator).backgroundColor,
			paneTabForeground: getWindow(paneAction.actionLabel).getComputedStyle(paneAction.actionLabel).color,
			editorTabBackground: getWindow(tabFill).getComputedStyle(tabFill).backgroundColor,
			editorTabForeground: getWindow(tabLabelAnchor).getComputedStyle(tabLabelAnchor).color,
			editorInactiveTabBackground: getWindow(inactiveTabFill).getComputedStyle(inactiveTabFill).backgroundColor,
			hoverTabBackground: getWindow(hoverColorProbe).getComputedStyle(hoverColorProbe).backgroundColor,
			hoverTabForeground: getWindow(hoverColorProbe).getComputedStyle(hoverColorProbe).color,
			editorHoverTabBackground: getWindow(editorHoverColorProbe).getComputedStyle(editorHoverColorProbe).backgroundColor,
			editorHoverTabForeground: getWindow(editorHoverColorProbe).getComputedStyle(editorHoverColorProbe).color,
			editorActiveHoverTabBackground: getWindow(editorActiveHoverColorProbe).getComputedStyle(editorActiveHoverColorProbe).backgroundColor,
			activeActionBackground: getWindow(activeActionColorProbe).getComputedStyle(activeActionColorProbe).backgroundColor,
			activeHoverActionBackground: getWindow(activeHoverActionColorProbe).getComputedStyle(activeHoverActionColorProbe).backgroundColor,
			hoverActionBackground: getWindow(hoverActionColorProbe).getComputedStyle(hoverActionColorProbe).backgroundColor,
			selectedActionBackground: getWindow(selectedTabActions).getComputedStyle(selectedTabActions).backgroundColor,
			settingsTabBackground: getWindow(settingsActionLabel).getComputedStyle(settingsActionLabel).backgroundColor,
			settingsTabForeground: getWindow(settingsActionLabel).getComputedStyle(settingsActionLabel).color,
		}, {
			registeredColors: [true, true, true, true],
			activeDefault: listInactiveSelectionBackground,
			activeForegroundDefault: oneOf(listInactiveSelectionForeground, foreground),
			hoverDefault: listHoverBackground,
			hoverForegroundDefault: oneOf(listHoverForeground, foreground),
			editorRegisteredColors: [true, true, true, true, true, true, true, true, true, true, true],
			editorDefaults: [opaque(MODERN_EDITOR_TAB_ACTIVE_BACKGROUND, editorBackground), MODERN_TAB_ACTIVE_BACKGROUND, MODERN_TAB_ACTIVE_FOREGROUND, opaque(MODERN_EDITOR_TAB_ACTIVE_HOVER_BACKGROUND, editorBackground), MODERN_EDITOR_TAB_HOVER_BACKGROUND, EDITOR_GROUP_HEADER_TABS_BACKGROUND, Color.transparent, opaque(MODERN_EDITOR_TAB_HOVER_BACKGROUND, editorBackground), MODERN_TAB_HOVER_BACKGROUND, MODERN_TAB_HOVER_FOREGROUND, opaque(TAB_SELECTED_BACKGROUND, editorBackground)],
			paneTabBackground: 'rgb(18, 52, 86)',
			paneTabForeground: 'rgb(171, 205, 239)',
			editorTabBackground: 'rgb(35, 69, 103)',
			editorTabForeground: 'rgb(188, 222, 240)',
			editorInactiveTabBackground: 'rgb(52, 86, 120)',
			hoverTabBackground: 'rgb(101, 67, 33)',
			hoverTabForeground: 'rgb(254, 220, 186)',
			editorHoverTabBackground: 'rgb(118, 84, 50)',
			editorHoverTabForeground: 'rgb(237, 203, 169)',
			editorActiveHoverTabBackground: 'rgb(69, 103, 137)',
			activeActionBackground: 'rgb(16, 32, 48)',
			activeHoverActionBackground: 'rgb(32, 48, 64)',
			hoverActionBackground: 'rgb(48, 32, 16)',
			selectedActionBackground: 'rgb(85, 68, 51)',
			settingsTabBackground: 'rgb(18, 52, 86)',
			settingsTabForeground: 'rgb(171, 205, 239)',
		});
	});

	test('applies editor tab foregrounds to the icon, name, and description', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui-tabs';
		root.style.setProperty('--modern-ui-editor-tab-active-foreground', '#010203');
		root.style.setProperty('--modern-ui-editor-tab-inactive-foreground', '#040506');
		root.style.setProperty('--modern-ui-editor-tab-unfocused-active-foreground', '#070809');
		root.style.setProperty('--modern-ui-editor-tab-unfocused-inactive-foreground', '#0a0b0c');
		root.style.setProperty('--vscode-tab-selectedForeground', '#0d0e0f');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const createGroup = (active: boolean): HTMLElement => {
			const group = appendElement(content, `editor-group-container${active ? ' active' : ''}`);
			return appendElement(appendElement(group, 'title'), 'tabs-container');
		};
		const createTab = (tabs: HTMLElement, classes: string, labelClasses?: string) => createEditorTabLabel(appendElement(tabs, `tab${classes ? ` ${classes}` : ''}`), labelClasses);

		const activeTabs = createGroup(true);
		const activeLabel = createTab(activeTabs, 'active');
		const inactiveLabel = createTab(activeTabs, '');
		const selectedLabel = createTab(activeTabs, 'selected');
		const decoratedLabel = createTab(activeTabs, '', 'monaco-decoration-itemColor');
		decoratedLabel.label.style.color = '#101112';

		const unfocusedTabs = createGroup(false);
		const unfocusedActiveLabel = createTab(unfocusedTabs, 'active');
		const unfocusedInactiveLabel = createTab(unfocusedTabs, '');

		const getLabelColors = (label: { label: HTMLElement; name: HTMLElement; description: HTMLElement }) => {
			const targetWindow = getWindow(label.label);
			return [
				targetWindow.getComputedStyle(label.label, '::before').color,
				targetWindow.getComputedStyle(label.name).color,
				targetWindow.getComputedStyle(label.description).color,
			];
		};

		assert.deepStrictEqual({
			active: getLabelColors(activeLabel),
			inactive: getLabelColors(inactiveLabel),
			selected: getLabelColors(selectedLabel),
			decorated: getLabelColors(decoratedLabel),
			unfocusedActive: getLabelColors(unfocusedActiveLabel),
			unfocusedInactive: getLabelColors(unfocusedInactiveLabel),
		}, {
			active: ['rgb(1, 2, 3)', 'rgb(1, 2, 3)', 'rgb(1, 2, 3)'],
			inactive: ['rgb(4, 5, 6)', 'rgb(4, 5, 6)', 'rgb(4, 5, 6)'],
			selected: ['rgb(13, 14, 15)', 'rgb(13, 14, 15)', 'rgb(13, 14, 15)'],
			decorated: ['rgb(16, 17, 18)', 'rgb(16, 17, 18)', 'rgb(16, 17, 18)'],
			unfocusedActive: ['rgb(7, 8, 9)', 'rgb(7, 8, 9)', 'rgb(7, 8, 9)'],
			unfocusedInactive: ['rgb(10, 11, 12)', 'rgb(10, 11, 12)', 'rgb(10, 11, 12)'],
		});
	});

	test('uses readable theme foregrounds for connected inactive tabs in either editor group', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const themeStyle = document.createElement('style');
		root.appendChild(themeStyle);
		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const labels = [true, false].map(active => {
			const group = appendElement(content, `editor-group-container${active ? ' active' : ''}`);
			const title = appendElement(group, 'title tabs');
			const tabs = appendElement(appendElement(title, 'tabs-and-actions-container'), 'tabs-container');
			const tab = appendElement(tabs, 'tab');
			const fill = appendElement(tab, 'tab-fill');
			return { fill, ...createEditorTabLabel(tab) };
		});
		const targetWindow = getWindow(root);
		const palettes = [
			{ background: '#202122', inactive: '#8c8c8c', foreground: '#bfbfbf' },
			{ background: '#eaeaea', inactive: '#606060', foreground: '#202020' },
			{ background: '#2b2b2b', inactive: '#9d9d9d', foreground: '#cccccc' },
			{ background: '#e5e5e5', inactive: '#616161', foreground: '#3b3b3b' },
			{ background: '#303031', inactive: '#a6a6a6', foreground: '#cccccc' },
			{ background: '#e8e8e8', inactive: '#616161', foreground: '#616161' },
		];
		for (const palette of palettes) {
			const theme = ColorThemeData.createUnloadedTheme('vs', {
				[foreground]: palette.foreground,
				[TAB_INACTIVE_FOREGROUND]: palette.inactive,
				'editorGroupHeader.tabsBackground': palette.background,
			});
			themeStyle.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			assert.deepStrictEqual(labels.map(label => {
				const background = Color.Format.CSS.parse(targetWindow.getComputedStyle(label.fill).backgroundColor)!;
				const text = Color.Format.CSS.parse(targetWindow.getComputedStyle(label.name).color)!;
				return {
					foreground: text.toString(),
					background: background.toString(),
					readable: text.blend(background).getContrastRatio(background) >= 4.5,
				};
			}), Array(2).fill({ foreground: palette.inactive, background: palette.background, readable: true }));
		}
	});

	test('preserves pill and HC label defaults and explicit connected foreground customizations', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui-tabs');
		store.add(toDisposable(() => root.remove()));
		const style = document.createElement('style');
		root.appendChild(style);
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', {
			[foreground]: '#cccccc',
			[TAB_INACTIVE_FOREGROUND]: '#9d9d9d',
		});
		const updateTheme = () => style.textContent = generateColorThemeCSS(theme, '.monaco-workbench', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		updateTheme();
		const probe = appendElement(root, '');
		probe.style.color = 'var(--modern-ui-editor-tab-inactive-foreground)';
		const color = () => getWindow(root).getComputedStyle(probe).color;
		const pill = color();
		root.classList.add('modern-ui', 'modern-ui-connected-editor-tabs');
		const connected = color();
		const highContrast = ['hc-black', 'hc-light'].map(themeClass => {
			root.classList.add(themeClass);
			const result = color();
			root.classList.remove(themeClass);
			return result;
		});
		theme.setCustomColors({ [TAB_INACTIVE_FOREGROUND]: '#123456', 'tab.unfocusedInactiveForeground': '#654321' });
		updateTheme();
		const custom = color();
		probe.style.color = 'var(--modern-ui-editor-tab-unfocused-inactive-foreground)';
		assert.deepStrictEqual({ connected, highContrast, custom, unfocusedCustom: color() }, {
			connected: 'rgb(157, 157, 157)',
			highContrast: [pill, pill],
			custom: 'rgb(18, 52, 86)',
			unfocusedCustom: 'rgb(101, 67, 33)',
		});
	});

	test('keeps clean editor tabs compact while reserving persistent indicators', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui-tabs';
		root.style.setProperty('--vscode-spacing-size60', '6px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		root.style.setProperty('--vscode-spacing-size280', '28px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const editor = appendElement(root, 'part editor');
		const compactTitle = appendElement(editor, 'title tabs');
		const compactTabs = appendElement(compactTitle, 'tabs-container');
		const compactTab = appendElement(compactTabs, 'tab');
		const dirtyTab = appendElement(compactTabs, 'tab dirty');
		const dirtyCloseOffTab = appendElement(compactTabs, 'tab dirty close-action-off');
		const dirtyBorderTopTab = appendElement(compactTabs, 'tab dirty dirty-border-top close-action-off');
		const dirtyBorderTopCloseableTab = appendElement(compactTabs, 'tab dirty dirty-border-top');
		const stickyTab = appendElement(compactTabs, 'tab sticky');
		const stickyActionOffTab = appendElement(compactTabs, 'tab sticky pinned-action-off close-action-off');
		const dirtyLeftTab = appendElement(compactTabs, 'tab dirty tab-actions-left');
		const dirtyBorderTopLeftTab = appendElement(compactTabs, 'tab dirty dirty-border-top close-action-off tab-actions-left');
		const dirtyBorderTopCloseableLeftTab = appendElement(compactTabs, 'tab dirty dirty-border-top tab-actions-left');
		const reservedTitle = appendElement(editor, 'title tabs tab-actions-reserve-space');
		const reservedTabs = appendElement(reservedTitle, 'tabs-container');
		const reservedTab = appendElement(reservedTabs, 'tab');
		const reservedLeftTab = appendElement(reservedTabs, 'tab tab-actions-left');
		const reservedDirtyBorderTopTab = appendElement(reservedTabs, 'tab dirty dirty-border-top');
		const reservedDirtyBorderTopLeftTab = appendElement(reservedTabs, 'tab dirty dirty-border-top tab-actions-left');

		const targetWindow = getWindow(root);
		assert.deepStrictEqual({
			compact: [targetWindow.getComputedStyle(compactTab).paddingLeft, targetWindow.getComputedStyle(compactTab).paddingRight],
			dirty: [targetWindow.getComputedStyle(dirtyTab).paddingLeft, targetWindow.getComputedStyle(dirtyTab).paddingRight],
			dirtyCloseOff: [targetWindow.getComputedStyle(dirtyCloseOffTab).paddingLeft, targetWindow.getComputedStyle(dirtyCloseOffTab).paddingRight],
			dirtyBorderTop: [targetWindow.getComputedStyle(dirtyBorderTopTab).paddingLeft, targetWindow.getComputedStyle(dirtyBorderTopTab).paddingRight],
			dirtyBorderTopCloseable: [targetWindow.getComputedStyle(dirtyBorderTopCloseableTab).paddingLeft, targetWindow.getComputedStyle(dirtyBorderTopCloseableTab).paddingRight],
			sticky: [targetWindow.getComputedStyle(stickyTab).paddingLeft, targetWindow.getComputedStyle(stickyTab).paddingRight],
			stickyActionOff: [targetWindow.getComputedStyle(stickyActionOffTab).paddingLeft, targetWindow.getComputedStyle(stickyActionOffTab).paddingRight],
			dirtyLeft: [targetWindow.getComputedStyle(dirtyLeftTab).paddingLeft, targetWindow.getComputedStyle(dirtyLeftTab).paddingRight],
			dirtyBorderTopLeft: [targetWindow.getComputedStyle(dirtyBorderTopLeftTab).paddingLeft, targetWindow.getComputedStyle(dirtyBorderTopLeftTab).paddingRight],
			dirtyBorderTopCloseableLeft: [targetWindow.getComputedStyle(dirtyBorderTopCloseableLeftTab).paddingLeft, targetWindow.getComputedStyle(dirtyBorderTopCloseableLeftTab).paddingRight],
			reserved: [targetWindow.getComputedStyle(reservedTab).paddingLeft, targetWindow.getComputedStyle(reservedTab).paddingRight],
			reservedLeft: [targetWindow.getComputedStyle(reservedLeftTab).paddingLeft, targetWindow.getComputedStyle(reservedLeftTab).paddingRight],
			reservedDirtyBorderTop: [targetWindow.getComputedStyle(reservedDirtyBorderTopTab).paddingLeft, targetWindow.getComputedStyle(reservedDirtyBorderTopTab).paddingRight],
			reservedDirtyBorderTopLeft: [targetWindow.getComputedStyle(reservedDirtyBorderTopLeftTab).paddingLeft, targetWindow.getComputedStyle(reservedDirtyBorderTopLeftTab).paddingRight],
		}, {
			compact: ['6px', '8px'],
			dirty: ['6px', '28px'],
			dirtyCloseOff: ['6px', '28px'],
			dirtyBorderTop: ['6px', '8px'],
			dirtyBorderTopCloseable: ['6px', '28px'],
			sticky: ['6px', '28px'],
			stickyActionOff: ['6px', '8px'],
			dirtyLeft: ['28px', '8px'],
			dirtyBorderTopLeft: ['6px', '8px'],
			dirtyBorderTopCloseableLeft: ['28px', '8px'],
			reserved: ['6px', '28px'],
			reservedLeft: ['28px', '8px'],
			reservedDirtyBorderTop: ['6px', '28px'],
			reservedDirtyBorderTopLeft: ['28px', '8px'],
		});
	});

	test('uses iconless leading spacing when the file icon theme is disabled', () => {
		const root = appendElement(document.body, 'monaco-workbench modern-ui-tabs');
		root.style.cssText = '--vscode-spacing-size60: 6px; --vscode-spacing-size80: 8px;';
		store.add(toDisposable(() => root.remove()));
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const group = appendElement(content, 'editor-group-container');
		const title = appendElement(group, 'title tabs show-file-icons');
		const tabs = appendElement(title, 'tabs-container');
		const tab = appendElement(tabs, 'tab');
		const targetWindow = getWindow(root);

		const fileIconThemeNone = targetWindow.getComputedStyle(tab).paddingLeft;
		root.classList.add('file-icons-enabled');
		const fileIconsEnabled = targetWindow.getComputedStyle(tab).paddingLeft;
		title.classList.remove('show-file-icons');
		const iconsSettingDisabled = targetWindow.getComputedStyle(tab).paddingLeft;

		assert.deepStrictEqual({ fileIconThemeNone, fileIconsEnabled, iconsSettingDisabled }, {
			fileIconThemeNone: '8px',
			fileIconsEnabled: '6px',
			iconsSettingDisabled: '8px',
		});
	});

	test('preserves contrast tab action visibility across reservation and connected states', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark');
		theme.setCustomColors({ [activeContrastBorder]: '#FFFFFF' });

		const style = document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, '.active-contrast-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));

		const root = document.createElement('div');
		root.className = 'active-contrast-theme monaco-workbench modern-ui-tabs';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const createTab = (parent: HTMLElement, groupClassName: string, titleClassName: string, tabClassName = 'tab'): HTMLElement => {
			const title = appendElement(appendElement(parent, groupClassName), titleClassName);
			const tabsAndActionsContainer = appendElement(title, 'tabs-and-actions-container');
			const tab = appendElement(appendElement(tabsAndActionsContainer, 'tabs-container'), tabClassName);
			return appendElement(appendElement(tab, 'tab-actions'), 'action-label');
		};

		const reservedActive = createTab(content, 'editor-group-container active', 'title tab-actions-reserve-space', 'tab active');
		const reservedInactiveGroup = createTab(content, 'editor-group-container', 'title tab-actions-reserve-space');
		const transientActive = createTab(content, 'editor-group-container active', 'title', 'tab active');

		const highContrastConnectedRoot = document.createElement('div');
		highContrastConnectedRoot.className = 'active-contrast-theme hc-black monaco-workbench modern-ui-tabs modern-ui-connected-editor-tabs';
		document.body.appendChild(highContrastConnectedRoot);
		store.add(toDisposable(() => highContrastConnectedRoot.remove()));
		const highContrastConnectedContent = appendElement(appendElement(highContrastConnectedRoot, 'part editor'), 'content');
		const highContrastReservedActive = createTab(highContrastConnectedContent, 'editor-group-container active', 'title tabs tab-actions-reserve-space', 'tab active');
		const highContrastConnectedActive = createTab(highContrastConnectedContent, 'editor-group-container active', 'title tabs', 'tab active');
		const highContrastConnectedInactiveGroup = createTab(highContrastConnectedContent, 'editor-group-container', 'title tabs', 'tab active');

		const highContrastRoot = document.createElement('div');
		highContrastRoot.className = 'active-contrast-theme hc-black monaco-workbench modern-ui-tabs';
		document.body.appendChild(highContrastRoot);
		store.add(toDisposable(() => highContrastRoot.remove()));
		const highContrastContent = appendElement(appendElement(highContrastRoot, 'part editor'), 'content');
		const highContrastTransientActive = createTab(highContrastContent, 'editor-group-container active', 'title tabs', 'tab active');

		const targetWindow = getWindow(root);
		assert.deepStrictEqual({
			reservedActive: { opacity: targetWindow.getComputedStyle(reservedActive).opacity, pointerEvents: targetWindow.getComputedStyle(reservedActive.parentElement!).pointerEvents },
			reservedInactiveGroup: { opacity: targetWindow.getComputedStyle(reservedInactiveGroup).opacity, pointerEvents: targetWindow.getComputedStyle(reservedInactiveGroup.parentElement!).pointerEvents },
			transientActive: { opacity: targetWindow.getComputedStyle(transientActive).opacity, pointerEvents: targetWindow.getComputedStyle(transientActive.parentElement!).pointerEvents },
			highContrastReservedActive: { opacity: targetWindow.getComputedStyle(highContrastReservedActive).opacity, pointerEvents: targetWindow.getComputedStyle(highContrastReservedActive.parentElement!).pointerEvents },
			highContrastConnectedActive: { opacity: targetWindow.getComputedStyle(highContrastConnectedActive).opacity, pointerEvents: targetWindow.getComputedStyle(highContrastConnectedActive.parentElement!).pointerEvents },
			highContrastConnectedInactiveGroup: { opacity: targetWindow.getComputedStyle(highContrastConnectedInactiveGroup).opacity, pointerEvents: targetWindow.getComputedStyle(highContrastConnectedInactiveGroup.parentElement!).pointerEvents },
			highContrastTransientActive: { opacity: targetWindow.getComputedStyle(highContrastTransientActive).opacity, pointerEvents: targetWindow.getComputedStyle(highContrastTransientActive.parentElement!).pointerEvents },
		}, {
			reservedActive: { opacity: '1', pointerEvents: 'auto' },
			reservedInactiveGroup: { opacity: '0', pointerEvents: 'auto' },
			transientActive: { opacity: '1', pointerEvents: 'none' },
			highContrastReservedActive: { opacity: '1', pointerEvents: 'auto' },
			highContrastConnectedActive: { opacity: '1', pointerEvents: 'auto' },
			highContrastConnectedInactiveGroup: { opacity: '0.5', pointerEvents: 'auto' },
			highContrastTransientActive: { opacity: '1', pointerEvents: 'none' },
		});
	});

	test('fades tab actions only when they overlay clean tabs', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui-tabs';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const group = appendElement(appendElement(appendElement(root, 'part editor'), 'content'), 'editor-group-container active');
		const getFadeContent = (titleClassName: string, tabClassName: string): string => {
			const title = appendElement(group, titleClassName);
			const row = appendElement(title, 'tabs-and-actions-container');
			const tab = appendElement(appendElement(row, 'tabs-container'), tabClassName);
			const actions = appendElement(tab, 'tab-actions');
			const action = appendElement(actions, 'action-label');
			action.tabIndex = 0;
			action.focus();
			return getWindow(actions).getComputedStyle(actions, '::before').content;
		};

		const overlaid = getFadeContent('title tabs', 'tab');
		const reserved = getFadeContent('title tabs tab-actions-reserve-space', 'tab');
		root.classList.add('modern-ui-connected-editor-tabs');
		const connected = getFadeContent('title tabs connected-tabs-labels', 'tab');
		root.classList.remove('modern-ui-connected-editor-tabs');
		assert.deepStrictEqual({
			overlaid,
			reserved,
			connected,
			dirty: getFadeContent('title', 'tab dirty'),
			sticky: getFadeContent('title', 'tab sticky'),
		}, {
			overlaid: '""',
			reserved: 'none',
			connected: 'none',
			dirty: 'none',
			sticky: 'none',
		});
	});

	test('applies the correct action background for each editor tab state', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui-tabs';
		root.style.setProperty('--modern-ui-editor-tab-action-active-background', '#010203');
		root.style.setProperty('--modern-ui-editor-tab-action-unfocused-active-background', '#040506');
		root.style.setProperty('--modern-ui-editor-tab-action-hover-background', '#070809');
		root.style.setProperty('--modern-ui-editor-tab-action-unfocused-hover-background', '#0A0B0C');
		root.style.setProperty('--modern-ui-editor-tab-action-active-hover-background', '#0D0E0F');
		root.style.setProperty('--modern-ui-editor-tab-action-unfocused-active-hover-background', '#101112');
		root.style.setProperty('--vscode-modernEditorTab-selectedActionBackground', '#131415');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const activeGroup = appendElement(content, 'editor-group-container active');
		const unfocusedGroup = appendElement(content, 'editor-group-container');
		const getActionBackgroundColors = (group: HTMLElement, tabClassName: string) => {
			const title = appendElement(group, 'title');
			const tab = appendElement(appendElement(title, 'tabs-container'), tabClassName);
			const actions = appendElement(tab, 'tab-actions');
			const action = appendElement(actions, 'action-label');
			action.tabIndex = 0;
			action.focus();
			return [
				getWindow(actions).getComputedStyle(actions).backgroundColor,
				getWindow(actions).getComputedStyle(actions, '::before').backgroundImage
			];
		};

		assert.deepStrictEqual({
			active: getActionBackgroundColors(activeGroup, 'tab active'),
			activeLeft: getActionBackgroundColors(activeGroup, 'tab active tab-actions-left'),
			unfocusedActive: getActionBackgroundColors(unfocusedGroup, 'tab active'),
			unfocusedActiveLeft: getActionBackgroundColors(unfocusedGroup, 'tab active tab-actions-left'),
			hover: getActionBackgroundColors(activeGroup, 'tab'),
			hoverLeft: getActionBackgroundColors(activeGroup, 'tab tab-actions-left'),
			unfocusedHover: getActionBackgroundColors(unfocusedGroup, 'tab'),
			unfocusedHoverLeft: getActionBackgroundColors(unfocusedGroup, 'tab tab-actions-left'),
			// Active hover states cannot be tested because they require the :hover state.
			// activeHover: getActionBackgroundColors(activeGroup, 'tab active'),
			// activeHoverLeft: getActionBackgroundColors(activeGroup, 'tab active tab-actions-left'),
			// unfocusedActiveHover: getActionBackgroundColors(unfocusedGroup, 'tab active'),
			// unfocusedActiveHoverLeft: getActionBackgroundColors(unfocusedGroup, 'tab active tab-actions-left'),
			selected: getActionBackgroundColors(activeGroup, 'tab selected'),
			selectedLeft: getActionBackgroundColors(activeGroup, 'tab selected tab-actions-left'),
		}, {
			active: ['rgb(1, 2, 3)', 'linear-gradient(to right, rgba(0, 0, 0, 0), rgb(1, 2, 3))'],
			activeLeft: ['rgb(1, 2, 3)', 'linear-gradient(to left, rgba(0, 0, 0, 0), rgb(1, 2, 3))'],
			unfocusedActive: ['rgb(4, 5, 6)', 'linear-gradient(to right, rgba(0, 0, 0, 0), rgb(4, 5, 6))'],
			unfocusedActiveLeft: ['rgb(4, 5, 6)', 'linear-gradient(to left, rgba(0, 0, 0, 0), rgb(4, 5, 6))'],
			hover: ['rgb(7, 8, 9)', 'linear-gradient(to right, rgba(0, 0, 0, 0), rgb(7, 8, 9))'],
			hoverLeft: ['rgb(7, 8, 9)', 'linear-gradient(to left, rgba(0, 0, 0, 0), rgb(7, 8, 9))'],
			unfocusedHover: ['rgb(10, 11, 12)', 'linear-gradient(to right, rgba(0, 0, 0, 0), rgb(10, 11, 12))'],
			unfocusedHoverLeft: ['rgb(10, 11, 12)', 'linear-gradient(to left, rgba(0, 0, 0, 0), rgb(10, 11, 12))'],
			// activeHover: ['rgb(13, 14, 15)', 'linear-gradient(to right, rgba(0, 0, 0, 0), rgb(13, 14, 15))'],
			// activeHoverLeft: ['rgb(13, 14, 15)', 'linear-gradient(to left, rgba(0, 0, 0, 0), rgb(13, 14, 15))'],
			// unfocusedActiveHover: ['rgb(16, 17, 18)', 'linear-gradient(to right, rgba(0, 0, 0, 0), rgb(16, 17, 18))'],
			// unfocusedActiveHoverLeft: ['rgb(16, 17, 18)', 'linear-gradient(to left, rgba(0, 0, 0, 0), rgb(16, 17, 18))'],
			selected: ['rgb(19, 20, 21)', 'linear-gradient(to right, rgba(0, 0, 0, 0), rgb(19, 20, 21))'],
			selectedLeft: ['rgb(19, 20, 21)', 'linear-gradient(to left, rgba(0, 0, 0, 0), rgb(19, 20, 21))'],
		});
	});

	test('tab divider inherits tab border unless customized', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark');
		theme.setCustomColors({ [TAB_BORDER]: '#123456' });
		const inherited = theme.getColor(TAB_DIVIDER)?.toString();
		theme.setCustomColors({ [TAB_BORDER]: '#123456', [TAB_DIVIDER]: '#654321' });

		assert.deepStrictEqual({
			inherited,
			customized: theme.getColor(TAB_DIVIDER)?.toString(),
		}, {
			inherited: '#123456',
			customized: '#654321',
		});
	});

	test('keeps the connected editor tab color audit exhaustive', () => {
		const ids = colorRegistry.getColors().map(color => color.id);
		const tabColors = ids.filter(id => id.startsWith('tab.')).sort();
		const modernTabColors = ids.filter(id => id.startsWith('modernTab.')).sort();
		const modernEditorTabColors = ids.filter(id => id.startsWith('modernEditorTab.')).sort();

		assert.deepStrictEqual({
			tabColors,
			modernTabColors,
			modernEditorTabColors,
			editorGroupHeaderColors: [
				'editorGroupHeader.connectedTabsBackground',
				'editorGroupHeader.tabsBackground',
				'editorGroupHeader.tabsBorder',
			].filter(id => ids.includes(id)),
		}, {
			tabColors: [
				'tab.activeBackground',
				'tab.activeBorder',
				'tab.activeBorderTop',
				'tab.activeForeground',
				'tab.activeModifiedBorder',
				'tab.border',
				'tab.divider',
				'tab.dragAndDropBorder',
				'tab.hoverBackground',
				'tab.hoverBorder',
				'tab.hoverForeground',
				'tab.inactiveBackground',
				'tab.inactiveForeground',
				'tab.inactiveModifiedBorder',
				'tab.lastPinnedBorder',
				'tab.selectedBackground',
				'tab.selectedBorderTop',
				'tab.selectedForeground',
				'tab.unfocusedActiveBackground',
				'tab.unfocusedActiveBorder',
				'tab.unfocusedActiveBorderTop',
				'tab.unfocusedActiveForeground',
				'tab.unfocusedActiveModifiedBorder',
				'tab.unfocusedHoverBackground',
				'tab.unfocusedHoverBorder',
				'tab.unfocusedHoverForeground',
				'tab.unfocusedInactiveBackground',
				'tab.unfocusedInactiveForeground',
				'tab.unfocusedInactiveModifiedBorder',
			],
			modernTabColors: [
				'modernTab.activeBackground',
				'modernTab.activeForeground',
				'modernTab.hoverBackground',
				'modernTab.hoverForeground',
			],
			modernEditorTabColors: [
				'modernEditorTab.activeActionBackground',
				'modernEditorTab.activeBackground',
				'modernEditorTab.activeForeground',
				'modernEditorTab.activeHoverActionBackground',
				'modernEditorTab.activeHoverBackground',
				'modernEditorTab.hoverActionBackground',
				'modernEditorTab.hoverBackground',
				'modernEditorTab.hoverForeground',
				'modernEditorTab.inactiveBackground',
				'modernEditorTab.selectedActionBackground',
			],
			editorGroupHeaderColors: [
				'editorGroupHeader.connectedTabsBackground',
				'editorGroupHeader.tabsBackground',
				'editorGroupHeader.tabsBorder',
			],
		});
	});

	test('uses legacy color customizations for Modern UI editor tabs only', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', {
			[editorBackground]: '#000000',
			[MODERN_TAB_ACTIVE_BACKGROUND]: '#010203',
			[MODERN_TAB_ACTIVE_FOREGROUND]: '#A0B0C0',
			[MODERN_TAB_HOVER_BACKGROUND]: '#020304',
			[MODERN_TAB_HOVER_FOREGROUND]: '#B0C0D0',
			[TAB_UNFOCUSED_HOVER_BACKGROUND]: '#0A0B0C',
		});
		theme.setCustomColors({
			[TAB_ACTIVE_BACKGROUND]: '#123456',
			[TAB_ACTIVE_BORDER]: '#556677',
			[TAB_ACTIVE_BORDER_TOP]: '#334455',
			[TAB_ACTIVE_FOREGROUND]: '#FEDCBA',
			[TAB_BORDER]: '#778899',
			[TAB_HOVER_BACKGROUND]: '#456789',
			[TAB_HOVER_BORDER]: '#112233',
			[TAB_HOVER_FOREGROUND]: '#DDEEFF',
			[TAB_INACTIVE_BACKGROUND]: '#345678',
			[TAB_INACTIVE_FOREGROUND]: '#CCDDEE',
			[TAB_LAST_PINNED_BORDER]: '#8899AA',
		});

		const style = document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, '.legacy-tab-customization-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));

		const root = document.createElement('div');
		root.className = 'legacy-tab-customization-theme monaco-workbench modern-ui-tabs';
		root.style.setProperty('--vscode-strokeThickness', '1px');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const paneAction = createCompositeAction(root, 35, true);
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const activeGroup = appendElement(content, 'editor-group-container active');
		const activeTitle = appendElement(activeGroup, 'title');
		const activeTabs = appendElement(activeTitle, 'tabs-container');
		const activeTab = appendElement(activeTabs, 'tab active tab-border-bottom tab-border-top');
		const activeFill = appendElement(activeTab, 'tab-fill');
		const activeLabel = appendElement(activeTab, 'tab-label');
		const activeLabelAnchor = document.createElement('a');
		activeLabel.appendChild(activeLabelAnchor);
		const activeTabActions = appendElement(activeTab, 'tab-actions');
		const activeTabAction = appendElement(activeTabActions, 'action-label');
		activeTabAction.tabIndex = 0;
		const reservedTitle = appendElement(activeGroup, 'title tab-actions-reserve-space');
		const reservedTabs = appendElement(reservedTitle, 'tabs-container');
		const reservedSelectedTab = appendElement(reservedTabs, 'tab selected tab-border-top');
		const reservedSelectedTabActions = appendElement(reservedSelectedTab, 'tab-actions');
		const reservedSelectedTabAction = appendElement(reservedSelectedTabActions, 'action-label');
		reservedSelectedTabAction.tabIndex = 0;
		const inactiveTab = appendElement(activeTabs, 'tab');
		const inactiveFill = appendElement(inactiveTab, 'tab-fill');
		const inactiveLabel = appendElement(inactiveTab, 'tab-label');
		const inactiveLabelAnchor = document.createElement('a');
		inactiveLabel.appendChild(inactiveLabelAnchor);
		const unfocusedGroup = appendElement(content, 'editor-group-container');
		const unfocusedTitle = appendElement(unfocusedGroup, 'title');
		const unfocusedTabs = appendElement(unfocusedTitle, 'tabs-container');
		const unfocusedTab = appendElement(unfocusedTabs, 'tab active');
		const unfocusedFill = appendElement(unfocusedTab, 'tab-fill');
		const unfocusedLabel = appendElement(unfocusedTab, 'tab-label');
		const unfocusedLabelAnchor = document.createElement('a');
		unfocusedLabel.appendChild(unfocusedLabelAnchor);
		const unfocusedInactiveTab = appendElement(unfocusedTabs, 'tab');
		const unfocusedInactiveFill = appendElement(unfocusedInactiveTab, 'tab-fill');
		const unfocusedInactiveLabel = appendElement(unfocusedInactiveTab, 'tab-label');
		const unfocusedInactiveLabelAnchor = document.createElement('a');
		unfocusedInactiveLabel.appendChild(unfocusedInactiveLabelAnchor);
		const hoverProbe = appendElement(root, 'hover-probe');
		hoverProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-hover-background)';
		hoverProbe.style.color = 'var(--modern-ui-editor-tab-hover-foreground)';
		const unfocusedHoverProbe = appendElement(root, 'unfocused-hover-probe');
		unfocusedHoverProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-unfocused-hover-background)';
		unfocusedHoverProbe.style.color = 'var(--modern-ui-editor-tab-unfocused-hover-foreground)';
		const activeHoverProbe = appendElement(root, 'active-hover-probe');
		activeHoverProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-active-hover-background)';
		const unfocusedActiveHoverProbe = appendElement(root, 'unfocused-active-hover-probe');
		unfocusedActiveHoverProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-unfocused-active-hover-background)';
		const activeHoverActionProbe = appendElement(root, 'active-hover-action-probe');
		activeHoverActionProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-action-active-hover-background)';
		const unfocusedBorderProbe = appendElement(root, 'unfocused-border-probe');
		unfocusedBorderProbe.style.color = 'var(--modern-ui-editor-tab-unfocused-active-border)';
		unfocusedBorderProbe.style.borderTopColor = 'var(--modern-ui-editor-tab-unfocused-active-border-top)';
		unfocusedBorderProbe.style.borderBottomColor = 'var(--modern-ui-editor-tab-unfocused-hover-border)';
		const separatorProbe = appendElement(root, 'separator-probe');
		separatorProbe.style.color = 'var(--modern-ui-editor-tab-border)';
		separatorProbe.style.borderColor = 'var(--modern-ui-editor-tab-last-pinned-border)';
		separatorProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-custom-border)';
		const twoRowTitle = appendElement(activeGroup, 'title two-tab-bars');
		const pinnedRow = appendElement(twoRowTitle, 'tabs-and-actions-container');
		appendElement(twoRowTitle, 'tabs-and-actions-container');
		activeTabAction.focus();
		const activeTabActionStyle = getWindow(activeTabActions).getComputedStyle(activeTabActions);
		const activeTabActionFadeStyle = getWindow(activeTabActions).getComputedStyle(activeTabActions, '::before');
		const pinnedRowStyle = getWindow(pinnedRow).getComputedStyle(pinnedRow);
		const actionBackground = activeTabActionStyle.backgroundColor;
		const actionBackgroundClip = activeTabActionStyle.backgroundClip;
		const actionBorderBlockWidth = [activeTabActionStyle.borderTopWidth, activeTabActionStyle.borderBottomWidth];
		const actionInlineEndBorderColor = activeTabActionStyle.borderRightColor;
		const actionFadeBackgroundClip = activeTabActionFadeStyle.backgroundClip;
		const actionFadeBorderBlockWidth = [activeTabActionFadeStyle.borderTopWidth, activeTabActionFadeStyle.borderBottomWidth];

		reservedSelectedTabAction.focus();
		const reservedSelectedTabActionStyle = getWindow(reservedSelectedTabActions).getComputedStyle(reservedSelectedTabActions);

		assert.deepStrictEqual({
			paneBackground: getWindow(paneAction.indicator).getComputedStyle(paneAction.indicator).backgroundColor,
			paneForeground: getWindow(paneAction.actionLabel).getComputedStyle(paneAction.actionLabel).color,
			activeBackground: getWindow(activeFill).getComputedStyle(activeFill).backgroundColor,
			activeForeground: getWindow(activeLabelAnchor).getComputedStyle(activeLabelAnchor).color,
			activeBorderTop: getWindow(activeFill).getComputedStyle(activeFill, '::before').backgroundColor,
			activeBorderBottom: getWindow(activeFill).getComputedStyle(activeFill, '::after').backgroundColor,
			inactiveBackground: getWindow(inactiveFill).getComputedStyle(inactiveFill).backgroundColor,
			inactiveForeground: getWindow(inactiveLabelAnchor).getComputedStyle(inactiveLabelAnchor).color,
			unfocusedActiveBackground: getWindow(unfocusedFill).getComputedStyle(unfocusedFill).backgroundColor,
			unfocusedActiveForeground: getWindow(unfocusedLabelAnchor).getComputedStyle(unfocusedLabelAnchor).color,
			unfocusedInactiveBackground: getWindow(unfocusedInactiveFill).getComputedStyle(unfocusedInactiveFill).backgroundColor,
			unfocusedInactiveForeground: getWindow(unfocusedInactiveLabelAnchor).getComputedStyle(unfocusedInactiveLabelAnchor).color,
			hoverBackground: getWindow(hoverProbe).getComputedStyle(hoverProbe).backgroundColor,
			hoverForeground: getWindow(hoverProbe).getComputedStyle(hoverProbe).color,
			unfocusedHoverBackground: getWindow(unfocusedHoverProbe).getComputedStyle(unfocusedHoverProbe).backgroundColor,
			unfocusedHoverForeground: getWindow(unfocusedHoverProbe).getComputedStyle(unfocusedHoverProbe).color,
			activeHoverBackground: getWindow(activeHoverProbe).getComputedStyle(activeHoverProbe).backgroundColor,
			unfocusedActiveHoverBackground: getWindow(unfocusedActiveHoverProbe).getComputedStyle(unfocusedActiveHoverProbe).backgroundColor,
			activeHoverActionBackground: getWindow(activeHoverActionProbe).getComputedStyle(activeHoverActionProbe).backgroundColor,
			unfocusedActiveBorder: getWindow(unfocusedBorderProbe).getComputedStyle(unfocusedBorderProbe).color,
			unfocusedActiveBorderTop: getWindow(unfocusedBorderProbe).getComputedStyle(unfocusedBorderProbe).borderTopColor,
			unfocusedHoverBorder: getWindow(unfocusedBorderProbe).getComputedStyle(unfocusedBorderProbe).borderBottomColor,
			actionBackground,
			actionBackgroundClip,
			actionBorderBlockWidth,
			actionInlineEndBorderColor,
			actionFadeBackgroundClip,
			actionFadeBorderBlockWidth,
			reservedActionBackground: reservedSelectedTabActionStyle.backgroundColor,
			reservedActionBorderTopWidth: reservedSelectedTabActionStyle.borderTopWidth,
			separatorColor: getWindow(separatorProbe).getComputedStyle(separatorProbe).color,
			customConnectedBorder: getWindow(separatorProbe).getComputedStyle(separatorProbe).backgroundColor,
			lastPinnedBorder: getWindow(separatorProbe).getComputedStyle(separatorProbe).borderTopColor,
			pinnedRowUsesLastPinnedBorder: pinnedRowStyle.boxShadow.includes('rgb(136, 153, 170)'),
		}, {
			paneBackground: 'rgb(1, 2, 3)',
			paneForeground: 'rgb(160, 176, 192)',
			activeBackground: 'rgb(18, 52, 86)',
			activeForeground: 'rgb(254, 220, 186)',
			activeBorderTop: 'rgb(51, 68, 85)',
			activeBorderBottom: 'rgb(85, 102, 119)',
			inactiveBackground: 'rgb(52, 86, 120)',
			inactiveForeground: 'rgb(204, 221, 238)',
			unfocusedActiveBackground: 'rgb(18, 52, 86)',
			unfocusedActiveForeground: 'rgba(254, 220, 186, 0.5)',
			unfocusedInactiveBackground: 'rgb(52, 86, 120)',
			unfocusedInactiveForeground: 'rgba(204, 221, 238, 0.5)',
			hoverBackground: 'rgb(69, 103, 137)',
			hoverForeground: 'rgb(221, 238, 255)',
			unfocusedHoverBackground: 'rgb(10, 11, 12)',
			unfocusedHoverForeground: 'rgba(221, 238, 255, 0.5)',
			activeHoverBackground: 'rgb(69, 103, 137)',
			unfocusedActiveHoverBackground: 'rgb(10, 11, 12)',
			activeHoverActionBackground: 'rgb(69, 103, 137)',
			unfocusedActiveBorder: 'rgba(85, 102, 119, 0.5)',
			unfocusedActiveBorderTop: 'rgba(51, 68, 85, 0.5)',
			unfocusedHoverBorder: 'rgba(17, 34, 51, 0.5)',
			actionBackground: 'rgb(18, 52, 86)',
			actionBackgroundClip: 'padding-box',
			actionBorderBlockWidth: ['1px', '1px'],
			actionInlineEndBorderColor: 'rgba(0, 0, 0, 0)',
			actionFadeBackgroundClip: 'padding-box',
			actionFadeBorderBlockWidth: ['1px', '1px'],
			reservedActionBackground: 'rgba(0, 0, 0, 0)',
			reservedActionBorderTopWidth: '1px',
			separatorColor: 'rgb(119, 136, 153)',
			customConnectedBorder: 'rgb(119, 136, 153)',
			lastPinnedBorder: 'rgb(136, 153, 170)',
			pinnedRowUsesLastPinnedBorder: true,
		});
	});

	test('prefers explicit modern tab customizations over legacy colors', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#000000' });
		theme.setCustomColors({
			[MODERN_TAB_ACTIVE_BACKGROUND]: '#ABCDEF',
			[MODERN_TAB_ACTIVE_FOREGROUND]: '#102030',
			[MODERN_TAB_HOVER_BACKGROUND]: '#9A3412',
			[MODERN_TAB_HOVER_FOREGROUND]: '#FFF7ED',
			[TAB_ACTIVE_BACKGROUND]: '#123456',
			[TAB_ACTIVE_FOREGROUND]: '#FEDCBA',
		});

		const style = document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, '.modern-tab-customization-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));

		const root = document.createElement('div');
		root.className = 'modern-tab-customization-theme monaco-workbench modern-ui-tabs modern-ui-connected-editor-tabs';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const paneAction = createCompositeAction(root, 35, true);
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const editorGroup = appendElement(content, 'editor-group-container active');
		const title = appendElement(editorGroup, 'title');
		const tabs = appendElement(title, 'tabs-container');
		const tab = appendElement(tabs, 'tab active');
		const fill = appendElement(tab, 'tab-fill');
		const label = appendElement(tab, 'tab-label');
		const labelAnchor = document.createElement('a');
		label.appendChild(labelAnchor);
		const hoverBackgroundProbe = appendElement(root, 'hover-background-probe');
		hoverBackgroundProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-custom-hover-background)';
		const hoverForegroundProbe = appendElement(root, 'hover-foreground-probe');
		hoverForegroundProbe.style.color = 'var(--modern-ui-editor-tab-hover-foreground)';

		assert.deepStrictEqual({
			paneBackground: getWindow(paneAction.indicator).getComputedStyle(paneAction.indicator).backgroundColor,
			paneForeground: getWindow(paneAction.actionLabel).getComputedStyle(paneAction.actionLabel).color,
			editorBackground: getWindow(fill).getComputedStyle(fill).backgroundColor,
			editorForeground: getWindow(labelAnchor).getComputedStyle(labelAnchor).color,
			hoverBackground: getWindow(hoverBackgroundProbe).getComputedStyle(hoverBackgroundProbe).backgroundColor,
			hoverForeground: getWindow(hoverForegroundProbe).getComputedStyle(hoverForegroundProbe).color,
		}, {
			paneBackground: 'rgb(171, 205, 239)',
			paneForeground: 'rgb(16, 32, 48)',
			editorBackground: 'rgb(171, 205, 239)',
			editorForeground: 'rgb(16, 32, 48)',
			hoverBackground: 'rgb(154, 52, 18)',
			hoverForeground: 'rgb(255, 247, 237)',
		});
	});

	test('prefers editor-specific modern tab customizations over legacy colors', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', {
			[editorBackground]: '#000000',
			[MODERN_TAB_ACTIVE_BACKGROUND]: '#ABCDEF',
			[MODERN_TAB_ACTIVE_FOREGROUND]: '#102030',
		});
		theme.setCustomColors({
			[MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#2468AC',
			[MODERN_EDITOR_TAB_ACTIVE_ACTION_BACKGROUND]: '#0E3747',
			[MODERN_EDITOR_TAB_ACTIVE_FOREGROUND]: '#13579B',
			[MODERN_EDITOR_TAB_ACTIVE_HOVER_BACKGROUND]: '#48ACF0',
			[MODERN_EDITOR_TAB_ACTIVE_HOVER_ACTION_BACKGROUND]: '#4C1678',
			[MODERN_EDITOR_TAB_INACTIVE_BACKGROUND]: '#369CF0',
			[MODERN_EDITOR_TAB_HOVER_BACKGROUND]: '#7C2D12',
			[MODERN_EDITOR_TAB_HOVER_ACTION_BACKGROUND]: '#5A1F0C',
			[MODERN_EDITOR_TAB_HOVER_FOREGROUND]: '#FFEDD5',
			[MODERN_EDITOR_TAB_SELECTED_ACTION_BACKGROUND]: '#166534',
			[TAB_ACTIVE_BACKGROUND]: '#123456',
			[TAB_ACTIVE_FOREGROUND]: '#FEDCBA',
			[TAB_HOVER_BACKGROUND]: '#456789',
			[TAB_INACTIVE_BACKGROUND]: '#345678',
		});

		const style = document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, '.modern-editor-tab-customization-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));

		const root = document.createElement('div');
		root.className = 'modern-editor-tab-customization-theme monaco-workbench modern-ui-tabs';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const paneAction = createCompositeAction(root, 35, true);
		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const editorGroup = appendElement(content, 'editor-group-container active');
		const title = appendElement(editorGroup, 'title');
		const tabs = appendElement(title, 'tabs-container');
		const tab = appendElement(tabs, 'tab active');
		const fill = appendElement(tab, 'tab-fill');
		const label = appendElement(tab, 'tab-label');
		const labelAnchor = document.createElement('a');
		label.appendChild(labelAnchor);
		const inactiveTab = appendElement(tabs, 'tab');
		const inactiveFill = appendElement(inactiveTab, 'tab-fill');
		const activeHoverProbe = appendElement(root, 'active-hover-probe');
		activeHoverProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-active-hover-background)';
		const activeHoverActionProbe = appendElement(root, 'active-hover-action-probe');
		activeHoverActionProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-action-active-hover-background)';
		const activeActionProbe = appendElement(root, 'active-action-probe');
		activeActionProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-custom-action-active-background)';
		const hoverBackgroundProbe = appendElement(root, 'hover-background-probe');
		hoverBackgroundProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-custom-hover-background)';
		const hoverActionProbe = appendElement(root, 'hover-action-probe');
		hoverActionProbe.style.backgroundColor = 'var(--modern-ui-editor-tab-custom-action-hover-background)';
		const hoverForegroundProbe = appendElement(root, 'hover-foreground-probe');
		hoverForegroundProbe.style.color = 'var(--modern-ui-editor-tab-hover-foreground)';
		const selectedActionProbe = appendElement(root, 'selected-action-probe');
		selectedActionProbe.style.backgroundColor = 'var(--vscode-modernEditorTab-selectedActionBackground)';

		assert.deepStrictEqual({
			paneBackground: getWindow(paneAction.indicator).getComputedStyle(paneAction.indicator).backgroundColor,
			paneForeground: getWindow(paneAction.actionLabel).getComputedStyle(paneAction.actionLabel).color,
			editorBackground: getWindow(fill).getComputedStyle(fill).backgroundColor,
			editorForeground: getWindow(labelAnchor).getComputedStyle(labelAnchor).color,
			editorInactiveBackground: getWindow(inactiveFill).getComputedStyle(inactiveFill).backgroundColor,
			editorActiveActionBackground: getWindow(activeActionProbe).getComputedStyle(activeActionProbe).backgroundColor,
			editorActiveHoverBackground: getWindow(activeHoverProbe).getComputedStyle(activeHoverProbe).backgroundColor,
			editorActiveHoverActionBackground: getWindow(activeHoverActionProbe).getComputedStyle(activeHoverActionProbe).backgroundColor,
			editorHoverBackground: getWindow(hoverBackgroundProbe).getComputedStyle(hoverBackgroundProbe).backgroundColor,
			editorHoverActionBackground: getWindow(hoverActionProbe).getComputedStyle(hoverActionProbe).backgroundColor,
			editorHoverForeground: getWindow(hoverForegroundProbe).getComputedStyle(hoverForegroundProbe).color,
			editorSelectedActionBackground: getWindow(selectedActionProbe).getComputedStyle(selectedActionProbe).backgroundColor,
		}, {
			paneBackground: 'rgb(171, 205, 239)',
			paneForeground: 'rgb(16, 32, 48)',
			editorBackground: 'rgb(36, 104, 172)',
			editorForeground: 'rgb(19, 87, 155)',
			editorInactiveBackground: 'rgb(54, 156, 240)',
			editorActiveActionBackground: 'rgb(14, 55, 71)',
			editorActiveHoverBackground: 'rgb(72, 172, 240)',
			editorActiveHoverActionBackground: 'rgb(76, 22, 120)',
			editorHoverBackground: 'rgb(124, 45, 18)',
			editorHoverActionBackground: 'rgb(90, 31, 12)',
			editorHoverForeground: 'rgb(255, 237, 213)',
			editorSelectedActionBackground: 'rgb(22, 101, 52)',
		});
	});

	test('uses theme-defined action colors while preserving user overrides and default hover colors', () => {
		const actionColors = {
			[MODERN_EDITOR_TAB_ACTIVE_ACTION_BACKGROUND]: '#0E3747',
			[MODERN_EDITOR_TAB_ACTIVE_HOVER_ACTION_BACKGROUND]: '#4C1678',
			[MODERN_EDITOR_TAB_HOVER_ACTION_BACKGROUND]: '#5A1F0C',
			[MODERN_EDITOR_TAB_SELECTED_ACTION_BACKGROUND]: '#166534',
		};
		const results = ['default', 'theme', 'user', 'themeWithUserOverride'].map(source => {
			const theme = ColorThemeData.createUnloadedTheme('vs-dark', source === 'theme' || source === 'themeWithUserOverride' ? actionColors : {});
			if (source === 'user') {
				theme.setCustomColors(actionColors);
			} else if (source === 'themeWithUserOverride') {
				theme.setCustomColors({ [MODERN_EDITOR_TAB_SELECTED_ACTION_BACKGROUND]: '#123456' });
			}

			const scope = `.action-color-source-${source}`;
			const style = document.createElement('style');
			style.textContent = generateColorThemeCSS(theme, scope, themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			document.head.appendChild(style);
			store.add(toDisposable(() => style.remove()));

			const root = appendElement(document.body, `${scope.slice(1)} monaco-workbench modern-ui-tabs`);
			root.style.setProperty('--vscode-toolbar-hoverBackground', '#ABCDEF');
			store.add(toDisposable(() => root.remove()));
			const content = appendElement(appendElement(root, 'part editor'), 'content');
			const group = appendElement(content, 'editor-group-container active');
			const tabs = appendElement(appendElement(group, 'title tab-actions-reserve-space'), 'tabs-container');
			const readButtonBackground = (classes: string) => {
				const actions = appendElement(appendElement(tabs, classes), 'tab-actions');
				const button = appendElement(actions, 'action-label');
				button.style.backgroundColor = 'var(--modern-ui-editor-tab-action-button-background)';
				return getWindow(button).getComputedStyle(button).backgroundColor;
			};
			const rootStyle = getWindow(root).getComputedStyle(root);
			return {
				source,
				active: readButtonBackground('tab active'),
				inactive: readButtonBackground('tab'),
				selected: readButtonBackground('tab selected'),
				activeHover: rootStyle.getPropertyValue('--modern-ui-editor-tab-custom-action-active-hover-background').trim(),
			};
		});

		assert.deepStrictEqual(results, [
			{ source: 'default', active: 'rgb(171, 205, 239)', inactive: 'rgb(171, 205, 239)', selected: 'rgb(171, 205, 239)', activeHover: '' },
			{ source: 'theme', active: 'rgb(14, 55, 71)', inactive: 'rgb(90, 31, 12)', selected: 'rgb(22, 101, 52)', activeHover: '#4c1678' },
			{ source: 'user', active: 'rgb(14, 55, 71)', inactive: 'rgb(90, 31, 12)', selected: 'rgb(22, 101, 52)', activeHover: '#4c1678' },
			{ source: 'themeWithUserOverride', active: 'rgb(14, 55, 71)', inactive: 'rgb(90, 31, 12)', selected: 'rgb(18, 52, 86)', activeHover: '#4c1678' },
		]);
	});

	test('uses theme-defined modern tab backgrounds while preserving user customizations', () => {
		const style = document.createElement('style');
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));

		const root = appendElement(document.body, 'theme-defined-editor-tab-color monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const fills = [true, false].map(active => {
			const group = appendElement(content, `editor-group-container${active ? ' active' : ''}`);
			const title = appendElement(group, 'title tabs');
			const tabs = appendElement(appendElement(title, 'tabs-and-actions-container'), 'tabs-container');
			return appendElement(appendElement(tabs, 'tab active'), 'tab-fill');
		});
		const cases: { colors: Record<string, string>; customizations?: Record<string, string>; connected?: boolean }[] = [
			{ colors: { [MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#2468AC', [TAB_ACTIVE_BACKGROUND]: '#123456' } },
			{ colors: { [MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#2468AC', [TAB_ACTIVE_BACKGROUND]: '#123456' }, connected: false },
			{ colors: { [MODERN_TAB_ACTIVE_BACKGROUND]: '#345678' } },
			{ colors: { [MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#2468AC' }, customizations: { [TAB_ACTIVE_BACKGROUND]: '#56789A' } },
			{ colors: { [MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#2468AC' }, customizations: { [MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#789ABC' } },
			{ colors: { [MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#00000000' } },
			{ colors: { [TAB_ACTIVE_BACKGROUND]: '#123456' } },
		];
		const actual = cases.map(({ colors, customizations, connected }) => {
			const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#000000', ...colors });
			theme.setCustomColors(customizations ?? {});
			root.classList.toggle('modern-ui-connected-editor-tabs', connected !== false);
			style.textContent = generateColorThemeCSS(theme, '.theme-defined-editor-tab-color', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return fills.map(fill => getWindow(fill).getComputedStyle(fill).backgroundColor);
		});

		assert.deepStrictEqual(actual, [
			['rgb(36, 104, 172)', 'rgb(36, 104, 172)'],
			['rgb(36, 104, 172)', 'rgb(36, 104, 172)'],
			['rgb(52, 86, 120)', 'rgb(52, 86, 120)'],
			['rgb(86, 120, 154)', 'rgb(86, 120, 154)'],
			['rgb(120, 154, 188)', 'rgb(120, 154, 188)'],
			['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'],
			['rgb(0, 0, 0)', 'rgb(0, 0, 0)'],
		]);
	});

	test('preserves connected tab backgrounds when applying transient colors', () => {
		const style = document.createElement('style');
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));

		const root = appendElement(document.body, 'transient-editor-tab-color monaco-workbench modern-ui modern-ui-tabs modern-ui-connected-editor-tabs');
		store.add(toDisposable(() => root.remove()));
		const content = appendElement(appendElement(root, 'part editor'), 'content');
		const fills = [true, false].map(active => {
			const group = appendElement(content, `editor-group-container${active ? ' active' : ''}`);
			const title = appendElement(group, 'title tabs');
			const tabs = appendElement(appendElement(title, 'tabs-and-actions-container'), 'tabs-container');
			return appendElement(appendElement(tabs, 'tab active'), 'tab-fill');
		});
		const transientColors = {
			[editorBackground]: Color.fromHex('#123456'),
			[MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: Color.fromHex('#987654'),
		};
		const readColors = (theme: ColorThemeData) => {
			style.textContent = generateColorThemeCSS(theme, '.transient-editor-tab-color', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
			return fills.map(fill => getWindow(fill).getComputedStyle(fill).backgroundColor);
		};
		const colorSets: Record<string, string>[] = [{}, { [MODERN_EDITOR_TAB_ACTIVE_BACKGROUND]: '#2468AC' }];
		const results = colorSets.map(colors => {
			const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#101010', ...colors });
			const before = readColors(theme);
			theme.setTransientColors(transientColors);
			const tinted = readColors(theme);
			theme.setTransientColors(undefined);
			return { before, tinted, restored: readColors(theme) };
		});

		assert.deepStrictEqual(results, [
			{
				before: ['rgb(16, 16, 16)', 'rgb(16, 16, 16)'],
				tinted: ['rgb(18, 52, 86)', 'rgb(18, 52, 86)'],
				restored: ['rgb(16, 16, 16)', 'rgb(16, 16, 16)'],
			},
			{
				before: ['rgb(36, 104, 172)', 'rgb(36, 104, 172)'],
				tinted: ['rgb(152, 118, 84)', 'rgb(152, 118, 84)'],
				restored: ['rgb(36, 104, 172)', 'rgb(36, 104, 172)'],
			},
		]);
	});

	test('derives inactive tab foreground from a legacy active foreground customization', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#000000' });
		theme.setCustomColors({ [TAB_ACTIVE_FOREGROUND]: '#FEDCBA' });

		const style = document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, '.active-foreground-only-theme', themingRegistry.getThemingParticipants(), TestEnvironmentService).code;
		document.head.appendChild(style);
		store.add(toDisposable(() => style.remove()));

		const root = document.createElement('div');
		root.className = 'active-foreground-only-theme monaco-workbench modern-ui-tabs';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const editor = appendElement(root, 'part editor');
		const content = appendElement(editor, 'content');
		const activeGroup = appendElement(content, 'editor-group-container active');
		const activeTabs = appendElement(appendElement(activeGroup, 'title'), 'tabs-container');
		const inactiveAnchor = document.createElement('a');
		appendElement(appendElement(activeTabs, 'tab'), 'tab-label').appendChild(inactiveAnchor);
		const unfocusedGroup = appendElement(content, 'editor-group-container');
		const unfocusedTabs = appendElement(appendElement(unfocusedGroup, 'title'), 'tabs-container');
		const unfocusedInactiveAnchor = document.createElement('a');
		appendElement(appendElement(unfocusedTabs, 'tab'), 'tab-label').appendChild(unfocusedInactiveAnchor);

		assert.deepStrictEqual({
			inactiveForeground: getWindow(inactiveAnchor).getComputedStyle(inactiveAnchor).color,
			unfocusedInactiveForeground: getWindow(unfocusedInactiveAnchor).getComputedStyle(unfocusedInactiveAnchor).color,
		}, {
			inactiveForeground: 'rgba(254, 220, 186, 0.5)',
			unfocusedInactiveForeground: 'rgba(254, 220, 186, 0.25)',
		});
	});

	test('keeps panel global actions above overflowing title actions', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui';
		root.style.setProperty('--vscode-panel-background', '#123456');
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));

		const panel = appendElement(root, 'part basepanel bottom');
		const title = appendElement(panel, 'composite title');
		const titleActions = appendElement(title, 'title-actions');
		const globalActions = appendElement(title, 'global-actions');
		const targetWindow = getWindow(root);

		assert.deepStrictEqual({
			titleActionsMinWidth: targetWindow.getComputedStyle(titleActions).minWidth,
			globalActionsPosition: targetWindow.getComputedStyle(globalActions).position,
			globalActionsZIndex: targetWindow.getComputedStyle(globalActions).zIndex,
			globalActionsFlexShrink: targetWindow.getComputedStyle(globalActions).flexShrink,
			globalActionsBackground: targetWindow.getComputedStyle(globalActions).backgroundColor,
		}, {
			titleActionsMinWidth: '0px',
			globalActionsPosition: 'relative',
			globalActionsZIndex: '1',
			globalActionsFlexShrink: '0',
			globalActionsBackground: 'rgba(0, 0, 0, 0)',
		});
	});
});
