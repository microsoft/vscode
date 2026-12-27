/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { IPolicyData } from '../../../base/common/defaultAccount.js';
import { ExtraKnownMarketplacesConfigDict, IExtraKnownMarketplaceEntry, extraKnownMarketplacesToConfigDict } from '../../../base/common/managedSettings.js';
import { IManagedSettingPolicyDefinition, IManagedSettingsPolicyDefinitions, ManagedSettingValue, ManagedSettingsData } from '../../../base/common/policy.js';
import { IStringDictionary } from '../../../base/common/collections.js';
import { parse, ParseError } from '../../../base/common/json.js';
import { isEmptyObject, isObject, isString } from '../../../base/common/types.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { PolicyDefinition } from './policy.js';

export type { ManagedSettingsData } from '../../../base/common/policy.js';

export type RawManagedSettingsData = Readonly<Record<string, unknown>>;

/** Whether `key` is `block` or one of its nested keys. */
function isManagedSettingInBlock(key: string, block: string): boolean {
	return key === block || key.startsWith(`${block}.`);
}

/**
 * The harness permission controls and informational organization communication do not contribute
 * general presence-based governance.
 */
export function isManagedSettingGovernanceActive(key: string): boolean {
	return !HARNESS_PERMISSION_KEYS.some(control => isManagedSettingInBlock(key, control)) && !isManagedSettingInBlock(key, communicationBlockKey);
}

/** Detect raw governance without counting the harness permission controls or their containing object. */
export function hasRawManagedSettings(data: RawManagedSettingsData | undefined): boolean {
	return data !== undefined && Object.keys(data).some(key => isRawGovernanceKey(data, key));
}

function isRawGovernanceKey(data: RawManagedSettingsData, key: string): boolean {
	const value = data[key];
	if (key === vscodeBlockKey && isManagedSettingsObject(value) && HARNESS_PERMISSION_KEYS.some(control => Object.hasOwn(value, control.slice(vscodeBlockKey.length + 1)))) {
		return Object.keys(value).some(child => isManagedSettingGovernanceActive(`${vscodeBlockKey}.${child}`));
	}
	return isManagedSettingGovernanceActive(key);
}

/** Windows registry root for GitHub Copilot policies. */
export const GITHUB_COPILOT_WIN32_REGISTRY_PATH = 'SOFTWARE\\Policies\\GitHubCopilot';

/** Windows product name passed to the native policy watcher. */
export const GITHUB_COPILOT_WIN32_POLICY_NAME = 'GitHubCopilot';

/** macOS CFPreferences application ID for GitHub Copilot managed preferences. */
export const GITHUB_COPILOT_MACOS_BUNDLE_ID = 'com.github.copilot';

/** MDM key for the V0 managed setting. */
export const COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY = 'permissions.disableBypassPermissionsMode';

/** Managed setting that disables the Assisted permission mode. */
export const COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY = 'permissions.disableAssistedPermissionsMode';

/** Managed setting for the starting permission mode of new sessions (`manual`, `assisted`, or `allow-all`). */
export const COPILOT_DEFAULT_PERMISSIONS_MODE_KEY = 'permissions.defaultMode';

/** Runtime-owned rule lists that the Local harness cannot enforce. */
export const COPILOT_PERMISSION_RULES_KEYS = ['permissions.ask', 'permissions.allow', 'permissions.deny'] as const;

/** Managed-settings key for enterprise plugin enablement (carried as a JSON-encoded `{ [pluginId]: boolean }`). */
export const COPILOT_ENABLED_PLUGINS_KEY = 'enabledPlugins';

/** Managed-settings key for enterprise marketplaces (carried as a JSON-encoded `{ [name]: url-or-shorthand }`). */
export const COPILOT_EXTRA_MARKETPLACES_KEY = 'extraKnownMarketplaces';

/** Managed-settings key for the strict-marketplace allowlist (carried as a JSON-encoded array of source entries; absent = no restrictions, `[]` = lockdown). */
export const COPILOT_STRICT_MARKETPLACES_KEY = 'strictKnownMarketplaces';

/** Managed-settings key for the per-server MCP allowlist (carried as a JSON-encoded array of matcher entries; absent = no allow restriction, `[]` = only servers matching an entry, i.e. block all). */
export const COPILOT_ALLOWED_MCP_SERVERS_KEY = 'allowedMcpServers';

/** Managed-settings key for the per-server MCP denylist (carried as a JSON-encoded array of matcher entries; deny always takes precedence over allow). */
export const COPILOT_DENIED_MCP_SERVERS_KEY = 'deniedMcpServers';

/** Managed-settings key that blocks standalone user/workspace customizations. */
export const COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_KEY = 'strictPluginOnlyCustomization';

/** Managed-settings key that makes the enterprise MCP allowlist authoritative. */
export const COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_KEY = 'allowManagedMcpServersOnly';

/** Managed-settings key that allows hooks only from managed sources. */
export const COPILOT_ALLOW_MANAGED_HOOKS_ONLY_KEY = 'allowManagedHooksOnly';

/** Managed-settings transport control that requires a fresh server fetch on startup. */
export const COPILOT_FORCE_REMOTE_SETTINGS_REFRESH_KEY = 'forceRemoteSettingsRefresh';

/** Managed setting that can disable GitHub environment sharing, discovery, and connections. */
export const COPILOT_REMOTE_CONTROL_MODE_KEY = 'remoteControl.mode';

/** Enterprise escape hatch for automatic Copilot harness routing in VS Code. */
export const COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY = 'vscode.temporaryDefaultToLocalHarness';

/** Temporary managed permission for Local, Claude, and Codex harnesses; only false prohibits them. */
export const COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY = 'vscode.temporaryAllowLocalHarness';

/**
 * Managed permission list for the third-party harnesses (carried as a JSON-encoded array of
 * {@link ManagedThirdPartyHarness} IDs). Absent = managed-settings presence disables both; a
 * present list permits exactly the harnesses it names, so `[]` denies both. Entries that are not
 * a known ID are ignored. A listed harness is only exempt from the presence block: it is still
 * ungoverned by Copilot runtime managed settings.
 */
export const COPILOT_ALLOWED_HARNESSES_KEY = 'vscode.allowedHarnesses';

/** The VS Code-specific managed preferences block. */
const vscodeBlockKey = 'vscode';

/** Harness permissions, which are consumed on their own and never count as managed governance. */
const HARNESS_PERMISSION_KEYS: readonly string[] = [COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY, COPILOT_ALLOWED_HARNESSES_KEY];

/** A third-party harness that {@link COPILOT_ALLOWED_HARNESSES_KEY} can permit. */
export type ManagedThirdPartyHarness = 'claude' | 'codex';

const MANAGED_THIRD_PARTY_HARNESSES: readonly string[] = ['claude', 'codex'] satisfies ManagedThirdPartyHarness[];

function isManagedThirdPartyHarness(value: unknown): value is ManagedThirdPartyHarness {
	return typeof value === 'string' && MANAGED_THIRD_PARTY_HARNESSES.includes(value);
}

/** An effective {@link COPILOT_ALLOWED_HARNESSES_KEY} list. */
export interface IAllowedHarnesses {
	/** The permitted harnesses. Duplicate entries are harmless. */
	readonly harnesses: readonly ManagedThirdPartyHarness[];
	/** Whether the list has entries that are not a known harness ID, which are ignored. */
	readonly hasUnrecognizedEntries: boolean;
}

/**
 * Parse an effective {@link COPILOT_ALLOWED_HARNESSES_KEY} value. Entries other than an exact
 * harness ID are ignored rather than invalidating the list, so a list can name a harness that only
 * newer hosts know without older hosts denying the ones they do know. Returns `undefined` for
 * a value that is not a JSON array, which permits nothing.
 */
