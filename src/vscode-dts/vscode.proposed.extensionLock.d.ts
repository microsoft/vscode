/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {

	// https://github.com/microsoft/vscode/issues/352800

	export interface ExtensionContext {
		/**
		 * Run the given callback while holding a lock that is private to this extension. Only one
		 * callback runs at a time across all windows of the editor, other calls wait for their turn.
		 *
		 * The lock is released when the promise the callback returned is resolved or rejected, or
		 * when the extension host exits.
		 *
		 * *Note* that the lock is not shared across machines.
		 *
		 * *Note* that the callback must not wait for another `withLock` call, because that call
		 * only runs after the callback has finished.
		 *
		 * @param task A callback returning a promise. The provided {@linkcode CancellationToken} is
		 * cancelled when the callback should wrap up, e.g. because this extension is about to be
		 * deactivated.
		 * @returns The thenable the task-callback returned.
		 */
		withLock<R>(task: (token: CancellationToken) => Thenable<R>): Thenable<R>;
	}
}
