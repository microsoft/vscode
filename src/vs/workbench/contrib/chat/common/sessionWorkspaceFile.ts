/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { extUriBiasedIgnorePathCase, IExtUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';

/**
 * Whether a session belongs to a window's own workspace by the `.code-workspace` file the session records as created in
 * (its multi-root metadata), never by the folders they share:
 * - a window of a workspace file has only the sessions recorded in that same file;
 * - a window of a single folder has no session recorded in any workspace file, also one whose folders include its folder;
 * - otherwise, a session without a workspace file in a single-folder window, `undefined`: its folders decide.
 *
 * @param windowWorkspaceFile The `.code-workspace` file the window has open, `undefined` for a single-folder window.
 * @param sessionWorkspaceFile The workspace file the session records, `undefined` for a session created for folders alone.
 */
export function matchesWindowWorkspaceFile(windowWorkspaceFile: URI | undefined, sessionWorkspaceFile: URI | undefined, extUri: IExtUri = extUriBiasedIgnorePathCase): boolean | undefined {
	if (windowWorkspaceFile) {
		return !!sessionWorkspaceFile && extUri.isEqual(windowWorkspaceFile, sessionWorkspaceFile);
	}
	return sessionWorkspaceFile ? false : undefined;
}
