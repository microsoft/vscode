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
});
