/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../nls.js';
import { ChatExternalSessionsMode, DEFAULT_EDIT_AUTO_APPROVE_PATTERNS, type ChatEditAutoApprovePatterns, type IChatSensitiveEditLocation } from '../../chat/common/chatSettings.js';
import type { IMcpServerConfiguration } from '../../mcp/common/mcpPlatformTypes.js';
import { TelemetryConfiguration, TelemetryLevel } from '../../telemetry/common/telemetry.js';
import { telemetryLevelToAgentHostValue } from './agentHostTelemetry.js';
import { SessionConfigKey, type SessionSandboxEnabled } from './sessionConfigKeys.js';
import { MissionControlUseLocalCredentialsConfigKey } from './missionControlEnvironment.js';
import type { IShellInitScript } from './shellInitScript.js';
import type { SessionConfigPropertySchema, SessionConfigSchema } from './state/protocol/commands.js';
import { JsonRpcErrorCodes, ProtocolError } from './state/sessionProtocol.js';
import { MODEL_ROUTER_DEFAULT_DECISION_MODEL, ModelRouterDecisionModelConfigKey, ModelRouterEnabledConfigKey } from './modelRouterConfig.js';
import { NeedsYouDecisionsConfigKey, InboxPrioritiesDecisionsConfigKey } from './agentDecisions.js';

// ---- Schema builder --------------------------------------------------------

/**
 * A schema property with a phantom TypeScript type and a precomputed
 * runtime validator.
 *
 * The `<T>` type parameter is the developer's assertion about the
 * property's runtime shape; the validator derived from `protocol`
 * (`type`, `enum`, `items`, `properties`, `required`) enforces it at
 * runtime.
 */
export interface ISchemaProperty<T> {
	readonly protocol: SessionConfigPropertySchema;
	/**
	 * Returns `true` iff `value` conforms to {@link protocol}. Narrows
	 * the type to `T` for callers. The boolean form is preferred for
	 * control flow; use {@link assertValid} when you want a descriptive
	 * error for the offending path.
	 */
	validate(value: unknown): value is T;
	/**
	 * Throws a {@link ProtocolError} with `JsonRpcErrorCodes.InvalidParams`
	 * describing the offending path (e.g. `'permissions.allow[2]'`) when
	 * `value` does not conform to {@link protocol}. Otherwise returns and
	 * narrows the type to `T`.
	 *
	 * @param path Dotted path prefix to embed in error messages. Defaults
	 * to empty (the value itself).
	 */
	assertValid(value: unknown, path?: string): asserts value is T;
}

/**
 * Defines a strongly-typed schema property whose runtime validator is
 * derived from the supplied JSON-schema descriptor.
 */
export function schemaProperty<T>(protocol: SessionConfigPropertySchema): ISchemaProperty<T> {
	const assertFn = buildAssert(protocol);
	const assertValid = (value: unknown, path: string = ''): asserts value is T => assertFn(value, path);
	const validate = (value: unknown): value is T => {
		try {
			assertFn(value, '');
			return true;
		} catch {
			return false;
		}
	};
	return { protocol, validate, assertValid };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SchemaDefinition = Record<string, ISchemaProperty<any>>;

export type SchemaValue<P> = P extends ISchemaProperty<infer T> ? T : never;

export type SchemaValues<D extends SchemaDefinition> = {
	[K in keyof D]?: SchemaValue<D[K]>;
};

/**
 * A bundle of named schema properties plus helpers for serializing to the
 * protocol shape, validating a values bag at write sites, and validating
 * a single key at read sites.
 */
export interface ISchema<D extends SchemaDefinition> {
	readonly definition: D;
	/** Returns the protocol-serializable schema for this bundle. */
	toProtocol(): SessionConfigSchema;
	/**
	 * Validates each known key in `values` against its schema and returns
	 * a new plain record. Throws a {@link ProtocolError} with a path like
	 * `'permissions.allow[2]'` when any supplied value fails validation.
	 * Unknown keys are passed through untouched for forward-compatibility.
	 */
	values(values: SchemaValues<D>): Record<string, unknown>;
	/**
	 * Returns `true` iff `value` validates against the schema for `key`.
	 * Unknown keys return `false`.
	 */
	validate<K extends keyof D & string>(key: K, value: unknown): value is SchemaValue<D[K]>;
	/**
	 * Throws a {@link ProtocolError} describing the offending path when
	 * `value` does not validate against the schema for `key`, or when
	 * `key` is not defined in the schema.
	 */
	assertValid<K extends keyof D & string>(key: K, value: unknown): asserts value is SchemaValue<D[K]>;
	/**
	 * Returns a fully-typed values bag by validating each key of the
	 * schema against `values` and falling back to the default when
	 * the incoming value is missing or fails validation.
	 *
	 * Semantics: for every key declared in the schema `definition`:
	 * - if `values[key]` validates, it is kept;
	 * - else if `key` is present in `defaults`, the default is used;
	 * - else the key is omitted from the result.
	 *
	 * This means callers MAY supply defaults for only a subset of the
	 * schema — keys not present in `defaults` are simply left unset
	 * when the incoming value is missing or invalid. This is useful
	 * when some properties (e.g. per-session `permissions`) should be
	 * inherited from a higher scope rather than materialized on every
	 * new session.
	 *
	 * Intended for sanitizing untrusted input at protocol boundaries
	 * (e.g. `resolveSessionConfig`). Keys that fail validation are
	 * silently replaced with their default or dropped; use
	 * {@link values} or {@link assertValid} when you want a descriptive
	 * {@link ProtocolError} instead.
	 */
	validateOrDefault<T extends Partial<{ [K in keyof D]: SchemaValue<D[K]> }>>(values: { [K in keyof T]?: unknown } | undefined, defaults: T): T;
}

export function createSchema<D extends SchemaDefinition>(definition: D): ISchema<D> {
	return {
		definition,
		toProtocol(): SessionConfigSchema {
			const properties: Record<string, SessionConfigPropertySchema> = {};
			for (const key of Object.keys(definition)) {
				properties[key] = definition[key].protocol;
			}
			return { type: 'object', properties };
		},
		values(values) {
			const raw = values as Record<string, unknown>;
			for (const key of Object.keys(definition)) {
				const value = raw[key];
				if (value === undefined) {
					continue;
				}
				// Local with explicit annotation so TypeScript accepts the
				// assertion-signature call (per TS4104).
				const prop: ISchemaProperty<unknown> = definition[key];
				prop.assertValid(value, key);
			}
			return { ...raw };
		},
		validate<K extends keyof D & string>(key: K, value: unknown): value is SchemaValue<D[K]> {
			const prop = definition[key];
			return prop ? prop.validate(value) : false;
		},
		assertValid<K extends keyof D & string>(key: K, value: unknown): asserts value is SchemaValue<D[K]> {
			const prop: ISchemaProperty<unknown> | undefined = definition[key];
			if (!prop) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Unknown schema key '${key}'`);
			}
			// Re-bind post-narrowing to keep the call target explicitly typed
			// (required for assertion-signature calls, TS4104).
			const narrowed: ISchemaProperty<unknown> = prop;
			narrowed.assertValid(value, key);
		},
		validateOrDefault<T extends Partial<{ [K in keyof D]: SchemaValue<D[K]> }>>(values: { [K in keyof T]?: unknown } | undefined, defaults: T): T {
			const result: Record<string, unknown> = {};
			const raw: { [K in keyof T]?: unknown } = values ?? {};
			for (const key of Object.keys(definition)) {
				const prop = definition[key];
				const candidate = raw[key];
				if (candidate !== undefined && prop.validate(candidate)) {
					result[key] = candidate;
				} else if (Object.prototype.hasOwnProperty.call(defaults, key)) {
					result[key] = (defaults as Record<string, unknown>)[key];
				}
				// else: key not in defaults and incoming value missing/invalid
				// → leave unset so higher-scope defaults can fill in.
			}
			return result as T;
		},
	};
}

// ---- Validator derivation --------------------------------------------------

/**
 * A validator that throws a {@link ProtocolError} annotated with the
 * offending path when `value` does not conform, or returns normally
 * when it does.
 */
type AssertValidator = (value: unknown, path: string) => void;

function buildAssert(schema: SessionConfigPropertySchema): AssertValidator {
	if (schema.type === 'object' && (schema.properties || schema.additionalProperties)) {
		const propAsserts: Record<string, AssertValidator> = {};
		const properties = schema.properties ?? {};
		for (const key of Object.keys(properties)) {
			propAsserts[key] = buildAssert(properties[key] as SessionConfigPropertySchema);
		}
		const required = new Set(schema.required ?? []);
		const additionalAssert = schema.additionalProperties ? buildAssert(schema.additionalProperties as SessionConfigPropertySchema) : undefined;
		return (value, path) => {
			if (typeof value !== 'object' || value === null || Array.isArray(value)) {
				throw invalidParams(path, 'object', value);
			}
			const obj = value as Record<string, unknown>;
			for (const key of Object.keys(propAsserts)) {
				const childPath = joinPath(path, key);
				if (obj[key] === undefined) {
					if (required.has(key)) {
						throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Missing required property at '${childPath}'`);
					}
					continue;
				}
				propAsserts[key](obj[key], childPath);
			}
			if (additionalAssert) {
				for (const key of Object.keys(obj)) {
					if (!Object.hasOwn(propAsserts, key)) {
						additionalAssert(obj[key], joinPath(path, key));
					}
				}
			}
		};
	}
	if (schema.type === 'array' && schema.items) {
		const itemAssert = buildAssert(schema.items as SessionConfigPropertySchema);
		return (value, path) => {
			if (!Array.isArray(value)) {
				throw invalidParams(path, 'array', value);
			}
			for (let i = 0; i < value.length; i++) {
				itemAssert(value[i], `${path}[${i}]`);
			}
		};
	}
	return buildPrimitiveAssert(schema);
}

