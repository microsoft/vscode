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
import { AgentHostSandboxKey, readSandboxPreferences, sandboxSettingIdToAgentHostKey, updateSandboxSettingsLayer, withSandboxPolicy, type SandboxPolicyRules, type SandboxPreferences, type SandboxRules } from '../../../../platform/agentHost/common/sandboxConfigSchema.js';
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

export function getSandboxRuleKey(setting: string): keyof SandboxRules | undefined {
	const key = setting === AgentSandboxSettingId.AgentSandboxCredentialEnvVars ? AgentHostSandboxKey.MaskedCredentials : sandboxSettingIdToAgentHostKey[setting];
	return key === AgentHostSandboxKey.Enabled ? undefined : key;
}

/** Snapshot the creating profile, never workspace values or registered defaults. VS Code policy goes in its own part. */
export function getInitialSandboxConfig(configuration: IConfigurationService, provider: string, connectionKind: AgentHostClientConnectionKind | undefined): Record<string, unknown> {
	if (provider !== COPILOT_CLI_AGENT_PROVIDER_ID) {
		return {};
	}
	const config: Record<string, unknown> = {};
	const policy = readSandboxPolicy(configuration);
	// A policy's enablement is the chat's default, so a stale personal Off must not become the chat's own choice.
	const enabled = policy[AgentHostSandboxKey.Enabled] === undefined ? readPersonalValue(configuration, AgentSandboxSettingId.AgentSandboxEnabled, connectionKind) : undefined;
	if (enabled !== undefined) {
		if (typeof enabled !== 'boolean' && enabled !== AgentSandboxEnabledValue.On && enabled !== AgentSandboxEnabledValue.Off) {
			throw new Error(localize('agentHost.invalidSandboxEnabled', "The configured sandbox enablement must be On or Off."));
		}
		config[SessionConfigKey.SandboxEnabled] = normalizeAgentSandboxEnabledValue(enabled);
	}
	const rules = readPersonalRules(configuration, connectionKind);
	if (Object.keys(rules).length || Object.keys(policy).length) {
		config[SessionConfigKey.SandboxPreferences] = { ...rules, ...(Object.keys(policy).length ? { policy } : {}) };
	}
	return config;
}

/** Capture the Settings resource with the draft; allocate its ID only when the rules will be sent. */
export function captureSandboxPreferences(config: Readonly<Record<string, unknown>>, source: AgentHostSandboxSettingsSource, connectionKind: AgentHostClientConnectionKind | undefined): (() => Promise<SandboxPreferences>) | undefined {
	const preferences = readSandboxPreferences(config);
	if (!preferences) {
		return undefined;
	}
	const { policy, userSettings: _userSettings, ...rules } = preferences;
	const resource = source.resource;
	return async () => ({
		...(Object.keys(rules).length ? { userSettings: [{ source: await source.resolve(resource, connectionKind), rules }] } : {}),
		...(policy ? { policy } : {}),
	});
}

export async function resolveInitialSandboxConfig(configuration: IConfigurationService, provider: string, connectionKind: AgentHostClientConnectionKind | undefined, source: AgentHostSandboxSettingsSource): Promise<Record<string, unknown>> {
	const config = getInitialSandboxConfig(configuration, provider, connectionKind);
	const resolve = captureSandboxPreferences(config, source, connectionKind);
	if (resolve) {
		config[SessionConfigKey.SandboxPreferences] = await resolve();
	}
	return config;
}

function readPersonalValue(configuration: IConfigurationService, id: string, connectionKind: AgentHostClientConnectionKind | undefined): unknown {
	const setting = configuration.inspect<unknown>(id);
	if (connectionKind === AgentHostClientConnectionKind.RemoteExtensionHost && setting.userRemoteValue !== undefined) {
		return setting.userRemoteValue;
	}
	const key = getSandboxRuleKey(id);
	if ((key?.startsWith('fileSystem.') || key === AgentHostSandboxKey.AdvancedRuntime) && connectionKind !== AgentHostClientConnectionKind.Local) {
		return undefined;
	}
	return setting.userLocalValue !== undefined ? setting.userLocalValue : setting.applicationValue;
}

function readPersonalRules(configuration: IConfigurationService, connectionKind: AgentHostClientConnectionKind | undefined, settingId?: string): SandboxRules {
	const preferences: Record<string, unknown> = {};
	for (const id of settingId ? [settingId] : [...Object.keys(sandboxSettingIdToAgentHostKey), AgentSandboxSettingId.AgentSandboxCredentialEnvVars]) {
		const key = getSandboxRuleKey(id);
		if (!key) {
			continue;
		}
		const value = readPersonalValue(configuration, id, connectionKind);
		if (value !== undefined) {
			preferences[key] = key === AgentHostSandboxKey.MaskedCredentials ? { envVars: value ?? {} } : value;
		}
	}
	return readSandboxPreferences({ [SessionConfigKey.SandboxPreferences]: preferences })!;
}

