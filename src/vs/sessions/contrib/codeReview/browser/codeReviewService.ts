/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { equalsIgnoreCase } from '../../../../base/common/strings.js';
import { isDefined } from '../../../../base/common/types.js';
import { arrayEquals } from '../../../../base/common/equals.js';
import { autorun, derivedOpts, IObservable, ISettableObservable, observableValueOpts, waitForState } from '../../../../base/common/observable.js';
import { isEqual, isEqualOrParent, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IRange, Range } from '../../../../editor/common/core/range.js';
import { computeLinesDiffIfLoaded, linesDiffComputers } from '../../../../editor/common/diff/linesDiffComputers.js';
import { LineRangeMapping } from '../../../../editor/common/diff/rangeMapping.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IGitHubChangedFile, IGitHubPullRequest, IGitHubPullRequestReviewThread } from '../../../../workbench/contrib/sessions/common/github/types.js';
import { getGitHubPullRequestRefs, IChat, IGitHubPullRequestRef, isSessionArchiveConfirmed, ISessionFileChange } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IFocusedSessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { parsePRContentUri } from '../../../../workbench/contrib/sessions/common/github/utils.js';
import { PRReviewStateKind, IPRReviewState, IPRReviewComment, IPRReviewCommentTarget, ICodeReviewService } from '../../../../workbench/contrib/sessions/browser/codeReviewService.js';
import { isIChatSessionFileChange2 } from '../../../../workbench/common/chatSessionFileChange.js';

// --- Implementation ----------------------------------------------------------

interface IPRSessionReviewData {
	readonly state: ISettableObservable<IPRReviewState>;
}

function isSamePullRequest(a: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>, b: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>): boolean {
	return a.owner === b.owner && a.repo === b.repo && a.number === b.number;
}

function isSamePRReviewComment(a: IPRReviewComment, b: IPRReviewComment): boolean {
	return a.id === b.id
		&& a.body === b.body
		&& a.author === b.author
		&& isEqual(a.uri, b.uri)
		&& Range.equalsRange(a.range, b.range)
		&& isSamePullRequest(a.pullRequest, b.pullRequest);
}

function isSamePRReviewState(a: IPRReviewState, b: IPRReviewState): boolean {
	if (a.kind === PRReviewStateKind.Loaded && b.kind === PRReviewStateKind.Loaded) {
		return arrayEquals(a.comments, b.comments, isSamePRReviewComment)
			&& arrayEquals(a.incompletePullRequests, b.incompletePullRequests, isSamePullRequest);
	}
	if (a.kind === PRReviewStateKind.Error && b.kind === PRReviewStateKind.Error) {
		return a.reason === b.reason;
	}
	return a.kind === b.kind;
}

export function getPRReviewComments(pullRequest: IGitHubPullRequestRef, threads: readonly IGitHubPullRequestReviewThread[], workingDirectory: URI): IPRReviewComment[] {
	return threads.filter(thread => !thread.isResolved).map(thread => {
		const line = thread.line ?? 1;
		const firstComment = thread.comments[0];
		return {
			id: String(thread.id),
			pullRequest,
			uri: URI.joinPath(workingDirectory, thread.path),
			range: new Range(thread.startLine ?? line, 1, line, 1),
			body: firstComment?.body ?? '',
			author: firstComment?.author.login ?? '',
		};
	});
}

interface IPRReviewCommentContext {
	readonly path: string;
	readonly pullRequests: readonly IGitHubPullRequestRef[];
}

interface IActivePRReviewContext {
	readonly sessionResource: URI;
	readonly workingDirectory: URI | undefined;
	readonly pullRequests: readonly IGitHubPullRequestRef[];
}

