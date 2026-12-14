/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { extUri, extUriBiasedIgnorePathCase, extUriIgnorePathCase, getComparisonKey, isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { AgentSession, type IAgentSessionMetadata } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService, IAgentHostSessionSchemeAlias } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { getAgentHostPathStyle } from '../../../../../../platform/agentHost/common/agentHostPathStyle.js';
import { AGENT_HOST_SCHEME, type IAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { ActionType, type IIsArchivedChangedAction, type IIsReadChangedAction, type INotification, type SessionAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { readSessionMatchesByProjectRoot, readSessionMultiRootMetadata, readSessionWorkspaceless, SessionStatus, type SessionSummary } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { isUntitledWorkspace, IWorkspaceContextService, type IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { IObservable, runOnChange } from '../../../../../../base/common/observable.js';
import { InitializeResult, PathStyle } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { ChatIsArchivedChangedAction, ChatIsReadChangedAction } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { isActionKnownToVersion } from '../../../../../../platform/agentHost/common/state/protocol/version/registry.js';
import { matchesWindowWorkspaceFile } from '../../../common/sessionWorkspaceFile.js';

/**
 * Minimal agent-host connection surface needed by the session list store.
 */
export interface IAgentHostSessionListConnection {
	readonly onDidNotification: Event<INotification>;
	readonly resourceUris: IAgentHostResourceUriMapper;
	readonly initializeResult?: IObservable<InitializeResult | undefined>;
	/** Fires when the same logical connection finishes reconnecting. */
	readonly onDidReconnect?: Event<void>;
	listSessions(): Promise<IAgentSessionMetadata[]>;
	disposeChat(chat: URI): Promise<void>;
	disposeSession(session: URI): Promise<void>;
	dispatch(channel: string, action: SessionAction | ChatIsArchivedChangedAction | ChatIsReadChangedAction): void;
}

/**
 * Provider-tagged backend session entry owned by the shared session-list store.
 */
export interface IAgentHostSessionListEntry {
	readonly provider: string;
	readonly rawId: string;
	readonly summary: SessionSummary;
	/** Discovery is provisional and must not replace a snapshot already obtained from the host. */
	readonly fromDiscovery?: boolean;
	/**
	 * Whether {@link summary}'s status came from the host. `listSessions()`
	 * metadata carries no status for a cold session that has never been marked
	 * read or archived, and `SessionSummary.status` is required — so the status
	 * is synthesized and the session-scoped flags on it mean nothing.
	 */
	readonly statusKnown: boolean;
}

/**
 * Provider-tagged backend session removal emitted by the shared session-list store.
 */
export interface IAgentHostSessionListRemoval {
	readonly provider: string;
	readonly rawId: string;
	readonly session: URI;
}

/**
 * Backend session delta emitted by the shared session-list store. Every delta
 * carries the affected entries, so consumers can apply them incrementally:
 * narrow notifications carry the single changed/removed entry, while a refresh
 * carries the full current entry set (plus any sessions that dropped out).
 */
export interface IAgentHostSessionListDelta {
	readonly addedOrUpdated?: readonly IAgentHostSessionListEntry[];
	readonly removed?: readonly IAgentHostSessionListRemoval[];
}

/**
 * Shared cache keyed by advertised provider and exact backend session resource. It owns the
 * provider-wide listSessions refresh, workspace filtering, and root session
 * notifications. Per-provider list controllers project this state into chat
 * session items.
 */
export class AgentHostSessionListStore extends Disposable {

	private readonly _onDidChangeSessions = this._register(new Emitter<IAgentHostSessionListDelta>());
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	private readonly _entries = new Map<string, IAgentHostSessionListEntry>();
	/**
	 * Backend session keys for sessions a controller created locally (via
	 * `newChatSessionItem`) that the backend has not yet announced. Tracked here
	 * so per-provider controllers stay stateless; cleared once the backend
	 * surfaces or removes the session.
	 */
	private readonly _pendingNewSessions = new Set<string>();
	private _cacheValid = false;
	/** Whether the store has the host's current sessions: listed, and kept since by its notifications. */
	get isListed(): boolean {
		return this._cacheValid;
	}
	private _refreshInFlight: Promise<void> | undefined;
	/**
	 * Incremented whenever the in-memory list is mutated outside of
	 * {@link refresh}. Used to detect races where a `root/sessionAdded`,
	 * `root/sessionRemoved`, or `root/sessionSummaryChanged` notification
	 * arrives while a `listSessions()` round-trip is in flight.
	 */
	private _mutationGeneration = 0;

	/** Sessions already reported as having an unusable (non-local) project root. */
	private readonly _reportedNonLocalProjects = new Set<string>();

	constructor(
		private readonly _connection: IAgentHostSessionListConnection,
		private readonly _options: {
			readonly filterToWorkspace?: boolean;
			readonly listAllSessions?: IObservable<boolean>;
			readonly sessionSchemeAlias?: IAgentHostSessionSchemeAlias;
			readonly connectionAuthority?: string;
			readonly retainUnlistedProvider?: (provider: string) => boolean;
			/** Retain unlisted sessions whose existence is owned by another inventory. */
			readonly retainSession?: (session: URI) => boolean;
			/**
			 * Also lists a session whose project (repository root) is a folder of the window, such as one working in a
			 * worktree of it, while true. A session without a workspace, such as a quick chat, stays unlisted: only the
			 * Sessions list shows those.
			 */
			readonly matchProjectRoot?: IObservable<boolean>;
		} = {},
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
	) {
		super();

		this._register(this._connection.onDidNotification(n => this._onNotification(n)));

		// Matching by project narrows the list as it turns off, and widens it as it turns on, which only the host's list supplies
		if (this._options.matchProjectRoot) {
			this._register(runOnChange(this._options.matchProjectRoot, () => {
				if (this._listsAllSessions()) {
					return;
				}
				this._cacheValid = false;
				this._filterEntriesToWorkspace();
				void this.refresh(CancellationToken.None);
			}));
		}

		// Sessions may have changed on the host while the connection was down.
		if (this._connection.onDidReconnect) {
			this._register(this._connection.onDidReconnect(() => {
				this.resetCache();
				void this.refresh(CancellationToken.None);
			}));
		}

		// Re-fetch the session list whenever the set of VS Code workspace
		// folders changes, since filtering depends on it. The agent host itself
		// doesn't know which workspace this VS Code window has open.
		const onDidChangeWorkspace = () => {
			if (this._listsAllSessions()) {
				return;
			}
			this._cacheValid = false;
			this._filterEntriesToWorkspace();
			void this.refresh(CancellationToken.None);
		};
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(onDidChangeWorkspace));
		// Also as the window's workspace changes without its folders, such as as Save Workspace As turns a folder into a
		// workspace file
		this._register(this._workspaceContextService.onDidChangeWorkbenchState(onDidChangeWorkspace));
		if (this._options.listAllSessions) {
			this._register(runOnChange(this._options.listAllSessions, () => {
				this._cacheValid = false;
				this._filterEntriesToWorkspace();
				void this.refresh(CancellationToken.None);
			}));
		}
	}

	getSessions(provider: string): readonly IAgentHostSessionListEntry[] {
		return [...this._entries.values()].filter(entry => entry.provider === provider);
	}

	getSession(provider: string, session: URI): IAgentHostSessionListEntry | undefined {
		return this._entries.get(this._key(provider, session.toString()));
	}

	getSessionResource(session: URI): URI {
		const resource = this._connectionsService.findSessionResource(session, this._options.connectionAuthority);
		if (!resource) {
			throw new Error(`Session resource is not registered: ${session.toString()}`);
		}
		return resource;
	}

	seedSessions(sessions: readonly IAgentSessionMetadata[]): void {
		const addedOrUpdated: IAgentHostSessionListEntry[] = [];
		for (const session of sessions) {
			const entry = this._makeEntryFromMetadata(session);
			if (entry && this._isSessionInWorkspace(entry)) {
				const existing = this._entries.get(this._key(entry.provider, entry.summary.resource));
				if (existing && (!existing.fromDiscovery || Date.parse(entry.summary.modifiedAt) < Date.parse(existing.summary.modifiedAt))) {
					continue;
				}
				const seed = {
					...entry,
					summary: { ...entry.summary, status: session.status ?? existing?.summary.status ?? entry.summary.status },
					fromDiscovery: true,
					statusKnown: false,
				};
				this._entries.set(this._key(seed.provider, seed.summary.resource), seed);
				addedOrUpdated.push(seed);
			}
		}
		if (addedOrUpdated.length) {
			this._mutationGeneration++;
			this._onDidChangeSessions.fire({ addedOrUpdated });
		}
	}

	/** Record a session created locally before the backend has announced it. */
	addPendingNewSession(provider: string, resource: URI): void {
		this._pendingNewSessions.add(this._pendingKey(provider, resource));
	}

	/** Whether a session was created locally and the backend has not surfaced it yet. */
	isPendingNewSession(provider: string, resource: URI): boolean {
		return this._pendingNewSessions.has(this._pendingKey(provider, resource));
	}

	/** Stop treating a locally-created session as pending without adding it to the visible list. */
	clearPendingNewSession(provider: string, resource: URI): void {
		this._pendingNewSessions.delete(this._pendingKey(provider, resource));
	}

	resetCache(): void {
		this._cacheValid = false;
		this._mutationGeneration++;
	}

	private _providerForSession(session: URI | string, provider?: string): string | undefined {
		const resource = typeof session === 'string' ? URI.parse(session) : session;
		provider ??= [...this._entries.values()].find(entry => isEqual(URI.parse(entry.summary.resource), resource))?.provider;
		const scheme = AgentSession.provider(session);
		const alias = this._options.sessionSchemeAlias;
		return provider ?? (alias && resource.scheme === alias.backend ? alias.ui : scheme);
	}

	async disposeSession(session: URI): Promise<void> {
		await this._connection.disposeSession(session);
	}

	async disposeChat(chat: URI): Promise<void> {
		await this._connection.disposeChat(chat);
	}

	setSessionArchived(provider: string, session: URI, archived: boolean): void {
		this._setSessionFlag(provider, session, SessionStatus.IsArchived, archived, {
			type: ActionType.SessionIsArchivedChanged,
			isArchived: archived,
		});
	}

	get canArchiveChat(): boolean {
		const result = this._connection.initializeResult?.get();
		return !!result && isActionKnownToVersion({ type: ActionType.ChatIsArchivedChanged, isArchived: false }, result.protocolVersion);
	}

	setChatArchived(chat: URI, archived: boolean): void {
		this._dispatchChatFlag(chat, { type: ActionType.ChatIsArchivedChanged, isArchived: archived });
	}

	setChatRead(chat: URI, isRead: boolean): void {
		this._dispatchChatFlag(chat, { type: ActionType.ChatIsReadChanged, isRead });
	}

	private _dispatchChatFlag(chat: URI, action: ChatIsArchivedChangedAction | ChatIsReadChangedAction): void {
		const result = this._connection.initializeResult?.get();
		if (!result || !isActionKnownToVersion(action, result.protocolVersion)) {
			throw new Error('This host does not support independent chat read or archive state.');
		}
		this._mutationGeneration++;
		this._connection.dispatch(chat.toString(), action);
	}

	setSessionRead(provider: string, session: URI, isRead: boolean): void {
		this._setSessionFlag(provider, session, SessionStatus.IsRead, isRead, {
			type: ActionType.SessionIsReadChanged,
			isRead,
		});
	}

	/**
	 * Optimistically flips a session-scoped status flag and dispatches the owning
	 * action, so the host can fan the change out to other connected clients. An
	 * uncached session still dispatches; the summary notification seeds the entry.
	 */
	private _setSessionFlag(provider: string, session: URI, flag: SessionStatus, set: boolean, action: IIsArchivedChangedAction | IIsReadChangedAction): void {
		const key = this._key(provider, session.toString());
		const cached = this._entries.get(key);
		let updated: IAgentHostSessionListEntry | undefined;
		if (cached) {
			const status = set ? cached.summary.status | flag : cached.summary.status & ~flag;
			if (status === cached.summary.status && cached.statusKnown) {
				return;
			}
			// The flag is now meaningful whatever the host had said before: this
			// dispatch is what establishes it.
			updated = { ...cached, statusKnown: true, summary: { ...cached.summary, status } };
		}

		this._mutationGeneration++;
		this._connection.dispatch(session.toString(), action);
		if (updated) {
			this._entries.set(key, updated);
			this._onDidChangeSessions.fire({ addedOrUpdated: [updated] });
		}
	}

	removeSession(provider: string, session: URI): void {
		// Bump the generation unconditionally — even when the entry isn't present
		// locally. A `root/sessionRemoved` (or an optimistic delete) can arrive
		// while a `listSessions()` is in flight whose snapshot predates the
		// removal; invalidating that snapshot here prevents `_doRefresh` from
		// resurrecting the just-removed session.
		this._mutationGeneration++;
		this._removeSessionFromList(provider, session);
	}

	private _removeSessionFromList(provider: string, session: URI): void {
		const key = this._key(provider, session.toString());
		// An announced or deleted session is no longer pending, even when no visible entry exists.
		this.clearPendingNewSession(provider, session);
		const entry = this._entries.get(key);
		if (!entry) {
			return;
		}

		this._entries.delete(key);
		this._onDidChangeSessions.fire({ removed: [this._toRemoval(entry)] });
	}

	async refresh(token: CancellationToken): Promise<void> {
		if (this._refreshInFlight) {
			return this._refreshInFlight;
		}

		this._refreshInFlight = this._doRefresh(token);
		try {
			await this._refreshInFlight;
		} finally {
			this._refreshInFlight = undefined;
		}
	}

	private async _doRefresh(token: CancellationToken): Promise<void> {
		if (this._cacheValid) {
			return;
		}

		const previousEntries = [...this._entries.values()];
		const startGeneration = this._mutationGeneration;
		let sessions: IAgentSessionMetadata[];
		try {
			sessions = await this._connection.listSessions();
		} catch (error) {
			this._logService.warn('[AgentHostSessionList] Failed to refresh sessions', error);
			return;
		}
		if (token.isCancellationRequested || this._store.isDisposed) {
			return;
		}

		// If notifications mutated the list between the request and response,
		// our snapshot is stale. Discard it and re-fetch instead of overwriting
		// the just-updated entries.
		if (startGeneration !== this._mutationGeneration) {
			return this._doRefresh(token);
		}

		const nextEntries: IAgentHostSessionListEntry[] = [];
		for (const session of sessions) {
			const entry = this._makeEntryFromMetadata(session);
			if (entry) {
				if (this._isSessionInWorkspace(entry)) {
					nextEntries.push(entry);
				}
			}
		}

		this._entries.clear();
		for (const entry of nextEntries) {
			const key = this._key(entry.provider, entry.summary.resource);
			this._entries.set(key, entry);
			// A locally-created session that now appears in the backend list is no
			// longer pending.
			this.clearPendingNewSession(entry.provider, URI.parse(entry.summary.resource));
		}
		for (const entry of previousEntries) {
			const key = this._key(entry.provider, entry.summary.resource);
			if (!this._entries.has(key)
				&& (this._options.retainUnlistedProvider?.(entry.provider) || this._options.retainSession?.(URI.parse(entry.summary.resource)))
				&& this._isSessionInWorkspace(entry)) {
				this._entries.set(key, entry);
				nextEntries.push(entry);
			}
		}
		this._cacheValid = true;

		// Fire the full current entry set (each controller projects only its own
		// provider) plus any sessions that dropped out. Consumers apply this
		// incrementally and re-sort, so a precise per-item diff is unnecessary.
		const nextKeys = new Set(nextEntries.map(entry => this._key(entry.provider, entry.summary.resource)));
		const removed = previousEntries
			.filter(entry => !nextKeys.has(this._key(entry.provider, entry.summary.resource)))
			.map(entry => this._toRemoval(entry));
		if (nextEntries.length === 0 && removed.length === 0) {
			return;
		}

		this._onDidChangeSessions.fire({
			...(nextEntries.length > 0 ? { addedOrUpdated: nextEntries } : undefined),
			...(removed.length > 0 ? { removed } : undefined),
		});
	}

	private _onNotification(notification: INotification): void {
		if (notification.type === 'root/sessionAdded') {
			const entry = this._makeEntryFromSummary(notification.summary);
			if (!entry) {
				return;
			}
			const key = this._key(entry.provider, entry.summary.resource);
			if (!this._isSessionInWorkspace(entry)) {
				return;
			}
			this._mutationGeneration++;
			this._entries.set(key, entry);
			// The backend has now announced this session, so it is no longer a
			// locally-pending new session.
			this.clearPendingNewSession(entry.provider, URI.parse(entry.summary.resource));
			this._onDidChangeSessions.fire({ addedOrUpdated: [entry] });
		} else if (notification.type === 'root/sessionRemoved') {
			const provider = this._providerForSession(notification.session);
			if (!provider) {
				return;
			}
			this.removeSession(provider, URI.parse(notification.session));
		} else if (notification.type === 'root/sessionSummaryChanged') {
			const provider = this._providerForSession(notification.session);
			if (!provider) {
				return;
			}
			const key = this._key(provider, notification.session);
			const cached = this._entries.get(key);
			if (!cached) {
				return;
			}

			const { activity, ...changes } = notification.changes;
			if (changes.workingDirectories) {
				changes.workingDirectories = changes.workingDirectories.map(directory => this._connection.resourceUris.fromAgentHost(URI.parse(directory)).toString());
			}
			const updated: IAgentHostSessionListEntry = {
				provider,
				rawId: cached.rawId,
				statusKnown: cached.statusKnown || notification.changes.status !== undefined,
				summary: {
					...cached.summary,
					...changes,
					...(Object.prototype.hasOwnProperty.call(notification.changes, 'activity') ? { activity: activity ?? undefined } : {}),
				},
			};
			if (!this._isSessionInWorkspace(updated)) {
				this._mutationGeneration++;
				this._removeSessionFromList(provider, URI.parse(notification.session));
				return;
			}

			this._mutationGeneration++;
			this._entries.set(key, updated);
			this._onDidChangeSessions.fire({ addedOrUpdated: [updated] });
		}
	}

	private _makeEntryFromMetadata(session: IAgentSessionMetadata): IAgentHostSessionListEntry | undefined {
		const provider = this._providerForSession(session.session, session.provider);
		if (!provider) {
			return undefined;
		}

		const rawId = AgentSession.id(session.session);
		this._connectionsService.registerSessionResource(session.session, this._options.connectionAuthority, provider);

		return {
			provider,
			rawId,
			statusKnown: session.status !== undefined,
			summary: {
				resource: session.session.toString(),
				provider,
				title: session.summary ?? `Session ${rawId.substring(0, 8)}`,
				status: session.status ?? SessionStatus.Idle,
				activity: session.activity,
				createdAt: new Date(session.startTime).toISOString(),
				modifiedAt: new Date(session.modifiedTime).toISOString(),
				changes: session.changes,
				workingDirectories: session.workingDirectories?.map(d => d.toString()),
				chats: session.chats?.map(chat => ({
					resource: chat.chat.toString(),
					title: chat.summary ?? '',
					origin: chat.origin,
					status: chat.status ?? (chat.archived !== undefined || chat.isRead !== undefined
						? SessionStatus.Idle | (chat.archived ? SessionStatus.IsArchived : 0) | (chat.isRead ? SessionStatus.IsRead : 0)
						: undefined),
					...(chat.interactivity !== undefined ? { interactivity: chat.interactivity } : {}),
				})),
				defaultChat: session.chats?.find(chat => chat.kind === 'default')?.chat.toString(),
				origin: session.origin,
				// The repository root a worktree-isolated session belongs to; the
				// workspace filter matches on it because the worktree itself lives
				// outside the repository folder.
				...(session.project ? { project: { uri: session.project.uri.toString(), displayName: session.project.displayName } } : {}),
				// Carry `_meta` so the adoptable-legacy marker survives into the list
				// item; consumers use it to avoid passively restoring (and thereby
				// migrating) an un-adopted legacy Copilot CLI session.
				...(session._meta !== undefined ? { _meta: session._meta } : {}),
			},
		};
	}

	private _makeEntryFromSummary(summary: SessionSummary): IAgentHostSessionListEntry | undefined {
		const provider = this._providerForSession(summary.resource, summary.provider);
		if (!provider) {
			return undefined;
		}
		this._connectionsService.registerSessionResource(URI.parse(summary.resource), this._options.connectionAuthority, provider);
		return {
			provider,
			rawId: AgentSession.id(summary.resource),
			statusKnown: true,
			summary: {
				...summary,
				...(summary.workingDirectories ? { workingDirectories: summary.workingDirectories.map(directory => this._connection.resourceUris.fromAgentHost(URI.parse(directory)).toString()) } : {}),
			},
		};
	}

	/** Uses workspace-file provenance for multi-root workspaces and path containment otherwise. */
	private _isSessionInWorkspace(entry: IAgentHostSessionListEntry): boolean {
		if (this._listsAllSessions()) {
			return true;
		}
		const inWorkspace = this._computeSessionInWorkspace(entry) || this._matchesProjectRoot(entry.summary);
		// A legacy session is matched by its repository root, which must be a local
		// path; a remote project (e.g. an `https://` repo URL) silently matches
		// nothing. Excluding one is legitimate, so only report the broken input, and
		// only once — this runs for every session on every refresh.
		if (!inWorkspace && readSessionMatchesByProjectRoot(entry.summary._meta) && entry.summary.project && URI.parse(entry.summary.project.uri).scheme !== Schemas.file && !this._reportedNonLocalProjects.has(entry.summary.resource)) {
			this._reportedNonLocalProjects.add(entry.summary.resource);
			this._logService.warn(`[AgentHost] legacy session ${entry.summary.resource} has a non-local project '${entry.summary.project.uri}' and cannot be matched to a workspace folder`);
		}
		return inWorkspace;
	}

	private _listsAllSessions(): boolean {
		return this._options.filterToWorkspace === false || this._options.listAllSessions?.get() === true;
	}

	/**
	 * Whether the session's project is a folder of the window, while matching by project (`matchProjectRoot`). Not a session
	 * of a multi-root workspace, which only the windows of its workspace file list, nor one without a workspace, which only
	 * the Sessions list shows, nor any in a workspace window, which lists only the sessions of its own workspace file.
	 */
	private _matchesProjectRoot(summary: SessionSummary): boolean {
		if (!summary.project?.uri || !this._options.matchProjectRoot?.get() || readSessionMultiRootMetadata(summary._meta) || readSessionWorkspaceless(summary._meta)) {
			return false;
		}
		const project = URI.parse(summary.project.uri);
		const workspace = this._workspaceContextService.getWorkspace();
		// A workspace window has only the sessions of its own workspace file, which this session does not record
		if (matchesWindowWorkspaceFile(this._windowWorkspaceFile(workspace.configuration), undefined) === false) {
			return false;
		}
		// Also the folder's own location while it is at another, such as a worktree of it: the window's workspace
		return workspace.folders.some(folder => this._isEqual(project, folder.uri))
			|| (!workspace.configuration && !!workspace.uri && this._isEqual(project, workspace.uri));
	}

	/**
	 * While matching by project (`matchProjectRoot`), the session's first working directory, the folder it started in, which
	 * alone matches it to a window: the folders its nested chats add later, also of other repositories, do not. `undefined`
	 * for a session without a workspace or folder, and of a multi-root workspace, which match by all its folders as otherwise.
	 */
	private _firstWorkingDirectory(summary: SessionSummary): URI | undefined {
		if (!this._options.matchProjectRoot?.get() || readSessionMultiRootMetadata(summary._meta) || readSessionWorkspaceless(summary._meta)) {
			return undefined;
		}
		const first = summary.workingDirectories?.[0];
		return first ? URI.parse(first) : undefined;
	}

	private _computeSessionInWorkspace(entry: IAgentHostSessionListEntry): boolean {
		const workingDirectories = this._containmentCandidates(entry.summary);
		const workspace = this._workspaceContextService.getWorkspace();
		const folders = workspace.folders;
		const configuration = workspace.configuration;
		const windowWorkspaceFile = this._windowWorkspaceFile(configuration);
		const untitledWorkspaceFile = URI.isUri(configuration) && isUntitledWorkspace(configuration, this._environmentService) ? configuration : undefined;
		// An empty window shows every session
		if (!windowWorkspaceFile && !untitledWorkspaceFile && folders.length === 0) {
			return true;
		}
		// By the workspace file the session records, not by the folders it shares with the window: a workspace window has only
		// the sessions of its own file, a single-folder window none of a workspace file
		const multiRoot = readSessionMultiRootMetadata(entry.summary._meta);
		const sessionWorkspaceFile = multiRoot ? URI.parse(multiRoot.workspaceFile) : undefined;
		const byWorkspaceFile = untitledWorkspaceFile && sessionWorkspaceFile && isUntitledWorkspace(sessionWorkspaceFile, this._environmentService)
			? extUriBiasedIgnorePathCase.isEqual(untitledWorkspaceFile, sessionWorkspaceFile)
			: matchesWindowWorkspaceFile(windowWorkspaceFile, sessionWorkspaceFile);
		if (byWorkspaceFile !== undefined) {
			return byWorkspaceFile;
		}
		return this._matchesAnyFolder(workingDirectories, folders) || this._matchesPrimaryLocation(entry.summary, workingDirectories);
	}

	private _windowWorkspaceFile(configuration: URI | string | null | undefined): URI | undefined {
		return URI.isUri(configuration) && !isUntitledWorkspace(configuration, this._environmentService) ? configuration : undefined;
	}

	/**
	 * Whether a session belongs to the primary location of the folder of a single-folder window while its folder is at another
	 * location, such as a linked checkout: the sessions of the primary location stay listed, and removing one from the list
	 * would dispose the content of its chats that are open, which turns them read-only. It does when its project, the root it
	 * was started from, is the primary location, or when it works in it and its project is unknown or elsewhere, such as the main
	 * worktree of a window opened on a checkout. A project only inside the primary location, such as a nested repository, is not
	 * it, and at the primary location itself a session is listed by its working directory only.
	 */
	private _matchesPrimaryLocation(summary: SessionSummary, workingDirectories: readonly URI[]): boolean {
		const workspace = this._workspaceContextService.getWorkspace();
		const primary = workspace.uri;
		if (workspace.configuration || !primary || workspace.folders.length !== 1 || this._isEqual(workspace.folders[0].uri, primary)) {
			return false;
		}
		const project = summary.project?.uri ? URI.parse(summary.project.uri) : undefined;
		if (project?.scheme === Schemas.file) {
			if (this._isEqual(project, primary)) {
				return true;
			}
			if (this._isEqualOrParent(project, primary)) {
				return false;
			}
		}
		return workingDirectories.some(directory => this._isEqualOrParent(directory, primary));
	}

	private _filterEntriesToWorkspace(): void {
		// The retained projection can only narrow; a successful refresh supplies newly eligible sessions.
		const removed: IAgentHostSessionListRemoval[] = [];
		for (const [key, entry] of this._entries) {
			if (!this._isSessionInWorkspace(entry)) {
				this._entries.delete(key);
				this.clearPendingNewSession(entry.provider, URI.parse(entry.summary.resource));
				removed.push(this._toRemoval(entry));
			}
		}
		if (removed.length > 0) {
			this._mutationGeneration++;
			this._onDidChangeSessions.fire({ removed });
		}
	}

	private _matchesAnyFolder(workingDirectories: readonly URI[], folders: readonly IWorkspaceFolder[]): boolean {
		return workingDirectories.some(directory =>
			folders.some(folder => this._isEqualOrParent(directory, folder.uri))
		);
	}

	private _uriComparer(resource: URI, other: URI): typeof extUri {
		if (resource.scheme === AGENT_HOST_SCHEME && other.scheme === AGENT_HOST_SCHEME) {
			const pathStyle = getAgentHostPathStyle(this._connection);
			const hasWindowsDrivePrefix = (uri: URI) => /^\/[a-z]:\//i.test(uri.path);
			return pathStyle === PathStyle.Windows || (pathStyle === undefined && hasWindowsDrivePrefix(resource) && hasWindowsDrivePrefix(other))
				? extUriIgnorePathCase
				: extUri;
		}
		return extUriBiasedIgnorePathCase;
	}

	private _isEqual(resource: URI, other: URI): boolean {
		resource = this._normalizeAgentHostAuthority(resource);
		other = this._normalizeAgentHostAuthority(other);
		return this._uriComparer(resource, other).isEqual(resource, other);
	}

	private _isEqualOrParent(resource: URI, parent: URI): boolean {
		resource = this._normalizeAgentHostAuthority(resource);
		parent = this._normalizeAgentHostAuthority(parent);
		return this._uriComparer(resource, parent).isEqualOrParent(resource, parent);
	}

	private _normalizeAgentHostAuthority(resource: URI): URI {
		return resource.scheme === AGENT_HOST_SCHEME ? resource.with({ authority: resource.authority.toLowerCase() }) : resource;
	}

	/**
	 * The directories a session may be matched against a workspace folder by: its
	 * working directories plus - for legacy Copilot CLI sessions only - its
	 * server-owned project (repository) root. Those legacy sessions run out of a
	 * `copilot-worktrees/` directory outside the repository, so working
	 * directories alone would hide them from a window opened on that repository.
	 * The marker has to outlive adoption: a migrated session is still a legacy
	 * session and must not drop out of the list the moment it migrates.
	 */
	private _containmentCandidates(summary: SessionSummary): readonly URI[] {
		const first = this._firstWorkingDirectory(summary);
		const candidates = first ? [first] : summary.workingDirectories?.map(directory => URI.parse(directory)) ?? [];
		if (summary.project?.uri && readSessionMatchesByProjectRoot(summary._meta)) {
			const project = URI.parse(summary.project.uri);
			// A project can be a remote (e.g. `https://github.com/owner/repo`), whose
			// `fsPath` is not a location on disk and would silently never match.
			if (project.scheme === Schemas.file) {
				candidates.push(project);
			}
		}
		return candidates;
	}

	private _toRemoval(entry: IAgentHostSessionListEntry): IAgentHostSessionListRemoval {
		return {
			provider: entry.provider,
			rawId: entry.rawId,
			session: URI.parse(entry.summary.resource),
		};
	}

	private _key(provider: string, session: string): string {
		return `${provider}://${getComparisonKey(URI.parse(session))}`;
	}

	private _pendingKey(provider: string, resource: URI): string {
		// A new allocation's frontend identity stays stable across negotiated backend schemes.
		return getComparisonKey(resource.with({ scheme: provider }));
	}
}
