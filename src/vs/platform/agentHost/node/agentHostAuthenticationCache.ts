/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import type { ISecretStorageProvider } from '../../secrets/common/secrets.js';

/** Uses the CLI's OS keychain without passing credentials in arguments, environment variables or files. */
export class AgentHostAuthenticationCache implements ISecretStorageProvider {
	readonly type = 'persisted';
	private readonly _namespace: string;
	private readonly _cleanupMarker: string;

	constructor(private readonly _command: string | undefined, storagePath: string) {
		this._namespace = createHash('sha256').update(storagePath).digest('hex');
		this._cleanupMarker = `${storagePath}.auth-cache`;
	}

	async get(): Promise<string | undefined> {
		return await this._run('get') || undefined;
	}

	async set(_key: string, value: string): Promise<void> {
		// This marker contains no credential and survives a failed keychain deletion or host restart.
		await fs.writeFile(this._cleanupMarker, '', { mode: 0o600 });
		await this._run('set', value);
	}

	async delete(): Promise<void> {
		try {
			await fs.stat(this._cleanupMarker);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return;
			}
			throw new Error('Unable to check the Agent Host authentication cache cleanup marker.');
		}
		await this._run('delete');
		await fs.rm(this._cleanupMarker, { force: true });
	}

	private _run(operation: 'get' | 'set' | 'delete', value?: string): Promise<string> {
		const command = this._command;
		if (!command) {
			return Promise.reject(new Error('Agent Host authentication caching requires a keychain-capable VS Code CLI.'));
		}
		return new Promise((resolve, reject) => {
			const child = execFile(command, ['agent', 'auth-cache', operation, '--namespace', this._namespace], {
				timeout: 10_000,
				maxBuffer: 64 * 1024,
				windowsHide: true,
			}, (error, stdout) => {
				// Process errors can contain stdout, including a credential.
				if (error) {
					reject(new Error('Agent Host authentication keychain operation failed.'));
				} else {
					resolve(stdout);
				}
			});
			child.stdin?.on('error', () => reject(new Error('Agent Host authentication keychain input failed.')));
			child.stdin?.end(value);
		});
	}
}
