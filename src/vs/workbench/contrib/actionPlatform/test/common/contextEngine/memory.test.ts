/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { EMPTY_MEMORY, rememberFact, renderMemory } from '../../../common/contextEngine/memory.js';

suite('ActionPlatform task memory', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('dedupes, caps, expires and renders facts', () => {
		let state = rememberFact(EMPTY_MEMORY, { text: 'Uses pnpm', source: 'agent', createdAt: 1 }, 2);
		state = rememberFact(state, { text: 'uses  PNPM', source: 'user', createdAt: 2 }, 2);
		state = rememberFact(state, { text: 'Old', source: 'agent', createdAt: 3 }, 2);
		state = rememberFact(state, { text: 'Temp', source: 'agent', createdAt: 4, ttl: 5 }, 2);
		state = rememberFact(state, { text: 'Node 22', source: 'readme', createdAt: 5 }, 2);

		assert.deepStrictEqual({ count: state.facts.length, at6: renderMemory(state, 6), at10: renderMemory(state, 10) }, {
			count: 2,
			at6: '- Temp (agent)\n- Node 22 (readme)',
			at10: '- Node 22 (readme)',
		});
	});
});
