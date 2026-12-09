/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../nls.js';
import { AgentNetworkDomainSettingId } from '../../networkFilter/common/settings.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId, type IAgentSandboxMaskedCredentials, type IAgentSandboxFileSystemSetting, type IAgentSandboxUserConfiguredPaths } from '../../sandbox/common/settings.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from './agent.js';
import { createSchema, schemaProperty } from './agentHostSchema.js';
import { SessionConfigKey } from './sessionConfigKeys.js';
import type { SessionConfigPropertySchema, SessionConfigSchema } from './state/protocol/commands.js';

/** The host baseline and assigned profile. `sandbox` is what windows of earlier versions write for the whole host; only chats without their own sandbox preferences use it. */
export const enum AgentHostSandboxConfigKey {
	Sandbox = 'sandbox',
	SandboxDefaults = 'sandboxDefaults',
	SandboxProfile = 'sandboxProfile',
	SandboxForAutomations = 'sandboxForAutomations',
}

/**
 * Well-known sub-keys inside the agent host's `sandbox` object. These are
 * intentionally a flat, prefix-free namespace owned by the agent host —
 * distinct from the workbench's `chat.agent.sandbox.*` setting IDs.
 */
export const enum AgentHostSandboxKey {
	Enabled = 'enabled',
	AllowNetwork = 'allowNetwork',
	AllowLocalNetwork = 'allowLocalNetwork',
	AllowUnsandboxedCommands = 'allowUnsandboxedCommands',
	SandboxMcpServers = 'sandboxMcpServers',
	SandboxLspServers = 'sandboxLspServers',
	AuthenticateGit = 'authenticateGit',
	AuthenticateGh = 'authenticateGh',
	MaskedCredentials = 'credentials',
	AllowDevToolAccess = 'allowDevToolAccess',
	AddCurrentWorkingDirectory = 'addCurrentWorkingDirectory',
	UserConfiguredPaths = 'fileSystem.userConfiguredPaths',
	LinuxFileSystem = 'fileSystem.linux',
	MacFileSystem = 'fileSystem.mac',
	WindowsFileSystem = 'fileSystem.windows',
	AdvancedRuntime = 'advanced.runtime',
	AllowedNetworkDomains = 'allowedNetworkDomains',
	DeniedNetworkDomains = 'deniedNetworkDomains',
}

/** Shape of the persisted/forwarded `sandbox` object. */
export type ISandboxConfigValue = Partial<{
	[AgentHostSandboxKey.Enabled]: AgentSandboxEnabledValue;
	[AgentHostSandboxKey.AllowNetwork]: boolean;
	[AgentHostSandboxKey.AllowLocalNetwork]: boolean;
	[AgentHostSandboxKey.AllowUnsandboxedCommands]: boolean;
	[AgentHostSandboxKey.SandboxMcpServers]: boolean;
	[AgentHostSandboxKey.SandboxLspServers]: boolean;
	[AgentHostSandboxKey.AuthenticateGit]: boolean;
	[AgentHostSandboxKey.AuthenticateGh]: boolean;
	[AgentHostSandboxKey.MaskedCredentials]: IAgentSandboxMaskedCredentials;
	[AgentHostSandboxKey.AllowDevToolAccess]: boolean;
	[AgentHostSandboxKey.AddCurrentWorkingDirectory]: boolean;
	[AgentHostSandboxKey.UserConfiguredPaths]: IAgentSandboxUserConfiguredPaths;
	[AgentHostSandboxKey.LinuxFileSystem]: IAgentSandboxFileSystemSetting;
	[AgentHostSandboxKey.MacFileSystem]: IAgentSandboxFileSystemSetting;
	[AgentHostSandboxKey.WindowsFileSystem]: IAgentSandboxFileSystemSetting;
	[AgentHostSandboxKey.AdvancedRuntime]: Record<string, unknown>;
	[AgentHostSandboxKey.AllowedNetworkDomains]: string[];
	[AgentHostSandboxKey.DeniedNetworkDomains]: string[];
}>;

/** A copy of a client's sandbox profile, assigned to an agent host. */
export interface ISandboxProfileAssignment {
	readonly id: string;
	readonly name: string;
	readonly sandbox: ISandboxConfigValue;
	readonly updatedAt?: number;
}

