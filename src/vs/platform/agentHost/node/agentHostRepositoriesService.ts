/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SequencerByKey } from '../../../base/common/async.js';
import { structuralEquals } from '../../../base/common/equals.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { getWorkingDirectoryKey, getWorkingDirectoryScopeId } from '../common/agentHostWorkingDirectories.js';
import { readSessionRepositories } from '../common/meta/agentSessionRepositoriesMeta.js';
import { ISessionDataService } from '../common/sessionDataService.js';
import { ActionType } from '../common/state/sessionActions.js';
import { isAhpChatChannel, parseSubagentSessionUri, readFolderScopeGitState, readSessionGitState, type Repository, type URI as ProtocolURI } from '../common/state/sessionState.js';
import { getEffectiveWorkingDirectories } from './agentConfigurationService.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';

export const IAgentHostRepositoriesService = createDecorator<IAgentHostRepositoriesService>('agentHostRepositoriesService');

/** A Git repository of a session, as the host lists it in `SessionState.repositories` and `ChatState.repositories`. */
export interface IAgentHostRepository extends Repository {
	/** The session folders it was found in: the folders in it, or the folder it is nested in. */
	readonly folders: readonly ProtocolURI[];
	/** `folder` for a repository that folders are in, `nested` for one found in a subfolder of a folder. */
	readonly kind: 'folder' | 'nested';
}

/**
 * Publishes the Git repositories of each session and chat (`repositories`) with ids that the host persists with the
 * session: an id stays the same across restarts and when its repository moves into a worktree, and is never used for
 * another repository of the same session.
 */
export interface IAgentHostRepositoriesService {
	readonly _serviceBrand: undefined;

	/** The repository with `repositoryId` that `owner`, a session or chat, lists; `undefined` when it lists none with it. */
	getRepository(owner: ProtocolURI, repositoryId: string): IAgentHostRepository | undefined;

	/** Resolves once the repositories of `session` and its chats are published from their current state. */
	whenUpdated(session: ProtocolURI): Promise<void>;
}

/** Session database key of the ids the session's repositories have had (see {@link IPersistedRepositoryId}). */
export const SESSION_REPOSITORY_IDS_METADATA_KEY = 'agentHost.repositoryIds';

/** The most ids a session remembers, so that a repository that comes back gets its id again. */
const MAX_REMEMBERED_REPOSITORY_IDS = 256;

interface IPersistedRepositoryId {
	readonly id: string;
	readonly root: ProtocolURI;
	/** For a repository that a folder is in, the folder: its root can be recorded later, or in another form. */
	readonly folder?: ProtocolURI;
}

interface IRepositoryCandidate {
	readonly root: ProtocolURI;
	readonly folders: ProtocolURI[];
	readonly kind: 'folder' | 'nested';
}

/**
 * The repositories of `folders` in folder order, without duplicates: for each folder, the repositories that
 * `sessionRepositories` metadata records for it (its own, then those nested in it), else the folder itself when it has
 * Git state of its own. A repository that several folders are in lists each of them.
 */
export function collectSessionRepositories(folders: readonly ProtocolURI[], meta: Record<string, unknown> | undefined): IRepositoryCandidate[] {
	const recorded = readSessionRepositories(meta);
	const repositories: IRepositoryCandidate[] = [];
	const byKey = new Map<string, IRepositoryCandidate>();
	const add = (root: ProtocolURI, folder: ProtocolURI, kind: 'folder' | 'nested') => {
		const key = extUriBiasedIgnorePathCase.getComparisonKey(URI.parse(root));
		const listed = byKey.get(key);
		if (listed) {
			if (!listed.folders.includes(folder)) {
				listed.folders.push(folder);
			}
			return;
		}
		const repository = { root, folders: [folder], kind };
		byKey.set(key, repository);
		repositories.push(repository);
	};
	for (const [index, folder] of folders.entries()) {
		const entries = recorded?.[getWorkingDirectoryKey(folder)];
		if (entries) {
			entries.forEach(entry => add(entry.root, folder, entry.kind));
			continue;
		}
		// The session's Git state is that of its first folder; each other folder's is under the folder's scope
		const gitState = index === 0 ? readSessionGitState(meta) : readFolderScopeGitState(meta, getWorkingDirectoryScopeId([folder]));
		if (gitState) {
			add(folder, folder, 'folder');
		}
	}
	return repositories;
}

