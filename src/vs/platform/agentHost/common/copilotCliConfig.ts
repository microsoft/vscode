/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject } from '../../../base/common/types.js';
import { localize } from '../../../nls.js';
import { createSchema, schemaProperty } from './agentHostSchema.js';
import { getLocalModelSafetyDisclosure } from './localModel.js';
import { reasoningEffortLevels } from './reasoningEffort.js';

export const COPILOT_HYDRA_FUSION_MODEL_ID = 'hydrafusion';
/** The runtime's HydraFusion Max model, which it only offers with HydraFusion v2 (`HYDRAFUSION_PLAN_V2`). */
export const COPILOT_HYDRA_FUSION_MAX_MODEL_ID = 'hydrafusion-max';

/** The runtime's HydraFusion routing models, which users see as Copilot Fusion's High and Max effort levels, in that order. */
export const COPILOT_HYDRA_FUSION_MODEL_IDS: readonly string[] = [COPILOT_HYDRA_FUSION_MODEL_ID, COPILOT_HYDRA_FUSION_MAX_MODEL_ID];

/** Whether the model id names one of the runtime's HydraFusion routing models. */
export function isCopilotHydraFusionModelId(modelId: string | undefined): boolean {
	return modelId !== undefined && COPILOT_HYDRA_FUSION_MODEL_IDS.includes(modelId);
}

/**
 * Root-config keys consumed exclusively by the Copilot CLI provider
 * (`CopilotSessionLauncher` / `CopilotAgent`) — kept out of the
 * provider-agnostic `agentHostCustomizationConfigSchema`.
 */
export const enum CopilotCliConfigKey {
	/** Use Agent Host's custom terminal tool instead of the SDK's default. Off by default. */
	EnableCustomTerminalTool = 'enableCustomTerminalTool',
	/** Apply the shell init script a client published for a session to SDK shell commands. Off by default. */
	EnableShellInitScript = 'enableShellInitScript',
	/** Enable runtime image generation and editing. The workbench mirrors it from the selected image model. */
	ImageGeneration = 'imageGeneration',
	/** Request a visible AI label on generated and edited images. */
	ImageGenerationWatermark = 'imageGenerationWatermark',
	/** Log level passed to the Copilot SDK client. */
	CopilotSdkLogLevel = 'copilotSdkLogLevel',
	/** Explicit local Copilot runtime executable path. Empty uses the bundled runtime. */
	RuntimePath = 'runtimePath',
	/** Copilot runtime policy helper executable. An empty path disables it. */
	PolicyHelper = 'policyHelper',
	/** Local fallback for the runtime's policy helper failure mode. Empty removes the environment override. */
	PolicyHelperFailureMode = 'policyHelperFailureMode',
	/** Requested M365 account-choice rollout value, not the startup-effective account/service mode. */
	M365Enabled = 'm365Enabled',
	/** Enable the rubber duck critic subagent. */
	RubberDuck = 'rubberDuck',
	/** Enable the provider-native Claude Advisor tool. Off by default. */
	ClaudeAdvisor = 'claudeAdvisor',
	/**
	 * Let the runtime use its size-gated indexed search (tgrep). On by default; `false` opts out.
	 * Deliberately not the removed `tgrep` key, which older hosts read as a force-enable.
	 */
	IndexedSearch = 'indexedSearch',
	/** Offer the runtime's `search_code_subagent` tool to Copilot SDK sessions. Off by default. */
	SearchSubagent = 'searchSubagent',
	SearchSubagentGrepNudge = 'searchSubagentGrepNudge',
	/** CAPI model override for the runtime's search subagent. Empty uses the runtime default. */
	SearchSubagentModel = 'searchSubagentModel',
	/** Offer the runtime's built-in Explore agent. On by default. */
	ExploreAgent = 'exploreAgent',
	/** Use the runtime's execution subagent instead of the extension-native client tool. */
	ExecutionSubagent = 'executionSubagent',
	/** Runtime model ID for the execution subagent; empty inherits the session model. */
	ExecutionSubagentModel = 'executionSubagentModel',
	/** Whether the workbench enablement value is controlled by its configuration default. */
	ExecutionSubagentDefaultControlled = 'executionSubagentDefaultControlled',
	/** Whether the workbench model value is controlled by its configuration default. */
	ExecutionSubagentModelDefaultControlled = 'executionSubagentModelDefaultControlled',
	/** Enable the SDK cross-session store and Chronicle commands. */
	LocalIndexEnabled = 'localIndexEnabled',
	SessionSyncEnabled = 'sessionSyncEnabled',
	SessionSyncPolicy = 'sessionSyncPolicy',
	SessionSyncExcludeRepositories = 'sessionSyncExcludeRepositories',
	/** Apply Opus 4.8-tuned system-prompt overrides on Opus 4.8 models. Off by default. */
	Opus48Prompt = 'opus48Prompt',
	/** Runtime adaptive Anthropic prompt-cache arm for Copilot SDK sessions; empty uses the runtime default. */
	AdaptivePromptCacheVariant = 'adaptivePromptCacheVariant',
	/** Start threshold compaction when a run ends, while the prompt cache is warm. Off by default. */
	CompactionAtRunEnd = 'compactionAtRunEnd',
	/** Runtime context management variant for Copilot SDK sessions; empty uses the runtime default. */
	ContextManagementVariant = 'contextManagementVariant',
	/** Runtime Next Action Prediction rollout for Copilot SDK sessions, `on` or `off`; empty uses the runtime default. */
	NextActionPredictionRollout = 'nextActionPredictionRollout',
	/** Send recent user messages to CAPI so HydraFusion scores short follow-ups in context. Off by default. */
	HydraFusionHistoryScoring = 'hydraFusionHistoryScoring',
	/** Offer the runtime's client-side `run_program` tool for programmatic tool calling. Off by default. */
	ProgrammaticToolCalling = 'programmaticToolCalling',
	/** Run the runtime's purpose-built secret detection model in `/security-review`. Off by default. */
	SecurityReviewSecretDetection = 'securityReviewSecretDetection',
	/** Hand `/review` off to the runtime's built-in Copilot code review agent. Off by default. */
	CodeReviewAgent = 'codeReviewAgent',
	/** Ask GPT and Auto sessions for brief user-visible progress updates before and between tool calls. Off by default. */
	ProgressUpdatesPrompt = 'progressUpdatesPrompt',
	/** Whether the workbench progress-update prompt value is controlled by its configuration default. */
	ProgressUpdatesPromptDefaultControlled = 'progressUpdatesPromptDefaultControlled',
	/** Store Copilot Memory in the repository instead of GitHub's cloud memory service. Off by default. */
	LocalMemory = 'localMemory',
	/** Where Copilot SDK sessions place retrieved memories: the system prompt (default) or generated user-role messages. */
	MemoryMode = 'memoryMode',
	/** Whether the workbench memory mode value is controlled by its configuration default. */
	MemoryModeDefaultControlled = 'memoryModeDefaultControlled',
	/** Character budget for skill descriptions included in the Copilot SDK system message. */
	SkillCharBudget = 'skillCharBudget',
	/** Override Auto's "Optimize for" preference. */
	AutoModeTierOverride = 'autoModeTierOverride',
	/** Per-model capability overrides (family aliases) keyed by model id. */
	ModelCapabilityOverrides = 'modelCapabilityOverrides',
	/** Opt-in for on-device models (`chat.copilot.localModel.enabled`). Startup key; off by default. */
	LocalModelEnabled = 'localModelEnabled',
	/** Whether Auto may route to the active on-device model. Read live at dispatch. */
	LocalModelUseInAuto = 'localModelUseInAuto',
	/** Absolute path to the user's `llama-server`; empty means there is no llama.cpp to run. */
	LocalModelLlamaServerPath = 'localModelLlamaServerPath',
	/** Account-dependent part of the on-device gate, computed by the workbench: preview features allowed, signed in, AI features enabled. */
	LocalModelAccountGate = 'localModelAccountGate',
	/** Whether Copilot adds its `Co-authored-by` trailer to the commits it creates. On by default. */
	IncludeCoAuthoredBy = 'includeCoAuthoredBy',
	/** Ask in chat for the answers that `sudo -A`, `ssh`, and `git` prompts in agent shell commands need. Off by default. */
	ShellAuthentication = 'shellAuthentication',
	/** Background compaction threshold as a ratio or token count; unset uses the runtime default. */
	BackgroundCompactionThreshold = 'backgroundCompactionThreshold',
}

