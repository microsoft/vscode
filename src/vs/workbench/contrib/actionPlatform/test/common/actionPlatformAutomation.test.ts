/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildDeployPrompt, buildReviewPrompt, detectQualityCommands, parseDeployResult, parseReviewResult } from '../../common/actionPlatformAutomation.js';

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

	test('deploy result is read from the last result line', () => {
		assert.deepStrictEqual([
			parseDeployResult('DEPLOY_RESULT: DONE deployed to dev'),
			parseDeployResult('DEPLOY_RESULT: BLOCKED merge refused'),
			parseDeployResult('merged'),
		], [
			{ verdict: 'done', summary: 'deployed to dev' },
			{ verdict: 'blocked', summary: 'merge refused' },
			undefined,
		]);
	});

	test('prompts name the target and the contract line', () => {
		const review = buildReviewPrompt({ base: 'develop', branch: 'feature/1-x', pullRequest: 7 });
		const deploy = buildDeployPrompt({ branch: 'feature/1-x', pullRequest: 7, scope: 'dev', app: 'api' });

		assert.deepStrictEqual([
			review.includes('pull request #7') && review.includes('git diff develop...HEAD') && review.includes('REVIEW_RESULT: PASS'),
			deploy.includes('pull request #7') && deploy.includes('scope `dev`') && deploy.includes('DEPLOY_RESULT: DONE'),
		], [true, true]);
	});
});
