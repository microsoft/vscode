/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { parsePullRequestUrl } from '../../github/common/githubUrls.js';
import { ILogService } from '../../log/common/log.js';
import { AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, type IChangesetOperationHandler } from '../common/agentHostChangesetOperationService.js';
import { CheckoutBlockedByLocalChangesError, GitRefType, IAgentHostGitService } from '../common/agentHostGitService.js';
import { IAgentHostGitStateService } from '../common/agentHostGitStateService.js';
import { ChangesetKind, parseChangesetUri } from '../common/changesetUri.js';
import { CheckoutOperationPreAction, checkoutOperationBranchConflictErrorData, checkoutOperationDirtyWorkingTreeErrorData, readCheckoutOperationPreAction, readCheckoutOperationPullRequestUrl, readCheckoutOperationTreeish } from '../common/meta/agentCheckoutOperationMeta.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../common/state/protocol/channels-changeset/commands.js';
import { AHP_SESSION_NOT_FOUND, JsonRpcErrorCodes, ProtocolError } from '../common/state/sessionProtocol.js';
import type { SessionState } from '../common/state/sessionState.js';
import { resolveChangesetOwnerScope } from './agentHostBranchChangesetScope.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { findRemoteForRepository, toRemoteBranch } from './shared/worktreeIsolation.js';

export class AgentHostCheckoutOperationHandler implements IChangesetOperationHandler {

	public static readonly OPERATION_CHECKOUT = AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID;

	readonly changesGitState = true;

	constructor(
		private readonly _getSessionState: (sessionKey: string) => SessionState | undefined,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostGitStateService private readonly _gitStateService: IAgentHostGitStateService,
	) { }

