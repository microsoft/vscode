/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals as objectEquals } from '../../../base/common/objects.js';
import { isEqual } from '../../../base/common/resources.js';
import { isDefined } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { Emitter } from '../../../base/common/event.js';
import { ILogService } from '../../log/common/log.js';
import { IAgentHostGitStateService, IDraftPullRequestCheckout, IPullRequestLookupFailure, IRefreshSessionGitStateOptions, IRecordedPullRequestAssociationResult, META_GIT_DATA_STATE, META_GIT_STATE, META_GITHUB_DATA_STATE, META_PENDING_RECORDED_PULL_REQUESTS, META_SOURCE_CONTROL_STATE } from '../common/agentHostGitStateService.js';
import { AgentHostAutoAttachPullRequestsConfigKey, platformRootSchema } from '../common/agentHostSchema.js';
import { AgentHostAutoAttachPullRequestsSettingId } from '../common/agentService.js';
import { CopilotCliVSCodeAssignmentContextKey } from '../common/copilotCliConfig.js';
import { logSettingExperimentTrigger } from '../../telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { getSessionRelatedPullRequestUrls, isAhpChatChannel, ISessionGitHubState, ISessionWithDefaultChat, parseSubagentSessionUri, readFolderGitHubState, readFolderScopeGitState, readSessionGitData, readSessionGitHubData, readSessionGitState, readSessionSourceControlState, SessionLifecycle, SessionSourceControlOutcome, withInitialSessionPullRequest, withMostRecentRelatedSessionPullRequest, withMostRecentSessionPullRequest, withFolderGitHubState, withFolderScopeGitState, withSessionGitState, withSessionSourceControlState, type ISessionGitState, type ISessionSourceControlState, type SessionSummaryMeta } from '../common/state/sessionState.js';
import { BaseBranch, IAgentHostGitService } from '../common/agentHostGitService.js';
import { ActionType } from '../common/state/sessionActions.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { IAgentHostSessionStateStore, SessionStateMirrorFlush } from '../common/agentHostSessionStateStore.js';
import { getEffectiveWorkingDirectories, IAgentConfigurationService } from './agentConfigurationService.js';
import { PullRequestSummary } from '../../github/common/core/pullRequests.js';
import { getPullRequestUrlKey } from '../../github/common/githubUrls.js';
import { GitHubRequestError } from '../../github/common/githubTypes.js';
import { IAgentHostGitHubService } from './agentHostGitHubService.js';
import { IAgentHostGitHubEndpointService } from './agentHostGitHubEndpointService.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { DeferredPromise, SequencerByKey, disposableTimeout } from '../../../base/common/async.js';
import { isCancellationError } from '../../../base/common/errors.js';
import { SessionConfigKey } from '../common/sessionConfigKeys.js';
import { IAgentHostAuthenticationService } from './agentHostAuthenticationService.js';
import { AgentHostPullRequestAssociationResolver } from './agentHostPullRequestAssociationResolver.js';
import { isFolderOnlyScope, isSessionChatInFolder, resolveBranchChangesetScopeForOwner, resolveBranchChangesetScopeForSource, resolveGitHubStateFolder, type IGitHubStateFolder } from './agentHostBranchChangesetScope.js';
import { getWorkingDirectoryKey, getWorkingDirectoryScopeId } from '../common/agentHostWorkingDirectories.js';
import { parseFolderChangesetOwnerUri } from '../common/changesetUri.js';
import { readSessionNonRepositoryFolders, withSessionNonRepositoryFolders } from '../common/meta/agentSessionNonRepositoryFoldersMeta.js';
import { readSessionRepositories, withSessionRepositories, type ISessionRepositoryEntry } from '../common/meta/agentSessionRepositoriesMeta.js';
import { readSessionArtifacts, SessionArtifactType } from '../common/sessionArtifacts.js';
import { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';
import { isAuthRequiredError, type IAgentHostCredentialSource } from '../common/agentHostCredentials.js';

interface IRepositoryCredentialContext {
	readonly key: string;
	readonly source: IAgentHostCredentialSource | undefined;
	readonly sponsorUnavailable?: boolean;
	/** The caller passed the credential source, rather than it being looked up for the key. */
	readonly explicit?: boolean;
}

// We want to ensure that we refresh the git state at most every 5 seconds in
// order to avoid excessive git operations and excessive traffic between the
// server and the client(s).
const GIT_STATE_REFRESH_COOLDOWN_MS = 5_000;

/** Every refresh request of one key made since its lane's current read started, merged into the next read. */
interface IPendingGitStateRefresh {
	readonly credentials: IRepositoryCredentialContext;
	/** Announce even when nothing changed, and never share a read that started before the request. */
	readonly force: boolean;
	/** Start as soon as no read of the key runs, without waiting out the cooldown. */
	readonly immediate: boolean;
	/** Completes once the read that serves these requests has published what it read. */
	readonly done: DeferredPromise<void>;
}

/** The refreshes of one key: its current read or cooldown, and the requests waiting for the next read. A key without a lane is idle. */
interface IGitStateRefreshLane {
	phase: { readonly kind: 'reading' } | { readonly kind: 'coolingDown'; readonly timer: IDisposable };
	pending: IPendingGitStateRefresh | undefined;
}

const PULL_REQUEST_CREATION_CLOCK_SKEW_MS = 5 * 60_000;
/** The most Git state reads a refresh makes, in parallel, for a session's folders other than its first and the repositories found in its folders. */
const MAX_ADDITIONAL_FOLDER_GIT_READS = 16;
/** The most folders of a session whose repositories a discovery finds. */
const MAX_DISCOVERED_FOLDERS = 16;
interface IPendingRecordedPullRequest {
	readonly chat: string;
	readonly folderKey: string;
	readonly workingDirectory: string;
	readonly url: string;
	readonly owner: string;
	readonly repo: string;
	readonly branchName: string;
}

export class AgentHostGitStateService extends Disposable implements IAgentHostGitStateService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidRefreshSessionGitState = this._register(new Emitter<string>());
	readonly onDidRefreshSessionGitState = this._onDidRefreshSessionGitState.event;

	private readonly _onDidChangeSessionGitHubState = this._register(new Emitter<string>());
	readonly onDidChangeSessionGitHubState = this._onDidChangeSessionGitHubState.event;

	/** Refresh lanes of the keys whose Git state is being read or cooling down. */
	private readonly _gitStateRefreshLanes = new Map<string, IGitStateRefreshLane>();
	/** Reads of a folder's Git state in flight, by folder and base branch. */
	private readonly _gitStateReads = new Map<string, Promise<ISessionGitState | undefined>>();
	/** Keys whose first refresh has been announced, with their containing session. */
	private readonly _announcedGitStateRefreshes = new Map<string, string>();
	private readonly _gitStateSaves = new SequencerByKey<string>();

	/**
	 * Serializes pull request lookups per session so overlapping triggers (turn
	 * completion, session restore, a refresh observing a branch change) issue at
	 * most one GitHub request at a time and observe each other's writes.
	 */
	private readonly _pullRequestSequencer = new SequencerByKey<string>();
	/** Serializes GitHub state saves per session so the persisted folder map is never older than a previous save. */
	private readonly _gitHubStateSaves = new SequencerByKey<string>();
	private readonly _pendingPullRequestWrites = new SequencerByKey<string>();
	private readonly _pendingPullRequests = new Map<string, Promise<readonly IPendingRecordedPullRequest[]>>();
	/** The pull requests whose head branch the Checkout operation of a draft checked out in its folder, by session. */
	private readonly _draftPullRequestCheckouts = new Map<string, IDraftPullRequestCheckout>();
	private readonly _unavailableCredentialSessions = new Map<string, string>();
	private readonly _pullRequestAssociationResolver: AgentHostPullRequestAssociationResolver;
	/** Set while a lookup reached the auto-attach experiment's divergence before the assignment context arrived. */
	private _autoAttachExperimentTriggerPending = false;

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@IAgentHostGitHubService private readonly _gitHubService: IAgentHostGitHubService,
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
		@IAgentHostGitHubEndpointService private readonly _gitHubEndpointService: IAgentHostGitHubEndpointService,
		@ILogService private readonly _logService: ILogService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
	) {
		super();

		this._pullRequestAssociationResolver = this._register(new AgentHostPullRequestAssociationResolver(this._gitService, _gitHubService, this._logService));
		// Reads in flight finish and complete their own requests; those waiting for a later read complete without one.
		this._register(toDisposable(() => {
			for (const lane of this._gitStateRefreshLanes.values()) {
				if (lane.phase.kind === 'coolingDown') {
					lane.phase.timer.dispose();
				}
				lane.pending?.done.complete();
			}
			this._gitStateRefreshLanes.clear();
		}));
		this._register(this._stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.SessionChatRemoved) {
				this._announcedGitStateRefreshes.delete(envelope.action.chat);
			}
		}));
		this._register(this._stateManager.onDidRemoveSession(sessionKey => {
			this._pullRequestAssociationResolver.removeSession(sessionKey);
			this._discoveredRepositories.delete(sessionKey);
			this._repositoryDiscoveries.delete(sessionKey);
			this._pendingRepositoryDiscoveries.delete(sessionKey);
			this._recordedAdditionalFolders.delete(sessionKey);
			this._repositoryGenerations.delete(sessionKey);
			this._pendingPullRequests.delete(sessionKey);
			this._draftPullRequestCheckouts.delete(sessionKey);
			for (const [key, session] of this._announcedGitStateRefreshes) {
				if (key === sessionKey || session === sessionKey) {
					this._announcedGitStateRefreshes.delete(key);
				}
			}
			for (const [key, session] of this._unavailableCredentialSessions) {
				if (session === sessionKey) {
					this._unavailableCredentialSessions.delete(key);
				}
			}
		}));

		let automaticPullRequestAttachmentEnabled = this._isAutomaticPullRequestAttachmentEnabled();
		this._register(this._configurationService.onDidRootConfigChange(() => {
			if (this._autoAttachExperimentTriggerPending) {
				// Deferred so that the listener installing the forwarded assignment context on telemetry runs first.
				queueMicrotask(() => {
					if (this._autoAttachExperimentTriggerPending && !this._store.isDisposed) {
						this._reportAutoAttachExperimentTrigger();
					}
				});
			}
			const nextEnabled = this._isAutomaticPullRequestAttachmentEnabled();
			if (automaticPullRequestAttachmentEnabled === nextEnabled) {
				return;
			}
			automaticPullRequestAttachmentEnabled = nextEnabled;
			this._pullRequestAssociationResolver.resetRestrictedState();
			for (const sessionKey of this._stateManager.getSessionUris()) {
				void this._queuePullRequestLookup(sessionKey).catch(error => {
					this._logService.warn(`[AgentHostGitStateService][attachSessionGitHubPullRequest] Failed to reconcile pull request setting for ${sessionKey}`, error);
				});
			}
		}));
	}

	async attachSessionGitHubPullRequest(sessionKey: string, source?: IAgentHostCredentialSource): Promise<IPullRequestLookupFailure | void> {
		const folderOnly = this._resolveFolderOnlyOwner(sessionKey);
		if (folderOnly) {
			return this._attachFolderOnlyGitHubPullRequest(folderOnly, this._captureCredentials(folderOnly.sessionUri, source));
		}
		const credentials = this._captureCredentials(sessionKey, source);
		await this._refreshSessionGitState(sessionKey, credentials);
		if (isAhpChatChannel(sessionKey) && !this._chatOwnership.isRegisteredDefaultChat(sessionKey)) {
			const folder = resolveGitHubStateFolder(this._stateManager, sessionKey);
			if (folder.folderKey !== undefined) {
				return this._queueFolderPullRequestLookup(folder, credentials);
			}
		}
		const sessionUri = isAhpChatChannel(sessionKey) ? resolveGitHubStateFolder(this._stateManager, sessionKey).sessionUri : sessionKey;
		return this._queuePullRequestLookup(sessionUri, credentials);
	}

	/**
	 * Queues a pull request lookup on the session's sequencer so overlapping
	 * triggers (turn completion, session restore, a refresh observing a branch
	 * change) issue at most one GitHub request at a time.
	 */
	private _queuePullRequestLookup(sessionKey: string, credentials = this._captureCredentials(sessionKey)): Promise<IPullRequestLookupFailure | void> {
		return this._pullRequestSequencer.queue(sessionKey, () => this._attachSessionGitHubPullRequest(sessionKey, credentials));
	}

	private async _attachSessionGitHubPullRequest(sessionKey: string, credentials: IRepositoryCredentialContext): Promise<IPullRequestLookupFailure | void> {
		if (credentials.sponsorUnavailable) {
			return;
		}
		const state = this._getStateForGitScope(sessionKey);
		if (!state) {
			return;
		}

		// New session
		if (state.lifecycle !== SessionLifecycle.Ready) {
			return;
		}

		// GitHub state
		const gitHubState = this.getGitHubState(sessionKey);
		if (!gitHubState?.owner || !gitHubState?.repo) {
			return;
		}

		// Git state
		const gitState = readSessionGitState(state._meta);
		const branchName = gitState?.branchName;

		// Automatic association looks up the pull request of a branch other than the base, unless an
		// explicitly associated one is already resolved, which restricted association keeps as well.
		// Restricted association also drops pull requests that are not artifacts or explicitly associated.
		const lookupDiverges = !!branchName && branchName !== gitState?.baseBranchName && !this._pullRequestAssociationResolver.hasExplicitCurrentPullRequest(state._meta, gitHubState, branchName);
		if (lookupDiverges || this._pullRequestAssociationResolver.wouldRestrictPullRequests(state._meta, gitHubState)) {
			this._reportAutoAttachExperimentTrigger();
		}

		if (!this._isAutomaticPullRequestAttachmentEnabled()) {
			try {
				const result = await this._pullRequestAssociationResolver.reconcileRestricted({
					sessionKey,
					credentialSource: credentials.source,
					credentialSession: credentials.key,
					sessionState: state,
					gitHubState,
					gitState,
					hasGitHubToken: () => !!this._getGitHubAuthToken(credentials),
					getCurrentSessionState: () => this._getStateForGitScope(sessionKey),
					isRestrictedMode: () => !this._isAutomaticPullRequestAttachmentEnabled(),
				});
				if (result.kind === 'retry') {
					void this._queuePullRequestLookup(sessionKey, credentials);
					return;
				}
				if (result.changed) {
					await this._replaceSessionGitHubState(sessionKey, result.gitHubState);
				}
				if (result.kind === 'failed') {
					this._logService.warn(`[AgentHostGitStateService][attachSessionGitHubPullRequest] Failed to reconcile artifact pull requests for ${sessionKey}`, result.error);
					return toPullRequestLookupFailure(result.error);
				}
			} catch (error) {
				this._logService.warn(`[AgentHostGitStateService][attachSessionGitHubPullRequest] Failed to reconcile artifact pull requests for ${sessionKey}`, error);
				return toPullRequestLookupFailure(error);
			}
			return;
		}
		this._pullRequestAssociationResolver.removeSession(sessionKey);
		if (!branchName || (branchName === gitState?.baseBranchName)) {
			return;
		}

		// A pull request is always tied to a branch: only stop looking once we
		// know a pull request for the branch that is currently checked out.
		// State persisted before pull requests were tracked per branch records
		// no branch, so its pull request is verified against the current branch
		// rather than assumed to belong to it.
		if (gitHubState.pullRequestBranchName === branchName) {
			return;
		}

		try {
			const authToken = this._getGitHubAuthToken(credentials);
			if (!authToken) {
				return;
			}

			const pr = await this._pullRequestAssociationResolver.resolveForCheckout(state, gitHubState.owner, gitHubState.repo, gitState, branchName, undefined, undefined, false, credentials.source, credentials.source ? credentials.key : undefined);
			const currentBranchName = readSessionGitState(this._stateManager.getSessionState(sessionKey)?._meta)?.branchName;
			if (currentBranchName !== branchName) {
				return;
			}

			const currentState = this._getStateForGitScope(sessionKey);
			if (!currentState) {
				return;
			}
			const currentGitHubState = this.getGitHubState(sessionKey);
			if (!pr?.html_url) {
				if (this._isFolderSession(currentState, currentGitHubState) && currentGitHubState?.initialPullRequestUrls === undefined) {
					await this.setSessionGitHubState(sessionKey, withInitialSessionPullRequest(currentGitHubState));
				}
				this._logService.trace(`[AgentHostGitStateService][attachSessionGitHubPullRequest] No pull request found for ${sessionKey} on branch ${branchName}`);
				return;
			}

			let nextGitHubState = withMostRecentSessionPullRequest(currentGitHubState, pr.html_url, branchName);
			if (this._shouldAddToFolderBaseline(sessionKey, currentState, currentGitHubState, pr)) {
				nextGitHubState = {
					...nextGitHubState,
					...withInitialSessionPullRequest(currentGitHubState, pr.html_url),
				};
			} else if (this._isFolderSession(currentState, currentGitHubState) && currentGitHubState?.initialPullRequestUrls === undefined) {
				nextGitHubState = {
					...nextGitHubState,
					...withInitialSessionPullRequest(currentGitHubState),
				};
			}
			await this.setSessionGitHubState(sessionKey, nextGitHubState);
		} catch (error) {
			this._logService.warn(`[AgentHostGitStateService][attachSessionGitHubPullRequest] Failed to find pull request for ${sessionKey}`, error);
			return toPullRequestLookupFailure(error);
		}
	}

	/**
	 * The session and root of the folder-only scope (see `isFolderOnlyScope`) that a folder changeset owner URI names,
	 * other than the session's first folder, or `undefined` for any other key. Its session's refresh records the
	 * folder's Git state, GitHub repository and pull request, under the scope of the root alone.
	 */
	private _resolveFolderOnlyOwner(key: string): { readonly sessionUri: string; readonly root: string } | undefined {
		const owner = parseFolderChangesetOwnerUri(key);
		const scope = owner ? resolveBranchChangesetScopeForOwner(this._stateManager, key) : undefined;
		const root = scope?.workingDirectories.length === 1 ? scope.workingDirectories[0] : undefined;
		return owner && scope && root !== undefined && isFolderOnlyScope(this._stateManager, scope)
			&& root !== this._stateManager.getSessionSummary(owner.sessionUri)?.workingDirectories?.[0]
			? { sessionUri: owner.sessionUri, root }
			: undefined;
	}

	/**
	 * Refreshes a folder-only scope through its session, then looks up the pull request of the folder's branch.
	 * @returns Why looking up the pull request failed, if it did, as for a chat's folder.
	 */
	private async _attachFolderOnlyGitHubPullRequest(folderOnly: { readonly sessionUri: string; readonly root: string }, credentials: IRepositoryCredentialContext): Promise<IPullRequestLookupFailure | void> {
		await this._refreshSessionGitState(folderOnly.sessionUri, credentials);
		const gitState = readFolderScopeGitState(this._stateManager.getSessionState(folderOnly.sessionUri)?._meta, getWorkingDirectoryScopeId([folderOnly.root]));
		if (credentials.sponsorUnavailable || !gitState) {
			return;
		}
		const folder = { sessionUri: folderOnly.sessionUri, sourceUri: folderOnly.sessionUri, folderKey: getWorkingDirectoryKey(folderOnly.root), isSessionFolder: false, workingDirectory: folderOnly.root };
		return this._pullRequestSequencer.queue(`${folder.sessionUri}#${folder.folderKey}`, () => this._attachAdditionalFolderPullRequest(folder, gitState, credentials));
	}

	/** Queues a pull request lookup for a folder other than the session folder. */
	private _queueFolderPullRequestLookup(folder: IGitHubStateFolder, credentials = this._captureCredentials(folder.sessionUri)): Promise<IPullRequestLookupFailure | void> {
		return this._pullRequestSequencer.queue(`${folder.sessionUri}#${folder.folderKey}`, () => this._attachFolderGitHubPullRequest(folder, credentials));
	}

	/**
	 * Associates the pull request of the current branch of a folder other than
	 * the session folder. Restricted mode reconciles only the session folder;
	 * other folders rely on the pull requests created from them.
	 */
	private async _attachFolderGitHubPullRequest(folder: IGitHubStateFolder, credentials: IRepositoryCredentialContext): Promise<IPullRequestLookupFailure | void> {
		if (credentials.sponsorUnavailable) {
			return;
		}
		const state = this._stateManager.getSessionState(folder.sessionUri);
		if (state?.lifecycle !== SessionLifecycle.Ready) {
			return;
		}
		const gitHubState = this.getGitHubState(folder.sourceUri);
		const gitState = this.getSessionGitState(folder.sourceUri);
		const branchName = gitState?.branchName;
		if (!gitHubState?.owner || !gitHubState.repo || !branchName || branchName === gitState?.baseBranchName) {
			return;
		}
		// Restricted association leaves other folders alone, so only a lookup that automatic association makes diverges.
		if (gitHubState.pullRequestBranchName === branchName) {
			return;
		}
		this._reportAutoAttachExperimentTrigger();
		if (!this._isAutomaticPullRequestAttachmentEnabled()) {
			return;
		}

		try {
			const authToken = this._getGitHubAuthToken(credentials);
			if (!authToken) {
				return;
			}
			const workingDirectory = folder.workingDirectory;
			const pr = await this._pullRequestAssociationResolver.resolveForCheckout(state, gitHubState.owner, gitHubState.repo, gitState, branchName, undefined, workingDirectory, false, credentials.source, credentials.source ? credentials.key : undefined);
			if (!pr?.html_url || this.getSessionGitState(folder.sourceUri)?.branchName !== branchName) {
				return;
			}
			const currentGitHubState = this.getGitHubState(folder.sourceUri);
			let nextGitHubState = withMostRecentSessionPullRequest(currentGitHubState, pr.html_url, branchName);
			// Other folders are user-selected existing checkouts rather than
			// newly-created isolated worktrees, so they intentionally baseline
			// pre-existing pull requests like folder-isolated session folders.
			if (this._predatesSession(folder.sessionUri, pr)) {
				nextGitHubState = { ...nextGitHubState, ...withInitialSessionPullRequest(currentGitHubState, pr.html_url) };
			}
			await this.setSessionGitHubState(folder.sourceUri, nextGitHubState);
		} catch (error) {
			this._logService.warn(`[AgentHostGitStateService][attachFolderGitHubPullRequest] Failed to find pull request for ${folder.sourceUri}`, error);
			return toPullRequestLookupFailure(error);
		}
	}

	/** Whether a pull request was created before the session started, so the session inherited it. */
	private _predatesSession(sessionKey: string, pullRequest: PullRequestSummary): boolean {
		const createdAt = Date.parse(pullRequest.created_at ?? '');
		if (!Number.isFinite(createdAt)) {
			return false;
		}
		const sessionStart = Date.parse(this._stateManager.getSessionSummary(sessionKey)?.createdAt ?? '');
		return !Number.isNaN(sessionStart) && createdAt < sessionStart - PULL_REQUEST_CREATION_CLOCK_SKEW_MS;
	}

	private _isAutomaticPullRequestAttachmentEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostAutoAttachPullRequestsConfigKey) !== false;
	}

	/**
	 * Reports where automatic and restricted pull request association diverge. Agent host
	 * telemetry only carries the assignment context that ExP attributes the event by once the
	 * workbench has forwarded it, so until then the trigger stays pending.
	 */
	private _reportAutoAttachExperimentTrigger(): void {
		this._autoAttachExperimentTriggerPending = typeof this._configurationService.getRootConfigValues?.()[CopilotCliVSCodeAssignmentContextKey] !== 'string';
		if (!this._autoAttachExperimentTriggerPending) {
			logSettingExperimentTrigger(this._telemetryService, AgentHostAutoAttachPullRequestsSettingId);
		}
	}

	private _captureCredentials(key: string, source?: IAgentHostCredentialSource): IRepositoryCredentialContext {
		const session = isAhpChatChannel(key) ? this._chatOwnership.getChatOwner(key) ?? key : key;
		try {
			const captured = this._gitHubService.captureSessionCredentialSource(key, source, session);
			this._unavailableCredentialSessions.delete(key);
			return { key, source: captured, explicit: source !== undefined };
		} catch (error) {
			if (source || !isAuthRequiredError(error)) {
				this._logService.error(`[AgentHostGitStateService] Failed to capture credentials for ${key}`, error);
				throw error;
			}
			if (!this._unavailableCredentialSessions.has(key)) {
				this._logService.info(`[AgentHostGitStateService] GitHub lookup skipped for isolated session: sponsor unavailable, key=${key}`);
			}
			this._unavailableCredentialSessions.set(key, session);
			return {
				key,
				source: {
					principal: this._authenticationService.getSessionCredentialPrincipal(key) ?? this._authenticationService.getSessionCredentialPrincipal(session),
					getCredential: () => undefined,
				},
				sponsorUnavailable: true,
			};
		}
	}

	private _getGitHubAuthToken(credentials: IRepositoryCredentialContext): string | undefined {
		const repoResource = this._gitHubEndpointService.getRepoResource();
		return this._authenticationService.getAuthToken({
			session: credentials.key,
			resource: repoResource.resource,
			scopes: repoResource.scopes_supported,
		}, credentials.source);
	}

	private _shouldAddToFolderBaseline(sessionKey: string, state: ISessionWithDefaultChat, gitHubState: ISessionGitHubState | undefined, pullRequest: PullRequestSummary): boolean {
		if (!this._isFolderSession(state, gitHubState) || getSessionRelatedPullRequestUrls(gitHubState).some(url => url.toLowerCase() === pullRequest.html_url.toLowerCase())) {
			return false;
		}
		const createdAt = Date.parse(pullRequest.created_at ?? '');
		if (Number.isFinite(createdAt)) {
			const sessionStart = Date.parse(this._stateManager.getSessionSummary(sessionKey)?.createdAt ?? '');
			return Number.isNaN(sessionStart) || createdAt < sessionStart - PULL_REQUEST_CREATION_CLOCK_SKEW_MS;
		}
		return gitHubState?.initialPullRequestUrls === undefined;
	}

	private _isFolderSession(state: ISessionWithDefaultChat, gitHubState: ISessionGitHubState | undefined): boolean {
		return state.config?.values[SessionConfigKey.Isolation] === 'folder'
			|| gitHubState?.initialPullRequestUrls !== undefined;
	}

	private _getStateForGitScope(key: string): ISessionWithDefaultChat | undefined {
		const state = this._stateManager.getSessionState(key);
		return state && !isAhpChatChannel(key)
			? { ...state, workingDirectories: this._stateManager.getSessionSummary(key)?.workingDirectories }
			: state;
	}

	/**
	 * The directory a refresh of a key reads: its primary working directory, or, for a subagent session without one
	 * of its own, the one its parent session's default chat works in. A chat whose state is not restored yet reads the
	 * folder its catalog entry records.
	 */
	private _resolveGitStateWorkingDirectory(key: string): string | undefined {
		if (isAhpChatChannel(key)) {
			// Before its state is restored, a chat's folders are those recorded in its catalog entry, not its session's.
			return getEffectiveWorkingDirectories(this._stateManager, key)?.[0];
		}
		const workingDirectory = this._getStateForGitScope(key)?.workingDirectories?.[0];
		if (workingDirectory !== undefined) {
			return workingDirectory;
		}
		const subagent = parseSubagentSessionUri(key);
		if (!subagent) {
			return undefined;
		}
		// A subagent works where its parent's default chat does, which can be a worktree the parent's summary does not name.
		const parent = subagent.parentSession.toString();
		return getEffectiveWorkingDirectories(this._stateManager, parent)?.[0] ?? this._resolveGitStateWorkingDirectory(parent);
	}

	async refreshSessionGitState(sessionKey: string, source?: IAgentHostCredentialSource, options?: IRefreshSessionGitStateOptions): Promise<void> {
		const folderOnly = this._resolveFolderOnlyOwner(sessionKey);
		if (folderOnly) {
			return this._refreshSessionGitState(folderOnly.sessionUri, this._captureCredentials(folderOnly.sessionUri, source), options);
		}
		return this._refreshSessionGitState(sessionKey, this._captureCredentials(sessionKey, source), options);
	}

	private async _refreshSessionGitState(sessionKey: string, credentials: IRepositoryCredentialContext, options?: IRefreshSessionGitStateOptions): Promise<void> {
		if (this._getStateForGitScope(sessionKey)?.lifecycle === SessionLifecycle.Failed) {
			return;
		}

		if (!this._resolveGitStateWorkingDirectory(sessionKey)) {
			if (isAhpChatChannel(sessionKey) && this.getSessionGitState(sessionKey)) {
				const sharedSession = await this._setChatGitState(sessionKey, undefined);
				this._onDidRefreshSessionGitState.fire(sessionKey);
				if (sharedSession) {
					this._onDidRefreshSessionGitState.fire(sharedSession);
				}
			}
			return;
		}

		return this._queueGitStateRefresh(sessionKey, {
			credentials,
			force: !!options?.force,
			immediate: !!options?.immediate,
		});
	}

	/**
	 * Reads of a key run one at a time and at most once per {@link GIT_STATE_REFRESH_COOLDOWN_MS}, unless
	 * a request is immediate. A request made while a read runs or cools down waits for the next read, which
	 * serves every request merged into it until then.
	 */
	private _queueGitStateRefresh(sessionKey: string, request: Omit<IPendingGitStateRefresh, 'done'>): Promise<void> {
		if (this._store.isDisposed) {
			return Promise.resolve();
		}
		const lane = this._gitStateRefreshLanes.get(sessionKey);
		if (!lane) {
			const refresh: IPendingGitStateRefresh = { ...request, done: new DeferredPromise<void>() };
			this._startGitStateRefresh(sessionKey, refresh);
			return refresh.done.p;
		}
		const pending = lane.pending;
		const merged: IPendingGitStateRefresh = pending ? {
			// A background refresh must not replace the credentials an operation passed.
			credentials: pending.credentials.explicit && !request.credentials.explicit ? pending.credentials : request.credentials,
			force: pending.force || request.force,
			immediate: pending.immediate || request.immediate,
			done: pending.done,
		} : { ...request, done: new DeferredPromise<void>() };
		lane.pending = merged;
		if (lane.phase.kind === 'coolingDown' && merged.immediate) {
			this._endGitStateRefreshLane(sessionKey, lane);
		}
		return merged.done.p;
	}

	private _startGitStateRefresh(sessionKey: string, refresh: IPendingGitStateRefresh): void {
		const lane: IGitStateRefreshLane = { phase: { kind: 'reading' }, pending: undefined };
		this._gitStateRefreshLanes.set(sessionKey, lane);
		void this._runGitStateRefresh(sessionKey, lane, refresh);
	}

	private async _runGitStateRefresh(sessionKey: string, lane: IGitStateRefreshLane, refresh: IPendingGitStateRefresh): Promise<void> {
		let coolDown = true;
		try {
			coolDown = await this._readAndPublishGitState(sessionKey, refresh);
		} finally {
			refresh.done.complete();
			if (!this._store.isDisposed) {
				if (coolDown && !lane.pending?.immediate) {
					const timer = disposableTimeout(() => this._endGitStateRefreshLane(sessionKey, lane), GIT_STATE_REFRESH_COOLDOWN_MS);
					lane.phase = { kind: 'coolingDown', timer };
				} else {
					this._endGitStateRefreshLane(sessionKey, lane);
				}
			}
		}
	}

	/** Makes the key idle, then starts the read its pending requests wait for, if any. */
	private _endGitStateRefreshLane(sessionKey: string, lane: IGitStateRefreshLane): void {
		if (lane.phase.kind === 'coolingDown') {
			lane.phase.timer.dispose();
		}
		this._gitStateRefreshLanes.delete(sessionKey);
		const pending = lane.pending;
		lane.pending = undefined;
		if (pending) {
			this._startGitStateRefresh(sessionKey, pending);
		}
	}

	/**
	 * Reads the Git state of the directory a key resolves to when the read starts, and publishes what changed.
	 * @returns Whether the key cools down before its next read; it does not when it resolved to no directory, or when
	 * the result was dropped because the key moved to another directory or base branch during the read.
	 */
	private async _readAndPublishGitState(sessionKey: string, refresh: IPendingGitStateRefresh): Promise<boolean> {
		const { credentials, force } = refresh;
		const workingDirectory = this._resolveGitStateWorkingDirectory(sessionKey);
		if (!workingDirectory) {
			return false;
		}
		// A refresh announces itself only when it observed something new, when it is the first one, or when its caller knows the checkout changed in ways the state does not describe.
		let announce = force || !this._announcedGitStateRefreshes.has(sessionKey);
		// The session whose Git state this chat's refresh changed, as the session's default chat in its first folder
		let sharedSession: string | undefined;
		try {
			const workingDirectoryUri = URI.parse(workingDirectory);
			this._logService.trace(`[AgentHostGitStateService][refreshSessionGitState] Refreshing git state for ${sessionKey}, ${workingDirectoryUri.fsPath}`);

			const baseBranchRef = await this.resolveSessionBaseBranchRef(sessionKey);
			const gitState = await this._readGitState(workingDirectoryUri, baseBranchRef, force);
			// A base branch recorded during the read is published right away, which this read against the previous base must not undo.
			const currentBaseBranchRef = await this.resolveSessionBaseBranchRef(sessionKey);
			const currentWorkingDirectory = this._resolveGitStateWorkingDirectory(sessionKey);
			if (currentWorkingDirectory === undefined || !isEqual(workingDirectoryUri, URI.parse(currentWorkingDirectory)) || currentBaseBranchRef !== baseBranchRef) {
				// Not cooling down lets a refresh of the key's new working directory or base start right away.
				return false;
			}
			// An `undefined` result is inconclusive: it is returned both when
			// Git could not be queried (e.g. `git status` timed out) and when
			// no repository was found. Keep the last known state so a
			// transient failure does not drop the Git-backed changesets from
			// the catalogue.
			if (gitState) {
				const previousGitState = this.getSessionGitState(sessionKey);
				const gitStateChanged = !objectEquals(previousGitState, gitState);
				if (gitStateChanged) {
					announce = true;
					if (isAhpChatChannel(sessionKey)) {
						sharedSession = await this._setChatGitState(sessionKey, gitState);
					} else {
						await this._setSessionGitState(sessionKey, gitState);
					}
				}

				const folder = isAhpChatChannel(sessionKey) ? resolveGitHubStateFolder(this._stateManager, sessionKey) : undefined;
				// The session folder is refreshed and looked up through the session itself.
				if (!credentials.sponsorUnavailable && folder && !folder.isSessionFolder && gitState.githubOwner && gitState.githubRepo) {
					const currentGitHubState = this.getGitHubState(sessionKey);
					if (currentGitHubState?.owner !== gitState.githubOwner || currentGitHubState.repo !== gitState.githubRepo) {
						announce = true;
						await this.setSessionGitHubState(sessionKey, {
							owner: gitState.githubOwner,
							repo: gitState.githubRepo
						} satisfies ISessionGitHubState);
					}
					if (gitStateChanged && previousGitState?.branchName !== gitState.branchName) {
						await this._queueFolderPullRequestLookup(folder, credentials);
					}
				}

				if (!credentials.sponsorUnavailable && !isAhpChatChannel(sessionKey) && gitState.githubOwner && gitState.githubRepo) {
					const currentGitHubState = this.getGitHubState(sessionKey);
					if (currentGitHubState?.owner !== gitState.githubOwner || currentGitHubState.repo !== gitState.githubRepo) {
						announce = true;
						await this.setSessionGitHubState(sessionKey, {
							owner: gitState.githubOwner,
							repo: gitState.githubRepo
						} satisfies ISessionGitHubState);
					}

					// The working copy switched to a different branch:
					// look for a pull request that belongs to the new
					// branch. The previously known pull request keeps
					// being reported until a new one is found. Awaited
					// so the refresh event below carries the pull
					// request of the new branch rather than stale
					// GitHub state.
					if (gitStateChanged && previousGitState?.branchName !== gitState.branchName) {
						await this._queuePullRequestLookup(sessionKey, credentials);
					}
				}
			}

			// The folders whose repository root this forced refresh asked Git about again, which discovery does not ask again
			const refreshedRoots = new Set<string>();
			if (!isAhpChatChannel(sessionKey) && await this._refreshAdditionalFolderGitStates(sessionKey, credentials, force, refreshedRoots)) {
				announce = true;
			}
			if (!isAhpChatChannel(sessionKey) && await this._refreshSessionRepositories(sessionKey, credentials, force, refreshedRoots)) {
				announce = true;
			}

			if (announce) {
				this._announcedGitStateRefreshes.set(sessionKey, isAhpChatChannel(sessionKey) ? this._chatOwnership.getChatOwner(sessionKey) ?? sessionKey : sessionKey);
				this._onDidRefreshSessionGitState.fire(sessionKey);
			}
			if (sharedSession) {
				// The session's own refresh would find its state unchanged and not announce it, so its changesets would
				// keep operations computed from the previous state
				this._onDidRefreshSessionGitState.fire(sharedSession);
			}
			void this.reconcilePendingRecordedPullRequests(sessionKey).catch(error =>
				this._logService.warn(`[AgentHostGitStateService] Failed to reconcile pending pull requests for ${sessionKey}`, error));
		} catch (error) {
			if (!isCancellationError(error)) {
				this._logService.warn(`[AgentHostGitStateService][refreshSessionGitState] Failed to compute git state for ${sessionKey}:`, error);
			}
		}
		return true;
	}

	/** The folders of each session other than its first whose state {@link _refreshAdditionalFolderGitStates} recorded. */
	private readonly _recordedAdditionalFolders = new Map<string, readonly string[]>();
	/** How many times the found repositories of each session were applied; see {@link _isCurrentRepositoryRead}. */
	private readonly _repositoryGenerations = new Map<string, number>();
	/** The discovery of each session that is running; see {@link _discoverRepositoriesInBackground}. */
	private readonly _repositoryDiscoveries = new Map<string, Promise<void>>();
	/** A discovery asked for while another of the same session ran, which runs once that one settles. */
	private readonly _pendingRepositoryDiscoveries = new Map<string, { readonly credentials: IRepositoryCredentialContext; readonly fresh: boolean }>();
	/** The repositories found for each session, with the folders they were found for; `undefined` when none is nested. */
	private readonly _discoveredRepositories = new Map<string, { readonly input: string; readonly repositories: Readonly<Record<string, readonly ISessionRepositoryEntry[]>> | undefined; readonly stale: boolean }>();

	/**
	 * Refreshes the Git and GitHub state of every folder of a session of several folders other than its first: each
	 * folder's branch, remotes, upstream and base branch, under the scope of that one folder, its GitHub repository and
	 * the pull request of its branch, under the folder's key. A folder found not to be a Git repository is recorded as
	 * such (see `readSessionNonRepositoryFolders`); one Git could not read keeps its last known state. A folder a chat
	 * works in alone is that chat's folder scope, which the chat refreshes. Adds to `refreshedRoots` each folder whose
	 * repository root it asked Git about again. Returns whether anything changed.
	 */
	private async _refreshAdditionalFolderGitStates(sessionKey: string, credentials: IRepositoryCredentialContext, fresh: boolean, refreshedRoots: Set<string>): Promise<boolean> {
		const sessionState = this._stateManager.getSessionState(sessionKey);
		const additionalFolders = (this._stateManager.getSessionSummary(sessionKey)?.workingDirectories ?? []).slice(1)
			.filter(folder => !this._stateManager.isScratchFolder(folder));
		const recorded = this._recordedAdditionalFolders.get(sessionKey) ?? [];
		if (!additionalFolders.length && !recorded.length && !readSessionNonRepositoryFolders(sessionState?._meta).length) {
			return false;
		}
		const chatScopes = new Set((sessionState?.chats ?? []).map(chat => chat.workingDirectories).filter(isDefined).map(directories => getWorkingDirectoryScopeId(directories)));
		const folders = additionalFolders.filter(folder => !chatScopes.has(getWorkingDirectoryScopeId([folder]))).slice(0, MAX_ADDITIONAL_FOLDER_GIT_READS);
		const knownNonRepositories = new Set(readSessionNonRepositoryFolders(sessionState?._meta));
		const reads = await Promise.all(folders.map(async workingDirectory => {
			const folder = URI.parse(workingDirectory);
			if (fresh && knownNonRepositories.has(getWorkingDirectoryKey(workingDirectory))) {
				// A forced refresh, as after a Git operation, looks again at a folder known not to be a repository: one
				// `git init` made a repository is not read from the cached answer
				await this._gitService.getRepositoryRoot(folder, { refreshIfNone: true }).catch(() => undefined);
				refreshedRoots.add(workingDirectory);
			}
			const gitState = await this._readGitState(folder, undefined, fresh);
			if (gitState !== undefined) {
				return { workingDirectory, gitState, isRepository: true };
			}
			// An inconclusive read is not proof that the folder is not a repository: only a lookup Git answered decides it,
			// and a folder Git could not be asked about keeps its classification. A folder Git already said is not a
			// repository stays one without asking again (a forced refresh asked above); otherwise the lookup reads the disk,
			// so a root cached while the folder was a repository does not outlive its `.git`.
			const isRepository = this._gitService.hasGitRoot(folder).get() === false
				? false
				: await this._gitService.getRepositoryRoot(folder, { fresh: true }).then(root => {
					refreshedRoots.add(workingDirectory);
					return root ? true : this._gitService.hasGitRoot(folder).get();
				}, () => undefined);
			return { workingDirectory, gitState, isRepository };
		}));
		if (!this._stateManager.getSessionState(sessionKey)) {
			// Removed while its folders were read
			return false;
		}
		let changed = false;
		const currentFolders = this._stateManager.getSessionSummary(sessionKey)?.workingDirectories ?? [];
		const nonRepositoryFolders = new Set(readSessionNonRepositoryFolders(this._stateManager.getSessionState(sessionKey)?._meta));
		for (const { workingDirectory, gitState, isRepository } of reads) {
			if (!currentFolders.includes(workingDirectory)) {
				continue;
			}
			const folderKey = getWorkingDirectoryKey(workingDirectory);
			if (isRepository !== undefined && isRepository === nonRepositoryFolders.has(folderKey)) {
				changed = true;
				if (isRepository) {
					nonRepositoryFolders.delete(folderKey);
				} else {
					nonRepositoryFolders.add(folderKey);
				}
			}
			// Git said it is not a repository: what was recorded while it was one no longer applies
			if (isRepository === false && this._removeFolderState(sessionKey, workingDirectory)) {
				changed = true;
			}
			if (gitState && this._applyAdditionalFolderGitState(sessionKey, workingDirectory, gitState, credentials)) {
				changed = true;
			}
		}
		// A folder that left the session loses the state recorded for it here
		for (const folder of recorded) {
			if (!currentFolders.slice(1).includes(folder) && this._clearFolderState(sessionKey, folder)) {
				changed = true;
			}
		}
		this._recordedAdditionalFolders.set(sessionKey, folders.filter(folder => currentFolders.includes(folder)));
		const meta = this._stateManager.getSessionState(sessionKey)?._meta;
		const nextNonRepositoryFolders = [...nonRepositoryFolders].filter(folderKey => currentFolders.slice(1).some(folder => getWorkingDirectoryKey(folder) === folderKey));
		if (!objectEquals(readSessionNonRepositoryFolders(meta), nextNonRepositoryFolders)) {
			changed = true;
			this._stateManager.setSessionMeta(sessionKey, withSessionNonRepositoryFolders(meta, nextNonRepositoryFolders));
		}
		return changed;
	}

	/**
	 * Records the Git state of a folder of a session other than its first, or of a repository found in a folder, under
	 * the scope of `workingDirectory` alone, with its GitHub repository and the pull request of its branch, as for a
	 * chat's folder. A different GitHub repository replaces the folder's GitHub state, so the previous repository's pull
	 * request does not carry over. Returns whether the folder's state changed.
	 */
	private _applyAdditionalFolderGitState(sessionKey: string, workingDirectory: string, gitState: ISessionGitState, credentials: IRepositoryCredentialContext): boolean {
		let changed = false;
		const previousGitState = readFolderScopeGitState(this._stateManager.getSessionState(sessionKey)?._meta, getWorkingDirectoryScopeId([workingDirectory]));
		if (!objectEquals(previousGitState, gitState)) {
			changed = true;
			this._persistInBackground(this.setFolderGitState(sessionKey, [workingDirectory], gitState));
		}
		if (gitState.hasGitHubRemote === false && !gitState.githubOwner) {
			// Its remotes were read and none is on GitHub: the GitHub repository recorded before, and its pull request, are gone.
			// A read that could not list them (`hasGitHubRemote` undefined) keeps them.
			return this._removeFolderGitHubState(sessionKey, workingDirectory) || changed;
		}
		if (credentials.sponsorUnavailable || !gitState.githubOwner || !gitState.githubRepo) {
			return changed;
		}
		const folder = { sessionUri: sessionKey, sourceUri: sessionKey, folderKey: getWorkingDirectoryKey(workingDirectory), isSessionFolder: false, workingDirectory };
		const currentGitHubState = readFolderGitHubState(this._stateManager.getSessionState(sessionKey)?._meta, folder.folderKey);
		const repositoryChanged = currentGitHubState?.owner !== gitState.githubOwner || currentGitHubState.repo !== gitState.githubRepo;
		if (repositoryChanged) {
			changed = true;
			this._persistInBackground(this._applySessionGitHubState(folder, this._stateManager.getSessionState(sessionKey)?._meta, currentGitHubState, { owner: gitState.githubOwner, repo: gitState.githubRepo }, true));
		}
		if (repositoryChanged || previousGitState?.branchName !== gitState.branchName) {
			// Not awaited, so a slow lookup does not hold the session's refresh; the folder's GitHub state announces the result
			void this._pullRequestSequencer.queue(`${sessionKey}#${folder.folderKey}`, () => this._attachAdditionalFolderPullRequest(folder, gitState, credentials));
		}
		return changed;
	}

	/**
	 * Finds the Git repositories of a session's folders and records them in the session's repositories metadata (see
	 * `readSessionRepositories`): a folder in a repository has that repository, which the folder's own refresh reads;
	 * a folder that is not in one has the repositories in its immediate subfolders (see
	 * `IAgentHostGitService.findRepositories`), each with its own Git state under the scope of its root. Nothing deeper,
	 * and no options: further ones can come when they are needed.
	 *
	 * Work is bounded: a discovery looks at most at {@link MAX_DISCOVERED_FOLDERS} folders (one Git call each, and for
	 * those not in a repository one folder read and a probe of each subfolder that has a `.git` entry) and stops once it
	 * found as many repositories as each refresh reads: {@link MAX_ADDITIONAL_FOLDER_GIT_READS} in all, the session's
	 * other folders first. So every repository found is read on each refresh, which notices when it is gone. A forced
	 * discovery asks Git again whether each folder is in a repository, except those in `refreshedRoots`, which the same
	 * forced refresh just asked about. Discovery runs in the background (see {@link _discoverRepositoriesInBackground}); a
	 * refresh records what the last discovery of the same folders found. A discovery runs again when the session's
	 * folders change, on a forced refresh (as after a Git operation or a turn, which may have created a repository), and
	 * when a recorded repository is gone. A repository that is no longer found loses the Git and GitHub state discovery
	 * recorded for it, unless its root is now a folder of the session or of one of its chats. Returns whether anything
	 * changed.
	 */
	private async _refreshSessionRepositories(sessionKey: string, credentials: IRepositoryCredentialContext, fresh: boolean, refreshedRoots: ReadonlySet<string>): Promise<boolean> {
		const { folders, input } = this._repositoryDiscoveryInput(sessionKey);
		const cached = this._discoveredRepositories.get(sessionKey);
		const current = cached?.input === input ? cached : undefined;
		if (!current || current.stale || fresh) {
			this._discoverRepositoriesInBackground(sessionKey, input, folders, credentials, fresh, refreshedRoots);
		}
		// Until the first discovery of these folders finishes, what was recorded before stays
		return current ? this._applyDiscoveredRepositories(sessionKey, input, current.repositories, folders, credentials, fresh) : false;
	}

	/**
	 * Finds the repositories of a session's folders outside its refresh, so the scan never delays its Git state, and
	 * announces them when they are recorded. At most one discovery of a session runs at a time; one whose folders
	 * changed meanwhile records nothing, and the latest folders are found once it settles; a forced one asked for
	 * meanwhile runs once it settles, as the running one may have read the folders before a repository was created.
	 */
	private _discoverRepositoriesInBackground(sessionKey: string, input: string, folders: readonly string[], credentials: IRepositoryCredentialContext, fresh: boolean, refreshedRoots: ReadonlySet<string>): void {
		if (this._repositoryDiscoveries.has(sessionKey)) {
			// One discovery of a session at a time: the latest folders are found once this one settles
			this._pendingRepositoryDiscoveries.set(sessionKey, { credentials, fresh: fresh || !!this._pendingRepositoryDiscoveries.get(sessionKey)?.fresh });
			return;
		}
		const discovery = (async () => {
			const repositories = await this._discoverRepositories(folders, fresh, refreshedRoots);
			if (this._store.isDisposed || !this._stateManager.getSessionState(sessionKey) || this._repositoryDiscoveryInput(sessionKey).input !== input) {
				return;
			}
			this._discoveredRepositories.set(sessionKey, { input, repositories, stale: false });
			if (await this._applyDiscoveredRepositories(sessionKey, input, repositories, folders, credentials, false)) {
				this._onDidRefreshSessionGitState.fire(sessionKey);
			}
		})().catch(error => this._logService.warn(`[AgentHostGitStateService] Failed to find the repositories of ${sessionKey}`, error))
			.finally(() => {
				if (this._repositoryDiscoveries.get(sessionKey) === discovery) {
					this._repositoryDiscoveries.delete(sessionKey);
				}
				this._runPendingRepositoryDiscovery(sessionKey, input);
			});
		this._repositoryDiscoveries.set(sessionKey, discovery);
	}

	/**
	 * Runs the discovery asked for while the one of `settledInput` ran, if it was forced or the session's folders are
	 * still not the ones that one found: as when they changed during a scan, whose result is then not recorded.
	 */
	private _runPendingRepositoryDiscovery(sessionKey: string, settledInput: string): void {
		const pending = this._pendingRepositoryDiscoveries.get(sessionKey);
		if (!pending || this._repositoryDiscoveries.has(sessionKey)) {
			return;
		}
		this._pendingRepositoryDiscoveries.delete(sessionKey);
		if (this._store.isDisposed || !this._stateManager.getSessionState(sessionKey)) {
			return;
		}
		const { folders, input } = this._repositoryDiscoveryInput(sessionKey);
		if (input !== settledInput || pending.fresh) {
			// Later than the refresh that asked for it: a forced one asks Git again about every folder
			this._discoverRepositoriesInBackground(sessionKey, input, folders, pending.credentials, pending.fresh, new Set());
		}
	}

	/**
	 * Records `repositories` as the session's repositories (removing them when `undefined`), removes the state of those no
	 * longer found, and reads the Git state of each nested repository. Returns whether anything changed.
	 */
	private async _applyDiscoveredRepositories(sessionKey: string, input: string, repositories: Readonly<Record<string, readonly ISessionRepositoryEntry[]>> | undefined, folders: readonly string[], credentials: IRepositoryCredentialContext, fresh: boolean): Promise<boolean> {
		// A later application, or a change of the recorded repositories, supersedes this one's reads
		const generation = (this._repositoryGenerations.get(sessionKey) ?? 0) + 1;
		this._repositoryGenerations.set(sessionKey, generation);
		let changed = false;
		const meta = this._stateManager.getSessionState(sessionKey)?._meta;
		const previous = readSessionRepositories(meta);
		if (!meta && !repositories) {
			return false;
		}
		if (!objectEquals(previous, repositories)) {
			changed = true;
			this._stateManager.setSessionMeta(sessionKey, withSessionRepositories(meta, repositories));
		}
		const discovered = this._discoveredRoots(repositories, folders);
		for (const root of this._discoveredRoots(previous, folders)) {
			if (!discovered.includes(root) && this._clearFolderState(sessionKey, root)) {
				changed = true;
			}
		}
		const readable = discovered.slice(0, Math.max(0, MAX_ADDITIONAL_FOLDER_GIT_READS - Math.max(0, folders.length - 1)));
		const reads = await Promise.all(readable.map(async root => ({ root, gitState: await this._readGitState(URI.parse(root), undefined, fresh) })));
		for (const { root, gitState } of reads) {
			if (!this._isCurrentRepositoryRead(sessionKey, input, generation, root)) {
				continue;
			}
			if (gitState) {
				if (this._applyAdditionalFolderGitState(sessionKey, root, gitState, credentials)) {
					changed = true;
				}
			} else if (!await this._gitService.getRepositoryRoot(URI.parse(root), { fresh: true }).catch(() => URI.parse(root)) && this._isCurrentRepositoryRead(sessionKey, input, generation, root)) {
				// Gone from disk: the next refresh finds the repositories again
				const entry = this._discoveredRepositories.get(sessionKey);
				if (entry) {
					this._discoveredRepositories.set(sessionKey, { ...entry, stale: true });
				}
			}
		}
		return changed;
	}

	/**
	 * Whether a read of `root` that application `generation` of the folders `input` started may still be
	 * recorded: the service is not disposed, the session's folders are still `input`, no later
	 * application started, the session still records `root` among its found repositories, and no chat works in it.
	 */
	private _isCurrentRepositoryRead(sessionKey: string, input: string, generation: number, root: string): boolean {
		const state = this._stateManager.getSessionState(sessionKey);
		if (this._store.isDisposed || !state || this._repositoryGenerations.get(sessionKey) !== generation || this._repositoryDiscoveryInput(sessionKey).input !== input) {
			return false;
		}
		const folders = (this._stateManager.getSessionSummary(sessionKey)?.workingDirectories ?? []).filter(folder => !this._stateManager.isScratchFolder(folder));
		// A root a chat now works in has that chat's state
		const scope = getWorkingDirectoryScopeId([root]);
		return this._discoveredRoots(readSessionRepositories(state._meta), folders).includes(root)
			&& !state.chats.some(chat => chat.workingDirectories?.some(folder => getWorkingDirectoryScopeId([folder]) === scope));
	}

	/**
	 * The roots of the nested repositories in `repositories`, without duplicates and without those that are
	 * a folder of the session, whose Git state is the folder's.
	 */
	private _discoveredRoots(repositories: Readonly<Record<string, readonly ISessionRepositoryEntry[]>> | undefined, folders: readonly string[]): string[] {
		const folderScopes = new Set(folders.map(folder => getWorkingDirectoryScopeId([folder])));
		const roots = new Map<string, string>();
		for (const { root, kind } of Object.values(repositories ?? {}).flat()) {
			const scope = getWorkingDirectoryScopeId([root]);
			if (kind !== 'folder' && !folderScopes.has(scope) && !roots.has(scope)) {
				roots.set(scope, root);
			}
		}
		return [...roots.values()];
	}

	/**
	 * Waits for no state save of a folder other than a session's first: each updates the session's metadata at once, and
	 * the saves, which a session state store may coalesce for a long time, must not hold its refresh or its discovery.
	 */
	private _persistInBackground(save: Promise<unknown>): void {
		save.catch(error => this._logService.warn('[AgentHostGitStateService] Failed to persist the Git state of a folder', error));
	}

	/**
	 * Removes the folder-scope Git state and the GitHub state recorded for a folder that left the session, or for a
	 * repository root that is no longer found, unless it is a folder of the session or of one of its chats, whose state
	 * is theirs. Returns whether anything was removed.
	 */
	private _clearFolderState(sessionKey: string, root: string): boolean {
		const state = this._stateManager.getSessionState(sessionKey);
		const scope = getWorkingDirectoryScopeId([root]);
		const owned = (this._stateManager.getSessionSummary(sessionKey)?.workingDirectories ?? []).some(folder => getWorkingDirectoryScopeId([folder]) === scope)
			|| (state?.chats ?? []).some(chat => chat.workingDirectories?.some(folder => getWorkingDirectoryScopeId([folder]) === scope));
		if (!state || owned) {
			return false;
		}
		return this._removeFolderState(sessionKey, root);
	}

	/** Removes the Git and GitHub state recorded under the scope of `root` alone. Returns whether there was any. */
	private _removeFolderState(sessionKey: string, root: string): boolean {
		let removed = false;
		if (readFolderScopeGitState(this._stateManager.getSessionState(sessionKey)?._meta, getWorkingDirectoryScopeId([root]))) {
			removed = true;
			this._persistInBackground(this.setFolderGitState(sessionKey, [root], undefined));
		}
		return this._removeFolderGitHubState(sessionKey, root) || removed;
	}

	/** Removes the GitHub state, with its pull requests, recorded for `root`. Returns whether there was any. */
	private _removeFolderGitHubState(sessionKey: string, root: string): boolean {
		const folderKey = getWorkingDirectoryKey(root);
		if (!readFolderGitHubState(this._stateManager.getSessionState(sessionKey)?._meta, folderKey)) {
			return false;
		}
		this._stateManager.setSessionMeta(sessionKey, withFolderGitHubState(this._stateManager.getSessionState(sessionKey)?._meta, folderKey, undefined));
		this._persistInBackground(this._saveGitHubState({ sessionUri: sessionKey, sourceUri: sessionKey, folderKey, isSessionFolder: false, workingDirectory: root }));
		return true;
	}

	/** What the repositories of a session are found from: its folders. */
	private _repositoryDiscoveryInput(sessionKey: string): { readonly folders: readonly string[]; readonly input: string } {
		const folders = (this._stateManager.getSessionSummary(sessionKey)?.workingDirectories ?? []).filter(folder => !this._stateManager.isScratchFolder(folder));
		return { folders, input: JSON.stringify(folders) };
	}

	/**
	 * Lists each folder's own repository (every folder that is in one, also when another folder is in the same repository),
	 * or, for a folder that is not in one, the repositories in its immediate subfolders, once across the session. Returns
	 * `undefined` when at most one folder is in a repository, as its own root, and no folder has nested repositories. A
	 * session of several folders in repositories lists them, also when each is its own, so that clients know once they are
	 * found which share a repository. See {@link _refreshSessionRepositories} for the bounds.
	 */
	private async _discoverRepositories(folders: readonly string[], fresh: boolean, refreshedRoots: ReadonlySet<string>): Promise<Readonly<Record<string, readonly ISessionRepositoryEntry[]>> | undefined> {
		const result: Record<string, ISessionRepositoryEntry[]> = {};
		const discovered = folders.slice(0, MAX_DISCOVERED_FOLDERS);
		// A forced refresh may follow a folder becoming a repository or stopping being one: the cached answer of each
		// folder it did not already ask Git about again is replaced
		const ownRoots = await Promise.all(discovered.map(folder => this._gitService.getRepositoryRoot(URI.parse(folder), fresh && !refreshedRoots.has(folder) ? { fresh: true } : undefined).catch(() => undefined)));
		const seen = new Set<string>([...discovered, ...ownRoots.filter(isDefined).map(root => root.toString())].map(root => getWorkingDirectoryScopeId([root])));
		// As many as each refresh reads (see _applyDiscoveredRepositories), so every repository found is read
		let remaining = Math.max(0, MAX_ADDITIONAL_FOLDER_GIT_READS - Math.max(0, folders.length - 1));
		let nested = false;
		for (const [index, folder] of discovered.entries()) {
			const ownRoot = ownRoots[index];
			const entries: ISessionRepositoryEntry[] = ownRoot ? [{ root: ownRoot.toString(), kind: 'folder' }] : [];
			result[getWorkingDirectoryKey(folder)] = entries;
			// A folder in a repository is that repository; only one that is not is looked into, one level deep
			if (ownRoot || remaining <= 0) {
				continue;
			}
			const found = await this._gitService.findRepositories(URI.parse(folder), remaining).catch(error => {
				this._logService.warn(`[AgentHostGitStateService] Failed to find the repositories of ${folder}`, error);
				return [];
			});
			for (const root of found) {
				const scope = getWorkingDirectoryScopeId([root.toString()]);
				if (remaining > 0 && !seen.has(scope)) {
					seen.add(scope);
					remaining--;
					nested = true;
					entries.push({ root: root.toString(), kind: 'nested' });
				}
			}
		}
		// A folder in a repository whose root is above it, which another folder can share
		const rootAboveFolder = discovered.some((folder, index) => {
			const ownRoot = ownRoots[index];
			return !!ownRoot && getWorkingDirectoryScopeId([ownRoot.toString()]) !== getWorkingDirectoryScopeId([folder]);
		});
		// Several folders in repositories: whether they share one is known only from their roots
		const repositoryFolders = ownRoots.filter(isDefined).length;
		return nested || rootAboveFolder || repositoryFolders > 1 ? result : undefined;
	}

	/**
	 * Associates the pull request of the current branch of a session folder other than its first, as for a chat's
	 * folder. The result applies only while the folder is still on that branch of that GitHub repository.
	 */
	/** @returns Why looking up the pull request failed, if it did; a refresh in the background only logs it. */
	private async _attachAdditionalFolderPullRequest(folder: IGitHubStateFolder & { readonly folderKey: string; readonly workingDirectory: string }, gitState: ISessionGitState, credentials: IRepositoryCredentialContext): Promise<IPullRequestLookupFailure | void> {
		const state = this._stateManager.getSessionState(folder.sessionUri);
		const branchName = gitState.branchName;
		const currentGitHubState = readFolderGitHubState(state?._meta, folder.folderKey);
		const owner = currentGitHubState?.owner;
		const repo = currentGitHubState?.repo;
		if (state?.lifecycle !== SessionLifecycle.Ready || !owner || !repo || owner !== gitState.githubOwner || repo !== gitState.githubRepo
			|| !branchName || branchName === gitState.baseBranchName || currentGitHubState.pullRequestBranchName === branchName) {
			return;
		}
		if (!this._isAutomaticPullRequestAttachmentEnabled() || !this._getGitHubAuthToken(credentials)) {
			return;
		}
		try {
			const pr = await this._pullRequestAssociationResolver.resolveForCheckout(state, owner, repo, gitState, branchName, undefined, folder.workingDirectory, false, credentials.source, credentials.source ? credentials.key : undefined);
			const latestMeta = this._stateManager.getSessionState(folder.sessionUri)?._meta;
			const latestGitHubState = readFolderGitHubState(latestMeta, folder.folderKey);
			if (!pr?.html_url || latestGitHubState?.owner !== owner || latestGitHubState.repo !== repo
				|| readFolderScopeGitState(latestMeta, getWorkingDirectoryScopeId([folder.workingDirectory]))?.branchName !== branchName) {
				return;
			}
			// Like `setSessionGitHubState`, the pull request fields update the folder's state rather than replacing it
			let nextGitHubState: ISessionGitHubState = { ...latestGitHubState, ...withMostRecentSessionPullRequest(latestGitHubState, pr.html_url, branchName) };
			if (this._predatesSession(folder.sessionUri, pr)) {
				nextGitHubState = { ...nextGitHubState, ...withInitialSessionPullRequest(latestGitHubState, pr.html_url) };
			}
			// Its save does not hold the folder's next lookup
			this._persistInBackground(this._applySessionGitHubState(folder, latestMeta, latestGitHubState, nextGitHubState, true));
		} catch (error) {
			this._logService.warn(`[AgentHostGitStateService] Failed to find the pull request of folder ${folder.workingDirectory} of ${folder.sessionUri}`, error);
			return toPullRequestLookupFailure(error);
		}
	}

	/**
	 * Chats working in the same folder refresh independently. Those refreshing while a read of the folder is in
	 * flight share it. A forced refresh knows the checkout just changed, which a read that started earlier may not
	 * reflect, so it only shares a read another forced refresh started.
	 */
	private _readGitState(workingDirectory: URI, baseBranchRef: string | undefined, fresh: boolean): Promise<ISessionGitState | undefined> {
		const key = `${workingDirectory.toString()}\0${baseBranchRef ?? ''}`;
		const freshKey = `${key}\0fresh`;
		const inFlight = this._gitStateReads.get(freshKey) ?? (fresh ? undefined : this._gitStateReads.get(key));
		if (inFlight) {
			return inFlight;
		}
		const read = this._gitService.getSessionGitState(workingDirectory, baseBranchRef);
		const readKey = fresh ? freshKey : key;
		this._gitStateReads.set(readKey, read);
		const clear = () => {
			if (this._gitStateReads.get(readKey) === read) {
				this._gitStateReads.delete(readKey);
			}
		};
		read.then(clear, clear);
		return read;
	}

	getSessionGitState(sessionKey: string): ISessionGitState | undefined {
		const folderOnly = this._resolveFolderOnlyOwner(sessionKey);
		if (folderOnly) {
			return readFolderScopeGitState(this._stateManager.getSessionState(folderOnly.sessionUri)?._meta, getWorkingDirectoryScopeId([folderOnly.root]));
		}
		if (!isAhpChatChannel(sessionKey)) {
			return readSessionGitState(this._stateManager.getSessionState(sessionKey)?._meta);
		}
		const scope = resolveBranchChangesetScopeForSource(this._stateManager, sessionKey);
		const sessionState = this._stateManager.getSessionState(scope.sessionUri);
		if (this._chatOwnership.isRegisteredDefaultChat(sessionKey) && scope.workingDirectories[0] === this._stateManager.getSessionSummary(scope.sessionUri)?.workingDirectories?.[0]) {
			return readSessionGitState(sessionState?._meta);
		}
		return readFolderScopeGitState(sessionState?._meta, getWorkingDirectoryScopeId(scope.workingDirectories))
			?? (resolveGitHubStateFolder(this._stateManager, sessionKey).isSessionFolder ? readSessionGitState(sessionState?._meta) : undefined);
	}

	getMaterializedWorktreeMeta(sessionKey: string, branchName: string): SessionSummaryMeta | undefined {
		const currentMeta = this._stateManager.getSessionState(sessionKey)?._meta;
		const currentGitState = readSessionGitState(currentMeta);
		return withSessionGitState(currentMeta, {
			branchName,
			...(currentGitState?.hasGitRemote !== undefined ? { hasGitRemote: currentGitState.hasGitRemote } : {}),
			...(currentGitState?.hasGitHubRemote !== undefined ? { hasGitHubRemote: currentGitState.hasGitHubRemote } : {}),
			...(currentGitState?.baseBranchName !== undefined ? { baseBranchName: currentGitState.baseBranchName } : {}),
			...(currentGitState?.baseBranchRef !== undefined ? { baseBranchRef: currentGitState.baseBranchRef } : {}),
			...(currentGitState?.defaultBranchName !== undefined ? { defaultBranchName: currentGitState.defaultBranchName } : {}),
			...(currentGitState?.defaultRemoteBranchName !== undefined ? { defaultRemoteBranchName: currentGitState.defaultRemoteBranchName } : {}),
			...(currentGitState?.githubOwner !== undefined ? { githubOwner: currentGitState.githubOwner } : {}),
			...(currentGitState?.githubRepo !== undefined ? { githubRepo: currentGitState.githubRepo } : {}),
		});
	}

	getGitHubState(key: string): ISessionGitHubState | undefined {
		const folder = resolveGitHubStateFolder(this._stateManager, key);
		return readFolderGitHubState(this._stateManager.getSessionState(folder.sessionUri)?._meta, folder.folderKey);
	}

	setDraftPullRequestCheckout(sessionKey: string, checkout: IDraftPullRequestCheckout | undefined): void {
		if (checkout) {
			this._draftPullRequestCheckouts.set(sessionKey, checkout);
		} else {
			this._draftPullRequestCheckouts.delete(sessionKey);
		}
	}

	takeDraftPullRequestCheckout(sessionKey: string): IDraftPullRequestCheckout | undefined {
		const checkout = this._draftPullRequestCheckouts.get(sessionKey);
		this._draftPullRequestCheckouts.delete(sessionKey);
		return checkout;
	}

	async associateRecordedPullRequest(chat: string, pullRequestUrl: string, source?: IAgentHostCredentialSource): Promise<boolean> {
		const result = await this.associateRecordedPullRequests(chat, [pullRequestUrl], source);
		return result.associated !== undefined && getPullRequestUrlKey(result.associated) === getPullRequestUrlKey(pullRequestUrl);
	}

	async associateRecordedPullRequests(chat: string, urls: readonly string[], source?: IAgentHostCredentialSource): Promise<IRecordedPullRequestAssociationResult> {
		const credentials = this._captureCredentials(chat, source);
		const session = this._chatOwnership.getChatOwner(chat);
		const credentialContexts = new Map(session ? this._captureChatCredentials(session) : []);
		credentialContexts.set(chat, credentials);
		const folder = resolveGitHubStateFolder(this._stateManager, chat);
		const folderKey = folder.folderKey;
		const workingDirectoryString = folder.workingDirectory;
		if (!folderKey || !workingDirectoryString || !isSessionChatInFolder(this._stateManager, folder.sessionUri, chat, folderKey)) {
			return { pending: [], unmatched: [...urls] };
		}
		const workingDirectory = URI.parse(workingDirectoryString);
		const baseBranchRef = await this.resolveSessionBaseBranchRef(chat);
		let gitState: ISessionGitState | undefined;
		try {
			gitState = await this._gitService.getSessionGitState(workingDirectory, baseBranchRef);
		} catch (error) {
			this._logService.warn(`[AgentHostGitStateService] Could not read the checkout while recording a pull request for ${folder.sessionUri}`, error);
		}
		gitState ??= this.getSessionGitState(chat);
		const branchName = gitState?.branchName;
		const gitHubState = this.getGitHubState(chat);
		const owner = gitState?.githubOwner ?? gitHubState?.owner;
		const repo = gitState?.githubRepo ?? gitHubState?.repo;
		if (!branchName || branchName === gitState?.baseBranchName || !owner || !repo
			|| (gitHubState?.owner && gitHubState.owner.toLowerCase() !== owner.toLowerCase())
			|| (gitHubState?.repo && gitHubState.repo.toLowerCase() !== repo.toLowerCase())) {
			return { pending: [], unmatched: [...urls] };
		}
		const unmatched: string[] = [];
		const candidates = urls.filter(url => {
			const parts = new URL(url).pathname.split('/').filter(Boolean);
			const matches = parts.length === 4 && parts[2] === 'pull'
				&& parts[0].toLowerCase() === owner.toLowerCase() && parts[1].toLowerCase() === repo.toLowerCase();
			if (!matches) {
				unmatched.push(url);
			}
			return matches;
		});
		if (!candidates.length) {
			return { pending: [], unmatched };
		}
		await this._updatePendingPullRequests(folder.sessionUri, existing => {
			const entries = existing.filter(entry => entry.folderKey !== folderKey || entry.chat !== chat
				|| (entry.branchName === branchName && entry.owner === owner && entry.repo === repo));
			for (const url of candidates) {
				const key = getPullRequestUrlKey(url);
				const index = entries.findIndex(entry => entry.folderKey === folderKey && entry.chat === chat && getPullRequestUrlKey(entry.url) === key);
				const pending = { chat, folderKey, workingDirectory: workingDirectoryString, url, owner, repo, branchName };
				if (index >= 0) {
					entries[index] = pending;
				} else {
					entries.push(pending);
				}
			}
			return entries;
		});
		const associated = await this._reconcilePendingPullRequestsForFolder(folder.sessionUri, folderKey, chat, credentialContexts);
		const stillPending = new Set((await this._readPendingPullRequests(folder.sessionUri))
			.filter(entry => entry.folderKey === folderKey && entry.chat === chat).map(entry => getPullRequestUrlKey(entry.url)));
		return {
			associated,
			pending: candidates.filter(url => stillPending.has(getPullRequestUrlKey(url))),
			unmatched: [...unmatched, ...candidates.filter(url => !stillPending.has(getPullRequestUrlKey(url))
				&& getPullRequestUrlKey(url) !== (associated ? getPullRequestUrlKey(associated) : undefined))],
		};
	}

	async removePendingRecordedPullRequest(session: string, chat: string, url: string): Promise<void> {
		const key = getPullRequestUrlKey(url);
		await this._updatePendingPullRequests(session, entries => entries.filter(entry => entry.chat !== chat || getPullRequestUrlKey(entry.url) !== key));
	}

	async reconcilePendingRecordedPullRequests(sessionOrChat: string, allFolders = false): Promise<void> {
		const session = isAhpChatChannel(sessionOrChat) ? this._chatOwnership.getChatOwner(sessionOrChat) : sessionOrChat;
		if (session === undefined) {
			return;
		}
		const entries = await this._readPendingPullRequests(session);
		if (entries.length === 0) {
			return;
		}
		const credentials = this._captureChatCredentials(session);
		const activeFolderKey = resolveGitHubStateFolder(this._stateManager, sessionOrChat).folderKey;
		const folderKeys = new Set(entries.filter(entry => allFolders || entry.folderKey === activeFolderKey).map(entry => entry.folderKey));
		for (const folderKey of folderKeys) {
			await this._reconcilePendingPullRequestsForFolder(session, folderKey, undefined, credentials);
		}
	}

	private _captureChatCredentials(session: string): ReadonlyMap<string, IRepositoryCredentialContext> {
		return new Map(this._stateManager.getSessionState(session)?.chats.map(chat => [chat.resource, this._captureCredentials(chat.resource)]) ?? []);
	}

	private async _reconcilePendingPullRequestsForFolder(session: string, folderKey: string, requestedChat?: string, credentials = this._captureChatCredentials(session)): Promise<string | undefined> {
		return this._pullRequestSequencer.queue(`${session}#${folderKey}`, async () => {
			const state = this._stateManager.getSessionState(session);
			if (state?.lifecycle !== SessionLifecycle.Ready) {
				return undefined;
			}
			const defaultChat = this._chatOwnership.getDefaultChat(session);
			if (defaultChat === undefined) {
				return undefined;
			}
			const artifacts = new Set(readSessionArtifacts(state._meta)
				.flatMap(artifact => artifact.type === SessionArtifactType.PullRequest && artifact.isArtifact && artifact.link
					? [`${artifact.chat ?? defaultChat}\0${getPullRequestUrlKey(artifact.link)}`] : []));
			const entries = (await this._readPendingPullRequests(session)).filter(entry => entry.folderKey === folderKey);
			const valid = entries.filter(entry => artifacts.has(`${entry.chat}\0${getPullRequestUrlKey(entry.url)}`)
				&& isSessionChatInFolder(this._stateManager, session, entry.chat, folderKey));
			if (valid.length !== entries.length) {
				const allowed = new Set(valid);
				await this._updatePendingPullRequests(session, current => current.filter(entry => entry.folderKey !== folderKey || allowed.has(entry)));
			}
			let associated: string | undefined;
			for (const chat of new Set(valid.map(entry => entry.chat))) {
				const credentialContext = credentials.get(chat);
				if (!credentialContext || credentialContext.sponsorUnavailable) {
					continue;
				}
				const chatEntries = valid.filter(entry => entry.chat === chat);
				const { workingDirectory, branchName, owner, repo } = chatEntries[0];
				const directory = URI.parse(workingDirectory);
				const baseBranchRef = await this.resolveSessionBaseBranchRef(chat);
				let gitState: ISessionGitState | undefined;
				try {
					gitState = await this._gitService.getSessionGitState(directory, baseBranchRef);
				} catch (error) {
					this._logService.warn(`[AgentHostGitStateService] Could not read the checkout for a pending pull request in ${session}`, error);
					continue;
				}
				if (!gitState) {
					continue;
				}
				const sameCheckout = gitState.branchName === branchName
					&& gitState.githubOwner?.toLowerCase() === owner.toLowerCase()
					&& gitState.githubRepo?.toLowerCase() === repo.toLowerCase();
				if (!sameCheckout) {
					await this._updatePendingPullRequests(session, current => current.filter(entry => entry.folderKey !== folderKey || entry.chat !== chat));
					continue;
				}
				const currentGitHubState = this.getGitHubState(chat);
				const associatedUrls = currentGitHubState?.pullRequestBranchName === branchName ? currentGitHubState.associatedPullRequestUrls ?? [] : [];
				const alreadyAssociated = chatEntries.find(entry => associatedUrls.some(url => getPullRequestUrlKey(url) === getPullRequestUrlKey(entry.url)));
				if (alreadyAssociated) {
					await this._updatePendingPullRequests(session, current => current.filter(entry =>
						entry.folderKey !== folderKey || entry.chat !== chat || getPullRequestUrlKey(entry.url) !== getPullRequestUrlKey(alreadyAssociated.url)));
					if (chat === requestedChat) {
						associated = alreadyAssociated.url;
					}
					continue;
				}
				const authToken = this._getGitHubAuthToken(credentialContext);
				if (!authToken) {
					continue;
				}
				let pullRequest: PullRequestSummary | undefined;
				try {
					pullRequest = await this._pullRequestAssociationResolver.resolveForCheckout(
						state, owner, repo, gitState, branchName, chatEntries.map(entry => entry.url), workingDirectory, true, credentialContext.source, credentialContext.source ? credentialContext.key : undefined
					);
				} catch (error) {
					this._logService.warn(`[AgentHostGitStateService] Could not verify a recorded pull request for ${session}`, error);
					continue;
				}
				let latestGitState: ISessionGitState | undefined;
				try {
					latestGitState = await this._gitService.getSessionGitState(directory, baseBranchRef);
				} catch (error) {
					this._logService.warn(`[AgentHostGitStateService] Could not confirm the checkout for a pending pull request in ${session}`, error);
					continue;
				}
				if (!latestGitState) {
					continue;
				}
				if (latestGitState.branchName !== branchName || latestGitState.githubOwner?.toLowerCase() !== owner.toLowerCase()
					|| latestGitState.githubRepo?.toLowerCase() !== repo.toLowerCase() || !isSessionChatInFolder(this._stateManager, session, chat, folderKey)) {
					await this._updatePendingPullRequests(session, current => current.filter(entry => entry.folderKey !== folderKey || entry.chat !== chat));
					continue;
				}
				if (!pullRequest || !chatEntries.some(entry => getPullRequestUrlKey(entry.url) === getPullRequestUrlKey(pullRequest.html_url))) {
					continue;
				}
				const stillRecorded = readSessionArtifacts(this._stateManager.getSessionState(session)?._meta)
					.some(artifact => (artifact.chat ?? defaultChat) === chat && artifact.type === SessionArtifactType.PullRequest && artifact.isArtifact && artifact.link
						&& getPullRequestUrlKey(artifact.link) === getPullRequestUrlKey(pullRequest.html_url));
				const stillPending = (await this._readPendingPullRequests(session))
					.some(entry => entry.folderKey === folderKey && entry.chat === chat && getPullRequestUrlKey(entry.url) === getPullRequestUrlKey(pullRequest.html_url));
				if (!stillRecorded || !stillPending) {
					continue;
				}
				await this.setSessionGitHubState(chat, {
					owner,
					repo,
					...withMostRecentRelatedSessionPullRequest(this.getGitHubState(chat), pullRequest.html_url, branchName),
				});
				await this._updatePendingPullRequests(session, current => current.filter(entry =>
					entry.folderKey !== folderKey || entry.chat !== chat || getPullRequestUrlKey(entry.url) !== getPullRequestUrlKey(pullRequest.html_url)));
				if (chat === requestedChat) {
					associated = pullRequest.html_url;
				}
			}
			return associated;
		});
	}

	private _readPendingPullRequests(session: string): Promise<readonly IPendingRecordedPullRequest[]> {
		let promise = this._pendingPullRequests.get(session);
		if (!promise) {
			promise = (async () => {
				{
					const raw = (await this._sessionStateStore.readWithoutImport(URI.parse(session), [META_PENDING_RECORDED_PULL_REQUESTS])).get(META_PENDING_RECORDED_PULL_REQUESTS);
					if (!raw) {
						return [];
					}
					let value: unknown;
					try {
						value = JSON.parse(raw);
					} catch (error) {
						this._logService.warn(`[AgentHostGitStateService] Invalid persisted pending pull requests for ${session}`, error);
						return [];
					}
					if (!Array.isArray(value) || !value.every(entry => entry && typeof entry === 'object'
						&& ['chat', 'folderKey', 'workingDirectory', 'url', 'owner', 'repo', 'branchName'].every(key => typeof (entry as Record<string, unknown>)[key] === 'string'))) {
						this._logService.warn(`[AgentHostGitStateService] Ignoring invalid pending pull request associations for ${session}`);
						return [];
					}
					return value as IPendingRecordedPullRequest[];
				}
			})();
			this._pendingPullRequests.set(session, promise);
		}
		return promise;
	}

	private _updatePendingPullRequests(session: string, update: (entries: readonly IPendingRecordedPullRequest[]) => readonly IPendingRecordedPullRequest[]): Promise<void> {
		return this._pendingPullRequestWrites.queue(session, async () => {
			const previous = await this._readPendingPullRequests(session);
			const next = update(previous);
			if (objectEquals(previous, next)) {
				return;
			}
			await this._sessionStateStore.writeMetadata(URI.parse(session), URI.parse(session), { [META_PENDING_RECORDED_PULL_REQUESTS]: next.length ? JSON.stringify(next) : null }, SessionStateMirrorFlush.Immediate);
			this._pendingPullRequests.set(session, Promise.resolve(next));
		});
	}

	async setSessionGitHubState(key: string, state: ISessionGitHubState, options?: { readonly requirePersisted?: boolean }): Promise<void> {
		const folder = resolveGitHubStateFolder(this._stateManager, key);
		if (this._isUnresolvedFolder(folder, key)) {
			if (options?.requirePersisted) {
				throw new Error(`The GitHub state of ${key} was not recorded: it has no folder`);
			}
			return;
		}
		const currentMeta = this._stateManager.getSessionState(folder.sessionUri)?._meta;
		const currentState = readFolderGitHubState(currentMeta, folder.folderKey);
		const nextState = { ...(currentState ?? {}), ...state } satisfies ISessionGitHubState;
		const persisted = await this._applySessionGitHubState(folder, currentMeta, currentState, nextState);
		if (options?.requirePersisted && !persisted) {
			throw new Error(`The GitHub state of ${key} was not persisted`);
		}
	}

	private async _replaceSessionGitHubState(sessionKey: string, state: ISessionGitHubState): Promise<void> {
		const folder = resolveGitHubStateFolder(this._stateManager, sessionKey);
		if (this._isUnresolvedFolder(folder, sessionKey)) {
			return;
		}
		const currentMeta = this._stateManager.getSessionState(folder.sessionUri)?._meta;
		const currentState = readFolderGitHubState(currentMeta, folder.folderKey);
		await this._applySessionGitHubState(folder, currentMeta, currentState, state);
	}

	/**
	 * A session without working directories, or a folder changeset owner that no
	 * longer matches any chat, has no folder to record state for.
	 */
	private _isUnresolvedFolder(folder: IGitHubStateFolder, key: string): boolean {
		if (folder.folderKey !== undefined) {
			return false;
		}
		if (folder.isSessionFolder) {
			this._logService.trace(`[AgentHostGitStateService] Skipping GitHub state update for ${key}: the session has no working directory`);
		} else {
			this._logService.warn(`[AgentHostGitStateService] Skipping GitHub state update for ${key}: its folder no longer matches any chat`);
		}
		return true;
	}

	/**
	 * @param passive whether the state was found without the user's source control action, as for a folder other than the
	 * session's first or a repository found in one: it is recorded for the folder only, and never becomes the session's
	 * latest outcome (which a session merge recorded, for example).
	 * @returns whether the state was persisted.
	 */
	private async _applySessionGitHubState(folder: IGitHubStateFolder, currentMeta: SessionSummaryMeta | undefined, currentState: ISessionGitHubState | undefined, state: ISessionGitHubState, passive = false): Promise<boolean> {
		const sessionKey = folder.sessionUri;
		let nextState = state;
		const currentPullRequest = getSessionRelatedPullRequestUrls(currentState)[0];
		const nextPullRequest = getSessionRelatedPullRequestUrls(nextState)[0];
		const nextPullRequestStateApplies = nextState.pullRequestStateUrl !== undefined
			&& nextPullRequest !== undefined
			&& getPullRequestUrlKey(nextState.pullRequestStateUrl) === getPullRequestUrlKey(nextPullRequest);
		if ((currentPullRequest !== nextPullRequest && state.pullRequestStateUrl === undefined)
			|| (nextState.pullRequestStateUrl !== undefined && !nextPullRequestStateApplies)) {
			const { pullRequestState: _ignoredState, pullRequestStateUrl: _ignoredStateUrl, ...stateWithoutPullRequestStatus } = nextState;
			nextState = stateWithoutPullRequestStatus;
		}
		const currentSourceControlState = readSessionSourceControlState(currentMeta);
		const nextSourceControlState = !passive && nextPullRequest && nextPullRequest !== currentPullRequest
			? { ...currentSourceControlState, latestOutcome: SessionSourceControlOutcome.PullRequest } satisfies ISessionSourceControlState
			: currentSourceControlState;
		const sourceControlStateChanged = !objectEquals(currentSourceControlState, nextSourceControlState);

		if (objectEquals(currentState, nextState) && !sourceControlStateChanged) {
			return this._saveGitHubState(folder);
		}

		// Update session state manager
		const nextMeta = withSessionSourceControlState(withFolderGitHubState(currentMeta, folder.folderKey, nextState, folder.workingDirectory), nextSourceControlState);
		this._stateManager.setSessionMeta(sessionKey, nextMeta);
		this._onDidChangeSessionGitHubState.fire(sessionKey);

		// Update session database
		const persisted = await this._saveGitHubState(folder);
		if (sourceControlStateChanged && nextSourceControlState) {
			await this._saveSessionState(sessionKey, META_SOURCE_CONTROL_STATE, JSON.stringify(nextSourceControlState));
		}
		return persisted;
	}

	/**
	 * Persists the GitHub state of every folder of a session. Saves are
	 * serialized per session and read the live state, so concurrent updates to
	 * different folders are never lost.
	 */
	private _saveGitHubState(folder: IGitHubStateFolder): Promise<boolean> {
		return this._gitHubStateSaves.queue(folder.sessionUri, async () => {
			const meta = this._stateManager.getSessionState(folder.sessionUri)?._meta;
			return this._saveSessionState(folder.sessionUri, META_GITHUB_DATA_STATE, JSON.stringify(Object.fromEntries(readSessionGitHubData(meta))));
		});
	}

	/**
	 * Resolves the base branch recorded for `sessionKey` exactly as recorded (e.g. `refs/remotes/origin/main`), falling
	 * back to the full ref its Git state names. Without either, it is `undefined` and the git service derives the default
	 * branch's ref.
	 */
	async resolveSessionBaseBranchRef(sessionKey: string): Promise<string | undefined> {
		const state = this._getStateForGitScope(sessionKey);
		const gitStateBaseBranch = this.getSessionGitState(sessionKey)?.baseBranchRef;
		const isChat = isAhpChatChannel(sessionKey);
		// Chats sharing a folder scope read the base of the chat representing it, which the Branch Changes diff reads and the base's writers record.
		const source = isChat ? resolveBranchChangesetScopeForOwner(this._stateManager, resolveBranchChangesetScopeForSource(this._stateManager, sessionKey).ownerUri)?.sourceUri ?? sessionKey : sessionKey;
		const isSessionFolder = resolveGitHubStateFolder(this._stateManager, source).isSessionFolder;
		if (!isSessionFolder && this._chatOwnership.isRegisteredDefaultChat(source)) {
			return gitStateBaseBranch;
		}

		const workingDirectory = state?.workingDirectories?.[0];
		if (!workingDirectory) {
			return gitStateBaseBranch;
		}
		// `sessionKey` may be a chat: its base branch is the one recorded for its folder scope in its session's state.
		const session = isChat ? this._chatOwnership.getChatOwner(sessionKey) : sessionKey;
		if (session === undefined) {
			return gitStateBaseBranch;
		}
		try {
			const persisted = await this._sessionStateStore.readBaseBranchWithoutImport(URI.parse(session), isChat && !this._chatOwnership.isRegisteredDefaultChat(source) ? source : undefined);
			return persisted || gitStateBaseBranch;
		} catch (error) {
			this._logService.warn(`[AgentHostGitStateService] Failed to read the persisted base branch for ${sessionKey}`, error);
			return gitStateBaseBranch;
		}
	}

	async recordSessionMerge(sessionKey: string, commit: string): Promise<void> {
		const currentMeta = this._stateManager.getSessionState(sessionKey)?._meta;
		const currentState = readSessionSourceControlState(currentMeta);
		const nextState: ISessionSourceControlState = {
			...currentState,
			merge: { commit },
			latestOutcome: SessionSourceControlOutcome.Merge,
		};
		if (objectEquals(currentState, nextState)) {
			await this._saveSessionState(sessionKey, META_SOURCE_CONTROL_STATE, JSON.stringify(nextState));
			return;
		}

		this._stateManager.setSessionMeta(sessionKey, withSessionSourceControlState(currentMeta, nextState));
		await this._saveSessionState(sessionKey, META_SOURCE_CONTROL_STATE, JSON.stringify(nextState));
	}

	private async _setSessionGitState(sessionKey: string, gitState: ISessionGitState | undefined): Promise<void> {
		// Update session state manager
		const currentMeta = this._stateManager.getSessionState(sessionKey)?._meta;
		const nextMeta = withSessionGitState(currentMeta, gitState);
		this._stateManager.setSessionMeta(sessionKey, nextMeta);

		// Update session database
		if (gitState) {
			await this._saveSessionState(sessionKey, META_GIT_STATE, JSON.stringify(gitState));
		} else {
			await this._deleteSessionState(sessionKey, [META_GIT_STATE]);
		}
	}

	/**
	 * Records a chat's Git state: the session's own, when the chat is the session's default chat working in its first
	 * folder, otherwise the state of the chat's folders. Returns the session when it recorded the session's own state.
	 */
	private async _setChatGitState(sessionKey: string, gitState: ISessionGitState | undefined): Promise<string | undefined> {
		const scope = resolveBranchChangesetScopeForSource(this._stateManager, sessionKey);
		if (this._chatOwnership.isRegisteredDefaultChat(sessionKey) && scope.workingDirectories[0] === this._stateManager.getSessionSummary(scope.sessionUri)?.workingDirectories?.[0]) {
			await this._setSessionGitState(scope.sessionUri, gitState);
			return scope.sessionUri;
		}
		await this.setFolderGitState(scope.sessionUri, scope.workingDirectories, gitState);
		return undefined;
	}

	async setFolderGitState(sessionKey: string, workingDirectories: readonly string[], gitState: ISessionGitState | undefined): Promise<void> {
		const scopeId = getWorkingDirectoryScopeId(workingDirectories);
		const currentMeta = this._stateManager.getSessionState(sessionKey)?._meta;
		this._stateManager.setSessionMeta(sessionKey, withFolderScopeGitState(currentMeta, scopeId, gitState, workingDirectories));
		await this._gitStateSaves.queue(sessionKey, async () => {
			const gitData = readSessionGitData(this._stateManager.getSessionState(sessionKey)?._meta);
			await this._saveSessionState(sessionKey, META_GIT_DATA_STATE, JSON.stringify(Object.fromEntries(gitData)));
		});
	}

	async setSessionBaseBranch(sessionKey: string, baseBranch: BaseBranch): Promise<void> {
		const gitState = this.getSessionGitState(sessionKey);
		if (!gitState) {
			return;
		}
		const nextGitState: ISessionGitState = { ...gitState, baseBranchRef: baseBranch.ref, baseBranchName: baseBranch.branch };
		if (isAhpChatChannel(sessionKey)) {
			await this._setChatGitState(sessionKey, nextGitState);
		} else {
			await this._setSessionGitState(sessionKey, nextGitState);
		}
	}

	/** @returns whether the value was written; a session that is not materialized yet is skipped. */
	private async _saveSessionState(sessionKey: string, key: string, value: string): Promise<boolean> {
		// Skip saving session state if the session is not materialized
		const state = this._stateManager.getSessionState(sessionKey);
		if (state?.lifecycle === SessionLifecycle.Creating) {
			return false;
		}

		try {
			const resource = URI.parse(sessionKey);
			await this._sessionStateStore.writeMetadata(resource, resource, { [key]: value }, SessionStateMirrorFlush.Coalesced);
			return true;
		} catch (error) {
			this._logService.warn(`[AgentHostGitStateService][_saveSessionState] Failed to persist ${key}`, error);
			return false;
		}
	}

	private async _deleteSessionState(sessionKey: string, keys: readonly string[]): Promise<void> {
		const state = this._stateManager.getSessionState(sessionKey);
		if (state?.lifecycle === SessionLifecycle.Creating) {
			return;
		}

		try {
			const resource = URI.parse(sessionKey);
			await this._sessionStateStore.writeMetadata(resource, resource, Object.fromEntries(keys.map(key => [key, null])), SessionStateMirrorFlush.Immediate);
		} catch (error) {
			this._logService.warn(`[AgentHostGitStateService][_deleteSessionState] Failed to delete ${keys.join(', ')}`, error);
		}
	}
}

function toPullRequestLookupFailure(error: unknown): IPullRequestLookupFailure {
	if (error instanceof GitHubRequestError) {
		const ssoAuthorizationUrl = error.responseMetadata?.ssoAuthorizationUrl;
		return { kind: error.kind, message: error.message, ...(ssoAuthorizationUrl ? { ssoAuthorizationUrl } : {}) };
	}
	return { kind: 'unknown', message: error instanceof Error ? error.message : String(error) };
}
