/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IReference } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { defaultAgentMergeConfiguration } from '../../../../../platform/agentHost/common/agentMerge.js';
import { PullRequestCheck } from '../../../../../platform/github/common/githubPullRequestService.js';
import { RequiredPullRequestChecks } from '../../../../../platform/github/common/pullRequestRequiredChecks.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { GitHubPullRequestCIModel } from '../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestCIModel.js';
import { GitHubPullRequestModel } from '../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestModel.js';
import { ISessionAgentMergeConfiguration, ISessionAgentMergeService } from '../../../../../workbench/contrib/sessions/browser/sessionAgentMerge.js';
import { GitHubPullRequestState, IGitHubPullRequest } from '../../../../../workbench/contrib/sessions/common/github/types.js';
import { ISessionCIFixState } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListRenderers.js';
import { ISession, ISessionArtifact, ISessionWorkspace, SessionArtifactKind } from '../../../../../workbench/services/sessions/common/session.js';
import { BlockedSessionsCIFixModel } from '../../browser/blockedSessionsCIFixModel.js';

suite('BlockedSessionsCIFixModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	interface ITestPullRequest {
		readonly pullRequest: Partial<IGitHubPullRequest>;
		readonly failedChecks: number;
	}

	/**
	 * The Fix CI state of a session in `owner/repo` whose session folder's pull request is `owner/repo#7`, and that
	 * recorded `owner/dependency#3` as an artifact.
	 */
	function getCIFix(primary: ITestPullRequest, recorded: ITestPullRequest, agentMerge?: ISessionAgentMergeConfiguration): ISessionCIFixState | undefined {
		const pullRequests = new Map<string, ITestPullRequest>([['owner/repo/7', primary], ['owner/dependency/3', recorded]]);
		const reference = <T>(object: T) => ({ object, dispose: () => { } });
		const gitHubService = new class extends mock<IGitHubService>() {
			override createPullRequestModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestModel> {
				const pullRequest = pullRequests.get(`${owner}/${repo}/${prNumber}`)!.pullRequest;
				return reference(upcastPartial<GitHubPullRequestModel>({ pullRequest: constObservable({ number: prNumber, headSha: `sha${prNumber}`, isDraft: false, state: GitHubPullRequestState.Open, ...pullRequest } as IGitHubPullRequest) }));
			}
			override createPullRequestCIModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestCIModel> {
				const failed = Array.from({ length: pullRequests.get(`${owner}/${repo}/${prNumber}`)!.failedChecks }, () => upcastPartial<PullRequestCheck>({}));
				const requiredChecks: RequiredPullRequestChecks = { everyCheck: false, checks: [], failed, missing: [], pending: false };
				return reference(upcastPartial<GitHubPullRequestCIModel>({ requiredChecks: constObservable(requiredChecks), fixRequested: constObservable(false) }));
			}
		};
		const agentMergeService = new class extends mock<ISessionAgentMergeService>() {
			override getConfigurationObservable() {
				return constObservable(agentMerge);
			}
		};
		const root = URI.file('/repo');
		const session = upcastPartial<ISession>({
			workspace: constObservable(upcastPartial<ISessionWorkspace>({
				folders: [{
					root, workingDirectory: root, name: 'repo', description: undefined,
					gitRepository: {
						uri: root, workTreeUri: undefined, baseBranchName: undefined,
						gitHubInfo: constObservable({ owner: 'owner', repo: 'repo', pullRequest: { number: 7, uri: URI.parse('https://github.com/owner/repo/pull/7') } }),
					},
				}],
			})),
			artifacts: constObservable<readonly ISessionArtifact[]>([
				{ id: 'dependency', kind: SessionArtifactKind.PullRequest, label: 'Dependency PR', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/owner/dependency/pull/3') },
			]),
		});
		const model = store.add(new BlockedSessionsCIFixModel(gitHubService, new class extends mock<IChatService>() { }, new NullLogService(), agentMergeService));
		let state: ISessionCIFixState | undefined;
		autorun(reader => { state = model.getCIFix(session).read(reader); }).dispose();
		return state;
	}

	test('fixes the failing pull request whose failure blocks the session', () => {
		const recorded = { pullRequest: {}, failedChecks: 2 };
		const fixingCI = { enabled: true, actions: { ...defaultAgentMergeConfiguration, fixCI: true } };
		assert.deepStrictEqual({
			openPrimary: getCIFix({ pullRequest: {}, failedChecks: 1 }, recorded),
			draftPrimary: getCIFix({ pullRequest: { isDraft: true }, failedChecks: 1 }, recorded),
			mergedPrimary: getCIFix({ pullRequest: { state: GitHubPullRequestState.Merged }, failedChecks: 1 }, recorded),
			primaryFixedByAgentMerge: getCIFix({ pullRequest: {}, failedChecks: 1 }, recorded, fixingCI),
			draftRecorded: getCIFix({ pullRequest: { isDraft: true }, failedChecks: 1 }, { pullRequest: { isDraft: true }, failedChecks: 2 }),
		}, {
			openPrimary: { failed: 1, pending: 0 },
			draftPrimary: { failed: 2, pending: 0 },
			mergedPrimary: { failed: 2, pending: 0 },
			primaryFixedByAgentMerge: { failed: 2, pending: 0 },
			draftRecorded: undefined,
		});
	});
});
