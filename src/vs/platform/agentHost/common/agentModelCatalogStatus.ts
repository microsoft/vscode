/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ErrorInfo, RootState } from './state/protocol/state.js';

const AGENT_MODEL_CATALOG_STATUS_KEY_PREFIX = 'vscode.agentModelCatalog.status.';
const AGENT_MODEL_CATALOG_ERROR_KEY_PREFIX = 'vscode.agentModelCatalog.error.';

export type AgentModelCatalogStatus = 'pending' | 'ready' | 'error';

export function agentModelCatalogStatusKey(agent: string): string {
	return `${AGENT_MODEL_CATALOG_STATUS_KEY_PREFIX}${agent}`;
}

/**
 * Key of the {@link ErrorInfo} that explains an `error` status, when the agent
 * can tell the user what to do. A separate key, so clients that only read the
 * status keep working. Hosts clear it with `null`, which, unlike `undefined`,
 * survives JSON.
 */
export function agentModelCatalogErrorKey(agent: string): string {
	return `${AGENT_MODEL_CATALOG_ERROR_KEY_PREFIX}${agent}`;
}

export function readAgentModelCatalogStatus(rootState: RootState | Error | undefined, agent: string): AgentModelCatalogStatus | undefined {
	if (!rootState || rootState instanceof Error) {
		return undefined;
	}
	const value = rootState.config?.values?.[agentModelCatalogStatusKey(agent)];
	return value === 'pending' || value === 'ready' || value === 'error' ? value : undefined;
}

/** The error the host published with an `error` catalog status, if it has a message to show. */
export function readAgentModelCatalogError(rootState: RootState | Error | undefined, agent: string): ErrorInfo | undefined {
	if (!rootState || rootState instanceof Error || readAgentModelCatalogStatus(rootState, agent) !== 'error') {
		return undefined;
	}
	const value = rootState.config?.values?.[agentModelCatalogErrorKey(agent)];
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const error: Partial<ErrorInfo> = value;
	return typeof error.errorType === 'string' && typeof error.message === 'string' && error.message.length > 0
		? { errorType: error.errorType, message: error.message }
		: undefined;
}
