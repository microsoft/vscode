/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import { workspace, Uri, Disposable, Event, EventEmitter, window, FileSystemProvider, FileChangeEvent, FileStat, FileType, FileChangeType, FileSystemError, LogOutputChannel } from 'vscode';
import { debounce, throttle } from './decorators';
import { fromGitUri, GitUriParams, toGitUri } from './uri';
import { Model, ModelChangeEvent, OriginalResourceChangeEvent } from './model';
import { filterEvent, eventToPromise, isDescendant, pathEquals, EmptyDisposable } from './util';
import { Repository } from './repository';

interface CacheRow {
	uri: Uri;
	timestamp: number;
}

const THREE_MINUTES = 1000 * 60 * 3;
const FIVE_MINUTES = 1000 * 60 * 5;

function sanitizeRef(ref: string, path: string, submoduleOf: string | undefined, repository: Repository): string {
	if (ref === '~') {
		const fileUri = Uri.file(path);
		const uriString = fileUri.toString();
		const [indexStatus] = repository.indexChanges.filter(r => r.resourceUri.toString() === uriString);
		return indexStatus ? '' : 'HEAD';
	}

	if (/^~\d$/.test(ref)) {
		return `:${ref[1]}`;
	}

	// Submodule HEAD
	if (submoduleOf && (ref === 'index' || ref === 'wt')) {
		return 'HEAD';
	}

	return ref;
}

export class GitFileSystemProvider implements FileSystemProvider {

	private _onDidChangeFile = new EventEmitter<FileChangeEvent[]>();
	readonly onDidChangeFile: Event<FileChangeEvent[]> = this._onDidChangeFile.event;

	private changedRepositoryRoots = new Set<string>();
	private cache = new Map<string, CacheRow>();
	private mtime = new Date().getTime();
	private disposables: Disposable[] = [];

	constructor(private readonly model: Model, private readonly logger: LogOutputChannel) {
		const cleanupHandle = setInterval(() => this.cleanup(), FIVE_MINUTES);

		this.disposables.push(
			model.onDidChangeRepository(this.onDidChangeRepository, this),
			model.onDidChangeOriginalResource(this.onDidChangeOriginalResource, this),
			workspace.registerFileSystemProvider('git', this, { isReadonly: true, isCaseSensitive: true }),
			new Disposable(() => clearInterval(cleanupHandle)),
		);
	}

	private onDidChangeRepository({ repository }: ModelChangeEvent): void {
		this.changedRepositoryRoots.add(repository.root);
		this.eventuallyFireChangeEvents();
	}

	private onDidChangeOriginalResource({ uri }: OriginalResourceChangeEvent): void {
		if (uri.scheme !== 'file') {
			return;
		}

		const diffOriginalResourceUri = toGitUri(uri, '~',);
		const quickDiffOriginalResourceUri = toGitUri(uri, '', { replaceFileExtension: true });

		this.mtime = new Date().getTime();
		this._onDidChangeFile.fire([
			{ type: FileChangeType.Changed, uri: diffOriginalResourceUri },
			{ type: FileChangeType.Changed, uri: quickDiffOriginalResourceUri }
		]);
	}

	@debounce(1100)
	private eventuallyFireChangeEvents(): void {
		this.fireChangeEvents();
	}

	@throttle
	private async fireChangeEvents(): Promise<void> {
		if (!window.state.focused) {
			const onDidFocusWindow = filterEvent(window.onDidChangeWindowState, e => e.focused);
			await eventToPromise(onDidFocusWindow);
		}

		const events: FileChangeEvent[] = [];

		for (const { uri } of this.cache.values()) {
			const fsPath = uri.fsPath;

			for (const root of this.changedRepositoryRoots) {
				if (isDescendant(root, fsPath)) {
					events.push({ type: FileChangeType.Changed, uri });
					break;
				}
			}
		}

		if (events.length > 0) {
			this.mtime = new Date().getTime();
			this._onDidChangeFile.fire(events);
		}

		this.changedRepositoryRoots.clear();
	}

	private cleanup(): void {
		const now = new Date().getTime();
		const cache = new Map<string, CacheRow>();
		// A loaded Git document needs change events even when its file is not open, for example when the Source Control
		// view compares the index with HEAD.
		const loadedDocuments = new Set(workspace.textDocuments.map(d => d.uri.toString()));

		for (const row of this.cache.values()) {
			const { path } = fromGitUri(row.uri);
			const isOpen = loadedDocuments.has(row.uri.toString()) || workspace.textDocuments
				.filter(d => d.uri.scheme === 'file')
				.some(d => pathEquals(d.uri.fsPath, path));

			if (isOpen || now - row.timestamp < THREE_MINUTES) {
				cache.set(row.uri.toString(), row);
			} else {
				// TODO: should fire delete events?
			}
		}

		this.cache = cache;
	}

