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

	test('counts attribution only in commits of the checked out branch, not commits from its base', async () => {
		const now = Date.now();
		const commit = (id: string, message: string, author = 'me'): ISCMHistoryItem => ({ id, parentIds: [], subject: message, message, author, timestamp: now - 60 * 60 * 1000 });
		const historyProvider = upcastPartial<ISCMHistoryProvider>({
			historyItemRef: constObservable({ id: 'refs/heads/claude/search', name: 'claude/search' }),
			historyItemBaseRef: constObservable({ id: 'refs/remotes/origin/main', name: 'origin/main' }),
			historyItemRemoteRef: constObservable(undefined),
			resolveHistoryItemRefsCommonAncestor: async () => 'base',
			provideHistoryItems: async () => [
				commit('own1', 'Add search\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>'),
				commit('own2', 'Fix search\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>'),
				commit('base', 'Merge pull request #1'),
				commit('teammate', 'Refactor\n\nCo-authored-by: Codex <noreply@openai.com>', 'teammate'),
			],
		});
		const provider = upcastPartial<ISCMProvider>({ providerId: 'git', rootUri: URI.file('/work/.claude/worktrees/search'), historyProvider: constObservable(historyProvider) });
		const collector = new ScmCollector(upcastPartial<ISCMService>({ repositories: [upcastPartial<ISCMRepository>({ provider })] }));

		assert.deepStrictEqual(await collector.collect(CancellationToken.None), {
			evidence: [
				{ tool: AiTool.ClaudeCode, signal: AiToolSignal.Worktree, strength: 1 },
				{ tool: AiTool.ClaudeCode, signal: AiToolSignal.Branch, strength: 1 },
				{ tool: AiTool.ClaudeCode, signal: AiToolSignal.CommitAttribution, strength: 2 },
			],
		});
	});
});