export function commentableRightLines(patch: string): ReadonlySet<number> {
	const lines = new Set<number>();
	let rightLine: number | undefined;
	for (const patchLine of patch.split('\n')) {
		const hunk = /^@@ -\d+(?:,\d+)? \+(?<start>\d+)(?:,\d+)? @@/.exec(patchLine);
		if (hunk?.groups) {
			rightLine = Number(hunk.groups.start);
			continue;
		}
		if (rightLine === undefined || patchLine.startsWith('\\')) {
			continue;
		}
		if (patchLine.startsWith('-')) {
			continue;
		}
		if (patchLine.startsWith('+') || patchLine.startsWith(' ')) {
			lines.add(rightLine++);
		}
	}
	return lines;
}

export function mapCurrentLineToPullRequestLine(pullRequestContent: string, currentContent: string, currentLine: number): number | undefined {
	return mapCurrentRangeToPullRequestRange(pullRequestContent, currentContent, {
		startLineNumber: currentLine,
		endLineNumber: currentLine,
	})?.startLineNumber;
}

/**
 * Maps through the diff of the two contents, which needs `@vscode/diff` to be loaded (see {@link linesDiffComputers.preloadPackage}):
 * until then, and if the diff times out, nothing is mapped.
 */
export function mapCurrentRangeToPullRequestRange(
	pullRequestContent: string,
	currentContent: string,
	currentRange: Pick<IRange, 'startLineNumber' | 'endLineNumber'>,
): Pick<IRange, 'startLineNumber' | 'endLineNumber'> | undefined {
	const pullRequestLines = splitLines(pullRequestContent);
	const currentLines = splitLines(currentContent);
	const diff = computeLinesDiffIfLoaded(pullRequestLines, currentLines, {
		ignoreTrimWhitespace: false,
		maxComputationTimeMs: 1000,
		computeMoves: false,
	});
	if (!diff || diff.hitTimeout) {
		return undefined;
	}
	const unchanged = LineRangeMapping.inverse(diff.changes, pullRequestLines.length, currentLines.length);
	const mapping = unchanged.find(mapping =>
		mapping.modified.contains(currentRange.startLineNumber)
		&& mapping.modified.contains(currentRange.endLineNumber)
	);
	if (!mapping) {
		return undefined;
	}
	const lineOffset = mapping.original.startLineNumber - mapping.modified.startLineNumber;
	return {
		startLineNumber: currentRange.startLineNumber + lineOffset,
		endLineNumber: currentRange.endLineNumber + lineOffset,
	};
}

function splitLines(content: string): string[] {
	return content.split(/\r\n|\r|\n/);
}

/** The most pull requests whose changed files, and the most files whose commentable lines, are kept. */
const MAX_CACHED_PULL_REQUEST_CHANGES = 20;
const MAX_CACHED_COMMENTABLE_FILES = 50;

/**
 * The lines of a file that review comments can be added to on a pull request.
 */
interface IPRCommentableFile {
	/** The content of the file at the head commit, which the lines of the file as it is now are mapped to. */
	readonly headContent: string;
	/** The lines of {@link headContent} that the diff of the pull request includes. */
	readonly lines: ReadonlySet<number>;
}

interface IPRCommentableFileEntry {
	readonly promise: Promise<IPRCommentableFile | undefined>;
	/** Set once loaded, with no file when the pull request doesn't change it. */
	loaded?: { readonly file: IPRCommentableFile | undefined };
	failed?: boolean;
}

/**
 * Identifies the changes of a pull request, which only change with its head commit, or with the base commit that it is
 * compared with, such as when it is retargeted or an earlier commit of a stacked pull request is merged into its base.
 */
function getPullRequestChangesKey(pullRequest: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>, details: Pick<IGitHubPullRequest, 'baseRef' | 'baseSha' | 'headSha'>): string {
	return `${pullRequest.owner}/${pullRequest.repo}#${pullRequest.number} ${details.baseRef}@${details.baseSha}...${details.headSha}`;
}

