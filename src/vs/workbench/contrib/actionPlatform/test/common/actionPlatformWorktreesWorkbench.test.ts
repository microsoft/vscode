/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	branchFromHead,
	IActionPlatformWorktree,
	laneWorktrees,
	selectFollowTab,
	sortWorktrees,
	watcherExcludeGlobs,
	worktreeAppFromPath,
	worktreeFolderName,
	worktreeFoldersToAdd,
	worktreeFoldersToRemove,
} from '../../common/actionPlatformWorktreesWorkbench.js';
import { ITask, ITaskApp } from '../../common/actionPlatformTasks.js';

suite('ActionPlatform worktrees workbench', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const api: IActionPlatformWorktree = { path: '/w/api/.worktrees/t-12', app: 'api', branch: 'feature/12-login', taskId: 'T-12' };
	const web: IActionPlatformWorktree = { path: '/w/web/.worktrees/t-12', app: 'web', branch: 'feature/12-login', taskId: 'T-12' };
	const old: IActionPlatformWorktree = { path: '/w/api/.worktrees/t-9', app: 'api', branch: 'feature/9-x', taskId: 'T-9' };

	test('folder name and app from path', () => {
		assert.deepStrictEqual([
			worktreeFolderName(api),
			worktreeAppFromPath('/w/api/.worktrees/t-12'),
			worktreeAppFromPath('C:\\w\\web\\.worktrees\\t-1\\'),
			worktreeAppFromPath('/tmp/other'),
			branchFromHead('ref: refs/heads/feature/12-login\n'),
			branchFromHead('3f2a9c'),
		], ['api \u00b7 feature/12-login', 'api', 'web', 'other', 'feature/12-login', undefined]);
	});

	test('ordering appends worktrees after developer folders', () => {
		assert.deepStrictEqual({
			sorted: sortWorktrees([web, api, old]).map(w => w.path),
			add: worktreeFoldersToAdd(['/dev/app', '/w/api/.worktrees/t-12/'], [web, api, old]).map(w => w.path),
			remove: worktreeFoldersToRemove(['/dev/app', '/w/api/.worktrees/t-9', '/w/web/.worktrees/t-12'], ['/w/api/.worktrees/t-9', '/w/web/.worktrees/t-12'], [web]),
		}, {
			sorted: ['/w/api/.worktrees/t-9', '/w/api/.worktrees/t-12', '/w/web/.worktrees/t-12'],
			add: ['/w/api/.worktrees/t-9', '/w/web/.worktrees/t-12'],
			remove: ['/w/api/.worktrees/t-9'],
		});
	});

	test('exclude globs', () => {
		assert.deepStrictEqual(watcherExcludeGlobs([' **/.venv/** ', '', '**/out/**']), [
			'**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/out/**', '**/.venv/**',
		]);
	});

	test('follow tab selection never touches developer tabs and respects the max', () => {
		assert.deepStrictEqual([
			selectFollowTab(['a', 'b', 'c'], ['d'], 'e', 3),
			selectFollowTab(['a', 'b'], ['d'], 'a', 3),
			selectFollowTab(['a'], ['d'], 'd', 3),
			selectFollowTab(['a', 'b'], [], 'c', 0),
		], [
			{ tabs: ['b', 'c', 'e'], close: ['a'], open: true },
			{ tabs: ['b', 'a'], close: [], open: true },
			{ tabs: ['a'], close: [], open: false },
			{ tabs: ['c'], close: ['a', 'b'], open: true },
		]);
	});

	test('lane worktrees of the open app repositories', () => {
		const lane = (appName: string, worktreePath?: string, branch?: string) => ({ appId: appName, appName, provider: 'claude', worktreePath, branch } as unknown as ITaskApp);
		const task = (id: string, archived: boolean, apps: ITaskApp[]) => ({ id, archived, apps } as unknown as ITask);

		assert.deepStrictEqual(laneWorktrees([
			task('T-3', false, [lane('api', '/w/api/.worktrees/t-3', 'feature/3-a'), lane('web', '/w/web/.worktrees/t-3'), lane('cli')]),
			task('T-4', true, [lane('api', '/w/api/.worktrees/t-4', 'feature/4-b')]),
			task('T-5', false, [lane('ops', '/elsewhere/ops/.worktrees/t-5', 'feature/5-c')]),
		], ['/w']), [
			{ path: '/w/api/.worktrees/t-3', app: 'api', branch: 'feature/3-a', taskId: 'T-3', provider: 'claude' },
			{ path: '/w/web/.worktrees/t-3', app: 'web', branch: 't-3', taskId: 'T-3', provider: 'claude' },
		]);
	});
});
