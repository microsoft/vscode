/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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

/** Another window writing the same rows as a different string, so that every window reads them again. */
export async function rewriteSameValue(secrets: vscode.SecretStorage, key: string): Promise<void> {
	await secrets.store(key, JSON.stringify(JSON.parse((await secrets.get(key))!), undefined, 1));
}
