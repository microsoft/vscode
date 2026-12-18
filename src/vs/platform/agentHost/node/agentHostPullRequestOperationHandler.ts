/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { equals } from '../../../base/common/objects.js';
import { isEqualOrParent, relativePath } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { IGitHubAccountClient } from '../../github/common/account/account.js';
import { PullRequestSummary } from '../../github/common/core/pullRequests.js';
import { PullRequestMergeMethod } from '../../github/common/githubPullRequestService.js';
import { GitHubRequestTimeoutError } from '../../github/common/githubTypes.js';
import { ILogService } from '../../log/common/log.js';
import { AgentSession } from '../common/agent.js';
import { AgentHostCreatePullRequestOperationId, type IChangesetOperationHandler } from '../common/agentHostChangesetOperationService.js';
import { buildConversationContext } from '../common/agentHostConversationContext.js';
import { captureCredentialSource, type IAgentHostCredentialSource } from '../common/agentHostCredentials.js';
import { IAgentHostGitService, parseUpstreamBranchName, type BaseBranch } from '../common/agentHostGitService.js';
import { getWorkingDirectoryKey } from '../common/agentHostWorkingDirectories.js';
import { readAgentMergeFolderState, withAgentMergeFolderState } from '../common/agentMerge.js';
import { parseChangesetUri, parseFolderChangesetOwnerUri } from '../common/changesetUri.js';
import { createPullRequestDetailsResult, readPullRequestConversationMeta, readPullRequestOperationMeta, readPullRequestValidationMeta, type IPullRequestContext, type IPullRequestCreateOptions, type IPullRequestDetails } from '../common/meta/agentPullRequestOperationMeta.js';
import { SessionConfigKey } from '../common/sessionConfigKeys.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../common/state/protocol/channels-changeset/commands.js';
import type { AuthRequiredErrorData } from '../common/state/protocol/common/errors.js';
import { AHP_AUTH_REQUIRED, AHP_SESSION_NOT_FOUND, JsonRpcErrorCodes, ProtocolError } from '../common/state/sessionProtocol.js';
import { readFolderGitHubState, readSessionGitState, type ChangesetOperationFollowUp, type ISessionFileDiff, type ISessionWithDefaultChat } from '../common/state/sessionState.js';
import { IAgentConfigurationService } from './agentConfigurationService.js';
import { IAgentHostAuthenticationService } from './agentHostAuthenticationService.js';
import { getDiffBaseBranch, isFolderOnlyScope, isSessionChatInFolder, readSessionFolderScopeGitState, resolveChangesetOwnerScope, resolveGitHubStateFolder } from './agentHostBranchChangesetScope.js';
import { IAgentHostGitHubEndpointService } from './agentHostGitHubEndpointService.js';
import { IAgentHostGitHubService } from './agentHostGitHubService.js';
import { parseGitHubOwnerRepoFromUrl } from './agentHostGitService.js';
import { findPullRequestByHeadBranch } from './agentHostPullRequestAssociationResolver.js';
import { IAgentHostPullRequestAutopilotService, type IPullRequestAutopilotResult } from './agentHostPullRequestAutopilot.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { AgentHostUtilityModelUnavailableError, AgentHostUtilityModelUnavailableReason, IAgentHostUtilityModelService, type IAgentHostUtilityModelContext } from './agentHostUtilityModelService.js';
import { getAgentMergeConfiguration, isAgentMergeEnabled } from './agentMergeConfiguration.js';
import { IAgentBranchNameGenerator } from './shared/agentBranchNameGenerator.js';
import { type ICopilotUtilityChatMessage } from './shared/copilotUtilityModelService.js';

/**
 * Soft upper bound, in characters, for the conversation context fed to the
 * utility model when generating a PR title and description. Sized to stay
 * within the small model's context window while leaving room for the changed
 * file summary and prompt scaffolding.
 */
const MAX_PR_CONVERSATION_CONTEXT_CHARS = 12_000;

/**
 * Soft upper bound, in characters, for the changed-file summary fed to the
 * utility model when generating a PR title and description.
 */
const MAX_PR_CHANGE_SUMMARY_CHARS = 4_000;

type PullRequestCreationConfiguration = Pick<IPullRequestCreateOptions, 'draft' | 'agentMerge' | 'agentMergeOptions' | 'autopilot' | 'autoMergeMethod'>;
type AutopilotOutcome = ({ readonly kind: 'enabled' } & IPullRequestAutopilotResult) | { readonly kind: 'failed'; readonly error: string };
type RepositoryMergeSettings = Pick<IPullRequestDetails, 'autoMergeAllowed' | 'mergeMethods'>;

export interface PullRequestCreatedEvent {
	readonly sessionKey: string;
	/** The changeset owner the pull request was created from; resolves the folder that owns it. */
	readonly ownerUri: string;
	/** The validated chat that initiated Create PR, when supplied by the client. */
	readonly conversationChat?: string;
	readonly pullRequestUrl: string;
	readonly pullRequestNumber: number;
	readonly pullRequestTitle?: string;
	/** The head branch the pull request was created (or found) for. */
	readonly branchName: string;
}

/** Records a created pull request as a session artifact and returns the artifact's ID. */
export type PullRequestCreatedHandler = (event: PullRequestCreatedEvent) => Promise<string | void>;

/**
 * Server-side handler for pull request creation changeset operations advertised
 * on git-backed sessions whose working directory has a GitHub remote.
 * Operation availability is recomputed by
 * `AgentHostChangesetOperationService.updateOperations`.
 *
 * The flow:
 *
 * 1. Resolve session → working directory + current/base branch from
 *    {@link ISessionGitState}.
 * 2. If the current branch is the base branch, create a generated session branch.
 * 3. Commit any uncommitted working-tree changes.
 * 4. Push the current branch to its GitHub upstream remote (with `--set-upstream` when missing).
 * 5. Resolve `owner` / `repo` from the GitHub remote the base branch is on,
 *    else from {@link ISessionGitState.githubOwner} / {@link ISessionGitState.githubRepo}
 *    (populated by the git probe).
 * 6. Reuse an existing PR for the branch, or POST `/repos/{owner}/{repo}/pulls`
 *    via {@link IAgentHostGitHubService}.
 * 7. Record the PR as a session artifact and associate it with the branch.
 * 8. Return the PR URL as an {@link InvokeChangesetOperationResult.followUp}.
 */