function getPRReviewCommentTarget(
	pullRequest: IGitHubPullRequestRef,
	headSha: string,
	path: string,
	file: IPRCommentableFile,
	range: IRange,
	currentContent: string,
): IPRReviewCommentTarget | undefined {
	const pullRequestRange = mapCurrentRangeToPullRequestRange(file.headContent, currentContent, range);
	if (!pullRequestRange) {
		return undefined;
	}
	for (let line = pullRequestRange.startLineNumber; line <= pullRequestRange.endLineNumber; line++) {
		if (!file.lines.has(line)) {
			return undefined;
		}
	}
	const line = pullRequestRange.endLineNumber;
	const startLine = pullRequestRange.startLineNumber === line ? undefined : pullRequestRange.startLineNumber;
	return {
		pullRequest,
		commitId: headSha,
		path,
		startLine,
		line,
	};
}

export class CodeReviewService extends Disposable implements ICodeReviewService {

	declare readonly _serviceBrand: undefined;

	private readonly _prReviewBySession = new Map<string, IPRSessionReviewData>();
	/**
	 * PR review comment IDs that have been locally handled — converted to agent
	 * feedback or dismissed from the `viewUnreviewedComments` confirmation — and
	 * are therefore hidden from the PR review state (per session).
	 */
	private readonly _convertedPRCommentsBySession = new Map<string, Set<string>>();

	/** The files that pull requests change, by {@link getPullRequestChangesKey}. */
	private readonly _pullRequestChanges = new LRUCache<string, Promise<readonly IGitHubChangedFile[]>>(MAX_CACHED_PULL_REQUEST_CHANGES);
	/** The commentable lines of files, by {@link getPullRequestChangesKey} and path. */
	private readonly _commentableFiles = new LRUCache<string, IPRCommentableFileEntry>(MAX_CACHED_COMMENTABLE_FILES);
	/** Prefetches that wait for their pull requests to load, by pull request and path. */
	private readonly _pendingPrefetches = this._register(new DisposableMap<string>());

	constructor(
		@ILogService private readonly _logService: ILogService,
		@IGitHubService private readonly _gitHubService: IGitHubService,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IFocusedSessionHostService private readonly _focusedSessionHostService: IFocusedSessionHostService,
	) {
		super();
		this._registerSessionListeners();

		const activeReviewContext = derivedOpts<IActivePRReviewContext | undefined>({
			owner: this,
			equalsFn: (a, b) => a === b || !!a && !!b &&
				isEqual(a.sessionResource, b.sessionResource) &&
				isEqual(a.workingDirectory, b.workingDirectory) &&
				arrayEquals(a.pullRequests, b.pullRequests, (x, y) =>
					x.owner === y.owner && x.repo === y.repo && x.number === y.number)
		}, reader => {
			const activeSession = this._focusedSessionHostService.focusedHost.read(reader).session.read(reader);
			if (!activeSession) {
				return undefined;
			}
			const workspace = this._focusedSessionHostService.focusedHost.read(reader).chat.read(reader)?.workspace.read(reader);
			const gitHubInfo = workspace?.folders[0]?.gitRepository?.gitHubInfo.read(reader);
			return {
				sessionResource: activeSession.resource,
				workingDirectory: workspace?.folders[0]?.workingDirectory,
				pullRequests: getGitHubPullRequestRefs(gitHubInfo),
			};
		});

		this._register(autorun(reader => {
			const context = activeReviewContext.read(reader);
			for (const pullRequest of context?.pullRequests ?? []) {
				const reviewThreadsRef = reader.store.add(this._gitHubService.createPullRequestReviewThreadsModelReference(pullRequest.owner, pullRequest.repo, pullRequest.number));
				void reviewThreadsRef.object.refresh(false, { priority: 'visible' });
				reader.store.add(reviewThreadsRef.object.startPolling());
			}
		}));

		this._register(autorun(reader => {
			const context = activeReviewContext.read(reader);
			if (!context || context.pullRequests.length === 0) {
				return;
			}

			const data = this._getOrCreatePRReviewData(context.sessionResource);
			if (data.state.read(undefined).kind === PRReviewStateKind.None) {
				data.state.set({ kind: PRReviewStateKind.Loading }, undefined);
			}

			const converted = this._convertedPRCommentsBySession.get(context.sessionResource.toString());
			const comments: IPRReviewComment[] = [];
			const incompletePullRequests: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>[] = [];
			let initialRefreshCompleted = true;
			for (const pullRequest of context.pullRequests) {
				const reviewThreadsRef = reader.store.add(this._gitHubService.createPullRequestReviewThreadsModelReference(pullRequest.owner, pullRequest.repo, pullRequest.number));
				const reviewThreadsModel = reviewThreadsRef.object;
				initialRefreshCompleted = reviewThreadsModel.initialRefreshCompleted.read(reader) && initialRefreshCompleted;
				if (!reviewThreadsModel.hasLoaded.read(reader)) {
					incompletePullRequests.push(pullRequest);
				}
				const threads = reviewThreadsModel.reviewThreads.read(reader);
				if (context.workingDirectory) {
					comments.push(...getPRReviewComments(pullRequest, threads, context.workingDirectory)
						.filter(comment => !converted?.has(comment.id)));
				}
			}
			if (!initialRefreshCompleted) {
				data.state.set({ kind: PRReviewStateKind.Loading }, undefined);
				return;
			}
			data.state.set({ kind: PRReviewStateKind.Loaded, comments, incompletePullRequests }, undefined);
		}));
	}

