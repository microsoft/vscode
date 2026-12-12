/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { getPullRequestUrlKey, parsePullRequestUrl } from '../../../../github/common/githubUrls.js';
import { AgentSession } from '../../../common/agent.js';
import { IAgentHostChangesetService } from '../../../common/agentHostChangesetService.js';
import type { IAgentHostChatContribution, IAgentHostChatContributionContext, IOutgoingTurn } from '../../../common/agentHostChatContributionsService.js';
import { IAgentHostGitService, META_DIFF_BASE_BRANCH } from '../../../common/agentHostGitService.js';
import { IAgentHostGitStateService, type IDraftPullRequestCheckout } from '../../../common/agentHostGitStateService.js';
import { IAgentHostSessionStateStore, SessionStateMirrorFlush } from '../../../common/agentHostSessionStateStore.js';
import { stringifySessionArtifacts } from '../../../common/sessionArtifacts.js';
import { getSessionPullRequestUrl } from '../../../common/sessionConfigKeys.js';
import { SessionLifecycle, withMostRecentRelatedSessionPullRequest, type URI as ProtocolURI } from '../../../common/state/sessionState.js';
import { IAgentConfigurationService } from '../../agentConfigurationService.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../../agentHostStateManager.js';
import { persistSessionMetadataValues, SESSION_ARTIFACTS_KEY } from '../../shared/persistSessionMetadata.js';
import { SessionArtifacts } from '../../shared/sessionArtifacts.js';
import { IAgentHostWorktreeIsolation } from '../../shared/worktreeIsolation.js';

/**
 * Associates a session with the pull request its first send works on when the session was not created with it, as the
 * host does for one it is created with (`AgentService._buildInitialSummary`): in a new worktree of the pull request,
 * which a draft that can still change it sends only with its first request, or in the draft's folder, checked out by
 * its Checkout operation, whose Branch Changes then compare against the branch the pull request targets. Only while
 * that checkout is still on the pull request's branch, which the user or the agent can switch away from.
 */
export class PickedPullRequestContribution extends Disposable implements IAgentHostChatContribution {
	static readonly id = 'pickedPullRequest';
	// Before the contributions that read the session's pull requests, such as the checkout hint
	readonly order = 140;

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@IAgentHostGitStateService private readonly _gitStateService: IAgentHostGitStateService,
		@IAgentHostWorktreeIsolation private readonly _worktreeIsolation: IAgentHostWorktreeIsolation,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostChangesetService private readonly _changesets: IAgentHostChangesetService,
	) {
		super();
	}

	async onOutgoingTurn(turn: IOutgoingTurn): Promise<undefined> {
		if (!this._stateManager.isDefaultChat(turn.session, turn.chat)) {
			return undefined;
		}
		// Taken on any send, so that a draft that moved to a worktree after checking out a pull request forgets it too
		const checkout = this._gitStateService.takeDraftPullRequestCheckout?.(turn.session);
		const picked = this._getWorktreePullRequest(turn.session) ?? checkout;
		const workingDirectory = turn.workingDirectories?.[0];
		const pullRequest = picked && parsePullRequestUrl(picked.pullRequestUrl);
		if (!picked || !pullRequest || !workingDirectory) {
			return undefined;
		}
		// Associated already, rather than only found: the Git state refresh after the draft's checkout can find it
		if (this._gitStateService.getGitHubState?.(turn.session)?.associatedPullRequestUrls?.some(url => getPullRequestUrlKey(url) === getPullRequestUrlKey(picked.pullRequestUrl))
			|| await this._gitService.getCurrentBranch(workingDirectory).catch(() => undefined) !== picked.branchName) {
			return undefined;
		}
		// Read once the branch is known, as the session can have materialized meanwhile
		const gitHubState = this._gitStateService.getGitHubState?.(turn.session);
		await this._gitStateService.setSessionGitHubState(turn.session, { owner: pullRequest.owner, repo: pullRequest.repo, ...withMostRecentRelatedSessionPullRequest(gitHubState, picked.pullRequestUrl, picked.branchName) });
		// A provisional session persists its artifacts once it materializes
		await new SessionArtifacts(this._stateManager, turn.session, turn.chat, (session, artifacts) => this._stateManager.getSessionState(session)?.lifecycle === SessionLifecycle.Creating
			? undefined
			: persistSessionMetadataValues(this._sessionStateStore, session, { [SESSION_ARTIFACTS_KEY]: stringifySessionArtifacts(artifacts) }))
			.recordPullRequest(picked.pullRequestUrl, picked.pullRequestUrl);
		// The send recorded the default branch as the folder's base; the folder that checks the pull request out compares against its target
		if (picked.baseBranch) {
			const session = URI.parse(turn.session);
			await this._sessionStateStore.writeMetadata(session, session, { [META_DIFF_BASE_BRANCH]: picked.baseBranch }, SessionStateMirrorFlush.Immediate);
			this._changesets.refreshChangesetCatalog(turn.chat);
		}
		return undefined;
	}

	/** The pull request the session's config checks out in a new worktree, on that worktree's branch once it was created. */
	private _getWorktreePullRequest(session: ProtocolURI): IDraftPullRequestCheckout | undefined {
		const pullRequestUrl = getSessionPullRequestUrl(this._configurationService.getSessionConfigValues(session));
		const branchName = pullRequestUrl && this._worktreeIsolation.sessionWorktreeInfo(AgentSession.id(session))?.branchName;
		return pullRequestUrl && branchName ? { pullRequestUrl, branchName } : undefined;
	}
}
