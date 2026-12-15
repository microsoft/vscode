/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../common/async.js';
import { runWithFakedTimers } from '../../../../test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../test/common/utils.js';
import { InMemoryStorageDatabase, Storage } from '../../common/storage.js';

suite('Storage', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * A database that returns a copy of its items. The test can then
	 * check what was really written to the database.
	 */
	class TestStorageDatabase extends InMemoryStorageDatabase {
		override async getItems(): Promise<Map<string, string>> {
			return new Map(await super.getItems());
		}
	}

	test('discardPending removes a pending change before it is written', () => runWithFakedTimers({}, async () => {
		const database = new TestStorageDatabase();
		const storage = disposables.add(new Storage(database));
		await storage.init();
		const written = async () => Object.fromEntries(await database.getItems());

		// Create pending inserts and a pending delete
		await storage.set('removed', 'value');
		void storage.set('discarded', 'value');
		void storage.set('kept', 'value');
		void storage.delete('removed');

		storage.discardPending('discarded');
		storage.discardPending('removed');
		storage.discardPending('unknown');
		const read = [storage.get('discarded'), storage.get('removed')]; // the cached values do not change
		await timeout(1000);
		const afterDiscarding = await written();

		// No pending change is left. `whenFlushed` must still resolve.
		void storage.set('discarded', 'another value');
		const flushed = storage.whenFlushed();
		storage.discardPending('discarded');
		await flushed;

		assert.deepStrictEqual({ read, afterDiscarding, inTheEnd: await written() }, {
			read: ['value', undefined],
			afterDiscarding: { removed: 'value', kept: 'value' },
			inTheEnd: { removed: 'value', kept: 'value' }
		});
	}));
});