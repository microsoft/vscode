/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { Repository } from '../git';
import { isMacintosh, isWindows } from '../util';

interface IBranchLookupHarness {
	readonly _git: { compareGitVersionTo(version: string): -1 | 0 | 1 };
	readonly git: { compareGitVersionTo(version: string): -1 | 0 | 1 };
	readonly logger: { warn(message: string): void };
	exec(args: string[]): Promise<{ stdout: string }>;
}

const getBranch = Reflect.get(Repository.prototype, 'getBranch') as (this: IBranchLookupHarness, name: string) => Promise<{ name: string; commit?: string }>;

suite('Git - getBranch ref lookup', () => {
	const line = (ref: string) => `${ref}\0\0cafe\0\0\0\n`;

	function createHarness(responses: { exact?: string; ignoreCase?: string }) {
		const calls: string[][] = [];
		const git = { compareGitVersionTo: () => 1 as const };
		const harness: IBranchLookupHarness = {
			_git: git,
			git,
			logger: { warn: () => { } },
			exec: async args => {
				calls.push(args);
				return { stdout: (args.includes('--ignore-case') ? responses.ignoreCase : responses.exact) ?? '' };
			}
		};
		return { harness, calls };
	}

	test('resolves an exact ref without --ignore-case', async () => {
		const { harness, calls } = createHarness({
			exact: line('refs/heads/topic'),
			ignoreCase: line('refs/heads/Topic')
		});

		const branch = await getBranch.call(harness, 'topic');

		assert.deepStrictEqual({
			name: branch.name,
			queries: calls.map(args => args.includes('--ignore-case')),
			hasPatterns: calls[0].includes('refs/heads/topic') && calls[0].includes('refs/remotes/topic')
		}, {
			name: 'topic',
			queries: [false],
			hasPatterns: true
		});
	});

	test('falls back to --ignore-case when the exact ref is missing', async function () {
		if (!isWindows && !isMacintosh) {
			this.skip();
		}
		const { harness, calls } = createHarness({
			exact: '',
			ignoreCase: line('refs/heads/Topic')
		});

		const branch = await getBranch.call(harness, 'topic');

		assert.deepStrictEqual({
			name: branch.name,
			queries: calls.map(args => args.includes('--ignore-case')),
			ignoreCaseBeforePatterns: calls[1].indexOf('--ignore-case') < calls[1].indexOf('refs/heads/topic')
		}, {
			name: 'Topic',
			queries: [false, true],
			ignoreCaseBeforePatterns: true
		});
	});
});
