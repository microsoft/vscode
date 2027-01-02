/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { arrayEquals } from '../../../../base/common/equals.js';
import { Event } from '../../../../base/common/event.js';
import { IMarkdownString } from '../../../../base/common/htmlContent.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { IObservable, IReader } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { getGitHubRepositoryId, getPullRequestUrlKey, parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../platform/github/common/githubUrls.js';
import { localize } from '../../../../nls.js';
import { getHighestPriorityPullRequestIcon } from '../../../common/chatPullRequest.js';
import { ISessionChatCustomization } from '../../../common/sessionChatCustomizations.js';
import { IChatSessionFileChange, IChatSessionFileChange2, isIChatSessionFileChange2 } from '../../../common/chatSessionFileChange.js';
import type { IChatBackgroundShell } from '../../../common/chatBackgroundShell.js';
import { ICanvas as ISessionCanvas } from '../../../common/canvasReference.js';

export { getHighestPriorityPullRequestIcon };
export { type ISessionChatCustomization, SessionCustomizationKind } from '../../../common/sessionChatCustomizations.js';
export { type ICanvas as ISessionCanvas } from '../../../common/canvasReference.js';

export interface ISessionType {
	/** Unique identifier (e.g., 'copilot-cli', 'copilot-cloud', 'agent-host-claude'). */
	readonly id: string;
	/** Display label (e.g., 'Copilot CLI', 'Cloud'). */
	readonly label: string;
	/** Icon for this session type. */
	readonly icon: ThemeIcon;
	/** Whether new sessions of this type support Worktree isolation and base-branch selection. */
	readonly supportsWorktreeConfiguration?: boolean;
	/**
	 * The workbench chat session type (contribution id) this session type maps
	 * to, when it differs from {@link id}. Agent-host providers use a bare agent
	 * provider name as {@link id} (e.g. `claude`) but register their chat session
	 * contribution and models under `agent-host-<provider>`, so they set this to
	 * bridge the two (e.g. for entitlement/model availability lookups). Defaults
	 * to {@link id} when omitted.
	 */
	readonly chatSessionType?: string;
	/**
	 * Whether this session type can run right now, and if it needs GitHub to do
	 * so. Providers resolve this from what their agent advertises; it is not a
	 * fixed trait (Claude and Codex both move between values as their own
	 * credentials come and go).
	 */
	readonly authRequirement: SessionTypeAuthRequirement;
	/**
	 * Selection-time initialization advertised by the provider while this type
	 * is not usable yet. Absent when selecting the type cannot make progress.
	 */
	readonly initializationOnSelection?: {
		/** Whether the provider can discover or use its own authentication without GitHub. */
		readonly canInitializeWithoutGitHub: boolean;
	};
}

/**
 * What a session type needs before it can serve a request.
 *
 * Deliberately three states rather than a boolean. A boolean collapses
 * {@link Unusable} into {@link GitHub}, which turns "this agent cannot run" into
 * a sign-in prompt that would not fix anything — the user signs in, and the type
 * is still broken. Providers resolve the value from what their agent advertises,
 * so it moves as credentials come and go rather than being a fixed trait.
 */
export const enum SessionTypeAuthRequirement {
	/** Runs on the user's own credentials — usable while signed out of GitHub. */
	None = 'none',
	/** Needs a GitHub Copilot account. Also the assumption until an agent resolves. */
	GitHub = 'github',
	/**
	 * Cannot run at all right now, and signing in to GitHub would not help — e.g.
	 * Claude advertising the Copilot resource as optional but publishing an empty
	 * model catalog. Surfaces as "no models", not a sign-in prompt.
	 */
	Unusable = 'unusable',
}

/**
 * Scheme of files in a GitHub repository that a session works in directly, without a checkout,
 * as Copilot cloud sessions do: `github-remote-file://github/<owner>/<repo>/<ref>/<path>`.
 */
export const GITHUB_REMOTE_FILE_SCHEME = 'github-remote-file';

/**
 * Status of an agent session as reported by the sessions provider.
 */
export const enum SessionStatus {
	/** Session has not been sent yet (new/untitled). */
	Untitled = 0,
	/** Agent is actively working. */
	InProgress = 1,
	/** Agent is waiting for user input. */
	NeedsInput = 2,
	/** Session has completed successfully. */
	Completed = 3,
	/** Session encountered an error. */
	Error = 4,
}

/**
 * Connection state of the remote agent host backing a session.
 */
export type SessionRemoteConnectionStatus =
	| { readonly kind: 'connected' }
	| { readonly kind: 'connecting' }
	| { readonly kind: 'reconnecting'; readonly nextAttemptAt?: number }
	| { readonly kind: 'disconnected'; readonly reason: SessionRemoteConnectionFailureReason }
	| { readonly kind: 'incompatible' };

/** Machine-readable reasons a remote session's host is disconnected. */
export const enum SessionRemoteConnectionFailureReason {
	Unknown = 'unknown',
	HostNotRunning = 'hostNotRunning',
}

/** Whether a session still has active work, including work blocked on user input. */
export function isActiveSessionStatus(status: SessionStatus): boolean {
	return status === SessionStatus.InProgress || status === SessionStatus.NeedsInput;
}

/**
 * Whether `session` is created: it has been sent at least once, so it is no longer a draft of the new-session composer.
 * `false` for no session.
 */
export function isSessionCreated(session: Pick<ISession, 'status'> | undefined, reader?: IReader): boolean {
	return !!session && (reader ? session.status.read(reader) : session.status.get()) !== SessionStatus.Untitled;
}

/**
 * Whether `session` is archived and its provider has confirmed the archive. Consumers that discard state of an archived
 * session, such as its group membership, pins or terminals, use this rather than {@link ISession.isArchived}: a provider
 * can show a session as archived before its host confirms the archive, and restores the session when the host rejects it.
 */
export function isSessionArchiveConfirmed(session: Pick<ISession, 'isArchived' | 'archivePending'>, reader?: IReader): boolean {
	return session.isArchived.read(reader) && !session.archivePending?.read(reader);
}

/**
 * Whether `chat` of `session` is a workspace-less quick chat, or, without a chat, whether `session` is a quick chat. A chat
 * of a quick chat that works in a folder of its own is not: the UI of the conversation that shows it treats it as a chat of
 * a workspace session.
 */
export function isWorkspacelessQuickChat(session: Pick<ISession, 'isQuickChat'>, chat: Pick<IChat, 'workspace'> | undefined, reader?: IReader): boolean {
	const isQuickChat = session.isQuickChat ? (reader ? session.isQuickChat.read(reader) : session.isQuickChat.get()) : false;
	return isQuickChat && !(chat && (reader ? chat.workspace.read(reader) : chat.workspace.get()));
}

export function getSessionStatusMessage(status: SessionStatus, description: IMarkdownString | undefined): IMarkdownString | string | undefined {
	switch (status) {
		case SessionStatus.InProgress:
			return description ?? localize('working', "Working...");
		case SessionStatus.NeedsInput:
			return description ?? localize('needsInput', "Needs input");
		case SessionStatus.Error:
			return description ?? localize('failed', "Failed");
		default:
			return undefined;
	}
}

/** Provider-owned progress while preparing a draft for its first request. */
export interface ISessionPreparationProgress {
	readonly message: string;
	readonly showLog?: () => void;
	cancel(): void;
}

/**
 * Provider-agnostic interactivity of a chat within a session. Mirrors the agent
 * host protocol's notion of chat interactivity but is decoupled from it so that
 * non-agent-host providers can report it too.
 *
 * Supports the agent-team pattern where a lead chat is fully interactive while
 * worker chats are read-only (visible for observability) or hidden (internal
 * implementation detail).
 */
export const enum ChatInteractivity {
	/** The user can send messages to the chat (default when unspecified). */
	Full = 'full',
	/** The user can compose a draft, but must connect before sending it. */
	DraftOnly = 'draft-only',
	/** The chat is visible but read-only — the user can watch but not send messages. */
	ReadOnly = 'read-only',
	/** The chat is an internal worker that should not be shown in the UI at all. */
	Hidden = 'hidden',
}

/** Returns a chat's interactivity after applying chat or session archival. */
export function effectiveChatInteractivity(isArchived: boolean, interactivity: ChatInteractivity): ChatInteractivity {
	if (interactivity === ChatInteractivity.Hidden) {
		return ChatInteractivity.Hidden;
	}
	return isArchived ? ChatInteractivity.ReadOnly : interactivity;
}

