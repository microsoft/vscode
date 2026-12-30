/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Limiter, RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun, derived, derivedOpts, IObservable, observableValue } from '../../../../base/common/observable.js';
import { arrayEqualsC } from '../../../../base/common/equals.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { isObject } from '../../../../base/common/types.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { isUriComponents, URI, UriComponents } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { FileOperationError, FileOperationResult, FileSystemProviderCapabilities, FileSystemProviderErrorCode, IFileContent, IFileService, toFileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { hasWorkspaceFileExtension } from '../../../../platform/workspace/common/workspace.js';
import { isRecentWorkspace, IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { observableSessionWorkspacesEnabled } from '../common/sessionConfig.js';
import { ISessionWorkspaceFileContent, ISessionWorkspaceFileEdit, SessionWorkspaceFile } from '../common/sessionWorkspaceFile.js';
import { getOwnedSessionWorkspacesHome, getSessionWorkspaceUris, IRecentSessionWorkspace, isOwnedSessionWorkspaceFile, isSameSessionWorkspaceFolders, isSessionWorkspaceUri, IResolvedSessionWorkspaceFile, ISessionWorkspaceAppearance, ISessionWorkspaceRemoveOptions, ISessionWorkspacesService, ISessionWorkspaceUpdate, IWorkspaceRecency, SessionWorkspaceError } from '../../../services/sessions/common/sessionWorkspaces.js';
import { ISessionsRecentWorkspacesService } from './sessionsRecentWorkspacesService.js';

const STORAGE_KEY_WORKSPACES = 'sessions.workspaces';
const STORAGE_KEY_FORGOTTEN_WORKSPACE_FILES = 'sessions.forgottenRecentWorkspaceFiles';
/**
 * When each workspace was last used, by comparison key, apart from {@link STORAGE_KEY_WORKSPACES} so that versions that
 * do not know it keep it as it is.
 */
const STORAGE_KEY_WORKSPACES_LAST_USED = 'sessions.workspacesLastUsed';
const MAX_LAST_USED_WORKSPACES = 100;
const MAX_UNOWNED_WORKSPACES = 50;
const MAX_RECENT_WORKSPACE_FILES = 20;
const MAX_WORKSPACE_FILE_SIZE = 1024 * 1024;
const MAX_CONCURRENT_READS = 4;

interface IStoredWorkspace {
	readonly uri: UriComponents;
	readonly name: string;
	readonly folders: readonly UriComponents[];
	readonly owned: boolean;
	/** The icon and color shown, as last read from or written to the workspace file. */
	readonly icon?: string;
	readonly color?: string;
	/** The icon and color kept on this computer, when they could not be written to the file. */
	readonly local?: ISessionWorkspaceAppearance;
	readonly previousUris?: readonly UriComponents[];
}

function workspaceFileFields(parsed: ISessionWorkspaceFileContent) {
	return { name: parsed.name, folders: parsed.folders, skippedFolders: parsed.hasErrors };
}

function isSameLastUsed(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
	return a.size === b.size && [...a].every(([key, time]) => b.get(key) === time);
}

/**
 * Keeps every workspace that the Agents window owns, since only Delete removes one and its file, and drops the least
 * recently used of the others past {@link MAX_UNOWNED_WORKSPACES}.
 */
function capUnownedWorkspaces(workspaces: readonly IRecentSessionWorkspace[]): IRecentSessionWorkspace[] {
	let unowned = 0;
	return workspaces.filter(workspace => workspace.owned || ++unowned <= MAX_UNOWNED_WORKSPACES);
}

export class SessionWorkspacesService extends Disposable implements ISessionWorkspacesService {

	declare readonly _serviceBrand: undefined;

	readonly enabled: IObservable<boolean>;

	private readonly _managedWorkspaces = observableValue<readonly IRecentSessionWorkspace[]>(this, []);
	readonly managedWorkspaces: IObservable<readonly IRecentSessionWorkspace[]> = this._managedWorkspaces;

	/** The comparison keys of the recent workspace files that the user removed. */
	private readonly _forgottenWorkspaceFiles = observableValue<ReadonlySet<string>>(this, new Set());

	/** When each workspace was last used, by comparison key, as {@link STORAGE_KEY_WORKSPACES_LAST_USED} has it. */
	private readonly _lastUsed = observableValue<ReadonlyMap<string, number>>(this, new Map());

	readonly recentWorkspaceFiles: IObservable<readonly IRecentSessionWorkspace[]> = derivedOpts({
		owner: this,
		// Recording a use that does not change which files are listed, or their order, changes nothing
		equalsFn: arrayEqualsC<IRecentSessionWorkspace>((a, b) => this.uriIdentityService.extUri.isEqual(a.uri, b.uri) && this._isSameWorkspace(a, b)),
	}, reader => {
		if (!this.enabled.read(reader)) {
			return [];
		}
		const extUri = this.uriIdentityService.extUri;
		const managed = this._managedWorkspaces.read(reader);
		const forgotten = this._forgottenWorkspaceFiles.read(reader);
		const lastUsed = this._lastUsed.read(reader);
		const used = (file: { readonly uri: URI }) => lastUsed.get(extUri.getComparisonKey(file.uri)) ?? -1;
		return this.recentWorkspacesService.vsCodeRecentWorkspaceFiles.read(reader)
			.filter(file =>
				// A workspace file of one folder is listed as that folder already
				file.folders.length > 1
				// VS Code's untitled workspaces are its own scratch files
				&& !extUri.isEqualOrParent(file.uri, this.untitledWorkspacesHome)
				&& !forgotten.has(extUri.getComparisonKey(file.uri))
				&& !managed.some(workspace => isSessionWorkspaceUri(workspace, file.uri, extUri))
				// The folders of a remote VS Code window, which no session can work in here
				&& file.folders.every(folder => this.fileService.hasProvider(folder)))
			// Those used in the Agents window first, most recently used first, and the others in VS Code's history order, so
			// that the limit keeps a file used here
			.sort((a, b) => used(b) - used(a))
			.slice(0, MAX_RECENT_WORKSPACE_FILES)
			.map(file => this._withAppearance({ uri: file.uri, name: file.name, folders: [...file.folders], owned: false }, file));
	});

	readonly workspaces: IObservable<readonly IRecentSessionWorkspace[]> = derived(this, reader => [...this._managedWorkspaces.read(reader), ...this.recentWorkspaceFiles.read(reader)]);

	private readonly untitledWorkspacesHome: URI;
	private readonly _workspaceFile: SessionWorkspaceFile;

	/** The icon and color kept on this computer, by comparison key; the workspace file's own icon and color win over them. */
	private _localAppearance = new Map<string, ISessionWorkspaceAppearance>();
	private readonly _fileWatchers = this._register(new DisposableMap<string>());
	/** The comparison keys of the workspace files that changed on disk since they were last read. */
	private readonly _changedFiles = new Set<string>();
	/** Refreshes run one after another, so that an older read never wins over a newer one. */
	private readonly _refreshes = new Sequencer();
	/**
	 * Creates and updates run one after another, since each one decides from the workspaces that the one before it left,
	 * for example the file that a rename moved a workspace to. Removing is not queued behind them: an update in
	 * progress keeps a workspace that is removed meanwhile removed (see {@link _removals}), and an update still waiting
	 * for a workspace that is removed meanwhile is dropped.
	 */
	private readonly _mutations = new Sequencer();
	private _queuedMutations = 0;
	/**
	 * The URIs that workspaces had before a queued update moved them, for example an owned workspace file that a rename
	 * moved, by their comparison keys, so that an update queued meanwhile with the URI it had follows it.
	 * Cleared when no create or update is queued.
	 */
	private readonly _movedUris = new Map<string, URI>();
	private readonly _refreshScheduler = this._register(new RunOnceScheduler(() => {
		const changed = new Set(this._changedFiles);
		this._changedFiles.clear();
		void this._refreshes.queue(() => this._refresh(changed));
	}, 300));
	/** When each workspace was last removed, by the comparison keys of its URIs, so that an update finishing after its workspace was removed does not add it again. */
	private readonly _removedAt = new Map<string, number>();
	private _removals = 0;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@IConfigurationService configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspacesService: ISessionsRecentWorkspacesService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkspacesService private readonly workspacesService: IWorkspacesService,
		@IProductService productService: IProductService,
	) {
		super();

		this._workspaceFile = new SessionWorkspaceFile(uriIdentityService.extUri);
		this.untitledWorkspacesHome = environmentService.untitledWorkspacesHome;
		this.enabled = observableSessionWorkspacesEnabled(configurationService, productService);

		this._lastUsed.set(this._readStoredLastUsed(), undefined);
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, STORAGE_KEY_WORKSPACES_LAST_USED, this._store)(() => {
			const lastUsed = this._readStoredLastUsed();
			if (!isSameLastUsed(lastUsed, this._lastUsed.get())) {
				this._lastUsed.set(lastUsed, undefined);
			}
		}));
		this._managedWorkspaces.set(this._readStorage(), undefined);
		// The windows of all profiles share the catalogue
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, STORAGE_KEY_WORKSPACES, this._store)(e => {
			if (e.external) {
				const workspaces = this._readStorage();
				this._managedWorkspaces.set(workspaces, undefined);
				if (this.enabled.get()) {
					const unverified = workspaces.filter(workspace => workspace.owned && workspace.skippedFolders === undefined);
					if (unverified.length) {
						const keys = new Set(unverified.map(workspace => this.uriIdentityService.extUri.getComparisonKey(workspace.uri)));
						void this._refreshes.queue(() => this._refresh(keys));
					}
				}
			}
		}));
		this._forgottenWorkspaceFiles.set(this._readForgottenWorkspaceFiles(), undefined);
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, STORAGE_KEY_FORGOTTEN_WORKSPACE_FILES, this._store)(e => {
			if (e.external) {
				this._forgottenWorkspaceFiles.set(this._readForgottenWorkspaceFiles(), undefined);
			}
		}));

		// Workspace files are read and watched only while workspaces are enabled
		this._register(autorun(reader => {
			if (this.enabled.read(reader)) {
				void this.refresh();
			}
		}));
		this._register(autorun(reader => this._watchWorkspaceFiles(this.enabled.read(reader) ? this._managedWorkspaces.read(reader) : [])));
		// The recent workspace files of VS Code's are watched too, to follow one that is edited elsewhere
		this._register(autorun(reader => {
			if (this.enabled.read(reader)) {
				reader.store.add(this.recentWorkspacesService.watchWorkspaceFiles());
			}
		}));
	}

	getWorkspace(uri: URI): IRecentSessionWorkspace | undefined {
		return this._getManagedWorkspace(uri) ?? this.recentWorkspaceFiles.get().find(file => this.uriIdentityService.extUri.isEqual(file.uri, uri));
	}

	async resolveWorkspaceFile(workspaceFile: URI): Promise<IResolvedSessionWorkspaceFile> {
		const managed = this._getManagedWorkspace(workspaceFile);
		let parsed: ISessionWorkspaceFileContent;
		try {
			parsed = await this._readWorkspaceFile(workspaceFile, await this._getRemoteAuthorities());
		} catch (error) {
			// What is known about a managed workspace file stays, rather than folders that may be on another computer
			if (this._isFoldersUnknownError(error) && managed && this.uriIdentityService.extUri.isEqual(managed.uri, workspaceFile)) {
				// Its folders are the catalogue's, as the file was last read, and not a partial read of it now
				return { ...managed, skippedFolders: managed.skippedFolders ?? true };
			}
			throw error;
		}
		const local = this._localAppearance.get(this.uriIdentityService.extUri.getComparisonKey(workspaceFile));
		return {
			...this._withAppearance({
				uri: workspaceFile,
				name: parsed.name,
				folders: parsed.folders,
				owned: managed?.owned ?? isOwnedSessionWorkspaceFile(workspaceFile, this.environmentService),
				...(managed?.previousUris ? { previousUris: managed.previousUris } : {}),
			}, this._displayAppearance(parsed, local)),
			skippedFolders: parsed.hasErrors,
		};
	}

	createWorkspace(name: string, folders: readonly URI[], appearance?: ISessionWorkspaceAppearance): Promise<IRecentSessionWorkspace> {
		return this._queueMutation(() => this._createWorkspace(name, folders, appearance));
	}

	private _queueMutation<T>(mutation: () => Promise<T>): Promise<T> {
		this._queuedMutations++;
		return this._mutations.queue(async () => {
			try {
				return await mutation();
			} finally {
				if (--this._queuedMutations === 0) {
					this._movedUris.clear();
				}
			}
		});
	}

	/** The URI that a workspace has now, which an update queued before may have moved from `uri`. */
	private _currentUri(uri: URI): URI {
		const extUri = this.uriIdentityService.extUri;
		if (this._managedWorkspaces.get().some(workspace => extUri.isEqual(workspace.uri, uri))) {
			return uri;
		}
		return this._movedUris.get(extUri.getComparisonKey(uri)) ?? uri;
	}

	/**
	 * Creates an owned workspace file of its own, with its icon and color, also for one folder: a workspace is never the
	 * folder itself, so several workspaces can have the same folder.
	 */
	private async _createWorkspace(name: string, folders: readonly URI[], appearance: ISessionWorkspaceAppearance | undefined): Promise<IRecentSessionWorkspace> {
		if (!folders.length) {
			throw new Error(localize('workspaceWithoutFolders', "A workspace needs at least one folder."));
		}
		const uri = joinPath(getOwnedSessionWorkspacesHome(this.environmentService), generateUuid(), this._workspaceFile.toFileName(name));
		const content = this._workspaceFile.stringify(uri, { name, folders, icon: appearance?.icon ?? null, color: appearance?.color ?? null }, { forceAbsolute: true });
		await this.fileService.writeFile(uri, VSBuffer.fromString(content));
		this._setLocalAppearance(uri, undefined);
		const workspace = this._withAppearance({ uri, name, folders: [...folders], skippedFolders: false, owned: true }, appearance);
		this._upsert(workspace);
		return workspace;
	}

	updateWorkspace(uri: URI, update: ISessionWorkspaceUpdate): Promise<IRecentSessionWorkspace> {
		const removals = this._removals;
		return this._queueMutation(async () => {
			const current = this._currentUri(uri);
			// A workspace removed, also before its update was asked for or in another window, stays removed, and its file is
			// not written again
			if (this._wasRemoved([uri, current], removals)) {
				throw new CancellationError();
			}
			return this._updateWorkspace(current, update, removals);
		});
	}

	restoreWorkspaceFile(uri: URI): Promise<IRecentSessionWorkspace> {
		const removals = this._removals;
		return this._queueMutation(async () => {
			const current = this._currentUri(uri);
			const existing = this._getManagedWorkspace(current);
			// A workspace removed while its restore waited stays removed, and its file is not written again
			if (!existing || this._removedSince([uri, current], removals)) {
				throw new CancellationError();
			}
			const local = this._localAppearance.get(this.uriIdentityService.extUri.getComparisonKey(existing.uri));
			// Only a file that is still missing is written; one that exists again, such as one restored elsewhere, is kept
			let written = false;
			const { parsed } = await this._editWorkspaceFile(existing.uri, file => {
				written = !file;
				return file ? {} : { name: existing.name, folders: existing.folders, icon: existing.icon ?? null, color: existing.color ?? null };
			}, { forceAbsolute: existing.owned, knownFolders: existing.folders });
			if (written) {
				this._setLocalAppearance(existing.uri, undefined);
			}
			const workspace = this._withAppearance({ ...this._withoutReadState(existing), ...workspaceFileFields(parsed) }, written ? parsed : this._displayAppearance(parsed, local));
			this._replace(existing.uri, workspace, removals);
			return workspace;
		});
	}

	/**
	 * @param removals The count of removals when the update was asked for, so that a workspace removed since is not
	 * added again.
	 */
	private async _updateWorkspace(uri: URI, update: ISessionWorkspaceUpdate, removals: number): Promise<IRecentSessionWorkspace> {
		const extUri = this.uriIdentityService.extUri;
		const existing = this._getManagedWorkspace(uri);

		// Only the icon or color changed
		if (existing && update.name === undefined && update.folders === undefined) {
			const workspace = await this._writeFileAppearance(existing, update);
			this._replace(existing.uri, workspace, removals);
			return workspace;
		}

		if (update.folders && !update.folders.length) {
			throw new Error(localize('workspaceWithoutFolders', "A workspace needs at least one folder."));
		}

		// The workspace file, also when `uri` is one that it had before
		const fileUri = existing?.uri ?? uri;
		const local = this._localAppearance.get(extUri.getComparisonKey(fileUri));
		const { parsed, remoteFromRecents } = await this._editWorkspaceFile(fileUri, current => current
			? { name: update.name, folders: update.folders, ...this._toFileAppearanceEdit(update) }
			// A missing file is written again from what is known about the workspace
			: { name: update.name ?? existing?.name, folders: update.folders ?? existing?.folders, icon: update.icon === undefined ? existing?.icon : update.icon, color: update.color === undefined ? existing?.color : update.color },
			{ forceAbsolute: existing?.owned, knownFolders: existing?.folders });
		const remainingLocal = this._remainingLocalAppearance(update, local);
		this._setLocalAppearance(fileUri, undefined);

		// An owned workspace file is named after the workspace, which VS Code names its window after; a user's file keeps its name.
		// So does one that only VS Code's recently opened list tells is on a remote, which knows it by this name only.
		let newUri = fileUri;
		if (existing?.owned && isOwnedSessionWorkspaceFile(fileUri, this.environmentService) && update.name !== undefined && !remoteFromRecents) {
			const renamed = joinPath(dirname(fileUri), this._workspaceFile.toFileName(parsed.name));
			// Also a name that differs only in case, which the file system can ignore when it compares paths
			if (basename(renamed) !== basename(fileUri)) {
				await this.fileService.move(fileUri, renamed);
				newUri = renamed;
			}
		}
		this._setLocalAppearance(newUri, remainingLocal);
		const workspace = this._withAppearance({ uri: newUri, ...workspaceFileFields(parsed), owned: existing?.owned ?? isOwnedSessionWorkspaceFile(newUri, this.environmentService) }, this._displayAppearance(parsed, remainingLocal));
		const result = existing ? this._withHistory(existing, workspace) : workspace;
		this._replace(fileUri, result, removals);
		return result;
	}

	async removeWorkspace(uri: URI, options?: ISessionWorkspaceRemoveOptions): Promise<void> {
		const workspace = this._getManagedWorkspace(uri);
		const file = workspace?.uri ?? uri;
		const deleteFile = !!options?.deleteFile && hasWorkspaceFileExtension(file);
		// A user's own workspace file is only ever moved to the trash, never deleted permanently
		if (deleteFile && !isOwnedSessionWorkspaceFile(file, this.environmentService) && !this.fileService.hasCapability(file, FileSystemProviderCapabilities.Trash)) {
			throw new SessionWorkspaceError(localize('workspaceFileNoTrash', "The workspace file '{0}' cannot be moved to the trash.", this.uriIdentityService.extUri.basename(file)), 'noTrash');
		}
		// The workspace stays when its file cannot be deleted
		if (deleteFile) {
			await this._deleteWorkspaceFile(file);
		}
		const extUri = this.uriIdentityService.extUri;
		// By URI, since a refresh while the file was deleted may have replaced the workspace object
		const remaining = workspace ? this._managedWorkspaces.get().filter(candidate => !extUri.isEqual(candidate.uri, workspace.uri)) : this._managedWorkspaces.get();
		// A former file of the workspace that another workspace has now stays with that one
		const removed = (workspace ? getSessionWorkspaceUris(workspace) : [uri]).filter(removedUri => !remaining.some(other => isSessionWorkspaceUri(other, removedUri, extUri)));
		this._recordRemoval(removed);
		if (workspace) {
			this._persist(remaining);
		}
		// Its workspace files are not listed with the recent workspace files again, where VS Code may still have them
		for (const removedUri of removed.filter(hasWorkspaceFileExtension)) {
			this._setForgotten(removedUri, true);
		}
	}

	async openWorkspace(workspaceFile: URI): Promise<IRecentSessionWorkspace> {
		const workspace = await this.resolveWorkspaceFile(workspaceFile);
		if (!workspace.folders.length) {
			throw new Error(localize('workspaceFileWithoutFolders', "The workspace file has no folders."));
		}
		this._upsert(workspace);
		this._setForgotten(workspaceFile, false);
		return workspace;
	}

	touchWorkspace(uri: URI): void {
		const workspace = this._getManagedWorkspace(uri);
		if (workspace) {
			this._upsert(workspace);
		} else if (this.getWorkspace(uri)) {
			this._recordLastUsed(uri);
		}
	}

	getRecencies(): ResourceMap<IWorkspaceRecency> {
		const extUri = this.uriIdentityService.extUri;
		const lastUsed = this._lastUsed.get();
		const recencies = new ResourceMap<IWorkspaceRecency>(uri => extUri.getComparisonKey(uri));
		// Most recently used first, also those that a version that did not record when used: none was used before the ones after it
		const managed = this._managedWorkspaces.get();
		let latest = 0;
		for (let index = managed.length - 1; index >= 0; index--) {
			latest = Math.max(latest, lastUsed.get(extUri.getComparisonKey(managed[index].uri)) ?? 0);
			recencies.set(managed[index].uri, { lastUsed: latest });
		}
		const historyIndexes = new Map(this.recentWorkspacesService.vsCodeRecentWorkspaceFiles.get().map(file => [extUri.getComparisonKey(file.uri), file.historyIndex]));
		for (const file of this.recentWorkspaceFiles.get()) {
			const key = extUri.getComparisonKey(file.uri);
			const used = lastUsed.get(key);
			const historyIndex = historyIndexes.get(key);
			recencies.set(file.uri, used !== undefined ? { lastUsed: used } : historyIndex !== undefined ? { historyIndex } : {});
		}
		return recencies;
	}

	refresh(): Promise<void> {
		return this._refreshes.queue(() => this._refresh(undefined));
	}

	/** Rereads the managed workspace files, or only those with the given comparison keys. */
	private async _refresh(keys: ReadonlySet<string> | undefined): Promise<void> {
		const extUri = this.uriIdentityService.extUri;
		const reads = new Limiter<readonly [IRecentSessionWorkspace, IRecentSessionWorkspace]>(MAX_CONCURRENT_READS);
		try {
			const toRead = this._managedWorkspaces.get().filter(workspace => !keys || keys.has(extUri.getComparisonKey(workspace.uri)));
			if (!toRead.length) {
				return;
			}
			const remoteAuthorities = await this._getRemoteAuthorities();
			const read = await Promise.all(toRead
				.map(workspace => reads.queue(async (): Promise<readonly [IRecentSessionWorkspace, IRecentSessionWorkspace]> => {
					try {
						const rest = this._withoutReadState(workspace);
						const parsed = await this._readWorkspaceFile(workspace.uri, remoteAuthorities);
						const local = this._localAppearance.get(extUri.getComparisonKey(workspace.uri));
						return [workspace, this._withAppearance({ ...rest, ...workspaceFileFields(parsed) }, this._displayAppearance(parsed, local))];
					} catch (error) {
						// What is known about the workspace stays, rather than folders that may be on another computer
						if (this._isFoldersUnknownError(error)) {
							return [workspace, workspace];
						}
						this.logService.trace('[SessionWorkspaces] Could not read a workspace file', error);
						return [workspace, this._withReadError(workspace, error)];
					}
				})));
			// Only workspaces that are unchanged since they were read take what was read, and unchanged ones keep their object
			const refreshed = new Map<IRecentSessionWorkspace, IRecentSessionWorkspace>();
			let persist = false;
			for (const [before, after] of read) {
				if (!this._isSameWorkspace(before, after)) {
					refreshed.set(before, after);
					persist = true;
				} else if (before.skippedFolders !== after.skippedFolders) {
					// Folder completeness is verified in each window, not persisted in the shared catalogue.
					refreshed.set(before, after);
				}
			}
			if (refreshed.size) {
				const workspaces = this._managedWorkspaces.get().map(workspace => refreshed.get(workspace) ?? workspace);
				if (persist) {
					this._persist(workspaces);
				} else {
					this._managedWorkspaces.set(workspaces, undefined);
				}
			}
		} finally {
			reads.dispose();
		}
	}

	/** The workspace without what the last read of its file found wrong with it. */
	private _withoutReadState(workspace: IRecentSessionWorkspace): IRecentSessionWorkspace {
		const { missing: _missing, unreadable: _unreadable, ...rest } = workspace;
		return rest;
	}

	/** The workspace as one whose file could not be read: gone, or there but not readable. */
	private _withReadError(workspace: IRecentSessionWorkspace, error: unknown): IRecentSessionWorkspace {
		return { ...this._withoutReadState(workspace), missing: true, ...(this._isNotFoundError(error) ? {} : { unreadable: true }) };
	}

	private _isNotFoundError(error: unknown): boolean {
		return toFileSystemProviderErrorCode(error as Error) === FileSystemProviderErrorCode.FileNotFound || (error as FileOperationError).fileOperationResult === FileOperationResult.FILE_NOT_FOUND;
	}

	private _isSameWorkspace(a: IRecentSessionWorkspace, b: IRecentSessionWorkspace): boolean {
		return a.name === b.name && a.icon === b.icon && a.color === b.color && !!a.missing === !!b.missing && !!a.unreadable === !!b.unreadable
			&& isSameSessionWorkspaceFolders(a.folders, b.folders, this.uriIdentityService.extUri);
	}

	private _getManagedWorkspace(uri: URI): IRecentSessionWorkspace | undefined {
		const extUri = this.uriIdentityService.extUri;
		const workspaces = this._managedWorkspaces.get();
		// A workspace's current file wins over one that another workspace had before
		return workspaces.find(workspace => extUri.isEqual(workspace.uri, uri)) ?? workspaces.find(workspace => isSessionWorkspaceUri(workspace, uri, extUri));
	}

	/**
	 * Reads a workspace file with the remotes from {@link _getRemoteAuthorities}. Throws a `foldersUnknown`
	 * {@link SessionWorkspaceError} when those are unknown and the file has folder paths that may be on a remote.
	 */
	private async _readWorkspaceFile(uri: URI, remoteAuthorities: ReadonlyMap<string, string> | undefined): Promise<ISessionWorkspaceFileContent> {
		const content = (await this.fileService.readFile(uri, { limits: { size: MAX_WORKSPACE_FILE_SIZE } })).value.toString();
		if (!remoteAuthorities && this._workspaceFile.hasAmbiguousFolderPaths(content, uri)) {
			throw this._foldersUnknownError(this.uriIdentityService.extUri.basename(uri));
		}
		return this._workspaceFile.parse(content, uri, { remoteAuthority: remoteAuthorities?.get(this.uriIdentityService.extUri.getComparisonKey(uri)) });
	}

	/** A workspace file has potentially remote paths, but VS Code's recently opened list cannot be read. */
	private _foldersUnknownError(fileName: string): SessionWorkspaceError {
		return new SessionWorkspaceError(localize('workspaceFileFoldersUnknown', "The folders of the workspace file '{0}' were not read or changed, since it is unknown whether they are on this computer or on a remote.", fileName), 'foldersUnknown');
	}

	private _isFoldersUnknownError(error: unknown): boolean {
		return error instanceof SessionWorkspaceError && error.code === 'foldersUnknown';
	}

	/**
	 * The remotes that VS Code opened workspace files in, by the comparison keys of the files, for files that do not say so
	 * themselves; `undefined` when VS Code's recently opened list cannot be read. Read from that list itself, which has them
	 * also for files whose folders are all on a remote.
	 */
	private async _getRemoteAuthorities(): Promise<ReadonlyMap<string, string> | undefined> {
		try {
			const { workspaces } = await this.workspacesService.getRecentlyOpened();
			const authorities = new Map<string, string>();
			for (const entry of workspaces) {
				if (isRecentWorkspace(entry) && entry.remoteAuthority) {
					authorities.set(this.uriIdentityService.extUri.getComparisonKey(entry.workspace.configPath), entry.remoteAuthority);
				}
			}
			return authorities;
		} catch (error) {
			this.logService.warn('[SessionWorkspaces] Could not read the recently opened workspaces', error);
			return undefined;
		}
	}

	/**
	 * Writes the icon and color into the workspace file, keeping them on this computer and warning when that fails. The
	 * workspace takes the name and folders that the file has then, which may have been edited elsewhere since it was read.
	 */
	private async _writeFileAppearance(workspace: IRecentSessionWorkspace, update: ISessionWorkspaceUpdate): Promise<IRecentSessionWorkspace> {
		const local = this._localAppearance.get(this.uriIdentityService.extUri.getComparisonKey(workspace.uri));
		try {
			const { parsed } = await this._editWorkspaceFile(workspace.uri, current => {
				if (!current) {
					throw new FileOperationError(localize('workspaceFileNotFound', "The workspace file does not exist."), FileOperationResult.FILE_NOT_FOUND);
				}
				return this._toFileAppearanceEdit(update);
			}, { knownFolders: workspace.folders });
			const remainingLocal = this._remainingLocalAppearance(update, local);
			this._setLocalAppearance(workspace.uri, remainingLocal);
			return this._withAppearance({ ...this._withoutReadState(workspace), ...workspaceFileFields(parsed) }, this._displayAppearance(parsed, remainingLocal));
		} catch (error) {
			const missing = error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_NOT_FOUND;
			const appearance: ISessionWorkspaceAppearance = {
				icon: update.icon === undefined ? workspace.icon : update.icon ?? undefined,
				color: update.color === undefined ? workspace.color : update.color ?? undefined,
			};
			this._setLocalAppearance(workspace.uri, appearance);
			this.notificationService.warn(localize('workspaceAppearanceNotSaved', "Could not save the icon and color of '{0}' in its workspace file. They are kept on this computer only. {1}", workspace.name, toErrorMessage(error)));
			return this._withAppearance(missing ? { ...this._withoutReadState(workspace), missing: true } : workspace, appearance);
		}
	}

	/**
	 * Applies an edit to a workspace file, or writes a missing one, and returns what the file has then, and whether only
	 * VS Code's recently opened list tells, or would tell, whether its folder paths are on a remote. The file is validated
	 * before and after the edit, and written only if it did not change since it was read; when it did, the edit is applied
	 * once more to its new content, since an edit only sets the properties that it has.
	 *
	 * When that list cannot be read and the file has folder paths that may be on a remote, its folders are not changed and
	 * the returned ones are `knownFolders`; without those, the edit is refused.
	 */
	private async _editWorkspaceFile(uri: URI, toEdit: (current: ISessionWorkspaceFileContent | undefined) => ISessionWorkspaceFileEdit, options?: { readonly forceAbsolute?: boolean; readonly knownFolders?: readonly URI[] }): Promise<{ readonly parsed: ISessionWorkspaceFileContent; readonly remoteFromRecents: boolean }> {
		const extUri = this.uriIdentityService.extUri;
		const authorities = await this._getRemoteAuthorities();
		const remoteAuthority = authorities?.get(extUri.getComparisonKey(uri));
		for (let attempt = 0; ; attempt++) {
			let file: IFileContent | undefined;
			try {
				file = await this.fileService.readFile(uri, { limits: { size: MAX_WORKSPACE_FILE_SIZE } });
			} catch (error) {
				// Only a file that is missing from the start is written new; one deleted meanwhile stays deleted
				if (attempt > 0 || (error as FileOperationError).fileOperationResult !== FileOperationResult.FILE_NOT_FOUND) {
					throw error;
				}
			}
			const existing = file?.value.toString();
			const current = existing === undefined ? undefined : this._workspaceFile.parse(existing, uri, { remoteAuthority });
			const edit = toEdit(current);
			// Not knowing where VS Code opened the file, its folder paths may be paths on a remote that rewriting would lose,
			// and that are not this computer's folders
			const foldersUnknown = !authorities && existing !== undefined && this._workspaceFile.hasAmbiguousFolderPaths(existing, uri);
			if (foldersUnknown && (edit.folders || !options?.knownFolders)) {
				throw this._foldersUnknownError(extUri.basename(uri));
			}
			const updated = this._workspaceFile.stringify(uri, edit, { existing, forceAbsolute: options?.forceAbsolute, remoteAuthority });
			try {
				// An edit that sets nothing leaves an existing file as it is, also its formatting
				const setsSomething = edit.name !== undefined || edit.folders !== undefined || edit.icon !== undefined || edit.color !== undefined;
				if (!file) {
					await this.fileService.createFile(uri, VSBuffer.fromString(updated), { overwrite: false });
				} else if (setsSomething && updated !== existing) {
					// The file service lets an edit that keeps the size of the file through, so any newer modification counts
					const stat = await this.fileService.stat(uri);
					if (stat.mtime !== file.mtime || stat.etag !== file.etag) {
						throw new FileOperationError(localize('workspaceFileModified', "The workspace file '{0}' was changed meanwhile.", extUri.basename(uri)), FileOperationResult.FILE_MODIFIED_SINCE);
					}
					await this.fileService.writeFile(uri, VSBuffer.fromString(updated), { etag: file.etag, mtime: file.mtime });
				}
				const parsed = this._workspaceFile.parse(updated, uri, { remoteAuthority });
				const remoteFromRecents = this._workspaceFile.hasAmbiguousFolderPaths(updated, uri) && (!authorities || authorities.has(extUri.getComparisonKey(uri)));
				return { parsed: foldersUnknown && options?.knownFolders ? { ...parsed, folders: [...options.knownFolders], hasErrors: true } : parsed, remoteFromRecents };
			} catch (error) {
				const result = (error as FileOperationError).fileOperationResult;
				if (attempt === 0 && result === FileOperationResult.FILE_MODIFIED_SINCE) {
					continue;
				}
				// A file without write permission is write locked on disk; a read-only file system denies permission
				if (result === FileOperationResult.FILE_WRITE_LOCKED || result === FileOperationResult.FILE_PERMISSION_DENIED) {
					this.logService.warn('[SessionWorkspaces] Could not write a read-only workspace file', error);
					throw new SessionWorkspaceError(localize('workspaceFileReadOnly', "The workspace file '{0}' is read-only.", extUri.basename(uri)), 'readOnly');
				}
				throw error;
			}
		}
	}

	private _withAppearance(workspace: IRecentSessionWorkspace, appearance: ISessionWorkspaceAppearance | undefined): IRecentSessionWorkspace {
		const { icon: _icon, color: _color, ...rest } = workspace;
		return {
			...rest,
			...(appearance?.icon ? { icon: appearance.icon } : {}),
			...(appearance?.color ? { color: appearance.color } : {}),
		};
	}

	/** Only the icon and color that the update sets are written to the workspace file. */
	private _toFileAppearanceEdit(update: ISessionWorkspaceUpdate): Pick<ISessionWorkspaceFileEdit, 'icon' | 'color'> {
		return { icon: update.icon, color: update.color };
	}

	/** The icon and color omitted by an update are still kept on this computer. */
	private _remainingLocalAppearance(update: ISessionWorkspaceUpdate, local: ISessionWorkspaceAppearance | undefined): ISessionWorkspaceAppearance | undefined {
		return local && {
			icon: update.icon === undefined ? local.icon : undefined,
			color: update.color === undefined ? local.color : undefined,
		};
	}

	private _displayAppearance(file: ISessionWorkspaceAppearance, local: ISessionWorkspaceAppearance | undefined): ISessionWorkspaceAppearance {
		return { icon: file.icon ?? local?.icon, color: file.color ?? local?.color };
	}

	private _setLocalAppearance(uri: URI, appearance: ISessionWorkspaceAppearance | undefined): void {
		const key = this.uriIdentityService.extUri.getComparisonKey(uri);
		if (appearance?.icon || appearance?.color) {
			this._localAppearance.set(key, { icon: appearance.icon, color: appearance.color });
		} else {
			this._localAppearance.delete(key);
		}
	}

	/** The workspace replacing `existing`, remembering the workspace files that `existing` had, which sessions may still reference. */
	private _withHistory(existing: IRecentSessionWorkspace, workspace: IRecentSessionWorkspace): IRecentSessionWorkspace {
		const extUri = this.uriIdentityService.extUri;
		const previous = [...existing.previousUris ?? [], existing.uri].filter((candidate, index, all) =>
			!extUri.isEqual(candidate, workspace.uri) && all.findIndex(other => extUri.isEqual(other, candidate)) === index);
		const { previousUris: _previousUris, ...rest } = workspace;
		return previous.length ? { ...rest, previousUris: previous } : rest;
	}

	/** Moves a workspace file to the trash, or deletes an owned one where there is no trash, and the folder of an owned workspace file when nothing else is in it. Never deletes a folder named like a workspace file. */
	private async _deleteWorkspaceFile(uri: URI): Promise<void> {
		let exists = true;
		try {
			if ((await this.fileService.stat(uri)).isDirectory) {
				throw new SessionWorkspaceError(localize('workspaceFileIsFolder', "'{0}' is a folder, not a workspace file.", this.uriIdentityService.extUri.basename(uri)), 'folderNotWorkspaceFile');
			}
		} catch (error) {
			// A workspace file that is gone already counts as deleted
			if (!this._isNotFoundError(error)) {
				throw error;
			}
			exists = false;
		}
		if (exists) {
			const useTrash = this.fileService.hasCapability(uri, FileSystemProviderCapabilities.Trash);
			await this.fileService.del(uri, { useTrash });
		}
		if (!isOwnedSessionWorkspaceFile(uri, this.environmentService)) {
			return;
		}
		// A non-recursive delete removes the folder only while it is empty, also if something is added to it meanwhile
		try {
			const folder = await this.fileService.resolve(dirname(uri));
			if (!folder.children?.length) {
				await this.fileService.del(folder.resource, { recursive: false });
			}
		} catch (error) {
			this.logService.trace('[SessionWorkspaces] Did not delete the folder of the workspace file', error);
		}
	}

	/** Watches each managed workspace file, rereading the files when one changes. */
	private _watchWorkspaceFiles(workspaces: readonly IRecentSessionWorkspace[]): void {
		const extUri = this.uriIdentityService.extUri;
		const files = new Map(workspaces.filter(workspace => this.fileService.hasProvider(workspace.uri)).map(workspace => [extUri.getComparisonKey(workspace.uri), workspace.uri]));
		for (const key of [...this._fileWatchers.keys()]) {
			if (!files.has(key)) {
				this._fileWatchers.deleteAndDispose(key);
			}
		}
		for (const [key, uri] of files) {
			if (!this._fileWatchers.has(key)) {
				const store = new DisposableStore();
				const watcher = store.add(this.fileService.createWatcher(uri, { recursive: false, excludes: [] }));
				store.add(watcher.onDidChange(event => {
					if (event.affects(uri)) {
						this._changedFiles.add(key);
						this._refreshScheduler.schedule();
					}
				}));
				this._fileWatchers.set(key, store);
			}
		}
	}

	private _setForgotten(uri: URI, forgotten: boolean): void {
		const key = this.uriIdentityService.extUri.getComparisonKey(uri);
		const keys = new Set(this._forgottenWorkspaceFiles.get());
		if (forgotten === keys.has(key)) {
			return;
		}
		if (forgotten) {
			keys.add(key);
		} else {
			keys.delete(key);
		}
		this._forgottenWorkspaceFiles.set(keys, undefined);
		if (keys.size) {
			this.storageService.store(STORAGE_KEY_FORGOTTEN_WORKSPACE_FILES, JSON.stringify([...keys]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(STORAGE_KEY_FORGOTTEN_WORKSPACE_FILES, StorageScope.APPLICATION);
		}
	}

	private _readForgottenWorkspaceFiles(): ReadonlySet<string> {
		const stored = this.storageService.getObject<unknown[]>(STORAGE_KEY_FORGOTTEN_WORKSPACE_FILES, StorageScope.APPLICATION, []);
		return new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string') : []);
	}

	/**
	 * Puts `workspace` where the workspace at `previousUri` is now, dropping any other entry with its URI. When that
	 * workspace is gone, `workspace` is added unless it was removed, after `removals` was read or in another window.
	 */
	private _replace(previousUri: URI, workspace: IRecentSessionWorkspace, removals: number): void {
		const extUri = this.uriIdentityService.extUri;
		const workspaces = this._managedWorkspaces.get().filter(candidate => extUri.isEqual(candidate.uri, previousUri) || !extUri.isEqual(candidate.uri, workspace.uri));
		const index = workspaces.findIndex(candidate => extUri.isEqual(candidate.uri, previousUri));
		if (index >= 0) {
			workspaces[index] = workspace;
		} else if (!this._wasRemoved([previousUri, workspace.uri], removals)) {
			// Such as an edit of a workspace only VS Code's history has, which is no use of it: it lists where when it was last
			// used puts it, not first
			const lastUsed = this._lastUsed.get();
			workspaces.splice(this._getRecencyIndex(workspaces, lastUsed.get(extUri.getComparisonKey(previousUri)) ?? lastUsed.get(extUri.getComparisonKey(workspace.uri)) ?? 0), 0, workspace);
		} else {
			return;
		}
		if (this._queuedMutations && !extUri.isEqual(previousUri, workspace.uri)) {
			const previousKey = extUri.getComparisonKey(previousUri);
			for (const [key, moved] of this._movedUris) {
				if (extUri.isEqual(moved, previousUri)) {
					this._movedUris.set(key, workspace.uri);
				}
			}
			this._movedUris.set(previousKey, workspace.uri);
			this._movedUris.delete(extUri.getComparisonKey(workspace.uri));
		}
		this._moveLastUsed(previousUri, workspace.uri);
		this._persist(capUnownedWorkspaces(workspaces));
	}

	/** Whether a workspace with one of `uris` was removed after `removals` was read. */
	private _removedSince(uris: readonly URI[], removals: number): boolean {
		return uris.some(uri => (this._removedAt.get(this.uriIdentityService.extUri.getComparisonKey(uri)) ?? 0) > removals);
	}

	/**
	 * Whether a workspace with one of `uris` was removed: after `removals` was read, or at any time, also in another window,
	 * as one that is not managed and whose workspace file is forgotten, which only removing it does.
	 */
	private _wasRemoved(uris: readonly URI[], removals: number): boolean {
		const extUri = this.uriIdentityService.extUri;
		const forgotten = this._forgottenWorkspaceFiles.get();
		return this._removedSince(uris, removals) || uris.some(uri => forgotten.has(extUri.getComparisonKey(uri)) && !this._getManagedWorkspace(uri));
	}

	private _recordRemoval(uris: readonly URI[]): void {
		this._removals++;
		for (const uri of uris) {
			this._removedAt.set(this.uriIdentityService.extUri.getComparisonKey(uri), this._removals);
		}
	}

	/** Puts `workspace` first, dropping the entry with its URI, and records that it was used now. */
	private _upsert(workspace: IRecentSessionWorkspace): void {
		const extUri = this.uriIdentityService.extUri;
		const workspaces = [workspace, ...this._managedWorkspaces.get().filter(candidate => !extUri.isEqual(candidate.uri, workspace.uri))];
		this._recordLastUsed(workspace.uri);
		this._persist(capUnownedWorkspaces(workspaces));
	}

	/** Where a workspace last used at `time` lists among `workspaces`: before the first one it was used no earlier than. */
	private _getRecencyIndex(workspaces: readonly IRecentSessionWorkspace[], time: number): number {
		const extUri = this.uriIdentityService.extUri;
		const lastUsed = this._lastUsed.get();
		// As getRecencies tells it: none was used before the ones after it
		const recencies: number[] = [];
		let latest = 0;
		for (let index = workspaces.length - 1; index >= 0; index--) {
			latest = Math.max(latest, lastUsed.get(extUri.getComparisonKey(workspaces[index].uri)) ?? 0);
			recencies[index] = latest;
		}
		const index = recencies.findIndex(recency => recency <= time);
		return index === -1 ? workspaces.length : index;
	}

	private _recordLastUsed(uri: URI): void {
		const lastUsed = new Map(this._lastUsed.get());
		const key = this.uriIdentityService.extUri.getComparisonKey(uri);
		lastUsed.delete(key);
		this._writeLastUsed(new Map([[key, Date.now()] as const, ...[...lastUsed].sort((a, b) => b[1] - a[1])].slice(0, MAX_LAST_USED_WORKSPACES)));
	}

	/** Keeps when a workspace was last used as its URI changes, such as an owned workspace file that a rename moved. */
	private _moveLastUsed(previousUri: URI, uri: URI): void {
		const extUri = this.uriIdentityService.extUri;
		const previousKey = extUri.getComparisonKey(previousUri);
		const key = extUri.getComparisonKey(uri);
		const lastUsed = new Map(this._lastUsed.get());
		const previous = lastUsed.get(previousKey);
		if (previousKey === key || previous === undefined) {
			return;
		}
		lastUsed.delete(previousKey);
		lastUsed.set(key, Math.max(previous, lastUsed.get(key) ?? 0));
		this._writeLastUsed(lastUsed);
	}

	private _writeLastUsed(lastUsed: ReadonlyMap<string, number>): void {
		this._lastUsed.set(lastUsed, undefined);
		this.storageService.store(STORAGE_KEY_WORKSPACES_LAST_USED, JSON.stringify(Object.fromEntries(lastUsed)), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	/** The stored times, or none when they cannot be read, as the catalogue's own order still tells the recency of its workspaces. */
	private _readStoredLastUsed(): Map<string, number> {
		let stored: unknown;
		try {
			stored = this.storageService.getObject<Record<string, unknown>>(STORAGE_KEY_WORKSPACES_LAST_USED, StorageScope.APPLICATION, {});
		} catch {
			return new Map();
		}
		return new Map(isObject(stored) ? Object.entries(stored).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])) : []);
	}

	private _persist(workspaces: readonly IRecentSessionWorkspace[]): void {
		this._managedWorkspaces.set(workspaces, undefined);
		const extUri = this.uriIdentityService.extUri;
		const keys = new Set(workspaces.map(workspace => extUri.getComparisonKey(workspace.uri)));
		for (const key of [...this._localAppearance.keys()]) {
			if (!keys.has(key)) {
				this._localAppearance.delete(key);
			}
		}
		const stored: IStoredWorkspace[] = workspaces.map(workspace => {
			const local = this._localAppearance.get(extUri.getComparisonKey(workspace.uri));
			return {
				uri: workspace.uri.toJSON(),
				name: workspace.name,
				folders: workspace.folders.map(folder => folder.toJSON()),
				owned: workspace.owned,
				...(workspace.icon ? { icon: workspace.icon } : {}),
				...(workspace.color ? { color: workspace.color } : {}),
				...(local ? { local } : {}),
				...(workspace.previousUris?.length ? { previousUris: workspace.previousUris.map(previous => previous.toJSON()) } : {}),
			};
		});
		if (stored.length) {
			this.storageService.store(STORAGE_KEY_WORKSPACES, JSON.stringify(stored), StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(STORAGE_KEY_WORKSPACES, StorageScope.APPLICATION);
		}
	}

	private _readStorage(): IRecentSessionWorkspace[] {
		const extUri = this.uriIdentityService.extUri;
		const stored = this.storageService.getObject<unknown[]>(STORAGE_KEY_WORKSPACES, StorageScope.APPLICATION, []);
		const previous = new Map(this._managedWorkspaces.get().map(workspace => [extUri.getComparisonKey(workspace.uri), workspace]));
		const localAppearance = new Map<string, ISessionWorkspaceAppearance>();
		const workspaces = (Array.isArray(stored) ? stored : []).flatMap((entry): IRecentSessionWorkspace[] => {
			if (!isObject(entry)) {
				return [];
			}
			const { uri: storedUri, name, folders, owned, icon, color, local, previousUris } = entry as { readonly [K in keyof IStoredWorkspace]?: unknown };
			// Folders that are not all URIs would change the default folder; former files that are not URIs are skipped
			if (typeof name !== 'string' || !Array.isArray(folders) || !folders.every(isUriComponents)) {
				return [];
			}
			try {
				const uri = URI.revive(storedUri as UriComponents | undefined);
				if (!uri) {
					return [];
				}
				const key = extUri.getComparisonKey(uri);
				const localValue = this._readAppearance(local);
				if (localValue) {
					localAppearance.set(key, localValue);
				}
				const revivedPrevious = Array.isArray(previousUris) ? previousUris.filter(isUriComponents).map(previous => URI.revive(previous)) : [];
				const revivedFolders = folders.map(folder => URI.revive(folder));
				const known = previous.get(key);
				return [this._withAppearance({
					uri,
					name,
					folders: revivedFolders,
					skippedFolders: known && isSameSessionWorkspaceFolders(known.folders, revivedFolders, extUri) ? known.skippedFolders : undefined,
					owned: !!owned,
					...(known?.missing ? { missing: true, ...(known.unreadable ? { unreadable: true } : {}) } : {}),
					...(revivedPrevious.length ? { previousUris: revivedPrevious } : {}),
				}, { icon: typeof icon === 'string' ? icon : undefined, color: typeof color === 'string' ? color : undefined })];
			} catch {
				return [];
			}
		});
		this._localAppearance = localAppearance;
		return workspaces;
	}

	private _readAppearance(value: unknown): ISessionWorkspaceAppearance | undefined {
		if (!isObject(value)) {
			return undefined;
		}
		const { icon, color } = value as { icon?: unknown; color?: unknown };
		return { icon: typeof icon === 'string' ? icon : undefined, color: typeof color === 'string' ? color : undefined };
	}
}
