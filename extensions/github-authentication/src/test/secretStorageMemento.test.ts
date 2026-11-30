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
		secrets.storeError = new Error('the keychain is locked');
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

	test('once disposed, a change is no longer heard', async () => {
		await secrets.store('key', JSON.stringify('old'));
		await memento.get('key');

		memento.dispose();
		await secrets.store('key', JSON.stringify('new'));

		assert.deepStrictEqual(await memento.get('key'), 'old');
	});
});
