/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { Log } from './logger';

/**
 * The extension's secrets whose key starts with a prefix, each holding its value as JSON, read as
 * one whole: every key and its value come from the same reading of storage. A key here is the part
 * after the prefix. Secret storage is the one storage of an extension that every window of the
 * application shares, so this stands in for a memento scoped to the application; where the
 * operating system offers no encryption each window holds its secrets in memory, and nothing is
 * shared or kept across a restart.
 *
 * A memento scoped to the application has no prefix, so one taking this class's place gives
 * `entries` as a filter over its keys.
 */
export class SecretStorageMemento implements vscode.Disposable {

	/** The reading under way or done, until storage tells of a change under the prefix. */
	private _reading: Promise<ReadonlyMap<string, unknown>> | undefined;

	/** What this window wrote under each key, until storage tells of a change to that key. */
	private readonly _written = new Map<string, unknown>();

	private readonly _listener: vscode.Disposable;

	constructor(
		private readonly secrets: vscode.SecretStorage,
		private readonly prefix: string,
		private readonly logger: Log
	) {
		this._listener = secrets.onDidChange(e => {
			if (e.key.startsWith(prefix)) {
				this._reading = undefined;
				this._written.delete(e.key.slice(prefix.length));
			}
		});
	}

	/**
	 * Every key that has a value, with its value, from one reading of storage no older than the last
	 * change storage told this window of. Rejects when storage cannot be read.
	 */
	async entries(): Promise<ReadonlyMap<string, unknown>> {
		while (true) {
			const reading = this._reading ??= this.read();
			let stored: ReadonlyMap<string, unknown>;
			try {
				stored = await reading;
			} catch (e) {
				if (this._reading === reading) {
					this._reading = undefined;
				}
				throw e;
			}
			if (this._reading === reading) {
				return this.withWritten(stored);
			}
			// Storage told of a change while this reading was under way, so it may be older than that.
		}
	}

	/**
	 * Stores a value under a key, or deletes the key for `undefined`. This window reads the new value
	 * at once, also when the call rejects because storage could not be written.
	 */
	async update(key: string, value: unknown): Promise<void> {
		const json: string | undefined = JSON.stringify(value);
		if (json === undefined) {
			this._written.set(key, undefined);
			await this.secrets.delete(this.prefix + key);
		} else {
			this._written.set(key, JSON.parse(json));
			await this.secrets.store(this.prefix + key, json);
		}
	}

	dispose(): void {
		this._listener.dispose();
	}

	/** One listing of the keys under the prefix and one read of each. */
	private async read(): Promise<ReadonlyMap<string, unknown>> {
		const keys = (await this.secrets.keys()).filter(key => key.startsWith(this.prefix));
		const stored = await Promise.all(keys.map(key => this.secrets.get(key)));
		const entries = new Map<string, unknown>();
		keys.forEach((key, index) => {
			const value = this.parse(key, stored[index]);
			if (value !== undefined) {
				entries.set(key.slice(this.prefix.length), value);
			}
		});
		return entries;
	}

	/** The value a secret holds; one that cannot be parsed is no value. */
	private parse(key: string, stored: string | undefined): unknown {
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

	/** A reading with what this window wrote laid over it. */
	private withWritten(stored: ReadonlyMap<string, unknown>): ReadonlyMap<string, unknown> {
		const entries = new Map(stored);
		for (const [key, value] of this._written) {
			if (value === undefined) {
				entries.delete(key);
			} else {
				entries.set(key, value);
			}
		}
		return entries;
	}
}
