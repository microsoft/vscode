/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, getActiveElement } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Action, Separator } from '../../../../base/common/actions.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { MenuItemAction } from '../../../actions/common/actions.js';
import { NullCommandService } from '../../../commands/test/common/nullCommandService.js';
import { ContextMenuHandler } from '../../browser/contextMenuHandler.js';
import { IContextViewDelegate, IContextViewService } from '../../browser/contextView.js';
import { ContextViewDOMPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { MockContextKeyService, MockKeybindingService } from '../../../keybinding/test/common/mockKeybindingService.js';
import { TestNotificationService } from '../../../notification/test/common/testNotificationService.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';

suite('ContextMenuHandler', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * Appends a fixed-position element at the top of the page. Elements appended to the end of the body can be below the
	 * fold, and focusing them, or the menu shown in them, would scroll the page for the test files that run after this one.
	 */
	function appendFixed<T extends HTMLElement>(element: T): T {
		element.style.position = 'fixed';
		element.style.top = '0';
		element.style.left = '0';
		mainWindow.document.body.appendChild(element);
		store.add(toDisposable(() => element.remove()));
		return element;
	}

	test('uses menu selection colors instead of list hover colors (#300372)', () => {
		const container = appendFixed($('div'));
		container.style.setProperty('--vscode-menu-foreground', '#dddddd');
		container.style.setProperty('--vscode-menu-selectionForeground', '#ffffff');
		container.style.setProperty('--vscode-menu-selectionBackground', '#264f78');
		container.style.setProperty('--vscode-list-hoverForeground', '#000000');
		container.style.setProperty('--vscode-list-hoverBackground', '#cccccc');

		const contextViewService = upcastPartial<IContextViewService>({
			showContextView: delegate => {
				store.add(delegate.render(container));
				delegate.focus?.();
				return { close: () => delegate.onHide?.() };
			},
		});
		const handler = new ContextMenuHandler(contextViewService, NullTelemetryService, new TestNotificationService(), new MockKeybindingService());
		handler.showContextMenu({
			getAnchor: () => container,
			getActions: () => [store.add(new Action('first', 'First'))],
			autoSelectItem: true,
		});

		const selectedItem = getActiveElement();
		assert.ok(selectedItem && selectedItem.matches('.action-menu-item'));
		const selectionColors = () => {
			const { color, backgroundColor } = mainWindow.getComputedStyle(selectedItem);
			return { color, backgroundColor };
		};

		const customized = selectionColors();
		container.style.removeProperty('--vscode-menu-selectionForeground');
		assert.deepStrictEqual({ customized, withoutSelectionForeground: selectionColors() }, {
			customized: { color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(38, 79, 120)' },
			withoutSelectionForeground: { color: 'rgb(221, 221, 221)', backgroundColor: 'rgb(38, 79, 120)' },
		});
	});

	for (const [selection, expected] of [
		[undefined, undefined],
		[false, undefined],
		[true, 'First'],
		[0, 'First'],
		[2, 'Second'],
		[-1, undefined],
		[NaN, undefined],
		[Infinity, undefined],
		[-Infinity, undefined],
		[0.5, undefined],
		[3, undefined],
	] as const) {
		test(`normalizes HTML menu selection ${selection} to ${expected}`, () => {
			const container = appendFixed($('div'));
			const contextViewService = upcastPartial<IContextViewService>({
				showContextView: delegate => {
					store.add(delegate.render(container));
					delegate.focus?.();
					return { close: () => delegate.onHide?.() };
				},
			});
			const handler = new ContextMenuHandler(contextViewService, NullTelemetryService, new TestNotificationService(), new MockKeybindingService());
			const actions = [store.add(new Action('first', 'First')), new Separator(), store.add(new Action('second', 'Second'))];
			handler.showContextMenu({
				getAnchor: () => container,
				getActions: () => actions,
				autoSelectItem: selection,
			});

			assert.strictEqual(getActiveElement()?.closest('.action-item')?.textContent, expected);
		});
	}

	suite('popover hosting', () => {
		function showMenu(domPosition: ContextViewDOMPosition | undefined, hostAsPopover: boolean | undefined) {
			const container = appendFixed($('div'));
			const previous = appendFixed($('input')) as HTMLInputElement;
			previous.focus();
			const delegates: IContextViewDelegate[] = [];
			let close: () => void = () => { };
			const contextViewService = upcastPartial<IContextViewService>({
				showContextView: delegate => {
					delegates.push(delegate);
					store.add(delegate.render(container, domPosition === undefined ? undefined : { domPosition }));
					delegate.focus?.();
					close = () => delegate.onHide?.();
					return { close };
				},
				hideContextView: () => close(),
			});
			const handler = new ContextMenuHandler(contextViewService, NullTelemetryService, new TestNotificationService(), new MockKeybindingService());
			const actions = [store.add(new Action('first', 'First'))];
			handler.showContextMenu({
				getAnchor: () => container,
				getActions: () => actions,
				hostAsPopover,
			});
			const focusInMenu = container.contains(getActiveElement());
			const hasBlock = !!container.querySelector('.context-view-block');
			close();
			return {
				hostAsPopover: delegates.map(d => d.hostAsPopover),
				hasBlock,
				focusInMenu,
				focusReturned: getActiveElement() === previous,
			};
		}

		test('passes hostAsPopover to the context view and renders no mouse block or focus return when hosted as a popover', () => {
			assert.deepStrictEqual(showMenu(ContextViewDOMPosition.POPOVER, true), {
				hostAsPopover: [true],
				hasBlock: false,
				focusInMenu: true,
				focusReturned: false
			});
			assert.deepStrictEqual(showMenu(ContextViewDOMPosition.POPOVER_SHADOW, true).hasBlock, false);
		});

		test('keeps the mouse block and focus return when a requested popover falls back to a fixed position', () => {
			assert.deepStrictEqual(showMenu(ContextViewDOMPosition.FIXED, true), {
				hostAsPopover: [true],
				hasBlock: true,
				focusInMenu: true,
				focusReturned: true
			});
		});

		test('keeps the legacy mouse block and focus return when not hosted as a popover', () => {
			for (const domPosition of [undefined, ContextViewDOMPosition.FIXED, ContextViewDOMPosition.ABSOLUTE]) {
				assert.deepStrictEqual(showMenu(domPosition, undefined), {
					hostAsPopover: [undefined],
					hasBlock: true,
					focusInMenu: true,
					focusReturned: true
				});
			}
		});

	});

	test('shows the group titles of menu actions as headers and still selects the requested action', () => {
		const container = appendFixed($('div'));
		const contextViewService = upcastPartial<IContextViewService>({
			showContextView: delegate => {
				store.add(delegate.render(container));
				delegate.focus?.();
				return { close: () => delegate.onHide?.() };
			},
		});
		const handler = new ContextMenuHandler(contextViewService, NullTelemetryService, new TestNotificationService(), new MockKeybindingService());
		const action = (id: string, title: string, groupTitle: string) => new MenuItemAction({ id, title }, undefined, { groupTitle }, undefined, undefined, new MockContextKeyService(), NullCommandService);
		const actions = [action('first', 'First', 'Recent'), new Separator(), action('second', 'Second', 'Discover More')];
		handler.showContextMenu({
			getAnchor: () => container,
			getActions: () => actions,
			autoSelectItem: 2,
		});

		assert.deepStrictEqual({
			rows: Array.from(container.querySelectorAll('.actions-container > .action-item'), row => row.querySelector('.menu-header-title')?.textContent ?? row.querySelector('.action-label')?.textContent),
			focused: getActiveElement()?.closest('.action-item')?.textContent,
		}, {
			rows: ['Recent', 'First', 'Discover More', 'Second'],
			focused: 'Second',
		});
	});
});
