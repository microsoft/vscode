/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { type IReference } from '../../../../../base/common/lifecycle.js';
import { autorun, ISettableObservable, observableValue, type IObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentMergeSettingId } from '../../../../../platform/agentHost/common/agentMerge.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IAgentHostSessionsProvider, IAgentMergeClientState } from '../../common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../../browser/sessionsProvidersService.js';
import { SessionAgentMergeService } from '../../browser/sessionAgentMerge.js';
import { ISessionsProvider } from '../../common/sessionsProvider.js';
import { IGitHubService } from '../../browser/github/githubService.js';
import { GitHubPullRequestCIModel } from '../../browser/github/models/githubPullRequestCIModel.js';
import { GitHubPullRequestModel } from '../../browser/github/models/githubPullRequestModel.js';
import { GitHubPullRequestReviewThreadsModel } from '../../browser/github/models/githubPullRequestReviewThreadsModel.js';
import { GitHubCIOverallStatus, GitHubPullRequestState, IGitHubPullRequest, IGitHubPullRequestReviewThread } from '../../common/github/types.js';
import { ISession, IGitHubInfo, ISessionArtifact, SessionArtifactKind, SessionStatus } from '../../../../services/sessions/common/session.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { BlockedSessionReason, BlockedSessions } from '../../browser/blockedSessions.js';

