/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import type { ErrorInfo } from '../../common/state/sessionState.js';
import { httpStatusToChatFetchType, type IForwardedChatError, stripProxyErrorMarker, toChatErrorMeta, tryBuildChatErrorMeta } from '../shared/proxyChatError.js';
import { getCopilotRuntimeOpenSslErrorMessage } from './copilotRuntimeOpenSsl.js';
import { isModelSourceModelId } from './copilotModelSources.js';

/** Structured fields exposed by the Copilot CLI SDK's `session.error` event. */
export interface ICopilotSdkChatErrorFields {
	readonly errorType: string;
	readonly errorCode?: string;
	readonly message: string;
	readonly stack?: string;
	readonly statusCode?: number;
	readonly providerCallId?: string;
	readonly serviceRequestId?: string;
}

/**
 * Whether a `session.error` reports a failed hook. The runtime sends it as a
 * diagnostic next to the hook's failed `hook.end` and carries on with the turn,
 * so it does not end the work the way other session errors do.
 */
export function isCopilotSdkHookError(data: Pick<ICopilotSdkChatErrorFields, 'errorType'>): boolean {
	return data.errorType === 'hook';
}

function copilotSdkErrorTypeToFetchType(errorType: string, statusCode: number | undefined): string | undefined {
	switch (errorType) {
		case 'quota':
			return 'quotaExceeded';
		case 'rate_limit':
			return 'rateLimited';
		case 'context_limit':
			return 'length';
		case 'authentication':
		case 'authorization':
			return 'agent_unauthorized';
	}
	return statusCode !== undefined ? httpStatusToChatFetchType(statusCode) : undefined;
}

/** Converts a classifiable Copilot SDK error into rich chat error metadata. */
export function buildForwardedChatErrorFromCopilotSdkFields(data: ICopilotSdkChatErrorFields, modelId?: string): IForwardedChatError | undefined {
	const type = copilotSdkErrorTypeToFetchType(data.errorType, data.statusCode);
	if (!type) {
		return undefined;
	}
	if (type === 'agent_unauthorized' && (data.statusCode === 401 || data.statusCode === 403)
		&& modelId && isModelSourceModelId(modelId) && !data.serviceRequestId && !data.providerCallId) {
		return { fetchError: { type, modelSourceStatusCode: data.statusCode } };
	}
	const code = data.errorCode ?? (type === 'quotaExceeded' ? 'quota_exceeded' : undefined);
	const capiError = (code || data.message) ? { code, message: data.message } : undefined;
	return {
		fetchError: {
			type,
			reason: data.message,
			requestId: data.providerCallId ?? '',
			...(data.serviceRequestId !== undefined ? { serverRequestId: data.serviceRequestId } : {}),
			...(capiError && { capiError }),
		},
	};
}

/**
 * Type of the `session.warning` the runtime sends when a model call is blocked because the
 * model's context budget cannot hold the static system prompt and tool definitions.
 */
export const STATIC_CONTEXT_BLOCKED_WARNING_TYPE = 'compaction_static_context_blocked';

/**
 * The error for a root turn that ends without an answer after a static-context block.
 * Fusion can commit a blocked phase's empty result without a `session.error`, which
 * would otherwise look like a completed turn live and an interrupted one on restore.
 */
export function createStaticContextBlockedError(): ErrorInfo {
	return {
		errorType: 'query',
		message: localize('copilotStaticContextBlocked', "No response was returned because this model's context window cannot fit the system prompt and tool definitions. Turn off some MCP servers or tools, or choose a model with a larger context window."),
	};
}

/** Converts a Copilot SDK error into the provider-neutral protocol shape. */
export function buildChatErrorInfoFromCopilotSdkFields(data: ICopilotSdkChatErrorFields, modelId?: string): ErrorInfo {
	const openSslMessage = getCopilotRuntimeOpenSslErrorMessage(data.message);
	if (openSslMessage) {
		return { errorType: data.errorType, message: openSslMessage, stack: data.stack };
	}
	const forwarded = buildForwardedChatErrorFromCopilotSdkFields(data, modelId);
	const meta = forwarded ? toChatErrorMeta(forwarded) : tryBuildChatErrorMeta(data.message);
	return {
		errorType: data.errorType,
		message: stripProxyErrorMarker(data.message),
		stack: data.stack,
		...(meta ? { _meta: meta } : {}),
	};
}
