/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Path-case policy of a host's working-directory keys and scope ids for `file:` folders: `'ignoreCase'` when the host
 * folds path case, `'matchCase'` when it keeps it. Other schemes always fold.
 */
export type WorkingDirectoryKeyPolicy = 'ignoreCase' | 'matchCase';

/**
 * VS Code-owned session metadata holding the host's {@link WorkingDirectoryKeyPolicy}. Clients derive the keys of
 * folders the host has not recorded with it instead of their own OS. Older and non-VS Code hosts omit it; clients
 * then keep OS-biased keys. Namespaced so that an unrelated field of another host cannot change them.
 */
export const VSCODE_WORKING_DIRECTORY_KEY_POLICY_META_KEY = 'vscode.workingDirectoryKeyPolicy';

/** Reads the policy; a missing or unknown value is `undefined`. */
export function readWorkingDirectoryKeyPolicy(meta: Record<string, unknown> | undefined): WorkingDirectoryKeyPolicy | undefined {
	const value = meta?.[VSCODE_WORKING_DIRECTORY_KEY_POLICY_META_KEY];
	return value === 'ignoreCase' || value === 'matchCase' ? value : undefined;
}

/** Returns `meta` with `policy`; preserves every other entry. */
export function withWorkingDirectoryKeyPolicy(meta: Record<string, unknown> | undefined, policy: WorkingDirectoryKeyPolicy): Record<string, unknown> {
	return { ...meta, [VSCODE_WORKING_DIRECTORY_KEY_POLICY_META_KEY]: policy };
}