export function parseAllowedHarnesses(value: ManagedSettingValue): IAllowedHarnesses | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const errors: ParseError[] = [];
	const entries: unknown = parse(value, errors, { disallowComments: true, allowTrailingComma: false });
	if (errors.length > 0 || !Array.isArray(entries)) {
		return undefined;
	}
	const harnesses = entries.filter(isManagedThirdPartyHarness);
	return { harnesses, hasUnrecognizedEntries: harnesses.length !== entries.length };
}

/** Policy-only configuration projection of the Local harness escape hatch. */
export const TemporaryDefaultToLocalHarnessSettingId = 'chat.temporaryDefaultToLocalHarness';

/**
 * Enterprise-mandated sandbox floor (`sandbox.enabled` in the runtime's managed-settings schema).
 * The runtime owns composing and enforcing this floor — it is `force-on-wins`, so a managed `true`
 * cannot be loosened by the user. VS Code only *reads* it to decide which chat harness to offer,
 * and deliberately declares no configuration policy for it: the control is runtime-owned, and
 * mirroring it as a VS Code policy would invert ownership.
 */
export const COPILOT_SANDBOX_ENABLED_KEY = 'sandbox.enabled';

/** Managed-settings key that requires MCP servers to remain sandboxed. */
export const COPILOT_SANDBOX_MCP_SERVERS_KEY = 'sandbox.sandboxMcpServers';

/** Managed-settings key that requires LSP servers to remain sandboxed. */
export const COPILOT_SANDBOX_LSP_SERVERS_KEY = 'sandbox.sandboxLspServers';

/** Managed-settings key that restricts HTTPS Git authentication inside the sandbox. */
export const COPILOT_SANDBOX_AUTH_GIT_KEY = 'sandbox.auth.git';

/** Managed-settings key that restricts GitHub CLI authentication inside the sandbox. */
export const COPILOT_SANDBOX_AUTH_GH_KEY = 'sandbox.auth.gh';

/** Managed-settings key that permits explicitly bypassing the sandbox. */
export const COPILOT_SANDBOX_ALLOW_BYPASS_KEY = 'sandbox.allowBypass';

/** Managed-settings key that restricts outbound sandbox network access. */
export const COPILOT_SANDBOX_ALLOW_OUTBOUND_KEY = 'sandbox.userPolicy.network.allowOutbound';

/** Managed-settings key that restricts local-network access from the sandbox. */
export const COPILOT_SANDBOX_ALLOW_LOCAL_NETWORK_KEY = 'sandbox.userPolicy.network.allowLocalNetwork';

/** Managed-settings key that supplies the sandbox's network allowlist. */
export const COPILOT_SANDBOX_ALLOWED_HOSTS_KEY = 'sandbox.userPolicy.network.allowedHosts';

/** Managed-settings key that supplies writable sandbox paths. */
export const COPILOT_SANDBOX_READWRITE_PATHS_KEY = 'sandbox.userPolicy.filesystem.readwritePaths';

/** Managed-settings key that supplies read-only sandbox paths. */
export const COPILOT_SANDBOX_READONLY_PATHS_KEY = 'sandbox.userPolicy.filesystem.readonlyPaths';

/** Managed-settings key that supplies denied sandbox paths. */
export const COPILOT_SANDBOX_DENIED_PATHS_KEY = 'sandbox.userPolicy.filesystem.deniedPaths';

/** Managed-settings key that restricts developer tool access from the sandbox. */
export const COPILOT_SANDBOX_ALLOW_DEV_TOOL_ACCESS_KEY = 'sandbox.allowDevToolAccess';

/**
 * Organization help page that clients link to wherever they would otherwise only tell users to
 * contact their administrator. Informational only: it never restricts behavior or counts as
 * governance. Read it through {@link getManagedSupportUrl}, which validates it.
 */
export const COPILOT_COMMUNICATION_SUPPORT_URL_KEY = 'communication.support.url';

/** Auto startup default, read as one atomic value across managed delivery channels. */
export const COPILOT_AUTO_TIER_KEY = 'autoTier';

/**
 * Agent Host Copilot runtime's Fusion tier (`standard`, `high`, `max`, `unmanaged`). Its presence in any channel
 * supersedes {@link COPILOT_AUTO_TIER_KEY} for that runtime, which owns the tier's routing.
 */
export const COPILOT_FUSION_TIER_KEY = 'fusionTier';

/**
 * Managed-settings controls consumed by the delivery pipeline itself rather than by a
 * configuration policy. Native MDM must watch these even though no setting declares them.
 */
