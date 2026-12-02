/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';

export const CLOUD_SANDBOX_PORT_RELAY_CHANNEL = 'cloudSandboxPortRelay';

export const ICloudSandboxPortRelayService = createDecorator<ICloudSandboxPortRelayService>('cloudSandboxPortRelayService');

export interface ICloudSandboxPortRelayRequest {
	/** The `wss:` address of a forwarded port. */
	readonly url: string;
	/** Sent only to {@link url}, in the `Authorization` header of the WebSocket handshake. */
	readonly accessToken: string;
	/** The WebSocket subprotocols the local client asks for. */
	readonly protocols: readonly string[];
}

/**
 * Why a relay couldn't be opened:
 * - `unauthorized`: the forwarded address rejected the access token.
 * - `notFound`: the port isn't forwarded.
 * - `notListening`: the port is forwarded, but nothing accepted the connection.
 * - `unsupported`: this window can't open relays.
 * - `failed`: the address couldn't be reached, or answered in a way the relay doesn't support.
 */
export type CloudSandboxPortRelayFailure = 'unauthorized' | 'notFound' | 'notListening' | 'unsupported' | 'failed';

export type CloudSandboxPortRelayResult =
	/** `url` is a one-time `ws:` loopback address. */
	| { readonly kind: 'opened'; readonly id: string; readonly url: string }
	/** `status` is the HTTP status of the rejected handshake, if any. */
	| { readonly kind: 'failed'; readonly reason: CloudSandboxPortRelayFailure; readonly status?: number };

/**
 * Relays a WebSocket to a forwarded port that requires a bearer token, which browser WebSockets can't send.
 *
 * The relay connects upstream first, then serves one loopback client at an unguessable path. It closes when
 * either side closes, or when no client connects in time.
 */
export interface ICloudSandboxPortRelayService {
	readonly _serviceBrand: undefined;

	open(request: ICloudSandboxPortRelayRequest): Promise<CloudSandboxPortRelayResult>;
	close(id: string): Promise<void>;
}

/** For windows without a process that can hold a relay, such as the web. */
export class NullCloudSandboxPortRelayService implements ICloudSandboxPortRelayService {
	declare readonly _serviceBrand: undefined;

	async open(): Promise<CloudSandboxPortRelayResult> {
		return { kind: 'failed', reason: 'unsupported' };
	}

	async close(): Promise<void> { }
}
