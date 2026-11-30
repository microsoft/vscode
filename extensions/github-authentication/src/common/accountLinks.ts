/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { Log } from './logger';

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
 * The table holds no secret. It lives in the extension's secret storage because that is the
 * extension's only storage shared by every window of the application: global state is kept per
 * profile, and the Agents window runs in a profile of its own. Where the operating system offers no
 * encryption, secret storage is held in memory by each window, so there the table is neither shared
 * nor kept across a restart.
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
	 * The read of the rows as storage has them, held until storage changes. A window is asked for
	 * sessions hundreds of times as it starts, and every request consults this table, so they share
	 * one read rather than each reading the secret again. A read that failed is not held.
	 */
	private _stored: Promise<readonly IAccountLink[] | undefined> | undefined;

	/**
	 * The last change to the table this window has started. Each change reads the rows and writes
	 * them back, so two started together would each write over the other; they run one at a time.
	 */
	private _pendingChange: Promise<void> = Promise.resolve();

	constructor(
		private readonly secrets: vscode.SecretStorage,
		private readonly storageKey: string,
		private readonly logger: Log
	) { }

	/**
	 * Forgets the rows held from storage, because storage has just told of a change to them, so the
	 * next request reads them again. Call it before anything that acts on the change reads the rows.
	 */
	forgetStoredRows(): void {
		this._stored = undefined;
	}

	/**
	 * The rows held from storage that this window has not signed out of, or `undefined` when storage
	 * could not be read. A table that cannot be parsed reads as empty, so the next agreement replaces
	 * it.
	 */
	private async read(): Promise<readonly IAccountLink[] | undefined> {
		while (true) {
			this._stored ??= (async () => {
				let stored: string | undefined;
				try {
					stored = await this.secrets.get(this.storageKey);
				} catch (e) {
					this.logger.error(`Could not read the Microsoft account links: ${e}`);
					return undefined;
				}
				let parsed: unknown = [];
				try {
					parsed = stored ? JSON.parse(stored) : [];
				} catch (e) {
					this.logger.error(`Could not parse the Microsoft account links: ${e}`);
				}
				return Array.isArray(parsed) ? parsed as IAccountLink[] : [];
			})();
			const held = this._stored;
			const links = await held;
			if (!links) {
				// A read that failed is not taken for no rows: the next request reads again, unless the
				// rows were forgotten or written meanwhile.
				if (this._stored === held) {
					this._stored = undefined;
				}
				return undefined;
			}
			if (this._stored !== held) {
				// Storage told of a change, or this window wrote, while the read was under way, so
				// what it read may be older than that.
				continue;
			}
			return this._unlinkedButStillStored.size
				? links.filter(link => !this._unlinkedButStillStored.has(link.gitHubAccountLabel))
				: links;
		}
	}

	/** Every mapping the user has agreed to, in the order they were agreed to. */
	async linkedAccounts(): Promise<readonly IAccountLink[]> {
		return await this.read() ?? [];
	}

	/**
	 * The Microsoft account a GitHub account was last reached through. Looked up by label because
	 * that is all a caller asking to sign in to a particular account gives us.
	 */
	async microsoftAccountFor(gitHubAccountLabel: string): Promise<string | undefined> {
		return (await this.linkedAccounts()).find(link => link.gitHubAccountLabel === gitHubAccountLabel)?.microsoftAccountLabel;
	}

	/**
	 * Records a mapping the user has just agreed to, replacing whatever was remembered for either
	 * side. Both sides are matched by label, so a GitHub account that has been renamed leaves its old
	 * row behind rather than overwriting it; the Microsoft half of the row is what clears that up.
	 */
	link(microsoftAccountLabel: string, gitHubAccount: vscode.AuthenticationSessionAccountInformation): Promise<void> {
		const step = async () => {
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
		};
		return this._pendingChange = this._pendingChange.then(step, step);
	}

	/**
	 * Forgets the row for a GitHub account. Given a Microsoft account, the row goes only if it still
	 * names that account, so that a mismatch proven through an old row does not remove a row the user
	 * has agreed to since.
	 */
	unlinkGitHubAccount(gitHubAccountLabel: string, microsoftAccountLabel?: string): Promise<void> {
		const step = async () => {
			const links = await this.read();
			if (!links) {
				// This removal depends on what the row says, which is not known; unlike a sign out, nobody
				// asked for the account to go, and a row that still points at the wrong account cannot sign
				// anyone in as it, because every restore checks the GitHub account it gets.
				if (microsoftAccountLabel !== undefined) {
					return;
				}
				// Not knowing what is stored is no reason to keep an account the user has just signed out of.
				this._unlinkedButStillStored.add(gitHubAccountLabel);
				return;
			}
			const kept = links.filter(link => link.gitHubAccountLabel !== gitHubAccountLabel
				|| (microsoftAccountLabel !== undefined && link.microsoftAccountLabel !== microsoftAccountLabel));
			if (kept.length === links.length) {
				return;
			}
			// Recorded before the write, and only cleared by it, so that the deletion holds whether or
			// not the write does.
			this._unlinkedButStillStored.add(gitHubAccountLabel);
			if (await this.write(kept)) {
				this._unlinkedButStillStored.delete(gitHubAccountLabel);
			}
		};
		return this._pendingChange = this._pendingChange.then(step, step);
	}

	/** Whether the links reached storage, so a caller can tell a lost hint from a lost deletion. */
	private async write(links: readonly IAccountLink[]): Promise<boolean> {
		const held = this._stored;
		try {
			await this.secrets.store(this.storageKey, JSON.stringify(links));
		} catch (e) {
			// A lost hint costs the user an account picker, so it is never worth failing a sign in
			// or a sign out over.
			this.logger.error(`Could not update the Microsoft account links: ${e}`);
			return false;
		}
		// Unless storage told of another change since the rows were read, what was just written is
		// what it holds. Nothing held as the write began means it already had.
		if (held && this._stored === held) {
			this._stored = Promise.resolve(links);
		}
		return true;
	}
}
