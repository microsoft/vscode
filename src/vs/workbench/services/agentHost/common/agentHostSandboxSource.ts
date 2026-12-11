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
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId, normalizeAgentSandboxEnabledValue, type AgentSandboxEnabledSettingValue } from '../../../../platform/sandbox/common/settings.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { APPLICATION_SCOPES, APPLY_ALL_PROFILES_SETTING, type IWorkbenchConfigurationService } from '../../configuration/common/configuration.js';
import { IUserDataProfileService } from '../../userDataProfile/common/userDataProfile.js';

/** Setting IDs that affect a profile's sandbox entry on an agent host. */
const SANDBOX_SOURCE_SETTING_KEYS: readonly string[] = [
	...Object.keys(sandboxSettingIdToAgentHostKey),
	AgentSandboxSettingId.AgentSandboxCredentialEnvVars,
];

/** Options controlling profile-aware scope filtering in {@link readSandboxSourceEntry}. */
export interface ISandboxSourceReadOptions {
	/**
	 * Whether the active VS Code profile is a non-default profile with its own
	 * `settings.json`. When `true`, `applicationValue` and `userLocalValue` are
	 * filtered to match VS Code's profile-scope rules instead of leaking values
	 * from `ConfigurationModel.inspect()`'s unfiltered `rawConfiguration`.
	 */
	readonly isNonDefaultProfile?: boolean;
}

function settingIdToHostKey(id: string): AgentHostSandboxKey | undefined {
	return id === AgentSandboxSettingId.AgentSandboxCredentialEnvVars
		? AgentHostSandboxKey.MaskedCredentials
		: sandboxSettingIdToAgentHostKey[id];
}

function isWorkbenchConfigurationService(service: IConfigurationService): service is IWorkbenchConfigurationService {
	return typeof (service as Partial<IWorkbenchConfigurationService>).isSettingAppliedForAllProfiles === 'function';
}

function isSettingAppliedForAllProfiles(configurationService: IConfigurationService, settingId: string): boolean {
	if (isWorkbenchConfigurationService(configurationService)) {
		return configurationService.isSettingAppliedForAllProfiles(settingId);
	}
	const scope = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties()[settingId]?.scope;
	if (scope && APPLICATION_SCOPES.includes(scope)) {
		return true;
	}
	const allProfilesSettings = configurationService.getValue<string[]>(APPLY_ALL_PROFILES_SETTING);
	return Array.isArray(allProfilesSettings) && allProfilesSettings.includes(settingId);
}

function getRegisteredDefaultValue(settingId: string): unknown {
	const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	return (registry.getConfigurationProperties()[settingId] ?? registry.getExcludedConfigurationProperties()[settingId])?.default;
}

const enum NormalizedSandboxValueKind {
	Value,
	ExplicitClear,
	Invalid,
}

type NormalizedSandboxValue =
	| { readonly kind: NormalizedSandboxValueKind.Value; readonly value: unknown }
	| { readonly kind: NormalizedSandboxValueKind.ExplicitClear }
	| { readonly kind: NormalizedSandboxValueKind.Invalid };

function normalizeSandboxValue(key: AgentHostSandboxKey, value: unknown): NormalizedSandboxValue {
	if (key === AgentHostSandboxKey.MaskedCredentials) {
		if (value === null) {
			return { kind: NormalizedSandboxValueKind.ExplicitClear };
		}
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			return { kind: NormalizedSandboxValueKind.Value, value: { envVars: value } };
		}
		return { kind: NormalizedSandboxValueKind.Invalid };
	}
	if (key === AgentHostSandboxKey.Enabled) {
		if (typeof value === 'boolean' || value === AgentSandboxEnabledValue.On || value === AgentSandboxEnabledValue.Off) {
			return { kind: NormalizedSandboxValueKind.Value, value: normalizeAgentSandboxEnabledValue(value as AgentSandboxEnabledSettingValue) };
		}
		return { kind: NormalizedSandboxValueKind.Invalid };
	}
	if (value === undefined || value === null) {
		return { kind: NormalizedSandboxValueKind.Invalid };
	}
	return { kind: NormalizedSandboxValueKind.Value, value };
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
 * Composes an object-valued `fileSystem.*` setting field-wise across the
 * applicable scopes (`default` -> `application` / `userLocal` -> `userRemote`
 * on `RemoteExtensionHost`), filtering client-local scopes to denials only on
 * non-local hosts so remote grants never drop local filesystem denials.
 */
