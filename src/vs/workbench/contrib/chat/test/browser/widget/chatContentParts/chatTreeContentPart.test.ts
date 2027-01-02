/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { TreePool } from '../../../../browser/widget/chatContentParts/chatTreeContentPart.js';

suite('TreePool', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes idle trees when it is cleared', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const pool = store.add(instantiationService.createInstance(TreePool, Event.None));
		const idle = pool.get();
		const used = pool.get();
		const disposed: string[] = [];
		store.add(idle.object.onDidDispose(() => disposed.push('idle')));
		store.add(used.object.onDidDispose(() => disposed.push('used')));

		idle.dispose();
		pool.clear();

		assert.deepStrictEqual(disposed, ['idle']);
	});
});