export interface ISessionGitRepository {
	/** Whether the folder is a Git repository. */
	readonly isRepository?: IObservable<boolean>;
	/** Starts resolving repository information when it is exposed lazily. */
	readonly resolveRepository?: () => void;
	/** The source repository URI. */
	readonly uri: URI;
	/** The working directory URI (e.g., a git worktree or checkout path). */
	readonly workTreeUri: URI | undefined;
	/** Current branch name. */
	readonly branchName?: string;
	/** Name of the base branch. */
	readonly baseBranchName: string | undefined;
	/** Full ref of the base branch Branch Changes compares against (e.g. `refs/remotes/origin/main`), shown without its `refs/heads/` or `refs/remotes/` prefix. {@link baseBranchName} is the branch it names, without its remote. Absent when the host does not report it. */
	readonly baseBranchRef?: string;
	/** Whether the repository has any Git remote. */
	readonly hasGitRemote?: boolean;
	/** Whether the repository has a github.com remote. */
	readonly hasGitHubRemote?: boolean;
	/** Upstream tracking branch name (e.g. `origin/feature`). */
	readonly upstreamBranchName?: string;
	/** Default branch of the repository's `origin` remote (e.g. `main`). */
	readonly defaultBranchName?: string;
	/** Remote-tracking branch of {@link defaultBranchName} (e.g. `origin/main`). */
	readonly defaultRemoteBranchName?: string;
	/** Number of commits the upstream branch is ahead of the local branch. */
	readonly incomingChanges?: number;
	/** Number of commits the local branch is ahead of the upstream branch. */
	readonly outgoingChanges?: number;
	/** Number of files with uncommitted changes. */
	readonly uncommittedChanges?: number;
	/** Whether a Git operation is currently in progress. */
	readonly hasGitOperationInProgress?: boolean;
	/**
	 * GitHub information associated with the repository. Its `owner` and `repo` name the folder's
	 * github.com repository; see {@link getSessionFolderGitHubRepository}.
	 */
	readonly gitHubInfo: IObservable<IGitHubInfo | undefined>;
	/** Starts resolving GitHub information when the repository exposes it lazily. */
	readonly resolveGitHubInfo?: () => void;
}

/**
 * A folder within a session workspace.
 */
export interface ISessionFolder {
	/**
	 * Canonical URI of the folder. Some forms also name the folder's github.com repository; see
	 * {@link getSessionFolderGitHubRepository}.
	 */
	readonly root: URI;
	/** Working directory used for file operations. */
	readonly workingDirectory: URI;
	/** Display name for the folder (e.g., repository or directory basename). */
	readonly name: string;
	/** Optional description shown alongside the name (e.g., parent folder path). */
	readonly description: string | undefined;
	/** Git repository information associated with this folder. */
	readonly gitRepository?: ISessionGitRepository;
}

/** A repository on github.com. */
export interface IGitHubRepositoryRef {
	/** The login of the user or organization that owns the repository. */
	readonly owner: string;
	/** The repository name, without a `.git` suffix. */
	readonly repo: string;
}

/**
 * The github.com repository a session folder belongs to. The Agents window groups the sessions
 * of one repository together by it, whichever environment runs them. A provider names the
 * repository in one of these ways, which take precedence in this order:
 *
 * 1. {@link ISessionFolder.root} is a {@link GITHUB_REMOTE_FILE_SCHEME} URI,
 *    `github-remote-file://github/<owner>/<repo>/<ref>`, for a session that works in GitHub directly.
 * 2. {@link ISessionGitRepository.gitHubInfo} reports the `owner` and `repo` of a checkout's
 *    github.com remote.
 * 3. {@link ISessionFolder.root} is the repository's URL, `https://github.com/<owner>/<repo>`
 *    (optionally ending in `.git`), for a session that knows its repository before it has a
 *    checkout or Git metadata, such as a cloud sandbox session whose sandbox is not connected.
 *    Such a root names the repository but no folder that a new session could start in; see
 *    {@link getGitHubRepositoryOfUrl}.
 *
 * Any other root names no repository, including a URL of another host such as GitHub Enterprise.
 */
export function getSessionFolderGitHubRepository(folder: ISessionFolder | undefined): IGitHubRepositoryRef | undefined {
	const gitHubInfo = folder?.gitRepository?.gitHubInfo.get();
	return getGitHubRepositoryOfRemoteFile(folder?.root)
		?? (gitHubInfo ? { owner: gitHubInfo.owner, repo: gitHubInfo.repo } : undefined)
		?? getGitHubRepositoryOfUrl(folder?.root);
}

/** The repository of a {@link GITHUB_REMOTE_FILE_SCHEME} URI, from the first two segments of its path. */
export function getGitHubRepositoryOfRemoteFile(uri: URI | undefined): IGitHubRepositoryRef | undefined {
	if (uri?.scheme !== GITHUB_REMOTE_FILE_SCHEME) {
		return undefined;
	}
	const [owner, repo] = uri.path.split('/').filter(Boolean);
	return owner && repo ? { owner, repo } : undefined;
}

/**
 * The repository that `https://github.com/<owner>/<repo>`, optionally ending in `.git`, names.
 * Other URLs, including ones into a repository such as its pull requests, name none.
 */
export function getGitHubRepositoryOfUrl(uri: URI | undefined): IGitHubRepositoryRef | undefined {
	if (uri?.scheme !== Schemas.https || uri.authority.toLowerCase() !== 'github.com' || uri.query || uri.fragment) {
		return undefined;
	}
	const [owner, repo] = getGitHubRepositoryId(uri.path.slice(1))?.split('/') ?? [];
	return owner && repo ? { owner, repo } : undefined;
}

/**
 * Workspace information for a session, encapsulating one or more repositories.
 */
export interface ISessionWorkspace {
	/** URI identifying the workspace. */
	readonly uri: URI;
	/** Display label for the workspace (e.g., "my-app", "org/repo", "host:/path"). */
	readonly label: string;
	/** Optional description shown alongside the label (e.g., parent folder path "~/work"). */
	readonly description?: string;
	/**
	 * Optional group label for categorizing this workspace in pickers. The
	 * workspace picker uses this to bucket entries into top-level tabs
	 * (e.g. `"This Computer"`, `"Cloud"`, `"Remote"`). Providers contribute the
	 * label — the picker just renders whatever values are present.
	 */
	readonly group?: string;
	/** Icon for the workspace. */
	readonly icon: ThemeIcon;
	/**
	 * Folders in this session workspace. The first is the default (main) folder: the session runs in it, or in its
	 * worktree. Any others are attached as they are.
	 */
	readonly folders: ISessionFolder[];
	/**
	 * The Git repositories of the {@link folders}: each folder's own repository and the repositories in its subfolders.
	 * `undefined` when the provider does not report them, in which case each folder is its own repository.
	 */
	readonly repositories?: readonly ISessionRepository[];
	/**
	 * The workspace configuration (a `.code-workspace` file) the session was created in, with its folders as they were then;
	 * `undefined` for a session created for folders alone. Providers that do not record workspaces omit it.
	 */
	readonly workspaceConfig?: ISessionWorkspaceConfig;
	/** Whether the session requires workspace trust to operate. */
	readonly requiresWorkspaceTrust: boolean;
	/**
	 * Whether this workspace is a virtual
	 */
	readonly isVirtualWorkspace: boolean;
	/**
	 * Overrides the type icon that would otherwise be inferred from the workspace's shape, for
	 * providers whose workspaces are not structurally distinguishable. Unlike {@link icon}, which
	 * identifies the workspace in pickers, this is drawn inline in dense rows.
	 */
	readonly typeIcon?: ThemeIcon;
}

/** How a repository of a session folder was found. */
export const enum SessionRepositoryKind {
	/** The folder's own repository, whose root can be the folder or a folder above it. */
	Folder = 'folder',
	/** A repository in a subfolder of the folder. */
	Nested = 'nested',
}

/** A Git repository of a session folder (see {@link ISessionWorkspace.repositories}). All URIs are in the client's URI space. */
export interface ISessionRepository {
	/** The repository's root folder. */
	readonly root: URI;
	/** The working directory of the session folder the repository was found in. */
	readonly folder: URI;
	readonly kind: SessionRepositoryKind;
	/** The repository's Git state, when the provider knows it. */
	readonly gitRepository?: ISessionGitRepository;
}

/**
 * The workspace configuration (a `.code-workspace` file, as `IWorkspace.configuration`) a session can be created in:
 * a named, ordered set of folders. Not to be confused with a session's configuration. The
 * first folder is the default (main) folder. A session records the workspace it was created in (see
 * {@link ISessionWorkspace.workspaceConfig}) with a snapshot of its folders; the session's current folders are those of its
 * {@link ISessionWorkspace}, which can differ later, for example after a chat added a folder.
 *
 * All URIs are in the client's URI space.
 */