export class AgentHostPullRequestOperationHandler implements IChangesetOperationHandler {

	public static readonly OPERATION_CREATE_PR = AgentHostCreatePullRequestOperationId.Create;
	public static readonly OPERATION_CREATE_DRAFT_PR = AgentHostCreatePullRequestOperationId.CreateDraft;
	public static readonly OPERATION_CREATE_PR_AUTO_MERGE = AgentHostCreatePullRequestOperationId.CreateAutoMerge;
	public static readonly OPERATION_CREATE_PR_AUTO_SQUASH = AgentHostCreatePullRequestOperationId.CreateAutoSquash;
	public static readonly OPERATION_CREATE_PR_AUTO_REBASE = AgentHostCreatePullRequestOperationId.CreateAutoRebase;
	public static readonly OPERATION_CREATE_PR_AGENT_MERGE = AgentHostCreatePullRequestOperationId.CreateAgentMerge;
	public static readonly OPERATION_CREATE_DRAFT_PR_AGENT_MERGE = AgentHostCreatePullRequestOperationId.CreateDraftAgentMerge;

	readonly changesGitState = true;

	constructor(
		private readonly _draft: boolean,
		private readonly _autoMergeMethod: PullRequestMergeMethod | undefined,
		private readonly _enableAgentMerge: boolean,
		private readonly _getSessionState: (sessionKey: string) => ISessionWithDefaultChat | undefined,
		/** Resolves the base branch exactly as recorded (e.g. `refs/remotes/origin/main`), which Branch Changes compares against. */
		private readonly _resolveBaseBranch: (sessionKey: string) => Promise<string | undefined>,
		private readonly _onPullRequestCreated: PullRequestCreatedHandler,
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@IAgentHostGitHubService private readonly _gitHubService: IAgentHostGitHubService,
		@IAgentHostGitHubEndpointService private readonly _gitHubEndpointService: IAgentHostGitHubEndpointService,
		@IAgentHostUtilityModelService private readonly _utilityModelService: IAgentHostUtilityModelService,
		@IAgentBranchNameGenerator private readonly _branchNameGenerator: IAgentBranchNameGenerator,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostPullRequestAutopilotService private readonly _autopilotService: IAgentHostPullRequestAutopilotService,
	) { }

	async invoke(params: InvokeChangesetOperationParams, token: CancellationToken, source?: IAgentHostCredentialSource): Promise<InvokeChangesetOperationResult> {
		source = this.captureCredentialSource(params, source);
		return this._withClient(params, token, source, client => this._invoke(params, token, client, source));
	}

	async prepare(params: InvokeChangesetOperationParams, token: CancellationToken, source?: IAgentHostCredentialSource): Promise<InvokeChangesetOperationResult> {
		source = this.captureCredentialSource(params, source);
		return this._withClient(params, token, source, async client => {
			const expectedContext = readPullRequestValidationMeta(params);
			const { sessionUri, sourceUri, ownerUri, conversationState, conversationChat, workingDirectory, gitHubState, branchName, baseBranchName, diffBaseBranch, preparationContext } = await this._resolveContext(params, token, expectedContext, source);
			if (expectedContext) {
				return {};
			}
			let capabilities: RepositoryMergeSettings;
			try {
				capabilities = await this._getRepositoryMergeSettings(client, gitHubState.owner, gitHubState.repo, token);
			} catch (err) {
				this._throwIfCancelled(token);
				this._logService.warn('[AgentHostPullRequestOperationHandler] Could not read repository merge settings; GitHub auto-merge is unavailable during PR preparation.', err);
				capabilities = { autoMergeAllowed: false, mergeMethods: [] };
			}
			this._throwIfCancelled(token);
			const branchChanges = await this._getBranchChanges(workingDirectory, sourceUri, diffBaseBranch, token);
			let title = '';
			let description = '';
			let generationError: string | undefined;
			try {
				({ title, description } = await this._generateTitleAndDescription(conversationState, { session: sessionUri, chat: conversationChat, credentialSource: source }, workingDirectory, branchName, baseBranchName, branchChanges, token));
			} catch (err) {
				this._throwIfCancelled(token);
				generationError = this._reportGenerationError(err);
			}
			this._throwIfCancelled(token);
			const agentMergeAvailable = this._isAgentMergeEnabled();
			const gitHubFolder = resolveGitHubStateFolder(this._stateManager, ownerUri);
			const sessionFolderKey = resolveGitHubStateFolder(this._stateManager, sessionUri).folderKey;
			const folderState = readAgentMergeFolderState(this._configurationService.getSessionConfigValues(sessionUri), gitHubFolder.folderKey, sessionFolderKey);
			const configuration = agentMergeAvailable
				? getAgentMergeConfiguration(this._configurationService, folderState?.overrides)
				: undefined;
			return createPullRequestDetailsResult({
				title,
				description,
				branchName,
				baseBranchName,
				repository: `${gitHubState.owner}/${gitHubState.repo}`,
				context: preparationContext,
				...capabilities,
				agentMergeAvailable,
				autopilotAvailable: this._autopilotService.isAvailable(),
				...(configuration ? {
					agentMergeOptions: {
						addressReviews: configuration.addressReviews,
						fixCI: configuration.fixCI,
						resolveConflicts: configuration.resolveConflicts,
						mergePullRequest: configuration.mergePullRequest,
					},
				} : {}),
				...(generationError !== undefined ? { generationError } : {}),
			});
		});
	}

