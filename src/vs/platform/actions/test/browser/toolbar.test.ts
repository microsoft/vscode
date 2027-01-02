/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../base/browser/dom.js';
import { IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ICommandService } from '../../../commands/common/commands.js';
import { IContextKeyService } from '../../../contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../contextview/browser/contextView.js';
import { IKeybindingService } from '../../../keybinding/common/keybinding.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { TestTelemetryService } from '../../../telemetry/test/common/testTelemetryService.js';
import { IMenu, IMenuChangeEvent, IMenuItemHide, IMenuService, MenuId, MenuItemAction, SubmenuItemAction } from '../../common/actions.js';
import { HiddenItemStrategy, IMenuWorkbenchToolBarOptions, IWorkbenchToolBarOptions, MenuWorkbenchToolBar, WorkbenchToolBar } from '../../browser/toolbar.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownActionViewItem.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { IActionViewItemService } from '../../browser/actionViewItemService.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';

class TestWorkbenchToolBar extends WorkbenchToolBar {
	async runAction(action: IAction): Promise<void> {
		await this.actionBar.actionRunner.run(action);
	}
}

suite('WorkbenchToolBar', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createToolBar(telemetryService: ITelemetryService, options: IWorkbenchToolBarOptions, onContextMenu?: (delegate: IContextMenuDelegate & { menuId?: MenuId }) => void): TestWorkbenchToolBar {
		const toolBar = new TestWorkbenchToolBar(
			$('div'),
			options,
			new class extends mock<IMenuService>() { }(),
			new class extends mock<IContextKeyService>() { }(),
			new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuDelegate): void { onContextMenu?.(delegate); }
			}(),
			new class extends mock<IKeybindingService>() {
				override lookupKeybinding() { return undefined; }
			}(),
			new class extends mock<ICommandService>() { }(),
			telemetryService
		);
		return disposables.add(toolBar);
	}

	test('logs telemetry before an action disposes the toolbar', async () => {
		const telemetryService = new TestTelemetryService();
		const toolBar = createToolBar(telemetryService, { telemetrySource: 'testToolBar' });
		let eventsDuringRun: readonly { readonly name: string; readonly data: unknown }[] = [];
		const selfDisposingAction = toAction({
			id: 'selfDisposing',
			label: 'selfDisposing',
			run: () => {
				eventsDuringRun = telemetryService.events.slice();
				toolBar.dispose();
			}
		});
		toolBar.setActions([selfDisposingAction]);

		await toolBar.runAction(selfDisposingAction);

		const expectedEvents = [{
			name: 'workbenchActionExecuted',
			data: { id: 'selfDisposing', from: 'testToolBar' }
		}];
		assert.deepStrictEqual({
			eventsDuringRun,
			eventsAfterRun: telemetryService.events
		}, {
			eventsDuringRun: expectedEvents,
			eventsAfterRun: expectedEvents
		});
	});

	suite('Reset Menu', () => {

		const resetMenuId = new MenuId('WorkbenchToolBarResetMenuTest');

		function createHide(state: { isHidden: boolean; isModifiedFromDefault: boolean }): IMenuItemHide {
			return {
				hide: toAction({ id: 'hide', label: 'Hide', run() { } }),
				toggle: toAction({ id: 'toggle', label: 'Toggle', checked: !state.isHidden, run() { } }),
				isHidden: state.isHidden,
				isModifiedFromDefault: state.isModifiedFromDefault
			};
		}

		function getContextMenuActionIds(items: readonly IMenuItemHide[]): { actionIds: string[]; resetCalls: (readonly MenuId[])[] } {
			let shownActions: readonly IAction[] = [];
			const resetCalls: (readonly MenuId[])[] = [];
			const contextKeyService = new class extends mock<IContextKeyService>() {
				override contextMatchesRules() { return true; }
			}();
			const toolBar = disposables.add(new TestWorkbenchToolBar(
				$('div'),
				{ resetMenu: resetMenuId },
				new class extends mock<IMenuService>() {
					override resetHiddenStates(ids?: readonly MenuId[]): void { resetCalls.push(ids!); }
				}(),
				contextKeyService,
				new class extends mock<IContextMenuService>() {
					override showContextMenu(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): void { shownActions = delegate.getActions?.() ?? []; }
				}(),
				new class extends mock<IKeybindingService>() {
					override lookupKeybinding() { return undefined; }
				}(),
				new class extends mock<ICommandService>() { }(),
				new TestTelemetryService()
			));
			const actions = items.map((hide, i) => new MenuItemAction({ id: `cmd${i}`, title: `Command ${i}` }, undefined, undefined, hide, undefined, contextKeyService, new class extends mock<ICommandService>() { }()));
			toolBar.setActions(actions);
			const target = toolBar.getElement().querySelector('.action-item');
			assert.ok(target);
			target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
			const resetAction = shownActions.find(a => a.id === 'resetThisMenu');
			resetAction?.run();
			return { actionIds: shownActions.map(a => a.id), resetCalls };
		}

		test('shows Reset Menu when a hidden-by-default item is made visible', () => {
			const result = getContextMenuActionIds([createHide({ isHidden: false, isModifiedFromDefault: true })]);
			assert.deepStrictEqual({ hasReset: result.actionIds.includes('resetThisMenu'), resetCalls: result.resetCalls }, { hasReset: true, resetCalls: [[resetMenuId]] });
		});

		test('shows Reset Menu when a visible-by-default item is hidden', () => {
			const result = getContextMenuActionIds([
				createHide({ isHidden: true, isModifiedFromDefault: true }),
				createHide({ isHidden: false, isModifiedFromDefault: false })
			]);
			assert.strictEqual(result.actionIds.includes('resetThisMenu'), true);
		});

		test('does not show Reset Menu when hidden items are hidden by default', () => {
			const result = getContextMenuActionIds([
				createHide({ isHidden: true, isModifiedFromDefault: false }),
				createHide({ isHidden: false, isModifiedFromDefault: false })
			]);
			assert.strictEqual(result.actionIds.includes('resetThisMenu'), false);
		});
	});

	for (const contextMenu of [MenuId.TitleBarContext, undefined]) {
		test(contextMenu ? 'shows the configured context menu for a non-hideable submenu' : 'does not show an empty context menu for a non-hideable submenu', () => {
			let shown = 0;
			const toolBar = createToolBar(new TestTelemetryService(), { hiddenItemStrategy: HiddenItemStrategy.NoHide, contextMenu }, delegate => {
				shown++;
				assert.strictEqual(delegate.menuId, contextMenu);
				assert.deepStrictEqual(delegate.getActions(), []);
			});
			const submenu = new SubmenuItemAction({ title: 'Agents', submenu: MenuId.AgentsTitleBarControlMenu }, undefined, [toAction({ id: 'child', label: 'Child', run() { } })]);
			toolBar.setActions([submenu]);
			const target = toolBar.getItemElement(0);
			assert.ok(target);
			target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
			assert.strictEqual(shown, contextMenu ? 1 : 0);
		});
	}

	test('items that always show cannot be hidden, and list the items that can be', () => {
		const hidden = new Set(['optional2']);
		const createHideActions = (id: string): IMenuItemHide => ({
			get isHidden() { return hidden.has(id); },
			get isModifiedFromDefault() { return hidden.has(id); },
			hide: toAction({ id: `hide/${id}`, label: `Hide ${id}`, run: () => { hidden.add(id); } }),
			toggle: toAction({ id: `toggle/${id}`, label: id, checked: !hidden.has(id), run: () => { } }),
		});
		const createAction = (id: string) => new MenuItemAction({ id, title: id }, undefined, undefined, createHideActions(id), undefined, new class extends mock<IContextKeyService>() { }(), new class extends mock<ICommandService>() { }());
		// A submenu, which has no Configure Keybinding action: its context menu has only the items that can be hidden.
		const fixed = new SubmenuItemAction({ title: 'fixed', submenu: MenuId.CommandPalette }, createHideActions('fixed'), [toAction({ id: 'child', label: 'child', run: () => { } })]);
		let contextMenuActions: readonly string[] = [];
		const toolBar = createToolBar(new TestTelemetryService(), { hiddenItemStrategy: HiddenItemStrategy.Ignore, alwaysShownItems: [MenuId.CommandPalette.id], resetMenu: MenuId.ViewTitle }, delegate => {
			contextMenuActions = delegate.getActions().map(action => action instanceof Separator ? '---' : `${action.label}${action.checked ? ' (checked)' : ''}`);
		});
		toolBar.setActions([fixed, createAction('optional1'), createAction('optional2')]);
		const shown = [0, 1].map(index => toolBar.getItemAction(index)?.label);

		const rightClick = (index: number) => {
			toolBar.getItemElement(index)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
			return contextMenuActions;
		};

		assert.deepStrictEqual({ shown, onFixed: rightClick(0), onFixedAgain: rightClick(0), onOptional: rightClick(1) }, {
			shown: ['fixed', 'optional1'],
			onFixed: ['optional1 (checked)', 'optional2', '---', 'Reset Menu'],
			onFixedAgain: ['optional1 (checked)', 'optional2', '---', 'Reset Menu'],
			// The last optional item can be hidden, as the item that always shows remains.
			onOptional: ['Configure Keybinding', 'Hide optional1', '---', 'optional1 (checked)', 'optional2', '---', 'Reset Menu'],
		});
	});

	test('items that always show ignore a hidden state stored for them', () => {
		const hidden = new Set(['fixed', 'optional2']);
		const createHideActions = (id: string): IMenuItemHide => ({
			get isHidden() { return hidden.has(id); },
			get isModifiedFromDefault() { return hidden.has(id); },
			hide: toAction({ id: `hide/${id}`, label: `Hide ${id}`, run: () => { hidden.add(id); } }),
			toggle: toAction({ id: `toggle/${id}`, label: id, checked: !hidden.has(id), run: () => { } }),
		});
		const createAction = (id: string) => new MenuItemAction({ id, title: id }, undefined, undefined, createHideActions(id), undefined, new class extends mock<IContextKeyService>() { }(), new class extends mock<ICommandService>() { }());
		let contextMenuActions: readonly string[] = [];
		const toolBar = createToolBar(new TestTelemetryService(), { hiddenItemStrategy: HiddenItemStrategy.Ignore, alwaysShownItems: ['fixed'] }, delegate => {
			contextMenuActions = delegate.getActions().map(action => action instanceof Separator ? '---' : `${action.label}${action.checked ? ' (checked)' : ''}`);
		});
		toolBar.setActions([createAction('fixed'), createAction('optional1'), createAction('optional2')]);
		toolBar.getItemElement(1)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));

		assert.deepStrictEqual({ shown: [0, 1, 2].map(index => toolBar.getItemAction(index)?.label), contextMenu: contextMenuActions }, {
			shown: ['fixed', 'optional1', undefined],
			contextMenu: ['Configure Keybinding', 'Hide optional1', '---', 'optional1 (checked)', 'optional2'],
		});
	});

	test('the last optional item can be hidden next to an item that always shows and has no hide actions', () => {
		const hidden = new Set(['optional2']);
		const createHideActions = (id: string): IMenuItemHide => ({
			get isHidden() { return hidden.has(id); },
			get isModifiedFromDefault() { return hidden.has(id); },
			hide: toAction({ id: `hide/${id}`, label: `Hide ${id}`, run: () => { hidden.add(id); } }),
			toggle: toAction({ id: `toggle/${id}`, label: id, checked: !hidden.has(id), run: () => { } }),
		});
		const createAction = (id: string) => new MenuItemAction({ id, title: id }, undefined, undefined, createHideActions(id), undefined, new class extends mock<IContextKeyService>() { }(), new class extends mock<ICommandService>() { }());
		const fixed = toAction({ id: 'fixed', label: 'fixed', run: () => { } });
		let contextMenuActions: readonly string[] = [];
		const toolBar = createToolBar(new TestTelemetryService(), { hiddenItemStrategy: HiddenItemStrategy.Ignore, alwaysShownItems: ['fixed'] }, delegate => {
			contextMenuActions = delegate.getActions().map(action => action instanceof Separator ? '---' : `${action.label}${action.checked ? ' (checked)' : ''}${action.enabled ? '' : ' (disabled)'}`);
		});
		toolBar.setActions([fixed, createAction('optional1'), createAction('optional2')]);
		toolBar.getItemElement(1)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));

		assert.deepStrictEqual({ shown: [0, 1].map(index => toolBar.getItemAction(index)?.label), contextMenu: contextMenuActions }, {
			shown: ['fixed', 'optional1'],
			contextMenu: ['Configure Keybinding (disabled)', 'Hide optional1', '---', 'optional1 (checked)', 'optional2'],
		});
	});

	test('a submenu marked as always shown cannot be hidden, without being listed in the toolbar options', () => {
		const hidden = new Set(['fixed']);
		const createHideActions = (id: string): IMenuItemHide => ({
			get isHidden() { return hidden.has(id); },
			get isModifiedFromDefault() { return hidden.has(id); },
			hide: toAction({ id: `hide/${id}`, label: `Hide ${id}`, run: () => { hidden.add(id); } }),
			toggle: toAction({ id: `toggle/${id}`, label: id, checked: !hidden.has(id), run: () => { } }),
		});
		const fixed = new SubmenuItemAction({ title: 'fixed', submenu: MenuId.CommandPalette, isAlwaysShown: true }, createHideActions('fixed'), [toAction({ id: 'child', label: 'child', run: () => { } })]);
		const optional = new MenuItemAction({ id: 'optional', title: 'optional' }, undefined, undefined, createHideActions('optional'), undefined, new class extends mock<IContextKeyService>() { }(), new class extends mock<ICommandService>() { }());
		let contextMenuActions: readonly string[] = [];
		const toolBar = createToolBar(new TestTelemetryService(), {}, delegate => {
			contextMenuActions = delegate.getActions().map(action => action instanceof Separator ? '---' : `${action.label}${action.checked ? ' (checked)' : ''}`);
		});
		toolBar.setActions([fixed, optional]);
		toolBar.getItemElement(0)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));

		// Shown despite the hidden state stored for it, and its context menu lists only the items that can be hidden.
		assert.deepStrictEqual({ shown: [0, 1].map(index => toolBar.getItemAction(index)?.label), contextMenu: contextMenuActions }, {
			shown: ['fixed', 'optional'],
			contextMenu: ['optional (checked)'],
		});
	});

	test('keeps its context menu with the rendered items while a dropdown defers setActions', () => runWithFakedTimers({}, async () => {
		const createHideActions = (id: string): IMenuItemHide => ({
			isHidden: false,
			isModifiedFromDefault: false,
			hide: toAction({ id: `hide/${id}`, label: `Hide ${id}`, run: () => { } }),
			toggle: toAction({ id: `toggle/${id}`, label: id, checked: true, run: () => { } }),
		});
		const createAction = (id: string) => new MenuItemAction({ id, title: id }, undefined, undefined, createHideActions(id), undefined, new class extends mock<IContextKeyService>() { }(), new class extends mock<ICommandService>() { }());
		const more = toAction({ id: 'more', label: 'more', run: () => { } });
		let contextMenuActions: readonly string[] = [];
		let onHide: (() => void) | undefined;
		const toolBar = createToolBar(new TestTelemetryService(), {}, delegate => {
			contextMenuActions = delegate.getActions().map(action => action instanceof Separator ? '---' : `${action.label}${action.checked ? ' (checked)' : ''}`);
			onHide = () => delegate.onHide?.(false);
		});
		const snapshot = () => {
			toolBar.getItemElement(0)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
			return { shown: [0, 1].map(index => toolBar.getItemAction(index)?.label), contextMenu: contextMenuActions };
		};

		toolBar.setActions([createAction('old1'), createAction('old2')], [more]);
		const overflow = toolBar.getItemViewItem(toolBar.getItemsLength() - 1);
		assert.ok(overflow instanceof DropdownMenuActionViewItem);
		overflow.show();
		const closeOverflow = onHide;

		toolBar.setActions([createAction('new1'), createAction('new2')], [more]);
		const whileOpen = snapshot();

		closeOverflow?.();
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({ whileOpen, afterClose: snapshot() }, {
			whileOpen: { shown: ['old1', 'old2'], contextMenu: ['Configure Keybinding', 'Hide old1', '---', 'old1 (checked)', 'old2 (checked)'] },
			afterClose: { shown: ['new1', 'new2'], contextMenu: ['Configure Keybinding', 'Hide new1', '---', 'new1 (checked)', 'new2 (checked)'] },
		});
	}));
});

