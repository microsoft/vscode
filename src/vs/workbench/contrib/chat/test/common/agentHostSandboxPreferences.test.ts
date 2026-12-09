/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostClientConnectionKind } from '../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { applySandboxSettingsUpdate, sandboxConfigSchema, sandboxPreferencesProperty } from '../../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AgentNetworkDomainSettingId } from '../../../../../platform/networkFilter/common/settings.js';
import { AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestUserDataProfileService } from '../../../../test/common/workbenchTestServices.js';
import { AgentHostSandboxSettingsSource, captureSandboxPreferences, getAutomationSandboxUpdate, getInitialSandboxConfig, getSandboxSettingsUpdate, SANDBOX_POLICY_REFRESH, withSupportedSandboxConfig } from '../../common/agentHostSandboxPreferences.js';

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

	test('captures explicit values and defaults that differ from the host baseline, preserves empty lists, and gives another machine only path denials', async () => {
		const paths = { deniedPaths: ['/private'], readwritePaths: ['/work'] };
		const linux = { allowWrite: ['/tmp/build'], denyRead: ['/etc/shadow'], denyWrite: [] };
		const settings = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				const value = super.inspect<T>(key);
				// An experiment turned the default on; network access is set only by policy.
				return key === AgentSandboxSettingId.AgentSandboxEnabled ? { ...value, defaultValue: 'on' as T }
					: key === AgentSandboxSettingId.AgentSandboxAllowNetwork ? { ...value, policyValue: true as T, workspaceValue: false as T, userValue: undefined, userLocalValue: undefined }
						: value;
			}
		}({
			[AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: false,
			[AgentSandboxSettingId.AgentSandboxUserConfiguredPaths]: paths,
			[AgentSandboxSettingId.AgentSandboxLinuxFileSystem]: linux,
			[AgentNetworkDomainSettingId.AllowedNetworkDomains]: [],
		});
		const source = new AgentHostSandboxSettingsSource(store.add(new InMemoryStorageService()), new TestUserDataProfileService());
		const capture = async (kind: AgentHostClientConnectionKind, rootValues?: Record<string, unknown>) => {
			const config = getInitialSandboxConfig(settings, 'copilotcli', kind, rootValues && { values: rootValues });
			const preferences = await captureSandboxPreferences(config, source, kind)!();
			return [config.sandboxEnabled, preferences.userSettings?.map(layer => layer.rules), preferences.policy];
		};
		const denials = { 'fileSystem.userConfiguredPaths': { deniedPaths: ['/private'] }, 'fileSystem.linux': { denyRead: ['/etc/shadow'] } };
		assert.deepStrictEqual([
			await capture(AgentHostClientConnectionKind.Local),
			await capture(AgentHostClientConnectionKind.SSH),
			await capture(AgentHostClientConnectionKind.SSH, { sandboxDefaults: { enabled: 'on', allowLocalNetwork: false } }),
		], [
			[undefined, [{ enabled: 'on', allowLocalNetwork: false, allowedNetworkDomains: [], 'fileSystem.userConfiguredPaths': paths, 'fileSystem.linux': linux }], { allowNetwork: true }],
			[undefined, [{ enabled: 'on', allowLocalNetwork: false, allowedNetworkDomains: [], ...denials }], { allowNetwork: true }],
			[undefined, [{ allowedNetworkDomains: [], allowLocalNetwork: false, ...denials }], { allowNetwork: true }],
		]);
	});

	test('an older host receives only the sandbox values it supports, with the creator\'s enablement as the chat\'s own', () => {
		const config = { sandboxEnabled: 'on', sandboxPreferences: { allowLocalNetwork: false } };
		const captured = { sandboxPreferences: { userSettings: [{ source: 'a', rules: { enabled: 'off', allowNetwork: false } }] } };
		const enabled = { type: 'string' as const, title: 'Sandbox', sessionMutable: true };
		assert.deepStrictEqual([
			withSupportedSandboxConfig({ type: 'object', properties: { sandboxEnabled: enabled, sandboxPreferences: sandboxPreferencesProperty.protocol } }, config),
			withSupportedSandboxConfig({ type: 'object', properties: { sandboxEnabled: enabled } }, config),
			withSupportedSandboxConfig({ type: 'object', properties: { sandboxEnabled: enabled } }, captured),
			withSupportedSandboxConfig({ type: 'object', properties: {} }, config),
		], [config, { sandboxEnabled: 'on' }, { sandboxEnabled: 'off' }, {}]);
	});

	test('a chat without its own sandbox rules never takes a profile\'s', async () => {
		const source = new AgentHostSandboxSettingsSource(store.add(new InMemoryStorageService()), new TestUserDataProfileService());
		const settings = new TestConfigurationService({ [AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: true });
		const update = (current: Record<string, unknown>) => getSandboxSettingsUpdate(settings, source, AgentHostClientConnectionKind.Local, current, undefined);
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
			const update = await getSandboxSettingsUpdate(settings, source, AgentHostClientConnectionKind.Local, current, undefined, id);
			return update && { ...current, sandboxPreferences: applySandboxSettingsUpdate(update, current) };
		};
		const edited = (await apply(saved, localNetwork))!;
		await settings.setUserConfiguration(localNetwork, undefined);
		const resumed = (await apply(edited))!;
		// Explicit values are sent even where they match the host baseline, including enablement, which the chat's own selection overrides.
		assert.deepStrictEqual([edited, resumed, await apply(resumed), await apply(saved, AgentSandboxSettingId.AgentSandboxEnabled)], [
			{ ...saved, sandboxPreferences: { ...saved.sandboxPreferences, userSettings: [...saved.sandboxPreferences.userSettings, { source: sourceId, rules: { allowLocalNetwork: false } }] } },
			{ ...saved, sandboxPreferences: { ...saved.sandboxPreferences, userSettings: [...saved.sandboxPreferences.userSettings, { source: sourceId, rules: { enabled: 'off', allowedNetworkDomains: [] } }] } },
			undefined,
			{ ...saved, sandboxPreferences: { ...saved.sandboxPreferences, userSettings: [...saved.sandboxPreferences.userSettings, { source: sourceId, rules: { enabled: 'off' } }] } },
		]);
	});

	test('VS Code policy reaches the chat as its own part that personal settings and later updates never replace', async () => {
		const source = new AgentHostSandboxSettingsSource(store.add(new InMemoryStorageService()), new TestUserDataProfileService());
		const sourceId = await source.resolve(source.resource, AgentHostClientConnectionKind.Local);
		const enabled = AgentSandboxSettingId.AgentSandboxEnabled;
		const localNetwork = AgentSandboxSettingId.AgentSandboxAllowLocalNetwork;
		let policy: Record<string, unknown> = { [enabled]: 'on', [AgentSandboxSettingId.AgentSandboxAllowNetwork]: false };
		const settings = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				return { ...super.inspect<T>(key), policyValue: policy[key] as T | undefined };
			}
		}({ [enabled]: 'off', [localNetwork]: false });
		const initial = getInitialSandboxConfig(settings, 'copilotcli', AgentHostClientConnectionKind.Local, undefined);
		const created = { sandboxEnabled: 'default', sandboxPreferences: await captureSandboxPreferences(initial, source, AgentHostClientConnectionKind.Local)!() };
		const apply = async (current: Record<string, unknown>, id?: string) => {
			const update = await getSandboxSettingsUpdate(settings, source, AgentHostClientConnectionKind.Local, current, undefined, id);
			return update && { ...current, sandboxPreferences: applySandboxSettingsUpdate(update, current) };
		};
		await settings.setUserConfiguration(localNetwork, true);
		const edited = (await apply(created, localNetwork))!;
		policy = {};
		const unchangedPolicy = await getSandboxSettingsUpdate(settings, source, AgentHostClientConnectionKind.Local, { ...edited, sandboxPreferences: { ...edited.sandboxPreferences, policy: {} } }, undefined, SANDBOX_POLICY_REFRESH);
		const policyRemoved = await getSandboxSettingsUpdate(settings, source, AgentHostClientConnectionKind.Local, edited, undefined, SANDBOX_POLICY_REFRESH);
		// A single-setting edit moves that rule into its own layer from the same source.
		const layers = [{ source: sourceId, rules: { enabled: 'off' } }, { source: sourceId, rules: { allowLocalNetwork: true } }];
		assert.deepStrictEqual([created, edited, unchangedPolicy, policyRemoved, { ...edited, sandboxPreferences: applySandboxSettingsUpdate(policyRemoved!, edited) }], [
			{ sandboxEnabled: 'default', sandboxPreferences: { userSettings: [{ source: sourceId, rules: { enabled: 'off', allowLocalNetwork: false } }], policy: { enabled: 'on', allowNetwork: false } } },
			{ sandboxEnabled: 'default', sandboxPreferences: { userSettings: layers, policy: { enabled: 'on', allowNetwork: false } } },
			undefined,
			{ sandboxPreferences: { update: { policy: {} } } },
			{ sandboxEnabled: 'default', sandboxPreferences: { userSettings: layers } },
		]);
	});

	test('an update without a profile layer changes only the policy part and must carry one', () => {
		const current = { sandboxPreferences: { userSettings: [{ source: 'a', rules: { allowNetwork: false } }], policy: { enabled: 'on' } } };
		const apply = (update: Record<string, unknown>) => {
			try {
				return applySandboxSettingsUpdate({ sandboxPreferences: { update } }, current);
			} catch {
				return 'invalid';
			}
		};
		assert.deepStrictEqual([apply({ policy: { allowNetwork: true } }), apply({}), apply({ rules: {}, policy: {} }), apply({ key: 'allowNetwork', policy: {} })], [
			{ userSettings: [{ source: 'a', rules: { allowNetwork: false } }], policy: { allowNetwork: true } },
			'invalid', 'invalid', 'invalid',
		]);
	});
	test('each Copilot Automation gets this client\'s current settings as its whole entry, and current entries are left alone', async () => {
		const source = new AgentHostSandboxSettingsSource(store.add(new InMemoryStorageService()), new TestUserDataProfileService());
		const sourceId = await source.resolve(source.resource, AgentHostClientConnectionKind.Local);
		const settings = new TestConfigurationService({ [AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: true });
		const schema = sandboxConfigSchema.toProtocol();
		const values = { sandboxForAutomations: { a: { userSettings: [{ source: 'legacy', rules: { allowNetwork: false } }] } } };
		const automations = [{ resource: 'a', provider: 'copilotcli' }, { resource: 'b', provider: 'copilotcli' }, { resource: 'c', provider: 'claude' }];
		const update = (rootValues: Record<string, unknown>, rootSchema = schema) => getAutomationSandboxUpdate(settings, source, AgentHostClientConnectionKind.Local, { schema: rootSchema, values: rootValues }, automations);
		const updated = await update(values);
		const entry = { userSettings: [{ source: sourceId, rules: { allowLocalNetwork: true } }] };
		assert.deepStrictEqual([updated, await update(updated!), await update(values, { type: 'object', properties: {} })], [
			{ sandboxForAutomations: { a: entry, b: entry } },
			undefined,
			undefined,
		]);
	});
});
