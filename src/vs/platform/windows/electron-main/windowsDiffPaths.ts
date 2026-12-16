/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IPath } from '../../window/common/window.js';
import { ISingleFolderWorkspaceIdentifier, isSingleFolderWorkspaceIdentifier, IWorkspaceIdentifier } from '../../workspace/common/workspace.js';

/**
 * A path to open that can be a workspace or folder.
 */
interface IPathWithWorkspace extends IPath {
	readonly workspace?: IWorkspaceIdentifier | ISingleFolderWorkspaceIdentifier;
	readonly isTypeGuessed?: boolean;
	readonly remoteAuthority?: string;
	readonly label?: string;
}

/**
 * Turns 2 folders to open into paths to diff. Returns any other paths as they are.
 *
 * A path whose type is only guessed can be either a file or a folder. It is also turned
 * into a path to diff because the window checks the type of these paths on its own.
 */
export function foldersToDiffPaths<T extends IPathWithWorkspace>(paths: T[]): (T | IPathWithWorkspace)[] {
	if (paths.length !== 2) {
		return paths;
	}

	const isFolder = (path: T) => isSingleFolderWorkspaceIdentifier(path.workspace);
	if (!paths.every(path => isFolder(path) || path.fileUri)) {
		return paths; // workspaces
	}

	const knownPaths = paths.filter(path => !path.isTypeGuessed);
	if (knownPaths.some(path => isFolder(path)) && knownPaths.some(path => !isFolder(path))) {
		return paths; // cannot compare a folder with a file
	}

	return paths.map(path => {
		if (!isSingleFolderWorkspaceIdentifier(path.workspace)) {
			return path;
		}

		const { workspace, type, exists, remoteAuthority, label } = path;
		return { fileUri: workspace.uri, type, exists, remoteAuthority, label };
	});
}
