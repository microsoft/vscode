/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../base/common/network.js';
import { basename, dirname, IExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IWorkspaceFolderCandidate } from '../workspaceRail/addSessionWorkspace.js';

/** What the user typed to add a folder to a workspace: the path of a folder, or a repository to clone. */
export type SessionWorkspaceFolderInput =
	| { readonly kind: 'path'; readonly path: string }
	| { readonly kind: 'repository'; readonly url: string; readonly name: string };

/** A repository by its URL, as Git takes it: with a scheme, or as `user@host:path`. */
const REPOSITORY_URL = /^(?:(?:https?|ssh|git):\/\/|[\w.-]+@[\w.-]+:)/i;
/** A repository on GitHub by its owner and name, such as `microsoft/vscode`. */
const GITHUB_REPOSITORY = /^(?<owner>[\w.-]+)\/(?<repository>[\w.-]+)$/;
/** Text in quotes, as a path is copied on Windows. */
const QUOTED = /^(?<quote>["'])(?<text>.*)\k<quote>$/;
/** The separators at the end of a path, but not those of a root such as `/` or `C:\`. */
const TRAILING_SEPARATORS = /(?<=[^\\/:])[\\/]+$/;
/** A name of dots only, which is a folder itself or the one it is in, not a name on GitHub. */
const DOTS = /^\.+$/;

/**
 * Reads what the user typed to add a folder to a workspace. A URL, and an owner and name such as `microsoft/vscode`, is
 * a repository to clone, the latter on GitHub. Anything else is the path of a folder, which only an absolute path, or
 * one in the user's home as `~`, names. `undefined` for nothing typed.
 */
export function parseSessionWorkspaceFolderInput(value: string): SessionWorkspaceFolderInput | undefined {
	// As a path is copied or completed elsewhere: in quotes, or with a separator at its end, which names the same folder
	const text = (QUOTED.exec(value.trim())?.groups?.text ?? value.trim()).trim().replace(TRAILING_SEPARATORS, '');
	if (!text) {
		return undefined;
	}
	const name = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/:]/).at(-1)?.replace(/\.git$/i, '') ?? '';
	if (REPOSITORY_URL.test(text)) {
		return { kind: 'repository', url: text, name: name(text) };
	}
	const gitHub = GITHUB_REPOSITORY.exec(text)?.groups;
	// Not a path relative to a folder, such as `./docs` or `docs/..`
	if (gitHub && !DOTS.test(gitHub.owner) && !DOTS.test(gitHub.repository)) {
		const repository = name(gitHub.repository);
		return { kind: 'repository', url: `https://github.com/${gitHub.owner}/${repository}.git`, name: repository };
	}
	return { kind: 'path', path: text };
}

/**
 * The folders a workspace is offered to add, each once, in the order of `sources`: none it has already, and once it has
 * a folder only those of the same host, as a workspace is of one host; before that, only folders on this computer.
 */
export function getSessionWorkspaceFolderSuggestions(folders: readonly URI[], sources: readonly (readonly IWorkspaceFolderCandidate[])[], extUri: IExtUri): IWorkspaceFolderCandidate[] {
	const host = folders.at(0);
	const seen = new Set(folders.map(folder => extUri.getComparisonKey(folder)));
	const suggestions: IWorkspaceFolderCandidate[] = [];
	for (const candidate of sources.flat()) {
		const key = extUri.getComparisonKey(candidate.folder);
		const sameHost = host ? candidate.folder.scheme === host.scheme && candidate.folder.authority === host.authority : candidate.folder.scheme === Schemas.file;
		if (sameHost && !seen.has(key)) {
			seen.add(key);
			suggestions.push(candidate);
		}
	}
	return suggestions;
}

/** The folders whose other repositories a workspace is offered: those that `folders` are in, each once, the first ones only. */
export function getSiblingRepositoryParents(folders: readonly URI[], extUri: IExtUri, limit: number): URI[] {
	const parents: URI[] = [];
	for (const folder of folders) {
		const parent = dirname(folder);
		// A folder at the root has no folder that it is in
		if (!extUri.isEqual(parent, folder) && !parents.some(other => extUri.isEqual(other, parent))) {
			parents.push(parent);
		}
	}
	return parents.slice(0, limit);
}

/** A folder as a workspace is offered it, named after itself. */
export function toWorkspaceFolderCandidate(folder: URI): IWorkspaceFolderCandidate {
	return { folder, label: basename(folder) };
}
