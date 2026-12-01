/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { AccountLinks } from '../common/accountLinks';
import { AuthProviderType } from '../github';
import { Log } from '../common/logger';
import { SecretStorageMemento } from '../common/secretStorageMemento';
import { holdNextRead, holdNextWrite, rewriteSameValue, spyOnWrites, TestSecretStorage } from './testSecretStorage';

const STORAGE_KEY = 'github.auth.microsoftAccountLinks';
const PREFIX = `${STORAGE_KEY}/`;

function account(id: string, label: string): vscode.AuthenticationSessionAccountInformation {
	return { id, label };
}

/** The secret a GitHub account's row is kept under. */
function rowKey(gitHubAccountLabel: string): string {
	return `${PREFIX}${gitHubAccountLabel}`;
}

suite('AccountLinks', () => {

	let logger: Log;
	let secrets: TestSecretStorage;
	let links: AccountLinks;

	/** A table over the same storage, as another window has it. */
	function openTable(storage: TestSecretStorage = secrets): AccountLinks {
		return new AccountLinks(new SecretStorageMemento(storage, logger), STORAGE_KEY, logger);
	}

	setup(() => {
		logger = new Log(AuthProviderType.github);
		secrets = new TestSecretStorage();
		links = openTable();
	});

	teardown(() => {
		sinon.restore();
		secrets.dispose();
	});

	/** The GitHub accounts storage has a row for, whatever this window holds in memory, sorted. */
	async function storedAccounts(storage: TestSecretStorage = secrets): Promise<string[]> {
		return (await storage.keys()).filter(key => key.startsWith(PREFIX)).map(key => key.slice(PREFIX.length)).sort();
	}

	/** The GitHub accounts a table lists, sorted, or `undefined` when it could not read them. */
	async function linkedAccounts(table: AccountLinks): Promise<string[] | undefined> {
		return (await table.linkedAccounts())?.map(link => link.gitHubAccountLabel).sort();
	}

	test('remembers one Microsoft account per GitHub account, and rewrites rather than duplicating', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		const beforeDisagreement = await links.microsoftAccountFor('mona_contoso');

		// Discovery is the authority: if it resolves a different GitHub account for a Microsoft one
		// we already have a row for, the row moves rather than the sign in failing.
		await links.link('mona@contoso.com', account('3', 'octocat_contoso'));

		assert.deepStrictEqual({
			beforeDisagreement,
			mona: await links.microsoftAccountFor('mona_contoso'),
			hubot: await links.microsoftAccountFor('hubot_contoso'),
			octocat: await links.microsoftAccountFor('octocat_contoso'),
			unknown: await links.microsoftAccountFor('nobody'),
			rows: (await storedAccounts()).length,
		}, {
			beforeDisagreement: 'mona@contoso.com',
			mona: undefined,
			hubot: 'hubot@contoso.com',
			octocat: 'mona@contoso.com',
			unknown: undefined,
			rows: 2,
		});
	});

	test('signing out of the GitHub account clears the row', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));

		await links.unlinkGitHubAccount('mona_contoso');

		assert.deepStrictEqual({
			mona: await links.microsoftAccountFor('mona_contoso'),
			hubot: await links.microsoftAccountFor('hubot_contoso'),
			rows: (await storedAccounts()).length,
		}, {
			mona: undefined,
			hubot: 'hubot@contoso.com',
			rows: 1,
		});
	});

	test('a row is keyed by GitHub label, so the same account under a new id rewrites it', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		// A session read back from the Keychain can carry a placeholder id, an old numeric one, or
		// one from a lookup that failed, so the id is no way to tell one account from another.
		await links.link('mona@contoso.com', account('<unknown>', 'mona_contoso'));

		assert.deepStrictEqual(await links.linkedAccounts(), [
			{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountId: '<unknown>', gitHubAccountLabel: 'mona_contoso' }
		]);
	});

	test('hands back every mapping, which is what a fresh window rebuilds its sessions from', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		await links.unlinkGitHubAccount('mona_contoso');

		assert.deepStrictEqual(await links.linkedAccounts(), [
			{ microsoftAccountLabel: 'hubot@contoso.com', gitHubAccountId: '2', gitHubAccountLabel: 'hubot_contoso' }
		]);
	});

	test('each GitHub account is a secret of its own', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));

		assert.deepStrictEqual((await secrets.keys()).sort(), [rowKey('hubot_contoso'), rowKey('mona_contoso')]);
	});

	test('an agreement through the Microsoft account of another row removes that row\'s secret', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		await links.link('mona@contoso.com', account('3', 'octocat_contoso'));

		assert.deepStrictEqual(await secrets.keys(), [rowKey('octocat_contoso')]);
	});

	test('a stored row of another shape, or whose label is not its key\'s, is left out and logged', async () => {
		await secrets.store(rowKey('mona_contoso'), JSON.stringify({ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'octocat_contoso', gitHubAccountId: '1' }));
		await secrets.store(rowKey('hubot_contoso'), JSON.stringify({ gitHubAccountLabel: 'hubot_contoso' }));
		await secrets.store(rowKey('octocat_contoso'), JSON.stringify({ microsoftAccountLabel: 'octocat@contoso.com', gitHubAccountLabel: 'octocat_contoso', gitHubAccountId: '3' }));
		const errors = sinon.spy(logger, 'error');

		const linked = await links.linkedAccounts();

		assert.deepStrictEqual({ linked, errors: errors.callCount }, {
			// A key names the row it holds, so one engine never takes a secret of another for its own.
			linked: [{ microsoftAccountLabel: 'octocat@contoso.com', gitHubAccountLabel: 'octocat_contoso', gitHubAccountId: '3' }],
			errors: 2
		});
	});

	test('the one secret all rows were once kept under is neither listed nor removed', async () => {
		const old = JSON.stringify([{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'hubot_contoso', gitHubAccountId: '2' }]);
		await secrets.store(STORAGE_KEY, old);

		const before = await linkedAccounts(links);
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual({ before, after: await linkedAccounts(links), old: await secrets.get(STORAGE_KEY) }, {
			before: [],
			after: ['mona_contoso'],
			old
		});
	});

	test('a sign out that could not be written still holds, and the next change of any kind finishes it', async () => {
		const nextChanges: Record<string, (table: AccountLinks) => Promise<void>> = {
			agreement: table => table.link('hubot@contoso.com', account('2', 'hubot_contoso')),
			signOutOfAnAccountWithNoRow: table => table.unlinkGitHubAccount('octocat_contoso'),
			conditionalRemovalOfNothing: table => table.unlinkIfLinkedThrough('hubot_contoso', 'someone-else@contoso.com'),
		};
		const results: Record<string, unknown> = {};
		for (const [kind, nextChange] of Object.entries(nextChanges)) {
			const storage = new TestSecretStorage();
			const table = openTable(storage);
			await table.link('mona@contoso.com', account('1', 'mona_contoso'));
			await table.link('hubot@contoso.com', account('2', 'hubot_contoso'));

			// A row is what authorizes minting a token for an account with nothing shown to the user, so
			// a sign out that only half landed would sign them straight back in on the next read.
			storage.writeError = new Error('the keychain is locked');
			await table.unlinkGitHubAccount('mona_contoso');
			const whileFailing = await linkedAccounts(table);
			const stillStored = await storedAccounts(storage);

			storage.writeError = undefined;
			await nextChange(table);

			// Any later change deletes the row, so the sign out stops depending on memory.
			results[kind] = { whileFailing, stillStored, afterwards: await storedAccounts(storage) };
			storage.dispose();
		}

		const expected = { whileFailing: ['hubot_contoso'], stillStored: ['hubot_contoso', 'mona_contoso'], afterwards: ['hubot_contoso'] };
		assert.deepStrictEqual(results, {
			agreement: expected,
			signOutOfAnAccountWithNoRow: expected,
			conditionalRemovalOfNothing: expected
		});
	});

	test('a sign out that could not be written still holds when another window writes the row again', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		secrets.writeError = new Error('the keychain is locked');
		await links.unlinkGitHubAccount('mona_contoso');
		secrets.writeError = undefined;

		// Storage tells of a change to the row, so this window no longer holds it as deleted.
		await rewriteSameValue(secrets, rowKey('mona_contoso'));

		assert.deepStrictEqual({ linked: await linkedAccounts(links), stored: await storedAccounts() }, {
			linked: [],
			stored: ['mona_contoso']
		});
	});

	/**
	 * A read of the rows during which another window changes mona's row, while hubot's row, which
	 * another window has just written again, is still being read from storage.
	 */
	async function readWhileAnotherRowIsBeingRead(change: () => Promise<void>): Promise<{ answered: unknown; next: unknown }> {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		await links.linkedAccounts();
		await rewriteSameValue(secrets, rowKey('hubot_contoso'));
		const summary = (rows: Awaited<ReturnType<AccountLinks['linkedAccounts']>>) =>
			rows?.map(link => `${link.gitHubAccountLabel} through ${link.microsoftAccountLabel}`).sort();

		const held = holdNextRead(secrets, rowKey('hubot_contoso'));
		const reading = links.linkedAccounts();
		await held.started;
		await change();
		held.release();

		return { answered: summary(await reading), next: summary(await links.linkedAccounts()) };
	}

	test('a row removed by another window while another row is being read is not in the answer', async () => {
		const hubot = 'hubot_contoso through hubot@contoso.com';

		assert.deepStrictEqual(await readWhileAnotherRowIsBeingRead(() => secrets.delete(rowKey('mona_contoso'))), {
			answered: [hubot], next: [hubot]
		});
	});

	test('a row replaced by another window while another row is being read is answered as replaced', async () => {
		const rows = ['hubot_contoso through hubot@contoso.com', 'mona_contoso through other@contoso.com'];

		assert.deepStrictEqual(await readWhileAnotherRowIsBeingRead(() => openTable().link('other@contoso.com', account('1', 'mona_contoso'))), {
			answered: rows, next: rows
		});
	});

	test('a row removed by another window while another row is being read gives no answer when the rows then cannot be listed', async () => {
		const result = await readWhileAnotherRowIsBeingRead(async () => {
			await secrets.delete(rowKey('mona_contoso'));
			const list = sinon.stub(secrets, 'keys');
			list.onFirstCall().rejects(new Error('the keychain is locked'));
			list.callThrough();
		});

		// The rows as first read still have mona's, and nothing shows they are current.
		assert.deepStrictEqual(result, { answered: undefined, next: ['hubot_contoso through hubot@contoso.com'] });
	});

	test('rows that are all held are answered without asking storage, and rows that cannot be read are not read a second time', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.linkedAccounts();
		const lists = sinon.spy(secrets, 'keys');
		const reads = sinon.spy(secrets, 'get');

		const held = await linkedAccounts(links);
		const heldAsked = lists.callCount + reads.callCount;
		lists.restore();
		// Another window, which holds nothing, and whose listing fails.
		const failing = sinon.stub(secrets, 'keys').rejects(new Error('the keychain is locked'));
		const unreadable = await openTable().linkedAccounts();

		assert.deepStrictEqual({ held, heldAsked, unreadable, listings: failing.callCount }, {
			held: ['mona_contoso'], heldAsked: 0, unreadable: undefined, listings: 1
		});
	});

	test('rows that cannot be read give no answer rather than no rows', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const other = openTable();
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().rejects(new Error('the keychain is locked'));
		read.callThrough();

		assert.deepStrictEqual({
			whileFailing: await other.linkedAccounts(),
			next: await linkedAccounts(other)
		}, {
			// No rows would make a caller drop every session minted from them.
			whileFailing: undefined,
			next: ['mona_contoso']
		});
	});

	test('rows whose keys cannot be listed give no answer rather than no rows', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const other = openTable();
		const list = sinon.stub(secrets, 'keys');
		list.onFirstCall().rejects(new Error('the keychain is locked'));
		list.callThrough();

		assert.deepStrictEqual({
			whileFailing: await other.linkedAccounts(),
			next: await linkedAccounts(other)
		}, {
			whileFailing: undefined,
			next: ['mona_contoso']
		});
	});

	test('a row deleted between listing the keys and reading it is left out quietly', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		const other = openTable();
		// Another window deletes the row after this one has listed its key.
		const read = sinon.stub(secrets, 'get').callsFake(async key => key === rowKey('hubot_contoso') ? undefined : read.wrappedMethod.call(secrets, key));
		const errors = sinon.spy(logger, 'error');

		const linked = await linkedAccounts(other);

		assert.deepStrictEqual({ linked, errors: errors.callCount }, { linked: ['mona_contoso'], errors: 0 });
	});

	test('a row that cannot be parsed is left out, and the next agreement replaces it', async () => {
		await secrets.store(rowKey('mona_contoso'), 'not json');

		const unparsable = await links.linkedAccounts();
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual({ unparsable, stored: await secrets.get(rowKey('mona_contoso')) }, {
			unparsable: [],
			stored: JSON.stringify({ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'mona_contoso', gitHubAccountId: '1' })
		});
	});

	test('rows this window wrote are read back once, because storage tells of the write', async () => {
		const reads = sinon.spy(secrets, 'get');

		// The agreement reads its row back after writing it, and that read is the one held.
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const linked = await linkedAccounts(links);
		await links.linkedAccounts();

		assert.deepStrictEqual({ linked, reads: reads.callCount }, {
			linked: ['mona_contoso'],
			reads: 1
		});
	});

	test('signing back in to an account undoes a sign out that never reached storage', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		secrets.writeError = new Error('the keychain is locked');
		await links.unlinkGitHubAccount('mona_contoso');

		// The user agreeing to the account again is the one thing that outranks having signed out
		// of it, whether or not the sign out was ever written down.
		secrets.writeError = undefined;
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual(await links.linkedAccounts(), [
			{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountId: '1', gitHubAccountLabel: 'mona_contoso' }
		]);
	});

	test('an agreement made while the rows cannot be read stores its own row and removes no other', async () => {
		const other = openTable();
		await other.link('mona@contoso.com', account('1', 'mona_contoso'));
		await other.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().rejects(new Error('the keychain is locked'));
		read.callThrough();

		// Mona's row names the same Microsoft account, but that is not known until the rows are read.
		await links.link('mona@contoso.com', account('3', 'octocat_contoso'));
		const whileLocked = await storedAccounts();
		await links.link('mona@contoso.com', account('3', 'octocat_contoso'));

		assert.deepStrictEqual({ whileLocked, afterwards: await storedAccounts() }, {
			whileLocked: ['hubot_contoso', 'mona_contoso', 'octocat_contoso'],
			afterwards: ['hubot_contoso', 'octocat_contoso']
		});
	});

	test('an agreement made while the rows cannot be read still finishes a sign out that never reached storage', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		secrets.writeError = new Error('the keychain is locked');
		await links.unlinkGitHubAccount('mona_contoso');
		secrets.writeError = undefined;

		// Another window writes hubot's row again, so this window reads it again.
		await rewriteSameValue(secrets, rowKey('hubot_contoso'));
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().rejects(new Error('the keychain is locked'));
		read.callThrough();
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));

		assert.deepStrictEqual({
			linked: await linkedAccounts(links),
			stored: await storedAccounts()
		}, {
			linked: ['hubot_contoso'],
			stored: ['hubot_contoso']
		});
	});

	test('sign outs of two accounts started together remove both', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));

		await Promise.all([links.unlinkGitHubAccount('mona_contoso'), links.unlinkGitHubAccount('hubot_contoso')]);

		assert.deepStrictEqual({ linked: await links.linkedAccounts(), stored: await storedAccounts() }, {
			linked: [],
			stored: []
		});
	});

	test('agreements to two accounts started together keep both', async () => {
		await Promise.all([
			links.link('mona@contoso.com', account('1', 'mona_contoso')),
			links.link('hubot@contoso.com', account('2', 'hubot_contoso'))
		]);

		assert.deepStrictEqual(await storedAccounts(), ['hubot_contoso', 'mona_contoso']);
	});

	test('agreements to two accounts through one Microsoft account started together keep the later one', async () => {
		await Promise.all([
			links.link('mona@contoso.com', account('1', 'mona_contoso')),
			links.link('mona@contoso.com', account('2', 'hubot_contoso'))
		]);

		assert.deepStrictEqual(await storedAccounts(), ['hubot_contoso']);
	});

	test('a change that failed does not stop the next one', async () => {
		// A failed write is caught and logged, so the change itself fails only if reporting it does.
		const store = sinon.stub(secrets, 'store').callThrough();
		store.onFirstCall().rejects(new Error('the keychain is locked'));
		const report = sinon.stub(logger, 'error').callThrough();
		report.onFirstCall().throws(new Error('the log is closed'));

		const first = links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const second = links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		const settled = await Promise.allSettled([first, second]);

		assert.deepStrictEqual({
			settled: settled.map(result => result.status === 'rejected' ? `rejected: ${result.reason.message}` : result.status),
			linked: await linkedAccounts(links),
			stored: await storedAccounts()
		}, {
			settled: ['rejected: the log is closed', 'fulfilled'],
			// The row whose write failed is held in this window; no other change writes it for it.
			linked: ['hubot_contoso', 'mona_contoso'],
			stored: ['hubot_contoso']
		});
	});

	test('an agreement keeps rows added while its read was under way', async () => {
		const other = openTable();
		const read = sinon.stub(secrets, 'get').callsFake(async key => {
			read.restore();
			const old = await secrets.get(key);
			await other.link('hubot@contoso.com', account('2', 'hubot_contoso'));
			return old;
		});

		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual(await storedAccounts(), ['hubot_contoso', 'mona_contoso']);
	});

	/**
	 * Both windows have read mona's and hubot's rows. This window's change is held at storage's door
	 * while the other window signs out of mona to the end, and then lands.
	 */
	async function changeWhileAnotherWindowSignsOut(change: (table: AccountLinks) => Promise<void>) {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		await links.linkedAccounts();
		const other = openTable();
		await other.linkedAccounts();

		const held = holdNextWrite(secrets);
		const changed = change(links);
		await held.started;
		await other.unlinkGitHubAccount('mona_contoso');
		held.release();
		await changed;

		return { stored: await storedAccounts(), here: await linkedAccounts(links), there: await linkedAccounts(other) };
	}

	test('an agreement that lands after another window signed out does not bring the account back', async () => {
		assert.deepStrictEqual(await changeWhileAnotherWindowSignsOut(table => table.link('hubot@contoso.com', account('2', 'hubot_contoso'))), {
			stored: ['hubot_contoso'], here: ['hubot_contoso'], there: ['hubot_contoso']
		});
	});

	test('a sign out that lands after another window signed out does not bring the account back', async () => {
		assert.deepStrictEqual(await changeWhileAnotherWindowSignsOut(table => table.unlinkGitHubAccount('hubot_contoso')), {
			stored: [], here: [], there: []
		});
	});

	test('a conditional removal that lands after another window signed out does not bring the account back', async () => {
		assert.deepStrictEqual(await changeWhileAnotherWindowSignsOut(table => table.unlinkIfLinkedThrough('hubot_contoso', 'hubot@contoso.com')), {
			stored: [], here: [], there: []
		});
	});

	test('a conditional removal removes only the matching Microsoft account', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.unlinkIfLinkedThrough('mona_contoso', 'mona@contoso.com');
		const matching = await storedAccounts();
		await links.link('other@contoso.com', account('1', 'mona_contoso'));
		const writes = spyOnWrites(secrets);
		await links.unlinkIfLinkedThrough('mona_contoso', 'mona@contoso.com');
		await links.unlinkIfLinkedThrough('unknown', 'mona@contoso.com');

		assert.deepStrictEqual({ matching, current: await links.microsoftAccountFor('mona_contoso'), writes: writes().length }, {
			matching: [], current: 'other@contoso.com', writes: 0
		});
	});

	test('a conditional removal checks the row after the preceding agreement finishes', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		await Promise.all([
			links.link('other@contoso.com', account('1', 'mona_contoso')),
			links.unlinkIfLinkedThrough('mona_contoso', 'mona@contoso.com')
		]);

		assert.deepStrictEqual(await links.microsoftAccountFor('mona_contoso'), 'other@contoso.com');
	});

	test('a conditional removal keeps a replacement agreed to in another window', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const other = openTable();
		await other.link('other@contoso.com', account('1', 'mona_contoso'));

		await links.unlinkIfLinkedThrough('mona_contoso', 'mona@contoso.com');

		assert.deepStrictEqual(await links.microsoftAccountFor('mona_contoso'), 'other@contoso.com');
	});

	test('a conditional removal whose read failed neither writes nor hides the row', async () => {
		await openTable().link('mona@contoso.com', account('1', 'mona_contoso'));
		const read = sinon.stub(secrets, 'get').rejects(new Error('the keychain is locked'));
		const writes = spyOnWrites(secrets);

		await links.unlinkIfLinkedThrough('mona_contoso', 'mona@contoso.com');
		read.restore();

		assert.deepStrictEqual({
			stored: await storedAccounts(),
			current: await links.microsoftAccountFor('mona_contoso'),
			writes: writes().length
		}, { stored: ['mona_contoso'], current: 'mona@contoso.com', writes: 0 });
	});
});
