/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, Sequencer } from '../../../../../../base/common/async.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, transaction } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { AgentSession, type IAgentSessionMetadata } from '../../../../../../platform/agentHost/common/agent.js';
import { CLOUD_SANDBOX_AGENT_PROVIDER, CLOUD_SANDBOX_SESSION_SCHEME, CloudSandboxAutoConnectOnOpenSettingId, CloudSandboxRequestError, cloudSandboxTaskWebUrl, getCloudSandboxTaskId, isRetryableCloudSandboxError } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { getGitHubRepositoryId } from '../../../../../../platform/github/common/githubUrls.js';
import { GITHUB_REMOTE_FILE_SCHEME, type ISession } from '../../../../../services/sessions/common/session.js';
import type { ISessionCreationTarget } from '../../../common/sessionsProvider.js';
import type { AgentHostSessionAdapter } from '../../agentHost/browser/baseAgentHostSessionsProvider.js';
import { CLOUD_SANDBOX_CREATION_PROVIDER_ID, COPILOT_PROVIDER_ID } from '../../copilotChatSessions/common/copilotChatSessions.js';
import { RemoteAgentHostSessionsProvider } from './remoteAgentHostSessionsProvider.js';
import { resolveCloudSandboxSessionConfig, validateCloudSandboxModelConfig } from '../../../../chat/browser/remoteAgentHost/cloudSandboxSessionConfig.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { readSessionWorkspaceless } from '../../../../../../platform/agentHost/common/state/sessionState.js';

/**
 * Internal session backend for one Copilot cloud sandbox, owned by the logical Cloud provider.
 * Retains environment-scoped routing and provisional sessions without advertising another creation target.
 */
export class CloudSandboxSessionsProvider extends RemoteAgentHostSessionsProvider {
	private readonly _configurationUnavailable = derived(this, reader =>
		!RemoteAgentHostConnectionStatus.isConnected(this.connectionStatus.read(reader)) || this.authenticationPending.read(reader) || this.passiveRelay.read(reader));

	protected override get supportsOfflineDrafts(): boolean { return true; }

	override get environment() {
		return { id: 'cloud', label: localize('environment.cloud', "Cloud") };
	}

	readonly supportsWorkspaceSelection = false;

	getNewSessionTarget(sessionResource: URI): ISessionCreationTarget | undefined {
		const folder = this.getSessionByResource(sessionResource)?.workspace.get()?.folders[0];
		if (!folder) {
			return undefined;
		}
		const gitHubInfo = folder.gitRepository?.gitHubInfo.get();
		const repository = gitHubInfo ? `${gitHubInfo.owner}/${gitHubInfo.repo}` : getGitHubRepositoryId(folder.root.toString());
		if (!repository) {
			return undefined;
		}
		return CloudSandboxSessionsProvider.creationTarget(repository, this.isWebPlatform);
	}

