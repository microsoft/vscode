/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';

const persistentCommandIds = new Set<string>();

/**
 * Registers a command whose action in the toolbar of the last complete response, also in one of its dropdowns, keeps
 * that toolbar visible without hover or focus, also when other rows follow the response. Other toolbars show only on
 * hover or focus, except the last row's.
 */
export function registerPersistentChatResponseFooterCommand(commandId: string): IDisposable {
	persistentCommandIds.add(commandId);
	return toDisposable(() => persistentCommandIds.delete(commandId));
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