	private async getOrOpenRepository(uri: string | Uri): Promise<Repository | undefined> {
		let repository = this.model.getRepository(uri);
		const fsPath = typeof uri === 'string' ? uri : fromGitUri(uri).path;
		if (repository && !this.model.workspaceFolderRepositories.isOpeningLocationOf(fsPath)) {
			return repository;
		}

		// The repository of a location that a workspace folder switched to (ex: another worktree) can still be opening,
		// while the open repository of the resource is the one of a location that contains it
		await this.model.workspaceFolderRepositories.whenLocationsOpened();
		repository = this.model.getRepository(uri);
		if (repository) {
			return repository;
		}

		// In case of the empty window, or the agent sessions window, no repositories are open
		// so we need to explicitly open a repository before we can serve git content for the
		// given git resource.
		if (workspace.workspaceFolders === undefined || workspace.isAgentManaged) {
			this.logger.info(`[GitFileSystemProvider][getOrOpenRepository] Opening repository for ${fsPath}`);

			await this.model.openRepository(fsPath, { openIfClosed: true, openIfParent: true });
			return this.model.getRepository(uri);
		}

		// The repository might not be discovered by the initial repository scan (ex: it is
		// nested deeper than `git.repositoryScanMaxDepth`) and is only opened when a file from
		// it is visible in a text editor. Editors that only reference git resources (ex: the
		// merge editor restored after a window reload) would not open it, so we open it using
		// the same rules that are used for visible text editors.
		const autoRepositoryDetection = workspace.getConfiguration('git').get<boolean | 'subFolders' | 'openEditors'>('autoRepositoryDetection');
		if (workspace.isTrusted && (autoRepositoryDetection === true || autoRepositoryDetection === 'openEditors')) {
			const fsPath = typeof uri === 'string' ? uri : path.dirname(fromGitUri(uri).path);
			this.logger.trace(`[GitFileSystemProvider][getOrOpenRepository] Opening repository for ${fsPath}`);

			await this.model.openRepository(fsPath);
			repository = this.model.getRepository(uri);
		}

		return repository;
	}

	private getRepositoryForSubmodule(uri: Uri): Repository | undefined {
		// The root folder of a submodule is a gitlink entry of its parent repository
		return this.model.getRepositoryForSubmodule(Uri.file(fromGitUri(uri).path));
	}

	private getBlobPath(uri: Uri, { path, ref, submoduleOf }: GitUriParams, repository: Repository): string {
		if (ref !== '' || submoduleOf) {
			return path;
		}

		// Relative links change the URI path but retain the source's index query.
		// Quick diff deliberately appends '.git' without changing the underlying file.
		const target = uri.with({ scheme: 'file' });
		if (pathEquals(target.fsPath, path) || pathEquals(target.fsPath, `${path}.git`)) {
			return path;
		}

		if (this.model.getRepository(target) !== repository) {
			this.logger.warn(`[GitFileSystemProvider][getBlobPath] Target outside repository - ${uri.toString()}`);
			throw FileSystemError.FileNotFound(uri);
		}

		return target.fsPath;
	}

	private async readSubmoduleCommit(repository: Repository, ref: string, path: string): Promise<Uint8Array | undefined> {
		try {
			// Submodule (gitlink) entries have no content of their own, so render
			// the commit that they point to, as `git diff` does
			const { mode, object } = await repository.getObjectDetails(ref, path);
			return mode === '160000' ? new TextEncoder().encode(`Subproject commit ${object}\n`) : undefined;
		} catch {
			return undefined;
		}
	}

	watch(): Disposable {
		return EmptyDisposable;
	}

