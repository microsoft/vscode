/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../platform/agentHost/common/agent.js';
import { AgentHostClientConnectionKind } from '../../../../platform/agentHost/common/agentHostTelemetry.js';
import { AgentHostSandboxKey, readSandboxPreferences, sandboxSettingIdToAgentHostKey } from '../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { SessionConfigKey } from '../../../../platform/agentHost/common/sessionConfigKeys.js';
import type { SessionConfigSchema } from '../../../../platform/agentHost/common/state/protocol/commands.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId, normalizeAgentSandboxEnabledValue } from '../../../../platform/sandbox/common/settings.js';

/** Snapshot the creating profile, never workspace values, policy projections or registered defaults. */
export function getInitialSandboxConfig(configuration: IConfigurationService, provider: string, connectionKind: AgentHostClientConnectionKind | undefined): Record<string, unknown> {
	if (provider !== COPILOT_CLI_AGENT_PROVIDER_ID) {
		return {};
	}
	const read = (id: string, machineSpecific: boolean): unknown => {
		const setting = configuration.inspect<unknown>(id);
		if (connectionKind === AgentHostClientConnectionKind.RemoteExtensionHost && setting.userRemoteValue !== undefined) {
			return setting.userRemoteValue;
		}
		if (machineSpecific && connectionKind !== AgentHostClientConnectionKind.Local) {
			return undefined;
		}
		return setting.userLocalValue !== undefined ? setting.userLocalValue : setting.applicationValue;
	};
	const config: Record<string, unknown> = {};
	const preferences: Record<string, unknown> = {};
	for (const [id, key] of Object.entries(sandboxSettingIdToAgentHostKey)) {
		const value = read(id, key.startsWith('fileSystem.') || key === AgentHostSandboxKey.AdvancedRuntime);
		if (value === undefined) {
			continue;
		}
		if (key === AgentHostSandboxKey.Enabled) {
			if (typeof value !== 'boolean' && value !== AgentSandboxEnabledValue.On && value !== AgentSandboxEnabledValue.Off) {
				throw new Error(localize('agentHost.invalidSandboxEnabled', "The configured sandbox enablement must be On or Off."));
			}
			config[SessionConfigKey.SandboxEnabled] = normalizeAgentSandboxEnabledValue(value);
		} else {
			preferences[key] = value;
		}
	}
	const envVars = read(AgentSandboxSettingId.AgentSandboxCredentialEnvVars, false);
	if (envVars !== undefined) {
		preferences[AgentHostSandboxKey.MaskedCredentials] = { envVars: envVars ?? {} };
	}
	if (Object.keys(preferences).length) {
		config[SessionConfigKey.SandboxPreferences] = preferences;
		readSandboxPreferences(config);
	}
	return config;
}

/** Never silently start a chat after dropping a requested containment rule. */
export function assertSandboxConfigSupported(schema: SessionConfigSchema, config: Readonly<Record<string, unknown>> | undefined): void {
	for (const key of [SessionConfigKey.SandboxEnabled, SessionConfigKey.SandboxPreferences]) {
		if (config?.[key] !== undefined && (!schema.properties[key] || schema.properties[key].readOnly)) {
			throw new Error(localize('agentHost.unsupportedSandboxPreferences', "This agent host can't apply your chat sandbox settings. Update the agent host before starting this chat."));
		}
	}
}