	async invoke(params: InvokeChangesetOperationParams, token: CancellationToken): Promise<InvokeChangesetOperationResult> {
		const parsed = parseChangesetUri(params.channel);
		if (!parsed || parsed.kind !== ChangesetKind.Uncommitted) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Not an uncommitted changeset URI: ${params.channel}`);
		}
		this._throwIfCancelled(token);

		const scope = resolveChangesetOwnerScope(this._stateManager, parsed.ownerUri);
		const sessionUri = scope.sessionUri;
		const sessionState = this._getSessionState(scope.sourceUri);
		if (!sessionState) {
			throw new ProtocolError(AHP_SESSION_NOT_FOUND, `Session not found: ${sessionUri}`);
		}

		const workingDirectoryValue = scope.workingDirectories[0];
		if (!workingDirectoryValue) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, `Changeset owner has no working directory: ${parsed.ownerUri}`);
		}
		const treeish = readCheckoutOperationTreeish(params);
		if (!treeish) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.checkout.branchMissing', "Select a branch to check out."));
		}

		const workingDirectory = URI.parse(workingDirectoryValue);
		const pullRequestUrl = readCheckoutOperationPullRequestUrl(params);
		if (treeish.startsWith('-') || (!pullRequestUrl && !await this._gitService.branchExists(workingDirectory, treeish))) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.checkout.branchInvalid', "Branch '{0}' is not an existing local branch.", treeish));
		}
		const createdBranch = pullRequestUrl ? await this._preparePullRequestBranch(workingDirectory, treeish, pullRequestUrl, token) : false;
		this._throwIfCancelled(token);
		const preCheckoutAction = readCheckoutOperationPreAction(params);
		if (preCheckoutAction) {
			await this._runPreCheckoutAction(workingDirectory, treeish, preCheckoutAction);
			this._throwIfCancelled(token);
		}

		this._logService.info(`[AgentHostCheckoutOperationHandler] Checking out ${treeish} for ${parsed.ownerUri}`);
		try {
			await this._gitService.checkout(workingDirectory, treeish);
		} catch (error) {
			// Git refuses to overwrite local changes before it switches branches, so the branch created for the checkout can go
			if (createdBranch && error instanceof CheckoutBlockedByLocalChangesError) {
				await this._gitService.deleteRefs(workingDirectory, [`refs/heads/${treeish}`]).catch(deleteError => this._logService.warn(`[AgentHostCheckoutOperationHandler] Could not delete ${treeish} after local changes blocked its checkout`, deleteError));
			}
			this._throwIfCancelled(token);

			if (!preCheckoutAction && error instanceof CheckoutBlockedByLocalChangesError) {
				throw new ProtocolError(
					JsonRpcErrorCodes.InvalidParams,
					localize('agentHost.changeset.checkout.dirty', "Your local changes would be overwritten by checkout. Commit or stash the current changes before checking out `{0}`.", treeish),
					checkoutOperationDirtyWorkingTreeErrorData(),
				);
			}

			throw new ProtocolError(JsonRpcErrorCodes.InternalError, localize('agentHost.changeset.checkout.failed', "Failed to check out '{0}': {1}", treeish, error instanceof Error ? error.message : String(error)));
		}
		this._gitStateService.setDraftPullRequestCheckout?.(scope.sessionUri, pullRequestUrl ? { pullRequestUrl, branchName: treeish } : undefined);

		return { message: { markdown: localize('agentHost.changeset.checkout.checkedOut', "Checked out branch `{0}`.", treeish) } };
	}

	/**
	 * Fetches `headRef`, the head branch of the pull request at `pullRequestUrl`, from the remote of the pull request's
	 * repository, and creates a local branch of that name tracking it unless one exists, which is checked out as it is.
	 * A local branch of that name that tracks anything else is not the pull request's: it fails the checkout rather than
	 * being checked out, or overwritten, in its place.
	 * @returns Whether it created the branch.
	 */
	private async _preparePullRequestBranch(workingDirectory: URI, headRef: string, pullRequestUrl: string, token: CancellationToken): Promise<boolean> {
		const pullRequest = parsePullRequestUrl(pullRequestUrl);
		if (!pullRequest) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.checkout.pullRequestInvalid', "'{0}' is not a valid pull request URL.", pullRequestUrl));
		}
		const host = new URL(pullRequestUrl).hostname.toLowerCase();
		const remote = findRemoteForRepository(await this._gitService.getFetchRemotes(workingDirectory) ?? [], host === 'www.github.com' ? 'github.com' : host, pullRequest.owner, pullRequest.repo);
		if (!remote) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.checkout.pullRequestNoRemote', "Pull request #{0} belongs to {1}/{2}, but the repository has no remote for it.", pullRequest.number, pullRequest.owner, pullRequest.repo));
		}
		const headBranch = toRemoteBranch(remote.name, headRef);
		const localBranch = await this._gitService.getBranch(workingDirectory, `refs/heads/${headRef}`);
		if (localBranch && (localBranch.kind !== GitRefType.Head || localBranch.upstream?.ref !== headBranch.ref)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.checkout.pullRequestBranchConflict', "The local branch '{0}' does not track the branch of pull request #{1}.", headRef, pullRequest.number), checkoutOperationBranchConflictErrorData());
		}
		try {
			await this._gitService.fetch(workingDirectory, headBranch, { timeout: 60_000 });
		} catch (error) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, localize('agentHost.changeset.checkout.pullRequestFetchFailed', "Couldn't fetch branch '{0}' of pull request #{1} from remote '{2}': {3}", headRef, pullRequest.number, remote.name, error instanceof Error ? error.message : String(error)));
		}
		this._throwIfCancelled(token);
		if (localBranch) {
			return false;
		}
		this._logService.info(`[AgentHostCheckoutOperationHandler] Creating ${headRef} tracking ${headBranch.name} for pull request #${pullRequest.number}`);
		try {
			await this._gitService.createBranch(workingDirectory, headRef, { startPoint: headBranch.ref, track: true });
		} catch (error) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, localize('agentHost.changeset.checkout.failed', "Failed to check out '{0}': {1}", headRef, error instanceof Error ? error.message : String(error)));
		}
		return true;
	}

	private async _runPreCheckoutAction(workingDirectory: URI, treeish: string, preCheckoutAction: CheckoutOperationPreAction): Promise<void> {
		try {
			if (preCheckoutAction === CheckoutOperationPreAction.Stash) {
				await this._gitService.createStash(workingDirectory, {
					message: localize('agentHost.changeset.checkout.stashMessage', "WIP: Changes before checking out {0}", treeish),
					includeUntracked: true,
				});
			} else {
				await this._gitService.commitAll(workingDirectory, localize('agentHost.changeset.checkout.commitMessage', "WIP: Save changes before checking out {0}", treeish));
			}
		} catch (error) {
			const action = preCheckoutAction === CheckoutOperationPreAction.Stash
				? localize('agentHost.changeset.checkout.stashAction', "stash")
				: localize('agentHost.changeset.checkout.commitAction', "commit");

			throw new ProtocolError(
				JsonRpcErrorCodes.InternalError,
				localize('agentHost.changeset.checkout.preActionFailed', "Failed to {0} changes before checking out '{1}': {2}", action, treeish, error instanceof Error ? error.message : String(error)),
			);
		}
	}

	private _throwIfCancelled(token: CancellationToken): void {
		if (token.isCancellationRequested) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, localize('agentHost.changeset.checkout.cancelled', "Checkout operation was cancelled."));
		}
	}
}
