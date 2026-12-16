/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IObservable, constObservable, derived, observableValue, runOnChange } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { Context } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { DisposableStore, ImmortalReference, IReference } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ApiRequestOptions } from '../../../../../platform/github/common/client/request.js';
import { ActiveEditorContext, IsAuxiliaryWindowContext, IsSessionsWindowContext, IsTopRightEditorGroupContext, MainEditorAreaVisibleContext } from '../../../../../workbench/common/contextkeys.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionHasChangesContext, SessionIsCreatedContext, DesktopLayoutContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { GitHubPRFetcher } from '../../../../../workbench/contrib/sessions/browser/github/fetchers/githubPRFetcher.js';
import { GitHubPullRequestReviewThreadsModel } from '../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestReviewThreadsModel.js';
import { GitHubPullRequestModel } from '../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestModel.js';
import { GitHubPullRequestState, IGitHubPRComment, IGitHubPullRequestReviewThread } from '../../../../../workbench/contrib/sessions/common/github/types.js';
import { toPRContentUri } from '../../../../../workbench/contrib/sessions/common/github/utils.js';
import { SessionChangesEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { IChat, IGitHubInfo, SessionStatus, ISession, ISessionWorkspace } from '../../../../../workbench/services/sessions/common/session.js';
import { linesDiffComputers } from '../../../../../editor/common/diff/linesDiffComputers.js';
import { commentableRightLines, mapCurrentLineToPullRequestLine, mapCurrentRangeToPullRequestRange, CodeReviewService } from '../../browser/codeReviewService.js';
import { ICodeReviewService, PRReviewStateKind } from '../../../../../workbench/contrib/sessions/browser/codeReviewService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ICreateNewChatInSessionOptions, ISendRequestOptions, ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ISessionChangesService } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import '../../browser/codeReview.contributions.js';
import { ITestSessionWithChat, stubFocusedSessionHostFromSessionsService } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IChatSessionFileChange, IChatSessionFileChange2 } from '../../../../../workbench/common/chatSessionFileChange.js';

