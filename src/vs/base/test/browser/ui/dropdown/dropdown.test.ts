/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IContextMenuDelegate, IContextMenuProvider } from '../../../../browser/contextmenu.js';
import { $ } from '../../../../browser/dom.js';
import { contextViewMenuCloseAnimation, CONTEXT_VIEW_MENU_MOTION_CLASS, IContextViewCloseAnimation } from '../../../../browser/ui/contextview/contextview.js';
import { DropdownMenu, IActionProvider } from '../../../../browser/ui/dropdown/dropdown.js';
import { Action, IAction } from '../../../../common/actions.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('DropdownMenu', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('applies menu motion by default and preserves overrides', () => {
		const delegates: IContextMenuDelegate[] = [];
		const contextMenuProvider: IContextMenuProvider = {
			showContextMenu: delegate => delegates.push(delegate)
		};
		const customCloseAnimation: IContextViewCloseAnimation = {
			className: 'custom-closing',
			duration: 42
		};

		const defaultContainer = $('.default');
		disposables.add(toDisposable(() => defaultContainer.remove()));
		disposables.add(new DropdownMenu(defaultContainer, {
			contextMenuProvider,
			actions: [disposables.add(new Action('default', 'Default'))],
			menuClassName: 'custom-menu'
		})).show();

		const overriddenContainer = $('.overridden');
		disposables.add(toDisposable(() => overriddenContainer.remove()));
		disposables.add(new DropdownMenu(overriddenContainer, {
			contextMenuProvider,
			actions: [disposables.add(new Action('overridden', 'Overridden'))],
			menuClassName: CONTEXT_VIEW_MENU_MOTION_CLASS,
			closeAnimation: customCloseAnimation
		})).show();

		assert.deepStrictEqual(delegates.map(delegate => ({
			menuClassName: delegate.getMenuClassName?.(),
			closeAnimation: delegate.closeAnimation
		})), [{
			menuClassName: `custom-menu ${CONTEXT_VIEW_MENU_MOTION_CLASS}`,
			closeAnimation: contextViewMenuCloseAnimation
		}, {
			menuClassName: CONTEXT_VIEW_MENU_MOTION_CLASS,
			closeAnimation: customCloseAnimation
		}]);
	});

	test('hides again when there are no actions to show, after visibility listeners could provide them', () => {
		const shownMenus: string[][] = [];
		const contextMenuProvider: IContextMenuProvider = {
			showContextMenu: delegate => shownMenus.push(delegate.getActions().map(action => action.id))
		};
		const createDropdown = (actionProvider: IActionProvider) => {
			const container = $('.dropdown');
			disposables.add(toDisposable(() => container.remove()));
			const dropdown = disposables.add(new DropdownMenu(container, { contextMenuProvider, actionProvider }));
			const visibility: boolean[] = [];
			disposables.add(dropdown.onDidChangeVisibility(visible => visibility.push(visible)));
			return { container, dropdown, visibility };
		};

		const empty = createDropdown({ getActions: () => [] });
		empty.dropdown.show();
		empty.dropdown.show();

		// Provides its actions only once it is shown
		let lazyActions: IAction[] = [];
		let getActionsCalls = 0;
		const lazy = createDropdown({ getActions: () => { getActionsCalls++; return lazyActions; } });
		disposables.add(lazy.dropdown.onDidChangeVisibility(visible => lazyActions = visible ? [disposables.add(new Action('lazy', 'Lazy'))] : []));
		lazy.dropdown.show();

		const state = ({ container, dropdown, visibility }: ReturnType<typeof createDropdown>) => ({
			visibility,
			isVisible: dropdown.isVisible(),
			active: !!container.querySelector('.active'),
		});
		assert.deepStrictEqual({ empty: state(empty), lazy: state(lazy), getActionsCalls, shownMenus }, {
			empty: { visibility: [true, false, true, false], isVisible: false, active: false },
			lazy: { visibility: [true], isVisible: true, active: true },
			getActionsCalls: 1,
			shownMenus: [['lazy']],
		});
	});
});
