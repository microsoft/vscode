/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { Log } from './logger';
import { SecretStorageMemento } from './secretStorageMemento';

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
 * The table is kept in a memento that every window of the application shares, so that an agreement
 * made in one window counts in all of them.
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
	 * successful write of any kind takes the row with it for good.
	 */
	private readonly _unlinkedButStillStored = new Set<string>();

	/**
	 * The last change to the table this window has started. Each change reads the rows and writes
	 * them back, so two started together would each write over the other; they run one at a time.
	 */
	private _pendingChange: Promise<void> = Promise.resolve();

	constructor(
		private readonly memento: SecretStorageMemento,
		private readonly storageKey: string,
		private readonly logger: Log
	) { }

	/**
	 * The stored rows that this window has not signed out of, or `undefined` when they could not be
	 * read. A table that cannot be parsed reads as empty, so the next agreement replaces it.
	 */
	private async read(): Promise<readonly IAccountLink[] | undefined> {
		let stored: unknown;
		try {
			stored = await this.memento.get(this.storageKey);
		} catch (e) {
			this.logger.error(`Could not read the Microsoft account links: ${e}`);
			return undefined;
		}
		const links: readonly IAccountLink[] = Array.isArray(stored) ? stored : [];
		return this._unlinkedButStillStored.size
			? links.filter(link => !this._unlinkedButStillStored.has(link.gitHubAccountLabel))
			: links;
	}

	/**
	 * Every mapping the user has agreed to, in the order they were agreed to, or `undefined` when
	 * they could not be read, which is not the same as there being none.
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
		return this.enqueue(async () => {
			const links = await this.read();
			if (!links) {
				// Writing this row alone over rows that could not be read would drop every other linked
				// account, in every window. The agreement is lost instead, which costs an account picker.
				this.logger.error(`Did not record the Microsoft account link for ${gitHubAccount.label}: the links could not be read`);
				return;
			}
			const kept = links.filter(link =>
				link.gitHubAccountLabel !== gitHubAccount.label && link.microsoftAccountLabel !== microsoftAccountLabel);
			// The user has just agreed to this account again, which is the one thing that undoes an
			// earlier sign out of it.
			this._unlinkedButStillStored.delete(gitHubAccount.label);
			await this.write([...kept, {
				microsoftAccountLabel,
				gitHubAccountLabel: gitHubAccount.label,
				gitHubAccountId: gitHubAccount.id
			}]);
		});
	}

	/**
	 * Forgets the row for a GitHub account the user has signed out of.
	 */
	unlinkGitHubAccount(gitHubAccountLabel: string): Promise<void> {
		return this.enqueue(async () => {
			const links = await this.read();
			if (!links) {
				// Not knowing what is stored is no reason to keep an account the user has just signed out of.
				this._unlinkedButStillStored.add(gitHubAccountLabel);
				return;
			}
			await this.removeRows(gitHubAccountLabel, links, links.filter(link => link.gitHubAccountLabel !== gitHubAccountLabel));
		});
	}

	/**
	 * Forgets the row for a GitHub account only if it still names the given Microsoft account, so
	 * that a mismatch proven through an old row does not remove a row the user has agreed to since.
	 */
	unlinkIfLinkedThrough(gitHubAccountLabel: string, microsoftAccountLabel: string): Promise<void> {
		return this.enqueue(async () => {
			const links = await this.read();
			if (!links) {
				// This removal depends on what the row says, which is not known; unlike a sign out, nobody
				// asked for the account to go, and a row that still points at the wrong account cannot sign
				// anyone in as it, because every restore checks the GitHub account it gets.
				return;
			}
			await this.removeRows(gitHubAccountLabel, links, links.filter(link =>
				link.gitHubAccountLabel !== gitHubAccountLabel || link.microsoftAccountLabel !== microsoftAccountLabel));
		});
	}

	/** Runs a change to the table once every change this window started before it has finished. */
	private enqueue(step: () => Promise<void>): Promise<void> {
		return this._pendingChange = this._pendingChange.then(step, step);
	}

	/** Writes `kept` in place of `links` when it leaves out a row of the GitHub account. */
	private async removeRows(gitHubAccountLabel: string, links: readonly IAccountLink[], kept: readonly IAccountLink[]): Promise<void> {
		if (kept.length === links.length) {
			return;
		}
		// Recorded before the write, and only cleared by it, so that the deletion holds whether or
		// not the write does.
		this._unlinkedButStillStored.add(gitHubAccountLabel);
		if (await this.write(kept)) {
			this._unlinkedButStillStored.delete(gitHubAccountLabel);
		}
	}

	/** Whether the links reached storage, so a caller can tell a lost hint from a lost deletion. */
	private async write(links: readonly IAccountLink[]): Promise<boolean> {
		try {
			await this.memento.update(this.storageKey, links);
		} catch (e) {
			// A lost hint costs the user an account picker, so it is never worth failing a sign in
			// or a sign out over.
			this.logger.error(`Could not update the Microsoft account links: ${e}`);
			return false;
		}
		return true;
	}
}
