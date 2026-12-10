/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';

/**
 * The folders a new session in `defaultFolder` is asked to work in: its explicit folders, else its workspace
 * configuration's, else the default folder alone. Each list puts the session's default folder first.
 */
export function getRequestedSessionFolders(defaultFolder: URI, folders: readonly URI[] | undefined, workspaceFolders: readonly URI[] | undefined): readonly URI[] {
	return folders ?? workspaceFolders ?? [defaultFolder];
}

/** Whether `index` is that of the default folder of a session or chat: its first, which it is created in and keeps. */
export function isDefaultFolderIndex(index: number): boolean {
	return index === 0;
}
