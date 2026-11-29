/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ConnectorStatus, CopilotSession } from '@microsoft/copilot-sdk';
import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { ILogService } from '../../../log/common/log.js';

/** One Connector-owned runtime MCP server. */
export interface ICopilotConnectorServer {
	/** Canonical Connector name, used for targeted reconciliation. */
	readonly connectorName: string;
	/** Catalog display name, falling back to {@link connectorName}. */
	readonly displayName: string;
}

/** The Connector-owned runtime servers of one SDK session and whether the account must authorize Connectors. */
export interface ICopilotConnectorServers {
	/** Keyed by runtime server ID, which is also the MCP server name. */
	readonly servers: ReadonlyMap<string, ICopilotConnectorServer>;
	/** The runtime reports that the session account lacks the Connector authorization scope. */
	readonly authorizationRequired: boolean;
}

/** Uses this SDK session's account handle; a failed attempt retains current state for publication and retry. */
export async function reconcileCopilotConnectors(
	session: CopilotSession,
	logService: ILogService,
	options: {
		readonly forceConnectorName?: string;
		readonly reconnect?: string;
		readonly canReconcile?: () => boolean;
		readonly preserveStoppedServers?: boolean;
		readonly canRestartUnconfiguredServer?: (serverName: string) => boolean;
		readonly token?: CancellationToken;
		readonly onReconcileRequested?: (rpc: Promise<unknown>) => void;
	} = {},
): Promise<{ readonly reconciled: boolean; readonly connectorServers?: ICopilotConnectorServers }> {
	const { forceConnectorName, reconnect, canReconcile = () => true, token = CancellationToken.None } = options;
	const connectorName = reconnect ?? forceConnectorName;
	let status: ConnectorStatus;
	let reconciled = false;
	try {
		const capabilities = await raceCancellationError(session.rpc.connectors.getCapabilities(), token);
		if (!canReconcile()) {
			return { reconciled };
		}
		if (capabilities.availability !== 'enabled') {
			logService.info(`[Copilot:${session.sessionId}] Connector MCP reconciliation unavailable: ${capabilities.availability}`);
			return { reconciled };
		}
		if (!capabilities.sessionAccountSelection) {
			logService.warn(`[Copilot:${session.sessionId}] Connector MCP reconciliation skipped because the runtime does not support session-owned Connector accounts`);
			return { reconciled };
		}
		if (forceConnectorName !== undefined && !capabilities.targetedReconcile) {
			logService.warn(`[Copilot:${session.sessionId}] Connector MCP reconciliation skipped because the runtime does not support targeted reconciliation`);
			return { reconciled };
		}
		const account = await raceCancellationError(session.rpc.connectors.getAccount(), token);
		if (!canReconcile()) {
			return { reconciled };
		}
		if (!account) {
			logService.warn(`[Copilot:${session.sessionId}] Connector MCP reconciliation skipped because the session account could not be resolved`);
			return { reconciled };
		}
		if (options.preserveStoppedServers) {
			const current = await raceCancellationError(session.rpc.connectors.getStatus(), token);
			if (!canReconcile()) {
				return { reconciled };
			}
			if (current.runtimeServers.some(server =>
				(connectorName === undefined || server.connectorName === connectorName)
				&& (server.status === 'stopped' || server.status === 'disabled'
					|| (server.status === 'not_configured' && !options.canRestartUnconfiguredServer?.(server.runtimeServerId)))
			)) {
				logService.info(`[Copilot:${session.sessionId}] Deferring Connector MCP reconciliation to preserve stopped or disabled servers`);
				return { reconciled, connectorServers: copilotConnectorServers(current) };
			}
		}
		if (reconnect !== undefined) {
			const request = session.rpc.connectors.reconnect({ accountId: account.accountId, connectorName: reconnect });
			options.onReconcileRequested?.(request);
			let result = await raceCancellationError(request, token);
			if (result.kind === 'pending' && canReconcile() && capabilities.consentContinuation) {
				const continuation = session.rpc.connectors.continueConnection({
					continuationId: result.continuationId,
					maxAttempts: Math.min(5, capabilities.maxPollAttempts),
					pollIntervalMs: Math.min(1_000, capabilities.maxPollIntervalMs),
					deadlineMs: Math.min(10_000, capabilities.maxDeadlineMs),
				});
				options.onReconcileRequested?.(continuation);
				result = await raceCancellationError(continuation, token);
			}
			if (result.kind !== 'connected') {
				logService.info(`[Copilot:${session.sessionId}] Silent Connector reconnect did not complete: ${result.kind}`);
				return { reconciled };
			}
			return { reconciled: true, connectorServers: copilotConnectorServers(result.status) };
		}
		const reconcile = session.rpc.connectors.reconcile({
			accountId: account.accountId,
			refreshCatalog: true,
			...(forceConnectorName !== undefined ? { forceConnectorName } : {}),
		});
		options.onReconcileRequested?.(reconcile);
		status = await raceCancellationError(reconcile, token);
		reconciled = true;
		logService.info(`[Copilot:${session.sessionId}] Reconciled ${status.runtimeServers.length} connector MCP server(s) through the Copilot runtime`);
	} catch (error) {
		if (isCancellationError(error) && token.isCancellationRequested) {
			throw error;
		}
		logService.warn(`[Copilot:${session.sessionId}] Connector MCP reconciliation failed; using the current Connector state when available: ${getErrorMessage(error)}`);
		if (!canReconcile()) {
			return { reconciled };
		}
		try {
			status = await raceCancellationError(session.rpc.connectors.getStatus(), token);
		} catch (statusError) {
			if (isCancellationError(statusError) && token.isCancellationRequested) {
				throw statusError;
			}
			logService.warn(`[Copilot:${session.sessionId}] Unable to read the current Connector state after reconciliation failed: ${getErrorMessage(statusError)}`);
			return { reconciled };
		}
	}
	return {
		reconciled,
		connectorServers: copilotConnectorServers(status),
	};
}

/** Reads the Connector-owned runtime servers from the runtime's authoritative Connector state. */
export function copilotConnectorServers(status: ConnectorStatus): ICopilotConnectorServers {
	const names = new Map(status.catalog?.connectors.map(connector => [connector.name, connector.displayName.trim() || connector.name]));
	return {
		servers: new Map(status.runtimeServers.map(server => [server.runtimeServerId, {
			connectorName: server.connectorName,
			displayName: names.get(server.connectorName) ?? server.connectorName,
		}])),
		authorizationRequired: status.authorizationRequirement !== undefined,
	};
}