suite('BlockedSessions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(sessions: TestSession[], gitHubService: TestGitHubService) {
		const management = new TestSessionsManagementService(sessions as unknown as ISession[]);
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const provider: ISessionsProvider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = 'local-agent-host';
			override readonly onDidChangeSessions = Event.None;
			override readonly onDidChangeSessionConfig = Event.None;
			override getAgentMergeClientStateObservable(sessionId: string) {
				return sessions.find(session => session.sessionId === sessionId)!.agentMergeState;
			}
		};
		const providers = new class extends mock<ISessionsProvidersService>() {
			override readonly onDidChangeProviders = Event.None;
			override getProvider<T extends ISessionsProvider>(providerId: string): T | undefined {
				return providerId === provider.id ? provider as T : undefined;
			}
		};
		const service = store.add(new BlockedSessions(management as unknown as ISessionsManagementService, gitHubService as unknown as IGitHubService, new NullLogService(), new SessionAgentMergeService(providers, configuration)));
		// Keep the derived live so per-session model references are actually read.
		store.add(autorun(reader => { service.blockedSessions.read(reader); }));
		return { service, management, configuration };
	}

	function blockedIds(service: BlockedSessions): string[] {
		return service.blockedSessions.get().map(s => s.sessionId);
	}

	function blockedReasons(service: BlockedSessions): Array<[string, BlockedSessionReason]> {
		return service.blockedSessionsWithReasons.get().map((b): [string, BlockedSessionReason] => [b.session.sessionId, b.reason]);
	}

	function blockedOccurrences(service: BlockedSessions): string[] {
		return service.blockedSessionsWithReasons.get().map(blocked => blocked.occurrenceId);
	}

	test('session needing input is blocked', () => {
		const session = new TestSession('s1', SessionStatus.NeedsInput);
		const { service } = createService([session], new TestGitHubService());
		assert.deepStrictEqual(blockedIds(service), ['s1']);
	});

	test('in-progress, completed (no PR) and archived sessions are not blocked', () => {
		const inProgress = new TestSession('inprogress', SessionStatus.InProgress);
		const completed = new TestSession('completed', SessionStatus.Completed);
		const archived = new TestSession('archived', SessionStatus.NeedsInput, { archived: true });
		const { service } = createService([inProgress, completed, archived], new TestGitHubService());
		assert.deepStrictEqual(blockedIds(service), []);
	});

	test('completed session with failing CI checks is blocked', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 7, openPullRequest(7, 'sha7'));
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
		const session = new TestSession('ci', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 7 } });
		const { service } = createService([session], gitHub);
		assert.deepStrictEqual(blockedIds(service), ['ci']);
	});

	test('CI failure occurrence identifies the failing commit', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 7, openPullRequest(7, 'sha7'));
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
		const session = new TestSession('ci', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 7 } });
		const { service } = createService([session], gitHub);
		assert.deepStrictEqual(blockedOccurrences(service), [`${BlockedSessionReason.FailingCI}:sha7`]);
	});

	test('failing CI of a pull request recorded as an artifact of another repository blocks the session', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 7, openPullRequest(7, 'sha7'));
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Success);
		gitHub.setPullRequest('owner', 'dependency', 3, openPullRequest(3, 'sha3'));
		gitHub.setCIStatus('owner', 'dependency', 3, 'sha3', GitHubCIOverallStatus.Failure);
		const session = new TestSession('ci', SessionStatus.Completed, {
			pr: { owner: 'owner', repo: 'repo', number: 7 },
			recordedPullRequests: ['https://github.com/owner/dependency/pull/3'],
		});
		const { service } = createService([session], gitHub);
		assert.deepStrictEqual(blockedOccurrences(service), [`${BlockedSessionReason.FailingCI}:sha3`]);
	});

	test('Agent Merge fixing the session folder\'s CI leaves failing CI of a recorded pull request of another repository blocking', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 7, openPullRequest(7, 'sha7'));
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
		gitHub.setPullRequest('owner', 'dependency', 3, openPullRequest(3, 'sha3'));
		gitHub.setCIStatus('owner', 'dependency', 3, 'sha3', GitHubCIOverallStatus.Failure);
		const session = new TestSession('ci', SessionStatus.Completed, {
			pr: { owner: 'owner', repo: 'repo', number: 7 },
			recordedPullRequests: ['https://github.com/owner/dependency/pull/3'],
		});
		const { service } = createService([session], gitHub);
		const withoutAgentMerge = blockedOccurrences(service);
		session.agentMergeState.set({ enabled: true }, undefined);

		assert.deepStrictEqual({ withoutAgentMerge, withAgentMerge: blockedOccurrences(service) }, {
			withoutAgentMerge: [`${BlockedSessionReason.FailingCI}:sha7,sha3`],
			withAgentMerge: [`${BlockedSessionReason.FailingCI}:sha3`],
		});
	});

	test('reports CI failures independently while preserving the input-needed blocked reason', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 7, openPullRequest(7, 'sha7'));
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
		const session = new TestSession('both', SessionStatus.NeedsInput, { pr: { owner: 'owner', repo: 'repo', number: 7 } });
		const { service } = createService([session], gitHub);
		const failingCI: string[][] = [];
		store.add(autorun(reader => {
			failingCI.push(service.failingCISessions.read(reader).map(session => session.sessionId));
		}));

		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Success);
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
		session.agentMergeState.set({ enabled: true }, undefined);
		session.agentMergeState.set({ enabled: true, overrides: { fixCI: false } }, undefined);

		assert.deepStrictEqual({
			failingCI,
			blocked: blockedReasons(service),
			released: gitHub.releasedModels,
		}, {
			failingCI: [['both'], [], ['both'], [], ['both']],
			blocked: [['both', BlockedSessionReason.NeedsInput]],
			released: [],
		});
	});

	for (const { name, status, archived, pullRequest } of [
		{ name: 'in-progress', status: SessionStatus.InProgress, archived: false, pullRequest: openPullRequest(7, 'sha7') },
		{ name: 'archived', status: SessionStatus.NeedsInput, archived: true, pullRequest: openPullRequest(7, 'sha7') },
		{ name: 'draft PR', status: SessionStatus.NeedsInput, archived: false, pullRequest: { ...openPullRequest(7, 'sha7'), isDraft: true } },
		{ name: 'closed PR', status: SessionStatus.NeedsInput, archived: false, pullRequest: { ...openPullRequest(7, 'sha7'), state: GitHubPullRequestState.Closed } },
		{ name: 'merged PR', status: SessionStatus.NeedsInput, archived: false, pullRequest: { ...openPullRequest(7, 'sha7'), state: GitHubPullRequestState.Merged } },
	]) {
		test(`excludes ${name} sessions from independent CI eligibility`, () => {
			const gitHub = new TestGitHubService();
			gitHub.setPullRequest('owner', 'repo', 7, pullRequest);
			gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
			const session = new TestSession('excluded', status, { archived, pr: { owner: 'owner', repo: 'repo', number: 7 } });
			const { service } = createService([session], gitHub);
			store.add(autorun(reader => { service.failingCISessions.read(reader); }));

			assert.deepStrictEqual(service.failingCISessions.get(), []);
		});
	}

	test('keeps independent CI models across recomputes and releases them when no longer observed', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 7, openPullRequest(7, 'sha7'));
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
		const session = new TestSession('both', SessionStatus.NeedsInput, { pr: { owner: 'owner', repo: 'repo', number: 7 } });
		const { service, management } = createService([session], gitHub);
		const observer = store.add(autorun(reader => { service.failingCISessions.read(reader); }));

		management.fireDidChangeSessions();
		const beforeDisposal = {
			failingCI: service.failingCISessions.get().map(session => session.sessionId),
			released: [...gitHub.releasedModels],
		};
		observer.dispose();

		assert.deepStrictEqual({ beforeDisposal, released: gitHub.releasedModels }, {
			beforeDisposal: { failingCI: ['both'], released: [] },
			released: ['owner/repo/7', 'owner/repo/7/sha7'],
		});
	});

	test('CI blocking reacts to per-session Agent Merge enablement and Fix CI overrides', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 7, openPullRequest(7, 'sha7'));
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
		const session = new TestSession('ci', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 7 } });
		const otherSession = new TestSession('other', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 7 } });
		const { service } = createService([session, otherSession], gitHub);
		const blocked = [blockedIds(service)];
		for (const state of [
			{ enabled: true },
			{ enabled: true, overrides: { fixCI: false } },
			{ enabled: true, overrides: { fixCI: true } },
			{ enabled: false },
		]) {
			session.agentMergeState.set(state, undefined);
			blocked.push(blockedIds(service));
		}
		assert.deepStrictEqual({ blocked, released: gitHub.releasedModels }, {
			blocked: [['ci', 'other'], ['other'], ['ci', 'other'], ['other'], ['ci', 'other']],
			released: [],
		});
	});

	test('CI blocking reacts to the global Fix CI setting and respects session overrides', async () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 7, openPullRequest(7, 'sha7'));
		gitHub.setCIStatus('owner', 'repo', 7, 'sha7', GitHubCIOverallStatus.Failure);
		const session = new TestSession('ci', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 7 } });
		session.agentMergeState.set({ enabled: true }, undefined);
		const { service, configuration } = createService([session], gitHub);
		const blocked = [blockedIds(service)];
		for (const fixCI of [false, true, false]) {
			await configuration.setUserConfiguration(AgentMergeSettingId.FixCI, fixCI);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
				affectsConfiguration: key => key === AgentMergeSettingId.FixCI,
			}));
			blocked.push(blockedIds(service));
		}
		session.agentMergeState.set({ enabled: true, overrides: { fixCI: true } }, undefined);
		blocked.push(blockedIds(service));
		assert.deepStrictEqual(blocked, [[], ['ci'], [], ['ci'], []]);
	});

	test('Agent Merge does not hide sessions needing input', () => {
		const session = new TestSession('input', SessionStatus.NeedsInput);
		session.agentMergeState.set({ enabled: true }, undefined);
		const { service } = createService([session], new TestGitHubService());
		assert.deepStrictEqual(blockedReasons(service), [['input', BlockedSessionReason.NeedsInput]]);
	});

	test('completed session with unresolved PR comments is not blocked', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 8, openPullRequest(8, 'sha8'));
		gitHub.setReviewThreads('owner', 'repo', 8, [{ isResolved: false } as IGitHubPullRequestReviewThread]);
		const session = new TestSession('comments', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 8 } });
		const { service } = createService([session], gitHub);
		assert.deepStrictEqual(blockedIds(service), []);
	});

	test('in-progress session with failing CI is not blocked', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 9, openPullRequest(9, 'sha9'));
		gitHub.setCIStatus('owner', 'repo', 9, 'sha9', GitHubCIOverallStatus.Failure);
		const session = new TestSession('busy', SessionStatus.InProgress, { pr: { owner: 'owner', repo: 'repo', number: 9 } });
		const { service } = createService([session], gitHub);
		assert.deepStrictEqual(blockedIds(service), []);
	});

	test('completed session with passing CI and resolved comments is not blocked', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 10, openPullRequest(10, 'sha10'));
		gitHub.setCIStatus('owner', 'repo', 10, 'sha10', GitHubCIOverallStatus.Success);
		gitHub.setReviewThreads('owner', 'repo', 10, [{ isResolved: true } as IGitHubPullRequestReviewThread]);
		const session = new TestSession('clean', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 10 } });
		const { service } = createService([session], gitHub);
		assert.deepStrictEqual(blockedIds(service), []);
	});

	test('blocked sessions update reactively when status changes', () => {
		const session = new TestSession('reactive', SessionStatus.Completed);
		const { service } = createService([session], new TestGitHubService());
		assert.deepStrictEqual(blockedIds(service), []);
		session.setStatus(SessionStatus.NeedsInput);
		assert.deepStrictEqual(blockedIds(service), ['reactive']);
	});

	test('blocked sessions are sorted most-recently-updated first', () => {
		const older = new TestSession('older', SessionStatus.NeedsInput, { updatedAt: new Date(1000) });
		const newer = new TestSession('newer', SessionStatus.NeedsInput, { updatedAt: new Date(5000) });
		const { service } = createService([older, newer], new TestGitHubService());
		assert.deepStrictEqual(blockedIds(service), ['newer', 'older']);
	});

	test('reports the reason each session is blocked', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 20, openPullRequest(20, 'sha20'));
		gitHub.setCIStatus('owner', 'repo', 20, 'sha20', GitHubCIOverallStatus.Failure);
		gitHub.setPullRequest('owner', 'repo', 21, openPullRequest(21, 'sha21'));
		gitHub.setReviewThreads('owner', 'repo', 21, [{ isResolved: false } as IGitHubPullRequestReviewThread]);
		const needsInput = new TestSession('needsinput', SessionStatus.NeedsInput, { updatedAt: new Date(3000) });
		const failingCI = new TestSession('failingci', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 20 }, updatedAt: new Date(2000) });
		const comments = new TestSession('comments', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 21 }, updatedAt: new Date(1000) });
		const { service } = createService([needsInput, failingCI, comments], gitHub);
		assert.deepStrictEqual(blockedReasons(service), [
			['needsinput', BlockedSessionReason.NeedsInput],
			['failingci', BlockedSessionReason.FailingCI],
		]);
	});

	test('failing CI still blocks sessions with unresolved comments', () => {
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 22, openPullRequest(22, 'sha22'));
		gitHub.setCIStatus('owner', 'repo', 22, 'sha22', GitHubCIOverallStatus.Failure);
		gitHub.setReviewThreads('owner', 'repo', 22, [{ isResolved: false } as IGitHubPullRequestReviewThread]);
		const session = new TestSession('both', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 22 } });
		const { service } = createService([session], gitHub);
		assert.deepStrictEqual(blockedReasons(service), [['both', BlockedSessionReason.FailingCI]]);
	});

	test('keeps the pull request and CI models referenced across recomputes', () => {
		// Sessions change constantly (opening a session, a status tick, ...) and each
		// change recomputes the blocked set. Releasing the shared, ref-counted GitHub
		// models while doing so would dispose them and report the session as
		// unblocked until the data was fetched again - which silently discards the
		// acknowledgement the user made for that very CI failure.
		const gitHub = new TestGitHubService();
		gitHub.setPullRequest('owner', 'repo', 30, openPullRequest(30, 'sha30'));
		gitHub.setCIStatus('owner', 'repo', 30, 'sha30', GitHubCIOverallStatus.Failure);
		const session = new TestSession('ci', SessionStatus.Completed, { pr: { owner: 'owner', repo: 'repo', number: 30 } });
		const { service, management } = createService([session], gitHub);
		assert.deepStrictEqual(blockedIds(service), ['ci']);

		management.fireDidChangeSessions();

		assert.deepStrictEqual({ blocked: blockedIds(service), released: gitHub.releasedModels }, { blocked: ['ci'], released: [] });
	});
});

