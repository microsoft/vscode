/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { Schemas } from '../../../../base/common/network.js';
import { derived, IObservable, IReader, observableFromEvent, observableValue, transaction } from '../../../../base/common/observable.js';
import { isAbsolute } from '../../../../base/common/path.js';
import { basename, dirname, isEqual, joinPath } from '../../../../base/common/resources.js';
import { isDefined } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceContextService, WorkbenchMode, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { ISessionsListingScope } from '../common/sessionsProvider.js';
import { parseGitHubRepositoryFromGitConfig } from './gitHubRepositoryResolver.js';
import { ISessionWorkspacesService } from '../../../services/sessions/common/sessionWorkspaces.js';

/** The hosts of the GitHub repositories that Copilot Cloud sessions work in (`github-remote-file://github/...`). */
const GITHUB_HOSTS = ['github.com'];

/** What a local folder is a checkout of: its git repository, and the GitHub repository of that repository's `origin`. */
interface IFolderCheckout {
	readonly repository: URI | undefined;
	readonly gitHubRepository: string | undefined;
}

export const IWorkspaceFolderRepositories = createDecorator<IWorkspaceFolderRepositories>('workspaceFolderRepositories');

/** The window's {@link WorkspaceFolderRepositories}, read once per window for its sessions providers and Sessions lists. */
export interface IWorkspaceFolderRepositories extends ISessionsListingScope {
	readonly _serviceBrand: undefined;
	readonly folders: IObservable<readonly URI[]>;
	readonly workspaceFile: IObservable<URI | undefined>;
	readonly previousWorkspaceFiles: IObservable<readonly URI[]>;
	/**
	 * Sets how the former locations of a workspace file, such as before a rename, are found, for
	 * {@link previousWorkspaceFiles}; none are without it. Undone with the returned disposable.
	 */
	setPreviousWorkspaceFilesResolver(resolve: (workspaceFile: URI, reader: IReader) => readonly URI[]): IDisposable;
	readonly repositories: IObservable<readonly URI[]>;
	readonly gitHubRepositories: IObservable<readonly string[]>;
}

/**
 * The scope the sessions providers of an editor window list their sessions in: the folders of the window's workspace, also
 * the folder's own location while it is at another, such as a worktree the window followed a session into, so that the
 * sessions it lists stay as they were; and the GitHub repositories of the `origin` of its local folders' git repositories,
 * read from their `.git` and `.git/config`, such as for Copilot Cloud sessions. Each folder's `.git` and its repository's
 * `.git/config` are read once, as the folder joins the workspace, and again only after a read that failed; there are no
 * watchers. A folder that leaves the workspace stops counting at once. Nothing is read in the Agents mode, whose scope has no
 * folders, and the folders are read as the workbench leaves it. A workbench about all sessions
 * (it has no {@link IWorkspaceContextService.getWorkbenchScope scope}) has no folders in the scope, so its providers list every session.
 */
export class WorkspaceFolderRepositories extends Disposable implements IWorkspaceFolderRepositories {

	declare readonly _serviceBrand: undefined;

	readonly folders: IObservable<readonly URI[]>;
	/** The window's `.code-workspace` file while it has {@link folders} in the scope, which then has only the sessions of that file. */
	readonly workspaceFile: IObservable<URI | undefined>;
	/** The former locations of {@link workspaceFile}, such as before a rename, as {@link setPreviousWorkspaceFilesResolver} finds them. */
	readonly previousWorkspaceFiles: IObservable<readonly URI[]>;
	private readonly _previousWorkspaceFilesResolver = observableValue<((workspaceFile: URI, reader: IReader) => readonly URI[]) | undefined>(this, undefined);

	/** The git repositories its local folders are checkouts of, such as the main checkout of an open worktree, whose `origin` it reads. */
	private readonly _repositories = observableValue<readonly URI[]>(this, []);
	readonly repositories: IObservable<readonly URI[]> = this._repositories;

	private readonly _gitHubRepositories = observableValue<readonly string[]>(this, []);
	readonly gitHubRepositories: IObservable<readonly string[]> = this._gitHubRepositories;

	/** The read of each folder's checkout, while it is pending or after it succeeded. */
	private readonly _reads = new ResourceMap<Promise<IFolderCheckout | undefined>>();
	/** The checkout of each folder whose read succeeded. */
	private readonly _resolved = new ResourceMap<IFolderCheckout>();
	private _generation = 0;

