/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../files/common/files.js';
import { CANVAS_MANIFEST_FILE_NAME, CANVAS_MANIFEST_MAX_BYTES, ICanvasPackageManifest, parseCanvasManifest } from './canvasManifest.js';

/** A canvas package found on disk. */
export interface ICanvasPackage {
	readonly manifest: ICanvasPackageManifest;
	/** The package directory; also the working directory of its server. */
	readonly directory: URI;
	/** The resolved icon file, when the manifest declares one. */
	readonly iconUri?: URI;
}

/** A package that was found but not accepted. */
export interface ICanvasPackageProblem {
	/** The package directory the problem was found in. */
	readonly directory: URI;
	readonly message: string;
}

/** The outcome of {@link discoverCanvasPackages}. */
export interface ICanvasPackageDiscoveryResult {
	/** Valid packages in root order, then folder-name order, with duplicate ids removed. */
	readonly packages: readonly ICanvasPackage[];
	readonly problems: readonly ICanvasPackageProblem[];
}

/**
 * Finds canvas packages: every child folder of each root that contains a
 * `canvas.json`. Only reads manifests; never starts a process. Roots that do
 * not exist and child folders without a manifest are skipped silently. When
 * two packages share an id the first root wins and the later one is reported.
 */
export async function discoverCanvasPackages(fileService: IFileService, roots: readonly URI[], token: CancellationToken = CancellationToken.None): Promise<ICanvasPackageDiscoveryResult> {
	const packages: ICanvasPackage[] = [];
	const problems: ICanvasPackageProblem[] = [];
	const idOwners = new Map<string, URI>();

	for (const root of roots) {
		const children = await listChildFolders(fileService, root);
		for (const directory of children) {
			if (token.isCancellationRequested) {
				return { packages, problems };
			}
			const loaded = await loadPackage(fileService, directory);
			if (!loaded) {
				continue;
			}
			if (!loaded.canvasPackage) {
				problems.push({ directory, message: loaded.problem });
				continue;
			}
			const id = loaded.canvasPackage.manifest.id;
			const owner = idOwners.get(id);
			if (owner) {
				problems.push({ directory, message: `Canvas id "${id}" is already provided by ${owner.toString()}.` });
				continue;
			}
			idOwners.set(id, directory);
			packages.push(loaded.canvasPackage);
		}
	}
	return { packages, problems };
}

async function listChildFolders(fileService: IFileService, root: URI): Promise<URI[]> {
	try {
		const stat = await fileService.resolve(root);
		return (stat.children ?? [])
			.filter(child => child.isDirectory)
			.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
			.map(child => child.resource);
	} catch {
		return [];
	}
}

async function loadPackage(fileService: IFileService, directory: URI): Promise<{ readonly canvasPackage: ICanvasPackage; readonly problem?: undefined } | { readonly canvasPackage?: undefined; readonly problem: string } | undefined> {
	let text: string;
	try {
		const file = await fileService.readFile(URI.joinPath(directory, CANVAS_MANIFEST_FILE_NAME), { limits: { size: CANVAS_MANIFEST_MAX_BYTES } });
		text = file.value.toString();
	} catch (error) {
		const result = error instanceof Error ? toFileOperationResult(error) : undefined;
		if (result === FileOperationResult.FILE_NOT_FOUND || result === FileOperationResult.FILE_IS_DIRECTORY) {
			return undefined;
		}
		if (result === FileOperationResult.FILE_TOO_LARGE) {
			return { problem: `${CANVAS_MANIFEST_FILE_NAME} is larger than ${CANVAS_MANIFEST_MAX_BYTES / 1024} KiB.` };
		}
		return { problem: `${CANVAS_MANIFEST_FILE_NAME} could not be read: ${error instanceof Error ? error.message : String(error)}` };
	}

	const parsed = parseCanvasManifest(text);
	if (!parsed.manifest) {
		return { problem: `${CANVAS_MANIFEST_FILE_NAME} is invalid: ${parsed.problems.join(' ')}` };
	}
	const iconUri = parsed.manifest.icon === undefined ? undefined : URI.joinPath(directory, ...parsed.manifest.icon.split(/[\\/]/).filter(segment => segment.length > 0 && segment !== '.'));
	return { canvasPackage: { manifest: parsed.manifest, directory, iconUri } };
}