/** Protocol schema of one set of sandbox values, shared by the root values and each profile. */
const sandboxValueSchema: SessionConfigPropertySchema = {
	type: 'object',
	title: localize('agentHost.config.sandbox.title', "Agent Sandbox"),
	properties: {
		[AgentHostSandboxKey.Enabled]: {
			type: 'string',
			title: localize('agentHost.config.sandbox.enabled.title', "Sandbox Enabled"),
			enum: [AgentSandboxEnabledValue.Off, AgentSandboxEnabledValue.On],
		},
		[AgentHostSandboxKey.AllowNetwork]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.allowNetwork.title', "Allow Network"),
		},
		[AgentHostSandboxKey.AllowLocalNetwork]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.allowLocalNetwork.title', "Allow Local Network"),
		},
		[AgentHostSandboxKey.AllowUnsandboxedCommands]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.allowUnsandboxedCommands.title', "Allow Unsandboxed Commands"),
		},
		[AgentHostSandboxKey.SandboxMcpServers]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.sandboxMcpServers.title', "Sandbox MCP Servers"),
		},
		[AgentHostSandboxKey.SandboxLspServers]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.sandboxLspServers.title', "Sandbox LSP Servers"),
		},
		[AgentHostSandboxKey.AuthenticateGit]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.authenticateGit.title', "Authenticate git"),
		},
		[AgentHostSandboxKey.AuthenticateGh]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.authenticateGh.title', "Authenticate gh"),
		},
		[AgentHostSandboxKey.MaskedCredentials]: {
			type: 'object',
			title: localize('agentHost.config.sandbox.maskedEnvironmentVariables.title', "Masked environment variables"),
			properties: {
				envVars: {
					type: 'object',
					title: localize('agentHost.config.sandbox.credentials.envVars.title', "Environment Variables"),
					description: localize('agentHost.config.sandbox.credentials.envVars.description', "Maps environment variable names to objects with an injectHosts array of HTTPS destinations. Destination patterns are validated by the runtime."),
					additionalProperties: {
						type: 'object',
						title: localize('agentHost.config.sandbox.credentials.envVars.entry.title', "Environment Variable"),
						properties: {
							injectHosts: {
								type: 'array',
								title: localize('agentHost.config.sandbox.credentials.injectHosts.title', "Injection Hosts"),
								items: { type: 'string', title: localize('agentHost.config.sandbox.credentials.injectHosts.item.title', "Host") },
							},
						},
						required: ['injectHosts'],
					},
				},
			},
		},
		[AgentHostSandboxKey.AllowDevToolAccess]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.allowDevToolAccess.title', "Allow Dev Tool Access"),
		},
		[AgentHostSandboxKey.AddCurrentWorkingDirectory]: {
			type: 'boolean',
			title: localize('agentHost.config.sandbox.addCurrentWorkingDirectory.title', "Add Current Working Directory"),
		},
		[AgentHostSandboxKey.LinuxFileSystem]: {
			type: 'object',
			title: localize('agentHost.config.sandbox.linuxFileSystem.title', "Linux Sandbox Filesystem"),
		},
		[AgentHostSandboxKey.UserConfiguredPaths]: {
			type: 'object',
			title: localize('agentHost.config.sandbox.userConfiguredPaths.title', "User-Configured Paths"),
			properties: {
				readwritePaths: {
					type: 'array',
					title: localize('agentHost.config.sandbox.readwritePaths.title', "Read/Write"),
					items: { type: 'string', title: localize('agentHost.config.sandbox.path.title', "Path") },
				},
				readonlyPaths: {
					type: 'array',
					title: localize('agentHost.config.sandbox.readonlyPaths.title', "Read-Only"),
					items: { type: 'string', title: localize('agentHost.config.sandbox.path.title', "Path") },
				},
				deniedPaths: {
					type: 'array',
					title: localize('agentHost.config.sandbox.deniedPaths.title', "Denied"),
					items: { type: 'string', title: localize('agentHost.config.sandbox.path.title', "Path") },
				},
			},
		},
		[AgentHostSandboxKey.MacFileSystem]: {
			type: 'object',
			title: localize('agentHost.config.sandbox.macFileSystem.title', "macOS Sandbox Filesystem"),
		},
		[AgentHostSandboxKey.WindowsFileSystem]: {
			type: 'object',
			title: localize('agentHost.config.sandbox.windowsFileSystem.title', "Windows Sandbox Filesystem"),
		},
		[AgentHostSandboxKey.AdvancedRuntime]: {
			type: 'object',
			title: localize('agentHost.config.sandbox.advancedRuntime.title', "Advanced Sandbox Runtime"),
		},
		[AgentHostSandboxKey.AllowedNetworkDomains]: {
			type: 'array',
			title: localize('agentHost.config.sandbox.allowedDomains.title', "Allowed Network Domains"),
			items: { type: 'string', title: localize('agentHost.config.sandbox.allowedDomains.item.title', "Domain") },
		},
		[AgentHostSandboxKey.DeniedNetworkDomains]: {
			type: 'array',
			title: localize('agentHost.config.sandbox.deniedDomains.title', "Denied Network Domains"),
			items: { type: 'string', title: localize('agentHost.config.sandbox.deniedDomains.item.title', "Domain") },
		},
	},
};


