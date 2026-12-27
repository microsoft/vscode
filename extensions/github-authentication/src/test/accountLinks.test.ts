/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { AccountLinks, gitHubAccountsNamedBy, IAccountLink } from '../common/accountLinks';
import { AuthProviderType } from '../github';
import { Log } from '../common/logger';
import { SecretStorageMemento } from '../common/secretStorageMemento';
import { holdNextRead, holdNextWrite, rewriteSameValue, spyOnWrites, TestSecretStorage } from './testSecretStorage';

const STORAGE_KEY = 'github.auth.microsoftAccountLinks';
const PREFIX = `${STORAGE_KEY}/`;

function account(id: string, label: string): vscode.AuthenticationSessionAccountInformation {
	return { id, label };
}

function linkOf(microsoftAccountLabel: string, gitHubAccount: vscode.AuthenticationSessionAccountInformation): IAccountLink {
	return { microsoftAccountLabel, gitHubAccountLabel: gitHubAccount.label, gitHubAccountId: gitHubAccount.id };
}

/** The secret a GitHub account's link is kept under. */
function linkKey(gitHubAccountLabel: string): string {
	return `${PREFIX}${gitHubAccountLabel}`;
}

suite('AccountLinks', () => {

	let logger: Log;
	let secrets: TestSecretStorage;
	let links: AccountLinks;

	/** The account links over the same storage, as another window has them. */
	function openLinks(storage: TestSecretStorage = secrets): AccountLinks {
		return new AccountLinks(new SecretStorageMemento(storage, PREFIX, logger), logger);
	}

	setup(() => {
		logger = new Log(AuthProviderType.github);
		secrets = new TestSecretStorage();
		links = openLinks();
	});

	teardown(() => {
		sinon.restore();
		secrets.dispose();
	});

	/** The GitHub accounts storage has a link for, whatever this window holds in memory, sorted. */
	async function storedAccounts(storage: TestSecretStorage = secrets): Promise<string[]> {
		return (await storage.keys()).filter(key => key.startsWith(PREFIX)).map(key => key.slice(PREFIX.length)).sort();
	}

	/** The GitHub accounts that are linked, sorted, or `undefined` when the links could not be read. */
	async function linkedAccounts(accountLinks: AccountLinks): Promise<string[] | undefined> {
		return (await accountLinks.linkedAccounts())?.map(link => link.gitHubAccountLabel).sort();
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

		assert.deepStrictEqual((await secrets.keys()).sort(), [linkKey('hubot_contoso'), linkKey('mona_contoso')]);
	});

	test('a confirmation through the Microsoft account of another link removes that link\'s secret', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		await links.link('mona@contoso.com', account('3', 'octocat_contoso'));

		assert.deepStrictEqual(await secrets.keys(), [linkKey('octocat_contoso')]);
	});

	test('a stored link of another shape, or whose label is not its key\'s, is left out and logged', async () => {
		await secrets.store(linkKey('mona_contoso'), JSON.stringify({ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'octocat_contoso', gitHubAccountId: '1' }));
		await secrets.store(linkKey('hubot_contoso'), JSON.stringify({ gitHubAccountLabel: 'hubot_contoso' }));
		await secrets.store(linkKey('octocat_contoso'), JSON.stringify({ microsoftAccountLabel: 'octocat@contoso.com', gitHubAccountLabel: 'octocat_contoso', gitHubAccountId: '3' }));
		const errors = sinon.spy(logger, 'error');

		const linked = await links.linkedAccounts();

		assert.deepStrictEqual({ linked, errors: errors.callCount }, {
			// A key names the link it holds, so one engine never takes a secret of another for its own.
			linked: [{ microsoftAccountLabel: 'octocat@contoso.com', gitHubAccountLabel: 'octocat_contoso', gitHubAccountId: '3' }],
			errors: 2
		});
	});

	test('the one secret all links were once kept under is neither listed nor removed', async () => {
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
		const nextChanges: Record<string, (accountLinks: AccountLinks) => Promise<void>> = {
			confirmation: accountLinks => accountLinks.link('hubot@contoso.com', account('2', 'hubot_contoso')),
			signOutOfAnAccountWithNoLink: accountLinks => accountLinks.unlinkGitHubAccount('octocat_contoso'),
			removalOfALinkNotStored: accountLinks => accountLinks.unlink(linkOf('someone-else@contoso.com', account('2', 'hubot_contoso'))),
		};
		const results: Record<string, unknown> = {};
		for (const [kind, nextChange] of Object.entries(nextChanges)) {
			const storage = new TestSecretStorage();
			const accountLinks = openLinks(storage);
			await accountLinks.link('mona@contoso.com', account('1', 'mona_contoso'));
			await accountLinks.link('hubot@contoso.com', account('2', 'hubot_contoso'));

			// A link is what authorizes minting a token for an account with nothing shown to the user, so
			// a sign out that only half landed would sign them straight back in on the next read.
			storage.writeError = new Error('the keychain is locked');
			await accountLinks.unlinkGitHubAccount('mona_contoso');
			const whileFailing = await linkedAccounts(accountLinks);
			const stillStored = await storedAccounts(storage);

			storage.writeError = undefined;
			await nextChange(accountLinks);

			// Any later change deletes the link, so the sign out stops depending on memory.
			results[kind] = { whileFailing, stillStored, afterwards: await storedAccounts(storage) };
			storage.dispose();
		}

		const expected = { whileFailing: ['hubot_contoso'], stillStored: ['hubot_contoso', 'mona_contoso'], afterwards: ['hubot_contoso'] };
		assert.deepStrictEqual(results, {
			confirmation: expected,
			signOutOfAnAccountWithNoLink: expected,
			removalOfALinkNotStored: expected
		});
	});

	test('a sign out that could not be written still holds when another window writes the link again', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		secrets.writeError = new Error('the keychain is locked');
		await links.unlinkGitHubAccount('mona_contoso');
		secrets.writeError = undefined;

		// Storage tells of a change to the link, so this window no longer holds it as deleted.
		await rewriteSameValue(secrets, linkKey('mona_contoso'));

		assert.deepStrictEqual({ linked: await linkedAccounts(links), stored: await storedAccounts() }, {
			linked: [],
			stored: ['mona_contoso']
		});
	});

	/**
	 * A read of the links during which another window changes mona's link, while hubot's link, which
	 * another window has just written again, is still being read from storage.
	 */
	async function readWhileAnotherLinkIsBeingRead(change: () => Promise<void>): Promise<{ answered: unknown; next: unknown }> {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		await links.linkedAccounts();
		await rewriteSameValue(secrets, linkKey('hubot_contoso'));
		const summary = (links: Awaited<ReturnType<AccountLinks['linkedAccounts']>>) =>
			links?.map(link => `${link.gitHubAccountLabel} through ${link.microsoftAccountLabel}`).sort();

		const held = holdNextRead(secrets, linkKey('hubot_contoso'));
		const reading = links.linkedAccounts();
		await held.started;
		await change();
		held.release();

		return { answered: summary(await reading), next: summary(await links.linkedAccounts()) };
	}

	test('a link removed by another window while another link is being read is not in the answer', async () => {
		const hubot = 'hubot_contoso through hubot@contoso.com';

		assert.deepStrictEqual(await readWhileAnotherLinkIsBeingRead(() => secrets.delete(linkKey('mona_contoso'))), {
			answered: [hubot], next: [hubot]
		});
	});

	test('a link replaced by another window while another link is being read is answered as replaced', async () => {
		const links = ['hubot_contoso through hubot@contoso.com', 'mona_contoso through other@contoso.com'];

		assert.deepStrictEqual(await readWhileAnotherLinkIsBeingRead(() => openLinks().link('other@contoso.com', account('1', 'mona_contoso'))), {
			answered: links, next: links
		});
	});

	test('a link removed by another window while another link is being read gives no answer when the links then cannot be listed', async () => {
		const result = await readWhileAnotherLinkIsBeingRead(async () => {
			await secrets.delete(linkKey('mona_contoso'));
			const list = sinon.stub(secrets, 'keys');
			list.onFirstCall().rejects(new Error('the keychain is locked'));
			list.callThrough();
		});

		// The links as first read still have mona's, and nothing shows they are current.
		assert.deepStrictEqual(result, { answered: undefined, next: ['hubot_contoso through hubot@contoso.com'] });
	});

	test('links that are all held are answered without asking storage, and links that cannot be read are not read a second time', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.linkedAccounts();
		const lists = sinon.spy(secrets, 'keys');
		const reads = sinon.spy(secrets, 'get');

		const held = await linkedAccounts(links);
		const heldAsked = lists.callCount + reads.callCount;
		lists.restore();
		// Another window, which holds nothing, and whose listing fails.
		const failing = sinon.stub(secrets, 'keys').rejects(new Error('the keychain is locked'));
		const unreadable = await openLinks().linkedAccounts();

		assert.deepStrictEqual({ held, heldAsked, unreadable, listings: failing.callCount }, {
			held: ['mona_contoso'], heldAsked: 0, unreadable: undefined, listings: 1
		});
	});

	test('links that cannot be read give no answer rather than no links', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const other = openLinks();
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().rejects(new Error('the keychain is locked'));
		read.callThrough();

		assert.deepStrictEqual({
			whileFailing: await other.linkedAccounts(),
			next: await linkedAccounts(other)
		}, {
			// No links would make a caller drop every session minted from them.
			whileFailing: undefined,
			next: ['mona_contoso']
		});
	});

	test('links whose keys cannot be listed give no answer rather than no links', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const other = openLinks();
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

	test('a link that cannot be parsed is left out, and the next confirmation replaces it', async () => {
		await secrets.store(linkKey('mona_contoso'), 'not json');

		const unparsable = await links.linkedAccounts();
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		assert.deepStrictEqual({ unparsable, stored: await secrets.get(linkKey('mona_contoso')) }, {
			unparsable: [],
			stored: JSON.stringify({ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'mona_contoso', gitHubAccountId: '1' })
		});
	});

	test('links this window wrote are read back once, because storage tells of the write', async () => {
		const reads = sinon.spy(secrets, 'get');

		// The confirmation reads its link back after writing it, and that read is the one held.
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

	test('a confirmation made while the links cannot be read stores its own link and removes no other', async () => {
		const other = openLinks();
		await other.link('mona@contoso.com', account('1', 'mona_contoso'));
		await other.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		const read = sinon.stub(secrets, 'get');
		read.onFirstCall().rejects(new Error('the keychain is locked'));
		read.callThrough();

		// Mona's link names the same Microsoft account, but that is not known until the links are read.
		await links.link('mona@contoso.com', account('3', 'octocat_contoso'));
		const whileLocked = await storedAccounts();
		await links.link('mona@contoso.com', account('3', 'octocat_contoso'));

		assert.deepStrictEqual({ whileLocked, afterwards: await storedAccounts() }, {
			whileLocked: ['hubot_contoso', 'mona_contoso', 'octocat_contoso'],
			afterwards: ['hubot_contoso', 'octocat_contoso']
		});
	});

	test('a confirmation made while the links cannot be read still finishes a sign out that never reached storage', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		secrets.writeError = new Error('the keychain is locked');
		await links.unlinkGitHubAccount('mona_contoso');
		secrets.writeError = undefined;

		// Another window writes hubot's link again, so this window reads it again.
		await rewriteSameValue(secrets, linkKey('hubot_contoso'));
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

	test('confirmations of two accounts started together keep both', async () => {
		await Promise.all([
			links.link('mona@contoso.com', account('1', 'mona_contoso')),
			links.link('hubot@contoso.com', account('2', 'hubot_contoso'))
		]);

		assert.deepStrictEqual(await storedAccounts(), ['hubot_contoso', 'mona_contoso']);
	});

	test('confirmations of two accounts through one Microsoft account started together keep the later one', async () => {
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
			// The link whose write failed is held in this window; no other change writes it for it.
			linked: ['hubot_contoso', 'mona_contoso'],
			stored: ['hubot_contoso']
		});
	});

	test('a confirmation keeps links added while its read was under way', async () => {
		const other = openLinks();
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
	 * Both windows have read mona's and hubot's links. This window's change is held at storage's door
	 * while the other window signs out of mona to the end, and then lands.
	 */
	async function changeWhileAnotherWindowSignsOut(change: (accountLinks: AccountLinks) => Promise<void>) {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.link('hubot@contoso.com', account('2', 'hubot_contoso'));
		await links.linkedAccounts();
		const other = openLinks();
		await other.linkedAccounts();

		const held = holdNextWrite(secrets);
		const changed = change(links);
		await held.started;
		await other.unlinkGitHubAccount('mona_contoso');
		held.release();
		await changed;

		return { stored: await storedAccounts(), here: await linkedAccounts(links), there: await linkedAccounts(other) };
	}

	test('a confirmation that lands after another window signed out does not bring the account back', async () => {
		assert.deepStrictEqual(await changeWhileAnotherWindowSignsOut(accountLinks => accountLinks.link('hubot@contoso.com', account('2', 'hubot_contoso'))), {
			stored: ['hubot_contoso'], here: ['hubot_contoso'], there: ['hubot_contoso']
		});
	});

	test('a sign out that lands after another window signed out does not bring the account back', async () => {
		assert.deepStrictEqual(await changeWhileAnotherWindowSignsOut(accountLinks => accountLinks.unlinkGitHubAccount('hubot_contoso')), {
			stored: [], here: [], there: []
		});
	});

	test('removing a link, landing after another window signed out, does not bring the account back', async () => {
		assert.deepStrictEqual(await changeWhileAnotherWindowSignsOut(accountLinks => accountLinks.unlink(linkOf('hubot@contoso.com', account('2', 'hubot_contoso')))), {
			stored: [], here: [], there: []
		});
	});

	test('removing a link removes it, and not a link of the same GitHub account through another Microsoft account', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		await links.unlink(linkOf('mona@contoso.com', account('1', 'mona_contoso')));
		const matching = await storedAccounts();
		await links.link('other@contoso.com', account('1', 'mona_contoso'));
		const writes = spyOnWrites(secrets);
		await links.unlink(linkOf('mona@contoso.com', account('1', 'mona_contoso')));
		await links.unlink(linkOf('mona@contoso.com', account('9', 'unknown')));

		assert.deepStrictEqual({ matching, current: await links.microsoftAccountFor('mona_contoso'), writes: writes().length }, {
			matching: [], current: 'other@contoso.com', writes: 0
		});
	});

	test('removing a link looks at the links after the preceding confirmation finishes', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));

		await Promise.all([
			links.link('other@contoso.com', account('1', 'mona_contoso')),
			links.unlink(linkOf('mona@contoso.com', account('1', 'mona_contoso')))
		]);

		assert.deepStrictEqual(await links.microsoftAccountFor('mona_contoso'), 'other@contoso.com');
	});

	test('removing a link keeps the one confirmed in its place in another window', async () => {
		await links.link('mona@contoso.com', account('1', 'mona_contoso'));
		const other = openLinks();
		await other.link('other@contoso.com', account('1', 'mona_contoso'));

		await links.unlink(linkOf('mona@contoso.com', account('1', 'mona_contoso')));

		assert.deepStrictEqual(await links.microsoftAccountFor('mona_contoso'), 'other@contoso.com');
	});

	test('removing a link keeps a link of the same two accounts confirmed since under another id', async () => {
		await links.link('mona@contoso.com', account('7', 'mona_contoso'));
		const writes = spyOnWrites(secrets);

		await links.unlink(linkOf('mona@contoso.com', account('1', 'mona_contoso')));

		assert.deepStrictEqual({ stored: await storedAccounts(), writes: writes().length }, { stored: ['mona_contoso'], writes: 0 });
	});

	test('removing a link when the links cannot be read neither writes nor hides it', async () => {
		await openLinks().link('mona@contoso.com', account('1', 'mona_contoso'));
		const read = sinon.stub(secrets, 'get').rejects(new Error('the keychain is locked'));
		const writes = spyOnWrites(secrets);

		await links.unlink(linkOf('mona@contoso.com', account('1', 'mona_contoso')));
		read.restore();

		assert.deepStrictEqual({
			stored: await storedAccounts(),
			current: await links.microsoftAccountFor('mona_contoso'),
			writes: writes().length
		}, { stored: ['mona_contoso'], current: 'mona@contoso.com', writes: 0 });
	});
});

