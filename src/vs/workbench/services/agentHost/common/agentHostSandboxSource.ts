/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getComparisonKey, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { AgentHostClientConnectionKind } from '../../../../platform/agentHost/common/agentHostTelemetry.js';
import type { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { AgentHostSandboxConfigKey, AgentHostSandboxKey, equalsSandboxSourceEntry, sandboxConfigSchema, sandboxSettingIdToAgentHostKey, type ISandboxConfigValue, type ISandboxSourceEntry } from '../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { ActionType } from '../../../../platform/agentHost/common/state/protocol/actions.js';
import { ROOT_STATE_URI } from '../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId, normalizeAgentSandboxEnabledValue, type AgentSandboxEnabledSettingValue } from '../../../../platform/sandbox/common/settings.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../userDataProfile/common/userDataProfile.js';

/** Setting IDs that affect a profile's sandbox entry on an agent host. */
export const SANDBOX_SOURCE_SETTING_KEYS: readonly string[] = [
	...Object.keys(sandboxSettingIdToAgentHostKey),
	AgentSandboxSettingId.AgentSandboxCredentialEnvVars,
];

function settingIdToHostKey(id: string): AgentHostSandboxKey | undefined {
	return id === AgentSandboxSettingId.AgentSandboxCredentialEnvVars
		? AgentHostSandboxKey.MaskedCredentials
		: sandboxSettingIdToAgentHostKey[id];
}

function normalizeSandboxValue(key: AgentHostSandboxKey, value: unknown): unknown {
	if (key === AgentHostSandboxKey.MaskedCredentials) {
		return value === null || value === undefined ? undefined : { envVars: value };
	}
	if (key === AgentHostSandboxKey.Enabled) {
		if (typeof value === 'boolean' || value === AgentSandboxEnabledValue.On || value === AgentSandboxEnabledValue.Off) {
			return normalizeAgentSandboxEnabledValue(value as AgentSandboxEnabledSettingValue);
		}
		return undefined;
	}
	return value;
}

/**
 * Keeps only filesystem denials when forwarding a client's local settings to
 * another machine: local grants name paths on the client machine (omitting them
 * fails closed), while omitting denials would fail open. Empty denial lists are
 * omitted so they never clear the host's own denials.
 */
function withOnlyDeniedPaths(key: AgentHostSandboxKey, value: unknown): unknown {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const denials: readonly string[] = key === AgentHostSandboxKey.UserConfiguredPaths
		? ['deniedPaths']
		: ['denyRead', 'denyWrite'];
	const filtered = Object.fromEntries(
		Object.entries(value).filter(([list, paths]) => denials.includes(list) && Array.isArray(paths) && paths.length > 0),
	);
	return Object.keys(filtered).length ? filtered : undefined;
}

/**
 * Composes an object-valued `fileSystem.*` setting field-wise across
 * `default` -> `application` -> `userLocal` -> `userRemote` (on `RemoteExtensionHost`),
 * filtering client-local scopes to denials only on non-local hosts so remote
 * grants never drop local filesystem denials.
 */
function readComposedFileSystemRule(
	key: AgentHostSandboxKey,
	inspected: { readonly defaultValue?: unknown; readonly applicationValue?: unknown; readonly userLocalValue?: unknown; readonly userRemoteValue?: unknown },
	connectionKind: AgentHostClientConnectionKind | undefined,
): Record<string, unknown> | undefined {
	const otherMachine = connectionKind !== AgentHostClientConnectionKind.Local;
	let merged: Record<string, unknown> | undefined;
	for (const layer of [inspected.defaultValue, inspected.applicationValue, inspected.userLocalValue]) {
		if (!layer || typeof layer !== 'object' || Array.isArray(layer)) {
			continue;
		}
		const filtered = otherMachine ? withOnlyDeniedPaths(key, layer) : layer;
		if (filtered && typeof filtered === 'object') {
			merged = { ...merged, ...(filtered as Record<string, unknown>) };
		}
	}
	if (connectionKind === AgentHostClientConnectionKind.RemoteExtensionHost && inspected.userRemoteValue && typeof inspected.userRemoteValue === 'object' && !Array.isArray(inspected.userRemoteValue)) {
		merged = { ...merged, ...(inspected.userRemoteValue as Record<string, unknown>) };
	}
	return merged && Object.keys(merged).length ? merged : undefined;
}

/**
 * Reads this profile's sandbox entry (`{ rules, policy }`) for `connectionKind`.
 *
 * - `rules` carries the effective non-policy values (user remote/local,
 *   application, and registered/experiment defaults — never workspace values).
 *   Object-valued `fileSystem.*` settings compose field-wise across scopes,
 *   filtering client-local grants on non-local hosts before overlaying
 *   `userRemoteValue` on `RemoteExtensionHost`. `advanced.runtime` is omitted
 *   on non-local hosts unless set in `userRemoteValue` on `RemoteExtensionHost`.
 * - `policy` carries `inspect().policyValue` separately so the host can apply
 *   VS Code policy above both personal rules and an assigned host sandbox profile.
 */
export function readSandboxSourceEntry(
	configurationService: IConfigurationService,
	connectionKind: AgentHostClientConnectionKind | undefined,
): ISandboxSourceEntry {
	const otherMachine = connectionKind !== AgentHostClientConnectionKind.Local;
	const rules: Record<string, unknown> = {};
	const policy: Record<string, unknown> = {};

	for (const id of SANDBOX_SOURCE_SETTING_KEYS) {
		const key = settingIdToHostKey(id);
		if (!key) {
			continue;
		}
		const inspected = configurationService.inspect<unknown>(id);

		// Policy part: applies to every host kind.
		if (inspected.policyValue !== undefined) {
			const normalizedPolicy = normalizeSandboxValue(key, inspected.policyValue);
			if (normalizedPolicy !== undefined) {
				policy[key] = normalizedPolicy;
			}
		}

		// Object-valued filesystem settings compose field-wise across scopes so remote values never drop local denials.
		if (key.startsWith('fileSystem.')) {
			const composed = readComposedFileSystemRule(key, inspected, connectionKind);
			if (composed !== undefined) {
				rules[key] = composed;
			}
			continue;
		}

		// Non-policy effective value: userRemote (on RemoteExtensionHost) > userLocal > application > default (incl. experiments).
		let rawRule: unknown;
		if (connectionKind === AgentHostClientConnectionKind.RemoteExtensionHost && inspected.userRemoteValue !== undefined) {
			rawRule = inspected.userRemoteValue;
		} else if (key === AgentHostSandboxKey.AdvancedRuntime && otherMachine) {
			continue;
		} else if (inspected.userLocalValue !== undefined) {
			rawRule = inspected.userLocalValue;
		} else if (inspected.applicationValue !== undefined) {
			rawRule = inspected.applicationValue;
		} else {
			rawRule = inspected.defaultValue;
		}

		if (rawRule === undefined) {
			continue;
		}
		const normalizedRule = normalizeSandboxValue(key, rawRule);
		if (normalizedRule === undefined) {
			continue;
		}
		rules[key] = normalizedRule;
	}

	return {
		...(Object.keys(rules).length ? { rules: rules as ISandboxConfigValue } : {}),
		...(Object.keys(policy).length ? { policy: policy as ISandboxConfigValue } : {}),
	};
}

/**
 * Manages the current VS Code profile's opaque sandbox source ID and keeps its
 * `sandboxBySource[sourceId]` entry in sync on any connected agent host that
 * advertises per-source sandbox settings.
 */
export class AgentHostSandboxSource {

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IUserDataProfileService private readonly _userDataProfileService: IUserDataProfileService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) { }

	get currentProfileResource(): URI | undefined {
		return this._userDataProfileService?.currentProfile?.settingsResource;
	}

	private _storageKey(resource: URI, connectionKind: AgentHostClientConnectionKind | undefined): string {
		// The settings URI never leaves this machine; only the opaque UUID is sent to the host.
		return `chat.sandbox.sourceId:${connectionKind ?? AgentHostClientConnectionKind.Unknown}:${getComparisonKey(resource)}`;
	}

	/** Synchronously reads this profile's opaque source ID if it has already been allocated. */
	getSourceId(connectionKind: AgentHostClientConnectionKind | undefined, resource: URI | undefined = this.currentProfileResource): string | undefined {
		if (!resource) {
			return undefined;
		}
		return this._storageService.get(this._storageKey(resource, connectionKind), StorageScope.APPLICATION_SHARED);
	}

	/** Returns this profile's opaque source ID, allocating one atomically across windows if needed. */
	async resolveSourceId(connectionKind: AgentHostClientConnectionKind | undefined, resource: URI | undefined = this.currentProfileResource): Promise<string | undefined> {
		if (!resource) {
			return undefined;
		}
		const key = this._storageKey(resource, connectionKind);
		const existing = this._storageService.get(key, StorageScope.APPLICATION_SHARED);
		if (existing) {
			return existing;
		}
		const { currentValue } = await this._storageService.compareAndSwapApplicationSharedValue(key, undefined, generateUuid());
		if (!currentValue) {
			throw new Error('Could not allocate sandbox settings source identifier.');
		}
		return currentValue;
	}

	/** Reads the current profile's sandbox entry (`{ rules, policy }`) for `connectionKind`. */
	readEntry(connectionKind: AgentHostClientConnectionKind | undefined): ISandboxSourceEntry {
		return readSandboxSourceEntry(this._configurationService, connectionKind);
	}

	private _dispatchIfNeeded(
		connection: Pick<IAgentConnection, 'clientConnectionKind' | 'rootState' | 'dispatch'>,
		sourceId: string,
	): boolean {
		const root = connection.rootState?.value;
		if (!root || root instanceof Error || !root.config?.schema.properties[AgentHostSandboxConfigKey.SandboxBySource]) {
			return false;
		}
		const desired = this.readEntry(connection.clientConnectionKind);
		const rawBySource = root.config.values[AgentHostSandboxConfigKey.SandboxBySource];
		const bySource = sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxBySource, rawBySource) ? rawBySource : undefined;
		const current = bySource?.[sourceId];
		if (!current || !equalsSandboxSourceEntry(current, desired)) {
			connection.dispatch(ROOT_STATE_URI, {
				type: ActionType.RootConfigChanged,
				config: {
					[AgentHostSandboxConfigKey.SandboxBySource]: {
						[sourceId]: desired,
					},
				},
			});
		}
		return true;
	}

	/**
	 * Synchronously syncs the current profile's entry when its source ID is
	 * already allocated, or falls back to {@link ensureSynced} on first boot.
	 */
	sync(connection: Pick<IAgentConnection, 'clientConnectionKind' | 'rootState' | 'dispatch'>): Promise<string | undefined> | string | undefined {
		const root = connection.rootState?.value;
		if (!root || root instanceof Error || !root.config?.schema.properties[AgentHostSandboxConfigKey.SandboxBySource]) {
			return undefined;
		}
		const existing = this.getSourceId(connection.clientConnectionKind);
		if (existing) {
			return this._dispatchIfNeeded(connection, existing) ? existing : undefined;
		}
		return this.ensureSynced(connection);
	}

	/**
	 * Ensures the current profile's `sandboxBySource[sourceId]` entry exists and
	 * is up to date on `connection`. Returns the `sourceId` when the host
	 * supports `sandboxBySource`, or `undefined` on older hosts / unready state.
	 */
	async ensureSynced(connection: Pick<IAgentConnection, 'clientConnectionKind' | 'rootState' | 'dispatch'>): Promise<string | undefined> {
		for (let attempt = 0; attempt < 3; attempt++) {
			const rootBefore = connection.rootState?.value;
			if (!rootBefore || rootBefore instanceof Error || !rootBefore.config?.schema.properties[AgentHostSandboxConfigKey.SandboxBySource]) {
				return undefined;
			}
			const profileResource = this.currentProfileResource;
			if (!profileResource) {
				return undefined;
			}
			const sourceId = await this.resolveSourceId(connection.clientConnectionKind, profileResource);
			if (!sourceId) {
				return undefined;
			}
			// Guard against a profile switch while resolving the ID so we never push one profile's values under another's key.
			if (!isEqual(profileResource, this.currentProfileResource)) {
				continue;
			}
			return this._dispatchIfNeeded(connection, sourceId) ? sourceId : undefined;
		}
		return undefined;
	}
}
