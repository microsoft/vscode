/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestColorTheme, TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { TestExtensionService, TestStorageService } from '../../../common/workbenchTestServices.js';
import { TestEnvironmentService, TestHostService, TestLayoutService, TestMenuService, workbenchInstantiationService } from '../../workbenchTestServices.js';
import { ActivitybarPart, ActivityBarCompositeBar } from '../../../../browser/parts/activitybar/activitybarPart.js';
import { IViewSize } from '../../../../../base/browser/ui/grid/grid.js';
import { COMPACT_FLOATING_PANEL_OUTER_MARGIN, isCompactMenuInTitlebar, IWorkbenchLayoutService, LayoutSettings, ModernUIDensity, ModernUIEditorTabStyle, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { $, append, Dimension, getWindow } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IPaneCompositePart } from '../../../../browser/parts/paneCompositePart.js';
import { getPinnedViewContainers, IPaneCompositeBarOptions, onDidChangePinnedViewContainers, PaneCompositeBar, setWindowPinnedViewContainers } from '../../../../browser/parts/paneCompositeBar.js';
import { timeout } from '../../../../../base/common/async.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { Event, Emitter } from '../../../../../base/common/event.js';
import { IPaneComposite } from '../../../../common/panecomposite.js';
import { Extensions, PaneCompositeDescriptor } from '../../../../browser/panecomposite.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ACTIVITY_BAR_ACTIVE_BACKGROUND, ACTIVITY_BAR_BACKGROUND, ACTIVITY_BAR_BORDER, EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND, EDITOR_GROUP_HEADER_TABS_BACKGROUND, MODERN_ACTIVITY_BAR_BACKGROUND, MODERN_ACTIVITY_BAR_INACTIVE_BACKGROUND, MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND } from '../../../../common/theme.js';
import { editorBackground } from '../../../../../platform/theme/common/colorRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as ThemeServiceExtensions, IThemingRegistry } from '../../../../../platform/theme/common/themeService.js';
import { ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { GlobalCompositeBar } from '../../../../browser/parts/globalCompositeBar.js';
import { IMenu, IMenuService } from '../../../../../platform/actions/common/actions.js';
import { IUpdateService, StateType } from '../../../../../platform/update/common/update.js';
import { CustomMenubarControl } from '../../../../browser/parts/titlebar/menubarControl.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { getMenuBarVisibility, hasNativeMenu, hasNativeTitlebar } from '../../../../../platform/window/common/window.js';
import { isMacintosh, isWeb } from '../../../../../base/common/platform.js';
import { setFullscreen } from '../../../../../base/browser/browser.js';
import { ColorThemeData } from '../../../../services/themes/common/colorThemeData.js';
import { generateColorThemeCSS } from '../../../../services/themes/browser/colorThemeCss.js';
import '../../../../browser/parts/activitybar/media/activityaction.css';
import '../../../../contrib/modernUI/browser/media/activityBar.css';

function stubMenubarServices(instantiationService: TestInstantiationService): void {
	// The custom menu bar expects the main menu to have at least one (possibly empty) group.
	instantiationService.stub(IMenuService, new class extends TestMenuService {
		override createMenu(): IMenu {
			return { onDidChange: Event.None, dispose: () => undefined, getActions: () => [['', []]] };
		}
	}());
	instantiationService.stub(IUpdateService, new class extends mock<IUpdateService>() {
		override readonly onStateChange = Event.None;
		override get state() { return { type: StateType.Uninitialized as const }; }
	}());
}

// On web, the first CustomMenubarControl lazily registers a global focus action that is never
// unregistered. Create one before the suite snapshots the registries so it is not reported as a leak.
{
	const disposables = new DisposableStore();
	const instantiationService = workbenchInstantiationService(undefined, disposables);
	stubMenubarServices(instantiationService);
	disposables.add(instantiationService.createInstance(CustomMenubarControl));
	disposables.dispose();
}

interface ILayoutTestHarness {
	menuBarContainer: HTMLElement | undefined;
	globalCompositeBar: { element: HTMLElement; getHeight(actionHeight: number, actionGap: number): number } | undefined;
	globalActivities: { actionHeight: number; actionGap: number } | undefined;
	lastLayoutDimensions?: Dimension;
	options: { orientation: ActionsOrientation };
	compositeBar: { layout: (dimension: Dimension) => void };
	recomputeSizesIfVisible(): void;
}

// `super.layout()` resolves through the prototype chain, so calling the extracted method
// against a harness still runs the real `PaneCompositeBar.layout` and hands the resulting
// dimension to `compositeBar`.
const activityBarCompositeBarLayout = Reflect.get(ActivityBarCompositeBar.prototype, 'layout') as (this: ILayoutTestHarness, width: number, height: number) => void;



class StubPaneCompositePart implements IPaneCompositePart {
	declare readonly _serviceBrand: undefined;
	readonly partId = Parts.SIDEBAR_PART;
	readonly registryId = Extensions.Viewlets;
	element: HTMLElement = undefined!;
	minimumWidth = 0;
	maximumWidth = 0;
	minimumHeight = 0;
	maximumHeight = 0;
	onDidChange = Event.None;
	onDidPaneCompositeOpen = new Emitter<IPaneComposite>().event;
	onDidPaneCompositeClose = new Emitter<IPaneComposite>().event;
	onDidChangePinnedViewContainers = Event.None;
	/** The pane composites that the bar opened */
	readonly opened: string[] = [];
	constructor(private readonly activePaneCompositeId?: string) { }
	openPaneComposite(id?: string): Promise<IPaneComposite | undefined> {
		if (id) {
			this.opened.push(id);
		}
		return Promise.resolve(undefined);
	}
	getPaneComposites(): PaneCompositeDescriptor[] { return []; }
	getPaneComposite(): PaneCompositeDescriptor | undefined { return undefined; }
	getActivePaneComposite(): IPaneComposite | undefined {
		const id = this.activePaneCompositeId;
		return id ? new class extends mock<IPaneComposite>() { override getId() { return id; } } : undefined;
	}
	getProgressIndicator() { return undefined; }
	hideActivePaneComposite(): void { }
	getLastActivePaneCompositeId(): string { return ''; }
	getPinnedPaneCompositeIds(): string[] { return []; }
	getVisiblePaneCompositeIds(): string[] { return []; }
	getPaneCompositeIds(): string[] { return []; }
	getPinnedViewContainers() { return []; }
	setWindowPinnedViewContainers(): void { }
	layout(): void { }
	dispose(): void { }
}

class TestFloatingPanelsLayoutService extends TestLayoutService {
	floatingPanelsEnabled = false;
	modernUICompact = false;
	sideBarPosition = Position.LEFT;
	override isFloatingPanelsEnabled(): boolean { return this.floatingPanelsEnabled; }
	override isModernUICompact(): boolean { return this.modernUICompact; }
	override getSideBarPosition(): Position { return this.sideBarPosition; }
}

suite('ActivitybarPart', () => {

	const disposables = new DisposableStore();

	let fixture: HTMLElement;
	const fixtureId = 'activitybar-part-fixture';

	setup(() => {
		fixture = document.createElement('div');
		fixture.id = fixtureId;
		mainWindow.document.body.appendChild(fixture);
	});

	teardown(() => {
		fixture.remove();
		disposables.clear();
	});

	function createActivitybarPart(compact: boolean, floatingPanelsEnabled = false, sideBarPosition = Position.LEFT, colors: { [id: string]: string | undefined } = {}, modernUICompact = false, instantiationService?: IInstantiationService, tabStyle = ModernUIEditorTabStyle.Pill): { part: ActivitybarPart; configService: TestConfigurationService; layoutService: TestFloatingPanelsLayoutService; hostService: TestHostService } {
		const configService = new TestConfigurationService({
			[LayoutSettings.ACTIVITY_BAR_COMPACT]: compact,
			[LayoutSettings.MODERN_UI]: floatingPanelsEnabled,
			[LayoutSettings.MODERN_UI_DENSITY]: modernUICompact ? ModernUIDensity.Compact : ModernUIDensity.Default,
			[LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE]: tabStyle,
		});
		const storageService = disposables.add(new TestStorageService());
		const themeService = new TestThemeService(new TestColorTheme(colors));
		const layoutService = new TestFloatingPanelsLayoutService();
		const hostService = new TestHostService();
		layoutService.floatingPanelsEnabled = floatingPanelsEnabled;
		layoutService.modernUICompact = modernUICompact;
		layoutService.sideBarPosition = sideBarPosition;

		// Override isVisible to return false so that create() does not call show()
		// and attempt to instantiate the composite bar (which requires a full DI setup).
		layoutService.isVisible = (_part: Parts) => false;

		// Stub instantiation service—createCompositeBar is only called in show(),
		// which we skip in unit tests focused on dimensions / style behaviour.
		const stubInstantiationService = instantiationService ?? { createInstance: () => { throw new Error('not expected'); } } as unknown as IInstantiationService;

		const part = disposables.add(new ActivitybarPart(
			ViewContainerLocation.Sidebar,
			new StubPaneCompositePart(),
			stubInstantiationService,
			layoutService,
			themeService,
			storageService,
			configService,
			hostService,
		));

		return { part, configService, layoutService, hostService };
	}

	function fireConfigChange(configService: TestConfigurationService, key: string): void {
		configService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: (k: string) => k === key,
		} satisfies Partial<IConfigurationChangeEvent> as unknown as IConfigurationChangeEvent);
	}

	// --- Static constants ---------------------------------------------------

	test('shows a visible focus indicator on the selected activity bar item', function () {
		// Hidden Electron windows do not match focus pseudo-classes; run this test in a browser.
		if (!mainWindow.document.hasFocus()) {
			this.skip();
		}

		const workbench = document.createElement('div');
		workbench.className = 'monaco-workbench';
		workbench.style.setProperty('--vscode-strokeThickness', '1px');
		workbench.style.setProperty('--vscode-focusBorder', 'rgb(255, 0, 0)');
		const activitybar = document.createElement('div');
		activitybar.className = 'activitybar left';
		const content = document.createElement('div');
		content.className = 'content';
		const compositeBar = document.createElement('div');
		compositeBar.className = 'composite-bar';
		const actionBar = document.createElement('div');
		actionBar.className = 'monaco-action-bar';
		const action = document.createElement('div');
		action.className = 'action-item checked';
		action.setAttribute('role', 'tab');
		action.tabIndex = 0;
		const label = document.createElement('div');
		label.className = 'action-label codicon';

		action.appendChild(label);
		actionBar.appendChild(action);
		compositeBar.appendChild(actionBar);
		content.appendChild(compositeBar);
		activitybar.appendChild(content);
		workbench.appendChild(activitybar);
		fixture.appendChild(workbench);
		action.focus();

		assert.strictEqual(mainWindow.getComputedStyle(label).outlineStyle, 'solid');
	});

	test('default constants match expected dimensions', () => {
		assert.deepStrictEqual(
			{
				width: ActivitybarPart.ACTIVITYBAR_WIDTH,
				actionHeight: ActivitybarPart.ACTION_HEIGHT,
				iconSize: ActivitybarPart.ICON_SIZE,
			},
			{
				width: 48,
				actionHeight: 48,
				iconSize: 24,
			}
		);
	});

	test('compact constants match reduced dimensions', () => {
		assert.deepStrictEqual(
			{
				width: ActivitybarPart.COMPACT_ACTIVITYBAR_WIDTH,
				actionHeight: ActivitybarPart.COMPACT_ACTION_HEIGHT,
				iconSize: ActivitybarPart.COMPACT_ICON_SIZE,
			},
			{
				width: 36,
				actionHeight: 28,
				iconSize: 16,
			}
		);
	});

	test('floating constants are narrower than default', () => {
		assert.deepStrictEqual(
			{
				width: ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH,
				actionHeight: ActivitybarPart.FLOATING_ACTION_HEIGHT,
				compactWidth: ActivitybarPart.FLOATING_COMPACT_ACTIVITYBAR_WIDTH,
			},
			{
				width: 36,
				actionHeight: 36,
				compactWidth: 28,
			}
		);
	});

	// --- Dimension getters --------------------------------------------------

	test('default mode returns default width constraints', () => {
		const { part } = createActivitybarPart(false);
		assert.deepStrictEqual(
			{ min: part.minimumWidth, max: part.maximumWidth },
			{ min: ActivitybarPart.ACTIVITYBAR_WIDTH, max: ActivitybarPart.ACTIVITYBAR_WIDTH }
		);
	});

	test('compact mode returns compact width constraints', () => {
		const { part } = createActivitybarPart(true);
		assert.deepStrictEqual(
			{ min: part.minimumWidth, max: part.maximumWidth },
			{ min: ActivitybarPart.COMPACT_ACTIVITYBAR_WIDTH, max: ActivitybarPart.COMPACT_ACTIVITYBAR_WIDTH }
		);
	});

	test('height constraints are unbounded', () => {
		const { part } = createActivitybarPart(false);
		assert.strictEqual(part.minimumHeight, 0);
		assert.strictEqual(part.maximumHeight, Number.POSITIVE_INFINITY);
	});

	test('floating panels reserves the cluster perimeter, plus a leading gap only for a standalone right-hand rail', () => {
		const base = ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH + ActivitybarPart.FLOATING_MARGIN + ActivitybarPart.FLOATING_LANE;
		const withLeadingGap = base + ActivitybarPart.FLOATING_MARGIN;

		const widthOf = (sideBarPosition: Position, sideBarVisible: boolean, modernUICompact = false) => {
			const { part, layoutService } = createActivitybarPart(false, true, sideBarPosition, {}, modernUICompact);
			layoutService.isVisible = (partId: Parts) => partId === Parts.SIDEBAR_PART && sideBarVisible;
			return part.minimumWidth;
		};

		assert.deepStrictEqual({
			left: widthOf(Position.LEFT, true),
			leftCollapsed: widthOf(Position.LEFT, false),
			right: widthOf(Position.RIGHT, true),
			rightCollapsed: widthOf(Position.RIGHT, false),
			compactRightCollapsed: widthOf(Position.RIGHT, false, true),
		}, {
			left: base,
			leftCollapsed: base,
			right: base,
			// Only here does the rail follow another card and have to supply the gap itself.
			rightCollapsed: withLeadingGap,
			// Compact keeps its cards joined edge to edge, so no gap is ever needed.
			compactRightCollapsed: ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH + COMPACT_FLOATING_PANEL_OUTER_MARGIN + ActivitybarPart.FLOATING_COMPACT_LANE,
		});
	});

	test('compact Modern UI density reserves only the rail padding', () => {
		const { part } = createActivitybarPart(false, true, Position.LEFT, {}, true);

		assert.deepStrictEqual(
			{ min: part.minimumWidth, max: part.maximumWidth },
			{
				min: ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH + COMPACT_FLOATING_PANEL_OUTER_MARGIN + ActivitybarPart.FLOATING_COMPACT_LANE,
				max: ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH + COMPACT_FLOATING_PANEL_OUTER_MARGIN + ActivitybarPart.FLOATING_COMPACT_LANE,
			}
		);
	});

	// --- Configuration change: dimension update ----------------------------

	test('toggling compact via config changes width constraints', () => {
		const { part, configService } = createActivitybarPart(false);

		// Initially default
		assert.strictEqual(part.minimumWidth, ActivitybarPart.ACTIVITYBAR_WIDTH);

		// Switch to compact
		configService.setUserConfiguration(LayoutSettings.ACTIVITY_BAR_COMPACT, true);
		fireConfigChange(configService, LayoutSettings.ACTIVITY_BAR_COMPACT);

		assert.deepStrictEqual(
			{ min: part.minimumWidth, max: part.maximumWidth },
			{ min: ActivitybarPart.COMPACT_ACTIVITYBAR_WIDTH, max: ActivitybarPart.COMPACT_ACTIVITYBAR_WIDTH }
		);

		// Switch back to default
		configService.setUserConfiguration(LayoutSettings.ACTIVITY_BAR_COMPACT, false);
		fireConfigChange(configService, LayoutSettings.ACTIVITY_BAR_COMPACT);

		assert.deepStrictEqual(
			{ min: part.minimumWidth, max: part.maximumWidth },
			{ min: ActivitybarPart.ACTIVITYBAR_WIDTH, max: ActivitybarPart.ACTIVITYBAR_WIDTH }
		);
	});

	// --- onDidChange fires for grid ----------------------------------------

	test('fires onDidChange(undefined) when compact setting changes', () => {
		const { part, configService } = createActivitybarPart(false);

		const events: (IViewSize | undefined)[] = [];
		disposables.add(part.onDidChange(e => events.push(e)));

		// Toggle to compact
		configService.setUserConfiguration(LayoutSettings.ACTIVITY_BAR_COMPACT, true);
		fireConfigChange(configService, LayoutSettings.ACTIVITY_BAR_COMPACT);

		assert.strictEqual(events.length, 1);
		assert.strictEqual(events[0], undefined, 'should fire undefined to signal constraint change');

		// Toggle back
		configService.setUserConfiguration(LayoutSettings.ACTIVITY_BAR_COMPACT, false);
		fireConfigChange(configService, LayoutSettings.ACTIVITY_BAR_COMPACT);

		assert.strictEqual(events.length, 2);
		assert.strictEqual(events[1], undefined);
	});

	test('does not fire onDidChange for unrelated config changes', () => {
		const { part, configService } = createActivitybarPart(false);

		const events: (IViewSize | undefined)[] = [];
		disposables.add(part.onDidChange(e => events.push(e)));

		fireConfigChange(configService, 'editor.fontSize');

		assert.strictEqual(events.length, 0);
	});

	test('fires onDidChange(undefined) when floating panels setting changes', () => {
		const { part, configService, layoutService } = createActivitybarPart(false, false);

		const events: (IViewSize | undefined)[] = [];
		disposables.add(part.onDidChange(e => events.push(e)));

		layoutService.floatingPanelsEnabled = true;
		configService.setUserConfiguration(LayoutSettings.MODERN_UI, true);
		fireConfigChange(configService, LayoutSettings.MODERN_UI);

		assert.deepStrictEqual(events, [undefined]);
		assert.strictEqual(part.minimumWidth, ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH + ActivitybarPart.FLOATING_MARGIN + ActivitybarPart.FLOATING_LANE);
	});

	test('fires onDidChange(undefined) when Modern UI density changes', () => {
		const { part, configService, layoutService } = createActivitybarPart(false, true);
		const events: (IViewSize | undefined)[] = [];
		disposables.add(part.onDidChange(e => events.push(e)));

		layoutService.modernUICompact = true;
		configService.setUserConfiguration(LayoutSettings.MODERN_UI_DENSITY, ModernUIDensity.Compact);
		fireConfigChange(configService, LayoutSettings.MODERN_UI_DENSITY);

		assert.deepStrictEqual({
			events,
			minimumWidth: part.minimumWidth,
		}, {
			events: [undefined],
			minimumWidth: ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH + COMPACT_FLOATING_PANEL_OUTER_MARGIN + ActivitybarPart.FLOATING_COMPACT_LANE,
		});
	});

	// --- CSS custom properties on element -----------------------------------

	test('updateCompactStyle sets correct CSS custom properties in default mode', () => {
		const { part } = createActivitybarPart(false);

		const el = document.createElement('div');
		fixture.appendChild(el);
		part.create(el);

		assert.strictEqual(el.style.getPropertyValue('--activity-bar-width'), `${ActivitybarPart.ACTIVITYBAR_WIDTH}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-action-height'), `${ActivitybarPart.ACTION_HEIGHT}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-action-gap'), '0px');
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-icon-size'), `${ActivitybarPart.ICON_SIZE}px`);
		assert.strictEqual(el.classList.contains('compact'), false);
	});

	test('updateCompactStyle sets correct CSS custom properties in compact mode', () => {
		const { part } = createActivitybarPart(true);

		const el = document.createElement('div');
		fixture.appendChild(el);
		part.create(el);

		assert.strictEqual(el.style.getPropertyValue('--activity-bar-width'), `${ActivitybarPart.COMPACT_ACTIVITYBAR_WIDTH}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-action-height'), `${ActivitybarPart.COMPACT_ACTION_HEIGHT}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-action-gap'), '0px');
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-icon-size'), `${ActivitybarPart.COMPACT_ICON_SIZE}px`);
		assert.strictEqual(el.classList.contains('compact'), true);
	});

	test('updateCompactStyle sets correct CSS custom properties in floating mode', () => {
		const { part } = createActivitybarPart(false, true);

		const el = document.createElement('div');
		fixture.appendChild(el);
		part.create(el);

		assert.strictEqual(el.style.getPropertyValue('--activity-bar-width'), `${ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-action-height'), `${ActivitybarPart.FLOATING_ACTION_HEIGHT}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-action-gap'), `${ActivitybarPart.FLOATING_ACTION_GAP}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-icon-size'), `${ActivitybarPart.ICON_SIZE}px`);
		assert.strictEqual(el.classList.contains('compact'), false);
	});

	test('updateCompactStyle sets compact Modern UI density properties', () => {
		const { part } = createActivitybarPart(false, true, Position.LEFT, {}, true);
		const element = document.createElement('div');
		fixture.appendChild(element);
		part.create(element);

		assert.deepStrictEqual({
			width: element.style.getPropertyValue('--activity-bar-width'),
			actionHeight: element.style.getPropertyValue('--activity-bar-action-height'),
			iconSize: element.style.getPropertyValue('--activity-bar-icon-size'),
		}, {
			width: `${ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH}px`,
			actionHeight: `${ActivitybarPart.FLOATING_ACTION_HEIGHT}px`,
			iconSize: `${ActivitybarPart.ICON_SIZE}px`,
		});
	});

	test('toggling compact updates CSS custom properties on element', () => {
		const { part, configService } = createActivitybarPart(false);

		const el = document.createElement('div');
		fixture.appendChild(el);
		part.create(el);

		// Default state
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-width'), `${ActivitybarPart.ACTIVITYBAR_WIDTH}px`);
		assert.strictEqual(el.classList.contains('compact'), false);

		// Switch to compact
		configService.setUserConfiguration(LayoutSettings.ACTIVITY_BAR_COMPACT, true);
		fireConfigChange(configService, LayoutSettings.ACTIVITY_BAR_COMPACT);

		assert.strictEqual(el.style.getPropertyValue('--activity-bar-width'), `${ActivitybarPart.COMPACT_ACTIVITYBAR_WIDTH}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-action-height'), `${ActivitybarPart.COMPACT_ACTION_HEIGHT}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-icon-size'), `${ActivitybarPart.COMPACT_ICON_SIZE}px`);
		assert.strictEqual(el.classList.contains('compact'), true);

		// Switch back
		configService.setUserConfiguration(LayoutSettings.ACTIVITY_BAR_COMPACT, false);
		fireConfigChange(configService, LayoutSettings.ACTIVITY_BAR_COMPACT);

		assert.strictEqual(el.style.getPropertyValue('--activity-bar-width'), `${ActivitybarPart.ACTIVITYBAR_WIDTH}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-action-height'), `${ActivitybarPart.ACTION_HEIGHT}px`);
		assert.strictEqual(el.style.getPropertyValue('--activity-bar-icon-size'), `${ActivitybarPart.ICON_SIZE}px`);
		assert.strictEqual(el.classList.contains('compact'), false);
	});

	test('leaves the card border to the stylesheet in Modern UI, keeping the legacy inline border otherwise', () => {
		const render = (floatingPanelsEnabled: boolean) => {
			const { part } = createActivitybarPart(false, floatingPanelsEnabled, Position.LEFT, { [ACTIVITY_BAR_BORDER]: '#123456' });
			const el = document.createElement('div');
			fixture.appendChild(el);
			part.create(el);
			return { inlineBorderColor: el.style.borderColor, bordered: el.classList.contains('bordered') };
		};

		assert.deepStrictEqual({
			modern: render(true),
			classic: render(false),
		}, {
			// The rail is a floating card, so `modernActivityBar.border` drives it from CSS and
			// no inline colour is written — which is what lets the seam be styled per edge.
			modern: { inlineBorderColor: '', bordered: false },
			classic: { inlineBorderColor: 'rgb(18, 52, 86)', bordered: true },
		});
	});

	test('uses the inactive background only for inactive Modern UI windows', () => {
		const { part, configService, hostService } = createActivitybarPart(false, true, Position.LEFT, {
			[ACTIVITY_BAR_BACKGROUND]: '#123456',
			[MODERN_ACTIVITY_BAR_BACKGROUND]: '#abcdef',
			[MODERN_ACTIVITY_BAR_INACTIVE_BACKGROUND]: '#654321',
		});
		const el = document.createElement('div');
		fixture.appendChild(el);
		hostService.setActiveWindow(mainWindow.vscodeWindowId);
		part.create(el);

		const activeModernBackground = el.style.backgroundColor;
		hostService.setActiveWindow(mainWindow.vscodeWindowId + 1);
		const inactiveAuxiliaryModernBackground = el.style.backgroundColor;
		hostService.setFocus(false);
		hostService.setFocus(true);
		const refocusedAuxiliaryModernBackground = el.style.backgroundColor;
		hostService.setActiveWindow(mainWindow.vscodeWindowId);
		hostService.setFocus(false);
		const inactiveModernBackground = el.style.backgroundColor;
		configService.setUserConfiguration(LayoutSettings.MODERN_UI, false);
		fireConfigChange(configService, LayoutSettings.MODERN_UI);

		assert.deepStrictEqual({
			activeModernBackground,
			inactiveAuxiliaryModernBackground,
			refocusedAuxiliaryModernBackground,
			inactiveModernBackground,
			inactiveClassicBackground: el.style.backgroundColor,
		}, {
			activeModernBackground: 'rgb(171, 205, 239)',
			inactiveAuxiliaryModernBackground: 'rgb(101, 67, 33)',
			refocusedAuxiliaryModernBackground: 'rgb(101, 67, 33)',
			inactiveModernBackground: 'rgb(101, 67, 33)',
			inactiveClassicBackground: 'rgb(18, 52, 86)',
		});
	});

	test('default Activity Bar keeps its own colors when connected tabs are enabled', async () => {
		const actual = [];
		for (const colors of [
			{ [editorBackground]: '#000000', [EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#ffffff80', [EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#123456' },
			{ [editorBackground]: '#000000', [EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#345678' },
			{ [editorBackground]: '#102030' },
		]) {
			const { part, configService, hostService } = createActivitybarPart(false, true, Position.LEFT, {
				[MODERN_ACTIVITY_BAR_BACKGROUND]: '#abcdef',
				[MODERN_ACTIVITY_BAR_INACTIVE_BACKGROUND]: '#654321',
				...colors,
			}, false, undefined, ModernUIEditorTabStyle.Connected);
			hostService.setActiveWindow(mainWindow.vscodeWindowId);
			const element = document.createElement('div');
			fixture.appendChild(element);
			part.create(element);
			const active = element.style.backgroundColor;
			hostService.setActiveWindow(mainWindow.vscodeWindowId + 1);
			const inactive = element.style.backgroundColor;
			await configService.setUserConfiguration(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Pill);
			fireConfigChange(configService, LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE);
			actual.push({ active, inactive, pill: element.style.backgroundColor });
		}
		assert.deepStrictEqual(actual, [
			{ active: 'rgb(171, 205, 239)', inactive: 'rgb(101, 67, 33)', pill: 'rgb(101, 67, 33)' },
			{ active: 'rgb(171, 205, 239)', inactive: 'rgb(101, 67, 33)', pill: 'rgb(101, 67, 33)' },
			{ active: 'rgb(171, 205, 239)', inactive: 'rgb(101, 67, 33)', pill: 'rgb(101, 67, 33)' },
		]);
	});

	// --- toJSON ------------------------------------------------------------

	test('toJSON returns correct part type', () => {
		const { part } = createActivitybarPart(false);
		assert.deepStrictEqual(part.toJSON(), { type: Parts.ACTIVITYBAR_PART });
	});

	// --- layout: floating panels gutter reservation -------------------------

	// The part has no title, header or footer, so the content area ends up exactly the height `layout()` reserved.
	function layoutContentHeight(visibleParts: Parts[], floatingPanelsEnabled = true, modernUICompact = false): number {
		const { part, layoutService } = createActivitybarPart(false, floatingPanelsEnabled, Position.LEFT, {}, modernUICompact);
		const el = document.createElement('div');
		fixture.appendChild(el);
		part.create(el);

		const visible = new Set(visibleParts);
		layoutService.isVisible = (partId: Parts) => visible.has(partId);
		part.layout(100, 300);

		const content = el.querySelector<HTMLElement>('.content');
		return parseInt(content!.style.height, 10);
	}

	test('reserves the perimeter gutter on each window edge the activity bar faces', () => {
		const margin = ActivitybarPart.FLOATING_MARGIN;
		// At the default density the window-edge perimeter matches the inter-card gap.
		const outerMargin = ActivitybarPart.FLOATING_MARGIN;
		const borders = ActivitybarPart.FLOATING_BORDER * 2;
		const actual = {
			// Windowed default: a title bar above and a status bar below, so neither is a window edge.
			titleAndStatusBarVisible: layoutContentHeight([Parts.TITLEBAR_PART, Parts.STATUSBAR_PART]),

			// Native fullscreen: nothing above the middle section, so the top is a window edge.
			titleBarHidden: layoutContentHeight([Parts.STATUSBAR_PART]),

			// A visible banner still occupies the row above, so the top is not a window edge.
			bannerInsteadOfTitleBar: layoutContentHeight([Parts.BANNER_PART, Parts.STATUSBAR_PART]),

			// Hidden status bar: the activity bar now reaches the window bottom edge.
			statusBarHidden: layoutContentHeight([Parts.TITLEBAR_PART]),

			// Both edges at once.
			bothEdgesExposed: layoutContentHeight([]),

			// Experiment disabled: the activity bar is not a floating card, so no gutters at all.
			floatingPanelsDisabled: layoutContentHeight([], false),
		};

		assert.deepStrictEqual(actual, {
			titleAndStatusBarVisible: 300 - margin - borders,
			titleBarHidden: 300 - outerMargin - margin - borders,
			bannerInsteadOfTitleBar: 300 - margin - borders,
			statusBarHidden: 300 - outerMargin - borders,
			bothEdgesExposed: 300 - outerMargin * 2 - borders,
			floatingPanelsDisabled: 300,
		});
	});

	test('compact density keeps the activity bar flush with window chrome', () => {
		const outerMargin = COMPACT_FLOATING_PANEL_OUTER_MARGIN;
		const borders = ActivitybarPart.FLOATING_BORDER * 2;
		assert.deepStrictEqual({
			titleAndStatusBarVisible: layoutContentHeight([Parts.TITLEBAR_PART, Parts.STATUSBAR_PART], true, true),
			titleBarHidden: layoutContentHeight([Parts.STATUSBAR_PART], true, true),
			statusBarHidden: layoutContentHeight([Parts.TITLEBAR_PART], true, true),
			bothEdgesExposed: layoutContentHeight([], true, true),
		}, {
			titleAndStatusBarVisible: 300 - outerMargin - borders,
			titleBarHidden: 300 - outerMargin * 2 - borders,
			statusBarHidden: 300 - outerMargin - borders,
			bothEdgesExposed: 300 - outerMargin * 2 - borders,
		});
	});

	// --- composite bar item sizing -------------------------------------------

	// The composite bar decides how many activity icons fit before collapsing the rest into
	// the overflow ("Additional Views") menu, so the size it is handed has to match the
	// vertical space an item actually occupies in the current mode.
	function capturedCompositeBarOptions(compact: boolean, floatingPanelsEnabled: boolean, modernUICompact = false, tabStyle = ModernUIEditorTabStyle.Pill): { options: IPaneCompositeBarOptions; globalActivities: { actionHeight: number; actionGap: number } } {
		let captured: IPaneCompositeBarOptions | undefined;
		let capturedGlobalActivities: { actionHeight: number; actionGap: number } | undefined;
		const stubCompositeBar = { create: () => { }, layout: () => { }, dispose: () => { } };
		const { part } = createActivitybarPart(compact, floatingPanelsEnabled, Position.LEFT, {}, modernUICompact, {
			createInstance: (_descriptor: typeof ActivityBarCompositeBar, _location: ViewContainerLocation, options: IPaneCompositeBarOptions, _part: Parts, _paneCompositePart: IPaneCompositePart, globalActivities: { actionHeight: number; actionGap: number }) => {
				captured = options;
				capturedGlobalActivities = globalActivities;
				return stubCompositeBar;
			}
		} as unknown as IInstantiationService, tabStyle);

		const el = document.createElement('div');
		fixture.appendChild(el);
		part.create(el);
		part.show();

		return { options: captured!, globalActivities: capturedGlobalActivities! };
	}

	test('composite bar item size tracks the rendered item stride in every mode', () => {
		const sizesFor = (compact: boolean, floatingPanelsEnabled: boolean, modernUICompact = false) => {
			const { options: { compositeSize, overflowActionSize }, globalActivities } = capturedCompositeBarOptions(compact, floatingPanelsEnabled, modernUICompact);
			return { compositeSize, overflowActionSize, globalActivities };
		};

		assert.deepStrictEqual(
			{
				classicDefault: sizesFor(false, false),
				classicCompact: sizesFor(true, false),
				modernDefault: sizesFor(false, true),
				modernCompact: sizesFor(true, true),
				modernCompactDensity: sizesFor(false, true, true),
			},
			{
				// Items stack flush against each other, so the stride is just the action height.
				classicDefault: { compositeSize: 48, overflowActionSize: 48, globalActivities: { actionHeight: 48, actionGap: 0 } },
				classicCompact: { compositeSize: 28, overflowActionSize: 28, globalActivities: { actionHeight: 28, actionGap: 0 } },
				// Modern UI separates items with an 8px gap, but only at the default size.
				modernDefault: { compositeSize: 44, overflowActionSize: 44, globalActivities: { actionHeight: 36, actionGap: 8 } },
				modernCompact: { compositeSize: 28, overflowActionSize: 28, globalActivities: { actionHeight: 28, actionGap: 0 } },
				// The compact density tightens that gap to 4px, and the stride has to follow it
				// so items do not collapse into the overflow menu early.
				modernCompactDensity: { compositeSize: 40, overflowActionSize: 40, globalActivities: { actionHeight: 36, actionGap: 4 } },
			}
		);
	});

	test('default Activity Bar retains its existing row and overflow sizes with connected tabs', () => {
		const actual = [];
		for (const compactDensity of [false, true]) {
			for (const compactIcons of [false, true]) {
				const { options, globalActivities } = capturedCompositeBarOptions(compactIcons, true, compactDensity, ModernUIEditorTabStyle.Connected);
				actual.push({
					actionHeight: globalActivities.actionHeight,
					actionGap: globalActivities.actionGap,
					compositeSize: options.compositeSize,
					overflowActionSize: options.overflowActionSize,
				});
			}
		}
		assert.deepStrictEqual(actual, [
			{ actionHeight: 36, actionGap: 8, compositeSize: 44, overflowActionSize: 44 },
			{ actionHeight: 28, actionGap: 0, compositeSize: 28, overflowActionSize: 28 },
			{ actionHeight: 36, actionGap: 4, compositeSize: 40, overflowActionSize: 40 },
			{ actionHeight: 28, actionGap: 0, compositeSize: 28, overflowActionSize: 28 },
		]);
	});

	test('changing the tab style leaves the default Activity Bar dimensions unchanged', async () => {
		const { part, configService } = createActivitybarPart(false, true, Position.LEFT, {}, false, undefined, ModernUIEditorTabStyle.Connected);
		const element = document.createElement('div');
		fixture.appendChild(element);
		part.create(element);
		const capture = () => ({
			width: element.style.getPropertyValue('--activity-bar-width'),
			height: element.style.getPropertyValue('--activity-bar-action-height'),
		});
		const connected = capture();
		await configService.setUserConfiguration(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Pill);
		fireConfigChange(configService, LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE);
		const pill = capture();
		await configService.setUserConfiguration(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE, ModernUIEditorTabStyle.Connected);
		fireConfigChange(configService, LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE);
		assert.deepStrictEqual({ connected, pill, restored: capture() }, {
			connected: { width: '36px', height: '36px' },
			pill: { width: '36px', height: '36px' },
			restored: { width: '36px', height: '36px' },
		});
	});

	// The gap is rendered *between* items, so N items occupy `N * height + (N - 1) * gap`.
	// `compositeSize` bakes a trailing gap into every item, which over-counts by exactly one
	// gap, so `layout()` hands that gap back to the composite bar. Without it the last item
	// is pushed into the overflow menu a gap earlier than it needs to be.
	function compositeBarLayoutHeight(compact: boolean, floatingPanelsEnabled: boolean): number {
		let layoutHeight = -1;
		const stubCompositeBar = {
			create: () => { },
			layout: (_width: number, height: number) => { layoutHeight = height; },
			dispose: () => { }
		};
		const { part, layoutService } = createActivitybarPart(compact, floatingPanelsEnabled, Position.LEFT, {}, false, {
			createInstance: () => stubCompositeBar
		} as unknown as IInstantiationService);

		const el = document.createElement('div');
		fixture.appendChild(el);
		part.create(el);
		part.show();

		// A visible title and status bar means neither edge is a window edge.
		const visible = new Set([Parts.TITLEBAR_PART, Parts.STATUSBAR_PART]);
		layoutService.isVisible = (partId: Parts) => visible.has(partId);
		part.layout(100, 300);

		return layoutHeight;
	}

	test('composite bar is given back the leading item gap it does not render', () => {
		const margin = ActivitybarPart.FLOATING_MARGIN;
		const borders = ActivitybarPart.FLOATING_BORDER * 2;

		assert.deepStrictEqual(
			{
				classicDefault: compositeBarLayoutHeight(false, false),
				classicCompact: compositeBarLayoutHeight(true, false),
				modernDefault: compositeBarLayoutHeight(false, true),
				modernCompact: compositeBarLayoutHeight(true, true),
			},
			{
				// No floating gutters and no gap between items.
				classicDefault: 300,
				classicCompact: 300,
				// Floating reserves a bottom gutter and the card border; the 8px gap is then handed back.
				modernDefault: 300 - margin - borders + ActivitybarPart.FLOATING_ACTION_GAP,
				modernCompact: 300 - margin - borders,
			}
		);
	});

	// --- global activity icons reservation -----------------------------------

	function heightLeftForCompositeBar(globalActionCount: number, itemHeight: number, gap: number): number {
		const globalBarElement = document.createElement('div');
		Object.defineProperty(globalBarElement, 'clientHeight', { get: () => { throw new Error('Layout must not measure global activities'); } });
		const globalCompositeBar = {
			element: globalBarElement,
			globalActivityActionBar: { length: () => globalActionCount },
			getHeight: GlobalCompositeBar.prototype.getHeight,
		};

		let laidOut: Dimension | undefined;
		activityBarCompositeBarLayout.call({
			menuBarContainer: undefined,
			globalCompositeBar,
			globalActivities: { actionHeight: itemHeight, actionGap: gap },
			options: { orientation: ActionsOrientation.VERTICAL },
			compositeBar: { layout: dimension => { laidOut = dimension; } },
			recomputeSizesIfVisible: () => { },
		}, ActivitybarPart.FLOATING_ACTIVITYBAR_WIDTH, 300);

		return laidOut!.height;
	}

	test('reserves global activity sizes without synchronous DOM measurement', () => {
		assert.deepStrictEqual(
			{
				classicDefault: heightLeftForCompositeBar(2, 48, 0),
				classicCompact: heightLeftForCompositeBar(2, 28, 0),
				modernDefault: heightLeftForCompositeBar(2, 36, 8),
				modernCompact: heightLeftForCompositeBar(2, 28, 0),
				modernCompactDensity: heightLeftForCompositeBar(2, 36, 4),
				accountsHidden: heightLeftForCompositeBar(1, 36, 8),
			},
			{
				classicDefault: 204,
				classicCompact: 244,
				modernDefault: 220,
				modernCompact: 244,
				modernCompactDensity: 224,
				accountsHidden: 264,
			}
		);
	});

	test('horizontal composite bars preserve compact menu space without global activities', () => {
		const menuBarContainer = document.createElement('div');
		Object.defineProperty(menuBarContainer, 'clientWidth', { get: () => 35 });
		let laidOut: Dimension | undefined;
		activityBarCompositeBarLayout.call({
			menuBarContainer,
			globalCompositeBar: undefined,
			globalActivities: undefined,
			options: { orientation: ActionsOrientation.HORIZONTAL },
			compositeBar: { layout: dimension => { laidOut = dimension; } },
			recomputeSizesIfVisible: () => { },
		}, 300, 35);

		assert.deepStrictEqual(laidOut, new Dimension(265, 35));
	});

	test('modern activity bar item background customization takes precedence over theme active background', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', {
			[ACTIVITY_BAR_ACTIVE_BACKGROUND]: '#313233',
		});
		theme.setCustomColors({ [MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND]: '#ff0000' });
		const themingParticipants = Registry.as<IThemingRegistry>(ThemeServiceExtensions.ThemingContribution).getThemingParticipants();
		const style = mainWindow.document.createElement('style');
		style.textContent = generateColorThemeCSS(theme, `#${fixtureId}`, themingParticipants, TestEnvironmentService).code;
		mainWindow.document.head.appendChild(style);
		disposables.add({ dispose: () => style.remove() });

		fixture.className = 'monaco-workbench modern-ui';
		const activityBar = append(fixture, $('.activitybar'));
		const content = append(activityBar, $('.content'));
		const compositeBar = append(content, $('.composite-bar'));
		const actionBar = append(compositeBar, $('.monaco-action-bar'));
		const actionItem = append(actionBar, $('.action-item.checked'));
		const indicator = append(actionItem, $('.active-item-indicator'));

		const activeBackground = () => getWindow(indicator).getComputedStyle(indicator).backgroundColor;
		const modernCustomization = activeBackground();
		fixture.classList.remove('modern-ui');
		const legacyThemeBackground = activeBackground();
		theme.setCustomColors({
			[ACTIVITY_BAR_ACTIVE_BACKGROUND]: '#00ff00',
			[MODERN_ACTIVITY_BAR_ITEM_ACTIVE_BACKGROUND]: '#ff0000',
		});
		style.textContent = generateColorThemeCSS(theme, `#${fixtureId}`, themingParticipants, TestEnvironmentService).code;
		fixture.classList.add('modern-ui');
		const explicitLegacyCustomization = activeBackground();

		assert.deepStrictEqual({
			modernCustomization,
			legacyThemeBackground,
			explicitLegacyCustomization,
		}, {
			modernCustomization: 'rgb(255, 0, 0)',
			legacyThemeBackground: 'rgb(49, 50, 51)',
			explicitLegacyCustomization: 'rgb(0, 255, 0)',
		});
	});

	// --- compact menu ownership ------------------------------------------------

	const activityBarOptions: IPaneCompositeBarOptions = {
		partContainerClass: 'activitybar',
		pinnedViewContainersKey: ActivitybarPart.pinnedViewContainersKey,
		placeholderViewContainersKey: ActivitybarPart.placeholderViewContainersKey,
		viewContainersWorkspaceStateKey: ActivitybarPart.viewContainersWorkspaceStateKey,
		orientation: ActionsOrientation.VERTICAL,
		icon: true,
		iconSize: 24,
		activityHoverOptions: { position: () => HoverPosition.RIGHT },
		preventLoopNavigation: true,
		recomputeSizes: false,
		fillExtraContextMenuActions: () => { },
		compositeSize: 48,
		colors: () => ({
			activeForegroundColor: undefined,
			inactiveForegroundColor: undefined,
			activeBorderColor: undefined,
			activeBackground: undefined,
			badgeBackground: undefined,
			badgeForeground: undefined,
			dragAndDropBorder: undefined,
			activeBackgroundColor: undefined,
			inactiveBackgroundColor: undefined,
			activeBorderBottomColor: undefined,
		}),
		overflowActionSize: 48,
	};

	// Compact menus are unsupported where the platform forces a native menu (e.g. native macOS).
	const compactSupported = getMenuBarVisibility(new TestConfigurationService({ 'window.menuBarVisibility': 'compact' })) === 'compact';

	function createActivityBarCompositeBar(menuBarVisibility: string, activityBarLocation: string, sideBarLocation = 'left', windowConfig: Record<string, string> = {}) {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		// `window` settings are nested because helpers such as `hasNativeTitlebar` read `getValue('window')`.
		const windowConfiguration: Record<string, string> = { menuBarVisibility, ...windowConfig };
		const configurationService = new TestConfigurationService({
			window: windowConfiguration,
			[LayoutSettings.ACTIVITY_BAR_LOCATION]: activityBarLocation,
			'workbench.sideBar.location': sideBarLocation,
		});
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkbenchLayoutService, new TestFloatingPanelsLayoutService());
		stubMenubarServices(instantiationService);
		instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
			override readonly onDidChangeContainerLocation = Event.None;
			override readonly onDidChangeViewContainers = Event.None;
			override getViewContainersByLocation() { return []; }
		});
		instantiationService.stub(IActivityService, new class extends mock<IActivityService>() {
			override readonly onDidChangeActivity = Event.None;
			override getViewContainerActivities() { return []; }
		});

		const bar = disposables.add(instantiationService.createInstance(ActivityBarCompositeBar, ViewContainerLocation.Sidebar, activityBarOptions, Parts.ACTIVITYBAR_PART, new StubPaneCompositePart(), undefined));
		const parent = document.createElement('div');
		fixture.appendChild(parent);
		bar.create(parent);

		let focusCount = 0;
		(bar as unknown as { focus(): void }).focus = () => { focusCount++; };

		const setLocation = (location: string) => {
			configurationService.setUserConfiguration(LayoutSettings.ACTIVITY_BAR_LOCATION, location);
			fireConfigChange(configurationService, LayoutSettings.ACTIVITY_BAR_LOCATION);
		};
		const setWindowSetting = (name: string, value: string) => {
			windowConfiguration[name] = value;
			fireConfigChange(configurationService, `window.${name}`);
		};
		const setVisibility = (visibility: string) => setWindowSetting('menuBarVisibility', visibility);

		return {
			bar,
			parent,
			configurationService,
			setLocation,
			setVisibility,
			setWindowSetting,
			menubars: () => parent.querySelectorAll('.menubar').length,
			focusCount: () => focusCount,
		};
	}

	function pressKey(target: HTMLElement, key: string, keyCode: number): void {
		target.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true } as KeyboardEventInit));
	}

	test('activity bar owns the compact menu exactly when the titlebar does not, across location changes', function () {
		if (!compactSupported) {
			this.skip();
		}
		const harness = createActivityBarCompositeBar('compact', 'default');
		const observed: { location: string; activityBarMenubars: number; titlebarOwns: boolean }[] = [];
		const record = (location: string) => observed.push({ location, activityBarMenubars: harness.menubars(), titlebarOwns: isCompactMenuInTitlebar(harness.configurationService) });

		record('default');
		for (const location of ['top', 'bottom', 'default', 'top', 'default', 'hidden', 'default']) {
			harness.setLocation(location);
			record(location);
		}

		assert.deepStrictEqual(observed, [
			{ location: 'default', activityBarMenubars: 1, titlebarOwns: false },
			{ location: 'top', activityBarMenubars: 0, titlebarOwns: true },
			{ location: 'bottom', activityBarMenubars: 0, titlebarOwns: true },
			{ location: 'default', activityBarMenubars: 1, titlebarOwns: false },
			{ location: 'top', activityBarMenubars: 0, titlebarOwns: true },
			{ location: 'default', activityBarMenubars: 1, titlebarOwns: false },
			{ location: 'hidden', activityBarMenubars: 0, titlebarOwns: true },
			{ location: 'default', activityBarMenubars: 1, titlebarOwns: false },
		]);
	});

	for (const location of ['top', 'hidden']) {
		test(`activity bar takes the compact menu when the custom title bar is hidden and releases it when shown, with the activity bar ${location}`, function () {
			const windowConfig = {
				titleBarStyle: 'native',
				menuStyle: 'custom',
				customTitleBarVisibility: 'auto',
			};
			const precondition = new TestConfigurationService({ window: { menuBarVisibility: 'compact', ...windowConfig } });
			if (isWeb || isMacintosh) {
				this.skip();
			}
			assert.deepStrictEqual({ nativeTitlebar: hasNativeTitlebar(precondition), nativeMenu: hasNativeMenu(precondition), menuBarVisibility: getMenuBarVisibility(precondition) }, { nativeTitlebar: true, nativeMenu: false, menuBarVisibility: 'compact' });
			const harness = createActivityBarCompositeBar('compact', location, 'left', windowConfig);
			const observed: { step: string; activityBarMenubars: number; titlebarOwns: boolean }[] = [];
			const record = (step: string) => observed.push({ step, activityBarMenubars: harness.menubars(), titlebarOwns: isCompactMenuInTitlebar(harness.configurationService) });

			try {
				record('initial');
				harness.setWindowSetting('customTitleBarVisibility', 'never');
				record('hidden');
				harness.setWindowSetting('customTitleBarVisibility', 'auto');
				record('shown');
				harness.setWindowSetting('customTitleBarVisibility', 'never');
				record('hiddenAgain');
				harness.setWindowSetting('customTitleBarVisibility', 'windowed');
				record('windowed');
				setFullscreen(true, mainWindow);
				record('fullscreen');
				setFullscreen(false, mainWindow);
				record('exitFullscreen');
				setFullscreen(true, mainWindow);
				record('fullscreenAgain');
				setFullscreen(false, mainWindow);
				record('exitFullscreenAgain');
			} finally {
				setFullscreen(false, mainWindow);
			}

			const titlebar = { activityBarMenubars: 0, titlebarOwns: true };
			const activityBar = { activityBarMenubars: 1, titlebarOwns: false };
			assert.deepStrictEqual(observed, [
				{ step: 'initial', ...titlebar },
				{ step: 'hidden', ...activityBar },
				{ step: 'shown', ...titlebar },
				{ step: 'hiddenAgain', ...activityBar },
				{ step: 'windowed', ...titlebar },
				{ step: 'fullscreen', ...activityBar },
				{ step: 'exitFullscreen', ...titlebar },
				{ step: 'fullscreenAgain', ...activityBar },
				{ step: 'exitFullscreenAgain', ...titlebar },
			]);
		});
	}

	for (const location of ['top', 'bottom', 'hidden']) {
		test(`activity bar does not install the compact menu when created with the activity bar location ${location}`, function () {
			if (!compactSupported) {
				this.skip();
			}
			const harness = createActivityBarCompositeBar('compact', location);
			const atCreation = harness.menubars();
			harness.setLocation('default');
			const afterMovingToSide = harness.menubars();

			assert.deepStrictEqual({ atCreation, afterMovingToSide }, { atCreation: 0, afterMovingToSide: 1 });
		});
	}

	test('activity bar does not install the compact menu for non-compact menu bar visibility', function () {
		if (!compactSupported) {
			this.skip();
		}
		const classic = createActivityBarCompositeBar('classic', 'default');
		const toggle = createActivityBarCompositeBar('toggle', 'default');
		const compact = createActivityBarCompositeBar('compact', 'default');
		const compactBefore = compact.menubars();
		compact.setVisibility('classic');
		const compactAfterClassic = compact.menubars();
		compact.setVisibility('compact');
		const compactAfterCompact = compact.menubars();

		assert.deepStrictEqual(
			{ classic: classic.menubars(), toggle: toggle.menubars(), compactBefore, compactAfterClassic, compactAfterCompact },
			{ classic: 0, toggle: 0, compactBefore: 1, compactAfterClassic: 0, compactAfterCompact: 1 }
		);
	});

	test('compact menu keyboard navigation works after reinstall and is removed with the menu', function () {
		if (!compactSupported) {
			this.skip();
		}
		const harness = createActivityBarCompositeBar('compact', 'default');
		const firstContainer = harness.parent.querySelector<HTMLElement>('.menubar')!;

		harness.setLocation('top');
		pressKey(firstContainer, 'ArrowDown', 40);
		const focusAfterUninstall = harness.focusCount();

		harness.setLocation('default');
		const reinstalled = harness.parent.querySelector<HTMLElement>('.menubar')!;
		pressKey(reinstalled, 'ArrowDown', 40);
		pressKey(reinstalled, 'ArrowRight', 39);
		pressKey(reinstalled, 'ArrowUp', 38);

		assert.deepStrictEqual(
			{
				firstContainerDetached: !firstContainer.isConnected,
				focusAfterUninstall,
				reinstalledIsNewElement: reinstalled !== firstContainer,
				reinstalledIsFirstChild: reinstalled.parentElement?.firstElementChild === reinstalled,
				focusAfterReinstall: harness.focusCount(),
			},
			{
				firstContainerDetached: true,
				focusAfterUninstall: 0,
				reinstalledIsNewElement: true,
				reinstalledIsFirstChild: true,
				focusAfterReinstall: 2,
			}
		);
	});

	test('disposing the activity bar removes the compact menu control', function () {
		if (!compactSupported) {
			this.skip();
		}
		const harness = createActivityBarCompositeBar('compact', 'default');
		const before = harness.menubars();
		const container = harness.parent.querySelector<HTMLElement>('.menubar')!;
		harness.bar.dispose();
		pressKey(container, 'ArrowDown', 40);

		assert.deepStrictEqual({ before, focusAfterDispose: harness.focusCount() }, { before: 1, focusAfterDispose: 0 });
	});

	test('compact menu opens away from the sidebar edge', function () {
		if (!compactSupported) {
			this.skip();
		}
		const openMenu = (sideBarLocation: string) => {
			const harness = createActivityBarCompositeBar('compact', 'default', sideBarLocation);
			const button = harness.parent.querySelector<HTMLElement>('.menubar .menubar-menu-button')!;
			button.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
			const holder = harness.parent.querySelector<HTMLElement>('.menubar-menu-items-holder');
			const result = { opened: !!holder, opensLeftward: holder?.style.left === 'auto' };
			harness.bar.dispose();
			return result;
		};

		assert.deepStrictEqual(
			{ left: openMenu('left'), right: openMenu('right') },
			{ left: { opened: true, opensLeftward: false }, right: { opened: true, opensLeftward: true } }
		);
	});

	// --- pinned view containers -------------------------------------------------

	interface IStoredPinnedViewContainer {
		readonly id: string;
		readonly pinned: boolean;
		readonly visible: boolean;
	}

	function createViewContainer(id: string): ViewContainer {
		return { id, title: { value: id, original: id }, ctorDescriptor: new SyncDescriptor(ViewPaneContainer) };
	}

	/**
	 * Creates a bar for the view containers of the side bar while extensions are not registered yet, unless `extensionsRegistered`
	 * says otherwise. The given view containers are in the side bar unless the given locations say otherwise.
	 */
	function createPaneCompositeBar(pinned: IStoredPinnedViewContainer[], viewContainers: ViewContainer[], viewContainerLocations: Record<string, ViewContainerLocation> = {}, extensionsRegistered = false) {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IExtensionService, new class extends TestExtensionService {
			override whenInstalledExtensionsRegistered(): Promise<boolean> { return extensionsRegistered ? Promise.resolve(true) : new Promise(() => { }); }
		}());
		// The view containers whose actions the bar created, as creating an activity action gets the activities of its view container
		const viewContainersWithActions: string[] = [];
		instantiationService.stub(IActivityService, new class extends mock<IActivityService>() {
			override readonly onDidChangeActivity = Event.None;
			override getViewContainerActivities(viewContainerId: string) {
				viewContainersWithActions.push(viewContainerId);
				return [];
			}
		});
		const activeViewContainers = new Set<string>();
		instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
			override isViewContainerActive(id: string) { return activeViewContainers.has(id); }
		});
		const onDidChangeViewContainers = disposables.add(new Emitter<{ added: { container: ViewContainer; location: ViewContainerLocation }[]; removed: { container: ViewContainer; location: ViewContainerLocation }[] }>());
		const locations = new Map(Object.entries(viewContainerLocations));
		const getLocation = (viewContainer: ViewContainer) => locations.get(viewContainer.id) ?? ViewContainerLocation.Sidebar;
		const onDidChangeContainerLocation = disposables.add(new Emitter<{ viewContainer: ViewContainer; from: ViewContainerLocation; to: ViewContainerLocation }>());
		class TestViewContainerModel extends mock<IViewContainerModel>() {
			readonly onDidChangeContainerInfoEmitter = disposables.add(new Emitter<{ title?: boolean }>());
			override readonly onDidChangeContainerInfo = this.onDidChangeContainerInfoEmitter.event;
			override readonly allViewDescriptors = [];
			override readonly activeViewDescriptors = [];
			readonly onDidChangeActiveViewDescriptorsEmitter = disposables.add(new Emitter<{ added: []; removed: [] }>());
			override readonly onDidChangeActiveViewDescriptors = this.onDidChangeActiveViewDescriptorsEmitter.event;
			override title: string;
			constructor(override readonly viewContainer: ViewContainer) {
				super();
				this.title = viewContainer.title.value;
			}
		}
		const viewContainerModels = new Map<string, TestViewContainerModel>();
		const getViewContainerModel = (viewContainer: ViewContainer) => {
			let model = viewContainerModels.get(viewContainer.id);
			if (!model) {
				model = new TestViewContainerModel(viewContainer);
				viewContainerModels.set(viewContainer.id, model);
			}
			return model;
		};
		instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
			override readonly onDidChangeContainerLocation = onDidChangeContainerLocation.event;
			override readonly onDidChangeViewContainers = onDidChangeViewContainers.event;
			override getViewContainersByLocation(location: ViewContainerLocation) { return viewContainers.filter(viewContainer => getLocation(viewContainer) === location); }
			override getViewContainerById(id: string) { return viewContainers.find(viewContainer => viewContainer.id === id) ?? null; }
			override getViewContainerLocation(viewContainer: ViewContainer) { return getLocation(viewContainer); }
			override getViewContainerBadgeEnablementState() { return true; }
			override getViewContainerModel(viewContainer: ViewContainer) { return getViewContainerModel(viewContainer); }
			override getDefaultViewContainer(location: ViewContainerLocation) { return viewContainers.find(viewContainer => getLocation(viewContainer) === location); }
		});
		const storageService = instantiationService.get(IStorageService);
		const storePinned = (entries: IStoredPinnedViewContainer[]) => storageService.store(ActivitybarPart.pinnedViewContainersKey, JSON.stringify(entries), StorageScope.PROFILE, StorageTarget.USER);
		storePinned(pinned);

		return {
			viewContainersWithActions,
			createBar: (options = activityBarOptions, paneCompositePart = new StubPaneCompositePart()) => disposables.add(instantiationService.createInstance(PaneCompositeBar, ViewContainerLocation.Sidebar, options, Parts.ACTIVITYBAR_PART, paneCompositePart)),
			renderBar: (bar: PaneCompositeBar, width: number, height: number) => {
				const parent = document.createElement('div');
				fixture.appendChild(parent);
				bar.create(parent);
				bar.layout(width, height);
				return parent;
			},
			storageService,
			storePinned,
			getStoredPinned: () => JSON.parse(storageService.get(ActivitybarPart.pinnedViewContainersKey, StorageScope.PROFILE, '[]')),
			// What a bar knows about view containers whose extensions are not registered yet
			storePlaceholders: (placeholders: { id: string; name: string; views: { when?: string }[] }[]) => storageService.store(ActivitybarPart.placeholderViewContainersKey, JSON.stringify(placeholders), StorageScope.PROFILE, StorageTarget.MACHINE),
			renameViewContainer: (viewContainer: ViewContainer, title: string) => {
				const model = getViewContainerModel(viewContainer);
				model.title = title;
				model.onDidChangeContainerInfoEmitter.fire({ title: true });
			},
			// An extension registers a view container
			registerViewContainer: (viewContainer: ViewContainer) => {
				viewContainers.push(viewContainer);
				onDidChangeViewContainers.fire({ added: [{ container: viewContainer, location: getLocation(viewContainer) }], removed: [] });
			},
			// A view of an empty view container becomes active
			showViewContainer: (viewContainer: ViewContainer) => {
				activeViewContainers.add(viewContainer.id);
				getViewContainerModel(viewContainer).onDidChangeActiveViewDescriptorsEmitter.fire({ added: [], removed: [] });
			},
			moveViewContainer: (viewContainer: ViewContainer, to: ViewContainerLocation) => {
				const from = getLocation(viewContainer);
				locations.set(viewContainer.id, to);
				onDidChangeContainerLocation.fire({ viewContainer, from, to });
			}
		};
	}

	test('a bar follows changes of its pinned view containers before extensions are registered', () => {
		const { createBar, storePinned } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: true, visible: true }], [createViewContainer('explorer'), createViewContainer('search')]);
		const bar = createBar();

		// Another window changes the pinned view containers while this window starts
		storePinned([{ id: 'search', pinned: true, visible: true }, { id: 'explorer', pinned: false, visible: true }]);

		assert.deepStrictEqual(bar.getPinnedPaneCompositeIds(), ['search']);
	});

	test('a bar keeps showing the view container of an extension when the pinned view containers change before extensions are registered', () => {
		const { createBar, storePinned, storePlaceholders } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'extension', pinned: true, visible: true }], [createViewContainer('explorer')]);
		storePlaceholders([{ id: 'extension', name: 'Extension', views: [{}] }]);
		const bar = createBar();

		// Another window reorders the pinned view containers while this window starts
		storePinned([{ id: 'extension', pinned: true, visible: true }, { id: 'explorer', pinned: true, visible: true }]);

		assert.deepStrictEqual(bar.getPaneCompositeIds(), ['extension', 'explorer']);
	});

	test('a rendered bar overflows when another window adds the view container of an extension before extensions are registered', () => {
		const { createBar, storePinned, storePlaceholders } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: true, visible: true }], [createViewContainer('explorer'), createViewContainer('search')]);
		const bar = createBar();
		const parent = document.createElement('div');
		fixture.appendChild(parent);
		bar.create(parent);
		bar.layout(48, 100);

		// Another window installs an extension with a view container. Storage applies the placeholders before it reports the pinned view containers
		storePlaceholders([{ id: 'explorer', name: 'explorer', views: [] }, { id: 'search', name: 'search', views: [] }, { id: 'extension', name: 'Extension', views: [{}] }]);
		storePinned([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: true, visible: true }, { id: 'extension', pinned: true, visible: true }]);

		// Three items of 48px do not fit into 100px: the first item and the overflow action are shown
		assert.deepStrictEqual({ visible: bar.getPaneCompositeIds(), renderedItems: parent.querySelectorAll('.composite-bar .action-item').length }, { visible: ['explorer', 'search', 'extension'], renderedItems: 2 });
	});

	// Like the panel, which measures its items
	const measuringBarOptions: IPaneCompositeBarOptions = { ...activityBarOptions, orientation: ActionsOrientation.HORIZONTAL, compositeSize: 0, icon: false, overflowActionSize: 20, recomputeSizes: true };

	test('a hidden bar measures the view container of an extension that another window added once it is shown again', () => {
		const { createBar, storePinned, storePlaceholders } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: true, visible: true }], [createViewContainer('explorer'), createViewContainer('search')]);
		const bar = createBar(measuringBarOptions);
		const parent = document.createElement('div');
		fixture.appendChild(parent);
		bar.create(parent);
		bar.layout(100000, 35);
		const [explorerWidth, searchWidth] = Array.from(parent.querySelectorAll('.composite-bar .action-item'), item => item.clientWidth);

		// The part is hidden, and keeps the dimension of its bar. Then another window installs an extension with a view container
		parent.style.display = 'none';
		storePlaceholders([{ id: 'explorer', name: 'explorer', views: [] }, { id: 'search', name: 'search', views: [] }, { id: 'extension', name: 'Extension', views: [{}] }]);
		storePinned([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: true, visible: true }, { id: 'extension', pinned: true, visible: true }]);

		// Shown again with room for the two items shown before: the view container of the extension overflows
		parent.style.display = '';
		bar.layout(explorerWidth + searchWidth, 35);

		assert.deepStrictEqual({ visible: bar.getPaneCompositeIds(), renderedItems: parent.querySelectorAll('.composite-bar .action-item').length }, { visible: ['explorer', 'search', 'extension'], renderedItems: 2 });
	});

	test('a hidden bar measures a view container again once it is shown, after its title changed', () => {
		const search = createViewContainer('search');
		const { createBar, renameViewContainer } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: true, visible: true }], [createViewContainer('explorer'), search]);
		const bar = createBar(measuringBarOptions);
		const parent = document.createElement('div');
		// Like the workbench styles, which the tests do not load, each item is as wide as its label
		parent.classList.add('label-sized-items');
		parent.appendChild(document.createElement('style')).textContent = '.label-sized-items .actions-container { display: flex; }';
		fixture.appendChild(parent);
		bar.create(parent);
		bar.layout(100000, 35);
		const [explorerWidth, searchWidth] = Array.from(parent.querySelectorAll('.composite-bar .action-item'), item => item.clientWidth);

		// The part is hidden, and keeps the dimension of its bar. Then the title of a view container gets longer
		parent.style.display = 'none';
		renameViewContainer(search, 'search with a much longer title');

		// Shown again with room for the two items shown before: the view container with the longer title overflows
		parent.style.display = '';
		bar.layout(explorerWidth + searchWidth, 35);

		assert.deepStrictEqual(Array.from(parent.querySelectorAll('.composite-bar .action-item'), item => item.textContent), ['explorer', '']);
	});

	test('a bar that a view container moves to keeps the pinned view containers that another window saved with the move', () => {
		const viewContainer = createViewContainer('test');
		const { createBar, storageService, storePinned, getStoredPinned, moveViewContainer } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: true, visible: true }], [viewContainer], { test: ViewContainerLocation.Panel });

		// Storage applies all changes of another window before it reports them, so the view container
		// can move here before the bar learns about the pinned view containers saved with the move
		let moved = false;
		disposables.add(storageService.onDidChangeValue(StorageScope.PROFILE, ActivitybarPart.pinnedViewContainersKey, disposables)(() => {
			if (!moved) {
				moved = true;
				moveViewContainer(viewContainer, ViewContainerLocation.Sidebar);
			}
		}));
		createBar();
		storePinned([{ id: 'search', pinned: true, visible: true }, { id: 'explorer', pinned: false, visible: true }]);

		assert.deepStrictEqual(getStoredPinned(), [
			{ id: 'search', pinned: true, visible: true },
			{ id: 'explorer', pinned: false, visible: true },
			{ id: 'test', pinned: true, visible: false }
		]);
	});

	for (const empty of [false, true]) {
		test(`a bar that ${empty ? 'an empty' : 'a'} view container moves to after extensions are registered ${empty ? 'hides' : 'shows'} it, also when it learns about the pinned view containers saved with the move only later`, async () => {
			const viewContainer = { ...createViewContainer('test'), hideIfEmpty: empty };
			const { createBar, storageService, storePinned, moveViewContainer } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }], [createViewContainer('explorer'), viewContainer], { test: ViewContainerLocation.Panel }, true);

			// Another window moves the view container here. Storage applies all its changes before it reports them, so the view container
			// moves here before the bar learns about the pinned view containers saved with the move. What the other window saved about
			// whether the bar shows the view container is not what this window shows, as a window keeps what was saved before
			let moved = false;
			disposables.add(storageService.onDidChangeValue(StorageScope.PROFILE, ActivitybarPart.pinnedViewContainersKey, disposables)(() => {
				if (!moved) {
					moved = true;
					moveViewContainer(viewContainer, ViewContainerLocation.Sidebar);
				}
			}));
			const bar = createBar();
			await timeout(0);
			storePinned([{ id: 'explorer', pinned: true, visible: true }, { id: 'test', pinned: true, visible: empty }]);

			assert.deepStrictEqual(bar.getPaneCompositeIds(), empty ? ['explorer'] : ['explorer', 'test']);
		});
	}

	test('a bar follows the pinned view containers of the window while it has its own, and not those of the profile, until it shares those of the profile again', () => {
		const { createBar, storageService, storePinned } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: true, visible: true }], [createViewContainer('explorer'), createViewContainer('search')]);
		const bar = createBar();

		setWindowPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, [{ id: 'search', pinned: true }, { id: 'explorer', pinned: false }]);
		const own = bar.getPinnedPaneCompositeIds();

		// Another window of the profile unpins a view container
		storePinned([{ id: 'explorer', pinned: true, visible: true }, { id: 'search', pinned: false, visible: true }]);
		const profileChanged = bar.getPinnedPaneCompositeIds();

		setWindowPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, undefined);

		assert.deepStrictEqual({ own, profileChanged, shared: bar.getPinnedPaneCompositeIds() }, { own: ['search'], profileChanged: ['search'], shared: ['explorer'] });
	});

	test('a bar saves the pinned view containers of the window while it has its own, and leaves those of the profile', async () => {
		const { createBar, storageService, getStoredPinned } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }], [createViewContainer('explorer'), createViewContainer('search')], {}, true);
		setWindowPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, [{ id: 'explorer', pinned: false }]);

		// Once extensions are registered, the bar saves the view container that it pinned as it is new
		createBar();
		await timeout(0);

		assert.deepStrictEqual({ window: getPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey), profile: getStoredPinned() }, {
			window: [{ id: 'explorer', pinned: false }, { id: 'search', pinned: true }],
			profile: [{ id: 'explorer', pinned: true, visible: true }],
		});
	});

	test('a bar stores the registered view containers that it adds to the pinned view containers that the window gets, and not to those of the profile', async () => {
		const { createBar, storageService, storePinned, getStoredPinned } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'extension', pinned: true, visible: true }], [createViewContainer('explorer'), createViewContainer('extension')], {}, true);
		createBar();
		await timeout(0);

		// The window gets pinned view containers without a registered view container, such as those of a layout created where it was not
		setWindowPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, [{ id: 'explorer', pinned: false }]);
		const window = getPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey);

		// Another window of the profile that does not have the view container stores those of the profile, which the window shares again
		storePinned([{ id: 'explorer', pinned: true, visible: true }]);
		setWindowPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, undefined);

		assert.deepStrictEqual({ window, profile: getStoredPinned() }, {
			window: [{ id: 'explorer', pinned: false }, { id: 'extension', pinned: true }],
			profile: [{ id: 'explorer', pinned: true, visible: true }],
		});
	});

	test('a bar stores the registered view containers that it adds to the pinned view containers that the window gets, also when they are those of the profile that another window stored without them', async () => {
		const { createBar, storageService, storePinned } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'extension', pinned: true, visible: true }], [createViewContainer('explorer'), createViewContainer('extension')], {}, true);
		createBar();
		await timeout(0);

		// Another window of the profile that does not have the view container stores those of the profile without it, which the bar shows with it
		storePinned([{ id: 'explorer', pinned: true, visible: true }]);

		// The window gets its own pinned view containers, as those of the profile, as a named layout is created
		setWindowPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, getPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey));

		assert.deepStrictEqual(getPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey), [{ id: 'explorer', pinned: true }, { id: 'extension', pinned: true }]);
	});

	test('a bar does not create actions for a view container that it hides because it is empty', () => {
		const empty = { ...createViewContainer('empty'), hideIfEmpty: true };
		const { createBar, renderBar, renameViewContainer, viewContainersWithActions } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }, { id: 'empty', pinned: true, visible: true }], [createViewContainer('explorer'), empty]);

		const bar = createBar();
		renderBar(bar, 48, 1000);
		const afterCreate = viewContainersWithActions.splice(0);

		// The title of the hidden view container changes
		renameViewContainer(empty, 'empty with another title');

		assert.deepStrictEqual({ visible: bar.getPaneCompositeIds(), afterCreate, afterRename: viewContainersWithActions }, { visible: ['explorer'], afterCreate: ['explorer'], afterRename: [] });
	});

	for (const [barName, getOptions, width, height] of [['a bar of fixed size items', () => activityBarOptions, 48, 1000], ['a bar that measures its items', () => measuringBarOptions, 100000, 35]] as const) {
		for (const cached of [false, true]) {
			test(`${barName} does not create actions for a view container ${cached ? 'that it knows' : 'that is new'} that an extension registers once it is rendered, and the view container is hidden because it is empty`, () => {
				const late = { ...createViewContainer('late'), hideIfEmpty: true };
				const pinned = [{ id: 'explorer', pinned: true, visible: true }, ...(cached ? [{ id: 'late', pinned: true, visible: true }] : [])];
				const { createBar, renderBar, registerViewContainer, renameViewContainer, showViewContainer, getStoredPinned, viewContainersWithActions } = createPaneCompositeBar(pinned, [createViewContainer('explorer')]);
				const bar = createBar(getOptions());
				renderBar(bar, width, height);
				viewContainersWithActions.splice(0);

				registerViewContainer(late);
				const afterRegister = { visible: bar.getPaneCompositeIds(), actions: viewContainersWithActions.splice(0) };

				// Its title changes while it is hidden, then a view of it becomes active
				renameViewContainer(late, 'late with another title');
				showViewContainer(late);
				const afterShow = { visible: bar.getPaneCompositeIds(), pinned: bar.getPinnedPaneCompositeIds(), actions: viewContainersWithActions.splice(0) };

				assert.deepStrictEqual({
					afterRegister,
					afterShow,
					label: bar.getContextMenuActions().filter(({ id }) => id === 'late').map(({ label }) => label),
					stored: getStoredPinned().filter(({ id }: IStoredPinnedViewContainer) => id === 'late').map(({ pinned }: IStoredPinnedViewContainer) => pinned),
				}, {
					afterRegister: { visible: ['explorer'], actions: [] },
					afterShow: { visible: ['explorer', 'late'], pinned: ['explorer', 'late'], actions: ['late'] },
					label: ['late with another title'],
					stored: [true],
				});
			});
		}
	}

	test('a bar does not create actions for a view container that an extension registers after extensions are registered, and keeps it stored', async () => {
		const { createBar, renderBar, registerViewContainer, getStoredPinned, viewContainersWithActions } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }], [createViewContainer('explorer')], {}, true);
		const bar = createBar();
		await timeout(0);
		renderBar(bar, 48, 1000);
		viewContainersWithActions.splice(0);

		registerViewContainer({ ...createViewContainer('late'), hideIfEmpty: true });

		assert.deepStrictEqual({ visible: bar.getPaneCompositeIds(), actions: viewContainersWithActions, stored: getStoredPinned().map(({ id }: IStoredPinnedViewContainer) => id) }, { visible: ['explorer'], actions: [], stored: ['explorer', 'late'] });
	});

	test('a bar hides the active view container that an extension registers when it is empty, and opens the default view container', () => {
		const { createBar, renderBar, registerViewContainer } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }], [createViewContainer('explorer')]);
		const paneCompositePart = new StubPaneCompositePart('late');
		const bar = createBar(activityBarOptions, paneCompositePart);
		const parent = renderBar(bar, 48, 1000);

		registerViewContainer({ ...createViewContainer('late'), hideIfEmpty: true });

		assert.deepStrictEqual({ visible: bar.getPaneCompositeIds(), renderedItems: parent.querySelectorAll('.composite-bar .action-item').length, opened: paneCompositePart.opened }, { visible: ['explorer'], renderedItems: 1, opened: ['explorer'] });
	});

	test('the pinned view containers of the bars that store them under a key change as those of the window or those of the profile change', () => {
		const { storageService, storePinned } = createPaneCompositeBar([{ id: 'explorer', pinned: true, visible: true }], [createViewContainer('explorer')]);
		let changes = 0;
		disposables.add(onDidChangePinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, disposables)(() => changes++));

		setWindowPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, [{ id: 'explorer', pinned: false }]);
		storePinned([{ id: 'explorer', pinned: false, visible: true }]);
		setWindowPinnedViewContainers(storageService, ActivitybarPart.pinnedViewContainersKey, undefined);

		assert.strictEqual(changes, 3);
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
