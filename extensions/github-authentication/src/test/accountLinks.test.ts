/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { AccountLinks, IAccountLink } from '../common/accountLinks';
import { AuthProviderType } from '../github';
import { Log } from '../common/logger';
import { TestSecretStorage } from './testSecretStorage';

const STORAGE_KEY = 'github.auth.microsoftAccountLinks';

function account(id: string, label: string): vscode.AuthenticationSessionAccountInformation {
	return { id, label };
}

suite('AccountLinks', () => {

	let logger: Log;
	let secrets: TestSecretStorage;
	let links: AccountLinks;

	setup(() => {
		logger = new Log(AuthProviderType.github);
		secrets = new TestSecretStorage();
		links = new AccountLinks(secrets, STORAGE_KEY, logger);
	});

	teardown(() => {
		sinon.restore();
		secrets.dispose();
	});

	/** The GitHub accounts the stored table has a row for, whatever this window holds in memory. */
	async function storedAccounts(): Promise<string[]> {
		const stored = await secrets.get(STORAGE_KEY);
		return stored ? (JSON.parse(stored) as IAccountLink[]).map(link => link.gitHubAccountLabel) : [];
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

	test('a sign out that could not be written still holds, and the next write finishes it', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));

		// A row is what authorizes minting a token for an account with nothing shown to the user, so
		// a sign out that only half landed would sign them straight back in on the next read.
		secrets.storeError = new Error('the keychain is locked');
		await links.unlinkGitHubAccount('mona_contoso');
		const whileFailing = (await links.linkedAccounts()).map(link => link.gitHubAccountLabel);
		const stillStored = await storedAccounts();

		secrets.storeError = undefined;
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));

		assert.deepStrictEqual({
			whileFailing,
			stillStored,
			// Any later write takes the row with it, so the deletion stops depending on memory.
			afterAWriteSucceeds: await storedAccounts()
		}, {
			whileFailing: ['hubot_contoso'],
			stillStored: ['mona_contoso', 'hubot_contoso'],
			afterAWriteSucceeds: ['hubot_contoso']
		});
	});

	test('a table that cannot be parsed reads as empty, and the next agreement replaces it', async () => {
		await secrets.store(STORAGE_KEY, 'not json');

		const unparsable = await links.linkedAccounts();
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual({ unparsable, stored: await secrets.get(STORAGE_KEY) }, {
			unparsable: [],
			stored: JSON.stringify([{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'mona_contoso', gitHubAccountId: '1' }])
		});
	});

	test('a sign out that could not read the table still holds', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		// Another window, which has read nothing yet, so its sign out has to read the table.
		const other = new AccountLinks(secrets, STORAGE_KEY, logger);
		const read = sinon.stub(secrets, 'get').rejects(new Error('the keychain is locked'));

		// Not knowing what is stored is no reason to keep an account the user has just signed out of.
		await other.unlinkGitHubAccount('mona_contoso');
		read.restore();

		assert.deepStrictEqual({
			linked: await other.linkedAccounts(),
			stillStored: await storedAccounts()
		}, {
			linked: [],
			stillStored: ['mona_contoso']
		});
	});

	test('rows this window wrote are known without reading them back', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const reads = sinon.spy(secrets, 'get');

		const linked = await links.linkedAccounts();

		assert.deepStrictEqual({ linked: linked.map(link => link.gitHubAccountLabel), reads: reads.callCount }, {
			linked: ['mona_contoso'],
			reads: 0
		});
	});

	test('a read that failed is tried again rather than taken for no rows', async () => {
		await new AccountLinks(secrets, STORAGE_KEY, logger).link('mona@contoso.com', account('1', 'mona_contoso'));
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().rejects(new Error('the keychain is locked'));
		read.callThrough();

		const whileLocked = await links.linkedAccounts();
		const afterwards = await links.linkedAccounts();
		read.restore();

		assert.deepStrictEqual({ whileLocked, afterwards: afterwards.map(link => link.gitHubAccountLabel) }, {
			whileLocked: [],
			afterwards: ['mona_contoso']
		});
	});

	test('signing back in to an account undoes a sign out that never reached storage', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		secrets.storeError = new Error('the keychain is locked');
		await links.unlinkGitHubAccount('mona_contoso');

		// The user agreeing to the account again is the one thing that outranks having signed out
		// of it, whether or not the sign out was ever written down.
		secrets.storeError = undefined;
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual(await links.linkedAccounts(), [
			{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountId: '1', gitHubAccountLabel: 'mona_contoso' }
		]);
	});

	test('an agreement made while the table cannot be read writes nothing, and the next one adds to it', async () => {
		const other = new AccountLinks(secrets, STORAGE_KEY, logger);
		await other.link('mona@contoso.com', account('1', 'mona_contoso'));
		await other.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().rejects(new Error('the keychain is locked'));
		read.callThrough();
		const writes = sinon.spy(secrets, 'store');

		// The table is shared by every window, so writing one row over rows it could not read would
		// sign every window out of the others.
		await links.link('octocat@contoso.com', account('3', 'octocat_contoso'));
		const whileLocked = { stored: await storedAccounts(), writes: writes.callCount };
		await links.link('octocat@contoso.com', account('3', 'octocat_contoso'));

		assert.deepStrictEqual({ whileLocked, afterwards: await storedAccounts() }, {
			whileLocked: { stored: ['mona_contoso', 'hubot_contoso'], writes: 0 },
			afterwards: ['mona_contoso', 'hubot_contoso', 'octocat_contoso']
		});
	});

	test('an agreement that could not read the table leaves a sign out that never reached storage in force', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		secrets.storeError = new Error('the keychain is locked');
		await links.unlinkGitHubAccount('mona_contoso');
		secrets.storeError = undefined;

		links.forgetStoredRows();
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().rejects(new Error('the keychain is locked'));
		read.callThrough();
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual({
			linked: (await links.linkedAccounts()).map(link => link.gitHubAccountLabel),
			stored: await storedAccounts()
		}, {
			linked: ['hubot_contoso'],
			stored: ['mona_contoso', 'hubot_contoso']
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

		assert.deepStrictEqual(await storedAccounts(), ['mona_contoso', 'hubot_contoso']);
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
			stored: await storedAccounts()
		}, {
			settled: ['rejected: the log is closed', 'fulfilled'],
			stored: ['hubot_contoso']
		});
	});

	test('a write that began with nothing held does not hide a change made by another window', async () => {
		const other = new AccountLinks(secrets, STORAGE_KEY, logger);
		// Storage tells of a change while this table's read is under way, so nothing is held as its
		// write begins.
		const read = sinon.stub(secrets, 'get').callsFake(async key => {
			read.restore();
			const value = await secrets.get(key);
			links.forgetStoredRows();
			return value;
		});
		// While this table writes, another window adds a row, and storage tells of it.
		const write = sinon.stub(secrets, 'store').callsFake(async (key, value) => {
			write.restore();
			await secrets.store(key, value);
			await other.link('hubot@contoso.com', account('2', 'hubot_contoso'));
			links.forgetStoredRows();
		});

		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual({
			linked: (await links.linkedAccounts()).map(link => link.gitHubAccountLabel),
			stored: await storedAccounts()
		}, {
			linked: ['mona_contoso', 'hubot_contoso'],
			stored: ['mona_contoso', 'hubot_contoso']
		});
	});

	test('a read forgotten while under way returns the current rows', async () => {
		const other = new AccountLinks(secrets, STORAGE_KEY, logger);
		const read = sinon.stub(secrets, 'get').callsFake(async key => {
			read.restore();
			const old = await secrets.get(key);
			await other.link('hubot@contoso.com', account('2', 'hubot_contoso'));
			links.forgetStoredRows();
			return old;
		});

		assert.deepStrictEqual((await links.linkedAccounts()).map(link => link.gitHubAccountLabel), ['hubot_contoso']);
	});

	test('an agreement keeps rows added while its read was under way', async () => {
		const other = new AccountLinks(secrets, STORAGE_KEY, logger);
		const read = sinon.stub(secrets, 'get').callsFake(async key => {
			read.restore();
			const old = await secrets.get(key);
			await other.link('hubot@contoso.com', account('2', 'hubot_contoso'));
			links.forgetStoredRows();
			return old;
		});

		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual(await storedAccounts(), ['hubot_contoso', 'mona_contoso']);
	});

	test('a failed read is not retried within the call even when forgotten', async () => {
		const read = sinon.stub(secrets, 'get').callsFake(async () => {
			await Promise.resolve();
			links.forgetStoredRows();
			throw new Error('the keychain is locked');
		});

		const rows = await links.linkedAccounts();

		assert.deepStrictEqual({ rows, reads: read.callCount }, { rows: [], reads: 1 });
	});

	test('a conditional removal removes only the matching Microsoft account', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.unlinkGitHubAccount('mona_contoso', 'mona@contoso.com');
		const matching = await storedAccounts();
		await links.link('other@contoso.com', account('1', 'mona_contoso'));
		const writes = sinon.spy(secrets, 'store');
		await links.unlinkGitHubAccount('mona_contoso', 'mona@contoso.com');
		await links.unlinkGitHubAccount('unknown', 'mona@contoso.com');

		assert.deepStrictEqual({ matching, current: await links.microsoftAccountFor('mona_contoso'), writes: writes.callCount }, {
			matching: [], current: 'other@contoso.com', writes: 0
		});
	});

	test('a conditional removal checks the row after the preceding agreement finishes', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		await Promise.all([
			links.link('other@contoso.com', account('1', 'mona_contoso')),
			links.unlinkGitHubAccount('mona_contoso', 'mona@contoso.com')
		]);

		assert.deepStrictEqual(await links.microsoftAccountFor('mona_contoso'), 'other@contoso.com');
	});

	test('a conditional removal keeps a replacement agreed to in another window', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const other = new AccountLinks(secrets, STORAGE_KEY, logger);
		await other.link('other@contoso.com', account('1', 'mona_contoso'));
		links.forgetStoredRows();

		await links.unlinkGitHubAccount('mona_contoso', 'mona@contoso.com');

		assert.deepStrictEqual(await links.microsoftAccountFor('mona_contoso'), 'other@contoso.com');
	});

	test('a conditional removal whose read failed neither writes nor hides the row', async () => {
		await new AccountLinks(secrets, STORAGE_KEY, logger).link('mona@contoso.com', account('1', 'mona_contoso'));
		const read = sinon.stub(secrets, 'get').rejects(new Error('the keychain is locked'));
		const writes = sinon.spy(secrets, 'store');

		await links.unlinkGitHubAccount('mona_contoso', 'mona@contoso.com');
		read.restore();

		assert.deepStrictEqual({
			stored: await storedAccounts(),
			current: await links.microsoftAccountFor('mona_contoso'),
			writes: writes.callCount
		}, { stored: ['mona_contoso'], current: 'mona@contoso.com', writes: 0 });
	});
});
