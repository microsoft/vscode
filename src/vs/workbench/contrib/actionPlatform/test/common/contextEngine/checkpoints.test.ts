/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { createCheckpoint, restoreCheckpoint } from '../../../common/contextEngine/checkpoints.js';

suite('ActionPlatform checkpoints', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('restores only when stage and inputs match', () => {
		const checkpoint = createCheckpoint('t1', 'Tests', { a: '1', b: '2' }, { result: 'pass' }, 100);

		assert.deepStrictEqual([
			restoreCheckpoint(checkpoint, 'Tests', { b: '2', a: '1' }),
			restoreCheckpoint(checkpoint, 'Tests', { a: '1', b: '3' }),
			restoreCheckpoint(checkpoint, 'Agent', { a: '1', b: '2' }),
			restoreCheckpoint(undefined, 'Tests', { a: '1', b: '2' }),
		], [{ result: 'pass' }, undefined, undefined, undefined]);
	});
});
