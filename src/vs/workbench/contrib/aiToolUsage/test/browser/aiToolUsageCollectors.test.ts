/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../base/common/network.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISCMHistoryItem, ISCMHistoryProvider } from '../../../scm/common/history.js';
import { ISCMProvider, ISCMRepository, ISCMService } from '../../../scm/common/scm.js';
import { ScmCollector } from '../../browser/aiToolUsageCollectors.js';
import { AiTool, AiToolSignal } from '../../common/aiToolUsage.js';

suite('AI Tool Usage - ScmCollector', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const now = Date.now();
	const claudeTrailer = '\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>';
	const commit = (id: string, parentIds: string[], message: string, authorEmail = 'me@example.com'): ISCMHistoryItem => ({ id, parentIds, subject: message, message, authorEmail, timestamp: now - 60 * 60 * 1000 });

	function collect(root: string | URI, branch: string, baseRef: string | undefined, gitAuthorEmail: string | undefined, commits: ISCMHistoryItem[], authorEmailArgs: unknown[] = []) {
		const historyProvider = upcastPartial<ISCMHistoryProvider>({
			historyItemRef: constObservable({ id: `refs/heads/${branch}`, name: branch }),
			historyItemBaseRef: constObservable(baseRef ? { id: baseRef, name: baseRef } : undefined),
			historyItemRemoteRef: constObservable(undefined),
			resolveHistoryItemRefsCommonAncestor: async () => 'base',
			provideHistoryItems: async () => commits,
		});
		const provider = upcastPartial<ISCMProvider>({ providerId: 'git', rootUri: typeof root === 'string' ? URI.file(root) : root, historyProvider: constObservable(historyProvider) });
		const commandService = upcastPartial<ICommandService>({
			executeCommand: async <R>(id: string, ...args: unknown[]) => {
				if (id !== '_git.getAuthorEmail') {
					return undefined as R;
				}
				authorEmailArgs.push(...args);
				return gitAuthorEmail as R;
			}
		});
		return new ScmCollector(upcastPartial<ISCMService>({ repositories: [upcastPartial<ISCMRepository>({ provider })] }), commandService).collect({ since: undefined }, CancellationToken.None);
	}

	test('counts attribution only in the user\'s own commits of the checked out branch', async () => {
		// Merging the base branch in lists the base's commits before the branch's earlier own commits.
		assert.deepStrictEqual(await collect('/work/.claude/worktrees/search', 'claude/search', 'refs/remotes/origin/main', 'Me@Example.com', [
			commit('merge', ['own2', 'base'], 'Merge main into claude/search'),
			commit('base', ['teammate'], 'Merge pull request #1'),
			commit('teammate', ['old'], 'Refactor\n\nCo-authored-by: Codex <noreply@openai.com>', 'teammate@example.com'),
			commit('own2', ['pairing'], `Fix search${claudeTrailer}`),
			commit('pairing', ['own1'], `Tune ranking${claudeTrailer}`, 'teammate@example.com'),
			commit('own1', ['old'], `Add search${claudeTrailer}`),
			commit('old', [], 'Initial commit'),
		]), {
			evidence: [
				{ tool: AiTool.ClaudeCode, signal: AiToolSignal.Worktree, strength: 1 },
				{ tool: AiTool.ClaudeCode, signal: AiToolSignal.Branch, strength: 1 },
				{ tool: AiTool.ClaudeCode, signal: AiToolSignal.CommitAttribution, strength: 2 },
			],
		});
	});

	test('counts no commit attribution without a base or upstream branch or a git author email', async () => {
		const commits = [commit('own', [], `Refactor${claudeTrailer}`)];
		assert.deepStrictEqual([
			await collect('/work/search', 'main', undefined, 'me@example.com', commits),
			await collect('/work/search', 'fix', 'refs/remotes/origin/main', undefined, commits),
		], [{ evidence: [] }, { evidence: [] }]);
	});

	test('reads the git author email of a remote repository by its URI', async () => {
		// The local `fsPath` of a remote URI is not a path on the remote, e.g. `\home\me\search` from a Windows window.
		const root = URI.from({ scheme: Schemas.vscodeRemote, authority: 'wsl+Ubuntu', path: '/home/me/.claude/worktrees/search' });
		const authorEmailArgs: unknown[] = [];
		const snapshot = await collect(root, 'claude/search', 'refs/remotes/origin/main', 'me@example.com', [commit('own', ['base'], `Add search${claudeTrailer}`)], authorEmailArgs);
		assert.deepStrictEqual({ snapshot, authorEmailArgs }, {
			snapshot: {
				evidence: [
					{ tool: AiTool.ClaudeCode, signal: AiToolSignal.Worktree, strength: 1 },
					{ tool: AiTool.ClaudeCode, signal: AiToolSignal.Branch, strength: 1 },
					{ tool: AiTool.ClaudeCode, signal: AiToolSignal.CommitAttribution, strength: 1 },
				],
			},
			authorEmailArgs: [root],
		});
	});
});
