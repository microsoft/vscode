/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { basename } from '../../../../base/common/resources.js';
import { disposableTimeout, Limiter, raceCancellationError, RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { CancellationError, isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../../base/common/observable.js';
import { isDefined, isObject } from '../../../../base/common/types.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { isRecentFolder, IRecentWorkspace as IRecentWorkspaceFile, IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { ISessionWorkspace } from '../../../services/sessions/common/session.js';
import { ISessionsProvidersService } from './sessionsProvidersService.js';
import { ISessionWorkspaceFileContent, ISessionWorkspaceFileMetadata, SessionWorkspaceFile } from '../common/sessionWorkspaceFile.js';
import { WorkspaceHistoryLoadState } from '../../../services/sessions/common/workspaceSelection.js';
import { IWorkspaceRecency } from '../../../services/sessions/common/sessionWorkspaces.js';

const STORAGE_KEY_RECENT_WORKSPACES = 'sessions.recentlyPickedWorkspaces';
/**
 * When each folder of {@link STORAGE_KEY_RECENT_WORKSPACES} was last picked, by comparison key, apart from it so that versions
 * that do not know it keep it as it is.
 */
const STORAGE_KEY_RECENT_WORKSPACES_LAST_USED = 'sessions.recentlyPickedWorkspacesLastUsed';
const STORAGE_KEY_NO_WORKSPACE_CHECKED = 'sessions.noWorkspaceChecked';
const STORAGE_KEY_EXCLUDED_VSCODE_FOLDERS = 'sessions.excludedVSCodeRecentFolders';
const STORAGE_KEY_DISMISSED_WORKSPACES = 'sessions.dismissedWorkspaces';
const MAX_RECENT_WORKSPACES = 500;
const RECENT_WORKSPACES_LIMIT = 10;
const MAX_WORKSPACE_FILE_SIZE = 1024 * 1024;
const WORKSPACE_FILE_TIMEOUT_MS = 1_000;
const HISTORY_LOAD_TIMEOUT_MS = 5_000;
const MAX_CONCURRENT_WORKSPACE_FILE_READS = 4;
/** How many workspace files of VS Code's history are watched, to read one again when it changes on disk. */
const MAX_WATCHED_WORKSPACE_FILES = 50;

export function isWorktreeWorkspaceUri(uri: URI): boolean {
	return uri.path.split('/').some(segment => {
		const normalizedSegment = segment.toLowerCase();
		return normalizedSegment.endsWith('.worktrees') || normalizedSegment === 'copilot-worktrees';
	});
}

function getRepositoryUriForWorktree(uri: URI): URI | undefined {
	const segments = uri.path.split('/');
	const worktreesIndex = segments.findIndex(segment => segment.toLowerCase().endsWith('.worktrees'));
	if (worktreesIndex < 0) {
		return undefined;
	}
	const worktreesSegment = segments[worktreesIndex];
	segments[worktreesIndex] = worktreesSegment.slice(0, -'.worktrees'.length);
	return uri.with({ path: segments.slice(0, worktreesIndex + 1).join('/') || '/' });
}

/**
 * A recently used folder, resolved to its workspace. `checked` marks the currently selected folder in the new-session workspace
 * picker. One of the Agents window's own history has a {@link IWorkspaceRecency.lastUsed}, and one of VS Code's a
 * {@link IWorkspaceRecency.historyIndex}.
 */
export interface IRecentWorkspace extends IWorkspaceRecency {
	readonly workspace: ISessionWorkspace;
	readonly providerId: string;
	readonly checked: boolean;
	/** The workspace this folder was picked as the default folder of, when it is the checked entry. */
	readonly sessionWorkspaceUri?: URI;
	/** The folders the user added to the session of this folder, besides it and its workspace's folders, when it is the checked entry. */
	readonly addedSessionFolders?: readonly URI[];
	readonly source: 'agents' | 'vscode' | 'vscodeWorkspace';
}

interface IStoredRecentWorkspace {
	readonly uri: UriComponents;
	readonly providerId?: string;
	readonly checked: boolean;
	readonly sessionWorkspace?: UriComponents;
	readonly addedSessionFolders?: readonly UriComponents[];
}

/** A `.code-workspace` file recently opened in VS Code, as read from the file. */
export interface IVSCodeRecentWorkspaceFile extends ISessionWorkspaceFileMetadata {
	readonly uri: URI;
	readonly folders: readonly URI[];
	/** Its position in VS Code's recently opened folders and workspaces. */
	readonly historyIndex?: number;
}

/** A workspace file of VS Code's history, with its position in the history as listed. */
interface IHistoryWorkspaceFile {
	readonly entry: IRecentWorkspaceFile;
	readonly historyIndex: number;
}

interface IVSCodeRecentFolder {
	readonly folderUri: URI;
	readonly source: 'vscode' | 'vscodeWorkspace';
	/** The position in VS Code's recently opened folders and workspaces of the folder, or of the workspace file it is a folder of. */
	readonly historyIndex: number;
}

export const ISessionsRecentWorkspacesService = createDecorator<ISessionsRecentWorkspacesService>('sessionsRecentWorkspacesService');

/** Single source of truth for the sessions' own "recently used" workspace folders, shared by every folder-selection surface. */
export interface ISessionsRecentWorkspacesService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeRecentWorkspaces: Event<void>;
	readonly onDidRemoveRecentWorkspaces: Event<readonly URI[]>;
	/** Whether VS Code's recent-folder and workspace-file history has loaded; Agents-owned history is synchronous. */
	readonly historyLoadState: IObservable<WorkspaceHistoryLoadState>;

	/** The readable `.code-workspace` files with folders from VS Code's history, most recently opened first, including untitled workspaces. */
	readonly vsCodeRecentWorkspaceFiles: IObservable<readonly IVSCodeRecentWorkspaceFile[]>;

	/**
	 * Watches the first workspace files of VS Code's history until disposed, so that one that changes on disk is read again
	 * in {@link vsCodeRecentWorkspaceFiles}.
	 */
	watchWorkspaceFiles(): IDisposable;

	/**
	 * Watches `uri`, a workspace file of VS Code's history, until disposed, also beyond the first ones and while it is not in
	 * {@link vsCodeRecentWorkspaceFiles}, as the workspace a session is created in.
	 */
	watchWorkspaceFile(uri: URI): IDisposable;

	/** Resolves the first ten own entries and, by default, the first ten imported entries, deduplicated against own history. */
	getRecentWorkspaces(includeVSCodeRecents?: boolean, collapseWorktrees?: boolean): IRecentWorkspace[];

	/** Resolves the full retained history for search without starting repository metadata discovery. */
	getWorkspaceCatalog(collapseWorktrees?: boolean): IRecentWorkspace[];

	/**
	 * Records `folderUri` as most-recently used; `checked` un-checks every other entry. A checked entry also keeps the
	 * workspace `sessionWorkspaceUri` the folder was picked for and the folders the user added to its session, so the
	 * picker can restore the workspace and those folders, not only its folder. With `keepRecency`, the folder is not counted
	 * as picked: a listed entry is updated where it is, and an unlisted one is added last, without a time. That records a
	 * selection that is not a pick of the folder itself, such as a picked workspace in its default folder, or its new file
	 * after a rename.
	 */
	addRecentWorkspace(folderUri: URI, providerId: string | undefined, checked: boolean, sessionWorkspaceUri?: URI, addedSessionFolders?: readonly URI[], options?: { readonly keepRecency?: boolean }): void;

	/** Removes `folderUri` from the recent list, wherever it came from (own history or VS Code's recents). */
	removeRecentWorkspace(folderUri: URI, removeCollapsedWorktrees?: boolean): void;

	/** Whether the workspace was dismissed from the new-session picker, including provider-derived entries. */
	isWorkspaceDismissed(folderUri: URI): boolean;

	/** Clears dismissal after a session is successfully started from the new-session composer. */
	restoreDismissedWorkspace(folderUri: URI): void;

	/** Clears the `checked` flag on every recent entry. */
	clearCheckedWorkspace(): void;

	/** Whether "No workspace" is the checked new-session target. */
	isNoWorkspaceChecked(): boolean;

	/** Marks "No workspace" as checked and un-checks every recent workspace. */
	checkNoWorkspace(): void;
}

/** Exported for direct instantiation in tests; consumers should depend on {@link ISessionsRecentWorkspacesService}. */
export class SessionsRecentWorkspacesService extends Disposable implements ISessionsRecentWorkspacesService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeRecentWorkspaces = this._register(new Emitter<void>());
	readonly onDidChangeRecentWorkspaces: Event<void> = this._onDidChangeRecentWorkspaces.event;

	private readonly _onDidRemoveRecentWorkspaces = this._register(new Emitter<readonly URI[]>());
	readonly onDidRemoveRecentWorkspaces: Event<readonly URI[]> = this._onDidRemoveRecentWorkspaces.event;

	private _vsCodeRecentFolders: IVSCodeRecentFolder[] = [];
	private readonly _vsCodeRecentWorkspaceFiles = observableValue<readonly IVSCodeRecentWorkspaceFile[]>(this, []);
	readonly vsCodeRecentWorkspaceFiles: IObservable<readonly IVSCodeRecentWorkspaceFile[]> = this._vsCodeRecentWorkspaceFiles;
	private readonly _historyRefresh = this._register(new MutableDisposable<DisposableStore>());
	/** The workspace files of VS Code's history as last listed, in its order. */
	private _historyWorkspaceFiles: readonly IHistoryWorkspaceFile[] = [];
	/** How many callers of {@link watchWorkspaceFiles} watch the workspace files of VS Code's history. */
	private _workspaceFilesWatchers = 0;
	/** How many callers of {@link watchWorkspaceFile} watch each workspace file of VS Code's history, by comparison key. */
	private readonly _watchedWorkspaceFiles = new Map<string, number>();
	/** Watches the first workspace files of VS Code's history, by comparison key, whether or not they could be read. */
	private readonly _workspaceFileWatchers = this._register(new DisposableMap<string>());
	/** The workspace files of VS Code's history that changed on disk since they were last read, by comparison key. */
	private readonly _changedWorkspaceFiles = new Map<string, IHistoryWorkspaceFile>();
	/** How often each workspace file of VS Code's history changed on disk, by comparison key, to drop a read it outdated. */
	private readonly _workspaceFileVersions = new Map<string, number>();
	/** Counts the refreshes of VS Code's history, to drop a reread that one started after outdated. */
	private _historyGeneration = 0;
	private readonly _changedWorkspaceFilesReread = this._register(new RunOnceScheduler(() => void this._workspaceFileRereads.queue(() => this._rereadChangedWorkspaceFiles()), 300));
	/** Rereads run one after another, so that an older read never wins over a newer one. */
	private readonly _workspaceFileRereads = new Sequencer();
	/** Cancelled as the last caller stops watching or the service is disposed, so that no reread publishes after. */
	private _workspaceFileRereadCancellation = new CancellationTokenSource();
	private readonly _historyLoadState = observableValue<WorkspaceHistoryLoadState>(this, 'loading');
	readonly historyLoadState: IObservable<WorkspaceHistoryLoadState> = this._historyLoadState;
	private readonly _workspaceFile: SessionWorkspaceFile;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IWorkspacesService private readonly workspacesService: IWorkspacesService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@IFileService private readonly fileService: IFileService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this._workspaceFile = new SessionWorkspaceFile(uriIdentityService.extUri);
		this._register(toDisposable(() => this._workspaceFileRereadCancellation.dispose(true)));
		this._refreshVSCodeRecentWorkspaces();
		this._register(this.workspacesService.onDidChangeRecentlyOpened(() => this._refreshVSCodeRecentWorkspaces()));
		this._register(this.fileService.onDidChangeFileSystemProviderRegistrations(() => this._refreshVSCodeRecentWorkspaces()));
	}

	getRecentWorkspaces(includeVSCodeRecents = true, collapseWorktrees = false): IRecentWorkspace[] {
		return this._getWorkspaces(includeVSCodeRecents, collapseWorktrees, RECENT_WORKSPACES_LIMIT);
	}

	getWorkspaceCatalog(collapseWorktrees = false): IRecentWorkspace[] {
		return this._getWorkspaces(true, collapseWorktrees, undefined, false);
	}

	private _getWorkspaces(includeVSCodeRecents: boolean, collapseWorktrees: boolean, limit?: number, resolveMetadata = true): IRecentWorkspace[] {
		// The checked entry also past the limit, which a selection that is not a pick of its folder can add last
		const storedOwn = this._withLastUsed(this._getStoredRecentWorkspaces())
			.filter((entry, index) => limit === undefined || index < limit || entry.checked)
			.map(entry => this._canonicalizeStoredRecentWorkspace(entry, resolveMetadata));
		if (!includeVSCodeRecents) {
			return this._resolveStored(storedOwn, 'agents', resolveMetadata);
		}
		const imported = this._vsCodeRecentFolders.slice(0, limit);

		const availableUris = new Set([
			...storedOwn.map(entry => URI.revive(entry.uri)),
			...imported.map(entry => entry.folderUri),
		].map(uri => this.uriIdentityService.extUri.getComparisonKey(uri)));
		const seenOwnUris = new Set<string>();
		const own = storedOwn.flatMap(entry => {
			const uri = URI.revive(entry.uri);
			const repositoryUri = collapseWorktrees ? getRepositoryUriForWorktree(uri) : undefined;
			const displayUri = repositoryUri && availableUris.has(this.uriIdentityService.extUri.getComparisonKey(repositoryUri))
				? repositoryUri
				: uri;
			const key = this.uriIdentityService.extUri.getComparisonKey(displayUri);
			if (seenOwnUris.has(key)) {
				return [];
			}
			seenOwnUris.add(key);
			return [{ ...entry, uri: displayUri.toJSON() }];
		});
		const ownUris = new Set(own.map(o => this.uriIdentityService.extUri.getComparisonKey(URI.revive(o.uri))));
		const vsCode = imported
			.filter(entry => !ownUris.has(this.uriIdentityService.extUri.getComparisonKey(entry.folderUri)))
			.flatMap(entry => this._resolveStored([{ uri: entry.folderUri.toJSON(), checked: false, historyIndex: entry.historyIndex }], entry.source, resolveMetadata));

		return [...this._resolveStored(own, 'agents', resolveMetadata), ...vsCode];
	}

	/**
	 * The own entries are most recently picked first, also those that an older version, which did not record when, added: each
	 * was picked no earlier than the entries after it.
	 */
	private _withLastUsed(entries: readonly IStoredRecentWorkspace[]): (IStoredRecentWorkspace & IWorkspaceRecency)[] {
		const stored = this._readLastUsed();
		const result: (IStoredRecentWorkspace & IWorkspaceRecency)[] = [...entries];
		let lastUsed = 0;
		for (let index = result.length - 1; index >= 0; index--) {
			lastUsed = Math.max(lastUsed, stored.get(this.uriIdentityService.extUri.getComparisonKey(URI.revive(result[index].uri))) ?? 0);
			result[index] = { ...result[index], lastUsed };
		}
		return result;
	}

	/** The stored times, or none when they cannot be read, as the recent folders' own order still tells their recency. */
	private _readLastUsed(): Map<string, number> {
		let stored: unknown;
		try {
			stored = this.storageService.getObject<Record<string, unknown>>(STORAGE_KEY_RECENT_WORKSPACES_LAST_USED, StorageScope.PROFILE, {});
		} catch {
			return new Map();
		}
		return new Map(isObject(stored) ? Object.entries(stored).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])) : []);
	}

	/** Records that `folderUri` was picked now, keeping the times of the other folders of `entries` only. */
	private _recordLastUsed(folderUri: URI, entries: readonly IStoredRecentWorkspace[]): void {
		const extUri = this.uriIdentityService.extUri;
		const stored = this._readLastUsed();
		const lastUsed: Record<string, number> = {};
		for (const entry of entries) {
			const key = extUri.getComparisonKey(URI.revive(entry.uri));
			const time = stored.get(key);
			if (time !== undefined) {
				lastUsed[key] = time;
			}
		}
		lastUsed[extUri.getComparisonKey(folderUri)] = Date.now();
		this.storageService.store(STORAGE_KEY_RECENT_WORKSPACES_LAST_USED, JSON.stringify(lastUsed), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private _canonicalizeStoredRecentWorkspace(entry: IStoredRecentWorkspace, resolveMetadata: boolean): IStoredRecentWorkspace {
		const provider = entry.providerId ? this.sessionsProvidersService.getProvider(entry.providerId) : undefined;
		const canonicalUri = provider?.canonicalizeWorkspaceUri?.(URI.revive(entry.uri));
		if (!canonicalUri) {
			return entry;
		}
		const source = this._resolveWorkspace(canonicalUri, undefined, resolveMetadata);
		return source ? { ...entry, uri: source.workspace.uri.toJSON(), providerId: source.providerId } : entry;
	}

	private _resolveStored(stored: readonly (IStoredRecentWorkspace & IWorkspaceRecency)[], source: IRecentWorkspace['source'], resolveMetadata: boolean): IRecentWorkspace[] {
		const recents: IRecentWorkspace[] = [];
		for (const entry of stored) {
			const folderUri = URI.revive(entry.uri);
			const resolved = this._resolveWorkspace(folderUri, entry.providerId, resolveMetadata);
			if (resolved && !this.isWorkspaceDismissed(resolved.workspace.folders[0]?.root ?? resolved.workspace.uri)) {
				const sessionWorkspaceUri = entry.checked && entry.sessionWorkspace ? URI.revive(entry.sessionWorkspace) : undefined;
				const addedSessionFolders = entry.checked && entry.addedSessionFolders?.length ? entry.addedSessionFolders.map(folder => URI.revive(folder)) : undefined;
				recents.push({
					workspace: resolved.workspace, providerId: resolved.providerId, checked: entry.checked, ...(sessionWorkspaceUri ? { sessionWorkspaceUri } : {}), ...(addedSessionFolders ? { addedSessionFolders } : {}), source,
					...(entry.lastUsed !== undefined ? { lastUsed: entry.lastUsed } : {}),
					...(entry.historyIndex !== undefined ? { historyIndex: entry.historyIndex } : {}),
				});
			}
		}
		return recents;
	}

	addRecentWorkspace(folderUri: URI, providerId: string | undefined, checked: boolean, sessionWorkspaceUri?: URI, addedSessionFolders?: readonly URI[], options?: { readonly keepRecency?: boolean }): void {
		this._updateExcludedVSCodeFolders([folderUri], false);
		const recents = this._getStoredRecentWorkspaces();
		const index = options?.keepRecency ? recents.findIndex(p => this.uriIdentityService.extUri.isEqual(URI.revive(p.uri), folderUri)) : -1;
		const filtered = recents.map(p => {
			// Remove the entry being re-added (it will go to the front)
			if (this.uriIdentityService.extUri.isEqual(URI.revive(p.uri), folderUri)) {
				return undefined;
			}
			// Clear checked from all other entries when marking checked
			if (checked && p.checked) {
				return { ...p, checked: false };
			}
			return p;
		}).filter((p): p is IStoredRecentWorkspace => p !== undefined);

		const entry: IStoredRecentWorkspace = {
			uri: folderUri.toJSON(), providerId, checked,
			...(checked && sessionWorkspaceUri ? { sessionWorkspace: sessionWorkspaceUri.toJSON() } : {}),
			...(checked && addedSessionFolders?.length ? { addedSessionFolders: addedSessionFolders.map(folder => folder.toJSON()) } : {}),
		};
		const updated = !options?.keepRecency
			? [entry, ...filtered].slice(0, MAX_RECENT_WORKSPACES)
			: index !== -1
				? [...filtered.slice(0, index), entry, ...filtered.slice(index)]
				: [...filtered.slice(0, MAX_RECENT_WORKSPACES - 1), entry];
		if (checked) {
			this.storageService.remove(STORAGE_KEY_NO_WORKSPACE_CHECKED, StorageScope.PROFILE);
		}
		if (!options?.keepRecency) {
			this._recordLastUsed(folderUri, updated);
		}
		this._persistRecentWorkspaces(updated);
	}

	removeRecentWorkspace(folderUri: URI, removeCollapsedWorktrees = false): void {
		const dismissed = new Set(this.storageService.getObject<string[]>(STORAGE_KEY_DISMISSED_WORKSPACES, StorageScope.PROFILE, []));
		dismissed.add(this.uriIdentityService.extUri.getComparisonKey(folderUri));
		this.storageService.store(STORAGE_KEY_DISMISSED_WORKSPACES, [...dismissed], StorageScope.PROFILE, StorageTarget.MACHINE);
		const recents = this._getStoredRecentWorkspaces();
		const matchesRemovedWorkspace = (candidate: URI): boolean => {
			if (this.uriIdentityService.extUri.isEqual(candidate, folderUri)) {
				return true;
			}
			const repositoryUri = removeCollapsedWorktrees ? getRepositoryUriForWorktree(candidate) : undefined;
			return !!repositoryUri && this.uriIdentityService.extUri.isEqual(repositoryUri, folderUri);
		};
		const updated = recents.filter(p => !matchesRemovedWorkspace(URI.revive(p.uri)));
		const storedUris = recents.map(p => URI.revive(p.uri)).filter(matchesRemovedWorkspace);
		const vsCodeUris = this._vsCodeRecentFolders.map(entry => entry.folderUri).filter(matchesRemovedWorkspace);
		this._updateExcludedVSCodeFolders([folderUri, ...vsCodeUris], true);
		this._vsCodeRecentFolders = this._vsCodeRecentFolders.filter(entry => !matchesRemovedWorkspace(entry.folderUri));
		if (updated.length !== recents.length) {
			this._persistRecentWorkspaces(updated);
		} else {
			this._onDidChangeRecentWorkspaces.fire();
		}
		this.workspacesService.removeRecentlyOpened([folderUri, ...vsCodeUris]);
		const removedWorkspaces = new Map<string, URI>();
		for (const uri of [folderUri, ...storedUris, ...vsCodeUris]) {
			removedWorkspaces.set(this.uriIdentityService.extUri.getComparisonKey(uri), uri);
		}
		this._onDidRemoveRecentWorkspaces.fire([...removedWorkspaces.values()]);
	}

	isWorkspaceDismissed(folderUri: URI): boolean {
		const dismissed = this.storageService.getObject<string[]>(STORAGE_KEY_DISMISSED_WORKSPACES, StorageScope.PROFILE, []);
		return dismissed.includes(this.uriIdentityService.extUri.getComparisonKey(folderUri));
	}

	restoreDismissedWorkspace(folderUri: URI): void {
		const dismissed = this.storageService.getObject<string[]>(STORAGE_KEY_DISMISSED_WORKSPACES, StorageScope.PROFILE, []);
		const key = this.uriIdentityService.extUri.getComparisonKey(folderUri);
		const updated = dismissed.filter(entry => entry !== key);
		if (updated.length === dismissed.length) {
			return;
		}
		if (updated.length) {
			this.storageService.store(STORAGE_KEY_DISMISSED_WORKSPACES, updated, StorageScope.PROFILE, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(STORAGE_KEY_DISMISSED_WORKSPACES, StorageScope.PROFILE);
		}
		this._onDidChangeRecentWorkspaces.fire();
	}

	clearCheckedWorkspace(): void {
		const recents = this._getStoredRecentWorkspaces();
		const updated = recents.map(p => ({ ...p, checked: false }));
		this.storageService.remove(STORAGE_KEY_NO_WORKSPACE_CHECKED, StorageScope.PROFILE);
		this._persistRecentWorkspaces(updated);
	}

	isNoWorkspaceChecked(): boolean {
		return this.storageService.getBoolean(STORAGE_KEY_NO_WORKSPACE_CHECKED, StorageScope.PROFILE, false);
	}

	checkNoWorkspace(): void {
		const recents = this._getStoredRecentWorkspaces();
		const updated = recents.map(p => ({ ...p, checked: false }));
		this.storageService.store(STORAGE_KEY_NO_WORKSPACE_CHECKED, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		this._persistRecentWorkspaces(updated);
	}

	/** Resolves `folderUri` to its workspace, trying `preferredProviderId` first if given. */
	private _resolveWorkspace(folderUri: URI, preferredProviderId?: string, resolveMetadata = true): { providerId: string; workspace: ISessionWorkspace } | undefined {
		const options = resolveMetadata ? undefined : { resolveMetadata: false };
		if (preferredProviderId) {
			const preferred = this.sessionsProvidersService.getProvider(preferredProviderId);
			const workspace = preferred?.resolveWorkspace(folderUri, options);
			if (workspace) {
				return { providerId: preferredProviderId, workspace };
			}
		}
		for (const provider of this.sessionsProvidersService.getProviders()) {
			const workspace = provider.resolveWorkspace(folderUri, options);
			if (workspace) {
				return { providerId: provider.id, workspace };
			}
		}
		return undefined;
	}

	private async _refreshVSCodeRecentWorkspaces(): Promise<void> {
		const refresh = new DisposableStore();
		this._historyRefresh.value = refresh;
		const cancellation = new CancellationTokenSource();
		refresh.add(toDisposable(() => cancellation.dispose(true)));
		const workspaceFileReads = refresh.add(new Limiter<ISessionWorkspaceFileContent>(MAX_CONCURRENT_WORKSPACE_FILE_READS));
		let timedOut = false;
		refresh.add(disposableTimeout(() => {
			timedOut = true;
			cancellation.cancel();
		}, HISTORY_LOAD_TIMEOUT_MS));
		this._historyLoadState.set('loading', undefined);
		try {
			const recentlyOpened = await raceCancellationError(this.workspacesService.getRecentlyOpened(), cancellation.token);
			if (refresh.isDisposed) {
				return;
			}
			this._historyGeneration++;
			this._historyWorkspaceFiles = recentlyOpened.workspaces.flatMap((entry, historyIndex): IHistoryWorkspaceFile[] => isRecentFolder(entry) ? [] : [{ entry, historyIndex }]);
			this._watchHistoryWorkspaceFiles();
			const loaded: { folders: IVSCodeRecentFolder[]; hasErrors: boolean; workspaceFile?: IVSCodeRecentWorkspaceFile }[] = recentlyOpened.workspaces.map((entry, index) => ({
				folders: isRecentFolder(entry) ? [{ folderUri: entry.folderUri, source: 'vscode', historyIndex: index }] : [],
				hasErrors: false,
			}));
			const publish = (state?: WorkspaceHistoryLoadState) => {
				if (refresh.isDisposed) {
					return;
				}
				const excluded = new Set(this.storageService.getObject<string[]>(STORAGE_KEY_EXCLUDED_VSCODE_FOLDERS, StorageScope.PROFILE, []));
				const seen = new Set<string>();
				this._vsCodeRecentFolders = loaded.flatMap(result => result.folders).filter(entry => {
					const key = this.uriIdentityService.extUri.getComparisonKey(entry.folderUri);
					if (seen.has(key) || (entry.source === 'vscodeWorkspace' && excluded.has(key)) || !this._includeVSCodeFolder(entry.folderUri)) {
						return false;
					}
					seen.add(key);
					return true;
				});
				this._vsCodeRecentWorkspaceFiles.set(loaded.map(result => result.workspaceFile).filter(isDefined), undefined);
				if (state) {
					this._historyLoadState.set(state, undefined);
				}
				if (!refresh.isDisposed) {
					this._onDidChangeRecentWorkspaces.fire();
				}
			};
			const publication = refresh.add(new RunOnceScheduler(publish, 0));
			if (loaded.some(result => result.folders.length) || this._vsCodeRecentFolders.length) {
				publish();
			}
			const results: Promise<void>[] = [];
			for (const [index, entry] of recentlyOpened.workspaces.entries()) {
				if (isRecentFolder(entry)) {
					continue;
				}
				if (refresh.isDisposed) {
					return;
				}
				results.push((async () => {
					try {
						const result = await raceCancellationError(workspaceFileReads.queue(() => this._readWorkspaceFolders(entry, cancellation.token)), cancellation.token);
						const { hasErrors, ...workspaceFile } = result;
						loaded[index] = {
							folders: result.folders.map(folderUri => ({ folderUri, source: 'vscodeWorkspace', historyIndex: index })),
							hasErrors,
							...(result.folders.length ? { workspaceFile: { ...workspaceFile, uri: entry.workspace.configPath, historyIndex: index } } : {}),
						};
					} catch (error) {
						if (!cancellation.token.isCancellationRequested) {
							this.logService.warn('[SessionsRecentWorkspaces] Could not read recent workspace folders', error);
						}
						loaded[index] = { folders: [], hasErrors: true };
					}
					if (!refresh.isDisposed) {
						publication.schedule();
					}
				})());
			}
			await Promise.all(results);
			if (refresh.isDisposed) {
				return;
			}
			if (timedOut) {
				this.logService.warn('[SessionsRecentWorkspaces] Timed out reading recent workspace folders');
			}
			publication.cancel();
			publish(timedOut || loaded.some(result => result.hasErrors) ? 'error' : 'loaded');
		} catch (error) {
			if (!refresh.isDisposed) {
				this._historyLoadState.set('error', undefined);
				if (timedOut) {
					this.logService.warn('[SessionsRecentWorkspaces] Timed out loading workspace history');
				} else if (!isCancellationError(error)) {
					onUnexpectedError(error);
				}
			}
		} finally {
			if (this._historyRefresh.value === refresh) {
				this._historyRefresh.clear();
			}
		}
	}

	/**
	 * Watches the first workspace files of VS Code's history, as listed rather than as read, so that a file that changes on
	 * disk, also to one listed no more as it has fewer folders or cannot be read, is read again, and so is its next change.
	 */
	watchWorkspaceFiles(): IDisposable {
		this._workspaceFilesWatchers++;
		this._watchHistoryWorkspaceFiles();
		return toDisposable(() => {
			this._workspaceFilesWatchers--;
			this._stopWatchingWorkspaceFiles();
		});
	}

	watchWorkspaceFile(uri: URI): IDisposable {
		const key = this.uriIdentityService.extUri.getComparisonKey(uri);
		this._watchedWorkspaceFiles.set(key, (this._watchedWorkspaceFiles.get(key) ?? 0) + 1);
		this._watchHistoryWorkspaceFiles();
		return toDisposable(() => {
			const count = (this._watchedWorkspaceFiles.get(key) ?? 1) - 1;
			if (count) {
				this._watchedWorkspaceFiles.set(key, count);
			} else {
				this._watchedWorkspaceFiles.delete(key);
			}
			this._stopWatchingWorkspaceFiles();
		});
	}

	/** Watches what is still asked for, and once nothing is, stops the rereads queued or under way too. */
	private _stopWatchingWorkspaceFiles(): void {
		if (this._workspaceFilesWatchers === 0 && this._watchedWorkspaceFiles.size === 0) {
			this._changedWorkspaceFiles.clear();
			this._changedWorkspaceFilesReread.cancel();
			this._workspaceFileRereadCancellation.dispose(true);
			this._workspaceFileRereadCancellation = new CancellationTokenSource();
		}
		this._watchHistoryWorkspaceFiles();
	}

	private _watchHistoryWorkspaceFiles(): void {
		const extUri = this.uriIdentityService.extUri;
		// The first files of the history, whatever they read, and the ones asked for, however far back in the history they are
		const watched = new Map(this._historyWorkspaceFiles
			.filter(file => this.fileService.hasProvider(file.entry.workspace.configPath))
			.filter((file, index) => (this._workspaceFilesWatchers > 0 && index < MAX_WATCHED_WORKSPACE_FILES) || this._watchedWorkspaceFiles.has(extUri.getComparisonKey(file.entry.workspace.configPath)))
			.map(file => [extUri.getComparisonKey(file.entry.workspace.configPath), file]));
		for (const key of [...this._workspaceFileWatchers.keys()]) {
			if (!watched.has(key)) {
				this._workspaceFileWatchers.deleteAndDispose(key);
				this._workspaceFileVersions.delete(key);
				this._changedWorkspaceFiles.delete(key);
			}
		}
		for (const [key, file] of watched) {
			if (this._workspaceFileWatchers.has(key)) {
				continue;
			}
			const uri = file.entry.workspace.configPath;
			const store = new DisposableStore();
			const watcher = store.add(this.fileService.createWatcher(uri, { recursive: false, excludes: [] }));
			store.add(watcher.onDidChange(event => {
				if (event.affects(uri)) {
					this._workspaceFileVersions.set(key, (this._workspaceFileVersions.get(key) ?? 0) + 1);
					this._changedWorkspaceFiles.set(key, file);
					this._changedWorkspaceFilesReread.schedule();
				}
			}));
			this._workspaceFileWatchers.set(key, store);
		}
	}

	/** Reads again only the workspace files that changed on disk, once a refresh of the history in progress settled. */
	private async _rereadChangedWorkspaceFiles(): Promise<void> {
		if (this._workspaceFileRereadCancellation.token.isCancellationRequested) {
			return;
		}
		if (this._historyRefresh.value) {
			// The refresh may have read a file before it changed: read it again after the refresh
			this._changedWorkspaceFilesReread.schedule();
			return;
		}
		if (!this._changedWorkspaceFiles.size) {
			return;
		}
		const changed = [...this._changedWorkspaceFiles.values()];
		this._changedWorkspaceFiles.clear();
		const extUri = this.uriIdentityService.extUri;
		const generation = this._historyGeneration;
		const token = this._workspaceFileRereadCancellation.token;
		const reads = new Limiter<readonly [IHistoryWorkspaceFile, number, IVSCodeRecentWorkspaceFile | undefined]>(MAX_CONCURRENT_WORKSPACE_FILE_READS);
		const read = await Promise.all(changed.map(changedFile => reads.queue(async () => {
			const { entry, historyIndex } = changedFile;
			const version = this._workspaceFileVersions.get(extUri.getComparisonKey(entry.workspace.configPath)) ?? 0;
			try {
				const { hasErrors: _hasErrors, ...content } = await this._readWorkspaceFolders(entry, token);
				return [changedFile, version, content.folders.length ? { ...content, uri: entry.workspace.configPath, historyIndex } : undefined] as const;
			} catch (error) {
				if (!token.isCancellationRequested) {
					this.logService.warn('[SessionsRecentWorkspaces] Could not read a recent workspace file again', error);
				}
				return [changedFile, version, undefined] as const;
			}
		})));
		reads.dispose();
		if (token.isCancellationRequested) {
			return;
		}
		// A refresh of the history that started meanwhile may have read them before they changed, or may fail: they are read
		// again after it, unless they changed again meanwhile, which reads them again anyway
		if (this._historyRefresh.value || generation !== this._historyGeneration) {
			for (const [changedFile] of read) {
				const key = extUri.getComparisonKey(changedFile.entry.workspace.configPath);
				if (this._workspaceFileWatchers.has(key) && !this._changedWorkspaceFiles.has(key)) {
					this._changedWorkspaceFiles.set(key, changedFile);
				}
			}
			this._changedWorkspaceFilesReread.schedule();
			return;
		}
		const files = new Map(this._vsCodeRecentWorkspaceFiles.get().map(file => [extUri.getComparisonKey(file.uri), file]));
		for (const [{ entry }, version, file] of read) {
			const key = extUri.getComparisonKey(entry.workspace.configPath);
			// A file that changed again since it was read is read again after this
			if (version !== (this._workspaceFileVersions.get(key) ?? 0)) {
				continue;
			}
			if (file) {
				files.set(key, file);
			} else {
				files.delete(key);
			}
		}
		this._vsCodeRecentWorkspaceFiles.set(this._historyWorkspaceFiles.map(({ entry }) => files.get(extUri.getComparisonKey(entry.workspace.configPath))).filter(isDefined), undefined);
		this._onDidChangeRecentWorkspaces.fire();
	}

	private _includeVSCodeFolder(uri: URI): boolean {
		return !basename(uri).startsWith('copilot-') && !isWorktreeWorkspaceUri(uri);
	}

	private async _readWorkspaceFolders(recent: IRecentWorkspaceFile, token: CancellationToken): Promise<ISessionWorkspaceFileContent> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const read = new DisposableStore();
		const cancellation = new CancellationTokenSource(token);
		read.add(toDisposable(() => cancellation.dispose(true)));
		let timedOut = false;
		read.add(disposableTimeout(() => {
			timedOut = true;
			cancellation.cancel();
		}, WORKSPACE_FILE_TIMEOUT_MS));
		try {
			return await this._readWorkspaceFile(recent, cancellation.token);
		} catch (error) {
			if (timedOut && !token.isCancellationRequested) {
				this.logService.warn('[SessionsRecentWorkspaces] Timed out reading a recent workspace file');
				return { name: this._workspaceFile.getBasename(recent.workspace.configPath), folders: [], hasErrors: true };
			}
			throw error;
		} finally {
			read.dispose();
		}
	}

	private async _readWorkspaceFile(recent: IRecentWorkspaceFile, token: CancellationToken): Promise<ISessionWorkspaceFileContent> {
		const configPath = recent.workspace.configPath;
		if (!this.fileService.hasProvider(configPath)) {
			throw new Error('No file system provider for the recent workspace file');
		}
		const content = await raceCancellationError(this.fileService.readFile(configPath, { limits: { size: MAX_WORKSPACE_FILE_SIZE } }, token), token);
		const parsed = this._workspaceFile.parse(content.value.toString(), configPath, { remoteAuthority: recent.remoteAuthority });
		if (parsed.hasErrors) {
			this.logService.warn('[SessionsRecentWorkspaces] Skipped invalid folders or ambiguous remote paths in a recent workspace file');
		}
		return parsed;
	}

	private _updateExcludedVSCodeFolders(folders: readonly URI[], excluded: boolean): void {
		const keys = new Set(this.storageService.getObject<string[]>(STORAGE_KEY_EXCLUDED_VSCODE_FOLDERS, StorageScope.PROFILE, []));
		let changed = false;
		for (const folder of folders) {
			const key = this.uriIdentityService.extUri.getComparisonKey(folder);
			if (excluded && !keys.has(key)) {
				keys.add(key);
				changed = true;
			} else if (!excluded && keys.delete(key)) {
				changed = true;
			}
		}
		if (changed) {
			if (keys.size) {
				this.storageService.store(STORAGE_KEY_EXCLUDED_VSCODE_FOLDERS, JSON.stringify([...keys]), StorageScope.PROFILE, StorageTarget.MACHINE);
			} else {
				this.storageService.remove(STORAGE_KEY_EXCLUDED_VSCODE_FOLDERS, StorageScope.PROFILE);
			}
		}
	}

	private _getStoredRecentWorkspaces(): IStoredRecentWorkspace[] {
		const raw = this.storageService.get(STORAGE_KEY_RECENT_WORKSPACES, StorageScope.PROFILE);
		if (!raw) {
			return [];
		}
		try {
			return JSON.parse(raw) as IStoredRecentWorkspace[];
		} catch {
			return [];
		}
	}

	private _persistRecentWorkspaces(entries: IStoredRecentWorkspace[]): void {
		this.storageService.store(STORAGE_KEY_RECENT_WORKSPACES, JSON.stringify(entries), StorageScope.PROFILE, StorageTarget.MACHINE);
		this._onDidChangeRecentWorkspaces.fire();
	}
}
