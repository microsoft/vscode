/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Protocol messages using JSON-RPC 2.0 framing for the sessions process.
// See protocol.md for the full design.
//
// Most types are re-exported from the auto-generated protocol layer.
// This file adds VS Code-specific additions (ISetAuthTokenParams, ProtocolError)
// and backward-compatible aliases.

// ---- Re-exports from protocol -----------------------------------------------

// JSON-RPC base types
export type {
	JsonRpcErrorResponse,
	JsonRpcNotification,
	JsonRpcRequest,
	JsonRpcResponse,
	JsonRpcSuccessResponse,
} from './protocol/messages.js';

/** A JSON-RPC parse error cannot identify the request that failed to parse. */
export interface JsonRpcParseErrorResponse {
	readonly jsonrpc: '2.0';
	readonly id: null;
	readonly error: JsonRpcErrorResponse['error'];
}

// Command params and results (non-widened protocol re-exports)
export type {
	AuthenticateTarget,
	CreateSessionParams,
	DirectoryEntry,
	DispatchActionParams,
	DisposeSessionParams,
	FetchTurnsParams,
	FetchTurnsResult,
	InitializeParams,
	InitializeResult,
	ListSessionsParams,
	ListSessionsResult,
	McpServerAuthenticateTarget,
	ModelSourceAuthenticateTarget,
	ReconnectParams,
	ReconnectReplayResult,
	ReconnectResult,
	ReconnectSnapshotResult,
	ResourceCopyParams,
	ResourceCopyResult,
	ResourceDeleteParams,
	ResourceDeleteResult,
	ResourceListParams,
	ResourceListResult,
	ResourceMkdirParams,
	ResourceMkdirResult,
	ResourceMoveParams,
	ResourceMoveResult,
	ResourceReadParams,
	ResourceReadResult,
	ResourceResolveParams,
	ResourceResolveResult,
	ResourceWriteParams,
	ResourceWriteResult,
	SubscribeParams,
	UnsubscribeParams,
} from './protocol/commands.js';

export type {
	CreateResourceWatchParams,
	CreateResourceWatchResult,
} from './protocol/channels-resource-watch/commands.js';

// Adopted extension commands (`ext-model-responses`)
export {
	CREATE_MODEL_RESPONSE_METHOD,
	ModelRequesterKind,
	ModelToolMode,
	type CreateModelResponseParams,
	type CreateModelResponseResult,
	type ModelRequester,
	type ModelResponseCommandMap,
} from './protocol/extensions/ext-model-responses/commands.js';

export { AuthenticateTargetKind, ContentEncoding, ReconnectResultType, ResourceType, ResourceWriteMode } from './protocol/commands.js';
export { ResourceChangeType } from './protocol/channels-resource-watch/state.js';
export type { ResourceChange, ResourceWatchState } from './protocol/channels-resource-watch/state.js';

// Error codes
export { AhpErrorCodes, JsonRpcErrorCodes } from './protocol/errors.js';
export type { AhpErrorCode, JsonRpcErrorCode } from './protocol/errors.js';

// Adopted extension merges: VS Code treats adopted extensions as first-class
// members of CommandMap, IStateSnapshot, SubscribeResult, ServerNotificationMap,
// and ProtocolMessage so server handlers and protocol clients remain fully typed
// without weakly-typed custom request plumbing.
import { AuthenticateTargetKind as ProtocolAuthenticateTargetKind, type AuthenticateTarget as ProtocolAuthenticateTarget, type McpServerAuthenticateTarget as ProtocolMcpServerAuthenticateTarget, type ModelSourceAuthenticateTarget as ProtocolModelSourceAuthenticateTarget, type SubscribeParams, type SubscribeResult as ProtocolSubscribeResult } from './protocol/commands.js';
import type {
	AhpClientNotification,
	AhpServerRequest,
	ClientNotificationMap,
	CommandMap as ProtocolCommandMap,
	JsonRpcErrorResponse,
	ServerNotificationMap as ProtocolServerNotificationMap,
} from './protocol/messages.js';
import type { ChannelSnapshotParams } from './protocol/notifications.js';
import type { Snapshot as ProtocolSnapshot } from './protocol/state.js';
import type { ModelResponseCommandMap } from './protocol/extensions/ext-model-responses/commands.js';
import type { ModelResponseState } from './protocol/extensions/ext-model-responses/state.js';
import type { ActionEnvelope, INotification } from './sessionActions.js';

export type { AhpClientNotification, ClientNotificationMap };

export type IStateSnapshot = Omit<ProtocolSnapshot, 'state'> & {
	state: ProtocolSnapshot['state'] | ModelResponseState;
};

export type SubscribeResult = Omit<ProtocolSubscribeResult, 'snapshot'> & {
	snapshot?: IStateSnapshot;
};

