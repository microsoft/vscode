/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { basename, IExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';

/**
 * What the Workspace editor notes about the folders of a workspace, under them, where it applies: folders of one
 * repository, a folder inside another, and a folder that is in no Git repository.
 *
 * @param repositoryOf What identifies the Git repository a folder is in (see `SessionWorkspaceFolderOwners.getRepositoryKey`):
 * `undefined` for a folder in none, `null` where that is not known, which notes nothing about it.
 */
export function getSessionWorkspaceFolderNotes(folders: readonly URI[], repositoryOf: (folder: URI) => string | undefined | null, extUri: IExtUri): string[] {
	const notes: string[] = [];
	const repositories = new Map<string, URI[]>();
	for (const folder of folders) {
		const repository = repositoryOf(folder);
		if (repository) {
			repositories.set(repository, [...repositories.get(repository) ?? [], folder]);
		}
	}
	for (const ofRepository of repositories.values()) {
		if (ofRepository.length > 1) {
			notes.push(localize('workspaceEditor.note.sameRepository', "These folders are in the same repository: {0}.", ofRepository.map(folder => basename(folder)).join(', ')));
		}
	}
	for (const folder of folders) {
		const parent = folders.find(other => other !== folder && !extUri.isEqual(other, folder) && extUri.isEqualOrParent(folder, other));
		if (parent) {
			notes.push(localize('workspaceEditor.note.inside', "{0} is already inside {1}.", basename(folder), basename(parent)));
		}
	}
	for (const folder of folders) {
		if (repositoryOf(folder) === undefined) {
			notes.push(localize('workspaceEditor.note.notInGit', "{0} is not in a Git repository: changes to it are made in place, as it cannot have a worktree.", basename(folder)));
		}
	}
	return notes;
}