	constructor(
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		// Also as only the workbench state changes, such as the folder saved as a workspace, without a change of its folders,
		// and as the workbench scope or mode changes: a workbench about all sessions has no scope or is in the Agents mode, its
		// folders follow the focused session
		const scopeChanged = Event.any<unknown>(_workspaceContextService.onDidChangeWorkspaceFolders, _workspaceContextService.onDidChangeWorkbenchState, _workspaceContextService.onDidChangeWorkbenchScope, _workspaceContextService.onDidChangeWorkbenchMode);
		this.folders = observableFromEvent(this, scopeChanged, () => this._getScopeFolders());
		this.workspaceFile = observableFromEvent(this, scopeChanged, () => this._getScopeFolders().length && this._workspaceContextService.getWorkbenchState() === WorkbenchState.WORKSPACE ? this._workspaceContextService.getWorkspace().configuration ?? undefined : undefined);
		this.previousWorkspaceFiles = derived(this, reader => {
			const workspaceFile = this.workspaceFile.read(reader);
			const resolve = this._previousWorkspaceFilesResolver.read(reader);
			return workspaceFile && resolve ? resolve(workspaceFile, reader) : [];
		});
		this._register(Event.any<unknown>(_workspaceContextService.onDidChangeWorkspaceFolders, _workspaceContextService.onDidChangeWorkbenchMode)(() => void this._update()));
		void this._update();
	}

	setPreviousWorkspaceFilesResolver(resolve: (workspaceFile: URI, reader: IReader) => readonly URI[]): IDisposable {
		this._previousWorkspaceFilesResolver.set(resolve, undefined);
		return toDisposable(() => {
			if (this._previousWorkspaceFilesResolver.get() === resolve) {
				this._previousWorkspaceFilesResolver.set(undefined, undefined);
			}
		});
	}

	/**
	 * The folders of the workspace where they are now, and the folder's own location while it is at another; none while the
	 * workbench is about all sessions (it has no scope, or it is in the Agents mode, whose Sessions list shows only the sessions
	 * of the scope it picked), so that every session is listed.
	 */
	private _getScopeFolders(): readonly URI[] {
		if (!this._workspaceContextService.getWorkbenchScope() || this._workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents) {
			return [];
		}
		const workspace = this._workspaceContextService.getWorkspace();
		const folders = workspace.folders.map(folder => folder.uri);
		const own = this._workspaceContextService.getWorkbenchState() === WorkbenchState.FOLDER ? workspace.uri : undefined;
		return own && !folders.some(folder => isEqual(folder, own)) ? [...folders, own] : folders;
	}

