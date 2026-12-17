/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cancelOnDispose } from '../../../base/common/cancellation.js';
import { structuralEquals } from '../../../base/common/equals.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, type IDisposable } from '../../../base/common/lifecycle.js';
import { autorun } from '../../../base/common/observable.js';
import type { PullRequestRef, PullRequestSnapshot, PullRequestSubscription, PullRequestSubscriptionOptions } from '../../github/common/githubPullRequestService.js';
import { getPullRequestUrlKey, parsePullRequestUrl } from '../../github/common/githubUrls.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { IAgentHostChangesetSubscriptionService } from '../common/agentHostChangesetSubscriptionService.js';
import { isAuthRequiredError, type IAgentHostCredentialSource } from '../common/agentHostCredentials.js';
import { IAgentHostGitStateService } from '../common/agentHostGitStateService.js';
import { AgentHostArtifactIntegrationsConfigKey, AgentHostGitHubArtifactIgnoredChecksConfigKey, platformRootSchema } from '../common/agentHostSchema.js';
import { isAgentMergePullRequestReadyForReview, readAgentMergeFolderState } from '../common/agentMerge.js';
import { buildFolderChangesetOwnerUri, parseFolderChangesetOwnerUri } from '../common/changesetUri.js';
import { readSessionArtifacts, SessionArtifactType } from '../common/sessionArtifacts.js';
import { ActionType } from '../common/state/sessionActions.js';
import { getSessionRelatedPullRequestUrls, hasSessionPullRequestForBranch, isAhpChatChannel, isSessionStatusArchived, readFolderGitHubState, readSessionGitState, type URI as ProtocolURI } from '../common/state/sessionState.js';
import { IAgentConfigurationService } from './agentConfigurationService.js';
import { getFolderOnlyAgentMergeRoots, resolveGitHubStateFolder, type IGitHubStateFolder } from './agentHostBranchChangesetScope.js';
import { getWorkingDirectoryScopeId } from '../common/agentHostWorkingDirectories.js';
import { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';
import { IAgentHostGitHubService } from './agentHostGitHubService.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { IAgentHostTelemetryReporter, type AgentHostPullRequestStateSource, type AgentHostTelemetryReporter, type IAgentHostPullRequestStateChangedReport } from './agentHostTelemetryReporter.js';

/**
 * Merge states GitHub reports for a pull request that can still be merged
 * directly. `UNSTABLE` means only non-required checks are failing, which does
 * not block a merge.
 */
const MERGEABLE_STATES = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE']);

/**
 * Live GitHub state of a session's pull request, reduced to what the changeset
 * operation provider needs to decide which pull request operations to
 * advertise.
 */
export interface IAgentHostPullRequestStatus {
	/** GraphQL node id, required by the node-scoped mutations. */
	readonly pullRequestId?: string;
	readonly number: number;
	readonly url: string;
	readonly headSha?: string;
	readonly state: 'open' | 'closed' | 'merged';
	readonly draft: boolean;
	/** True once the pull request is open and can be merged as-is. */
	readonly mergeReady: boolean;
	/** Whether Agent Merge has observed all required checks and review feedback as ready. */
	readonly agentMergeReadyForReview?: boolean;
	readonly viewerCanEnableAutoMerge: boolean;
	readonly autoMergeEnabled: boolean;
	readonly allowedMergeMethods: readonly ('MERGE' | 'SQUASH' | 'REBASE')[];
}

export const IAgentHostPullRequestStatusService = createDecorator<IAgentHostPullRequestStatusService>('agentHostPullRequestStatusService');

/**
 * Tracks the live GitHub state of the pull request of each folder of the
 * sessions a client is currently watching, or the lifecycle service is
 * refreshing. Each folder a chat works in (its first folder) has its own pull
 * request. Methods taking a `key` accept a session, chat channel or folder
 * changeset owner URI and use the pull request of the folder it resolves to.
 *
 * A pull request subscription costs GitHub API budget, so the watcher is scoped
 * to sessions that have at least one changeset subscriber — in practice the
 * session whose changes the user has open — or a short-lived lifecycle refresh.
 * Lifecycle refreshes subscribe only to `core`. Visible sessions normally add
 * `mergeability`; while Agent Merge is enabled they also add the required-check
 * and review fragments needed to advertise the correct pull request operation.
 */
export interface IAgentHostPullRequestStatusService extends IDisposable {
	readonly _serviceBrand: undefined;

	/** Fires with the session key whose pull request status, in any folder, changed. */
	readonly onDidChangePullRequestStatus: Event<string>;

	/**
	 * The last observed status of the pull request of the folder `key`
	 * resolves to, or `undefined` while that folder has no watched pull request
	 * or its first snapshot has not resolved yet. Callers MUST treat
	 * `undefined` as "unknown" rather than "no pull request".
	 */
	getPullRequestStatus(key: string): IAgentHostPullRequestStatus | undefined;

	/** Records a successful direct merge before the next GitHub refresh completes. */
	markPullRequestMerged(key: string, pullRequestUrl: string): void;

	/**
	 * Re-reads the pull request of the folder `key` resolves to from GitHub,
	 * bypassing cached fragments. Used after a mutation so the advertised
	 * operations reflect the new state without waiting for the next poll.
	 */
	refresh(key: string, source?: IAgentHostCredentialSource): Promise<void>;

	/**
	 * Resolves an authoritative pull request status for a background lifecycle
	 * check without requiring a client changeset subscription. A supplied pull
	 * request URL lets cleanup check a cold session without restoring it first.
	 */
	resolveForLifecycle(sessionKey: string, pullRequestUrl: string, source?: IAgentHostCredentialSource): Promise<IAgentHostPullRequestStatus | undefined>;
}

/**
 * A folder whose pull request is watched, with the key its Git and GitHub state are read and written under, fixed when
 * the folder is resolved: the session for its first folder, the changeset owner of a folder-only scope, else the chat
 * working in it. A folder that later leaves the session keeps its key, so its state is never written for another.
 */
interface IWatchedFolder extends IGitHubStateFolder {
	readonly stateKey: ProtocolURI;
}

interface IWatch extends IDisposable {
	readonly sessionUri: ProtocolURI;
	folder: IWatchedFolder;
	readonly ref: PullRequestRef;
	readonly subscription: PullRequestSubscription;
	awaitingAuthoritativeRefresh: boolean;
	status?: IAgentHostPullRequestStatus;
}

/** Whether a session should be watched, or why it should not be. */
type IWatchTarget =
	| { readonly kind: 'watch'; readonly pullRequestUrl: string }
	| { readonly kind: 'skip'; readonly reason: string };

export class AgentHostPullRequestStatusService extends Disposable implements IAgentHostPullRequestStatusService {

	declare readonly _serviceBrand: undefined;

	/** Watches keyed by {@link watchKey}. */
	private readonly _watches = new Map<string, IWatch>();
	private readonly _pendingSyncs = new Map<string, Promise<void>>();
	private readonly _staleSyncs = new Set<string>();
	private readonly _disposeToken = cancelOnDispose(this._store);

	private readonly _onDidChangePullRequestStatus = this._register(new Emitter<string>());
	readonly onDidChangePullRequestStatus = this._onDidChangePullRequestStatus.event;

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostChangesetSubscriptionService private readonly _changesetSubscriptions: IAgentHostChangesetSubscriptionService,
		@IAgentHostGitStateService private readonly _gitStateService: IAgentHostGitStateService,
		@IAgentHostGitHubService private readonly _gitHubService: IAgentHostGitHubService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostTelemetryReporter private readonly _telemetryReporter: Pick<AgentHostTelemetryReporter, 'pullRequestStateChanged'>,
	) {
		super();
		this._register(this._changesetSubscriptions.onDidChangeSessionSubscriptions(owner => this._sync(this._containingSession(owner))));
		this._register(this._gitStateService.onDidRefreshSessionGitState(key => this._sync(this._containingSession(key))));
		this._register(this._gitStateService.onDidChangeSessionGitHubState(session => this._sync(session)));
		this._register(this._stateManager.onDidRemoveSession(session => this._stopSessionWatches(session)));
		// Whether a draft is ready for review depends on the check exclusions the user configured.
		this._register(this._configurationService.onDidRootConfigChange(() => {
			for (const [key, watch] of this._watches) {
				this._updateStatus(key, watch, watch.subscription.resource.snapshot.get());
			}
		}));
		this._register(this._stateManager.onDidEmitEnvelope(envelope => {
			switch (envelope.action.type) {
				case ActionType.SessionIsArchivedChanged:
				case ActionType.SessionConfigChanged:
				// The folders of the session and those chats work in determine which pull requests are watched.
				case ActionType.SessionWorkingDirectorySet:
				case ActionType.SessionWorkingDirectoryRemoved:
				case ActionType.SessionWorkingDirectoryReplaced:
				case ActionType.SessionChatAdded:
				case ActionType.SessionChatRemoved:
				case ActionType.SessionChatUpdated:
					this._sync(envelope.channel);
					break;
				// A chat starting or stopping work in a folder makes it, or no longer makes it, the chat's folder
				case ActionType.ChatWorkingDirectorySet:
				case ActionType.ChatWorkingDirectoryRemoved:
					this._sync(this._containingSession(envelope.channel));
			}
		}));
		this._register(this._gitHubService.onDidChangeRepositoryClient(() => this._handleClientChange()));
	}


	/** The session a session, chat channel or folder changeset owner URI belongs to; an unregistered chat stands for itself. */
	private _containingSession(key: ProtocolURI): ProtocolURI {
		return parseFolderChangesetOwnerUri(key)?.sessionUri ?? (isAhpChatChannel(key) ? this._chatOwnership.getChatOwner(key) : undefined) ?? key;
	}
	private _handleClientChange(): void {
		for (const key of [...this._watches.keys()]) {
			this._stopWatch(key, 'the authorized GitHub client changed');
		}
		for (const session of this._stateManager.getSessionUris()) {
			this._sync(session);
		}
	}

	getPullRequestStatus(key: string): IAgentHostPullRequestStatus | undefined {
		const folder = this._resolveFolder(key);
		return folder ? this._watches.get(watchKey(folder))?.status : undefined;
	}

	markPullRequestMerged(key: string, pullRequestUrl: string): void {
		const folder = this._resolveFolder(key);
		if (!folder) {
			return;
		}
		const gitHubState = readFolderGitHubState(this._stateManager.getSessionState(folder.sessionUri)?._meta, folder.folderKey);
		const currentPullRequestUrl = getSessionRelatedPullRequestUrls(gitHubState)[0] ?? gitHubState?.pullRequestUrls?.[0];
		const mergedPullRequest = parsePullRequestUrl(pullRequestUrl);
		const currentPullRequest = currentPullRequestUrl ? parsePullRequestUrl(currentPullRequestUrl) : undefined;
		if (!mergedPullRequest || !currentPullRequest || !sameParsedRef(mergedPullRequest, currentPullRequest)) {
			return;
		}

		const folderWatchKey = watchKey(folder);
		const watch = this._watches.get(folderWatchKey);
		const status = watch?.status;
		if (!watch || !status || !sameRefAndHost(watch.ref, mergedPullRequest)) {
			this._publishPullRequestState(folder, pullRequestUrl, 'merged', 'mergeAction');
			this._onDidChangePullRequestStatus.fire(folder.sessionUri);
			return;
		}
		this._setStatus(folderWatchKey, watch, {
			...status,
			state: 'merged',
			draft: false,
			mergeReady: false,
			viewerCanEnableAutoMerge: false,
			autoMergeEnabled: false,
		}, 'mergeAction');
	}

	async refresh(key: string, source?: IAgentHostCredentialSource): Promise<void> {
		const folder = this._resolveFolder(key);
		const watch = folder ? this._watches.get(watchKey(folder)) : undefined;
		if (!watch) {
			this._logService.trace(`[AgentHostPullRequestStatusService] Refresh skipped because no pull request is being watched: key=${key}`);
			return;
		}
		try {
			this._logService.trace(`[AgentHostPullRequestStatusService] Refreshing pull request: session=${watch.sessionUri}, pr=${describeRef(watch.ref)}`);
			if (source) {
				const store = new DisposableStore();
				try {
					const client = store.add(this._gitHubService.acquireRepositoryClient(this._disposeToken, source, watch.sessionUri)).object;
					const { account } = await client.credentials.getCredential(this._disposeToken);
					if (account.host !== watch.ref.host || account.accountId !== watch.ref.accountId) {
						return;
					}
					const subscription = store.add(client.pullRequests.subscribePullRequest(watch.ref, this._getSubscriptionOptions(watch.folder)));
					await subscription.refresh(undefined, undefined, { authoritative: true });
					this._updateStatus(watchKey(watch.folder), watch, subscription.resource.snapshot.get());
				} finally {
					store.dispose();
				}
			} else {
				await watch.subscription.refresh(undefined, undefined, { authoritative: true });
			}
		} catch (error) {
			this._logService.warn(`[AgentHostPullRequestStatusService] Refresh failed: session=${watch.sessionUri}, pr=${describeRef(watch.ref)}, error=${error}`);
		}
	}

	async resolveForLifecycle(sessionKey: string, pullRequestUrl: string, source?: IAgentHostCredentialSource): Promise<IAgentHostPullRequestStatus | undefined> {
		const parsed = parsePullRequestUrl(pullRequestUrl);
		if (!parsed) {
			this._logService.debug(`[AgentHostPullRequestStatusService] Lifecycle refresh skipped because the pull request URL could not be parsed: session=${sessionKey}, pr=${pullRequestUrl}`);
			return undefined;
		}
		const store = new DisposableStore();
		try {
			source = this._gitHubService.captureSessionCredentialSource(sessionKey, source);
			const client = store.add(this._gitHubService.acquireRepositoryClient(this._disposeToken, source, source ? sessionKey : undefined)).object;
			const credential = await client.credentials.getCredential(this._disposeToken);
			if (this._disposeToken.isCancellationRequested || credential.account.host.toLowerCase() !== parsed.apiHost.toLowerCase()) {
				return undefined;
			}
			const ref: PullRequestRef = { ...credential.account, owner: parsed.owner, repo: parsed.repo, number: parsed.number };
			const subscription = store.add(client.pullRequests.subscribePullRequest(ref, { priority: 'background', core: true }));
			await subscription.refresh('core', undefined, { authoritative: true });
			return toPullRequestStatus(subscription.resource.snapshot.get());
		} catch (error) {
			this._logService.warn(`[AgentHostPullRequestStatusService] Lifecycle refresh failed: session=${sessionKey}, pr=${pullRequestUrl}, error=${error}`);
			return undefined;
		} finally {
			store.dispose();
		}
	}

	override dispose(): void {
		super.dispose();
		this._staleSyncs.clear();
		for (const watch of this._watches.values()) {
			watch.dispose();
		}
		this._watches.clear();
	}

	/** The folder whose pull request `key` refers to, or `undefined` when it has none. */
	private _resolveFolder(key: string): IWatchedFolder | undefined {
		const folder = resolveGitHubStateFolder(this._stateManager, key);
		if (folder.folderKey === undefined) {
			return undefined;
		}
		const stateKey = folder.isSessionFolder ? folder.sessionUri : parseFolderChangesetOwnerUri(key) ? key : folder.sourceUri;
		return { ...folder, stateKey };
	}

	/**
	 * Starts, replaces, or stops the watches of `sessionKey`'s folders so they
	 * match the session's current eligibility. Serialized per session because
	 * resolving a pull request ref needs a credential, and two overlapping syncs
	 * would otherwise race to install different subscriptions. Changes observed
	 * while a sync is in flight are coalesced into one follow-up run so the
	 * watches never settle on state that was already stale when it was read.
	 */
	private _sync(sessionKey: string): void {
		if (this._pendingSyncs.has(sessionKey)) {
			this._staleSyncs.add(sessionKey);
			return;
		}
		try {
			const source = this._gitHubService.captureSessionCredentialSource(sessionKey);
			this._runSync(sessionKey, source);
		} catch (error) {
			this._logSyncError(sessionKey, error);
		}
	}

	private _logSyncError(sessionKey: string, error: unknown): void {
		if (isAuthRequiredError(error)) {
			this._logService.info(`[AgentHostPullRequestStatusService] Sync skipped: sponsor authentication required, session=${sessionKey}`);
		} else {
			this._logService.error(`[AgentHostPullRequestStatusService] Sync failed: session=${sessionKey}`, error);
		}
	}

	private _runSync(sessionKey: string, source: IAgentHostCredentialSource | undefined): void {
		this._staleSyncs.delete(sessionKey);
		const run = this._doSync(sessionKey, source).catch(error => {
			this._logSyncError(sessionKey, error);
		}).finally(() => {
			if (this._pendingSyncs.get(sessionKey) !== run) {
				return;
			}
			this._pendingSyncs.delete(sessionKey);
			if (this._staleSyncs.delete(sessionKey) && !this._disposeToken.isCancellationRequested) {
				this._runSync(sessionKey, source);
			}
		});
		this._pendingSyncs.set(sessionKey, run);
	}

	private async _doSync(sessionKey: string, source: IAgentHostCredentialSource | undefined): Promise<void> {
		if (this._disposeToken.isCancellationRequested) {
			return;
		}

		const folders = this._getFolders(sessionKey);
		const wanted = new Set(folders.map(watchKey));
		for (const [key, watch] of [...this._watches]) {
			if (watch.sessionUri === sessionKey && !wanted.has(key)) {
				this._stopWatch(key, 'the folder no longer belongs to a chat');
			}
		}
		for (const folder of folders) {
			await this._syncFolder(folder, source);
			if (this._disposeToken.isCancellationRequested || this._staleSyncs.has(sessionKey)) {
				return;
			}
		}
	}

	/**
	 * The folders of a session that have their own pull request: the session folder, each chat's first folder, and each
	 * folder-only scope with an Agent Merge of its own (see `getFolderOnlyAgentMergeRoots`) that something consumes: a
	 * client showing its changes, or its Agent Merge.
	 */
	private _getFolders(sessionKey: string): readonly IWatchedFolder[] {
		const state = this._stateManager.getSessionState(sessionKey);
		if (!state) {
			return [];
		}
		const folders = new Map<string, IWatchedFolder>();
		const defaultChat = this._chatOwnership.getDefaultChat(sessionKey);
		for (const source of [sessionKey, ...state.chats.map(chat => chat.resource).filter(chat => chat !== defaultChat)]) {
			const folder = this._resolveFolder(source);
			if (folder && !folders.has(watchKey(folder))) {
				folders.set(watchKey(folder), folder);
			}
		}
		const sessionFolderKey = resolveGitHubStateFolder(this._stateManager, sessionKey).folderKey;
		for (const [folderKey, root] of getFolderOnlyAgentMergeRoots(this._stateManager, sessionKey)) {
			const owner = buildFolderChangesetOwnerUri(sessionKey, getWorkingDirectoryScopeId([root]));
			const consumed = this._changesetSubscriptions.getSessionSubscriptions(owner).size > 0
				|| readAgentMergeFolderState(state.config?.values, folderKey, sessionFolderKey)?.enabled === true;
			const folder = consumed ? this._resolveFolder(owner) : undefined;
			if (folder && !folders.has(watchKey(folder))) {
				folders.set(watchKey(folder), folder);
			}
		}
		return [...folders.values()];
	}

	private async _syncFolder(folder: IWatchedFolder, source: IAgentHostCredentialSource | undefined): Promise<void> {
		const key = watchKey(folder);
		const target = this._getWatchTarget(folder);
		if (target.kind === 'skip') {
			this._stopWatch(key, target.reason);
			return;
		}

		const parsed = parsePullRequestUrl(target.pullRequestUrl);
		if (!parsed) {
			this._stopWatch(key, `pull request URL could not be parsed: ${target.pullRequestUrl}`);
			return;
		}

		const existing = this._watches.get(key);
		if (existing && sameRefAndHost(existing.ref, parsed)) {
			existing.folder = folder;
			existing.subscription.update(this._getSubscriptionOptions(folder));
			this._updateStatus(key, existing, existing.subscription.resource.snapshot.get());
			return;
		}

		const store = new DisposableStore();
		let installed = false;
		try {
			const client = store.add(this._gitHubService.acquireRepositoryClient(this._disposeToken, source, source ? folder.sessionUri : undefined)).object;
			const credential = await client.credentials.getCredential(this._disposeToken);
			if (this._disposeToken.isCancellationRequested) {
				return;
			}
			if (credential.cancellationToken.isCancellationRequested) {
				this._staleSyncs.add(folder.sessionUri);
				return;
			}
			// The pull request URL carries its own host: after a restore or an
			// endpoint switch the same owner/repo/number can name a different GitHub
			// instance, which must never be read with this account's credential.
			if (credential.account.host.toLowerCase() !== parsed.apiHost.toLowerCase()) {
				const reason = `the signed in account (${credential.account.host}) does not host ${parsed.owner}/${parsed.repo}#${parsed.number} (${parsed.apiHost})`;
				this._stopWatch(key, reason);
				this._logService.debug(`[AgentHostPullRequestStatusService] Not watching pull request: session=${folder.sessionUri}, reason=${reason}`);
				return;
			}
			const ref: PullRequestRef = { ...credential.account, owner: parsed.owner, repo: parsed.repo, number: parsed.number };

			// Eligibility can have changed while the credential was in flight; the
			// follow-up run installs the watch the folder actually needs.
			const current = this._getWatchTarget(folder);
			if (current.kind === 'skip' || current.pullRequestUrl !== target.pullRequestUrl) {
				this._logService.trace(`[AgentHostPullRequestStatusService] Retrying sync because the session changed while resolving credentials: session=${folder.sessionUri}`);
				this._staleSyncs.add(folder.sessionUri);
				return;
			}

			this._stopWatch(key, `replaced by ${describeRef(ref)}`);
			const subscription = store.add(client.pullRequests.subscribePullRequest(ref, this._getSubscriptionOptions(folder)));
			const watch: IWatch = {
				sessionUri: folder.sessionUri,
				folder,
				ref,
				subscription,
				awaitingAuthoritativeRefresh: this._hasPersistedMergedState(folder, ref),
				dispose: () => store.dispose(),
			};
			this._watches.set(key, watch);
			installed = true;
			store.add(autorun(reader => {
				const snapshot = subscription.resource.snapshot.read(reader);
				if (watch.awaitingAuthoritativeRefresh) {
					return;
				}
				this._updateStatus(key, watch, snapshot);
			}));
			if (watch.awaitingAuthoritativeRefresh) {
				void this._refreshRecreatedMergedWatch(key, watch);
			}
			this._logService.debug(`[AgentHostPullRequestStatusService] Watching pull request: session=${folder.sessionUri}, pr=${describeRef(ref)}`);
		} finally {
			if (!installed) {
				store.dispose();
			}
		}
	}

	/** Whether `folder` is a folder-only scope, whose state is its changeset owner's. */
	private _isFolderOnly(folder: IWatchedFolder): boolean {
		return !folder.isSessionFolder && parseFolderChangesetOwnerUri(folder.stateKey) !== undefined;
	}

	/** Whether a client shows the changes of `folder`: of its session, or, for a folder-only scope, of the folder itself. */
	private _isShown(folder: IWatchedFolder): boolean {
		return this._changesetSubscriptions.getSessionSubscriptions(folder.sessionUri).size > 0
			|| (this._isFolderOnly(folder) && this._changesetSubscriptions.getSessionSubscriptions(folder.stateKey).size > 0);
	}

	private _isAgentMergeEnabled(folder: IWatchedFolder): boolean {
		const sessionFolderKey = resolveGitHubStateFolder(this._stateManager, folder.sessionUri).folderKey;
		return readAgentMergeFolderState(this._stateManager.getSessionState(folder.sessionUri)?.config?.values, folder.folderKey, sessionFolderKey)?.enabled === true;
	}

	private _getSubscriptionOptions(folder: IWatchedFolder): PullRequestSubscriptionOptions {
		const visible = this._isShown(folder);
		const agentMergeEnabled = this._isAgentMergeEnabled(folder);
		return {
			priority: visible ? 'visible' : 'background',
			core: true,
			...(visible ? { mergeability: true } : {}),
			...(visible && agentMergeEnabled ? {
				conversation: {
					topLevelComments: true,
					submittedReviews: true,
					reviewThreads: true,
					includeBodies: true,
				},
				checks: { required: true },
			} : {}),
		};
	}

	private _hasPersistedMergedState(folder: IWatchedFolder, ref: PullRequestRef): boolean {
		const gitHubState = readFolderGitHubState(this._stateManager.getSessionState(folder.sessionUri)?._meta, folder.folderKey);
		const persistedPullRequest = gitHubState?.pullRequestStateUrl ? parsePullRequestUrl(gitHubState.pullRequestStateUrl) : undefined;
		return gitHubState?.pullRequestState === 'merged'
			&& persistedPullRequest !== undefined
			&& sameRefAndHost(ref, persistedPullRequest);
	}

	private async _refreshRecreatedMergedWatch(key: string, watch: IWatch): Promise<void> {
		try {
			await watch.subscription.refresh(undefined, undefined, { authoritative: true });
		} catch (error) {
			this._logService.warn(`[AgentHostPullRequestStatusService] Failed to refresh recreated merged pull request watch: session=${watch.sessionUri}, pr=${describeRef(watch.ref)}, error=${error}`);
			return;
		}
		if (this._watches.get(key) !== watch) {
			return;
		}
		watch.awaitingAuthoritativeRefresh = false;
		this._updateStatus(key, watch, watch.subscription.resource.snapshot.get());
	}

	/**
	 * The pull request a folder should be watching, or the reason it is not
	 * eligible. The reason is carried rather than collapsed into `undefined` so
	 * a missing button bar can be explained from the logs alone.
	 */
	private _getWatchTarget(folder: IWatchedFolder): IWatchTarget {
		const state = this._stateManager.getSessionState(folder.sessionUri);
		if (!state) {
			return { kind: 'skip', reason: 'session is unknown' };
		}
		if (isSessionStatusArchived(state.status)) {
			return { kind: 'skip', reason: 'session is archived' };
		}
		// A folder-only scope is also watched, in the background, while its Agent Merge runs without a client
		if (!this._isShown(folder) && !(this._isFolderOnly(folder) && this._isAgentMergeEnabled(folder))) {
			return { kind: 'skip', reason: 'no client is subscribed to the session changes' };
		}
		const gitHubState = readFolderGitHubState(state._meta, folder.folderKey);
		// The session's Git state describes the session folder; another folder's comes from its chat, or is its own.
		const gitState = folder.isSessionFolder ? readSessionGitState(state._meta) : this._gitStateService.getSessionGitState?.(folder.stateKey);
		if (!hasSessionPullRequestForBranch(gitHubState, gitState?.branchName)) {
			return { kind: 'skip', reason: `no pull request is known for branch '${gitState?.branchName ?? 'unknown'}'` };
		}
		const pullRequestUrl = getSessionRelatedPullRequestUrls(gitHubState)[0] ?? gitHubState?.pullRequestUrls?.[0];
		return pullRequestUrl
			? { kind: 'watch', pullRequestUrl }
			: { kind: 'skip', reason: 'the folder has no pull request URL' };
	}

	private _updateStatus(key: string, watch: IWatch, snapshot: PullRequestSnapshot): void {
		const gitHubState = readFolderGitHubState(this._stateManager.getSessionState(watch.sessionUri)?._meta, watch.folder.folderKey);
		const persistedPullRequest = gitHubState?.pullRequestStateUrl ? parsePullRequestUrl(gitHubState.pullRequestStateUrl) : undefined;
		const persistedMergedStateApplies = gitHubState?.pullRequestState === 'merged'
			&& persistedPullRequest !== undefined
			&& sameRefAndHost(watch.ref, persistedPullRequest);
		if (snapshot.core.status !== 'ready' && (watch.status?.state === 'merged' || persistedMergedStateApplies)) {
			return;
		}
		const sessionFolderKey = resolveGitHubStateFolder(this._stateManager, watch.sessionUri).folderKey;
		const agentMerge = readAgentMergeFolderState(this._stateManager.getSessionState(watch.sessionUri)?.config?.values, watch.folder.folderKey, sessionFolderKey);
		// A folder's workspace value, which the client mirrors into its Agent Merge settings, takes precedence over the user's.
		const ignoredChecks = agentMerge?.readyIgnoredChecks ?? this._configurationService.getRootValue(platformRootSchema, AgentHostGitHubArtifactIgnoredChecksConfigKey) ?? [];
		this._setStatus(key, watch, toPullRequestStatus(snapshot, agentMerge?.enabled ? agentMerge.target?.commentWatermark : undefined, ignoredChecks));
	}

	private _setStatus(key: string, watch: IWatch, status: IAgentHostPullRequestStatus | undefined, source?: AgentHostPullRequestStateSource): void {
		if (structuralEquals(watch.status, status)) {
			return;
		}
		const previous = watch.status;
		watch.status = status;
		if (this._watches.get(key) !== watch) {
			return;
		}
		// The single most useful line when a button bar shows the "wrong"
		// action: it names every flag the operation provider branches on.
		this._logService.debug(`[AgentHostPullRequestStatusService] Status changed: session=${watch.sessionUri}, pr=${describeRef(watch.ref)}, from=[${describeStatus(previous)}], to=[${describeStatus(status)}]`);
		if (status) {
			this._publishPullRequestState(watch.folder, status.url, status.state, source ?? (this._isShown(watch.folder) ? 'visibleWatch' : 'backgroundWatch'));
		}
		this._onDidChangePullRequestStatus.fire(watch.sessionUri);
	}

	private _publishPullRequestState(folder: IWatchedFolder, pullRequestUrl: string, state: IAgentHostPullRequestStatus['state'], source: AgentHostPullRequestStateSource): void {
		const sessionState = this._stateManager.getSessionState(folder.sessionUri);
		const gitHubState = readFolderGitHubState(sessionState?._meta, folder.folderKey);
		if (gitHubState?.pullRequestState === state && gitHubState.pullRequestStateUrl === pullRequestUrl) {
			return;
		}
		const report: IAgentHostPullRequestStateChangedReport = {
			provider: sessionState?.provider,
			session: folder.sessionUri,
			state,
			previousState: gitHubState?.pullRequestStateUrl === pullRequestUrl ? gitHubState.pullRequestState ?? 'unknown' : 'unknown',
			source,
			recordedAs: getPullRequestRecording(sessionState?._meta, pullRequestUrl),
			artifactIntegrationsEnabled: this._configurationService.getRootValue(platformRootSchema, AgentHostArtifactIntegrationsConfigKey) === true,
			agentMergeEnabled: this._isAgentMergeEnabled(folder),
		};
		void this._gitStateService.setSessionGitHubState(folder.stateKey, {
			pullRequestState: state,
			pullRequestStateUrl: pullRequestUrl,
		}, { requirePersisted: true }).then(
			// Reported once the state is persisted, which keeps a state from being reported again after a restart.
			() => this._telemetryReporter.pullRequestStateChanged(report),
			error => this._logService.warn(`[AgentHostPullRequestStatusService] Failed to publish pull request state: session=${folder.sessionUri}, pr=${pullRequestUrl}, state=${state}, error=${error}`),
		);
	}

	private _stopSessionWatches(sessionKey: string): void {
		for (const [key, watch] of [...this._watches]) {
			if (watch.sessionUri === sessionKey) {
				this._stopWatch(key);
			}
		}
	}

	private _stopWatch(key: string, reason?: string): void {
		const watch = this._watches.get(key);
		if (!watch) {
			return;
		}
		this._watches.delete(key);
		watch.dispose();
		this._logService.debug(`[AgentHostPullRequestStatusService] Stopped watching pull request: session=${watch.sessionUri}, pr=${describeRef(watch.ref)}, reason=${reason ?? 'session removed'}`);
		this._onDidChangePullRequestStatus.fire(watch.sessionUri);
	}
}