function openPullRequest(number: number, headSha: string): IGitHubPullRequest {
	return { number, headSha, isDraft: false, state: GitHubPullRequestState.Open } as unknown as IGitHubPullRequest;
}

interface ITestSessionOptions {
	readonly archived?: boolean;
	readonly pr?: { owner: string; repo: string; number: number };
	/** Links of GitHub pull requests recorded as artifacts of the session. */
	readonly recordedPullRequests?: readonly string[];
	readonly updatedAt?: Date;
}

class TestSession {
	readonly providerId = 'local-agent-host';
	readonly agentMergeState = observableValue<IAgentMergeClientState | undefined>(this, undefined);
	readonly sessionId: string;
	readonly resource: URI;
	readonly status: ISettableObservable<SessionStatus>;
	readonly isArchived: IObservable<boolean>;
	readonly updatedAt: IObservable<Date>;
	readonly workspace: IObservable<unknown>;
	readonly artifacts: IObservable<readonly ISessionArtifact[]>;

	private readonly _status: ISettableObservable<SessionStatus>;

	constructor(id: string, status: SessionStatus, options: ITestSessionOptions = {}) {
		this.sessionId = id;
		this.resource = URI.parse(`test-session:/${id}`);
		this._status = observableValue<SessionStatus>(`test.status.${id}`, status);
		this.status = this._status;
		this.isArchived = observableValue<boolean>(`test.archived.${id}`, options.archived ?? false);
		this.updatedAt = observableValue<Date>(`test.updatedAt.${id}`, options.updatedAt ?? new Date(0));

		const gitHubInfo: IGitHubInfo | undefined = options.pr
			? { owner: options.pr.owner, repo: options.pr.repo, pullRequest: { number: options.pr.number, uri: URI.parse(`https://github.com/${options.pr.owner}/${options.pr.repo}/pull/${options.pr.number}`) } }
			: undefined;
		const gitHubInfoObs = observableValue<IGitHubInfo | undefined>(`test.gitHubInfo.${id}`, gitHubInfo);
		this.workspace = observableValue<unknown>(`test.workspace.${id}`, {
			folders: [{ gitRepository: { gitHubInfo: gitHubInfoObs } }],
		});
		this.artifacts = observableValue<readonly ISessionArtifact[]>(`test.artifacts.${id}`, (options.recordedPullRequests ?? []).map(link => ({
			id: link, kind: SessionArtifactKind.PullRequest, label: '', isArtifact: true, isGitHub: true, link: URI.parse(link),
		})));
	}

