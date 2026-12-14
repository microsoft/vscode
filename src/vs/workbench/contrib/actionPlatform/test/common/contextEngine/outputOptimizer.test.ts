/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { benchmarkOutputOptimizer, optimizeOutput } from '../../../common/contextEngine/outputOptimizer.js';

suite('ActionPlatform output optimizer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const repeated = Array(10).fill('same line').join('\n');

	test('collapses repeated lines and reports estimated tokens', () => {
		assert.deepStrictEqual(optimizeOutput(repeated), { text: 'same line\nsame line\n[8 repeated lines omitted]', originalTokens: 25, optimizedTokens: 12 });
	});

	test('keeps head, tail and error lines and redacts secrets', () => {
		const text = 'API_TOKEN=abc12345XYZ\nb\nError: boom\nc\nz';

		assert.deepStrictEqual(optimizeOutput(text, { headLines: 1, tailLines: 1, maxRepeat: 2 }).text, '[redacted]\nError: boom\n[2 lines omitted]\nz');
	});

	test('benchmark compares original and optimized estimates', () => {
		assert.deepStrictEqual(benchmarkOutputOptimizer([repeated, 'short']), { samples: 2, originalTokens: 27, optimizedTokens: 14, savedTokens: 13, ratio: 14 / 27 });
	});
});