/** Identifies the watch of a folder's pull request. */
function watchKey(folder: IGitHubStateFolder): string {
	return `${folder.sessionUri}\u0001${folder.folderKey}`;
}


/** Compact `owner/repo#number` form used in every log line. */
function describeRef(ref: PullRequestRef): string {
	return `${ref.owner}/${ref.repo}#${ref.number}`;
}

/** Renders the flags the operation provider branches on, for log lines. */
function describeStatus(status: IAgentHostPullRequestStatus | undefined): string {
	if (!status) {
		return 'unresolved';
	}
	return [
		`state=${status.state}`,
		`draft=${status.draft}`,
		`mergeReady=${status.mergeReady}`,
		`agentMergeReadyForReview=${status.agentMergeReadyForReview ?? 'unknown'}`,
		`autoMergeEnabled=${status.autoMergeEnabled}`,
		`canEnableAutoMerge=${status.viewerCanEnableAutoMerge}`,
		`allowedMergeMethods=${status.allowedMergeMethods.join('|') || 'none'}`,
	].join(', ');
}

/**
 * Reduces a snapshot to {@link IAgentHostPullRequestStatus}, or `undefined`
 * while either fragment the button bar depends on is still unresolved. Holding
 * back on partial data keeps the client from flashing a wrong primary button.
 */
