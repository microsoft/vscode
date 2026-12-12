/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { coalesce } from '../../../../base/common/arrays.js';
import { Limiter, Sequencer } from '../../../../base/common/async.js';
import { streamToBuffer, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { comparePaths } from '../../../../base/common/comparers.js';
import { ValueWithChangeEvent } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { posix, sep } from '../../../../base/common/path.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { FileSystemProviderCapabilities, FileType, IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IDirectoryDiff, parseDirectoryDiffSource } from '../../../common/editor/directoryDiff.js';
import { IMultiDiffSourceResolver, IMultiDiffSourceResolverService, IResolvedMultiDiffSource, MultiDiffEditorItem } from './multiDiffSourceResolverService.js';

const MAX_PARALLEL_FILE_OPERATIONS = 20;
const MAX_REPORTED_PATHS = 5;
const COMPARE_CHUNK_SIZE = 1024 * 1024;

/**
 * The files in a directory and its subdirectories.
 */
interface IDirectoryContents {

	/** All files by their path relative to the directory. */
	readonly files: Map<string, URI>;

	/** The relative paths of everything inside the directory that was not looked into. */
	readonly skippedPaths: string[];
}

/**
 * Resolves the files that differ between two directories. Files are matched by
 * their path relative to the directory, so a moved file shows as deleted and added.
 */
export class DirectoryMultiDiffSourceResolver implements IMultiDiffSourceResolver {

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
	) { }

	canHandleUri(uri: URI): boolean {
		return parseDirectoryDiffSource(uri) !== undefined;
	}

	async resolveDiffSource(uri: URI, token: CancellationToken): Promise<IResolvedMultiDiffSource> {
		const directories = parseDirectoryDiffSource(uri)!;
		const resources = new ValueWithChangeEvent<readonly MultiDiffEditorItem[]>(await this._compareDirectories(directories, token));
		const refreshSequencer = new Sequencer(); // a slow comparison must not replace the result of a later one

		return {
			resources,
			refresh: () => refreshSequencer.queue(async () => { resources.value = await this._compareDirectories(directories, token); })
		};
	}

	private async _compareDirectories({ original, modified }: IDirectoryDiff, token: CancellationToken): Promise<readonly MultiDiffEditorItem[]> {
		const [originalContents, modifiedContents] = await Promise.all([
			this._collectFiles(original, token),
			this._collectFiles(modified, token),
		]);

		// Anything that is only skipped on one side would wrongly show as added or deleted
		const skippedPaths = new Set([...originalContents.skippedPaths, ...modifiedContents.skippedPaths]);
		const isSkipped = (relativePath: string) => {
			for (let path = relativePath; path !== '.'; path = posix.dirname(path)) {
				if (skippedPaths.has(path)) {
					return true;
				}
			}
			return false;
		};
		const relativePaths = [...new Set([...originalContents.files.keys(), ...modifiedContents.files.keys()])]
			.filter(relativePath => !isSkipped(relativePath))
			.sort(compareRelativePaths);

		const limiter = new Limiter<void>(MAX_PARALLEL_FILE_OPERATIONS);
		const differingPaths = new Set<string>();
		try {
			await Promise.all(relativePaths.map(relativePath => limiter.queue(async () => {
				try {
					if (await this._isDifferent(originalContents.files.get(relativePath), modifiedContents.files.get(relativePath), token)) {
						differingPaths.add(relativePath);
					}
				} catch (error) {
					CancellationToken.throwIfCanceled(token);
					this._logService.error(`Cannot compare ${relativePath} in ${original.toString()} and ${modified.toString()}`, error);
					skippedPaths.add(relativePath);
				}
			})));
		} finally {
			limiter.dispose();
		}

		CancellationToken.throwIfCanceled(token); // not reporting for a diff that is no longer needed
		this._reportSkippedPaths([...skippedPaths].sort(compareRelativePaths));

		return relativePaths.filter(relativePath => differingPaths.has(relativePath)).map(relativePath => {
			const originalFile = originalContents.files.get(relativePath);
			const modifiedFile = modifiedContents.files.get(relativePath);

			return new MultiDiffEditorItem(originalFile, modifiedFile, modifiedFile, undefined, undefined, undefined, false /* not renamed, only in another directory */);
		});
	}

	/**
	 * Collects all files in the directory and its subdirectories. Fails if the directory itself cannot be read.
	 */
	private async _collectFiles(directory: URI, token: CancellationToken): Promise<IDirectoryContents> {
		const files = new Map<string, URI>();
		const skippedPaths: string[] = [];

		await this._fileService.activateProvider(directory.scheme);
		const provider = this._fileService.getProvider(directory.scheme);
		if (!provider) {
			throw new Error(`Cannot compare directory ${directory.toString()} without a file system provider`);
		}

		const limiter = new Limiter<[string, FileType][]>(MAX_PARALLEL_FILE_OPERATIONS);
		const collect = async (directory: URI, parentPath: string): Promise<void> => {

			// Not using `IFileService.resolve` because it hides that a directory cannot be read
			const entries = await limiter.queue(() => provider.readdir(directory));
			CancellationToken.throwIfCanceled(token);

			await Promise.all(entries.map(async ([name, type]) => {
				const resource = joinPath(directory, name);
				const relativePath = parentPath ? `${parentPath}/${name}` : name;
				if (type & FileType.File) {
					files.set(relativePath, resource);
				} else if (type === FileType.Directory) {
					try {
						await collect(resource, relativePath);
					} catch (error) {
						CancellationToken.throwIfCanceled(token);
						this._logService.error(`Cannot compare directory ${resource.toString()}`, error);
						skippedPaths.push(relativePath);
					}
				} else {
					// Links to directories can be cyclic, anything else has no content to compare
					this._logService.warn(`Not comparing ${resource.toString()} because it is neither a file nor a directory`);
					skippedPaths.push(relativePath);
				}
			}));
		};

		try {
			await collect(directory, '');
		} finally {
			limiter.dispose();
		}

		return { files, skippedPaths };
	}

	private _reportSkippedPaths(paths: readonly string[]): void {
		if (paths.length === 0) {
			return;
		}

		const names = paths.slice(0, MAX_REPORTED_PATHS).join(', ');
		this._notificationService.warn(paths.length > MAX_REPORTED_PATHS
			? localize('skippedPathsMore', "Some files and folders were not compared because they cannot be read or are links to folders: {0} and {1} more", names, paths.length - MAX_REPORTED_PATHS)
			: localize('skippedPaths', "Some files and folders were not compared because they cannot be read or are links to folders: {0}", names));
	}

	/**
	 * Whether the files differ or one of them does not exist. Fails if a file cannot be read.
	 */
	private async _isDifferent(original: URI | undefined, modified: URI | undefined, token: CancellationToken): Promise<boolean> {
		if (original && modified) {
			const [{ size: originalSize }, { size: modifiedSize }] = await Promise.all([this._fileService.stat(original), this._fileService.stat(modified)]);

			// Files can report no size although they have content
			if (!originalSize || !modifiedSize || originalSize === modifiedSize) {
				return !await this._isSameContent(original, modified, token);
			}
		}

		// The content does not matter but has to be readable to show the file
		await Promise.all(coalesce([original, modified]).map(file => this._readChunk(file, 0, 1, token)));

		return true;
	}

	private async _isSameContent(original: URI, modified: URI, token: CancellationToken): Promise<boolean> {

		// Read large files in chunks to not load them into memory, unless
		// a provider can only read entire files and would do so per chunk
		const canReadChunks = [original, modified].every(resource =>
			this._fileService.hasCapability(resource, FileSystemProviderCapabilities.FileReadStream) ||
			this._fileService.hasCapability(resource, FileSystemProviderCapabilities.FileOpenReadWriteClose));
		const chunkSize = canReadChunks ? COMPARE_CHUNK_SIZE : undefined;

		for (let position = 0; ; position += COMPARE_CHUNK_SIZE) {
			const [originalChunk, modifiedChunk] = await Promise.all([original, modified].map(file => this._readChunk(file, position, chunkSize, token)));
			if (!originalChunk.equals(modifiedChunk)) {
				return false;
			}
			if (chunkSize === undefined || originalChunk.byteLength < chunkSize) {
				return true; // reached the end
			}
		}
	}

	private async _readChunk(resource: URI, position: number, length: number | undefined, token: CancellationToken): Promise<VSBuffer> {
		CancellationToken.throwIfCanceled(token);
		const { value } = await this._fileService.readFileStream(resource, { position, length }, token);
		const chunk = await streamToBuffer(value);
		CancellationToken.throwIfCanceled(token); // the stream can end early

		return chunk;
	}
}

/**
 * Compares paths that are separated by slashes on all platforms.
 */
function compareRelativePaths(one: string, other: string): number {
	return comparePaths(one.replaceAll(posix.sep, sep), other.replaceAll(posix.sep, sep));
}

/**
 * Registers the {@link DirectoryMultiDiffSourceResolver}.
 */
export class DirectoryMultiDiffSourceResolverContribution extends Disposable {

	static readonly ID = 'workbench.contrib.directoryMultiDiffSourceResolver';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IMultiDiffSourceResolverService multiDiffSourceResolverService: IMultiDiffSourceResolverService,
	) {
		super();

		this._register(multiDiffSourceResolverService.registerResolver(instantiationService.createInstance(DirectoryMultiDiffSourceResolver)));
	}
}