export interface ISessionWorkspaceConfig {
	/** The `.code-workspace` file. Identifies the workspace. */
	readonly uri: URI;
	/** The display name. */
	readonly name: string;
	/** The folders, the default folder first. Never empty. */
	readonly folders: readonly URI[];
}

/** Structural equality for {@link ISessionWorkspaceConfig}. */
export function sessionWorkspaceConfigEqual(a: ISessionWorkspaceConfig | undefined, b: ISessionWorkspaceConfig | undefined): boolean {
	if (a === b) {
		return true;
	}
	return !!a && !!b && isEqual(a.uri, b.uri) && a.name === b.name && arrayEquals(a.folders, b.folders, isEqual);
}

/**
 * How a session's workspace should be presented: a virtual (cloud) workspace,
 * the repository checkout itself, or an isolated git worktree.
 */
export const enum SessionWorkspaceKind {
	Virtual = 'virtual',
	Folder = 'folder',
	Worktree = 'worktree',
}

/**
 * Classifies a session's workspace for presentation (icon, hover). A session whose
 * worktree is still pending is already reported as {@link SessionWorkspaceKind.Worktree}.
 */
export function getSessionWorkspaceKind(workspace: ISessionWorkspace | undefined, worktreePending = false): SessionWorkspaceKind {
	if (workspace?.isVirtualWorkspace) {
		return SessionWorkspaceKind.Virtual;
	}
	if (!worktreePending && workspace && workspace.folders.length > 0 && workspace.folders[0]?.gitRepository?.workTreeUri === undefined) {
		return SessionWorkspaceKind.Folder;
	}
	return SessionWorkspaceKind.Worktree;
}

/**
 * The workspace that session-wide presentation (list row, hover, session picker) describes: the
 * session folder, which is the main chat's. When the session spans more than one folder, the first
 * folder of {@link ISession.workspace} can be a folder the main chat moved away from or another
 * chat's, so the main chat's workspace is used, falling back to the session workspace while the
 * main chat's is unavailable.
 */
export function getSessionPresentationWorkspace(session: ISession, reader: IReader | undefined): ISessionWorkspace | undefined {
	const sessionWorkspace = session.workspace.read(reader);
	if ((sessionWorkspace?.folders.length ?? 0) <= 1) {
		return sessionWorkspace;
	}
	return session.mainChat.read(reader).workspace.read(reader) ?? sessionWorkspace;
}

/**
 * The kinds of artifact or reference an agent can record on a session.
 */
export const enum SessionArtifactKind {
	PullRequest = 'pullRequest',
	Issue = 'issue',
	Commit = 'commit',
	Website = 'website',
	File = 'file',
	Resource = 'resource',
}

/** Something the agent recorded for the user to open. Provider-neutral. */
export interface ISessionArtifact {
	readonly id: string;
	readonly kind: SessionArtifactKind;
	readonly label: string;
	/** Chat that recorded this entry, when the provider exposes its provenance. */
	readonly chat?: URI;
	/**
	 * `true` for an artifact — something the session produced — and `false` for
	 * a reference, something it only points the user at.
	 */
	readonly isArtifact: boolean;
	/** Link opened when activating a pull request, issue, commit or website. */
	readonly link?: URI;
	/** Resource opened when activating a file or resource artifact. */
	readonly uri?: URI;
	/** Commit hash, for commit artifacts. */
	readonly commitHash?: string;
	/** Whether a pull request or issue lives on GitHub. */
	readonly isGitHub?: boolean;
}

/**
 * Identity of the resource an entry points to. GitHub pull request and issue links ignore case and trailing
 * slashes, like the pull request and issue pills; other links and resources compare exactly, since their paths
 * and queries can be case-sensitive. Commit hashes ignore case.
 */
export function getSessionArtifactKey(artifact: ISessionArtifact): string | undefined {
	if (artifact.link) {
		const link = artifact.link.toString(true);
		return parseGitHubPullRequestUrl(link) || parseGitHubIssueUrl(link)
			? `github:${getPullRequestUrlKey(link)}`
			: `link:${artifact.link.toString()}`;
	}
	if (artifact.uri) {
		return `uri:${artifact.uri.toString()}`;
	}
	const commitHash = artifact.commitHash?.trim().toLowerCase();
	return commitHash ? `commit:${commitHash}` : undefined;
}

/**
 * The entries a chat-scoped surface for `chat` shows: only those the chat recorded, where unowned legacy
 * entries belong to the main chat (or to any chat while the main chat is unknown). A chat shows each resource
 * (see {@link getSessionArtifactKey}) once, preferring an artifact over a reference. Without a chat, every chat's entries are shown, so chats that
 * recorded the same resource each keep theirs.
 */
export function getChatSessionArtifacts(session: ISession | undefined, chat: IChat | undefined, reader: IReader | undefined): readonly ISessionArtifact[] {
	const mainChat = session?.mainChat?.read(reader)?.resource;
	const result: ISessionArtifact[] = [];
	const indexByKey = new Map<string, number>();
	for (const artifact of session?.artifacts?.read(reader) ?? []) {
		const owner = artifact.chat ?? mainChat;
		if (chat && owner && !isEqual(owner, chat.resource)) {
			continue;
		}
		const value = getSessionArtifactKey(artifact);
		if (!value) {
			result.push(artifact);
			continue;
		}
		const key = `${owner?.toString() ?? ''}\n${value}`;
		const index = indexByKey.get(key);
		if (index === undefined) {
			indexByKey.set(key, result.length);
			result.push(artifact);
		} else if (artifact.isArtifact && !result[index].isArtifact) {
			result[index] = artifact;
		}
	}
	return result;
}

/**
 * GitHub information associated with a session.
 */
export interface IGitHubInfo {
	/** GitHub repository owner. */
	readonly owner: string;
	/** GitHub repository name. */
	readonly repo: string;
	/** Pull requests associated with this session, most recent first. */
	readonly pullRequests?: readonly IGitHubPullRequestRef[];
	/** Pull request associated with this session, if any. */
	readonly pullRequest?: {
		/** Pull request number. */
		readonly number: number;
		/** URI of the pull request. */
		readonly uri: URI;
		/** Last host-observed pull request state. */
		readonly state?: 'open' | 'closed' | 'merged';
		/** Last workbench-observed state, restored from cache until the live model resolves. */
		readonly liveState?: 'open' | 'closed' | 'merged';
		/** Icon reflecting the PR state. */
		readonly icon?: ThemeIcon;
		/** Pull request title, when known. */
		readonly title?: string;
		/** Object ID of the base ref (merge target) commit. */
		readonly baseRefOid?: string;
		/** Object ID of the head ref (PR branch) commit. */
		readonly headRefOid?: string;
	};
	/**
	 * GitHub issues referenced by this session, in the order they were first
	 * mentioned. Issues may live in a different repository than {@link owner}/{@link repo}.
	 */
	readonly issues?: readonly IGitHubIssueRef[];
}

/** A GitHub pull request associated with a session. */
export interface IGitHubPullRequestRef {
	/** GitHub repository owner of the pull request. */
	readonly owner: string;
	/** GitHub repository name of the pull request. */
	readonly repo: string;
	/** Pull request number. */
	readonly number: number;
	/** URI of the pull request. */
	readonly uri: URI;
	/** Icon reflecting the last known PR state. */
	readonly icon?: ThemeIcon;
	/** Last host-observed pull request state. */
	readonly state?: 'open' | 'closed' | 'merged';
	/** Last workbench-observed state, restored from cache until the live model resolves. */
	readonly liveState?: 'open' | 'closed' | 'merged';
	/**
	 * Pull request title, when the session recorded one. Absent for pull requests
	 * discovered from git state, which carry no title until they are fetched live.
	 */
	readonly title?: string;
	/** Stable ID of the recorded session artifact or reference represented by this entry, when recorded via `add_artifact_or_reference`. Absent for git-/session-discovered associations. */
	readonly recordedReferenceId?: string;
	/**
	 * Whether this pull request originated in or was explicitly recorded as the session's own artifact, as opposed to being
	 * inherited from the checkout it started from or merely recorded as a reference by the agent.
	 */
	readonly createdByThisSession?: boolean;
}

/** Returns all pull requests associated with GitHub info, including its legacy single-PR shape. */
export function getGitHubPullRequestRefs(gitHubInfo: IGitHubInfo | undefined): readonly IGitHubPullRequestRef[] {
	if (gitHubInfo?.pullRequests?.length) {
		return gitHubInfo.pullRequests;
	}
	if (!gitHubInfo?.pullRequest) {
		return [];
	}
	return [{
		owner: gitHubInfo.owner,
		repo: gitHubInfo.repo,
		number: gitHubInfo.pullRequest.number,
		uri: gitHubInfo.pullRequest.uri,
		icon: gitHubInfo.pullRequest.icon,
		state: gitHubInfo.pullRequest.state,
		liveState: gitHubInfo.pullRequest.liveState,
		title: gitHubInfo.pullRequest.title,
	}];
}

