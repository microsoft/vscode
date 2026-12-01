/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { Log } from './logger';
import { SecretStorageMemento } from './secretStorageMemento';
import { Sequencer } from './utils';

/**
 * One remembered mapping: the Microsoft account on one side, the GitHub account it resolved to on
 * the other.
 */
export interface IAccountLink {
	readonly microsoftAccountLabel: string;
	readonly gitHubAccountLabel: string;
	/**
	 * The GitHub user id, which is only ever compared with one GitHub has just reported.
	 *
	 * Never use it to work out whether two sessions are the same account. That question is the
	 * product's, and the product answers it with the label: `getAccounts` collapses sessions by
	 * label, the account picker offers labels, and a session read back from the Keychain may carry
	 * a placeholder id, an old numeric one, or an id from a lookup that failed. The id answers a
	 * different question, "did GitHub just hand us a token for somebody else?", which the label
	 * cannot, because a login can be renamed and a freed login can be taken by another person.
	 */
	readonly gitHubAccountId: string;
}

/** Whether a stored value is the row of the GitHub account whose key it is stored under. */
function isLinkFor(gitHubAccountLabel: string, row: unknown): row is IAccountLink {
	if (typeof row !== 'object' || row === null) {
		return false;
	}
	const link = row as Record<string, unknown>;
	return link.gitHubAccountLabel === gitHubAccountLabel
		&& typeof link.microsoftAccountLabel === 'string'
		&& typeof link.gitHubAccountId === 'string';
}

/** The GitHub account label of each key of the table, with the value stored under it. */
type StoredRows = readonly (readonly [string, unknown])[];

/** Whether two readings list the same keys in the same order, each with the very same value. */
function sameRows(one: StoredRows, other: StoredRows): boolean {
	return one.length === other.length
		&& one.every(([label, row], index) => label === other[index][0] && row === other[index][1]);
}

/**
 * Which Microsoft account each GitHub account was reached through, for every mapping the user has
 * agreed to sign in as.
 *
 * A row is only written once the user has confirmed the GitHub identity discovery resolved, so a
 * row means "this person said yes to being this account". That is what lets a fresh window mint a
 * session again silently after a reload: the consent is what survived, not the token.
 *
 * It stays a hint rather than an authority about *which* account, though. The Entra to GitHub
 * mapping lives on GitHub's side and can move, so every use of a row re-checks where it points and
 * rewrites or drops it rather than trusting it.
 *
 * Rows are keyed by GitHub account label, the same thing VS Code itself keys an account by, and are
 * kept here rather than on each session so that two sessions for the same account share one row and
 * the row outlives them. A token running out is not the user saying they are done with that
 * identity, and neither is signing out of the Microsoft account: that takes away the way to act on
 * the row, not the agreement the row records, and signing back in makes it work again. Only signing
 * out of the GitHub account clears a row, along with discovery proving the row points at somebody
 * else.
 *
 * Nothing here is ever written from an observation that the Microsoft account list does not mention
 * an account. That list is a per-window cache which legitimately reads empty for a moment while it
 * repopulates, and this table is shared by every window of the application, so acting on a blink of
 * it in one window would sign the user out of all of them for good.
 *
 * Each row is a secret of its own, kept in a memento that every window of the application shares,
 * so that an agreement made in one window counts in all of them. Only an agreement stores a row, and
 * only its own; every other change deletes. So no window ever writes a row another window has
 * removed, however late its write lands.
 */
export class AccountLinks {

	/**
	 * The GitHub accounts whose row could not be deleted, so that a failed write cannot leave a
	 * signed-out account signed in.
	 *
	 * Signing out drops the token and then deletes the row. If only the first half lands, the row
	 * still authorizes minting a fresh token with nothing shown, so the very next read would sign
	 * the user back in and there would be no way for them to stop it. Holding the deletion in memory
	 * makes sign out stick for this window, which is the window the user did it in, and the next
	 * change of any kind deletes the row again before it does anything else.
	 */
	private readonly _unlinkedButStillStored = new Set<string>();

	/**
	 * The changes to the table this window has started, run one at a time in the order they were
	 * started. An agreement removes the other rows of its Microsoft account after storing its own,
	 * so two started together would otherwise each remove the other's.
	 */
	private readonly _changes = new Sequencer();

	constructor(
		private readonly memento: SecretStorageMemento,
		private readonly storageKey: string,
		private readonly logger: Log
	) { }

	private keyFor(gitHubAccountLabel: string): string {
		return `${this.storageKey}/${gitHubAccountLabel}`;
	}

	/**
	 * The stored rows that this window has not signed out of, or `undefined` when they could not be
	 * listed or read. A key listed and then read as no value was deleted in between, and is left out.
	 */
	private async read(): Promise<readonly IAccountLink[] | undefined> {
		const rows = await this.readUntilSettled();
		if (!rows) {
			return undefined;
		}
		const links: IAccountLink[] = [];
		for (const [label, row] of rows) {
			if (row === undefined || this._unlinkedButStillStored.has(label)) {
				continue;
			}
			if (isLinkFor(label, row)) {
				links.push(row);
			} else {
				this.logger.error(`Left out the Microsoft account link stored for ${label}: it is not a link for that account`);
			}
		}
		return links;
	}

