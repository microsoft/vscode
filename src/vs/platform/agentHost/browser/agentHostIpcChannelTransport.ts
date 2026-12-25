/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// IPC channel transport for the agent host protocol. Wraps an `IChannel`
// (typically obtained via `IRemoteAgentConnection.getChannel('agentHost')`)
// to satisfy the same `IClientTransport` interface as `WebSocketClientTransport`,
// so the existing `AgentHostProtocolClient` can be reused unchanged.
//
// The server-side counterpart (`AgentHostChannel`) opens an AHP WebSocket
// upstream to the local agent host process and pipes raw JSON frames over
// the IPC channel.

import { DeferredPromise } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import type { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import { AhpJsonlLogger, getAhpLogByteLength } from '../common/ahpJsonlLogger.js';
import { AgentHostClientConnectionKind } from '../common/agentHostTelemetry.js';
import type { IAgentHostIpcConnectionOptions } from '../common/agentService.js';
import type { AhpServerNotification, JsonRpcResponse, ProtocolMessage } from '../common/state/sessionProtocol.js';
import { parseProtocolMessage, type IClientTransport } from '../common/state/sessionTransport.js';
import { MALFORMED_FRAMES_FORCE_CLOSE_THRESHOLD, MALFORMED_FRAMES_LOG_CAP } from '../common/transportConstants.js';

const REDACTED_TOKEN = '<redacted>';

/**
 * Wraps an {@link IChannel} as an {@link IClientTransport} for the agent
 * host protocol. Frames are passed as JSON strings to avoid the IPC layer's
 * URI revival (URIs in AHP are string-typed on the wire).
 *
 * Wire shape:
 * - `listen('frame')` → emits each upstream JSON frame as a string.
 * - `listen('close')` → fires when the upstream connection closes.
 * - `call('connect', { env, debugEnv }?)` → supplies server-owned launch overrides and opens the upstream connection.
 * - `call('send', frame)` → forwards a JSON frame upstream.
 */
export class AgentHostIpcChannelTransport extends Disposable implements IClientTransport {

	private readonly _onMessage = this._register(new Emitter<ProtocolMessage>());
	readonly onMessage = this._onMessage.event;

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose = this._onClose.event;

	private readonly _closed = new DeferredPromise<void>();
	private _connectRequested = false;
	private _isOpen = false;
	private _closeFired = false;
	private _malformedFrames = 0;

	constructor(
		private readonly _channel: IChannel,
		private readonly _ahpLogger?: AhpJsonlLogger,
		readonly clientConnectionKind = AgentHostClientConnectionKind.Unknown,
		private readonly _resolveConnectionOptions?: () => Promise<IAgentHostIpcConnectionOptions | undefined>,
	) {
		super();
	}

	get isOpen(): boolean {
		return this._isOpen && !this._closeFired;
	}

	async connect(): Promise<void> {
		this._throwIfClosed();
		const options = await Promise.race([this._resolveConnectionOptions?.(), this._closed.p]);
		this._throwIfClosed();
		// Subscribe before connecting so we don't miss any frames the upstream
		// host emits between open and our listener attaching.
		this._register(this._channel.listen<string>('frame')(text => this._handleFrame(text)));
		this._register(this._channel.listen<void>('close')(() => this._fireClose()));
		this._connectRequested = true;
		await Promise.race([this._channel.call('connect', options), this._closed.p]);
		this._throwIfClosed();
		this._isOpen = true;
	}

	send(message: ProtocolMessage | AhpServerNotification | JsonRpcResponse): void {
		if (!this._isOpen || this._closeFired) {
			// Surface the failure via the close event; callers observe that.
			this._fireClose();
			return;
		}
		// Fire-and-forget. The channel call resolves asynchronously; failures
		// are surfaced via the close event from the server side.
		const text = JSON.stringify(message);
		this._logFrame(message, 'c2s', text);
		this._channel.call('send', text).catch(() => this._fireClose());
	}

	override dispose(): void {
		if (this._connectRequested && !this._closeFired) {
			// Best-effort close — ignore any rejection since we're tearing down.
			this._channel.call('close').catch(() => { });
		}
		this._fireClose();
		super.dispose();
	}

	private _handleFrame(text: string): void {
		let message: ProtocolMessage;
		try {
			message = parseProtocolMessage(text);
		} catch (err) {
			this._malformedFrames++;
			if (this._malformedFrames <= MALFORMED_FRAMES_LOG_CAP) {
				const preview = text.length > 80 ? text.slice(0, 80) + '…' : text;
				console.warn(
					`[AgentHostIpcChannelTransport] Malformed frame #${this._malformedFrames} (len=${text.length}): ${preview}`,
					err instanceof Error ? err.message : String(err)
				);
			}
			if (this._malformedFrames > MALFORMED_FRAMES_FORCE_CLOSE_THRESHOLD) {
				console.warn('[AgentHostIpcChannelTransport] Malformed frame threshold exceeded; closing transport.');
				this._fireClose();
			}
			return;
		}
		this._logFrame(message, 's2c', text);
		this._onMessage.fire(message);
	}

	private _logFrame(message: object, direction: 'c2s' | 's2c', text: string): void {
		this._ahpLogger?.log(redactAuthenticationToken(message), direction, getAhpLogByteLength(text));
	}

	private _throwIfClosed(): void {
		if (this._store.isDisposed) {
			throw new Error('Transport is disposed');
		}
		if (this._closeFired) {
			throw new Error('Transport is closed');
		}
	}

	private _fireClose(): void {
		if (this._closeFired) {
			return;
		}
		this._closeFired = true;
		this._isOpen = false;
		this._closed.complete();
		this._onClose.fire();
	}
}

function redactAuthenticationToken(message: object): object {
	const candidate = message as { readonly method?: unknown; readonly params?: unknown };
	if (candidate.method !== 'authenticate' || typeof candidate.params !== 'object' || candidate.params === null) {
		return message;
	}

	const params = candidate.params as Record<string, unknown>;
	if (typeof params.token !== 'string') {
		return message;
	}

	return { ...candidate, params: { ...params, token: REDACTED_TOKEN } };
}