/** Excludes inherited checkout PRs, while accepting the primary PR from providers without provenance. */
export function getSessionOwnedGitHubPullRequestRefs(gitHubInfo: IGitHubInfo | undefined): readonly IGitHubPullRequestRef[] {
	return gitHubInfo?.pullRequests
		? gitHubInfo.pullRequests.filter(ref => ref.createdByThisSession)
		: getGitHubPullRequestRefs(gitHubInfo);
}

/** A GitHub issue referenced by a session. */
export interface IGitHubIssueRef {
	/** GitHub repository owner of the issue. */
	readonly owner: string;
	/** GitHub repository name of the issue. */
	readonly repo: string;
	/** Issue number. */
	readonly number: number;
	/** URI of the issue. */
	readonly uri: URI;
	/** Issue title recorded by the session, when known. */
	readonly title?: string;
	/** Stable ID of the recorded session artifact or reference represented by this entry, when recorded via `add_artifact_or_reference`. Absent for git-/session-discovered associations. */
	readonly recordedReferenceId?: string;
}

export interface ISessionChangesSummary {
	readonly files: number;
	readonly additions: number;
	readonly deletions: number;
}

export type ISessionFileChange = IChatSessionFileChange | IChatSessionFileChange2;

/** A last-turn file change classified against its owning session workspace. */
export type ISessionTurnFileChange = ISessionFileChange & {
	readonly isOutsideWorkspace: boolean;
	/** Workspace URI before a rename in this turn, used to replace the cumulative entry for the old path. */
	readonly renamedFromUri?: URI;
};

/**
 * Well-known id of the changeset that holds the diff between a session's branch
 * and its base (e.g. `main...feature`). Shared so that consumers which always
 * want the branch diff — regardless of the changeset currently selected in the
 * Changes view — can locate it in {@link IChat.changesets} by id.
 */
export const BRANCH_CHANGES_CHANGESET_ID = 'branch';

/**
 * Well-known id of the changeset that holds uncommitted working-tree changes.
 *
 * Must match the agent host provider's `ChangesetKind.Uncommitted` value.
 */
export const UNCOMMITTED_CHANGES_CHANGESET_ID = 'uncommitted';

/**
 * Well-known id of the changeset that holds the cumulative changes for the
 * entire session.
 */
export const SESSION_CHANGES_CHANGESET_ID = 'session';

/**
 * The default changeset of a nested chat. One working in its session's main chat's primary working directory
 * shares that checkout, so it shows its own Session Changes; one working elsewhere (another worktree or
 * repository) shows the Branch Changes of its own folder.
 */
export function getNestedChatDefaultChangesetId(chatWorkspace: ISessionWorkspace | undefined, mainChatWorkspace: ISessionWorkspace | undefined): typeof BRANCH_CHANGES_CHANGESET_ID | typeof SESSION_CHANGES_CHANGESET_ID {
	const workingDirectory = chatWorkspace?.folders[0]?.workingDirectory;
	return workingDirectory && !isEqual(workingDirectory, mainChatWorkspace?.folders[0]?.workingDirectory)
		? BRANCH_CHANGES_CHANGESET_ID
		: SESSION_CHANGES_CHANGESET_ID;
}

/**
 * Well-known id of the changeset that holds the diff made during the session's
 * **last turn** only (as opposed to the cumulative session diff). Consumers that
 * want to reflect just the most recent turn — e.g. the chat input status pills —
 * can locate it in {@link IChat.changesets} by id.
 *
 * Must match the agent host provider's `ChangesetKind.Turn` value.
 */
export const TURN_CHANGES_CHANGESET_ID = 'turn';

/** Changeset ids that VS Code and agent hosts define, as opposed to ids a provider makes up for its own changesets. */
const WELL_KNOWN_CHANGESET_IDS: ReadonlySet<string> = new Set([
	BRANCH_CHANGES_CHANGESET_ID,
	UNCOMMITTED_CHANGES_CHANGESET_ID,
	SESSION_CHANGES_CHANGESET_ID,
	TURN_CHANGES_CHANGESET_ID,
	'working-set',
	'compare-turns',
	'agent-merge',
]);

/**
 * The well-known id of a changeset: its own id when well known, {@link TURN_CHANGES_CHANGESET_ID} for the changes of
 * a specific turn, and `other` for any id a provider defines.
 */
export function getWellKnownChangesetId(changesetId: string): string {
	if (WELL_KNOWN_CHANGESET_IDS.has(changesetId)) {
		return changesetId;
	}
	return changesetId.startsWith(`${TURN_CHANGES_CHANGESET_ID}:`) ? TURN_CHANGES_CHANGESET_ID : 'other';
}

export interface ISessionChangeset {
	/** Unique identifier for the changeset. */
	readonly id: string;
	/** Stable backing resource shared by equivalent changeset projections, when available. */
	readonly resource?: URI;
	/** Display label for the changeset. */
	readonly label: string;
	/** Optional description for the changeset. */
	readonly description?: string;
	/** Whether the changeset is enabled. */
	readonly isEnabled: IObservable<boolean>;
	/**
	 * Whether this changeset should be selected by default when the UI
	 * switches to its session. May change with session state (e.g. an
	 * archived session may default to a snapshot changeset rather than a
	 * live one). Producers should ensure at most one changeset in a
	 * session reports `true` at any time.
	 */
	readonly isDefault: IObservable<boolean>;
	/**
	 * Whether this changeset has not yet published a usable file list.
	 * This is false while a cached file list is available during recomputation.
	 */
	readonly isLoadingChanges: IObservable<boolean>;
	/** Observable for the file changes in this changeset. */
	readonly changes: IObservable<readonly ISessionFileChange[]>;
	/** Observable for the operations in this changeset. */
	readonly operations: IObservable<readonly ISessionChangesetOperation[]>;
	/** Reference to the original checkpoint for this changeset. */
	readonly originalCheckpointRef: IObservable<string | undefined>;
	/** Reference to the modified checkpoint for this changeset. */
	readonly modifiedCheckpointRef: IObservable<string | undefined>;
	/** The capabilities of this changeset. */
	readonly capabilities?: ISessionChangesetCapabilities;
	/** Present while the user can change the base branch this changeset compares against. */
	readonly baseBranchSelection?: IObservable<ISessionChangesetBaseBranchSelection | undefined>;
	/**
	 * The folders of a session of several folders whose changes could not be computed, and so are absent from
	 * {@link changes}, which has the changes of the other folders. Empty, or absent, when none failed.
	 */
	readonly folderFailures?: IObservable<readonly ISessionChangesetFolderFailure[]>;

	/**
	 * Invoke an operation declared in {@link operations}. `target` must be
	 * provided for resource-scoped operations and omitted for changeset-scoped
	 * ones. `_meta` carries optional operation-specific request metadata.
	 */
	invokeOperation(operationId: string, target?: ISessionChangesetOperationTarget, _meta?: Record<string, unknown>): Promise<void>;

	/**
	 * Sets the review state for a list of resources when the changeset supports review.
	 */
	setReviewState?(resources: readonly URI[], reviewed: boolean): void;
}

/** A folder whose changes a changeset could not compute (see {@link ISessionChangeset.folderFailures}). */
export interface ISessionChangesetFolderFailure {
	/** The folder's working directory, in the client's URI space. */
	readonly workingDirectory: URI;
	/** Why its changes could not be computed. */
	readonly message: string;
	readonly detail?: string;
}

export type ISessionChangesetOperationTarget =
	| { readonly kind: 'resource'; readonly resource: URI };

export const enum SessionChangesetOperationScope {
	Changeset = 'changeset',
	Resource = 'resource',
	Range = 'range',
}

/**
 * Execution status of a changeset operation.
 */
export const enum SessionChangesetOperationStatus {
	/** The operation is ready to be invoked. */
	Idle = 'idle',
	/** An invocation is currently in flight. */
	Running = 'running',
	/** The most recent invocation failed. */
	Error = 'error',
	/** The operation is currently disabled and cannot be invoked. */
	Disabled = 'disabled',
}