function buildPrimitiveAssert(schema: SessionConfigPropertySchema): AssertValidator {
	const enumDynamic = schema.enumDynamic === true;
	return (value, path) => {
		switch (schema.type) {
			case 'string': if (typeof value !== 'string') { throw invalidParams(path, 'string', value); } break;
			case 'number': if (typeof value !== 'number') { throw invalidParams(path, 'number', value); } break;
			case 'boolean': if (typeof value !== 'boolean') { throw invalidParams(path, 'boolean', value); } break;
			case 'array': if (!Array.isArray(value)) { throw invalidParams(path, 'array', value); } break;
			case 'object': if (typeof value !== 'object' || value === null || Array.isArray(value)) { throw invalidParams(path, 'object', value); } break;
		}
		if (schema.enum && !enumDynamic && !schema.enum.includes(value as string)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Invalid value at '${path || '<root>'}': ${safeStringify(value)} is not one of [${schema.enum.map(v => JSON.stringify(v)).join(', ')}]`);
		}
	};
}

function invalidParams(path: string, expected: string, value: unknown): ProtocolError {
	return new ProtocolError(JsonRpcErrorCodes.InvalidParams, `Invalid value at '${path || '<root>'}': expected ${expected}, got ${safeStringify(value)}`);
}

function joinPath(parent: string, key: string): string {
	return parent ? `${parent}.${key}` : key;
}

function safeStringify(value: unknown): string {
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

// ---- Platform-owned schema -------------------------------------------------

export type AutoApproveLevel = 'default' | 'assisted' | 'autoApprove';

export type SessionMode = 'interactive' | 'plan' | 'autopilot';

/** Additive permission lists with deny-before-ask-before-allow precedence. */
export interface IPermissionsValue {
	readonly allow: readonly string[];
	readonly deny: readonly string[];
	readonly ask?: readonly string[];
}

const permissionsProperty = schemaProperty<IPermissionsValue>({
	type: 'object',
	title: localize('agentHost.sessionConfig.permissions', "Permissions"),
	description: localize('agentHost.sessionConfig.permissionsDescription', "Permission rules: a tool name or Tool(specifier), e.g. Shell(npm run *), WebFetch(example.com), WebFetch(example.com/docs/*), Read(./src/**), Edit(./docs/**), Mcp(server), or Mcp(server/tool). Shell specifiers support wildcards, /regex/flags, and commandLine:<specifier> for the full command line. Deny rules reject matching calls; ask rules require confirmation before allow rules or implicit defaults. Updated automatically when approving \"in this Session\" or \"Always Allow\"."),
	properties: {
		allow: {
			type: 'array',
			title: localize('agentHost.sessionConfig.permissions.allow', "Allowed permission rules"),
			items: {
				type: 'string',
				title: localize('agentHost.sessionConfig.permissions.rule', "Permission rule"),
			},
		},
		deny: {
			type: 'array',
			title: localize('agentHost.sessionConfig.permissions.deny', "Denied permission rules"),
			items: {
				type: 'string',
				title: localize('agentHost.sessionConfig.permissions.rule', "Permission rule"),
			},
		},
		ask: {
			type: 'array',
			title: localize('agentHost.sessionConfig.permissions.ask', "Permission Rules Requiring Confirmation"),
			items: {
				type: 'string',
				title: localize('agentHost.sessionConfig.permissions.rule', "Permission rule"),
			},
		},
	},
	default: { allow: [], deny: [] },
	sessionMutable: true,
	chatMutable: true,
});

/**
 * Scripts the client generated for this session, sourced before every built-in
 * shell tool command (see `common/shellInitScript.ts`). Written by the
 * workbench and consumed by the Copilot provider; `readOnly` because no user
 * edits it directly, `sessionMutable` because the selected Python environment
 * can change while a session is live. The value is transient and omitted from
 * persisted session config.
 *
 * Deliberately has no `default`: an absent value means "nothing to apply",
 * which must stay distinguishable from an explicit empty array (clear).
 */
const shellInitScriptsProperty = schemaProperty<readonly IShellInitScript[]>({
	type: 'array',
	title: localize('agentHost.sessionConfig.shellInitScripts', "Shell Init Script"),
	description: localize('agentHost.sessionConfig.shellInitScriptsDescription', "A script sourced before each built-in shell tool command."),
	items: {
		type: 'object',
		title: localize('agentHost.sessionConfig.shellInitScripts.item', "Shell Init Script"),
		properties: {
			shell: {
				type: 'string',
				title: localize('agentHost.sessionConfig.shellInitScripts.shell', "Shell"),
				enum: ['bash', 'powershell'],
			},
			script: {
				type: 'string',
				title: localize('agentHost.sessionConfig.shellInitScripts.script', "Script"),
			},
		},
		required: ['shell', 'script'],
	},
	readOnly: true,
	sessionMutable: true,
});

const sensitiveEditLocationsProperty = schemaProperty<readonly IChatSensitiveEditLocation[]>({
	type: 'array',
	title: localize('agentHost.sessionConfig.sensitiveEditLocations', "Sensitive Edit Locations"),
	description: localize('agentHost.sessionConfig.sensitiveEditLocationsDescription', "Workspace-relative customization locations whose edits always require confirmation."),
	items: {
		type: 'object',
		title: localize('agentHost.sessionConfig.sensitiveEditLocations.item', "Sensitive Edit Location"),
		properties: {
			path: {
				type: 'string',
				title: localize('agentHost.sessionConfig.sensitiveEditLocations.path', "Path"),
			},
			isDirectory: {
				type: 'boolean',
				title: localize('agentHost.sessionConfig.sensitiveEditLocations.isDirectory', "Directory"),
			},
		},
		required: ['path', 'isDirectory'],
	},
	readOnly: true,
	sessionMutable: true,
});

/**
 * Session-config properties owned by the platform itself — i.e. consumed
 * by the agent host rather than by any particular agent.
 *
 * Agents extend this schema by spreading `platformSessionSchema.definition`
 * into their own {@link createSchema} call together with any
 * provider-specific properties.
 */
export const platformSessionSchema = createSchema({
	[SessionConfigKey.SandboxEnabled]: schemaProperty<SessionSandboxEnabled>({
		type: 'string',
		title: localize('agentHost.sessionConfig.sandboxEnabled', "Sandbox"),
		description: localize('agentHost.sessionConfig.sandboxEnabledDescription', "Sandbox behavior for this session. Default follows the global setting."),
		enum: ['default', 'on', 'off'],
		sessionMutable: true,
		chatMutable: true,
	}),
	[SessionConfigKey.SandboxSource]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.sessionConfig.sandboxSource', "Sandbox Source"),
		description: localize('agentHost.sessionConfig.sandboxSourceDescription', "Identifies which client profile's sandbox settings apply to this chat."),
		sessionMutable: true,
		chatMutable: true,
	}),
	[SessionConfigKey.AutoApprove]: schemaProperty<AutoApproveLevel>({
		type: 'string',
		title: localize('agentHost.sessionConfig.autoApprove', "Approvals"),
		description: localize('agentHost.sessionConfig.autoApproveDescription', "Tool approval behavior for this session"),
		enum: ['default', 'assisted', 'autoApprove'],
		enumLabels: [
			localize('agentHost.sessionConfig.autoApprove.default', "Manual permissions"),
			localize('agentHost.sessionConfig.autoApprove.assisted', "Assisted permissions"),
			localize('agentHost.sessionConfig.autoApprove.bypass', "Allow all"),
		],
		enumDescriptions: [
			localize('agentHost.sessionConfig.autoApprove.defaultDescription', "Asks when approval settings don't apply"),
			localize('agentHost.sessionConfig.autoApprove.assistedDescription', "Evaluates risk before running tools"),
			localize('agentHost.sessionConfig.autoApprove.bypassDescription', "Runs tool calls without asking"),
		],
		default: 'default',
		sessionMutable: true,
		chatMutable: true,
	}),
	[SessionConfigKey.Permissions]: permissionsProperty,
	[SessionConfigKey.Mode]: schemaProperty<SessionMode>({
		type: 'string',
		title: localize('agentHost.sessionConfig.mode', "Agent Mode"),
		description: localize('agentHost.sessionConfig.modeDescription', "How the agent should approach this turn"),
		enum: ['interactive', 'plan', 'autopilot'],
		enumLabels: [
			localize('agentHost.sessionConfig.mode.interactive', "Interactive"),
			localize('agentHost.sessionConfig.mode.plan', "Plan"),
			localize('agentHost.sessionConfig.mode.autopilot', "Autopilot"),
		],
		enumDescriptions: [
			localize('agentHost.sessionConfig.mode.interactiveDescription', "Step-by-step collaboration"),
			localize('agentHost.sessionConfig.mode.planDescription', "Plan first, execute when ready"),
			localize('agentHost.sessionConfig.mode.autopilotDescription', "Works autonomously within permissions"),
		],
		default: 'interactive',
		sessionMutable: true,
		chatMutable: true,
	}),
	[SessionConfigKey.ShellInitScripts]: shellInitScriptsProperty,
	[SessionConfigKey.SensitiveEditLocations]: sensitiveEditLocationsProperty,
});

/**
 * Rewrites a legacy `autoApprove='autopilot'` config value — used before
 * Autopilot moved from the `autoApprove` axis onto the orthogonal `mode`
 * axis — into the current two-axis shape:
 *
 *  - `autoApprove='autopilot'` + `mode='plan'`  → `mode='plan'`, `autoApprove='default'`
 *    (legacy `plan` took precedence over autopilot when resolving the SDK mode).
 *  - `autoApprove='autopilot'` + any other mode → `mode='autopilot'`, `autoApprove='default'`.
 *
 * Returns a shallow copy with the migration applied, or the original
 * reference unchanged when no legacy value is present. Safe to call on
 * `undefined`.
 *
 * Without this, a session persisted (or a "remembered" picker value seeded)
 * with `autoApprove='autopilot'` would fail the new schema's enum validation
 * and silently fall back to `default`, downgrading the session from
 * autonomous Autopilot to manual per-tool confirmation.
 */
export function migrateLegacyAutopilotConfig<T extends Record<string, unknown> | undefined>(config: T): T {
	if (!config || config[SessionConfigKey.AutoApprove] !== 'autopilot') {
		return config;
	}
	const migrated: Record<string, unknown> = { ...config };
	if (migrated[SessionConfigKey.Mode] !== 'plan') {
		migrated[SessionConfigKey.Mode] = 'autopilot' satisfies SessionMode;
	}
	migrated[SessionConfigKey.AutoApprove] = 'default' satisfies AutoApproveLevel;
	return migrated as T;
}

/**
 * Root (agent host) config properties owned by the platform itself.
 *
 * Root config acts as the baseline that applies to every session:
 *
 * - {@link SessionConfigKey.Permissions} — host-wide allow/deny lists
 *   unioned with each session's own permissions when evaluating tool
 *   auto-approval. See `SessionPermissionManager` for the evaluation
 *   rules.
 */
export const AgentHostTelemetryLevelConfigKey = 'telemetryLevel';

/** Whether Agent Host edit attribution telemetry is enabled. */
export const AgentHostEditTelemetryEnabledConfigKey = 'editTelemetryEnabled';

/** Legacy Copilot Chat debug switch that disables `request.repoInfo` collection. */
export const AgentHostDisableRepoInfoTelemetryConfigKey = 'disableRepoInfoTelemetry';

/** VS Code setting forwarded into {@link AgentHostDisableRepoInfoTelemetryConfigKey}. */
export const DISABLE_REPO_INFO_TELEMETRY_SETTING_ID = 'chat.advanced.debug.disableRepoInfoTelemetry';

/** Whether extension-provided BYOK models are enabled. */
export const AgentHostByokModelsEnabledConfigKey = 'byokModelsEnabled';
/** Shared default for the root config and mirrored workbench setting. */
export const AgentHostByokModelsEnabledDefault = true;

/**
 * Root config key mirrored from `chat.utilitySmallModel`: a `${vendor}/${id}`
 * model that overrides the default model for host utility flows such as title
 * and pull request generation. Empty uses the default behavior.
 */
export const AgentHostUtilitySmallModelConfigKey = 'utilitySmallModel';

/**
 * Root config key mirrored from `chat.byokUtilityModelDefault`: the default
 * utility model when the chat's selected main agent model is BYOK.
 */
export const AgentHostByokUtilityModelDefaultConfigKey = 'byokUtilityModelDefault';

/** Values of {@link AgentHostByokUtilityModelDefaultConfigKey}; keep in sync with `BYOKUtilityModelDefault` in the chat contribution. */
export const AgentHostByokUtilityModelDefaults = ['none', 'mainAgent', 'copilot'] as const;
export type AgentHostByokUtilityModelDefault = typeof AgentHostByokUtilityModelDefaults[number];

/**
 * Root config key forwarded from the renderer carrying the experiment-aware
 * value of `chat.agentHost.codexAgent.enabled`. The host registers the Codex
 * provider when this is `true`; disabling requires an agent host restart.
 */
export const AgentHostCodexEnabledConfigKey = 'codexAgentEnabled';

/**
 * Root config key forwarded from the renderer carrying
 * `chat.agentHost.acpAgents`: the Agent Client Protocol agents the host
 * registers a provider for. Additions take effect immediately; removals on the
 * next agent host restart.
 */
export const AgentHostAcpAgentsConfigKey = 'acpAgents';

/**
 * Root config key forwarded from the renderer carrying the policy-aware value of
 * `chat.agentHost.acpAgent.enabled`. ACP providers register only while it is `true`.
 */
export const AgentHostAcpEnabledConfigKey = 'acpAgentEnabled';

/** Optional draft choices, validated against the peer when the chat is created. */
export interface IAcpModeHint {
	readonly id: string;
	readonly name: string;
	readonly role?: 'interactive' | 'plan';
}

/** One user-configured Agent Client Protocol agent. */
export interface IAgentHostAcpAgentConfig {
	/** Stable identifier; the provider id becomes `acp-<id>`. */
	readonly id: string;
	readonly displayName?: string;
	/** Executable spawned without a shell. */
	readonly command: string;
	readonly args?: readonly string[];
	readonly env?: Readonly<Record<string, string>>;
	readonly modes?: readonly IAcpModeHint[];
}

/** Root config key carrying the effective edit auto-approve patterns. */
export const AgentHostEditAutoApprovePatternsConfigKey = 'editAutoApprovePatterns';

/**
 * Root config key forwarded from the renderer when VS Code's
 * `chat.tools.terminal.enableAutoApprove` setting changes. Controls whether
 * agent-host shell permission checks may apply terminal auto-approve rules.
 */
export const AgentHostTerminalAutoApproveEnabledConfigKey = 'terminalAutoApproveEnabled';

/**
 * The VS Code setting ID for terminal auto approve enablement. Defined here so
 * renderer-side agent-host clients can forward it without importing from
 * workbench terminal contributions.
 */
export const TERMINAL_AUTO_APPROVE_ENABLED_SETTING_ID = 'chat.tools.terminal.enableAutoApprove';

/** The VS Code setting ID for global auto approve enablement. */
export const GLOBAL_AUTO_APPROVE_SETTING_ID = 'chat.tools.global.autoApprove';

/** The VS Code setting ID for per-tool auto-approval eligibility. */
export const ELIGIBLE_FOR_AUTO_APPROVAL_SETTING_ID = 'chat.tools.eligibleForAutoApproval';

/**
 * Root config key forwarded from the renderer when VS Code's
 * `chat.tools.global.autoApprove` setting changes. When `true`, the global
 * auto-approve ("approve everything") setting is enabled and the agent host
 * treats every tool call as auto-approved — equivalent to a session running
 * with Allow all.
 */
export const AgentHostGlobalAutoApproveEnabledConfigKey = 'globalAutoApproveEnabled';
/** Whether managed policy forbids elevated session auto-approval modes. */
export const AgentHostAutoApprovePolicyRestrictedConfigKey = 'autoApprovePolicyRestricted';

/**
 * Root config key forwarded from the renderer's `chat.permissions.assisted.instructions`
 * setting: user-authored guidance for the reviewer that decides which tool calls run
 * without confirmation under Assisted permissions. Empty uses the default guidance.
 */
export const AgentHostAssistedApprovalInstructionsConfigKey = 'assistedApprovalInstructions';

/**
 * Root config key forwarded from the renderer when VS Code's `chat.autoReply`
 * setting changes. When `true`, the agent host auto-answers `ask_user`
 * questions instead of blocking on the user — the user is treated as
 * unavailable and the agent is told to use its best judgment, mirroring the
 * behavior of `autopilot` mode.
 */
export const AgentHostAutoReplyEnabledConfigKey = 'autoReplyEnabled';

export const AgentHostAutoReplyAnswer = 'The user is not available to answer your question. Choose a pragmatic option best aligned with the context of the request.';

export const AgentHostNextActionPredictionEnabledConfigKey = 'nextActionPredictionEnabled';
export const AgentHostNextActionPredictionEnabledDefault = false;
export const AgentHostNextActionPredictionWorkIqConfigKey = 'nextActionPredictionWorkIq';
export const AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey = 'nextActionPredictionHarnessAnswerQuestions';
export const AgentHostNextActionPredictionHarnessApplySteersConfigKey = 'nextActionPredictionHarnessApplySteers';
export const AgentHostNextActionPredictionSuggestRepliesConfigKey = 'nextActionPredictionSuggestReplies';
export const AgentHostNextActionPredictionSuggestSteersConfigKey = 'nextActionPredictionSuggestSteers';
export const AgentHostNextActionPredictionSuggestRedraftsConfigKey = 'nextActionPredictionSuggestRedrafts';
export const AgentHostNextActionPredictionSuggestAnswersConfigKey = 'nextActionPredictionSuggestAnswers';
export const AgentHostNextActionPredictionSuggestPlanReviewsConfigKey = 'nextActionPredictionSuggestPlanReviews';

export const AgentHostWorkspaceTrustConfigKey = 'workspaceTrust';

/**
 * Root config key forwarded from the renderer's `chat.useHooks` setting. When
 * `false`, Copilot sessions launch without repository, user, plugin and custom
 * agent hooks. Managed policy hooks, hooks of plugins that managed policy
 * requires, and VS Code's own SDK callbacks are unaffected.
 */
export const AgentHostHooksEnabledConfigKey = 'hooksEnabled';

export interface IAgentHostWorkspaceTrust {
	readonly enabled: boolean;
	readonly trustedUris: readonly string[];
}

/** Root config key forwarded from the renderer for automatic OS system proxy discovery. */
export const AgentHostSystemProxyEnabledConfigKey = 'systemProxyEnabled';

/** Root config key forwarded from the renderer for the GitHub MCP server. */
export const AgentHostGitHubMcpServerEnabledConfigKey = 'githubMcpServerEnabled';

/** Root config key forwarded from the renderer for GitHub's Computer Use plugin. */
export const AgentHostComputerUseEnabledConfigKey = 'computerUseEnabled';

/** Root config key forwarded from the renderer for GitHub's Browser Use plugin. */
export const AgentHostBrowserUseEnabledConfigKey = 'browserUseEnabled';

/** Root config key forwarded from the renderer for cached MCP tool routing. */
export const AgentHostMcpToolRoutingEnabledConfigKey = 'mcpToolRoutingEnabled';

/** Root config key forwarded from the renderer for the configured MCP Gallery service URL. */
export const AgentHostMcpGalleryServiceUrlConfigKey = 'mcpGalleryServiceUrl';

/** Host-persisted server identities explicitly approved for MCP sampling in all sessions. */
export const AgentHostMcpSamplingAllowedServersConfigKey = 'mcpSamplingAllowedServers';

/** Host-persisted per-server decisions for loading and using MCP-served skills. */
export const AgentHostMcpSkillsServerApprovalsConfigKey = 'mcpSkillsServerApprovals';

/** Host-persisted per-extension-identity decisions for starting extensions and reading sensitive environment variables. */
export const AgentHostExtensionPermissionApprovalsConfigKey = 'extensionPermissionApprovals';

/** Root config key forwarded from the renderer for Copilot connector discovery. */
export const AgentHostMcpConnectorsEnabledConfigKey = 'mcpConnectorsEnabled';

/** Root config key forwarded from the renderer enabling the runtime's `MCP_SKILLS` feature. */
export const AgentHostMcpSkillsEnabledConfigKey = 'mcpSkillsEnabled';

/**
 * Independently synchronized proxy settings retain their VS Code `http.*`
 * names, matching other flat namespaced root keys such as `agentMerge.*`.
 */
export const AgentHostProxyConfigKey = {
	Proxy: 'http.proxy',
	ProxyKerberosServicePrincipal: 'http.proxyKerberosServicePrincipal',
	NoProxy: 'http.noProxy',
	ProxySupport: 'http.proxySupport',
	SystemCertificates: 'http.systemCertificates',
	SystemCertificatesNode: 'http.systemCertificatesNode',
} as const;

const agentHostProxyConfigDefinition = {
	[AgentHostProxyConfigKey.Proxy]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.httpProxy.title', "HTTP Proxy"),
		description: localize('agentHost.config.httpProxy.description', "The proxy URL used by network requests from the Agent Host."),
	}),
	[AgentHostProxyConfigKey.ProxyKerberosServicePrincipal]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.httpProxyKerberosServicePrincipal.title', "HTTP Proxy Kerberos Service Principal"),
		description: localize('agentHost.config.httpProxyKerberosServicePrincipal.description', "The Kerberos service principal used to authenticate with the HTTP proxy."),
	}),
	[AgentHostProxyConfigKey.NoProxy]: schemaProperty<string[]>({
		type: 'array',
		title: localize('agentHost.config.httpNoProxy.title', "HTTP No Proxy"),
		description: localize('agentHost.config.httpNoProxy.description', "Domain names that bypass the configured HTTP proxy."),
		items: { type: 'string', title: localize('agentHost.config.httpNoProxy.item.title', "Domain") },
		default: [],
	}),
	[AgentHostProxyConfigKey.ProxySupport]: schemaProperty<'off' | 'on' | 'fallback' | 'override'>({
		type: 'string',
		title: localize('agentHost.config.httpProxySupport.title', "HTTP Proxy Support"),
		description: localize('agentHost.config.httpProxySupport.description', "Controls whether network requests from the Agent Host use the resolved proxy."),
		enum: ['off', 'on', 'fallback', 'override'],
		enumDescriptions: [
			localize('agentHost.config.httpProxySupport.off', "Disable proxy support."),
			localize('agentHost.config.httpProxySupport.on', "Enable proxy support."),
			localize('agentHost.config.httpProxySupport.fallback', "Enable proxy support, falling back to request options when no proxy is found."),
			localize('agentHost.config.httpProxySupport.override', "Enable proxy support, overriding request options."),
		],
		default: 'override',
	}),
	[AgentHostProxyConfigKey.SystemCertificates]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.httpSystemCertificates.title', "HTTP System Certificates"),
		description: localize('agentHost.config.httpSystemCertificates.description', "Whether network requests from the Agent Host trust CA certificates loaded from the OS."),
		default: true,
	}),
	[AgentHostProxyConfigKey.SystemCertificatesNode]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.httpSystemCertificatesNode.title', "HTTP System Certificates Node"),
		description: localize('agentHost.config.httpSystemCertificatesNode.description', "Whether the Agent Host loads system certificates using Node.js built-in support."),
	}),
};
export const agentHostProxyConfigSchema = createSchema(agentHostProxyConfigDefinition);

/** Root config key selecting the automatic title generation strategy for new sessions. */
export const AgentHostTitleGenerationConfigKey = 'titleGeneration';

/** Legacy boolean root config keys, still read for clients that predate {@link AgentHostTitleGenerationConfigKey}. */
export const AgentHostActiveAgentTitleGenerationConfigKey = 'activeAgentTitleGeneration';
export const AgentHostDeferredTitleGenerationConfigKey = 'deferredTitleGeneration';

/**
 * Strategies selectable for new sessions:
 * - `utility`: a utility model names chats immediately.
 * - `activeAgent`: the active agent names chats through `rename_chat`.
 * - `agentReview`: the host seeds a title and refines it with a utility model after the first
 *   response, and a soft reminder lets the active agent rename the chat when that title no longer fits.
 */
export const AgentHostTitleGenerationStrategies = ['utility', 'activeAgent', 'agentReview'] as const;
export type AgentHostSelectableTitleGenerationStrategy = typeof AgentHostTitleGenerationStrategies[number];

/** `deferred` is `agentReview` without the reminder; it is kept for existing sessions and the legacy boolean key. */
export type AgentHostTitleGenerationStrategy = AgentHostSelectableTitleGenerationStrategy | 'deferred';

/** Root config key controlling rich-link guidance for Markdown plan documents. */
export const AgentHostMarkdownPlanRichLinksEnabledConfigKey = 'markdownPlanRichLinksEnabled';

/** Root config key controlling the initial workspace file-name snapshot in Copilot chats. */
export const AgentHostWorkspaceSnapshotEnabledConfigKey = 'workspaceSnapshotEnabled';

/** Root config key controlling agent session creation, messaging, and recursion limits. */
export const AgentHostAgentOrchestrationLimitsConfigKey = 'agentOrchestrationLimits';
export type AgentHostAgentOrchestrationLimits = 'on' | 'off';

/** Root config key controlling whether agents can choose a model's reasoning effort and context size in `create_session`, and how they find the models and options. */
export const AgentHostSessionModelOptionsConfigKey = 'sessionModelOptions';
export const agentHostSessionModelOptionsValues = ['off', 'inline', 'tool'] as const;
export type AgentHostSessionModelOptions = typeof agentHostSessionModelOptionsValues[number];

/** Root config key controlling the host-provided `request_agent_handoff` tool. */
export const AgentHostHandoffsEnabledConfigKey = 'handoffsEnabled';

/** Root config key forwarded from the renderer for the artifact tools and their instruction. */
export const AgentHostArtifactToolsConfigKey = 'artifactTools';
export const AgentHostChatResourcesConfigKey = 'chatResources';
export const AgentHostArtifactIntegrationsConfigKey = 'artifactIntegrations';
export const AgentHostGitHubArtifactIgnoredChecksConfigKey = 'githubArtifactMarkReadyIgnoredChecks';

/** Root config key forwarded from the renderer for the `present_work` tool. */
export const AgentHostWorkPresentationConfigKey = 'workPresentation';

/** Root config key controlling Canvas extensions in Copilot sessions. */
export const AgentHostCanvasesEnabledConfigKey = 'canvasesEnabled';

export const AgentHostAhpJsonlLoggingEnabledConfigKey = 'ahpJsonlLoggingEnabled';

/** Root config key controlling automatic pull request association for the checked-out branch. */
export const AgentHostAutoAttachPullRequestsConfigKey = 'autoAttachPullRequests';

/** Root config key controlling whether the host captures git checkpoints when a session starts and at the start and end of each turn. */
export const AgentHostGitTurnCheckpointsConfigKey = 'gitTurnCheckpoints';

/**
 * Root config key forwarded from the renderer's
 * `chat.agentHost.experimental.overlapProviderPreparation` setting. When
 * `true`, a provider that implements `IAgentChats.prepareTurn` prepares its
 * session while the turn-start checkpoint is captured, instead of after it.
 */
export const AgentHostOverlapProviderPreparationConfigKey = 'overlapProviderPreparation';

/**
 * Root config key forwarded from the renderer's
 * `chat.agentHost.experimental.prewarmSessions` setting. When `true`, a new
 * Copilot draft starts its SDK session and MCP servers before the first send.
 */
export const AgentHostPrewarmSessionsConfigKey = 'prewarmSessions';

/**
 * Root config key forwarded from the renderer's
 * `chat.agentHost.resumeSessionsAfterRestart` setting. Controls after which
 * graceful shutdowns the host remembers the chats that were working and resumes
 * their interrupted turns once it has started again.
 */
export const AgentHostResumeSessionsAfterRestartConfigKey = 'resumeSessionsAfterRestart';

export const enum AgentHostResumeSessionsMode {
	/** After VS Code restarts itself, to install an update or relaunch, but not after it quits. */
	AfterRestart = 'afterRestart',
	/** After any graceful shutdown, including quitting VS Code. */
	AfterShutdown = 'afterShutdown',
	Off = 'off',
}

export const agentHostResumeSessionsConfiguration = {
	type: 'string' as const,
	enum: [AgentHostResumeSessionsMode.AfterRestart, AgentHostResumeSessionsMode.AfterShutdown, AgentHostResumeSessionsMode.Off],
	enumDescriptions: [
		localize('agentHost.config.resumeSessions.afterRestart', "Continue working sessions after VS Code restarts itself, for example to install an update, but not after it quits."),
		localize('agentHost.config.resumeSessions.afterShutdown', "Continue working sessions whenever VS Code starts again after it shut down, including after it quits."),
		localize('agentHost.config.resumeSessions.off', "Never continue working sessions automatically."),
	],
	default: AgentHostResumeSessionsMode.AfterRestart,
};

/**
 * Whether working sessions continue after a graceful shutdown in `mode`, which is the setting's raw value.
 *
 * @param restart Whether the shutdown is followed by a start right away, e.g. to install an update.
 */
export function resumesSessionsAfterShutdown(mode: unknown, restart: boolean): boolean {
	return mode === AgentHostResumeSessionsMode.AfterShutdown || (mode === AgentHostResumeSessionsMode.AfterRestart && restart);
}
export const AgentHostKeepAwakeConfigKey = 'keepAwakeWhileWorking';

export const enum AgentHostKeepAwakeMode {
	Never = 'never',
	Always = 'always',
	WhenPluggedIn = 'whenPluggedIn',
}

export const agentHostKeepAwakeConfiguration = {
	type: 'string' as const,
	enum: [AgentHostKeepAwakeMode.Never, AgentHostKeepAwakeMode.Always, AgentHostKeepAwakeMode.WhenPluggedIn],
	enumDescriptions: [
		localize('agentHost.config.keepAwake.never', "Allow idle sleep while a chat is working."),
		localize('agentHost.config.keepAwake.always', "Prevent idle sleep while a chat is working, even on battery power."),
		localize('agentHost.config.keepAwake.whenPluggedIn', "Prevent idle sleep only while the host is plugged in. On Linux desktop, the power source is unavailable, so this option allows idle sleep."),
	],
	default: AgentHostKeepAwakeMode.WhenPluggedIn,
};

export const AgentHostShowExternalSessionsConfigKey = 'showExternalSessions';

export { ChatExternalSessionsMode as AgentHostExternalSessionsMode };

/** Root config key controlling automatic archival of inactive sessions with merged pull requests. */
export const AgentHostAutoArchiveMergedSessionsAfterDaysConfigKey = 'autoArchiveMergedSessionsAfterDays';

/** Root config key controlling permanent deletion of automatically archived sessions with merged pull requests. */
export const AgentHostAutoDeleteArchivedMergedSessionsAfterDaysConfigKey = 'autoDeleteArchivedMergedSessionsAfterDays';

/** Root config key disabling implicit terminal auto-approval defaults without changing explicit permissions. */
export const AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey = 'terminalIgnoreDefaultAutoApproveRules';

/** Root config key naming the WebFetch allow rules in the root permissions that mirror built-in URL defaults rather than a rule the user saved. */
export const AgentHostDefaultUrlAllowRulesConfigKey = 'defaultUrlAllowRules';

/** A VS Code terminal rule consumed by legacy managed-settings policy translation. */
export interface IAgentHostTerminalAutoApproveRule {
	readonly approve: boolean;
	readonly matchCommandLine?: boolean;
}

/** A VS Code terminal rule value, including null overrides. */
export type AgentHostTerminalAutoApproveRuleValue = boolean | null | IAgentHostTerminalAutoApproveRule;
/** VS Code terminal rules used by legacy managed-settings policy translation. */
export type AgentHostTerminalAutoApproveRules = Record<string, AgentHostTerminalAutoApproveRuleValue>;

/**
 * The VS Code setting IDs for terminal auto approve rules. Defined here so
 * renderer-side agent-host clients can read them without importing from
 * workbench terminal contributions.
 */
export const TERMINAL_AUTO_APPROVE_SETTING_ID = 'chat.tools.terminal.autoApprove';
export const TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID = 'chat.tools.terminal.ignoreDefaultAutoApproveRules';

/** VS Code URL auto-approve setting ID, shared with renderer-side clients without a workbench dependency. */
export const URL_AUTO_APPROVE_SETTING_ID = 'chat.tools.urls.autoApprove';

/**
 * Root config key holding agent-host-level MCP server definitions.
 *
 * The value is a map of server name → {@link IMcpServerConfiguration}
 * (the same `servers` shape used by `mcp.json`). These servers are
 * exposed to every session created by the host, merged with any
 * plugin-provided MCP servers when launching the copilot-sdk client.
 */
export const AgentHostMcpServersConfigKey = 'mcpServers';

/**
 * Map of server name → MCP server configuration, as stored in the
 * {@link AgentHostMcpServersConfigKey} root config value.
 */
export type AgentHostMcpServers = Record<string, IMcpServerConfiguration>;

export function telemetryLevelToAgentHostConfigValue(telemetryLevel: TelemetryLevel): TelemetryConfiguration {
	return telemetryLevelToAgentHostValue(telemetryLevel);
}

export function agentHostConfigValueToTelemetryLevel(value: unknown): TelemetryLevel | undefined {
	switch (value) {
		case TelemetryConfiguration.OFF:
			return TelemetryLevel.NONE;
		case TelemetryConfiguration.CRASH:
			return TelemetryLevel.CRASH;
		case TelemetryConfiguration.ERROR:
			return TelemetryLevel.ERROR;
		case TelemetryConfiguration.ON:
			return TelemetryLevel.USAGE;
		default:
			return undefined;
	}
}

/**
 * Field descriptors for a single MCP server entry, shared by the stdio and
 * http shapes. The agent-host config schema has no `oneOf`, so both variants'
 * fields are described together; `type` selects which fields apply
 * (`stdio` uses `command`/`args`/`env`/`cwd`, `http` uses `url`/`headers`).
 */
const mcpServerConfigProperties: Record<string, SessionConfigPropertySchema> = {
	type: {
		type: 'string',
		title: localize('agentHost.config.mcpServers.type.title', "Server Type"),
		description: localize('agentHost.config.mcpServers.type.description', "The transport used to reach the server: `stdio` for a local command, `http` for a remote endpoint."),
		enum: ['stdio', 'http'],
	},
	command: {
		type: 'string',
		title: localize('agentHost.config.mcpServers.command.title', "Command"),
		description: localize('agentHost.config.mcpServers.command.description', "For `stdio` servers, the executable to spawn."),
	},
	args: {
		type: 'array',
		title: localize('agentHost.config.mcpServers.args.title', "Arguments"),
		description: localize('agentHost.config.mcpServers.args.description', "For `stdio` servers, the arguments passed to the command."),
		items: { type: 'string', title: localize('agentHost.config.mcpServers.arg.title', "Argument") },
	},
	env: {
		type: 'object',
		title: localize('agentHost.config.mcpServers.env.title', "Environment"),
		description: localize('agentHost.config.mcpServers.env.description', "For `stdio` servers, environment variables set on the spawned process."),
	},
	cwd: {
		type: 'string',
		title: localize('agentHost.config.mcpServers.cwd.title', "Working Directory"),
		description: localize('agentHost.config.mcpServers.cwd.description', "For `stdio` servers, the working directory the command runs in."),
	},
	url: {
		type: 'string',
		title: localize('agentHost.config.mcpServers.url.title', "URL"),
		description: localize('agentHost.config.mcpServers.url.description', "For `http` servers, the endpoint URL of the MCP server."),
	},
	headers: {
		type: 'object',
		title: localize('agentHost.config.mcpServers.headers.title', "Headers"),
		description: localize('agentHost.config.mcpServers.headers.description', "For `http` servers, HTTP headers sent with every request."),
	},
};

/**
 * Documents the value shape of the {@link AgentHostMcpServersConfigKey} map.
 *
 * The config value is a map of server name → server config. The schema
 * language has no `additionalProperties`, so the per-entry shape is attached
 * under a placeholder key (`<serverName>`) rather than at the map level —
 * this keeps the field descriptions discoverable without the runtime
 * validator mistaking a real server named e.g. `command` for the `command`
 * field. Real entries (keyed by actual server names) are passed through.
 */
const mcpServersValueProperties: Record<string, SessionConfigPropertySchema> = {
	'<serverName>': {
		type: 'object',
		title: localize('agentHost.config.mcpServers.entry.title', "MCP Server"),
		description: localize('agentHost.config.mcpServers.entry.description', "A single MCP server entry. The property key is the server name."),
		properties: mcpServerConfigProperties,
	},
};

export const platformRootSchema = createSchema({
	...agentHostProxyConfigDefinition,
	[MissionControlUseLocalCredentialsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localCredentials.title', "Use Local Credentials"),
		description: localize('agentHost.config.localCredentials.description', "Use this host's GitHub and Copilot credentials for same-account Mission Control sessions."),
		readOnly: true,
	}),
	[AgentHostAhpJsonlLoggingEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.ahpJsonlLogging.title', "AHP Transport Logging"),
		description: localize('agentHost.config.ahpJsonlLogging.description', "Capture Mission Control AHP transport messages on the host."),
		readOnly: true,
	}),
	[SessionConfigKey.Permissions]: permissionsProperty,
	[AgentHostDisableRepoInfoTelemetryConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.disableRepoInfoTelemetry.title', "Disable Repository Information Telemetry"),
		description: localize('agentHost.config.disableRepoInfoTelemetry.description', "Whether repository information telemetry is disabled for Agent Host sessions."),
		default: false,
	}),
	[AgentHostTelemetryLevelConfigKey]: schemaProperty<TelemetryConfiguration>({
		type: 'string',
		title: localize('agentHost.config.telemetryLevel.title', "Telemetry Level"),
		description: localize('agentHost.config.telemetryLevel.description', "Most restrictive telemetry level requested by connected clients."),
		enum: [TelemetryConfiguration.ON, TelemetryConfiguration.ERROR, TelemetryConfiguration.CRASH, TelemetryConfiguration.OFF],
		default: TelemetryConfiguration.ON,
	}),
	[AgentHostEditTelemetryEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.editTelemetryEnabled.title', "Edit Telemetry"),
		description: localize('agentHost.config.editTelemetryEnabled.description', "Whether edit attribution telemetry is enabled for Agent Host sessions."),
		default: true,
	}),
	[AgentHostByokModelsEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.byokModelsEnabled.title', "BYOK Models"),
		description: localize('agentHost.config.byokModelsEnabled.description', "Whether extension-provided BYOK models are enabled."),
		default: AgentHostByokModelsEnabledDefault,
	}),
	[AgentHostUtilitySmallModelConfigKey]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.utilitySmallModel.title', "Utility Model"),
		description: localize('agentHost.config.utilitySmallModel.description', "The `vendor/id` of a BYOK model that overrides the default model for utility flows such as title and pull request generation. Empty uses the default behavior."),
		default: '',
	}),
	[AgentHostByokUtilityModelDefaultConfigKey]: schemaProperty<AgentHostByokUtilityModelDefault>({
		type: 'string',
		title: localize('agentHost.config.byokUtilityModelDefault.title', "BYOK Utility Model Default"),
		description: localize('agentHost.config.byokUtilityModelDefault.description', "The default model for utility flows when the chat's selected main agent model is a BYOK model. A configured utility model takes precedence."),
		enum: [...AgentHostByokUtilityModelDefaults],
		enumDescriptions: [
			localize('agentHost.config.byokUtilityModelDefault.none', "Do not use a default utility model."),
			localize('agentHost.config.byokUtilityModelDefault.mainAgent', "Use the selected BYOK main agent model."),
			localize('agentHost.config.byokUtilityModelDefault.copilot', "Use the default GitHub Copilot utility model."),
		],
		default: 'copilot',
	}),
	[AgentHostCodexEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.codexAgentEnabled.title', "Codex Agent"),
		description: localize('agentHost.config.codexAgentEnabled.description', "Whether the Codex provider is enabled."),
		default: false,
	}),
	[AgentHostAcpEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.acpAgentEnabled.title', "ACP Agents Enabled"),
		description: localize('agentHost.config.acpAgentEnabled.description', "Whether Agent Client Protocol providers are enabled."),
		default: false,
	}),
	[AgentHostAcpAgentsConfigKey]: schemaProperty<readonly IAgentHostAcpAgentConfig[]>({
		type: 'array',
		title: localize('agentHost.config.acpAgents.title', "ACP Agents"),
		description: localize('agentHost.config.acpAgents.description', "Agent Client Protocol agents to register as providers."),
		// Entries are validated where the providers are registered (`validateAcpAgentConfigs`).
		items: { type: 'object', title: localize('agentHost.config.acpAgents.item', "ACP Agent") },
		default: [],
	}),
	[AgentHostTerminalAutoApproveEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.terminalAutoApproveEnabled.title', "Terminal Auto Approve"),
		description: localize('agentHost.config.terminalAutoApproveEnabled.description', "Whether terminal auto-approve rules forwarded by the connected client are allowed to apply to agent-host shell permission requests."),
		default: true,
	}),
	[AgentHostGlobalAutoApproveEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.globalAutoApproveEnabled.title', "Global Auto Approve"),
		description: localize('agentHost.config.globalAutoApproveEnabled.description', "Whether VS Code's global auto-approve setting is enabled. When `true`, every tool call is auto-approved, equivalent to a session using Allow all."),
		default: false,
	}),
	[AgentHostAutoApprovePolicyRestrictedConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.autoApprovePolicyRestricted', "Auto Approve Policy Restricted"),
		default: false,
		readOnly: true,
	}),
	[AgentHostAssistedApprovalInstructionsConfigKey]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.assistedApprovalInstructions.title', "Assisted Permissions Instructions"),
		description: localize('agentHost.config.assistedApprovalInstructions.description', "User-authored instructions for the reviewer that decides which tool calls run without confirmation under Assisted permissions. Empty uses the default guidance."),
		default: '',
	}),
	[AgentHostWorkspaceTrustConfigKey]: schemaProperty<IAgentHostWorkspaceTrust>({
		type: 'object',
		title: localize('agentHost.config.workspaceTrust', "Workspace Trust"),
		properties: {
			enabled: { type: 'boolean', title: localize('agentHost.config.workspaceTrust.enabled', "Enabled") },
			trustedUris: {
				type: 'array',
				title: localize('agentHost.config.workspaceTrust.trustedUris', "Trusted Folders"),
				items: { type: 'string', title: localize('agentHost.config.workspaceTrust.uri', "Folder URI") },
			},
		},
		required: ['enabled', 'trustedUris'],
		readOnly: true,
	}),
	[AgentHostHooksEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.hooksEnabled.title', "Hooks"),
		description: localize('agentHost.config.hooksEnabled.description', "Whether VS Code's `chat.useHooks` setting allows hooks. When `false`, Copilot sessions run no repository, user, plugin or custom agent hooks. Managed policy hooks, and hooks of plugins that managed policy requires, still run."),
		default: true,
	}),
	[AgentHostAutoReplyEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.autoReplyEnabled.title', "Auto Reply"),
		description: localize('agentHost.config.autoReplyEnabled.description', "Whether VS Code's auto-reply setting is enabled. When `true`, `ask_user` questions are auto-answered instead of blocking on the user, mirroring autopilot mode."),
		default: false,
	}),
	[AgentHostNextActionPredictionEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionEnabled.title', "Next Action Prediction"),
		description: localize('agentHost.config.nextActionPredictionEnabled.description', "Whether Copilot sessions request suggestions, and may share drafts and other chat sessions from opted-in clients."),
		default: false,
	}),
	[AgentHostNextActionPredictionWorkIqConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionWorkIq.title', "Next Action Prediction: Work IQ"),
		description: localize('agentHost.config.nextActionPredictionWorkIq.description', "VS Code's `chat.nextActionPrediction.workiq.enabled` setting: the `workIq` option."),
		default: false,
	}),
	[AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionHarnessAnswerQuestions.title', "Next Action Prediction: Answer Questions in Autopilot"),
		description: localize('agentHost.config.nextActionPredictionHarnessAnswerQuestions.description', "VS Code's `chat.nextActionPrediction.harness.answerQuestions` setting: whether, in autopilot, Next Action Prediction answers the agent's questions with the reply it predicts, instead of telling the agent the user is not available."),
		default: false,
	}),
	[AgentHostNextActionPredictionHarnessApplySteersConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionHarnessApplySteers.title', "Next Action Prediction: Apply Steers in Autopilot"),
		description: localize('agentHost.config.nextActionPredictionHarnessApplySteers.description', "VS Code's `chat.nextActionPrediction.harness.applySteers` setting: whether, in autopilot, Next Action Prediction sends its steers to the running agent itself."),
		default: false,
	}),
	[AgentHostNextActionPredictionSuggestRepliesConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionSuggestReplies.title', "Next Action Prediction: Suggest Replies"),
		description: localize('agentHost.config.nextActionPredictionSuggestReplies.description', "Whether Next Action Prediction suggests a reply when the agent hands back on its own. A suggestion the user asks for is unaffected."),
		default: true,
	}),
	[AgentHostNextActionPredictionSuggestSteersConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionSuggestSteers.title', "Next Action Prediction: Suggest Steers"),
		description: localize('agentHost.config.nextActionPredictionSuggestSteers.description', "Whether Next Action Prediction suggests steers while the agent works on its own. A suggestion the user asks for is unaffected."),
		default: true,
	}),
	[AgentHostNextActionPredictionSuggestRedraftsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionSuggestRedrafts.title', "Next Action Prediction: Suggest Redrafts"),
		description: localize('agentHost.config.nextActionPredictionSuggestRedrafts.description', "Whether Next Action Prediction suggests a redraft of the reply the user is typing on its own. A suggestion the user asks for is unaffected."),
		default: true,
	}),
	[AgentHostNextActionPredictionSuggestAnswersConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionSuggestAnswers.title', "Next Action Prediction: Suggest Answers"),
		description: localize('agentHost.config.nextActionPredictionSuggestAnswers.description', "Whether Next Action Prediction suggests answers to the agent's questions on its own. A suggestion the user asks for is unaffected."),
		default: true,
	}),
	[AgentHostNextActionPredictionSuggestPlanReviewsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.nextActionPredictionSuggestPlanReviews.title', "Next Action Prediction: Suggest Plan Reviews"),
		description: localize('agentHost.config.nextActionPredictionSuggestPlanReviews.description', "Whether Next Action Prediction suggests a response to the agent's plan on its own. A suggestion the user asks for is unaffected."),
		default: true,
	}),
	[AgentHostSystemProxyEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.systemProxyEnabled.title', "System Proxy Discovery"),
		description: localize('agentHost.config.systemProxyEnabled.description', "Whether Copilot sessions automatically discover and use the operating system's proxy configuration."),
		default: true,
	}),
	[AgentHostGitHubMcpServerEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.githubMcpServerEnabled.title', "GitHub MCP Server"),
		description: localize('agentHost.config.githubMcpServerEnabled.description', "Whether agent sessions include a GitHub MCP server by default."),
		default: true,
	}),
	[AgentHostComputerUseEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.computerUseEnabled.title', "Computer Use"),
		description: localize('agentHost.config.computerUseEnabled.description', "Whether Copilot agent sessions on macOS and Windows offer GitHub's Computer Use plugin to operate desktop applications on the machine running the agent host."),
		default: false,
	}),
	[AgentHostBrowserUseEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.browserUseEnabled.title', "Browser Use"),
		description: localize('agentHost.config.browserUseEnabled.description', "Whether local Copilot agent sessions offer GitHub's Browser Use plugin."),
		default: false,
	}),
	[AgentHostMcpToolRoutingEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.mcpToolRoutingEnabled.title', "MCP Tool Routing"),
		description: localize('agentHost.config.mcpToolRoutingEnabled.description', "Whether Copilot agent sessions use cached MCP tool metadata for routing."),
		default: true,
	}),
	[AgentHostMcpGalleryServiceUrlConfigKey]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.mcpGalleryServiceUrl.title', "MCP Gallery Service URL"),
		description: localize('agentHost.config.mcpGalleryServiceUrl.description', "The MCP Gallery service URL configured in VS Code. The agent host downloads MCP server details for installation from this gallery itself, including when it is on a private network. Empty when no gallery is configured."),
		default: '',
	}),
	[AgentHostMcpSamplingAllowedServersConfigKey]: schemaProperty<string[]>({
		type: 'array',
		title: localize('agentHost.config.mcpSamplingAllowedServers.title', "MCP Sampling Allowed Servers"),
		description: localize('agentHost.config.mcpSamplingAllowedServers.description', "MCP server identities whose sampling requests are automatically approved in all sessions on this agent host. Approvals include known configuration and source identity, or the exact server name when no other identity is available. Remove an entry to require confirmation again. This does not approve its tool calls."),
		items: { type: 'string', title: localize('agentHost.config.mcpSamplingAllowedServers.item', "MCP Server Identity") },
		default: [],
	}),
	[AgentHostMcpSkillsServerApprovalsConfigKey]: schemaProperty<Record<string, 'allow' | 'deny'>>({
		type: 'object',
		title: localize('agentHost.config.mcpSkillsServerApprovals.title', "MCP Skills Server Approvals"),
		description: localize('agentHost.config.mcpSkillsServerApprovals.description', "Per-server-identity decisions for loading and using MCP-served skills in all sessions on this agent host. Identities include known server configuration and source, or the exact server name when no other identity is available. Remove an entry to ask again. This does not approve ordinary tool permission requests."),
		additionalProperties: { type: 'string', title: localize('agentHost.config.mcpSkillsServerApprovals.entry', "MCP Server Skills Decision"), enum: ['allow', 'deny'] },
		default: {},
	}),
	[AgentHostExtensionPermissionApprovalsConfigKey]: schemaProperty<Record<string, 'allow' | 'deny'>>({
		type: 'object',
		title: localize('agentHost.config.extensionPermissionApprovals.title', "Extension Permission Approvals"),
		description: localize('agentHost.config.extensionPermissionApprovals.description', "Per-extension-identity decisions for letting Copilot extensions start, or read sensitive environment variables, in all sessions on this agent host. Identities are the extension name, followed by the requested variable names for environment variables. Decisions about a project's extensions to read sensitive environment variables are never stored. Remove an entry to ask again."),
		additionalProperties: { type: 'string', title: localize('agentHost.config.extensionPermissionApprovals.entry', "Extension Permission Decision"), enum: ['allow', 'deny'] },
		default: {},
	}),
	[AgentHostActiveAgentTitleGenerationConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.activeAgentTitleGeneration.title', "Active Agent Title Generation"),
		description: localize('agentHost.config.activeAgentTitleGeneration.description', "Whether the active agent names sessions and chats with rename tools instead of immediate utility-model title generation. Deferred title generation takes precedence. Changes apply to new sessions."),
		default: false,
	}),
	[AgentHostDeferredTitleGenerationConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.deferredTitleGeneration.title', "Deferred Title Generation"),
		description: localize('agentHost.config.deferredTitleGeneration.description', "Seed titles immediately and refine them in the background if the first response turn completes successfully, without asking the active agent to name chats. Explicit rename tools remain available. Overrides active agent title generation for new sessions; existing sessions and their chats retain their strategy."),
		default: false,
	}),
	[AgentHostTitleGenerationConfigKey]: schemaProperty<AgentHostSelectableTitleGenerationStrategy>({
		type: 'string',
		title: localize('agentHost.config.titleGeneration.title', "Title Generation"),
		description: localize('agentHost.config.titleGeneration.description', "Controls how new sessions and chats get an automatic title. Takes precedence over the legacy active agent and deferred title generation keys. Changes apply to new sessions; existing sessions and their chats retain their strategy."),
		enum: [...AgentHostTitleGenerationStrategies],
		enumDescriptions: [
			localize('agentHost.config.titleGeneration.utility', "A utility model generates titles immediately."),
			localize('agentHost.config.titleGeneration.activeAgent', "The active agent names sessions and chats with rename tools."),
			localize('agentHost.config.titleGeneration.agentReview', "Seed titles immediately, refine them in the background after the first response turn completes successfully, and remind the active agent that it may rename a chat when the generated title is inaccurate or no longer reflects the user's goal."),
		],
		default: 'utility',
	}),
	[AgentHostMcpConnectorsEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.mcpConnectorsEnabled.title', "Copilot Connectors"),
		description: localize('agentHost.config.mcpConnectorsEnabled.description', "Whether Copilot agent sessions expose MCP servers provided by connected Copilot Connectors."),
		default: false,
	}),
	[AgentHostMcpSkillsEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.mcpSkillsEnabled.title', "MCP Skills"),
		description: localize('agentHost.config.mcpSkillsEnabled.description', "Whether Copilot agent sessions discover and use skills served by MCP servers. Changes apply to new sessions."),
		default: true,
	}),
	[AgentHostMarkdownPlanRichLinksEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.markdownPlanRichLinks.title', "Markdown Plan Rich Links"),
		description: localize('agentHost.config.markdownPlanRichLinks.description', "Whether agents receive guidance for using rich links and running task markers in Markdown plan documents."),
		default: false,
	}),
	[AgentHostWorkspaceSnapshotEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.workspaceSnapshot.title', "Initial Workspace Snapshot"),
		description: localize('agentHost.config.workspaceSnapshot.description', "Whether the first turn of a new Copilot chat includes a bounded file-name snapshot of its working directories."),
		default: false,
	}),
	[AgentHostAgentOrchestrationLimitsConfigKey]: schemaProperty<AgentHostAgentOrchestrationLimits>({
		type: 'string',
		title: localize('agentHost.config.agentOrchestrationLimits.title', "Agent Orchestration Limits"),
		description: localize('agentHost.config.agentOrchestrationLimits.description', "Controls creation, messaging, and recursion safety limits for Agent Host session tools."),
		enum: ['on', 'off'],
		enumDescriptions: [
			localize('agentHost.config.agentOrchestrationLimits.on', "Enforce agent orchestration safety limits."),
			localize('agentHost.config.agentOrchestrationLimits.off', "Do not enforce agent orchestration safety limits."),
		],
		default: 'on',
	}),
	[AgentHostSessionModelOptionsConfigKey]: schemaProperty<AgentHostSessionModelOptions>({
		type: 'string',
		title: localize('agentHost.config.sessionModelOptions.title', "Session Model Options"),
		description: localize('agentHost.config.sessionModelOptions.description', "Controls whether agents can choose a model's reasoning effort and context size in `create_session`, and how they find the models and options."),
		enum: [...agentHostSessionModelOptionsValues],
		enumDescriptions: [
			localize('agentHost.config.sessionModelOptions.off', "Agents choose only a model in `create_session`."),
			localize('agentHost.config.sessionModelOptions.inline', "Agents can also choose a reasoning effort and context size, and `create_session` lists the models and their options when the agent loads it through tool search."),
			localize('agentHost.config.sessionModelOptions.tool', "Agents can also choose a reasoning effort and context size, and list the models and their options with `list_models`."),
		],
		default: 'off',
	}),
	[AgentHostHandoffsEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.handoffs.title', "Agent Handoffs"),
		description: localize('agentHost.config.handoffs.description', "Whether agents can offer user-confirmed handoffs to another agent with a follow-up prompt."),
		default: false,
	}),
	[AgentHostArtifactToolsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.artifactTools.title', "Artifact Tools"),
		description: localize('agentHost.config.artifactTools.description', "Whether agents can record artifacts — pull requests, issues, commits, websites, files and other resources — with the artifact tools."),
		default: false,
	}),
	[AgentHostWorkPresentationConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.workPresentation.title', "Work Presentations"),
		description: localize('agentHost.config.workPresentation.description', "Whether agents can present finished work to the user with the `present_work` tool."),
		default: false,
	}),
	[AgentHostChatResourcesConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.chatResources.title', "Chat Resources"),
		description: localize('agentHost.config.chatResources.description', "Whether agents can choose how the chat shows the files they record, such as above the chat input."),
		default: false,
	}),
	[AgentHostArtifactIntegrationsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.artifactIntegrations.title', "Artifact Integrations"),
		description: localize('agentHost.config.artifactIntegrations.description', "Enables live artifact state, actions, and opt-in automation instead of Agent Merge. Saved automation choices are preserved when switching."),
		default: false,
	}),
	[AgentHostGitHubArtifactIgnoredChecksConfigKey]: schemaProperty<readonly string[]>({
		type: 'array',
		title: localize('agentHost.config.githubArtifactIgnoredChecks.title', "Checks Excluded from Automatic Mark Ready"),
		description: localize('agentHost.config.githubArtifactIgnoredChecks.description', "Check-name patterns that do not need to pass before a pull request artifact is automatically marked ready."),
		items: { type: 'string', title: localize('agentHost.config.githubArtifactIgnoredChecks.item', "Check Name Pattern") },
		default: [],
	}),
	[AgentHostCanvasesEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.canvases.title', "Canvases"),
		description: localize('agentHost.config.canvases.description', "Whether Copilot sessions can use Canvas extensions to present interactive content."),
		default: false,
	}),
	[AgentHostAutoAttachPullRequestsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.autoAttachPullRequests.title', "Automatic Pull Request Association"),
		description: localize('agentHost.config.autoAttachPullRequests.description', "Whether the Agent Host automatically discovers and associates a pull request for the currently checked-out branch. When disabled, only pull requests recorded as artifacts or explicitly associated by session actions are considered."),
		default: true,
	}),
	[AgentHostGitTurnCheckpointsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.gitTurnCheckpoints.title', "Git Turn Checkpoints"),
		description: localize('agentHost.config.gitTurnCheckpoints.description', "Whether the Agent Host captures git checkpoints when a session starts and at the start and end of each turn."),
		default: false,
	}),
	[ModelRouterEnabledConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.modelRouterEnabled.title', "Model Routers"),
		description: localize('agentHost.config.modelRouterEnabled.description', "Whether model routers are offered as Copilot models: the routers in ~/.agents/model-routers and ~/.copilot/model-routers, and the routers that clients register."),
		default: false,
	}),
	[ModelRouterDecisionModelConfigKey]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.modelRouterDecisionModel.title', "Model Router Decision Model"),
		description: localize('agentHost.config.modelRouterDecisionModel.description', "The id of the decision model that picks a model router's route for each turn. Empty uses the default decision model."),
		default: MODEL_ROUTER_DEFAULT_DECISION_MODEL,
	}),
	[NeedsYouDecisionsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.needsYouDecisions.title', "Needs You Decisions"),
		description: localize('agentHost.config.needsYouDecisions.description', "Whether directly connected clients may ask Copilot decision models with the host's account whether a finished session needs the user."),
		default: false,
	}),
	[InboxPrioritiesDecisionsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.inboxPrioritiesDecisions.title', "Inbox Priorities Decisions"),
		description: localize('agentHost.config.inboxPrioritiesDecisions.description', "Whether directly connected clients may ask Copilot decision models with the host's account which of the user's priorities a session matches."),
		default: false,
	}),
	[AgentHostOverlapProviderPreparationConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.overlapProviderPreparation.title', "Overlap Provider Preparation"),
		description: localize('agentHost.config.overlapProviderPreparation.description', "Whether agents prepare their session for a turn while the turn-start checkpoint is captured, instead of after it."),
		default: false,
	}),
	[AgentHostPrewarmSessionsConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.prewarmSessions.title', "Prewarm Sessions"),
		description: localize('agentHost.config.prewarmSessions.description', "Whether new Copilot chats start their runtime and MCP servers before the first message."),
		default: true,
	}),
	[AgentHostResumeSessionsAfterRestartConfigKey]: schemaProperty<AgentHostResumeSessionsMode>({
		...agentHostResumeSessionsConfiguration,
		title: localize('agentHost.config.resumeSessionsAfterRestart.title', "Resume Sessions After Restart"),
		description: localize('agentHost.config.resumeSessionsAfterRestart.description', "Controls after which shutdowns chats that were working continue automatically once the Agent Host has started again."),
	}),
	[AgentHostKeepAwakeConfigKey]: schemaProperty<AgentHostKeepAwakeMode>({
		...agentHostKeepAwakeConfiguration,
		title: localize('agentHost.config.keepAwake.title', "Keep Awake While Working"),
		description: localize('agentHost.config.keepAwake.description', "Controls when this Agent Host prevents idle sleep while a chat is working. The display can turn off and explicit sleep is not inhibited."),
	}),
	[AgentHostShowExternalSessionsConfigKey]: schemaProperty<ChatExternalSessionsMode>({
		type: 'string',
		title: localize('agentHost.config.showExternalSessions.title', "Show External Agent Sessions"),
		description: localize('agentHost.config.showExternalSessions.description', "Controls whether sessions created outside the Agent Host are included in the session catalog."),
		enum: [ChatExternalSessionsMode.None, ChatExternalSessionsMode.Recent, ChatExternalSessionsMode.Last24Hours, ChatExternalSessionsMode.Last7Days, ChatExternalSessionsMode.Last30Days],
		enumDescriptions: [
			localize('agentHost.config.showExternalSessions.none', "Do not show external sessions."),
			localize('agentHost.config.showExternalSessions.recent', "Show the 2 most recently updated external sessions from the last 7 days, hiding any that are older than your 2 newest local sessions."),
			localize('agentHost.config.showExternalSessions.last24Hours', "Show external sessions updated in the last 24 hours."),
			localize('agentHost.config.showExternalSessions.last7Days', "Show external sessions updated in the last 7 days."),
			localize('agentHost.config.showExternalSessions.last30Days', "Show external sessions updated in the last 30 days."),
		],
		default: ChatExternalSessionsMode.None,
	}),
	[AgentHostAutoArchiveMergedSessionsAfterDaysConfigKey]: schemaProperty<number>({
		type: 'number',
		title: localize('agentHost.config.autoArchiveMergedSessionsAfterDays.title', "Auto-Archive Merged Sessions"),
		description: localize('agentHost.config.autoArchiveMergedSessionsAfterDays.description', "Number of inactive days after which a session with a merged pull request is automatically archived. Zero disables automatic archival."),
		default: 0,
	}),
	[AgentHostAutoDeleteArchivedMergedSessionsAfterDaysConfigKey]: schemaProperty<number>({
		type: 'number',
		title: localize('agentHost.config.autoDeleteArchivedMergedSessionsAfterDays.title', "Auto-Delete Archived Merged Sessions"),
		description: localize('agentHost.config.autoDeleteArchivedMergedSessionsAfterDays.description', "Number of days after automatic archival before a session with a merged pull request is permanently deleted. Zero disables permanent deletion."),
		default: 0,
	}),
	[AgentHostEditAutoApprovePatternsConfigKey]: schemaProperty<ChatEditAutoApprovePatterns>({
		type: 'object',
		title: localize('agentHost.config.editAutoApprovePatterns.title', "Edit Auto Approve Patterns"),
		description: localize('agentHost.config.editAutoApprovePatterns.description', "Effective edit auto-approve patterns forwarded by the connected client for agent-host write permission checks."),
		default: DEFAULT_EDIT_AUTO_APPROVE_PATTERNS,
	}),
	[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.terminalIgnoreDefaultAutoApproveRules.title', "Ignore Default Terminal Auto Approve Rules"),
		description: localize('agentHost.config.terminalIgnoreDefaultAutoApproveRules.description', "Ignore implicit terminal auto-approve rules and use only explicit permission rules."),
		default: false,
	}),
	[AgentHostDefaultUrlAllowRulesConfigKey]: schemaProperty<string[]>({
		type: 'array',
		title: localize('agentHost.config.defaultUrlAllowRules.title', "Default URL Allow Rules"),
		description: localize('agentHost.config.defaultUrlAllowRules.description', "Allow rules that mirror built-in URL approval defaults. They never satisfy a confirmation that a permissions reviewer requires."),
		items: { type: 'string', title: localize('agentHost.sessionConfig.permissions.rule', "Permission rule") },
		default: [],
	}),
	[AgentHostMcpServersConfigKey]: schemaProperty<AgentHostMcpServers>({
		type: 'object',
		title: localize('agentHost.config.mcpServers.title', "MCP Servers"),
		description: localize('agentHost.config.mcpServers.description', "Agent-host-level MCP servers exposed to every session, keyed by server name. Each value is a server configuration (see `<serverName>`)."),
		properties: mcpServersValueProperties,
		default: {},
	}),
});

/**
 * Root config keys the connected client re-pushes on every connect and
 * reconnect, and which gate permission prompts, data-sharing consent or policy restrictions.
 *
 * These must NOT be restored from `agent-host-config.json` on startup. Their
 * persisted value is a snapshot of one client's settings, so reviving it would
 * re-grant approvals that a user, workspace, or policy tightened while the host
 * was stopped. Falling back to the schema default until the client republishes
 * is the fail-safe direction. The one exception is a persisted `true`
 * {@link AgentHostAutoApprovePolicyRestrictedConfigKey}, which is restored
 * because keeping a restriction is the fail-safe direction for that key.
 */
export const clientOwnedApprovalRootConfigKeys: ReadonlySet<string> = new Set([
	AgentHostGlobalAutoApproveEnabledConfigKey,
	AgentHostAutoApprovePolicyRestrictedConfigKey,
	AgentHostTerminalAutoApproveEnabledConfigKey,
	AgentHostEditAutoApprovePatternsConfigKey,
	AgentHostAutoReplyEnabledConfigKey,
	AgentHostWorkspaceTrustConfigKey,
	AgentHostAssistedApprovalInstructionsConfigKey,
	AgentHostNextActionPredictionEnabledConfigKey,
	AgentHostNextActionPredictionWorkIqConfigKey,
	AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey,
	AgentHostNextActionPredictionHarnessApplySteersConfigKey,
]);