export const MANAGED_SETTINGS_CONTROL_DEFINITIONS: IManagedSettingsPolicyDefinitions = {
	...Object.fromEntries(COPILOT_PERMISSION_RULES_KEYS.map(key => [key, { type: 'string' as const }])),
	[COPILOT_DEFAULT_PERMISSIONS_MODE_KEY]: { type: 'string' },
	[COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY]: { type: 'boolean' },
	[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: { type: 'string' },
	'permissions.limitTo': { type: 'string' },
	'permissions.model': { type: 'string' },
	[COPILOT_FORCE_REMOTE_SETTINGS_REFRESH_KEY]: { type: 'boolean' },
	[COPILOT_STRICT_MARKETPLACES_KEY]: { type: 'string' },
	[COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY]: { type: 'boolean' },
	[COPILOT_ALLOWED_HARNESSES_KEY]: { type: 'string' },
	[COPILOT_SANDBOX_ENABLED_KEY]: { type: 'boolean' },
	[COPILOT_SANDBOX_MCP_SERVERS_KEY]: { type: 'boolean' },
	[COPILOT_SANDBOX_LSP_SERVERS_KEY]: { type: 'boolean' },
	[COPILOT_SANDBOX_AUTH_GIT_KEY]: { type: 'boolean' },
	[COPILOT_SANDBOX_AUTH_GH_KEY]: { type: 'boolean' },
	[COPILOT_SANDBOX_ALLOW_BYPASS_KEY]: { type: 'boolean' },
	[COPILOT_SANDBOX_ALLOW_OUTBOUND_KEY]: { type: 'boolean' },
	[COPILOT_SANDBOX_ALLOW_LOCAL_NETWORK_KEY]: { type: 'boolean' },
	[COPILOT_SANDBOX_ALLOWED_HOSTS_KEY]: { type: 'string' },
	[COPILOT_SANDBOX_READWRITE_PATHS_KEY]: { type: 'string' },
	[COPILOT_SANDBOX_READONLY_PATHS_KEY]: { type: 'string' },
	[COPILOT_SANDBOX_DENIED_PATHS_KEY]: { type: 'string' },
	[COPILOT_SANDBOX_ALLOW_DEV_TOOL_ACCESS_KEY]: { type: 'boolean' },
	[COPILOT_AUTO_TIER_KEY]: { type: 'string' },
	[COPILOT_FUSION_TIER_KEY]: { type: 'string' },
	[COPILOT_COMMUNICATION_SUPPORT_URL_KEY]: { type: 'string' },
	// Observe these only for whole-block source selection; Local does not implement their capture semantics.
	'telemetry.capture.prompts': { type: 'boolean' },
	'telemetry.capture.responses': { type: 'boolean' },
	'telemetry.capture.toolArguments': { type: 'boolean' },
	'telemetry.capture.toolOutput': { type: 'boolean' },
	'telemetry.capture.policyDetail': { type: 'boolean' },
};

/** Policy-only configuration delivery slot for {@link COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_KEY}. */
export const COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG = 'chat.customizations.strictPluginOnlyCustomization';

/** Policy-only configuration delivery slot for {@link COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_KEY}. */
export const COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_CONFIG = 'chat.mcp.allowManagedServersOnly';

/** Policy-only configuration delivery slot for {@link COPILOT_ALLOW_MANAGED_HOOKS_ONLY_KEY}. */
export const COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG = 'chat.hooks.allowManagedOnly';

/**
 * Legacy managed-settings key for the default chat model, nested under `permissions` so it flattens
 * to `permissions.model`. Retained for original-schema deployments; superseded by the top-level
 * {@link COPILOT_TOP_LEVEL_MODEL_KEY}, which wins when both are present (see {@link managedModelValue}).
 */
export const COPILOT_MODEL_KEY = 'permissions.model';

/**
 * Canonical top-level managed-settings key for the default chat model (flattens to the bag key
 * `model`). Supersedes the legacy nested {@link COPILOT_MODEL_KEY} when both are present.
 */
export const COPILOT_TOP_LEVEL_MODEL_KEY = 'model';

/**
 * Managed-settings key for how the organization's default model ({@link COPILOT_TOP_LEVEL_MODEL_KEY})
 * ranks against the user's own preferences when a new chat starts. Read it through
 * {@link getManagedModelDefaultMode}.
 */
export const COPILOT_MODEL_DEFAULT_MODE_KEY = 'modelDefaultMode';

/**
 * The {@link COPILOT_MODEL_DEFAULT_MODE_KEY} values. None is a model lock: users can still switch
 * models within a chat.
 *
 * - `enforced`: new chats start on the organization's model, ahead of any personal preference.
 * - `soft`: new chats start on the user's saved `chat.defaultModel`, else the organization's model.
 * - `last-used`: new chats start on the user's saved `chat.defaultModel`, else the model they last
 *   picked deliberately, else the organization's model.
 *
 * An absent or unrecognized value is `enforced`.
 */
export type ManagedModelDefaultMode = 'enforced' | 'soft' | 'last-used';

/** The effective {@link ManagedModelDefaultMode}. Has no effect without an organization model. */
export function getManagedModelDefaultMode(settings: ManagedSettingsData | undefined): ManagedModelDefaultMode {
	const mode = settings?.[COPILOT_MODEL_DEFAULT_MODE_KEY];
	return mode === 'soft' || mode === 'last-used' ? mode : 'enforced';
}

/**
 * Enterprise OTel managed-settings keys. These are the scalar leaves of the canonical
 * `telemetry` block from the cross-client managed-settings schema (see the CLI
 * `ManagedTelemetrySettings`); they flatten to dot-path bag keys via
 * {@link normalizeManagedSettings}, so no {@link STRUCTURED_MANAGED_SETTINGS} entry is needed.
 * The `telemetry.resourceAttributes` and `telemetry.headers` map fields are structured
 * ({@link STRUCTURED_MANAGED_SETTINGS} rows carry them as JSON-encoded objects under their nested
 * keys); `telemetry.serviceName` is a scalar.
 */

/** Managed-settings key for enterprise OTel enablement. */
export const COPILOT_OTEL_ENABLED_KEY = 'telemetry.enabled';

/** Managed-settings key for the enterprise OTLP collector endpoint. */
export const COPILOT_OTEL_ENDPOINT_KEY = 'telemetry.endpoint';

/** Managed-settings key for the enterprise OTel file export destination. */
export const COPILOT_OTEL_FILE_PATH_KEY = 'telemetry.filePath';

/** Managed-settings key for the enterprise OTLP protocol (`http/json`, `http/protobuf`, or `grpc`). */
export const COPILOT_OTEL_PROTOCOL_KEY = 'telemetry.protocol';

/** Managed-settings key for enterprise OTel content capture. */
export const COPILOT_OTEL_CAPTURE_CONTENT_KEY = 'telemetry.captureContent';

/** Managed-settings key for independently governed OTel identity capture. */
export const COPILOT_OTEL_CAPTURE_IDENTITY_KEY = 'telemetry.capture.identity';

/** Managed-settings key that prevents users from enabling OTel content capture themselves. */
export const COPILOT_OTEL_LOCK_CAPTURE_CONTENT_KEY = 'telemetry.lockCaptureContent';

/** Managed-settings key for the OTel `service.name` resource attribute. */
export const COPILOT_OTEL_SERVICE_NAME_KEY = 'telemetry.serviceName';

/** Managed-settings key for additional OTel resource attributes (a `{ [k]: string }` map). */
export const COPILOT_OTEL_RESOURCE_ATTRIBUTES_KEY = 'telemetry.resourceAttributes';

/** Managed-settings key for extra OTLP exporter headers (a `{ [k]: string }` map). */
export const COPILOT_OTEL_HEADERS_KEY = 'telemetry.headers';

/**
 * An empty normalized telemetry block is carried as the JSON string `{}` under `telemetry`.
 * This preserves block presence across IPC and caching without inventing a policy leaf. Like
 * undeclared telemetry leaves, this anchor is discarded by policy projection, not by selection.
 */
const telemetryBlockKey = 'telemetry';

/** The organization communication block, which, like telemetry, is selected whole from one channel. */
const communicationBlockKey = 'communication';

/**
 * Blocks selected in their entirety from the highest-priority channel that supplies them, matching
 * the runtime's composition: omitted leaves never inherit from a weaker managed source. A block key
 * itself, with the value `{}`, is a presence marker for an empty block, not a policy setting.
 */
export const MANAGED_SETTINGS_WHOLE_BLOCK_KEYS: readonly string[] = [telemetryBlockKey, communicationBlockKey];

/** The whole block a canonical bag key belongs to, if any. */
export function getManagedSettingsWholeBlock(key: string): string | undefined {
	return MANAGED_SETTINGS_WHOLE_BLOCK_KEYS.find(block => isManagedSettingInBlock(key, block));
}

const managedSettingValueCallbacks = new Map<string, (policyData: IPolicyData) => ManagedSettingValue | undefined>();

/**
 * Standard pass-through `value` callback for a managed-settings-driven policy: locks the setting
 * to the managed value when the enterprise has set it, and returns `undefined` otherwise so the
 * user's own setting falls through. Use for the common case; policies that combine the managed
 * value with other conditions (e.g. `chat_preview_features_enabled`) keep a custom callback.
 *
 * The callback is memoized per key, so repeated calls for the same key return the SAME function
 * reference. That reference identity is what lets `isSamePolicyDefinition` skip needless
 * re-registration, and memoizing makes the guarantee hold regardless of where the helper is called.
 */
export function managedSettingValue(key: string): (policyData: IPolicyData) => ManagedSettingValue | undefined {
	let callback = managedSettingValueCallbacks.get(key);
	if (!callback) {
		callback = policyData => policyData.managedSettings?.[key];
		managedSettingValueCallbacks.set(key, callback);
	}
	return callback;
}

export type IForceRemoteSettingsRefreshResolution =
	| { readonly effective: true; readonly source: ManagedSettingsChannel }
	| { readonly effective: false };

/**
 * Resolve the fail-closed startup refresh control across every delivery channel, reusing
 * {@link pickManagedSettings} precedence rather than re-implementing it. A non-boolean value is
 * treated as absent, so a malformed high-precedence value cannot mask a well-formed lower one.
 */
export function resolveForceRemoteSettingsRefresh(nativeMdm: ManagedSettingsData | undefined, server: ManagedSettingsData | undefined, file: ManagedSettingsData | undefined): IForceRemoteSettingsRefreshResolution {
	const resolution = pickManagedSettings(nativeMdm, server, file).resolutions.get(COPILOT_FORCE_REMOTE_SETTINGS_REFRESH_KEY);
	const contribution = resolution?.contributions.find(candidate => typeof candidate.value === 'boolean');
	if (!contribution) {
		return { effective: false };
	}
	return contribution.value === true
		? { effective: true, source: contribution.channel }
		: { effective: false };
}

export const IManagedSettingsService = createDecorator<IManagedSettingsService>('managedSettingsService');

/** Read-only access to effective managed settings after channel resolution. */
export interface IManagedSettingsService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeManagedSettings: Event<void>;
	getManagedSettings(): ManagedSettingsData;
	getManagedSettingValue(key: string): ManagedSettingValue | undefined;
}