export interface ISessionChangesetOperation {
	/** Unique identifier for the operation. */
	readonly id: string;
	/** Display label for the operation. */
	readonly label: string;
	/** Optional description for the operation. */
	readonly description?: string;
	/** Optional icon for the operation. */
	readonly icon?: ThemeIcon;
	/** Optional group identifier, used to group related operations together. */
	readonly group?: string;
	/** The scopes to which this operation applies. */
	readonly scopes: SessionChangesetOperationScope[];
	/** Current execution status for this operation. */
	readonly status: SessionChangesetOperationStatus;
	/**
	 * Optional confirmation prompt to display before invoking the operation.
	 * When present, callers MUST show this message to the user (typically in
	 * a confirmation dialog) and only invoke the operation after the user
	 * accepts. The presence of this field also signals that the operation
	 * is destructive — callers SHOULD style the affirmative button
	 * accordingly. The message may contain `{0}` which will be substituted
	 * with the target resource's basename when applicable.
	 */
	readonly confirmation?: string | IMarkdownString;
}

export interface ISessionChangesetCapabilities {
	/** Whether the changeset supports review workflow. */
	readonly review?: boolean;
}

/** The branches a changeset can compare against. */
export interface ISessionChangesetBaseBranchCandidates {
	/** Full refs of the local and remote branches (for example `refs/remotes/origin/main`), as the base is recorded, most recently committed first. */
	readonly refs: readonly string[];
	/** The ref a new session of the repository records as its base, when the repository has a default branch. */
	readonly defaultRef?: string;
}

/** Changes the base branch a changeset compares against. */
export interface ISessionChangesetBaseBranchSelection {
	/** Lists the branches the changeset can compare against, without changing anything. */
	getCandidates(token: CancellationToken): Promise<ISessionChangesetBaseBranchCandidates>;
	/** Compares the changeset against `ref`, a ref from {@link getCandidates}, recorded exactly as listed. */
	setBaseBranch(ref: string): Promise<void>;
}

/**
 * A custom agent reference used by session-level selection. Mirrors the Agent
 * Host protocol's `AgentSelection` shape but lives in the sessions layer so the
 * sessions service API does not leak the protocol type to non-Agent-Host
 * consumers.
 */
export interface ISessionAgentRef {
	/** Stable agent URI (matches the contributing customization's agent ref). */
	readonly uri: string;
	/** Agent name. */
	readonly name: string;
}

export interface IChatCheckpoints {
	/** Reference to the first checkpoint in the chat. */
	readonly firstCheckpointRef: string;
	/** Reference to the last checkpoint in the chat. */
	readonly lastCheckpointRef: string;
}

export const enum ChatOriginKind {
	Tool = 'tool',
	User = 'user',
	Fork = 'fork',
	SideChat = 'sideChat',
}

export interface ISideChatSelection {
	readonly text: string;
	readonly responsePartId?: string;
}

export interface IChatOrigin {
	readonly kind: ChatOriginKind;
	/**
	 * For a chat spawned by another chat (e.g. a subagent worker chat, kind
	 * {@link ChatOriginKind.Tool}, or a {@link ChatOriginKind.Fork}), the
	 * resource of the chat that spawned it. Undefined for user-originated chats.
	 */
	readonly parentChat?: URI;
	/**
	 * For a {@link ChatOriginKind.Fork} or {@link ChatOriginKind.SideChat}, the
	 * id of the turn in {@link parentChat} the chat branched from. Undefined for
	 * other origins.
	 */
	readonly turnId?: string;
	readonly selection?: ISideChatSelection;
}

/**
 * Per-chat capabilities. Consumers gate chat-management UI (rename, archive, delete) on
 * these flags rather than on the chat's origin/provider, so the affordances are
 * offered exactly where the backing chat supports them. A worker (subagent)
 * chat, for example, is neither renameable nor deletable.
 */
export interface IChatCapabilities {
	/** Whether this chat's title can be renamed. */
	readonly canRename: boolean;
	/** Whether this chat can be archived independently of its session. */
	readonly canArchive: boolean;
	/** Whether this chat can be permanently deleted. */
	readonly canDelete: boolean;
}

/** Capabilities assumed for a chat that does not advertise its own. */
export const DEFAULT_CHAT_CAPABILITIES: IChatCapabilities = { canRename: true, canArchive: false, canDelete: true };

export type SessionCanvasExtensionSource = 'user' | 'project' | 'session' | 'plugin' | 'unknown';

/** A canvas type registered by an extension in one live chat. */
export interface ISessionCanvasDefinition {
	readonly canvasId: string;
	readonly extensionId: string;
	readonly extensionSource: SessionCanvasExtensionSource;
	readonly extensionName?: string;
	readonly displayName: string;
	readonly description: string;
	/** The canvas's icon as its host sends it, a PNG data URI. */
	readonly icon?: string;
	readonly requiresInput: boolean;
}

/** `undefined` is unsettled; an array, including an empty one, is authoritative. */
export type SessionCanvasDefinitionSnapshot = readonly ISessionCanvasDefinition[] | undefined;

/**
 * Whether a chat's model is the chat's own or one put there on its behalf. This is the only
 * question model selection asks of it: `chat.defaultModel` seeds a chat that has no model of its
 * own, and the model id alone cannot say which case this is.
 *
 * Client-local: not persisted, and it does not cross the agent-host wire.
 */
export const enum ChatModelSource {
	/** The chat's own: the user picked it, or it was restored from where the chat left off. */
	Chosen = 'chosen',
	/** Put there for the chat: inherited from the chat it was created from, or picked for it. */
	CarriedOver = 'carriedOver',
}

/**
 * A single chat within a session, produced by the sessions management layer.
 */
export interface IChat {
	/** Resource URI identifying this chat. */
	readonly resource: URI;
	/**
	 * The chat's harness identity, in the same identity space as {@link ISession.harness}.
	 * Absent means the chat uses the session's harness.
	 */
	readonly harness?: string;
	/** When the chat was created. */
	readonly createdAt: Date;

	// Reactive properties

	/** The effective workspace available to this chat. */
	readonly workspace: IObservable<ISessionWorkspace | undefined>;
	/**
	 * The working directories the chat sets itself, in place of its session's: the folders of its {@link workspace} are then
	 * its own. `undefined` or empty while it works in its session's folders. Providers that cannot tell omit the observable.
	 */
	readonly ownWorkingDirectories?: IObservable<readonly URI[] | undefined>;
	/** Chat display title (changes when auto-titled or renamed). */
	readonly title: IObservable<string>;
	/** When the chat was last updated. `undefined` while the provider resolves the exact per-chat timestamp; consumers should omit it rather than fall back to aggregate session time. */
	readonly updatedAt: IObservable<Date | undefined>;
	/** Current chat status. */
	readonly status: IObservable<SessionStatus>;
	/** File changes produced by the chat. */
	readonly changes: IObservable<readonly ISessionFileChange[]>;
	/** Changesets produced by the chat. `undefined` means they have not been published yet. */
	readonly changesets: IObservable<readonly ISessionChangeset[] | undefined>;
	/**
	 * Compact summary of the changes associated with the chat, available without
	 * loading the chat's details or changesets (e.g. for session lists). The
	 * scope is provider-defined: a provider may report only the chat's own
	 * changes, or a cumulative scope such as the whole session for a session's
	 * main chat, so consumers must not assume the counts are chat-local.
	 * Providers that cannot determine this omit the observable.
	 */
	readonly changesSummary?: IObservable<ISessionChangesSummary | undefined>;
	/** Last measured size of this chat's saved history. Reading it never loads the chat or touches the file. */
	readonly historySize?: {
		readonly bytes: IObservable<number | undefined>;
		refresh(): Promise<void>;
	};
	/**
	 * File changes produced by the chat's **last turn** only (as opposed to the
	 * cumulative chat {@link changes}). Derived from the chat's live output
	 * stream so consumers — e.g. the chat input status pills — can reflect just
	 * what the most recent request produced. Each change is classified against
	 * this session's workspace. Providers that cannot determine this omit the observable.
	 */
	readonly lastTurnChanges?: IObservable<readonly ISessionTurnFileChange[]>;
	/**
	 * The customizations the agent used or read during this chat, in the order
	 * they were first referenced and de-duplicated. Derived from the chat's live
	 * output stream. Providers that cannot determine this omit the observable.
	 */
	readonly customizations?: IObservable<readonly ISessionChatCustomization[]>;
	/** Server-published live canvases owned by this chat; undefined while membership is unknown. */
	readonly canvases?: IObservable<readonly ISessionCanvas[] | undefined>;
	/** Fires when the chat's registered canvas definitions may have changed, including when no canvas is open. */
	readonly onDidChangeCanvasDefinitions?: Event<void>;
	/** Keep canvas channels observed while this chat's session is inactive. Dispose when the external presentation closes. */
	observeCanvases?(): IDisposable;
	/** Keep {@link changesets} and their changes observed while no window shows this chat's session. Dispose when the external presentation, such as a Changes editor of the chat, closes. */
	observeChanges?(): IDisposable;
	/** Active background shells, including commands started in earlier turns. */
	readonly backgroundShells?: IObservable<readonly IChatBackgroundShell[]>;
	/** Checkpoints associated with the chat. */
	readonly checkpoints: IObservable<IChatCheckpoints | undefined>;
	/** Currently selected model identifier. */
	readonly modelId: IObservable<string | undefined>;
	/**
	 * Whether {@link modelId} is this chat's own model. Required rather than optional: an absent
	 * value is read as {@link ChatModelSource.Chosen}, which is what stops `chat.defaultModel`
	 * overwriting it, and a provider should not be able to claim that by saying nothing. A
	 * provider with no model, or one it cannot account for, states `undefined` deliberately.
	 */
	readonly modelSource: IObservable<ChatModelSource | undefined>;
	/** Currently selected mode identifier and kind. */
	readonly mode: IObservable<{ readonly id: string; readonly kind: string } | undefined>;
	/**
	 * Provider-owned icon for the source-control outcome of this chat, such as
	 * the pull request it recorded. When present, consumers show it instead of
	 * deriving an icon from the chat's workspace, which other chats may share.
	 */
	readonly completedStateIcon?: IObservable<ThemeIcon | undefined>;
	/** Whether the chat is archived. */
	readonly isArchived: IObservable<boolean>;
	/** Whether the chat has been read. */
	readonly isRead: IObservable<boolean>;
	/**
	 * Whether and how the user can interact with this chat. Providers that do
	 * not distinguish read-only chats report {@link ChatInteractivity.Full}.
	 *
	 * - {@link ChatInteractivity.Full}: the user can send messages (default).
	 * - {@link ChatInteractivity.DraftOnly}: the composer is editable, but sending is disabled.
	 * - {@link ChatInteractivity.ReadOnly}: the chat is shown but the composer is
	 *   hidden (e.g. an agent-team worker chat the user can watch but not steer).
	 * - {@link ChatInteractivity.Hidden}: the chat is an internal worker that
	 *   should not be surfaced in the UI at all; the visible session model filters
	 *   these out of the tab strip and never makes them the active chat.
	 */
	readonly interactivity: IObservable<ChatInteractivity>;
	/** Status description shown while the chat is active (e.g., current agent action). */
	readonly description: IObservable<IMarkdownString | undefined>;
	/** Timestamp of when the last agent turn ended, if any. */
	readonly lastTurnEnd: IObservable<Date | undefined>;
	/** How the chat came into existence, if provided by the backend. */
	readonly origin?: IChatOrigin;
	/**
	 * Capabilities of this chat (rename/archive/delete). Absent means the chat inherits
	 * {@link DEFAULT_CHAT_CAPABILITIES}; read via
	 * {@link getChatCapabilities}.
	 */
	readonly capabilities?: IObservable<IChatCapabilities>;
}

