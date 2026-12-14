/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildReviewPrompt, detectQualityCommands, parseReleaseVersion, parseReviewResult } from '../../common/actionPlatformAutomation.js';

suite('ActionPlatform automation', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('quality commands come only from what the project defines', () => {
		assert.deepStrictEqual({
			node: detectQualityCommands({ packageJson: '{"scripts":{"lint":"x","typecheck":"y","test":"z"}}', lockfiles: ['pnpm-lock.yaml'] }),
			npm: detectQualityCommands({ packageJson: '{"scripts":{"format:check":"x"}}', lockfiles: [] }),
			go: detectQualityCommands({ lockfiles: [], goMod: true }),
			make: detectQualityCommands({ lockfiles: [], makefile: 'lint:\n\ttrue\nbuild:\n\ttrue' }),
			none: detectQualityCommands({ packageJson: '{"scripts":{"test":"x"}}', lockfiles: [] }),
			broken: detectQualityCommands({ packageJson: '{', lockfiles: [] }),
		}, {
			node: [['pnpm', 'run', 'lint'], ['pnpm', 'run', 'typecheck']],
			npm: [['npm', 'run', 'format:check']],
			go: [['go', 'vet', './...']],
			make: [['make', 'lint']],
			none: [],
			broken: [],
		});
	});

	test('review result is read from the last result line', () => {
		assert.deepStrictEqual([
			parseReviewResult('done\nREVIEW_RESULT: PASS'),
			parseReviewResult('REVIEW_RESULT: BLOCKED first\nlater\n`REVIEW_RESULT: FIXED null check added`'),
			parseReviewResult('nothing here'),
		], [
			{ verdict: 'pass', summary: '' },
			{ verdict: 'fixed', summary: 'null check added' },
			undefined,
		]);
	});

	test('release version is read from the last version in the output', () => {
		assert.deepStrictEqual([
			parseReleaseVersion('Created tag v1.2.3-rc.4\nrelease v1.2.3-rc.4 published'),
			parseReleaseVersion('bumped 0.106.6 to 0.106.7'),
			parseReleaseVersion('nothing to do'),
		], ['v1.2.3-rc.4', 'v0.106.7', undefined]);
	});

	test('prompts name the target and the contract line', () => {
		const review = buildReviewPrompt({ base: 'develop', branch: 'feature/1-x', pullRequest: 7 });

		assert.deepStrictEqual([
			review.includes('pull request #7') && review.includes('git diff develop...HEAD') && review.includes('REVIEW_RESULT: PASS'),
		], [true]);
	});
});
