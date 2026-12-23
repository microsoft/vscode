/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { localize } from '../../../../nls.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { LayoutSettings } from '../../../services/layout/browser/layoutService.js';

export const NAMED_LAYOUTS_ENABLED_SETTING: string = LayoutSettings.NAMED_LAYOUTS;

export const NamedLayoutsEnabledContext = ContextKeyExpr.equals(`config.${NAMED_LAYOUTS_ENABLED_SETTING}`, true);

/**
 * The identifier of the default layout: the layout of the window when no named layout is active.
 */
export const DEFAULT_NAMED_LAYOUT_ID = 'default';

export const ActiveNamedLayoutContext = new RawContextKey<string>('activeNamedLayout', DEFAULT_NAMED_LAYOUT_ID, localize('activeNamedLayout', "The identifier of the active layout."));
export const HasNamedLayoutsContext = new RawContextKey<boolean>('hasNamedLayouts', false, localize('hasNamedLayouts', "Whether there are named layouts besides the default layout."));

export interface INamedLayout {
	readonly id: string;
	readonly name: string;
}

export const INamedLayoutsService = createDecorator<INamedLayoutsService>('namedLayoutsService');

/**
 * Named layouts are arrangements of the side bars, the panel and the editor groups of the main window,
 * with the view containers pinned to the bars of the side bars and the panel, and the parts and view
 * containers that view containers and views were moved to, that a window can switch between. Changes
 * made while a named layout is active belong to that layout: they are saved into it periodically while
 * the window is idle, when the window switches to another layout, when it closes, and on {@link saveLayout},
 * and the pinned view containers and the moved view containers and views as they change. While a named
 * layout is active, pinning or moving a view container, or moving a view, changes neither the other windows
 * of the profile nor the profile. A window that starts with a named layout active applies the layout as it
 * is stored, as other windows can have changed it. The default layout is the window's own layout while no
 * named layout is active, with the pinned view containers and the locations of view containers and views
 * of the profile. While named layouts are disabled, the layouts don't change, and the window has those of
 * the profile. Named layouts are the same in all profiles. A layout keeps the view containers and views
 * that a window doesn't have, such as those of extensions that are not installed in its profile, until the
 * window opens another view container in their part: they show where a window has them when the layout
 * applies, and so do those pinned to the bars, in their place, and they move where the layout has them.
 */
export interface INamedLayoutsService {

	readonly _serviceBrand: undefined;

	/**
	 * Fires when named layouts were created, renamed or deleted, in this or in another window.
	 */
	readonly onDidChangeLayouts: Event<void>;

	/**
	 * Fires when another layout became active in this window.
	 */
	readonly onDidChangeActiveLayout: Event<INamedLayout>;

	/**
	 * The default layout followed by the named layouts sorted by name.
	 */
	readonly layouts: readonly INamedLayout[];

	/**
	 * The layout that is active in this window.
	 */
	readonly activeLayout: INamedLayout;

	/**
	 * Creates a named layout from the current layout of this window and makes it the active layout. The layout
	 * that was active keeps what it saved last; the default layout keeps the current layout of the window.
	 * @returns the new layout, or undefined while named layouts are disabled.
	 */
	createLayout(name: string): Promise<INamedLayout | undefined>;

	/**
	 * Saves the active layout and applies the given layout to this window. Zen mode ends and a maximized editor group is restored first.
	 * The editors of the main window that are still open move back into the editor groups that they were in when the window of this
	 * workspace left the given layout last, if its editor grid applies.
	 * @returns whether the layout is active, which it is not when another window deleted it or named layouts are disabled.
	 */
	switchLayout(layout: INamedLayout): Promise<boolean>;

	/**
	 * Saves the changes of the active named layout.
	 * @returns false while named layouts are disabled.
	 */
	saveLayout(): Promise<boolean>;

	/**
	 * @returns whether the layout was renamed, which it is not when another window deleted it or named layouts are disabled.
	 */
	renameLayout(layout: INamedLayout, name: string): Promise<boolean>;

	/**
	 * Deletes a named layout. When it is active, the default layout is applied first, as when switching to it.
	 * @returns false while named layouts are disabled.
	 */
	deleteLayout(layout: INamedLayout): Promise<boolean>;
}
