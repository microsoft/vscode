/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2 } from '../../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AGENT_HOST_ENABLED_CONTEXT_KEY } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { AgentHostByokDirectEndpointsSettingId } from '../../../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { getWorkbenchContribution } from '../../../../../common/contributions.js';
import { ChatEntitlementContextKeys } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { ModelGatewaysSettingId } from '../../../common/modelGateway.js';
import { CHAT_CATEGORY } from '../../actions/chatActions.js';
import { AgentHostModelSourceRegistrar } from './agentHostModelSourceRegistrar.js';

const enabled = ContextKeyExpr.and(ChatContextKeys.enabled, ChatEntitlementContextKeys.clientByokEnabled, AGENT_HOST_ENABLED_CONTEXT_KEY, ContextKeyExpr.has(`config.${AgentHostByokDirectEndpointsSettingId}`));

registerAction2(class ManageModelGateways extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.manageModelGateways',
			title: localize2('manageModelGateways', "Manage Model Gateways..."),
			category: CHAT_CATEGORY,
			precondition: enabled,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		if (!accessor.get(IContextKeyService).contextMatchesRules(enabled)) {
			return;
		}
		const registrar = getWorkbenchContribution<AgentHostModelSourceRegistrar>(AgentHostModelSourceRegistrar.ID);
		const gateways = registrar.getGateways();
		if (!gateways.length) {
			if (accessor.get(IConfigurationService).inspect(ModelGatewaysSettingId).policyValue !== undefined) {
				throw new Error(localize('gateway.managedEmpty', "Your organization has not made any model gateways available."));
			}
			await accessor.get(IPreferencesService).openUserSettings({ jsonEditor: true, revealSetting: { key: ModelGatewaysSettingId, edit: true } });
			return;
		}
		const quickInput = accessor.get(IQuickInputService);
		const dialogs = accessor.get(IDialogService);
		const remoteAuthority = accessor.get(IWorkbenchEnvironmentService).remoteAuthority;
		const items = accessor.get(IAgentHostConnectionsService).connections.flatMap(({ connection, name, isAmbient, address }) => {
			const kind = connection?.clientConnectionKind;
			if (!connection || !kind || kind === AgentHostClientConnectionKind.Unknown || kind === AgentHostClientConnectionKind.DirectWebSocket
				|| ((kind === AgentHostClientConnectionKind.MissionControl || kind === AgentHostClientConnectionKind.WebPubSub) && !connection.canSendModelSourceCredentials?.())) {
				return [];
			}
			const host = (isAmbient ? remoteAuthority : address) ?? name;
			return gateways.flatMap(gateway => {
				const connected = registrar.isGatewayConnected(connection, gateway.name);
				const item = { connection, host, gateway, description: host, detail: gateway.endpoint.baseUrl };
				const signIn = { ...item, disconnect: false, label: connected ? localize('gateway.reconnect', "Sign In Again to {0}", gateway.name) : localize('gateway.connect', "Sign In to {0}", gateway.name) };
				return connected ? [signIn, { ...item, disconnect: true, label: localize('gateway.disconnect', "Disconnect {0}", gateway.name) }] : [signIn];
			});
		});
		if (!items.length) {
			throw new Error(localize('gateway.noHosts', "Connect to a supported agent host first."));
		}
		const choice = await quickInput.pick(items, { placeHolder: localize('gateway.pick', "Choose a model gateway and agent host"), matchOnDescription: true });
		if (!choice) {
			return;
		}
		const { connection, gateway, host } = choice;
		if (choice.disconnect) {
			registrar.disconnectGateway(connection, gateway.name);
			return;
		}
		const { confirmed } = await dialogs.confirm({
			type: 'warning',
			message: localize('gateway.confirm', "Share access to {0} with {1}?", gateway.name, host),
			detail: localize('gateway.details', "VS Code will send a renewable access token to this agent host. Its connected clients can use the models. Continue only if you trust the host and endpoint.\n\nEndpoint: {0}\nModels: {1}\nAuthentication provider: {2}\nAuthorization server: {3}\nClient: {4}\nScopes: {5}", gateway.endpoint.baseUrl, gateway.definition ? localize('gateway.configured', "Configured list") : localize('gateway.discover', "Fetch from this gateway using your account"), gateway.providerId, gateway.authorizationServer, gateway.clientId, gateway.scopes.join(', ')),
			primaryButton: localize('gateway.signIn', "Sign In"),
		});
		if (confirmed) {
			await registrar.connectGateway(connection, gateway);
		}
	}
});
