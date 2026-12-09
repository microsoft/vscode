/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/objects.js';
import { getComparisonKey } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../platform/agentHost/common/agent.js';
import { AgentHostClientConnectionKind } from '../../../../platform/agentHost/common/agentHostTelemetry.js';
import { AgentHostSandboxConfigKey, AgentHostSandboxKey, getAdvertisedSandboxBaseline, readAutomationSandbox, readSandboxPreferences, sandboxSettingIdToAgentHostKey, setAutomationSandbox, updateSandboxSettingsLayer, withSandboxPolicy, type ISandboxConfigValue, type SandboxLayerRules, type SandboxPolicyRules, type SandboxPreferences } from '../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { SessionConfigKey } from '../../../../platform/agentHost/common/sessionConfigKeys.js';
import type { SessionConfigSchema } from '../../../../platform/agentHost/common/state/protocol/commands.js';
import type { IConfigurationChangeEvent, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId, normalizeAgentSandboxEnabledValue, type AgentSandboxEnabledSettingValue } from '../../../../platform/sandbox/common/settings.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';

export class AgentHostSandboxSettingsSource {
	constructor(
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService private readonly profiles: IUserDataProfileService,
	) { }

	get resource(): URI {
		return this.profiles.currentProfile.settingsResource;
	}

	async resolve(resource: URI, connectionKind: AgentHostClientConnectionKind | undefined): Promise<string> {
		const key = `chat.sandbox.userSettingsSource:${connectionKind ?? AgentHostClientConnectionKind.Unknown}:${getComparisonKey(resource)}`;
		// The Settings URI stays on this machine. Only the opaque ID goes to the host.
		const source = this.storage.get(key, StorageScope.APPLICATION_SHARED)
			?? (await this.storage.compareAndSwapApplicationSharedValue(key, undefined, generateUuid())).currentValue;
		if (!source) {
			throw new Error(localize('agentHost.noSandboxSettingsSource', "Could not identify the source of your sandbox settings."));
		}
		return source;
	}
}

/** The host key a sandbox setting maps to, including enablement, which a layer carries as the client's default. */
export function getSandboxRuleKey(setting: string): keyof SandboxLayerRules | undefined {
	return setting === AgentSandboxSettingId.AgentSandboxCredentialEnvVars ? AgentHostSandboxKey.MaskedCredentials : sandboxSettingIdToAgentHostKey[setting];
}

/** Passed as the edited setting to refresh only a chat's VS Code policy part, keeping its User Settings layers as last submitted. */
export const SANDBOX_POLICY_REFRESH = 'agentHost.sandboxPolicyRefresh';

/** The host root config a client is connected to, which advertises the baseline its values are compared with. */
export type AgentHostRootConfig = { readonly values: Readonly<Record<string, unknown>> } | undefined;

const sandboxSettingIds = [...Object.keys(sandboxSettingIdToAgentHostKey), AgentSandboxSettingId.AgentSandboxCredentialEnvVars];

// A layer's source until the draft is created and its opaque ID allocated.
const pendingSource = 'pending';

/**
 * Snapshot the creating profile's explicit values and its registered and experiment defaults that differ from the
 * host's baseline. Never workspace values; VS Code policy goes in its own part.
 */
export function getInitialSandboxConfig(configuration: IConfigurationService, provider: string, connectionKind: AgentHostClientConnectionKind | undefined, rootConfig: AgentHostRootConfig): Record<string, unknown> {
	if (provider !== COPILOT_CLI_AGENT_PROVIDER_ID) {
		return {};
	}
	const policy = readSandboxPolicy(configuration);
	const rules = readLayerRules(configuration, connectionKind, getAdvertisedSandboxBaseline(rootConfig?.values));
	if (!Object.keys(rules).length && !Object.keys(policy).length) {
		return {};
	}
	return {
		[SessionConfigKey.SandboxPreferences]: {
			...(Object.keys(rules).length ? { userSettings: [{ source: pendingSource, rules }] } : {}),
			...(Object.keys(policy).length ? { policy } : {}),
		},
	};
}

/** Capture the Settings resource with the draft; allocate its ID only when the rules will be sent. */
export function captureSandboxPreferences(config: Readonly<Record<string, unknown>>, source: AgentHostSandboxSettingsSource, connectionKind: AgentHostClientConnectionKind | undefined): (() => Promise<SandboxPreferences>) | undefined {
	const preferences = readSandboxPreferences(config);
	if (!preferences) {
		return undefined;
	}
	const rules = preferences.userSettings?.find(layer => layer.source === pendingSource)?.rules;
	const policy = preferences.policy;
	const resource = source.resource;
	return async () => ({
		...(rules ? { userSettings: [{ source: await source.resolve(resource, connectionKind), rules }] } : {}),
		...(policy ? { policy } : {}),
	});
}

