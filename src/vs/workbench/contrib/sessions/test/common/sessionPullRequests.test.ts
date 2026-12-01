/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IChat, IGitHubInfo, ISession, ISessionArtifact, ISessionWorkspace, SessionArtifactKind } from '../../../../services/sessions/common/session.js';
import { getSessionPullRequestLabels, getSessionRecordedNonGitHubPullRequests } from '../../common/sessionPullRequests.js';

suite('Session Pull Requests', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const mainChat = URI.parse('test-chat:/main');
	const peerChat = URI.parse('test-chat:/peer');

	function createSession(artifacts: readonly ISessionArtifact[], gitHubInfo?: IGitHubInfo): ISession {
		const root = URI.file('/repo');
		return upcastPartial<ISession>({
			artifacts: constObservable(artifacts),
			mainChat: constObservable(upcastPartial<IChat>({ resource: mainChat })),
			workspace: constObservable(gitHubInfo ? upcastPartial<ISessionWorkspace>({
				folders: [{
					root, workingDirectory: root, name: 'repo', description: undefined,
					gitRepository: { uri: root, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(gitHubInfo) },
				}],
			}) : undefined),
		});
	}

	function pullRequest(id: string, link: string, options: { isArtifact?: boolean; chat?: URI } = {}): ISessionArtifact {
		return { id, kind: SessionArtifactKind.PullRequest, label: `Title ${id}`, isArtifact: options.isArtifact ?? true, isGitHub: link.startsWith('https://github.com/'), link: URI.parse(link), chat: options.chat };
	}

	test('labels GitHub pull requests and pull requests recorded on other hosts', () => {
		const session = createSession([
			pullRequest('ado', 'https://dev.azure.com/org/project/_git/repo/pullrequest/12345'),
			pullRequest('ado-duplicate', 'https://dev.azure.com/org/project/_git/repo/pullrequest/12345/'),
			pullRequest('ado-reference', 'https://dev.azure.com/org/project/_git/repo/pullrequest/999', { isArtifact: false }),
			pullRequest('legacy-ado', 'https://org.visualstudio.com/project/_git/repo/pullrequest/77?_a=overview'),
			pullRequest('gitlab', 'https://gitlab.example.com/group/repo/-/merge_requests/8'),
			pullRequest('unnumbered', 'https://example.com/reviews/abc'),
			pullRequest('github', 'https://github.com/other/project/pull/1'),
		], { owner: 'owner', repo: 'repo', pullRequest: { number: 3, uri: URI.parse('https://github.com/owner/repo/pull/3'), title: 'Primary' } });

		assert.deepStrictEqual(getSessionPullRequestLabels(session, undefined).map(({ label, title }) => [label, title]), [
			['#3', 'Primary'],
			['#1', 'Title github'],
			['!12345', 'Title ado'],
			['!77', 'Title legacy-ado'],
			['#8', 'Title gitlab'],
		]);
	});

	test('scopes recorded pull requests to the chat that recorded them', () => {
		const session = createSession([
			pullRequest('main', 'https://dev.azure.com/org/project/_git/repo/pullrequest/1'),
			pullRequest('peer', 'https://dev.azure.com/org/project/_git/repo/pullrequest/2', { chat: peerChat }),
		]);
		const titles = (chat?: IChat) => getSessionRecordedNonGitHubPullRequests(session, undefined, chat).map(({ title, number }) => [title, number]);

		assert.deepStrictEqual({
			session: titles(),
			main: titles(upcastPartial<IChat>({ resource: mainChat })),
			peer: titles(upcastPartial<IChat>({ resource: peerChat })),
		}, {
			session: [['Title main', 1], ['Title peer', 2]],
			main: [['Title main', 1]],
			peer: [['Title peer', 2]],
		});
	});
});
