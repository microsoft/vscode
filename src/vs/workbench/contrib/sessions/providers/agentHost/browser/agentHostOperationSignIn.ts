/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError } from '../../../../../../base/common/errors.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AuthRequiredReason } from '../../../../../../platform/agentHost/common/state/protocol/notifications.js';
import type { ProtectedResourceMetadata } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { AgentHostInteractiveAuthentication } from '../../../../chat/browser/agentSessions/agentHost/agentHostAuth.js';
import { authenticateWithConnectionCustomization, IRemoteAgentHostConnectionCustomizationService } from '../../../../chat/browser/remoteAgentHost/remoteAgentHostConnectionCustomization.js';

/**
 * Signs the user in to protected resources an agent host requires for an operation they started, such as repository
 * access to create a pull request, and hands the credentials to that host. The host only asks for such resources when
 * they are used, so the window does not forward them on its own unless the default sign-in already grants them.
 */
export class AgentHostOperationSignIn {
	private readonly _authentication: AgentHostInteractiveAuthentication;

	constructor(
		private readonly _remoteAddress: string | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@IRemoteAgentHostConnectionCustomizationService private readonly _connectionCustomizations: IRemoteAgentHostConnectionCustomizationService,
	) {
		this._authentication = instantiationService.createInstance(AgentHostInteractiveAuthentication);
	}

	async signIn(connection: IAgentConnection, resources: readonly ProtectedResourceMetadata[], isCurrent: () => boolean): Promise<void> {
		const customization = this._remoteAddress ? this._connectionCustomizations.get(this._remoteAddress) : undefined;
		for (const resource of resources) {
			const outcome = await this._authentication.request(resource, {
				logPrefix: '[AgentHost]',
				isCurrent,
				authenticate: request => authenticateWithConnectionCustomization(connection, request, customization, isCurrent, AuthRequiredReason.Required),
			});
			// Closing the sign-in dialog ends signing in: no dialog opens for the remaining resources, and the caller does not
			// take it for a sign-in. A sign-in that forwarded no new credential continues; the operation then tells whether the
			// host has what it needs.
			if (outcome === 'dismissed') {
				throw new CancellationError();
			}
		}
	}
}
