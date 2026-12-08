/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile, type ChildProcess, type ExecFileException, type ExecFileOptionsWithStringEncoding } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { DeferredPromise } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { isObject } from '../../../base/common/types.js';
import { generateUuid } from '../../../base/common/uuid.js';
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

	constructor(
		private readonly _command: string | undefined,
		storagePath: string,
		private readonly _execute: ExecuteCacheCommand = execFile,
		private readonly _fileSystem: Pick<typeof fs, 'open' | 'stat' | 'rename' | 'rm'> = fs,
	) {
		this._namespace = createHash('sha256').update(storagePath).digest('hex');
		this._cleanupMarker = `${storagePath}.auth-cache`;
	}

	async get(_key?: string, token = CancellationToken.None): Promise<string | undefined> {
		if (!await this._hasCleanupMarker()) {
			return undefined;
		}
		if (await this._readState() === 'revoked') {
			await this.delete(_key, token);
			return undefined;
		}
		return await this._run('get', token) || undefined;
	}

	async set(_key: string, value: string, token = CancellationToken.None): Promise<void> {
		if (!await this._hasCleanupMarker()) {
			this._getCommand();
		}
		await this._writeState('revoked');
		await this._run('set', token, value);
		try {
			await this._writeState('usable', token);
		} finally {
			// Cancellation can arrive while the final rename is pending.
			if (token.isCancellationRequested) {
				await this._writeState('revoked');
			}
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
	}

	async delete(_key?: string, token = CancellationToken.None): Promise<void> {
		if (!await this._hasCleanupMarker()) {
			return;
		}
		await this._writeState('revoked');
		await this._run('delete', token);
		await this._fileSystem.rm(this._cleanupMarker, { force: true });
	}

	private async _hasCleanupMarker(): Promise<boolean> {
		try {
			await this._fileSystem.stat(this._cleanupMarker);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return false;
			}
			throw new Error('Unable to check the Agent Host authentication cache cleanup marker.');
		}
	}

	private async _readState(): Promise<'usable' | 'revoked'> {
		try {
			const file = await this._fileSystem.open(this._cleanupMarker, 'r');
			try {
				const buffer = Buffer.alloc(1025);
				let length = 0;
				while (length < buffer.length) {
					const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
					if (bytesRead === 0) {
						break;
					}
					length += bytesRead;
				}
				// Legacy empty markers cannot distinguish a valid credential from failed cleanup.
				if (length === 0) {
					return 'revoked';
				}
				if (length === buffer.length) {
					throw new Error('Oversized cache state');
				}
				const record: { version?: unknown; state?: unknown } = JSON.parse(buffer.toString('utf8', 0, length));
				if (!isObject(record) || Object.keys(record).sort().join(',') !== 'state,version'
					|| record.version !== 1 || (record.state !== 'usable' && record.state !== 'revoked')) {
					throw new Error('Invalid cache state');
				}
				return record.state;
			} finally {
				await file.close();
			}
		} catch {
			throw new Error('Unable to read the Agent Host authentication cache state.');
		}
	}

	private async _writeState(state: 'usable' | 'revoked', token = CancellationToken.None): Promise<void> {
		const temporary = `${this._cleanupMarker}.${generateUuid()}.tmp`;
		try {
			const file = await this._fileSystem.open(temporary, 'wx', 0o600);
			try {
				try {
					await file.writeFile(JSON.stringify({ version: 1, state }));
					await file.sync();
				} finally {
					await file.close();
				}
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				await this._fileSystem.rename(temporary, this._cleanupMarker);
			} finally {
				await this._fileSystem.rm(temporary, { force: true });
			}
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			throw new Error('Unable to persist the Agent Host authentication cache state.');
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
			let output: string;
			try {
				child.stdin?.once('error', () => {
					child.kill('SIGKILL');
					void result.error(token.isCancellationRequested ? new CancellationError() : new Error('Agent Host authentication keychain input failed.'));
				});
				child.stdin?.end(value);
				output = await result.p;
			} finally {
				// execFile can report an abort before the helper actually exits.
				await closed;
			}
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			return output;
		} finally {
			lifetime.dispose();
		}
	}
}