function toPullRequestStatus(snapshot: PullRequestSnapshot, agentMergeCommentWatermark?: string, ignoredChecks: readonly string[] = []): IAgentHostPullRequestStatus | undefined {
	const core = snapshot.core.value;
	if (!core) {
		return undefined;
	}

	// A merged or closed pull request has nothing left to act on, so it is
	// reported without waiting for mergeability — which GitHub stops updating.
	if (core.state !== 'open') {
		return {
			...(core.id ? { pullRequestId: core.id } : {}),
			number: core.number,
			url: core.url,
			headSha: core.headSha,
			state: core.state,
			draft: core.draft,
			mergeReady: false,
			viewerCanEnableAutoMerge: false,
			autoMergeEnabled: false,
			allowedMergeMethods: [],
		};
	}

	const mergeability = snapshot.mergeability.value;
	if (!mergeability || snapshot.mergeability.headSha !== core.headSha) {
		return undefined;
	}
	const agentMergeReadyForReview = agentMergeCommentWatermark !== undefined
		? isAgentMergePullRequestReadyForReview(snapshot, agentMergeCommentWatermark, ignoredChecks)
		: undefined;

	return {
		...(core.id ? { pullRequestId: core.id } : {}),
		number: core.number,
		url: core.url,
		headSha: core.headSha,
		state: core.state,
		draft: core.draft,
		mergeReady: !core.draft
			&& mergeability.mergeable === 'MERGEABLE'
			&& mergeability.viewerCanMerge
			&& MERGEABLE_STATES.has(mergeability.mergeStateStatus?.toUpperCase() ?? 'CLEAN'),
		...(agentMergeReadyForReview !== undefined ? { agentMergeReadyForReview } : {}),
		viewerCanEnableAutoMerge: mergeability.viewerCanEnableAutoMerge,
		autoMergeEnabled: mergeability.autoMergeEnabled,
		allowedMergeMethods: mergeability.allowedMergeMethods,
	};
}