const policyProperties = { ...sandboxValueSchema.properties };
const pathLists = Object.fromEntries(['allowRead', 'allowWrite', 'denyRead', 'denyWrite'].map(key => [key, { type: 'array' as const, title: key, items: { type: 'string' as const, title: key } }]));
for (const key of [AgentHostSandboxKey.LinuxFileSystem, AgentHostSandboxKey.MacFileSystem, AgentHostSandboxKey.WindowsFileSystem]) {
	policyProperties[key] = { ...policyProperties[key], properties: pathLists };
}
const preferenceProperties = { ...policyProperties };
delete preferenceProperties[AgentHostSandboxKey.Enabled];

export type SandboxRules = Omit<ISandboxConfigValue, AgentHostSandboxKey.Enabled>;

/** Values set by VS Code policy. Unlike other rules, they may include enablement, which becomes the chat's default. */
export type SandboxPolicyRules = ISandboxConfigValue;

/** A client's effective values that differ from the host baseline. Enablement here is a default, below a host profile, policy and the chat's own selection. */
export type SandboxLayerRules = ISandboxConfigValue;

export interface ISandboxSettingsLayer {
	readonly source: string;
	readonly rules: SandboxLayerRules;
}

export type SandboxPreferences = SandboxRules & {
	readonly userSettings?: readonly ISandboxSettingsLayer[];
	/** Applied above the chat's rules, its User Settings layers and an assigned host sandbox profile. */
	readonly policy?: SandboxPolicyRules;
};

const ruleSchema = schemaProperty<SandboxRules>({ type: 'object', title: localize('agentHost.config.sandboxRules', "Sandbox Rules"), properties: preferenceProperties });
const layerRuleSchema = schemaProperty<SandboxLayerRules>({ type: 'object', title: localize('agentHost.config.sandboxRules', "Sandbox Rules"), properties: policyProperties });
const policySchema = schemaProperty<SandboxPolicyRules>({ type: 'object', title: localize('agentHost.config.sandboxPolicy', "VS Code Policy"), properties: policyProperties });
const userSettingsLayer: SessionConfigPropertySchema = {
	type: 'object',
	title: localize('agentHost.config.sandboxUserSettings', "User Sandbox Settings"),
	properties: {
		source: { type: 'string', title: localize('agentHost.config.sandboxSettingsSource', "Settings Source") },
		rules: layerRuleSchema.protocol,
	},
	required: ['source', 'rules'],
};

/**
 * Either replaces the submitting profile's layer (`source` with `rules`), or, without them, changes only the policy part.
 * `policy`, when present, replaces the chat's policy part; `{}` removes it.
 */
const userSettingsUpdate = schemaProperty<Partial<ISandboxSettingsLayer> & { readonly key?: keyof SandboxLayerRules; readonly policy?: SandboxPolicyRules }>({
	...userSettingsLayer,
	properties: {
		...userSettingsLayer.properties,
		key: { type: 'string', title: localize('agentHost.config.editedSandboxSetting', "Edited Setting") },
		policy: policySchema.protocol,
	},
	required: [],
});

