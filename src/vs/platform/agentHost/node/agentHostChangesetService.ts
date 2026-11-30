/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, Limiter, Promises, SequencerByKey } from '../../../base/common/async.js';
import { equals } from '../../../base/common/arrays.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../base/common/lifecycle.js';
import { Schemas } from '../../../base/common/network.js';
import { autorun, derived, observableFromEvent } from '../../../base/common/observable.js';
import { isDefined, isObject } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { IAgentHostPeerChatPersistenceService } from './agentHostPeerChatStore.js';
import { IAgentHostProviderService } from './agentHostProviderService.js';
import { localize } from '../../../nls.js';
import { ILogService } from '../../log/common/log.js';
import {
	buildAgentMergeChangesetUri,
	buildBranchChangesetUri,
	buildCompareTurnsChangesetUri,
	buildSessionChangesetUri,
	buildTurnChangesetUri,
	buildUncommittedChangesetUri,
	buildWorkingSetChangesetUri,
	parseChangesetUri,
	parseTurnChangesetUri,
	ChangesetKind,
	buildDefaultChangesetCatalog,
	parseFolderChangesetOwnerUri,
} from '../common/changesetUri.js';
import { IDiffComputeService } from '../common/diffComputeService.js';
import { getChangesetFileStatus, withLegacyChangesetFile } from '../common/agentHostProtocolTransition.js';
import { IAgentHostSessionStateStore, readSessionBaseBranch, SessionStateMirrorFlush, type ISessionStateSnapshot } from '../common/agentHostSessionStateStore.js';
import { ISessionDatabase, ISessionDataService } from '../common/sessionDataService.js';
import type { ChangesetState, ChangesSummary } from '../common/state/protocol/state.js';
import { addMillisecondsToTimestamp } from '../common/state/protocol/common/timestamps.js';
import { ActionType } from '../common/state/sessionActions.js';
import {
	ChangesetStatus,
	ChangesetFileStatus,
	ChatOriginKind,
	type ChangesetFile,
	type ISessionFileDiff,
	type SessionConfigState,
	type URI as ProtocolURI,
	readFolderScopeGitState,
	readSessionGitState,
	readSessionWorkspaceless,
	isAhpChatChannel,
	isHostNoticeTurn,
	lastAttributableTurnId,
	SessionLifecycle,
	withSessionGitState,
} from '../common/state/sessionState.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { isChatWorkspaceless } from './agentChatContext.js';
import { IAgentConfigurationService, getSessionSummaryWorkingDirectories } from './agentConfigurationService.js';
import { IAgentHostGitService } from '../common/agentHostGitService.js';
import { IAgentHostCheckpointService } from '../common/agentHostCheckpointService.js';
import { NodeWorkerDiffComputeService } from './diffComputeService.js';
import { computeSessionDiffs, computeTurnDiffs, computeTurnsDiffs, computeUnionedDiffs, computeWorkingSetFiles, type IIncrementalDiffOptions, type ISessionDiffSource } from './sessionDiffAggregator.js';
import { getFileEditResourceKey } from './fileEditPath.js';
import { IAgentHostChangesetService, CHANGES_SUMMARY_METADATA_KEYS, getChatChangesSummaryMetadataKey, META_CHANGES_SUMMARY, StaticChangesetKind, ChangesetDiffStrategy, type IRefreshBranchChangesetOptions, type ITrackedSessionDatabases, type ITrackedTurnDatabase } from '../common/agentHostChangesetService.js';
import { IAgentHostChangesetSubscriptionService } from '../common/agentHostChangesetSubscriptionService.js';
import { IAgentHostChangesetOperationService } from '../common/agentHostChangesetOperationService.js';
import { IAgentHostGitStateService } from '../common/agentHostGitStateService.js';
import { IAgentHostReviewService } from '../common/agentHostReviewService.js';
import { extUriBiasedIgnorePathCase, relativePath } from '../../../base/common/resources.js';
import { getWorkingDirectoryScopeId, isMultiRootSession } from '../common/agentHostWorkingDirectories.js';
import { readChangesetFolderFailures, withChangesetFolderFailures, type IChangesetFolderFailure } from '../common/meta/agentChangesetFolderFailuresMeta.js';
import { equals as objectEquals } from '../../../base/common/objects.js';
import { readNestedRepositoryRoots, resolveSessionRepositories } from './agentHostSessionRepositories.js';
import { dedupeSessionFileDiffs } from './agentHostMultiRootDiff.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { reportAgentHostStaticChangesetComputed, reportAgentHostTurnChangesetComputed, type IMultiRootTurnDiffMetrics, type StaticChangesetOutcome, type TurnChangesetOutcome } from './agentHostChangesetTelemetry.js';
import type { IAgentHostClientTelemetryContext } from '../common/agentHostTelemetry.js';
import { AgentSession } from '../common/agent.js';
import { IAgentHostWorktreeIsolation, type IAgentHostWorktreePendingState } from './shared/worktreeIsolation.js';
import { getSummaryChangesetKind, resolveChangesetSubscriptions } from './agentHostChangesetSummary.js';
import { SessionConfigKey } from '../common/sessionConfigKeys.js';
import { getSessionSummarySources } from './agentHostChatsInUse.js';
import { getDiffBaseBranch, isFolderOnlyScope, readSessionFolderScopeGitState, resolveAgentMergeOwningChat, resolveBranchChangesetScopeForOwner, resolveBranchChangesetScopeForSource, resolveGitHubStateFolder } from './agentHostBranchChangesetScope.js';
import { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';
import { IAgentHostFileEditCoordinator } from './agentHostFileEditCoordinator.js';

/**
 * Maximum number of per-repository git diffs a multi-folder fan-out runs at
 * once. Every resolved repository is diffed; this only bounds how many `git`
 * child processes run concurrently — mirroring the built-in git extension's
 * `Limiter(5)` for refreshing many repositories (see
 * `extensions/git/src/model.ts`) — so a many-repository session cannot spawn an
 * unbounded number of git processes at once.
 */
const MAX_DIFF_REPOSITORY_CONCURRENCY = 5;
/** Most folders of an owner whose uncommitted changes are listed, as for the Git state of a session's folders. */
const MAX_UNCOMMITTED_FOLDERS = 16;

/** One repository's turn changes; `failure` when neither Git nor its tracked edits could compute them. */
interface IRepositoryTurnDiffs {
	readonly diffs: readonly ISessionFileDiff[];
	readonly usedFallback: boolean;
	readonly failure?: IFailedRepository;
}

/** A repository of a changeset of several folders whose changes could not be computed. */
interface IFailedRepository {
	readonly root: URI;
	readonly error: unknown;
}

/** A repository's {@link IAgentHostGitService.getBranchDiffFingerprint}, with the base branch it was taken against. */
interface IRepositoryFingerprint {
	readonly fingerprint: string;
	readonly baseBranch: string | undefined;
}

function staticChangesetUri(owner: ProtocolURI, kind: StaticChangesetKind): ProtocolURI {
	return kind === 'branch'
		? buildBranchChangesetUri(owner)
		: buildSessionChangesetUri(owner);
}

/**
 * A per-turn diff computation result: the merged file diffs to publish, the
 * compute outcome, and — for multi-root turns only — the fan-out metrics that
 * feed {@link reportAgentHostTurnChangesetComputed}. `multiRoot` is `undefined`
 * for single-root turns and for a resolve failure, so telemetry never fabricates
 * fan-out values.
 */
/** A chat's latest turn; `chat` is `undefined` when the session has a single chat whose id is not needed. */
interface ILatestChatTurn {
	readonly chat: URI | undefined;
	readonly turnId: string;
}

interface ITurnDiffResult {
	readonly diffs: readonly ISessionFileDiff[];
	/** The folders whose changes could not be computed, for a turn of several folders. */
	readonly failures?: readonly IChangesetFolderFailure[];
	readonly outcome: 'computed' | 'resolveFailed';
	readonly multiRoot?: IMultiRootTurnDiffMetrics;
}

type GitTurnDiffSource =
	| { readonly strategy: 'git' }
	| { readonly strategy: 'auto'; readonly trackedSession: ProtocolURI; readonly trackedStorage: ProtocolURI; readonly db: ISessionDatabase };

interface IStaticChangesetRequest {
	readonly changedTurnId: string | undefined;
	readonly statusBeforeRefresh: ChangesetState | undefined;
	readonly provider: string | undefined;
	readonly clientContext: IAgentHostClientTelemetryContext | undefined;
	readonly strategy: ChangesetDiffStrategy;
}

type BranchDiffResult =
	| {
		readonly kind: 'ready';
		readonly diffs: readonly ISessionFileDiff[];
		readonly failures?: readonly IChangesetFolderFailure[];
		/** Whether a repository was diffed against another base branch than its fingerprint was taken against. */
		readonly fingerprintOutdated?: boolean;
	}
	| { readonly kind: 'nonGit' }
	| { readonly kind: 'failed' };

/**
 * Sums the per-file diff counts into the {@link ChangesSummary} shape
 * that lives on `summary.changes`. Returns `undefined` for an undefined
 * input so callers can distinguish "no data yet" from "data, zero changes".
 */
function summariseDiffs(diffs: readonly ISessionFileDiff[] | undefined): ChangesSummary | undefined {
	if (!diffs) {
		return undefined;
	}
	let additions = 0;
	let deletions = 0;
	for (const d of diffs) {
		additions += d.diff?.added ?? 0;
		deletions += d.diff?.removed ?? 0;
	}
	return { additions, deletions, files: diffs.length };
}

/** Aggregates a ready changeset, or leaves counts unavailable while it is not ready. */
function computeChangesSummaryFromLiveState(
	session: ChangesetState | undefined,
): ChangesSummary | undefined {
	const sessionDiffs = session?.status === ChangesetStatus.Ready ? session.files.map(f => f.edit) : undefined;
	return summariseDiffs(sessionDiffs);
}

export class AgentHostChangesetService extends Disposable implements IAgentHostChangesetService {
	declare readonly _serviceBrand: undefined;

	/** Shared diff compute service for calculating line-level diffs in a worker thread. */
	private readonly _diffComputeService: IDiffComputeService;
	/** Serializes per-session diff computations to avoid races with stale previousDiffs. */
	protected readonly _diffComputationSequencer = new SequencerByKey<string>();
	/** Listeners and database references of the static changeset computations in flight, released when the service is disposed. */
	private readonly _staticComputeResources = this._register(new DisposableStore());
	/** Per-owner debounce timers for mid-turn Session Changes computation. */
	private readonly _debouncedSessionDiffTimers = this._register(new DisposableMap<string>());
	/** Per-chat debounce timers for mid-turn chat Session Changes aggregates. */
	private readonly _debouncedChatSummaryTimers = this._register(new DisposableMap<string>());
	/** Owners whose Working Set computation is queued but has not started. */
	private readonly _queuedWorkingSets = new Set<ProtocolURI>();
	/** Working Sets published since their owner was added, whose files mark the ones an agent is editing. */
	private readonly _publishedWorkingSets = new Set<ProtocolURI>();
	/** Chats whose Session Changes aggregate is queued but has not started computing. */
	private readonly _queuedChatSummaries = new Set<ProtocolURI>();
	/** Per-canonical-owner debounce timers for mid-turn Branch Changes computation. */
	private readonly _debouncedBranchDiffTimers = this._register(new DisposableMap<string>());
	/** Per-`(session, turnId)` debounce timers for mid-turn per-turn changeset recomputation. */
	private readonly _perTurnDebouncedDiffTimers = this._register(new DisposableMap<string>());
	private readonly _perTurnDebouncedDiffTimerKeys = new Set<string>();
	/** Latest queued background recompute per owner and turn, excluding the running job. */
	private readonly _queuedTurnRecomputes = new Map<string, { last: Promise<ProtocolURI> | undefined }>();
	private readonly _activeStaticComputes = new Set<ProtocolURI>();
	private readonly _incrementalTrackerBaselines = new WeakSet<readonly ChangesetFile[]>();
	private readonly _scheduledStaticRecomputes = new Map<string, {
		requests: IStaticChangesetRequest[];
	}>();
	private readonly _unavailableBranchOwners = new Set<ProtocolURI>();
	private readonly _failedBranchOwners = new Set<ProtocolURI>();
	/** What each Branch changeset owner's last successful computation was based on; an equal fingerprint means the computation would reproduce it. */
	private readonly _branchDiffFingerprints = new Map<ProtocolURI, string>();
	/** Counts the forced refreshes of each Branch changeset owner, so that a computation already running when one arrives does not record its fingerprint. */
	private readonly _branchForcedRefreshes = new Map<ProtocolURI, number>();
	/** The diffs of each repository of a multi-folder Branch changeset owner with the fingerprint they were computed at, so that a change in one repository does not diff the others. */
	private readonly _branchRepositoryDiffs = new Map<ProtocolURI, ReadonlyMap<string, { readonly fingerprint: string; readonly diffs: readonly ISessionFileDiff[] }>>();
	private readonly _uncommittedRootObservers = this._register(new DisposableMap<ProtocolURI>());
	private readonly _branchChangesetOwners = new Map<ProtocolURI, ProtocolURI>();
	private static readonly _DIFF_DEBOUNCE_MS = 5000;

	private readonly _worktree: IAgentHostWorktreePendingState;
	protected readonly _pendingSummaryWrites = new Set<Promise<void>>();

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@ILogService private readonly _logService: ILogService,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@IAgentHostCheckpointService private readonly _checkpointService: IAgentHostCheckpointService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostChangesetOperationService private readonly _changesetOperationService: IAgentHostChangesetOperationService,
		@IAgentHostChangesetSubscriptionService private readonly _changesetSubscriptions: IAgentHostChangesetSubscriptionService,
		@IAgentHostReviewService private readonly _reviewService: IAgentHostReviewService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IAgentHostGitStateService private readonly _gitStateService: IAgentHostGitStateService,
		@IAgentHostWorktreeIsolation worktree: IAgentHostWorktreeIsolation,
		@IAgentHostPeerChatPersistenceService private readonly _chatPersistence: IAgentHostPeerChatPersistenceService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
		@IAgentHostFileEditCoordinator private readonly _fileEditCoordinator: IAgentHostFileEditCoordinator,
	) {
		super();
		this._worktree = worktree;
		this._diffComputeService = this._createDiffComputeService();
		this._register(this._changesetSubscriptions.onDidChangeSessionSubscriptions(owner => this._observeUncommittedRoot(owner)));
		this._register(this._fileEditCoordinator.onDidChangeEditing(resource => this._publishWorkingSetEditing(resource)));
		this._register(this._fileEditCoordinator.onDidStoreFileEdit(({ chat: chatUri, turnId }) => {
			const chat = chatUri.toString();
			if (this._chatOwnership.getChatOwner(chat) === undefined) {
				return;
			}
			if (turnId && this._stateManager.getActiveTurnId(chat) === turnId) {
				this.onToolCallEditsApplied(chat, turnId);
			} else {
				this._onTrackedEditsChanged(chat, turnId ? [turnId] : []);
			}
		}));
	}

	/** Creates the diff-count service; overridable so tests can supply a synchronous in-process computer. */
	protected _createDiffComputeService(): IDiffComputeService {
		return this._register(new NodeWorkerDiffComputeService(this._logService));
	}

	/**
	 * Returns true when at least one client is subscribed to `changeset`
	 * under `session`.
	 */
	private _hasSubscription(session: ProtocolURI, changeset: ProtocolURI): boolean {
		return this._changesetSubscriptions.getSessionSubscriptions(session).has(changeset);
	}

	private _hasWorkingDirectory(session: ProtocolURI): boolean {
		return !this._worktree.isWorkingDirectoryPending(AgentSession.id(this._containingSessionUri(session)))
			&& !!this._getEffectiveWorkingDirectories(session)?.[0];
	}

	/** Preserves URI-scheme telemetry categories and resolves provider-neutral sessions from metadata. */
	private _getTelemetryProvider(owner: ProtocolURI): string {
		const legacyProvider = AgentSession.provider(owner);
		if (legacyProvider !== undefined) {
			return legacyProvider;
		}
		const provider = this._stateManager.getSessionSummary(owner)?.provider;
		if (!provider) {
			this._logService.warn(`[AgentHostChangesetService] Missing telemetry provider for ${owner}`);
		}
		return provider ?? 'unknown';
	}

	registerStaticChangesets(session: ProtocolURI): void {
		const branchChangesetOwner = this._getBranchChangesetOwner(session);
		this._stateManager.registerChangeset(buildBranchChangesetUri(branchChangesetOwner));
		this._stateManager.registerChangeset(buildUncommittedChangesetUri(session));
		if (!isAhpChatChannel(session)) {
			this._stateManager.registerChangeset(buildSessionChangesetUri(session));
		}
	}

	restoreStaticChangeset(session: ProtocolURI, kind: StaticChangesetKind, diffs: readonly ISessionFileDiff[]): void {
		if (kind === 'session' && isAhpChatChannel(session)) {
			return;
		}
		const owner = kind === 'branch' ? this._getBranchChangesetOwner(session) : session;
		const changesetUri = this._stateManager.registerChangeset(staticChangesetUri(owner, kind));
		this._publishChangesetDiffs(owner, changesetUri, diffs);
		if (kind === 'session') {
			this._publishDefaultChatChangesSummary(owner);
		}
	}

	persistChangesSummary(sessionUri: ProtocolURI, summary: ChangesSummary): void {
		const session = URI.parse(sessionUri);
		const write = this._sessionStateStore.writeMetadata(session, session, { [META_CHANGES_SUMMARY]: JSON.stringify(summary) }, SessionStateMirrorFlush.Coalesced).catch(err => {
			this._logService.warn(`[AgentHostChangesetService] Failed to persist ${META_CHANGES_SUMMARY}`, err);
		});
		this._pendingSummaryWrites.add(write);
		const untrack = () => this._pendingSummaryWrites.delete(write);
		write.then(untrack, untrack);
	}

	getListMetadataKeys(sessionUri: ProtocolURI): Record<string, true> | undefined {
		// Live counts already reflect the selected source; no persisted summary is needed.
		const liveSummaryChanges = this._stateManager.getSessionSummary(sessionUri)?.changes;
		if (liveSummaryChanges) {
			return undefined;
		}
		// Only the durable summary is read for unopened sessions.
		return CHANGES_SUMMARY_METADATA_KEYS;
	}

	computeListEntryChanges(sessionUri: ProtocolURI, metadata: Record<string, string | undefined>, persistMigration: boolean): ChangesSummary | undefined {
		// Loaded session: the caller has already projected
		// `state.summary.changes` onto the entry. Nothing to overlay.
		if (this._stateManager.getSessionState(sessionUri)) {
			return undefined;
		}

		// Check if the metadata contains the changes summary. In the past we
		// used to store the changesets in the session database but we have
		// since moved to a more efficient storage mechanism by only storing
		// the changes summary.
		const changesSummary = metadata[META_CHANGES_SUMMARY];
		if (changesSummary !== undefined) {
			try {
				return JSON.parse(changesSummary) as ChangesSummary;
			} catch (error) {
				return undefined;
			}
		}

		const kind = this._getPersistedSummaryKind(sessionUri, metadata.configValues);
		const changesetOwner = kind === ChangesetKind.Branch ? this._getBranchChangesetOwner(sessionUri) : sessionUri;
		const liveChanges = computeChangesSummaryFromLiveState(this._stateManager.getChangesetState(staticChangesetUri(changesetOwner, kind)));
		if (liveChanges) {
			// Migrate the changes summary to the new storage mechanism.
			if (persistMigration) {
				this.persistChangesSummary(sessionUri, liveChanges);
			}
			return liveChanges;
		}

		return undefined;
	}

	private _getPersistedSummaryKind(session: ProtocolURI, configRaw: string | undefined): StaticChangesetKind {
		if (configRaw !== undefined) {
			try {
				const config: SessionConfigState['values'] = JSON.parse(configRaw);
				if (!isObject(config)) {
					throw new Error('Expected session configuration to be an object');
				}

				const isolation = config[SessionConfigKey.Isolation];
				if (isolation !== undefined && isolation !== 'folder' && isolation !== 'worktree') {
					throw new Error('Invalid session isolation');
				}

				return getSummaryChangesetKind({ [SessionConfigKey.Isolation]: isolation });
			} catch (err) {
				this._logService.warn(`[AgentHostChangesetService] Failed to parse persisted isolation for ${session}: ${toErrorMessage(err)}`);
			}
		}

		return getSummaryChangesetKind(undefined);
	}

	isStaticChangesetComputeActive(changesetUri: ProtocolURI): boolean {
		return this._activeStaticComputes.has(changesetUri);
	}

	refreshChangesetCatalog(session: ProtocolURI): void {
		const state = this._stateManager.getSessionState(session);
		if (!state || state?.lifecycle === SessionLifecycle.Failed) {
			return;
		}
		// A chat that is not in memory, such as an archived one, has no catalogue to update; it is published when the chat becomes available.
		if (isAhpChatChannel(session) && !this._stateManager.getChatState(session)) {
			return;
		}

		const chatOwned = isAhpChatChannel(session);
		const branchChangesetOwner = this._getBranchChangesetOwner(session);
		const defaultChat = this._chatOwnership.getDefaultChat(this._containingSessionUri(session));
		const canUsePersistedGitState = this._chatOwnership.isRegisteredDefaultChat(session)
			|| (chatOwned && defaultChat !== undefined && resolveBranchChangesetScopeForSource(this._stateManager, session).ownerUri
				=== resolveBranchChangesetScopeForSource(this._stateManager, defaultChat).ownerUri);
		const gitState = this._gitStateService.getSessionGitState?.(session)
			?? (canUsePersistedGitState ? readSessionGitState(state._meta) : undefined);
		const catalogState = chatOwned
			? {
				...state,
				_meta: withSessionGitState(state._meta, gitState),
				changesets: this._stateManager.getChatState(session)?.changesets,
			}
			: state;
		const sessionUri = this._containingSessionUri(session);
		const sessionWorkspaceless = readSessionWorkspaceless(state._meta);
		const workspaceless = chatOwned ? isChatWorkspaceless(this._stateManager, session, this._sessionStateStore.peek(URI.parse(sessionUri)), sessionWorkspaceless) : sessionWorkspaceless;
		const source = resolveBranchChangesetScopeForOwner(this._stateManager, branchChangesetOwner)?.sourceUri ?? session;
		const baseBranch = this._getBranchBaseBranch(source, this._sessionStateStore.peek(URI.parse(sessionUri)));
		this._stateManager.setChangesets(session, buildDefaultChangesetCatalog(session, this._chatOwnership.isRegisteredDefaultChat(session), workspaceless, catalogState, branchChangesetOwner,
			(folderKey, recordedChat) => resolveAgentMergeOwningChat(this._stateManager, sessionUri, folderKey, recordedChat), baseBranch));
	}

	private _getBranchChangesetOwner(owner: ProtocolURI): ProtocolURI {
		const sessionUri = this._containingSessionUri(owner);
		if (!this._stateManager.getSessionState(sessionUri)) {
			return this._branchChangesetOwners.get(sessionUri) ?? resolveBranchChangesetScopeForSource(this._stateManager, owner).ownerUri;
		}
		const folderOwner = resolveBranchChangesetScopeForSource(this._stateManager, owner).ownerUri;
		if (owner === sessionUri || this._chatOwnership.isRegisteredDefaultChat(owner)) {
			this._branchChangesetOwners.set(sessionUri, folderOwner);
		}
		return folderOwner;
	}

	private _getEffectiveWorkingDirectories(owner: ProtocolURI): readonly ProtocolURI[] | undefined {
		return resolveBranchChangesetScopeForOwner(this._stateManager, owner)?.workingDirectories
			?? this._configurationService.getEffectiveWorkingDirectories(owner);
	}

	/**
	 * The database holding the tracked edits of a changeset owner: the
	 * recorded storage of the chat (a session's own tracked edits are its
	 * default chat's). File-edit content URIs embed it, so it must address the
	 * database itself, never a chat URI or owner derived for it.
	 *
	 * Throws for a chat with no recorded storage (not registered, or removed):
	 * its database is unknown, and opening one at its URI would create it.
	 */
	private _getTrackedDatabaseUri(owner: ProtocolURI): ProtocolURI {
		const source = resolveBranchChangesetScopeForOwner(this._stateManager, owner)?.sourceUri ?? owner;
		const chat = isAhpChatChannel(source) ? source : this._chatOwnership.getDefaultChat(source);
		const recorded = chat === undefined ? undefined : this._chatOwnership.getChatStorageResource(chat);
		if (recorded !== undefined) {
			return recorded;
		}
		if (!isAhpChatChannel(source)) {
			// A session whose default chat is not registered (yet): the session's own database.
			return source;
		}
		throw new Error(`No recorded storage for chat ${source}`);
	}

	private _getSessionSummaryWorkingDirectories(session: ProtocolURI): readonly ProtocolURI[] | undefined {
		return getSessionSummaryWorkingDirectories(this._stateManager, session);
	}

	private _getBranchSummaryOwners(session: ProtocolURI): readonly ProtocolURI[] {
		const state = this._stateManager.getSessionState(session);
		if (!state) {
			return [];
		}

		const owners: ProtocolURI[] = [];
		for (const candidate of getSessionSummarySources(this._stateManager, session, this._chatOwnership.getDefaultChat(session))) {
			const scope = resolveBranchChangesetScopeForSource(this._stateManager, candidate);
			if (!scope.workingDirectories.length) {
				continue;
			}
			if (!owners.includes(scope.ownerUri)) {
				owners.push(scope.ownerUri);
			}
		}

		return owners;
	}

	private _updateBranchSummary(session: ProtocolURI): void {
		const owners = this._getBranchSummaryOwners(session);
		if (!owners.length) {
			return;
		}

		const diffLists: ISessionFileDiff[][] = [];
		for (const owner of owners) {
			if (this._failedBranchOwners.has(owner)) {
				return;
			}
			if (this._unavailableBranchOwners.has(owner)) {
				continue;
			}
			const changeset = this._stateManager.getChangesetState(buildBranchChangesetUri(owner));
			if (changeset?.status !== ChangesetStatus.Ready) {
				if (changeset?.status !== ChangesetStatus.Error && !this._activeStaticComputes.has(buildBranchChangesetUri(owner))) {
					this.refreshBranchChangeset(owner);
				}
				return;
			}
			diffLists.push(changeset.files.map(file => file.edit));
		}
		if (diffLists.length === 0) {
			return;
		}

		const summary = summariseDiffs(dedupeSessionFileDiffs(diffLists));
		if (!summary) {
			return;
		}
		this.persistChangesSummary(session, summary);
		this._stateManager.setSessionSummaryChanges(session, summary);
	}

	refreshBranchSummary(session: ProtocolURI): void {
		this._updateBranchSummary(session);
	}

	refreshBranchChangeset(session: ProtocolURI, options?: IRefreshBranchChangesetOptions): void {
		const branchChangesetOwner = this._getBranchChangesetOwner(session);
		if (!this._hasWorkingDirectory(branchChangesetOwner)) {
			return;
		}
		this._unavailableBranchOwners.delete(branchChangesetOwner);
		this._failedBranchOwners.delete(branchChangesetOwner);
		if (options?.force) {
			this._branchDiffFingerprints.delete(branchChangesetOwner);
			this._branchRepositoryDiffs.delete(branchChangesetOwner);
			this._branchForcedRefreshes.set(branchChangesetOwner, (this._branchForcedRefreshes.get(branchChangesetOwner) ?? 0) + 1);
		}
		this._scheduleStaticRecompute(branchChangesetOwner, 'branch');
	}

	refreshSessionChangeset(session: ProtocolURI, strategy: ChangesetDiffStrategy = 'fileEditTracker'): void {
		if (isAhpChatChannel(session)) {
			this._refreshChatSessionChangeset(session);
			return;
		}
		if (!this._hasWorkingDirectory(session)) {
			return;
		}
		this._scheduleStaticRecompute(session, 'session', undefined, false, undefined, strategy);
	}

	/**
	 * Recomputes a chat's own Session Changes while a client observes them.
	 * Git checkpoints capture the working tree shared by every chat of the
	 * session and cannot attribute changes to a single chat, so chat-scoped
	 * Session Changes always come from the chat's tracked edits.
	 */
	private _refreshChatSessionChangeset(chat: ProtocolURI, changedTurnId?: string, clientContext?: IAgentHostClientTelemetryContext): void {
		if (!this._hasSubscription(chat, buildSessionChangesetUri(chat)) || !this._hasWorkingDirectory(chat)) {
			return;
		}
		this._scheduleStaticRecompute(chat, 'session', changedTurnId, false, clientContext, 'fileEditTracker');
	}

	refreshWorkingSetChangeset(owner: ProtocolURI): void {
		if (!this._hasSubscription(owner, buildWorkingSetChangesetUri(owner)) || !this._hasWorkingDirectory(owner)) {
			return;
		}
		// A computation that has not started yet reads the latest edits once it does.
		if (this._queuedWorkingSets.has(owner)) {
			return;
		}
		this._queuedWorkingSets.add(owner);
		this._markChangesetComputing(buildWorkingSetChangesetUri(owner));
		void this._diffComputationSequencer.queue(`${owner}\u0000${ChangesetKind.WorkingSet}`, () => {
			this._queuedWorkingSets.delete(owner);
			return this._computeWorkingSetChangeset(owner);
		});
	}

	/**
	 * Computes and publishes the Working Set of `owner` from the same tracked
	 * edits as its Session Changes. Git can't tell which changes were accepted,
	 * so the Working Set never uses it.
	 */
	private async _computeWorkingSetChangeset(owner: ProtocolURI): Promise<void> {
		if (this._isVirtualWorkspace(owner)) {
			this._publishEmptyChangeset(owner, buildWorkingSetChangesetUri(owner));
			return;
		}

		if (this._store.isDisposed) {
			return;
		}
		const changesetUri = buildWorkingSetChangesetUri(owner);
		this._activeStaticComputes.add(changesetUri);
		this._markChangesetComputing(changesetUri);
		const computeDisposables = this._staticComputeResources.add(new DisposableStore());
		try {
			const tracked = computeDisposables.add(this.openTrackedSessionDatabases(owner));
			const sources = tracked.sources.map(source => ({ sessionUri: source.storage, db: source.db }));
			const files = await computeWorkingSetFiles(sources, this._diffComputeService, tracked.folderScope);
			// A queued refresh may include a completed edit that these snapshots missed.
			if (!this._store.isDisposed && !this._queuedWorkingSets.has(owner)) {
				// Clients can echo a file's nonce to bind an operation to the changes they showed.
				// They also disable operations on a file while an agent edits it, see `_publishWorkingSetEditing`.
				const nonces = new Map(files.map(file => [file.diff, file.nonce]));
				const statuses = new Map(this._stateManager.getChangesetState(changesetUri)?.files.map(file => [file.id, getChangesetFileStatus(file)]));
				this._publishChangesetDiffs(owner, changesetUri, files.map(file => file.diff), undefined, diff => {
					const id = diff.after?.uri ?? diff.before?.uri;
					return {
						nonce: nonces.get(diff),
						status: ((id ? statuses.get(id) : undefined) ?? 0) & ~ChangesetFileStatus.Editing
							| (id && this._fileEditCoordinator.isEditing(URI.parse(id)) ? ChangesetFileStatus.Editing : 0),
					};
				});
				this._publishedWorkingSets.add(changesetUri);
			}
		} catch (err) {
			if (!this._store.isDisposed) {
				this._logService.warn(`[AgentHostChangesetService] Failed to compute the working set of ${owner}`, err);
				this._stateManager.dispatchServerAction(changesetUri, {
					type: ActionType.ChangesetStatusChanged,
					status: ChangesetStatus.Error,
					error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
				});
			}
		} finally {
			this._activeStaticComputes.delete(changesetUri);
			this._staticComputeResources.delete(computeDisposables);
			if (!this._store.isDisposed) {
				this._stateManager.onChangesetLivenessChanged();
			}
		}
	}

	/** Recomputes the Working Sets that include the tracked edits of `owner`: its own and its session's. */
	private _refreshWorkingSetChangesets(owner: ProtocolURI): void {
		this.refreshWorkingSetChangeset(owner);
		const session = this._containingSessionUri(owner);
		if (session !== owner) {
			this.refreshWorkingSetChangeset(session);
		}
	}

	/** Marks files at edit start, and clears the mark only with a freshly computed Working Set. */
	private _publishWorkingSetEditing(resource: URI): void {
		const editing = this._fileEditCoordinator.isEditing(resource);
		const fileKey = getFileEditResourceKey(resource);
		for (const changesetUri of this._publishedWorkingSets) {
			const state = this._stateManager.getChangesetState(changesetUri);
			if (!state) {
				this._publishedWorkingSets.delete(changesetUri);
				continue;
			}
			for (const file of state.files) {
				const id = file.edit.after?.uri ?? file.edit.before?.uri;
				if (id && !!(getChangesetFileStatus(file) & ChangesetFileStatus.Editing) !== editing && getFileEditResourceKey(URI.parse(id)) === fileKey) {
					if (editing) {
						this._stateManager.dispatchServerAction(changesetUri, {
							type: ActionType.ChangesetFileSet,
							file: withLegacyChangesetFile({ ...file, status: getChangesetFileStatus(file) | ChangesetFileStatus.Editing }),
						});
					} else {
						const parsed = parseChangesetUri(changesetUri);
						if (parsed) {
							this.refreshWorkingSetChangeset(parsed.ownerUri);
						}
					}
				}
			}
		}
	}

	/**
	 * Recomputes every changeset currently subscribed when a session is
	 * materialized or restored.
	 */
	onWorkingDirectoryAvailable(session: ProtocolURI): void {
		this.recomputeSubscribedChangesets(session);
	}

	/**
	 * Recomputes every changeset currently subscribed for `session`. Each
	 * subscribed changeset is dispatched to its kind-specific recompute; the
	 * recomputes skip while the working directory is still unknown.
	 */
	recomputeSubscribedChangesets(session: ProtocolURI): void {
		const containingSession = this._containingSessionUri(session);
		const branchSummaryUri = buildBranchChangesetUri(this._getBranchChangesetOwner(session));
		const subscriptions = resolveChangesetSubscriptions(session, this._changesetSubscriptions.getSessionSubscriptions(session), this._stateManager.getSessionState(containingSession)?.config?.values, branchSummaryUri);
		if (subscriptions.size === 0) {
			return;
		}
		for (const changeset of subscriptions) {
			const parsed = parseChangesetUri(changeset);
			switch (parsed?.kind) {
				case ChangesetKind.Branch:
					this.refreshBranchChangeset(parsed.ownerUri);
					break;
				case ChangesetKind.Session:
					this.refreshSessionChangeset(session);
					break;
				case ChangesetKind.WorkingSet:
					this.refreshWorkingSetChangeset(parsed.ownerUri);
					break;
				case ChangesetKind.Uncommitted:
					void this.computeUncommittedChangeset(session);
					break;
				case ChangesetKind.Turn:
					void this.computeTurnChangeset(parsed.ownerUri, parsed.turnId, 'fileEditTracker');
					break;
			}
		}
	}

	computeTurnChangeset(session: ProtocolURI, turnId: string, strategy: ChangesetDiffStrategy = 'auto'): Promise<ProtocolURI> {
		// Turn telemetry is emitted at the turn boundary (onTurnComplete); this subscribe-triggered recompute does not report.
		return this._queueTurnChangeset(session, turnId, 'explicit', undefined, strategy);
	}

	private async _computeTurnChangeset(session: ProtocolURI, turnId: string, provider: string | undefined, clientContext?: IAgentHostClientTelemetryContext, strategy: ChangesetDiffStrategy = 'auto'): Promise<ProtocolURI> {
		const turnUri = buildTurnChangesetUri(session, turnId);
		this._markChangesetComputing(turnUri);
		const stopWatch = StopWatch.create();
		let outcome: TurnChangesetOutcome = 'error';
		let result: ITurnDiffResult | undefined;
		let fileCount: number | undefined;
		try {
			let ref: ReturnType<ISessionDataService['openDatabase']> | undefined;
			try {
				if (strategy === 'git') {
					result = await this._computeTurnDiffsUsingGit(session, turnId, { strategy });
				} else {
					try {
						ref = this._sessionDataService.openDatabase(URI.parse(this._getTrackedDatabaseUri(session)));
					} catch (err) {
						this._logService.warn(`[AgentHostChangesetService] Failed to open session database for turn diff: ${session}`, err);
						this._stateManager.dispatchServerAction(turnUri, {
							type: ActionType.ChangesetStatusChanged,
							status: ChangesetStatus.Error,
							error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
						});
						outcome = 'dbOpenFailed';
						return turnUri;
					}
					result = await this._computeTurnDiffs(session, ref.object, turnId, strategy);
				}
				outcome = result.outcome;
				fileCount = result.diffs.length;
				this._publishChangesetDiffs(session, turnUri, result.diffs);
				this._setChangesetFolderFailures(session, turnUri, result.failures ?? []);
			} catch (err) {
				this._logService.warn(`[AgentHostChangesetService] Failed to compute turn diffs for ${session}/${turnId}`, err);
				this._stateManager.dispatchServerAction(turnUri, {
					type: ActionType.ChangesetStatusChanged,
					status: ChangesetStatus.Error,
					error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
				});
				outcome = 'error';
			} finally {
				ref?.dispose();
			}
			return turnUri;
		} finally {
			if (provider !== undefined) {
				const workingDirectories = this._configurationService.getEffectiveWorkingDirectories(session);
				reportAgentHostTurnChangesetComputed(this._telemetryService, provider, session, turnId, {
					outcome,
					durationMs: stopWatch.elapsed(),
					isMultiRoot: isMultiRootSession(workingDirectories),
					folderCount: workingDirectories?.length ?? 0,
					...(outcome === 'computed' && fileCount !== undefined ? { fileCount } : {}),
					multiRoot: result?.multiRoot,
				}, clientContext);
			}
		}
	}

	async computeCompareTurnsChangeset(session: ProtocolURI, originalTurnId: string, modifiedTurnId: string): Promise<ProtocolURI> {
		if (this._isVirtualWorkspace(session)) {
			return this._publishEmptyChangeset(session, buildCompareTurnsChangesetUri(session, originalTurnId, modifiedTurnId));
		}

		const compareUri = this._stateManager.registerChangeset(buildCompareTurnsChangesetUri(session, originalTurnId, modifiedTurnId));
		let ref: ReturnType<ISessionDataService['openDatabase']>;
		try {
			ref = this._sessionDataService.openDatabase(URI.parse(this._getTrackedDatabaseUri(session)));
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to open session database for compare-turns diff: ${session}`, err);
			this._stateManager.dispatchServerAction(compareUri, {
				type: ActionType.ChangesetStatusChanged,
				status: ChangesetStatus.Error,
				error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
			});
			return compareUri;
		}
		try {
			const workingDirectories = this._getEffectiveWorkingDirectories(session);
			const workingDirectoryUris = workingDirectories?.map(workingDirectory => URI.parse(workingDirectory)) ?? [];
			const sessionUri = URI.parse(this._containingSessionUri(session));
			if (isMultiRootSession(workingDirectories)) {
				const { gitRepositories, nonGitDirectories } = await resolveSessionRepositories(workingDirectoryUris, this._gitService);
				if (nonGitDirectories.length > 0) {
					this._stateManager.dispatchServerAction(compareUri, {
						type: ActionType.ChangesetStatusChanged,
						status: ChangesetStatus.Error,
						error: { errorType: 'computeFailed', message: 'Compare requires git-backed folders.' },
					});
					return compareUri;
				}
				const perRepoDiffs: ISessionFileDiff[][] = [];
				for (const repository of gitRepositories) {
					const [originalCurrentRef, modifiedPair] = await Promise.all([
						this._checkpointService.getTurnCheckpointPair(sessionUri, this._checkpointChat(session), originalTurnId, repository).then(p => p?.current),
						this._checkpointService.getTurnCheckpointPair(sessionUri, this._checkpointChat(session), modifiedTurnId, repository),
					]);
					if (!originalCurrentRef || !modifiedPair) {
						this._stateManager.dispatchServerAction(compareUri, {
							type: ActionType.ChangesetStatusChanged,
							status: ChangesetStatus.Error,
							error: { errorType: 'computeFailed', message: `No checkpoint available for ${repository.toString()}; compare requires git-backed sessions.` },
						});
						return compareUri;
					}
					if (originalCurrentRef === modifiedPair.current) {
						perRepoDiffs.push([]);
						continue;
					}
					const diffs = await this._gitService.computeFileDiffsBetweenRefs(repository, {
						sessionUri: session,
						fromRef: originalCurrentRef,
						toRef: modifiedPair.current,
					});
					if (diffs === undefined) {
						this._stateManager.dispatchServerAction(compareUri, {
							type: ActionType.ChangesetStatusChanged,
							status: ChangesetStatus.Error,
							error: { errorType: 'computeFailed', message: `Failed to compute compare-turns diff from git (${originalCurrentRef}..${modifiedPair.current}).` },
						});
						return compareUri;
					}
					perRepoDiffs.push([...diffs]);
				}
				this._publishChangesetDiffs(session, compareUri, dedupeSessionFileDiffs(perRepoDiffs));
				return compareUri;
			}
			const workingDir = workingDirectoryUris[0];
			const [originalCurrentRef, modifiedPair] = await Promise.all([
				this._checkpointService.getTurnCheckpointPair(sessionUri, this._checkpointChat(session), originalTurnId, workingDir).then(p => p?.current),
				this._checkpointService.getTurnCheckpointPair(sessionUri, this._checkpointChat(session), modifiedTurnId, workingDir),
			]);
			if (!originalCurrentRef || !modifiedPair) {
				// One of the turns has no checkpoint — either it's an
				// unknown id, the session isn't git-backed, or the
				// baseline / capture failed. No edit-tracker fallback
				// exists for between-two-turns comparisons.
				const missing = !originalCurrentRef && !modifiedPair
					? 'both turns'
					: !originalCurrentRef
						? 'original turn'
						: 'modified turn';
				this._stateManager.dispatchServerAction(compareUri, {
					type: ActionType.ChangesetStatusChanged,
					status: ChangesetStatus.Error,
					error: { errorType: 'computeFailed', message: `No checkpoint available for ${missing}; compare requires git-backed sessions.` },
				});
				return compareUri;
			}
			if (originalCurrentRef === modifiedPair.current) {
				// Same endpoint on both sides — diff is empty by
				// construction (covers compare(turn, turn) and the no-op
				// turn case where two adjacent turns share a ref).
				this._publishChangesetDiffs(session, compareUri, []);
				return compareUri;
			}
			if (!workingDir) {
				this._stateManager.dispatchServerAction(compareUri, {
					type: ActionType.ChangesetStatusChanged,
					status: ChangesetStatus.Error,
					error: { errorType: 'computeFailed', message: 'No working directory recorded for session; compare requires git-backed sessions.' },
				});
				return compareUri;
			}
			const diffs = await this._gitService.computeFileDiffsBetweenRefs(workingDir, {
				sessionUri: session,
				fromRef: originalCurrentRef,
				toRef: modifiedPair.current,
			});
			if (diffs === undefined) {
				// `computeFileDiffsBetweenRefs` returns undefined to signal a
				// git failure (not a git work tree, bad ref, transport error,
				// etc.) and an empty array to signal "no changes". Collapsing
				// both into [] would mask real failures as an empty Ready
				// snapshot — surface the failure explicitly instead.
				this._stateManager.dispatchServerAction(compareUri, {
					type: ActionType.ChangesetStatusChanged,
					status: ChangesetStatus.Error,
					error: { errorType: 'computeFailed', message: `Failed to compute compare-turns diff from git (${originalCurrentRef}..${modifiedPair.current}).` },
				});
				return compareUri;
			}
			this._publishChangesetDiffs(session, compareUri, diffs);
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to compute compare-turns diffs for ${session}/${originalTurnId}/${modifiedTurnId}`, err);
			this._stateManager.dispatchServerAction(compareUri, {
				type: ActionType.ChangesetStatusChanged,
				status: ChangesetStatus.Error,
				error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
			});
		} finally {
			ref.dispose();
		}
		return compareUri;
	}

	async computeAgentMergeChangeset(chat: ProtocolURI, originalTurnId: string, modifiedTurnId: string): Promise<ProtocolURI> {
		const changesetUri = this._stateManager.registerChangeset(buildAgentMergeChangesetUri(chat, originalTurnId, modifiedTurnId));
		if (this._isVirtualWorkspace(chat)) {
			this._publishChangesetDiffs(chat, changesetUri, []);
			return changesetUri;
		}
		try {
			const turnIds = (this._stateManager.getSessionState(chat)?.turns ?? []).map(turn => turn.id);
			const originalIndex = turnIds.indexOf(originalTurnId);
			const modifiedIndex = turnIds.indexOf(modifiedTurnId);
			if (originalIndex === -1 || modifiedIndex < originalIndex) {
				throw new Error(localize('agentMergeChangesetTurnsUnavailable', "The turns of the Agent Merge changes are not available."));
			}
			const repairTurnIds = turnIds.slice(originalIndex + 1, modifiedIndex + 1);
			await Promise.all(repairTurnIds.map(turnId => this._waitForTurnEdits(chat, turnId)));
			const storage = this._getTrackedDatabaseUri(chat);
			const ref = this._sessionDataService.openDatabase(URI.parse(storage));
			try {
				const folderScope = this._getTrackedEditFolderScope(chat, this._configurationService.getEffectiveWorkingDirectories(chat));
				this._publishChangesetDiffs(chat, changesetUri, await computeTurnsDiffs(storage, ref.object, this._diffComputeService, repairTurnIds, folderScope));
			} finally {
				ref.dispose();
			}
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to compute Agent Merge changes for ${chat}/${originalTurnId}/${modifiedTurnId}`, err);
			this._stateManager.dispatchServerAction(changesetUri, {
				type: ActionType.ChangesetStatusChanged,
				status: ChangesetStatus.Error,
				error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
			});
		}
		return changesetUri;
	}

	computeUncommittedChangeset(session: ProtocolURI): Promise<ProtocolURI> {
		return this._queueUncommittedChangeset(session, undefined, false);
	}

	private _observeUncommittedRoot(owner: ProtocolURI): void {
		const changeset = buildUncommittedChangesetUri(owner);
		if (!this._hasSubscription(owner, changeset)) {
			this._uncommittedRootObservers.deleteAndDispose(owner);
			return;
		}
		if (this._uncommittedRootObservers.has(owner) || this._store.isDisposed) {
			return;
		}
		if (!this._parseUncommittedDirectory(this._getEffectiveWorkingDirectories(owner)?.[0])) {
			return;
		}
		const directory = observableFromEvent(this, this._stateManager.onDidChangeSessionWorkingDirectories, () => this._getEffectiveWorkingDirectories(owner)?.[0]);
		// Of several folders, any one becoming a repository makes the owner's uncommitted changes available
		const folders = observableFromEvent(this, this._stateManager.onDidChangeSessionWorkingDirectories, () => this._getMultiFolderUncommittedDirectories(owner)?.map(folder => folder.toString()).join('\n'));
		const availability = derived(this, reader => {
			const others = folders.read(reader)?.split('\n').slice(1).map(folder => this._gitService.hasGitRoot(URI.parse(folder))) ?? [];
			const primary = this._parseUncommittedDirectory(directory.read(reader));
			return primary ? [this._gitService.hasGitRoot(primary), ...others] : undefined;
		});
		let previousDirectory: string | undefined;
		let previousAvailability: boolean | undefined;
		this._uncommittedRootObservers.set(owner, autorun(reader => {
			const primary = directory.read(reader);
			const roots = availability.read(reader)?.map(root => root.read(reader));
			const hasRoot = roots === undefined ? undefined : roots.some(root => root === true) ? true : roots.every(root => root === false) ? false : undefined;
			const directoryChanged = primary !== previousDirectory;
			const recovered = !directoryChanged && previousAvailability !== true && hasRoot === true;
			previousDirectory = primary;
			previousAvailability = hasRoot;
			if (directoryChanged && primary && hasRoot === false) {
				const workingDirectory = this._parseUncommittedDirectory(primary);
				if (!workingDirectory) {
					return;
				}
				void this._gitService.getRepositoryRoot(workingDirectory, { refreshIfNone: true }).catch(error => {
					this._logService.warn(`[AgentHostChangesetService] Failed to refresh repository root for ${owner}`, error);
				});
			}
			if (recovered && this._hasSubscription(owner, changeset) && this._stateManager.getChangesetState(changeset)?.status === ChangesetStatus.Error) {
				void this.computeUncommittedChangeset(owner);
			}
		}));
	}

	private _isUncommittedUnavailable(session: ProtocolURI): boolean {
		const folders = this._getMultiFolderUncommittedDirectories(session);
		// Of several folders, unavailable only when none is a repository and none has a repository found inside it; a
		// folder whose Git root is still unknown may be one.
		const directories = folders
			? (this._getDiscoveredRepositoryRoots(session, this._getEffectiveWorkingDirectories(session)).length ? [] : folders)
			: [this._parseUncommittedDirectory(this._getEffectiveWorkingDirectories(session)?.[0])].filter(isDefined);
		return directories.length > 0
			&& directories.every(directory => this._gitService.hasGitRoot(directory).get() === false)
			&& this._stateManager.getChangesetState(buildUncommittedChangesetUri(session))?.status === ChangesetStatus.Error;
	}

	private _parseUncommittedDirectory(directory: string | undefined): URI | undefined {
		if (!directory) {
			return undefined;
		}
		try {
			const resource = URI.parse(directory);
			return resource.scheme === Schemas.file ? resource : undefined;
		} catch (error) {
			this._logService.warn(`[AgentHostChangesetService] Failed to parse uncommitted working directory ${directory}`, error);
			return undefined;
		}
	}

	private async _computeUncommittedChangeset(session: ProtocolURI, turnId: string | undefined, provider: string | undefined, clientContext?: IAgentHostClientTelemetryContext, statusBeforeRefresh?: ChangesetState): Promise<ProtocolURI> {
		if (this._isUncommittedUnavailable(session)) {
			return buildUncommittedChangesetUri(session);
		}
		const uncommittedUri = this._stateManager.registerChangeset(buildUncommittedChangesetUri(session));
		const workingDirectory = this._getEffectiveWorkingDirectories(session)?.[0];
		if (!this._hasSubscription(session, uncommittedUri) || !workingDirectory) {
			this._restoreStaticChangesetStatus(uncommittedUri, statusBeforeRefresh);
			return uncommittedUri;
		}

		this._markChangesetComputing(uncommittedUri);

		const stopWatch = StopWatch.create();
		const workingDirectories = this._configurationService.getEffectiveWorkingDirectories(session);
		let outcome: StaticChangesetOutcome = 'error';
		let fileCount: number | undefined;
		try {
			const result = await this._computeUncommittedDiffs(session);
			if (!this._stateManager.getSessionState(this._containingSessionUri(session))) {
				// Removed while its folders were diffed
				outcome = 'preserved';
				return uncommittedUri;
			}
			if (result === undefined) {
				// Git unavailable (no working directory, not a git work
				// tree, or the git command returned nothing). Surface as
				// Error rather than preserving cached state — no SDK
				// edit-tracker fallback exists for the uncommitted slot.
				this._setChangesetFolderFailures(session, uncommittedUri, []);
				this._stateManager.dispatchServerAction(uncommittedUri, {
					type: ActionType.ChangesetStatusChanged,
					status: ChangesetStatus.Error,
					error: { errorType: 'computeFailed', message: 'Failed to compute uncommitted diff from git.' },
				});
				outcome = 'gitUnavailable';
				return uncommittedUri;
			}

			this._publishChangesetDiffs(session, uncommittedUri, result.diffs);
			this._setChangesetFolderFailures(session, uncommittedUri, result.failures);
			fileCount = result.diffs.length;
			outcome = 'computed';
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to compute uncommitted diffs for ${session}`, err);
			this._stateManager.dispatchServerAction(uncommittedUri, {
				type: ActionType.ChangesetStatusChanged,
				status: ChangesetStatus.Error,
				error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
			});
			outcome = 'error';
		} finally {
			if (provider !== undefined) {
				reportAgentHostStaticChangesetComputed(this._telemetryService, provider, session, turnId, {
					kind: 'uncommitted',
					outcome,
					durationMs: stopWatch.elapsed(),
					isMultiRoot: isMultiRootSession(workingDirectories),
					folderCount: workingDirectories?.length ?? 0,
					...(outcome === 'computed' && fileCount !== undefined ? { fileCount } : {}),
				}, clientContext);
			}
		}

		return uncommittedUri;
	}

	/**
	 * The folders whose uncommitted changes an owner of several folders lists (a project, a session created in several
	 * folders, one a chat added a folder to, or an editor window multi-root session): every folder of the owner, at most
	 * {@link MAX_UNCOMMITTED_FOLDERS}. `undefined` for an owner of one folder, which lists that folder's.
	 */
	private _getMultiFolderUncommittedDirectories(owner: ProtocolURI): readonly URI[] | undefined {
		const workingDirectories = this._getEffectiveWorkingDirectories(owner);
		const directories = (workingDirectories ?? []).map(directory => this._parseUncommittedDirectory(directory)).filter(isDefined).slice(0, MAX_UNCOMMITTED_FOLDERS);
		// A folder with repositories found inside it lists each of them, as several folders do
		return directories.length > 1 || (directories.length && this._getDiscoveredRepositoryRoots(owner, workingDirectories).length) ? directories : undefined;
	}

	/**
	 * The repositories the Git state service found inside the owner's folders, other than the folders' own (see
	 * `vscode.sessionRepositories`). Empty when no folder has repositories in its immediate subfolders.
	 */
	private _getDiscoveredRepositoryRoots(owner: ProtocolURI, workingDirectories: readonly string[] | undefined): URI[] {
		return readNestedRepositoryRoots(this._stateManager.getSessionState(this._containingSessionUri(owner))?._meta, workingDirectories);
	}

	/**
	 * Each repository's uncommitted changes. A repository that fails is reported as failed folders and its changes are
	 * left out; only when every repository fails is nothing published.
	 */
	private async _computeMultiFolderUncommittedDiffs(session: ProtocolURI, directories: readonly URI[]): Promise<{ readonly diffs: readonly ISessionFileDiff[]; readonly failures: readonly IChangesetFolderFailure[] } | undefined> {
		const { repositories: gitRepositories, unresolved } = await this._resolveBranchRepositories(session, directories.map(directory => directory.toString()));
		if (!gitRepositories.length) {
			return undefined;
		}
		const limiter = new Limiter<{ readonly diffs?: readonly ISessionFileDiff[]; readonly failure?: IFailedRepository }>(MAX_DIFF_REPOSITORY_CONCURRENCY);
		const perRepo = await Promise.all(gitRepositories.map(root => limiter.queue(async () => {
			try {
				const diffs = await this._gitService.computeSessionFileDiffs(root, { sessionUri: session });
				return diffs ? { diffs } : { failure: { root, error: undefined } };
			} catch (error) {
				this._logService.warn(`[AgentHostChangesetService] Uncommitted git diff computation failed for ${session} in ${root.toString()}`, error);
				return { failure: { root, error } };
			}
		}))).finally(() => limiter.dispose());
		const failedRepositories = perRepo.map(result => result.failure).filter(isDefined);
		if (failedRepositories.length === gitRepositories.length) {
			return undefined;
		}
		return {
			diffs: dedupeSessionFileDiffs(perRepo.map(result => result.diffs).filter(isDefined)),
			failures: this._toFolderFailures(directories, [...unresolved, ...failedRepositories]),
		};
	}

	private async _computeUncommittedDiffs(session: ProtocolURI): Promise<{ readonly diffs: readonly ISessionFileDiff[]; readonly failures: readonly IChangesetFolderFailure[] } | undefined> {
		const folders = this._getMultiFolderUncommittedDirectories(session);
		if (folders) {
			return this._computeMultiFolderUncommittedDiffs(session, folders);
		}
		const workingDirectoryUri = this._parseUncommittedDirectory(this._getEffectiveWorkingDirectories(session)?.[0]);
		if (!workingDirectoryUri) {
			return undefined;
		}

		const diffs = await this._gitService.computeSessionFileDiffs(workingDirectoryUri, {
			sessionUri: session,
		});
		return diffs && { diffs, failures: [] };
	}

	/**
	 * For a turn changeset, matches the turn changesets of the same owner that are older than it, by the owner's turn
	 * order, and those of turns the owner no longer has. `'notLatest'` for a turn that is not the owner's latest, such as
	 * an older or paged-out turn computed later, or one an edit and resend dropped: it records nothing. A turn outside the
	 * loaded window of an owner whose older turns are paged out is older than every listed one. Without the owner's
	 * state, the turn is its latest.
	 */
	private _olderTurnChangesets(changeset: ProtocolURI): ((key: string) => boolean) | 'notLatest' | undefined {
		const turn = parseTurnChangesetUri(changeset);
		if (!turn) {
			return undefined;
		}
		const chatState = isAhpChatChannel(turn.chatUri) ? this._stateManager.getChatState(turn.chatUri) : undefined;
		const sessionState = chatState ? undefined : this._stateManager.getSessionState(turn.chatUri);
		const state = chatState ?? sessionState;
		// The default chat's turns are its session's
		const turnsNextCursor = chatState ? chatState.turnsNextCursor : sessionState?.defaultChat ? this._stateManager.getChatState(sessionState.defaultChat)?.turnsNextCursor : undefined;
		const order = [...(state?.turns ?? []).map(candidate => candidate.id), ...(state?.activeTurn ? [state.activeTurn.id] : [])];
		const position = (turnId: string) => {
			const index = order.indexOf(turnId);
			return index < 0 ? undefined : index;
		};
		const written = position(turn.turnId) ?? (!state ? Number.POSITIVE_INFINITY : turnsNextCursor !== undefined ? Number.NEGATIVE_INFINITY : undefined);
		// Only the owner's latest turn records its failures, whatever order the turns are computed in
		if (written === undefined || written < order.length - 1) {
			return 'notLatest';
		}
		return key => {
			const other = key === changeset ? undefined : parseTurnChangesetUri(key);
			return other?.chatUri === turn.chatUri && (position(other.turnId) ?? Number.NEGATIVE_INFINITY) < written;
		};
	}

	/**
	 * Records the folders whose changes `changeset` could not compute, in its session's metadata; none clears them. Only
	 * the latest turn of an owner keeps its failures: a turn's record replaces those of older turns, not of newer ones.
	 * The record changes only when a folder or its reason does, not with the error's own text, which can vary from one
	 * try to the next.
	 */
	private _setChangesetFolderFailures(owner: ProtocolURI, changeset: ProtocolURI, failures: readonly IChangesetFolderFailure[]): void {
		const session = this._containingSessionUri(owner);
		const meta = this._stateManager.getSessionState(session)?._meta;
		if (!this._stateManager.getSessionState(session)) {
			return;
		}
		const replaces = this._olderTurnChangesets(changeset);
		if (replaces === 'notLatest') {
			return;
		}
		const recorded = readChangesetFolderFailures(meta);
		const identity = (entries: readonly IChangesetFolderFailure[] | undefined) => (entries ?? []).map(({ folder, message }) => ({ folder, message }));
		if (objectEquals(identity(recorded[changeset]), identity(failures)) && !Object.keys(recorded).some(key => replaces?.(key))) {
			return;
		}
		this._stateManager.setSessionMeta(session, withChangesetFolderFailures(meta, changeset, failures, replaces));
	}

	private async _computeTurnDiffs(session: ProtocolURI, db: ISessionDatabase, turnId: string, strategy: 'auto' | 'fileEditTracker'): Promise<ITurnDiffResult> {
		if (this._isVirtualWorkspace(session)) {
			return { diffs: [], outcome: 'computed' };
		}

		const trackedSource = this._openTrackedTurnSource(session, db, turnId);
		// Multi-folder sessions aggregate every folder's changes; single- and
		// zero-folder sessions keep the existing single-repo behavior exactly.
		try {
			if (!trackedSource.owner) {
				if (strategy !== 'auto') {
					throw new Error(localize('ambiguousTurnDiff', "Cannot compute turn changes because the turn belongs to more than one chat."));
				}
				return { diffs: [], outcome: 'computed' };
			}
			const pendingEdits = this._waitForTurnEdits(trackedSource.owner, turnId);
			if (pendingEdits) {
				await pendingEdits;
			}
			if (strategy === 'fileEditTracker') {
				const folderScope = this._getTrackedEditFolderScope(trackedSource.owner, this._configurationService.getEffectiveWorkingDirectories(trackedSource.owner));
				return { diffs: await computeTurnDiffs(trackedSource.storage, trackedSource.db, this._diffComputeService, turnId, folderScope), outcome: 'computed' };
			}
			return await this._computeTurnDiffsUsingGit(trackedSource.owner, turnId, { strategy, trackedSession: trackedSource.owner, trackedStorage: trackedSource.storage, db: trackedSource.db });
		} finally {
			trackedSource.dispose();
		}
	}

	/** Returns a native persistence barrier without introducing a wait for providers that do not need one. */
	private _waitForTurnEdits(owner: ProtocolURI, turnId: string): Promise<void> | undefined {
		const session = this._containingSessionUri(owner);
		const chat = this._chatOwnership.getChatOwner(owner) !== undefined ? owner : this._chatOwnership.getDefaultChat(session);
		// The chat's own agent writes its edits.
		return chat ? this._providerService.getProviderForChat(session, chat)?.waitForTurnEdits?.(URI.parse(chat), turnId) : undefined;
	}

	private async _computeTurnDiffsUsingGit(session: ProtocolURI, turnId: string, source: GitTurnDiffSource): Promise<ITurnDiffResult> {
		if (this._isVirtualWorkspace(session)) {
			return { diffs: [], outcome: 'computed' };
		}

		const workingDirectories = this._configurationService.getEffectiveWorkingDirectories(session);
		// Each repository on its own, also of one folder with repositories found inside it
		if (this._hasMultipleRepositories(session, workingDirectories)) {
			return this._computeMultiFolderTurnDiffs(session, turnId, workingDirectories!, source);
		}
		const diffs = await this._computeSingleFolderTurnDiffs(session, turnId, source);
		return { diffs, outcome: 'computed' };
	}

	/**
	 * The single-folder per-turn diff: prefer the checkpoint-ref git diff of the
	 * primary working directory, else fall back to the SDK-tracked aggregator.
	 *
	 * Every path that can return an empty list is logged — an empty per-turn
	 * changeset is otherwise indistinguishable from a turn that changed nothing.
	 */
	private async _computeSingleFolderTurnDiffs(session: ProtocolURI, turnId: string, source: GitTurnDiffSource): Promise<readonly ISessionFileDiff[]> {
		const workingDir = await this._resolveWorkingDirectory(session);
		const pair = await this._checkpointService.getTurnCheckpointPair(URI.parse(this._containingSessionUri(session)), this._checkpointChat(session), turnId, workingDir);
		if (pair && pair.parent !== pair.current) {
			if (workingDir) {
				const fromRefDiffs = await this._gitService.computeFileDiffsBetweenRefs(workingDir, {
					sessionUri: session,
					fromRef: pair.parent,
					toRef: pair.current,
				});
				if (fromRefDiffs) {
					return fromRefDiffs;
				}
				if (source.strategy === 'git') {
					throw new Error(localize('turnGitDiffUnavailable', "Git diff is unavailable for the requested turn."));
				}
				this._logService.warn(`[AgentHostChangesetService] Turn ${session}/${turnId}: git diff ${pair.parent}..${pair.current} produced no result; falling back to tracked file edits, which cannot see terminal-tool edits`);
			} else {
				if (source.strategy === 'git') {
					throw new Error(localize('turnGitDiffWorkingDirectoryUnavailable', "No working directory is available to compute turn changes using Git."));
				}
				this._logService.warn(`[AgentHostChangesetService] Turn ${session}/${turnId}: no working directory resolved; falling back to tracked file edits, which cannot see terminal-tool edits`);
			}
		} else if (pair) {
			// A no-op turn checkpoint reuses the parent ref (so per-turn
			// diff is empty by construction) — short-circuit to an empty
			// list instead of asking git for the (empty) diff.
			this._logService.debug(`[AgentHostChangesetService] Turn ${session}/${turnId}: end-of-turn tree matches the turn-start tree (${pair.current}); reporting no changes`);
			return [];
		} else {
			if (source.strategy === 'git') {
				throw new Error(localize('turnGitDiffCheckpointsUnavailable', "No checkpoint pair is available to compute turn changes using Git."));
			}
			// Expected for a non-git folder; otherwise checkpoint capture failed.
			this._logService.debug(`[AgentHostChangesetService] Turn ${session}/${turnId}: no checkpoint pair; falling back to tracked file edits, which cannot see terminal-tool edits`);
		}
		// Fallback: SDK-tracked file_edits aggregator, scoped to the owning chat's working directories.
		const folderScope = this._getTrackedEditFolderScope(source.trackedSession, this._configurationService.getEffectiveWorkingDirectories(source.trackedSession));
		return computeTurnDiffs(source.trackedStorage, source.db, this._diffComputeService, turnId, folderScope);
	}

	/**
	 * The chat (or session) a turn's tracked edits belong to, and the database
	 * holding them (its recorded storage). `owner` is undefined when the turn
	 * id is ambiguous.
	 */
	private _openTrackedTurnSource(session: ProtocolURI, defaultDatabase: ISessionDatabase, turnId: string): { readonly owner: ProtocolURI | undefined; readonly storage: ProtocolURI; readonly db: ISessionDatabase; dispose(): void } {
		if (isAhpChatChannel(session)) {
			const storage = this._getTrackedDatabaseUri(session);
			// The default chat's turns are the session's: its identity for folders and checkpoints is the session.
			return { owner: this._chatOwnership.isRegisteredDefaultChat(session) ? this._containingSessionUri(session) : session, storage, db: defaultDatabase, dispose: () => { } };
		}
		const sessionState = this._stateManager.getSessionState(session);
		if (!sessionState) {
			return { owner: session, storage: this._getTrackedDatabaseUri(session), db: defaultDatabase, dispose: () => { } };
		}

		const owningResources: ProtocolURI[] = [];
		if (sessionState.activeTurn?.id === turnId || (sessionState.turns ?? []).some(turn => turn.id === turnId)) {
			owningResources.push(session);
		}
		for (const chat of sessionState.chats ?? []) {
			if (this._chatOwnership.isDefaultChat(session, chat.resource)) {
				continue;
			}
			const chatState = this._stateManager.getChatState(chat.resource);
			if (chatState?.activeTurn?.id === turnId || chatState?.turns.some(turn => turn.id === turnId)) {
				owningResources.push(chat.resource);
			}
		}

		if (owningResources.length > 1) {
			this._logService.warn(`[AgentHostChangesetService] Turn id ${turnId} is shared by multiple chats in ${session}; skipping ambiguous tracked-file fallback`);
			return { owner: undefined, storage: session, db: defaultDatabase, dispose: () => { } };
		}
		if (owningResources.length === 0 || owningResources[0] === session) {
			return { owner: session, storage: this._getTrackedDatabaseUri(session), db: defaultDatabase, dispose: () => { } };
		}

		const chat = owningResources[0];
		const storage = this._getTrackedDatabaseUri(chat);
		const chatDatabase = this._sessionDataService.openDatabase(URI.parse(storage));
		return { owner: chat, storage, db: chatDatabase.object, dispose: () => chatDatabase.dispose() };
	}

	/**
	 * The multi-folder per-turn diff: diff each unique git repository once (in
	 * parallel) from its checkpoint pair and add the tracked edits scoped to
	 * the non-git folders. Per-folder failures are logged and skipped so one
	 * folder never fails the whole turn changeset.
	 */
	private async _computeMultiFolderTurnDiffs(session: ProtocolURI, turnId: string, workingDirectories: readonly string[], source: GitTurnDiffSource): Promise<ITurnDiffResult> {
		const sessionUri = URI.parse(this._containingSessionUri(session));
		const workingDirectoryUris = source.strategy === 'git' ? workingDirectories.map(directory => URI.parse(directory)) : this._parseWorkingDirectoryUris(session, workingDirectories);

		let gitRepositories: readonly URI[];
		let nonGitDirectories: readonly URI[];
		try {
			// Isolate per-root failures: a directory whose repository-root
			// lookup fails is treated as a non-git folder and routed through the
			// DB-tracked fallback below, so one repo's git failure never drops
			// the whole turn changeset.
			({ gitRepositories, nonGitDirectories } = await resolveSessionRepositories(workingDirectoryUris, this._gitService, source.strategy === 'git' ? undefined : (directory, err) => {
				this._logService.error(`[AgentHostChangesetService] Failed to resolve repository root for ${directory.toString()} in multi-folder turn ${session}/${turnId}; treating it as a non-git folder.`, err);
			}));
		} catch (err) {
			if (source.strategy === 'git') {
				throw err;
			}
			this._logService.error(`[AgentHostChangesetService] Failed to resolve repositories for multi-folder turn ${session}/${turnId}`, err);
			return { diffs: [], outcome: 'resolveFailed' };
		}
		if (source.strategy === 'git' && nonGitDirectories.length > 0) {
			throw new Error(localize('turnGitDiffNonGitFolders', "Cannot compute all turn changes using Git because the session includes non-Git folders."));
		}
		// The repositories found inside the folders too. Turn checkpoints are captured only for the folders' own
		// repositories, so a found one's turn changes come from the edits the agent's tools recorded, as for a non-Git
		// folder: edits made otherwise, such as in a terminal, are not seen there. A Git-only computation leaves them out.
		if (source.strategy !== 'git') {
			const discovered = this._getDiscoveredRepositoryRoots(session, workingDirectories)
				.filter(root => !gitRepositories.some(repository => this._isEqualOrInside(repository, root) && this._isEqualOrInside(root, repository)))
				.slice(0, MAX_UNCOMMITTED_FOLDERS);
			nonGitDirectories = [...nonGitDirectories, ...discovered];
		}

		// Diff every resolved repository, but bound how many per-repo git diffs
		// run at once so a many-repository session cannot spawn an unbounded
		// number of git processes (see MAX_DIFF_REPOSITORY_CONCURRENCY).
		const limiter = new Limiter<IRepositoryTurnDiffs>(MAX_DIFF_REPOSITORY_CONCURRENCY);
		const [perRepoDiffs, nonGitDiffs] = await Promise.all([
			Promises.settled(gitRepositories.map(repoRoot => limiter.queue(() => this._computeRepoTurnDiffs(session, sessionUri, turnId, repoRoot, source)))),
			source.strategy === 'git' ? [] : this._computeNonGitTurnDiffsFromTrackedEdits(session, source.trackedStorage, source.db, turnId, nonGitDirectories),
		]).finally(() => limiter.dispose());

		// Merge every source, keeping the first occurrence of each file. The git
		// sources are passed ahead of the non-git source so a git diff wins over
		// a DB-tracked edit for the same file, and files are compared with the
		// agent host's path-case bias (see `dedupeSessionFileDiffs`).
		const diffs = dedupeSessionFileDiffs([...perRepoDiffs.map(r => r.diffs), nonGitDiffs]);
		const failedRepositories = perRepoDiffs.map(r => r.failure).filter(isDefined);
		// Every folder failing is a failed changeset, not an empty one
		if (failedRepositories.length && failedRepositories.length === gitRepositories.length && !nonGitDirectories.length) {
			throw failedRepositories[0].error instanceof Error ? failedRepositories[0].error : new Error(localize('turnChangesAllFoldersFailed', "The changes of the turn could not be computed in any folder."));
		}
		return {
			diffs,
			failures: this._toFolderFailures(workingDirectoryUris, failedRepositories),
			outcome: 'computed',
			multiRoot: {
				uniqueGitFolderCount: gitRepositories.length,
				nonGitFolderCount: nonGitDirectories.length,
				trackedEditFallbackFolderCount: perRepoDiffs.filter(r => r.usedFallback).length,
			},
		};
	}

	/**
	 * Computes one git repository's per-turn diff from its checkpoint pair.
	 * When the git diff is unavailable (missing checkpoint pair, `undefined`
	 * diff, or an error), that repository falls back to its tracked edits so
	 * one repo's git failure never drops the folder — mirroring the
	 * single-folder path's edit-tracker fallback. `usedFallback` reports whether
	 * that fallback was taken. Missing checkpoints are expected for older turns;
	 * actual git failures are logged as errors.
	 */
	private async _computeRepoTurnDiffs(session: ProtocolURI, sessionUri: URI, turnId: string, repoRoot: URI, source: GitTurnDiffSource): Promise<IRepositoryTurnDiffs> {
		try {
			const pair = await this._checkpointService.getTurnCheckpointPair(sessionUri, this._checkpointChat(session), turnId, repoRoot);
			if (!pair) {
				if (source.strategy === 'git') {
					throw new Error(localize('turnGitDiffRepositoryCheckpointsUnavailable', "No checkpoint pair is available to compute turn changes in '{0}' using Git.", repoRoot.fsPath));
				}
				this._logService.trace(`[AgentHostChangesetService] No checkpoint pair for multi-folder turn ${session}/${turnId} in repository ${repoRoot.toString()}; falling back to tracked edits for that repository.`);
				return this._computeRepoTurnDiffsFromTrackedEdits(session, source.trackedStorage, source.db, turnId, repoRoot);
			}
			if (pair.parent === pair.current) {
				// A no-op turn checkpoint reuses the parent ref — the diff is
				// empty by construction, so skip the (empty) git call. This is
				// a legitimate empty result, not a failure, so no tracked-edit fallback.
				return { diffs: [], usedFallback: false };
			}
			const diffs = await this._gitService.computeFileDiffsBetweenRefs(repoRoot, {
				sessionUri: session,
				fromRef: pair.parent,
				toRef: pair.current,
			});
			if (!diffs) {
				if (source.strategy === 'git') {
					throw new Error(localize('turnGitDiffRepositoryUnavailable', "Git diff is unavailable for the requested turn in '{0}'.", repoRoot.fsPath));
				}
				this._logService.error(`[AgentHostChangesetService] Git turn diff unavailable for multi-folder turn ${session}/${turnId} in repository ${repoRoot.toString()}; falling back to tracked edits for that repository.`);
				return this._computeRepoTurnDiffsFromTrackedEdits(session, source.trackedStorage, source.db, turnId, repoRoot);
			}
			return { diffs, usedFallback: false };
		} catch (err) {
			if (source.strategy === 'git') {
				throw err;
			}
			this._logService.error(`[AgentHostChangesetService] Failed to compute git turn diff for multi-folder turn ${session}/${turnId} in repository ${repoRoot.toString()}; falling back to tracked edits for that repository.`, err);
			return this._computeRepoTurnDiffsFromTrackedEdits(session, source.trackedStorage, source.db, turnId, repoRoot);
		}
	}

	/**
	 * Computes one git repository's per-turn diff from the **edit tracker's
	 * recorded file edits** (the session DB `file_edits` table written by
	 * `FileEditTracker`), scoped to that repo root — NOT from git.
	 *
	 * Used as the per-repo fallback when the repository's git turn diff is
	 * unavailable (missing checkpoint pair, `undefined` diff, or an error).
	 * Unlike the git path, this only sees changes the agent made through tracked
	 * edits. Scoping to the repo root keeps the git/non-git partition intact.
	 * Logs and returns an empty list if the fallback itself fails, so the folder
	 * contributes nothing rather than failing the whole turn.
	 */
	private async _computeRepoTurnDiffsFromTrackedEdits(session: ProtocolURI, trackedStorage: ProtocolURI, db: ISessionDatabase, turnId: string, repoRoot: URI): Promise<IRepositoryTurnDiffs> {
		try {
			return { diffs: await computeTurnDiffs(trackedStorage, db, this._diffComputeService, turnId, [repoRoot]), usedFallback: true };
		} catch (err) {
			this._logService.error(`[AgentHostChangesetService] Tracked-edit fallback turn diff failed for multi-folder turn ${session}/${turnId} in repository ${repoRoot.toString()}`, err);
			return { diffs: [], usedFallback: true, failure: { root: repoRoot, error: err } };
		}
	}

	/**
	 * Computes the session's non-git folders' per-turn diff from the **edit
	 * tracker's recorded file edits** (the session DB `file_edits` table written
	 * by `FileEditTracker`), scoped to those folder roots. Non-git folders have
	 * no git to diff, so tracked edits are their only source (not a fallback).
	 *
	 * Scoping to the non-git roots keeps the git/non-git partition intact, so
	 * git-folder edits (already covered by their git diff) are not
	 * double-counted. Returns an empty list when there are no non-git folders,
	 * and logs and returns an empty list on failure, so this never fails the
	 * whole turn.
	 */
	private async _computeNonGitTurnDiffsFromTrackedEdits(session: ProtocolURI, trackedStorage: ProtocolURI, db: ISessionDatabase, turnId: string, nonGitDirectories: readonly URI[]): Promise<readonly ISessionFileDiff[]> {
		if (nonGitDirectories.length === 0) {
			return [];
		}
		try {
			return await computeTurnDiffs(trackedStorage, db, this._diffComputeService, turnId, nonGitDirectories);
		} catch (err) {
			this._logService.error(`[AgentHostChangesetService] Failed to compute non-git tracked-edit turn diff for multi-folder turn ${session}/${turnId}`, err);
			return [];
		}
	}

	/**
	 * Parses a session's working-directory strings into URIs, logging and
	 * skipping any that fail to parse so a malformed entry never fails the turn.
	 */
	private _parseWorkingDirectoryUris(session: ProtocolURI, workingDirectories: readonly string[]): URI[] {
		const uris: URI[] = [];
		for (const workingDirectory of workingDirectories) {
			try {
				uris.push(URI.parse(workingDirectory));
			} catch (err) {
				this._logService.warn(`[AgentHostChangesetService] Skipping unparseable working directory '${workingDirectory}' for session ${session}`, err);
			}
		}
		return uris;
	}

	private _isVirtualWorkspace(owner: ProtocolURI): boolean {
		const directory = this._getEffectiveWorkingDirectories(owner)?.[0];
		return directory !== undefined && URI.parse(directory).scheme !== Schemas.file;
	}

	/** Virtual workspaces have no disk-backed changes, so their advertised changesets settle as empty rather than stay computing. */
	private _publishEmptyChangeset(session: ProtocolURI, changesetUri: ProtocolURI): ProtocolURI {
		const uri = this._stateManager.registerChangeset(changesetUri);
		this._publishChangesetDiffs(session, uri, []);
		return uri;
	}

	/**
	 * Returns the roots that `owner`'s tracked file edits are scoped to. The
	 * edit tracker records every file the agent edits, including files outside
	 * the session workspace (e.g. in the agent's session-state folder), which
	 * must not be reported as session changes.
	 *
	 * Returns `undefined` — leaving tracked edits unscoped — only for a
	 * workspace-less owner. A chat that explicitly sets an empty
	 * `workingDirectories` has no working-directory access, so it gets an empty
	 * scope that excludes every tracked edit.
	 */
	private _getTrackedEditFolderScope(owner: ProtocolURI, workingDirectories: readonly string[] | undefined): readonly URI[] | undefined {
		if (!workingDirectories?.length && !this._hasChatWorkingDirectoriesOverride(owner)) {
			return undefined;
		}
		return this._parseWorkingDirectoryUris(owner, workingDirectories ?? []).filter(directory => directory.scheme === Schemas.file);
	}

	/**
	 * Whether the chat backing `owner` sets its own `workingDirectories`, which
	 * takes precedence over the session's even when empty.
	 */
	private _hasChatWorkingDirectoriesOverride(owner: ProtocolURI): boolean {
		const chat = isAhpChatChannel(owner) ? owner : this._chatOwnership.getDefaultChat(owner);
		return chat !== undefined && this._stateManager.getChatState(chat)?.workingDirectories !== undefined;
	}

	/** Computes a complete session delta across repositories and tracked-only folders. */
	private async _computeMultiFolderSessionDiffs(session: ProtocolURI, db: ISessionDatabase, workingDirectories: readonly string[], strategy: 'auto' | 'git'): Promise<{ readonly diffs: readonly ISessionFileDiff[]; readonly usedFallback: boolean }> {
		const { gitRepositories, nonGitDirectories } = await resolveSessionRepositories(workingDirectories.map(directory => URI.parse(directory)), this._gitService);
		const latestTurnIds = this._latestTurnIdsAcrossChats(session);
		const perRepoDiffs = await this._computeRepositoryCheckpointDiffs(session, gitRepositories, latestTurnIds);
		const trackedRoots = [...nonGitDirectories, ...gitRepositories.filter((_, index) => perRepoDiffs[index] === undefined)];
		if (strategy === 'git' && trackedRoots.length > 0) {
			throw new Error(localize('sessionGitDiffUnavailable', "Git diff is unavailable for the session changeset."));
		}
		let trackedDiffs: readonly ISessionFileDiff[] = [];
		if (trackedRoots.length > 0) {
			const peerSources = isAhpChatChannel(session) ? [] : this._openPeerChatSources(session, true);
			try {
				trackedDiffs = await computeUnionedDiffs([
					{ sessionUri: session, db },
					...peerSources.map(peer => ({ sessionUri: peer.sessionUri, db: peer.ref.object })),
				], this._diffComputeService, trackedRoots);
			} finally {
				for (const peer of peerSources) {
					peer.ref.dispose();
				}
			}
		}

		// A non-Git parent folder may contain a repository already covered by checkpoints.
		const checkpointRoots = gitRepositories.filter((_, index) => perRepoDiffs[index] !== undefined);
		trackedDiffs = trackedDiffs.filter(diff => {
			const uri = diff.after?.uri ?? diff.before?.uri;
			return uri !== undefined && !checkpointRoots.some(root => extUriBiasedIgnorePathCase.isEqualOrParent(URI.parse(uri), root));
		});
		const gitDiffs = perRepoDiffs.filter((diffs): diffs is readonly ISessionFileDiff[] => diffs !== undefined);
		return { diffs: dedupeSessionFileDiffs([...gitDiffs, trackedDiffs]), usedFallback: trackedRoots.length > 0 };
	}

	private async _computeRepositoryCheckpointDiffs(session: ProtocolURI, gitRepositories: readonly URI[], latestTurnIds: readonly ILatestChatTurn[]): Promise<readonly (readonly ISessionFileDiff[] | undefined)[]> {
		const limiter = new Limiter<readonly ISessionFileDiff[] | undefined>(MAX_DIFF_REPOSITORY_CONCURRENCY);
		return Promises.settled(gitRepositories.map(repoRoot =>
			limiter.queue(() => this._computeSessionCheckpointDiffs(session, repoRoot, latestTurnIds))
		)).finally(() => limiter.dispose());
	}

	private async _computeBranchDiffs(session: ProtocolURI, workingDirectory: string | undefined, repositoryFingerprints?: ReadonlyMap<string, IRepositoryFingerprint>): Promise<BranchDiffResult> {
		if (!workingDirectory) {
			return { kind: 'nonGit' };
		}

		let workingDirectoryUri: URI;
		try {
			workingDirectoryUri = URI.parse(workingDirectory);
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to parse branch changeset working directory for ${session}`, err);
			return { kind: 'failed' };
		}

		try {
			const baseBranch = await this._resolveBranchBaseBranch(session);
			const recorded = repositoryFingerprints?.size === 1 ? repositoryFingerprints.get(workingDirectoryUri.toString()) : undefined;
			const fingerprint = recorded && recorded.baseBranch === baseBranch ? recorded.fingerprint : undefined;
			const diffs = await this._gitService.computeSessionFileDiffs(workingDirectoryUri, { sessionUri: session, baseBranch, fingerprint });
			if (diffs) {
				// The fingerprint was taken for exactly this repository and base, or it does not describe this result (such as
				// repositories found inside the folder that are gone since)
				const planMatches = !repositoryFingerprints || (repositoryFingerprints.size === 1 && !!recorded && recorded.baseBranch === baseBranch);
				return { kind: 'ready', diffs, fingerprintOutdated: !planMatches };
			}
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Branch git diff computation failed for ${session} in ${workingDirectory}`, err);
		}

		try {
			return await this._gitService.getRepositoryRoot(workingDirectoryUri)
				? { kind: 'failed' }
				: { kind: 'nonGit' };
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to resolve the repository for branch changeset ${session} in ${workingDirectory}`, err);
			return { kind: 'failed' };
		}
	}

	/**
	 * The base branch the diff of one repository of an owner's changeset is taken against: `ownerBaseBranch` for the
	 * repository of the owner's first folder, and for any other repository (a repository found inside a folder, or the
	 * repository of another folder) the base branch recorded in its own Git state. Another repository without a recorded
	 * base branch has none, so its diff starts at `HEAD` rather than at a ref of the first folder's base branch name that
	 * may exist in an unrelated repository.
	 */
	private _getRepositoryBaseBranch(owner: ProtocolURI, workingDirectories: readonly string[], discovered: readonly URI[], repoRoot: URI, ownerBaseBranch: string | undefined): string | undefined {
		const meta = this._stateManager.getSessionState(this._containingSessionUri(owner))?._meta;
		if (discovered.some(root => this._isEqualOrInside(root, repoRoot) && this._isEqualOrInside(repoRoot, root))) {
			return getDiffBaseBranch(readFolderScopeGitState(meta, getWorkingDirectoryScopeId([repoRoot.toString()])));
		}
		const [first, ...others] = workingDirectories;
		if (first === undefined || this._isEqualOrInside(URI.parse(first), repoRoot)) {
			return ownerBaseBranch;
		}
		const folder = others.find(candidate => this._isEqualOrInside(URI.parse(candidate), repoRoot));
		return folder === undefined ? undefined : getDiffBaseBranch(readFolderScopeGitState(meta, getWorkingDirectoryScopeId([folder])));
	}

	/**
	 * The repositories of a Branch changeset of several folders, or of one folder with repositories found inside it: the
	 * folders' repositories and the found ones, at most {@link MAX_UNCOMMITTED_FOLDERS}. Both the changeset and its
	 * fingerprint use this, so a change to any repository or to its base branch changes the fingerprint.
	 */
	private async _resolveBranchRepositories(owner: ProtocolURI, workingDirectories: readonly string[]): Promise<{ readonly repositories: URI[]; readonly discovered: URI[]; readonly unresolved: IFailedRepository[] }> {
		const discovered = this._getDiscoveredRepositoryRoots(owner, workingDirectories);
		// A folder whose repository cannot be looked up is reported as failed; the others are still listed
		const unresolved: IFailedRepository[] = [];
		const resolved = await resolveSessionRepositories(workingDirectories.slice(0, MAX_UNCOMMITTED_FOLDERS).map(directory => URI.parse(directory)), this._gitService, (directory, error) => {
			this._logService.warn(`[AgentHostChangesetService] Failed to resolve the repository of ${directory.toString()} for ${owner}`, error);
			unresolved.push({ root: directory, error });
		});
		return { repositories: this._withDiscoveredRepositories(resolved.gitRepositories, discovered, MAX_UNCOMMITTED_FOLDERS), discovered, unresolved };
	}

	/**
	 * Whether `child` is `parent` or inside it. A URI's string form lower-cases a Windows drive letter, so a repository root
	 * Git reports as `C:` and a folder sent as `c:` compare equal on every platform.
	 */
	private _isEqualOrInside(child: URI, parent: URI): boolean {
		return extUriBiasedIgnorePathCase.isEqualOrParent(URI.parse(child.toString()), URI.parse(parent.toString()));
	}

	/** The working directories in each failed repository, with a reason for the user. */
	private _toFolderFailures(workingDirectories: readonly URI[], failedRepositories: readonly IFailedRepository[]): IChangesetFolderFailure[] {
		const failures: IChangesetFolderFailure[] = [];
		const toFailure = (folder: URI, failed: IFailedRepository): IChangesetFolderFailure => {
			const detail = failed.error === undefined ? undefined : toErrorMessage(failed.error);
			return {
				folder: folder.toString(),
				message: localize('folderChangesFailed', "The changes of this folder could not be computed."),
				...(detail ? { detail } : {}),
			};
		};
		for (const workingDirectory of workingDirectories) {
			const failed = failedRepositories.find(repository => this._isEqualOrInside(workingDirectory, repository.root));
			if (failed) {
				failures.push(toFailure(workingDirectory, failed));
			}
		}
		// A repository found inside a folder is reported by its own root
		for (const failed of failedRepositories) {
			if (!workingDirectories.some(workingDirectory => this._isEqualOrInside(workingDirectory, failed.root))) {
				failures.push(toFailure(failed.root, failed));
			}
		}
		return failures;
	}

	/** `roots` followed by the `discovered` roots it does not have yet, at most `limit`. */
	private _withDiscoveredRepositories(roots: readonly URI[], discovered: readonly URI[], limit: number): URI[] {
		const result = [...roots];
		for (const root of discovered) {
			if (!result.some(candidate => this._isEqualOrInside(candidate, root) && this._isEqualOrInside(root, candidate))) {
				result.push(root);
			}
		}
		return result.slice(0, limit);
	}

	/** Whether the changesets of `owner` list each repository: an owner of several folders, or of one with repositories found inside it. */
	private _hasMultipleRepositories(owner: ProtocolURI, workingDirectories: readonly string[] | undefined): boolean {
		return isMultiRootSession(workingDirectories) || this._getDiscoveredRepositoryRoots(owner, workingDirectories).length > 0;
	}

	private async _computeMultiFolderBranchDiffs(session: ProtocolURI, workingDirectories: readonly string[], repositoryFingerprints?: ReadonlyMap<string, IRepositoryFingerprint>): Promise<BranchDiffResult> {
		let gitRepositories: URI[];
		let discovered: URI[];
		let unresolved: IFailedRepository[];
		try {
			({ repositories: gitRepositories, discovered, unresolved } = await this._resolveBranchRepositories(session, workingDirectories));
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to resolve repositories for branch changeset ${session}`, err);
			return { kind: 'failed' };
		}
		if (!gitRepositories.length) {
			return { kind: 'nonGit' };
		}

		let baseBranch: string | undefined;
		try {
			baseBranch = await this._resolveBranchBaseBranch(session);
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to resolve the base branch for branch changeset ${session}`, err);
			return { kind: 'failed' };
		}
		const limiter = new Limiter<{ readonly diffs?: readonly ISessionFileDiff[]; readonly failure?: IFailedRepository }>(MAX_DIFF_REPOSITORY_CONCURRENCY);
		// The plan the fingerprint was taken for no longer matches: its repositories or their bases changed in between
		let fingerprintOutdated = !!repositoryFingerprints && (repositoryFingerprints.size !== gitRepositories.length || gitRepositories.some(root => !repositoryFingerprints.has(root.toString())));
		const previousDiffs = this._branchRepositoryDiffs.get(session);
		const forcedRefreshes = this._branchForcedRefreshes.get(session);
		const computedDiffs = new Map<string, { readonly fingerprint: string; readonly diffs: readonly ISessionFileDiff[] }>();
		const perRepoDiffs = await Promises.settled(gitRepositories.map(repoRoot => limiter.queue(async () => {
			try {
				const repositoryBaseBranch = this._getRepositoryBaseBranch(session, workingDirectories, discovered, repoRoot, baseBranch);
				// A fingerprint taken against another base branch (the base changed since) does not describe this diff
				const recorded = repositoryFingerprints?.get(repoRoot.toString());
				if (repositoryFingerprints && recorded?.baseBranch !== repositoryBaseBranch) {
					fingerprintOutdated = true;
				}
				const fingerprint = recorded && recorded.baseBranch === repositoryBaseBranch ? recorded.fingerprint : await this._gitService.getBranchDiffFingerprint?.(repoRoot, repositoryBaseBranch);
				// A cached diff is reused only for the same repository state and the same base branch
				const cacheKey = fingerprint === undefined ? undefined : JSON.stringify([repositoryBaseBranch ?? null, fingerprint]);
				const previous = previousDiffs?.get(repoRoot.toString());
				if (cacheKey !== undefined && previous?.fingerprint === cacheKey) {
					computedDiffs.set(repoRoot.toString(), previous);
					return { diffs: previous.diffs };
				}
				const diffs = await this._gitService.computeSessionFileDiffs(repoRoot, { sessionUri: session, baseBranch: repositoryBaseBranch, fingerprint });
				if (diffs && cacheKey !== undefined) {
					computedDiffs.set(repoRoot.toString(), { fingerprint: cacheKey, diffs });
				}
				return diffs ? { diffs } : { failure: { root: repoRoot, error: undefined } };
			} catch (err) {
				this._logService.warn(`[AgentHostChangesetService] Branch git diff computation failed for ${session} in ${repoRoot.toString()}`, err);
				return { failure: { root: repoRoot, error: err } };
			}
		}))).finally(() => limiter.dispose());
		if (forcedRefreshes === this._branchForcedRefreshes.get(session)) {
			this._branchRepositoryDiffs.set(session, computedDiffs);
		}
		const failedRepositories = perRepoDiffs.map(result => result.failure).filter(isDefined);
		// Every repository failing is a failed changeset; otherwise the repositories that loaded are published.
		if (failedRepositories.length === gitRepositories.length) {
			return { kind: 'failed' };
		}

		return {
			kind: 'ready',
			diffs: dedupeSessionFileDiffs(perRepoDiffs.map(result => result.diffs).filter(isDefined)),
			failures: this._toFolderFailures(workingDirectories.map(directory => URI.parse(directory)), [...unresolved, ...failedRepositories]),
			fingerprintOutdated,
		};
	}

	/** Missing checkpoints return undefined; failed Git computations must not publish partial results. */
	private async _computeSessionCheckpointDiffs(session: ProtocolURI, workingDirectory: URI, latestTurnIds: readonly ILatestChatTurn[]): Promise<readonly ISessionFileDiff[] | undefined> {
		if (latestTurnIds.length === 0) {
			return undefined;
		}
		const sessionUri = URI.parse(this._containingSessionUri(session));
		const baseline = await this._checkpointService.getBaselineCheckpoint(sessionUri, workingDirectory);
		if (!baseline) {
			return undefined;
		}
		let pair: Awaited<ReturnType<IAgentHostCheckpointService['getTurnCheckpointPair']>>;
		for (const { chat, turnId } of latestTurnIds) {
			pair = await this._checkpointService.getTurnCheckpointPair(sessionUri, chat, turnId, workingDirectory);
			if (pair) {
				break;
			}
		}
		if (!pair) {
			return undefined;
		}
		const diffs = await this._gitService.computeFileDiffsBetweenRefs(workingDirectory, {
			sessionUri: session, fromRef: baseline, toRef: pair.current,
		});
		if (!diffs) {
			throw new Error(`Session checkpoint diff unavailable for ${session} in ${workingDirectory.toString()}`);
		}
		return diffs;
	}

	private async _resolveWorkingDirectory(session: ProtocolURI): Promise<URI | undefined> {
		// For the time being we default to the first working directory in the list, if any.
		// In the future we may want to support multiple working directories per session,
		// but for now we only support one.
		const workingDirectories = this._configurationService.getEffectiveWorkingDirectories(session);
		return workingDirectories && workingDirectories.length > 0
			? URI.parse(workingDirectories[0])
			: undefined;
	}

	// ---- Lifecycle hooks invoked by AgentSideEffects -----------------------

	onToolCallEditsApplied(session: ProtocolURI, turnId: string, clientContext?: IAgentHostClientTelemetryContext): void {
		this._scheduleDebouncedDiffComputation(session, turnId, clientContext);
		this._refreshWorkingSetChangesets(session);
		this._scheduleChatChangesSummary(session, true);
		// Per-turn URIs have no catalogue chip aggregates, so skip the
		// recompute entirely when no client is observing this turn. The
		// next subscriber will get a fresh snapshot from
		// `tryHandleSubscribe → computeTurnChangeset`.
		if (this._hasSubscription(session, buildTurnChangesetUri(session, turnId))) {
			this._scheduleDebouncedTurnDiffComputation(session, turnId, clientContext);
		}
	}

	onTurnComplete(session: ProtocolURI, turnId: string | undefined, clientContext?: IAgentHostClientTelemetryContext): void {
		// Ordering matters for cancellation: cancel any pending mid-turn
		// debounces first so the final turn-complete computes supersede
		// them. After that, schedule the final recomputes for the turn
		// (when observed), the session-wide changeset with the changed
		// turn id, and the uncommitted changeset when it is observed.
		this._cancelDebouncedDiffComputation(session);
		if (turnId !== undefined) {
			this._cancelDebouncedTurnDiffComputation(session, turnId);
			if (this._hasSubscription(session, buildTurnChangesetUri(session, turnId))) {
				this._scheduleTurnRecompute(session, turnId, true, clientContext);
			}
		}

		if (this._hasSubscription(session, buildUncommittedChangesetUri(session))) {
			this._scheduleUncommittedRecompute(session, turnId, true, clientContext);
		}

		if (isAhpChatChannel(session)) {
			this._refreshChatSessionChangeset(session, turnId, clientContext);
		}

		if (this._shouldScheduleBranchRecompute(session)) {
			this._scheduleBranchRecompute(session, turnId, true, clientContext);
		}
		this._scheduleStaticRecompute(this._containingSessionUri(session), 'session', turnId, true, clientContext, 'fileEditTracker');
		this._scheduleChatChangesSummary(session, false);
		// The hook runs for the chat and for its session, so each refreshes its own Working Set.
		this.refreshWorkingSetChangeset(session);
	}

	onSessionTruncated(session: ProtocolURI): void {
		// Turns were removed — recompute from scratch (no changedTurnId).
		this._scheduleBranchRecompute(session, undefined, true);
		this._scheduleStaticRecompute(session, 'session', undefined, true, undefined, 'fileEditTracker');
		this._refreshWorkingSetChangesets(session);
		for (const chat of this._stateManager.getSessionState(session)?.chats ?? []) {
			this._refreshChatSessionChangeset(chat.resource);
			this._scheduleChatChangesSummary(chat.resource, false);
			this._refreshWorkingSetChangesets(chat.resource);
		}
	}

	openTrackedTurnDatabase(owner: ProtocolURI, turnId: string): ITrackedTurnDatabase | undefined {
		// Resolves the database and folder scope exactly as the `fileEditTracker`
		// per-turn computation does, so callers see the same file identities.
		const ref = this._sessionDataService.openDatabase(URI.parse(this._getTrackedDatabaseUri(owner)));
		let source: { readonly owner: ProtocolURI | undefined; readonly storage: ProtocolURI; readonly db: ISessionDatabase; dispose(): void };
		try {
			source = this._openTrackedTurnSource(owner, ref.object, turnId);
		} catch (err) {
			ref.dispose();
			throw err;
		}
		const turnOwner = source.owner;
		if (!turnOwner) {
			source.dispose();
			ref.dispose();
			return undefined;
		}
		let others: ReturnType<ISessionDataService['openDatabase']>[];
		try {
			others = this._openOtherSessionChangesSources(turnOwner, source.storage);
		} catch (err) {
			source.dispose();
			ref.dispose();
			throw err;
		}
		return {
			db: source.db,
			folderScope: this._getTrackedEditFolderScope(turnOwner, this._configurationService.getEffectiveWorkingDirectories(turnOwner)),
			otherChatDatabases: others.map(other => other.object),
			dispose: () => {
				for (const other of others) {
					other.dispose();
				}
				source.dispose();
				ref.dispose();
			},
		};
	}

	openTrackedSessionDatabases(owner: ProtocolURI): ITrackedSessionDatabases {
		// Mirrors the `fileEditTracker` Session Changes computation in
		// `_doComputeStaticChangeset`: same databases, directories, and scope.
		const isChat = isAhpChatChannel(owner);
		const workingDirectories = isChat
			? this._getEffectiveWorkingDirectories(owner)
			: this._getSessionSummaryWorkingDirectories(owner);
		const storage = this._getTrackedDatabaseUri(owner);
		const ref = this._sessionDataService.openDatabase(URI.parse(storage));
		let peers: { sessionUri: ProtocolURI; chat: ProtocolURI; ref: ReturnType<ISessionDataService['openDatabase']> }[] = [];
		let others: ReturnType<ISessionDataService['openDatabase']>[] = [];
		try {
			if (isChat) {
				others = this._openOtherSessionChangesSources(owner, storage);
			} else {
				peers = this._openPeerChatSources(owner, true);
			}
		} catch (err) {
			ref.dispose();
			throw err;
		}
		return {
			sources: [
				// Databases are keyed by storage, which differs from the chat once it moves between sessions.
				{ chat: isChat ? owner : this._chatOwnership.getDefaultChat(owner) ?? owner, storage, db: ref.object },
				...peers.map(peer => ({ chat: peer.chat, storage: peer.sessionUri, db: peer.ref.object })),
			],
			otherChatDatabases: others.map(other => other.object),
			workingDirectories,
			folderScope: this._getTrackedEditFolderScope(owner, workingDirectories),
			dispose: () => {
				for (const peer of peers) {
					peer.ref.dispose();
				}
				for (const other of others) {
					other.dispose();
				}
				ref.dispose();
			},
		};
	}

	/**
	 * Opens the databases whose edits the containing session's Session Changes
	 * combine with those in `storage`: the session's own and each peer chat's.
	 */
	private _openOtherSessionChangesSources(owner: ProtocolURI, storage: ProtocolURI): ReturnType<ISessionDataService['openDatabase']>[] {
		const session = this._containingSessionUri(owner);
		const sessionStorage = this._getTrackedDatabaseUri(session);
		const others = sessionStorage === storage ? [] : [this._sessionDataService.openDatabase(URI.parse(sessionStorage))];
		try {
			for (const peer of this._openPeerChatSources(session, true)) {
				if (peer.sessionUri === storage) {
					peer.ref.dispose();
				} else {
					others.push(peer.ref);
				}
			}
		} catch (err) {
			for (const other of others) {
				other.dispose();
			}
			throw err;
		}
		return others;
	}

	onFileEditsDiscarded(owner: ProtocolURI, turnIds: readonly string[]): void {
		this._onTrackedEditsChanged(owner, turnIds);
	}

	onFileEditsAccepted(chat: ProtocolURI): void {
		this._refreshWorkingSetChangesets(chat);
	}

	private _onTrackedEditsChanged(owner: ProtocolURI, turnIds: readonly string[]): void {
		// Snapshots arriving late and discarded edits both invalidate prior results: recompute from scratch.
		for (const turnId of turnIds) {
			this._cancelDebouncedTurnDiffComputation(owner, turnId);
			if (this._hasSubscription(owner, buildTurnChangesetUri(owner, turnId))) {
				this._scheduleTurnRecompute(owner, turnId);
			}
		}
		if (this._hasSubscription(owner, buildUncommittedChangesetUri(owner))) {
			this._scheduleUncommittedRecompute(owner, undefined);
		}
		if (isAhpChatChannel(owner)) {
			this._refreshChatSessionChangeset(owner);
		}
		if (this._shouldScheduleBranchRecompute(owner)) {
			this._scheduleBranchRecompute(owner, undefined, false);
		}
		this._scheduleStaticRecompute(this._containingSessionUri(owner), 'session', undefined, false, undefined, 'fileEditTracker');
		this._scheduleChatChangesSummary(owner, false);
		this._refreshWorkingSetChangesets(owner);
	}

	onChangesetOwnerRemoved(owner: ProtocolURI): void {
		this._debouncedBranchDiffTimers.deleteAndDispose(owner);
		this._debouncedSessionDiffTimers.deleteAndDispose(owner);
		this._debouncedChatSummaryTimers.deleteAndDispose(owner);
		this._publishedWorkingSets.delete(buildWorkingSetChangesetUri(owner));
		this._unavailableBranchOwners.delete(owner);
		this._failedBranchOwners.delete(owner);
		this._branchDiffFingerprints.delete(owner);
		this._branchForcedRefreshes.delete(owner);
		this._branchRepositoryDiffs.delete(owner);
		this._uncommittedRootObservers.deleteAndDispose(owner);
		for (const [key, scheduled] of this._scheduledStaticRecomputes) {
			if (key.startsWith(`${owner}\u0000`)) {
				scheduled.requests.length = 0;
				this._scheduledStaticRecomputes.delete(key);
			}
		}
		const prefix = `${owner}\u0000`;
		for (const key of this._perTurnDebouncedDiffTimerKeys) {
			if (key.startsWith(prefix)) {
				this._perTurnDebouncedDiffTimers.deleteAndDispose(key);
				this._perTurnDebouncedDiffTimerKeys.delete(key);
			}
		}
		for (const key of this._queuedTurnRecomputes.keys()) {
			if (key.startsWith(prefix)) {
				this._queuedTurnRecomputes.delete(key);
			}
		}
	}

	ensureChatChangesSummary(chat: ProtocolURI): void {
		const state = this._stateManager.getChatState(chat);
		if (!state || state.changes !== undefined || (state.turns.length === 0 && !state.activeTurn) || !this._isChatChangesSummaryOwner(chat)) {
			return;
		}
		if (this._chatOwnership.isRegisteredDefaultChat(chat)) {
			this._publishDefaultChatChangesSummary(this._containingSessionUri(chat));
		} else {
			this._queueChatChangesSummary(chat);
		}
	}

	refreshChatChangesSummary(chat: ProtocolURI): void {
		if (!this._isChatChangesSummaryOwner(chat)) {
			return;
		}
		this._scheduleStaticRecompute(this._containingSessionUri(chat), 'session', undefined, false, undefined, 'fileEditTracker');
		if (this._chatOwnership.isRegisteredDefaultChat(chat)) {
			return;
		}
		this._queueChatChangesSummary(chat);
	}

	// ---- Chat Session Changes aggregates -----------------------------------
	//
	// Each chat's aggregate mirrors the Session Changes entry its Changes view
	// shows: the default chat shows the session's cumulative Session Changes,
	// while a peer chat shows its own Session Changes, computed from the edits
	// tracked in that chat.

	/** Whether the chat is listed in its session catalog, which carries per-chat aggregates. */
	private _isChatChangesSummaryOwner(chat: ProtocolURI): boolean {
		const summary = this._stateManager.getSessionState(this._containingSessionUri(chat))?.chats.find(candidate => candidate.resource === chat);
		return !!summary && summary.origin?.kind !== ChatOriginKind.Tool;
	}

	/** Publishes the session's ready Session Changes as its default chat's aggregate. */
	private _publishDefaultChatChangesSummary(session: ProtocolURI): void {
		const defaultChat = this._chatOwnership.getDefaultChat(session);
		const changeset = this._stateManager.getChangesetState(buildSessionChangesetUri(session));
		if (defaultChat !== undefined && changeset?.status === ChangesetStatus.Ready && this._isChatChangesSummaryOwner(defaultChat)) {
			this._setChatChangesSummary(defaultChat, changeset.files.map(file => file.edit));
		}
	}

	/**
	 * Schedules a peer chat's aggregate. While a client observes the chat's own
	 * Session Changes, that computation publishes the aggregate instead.
	 */
	private _scheduleChatChangesSummary(chat: ProtocolURI, debounce: boolean): void {
		if (!isAhpChatChannel(chat) || this._chatOwnership.isRegisteredDefaultChat(chat) || !this._isChatChangesSummaryOwner(chat) || this._hasSubscription(chat, buildSessionChangesetUri(chat))) {
			return;
		}
		if (!debounce) {
			this._debouncedChatSummaryTimers.deleteAndDispose(chat);
			this._queueChatChangesSummary(chat);
			return;
		}
		this._debouncedChatSummaryTimers.set(chat, disposableTimeout(() => {
			this._debouncedChatSummaryTimers.deleteAndDispose(chat);
			this._queueChatChangesSummary(chat);
		}, AgentHostChangesetService._DIFF_DEBOUNCE_MS));
	}

	/** Serializes per-chat computations, coalescing requests that arrive before a queued run starts. */
	private _queueChatChangesSummary(chat: ProtocolURI): void {
		if (this._queuedChatSummaries.has(chat)) {
			return;
		}
		this._queuedChatSummaries.add(chat);
		void this._diffComputationSequencer.queue(`${chat}\u0000chatChanges`, async () => {
			this._queuedChatSummaries.delete(chat);
			await this._computeChatChangesSummary(chat);
		});
	}

	/**
	 * Computes a peer chat's Session Changes from its tracked edits, using the
	 * same database and folder scope as the chat's own Session Changes entry.
	 */
	private async _computeChatChangesSummary(chat: ProtocolURI): Promise<void> {
		if (this._isVirtualWorkspace(chat)) {
			this._setChatChangesSummary(chat, []);
			return;
		}

		// An explicit empty folder scope is a valid no-access scope that aggregates to zero
		// changes, so only defer while the session's worktree is still being set up.
		if (!this._isChatChangesSummaryOwner(chat) || this._worktree.isWorkingDirectoryPending(AgentSession.id(this._containingSessionUri(chat)))) {
			return;
		}
		const workingDirectories = this._getEffectiveWorkingDirectories(chat);
		const folderScope = this._getTrackedEditFolderScope(chat, workingDirectories);
		let trackedUri: ProtocolURI;
		let ref: ReturnType<ISessionDataService['openDatabase']>;
		try {
			trackedUri = this._getTrackedDatabaseUri(chat);
			ref = this._sessionDataService.openDatabase(URI.parse(trackedUri));
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to open chat database for Session Changes: ${chat}`, err);
			return;
		}
		try {
			const diffs = await computeSessionDiffs(trackedUri, ref.object, this._diffComputeService, undefined, folderScope);
			if (this._isChatChangesSummaryOwner(chat) && equals(workingDirectories, this._getEffectiveWorkingDirectories(chat))) {
				this._setChatChangesSummary(chat, diffs);
			}
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to compute Session Changes for ${chat}`, err);
		} finally {
			ref.dispose();
		}
	}

	/** Publishes a chat's aggregate and persists it in the containing session's database. */
	private _setChatChangesSummary(chat: ProtocolURI, diffs: readonly ISessionFileDiff[]): void {
		const summary = summariseDiffs(diffs);
		if (!summary) {
			return;
		}
		// A chat without an aggregate already reads as unchanged; announcing an empty one
		// would only add a `session/chatUpdated` whose timing depends on when compute finishes.
		const current = this._stateManager.getSessionState(this._containingSessionUri(chat))?.chats.find(candidate => candidate.resource === chat)?.changes;
		if (current === undefined && summary.files === 0) {
			return;
		}
		if (this._stateManager.setChatSummaryChanges(chat, summary)) {
			const session = this._containingSessionUri(chat);
			void this._chatPersistence.persistMetadata(URI.parse(session), URI.parse(session), {
				[getChatChangesSummaryMetadataKey(chat)]: JSON.stringify(summary),
			}).catch(error => this._logService.warn(`[AgentHostChangesetService] Failed to persist chat changes for ${chat}`, error));
		}
	}

	// ---- Internal compute pipeline -----------------------------------------

	/** Debounces Branch Changes by canonical owner and Session Changes by chat owner. */
	private _scheduleDebouncedDiffComputation(session: ProtocolURI, turnId: string, clientContext?: IAgentHostClientTelemetryContext): void {
		if (this._shouldScheduleBranchRecompute(session)) {
			const branchChangesetOwner = this._getBranchChangesetOwner(session);
			this._debouncedBranchDiffTimers.set(branchChangesetOwner, disposableTimeout(() => {
				this._debouncedBranchDiffTimers.deleteAndDispose(branchChangesetOwner);
				this._scheduleStaticRecompute(branchChangesetOwner, 'branch', turnId, false, clientContext);
			}, AgentHostChangesetService._DIFF_DEBOUNCE_MS));
		}
		const sessionChangesOwner = this._containingSessionUri(session);
		this._debouncedSessionDiffTimers.set(sessionChangesOwner, disposableTimeout(() => {
			this._debouncedSessionDiffTimers.deleteAndDispose(sessionChangesOwner);
			this._scheduleStaticRecompute(sessionChangesOwner, 'session', turnId, false, clientContext, 'fileEditTracker');
		}, AgentHostChangesetService._DIFF_DEBOUNCE_MS));
		if (isAhpChatChannel(session) && this._hasSubscription(session, buildSessionChangesetUri(session))) {
			this._debouncedSessionDiffTimers.set(session, disposableTimeout(() => {
				this._debouncedSessionDiffTimers.deleteAndDispose(session);
				this._refreshChatSessionChangeset(session, turnId, clientContext);
			}, AgentHostChangesetService._DIFF_DEBOUNCE_MS));
		}
	}

	/**
	 * Cancels any pending debounced diff computation for a session.
	 * Called at turn end before the final (non-debounced) computation.
	 */
	private _cancelDebouncedDiffComputation(session: ProtocolURI): void {
		if (this._shouldScheduleBranchRecompute(session)) {
			const branchChangesetOwner = this._getBranchChangesetOwner(session);
			this._debouncedBranchDiffTimers.deleteAndDispose(branchChangesetOwner);
		}
		this._debouncedSessionDiffTimers.deleteAndDispose(this._containingSessionUri(session));
		if (isAhpChatChannel(session)) {
			this._debouncedSessionDiffTimers.deleteAndDispose(session);
		}
	}

	/** The chat whose turn a changeset of `owner` reads; `undefined` when the owner is no chat and the turn's chat is not known. */
	private _checkpointChat(owner: ProtocolURI): URI | undefined {
		return isAhpChatChannel(owner) ? URI.parse(owner) : undefined;
	}

	/** The session that contains a session, chat or folder changeset owner; an unregistered chat stands for itself. */
	private _containingSessionUri(owner: ProtocolURI): ProtocolURI {
		return parseFolderChangesetOwnerUri(owner)?.sessionUri ?? (isAhpChatChannel(owner) ? this._chatOwnership.getChatOwner(owner) : undefined) ?? owner;
	}

	private _shouldScheduleBranchRecompute(session: ProtocolURI): boolean {
		return isAhpChatChannel(session) || (this._stateManager.getSessionState(session)?.chats.length ?? 0) === 0;
	}

	/**
	 * Schedules a debounced per-turn changeset recomputation. Mirrors
	 * {@link _scheduleDebouncedDiffComputation} but uses a per-
	 * `(session, turnId)` map key so a long-running per-turn compute
	 * doesn't block the static session recompute path (and vice versa).
	 */
	private _scheduleDebouncedTurnDiffComputation(session: ProtocolURI, turnId: string, clientContext?: IAgentHostClientTelemetryContext): void {
		const key = `${session}\u0000${turnId}`;
		this._perTurnDebouncedDiffTimerKeys.add(key);
		this._perTurnDebouncedDiffTimers.set(key, disposableTimeout(() => {
			this._perTurnDebouncedDiffTimers.deleteAndDispose(key);
			this._perTurnDebouncedDiffTimerKeys.delete(key);
			this._scheduleTurnRecompute(session, turnId, false, clientContext);
		}, AgentHostChangesetService._DIFF_DEBOUNCE_MS));
	}

	/**
	 * Cancels any pending debounced per-turn diff computation for a
	 * `(session, turnId)`. Called at turn end before the final
	 * (non-debounced) per-turn computation.
	 */
	private _cancelDebouncedTurnDiffComputation(session: ProtocolURI, turnId: string): void {
		const key = `${session}\u0000${turnId}`;
		this._perTurnDebouncedDiffTimers.deleteAndDispose(key);
		this._perTurnDebouncedDiffTimerKeys.delete(key);
	}

	/**
	 * Queues a per-turn recompute on a per-`(session, turnId)` sequencer
	 * key so back-to-back recomputes for the same turn serialise, but
	 * recomputes for different turns (or for the static `session` /
	 * `uncommitted` slots) run independently. Fire-and-forget — failures
	 * are logged inside `computeTurnChangeset` and do not fail the turn.
	 */
	private _scheduleTurnRecompute(session: ProtocolURI, turnId: string, reportTelemetry: boolean = false, clientContext?: IAgentHostClientTelemetryContext): void {
		void this._queueTurnChangeset(session, turnId, reportTelemetry ? 'turnComplete' : 'background', clientContext, 'fileEditTracker');
	}

	private _queueTurnChangeset(session: ProtocolURI, turnId: string, source: 'explicit' | 'turnComplete' | 'background', clientContext?: IAgentHostClientTelemetryContext, strategy: ChangesetDiffStrategy = 'auto'): Promise<ProtocolURI> {
		const key = `${session}\u0000turn\u0000${turnId}`;
		const turnUri = buildTurnChangesetUri(session, turnId);
		const provider = source === 'turnComplete' ? this._getTelemetryProvider(session) : undefined;
		const compute = () => this._computeTurnChangeset(session, turnId, provider, clientContext, strategy);
		if (source !== 'background') {
			this._markChangesetComputing(turnUri);
			return this._diffComputationSequencer.queue(key, compute);
		}
		if (this._store.isDisposed) {
			return Promise.resolve(turnUri);
		}

		const pending = this._queuedTurnRecomputes.get(key) ?? { last: undefined };
		// A queued background job reads the latest edits when it starts. Only
		// join the tail so explicit and turn-complete jobs keep their ordering.
		if (pending.last && pending.last === this._diffComputationSequencer.peek(key)) {
			return pending.last;
		}
		this._queuedTurnRecomputes.set(key, pending);
		const job: Promise<ProtocolURI> = this._diffComputationSequencer.queue(key, async () => {
			if (this._queuedTurnRecomputes.get(key) !== pending) {
				return turnUri; // The owner was removed.
			}
			// Once a job starts it may miss later writes, so allow a follow-up.
			if (pending.last === job) {
				this._queuedTurnRecomputes.delete(key);
			}
			return this._store.isDisposed ? turnUri : compute();
		});
		pending.last = job;
		this._markChangesetComputing(turnUri);
		return job;
	}

	private _scheduleUncommittedRecompute(session: ProtocolURI, turnId: string | undefined, reportTelemetry: boolean = false, clientContext?: IAgentHostClientTelemetryContext): void {
		void this._queueUncommittedChangeset(session, turnId, reportTelemetry, clientContext);
	}

	private _queueUncommittedChangeset(session: ProtocolURI, turnId: string | undefined, reportTelemetry: boolean, clientContext?: IAgentHostClientTelemetryContext): Promise<ProtocolURI> {
		const changesetUri = buildUncommittedChangesetUri(session);
		this._observeUncommittedRoot(session);
		if (this._isUncommittedUnavailable(session)) {
			return Promise.resolve(changesetUri);
		}
		const provider = reportTelemetry ? this._getTelemetryProvider(session) : undefined;
		let statusBeforeRefresh: ChangesetState | undefined;
		if (this._hasSubscription(session, changesetUri) && this._getEffectiveWorkingDirectories(session)?.[0]) {
			statusBeforeRefresh = this._markChangesetComputing(changesetUri);
		}
		return this._diffComputationSequencer.queue(`${session}\u0000uncommitted`, () => this._computeUncommittedChangeset(session, turnId, provider, clientContext, statusBeforeRefresh));
	}

	/**
	 * Schedules a static changeset (`branch` or `session`) recompute,
	 * serialised per-session so back-to-back triggers don't race against
	 * stale `previousDiffs` reads. Fire-and-forget — failures are logged
	 * but do not fail the turn. A Branch computation that succeeds serves the
	 * requests queued before it read Git, except those that report telemetry.
	 */
	private _scheduleStaticRecompute(session: ProtocolURI, kind: StaticChangesetKind, changedTurnId?: string, reportTelemetry: boolean = false, clientContext?: IAgentHostClientTelemetryContext, strategy: ChangesetDiffStrategy = 'auto'): void {
		const provider = reportTelemetry ? this._getTelemetryProvider(session) : undefined;
		const key = `${session}\u0000${kind}`;
		// A Branch changeset that is current stays so until the computation finds its inputs changed.
		const statusBeforeRefresh = this._mayReuseBranchChangeset(session, kind)
			? this._stateManager.getChangesetState(staticChangesetUri(session, kind))
			: this._markChangesetComputing(staticChangesetUri(session, kind));
		const existing = this._scheduledStaticRecomputes.get(key);
		const request: IStaticChangesetRequest = { changedTurnId, statusBeforeRefresh, provider, clientContext, strategy };
		if (existing) {
			const lastRequest = existing.requests.at(-1);
			if (lastRequest?.strategy === strategy) {
				existing.requests[existing.requests.length - 1] = {
					changedTurnId: changedTurnId !== undefined && changedTurnId === lastRequest.changedTurnId ? changedTurnId : undefined,
					statusBeforeRefresh: lastRequest.statusBeforeRefresh ?? statusBeforeRefresh,
					provider: lastRequest.provider ?? provider,
					clientContext: clientContext ?? lastRequest.clientContext,
					strategy,
				};
			} else {
				existing.requests.push(request);
			}
			return;
		}

		const scheduled = { requests: [request] };
		this._scheduledStaticRecomputes.set(key, scheduled);
		this._diffComputationSequencer.queue(key, async () => {
			try {
				while (scheduled.requests.length > 0) {
					const request = scheduled.requests.shift()!;
					let queuedBeforeGitRead: readonly IStaticChangesetRequest[] = [];
					await this._doComputeStaticChangeset(session, kind, request.changedTurnId, request.statusBeforeRefresh, request.provider, request.clientContext, request.strategy, () => queuedBeforeGitRead = [...scheduled.requests]);
					// A recorded fingerprint means the computation succeeded, so it saw the changes behind the requests queued before it read Git.
					// Requests that report telemetry still run, so that each reports an outcome.
					if (queuedBeforeGitRead.length > 0 && this._branchDiffFingerprints.has(session)) {
						scheduled.requests = scheduled.requests.filter(queued => queued.provider !== undefined || !queuedBeforeGitRead.includes(queued));
					}
				}
			} finally {
				if (this._scheduledStaticRecomputes.get(key) === scheduled) {
					this._scheduledStaticRecomputes.delete(key);
				}
			}
		});
	}

	private _mayReuseBranchChangeset(owner: ProtocolURI, kind: StaticChangesetKind): boolean {
		return kind === ChangesetKind.Branch
			&& this._branchDiffFingerprints.has(owner)
			&& this._stateManager.getChangesetState(buildBranchChangesetUri(owner))?.status === ChangesetStatus.Ready;
	}

	/**
	 * A token for the inputs of the Branch changeset of `owner`: the folder's repositories, the base branch and
	 * what each repository's {@link IAgentHostGitService.getBranchDiffFingerprint} reports. `undefined` when
	 * they cannot all be determined cheaply, in which case the changeset must be computed. `onWillReadGit` runs
	 * once the base branch is known, before the repositories and their Git state are read.
	 */
	private async _computeBranchFingerprint(owner: ProtocolURI, workingDirectories: readonly string[] | undefined, onWillReadGit?: () => void): Promise<{ readonly fingerprint: string; readonly repositories: ReadonlyMap<string, IRepositoryFingerprint> } | undefined> {
		if (!workingDirectories?.length) {
			return undefined;
		}
		try {
			const baseBranch = await this._resolveBranchBaseBranch(owner);
			onWillReadGit?.();
			let directories: URI[];
			let discovered: URI[] = [];
			if (this._hasMultipleRepositories(owner, workingDirectories)) {
				let unresolved: IFailedRepository[];
				({ repositories: directories, discovered, unresolved } = await this._resolveBranchRepositories(owner, workingDirectories));
				if (unresolved.length) {
					return undefined;
				}
			} else {
				directories = [URI.parse(workingDirectories[0])];
			}
			if (!directories.length) {
				return undefined;
			}
			// Each repository with the base branch its diff uses, so a change of a folder's own base changes the fingerprint
			const multipleRepositories = this._hasMultipleRepositories(owner, workingDirectories);
			const baseBranches = directories.map(directory => multipleRepositories ? this._getRepositoryBaseBranch(owner, workingDirectories, discovered, directory, baseBranch) : baseBranch);
			const limiter = new Limiter<string | undefined>(MAX_DIFF_REPOSITORY_CONCURRENCY);
			const fingerprints = await Promise.all(directories.map((directory, index) => limiter.queue(async () => this._gitService.getBranchDiffFingerprint?.(directory, baseBranches[index])))).finally(() => limiter.dispose());
			if (fingerprints.some(fingerprint => fingerprint === undefined)) {
				return undefined;
			}
			return {
				fingerprint: JSON.stringify([workingDirectories, baseBranch, directories.map(directory => directory.toString()), baseBranches, fingerprints]),
				repositories: new Map(directories.map((directory, index) => [directory.toString(), { fingerprint: fingerprints[index]!, baseBranch: baseBranches[index] }])),
			};
		} catch (err) {
			this._logService.debug(`[AgentHostChangesetService] Could not fingerprint the branch changeset of ${owner}`, err);
			return undefined;
		}
	}

	private _scheduleBranchRecompute(session: ProtocolURI, changedTurnId: string | undefined, reportTelemetry: boolean, clientContext?: IAgentHostClientTelemetryContext): void {
		const branchChangesetOwner = this._getBranchChangesetOwner(session);
		this._scheduleStaticRecompute(branchChangesetOwner, 'branch', changedTurnId, reportTelemetry, clientContext);
	}

	private _markChangesetComputing(changesetUri: ProtocolURI): ChangesetState | undefined {
		this._stateManager.registerChangeset(changesetUri);
		const previous = this._stateManager.getChangesetState(changesetUri);
		const status = this._stateManager.hasCompletedChangesetResult(changesetUri) ? ChangesetStatus.Recomputing : ChangesetStatus.Computing;
		if (previous && previous.status !== status) {
			this._stateManager.dispatchServerAction(changesetUri, {
				type: ActionType.ChangesetStatusChanged,
				status,
			});
		}
		return previous;
	}

	private async _doComputeStaticChangeset(session: ProtocolURI, kind: StaticChangesetKind, changedTurnId?: string, statusBeforeRefresh?: ChangesetState, provider?: string, clientContext?: IAgentHostClientTelemetryContext, strategy: ChangesetDiffStrategy = 'auto', onWillReadBranchGit?: () => void): Promise<void> {
		if (this._isVirtualWorkspace(session)) {
			this._publishEmptyChangeset(session, staticChangesetUri(session, kind));
			return;
		}

		const changesetUri = staticChangesetUri(session, kind);
		const stopWatch = StopWatch.create();
		const summarySession = this._containingSessionUri(session);
		// Completed checkpoints cannot include edits from an active turn. Check
		// all chats when the queued computation starts so auto keeps live edits.
		const useActiveTurnEdits = strategy === 'auto' && this._stateManager.hasActiveTurn(summarySession);
		const summaryKind = getSummaryChangesetKind(this._stateManager.getSessionState(summarySession)?.config?.values);
		const workingDirectories = kind === 'session' && !isAhpChatChannel(session)
			? this._getSessionSummaryWorkingDirectories(session)
			: this._getEffectiveWorkingDirectories(session);
		let outcome: StaticChangesetOutcome = 'error';
		let fileCount = 0;
		let incrementalUsed = false;
		let usedEditTrackerFallback = false;
		// Emitted exactly once per compute: from the DB-open catch below (which
		// returns before the main finally) or from the main finally otherwise.
		const emitStaticTelemetry = () => {
			if (provider !== undefined) {
				reportAgentHostStaticChangesetComputed(this._telemetryService, provider, session, changedTurnId, {
					kind,
					outcome,
					durationMs: stopWatch.elapsed(),
					isMultiRoot: isMultiRootSession(workingDirectories),
					folderCount: workingDirectories?.length ?? 0,
					...(outcome === 'computed' ? { fileCount } : {}),
					...(kind === 'session' ? { incrementalUsed, usedEditTrackerFallback } : {}),
				}, clientContext);
			}
		};
		if (this._store.isDisposed) {
			// A recompute queued before the service was disposed never starts.
			return;
		}
		let branchFingerprint: string | undefined;
		let repositoryFingerprints: ReadonlyMap<string, IRepositoryFingerprint> | undefined;
		const forcedRefreshes = this._branchForcedRefreshes.get(session);
		if (kind === ChangesetKind.Branch) {
			const fingerprinted = await this._computeBranchFingerprint(session, workingDirectories, onWillReadBranchGit);
			branchFingerprint = fingerprinted?.fingerprint;
			repositoryFingerprints = fingerprinted?.repositories;
			const published = this._stateManager.getChangesetState(changesetUri);
			const reusable = published?.status === ChangesetStatus.Ready ? published : statusBeforeRefresh?.status === ChangesetStatus.Ready ? statusBeforeRefresh : undefined;
			if (branchFingerprint !== undefined && reusable && branchFingerprint === this._branchDiffFingerprints.get(session)) {
				this._logService.trace(`[AgentHostChangesetService] Branch changeset of ${session} is current; skipping its computation`);
				this._restoreStaticChangesetStatus(changesetUri, reusable);
				// The operations follow Git state the fingerprint does not cover, such as the commits ahead of the upstream.
				this._changesetOperationService.updateOperations(session, changesetUri);
				// A computation asked to report telemetry, as at the end of a turn, reports that its result was current.
				outcome = 'unchanged';
				emitStaticTelemetry();
				return;
			}
			if (this._store.isDisposed) {
				return;
			}
		}
		this._activeStaticComputes.add(changesetUri);
		const current = this._markChangesetComputing(changesetUri);
		const statusBeforeCompute = current?.status === ChangesetStatus.Ready || current?.status === ChangesetStatus.Error ? current : statusBeforeRefresh;
		// The Branch changeset is computed from Git alone.
		let ref: ReturnType<ISessionDataService['openDatabase']> | undefined;
		try {
			if (kind !== ChangesetKind.Branch) {
				ref = this._sessionDataService.openDatabase(URI.parse(this._getTrackedDatabaseUri(session)));
			}
		} catch (err) {
			this._logService.warn(`[AgentHostChangesetService] Failed to open session database for ${kind} diff computation: ${session}`, err);
			if (kind === 'session' && strategy !== 'auto') {
				this._stateManager.registerChangeset(changesetUri);
				this._stateManager.dispatchServerAction(changesetUri, {
					type: ActionType.ChangesetStatusChanged,
					status: ChangesetStatus.Error,
					error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
				});
			} else {
				this._restoreOrEndStaticChangeset(changesetUri, statusBeforeCompute, err instanceof Error ? err.message : String(err));
			}
			this._activeStaticComputes.delete(changesetUri);
			this._stateManager.onChangesetLivenessChanged();
			outcome = 'dbOpenFailed';
			emitStaticTelemetry();
			return;
		}

		const computeDisposables = this._staticComputeResources.add(new DisposableStore());
		if (ref) {
			computeDisposables.add(ref);
		}
		const sessionDatabase = (): ISessionDatabase => {
			if (!ref) {
				throw new Error(`The session database of ${session} was not opened for its ${kind} computation`);
			}
			return ref.object;
		};
		let summaryInvalidated = false;
		computeDisposables.add(this._stateManager.onDidChangeSessionConfig(event => {
			if (event.session === this._containingSessionUri(session) && getSummaryChangesetKind(event.previous?.values) !== getSummaryChangesetKind(event.current?.values)) {
				summaryInvalidated = true;
			}
		}));

		let workingDirectoriesInvalidated = false;
		computeDisposables.add(this._stateManager.onDidChangeSessionWorkingDirectories(() => {
			const currentWorkingDirectories = kind === 'session' && !isAhpChatChannel(session)
				? this._getSessionSummaryWorkingDirectories(session)
				: this._getEffectiveWorkingDirectories(session);
			if (!equals(workingDirectories, currentWorkingDirectories)) {
				workingDirectoriesInvalidated = true;
			}
		}));
		this._stateManager.registerChangeset(changesetUri);

		try {
			let branchResult: BranchDiffResult | undefined;
			let diffs: readonly ISessionFileDiff[] | undefined;
			let incrementalTrackerBaseline = false;
			if (kind === 'branch' && this._hasMultipleRepositories(session, workingDirectories)) {
				branchResult = await this._computeMultiFolderBranchDiffs(session, workingDirectories!, repositoryFingerprints);
				diffs = branchResult.kind === 'ready' ? branchResult.diffs : undefined;
			} else if (kind === 'branch') {
				branchResult = await this._computeBranchDiffs(session, workingDirectories?.[0], repositoryFingerprints);
				diffs = branchResult.kind === 'ready' ? branchResult.diffs : undefined;
			} else if (strategy !== 'fileEditTracker' && !useActiveTurnEdits) {
				if (isMultiRootSession(workingDirectories)) {
					const result = await this._computeMultiFolderSessionDiffs(session, sessionDatabase(), workingDirectories!, strategy);
					diffs = result.diffs;
					usedEditTrackerFallback = result.usedFallback;
				} else {
					diffs = await this._tryComputeSessionGitDiffs(session, strategy);
				}
			}
			if (this._store.isDisposed) {
				// Disposal released the database reference and listeners; nothing is published for a disposed service.
				return;
			}
			if (!diffs) {
				if (kind === 'branch') {
					this._setChangesetFolderFailures(session, changesetUri, []);
					// Tracked edits cannot substitute for a branch diff; preserve the cached changeset.
					this._logService.debug(`[AgentHostChangesetService] Branch git diff unavailable for ${session}; preserving cached changeset. previousStatus=${statusBeforeCompute?.status ?? 'unknown'} cachedFiles=${this._stateManager.getChangesetState(changesetUri)?.files.length ?? 0}`);
					if (branchResult?.kind === 'nonGit') {
						this._unavailableBranchOwners.add(session);
						this._failedBranchOwners.delete(session);
					} else {
						this._unavailableBranchOwners.delete(session);
						this._failedBranchOwners.add(session);
					}
					// Also when the folder is no Git repository (any more), like an archived session's removed worktree.
					this._restoreOrEndStaticChangeset(changesetUri, statusBeforeCompute, branchResult?.kind === 'nonGit'
						? localize('branchChangesNoRepository', "Branch changes are unavailable because the session's folder is not a Git repository or no longer exists.")
						: localize('branchChangesUnavailable', "Branch changes could not be computed."));
					if (branchResult?.kind === 'nonGit' && summaryKind === ChangesetKind.Branch) {
						this._updateBranchSummary(summarySession);
					}
					outcome = 'preserved';
					return;
				}
				if (strategy === 'git') {
					throw new Error(localize('sessionGitDiffUnavailable', "Git diff is unavailable for the session changeset."));
				}
				usedEditTrackerFallback = strategy === 'auto';
				const folderScope = this._getTrackedEditFolderScope(session, workingDirectories);
				const peerSources = isAhpChatChannel(session) ? [] : this._openPeerChatSources(session, strategy === 'fileEditTracker' || useActiveTurnEdits);
				try {
					if (peerSources.length > 0) {
						const sources: ISessionDiffSource[] = [
							{ sessionUri: this._getTrackedDatabaseUri(session), db: sessionDatabase() },
							...peerSources.map(p => ({ sessionUri: p.sessionUri, db: p.ref.object })),
						];
						// TODO (debt): multi-chat always does a full recompute
						// (the incremental `changedTurnId`/`previousDiffs` path is
						// only used for single-chat below). A follow-up can make
						// `computeUnionedDiffs` incremental — see its doc comment
						// and the tracking issue.
						diffs = await computeUnionedDiffs(sources, this._diffComputeService, folderScope);
					} else {
						let incremental: IIncrementalDiffOptions | undefined;
						if (changedTurnId) {
							const previousDiffs = this._readPreviousChangesetDiffs(changesetUri);
							if (previousDiffs) {
								incremental = { changedTurnId, previousDiffs: [...previousDiffs] };
								incrementalUsed = true;
							}
						}
						diffs = await computeSessionDiffs(this._getTrackedDatabaseUri(session), sessionDatabase(), this._diffComputeService, incremental, folderScope);
						incrementalTrackerBaseline = true;
					}
				} finally {
					for (const peer of peerSources) {
						peer.ref.dispose();
					}
				}
			}

			const reviewed = kind === ChangesetKind.Branch
				? await this._computeReviewedInfo(session)
				: undefined;
			if (this._store.isDisposed) {
				return;
			}
			const currentWorkingDirectories = kind === 'session' && !isAhpChatChannel(session)
				? this._getSessionSummaryWorkingDirectories(session)
				: this._getEffectiveWorkingDirectories(session);
			if (workingDirectoriesInvalidated || !equals(workingDirectories, currentWorkingDirectories)) {
				this._restoreStaticChangesetStatus(changesetUri, statusBeforeCompute);
				outcome = 'preserved';
				return;
			}

			this._publishChangesetDiffs(session, changesetUri, diffs, reviewed);
			const folderFailures = branchResult?.kind === 'ready' ? branchResult.failures ?? [] : [];
			this._setChangesetFolderFailures(session, changesetUri, folderFailures);
			const published = this._stateManager.getChangesetState(changesetUri);
			if (incrementalTrackerBaseline && published) {
				this._incrementalTrackerBaselines.add(published.files);
			}
			if (kind === 'branch') {
				this._unavailableBranchOwners.delete(session);
				this._failedBranchOwners.delete(session);
				// A result that cannot be tied to the current fingerprint must not keep an older one, which a later state could
				// match; nor may a result with failed folders, so the next refresh computes them again.
				// Nor a result computed for another plan than the fingerprint's, such as a base branch that changed in between.
				const fingerprintOutdated = branchResult?.kind === 'ready' && !!branchResult.fingerprintOutdated;
				if (branchFingerprint !== undefined && !folderFailures.length && !fingerprintOutdated && forcedRefreshes === this._branchForcedRefreshes.get(session)) {
					this._branchDiffFingerprints.set(session, branchFingerprint);
				} else {
					this._branchDiffFingerprints.delete(session);
				}
			}
			fileCount = diffs.length;
			outcome = 'computed';

			if (kind === ChangesetKind.Session) {
				if (!isAhpChatChannel(session)) {
					this._publishDefaultChatChangesSummary(session);
				} else if (!this._chatOwnership.isRegisteredDefaultChat(session) && this._isChatChangesSummaryOwner(session)) {
					this._setChatChangesSummary(session, diffs);
				}
			}

			if (kind === ChangesetKind.Branch && !summaryInvalidated && summaryKind === ChangesetKind.Branch && summaryKind === getSummaryChangesetKind(this._stateManager.getSessionState(summarySession)?.config?.values)) {
				this._updateBranchSummary(summarySession);
			} else if (!isAhpChatChannel(session) && !summaryInvalidated && kind === summaryKind && kind === getSummaryChangesetKind(this._stateManager.getSessionState(session)?.config?.values)) {
				const changesSummary = computeChangesSummaryFromLiveState(this._stateManager.getChangesetState(changesetUri));
				if (changesSummary) {
					this.persistChangesSummary(session, changesSummary);
					this._stateManager.setSessionSummaryChanges(session, changesSummary);
				}
			}
		} catch (err) {
			if (!this._store.isDisposed) {
				this._logService.warn(`[AgentHostChangesetService] Failed to compute ${kind} diffs`, err);
				this._stateManager.dispatchServerAction(changesetUri, {
					type: ActionType.ChangesetStatusChanged,
					status: ChangesetStatus.Error,
					error: { errorType: 'computeFailed', message: err instanceof Error ? err.message : String(err) },
				});
			}
			outcome = 'error';
		} finally {
			if (kind === 'branch' && outcome !== 'computed') {
				this._branchDiffFingerprints.delete(session);
			}
			this._activeStaticComputes.delete(changesetUri);
			this._staticComputeResources.delete(computeDisposables);
			if (!this._store.isDisposed) {
				this._stateManager.onChangesetLivenessChanged();
				emitStaticTelemetry();
			}
		}
	}

	/**
	 * Refresh requests preserve their current files. Some refresh paths intentionally
	 * do not publish a replacement file list (for example, branch git
	 * diff is temporarily unavailable), so restore the previous non-computing
	 * status instead of leaving a stale cached snapshot stuck as Recomputing.
	 */
	private _restoreStaticChangesetStatus(changesetUri: ProtocolURI, previous: ChangesetState | undefined): void {
		if (!previous || previous.status === ChangesetStatus.Computing || previous.status === ChangesetStatus.Recomputing) {
			return;
		}
		if (this._hasChangesetStatus(changesetUri, previous.status, previous.status === ChangesetStatus.Error ? previous.error : undefined)) {
			return;
		}
		this._stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetStatusChanged,
			status: previous.status,
			...(previous.status === ChangesetStatus.Error ? { error: previous.error } : {}),
		});
	}

	/**
	 * Ends a computation that has no new result: restores an earlier ready or error result, and otherwise reports
	 * `message` as an error. Stored changeset diffs are not read back after a restart, so without an earlier result
	 * the changeset would otherwise stay computing.
	 */
	private _restoreOrEndStaticChangeset(changesetUri: ProtocolURI, previous: ChangesetState | undefined, message: string): void {
		if (previous?.status === ChangesetStatus.Ready || previous?.status === ChangesetStatus.Error) {
			this._restoreStaticChangesetStatus(changesetUri, previous);
			return;
		}
		const error = { errorType: 'computeFailed', message };
		if (this._hasChangesetStatus(changesetUri, ChangesetStatus.Error, error)) {
			return;
		}
		this._logService.warn(`[AgentHostChangesetService] ${changesetUri} has no result and no earlier one to keep: ${message}`);
		this._stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetStatusChanged,
			status: ChangesetStatus.Error,
			error,
		});
	}

	private _hasChangesetStatus(changesetUri: ProtocolURI, status: ChangesetStatus, error: ChangesetState['error']): boolean {
		const current = this._stateManager.getChangesetState(changesetUri);
		return current?.status === status && current.error?.errorType === error?.errorType && current.error?.message === error?.message;
	}

	/**
	 * Reads the previous diff list back out of the changeset state so the
	 * incremental aggregator can avoid recomputing files that haven't
	 * changed.
	 */
	private _readPreviousChangesetDiffs(changesetUri: ProtocolURI): readonly ISessionFileDiff[] | undefined {
		const state = this._stateManager.getChangesetState(changesetUri);
		if (!state || state.files.length === 0 || !this._incrementalTrackerBaselines.has(state.files)) {
			return undefined;
		}
		return state.files.map(f => f.edit);
	}

	/**
	 * Translates the new file list into a sequence of changeset/* actions
	 * (fileSet, fileRemoved) and moves the changeset to `ready` once the
	 * fresh file list has been applied.
	 */
	private _publishChangesetDiffs(session: ProtocolURI, changesetUri: ProtocolURI, diffs: readonly ISessionFileDiff[], reviewed?: { readonly repoRoot: URI; readonly paths: ReadonlySet<string> }, getFileDetails?: (edit: ISessionFileDiff) => Pick<ChangesetFile, 'nonce' | 'status'>): void {
		// Get the available operations for this changeset. This call assumes that at this point
		// the git state of the session is up-to-date as it is being used to determine the available
		// operations. Long term this should be replaced with a more robust mechanism.
		const operations = this._changesetOperationService.getOperations(session, changesetUri);

		const files: ChangesetFile[] = [];
		for (const edit of diffs) {
			const id = edit.after?.uri ?? edit.before?.uri;
			if (!id) {
				continue;
			}
			const details = getFileDetails?.(edit);
			if (reviewed) {
				const relPath = relativePath(reviewed.repoRoot, URI.parse(id));
				files.push({
					id, edit,
					reviewed: relPath
						? reviewed.paths.has(relPath)
						: false,
					...details,
				});
			} else {
				files.push({ id, edit, ...details });
			}
		}

		this._stateManager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetContentChanged,
			files: files.map(withLegacyChangesetFile),
			operations: operations
				? [...operations]
				: undefined,
		});

		// Move the changeset out of `computing` (or out of an earlier error)
		// now that we have a fresh, complete file list.
		const status = this._stateManager.getChangesetState(changesetUri)?.status;
		if (status !== ChangesetStatus.Ready) {
			this._stateManager.dispatchServerAction(changesetUri, {
				type: ActionType.ChangesetStatusChanged,
				status: ChangesetStatus.Ready,
			});
		}
	}

	/**
	 * Opens the databases for every non-default (peer) chat in a multi-chat
	 * session. Each peer chat records its file edits into its own database
	 * keyed by the chat URI, so the session changeset must union those
	 * databases with the session DB. Returns an empty array for single-chat
	 * sessions. Callers MUST dispose every returned `ref`.
	 */
	private _openPeerChatSources(session: ProtocolURI, requireAllSources = false): { sessionUri: ProtocolURI; chat: ProtocolURI; ref: ReturnType<ISessionDataService['openDatabase']> }[] {
		const chats = this._stateManager.getSessionState(session)?.chats ?? [];
		const sources: { sessionUri: ProtocolURI; chat: ProtocolURI; ref: ReturnType<ISessionDataService['openDatabase']> }[] = [];
		for (const chat of chats) {
			if (this._chatOwnership.isDefaultChat(session, chat.resource)) {
				continue;
			}
			try {
				const storage = this._getTrackedDatabaseUri(chat.resource);
				const ref = this._sessionDataService.openDatabase(URI.parse(storage));
				sources.push({ sessionUri: storage, chat: chat.resource, ref });
			} catch (err) {
				this._logService.warn(`[AgentHostChangesetService] Failed to open peer chat database for session changes: ${chat.resource}`, err);
				if (requireAllSources) {
					for (const source of sources) {
						source.ref.dispose();
					}
					throw err;
				}
			}
		}
		return sources;
	}

	/**
	 * Returns the latest completed attributable turn across chats, whose
	 * checkpoint represents the session's shared working tree.
	 */
	private _latestTurnIdAcrossChats(session: ProtocolURI): ILatestChatTurn | undefined {
		return this._latestTurnIdsAcrossChats(session)[0];
	}

	private _latestTurnIdsAcrossChats(session: ProtocolURI): readonly ILatestChatTurn[] {
		const sessionState = this._stateManager.getSessionState(session);
		if (!sessionState) {
			return [];
		}
		if (isAhpChatChannel(session)) {
			const turnId = lastAttributableTurnId(sessionState.turns);
			return turnId ? [{ chat: URI.parse(session), turnId }] : [];
		}

		const chats = sessionState.chats ?? [];
		if (chats.length <= 1) {
			const turnId = lastAttributableTurnId(sessionState.turns);
			return turnId ? [{ chat: chats.length === 1 ? URI.parse(chats[0].resource) : undefined, turnId }] : [];
		}

		const turns: { readonly chat: URI; readonly id: string; readonly completedAt: string }[] = [];
		for (const chat of chats) {
			const chatTurns = this._chatOwnership.isDefaultChat(session, chat.resource)
				? sessionState.turns
				: this._stateManager.getChatState(chat.resource)?.turns;
			const lastTurn = chatTurns?.findLast(turn => !isHostNoticeTurn(turn));
			if (!lastTurn) {
				continue;
			}
			const completedAt = lastTurn.startedAt
				? addMillisecondsToTimestamp(lastTurn.startedAt, lastTurn.duration ?? 0)
				: chat.modifiedAt;
			turns.push({ chat: URI.parse(chat.resource), id: lastTurn.id, completedAt });
		}
		return turns.sort((a, b) => b.completedAt.localeCompare(a.completedAt)).map(turn => ({ chat: turn.chat, turnId: turn.id }));
	}

	/** Computes Session Changes between the baseline and latest turn checkpoints. */
	private async _tryComputeSessionGitDiffs(session: ProtocolURI, strategy: 'auto' | 'git'): Promise<readonly ISessionFileDiff[] | undefined> {
		const workingDirectory = this._stateManager.getSessionState(session)?.workingDirectories?.[0];
		if (!workingDirectory) {
			return undefined;
		}

		let workingDirectoryUri: URI;
		try {
			workingDirectoryUri = URI.parse(workingDirectory);
		} catch {
			return undefined;
		}

		const latestTurn = this._latestTurnIdAcrossChats(session);
		if (!latestTurn) {
			return undefined;
		}

		const sessionUri = URI.parse(this._containingSessionUri(session));
		const [baseline, pair] = await Promise.all([
			this._checkpointService.getBaselineCheckpoint(sessionUri),
			this._checkpointService.getTurnCheckpointPair(sessionUri, latestTurn.chat, latestTurn.turnId),
		]);
		if (!baseline || !pair) {
			return undefined;
		}

		try {
			return await this._gitService.computeFileDiffsBetweenRefs(workingDirectoryUri, {
				sessionUri: session,
				fromRef: baseline,
				toRef: pair.current
			});
		} catch (err) {
			if (strategy === 'git') {
				throw err;
			}
			this._logService.warn('[AgentHostChangesetService] git-driven session diff computation failed; falling back to edit-tracker', err);
			return undefined;
		}
	}

	/**
	 * Resolves the Branch Changes base branch exactly as recorded, reused by the
	 * diff computation and the review-status lookup so both are keyed on the
	 * same baseline.
	 */
	private async _resolveBranchBaseBranch(session: ProtocolURI): Promise<string | undefined> {
		const scope = resolveBranchChangesetScopeForOwner(this._stateManager, session);
		// A folder of the session on its own is diffed against its own base, not the conversation's folder's.
		if (scope && isFolderOnlyScope(this._stateManager, scope)) {
			return getDiffBaseBranch(readSessionFolderScopeGitState(this._stateManager, scope));
		}
		const source = scope?.sourceUri ?? session;
		const snapshot = await this._sessionStateStore.load(URI.parse(this._containingSessionUri(source)));
		return this._getBranchBaseBranch(source, snapshot);
	}

	/** Selects the persisted folder base before the Git-state fallback for both the catalogue and diff computation. */
	private _getBranchBaseBranch(source: ProtocolURI, snapshot: ISessionStateSnapshot | undefined): string | undefined {
		const isSessionFolder = resolveGitHubStateFolder(this._stateManager, source).isSessionFolder;
		const sourceIsDefaultChat = this._chatOwnership.isRegisteredDefaultChat(source);
		const persistedBaseBranch = snapshot && (!sourceIsDefaultChat || isSessionFolder)
			? readSessionBaseBranch(snapshot, sourceIsDefaultChat ? undefined : source)
			: undefined;
		const gitStateBaseBranch = this._gitStateService.getSessionGitState?.(source)?.baseBranchRef
			?? (isSessionFolder && (!isAhpChatChannel(source) || sourceIsDefaultChat)
				? readSessionGitState(this._stateManager.getSessionState(this._containingSessionUri(source))?._meta)?.baseBranchRef
				: undefined);
		if (!persistedBaseBranch && gitStateBaseBranch) {
			this._logService.debug(`[AgentHostChangesetService] Using _meta.git base branch fallback for Branch Changes in ${source}: ${gitStateBaseBranch}`);
		}
		return persistedBaseBranch || gitStateBaseBranch;
	}

	/**
	 * Computes the reviewed-paths overlay for the Branch changeset: the
	 * repository root (used to key file ids to repo-relative paths) and the set
	 * of reviewed repo-relative paths. Returns `undefined` when the session has
	 * no git working directory (review status is then simply omitted).
	 */
	private async _computeReviewedInfo(session: ProtocolURI): Promise<{ readonly repoRoot: URI; readonly paths: ReadonlySet<string> } | undefined> {
		const workingDirectory = this._getEffectiveWorkingDirectories(session)?.[0];
		if (!workingDirectory) {
			return undefined;
		}

		let workingDirectoryUri: URI;
		try {
			workingDirectoryUri = URI.parse(workingDirectory);
		} catch {
			return undefined;
		}

		const repoRoot = await this._gitService.getRepositoryRoot(workingDirectoryUri);
		if (!repoRoot) {
			return undefined;
		}

		const baseBranch = await this._resolveBranchBaseBranch(session);
		const paths = await this._reviewService.getReviewedPaths(session, workingDirectoryUri, baseBranch);

		return { repoRoot, paths };
	}
}
