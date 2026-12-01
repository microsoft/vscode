/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { AuthProviderType } from '../github';
import { Log } from '../common/logger';
import { SecretStorageMemento } from '../common/secretStorageMemento';
import { TestSecretStorage } from './testSecretStorage';

suite('SecretStorageMemento', () => {

	let logger: Log;
	let secrets: TestSecretStorage;
	let memento: SecretStorageMemento;

	setup(() => {
		logger = new Log(AuthProviderType.github);
		secrets = new TestSecretStorage();
		memento = new SecretStorageMemento(secrets, logger);
	});

	teardown(() => {
		sinon.restore();
		memento.dispose();
		secrets.dispose();
	});

	test('reads a key once, and again only after storage tells of a change to that key', async () => {
		await secrets.store('a', JSON.stringify(['a1']));
		await secrets.store('b', JSON.stringify(['b1']));
		const reads = sinon.spy(secrets, 'get');

		const before = [await memento.get('a'), await memento.get('b'), await memento.get('a')];
		// Another window writes one of the keys.
		await secrets.store('a', JSON.stringify(['a2']));
		const after = [await memento.get('a'), await memento.get('b')];

		assert.deepStrictEqual({ before, after, reads: reads.args.map(([key]) => key) }, {
			before: [['a1'], ['b1'], ['a1']],
			after: [['a2'], ['b1']],
			reads: ['a', 'b', 'a']
		});
	});

	test('a read under way when its key changes returns what is current', async () => {
		await secrets.store('key', JSON.stringify('old'));
		const read = sinon.stub(secrets, 'get').callsFake(async key => {
			read.restore();
			const old = await secrets.get(key);
			await secrets.store(key, JSON.stringify('new'));
			return old;
		});

		assert.deepStrictEqual(await memento.get('key'), 'new');
	});

	test('a failed read rejects, is not tried again within the call even when its key changes, and is tried again at the next call', async () => {
		await secrets.store('key', JSON.stringify('stored'));
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().callsFake(async () => {
			await secrets.store('key', JSON.stringify('changed'));
			throw new Error('the keychain is locked');
		});
		read.callThrough();

		const first = await memento.get('key').then(value => `resolved: ${value}`, (e: Error) => `rejected: ${e.message}`);
		const readsInFirst = read.callCount;
		const next = await memento.get('key');

		assert.deepStrictEqual({ first, readsInFirst, next }, {
			first: 'rejected: the keychain is locked',
			readsInFirst: 1,
			next: 'changed'
		});
	});

	test('a value that cannot be parsed, an empty one included, reads as undefined and is logged', async () => {
		const errors = sinon.stub(logger, 'error');
		await secrets.store('text', 'not json');
		await secrets.store('empty', '');

		const values = { text: await memento.get('text'), empty: await memento.get('empty') };

		assert.deepStrictEqual({ values, logged: errors.callCount }, { values: { text: undefined, empty: undefined }, logged: 2 });
	});

	test('an update is held before it is written, as a copy, and stays held when the write fails', async () => {
		secrets.writeError = new Error('the keychain is locked');
		const reads = sinon.spy(secrets, 'get');
		const value = { rows: ['mona'] };

		const update = await memento.update('key', value).then(() => 'resolved', (e: Error) => `rejected: ${e.message}`);
		value.rows.push('hubot');
		const held = await memento.get('key');

		assert.deepStrictEqual({ update, held, reads: reads.callCount, stored: await secrets.get('key') }, {
			update: 'rejected: the keychain is locked',
			held: { rows: ['mona'] },
			reads: 0,
			stored: undefined
		});
	});

	test('updating a key to undefined deletes it', async () => {
		await memento.update('key', 'stored');

		await memento.update('key', undefined);

		assert.deepStrictEqual({ held: await memento.get('key'), stored: await secrets.get('key'), keys: await secrets.keys() }, {
			held: undefined,
			stored: undefined,
			keys: []
		});
	});

	test('lists the keys storage holds', async () => {
		await secrets.store('a', JSON.stringify('a1'));
		await secrets.store('b', JSON.stringify('b1'));

		assert.deepStrictEqual([...await memento.keys()].sort(), ['a', 'b']);
	});

	test('lists a key from the moment it is updated, before its write has reached storage', async () => {
		let land!: () => void;
		const landed = new Promise<void>(resolve => land = resolve);
		const store = sinon.stub(secrets, 'store').callsFake(async (key, value) => {
			await landed;
			return store.wrappedMethod.call(secrets, key, value);
		});

		const update = memento.update('key', 'value');
		const listed = await memento.keys();
		land();
		await update;

		assert.deepStrictEqual({ listed, stored: await secrets.keys() }, { listed: ['key'], stored: ['key'] });
	});

	test('lists a key whose write failed, also once storage has told of a change to another key', async () => {
		secrets.writeError = new Error('the keychain is locked');
		await memento.update('key', 'value').catch(() => { });
		const listed = await memento.keys();
		secrets.writeError = undefined;

		// Another window writes another key, so storage is listed again.
		await secrets.store('other', JSON.stringify('other'));

		assert.deepStrictEqual({ listed, afterAChange: [...await memento.keys()].sort() }, {
			listed: ['key'],
			afterAChange: ['key', 'other']
		});
	});

	test('does not list a key updated to undefined, also when its delete failed', async () => {
		await secrets.store('deleted', JSON.stringify('stored'));
		await secrets.store('failed', JSON.stringify('stored'));
		await memento.keys();

		await memento.update('deleted', undefined);
		secrets.writeError = new Error('the keychain is locked');
		await memento.update('failed', undefined).catch(() => { });
		secrets.writeError = undefined;

		assert.deepStrictEqual({ listed: await memento.keys(), stored: await secrets.keys() }, {
			listed: [],
			stored: ['failed']
		});
	});

	test('lists a key another window stored at the next call, and the calls in between share one listing', async () => {
		await secrets.store('a', JSON.stringify('a1'));
		const listings = sinon.spy(secrets, 'keys');

		const before = [await memento.keys(), await memento.keys()];
		await secrets.store('b', JSON.stringify('b1'));
		const after = [[...await memento.keys()].sort(), [...await memento.keys()].sort()];

		assert.deepStrictEqual({ before, after, listings: listings.callCount }, {
			before: [['a'], ['a']],
			after: [['a', 'b'], ['a', 'b']],
			listings: 2
		});
	});

	test('a listing under way when storage tells of a change is not answered', async () => {
		await secrets.store('a', JSON.stringify('a1'));
		const list = sinon.stub(secrets, 'keys').callsFake(async () => {
			list.restore();
			const old = await secrets.keys();
			await secrets.store('b', JSON.stringify('b1'));
			return old;
		});

		assert.deepStrictEqual([...await memento.keys()].sort(), ['a', 'b']);
	});

	test('rejects when storage cannot be listed, and lists again at the next call', async () => {
		await secrets.store('a', JSON.stringify('a1'));
		const list = sinon.stub(secrets, 'keys');
		list.onFirstCall().rejects(new Error('the keychain is locked'));
		list.callThrough();

		const first = await memento.keys().then(keys => `resolved: ${keys}`, (e: Error) => `rejected: ${e.message}`);
		const next = await memento.keys();

		assert.deepStrictEqual({ first, next }, { first: 'rejected: the keychain is locked', next: ['a'] });
	});

	test('lists a key whose read fails as storage lists it', async () => {
		await secrets.store('key', JSON.stringify('value'));
		let fail!: () => void;
		const failing = new Promise<never>((_, reject) => fail = () => reject(new Error('the keychain is locked')));
		sinon.stub(secrets, 'get').returns(failing);

		const read = memento.get('key').then(() => 'resolved', (e: Error) => `rejected: ${e.message}`);
		const listing = memento.keys();
		// The listing is waiting for the read that is under way when that read fails.
		await new Promise(resolve => setTimeout(resolve, 0));
		fail();

		assert.deepStrictEqual({ listed: await listing, read: await read }, {
			listed: ['key'],
			read: 'rejected: the keychain is locked'
		});
	});

	test('once disposed, a change is no longer heard', async () => {
		await secrets.store('key', JSON.stringify('old'));
		await memento.get('key');

		memento.dispose();
		await secrets.store('key', JSON.stringify('new'));

		assert.deepStrictEqual(await memento.get('key'), 'old');
	});
});