const sandboxPolicySettingIds = [...Object.keys(sandboxSettingIdToAgentHostKey), AgentSandboxSettingId.AgentSandboxCredentialEnvVars];

/** The sandbox values VS Code policy sets. Unlike personal values, they apply to every host kind. */
export function readSandboxPolicy(configuration: IConfigurationService): SandboxPolicyRules {
	const policy: Record<string, unknown> = {};
	for (const id of sandboxPolicySettingIds) {
		const value = configuration.inspect<unknown>(id).policyValue;
		if (value === undefined) {
			continue;
		}
		const key = id === AgentSandboxSettingId.AgentSandboxCredentialEnvVars ? AgentHostSandboxKey.MaskedCredentials : sandboxSettingIdToAgentHostKey[id];
		policy[key] = key === AgentHostSandboxKey.MaskedCredentials ? { envVars: value ?? {} }
			: key === AgentHostSandboxKey.Enabled && (typeof value === 'boolean' || value === AgentSandboxEnabledValue.On || value === AgentSandboxEnabledValue.Off) ? normalizeAgentSandboxEnabledValue(value as AgentSandboxEnabledSettingValue)
				: value;
	}
	return readSandboxPreferences({ [SessionConfigKey.SandboxPreferences]: { policy } })?.policy ?? {};
}

/** Whether a configuration change may change {@link readSandboxPolicy}. */
export function affectsSandboxSettings(event: IConfigurationChangeEvent): boolean {
	return sandboxPolicySettingIds.some(id => event.affectsConfiguration(id));
}

/**
 * Reconcile only the submitting profile, or only one explicitly edited setting, and replace the chat's VS Code policy
 * part. Enablement belongs to the chat; a policy's enablement is only its default.
 */
export async function getSandboxSettingsUpdate(configuration: IConfigurationService, source: AgentHostSandboxSettingsSource, connectionKind: AgentHostClientConnectionKind | undefined, current: Readonly<Record<string, unknown>>, settingId?: string): Promise<Record<string, unknown> | undefined> {
	const enablementOnly = settingId === AgentSandboxSettingId.AgentSandboxEnabled;
	const key = settingId === undefined || enablementOnly ? undefined : getSandboxRuleKey(settingId);
	if (settingId !== undefined && !enablementOnly && !key) {
		return undefined;
	}
	const stored = readSandboxPreferences(current);
	// A chat without its own preferences keeps the values windows write for the whole host.
	if (!stored) {
		return undefined;
	}
	const policy = readSandboxPolicy(configuration);
	// The enablement setting is never a rule; changing it can only change the policy part.
	if (enablementOnly) {
		return equals(stored.policy ?? {}, policy) ? undefined : { [SessionConfigKey.SandboxPreferences]: { update: { policy } } };
	}
	const rules = readPersonalRules(configuration, connectionKind, settingId);
	if (!stored.userSettings?.length && !Object.keys(rules).length && equals(stored.policy ?? {}, policy)) {
		return undefined;
	}
	const layer = { source: await source.resolve(source.resource, connectionKind), rules };
	return equals(stored, withSandboxPolicy(updateSandboxSettingsLayer(stored, layer, key), policy)) ? undefined
		: { [SessionConfigKey.SandboxPreferences]: { update: { ...layer, ...(key ? { key } : {}), policy } } };
}

/** Whether the host keeps sandbox rules for each chat. An older host applies its own sandbox settings instead. */
export function supportsChatSandboxPreferences(schema: SessionConfigSchema | undefined): boolean {
	const property = schema?.properties[SessionConfigKey.SandboxPreferences];
	return !!property?.chatMutable && !property.readOnly && !!property.properties?.userSettings && !!property.properties.update;
}

/** Omits the sandbox values an older host can't apply, so it starts the chat with its own sandbox settings. */
export function withSupportedSandboxConfig(schema: SessionConfigSchema, config: Readonly<Record<string, unknown>>): Record<string, unknown> {
	const result = { ...config };
	if (!supportsChatSandboxPreferences(schema)) {
		delete result[SessionConfigKey.SandboxPreferences];
	}
	const enabled = schema.properties[SessionConfigKey.SandboxEnabled];
	if (!enabled || enabled.readOnly) {
		delete result[SessionConfigKey.SandboxEnabled];
	}
	return result;
}