export const sandboxPreferencesProperty = schemaProperty<SandboxPreferences>({
	type: 'object',
	title: localize('agentHost.config.sandboxPreferences', "Chat Sandbox Preferences"),
	properties: {
		...preferenceProperties,
		userSettings: { type: 'array', title: userSettingsLayer.title, items: userSettingsLayer },
		policy: policySchema.protocol,
		update: userSettingsUpdate.protocol,
	},
	chatMutable: true,
	sessionMutable: true,
});

/** One Automation's sandbox settings for its runs: a client's User Settings layer and VS Code policy part, without a chat's own rules. */
const automationSandboxEntry: SessionConfigPropertySchema = {
	type: 'object',
	title: localize('agentHost.config.automationSandbox', "Automation Sandbox Settings"),
	properties: {
		userSettings: { type: 'array', title: userSettingsLayer.title, items: userSettingsLayer },
		policy: policySchema.protocol,
	},
};
/**
 * Schema for the host's sandbox baseline and its optional assigned profile.
 *
 * The workbench normalizes boolean enablement at creation. Legacy per-OS
 * filesystem keys serve the terminal engine; Copilot uses only UserConfiguredPaths.
 *
 * The assigned profile is a copy of a client's profile, so every client
 * connected to the host sees it and new sessions use it; the last write wins.
 * See {@link resolveRootSandboxConfig}.
 */
export const sandboxConfigSchema = createSchema({
	[AgentHostSandboxConfigKey.Sandbox]: schemaProperty<ISandboxConfigValue>(sandboxValueSchema),
	[AgentHostSandboxConfigKey.SandboxDefaults]: schemaProperty<ISandboxConfigValue>(sandboxValueSchema),
	// No property is required: `{}` is how a client clears the assignment, because root config changes cannot remove keys.
	[AgentHostSandboxConfigKey.SandboxProfile]: schemaProperty<Partial<ISandboxProfileAssignment>>({
		type: 'object',
		title: localize('agentHost.config.sandboxProfile.title', "Sandbox Profile"),
		properties: {
			id: { type: 'string', title: localize('agentHost.config.sandboxProfile.id.title', "ID") },
			name: { type: 'string', title: localize('agentHost.config.sandboxProfile.name.title', "Name") },
			sandbox: sandboxValueSchema,
			updatedAt: { type: 'number', title: localize('agentHost.config.sandboxProfile.updatedAt.title', "Updated At") },
		},
	}),
	// Keyed by Automation resource. Any client may write an entry, which replaces it; the host seeds a missing one from sandbox.
	[AgentHostSandboxConfigKey.SandboxForAutomations]: schemaProperty<Readonly<Record<string, SandboxPreferences>>>({
		type: 'object',
		title: localize('agentHost.config.sandboxForAutomations', "Automation Sandbox Settings"),
		additionalProperties: automationSandboxEntry,
	}),
});


function validValues(value: ISandboxConfigValue, properties: Readonly<Record<string, unknown>>): boolean {
	return Object.keys(value).every(key => Object.hasOwn(properties, key))
		&& (!value.credentials || (Object.keys(value.credentials).every(key => key === 'envVars')
			&& Object.values(value.credentials.envVars ?? {}).every(entry => Object.keys(entry).every(key => key === 'injectHosts'))));
}

function validRules(value: SandboxRules): boolean {
	return ruleSchema.validate(value) && validValues(value, preferenceProperties);
}

function validLayerRules(value: SandboxLayerRules): boolean {
	return layerRuleSchema.validate(value) && validValues(value, policyProperties);
}

function validPolicy(value: SandboxPolicyRules): boolean {
	return policySchema.validate(value) && validValues(value, policyProperties);
}

/** Unrecognized fields must not become SDK inputs, particularly inside credential injection rules. */
export function readSandboxPreferences(values: Readonly<Record<string, unknown>> | undefined): SandboxPreferences | undefined {
	const value = values?.[SessionConfigKey.SandboxPreferences];
	if (value === undefined) {
		return undefined;
	}
	if (sandboxPreferencesProperty.validate(value)) {
		const { userSettings, policy, ...rules } = value;
		if (validRules(rules) && (!policy || validPolicy(policy)) && (!userSettings || userSettings.every(layer => layer.source.length > 0 && validLayerRules(layer.rules)))) {
			return value;
		}
	}
	throw new Error(localize('agentHost.config.invalidSandboxPreferences', "Invalid chat sandbox preferences."));
}

