/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { MenuId } from '../../../../../platform/actions/common/actions.js';

const persistentCommandIds = new Set<string>();

/**
 * Registers a command whose action in the toolbar of the last complete response keeps that toolbar visible without
 * hover or focus, also when other rows follow the response. Other toolbars show only on hover or focus, except the last
 * row's.
 */
export function registerPersistentChatResponseFooterCommand(commandId: string): IDisposable {
	persistentCommandIds.add(commandId);
	return toDisposable(() => persistentCommandIds.delete(commandId));
}

/**
 * Like {@link registerPersistentChatResponseFooterCommand}, for a submenu that the toolbar shows as a dropdown. A
 * submenu with a single action shows that action instead, so register its commands too.
 */
export function registerPersistentChatResponseFooterSubmenu(submenu: MenuId): IDisposable {
	// The ID of the submenu's `SubmenuItemAction`.
	return registerPersistentChatResponseFooterCommand(`submenuitem.${submenu.id}`);
}

/** Whether a response toolbar has an action that keeps the toolbar visible. */
export function hasPersistentChatResponseFooterAction(hasAction: (commandId: string) => boolean): boolean {
	for (const commandId of persistentCommandIds) {
		if (hasAction(commandId)) {
			return true;
		}
	}
	return false;
}