suite('GitHub accounts named by a requested account', () => {

	test('a GitHub account names itself first, a Microsoft account names every GitHub account linked through it, and nothing else names any', () => {
		const links: IAccountLink[] = [
			{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'mona_contoso', gitHubAccountId: '42' },
			{ microsoftAccountLabel: 'mona@contoso.com', gitHubAccountLabel: 'hubot_contoso', gitHubAccountId: '7' },
			// A Microsoft account whose label is also the login of a held GitHub account.
			{ microsoftAccountLabel: 'octocat', gitHubAccountLabel: 'octocat_work', gitHubAccountId: '9' }
		];

		assert.deepStrictEqual({
			heldGitHubAccount: [...gitHubAccountsNamedBy('octocat', ['octocat'], links)],
			linkedGitHubAccount: [...gitHubAccountsNamedBy('hubot_contoso', [], links)],
			microsoftAccount: [...gitHubAccountsNamedBy('mona@contoso.com', ['mona_contoso'], links)],
			linksUnreadable: [...gitHubAccountsNamedBy('mona@contoso.com', ['mona_contoso'], undefined)],
			unknown: [...gitHubAccountsNamedBy('nobody', ['mona_contoso'], links)]
		}, {
			heldGitHubAccount: ['octocat'],
			linkedGitHubAccount: ['hubot_contoso'],
			microsoftAccount: ['mona_contoso', 'hubot_contoso'],
			linksUnreadable: [],
			unknown: []
		});
	});
});