/** Whether the chat is a side chat spawned by the given parent chat. */
export function isSideChatOf(chat: IChat, parentChat: URI): boolean {
	return chat.origin?.kind === ChatOriginKind.SideChat
		&& !!chat.origin.parentChat
		&& isEqual(chat.origin.parentChat, parentChat);
}

export function getLargeChatHistorySize(chat: IChat, reader: IReader | undefined): string | undefined {
	const bytes = chat.historySize?.bytes.read(reader);
	return bytes !== undefined && bytes > ByteSize.GB ? ByteSize.formatSize(bytes) : undefined;
}

/** The harness a chat of `session` uses: its own, or the session's when it reports none. */
export function getChatHarness(session: Pick<ISession, 'harness'>, chat: Pick<IChat, 'harness'>): string {
	return chat.harness ?? session.harness;
}

/** Whether the chats of a session use more than one harness; the session's harness is its main chat's. */
export function hasMixedChatHarnesses(session: ISession, reader: IReader | undefined): boolean {
	const mainHarness = getChatHarness(session, session.mainChat.read(reader));
	return session.chats.read(reader).some(chat => getChatHarness(session, chat) !== mainHarness);
}

/**
 * Resolve a chat's effective capabilities. Combines the chat's own advertised
 * {@link IChat.capabilities} (falling back to {@link DEFAULT_CHAT_CAPABILITIES})
 * with the session-level invariant that a session's main chat can never be
 * archived independently or deleted — it lives and dies with the session. Pass
 * the owning session so the main-chat rule applies; omit it to read only the
 * chat's own capabilities.
 */
export function getChatCapabilities(chat: IChat, session: ISession | undefined, reader: IReader | undefined): IChatCapabilities {
	const own = chat.capabilities?.read(reader) ?? DEFAULT_CHAT_CAPABILITIES;
	if (session && isEqual(chat.resource, session.mainChat.read(reader).resource)) {
		return own.canArchive || own.canDelete ? { ...own, canArchive: false, canDelete: false } : own;
	}
	return own;
}

/**
 * A session groups one or more chats together.
 * All {@link ISessionData} fields are propagated from the primary (first) chat.
 */
export interface ISessionApplication {
	readonly id: string;
	readonly label: string;
}

export interface ISessionEnvironment {
	/** Stable identity, independent of the environment's display name. */
	readonly id: string;
	readonly label: string;
	/** Remote environments appear in the filter menu only while connected. */
	readonly isConnected?: IObservable<boolean>;
}

export interface ISession {
	/** Globally unique session ID (`providerId:localId`). */
	readonly sessionId: string;
	/** Resource URI identifying this session. */
	readonly resource: URI;
	/** Earlier provider identities whose persisted presentation state belongs to this session. */
	readonly previousIdentities?: readonly { readonly sessionId: string; readonly resource: URI }[];
	/** ID of the provider that owns this session. */
	readonly providerId: string;
	/** Session type ID (e.g., 'copilot-cli', 'copilot-cloud', 'local'). */
	readonly sessionType: string;
	/** Harness identity, independent of the session's routing type. */
	readonly harness: string;
	/** Provider-assigned environment identity: local, cloud, or a remote host identifier. */
	readonly environment: string;
	/** Creation provenance, which may hydrate after the session is discovered. */
	readonly application: IObservable<ISessionApplication>;
	/** Icon for this session. */
	readonly icon: ThemeIcon;
	/** When the session was created. */
	readonly createdAt: Date;
	/** Workspace this session operates on. */
	readonly workspace: IObservable<ISessionWorkspace | undefined>;
	/** Whether the session has a usable Git repository. Providers may refine this beyond workspace metadata. */
	readonly hasGitRepository?: IObservable<boolean>;
	/**
	 * Whether the session's isolated git worktree does not exist yet, so {@link workspace}
	 * still describes the checkout it was started from. Absent means `false`.
	 */
	readonly worktreePending?: IObservable<boolean>;
	/** Whether this is a workspace-less "quick chat". Only quick-chat-capable providers set this; absent means `false`. */
	readonly isQuickChat?: IObservable<boolean>;
	/** Whether this session is associated with an automation run. Absent means `false`. */
	readonly isAutomation?: IObservable<boolean>;
	/** Whether the automation dispatched a user-authored scheduled chat, which is listed like an ordinary session. */
	readonly isScheduledChat?: IObservable<boolean>;
	/** Whether this session is still treated as external to the current host. Absent means `false`. */
	readonly isExternal?: IObservable<boolean>;
	/** Connection state of the backing remote host. Absent when the session has no remote host. */
	readonly remoteConnectionStatus?: IObservable<SessionRemoteConnectionStatus>;
	/** Session turn that created this session, when it was created by another agent session. */
	readonly createdBySession?: IObservable<ISessionCreationReference | undefined>;
	/**
	 * A web page where the session can be followed and steered, such as its GitHub task page, which GitHub Mobile
	 * also opens in the app. Absent or `undefined` when the session has none.
	 */
	readonly webUrl?: IObservable<URI | undefined>;

	// Reactive properties