export async function resolveInitialSandboxConfig(configuration: IConfigurationService, provider: string, connectionKind: AgentHostClientConnectionKind | undefined, rootConfig: AgentHostRootConfig, source: AgentHostSandboxSettingsSource): Promise<Record<string, unknown>> {
	const config = getInitialSandboxConfig(configuration, provider, connectionKind, rootConfig);
	const resolve = captureSandboxPreferences(config, source, connectionKind);
	if (resolve) {
		config[SessionConfigKey.SandboxPreferences] = await resolve();
	}
	return config;
}

function normalizeLayerValue(key: keyof SandboxLayerRules, value: unknown): unknown {
	if (key === AgentHostSandboxKey.MaskedCredentials) {
		return { envVars: value ?? {} };
	}
	if (key === AgentHostSandboxKey.Enabled) {
		if (typeof value !== 'boolean' && value !== AgentSandboxEnabledValue.On && value !== AgentSandboxEnabledValue.Off) {
			throw new Error(localize('agentHost.invalidSandboxEnabled', "The configured sandbox enablement must be On or Off."));
		}
		return normalizeAgentSandboxEnabledValue(value);
	}
	return value;
}

/**
 * The value this client contributes for one setting, or `undefined` when it has none. A value set explicitly is always
 * sent, so a different host baseline never overrides it; a registered or experiment default only when it differs from
 * the baseline. A baseline without the key keeps registered defaults on the host.
 */
function readLayerValue(configuration: IConfigurationService, id: string, connectionKind: AgentHostClientConnectionKind | undefined, baseline: ISandboxConfigValue): unknown {
	const key = getSandboxRuleKey(id);
	if (!key) {
		return undefined;
	}
	const setting = configuration.inspect<unknown>(id);
	const otherMachine = connectionKind !== AgentHostClientConnectionKind.Local;
	let value: unknown;
	let explicit = true;
	let thisMachine = !otherMachine;
	if (connectionKind === AgentHostClientConnectionKind.RemoteExtensionHost && setting.userRemoteValue !== undefined) {
		value = setting.userRemoteValue;
		thisMachine = true;
	} else if (key === AgentHostSandboxKey.AdvancedRuntime && otherMachine) {
		return undefined;
	} else if (setting.userLocalValue !== undefined) {
		value = setting.userLocalValue;
	} else if (setting.applicationValue !== undefined) {
		value = setting.applicationValue;
	} else {
		value = setting.defaultValue;
		explicit = false;
	}
	if (value === undefined) {
		return undefined;
	}
	let normalized = normalizeLayerValue(key, value);
	if (!thisMachine && key.startsWith('fileSystem.')) {
		normalized = withOnlyDeniedPaths(key, normalized);
		if (normalized === undefined) {
			return undefined;
		}
	}
	const base = baseline[key];
	return explicit || (base !== undefined && !equals(normalized, base)) ? normalized : undefined;
}

/**
 * The filesystem rules this client's settings give another machine: only its denials. Its grants name paths of this
 * machine, so leaving them out fails closed; leaving a denial out would fail open. An empty denial list is left out too,
 * as it would clear the host's own denials.
 */
function withOnlyDeniedPaths(key: keyof SandboxLayerRules, value: unknown): unknown {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const denials: readonly string[] = key === AgentHostSandboxKey.UserConfiguredPaths ? ['deniedPaths'] : ['denyRead', 'denyWrite'];
	const result = Object.fromEntries(Object.entries(value).filter(([list, paths]) => denials.includes(list) && Array.isArray(paths) && paths.length > 0));
	return Object.keys(result).length ? result : undefined;
}

function readLayerRules(configuration: IConfigurationService, connectionKind: AgentHostClientConnectionKind | undefined, baseline: ISandboxConfigValue, settingId?: string): SandboxLayerRules {
	const rules: Record<string, unknown> = {};
	for (const id of settingId ? [settingId] : sandboxSettingIds) {
		const value = readLayerValue(configuration, id, connectionKind, baseline);
		if (value !== undefined) {
			rules[getSandboxRuleKey(id)!] = value;
		}
	}
	return readSandboxPreferences({ [SessionConfigKey.SandboxPreferences]: { userSettings: [{ source: pendingSource, rules }] } })!.userSettings![0].rules;
}

/** The sandbox values VS Code policy sets. Unlike personal values, they apply to every host kind. */
export function readSandboxPolicy(configuration: IConfigurationService): SandboxPolicyRules {
	const policy: Record<string, unknown> = {};
	for (const id of sandboxSettingIds) {
		const value = configuration.inspect<unknown>(id).policyValue;
		if (value === undefined) {
			continue;
		}
		const key = getSandboxRuleKey(id)!;
		policy[key] = key === AgentHostSandboxKey.MaskedCredentials ? { envVars: value ?? {} }
			: key === AgentHostSandboxKey.Enabled && (typeof value === 'boolean' || value === AgentSandboxEnabledValue.On || value === AgentSandboxEnabledValue.Off) ? normalizeAgentSandboxEnabledValue(value as AgentSandboxEnabledSettingValue)
				: value;
	}
	return readSandboxPreferences({ [SessionConfigKey.SandboxPreferences]: { policy } })?.policy ?? {};
}