	private _registerSessionListeners(): void {
		this._register(this._sessionsManagementService.onDidChangeSessions(e => {
			// Dispose PR review state for removed or archived sessions.
			for (const session of [...e.removed, ...e.changed.filter(s => isSessionArchiveConfirmed(s))]) {
				this._disposePRReview(session.resource);
			}
		}));
		// New-session drafts are deleted when discarded or replaced, without a session change event.
		this._register(this._sessionsManagementService.onDidDiscardNewSession(session => this._disposePRReview(session.resource)));
		this._register(this._sessionsManagementService.onDidReplaceNewDraftSession(({ from, to }) => {
			if (!isEqual(from.resource, to.resource)) {
				this._disposePRReview(from.resource);
			}
		}));
	}

	getPRReviewState(sessionResource: URI): IObservable<IPRReviewState> {
		return this._getOrCreatePRReviewData(sessionResource).state;
	}

	getPRReviewCommentPullRequests(sessionResource: URI, resource: URI): readonly IGitHubPullRequestRef[] {
		return this._getPRReviewCommentContext(sessionResource, resource)?.pullRequests ?? [];
	}

	private _getPRReviewCommentContext(sessionResource: URI, resource: URI): IPRReviewCommentContext | undefined {
		const chat = this._getFocusedChat(sessionResource);
		const workspace = chat?.workspace.get();
		const pullRequestContent = parsePRContentUri(resource);
		if (pullRequestContent) {
			// Review comments are added to the changed side of the pull request.
			if (pullRequestContent.isBase) {
				return undefined;
			}
			const { owner, repo, prNumber } = pullRequestContent;
			const sessionPullRequests = workspace?.folders
				.flatMap(folder => getGitHubPullRequestRefs(folder.gitRepository?.gitHubInfo.get()))
				.filter(pullRequest =>
					// GitHub owner and repository names are case-insensitive, and pull request changes editors lowercase them.
					equalsIgnoreCase(pullRequest.owner, owner)
					&& equalsIgnoreCase(pullRequest.repo, repo)
					&& pullRequest.number === prNumber
				) ?? [];
			return {
				path: pullRequestContent.fileName,
				// Pull request changes editors also open for pull requests the session doesn't track, such as ones linked in chat.
				pullRequests: sessionPullRequests.length ? sessionPullRequests : [{
					owner,
					repo,
					number: prNumber,
					uri: URI.from({ scheme: 'https', authority: 'github.com', path: `/${owner}/${repo}/pull/${prNumber}` }),
				}],
			};
		}
		const workspaceResource = this._resolveWorkspaceResource(resource, chat?.changes.get());
		const folder = workspace?.folders.find(folder => isEqualOrParent(workspaceResource, folder.workingDirectory));
		const path = folder ? relativePath(folder.workingDirectory, workspaceResource) : undefined;
		if (!folder || !path) {
			return undefined;
		}

		return {
			path,
			pullRequests: getGitHubPullRequestRefs(folder.gitRepository?.gitHubInfo.get())
				.filter(pullRequest => {
					const state = pullRequest.liveState ?? pullRequest.state;
					return state === undefined || state === 'open';
				}),
		};
	}