/** Replaces the chat's policy part; an empty policy removes it. */
export function withSandboxPolicy(preferences: SandboxPreferences, policy: SandboxPolicyRules | undefined): SandboxPreferences {
	if (policy === undefined) {
		return preferences;
	}
	const { policy: _previous, ...rest } = preferences;
	return Object.keys(policy).length ? { ...rest, policy } : rest;
}

/** Replaces this profile's contribution without overwriting a deliberate chat choice or another profile's fallback. */
export function updateSandboxSettingsLayer(current: SandboxPreferences | undefined, layer: ISandboxSettingsLayer, key?: keyof SandboxLayerRules): SandboxPreferences {
	const { userSettings = [], ...rules } = current ?? {};
	const layers = userSettings.flatMap(existing => {
		if (existing.source !== layer.source) {
			return [existing];
		}
		const remaining = { ...existing.rules };
		if (!key) {
			return [];
		}
		delete remaining[key];
		return Object.keys(remaining).length ? [{ source: existing.source, rules: remaining }] : [];
	});
	if (Object.keys(layer.rules).length) {
		layers.push(layer);
	}
	return layers.length ? { ...rules, userSettings: layers } : rules;
}

/**
 * Materializes a client edit against the host's current chat state before the action is published or persisted.
 * With `policyOnly`, only the policy part changes; User Settings layers are kept as they are.
 */
export function applySandboxSettingsUpdate(config: Readonly<Record<string, unknown>>, current: Readonly<Record<string, unknown>>, policyOnly = false): SandboxPreferences | undefined {
	const value = config[SessionConfigKey.SandboxPreferences];
	if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'update')) {
		return undefined;
	}
	const update: unknown = Reflect.get(value, 'update');
	if (Object.keys(value).length !== 1 || !userSettingsUpdate.validate(update)
		|| (update.source === undefined ? update.rules !== undefined || update.key !== undefined || update.policy === undefined : !update.source || !update.rules || !validLayerRules(update.rules))
		|| (update.policy !== undefined && !validPolicy(update.policy))
		|| (update.key !== undefined && (!Object.hasOwn(policyProperties, update.key) || Object.keys(update.rules ?? {}).some(key => key !== update.key)))) {
		throw new Error(localize('agentHost.config.invalidSandboxPreferences', "Invalid chat sandbox preferences."));
	}
	const stored = readSandboxPreferences(current);
	if (policyOnly || !update.source || !update.rules) {
		return withSandboxPolicy(stored ?? {}, update.policy);
	}
	return withSandboxPolicy(updateSandboxSettingsLayer(stored, { source: update.source, rules: update.rules }, update.key), update.policy);
}

/** The source of an Automation entry the host seeded from the values windows wrote for the whole host. */
export const legacyAutomationSandboxSource = 'legacy';

/** An Automation's sandbox entry, or `undefined` when it has none. Throws when the entry is invalid. */
export function readAutomationSandbox(rootValues: Readonly<Record<string, unknown>> | undefined, automation: string): SandboxPreferences | undefined {
	const entries = rootValues?.[AgentHostSandboxConfigKey.SandboxForAutomations];
	const entry = entries && typeof entries === 'object' && Object.hasOwn(entries, automation) ? Reflect.get(entries, automation) : undefined;
	return entry === undefined ? undefined : readSandboxPreferences({ [SessionConfigKey.SandboxPreferences]: entry });
}

/** The root config change that replaces an Automation's sandbox entry, or removes it when `entry` is `undefined`. */
export function setAutomationSandbox(rootValues: Readonly<Record<string, unknown>> | undefined, automation: string, entry: SandboxPreferences | undefined): Record<string, unknown> {
	const current = rootValues?.[AgentHostSandboxConfigKey.SandboxForAutomations];
	const entries: Record<string, unknown> = current && typeof current === 'object' ? { ...current } : {};
	if (entry) {
		entries[automation] = entry;
	} else {
		delete entries[automation];
	}
	return { [AgentHostSandboxConfigKey.SandboxForAutomations]: entries };
}