suite('CodeReviewService', () => {

	// Lines are mapped with @vscode/diff, whose first load is real I/O.
	suiteSetup(() => linesDiffComputers.preloadPackage());
	const store = new DisposableStore();
	let instantiationService: TestInstantiationService;
	let service: ICodeReviewService;
	let gitHubService: MockGitHubService;
	let sessionsManagement: MockSessionsManagementService;

	let session: URI;

	class MockSessionsManagementService extends mock<ISessionsManagementService>() {
		private readonly _onDidChangeSessions: Emitter<ISessionsChangeEvent>;
		private readonly _activeSession: ReturnType<typeof observableValue<ITestSessionWithChat | undefined>>;
		private readonly _onDidDiscardNewSession: Emitter<ISession>;
		private readonly _onDidReplaceNewDraftSession: Emitter<{ readonly from: ISession; readonly to: ISession }>;
		override readonly onDidChangeSessions: Event<ISessionsChangeEvent>;
		override readonly onDidDiscardNewSession: Event<ISession>;
		override readonly onDidReplaceNewDraftSession: Event<{ readonly from: ISession; readonly to: ISession }>;
		readonly activeSession: IObservable<ITestSessionWithChat | undefined>;

		private readonly _sessions = new Map<string, ISession>();

		constructor(disposables: DisposableStore) {
			super();
			this._onDidChangeSessions = disposables.add(new Emitter<ISessionsChangeEvent>());
			this.onDidChangeSessions = this._onDidChangeSessions.event;
			this._onDidDiscardNewSession = disposables.add(new Emitter<ISession>());
			this.onDidDiscardNewSession = this._onDidDiscardNewSession.event;
			this._onDidReplaceNewDraftSession = disposables.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
			this.onDidReplaceNewDraftSession = this._onDidReplaceNewDraftSession.event;
			this._activeSession = observableValue<ITestSessionWithChat | undefined>('test.activeSession', undefined);
			this.activeSession = this._activeSession;
		}

		override getSession(resource: URI): ISession | undefined {
			return this._sessions.get(resource.toString());
		}

		addSession(resource: URI, changes?: readonly IChatSessionFileChange2[], archived = false): ISession {
			const initialChanges = (changes ?? []).map(c => ({ modifiedUri: c.modifiedUri ?? c.uri, originalUri: c.originalUri, insertions: c.insertions, deletions: c.deletions }));
			const changesObs = observableValue<readonly IChatSessionFileChange[]>('test.chatChanges', initialChanges);
			const isArchivedObs = observableValue<boolean>('test.isArchived', archived);
			const gitHubInfoObs = observableValue<IGitHubInfo | undefined>('test.gitHubInfo', undefined);
			const workspaceUri = URI.file('/workspace');
			const workspaceObs = observableValue<ISessionWorkspace | undefined>('test.workspace', {
				uri: workspaceUri,
				label: 'workspace',
				icon: Codicon.folder,
				folders: [{
					root: workspaceUri,
					workingDirectory: workspaceUri,
					name: 'workspace',
					description: undefined,
					gitRepository: { uri: workspaceUri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: gitHubInfoObs },
				}],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			});
			const chat = new class extends mock<IChat>() {
				override readonly resource = resource;
				override readonly workspace = workspaceObs;
				override readonly changesets = constObservable([]);
				override readonly changes = changesObs;
			}();
			const chatObs = constObservable(chat);
			const sessionData: ISession = {
				sessionId: `test:${resource.toString()}`,
				resource,
				workspace: workspaceObs,
				mainChat: chatObs,
				activeChat: chatObs,
				isArchived: isArchivedObs,
			} as unknown as ISession;
			this._sessions.set(resource.toString(), sessionData);
			return sessionData;
		}

		setGitHubInfo(resource: URI, gitHubInfo: IGitHubInfo | undefined): void {
			const session = this._sessions.get(resource.toString());
			if (session) {
				const workspace = session.workspace.get();
				const folder = workspace?.folders[0];
				if (folder) {
					(folder.gitRepository!.gitHubInfo as ReturnType<typeof observableValue<IGitHubInfo | undefined>>).set(gitHubInfo, undefined);
				}
			}
		}

		setActiveSession(session: ISession | undefined): void {
			this._activeSession.set(session as ITestSessionWithChat | undefined, undefined);
		}

		updateSessionChanges(resource: URI, changes: readonly IChatSessionFileChange2[] | undefined): void {
			const session = this._sessions.get(resource.toString());
			if (session) {
				const mappedChanges = (changes ?? []).map(c => ({ modifiedUri: c.modifiedUri ?? c.uri, originalUri: c.originalUri, insertions: c.insertions, deletions: c.deletions }));
				(session.mainChat.get().changes as ReturnType<typeof observableValue<readonly IChatSessionFileChange[]>>).set(mappedChanges, undefined);
			}
		}

		removeSession(resource: URI): void {
			this._sessions.delete(resource.toString());
		}

		override getSessions(): ISession[] {
			return [...this._sessions.values()];
		}

		fireSessionsChanged(event?: Partial<ISessionsChangeEvent>): void {
			this._onDidChangeSessions.fire({
				added: event?.added ?? [],
				removed: event?.removed ?? [],
				changed: event?.changed ?? [],
			});
		}

		fireDiscardNewSession(session: ISession): void {
			this._onDidDiscardNewSession.fire(session);
		}

		fireReplaceNewDraftSession(from: ISession, to: ISession): void {
			this._onDidReplaceNewDraftSession.fire({ from, to });
		}
	}

	class MockReviewThreadsFetcher extends mock<GitHubPRFetcher>() {
		override readonly client = upcastPartial<GitHubPRFetcher['client']>({ onDidChange: Event.None, generation: 0 });
		nextThreads: IGitHubPullRequestReviewThread[] = [];
		nextError: Error | undefined;
		getReviewThreadsGate: DeferredPromise<void> | undefined;
		getReviewThreadsCalls = 0;
		resolveThreadCalls: { threadId: string }[] = [];

		override async getReviewThreads(_owner: string, _repo: string, _prNumber: number): Promise<IGitHubPullRequestReviewThread[]> {
			this.getReviewThreadsCalls++;
			const result = this.nextThreads;
			await this.getReviewThreadsGate?.p;
			if (this.nextError) {
				throw this.nextError;
			}
			return result;
		}

		override async postReviewComment(_owner: string, _repo: string, _prNumber: number, body: string, inReplyTo: number): Promise<IGitHubPRComment> {
			return makePRComment(inReplyTo, body);
		}

		override async resolveThread(_owner: string, _repo: string, threadId: string): Promise<void> {
			this.resolveThreadCalls.push({ threadId });
		}
	}

	class MockGitHubService extends mock<IGitHubService>() {
		readonly legacyFetcher = new MockReviewThreadsFetcher();
		readonly reviewThreadsFetcher = new MockReviewThreadsFetcher();

		private readonly _reviewThreadsModels = new Map<string, GitHubPullRequestReviewThreadsModel>();
		private readonly _reviewThreadsFetchers = new Map<string, MockReviewThreadsFetcher>();

		getPullRequestCalls = 0;
		getPullRequestReviewThreadsCalls = 0;
		changedFilesRequests = 0;
		fileContentRequests = 0;
		changedFilesError: Error | undefined;
		/** Whether the details of pull requests, such as their head commits, have loaded. */
		readonly pullRequestsLoaded = observableValue('test.pullRequestsLoaded', true);
		/** The base commit that GitHub compares pull requests with. */
		readonly baseSha = observableValue('test.baseSha', 'base123');
		changedFilePatch = '@@ -3,2 +4,4 @@\n context\n+added\n+also added\n context';
		/** The priorities that pull requests were refreshed with. */
		readonly pullRequestRefreshes: ApiRequestOptions['priority'][] = [];
		readonly failingPullRequestNumbers = new Set<number>();
		readonly postedReviewComments: { owner: string; repo: string; number: number; body: string; commitId: string; path: string; startLine: number | undefined; line: number }[] = [];

		override readonly activeSessionPullRequestReviewThreadsObs: IObservable<GitHubPullRequestReviewThreadsModel | undefined>;

		constructor(sessionsManagementService: MockSessionsManagementService) {
			super();
			this._reviewThreadsFetchers.set(this._key('owner', 'repo', 1), this.reviewThreadsFetcher);

			this.activeSessionPullRequestReviewThreadsObs = derived(reader => {
				const session = sessionsManagementService.activeSession.read(reader);
				const gitHubInfo = session?.workspace.read(reader)?.folders[0]?.gitRepository?.gitHubInfo.read(reader);
				if (!gitHubInfo?.pullRequest) {
					return undefined;
				}
				return this.getReviewThreadsModel(gitHubInfo.owner, gitHubInfo.repo, gitHubInfo.pullRequest.number);
			});
		}

		getReviewThreadsFetcher(owner: string, repo: string, prNumber: number): MockReviewThreadsFetcher {
			const key = this._key(owner, repo, prNumber);
			let fetcher = this._reviewThreadsFetchers.get(key);
			if (!fetcher) {
				fetcher = new MockReviewThreadsFetcher();
				this._reviewThreadsFetchers.set(key, fetcher);
			}
			return fetcher;
		}

		getReviewThreadsModel(owner: string, repo: string, prNumber: number): GitHubPullRequestReviewThreadsModel {
			const key = this._key(owner, repo, prNumber);
			let model = this._reviewThreadsModels.get(key);
			if (!model) {
				model = store.add(new GitHubPullRequestReviewThreadsModel(owner, repo, prNumber, this.getReviewThreadsFetcher(owner, repo, prNumber), new NullLogService()));
				this._reviewThreadsModels.set(key, model);
			}
			return model;
		}

		override createPullRequestReviewThreadsModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestReviewThreadsModel> {
			this.getPullRequestReviewThreadsCalls++;
			return new ImmortalReference(this.getReviewThreadsModel(owner, repo, prNumber));
		}

		override createPullRequestModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestModel> {
			this.getPullRequestCalls++;
			const postedReviewComments = this.postedReviewComments;
			const shouldFail = this.failingPullRequestNumbers.has(prNumber);
			const pullRequestsLoaded = this.pullRequestsLoaded;
			const baseSha = this.baseSha;
			const pullRequestRefreshes = this.pullRequestRefreshes;
			return new ImmortalReference(new class extends mock<GitHubPullRequestModel>() {
				override readonly pullRequest = derived(reader => pullRequestsLoaded.read(reader) ? {
					number: prNumber,
					title: 'Test PR',
					body: '',
					state: GitHubPullRequestState.Open,
					author: { login: 'author', avatarUrl: '' },
					headRef: 'feature',
					headSha: 'abc123',
					baseRef: 'main',
					baseSha: baseSha.read(reader),
					isDraft: false,
					createdAt: '',
					updatedAt: '',
					mergedAt: undefined,
					mergeable: true,
					mergeableState: 'clean',
				} : undefined);
				override refresh(options?: ApiRequestOptions): Promise<void> {
					pullRequestRefreshes.push(options?.priority);
					return shouldFail ? Promise.reject(new Error('not found')) : Promise.resolve();
				}
				override async postReviewComment(body: string, commitId: string, path: string, line: number, startLine: number | undefined): Promise<void> {
					postedReviewComments.push({ owner, repo, number: prNumber, body, commitId, path, startLine, line });
				}
			}());
		}

		override getPullRequestChangedFiles() {
			this.changedFilesRequests++;
			if (this.changedFilesError) {
				return Promise.reject(this.changedFilesError);
			}
			return Promise.resolve([{
				filename: 'src/a.ts',
				previous_filename: undefined,
				status: 'modified' as const,
				additions: 2,
				deletions: 1,
				patch: this.changedFilePatch,
			}]);
		}

		override getFileContent(): Promise<string> {
			this.fileContentRequests++;
			return Promise.resolve([
				'one',
				'two',
				'three',
				'context',
				'added',
				'also added',
				'context',
			].join('\n'));
		}

		private _key(owner: string, repo: string, prNumber: number): string {
			return `${owner}/${repo}#${prNumber}`;
		}
	}

	setup(() => {
		instantiationService = store.add(new TestInstantiationService());

		const logService = new NullLogService();
		instantiationService.stub(ILogService, logService);

		sessionsManagement = new MockSessionsManagementService(store);
		instantiationService.stub(ISessionsManagementService, sessionsManagement);
		instantiationService.stub(ISessionsService, { activeSession: sessionsManagement.activeSession } as unknown as ISessionsService);
		stubFocusedSessionHostFromSessionsService(instantiationService);

		gitHubService = new MockGitHubService(sessionsManagement);
		instantiationService.stub(IGitHubService, gitHubService);

		service = store.add(instantiationService.createInstance(CodeReviewService));
		session = URI.parse('test://session/1');
	});

	teardown(() => {
		store.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('PR review state uses dedicated review threads model', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		gitHubService.reviewThreadsFetcher.nextThreads = [makePRThread('thread-100', 'src/a.ts', 8)];

		sessionsManagement.setActiveSession(sessionsManagement.getSession(session));
		await tick();

		const state = service.getPRReviewState(session).get();
		assert.strictEqual(state.kind, PRReviewStateKind.Loaded);
		if (state.kind === PRReviewStateKind.Loaded) {
			assert.deepStrictEqual({
				comments: state.comments.map(comment => ({ id: comment.id, prNumber: comment.pullRequest.number, uri: comment.uri.toString(), range: { start: comment.range.startLineNumber, end: comment.range.endLineNumber }, body: comment.body, author: comment.author })),
				getPullRequestCalls: gitHubService.getPullRequestCalls,
				legacyThreadRefreshes: gitHubService.legacyFetcher.getReviewThreadsCalls,
				reviewThreadRefreshes: gitHubService.reviewThreadsFetcher.getReviewThreadsCalls,
			}, {
				comments: [{ id: 'thread-100', prNumber: 1, uri: 'file:///workspace/src/a.ts', range: { start: 8, end: 10 }, body: 'Comment on src/a.ts', author: 'reviewer' }],
				getPullRequestCalls: 0,
				legacyThreadRefreshes: 0,
				reviewThreadRefreshes: 1,
			});

		}
	});

	test('PR review state does not change when a refresh finds the same comments', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		gitHubService.reviewThreadsFetcher.nextThreads = [makePRThread('thread-100', 'src/a.ts', 8)];
		sessionsManagement.setActiveSession(sessionsManagement.getSession(session));
		await tick();
		const changes: string[][] = [];
		store.add(runOnChange(service.getPRReviewState(session), state => changes.push(state.kind === PRReviewStateKind.Loaded ? state.comments.map(comment => comment.id) : [state.kind])));
		const reviewThreadsModel = gitHubService.getReviewThreadsModel('owner', 'repo', 1);

		// Polling fetches the review threads again, as new objects.
		gitHubService.reviewThreadsFetcher.nextThreads = [makePRThread('thread-100', 'src/a.ts', 8)];
		await reviewThreadsModel.refresh(true);
		gitHubService.reviewThreadsFetcher.nextThreads = [makePRThread('thread-100', 'src/a.ts', 8), makePRThread('thread-200', 'src/a.ts', 12)];
		await reviewThreadsModel.refresh(true);

		assert.deepStrictEqual(changes, [['thread-100', 'thread-200']]);
	});

	test('creates line-comment targets and posts a PR review comment', async () => {
		const workspaceResource = URI.file('/workspace/src/a.ts');
		const virtualResource = URI.parse('git:/workspace/src/a.ts?ref=head');
		sessionsManagement.addSession(session, [{
			uri: workspaceResource,
			originalUri: virtualResource,
			modifiedUri: workspaceResource,
			insertions: 1,
			deletions: 0,
		}]);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		const currentContent = [
			'one',
			'two',
			'three',
			'context',
			'added',
			'also added',
			'context',
		].join('\n');
		const pullRequests = service.getPRReviewCommentPullRequests(session, virtualResource);
		const pullRequestModelCallsAfterChoices = gitHubService.getPullRequestCalls;
		const target = (await service.getPRReviewCommentTargets(session, virtualResource, new Range(4, 1, 7, 1), currentContent))[0];
		assert.ok(target);

		await service.createPRReviewComment(target, 'Please update this.');

		assert.deepStrictEqual({
			pullRequests: pullRequests.map(pullRequest => ({
				owner: pullRequest.owner,
				repo: pullRequest.repo,
				number: pullRequest.number,
			})),
			pullRequestModelCallsAfterChoices,
			target: {
				pr: target.pullRequest.number,
				commitId: target.commitId,
				path: target.path,
				startLine: target.startLine,
				line: target.line,
			},
			outsideTargets: await service.getPRReviewCommentTargets(session, URI.file('/outside/a.ts'), new Range(1, 1, 1, 1), currentContent),
			nonDiffTargets: await service.getPRReviewCommentTargets(session, URI.file('/workspace/src/a.ts'), new Range(20, 1, 20, 1), currentContent),
			postedReviewComments: gitHubService.postedReviewComments,
			threadRefreshes: gitHubService.reviewThreadsFetcher.getReviewThreadsCalls,
		}, {
			pullRequests: [{ owner: 'owner', repo: 'repo', number: 1 }],
			pullRequestModelCallsAfterChoices: 0,
			target: {
				pr: 1,
				commitId: 'abc123',
				path: 'src/a.ts',
				startLine: 4,
				line: 7,
			},
			outsideTargets: [],
			nonDiffTargets: [],
			postedReviewComments: [{
				owner: 'owner',
				repo: 'repo',
				number: 1,
				body: 'Please update this.',
				commitId: 'abc123',
				path: 'src/a.ts',
				startLine: 4,
				line: 7,
			}],
			threadRefreshes: 1,
		});
	});

	test('resolves review comment resources from active chat changes', () => {
		const workspaceResource = URI.file('/workspace/src/a.ts');
		const virtualResource = URI.parse('git:/workspace/src/a.ts?ref=head');
		const change = {
			uri: workspaceResource,
			originalUri: virtualResource,
			modifiedUri: workspaceResource,
			insertions: 1,
			deletions: 0,
		};
		const activeSession = sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		sessionsManagement.setActiveSession(activeSession);
		const beforeChatChanges = service.getPRReviewCommentPullRequests(session, virtualResource);

		sessionsManagement.updateSessionChanges(session, [change]);

		assert.deepStrictEqual({
			beforeChatChanges: beforeChatChanges.map(pullRequest => pullRequest.number),
			withActiveChatChanges: service.getPRReviewCommentPullRequests(session, virtualResource).map(pullRequest => pullRequest.number),
		}, {
			beforeChatChanges: [],
			withActiveChatChanges: [1],
		});
	});

	test('resolves comment targets for pull request content resources', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		const resource = toPRContentUri('src/a.ts', {
			owner: 'owner',
			repo: 'repo',
			prNumber: 1,
			commitSha: 'abc123',
			isBase: false,
			status: 'modified',
		});
		const currentContent = ['one', 'two', 'three', 'context', 'added', 'also added', 'context'].join('\n');

		const pullRequests = service.getPRReviewCommentPullRequests(session, resource);
		const targets = await service.getPRReviewCommentTargets(session, resource, new Range(4, 1, 7, 1), currentContent, pullRequests[0]);

		assert.deepStrictEqual({
			pullRequests: pullRequests.map(pullRequest => pullRequest.number),
			targets: targets.map(target => ({
				path: target.path,
				startLine: target.startLine,
				line: target.line,
			})),
		}, {
			pullRequests: [1],
			targets: [{ path: 'src/a.ts', startLine: 4, line: 7 }],
		});
	});

	test('matches pull request content resources to session pull requests regardless of owner and repository casing', () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, { ...makeGitHubInfo(), owner: 'Owner', repo: 'Repo' });
		const resource = toPRContentUri('src/a.ts', { owner: 'owner', repo: 'repo', prNumber: 1, commitSha: 'abc123', isBase: false, status: 'modified' });

		assert.deepStrictEqual(service.getPRReviewCommentPullRequests(session, resource).map(pullRequest => `${pullRequest.owner}/${pullRequest.repo}#${pullRequest.number}`), ['Owner/Repo#1']);
	});

	test('offers the pull request of pull request content resources that the session does not track', () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		const resource = toPRContentUri('src/a.ts', { owner: 'other', repo: 'repo', prNumber: 7, commitSha: 'abc123', isBase: false, status: 'modified' });

		assert.deepStrictEqual(service.getPRReviewCommentPullRequests(session, resource).map(pullRequest => `${pullRequest.owner}/${pullRequest.repo}#${pullRequest.number} ${pullRequest.uri.toString()}`), ['other/repo#7 https://github.com/other/repo/pull/7']);
	});

	test('offers no pull request for the base side of pull request content resources', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		const resource = toPRContentUri('src/a.ts', { owner: 'owner', repo: 'repo', prNumber: 1, commitSha: 'base123', isBase: true, status: 'modified' });

		assert.deepStrictEqual({
			pullRequests: service.getPRReviewCommentPullRequests(session, resource),
			targets: await service.getPRReviewCommentTargets(session, resource, new Range(4, 1, 4, 1), 'context'),
		}, { pullRequests: [], targets: [] });
	});

	test('parses right-side commentable lines from a unified patch', () => {
		assert.deepStrictEqual([...commentableRightLines([
			'@@ -2,3 +4,4 @@',
			' context',
			'-removed',
			'+added',
			' context',
			'+last',
			'@@ -20 +22 @@',
			'-old',
			'+new',
		].join('\n'))], [4, 5, 6, 7, 22]);
	});

	test('resolves only the selected pull request comment target', async () => {
		const workspaceResource = URI.file('/workspace/src/a.ts');
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, {
			...makeGitHubInfo(),
			pullRequests: [1, 2].map(number => ({
				owner: 'owner',
				repo: 'repo',
				number,
				uri: URI.parse(`https://github.com/owner/repo/pull/${number}`),
			})),
		});
		gitHubService.failingPullRequestNumbers.add(2);

		const targets = await service.getPRReviewCommentTargets(
			session,
			workspaceResource,
			new Range(7, 1, 7, 1),
			['one', 'two', 'three', 'context', 'added', 'also added', 'context'].join('\n'),
			{ owner: 'owner', repo: 'repo', number: 1 },
		);

		assert.deepStrictEqual({
			targets: targets.map(target => target.pullRequest.number),
			pullRequestModelCalls: gitHubService.getPullRequestCalls,
		}, {
			targets: [1],
			pullRequestModelCalls: 1,
		});
	});

	test('peeks at comment targets once they are prefetched, which loads the pull request first, without asking GitHub again', async () => {
		const resource = URI.file('/workspace/src/a.ts');
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		const currentContent = ['one', 'two', 'three', 'context', 'added', 'also added', 'context'].join('\n');
		const peek = (startLine: number, endLine: number) => service.peekPRReviewCommentTargets(session, resource, new Range(startLine, 1, endLine, 1), currentContent)
			?.map(target => `#${target.pullRequest.number}:${target.startLine ?? target.line}-${target.line}`);

		// The editor asks for the comments of a file as it opens, which can be before the pull request has loaded, and again as it is edited.
		gitHubService.pullRequestsLoaded.set(false, undefined);
		service.prefetchPRReviewCommentTargets(session, resource);
		service.prefetchPRReviewCommentTargets(session, resource);
		await tick();
		const beforePullRequestLoads = { peek: peek(4, 7), changedFilesRequests: gitHubService.changedFilesRequests, refreshes: [...gitHubService.pullRequestRefreshes] };
		gitHubService.pullRequestsLoaded.set(true, undefined);
		await tick();
		const inDiff = peek(4, 7);
		const outsideDiff = peek(1, 1);
		const targets = await service.getPRReviewCommentTargets(session, resource, new Range(5, 1, 5, 1), currentContent);

		assert.deepStrictEqual({
			beforePullRequestLoads,
			inDiff,
			outsideDiff,
			targets: targets.map(target => `#${target.pullRequest.number}:${target.line}`),
			requests: { changedFiles: gitHubService.changedFilesRequests, fileContents: gitHubService.fileContentRequests },
		}, {
			beforePullRequestLoads: { peek: undefined, changedFilesRequests: 0, refreshes: ['visible'] },
			inDiff: ['#1:4-7'],
			outsideDiff: [],
			targets: ['#1:5'],
			requests: { changedFiles: 1, fileContents: 1 },
		});
	});

	test('loads the changes of a pull request again once the base commit that it is compared with moves', async () => {
		const resource = URI.file('/workspace/src/a.ts');
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		const currentContent = ['one', 'two', 'three', 'context', 'added', 'also added', 'context'].join('\n');
		const range = new Range(4, 1, 4, 1);

		service.prefetchPRReviewCommentTargets(session, resource);
		await tick();
		const beforeBaseMoves = service.peekPRReviewCommentTargets(session, resource, range, currentContent)?.map(target => target.line);
		// Merging an earlier commit of a stacked pull request into its base moves the merge base, which leaves the
		// changes of that commit out of the pull request, without changing its head commit or base branch.
		gitHubService.baseSha.set('base456', undefined);
		gitHubService.changedFilePatch = '@@ -5,0 +6 @@\n+also added';
		const afterBaseMoves = service.peekPRReviewCommentTargets(session, resource, range, currentContent)?.map(target => target.line);
		const targets = await service.getPRReviewCommentTargets(session, resource, range, currentContent);

		assert.deepStrictEqual({
			beforeBaseMoves,
			afterBaseMoves,
			targets: targets.map(target => target.line),
			requests: { changedFiles: gitHubService.changedFilesRequests, fileContents: gitHubService.fileContentRequests },
		}, {
			beforeBaseMoves: [4],
			afterBaseMoves: undefined,
			targets: [],
			requests: { changedFiles: 2, fileContents: 2 },
		});
	});

	test('loads the changes of a pull request that failed to prefetch again only when comment targets are asked for', async () => {
		const resource = URI.file('/workspace/src/a.ts');
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		const currentContent = ['one', 'two', 'three', 'context', 'added', 'also added', 'context'].join('\n');
		gitHubService.changedFilesError = new Error('offline');

		// The editor asks for the comments of a file often, such as as it is edited.
		service.prefetchPRReviewCommentTargets(session, resource);
		await tick();
		service.prefetchPRReviewCommentTargets(session, resource);
		await tick();
		const requestsAfterPrefetches = gitHubService.changedFilesRequests;
		gitHubService.changedFilesError = undefined;
		const targets = await service.getPRReviewCommentTargets(session, resource, new Range(5, 1, 5, 1), currentContent);

		assert.deepStrictEqual({
			requestsAfterPrefetches,
			targets: targets.map(target => `#${target.pullRequest.number}:${target.line}`),
			requests: gitHubService.changedFilesRequests,
		}, {
			requestsAfterPrefetches: 1,
			targets: ['#1:5'],
			requests: 2,
		});
	});

	test('maps unchanged current lines back to the pull request head', () => {
		assert.deepStrictEqual({
			shiftedLine: mapCurrentLineToPullRequestLine('one\ntwo\nthree', 'inserted\none\ntwo\nthree', 3),
			localOnlyLine: mapCurrentLineToPullRequestLine('one\ntwo\nthree', 'inserted\none\ntwo\nthree', 1),
			rangeAcrossLocalEdit: mapCurrentRangeToPullRequestRange('one\ntwo\nthree', 'one\ninserted\ntwo\nthree', {
				startLineNumber: 1,
				endLineNumber: 3,
			}),
		}, {
			shiftedLine: 2,
			localOnlyLine: undefined,
			rangeAcrossLocalEdit: undefined,
		});
	});

	test('PR review state combines comments from every associated pull request', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, {
			...makeGitHubInfo(),
			pullRequests: [1, 2].map(number => ({
				owner: 'owner',
				repo: 'repo',
				number,
				uri: URI.parse(`https://github.com/owner/repo/pull/${number}`),
			})),
		});
		gitHubService.getReviewThreadsFetcher('owner', 'repo', 1).nextThreads = [makePRThread('thread-100', 'src/a.ts')];
		gitHubService.getReviewThreadsFetcher('owner', 'repo', 2).nextThreads = [makePRThread('thread-200', 'src/b.ts')];

		sessionsManagement.setActiveSession(sessionsManagement.getSession(session));
		await tick();

		const state = service.getPRReviewState(session).get();
		assert.deepStrictEqual(state.kind === PRReviewStateKind.Loaded
			? state.comments.map(comment => ({ id: comment.id, prNumber: comment.pullRequest.number }))
			: state.kind, [
			{ id: 'thread-100', prNumber: 1 },
			{ id: 'thread-200', prNumber: 2 },
		]);
	});

	test('PR review state stays loading until every pull request completes its initial refresh', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, {
			...makeGitHubInfo(),
			pullRequests: [1, 2].map(number => ({
				owner: 'owner',
				repo: 'repo',
				number,
				uri: URI.parse(`https://github.com/owner/repo/pull/${number}`),
			})),
		});
		const firstFetcher = gitHubService.getReviewThreadsFetcher('owner', 'repo', 1);
		const secondFetcher = gitHubService.getReviewThreadsFetcher('owner', 'repo', 2);
		firstFetcher.nextThreads = [makePRThread('thread-100', 'src/a.ts')];
		secondFetcher.nextThreads = [makePRThread('thread-200', 'src/b.ts')];
		firstFetcher.getReviewThreadsGate = new DeferredPromise<void>();
		secondFetcher.getReviewThreadsGate = new DeferredPromise<void>();

		sessionsManagement.setActiveSession(sessionsManagement.getSession(session));
		await tick();
		const beforeRefresh = service.getPRReviewState(session).get().kind;

		firstFetcher.getReviewThreadsGate.complete();
		await tick();
		const afterFirstRefresh = service.getPRReviewState(session).get().kind;

		secondFetcher.getReviewThreadsGate.complete();
		await tick();
		const afterAllRefreshes = service.getPRReviewState(session).get();

		assert.deepStrictEqual({
			beforeRefresh,
			afterFirstRefresh,
			afterAllRefreshes: afterAllRefreshes.kind === PRReviewStateKind.Loaded
				? afterAllRefreshes.comments.map(comment => ({ id: comment.id, prNumber: comment.pullRequest.number }))
				: afterAllRefreshes.kind,
		}, {
			beforeRefresh: PRReviewStateKind.Loading,
			afterFirstRefresh: PRReviewStateKind.Loading,
			afterAllRefreshes: [
				{ id: 'thread-100', prNumber: 1 },
				{ id: 'thread-200', prNumber: 2 },
			],
		});
	});

	test('PR review state exposes healthy comments when another pull request fails to load', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, {
			...makeGitHubInfo(),
			pullRequests: [1, 2].map(number => ({
				owner: 'owner',
				repo: 'repo',
				number,
				uri: URI.parse(`https://github.com/owner/repo/pull/${number}`),
			})),
		});
		gitHubService.getReviewThreadsFetcher('owner', 'repo', 1).nextThreads = [makePRThread('thread-100', 'src/a.ts')];
		gitHubService.getReviewThreadsFetcher('owner', 'repo', 2).nextError = new Error('not found');

		sessionsManagement.setActiveSession(sessionsManagement.getSession(session));
		await tick();

		const state = service.getPRReviewState(session).get();
		assert.deepStrictEqual(state.kind === PRReviewStateKind.Loaded
			? {
				comments: state.comments.map(comment => ({ id: comment.id, prNumber: comment.pullRequest.number })),
				incompletePullRequests: state.incompletePullRequests.map(pullRequest => pullRequest.number),
			}
			: state.kind, {
			comments: [{ id: 'thread-100', prNumber: 1 }],
			incompletePullRequests: [2],
		});
	});

	test('resolvePRReviewThread uses dedicated review threads model', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());

		await service.resolvePRReviewThread(session, 'thread-100');

		assert.deepStrictEqual({
			getPullRequestCalls: gitHubService.getPullRequestCalls,
			getPullRequestReviewThreadsCalls: gitHubService.getPullRequestReviewThreadsCalls,
			legacyResolveThreadCalls: gitHubService.legacyFetcher.resolveThreadCalls,
			reviewResolveThreadCalls: gitHubService.reviewThreadsFetcher.resolveThreadCalls,
		}, {
			getPullRequestCalls: 0,
			getPullRequestReviewThreadsCalls: 1,
			legacyResolveThreadCalls: [],
			reviewResolveThreadCalls: [{ threadId: 'thread-100' }],
		});
	});

	test('dismissPRReviewComment filters the comment from the loaded review state', async () => {
		sessionsManagement.addSession(session);
		sessionsManagement.setGitHubInfo(session, makeGitHubInfo());
		gitHubService.reviewThreadsFetcher.nextThreads = [makePRThread('thread-100', 'src/a.ts'), makePRThread('thread-200', 'src/b.ts')];

		sessionsManagement.setActiveSession(sessionsManagement.getSession(session));
		await tick();
		await gitHubService.getReviewThreadsModel('owner', 'repo', 1).refresh();
		await tick();

		service.dismissPRReviewComment(session, 'thread-100');

		const state = service.getPRReviewState(session).get();
		assert.deepStrictEqual(
			state.kind === PRReviewStateKind.Loaded ? state.comments.map(c => c.id) : state.kind,
			['thread-200'],
		);
	});

	test('PR review state is released for discarded and replaced new-session drafts', () => {
		const discarded = sessionsManagement.addSession(URI.parse('test://session/discarded'));
		const replaced = sessionsManagement.addSession(URI.parse('test://session/replaced'));
		const replacement = sessionsManagement.addSession(URI.parse('test://session/replacement'));
		const states = [discarded, replaced, replacement].map(draft => service.getPRReviewState(draft.resource));

		sessionsManagement.fireDiscardNewSession(discarded);
		sessionsManagement.fireReplaceNewDraftSession(replaced, replacement);

		assert.deepStrictEqual([discarded, replaced, replacement].map((draft, index) => service.getPRReviewState(draft.resource) === states[index]), [false, false, true]);
	});
});