	private _getFocusedChat(sessionResource: URI): IChat | undefined {
		const activeSession = this._focusedSessionHostService.focusedHost.get().session.get();
		if (activeSession && isEqual(activeSession.resource, sessionResource)) {
			return this._focusedSessionHostService.focusedHost.get().chat.get();
		}
		return this._sessionsManagementService.getSession(sessionResource)?.mainChat.get();
	}

	async getPRReviewCommentTargets(
		sessionResource: URI,
		resource: URI,
		range: IRange,
		currentContent: string,
		pullRequest?: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>,
	): Promise<readonly IPRReviewCommentTarget[]> {
		const context = this._getPRReviewCommentContext(sessionResource, resource);
		if (!context) {
			return [];
		}

		const pullRequests = pullRequest
			? context.pullRequests.filter(candidate => candidate.owner === pullRequest.owner && candidate.repo === pullRequest.repo && candidate.number === pullRequest.number)
			: context.pullRequests;
		const targets = await Promise.all(pullRequests.map(async pullRequest => {
			const pullRequestRef = this._gitHubService.createPullRequestModelReference(pullRequest.owner, pullRequest.repo, pullRequest.number);
			try {
				await pullRequestRef.object.refresh();
				const details = pullRequestRef.object.pullRequest.get();
				if (!details) {
					return undefined;
				}
				const file = await this._getCommentableFile(pullRequest, details, context.path, true).promise;
				return file && getPRReviewCommentTarget(pullRequest, details.headSha, context.path, file, range, currentContent);
			} finally {
				pullRequestRef.dispose();
			}
		}));
		return targets.filter(target => target !== undefined);
	}

	peekPRReviewCommentTargets(sessionResource: URI, resource: URI, range: IRange, currentContent: string): readonly IPRReviewCommentTarget[] | undefined {
		const context = this._getPRReviewCommentContext(sessionResource, resource);
		if (!context) {
			return [];
		}

		const targets: IPRReviewCommentTarget[] = [];
		for (const pullRequest of context.pullRequests) {
			const pullRequestRef = this._gitHubService.createPullRequestModelReference(pullRequest.owner, pullRequest.repo, pullRequest.number);
			try {
				const details = pullRequestRef.object.pullRequest.get();
				const loaded = details && this._commentableFiles.get(`${getPullRequestChangesKey(pullRequest, details)}\n${context.path}`)?.loaded;
				if (!details || !loaded) {
					return undefined;
				}
				const target = loaded.file && getPRReviewCommentTarget(pullRequest, details.headSha, context.path, loaded.file, range, currentContent);
				if (target) {
					targets.push(target);
				}
			} finally {
				pullRequestRef.dispose();
			}
		}
		return targets;
	}

