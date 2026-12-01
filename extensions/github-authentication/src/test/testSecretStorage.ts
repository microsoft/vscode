/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as sinon from 'sinon';
import * as vscode from 'vscode';

export class TestSecretStorage implements vscode.SecretStorage, vscode.Disposable {
	private readonly values = new Map<string, string>();
	private readonly changes = new vscode.EventEmitter<vscode.SecretStorageChangeEvent>();
	readonly onDidChange = this.changes.event;

	/** Set to make every store and every delete fail, the way a locked or unavailable keychain does. */
	writeError: Error | undefined;

	async keys(): Promise<string[]> { return [...this.values.keys()]; }
	async get(key: string): Promise<string | undefined> { return this.values.get(key); }

	async store(key: string, value: string): Promise<void> {
		if (this.writeError) {
			throw this.writeError;
		}
		// Like the product's storage, writing the value already held changes nothing and says nothing.
		if (this.values.get(key) === value) {
			return;
		}
		this.values.set(key, value);
		this.changes.fire({ key });
	}

	async delete(key: string): Promise<void> {
		if (this.writeError) {
			throw this.writeError;
		}
		if (this.values.delete(key)) {
			this.changes.fire({ key });
		}
	}

	dispose(): void { this.changes.dispose(); }
}

/**
 * Holds the next store or delete at storage's door until `release` is called, the way a slow keychain
 * does; every later one goes straight through.
 */
export function holdNextWrite(secrets: TestSecretStorage): { readonly started: Promise<void>; release(): void } {
	let release!: () => void;
	const gate = new Promise<void>(resolve => release = resolve);
	let start!: () => void;
	const started = new Promise<void>(resolve => start = resolve);
	let holding = true;
	const waitIfFirst = async () => {
		if (holding) {
			holding = false;
			start();
			await gate;
		}
	};
	const store = sinon.stub(secrets, 'store').callsFake(async (key, value) => {
		await waitIfFirst();
		return store.wrappedMethod.call(secrets, key, value);
	});
	const remove = sinon.stub(secrets, 'delete').callsFake(async key => {
		await waitIfFirst();
		return remove.wrappedMethod.call(secrets, key);
	});
	return { started, release };
}

/**
 * Holds the next read of a key at storage's door until `release` is called, the way a slow keychain
 * does; every other read goes straight through. `started` resolves once that read is at the door
 * and everything that does not wait for it has run.
 */
export function holdNextRead(secrets: TestSecretStorage, key: string): { readonly started: Promise<void>; release(): void } {
	let release!: () => void;
	const gate = new Promise<void>(resolve => release = resolve);
	let start!: () => void;
	const started = new Promise<void>(resolve => start = resolve);
	let holding = true;
	const read = sinon.stub(secrets, 'get').callsFake(async asked => {
		if (holding && asked === key) {
			holding = false;
			setTimeout(start, 0);
			await gate;
		}
		return read.wrappedMethod.call(secrets, asked);
	});
	return { started, release };
}

/** The keys storage is asked to store or delete from here on. */
export function spyOnWrites(secrets: TestSecretStorage): () => string[] {
	const stores = sinon.spy(secrets, 'store');
	const deletes = sinon.spy(secrets, 'delete');
	return () => [...stores.getCalls(), ...deletes.getCalls()].map(call => call.args[0]);
}

/** Another window writing the same rows as a different string, so that every window reads them again. */
export async function rewriteSameValue(secrets: vscode.SecretStorage, key: string): Promise<void> {
	await secrets.store(key, JSON.stringify(JSON.parse((await secrets.get(key))!), undefined, 1));
}