	setStatus(status: SessionStatus): void {
		this._status.set(status, undefined);
	}
}

class TestSessionsManagementService extends mock<ISessionsManagementService>() {

	private readonly _onDidChangeSessions = new Emitter<ISessionsChangeEvent>();
	override readonly onDidChangeSessions = this._onDidChangeSessions.event;

	constructor(private readonly _sessions: ISession[]) {
		super();
	}

	override getSessions(): ISession[] {
		// A fresh array per call, like the real service: every change event
		// therefore invalidates the blocked-sessions computation.
		return [...this._sessions];
	}

	override getSession(resource: URI): ISession | undefined {
		return this._sessions.find(s => s.resource.toString() === resource.toString());
	}

	/** Simulate any session change (a session opened, updated, created, ...). */
	fireDidChangeSessions(): void {
		this._onDidChangeSessions.fire({} as ISessionsChangeEvent);
	}
}

class TestGitHubService extends mock<IGitHubService>() {

	private readonly _prModels = new Map<string, TestPullRequestModel>();
	private readonly _ciModels = new Map<string, TestCIModel>();
	private readonly _reviewThreadModels = new Map<string, TestReviewThreadsModel>();
	private readonly _refCounts = new Map<string, number>();

	/**
	 * Keys whose last reference was released. The real reference collections
	 * dispose the model at that point and re-create an empty one on the next
	 * acquire, losing everything that had been fetched - so consumers must keep
	 * these models referenced across recomputes.
	 */
	readonly releasedModels: string[] = [];

