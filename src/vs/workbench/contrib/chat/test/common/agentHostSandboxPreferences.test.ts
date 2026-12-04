/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostClientConnectionKind } from '../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { applySandboxSettingsUpdate, sandboxPreferencesProperty } from '../../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AgentNetworkDomainSettingId } from '../../../../../platform/networkFilter/common/settings.js';
import { AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestUserDataProfileService } from '../../../../test/common/workbenchTestServices.js';
import { AgentHostSandboxSettingsSource, captureSandboxPreferences, getInitialSandboxConfig, getSandboxSettingsUpdate, withSupportedSandboxConfig } from '../../common/agentHostSandboxPreferences.js';

suite('Initial chat sandbox preferences', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('concurrent windows agree on an opaque source for the same Settings file but not for different files in shared storage', async () => {
		const shared = store.add(new InMemoryStorageService());
		class WindowStorage extends InMemoryStorageService {
			override compareAndSwapApplicationSharedValue(key: string, expected: string | undefined, value: string) {
				return shared.compareAndSwapApplicationSharedValue(key, expected, value);
			}
		}
		const a = new AgentHostSandboxSettingsSource(store.add(new WindowStorage()), new TestUserDataProfileService());
		const b = new AgentHostSandboxSettingsSource(store.add(new WindowStorage()), new TestUserDataProfileService());
		const [first, second, other] = await Promise.all([a.resolve(a.resource, undefined), b.resolve(b.resource, undefined), b.resolve(URI.file('/different/settings.json'), undefined)]);
		assert.deepStrictEqual([first === second, first === other, isUUID(first), isUUID(other)], [true, false, true, true]);
	});

	test('snapshots only personal choices, preserves empty lists, and never forwards local paths to another machine', async () => {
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
		const source = new AgentHostSandboxSettingsSource(store.add(new InMemoryStorageService()), new TestUserDataProfileService());
		const configs = await Promise.all([AgentHostClientConnectionKind.Local, AgentHostClientConnectionKind.SSH].map(async kind => {
			const config = getInitialSandboxConfig(settings, 'copilotcli', kind);
			const preferences = await captureSandboxPreferences(config, source, kind)!();
			return [config.sandboxEnabled, preferences.userSettings?.map(layer => layer.rules)];
		}));
		assert.deepStrictEqual(configs, [
			['off', [{ ...portable, 'fileSystem.userConfiguredPaths': paths }]],
			['off', [portable]],
		]);
	});

	test('an older host receives only the sandbox values it supports', () => {
		const config = { sandboxEnabled: 'on', sandboxPreferences: { allowLocalNetwork: false } };
		const enabled = { type: 'string' as const, title: 'Sandbox', sessionMutable: true };
		assert.deepStrictEqual([
			withSupportedSandboxConfig({ type: 'object', properties: { sandboxEnabled: enabled, sandboxPreferences: sandboxPreferencesProperty.protocol } }, config),
			withSupportedSandboxConfig({ type: 'object', properties: { sandboxEnabled: enabled } }, config),
			withSupportedSandboxConfig({ type: 'object', properties: {} }, config),
		], [config, { sandboxEnabled: 'on' }, {}]);
	});

	test('a chat without its own sandbox rules never takes a profile\'s', async () => {
		const source = new AgentHostSandboxSettingsSource(store.add(new InMemoryStorageService()), new TestUserDataProfileService());
		const settings = new TestConfigurationService({ [AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: true });
		const update = (current: Record<string, unknown>) => getSandboxSettingsUpdate(settings, source, AgentHostClientConnectionKind.Local, current);
		assert.deepStrictEqual([
			await update({ sandboxEnabled: 'default' }),
			(await update({ sandboxEnabled: 'default', sandboxPreferences: {} }))?.sandboxPreferences !== undefined,
		], [undefined, true]);
	});

	test('a live edit updates just that rule; resuming after a reset removes only the submitting profile contribution', async () => {
		const source = new AgentHostSandboxSettingsSource(store.add(new InMemoryStorageService()), new TestUserDataProfileService());
		const sourceId = await source.resolve(source.resource, AgentHostClientConnectionKind.Local);
		const localNetwork = AgentSandboxSettingId.AgentSandboxAllowLocalNetwork;
		const settings = new TestConfigurationService({ [localNetwork]: false, [AgentSandboxSettingId.AgentSandboxEnabled]: 'off', [AgentNetworkDomainSettingId.AllowedNetworkDomains]: [] });
		const saved = { sandboxEnabled: 'on', sandboxPreferences: { allowLocalNetwork: true, userSettings: [{ source: 'b:local', rules: { allowDevToolAccess: false } }] } };
		const apply = async (current: Record<string, unknown>, id?: string) => {
			const update = await getSandboxSettingsUpdate(settings, source, AgentHostClientConnectionKind.Local, current, id);
			return update && { ...current, sandboxPreferences: applySandboxSettingsUpdate(update, current) };
		};
		const edited = (await apply(saved, localNetwork))!;
		await settings.setUserConfiguration(localNetwork, undefined);
		const resumed = (await apply(edited))!;
		assert.deepStrictEqual([edited, resumed, await apply(resumed), await apply(saved, AgentSandboxSettingId.AgentSandboxEnabled)], [
			{ ...saved, sandboxPreferences: { ...saved.sandboxPreferences, userSettings: [...saved.sandboxPreferences.userSettings, { source: sourceId, rules: { allowLocalNetwork: false } }] } },
			{ ...saved, sandboxPreferences: { ...saved.sandboxPreferences, userSettings: [...saved.sandboxPreferences.userSettings, { source: sourceId, rules: { allowedNetworkDomains: [] } }] } },
			undefined, undefined,
		]);
	});
});