	/** Session display title (changes when auto-titled or renamed). */
	readonly title: IObservable<string>;
	/** When the session was last updated. */
	readonly updatedAt: IObservable<Date>;
	/** Current session status. */
	readonly status: IObservable<SessionStatus>;
	/**
	 * Provider-owned icon for the latest completed source-control workflow
	 * outcome of the session's main chat. When present, consumers show it
	 * instead of deriving an icon from the session's workspace.
	 */
	readonly completedStateIcon?: IObservable<ThemeIcon | undefined>;
	/** Summary of file changes produced by the session. */
	readonly changesSummary?: IObservable<ISessionChangesSummary | undefined>;
	/**
	 * The artifacts and references the agent recorded for this session (pull
	 * requests, issues, files, …). Both categories share this observable and are
	 * told apart by {@link ISessionArtifact.isArtifact}, so a consumer that
	 * surfaces only one of them must filter on that field.
	 */
	readonly artifacts?: IObservable<readonly ISessionArtifact[]>;
	/** Currently selected model identifier. */
	readonly modelId: IObservable<string | undefined>;
	readonly mode: IObservable<{ readonly id: string; readonly kind: string } | undefined>;
	/** Provider-owned permission level selected while configuring a new session. */
	readonly permissionLevel?: IObservable<string>;
	/** Provider-owned branch selected while configuring a new session. */
	readonly branch?: IObservable<string | undefined>;
	/** Whether the session is still initializing (e.g., resolving git repository). */
	readonly loading: IObservable<boolean>;
	/** Whether the first request lifecycle is in progress. Used to present a still-untitled draft as active during preparation. Absent means `false`. */
	readonly isNewSessionRequestInProgress?: IObservable<boolean>;
	readonly preparationProgress?: IObservable<ISessionPreparationProgress | undefined>;
	/** Whether the session is archived. */
	readonly isArchived: IObservable<boolean>;
	/**
	 * Whether {@link isArchived} shows an archive that the provider's host has not confirmed yet. The provider restores the
	 * session if the host rejects it, so use {@link isSessionArchiveConfirmed} before discarding the session's state. Absent
	 * means `false`.
	 */
	readonly archivePending?: IObservable<boolean>;
	/** Whether the session has been read. */
	readonly isRead: IObservable<boolean>;
	/** Status description shown while the session is active (e.g., current agent action). */
	readonly description: IObservable<IMarkdownString | undefined>;
	/** Timestamp of when the last agent turn ended, if any. */
	readonly lastTurnEnd: IObservable<Date | undefined>;
	/** The chats belonging to this session group. */
	readonly chats: IObservable<readonly IChat[]>;
	/** The main (first) chat of this session. Providers may replace it for a new session via {@link ISessionsProvider.createNewChat}. */
	readonly mainChat: IObservable<IChat>;
	/**
	 * Capabilities of this session. Observable so consumers (context keys, chat
	 * catalog) react when a provider's advertised capabilities hydrate or change
	 * after the session is first surfaced (e.g. an agent host whose root state
	 * arrives after the session's first state update).
	 */
	readonly capabilities: IObservable<ISessionCapabilities>;
	/**
	 * The changeset `changesetId` of one repository of the session's workspace (see
	 * {@link ISessionWorkspace.repositories}) on its own: its changes, operations, base branch and pull request, which
	 * follow that repository's Git state rather than the session's. Subscribed while it is observed. `undefined` when the
	 * provider has none for that repository or changeset.
	 * @param repositoryRoot The repository's root, in the client's URI space.
	 */
	getRepositoryChangeset?(repositoryRoot: URI, changesetId: string): ISessionChangeset | undefined;
}

export interface ISessionCreationReference {
	readonly session: URI;
	readonly chat?: URI;
	readonly turnId?: string;
}

/** Returns whether any chat or the session summary reports file changes. */
export function sessionHasChanges(session: ISession, reader: IReader | undefined): boolean {
	if (session.chats.read(reader).some(chat => chat.changes.read(reader).length > 0)) {
		return true;
	}
	const changesSummary = session.changesSummary?.read(reader);
	if (changesSummary !== undefined) {
		return changesSummary.files > 0;
	}
	return session.mainChat.read(reader).changes.read(reader).length > 0;
}

/**
 * Build the canonical {@link ISession.sessionId} from a provider id and
 * session resource URI.
 *
 * This is the single source of truth for the `providerId:resourceUri`
 * string format used by every sessions provider (agent-host and
 * Copilot chat sessions). Consumers that only have a provider id and a
 * resource URI (e.g. a filesystem provider reconstructing a sessionId
 * from a synthetic URI) should call this rather than rebuilding the
 * string inline.
 */
export function toSessionId(providerId: string, resource: URI): string {
	return `${providerId}:${resource.toString()}`;
}

/**
 * Capabilities declared per session.
 * Consumers check these before surfacing session-specific features in the UI.
 */
export interface ISessionCapabilities {
	/** Whether this external session can be imported without sending a message. */
	readonly supportsImport?: boolean;
	/** Whether recorded artifacts can be removed from this session. */
	readonly supportsRemoveArtifacts?: boolean;
	readonly supportsArtifactIntegrations?: boolean;
	/** Whether the owning provider permits presenting server-published canvases for this session. */
	readonly supportsCanvases?: boolean;
	/** Whether this session supports multiple chats. */
	readonly supportsMultipleChats: boolean;
	/**
	 * Whether a chat of this session can add folders to work in, and remove any folder it works in but its default
	 * folder (its first), through `ISessionsProvider.addChatFolder` and `ISessionsProvider.removeChatFolder`.
	 * Defaults to falsy when omitted.
	 */
	readonly supportsChatFolders?: boolean;
	/**
	 * Harness ids a new peer chat may choose in this session, in the same identity
	 * space as {@link ISession.harness}. Absent or empty means choosing a harness
	 * for a new peer chat is unsupported.
	 */
	readonly supportsChatHarnesses?: readonly string[];
	/** Whether chats in this session can update their read state independently. */
	readonly supportsIndependentChatReadState?: boolean;
	/**
	 * Whether this session supports forking a chat from a turn into a new peer
	 * chat. The agents-window fork gesture gates on this flag rather than on the
	 * provider id, so fork is offered exactly where the backing agent supports
	 * it. Defaults to falsy (no fork) when omitted.
	 */
	readonly supportsFork?: boolean;
	/**
	 * Whether this session supports creating a side chat from a turn (via
	 * `/btw`). Side chats inherit the source chat's model/agent and are shown
	 * as ordinary peer chats in the session's standard chat tabs, or as tabs of
	 * the Agents window's side pane while `sessions.experimental.sideChatsInSidePane`
	 * is on. Defaults to falsy (no side chat) when omitted.
	 */
	readonly supportsSideChat?: boolean;
	/**
	 * Whether this session's title can be renamed. The agents-window UI
	 * (session header inline edit, sessions-list `Rename...` action) gates
	 * editing on this flag rather than on the provider id, so that rename is
	 * offered exactly where the backing provider actually supports it.
	 * Defaults to falsy (not renameable) when omitted.
	 */
	readonly supportsRename?: boolean;
	/**
	 * Whether this session can be deleted. The agents-window sessions-list
	 * `Delete...` action gates on this flag rather than on the provider id,
	 * so delete is offered exactly where the backing provider supports it.
	 * Defaults to falsy (not deletable) when omitted.
	 */
	readonly supportsDelete?: boolean;
	/**
	 * Whether the session's underlying runtime (e.g. a cloud agent host)
	 * already runs `runOptions.runOn === 'worktreeCreated'` tasks during
	 * environment provisioning. When `true`, the agents-window
	 * client-side dispatcher must NOT run those tasks itself to avoid
	 * double-execution. Defaults to `false` for sessions backed by local
	 * or remote agent hosts, where the client is the only thing that
	 * could trigger them.
	 */
	readonly runsWorktreeCreatedTasks?: boolean;
}

/**
 * Well-known workspace group labels used by the workspace picker to bucket
 * recents and browse actions into top-level tabs. Providers contribute one
 * of these (or any custom string) on each `ISessionWorkspace` and
 * `ISessionWorkspaceBrowseAction`; the picker discovers tabs from the union
 * of contributed values.
 */
export const SESSION_WORKSPACE_GROUP_LOCAL = localize('sessionWorkspaceGroup.local', "This Computer");
export const SESSION_WORKSPACE_GROUP_GITHUB = localize('sessionWorkspaceGroup.github', "GitHub");
export const SESSION_WORKSPACE_GROUP_REMOTE = localize('sessionWorkspaceGroup.remote', "Remote");

/**
 * The fallback title for an untitled session: "New Chat" for a quick chat,
 * otherwise "New Session". Callers pass the boolean so they control how they
 * read `isQuickChat` (reader-tracked vs `.get()`).
 */
export function getUntitledSessionTitle(isQuickChat: boolean): string {
	return isQuickChat
		? localize('agentSessions.newChat', "New Chat")
		: localize('agentSessions.newSession', "New Session");
}

export interface ISessionWorkspaceBrowseOptions {
	/** Reads this target's current suggestions after authentication, without fetching session history. */
	getRecentFolders(): readonly URI[];
	readonly token: CancellationToken;
}

