/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { evaluateGuard, IGuardStep } from '../../../common/contextEngine/executionGuard.js';

suite('ActionPlatform execution guard', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('warns and stops on loops, runaway output and budget', () => {
		const run = (count: number): IGuardStep[] => Array.from({ length: count }, () => ({ kind: 'command', key: 'npm test' }));

		assert.deepStrictEqual([
			evaluateGuard([], 0),
			evaluateGuard(run(3), 0),
			evaluateGuard(run(5), 0),
			evaluateGuard([{ kind: 'file', key: 'a.ts', outputTokens: 30000 }], 0),
			evaluateGuard([], 450000),
			evaluateGuard([], 500000),
		], [
			{ action: 'continue', reason: '' },
			{ action: 'warn', reason: 'loop: command "npm test" repeated 3 times' },
			{ action: 'stop', reason: 'loop: command "npm test" repeated 5 times' },
			{ action: 'warn', reason: 'output: 30000 tokens in one step' },
			{ action: 'warn', reason: 'budget: 450000 of 500000 tokens used' },
			{ action: 'stop', reason: 'budget: 500000 of 500000 tokens used' },
		]);
	});
});
