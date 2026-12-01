/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { AuthProviderType } from '../github';
import { Log } from '../common/logger';
import { SecretStorageMemento } from '../common/secretStorageMemento';
import { holdNextRead, holdNextWrite, TestSecretStorage } from './testSecretStorage';

suite('SecretStorageMemento', () => {

	let logger: Log;
	let secrets: TestSecretStorage;
	let memento: SecretStorageMemento;

	setup(() => {
		logger = new Log(AuthProviderType.github);
		secrets = new TestSecretStorage();
		memento = new SecretStorageMemento(secrets, 'links/', logger);
	});

	teardown(() => {
		sinon.restore();
		memento.dispose();
		secrets.dispose();
	});

	async function entries(): Promise<Record<string, unknown>> {
		return Object.fromEntries(await memento.entries());
	}

	function outcome(result: Promise<unknown>): Promise<string> {
		return result.then(() => 'resolved', (e: Error) => `rejected: ${e.message}`);
	}

	test('gives the keys under the prefix, and reads storage again only after it tells of a change to one of them', async () => {
		await secrets.store('links/a', JSON.stringify(['a1']));
		await secrets.store('links/b', JSON.stringify(['b1']));
		await secrets.store('other', JSON.stringify(['o1']));
		const listings = sinon.spy(secrets, 'keys');
		const reads = sinon.spy(secrets, 'get');

		const before = [await entries(), await entries()];
		// Another window writes a key outside the prefix, and then one under it.
		await secrets.store('other', JSON.stringify(['o2']));
		const afterOutside = await entries();
		const listingsSoFar = listings.callCount;
		await secrets.store('links/a', JSON.stringify(['a2']));
		const after = [await entries(), await entries()];

		assert.deepStrictEqual({ before, afterOutside, listingsSoFar, after, listings: listings.callCount, reads: reads.args.map(([key]) => key) }, {
			before: [{ a: ['a1'], b: ['b1'] }, { a: ['a1'], b: ['b1'] }],
			afterOutside: { a: ['a1'], b: ['b1'] },
			listingsSoFar: 1,
			after: [{ a: ['a2'], b: ['b1'] }, { a: ['a2'], b: ['b1'] }],
			listings: 2,
			reads: ['links/a', 'links/b', 'links/a', 'links/b']
		});
	});

	test('calls made together share one reading', async () => {
		await secrets.store('links/a', JSON.stringify('a1'));
		const listings = sinon.spy(secrets, 'keys');

		const answers = await Promise.all([entries(), entries()]);

		assert.deepStrictEqual({ answers, listings: listings.callCount }, { answers: [{ a: 'a1' }, { a: 'a1' }], listings: 1 });
	});

	test('a reading under way when storage tells of a change is not answered', async () => {
		await secrets.store('links/a', JSON.stringify('a1'));
		await secrets.store('links/b', JSON.stringify('b1'));
		const held = holdNextRead(secrets, 'links/b');

		const reading = entries();
		await held.started;
		// Another window deletes a key this reading has already read.
		await secrets.delete('links/a');
		held.release();

		assert.deepStrictEqual(await reading, { b: 'b1' });
	});

	test('a failed reading rejects, is not tried again within the call even when a key changes, and is tried again at the next call', async () => {
		await secrets.store('links/key', JSON.stringify('stored'));
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().callsFake(async () => {
			await secrets.store('links/key', JSON.stringify('changed'));
			throw new Error('the keychain is locked');
		});
		read.callThrough();

		const first = await outcome(memento.entries());
		const readsInFirst = read.callCount;
		const next = await entries();

		assert.deepStrictEqual({ first, readsInFirst, next }, {
			first: 'rejected: the keychain is locked',
			readsInFirst: 1,
			next: { key: 'changed' }
		});
	});

	test('rejects when storage cannot be listed, and reads again at the next call', async () => {
		await secrets.store('links/a', JSON.stringify('a1'));
		const list = sinon.stub(secrets, 'keys');
		list.onFirstCall().rejects(new Error('the keychain is locked'));
		list.callThrough();

		const first = await outcome(memento.entries());
		const next = await entries();

		assert.deepStrictEqual({ first, next }, { first: 'rejected: the keychain is locked', next: { a: 'a1' } });
	});

	test('a value that cannot be parsed, an empty one included, is left out and logged once', async () => {
		const errors = sinon.stub(logger, 'error');
		await secrets.store('links/text', 'not json');
		await secrets.store('links/empty', '');
		await secrets.store('links/good', JSON.stringify('value'));

		const answers = [await entries(), await entries()];

		assert.deepStrictEqual({ answers, logged: errors.callCount }, { answers: [{ good: 'value' }, { good: 'value' }], logged: 2 });
	});

	test('a key deleted between the listing and its read is left out', async () => {
		await secrets.store('links/a', JSON.stringify('a1'));
		await secrets.store('links/b', JSON.stringify('b1'));
		const errors = sinon.spy(logger, 'error');
		const read = sinon.stub(secrets, 'get').callsFake(async key => key === 'links/b' ? undefined : read.wrappedMethod.call(secrets, key));

		assert.deepStrictEqual({ read: await entries(), errors: errors.callCount }, { read: { a: 'a1' }, errors: 0 });
	});

	test('an update is read from the moment it is made, before its write has reached storage', async () => {
		const held = holdNextWrite(secrets);

		const update = memento.update('key', 'value');
		const read = await entries();
		held.release();
		await update;

		assert.deepStrictEqual({ read, stored: await secrets.keys() }, { read: { key: 'value' }, stored: ['links/key'] });
	});

	test('an update whose write fails rejects and is still read, as a copy, also once storage has told of a change to another key', async () => {
		secrets.writeError = new Error('the keychain is locked');
		const value = { accounts: ['mona'] };

		const update = await outcome(memento.update('key', value));
		value.accounts.push('hubot');
		const read = await entries();
		secrets.writeError = undefined;
		// Another window writes another key, so storage is read again.
		await secrets.store('links/other', JSON.stringify('other'));

		assert.deepStrictEqual({ update, read, afterAChange: await entries(), stored: await secrets.get('links/key') }, {
			update: 'rejected: the keychain is locked',
			read: { key: { accounts: ['mona'] } },
			afterAChange: { key: { accounts: ['mona'] }, other: 'other' },
			stored: undefined
		});
	});

	test('an update whose write failed is forgotten when storage tells of a change to its key', async () => {
		secrets.writeError = new Error('the keychain is locked');
		await memento.update('key', 'mine').catch(() => { });
		secrets.writeError = undefined;
		const mine = await entries();

		// Another window writes the key.
		await secrets.store('links/key', JSON.stringify('theirs'));

		assert.deepStrictEqual({ mine, afterTheirs: await entries() }, { mine: { key: 'mine' }, afterTheirs: { key: 'theirs' } });
	});

	test('updating a key to undefined deletes it, and it is not read here also when the delete failed', async () => {
		await secrets.store('links/deleted', JSON.stringify('stored'));
		await secrets.store('links/failed', JSON.stringify('stored'));
		await entries();

		await memento.update('deleted', undefined);
		secrets.writeError = new Error('the keychain is locked');
		const failed = await outcome(memento.update('failed', undefined));
		secrets.writeError = undefined;

		assert.deepStrictEqual({ failed, read: await entries(), stored: await secrets.keys() }, {
			failed: 'rejected: the keychain is locked',
			read: {},
			stored: ['links/failed']
		});
	});

	test('once disposed, a change is no longer heard', async () => {
		await secrets.store('links/key', JSON.stringify('old'));
		await entries();

		memento.dispose();
		await secrets.store('links/key', JSON.stringify('new'));

		assert.deepStrictEqual(await entries(), { key: 'old' });
	});
});
