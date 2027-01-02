/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { hasKey } from '../../../base/common/types.js';
import { MainThreadBrowserTunnelProxyShape } from './extHost.protocol.js';
import { RemoteAuthorityResolverError } from './extHostTypes.js';

/** Largest write passed to a stream at once. Streams reject writes beyond the few megabytes that they queue. */
const maxWriteBytes = 1024 * 1024;

export async function resolveGitHubEnvironment(proxy: MainThreadBrowserTunnelProxyShape, authority: string, token: CancellationToken): Promise<vscode.ManagedResolvedAuthority> {
	const result = await proxy.$resolveGitHubEnvironment(authority, token).catch(error => {
		// Only this error lets a window that lost its connection try again later.
		throw RemoteAuthorityResolverError.TemporarilyNotAvailable(toErrorMessage(error));
	});
	if (hasKey(result, { refused: true })) {
		throw RemoteAuthorityResolverError.NotAvailable(result.refused);
	}
	return {
		connectionToken: result.connectionToken,
		makeConnection: async () => new NetworkConnectionMessagePassing(proxy, await proxy.$openGitHubEnvironmentConnection().catch(() => {
			// Reconnecting continues after a cancellation. Any other error ends the remote connection for good.
			throw new CancellationError();
		}))
	};
}

/** Adapts a stream that the main thread owns to the managed sockets of a remote authority. */
class NetworkConnectionMessagePassing extends Disposable implements vscode.ManagedMessagePassing {
	private readonly _onDidReceiveMessage = this._register(new Emitter<Uint8Array>());
	readonly onDidReceiveMessage = this._onDidReceiveMessage.event;
	private readonly _onDidClose = this._register(new Emitter<Error | undefined>());
	readonly onDidClose = this._onDidClose.event;
	/** Never fires: a managed socket stops at its first end or close, and the remote protocol only reconnects after a close. */
	readonly onDidEnd = Event.None;
	private _writes = Promise.resolve();

	constructor(private readonly _proxy: MainThreadBrowserTunnelProxyShape, private readonly _id: number) {
		super();
		void this._read();
	}

	private async _read(): Promise<void> {
		let error: Error | undefined;
		try {
			for (let data = await this._proxy.$readNetworkConnection(this._id); data; data = await this._proxy.$readNetworkConnection(this._id)) {
				this._onDidReceiveMessage.fire(data.buffer);
			}
		} catch (readError) {
			error = readError;
		}
		// Managed sockets never end a connection that closed first.
		this._proxy.$closeNetworkConnection(this._id);
		this._onDidClose.fire(error);
		this.dispose();
	}

	/** The remote protocol keeps all unacknowledged data in memory already, so this queue needs no limit of its own. */
	send(data: Uint8Array): void {
		const buffer = VSBuffer.wrap(data);
		this._writes = this._writes.then(async () => {
			for (let offset = 0; offset < buffer.byteLength; offset += maxWriteBytes) {
				await this._proxy.$writeNetworkConnection(this._id, buffer.slice(offset, offset + maxWriteBytes));
			}
		}).catch(() => this._proxy.$closeNetworkConnection(this._id)); // fails the pending read, which reports the close
	}

	drain(): Promise<void> {
		return this._writes;
	}

	async end(): Promise<void> {
		// Late data has no listeners any more.
		this.dispose();
		try {
			await this._writes;
			await this._proxy.$endNetworkConnection(this._id);
		} catch {
			// The stream is already closed.
		} finally {
			this._proxy.$closeNetworkConnection(this._id);
		}
	}
}