	override createPullRequestModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestModel> {
		const key = `${owner}/${repo}/${prNumber}`;
		return this._acquire(key, this._prModel(owner, repo, prNumber)) as unknown as IReference<GitHubPullRequestModel>;
	}

	override createPullRequestCIModelReference(owner: string, repo: string, prNumber: number, headSha: string): IReference<GitHubPullRequestCIModel> {
		const key = `${owner}/${repo}/${prNumber}/${headSha}`;
		return this._acquire(key, this._ciModel(owner, repo, prNumber, headSha)) as unknown as IReference<GitHubPullRequestCIModel>;
	}

	override createPullRequestReviewThreadsModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestReviewThreadsModel> {
		const key = `${owner}/${repo}/${prNumber}/reviewThreads`;
		return this._acquire(key, this._reviewThreadModel(owner, repo, prNumber)) as unknown as IReference<GitHubPullRequestReviewThreadsModel>;
	}

	setPullRequest(owner: string, repo: string, prNumber: number, pullRequest: IGitHubPullRequest): void {
		this._prModel(owner, repo, prNumber).set(pullRequest);
	}

	setCIStatus(owner: string, repo: string, prNumber: number, headSha: string, status: GitHubCIOverallStatus): void {
		this._ciModel(owner, repo, prNumber, headSha).set(status);
	}

