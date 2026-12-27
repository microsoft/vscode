/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { RequestErrorKind } from '../../github/common/types.js';
import { ISessionGitHubState, ISessionGitState, SessionSummaryMeta } from './state/sessionState.js';
import type { IAgentHostCredentialSource } from './agentHostCredentials.js';
import type { BaseBranch } from './agentHostGitService.js';

export const META_GIT_STATE = 'agentHost.git';
/** Git state of each normalized working-directory scope in the containing session. */
export const META_GIT_DATA_STATE = 'agentHost.gitData';
/**
 * Original single-folder GitHub state of the session folder. No longer written;
 * migrated into {@link META_GITHUB_DATA_STATE} and removed on restore.
 */
export const META_GITHUB_STATE = 'agentHost.github';
/** GitHub state of every session folder, keyed by working-directory key. */
export const META_GITHUB_DATA_STATE = 'agentHost.githubData';
export const META_SOURCE_CONTROL_STATE = 'agentHost.sourceControl';

export const GIT_DB_METADATA_KEYS: Record<string, true> = {
	[META_GIT_STATE]: true,
	[META_GIT_DATA_STATE]: true,
	[META_GITHUB_STATE]: true,
	[META_GITHUB_DATA_STATE]: true,
	[META_SOURCE_CONTROL_STATE]: true,
};

export const IAgentHostGitStateService = createDecorator<IAgentHostGitStateService>('agentHostGitStateService');

/** Durable, host-owned verification intents for PR artifacts recorded from chat folders. */
export const META_PENDING_RECORDED_PULL_REQUESTS = 'agentHost.pendingRecordedPullRequests';

/** Result of associating recorded PR artifacts with one chat's working folder. */
export interface IRecordedPullRequestAssociationResult {
	readonly associated?: string;
	readonly pending: readonly string[];
	readonly unmatched: readonly string[];
}

/** A pull request whose head branch a draft's Checkout operation checked out in the draft's folder. */
export interface IDraftPullRequestCheckout {
	readonly pullRequestUrl: string;
	readonly branchName: string;
	/** The fetched branch the pull request targets (`refs/remotes/<remote>/<branch>`), which Branch Changes compare against. */
	readonly baseBranch?: string;
}

/** Options for {@link IAgentHostGitStateService.refreshSessionGitState}. */
export interface IRefreshSessionGitStateOptions {
	/**
	 * Announce the refresh through {@link IAgentHostGitStateService.onDidRefreshSessionGitState} even when the
	 * refreshed state equals the previous one. Set it when the checkout changed in ways the state does not
	 * describe, such as edits to files that were already modified, or after a Git operation.
	 */
	readonly force?: boolean;
	/**
	 * Start the read as soon as no read of the key runs, without waiting out the cooldown since the previous one.
	 * Set it when the caller changed the checkout, such as with a Git operation, and is waiting on the result.
	 */
	readonly immediate?: boolean;
}

export interface IAgentHostGitStateService {
	readonly _serviceBrand: undefined;

	/**
	 * Fires when a refresh of the git state of a session or chat observed a change, was its first, or was forced
	 * (see {@link IRefreshSessionGitStateOptions.force}). A refresh that finds nothing new does not fire it.
	 */
	readonly onDidRefreshSessionGitState: Event<string>;

	/** Fires when GitHub metadata that affects changeset operations changes. */
	readonly onDidChangeSessionGitHubState: Event<string>;

	/**
	 * Refreshes the git state for a given session. Resolves once a read of the git state that started after the
	 * call has published what it read. Reads of a key run one at a time and at most once every 5 seconds, unless
	 * {@link IRefreshSessionGitStateOptions.immediate} is set. A caller waits for the rest of the cooldown since
	 * the previous read, but not for the cooldown that follows the read serving it.
	 *
	 * A read takes the key's primary working directory when it starts, or, for a subagent session without a working
	 * directory of its own, its parent session's. A read whose key moved to another directory before it finished
	 * publishes nothing.
	 *
	 * The changeset owner of a folder-only scope that has its own Agent Merge (a folder of the session other than its
	 * first, or a repository found in one) refreshes through its session, whose read records that folder's state.
	 * @param sessionKey The key of the session, chat or folder-only changeset owner for which to refresh the git state.
	 */
	refreshSessionGitState(sessionKey: string, source?: IAgentHostCredentialSource, options?: IRefreshSessionGitStateOptions): Promise<void>;

	/** Returns the latest live or restored Git state for a session, folder-scoped chat or folder-only changeset owner. */
	readonly getSessionGitState?: (sessionKey: string) => ISessionGitState | undefined;

