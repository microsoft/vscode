/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../common/async.js';
import { runWithFakedTimers } from '../../../../test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../test/common/utils.js';
import { InMemoryStorageDatabase, IUpdateRequest, Storage } from '../../common/storage.js';

suite('Storage', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * A database that records every update, and that can be told to fail.
	 */
	class TestStorageDatabase extends InMemoryStorageDatabase {

		readonly updates: { readonly at: number; readonly insert: Record<string, string>; readonly delete: string[]; readonly notifyImmediately: boolean }[] = [];

		fails = false;

		private readonly created = Date.now();

		// Returns a copy, so that the storage does not share its cache with this database
		override async getItems(): Promise<Map<string, string>> {
			return new Map(await super.getItems());
		}

		override async updateItems(request: IUpdateRequest): Promise<void> {
			if (this.fails) {
				throw new Error('failed');
			}
			this.updates.push({
				at: Date.now() - this.created,
				insert: Object.fromEntries(request.insert ?? []),
				delete: [...request.delete ?? []],
				notifyImmediately: request.notifyImmediately === true
			});
			return super.updateItems(request);
		}
	}

	async function createStorage(): Promise<{ readonly storage: Storage; readonly database: TestStorageDatabase }> {
		const database = new TestStorageDatabase();
		const storage = disposables.add(new Storage(database));
		await storage.init();
		return { storage, database };
	}

	test('flushImmediately writes all pending changes in one update immediately, and the next flush has nothing left to write', () => runWithFakedTimers({}, async () => {
		const { storage, database } = await createStorage();

		// Pending changes. A normal flush writes them 100ms from now.
		void storage.set('a', 'value');
		void storage.set('b', 2);
		const flushed = storage.whenFlushed();
		await storage.flushImmediately();
		await flushed;

		void storage.delete('a');
		await storage.flushImmediately();
		await timeout(1000);

		assert.deepStrictEqual(database.updates, [
			{ at: 0, insert: { a: 'value', b: '2' }, delete: [], notifyImmediately: true },
			{ at: 0, insert: {}, delete: ['a'], notifyImmediately: true },
		]);
	}));

	test('flushImmediately asks the database to notify immediately, also when nothing is pending', () => runWithFakedTimers({}, async () => {
		const { storage, database } = await createStorage();

		await storage.flushImmediately();

		assert.deepStrictEqual(database.updates, [{ at: 0, insert: {}, delete: [], notifyImmediately: true }]);
	}));

	test('flushImmediately rejects when the database cannot write, and the changes are not written later', () => runWithFakedTimers({}, async () => {
		const { storage, database } = await createStorage();

		void storage.set('a', 'value');
		database.fails = true;
		const error = await storage.flushImmediately().then(() => undefined, error => error.message);
		database.fails = false;
		await timeout(1000);

		assert.deepStrictEqual({ error, read: storage.get('a'), written: Object.fromEntries(await database.getItems()) }, {
			error: 'failed',
			read: 'value',
			written: {}
		});
	}));

	test('flushImmediately rejects after close', async () => {
		const { storage, database } = await createStorage();

		await storage.close();
		void storage.set('ignored', 'value');
		const result = await storage.flushImmediately().then(() => 'resolved', () => 'rejected');

		assert.deepStrictEqual({ result, updates: database.updates }, { result: 'rejected', updates: [] });
	});
});
