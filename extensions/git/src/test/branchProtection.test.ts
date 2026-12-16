/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import picomatch from 'picomatch';
import type { Branch } from '../api/git';
import { RefType } from '../api/git.constants';
import { BranchProtectionMatcher, isBranchProtectedByMatchers } from '../branchProtection';

suite('git branch protection', () => {
	function branch(name: string, upstream?: { remote: string; name: string }): Branch {
		return { type: RefType.Head, name, upstream };
	}

	test('setting patterns match the local branch name or the upstream branch name', () => {
		const matchers = new Map<string, BranchProtectionMatcher[]>([
			['', [{ include: picomatch(['main', 'release/*']) }]]
		]);

		const branches = [
			branch('main'),
			branch('main2', { remote: 'origin', name: 'main' }),
			branch('hotfix', { remote: 'upstream', name: 'release/1.0' }),
			branch('feature', { remote: 'origin', name: 'feature' }),
			branch('feature2', { remote: 'origin', name: 'main2' }),
			branch('main2')
		];

		assert.deepStrictEqual(branches.map(b => isBranchProtectedByMatchers(b, matchers)), [true, true, true, false, false, false]);
	});

	test('contributed rules match the local branch name or the upstream branch name', () => {
		const matchers = new Map<string, BranchProtectionMatcher[]>([
			['origin', [{ include: picomatch(['main', 'release/*']), exclude: picomatch(['release/old']) }]]
		]);

		const branches = [
			branch('main', { remote: 'origin', name: 'main' }),
			branch('main2', { remote: 'origin', name: 'main' }),
			branch('hotfix', { remote: 'origin', name: 'release/1.0' }),
			branch('hotfix', { remote: 'origin', name: 'release/old' }),
			branch('main2', { remote: 'fork', name: 'main' }),
			branch('feature', { remote: 'origin', name: 'feature' }),
			branch('main')
		];

		assert.deepStrictEqual(branches.map(b => isBranchProtectedByMatchers(b, matchers)), [true, true, true, false, false, false, false]);
	});
});