	private async _update(): Promise<void> {
		const generation = ++this._generation;
		// The Agents mode has no folders in the scope, so the checkouts of the folders that follow its focused session are not read
		if (this._workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents) {
			if (this._repositories.get().length || this._gitHubRepositories.get().length) {
				this._publish([]);
			}
			return;
		}
		const folders = this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri).filter(folder => folder.scheme === Schemas.file);
		for (const folder of [...this._reads.keys(), ...this._resolved.keys()]) {
			if (!folders.some(candidate => isEqual(candidate, folder))) {
				this._reads.delete(folder);
				this._resolved.delete(folder);
			}
		}
		// The folders that left stop counting now, before the folders that joined are read.
		this._publish(folders.map(folder => this._resolved.get(folder)));
		const checkouts = await Promise.all(folders.map(folder => this._read(folder)));
		if (generation === this._generation && !this._store.isDisposed) {
			this._publish(checkouts);
		}
	}

	private _publish(checkouts: readonly (IFolderCheckout | undefined)[]): void {
		transaction(tx => {
			this._repositories.set(checkouts.map(checkout => checkout?.repository).filter(isDefined), tx);
			this._gitHubRepositories.set(checkouts.map(checkout => checkout?.gitHubRepository).filter(isDefined), tx);
		});
	}

	private _read(folder: URI): Promise<IFolderCheckout | undefined> {
		let read = this._reads.get(folder);
		if (!read) {
			const pending = this._readCheckout(folder).then(({ checkout, readAgain }) => {
				if (this._reads.get(folder) === pending) {
					this._resolved.set(folder, checkout);
					if (readAgain) {
						this._reads.delete(folder);
					}
				}
				return checkout;
			}, error => {
				// A read that failed, other than for a missing `.git`, is tried again as the folders change.
				this._logService.warn(`[WorkspaceFolderRepositories] Could not read the git repository of ${folder.toString()}`, error);
				if (this._reads.get(folder) === pending) {
					this._reads.delete(folder);
				}
				return undefined;
			});
			read = pending;
			this._reads.set(folder, read);
		}
		return read;
	}

	/** The checkout of `folder`, and whether to read it again as the folders change, as its `origin` could not be read. */
	private async _readCheckout(folder: URI): Promise<{ readonly checkout: IFolderCheckout; readonly readAgain: boolean }> {
		const repository = await WorkspaceFolderRepositories._readFolderGitRepository(this._fileService, folder);
		if (!repository) {
			return { checkout: { repository, gitHubRepository: undefined }, readAgain: false };
		}
		try {
			return { checkout: { repository, gitHubRepository: await WorkspaceFolderRepositories._readRepositoryGitHubOrigin(this._fileService, repository) }, readAgain: false };
		} catch (error) {
			// The repository still counts; its `origin` is read again, like a failed read of `.git`, as the folders change.
			this._logService.warn(`[WorkspaceFolderRepositories] Could not read the git origin of ${repository.toString()}`, error);
			return { checkout: { repository, gitHubRepository: undefined }, readAgain: true };
		}
	}

	/**
	 * The git repository that a local folder is a checkout of, read from its `.git`: the folder itself when `.git` is a
	 * directory, and the main checkout when `.git` is the file of a worktree (`gitdir: <repository>/.git/worktrees/<name>`).
	 * `undefined` for a folder without `.git`, or whose `.git` names no worktree, such as a submodule's. Throws when `.git`
	 * exists but cannot be read.
	 */
	private static async _readFolderGitRepository(fileService: IFileService, folder: URI): Promise<URI | undefined> {
		const dotGit = joinPath(folder, '.git');
		let isDirectory: boolean;
		try {
			isDirectory = (await fileService.stat(dotGit)).isDirectory;
		} catch (error) {
			if (error instanceof Error && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND) {
				return undefined;
			}
			throw error;
		}
		if (isDirectory) {
			return folder;
		}
		const content = (await fileService.readFile(dotGit)).value.toString();
		const gitdir = /^gitdir:\s*(?<path>.+?)\s*$/m.exec(content)?.groups?.path;
		if (!gitdir) {
			return undefined;
		}
		const worktreeGitDir = isAbsolute(gitdir) ? URI.file(gitdir) : joinPath(folder, gitdir);
		const worktreesDir = dirname(worktreeGitDir);
		const commonGitDir = dirname(worktreesDir);
		return basename(worktreesDir) === 'worktrees' && basename(commonGitDir) === '.git' && !isEqual(commonGitDir, worktreesDir)
			? dirname(commonGitDir)
			: undefined;
	}

	/**
	 * The GitHub repository, as lowercase `owner/repo`, that the `origin` remote of a git `config` names, such as
	 * `https://github.com/owner/repo.git` or `git@github.com:owner/repo`; `undefined` for another host or without `origin`.
	 */
	private static _parseGitHubOrigin(config: string): string | undefined {
		const repository = parseGitHubRepositoryFromGitConfig(config, GITHUB_HOSTS, 'origin');
		return repository && `${repository.owner}/${repository.repo}`.toLowerCase();
	}

	/**
	 * The GitHub repository the `origin` of a local git `repository` names, read from its `.git/config` (see
	 * {@link _parseGitHubOrigin}). `undefined` without that file; throws when it exists but cannot be read.
	 */
	private static async _readRepositoryGitHubOrigin(fileService: IFileService, repository: URI): Promise<string | undefined> {
		try {
			return WorkspaceFolderRepositories._parseGitHubOrigin((await fileService.readFile(joinPath(repository, '.git', 'config'))).value.toString());
		} catch (error) {
			if (error instanceof Error && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND) {
				return undefined;
			}
			throw error;
		}
	}
}

/**
 * Has the window's {@link IWorkspaceFolderRepositories} find the former locations of its workspace file in the workspaces
 * service, such as before a rename, so that the window keeps listing the sessions recorded there. A contribution, as the
 * workspaces service depends on the sessions providers, which depend on the repositories.
 */
export class WorkspaceFolderRepositoriesPreviousWorkspaceFiles extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.workspaceFolderRepositoriesPreviousWorkspaceFiles';

	constructor(
		@IWorkspaceFolderRepositories repositories: IWorkspaceFolderRepositories,
		@ISessionWorkspacesService sessionWorkspacesService: ISessionWorkspacesService,
	) {
		super();
		this._register(repositories.setPreviousWorkspaceFilesResolver((workspaceFile, reader) => {
			sessionWorkspacesService.workspaces.read(reader);
			return sessionWorkspacesService.getWorkspace(workspaceFile)?.previousUris ?? [];
		}));
	}
}