export class NullManagedSettingsService implements IManagedSettingsService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeManagedSettings = Event.None;

	getManagedSettings(): ManagedSettingsData {
		return {};
	}

	getManagedSettingValue(_key: string): ManagedSettingValue | undefined {
		return undefined;
	}
}

/**
 * The organization's support page from effective managed settings, or `undefined` when unset or
 * invalid. Like the runtime, accepts only an absolute `http` or `https` URL with a host and no
 * surrounding whitespace, so clients never render a dangerous link. Returns the URL as a string so
 * that opening it preserves it exactly.
 */
export function getManagedSupportUrl(service: Pick<IManagedSettingsService, 'getManagedSettingValue'>): string | undefined {
	const value = service.getManagedSettingValue(COPILOT_COMMUNICATION_SUPPORT_URL_KEY);
	if (typeof value !== 'string' || value.trim() !== value) {
		return undefined;
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname ? url.href : undefined;
}

/** Non-empty or malformed managed deny lists require runtime enforcement; rule interpretation remains runtime-owned. */
export function hasManagedPermissionDenials(service: IManagedSettingsService): boolean {
	const value = service.getManagedSettingValue('permissions.deny');
	if (value === undefined) {
		return false;
	}
	if (typeof value !== 'string') {
		return true;
	}
	const errors: ParseError[] = [];
	const rules: unknown = parse(value, errors, { disallowComments: true, allowTrailingComma: false });
	return errors.length > 0 || !Array.isArray(rules) || rules.length > 0;
}

/** Whether an administrator has enabled the temporary Local harness escape hatch. */
export function isTemporaryDefaultToLocalHarnessEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.inspect<boolean>(TemporaryDefaultToLocalHarnessSettingId).policyValue === true;
}

/** Whether effective policy requires Agent Host; explicit Local disablement overrides the temporary Local escape hatch. */
export function requiresCopilotAgentHost(service: IManagedSettingsService, configurationService: IConfigurationService): boolean {
	if (service.getManagedSettingValue(COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY) === false) {
		return true;
	}
	const temporaryDefaultToLocal = configurationService?.inspect<boolean>(TemporaryDefaultToLocalHarnessSettingId).policyValue
		?? service.getManagedSettingValue(COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY);
	if (temporaryDefaultToLocal === true) {
		return false;
	}
	return service.getManagedSettingValue(COPILOT_SANDBOX_ENABLED_KEY) === true || hasManagedPermissionDenials(service);
}

let managedModelValueCallback: ((policyData: IPolicyData) => ManagedSettingValue | undefined) | undefined;

/**
 * Copilot Fusion is the Copilot runtime's name for the virtual Auto model, so a managed `fusion` default selects
 * Auto (github/copilot-agent-runtime#28619). Other values pass through unchanged.
 */
const COPILOT_FUSION_MODEL_ALIAS = 'fusion';

/**
 * Normalizes a managed default-model value: trims it, treats a blank or whitespace-only value as unset, and
 * maps the Copilot Fusion alias to `auto`.
 */
export function normalizeManagedModelId(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) {
		return undefined;
	}
	return trimmed.toLowerCase() === COPILOT_FUSION_MODEL_ALIAS ? 'auto' : trimmed;
}

function normalizeModelValue(value: ManagedSettingValue | undefined): string | undefined {
	return typeof value === 'string' ? normalizeManagedModelId(value) : undefined;
}

/**
 * The organization's default model: the top-level {@link COPILOT_TOP_LEVEL_MODEL_KEY}, falling back to
 * the legacy nested {@link COPILOT_MODEL_KEY} (each normalized by {@link normalizeManagedModelId}).
 */
export function getManagedDefaultModelId(settings: ManagedSettingsData | undefined): string | undefined {
	return normalizeModelValue(settings?.[COPILOT_TOP_LEVEL_MODEL_KEY]) ?? normalizeModelValue(settings?.[COPILOT_MODEL_KEY]);
}

/**
 * `value` callback for the default-chat-model managed setting: resolves the top-level
 * {@link COPILOT_TOP_LEVEL_MODEL_KEY} first, falling back to the legacy nested {@link COPILOT_MODEL_KEY}
 * (each trimmed, blank treated as unset), so the top-level value wins when both are present. Memoized
 * so repeated calls return the same reference, matching the identity contract {@link managedSettingValue}
 * relies on for `isSamePolicyDefinition`.
 */
export function managedModelValue(): (policyData: IPolicyData) => ManagedSettingValue | undefined {
	if (!managedModelValueCallback) {
		managedModelValueCallback = policyData => getManagedDefaultModelId(policyData.managedSettings);
	}
	return managedModelValueCallback;
}

/**
 * `value` callback for the `chat.defaultModel` policy. Locks the setting to the organization's model
 * only in `enforced` mode. In the other modes the setting stays editable, because the user's saved
 * value is their personal default and outranks the organization's model; chat reads the
 * organization's model from managed settings instead (see {@link getManagedModelDefaultMode}).
 */
export function managedDefaultModelPolicyValue(policyData: IPolicyData): ManagedSettingValue | undefined {
	return getManagedModelDefaultMode(policyData.managedSettings) === 'enforced' ? managedModelValue()(policyData) : undefined;
}

/**
 * `value` callback for the `chat.defaultConfiguration` policy: projects the managed
 * {@link COPILOT_DEFAULT_PERMISSIONS_MODE_KEY} onto the setting's `approvals` property, as the
 * JSON-encoded object the setting expects. Like the Copilot runtime, an unrecognized mode starts
 * in Manual, as does a mode the explicit permission restrictions disable.
 */
export function managedDefaultConfigurationValue(policyData: IPolicyData): string | undefined {
	const settings = policyData.managedSettings;
	const mode = settings?.[COPILOT_DEFAULT_PERMISSIONS_MODE_KEY];
	if (typeof mode !== 'string') {
		return undefined;
	}
	// The `chat.defaultConfiguration` approval vocabulary.
	let approvals = 'manual';
	if (mode === 'assisted' && settings?.[COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY] !== true) {
		approvals = 'assisted';
	} else if (mode === 'allow-all' && settings?.[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY] !== 'disable') {
		approvals = 'allowAll';
	}
	return JSON.stringify({ approvals });
}

/** Forces a boolean setting off while the user is governed by managed settings. */
export function managedSettingsDisabledValue(policyData: IPolicyData): boolean | undefined {
	return policyData.managedSettingsActive === true ? false : undefined;
}

/** Whether the Agent Host must deny a harness that cannot enforce Copilot runtime managed settings. */
export function isThirdPartyHarnessDeniedByManagedSettings(harness: ManagedThirdPartyHarness, managedSettings: ManagedSettingsData | undefined, managedSettingsActive: boolean): boolean {
	if (managedSettings?.[COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY] === false) {
		return true;
	}
	const allowedHarnesses = managedSettings?.[COPILOT_ALLOWED_HARNESSES_KEY];
	return allowedHarnesses === undefined ? managedSettingsActive : !parseAllowedHarnesses(allowedHarnesses)?.harnesses.includes(harness);
}