export const CopilotCliVSCodeAssignmentContextKey = 'copilotCliVSCodeAssignmentContext';

// Client setting IDs forwarded into the matching provider-owned root-config keys.

export const AgentHostCustomTerminalToolEnabledSettingId = 'chat.agentHost.customTerminalTool.enabled';

/** Enable VS Code's generated init script for the SDK built-in shell tool. */
export const AgentHostShellToolInitScriptEnabledSettingId = 'chat.agentHost.shellTool.initScript.enabled';

export const AgentHostCopilotSdkLogLevelSettingId = 'chat.agentHost.copilotSdk.logLevel';

export const AgentHostCopilotRuntimePathSettingId = 'chat.agentHost.copilot.runtimePath';

export const AgentHostCopilotPolicyHelperSettingId = 'chat.agentHost.copilot.policyHelper';

export const AgentHostCopilotPolicyHelperFailureModeSettingId = 'chat.agentHost.copilot.policyHelperFailureMode';

export type CopilotPolicyHelperFailureMode = 'ignore' | 'failClosed';

/** Returns only failure modes supported by the runtime environment contract. */
export function normalizeCopilotPolicyHelperFailureMode(value: unknown): CopilotPolicyHelperFailureMode | undefined {
	return value === 'ignore' || value === 'failClosed' ? value : undefined;
}

/** Policy helper executable for the Copilot runtime, subject to device and server policy precedence. */
export interface ICopilotPolicyHelperConfig {
	readonly path: string;
	readonly args?: readonly string[];
	readonly timeoutMs?: number;
}

/** Normalizes policy helper registration and treats invalid or empty values as unset. */
export function normalizeCopilotPolicyHelperConfig(value: unknown): ICopilotPolicyHelperConfig | undefined {
	if (!copilotCliConfigSchema.validate(CopilotCliConfigKey.PolicyHelper, value) || !value.path.trim()) {
		return undefined;
	}
	if (value.timeoutMs !== undefined && (!Number.isInteger(value.timeoutMs) || value.timeoutMs < 1 || value.timeoutMs > 30_000)) {
		return undefined;
	}
	return { path: value.path, args: value.args ?? [], ...(value.timeoutMs === undefined ? {} : { timeoutMs: value.timeoutMs }) };
}

export const CopilotClaudeAdvisorEnabledSettingId = 'chat.copilot.claudeAdvisor.enabled';

