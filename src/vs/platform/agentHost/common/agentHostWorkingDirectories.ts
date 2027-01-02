/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { StringSHA1 } from '../../../base/common/hash.js';
import { Schemas } from '../../../base/common/network.js';
import { extUriBiasedIgnorePathCase, IExtUri } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';

/** Whether `folder` names a local folder by its path alone: an absolute `file` URI without a query or fragment. */
export function isLocalFolderUri(folder: URI): boolean {
	return folder.scheme === Schemas.file && folder.path.startsWith('/') && !folder.query && !folder.fragment;
}

/**
 * Returns `true` when a session spans more than one effective working
 * directory (a *multi-root* session), and `false` otherwise — including when
 * the session has no working directories or exactly one.
 *
 * Callers pass the ordered set returned by
 * `IAgentConfigurationService.getEffectiveWorkingDirectories(session)` (index 0
 * is the primary). Multi-root change-reporting behavior is gated on this
 * predicate, so single-root and empty sessions keep their existing behavior.
 */
export function isMultiRootSession(workingDirectories: readonly string[] | undefined): boolean {
	return (workingDirectories?.length ?? 0) > 1;
}

/** Returns a stable identity for a single working directory, used to key per-folder state, using OS-biased path casing unless a comparison strategy is supplied. */
export function getWorkingDirectoryKey(workingDirectory: string, uriComparer: IExtUri = extUriBiasedIgnorePathCase): string {
	return uriComparer.getComparisonKey(URI.parse(workingDirectory));
}

/** Returns a stable identity for an effective folder/worktree set, using OS-biased path casing unless a comparison strategy is supplied. */
export function getWorkingDirectoryScopeId(workingDirectories: readonly string[], uriComparer: IExtUri = extUriBiasedIgnorePathCase): string {
	const keys = [...new Set(workingDirectories.map(directory => uriComparer.getComparisonKey(URI.parse(directory))))].sort();
	const sha1 = new StringSHA1();
	sha1.update(JSON.stringify(keys));
	return sha1.digest();
}

/**
 * Finds the deepest working directory that contains `resource`.
 */
export function findDeepestContainingWorkingDirectory(resource: URI, workingDirectories: readonly URI[]): URI | undefined {
	let deepestMatch: URI | undefined;
	for (const workingDirectory of workingDirectories) {
		if (extUriBiasedIgnorePathCase.isEqualOrParent(resource, workingDirectory) && (!deepestMatch || workingDirectory.path.length > deepestMatch.path.length)) {
			deepestMatch = workingDirectory;
		}
	}
	return deepestMatch;
}