	captureCredentialSource(params: InvokeChangesetOperationParams, source?: IAgentHostCredentialSource): IAgentHostCredentialSource | undefined {
		const parsed = parseChangesetUri(params.channel);
		const chat = parsed ? resolveChangesetOwnerScope(this._stateManager, parsed.ownerUri).sourceUri : undefined;
		source ??= chat ? this._authenticationService.getSessionCredentialSource(chat) : undefined;
		const rawSource = source;
		const session = parsed ? resolveChangesetOwnerScope(this._stateManager, parsed.ownerUri).sessionUri : undefined;
		return rawSource ? captureCredentialSource({
			principal: rawSource.principal,
			getCredential: request => rawSource.getCredential({ ...request, session }),
		}, [
			this._gitHubEndpointService.getRepoResource(),
			{ ...this._gitHubEndpointService.getCopilotResource(), required: false },
		]) : undefined;
	}

	private async _withClient(params: InvokeChangesetOperationParams, token: CancellationToken, source: IAgentHostCredentialSource | undefined, operation: (client: IGitHubAccountClient) => Promise<InvokeChangesetOperationResult>): Promise<InvokeChangesetOperationResult> {
		this._throwIfCancelled(token);
		const store = new DisposableStore();
		try {
			const parsed = parseChangesetUri(params.channel);
			const session = parsed ? resolveChangesetOwnerScope(this._stateManager, parsed.ownerUri).sourceUri : undefined;
			const client = store.add(this._gitHubService.acquireRepositoryApiClient(token, source, session));
			return await operation(client);
		} catch (error) {
			this._throwIfCancelled(token);
			throw error;
		} finally {
			store.dispose();
		}
	}

	private async _getRepositoryMergeSettings(client: IGitHubAccountClient, owner: string, repo: string, token: CancellationToken): Promise<RepositoryMergeSettings> {
		const repository = await client.repositories.get({ owner, repo }, token, { caller: 'agentHost.pullRequest' });
		if (repository.allow_auto_merge === undefined
			|| repository.allow_merge_commit === undefined
			|| repository.allow_squash_merge === undefined
			|| repository.allow_rebase_merge === undefined) {
			this._logService.warn('[AgentHostPullRequestOperationHandler] Repository merge settings are incomplete; GitHub auto-merge is unavailable.');
			return { autoMergeAllowed: false, mergeMethods: [] };
		}
		const mergeMethods: PullRequestMergeMethod[] = [];
		if (repository.allow_merge_commit) {
			mergeMethods.push('MERGE');
		}
		if (repository.allow_squash_merge) {
			mergeMethods.push('SQUASH');
		}
		if (repository.allow_rebase_merge) {
			mergeMethods.push('REBASE');
		}
		return { autoMergeAllowed: repository.allow_auto_merge, mergeMethods };
	}

