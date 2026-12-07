/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile, type ChildProcess, type ExecFileException, type ExecFileOptionsWithStringEncoding } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { DeferredPromise } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import type { ISecretStorageProvider } from '../../secrets/common/secrets.js';

/** Operations honor cancellation and settle only after their native work has stopped. */
export interface IAgentHostAuthenticationCache extends ISecretStorageProvider {
	get(key: string, token?: CancellationToken): Promise<string | undefined>;
	set(key: string, value: string, token?: CancellationToken): Promise<void>;
	delete(key: string, token?: CancellationToken): Promise<void>;
}

type ExecuteCacheCommand = (command: string, args: readonly string[], options: ExecFileOptionsWithStringEncoding, callback: (error: ExecFileException | null, stdout: string) => void) => ChildProcess;

/** Uses the CLI's OS keychain without passing credentials in arguments, environment variables or files. */
export class AgentHostAuthenticationCache implements IAgentHostAuthenticationCache {
	readonly type = 'persisted';
	private readonly _namespace: string;
	private readonly _cleanupMarker: string;

	constructor(private readonly _command: string | undefined, storagePath: string, private readonly _execute: ExecuteCacheCommand = execFile) {
		this._namespace = createHash('sha256').update(storagePath).digest('hex');
		this._cleanupMarker = `${storagePath}.auth-cache`;
	}

	async get(_key?: string, token = CancellationToken.None): Promise<string | undefined> {
		if (!await this._hasCleanupMarker()) {
			return undefined;
		}
		return await this._run('get', token) || undefined;
	}

	async set(_key: string, value: string, token = CancellationToken.None): Promise<void> {
		this._getCommand();
		// This marker contains no credential and survives a failed keychain deletion or host restart.
		await fs.writeFile(this._cleanupMarker, '', { mode: 0o600 });
		await this._run('set', token, value);
	}

	async delete(_key?: string, token = CancellationToken.None): Promise<void> {
		if (!await this._hasCleanupMarker()) {
			return;
		}
		await this._run('delete', token);
		await fs.rm(this._cleanupMarker, { force: true });
	}

	private async _hasCleanupMarker(): Promise<boolean> {
		try {
			await fs.stat(this._cleanupMarker);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return false;
			}
			throw new Error('Unable to check the Agent Host authentication cache cleanup marker.');
		}
	}

	private _getCommand(): string {
		if (!this._command) {
			throw new Error('Agent Host authentication caching requires a keychain-capable VS Code CLI.');
		}
		return this._command;
	}

	private async _run(operation: 'get' | 'set' | 'delete', token: CancellationToken, value?: string): Promise<string> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const command = this._getCommand();
		const lifetime = new DisposableStore();
		try {
			const result = new DeferredPromise<string>();
			const child = this._execute(command, ['agent', 'auth-cache', operation, '--namespace', this._namespace], {
				timeout: 10_000,
				maxBuffer: 64 * 1024,
				windowsHide: true,
				encoding: 'utf8',
				killSignal: 'SIGKILL',
				signal: CancellationToken.toAbortSignal(token, lifetime),
			}, (error, stdout) => {
				// Process errors can contain stdout, including a credential.
				if (token.isCancellationRequested) {
					void result.error(new CancellationError());
				} else if (error) {
					void result.error(new Error('Agent Host authentication keychain operation failed.'));
				} else {
					void result.complete(stdout);
				}
			});
			const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
			try {
				child.stdin?.once('error', () => {
					child.kill('SIGKILL');
					void result.error(token.isCancellationRequested ? new CancellationError() : new Error('Agent Host authentication keychain input failed.'));
				});
				child.stdin?.end(value);
				return await result.p;
			} finally {
				// execFile can report an abort before the helper actually exits.
				await closed;
			}
		} finally {
			lifetime.dispose();
		}
	}
}