export type CommandMap = Omit<ProtocolCommandMap, 'subscribe'> & {
	'subscribe': { params: SubscribeParams; result: SubscribeResult };
} & ModelResponseCommandMap;

export type ServerNotificationMap = Omit<ProtocolServerNotificationMap, 'action' | 'channel/snapshot'> & {
	'action': { params: ActionEnvelope };
	'channel/snapshot': { params: Omit<ChannelSnapshotParams, 'snapshot'> & { snapshot: IStateSnapshot } };
};

export type AhpRequest<M extends keyof CommandMap = keyof CommandMap> =
	M extends unknown ? {
		readonly jsonrpc: '2.0';
		readonly id: number;
		readonly method: M;
		readonly params: CommandMap[M]['params'];
	} : never;

export type AhpSuccessResponse<M extends keyof CommandMap = keyof CommandMap> =
	M extends unknown ? {
		readonly jsonrpc: '2.0';
		readonly id: number;
		readonly result: CommandMap[M]['result'];
	} : never;

export type AhpResponse<M extends keyof CommandMap = keyof CommandMap> =
	| AhpSuccessResponse<M>
	| JsonRpcErrorResponse;

export type AhpServerNotification<M extends keyof ServerNotificationMap = keyof ServerNotificationMap> =
	M extends unknown ? {
		readonly jsonrpc: '2.0';
		readonly method: M;
		readonly params: ServerNotificationMap[M]['params'];
	} : never;

export type AhpNotification = AhpClientNotification | AhpServerNotification;

export type ProtocolMessage = AhpRequest | AhpServerRequest | AhpResponse | AhpNotification;

// ---- Backward-compatible error code aliases ---------------------------------

export const JSON_RPC_PARSE_ERROR = -32700 as const;
export const JSON_RPC_INTERNAL_ERROR = -32603 as const;
export const AHP_SESSION_NOT_FOUND = -32001 as const;
export const AHP_PROVIDER_NOT_FOUND = -32002 as const;
export const AHP_SESSION_ALREADY_EXISTS = -32003 as const;
export const AHP_TURN_IN_PROGRESS = -32004 as const;
export const AHP_UNSUPPORTED_PROTOCOL_VERSION = -32005 as const;
export const AHP_CONTENT_NOT_FOUND = -32006 as const;
export const AHP_AUTH_REQUIRED = -32007 as const;

/**
 * A named resource does not exist on the host. Not always a failure: a client may address a
 * session it is about to create.
 */
export const AHP_NOT_FOUND = -32008 as const;

// ---- Type guards -----------------------------------------------------------

/** Whether an `authenticate` target names an MCP server. */
export function isMcpServerAuthenticateTarget(target: ProtocolAuthenticateTarget | undefined): target is ProtocolMcpServerAuthenticateTarget {
	return target?.kind === ProtocolAuthenticateTargetKind.McpServer;
}

/** Whether an `authenticate` target names a registered model source. */
export function isModelSourceAuthenticateTarget(target: ProtocolAuthenticateTarget | undefined): target is ProtocolModelSourceAuthenticateTarget {
	return target?.kind === ProtocolAuthenticateTargetKind.ModelSource;
}

/** The consumer an `authenticate` target names, for keying credentials by target. */
export function getAuthenticateTargetIdentity(target: ProtocolAuthenticateTarget): readonly string[] {
	return isMcpServerAuthenticateTarget(target)
		? [target.kind, target.session, target.customizationId]
		: [target.kind, target.modelSourceId];
}

export function isJsonRpcRequest(msg: ProtocolMessage): msg is AhpRequest {
	return 'method' in msg && 'id' in msg;
}

export function isJsonRpcNotification(msg: ProtocolMessage): msg is AhpNotification {
	return 'method' in msg && !('id' in msg);
}

export function isJsonRpcResponse(msg: ProtocolMessage): msg is AhpSuccessResponse | JsonRpcErrorResponse {
	return 'id' in msg && !('method' in msg);
}

// ---- VS Code-specific types ------------------------------------------------

/**
 * Error with a JSON-RPC error code for protocol-level failures.
 * Optionally carries a `data` payload for structured error details.
 */
export class ProtocolError extends Error {
	constructor(readonly code: number, message: string, readonly data?: unknown) {
		super(message);
	}
}

/**
 * An error a client raises itself, rather than an error response its host answered with, which may use the same code: its
 * connection failures, timeouts, local authentication expiry, and its own validation of a host's result.
 */
export class ClientProtocolError extends ProtocolError { }

/**
 * VS Code-specific extension: set the auth token on the server.
 * Not yet part of the official protocol.
 */
export interface ISetAuthTokenParams {
	readonly token: string;
}

// ---- Server → Client notification param aliases (backward compat) -----------

export interface INotificationBroadcastParams {
	readonly notification: INotification;
}
