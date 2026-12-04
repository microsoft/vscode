/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SequencerByKey } from '../../../base/common/async.js';
import { StringSHA1 } from '../../../base/common/hash.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { relativePath } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { ILogService } from '../../log/common/log.js';
import { AgentSession } from '../common/agent.js';
import { buildFolderChangesetOwnerUri, ChangesetKind, parseChangesetUri, parseFolderChangesetOwnerUri } from '../common/changesetUri.js';
import { getWorkingDirectoryScopeId } from '../common/agentHostWorkingDirectories.js';
import { EMPTY_TREE_OBJECT, IAgentHostGitService } from '../common/agentHostGitService.js';
import { IAgentHostGitStateService } from '../common/agentHostGitStateService.js';
import { buildReviewedRefName, IAgentHostReviewService } from '../common/agentHostReviewService.js';
import { ISessionDataService } from '../common/sessionDataService.js';
import { IAgentHostSessionStateStore, readSessionBaseBranch } from '../common/agentHostSessionStateStore.js';
import { isAhpChatChannel, readSessionGitState, type URI as ProtocolURI } from '../common/state/sessionState.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { resolveBranchChangesetScopeForOwner, resolveBranchChangesetScopeForSource } from './agentHostBranchChangesetScope.js';
import { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';

/**
 * Resolved git context shared by the review operations: the repository root,
 * the Branch Changes baseline tree, and the current reviewed ref/tree.
 */
interface IReviewContext {
	readonly repoRoot: URI;
	/** Tree object of the baseline. */
	readonly baselineTree: string;
	/** Name of the session's reviewed ref. */
	readonly reviewedRef: string;
	/** Current reviewed commit, or `undefined` when the ref does not exist yet. */
	readonly reviewedCommit: string | undefined;
	/** Current reviewed tree; equals `baselineTree` when the ref does not exist. */
	readonly reviewedTree: string;
}

export class AgentHostReviewService extends Disposable implements IAgentHostReviewService {
	declare readonly _serviceBrand: undefined;

	/**
	 * Serializes mark/unmark/read per session so back-to-back mutations don't
	 * race on the reviewed ref rebuild and reads observe a consistent ref.
	 */
	private readonly _sequencer = new SequencerByKey<string>();

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@IAgentHostGitStateService private readonly _gitStateService: IAgentHostGitStateService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
	) {
		super();

		// When a session's data directory is about to be deleted, delete the
		// reviewed ref we created for it. The working directory needed to
		// resolve the repository root is supplied by the event (resolved
		// before the session's live state was torn down) so we don't
		// persist our own copy.
		this._register(this._sessionDataService.onWillDeleteSessionData(e => {
			e.waitUntil(this.disposeSessionData(e.session.toString(), e.workingDirectories));
		}));
	}

	async setReviewState(channel: ProtocolURI, resources: readonly ProtocolURI[], reviewed: boolean): Promise<void> {
		const parsed = parseChangesetUri(channel);
		if (!parsed || parsed.kind !== ChangesetKind.Branch) {
			throw new Error(`Not a branch changeset URI: ${channel}`);
		}

		const scope = resolveBranchChangesetScopeForOwner(this._stateManager, parsed.ownerUri);
		if (!scope) {
			throw new Error(`Changeset workspace not found: ${parsed.ownerUri}`);
		}
		const sessionState = this._stateManager.getSessionState(scope.sourceUri);
		if (!sessionState) {
			throw new Error(`Changeset workspace source not found: ${scope.sourceUri}`);
		}
		if (!scope.workingDirectories[0]) {
			throw new Error(`Changeset owner has no working directory: ${parsed.ownerUri}`);
		}

		const persistedBaseBranch = readSessionBaseBranch(await this._sessionStateStore.load(URI.parse(scope.sessionUri)), this._chatOwnership.isRegisteredDefaultChat(scope.sourceUri) ? undefined : scope.sourceUri);

		const workingDirectory = URI.parse(scope.workingDirectories[0]);
		const gitStateBaseBranch = this._gitStateService.getSessionGitState?.(scope.sourceUri)?.baseBranchRef
			?? (!isAhpChatChannel(scope.sourceUri) || this._chatOwnership.isRegisteredDefaultChat(scope.sourceUri) ? readSessionGitState(sessionState._meta)?.baseBranchRef : undefined);
		const baseBranch = persistedBaseBranch || gitStateBaseBranch;
		await this._sequencer.queue(parsed.ownerUri, async () => {
			for (const resource of resources) {
				await this._setReviewed(parsed.ownerUri, workingDirectory, baseBranch, URI.parse(resource), reviewed);
			}
		});
	}

	markFileReviewed(session: ProtocolURI, workingDirectory: URI, baseBranch: string | undefined, resource: URI): Promise<void> {
		return this._sequencer.queue(session, () => this._setReviewed(session, workingDirectory, baseBranch, resource, true));
	}

	markFileUnreviewed(session: ProtocolURI, workingDirectory: URI, baseBranch: string | undefined, resource: URI): Promise<void> {
		return this._sequencer.queue(session, () => this._setReviewed(session, workingDirectory, baseBranch, resource, false));
	}

	getReviewedPaths(session: ProtocolURI, workingDirectory: URI, baseBranch: string | undefined): Promise<ReadonlySet<string>> {
		return this._sequencer.queue(session, () => this._getReviewedPaths(session, workingDirectory, baseBranch));
	}

	copyReviewedRef(sourceSession: ProtocolURI, targetSession: ProtocolURI, sourceWorkingDirectories: readonly URI[], targetWorkingDirectories: readonly URI[]): Promise<void> {
		return this._sequencer.queue(targetSession, () => this._copyReviewedRef(sourceSession, targetSession, sourceWorkingDirectories, targetWorkingDirectories));
	}

	private async _copyReviewedRef(sourceSession: ProtocolURI, targetSession: ProtocolURI, sourceWorkingDirectories: readonly URI[], targetWorkingDirectories: readonly URI[]): Promise<void> {
		if (sourceWorkingDirectories.length === 0 || targetWorkingDirectories.length === 0) {
			return;
		}
		const sourceOwner = buildFolderChangesetOwnerUri(
			this._containingSession(sourceSession),
			getWorkingDirectoryScopeId(sourceWorkingDirectories.map(uri => uri.toString())),
		);
		const targetOwner = buildFolderChangesetOwnerUri(
			this._containingSession(targetSession),
			getWorkingDirectoryScopeId(targetWorkingDirectories.map(uri => uri.toString())),
		);
		const sourceRef = buildReviewedRefName(this._sanitizedOwnerId(sourceOwner));
		const legacySourceRef = buildReviewedRefName(this._sanitizedOwnerId(this._containingSession(sourceSession)));
		const targetRef = buildReviewedRefName(this._sanitizedOwnerId(targetOwner));
		const seenRepositories = new Set<string>();
		for (const workingDirectory of targetWorkingDirectories) {
			const repoRoot = await this._gitService.getRepositoryRoot(workingDirectory);
			if (!repoRoot || seenRepositories.has(repoRoot.toString())) {
				continue;
			}
			seenRepositories.add(repoRoot.toString());
			const sourceCommit = await this._gitService.revParse(repoRoot, sourceRef)
				?? await this._gitService.revParse(repoRoot, legacySourceRef);
			if (sourceCommit) {
				await this._gitService.updateRef(repoRoot, targetRef, sourceCommit);
				this._logService.trace(`[AgentHostReview][_copyReviewedRef] Copied reviewed ref ${sourceRef} -> ${targetRef} for fork`);
			}
		}
	}

	private async _setReviewed(session: ProtocolURI, workingDirectory: URI, baseBranch: string | undefined, resource: URI, reviewed: boolean): Promise<void> {
		const context = await this._resolveContext(session, workingDirectory, baseBranch);
		if (!context) {
			return;
		}

		const path = relativePath(context.repoRoot, resource);
		if (!path) {
			this._logService.warn(`[AgentHostReview][_setReviewed] '${resource.toString()}' is not under the repository root '${context.repoRoot.toString()}'; skipping`);
			return;
		}

		// To mark a file reviewed, overlay its current working-tree content into
		// the reviewed tree; to unmark, reset it to the baseline content.
		let source: string | undefined;
		if (reviewed) {
			source = await this._gitService.captureWorkingTreeAsTree(workingDirectory);
		} else {
			source = context.baselineTree;
		}
		if (!source) {
			return;
		}

		const newTree = await this._gitService.overlayPathIntoTree(context.repoRoot, context.reviewedTree, path, source);
		if (!newTree) {
			return;
		}
		if (newTree === context.reviewedTree) {
			// No change (already reviewed / already unreviewed).
			// Don't grow the reviewed ref chain with a no-op
			// commit.
			return;
		}

		// The reviewed ref is a session-private chain disconnected from the
		// real git history (mirroring the checkpoint baseline): the first
		// commit is a parentless root, and subsequent commits chain onto the
		// prior reviewed commit.
		const message = `review: ${reviewed ? 'mark' : 'unmark'} ${path}`;
		const commit = await this._gitService.commitTree(context.repoRoot, newTree, context.reviewedCommit, message);
		if (!commit) {
			return;
		}

		await this._gitService.updateRef(context.repoRoot, context.reviewedRef, commit);

		this._logService.trace(`[AgentHostReview][_setReviewed] ${message} for ${session.toString()} -> ${context.reviewedRef}@${commit}`);
	}

	private async _getReviewedPaths(session: ProtocolURI, workingDirectory: URI, baseBranch: string | undefined): Promise<ReadonlySet<string>> {
		// No reviewed ref yet means nothing has been reviewed, so skip
		// resolving the baseline (merge-base and tree lookups).
		const context = await this._resolveContext(session, workingDirectory, baseBranch, { requireReviewedCommit: true });
		if (!context?.reviewedCommit) {
			return new Set();
		}

		const workingTree = await this._gitService.captureWorkingTreeAsTree(workingDirectory);
		if (!workingTree) {
			return new Set();
		}

		// Changed = files that differ between the baseline and the working tree
		// (the Branch Changes universe). Unreviewed = files that still differ
		// between the reviewed tree and the working tree. Reviewed is the
		// difference: changed files whose reviewed content already matches the
		// working tree.
		const [changed, unreviewed] = await Promise.all([
			this._gitService.diffTreePaths(context.repoRoot, context.baselineTree, workingTree),
			this._gitService.diffTreePaths(context.repoRoot, context.reviewedTree, workingTree),
		]);
		if (!changed) {
			return new Set();
		}

		const unreviewedSet = new Set(unreviewed ?? []);
		return new Set(changed.filter(path => !unreviewedSet.has(path)));
	}

	/**
	 * @param options.requireReviewedCommit Return `undefined` without resolving
	 * the baseline when the session has no reviewed ref.
	 */
	private async _resolveContext(session: ProtocolURI, workingDirectory: URI, baseBranch: string | undefined, options?: { readonly requireReviewedCommit?: boolean }): Promise<IReviewContext | undefined> {
		const repoRoot = await this._gitService.getRepositoryRoot(workingDirectory);
		if (!repoRoot) {
			return undefined;
		}

		const reviewedRef = buildReviewedRefName(this._sanitizedOwnerId(session));
		const folderOwner = parseFolderChangesetOwnerUri(session);
		// The session's legacy ref, which counts only without the owner's own, is looked up alongside it.
		const [ownReviewedCommit, legacyReviewedCommit] = await Promise.all([
			this._gitService.revParse(repoRoot, reviewedRef),
			folderOwner ? this._gitService.revParse(repoRoot, buildReviewedRefName(this._sanitizedOwnerId(folderOwner.sessionUri))) : undefined,
		]);
		const reviewedCommit = ownReviewedCommit || legacyReviewedCommit;
		if (!reviewedCommit && options?.requireReviewedCommit) {
			return undefined;
		}

		const baselineCommit = await this._gitService.resolveBranchBaselineCommit(workingDirectory, baseBranch);
		if (!baselineCommit) {
			return undefined;
		}

		const baselineTree = baselineCommit !== EMPTY_TREE_OBJECT
			? await this._gitService.revParse(repoRoot, `${baselineCommit}^{tree}`)
			: EMPTY_TREE_OBJECT;
		if (!baselineTree) {
			return undefined;
		}

		if (!ownReviewedCommit && legacyReviewedCommit) {
			await this._gitService.updateRef(repoRoot, reviewedRef, legacyReviewedCommit);
		}
		const reviewedTree = reviewedCommit
			? await this._gitService.revParse(repoRoot, `${reviewedCommit}^{tree}`) ?? baselineTree
			: baselineTree;

		return { repoRoot, baselineTree, reviewedRef, reviewedCommit, reviewedTree };
	}

	async disposeSessionData(session: ProtocolURI, workingDirectories?: readonly string[]): Promise<void> {
		await this._sequencer.queue(session, () => this._disposeSessionData(session, workingDirectories));
	}

	private async _disposeSessionData(session: ProtocolURI, workingDirectories?: readonly string[]): Promise<void> {
		if (!workingDirectories || workingDirectories.length === 0) {
			return;
		}

		const containingSession = this._containingSession(session);
		const reviewedOwners = new Set<ProtocolURI>([
			session,
			buildFolderChangesetOwnerUri(containingSession, getWorkingDirectoryScopeId(workingDirectories)),
		]);
		for (const chat of this._stateManager.getSessionState(containingSession)?.chats ?? []) {
			reviewedOwners.add(chat.resource);
			reviewedOwners.add(resolveBranchChangesetScopeForSource(this._stateManager, chat.resource).ownerUri);
		}
		const reviewedRefs = new Set([...reviewedOwners].map(owner => buildReviewedRefName(this._sanitizedOwnerId(owner))));
		const sessionRefPrefix = `refs/agents/${this._sanitizedOwnerId(containingSession)}`;
		const sessionOwnerPrefix = `${sessionRefPrefix}-`;

		for (const workingDirectory of workingDirectories) {
			try {
				const workingDirectoryUri = URI.parse(workingDirectory);
				const repositoryRootUri = await this._gitService.getRepositoryRoot(workingDirectoryUri);
				if (!repositoryRootUri) {
					continue;
				}

				let refsToDelete = [...reviewedRefs];
				if (this._gitService.listRefNamesWithOids) {
					try {
						const existingRefs = await this._gitService.listRefNamesWithOids(repositoryRootUri, `${sessionRefPrefix}*/reviewed`, { throwOnError: true });
						refsToDelete = existingRefs
							.filter(({ ref }) => reviewedRefs.has(ref) || ref.startsWith(sessionOwnerPrefix) && ref.endsWith('/reviewed'))
							.map(({ ref }) => ref);
					} catch (err) {
						this._logService.warn(`[AgentHostReview][_disposeSessionData] Git ref enumeration failed; cleanup is limited to known reviewed refs for ${session}`, err);
					}
				} else {
					this._logService.warn(`[AgentHostReview][_disposeSessionData] Git ref enumeration is unavailable; cleanup is limited to known reviewed refs for ${session}`);
				}
				if (refsToDelete.length === 0) {
					continue;
				}
				await this._gitService.deleteRefs(repositoryRootUri, refsToDelete);
				this._logService.trace(`[AgentHostReview][_disposeSessionData] Deleted reviewed ref for ${session} in working directory ${workingDirectory}`);
			} catch (err) {
				this._logService.warn(`[AgentHostReview][_disposeSessionData] Failed to dispose reviewed ref for ${session} in working directory ${workingDirectory}`, err);
			}
		}
	}

	/** The session that owns a chat (from the registry), or the session itself. */
	private _containingSession(sessionOrChat: ProtocolURI): ProtocolURI {
		return isAhpChatChannel(sessionOrChat) ? this._chatOwnership.requireChatOwner(sessionOrChat) : sessionOrChat;
	}

	private _sanitizedOwnerId(owner: ProtocolURI): string {
		const workspace = parseFolderChangesetOwnerUri(owner);
		if (workspace) {
			const sessionId = AgentSession.id(workspace.sessionUri).replace(/[^a-zA-Z0-9_.-]/g, '-');
			return `${sessionId}-workspace-${workspace.scopeId}`;
		}
		const chat = isAhpChatChannel(owner);
		const sessionId = AgentSession.id(this._containingSession(owner)).replace(/[^a-zA-Z0-9_.-]/g, '-');
		if (!chat) {
			return sessionId;
		}

		const sha1 = new StringSHA1();
		sha1.update(owner);
		return `${sessionId}-chat-${sha1.digest()}`;
	}
}
