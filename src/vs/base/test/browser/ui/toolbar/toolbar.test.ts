/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { IContextMenuProvider } from '../../../../browser/contextmenu.js';
import { addDisposableListener } from '../../../../browser/dom.js';
import { mainWindow } from '../../../../browser/window.js';
import { ActionBar } from '../../../../browser/ui/actionbar/actionbar.js';
import { BaseActionViewItem } from '../../../../browser/ui/actionbar/actionViewItems.js';
import { ActionWithDropdownActionViewItem, DropdownMenuActionViewItem } from '../../../../browser/ui/dropdown/dropdownActionViewItem.js';
import { ToggleMenuAction, ToolBar } from '../../../../browser/ui/toolbar/toolbar.js';
import { Action, IAction, Separator, SubmenuAction } from '../../../../common/actions.js';
import { runWithFakedTimers } from '../../../common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

class FixedWidthActionViewItem extends BaseActionViewItem {

	constructor(action: IAction, private readonly width: number, private readonly visible = true) {
		super(undefined, action);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.style.display = this.visible ? '' : 'none';
		container.style.width = `${this.width}px`;
		container.style.boxSizing = 'border-box';
		container.style.overflow = 'hidden';
		container.style.whiteSpace = 'nowrap';
		container.textContent = this.action.label;
	}
}

class TestToolBar extends ToolBar {
	get actionBarForTest(): Pick<ActionBar, 'getWidth' | 'getAction'> {
		return this.actionBar;
	}
}

/** Renders an action of its own instead of the one it was created for, like the kernel picker of notebooks. */
class OtherActionViewItem extends FixedWidthActionViewItem {

	constructor(action: IAction) {
		const rendered = new Action(`rendered.${action.id}`, action.label);
		super(rendered, 22);
		this._register(rendered);
	}
}

const contextMenuProvider: IContextMenuProvider = {
	showContextMenu: () => { }
};