/**
 * Device managed-settings keys VS Code reads: the native MDM watcher's control definitions plus every
 * key a configuration policy declares under `managedSettings`. Keep this in sync when declaring a new
 * policy key. Device keys VS Code does not read (runtime-only controls) never governed the client, so
 * they must not govern the Agent Host either.
 */
const DEVICE_GOVERNANCE_KEYS: ReadonlySet<string> = new Set([
	...Object.keys(MANAGED_SETTINGS_CONTROL_DEFINITIONS),
	COPILOT_ALLOWED_MCP_SERVERS_KEY,
	COPILOT_ALLOW_MANAGED_HOOKS_ONLY_KEY,
	COPILOT_ALLOW_MANAGED_MCP_SERVERS_ONLY_KEY,
	COPILOT_DENIED_MCP_SERVERS_KEY,
	COPILOT_ENABLED_PLUGINS_KEY,
	COPILOT_EXTRA_MARKETPLACES_KEY,
	COPILOT_MODEL_DEFAULT_MODE_KEY,
	COPILOT_MODEL_KEY,
	COPILOT_REMOTE_CONTROL_MODE_KEY,
	COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_KEY,
	COPILOT_TOP_LEVEL_MODEL_KEY,
	COPILOT_OTEL_CAPTURE_CONTENT_KEY,
	COPILOT_OTEL_CAPTURE_IDENTITY_KEY,
	COPILOT_OTEL_ENABLED_KEY,
	COPILOT_OTEL_ENDPOINT_KEY,
	COPILOT_OTEL_FILE_PATH_KEY,
	COPILOT_OTEL_HEADERS_KEY,
	COPILOT_OTEL_LOCK_CAPTURE_CONTENT_KEY,
	COPILOT_OTEL_PROTOCOL_KEY,
	COPILOT_OTEL_RESOURCE_ATTRIBUTES_KEY,
	COPILOT_OTEL_SERVICE_NAME_KEY,
	COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY,
]);

/** One managed-settings channel as reported by the Copilot runtime's `managedSettings.resolve`. */
export interface IManagedSettingsLayer {
	readonly source: string;
	readonly settings?: unknown;
}

const MODEL_DEFAULT_KEYS: readonly string[] = [COPILOT_TOP_LEVEL_MODEL_KEY, COPILOT_MODEL_KEY, COPILOT_FUSION_TIER_KEY];

/** Model defaults don't restrict model choice, and remote control is enforced by the host, not the harness. */
function governsThirdPartyHarnesses(settings: RawManagedSettingsData, key: string): boolean {
	if (isManagedSettingInBlock(key, 'remoteControl') || MODEL_DEFAULT_KEYS.includes(key)) {
		return false;
	}
	// The server may also send the legacy model default inside a permissions block.
	if (key === 'permissions' && isManagedSettingsObject(settings.permissions) && Object.hasOwn(settings.permissions, 'model')) {
		return Object.keys(settings.permissions).length > 1;
	}
	return isRawGovernanceKey(settings, key);
}

/** Checks harness governance per runtime channel. Only device keys read by VS Code participate. */
export function isManagedGovernanceActiveInLayers(layers: readonly IManagedSettingsLayer[]): boolean {
	return layers.some(({ source, settings }) => {
		if (!isManagedSettingsObject(settings)) {
			return false;
		}
		const values = source === 'device' ? normalizeManagedSettings(settings) : settings;
		return Object.keys(values).some(key => (source !== 'device' || DEVICE_GOVERNANCE_KEYS.has(key)) && governsThirdPartyHarnesses(values, key));
	});
}

const thirdPartyAgentEnabledValueCallbacks = new Map<ManagedThirdPartyHarness, (policyData: IPolicyData) => boolean | undefined>();

/**
 * `value` callback for `Claude3PIntegration` and `Codex3PIntegration`: applies the account
 * preview-features restriction and the harness permissions delivered by native MDM. The Agent
 * Host decides managed-settings availability from server and file settings, but the Copilot
 * runtime does not accept the `vscode` block from native MDM, so the client still applies those
 * two keys when native MDM supplies them (their policies declare them `nativeMdmOnly`).
 * Governance presence is left to the host.
 *
 * Memoized per harness so repeated calls return the same reference, matching the identity contract
 * {@link managedSettingValue} relies on for `isSamePolicyDefinition`.
 */
export function thirdPartyAgentEnabledValue(harness: ManagedThirdPartyHarness): (policyData: IPolicyData) => boolean | undefined {
	let callback = thirdPartyAgentEnabledValueCallbacks.get(harness);
	if (!callback) {
		callback = policyData => policyData.chat_preview_features_enabled === false
			|| isThirdPartyHarnessDeniedByManagedSettings(harness, policyData.managedSettings, false)
			? false : undefined;
		thirdPartyAgentEnabledValueCallbacks.set(harness, callback);
	}
	return callback;
}

/** Harness permissions the client applies only when native MDM delivers them. */
export const NATIVE_MDM_HARNESS_PERMISSION_DEFINITIONS: IManagedSettingsPolicyDefinitions = {
	[COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY]: { type: 'boolean', nativeMdmOnly: true },
	[COPILOT_ALLOWED_HARNESSES_KEY]: { type: 'string', nativeMdmOnly: true },
};

export const INativeManagedSettingsService = createDecorator<INativeManagedSettingsService>('nativeManagedSettingsService');

export interface INativeManagedSettingsService {
	readonly _serviceBrand: undefined;
	readonly managedSettings: ManagedSettingsData;
	readonly onDidChangeManagedSettings: Event<ManagedSettingsData>;
	initialize(): Promise<ManagedSettingsData>;
	updatePolicyDefinitions(policyDefinitions: IStringDictionary<PolicyDefinition>): Promise<ManagedSettingsData>;
}

export class NullNativeManagedSettingsService implements INativeManagedSettingsService {
	readonly _serviceBrand: undefined;
	readonly managedSettings: ManagedSettingsData = {};
	readonly onDidChangeManagedSettings = Event.None;

	async initialize(): Promise<ManagedSettingsData> { return this.managedSettings; }
	async updatePolicyDefinitions(): Promise<ManagedSettingsData> { return this.managedSettings; }
}

function flattenManagedSettings(object: unknown): Record<string, string | number | boolean> {
	const result: Record<string, string | number | boolean> = {};
	flattenManagedSettingsValue(object, undefined, result);
	return result;
}

function flattenManagedSettingsValue(value: unknown, prefix: string | undefined, result: Record<string, string | number | boolean>): void {
	if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
		if (prefix !== undefined) {
			result[prefix] = value;
		}
		return;
	}

	if (!isManagedSettingsObject(value)) {
		return;
	}

	for (const key in value) {
		flattenManagedSettingsValue(value[key], prefix ? `${prefix}.${key}` : key, result);
	}
}

function isManagedSettingsObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Aggregate the `managedSettings` declarations of every policy definition into a single
 * key -> definition map. This is the single source of truth for policy-backed Copilot
 * managed-settings keys and drives both server projection and the declaration-driven portion of
 * the native MDM watcher. Transport controls are declared separately.
 */
export function collectManagedSettingsDefinitions(policyDefinitions: IStringDictionary<PolicyDefinition>): IManagedSettingsPolicyDefinitions {
	const definitions: Record<string, IManagedSettingPolicyDefinition> = {};
	for (const policyName in policyDefinitions) {
		const policyManagedSettings = policyDefinitions[policyName].managedSettings;
		if (policyManagedSettings) {
			for (const key in policyManagedSettings) {
				definitions[key] = policyManagedSettings[key];
			}
		}
	}
	return definitions;
}

/**
 * Whether any policy in `policyDefinitions` declares at least one managed-settings key. Cheap
 * existence check (short-circuits) used to decide whether the declaration-driven portion of the
 * native MDM watcher needs updating, without aggregating the full
 * {@link collectManagedSettingsDefinitions} map.
 */