	private async _resolveContext(params: InvokeChangesetOperationParams, token: CancellationToken, expectedContext?: IPullRequestContext, source?: IAgentHostCredentialSource) {
		const parsed = parseChangesetUri(params.channel);
		if (!parsed) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Not a changeset URI: ${params.channel}`);
		}
		this._throwIfCancelled(token);

		const scope = resolveChangesetOwnerScope(this._stateManager, parsed.ownerUri);
		const sessionUri = scope.sessionUri;
		const sessionState = this._getSessionState(scope.sourceUri);
		if (!sessionState) {
			throw new ProtocolError(AHP_SESSION_NOT_FOUND, `Session not found: ${sessionUri}`);
		}

		const workingDirectoryStr = parseFolderChangesetOwnerUri(parsed.ownerUri)
			? scope.workingDirectories[0]
			: sessionState.workingDirectories?.[0] ?? scope.workingDirectories[0];
		if (!workingDirectoryStr) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, `Changeset owner has no working directory: ${parsed.ownerUri}`);
		}
		const conversation = this._getConversation(sessionUri, workingDirectoryStr, readPullRequestConversationMeta(params));
		const conversationState = conversation?.state ?? sessionState;

		const gitHubFolder = resolveGitHubStateFolder(this._stateManager, parsed.ownerUri);
		const gitHubState = readFolderGitHubState(this._stateManager.getSessionState(sessionUri)?._meta ?? sessionState._meta, gitHubFolder.folderKey);

		const workingDirectory = URI.parse(workingDirectoryStr);
		// The session's saved Git state describes the session folder only.
		const storedGitState = gitHubFolder.isSessionFolder ? readSessionGitState(sessionState._meta) : undefined;
		// A folder of the session on its own uses its own base branch, the one its Branch Changes compare against, not that of the
		// conversation's folder.
		let recordedBaseBranch: string | undefined;
		if (isFolderOnlyScope(this._stateManager, scope)) {
			recordedBaseBranch = getDiffBaseBranch(readSessionFolderScopeGitState(this._stateManager, scope));
		} else {
			recordedBaseBranch = await this._resolveBaseBranch(scope.sourceUri);
		}
		const baseBranch = recordedBaseBranch ? await this._gitService.resolveBaseBranch(workingDirectory, recordedBaseBranch) : undefined;

		const currentGitState = await this._gitService.getSessionGitState(workingDirectory, recordedBaseBranch);
		if (expectedContext && (!currentGitState?.branchName || currentGitState.isDetachedHead || currentGitState.hasGitHubRemote === false)) {
			throw this._stalePreparationError();
		}
		const gitState = currentGitState ?? storedGitState;
		const branchName = gitState?.branchName ?? await this._gitService.getCurrentBranch(workingDirectory);
		if (!branchName) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, `Could not determine current branch for ${workingDirectory}`);
		}

		const defaultBranch = await this._gitService.getDefaultBranch(workingDirectory);
		const baseBranchName = baseBranch?.branch ?? gitState?.baseBranchName ?? defaultBranch?.name;
		if (!baseBranchName) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, `Could not determine base branch for ${workingDirectory}`);
		}
		// The pull request targets the branch name; its changes are the Branch Changes, compared against the recorded base,
		// else the base the git state compares against.
		const diffBaseBranch = recordedBaseBranch ?? gitState?.baseBranchRef ?? baseBranchName;

		const repositoryOwner = currentGitState?.githubOwner ?? gitHubState?.owner;
		const repositoryName = currentGitState?.githubRepo ?? gitHubState?.repo;
		if (!repositoryOwner || !repositoryName) {
			throw new ProtocolError(
				JsonRpcErrorCodes.InternalError,
				`Changeset owner's working directory is not a GitHub-backed git repo: ${parsed.ownerUri}`,
			);
		}
		// The pull request goes to the repository of the remote the base branch is on; the branch is pushed as before.
		const repository = await this._getBaseBranchRepository(workingDirectory, baseBranch) ?? { owner: repositoryOwner, repo: repositoryName };
		const preparationContext: IPullRequestContext = {
			workingDirectory: workingDirectory.toString(),
			repository: `${repository.owner}/${repository.repo}`,
			branchName,
			baseBranchName,
			...(gitState?.githubHeadOwner ? { headOwner: gitState.githubHeadOwner } : {}),
			...(gitState?.upstreamBranchName ? { upstreamBranchName: gitState.upstreamBranchName } : {}),
		};
		if (expectedContext && !equals(expectedContext, preparationContext)) {
			throw this._stalePreparationError();
		}

		const repoResource = this._gitHubEndpointService.getRepoResource();
		const authToken = this._authenticationService.getAuthToken({
			session: sessionUri,
			resource: repoResource.resource,
			scopes: repoResource.scopes_supported,
		}, source);
		if (!authToken) {
			throw new ProtocolError(
				AHP_AUTH_REQUIRED,
				localize('agentHost.changeset.pr.authRequired', "Sign in to GitHub with repository access to create a pull request."),
				{ resources: [repoResource] } satisfies AuthRequiredErrorData,
			);
		}
		this._throwIfCancelled(token);

		return {
			sessionUri, sourceUri: scope.sourceUri, ownerUri: parsed.ownerUri, isSessionGitHubFolder: gitHubFolder.isSessionFolder,
			sessionState, conversationState, conversationChat: conversation?.chat, workingDirectory, recordedBaseBranch, diffBaseBranch, gitState, branchName, baseBranchName, authToken,
			gitHubState: repository, defaultHeadOwner: repositoryOwner, preparationContext,
		};
	}

	/** The GitHub repository of the remote a remote base branch is on, which its pull request targets. */
	private async _getBaseBranchRepository(workingDirectory: URI, baseBranch: BaseBranch | undefined): Promise<{ readonly owner: string; readonly repo: string } | undefined> {
		if (baseBranch?.kind !== 'remote') {
			return undefined;
		}
		const url = (await this._gitService.getFetchRemotes(workingDirectory))?.find(remote => remote.name === baseBranch.remote)?.url;
		return url ? parseGitHubOwnerRepoFromUrl(url) : undefined;
	}

	/**
	 * The conversation of the chat Create PR was opened from. Chats sharing a
	 * folder share its changeset, whose representative chat may be a different
	 * one. The client-named chat is used only when it is a chat of this session
	 * working in the changeset's folder, and only for conversation context:
	 * working directory, branches and Git stay folder-scoped.
	 */
	private _getConversation(sessionUri: string, workingDirectory: string, requestedChat: string | undefined): { readonly chat: string; readonly state: ISessionWithDefaultChat } | undefined {
		if (!requestedChat || !isSessionChatInFolder(this._stateManager, sessionUri, requestedChat, getWorkingDirectoryKey(workingDirectory))) {
			return undefined;
		}
		const state = this._getSessionState(requestedChat);
		return state ? { chat: requestedChat, state } : undefined;
	}

	private _stalePreparationError(): ProtocolError {
		return new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.pr.stalePreparation', "The repository or branches have changed since this pull request was prepared. Reopen Create PR to review the current details."));
	}

	private async _invoke(params: InvokeChangesetOperationParams, token: CancellationToken, client: IGitHubAccountClient, source?: IAgentHostCredentialSource): Promise<InvokeChangesetOperationResult> {
		this._throwIfCancelled(token);
		const submitted = readPullRequestOperationMeta(params);
		const options: PullRequestCreationConfiguration = submitted ?? {
			draft: this._draft,
			autoMergeMethod: this._autoMergeMethod,
			agentMerge: this._enableAgentMerge,
		};
		this._validateAgentMergeAvailable(options);
		this._validateAutopilotAvailable(options);
		const context = await this._resolveContext(params, token, submitted?.expectedContext, source);
		const { sessionUri, sourceUri, ownerUri, sessionState, conversationState, conversationChat, workingDirectory, gitHubState, defaultHeadOwner, recordedBaseBranch, baseBranchName, diffBaseBranch, authToken } = context;
		let { gitState, branchName } = context;
		if (submitted?.autoMergeMethod) {
			const capabilities = await this._getRepositoryMergeSettings(client, gitHubState.owner, gitHubState.repo, token);
			if (!capabilities.autoMergeAllowed || !capabilities.mergeMethods.includes(submitted.autoMergeMethod)) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.pr.autoMergeUnavailable', "The repository does not allow the requested auto-merge method."));
			}
		}
		this._throwIfCancelled(token);
		this._validateAgentMergeAvailable(options);
		if (submitted && !submitted.agentMerge) {
			this._disableAgentMerge(sessionUri, ownerUri);
		}

		const hasUncommitted = await this._gitService.hasUncommittedChanges(workingDirectory);
		this._throwIfCancelled(token);

		// Create a new branch if the current branch is the same
		// as the base branch and there are uncommitted changes
		if (hasUncommitted && branchName === baseBranchName) {
			const branchPrefix = sessionState.config?.values[SessionConfigKey.WorktreeBranchPrefix];

			try {
				const generatedBranchName = await this._branchNameGenerator.generateBranchName({
					sessionId: URI.parse(sessionUri).path.split('/').filter(Boolean).pop() ?? sessionUri,
					agentSessionId: AgentSession.id(sessionUri),
					message: conversationState.turns.find(turn => turn.message.text.trim())?.message.text,
					githubToken: authToken,
					cancellationToken: token,
					branchPrefix: typeof branchPrefix === 'string' ? branchPrefix : undefined,
					branchNameCollides: candidate => this._gitService.branchExists(workingDirectory, candidate).catch(() => true),
				});

				this._throwIfCancelled(token);
				this._logService.info(`[AgentHostPullRequestOperationHandler] Creating branch ${generatedBranchName} for session ${sessionUri}`);

				await this._gitService.createBranch(workingDirectory, generatedBranchName, { checkout: true });
				branchName = generatedBranchName;

				gitState = await this._gitService.getSessionGitState(workingDirectory, recordedBaseBranch);
			} catch (err) {
				this._throwIfCancelled(token);
				throw new ProtocolError(JsonRpcErrorCodes.InternalError, `Failed to create a branch before creating a pull request: ${err instanceof Error ? err.message : String(err)}`);
			}
		}

		if (hasUncommitted) {
			this._throwIfCancelled(token);
			this._logService.info(`[AgentHostPullRequestOperationHandler] Committing uncommitted changes for session ${sessionUri}`);

			try {
				await this._gitService.commitAll(workingDirectory, this._formatCommitMessage(branchName));
			} catch (err) {
				this._throwIfCancelled(token);
				throw new ProtocolError(JsonRpcErrorCodes.InternalError, `Failed to commit changes before creating a pull request: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		this._throwIfCancelled(token);

		const branchChanges = await this._getBranchChanges(workingDirectory, sourceUri, diffBaseBranch, token);

		const githubHeadOwner = gitState?.githubHeadOwner;
		const upstreamBranch = githubHeadOwner ? parseUpstreamBranchName(gitState?.upstreamBranchName) : undefined;
		// The head owner follows the remote the push targets: the upstream remote, else the branch's push remote, else the
		// GitHub remote a push defaults to.
		const headOwner = githubHeadOwner ?? defaultHeadOwner;
		const headBranch = upstreamBranch?.branch ?? branchName;
		const pushRef = headBranch === branchName ? branchName : `${branchName}:${headBranch}`;
		const createHead = headOwner === gitHubState.owner ? headBranch : `${headOwner}:${headBranch}`;

		this._logService.info(`[AgentHostPullRequestOperationHandler] Pushing branch ${branchName} to ${upstreamBranch?.remote ?? 'its default push remote'} for session ${sessionUri}`);
		const upstreamPresent = await this._gitService.hasUpstream(workingDirectory, branchName);
		this._throwIfCancelled(token);
		try {
			await this._gitService.push(workingDirectory, { remote: upstreamBranch?.remote, ref: pushRef, setUpstream: !upstreamPresent });
		} catch (err) {
			this._throwIfCancelled(token);
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, `Failed to push branch '${branchName}': ${err instanceof Error ? err.message : String(err)}`);
		}
		this._throwIfCancelled(token);

		const head = `${headOwner}:${headBranch}`;
		const existing = await findPullRequestByHeadBranch(client.pullRequests, gitHubState, head, token, { caller: 'agentHost.pullRequest' });
		if (existing) {
			this._throwIfCancelled(token);
			return await this._finalize(existing, true, sessionUri, ownerUri, conversationChat, gitHubState.owner, gitHubState.repo, branchName, client, token, options, source);
		}
		this._throwIfCancelled(token);

		let generated: { title: string; description: string } | undefined;
		if (!submitted) {
			try {
				generated = await this._generateTitleAndDescription(conversationState, { session: sessionUri, chat: conversationChat, credentialSource: source }, workingDirectory, branchName, baseBranchName, branchChanges, token);
			} catch (err) {
				this._throwIfCancelled(token);
				this._reportGenerationError(err);
			}
		}
		const title = submitted?.title ?? generated?.title ?? this._formatTitle(branchName);
		const body = submitted?.description ?? generated?.description ?? this._formatBody(branchName, baseBranchName);
		this._throwIfCancelled(token);

		this._logService.info(`[AgentHostPullRequestOperationHandler] Creating ${options.draft ? 'draft ' : ''}PR ${gitHubState.owner}/${gitHubState.repo} ${createHead} -> ${baseBranchName}`);
		let created: PullRequestSummary;
		try {
			created = await client.pullRequests.create(gitHubState, {
				title,
				body,
				head: createHead,
				base: baseBranchName,
				draft: options.draft,
			}, token, { caller: 'agentHost.pullRequest' });
		} catch (err) {
			this._throwIfCancelled(token);
			if (err instanceof GitHubRequestTimeoutError && !err.requestDispatched) {
				throw err;
			}
			let foundAfterFailure: PullRequestSummary | undefined;
			try {
				foundAfterFailure = await findPullRequestByHeadBranch(client.pullRequests, gitHubState, head, token, { caller: 'agentHost.pullRequest', priority: 'mutationReconciliation' });
			} catch {
				this._throwIfCancelled(token);
				throw err;
			}
			if (foundAfterFailure) {
				this._throwIfCancelled(token);
				return await this._finalize(foundAfterFailure, true, sessionUri, ownerUri, conversationChat, gitHubState.owner, gitHubState.repo, branchName, client, token, options, source);
			}
			throw err;
		}
		this._throwIfCancelled(token);
		return await this._finalize(created, false, sessionUri, ownerUri, conversationChat, gitHubState.owner, gitHubState.repo, branchName, client, token, options, source);
	}

	private async _getBranchChanges(workingDirectory: URI, sessionUri: string, baseBranch: string, token: CancellationToken): Promise<readonly ISessionFileDiff[]> {
		const branchChanges = await this._gitService.computeSessionFileDiffs(workingDirectory, { sessionUri, baseBranch });
		this._throwIfCancelled(token);
		if (branchChanges === undefined) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, localize('agentHost.changeset.pr.computeChangesFailed', "Could not compute branch changes to create a pull request."));
		}
		if (branchChanges.length === 0) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, localize('agentHost.changeset.pr.noChanges', "There are no branch changes to create a pull request for."));
		}
		return branchChanges;
	}

	private _isAgentMergeEnabled(): boolean {
		return isAgentMergeEnabled(this._configurationService);
	}

	private _validateAgentMergeAvailable(options: PullRequestCreationConfiguration): void {
		if (options.agentMerge && !this._isAgentMergeEnabled()) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.pr.agentMergeDisabled', "Agent Merge is disabled in the host configuration."));
		}
	}

	private _validateAutopilotAvailable(options: PullRequestCreationConfiguration): void {
		if (options.autopilot && !this._autopilotService.isAvailable()) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, localize('agentHost.changeset.pr.autopilotDisabled', "Autopilot is unavailable because artifact integrations are disabled in the host configuration."));
		}
	}

	private _disableAgentMerge(sessionUri: string, ownerUri: string): void {
		const folder = resolveGitHubStateFolder(this._stateManager, ownerUri);
		if (folder.folderKey === undefined) {
			return;
		}
		const values = this._configurationService.getSessionConfigValues(sessionUri);
		const sessionFolderKey = resolveGitHubStateFolder(this._stateManager, sessionUri).folderKey;
		const current = readAgentMergeFolderState(values, folder.folderKey, sessionFolderKey);
		if (!current?.enabled) {
			return;
		}
		// Preserve controller state so disabling can restore its injected session settings.
		this._configurationService.updateSessionConfig(sessionUri, withAgentMergeFolderState(values, folder.folderKey, sessionFolderKey, {
			enabled: false,
			...(current.overrides ? { overrides: current.overrides } : {}),
			...(current.chat ? { chat: current.chat } : {}),
		}));
	}

	/**
	 * Notifies listeners that the pull request now exists, optionally enables
	 * auto-merge or Agent Merge, and builds the result message describing what
	 * happened. A failure to enable auto-merge does not fail the operation.
	 */
	private async _finalize(
		pr: PullRequestSummary,
		isExisting: boolean,
		sessionUri: string,
		ownerUri: string,
		conversationChat: string | undefined,
		owner: string,
		repo: string,
		branchName: string,
		client: IGitHubAccountClient,
		token: CancellationToken,
		options: PullRequestCreationConfiguration,
		source?: IAgentHostCredentialSource,
	): Promise<InvokeChangesetOperationResult> {
		if (!options.autoMergeMethod) {
			const autopilot = await this._completePullRequestOperation(sessionUri, ownerUri, conversationChat, pr, branchName, options, source);
			return this._createResult(pr, this._buildMessage(pr, isExisting, 'none', undefined, options, autopilot));
		}

		let autoMergeError: string | undefined;
		let autoMergeOutcome: 'none' | 'enabled' | 'failed' = 'none';

		try {
			await client.pullRequests.enableAutoMerge(pr.node_id, { mergeMethod: options.autoMergeMethod }, token, { caller: 'agentHost.pullRequest' });
			autoMergeOutcome = 'enabled';
		} catch (err) {
			this._throwIfCancelled(token);
			autoMergeError = err instanceof Error ? err.message : String(err);
			autoMergeOutcome = 'failed';
			this._logService.warn(`[AgentHostPullRequestOperationHandler] Failed to enable auto-merge for ${owner}/${repo}#${pr.number}: ${autoMergeError}`);
		}

		await this._completePullRequestOperation(sessionUri, ownerUri, conversationChat, pr, branchName, options, source);
		return this._createResult(pr, this._buildMessage(pr, isExisting, autoMergeOutcome, autoMergeError, options));
	}

	/** Records the pull request and applies the chosen automation, returning the outcome of Autopilot when it was chosen. */
	private async _completePullRequestOperation(sessionUri: string, ownerUri: string, conversationChat: string | undefined, pullRequest: PullRequestSummary, branchName: string, options: PullRequestCreationConfiguration, source?: IAgentHostCredentialSource): Promise<AutopilotOutcome | undefined> {
		const artifactId = await this._onPullRequestCreated({
			sessionKey: sessionUri,
			ownerUri,
			...(conversationChat ? { conversationChat } : {}),
			pullRequestUrl: pullRequest.html_url,
			pullRequestNumber: pullRequest.number,
			...(pullRequest.title ? { pullRequestTitle: pullRequest.title } : {}),
			branchName,
		});
		if (options.autopilot) {
			return this._enableAutopilot(sessionUri, artifactId, pullRequest, options.autopilot);
		}
		if (!options.agentMerge) {
			return undefined;
		}
		const folder = resolveGitHubStateFolder(this._stateManager, ownerUri);
		if (folder.folderKey === undefined) {
			return undefined;
		}
		const values = this._configurationService.getSessionConfigValues(sessionUri);
		const sessionFolderKey = resolveGitHubStateFolder(this._stateManager, sessionUri).folderKey;
		const current = readAgentMergeFolderState(values, folder.folderKey, sessionFolderKey);
		const overrides = options.agentMergeOptions ?? current?.overrides;
		const chat = source?.principal ? conversationChat ?? folder.sourceUri : folder.sourceUri;
		if (source?.principal) {
			this._authenticationService.bindSessionCredentials(sessionUri, source, chat, 'agentMerge');
		}
		this._configurationService.updateSessionConfig(sessionUri, withAgentMergeFolderState(values, folder.folderKey, sessionFolderKey, {
			enabled: true,
			...(overrides ? { overrides } : {}),
			chat,
		}));
		return undefined;
	}

	/** A failure to turn on Autopilot does not fail the operation: the pull request exists and its rules can be turned on later. */
	private async _enableAutopilot(sessionUri: string, artifactId: string | void, pullRequest: PullRequestSummary, autopilot: NonNullable<PullRequestCreationConfiguration['autopilot']>): Promise<AutopilotOutcome> {
		if (!artifactId) {
			return { kind: 'failed', error: localize('agentHost.changeset.pr.autopilotNotRecorded', "The pull request could not be recorded as an artifact.") };
		}
		try {
			return { kind: 'enabled', ...await this._autopilotService.enable(sessionUri, artifactId, autopilot) };
		} catch (err) {
			const error = toErrorMessage(err);
			this._logService.warn(`[AgentHostPullRequestOperationHandler] Failed to enable Autopilot for pull request #${pullRequest.number}: ${error}`);
			return { kind: 'failed', error };
		}
	}

	private _buildMessage(pr: PullRequestSummary, isExisting: boolean, autoMergeOutcome: 'none' | 'enabled' | 'failed', autoMergeError: string | undefined, options: PullRequestCreationConfiguration, autopilot?: AutopilotOutcome): string {
		if (autopilot?.kind === 'failed') {
			return isExisting
				? localize('agentHost.changeset.pr.existing.autopilotFailed', "Pull request [#{0}]({1}) already exists, but Autopilot could not be enabled: {2}", pr.number, pr.html_url, autopilot.error)
				: options.draft
					? localize('agentHost.changeset.pr.createdDraft.autopilotFailed', "Created draft pull request [#{0}]({1}), but Autopilot could not be enabled: {2}", pr.number, pr.html_url, autopilot.error)
					: localize('agentHost.changeset.pr.created.autopilotFailed', "Created pull request [#{0}]({1}), but Autopilot could not be enabled: {2}", pr.number, pr.html_url, autopilot.error);
		}
		if (autopilot) {
			const message = isExisting
				? localize('agentHost.changeset.pr.existing.autopilot', "Pull request [#{0}]({1}) already exists; enabled Autopilot.", pr.number, pr.html_url)
				: options.draft
					? localize('agentHost.changeset.pr.createdDraft.autopilot', "Created draft pull request [#{0}]({1}) and enabled Autopilot.", pr.number, pr.html_url)
					: localize('agentHost.changeset.pr.created.autopilot', "Created pull request [#{0}]({1}) and enabled Autopilot.", pr.number, pr.html_url);
			return autopilot.unavailable.length
				? localize('agentHost.changeset.pr.autopilotUnavailableRules', "{0} These Autopilot rules are unavailable and stayed off: {1}.", message, autopilot.unavailable.join(', '))
				: message;
		}
		if (options.agentMerge) {
			return isExisting
				? localize('agentHost.changeset.pr.existing.agentMerge', "Pull request [#{0}]({1}) already exists; enabled Agent Merge.", pr.number, pr.html_url)
				: options.draft
					? localize('agentHost.changeset.pr.createdDraft.agentMerge', "Created draft pull request [#{0}]({1}) and enabled Agent Merge.", pr.number, pr.html_url)
					: localize('agentHost.changeset.pr.created.agentMerge', "Created pull request [#{0}]({1}) and enabled Agent Merge.", pr.number, pr.html_url);
		}

		let mergeMethodLabel: string | undefined;
		switch (options.autoMergeMethod) {
			case 'SQUASH':
				mergeMethodLabel = localize('agentHost.changeset.pr.autoMerge.squash', "squash");
				break;
			case 'REBASE':
				mergeMethodLabel = localize('agentHost.changeset.pr.autoMerge.rebase', "rebase");
				break;
			default:
				mergeMethodLabel = localize('agentHost.changeset.pr.autoMerge.merge', "merge");
				break;
		}

		if (isExisting) {
			switch (autoMergeOutcome) {
				case 'enabled':
					return localize('agentHost.changeset.pr.existing.autoMerge', "Pull request [#{0}]({1}) already exists; enabled auto-merge ({2}).", pr.number, pr.html_url, mergeMethodLabel);
				case 'failed':
					return localize('agentHost.changeset.pr.existing.autoMergeFailed', "Pull request [#{0}]({1}) already exists, but auto-merge could not be enabled: {2}", pr.number, pr.html_url, autoMergeError ?? '');
				default:
					return localize('agentHost.changeset.pr.existing', "Pull request [#{0}]({1}) already exists.", pr.number, pr.html_url);
			}
		}

		switch (autoMergeOutcome) {
			case 'enabled':
				return localize('agentHost.changeset.pr.created.autoMerge', "Created pull request [#{0}]({1}) with auto-merge ({2}) enabled.", pr.number, pr.html_url, mergeMethodLabel);
			case 'failed':
				return localize('agentHost.changeset.pr.created.autoMergeFailed', "Created pull request [#{0}]({1}), but auto-merge could not be enabled: {2}", pr.number, pr.html_url, autoMergeError ?? '');
			default:
				return options.draft
					? localize('agentHost.changeset.pr.createdDraft', "Created draft pull request [#{0}]({1}).", pr.number, pr.html_url)
					: localize('agentHost.changeset.pr.created', "Created pull request [#{0}]({1}).", pr.number, pr.html_url);
		}
	}

	private _throwIfCancelled(token: CancellationToken): void {
		if (token.isCancellationRequested) {
			throw new ProtocolError(JsonRpcErrorCodes.InternalError, localize('agentHost.changeset.pr.cancelled', "Pull request operation was cancelled."));
		}
	}

	private _formatTitle(branchName: string): string {
		// Beautify a branch name like `feat/foo-bar` into `feat: foo bar`.
		const idx = branchName.indexOf('/');
		if (idx > 0 && idx < branchName.length - 1) {
			const prefix = branchName.substring(0, idx);
			const rest = branchName.substring(idx + 1).replace(/[-_]+/g, ' ');
			return `${prefix}: ${rest}`;
		}
		return branchName.replace(/[-_]+/g, ' ');
	}

	private _formatCommitMessage(branchName: string): string {
		return localize('agentHost.changeset.pr.commitMessage', "Agent Host changes for {0}", branchName);
	}

	private _formatBody(branchName: string, baseBranchName: string): string {
		return localize('agentHost.changeset.pr.body', "Created from `{0}` targeting `{1}`.", branchName, baseBranchName);
	}

	/** Generates from bounded conversation and file context; callers decide how to surface failures. */
	private async _generateTitleAndDescription(
		sessionState: ISessionWithDefaultChat,
		modelContext: IAgentHostUtilityModelContext,
		workingDirectory: URI,
		branchName: string,
		base: string,
		branchChanges: readonly ISessionFileDiff[],
		token: CancellationToken,
	): Promise<{ title: string; description: string }> {
		const conversation = buildConversationContext(sessionState.turns, { maxChars: MAX_PR_CONVERSATION_CONTEXT_CHARS });
		const changeSummary = this._summarizeDiffsForPrompt(branchChanges, workingDirectory);
		if (!conversation && !changeSummary) {
			throw new Error(localize('agentHost.changeset.pr.generationNoContext', "There is no conversation or change context to generate a pull request title and description."));
		}

		let raw: string;
		try {
			raw = await this._utilityModelService.chatCompletion(modelContext, {
				messages: this._buildTitleAndDescriptionPrompt(branchName, base, conversation, changeSummary),
				telemetry: { source: 'githubPullRequestTitleAndDescriptionGenerator' },
			}, { cancellationToken: token });
		} catch (err) {
			if (err instanceof AgentHostUtilityModelUnavailableError) {
				throw new Error(this._utilityModelUnavailableMessage(err.reason));
			}
			throw err;
		}
		this._throwIfCancelled(token);
		const generated = this._parseTitleAndDescription(raw);
		if (!generated) {
			throw new Error(localize('agentHost.changeset.pr.generationInvalidResponse', "The model did not return a pull request title and description. Enter them manually."));
		}
		return generated;
	}

	private _utilityModelUnavailableMessage(reason: AgentHostUtilityModelUnavailableReason): string {
		switch (reason) {
			case AgentHostUtilityModelUnavailableReason.CopilotSignInRequired:
				return localize('agentHost.changeset.pr.generationAuthRequired', "Sign in to Copilot to generate a pull request title and description, or enter them manually.");
			case AgentHostUtilityModelUnavailableReason.CopilotUtilityModelUnavailable:
				return localize('agentHost.changeset.pr.generationCopilotUtilityModelUnavailable', "Your Copilot account has no model to generate a pull request title and description. Enter them manually.");
			case AgentHostUtilityModelUnavailableReason.NotConfigured:
				return localize('agentHost.changeset.pr.generationUtilityModelNotConfigured', "No utility model is configured for the selected BYOK model. Configure {0} or {1} to generate a pull request title and description, or enter them manually.", 'chat.utilitySmallModel', 'chat.byokUtilityModelDefault');
			case AgentHostUtilityModelUnavailableReason.ByokModelUnavailable:
				return localize('agentHost.changeset.pr.generationByokModelUnavailable', "The BYOK model used to generate a pull request title and description is unavailable. Enter them manually.");
		}
	}

	private _reportGenerationError(error: unknown): string {
		const message = error instanceof Error ? error.message : String(error);
		this._logService.warn(`[AgentHostPullRequestOperationHandler] Failed to generate PR title and description: ${message}`);
		return message;
	}

	private _buildTitleAndDescriptionPrompt(branchName: string, base: string, conversation: string | undefined, changeSummary: string): ICopilotUtilityChatMessage[] {
		const userSections: string[] = [
			`Branch: ${branchName}`,
			`Base branch: ${base}`,
		];
		if (changeSummary) {
			userSections.push(`Changed files:\n${changeSummary}`);
		}
		if (conversation) {
			userSections.push(`Conversation (the request that produced these changes):\n${conversation}`);
		}
		return [
			{
				role: 'system',
				content: [
					'You write clear, concise GitHub pull request titles and descriptions.',
					'The first line of your reply is the PR title: a short imperative summary under 72 characters, with no "Title:" prefix, no surrounding quotes, and no markdown heading.',
					'After the title, add one blank line, then write the PR description in GitHub-flavored markdown.',
					'Summarize what changed and why, grounded in the conversation and changed files. Use a short paragraph and/or bullet points.',
					'Do not invent changes that are not supported by the provided context, and do not wrap the whole reply in code fences.',
				].join(' '),
			},
			{
				role: 'user',
				content: userSections.join('\n\n'),
			},
		];
	}

	private _summarizeDiffsForPrompt(diffs: readonly ISessionFileDiff[], workingDirectory: URI): string {
		const lines: string[] = [];
		let length = 0;
		for (const diff of diffs) {
			const before = diff.before?.uri;
			const after = diff.after?.uri;
			const path = after ?? before ?? '(unknown)';
			let kind = 'Edit';
			if (!before && after) {
				kind = 'Create';
			} else if (before && !after) {
				kind = 'Delete';
			} else if (before && after && before !== after) {
				kind = 'Rename';
			}
			const line = `- ${kind}: ${this._displayUri(path, workingDirectory)} (+${diff.diff?.added ?? 0} -${diff.diff?.removed ?? 0})`;
			lines.push(line);
			// `+ 1` accounts for the newline that joins this line to the previous one.
			length += line.length + (lines.length > 1 ? 1 : 0);
			if (length > MAX_PR_CHANGE_SUMMARY_CHARS) {
				lines.push('[file list truncated]');
				break;
			}
		}
		return lines.join('\n');
	}

	/**
	 * Paths inside the repository are shown relative to it: absolute worktree
	 * paths repeat a long prefix on every line, so far fewer files fit in the
	 * bounded change summary and whole areas of the change could be cut off.
	 */
	private _displayUri(uri: string, workingDirectory: URI): string {
		try {
			const parsed = URI.parse(uri);
			const relative = isEqualOrParent(parsed, workingDirectory) ? relativePath(workingDirectory, parsed) : undefined;
			if (relative) {
				return relative;
			}
			return parsed.scheme === 'file' ? parsed.fsPath : parsed.path || uri;
		} catch {
			return uri;
		}
	}

	private _parseTitleAndDescription(raw: string): { title: string; description: string } | undefined {
		let text = raw.trim().replace(/\r\n/g, '\n');
		const fenced = /^```(?:markdown|md|text)?\s*([\s\S]*?)\s*```$/i.exec(text);
		if (fenced) {
			text = fenced[1].trim();
		}
		if (!text) {
			return undefined;
		}

		const lines = text.split('\n');
		let i = 0;
		while (i < lines.length && lines[i].trim().length === 0) {
			i++;
		}
		if (i >= lines.length) {
			return undefined;
		}

		const title = lines[i].trim()
			.replace(/^#+\s*/, '')
			.replace(/^title:\s*/i, '')
			.trim()
			.replace(/^"(?<inner>.+)"$/, (_match, inner) => inner)
			.trim();
		if (!title) {
			return undefined;
		}

		const description = lines.slice(i + 1).join('\n').trim().replace(/^description:\s*/i, '').trim();
		return { title, description };
	}

	private _createResult(created: PullRequestSummary, message: string): InvokeChangesetOperationResult {
		const followUp: ChangesetOperationFollowUp = {
			content: { uri: created.html_url, contentType: 'text/html' },
			external: true,
		};
		return { message: { markdown: message }, followUp };
	}
}
