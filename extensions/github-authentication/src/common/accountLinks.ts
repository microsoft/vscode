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
	 * The GitHub user id that GitHub reported when the link was confirmed.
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

/** Whether a stored value is the link of the GitHub account whose key it is stored under. */
function isLinkFor(gitHubAccountLabel: string, value: unknown): value is IAccountLink {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const link = value as Record<string, unknown>;
	return link.gitHubAccountLabel === gitHubAccountLabel
		&& typeof link.microsoftAccountLabel === 'string'
		&& typeof link.gitHubAccountId === 'string';
}

/** Whether two links are the same confirmation: the same two accounts and the same GitHub id. */
function isSameLink(one: IAccountLink, other: IAccountLink): boolean {
	return one.gitHubAccountLabel === other.gitHubAccountLabel
		&& one.microsoftAccountLabel === other.microsoftAccountLabel
		&& one.gitHubAccountId === other.gitHubAccountId;
}

/**
 * The GitHub accounts a requested name stands for: that GitHub account when it is held or linked,
 * else those linked through a Microsoft account of that name, none when the links cannot be read.
 */
export function gitHubAccountsNamedBy(name: string, gitHubAccounts: readonly string[], links: readonly IAccountLink[] | undefined): ReadonlySet<string> {
	if (gitHubAccounts.includes(name) || links?.some(link => link.gitHubAccountLabel === name)) {
		return new Set([name]);
	}
	return new Set((links ?? []).filter(link => link.microsoftAccountLabel === name).map(link => link.gitHubAccountLabel));
}

/**
 * The account links. A link is one person's confirmation, "sign me in to GitHub account G through
 * Microsoft account M": at most one per GitHub account and one per Microsoft account, shared by
 * every window of the application. It is what lets a window sign G in again with nothing shown.
 *
 * - Only a confirmation creates a link: `link` alone stores, called when the person has said yes.
 * - A change touches only the links it names: each link is a secret of its own, a confirmation
 *   stores its own and every other change deletes, so no window puts back what another removed.
 * - Unreadable is never empty: links that cannot be read are `undefined`, and nothing is dropped
 *   or restored on that.
 * - A sign-out holds in the window it happened in, until storage has the delete or the person
 *   confirms that account again.
 * - Every read is one reading of storage, never put together from two states of it.
 * - A link says who was confirmed, not who GitHub answers for: every use checks the account
 *   GitHub returns against the link's id.
 */
export class AccountLinks {

	/**
	 * The GitHub accounts this window removed whose delete may not have reached storage. Unlike the
	 * memento's record of that write, it has the delete tried again and outlasts another window
	 * writing the link.
	 */
	private readonly _unlinkedButStillStored = new Set<string>();

	/**
	 * The changes this window started, run one at a time in order: two confirmations through one
	 * Microsoft account started together would otherwise each remove the other's link.
	 */
	private readonly _changes = new Sequencer();

	constructor(
		private readonly memento: SecretStorageMemento,
		private readonly logger: Log
	) { }

	/**
	 * Every link, or `undefined` when the links cannot be read, which is never taken for no links.
	 */
	async linkedAccounts(): Promise<readonly IAccountLink[] | undefined> {
		let stored: ReadonlyMap<string, unknown>;
		try {
			stored = await this.memento.entries();
		} catch (e) {
			this.logger.error(`Could not read the Microsoft account links: ${e}`);
			return undefined;
		}
		const links: IAccountLink[] = [];
		for (const [gitHubAccountLabel, value] of stored) {
			if (this._unlinkedButStillStored.has(gitHubAccountLabel)) {
				continue;
			}
			if (isLinkFor(gitHubAccountLabel, value)) {
				links.push(value);
			} else {
				this.logger.error(`Left out the Microsoft account link stored for ${gitHubAccountLabel}: it is not a link for that account`);
			}
		}
		return links;
	}

	/**
	 * The Microsoft account that GitHub account is linked through, or `undefined` when it has no link
	 * or the links cannot be read.
	 */
	async microsoftAccountFor(gitHubAccountLabel: string): Promise<string | undefined> {
		return (await this.linkedAccounts())?.find(link => link.gitHubAccountLabel === gitHubAccountLabel)?.microsoftAccountLabel;
	}

	/**
	 * Records the link the person has just confirmed, in place of any other link of that GitHub
	 * account or of that Microsoft account.
	 */
	link(microsoftAccountLabel: string, gitHubAccount: vscode.AuthenticationSessionAccountInformation): Promise<void> {
		return this._changes.queue(async () => {
			// The user has just agreed to this account again, which is the one thing that undoes an
			// earlier sign out of it.
			this._unlinkedButStillStored.delete(gitHubAccount.label);
			await this.deleteOwedLinks();
			// Stored before the other links of this Microsoft account are removed, so that no window
			// finds the person with no link in between.
			await this.store({
				microsoftAccountLabel,
				gitHubAccountLabel: gitHubAccount.label,
				gitHubAccountId: gitHubAccount.id
			});
			const links = await this.linkedAccounts();
			if (!links) {
				// Another link of this Microsoft account then stays until the next confirmation through it.
				return;
			}
			for (const other of links) {
				if (other.microsoftAccountLabel === microsoftAccountLabel && other.gitHubAccountLabel !== gitHubAccount.label) {
					await this.remove(other.gitHubAccountLabel);
				}
			}
		});
	}

	/**
	 * Removes that account's link because the person signed out of it. It stays removed in this
	 * window even when storage could not be changed.
	 */
	unlinkGitHubAccount(gitHubAccountLabel: string): Promise<void> {
		return this._changes.queue(() => this.remove(gitHubAccountLabel));
	}

	/**
	 * Removes this link. A link confirmed since for the same GitHub account is a different link and
	 * stays, and nothing is removed when the links cannot be read.
	 */
	unlink(link: IAccountLink): Promise<void> {
		return this._changes.queue(async () => {
			await this.deleteOwedLinks();
			if ((await this.linkedAccounts())?.some(stored => isSameLink(stored, link))) {
				await this.remove(link.gitHubAccountLabel);
			}
		});
	}

	/** Deletes that account's link, and keeps it out of this window until storage has the delete. */
	private async remove(gitHubAccountLabel: string): Promise<void> {
		this._unlinkedButStillStored.add(gitHubAccountLabel);
		await this.deleteOwedLinks();
	}

	/** Tries again every delete that has not reached storage. */
	private async deleteOwedLinks(): Promise<void> {
		for (const gitHubAccountLabel of [...this._unlinkedButStillStored]) {
			try {
				await this.memento.update(gitHubAccountLabel, undefined);
				this._unlinkedButStillStored.delete(gitHubAccountLabel);
			} catch (e) {
				this.logger.error(`Could not remove the Microsoft account link for ${gitHubAccountLabel}: ${e}`);
			}
		}
	}

	/** Stores one link. A failure is logged and never fails the sign-in: it costs one more confirmation. */
	private async store(link: IAccountLink): Promise<void> {
		try {
			await this.memento.update(link.gitHubAccountLabel, link);
		} catch (e) {
			this.logger.error(`Could not update the Microsoft account links: ${e}`);
		}
	}
}
