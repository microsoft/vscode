/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IConnectionDiagnosticError } from './connectionDiagnostics.js';
import { AhpErrorCodes, JsonRpcErrorCodes } from './state/protocol/errors.js';

type ConnectionTelemetryErrorCategory = 'authentication' | 'authorization' | 'notFound' | 'offline' | 'timeout' | 'cancelled' | 'connectionClosed' | 'dns' | 'tls' | 'network' | 'throttled' | 'httpClient' | 'httpServer' | 'protocol'
	| 'invalidConfiguration' | 'conflict' | 'fileSystem' | 'invalidResponse' | 'unavailable' | 'policy' | 'unknown';

const categorizedConnectionErrorCodes = {
	AgentHostInvalidConfiguration: 'invalidConfiguration',
	AgentHostConflict: 'conflict',
	AgentHostFileSystem: 'fileSystem',
	AgentHostInvalidResponse: 'invalidResponse',
	AgentHostUnavailable: 'unavailable',
	AgentHostThrottled: 'throttled',
	MissionControlOwnerMismatch: 'conflict',
	MissionControlPolicyDisabled: 'policy',
} as const satisfies Record<string, ConnectionTelemetryErrorCategory>;

export type CategorizedConnectionErrorCode = keyof typeof categorizedConnectionErrorCodes;

/**
 * A failure whose structured `code` maps to a telemetry category. The code survives
 * diagnostics and IPC, unlike class names (minified) and messages (never reported).
 * Its category takes precedence over ones derived from protocol codes or HTTP statuses
 * elsewhere in the cause chain, so it can also refine a wrapping error's status.
 */
export class CategorizedConnectionError extends Error {
	constructor(readonly code: CategorizedConnectionErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
	}
}

export interface IConnectionTelemetryError {
	readonly errorCategory?: ConnectionTelemetryErrorCategory;
	readonly errorCode?: number;
	readonly statusCode?: number;
}

export type ConnectionTelemetryErrorClassification = {
	errorCategory?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Allowlisted failure category derived from structured codes, never error text.' };
	errorCode?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Known JSON-RPC or AHP error code; arbitrary server codes are omitted.' };
	statusCode?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Validated HTTP status from the failure or its bounded cause chain.' };
};

const knownProtocolCodes = [...Object.values(JsonRpcErrorCodes), ...Object.values(AhpErrorCodes)];
const knownProtocolCodeSet = new Set<unknown>(knownProtocolCodes);
const connectionTelemetryErrorCategories: Record<ConnectionTelemetryErrorCategory, true> = {
	authentication: true, authorization: true, notFound: true, offline: true, timeout: true, cancelled: true, connectionClosed: true, dns: true,
	tls: true, network: true, throttled: true, httpClient: true, httpServer: true, protocol: true,
	invalidConfiguration: true, conflict: true, fileSystem: true, invalidResponse: true, unavailable: true, policy: true, unknown: true,
};

function isConnectionTelemetryErrorCategory(value: unknown): value is ConnectionTelemetryErrorCategory {
	return typeof value === 'string' && Object.hasOwn(connectionTelemetryErrorCategories, value);
}

function isHttpStatus(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;
}

/** Keeps only allowlisted fields and values, for telemetry errors that may not have come from {@link getConnectionTelemetryError}. */
export function toConnectionTelemetryError(value: { readonly errorCategory?: unknown; readonly errorCode?: unknown; readonly statusCode?: unknown }): IConnectionTelemetryError {
	const { errorCategory, errorCode, statusCode } = value;
	return {
		...(isConnectionTelemetryErrorCategory(errorCategory) ? { errorCategory } : {}),
		...(typeof errorCode === 'number' && knownProtocolCodeSet.has(errorCode) ? { errorCode } : {}),
		...(isHttpStatus(statusCode) ? { statusCode } : {}),
	};
}

/** Reads structured metadata only; diagnostic messages, names, request IDs and details are never returned. */
export function getConnectionTelemetryError(error: IConnectionDiagnosticError | undefined): IConnectionTelemetryError {
	if (!error) {
		return {};
	}
	let errorCode: number | undefined;
	let statusCode: number | undefined;
	let sourceCategory: ConnectionTelemetryErrorCategory | undefined;
	let derivedCategory: ConnectionTelemetryErrorCategory | undefined;
	for (let current: IConnectionDiagnosticError | undefined = error, depth = 0; current && depth < 3; current = current.cause, depth++) {
		const code = knownProtocolCodes.find(code => String(code) === current?.code);
		const status = isHttpStatus(current.status) ? current.status : undefined;
		errorCode ??= code;
		statusCode ??= status;
		if (current.code !== undefined && Object.hasOwn(categorizedConnectionErrorCodes, current.code)) {
			sourceCategory ??= categorizedConnectionErrorCodes[current.code as CategorizedConnectionErrorCode];
			continue;
		}
		let category: ConnectionTelemetryErrorCategory | undefined;
		if (code === AhpErrorCodes.AuthRequired || status === 401) {
			category = 'authentication';
		} else if (code === AhpErrorCodes.PermissionDenied || status === 403) {
			category = 'authorization';
		} else if (code === AhpErrorCodes.NotFound || code === AhpErrorCodes.SessionNotFound || code === AhpErrorCodes.ProviderNotFound || status === 404) {
			category = 'notFound';
		} else if (current.name === 'Canceled' || current.name === 'AbortError') {
			category = 'cancelled';
		} else if (current.name === 'TimeoutError' || current.code === 'ETIMEDOUT' || current.code === 'UND_ERR_CONNECT_TIMEOUT' || status === 408 || status === 504) {
			category = 'timeout';
		} else if (current.code === '-32000') {
			category = 'connectionClosed';
		} else if (current.code === 'ENOTFOUND' || current.code === 'EAI_AGAIN') {
			category = 'dns';
		} else if (current.code === 'CERT_HAS_EXPIRED' || current.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || current.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || current.code === 'ERR_TLS_CERT_ALTNAME_INVALID'
			|| current.code === 'SELF_SIGNED_CERT_IN_CHAIN' || current.code === 'UNABLE_TO_GET_ISSUER_CERT' || current.code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' || current.code === 'CERT_UNTRUSTED') {
			category = 'tls';
		} else if (current.code === 'ECONNRESET' || current.code === 'ECONNREFUSED' || current.code === 'ENETUNREACH' || current.code === 'EHOSTUNREACH' || current.code === 'EPIPE' || current.code === 'UND_ERR_SOCKET') {
			category = 'network';
		} else if (status === 429) {
			category = 'throttled';
		} else if (status !== undefined && status >= 500 && status <= 599) {
			category = 'httpServer';
		} else if (status !== undefined && status >= 400 && status <= 499) {
			category = 'httpClient';
		}
		derivedCategory ??= category;
	}
	let errorCategory: ConnectionTelemetryErrorCategory = sourceCategory ?? derivedCategory ?? 'unknown';
	if (errorCategory === 'unknown' && (error.name === 'InitialAuthenticationError' || error.name === 'CloudSandboxAuthenticationRequiredError')) {
		errorCategory = 'authentication';
	} else if (errorCategory === 'unknown' && error.name === 'CloudSandboxNetworkError') {
		errorCategory = 'network';
	} else if (errorCategory === 'unknown' && errorCode !== undefined) {
		errorCategory = 'protocol';
	}
	return {
		errorCategory,
		...(errorCode === undefined ? {} : { errorCode }),
		...(statusCode === undefined ? {} : { statusCode }),
	};
}