suite('MenuWorkbenchToolBar', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const toolBarMenuId = new MenuId('MenuWorkbenchToolBarResetTest');
	const submenuId = new MenuId('MenuWorkbenchToolBarResetTestSubmenu');

	function resetFromContextMenu(options: IMenuWorkbenchToolBarOptions): (readonly MenuId[])[] | 'no Reset Menu' {
		const resetCalls: (readonly MenuId[])[] = [];
		let shownActions: readonly IAction[] = [];
		const contextKeyService = new class extends mock<IContextKeyService>() { }();
		const commandService = new class extends mock<ICommandService>() { }();
		const createHide = (isHidden: boolean): IMenuItemHide => ({
			hide: toAction({ id: 'hide', label: 'Hide', run() { } }),
			toggle: toAction({ id: 'toggle', label: 'Toggle', checked: !isHidden, run() { } }),
			isHidden,
			isModifiedFromDefault: isHidden,
		});
		const other = new MenuItemAction({ id: 'other', title: 'Other' }, undefined, undefined, createHide(false), undefined, contextKeyService, commandService);
		// Hidden while inlined, so its hidden state is stored under the submenu.
		const inlined = new MenuItemAction({ id: 'inlined', title: 'Inlined' }, undefined, undefined, createHide(true), undefined, contextKeyService, commandService);
		const submenu = new SubmenuItemAction({ title: 'Submenu', submenu: submenuId }, createHide(false), [inlined]);
		const toolBar = disposables.add(new MenuWorkbenchToolBar($('div'), toolBarMenuId, {
			...options,
			toolbarOptions: { shouldInlineSubmenu: action => action.actions.length <= 1 },
			actionViewItemProvider: (action, viewItemOptions) => new ActionViewItem(undefined, action, viewItemOptions),
		},
			new class extends mock<IMenuService>() {
				override createMenu(): IMenu { return { onDidChange: Event.None, dispose() { }, getActions: () => [['navigation', [other, submenu]]] }; }
				override resetHiddenStates(ids?: readonly MenuId[]): void { resetCalls.push(ids!); }
			}(),
			contextKeyService,
			new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): void { shownActions = delegate.getActions?.() ?? []; }
			}(),
			new class extends mock<IKeybindingService>() {
				override lookupKeybinding() { return undefined; }
			}(),
			commandService,
			new TestTelemetryService(),
			new class extends mock<IActionViewItemService>() {
				override readonly onDidChange = Event.None;
				override lookUp() { return undefined; }
			}(),
			new class extends mock<IInstantiationService>() { }(),
		));
		toolBar.getItemElement(0)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		const resetAction = shownActions.find(a => a.id === 'resetThisMenu');
		resetAction?.run();
		return resetAction ? resetCalls : 'no Reset Menu';
	}

	test('Reset Menu also resets the hidden states of inlined submenus', () => {
		assert.deepStrictEqual({
			default: resetFromContextMenu({}),
			resetDisabled: resetFromContextMenu({ resetMenu: undefined }),
		}, {
			default: [[toolBarMenuId, submenuId]],
			resetDisabled: 'no Reset Menu',
		});
	});

	test('notifies menu item changes once a deferred update has rendered them', () => runWithFakedTimers({}, async () => {
		const contextKeyService = new class extends mock<IContextKeyService>() { }();
		const commandService = new class extends mock<ICommandService>() { }();
		const createAction = (id: string) => new MenuItemAction({ id, title: id }, undefined, undefined, undefined, undefined, contextKeyService, commandService);
		const onDidChangeMenu = disposables.add(new Emitter<IMenuChangeEvent>());
		const onDidChangeActionViewItems = disposables.add(new Emitter<MenuId>());
		let groups: [string, MenuItemAction[]][] = [['navigation', [createAction('primary1')]], ['more', [createAction('secondary')]]];
		const menu: IMenu = { onDidChange: onDidChangeMenu.event, dispose() { }, getActions: () => groups };
		const changeMenu = (newGroups: [string, MenuItemAction[]][]) => {
			groups = newGroups;
			onDidChangeMenu.fire({ menu, isStructuralChange: true, isToggleChange: false, isEnablementChange: false });
		};
		let onHide: (() => void) | undefined;
		const toolBar = disposables.add(new MenuWorkbenchToolBar($('div'), toolBarMenuId, {
			actionViewItemProvider: (action, viewItemOptions) => new ActionViewItem(undefined, action, viewItemOptions),
		},
			new class extends mock<IMenuService>() {
				override createMenu(): IMenu { return menu; }
			}(),
			contextKeyService,
			new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): void { onHide = () => delegate.onHide?.(false); }
			}(),
			new class extends mock<IKeybindingService>() {
				override lookupKeybinding() { return undefined; }
			}(),
			commandService,
			new TestTelemetryService(),
			new class extends mock<IActionViewItemService>() {
				override readonly onDidChange = onDidChangeActionViewItems.event;
				override lookUp() { return undefined; }
			}(),
			new class extends mock<IInstantiationService>() { }(),
		));
		// What the toolbar rendered when notified, as the pane composite title checks `isEmpty()`
		const notifications: (string | undefined)[] = [];
		let refreshed = false;
		disposables.add(toolBar.onDidChangeMenuItems(() => {
			notifications.push(toolBar.isEmpty() ? 'empty' : toolBar.getItemAction(0)?.label);
			if (!refreshed) {
				refreshed = true;
				toolBar.refresh();
			}
		}));
		const snapshot = () => ({
			notifications: [...notifications],
			items: Array.from({ length: toolBar.getItemsLength() }, (_, index) => toolBar.getItemAction(index)?.label),
		});

		changeMenu([['navigation', [createAction('primary2')]], ['more', [createAction('secondary')]]]);
		const closed = snapshot();

		const overflow = toolBar.getItemViewItem(toolBar.getItemsLength() - 1);
		assert.ok(overflow instanceof DropdownMenuActionViewItem);
		overflow.show();
		changeMenu([]);
		// Replaces the deferred update, which must still notify
		onDidChangeActionViewItems.fire(toolBarMenuId);
		const whileOpen = snapshot();

		onHide?.();
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({ closed, whileOpen, afterClose: snapshot() }, {
			closed: { notifications: ['primary2'], items: ['primary2', 'More Actions...'] },
			whileOpen: { notifications: ['primary2'], items: ['primary2', 'More Actions...'] },
			afterClose: { notifications: ['primary2', 'empty'], items: [] },
		});
	}));
});