function readComposedFileSystemRule(
	key: AgentHostSandboxKey,
	inspected: { readonly defaultValue?: unknown; readonly applicationValue?: unknown; readonly userLocalValue?: unknown; readonly userRemoteValue?: unknown },
	connectionKind: AgentHostClientConnectionKind | undefined,
	useApplicationValue: boolean,
	useUserLocalValue: boolean,
	fallbackDefault: unknown,
): Record<string, unknown> | undefined {
	const otherMachine = connectionKind !== AgentHostClientConnectionKind.Local;
	let merged: Record<string, unknown> | undefined;
	const localLayers: unknown[] = [inspected.defaultValue !== undefined ? inspected.defaultValue : fallbackDefault];
	if (useApplicationValue) {
		localLayers.push(inspected.applicationValue);
	}
	if (useUserLocalValue) {
		localLayers.push(inspected.userLocalValue);
	}
	for (const layer of localLayers) {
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
 *   applicable application settings, and registered/experiment defaults — never
 *   workspace values). Because `IConfigurationService.inspect()` exposes each
 *   layer's unfiltered `rawConfiguration`, `applicationValue` is consulted only
 *   for settings applied to all profiles and `userLocalValue` is skipped for
 *   those settings on non-default profiles. Object-valued `fileSystem.*`
 *   settings compose field-wise across scopes, filtering client-local grants on
 *   non-local hosts before overlaying `userRemoteValue` on `RemoteExtensionHost`.
 *   `advanced.runtime` is omitted on non-local hosts unless set in
 *   `userRemoteValue` on `RemoteExtensionHost`.
 * - `policy` carries `inspect().policyValue` separately so the host can apply
 *   VS Code policy above both personal rules and an assigned host sandbox profile.
 */
export function readSandboxSourceEntry(
	configurationService: IConfigurationService,
	connectionKind: AgentHostClientConnectionKind | undefined,
	options?: ISandboxSourceReadOptions,
): ISandboxSourceEntry {
	const otherMachine = connectionKind !== AgentHostClientConnectionKind.Local;
	const isNonDefaultProfile = !!options?.isNonDefaultProfile;
	const workbenchConfig = isWorkbenchConfigurationService(configurationService);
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
			if (normalizedPolicy.kind === NormalizedSandboxValueKind.Value) {
				policy[key] = normalizedPolicy.value;
			}
		}

		// Match VS Code's profile scoping: inspect() reads each layer's rawConfiguration, so
		// applicationValue leaks Default-profile non-application settings into custom profiles
		// and userLocalValue leaks stale custom-profile values for all-profile settings.
		const appliedForAllProfiles = isSettingAppliedForAllProfiles(configurationService, id);
		const useApplicationValue = appliedForAllProfiles;
		const useUserLocalValue = !isNonDefaultProfile || !appliedForAllProfiles;

		// Object-valued filesystem settings compose field-wise across scopes so remote values never drop local denials.
		if (key.startsWith('fileSystem.')) {
			const fallbackDefault = workbenchConfig ? getRegisteredDefaultValue(id) : undefined;
			const composed = readComposedFileSystemRule(key, inspected, connectionKind, useApplicationValue, useUserLocalValue, fallbackDefault);
			if (composed !== undefined) {
				rules[key] = composed;
			}
			continue;
		}

		// Non-policy effective value: userRemote (on RemoteExtensionHost) > applicable local/application layer > default (incl. experiments).
		// Invalid higher-layer values fall through to lower scopes instead of dropping the key.
		const candidates: unknown[] = [];
		if (connectionKind === AgentHostClientConnectionKind.RemoteExtensionHost) {
			candidates.push(inspected.userRemoteValue);
		}
		if (!(key === AgentHostSandboxKey.AdvancedRuntime && otherMachine)) {
			if (useUserLocalValue) {
				candidates.push(inspected.userLocalValue);
			}
			if (useApplicationValue) {
				candidates.push(inspected.applicationValue);
			}
			candidates.push(inspected.defaultValue);
			// Safe fallback when defaultValue is absent (never reads workspace, policy, or foreign remote values).
			if (inspected.workspaceValue === undefined
				&& inspected.workspaceFolderValue === undefined
				&& inspected.policyValue === undefined
				&& (connectionKind === AgentHostClientConnectionKind.RemoteExtensionHost || inspected.userRemoteValue === undefined)) {
				candidates.push(inspected.value);
			}
			if (workbenchConfig) {
				candidates.push(getRegisteredDefaultValue(id));
			}
		}

		for (const candidate of candidates) {
			if (candidate === undefined) {
				continue;
			}
			const normalizedRule = normalizeSandboxValue(key, candidate);
			if (normalizedRule.kind === NormalizedSandboxValueKind.ExplicitClear) {
				break;
			}
			if (normalizedRule.kind === NormalizedSandboxValueKind.Value) {
				rules[key] = normalizedRule.value;
				break;
			}
		}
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
		@ILogService private readonly _logService: ILogService,
	) { }

	get currentProfileResource(): URI | undefined {
		return this._userDataProfileService?.currentProfile?.settingsResource;
	}

	private _currentProfileSettled(): Promise<void> | undefined {
		return this._userDataProfileService?.currentProfileSettled;
	}

	private _isNonDefaultProfile(): boolean {
		const profile = this._userDataProfileService?.currentProfile;
		return !!profile && !profile.isDefault && !profile.useDefaultFlags?.settings;
	}

	private _storageKey(resource: URI, connectionKind: AgentHostClientConnectionKind | undefined): string {
		// The settings URI never leaves this machine; only the opaque UUID is sent to the host.
		return `chat.sandbox.sourceId:${connectionKind ?? AgentHostClientConnectionKind.Unknown}:${getComparisonKey(resource)}`;
	}

	/** Synchronously reads this profile's opaque source ID if it has already been allocated and no profile switch is settling. */
	getSourceId(connectionKind: AgentHostClientConnectionKind | undefined, resource?: URI): string | undefined {
		if (resource === undefined && this._currentProfileSettled()) {
			return undefined;
		}
		const targetResource = resource ?? this.currentProfileResource;
		if (!targetResource) {
			return undefined;
		}
		return this._storageService.get(this._storageKey(targetResource, connectionKind), StorageScope.APPLICATION_SHARED);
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

	private _getSandboxBySourceRoot(connection: Pick<IAgentConnection, 'rootState'>) {
		const root = connection.rootState?.value;
		return root && !(root instanceof Error) && root.config?.schema.properties[AgentHostSandboxConfigKey.SandboxBySource]
			? root.config
			: undefined;
	}

	private _dispatchIfNeeded(
		connection: Pick<IAgentConnection, 'clientConnectionKind' | 'rootState' | 'dispatch'>,
		sourceId: string,
	): boolean {
		const rootConfig = this._getSandboxBySourceRoot(connection);
		if (!rootConfig) {
			return false;
		}
		const isNonDefaultProfile = this._isNonDefaultProfile();
		const desired = readSandboxSourceEntry(this._configurationService, connection.clientConnectionKind, { isNonDefaultProfile });
		const rawBySource = rootConfig.values[AgentHostSandboxConfigKey.SandboxBySource];
		const bySource = sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxBySource, rawBySource) ? rawBySource : undefined;
		const current = bySource?.[sourceId];
		if (!current || !equalsSandboxSourceEntry(current, desired)) {
			this._logService.debug(`[AgentHostSandboxSource] Dispatching sandboxBySource[${sourceId}] (enabled=${desired.rules?.enabled}, allowLocalNetwork=${desired.rules?.allowLocalNetwork}, nonDefaultProfile=${isNonDefaultProfile}, hasPolicy=${!!desired.policy && Object.keys(desired.policy).length > 0})`);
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
	 * already allocated and no profile switch is settling, or falls back to
	 * {@link ensureSynced} on first boot or during a profile switch.
	 */
	sync(connection: Pick<IAgentConnection, 'clientConnectionKind' | 'rootState' | 'dispatch'>): Promise<string | undefined> | string | undefined {
		if (!this._getSandboxBySourceRoot(connection)) {
			return undefined;
		}
		if (this._currentProfileSettled()) {
			return this.ensureSynced(connection);
		}
		const existing = this.getSourceId(connection.clientConnectionKind);
		if (existing) {
			return this._dispatchIfNeeded(connection, existing) ? existing : undefined;
		}
		return this.ensureSynced(connection);
	}

	/**
	 * Ensures the current profile's `sandboxBySource[sourceId]` entry exists and
	 * is up to date on `connection`, waiting for any in-flight profile switch to
	 * finish reloading configuration first. Returns the `sourceId` when the host
	 * supports `sandboxBySource`, or `undefined` on older hosts / unready state.
	 */
	async ensureSynced(connection: Pick<IAgentConnection, 'clientConnectionKind' | 'rootState' | 'dispatch'>): Promise<string | undefined> {
		for (let attempt = 0; attempt < 5; attempt++) {
			const settling = this._currentProfileSettled();
			if (settling) {
				await settling;
				if (this._currentProfileSettled()) {
					continue;
				}
			}
			if (!this._getSandboxBySourceRoot(connection)) {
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
			if (this._currentProfileSettled() || !isEqual(profileResource, this.currentProfileResource)) {
				continue;
			}
			return this._dispatchIfNeeded(connection, sourceId) ? sourceId : undefined;
		}
		return undefined;
	}
}
