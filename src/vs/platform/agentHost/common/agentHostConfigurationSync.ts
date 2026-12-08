/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../base/common/network.js';
import { ArtifactIntegrationsSettingId } from '../../artifactIntegrations/common/artifactIntegration.js';
import { ChatAIDisabledSettingId } from '../../chat/common/chatSettings.js';
import { getConfigurationValue, IConfigurationService, IConfigurationValue } from '../../configuration/common/configuration.js';
import { AgentHostConfigurationSyncScope, ConfigurationScope, Extensions as ConfigurationExtensions, IAgentHostConfigurationSync, IConfigurationPropertySchema, IConfigurationRegistry } from '../../configuration/common/configurationRegistry.js';
import { Registry } from '../../registry/common/platform.js';
import { AgentHostResourceIdentity, LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from './agentHostResourceService.js';
import { AgentMergeSettingId } from './agentMerge.js';
import type { IAgentHostConfiguredValue } from './agentHostSchema.js';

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
 * everything, then user (local merged with remote), then application. Hidden
 * application-scoped settings ignore profile values that the platform filters out.
 *
 * A layer whose value does not conform to the setting's declared `type` is
 * skipped, so a malformed `settings.json` entry falls through to the next layer
 * and ultimately to the registered default rather than being mirrored verbatim.
 * This mirrors how `AgentConfigurationService.getEffectiveValue` skips layers
 * that fail schema validation on the host side.
 */
export function getGlobalConfigurationValue<T>(configurationService: IConfigurationService, settingId: string): T | undefined {
	const inspected = configurationService.inspect<T>(settingId);
	const property = getPropertySchema(settingId);
	const configured = getExplicitGlobalConfigurationValue(configurationService, settingId, inspected, property);
	if (configured) {
		return configured[0];
	}
	// Hidden experimental settings participate in the default-configuration model.
	// Other settings hidden with `included: false` have no entry there, so fall
	// back to their declared default.
	return inspected.defaultValue ?? property?.default as T | undefined;
}

/**
 * Inspects the configured application-wide value of `settingId`, excluding the
 * registered default and workspace/folder layers.
 */
export function inspectValue<T>(configurationService: IConfigurationService, settingId: string): readonly [value: T, source: 'policyValue' | 'userValue' | 'applicationValue'] | undefined {
	const inspected = configurationService.inspect<T>(settingId);
	const property = getPropertySchema(settingId);
	return getExplicitGlobalConfigurationValue(configurationService, settingId, inspected, property);
}

function getExplicitGlobalConfigurationValue<T>(configurationService: IConfigurationService, settingId: string, inspected: IConfigurationValue<T>, property: IConfigurationPropertySchema | undefined): readonly [value: T, source: 'policyValue' | 'userValue' | 'applicationValue'] | undefined {
	// Inspection exposes raw profile values even when application scope filters them out.
	const hiddenApplicationSetting = property?.included === false && property.scope === ConfigurationScope.APPLICATION;
	const data = hiddenApplicationSetting ? configurationService.getConfigurationData() : null;
	const local = data ? getConfigurationValue<T>(data.userLocal.contents, settingId) : undefined;
	const remote = data ? getConfigurationValue<T>(data.userRemote.contents, settingId) : undefined;
	const userValue = data ? (remote !== undefined ? remote : local) : inspected.userValue;
	const applicationValue = data ? getConfigurationValue<T>(data.application.contents, settingId) : inspected.applicationValue;
	const values = [
		['policyValue', inspected.policyValue],
		['userValue', userValue],
		['applicationValue', applicationValue],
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
 */
export function resolveAgentHostConfigurationSyncValue(configurationService: IConfigurationService, entry: IAgentHostConfigurationSyncEntry): unknown {
	if (entry.settingId === AgentMergeSettingId.Enabled && getGlobalConfigurationValue(configurationService, ArtifactIntegrationsSettingId) === true) {
		return false;
	}
	if (entry.sync.offWhenAIFeaturesDisabled && configurationService.getValue(ChatAIDisabledSettingId) === true) {
		return entry.sync.configuredOnly ? { value: false } : false;
	}
	if (entry.sync.configuredOnly) {
		const configured = inspectValue(configurationService, entry.settingId);
		return configured && configured[0] !== null ? { value: entry.sync.transform ? entry.sync.transform(configured[0]) : configured[0] } : {};
	}
	const value = getGlobalConfigurationValue(configurationService, entry.settingId);
	return entry.sync.transform ? entry.sync.transform(value) : value;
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
 */
export function resolveAgentHostConfigurationSyncPatch(configurationService: IConfigurationService, target: AgentHostConfigurationSyncTarget): Record<string, unknown> {
	const patch: Record<string, unknown> = {};
	for (const entry of getAgentHostConfigurationSyncEntries(target)) {
		const value = resolveAgentHostConfigurationSyncValue(configurationService, entry);
		// A setting with no value in any global layer and no registered default has
		// nothing to mirror; leave the key absent so a previously stored host value
		// is preserved rather than clobbered with `undefined`. The same goes for a
		// `configuredOnly` setting this window doesn't set, since another window on
		// the same host may have set it. A change in this window still clears it.
		if (value !== undefined && !(entry.sync.configuredOnly && (value as IAgentHostConfiguredValue<unknown>).value === undefined)) {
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