suite('ToolBar', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let container: HTMLElement;

	setup(() => {
		container = document.createElement('div');
		container.style.width = '273px';
		document.body.appendChild(container);
	});

	teardown(() => {
		sinon.restore();
		container.remove();
	});

	test('can opt in to skipping disabled actions during keyboard navigation', () => {
		const results = [false, true].map(focusOnlyEnabledItems => {
			const toolbar = store.add(new ToolBar(container, contextMenuProvider, { focusOnlyEnabledItems }));
			const actions = [
				store.add(new Action('first', 'First', undefined, false)),
				store.add(new Action('second', 'Second')),
				store.add(new Action('third', 'Third', undefined, false)),
				store.add(new Action('fourth', 'Fourth')),
			];
			toolbar.setActions(actions);
			const labels = [...toolbar.getElement().querySelectorAll<HTMLElement>('.action-label')];
			const tabStops = labels.map(label => label.tabIndex);
			toolbar.focus(1);
			labels[1].dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true }));
			return { tabStops, focused: labels.indexOf(mainWindow.document.activeElement as HTMLElement) };
		});
		assert.deepStrictEqual(results, [
			{ tabStops: [0, -1, -1, -1], focused: 2 },
			{ tabStops: [-1, 0, -1, -1], focused: 3 },
		]);
	});

	test('only updates current dropdown contexts after repeated responsive overflow', () => {
		let availableWidth = 400;
		const actions = [
			store.add(new Action('first', 'First')),
			new SubmenuAction('submenu', 'Submenu', [store.add(new Action('child', 'Child'))]),
		];
		const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
			responsiveBehavior: { enabled: true, kind: 'all', actionMinWidth: 24, reserveMinWidth: false, getAvailableWidth: () => availableWidth },
		}));
		toolbar.setActions(actions);
		const removedViewItems: sinon.SinonSpy[] = [];
		for (let index = 0; index < 5; index++) {
			const submenu = toolbar.getItemViewItem(1);
			assert.ok(submenu instanceof DropdownMenuActionViewItem);
			const submenuContext = sinon.spy(submenu, 'setActionContext');
			availableWidth = 24;
			toolbar.relayout();
			const overflow = toolbar.getItemViewItem(0);
			assert.ok(overflow instanceof DropdownMenuActionViewItem);
			const overflowContext = sinon.spy(overflow, 'setActionContext');
			availableWidth = 400;
			toolbar.relayout();
			removedViewItems.push(submenuContext, overflowContext);
		}
		const current = toolbar.getItemViewItem(1);
		assert.ok(current instanceof DropdownMenuActionViewItem);
		const currentContext = sinon.spy(current, 'setActionContext');
		const context = { response: 'current' };
		toolbar.context = context;
		assert.deepStrictEqual({
			removedContextUpdates: removedViewItems.map(spy => spy.callCount),
			currentContextUpdates: currentContext.args,
			renderedActions: [toolbar.getItemAction(0)?.id, toolbar.getItemAction(1)?.id],
		}, {
			removedContextUpdates: new Array(10).fill(0),
			currentContextUpdates: [[context]],
			renderedActions: ['first', 'submenu'],
		});
	});

	test('clears removed overflow context and actions when replacing the toolbar actions', () => {
		const secondary = store.add(new Action('secondary', 'Secondary'));
		const toolbar = store.add(new ToolBar(container, contextMenuProvider));
		toolbar.setActions([], [secondary]);
		const overflow = toolbar.getItemViewItem(0);
		assert.ok(overflow instanceof DropdownMenuActionViewItem);
		const action = overflow.action;
		assert.ok(action instanceof ToggleMenuAction);
		const setContext = sinon.spy(overflow, 'setActionContext');
		toolbar.setActions([store.add(new Action('replacement', 'Replacement'))]);
		toolbar.context = { response: 'next' };
		assert.deepStrictEqual({
			removedContextUpdates: setContext.callCount,
			removedMenuActions: action.menuActions,
			renderedActions: toolbar.getItemsLength(),
			hasOverflow: toolbar.hasOverflow(),
		}, { removedContextUpdates: 0, removedMenuActions: [], renderedActions: 1, hasOverflow: false });
	});

	test('preserves the secondary-actions trigger position through responsive relayouts', () => {
		let availableWidth = 300;
		const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
			getSecondaryActionsPosition: primaryActions => primaryActions.findIndex(action => action.id === 'close'),
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 0,
				getAvailableWidth: () => availableWidth,
			},
		}));
		toolbar.setActions([
			store.add(new Action('pin', 'Pin')),
			store.add(new Action('close', 'Close')),
		], [
			store.add(new Action('rename', 'Rename')),
		]);

		const snapshot = () => {
			const items = Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id);
			const shrinkableIndex = Array.from({ length: toolbar.getItemsLength() }, (_, index) => index)
				.find(index => toolbar.getItemElement(index)?.classList.contains('toolbar-shrinkable-item'));
			return {
				items,
				shrinkable: shrinkableIndex === undefined ? undefined : toolbar.getItemAction(shrinkableIndex)?.id,
			};
		};
		const initial = snapshot();
		availableWidth = 1;
		toolbar.relayout();
		const collapsed = snapshot();
		availableWidth = 300;
		toolbar.relayout();

		assert.deepStrictEqual({ initial, collapsed, restored: snapshot() }, {
			initial: { items: ['pin', ToggleMenuAction.ID, 'close'], shrinkable: 'close' },
			collapsed: { items: [ToggleMenuAction.ID], shrinkable: undefined },
			restored: { items: ['pin', ToggleMenuAction.ID, 'close'], shrinkable: 'close' },
		});
	});

	test('keeps the last primary action shrinkable when overflow is inserted', () => {
		const widths = new Map<string, number>([
			['workbench.action.chat.attachContext', 22],
			['workbench.action.chat.openModePicker', 75],
			['workbench.action.chat.openModelPicker', 271],
			['workbench.action.chat.configureTools', 22],
			[ToggleMenuAction.ID, 22],
		]);

		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 1,
				actionMinWidth: 22,
			},
			actionViewItemProvider: action => {
				const width = widths.get(action.id);
				return typeof width === 'number' ? new FixedWidthActionViewItem(action, width) : undefined;
			}
		}));
		const actionBar = toolbar.actionBarForTest;
		const originalGetWidth = actionBar.getWidth.bind(actionBar);
		actionBar.getWidth = (index: number) => {
			const action = actionBar.getAction(index);
			return action ? (widths.get(action.id) ?? originalGetWidth(index)) : originalGetWidth(index);
		};

		const originalGetBoundingClientRect = toolbar.getElement().getBoundingClientRect.bind(toolbar.getElement());
		(toolbar.getElement() as HTMLElement & { getBoundingClientRect(): DOMRect }).getBoundingClientRect = () => ({
			...originalGetBoundingClientRect(),
			width: 273,
			right: 273,
			left: 0,
			x: 0,
			y: 0,
			top: 0,
			bottom: 0,
			height: 0,
			toJSON() {
				return {};
			}
		});

		const actions = [
			store.add(new Action('workbench.action.chat.attachContext', 'Add Context...')),
			store.add(new Action('workbench.action.chat.openModePicker', 'Open Agent Picker')),
			store.add(new Action('workbench.action.chat.openModelPicker', 'Open Model Picker')),
			store.add(new Action('workbench.action.chat.configureTools', 'Configure Tools...')),
		];

		toolbar.setActions(actions);

		assert.strictEqual(toolbar.getItemsLength(), 4);
		assert.strictEqual(toolbar.getItemAction(0)?.id, 'workbench.action.chat.attachContext');
		assert.strictEqual(toolbar.getItemAction(1)?.id, 'workbench.action.chat.openModePicker');
		assert.strictEqual(toolbar.getItemAction(2)?.id, 'workbench.action.chat.openModelPicker');
		assert.strictEqual(toolbar.getItemAction(3)?.id, ToggleMenuAction.ID);
		assert.strictEqual(toolbar.hasOverflow(), true);
	});

	test('applies per-action responsive min widths', () => {
		const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 1,
				actionMinWidth: 22,
				getActionMinWidth: action => action.id === 'workbench.action.chat.openModelPicker' ? 28 : undefined,
			},
			actionViewItemProvider: action => new FixedWidthActionViewItem(action, 22)
		}));

		const actions = [
			store.add(new Action('workbench.action.chat.attachContext', 'Add Context...')),
			store.add(new Action('workbench.action.chat.openModePicker', 'Open Agent Picker')),
			store.add(new Action('workbench.action.chat.openModelPicker', 'Open Model Picker')),
		];

		toolbar.setActions(actions);

		assert.strictEqual(toolbar.getElement().style.getPropertyValue('--vscode-toolbar-action-min-width'), '28px');
	});

	test('relayout re-evaluates responsive overflow after action width changes', () => {
		const widths = new Map<string, number>([
			['workbench.action.chat.attachContext', 22],
			['workbench.action.chat.openModePicker', 22],
			['workbench.action.chat.openModelPicker', 50],
			[ToggleMenuAction.ID, 22],
		]);

		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 1,
				actionMinWidth: 22,
			},
			actionViewItemProvider: action => {
				const width = widths.get(action.id);
				return typeof width === 'number' ? new FixedWidthActionViewItem(action, width) : undefined;
			}
		}));
		const actionBar = toolbar.actionBarForTest;
		const originalGetWidth = actionBar.getWidth.bind(actionBar);
		actionBar.getWidth = (index: number) => {
			const action = actionBar.getAction(index);
			return action ? (widths.get(action.id) ?? originalGetWidth(index)) : originalGetWidth(index);
		};

		const originalGetBoundingClientRect = toolbar.getElement().getBoundingClientRect.bind(toolbar.getElement());
		(toolbar.getElement() as HTMLElement & { getBoundingClientRect(): DOMRect }).getBoundingClientRect = () => ({
			...originalGetBoundingClientRect(),
			width: 110,
			right: 110,
			left: 0,
			x: 0,
			y: 0,
			top: 0,
			bottom: 0,
			height: 0,
			toJSON() {
				return {};
			}
		});

		const actions = [
			store.add(new Action('workbench.action.chat.attachContext', 'Add Context...')),
			store.add(new Action('workbench.action.chat.openModePicker', 'Open Mode Picker')),
			store.add(new Action('workbench.action.chat.openModelPicker', 'Open Model Picker')),
		];

		toolbar.setActions(actions);

		assert.strictEqual(toolbar.getItemsLength(), 3);
		assert.strictEqual(toolbar.getItemAction(2)?.id, 'workbench.action.chat.openModelPicker');
		assert.strictEqual(toolbar.getElement().querySelector('.monaco-action-bar')?.classList.contains('has-overflow'), false);

		widths.set('workbench.action.chat.openModePicker', 80);
		toolbar.relayout();

		assert.strictEqual(toolbar.getItemsLength(), 3);
		assert.strictEqual(toolbar.getItemAction(0)?.id, 'workbench.action.chat.attachContext');
		assert.strictEqual(toolbar.getItemAction(1)?.id, 'workbench.action.chat.openModePicker');
		assert.strictEqual(toolbar.getItemAction(2)?.id, ToggleMenuAction.ID);
		assert.strictEqual(toolbar.getElement().querySelector('.monaco-action-bar')?.classList.contains('has-overflow'), true);
	});

	test('does not repeatedly restore an action below its required width', () => {
		const widths = new Map<string, number>([
			['primary.a', 56],
			['primary.b', 48],
		]);
		const renderCounts = new Map<string, number>();
		let availableWidth = 128;

		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 1,
				actionMinWidth: 48,
				getAvailableWidth: () => availableWidth,
			},
			actionViewItemProvider: action => {
				renderCounts.set(action.id, (renderCounts.get(action.id) ?? 0) + 1);
				const width = widths.get(action.id);
				return typeof width === 'number' ? new FixedWidthActionViewItem(action, width) : undefined;
			}
		}));
		const primaryActions = [
			store.add(new Action('primary.a', 'Primary A')),
			store.add(new Action('primary.b', 'Primary B')),
		];
		const secondaryActions = [store.add(new Action('secondary', 'Secondary'))];
		const getActionIds = () => Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id);

		toolbar.setActions(primaryActions, secondaryActions);
		const afterInitialLayout = getActionIds();
		toolbar.relayout();
		const afterRepeatedLayout = getActionIds();

		availableWidth = 136;
		toolbar.relayout();
		const afterGrowing = getActionIds();

		availableWidth = 128;
		toolbar.relayout();
		toolbar.relayout();
		const afterShrinkingAgain = getActionIds();

		assert.deepStrictEqual({
			afterInitialLayout,
			afterRepeatedLayout,
			afterGrowing,
			afterShrinkingAgain,
			primaryBRenderCount: renderCounts.get('primary.b'),
		}, {
			afterInitialLayout: ['primary.a', ToggleMenuAction.ID],
			afterRepeatedLayout: ['primary.a', ToggleMenuAction.ID],
			afterGrowing: ['primary.a', 'primary.b', ToggleMenuAction.ID],
			afterShrinkingAgain: ['primary.a', ToggleMenuAction.ID],
			primaryBRenderCount: 2,
		});
	});

	test('ignores the responsive minimum when measuring an action that will stop shrinking', () => {
		const widths = new Map<string, number>([
			['primary.a', 22],
			['primary.b', 48],
		]);
		let availableWidth = 90;

		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 1,
				actionMinWidth: 48,
				getAvailableWidth: () => availableWidth,
			},
			actionViewItemProvider: action => {
				const width = widths.get(action.id);
				return typeof width === 'number' ? new FixedWidthActionViewItem(action, width) : undefined;
			}
		}));
		const primaryActions = [
			store.add(new Action('primary.a', 'Primary A')),
			store.add(new Action('primary.b', 'Primary B')),
		];
		const secondaryActions = [store.add(new Action('secondary', 'Secondary'))];
		const getActionIds = () => Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id);

		toolbar.setActions(primaryActions, secondaryActions);
		const beforeGrowing = getActionIds();

		availableWidth = 110;
		toolbar.relayout();
		const afterGrowing = getActionIds();

		assert.deepStrictEqual({
			beforeGrowing,
			afterGrowing,
		}, {
			beforeGrowing: ['primary.a', ToggleMenuAction.ID],
			afterGrowing: ['primary.a', 'primary.b', ToggleMenuAction.ID],
		});
	});

	test('restores a hidden action after a visible action shrinks', () => {
		const availableWidth = 128;

		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 1,
				actionMinWidth: 48,
				getAvailableWidth: () => availableWidth,
			},
			actionViewItemProvider: action => {
				switch (action.id) {
					case 'primary.a': return new FixedWidthActionViewItem(action, 100);
					case 'primary.b': return new FixedWidthActionViewItem(action, 48);
					default: return undefined;
				}
			}
		}));
		const primaryActions = [
			store.add(new Action('primary.a', 'Primary A')),
			store.add(new Action('primary.b', 'Primary B')),
		];
		const secondaryActions = [store.add(new Action('secondary', 'Secondary'))];
		const getActionIds = () => Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id);

		toolbar.setActions(primaryActions, secondaryActions);
		const beforeShrinking = getActionIds();

		const primaryAItem = toolbar.getElement().querySelector<HTMLElement>('.action-item');
		assert.ok(primaryAItem);
		primaryAItem.style.width = '48px';
		toolbar.relayout();
		const afterShrinking = getActionIds();

		assert.deepStrictEqual({
			beforeShrinking,
			afterShrinking,
		}, {
			beforeShrinking: ['primary.a', ToggleMenuAction.ID],
			afterShrinking: ['primary.a', 'primary.b', ToggleMenuAction.ID],
		});
	});

	test('uses getAvailableWidth override instead of the element width', () => {
		const widths = new Map<string, number>([
			['a', 50],
			['b', 50],
			['c', 50],
			[ToggleMenuAction.ID, 22],
		]);

		let availableWidth = 200;

		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 1,
				actionMinWidth: 22,
				getAvailableWidth: () => availableWidth,
			},
			actionViewItemProvider: action => {
				const width = widths.get(action.id);
				return typeof width === 'number' ? new FixedWidthActionViewItem(action, width) : undefined;
			}
		}));
		const actionBar = toolbar.actionBarForTest;
		const originalGetWidth = actionBar.getWidth.bind(actionBar);
		actionBar.getWidth = (index: number) => {
			const action = actionBar.getAction(index);
			return action ? (widths.get(action.id) ?? originalGetWidth(index)) : originalGetWidth(index);
		};

		// Force the element's bounding rect to a value that would otherwise hide everything
		// to prove the toolbar uses the override callback instead.
		const originalGetBoundingClientRect = toolbar.getElement().getBoundingClientRect.bind(toolbar.getElement());
		(toolbar.getElement() as HTMLElement & { getBoundingClientRect(): DOMRect }).getBoundingClientRect = () => ({
			...originalGetBoundingClientRect(),
			width: 0,
			right: 0,
			left: 0,
			x: 0,
			y: 0,
			top: 0,
			bottom: 0,
			height: 0,
			toJSON() {
				return {};
			}
		});

		const actions = [
			store.add(new Action('a', 'A')),
			store.add(new Action('b', 'B')),
			store.add(new Action('c', 'C')),
		];

		toolbar.setActions(actions);

		// availableWidth = 200 is plenty for all 3 actions; the element's 0 width is ignored
		assert.strictEqual(toolbar.getItemsLength(), 3);
		assert.strictEqual(toolbar.hasOverflow(), false);

		availableWidth = 60;
		toolbar.relayout();

		// availableWidth shrank — actions overflow into the toggle menu
		assert.strictEqual(toolbar.getItemAction(toolbar.getItemsLength() - 1)?.id, ToggleMenuAction.ID);
		assert.strictEqual(toolbar.hasOverflow(), true);

		availableWidth = 200;
		toolbar.relayout();

		assert.strictEqual(toolbar.getItemsLength(), 3);
		assert.strictEqual(toolbar.hasOverflow(), false);
	});

	test('ignores non-rendered actions when deciding to overflow', () => {
		const hiddenActionIds = new Set(['hidden.a', 'hidden.b', 'hidden.c']);
		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				minItems: 1,
				actionMinWidth: 48,
				getActionMinWidth: () => 22,
				getAvailableWidth: () => 60,
			},
			actionViewItemProvider: action => new FixedWidthActionViewItem(action, 22, !hiddenActionIds.has(action.id)),
		}));
		toolbar.setActions([
			store.add(new Action('hidden.a', 'Hidden A')),
			store.add(new Action('hidden.b', 'Hidden B')),
			store.add(new Action('visible.a', 'Visible A')),
			store.add(new Action('hidden.c', 'Hidden C')),
			store.add(new Action('visible.b', 'Visible B')),
		]);

		assert.deepStrictEqual({
			visibleActions: Array.from({ length: toolbar.getItemsLength() }, (_, index) => ({
				id: toolbar.getItemAction(index)?.id,
				display: toolbar.getItemElement(index)?.style.display,
			})).filter(item => item.display !== 'none').map(item => item.id),
			overflow: toolbar.hasOverflow(),
		}, {
			visibleActions: ['visible.a', 'visible.b'],
			overflow: false,
		});
	});

	test('restores actions in order when a view item renders another action than it was created for', () => {
		let availableWidth = 200;
		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				actionMinWidth: 22,
				reserveMinWidth: false,
				getAvailableWidth: () => availableWidth,
			},
			actionViewItemProvider: action => action.id === 'picker' ? new OtherActionViewItem(action) : new FixedWidthActionViewItem(action, 22),
		}));
		toolbar.setActions(['picker', 'a', 'b', 'c', 'd'].map(id => store.add(new Action(id, id.toUpperCase()))));

		const shown = () => Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id);
		const results = [shown()];
		availableWidth = 4 * 26;
		toolbar.relayout();
		results.push(shown());
		availableWidth = 200;
		toolbar.relayout();
		results.push(shown());

		assert.deepStrictEqual(results, [
			['rendered.picker', 'a', 'b', 'c', 'd'],
			['rendered.picker', 'a', 'b', ToggleMenuAction.ID],
			['rendered.picker', 'a', 'b', 'c', 'd'],
		]);
	});

	test('can keep compact actions visible instead of overflowing', () => {
		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				minItems: 1,
				actionMinWidth: 22,
				getAvailableWidth: () => 50,
				allowOverflow: false,
			},
			actionViewItemProvider: action => new FixedWidthActionViewItem(action, 22),
		}));

		toolbar.setActions([
			store.add(new Action('a', 'A')),
			store.add(new Action('b', 'B')),
			store.add(new Action('c', 'C')),
		]);

		assert.deepStrictEqual({
			items: Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id),
			overflow: toolbar.hasOverflow(),
		}, {
			items: ['a', 'b', 'c'],
			overflow: false,
		});
	});

	test('allows overflow only after compact actions still exceed the width', () => {
		let availableWidth = 100;
		let allCompact = false;
		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				minItems: 1,
				actionMinWidth: 22,
				getAvailableWidth: () => availableWidth,
				allowOverflow: () => allCompact,
			},
			actionViewItemProvider: action => new FixedWidthActionViewItem(action, 22),
		}));
		toolbar.setActions([
			store.add(new Action('a', 'A')),
			store.add(new Action('b', 'B')),
			store.add(new Action('c', 'C')),
		]);

		availableWidth = 50;
		toolbar.relayout();
		const beforeCompact = toolbar.hasOverflow();

		allCompact = true;
		toolbar.relayout();
		const afterCompact = toolbar.hasOverflow();

		assert.deepStrictEqual({ beforeCompact, afterCompact }, {
			beforeCompact: false,
			afterCompact: true,
		});
	});

	test('keeps the configured minimum actions visible across repeated relayouts', () => {
		let availableWidth = 300;
		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 2,
				actionMinWidth: 22,
				getAvailableWidth: () => availableWidth,
			},
			actionViewItemProvider: action => new FixedWidthActionViewItem(action, 60),
		}));
		toolbar.setActions([
			store.add(new Action('attach', 'Attach')),
			store.add(new Action('agent', 'Agent')),
			store.add(new Action('model', 'Model')),
			store.add(new Action('settings', 'Settings')),
		]);

		const states: string[][] = [];
		for (const width of [100, 300, 100, 300, 100, 300]) {
			availableWidth = width;
			toolbar.relayout();
			states.push(Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id ?? ''));
		}

		assert.deepStrictEqual(states, [
			['attach', 'agent', ToggleMenuAction.ID],
			['attach', 'agent', 'model', 'settings'],
			['attach', 'agent', ToggleMenuAction.ID],
			['attach', 'agent', 'model', 'settings'],
			['attach', 'agent', ToggleMenuAction.ID],
			['attach', 'agent', 'model', 'settings'],
		]);
	});

	test('overflows the minimum actions when their width is not reserved and does not fit', () => {
		let availableWidth = 300;
		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'last',
				minItems: 2,
				actionMinWidth: 22,
				reserveMinWidth: false,
				getAvailableWidth: () => availableWidth,
			},
			actionViewItemProvider: action => new FixedWidthActionViewItem(action, 60),
		}));
		toolbar.setActions([
			store.add(new Action('attach', 'Attach')),
			store.add(new Action('agent', 'Agent')),
			store.add(new Action('model', 'Model')),
			store.add(new Action('settings', 'Settings')),
		]);

		const states: string[][] = [];
		for (const width of [100, 40, 100, 300]) {
			availableWidth = width;
			toolbar.relayout();
			states.push(Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id ?? ''));
		}

		assert.deepStrictEqual({
			states,
			minWidths: [container.style.minWidth, toolbar.getElement().style.minWidth],
		}, {
			states: [
				['attach', 'agent', ToggleMenuAction.ID],
				[ToggleMenuAction.ID],
				['attach', 'agent', ToggleMenuAction.ID],
				['attach', 'agent', 'model', 'settings'],
			],
			minWidths: ['', ''],
		});
	});

	test('uses overflow-specific proxy actions', async () => {
		const runs: string[] = [];
		let overflowAnchor: HTMLElement | undefined;
		const toolbar = store.add(new TestToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				minItems: 1,
				actionMinWidth: 22,
				getAvailableWidth: () => 50,
				getOverflowAction: (action, getAnchor) => ({
					...action,
					run: () => {
						overflowAnchor = getAnchor();
						runs.push(`overflow:${action.id}`);
					},
				}),
			},
			actionViewItemProvider: action => new FixedWidthActionViewItem(action, 22),
		}));
		toolbar.setActions([
			store.add(new Action('a', 'A', undefined, true, () => runs.push('original:a'))),
			store.add(new Action('b', 'B', undefined, true, () => runs.push('original:b'))),
			store.add(new Action('c', 'C', undefined, true, () => runs.push('original:c'))),
		]);

		const overflowAction = toolbar.getItemAction(toolbar.getItemsLength() - 1);
		assert.strictEqual(overflowAction?.id, ToggleMenuAction.ID);
		await (overflowAction as ToggleMenuAction).menuActions[0].run();
		const overflowViewItem = toolbar.getItemViewItem(toolbar.getItemsLength() - 1);
		const overflowButton = overflowViewItem instanceof BaseActionViewItem ? overflowViewItem.element : undefined;

		assert.deepStrictEqual({
			runs,
			usesOverflowButton: overflowAnchor === overflowButton,
		}, {
			runs: ['overflow:b'],
			usesOverflowButton: true,
		});
	});

	test('defers setActions while a dropdown is open and applies the latest actions once it closes', () => runWithFakedTimers({}, async () => {
		let onHide: (() => void) | undefined;
		const toolbar = store.add(new ToolBar(container, {
			showContextMenu: delegate => { onHide = () => delegate.onHide?.(false); }
		}));
		const action = (id: string) => store.add(new Action(id, id));
		const snapshot = () => ({
			primary: [...toolbar.getElement().querySelectorAll('.action-label')].map(label => label.getAttribute('aria-label')),
			menu: (toolbar.getItemAction(toolbar.getItemsLength() - 1) as ToggleMenuAction).menuActions.map(a => a.id),
		});

		toolbar.setActions([action('a')], [action('one')]);
		const overflow = toolbar.getItemViewItem(toolbar.getItemsLength() - 1);
		assert.ok(overflow instanceof DropdownMenuActionViewItem);
		overflow.show();

		toolbar.setActions([action('b')], [action('two')]);
		toolbar.setActions([action('c')], [action('three')]);
		const whileOpen = { ...snapshot(), sameOverflow: toolbar.getItemViewItem(toolbar.getItemsLength() - 1) === overflow };

		onHide?.();
		const rightAfterClose = snapshot();
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({ whileOpen, rightAfterClose, afterClose: snapshot() }, {
			whileOpen: { primary: ['a', 'More Actions...'], menu: ['one'], sameOverflow: true },
			rightAfterClose: { primary: ['a', 'More Actions...'], menu: ['one'] },
			afterClose: { primary: ['c', 'More Actions...'], menu: ['three'] },
		});
	}));

	test('defers setActions while a dropdown from the action view item provider is open', () => runWithFakedTimers({}, async () => {
		let onHide: (() => void) | undefined;
		const contextMenuProvider: IContextMenuProvider = {
			showContextMenu: delegate => { onHide = () => delegate.onHide?.(false); }
		};
		const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
			actionViewItemProvider: (action, options) => action instanceof SubmenuAction ? new DropdownMenuActionViewItem(action, action.actions, contextMenuProvider, options) : undefined
		}));
		const visibility: boolean[] = [];
		store.add(toolbar.onDidChangeDropdownVisibility(visible => visibility.push(visible)));
		const submenu = (id: string) => new SubmenuAction(id, id, [store.add(new Action(`${id}.child`, `${id}.child`))]);
		const primary = () => [...toolbar.getElement().querySelectorAll('.action-label')].map(label => label.getAttribute('aria-label'));

		toolbar.setActions([submenu('first')]);
		const dropdown = toolbar.getItemViewItem(0);
		assert.ok(dropdown instanceof DropdownMenuActionViewItem);
		dropdown.show();

		toolbar.setActions([submenu('second')]);
		toolbar.setActions([submenu('third')]);
		const whileOpen = { primary: primary(), sameItem: toolbar.getItemViewItem(0) === dropdown };

		onHide?.();
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({ whileOpen, afterClose: primary(), visibility }, {
			whileOpen: { primary: ['first'], sameItem: true },
			afterClose: ['third'],
			visibility: [true, false],
		});
	}));

	test('does not defer setActions after an empty submenu fails to open', () => {
		let shownMenus = 0;
		const toolbar = store.add(new ToolBar(container, {
			// Like the context menu services, which neither show an empty menu nor call `onHide` for it
			showContextMenu: delegate => { if (delegate.getActions().length) { shownMenus++; } }
		}));
		const visibility: boolean[] = [];
		store.add(toolbar.onDidChangeDropdownVisibility(visible => visibility.push(visible)));

		toolbar.setActions([new SubmenuAction('empty', 'Empty', [])]);
		const dropdown = toolbar.getItemViewItem(0);
		assert.ok(dropdown instanceof DropdownMenuActionViewItem);
		dropdown.show();
		const ariaExpanded = toolbar.getElement().querySelector('[aria-expanded]')?.getAttribute('aria-expanded');

		toolbar.setActions([store.add(new Action('next', 'next'))]);

		assert.deepStrictEqual({
			visibility,
			ariaExpanded,
			shownMenus,
			primary: [...toolbar.getElement().querySelectorAll('.action-label')].map(label => label.getAttribute('aria-label')),
		}, {
			visibility: [true, false],
			ariaExpanded: 'false',
			shownMenus: 0,
			primary: ['next'],
		});
	});

	test('keeps the trailing separator after overflow while resizing', () => {
		const baseline = store.add(new ToolBar(container, contextMenuProvider, { trailingSeparator: true }));
		baseline.setActions([store.add(new Action('baseline', 'Baseline'))]);
		const separatorWidth = baseline.getItemWidth(1);
		let availableWidth = 300;
		const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
			trailingSeparator: true,
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				minItems: 0,
				getAvailableWidth: () => availableWidth,
			},
		}));
		toolbar.setActions([
			store.add(new Action('new', 'New Chat')),
			store.add(new Action('settings', 'Open Customizations')),
		], [store.add(new Action('history', 'History'))]);

		const states = [];
		for (const width of [24, 300, 24]) {
			availableWidth = width;
			toolbar.relayout();
			const overflow = Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)).find(action => action instanceof ToggleMenuAction);
			states.push({
				items: Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id),
				overflow: overflow?.menuActions.map(action => action.id),
				separatorWidth: toolbar.getItemWidth(toolbar.getItemsLength() - 1),
			});
		}
		assert.deepStrictEqual(states, [
			{ items: [ToggleMenuAction.ID, Separator.ID], overflow: ['new', 'settings', Separator.ID, 'history'], separatorWidth },
			{ items: ['new', 'settings', ToggleMenuAction.ID, Separator.ID], overflow: ['history'], separatorWidth },
			{ items: [ToggleMenuAction.ID, Separator.ID], overflow: ['new', 'settings', Separator.ID, 'history'], separatorWidth },
		]);
	});

	test('keeps overflow keyboard reachable when every primary action moves into it', () => {
		let availableWidth = 300;
		const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				minItems: 0,
				getAvailableWidth: () => availableWidth,
			},
		}));
		toolbar.setActions([store.add(new Action('new', 'New Chat'))], [store.add(new Action('history', 'History'))]);
		availableWidth = 24;
		toolbar.relayout();
		assert.strictEqual(toolbar.getElement().querySelector<HTMLElement>('[aria-haspopup="true"]')?.tabIndex, 0);
	});

	test('moves focus to overflow when the focused primary action no longer fits', () => {
		let availableWidth = 300;
		const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				minItems: 0,
				overflowFrom: 'start',
				getAvailableWidth: () => availableWidth,
			},
		}));
		toolbar.setActions([store.add(new Action('new', 'New Chat')), store.add(new Action('settings', 'Settings'))], [store.add(new Action('history', 'History'))]);
		toolbar.focus();
		availableWidth = 24;
		toolbar.relayout();
		assert.strictEqual(document.activeElement, toolbar.getElement().querySelector('[aria-haspopup="true"]'));
		availableWidth = 300;
		toolbar.relayout();
		assert.deepStrictEqual({
			focusOnOverflow: document.activeElement === toolbar.getElement().querySelector('[aria-haspopup="true"]'),
			tabStops: toolbar.getElement().querySelectorAll('[tabindex="0"]').length,
		}, {
			focusOnOverflow: true,
			tabStops: 1,
		});
	});

	test('reserves minimum items at the retained end when overflowing from the start', () => {
		const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				overflowFrom: 'start',
				minItems: 1,
				getActionMinWidth: action => action.id === 'new' ? 36 : 10,
				getAvailableWidth: () => 1,
			},
		}));
		toolbar.setActions([store.add(new Action('new', 'New Chat')), store.add(new Action('settings', 'Settings'))]);
		assert.deepStrictEqual({
			items: Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id),
			minWidth: toolbar.getElement().style.minWidth,
		}, {
			items: ['settings', ToggleMenuAction.ID],
			minWidth: '38px',
		});
	});

	for (const overflowFrom of ['start', 'end'] as const) {
		for (const secondary of [false, true]) {
			test(`restores grouped actions without confusing the trailing separator (overflowFrom: ${overflowFrom}, secondary: ${secondary})`, () => {
				let availableWidth = 300;
				const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
					trailingSeparator: true,
					responsiveBehavior: {
						enabled: true,
						kind: 'all',
						minItems: 0,
						overflowFrom,
						getAvailableWidth: () => availableWidth,
					},
				}));
				const separator = new Separator();
				toolbar.setActions([
					store.add(new Action('a', 'A')),
					separator,
					store.add(new Action('b', 'B')),
				], secondary ? [store.add(new Action('history', 'History'))] : []);

				const states = [];
				for (const width of [300, 48, 61, 72, 300, 48, 300]) {
					availableWidth = width;
					toolbar.relayout();
					const items = Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)!);
					const overflow = items.find(action => action instanceof ToggleMenuAction);
					states.push({
						items: items.map(action => action.id),
						overflow: overflow?.menuActions.map(action => action.id) ?? [],
					});
				}
				const divider = [Separator.ID];
				const overflowTail = secondary ? [Separator.ID, 'history'] : [];
				const visibleAction = overflowFrom === 'start' ? 'b' : 'a';
				const hiddenAction = overflowFrom === 'start' ? 'a' : 'b';
				const expanded = {
					items: ['a', Separator.ID, 'b', ...(secondary ? [ToggleMenuAction.ID] : []), ...divider],
					overflow: secondary ? ['history'] : [],
				};
				const partial = {
					items: [visibleAction, ToggleMenuAction.ID, ...divider],
					overflow: [hiddenAction, ...overflowTail],
				};
				const collapsed = {
					items: [ToggleMenuAction.ID, ...divider],
					overflow: ['a', Separator.ID, 'b', ...overflowTail],
				};
				assert.deepStrictEqual(states, [expanded, collapsed, partial, partial, expanded, collapsed, expanded]);
			});
		}
	}

	for (const responsive of [
		{ kind: 'all', overflowFrom: 'start' },
		{ kind: 'all', overflowFrom: 'end' },
		{ kind: 'last', overflowFrom: 'end' },
	] as const) {
		test(`preserves split-button dropdown focus across responsive relayouts (${responsive.kind}, ${responsive.overflowFrom})`, () => {
			let availableWidth = 300;
			const splitAction = store.add(new Action('split', 'Split Button'));
			const dropdownAction = store.add(new Action('dropdown', 'Dropdown Action'));
			const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
				responsiveBehavior: {
					enabled: true,
					...responsive,
					minItems: 2,
					getActionMinWidth: action => action === splitAction ? 36 : 22,
					getAvailableWidth: () => availableWidth,
				},
				actionViewItemProvider: action => action === splitAction
					? new ActionWithDropdownActionViewItem(undefined, action, { icon: true, label: false, menuActionsOrProvider: [dropdownAction] }, contextMenuProvider)
					: new FixedWidthActionViewItem(action, 22),
			}));
			const actions = ['a', 'b', 'c'].map(id => store.add(new Action(id, id)));
			actions.splice(responsive.overflowFrom === 'start' ? 2 : 1, 0, splitAction);
			toolbar.setActions(actions);
			toolbar.focus(0);
			toolbar.focus(actions.indexOf(splitAction));
			document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true }));
			const dropdown = toolbar.getItemElement(actions.indexOf(splitAction))!.querySelector<HTMLElement>('[aria-haspopup="true"]')!;
			assert.strictEqual(document.activeElement, dropdown);

			let focusEvents = 0;
			store.add(addDisposableListener(toolbar.getElement(), 'focusin', () => focusEvents++));
			const states = [];
			for (const width of [1, 1, 300, 1, 1, 300]) {
				const unchangedWidth = availableWidth === width;
				const previousFocusEvents = focusEvents;
				availableWidth = width;
				toolbar.relayout();
				states.push({
					dropdownConnected: dropdown.isConnected,
					dropdownFocused: document.activeElement === dropdown,
					tabStops: toolbar.getElement().querySelectorAll('[tabindex="0"]').length,
					items: toolbar.getItemsLength(),
					noOpFocusEvents: unchangedWidth ? focusEvents - previousFocusEvents : 0,
				});
			}
			const collapsed = { dropdownConnected: true, dropdownFocused: true, tabStops: 1, items: 3, noOpFocusEvents: 0 };
			const expanded = { ...collapsed, items: 4 };
			assert.deepStrictEqual(states, [collapsed, collapsed, expanded, collapsed, collapsed, expanded]);
		});
	}

	for (const secondary of [false, true]) {
		for (const trailingSeparator of [false, true]) {
			test(`progressively overflows from the start and restores in reverse order (secondary: ${secondary}, divider: ${trailingSeparator})`, () => {
				let availableWidth = 300;
				const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
					trailingSeparator,
					responsiveBehavior: {
						enabled: true,
						kind: 'all',
						minItems: 0,
						overflowFrom: 'start',
						getActionMinWidth: action => action.id === 'new' ? 36 : 22,
						getAvailableWidth: () => availableWidth,
					},
				}));
				const actions = ['new', 'settings', 'extra'].map(id => store.add(new Action(id, id)));
				const secondaryActions = secondary ? [store.add(new Action('history', 'History'))] : [];
				toolbar.setActions(actions, secondaryActions);
				const snapshot = () => {
					const items = Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index));
					const overflow = items.find(action => action instanceof ToggleMenuAction);
					return {
						items: items.map(action => action?.id),
						overflow: overflow?.menuActions.map(action => action.id) ?? [],
						tabStops: toolbar.getElement().querySelectorAll('[tabindex="0"]').length,
					};
				};
				const states = [];
				for (const width of [90, 24, 70, 90, 300, 24, 300]) {
					availableWidth = width;
					toolbar.relayout();
					states.push(snapshot());
				}
				availableWidth = 24;
				toolbar.setActions(actions.slice(0, 2), secondaryActions);
				states.push(snapshot());
				const divider = trailingSeparator ? [Separator.ID] : [];
				const overflowTail = secondary ? [Separator.ID, 'history'] : [];
				const collapsed = { items: [ToggleMenuAction.ID, ...divider], overflow: ['new', 'settings', 'extra', ...overflowTail], tabStops: 1 };
				const partial = { items: ['settings', 'extra', ToggleMenuAction.ID, ...divider], overflow: ['new', ...overflowTail], tabStops: 1 };
				const expanded = { items: ['new', 'settings', 'extra', ...(secondary ? [ToggleMenuAction.ID] : []), ...divider], overflow: secondary ? ['history'] : [], tabStops: 1 };
				assert.deepStrictEqual(states, [
					partial, collapsed,
					{ items: ['extra', ToggleMenuAction.ID, ...divider], overflow: ['new', 'settings', ...overflowTail], tabStops: 1 },
					partial, expanded, collapsed, expanded,
					{ items: [ToggleMenuAction.ID, ...divider], overflow: ['new', 'settings', ...overflowTail], tabStops: 1 },
				]);
			});
		}
	}

	suite('overflowsLast', () => {

		function createToolBar(ids: readonly string[], getAvailableWidth: () => number, overflowFrom: 'start' | 'end' = 'start', minItems = 0, overflowsLast = true): ToolBar {
			const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
				actionViewItemProvider: action => new FixedWidthActionViewItem(action, action instanceof Separator ? 10 : 20, action.id !== 'cssHidden'),
				responsiveBehavior: {
					enabled: true,
					kind: 'all',
					minItems,
					overflowFrom,
					overflowsLast: overflowsLast ? action => action.id === 'new' : undefined,
					getActionMinWidth: action => action.id === 'new' ? 36 : 22,
					getAvailableWidth,
				},
			}));
			toolbar.setActions(ids.map(id => id === Separator.ID ? new Separator() : store.add(new Action(id, id))));
			return toolbar;
		}

		function snapshot(toolbar: ToolBar) {
			const items = Array.from({ length: toolbar.getItemsLength() }, (_, index) => index)
				.filter(index => mainWindow.getComputedStyle(toolbar.getItemElement(index)!).display !== 'none')
				.map(index => toolbar.getItemAction(index)!);
			const overflow = items.find(action => action instanceof ToggleMenuAction);
			return {
				items: items.map(action => action.id),
				overflow: overflow?.menuActions.map(action => action.id) ?? [],
			};
		}

		function relayoutAt(toolbar: ToolBar, setWidth: (width: number) => void, widths: readonly number[]) {
			return widths.map(width => {
				setWidth(width);
				toolbar.relayout();
				return { width, ...snapshot(toolbar) };
			});
		}

		function sweep(toolbar: ToolBar, setWidth: (width: number) => void) {
			const widths = [...Array.from({ length: 120 }, (_, index) => 120 - index), ...Array.from({ length: 120 }, (_, index) => index + 1)];
			const transitions: { width: number; items: string[]; overflow: string[] }[] = [];
			for (const state of relayoutAt(toolbar, setWidth, widths)) {
				const last = transitions.at(-1);
				if (!last || JSON.stringify([last.items, last.overflow]) !== JSON.stringify([state.items, state.overflow])) {
					transitions.push(state);
				}
			}
			return transitions;
		}

		for (const overflowFrom of ['start', 'end'] as const) {
			test(`hides the separator next to the protected action instead of overflowing it (overflowFrom: ${overflowFrom})`, () => {
				let availableWidth = 300;
				const toolbar = createToolBar(['new', Separator.ID, 'other'], () => availableWidth, overflowFrom);
				const all = { items: ['new', Separator.ID, 'other'], overflow: [] };
				const newOnly = { items: ['new', ToggleMenuAction.ID], overflow: ['other'] };
				const collapsed = { items: [ToggleMenuAction.ID], overflow: ['new', Separator.ID, 'other'] };
				assert.deepStrictEqual(relayoutAt(toolbar, width => availableWidth = width, [300, 79, 64, 63, 64, 79, 80]), [
					{ width: 300, ...all },
					{ width: 79, ...newOnly },
					{ width: 64, ...newOnly },
					{ width: 63, ...collapsed },
					{ width: 64, ...newOnly },
					{ width: 79, ...newOnly },
					{ width: 80, ...all },
				]);
			});

			test(`hides the separator before the protected action while the group before it is hidden (overflowFrom: ${overflowFrom})`, () => {
				let availableWidth = 300;
				const toolbar = createToolBar(['other', Separator.ID, 'new'], () => availableWidth, overflowFrom);
				const all = { items: ['other', Separator.ID, 'new'], overflow: [] };
				const newOnly = { items: ['new', ToggleMenuAction.ID], overflow: ['other'] };
				const collapsed = { items: [ToggleMenuAction.ID], overflow: ['other', Separator.ID, 'new'] };
				assert.deepStrictEqual(relayoutAt(toolbar, width => availableWidth = width, [300, 79, 64, 63, 64, 79, 80]), [
					{ width: 300, ...all },
					{ width: 79, ...newOnly },
					{ width: 64, ...newOnly },
					{ width: 63, ...collapsed },
					{ width: 64, ...newOnly },
					{ width: 79, ...newOnly },
					{ width: 80, ...all },
				]);
			});
		}

		test('shows a separator only between visible groups when hiding and restoring around the protected action', () => {
			let availableWidth = 300;
			const toolbar = createToolBar(['a', Separator.ID, 'new', 'b'], () => availableWidth);
			const all = { items: ['a', Separator.ID, 'new', 'b'], overflow: [] };
			const withoutA = { items: ['new', 'b', ToggleMenuAction.ID], overflow: ['a'] };
			const newOnly = { items: ['new', ToggleMenuAction.ID], overflow: ['a', Separator.ID, 'b'] };
			const collapsed = { items: [ToggleMenuAction.ID], overflow: ['a', Separator.ID, 'new', 'b'] };
			assert.deepStrictEqual(relayoutAt(toolbar, width => availableWidth = width, [300, 105, 90, 89, 64, 63, 64, 89, 90, 105, 106]), [
				{ width: 300, ...all },
				{ width: 105, ...withoutA },
				{ width: 90, ...withoutA },
				{ width: 89, ...newOnly },
				{ width: 64, ...newOnly },
				{ width: 63, ...collapsed },
				{ width: 64, ...newOnly },
				{ width: 89, ...newOnly },
				{ width: 90, ...withoutA },
				{ width: 105, ...withoutA },
				{ width: 106, ...all },
			]);
		});

		test('keeps the stock behavior while no protected action is shown', () => {
			let availableWidth = 120;
			const setWidth = (width: number) => availableWidth = width;
			const ids = ['a', Separator.ID, 'b'];
			const withOption = sweep(createToolBar(ids, () => availableWidth, 'start', 0, true), setWidth);
			const withoutOption = sweep(createToolBar(ids, () => availableWidth, 'start', 0, false), setWidth);
			assert.deepStrictEqual(withOption, withoutOption);
		});

		test('ignores a primary action hidden by style when restoring and placing separators', () => {
			let availableWidth = 120;
			const toolbar = createToolBar(['cssHidden', Separator.ID, 'new', 'b'], () => availableWidth);
			const all = { items: ['new', 'b'], overflow: [] };
			const newOnly = { items: ['new', ToggleMenuAction.ID], overflow: ['b'] };
			const collapsed = { items: [ToggleMenuAction.ID], overflow: ['new', 'b'] };
			assert.deepStrictEqual(sweep(toolbar, width => availableWidth = width), [
				{ width: 120, ...all },
				{ width: 65, ...newOnly },
				{ width: 63, ...collapsed },
				{ width: 64, ...newOnly },
				{ width: 66, ...all },
			]);
		});

		test('passes separators to getOverflowAction in stock mode', () => {
			const overflowActionIds: string[] = [];
			const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
				actionViewItemProvider: action => new FixedWidthActionViewItem(action, action instanceof Separator ? 10 : 20),
				responsiveBehavior: {
					enabled: true,
					kind: 'all',
					minItems: 0,
					getAvailableWidth: () => 1,
					getOverflowAction: action => {
						overflowActionIds.push(action.id);
						return action;
					},
				},
			}));
			toolbar.setActions([store.add(new Action('a', 'a')), new Separator(), store.add(new Action('b', 'b'))]);
			toolbar.relayout();
			assert.deepStrictEqual(overflowActionIds.includes(Separator.ID), true);
		});

		test('is ignored with a positive minItems', () => {
			let availableWidth = 1;
			const setWidth = (width: number) => availableWidth = width;
			const ids = ['new', 'other'];
			const states = (toolbar: ToolBar) => ({
				minWidth: toolbar.getElement().style.minWidth,
				states: relayoutAt(toolbar, setWidth, [1, 50, 300]),
			});
			const withOption = states(createToolBar(ids, () => availableWidth, 'start', 1, true));
			const withoutOption = states(createToolBar(ids, () => availableWidth, 'start', 1, false));
			assert.deepStrictEqual({ withOption, withoutOption }, {
				withOption: withoutOption,
				withoutOption: {
					minWidth: '50px',
					states: [
						{ width: 1, items: ['other', ToggleMenuAction.ID], overflow: ['new'] },
						{ width: 50, items: ['other', ToggleMenuAction.ID], overflow: ['new'] },
						{ width: 300, items: ['new', 'other'], overflow: [] },
					],
				},
			});
		});

		test('keeps a separator at a custom overflow menu position while the menu is not shown', () => {
			let availableWidth = 300;
			const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
				actionViewItemProvider: action => new FixedWidthActionViewItem(action, action instanceof Separator ? 10 : 20),
				getSecondaryActionsPosition: () => 1,
				responsiveBehavior: {
					enabled: true,
					kind: 'all',
					minItems: 0,
					overflowFrom: 'start',
					overflowsLast: action => action.id === 'new',
					getActionMinWidth: action => action.id === 'new' ? 36 : 22,
					getAvailableWidth: () => availableWidth,
				},
			}));
			toolbar.setActions([store.add(new Action('other', 'other')), new Separator(), store.add(new Action('new', 'new'))]);
			assert.deepStrictEqual(relayoutAt(toolbar, width => availableWidth = width, [300, 79, 300]), [
				{ width: 300, items: ['other', Separator.ID, 'new'], overflow: [] },
				{ width: 79, items: [ToggleMenuAction.ID, 'new'], overflow: ['other'] },
				{ width: 300, items: ['other', Separator.ID, 'new'], overflow: [] },
			]);
		});

		test('restores the action before a separator at a custom overflow menu position exactly when the separator fits again', () => {
			let availableWidth = 300;
			const toolbar = store.add(new ToolBar(container, contextMenuProvider, {
				actionViewItemProvider: action => new FixedWidthActionViewItem(action, action instanceof Separator ? 10 : 20),
				getSecondaryActionsPosition: () => 1,
				responsiveBehavior: {
					enabled: true,
					kind: 'all',
					minItems: 0,
					overflowFrom: 'start',
					overflowsLast: action => action.id === 'new',
					getActionMinWidth: action => action.id === 'new' ? 36 : 22,
					getAvailableWidth: () => availableWidth,
				},
			}));
			toolbar.setActions([store.add(new Action('other', 'other')), new Separator(), store.add(new Action('new', 'new'))]);
			assert.deepStrictEqual(relayoutAt(toolbar, width => availableWidth = width, [79, 80]), [
				{ width: 79, items: [ToggleMenuAction.ID, 'new'], overflow: ['other'] },
				{ width: 80, items: ['other', Separator.ID, 'new'], overflow: [] },
			]);
		});
	});
});
