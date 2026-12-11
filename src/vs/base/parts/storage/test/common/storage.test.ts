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

	test('a change that was taken is not written, unless it is put back', () => runWithFakedTimers({}, async () => {
		const database = new TestStorageDatabase();
		const storage = disposables.add(new Storage(database));
		await storage.init();
		const written = async () => Object.fromEntries(await database.getItems());

		// Values and removals that wait to be written
		await Promise.all([storage.set('removed', 'value'), storage.set('removedAndPutBack', 'value')]);
		void storage.set('taken', 'value');
		void storage.set('putBack', 'value');
		void storage.set('changedAgain', 'value');
		void storage.delete('removed');
		void storage.delete('removedAndPutBack');

		const taken = ['taken', 'putBack', 'changedAgain', 'removed', 'removedAndPutBack', 'unknown'].map(key => storage.takePending(key));
		void storage.set('changedAgain', 'newer value');
		for (const change of [taken[1], taken[2], taken[4]]) {
			void storage.restorePending(change!);
		}
		await timeout(1000);
		const afterPuttingBack = await written();

		// Nothing is left to write: whoever waits for that must not wait forever
		void storage.set('taken', 'another value');
		const flushed = storage.whenFlushed();
		storage.takePending('taken');
		await flushed;

		assert.deepStrictEqual({ taken, afterPuttingBack, inTheEnd: await written() }, {
			taken: [
				{ key: 'taken', value: 'value' },
				{ key: 'putBack', value: 'value' },
				{ key: 'changedAgain', value: 'value' },
				{ key: 'removed', value: undefined },
				{ key: 'removedAndPutBack', value: undefined },
				undefined
			],
			afterPuttingBack: { putBack: 'value', changedAgain: 'newer value', removed: 'value' },
			inTheEnd: { putBack: 'value', changedAgain: 'newer value', removed: 'value' }
		});
	}));
});