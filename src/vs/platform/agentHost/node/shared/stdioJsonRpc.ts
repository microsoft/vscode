/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Readable, Writable } from 'stream';
import { Event } from '../../../../base/common/event.js';

/**
 * Standard JSON-RPC error codes.
 *
 * @see https://www.jsonrpc.org/specification#error_object
 */
export const enum JsonRpcErrorCode {
	ParseError = -32700,
	InvalidRequest = -32600,
	MethodNotFound = -32601,
	InvalidParams = -32602,
	InternalError = -32603,
}

/**
 * Error thrown when a remote request responds with an `error` envelope.
 */
export class JsonRpcError extends Error {
	constructor(
		readonly code: number,
		message: string,
		readonly data?: unknown,
	) {
		super(message);
		this.name = 'JsonRpcError';
	}
}

/**
 * A {@link JsonRpcError} that the peer actually returned in a
 * response envelope, so the request is known to have been answered and
 * rejected. Transport failures (exit, write failure) reject with a plain
 * {@link JsonRpcError} instead because the server's outcome is unknown.
 */
export class JsonRpcResponseError extends JsonRpcError { }

/** Result of a peer-initiated JSON-RPC request. */
export type ServerRequestHandlerResult<R = unknown> =
	| { readonly result: R; readonly error?: undefined }
	| { readonly result?: undefined; readonly error: { readonly code: number; readonly message: string; readonly data?: unknown } };

/**
 * Subset of `ChildProcessWithoutNullStreams` we actually use, so callers
 * can pass either a real child process or an in-memory pair for tests.
 */
export interface IStdioTransport {
	readonly stdin: Writable;
	readonly stdout: Readable;
	/** Force termination. Used as the 2 s grace force-kill fallback. */
	kill(signal?: NodeJS.Signals): boolean;
	/** Fires when the underlying process exits. */
	readonly onExit: Event<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
	/** Registers a one-shot exit listener that may outlive client disposal. */
	onExitOnce(listener: (e: { readonly code: number | null; readonly signal: NodeJS.Signals | null }) => void): void;
}

/**
 * Wrap a {@link import('node:child_process').ChildProcessWithoutNullStreams}
 * into an {@link IStdioTransport}. Tests use a fake transport
 * built around `node:stream`'s `PassThrough` or similar.
 */
export function transportFromChildProcess(
	child: { stdin: Writable | null; stdout: Readable | null; kill: (signal?: NodeJS.Signals) => boolean; on: (event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void) => unknown; once: (event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void) => unknown; removeListener: (event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void) => unknown },
): IStdioTransport {
	if (!child.stdin || !child.stdout) {
		throw new Error('Child process has no stdio pair');
	}
	return {
		stdin: child.stdin,
		stdout: child.stdout,
		kill: signal => child.kill(signal),
		onExit: Event.fromNodeEventEmitter(child, 'exit', (code: number | null, signal: NodeJS.Signals | null) => ({ code, signal })),
		onExitOnce: listener => child.once('exit', (code, signal) => listener({ code, signal })),
	};
}
