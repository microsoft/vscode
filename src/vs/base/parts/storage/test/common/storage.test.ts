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
	 * A database that does not hand out the map it keeps its items in,
	 * so that only what was written to it can be read from it.
	 */
	class TestStorageDatabase extends InMemoryStorageDatabase {
		override async getItems(): Promise<Map<string, string>> {
			return new Map(await super.getItems());
		}
	}

	test('a change that was discarded is not written', () => runWithFakedTimers({}, async () => {
		const database = new TestStorageDatabase();
		const storage = disposables.add(new Storage(database));
		await storage.init();
		const written = async () => Object.fromEntries(await database.getItems());

		// Values and a removal that wait to be written
		await storage.set('removed', 'value');
		void storage.set('discarded', 'value');
		void storage.set('changedSince', 'newer value');
		void storage.set('kept', 'value');
		void storage.delete('removed');

		storage.discardPending('discarded', 'value');
		storage.discardPending('changedSince', 'value');
		storage.discardPending('removed', undefined);
		storage.discardPending('unknown', 'value');
		await timeout(1000);
		const afterDiscarding = await written();

		// Nothing is left to write: whoever waits for that must not wait forever
		void storage.set('discarded', 'another value');
		const flushed = storage.whenFlushed();
		storage.discardPending('discarded', 'another value');
		await flushed;

		assert.deepStrictEqual({ afterDiscarding, inTheEnd: await written() }, {
			afterDiscarding: { removed: 'value', changedSince: 'newer value', kept: 'value' },
			inTheEnd: { removed: 'value', changedSince: 'newer value', kept: 'value' }
		});
	}));
});