export interface ISessionWorkspaceBrowseAction {
	/** Display label for the browse action. */
	readonly label: string;
	/** Optional description shown alongside the label in the workspace picker. */
	readonly description?: string;
	/**
	 * Optional group label used by the workspace picker to bucket browse
	 * actions into top-level tabs (e.g. `"This Computer"`, `"Cloud"`, `"Remote"`).
	 * Providers contribute the label — the picker dynamically renders tabs
	 * for whichever values are present and filters items accordingly.
	 */
	readonly group?: string;
	/** Icon for the browse action. */
	readonly icon: ThemeIcon;
	/** The provider that owns this action. */
	readonly providerId: string;
	/**
	 * Whether the selected workspace should also be attached as prompt context.
	 * Context selections remain attached when the user chooses a different
	 * execution workspace.
	 */
	readonly attachesContext?: boolean;
	/** Whether this action can select a repository to attach as prompt context. */
	readonly supportsContextAttachment?: boolean;
	/**
	 * Execute the browse action and return the selected workspace, or undefined
	 * if cancelled. The current execution workspace is provided so context
	 * pickers can scope results to its repository.
	 */
	run(currentWorkspace?: ISessionWorkspace, options?: ISessionWorkspaceBrowseOptions): Promise<ISessionWorkspace | undefined>;
	/**
	 * Optional method to enumerate folders inline (e.g. for a phone-friendly
	 * picker that shows a folder list with search-as-you-type instead of
	 * opening a separate file dialog). Implementations should respect the
	 * cancellation token so stale queries can be aborted as the user types.
	 *
	 * @param query Case-insensitive substring filter (empty string returns the default set).
	 * @param token Cancellation token; the implementation should resolve with
	 * a partial result or empty array once cancelled.
	 */
	listFolders?(query: string, token: CancellationToken): Promise<readonly ISessionWorkspace[]>;
}

/**
 * Structural equality for arrays of {@link ISessionFileChange}. Used as an
 * `equalsFn` on the `changes` observables so that providers can re-publish a
 * freshly-built array without notifying observers when the underlying file
 * changes have not actually changed.
 */
export function sessionFileChangesEqual(a: readonly ISessionFileChange[], b: readonly ISessionFileChange[]): boolean {
	if (a === b) {
		return true;
	}

	if (a.length !== b.length) {
		return false;
	}

	for (let i = 0; i < a.length; i++) {
		const x = a[i], y = b[i];
		if (x === y) {
			continue;
		}

		if (x.insertions !== y.insertions || x.deletions !== y.deletions) {
			return false;
		}

		const xIsIChatSessionFileChange2 = isIChatSessionFileChange2(x);
		const yIsIChatSessionFileChange2 = isIChatSessionFileChange2(y);
		if (xIsIChatSessionFileChange2 !== yIsIChatSessionFileChange2) {
			return false;
		}

		const xUri = xIsIChatSessionFileChange2 ? x.uri : x.modifiedUri;
		const yUri = yIsIChatSessionFileChange2 ? y.uri : y.modifiedUri;
		if (!isEqual(xUri, yUri)) {
			return false;
		}

		const xModified = xIsIChatSessionFileChange2 ? x.modifiedUri : undefined;
		const yModified = yIsIChatSessionFileChange2 ? y.modifiedUri : undefined;
		if (!isEqual(xModified, yModified)) {
			return false;
		}

		if (!isEqual(x.originalUri, y.originalUri)) {
			return false;
		}

		if (x.reviewed !== y.reviewed) {
			return false;
		}
	}

	return true;
}

/** Structural equality for arrays of {@link ISessionTurnFileChange}. */
export function sessionTurnFileChangesEqual(a: readonly ISessionTurnFileChange[], b: readonly ISessionTurnFileChange[]): boolean {
	return sessionFileChangesEqual(a, b) && a.every((change, index) =>
		change.isOutsideWorkspace === b[index].isOutsideWorkspace &&
		isEqual(change.renamedFromUri, b[index].renamedFromUri));
}

/**
 * Structural equality for {@link IGitHubInfo}. Used as an `equalsFn` on the `gitHubInfo` observable
 * so that providers can re-publish updated info without notifying observers when the underlying GitHub
 * info has not actually changed.
 */
export function gitHubInfoEqual(a: IGitHubInfo | undefined, b: IGitHubInfo | undefined): boolean {
	if (a === b) {
		return true;
	}

	if (a === undefined || b === undefined) {
		return false;
	}

	const aIcon = a.pullRequest?.icon;
	const bIcon = b.pullRequest?.icon;

	return a.owner === b.owner &&
		a.repo === b.repo &&
		arrayEquals(a.pullRequests ?? [], b.pullRequests ?? [], (x, y) =>
			x.owner === y.owner &&
			x.repo === y.repo &&
			x.number === y.number &&
			isEqual(x.uri, y.uri) &&
			x.state === y.state &&
			x.liveState === y.liveState &&
			x.title === y.title &&
			x.recordedReferenceId === y.recordedReferenceId &&
			x.createdByThisSession === y.createdByThisSession &&
			(x.icon === y.icon || (!!x.icon && !!y.icon && ThemeIcon.isEqual(x.icon, y.icon)))) &&
		a.pullRequest?.number === b.pullRequest?.number &&
		isEqual(a.pullRequest?.uri, b.pullRequest?.uri) &&
		a.pullRequest?.state === b.pullRequest?.state &&
		a.pullRequest?.liveState === b.pullRequest?.liveState &&
		(aIcon === bIcon || (!!aIcon && !!bIcon && ThemeIcon.isEqual(aIcon, bIcon))) &&
		a.pullRequest?.title === b.pullRequest?.title &&
		a.pullRequest?.baseRefOid === b.pullRequest?.baseRefOid &&
		a.pullRequest?.headRefOid === b.pullRequest?.headRefOid &&
		arrayEquals(a.issues ?? [], b.issues ?? [], (x, y) =>
			x.owner === y.owner &&
			x.repo === y.repo &&
			x.number === y.number &&
			isEqual(x.uri, y.uri) &&
			x.title === y.title &&
			x.recordedReferenceId === y.recordedReferenceId);
}

/**
 * Structural equality for {@link ISessionWorkspace}.
 */
export function sessionWorkspaceEqual(a: ISessionWorkspace | undefined, b: ISessionWorkspace | undefined): boolean {
	if (a === b) {
		return true;
	}
	if (!a || !b
		|| !isEqual(a.uri, b.uri)
		|| a.label !== b.label
		|| a.description !== b.description
		|| a.group !== b.group
		|| !ThemeIcon.isEqual(a.icon, b.icon)
		|| !!a.typeIcon !== !!b.typeIcon
		|| (!!a.typeIcon && !!b.typeIcon && !ThemeIcon.isEqual(a.typeIcon, b.typeIcon))
		|| a.requiresWorkspaceTrust !== b.requiresWorkspaceTrust
		|| a.isVirtualWorkspace !== b.isVirtualWorkspace
		|| !sessionWorkspaceConfigEqual(a.workspaceConfig, b.workspaceConfig)
		|| a.folders.length !== b.folders.length) {
		return false;
	}
	for (let i = 0; i < a.folders.length; i++) {
		if (!sessionFolderEqual(a.folders[i], b.folders[i])) {
			return false;
		}
	}
	return true;
}

/**
 * Structural equality for {@link ISessionFolder}.
 */
export function sessionFolderEqual(a: ISessionFolder, b: ISessionFolder): boolean {
	return isEqual(a.root, b.root)
		&& isEqual(a.workingDirectory, b.workingDirectory)
		&& a.name === b.name
		&& a.description === b.description
		&& sessionGitRepositoryEqual(a.gitRepository, b.gitRepository);
}

/**
 * Structural equality for {@link ISessionGitRepository}.
 */
export function sessionGitRepositoryEqual(a: ISessionGitRepository | undefined, b: ISessionGitRepository | undefined): boolean {
	if (a === b) {
		return true;
	}
	if (!a || !b) {
		return false;
	}
	return isEqual(a.uri, b.uri)
		&& isEqual(a.workTreeUri, b.workTreeUri)
		&& a.isRepository?.get() === b.isRepository?.get()
		&& a.branchName === b.branchName
		&& a.baseBranchName === b.baseBranchName
		&& a.baseBranchRef === b.baseBranchRef
		&& a.hasGitRemote === b.hasGitRemote
		&& a.hasGitHubRemote === b.hasGitHubRemote
		&& a.upstreamBranchName === b.upstreamBranchName
		&& a.defaultBranchName === b.defaultBranchName
		&& a.defaultRemoteBranchName === b.defaultRemoteBranchName
		&& a.incomingChanges === b.incomingChanges
		&& a.outgoingChanges === b.outgoingChanges
		&& a.uncommittedChanges === b.uncommittedChanges
		&& a.hasGitOperationInProgress === b.hasGitOperationInProgress
		&& gitHubInfoEqual(a.gitHubInfo.get(), b.gitHubInfo.get());
}