	static creationTarget(repository: string, web: boolean): ISessionCreationTarget {
		return {
			providerId: web ? CLOUD_SANDBOX_CREATION_PROVIDER_ID : COPILOT_PROVIDER_ID,
			folderUri: URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: `/${repository}/HEAD` }),
		};
	}

	/** Sandboxes are per-session environments, not persistent Automation hosts. */
	override get automations(): undefined { return undefined; }

	/** Cloud sandbox storage is managed by the sandbox lifecycle, not worktree cleanup. */
	override async getSessionWorktreeDiskUsage(_sessionId: string, _token = CancellationToken.None): Promise<number | undefined> {
		return undefined;
	}

	override async sessionWorktreeExists(_sessionId: string, _token = CancellationToken.None): Promise<boolean | undefined> {
		return undefined;
	}

	protected override _validateBeforeCreate(): void {
		throw new Error(localize('cloudSandbox.creationUnavailable', "Start new cloud sessions from the Cloud environment."));
	}

	protected override _adoptCachedSessionMeta(meta: IAgentSessionMetadata): IAgentSessionMetadata | undefined {
		const adopted = super._adoptCachedSessionMeta(meta);
		return adopted?.session.scheme === CLOUD_SANDBOX_AGENT_PROVIDER && adopted.provider === CLOUD_SANDBOX_AGENT_PROVIDER
			? { ...adopted, session: adopted.session.with({ scheme: CLOUD_SANDBOX_SESSION_SCHEME }) }
			: adopted;
	}

	private readonly _taskRenameHandlers = new Map<string, (title: string) => Promise<void>>();
	private readonly _taskArchiveHandlers = new Map<string, (archived: boolean) => Promise<void>>();
	private readonly _archiveSequencer = new Sequencer();

	/**
	 * Provisional sessions kept out of {@link getSessions} because the caller is still showing a
	 * placeholder row for them. They stay reachable by resource, so opening one still works.
	 */
	private readonly _withheldSessions = new Set<string>();
	private readonly _onDidPublishSessionSilently = this._register(new Emitter<ISession>());
	readonly onDidPublishSessionSilently = this._onDidPublishSessionSilently.event;

	/**
	 * Backend session key → deadline after which eviction resumes, or `undefined` while the clock has not
	 * started. It starts when a connected host first omits the session, not at seed time, because
	 * waking a sandbox can take minutes.
	 */
	private readonly _provisionalSessions = new Map<string, number | undefined>();
	/** Lists the host again once the earliest provisional grace period ends, so an unlisted session is evicted. */
	private readonly _provisionalGraceRefresh = this._register(new MutableDisposable());
	private readonly _pendingSessionTitles = new Map<string, string>();

	/** How long a provisional session resists eviction after the host first omits it. */
	static readonly PROVISIONAL_GRACE_MS = 2 * 60_000;

	/** Resolves creation options without requiring the host to know the preallocated session yet. */
	async resolveInitialSessionConfig(sessionId: string, values: Record<string, unknown>, token: CancellationToken): Promise<Record<string, unknown>> {
		const rawId = this._sessionKeyFromChatId(sessionId);
		const connection = this.connection;
		if (!connection || !rawId || !this._sessionCache.has(rawId)) {
			throw new Error(localize('cloudSandbox.configUnavailable', "The sandbox connection is unavailable. Your prompt was not sent."));
		}
		return resolveCloudSandboxSessionConfig(connection, values, token);
	}

	async validateInitialModelConfig(modelId: string, values: Readonly<Record<string, unknown>>, token: CancellationToken): Promise<void> {
		if (!this.connection) {
			throw new Error(localize('cloudSandbox.configUnavailable', "The sandbox connection is unavailable. Your prompt was not sent."));
		}
		await validateCloudSandboxModelConfig(this.connection, modelId, values, token);
	}

	protected override _adapterOptions(agentProvider: string) {
		return {
			...super._adapterOptions(agentProvider),
			preserveStatusWhenDisconnected: true,
			useSessionTitleForDefaultChat: true,
			// A session that runs a task is followed on the task's page, as are the rows of the tasks.
			webUrl: (resource: URI) => {
				const taskId = getCloudSandboxTaskId(resource);
				return taskId !== undefined ? cloudSandboxTaskWebUrl(taskId) : undefined;
			},
			isSessionTitlePlaceholder: (title: string, session: URI) => session.scheme === CLOUD_SANDBOX_SESSION_SCHEME && title === AgentSession.id(session),
			externalSessionState: (resource: URI, store: DisposableStore) => {
				const key = this._localSessionStorageKey(AgentSession.id(resource));
				store.add(this._chatService.onDidAcceptRequest(({ chatSessionResource }) => {
					if (isEqual(resource, chatSessionResource.with({ fragment: '' }))) {
						this._storageService.store(key, true, StorageScope.PROFILE, StorageTarget.MACHINE);
					}
				}));
				// Preserve profile-local provenance without exposing sandbox sessions as external.
				return constObservable(false);
			},
		};
	}

	private _localSessionStorageKey(rawId: string): string {
		return `sessions.cloudSandbox.localSession.${this.id}.${rawId}`;
	}

	protected override updateAdapter(adapter: AgentHostSessionAdapter, meta: IAgentSessionMetadata): boolean {
		const changed = super.updateAdapter(adapter, meta);
		const sessionKey = meta.session.toString();
		// Unlike discovery seeds, this metadata comes from the host's listing or session-added notification.
		this._provisionalSessions.delete(sessionKey);
		const title = this._pendingSessionTitles.get(sessionKey);
		if (title !== undefined && this.connection) {
			this._pendingSessionTitles.delete(sessionKey);
			void super.renameSession(adapter.sessionId, title).catch(error => {
				this._logService.error(`[CloudSandboxSessionsProvider] Failed to apply initial title for ${sessionKey}`, error);
			});
			return true;
		}
		return changed;
	}

	protected override _onBackendSessionRemoved(rawId: string): void {
		super._onBackendSessionRemoved(rawId);
		this._pendingSessionTitles.delete(rawId);
	}

	/** Reopened cached chats also need a background connection, even when content activation is skipped. */
	override async prepareSessionForOpen(): Promise<void> {
		if (this._baseConfigurationService.getValue<boolean>(CloudSandboxAutoConnectOnOpenSettingId) === true
			&& !this.connection && RemoteAgentHostConnectionStatus.isDisconnected(this.connectionStatus.get())) {
			void this.connect().catch(error => {
				this._logService.warn('[CloudSandboxSessionsProvider] Background connection on open failed', error);
			});
		}
	}

	override isSessionConfigResolving(sessionId: string, chat: URI): IObservable<boolean> {
		const resolving = super.isSessionConfigResolving(sessionId, chat);
		return derived(this, reader => this._configurationUnavailable.read(reader) || resolving.read(reader));
	}

	override async setSessionConfigValue(sessionId: string, chat: URI, property: string, value: unknown): Promise<void> {
		this._assertConfigurationAvailable();
		await super.setSessionConfigValue(sessionId, chat, property, value);
	}

	override async replaceSessionConfig(sessionId: string, values: Record<string, unknown>): Promise<void> {
		this._assertConfigurationAvailable();
		await super.replaceSessionConfig(sessionId, values);
	}

	private _assertConfigurationAvailable(): void {
		if (this.passiveRelay.get()) {
			throw new Error(localize('cloudSandbox.settingsReadOnly', "This connection is read-only. Session settings cannot be changed."));
		}
		if (this._configurationUnavailable.get()) {
			throw new Error(localize('cloudSandbox.settingsUnavailable', "Connect to the environment before changing session settings."));
		}
	}

	protected override _resolveArchivedState(sessionKey: string, isArchived: boolean): boolean {
		return this._taskArchiveHandlers.has(sessionKey)
			? this._sessionCache.get(sessionKey)?.isArchived.get() ?? isArchived
			: super._resolveArchivedState(sessionKey, isArchived);
	}

	/** Bind the discovered session's Mission Control archive operation. */
	setTaskArchiveHandler(rawId: string, setArchived: (archived: boolean) => Promise<void>): void {
		this._taskArchiveHandlers.set(AgentSession.uri(CLOUD_SANDBOX_SESSION_SCHEME, rawId).toString(), setArchived);
	}

	/** Bind the discovered session's Mission Control rename operation. */
	setTaskRenameHandler(rawId: string, rename: (title: string) => Promise<void>): void {
		this._taskRenameHandlers.set(AgentSession.uri(CLOUD_SANDBOX_SESSION_SCHEME, rawId).toString(), rename);
	}

	/** Stop routing task actions without removing a conversation still listed by the live host. */
	removeTaskOwnership(rawId: string): void {
		const key = AgentSession.uri(CLOUD_SANDBOX_SESSION_SCHEME, rawId).toString();
		this._taskRenameHandlers.delete(key);
		this._taskArchiveHandlers.delete(key);
	}

	/** Preserve the initial title without letting a transient task metadata failure block the first turn. */
	setInitialSessionTitle(sessionId: string, title: string): Promise<void> {
		return this._renameSession(sessionId, title, true);
	}

	override renameSession(sessionId: string, title: string): Promise<void> {
		return this._renameSession(sessionId, title, false);
	}

	private async _renameSession(sessionId: string, title: string, initial: boolean): Promise<void> {
		const sessionKey = this._sessionKeyFromChatId(sessionId);
		const session = sessionKey ? this._sessionCache.get(sessionKey) : undefined;
		if (!session || !sessionKey) {
			throw new Error(localize('cloudSandbox.sessionNotFound', "Sandbox session not found."));
		}
		const rename = this._taskRenameHandlers.get(sessionKey);
		if (!rename) {
			if (!this.connection && !this._provisionalSessions.has(sessionKey)) {
				throw new Error(localize('cloudSandbox.renameUnavailable', "Connect to the environment to rename this session."));
			}
		} else {
			try {
				await rename(title);
			} catch (error) {
				if (!initial || !(error instanceof CloudSandboxRequestError) || !isRetryableCloudSandboxError(error)) {
					throw error;
				}
				this._logService.warn(`[CloudSandboxSessionsProvider] Failed to synchronize initial task title for ${sessionKey}; continuing with the first turn`, error);
			}
			if (this._store.isDisposed || this._sessionCache.get(sessionKey) !== session) {
				throw new CancellationError();
			}
		}
		if (this._provisionalSessions.has(sessionKey)) {
			this._pendingSessionTitles.set(sessionKey, title);
		} else if (this.connection) {
			return super.renameSession(sessionId, title);
		}
		session.setTitleFromUser(title);
		this._onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
	}

	override async archiveSession(sessionId: string): Promise<void> {
		await this._archiveSequencer.queue(() => this._setArchived(sessionId, true));
	}

	override async unarchiveSession(sessionId: string): Promise<void> {
		await this._archiveSequencer.queue(() => this._setArchived(sessionId, false));
	}

	private async _setArchived(sessionId: string, isArchived: boolean): Promise<void> {
		if (this._store.isDisposed) {
			throw new CancellationError();
		}
		if (this._setPendingNewSessionArchived(sessionId, isArchived)) {
			return;
		}
		const sessionKey = this._sessionKeyFromChatId(sessionId);
		const session = sessionKey ? this._sessionCache.get(sessionKey) : undefined;
		if (!session || !sessionKey) {
			throw new Error(localize('cloudSandbox.sessionNotFound', "Sandbox session not found."));
		}
		const setArchived = this._taskArchiveHandlers.get(sessionKey);
		if (!setArchived) {
			if (!this.connection) {
				throw new Error(localize('cloudSandbox.archiveUnavailable', "Connect to the environment to change this session's archive state."));
			}
			return isArchived ? super.archiveSession(sessionId) : super.unarchiveSession(sessionId);
		}
		await setArchived(isArchived);
		if (this._store.isDisposed || this._sessionCache.get(sessionKey) !== session) {
			throw new CancellationError();
		}
		this.setSessionArchived(AgentSession.id(session.backendUri), isArchived);
	}

	override async setChatReadState(sessionId: string, chatResource: URI, isRead: boolean): Promise<boolean> {
		if (this.connection && this.getBackendChatResource(chatResource)) {
			return super.setChatReadState(sessionId, chatResource, isRead);
		}
		const sessionKey = this._sessionKeyFromChatId(sessionId);
		const session = sessionKey ? this._sessionCache.get(sessionKey) : undefined;
		const chat = session?.chats.get().find(chat => isEqual(chat.resource, chatResource));
		if (!session || !chat || this._isAgentDisabledByPolicy(session.agentProvider)) {
			return false;
		}
		if (chat.isRead.get() === isRead) {
			return true;
		}
		session.setChatRead(chatResource, isRead);
		// A connected environment may no longer host this recorded conversation.
		this._onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
		return true;
	}

	/** Reconciles catalog read state without subscribing to host session state. */
	restoreSessionReadState(sessionId: string, isRead: boolean): void {
		const key = this._sessionKeyFromChatId(sessionId);
		const session = key ? this._sessionCache.get(key) : undefined;
		if (!session) {
			throw new Error(localize('cloudSandbox.sessionNotFound', "Sandbox session not found."));
		}
		transaction(tx => {
			session.setChatRead(session.mainChat.get().resource, isRead, tx);
			session.isRead.set(isRead && !session.hasUnreadChat(), tx);
		});
	}

	setSessionArchived(rawId: string, archived: boolean): void {
		const session = this._sessionCache.get(AgentSession.uri(CLOUD_SANDBOX_SESSION_SCHEME, rawId).toString());
		if (!session) {
			throw new Error(localize('cloudSandbox.sessionNotFound', "Sandbox session not found."));
		}
		if (session.isArchived.get() === archived) {
			return;
		}
		session.isArchived.set(archived, undefined);
		this._onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
	}

	/**
	 * Seed a session this client just provisioned. It is cached so a later discovery pass
	 * reconciles against it rather than adding a second entry, but stays out of the sessions list
	 * until {@link publishWithheldSession} and resists eviction until the host lists it.
	 */
	seedProvisionalSession(rawMeta: IAgentSessionMetadata): void {
		const meta = this._adoptSessionMeta(rawMeta);
		const rawId = AgentSession.id(meta.session);
		this._storageService.store(this._localSessionStorageKey(rawId), true, StorageScope.PROFILE, StorageTarget.MACHINE);
		if (this._sessionCache.has(meta.session.toString())) {
			return;
		}
		const adapter = this.createAdapter(meta);
		adapter.updateDiscoveryMetadata(meta, readSessionWorkspaceless(meta._meta) || undefined);
		this._sessionCache.set(meta.session.toString(), adapter);
		this._withheldSessions.add(meta.session.toString());
		// No deadline yet: the clock starts when the host first omits it.
		this._provisionalSessions.set(meta.session.toString(), undefined);
	}

	/**
	 * Reveal a session seeded by {@link seedProvisionalSession}, so {@link getSessions} returns it.
	 *
	 * Pass `announce: false` when the caller immediately fires its own change event covering this
	 * session: the list re-reads {@link getSessions} on any change, so a single event can both drop
	 * a placeholder row and reveal this one.
	 */
	publishWithheldSession(rawId: string, options?: { announce?: boolean }): void {
		if (!this._withheldSessions.delete(AgentSession.uri(CLOUD_SANDBOX_SESSION_SCHEME, rawId).toString())) {
			return;
		}
		const session = this.getCachedSession(rawId);
		if (session) {
			if (options?.announce === false) {
				this._onDidPublishSessionSilently.fire(session);
			} else {
				this._onDidChangeSessions.fire({ added: [session], removed: [], changed: [] });
			}
		}
	}

	isSessionWithheld(resource: URI): boolean {
		const key = this._sessionKeyFromChatId(resource.toString());
		return key !== undefined && this._withheldSessions.has(key);
	}

	/**
	 * Look up a cached session by raw id, **including** ones withheld from {@link getSessions},
	 * which callers that seeded a session need before it is listed.
	 */
	getCachedSession(rawId: string): ISession | undefined {
		return this._sessionCache.get(AgentSession.uri(CLOUD_SANDBOX_SESSION_SCHEME, rawId).toString());
	}

	reconcileTaskResource(rawId: string): void {
		this.rebindSessionResource(AgentSession.uri(CLOUD_SANDBOX_SESSION_SCHEME, rawId));
	}

	getSessionModifiedTime(rawId: string): number | undefined {
		return this.getCachedSession(rawId)?.updatedAt.get().getTime();
	}

	hasProvisionalSession(resource: URI): boolean {
		return this._provisionalSessions.has(resource.toString());
	}

	removeDeletedSession(rawId: string): void {
		const cached = this.getCachedSession(rawId);
		const key = cached ? this._sessionKeyFromChatId(cached.sessionId) : undefined;
		const session = key ? this._removeCachedSession(key) : undefined;
		const taskKey = AgentSession.uri(CLOUD_SANDBOX_SESSION_SCHEME, rawId).toString();
		this.removeTaskOwnership(rawId);
		this._withheldSessions.delete(taskKey);
		this._provisionalSessions.delete(taskKey);
		this._pendingSessionTitles.delete(taskKey);
		if (session) {
			this._onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
			session.dispose();
		}
	}

	override getAllSessions(): ISession[] {
		const sessions = super.getAllSessions();
		return this._withheldSessions.size === 0
			? sessions
			: sessions.filter(session => !this._withheldSessions.has(this._sessionKeyFromChatId(session.sessionId) ?? ''));
	}

	override getSession(resource: URI): ISession | undefined {
		const session = super.getSession(resource);
		return session && this._withheldSessions.has(this._sessionKeyFromChatId(session.sessionId) ?? '') ? undefined : session;
	}

	protected override _isSessionEvictable(rawId: string): boolean {
		if (this._deleteSessionsOnDemand?.ownsSession(URI.parse(rawId))) {
			return false;
		}
		if (!this._provisionalSessions.has(rawId)) {
			return true;
		}
		const deadline = this._provisionalSessions.get(rawId);
		if (deadline === undefined || Date.now() < deadline) {
			return false;
		}
		this._provisionalSessions.delete(rawId);
		this._pendingSessionTitles.delete(rawId);
		return true;
	}

	protected override _onHostListedSessions(rawIds: ReadonlySet<string>): void {
		if (this._provisionalSessions.size === 0) {
			this._provisionalGraceRefresh.clear();
			return;
		}
		let earliestDeadline: number | undefined;
		for (const [rawId, deadline] of [...this._provisionalSessions]) {
			if (rawIds.has(rawId)) {
				// The host knows it, so it reconciles like any other session from here on.
				this._provisionalSessions.delete(rawId);
				continue;
			}
			// Start the grace period now, so a slow wake does not consume it beforehand.
			const effectiveDeadline = deadline ?? Date.now() + CloudSandboxSessionsProvider.PROVISIONAL_GRACE_MS;
			this._provisionalSessions.set(rawId, effectiveDeadline);
			if (effectiveDeadline > Date.now()) {
				earliestDeadline = Math.min(earliestDeadline ?? effectiveDeadline, effectiveDeadline);
			}
		}
		this._provisionalGraceRefresh.value = earliestDeadline === undefined
			? undefined
			: disposableTimeout(() => this._refreshSessions(), earliestDeadline - Date.now());
	}
}