/**
 * Where `root` is once the folder `directory` was replaced by `replacement`, as when a session moves into a worktree: a
 * root in the folder keeps its path in it, and a root above the folder keeps the folder's path in it. `undefined` when
 * the move does not involve `root`.
 */
export function translateRepositoryRoot(root: ProtocolURI, directory: ProtocolURI, replacement: ProtocolURI): ProtocolURI | undefined {
	const extUri = extUriBiasedIgnorePathCase;
	const rootUri = URI.parse(root);
	const directoryUri = URI.parse(directory);
	const replacementUri = URI.parse(replacement);
	if (extUri.isEqualOrParent(rootUri, directoryUri)) {
		const relative = extUri.relativePath(directoryUri, rootUri);
		return (relative ? extUri.joinPath(replacementUri, relative) : replacementUri).toString();
	}
	const relative = extUri.isEqualOrParent(directoryUri, rootUri) ? extUri.relativePath(rootUri, directoryUri) : undefined;
	if (!relative) {
		return undefined;
	}
	let translated = replacementUri;
	for (let i = relative.split('/').length; i > 0; i--) {
		translated = extUri.dirname(translated);
	}
	return extUri.isEqual(extUri.joinPath(translated, relative), replacementUri) ? translated.toString() : undefined;
}

function parsePersistedRepositoryIds(raw: string | undefined): IPersistedRepositoryId[] {
	if (!raw) {
		return [];
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed)
			? parsed.filter((entry): entry is IPersistedRepositoryId => !!entry && typeof entry === 'object'
				&& typeof entry.id === 'string' && entry.id.length > 0 && !entry.id.includes('/')
				&& typeof entry.root === 'string' && entry.root.length > 0
				&& (entry.folder === undefined || typeof entry.folder === 'string')).map(({ id, root, folder }) => ({ id, root, ...(folder ? { folder } : {}) }))
			: [];
	} catch {
		return [];
	}
}

export class AgentHostRepositoriesService extends Disposable implements IAgentHostRepositoriesService {
	declare readonly _serviceBrand: undefined;