export const CopilotIndexedSearchEnabledSettingId = 'chat.copilot.indexedSearch.enabled';

export const CopilotSearchSubagentEnabledSettingId = 'chat.copilot.searchSubagent.enabled';
export const CopilotSearchSubagentGrepNudgeSettingId = 'chat.copilot.searchSubagent.grepNudge.enabled';
/** Selects the image model offered to Copilot agents, or turns image generation off. */
export const CopilotImageGenerationModelSettingId = 'chat.copilot.imageGeneration.model';
/** Legacy boolean setting, migrated to {@link CopilotImageGenerationModelSettingId}. */
export const CopilotImageGenerationEnabledSettingId = 'chat.copilot.imageGeneration.enabled';
export const CopilotImageGenerationWatermarkSettingId = 'chat.copilot.imageGeneration.watermark';

export const CopilotSearchSubagentModelSettingId = 'chat.copilot.searchSubagent.model';

export const CopilotExploreAgentEnabledSettingId = 'chat.copilot.exploreAgent.enabled';

export const AgentHostCopilotExecutionSubagentEnabledSettingId = 'chat.agentHost.copilot.executionSubagent.enabled';

export const AgentHostCopilotExecutionSubagentModelSettingId = 'chat.agentHost.copilot.executionSubagent.model';

export const DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL = 'gpt-5.6-luna';

export const CopilotLocalIndexEnabledSettingId = 'github.copilot.chat.localIndex.enabled';

export const AgentHostOpus48PromptEnabledSettingId = 'chat.agentHost.opus48Prompt.enabled';

export const CopilotAdaptivePromptCacheVariantSettingId = 'chat.copilot.adaptivePromptCache.variant';

/** The runtime's adaptive Anthropic prompt-cache arms, in the order each phase adds to the previous one. */
export const copilotAdaptivePromptCacheVariants = ['off', 'ttl_select', 'ttl_select_refresh', 'ttl_select_refresh_keepalive'] as const;

export const CopilotCompactionAtRunEndEnabledSettingId = 'chat.copilot.compactionAtRunEnd.enabled';

export const CopilotContextManagementVariantSettingId = 'chat.copilot.contextManagement.variant';

export const CopilotNextActionPredictionRolloutSettingId = 'chat.copilot.nextActionPrediction.rollout';

export const CopilotHydraFusionHistoryScoringEnabledSettingId = 'chat.copilot.hydraFusion.historyScoring.enabled';

export const CopilotProgrammaticToolCallingEnabledSettingId = 'chat.copilot.programmaticToolCalling.enabled';

export const CopilotSecurityReviewSecretDetectionEnabledSettingId = 'chat.copilot.securityReview.secretDetection.enabled';

export const CopilotCodeReviewAgentEnabledSettingId = 'chat.copilot.codeReviewAgent.enabled';

export const AgentHostCopilotProgressUpdatesPromptSettingId = 'chat.agentHost.copilot.progressUpdatesPrompt.enabled';

/**
 * Root config key that hosts before Auto's tiers always came from the Copilot service read to launch the runtime
 * with `DYNAMIC_AUTO_TIERS`. Current hosts always do; clients keep sending `true` so older hosts present Auto the same way.
 */
export const LegacyDynamicAutoTiersConfigKey = 'dynamicAutoTiers';

export const AgentHostCopilotLocalMemoryEnabledSettingId = 'chat.copilot.memory.local.enabled';

export const AgentHostCopilotMemoryModeSettingId = 'chat.copilot.memory.mode';

export const copilotMemoryModeValues = ['system-prompt', 'user-prompt'] as const;
export type CopilotMemoryMode = typeof copilotMemoryModeValues[number];

export const CopilotSkillCharBudgetSettingId = 'chat.copilot.skillCharBudget';

export const CopilotAutoModeTierOverrideSettingId = 'github.copilot.chat.autoModeTierOverride';

export const AgentHostCopilotModelCapabilityOverridesSettingId = 'chat.agentHost.copilot.modelCapabilityOverrides';

export const AgentHostCopilotIncludeCoAuthoredBySettingId = 'chat.agentHost.copilot.includeCoAuthoredBy';

export const AgentHostCopilotShellAuthenticationEnabledSettingId = 'chat.agentHost.copilot.shellAuthentication.enabled';

export const CopilotSummarizeThresholdSettingId = 'github.copilot.chat.summarizeAgentConversationHistoryThreshold';

export const copilotSdkLogLevelSettingValues = ['info', 'trace'] as const;
export type CopilotSdkLogLevelSetting = typeof copilotSdkLogLevelSettingValues[number];

export const DEFAULT_COPILOT_RUBBER_DUCK_ENABLED = true;
export const DEFAULT_COPILOT_SKILL_CHAR_BUDGET = 30_000;

/** Floors valid skill character budgets and returns the default for invalid values. */
export function normalizeSkillCharBudget(value: number | undefined): number {
	return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.floor(value) : DEFAULT_COPILOT_SKILL_CHAR_BUDGET;
}

/** Keeps a usable background compaction threshold, or `undefined` when unset or invalid. */
export function normalizeBackgroundCompactionThreshold(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return undefined;
	}
	return (value > 0 && value <= 1) || value >= 100 ? value : undefined;
}

