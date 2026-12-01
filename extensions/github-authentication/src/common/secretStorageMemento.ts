/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { Log } from './logger';

/**
 * A memento over the extension's secret storage, which is the one storage an extension has that
 * every window of the application shares: global state is kept per profile, and the Agents window
 * runs in a profile of its own. It stands in for a memento scoped to the application, and keeps the
 * shape of `vscode.Memento` so that one can take its place.
 *
 * It differs from `vscode.Memento` in two ways. It is asynchronous, because secret storage is. And a
 * read can fail: VS Code reports a secret it cannot decrypt as no value and deletes it, but when the
 * request to storage itself fails `get` rejects rather than giving the default, so that a caller
 * never takes a value it could not read for no value.
 *
 * Each key is one secret holding its value as JSON. A value is read once and held until storage
 * tells of a change to its key, from this window or another, so that the many reads a window makes
 * as it starts share one. Where the operating system offers no encryption, secret storage is held in
 * memory by each window, so there the values are neither shared nor kept across a restart.
 *
 * `keys` lists the keys that hold a value, as `vscode.Memento.keys` does, but asynchronously, and it
 * rejects when storage cannot be listed. The listing is held until storage tells of a change to any
 * key. `vscode.Memento` keeps all of an extension's values as one object and writes that object
 * whole, so a memento scoped to the application taking this class's place would write every key at
 * once unless it merged per key.
 */
export class SecretStorageMemento implements vscode.Disposable {

	/** The read of each key, or the value last written to it, until storage tells of a change. */
	private readonly _held = new Map<string, Promise<unknown>>();

	/** The keys storage last listed, until it tells of a change to any key. */
	private _listing: Promise<readonly string[]> | undefined;

	private readonly _listener: vscode.Disposable;

	constructor(
		private readonly secrets: vscode.SecretStorage,
		private readonly logger: Log
	) {
		this._listener = secrets.onDidChange(e => {
			this._held.delete(e.key);
			this._listing = undefined;
		});
	}

	/**
	 * The value stored under a key, or `undefined` when there is none or it cannot be parsed. Rejects
	 * when storage cannot be read; a failed read is not held, so the next call reads again.
	 */
	async get<T>(key: string): Promise<T | undefined> {
		while (true) {
			let held = this._held.get(key);
			if (!held) {
				held = this.read(key);
				this._held.set(key, held);
			}
			try {
				const value = await held;
				if (this._held.get(key) === held) {
					return value as T | undefined;
				}
				// Storage told of a change, or this window wrote, while the read was under way, so what
				// it read may be older than that.
			} catch (e) {
				if (this._held.get(key) === held) {
					this._held.delete(key);
				}
				throw e;
			}
		}
	}

	/**
	 * The keys that hold a value: what storage lists, corrected by the values this window holds. A
	 * value that is held and not stored, because its write is under way or failed, is listed, and a
	 * key deleted here is not; a change that arrives while it waits for a read under way is seen by the
	 * next call. Rejects when storage cannot be listed; a failed listing is not held, so the next call
	 * lists again.
	 */
	async keys(): Promise<readonly string[]> {
		const keys = new Set(await this.list());
		const held = await Promise.all([...this._held].map(async ([key, value]) =>
			// A held read that fails says nothing about the key, which stays as storage listed it.
			[key, await value.then(v => v !== undefined, () => undefined)] as const));
		for (const [key, hasValue] of held) {
			if (hasValue === true) {
				keys.add(key);
			} else if (hasValue === false) {
				keys.delete(key);
			}
		}
		return [...keys];
	}

	private async list(): Promise<readonly string[]> {
		while (true) {
			let listing = this._listing;
			if (!listing) {
				listing = Promise.resolve(this.secrets.keys());
				this._listing = listing;
			}
			try {
				const keys = await listing;
				if (this._listing === listing) {
					return keys;
				}
				// Storage told of a change while the listing was under way, so it may be older than that.
			} catch (e) {
				if (this._listing === listing) {
					this._listing = undefined;
				}
				throw e;
			}
		}
	}

	/**
	 * Stores a value under a key, or deletes the key for `undefined`. The value is held before it is
	 * written and stays held if the write fails, the way `vscode.Memento` keeps it; the call then
	 * rejects.
	 */
	async update(key: string, value: unknown): Promise<void> {
		const json: string | undefined = JSON.stringify(value);
		if (json === undefined) {
			this._held.set(key, Promise.resolve(undefined));
			await this.secrets.delete(key);
			return;
		}
		this._held.set(key, Promise.resolve(JSON.parse(json)));
		await this.secrets.store(key, json);
	}

	private async read(key: string): Promise<unknown> {
		const stored = await this.secrets.get(key);
		if (stored === undefined) {
			return undefined;
		}
		try {
			return JSON.parse(stored);
		} catch (e) {
			this.logger.error(`Could not parse the value stored under ${key}: ${e}`);
			return undefined;
		}
	}

	dispose(): void {
		this._listener.dispose();
	}
}