function sameRef(left: { readonly owner: string; readonly repo: string; readonly number: number }, right: { readonly owner: string; readonly repo: string; readonly number: number }): boolean {
	return left.owner.toLowerCase() === right.owner.toLowerCase()
		&& left.repo.toLowerCase() === right.repo.toLowerCase()
		&& left.number === right.number;
}

type ParsedPullRequestUrl = NonNullable<ReturnType<typeof parsePullRequestUrl>>;

function sameParsedRef(left: ParsedPullRequestUrl, right: ParsedPullRequestUrl): boolean {
	return left.apiHost.toLowerCase() === right.apiHost.toLowerCase() && sameRef(left, right);
}

function sameRefAndHost(left: PullRequestRef, right: ParsedPullRequestUrl): boolean {
	return left.host.toLowerCase() === right.apiHost.toLowerCase() && sameRef(left, right);
}

/** How a session's chats recorded a pull request: as an artifact in any chat, else as a reference, else not at all. */
function getPullRequestRecording(meta: Parameters<typeof readSessionArtifacts>[0], pullRequestUrl: string): IAgentHostPullRequestStateChangedReport['recordedAs'] {
	const key = getPullRequestUrlKey(pullRequestUrl);
	let recordedAs: IAgentHostPullRequestStateChangedReport['recordedAs'] = 'none';
	for (const artifact of readSessionArtifacts(meta)) {
		if (artifact.type === SessionArtifactType.PullRequest && artifact.link && getPullRequestUrlKey(artifact.link) === key) {
			if (artifact.isArtifact) {
				return 'artifact';
			}
			recordedAs = 'reference';
		}
	}
	return recordedAs;
}
