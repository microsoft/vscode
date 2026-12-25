/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { observableFromPromise } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { AGENT_HOST_AUTOMATIONS_ENABLED_CONFIG_KEY, AGENT_HOST_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_CONFIG_KEY, automationBackgroundConfigurationProperties } from '../../../../../platform/agentHost/common/automationConfig.js';
import { AgentHostConfigurationSyncScope, ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as WorkbenchExtensions, IWorkbenchContributionsRegistry } from '../../../../common/contributions.js';
import { IAutomationRunner } from '../../../chat/common/automations/automationRunner.js';
import { IAutomationService } from '../../../chat/common/automations/automationService.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING, CHAT_CLOUD_AUTOMATIONS_CORE_HISTORY_SETTING, CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, CHAT_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_SETTING } from '../../../chat/common/automations/automationsEnabled.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../common/sessionConfig.js';
import { AutomationRunner } from './automationRunner.js';
import { ProviderAutomationService } from './providerAutomationService.js';

const initialProvidersSettled = observableFromPromise(
	Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).whenRestored.then(() => true)
).map(result => result.value === true);

registerSingleton(IAutomationService, new SyncDescriptor(ProviderAutomationService, [initialProvidersSettled], true));
registerSingleton(IAutomationRunner, AutomationRunner, InstantiationType.Delayed);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfigurations([{
	id: 'chat',
	properties: {
		...automationBackgroundConfigurationProperties,
		[CHAT_CLOUD_AUTOMATIONS_CORE_HISTORY_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.MACHINE,
			description: localize('chat.automations.cloud.useCoreHistory', "In Insiders, use Velocity to open confirmed GitHub automation runs from Automations History. Other Cloud chats keep their existing provider."),
			tags: ['experimental'],
			experiment: { mode: 'auto' },
		},
		[CHAT_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.MACHINE,
			description: localize('chat.automations.githubEnvironments.enabled', "Enables managing automations on computers shared through GitHub Environments when the host advertises compatible Automation support. On a computer that shares its Agent Host, this setting also controls whether clients connected through GitHub Environments may manage automations there. Requires Automations to be enabled. This setting does not grant execution credentials or stop schedules already running on the host when disabled."),
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			agentHost: { key: AGENT_HOST_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_CONFIG_KEY, scope: AgentHostConfigurationSyncScope.Local },
		},
		[CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.MACHINE,
			description: localize('chat.automations.cloud.enabled', "Enables managing Only me and Repository cloud automations in known GitHub repositories that support automation management. Disabling this setting does not stop schedules already running on GitHub."),
			tags: ['preview'],
			experiment: { mode: 'auto' },
		},
		[CHAT_AUTOMATIONS_ENABLED_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.MACHINE,
			description: localize('chat.automations.enabled', "Enables scheduling agent sessions to run on a cadence. When disabled, automation tools and the Agents window's Automations entry points are hidden, and scheduled local automations are not dispatched."),
			experiment: { mode: 'auto' },
			agentHost: { key: AGENT_HOST_AUTOMATIONS_ENABLED_CONFIG_KEY },
		},
	},
}, {
	id: 'sessions',
	properties: {
		[SESSIONS_SEND_LATER_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			description: localize('sessions.sendLater.enabled', "Schedule requests to be sent later using chat automation tools or the Agents window's chat input. Requires Automations and a supported local agent host. Disabling this setting does not cancel scheduled requests; manage them in Automations."),
			experiment: { mode: 'auto' },
		},
	},
}]);