/** Converts a kept threshold to an SDK ratio, or `undefined` when the window is unknown. */
export function toBackgroundCompactionRatio(threshold: number | undefined, effectiveMaxTokens: number | undefined): number | undefined {
	if (threshold === undefined) {
		return undefined;
	}
	if (threshold <= 1) {
		return threshold;
	}

	if (effectiveMaxTokens === undefined || !Number.isFinite(effectiveMaxTokens) || effectiveMaxTokens <= 0) {
		return undefined;
	}

	const ratio = threshold / effectiveMaxTokens;
	return Number.isFinite(ratio) && ratio > 0 ? Math.min(1, ratio) : undefined;
}

/** Per-model capability override; the agent-host equivalent of the extension's `IModelCapabilityOverride`. */
export interface ICopilotCliModelCapabilityOverride {
	/** Family alias (e.g. `"claude-opus-4.8"`) for prompt and tool-capability routing. */
	readonly family?: string;
	/** Wins over the model picker's effort level; unrecognized values are ignored. */
	readonly reasoningEffort?: string;
	/** SDK tool allowlist (pattern syntax, e.g. `builtin:*`, `mcp:<name>`, or bare names). */
	readonly availableTools?: readonly string[];
	/** SDK tool denylist; takes precedence over {@link availableTools}. */
	readonly excludedTools?: readonly string[];
	/** Deep-merged over the runtime's resolved defaults (e.g. `supports.vision`). */
	readonly modelCapabilities?: Record<string, unknown>;
	/** Inline YAML with system-prompt and tool-description overrides. */
	readonly promptOverrideString?: string;
	/** Path to a YAML file with system-prompt and tool-description overrides. */
	readonly promptOverrideFile?: string;
}

/** Map of model id → capability override. */
export type CopilotCliModelCapabilityOverrides = Record<string, ICopilotCliModelCapabilityOverride>;

/** Wildcard entry key matching every model id; a specific model-id entry wins field-by-field. */
export const MODEL_CAPABILITY_OVERRIDE_WILDCARD = '*';

/**
 * Resolves one field from the specific entry and then the wildcard. Invalid
 * specific values are ignored rather than masking a usable wildcard default.
 */
export function resolveModelCapabilityOverrideField<K extends keyof ICopilotCliModelCapabilityOverride, T>(
	overrides: CopilotCliModelCapabilityOverrides | undefined,
	modelId: string | undefined,
	field: K,
	isUsable: (value: unknown) => value is T,
	onInvalid?: (value: unknown) => void,
): T | undefined {
	const entryKeys = modelId === undefined || modelId === MODEL_CAPABILITY_OVERRIDE_WILDCARD
		? [MODEL_CAPABILITY_OVERRIDE_WILDCARD]
		: [modelId, MODEL_CAPABILITY_OVERRIDE_WILDCARD];
	for (const entryKey of entryKeys) {
		const entry = overrides?.[entryKey];
		const value = isObject(entry) ? entry[field] : undefined;
		if (value === undefined) {
			continue;
		}
		if (isUsable(value)) {
			return value;
		}
		onInvalid?.(value);
	}
	return undefined;
}