export function hasManagedSettingsDefinitions(policyDefinitions: IStringDictionary<PolicyDefinition>): boolean {
	for (const policyName in policyDefinitions) {
		const policyManagedSettings = policyDefinitions[policyName].managedSettings;
		if (policyManagedSettings && !isEmptyObject(policyManagedSettings)) {
			return true;
		}
	}
	return false;
}

/**
 * Project a raw managed-settings bag onto the declared schema: keep only keys declared by a
 * policy definition whose runtime value matches the declared type. Undeclared keys and
 * type-mismatched values are dropped (with an optional warning). Values are validated, never
 * coerced, so a key declared as `string` keeps its string value untouched.
 *
 * This keeps the server endpoint and native MDM delivery aligned on the same
 * declaration-driven key set and value types. With `resolutions`, a key declared
 * `nativeMdmOnly` is kept only when native MDM supplied its effective value.
 */
export function projectManagedSettings(values: ManagedSettingsData, definitions: IManagedSettingsPolicyDefinitions, onWarn?: (msg: string) => void, resolutions?: ReadonlyMap<string, IManagedSettingResolution>): ManagedSettingsData {
	const projected: Record<string, ManagedSettingValue> = {};
	for (const key in definitions) {
		const value = values[key];
		if (value === undefined || (resolutions && definitions[key].nativeMdmOnly && resolutions.get(key)?.source !== 'nativeMdm')) {
			continue;
		}
		if (typeof value === definitions[key].type) {
			projected[key] = value;
		} else {
			onWarn?.(`Ignoring managed setting "${key}": expected ${definitions[key].type}, got ${typeof value}`);
		}
	}
	return projected;
}

/**
 * A delivery channel that can provide managed settings. Managed settings can be delivered by more
 * than one channel, so this names the known sources to give policy evaluation and the Policy
 * Diagnostics report one shared vocabulary. Extend this union (and {@link MANAGED_SETTINGS_CHANNELS}
 * / {@link pickManagedSettings}) when adding a new channel.
 */
export type ManagedSettingsChannel =
	/** GitHub `/copilot_internal/managed_settings` endpoint (server-delivered). */
	| 'server'
	/** Native MDM: OS registry (Windows) / managed preferences (macOS) via `@vscode/policy-watcher`. */
	| 'nativeMdm'
	/** File on a well-known disk path (`managed-settings.json`). */
	| 'file';

/**
 * The source attributed to an effective managed setting (or to the overall report). A
 * {@link ManagedSettingsChannel} once a channel has won, or `'none'` when no channel contributes.
 */
export type ManagedSettingsSource = ManagedSettingsChannel | 'none';

/**
 * The delivery channels in fixed precedence order (highest first): native MDM → server-delivered →
 * file on disk. This single ordered list drives the per-key resolution in {@link pickManagedSettings}
 * and is the one place to extend when a new channel is introduced. Rationale for the order: the
 * server is harder to bypass than local MDM, and a local file is the most easily tampered with.
 */
export const MANAGED_SETTINGS_CHANNELS: readonly ManagedSettingsChannel[] = ['nativeMdm', 'server', 'file'];

/** A single channel's contribution to a managed-settings key, for provenance in the resolution. */
export interface IManagedSettingsContribution {
	/** The channel that supplied this value. */
	readonly channel: ManagedSettingsChannel;
	/** The value the channel supplied for the key. */
	readonly value: ManagedSettingValue;
}

/** How a single managed-settings key was resolved across the delivery channels. */
export interface IManagedSettingResolution {
	/** The effective (winning) value applied for the key. */
	readonly value: ManagedSettingValue;
	/** The highest-precedence channel supplying the effective value. */
	readonly source: ManagedSettingsChannel;
	/** Every channel that supplied this key, in delivery precedence order. */
	readonly contributions: readonly IManagedSettingsContribution[];
}

/** The result of resolving managed settings across the delivery channels. */
export interface IManagedSettingsPick {
	/** The effective bag, excluding whole-block leaves found only in weaker managed sources. */
	readonly values: ManagedSettingsData;
	/** Per-key provenance: how each key resolved and which channels were overridden. */
	readonly resolutions: ReadonlyMap<string, IManagedSettingResolution>;
	/** Whole-block keys supplied only by weaker blocks, retained for diagnostics but never applied. */
	readonly excludedBlockContributions: ReadonlyMap<string, readonly IManagedSettingsContribution[]>;
	/** The channels that supplied at least one *winning* key, in precedence order. */
	readonly activeSources: readonly ManagedSettingsChannel[];
}

/**
 * Merge the managed-settings bags from every delivery channel.
 *
 * Precedence (highest first): native MDM → server-delivered → file on disk. Unlike a single
 * authoritative source, the channels *are* merged key-by-key: for each key the highest-precedence
 * channel that supplies it wins, but a key that the higher channels never set is still filled in by
 * a lower channel. Telemetry and organization communication instead select the highest-priority
 * block in its entirety, including empty or unrecognized server/file object blocks; native delivery
 * observes declared flat keys only.
 * Omitted leaves cannot inherit from a weaker managed source.
 * Sandbox enablement is force-on-wins; bypass, access and credential authentication are deny-wins so UI consumers
 * cannot discard a sandbox restriction from another channel.
 *
 * The parameter order matches the precedence so call sites read top-to-bottom. Centralizing the
 * resolution here (rather than inlining it at each call site) keeps policy evaluation
 * ({@link AccountPolicyService.getPolicyData}) and the Policy Diagnostics report from drifting apart,
 * and gives one obvious place to extend when a new channel is introduced. Empty or absent channels
 * contribute nothing.
 */
export function pickManagedSettings(nativeMdm: ManagedSettingsData | undefined, server: ManagedSettingsData | undefined, file: ManagedSettingsData | undefined): IManagedSettingsPick {
	const bags: Record<ManagedSettingsChannel, ManagedSettingsData | undefined> = { nativeMdm, server, file };

	// Preserve delivery order for provenance even when a sandbox requirement wins from a later channel.
	const resolutions = new Map<string, { value: ManagedSettingValue; source: ManagedSettingsChannel; contributions: IManagedSettingsContribution[] }>();
	const excludedBlockContributions = new Map<string, IManagedSettingsContribution[]>();
	const blockSources = new Map<string, ManagedSettingsChannel>();
	for (const channel of MANAGED_SETTINGS_CHANNELS) {
		const bag = bags[channel];
		if (!bag) {
			continue;
		}
		// Iterate own keys only (managed-settings bags are untrusted input): avoids enumerating
		// inherited enumerable properties the way `for...in` would.
		for (const key of Object.keys(bag)) {
			const value = bag[key];
			if (value === undefined) {
				continue;
			}
			const existing = resolutions.get(key);
			const block = getManagedSettingsWholeBlock(key);
			if (block) {
				const blockSource = blockSources.get(block) ?? channel;
				blockSources.set(block, blockSource);
				if (channel !== blockSource && !existing) {
					const contributions = excludedBlockContributions.get(key) ?? [];
					contributions.push({ channel, value });
					excludedBlockContributions.set(key, contributions);
					continue;
				}
			}
			if (existing) {
				existing.contributions.push({ channel, value });
				if ((key === COPILOT_REMOTE_CONTROL_MODE_KEY && value === 'disabled' && existing.value !== 'disabled')
					|| ((key === COPILOT_SANDBOX_ENABLED_KEY || key === COPILOT_SANDBOX_MCP_SERVERS_KEY || key === COPILOT_SANDBOX_LSP_SERVERS_KEY) && value === true && existing.value !== true)
					|| ((key === COPILOT_SANDBOX_ALLOW_BYPASS_KEY || key === COPILOT_SANDBOX_ALLOW_OUTBOUND_KEY || key === COPILOT_SANDBOX_ALLOW_LOCAL_NETWORK_KEY || key === COPILOT_SANDBOX_ALLOW_DEV_TOOL_ACCESS_KEY || key === COPILOT_SANDBOX_AUTH_GIT_KEY || key === COPILOT_SANDBOX_AUTH_GH_KEY) && value === false && existing.value !== false)) {
					existing.value = value;
					existing.source = channel;
				}
			} else {
				resolutions.set(key, { value, source: channel, contributions: [{ channel, value }] });
			}
		}
	}

	const activeSources = new Set<ManagedSettingsChannel>();
	const entries: [string, ManagedSettingValue][] = [];
	for (const [key, resolution] of resolutions) {
		entries.push([key, resolution.value]);
		activeSources.add(resolution.source);
	}

	return {
		// Build via Object.fromEntries (define-property semantics) rather than bracket assignment so
		// an untrusted `__proto__` key can't corrupt the merged bag's prototype chain.
		values: Object.fromEntries(entries),
		excludedBlockContributions,
		resolutions,
		// Preserve precedence order for a stable, readable report.
		activeSources: MANAGED_SETTINGS_CHANNELS.filter(channel => activeSources.has(channel)),
	};
}