suite('Code Review Contributions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('Run Code Review is the first primary action of the Changes editor header', () => {
		const headerItem = MenuRegistry.getMenuItems(Menus.SessionsEditorHeaderSecondary)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'sessions.codeReview.run');

		assert.ok(headerItem, 'expected Run Code Review in the Changes editor header');
		const when = headerItem.when?.serialize() ?? '';
		const enablementContext = new Context(1, null);
		enablementContext.setValue(ChatContextKeys.hasAgentSessionChanges.key, false);
		enablementContext.setValue(SessionHasChangesContext.key, true);
		const enabledFromSessionChanges = headerItem.command.precondition?.evaluate(enablementContext);
		enablementContext.setValue(ChatContextKeys.hasAgentSessionChanges.key, true);
		enablementContext.setValue(SessionHasChangesContext.key, false);
		assert.deepStrictEqual({
			tabRowActions: MenuRegistry.getMenuItems(Menus.SessionsEditorTitle)
				.filter(isIMenuItem)
				.filter(item => item.command.id === 'sessions.codeReview.run')
				.map(item => item.command.id),
			group: headerItem.group,
			order: headerItem.order,
			enabledFromSessionChanges,
			enabledFromChatChanges: headerItem.command.precondition?.evaluate(enablementContext),
			hasSessionsWindowGate: when.includes(IsSessionsWindowContext.key),
			hasActiveEditorGate: when.includes(ActiveEditorContext.key) && when.includes(SessionChangesEditorInput.EDITOR_ID),
			hasDesktopLayoutGate: when.includes(DesktopLayoutContext.key),
			hasAuxiliaryWindowGate: when.includes(IsAuxiliaryWindowContext.key),
			hasTopRightEditorGroupGate: when.includes(IsTopRightEditorGroupContext.key),
			hasChangesGate: when.includes(SessionHasChangesContext.key),
			hasCreatedGate: when.includes(SessionIsCreatedContext.key),
			hasEditorAreaVisibleGate: when.includes(MainEditorAreaVisibleContext.key),
		}, {
			tabRowActions: [],
			group: 'navigation',
			order: 10,
			enabledFromSessionChanges: true,
			enabledFromChatChanges: true,
			hasSessionsWindowGate: true,
			hasActiveEditorGate: true,
			hasDesktopLayoutGate: true,
			// It shows in the editor area of a chat window too; the Agents window's editor windows do not show the menu.
			hasAuxiliaryWindowGate: false,
			hasTopRightEditorGroupGate: true,
			hasChangesGate: true,
			hasCreatedGate: true,
			hasEditorAreaVisibleGate: false,
		});
	});

	test('Run Code Review resolves a Changes editor resource to its owning session', async () => {
		const sessionResource = URI.parse('session:test');
		const editorResource = URI.parse('changes-multi-diff-source:test');
		const session = {
			resource: sessionResource,
			capabilities: constObservable({ supportsMultipleChats: true }),
			status: constObservable(SessionStatus.Untitled),
		} as ISession;
		let sentQuery: string | undefined;
		const testInstantiationService = store.add(new TestInstantiationService());
		testInstantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override getSession(resource: URI): ISession | undefined {
				return resource.toString() === sessionResource.toString() ? session : undefined;
			}
			override async sendNewChatRequest(_session: ISession, options: ISendRequestOptions): Promise<void> {
				sentQuery = options.query;
			}
		});
		testInstantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() { });
		stubFocusedSessionHostFromSessionsService(testInstantiationService);
		testInstantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() { });
		testInstantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
			override getSessionResource(resource: URI): URI | undefined {
				return resource.toString() === editorResource.toString() ? sessionResource : undefined;
			}
		});
		const command = CommandsRegistry.getCommand('sessions.codeReview.run');
		assert.ok(command);

		await testInstantiationService.invokeFunction((accessor: ServicesAccessor) => command.handler(accessor, editorResource));

		assert.strictEqual(sentQuery, '/code-review');
	});
	test('Run Code Review sends into a new chat of an existing multi-chat session', async () => {
		const sessionResource = URI.parse('session:existing');
		const session = {
			resource: sessionResource,
			capabilities: constObservable({ supportsMultipleChats: true }),
			status: constObservable(SessionStatus.Completed),
		} as ISession;
		const newChat = { resource: URI.parse('chat:new') } as IChat;
		const calls: string[] = [];
		const testInstantiationService = store.add(new TestInstantiationService());
		testInstantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override getSession(): ISession | undefined {
				return session;
			}
			override async sendNewChatRequest(): Promise<void> {
				throw new Error('Cannot start a session that is no longer pending');
			}
			override async createNewChatInSession(_session: ISession, options?: ICreateNewChatInSessionOptions): Promise<IChat | undefined> {
				calls.push(`createNewChatInSession:forceNew=${options?.forceNew}`);
				return newChat;
			}
			override async sendRequest(_session: ISession, chat: IChat, options: ISendRequestOptions): Promise<void> {
				calls.push(`sendRequest:${chat.resource.toString()}:${options.query}`);
			}
		});
		testInstantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() { });
		stubFocusedSessionHostFromSessionsService(testInstantiationService);
		testInstantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() { });
		testInstantiationService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
			override getSessionResource(): URI | undefined {
				return undefined;
			}
		});
		const command = CommandsRegistry.getCommand('sessions.codeReview.run');
		assert.ok(command);

		await testInstantiationService.invokeFunction((accessor: ServicesAccessor) => command.handler(accessor, sessionResource));

		assert.deepStrictEqual(calls, ['createNewChatInSession:forceNew=true', 'sendRequest:chat:new:/code-review']);
	});
});

function makeGitHubInfo(prNumber = 1): IGitHubInfo {
	return {
		owner: 'owner',
		repo: 'repo',
		pullRequest: {
			number: prNumber,
			uri: URI.parse(`https://github.com/owner/repo/pull/${prNumber}`),
		},
	};
}

function makePRThread(id: string, path: string, startLine?: number): IGitHubPullRequestReviewThread {
	return {
		id,
		isResolved: false,
		path,
		startLine,
		line: 10,
		comments: [makePRComment(100, `Comment on ${path}`, id)],
	};
}

function makePRComment(id: number, body: string, threadId: string = String(id)): IGitHubPRComment {
	return {
		id,
		body,
		author: { login: 'reviewer', avatarUrl: '' },
		createdAt: '2024-01-01T00:00:00Z',
		updatedAt: '2024-01-01T00:00:00Z',
		path: undefined,
		line: undefined,
		threadId,
		inReplyToId: undefined,
	};
}

function tick(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}
