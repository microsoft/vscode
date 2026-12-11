/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../base/common/objects.js';
import { localize } from '../../../nls.js';
import { AgentNetworkDomainSettingId } from '../../networkFilter/common/settings.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId, type IAgentSandboxMaskedCredentials, type IAgentSandboxFileSystemSetting, type IAgentSandboxUserConfiguredPaths } from '../../sandbox/common/settings.js';
import { createSchema, schemaProperty } from './agentHostSchema.js';
import { SessionConfigKey } from './sessionConfigKeys.js';
import type { IRootConfigChangedAction } from './state/sessionActions.js';
import type { SessionConfigPropertySchema, SessionConfigSchema } from './state/protocol/commands.js';
import { JsonRpcErrorCodes, ProtocolError } from './state/sessionProtocol.js';

/**
 * Top-level keys the agent host's root config bag exposes for sandboxing.
 *
 * - {@link AgentHostSandboxConfigKey.Sandbox}: legacy host-wide values written
 *   by older clients; read only by chats and Automations without a
 *   {@link SessionConfigKey.SandboxSource}.
 * - {@link AgentHostSandboxConfigKey.SandboxBySource}: per-profile sandbox
 *   settings keyed by an opaque client source ID, so windows using different
 *   profiles share one host without overwriting each other.
 * - {@link AgentHostSandboxConfigKey.SandboxProfile}: optional named sandbox
 *   profile assigned to the host.
 */
export const enum AgentHostSandboxConfigKey {
	Sandbox = 'sandbox',
	SandboxBySource = 'sandboxBySource',
	SandboxProfile = 'sandboxProfile',
}

/**
 * Well-known sub-keys inside the agent host's `sandbox` object. These are
 * intentionally a flat, prefix-free namespace owned by the agent host —
 * distinct from the workbench's `chat.agent.sandbox.*` setting IDs. Hosts
 * (today: the workbench client) translate from their setting IDs to these
 * keys when forwarding values via a `RootConfigChanged` action.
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

/** Duration after which an unreferenced `sandboxBySource` entry is eligible for host-side cleanup. */
export const SANDBOX_SOURCE_RETENTION_MS = 10 * 24 * 60 * 60 * 1000;

/** Minimum interval between `lastAccessedAt` refreshes for an actively used source entry, avoiding unnecessary root-config churn. */
export const SANDBOX_SOURCE_TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * One client profile's sandbox settings on the host, stored under
 * {@link AgentHostSandboxConfigKey.SandboxBySource}.
 */
