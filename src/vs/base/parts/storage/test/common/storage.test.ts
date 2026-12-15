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

	test('setImmediately writes the value immediately, and the next flush does not write it again', () => runWithFakedTimers({}, async () => {
		const { storage, database } = await createStorage();

		// Pending changes. The next flush writes them, 100ms from now.
		void storage.set('a', 'pending');
		void storage.set('b', 'pending');
		void storage.set('other', 'pending');
		const changed: string[] = [];
		disposables.add(storage.onDidChangeStorage(e => changed.push(e.key)));

		await storage.setImmediately('a', 'new');
		await storage.setImmediately('b', undefined);
		await storage.setImmediately('c', 3);
		const read = ['a', 'b', 'c'].map(key => storage.get(key));
		await timeout(1000);

		assert.deepStrictEqual({ changed, read, updates: database.updates }, {
			changed: ['a', 'b', 'c'],
			read: ['new', undefined, '3'],
			updates: [
				{ at: 0, insert: { a: 'new' }, delete: [], notifyImmediately: true },
				{ at: 0, insert: {}, delete: ['b'], notifyImmediately: true },
				{ at: 0, insert: { c: '3' }, delete: [], notifyImmediately: true },
				{ at: 100, insert: { other: 'pending' }, delete: [], notifyImmediately: false },
			]
		});
	}));

	test('whenFlushed resolves when setImmediately wrote the last pending change', () => runWithFakedTimers({}, async () => {
		const { storage, database } = await createStorage();

		void storage.set('a', 'pending');
		const flushed = storage.whenFlushed();
		await storage.setImmediately('a', 'new');
		await flushed;

		assert.deepStrictEqual(database.updates.map(update => update.insert), [{ a: 'new' }]);
	}));

	test('setImmediately rejects when the database cannot write, and the value is not written later', () => runWithFakedTimers({}, async () => {
		const { storage, database } = await createStorage();

		void storage.set('a', 'pending');
		database.fails = true;
		const error = await storage.setImmediately('a', 'new').then(() => undefined, error => error.message);
		database.fails = false;
		await timeout(1000);

		assert.deepStrictEqual({ error, read: storage.get('a'), written: Object.fromEntries(await database.getItems()) }, {
			error: 'failed',
			read: 'new',
			written: {}
		});
	}));

	test('setImmediately is not ignored after close', async () => {
		const { storage, database } = await createStorage();

		await storage.close();
		void storage.set('ignored', 'value');
		await storage.setImmediately('key', 'value');

		assert.deepStrictEqual({ read: [storage.get('ignored'), storage.get('key')], written: Object.fromEntries(await database.getItems()) }, {
			read: [undefined, 'value'],
			written: { key: 'value' }
		});
	});
});
