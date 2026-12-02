/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostClientConnectionKind } from '../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AgentNetworkDomainSettingId } from '../../../../../platform/networkFilter/common/settings.js';
import { AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import { getInitialSandboxConfig } from '../../common/agentHostSandboxPreferences.js';

suite('Initial chat sandbox preferences', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('snapshots only personal choices, preserves empty lists, and never forwards local paths to another machine', () => {
		const paths = { deniedPaths: ['/private'] };
		const settings = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				const value = super.inspect<T>(key);
				return key === AgentSandboxSettingId.AgentSandboxAllowNetwork ? {
					...value, policyValue: value.value, workspaceValue: value.value, defaultValue: value.value,
					userValue: undefined, userLocalValue: undefined,
				} : value;
			}
		}({
			[AgentSandboxSettingId.AgentSandboxEnabled]: false,
			[AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: false,
			[AgentSandboxSettingId.AgentSandboxAllowNetwork]: true,
			[AgentSandboxSettingId.AgentSandboxUserConfiguredPaths]: paths,
			[AgentNetworkDomainSettingId.AllowedNetworkDomains]: [],
		});
		const portable = { allowLocalNetwork: false, allowedNetworkDomains: [] };
		assert.deepStrictEqual([AgentHostClientConnectionKind.Local, AgentHostClientConnectionKind.SSH].map(kind => getInitialSandboxConfig(settings, 'copilotcli', kind)), [
			{ sandboxEnabled: 'off', sandboxPreferences: { ...portable, 'fileSystem.userConfiguredPaths': paths } },
			{ sandboxEnabled: 'off', sandboxPreferences: portable },
		]);
	});
});
