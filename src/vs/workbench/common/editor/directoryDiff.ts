/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { coalesce } from '../../../base/common/arrays.js';
import { basename, removeTrailingPathSeparator } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { FileType, IFileService } from '../../../platform/files/common/files.js';
import { IPathData } from '../../../platform/window/common/window.js';
import { IResourceMultiDiffEditorInput } from '../editor.js';

const DIRECTORY_DIFF_SCHEME = 'directory-multi-diff-source';

/**
 * The two directories that are compared with each other in a multi diff editor.
 */
export interface IDirectoryDiff {
	readonly original: URI;
	readonly modified: URI;
}

/**
 * The serialized form of {@link IDirectoryDiff} in the query of a multi diff source.
 */
interface IDirectoryDiffUriFields {
	readonly original: string;
	readonly modified: string;
}

/**
 * Returns the multi diff source that identifies the comparison of two directories.
 */
export function toDirectoryDiffSource({ original, modified }: IDirectoryDiff): URI {
	return URI.from({
		scheme: DIRECTORY_DIFF_SCHEME,
		query: JSON.stringify({
			original: removeTrailingPathSeparator(original).toString(),
			modified: removeTrailingPathSeparator(modified).toString()
		} satisfies IDirectoryDiffUriFields)
	});
}

/**
 * Returns the directories that are compared by a multi diff source created
 * with {@link toDirectoryDiffSource} or `undefined` for any other resource.
 */
export function parseDirectoryDiffSource(source: URI | undefined): IDirectoryDiff | undefined {
	if (source?.scheme !== DIRECTORY_DIFF_SCHEME) {
		return undefined;
	}

	try {
		const fields: Partial<IDirectoryDiffUriFields> | null = JSON.parse(source.query);
		if (typeof fields?.original === 'string' && typeof fields.modified === 'string') {
			return { original: URI.parse(fields.original), modified: URI.parse(fields.modified) };
		}
	} catch {
		// not a valid directory diff source
	}

	return undefined;
}

/**
 * Returns an editor that compares the two provided paths if both of them are
 * directories. Returns `undefined` otherwise, so that callers can compare the
 * paths as files.
 */
export async function pathsToDirectoryDiffEditor(paths: readonly IPathData[] | undefined, fileService: IFileService): Promise<IResourceMultiDiffEditorInput | undefined> {
	if (paths?.length !== 2) {
		return undefined;
	}

	const { resources, directories } = await resolveDirectories(paths, fileService);
	if (directories.size !== 2) {
		return undefined;
	}

	const [original, modified] = resources;

	return {
		multiDiffSource: toDirectoryDiffSource({ original, modified }),
		label: localize('directoryDiffLabel', "{0} ↔ {1}", basename(original), basename(modified)),
		options: { pinned: true, forceReload: true /* compare again if the diff is still open */ }
	};
}

/**
 * Returns the resources of the editor that opens when comparing the provided paths.
 * A directory that is compared with a file is left out because it cannot be opened.
 */
export async function pathsToDiffToResources(paths: readonly IPathData[], fileService: IFileService): Promise<URI[]> {
	const { resources, directories } = await resolveDirectories(paths, fileService);

	if (directories.size === 2) {
		const [original, modified] = resources;
		return [toDirectoryDiffSource({ original, modified })];
	}

	return resources.filter(resource => !directories.has(resource));
}

async function resolveDirectories(paths: readonly IPathData[], fileService: IFileService): Promise<{ resources: URI[]; directories: Set<URI> }> {
	const directories = new Set<URI>();
	const resources = coalesce(await Promise.all(paths.map(async path => {
		const resource = URI.revive(path.fileUri);
		if (resource && await isDirectory(resource, path.type, fileService)) {
			directories.add(resource);
		}
		return resource;
	})));

	return { resources, directories };
}

/**
 * Whether the resource is a directory, looked up unless the type is known.
 */
async function isDirectory(resource: URI, type: FileType | undefined, fileService: IFileService): Promise<boolean> {
	if (typeof type === 'number') {
		return type === FileType.Directory;
	}

	try {
		return await fileService.canHandleResource(resource) && (await fileService.stat(resource)).isDirectory;
	} catch {
		return false; // does not exist
	}
}