// --- File-based managed settings ---

/** macOS well-known path for file-based managed settings. */
export const MANAGED_SETTINGS_MACOS_FILE_PATH = '/Library/Application Support/GitHubCopilot/managed-settings.json';

/** Linux well-known path for file-based managed settings. */
export const MANAGED_SETTINGS_LINUX_FILE_PATH = '/etc/github-copilot/managed-settings.json';

/** Windows directory name under %ProgramFiles% for file-based managed settings. */
export const MANAGED_SETTINGS_WINDOWS_DIR = 'GitHubCopilot';

/** Managed settings file name. */
export const MANAGED_SETTINGS_FILE_NAME = 'managed-settings.json';

/**
 * Descriptor for a structured (object/array) managed setting: one carried across every delivery
 * channel as a canonical JSON string under a single key. This table is the single place that
 * knows how to turn a managed-settings schema field into that canonical value, so adding a
 * structured key is one row here (plus the policy declaration that reads the bag key).
 *
 * `key` is both the source field name read from the parsed input and the canonical bag key the
 * JSON string is stored under — for structured settings these are identical by contract (a
 * structured key's bag name matches the schema field exactly; only scalar settings flatten to a
 * differently-shaped dot-path, and those don't go through this table).
 */
interface IStructuredManagedSetting {
	/** Source field name read from the parsed input, and the canonical bag key the JSON string is stored under. */
	readonly key: string;
	/**
	 * Normalize the raw value into the canonical pre-stringify shape an admin authors via native
	 * MDM. Return `undefined` to omit the key (absent or malformed value). Note an empty array (the
	 * `strictKnownMarketplaces` lockdown case) is returned as-is, not omitted.
	 */
	readonly encode: (value: unknown, onWarn?: (msg: string) => void) => unknown;
}

/**
 * Encode a managed-settings value into a canonical `{ [k]: string }` map: keeps string values
 * as-is and coerces number/boolean values to strings; drops keys with non-primitive values.
 * Returns `undefined` for a non-object input so the structured key is omitted.
 */
function encodeStringMap(value: unknown): Record<string, string> | undefined {
	if (!isObject(value)) {
		return undefined;
	}
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(value)) {
		if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
			continue; // defend the shared normalizer against prototype pollution
		}
		if (isString(v)) {
			out[k] = v;
		} else if (typeof v === 'number' || typeof v === 'boolean') {
			out[k] = String(v);
		}
	}
	return out;
}

/** Pass an object value through unchanged; omit the key for any non-object value. */
function encodeObject(value: unknown): object | undefined {
	return isObject(value) ? value : undefined;
}

/** Pass an array value through unchanged (including an empty array); omit the key otherwise. */
function encodeArray(value: unknown): unknown[] | undefined {
	return Array.isArray(value) ? value : undefined;
}

/**
 * Encode the schema's `{ [id]: { source, autoUpdate? } }` marketplace map into the canonical
 * policy dict; drops malformed entries (with an optional warning) and omits
 * the key when there are none.
 */
function encodeExtraMarketplaces(value: unknown, onWarn?: (msg: string) => void): ExtraKnownMarketplacesConfigDict | undefined {
	return extraKnownMarketplacesToConfigDict(normalizeExtraKnownMarketplaces(value, onWarn));
}

const STRUCTURED_MANAGED_SETTINGS: readonly IStructuredManagedSetting[] = [
	...COPILOT_PERMISSION_RULES_KEYS.map(key => ({ key, encode: (value: unknown) => value })),
	{
		// Carried whatever its shape: an invalid value must still mask a weaker channel's list,
		// which omitting it here would let through. `parseAllowedHarnesses` validates on read.
		key: COPILOT_ALLOWED_HARNESSES_KEY,
		encode: value => value,
	},
	{
		key: COPILOT_SANDBOX_ALLOWED_HOSTS_KEY,
		encode: encodeArray,
	},
	{
		key: COPILOT_SANDBOX_READWRITE_PATHS_KEY,
		encode: encodeArray,
	},
	{
		key: COPILOT_SANDBOX_READONLY_PATHS_KEY,
		encode: encodeArray,
	},
	{
		key: COPILOT_SANDBOX_DENIED_PATHS_KEY,
		encode: encodeArray,
	},
	{
		key: COPILOT_AUTO_TIER_KEY,
		encode: value => value,
	},
	{
		key: COPILOT_FUSION_TIER_KEY,
		encode: value => value,
	},
	{
		key: COPILOT_ENABLED_PLUGINS_KEY,
		encode: encodeObject,
	},
	{
		key: COPILOT_STRICT_MARKETPLACES_KEY,
		encode: encodeArray,
	},
	{
		key: COPILOT_ALLOWED_MCP_SERVERS_KEY,
		encode: encodeArray,
	},
	{
		key: COPILOT_DENIED_MCP_SERVERS_KEY,
		encode: encodeArray,
	},
	{
		key: COPILOT_EXTRA_MARKETPLACES_KEY,
		encode: encodeExtraMarketplaces,
	},
	{
		// Nested under `telemetry`; carried as a JSON-encoded `{ [k]: string }` map. Non-string
		// primitive values are coerced to strings; non-primitive values are dropped.
		key: COPILOT_OTEL_RESOURCE_ATTRIBUTES_KEY,
		encode: encodeStringMap,
	},
	{
		// Nested under `telemetry`; carried as a JSON-encoded `{ [k]: string }` map of OTLP headers.
		key: COPILOT_OTEL_HEADERS_KEY,
		encode: encodeStringMap,
	},
];

/**
 * Read a (possibly nested) dot-separated key from a parsed managed-settings object, e.g.
 * `telemetry.resourceAttributes`. Returns `undefined` if any path segment is missing or not an
 * object. Single-segment keys behave like a plain property read.
 */
function readNestedManagedKey(obj: Record<string, unknown>, dottedKey: string): unknown {
	let current: unknown = obj;
	for (const segment of dottedKey.split('.')) {
		if (!isObject(current)) {
			return undefined;
		}
		current = (current as Record<string, unknown>)[segment];
	}
	return current;
}

/**
 * Return a copy of `obj` with the (possibly nested) dot-separated key removed, cloning only the
 * objects along the touched path so the original (and any shared sub-objects) stay untouched. The
 * spread-then-`delete` shape matches a destructuring rest: it copies own enumerable keys (including
 * an own `__proto__`) without triggering the inherited `__proto__` setter.
 */
