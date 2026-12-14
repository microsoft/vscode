/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { agentChangeHandle, changeCountLabel, editedFileOfToolCall, parseAgentChangeHandle } from '../../common/actionPlatformAgentChanges.js';

suite('ActionPlatform agent changes', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const worktrees = ['/w/api/.worktrees/t-1', '/w/web/.worktrees/t-1/'];

	test('handles round trip', () => {
		assert.deepStrictEqual([
			parseAgentChangeHandle(agentChangeHandle('/w/api/.worktrees/t-1')),
			parseAgentChangeHandle(agentChangeHandle('/w/api/.worktrees/t-1', 'src/a::b.ts')),
			parseAgentChangeHandle('app:key'),
			parseAgentChangeHandle(undefined),
			parseAgentChangeHandle('agentFile:{'),
		], [
			{ worktree: '/w/api/.worktrees/t-1' },
			{ worktree: '/w/api/.worktrees/t-1', path: 'src/a::b.ts' },
			undefined,
			undefined,
			undefined,
		]);
	});

	test('change count label', () => {
		assert.strictEqual(changeCountLabel(3, 1), '+3 -1');
	});

	test('edited file of a tool call', () => {
		assert.deepStrictEqual([
			editedFileOfToolCall({ name: 'Edit', input: { file_path: '/w/api/.worktrees/t-1/src/a.ts' } }, worktrees),
			editedFileOfToolCall({ name: 'write', input: { path: '/w/web/.worktrees/t-1/b.ts' } }, worktrees),
			editedFileOfToolCall({ name: 'Write', input: { file_path: '/w/other/c.ts' } }, worktrees),
			editedFileOfToolCall({ name: 'Read', input: { file_path: '/w/api/.worktrees/t-1/src/a.ts' } }, worktrees),
			editedFileOfToolCall({ name: 'Edit', input: { file_path: '/w/api/.worktrees/t-1' } }, worktrees),
			editedFileOfToolCall({ name: 'Edit', input: {} }, worktrees),
		], [
			{ worktree: '/w/api/.worktrees/t-1', path: '/w/api/.worktrees/t-1/src/a.ts' },
			{ worktree: '/w/web/.worktrees/t-1/', path: '/w/web/.worktrees/t-1/b.ts' },
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});
});
