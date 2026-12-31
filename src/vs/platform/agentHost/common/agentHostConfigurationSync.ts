/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../base/common/network.js';
import { ArtifactIntegrationsSettingId } from '../../artifactIntegrations/common/artifactIntegration.js';
import { ChatAIDisabledSettingId } from '../../chat/common/chatSettings.js';
import { IConfigurationChangeEvent, IConfigurationService, IConfigurationValue } from '../../configuration/common/configuration.js';
import { AgentHostConfigurationSyncScope, Extensions as ConfigurationExtensions, IAgentHostConfigurationSync, IConfigurationPropertySchema, IConfigurationRegistry } from '../../configuration/common/configurationRegistry.js';
import { Registry } from '../../registry/common/platform.js';
import { USER_LOCAL_AND_REMOTE_SETTINGS } from '../../request/common/request.js';
import { AgentHostResourceIdentity, LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from './agentHostResourceService.js';
import { AgentHostNextActionPredictionEnabledConfigKey } from './agentHostSchema.js';
import { AgentMergeSettingId } from './agentMerge.js';
import { AGENT_HOST_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_CONFIG_KEY } from './automationConfig.js';

function getRegistry(): IConfigurationRegistry {
	return Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
}

/**
 * The schema a setting was registered with, looked up in both the visible and
 * the excluded buckets — settings hidden with `included: false` still mirror.
 */
function getPropertySchema(settingId: string): IConfigurationPropertySchema | undefined {
	const registry = getRegistry();
	return registry.getConfigurationProperties()[settingId] ?? registry.getExcludedConfigurationProperties()[settingId];
}

/** Whether `value` conforms to a JSON-schema `type` declaration. */
function matchesSchemaType(value: unknown, type: IConfigurationPropertySchema['type']): boolean {
	if (type === undefined) {
		return true;
	}
	if (Array.isArray(type)) {
		return type.some(candidate => matchesSchemaType(value, candidate));
	}
	switch (type) {
		case 'boolean': return typeof value === 'boolean';
		case 'string': return typeof value === 'string';
		case 'number': return typeof value === 'number';
		case 'integer': return typeof value === 'number' && Number.isInteger(value);
		case 'array': return Array.isArray(value);
		case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
		case 'null': return value === null;
		default: return true;
	}
}

/**
 * Resolves the *globally-scoped* value of `settingId`, ignoring any workspace or
 * folder value.
 *
 * The agent host root config is shared by every window connected to a host, so
 * forwarding a workspace value would let one window's workspace settings leak
 * into unrelated windows on a last-writer-wins basis. Resolution order mirrors
 * the platform's own precedence for the layers we keep — policy overrides
 * everything, then user (local merged with remote), then application.
 *
 * A layer whose value does not conform to the setting's declared `type` is
 * skipped, so a malformed `settings.json` entry falls through to the next layer
 * and ultimately to the registered default rather than being mirrored verbatim.
 * This mirrors how `AgentConfigurationService.getEffectiveValue` skips layers
 * that fail schema validation on the host side.
 */
export function getGlobalConfigurationValue<T>(configurationService: IConfigurationService, settingId: string): T | undefined {
	return getLayeredConfigurationValue<T>(configurationService, settingId, inspected => [inspected.policyValue, inspected.userValue, inspected.applicationValue]);
}

/**
 * Resolves the first of the `layers` values of `settingId` that conforms to the
 * setting's declared `type`, falling back to its default.
 */
function getLayeredConfigurationValue<T>(configurationService: IConfigurationService, settingId: string, layers: (inspected: IConfigurationValue<T>) => readonly (T | undefined)[]): T | undefined {
	const inspected = configurationService.inspect<T>(settingId);
	const property = getPropertySchema(settingId);
	for (const value of layers(inspected)) {
		if (value !== undefined && matchesSchemaType(value, property?.type)) {
			return value;
		}
	}
	// Hidden experimental settings participate in the default-configuration model.
	// Other settings hidden with `included: false` have no entry there, so fall
	// back to their declared default.
	return inspected.defaultValue ?? property?.default as T | undefined;
}

const UseLocalProxyConfigurationSettingId = 'http.useLocalProxyConfiguration';

/**
 * Whether the remote of a {@link AgentHostConfigurationSyncTarget.RemoteExtensionHost}
 * target uses this client's proxy configuration. Like for the remote extension
 * host, that is the remote machine's `http.useLocalProxyConfiguration`, which
 * defaults to whether the server uses the host's proxy (`--use-host-proxy`).
 */
function usesLocalProxyConfiguration(configurationService: IConfigurationService, useHostProxy: boolean): boolean {
	const { policyValue, userRemoteValue } = configurationService.inspect<boolean>(UseLocalProxyConfigurationSettingId);
	return [policyValue, userRemoteValue].find(value => typeof value === 'boolean') ?? useHostProxy;
}

/**
 * Inspects the configured application-wide value of `settingId`, excluding the
 * registered default and workspace/folder layers.
 */
export function inspectValue<T>(configurationService: IConfigurationService, settingId: string): readonly [value: T, source: 'policyValue' | 'userValue' | 'applicationValue'] | undefined {
	const inspected = configurationService.inspect<T>(settingId);
	const property = getPropertySchema(settingId);
	const values = [
		['policyValue', inspected.policyValue],
		['userValue', inspected.userValue],
		['applicationValue', inspected.applicationValue],
	] as const;
	for (const [source, value] of values) {
		if (value !== undefined && matchesSchemaType(value, property?.type)) {
			return [value, source];
		}
	}
	return undefined;
}

/**
 * A setting that declares {@link IAgentHostConfigurationSync}, paired with the
 * setting id it was declared on.
 */
export interface IAgentHostConfigurationSyncEntry {
	readonly settingId: string;
	readonly sync: IAgentHostConfigurationSync;
}

export const enum AgentHostConfigurationSyncTarget {
	Local,
	RemoteExtensionHost,
	Remote,
}

export function getAgentHostConfigurationSyncTarget(identity: AgentHostResourceIdentity): AgentHostConfigurationSyncTarget {
	if (identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
		return AgentHostConfigurationSyncTarget.Local;
	}
	return identity.startsWith(`${Schemas.vscodeRemote}://`)
		? AgentHostConfigurationSyncTarget.RemoteExtensionHost
		: AgentHostConfigurationSyncTarget.Remote;
}

function includesTarget(scope: AgentHostConfigurationSyncScope | undefined, target: AgentHostConfigurationSyncTarget): boolean {
	switch (scope ?? AgentHostConfigurationSyncScope.All) {
		case AgentHostConfigurationSyncScope.All:
			return true;
		case AgentHostConfigurationSyncScope.Local:
			return target === AgentHostConfigurationSyncTarget.Local;
		case AgentHostConfigurationSyncScope.Ambient:
			return target === AgentHostConfigurationSyncTarget.Local || target === AgentHostConfigurationSyncTarget.RemoteExtensionHost;
	}
}

/**
 * Returns every setting that declares agent-host mirroring and applies to a host
 * of this target kind.
 */
export function getAgentHostConfigurationSyncEntries(target: AgentHostConfigurationSyncTarget): IAgentHostConfigurationSyncEntry[] {
	const entries: IAgentHostConfigurationSyncEntry[] = [];
	for (const [settingId, sync] of getRegistry().getAgentHostSyncConfigurations()) {
		if (!includesTarget(sync.scope, target)) {
			continue;
		}
		entries.push({ settingId, sync });
	}
	return entries;
}

/**
 * Reads the current globally-scoped value for `entry` and maps it through the
 * entry's transform, producing the single-key patch to merge into the agent
 * host's root config.
 *
 * @param useHostProxy For a {@link AgentHostConfigurationSyncTarget.RemoteExtensionHost}
 * target, whether its server uses the host's proxy (`--use-host-proxy`).
 */
export function resolveAgentHostConfigurationSyncValue(configurationService: IConfigurationService, entry: IAgentHostConfigurationSyncEntry, target = AgentHostConfigurationSyncTarget.Local, useHostProxy = false): unknown {
	if (entry.settingId === AgentMergeSettingId.Enabled && getGlobalConfigurationValue(configurationService, ArtifactIntegrationsSettingId) === true) {
		return false;
	}
	// With AI features disabled, the host predicts nothing for chats it keeps running.
	if (entry.sync.key === AgentHostNextActionPredictionEnabledConfigKey && getGlobalConfigurationValue(configurationService, ChatAIDisabledSettingId) === true) {
		return false;
	}
	if (entry.sync.key === AGENT_HOST_GITHUB_ENVIRONMENT_AUTOMATIONS_ENABLED_CONFIG_KEY) {
		// Sharing a host's Automations needs this machine's explicit choice. An experiment treatment only changes the default.
		return inspectValue(configurationService, entry.settingId)?.[0] === true;
	}
	const value = target === AgentHostConfigurationSyncTarget.RemoteExtensionHost && USER_LOCAL_AND_REMOTE_SETTINGS.includes(entry.settingId) && !usesLocalProxyConfiguration(configurationService, useHostProxy)
		// Like the remote extension host, use the remote machine's value. A remote window rescopes these settings to
		// the remote machine only once it knows the remote environment, so until then the user value is this machine's.
		? getLayeredConfigurationValue(configurationService, entry.settingId, inspected => [inspected.policyValue, inspected.userRemoteValue])
		: getGlobalConfigurationValue(configurationService, entry.settingId);
	return entry.sync.transform ? entry.sync.transform(value) : value;
}

/** Whether a configuration change affects the value mirrored for `entry`, also through a setting that value depends on. */
export function affectsAgentHostConfigurationSyncValue(e: IConfigurationChangeEvent, entry: IAgentHostConfigurationSyncEntry): boolean {
	return e.affectsConfiguration(entry.settingId)
		|| (entry.settingId === AgentMergeSettingId.Enabled && e.affectsConfiguration(ArtifactIntegrationsSettingId))
		|| (entry.sync.key === AgentHostNextActionPredictionEnabledConfigKey && e.affectsConfiguration(ChatAIDisabledSettingId))
		|| (USER_LOCAL_AND_REMOTE_SETTINGS.includes(entry.settingId) && e.affectsConfiguration(UseLocalProxyConfigurationSettingId));
}

/**
 * Renders a mirrored value for logging, redacting anything that could carry
 * user content. Mirrored settings are registry-driven and may hold paths or
 * arbitrary strings, so only closed-set values (booleans, numbers, and declared
 * enum members) are printed verbatim.
 */
export function formatAgentHostConfigurationSyncValueForLog(settingId: string, value: unknown): string {
	if (typeof value === 'boolean' || typeof value === 'number') {
		return String(value);
	}
	const property = getPropertySchema(settingId);
	if (typeof value === 'string' && property?.enum?.includes(value)) {
		return value;
	}
	return `<${Array.isArray(value) ? 'array' : typeof value}>`;
}

/**
 * Builds the full root-config patch mirroring every applicable setting. Used on
 * connect and reconnect, where the host may be a freshly restarted process that
 * has none of these values.
 *
 * @param useHostProxy For a {@link AgentHostConfigurationSyncTarget.RemoteExtensionHost}
 * target, whether its server uses the host's proxy (`--use-host-proxy`).
 */
export function resolveAgentHostConfigurationSyncPatch(configurationService: IConfigurationService, target: AgentHostConfigurationSyncTarget, useHostProxy = false): Record<string, unknown> {
	const patch: Record<string, unknown> = {};
	for (const entry of getAgentHostConfigurationSyncEntries(target)) {
		const value = resolveAgentHostConfigurationSyncValue(configurationService, entry, target, useHostProxy);
		// A setting with no value in any global layer and no registered default has
		// nothing to mirror; leave the key absent so a previously stored host value
		// is preserved rather than clobbered with `undefined`.
		if (value !== undefined) {
			addAgentHostConfigurationSyncValue(configurationService, patch, entry, value);
		}
	}
	return patch;
}

/**
 * Writes a mirrored `value` for `entry` into `patch`, including any
 * {@link IAgentHostConfigurationSync.derivedKeys}. Returns the keys written.
 */
export function addAgentHostConfigurationSyncValue(configurationService: IConfigurationService, patch: Record<string, unknown>, entry: IAgentHostConfigurationSyncEntry, value: unknown): string[] {
	patch[entry.sync.key] = value;
	const keys = [entry.sync.key];
	if (entry.sync.derivedKeys) {
		const { policyValue } = configurationService.inspect(entry.settingId);
		for (const [key, derive] of Object.entries(entry.sync.derivedKeys)) {
			const derived = derive(value, policyValue);
			if (derived !== undefined) {
				patch[key] = derived;
				keys.push(key);
			}
		}
	}
	return keys;
}
