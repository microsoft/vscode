/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { AGENT_FIRST_ENABLED_SETTING, agentsModeEnabledConfiguration, registerEnabledConfiguration, supportsAgentsMode } from '../../common/agentsModeEnablement.js';

suite('Agents mode enablement', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('is only supported in local editor windows with a backup path, outside Stable, whatever the Agents mode setting', () => {
		const insider = { quality: 'insider' };
		const local = { remoteAuthority: undefined, isExtensionDevelopment: false, isSessionsWindow: false };

		assert.deepStrictEqual({
			insider: supportsAgentsMode(insider, local, true),
			dev: supportsAgentsMode({ quality: undefined }, local, true),
			stable: supportsAgentsMode({ quality: 'stable' }, local, true),
			noBackup: supportsAgentsMode(insider, local, false),
			remote: supportsAgentsMode(insider, { ...local, remoteAuthority: 'ssh-remote+host' }, true),
			extensionDevelopment: supportsAgentsMode(insider, { ...local, isExtensionDevelopment: true }, true),
			agentsWindow: supportsAgentsMode(insider, { ...local, isSessionsWindow: true }, true),
		}, { insider: true, dev: true, stable: false, noBackup: false, remote: false, extensionDevelopment: false, agentsWindow: false });
	});

	test('the setting is not registered in Stable, and is registered in Insiders and dev builds', () => {
		const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const wasRegistered = configurationRegistry.getConfigurationProperties()[AGENT_FIRST_ENABLED_SETTING] !== undefined;
		const registered = (quality: string | undefined) => {
			configurationRegistry.deregisterConfigurations([agentsModeEnabledConfiguration]);
			registerEnabledConfiguration(configurationRegistry, quality);
			return configurationRegistry.getConfigurationProperties()[AGENT_FIRST_ENABLED_SETTING] !== undefined;
		};
		try {
			assert.deepStrictEqual({ stable: registered('stable'), insider: registered('insider'), dev: registered(undefined) }, { stable: false, insider: true, dev: true });
		} finally {
			configurationRegistry.deregisterConfigurations([agentsModeEnabledConfiguration]);
			if (wasRegistered) {
				configurationRegistry.registerConfiguration(agentsModeEnabledConfiguration);
			}
		}
	});
});