/** Whether a configuration change may change {@link readSandboxPolicy}. */
export function affectsSandboxSettings(event: IConfigurationChangeEvent): boolean {
	return sandboxSettingIds.some(id => event.affectsConfiguration(id));
}

/**
 * Reconcile only the submitting profile, or only one explicitly edited setting, and replace the chat's VS Code policy
 * part. With {@link SANDBOX_POLICY_REFRESH}, only the policy part changes.
 */
export async function getSandboxSettingsUpdate(configuration: IConfigurationService, source: AgentHostSandboxSettingsSource, connectionKind: AgentHostClientConnectionKind | undefined, current: Readonly<Record<string, unknown>>, rootConfig: AgentHostRootConfig, settingId?: string): Promise<Record<string, unknown> | undefined> {
	const policyOnly = settingId === SANDBOX_POLICY_REFRESH;
	const key = settingId === undefined || policyOnly ? undefined : getSandboxRuleKey(settingId);
	if (settingId !== undefined && !policyOnly && !key) {
		return undefined;
	}
	const stored = readSandboxPreferences(current);
	// A chat without its own preferences keeps the values windows write for the whole host.
	if (!stored) {
		return undefined;
	}
	const policy = readSandboxPolicy(configuration);
	if (policyOnly) {
		return equals(stored.policy ?? {}, policy) ? undefined : { [SessionConfigKey.SandboxPreferences]: { update: { policy } } };
	}
	const rules = readLayerRules(configuration, connectionKind, getAdvertisedSandboxBaseline(rootConfig?.values), settingId);
	if (!stored.userSettings?.length && !Object.keys(rules).length && equals(stored.policy ?? {}, policy)) {
		return undefined;
	}
	const layer = { source: await source.resolve(source.resource, connectionKind), rules };
	return equals(stored, withSandboxPolicy(updateSandboxSettingsLayer(stored, layer, key), policy)) ? undefined
		: { [SessionConfigKey.SandboxPreferences]: { update: { ...layer, ...(key ? { key } : {}), policy } } };
}
/**
 * The root config change that replaces the sandbox entries of `automations` with this client's current settings, so
 * their runs, which the host starts without a client, use them. `undefined` when the host has no entries or every entry
 * is current. An entry without differences is still written, so the host never seeds it from older values.
 */
export async function getAutomationSandboxUpdate(configuration: IConfigurationService, source: AgentHostSandboxSettingsSource, connectionKind: AgentHostClientConnectionKind | undefined, rootConfig: AgentHostRootConfig & { readonly schema: SessionConfigSchema } | undefined, automations: readonly { readonly resource: string; readonly provider: string | undefined }[]): Promise<Record<string, unknown> | undefined> {
	if (!rootConfig?.schema.properties[AgentHostSandboxConfigKey.SandboxForAutomations]) {
		return undefined;
	}
	let values: Readonly<Record<string, unknown>> = rootConfig.values;
	let changed = false;
	for (const { resource, provider } of automations) {
		if (provider !== COPILOT_CLI_AGENT_PROVIDER_ID) {
			continue;
		}
		const capture = captureSandboxPreferences(getInitialSandboxConfig(configuration, provider, connectionKind, rootConfig), source, connectionKind);
		const entry = capture ? await capture() : {};
		let current: SandboxPreferences | undefined;
		try {
			current = readAutomationSandbox(values, resource);
		} catch {
			current = undefined;
		}
		if (!equals(current, entry)) {
			values = { ...values, ...setAutomationSandbox(values, resource, entry) };
			changed = true;
		}
	}
	return changed ? { [AgentHostSandboxConfigKey.SandboxForAutomations]: values[AgentHostSandboxConfigKey.SandboxForAutomations] } : undefined;
}

/** Whether the host keeps sandbox rules for each chat. An older host applies its own sandbox settings instead. */
export function supportsChatSandboxPreferences(schema: SessionConfigSchema | undefined): boolean {
	const property = schema?.properties[SessionConfigKey.SandboxPreferences];
	return !!property?.chatMutable && !property.readOnly && !!property.properties?.userSettings && !!property.properties.update;
}

/**
 * Omits the sandbox values an older host can't apply, so it starts the chat with its own sandbox settings. The
 * creator's enablement, which a newer host takes from its User Settings layer, becomes the chat's own selection.
 */
export function withSupportedSandboxConfig(schema: SessionConfigSchema, config: Readonly<Record<string, unknown>>): Record<string, unknown> {
	const result = { ...config };
	if (!supportsChatSandboxPreferences(schema)) {
		const enabled = readSandboxPreferences(config)?.userSettings?.at(-1)?.rules[AgentHostSandboxKey.Enabled];
		if (enabled !== undefined && result[SessionConfigKey.SandboxEnabled] === undefined) {
			result[SessionConfigKey.SandboxEnabled] = enabled;
		}
		delete result[SessionConfigKey.SandboxPreferences];
	}
	const enabled = schema.properties[SessionConfigKey.SandboxEnabled];
	if (!enabled || enabled.readOnly) {
		delete result[SessionConfigKey.SandboxEnabled];
	}
	return result;
}
