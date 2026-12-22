/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { basename, IExtUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ISessionChangesetFolderFailure, ISessionFolder, ISessionGitRepository, ISessionRepository, SessionRepositoryKind } from '../../../services/sessions/common/session.js';

/**
 * The name of `repository`, found in `folder`: the folder's name when the repository is the folder's own and its root
 * is the folder, else the name of its root. The Changes and the new-session pickers name repositories by it.
 */
export function getSessionRepositoryName(repository: ISessionRepository, folder: ISessionFolder, extUri: IExtUri): string {
	return repository.kind === SessionRepositoryKind.Folder && extUri.isEqual(repository.root, folder.workingDirectory)
		? folder.name
		: basename(repository.root);
}

/** A repository the Changes of a session of several repositories are grouped by, or a folder that is in none. */
export interface IChangesRepository {
	/** The repository's root, or the folder's working directory for a folder in no repository. */
	readonly root: URI;
	/** The working directory of the first session folder the repository is in, whose scope is the repository's. */
	readonly folder: URI;
	/** The working directories of all session folders in the repository, in folder order, starting with {@link folder}. */
	readonly folders: readonly URI[];
	readonly name: string;
	/** Where a repository found in a folder is, relative to that folder. */
	readonly description: string | undefined;
	/** `undefined` for a folder in no repository. */
	readonly kind: SessionRepositoryKind | undefined;
	readonly gitRepository: ISessionGitRepository | undefined;
}

/** The items of one repository, or of no repository (`undefined`): those outside every repository. */
export interface IChangesRepositoryGroup<T> {
	readonly repository: IChangesRepository | undefined;
	readonly items: readonly T[];
	/** Why the repository's changes could not be computed, which leaves them out. */
	readonly failure: ISessionChangesetFolderFailure | undefined;
}