/** An entry for an Automation saved before entries existed: the values windows last wrote for the whole host, as its runs had then. */
export function automationSandboxFromLegacy(legacy: ISandboxConfigValue): SandboxPreferences | undefined {
	const rules = Object.fromEntries(Object.entries(legacy).filter(([key]) => Object.hasOwn(policyProperties, key)));
	if (!Object.keys(rules).length) {
		return undefined;
	}
	try {
		return readSandboxPreferences({ [SessionConfigKey.SandboxPreferences]: { userSettings: [{ source: legacyAutomationSandboxSource, rules }] } });
	} catch {
		return undefined;
	}
}

/** Matches the product defaults on a host that has never been configured by a client. */
export const defaultAgentHostSandbox: ISandboxConfigValue = {
	enabled: AgentSandboxEnabledValue.Off,
	allowNetwork: true,
	allowLocalNetwork: false,
	allowUnsandboxedCommands: true,
	sandboxMcpServers: true,
	sandboxLspServers: true,
	authenticateGit: true,
	authenticateGh: true,
	allowDevToolAccess: true,
};

/**
 * The baseline a host applies to a chat with its own sandbox preferences: its `sandboxDefaults`, otherwise the product
 * defaults. Clients send only the values that differ from it.
 */
export function getAdvertisedSandboxBaseline(rootValues: Readonly<Record<string, unknown>> | undefined): ISandboxConfigValue {
	const value = rootValues?.[AgentHostSandboxConfigKey.SandboxDefaults];
	return value !== undefined && sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxDefaults, value) ? value : defaultAgentHostSandbox;
}

/** Returns the assignment when it is complete; `{}` and partial values mean no profile. */
export function getSandboxProfileAssignment(value: Partial<ISandboxProfileAssignment> | undefined): ISandboxProfileAssignment | undefined {
	return value?.id && typeof value.name === 'string' && value.sandbox
		? { id: value.id, name: value.name, sandbox: value.sandbox, ...(typeof value.updatedAt === 'number' ? { updatedAt: value.updatedAt } : undefined) }
		: undefined;
}

/** Overlay only the rules supplied; an explicit empty list clears that list, not its siblings. */
export function mergeSandboxConfig(base: ISandboxConfigValue | undefined, overlay: ISandboxConfigValue): ISandboxConfigValue {
	const result = { ...base, ...overlay };
	for (const key of [AgentHostSandboxKey.LinuxFileSystem, AgentHostSandboxKey.MacFileSystem, AgentHostSandboxKey.WindowsFileSystem] as const) {
		if (base?.[key] && overlay[key]) {
			result[key] = { ...base[key], ...overlay[key] };
		}
	}
	if (base?.[AgentHostSandboxKey.UserConfiguredPaths] && overlay[AgentHostSandboxKey.UserConfiguredPaths]) {
		result[AgentHostSandboxKey.UserConfiguredPaths] = { ...base[AgentHostSandboxKey.UserConfiguredPaths], ...overlay[AgentHostSandboxKey.UserConfiguredPaths] };
	}
	if (base?.credentials && overlay.credentials) {
		result.credentials = { ...base.credentials, ...overlay.credentials };
	}
	return result;
}

/** Apply the assigned host profile before any personal or managed rules. */
export function resolveRootSandboxConfig(sandbox: ISandboxConfigValue | undefined, assignment: Partial<ISandboxProfileAssignment> | undefined): ISandboxConfigValue | undefined {
	const profile = getSandboxProfileAssignment(assignment);
	return profile ? mergeSandboxConfig(sandbox, profile.sandbox) : sandbox;
}

/**
 * A new Copilot chat on a host that keeps its own defaults records its own, possibly empty, sandbox preferences, so
 * the host never mistakes it for a chat of an older window, which uses the values windows write for the whole host.
 */
export function withNewChatSandboxPreferences(provider: string | undefined, config: Record<string, unknown> | undefined, rootConfig: { readonly schema: SessionConfigSchema } | undefined): Record<string, unknown> | undefined {
	if (provider !== COPILOT_CLI_AGENT_PROVIDER_ID || !rootConfig?.schema.properties[AgentHostSandboxConfigKey.SandboxDefaults] || config?.[SessionConfigKey.SandboxPreferences] !== undefined) {
		return config;
	}
	return { ...config, [SessionConfigKey.SandboxPreferences]: {} };
}

/**
 * The connected host's advertised baseline for a new chat following the default. A host that keeps its own defaults
 * advertises `sandboxDefaults`; on an older host, the values windows write for the whole host are the baseline.
 */
