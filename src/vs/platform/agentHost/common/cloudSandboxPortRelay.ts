/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUUID } from '../../../base/common/uuid.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const CLOUD_SANDBOX_PORT_RELAY_CHANNEL = 'cloudSandboxPortRelay';

export const ICloudSandboxPortRelayService = createDecorator<ICloudSandboxPortRelayService>('cloudSandboxPortRelayService');

export interface ICloudSandboxPortRelayRequest {
	/** The private HTTPS address returned for the requested port. */
	readonly url: string;
	readonly port: number;
	/** Sent only to {@link url}, in the `Authorization` header of the WebSocket handshake. */
	readonly accessToken: string;
	/** The WebSocket subprotocols the local client asks for. */
	readonly protocols: readonly string[];
}

/** Only canonical private forwarding origins may receive the forwarded-port credential. */
export function parseCloudSandboxPortRelayTarget(address: string, port: number): { url: URL; machine: string } | undefined {
	const match = /^https:\/\/(?<sandbox>[0-9a-f-]{36})--(?<port>[1-9]\d{0,4})\.(?<region>[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.adcproxy\.io\/?$/.exec(address)?.groups;
	if (!match || !isUUID(match.sandbox) || Number(match.port) !== port || port > 65535) {
		return undefined;
	}
	const url = new URL(address);
	url.protocol = 'wss:';
	return { url, machine: `${match.sandbox}.${match.region}` };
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

	/** The caller supplies a fresh UUID so it can close a relay even while the handshake is pending. */
	open(request: ICloudSandboxPortRelayRequest, id: string): Promise<CloudSandboxPortRelayResult>;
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