export interface ISandboxSourceEntry {
	/** Effective non-policy settings (user + registered/experiment defaults). Ignored while a host sandbox profile is assigned. */
	readonly rules?: ISandboxConfigValue;
	/** Values set by VS Code configuration policy. Applied above personal rules and an assigned host sandbox profile. */
	readonly policy?: ISandboxConfigValue;
	/** Host-recorded timestamp (ms since epoch) of the latest change to this entry. */
	readonly updatedAt?: number;
	/** Host-recorded timestamp (ms since epoch) of the latest sync or access to this entry, used for stale-entry cleanup. */
	readonly lastAccessedAt?: number;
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

const sandboxSourceEntrySchema: SessionConfigPropertySchema = {
	type: 'object',
	title: localize('agentHost.config.sandboxSourceEntry.title', "Profile Sandbox Settings"),
	properties: {
		rules: sandboxValueSchema,
		policy: sandboxValueSchema,
		updatedAt: { type: 'number', title: localize('agentHost.config.sandboxSourceEntry.updatedAt.title', "Updated At") },
		lastAccessedAt: { type: 'number', title: localize('agentHost.config.sandboxSourceEntry.lastAccessedAt.title', "Last Accessed At") },
	},
};

/**
 * Schema for the sandbox values hosts (today: the workbench client) may store
 * in the agent host's root config bag, plus the sandbox profile assigned to the host.
 *
 * The workbench normalizes boolean enablement before forwarding. Legacy per-OS
 * filesystem keys serve the terminal engine; Copilot uses only UserConfiguredPaths.
 *
 * The assigned profile is a copy of a client's profile, so every client
 * connected to the host sees it and new sessions use it; the last write wins.
 * See {@link resolveRootSandboxConfig} and {@link resolveChatBaseSandboxConfig}.
 */
export const sandboxConfigSchema = createSchema({
	[AgentHostSandboxConfigKey.Sandbox]: schemaProperty<ISandboxConfigValue>(sandboxValueSchema),
	// Keyed by opaque client profile source ID. Host merges incoming keys atomically so windows never overwrite each other.
	[AgentHostSandboxConfigKey.SandboxBySource]: schemaProperty<Readonly<Record<string, ISandboxSourceEntry>>>({
		type: 'object',
		title: localize('agentHost.config.sandboxBySource.title', "Agent Sandbox by Profile"),
		additionalProperties: sandboxSourceEntrySchema,
	}),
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
});

/** Matches product defaults when a chat's sandbox source is missing or omits a key. */
export const defaultAgentHostSandbox: ISandboxConfigValue = {
	enabled: AgentSandboxEnabledValue.Off,
	allowNetwork: true,
	allowLocalNetwork: true,
	allowUnsandboxedCommands: true,
	sandboxMcpServers: true,
	sandboxLspServers: true,
	authenticateGit: true,
	authenticateGh: true,
	allowDevToolAccess: true,
};

/** Returns the assignment when it is complete; `{}` and partial values mean no profile. */
export function getSandboxProfileAssignment(value: Partial<ISandboxProfileAssignment> | undefined): ISandboxProfileAssignment | undefined {
	return value?.id && typeof value.name === 'string' && value.sandbox
		? { id: value.id, name: value.name, sandbox: value.sandbox, ...(typeof value.updatedAt === 'number' ? { updatedAt: value.updatedAt } : undefined) }
		: undefined;
}

/** Overlay only the rules supplied; nested filesystem and credential objects merge field by field. */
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

/**
 * Returns the host's default sandbox values for legacy chats (those without a
 * {@link SessionConfigKey.SandboxSource}): {@link AgentHostSandboxConfigKey.Sandbox}
 * with the assigned profile's values on top.
 */
export function resolveRootSandboxConfig(sandbox: ISandboxConfigValue | undefined, assignment: Partial<ISandboxProfileAssignment> | undefined): ISandboxConfigValue | undefined {
	const profile = getSandboxProfileAssignment(assignment);
	return profile ? mergeSandboxConfig(sandbox, profile.sandbox) : sandbox;
}

function isValidSandboxValueKeys(value: ISandboxConfigValue): boolean {
	const knownProps = sandboxValueSchema.properties!;
	return Object.keys(value).every(key => Object.hasOwn(knownProps, key))
		&& (!value.credentials || (Object.keys(value.credentials).every(key => key === 'envVars')
			&& Object.values(value.credentials.envVars ?? {}).every(entry => Object.keys(entry).every(key => key === 'injectHosts'))));
}

function isValidSandboxSourceEntry(entry: ISandboxSourceEntry): boolean {
	return Object.keys(entry).every(key => key === 'rules' || key === 'policy' || key === 'updatedAt' || key === 'lastAccessedAt')
		&& (!entry.rules || isValidSandboxValueKeys(entry.rules))
		&& (!entry.policy || isValidSandboxValueKeys(entry.policy));
}

function getSandboxSourceLastSeenAt(entry: ISandboxSourceEntry): number | undefined {
	const value = entry.lastAccessedAt ?? entry.updatedAt;
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Compares two source entries by their semantic content (`rules` and `policy`), ignoring timestamps. */
export function equalsSandboxSourceEntry(a: ISandboxSourceEntry | undefined, b: ISandboxSourceEntry | undefined): boolean {
	return equals(a?.rules ?? {}, b?.rules ?? {}) && equals(a?.policy ?? {}, b?.policy ?? {});
}

/** Options controlling host-side merging and stale-entry cleanup in {@link mergeSandboxBySourceUpdate}. */
export interface ISandboxBySourceMergeOptions {
	/** Returns the current host wall-clock timestamp in ms since epoch. Defaults to `Date.now`. */
	readonly now?: () => number;
	/** Source IDs currently referenced by live sessions or saved Automations; exempt from stale-entry pruning. */
	readonly protectedSourceIds?: ReadonlySet<string>;
	/** Duration in ms after which an unreferenced entry is pruned. Defaults to {@link SANDBOX_SOURCE_RETENTION_MS}. */
	readonly retentionMs?: number;
	/** Minimum interval in ms before a no-op write refreshes `lastAccessedAt`. Defaults to {@link SANDBOX_SOURCE_TOUCH_INTERVAL_MS}. */
	readonly touchIntervalMs?: number;
	/** Optional callback invoked with pruned source IDs when stale entries are removed. */
	readonly onPruned?: (prunedSourceIds: readonly string[]) => void;
}

/**
 * Atomically merges a client's `sandboxBySource` patch into the host's existing
 * `sandboxBySource` map so concurrent windows with different profiles never
 * overwrite each other's entries. Unchanged entries keep their existing
 * `updatedAt` (refreshing `lastAccessedAt` at most once per touch interval) so
 * redundant pushes stay no-ops. Unreferenced sibling entries whose last access
 * (or update) is older than `retentionMs` are pruned in the same update.
 */
export function mergeSandboxBySourceUpdate(
	currentValues: Readonly<Record<string, unknown>> | undefined,
	action: IRootConfigChangedAction,
	options?: ISandboxBySourceMergeOptions,
): IRootConfigChangedAction {
	if (action.replace || !Object.hasOwn(action.config, AgentHostSandboxConfigKey.SandboxBySource)) {
		return action;
	}
	const incoming = action.config[AgentHostSandboxConfigKey.SandboxBySource];
	sandboxConfigSchema.values({ [AgentHostSandboxConfigKey.SandboxBySource]: incoming as Readonly<Record<string, ISandboxSourceEntry>> });
	const incomingMap = incoming as Readonly<Record<string, ISandboxSourceEntry>>;
	for (const [sourceId, entry] of Object.entries(incomingMap)) {
		if (!sourceId.trim() || !isValidSandboxSourceEntry(entry)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Invalid sandboxBySource entry '${sourceId}'.`);
		}
	}
	const timestamp = (options?.now ?? Date.now)();
	const retentionMs = options?.retentionMs ?? SANDBOX_SOURCE_RETENTION_MS;
	const touchIntervalMs = options?.touchIntervalMs ?? SANDBOX_SOURCE_TOUCH_INTERVAL_MS;
	const protectedSourceIds = options?.protectedSourceIds;
	const existingRaw = currentValues?.[AgentHostSandboxConfigKey.SandboxBySource];
	const existingMap: Readonly<Record<string, ISandboxSourceEntry>> = sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxBySource, existingRaw)
		? existingRaw
		: {};
	const merged: Record<string, ISandboxSourceEntry> = { ...existingMap };
	for (const [sourceId, entry] of Object.entries(incomingMap)) {
		const previous = existingMap[sourceId];
		if (previous && equalsSandboxSourceEntry(previous, entry)) {
			const lastSeen = getSandboxSourceLastSeenAt(previous);
			merged[sourceId] = lastSeen === undefined || timestamp - lastSeen >= touchIntervalMs
				? { ...previous, lastAccessedAt: timestamp }
				: previous;
		} else {
			merged[sourceId] = {
				...(entry.rules && Object.keys(entry.rules).length ? { rules: entry.rules } : {}),
				...(entry.policy && Object.keys(entry.policy).length ? { policy: entry.policy } : {}),
				updatedAt: timestamp,
				lastAccessedAt: timestamp,
			};
		}
	}
	const pruned: string[] = [];
	for (const [sourceId, entry] of Object.entries(existingMap)) {
		if (Object.hasOwn(incomingMap, sourceId) || protectedSourceIds?.has(sourceId)) {
			continue;
		}
		const lastSeen = getSandboxSourceLastSeenAt(entry);
		if (lastSeen !== undefined && timestamp - lastSeen > retentionMs) {
			delete merged[sourceId];
			pruned.push(sourceId);
		}
	}
	if (pruned.length > 0) {
		options?.onPruned?.(pruned);
	}
	return {
		...action,
		config: {
			...action.config,
			[AgentHostSandboxConfigKey.SandboxBySource]: merged,
		},
	};
}

/**
 * Returns an updated `sandboxBySource` map with `lastAccessedAt` refreshed for
 * `sourceId` when the entry exists and has not been touched within
 * `touchIntervalMs`; returns `undefined` when no update is needed.
 */
export function touchSandboxBySourceEntry(
	currentValues: Readonly<Record<string, unknown>> | undefined,
	sourceId: string | undefined,
	now: () => number = Date.now,
	touchIntervalMs: number = SANDBOX_SOURCE_TOUCH_INTERVAL_MS,
): Readonly<Record<string, ISandboxSourceEntry>> | undefined {
	if (!sourceId) {
		return undefined;
	}
	const existingRaw = currentValues?.[AgentHostSandboxConfigKey.SandboxBySource];
	if (!sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxBySource, existingRaw)) {
		return undefined;
	}
	const entry = existingRaw[sourceId];
	if (!entry) {
		return undefined;
	}
	const timestamp = now();
	const lastSeen = getSandboxSourceLastSeenAt(entry);
	if (lastSeen !== undefined && timestamp - lastSeen < touchIntervalMs) {
		return undefined;
	}
	return {
		...existingRaw,
		[sourceId]: {
			...entry,
			lastAccessedAt: timestamp,
		},
	};
}

/** Reads the opaque {@link SessionConfigKey.SandboxSource} identifier from a chat's config values, if present. */
export function readChatSandboxSource(chatValues: Readonly<Record<string, unknown>> | undefined): string | undefined {
	const value = chatValues?.[SessionConfigKey.SandboxSource];
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Resolves a chat's base sandbox configuration before per-chat `sandboxEnabled`,
 * workspace/session path grants, and runtime managed settings. Shared by the
 * host resolver and client UI so both always agree.
 *
 * Resolution order for a chat with a `sandboxSource`:
 * 1. Product defaults (`defaultAgentHostSandbox`)
 * 2. Assigned host `sandboxProfile` (if set), OR `sandboxBySource[source].rules` (when no host profile is assigned)
 * 3. `sandboxBySource[source].policy` (VS Code policy — applies above both personal rules and an assigned host profile)
 *
 * A chat without `sandboxSource` (created before per-source isolation or by an
 * older client) uses legacy `root.sandbox` with `sandboxProfile` on top.
 */
export function resolveChatBaseSandboxConfig(
	rootValues: Readonly<Record<string, unknown>> | undefined,
	chatValues: Readonly<Record<string, unknown>> | undefined,
): ISandboxConfigValue | undefined {
	const rawProfile = rootValues?.[AgentHostSandboxConfigKey.SandboxProfile];
	const assignment = sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxProfile, rawProfile) ? rawProfile : undefined;
	const source = readChatSandboxSource(chatValues);
	if (!source) {
		const rawLegacy = rootValues?.[AgentHostSandboxConfigKey.Sandbox];
		const legacy = sandboxConfigSchema.validate(AgentHostSandboxConfigKey.Sandbox, rawLegacy) ? rawLegacy : undefined;
		return resolveRootSandboxConfig(legacy, assignment);
	}
	const rawBySource = rootValues?.[AgentHostSandboxConfigKey.SandboxBySource];
	const bySource = sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxBySource, rawBySource) ? rawBySource : undefined;
	const entry = bySource?.[source];
	const profile = getSandboxProfileAssignment(assignment);
	let resolved: ISandboxConfigValue = defaultAgentHostSandbox;
	if (profile) {
		resolved = mergeSandboxConfig(resolved, profile.sandbox);
	} else if (entry?.rules) {
		resolved = mergeSandboxConfig(resolved, entry.rules);
	}
	if (entry?.policy) {
		resolved = mergeSandboxConfig(resolved, entry.policy);
	}
	return resolved;
}

/**
 * Whether a chat following the default (`sandboxEnabled: 'default'`) runs
 * sandboxed on the connected host. Returns `undefined` only when the host's
 * root configuration is not yet available.
 */
export function isChatDefaultSandboxEnabled(
	rootConfig: { readonly schema: SessionConfigSchema; readonly values: Readonly<Record<string, unknown>> } | undefined,
	chatValues: Readonly<Record<string, unknown>> | undefined,
): boolean | undefined {
	if (!rootConfig) {
		return undefined;
	}
	const enabled = resolveChatBaseSandboxConfig(rootConfig.values, chatValues)?.enabled;
	return enabled !== undefined ? enabled === AgentSandboxEnabledValue.On : undefined;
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