	async stat(uri: Uri): Promise<FileStat> {
		await this.model.isInitialized;

		const params = fromGitUri(uri);
		const { submoduleOf, ref } = params;

		const repository = submoduleOf
			? await this.getOrOpenRepository(submoduleOf)
			: this.getRepositoryForSubmodule(uri) ?? await this.getOrOpenRepository(uri);

		if (!repository) {
			this.logger.warn(`[GitFileSystemProvider][stat] Repository not found - ${uri.toString()}`);
			throw FileSystemError.FileNotFound();
		}
		if (ref === '~') {
			// Try index first
			try {
				const details = await repository.getObjectDetails('', path);
				return { type: FileType.File, size: details.size, mtime: this.mtime, ctime: 0 };
			} catch {
				// File not in index, try HEAD
				try {
					const details = await repository.getObjectDetails('HEAD', path);
					return { type: FileType.File, size: details.size, mtime: this.mtime, ctime: 0 };
				} catch {
					// File not in HEAD either (new file), return empty
					this.logger.warn(`[GitFileSystemProvider][stat] File not found for diff original, returning empty - ${uri.toString()}`);
					return { type: FileType.File, size: 0, mtime: this.mtime, ctime: 0 };
				}
			}
		}

		const path = this.getBlobPath(uri, params, repository);
		try {
			const details = await repository.getObjectDetails(sanitizeRef(ref, path, submoduleOf, repository), path);
			return { type: FileType.File, size: details.size, mtime: this.mtime, ctime: 0 };
		} catch {
			// Empty tree
			if (ref === await repository.getEmptyTree()) {
				this.logger.warn(`[GitFileSystemProvider][stat] Empty tree - ${uri.toString()}`);
				return { type: FileType.File, size: 0, mtime: this.mtime, ctime: 0 };
			}

			// File does not exist in git. This could be because the file is untracked or ignored
			this.logger.warn(`[GitFileSystemProvider][stat] File not found - ${uri.toString()}`);
			throw FileSystemError.FileNotFound();
		}
	}

	readDirectory(): Thenable<[string, FileType][]> {
		throw new Error('Method not implemented.');
	}

	createDirectory(): void {
		throw new Error('Method not implemented.');
	}

	async readFile(uri: Uri): Promise<Uint8Array> {
		await this.model.isInitialized;

		const params = fromGitUri(uri);
		const { ref, submoduleOf } = params;

		if (submoduleOf) {
			const repository = await this.getOrOpenRepository(submoduleOf);

			if (!repository) {
				throw FileSystemError.FileNotFound();
			}

			const encoder = new TextEncoder();

			if (ref === 'index') {
				return encoder.encode(await repository.diffIndexWithHEAD(params.path));
			} else {
				return encoder.encode(await repository.diffWithHEAD(params.path));
			}
		}

		const submoduleParentRepository = this.getRepositoryForSubmodule(uri);
		const repository = submoduleParentRepository ?? await this.getOrOpenRepository(uri);

		if (!repository) {
			this.logger.warn(`[GitFileSystemProvider][readFile] Repository not found - ${uri.toString()}`);
			throw FileSystemError.FileNotFound();
		}

		const path = this.getBlobPath(uri, params, repository);
		const timestamp = new Date().getTime();
		const cacheValue: CacheRow = { uri, timestamp };

		this.cache.set(uri.toString(), cacheValue);

		// For '~' ref (diff original), try index first, then HEAD, otherwise return empty.
		if (ref === '~') {
			for (const candidate of ['', 'HEAD']) {
				if (submoduleParentRepository) {
					const submoduleCommit = await this.readSubmoduleCommit(repository, candidate, path);
					if (submoduleCommit) {
						return submoduleCommit;
					}
				}

				try {
					return await repository.buffer(candidate, path);
				} catch {
					if (!submoduleParentRepository) {
						const submoduleCommit = await this.readSubmoduleCommit(repository, candidate, path);
						if (submoduleCommit) {
							return submoduleCommit;
						}
					}
				}
			}

			this.logger.warn(`[GitFileSystemProvider][readFile] File not found for diff original, returning empty - ${uri.toString()}`);
			return new Uint8Array(0);
		}

		const sanitizedRef = sanitizeRef(ref, path, submoduleOf, repository);

		// When the commit of a submodule is also present in the parent repository,
		// `git show` prints that commit, so submodules are checked before reading
		if (submoduleParentRepository) {
			const submoduleCommit = await this.readSubmoduleCommit(repository, sanitizedRef, path);
			if (submoduleCommit) {
				return submoduleCommit;
			}
		}

		try {
			return await repository.buffer(sanitizedRef, path);
		} catch {
			// Empty tree
			if (ref === await repository.getEmptyTree()) {
				this.logger.warn(`[GitFileSystemProvider][readFile] Empty tree - ${uri.toString()}`);
				return new Uint8Array(0);
			}

			// Submodule that is no longer registered (ex: it has been removed since)
			if (!submoduleParentRepository) {
				const submoduleCommit = await this.readSubmoduleCommit(repository, sanitizedRef, path);
				if (submoduleCommit) {
					return submoduleCommit;
				}
			}

			// File does not exist in git. This could be because the file is untracked or ignored
			this.logger.warn(`[GitFileSystemProvider][readFile] File not found - ${uri.toString()}`);
			throw FileSystemError.FileNotFound();
		}
	}

	writeFile(): void {
		throw new Error('Method not implemented.');
	}

	delete(): void {
		throw new Error('Method not implemented.');
	}

	rename(): void {
		throw new Error('Method not implemented.');
	}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
	}
}
