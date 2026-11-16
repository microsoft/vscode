/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs/promises';
import { DeferredPromise, Limiter, RunOnceScheduler, SequencerByKey } from '../../../../base/common/async.js';
import { fromNow } from '../../../../base/common/date.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { appendEscapedMarkdownInlineCode } from '../../../../base/common/htmlContent.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename } from '../../../../base/common/path.js';
import { dirname, extUriBiasedIgnorePathCase, getComparisonKey, isEqual } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { AgentSession, IAgentSessionProjectInfo } from '../../common/agent.js';
import { Branch, getBranchCompletions, GitRefType, IAgentHostGitService, IGitRemote, IRemoteBranch, IWorktreeFileProgress, META_DIFF_BASE_BRANCH, resolveDefaultBaseBranchRef, tryResolvePrimaryWorktreeRoot, WorktreeAddError } from '../../common/agentHostGitService.js';
import { AgentSystemNotificationKind, AgentSystemNotificationSeverity, toAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { ISchemaProperty, schemaProperty } from '../../common/agentHostSchema.js';
import { ISessionDataService, type ISessionDatabase } from '../../common/sessionDataService.js';
import { IAgentHostSessionStateStore, type ISessionStateWorktreeCoOwner, SessionStateMirrorFlush } from '../../common/agentHostSessionStateStore.js';
import { getSessionPullRequestUrl, SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { DETACHED_WORKTREE_OWNER_SCHEME, DEV_CONTAINER_WORKTREE_DATA_ID_PREFIX, isAgentDevContainerWorktreeHandle } from '../../common/meta/agentDevContainerWorktreeMeta.js';
import { AGENT_BRANCH_PREFIX, getRepositoryRootFromWorktree, getWorktreesRoot } from '../../common/worktreePaths.js';
import { AH_META_IS_ARCHIVED_DB_KEY, AH_META_IS_DONE_DB_KEY, ResponsePart, ResponsePartKind, Turn } from '../../common/state/sessionState.js';
import { IAgentBranchNameGenerator } from './agentBranchNameGenerator.js';
import { IAgentHostPullRequestResolver, type IResolvedPullRequest } from './pullRequestResolver.js';
import type { IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { ADDITIONAL_WORKTREES_METADATA_KEY, readSessionAdditionalWorktrees } from './sessionAdditionalWorktrees.js';
import type { WorktreeRemovalMode } from '../agentHostWorktreeRemovalDatabase.js';

export const IAgentHostWorktreeIsolation = createDecorator<IAgentHostWorktreeIsolation>('agentHostWorktreeIsolation');

export interface IAgentHostWorktreePendingState {
	readonly onDidChangeWorkingDirectoryPending: Event<string>;
	isWorkingDirectoryPending(sessionId: string): boolean;
	applyRestoreAnnouncement(sessionUri: URI, turns: readonly Turn[]): Promise<readonly Turn[]>;
}

export interface IAgentHostWorktreeResumeService {
	resolveWorkingDirectoryForResume(sessionUri: URI, sessionId: string, workingDirectory: URI): Promise<URI>;
}

/** Repository project and metadata resolved from an externally-owned linked worktree. */
export interface IResolvedExternalWorktreeProject {
	readonly project: IAgentSessionProjectInfo;
	readonly metadata: Readonly<Record<string, string>>;
}

export interface IAgentHostWorktreeIsolation extends IAgentHostWorktreePendingState, IAgentHostWorktreeResumeService {
	readonly _serviceBrand: undefined;
	/**
	 * Whether this host offers worktree configuration and strips host-owned
	 * worktree keys before delegating configuration to providers. The null
	 * implementation is the only implementation that returns `false`.
	 */
	readonly supported: boolean;
	notePending(sessionId: string): void;
	clearPending(sessionId: string): void;
	getResolvedWorktree(sessionId: string): URI | undefined;
	getCreationError(sessionId: string): Error | undefined;
	resolveOnFirstSend(request: IResolveWorkingDirectoryRequest): Promise<URI | undefined>;
	resolveForWorkspaceConversion(request: IResolveWorkingDirectoryRequest): Promise<URI | undefined>;
	createDetachedWorktree(request: Omit<IResolveWorkingDirectoryRequest, 'sessionUri' | 'sessionId'>): Promise<{ handle: string; worktree: URI }>;
	claimDetachedWorktree(handle: string): Promise<void>;
	/** Worktrees retained by the detached lifecycle, including claims on behalf of another host. */
	getDetachedWorktreePaths(): Promise<readonly URI[]>;
	/** Records a detached worktree's archived state on its record. Returns `false` when the record is unavailable. */
	markDetachedWorktreeArchived(handle: string, archived: boolean): Promise<boolean>;
	/** Recreates an unarchived detached worktree from its branch when its folder is missing. */
	recreateDetachedWorktreeOnUnarchive(handle: string): Promise<void>;
	/** Whether automatic deletion keeps the detached worktree's work: its folder is gone or its branch is synced. */
	canAutomaticallyDeleteDetachedWorktree(handle: string): Promise<boolean>;
	/** Deletes a detached worktree's record once its folder is removed. */
	deleteDetachedWorktreeRecord(handle: string): Promise<void>;
	/** `canRemove` vetoes removing a detached worktree's folder, such as one another session still uses. */
	reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[], canRemove?: DetachedWorktreeRemovalGuard): Promise<void>;
	/** Startup reconciliation of detached worktrees that were never claimed; see {@link reconcileDetachedWorktrees}. */
	cleanupUnclaimedDetachedWorktrees(canRemove?: DetachedWorktreeRemovalGuard): Promise<void>;
	resolveIsolationConfig(request: IResolveIsolationConfigRequest): Promise<IIsolationConfigContribution | undefined>;
	branchCompletions(workingDirectory: URI | undefined, includeCreationSources?: boolean): Promise<{ items: { value: string; label: string; description?: string }[] }>;
	takePendingAnnouncement(sessionId: string): string | undefined;
	persistCreationFailure(sessionUri: URI, sessionId: string, diagnostic: string | undefined): Promise<void>;
	applyRestoreAnnouncement(sessionUri: URI, turns: readonly Turn[]): Promise<readonly Turn[]>;
	prepareSessionDeletion(sessionUri: URI, sessionId: string): Promise<ISessionWorktree | undefined>;
	/** Retains the previous checkout under session ownership without using it as the current workspace. */
	retainSessionWorktree(sessionUri: URI, sessionId: string): Promise<void>;
	/**
	 * Prepares handing a session's worktree to the session it moves under (Block 5): records it as a detached
	 * worktree still owned by `sessionUri`, for the move to list under the target in its transaction. The record's
	 * lock is held until the returned lease is disposed, so reconciliation never takes it for an interrupted transfer
	 * before the move commits. It is not claimed until {@link completeWorktreeHandOver}; a refused move deletes it
	 * ({@link deleteDetachedWorktreeRecord}) before disposing the lease. `undefined` when the session records no worktree.
	 */
	prepareWorktreeHandOver(sessionUri: URI, sessionId: string): Promise<IWorktreeHandOver | undefined>;
	/** Completes a committed hand-over: the target owns the handle's record, and the ended session's worktree cache is dropped. */
	completeWorktreeHandOver(sessionId: string, handle: string, owner: URI): Promise<void>;
	/** Records `owner` as the owner of a detached worktree, claimed, after a committed transfer listed it under `owner`. */
	setDetachedWorktreeOwner(handle: string, owner: URI): Promise<void>;
	/** Recreates a missing shared worktree folder from the branch its co-owners recorded, under the folder's lock. */
	recreateSharedWorktree(worktree: IRecordedWorktree): Promise<void>;
	/** Whether automatic deletion keeps the session worktree's work: its folder is gone or its branch is synced. */
	canAutomaticallyDeleteArchivedSession(sessionUri: URI): Promise<boolean>;
	isWorktreeCleanupNeeded(sessionUri: URI): Promise<boolean>;
	removeSessionWorktree(sessionId: string, worktree: ISessionWorktree | undefined): Promise<void>;
	discardSessionWorktree(sessionUri: URI, sessionId: string, worktree: ISessionWorktree | undefined, options?: { readonly preserveWorkingDirectory: boolean }): Promise<void>;
	recreateWorktreeOnUnarchive(sessionUri: URI, sessionId: string): Promise<void>;
	/**
	 * Runs `task` under the worktree lifecycle lock of a session (keyed by its
	 * id) or of a detached worktree (keyed by its handle), which also
	 * serializes worktree creation, recreation and removal.
	 */
	runExclusive<T>(key: string, task: () => Promise<T>): Promise<T>;
	/** Forgets a deleted session's pending creation and creation failure; its folder is removed by the clean-up service. */
	forgetSession(sessionId: string): void;
	/**
	 * The worktree recorded for a session, read without Git or importing the
	 * session. `includeUnpersisted` also returns a worktree this process created
	 * whose metadata never persisted, which only a deletion may remove:
	 * unarchive could not recreate it.
	 */
	readSessionWorktreeForRemoval(sessionUri: URI, options?: IReadWorktreeForRemovalOptions): Promise<IRecordedWorktree | undefined>;
	/** The worktree recorded for a detached handle, read without Git; see {@link readSessionWorktreeForRemoval}. */
	readDetachedWorktreeForRemoval(handle: string, options?: IReadWorktreeForRemovalOptions): Promise<IRecordedWorktree | undefined>;
	/**
	 * Removes a recorded worktree folder as `mode` asks, keeping its branch,
	 * and prunes the registration of a folder that is already gone. The caller
	 * holds {@link runExclusive} for `key`. `canRemove` is asked again just
	 * before the folder is removed. Throws when Git fails, so the removal can
	 * be retried.
	 */
	removeRecordedWorktree(key: string, worktree: IRecordedWorktree, mode: WorktreeRemovalMode, canRemove?: () => Promise<boolean>, discardChanges?: boolean): Promise<WorktreeRemovalOutcome>;
	readWorktreeMetadata(sessionUri: URI): Promise<IWorktreeMetadata | undefined>;
	adoptExistingWorktreeMetadata(sessionUri: URI, workingDirectory: URI): Promise<boolean>;
	recordAdoptedWorktreeMetadata(sessionUri: URI, metadata: { readonly branchName: string; readonly baseBranch: string | undefined; readonly worktreePath: URI; readonly repositoryRoot: URI; readonly managedCleanup?: boolean }): Promise<void>;
	resolveExternalWorktreeProject(workingDirectory: URI): Promise<IResolvedExternalWorktreeProject | undefined>;
	recordExternalWorktreeProject(sessionUri: URI, workingDirectory: URI): Promise<IAgentSessionProjectInfo | undefined>;
	resolveWorktreeProject(sessionUri: URI): Promise<IAgentSessionProjectInfo | undefined>;
	sessionWorktreeInfo(sessionId: string): IAgentHostSessionWorktreeInfo | undefined;
	/**
	 * The local clones of the pull request's repository that the folders are in, each once: those of `chatFolders`
	 * first, then those of `otherFolders`, in their order. Reads only the repositories' configuration and refs, so that
	 * it is safe in folders that are not trusted.
	 */
	findPullRequestClones(chatFolders: readonly URI[], otherFolders: readonly URI[], pullRequest: IPullRequestRepository): Promise<IPullRequestClones>;
	/**
	 * Whether the pull request can be checked out in the clone itself: the clone is on its default branch, has no
	 * uncommitted or untracked changes, and has no {@link getPullRequestBranchName} branch yet. Reads the working tree,
	 * which can run commands the repository configures, so the clone must be trusted.
	 */
	canCheckOutPullRequestInPlace(clone: IPullRequestClone, pullRequestNumber: number): Promise<boolean>;
	/**
	 * Checks the pull request out in the clone itself, on a new {@link getPullRequestBranchName} branch tracking the
	 * pull request's head branch. Throws, without changing the clone, when it can no longer be checked out in place.
	 * The clone must be trusted.
	 */
	checkOutPullRequestInPlace(clone: IPullRequestClone, pullRequest: IResolvedPullRequest): Promise<IPullRequestInPlaceCheckout>;
}

/** The local clones of a pull request's repository found among folders. */
export interface IPullRequestClones {
	readonly clones: readonly IPullRequestClone[];
	/** The first of {@link clones} that one of the chat's own folders is in. */
	readonly chatClone: IPullRequestClone | undefined;
}

/** A pull request checked out in a clone itself. */
export interface IPullRequestInPlaceCheckout {
	readonly branchName: string;
	/** The pull request's base branch, as a remote-tracking ref, which the checkout is reviewed against. */
	readonly baseBranch: string;
	/**
	 * While the clone is still on {@link branchName} as it was checked out, without commits or changes since, checks the
	 * branch it was on out again and deletes {@link branchName}.
	 */
	restore(): Promise<void>;
}

/** The repository and number of a pull request. */
export interface IPullRequestRepository {
	readonly webHost: string;
	readonly owner: string;
	readonly repo: string;
	readonly number: number;
}

/** A local clone of a pull request's repository. */
export interface IPullRequestClone {
	/** The clone's primary checkout, which worktrees are created from. */
	readonly repositoryRoot: URI;
	/** The remote the clone fetches the pull request's repository from. */
	readonly remote: IGitRemote;
}

/**
 * Per-session-database metadata keys under which the worktree an agent
 * created for an isolated session is recorded. The string values keep the
 * historical `copilot.worktree.*` prefix so sessions materialized by earlier
 * Copilot builds keep resolving their worktree on archive / unarchive /
 * restore after this logic was unified across agents. All agents (Copilot,
 * Codex, Claude) now write and read these same keys; the per-session database
 * is already scoped by session, so there is no cross-agent collision.
 */
const WORKTREE_META_BRANCH = 'copilot.worktree.branchName';
const WORKTREE_META_MANAGED_CLEANUP = 'copilot.worktree.managedCleanup';
export const WORKTREE_META_PATH = 'copilot.worktree.path';

export const WORKTREE_META_REPOSITORY_ROOT = 'copilot.worktree.repositoryRoot';
const WORKTREE_META_SYMLINK_PATTERNS = 'copilot.worktree.symlinkPatterns';
const WORKTREE_META_SYMLINK_SOURCE_ROOT = 'copilot.worktree.symlinkSourceRoot';
const WORKTREE_META_CREATION_FAILURE = 'copilot.worktree.creationFailure';
const WORKTREE_META_GIT_LFS_POINTER_FILES = 'copilot.worktree.gitLfsPointerFiles';
const DETACHED_WORKTREE_SCOPE = 'vscode.devContainerWorktree.scope';
const DETACHED_WORKTREE_CREATED_AT = 'vscode.devContainerWorktree.createdAt';
const DETACHED_WORKTREE_CLAIMED = 'vscode.devContainerWorktree.claimed';
const DETACHED_WORKTREE_LAST_SEEN_AT = 'vscode.devContainerWorktree.lastSeenAt';
const DETACHED_WORKTREE_DELETION_PENDING = 'vscode.devContainerWorktree.deletionPending';
const DETACHED_WORKTREE_OWNER = 'vscode.devContainerWorktree.owner';
const DETACHED_WORKTREE_RECONCILE_GRACE_MS = 24 * 60 * 60 * 1000;
// TODO@roblourens: Remove after ~November 2026, when pre-July 2026 sessions no longer need their worktree path/root reconstructed from this legacy key.
const LEGACY_WORKTREE_META_WORKING_DIRECTORY = 'copilot.workingDirectory';
const MAX_WORKTREE_FAILURE_DIAGNOSTIC_LENGTH = 200;
/** How many numbered names a pull request worktree tries when an earlier checkout already took its branch name. */
const MAX_PULL_REQUEST_BRANCH_ATTEMPTS = 100;
/** Bounds the Git work of looking for clones of a pull request's repository among many folders. */
const MAX_PULL_REQUEST_CLONE_CANDIDATES = 100;
const PULL_REQUEST_CLONE_SEARCH_CONCURRENCY = 8;

/** Reads worktree metadata keys. */
type WorktreeMetadataReader = Pick<ISessionDatabase, 'getMetadataObject'>;

/** Opens a resource's worktree metadata for reading; `undefined` when there is none. */
export type WorktreeMetadataSource = (resource: URI) => Promise<{ readonly reader: WorktreeMetadataReader; dispose(): void } | undefined>;

/**
 * A session's worktree metadata is session state, read through its store without importing; a detached
 * worktree record keeps its own database.
 */
export function worktreeMetadataSource(stateStore: IAgentHostSessionStateStore, sessionDataService: ISessionDataService): WorktreeMetadataSource {
	return async resource => {
		if (resource.scheme === DETACHED_WORKTREE_OWNER_SCHEME) {
			const ref = await sessionDataService.tryOpenDatabase(resource);
			return ref && { reader: ref.object, dispose: () => ref.dispose() };
		}
		const reader = await stateStore.openMetadataWithoutImport(resource);
		return reader && { reader, dispose: () => { } };
	};
}

export function detachedWorktreeRecordUri(handle: string): URI {
	return URI.from({ scheme: DETACHED_WORKTREE_OWNER_SCHEME, path: `/${DEV_CONTAINER_WORKTREE_DATA_ID_PREFIX}${handle}` });
}

/** Thrown when a persisted session working directory is missing and cannot be repaired. */
export class SessionWorkingDirectoryMissingError extends Error {
	constructor(readonly workingDirectory: URI, readonly reason?: string) {
		super(reason
			? localize('sessionWorkingDirectoryMissingWithReason', "This session couldn't be loaded because its worktree is missing and could not be recreated: {0}", reason)
			: localize('sessionWorkingDirectoryMissing', "This session couldn't be loaded because its working directory no longer exists: {0}", workingDirectory.fsPath));
		this.name = 'SessionWorkingDirectoryMissingError';
	}
}

/** Default upper bound on branch names returned for the branch picker. */
const WORKTREE_PROGRESS_DEBOUNCE_MS = 40;

export interface ISessionWorktree {
	readonly repositoryRoot: URI;
	readonly worktree: URI;
}

/** A session's worktree prepared to be handed to the session it moves under; disposing releases its record's lock. */
export interface IWorktreeHandOver extends IDisposable {
	readonly handle: string;
	readonly workingDirectory: string;
	readonly repositoryRoot: string;
}

/**
 * `removed`: the folder is gone. `skipped`: the folder was kept for now, such
 * as an unsynced branch for a `synced` removal, and is worth another try
 * later. `inUse`: the removal's guard found the folder in use.
 */
export type WorktreeRemovalOutcome = 'removed' | 'skipped' | 'inUse';

/** Whether a detached worktree's folder may be removed, given its handle, folder and owning session. */
export type DetachedWorktreeRemovalGuard = (handle: string, worktree: URI, owner: string | undefined) => Promise<boolean>;

export interface IReadWorktreeForRemovalOptions {
	readonly includeUnpersisted?: boolean;
}

/** A worktree as recorded for its owner, enough to remove it without opening the owner's database. */
export interface IRecordedWorktree extends ISessionWorktree {
	readonly branchName: string;
	/** Cleanup adoption must retain managed-path guards and a checkout-scoped removal owner on subsequent archives. */
	readonly managedCleanup?: boolean;
}

export interface IAgentHostSessionWorktreeInfo {
	readonly project: IAgentSessionProjectInfo;
	readonly workingDirectory: URI;
	readonly branchName: string;
}

export interface IWorktreeMetadata {
	readonly branchName: string;
	readonly worktreePath?: URI;
	readonly repositoryRoot?: URI;
	readonly symlinkPatterns?: readonly string[];
	readonly symlinkSourceRoot?: URI;
	/** Git LFS files in the worktree are pointer files, because `git-lfs` could not be run when it was checked out. */
	readonly gitLfsPointerFiles?: boolean;
}

/**
 * The `<repo>.worktrees` sibling directory where per-session isolated
 * worktrees are created, e.g. `/src/vscode` → `/src/vscode.worktrees`.
 * Defined in {@link ../../common/worktreePaths.js} so browser-layer trust gates
 * can share the same implementation; re-exported here for existing importers.
 */
export { getWorktreesRoot };

/**
 * Derives the on-disk worktree directory name from a branch name: strips the
 * caller-supplied prefix (e.g. the user's `git.branchPrefix`) and the built-in
 * `agents/` prefix so the directory stays concise, then flattens any remaining
 * path separators.
 */
export function getWorktreeName(branchName: string, branchPrefix: string = ''): string {
	let name = branchName;
	if (branchPrefix && name.startsWith(branchPrefix)) {
		name = name.substring(branchPrefix.length);
	}
	if (name.startsWith(AGENT_BRANCH_PREFIX)) {
		name = name.substring(AGENT_BRANCH_PREFIX.length);
	}
	return name.replace(/\//g, '-');
}

/**
 * The branch a session created from pull request `pullRequestNumber` works on.
 * It is unique per session, so a local branch named after the pull request is
 * never touched; the session branch tracks the pull request's head branch.
 */
export function getPullRequestSessionBranchName(pullRequestNumber: number, sessionId: string, branchPrefix: string = ''): string {
	return `${branchPrefix}${AGENT_BRANCH_PREFIX}pr-${pullRequestNumber}-${getSessionWorktreeSuffix(sessionId)}`;
}

/** The branch a pull request is checked out on in a clone itself, rather than in a worktree of its own. */
export function getPullRequestBranchName(pullRequestNumber: number): string {
	return `pr-${pullRequestNumber}`;
}

/**
 * Builds the localized "Created isolated worktree for branch X" markdown shown
 * at the top of the first response in worktree-isolated sessions. The branch
 * name is wrapped as inline code so the localized template doesn't have to
 * embed markdown punctuation. The trailing blank line keeps the announcement
 * visually separated when it gets merged into the same markdown part as the
 * model's reply.
 */
export function buildWorktreeAnnouncementText(branchName: string): string {
	return localize(
		'agentHost.worktreeCreated',
		"Created isolated worktree for branch {0}",
		appendEscapedMarkdownInlineCode(branchName)
	) + '\n\n';
}

/** Builds the warning shown when worktree isolation falls back to the original folder. */
export function buildWorktreeFailureNotification(diagnostic?: string): Extract<ResponsePart, { kind: ResponsePartKind.SystemNotification }> {
	const normalizedDiagnostic = normalizeWorktreeFailureDiagnostic(diagnostic);
	const content = normalizedDiagnostic
		? localize(
			'agentHost.worktreeCreationFailedWithDiagnostic',
			"Couldn't create the isolated worktree. This session is continuing in the original folder.\n\n{0}",
			appendEscapedMarkdownInlineCode(normalizedDiagnostic)
		)
		: localize(
			'agentHost.worktreeCreationFailed',
			"Couldn't create the isolated worktree. This session is continuing in the original folder."
		);
	return {
		kind: ResponsePartKind.SystemNotification,
		content,
		_meta: toAgentSystemNotificationMeta({
			kind: AgentSystemNotificationKind.WorktreeCreationFailure,
			severity: AgentSystemNotificationSeverity.Warning,
		}),
	};
}

/** Builds the warning shown when a worktree was checked out with Git LFS pointer files. */
export function buildWorktreeGitLfsNotification(): Extract<ResponsePart, { kind: ResponsePartKind.SystemNotification }> {
	return {
		kind: ResponsePartKind.SystemNotification,
		content: localize(
			'agentHost.worktreeGitLfsUnavailable',
			"Git LFS isn't installed or can't be found on the PATH, so files stored with Git LFS are pointer files in this worktree. Changes to those files can't be committed. Install Git LFS, then run {0} in the worktree to get their contents.",
			appendEscapedMarkdownInlineCode('git lfs pull')
		),
		_meta: toAgentSystemNotificationMeta({
			kind: AgentSystemNotificationKind.WorktreeGitLfsUnavailable,
			severity: AgentSystemNotificationSeverity.Warning,
		}),
	};
}

/** Normalizes an arbitrary worktree failure into a bounded single-line diagnostic. */
export function normalizeWorktreeFailureDiagnostic(diagnostic: string | undefined): string | undefined {
	const normalized = diagnostic?.replace(/\s+/g, ' ').trim();
	if (!normalized) {
		return undefined;
	}
	return normalized.length > MAX_WORKTREE_FAILURE_DIAGNOSTIC_LENGTH
		? `${normalized.slice(0, MAX_WORKTREE_FAILURE_DIAGNOSTIC_LENGTH - 3)}...`
		: normalized;
}

/**
 * The steps of worktree creation that are slow enough to be worth naming while
 * a session materializes. Ordered as they run.
 */
export const enum WorktreeCreationPhase {
	/** Queued behind another worktree being created in the same repository. */
	Starting,
	/** Asking the model for a branch name, then probing candidates for collisions. */
	NamingBranch,
	/** Resolving a pull request and fetching its head branch. */
	FetchingPullRequest,
	/** `git worktree add` — the phase that reports file-level progress. */
	CheckingOut,
	/** Symlinking the git-ignored folders the client asked to share. */
	SymlinkingFolders,
	/** Copying the git-ignored files the client asked to carry over. */
	CopyingIncludeFiles,
}

/**
 * Builds the localized activity label for a worktree-creation phase. `percent`
 * only applies to the phases that report file-level progress
 * ({@link WorktreeCreationPhase.CheckingOut} and
 * {@link WorktreeCreationPhase.CopyingIncludeFiles}), where it is absent until
 * the first sample arrives.
 */
export function buildWorktreeProgressText(phase: WorktreeCreationPhase, percent?: number): string {
	switch (phase) {
		case WorktreeCreationPhase.NamingBranch:
			return localize('agentHost.worktreeNamingBranch', "Creating isolated worktree (naming branch)");
		case WorktreeCreationPhase.FetchingPullRequest:
			return localize('agentHost.worktreeFetchingPullRequest', "Creating isolated worktree (fetching pull request)");
		case WorktreeCreationPhase.CheckingOut:
			return percent === undefined
				? localize('agentHost.worktreeCheckingOut', "Creating isolated worktree (checking out files)")
				: localize('agentHost.worktreeCheckingOutPercent', "Creating isolated worktree (checking out files, {0}%)", percent);
		case WorktreeCreationPhase.SymlinkingFolders:
			return localize('agentHost.worktreeSymlinkingFolders', "Creating isolated worktree (symlinking folders)");
		case WorktreeCreationPhase.CopyingIncludeFiles:
			return percent === undefined
				? localize('agentHost.worktreeCopyingIncludeFiles', "Creating isolated worktree (copying additional files)")
				: localize('agentHost.worktreeCopyingIncludeFilesPercent', "Creating isolated worktree (copying additional files, {0}%)", percent);
		default:
			return localize('agentHost.worktreeCreating', "Creating isolated worktree");
	}
}

/**
 * Adapts the raw file counts the git service reports into progress labels for
 * a phase. Rounds down to whole percentages, drops non-advancing samples, and
 * debounces updates to avoid overwhelming consumers, flushing the latest
 * percentage when the operation completes.
 */
async function withPercentProgress<T>(
	phase: WorktreeCreationPhase,
	onProgress: ((activity: string) => void) | undefined,
	operation: (onProgress: ((progress: IWorktreeFileProgress) => void) | undefined) => Promise<T>,
): Promise<T> {
	if (!onProgress) {
		return operation(undefined);
	}

	let lastPercent = -1;
	const scheduler = new RunOnceScheduler(() => onProgress(buildWorktreeProgressText(phase, lastPercent)), WORKTREE_PROGRESS_DEBOUNCE_MS);
	try {
		return await operation(({ filesDone, filesTotal }) => {
			const percent = Math.min(100, Math.floor(filesDone * 100 / filesTotal));
			if (percent <= lastPercent) {
				return;
			}
			lastPercent = percent;
			scheduler.schedule();
		});
	} finally {
		const shouldFlush = scheduler.isScheduled();
		scheduler.dispose();
		if (shouldFlush) {
			onProgress(buildWorktreeProgressText(phase, lastPercent));
		}
	}
}

/**
 * Returns a copy of `turns` where `announcement` has been prepended to the
 * first top-level assistant turn's first markdown response part. Used on
 * session restore so the worktree announcement remains visible after the
 * session is reopened. If no assistant content exists yet, a fresh markdown
 * part is inserted at the top of the first turn.
 */
export function prependAnnouncementToFirstTurn(turns: readonly Turn[], announcement: string): readonly Turn[] {
	if (turns.length === 0) {
		return turns;
	}
	const result = turns.slice();
	const first = result[0];
	const part = first.responseParts[0];
	if (part?.kind === ResponsePartKind.Markdown) {
		const responseParts = first.responseParts.slice();
		responseParts[0] = { ...part, content: announcement + part.content };
		result[0] = { ...first, responseParts };
	} else {
		const responseParts: ResponsePart[] = [
			{ kind: ResponsePartKind.Markdown, id: generateUuid(), content: announcement },
			...first.responseParts,
		];
		result[0] = { ...first, responseParts };
	}
	return result;
}

function prependPartsToFirstTurn(turns: readonly Turn[], parts: readonly ResponsePart[]): readonly Turn[] {
	if (turns.length === 0) {
		return turns;
	}
	const result = turns.slice();
	const first = result[0];
	result[0] = {
		...first,
		responseParts: [...parts, ...first.responseParts],
	};
	return result;
}

/** Parameters for {@link WorktreeIsolation.resolveIsolationConfig}. */
export interface IResolveIsolationConfigRequest {
	readonly workingDirectory: URI | undefined;
	readonly config: Record<string, unknown> | undefined;
	/**
	 * Number of folders the session starts with, or `undefined` when it is not known yet (a session not yet created).
	 * `worktreeFolders` is offered unless the session is known to start with fewer than two folders.
	 */
	readonly folderCount?: number;
}

interface IIsolationGitInfo {
	readonly headName: string;
	readonly defaultBranch: Branch | undefined;
}

/**
 * The isolation + branch schema contribution for an agent's
 * `resolveSessionConfig`. Callers merge {@link isolationProperty} (and
 * {@link branchProperty} / {@link worktreeBranchPrefixProperty} when present)
 * into their own schema and merge the default values ({@link isolationValue} /
 * {@link branchDefault}) into the defaults bag they pass to `validateOrDefault`.
 */
export interface IIsolationConfigContribution {
	readonly isolationProperty: ISchemaProperty<'folder' | 'worktree'>;
	readonly branchProperty: ISchemaProperty<string> | undefined;
	/**
	 * Read-only carrier for the client's `git.branchPrefix`. Declared for both
	 * isolations (like `branch`) so the value rides `_config.values` and
	 * survives isolation toggles; the host only consumes it for worktree
	 * isolation (see {@link WorktreeIsolation.resolveWorkingDirectory}).
	 */
	readonly worktreeBranchPrefixProperty: ISchemaProperty<string> | undefined;
	/** Read-only carrier for the client's `git.worktreeIncludeFiles`. */
	readonly worktreeIncludeFilesProperty: ISchemaProperty<readonly string[]> | undefined;
	/** Read-only carrier for the client's `git.worktreeSymlinkFolders`. */
	readonly worktreeSymlinkFoldersProperty: ISchemaProperty<readonly string[]> | undefined;
	/**
	 * Read-only carrier for the pull request a session is created from.
	 * Declared even for non-git folders so its absence means the host does not
	 * support pull request sessions.
	 */
	readonly pullRequestUrlProperty: ISchemaProperty<string>;
	/** Which folders a worktree session isolates; declared only for a Git folder. */
	readonly worktreeFoldersProperty?: ISchemaProperty<'primary' | 'all'>;
	/** The base branches of the other folders' worktrees, by working directory; declared with {@link worktreeFoldersProperty}. */
	readonly worktreeFolderBranchesProperty?: ISchemaProperty<Readonly<Record<string, string>>>;
	readonly isolationValue: 'folder' | 'worktree';
	readonly branchDefault: string | undefined;
	readonly branchValue: string | undefined;
}

/** Parameters for {@link WorktreeIsolation.resolveWorkingDirectory}. */
export interface IResolveWorkingDirectoryRequest {
	readonly sessionUri: URI;
	readonly credentialSource?: IAgentHostCredentialSource;
	readonly sessionId: string;
	readonly workingDirectory: URI | undefined;
	readonly config: Record<string, unknown> | undefined;
	readonly prompt?: string;
	readonly githubToken?: string;
	/**
	 * The agent session a detached worktree is created for, used to attribute
	 * its branch-name model call in telemetry. A detached worktree's
	 * {@link sessionUri} is its own record, not an agent session.
	 */
	readonly ownerSession?: URI;
	/**
	 * Receives localized activity labels while the worktree is being created,
	 * so callers can surface live progress. Only called for sessions that
	 * selected worktree isolation — though such a session can still fall back
	 * to its folder after the first label (e.g. the directory turns out not to
	 * be a git repository) — and the caller is responsible for clearing the
	 * activity once resolution settles.
	 */
	readonly onProgress?: (activity: string) => void;
	readonly onWillCreate?: (metadata: { readonly repositoryRoot: URI; readonly worktreePath: URI; readonly baseBranch: string | undefined; readonly branchName: string }) => Promise<void>;
}

/**
 * Shared, per-agent controller for git-worktree session isolation. Owns the
 * full machinery Copilot pioneered so Codex and Claude get identical behavior:
 *
 * - advertising the `isolation` (`folder` / `worktree`) and `branch` session
 *   config properties from `resolveSessionConfig` ({@link resolveIsolationConfig});
 * - completing branch names for the branch picker ({@link branchCompletions});
 * - creating the worktree on materialization and persisting its metadata
 *   ({@link resolveWorkingDirectory});
 * - surfacing worktree creation success/failure notices live and on restore;
 * - cleaning up / recreating the worktree on session deletion, archive, and unarchive.
 *
 * A single host-owned instance serves every agent: the orchestrator
 * ({@link AgentService}) creates it and drives the lifecycle so individual
 * agents stay unaware of the folder-vs-worktree distinction. Session state
 * (`_materializedWorktrees`, pending markers, pending announcements) is keyed by the
 * globally-unique sessionId, so sharing one instance across agents is safe.
 */
export class WorktreeIsolation extends Disposable implements IAgentHostWorktreeIsolation {
	declare readonly _serviceBrand: undefined;
	readonly supported: boolean = true;

	/** Worktrees materialized during this host process, keyed by sessionId. */
	private readonly _materializedWorktrees = new Map<string, ISessionWorktree & { readonly branchName: string }>();
	private readonly _worktreeDeletionRetries = new Map<string, ISessionWorktree>();
	private readonly _pendingGitInfo = new Map<string, Promise<IIsolationGitInfo | undefined>>();
	private readonly _creationErrors = new Map<string, Error>();

	/**
	 * Per-session announcement (markdown) emitted as a synthetic streaming
	 * markdown part the first time the session sends a message. Surfaces the
	 * "Created isolated worktree for branch X" message live during the first
	 * turn; the same announcement is re-injected on restore via
	 * {@link applyRestoreAnnouncement}.
	 */
	private readonly _pendingFirstTurnAnnouncements = new Map<string, string>();

	/**
	 * SessionIds of freshly-created worktree-isolation sessions whose worktree
	 * has not yet been created (creation is deferred to the first send so the
	 * user's prompt can drive branch naming). While a session is in this set the
	 * host reports its working directory as "pending" ({@link isWorkingDirectoryPending})
	 * so agents defer prewarming / materializing until {@link resolveOnFirstSend}
	 * runs. Never populated for restored sessions — their worktree already exists
	 * on disk and their persisted working directory already points at it.
	 */
	private readonly _pending = new Set<string>();
	private readonly _onDidChangeWorkingDirectoryPending = this._register(new Emitter<string>());
	readonly onDidChangeWorkingDirectoryPending: Event<string> = this._onDidChangeWorkingDirectoryPending.event;

	/** Fixed log label; one host-owned instance serves every agent. */
	private readonly _logLabel = 'AgentHost';

	/**
	 * Serializes the worktree lifecycle per session (or detached handle) so a
	 * first-send creation ({@link resolveOnFirstSend}) never interleaves with
	 * recreation ({@link recreateWorktreeOnUnarchive}) or the clean-up service's
	 * removal ({@link runExclusive} / {@link removeRecordedWorktree}) for the
	 * same session — the guarantee each agent previously enforced with its own sequencer.
	 */
	private readonly _sequencer = new SequencerByKey<string>();
	private readonly _worktreeCreationSequencer = new SequencerByKey<string>();

	constructor(
		@IAgentBranchNameGenerator private readonly _branchNameGenerator: IAgentBranchNameGenerator,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@IAgentHostPullRequestResolver private readonly _pullRequestResolver: IAgentHostPullRequestResolver,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	/**
	 * Marks a fresh worktree-isolation session as pending — its worktree is
	 * deferred to the first send. Called by the host while a creating session's
	 * resolved config selects `worktree` isolation.
	 */
	notePending(sessionId: string): void {
		if (!this._pending.has(sessionId)) {
			this._pending.add(sessionId);
			this._onDidChangeWorkingDirectoryPending.fire(sessionId);
		}
	}

	/** Clears a pending marker when a session will not materialize a worktree. */
	clearPending(sessionId: string): void {
		if (this._pending.delete(sessionId)) {
			this._onDidChangeWorkingDirectoryPending.fire(sessionId);
		}
	}

	/**
	 * Whether a session's worktree is still pending creation. Consumers inject
	 * the worktree service and defer materialization until the host resolves it.
	 */
	isWorkingDirectoryPending(sessionId: string): boolean {
		return this._pending.has(sessionId);
	}

	/** The worktree created for a session in this process, if any. */
	getResolvedWorktree(sessionId: string): URI | undefined {
		return this._materializedWorktrees.get(sessionId)?.worktree;
	}

	getCreationError(sessionId: string): Error | undefined {
		return this._creationErrors.get(sessionId);
	}

	async resolveOnFirstSend(request: IResolveWorkingDirectoryRequest): Promise<URI | undefined> {
		return this._sequencer.queue(request.sessionId, async () => {
			const previousError = this.getCreationError(request.sessionId);
			if (previousError) {
				throw previousError;
			}
			try {
				const resolved = await this.resolveWorkingDirectory(request);
				if (!this.getResolvedWorktree(request.sessionId) || !resolved || isEqual(resolved, request.workingDirectory)) {
					throw new Error(localize('agentHost.noIsolatedWorktree', "No isolated worktree was created."));
				}
				return resolved;
			} catch (error) {
				const diagnostic = error instanceof WorktreeAddError ? error.message : normalizeWorktreeFailureDiagnostic(errorMessage(error));
				const failure = new Error(localize('agentHost.worktreeSessionFailed', "Couldn't create the isolated worktree. This session cannot continue. Start a new session to try again.\n\n{0}", diagnostic ?? errorMessage(error)));
				this._creationErrors.set(request.sessionId, failure);
				throw failure;
			} finally {
				// Keep failed sessions pending so providers cannot prewarm in the source checkout.
				if (!this.getCreationError(request.sessionId)) {
					this.clearPending(request.sessionId);
				}
			}
		});
	}

	async resolveForWorkspaceConversion(request: IResolveWorkingDirectoryRequest): Promise<URI | undefined> {
		return this._sequencer.queue(request.sessionId, async () => {
			try {
				return await this.resolveWorkingDirectory(request);
			} finally {
				this.clearPending(request.sessionId);
			}
		});
	}

	async createDetachedWorktree(request: Omit<IResolveWorkingDirectoryRequest, 'sessionUri' | 'sessionId'>): Promise<{ handle: string; worktree: URI }> {
		const handle = generateUuid();
		const record = detachedWorktreeRecordUri(handle);
		const createdAtRef = this._sessionDataService.openDatabase(record);
		try {
			await createdAtRef.object.setMetadataValues({
				[DETACHED_WORKTREE_CREATED_AT]: String(Date.now()),
				[DETACHED_WORKTREE_CLAIMED]: 'false',
			});
		} finally {
			createdAtRef.dispose();
		}
		let worktree: URI | undefined;
		try {
			worktree = await this.resolveWorkingDirectory({
				...request,
				sessionUri: record,
				sessionId: handle,
				onWillCreate: async metadata => {
					await this._writeWorktreeMetadata(record, metadata);
					const ref = this._sessionDataService.openDatabase(record);
					try {
						await ref.object.setMetadata(DETACHED_WORKTREE_SCOPE, getComparisonKey(metadata.worktreePath));
					} finally {
						ref.dispose();
					}
				},
			});
		} catch (error) {
			const metadata = await this.readWorktreeMetadata(record).catch(() => undefined);
			if (metadata?.repositoryRoot && metadata.worktreePath) {
				try {
					await this.removeSessionWorktree(handle, { repositoryRoot: metadata.repositoryRoot, worktree: metadata.worktreePath });
					await this._sessionDataService.deleteSessionData(record);
				} catch {
					// Keep the record so startup reconciliation can retry cleanup.
				}
			} else {
				await this._sessionDataService.deleteSessionData(record);
			}
			throw error;
		}
		if (!worktree || (request.workingDirectory && isEqual(worktree, request.workingDirectory))) {
			await this._sessionDataService.deleteSessionData(record);
			throw new Error('Failed to create detached worktree.');
		}
		const metadata = await this.readWorktreeMetadata(record);
		if (!metadata?.repositoryRoot || !metadata.worktreePath) {
			const materialized = this._materializedWorktrees.get(handle);
			await this.removeSessionWorktree(handle, materialized);
			await this._sessionDataService.deleteSessionData(record);
			throw new Error('Failed to persist detached worktree metadata.');
		}
		this.takePendingAnnouncement(handle);
		return { handle, worktree };
	}

	async claimDetachedWorktree(handle: string): Promise<void> {
		const record = detachedWorktreeRecordUri(handle);
		const ref = await this._sessionDataService.tryOpenDatabase(record);
		if (!ref) {
			throw new Error(`Unknown detached worktree handle: ${handle}`);
		}
		try {
			await ref.object.setMetadataValues({
				[DETACHED_WORKTREE_CLAIMED]: 'true',
				[DETACHED_WORKTREE_LAST_SEEN_AT]: String(Date.now()),
			});
		} finally {
			ref.dispose();
		}
	}

	async getDetachedWorktreePaths(): Promise<readonly URI[]> {
		const paths: URI[] = [];
		const dataIds = await this._sessionDataService.listSessionDataIds?.(DEV_CONTAINER_WORKTREE_DATA_ID_PREFIX) ?? [];
		for (const dataId of dataIds) {
			const handle = dataId.substring(DEV_CONTAINER_WORKTREE_DATA_ID_PREFIX.length);
			if (isAgentDevContainerWorktreeHandle(handle)) {
				const ref = await this._sessionDataService.tryOpenDatabase(detachedWorktreeRecordUri(handle));
				if (ref) {
					try {
						const path = (await readWorktreeMetadataFields(ref.object))[WORKTREE_META_PATH];
						if (path) {
							paths.push(URI.parse(path));
						}
					} finally {
						ref.dispose();
					}
				}
			}
		}
		return paths;
	}

	async markDetachedWorktreeArchived(handle: string, archived: boolean): Promise<boolean> {
		const record = detachedWorktreeRecordUri(handle);
		const ref = await this._sessionDataService.tryOpenDatabase(record);
		if (!ref) {
			this._logService.info(`[${this._logLabel}:${handle}] Detached worktree record is unavailable; skipping ${archived ? 'archive' : 'unarchive'}`);
			return false;
		}
		try {
			await ref.object.setMetadata(AH_META_IS_ARCHIVED_DB_KEY, archived ? 'true' : '');
		} finally {
			ref.dispose();
		}
		return true;
	}

	recreateDetachedWorktreeOnUnarchive(handle: string): Promise<void> {
		return this.recreateWorktreeOnUnarchive(detachedWorktreeRecordUri(handle), handle);
	}

	canAutomaticallyDeleteDetachedWorktree(handle: string): Promise<boolean> {
		return this.canAutomaticallyDeleteArchivedSession(detachedWorktreeRecordUri(handle));
	}

	async deleteDetachedWorktreeRecord(handle: string): Promise<void> {
		this._materializedWorktrees.delete(handle);
		this._worktreeDeletionRetries.delete(handle);
		this._creationErrors.delete(handle);
		this.clearPending(handle);
		await this._sessionDataService.deleteSessionData(detachedWorktreeRecordUri(handle));
	}

	async reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[], canRemove?: DetachedWorktreeRemovalGuard): Promise<void> {
		await this._reconcileDetachedWorktrees(scope, new Set(activeHandles), false, canRemove);
	}

	async cleanupUnclaimedDetachedWorktrees(canRemove?: DetachedWorktreeRemovalGuard): Promise<void> {
		await this._reconcileDetachedWorktrees(undefined, new Set(), true, canRemove);
	}

	private async _reconcileDetachedWorktrees(scope: string | undefined, activeHandles: ReadonlySet<string>, unclaimedOnly: boolean, canRemove: DetachedWorktreeRemovalGuard | undefined): Promise<void> {
		const dataIds = await this._sessionDataService.listSessionDataIds?.(DEV_CONTAINER_WORKTREE_DATA_ID_PREFIX) ?? [];
		for (const dataId of dataIds) {
			const handle = dataId.substring(DEV_CONTAINER_WORKTREE_DATA_ID_PREFIX.length);
			if (!isAgentDevContainerWorktreeHandle(handle)) {
				continue;
			}
			const record = detachedWorktreeRecordUri(handle);
			await this._sequencer.queue(handle, async () => {
				const ref = await this._sessionDataService.tryOpenDatabase(record);
				if (!ref) {
					return;
				}
				let recordScope: string | undefined;
				let createdAt = Number.NaN;
				let lastSeenAt = Number.NaN;
				let claimed = false;
				let deletionPending = false;
				let owner: string | undefined;
				try {
					const metadata = await ref.object.getMetadataObject({
						[DETACHED_WORKTREE_SCOPE]: true,
						[DETACHED_WORKTREE_CREATED_AT]: true,
						[DETACHED_WORKTREE_CLAIMED]: true,
						[DETACHED_WORKTREE_LAST_SEEN_AT]: true,
						[DETACHED_WORKTREE_DELETION_PENDING]: true,
						[DETACHED_WORKTREE_OWNER]: true,
					});
					recordScope = metadata[DETACHED_WORKTREE_SCOPE];
					createdAt = Number(metadata[DETACHED_WORKTREE_CREATED_AT]);
					claimed = metadata[DETACHED_WORKTREE_CLAIMED] === 'true';
					lastSeenAt = Number(metadata[DETACHED_WORKTREE_LAST_SEEN_AT]);
					deletionPending = metadata[DETACHED_WORKTREE_DELETION_PENDING] === 'true';
					owner = metadata[DETACHED_WORKTREE_OWNER];
				} finally {
					ref.dispose();
				}
				if (owner && !deletionPending) {
					let handled: boolean;
					try {
						handled = await this._reconcileOwnedDetachedWorktree(handle, record, owner, claimed);
					} catch (error) {
						// Ownership cannot be verified, so keep the record and its worktree untouched and keep reconciling the others.
						this._logService.warn(`[${this._logLabel}:${handle}] Retaining detached worktree because owner '${owner}' could not be verified: ${errorMessage(error)}`);
						return;
					}
					if (handled) {
						return;
					}
					claimed = false;
				}
				if (!unclaimedOnly && recordScope === scope && activeHandles.has(handle)) {
					const activeRef = this._sessionDataService.openDatabase(record);
					try {
						await activeRef.object.setMetadata(DETACHED_WORKTREE_LAST_SEEN_AT, String(Date.now()));
					} finally {
						activeRef.dispose();
					}
					return;
				}
				const referenceTime = claimed ? lastSeenAt : createdAt;
				const withinGracePeriod = Number.isFinite(referenceTime) && Date.now() - referenceTime < DETACHED_WORKTREE_RECONCILE_GRACE_MS;
				if ((unclaimedOnly ? claimed && !deletionPending : !owner && recordScope !== scope) || (!deletionPending && withinGracePeriod)) {
					return;
				}
				const metadata = await this._readDetachedWorktreeMetadata(record);
				if (!metadata?.repositoryRoot || !metadata.worktreePath) {
					await this._sessionDataService.deleteSessionData(record);
					return;
				}
				if (canRemove && await fileExists(metadata.worktreePath.fsPath) && !await canRemove(handle, metadata.worktreePath, owner)) {
					this._logService.info(`[${this._logLabel}:${handle}] Keeping detached worktree '${metadata.worktreePath.fsPath}': it is still in use or pending clean-up`);
					return;
				}
				if (deletionPending) {
					try {
						await this._removeSessionWorktree(handle, { repositoryRoot: metadata.repositoryRoot, worktree: metadata.worktreePath });
						await this._sessionDataService.deleteSessionData(record);
					} catch (error) {
						this._logService.warn(`[${this._logLabel}:${handle}] Failed to retry detached worktree deletion for '${metadata.worktreePath.fsPath}': ${errorMessage(error)}`);
					}
					return;
				}
				try {
					await fs.access(metadata.worktreePath.fsPath);
				} catch {
					this._materializedWorktrees.delete(handle);
					this._worktreeDeletionRetries.delete(handle);
					await this._sessionDataService.deleteSessionData(record);
					return;
				}
				const dirty = await this._gitService.hasUncommittedChanges(metadata.worktreePath).catch(() => true);
				if (dirty) {
					return;
				}
				try {
					await this._gitService.removeWorktree(metadata.repositoryRoot, metadata.worktreePath);
					this._materializedWorktrees.delete(handle);
					this._worktreeDeletionRetries.delete(handle);
					await this._sessionDataService.deleteSessionData(record);
				} catch (error) {
					this._logService.warn(`[${this._logLabel}:${handle}] Failed to clean up detached worktree '${metadata.worktreePath.fsPath}': ${errorMessage(error)}`);
				}
			});
		}
	}

	/**
	 * Resolves a detached worktree record that names an owning session.
	 * Returns `true` when the record was fully handled (claimed or discarded) and
	 * `false` when the owner no longer holds the worktree so normal cleanup applies.
	 * Throws when ownership cannot be verified.
	 */
	private async _reconcileOwnedDetachedWorktree(handle: string, record: URI, owner: string, claimed: boolean): Promise<boolean> {
		const ownerUri = URI.parse(owner, true);
		// The live sessions whose central list names the handle, read first: a session that ended by a move still lists
		// it in its own database, which is never rewritten after the move.
		const centrallyListedBy = await this._sessionStateStore.findAdditionalWorktreeOwners(handle);
		// Cheap path: a listed handle needs no git probing of the record or owner.
		if (centrallyListedBy.some(session => session.toString() === owner)
			|| (centrallyListedBy.length === 0 && (await readSessionAdditionalWorktrees(this._sessionStateStore, ownerUri)).some(worktree => worktree.handle === handle))) {
			if (!claimed) {
				await this.claimDetachedWorktree(handle);
			}
			return true;
		}
		// A transfer to another session (a moved chat's own worktree, or a session that moved under another one) commits
		// centrally before the record names its new owner: the session whose central list names the handle owns it.
		const listedBy = centrallyListedBy.filter(session => session.toString() !== owner);
		if (listedBy.length > 0) {
			const target = listedBy[0];
			// In the order older builds rely on, as the transfer: the target's copy lists the handle (acknowledged, or this
			// throws and the record is kept for the next repair), then the record names the target, then the source's
			// copy drops it, unless the source ended.
			await this._sessionStateStore.update(target, ADDITIONAL_WORKTREES_METADATA_KEY, value => value ?? null, SessionStateMirrorFlush.Acknowledged);
			const ref = this._sessionDataService.openDatabase(record);
			try {
				await ref.object.setMetadataValues({ [DETACHED_WORKTREE_OWNER]: target.toString(), [DETACHED_WORKTREE_CLAIMED]: 'true', [DETACHED_WORKTREE_LAST_SEEN_AT]: String(Date.now()) });
			} finally {
				ref.dispose();
			}
			if (await this._sessionStateStore.isSessionLive(ownerUri)) {
				await this._sessionStateStore.update(ownerUri, ADDITIONAL_WORKTREES_METADATA_KEY, value => value ?? null, SessionStateMirrorFlush.Immediate);
			}
			this._logService.info(`[${this._logLabel}:${handle}] Re-owned detached worktree to ${target.toString()}, which lists it`);
			return true;
		}
		const transferred = await this._readDetachedWorktreeMetadata(record);
		// Read current ownership before re-listing so a concurrent retry cannot hide both sides of the atomic transfer.
		const original = await this._readWorktreeMetadata(ownerUri);
		const worktrees = await readSessionAdditionalWorktrees(this._sessionStateStore, ownerUri);
		if (worktrees.some(worktree => worktree.handle === handle)) {
			if (!claimed) {
				await this.claimDetachedWorktree(handle);
			}
			return true;
		}
		const retainedElsewhere = worktrees.some(worktree => isEqual(URI.parse(worktree.workingDirectory), transferred?.worktreePath)
			&& isEqual(URI.parse(worktree.repositoryRoot), transferred?.repositoryRoot));
		if (retainedElsewhere || (original?.worktreePath && isEqual(original.worktreePath, transferred?.worktreePath)
			&& isEqual(original.repositoryRoot, transferred?.repositoryRoot))) {
			// An interrupted transfer still belongs to the original session; only discard the duplicate record.
			await this._sessionDataService.deleteSessionData(record);
			return true;
		}
		return false;
	}

	/**
	 * Builds the `isolation` / `branch` schema contribution for
	 * `resolveSessionConfig`. When {@link IResolveIsolationConfigRequest.workingDirectory}
	 * is not a git repository with a resolvable HEAD name, isolation is forced to
	 * `folder` and no branch property is offered.
	 */
	async resolveIsolationConfig(request: IResolveIsolationConfigRequest): Promise<IIsolationConfigContribution> {
		const gitInfo = request.workingDirectory
			? await this._getGitInfo(request.workingDirectory, request.config?.[SessionConfigKey.Isolation] !== 'folder' || getSessionPullRequestUrl(request.config) !== undefined)
			: undefined;

		const isolationProperty = schemaProperty<'folder' | 'worktree'>({
			type: 'string',
			title: localize('agentHost.sessionConfig.isolation', "Isolation"),
			description: localize('agentHost.sessionConfig.isolationDescription', "Where the agent should make changes"),
			enum: gitInfo ? ['folder', 'worktree'] : ['folder'],
			enumLabels: gitInfo
				? [
					localize('agentHost.sessionConfig.isolation.folder', "Folder"),
					localize('agentHost.sessionConfig.isolation.worktree', "Worktree")
				]
				: [localize('agentHost.sessionConfig.isolation.folder', "Folder")],
			enumDescriptions: gitInfo
				? [
					localize('agentHost.sessionConfig.isolation.folderDescription', "Work directly in the folder"),
					localize('agentHost.sessionConfig.isolation.worktreeDescription', "Create a Git worktree for isolation")
				]
				: [localize('agentHost.sessionConfig.isolation.folderDescription', "Work directly in the folder")],
			default: gitInfo ? 'worktree' : 'folder',
			readOnly: !gitInfo,
			sessionMutable: false,
		});

		// Resolve isolation first because the branch default depends
		// on the effective value. A pull request is always checked out
		// into its own worktree.
		const isolationDefault = gitInfo
			? 'worktree'
			: 'folder';

		const pullRequestUrl = getSessionPullRequestUrl(request.config);
		const isolationValue = gitInfo && pullRequestUrl !== undefined
			? 'worktree'
			: isolationProperty.validate(request.config?.[SessionConfigKey.Isolation])
				? request.config![SessionConfigKey.Isolation] as 'folder' | 'worktree'
				: isolationDefault;

		// Writable before the session is created, so that a draft can pick a pull request after it was created.
		const pullRequestUrlProperty = schemaProperty<string>({
			type: 'string',
			title: localize('agentHost.sessionConfig.pullRequestUrl', "Pull Request"),
			description: localize('agentHost.sessionConfig.pullRequestUrlDescription', "URL of the pull request to check out into an isolated worktree."),
			readOnly: !gitInfo,
			sessionMutable: false,
		});

		let branchValue: string | undefined;
		let branchDefault: string | undefined;
		let branchProperty: ISchemaProperty<string> | undefined;
		let worktreeBranchPrefixProperty: ISchemaProperty<string> | undefined;
		let worktreeIncludeFilesProperty: ISchemaProperty<readonly string[]> | undefined;
		let worktreeSymlinkFoldersProperty: ISchemaProperty<readonly string[]> | undefined;
		let worktreeFoldersProperty: ISchemaProperty<'primary' | 'all'> | undefined;
		let worktreeFolderBranchesProperty: ISchemaProperty<Readonly<Record<string, string>>> | undefined;

		if (gitInfo) {
			if (isolationValue === 'worktree') {
				// Worktree
				if (gitInfo.defaultBranch?.kind === GitRefType.Head) {
					branchDefault = gitInfo.defaultBranch.upstream?.name ?? gitInfo.defaultBranch.name;
				} else if (gitInfo.defaultBranch?.kind === GitRefType.RemoteHead) {
					branchDefault = gitInfo.defaultBranch.name;
				} else {
					branchDefault = gitInfo.headName;
				}
			} else {
				// Folder
				branchDefault = gitInfo.headName;
			}

			branchValue = typeof request.config?.[SessionConfigKey.Branch] === 'string'
				? request.config[SessionConfigKey.Branch] as string
				: branchDefault;
			branchProperty = schemaProperty<string>({
				type: 'string',
				title: localize('agentHost.sessionConfig.branch', "Branch"),
				description: localize('agentHost.sessionConfig.branchDescription', "Base branch to work from"),
				enum: [branchDefault],
				enumLabels: [branchDefault],
				default: branchDefault,
				enumDynamic: true,
				readOnly: false,
				sessionMutable: false,
			});

			// Carrier for the client's `git.branchPrefix`: the host prepends it
			// to the branch it creates for an isolated worktree. Declared for
			// both isolations (like `branch`), so the value rides
			// `_config.values` and survives isolation toggles — a user who flips
			// worktree → folder → worktree keeps the prefix. It has no
			// `enum`/`enumDynamic`, so the config picker treats it as
			// non-pickable and never surfaces it as a chip: the client seeds it
			// (from `git.branchPrefix`), the user never edits it, and the host
			// only *consumes* it for worktree isolation (see
			// {@link resolveWorkingDirectory}).
			worktreeBranchPrefixProperty = schemaProperty<string>({
				type: 'string',
				title: localize('agentHost.sessionConfig.worktreeBranchPrefix', "Worktree Branch Prefix"),
				description: localize('agentHost.sessionConfig.worktreeBranchPrefixDescription', "Prefix applied to the branch created for an isolated worktree."),
				readOnly: true,
				sessionMutable: false,
			});

			worktreeIncludeFilesProperty = schemaProperty<readonly string[]>({
				type: 'array',
				title: localize('agentHost.sessionConfig.worktreeIncludeFiles', "Worktree Include Files"),
				description: localize('agentHost.sessionConfig.worktreeIncludeFilesDescription', "Patterns, in .gitignore syntax, for git-ignored files to copy into the isolated worktree."),
				items: {
					type: 'string',
					title: localize('agentHost.sessionConfig.worktreeIncludeFilesItem', "Pattern"),
				},
				readOnly: true,
				sessionMutable: false,
			});

			worktreeSymlinkFoldersProperty = schemaProperty<readonly string[]>({
				type: 'array',
				title: localize('agentHost.sessionConfig.worktreeSymlinkFolders', "Worktree Symlink Folders"),
				description: localize('agentHost.sessionConfig.worktreeSymlinkFoldersDescription', "Patterns, in .gitignore syntax, for git-ignored folders to symlink into the isolated worktree."),
				items: {
					type: 'string',
					title: localize('agentHost.sessionConfig.worktreeSymlinkFoldersItem', "Pattern"),
				},
				readOnly: true,
				sessionMutable: false,
			});
		}

		if (gitInfo && (request.folderCount === undefined || request.folderCount > 1)) {
			worktreeFoldersProperty = schemaProperty<'primary' | 'all'>({
				type: 'string',
				title: localize('agentHost.sessionConfig.worktreeFolders', "Worktree Folders"),
				description: localize('agentHost.sessionConfig.worktreeFoldersDescription', "Which folders of the session get a Git worktree of their own"),
				enum: ['primary', 'all'],
				enumLabels: [
					localize('agentHost.sessionConfig.worktreeFolders.primary', "Main Folder"),
					localize('agentHost.sessionConfig.worktreeFolders.all', "All Folders"),
				],
				enumDescriptions: [
					localize('agentHost.sessionConfig.worktreeFolders.primaryDescription', "Create a worktree for the main folder; the agent asks before changing another folder"),
					localize('agentHost.sessionConfig.worktreeFolders.allDescription', "Create a worktree for the main folder and for every other Git repository the session starts with; the agent asks before changing a Git folder without a worktree"),
				],
				default: 'primary',
				sessionMutable: false,
			});
			worktreeFolderBranchesProperty = schemaProperty<Readonly<Record<string, string>>>({
				type: 'object',
				title: localize('agentHost.sessionConfig.worktreeFolderBranches', "Worktree Folder Branches"),
				description: localize('agentHost.sessionConfig.worktreeFolderBranchesDescription', "The branch the worktree of each other folder starts from, by folder; a folder not listed starts from its repository's default branch"),
				additionalProperties: {
					type: 'string',
					title: localize('agentHost.sessionConfig.worktreeFolderBranchesItem', "Branch"),
				},
				sessionMutable: false,
			});
		}

		return { isolationProperty, branchProperty, worktreeBranchPrefixProperty, worktreeIncludeFilesProperty, worktreeSymlinkFoldersProperty, worktreeFoldersProperty, worktreeFolderBranchesProperty, pullRequestUrlProperty, isolationValue, branchDefault, branchValue };
	}

	/**
	 * All local branch names for the branch picker, ordered with the current and
	 * default branches first. Pickers filter the returned list and cap how many rows they show.
	 */
	async branchCompletions(workingDirectory: URI | undefined, includeCreationSources = false): Promise<{ items: { value: string; label: string; description?: string }[] }> {
		if (!workingDirectory) {
			return { items: [] };
		}
		try {
			if (includeCreationSources) {
				const sources = await this._gitService.getBranchCreationSources(workingDirectory);
				return {
					items: sources.map(source => {
						if (hasKey(source, { unborn: true })) {
							return { value: source.ref, label: localize('agentHost.branchSource.unborn', "HEAD ({0}, No Commits Yet)", source.name) };
						}
						const commit = source.commit.substring(0, 7);
						return {
							value: source.ref,
							label: source.ref === 'HEAD'
								? source.kind === GitRefType.DetachedHead
									? localize('agentHost.branchSource.detached', "HEAD (Detached at {0})", commit)
									: localize('agentHost.branchSource.head', "HEAD ({0}, {1})", source.name, commit)
								: source.name,
							description: [source.author, commit, formatCommitAge(source.timestamp), source.subject].join(' \u2022 '),
						};
					}),
				};
			}
			const [branches, currentBranchName, defaultBranch] = await Promise.all([
				this._gitService.getBranches(workingDirectory, { pattern: ['refs/heads'], sort: 'committerdate' }),
				this._gitService.getCurrentBranchName?.(workingDirectory),
				this._gitService.getDefaultBranch(workingDirectory),
			]);
			const branchNames = new Set(branches.map(branch => branch.name));
			if (currentBranchName) {
				branchNames.add(currentBranchName);
			}
			const branchCompletions = getBranchCompletions([...branchNames], {
				currentBranch: currentBranchName,
				defaultBranch: defaultBranch?.name,
			});

			return { items: branchCompletions.map(branch => ({ value: branch, label: branch })) };
		} catch (error) {
			this._logService.warn(`[${this._logLabel}] Failed to get branch completions for '${workingDirectory.fsPath}': ${errorMessage(error)}`);
			return { items: [] };
		}
	}

	/**
	 * Resolves the effective working directory for a session that is about to
	 * be materialized. A session created from a pull request
	 * ({@link SessionConfigKey.PullRequestUrl}) checks the pull request out into
	 * a worktree. Otherwise, when the session config selects `worktree`
	 * isolation on a git repository, creates a branch in a worktree. Either way
	 * the worktree is recorded for cleanup, the first-turn announcement is
	 * queued, the worktree metadata is persisted, and the worktree URI is
	 * returned. Otherwise returns the requested working directory unchanged.
	 */
	async resolveWorkingDirectory(request: IResolveWorkingDirectoryRequest): Promise<URI | undefined> {
		const { config, workingDirectory, sessionId, prompt, githubToken, onProgress } = request;
		if (workingDirectory && workingDirectory.scheme !== Schemas.file) {
			return workingDirectory;
		}

		// Pull request session
		const pullRequestUrl = getSessionPullRequestUrl(config);
		if (pullRequestUrl !== undefined) {
			const credentialSource = this._pullRequestResolver.captureSessionCredentialSource(request.sessionUri.toString(), request.credentialSource);
			return this._resolvePullRequestWorkingDirectory({ ...request, credentialSource }, pullRequestUrl);
		}

		if (
			!workingDirectory ||
			config?.[SessionConfigKey.Isolation] !== 'worktree' ||
			typeof config[SessionConfigKey.Branch] !== 'string'
		) {
			return workingDirectory;
		}

		// Idempotent: if a worktree was already created for this session in this
		// process (e.g. the caller re-enters materialization after a thread
		// restart or a post-creation failure) reuse it rather than creating a
		// second branch + worktree.
		const already = this._materializedWorktrees.get(sessionId);
		if (already) {
			return already.worktree;
		}

		onProgress?.(buildWorktreeProgressText(WorktreeCreationPhase.Starting));

		const checkoutRoot = await this._gitService.getRepositoryRoot(workingDirectory, { refreshIfNone: true });
		if (!checkoutRoot) {
			return workingDirectory;
		}

		const repositoryRoot = await this._resolvePrimaryWorktreeRoot(checkoutRoot, checkoutRoot);

		const selectedBranch = config[SessionConfigKey.Branch] as string;

		// Prefix (e.g. the user's `git.branchPrefix`) the client forwards for
		// worktree-isolated sessions. Prepended ahead of the built-in `agents/`
		// prefix when naming the branch and stripped from the worktree dir name.
		const worktreeBranchPrefix = typeof config[SessionConfigKey.WorktreeBranchPrefix] === 'string'
			? config[SessionConfigKey.WorktreeBranchPrefix] as string
			: undefined;

		// The base is the default branch, preferring its upstream ref when available, else the selected branch
		const baseBranch = await resolveDefaultBaseBranchRef(this._gitService, repositoryRoot, selectedBranch);

		const { worktreePath, branchName, gitLfsPointerFiles } = await this._worktreeCreationSequencer.queue(repositoryRoot.toString(), async () => {
			const worktreesRoot = getWorktreesRoot(repositoryRoot);

			onProgress?.(buildWorktreeProgressText(WorktreeCreationPhase.NamingBranch));
			const telemetrySession = request.ownerSession ?? (request.sessionUri.scheme === DETACHED_WORKTREE_OWNER_SCHEME ? undefined : request.sessionUri);
			const newBranchName = await this._branchNameGenerator.generateBranchName({
				sessionId,
				agentSessionId: telemetrySession ? AgentSession.id(telemetrySession) : undefined,
				message: prompt,
				githubToken,
				branchPrefix: worktreeBranchPrefix,
				branchNameCollides: candidate => this._branchNameCollides(repositoryRoot, candidate, worktreeBranchPrefix),
			});

			// Git suppresses progress for the first couple of seconds, so name
			// the phase up front rather than leaving the label stale until the
			// first percentage arrives.
			onProgress?.(buildWorktreeProgressText(WorktreeCreationPhase.CheckingOut));

			const worktreePath = URI.joinPath(worktreesRoot, getWorktreeName(newBranchName, worktreeBranchPrefix));
			await request.onWillCreate?.({ repositoryRoot, worktreePath, baseBranch, branchName: newBranchName });
			await fs.mkdir(worktreesRoot.fsPath, { recursive: true });

			const branch = await this._gitService.getBranch(repositoryRoot, selectedBranch);
			if (branch?.kind === GitRefType.RemoteHead) {
				try {
					await this._gitService.fetch(repositoryRoot, branch);
				} catch (error) {
					this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to fetch remote '${branch.remote}' before creating worktree: ${errorMessage(error)}`);
				}
			}

			let commitish = selectedBranch;
			if (!branch) {
				const [head, currentBranch] = await Promise.all([
					this._gitService.getHEAD(repositoryRoot),
					this._gitService.getCurrentBranch(repositoryRoot),
				]);
				if (!head && currentBranch === selectedBranch) {
					const tree = await this._gitService.captureWorkingTreeAsTree(repositoryRoot);
					const snapshotCommit = tree
						? await this._gitService.commitTree(repositoryRoot, tree, undefined, 'Initialize isolated worktree', { useInternalIdentity: true })
						: undefined;
					if (!snapshotCommit) {
						throw new Error(localize('agentHost.worktree.unbornSnapshotFailed', "Couldn't capture the workspace files for the isolated worktree."));
					}
					commitish = snapshotCommit;
				}
			}

			const { gitLfsPointerFiles } = await withPercentProgress(WorktreeCreationPhase.CheckingOut, onProgress, progress =>
				this._gitService.addWorktree(repositoryRoot, {
					path: worktreePath,
					commitish,
					newBranchName,
					track: false,
					onProgress: progress,
				}));

			return { branchName: newBranchName, worktreePath, gitLfsPointerFiles };
		});

		return this._completeWorktreeCreation(request, { checkoutRoot, repositoryRoot, worktreePath, branchName, baseBranch, gitLfsPointerFiles });
	}

	/**
	 * Checks out the pull request a session is created from into a worktree on
	 * a new session branch created from the fetched pull request head. The
	 * session branch tracks the pull request's head branch, so pulls and the
	 * host's sync and pull request operations target the pull request, while a
	 * local branch of the same name is never touched. Unlike ordinary worktree
	 * isolation this never falls back to the folder: every failure rejects,
	 * which stops the session.
	 */
	private async _resolvePullRequestWorkingDirectory(request: IResolveWorkingDirectoryRequest, pullRequestUrl: string): Promise<URI> {
		const { workingDirectory, sessionId, onProgress } = request;
		const already = this._materializedWorktrees.get(sessionId);
		if (already) {
			return already.worktree;
		}
		if (!workingDirectory) {
			throw new Error(localize('agentHost.pullRequest.noWorkingDirectory', "A session for a pull request needs a workspace folder."));
		}

		onProgress?.(buildWorktreeProgressText(WorktreeCreationPhase.Starting));
		const checkoutRoot = await this._gitService.getRepositoryRoot(workingDirectory, { refreshIfNone: true });
		if (!checkoutRoot) {
			throw new Error(localize('agentHost.pullRequest.notGitRepository', "The workspace folder '{0}' is not a Git repository.", workingDirectory.fsPath));
		}
		const repositoryRoot = await this._resolvePrimaryWorktreeRoot(checkoutRoot, checkoutRoot);

		onProgress?.(buildWorktreeProgressText(WorktreeCreationPhase.FetchingPullRequest));

		const pullRequest = await this._pullRequestResolver.resolve(pullRequestUrl, request.credentialSource, request.credentialSource ? request.sessionUri.toString() : undefined);
		const remotes = await this._gitService.getFetchRemotes(repositoryRoot) ?? [];
		const remote = findRemoteForRepository(remotes, pullRequest.webHost, pullRequest.owner, pullRequest.repo);
		if (!remote) {
			throw new Error(localize('agentHost.pullRequest.noMatchingRemote', "Pull request #{0} belongs to {1}/{2}, but the workspace repository has no remote for it.", pullRequest.number, pullRequest.owner, pullRequest.repo));
		}
		const worktreeBranchPrefix = typeof request.config?.[SessionConfigKey.WorktreeBranchPrefix] === 'string'
			? request.config[SessionConfigKey.WorktreeBranchPrefix] as string
			: undefined;
		const preferredBranchName = getPullRequestSessionBranchName(pullRequest.number, sessionId, worktreeBranchPrefix);
		const baseBranch = `refs/remotes/${remote.name}/${pullRequest.baseRef}`;
		const { worktreePath, branchName, gitLfsPointerFiles } = await this._worktreeCreationSequencer.queue(repositoryRoot.toString(), async () => {
			try {
				await this._gitService.fetch(repositoryRoot, toRemoteBranch(remote.name, pullRequest.headRef), { timeout: 60_000 });
			} catch (error) {
				throw new Error(localize('agentHost.pullRequest.fetchFailed', "Couldn't fetch branch '{0}' of pull request #{1} from remote '{2}': {3}", pullRequest.headRef, pullRequest.number, remote.name, errorMessage(error)));
			}
			try {
				await this._gitService.fetch(repositoryRoot, toRemoteBranch(remote.name, pullRequest.baseRef), { timeout: 60_000 });
			} catch (error) {
				this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to fetch base branch '${pullRequest.baseRef}' of pull request #${pullRequest.number}: ${errorMessage(error)}`);
			}

			const worktreesRoot = getWorktreesRoot(repositoryRoot);
			// A session that checked this pull request out before keeps that worktree and its branch, so another checkout takes another name.
			let branchName = preferredBranchName;
			for (let attempt = 2; await this._branchNameCollides(repositoryRoot, branchName, worktreeBranchPrefix); attempt++) {
				if (attempt > MAX_PULL_REQUEST_BRANCH_ATTEMPTS) {
					throw new Error(localize('agentHost.pullRequest.branchNameTaken', "Couldn't find a free branch name for pull request #{0}: '{1}' and its numbered variants already exist.", pullRequest.number, preferredBranchName));
				}
				branchName = `${preferredBranchName}-${attempt}`;
			}
			const worktreePath = URI.joinPath(worktreesRoot, getWorktreeName(branchName, worktreeBranchPrefix));
			onProgress?.(buildWorktreeProgressText(WorktreeCreationPhase.CheckingOut));
			await request.onWillCreate?.({ repositoryRoot, worktreePath, baseBranch, branchName });
			await fs.mkdir(worktreesRoot.fsPath, { recursive: true });
			// Git's default `branch.autoSetupMerge` makes a branch started from a
			// remote-tracking branch track it, whatever the local branch is named.
			const { gitLfsPointerFiles } = await withPercentProgress(WorktreeCreationPhase.CheckingOut, onProgress, progress =>
				this._gitService.addWorktree(repositoryRoot, {
					path: worktreePath,
					commitish: toRemoteBranch(remote.name, pullRequest.headRef).ref,
					newBranchName: branchName,
					track: true,
					onProgress: progress,
				}));
			return { worktreePath, branchName, gitLfsPointerFiles };
		});
		this._logService.info(`[${this._logLabel}:${sessionId}] Checked out pull request #${pullRequest.number} ('${pullRequest.headRef}') on '${branchName}' at '${worktreePath.fsPath}'`);

		return this._completeWorktreeCreation(request, { checkoutRoot, repositoryRoot, worktreePath, branchName, baseBranch, gitLfsPointerFiles });
	}

	/** Whether a branch named `branchName`, or its worktree folder, already exists. */
	private async _branchNameCollides(repositoryRoot: URI, branchName: string, worktreeBranchPrefix: string | undefined): Promise<boolean> {
		if (await this._gitService.branchExists(repositoryRoot, branchName).catch(() => true)) {
			return true;
		}
		return fileExists(URI.joinPath(getWorktreesRoot(repositoryRoot), getWorktreeName(branchName, worktreeBranchPrefix)).fsPath);
	}

	async findPullRequestClones(chatFolders: readonly URI[], otherFolders: readonly URI[], pullRequest: IPullRequestRepository): Promise<IPullRequestClones> {
		const seenFolders = new Set<string>();
		const candidates = [
			...chatFolders.map(folder => ({ folder, ofChat: true })),
			...otherFolders.map(folder => ({ folder, ofChat: false })),
		].filter(({ folder }) => {
			const key = extUriBiasedIgnorePathCase.getComparisonKey(folder);
			if (folder.scheme !== Schemas.file || seenFolders.has(key)) {
				return false;
			}
			seenFolders.add(key);
			return true;
		}).slice(0, MAX_PULL_REQUEST_CLONE_CANDIDATES);
		const limiter = new Limiter<IPullRequestClone | undefined>(PULL_REQUEST_CLONE_SEARCH_CONCURRENCY);
		let found: (IPullRequestClone | undefined)[];
		try {
			found = await Promise.all(candidates.map(({ folder }) => limiter.queue(() => this._findPullRequestClone(folder, pullRequest).catch(() => undefined))));
		} finally {
			limiter.dispose();
		}
		const clones = new Map<string, IPullRequestClone>();
		let chatClone: IPullRequestClone | undefined;
		found.forEach((clone, index) => {
			if (!clone) {
				return;
			}
			const key = extUriBiasedIgnorePathCase.getComparisonKey(clone.repositoryRoot);
			if (!clones.has(key)) {
				clones.set(key, clone);
			}
			if (candidates[index].ofChat) {
				chatClone ??= clones.get(key);
			}
		});
		return { clones: [...clones.values()], chatClone };
	}

	private async _findPullRequestClone(folder: URI, pullRequest: IPullRequestRepository): Promise<IPullRequestClone | undefined> {
		const checkoutRoot = await this._gitService.getRepositoryRoot(folder, { refreshIfNone: true });
		if (!checkoutRoot) {
			return undefined;
		}
		const repositoryRoot = await this._resolvePrimaryWorktreeRoot(checkoutRoot, checkoutRoot);
		const remote = findRemoteForRepository(await this._gitService.getFetchRemotes(repositoryRoot) ?? [], pullRequest.webHost, pullRequest.owner, pullRequest.repo);
		return remote ? { repositoryRoot, remote } : undefined;
	}

	async canCheckOutPullRequestInPlace(clone: IPullRequestClone, pullRequestNumber: number): Promise<boolean> {
		return await this._getInPlaceCheckoutBase(clone, pullRequestNumber) !== undefined;
	}

	/**
	 * The default branch the clone is on when the pull request can be checked out in it (see
	 * {@link canCheckOutPullRequestInPlace}), else `undefined`.
	 */
	private async _getInPlaceCheckoutBase({ repositoryRoot, remote }: IPullRequestClone, pullRequestNumber: number): Promise<string | undefined> {
		try {
			// Refs first: the working tree is only read for a clone that could otherwise check out in place.
			const [currentBranch, defaultBranch, branchExists] = await Promise.all([
				this._gitService.getCurrentBranch(repositoryRoot),
				// A remote added after cloning, such as the upstream of a fork, has no default branch; the clone's own then.
				this._gitService.getDefaultBranch2(repositoryRoot, remote.name).then(branch => branch ?? this._gitService.getDefaultBranch2(repositoryRoot)),
				this._gitService.branchExists(repositoryRoot, getPullRequestBranchName(pullRequestNumber)),
			]);
			return currentBranch !== undefined && defaultBranch?.kind === GitRefType.Head && defaultBranch.name === currentBranch && !branchExists
				&& !await this._gitService.hasUncommittedChanges(repositoryRoot, { strict: true })
				? currentBranch
				: undefined;
		} catch (error) {
			this._logService.warn(`[${this._logLabel}] Could not check whether a pull request can be checked out in '${repositoryRoot.fsPath}': ${errorMessage(error)}`);
			return undefined;
		}
	}

	async checkOutPullRequestInPlace(clone: IPullRequestClone, pullRequest: IResolvedPullRequest): Promise<IPullRequestInPlaceCheckout> {
		const { repositoryRoot, remote } = clone;
		const branchName = getPullRequestBranchName(pullRequest.number);
		const baseBranch = toRemoteBranch(remote.name, pullRequest.baseRef);
		const cannotCheckOut = () => new Error(localize('agentHost.pullRequest.cannotCheckOutInPlace', "Pull request #{0} can no longer be checked out in '{1}': it must be on its default branch with no uncommitted changes, and without a branch named '{2}'.", pullRequest.number, repositoryRoot.fsPath, branchName));
		// Serialized with worktree creation in the same repository, which fetches into it too.
		const checkedOut = await this._worktreeCreationSequencer.queue(repositoryRoot.toString(), async () => {
			// The clone may have changed since it was inspected.
			const previous = await this._getInPlaceCheckoutBase(clone, pullRequest.number);
			if (previous === undefined) {
				throw cannotCheckOut();
			}
			const headBranch = toRemoteBranch(remote.name, pullRequest.headRef);
			try {
				await this._gitService.fetch(repositoryRoot, headBranch, { timeout: 60_000 });
			} catch (error) {
				throw new Error(localize('agentHost.pullRequest.fetchFailed', "Couldn't fetch branch '{0}' of pull request #{1} from remote '{2}': {3}", pullRequest.headRef, pullRequest.number, remote.name, errorMessage(error)));
			}
			// Branch Changes compare against the base, which a failed fetch only leaves stale, as for a worktree of the pull request.
			try {
				await this._gitService.fetch(repositoryRoot, baseBranch, { timeout: 60_000 });
			} catch (error) {
				this._logService.warn(`[${this._logLabel}] Failed to fetch base branch '${pullRequest.baseRef}' of pull request #${pullRequest.number}: ${errorMessage(error)}`);
			}
			// The user can keep working in the clone while the fetch runs.
			if (await this._getInPlaceCheckoutBase(clone, pullRequest.number) !== previous) {
				throw cannotCheckOut();
			}
			try {
				await this._gitService.createBranch(repositoryRoot, branchName, { checkout: true, startPoint: headBranch.ref, track: true });
			} catch (error) {
				// Git can fail after it switched, such as when a post-checkout hook fails.
				try {
					await this._restorePullRequestCheckout(repositoryRoot, branchName, previous, await this._gitService.revParse(repositoryRoot, `refs/heads/${branchName}`));
				} catch (restoreError) {
					this._logService.warn(`[${this._logLabel}] Could not restore '${repositoryRoot.fsPath}' after checking out pull request #${pullRequest.number} failed: ${errorMessage(restoreError)}`);
				}
				throw error;
			}
			return { previous, head: await this._gitService.revParse(repositoryRoot, 'HEAD') };
		});
		this._logService.info(`[${this._logLabel}] Checked out pull request #${pullRequest.number} ('${pullRequest.headRef}') on '${branchName}' in '${repositoryRoot.fsPath}'`);
		return {
			branchName,
			baseBranch: baseBranch.ref,
			restore: () => this._worktreeCreationSequencer.queue(repositoryRoot.toString(), () => this._restorePullRequestCheckout(repositoryRoot, branchName, checkedOut.previous, checkedOut.head)),
		};
	}

	/**
	 * Checks out `previous` again and deletes `branchName`, only while the clone is still on `branchName` at `head`,
	 * as the in-place checkout left it, with nothing committed to it or changed since.
	 */
	private async _restorePullRequestCheckout(repositoryRoot: URI, branchName: string, previous: string, head: string | undefined): Promise<void> {
		if (head === undefined
			|| await this._gitService.getCurrentBranch(repositoryRoot) !== branchName
			|| await this._gitService.revParse(repositoryRoot, 'HEAD') !== head
			|| await this._gitService.hasUncommittedChanges(repositoryRoot, { strict: true })) {
			return;
		}
		try {
			await this._gitService.checkout(repositoryRoot, previous);
		} catch (error) {
			// A failing post-checkout hook fails the checkout after it switched.
			if (await this._gitService.getCurrentBranch(repositoryRoot) !== previous) {
				throw error;
			}
		}
		await this._gitService.deleteRefs(repositoryRoot, [`refs/heads/${branchName}`]);
	}

	/**
	 * Finishes a freshly added worktree: carries over the git-ignored folders and
	 * files the client asked for, records the worktree for cleanup, queues the
	 * first-turn announcement, and persists the worktree metadata.
	 */
	private async _completeWorktreeCreation(
		request: IResolveWorkingDirectoryRequest,
		worktree: { readonly checkoutRoot: URI; readonly repositoryRoot: URI; readonly worktreePath: URI; readonly branchName: string; readonly baseBranch: string | undefined; readonly gitLfsPointerFiles: boolean },
	): Promise<URI> {
		const { config, sessionId, sessionUri, onProgress } = request;
		const { checkoutRoot, repositoryRoot, worktreePath, branchName, baseBranch, gitLfsPointerFiles } = worktree;
		const worktreeIncludeFiles = readStringArray(config?.[SessionConfigKey.WorktreeIncludeFiles]);
		const worktreeSymlinkFolders = readStringArray(config?.[SessionConfigKey.WorktreeSymlinkFolders]);
		let createdSymlinkFolders: readonly string[] = [];
		if (worktreeSymlinkFolders?.length) {
			try {
				onProgress?.(buildWorktreeProgressText(WorktreeCreationPhase.SymlinkingFolders));
				createdSymlinkFolders = await this._gitService.symlinkWorktreeFolders(checkoutRoot, worktreePath, worktreeSymlinkFolders, sessionId);
			} catch (error) {
				this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to symlink worktree folders: ${errorMessage(error)}`);
			}
		}
		if (worktreeIncludeFiles?.length) {
			try {
				onProgress?.(buildWorktreeProgressText(WorktreeCreationPhase.CopyingIncludeFiles));
				await withPercentProgress(WorktreeCreationPhase.CopyingIncludeFiles, onProgress, progress =>
					this._gitService.copyWorktreeIncludeFiles(checkoutRoot, worktreePath, worktreeIncludeFiles, sessionId, progress, createdSymlinkFolders));
			} catch (error) {
				this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to copy worktree include files: ${errorMessage(error)}`);
			}
		}

		this._materializedWorktrees.set(sessionId, { repositoryRoot, worktree: worktreePath, branchName });

		// Queue the worktree announcement so the first turn (live) and any
		// subsequent restore (history) both surface the message in the chat.
		this._pendingFirstTurnAnnouncements.set(sessionId, buildWorktreeAnnouncementText(branchName));

		try {
			await this._writeWorktreeMetadata(
				sessionUri,
				{ repositoryRoot, worktreePath, baseBranch, branchName, gitLfsPointerFiles },
				{ sourceRoot: checkoutRoot, patterns: worktreeSymlinkFolders ?? [] },
			);
		} catch (error) {
			this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to persist worktree branch metadata: ${errorMessage(error)}`);
		}

		return worktreePath;
	}

	/** Resolves a persisted working directory, repairing a removed worktree when possible. */
	async resolveWorkingDirectoryForResume(sessionUri: URI, sessionId: string, workingDirectory: URI): Promise<URI> {
		return this._sequencer.queue(sessionId, () => this._resolveWorkingDirectoryForResume(sessionUri, sessionId, workingDirectory));
	}

	private async _resolveWorkingDirectoryForResume(sessionUri: URI, sessionId: string, workingDirectory: URI): Promise<URI> {
		if (workingDirectory.scheme !== Schemas.file) {
			return workingDirectory;
		}
		try {
			await fs.access(workingDirectory.fsPath);
			return workingDirectory;
		} catch {
			// Repair or fall back below.
		}

		const storedMetadata = await this._readWorktreeMetadata(sessionUri).catch(() => undefined);
		const meta = isEqual(storedMetadata?.worktreePath, workingDirectory) ? storedMetadata : undefined;
		// A folder shared since a chat moved, or one inside it, is recorded by its original owner: its co-owners recorded
		// its branch and repository (Block 5). Read before the archived case, which resumes for history from its repository.
		const shared = meta ? undefined : await this._findSharedWorktree(workingDirectory);
		const archived = await this._isSessionArchived(sessionUri);
		if (archived) {
			const repositoryRoot = meta?.repositoryRoot ?? (shared && URI.parse(shared.repositoryRoot));
			if (repositoryRoot) {
				try {
					await fs.access(repositoryRoot.fsPath);
					this._logService.info(`[${this._logLabel}:${sessionId}] Archived session working directory '${workingDirectory.fsPath}' is missing; resuming against repository root '${repositoryRoot.fsPath}' for history`);
					return repositoryRoot;
				} catch {
					// Fall through when the repository root is also gone.
				}
			}
			this._logService.warn(`[${this._logLabel}:${sessionId}] Cannot resume archived session: working directory '${workingDirectory.fsPath}' is missing and no usable repository-root fallback was found`);
			throw new SessionWorkingDirectoryMissingError(workingDirectory);
		}

		let recreateFailureReason: string | undefined;
		if (shared) {
			// Its checkout root is recreated under the folder's lock; the chat resumes in its own folder inside it.
			const root = URI.parse(shared.worktreePath);
			const worktree = { worktree: root, repositoryRoot: URI.parse(shared.repositoryRoot), branchName: shared.branch };
			const recreated = await this._sequencer.queue(root.toString(), async () => await fileExists(root.fsPath) ? { ok: true as const } : this._recreateSharedWorktree(worktree));
			if (recreated.ok) {
				this._logService.info(`[${this._logLabel}:${sessionId}] Recreated missing shared worktree '${root.fsPath}' on resume`);
				return workingDirectory;
			}
			recreateFailureReason = recreated.reason;
		}
		if (meta?.worktreePath && meta.repositoryRoot) {
			const { worktreePath, repositoryRoot } = meta;
			const recreated = await this._sequencer.queue(worktreePath.toString(), async () => {
				// A co-owner may have restored this checkout while we waited for the folder lock.
				if (await fileExists(worktreePath.fsPath)) {
					return { ok: true as const };
				}
				return this._recreateWorktree(sessionId, { ...meta, worktreePath, repositoryRoot }, sessionUri);
			});
			if (recreated.ok) {
				this._logService.info(`[${this._logLabel}:${sessionId}] Recovered missing worktree '${worktreePath.fsPath}' for a live session on resume`);
				return worktreePath;
			}
			recreateFailureReason = recreated.reason;
		}

		this._logService.warn(`[${this._logLabel}:${sessionId}] Cannot resume: working directory '${workingDirectory.fsPath}' is missing and its worktree could not be recreated${recreateFailureReason ? `: ${recreateFailureReason}` : ''}`);
		throw new SessionWorkingDirectoryMissingError(workingDirectory, recreateFailureReason);
	}

	/**
	 * The shared worktree recorded at `directory` or the innermost one containing it, from its co-owner rows (Block 5).
	 * Read only when a folder is missing on resume: one lookup per ancestor until a recorded worktree is found.
	 */
	private async _findSharedWorktree(directory: URI): Promise<ISessionStateWorktreeCoOwner | undefined> {
		for (let candidate = directory; ;) {
			const shared = (await this._sessionStateStore.readWorktreeCoOwners(candidate.toString()))[0];
			if (shared) {
				return shared;
			}
			const parent = dirname(candidate);
			if (isEqual(parent, candidate)) {
				return undefined;
			}
			candidate = parent;
		}
	}

	/**
	 * Takes (and clears) the pending "worktree created" announcement for a
	 * session so callers can emit it live as the first response part on the
	 * first turn. Returns `undefined` when the session has no pending
	 * announcement.
	 */
	takePendingAnnouncement(sessionId: string): string | undefined {
		const announcement = this._pendingFirstTurnAnnouncements.get(sessionId);
		if (announcement !== undefined) {
			this._pendingFirstTurnAnnouncements.delete(sessionId);
		}
		return announcement;
	}

	async persistCreationFailure(sessionUri: URI, sessionId: string, diagnostic: string | undefined): Promise<void> {
		await this._writeMetadata(sessionUri, {
			[WORKTREE_META_CREATION_FAILURE]: JSON.stringify({
				sessionId,
				diagnostic: normalizeWorktreeFailureDiagnostic(diagnostic),
			}),
		}, SessionStateMirrorFlush.Immediate);
	}

	/**
	 * Re-injects the applicable worktree notice into the first restored turn.
	 *
	 * The live path ({@link takePendingAnnouncement}) handles the very first
	 * turn while the session is fresh; this path takes over on subsequent loads
	 * (where the synthetic announcement is not part of the agent transcript).
	 */
	async applyRestoreAnnouncement(sessionUri: URI, turns: readonly Turn[]): Promise<readonly Turn[]> {
		return applySavedWorktreeAnnouncement(worktreeMetadataSource(this._sessionStateStore, this._sessionDataService), sessionUri, turns);
	}

	async retainSessionWorktree(sessionUri: URI, sessionId: string): Promise<void> {
		await this._sequencer.queue(sessionId, async () => {
			const metadata = await this._readWorktreeMetadata(sessionUri);
			const materialized = this._materializedWorktrees.get(sessionId);
			if (materialized && (!isEqual(metadata?.worktreePath, materialized.worktree) || !metadata?.repositoryRoot)) {
				throw new Error(`Cannot retain worktree '${materialized.worktree.fsPath}' without its persisted ownership metadata`);
			}
			const values: Record<string, string> = {
				[WORKTREE_META_BRANCH]: '',
				[WORKTREE_META_PATH]: '',
				[WORKTREE_META_REPOSITORY_ROOT]: '',
				[WORKTREE_META_SYMLINK_PATTERNS]: '',
				[WORKTREE_META_SYMLINK_SOURCE_ROOT]: '',
				[WORKTREE_META_CREATION_FAILURE]: '',
				[META_DIFF_BASE_BRANCH]: '',
			};
			if (metadata?.worktreePath && metadata.repositoryRoot) {
				const { worktreePath, repositoryRoot } = metadata;
				const baseBranch = await this._sessionStateStore.readBaseBranchWithoutImport(sessionUri, undefined);
				const worktrees = await readSessionAdditionalWorktrees(this._sessionStateStore, sessionUri);
				const existing = worktrees.find(worktree => isEqual(URI.parse(worktree.workingDirectory), metadata.worktreePath)
					&& isEqual(URI.parse(worktree.repositoryRoot), metadata.repositoryRoot));
				const handle = existing?.handle ?? generateUuid();
				await this._sequencer.queue(handle, async () => {
					if (!existing) {
						await this._writeDetachedRecord(handle, sessionUri, { ...metadata, worktreePath, repositoryRoot }, baseBranch);
						values[ADDITIONAL_WORKTREES_METADATA_KEY] = JSON.stringify([...worktrees, {
							handle, workingDirectory: worktreePath.toString(), repositoryRoot: repositoryRoot.toString(),
						}]);
					}
					// Register the handle and release the original ownership in the same write.
					await this._writeMetadata(sessionUri, values, SessionStateMirrorFlush.Immediate);
					try {
						await this.claimDetachedWorktree(handle);
					} catch (error) {
						this._logService.warn(`[${this._logLabel}:${handle}] Failed to finalize retained worktree ownership; reconciliation will retry: ${errorMessage(error)}`);
					}
				});
			} else {
				await this._writeMetadata(sessionUri, values, SessionStateMirrorFlush.Immediate);
			}
			this._materializedWorktrees.delete(sessionId);
			this.takePendingAnnouncement(sessionId);
			this._creationErrors.delete(sessionId);
			this._worktreeDeletionRetries.delete(sessionId);
			this.clearPending(sessionId);
		});
	}

	async prepareWorktreeHandOver(sessionUri: URI, sessionId: string): Promise<IWorktreeHandOver | undefined> {
		return this._sequencer.queue(sessionId, async () => {
			const metadata = await this._readWorktreeMetadata(sessionUri);
			const worktreePath = metadata?.worktreePath;
			const repositoryRoot = metadata?.repositoryRoot;
			if (!metadata || !worktreePath || !repositoryRoot) {
				return undefined;
			}
			const handle = generateUuid();
			const baseBranch = await this._sessionStateStore.readBaseBranchWithoutImport(sessionUri, undefined);
			const written = new DeferredPromise<void>();
			const lease = new DeferredPromise<void>();
			// Owned by the source until the move commits: an interrupted hand-over is discarded by reconciliation.
			void this._sequencer.queue(handle, async () => {
				try {
					await this._writeDetachedRecord(handle, sessionUri, { ...metadata, worktreePath, repositoryRoot }, baseBranch);
					written.complete();
				} catch (error) {
					written.error(error);
					return;
				}
				await lease.p;
			});
			await written.p;
			return { handle, workingDirectory: worktreePath.toString(), repositoryRoot: repositoryRoot.toString(), dispose: () => lease.complete() };
		});
	}

	async completeWorktreeHandOver(sessionId: string, handle: string, owner: URI): Promise<void> {
		await this.setDetachedWorktreeOwner(handle, owner);
		await this._sequencer.queue(sessionId, async () => {
			this._materializedWorktrees.delete(sessionId);
			this.takePendingAnnouncement(sessionId);
			this._creationErrors.delete(sessionId);
			this._worktreeDeletionRetries.delete(sessionId);
			this.clearPending(sessionId);
		});
	}

	async setDetachedWorktreeOwner(handle: string, owner: URI): Promise<void> {
		await this._sequencer.queue(handle, async () => {
			const ref = await this._sessionDataService.tryOpenDatabase(detachedWorktreeRecordUri(handle));
			if (!ref) {
				throw new Error(`Unknown detached worktree handle: ${handle}`);
			}
			try {
				await ref.object.setMetadataValues({
					[DETACHED_WORKTREE_OWNER]: owner.toString(),
					[DETACHED_WORKTREE_CLAIMED]: 'true',
					[DETACHED_WORKTREE_LAST_SEEN_AT]: String(Date.now()),
				});
			} finally {
				ref.dispose();
			}
		});
	}

	async recreateSharedWorktree(worktree: IRecordedWorktree): Promise<void> {
		await this._sequencer.queue(worktree.worktree.toString(), async () => {
			if (await fileExists(worktree.worktree.fsPath)) {
				return;
			}
			await this._recreateSharedWorktree(worktree);
		});
	}

	/** Recreates a shared worktree folder; the caller holds its lock. Not cached as any session's worktree. */
	private async _recreateSharedWorktree(worktree: IRecordedWorktree): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
		const key = worktree.worktree.toString();
		const result = await this._recreateWorktree(key, { branchName: worktree.branchName, worktreePath: worktree.worktree, repositoryRoot: worktree.repositoryRoot });
		this._materializedWorktrees.delete(key);
		return result;
	}

	/** Writes a detached worktree record for a session's worktree, owned by `owner` and not claimed yet. The caller holds the handle's lock. */
	private async _writeDetachedRecord(handle: string, owner: URI, metadata: IWorktreeMetadata & { readonly worktreePath: URI; readonly repositoryRoot: URI }, baseBranch: string | undefined): Promise<void> {
		const ref = this._sessionDataService.openDatabase(detachedWorktreeRecordUri(handle));
		try {
			await ref.object.setMetadataValues({
				[DETACHED_WORKTREE_OWNER]: owner.toString(),
				[DETACHED_WORKTREE_CREATED_AT]: String(Date.now()),
				[DETACHED_WORKTREE_CLAIMED]: 'false',
				[WORKTREE_META_BRANCH]: metadata.branchName,
				[WORKTREE_META_PATH]: metadata.worktreePath.toString(),
				[WORKTREE_META_REPOSITORY_ROOT]: metadata.repositoryRoot.toString(),
				...(baseBranch ? { [META_DIFF_BASE_BRANCH]: baseBranch } : {}),
				...(metadata.gitLfsPointerFiles ? { [WORKTREE_META_GIT_LFS_POINTER_FILES]: 'true' } : {}),
				...(metadata.symlinkPatterns && metadata.symlinkSourceRoot ? {
					[WORKTREE_META_SYMLINK_PATTERNS]: JSON.stringify(metadata.symlinkPatterns),
					[WORKTREE_META_SYMLINK_SOURCE_ROOT]: metadata.symlinkSourceRoot.toString(),
				} : {}),
			});
		} finally {
			ref.dispose();
		}
	}

	/** Resolves the worktree to remove before the session database is deleted. */
	async prepareSessionDeletion(sessionUri: URI, sessionId: string): Promise<ISessionWorktree | undefined> {
		return this._sequencer.queue(sessionId, async () => {
			const deletionRetry = this._worktreeDeletionRetries.get(sessionId);
			if (deletionRetry) {
				return deletionRetry;
			}
			const materializedWorktree = this._materializedWorktrees.get(sessionId);
			if (materializedWorktree) {
				return materializedWorktree;
			}
			try {
				const meta = await this._readWorktreeMetadata(sessionUri);
				return meta?.worktreePath && meta.repositoryRoot
					? { repositoryRoot: meta.repositoryRoot, worktree: meta.worktreePath }
					: undefined;
			} catch (error) {
				this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to read worktree metadata before session deletion: ${errorMessage(error)}`);
				throw error;
			}
		});
	}

	async canAutomaticallyDeleteArchivedSession(sessionUri: URI): Promise<boolean> {
		let meta: IWorktreeMetadata | undefined;
		try {
			meta = await this._readWorktreeMetadata(sessionUri);
		} catch (error) {
			this._logService.warn(`[${this._logLabel}:${AgentSession.id(sessionUri)}] Failed to read worktree metadata before automatic session deletion: ${errorMessage(error)}`);
			return false;
		}
		if (!meta?.worktreePath) {
			return true;
		}
		try {
			await fs.access(meta.worktreePath.fsPath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return true;
			}
			this._logService.warn(`[${this._logLabel}:${AgentSession.id(sessionUri)}] Failed to inspect worktree before automatic session deletion: ${errorMessage(error)}`);
			return false;
		}
		// The folder is removed later, and only while synced, so its branch must be recreatable and synced now.
		if (!meta.repositoryRoot || !await this._gitService.branchExists(meta.repositoryRoot, meta.branchName).catch(() => false)) {
			return false;
		}
		return this._isBranchUpToDateWithRemote(meta.worktreePath, meta.branchName, AgentSession.id(sessionUri));
	}

	async isWorktreeCleanupNeeded(sessionUri: URI): Promise<boolean> {
		let meta: IWorktreeMetadata | undefined;
		try {
			meta = await this._readWorktreeMetadata(sessionUri);
		} catch (error) {
			this._logService.warn(`[${this._logLabel}:${AgentSession.id(sessionUri)}] Failed to read worktree metadata before automatic cleanup: ${errorMessage(error)}`);
			return true;
		}
		if (!meta?.worktreePath || !meta.repositoryRoot) {
			return false;
		}
		try {
			await fs.access(meta.worktreePath.fsPath);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return false;
			}
			this._logService.warn(`[${this._logLabel}:${AgentSession.id(sessionUri)}] Failed to inspect worktree before automatic cleanup: ${errorMessage(error)}`);
			return true;
		}
	}

	/** Force-removes the resolved worktree after the user confirms session deletion. */
	async removeSessionWorktree(sessionId: string, worktree: ISessionWorktree | undefined): Promise<void> {
		return this._sequencer.queue(sessionId, () => this._removeSessionWorktree(sessionId, worktree));
	}

	async discardSessionWorktree(sessionUri: URI, sessionId: string, worktree: ISessionWorktree | undefined, options?: { readonly preserveWorkingDirectory: boolean }): Promise<void> {
		await this.removeSessionWorktree(sessionId, worktree);
		const keys = [
			WORKTREE_META_BRANCH,
			WORKTREE_META_MANAGED_CLEANUP,
			WORKTREE_META_PATH,
			WORKTREE_META_REPOSITORY_ROOT,
			WORKTREE_META_SYMLINK_PATTERNS,
			WORKTREE_META_SYMLINK_SOURCE_ROOT,
			WORKTREE_META_CREATION_FAILURE,
			...(options?.preserveWorkingDirectory ? [] : [LEGACY_WORKTREE_META_WORKING_DIRECTORY]),
			META_DIFF_BASE_BRANCH,
		];
		await this._writeMetadata(sessionUri, Object.fromEntries(keys.map(key => [key, null])), SessionStateMirrorFlush.Immediate);
	}

	private async _removeSessionWorktree(sessionId: string, worktree: ISessionWorktree | undefined): Promise<void> {
		this._creationErrors.delete(sessionId);
		this.clearPending(sessionId);
		if (!worktree) {
			return;
		}
		try {
			await this._gitService.removeWorktree(worktree.repositoryRoot, worktree.worktree, { force: true });
			this._materializedWorktrees.delete(sessionId);
			this._worktreeDeletionRetries.delete(sessionId);
		} catch (error) {
			this._worktreeDeletionRetries.set(sessionId, worktree);
			this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to remove worktree '${worktree.worktree.fsPath}': ${errorMessage(error)}`);
			throw error;
		}
	}

	runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
		return this._sequencer.queue(key, task);
	}

	forgetSession(sessionId: string): void {
		this._creationErrors.delete(sessionId);
		this.clearPending(sessionId);
	}

	async readSessionWorktreeForRemoval(sessionUri: URI, options?: IReadWorktreeForRemovalOptions): Promise<IRecordedWorktree | undefined> {
		const values = await this._sessionStateStore.readWithoutImport(sessionUri, [WORKTREE_META_BRANCH, WORKTREE_META_PATH, WORKTREE_META_REPOSITORY_ROOT, LEGACY_WORKTREE_META_WORKING_DIRECTORY, WORKTREE_META_MANAGED_CLEANUP]);
		const recorded = recordedWorktree(values.get(WORKTREE_META_BRANCH), values.get(WORKTREE_META_PATH) ?? values.get(LEGACY_WORKTREE_META_WORKING_DIRECTORY), values.get(WORKTREE_META_REPOSITORY_ROOT));
		return (recorded && values.get(WORKTREE_META_MANAGED_CLEANUP) === 'true' ? { ...recorded, managedCleanup: true } : recorded)
			?? (options?.includeUnpersisted ? this._knownWorktree(AgentSession.id(sessionUri)) : undefined);
	}

	async readDetachedWorktreeForRemoval(handle: string, options?: IReadWorktreeForRemovalOptions): Promise<IRecordedWorktree | undefined> {
		const metadata = await readPersistedWorktreeMetadata(worktreeMetadataSource(this._sessionStateStore, this._sessionDataService), detachedWorktreeRecordUri(handle), this._logService);
		return (metadata && recordedWorktree(metadata.branchName, metadata.worktreePath?.toString(), metadata.repositoryRoot?.toString()))
			?? (options?.includeUnpersisted ? this._knownWorktree(handle) : undefined);
	}

	/** A worktree this process created or failed to remove, for when its metadata was never persisted. */
	private _knownWorktree(key: string): IRecordedWorktree | undefined {
		const worktree = this._materializedWorktrees.get(key) ?? this._worktreeDeletionRetries.get(key);
		return worktree && { worktree: worktree.worktree, repositoryRoot: worktree.repositoryRoot, branchName: this._materializedWorktrees.get(key)?.branchName ?? '' };
	}

	async removeRecordedWorktree(key: string, recorded: IRecordedWorktree, mode: WorktreeRemovalMode, canRemove?: () => Promise<boolean>, discardChanges = false): Promise<WorktreeRemovalOutcome> {
		const { worktree, branchName } = recorded;
		if (discardChanges) {
			if (canRemove && !await canRemove()) {
				return 'inUse';
			}
			await this._gitService.removeWorktree(recorded.repositoryRoot, worktree, { force: true, discardChanges: true });
			this._forgetRemovedWorktree(key);
			return 'removed';
		}
		if (!await fileExists(worktree.fsPath)) {
			// Prune its registration, so the branch is free and unarchive can recreate the folder.
			if (await fileExists(recorded.repositoryRoot.fsPath)) {
				await this._gitService.removeWorktree(recorded.repositoryRoot, worktree, { force: true });
			}
			this._forgetRemovedWorktree(key);
			return 'removed';
		}
		const repositoryRoot = await this._resolvePrimaryWorktreeRoot(worktree, recorded.repositoryRoot);
		if (!await this._gitService.isWorktreeRegistered(repositoryRoot, worktree)) {
			// A previous removal released the checkout. Do not run status/commit in residue:
			// Git could discover a containing repository instead of the original worktree.
			if (canRemove && !await canRemove()) {
				return 'inUse';
			}
			await this._gitService.removeWorktree(repositoryRoot, worktree, { force: true });
			this._forgetRemovedWorktree(key);
			return 'removed';
		}
		if (mode === 'delete') {
			// A deleted owner cannot recreate it: force-remove after the Git service preserves dirty work.
			this._creationErrors.delete(key);
			this.clearPending(key);
		} else {
			if (!await fileExists(URI.joinPath(worktree, '.git').fsPath)) {
				throw new Error(`Cannot preserve registered worktree '${worktree.fsPath}': its .git file is missing`);
			}
			// Without the branch the folder could not be recreated on unarchive, so leave it intact.
			if (!await this._gitService.branchExists(repositoryRoot, branchName).catch(() => false)) {
				this._logService.info(`[${this._logLabel}:${key}] Skipping worktree cleanup: branch '${branchName}' is missing`);
				return 'skipped';
			}
			if (mode === 'commit') {
				if (await this._gitService.hasUncommittedChanges(worktree).catch(() => true)) {
					if (canRemove && !await canRemove()) {
						return 'inUse';
					}
					// This commit only preserves work, so it must not prompt for a signing passphrase in the background.
					await this._gitService.commit(worktree, localize('worktreeIsolation.commitMessage', "Saving uncommitted changes before archiving session"), { all: true, noVerify: true, signCommit: false });
				}
			} else if (!await this._isBranchUpToDateWithRemote(worktree, branchName, key)) {
				return 'skipped';
			}
		}
		if (canRemove && !await canRemove()) {
			this._logService.info(`[${this._logLabel}:${key}] Keeping worktree '${worktree.fsPath}': it came into use`);
			return 'inUse';
		}
		await this._gitService.removeWorktree(repositoryRoot, worktree, mode === 'synced' ? undefined : { force: true });
		this._logService.info(`[${this._logLabel}:${key}] Removed worktree '${worktree.fsPath}'`);
		this._forgetRemovedWorktree(key);
		return 'removed';
	}

	private _forgetRemovedWorktree(key: string): void {
		this._materializedWorktrees.delete(key);
		this._worktreeDeletionRetries.delete(key);
	}

	private async _isBranchUpToDateWithRemote(worktreePath: URI, branchName: string, sessionId: string): Promise<boolean> {
		const gitState = await this._gitService.getSessionGitState(worktreePath).catch(() => undefined);
		if (!gitState) {
			this._logService.info(`[${this._logLabel}:${sessionId}] Skipping worktree cleanup: unable to determine git state for branch '${branchName}'`);
			return false;
		}
		if (!gitState.upstreamBranchName) {
			this._logService.info(`[${this._logLabel}:${sessionId}] Skipping worktree cleanup: branch '${branchName}' has no upstream tracking branch`);
			return false;
		}
		if (gitState.outgoingChanges === undefined || gitState.uncommittedChanges === undefined) {
			this._logService.info(`[${this._logLabel}:${sessionId}] Skipping worktree cleanup: sync state is incomplete for branch '${branchName}'`);
			return false;
		}
		if (gitState.outgoingChanges !== 0 || gitState.uncommittedChanges !== 0) {
			this._logService.info(`[${this._logLabel}:${sessionId}] Skipping worktree cleanup: branch '${branchName}' is not synced with its remote (outgoing=${gitState.outgoingChanges}, uncommitted=${gitState.uncommittedChanges})`);
			return false;
		}
		return true;
	}

	/**
	 * On unarchive, recreates a previously cleaned-up worktree against its
	 * preserved branch. No-op when the directory still exists or the branch is
	 * missing.
	 */
	async recreateWorktreeOnUnarchive(sessionUri: URI, sessionId: string): Promise<void> {
		return this._sequencer.queue(sessionId, () => this._recreateWorktreeOnUnarchive(sessionUri, sessionId));
	}

	private async _recreateWorktreeOnUnarchive(sessionUri: URI, sessionId: string): Promise<void> {
		const meta = await this._readWorktreeMetadata(sessionUri).catch(() => undefined);
		if (!meta?.worktreePath || !meta.repositoryRoot) {
			return;
		}
		const { worktreePath, repositoryRoot } = meta;
		// Also under the folder's lock (inside the owner's, as removals and resume take them): a co-owner's removal of a
		// shared worktree holds only that lock, and may still be removing a folder that exists now (Block 5).
		await this._sequencer.queue(worktreePath.toString(), async () => {
			// Skip if the worktree directory already exists — nothing to do.
			try {
				await fs.access(worktreePath.fsPath);
				return;
			} catch {
				// expected when the worktree was cleaned up on archive
			}

			await this._recreateWorktree(sessionId, {
				branchName: meta.branchName,
				worktreePath,
				repositoryRoot,
				symlinkPatterns: meta.symlinkPatterns,
				symlinkSourceRoot: meta.symlinkSourceRoot,
			}, sessionUri);
		});
	}

	/** Re-adds a worktree for its branch; `metadataResource`, when given, records whether the new checkout has Git LFS pointer files. */
	private async _recreateWorktree(sessionId: string, meta: { readonly branchName: string; readonly worktreePath: URI; readonly repositoryRoot: URI; readonly symlinkPatterns?: readonly string[]; readonly symlinkSourceRoot?: URI }, metadataResource?: URI): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
		const { branchName, worktreePath, repositoryRoot, symlinkPatterns, symlinkSourceRoot } = meta;
		const branchPresent = await this._gitService.branchExists(repositoryRoot, branchName).catch(() => false);
		if (!branchPresent) {
			const reason = localize('worktreeRecreateBranchMissing', "the branch '{0}' no longer exists", branchName);
			this._logService.info(`[${this._logLabel}:${sessionId}] Cannot recreate worktree: branch '${branchName}' is missing`);
			return { ok: false, reason };
		}
		try {
			await fs.mkdir(URI.joinPath(worktreePath, '..').fsPath, { recursive: true });
			const { gitLfsPointerFiles } = await this._gitService.addExistingWorktree(repositoryRoot, worktreePath, branchName);
			if (metadataResource) {
				try {
					await this._writeMetadata(metadataResource, { [WORKTREE_META_GIT_LFS_POINTER_FILES]: gitLfsPointerFiles ? 'true' : null }, SessionStateMirrorFlush.Immediate);
				} catch (error) {
					this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to persist Git LFS state of recreated worktree '${worktreePath.fsPath}': ${errorMessage(error)}`);
				}
			}
			if (symlinkSourceRoot && symlinkPatterns?.length) {
				try {
					await this._gitService.symlinkWorktreeFolders(symlinkSourceRoot, worktreePath, symlinkPatterns, sessionId);
				} catch (error) {
					this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to restore worktree folder symlinks in '${worktreePath.fsPath}': ${errorMessage(error)}`);
				}
			}
			this._materializedWorktrees.set(sessionId, { repositoryRoot, worktree: worktreePath, branchName });
			this._logService.info(`[${this._logLabel}:${sessionId}] Recreated worktree '${worktreePath.fsPath}'`);
			return { ok: true };
		} catch (error) {
			const reason = errorMessage(error);
			this._logService.warn(`[${this._logLabel}:${sessionId}] Failed to recreate worktree '${worktreePath.fsPath}': ${reason}`);
			return { ok: false, reason };
		}
	}

	/** Reads the persisted worktree metadata for a session, if any. */
	async readWorktreeMetadata(sessionUri: URI): Promise<IWorktreeMetadata | undefined> {
		return this._readWorktreeMetadata(sessionUri);
	}

	/**
	 * Bridges worktree metadata for a legacy session adopted in place, whose
	 * working directory is a pre-existing git worktree the agent host did not
	 * create. When `workingDirectory` is a linked worktree (its checkout root
	 * differs from the repository's primary worktree root), persists the worktree
	 * branch / path / repository-root (and diff base branch) so the adopted
	 * session groups under its repository and computes diffs against the right
	 * base — parity with natively worktree-isolated sessions. Deliberately does
	 * NOT register the worktree as host-created, so disposing the session never
	 * deletes the user-owned worktree. Returns `true` when metadata was recorded.
	 */
	async adoptExistingWorktreeMetadata(sessionUri: URI, workingDirectory: URI): Promise<boolean> {
		const linkedWorktree = await this._resolveLinkedWorktree(workingDirectory);
		if (!linkedWorktree) {
			return false;
		}
		const { worktreeRoot, primaryRoot, baseBranch } = linkedWorktree;
		const branchName = await this._gitService.getCurrentBranch(worktreeRoot).catch(() => undefined) ?? 'HEAD';
		await this._writeWorktreeMetadata(sessionUri, { branchName, baseBranch, worktreePath: worktreeRoot, repositoryRoot: primaryRoot });
		return true;
	}

	/**
	 * Records worktree identity supplied by a predecessor for an adopted session, so
	 * resume treats it exactly like a native worktree session. Values come from the
	 * predecessor's own record rather than probing the directory, which is what
	 * {@link adoptExistingWorktreeMetadata} requires. Used both when the checkout is
	 * gone (resume recreates it) and when it still exists but the predecessor recorded
	 * a base branch that could not otherwise be recovered without a remote (#333642).
	 */
	async recordAdoptedWorktreeMetadata(sessionUri: URI, metadata: { readonly branchName: string; readonly baseBranch: string | undefined; readonly worktreePath: URI; readonly repositoryRoot: URI; readonly managedCleanup?: boolean }): Promise<void> {
		this._logService.info(`[${this._logLabel}:${AgentSession.id(sessionUri)}] Recorded adopted worktree metadata: worktree='${metadata.worktreePath.fsPath}' branch='${metadata.branchName}' base='${metadata.baseBranch ?? '(none)'}' repo='${metadata.repositoryRoot.fsPath}'`);
		await this._writeWorktreeMetadata(sessionUri, metadata);
	}

	/**
	 * Records repository identity for an externally-owned linked worktree without taking ownership of its lifecycle.
	 */
	async recordExternalWorktreeProject(sessionUri: URI, workingDirectory: URI): Promise<IAgentSessionProjectInfo | undefined> {
		const resolved = await this.resolveExternalWorktreeProject(workingDirectory);
		if (!resolved) {
			return undefined;
		}
		await this._writeMetadata(sessionUri, resolved.metadata, SessionStateMirrorFlush.Immediate);
		return resolved.project;
	}

	async resolveExternalWorktreeProject(workingDirectory: URI): Promise<IResolvedExternalWorktreeProject | undefined> {
		const linkedWorktree = await this._resolveLinkedWorktree(workingDirectory);
		if (!linkedWorktree) {
			return undefined;
		}
		const { primaryRoot, baseBranch } = linkedWorktree;
		return {
			project: projectFromRepositoryRoot(primaryRoot),
			metadata: {
				[WORKTREE_META_REPOSITORY_ROOT]: primaryRoot.toString(),
				...(baseBranch ? { [META_DIFF_BASE_BRANCH]: baseBranch } : undefined),
			},
		};
	}

	private async _resolveLinkedWorktree(workingDirectory: URI): Promise<{ worktreeRoot: URI; primaryRoot: URI; baseBranch: string | undefined } | undefined> {
		const worktreeRoot = await this._gitService.getRepositoryRoot(workingDirectory).catch(() => undefined);
		if (!worktreeRoot) {
			return undefined;
		}
		const primaryRoot = await tryResolvePrimaryWorktreeRoot(this._gitService, worktreeRoot).catch(() => undefined);
		if (!primaryRoot || isEqual(primaryRoot, worktreeRoot)) {
			return undefined;
		}
		// The base is the default branch's upstream when it has one, like the base a new worktree records.
		const baseBranch = await resolveDefaultBaseBranchRef(this._gitService, primaryRoot, undefined).catch(() => undefined);
		return { worktreeRoot, primaryRoot, baseBranch };
	}

	/**
	 * Resolves the repository "project" for a worktree-isolated session from its
	 * persisted worktree metadata. Worktree sessions run out of a
	 * `<repo>.worktrees/<name>` directory, but in the sessions UI they must group
	 * under the *repository* (e.g. `vscode`) — not the worktree folder — exactly
	 * like Copilot. Returns the repository root as the project so agents can merge
	 * it into the `project` field of the `IAgentSessionMetadata` reported from
	 * `listSessions` / `getSessionMetadata`; without it a list refresh clears the
	 * transient project set by the materialize event and the workspace reverts to
	 * the worktree directory name. Returns `undefined` for sessions that were never
	 * worktree-isolated, leaving the caller's own folder-based project untouched.
	 */
	async resolveWorktreeProject(sessionUri: URI): Promise<IAgentSessionProjectInfo | undefined> {
		const meta = await this._readWorktreeMetadata(sessionUri).catch(() => undefined);
		return meta?.repositoryRoot ? projectFromRepositoryRoot(meta.repositoryRoot) : undefined;
	}

	private async _resolvePrimaryWorktreeRoot(checkoutRoot: URI, fallbackRoot: URI): Promise<URI> {
		try {
			return await tryResolvePrimaryWorktreeRoot(this._gitService, checkoutRoot) ?? fallbackRoot;
		} catch (error) {
			this._logService.warn(`[${this._logLabel}] Failed to resolve primary worktree for '${checkoutRoot.fsPath}': ${errorMessage(error)}`);
			return fallbackRoot;
		}
	}

	/**
	 * Synchronous companion to {@link resolveWorktreeProject} for the
	 * materialize-event path: the repository project for a worktree this agent
	 * created in the current process, or `undefined` when the session has none.
	 * Lets an agent supply the materialize event's `project` without an async
	 * metadata read so a fresh worktree groups under the repository the moment it
	 * materializes.
	 */
	sessionWorktreeInfo(sessionId: string): IAgentHostSessionWorktreeInfo | undefined {
		const worktree = this._materializedWorktrees.get(sessionId);
		return worktree ? {
			project: projectFromRepositoryRoot(worktree.repositoryRoot),
			workingDirectory: worktree.worktree,
			branchName: worktree.branchName,
		} : undefined;
	}

	private _getGitInfo(workingDirectory: URI, resolveDefaultBranch: boolean): Promise<IIsolationGitInfo | undefined> {
		const key = JSON.stringify([workingDirectory.toString(), resolveDefaultBranch]);
		const pending = this._pendingGitInfo.get(key);
		if (pending) {
			return pending;
		}

		// Overlapping callers share one best-effort read, including changes made
		// while it is in flight. Once settled, the next caller reads Git afresh.
		const request = this._readGitInfo(workingDirectory, resolveDefaultBranch)
			.finally(() => this._pendingGitInfo.delete(key));
		this._pendingGitInfo.set(key, request);

		return request;
	}

	private async _readGitInfo(workingDirectory: URI, resolveDefaultBranch: boolean): Promise<IIsolationGitInfo | undefined> {
		try {
			const repositoryRoot = await this._gitService.getRepositoryRoot(workingDirectory, { refreshIfNone: true });
			if (!repositoryRoot) {
				return undefined;
			}

			const [headRef, defaultBranch] = await Promise.all([
				this._gitService.getHEAD(repositoryRoot, { nameOnly: !resolveDefaultBranch }),
				resolveDefaultBranch ? this._gitService.getDefaultBranch2(repositoryRoot) : undefined,
			]);

			if (!headRef) {
				// Unborn branches use a working-tree snapshot when creating the isolated worktree.
				const headName = await this._gitService.getCurrentBranch(repositoryRoot);
				return headName ? { headName, defaultBranch: undefined } : undefined;
			}

			return { headName: headRef.name, defaultBranch };
		} catch (error) {
			if (isDisallowedUncHostError(error)) {
				this._logService.warn(`[${this._logLabel}] Skipping git info for disallowed UNC host at '${workingDirectory.fsPath}': ${errorMessage(error)}`);
				return undefined;
			}
			throw error;
		}
	}

	/**
	 * Writes worktree metadata: a session's is session state, written through its store; a detached worktree
	 * record keeps its own database, written directly as on main (it is never a session).
	 */
	private async _writeMetadata(resource: URI, values: Readonly<Record<string, string | null>>, flush: SessionStateMirrorFlush): Promise<void> {
		if (resource.scheme !== DETACHED_WORKTREE_OWNER_SCHEME) {
			await this._sessionStateStore.writeMetadata(resource, resource, values, flush);
			return;
		}
		const ref = this._sessionDataService.openDatabase(resource);
		try {
			const set = Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== null));
			const remove = Object.entries(values).filter(([, value]) => value === null).map(([key]) => key);
			if (Object.keys(set).length) {
				await ref.object.setMetadataValues(set);
			}
			if (remove.length) {
				await ref.object.deleteMetadata(remove);
			}
		} finally {
			ref.dispose();
		}
	}

	private async _writeWorktreeMetadata(
		sessionUri: URI,
		metadata: { branchName: string; baseBranch: string | undefined; worktreePath: URI; repositoryRoot: URI; managedCleanup?: boolean; gitLfsPointerFiles?: boolean },
		symlinkSetup?: { readonly sourceRoot: URI; readonly patterns: readonly string[] },
	): Promise<void> {
		const values: Record<string, string | null> = {
			[WORKTREE_META_BRANCH]: metadata.branchName,
			[WORKTREE_META_PATH]: metadata.worktreePath.toString(),
			[WORKTREE_META_REPOSITORY_ROOT]: metadata.repositoryRoot.toString(),
			[WORKTREE_META_GIT_LFS_POINTER_FILES]: metadata.gitLfsPointerFiles ? 'true' : null,
			...(metadata.managedCleanup ? { [WORKTREE_META_MANAGED_CLEANUP]: 'true' } : {}),
		};
		if (metadata.baseBranch) {
			values[META_DIFF_BASE_BRANCH] = metadata.baseBranch;
		}
		if (symlinkSetup) {
			if (symlinkSetup.patterns.length > 0) {
				values[WORKTREE_META_SYMLINK_PATTERNS] = JSON.stringify(symlinkSetup.patterns);
				values[WORKTREE_META_SYMLINK_SOURCE_ROOT] = symlinkSetup.sourceRoot.toString();
			} else {
				values[WORKTREE_META_SYMLINK_PATTERNS] = null;
				values[WORKTREE_META_SYMLINK_SOURCE_ROOT] = null;
			}
		}
		await this._writeMetadata(sessionUri, values, SessionStateMirrorFlush.Immediate);
	}

	/**
	 * Reads persisted worktree metadata, canonicalizing, repairing, and persisting the repository root when needed.
	 * It probes an existing worktree when available and otherwise falls back to the persisted root for archived sessions.
	 * The repair is only reachable when {@link WORKTREE_META_BRANCH} is present, so a root
	 * persisted without its branch will never heal.
	 */
	private _readWorktreeMetadata(sessionUri: URI): Promise<IWorktreeMetadata | undefined> {
		return this._readWorktreeMetadataFrom(sessionUri, repositoryRoot => this._writeMetadata(sessionUri, { [WORKTREE_META_REPOSITORY_ROOT]: repositoryRoot }, SessionStateMirrorFlush.Immediate));
	}

	/** Detached worktree records keep their own database and are not session state. */
	private _readDetachedWorktreeMetadata(record: URI): Promise<IWorktreeMetadata | undefined> {
		return this._readWorktreeMetadataFrom(record, async repositoryRoot => {
			const ref = this._sessionDataService.openDatabase(record);
			try {
				await ref.object.setMetadata(WORKTREE_META_REPOSITORY_ROOT, repositoryRoot);
			} finally {
				ref.dispose();
			}
		});
	}

	private async _readWorktreeMetadataFrom(sessionUri: URI, persistRepositoryRoot: (repositoryRoot: string) => Promise<void>): Promise<IWorktreeMetadata | undefined> {
		const opened = await worktreeMetadataSource(this._sessionStateStore, this._sessionDataService)(sessionUri);
		if (!opened) {
			return undefined;
		}
		try {
			const metadata = await readWorktreeMetadataValues(opened.reader, sessionUri, this._logService);
			if (!metadata) {
				return undefined;
			}
			const { worktreePath } = metadata;
			let repositoryRoot = metadata.repositoryRoot ?? (worktreePath ? deriveRepositoryRootFromWorktree(worktreePath) : undefined);
			if (repositoryRoot) {
				const checkoutRoot = worktreePath && await fileExists(worktreePath.fsPath) ? worktreePath : repositoryRoot;
				const primaryRoot = await this._resolvePrimaryWorktreeRoot(checkoutRoot, repositoryRoot);
				if (primaryRoot.toString() !== repositoryRoot.toString()) {
					repositoryRoot = primaryRoot;
					try {
						await persistRepositoryRoot(primaryRoot.toString());
					} catch (error) {
						this._logService.warn(`[${this._logLabel}] Failed to normalize worktree repository metadata for '${sessionUri.toString()}': ${errorMessage(error)}`);
					}
				}
			}
			return { ...metadata, repositoryRoot };
		} finally {
			opened.dispose();
		}
	}


	private async _isSessionArchived(sessionUri: URI): Promise<boolean> {
		const values = await this._sessionStateStore.readWithoutImport(sessionUri, [AH_META_IS_ARCHIVED_DB_KEY, AH_META_IS_DONE_DB_KEY]);
		const isArchived = values.get(AH_META_IS_ARCHIVED_DB_KEY);
		return isArchived !== undefined ? isArchived === 'true' : values.get(AH_META_IS_DONE_DB_KEY) === 'true';
	}
}

export class NullAgentHostWorktreeIsolation implements IAgentHostWorktreeIsolation {
	declare readonly _serviceBrand: undefined;
	readonly supported: boolean = false;
	readonly onDidChangeWorkingDirectoryPending = Event.None;

	isWorkingDirectoryPending(_sessionId: string): boolean { return false; }
	notePending(_sessionId: string): void { }
	clearPending(_sessionId: string): void { }
	getResolvedWorktree(_sessionId: string): URI | undefined { return undefined; }
	getCreationError(_sessionId: string): Error | undefined { return undefined; }
	async resolveOnFirstSend(_request: IResolveWorkingDirectoryRequest): Promise<URI | undefined> { return undefined; }
	async resolveForWorkspaceConversion(_request: IResolveWorkingDirectoryRequest): Promise<URI | undefined> { return undefined; }
	async createDetachedWorktree(_request: Omit<IResolveWorkingDirectoryRequest, 'sessionUri' | 'sessionId'>): Promise<{ handle: string; worktree: URI }> { throw new Error('Worktree isolation is not supported.'); }
	async claimDetachedWorktree(_handle: string): Promise<void> { }
	async getDetachedWorktreePaths(): Promise<readonly URI[]> { return []; }
	async markDetachedWorktreeArchived(_handle: string, _archived: boolean): Promise<boolean> { return false; }
	async recreateDetachedWorktreeOnUnarchive(_handle: string): Promise<void> { }
	async canAutomaticallyDeleteDetachedWorktree(_handle: string): Promise<boolean> { return true; }
	async deleteDetachedWorktreeRecord(_handle: string): Promise<void> { }
	async reconcileDetachedWorktrees(_scope: string, _activeHandles: readonly string[], _canRemove?: DetachedWorktreeRemovalGuard): Promise<void> { }
	async cleanupUnclaimedDetachedWorktrees(_canRemove?: DetachedWorktreeRemovalGuard): Promise<void> { }
	async resolveIsolationConfig(_request: IResolveIsolationConfigRequest): Promise<IIsolationConfigContribution | undefined> { return undefined; }
	async branchCompletions(_workingDirectory: URI | undefined): Promise<{ items: { value: string; label: string }[] }> { return { items: [] }; }
	async resolveWorkingDirectoryForResume(_sessionUri: URI, _sessionId: string, workingDirectory: URI): Promise<URI> { return workingDirectory; }
	takePendingAnnouncement(_sessionId: string): string | undefined { return undefined; }
	async persistCreationFailure(_sessionUri: URI, _sessionId: string, _diagnostic: string | undefined): Promise<void> { }
	async applyRestoreAnnouncement(_sessionUri: URI, turns: readonly Turn[]): Promise<readonly Turn[]> { return turns; }
	async prepareSessionDeletion(_sessionUri: URI, _sessionId: string): Promise<ISessionWorktree | undefined> { return undefined; }
	async retainSessionWorktree(_sessionUri: URI, _sessionId: string): Promise<void> { }
	async canAutomaticallyDeleteArchivedSession(_sessionUri: URI): Promise<boolean> { return true; }
	async isWorktreeCleanupNeeded(_sessionUri: URI): Promise<boolean> { return false; }
	async removeSessionWorktree(_sessionId: string, _worktree: ISessionWorktree | undefined): Promise<void> { }
	async discardSessionWorktree(_sessionUri: URI, _sessionId: string, _worktree: ISessionWorktree | undefined): Promise<void> { }
	async recreateWorktreeOnUnarchive(_sessionUri: URI, _sessionId: string): Promise<void> { }
	runExclusive<T>(_key: string, task: () => Promise<T>): Promise<T> { return task(); }
	forgetSession(_sessionId: string): void { }
	async readSessionWorktreeForRemoval(_sessionUri: URI, _options?: IReadWorktreeForRemovalOptions): Promise<IRecordedWorktree | undefined> { return undefined; }
	async readDetachedWorktreeForRemoval(_handle: string, _options?: IReadWorktreeForRemovalOptions): Promise<IRecordedWorktree | undefined> { return undefined; }
	async removeRecordedWorktree(_key: string, _worktree: IRecordedWorktree, _mode: WorktreeRemovalMode, _canRemove?: () => Promise<boolean>): Promise<WorktreeRemovalOutcome> { return 'removed'; }
	async readWorktreeMetadata(_sessionUri: URI): Promise<IWorktreeMetadata | undefined> { return undefined; }
	async prepareWorktreeHandOver(_sessionUri: URI, _sessionId: string): Promise<IWorktreeHandOver | undefined> { return undefined; }
	async completeWorktreeHandOver(_sessionId: string, _handle: string, _owner: URI): Promise<void> { }
	async setDetachedWorktreeOwner(_handle: string, _owner: URI): Promise<void> { }
	async recreateSharedWorktree(_worktree: IRecordedWorktree): Promise<void> { }
	async adoptExistingWorktreeMetadata(_sessionUri: URI, _workingDirectory: URI): Promise<boolean> { return false; }
	async recordAdoptedWorktreeMetadata(_sessionUri: URI, _metadata: { readonly branchName: string; readonly baseBranch: string | undefined; readonly worktreePath: URI; readonly repositoryRoot: URI }): Promise<void> { }
	async resolveExternalWorktreeProject(_workingDirectory: URI): Promise<IResolvedExternalWorktreeProject | undefined> { return undefined; }
	async recordExternalWorktreeProject(_sessionUri: URI, _workingDirectory: URI): Promise<IAgentSessionProjectInfo | undefined> { return undefined; }
	async resolveWorktreeProject(_sessionUri: URI): Promise<IAgentSessionProjectInfo | undefined> { return undefined; }
	sessionWorktreeInfo(_sessionId: string): IAgentHostSessionWorktreeInfo | undefined { return undefined; }
	async findPullRequestClones(_chatFolders: readonly URI[], _otherFolders: readonly URI[], _pullRequest: IPullRequestRepository): Promise<IPullRequestClones> { return { clones: [], chatClone: undefined }; }
	async canCheckOutPullRequestInPlace(_clone: IPullRequestClone, _pullRequestNumber: number): Promise<boolean> { return false; }
	async checkOutPullRequestInPlace(_clone: IPullRequestClone, _pullRequest: IResolvedPullRequest): Promise<IPullRequestInPlaceCheckout> { throw new Error('Worktree isolation is not supported.'); }
}

/**
 * Derives the repository {@link IAgentSessionProjectInfo} from a repository
 * root URI. The display name is the repo directory's basename (falling back to
 * the URI string for pathological roots), matching how Copilot names the
 * project via `resolveGitProject`.
 */
function projectFromRepositoryRoot(repositoryRoot: URI): IAgentSessionProjectInfo {
	return { uri: repositoryRoot, displayName: basename(repositoryRoot.fsPath) || repositoryRoot.toString() };
}

function recordedWorktree(branchName: string | undefined, worktreePath: string | undefined, repositoryRoot: string | undefined): IRecordedWorktree | undefined {
	if (!branchName || !worktreePath) {
		return undefined;
	}
	const worktree = URI.parse(worktreePath);
	const root = repositoryRoot ? URI.parse(repositoryRoot) : deriveRepositoryRootFromWorktree(worktree);
	return root ? { worktree, repositoryRoot: root, branchName } : undefined;
}

function deriveRepositoryRootFromWorktree(worktree: URI): URI | undefined {
	return worktree.scheme === Schemas.file ? getRepositoryRootFromWorktree(worktree) : undefined;
}

/**
 * Builds the repository {@link IAgentSessionProjectInfo} from a persisted
 * {@link WORKTREE_META_REPOSITORY_ROOT} value (a URI string), or `undefined`
 * when absent. Lets the host merge the repository project into a session's
 * catalog entry directly from a metadata batch it already read, without a
 * second database open.
 */
export function worktreeProjectFromRepositoryRoot(repositoryRootRaw: string | undefined): IAgentSessionProjectInfo | undefined {
	return repositoryRootRaw ? projectFromRepositoryRoot(URI.parse(repositoryRootRaw)) : undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Formats a commit age like the Git extension's branch picker, which counts
 * completed units (6.7 days is "6 days ago") rather than rounding to the nearest.
 */
export function formatCommitAge(timestamp: number): string {
	const now = Date.now();
	const elapsedSeconds = Math.round((now - timestamp) / 1000);
	const minute = 60, hour = minute * 60, day = hour * 24, week = day * 7, month = day * 30, year = day * 365;
	const unit = elapsedSeconds < minute ? 1
		: elapsedSeconds < hour ? minute
			: elapsedSeconds < day ? hour
				: elapsedSeconds < week ? day
					: elapsedSeconds < month ? week
						: elapsedSeconds < year ? month
							: year;
	return fromNow(now - Math.floor(elapsedSeconds / unit) * unit * 1000, true, true);
}

function isDisallowedUncHostError(error: unknown): boolean {
	if ((error as NodeJS.ErrnoException | undefined)?.code === 'ERR_UNC_HOST_NOT_ALLOWED') {
		return true;
	}
	const message = errorMessage(error);
	return message.includes('ERR_UNC_HOST_NOT_ALLOWED')
		|| (message.includes('UNC host') && (message.includes('access is not allowed') || message.includes('security.allowedUNCHosts')));
}

function readStringArray(value: unknown): readonly string[] | undefined {
	return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : undefined;
}

function getSessionWorktreeSuffix(sessionId: string): string {
	return sessionId.replace(/[^0-9a-z]/gi, '').slice(0, 8).toLowerCase() || 'session';
}

const SCP_REMOTE_PATTERN = /^(?:[^@\s]+@)?(?<host>[^:/\s]+):(?<owner>[^/\s]+)\/(?<repo>[^/\s]+?)(?:\.git)?\/?$/;
const URL_REMOTE_PATH_PATTERN = /^\/(?<owner>[^/\s]+)\/(?<repo>[^/\s]+?)(?:\.git)?\/?$/;

/** Finds the fetch remote of `host/owner/repo`, preferring `origin` when several match. */
export function findRemoteForRepository(remotes: readonly IGitRemote[], webHost: string, owner: string, repo: string): IGitRemote | undefined {
	const matches = remotes.filter(remote => {
		const repository = parseRemoteRepository(remote.url);
		return repository?.host === webHost.toLowerCase()
			&& repository.owner.toLowerCase() === owner.toLowerCase()
			&& repository.repo.toLowerCase() === repo.toLowerCase();
	});
	return matches.find(remote => remote.name === 'origin') ?? matches[0];
}

function parseRemoteRepository(value: string): { readonly host: string; readonly owner: string; readonly repo: string } | undefined {
	const scpMatch = SCP_REMOTE_PATTERN.exec(value)?.groups;
	if (scpMatch) {
		return { host: normalizeRemoteHost(scpMatch.host), owner: scpMatch.owner, repo: scpMatch.repo };
	}
	try {
		const url = new URL(value);
		const pathMatch = URL_REMOTE_PATH_PATTERN.exec(url.pathname)?.groups;
		return pathMatch ? { host: normalizeRemoteHost(url.hostname), owner: pathMatch.owner, repo: pathMatch.repo } : undefined;
	} catch {
		return undefined;
	}
}

function normalizeRemoteHost(host: string): string {
	const normalized = host.toLowerCase();
	return normalized === 'www.github.com' || normalized === 'ssh.github.com' ? 'github.com' : normalized;
}

export function toRemoteBranch(remote: string, branchName: string): IRemoteBranch {
	return { kind: GitRefType.RemoteHead, remote, name: `${remote}/${branchName}`, ref: `refs/remotes/${remote}/${branchName}` };
}

async function fileExists(path: string): Promise<boolean> {
	try {
		await fs.access(path);
		return true;
	} catch {
		return false;
	}
}

/** Reads saved checkout ownership without Git probes, repairs, or metadata writes. */
export async function readPersistedWorktreeMetadata(source: WorktreeMetadataSource, sessionUri: URI, logService: ILogService): Promise<IWorktreeMetadata | undefined> {
	const opened = await source(sessionUri);
	if (!opened) {
		return undefined;
	}
	try {
		return await readWorktreeMetadataValues(opened.reader, sessionUri, logService);
	} finally {
		opened.dispose();
	}
}

/** Restores the persisted checkout notice without activating worktree lifecycle services. */
export async function applySavedWorktreeAnnouncement(source: WorktreeMetadataSource, sessionUri: URI, turns: readonly Turn[]): Promise<readonly Turn[]> {
	const notice = await readPersistedWorktreeNotice(source, sessionUri).catch(() => undefined);
	if (notice?.kind === 'failure') {
		return prependPartsToFirstTurn(turns, [buildWorktreeFailureNotification(notice.diagnostic)]);
	}
	if (notice?.kind !== 'success') {
		return turns;
	}
	const announcement = buildWorktreeAnnouncementText(notice.branchName);
	if (notice.gitLfsPointerFiles) {
		return prependPartsToFirstTurn(turns, [{ kind: ResponsePartKind.Markdown, id: generateUuid(), content: announcement }, buildWorktreeGitLfsNotification()]);
	}
	return prependAnnouncementToFirstTurn(turns, announcement);
}

async function readPersistedWorktreeNotice(source: WorktreeMetadataSource, sessionUri: URI): Promise<{ kind: 'success'; branchName: string; gitLfsPointerFiles: boolean } | { kind: 'failure'; diagnostic?: string } | undefined> {
	const opened = await source(sessionUri);
	if (!opened) {
		return undefined;
	}
	try {
		const values = await opened.reader.getMetadataObject({ [WORKTREE_META_BRANCH]: true, [WORKTREE_META_CREATION_FAILURE]: true, [WORKTREE_META_GIT_LFS_POINTER_FILES]: true });
		const branchName = values[WORKTREE_META_BRANCH];
		const failureRaw = values[WORKTREE_META_CREATION_FAILURE];
		if (branchName) {
			return { kind: 'success', branchName, gitLfsPointerFiles: values[WORKTREE_META_GIT_LFS_POINTER_FILES] === 'true' };
		}
		if (!failureRaw) {
			return undefined;
		}
		const failure = JSON.parse(failureRaw);
		if (!failure || typeof failure !== 'object' || Array.isArray(failure)) {
			return undefined;
		}
		const raw = failure as Record<string, unknown>;
		if (raw['sessionId'] !== AgentSession.id(sessionUri)) {
			return undefined;
		}
		return {
			kind: 'failure',
			diagnostic: typeof raw['diagnostic'] === 'string' ? normalizeWorktreeFailureDiagnostic(raw['diagnostic']) : undefined,
		};
	} finally {
		opened.dispose();
	}
}

function readWorktreeMetadataFields(reader: WorktreeMetadataReader) {
	return reader.getMetadataObject({
		[WORKTREE_META_BRANCH]: true,
		[WORKTREE_META_PATH]: true,
		[WORKTREE_META_REPOSITORY_ROOT]: true,
		[WORKTREE_META_SYMLINK_PATTERNS]: true,
		[WORKTREE_META_SYMLINK_SOURCE_ROOT]: true,
		[WORKTREE_META_GIT_LFS_POINTER_FILES]: true,
		[LEGACY_WORKTREE_META_WORKING_DIRECTORY]: true,
	});
}

async function readWorktreeMetadataValues(reader: WorktreeMetadataReader, sessionUri: URI, logService: ILogService): Promise<IWorktreeMetadata | undefined> {
	const values = await readWorktreeMetadataFields(reader);
	const branchName = values[WORKTREE_META_BRANCH];
	const worktreePathRaw = values[WORKTREE_META_PATH];
	const repositoryRootRaw = values[WORKTREE_META_REPOSITORY_ROOT];
	const symlinkPatternsRaw = values[WORKTREE_META_SYMLINK_PATTERNS];
	const symlinkSourceRootRaw = values[WORKTREE_META_SYMLINK_SOURCE_ROOT];
	const legacyWorkingDirectoryRaw = values[LEGACY_WORKTREE_META_WORKING_DIRECTORY];
	if (!branchName) {
		return undefined;
	}
	const worktreePath = worktreePathRaw
		? URI.parse(worktreePathRaw)
		: legacyWorkingDirectoryRaw
			? URI.parse(legacyWorkingDirectoryRaw)
			: undefined;
	const repositoryRoot = repositoryRootRaw
		? URI.parse(repositoryRootRaw)
		: undefined;
	let symlinkPatterns: readonly string[] | undefined;
	let symlinkSourceRoot: URI | undefined;
	if (symlinkPatternsRaw && symlinkSourceRootRaw) {
		try {
			const parsedPatterns = JSON.parse(symlinkPatternsRaw);
			if (Array.isArray(parsedPatterns) && parsedPatterns.every(pattern => typeof pattern === 'string')) {
				symlinkPatterns = parsedPatterns;
				symlinkSourceRoot = URI.parse(symlinkSourceRootRaw);
			}
		} catch (error) {
			logService.warn(`[WorktreeIsolation] Failed to read worktree symlink metadata for '${sessionUri.toString()}': ${errorMessage(error)}`);
		}
	}
	return {
		branchName, worktreePath, repositoryRoot, symlinkPatterns, symlinkSourceRoot,
		...(values[WORKTREE_META_GIT_LFS_POINTER_FILES] === 'true' ? { gitLfsPointerFiles: true } : {}),
	};
}