	prefetchPRReviewCommentTargets(sessionResource: URI, resource: URI): void {
		const context = this._getPRReviewCommentContext(sessionResource, resource);
		if (!context) {
			return;
		}
		for (const pullRequest of context.pullRequests) {
			const key = `${pullRequest.owner}/${pullRequest.repo}#${pullRequest.number}\n${context.path}`;
			if (this._pendingPrefetches.has(key)) {
				continue;
			}
			const pullRequestRef = this._gitHubService.createPullRequestModelReference(pullRequest.owner, pullRequest.repo, pullRequest.number);
			const details = pullRequestRef.object.pullRequest.get();
			if (details) {
				pullRequestRef.dispose();
				this._getCommentableFile(pullRequest, details, context.path, false);
				continue;
			}
			// Peeking needs the head commit too, which is only known once the pull request loads. Nothing else loads a pull
			// request that the session doesn't track, such as one opened from chat, until its diff editor next polls it.
			const cancellation = new CancellationTokenSource();
			this._pendingPrefetches.set(key, toDisposable(() => {
				cancellation.dispose(true);
				pullRequestRef.dispose();
			}));
			void pullRequestRef.object.refresh({ priority: 'visible' });
			waitForState(pullRequestRef.object.pullRequest, isDefined, undefined, cancellation.token).then(details => {
				this._pendingPrefetches.deleteAndDispose(key);
				this._getCommentableFile(pullRequest, details, context.path, false);
			}, () => {
				// Cancelled with the service.
			});
		}
	}

	/**
	 * The commentable lines of a file on a pull request at its head commit, loading them unless they are loaded or
	 * loading. Lines that failed to load are only loaded again when `retryFailed`, so that what asks for them often,
	 * like a prefetch, doesn't keep asking GitHub.
	 */
	private _getCommentableFile(pullRequest: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>, details: Pick<IGitHubPullRequest, 'baseRef' | 'baseSha' | 'headSha'>, path: string, retryFailed: boolean): IPRCommentableFileEntry {
		const changesKey = getPullRequestChangesKey(pullRequest, details);
		const key = `${changesKey}\n${path}`;
		const cached = this._commentableFiles.get(key);
		if (cached && !(cached.failed && retryFailed)) {
			return cached;
		}
		const entry: IPRCommentableFileEntry = { promise: this._loadCommentableFile(changesKey, pullRequest, details.headSha, path) };
		entry.promise.then(file => {
			entry.loaded = { file };
		}, () => {
			entry.failed = true;
		});
		this._commentableFiles.set(key, entry);
		return entry;
	}

	private async _loadCommentableFile(changesKey: string, pullRequest: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>, headSha: string, path: string): Promise<IPRCommentableFile | undefined> {
		const changedFiles = await this._getPullRequestChanges(changesKey, pullRequest);
		const patch = changedFiles.find(file => file.filename === path)?.patch;
		if (!patch) {
			return undefined;
		}
		// Lines are mapped to the head commit synchronously, with `@vscode/diff`.
		const [headContent] = await Promise.all([this._gitHubService.getFileContent(pullRequest.owner, pullRequest.repo, path, headSha), linesDiffComputers.preloadPackage()]);
		return { headContent, lines: commentableRightLines(patch) };
	}

	private _getPullRequestChanges(changesKey: string, pullRequest: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>): Promise<readonly IGitHubChangedFile[]> {
		let changes = this._pullRequestChanges.get(changesKey);
		if (!changes) {
			const pending = this._gitHubService.getPullRequestChangedFiles(pullRequest.owner, pullRequest.repo, pullRequest.number);
			// Failed requests are not kept, so that the next file asks again.
			pending.catch(() => {
				if (this._pullRequestChanges.peek(changesKey) === pending) {
					this._pullRequestChanges.delete(changesKey);
				}
			});
			this._pullRequestChanges.set(changesKey, pending);
			changes = pending;
		}
		return changes;
	}

	private _resolveWorkspaceResource(resource: URI, changes: readonly ISessionFileChange[] | undefined): URI {
		for (const change of changes ?? []) {
			const current = isIChatSessionFileChange2(change) ? change.modifiedUri ?? change.uri : change.modifiedUri;
			const candidates = isIChatSessionFileChange2(change)
				? [change.uri, change.modifiedUri, change.originalUri]
				: [change.modifiedUri, change.originalUri];
			if (candidates.some(candidate => candidate && (isEqual(candidate, resource) || candidate.fsPath === resource.fsPath))) {
				return current;
			}
		}
		return resource;
	}