	/**
	 * What storage holds under each key of the table, read until two readings in a row give the
	 * same. The keys and each row are read one after another, so a change storage tells of while
	 * one row is being read would otherwise leave rows read before it as they were. The memento
	 * gives the same object for as long as it holds a value, so the second of two equal readings
	 * read nothing from storage, and no change was told during it. A value that is not an object
	 * compares equal also when it was read again, so a change told while such a value is being read
	 * again is not seen until the rows are next read. `undefined` as soon as a reading fails.
	 */
	private async readUntilSettled(): Promise<StoredRows | undefined> {
		let rows = await this.readOnce();
		while (rows) {
			const again = await this.readOnce();
			if (again && sameRows(rows, again)) {
				break;
			}
			rows = again;
		}
		return rows;
	}

	/** The label after the prefix of each key of the table, with what the memento gives for it. */
	private async readOnce(): Promise<StoredRows | undefined> {
		const prefix = this.keyFor('');
		try {
			const labels = (await this.memento.keys()).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
			return await Promise.all(labels.map(async label => [label, await this.memento.get(this.keyFor(label))] as const));
		} catch (e) {
			this.logger.error(`Could not read the Microsoft account links: ${e}`);
			return undefined;
		}
	}

	/**
	 * Every mapping the user has agreed to, or `undefined` when they could not be read, which is not
	 * the same as there being none.
	 */
	linkedAccounts(): Promise<readonly IAccountLink[] | undefined> {
		return this.read();
	}

	/**
	 * The Microsoft account a GitHub account was last reached through. Looked up by label because
	 * that is all a caller asking to sign in to a particular account gives us.
	 */
	async microsoftAccountFor(gitHubAccountLabel: string): Promise<string | undefined> {
		return (await this.linkedAccounts())?.find(link => link.gitHubAccountLabel === gitHubAccountLabel)?.microsoftAccountLabel;
	}

	/**
	 * Records a mapping the user has just agreed to, replacing whatever was remembered for either
	 * side. Both sides are matched by label, so a GitHub account that has been renamed leaves its old
	 * row behind rather than overwriting it; the Microsoft half of the row is what clears that up.
	 */
	link(microsoftAccountLabel: string, gitHubAccount: vscode.AuthenticationSessionAccountInformation): Promise<void> {
		return this._changes.queue(async () => {
			// The user has just agreed to this account again, which is the one thing that undoes an
			// earlier sign out of it.
			this._unlinkedButStillStored.delete(gitHubAccount.label);
			await this.deleteOwedRows();
			// Stored before the other rows of this Microsoft account are removed, so that no window
			// finds the person with no row in between.
			await this.write({
				microsoftAccountLabel,
				gitHubAccountLabel: gitHubAccount.label,
				gitHubAccountId: gitHubAccount.id
			});
			const links = await this.read();
			if (!links) {
				// Another row that still names this Microsoft account stays until the next agreement
				// through it, and cannot sign anyone in as the wrong account meanwhile, because every
				// restore checks the GitHub account it gets.
				return;
			}
			for (const link of links) {
				if (link.microsoftAccountLabel === microsoftAccountLabel && link.gitHubAccountLabel !== gitHubAccount.label) {
					this._unlinkedButStillStored.add(link.gitHubAccountLabel);
				}
			}
			await this.deleteOwedRows();
		});
	}

	/**
	 * Forgets the row for a GitHub account the user has signed out of.
	 */
	unlinkGitHubAccount(gitHubAccountLabel: string): Promise<void> {
		return this._changes.queue(() => this.remove(gitHubAccountLabel));
	}

	/**
	 * Forgets the row for a GitHub account only if it still names the given Microsoft account, so
	 * that a mismatch proven through an old row does not remove a row the user has agreed to since.
	 */
	unlinkIfLinkedThrough(gitHubAccountLabel: string, microsoftAccountLabel: string): Promise<void> {
		return this._changes.queue(async () => {
			await this.deleteOwedRows();
			// When the rows cannot be read this removes nothing: it depends on what the row says, which
			// is not known; unlike a sign out, nobody asked for the account to go, and a row that still
			// points at the wrong account cannot sign anyone in as it, because every restore checks the
			// GitHub account it gets.
			const links = await this.read();
			if (links?.some(link => link.gitHubAccountLabel === gitHubAccountLabel && link.microsoftAccountLabel === microsoftAccountLabel)) {
				await this.remove(gitHubAccountLabel);
			}
		});
	}

	/** Deletes the row of a GitHub account, and keeps it out of this window until it is gone. */
	private async remove(gitHubAccountLabel: string): Promise<void> {
		// Recorded before the delete, and only cleared by it, so that the removal holds whether or
		// not the delete does.
		this._unlinkedButStillStored.add(gitHubAccountLabel);
		await this.deleteOwedRows();
	}

	/** Deletes every row this window has removed and storage may still hold. */
	private async deleteOwedRows(): Promise<void> {
		for (const gitHubAccountLabel of [...this._unlinkedButStillStored]) {
			try {
				await this.memento.update(this.keyFor(gitHubAccountLabel), undefined);
				this._unlinkedButStillStored.delete(gitHubAccountLabel);
			} catch (e) {
				this.logger.error(`Could not remove the Microsoft account link for ${gitHubAccountLabel}: ${e}`);
			}
		}
	}

	private async write(link: IAccountLink): Promise<void> {
		try {
			await this.memento.update(this.keyFor(link.gitHubAccountLabel), link);
		} catch (e) {
			// A lost hint costs the user an account picker, so it is never worth failing a sign in
			// over.
			this.logger.error(`Could not update the Microsoft account links: ${e}`);
		}
	}
}