	/** The ids each session's repositories have had, once read from its database. */
	private readonly _ids = new Map<string, Promise<IPersistedRepositoryId[]>>();
	/** Folders replaced since the session's repositories were last published, oldest first. */
	private readonly _pendingMoves = new Map<string, { readonly directory: ProtocolURI; readonly replacement: ProtocolURI }[]>();
	/** The repositories each session and chat lists. */
	private readonly _published = new Map<string, readonly IAgentHostRepository[]>();
	private readonly _updates = new SequencerByKey<string>();
	private readonly _queued = new Set<string>();

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(this._stateManager.onDidEmitEnvelope(({ channel, action }) => {
			switch (action.type) {
				case ActionType.SessionWorkingDirectoryReplaced: {
					const moves = this._pendingMoves.get(channel) ?? [];
					moves.push({ directory: action.directory, replacement: action.replacement });
					this._pendingMoves.set(channel, moves);
					this._scheduleUpdate(channel);
					break;
				}
				case ActionType.SessionReady:
				case ActionType.SessionMetaChanged:
				case ActionType.SessionWorkingDirectorySet:
				case ActionType.SessionWorkingDirectoryRemoved:
				case ActionType.SessionChatAdded:
				case ActionType.SessionChatUpdated:
				case ActionType.SessionChatRemoved:
					this._scheduleUpdate(channel);
					break;
				case ActionType.ChatWorkingDirectorySet:
				case ActionType.ChatWorkingDirectoryRemoved: {
					const session = this._stateManager.getChatOwner(channel);
					if (session !== undefined) {
						this._scheduleUpdate(session);
					}
					break;
				}
			}
		}));
		this._register(this._stateManager.onDidRegisterChat(({ session }) => this._scheduleUpdate(session.toString())));
		this._register(this._stateManager.onDidResolveChatState(chat => {
			const session = this._stateManager.getChatOwner(chat);
			if (session !== undefined) {
				this._scheduleUpdate(session);
			}
		}));
		this._register(this._stateManager.onDidRemoveSession(session => this._forget(session)));
		this._register(this._stateManager.onDidDeleteSession(session => this._forget(session)));
	}

	getRepository(owner: ProtocolURI, repositoryId: string): IAgentHostRepository | undefined {
		return this._published.get(owner)?.find(repository => repository.id === repositoryId);
	}

	whenUpdated(session: ProtocolURI): Promise<void> {
		this._scheduleUpdate(session);
		return this._updates.queue(session, async () => { });
	}

	private _forget(session: string): void {
		this._ids.delete(session);
		this._pendingMoves.delete(session);
		for (const owner of [...this._published.keys()]) {
			if (owner === session || this._stateManager.getChatOwner(owner) === session) {
				this._published.delete(owner);
			}
		}
	}

	private _scheduleUpdate(session: string): void {
		// Only sessions list repositories of their own; a chat, including one with a session-like URI, lists its session's
		if (this._queued.has(session) || !this._isSession(session)) {
			return;
		}
		this._queued.add(session);
		void this._updates.queue(session, async () => {
			this._queued.delete(session);
			if (!this._store.isDisposed) {
				await this._update(session);
			}
		}).catch(error => this._logService.warn(`[AgentHostRepositories] Failed to update the repositories of ${session}`, error));
	}

	private _isSession(session: string): boolean {
		return !isAhpChatChannel(session) && this._stateManager.getChatOwner(session) === undefined && !parseSubagentSessionUri(URI.parse(session))
			&& this._stateManager.getSessionSummary(session) !== undefined && !!this._stateManager.getSessionState(session);
	}

	private async _update(session: string): Promise<void> {
		const ids = await this._readIds(session);
		const state = this._stateManager.getSessionState(session);
		if (this._store.isDisposed || !state) {
			return;
		}
		let changed = this._applyPendingMoves(session, ids);
		const folders = (this._stateManager.getSessionSummary(session)?.workingDirectories ?? []).filter(folder => !this._stateManager.isScratchFolder(folder));
		const keyOf = (uri: ProtocolURI) => extUriBiasedIgnorePathCase.getComparisonKey(URI.parse(uri));
		const assigned = new Set<string>();
		const repositories = collectSessionRepositories(folders, state._meta).map((candidate): IAgentHostRepository => {
			const folder = candidate.kind === 'folder' ? candidate.folders[0] : undefined;
			let index = ids.findIndex(entry => !assigned.has(entry.id) && keyOf(entry.root) === keyOf(candidate.root));
			if (index < 0 && candidate.kind === 'folder') {
				// A folder's repository is listed at the folder until discovery records its root, which can be Git's form of the path
				const candidateFolders = new Set(candidate.folders.map(keyOf));
				index = ids.findIndex(entry => !assigned.has(entry.id) && entry.folder !== undefined && candidateFolders.has(keyOf(entry.folder)));
			}
			const entry: IPersistedRepositoryId = { id: index < 0 ? generateUuid() : ids[index].id, root: candidate.root, ...(folder ? { folder } : {}) };
			if (index < 0) {
				ids.push(entry);
				changed = true;
			} else if (ids[index].root !== entry.root || ids[index].folder !== entry.folder) {
				ids[index] = entry;
				changed = true;
			}
			assigned.add(entry.id);
			return { id: entry.id, root: candidate.root, folders: candidate.folders, kind: candidate.kind };
		});
		if (changed) {
			this._persistIds(session, ids, repositories);
		}
		this._publish(session, repositories, action => this._stateManager.dispatchServerAction(session, { type: ActionType.SessionRepositoriesChanged, repositories: action }));
		const defaultChat = this._stateManager.getDefaultChat(session);
		const chats = [...new Set([...(defaultChat !== undefined ? [defaultChat] : []), ...state.chats.map(chat => chat.resource)])];
		for (const chat of chats) {
			if (!this._stateManager.getChatState(chat)) {
				continue;
			}
			const chatFolders = getEffectiveWorkingDirectories(this._stateManager, chat) ?? [];
			const chatRepositories = chatFolders.flatMap(folder => repositories.filter(repository => repository.folders.includes(folder)))
				.filter((repository, index, all) => all.indexOf(repository) === index);
			this._publish(chat, chatRepositories, action => this._stateManager.dispatchServerAction(chat, { type: ActionType.ChatRepositoriesChanged, repositories: action }));
		}
	}

	private _publish(owner: string, repositories: readonly IAgentHostRepository[], dispatch: (repositories: Repository[]) => void): void {
		const listed = repositories.map(({ id, root }) => ({ id, root }));
		this._published.set(owner, repositories);
		const current = isAhpChatChannel(owner) ? this._stateManager.getChatState(owner)?.repositories : this._stateManager.getSessionState(owner)?.repositories;
		if (!structuralEquals(current, listed)) {
			dispatch(listed);
		}
	}

	/** Moves the roots that replaced folders were in, so their repositories keep their ids. Returns whether any moved. */
	private _applyPendingMoves(session: string, ids: IPersistedRepositoryId[]): boolean {
		const moves = this._pendingMoves.get(session);
		this._pendingMoves.delete(session);
		let changed = false;
		for (const { directory, replacement } of moves ?? []) {
			const moved = ids.map(entry => ({ entry, root: translateRepositoryRoot(entry.root, directory, replacement) }))
				.filter((move): move is { entry: IPersistedRepositoryId; root: ProtocolURI } => move.root !== undefined && move.root !== move.entry.root);
			for (const { entry, root } of moved) {
				// The id moves with its repository; an id last seen at the new root is dropped, so it is never reused
				const stale = ids.findIndex(other => other !== entry && !moved.some(move => move.entry === other) && extUriBiasedIgnorePathCase.isEqual(URI.parse(other.root), URI.parse(root)));
				if (stale >= 0) {
					ids.splice(stale, 1);
				}
				const folder = entry.folder !== undefined ? translateRepositoryRoot(entry.folder, directory, replacement) ?? entry.folder : undefined;
				ids[ids.indexOf(entry)] = { id: entry.id, root, ...(folder ? { folder } : {}) };
				changed = true;
			}
		}
		return changed;
	}

	private _readIds(session: string): Promise<IPersistedRepositoryId[]> {
		let ids = this._ids.get(session);
		if (!ids) {
			ids = (async () => {
				const reference = this._sessionDataService.openDatabase(URI.parse(session));
				try {
					return parsePersistedRepositoryIds(await reference.object.getMetadata(SESSION_REPOSITORY_IDS_METADATA_KEY));
				} catch (error) {
					this._logService.warn(`[AgentHostRepositories] Failed to read the repository ids of ${session}`, error);
					return [];
				} finally {
					reference.dispose();
				}
			})();
			this._ids.set(session, ids);
		}
		return ids;
	}

	private _persistIds(session: string, ids: IPersistedRepositoryId[], listed: readonly IAgentHostRepository[]): void {
		// Ids of repositories no longer listed are remembered, the least recently listed dropped first
		if (ids.length > MAX_REMEMBERED_REPOSITORY_IDS) {
			const listedIds = new Set(listed.map(repository => repository.id));
			const drop = ids.length - MAX_REMEMBERED_REPOSITORY_IDS;
			let dropped = 0;
			for (let i = 0; i < ids.length && dropped < drop;) {
				if (!listedIds.has(ids[i].id)) {
					ids.splice(i, 1);
					dropped++;
				} else {
					i++;
				}
			}
		}
		const value = JSON.stringify(ids);
		const reference = this._sessionDataService.openDatabase(URI.parse(session));
		reference.object.setMetadata(SESSION_REPOSITORY_IDS_METADATA_KEY, value)
			.catch(error => this._logService.warn(`[AgentHostRepositories] Failed to persist the repository ids of ${session}`, error))
			.finally(() => reference.dispose());
	}
}
