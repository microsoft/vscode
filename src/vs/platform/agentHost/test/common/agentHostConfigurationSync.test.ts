/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent, IConfigurationService, IConfigurationValue } from '../../../configuration/common/configuration.js';
import { AgentHostConfigurationSyncScope, ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../configuration/common/configurationRegistry.js';
import { Registry } from '../../../registry/common/platform.js';
import '../../../request/common/request.js';
import { affectsAgentHostConfigurationSyncValue, AgentHostConfigurationSyncTarget, formatAgentHostConfigurationSyncValueForLog, getAgentHostConfigurationSyncEntries, getAgentHostConfigurationSyncTarget, getGlobalConfigurationValue, inspectValue, resolveAgentHostConfigurationSyncPatch, resolveAgentHostConfigurationSyncValue } from '../../common/agentHostConfigurationSync.js';
import { LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from '../../common/agentHostResourceService.js';
import { AgentHostArtifactIntegrationsConfigKey, AgentHostByokModelsEnabledConfigKey, AgentHostByokModelsEnabledDefault, AgentHostComputerUseEnabledConfigKey, AgentHostGitHubArtifactIgnoredChecksConfigKey, AgentHostNextActionPredictionEnabledConfigKey } from '../../common/agentHostSchema.js';
import { AgentHostComputerUseEnabledSettingId } from '../../common/agentService.js';
import { computerUseConfigurationProperties } from '../../common/computerUseConfiguration.js';
import { artifactToolsConfigurationProperties } from '../../common/artifactToolsConfiguration.js';
import { ArtifactIntegrationsSettingId } from '../../../artifactIntegrations/common/artifactIntegration.js';
import { AgentMergeConfigKey, AgentMergeSettingId } from '../../common/agentMerge.js';
import { ChatMoveConfigKey, ChatMoveSettingId } from '../../common/agentHostChatMove.js';
import { chatMoveConfigurationProperties } from '../../common/chatMoveConfiguration.js';
import { AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY, automationBackgroundConfigurationProperties, CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING } from '../../common/automationConfig.js';
import product from '../../../product/common/product.js';
import { ChatAIDisabledSettingId } from '../../../chat/common/chatSettings.js';
import { gitHubPullRequestMarkReadyIgnoredChecksSetting } from '../../common/githubPullRequestArtifact.js';

const ALL_HOSTS_SETTING = 'test.agentHostSync.allHosts';
const LOCAL_SETTING = 'test.agentHostSync.local';
const AMBIENT_SETTING = 'test.agentHostSync.ambient';
const BYOK_SETTING = 'test.agentHostSync.byok';
const HIDDEN_SETTING = 'test.agentHostSync.hidden';
const UNSYNCED_SETTING = 'test.agentHostSync.unsynced';
const ENUM_SETTING = 'test.agentHostSync.enum';
const FREEFORM_SETTING = 'test.agentHostSync.freeform';

/**
 * Stands in for `IConfigurationService` with per-layer control over `inspect`,
 * which the global-value resolution depends on. `TestConfigurationService`
 * collapses every layer onto `userValue`, so it cannot express the workspace
 * layer this suite needs to assert is ignored.
 */
function createConfigurationService(values: Record<string, IConfigurationValue<unknown>>): IConfigurationService {
	return {
		inspect: <T>(key: string) => (values[key] ?? {}) as IConfigurationValue<T>,
	} as IConfigurationService;
}

suite('AgentHostConfigurationSync', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	const node = {
		id: 'testAgentHostSync',
		type: 'object' as const,
		properties: {
			...automationBackgroundConfigurationProperties,
			...artifactToolsConfigurationProperties,
			...chatMoveConfigurationProperties,
			...computerUseConfigurationProperties,
			[AgentMergeSettingId.Enabled]: { type: 'boolean' as const, default: false, agentHost: { key: AgentMergeConfigKey.Enabled } },
			[ALL_HOSTS_SETTING]: {
				type: 'boolean' as const,
				default: true,
				agentHost: { key: 'allHostsValue' },
			},
			[LOCAL_SETTING]: {
				type: 'boolean' as const,
				default: false,
				agentHost: { key: 'localValue', scope: AgentHostConfigurationSyncScope.Local },
			},
			[AMBIENT_SETTING]: {
				type: 'boolean' as const,
				default: false,
				agentHost: { key: 'ambientValue', scope: AgentHostConfigurationSyncScope.Ambient },
			},
			[BYOK_SETTING]: {
				type: 'boolean' as const,
				default: AgentHostByokModelsEnabledDefault,
				agentHost: { key: AgentHostByokModelsEnabledConfigKey, scope: AgentHostConfigurationSyncScope.Local },
			},
			[HIDDEN_SETTING]: {
				type: 'boolean' as const,
				default: false,
				// Hidden settings land in the registry's excluded bucket; mirroring
				// must still pick them up.
				included: false,
				agentHost: { key: 'hiddenValue', transform: (value: unknown) => value === true ? 'on' : 'off' },
			},
			[UNSYNCED_SETTING]: {
				type: 'boolean' as const,
				default: true,
			},
			[ENUM_SETTING]: {
				type: 'string' as const,
				enum: ['none', 'all'],
				default: 'none',
				agentHost: { key: 'enumValue', derivedKeys: { legacyEnumAll: (value: unknown) => value === 'all', enumPolicySet: (_value: unknown, policy?: unknown) => policy !== undefined } },
			},
			[FREEFORM_SETTING]: {
				type: 'string' as const,
				default: '',
				agentHost: { key: 'freeformValue' },
			},
		},
	};

	suiteSetup(() => registry.registerConfiguration(node));
	suiteTeardown(() => registry.deregisterConfigurations([node]));

	test('resolves the global value, ignoring workspace and folder layers', () => {
		const configurationService = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, userValue: false, workspaceValue: true, workspaceFolderValue: true },
		});

		assert.strictEqual(getGlobalConfigurationValue(configurationService, ALL_HOSTS_SETTING), false);
	});

	test('mirrors Computer Use opt-in and opt-out to local and remote hosts', () => {
		const results = [AgentHostConfigurationSyncTarget.Local, AgentHostConfigurationSyncTarget.RemoteExtensionHost, AgentHostConfigurationSyncTarget.Remote].map(target =>
			[false, true].map(enabled => resolveAgentHostConfigurationSyncPatch(createConfigurationService({
				[AgentHostComputerUseEnabledSettingId]: { userValue: enabled, workspaceValue: !enabled },
			}), target)[AgentHostComputerUseEnabledConfigKey]));
		assert.deepStrictEqual(results, [[false, true], [false, true], [false, true]]);
	});

	test('mirrors the global background Automation opt-in to every host, ignoring workspace values', () => {
		const layers: IConfigurationValue<boolean>[] = [
			{},
			{ workspaceValue: true, workspaceFolderValue: true },
			{ userValue: true },
			{ userValue: false, workspaceValue: true },
			{ policyValue: false, userValue: true },
			// An experiment treatment changes the default.
			{ defaultValue: true },
			{ defaultValue: true, userValue: false },
		];
		const results = [AgentHostConfigurationSyncTarget.Local, AgentHostConfigurationSyncTarget.RemoteExtensionHost, AgentHostConfigurationSyncTarget.Remote].map(target =>
			layers.map(value => resolveAgentHostConfigurationSyncPatch(createConfigurationService({
				[CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING]: value,
			}), target)[AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY]));
		assert.deepStrictEqual(results, [
			[false, false, true, false, false, true, false],
			[false, false, true, false, false, true, false],
			[false, false, true, false, false, true, false],
		]);
		assert.deepStrictEqual(automationBackgroundConfigurationProperties[CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING].experiment, { mode: 'auto' });
	});

	for (const target of [AgentHostConfigurationSyncTarget.Local, AgentHostConfigurationSyncTarget.Remote]) {
		test(`mirrors the quality-based artifact integrations default to host ${target}, ignoring workspace values`, () => {
			const configuration = createConfigurationService({
				[ArtifactIntegrationsSettingId]: { workspaceValue: true, workspaceFolderValue: true },
				[AgentMergeSettingId.Enabled]: { userValue: true },
			});
			const patch = resolveAgentHostConfigurationSyncPatch(configuration, target);
			assert.deepStrictEqual({
				scope: artifactToolsConfigurationProperties[ArtifactIntegrationsSettingId].scope,
				integrations: patch[AgentHostArtifactIntegrationsConfigKey],
				agentMerge: patch[AgentMergeConfigKey.Enabled],
			}, { scope: ConfigurationScope.APPLICATION, integrations: product.quality === 'insider', agentMerge: product.quality !== 'insider' });
		});
	}

	for (const savedAgentMerge of [false, true]) {
		test(`integration mode suppresses and restores Agent Merge without changing its ${savedAgentMerge} preference`, () => {
			const settings = {
				[ArtifactIntegrationsSettingId]: { userValue: true },
				[AgentMergeSettingId.Enabled]: { userValue: savedAgentMerge },
			};
			const configuration = createConfigurationService(settings);
			const enabled = resolveAgentHostConfigurationSyncPatch(configuration, AgentHostConfigurationSyncTarget.Remote);
			settings[ArtifactIntegrationsSettingId].userValue = false;
			const disabled = resolveAgentHostConfigurationSyncPatch(configuration, AgentHostConfigurationSyncTarget.Remote);
			assert.deepStrictEqual({
				enabled: [enabled[AgentHostArtifactIntegrationsConfigKey], enabled[AgentMergeConfigKey.Enabled]],
				disabled: [disabled[AgentHostArtifactIntegrationsConfigKey], disabled[AgentMergeConfigKey.Enabled]],
				preference: settings[AgentMergeSettingId.Enabled].userValue,
			}, { enabled: [true, false], disabled: [false, savedAgentMerge], preference: savedAgentMerge });
		});
	}

	test('with AI features disabled, the host makes no next action predictions, even when an experiment turns them on, and the switch comes back when they are enabled', () => {
		const entry = { settingId: 'chat.nextActionPrediction.enabled', sync: { key: AgentHostNextActionPredictionEnabledConfigKey } };
		const layers: IConfigurationValue<boolean>[] = [
			{ userValue: true },
			// An experiment treatment changes the default.
			{ defaultValue: true },
			{ defaultValue: true, userValue: false },
		];
		const aiDisabled = { userValue: true };
		const resolve = () => layers.map(value => resolveAgentHostConfigurationSyncValue(createConfigurationService({ [entry.settingId]: value, [ChatAIDisabledSettingId]: aiDisabled }), entry));
		const disabled = resolve();
		aiDisabled.userValue = false;
		const change = (setting: string) => ({ affectsConfiguration: (key: string) => key === setting }) as IConfigurationChangeEvent;
		assert.deepStrictEqual({
			disabled,
			enabled: resolve(),
			resynced: affectsAgentHostConfigurationSyncValue(change(ChatAIDisabledSettingId), entry),
		}, { disabled: [false, false, false], enabled: [true, true, false], resynced: true });
	});

	test('never leaks workspace PR check exclusions into host-global configuration', () => {
		const configurationService = createConfigurationService({
			[gitHubPullRequestMarkReadyIgnoredChecksSetting]: { defaultValue: [], userValue: ['Global *'], workspaceValue: ['Workspace *'], workspaceFolderValue: ['Folder *'] },
		});
		assert.deepStrictEqual(resolveAgentHostConfigurationSyncPatch(configurationService, AgentHostConfigurationSyncTarget.Local)[AgentHostGitHubArtifactIgnoredChecksConfigKey], ['Global *']);
	});

	test('prefers policy over user, user over application, and falls back to the default', () => {
		const policyWins = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, applicationValue: true, userValue: true, policyValue: false },
		});
		const userWins = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, applicationValue: true, userValue: false },
		});
		const applicationWins = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, applicationValue: false },
		});
		const defaultWins = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true },
		});

		assert.deepStrictEqual([
			getGlobalConfigurationValue(policyWins, ALL_HOSTS_SETTING),
			getGlobalConfigurationValue(userWins, ALL_HOSTS_SETTING),
			getGlobalConfigurationValue(applicationWins, ALL_HOSTS_SETTING),
			getGlobalConfigurationValue(defaultWins, ALL_HOSTS_SETTING),
		], [false, false, false, true]);
	});

	test('resolves only explicit global layers when requested', () => {
		const policyWins = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, applicationValue: true, userValue: true, policyValue: false, workspaceValue: true },
		});
		const malformedUserFallsBack = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, applicationValue: false, userValue: 'yes' as unknown as boolean },
		});
		const defaultOnly = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, workspaceValue: false, workspaceFolderValue: false },
		});

		assert.deepStrictEqual([
			inspectValue(policyWins, ALL_HOSTS_SETTING),
			inspectValue(malformedUserFallsBack, ALL_HOSTS_SETTING),
			inspectValue(defaultOnly, ALL_HOSTS_SETTING),
		], [
			[false, 'policyValue'],
			[false, 'applicationValue'],
			undefined,
		]);
	});

	test('formats closed-set values for logging and redacts everything else', () => {
		assert.deepStrictEqual([
			formatAgentHostConfigurationSyncValueForLog(ALL_HOSTS_SETTING, true),
			formatAgentHostConfigurationSyncValueForLog(ENUM_SETTING, 'all'),
			formatAgentHostConfigurationSyncValueForLog(ENUM_SETTING, 'c:\\Users\\someone\\secret'),
			formatAgentHostConfigurationSyncValueForLog(FREEFORM_SETTING, 'c:\\Users\\someone\\secret'),
			formatAgentHostConfigurationSyncValueForLog(UNSYNCED_SETTING, { '**/secret/**': true }),
			formatAgentHostConfigurationSyncValueForLog(UNSYNCED_SETTING, ['c:\\Users\\someone']),
		], ['true', 'all', '<string>', '<string>', '<object>', '<array>']);
	});

	test('builds a patch applying transforms, including for hidden settings', () => {
		const configurationService = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true },
			[LOCAL_SETTING]: { defaultValue: false, userValue: true },
			[AMBIENT_SETTING]: { defaultValue: false, userValue: true },
			[HIDDEN_SETTING]: { defaultValue: false, userValue: true },
		});

		const patch = resolveAgentHostConfigurationSyncPatch(configurationService, AgentHostConfigurationSyncTarget.Local);

		assert.deepStrictEqual({
			allHostsValue: patch.allHostsValue,
			localValue: patch.localValue,
			ambientValue: patch.ambientValue,
			hiddenValue: patch.hiddenValue,
		}, {
			allHostsValue: true,
			localValue: true,
			ambientValue: true,
			hiddenValue: 'on',
		});
	});

	test('writes derived keys alongside the mirrored key', () => {
		const results = ['all', undefined].map(policyValue => {
			const patch = resolveAgentHostConfigurationSyncPatch(createConfigurationService({
				[ENUM_SETTING]: { defaultValue: 'none', userValue: 'all', policyValue },
			}), AgentHostConfigurationSyncTarget.Local);
			return { enumValue: patch.enumValue, legacyEnumAll: patch.legacyEnumAll, enumPolicySet: patch.enumPolicySet };
		});
		assert.deepStrictEqual(results, [
			{ enumValue: 'all', legacyEnumAll: true, enumPolicySet: true },
			{ enumValue: 'all', legacyEnumAll: true, enumPolicySet: false },
		]);
	});

	test('mirrors BYOK enabled by default while preserving explicit opt-out', () => {
		const defaultPatch = resolveAgentHostConfigurationSyncPatch(createConfigurationService({}), AgentHostConfigurationSyncTarget.Local);
		const disabledPatch = resolveAgentHostConfigurationSyncPatch(createConfigurationService({
			[BYOK_SETTING]: { userValue: false },
		}), AgentHostConfigurationSyncTarget.Local);

		assert.deepStrictEqual({
			defaultValue: defaultPatch[AgentHostByokModelsEnabledConfigKey],
			explicitlyDisabled: disabledPatch[AgentHostByokModelsEnabledConfigKey],
		}, {
			defaultValue: true,
			explicitlyDisabled: false,
		});
	});

	test('mirrors the quality-based Move Chats default to every host while preserving explicit opt-out', () => {
		const defaults = createConfigurationService({});
		const disabled = createConfigurationService({ [ChatMoveSettingId.Enabled]: { userValue: false } });

		assert.deepStrictEqual({
			local: resolveAgentHostConfigurationSyncPatch(defaults, AgentHostConfigurationSyncTarget.Local)[ChatMoveConfigKey.Enabled],
			remote: resolveAgentHostConfigurationSyncPatch(defaults, AgentHostConfigurationSyncTarget.Remote)[ChatMoveConfigKey.Enabled],
			explicitlyDisabled: resolveAgentHostConfigurationSyncPatch(disabled, AgentHostConfigurationSyncTarget.Local)[ChatMoveConfigKey.Enabled],
		}, {
			local: product.quality !== 'stable',
			remote: product.quality !== 'stable',
			explicitlyDisabled: false,
		});
	});

	test('applies local and ambient scopes to the corresponding host targets', () => {
		const configurationService = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true },
			[LOCAL_SETTING]: { defaultValue: false, userValue: true },
			[AMBIENT_SETTING]: { defaultValue: false, userValue: true },
		});

		const scopedValues = (target: AgentHostConfigurationSyncTarget) => {
			const patch = resolveAgentHostConfigurationSyncPatch(configurationService, target);
			return {
				allHostsValue: patch.allHostsValue,
				localValue: patch.localValue,
				ambientValue: patch.ambientValue,
			};
		};
		assert.deepStrictEqual({
			local: scopedValues(AgentHostConfigurationSyncTarget.Local),
			remoteExtensionHost: scopedValues(AgentHostConfigurationSyncTarget.RemoteExtensionHost),
			remote: scopedValues(AgentHostConfigurationSyncTarget.Remote),
		}, {
			local: { allHostsValue: true, localValue: true, ambientValue: true },
			remoteExtensionHost: { allHostsValue: true, localValue: undefined, ambientValue: true },
			remote: { allHostsValue: true, localValue: undefined, ambientValue: undefined },
		});
	});

	test('classifies local, remote-extension ambient, and explicit remote identities', () => {
		assert.deepStrictEqual({
			local: getAgentHostConfigurationSyncTarget(LOCAL_AGENT_HOST_RESOURCE_IDENTITY),
			remoteExtensionHost: getAgentHostConfigurationSyncTarget('vscode-remote://ssh-remote+host'),
			remote: getAgentHostConfigurationSyncTarget('ssh://host'),
			sshCredentials: getAgentHostConfigurationSyncTarget('user@127.0.0.1:2222'),
			ipv6: getAgentHostConfigurationSyncTarget('[::1]:8080'),
			tunnel: getAgentHostConfigurationSyncTarget('tunnel:host'),
		}, {
			local: AgentHostConfigurationSyncTarget.Local,
			remoteExtensionHost: AgentHostConfigurationSyncTarget.RemoteExtensionHost,
			remote: AgentHostConfigurationSyncTarget.Remote,
			sshCredentials: AgentHostConfigurationSyncTarget.Remote,
			ipv6: AgentHostConfigurationSyncTarget.Remote,
			tunnel: AgentHostConfigurationSyncTarget.Remote,
		});
	});

	test('mirrors HTTP proxy settings only to ambient Agent Hosts', () => {
		const allProxySettingIds = [
			'http.proxy',
			'http.proxyKerberosServicePrincipal',
			'http.noProxy',
			'http.proxySupport',
			'http.systemCertificates',
			'http.systemCertificatesNode',
			'http.experimental.systemCertificatesV2',
			'http.fetchAdditionalSupport',
			'http.webSocketAdditionalSupport',
			'http.experimental.networkInterfaceCheckInterval',
		];
		const syncedProxySettingIds = [
			'http.proxy',
			'http.proxyKerberosServicePrincipal',
			'http.noProxy',
			'http.proxySupport',
			'http.systemCertificates',
			'http.systemCertificatesNode',
		];
		const local = getAgentHostConfigurationSyncEntries(AgentHostConfigurationSyncTarget.Local)
			.filter(entry => allProxySettingIds.includes(entry.settingId))
			.map(entry => [entry.settingId, entry.sync.key]);
		const remoteExtensionHost = getAgentHostConfigurationSyncEntries(AgentHostConfigurationSyncTarget.RemoteExtensionHost)
			.filter(entry => allProxySettingIds.includes(entry.settingId))
			.map(entry => [entry.settingId, entry.sync.key]);
		const remote = getAgentHostConfigurationSyncEntries(AgentHostConfigurationSyncTarget.Remote)
			.filter(entry => allProxySettingIds.includes(entry.settingId))
			.map(entry => entry.settingId);

		assert.deepStrictEqual({ local, remoteExtensionHost, remote }, {
			local: syncedProxySettingIds.map(settingId => [settingId, settingId]),
			remoteExtensionHost: syncedProxySettingIds.map(settingId => [settingId, settingId]),
			remote: [],
		});
	});

	test('clears unset local proxy strings with empty values', () => {
		const configurationService = createConfigurationService({});
		const patch = resolveAgentHostConfigurationSyncPatch(configurationService, AgentHostConfigurationSyncTarget.Local);

		assert.deepStrictEqual({
			proxy: patch['http.proxy'],
			proxyKerberosServicePrincipal: patch['http.proxyKerberosServicePrincipal'],
			noProxy: patch['http.noProxy'],
		}, {
			proxy: '',
			proxyKerberosServicePrincipal: '',
			noProxy: [],
		});
	});

	test('mirrors the local proxy settings to a remote extension host only when its remote uses the local proxy configuration', () => {
		const localProxy = 'http://127.0.0.1:8888';
		const remoteProxy = 'http://proxy.remote:3128';
		const resolve = (settings: Record<string, IConfigurationValue<unknown>>, target: AgentHostConfigurationSyncTarget, useHostProxy: boolean) => {
			const patch = resolveAgentHostConfigurationSyncPatch(createConfigurationService(settings), target, useHostProxy);
			return [patch['http.proxy'], patch['http.noProxy']];
		};
		// Before a remote window rescopes the proxy settings to the remote machine, the user value is this machine's.
		const unscoped = { 'http.proxy': { userValue: localProxy, userLocalValue: localProxy }, 'http.noProxy': { userValue: ['local'], userLocalValue: ['local'] } };
		const rescoped = { 'http.proxy': { userValue: remoteProxy, userRemoteValue: remoteProxy }, 'http.noProxy': { userValue: ['remote'], userRemoteValue: ['remote'] } };
		const remoteUsesLocal = (useLocal: boolean) => ({ 'http.useLocalProxyConfiguration': { userValue: useLocal, userRemoteValue: useLocal } });
		const change = (setting: string) => ({ affectsConfiguration: (key: string) => key === setting }) as IConfigurationChangeEvent;

		assert.deepStrictEqual({
			local: resolve(unscoped, AgentHostConfigurationSyncTarget.Local, false),
			unscoped: resolve(unscoped, AgentHostConfigurationSyncTarget.RemoteExtensionHost, false),
			rescoped: resolve(rescoped, AgentHostConfigurationSyncTarget.RemoteExtensionHost, false),
			useHostProxy: resolve(unscoped, AgentHostConfigurationSyncTarget.RemoteExtensionHost, true),
			remoteEnablesLocal: resolve({ ...unscoped, ...remoteUsesLocal(true) }, AgentHostConfigurationSyncTarget.RemoteExtensionHost, false),
			remoteDisablesLocal: resolve({ ...rescoped, ...remoteUsesLocal(false) }, AgentHostConfigurationSyncTarget.RemoteExtensionHost, true),
			resynced: getAgentHostConfigurationSyncEntries(AgentHostConfigurationSyncTarget.RemoteExtensionHost)
				.filter(entry => affectsAgentHostConfigurationSyncValue(change('http.useLocalProxyConfiguration'), entry))
				.map(entry => entry.settingId),
		}, {
			local: [localProxy, ['local']],
			unscoped: ['', []],
			rescoped: [remoteProxy, ['remote']],
			useHostProxy: [localProxy, ['local']],
			remoteEnablesLocal: [localProxy, ['local']],
			remoteDisablesLocal: [remoteProxy, ['remote']],
			resynced: ['http.proxy', 'http.proxyKerberosServicePrincipal', 'http.noProxy', 'http.proxySupport', 'http.systemCertificates', 'http.systemCertificatesNode'],
		});
	});

	test('only settings declaring `agentHost` are mirrored', () => {
		const settingIds = getAgentHostConfigurationSyncEntries(AgentHostConfigurationSyncTarget.Local).map(entry => entry.settingId);

		assert.deepStrictEqual({
			hasSynced: settingIds.includes(ALL_HOSTS_SETTING),
			hasHidden: settingIds.includes(HIDDEN_SETTING),
			hasUnsynced: settingIds.includes(UNSYNCED_SETTING),
		}, {
			hasSynced: true,
			hasHidden: true,
			hasUnsynced: false,
		});
	});

	test('skips layers whose value does not match the declared type', () => {
		// Replaces the per-setting `value === true` / `value !== false` transforms:
		// a malformed layer is skipped, so resolution lands on the next valid layer
		// and ultimately on the registered default.
		const malformedUser = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, userValue: 'yes' as unknown as boolean },
		});
		const malformedUserValidApplication = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, applicationValue: false, userValue: 'yes' as unknown as boolean },
		});
		const validFalse = createConfigurationService({
			[ALL_HOSTS_SETTING]: { defaultValue: true, userValue: false },
		});

		assert.deepStrictEqual([
			getGlobalConfigurationValue(malformedUser, ALL_HOSTS_SETTING),
			getGlobalConfigurationValue(malformedUserValidApplication, ALL_HOSTS_SETTING),
			getGlobalConfigurationValue(validFalse, ALL_HOSTS_SETTING),
		], [true, false, false]);
	});

	test('falls back to the declared default for hidden settings', () => {
		// `included: false` settings are absent from the default-configuration
		// model, so `inspect().defaultValue` is undefined for them. Without the
		// schema-default fallback they would be silently omitted from the patch
		// while visible siblings are mirrored — verified against a live agent host.
		const configurationService = createConfigurationService({});

		assert.deepStrictEqual({
			hidden: getGlobalConfigurationValue(configurationService, HIDDEN_SETTING),
			visible: getGlobalConfigurationValue(configurationService, ALL_HOSTS_SETTING),
			mirrored: Object.keys(resolveAgentHostConfigurationSyncPatch(configurationService, AgentHostConfigurationSyncTarget.Local)).includes('hiddenValue'),
		}, {
			hidden: false,
			visible: true,
			mirrored: true,
		});
	});

	test('default overrides leave non-experimental hidden settings unchanged', () => {
		const configurationService = createConfigurationService({});
		const first = { overrides: { [HIDDEN_SETTING]: true }, source: 'first' };
		const second = { overrides: { [HIDDEN_SETTING]: false }, source: 'second' };
		store.add(toDisposable(() => registry.deregisterDefaultConfigurations([first, second])));
		registry.registerDefaultConfigurations([first]);
		const values = [getGlobalConfigurationValue(configurationService, HIDDEN_SETTING)];
		registry.registerDefaultConfigurations([second]);
		values.push(getGlobalConfigurationValue(configurationService, HIDDEN_SETTING));
		registry.deregisterDefaultConfigurations([second]);
		values.push(getGlobalConfigurationValue(configurationService, HIDDEN_SETTING));
		registry.deregisterDefaultConfigurations([first]);
		values.push(getGlobalConfigurationValue(configurationService, HIDDEN_SETTING));
		assert.deepStrictEqual(values, [false, false, false, false]);
	});

	test('deregistering drops mirroring entries, including for hidden settings', () => {
		const node = {
			id: 'testAgentHostSyncTransient',
			type: 'object' as const,
			properties: {
				'test.agentHostSync.transient': {
					type: 'boolean' as const,
					default: false,
					agentHost: { key: 'transientValue' },
				},
				'test.agentHostSync.transientHidden': {
					type: 'boolean' as const,
					default: false,
					// Registration strips hidden keys from `node.properties`, so
					// deregistration has to find them another way.
					included: false,
					agentHost: { key: 'transientHiddenValue' },
				},
			},
		};

		registry.registerConfiguration(node);
		const whileRegistered = getAgentHostConfigurationSyncEntries(AgentHostConfigurationSyncTarget.Local).map(entry => entry.settingId);
		registry.deregisterConfigurations([node]);
		const afterDeregister = getAgentHostConfigurationSyncEntries(AgentHostConfigurationSyncTarget.Local).map(entry => entry.settingId);

		assert.deepStrictEqual({
			registeredVisible: whileRegistered.includes('test.agentHostSync.transient'),
			registeredHidden: whileRegistered.includes('test.agentHostSync.transientHidden'),
			leakedVisible: afterDeregister.includes('test.agentHostSync.transient'),
			leakedHidden: afterDeregister.includes('test.agentHostSync.transientHidden'),
		}, {
			registeredVisible: true,
			registeredHidden: true,
			leakedVisible: false,
			leakedHidden: false,
		});
	});
});
