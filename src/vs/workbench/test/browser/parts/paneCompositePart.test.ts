/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { $, append } from '../../../../base/browser/dom.js';
import { ActionsOrientation } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ActionRunner, Separator, toAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { assertReturnsDefined } from '../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { timeout } from '../../../../base/common/async.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { IViewContainerModel, IViewDescriptor, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { IComposite } from '../../../common/composite.js';
import { Composite } from '../../../browser/composite.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { PanelPart } from '../../../browser/parts/panel/panelPart.js';
import { COMPACT_CONNECTED_EDITOR_TABS_CLASS } from '../../../browser/parts/editor/editor.js';
import { CompositeBar } from '../../../browser/parts/compositeBar.js';
import { CompositeBarAction } from '../../../browser/parts/compositeBarActions.js';
import { IWorkbenchLayoutService, LayoutSettings, Parts, Position } from '../../../services/layout/browser/layoutService.js';
import { IActivityService } from '../../../services/activity/common/activity.js';
import { ActivityService } from '../../../services/activity/browser/activityService.js';
import { PaneComposite, PaneCompositeDescriptor, PaneCompositeRegistry, Extensions as PaneCompositeExtensions } from '../../../browser/panecomposite.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { TestLayoutService, workbenchInstantiationService } from '../workbenchTestServices.js';

class TestPaneCompositeLayoutService extends TestLayoutService {

	floatingPanelsEnabled = false;
	modernUICompact = false;
	panelPosition = Position.BOTTOM;

	private readonly visibleParts = new Set<Parts>([
		Parts.EDITOR_PART,
		Parts.PANEL_PART,
		Parts.STATUSBAR_PART,
	]);

	constructor(private readonly container: HTMLElement) {
		super();
		this.mainContainer = container;
		this.activeContainer = container;
		this.containers = [container];
	}

	override isFloatingPanelsEnabled(): boolean { return this.floatingPanelsEnabled; }
	override isModernUICompact(): boolean { return this.modernUICompact; }
	override getPanelPosition(): Position { return this.panelPosition; }
	override isVisible(part: Parts): boolean { return this.visibleParts.has(part); }
	override getContainer(): HTMLElement { return this.container; }

	setPanelVisible(visible: boolean): void {
		if (visible) {
			this.visibleParts.add(Parts.PANEL_PART);
		} else {
			this.visibleParts.delete(Parts.PANEL_PART);
		}
	}
}

class TestViewDescriptorService extends mock<IViewDescriptorService>() {
	override readonly onDidChangeViewContainers = Event.None;
	override readonly onDidChangeContainerLocation = Event.None;

	override canMoveViews(): boolean {
		return false;
	}

	override getDefaultViewContainer(_location: ViewContainerLocation): ViewContainer | undefined {
		return undefined;
	}

	override getViewContainersByLocation(_location: ViewContainerLocation): ViewContainer[] {
		return [];
	}

	override getViewContainerById() {
		return null;
	}

	override getViewContainerBadgeEnablementState(): boolean {
		return true;
	}
}

class TestPanelPart extends PanelPart {

	floatingBorderWidth = 1;

	protected override getFloatingBorderWidth(): number {
		return this.floatingBorderWidth;
	}

	get floatingContentDimension() {
		return assertReturnsDefined(this.contentDimension);
	}

	get contentAreaSizeForTesting(): string {
		const contentArea = assertReturnsDefined(this.contentArea);
		return `${contentArea.style.width} ${contentArea.style.height}`;
	}

	setHeaderAreaForTesting(): void {
		this.setHeaderArea($('.composite-bar-container'));
	}

	updateTitleForTesting(id: string, title: string): void {
		this.titleLabel!.updateTitle(id, title);
	}

	showCompositeForTesting(composite: Composite): void {
		this.showComposite(composite);
	}

	hideActiveCompositeForTesting(): void {
		this.hideActiveComposite();
	}
}

suite('Pane composite part layout', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	test('remeasures pane tabs after appearance changes and cancels pending measurements on disposal', async () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => root.remove()));
		const container = append(root, $('.part.panel'));
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkbenchLayoutService, new TestPaneCompositeLayoutService(root));
		instantiationService.stub(IViewDescriptorService, new TestViewDescriptorService());
		instantiationService.stub(IConfigurationService, configurationService);
		const part = store.add(instantiationService.createInstance(TestPanelPart));
		part.create(container);
		part.layout(300, 200, 0, 0);
		await timeout(0);

		const measuredStates: boolean[] = [];
		sinon.stub(CompositeBar.prototype, 'recomputeSizes').callsFake(() => {
			measuredStates.push(root.classList.contains('modern-ui-connected-editor-tabs'));
		});
		const changeConfiguration = (key: string) => configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(setting: string): boolean {
				return setting === key;
			}
		});

		changeConfiguration(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE);
		assert.deepStrictEqual(measuredStates, []);
		root.classList.add('modern-ui-connected-editor-tabs');
		await timeout(0);
		changeConfiguration('workbench.panel.showLabels');
		await timeout(0);
		changeConfiguration(LayoutSettings.MODERN_UI);
		changeConfiguration(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE);
		root.classList.remove('modern-ui-connected-editor-tabs');
		await timeout(0);
		changeConfiguration(LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE);
		part.dispose();
		await timeout(0);
		assert.deepStrictEqual(measuredStates, [true, false]);
	});

	test('remeasures changed hidden tabs on reopening before applying narrow overflow', async () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench.test-pane-appearance'));
		store.add(toDisposable(() => root.remove()));
		const style = append(root, $('style'));
		style.textContent = `
			.test-pane-appearance .composite-bar .action-item { box-sizing: border-box; width: 80px; flex-shrink: 0; }
			.test-pane-appearance.wider-tabs .composite-bar .action-item { width: 100px; }
		`;
		const container = append(root, $('.part.panel'));
		const layoutService = new TestPaneCompositeLayoutService(root);
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkbenchLayoutService, layoutService);
		instantiationService.stub(IViewDescriptorService, new TestViewDescriptorService());
		instantiationService.stub(IConfigurationService, configurationService);
		const actions = ['First', 'Second', 'Third'].map(label => store.add(new CompositeBarAction({ id: label, name: label })));
		const getAction = (id: string) => assertReturnsDefined(actions.find(action => action.id === id));
		const compositeBar = store.add(instantiationService.createInstance(CompositeBar, actions.map(action => ({
			id: action.id, name: action.label, pinned: true, visible: true,
		})), {
			icon: false,
			orientation: ActionsOrientation.HORIZONTAL,
			colors: () => ({}),
			compositeSize: 0,
			overflowActionSize: 44,
			dndHandler: { drop() { }, onDragOver: () => true, onDragEnter: () => true },
			activityHoverOptions: { position: () => HoverPosition.BELOW },
			getActivityAction: getAction,
			getCompositePinnedAction: id => toAction({ id, label: '', run: () => { } }),
			getCompositeBadgeAction: id => toAction({ id, label: '', run: () => { } }),
			getOnCompositeClickAction: getAction,
			fillExtraContextMenuActions: () => { },
			getContextMenuActionsForComposite: () => [],
			openComposite: async () => null,
			getDefaultCompositeId: () => undefined,
		}));
		instantiationService.stubInstance(CompositeBar, compositeBar);
		const part = store.add(instantiationService.createInstance(TestPanelPart));
		part.create(container);
		part.layout(400, 200, 0, 0);
		await timeout(0);
		const capture = () => ({
			tabs: Array.from(container.querySelectorAll<HTMLElement>('.composite-bar .action-item:not([aria-haspopup])')).map(item => ({
				label: item.textContent,
				width: item.getBoundingClientRect().width,
			})),
			overflow: container.querySelector('.composite-bar .action-item[aria-haspopup]') !== null,
		});
		const initial = capture();
		const recomputeSizes = sinon.spy(compositeBar, 'recomputeSizes');
		layoutService.setPanelVisible(false);
		container.style.display = 'none';
		root.classList.add('wider-tabs');
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(key: string): boolean {
				return key === LayoutSettings.MODERN_UI_EDITOR_TAB_STYLE;
			}
		});
		await timeout(0);
		const hiddenMeasurements = recomputeSizes.callCount;
		layoutService.setPanelVisible(true);
		container.style.display = '';
		part.layout(0, 0, 0, 0);
		const zeroSizeMeasurements = recomputeSizes.callCount;
		part.layout(300, 200, 0, 0);
		const reopenedNarrow = capture();
		part.layout(400, 200, 0, 0);
		const widened = capture();
		assert.deepStrictEqual({
			initial, reopenedNarrow, widened,
			measurements: { hidden: hiddenMeasurements, zeroSize: zeroSizeMeasurements, visible: recomputeSizes.callCount },
		}, {
			initial: { tabs: [{ label: 'First', width: 80 }, { label: 'Second', width: 80 }, { label: 'Third', width: 80 }], overflow: false },
			reopenedNarrow: { tabs: [{ label: 'First', width: 100 }, { label: 'Second', width: 100 }], overflow: true },
			widened: { tabs: [{ label: 'First', width: 100 }, { label: 'Second', width: 100 }, { label: 'Third', width: 100 }], overflow: false },
			measurements: { hidden: 0, zeroSize: 0, visible: 1 },
		});
	});

	test('preserves panel layout across classic and DPR 2.5 floating modes', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => root.remove()));
		const container = append(root, $('.part.panel'));
		const layoutService = new TestPaneCompositeLayoutService(root);
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkbenchLayoutService, layoutService);
		instantiationService.stub(IViewDescriptorService, new TestViewDescriptorService());

		const part = store.add(instantiationService.createInstance(TestPanelPart));
		part.create(container);
		const devicePixelRatio = 2.5;
		part.floatingBorderWidth = Math.floor(devicePixelRatio) / devicePixelRatio;

		const captureState = () => ({
			height: part.element.style.height,
			contentDimension: {
				width: part.floatingContentDimension.width,
				height: part.floatingContentDimension.height,
			},
			outerEdges: {
				left: part.element.classList.contains('floating-part-outer-left'),
				right: part.element.classList.contains('floating-part-outer-right'),
				top: part.element.classList.contains('floating-part-outer-top'),
				bottom: part.element.classList.contains('floating-part-outer-bottom'),
			},
		});

		layoutService.panelPosition = Position.TOP;
		part.layout(300, 200, 0, 0);
		const classicTop = captureState();

		layoutService.panelPosition = Position.RIGHT;
		part.layout(300, 200, 0, 0);
		const classicRight = captureState();

		layoutService.panelPosition = Position.BOTTOM;
		part.layout(300, 200, 0, 0);
		const classicBottom = captureState();

		layoutService.floatingPanelsEnabled = true;
		part.layout(300, 200, 0, 0);
		const floatingDefault = captureState();

		layoutService.modernUICompact = true;
		part.layout(300, 200, 0, 0);
		const floatingCompact = captureState();

		layoutService.floatingPanelsEnabled = false;
		part.layout(300, 200, 0, 0);
		const restoredClassic = captureState();

		assert.deepStrictEqual({
			classicTop,
			classicRight,
			classicBottom,
			floatingDefault,
			floatingCompact,
			restoredClassic,
		}, {
			classicTop: {
				height: '',
				contentDimension: { width: 300, height: 199 },
				outerEdges: { left: false, right: false, top: false, bottom: false },
			},
			classicRight: {
				height: '',
				contentDimension: { width: 299, height: 200 },
				outerEdges: { left: false, right: false, top: false, bottom: false },
			},
			classicBottom: {
				height: '',
				contentDimension: { width: 300, height: 200 },
				outerEdges: { left: false, right: false, top: false, bottom: false },
			},
			floatingDefault: {
				height: 'calc(100% - 8px)',
				contentDimension: { width: 290.4, height: 190.4 },
				outerEdges: { left: true, right: true, top: false, bottom: true },
			},
			floatingCompact: {
				height: '100%',
				contentDimension: { width: 298.4, height: 198.4 },
				outerEdges: { left: true, right: true, top: false, bottom: true },
			},
			restoredClassic: {
				height: '',
				contentDimension: { width: 300, height: 200 },
				outerEdges: { left: false, right: false, top: false, bottom: false },
			},
		});
	});

	function createCompactConnectedTabsTestPart(configureLayout: (layoutService: TestPaneCompositeLayoutService) => void) {
		const root = append(mainWindow.document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => root.remove()));
		const container = append(root, $('.part.panel'));
		const layoutService = new TestPaneCompositeLayoutService(root);
		configureLayout(layoutService);
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkbenchLayoutService, layoutService);
		instantiationService.stub(IViewDescriptorService, new TestViewDescriptorService());
		instantiationService.stub(IConfigurationService, configurationService);
		const part = store.add(instantiationService.createInstance(TestPanelPart));
		part.create(container);
		part.floatingBorderWidth = 0;

		// Toggles the compact connected editor tabs class like the Modern UI contribution does for the given setting change.
		const toggleCompactConnectedTabs = async (compact: boolean, changedSetting: string) => {
			root.classList.toggle(COMPACT_CONNECTED_EDITOR_TABS_CLASS, compact);
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(setting: string): boolean {
					return setting === changedSetting;
				}
			});
			await timeout(0);
		};

		return { part, toggleCompactConnectedTabs };
	}

	async function collectContentAreaSizes(part: TestPanelPart, toggleCompactConnectedTabs: (compact: boolean, changedSetting: string) => Promise<void>, changedSetting: string, toggles: boolean[]): Promise<string[]> {
		const sizes = [part.contentAreaSizeForTesting];
		for (const compact of toggles) {
			await toggleCompactConnectedTabs(compact, changedSetting);
			sizes.push(part.contentAreaSizeForTesting);
		}
		return sizes;
	}

	test('lines up the title with compact connected editor tabs once the editor tab height changes', async () => {
		const { part, toggleCompactConnectedTabs } = createCompactConnectedTabsTestPart(layoutService => {
			layoutService.floatingPanelsEnabled = true;
			layoutService.modernUICompact = true;
		});
		part.layout(300, 200, 0, 0);

		const sizes = await collectContentAreaSizes(part, toggleCompactConnectedTabs, 'window.density.editorTabHeight', [true, false]);

		assert.deepStrictEqual(sizes, ['300px 168px', '300px 172px', '300px 168px']);
	});

	test('lines up the title with compact connected editor tabs once Modern UI is toggled', async () => {
		const { part, toggleCompactConnectedTabs } = createCompactConnectedTabsTestPart(layoutService => {
			layoutService.floatingPanelsEnabled = true;
			layoutService.modernUICompact = true;
		});
		part.layout(300, 200, 0, 0);

		const sizes = await collectContentAreaSizes(part, toggleCompactConnectedTabs, LayoutSettings.MODERN_UI, [true, false]);

		assert.deepStrictEqual(sizes, ['300px 168px', '300px 172px', '300px 168px']);
	});

	test('relayouts a classic top or right panel from its grid allocation without subtracting its border again', async () => {
		const collectClassicPanelSizes = async (panelPosition: Position) => {
			const { part, toggleCompactConnectedTabs } = createCompactConnectedTabsTestPart(layoutService => layoutService.panelPosition = panelPosition);
			part.layout(300, 200, 0, 0);
			return collectContentAreaSizes(part, toggleCompactConnectedTabs, LayoutSettings.MODERN_UI, [true, false, true, false]);
		};

		const top = await collectClassicPanelSizes(Position.TOP);
		const right = await collectClassicPanelSizes(Position.RIGHT);

		assert.deepStrictEqual({ top, right }, {
			top: ['300px 164px', '300px 171px', '300px 164px', '300px 171px', '300px 164px'],
			right: ['299px 165px', '299px 172px', '299px 165px', '299px 172px', '299px 165px'],
		});
	});

	test('lines up a top Activity Bar header with compact connected editor tabs', async () => {
		const { part, toggleCompactConnectedTabs } = createCompactConnectedTabsTestPart(layoutService => {
			layoutService.floatingPanelsEnabled = true;
			layoutService.modernUICompact = true;
		});
		part.setHeaderAreaForTesting();
		part.layout(300, 200, 0, 0);

		const sizes = await collectContentAreaSizes(part, toggleCompactConnectedTabs, 'window.density.editorTabHeight', [true, false]);

		assert.deepStrictEqual(sizes, ['300px 136px', '300px 144px', '300px 136px']);
	});

	test('when the active composite is deregistered, opens a composite the user has not hidden, or hides the part', () => {
		class TestComposite extends PaneComposite {
			constructor() { super('test', null!, null!, null!, null!, null!, null!, null!); }
			override layout(): void { }
			override setBoundarySashes(): void { }
			protected override createViewPaneContainer() { return null!; }
		}
		class TestDeregisterPanelPart extends TestPanelPart {
			readonly opened: string[] = [];
			protected override openComposite(id: string): Composite | undefined {
				this.opened.push(id);
				return undefined;
			}
			protected override getActiveComposite(): IComposite | undefined {
				return new class extends mock<IComposite>() { override getId() { return 'test.moved'; } };
			}
		}
		const containers = ['test.default', 'test.other'].map(id => new class extends mock<ViewContainer>() { override readonly id = id; });
		const viewDescriptorService = new class extends TestViewDescriptorService {
			override getDefaultViewContainer() { return containers[0]; }
			override getViewContainersByLocation() { return containers; }
			override getViewContainerModel() { return new class extends mock<IViewContainerModel>() { override readonly activeViewDescriptors = [new class extends mock<IViewDescriptor>() { }]; }; }
		};
		const root = append(mainWindow.document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => root.remove()));
		const layoutService = new TestPaneCompositeLayoutService(root);
		const hiddenParts: Parts[] = [];
		sinon.stub(layoutService, 'setPartHidden').callsFake(async (hidden, part) => { if (hidden) { hiddenParts.push(part); } });
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkbenchLayoutService, layoutService);
		instantiationService.stub(IViewDescriptorService, viewDescriptorService);
		const part = store.add(instantiationService.createInstance(TestDeregisterPanelPart));
		const getPinnedViewContainers = sinon.stub(part, 'getPinnedViewContainers');
		const registry = Registry.as<PaneCompositeRegistry>(PaneCompositeExtensions.Panels);
		const deregisterActive = (hidden: string[] | undefined) => {
			getPinnedViewContainers.returns(hidden ? containers.map(c => ({ id: c.id, pinned: !hidden.includes(c.id) })) : []);
			registry.registerPaneComposite(PaneCompositeDescriptor.create(TestComposite, 'test.moved', 'Moved'));
			registry.deregisterPaneComposite('test.moved');
			const result = { opened: [...part.opened], hidden: [...hiddenParts] };
			part.opened.length = 0;
			hiddenParts.length = 0;
			return result;
		};

		assert.deepStrictEqual({
			notStored: deregisterActive(undefined),
			allPinned: deregisterActive([]),
			defaultHidden: deregisterActive(['test.default']),
			allHidden: deregisterActive(['test.default', 'test.other']),
		}, {
			notStored: { opened: ['test.default'], hidden: [] },
			allPinned: { opened: ['test.default'], hidden: [] },
			defaultHidden: { opened: ['test.other'], hidden: [] },
			allHidden: { opened: [], hidden: [Parts.PANEL_PART] },
		});
	});

	test('hides the empty pane message before the shown composite becomes visible and lays out', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => root.remove()));
		const container = append(root, $('.part.panel'));
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkbenchLayoutService, new TestPaneCompositeLayoutService(root));
		instantiationService.stub(IViewDescriptorService, new TestViewDescriptorService());
		const part = store.add(instantiationService.createInstance(TestPanelPart));
		part.create(container);
		part.layout(300, 200, 0, 0);

		const isEmpty = () => part.element.classList.contains('empty');
		const events: string[] = [];
		const actionRunner = store.add(new ActionRunner());
		const composite = new class extends mock<Composite>() {
			override getId() { return 'test.composite'; }
			override getTitle() { return 'Test'; }
			override create() { }
			override updateStyles() { }
			override getActionRunner() { return actionRunner; }
			override getActions() { return []; }
			override getSecondaryActions() { return []; }
			override getMenuIds() { return []; }
			override getActionsContext() { return undefined; }
			override setBoundarySashes() { }
			override setVisible(visible: boolean) {
				if (visible) {
					events.push(`setVisible(true) empty=${isEmpty()}`);
				}
			}
			override layout() { events.push(`layout empty=${isEmpty()}`); }
		};

		events.push(`initial empty=${isEmpty()}`);
		part.showCompositeForTesting(composite);
		events.push(`shown empty=${isEmpty()}`);
		part.hideActiveCompositeForTesting();
		events.push(`hidden empty=${isEmpty()}`);

		assert.deepStrictEqual(events, [
			'initial empty=true',
			'setVisible(true) empty=false',
			'layout empty=false',
			'shown empty=false',
			'hidden empty=true',
		]);
	});

	test('the title shows the badge of the only view of the active composite while that view is merged with it, and follows the badge', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => root.remove()));
		const container = append(root, $('.part.panel'));
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkbenchLayoutService, new TestPaneCompositeLayoutService(root));
		instantiationService.stub(IViewDescriptorService, new TestViewDescriptorService());
		const activityService = store.add(instantiationService.createInstance(ActivityService));
		instantiationService.stub(IActivityService, activityService);
		const part = store.add(instantiationService.createInstance(TestPanelPart));
		part.create(container);
		let merged = true;
		const composite = Object.assign(Object.create(PaneComposite.prototype), { getViewPaneContainer: () => ({ isViewMergedWithContainer: () => merged, panes: [{ id: 'test.view' }] }) });
		sinon.stub(part, 'getActivePaneComposite').returns(composite);
		const titleLabel = container.querySelector('.title-label')!;
		const state = () => ({
			badge: titleLabel.querySelector('.view-title-badge-container:not(.hidden)')?.textContent ?? null,
			hasBadge: titleLabel.classList.contains('has-title-badge'),
			aria: titleLabel.querySelector('h2')!.getAttribute('aria-label'),
		});

		const shown = activityService.showViewTitleBadge('test.view', { icon: Codicon.worktree, label: 'fix', tooltip: 'tooltip', ariaLabel: 'Folder Location, fix' });
		part.updateTitleForTesting('test.composite', 'vscode');
		const states = [state()];
		const updated = activityService.showViewTitleBadge('test.view', { icon: Codicon.worktree, label: 'other', tooltip: 'tooltip', ariaLabel: 'Folder Location, other' });
		states.push(state());
		merged = false;
		part.updateTitleForTesting('test.composite', 'vscode');
		states.push(state());
		merged = true;
		part.updateTitleForTesting('test.composite', 'vscode');
		shown.dispose();
		states.push(state());
		updated.dispose();
		states.push(state());

		assert.deepStrictEqual(states, [
			{ badge: 'fix', hasBadge: true, aria: 'vscode, Folder Location, fix' },
			{ badge: 'other', hasBadge: true, aria: 'vscode, Folder Location, other' },
			{ badge: null, hasBadge: false, aria: null },
			{ badge: 'other', hasBadge: true, aria: 'vscode, Folder Location, other' },
			{ badge: null, hasBadge: false, aria: null },
		]);
	});

	test('the title context menu adds the enabled, non-duplicate context actions of a view merged with its container, preferring the container\'s Reset Location', () => {
		let merged = true;
		let containerMoved = false;
		const action = (id: string, enabled = true) => toAction({ id, label: id, enabled, run: () => { } });
		const composite: PaneComposite = Object.assign(Object.create(PaneComposite.prototype), {
			viewPaneContainer: {
				viewContainer: { id: 'test.container' },
				isViewMergedWithContainer: () => merged,
				menuActions: { getContextMenuActions: () => [action('test.view.toggleVisibility'), new Separator(), action('hideSideBar'), ...(containerMoved ? [action('test.container.resetViewContainerLocation')] : [])] },
				panes: [{ id: 'test.view', menuActions: { getContextMenuActions: () => [action('test.view.removeView', false), action('test.view.resetViewLocation'), new Separator(), action('test.view.toggleVisibility')] } }],
			}
		});
		const ids = () => composite.getContextMenuActions().map(action => action.id);

		const states = { merged: ids(), mergedInMovedContainer: [] as string[], notMerged: [] as string[] };
		containerMoved = true;
		states.mergedInMovedContainer = ids();
		containerMoved = false;
		merged = false;
		states.notMerged = ids();

		assert.deepStrictEqual(states, {
			merged: ['test.view.toggleVisibility', Separator.ID, 'hideSideBar', Separator.ID, 'test.view.resetViewLocation'],
			mergedInMovedContainer: ['test.view.toggleVisibility', Separator.ID, 'hideSideBar', 'test.container.resetViewContainerLocation'],
			notMerged: ['test.view.toggleVisibility', Separator.ID, 'hideSideBar'],
		});
	});
});
