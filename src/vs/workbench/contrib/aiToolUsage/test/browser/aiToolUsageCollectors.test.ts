/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISCMHistoryItem, ISCMHistoryProvider } from '../../../scm/common/history.js';
import { ISCMProvider, ISCMRepository, ISCMService } from '../../../scm/common/scm.js';
import { ScmCollector } from '../../browser/aiToolUsageCollectors.js';
import { AiTool, AiToolSignal } from '../../common/aiToolUsage.js';

suite('AI Tool Usage - ScmCollector', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const now = Date.now();
	const claudeTrailer = '\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>';
	const commit = (id: string, parentIds: string[], message: string, author = 'me'): ISCMHistoryItem => ({ id, parentIds, subject: message, message, author, timestamp: now - 60 * 60 * 1000 });

	function collect(rootPath: string, branch: string, baseRef: string | undefined, commits: ISCMHistoryItem[]) {
		const historyProvider = upcastPartial<ISCMHistoryProvider>({
			historyItemRef: constObservable({ id: `refs/heads/${branch}`, name: branch }),
			historyItemBaseRef: constObservable(baseRef ? { id: baseRef, name: baseRef } : undefined),
			historyItemRemoteRef: constObservable(undefined),
			resolveHistoryItemRefsCommonAncestor: async () => 'base',
			provideHistoryItems: async () => commits,
		});
		const provider = upcastPartial<ISCMProvider>({ providerId: 'git', rootUri: URI.file(rootPath), historyProvider: constObservable(historyProvider) });
		return new ScmCollector(upcastPartial<ISCMService>({ repositories: [upcastPartial<ISCMRepository>({ provider })] })).collect({ since: undefined }, CancellationToken.None);
	}

	test('counts attribution only in commits of the checked out branch, not commits from its base', async () => {
		// Merging the base branch in lists the base's commits before the branch's earlier own commits.
		assert.deepStrictEqual(await collect('/work/.claude/worktrees/search', 'claude/search', 'refs/remotes/origin/main', [
			commit('merge', ['own2', 'base'], 'Merge main into claude/search'),
			commit('base', ['teammate'], 'Merge pull request #1'),
			commit('teammate', ['old'], 'Refactor\n\nCo-authored-by: Codex <noreply@openai.com>', 'teammate'),
			commit('own2', ['own1'], `Fix search${claudeTrailer}`),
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

	test('counts no commit attribution without a base or upstream branch', async () => {
		assert.deepStrictEqual(await collect('/work/search', 'main', undefined, [
			commit('teammate', [], `Refactor${claudeTrailer}`, 'teammate'),
		]), { evidence: [] });
	});
});
