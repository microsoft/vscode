/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Transport abstraction for the sessions process protocol.
// See protocol.md -> Client-server protocol for the full design.
//
// The transport is pluggable — the same protocol runs over MessagePort
// (ProxyChannel), WebSocket, or stdio. This module defines the contract;
// concrete implementations live in platform-specific folders.

import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import type { AgentHostClientConnectionKind, AgentHostTransportKind } from '../agentHostTelemetry.js';
import type { ProtocolMessage, AhpServerNotification, JsonRpcNotification, JsonRpcParseErrorResponse, JsonRpcResponse, JsonRpcRequest } from './sessionProtocol.js';
import type { AuthenticateParams } from '../agent.js';
import type { ConnectionCloseReason } from '../connectionDiagnostics.js';

const receivedMessageSizes = new WeakMap<object, number>();

/** Preserve the original JSON size; reserialization can change escaping and whitespace. */
export function parseProtocolMessage(text: string): ProtocolMessage {
	const message: ProtocolMessage = JSON.parse(text);
	if (message && typeof message === 'object') {
		receivedMessageSizes.set(message, text.length * 2);
	}
	return message;
}

/** Whether `message` belongs to a TCP channel, which counts the size of what it receives. */
export function isTcpMessage(message: object): boolean {
	const channel = (message as { readonly params?: { readonly channel?: unknown } }).params?.channel;
	return typeof channel === 'string' && channel.startsWith('ahp-tcp:');
}

/** Relays deliver a message without its text. Its sender counted `JSON.stringify(message)`, whose length survives a JSON round trip. */
export function measureRelayedMessage(message: object): void {
	if (isTcpMessage(message)) {
		receivedMessageSizes.set(message, JSON.stringify(message).length * 2);
	}
}

export function getProtocolMessageSize(message: object): number {
	const bytes = receivedMessageSizes.get(message);
	if (bytes === undefined) {
		throw new Error('Transport did not preserve the received protocol message size');
	}
	return bytes;
}

/** Machine-readable reasons a transport cannot be reconnected. */
export const enum AgentHostTransportFailureReason {
	Unknown = 'unknown',
	HostNotRunning = 'hostNotRunning',
	AuthenticationFailed = 'authenticationFailed',
	SSHAuthenticationFailed = 'sshAuthenticationFailed',
}

/** Signals that reconnecting the transport cannot recover the connection. */
export class NonReconnectableTransportError extends Error {
	constructor(message: string, readonly reason: AgentHostTransportFailureReason = AgentHostTransportFailureReason.Unknown) {
		super(message);
	}
}

export interface ITransportCloseDetails {
	readonly code?: number;
	readonly reason?: string;
	readonly wasClean?: boolean;
}

/** `authenticate` parameters a relay opened. */
export interface IRelayAuthenticatedParams extends AuthenticateParams {
	/** For a model source credential: the sealed registration digest, to check against the host's. */
	readonly modelSourceRegistration?: string;
}

/**
 * A bidirectional transport for protocol messages. Implementations handle
 * serialization, framing, and connection management.
 */
export interface IProtocolTransport extends IDisposable {
	/** Source-owned cause available before onClose fires; absent on intentional disposal. */
	readonly closeReason?: ConnectionCloseReason;
	/** Bytes queued in the underlying transport, when available. */
	readonly bufferedAmount?: number;
	/** Trusted lane identity assigned by a relay server, never supplied by AHP. */
	readonly relayClientId?: string;
	/** Trusted read-only designation assigned by a relay server. */
	readonly relayPassive?: boolean;
	readonly relayHandshakeMeta?: Record<string, unknown>;
	/** Owner-validated identity for the current relay handshake, independent of transport access. */
	readonly relayAuthentication?: { readonly authenticated: boolean; readonly resource: string; readonly owner?: string };
	/** Captures the current credential lifetime for checks after awaited work. */
	relayCaptureAuthorization?(): () => void;
	readonly onDidRelayAuthenticationExpire?: Event<void>;
	relayAuthenticate?(params: AuthenticateParams): Promise<IRelayAuthenticatedParams>;
	/** Diagnostic metadata can arrive after onClose has already reported a transport failure. */
	readonly onDidCloseDetails?: Event<ITransportCloseDetails>;
	/** Physical transport accepted by the agent host. */
	readonly transportKind?: AgentHostTransportKind;

	/** Route used by a VS Code client to reach the agent host. */
	readonly clientConnectionKind?: AgentHostClientConnectionKind;

	/** Fires when a message is received from the remote end. */
	readonly onMessage: Event<ProtocolMessage>;

	/**
	 * Fires, possibly throttled, while part of a message is still arriving, so
	 * liveness checks don't mistake a slow download for silence. Omitted by
	 * transports that only see whole messages.
	 */
	readonly onDidReceiveData?: Event<void>;

	/** Fires when the transport connection closes. */
	readonly onClose: Event<void>;

	/**
	 * Send a message to the remote end.
	 *
	 * Accepts:
	 * - `ProtocolMessage` — fully-typed client↔server messages.
	 * - `AhpServerNotification` — server→client notifications.
	 * - `JsonRpcResponse` — dynamically-constructed success/error responses.
	 */
	send(message: ProtocolMessage | AhpServerNotification | JsonRpcNotification | JsonRpcParseErrorResponse | JsonRpcResponse | JsonRpcRequest): void;
}

/**
 * A client-side transport that requires an explicit connection step
 * before messages can be exchanged.
 */
export interface IClientTransport extends IProtocolTransport {
	/** Establish the underlying connection (e.g. open a WebSocket). */
	connect(): Promise<void>;
}

/** Type guard for transports that require an explicit connection step. */
export function isClientTransport(transport: IProtocolTransport): transport is IClientTransport {
	return typeof (transport as IClientTransport).connect === 'function';
}

/**
 * Server-side transport that accepts multiple client connections.
 * Each connected client gets its own {@link IProtocolTransport}.
 */
export interface IProtocolServer extends IDisposable {
	/** Fires when a new client connects. */
	readonly onConnection: Event<IProtocolTransport>;

	/** The port or address the server is listening on. */
	readonly address: string | undefined;
}