	async createPRReviewComment(target: IPRReviewCommentTarget, body: string): Promise<void> {
		const { owner, repo, number } = target.pullRequest;
		const pullRequestRef = this._gitHubService.createPullRequestModelReference(owner, repo, number);
		try {
			await pullRequestRef.object.postReviewComment(body, target.commitId, target.path, target.line, target.startLine);
		} finally {
			pullRequestRef.dispose();
		}

		const reviewThreadsRef = this._gitHubService.createPullRequestReviewThreadsModelReference(owner, repo, number);
		try {
			await reviewThreadsRef.object.refresh(true);
		} finally {
			reviewThreadsRef.dispose();
		}
	}

	async resolvePRReviewThread(sessionResource: URI, threadId: string, pullRequest?: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>): Promise<void> {
		const gitHubInfo = this._getFocusedChat(sessionResource)?.workspace.get()?.folders[0]?.gitRepository?.gitHubInfo.get();
		const state = this._prReviewBySession.get(sessionResource.toString())?.state.get();
		const source = pullRequest
			?? (state?.kind === PRReviewStateKind.Loaded ? state.comments.find(comment => comment.id === threadId)?.pullRequest : undefined)
			?? getGitHubPullRequestRefs(gitHubInfo)[0];
		if (source) {
			const modelRef = this._gitHubService.createPullRequestReviewThreadsModelReference(source.owner, source.repo, source.number);
			try {
				await modelRef.object.resolveThread(threadId);
			} catch (err) {
				this._logService.warn('[CodeReviewService] Failed to resolve PR thread on GitHub:', err);
			} finally {
				modelRef.dispose();
			}
		}

		// Remove from local state regardless of GitHub success
		const data = this._prReviewBySession.get(sessionResource.toString());
		if (data) {
			const currentState = data.state.get();
			if (currentState.kind === PRReviewStateKind.Loaded) {
				const filtered = currentState.comments.filter(c => c.id !== threadId);
				data.state.set({ ...currentState, comments: filtered }, undefined);
			}
		}
	}

	markPRReviewCommentConverted(sessionResource: URI, commentId: string): void {
		this._suppressPRReviewComment(sessionResource, commentId);
	}

	dismissPRReviewComment(sessionResource: URI, commentId: string): void {
		this._suppressPRReviewComment(sessionResource, commentId);
	}

	/**
	 * Hide a PR review comment from the session's review state and remember it
	 * so the projection autorun keeps filtering it. Shared by
	 * {@link markPRReviewCommentConverted} and {@link dismissPRReviewComment}.
	 */
	private _suppressPRReviewComment(sessionResource: URI, commentId: string): void {
		const key = sessionResource.toString();
		let converted = this._convertedPRCommentsBySession.get(key);
		if (!converted) {
			converted = new Set();
			this._convertedPRCommentsBySession.set(key, converted);
		}
		converted.add(commentId);

		// Immediately filter the comment from the observable PR review state
		const data = this._prReviewBySession.get(key);
		if (data) {
			const currentState = data.state.get();
			if (currentState.kind === PRReviewStateKind.Loaded) {
				const filtered = currentState.comments.filter(c => c.id !== commentId);
				data.state.set({ ...currentState, comments: filtered }, undefined);
			}
		}
	}

	private _getOrCreatePRReviewData(sessionResource: URI): IPRSessionReviewData {
		const key = sessionResource.toString();
		let data = this._prReviewBySession.get(key);
		if (!data) {
			data = {
				// The review threads are polled, so most polls find the same comments.
				state: observableValueOpts<IPRReviewState>({ owner: this, debugName: `prReview.state.${key}`, equalsFn: isSamePRReviewState }, { kind: PRReviewStateKind.None }),
			};
			this._prReviewBySession.set(key, data);
		}
		return data;
	}

	private _disposePRReview(sessionResource: URI): void {
		const key = sessionResource.toString();
		this._convertedPRCommentsBySession.delete(key);
		this._prReviewBySession.delete(key);
	}

	override dispose(): void {
		this._prReviewBySession.clear();

		super.dispose();
	}
}