	/** Merges the branch identity known when an isolated worktree materializes into session metadata. */
	getMaterializedWorktreeMeta(sessionKey: string, branchName: string): SessionSummaryMeta | undefined;

	/** Publishes and persists Git state for a chat's destination before its workspace changes. */
	setFolderGitState(sessionKey: string, workingDirectories: readonly string[], gitState: ISessionGitState | undefined): Promise<void>;

	/**
	 * Publishes and persists a base branch just recorded for a session or chat in its Git state, so it shows before the
	 * next read of the checkout updates what the base determines, such as the commits ahead of it.
	 */
	setSessionBaseBranch?(sessionKey: string, baseBranch: BaseBranch): Promise<void>;

	/**
	 * Resolves the base branch of a session exactly as recorded (e.g. `refs/remotes/origin/main`), preferring the
	 * persisted `META_DIFF_BASE_BRANCH` for both isolation modes. Branch Changes compares against it;
	 * `IAgentHostGitService.resolveBaseBranch` parses it into the branch Create PR and Merge target.
	 */
	resolveSessionBaseBranchRef(sessionKey: string): Promise<string | undefined>;

	/**
	 * Returns the GitHub state of the folder a session, chat channel or folder
	 * changeset owner URI resolves to: the first folder of the chat, of the
	 * folder scope, or of the session.
	 */
	readonly getGitHubState?: (key: string) => ISessionGitHubState | undefined;

	/** Associates a recorded pull request with the invoking chat's folder only when it matches that checkout's branch. */
	readonly associateRecordedPullRequest?: (chat: string, pullRequestUrl: string, source?: IAgentHostCredentialSource) => Promise<boolean>;
	/** Verifies a batch of recorded PR artifacts, keeping unavailable candidates for later reconciliation. */
	readonly associateRecordedPullRequests?: (chat: string, urls: readonly string[], source?: IAgentHostCredentialSource) => Promise<IRecordedPullRequestAssociationResult>;
	/** Retries persisted PR associations for a session or a chat's folder. */
	readonly reconcilePendingRecordedPullRequests?: (sessionOrChat: string, allFolders?: boolean) => Promise<void>;
	/** Forgets pending associations when a recorded PR artifact is removed. */
	readonly removePendingRecordedPullRequest?: (session: string, chat: string, url: string) => Promise<void>;

	/**
	 * Remembers the pull request whose head branch the Checkout operation of the draft `sessionKey` checked out in its
	 * folder, or forgets it for `undefined`, until the draft's first send takes it ({@link takeDraftPullRequestCheckout}).
	 * A pull request picked that way predates the session, so it is not found as the session's own otherwise.
	 */
	readonly setDraftPullRequestCheckout?: (sessionKey: string, checkout: IDraftPullRequestCheckout | undefined) => void;
	/** Takes, and forgets, what {@link setDraftPullRequestCheckout} remembered for `sessionKey`. */
	readonly takeDraftPullRequestCheckout?: (sessionKey: string) => IDraftPullRequestCheckout | undefined;

	/**
	 * Merges into the GitHub state of the folder a session, chat channel or
	 * folder changeset owner URI resolves to.
	 * @param sessionKey The session, chat channel or folder changeset owner URI whose folder's GitHub state to set.
	 * @param state The GitHub state to set.
	 * @param options.requirePersisted Rejects unless the state was written to the session's persisted state, which
	 * otherwise only logs a failed write.
	 */
	setSessionGitHubState(sessionKey: string, state: ISessionGitHubState, options?: { readonly requirePersisted?: boolean }): Promise<void>;

	/** Records a successful direct merge and its resulting target-branch HEAD. */
	recordSessionMerge(sessionKey: string, commit: string): Promise<void>;

	/**
	 * Refresh git state (see {@link refreshSessionGitState}), then reconcile the actionable GitHub pull request for
	 * the current branch. For a folder-only changeset owner, that is the pull request of the folder's own branch.
	 * @param sessionKey The key of the session, chat or folder-only changeset owner for which to check the GitHub pull request.
	 * @returns Why looking up the pull request failed, if it did.
	 */
	attachSessionGitHubPullRequest(sessionKey: string, source?: IAgentHostCredentialSource): Promise<IPullRequestLookupFailure | void>;
}

/** Why looking up the pull request of a checkout's branch on GitHub failed. */
export interface IPullRequestLookupFailure {
	readonly kind: RequestErrorKind;
	readonly message: string;
	/**
	 * The GitHub page where the user authorizes the credential for an
	 * organization that enforces SAML single sign-on, when it refused the
	 * lookup for that. GitHub expires it after an hour.
	 */
	readonly ssoAuthorizationUrl?: string;
}
