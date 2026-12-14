/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CiState, ciStateOf, latestRunFor, nextPollDelay, openPullRequestFor } from '../../common/actionPlatformPipelines.js';

suite('ActionPlatform pipelines', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const run = (number: number, status: string, branch: string, started: string) => ({ job: 'build', number, status, branch, started_at: started });

	test('maps CI statuses to states', () => {
		assert.deepStrictEqual(
			[undefined, 'RUNNING', 'success', 'FAILURE', 'aborted', 'weird'].map(status => ciStateOf(status ? run(1, status, 'main', '') : undefined)),
			[CiState.None, CiState.Running, CiState.Success, CiState.Failure, CiState.Cancelled, CiState.Unknown]
		);
	});

	test('picks the newest run of the branch and its open pull request', () => {
		const runs = [run(1, 'success', 'main', '2026-01-01'), run(3, 'failure', 'feature/7', '2026-01-03'), run(2, 'running', 'main', '2026-01-02')];
		const prs = [
			{ number: 4, title: 'old', url: 'u4', head: 'feature/7', base: 'develop', state: 'closed', draft: false },
			{ number: 5, title: 'new', url: 'u5', head: 'feature/7', base: 'develop', state: 'open', draft: false }
		];

		assert.deepStrictEqual({
			main: latestRunFor(runs, 'main')?.number,
			feature: latestRunFor(runs, 'refs/heads/feature/7'.slice(11))?.number,
			any: latestRunFor(runs, undefined)?.number,
			none: latestRunFor(runs, 'other'),
			pr: openPullRequestFor(prs, 'feature/7')?.number,
			noBranch: openPullRequestFor(prs, undefined)
		}, { main: 2, feature: 3, any: 3, none: undefined, pr: 5, noBranch: undefined });
	});

	test('backs off while nothing changes and resets on activity', () => {
		const backoff = { min: 30, max: 600 };

		assert.deepStrictEqual([
			nextPollDelay(30, { running: false, changed: false, failed: false }, backoff),
			nextPollDelay(400, { running: false, changed: false, failed: false }, backoff),
			nextPollDelay(60, { running: false, changed: false, failed: true }, backoff),
			nextPollDelay(600, { running: true, changed: false, failed: false }, backoff),
			nextPollDelay(600, { running: false, changed: true, failed: false }, backoff)
		], [60, 600, 240, 30, 30]);
	});
});