export function isHostSandboxEnabled(config: { readonly schema: SessionConfigSchema; readonly values: Readonly<Record<string, unknown>> } | undefined): boolean {
	const values = config?.values;
	const defaults = config?.schema.properties[AgentHostSandboxConfigKey.SandboxDefaults] ? values?.[AgentHostSandboxConfigKey.SandboxDefaults] : values?.[AgentHostSandboxConfigKey.Sandbox];
	const assignment = values?.[AgentHostSandboxConfigKey.SandboxProfile];
	return resolveRootSandboxConfig(
		sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxDefaults, defaults) ? defaults : undefined,
		sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxProfile, assignment) ? assignment : undefined,
	)?.enabled === AgentSandboxEnabledValue.On;
}

/**
 * The enablement a chat following the default gets, resolved as the host does: the host's, its User Settings layers
 * unless a host sandbox profile is assigned, then its VS Code policy part.
 */
export function isChatDefaultSandboxEnabled(rootConfig: { readonly schema: SessionConfigSchema; readonly values: Readonly<Record<string, unknown>> } | undefined, chatValues: Readonly<Record<string, unknown>> | undefined): boolean {
	let preferences: SandboxPreferences | undefined;
	try {
		preferences = readSandboxPreferences(chatValues);
	} catch {
		// Invalid stored preferences are rejected by the host; show the host's default.
	}
	let enabled = isHostSandboxEnabled(rootConfig) ? AgentSandboxEnabledValue.On : AgentSandboxEnabledValue.Off;
	const assignment = rootConfig?.values[AgentHostSandboxConfigKey.SandboxProfile];
	if (!(sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxProfile, assignment) && getSandboxProfileAssignment(assignment))) {
		for (const layer of preferences?.userSettings ?? []) {
			enabled = layer.rules.enabled ?? enabled;
		}
	}
	return (preferences?.policy?.enabled ?? enabled) === AgentSandboxEnabledValue.On;
}

/**
 * Maps modern workbench sandbox setting IDs (the ones the engine asks about)
 * to the sub-keys inside the agent host's `sandbox` config object.
 *
 * Legacy per-OS filesystem settings remain mapped for the terminal engine,
 * but are not a fallback for Copilot's user-configured paths.
 */
export const sandboxSettingIdToAgentHostKey: Readonly<Record<string, AgentHostSandboxKey>> = {
	[AgentSandboxSettingId.AgentSandboxEnabled]: AgentHostSandboxKey.Enabled,
	[AgentSandboxSettingId.AgentSandboxAllowNetwork]: AgentHostSandboxKey.AllowNetwork,
	[AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: AgentHostSandboxKey.AllowLocalNetwork,
	[AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands]: AgentHostSandboxKey.AllowUnsandboxedCommands,
	[AgentSandboxSettingId.AgentSandboxMcpServers]: AgentHostSandboxKey.SandboxMcpServers,
	[AgentSandboxSettingId.AgentSandboxLspServers]: AgentHostSandboxKey.SandboxLspServers,
	[AgentSandboxSettingId.AgentSandboxAuthenticateGit]: AgentHostSandboxKey.AuthenticateGit,
	[AgentSandboxSettingId.AgentSandboxAuthenticateGh]: AgentHostSandboxKey.AuthenticateGh,
	[AgentSandboxSettingId.AgentSandboxAllowDevToolAccess]: AgentHostSandboxKey.AllowDevToolAccess,
	[AgentSandboxSettingId.AgentSandboxUserConfiguredPaths]: AgentHostSandboxKey.UserConfiguredPaths,
	[AgentSandboxSettingId.AgentSandboxLinuxFileSystem]: AgentHostSandboxKey.LinuxFileSystem,
	[AgentSandboxSettingId.AgentSandboxMacFileSystem]: AgentHostSandboxKey.MacFileSystem,
	[AgentSandboxSettingId.AgentSandboxAdvancedRuntime]: AgentHostSandboxKey.AdvancedRuntime,
	[AgentNetworkDomainSettingId.AllowedNetworkDomains]: AgentHostSandboxKey.AllowedNetworkDomains,
	[AgentNetworkDomainSettingId.DeniedNetworkDomains]: AgentHostSandboxKey.DeniedNetworkDomains,
};
