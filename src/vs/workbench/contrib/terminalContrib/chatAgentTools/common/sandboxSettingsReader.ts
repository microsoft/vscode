/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { AgentNetworkDomainSettingId } from '../../../../../platform/networkFilter/common/settings.js';
import { AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';

/** Setting IDs that affect the engine's sandbox configuration. */
export const SANDBOX_SETTING_KEYS: readonly string[] = [
	AgentSandboxSettingId.AgentSandboxEnabled,
	AgentSandboxSettingId.AgentSandboxAllowNetwork,
	AgentSandboxSettingId.AgentSandboxAllowLocalNetwork,
	AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands,
	AgentSandboxSettingId.AgentSandboxMcpServers,
	AgentSandboxSettingId.AgentSandboxLspServers,
	AgentSandboxSettingId.AgentSandboxAuthenticateGit,
	AgentSandboxSettingId.AgentSandboxAuthenticateGh,
	AgentSandboxSettingId.AgentSandboxCredentialEnvVars,
	AgentSandboxSettingId.AgentSandboxAllowDevToolAccess,
	AgentSandboxSettingId.AgentSandboxUserConfiguredPaths,
	AgentSandboxSettingId.AgentSandboxLinuxFileSystem,
	AgentSandboxSettingId.AgentSandboxMacFileSystem,
	AgentSandboxSettingId.AgentSandboxAdvancedRuntime,
	AgentNetworkDomainSettingId.AllowedNetworkDomains,
	AgentNetworkDomainSettingId.DeniedNetworkDomains,
];

/**
 * Reads a single sandbox-related setting from `IConfigurationService`.
 * Legacy boolean sandbox enabled values are normalized to the agent-host
 * `'on' | 'off'` enum.
 */
export function readSandboxSetting<T>(configurationService: IConfigurationService, _logService: ILogService, settingId: string): T | undefined {
	return normalizeSandboxSettingValue<T>(settingId, configurationService.inspect<T>(settingId).value);
}

/**
 * Coerce values into the canonical shape the agent-host schema expects.
 * Today the non-trivial cases are the boolean sandbox enabled settings,
 * which are forwarded as the `'on' | 'off'` enum for
 * agent-host compatibility.
 */
function normalizeSandboxSettingValue<T>(settingId: string, value: T | undefined): T | undefined {
	if (settingId === AgentSandboxSettingId.AgentSandboxEnabled) {
		if (value === true) {
			return 'on' as unknown as T;
		}
		if (value === false) {
			return 'off' as unknown as T;
		}
	}
	return value;
}