	setReviewThreads(owner: string, repo: string, prNumber: number, threads: readonly IGitHubPullRequestReviewThread[]): void {
		this._reviewThreadModel(owner, repo, prNumber).set(threads);
	}

	private _acquire<T extends { reset(): void }>(key: string, object: T): IReference<T> {
		this._refCounts.set(key, (this._refCounts.get(key) ?? 0) + 1);
		let released = false;
		return {
			object,
			dispose: () => {
				if (released) {
					return;
				}
				released = true;
				const count = (this._refCounts.get(key) ?? 1) - 1;
				this._refCounts.set(key, count);
				if (count === 0) {
					this.releasedModels.push(key);
					// Stand in for the model being disposed and re-created empty.
					object.reset();
				}
			},
		};
	}

	private _prModel(owner: string, repo: string, prNumber: number): TestPullRequestModel {
		const key = `${owner}/${repo}/${prNumber}`;
		let model = this._prModels.get(key);
		if (!model) {
			model = new TestPullRequestModel();
			this._prModels.set(key, model);
		}
		return model;
	}

	private _ciModel(owner: string, repo: string, prNumber: number, headSha: string): TestCIModel {
		const key = `${owner}/${repo}/${prNumber}/${headSha}`;
		let model = this._ciModels.get(key);
		if (!model) {
			model = new TestCIModel();
			this._ciModels.set(key, model);
		}
		return model;
	}

	private _reviewThreadModel(owner: string, repo: string, prNumber: number): TestReviewThreadsModel {
		const key = `${owner}/${repo}/${prNumber}`;
		let model = this._reviewThreadModels.get(key);
		if (!model) {
			model = new TestReviewThreadsModel();
			this._reviewThreadModels.set(key, model);
		}
		return model;
	}
}

class TestPullRequestModel {
	private readonly _pullRequest = observableValue<IGitHubPullRequest | undefined>('test.pullRequest', undefined);
	readonly pullRequest: IObservable<IGitHubPullRequest | undefined> = this._pullRequest;
	set(pullRequest: IGitHubPullRequest): void { this._pullRequest.set(pullRequest, undefined); }
	reset(): void { this._pullRequest.set(undefined, undefined); }
}

class TestCIModel {
	private readonly _overallStatus = observableValue<GitHubCIOverallStatus>('test.ciStatus', GitHubCIOverallStatus.Neutral);
	readonly overallStatus: IObservable<GitHubCIOverallStatus> = this._overallStatus;
	set(status: GitHubCIOverallStatus): void { this._overallStatus.set(status, undefined); }
	reset(): void { this._overallStatus.set(GitHubCIOverallStatus.Neutral, undefined); }
}

class TestReviewThreadsModel {
	private readonly _reviewThreads = observableValue<readonly IGitHubPullRequestReviewThread[]>('test.reviewThreads', []);
	readonly reviewThreads: IObservable<readonly IGitHubPullRequestReviewThread[]> = this._reviewThreads;
	set(threads: readonly IGitHubPullRequestReviewThread[]): void { this._reviewThreads.set(threads, undefined); }
	reset(): void { this._reviewThreads.set([], undefined); }
}