function withNestedManagedKeyDeleted(obj: Record<string, unknown>, dottedKey: string): Record<string, unknown> {
	const dot = dottedKey.indexOf('.');
	if (dot === -1) {
		const clone = { ...obj };
		delete clone[dottedKey];
		return clone;
	}
	const head = dottedKey.slice(0, dot);
	const child = obj[head];
	if (!isObject(child)) {
		return obj;
	}
	return { ...obj, [head]: withNestedManagedKeyDeleted(child as Record<string, unknown>, dottedKey.slice(dot + 1)) };
}

/**
 * Normalize a parsed managed-settings object (from the server `managed_settings` API, a file on
 * disk, or any other source using the managed-settings schema) into the canonical
 * `ManagedSettingsData` bag that the policy framework consumes. This is the **single**
 * normalization path for all delivery channels, so downstream projection and policy `value()`
 * callbacks behave identically regardless of source. It does not enforce the declared
 * `managedSettings` schema — dropping undeclared or type-mismatched keys happens later, at
 * {@link projectManagedSettings}.
 *
 * - Scalar leaves (`permissions.*` and any forward-compatible scalar keys) are flattened into
 *   dot-separated keys.
 * - Structured settings (declared in {@link STRUCTURED_MANAGED_SETTINGS}) are carried as canonical
 *   JSON strings under a single key each — the same shape an admin authors via native MDM.
 *   `PolicyConfiguration` parses the JSON back into the object-typed setting on read.
 *   `extraKnownMarketplaces` is normalized from the schema's `{ [id]: { source, autoUpdate? } }`
 *   map to the policy-backed marketplace dict.
 * - Telemetry and organization communication blocks with no representable leaves retain a JSON
 *   `{}` anchor under the block key, so an empty or future-only block still takes precedence over
 *   lower managed sources.
 *
 * Malformed marketplace entries are dropped (with an optional warning via {@link onWarn}) rather
 * than throwing, so a bad enterprise settings file degrades gracefully instead of blocking startup.
 */
export function normalizeManagedSettings(parsed: Record<string, unknown>, onWarn?: (msg: string) => void): ManagedSettingsData {
	// Spread + delete (not for..in + assignment) so the scalar remainder keeps exact `{ ...rest }`
	// semantics: it never triggers the inherited `__proto__` setter for a source-sent own
	// `__proto__` key, matching a destructuring rest. Structured keys may be nested (e.g.
	// `telemetry.resourceAttributes`), so removal clones only the touched path.
	let scalarRest: Record<string, unknown> = { ...parsed };
	const presentBlocks = MANAGED_SETTINGS_WHOLE_BLOCK_KEYS.filter(block => Object.hasOwn(parsed, block) && isObject(parsed[block]));
	for (const block of MANAGED_SETTINGS_WHOLE_BLOCK_KEYS) {
		if (!presentBlocks.includes(block)) {
			// A scalar named like a block is not a block (nor a serialized presence anchor in raw input).
			delete scalarRest[block];
		}
	}
	for (const setting of STRUCTURED_MANAGED_SETTINGS) {
		scalarRest = withNestedManagedKeyDeleted(scalarRest, setting.key);
	}

	const result: Record<string, ManagedSettingValue> = { ...flattenManagedSettings(scalarRest) };

	for (const setting of STRUCTURED_MANAGED_SETTINGS) {
		const encoded = setting.encode(readNestedManagedKey(parsed, setting.key), onWarn);
		if (encoded !== undefined) {
			result[setting.key] = JSON.stringify(encoded);
		}
	}

	for (const block of presentBlocks) {
		if (!Object.keys(result).some(key => isManagedSettingInBlock(key, block))) {
			result[block] = '{}';
		}
	}

	// Preserve future permission keys even when their values contain no scalar leaves.
	if (isObject(parsed.permissions)) {
		for (const [key, value] of Object.entries(parsed.permissions)) {
			const flatKey = `permissions.${key}`;
			if (value !== undefined && !Object.keys(result).some(key => key === flatKey || key.startsWith(`${flatKey}.`))) {
				const encoded = JSON.stringify(value);
				if (encoded !== undefined) {
					result[flatKey] = encoded;
				}
			}
		}
	}

	return result;
}

/**
 * Normalize the schema's `{ [id]: { source, autoUpdate? } }` marketplace map into an
 * {@link IExtraKnownMarketplaceEntry} array, preserving the marketplace `name`,
 * source discriminator, and any `ref`. Malformed or off-spec entries are dropped
 * (with an optional warning via {@link onWarn}).
 */
function normalizeExtraKnownMarketplaces(value: unknown, onWarn?: (msg: string) => void): IExtraKnownMarketplaceEntry[] | undefined {
	if (!isObject(value)) {
		return undefined;
	}
	const seen = new Set<string>();
	const entries: IExtraKnownMarketplaceEntry[] = [];
	for (const [name, entry] of Object.entries(value)) {
		if (!isObject(entry) || !isObject((entry as Record<string, unknown>).source)) {
			onWarn?.(`Skipping malformed extraKnownMarketplaces entry "${name}": expected { source: { source, repo|url } }`);
			continue;
		}
		const rawEntry = entry as Record<string, unknown>;
		const src = rawEntry.source as { source?: string; repo?: string; url?: string; ref?: string };
		const autoUpdate = typeof rawEntry.autoUpdate === 'boolean' ? rawEntry.autoUpdate : undefined;
		if (rawEntry.autoUpdate !== undefined && autoUpdate === undefined) {
			onWarn?.(`Ignoring invalid autoUpdate for extraKnownMarketplaces entry "${name}": expected boolean`);
		}
		let normalized: IExtraKnownMarketplaceEntry | undefined;
		if (src.source === 'github' && isString(src.repo)) {
			normalized = { name, ...(autoUpdate === undefined ? {} : { autoUpdate }), source: { source: 'github', repo: src.repo, ...(src.ref ? { ref: src.ref } : {}) } };
		} else if (src.source === 'git' && isString(src.url)) {
			normalized = { name, ...(autoUpdate === undefined ? {} : { autoUpdate }), source: { source: 'git', url: src.url, ...(src.ref ? { ref: src.ref } : {}) } };
		} else if (src.source === 'github' || src.source === 'git') {
			onWarn?.(`Skipping extraKnownMarketplaces entry "${name}": source "${src.source}" requires ${src.source === 'github' ? '"repo"' : '"url"'}`);
		} else {
			onWarn?.(`Skipping extraKnownMarketplaces entry "${name}": unknown source type "${src.source}"`);
		}
		if (normalized && !seen.has(name)) {
			seen.add(name);
			entries.push(normalized);
		}
	}
	return entries;
}

export const IFileManagedSettingsService = createDecorator<IFileManagedSettingsService>('fileManagedSettingsService');

export interface IFileManagedSettingsService {
	readonly _serviceBrand: undefined;
	readonly rawManagedSettings: RawManagedSettingsData;
	readonly managedSettings: ManagedSettingsData;
	readonly onDidChangeRawManagedSettings: Event<RawManagedSettingsData>;
	readonly onDidChangeManagedSettings: Event<ManagedSettingsData>;
	initialize(): Promise<ManagedSettingsData>;
}

export class NullFileManagedSettingsService implements IFileManagedSettingsService {
	readonly _serviceBrand: undefined;
	readonly rawManagedSettings: RawManagedSettingsData = {};
	readonly managedSettings: ManagedSettingsData = {};
	readonly onDidChangeRawManagedSettings = Event.None;
	readonly onDidChangeManagedSettings = Event.None;

	async initialize(): Promise<ManagedSettingsData> { return this.managedSettings; }
}
