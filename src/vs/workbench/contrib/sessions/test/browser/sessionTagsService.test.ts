/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { SessionTagsService } from '../../browser/sessionTagsService.js';

suite('Session tags service', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps what agents set as suggestions until the user confirms it, and never overrides the user', () => {
		const service = store.add(new SessionTagsService(store.add(new InMemoryStorageService()), new NullLogService()));

		service.addTags(['a', 'b'], ['area', 'bug'], 'agent');
		service.setPriority(['a'], 1, 'agent');
		service.addTags(['b'], ['bug']);
		service.setPriority(['b'], 0);
		const kept = service.setPriority(['a', 'b'], 3, 'agent').kept;
		service.confirmSuggestions(['a'], 'tags');

		assert.deepStrictEqual({ a: service.getEntry('a'), b: service.getEntry('b'), kept }, {
			a: { tags: ['area', 'bug'], priority: 3, suggestedPriority: true },
			b: { tags: ['area', 'bug'], priority: 0, suggestedTags: ['area'] },
			kept: ['b'],
		});
	});
});