export const copilotCliConfigSchema = createSchema({
	[CopilotCliConfigKey.ImageGeneration]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.imageGenerationEnabled.title', "Image Generation"),
		description: localize('agentHost.config.imageGenerationEnabled.description', "Enable image generation and editing when the runtime's image model is available to your account. Prompts and selected images are sent to that model, and its charges are in addition to the conversation model. Account access and tool permissions still apply. Disabling this setting prevents future image tool calls."),
	}),
	[CopilotCliConfigKey.ImageGenerationWatermark]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.imageGenerationWatermark.title', "Image Watermark"),
		description: localize('agentHost.config.imageGenerationWatermark.description', "Request a visible \"Made with AI\" label on images generated or edited by Copilot. Applies to new and existing Copilot sessions without enabling image generation. Labels are generated by the image model and are not guaranteed. Turning this off does not remove existing labels from input images."),
		default: false,
	}),
	[CopilotCliConfigKey.EnableCustomTerminalTool]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.enableCustomTerminalTool.title', "Use Agent Host Terminal Tool"),
		description: localize('agentHost.config.enableCustomTerminalTool.description', "When enabled, Copilot SDK sessions use Agent Host's terminal tool override instead of the SDK's default terminal behavior. Not supported on Windows, where sessions use the SDK's terminal and sandbox runtime."),
		default: false,
	}),
	[CopilotCliConfigKey.EnableShellInitScript]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.enableShellInitScript.title', "Shell Init Script"),
		description: localize('agentHost.config.enableShellInitScript.description', "When enabled, Copilot SDK sessions apply the shell init script published by the client before each shell command."),
		default: false,
	}),
	[CopilotCliConfigKey.CopilotSdkLogLevel]: schemaProperty<CopilotSdkLogLevelSetting>({
		type: 'string',
		title: localize('agentHost.config.copilotSdkLogLevel.title', "Copilot SDK Log Level"),
		description: localize('agentHost.config.copilotSdkLogLevel.description', "Controls logging from the Copilot SDK runtime. Agent host trace logging always enables trace output."),
		enum: [...copilotSdkLogLevelSettingValues],
		enumLabels: [
			localize('agentHost.config.copilotSdkLogLevel.info', "Info"),
			localize('agentHost.config.copilotSdkLogLevel.trace', "Trace"),
		],
		default: 'info',
	}),
	[CopilotCliConfigKey.RuntimePath]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.copilotRuntimePath.title', "Copilot Runtime Path"),
		description: localize('agentHost.config.copilotRuntimePath.description', "Absolute path to a local Copilot runtime executable. Empty uses the bundled runtime."),
		default: '',
	}),
	[CopilotCliConfigKey.PolicyHelper]: schemaProperty<ICopilotPolicyHelperConfig>({
		type: 'object',
		title: localize('agentHost.config.copilotPolicyHelper.title', "Copilot Policy Helper"),
		description: localize('agentHost.config.copilotPolicyHelper.description', "Policy helper executable for the Copilot runtime. Device and server policies take precedence. An empty path disables it. Changes restart the runtime after active turns and subagents finish."),
		properties: {
			path: {
				type: 'string',
				title: localize('agentHost.config.copilotPolicyHelper.path.title', "Path"),
				description: localize('agentHost.config.copilotPolicyHelper.path.description', "Absolute path to the policy helper executable."),
			},
			args: {
				type: 'array',
				items: { type: 'string', title: localize('agentHost.config.copilotPolicyHelper.args.item.title', "Argument") },
				title: localize('agentHost.config.copilotPolicyHelper.args.title', "Arguments"),
				description: localize('agentHost.config.copilotPolicyHelper.args.description', "Arguments passed to the policy helper executable."),
			},
			timeoutMs: {
				type: 'number',
				title: localize('agentHost.config.copilotPolicyHelper.timeoutMs.title', "Timeout"),
				description: localize('agentHost.config.copilotPolicyHelper.timeoutMs.description', "Timeout for one helper run, in whole milliseconds from 1 through 30000. If omitted, the runtime uses 5000 milliseconds."),
			},
		},
		required: ['path'],
	}),
	[CopilotCliConfigKey.PolicyHelperFailureMode]: schemaProperty<CopilotPolicyHelperFailureMode | ''>({
		type: 'string',
		title: localize('agentHost.config.copilotPolicyHelperFailureMode.title', "Copilot Policy Helper Failure Mode"),
		description: localize('agentHost.config.copilotPolicyHelperFailureMode.description', "Local fallback for policy helper failures. Device and server policies take precedence. Empty removes the environment override. Requires a runtime that supports COPILOT_CLI_POLICY_HELPER_FAILURE_MODE. Changes restart the runtime after active turns and subagents finish."),
		enum: ['', 'ignore', 'failClosed'],
		default: '',
	}),
	[CopilotCliConfigKey.M365Enabled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.m365Enabled.title', "Microsoft 365 Copilot"),
		description: localize('agentHost.config.m365Enabled.description', "Requested enablement of Microsoft 365 Copilot access and account choice for Copilot Agent Host sessions. Requires restarting VS Code; changing this value must not switch an active account or service."),
		default: false,
	}),
	[CopilotCliConfigKey.RubberDuck]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.rubberDuck.title', "Rubber Duck Agent"),
		description: localize('agentHost.config.rubberDuck.description', "When enabled, the coding agent uses a rubber duck critic subagent to review code changes using a complementary model."),
		default: DEFAULT_COPILOT_RUBBER_DUCK_ENABLED,
	}),
	[CopilotCliConfigKey.ClaudeAdvisor]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.claudeAdvisor.title', "Claude Advisor Tool"),
		description: localize('agentHost.config.claudeAdvisor.description', "When enabled, Copilot SDK sessions using supported Claude models expose the provider-native Advisor tool."),
		default: false,
	}),
	[CopilotCliConfigKey.IndexedSearch]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.indexedSearch.title', "Indexed Search"),
		description: localize('agentHost.config.indexedSearch.description', "When enabled, Copilot SDK sessions can use the runtime's indexed search (tgrep) for code search in large local Git repositories. When disabled, searches read files directly with ripgrep. Changing this value restarts the Copilot SDK client after active turns finish."),
		default: true,
	}),
	[CopilotCliConfigKey.SearchSubagent]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.searchSubagent.title', "Search Subagent"),
		description: localize('agentHost.config.searchSubagent.description', "When enabled, Copilot SDK sessions are offered the runtime's search subagent tool for codebase search. Applied when a session launches or resumes."),
		default: false,
	}),
	[CopilotCliConfigKey.SearchSubagentGrepNudge]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.searchSubagentGrepNudge.title', "Search Subagent Grep Nudge"),
		description: localize('agentHost.config.searchSubagentGrepNudge.description', "During the first two user messages, defer at most one grep search per message to suggest the available search subagent. Further grep calls proceed through normal permissions. Does not affect searches inside subagents."),
		default: false,
	}),
	[CopilotCliConfigKey.SearchSubagentModel]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.searchSubagentModel.title', "Search Subagent Model"),
		description: localize('agentHost.config.searchSubagentModel.description', "CAPI model ID to use for the search subagent. Empty uses the runtime default. An unavailable model makes the search tool unavailable. Changing this value restarts the Copilot SDK client after active turns finish."),
		default: '',
	}),
	[CopilotCliConfigKey.ExploreAgent]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.exploreAgent.title', "Explore Agent"),
		description: localize('agentHost.config.exploreAgent.description', "When enabled, Copilot SDK sessions can use the runtime's built-in Explore agent, independently of the search subagent tool. Applied when a session launches or resumes. Does not disable custom agents named Explore."),
		default: true,
	}),
	[CopilotCliConfigKey.ExecutionSubagent]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.executionSubagent.title', "Runtime Execution Subagent"),
		description: localize('agentHost.config.executionSubagent.description', "Opt into the Copilot runtime execution subagent in Copilot Agent Host sessions. Runtime experiment assignments may override this default. When available, the runtime implementation replaces the extension-native execution tool. Changing this setting restarts the Copilot runtime after active turns finish."),
		default: false,
	}),
	[CopilotCliConfigKey.ExecutionSubagentModel]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.executionSubagentModel.title', "Runtime Execution Subagent Model"),
		description: localize('agentHost.config.executionSubagentModel.description', "Default model ID for the Copilot runtime execution subagent. Empty inherits the session model. Runtime experiment assignments may override this default. Changing this setting restarts the Copilot runtime after active turns finish."),
		default: DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL,
	}),
	[CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.executionSubagentDefaultControlled.title', "Runtime Execution Subagent Default Control"),
		description: localize('agentHost.config.executionSubagentDefaultControlled.description', "Whether the workbench execution subagent enablement setting has no explicit override. Used only to gate setting experiment telemetry."),
		default: false,
	}),
	[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.executionSubagentModelDefaultControlled.title', "Runtime Execution Subagent Model Default Control"),
		description: localize('agentHost.config.executionSubagentModelDefaultControlled.description', "Whether the workbench execution subagent model setting has no explicit override. Used only to gate setting experiment telemetry."),
		default: false,
	}),
	[CopilotCliConfigKey.LocalIndexEnabled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localIndexEnabled.title', "Local Session Index"),
		description: localize('agentHost.config.localIndexEnabled.description', "Whether Copilot SDK sessions use the local cross-session store for Chronicle indexing and retrieval."),
		default: true,
	}),
	[CopilotCliConfigKey.SessionSyncEnabled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.sessionSync.title', "Session Sync"),
		description: localize('agentHost.config.sessionSync.description', "Sync eligible Copilot conversations to GitHub for read-only access."),
		default: false,
	}),
	[CopilotCliConfigKey.SessionSyncPolicy]: schemaProperty<'enabled' | 'disabled' | 'unmanaged'>({
		type: 'string',
		enum: ['enabled', 'disabled', 'unmanaged'],
		title: localize('agentHost.config.sessionSyncPolicy.title', "Session Sync Policy"),
		readOnly: true,
	}),
	[CopilotCliConfigKey.SessionSyncExcludeRepositories]: schemaProperty<string[]>({
		type: 'array',
		items: { type: 'string', title: localize('agentHost.config.sessionSyncExclusions.item', "Repository Pattern") },
		title: localize('agentHost.config.sessionSyncExclusions.title', "Session Sync Repository Exclusions"),
		description: localize('agentHost.config.sessionSyncExclusions.description', "Repositories excluded from Copilot session sync."),
		default: [],
	}),
	[CopilotCliConfigKey.Opus48Prompt]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.opus48Prompt.title', "Opus 4.8 Agent Prompt"),
		description: localize('agentHost.config.opus48Prompt.description', "When enabled, Copilot SDK sessions running a Claude Opus 4.8 model apply Opus 4.8-tuned system-prompt section overrides on top of the default system message."),
		default: false,
	}),
	[CopilotCliConfigKey.AdaptivePromptCacheVariant]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.adaptivePromptCacheVariant.title', "Adaptive Prompt Cache Variant"),
		description: localize('agentHost.config.adaptivePromptCacheVariant.description', "Selects how Copilot SDK sessions using Claude models choose a 5-minute or 1-hour prompt cache lifetime. Empty uses the runtime default."),
		default: '',
	}),
	[CopilotCliConfigKey.CompactionAtRunEnd]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.compactionAtRunEnd.title', "Compaction at Run End"),
		description: localize('agentHost.config.compactionAtRunEnd.description', "When enabled, Copilot SDK sessions start a due conversation compaction when the agent finishes its reply, while the prompt cache is still warm."),
		default: false,
	}),
	[CopilotCliConfigKey.NextActionPredictionRollout]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.nextActionPredictionRollout.title', "Next Action Prediction Rollout"),
		description: localize('agentHost.config.nextActionPredictionRollout.description', "Turns the runtime's Next Action Prediction rollout on or off for Copilot SDK sessions. Empty uses the runtime default."),
		enum: ['', 'on', 'off'],
		default: '',
	}),
	[CopilotCliConfigKey.ContextManagementVariant]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.contextManagementVariant.title', "Context Management Variant"),
		description: localize('agentHost.config.contextManagementVariant.description', "Selects an experimental context management variant for Copilot SDK sessions. Empty uses the runtime default."),
		default: '',
	}),
	[CopilotCliConfigKey.HydraFusionHistoryScoring]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.hydraFusionHistoryScoring.title', "HydraFusion History Scoring"),
		description: localize('agentHost.config.hydraFusionHistoryScoring.description', "When enabled, Copilot SDK sessions using HydraFusion send the previous user messages with each routing request, so short follow-ups such as \"go ahead\" are scored in the context of the task instead of on their own."),
		default: false,
	}),
	[CopilotCliConfigKey.ProgrammaticToolCalling]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.programmaticToolCalling.title', "Programmatic Tool Calling"),
		description: localize('agentHost.config.programmaticToolCalling.description', "When enabled, Copilot SDK sessions offer a run_program tool that runs a sandboxed JavaScript program to call other tools and return a reduced result, and the system prompt explains when to use it. Tool calls inside a program keep their normal permissions. Replaces model-hosted programmatic tool calling."),
		default: false,
	}),
	[CopilotCliConfigKey.SecurityReviewSecretDetection]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.securityReviewSecretDetection.title', "Security Review Secret Detection"),
		description: localize('agentHost.config.securityReviewSecretDetection.description', "When enabled, /security-review in Copilot SDK sessions also runs a purpose-built secret detection model alongside the existing analysis to find unstructured credentials, such as passwords without a recognizable token format."),
		default: false,
	}),
	[CopilotCliConfigKey.CodeReviewAgent]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.codeReviewAgent.title', "Copilot Code Review Agent"),
		description: localize('agentHost.config.codeReviewAgent.description', "When enabled, /review in Copilot SDK sessions hands off to the built-in Copilot code review agent, which reviews local changes with several independent reviewers, the way Copilot code review reviews pull requests."),
		default: false,
	}),
	[CopilotCliConfigKey.ProgressUpdatesPrompt]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.progressUpdatesPrompt.title', "Progress Updates Prompt"),
		description: localize('agentHost.config.progressUpdatesPrompt.description', "When enabled, Copilot SDK sessions running a GPT model or Auto are asked to send brief user-visible progress updates before and between tool calls."),
		default: false,
	}),
	[CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.progressUpdatesPromptDefaultControlled.title', "Progress Updates Prompt Default Control"),
		description: localize('agentHost.config.progressUpdatesPromptDefaultControlled.description', "Whether the workbench progress updates prompt setting has no explicit override. Used only to gate setting experiment telemetry."),
		default: false,
	}),
	[CopilotCliConfigKey.LocalMemory]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localMemory.title', "Local Copilot Memory"),
		description: localize('agentHost.config.localMemory.description', "When enabled, Copilot SDK sessions store memories in the repository's .github/copilot-memories.jsonl file instead of GitHub's cloud memory service. Requires a GitHub-hosted repository; GitHub Copilot Memory settings and policies don't apply."),
		default: false,
	}),
	[CopilotCliConfigKey.MemoryMode]: schemaProperty<CopilotMemoryMode>({
		type: 'string',
		title: localize('agentHost.config.memoryMode.title', "Copilot Memory Placement"),
		description: localize('agentHost.config.memoryMode.description', "Where Copilot SDK sessions place retrieved Copilot Memory: in the system prompt, or in generated user messages."),
		enum: [...copilotMemoryModeValues],
		enumLabels: [
			localize('agentHost.config.memoryMode.systemPrompt', "System Prompt"),
			localize('agentHost.config.memoryMode.userPrompt', "User Prompt"),
		],
		default: 'system-prompt',
	}),
	[CopilotCliConfigKey.MemoryModeDefaultControlled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.memoryModeDefaultControlled.title', "Copilot Memory Placement Default Control"),
		description: localize('agentHost.config.memoryModeDefaultControlled.description', "Whether the workbench Copilot Memory placement setting has no explicit override. Used only to gate setting experiment telemetry."),
		default: false,
	}),
	[CopilotCliConfigKey.SkillCharBudget]: schemaProperty<number>({
		type: 'number',
		title: localize('agentHost.config.skillCharBudget.title', "Skill Character Budget"),
		description: localize('agentHost.config.skillCharBudget.description', "Maximum number of characters available for skill descriptions in the Copilot SDK system message."),
		default: DEFAULT_COPILOT_SKILL_CHAR_BUDGET,
	}),
	[CopilotCliConfigKey.AutoModeTierOverride]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.autoModeTierOverride.title', "Auto Optimize for Override"),
		description: localize('agentHost.config.autoModeTierOverride.description', "Overrides Auto's \"Optimize for\" preference. Accepts efficiency, balance, or intelligence. Applied when a session is created or resumed and when its model changes. Empty or unsupported values use the picker or service defaults."),
		default: '',
	}),
	[CopilotCliConfigKey.ModelCapabilityOverrides]: schemaProperty<CopilotCliModelCapabilityOverrides>({
		type: 'object',
		title: localize('agentHost.config.modelCapabilityOverrides.title', "Model Capability Overrides"),
		description: localize('agentHost.config.modelCapabilityOverrides.description', "Per-model overrides for Copilot SDK sessions. Use `*` to match every model. Intended for experimentation."),
		additionalProperties: {
			type: 'object',
			title: localize('agentHost.config.modelCapabilityOverrides.entry.title', "Capability Override"),
			description: localize('agentHost.config.modelCapabilityOverrides.entry.description', "A single capability override. The property key is the model id."),
			properties: {
				family: {
					type: 'string',
					title: localize('agentHost.config.modelCapabilityOverrides.family.title', "Family"),
					description: localize('agentHost.config.modelCapabilityOverrides.family.description', "Route the model to another family's tuned system prompt and tool profile (e.g. `claude-opus-4.8`). The model id sent to the runtime is unaffected, so the session still runs on the selected model."),
				},
				reasoningEffort: {
					type: 'string',
					enum: [...reasoningEffortLevels],
					title: localize('agentHost.config.modelCapabilityOverrides.reasoningEffort.title', "Reasoning Effort"),
					description: localize('agentHost.config.modelCapabilityOverrides.reasoningEffort.description', "Reasoning effort for sessions on this model; overrides the model picker's effort level. Unrecognized values are ignored."),
				},
				availableTools: {
					type: 'array',
					items: { type: 'string', title: localize('agentHost.config.modelCapabilityOverrides.availableTools.item.title', "Tool Name or Pattern") },
					title: localize('agentHost.config.modelCapabilityOverrides.availableTools.title', "Available Tools"),
					description: localize('agentHost.config.modelCapabilityOverrides.availableTools.description', "When set, only matching tools are available to sessions on this model. Patterns: bare tool names, `builtin:*` or `builtin:<name>` (Copilot runtime tools), `mcp:*` or `mcp:<name>` (MCP server tools), and `custom:*` or `custom:<name>` (every tool VS Code registers with the SDK, including the agent host's own terminal tools); a bare `*` expands to all three sources. Applied when the session launches or resumes."),
				},
				excludedTools: {
					type: 'array',
					items: { type: 'string', title: localize('agentHost.config.modelCapabilityOverrides.excludedTools.item.title', "Tool Name or Pattern") },
					title: localize('agentHost.config.modelCapabilityOverrides.excludedTools.title', "Excluded Tools"),
					description: localize('agentHost.config.modelCapabilityOverrides.excludedTools.description', "Tools disabled for sessions on this model; same pattern syntax as `availableTools` and takes precedence over it. Note that `custom:*` and a bare `*` also disable the agent host's own terminal tools registered with the SDK. Applied when the session launches or resumes."),
				},
				modelCapabilities: {
					type: 'object',
					title: localize('agentHost.config.modelCapabilityOverrides.modelCapabilities.title', "Model Capabilities"),
					description: localize('agentHost.config.modelCapabilityOverrides.modelCapabilities.description', "Per-property model capability overrides passed through to the Copilot SDK's `modelCapabilities` session field (e.g. `{ \"supports\": { \"vision\": false }, \"limits\": { \"max_context_window_tokens\": 64000 } }`), deep-merged over the runtime's resolved defaults for this model. Applied when the session launches or resumes."),
				},
				promptOverrideString: {
					type: 'string',
					title: localize('agentHost.config.modelCapabilityOverrides.promptOverrideString.title', "Prompt Override String"),
					description: localize('agentHost.config.modelCapabilityOverrides.promptOverrideString.description', "Inline YAML that overrides the system prompt and/or SDK tool descriptions for sessions on this model. Takes precedence over `promptOverrideFile`."),
				},
				promptOverrideFile: {
					type: 'string',
					title: localize('agentHost.config.modelCapabilityOverrides.promptOverrideFile.title', "Prompt Override File"),
					description: localize('agentHost.config.modelCapabilityOverrides.promptOverrideFile.description', "Path to a YAML file that overrides the system prompt and/or SDK tool descriptions for sessions on this model. Ignored when `promptOverrideString` is also set."),
				},
			},
		},
		default: {},
	}),
	[CopilotCliConfigKey.LocalModelEnabled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localModelEnabled.title', "On-Device Models"),
		description: localize('agentHost.config.localModelEnabled.description', "When enabled, Copilot SDK sessions can download and run on-device models. Changing this setting restarts the Copilot SDK client after active turns finish."),
		default: false,
	}),
	[CopilotCliConfigKey.LocalModelUseInAuto]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localModelUseInAuto.title', "Use On-Device Model in Auto"),
		description: localize('agentHost.config.localModelUseInAuto.description', "When enabled, Auto can route turns to the active on-device model, with cloud fallback. {0}", getLocalModelSafetyDisclosure()),
		default: false,
	}),
	[CopilotCliConfigKey.LocalModelLlamaServerPath]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.localModelLlamaServerPath.title', "llama-server Path"),
		description: localize('agentHost.config.localModelLlamaServerPath.description', "Absolute path to the llama-server executable that serves on-device models. VS Code doesn't install llama.cpp."),
		default: '',
	}),
	[CopilotCliConfigKey.LocalModelAccountGate]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localModelAccountGate.title', "On-Device Models Allowed for Account"),
		description: localize('agentHost.config.localModelAccountGate.description', "Whether the signed-in account allows on-device models. Set by the client."),
		default: false,
	}),
	[CopilotCliConfigKey.IncludeCoAuthoredBy]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.includeCoAuthoredBy.title', "Include Co-authored-by Trailer"),
		description: localize('agentHost.config.includeCoAuthoredBy.description', "When enabled, Copilot SDK sessions add a `Co-authored-by` trailer to the commits they create. Applied when a session starts or resumes."),
		default: true,
	}),
	[CopilotCliConfigKey.ShellAuthentication]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.shellAuthentication.title', "Shell Authentication Prompts"),
		description: localize('agentHost.config.shellAuthentication.description', "When enabled, Copilot SDK sessions ask in chat for the passwords, passphrases, and confirmations that `sudo -A`, `ssh`, and `git` request, and send the answer only to that program. Applied when a session starts or resumes."),
		default: false,
	}),
	[CopilotCliConfigKey.BackgroundCompactionThreshold]: schemaProperty<number>({
		type: 'number',
		title: localize('agentHost.config.backgroundCompactionThreshold.title', "Background Compaction Threshold"),
		description: localize('agentHost.config.backgroundCompactionThreshold.description', "Ratio (0,1] or token count (100+) at which background compaction starts. Unset uses the runtime default. Applied when a session starts or resumes."),
	}),
});

// The alias only feeds the host's prompt registry, whose contributors match on
// model-id shapes of their own choosing; an allow-list of id shapes here would
// silently reject valid ones (`vendor/model`). Reject only what cannot be an
// id at all.
const MODEL_FAMILY_MAX_LENGTH = 128;
const MODEL_FAMILY_CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

/** Returns a usable model-family alias, or `undefined` for malformed values. */
export function normalizeModelFamilyAlias(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length === 0 || value.length > MODEL_FAMILY_MAX_LENGTH) {
		return undefined;
	}
	return value.trim() === value && !MODEL_FAMILY_CONTROL_CHARS.test(value) ? value : undefined;
}
