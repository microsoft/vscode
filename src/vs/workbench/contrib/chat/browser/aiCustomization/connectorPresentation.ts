/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICustomizationMarketplaceResource } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { INotificationService, IPromptChoice, Severity } from '../../../../../platform/notification/common/notification.js';
import { ICustomizationMarketplaceInstallService } from '../../common/customizationMarketplaceInstallService.js';
import { CopilotConnectorConnectionStatus, CopilotConnectorsError, ICopilotConnector } from './copilotConnectorsService.js';

type ConnectorPrimaryAction = 'connect' | 'disconnect' | 'reconnect' | 'refresh';
export type ConnectorRowAction = 'check' | 'connect' | 'sign_in' | 'reconnect' | 'review' | 'retry' | 'more';
type ConnectorRowStatusIcon = 'connected' | 'attention' | 'pending' | 'error' | 'info';

interface IConnectorRowPresentation {
	readonly statusLabel: string;
	readonly statusIcon?: ConnectorRowStatusIcon;
	readonly action?: ConnectorRowAction;
	readonly actionLabel?: string;
}

interface IConnectorRetry {
	readonly run: () => void;
	readonly token: CancellationToken;
	readonly marketplace?: {
		readonly service: ICustomizationMarketplaceInstallService;
		readonly resource: ICustomizationMarketplaceResource;
		readonly kind: 'available' | 'missing';
	};
}

export function notifyConnectorError(notifications: INotificationService, error: unknown, message: string, retry?: IConnectorRetry): void {
	if (!(error instanceof CopilotConnectorsError) || !error.recovery) {
		notifications.error(message);
		return;
	}
	const recovery = error.recovery;
	if (recovery.context.isCancellationRequested || retry?.token.isCancellationRequested) {
		return;
	}
	const choices: IPromptChoice[] = [];
	if (recovery.kind === 'sso') {
		const run = async (action: () => Promise<void | boolean>, failure: string) => {
			try {
				if (await action() === false) {
					notifications.error(failure);
				}
			} catch (error) {
				if (!isCancellationError(error)) {
					notifications.error(error instanceof CopilotConnectorsError ? error.message : failure);
				}
			}
		};
		const authorize = recovery.authorize;
		if (authorize) {
			choices.push({
				label: localize('connectors.authorizeSso', "Authorize SSO"),
				run: () => run(authorize, localize('connectors.openSsoFailed', "Could not open the GitHub single sign-on page.")),
			});
		}
		choices.push({
			label: localize('connectors.signInAgain', "Sign In to GitHub Again"),
			run: () => run(recovery.signIn, localize('connectors.signInFailed', "Could not sign in to GitHub.")),
		});
	} else if (retry) {
		choices.push({ label: localize('connectors.retry', "Retry"), run: retry.run });
	} else {
		notifications.error(message);
		return;
	}
	const handle = notifications.prompt(Severity.Error, recovery.kind === 'sso' ? error.message : message, choices);
	const lifetime = new DisposableStore();
	const close = () => {
		lifetime.dispose();
		handle.close();
	};
	lifetime.add(recovery.context.onCancellationRequested(close));
	if (recovery.kind === 'retry' && retry) {
		lifetime.add(retry.token.onCancellationRequested(close));
		lifetime.add(recovery.onDidRetry(close));
		if (retry.marketplace) {
			const { service, resource, kind } = retry.marketplace;
			lifetime.add(service.onDidChange(() => {
				const state = service.getInstallState(resource);
				if (state.kind !== kind || (state.kind === 'missing' && state.repairUnavailableMessage)) {
					close();
				}
			}));
		}
	}
	lifetime.add(handle.onDidClose(() => lifetime.dispose()));
}

export function getConnectorStatusLabel(connectionStatus: CopilotConnectorConnectionStatus): string {
	switch (connectionStatus) {
		case 'unknown':
			return localize('connectors.status.unknown', "Connection status not checked");
		case 'connected':
			return localize('connectors.status.connected', "Connected");
		case 'pending':
			return localize('connectors.status.pending', "Connection pending");
		case 'error':
			return localize('connectors.status.error', "Needs attention");
		case 'not_connected':
			return localize('connectors.status.notConnected', "Not connected");
	}
}

export function getConnectorActionLabel(action: ConnectorPrimaryAction): string {
	switch (action) {
		case 'connect':
			return localize('connectors.action.connect', "Connect");
		case 'refresh':
			return localize('connectors.action.refresh', "Refresh");
		case 'disconnect':
			return localize('connectors.action.disconnect', "Disconnect");
		case 'reconnect':
			return localize('connectors.action.reconnect', "Reconnect");
	}
}

/** Whether an action repairs a Connector by connecting it again, which also completes sign-in, review and retry. */
export function isConnectorConnectAction(action: ConnectorRowAction | ConnectorPrimaryAction | undefined): action is 'connect' | 'sign_in' | 'reconnect' | 'review' | 'retry' {
	switch (action) {
		case 'connect':
		case 'sign_in':
		case 'reconnect':
		case 'review':
		case 'retry':
			return true;
		default:
			return false;
	}
}

export function getConnectorRowPresentation(connector: ICopilotConnector): IConnectorRowPresentation {
	if (connector.connectionStatus === 'unknown') {
		return {
			statusLabel: getConnectorStatusLabel('unknown'),
			statusIcon: 'info',
			action: 'check',
			actionLabel: localize('connectors.action.check', "Check Connection"),
		};
	}
	switch (connector.connectionStatusDetail) {
		case 'sign_in_required':
			return {
				statusLabel: localize('connectors.status.signInRequired', "Sign in required"),
				statusIcon: 'attention',
				action: 'sign_in',
				actionLabel: localize('connectors.action.signIn', "Sign in"),
			};
		case 'reconnect_required':
			return {
				statusLabel: localize('connectors.status.reconnectRequired', "Reconnect required"),
				statusIcon: 'attention',
				action: 'reconnect',
				actionLabel: localize('connectors.action.reconnect', "Reconnect"),
			};
		case 'review_required':
			return {
				statusLabel: localize('connectors.status.reviewRequired', "Review required"),
				statusIcon: 'attention',
				action: 'review',
				actionLabel: localize('connectors.action.review', "Review"),
			};
		case 'retryable_error':
			return {
				statusLabel: localize('connectors.status.retryableError', "Connection failed"),
				statusIcon: 'error',
				action: 'retry',
				actionLabel: localize('connectors.action.tryAgain', "Try Again"),
			};
		case 'unavailable':
			return {
				statusLabel: localize('connectors.status.unavailable', "Currently unavailable"),
				statusIcon: 'info',
			};
	}

	switch (connector.connectionStatus) {
		case 'connected':
			return {
				statusLabel: getConnectorStatusLabel(connector.connectionStatus),
				statusIcon: 'connected',
				action: 'more',
			};
		case 'pending':
			return {
				statusLabel: getConnectorStatusLabel(connector.connectionStatus),
				statusIcon: 'pending',
				action: 'retry',
				actionLabel: localize('connectors.action.tryAgain', "Try Again"),
			};
		case 'error':
			return {
				statusLabel: getConnectorStatusLabel(connector.connectionStatus),
				statusIcon: 'error',
				action: 'reconnect',
				actionLabel: getConnectorActionLabel('reconnect'),
			};
		case 'not_connected':
			return {
				statusLabel: getConnectorStatusLabel(connector.connectionStatus),
				action: 'connect',
				actionLabel: getConnectorActionLabel('connect'),
			};
	}
}
