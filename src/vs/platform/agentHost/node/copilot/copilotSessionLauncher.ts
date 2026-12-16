/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AttributedPermissionResult, ContextTier, CopilotClient, CopilotExpAssignmentResponse, CopilotSession, ElicitationContext, ElicitationHandlerResult, ExitPlanModeRequest, ExitPlanModeResult, ManagedSettingsPermissions, MCPServerConfig, MCPStdioServerConfig, ModelCapabilitiesOverride, NamedProviderConfig, NextActionPredictionOptions, PermissionHandler, PermissionMode, PermissionRequest, PermissionRequestResult, ProviderModelConfig, ResumeSessionOptions, CreateSessionOptions, SessionEvent, SessionHooks, Tool, Verbosity } from '@microsoft/copilot-sdk';
import { mkdir } from 'fs/promises';
import { homedir } from 'os';
import { getEagerMcpDiagnosticLevel } from './copilotMcpServerLogs.js';
import { coalesce } from '../../../../base/common/arrays.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Schemas } from '../../../../base/common/network.js';
import { equals as objectsEqual } from '../../../../base/common/objects.js';
import { basename, dirname, extUri, getComparisonKey, isEqual, joinPath } from '../../../../base/common/resources.js';
import { isObject, isStringArray } from '../../../../base/common/types.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IParsedAgent, IParsedRule } from '../../../agentPlugins/common/pluginParsers.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../files/common/files.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { ILogService, LogLevel } from '../../../log/common/log.js';
import { ITelemetryService, TelemetryLevel } from '../../../telemetry/common/telemetry.js';
import { AgentSession, type IAgentModelInfo } from '../../common/agent.js';
import { AGENT_HOST_FILE_SCHEME } from '../../common/agentPluginManager.js';
import type { IAgentProviderSendStageRecorder } from '../../common/agentHostTelemetry.js';
import { getByokLmSelectionModelId, isByokLmAgentModelId, resolveByokLmEnablement, type IByokLmModelInfo } from '../../common/agentHostByokLm.js';
import { LOCAL_MODEL_SENTINEL_PROVIDER_NAME } from '../../common/localModel.js';
import { AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostByokModelsEnabledConfigKey, AgentHostCanvasesEnabledConfigKey, AgentHostHandoffsEnabledConfigKey, AgentHostHooksEnabledConfigKey, AgentHostMcpConnectorsEnabledConfigKey, AgentHostMcpSkillsEnabledConfigKey, AgentHostNextActionPredictionEnabledConfigKey, AgentHostTelemetryLevelConfigKey, AgentHostWorkspaceTrustConfigKey, agentHostConfigValueToTelemetryLevel, platformRootSchema, type AgentHostMcpServers, type IAgentHostWorkspaceTrust } from '../../common/agentHostSchema.js';
import { isAgentHostWorkspaceTrusted } from '../../common/agentHostWorkspaceTrust.js';
import { Promises } from '../../../../base/node/pfs.js';
import { isWorktreeUnderRepository } from '../../common/worktreePaths.js';
import { getCopilotApprovalPolicy, isManagedWorkspaceRetrievalWithheld, isWithheldClientTool, MANAGED_WORKSPACE_RETRIEVAL_CLIENT_TOOLS } from './copilotApprovalPolicy.js';
import { AGENT_HOST_COPILOT_CLIENT_NAME, COPILOT_MANAGED_SETTINGS_TIMEOUT_MS, type CopilotManagedSettingsActivityReporter, type CopilotManagedSettingsResolver, resolveCopilotManagedSettings } from './copilotManagedSettings.js';
import { isCopilotManagedConcreteModel, omitCopilotManagedModelDefaults, type CopilotManagedModelPolicy } from './copilotManagedModelConfiguration.js';
import { CopilotCliConfigKey, CopilotCliVSCodeAssignmentContextKey, copilotCliConfigSchema, normalizeBackgroundCompactionThreshold, normalizeModelFamilyAlias, resolveModelCapabilityOverrideField, toBackgroundCompactionRatio } from '../../common/copilotCliConfig.js';
import { IAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { reasoningEffortLevels, type ReasoningEffortLevel } from '../../common/reasoningEffort.js';
import { projectCopilotSandboxPolicy } from './copilotSandboxPolicy.js';
import { defaultAutoModeTier, getAdvertisedAutoModeTierSupport, getSupportedAutoModeTiers, isAutoAdvertisedAsFusion, isSupportedAutoModeTier, normalizeAutoModeTier, type IAutoModeTierSupport } from '../../common/autoModeTiers.js';
import { SEMANTIC_SEARCH_TOOL_NAME } from '../../common/semanticSearchConstants.js';
import type { AgentCustomization, ModelSelection, ToolDefinition } from '../../common/state/protocol/state.js';
import { ContextSizeConfigKey, ContextTierConfigKey, CopilotReasoningEffortConfigKey, getContextSizeForTier, getModelContextSize, modelContextTiers } from '../../common/agentModelConfiguration.js';
import type { ActiveClientToolSet } from '../activeClientState.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { IAgentHostManagedSettingsService } from '../agentHostManagedSettingsService.js';
import { IAgentHostTerminalManager } from '../agentHostTerminalManager.js';
import { IAgentHostSessionOpenTelemetry } from '../agentHostSessionOpenTelemetry.js';
import { IByokLmBridgeRegistry } from '../byokLmBridgeRegistry.js';
import { IByokLmProxyService, type IByokLmProxyHandle } from './byokLmProxyService.js';
import type { ICopilotMcpServerInfo, ICopilotPluginInfo } from './copilotAgent.js';
import { CopilotGitHubSessionCredentials } from './copilotGitHubCredentials.js';
import { ICopilotAccountService } from './copilotAccountService.js';
import type { CopilotAccountContext } from '../../common/copilotAccountContext.js';
import { reconcileCopilotConnectors, type ICopilotConnectorServers } from './copilotConnectors.js';
import { getSdkCustomAgentName, mapCopilotCustomAgentTools, toSdkClientToolName, toSdkCustomAgents, toSdkHooks, toSdkInstructionDirectories, toSdkMcpServers, toSdkMcpServersFromConfigMap, toSdkSkillDirectories, type ISdkCustomAgentResource } from './copilotPluginConverters.js';
import { buildCopilotBuiltinAgents, COPILOT_BUILTIN_AGENT_NAMES } from './copilotBuiltinAgents.js';
import { createCopilotSkillProvider } from './copilotBuiltinSkills.js';
import { CopilotSessionWrapper, type ICopilotByokSessionConfig } from './copilotSessionWrapper.js';
import { nextActionPredictionOptions } from './copilotNextActionPrediction.js';
import type { ILocalModelProvider, ILocalModelSessionConfigContribution } from './localModelBridge/localModelProvider.js';
import { getModelSourceDefaultReasoningEffort, getModelSourcePlaceholder, isModelSourceModelId, isModelSourceProviderName, omitsReasoningSummary, registersModelSourceModel } from './copilotModelSources.js';
import { ShellManager, createShellTools, type IUnsandboxedCommandConfirmationRequest } from './copilotShellTools.js';
import { isAutoModel, isGpt56Model } from './modelIdentifiers.js';
import { CopilotToolName, EPHEMERAL_DISABLED_COPILOT_TOOLS } from './copilotToolDisplay.js';
import { COPILOT_DEFAULT_AVAILABLE_TOOLS, PROGRAMMATIC_TOOL_CALLING_TOOL_NAME } from './copilotBuiltinToolAllowlist.js';
import './prompts/allPrompts.js';
import { agentHostPromptRegistry, type IAgentHostPromptContext } from './prompts/promptRegistry.js';
import { applyPromptOverridesFromString, resolveConfiguredPromptOverride } from './prompts/promptOverride.js';
import { isProgressUpdatesPromptModel } from './prompts/progressUpdatesInstructions.js';
import { describeSystemMessageConfig, fullSystemPrompt } from './prompts/systemMessage.js';
import { getCopilotExtensionDataDirectory, type SandboxConfig } from './sandboxConfigForSdk.js';
import { CLIENT_TOOL_SEARCH_REFERENCE_NAME, OPENAI_COMPATIBLE_MAX_TOOLS, TOOL_SEARCH_DEFER_THRESHOLD } from './toolSearchDeferral.js';
import { createCopilotExtensionTools } from './copilotExtensionTools.js';
import { isModelRouterModelId } from '../../common/modelRouter.js';
import { ModelRouterEnabledConfigKey } from '../../common/modelRouterConfig.js';
import type { CopilotWorkspace } from './copilotWorkspace.js';
import type { CopilotVirtualSessionFs } from './copilotVirtualSessionFs.js';
import { createCopilotVirtualSearchTools } from './copilotVirtualSearchTools.js';
import { readAgentToolFullReferenceName, readAgentToolOrigin } from '../../common/meta/agentToolDefinitionMeta.js';

export const ThinkingLevelConfigKey = 'thinkingLevel';
export const CopilotAutoTierConfigKey = 'autoTier';
export { ContextSizeConfigKey, ContextTierConfigKey, CopilotReasoningEffortConfigKey };
/**
 * Config key for the Auto model's routing-profile ("Optimize for") selection. Named to match the
 * Copilot Chat extension's `AUTO_MODE_TIER_PROPERTY` so both Auto surfaces use the same picker key.
 */
export const AutoTierConfigKey = 'tier';

const catalogInstallationFeatureFlags = {
	CATALOG_SEARCH: true,
	AGENT_FINDER_PLUGIN_INSTALL: true,
	AGENT_FINDER_SKILL_INSTALL: true,
} as const;

/**
 * Every reasoning-effort tier that the runtime may advertise via a model's
 * `supportedReasoningEfforts`. This is intentionally broader than the SDK's
 * `CreateSessionOptions['reasoningEffort']` union, which lags behind newly-introduced
 * tiers such as `'max'`; values are passed through to the runtime as-is.
 *
 * Aliased from the canonical list rather than re-declared: a private copy that
 * misses a tier silently drops it from the model picker, which is exactly how
 * `'max'` went missing.
 */
const ReasoningEfforts = reasoningEffortLevels;
type AgentHostReasoningEffort = ReasoningEffortLevel;

// Every create and resume config states both image generation options, so finalizing a session reads them without defaults.
interface ICopilotSessionConfig extends ResumeSessionOptions {
	lifecycleDiagnostics: { persist: boolean };
	tools: NonNullable<ResumeSessionOptions['tools']> & { imageGeneration: { enabled: boolean; watermark: boolean } };
}

function disabledMcpServersSessionOption(plugins: readonly ICopilotPluginInfo[], disabledRootMcpServers: readonly string[] | undefined, additionalDisabledMcpServers: readonly string[] | undefined): NonNullable<CreateSessionOptions['mcp']> {
	const disabledMcpServers = [...new Set([
		...plugins.flatMap(plugin => plugin.disabledMcpServers ?? []),
		...(disabledRootMcpServers ?? []),
		...(additionalDisabledMcpServers ?? []),
	])];
	return disabledMcpServers.length > 0 ? { disabledServers: disabledMcpServers } : {};
}

/**
 * Returns whether Agent Host must include the server in `CreateSessionOptions.mcpServers` instead of leaving it to SDK plugin discovery.
 */
export function isMcpServerExplicitlyProjected(server: ICopilotMcpServerInfo): boolean {
	return server.sdkRegistration === 'sessionConfig';
}

/**
 * The servers a launch registers through `CreateSessionOptions.mcpServers`: root servers, overridden by same-named enabled
 * servers that Agent Host projects explicitly. Ephemeral sessions register none.
 */
export function toSessionConfigMcpServers(plan: Pick<CopilotSessionLaunchPlan, 'isEphemeral' | 'snapshot'>): NonNullable<NonNullable<CreateSessionOptions['mcp']>['servers']> {
	if (plan.isEphemeral) {
		return {};
	}
	const explicitMcpServers = plan.snapshot.plugins.flatMap(plugin => plugin.mcpServers.filter(server =>
		!plugin.disabledMcpServers?.includes(server.name)
		&& isMcpServerExplicitlyProjected(server)
	));
	return { ...toSdkMcpServersFromConfigMap(plan.snapshot.mcpServers), ...toSdkMcpServers(explicitMcpServers) };
}

/**
 * Stdio servers otherwise start in the session's working directory, which a
 * virtual workspace does not have on disk.
 */
function withMcpWorkingDirectory(servers: NonNullable<NonNullable<CreateSessionOptions['mcp']>['servers']>, workingDirectory: string): NonNullable<NonNullable<CreateSessionOptions['mcp']>['servers']> {
	return Object.fromEntries(Object.entries(servers).map(([name, server]) => [name,
		isStdioMcpServer(server) && !server.workingDirectory ? { ...server, workingDirectory } : server]));
}

function isStdioMcpServer(server: MCPServerConfig): server is MCPStdioServerConfig {
	return server.type !== 'http' && server.type !== 'sse';
}

/**
 * Narrows a reasoning-effort value to the SDK's declared union. The SDK type is
 * a strict subset of the tiers the runtime accepts, so newer tiers are forwarded
 * unchanged rather than dropped.
 */
export function toSdkReasoningEffort(effort: AgentHostReasoningEffort | undefined): NonNullable<CreateSessionOptions['inference']>['reasoningEffort'] {
	return effort as NonNullable<CreateSessionOptions['inference']>['reasoningEffort'];
}

/**
 * Builds the SDK `expAssignments` for VS Code's assignment context and runtime experiment parameters, since VS Code resolves its own treatments.
 * `expAssignments` is `@internal` in the SDK, so it is absent from the published config types.
 */
/** The runtime's ExP flag that selects its adaptive Anthropic prompt-cache policy. */
const ADAPTIVE_PROMPT_CACHE_EXP_FLAG = 'copilot_cli_anthropic_adaptive_prompt_cache_ttl';
/** The runtime's ExP flag that selects its context management variant. */
const CONTEXT_MANAGEMENT_VARIANT_EXP_FLAG = 'copilot_cli_mai_code_2_rollover_threshold';
/**
 * The runtime's ExP flag that starts a due compaction when a run ends. The runtime's catalog default for it
 * takes precedence over a static feature flag, so it can only be turned on through the assignment.
 */
const COMPACTION_AT_RUN_END_EXP_FLAG = 'copilot_cli_compaction_at_run_end';
/** The runtime's ExP flag for Next Action Prediction: its rollout and its one remote switch, which wins over the static flag. */
const NEXT_ACTION_PREDICTION_EXP_FLAG = 'copilot_cli_next_action_prediction';

/**
 * The ExP assignment VS Code supplies for a session. The runtime skips its own
 * ExP fetch when a host supplies one, so host-owned runtime experiments, such
 * as the adaptive prompt cache and context management variant, must be carried here.
 */
function toSdkExpAssignments(assignmentContext: unknown, adaptivePromptCacheVariant: unknown, contextManagementVariant: unknown, compactionAtRunEnd: boolean, nextActionPredictionRollout: unknown): { assignments?: CopilotExpAssignmentResponse } {
	const context = typeof assignmentContext === 'string' ? assignmentContext : '';
	const promptCacheArm = typeof adaptivePromptCacheVariant === 'string' ? adaptivePromptCacheVariant.trim() : '';
	const variant = typeof contextManagementVariant === 'string' ? contextManagementVariant.trim() : '';
	const parameters: Record<string, string | boolean> = {
		...(promptCacheArm ? { [ADAPTIVE_PROMPT_CACHE_EXP_FLAG]: promptCacheArm } : {}),
		...(variant ? { [CONTEXT_MANAGEMENT_VARIANT_EXP_FLAG]: variant } : {}),
		...(compactionAtRunEnd ? { [COMPACTION_AT_RUN_END_EXP_FLAG]: true } : {}),
		...(nextActionPredictionRollout === 'on' || nextActionPredictionRollout === 'off' ? { [NEXT_ACTION_PREDICTION_EXP_FLAG]: nextActionPredictionRollout === 'on' } : {}),
	};
	const hasParameters = Object.keys(parameters).length > 0;
	if (!context && !hasParameters) {
		return {};
	}
	const configs = hasParameters ? [{ Id: 'default', Parameters: parameters }] : [];
	return { assignments: { Features: [], Flights: {}, Configs: configs, AssignmentContext: context } };
}

/** Copilot runtime feature flag that stores memories in the repository's `.github/copilot-memories.jsonl`. */
const COPILOT_LOCAL_MEMORY_FEATURE_FLAG = 'copilot_swe_agent_memory_in_repo_store';

type UserInputHandler = NonNullable<NonNullable<CreateSessionOptions['interaction']>['onUserInputRequest']>;
type UserInputRequest = Parameters<UserInputHandler>[0];
type UserInputInvocation = Parameters<UserInputHandler>[1];
type UserInputResponse = Awaited<ReturnType<UserInputHandler>>;
type ShellAuthenticationHandler = NonNullable<NonNullable<CreateSessionOptions['interaction']>['onShellAuthenticationRequest']>;
type ShellAuthenticationRequest = Parameters<ShellAuthenticationHandler>[0];
type ShellAuthenticationInvocation = Parameters<ShellAuthenticationHandler>[1];
type ShellAuthenticationResponse = Awaited<ReturnType<ShellAuthenticationHandler>>;
type McpAuthHandler = NonNullable<NonNullable<CreateSessionOptions['mcp']>['onAuthRequest']>;
type McpAuthRequest = Parameters<McpAuthHandler>[0];
type McpAuthContext = Parameters<McpAuthHandler>[1];
type McpAuthResponse = Awaited<ReturnType<McpAuthHandler>>;
type PreToolUseHookInput = Parameters<NonNullable<SessionHooks['onPreToolUse']>>[0];
type PreToolUseHookOutput = Awaited<ReturnType<NonNullable<SessionHooks['onPreToolUse']>>>;
type PostToolUseHookInput = Parameters<NonNullable<SessionHooks['onPostToolUse']>>[0];
type PostToolUseHookOutput = Awaited<ReturnType<NonNullable<SessionHooks['onPostToolUse']>>>;
type PostToolUseFailureHookInput = Parameters<NonNullable<SessionHooks['onPostToolUseFailure']>>[0];
type PostToolUseFailureHookOutput = Exclude<Awaited<ReturnType<NonNullable<SessionHooks['onPostToolUseFailure']>>>, void>;

export interface ICopilotAppliedCustomizations {
	readonly plugins: readonly ICopilotPluginInfo[];
	/** Host disable decisions for SDK-native servers; no native definitions are forwarded. */
	readonly disabledNativeMcpServers?: readonly string[];
	readonly discoveredAgents: readonly IParsedAgent[];
	/** SDK-native agents participate in selection, never in custom-agent registration. */
	readonly nativeAgents?: readonly AgentCustomization[];
	readonly additionalRootInstructions: readonly IParsedRule[];
}

/**
 * Contributions applied to the SDK session, used to reconcile tool updates and launch-only configuration.
 * Client identity is tracked live via {@link ActiveClientToolSet}, not compared here.
 */
export interface IActiveClientSnapshot {
	readonly tools: readonly ToolDefinition[];
	readonly plugins: readonly ICopilotPluginInfo[];
	readonly disabledNativeMcpServers?: readonly string[];
	readonly discoveredAgents: readonly IParsedAgent[];
	readonly nativeAgents?: readonly AgentCustomization[];
	/** Primary/home instructions load automatically; only secondary roots need forwarding (https://github.com/github/copilot-agent-runtime/issues/28228). */
	readonly additionalRootInstructions: readonly IParsedRule[];
	readonly mcpServers: AgentHostMcpServers;
}

type CopilotToolSearchConfig = NonNullable<NonNullable<CreateSessionOptions['tools']>['search']>;

/** The data-only, tool-dependent initialization payload passed unchanged to the SDK. */
type CopilotClientToolSessionConfig = Readonly<{
	systemMessage: NonNullable<CreateSessionOptions['systemMessage']>;
	/** `search` is absent when the launch leaves tool search at the runtime default. */
	tools: Pick<NonNullable<CreateSessionOptions['tools']>, 'search'> & Required<Pick<NonNullable<CreateSessionOptions['tools']>, 'excludedTools'>>;
	agents: Required<Pick<NonNullable<CreateSessionOptions['agents']>, 'definitions'>>;
}>;

interface ICopilotResolvedClientToolConfiguration {
	readonly tools: Tool[];
	readonly sessionConfig: CopilotClientToolSessionConfig;
}

/** Launch-owned configuration retained when replacing only the client's SDK tools. */
export interface ICopilotClientToolConfiguration {
	readonly toolSearchActive: boolean;
	readonly hostToolNames: ReadonlySet<string>;
	/** Client tools withheld from the model under the launch's managed permission rules; live tool updates keep them withheld. */
	readonly withheldToolNames: ReadonlySet<string>;
	readonly sessionConfig: CopilotClientToolSessionConfig;
	resolve(definitions: readonly ToolDefinition[], clientTools?: readonly Tool[]): ICopilotResolvedClientToolConfiguration;
	replaceTools(session: CopilotSession, tools: Tool[]): Promise<void>;
}

function clientToolRegistrationNames(tools: readonly ToolDefinition[]): ReadonlyMap<string, string> {
	return new Map([...tools].sort((a, b) => a.name.localeCompare(b.name)).flatMap(tool => {
		const referenceName = readAgentToolFullReferenceName(tool);
		return referenceName ? [[referenceName, tool.name] as const] : [];
	}));
}

export function getCopilotCustomAgents(customizations: ICopilotAppliedCustomizations): readonly (IParsedAgent & ISdkCustomAgentResource)[] {
	return [
		...customizations.plugins.flatMap(plugin => plugin.agents.map(agent => ({ ...agent, sdkName: getSdkCustomAgentName(agent.uri, plugin) }))),
		...customizations.discoveredAgents,
	].filter(agent => !COPILOT_BUILTIN_AGENT_NAMES.has(agent.name));
}

/** The agent the runtime knows under the given ID: an SDK-native agent's ID, or a forwarded agent's SDK name (its ID in the runtime). */
export function getCopilotAgentCustomization(customizations: ICopilotAppliedCustomizations, sdkId: string): AgentCustomization | undefined {
	return customizations.nativeAgents?.find(agent => agent.id === sdkId)
		?? getCopilotCustomAgents(customizations).find(agent => (agent.sdkName ?? getSdkCustomAgentName(agent.uri)) === sdkId)?.customization;
}

export function getCopilotAgentSelection(customizations: ICopilotAppliedCustomizations, uri: string, restoreLegacyFlatSelection = false): { readonly uri: string; readonly name: string } | undefined {
	const resource = URI.parse(uri);
	const native = customizations.nativeAgents?.find(agent => isEqual(URI.parse(agent.uri), resource));
	if (native) {
		return { uri, name: native.id };
	}
	const agents = getCopilotCustomAgents(customizations);
	const forwarded = agents.find(agent => isEqual(agent.uri, resource));
	if (forwarded) {
		return { uri, name: forwarded.sdkName ?? getSdkCustomAgentName(forwarded.uri) };
	}
	if (!restoreLegacyFlatSelection || resource.scheme !== Schemas.file || resource.query || resource.fragment) {
		return undefined;
	}
	const matches = new Map<string, { uri: string; name: string }>();
	for (const plugin of customizations.plugins) {
		const materializedRoot = plugin.pluginDir ?? plugin.resourceDir;
		const root = materializedRoot && URI.parse(materializedRoot.toString());
		if (!plugin.sourceUri || plugin.sourceUri.scheme === AGENT_HOST_FILE_SCHEME || !plugin.nonce || !root || root.scheme !== Schemas.file || basename(root) !== plugin.nonce
			|| !extUri.isEqualOrParent(resource, dirname(root))) {
			continue;
		}
		// The host materializer owns this cache namespace; only restore a flat file in another revision of it.
		const parts = extUri.relativePath(dirname(root), resource)?.split('/');
		if (parts?.length !== 3 || !parts[0] || parts[0] === '..' || parts[0] === '.' || parts[1] !== 'agents') {
			continue;
		}
		const current = joinPath(root, parts[1], parts[2]);
		const agent = agents.find(candidate => isEqual(candidate.uri, current));
		if (agent) {
			matches.set(getComparisonKey(agent.uri), {
				uri: agent.uri.toString(), name: agent.sdkName ?? getSdkCustomAgentName(agent.uri),
			});
		}
	}
	return matches.size === 1 ? matches.values().next().value : undefined;
}

export function getCopilotAgentSelectionName(customizations: ICopilotAppliedCustomizations, uri: string, restoreLegacyFlatSelection = false): string | undefined {
	return getCopilotAgentSelection(customizations, uri, restoreLegacyFlatSelection)?.name;
}

/**
 * The set of client-tool names the agent sees for a snapshot — each tool's
 * `ToolDefinition.name` (the camelCase `toolReferenceName`). Gates prompt
 * sections at launch and routes client tool calls, so the two stay derived from
 * one definition.
 */
export function clientToolNamesFromSnapshot(snapshot: IActiveClientSnapshot): ReadonlySet<string> {
	return new Set(snapshot.tools.map(tool => tool.name));
}

function trustedClientToolNames(tools: readonly ToolDefinition[]): ReadonlySet<string> {
	return new Set(tools.filter(tool => readAgentToolOrigin(tool) !== 'mcpApp').map(tool => tool.name));
}

/**
 * Narrows the names that gate prompt content so the system message never
 * advertises a tool the filters disabled. Client tools are `custom:`-source even
 * when they override a built-in, so bare-name and `custom:` forms match (the
 * tool-search tool under either of its names). Routing keeps the unfiltered
 * set — the runtime is the enforcement point.
 */
export function filterClientToolNames(names: ReadonlySet<string>, availableTools: readonly string[] | undefined, excludedTools: readonly string[] | undefined): ReadonlySet<string> {
	if (!availableTools && !excludedTools) {
		return names;
	}
	const matches = (patterns: readonly string[], name: string) => {
		const sdkName = toSdkClientToolName(name);
		return patterns.some(pattern =>
			pattern === name ||
			pattern === sdkName ||
			pattern === `custom:${name}` ||
			pattern === `custom:${sdkName}` ||
			pattern === 'custom:*'
		);
	};
	const result = new Set<string>();
	for (const name of names) {
		const allowed = !availableTools || matches(availableTools, name);
		if (allowed && !(excludedTools && matches(excludedTools, name))) {
			result.add(name);
		}
	}
	return result;
}

/** Maps Agent Host reference names to the names registered with the SDK. */
export function toSdkToolFilterPatterns(patterns: readonly string[] | undefined): string[] | undefined {
	if (!patterns) {
		return undefined;
	}
	return [...new Set(patterns.map(pattern => {
		if (pattern === CLIENT_TOOL_SEARCH_REFERENCE_NAME) {
			return toSdkClientToolName(pattern);
		}
		if (pattern === `custom:${CLIENT_TOOL_SEARCH_REFERENCE_NAME}`) {
			return `custom:${toSdkClientToolName(CLIENT_TOOL_SEARCH_REFERENCE_NAME)}`;
		}
		return pattern;
	}))];
}

export interface ICopilotSessionRuntime {
	readonly cancellationToken?: CancellationToken;
	readonly setApprovalPolicy?: (resolved: Parameters<typeof getCopilotApprovalPolicy>[0], bridged: ManagedSettingsPermissions) => void;
	/**
	 * The permission mode the session opens in, resolved under the approval policy {@link setApprovalPolicy}
	 * just received. `undefined` opens without one: a new session in the runtime's default mode, a resumed one in
	 * its restored mode. The runtime may refuse the mode, so the opened session's result decides what was applied.
	 */
	readonly resolveInitialPermissionMode?: () => PermissionMode | undefined;
	readonly onSessionEvent?: (event: SessionEvent) => void;
	/** Chat channel that owns this session's turns, used to attribute terminal claims. */
	readonly chatUri: URI;
	/** The owner session this launch is configured for; the chat's owner can change later, which relaunches at the next turn boundary. */
	readonly launchOwner: URI;
	/** The sandbox policy to pass when the SDK session opens; `undefined` when the launch applies it another way. */
	getLaunchSandboxConfig(isResume: boolean, requestExtensions?: boolean): SandboxConfig | undefined;
	/** Applies the launch-time sandbox policy and diagnostics before the SDK session is attached. */
	applyLaunchSandbox(session: CopilotSession, isResume: boolean): Promise<void>;
	handlePermissionRequest(request: PermissionRequest, invocation?: Parameters<PermissionHandler>[1]): Promise<PermissionRequestResult | AttributedPermissionResult>;
	handleExitPlanModeRequest(request: ExitPlanModeRequest, invocation: { sessionId: string }): Promise<ExitPlanModeResult>;
	handleUserInputRequest(request: UserInputRequest, invocation: UserInputInvocation): Promise<UserInputResponse>;
	handleElicitationRequest(context: ElicitationContext): Promise<ElicitationHandlerResult>;
	handleShellAuthenticationRequest(request: ShellAuthenticationRequest, invocation: ShellAuthenticationInvocation): Promise<ShellAuthenticationResponse>;
	/**
	 * Takes over the launch-time Connector reconciliation, which settles after the launch returns. The promise does
	 * not reject; it resolves to the session's Connector-owned servers, or `undefined` when they are unavailable.
	 */
	adoptLaunchConnectorReconcile(reconcile: Promise<ICopilotConnectorServers | undefined>): void;
	handleMcpAuthRequest(request: McpAuthRequest, context: McpAuthContext): Promise<McpAuthResponse>;
	requestUnsandboxedCommandConfirmation(request: IUnsandboxedCommandConfirmationRequest): Promise<boolean>;
	handlePreToolUse(input: PreToolUseHookInput): Promise<PreToolUseHookOutput>;
	handlePostToolUse(input: PostToolUseHookInput): Promise<PostToolUseHookOutput>;
	handlePostToolUseFailure(input: PostToolUseFailureHookInput): PostToolUseFailureHookOutput | undefined;
	handleUserPromptSubmitted(): { readonly additionalContext: string } | undefined;
	/** Shows a launch-time wait, such as slow managed settings, as the activity of the chat that owns this session; `undefined` clears it. */
	readonly reportManagedSettingsActivity?: CopilotManagedSettingsActivityReporter;
	/**
	 * Creates the SDK tools for the session's client tools. `hostToolNames` are
	 * implemented by the host instead; `withheldToolNames` are not offered to
	 * the model at all.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	createClientSdkTools(toolSearchActive: boolean, hostToolNames?: ReadonlySet<string>, withheldToolNames?: ReadonlySet<string>): Tool<any>[];
	configureClientTools?(configuration: ICopilotClientToolConfiguration): void;
	/**
	 * Whether the system message this launch resolved gets the progress-update guidance when its experiment
	 * enables it: the family-aliased model is GPT or Auto, and no prompt override replaces the registry.
	 * Independent of the experiment arm, so both arms report the same exposure.
	 */
	setProgressUpdatesPromptEligible?(eligible: boolean): void;
	/**
	 * Whether this launch enabled Copilot Memory with the placement following its configuration default, so the
	 * memory placement experiment applies to it. Independent of the experiment arm, so both arms report the same exposure.
	 */
	setMemoryModeEligible?(eligible: boolean): void;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	createServerSdkTools(toolSearchActive?: boolean): Tool<any>[];
	/** Tools that let the agent ask the user to turn on Computer Use; empty unless the runtime has it and it is off. */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	createComputerUseActivationTools?(): Promise<Tool<any>[]>;
	/** The model router check tool; empty unless routers are on. */
	createModelRouterTools?(): Tool<unknown>[];
	reloadExtensions(): Promise<void>;
}

export interface ICopilotSessionLauncher {
	/**
	 * Creates an unowned SDK session wrapper. The caller is responsible for
	 * registering or disposing the returned wrapper.
	 */
	launch(plan: CopilotSessionLaunchPlan, runtime: ICopilotSessionRuntime): Promise<CopilotSessionWrapper>;

	/**
	 * Resolves the BYOK providers and models that a session launched now would
	 * register (see {@link synthesizeByokSessionConfig}). Empty when BYOK is gated
	 * off or the renderer reports no BYOK models.
	 */
	resolveByokSessionConfig(sessionId: string): Promise<ICopilotByokSessionConfig>;
}

type CopilotSessionClient = Pick<CopilotClient, 'createSession' | 'resumeSession' | 'deleteSession'> & {
	readonly rpc: Pick<CopilotClient['rpc'], 'account' | 'sandbox' | 'managedSettings'> & Partial<Pick<CopilotClient['rpc'], 'mcp'>>;
};

interface ICopilotSessionLaunchBase {
	readonly workspace?: CopilotWorkspace;
	readonly virtualSessionFs?: CopilotVirtualSessionFs;
	readonly virtualWorkspaceClientId?: () => string | undefined;
	readonly client: CopilotSessionClient;
	readonly sessionId: string;
	/** Release-aligned SDK root injected into extension subprocesses for this client residency. */
	readonly extensionSdkPath?: string;
	/** Whether this launch is for a transient session that skips durable-only provider work. */
	readonly isEphemeral?: boolean;
	/**
	 * Whether the owning chat surface is scoped to editing a single file, so
	 * blanket shell auto-approvals must not apply. See
	 * {@link IAgentCreateChatOptions.hasScopedEditSurface}.
	 */
	readonly hasScopedEditSurface?: boolean;
	/** Whether the owning chat surface is an inline chat. See {@link IAgentCreateChatOptions.isInlineChatSurface}. */
	readonly isInlineChatSurface?: boolean;
	readonly workingDirectory: URI | undefined;
	/**
	 * The additional working directories beyond the primary process root
	 * ({@link workingDirectory} = index 0). These are the peer roots of a
	 * multi-root session's ordered set — the directories the agent should be
	 * granted tool access to in addition to its process cwd. Empty (or absent)
	 * for a single-root session. Passed through so the SDK can register them as
	 * extra accessible roots once that surface is available; the process still
	 * launches in {@link workingDirectory}.
	 */
	readonly additionalDirectories?: readonly URI[];
	readonly resolvedAgentName: string | undefined;
	readonly snapshot: IActiveClientSnapshot;
	/** Root-configured MCP servers disabled by the owning session's resolved customization state. */
	readonly disabledRootMcpServers?: readonly string[];
	/**
	 * Live, long-lived registry of every active client's tool contributions.
	 * Read at tool-call stamp time so a window reload (new `clientId`,
	 * identical tools) stamps subsequent client tool calls with the current
	 * owning id rather than the one frozen into {@link snapshot} at creation,
	 * and so a tool call is attributed to whichever client contributed it.
	 */
	readonly activeClientToolSet: ActiveClientToolSet;
	readonly shellManager: ShellManager | undefined;
	readonly githubCredentials: CopilotGitHubSessionCredentials;
	/** Whether `/copilot_internal/user` reports the GitHub account of {@link githubCredentials} as internal, once it answers. */
	readonly internalAccount?: () => Promise<boolean>;
	/** The Microsoft account the session signs in with instead of {@link githubCredentials}; the SDK takes no such credential when opening a session. */
	readonly accountContext?: Extract<CopilotAccountContext, { kind: 'ready' }>;
	/** Receives launch stage timing for the turn that triggered this launch, if any. */
	readonly stageRecorder?: IAgentProviderSendStageRecorder;
	/** The on-device model provider installed on {@link client} when the user opted in: replaceable direct-selection rows and turn attribution. */
	readonly localModelProvider?: ILocalModelProvider;
	/**
	 * The provider and model of the registered model source serving `selectedModel`, if any, replaced as a whole on
	 * every sync. A source that is going away serves only a session running a turn on it.
	 */
	readonly modelSources?: (selectedModel: string | undefined, hasActiveTurn: boolean) => ILocalModelSessionConfigContribution;
	readonly availableModels?: () => readonly IAgentModelInfo[];
	readonly modelPolicyModels?: () => readonly IAgentModelInfo[];
	/** The Auto tiers this chat's catalog accepts: a scoped caller's own catalog, else the host-wide one. */
	readonly autoTierSupport?: () => IAutoModeTierSupport;
	readonly managedSettingsResolver?: CopilotManagedSettingsResolver;

	/**
	 * Whether this is a workspace-less session. Threaded into the
	 * prompt context so the resolved system message gets the scratch/repoless
	 * variant. Named to match the `workspaceless` marker used throughout the AH
	 * layer (session `_meta`, stored metadata) that this value flows from.
	 */
	readonly workspaceless?: boolean;
	/**
	 * The repository whose trust {@link workingDirectory} inherits when it is
	 * the worktree Agent Host created for this session on its first send. The
	 * client trusts such a worktree only once the session reports it, which is
	 * after the SDK session is created, so the launch applies the inheritance
	 * itself (see `resolveAgentHostSessionTrustFolders`).
	 */
	readonly worktreeRepository?: URI;
}

export interface ICopilotCreateSessionLaunchPlan extends ICopilotSessionLaunchBase {
	readonly kind: 'create';
	readonly model: ModelSelection | undefined;
	readonly longContextWindow?: number;
	readonly freeLongContext?: boolean;
}

export interface ICopilotResumeSessionLaunchPlan extends ICopilotSessionLaunchBase {
	readonly kind: 'resume';
	readonly workingDirectory: URI;
	/**
	 * Whether the resumed session keeps the permission mode the runtime restored, because the host takes its
	 * approvals from the runtime: an imported chat another client drove.
	 */
	readonly keepsRestoredPermissionMode?: boolean;
	readonly fallback: {
		readonly model: ModelSelection | undefined;
		readonly longContextWindow?: number;
		readonly freeLongContext?: boolean;
	};
}

export type CopilotSessionLaunchPlan = ICopilotCreateSessionLaunchPlan | ICopilotResumeSessionLaunchPlan;

function getNativeAgentSelection(plan: CopilotSessionLaunchPlan): AgentCustomization | undefined {
	return plan.snapshot.nativeAgents?.find(agent => agent.id === plan.resolvedAgentName);
}

/** How the chat surface that created a chat's owning session scopes its runtime. */
export type CopilotChatSurface = Pick<ICopilotSessionLaunchBase, 'hasScopedEditSurface' | 'isInlineChatSurface'>;

/**
 * The trust an SDK session grants its working directory, forwarding
 * VS Code's Workspace Trust to the Copilot runtime so it loads the folder's
 * repository configuration (such as `enabledPlugins`): `'session'` when the
 * folder is trusted, otherwise `undefined` (no grant). Never `'user'`, which
 * persists into the runtime's own configuration where VS Code cannot revoke
 * it. Workspace-less (scratch) and non-`file` working directories get no
 * grant.
 */
export function getCopilotWorkingDirectoryTrust(plan: Pick<CopilotSessionLaunchPlan, 'workingDirectory' | 'workspaceless' | 'worktreeRepository'>, trust: IAgentHostWorkspaceTrust | undefined): 'session' | undefined {
	const workingDirectory = plan.workingDirectory;
	if (!workingDirectory || plan.workspaceless || workingDirectory.scheme !== Schemas.file) {
		return undefined;
	}
	const trusted = isAgentHostWorkspaceTrusted(workingDirectory, trust)
		|| (plan.worktreeRepository !== undefined && isWorktreeUnderRepository(workingDirectory, plan.worktreeRepository) && isAgentHostWorkspaceTrusted(plan.worktreeRepository, trust));
	return trusted ? 'session' : undefined;
}

/**
 * Whether the hooks declared by custom agents run in a session. Their source folder is not always known (agents copied
 * from other locations, or taken from another chat), so they run only when every folder of the session is trusted.
 */
export function areCopilotCustomAgentHooksTrusted(plan: Pick<CopilotSessionLaunchPlan, 'workingDirectory' | 'workspaceless' | 'worktreeRepository' | 'additionalDirectories' | 'workspace'>, trust: IAgentHostWorkspaceTrust | undefined): boolean {
	if (plan.workspace?.kind === 'virtual') {
		return false;
	}
	if (plan.workingDirectory && !plan.workspaceless && getCopilotWorkingDirectoryTrust(plan, trust) === undefined) {
		return false;
	}
	return (plan.additionalDirectories ?? []).every(directory => isAgentHostWorkspaceTrusted(directory, trust));
}

/**
 * Whether VS Code's `chat.useHooks` setting lets Copilot sessions run hooks. When it does not, sessions launch without
 * repository hooks, custom agent hooks, the plugin hooks VS Code runs itself, and, through `enableHostHooks`, the user
 * and plugin hooks the runtime finds itself. Policy hooks and the hooks of plugins that managed policy requires still
 * run, as do VS Code's own SDK callbacks.
 */
export function areCopilotHooksEnabled(configurationService: Pick<IAgentConfigurationService, 'getRootValue'>): boolean {
	return configurationService.getRootValue(platformRootSchema, AgentHostHooksEnabledConfigKey) !== false;
}

/**
 * The working directory given to the runtime. A local folder is given by its real path: the runtime resolves
 * symbolic links itself, and the working-directory trust it grants applies to the path it was given, so a
 * folder opened through a link would otherwise lose its repository hooks. Trust is still decided on the
 * folder as opened in VS Code.
 */
export async function getCopilotRuntimeWorkingDirectory(plan: Pick<CopilotSessionLaunchPlan, 'workingDirectory' | 'virtualSessionFs'>): Promise<string | undefined> {
	if (plan.virtualSessionFs) {
		return plan.virtualSessionFs.pathMapper.rootSdkPath;
	}
	const workingDirectory = plan.workingDirectory;
	if (workingDirectory?.scheme !== Schemas.file) {
		return workingDirectory?.fsPath;
	}
	try {
		return await Promises.realpath(workingDirectory.fsPath, { strict: true });
	} catch {
		return workingDirectory.fsPath;
	}
}

export function resolveCopilotSessionManagedSettings(plan: CopilotSessionLaunchPlan, token = CancellationToken.None, reportActivity?: CopilotManagedSettingsActivityReporter) {
	const workingDirectory = plan.workspace?.kind === 'virtual' ? undefined : plan.workingDirectory?.fsPath;
	return plan.managedSettingsResolver
		? plan.managedSettingsResolver.resolve(plan.client.rpc.managedSettings, plan.githubCredentials.token, workingDirectory, token, reportActivity)
		: resolveCopilotManagedSettings(plan.client.rpc.managedSettings, plan.githubCredentials.token, COPILOT_MANAGED_SETTINGS_TIMEOUT_MS, workingDirectory, token);
}

export function isCopilotReasoningEffort(value: unknown): value is AgentHostReasoningEffort {
	return ReasoningEfforts.some(reasoningEffort => reasoningEffort === value);
}

function isContextTier(value: unknown): value is ContextTier {
	return modelContextTiers.some(contextTier => contextTier === value);
}

function getEffectiveModelAndOmitted(originalModel: ModelSelection | undefined, policy: CopilotManagedModelPolicy | undefined): [ModelSelection | undefined, boolean] {
	const effectiveModel = policy ? omitCopilotManagedModelDefaults(originalModel, policy) : originalModel;
	const omittedContextDefault = originalModel?.config?.[ContextSizeConfigKey] !== undefined && effectiveModel?.config?.[ContextSizeConfigKey] === undefined;
	return [effectiveModel, omittedContextDefault];
}

function getCopilotSdkErrorCode(err: unknown): number | undefined {
	if (typeof err !== 'object' || err === null) {
		return undefined;
	}
	const code = Object.getOwnPropertyDescriptor(err, 'code')?.value;
	return typeof code === 'number' ? code : undefined;
}

function getErrorMessage(err: unknown): string {
	if (err instanceof Error) {
		return err.message;
	}
	if (typeof err === 'object' && err !== null) {
		const message = Object.getOwnPropertyDescriptor(err, 'message')?.value;
		if (typeof message === 'string') {
			return message;
		}
	}
	return String(err);
}

/**
 * Messages from a failed Copilot SDK `session.resume` that positively indicate
 * the session has no events on disk, so there is no history to lose. Includes
 * the post-"Start Over" case, where `truncateChat` leaves zero events.
 */
const RESUMABLE_HISTORY_ABSENT_PATTERNS = [
	/\bSession not found\b/i,
	/\bno events\b/i,
	/\bempty session\b/i,
];

/**
 * Decide whether a Copilot SDK `resumeSession` failure should fall back to
 * `createSession({ sessionId })`, which presents the session as having no
 * history. Deliberately an allowlist: a fallback on an unrelated failure (a
 * transient `network fetch failed` is also `-32603`) discards a live session's
 * history and leaves it exposed to empty-session GC.
 */
function shouldCreateEmptySessionAfterResumeError(err: unknown): boolean {
	if (getCopilotSdkErrorCode(err) !== -32603) {
		return false;
	}

	const message = getErrorMessage(err);
	return RESUMABLE_HISTORY_ABSENT_PATTERNS.some(pattern => pattern.test(message));
}

function isCustomAgentNotFoundError(err: unknown): boolean {
	return getCopilotSdkErrorCode(err) === -32603 && /\bCustom agent '.+' not found\b/i.test(getErrorMessage(err));
}

/**
 * Resolves the reasoning effort: a recognized override level wins over the
 * model picker's thinking level; an unrecognized override is ignored (degrades
 * to the picker). Validation is against the known effort levels only — the
 * caller/operator is responsible for choosing a level the model supports.
 */
export function getCopilotReasoningEffort(model: ModelSelection | undefined, effortOverride?: string): NonNullable<CreateSessionOptions['inference']>['reasoningEffort'] {
	if (isCopilotReasoningEffort(effortOverride)) {
		return toSdkReasoningEffort(effortOverride);
	}
	const thinkingLevel = model?.config?.[ThinkingLevelConfigKey] ?? model?.config?.[CopilotReasoningEffortConfigKey];
	return isCopilotReasoningEffort(thinkingLevel) ? toSdkReasoningEffort(thinkingLevel) : undefined;
}

/** Log label for a session's model; a session may have none (server-side "Auto"). */
function describeModelId(model: ModelSelection | undefined): string {
	return model?.id ?? '(no model)';
}

/**
 * The configured reasoning-effort override alone, with no picker fallback.
 * Keyed by the un-aliased model id, falling back to the `*` entry; `undefined`
 * means no override is configured.
 */
export function resolveConfiguredReasoningEffortOverride(model: ModelSelection | undefined, configurationService: Pick<IAgentConfigurationService, 'getRootValue'>, logService: ILogService, sessionId: string): NonNullable<CreateSessionOptions['inference']>['reasoningEffort'] {
	const overrides = configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ModelCapabilityOverrides);
	const effort = resolveModelCapabilityOverrideField(overrides, model?.id, 'reasoningEffort', isCopilotReasoningEffort, value => {
		logService.warn(`[Copilot:${sessionId}] Ignoring invalid reasoning-effort override '${value}' for '${describeModelId(model)}'; expected one of [${ReasoningEfforts.join(', ')}]`);
	});
	if (effort !== undefined) {
		logService.info(`[Copilot:${sessionId}] Applying reasoning-effort override '${effort}' for '${describeModelId(model)}'`);
		return toSdkReasoningEffort(effort);
	}
	return undefined;
}

/**
 * The configured override over the picker's thinking level. Shared by the
 * launcher and `CopilotAgent._changeModel` so both resolve it the same way,
 * encoded for the runtime with {@link toRuntimeReasoningEffort}.
 */
export function resolveCopilotReasoningEffort(model: ModelSelection | undefined, configurationService: Pick<IAgentConfigurationService, 'getRootValue'>, logService: ILogService, sessionId: string): NonNullable<CreateSessionOptions['inference']>['reasoningEffort'] {
	return toRuntimeReasoningEffort(model, resolveConfiguredReasoningEffortOverride(model, configurationService, logService, sessionId) ?? getCopilotReasoningEffort(model));
}

/**
 * Encodes a resolved effort for the runtime. An on-device row's Off (`none`) is sent as `minimal`: the runtime sends no
 * `reasoning_effort` for `none`, which an `enable_thinking` template would read as on; the handler maps `minimal` to
 * `enable_thinking: false`. Everything else is unchanged.
 */
export function toRuntimeReasoningEffort(model: ModelSelection | undefined, effort: NonNullable<CreateSessionOptions['inference']>['reasoningEffort']): NonNullable<CreateSessionOptions['inference']>['reasoningEffort'] {
	return isLocalModelSelectionId(model?.id) && (effort as string | undefined) === 'none' ? toSdkReasoningEffort('minimal') : effort;
}

/** Resolves the SDK's background compaction field for a launch plan. */
function resolveBackgroundCompactionThresholdForPlan(configurationService: Pick<IAgentConfigurationService, 'getRootValue'>, plan: CopilotSessionLaunchPlan, logService: ILogService, policy?: CopilotManagedModelPolicy): { backgroundCompactionThreshold?: number } {
	const isResume = plan.kind === 'resume';
	const effectivePlan = isResume ? plan.fallback : plan;
	// Resume restores the journaled tier, so the persisted selection is used as-is; only creation omits managed defaults.
	const [effectiveModel, omittedContextDefault] = isResume
		? [effectivePlan.model, false] as const
		: getEffectiveModelAndOmitted(effectivePlan.model, policy);
	const catalogModelId = effectiveModel?.id ?? effectivePlan.model?.id;
	const catalogModel = catalogModelId !== undefined ? plan.availableModels?.().find(model => model.id === catalogModelId) : undefined;
	const policyTier = !isResume && policy !== undefined && isCopilotManagedConcreteModel(effectiveModel, policy) ? policy.values?.contextTier : undefined;
	const effectiveWindow = resolveBackgroundCompactionEffectiveWindow(effectiveModel, catalogModel, effectivePlan, policyTier !== undefined && isContextTier(policyTier) ? policyTier : undefined, omittedContextDefault);
	const threshold = normalizeBackgroundCompactionThreshold(configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.BackgroundCompactionThreshold));
	if (threshold === undefined) {
		return {};
	}
	const ratio = toBackgroundCompactionRatio(threshold, effectiveWindow);
	if (ratio === undefined) {
		logService.warn(`[Copilot:${plan.sessionId}] Skipping absolute background compaction threshold '${threshold}' without a known context window`);
		return {};
	}
	logService.info(`[Copilot:${plan.sessionId}] Applying background compaction threshold '${ratio}' (configured '${threshold}')`);
	return { backgroundCompactionThreshold: ratio };
}

/**
 * Resolves the window an absolute threshold is measured against.
 * The tier-selected window wins; without a selection, the catalog maximum is used.
 */
function resolveBackgroundCompactionEffectiveWindow(model: ModelSelection | undefined, catalogModel: Pick<IAgentModelInfo, 'maxPromptTokens' | 'maxContextWindow' | 'configSchema'> | undefined, plan: Pick<ICopilotCreateSessionLaunchPlan, 'longContextWindow' | 'freeLongContext'>, policyTier: ContextTier | undefined, omittedContextDefault?: boolean): number | undefined {
	const { longContextWindow, freeLongContext } = plan;
	const property = catalogModel?.configSchema?.properties?.[ContextSizeConfigKey];
	const catalogMax = catalogModel?.maxPromptTokens ?? catalogModel?.maxContextWindow ?? (typeof longContextWindow === 'number' && Number.isFinite(longContextWindow) && longContextWindow > 0 ? longContextWindow : undefined);

	let tier: ContextTier | undefined;
	if (!omittedContextDefault) {
		tier = getCopilotContextTier(model, longContextWindow, freeLongContext);
	}
	if (tier === undefined) {
		tier = policyTier;
	}
	if (tier !== undefined) {
		const tierSize = getContextSizeForTier(property, tier);
		if (typeof tierSize === 'number' && Number.isFinite(tierSize) && tierSize > 0) {
			// The long tier's budget is used directly; the default tier is capped by the catalog maximum.
			return tier === 'long_context' ? tierSize : catalogMax !== undefined ? Math.min(tierSize, catalogMax) : tierSize;
		}
		if (tier === 'long_context' && typeof longContextWindow === 'number' && Number.isFinite(longContextWindow) && longContextWindow > 0) {
			return longContextWindow;
		}
	}

	const contextSize = getModelContextSize(model);
	return contextSize !== undefined && catalogMax !== undefined ? Math.min(contextSize, catalogMax) : contextSize ?? catalogMax;
}

/**
 * Shape-checked only: the SDK deep-merges this over its own defaults and ignores
 * unrecognized keys, so field-level validation belongs at that boundary.
 */
function getModelCapabilitiesOverride(value: Record<string, unknown> | undefined, modelId: string, logService: ILogService, sessionId: string): ModelCapabilitiesOverride | undefined {
	if (value === undefined) {
		return undefined;
	}
	logService.info(`[Copilot:${sessionId}] Applying 'modelCapabilities' capability override for '${modelId}'`);
	return value as ModelCapabilitiesOverride;
}

/** The sources a bare `'*'` means; the SDK only accepts source-qualified wildcards. */
const TOOL_FILTER_SOURCE_WILDCARDS = ['builtin:*', 'mcp:*', 'custom:*'];

/**
 * The patterns in a tool-filter override, or `undefined` when the value is not a
 * list (a lone string reads as one entry). A bare `'*'` expands to the source
 * wildcards: the SDK throws on the bare form, and dropping it would turn
 * "exclude everything" into "exclude nothing". Pure, so the launcher and
 * {@link CopilotAgentSession} gate on the same set without duplicate logging.
 */
export function normalizeToolFilterPatterns(value: unknown): string[] | undefined {
	const list = typeof value === 'string' ? [value] : value;
	if (!isStringArray(list)) {
		return undefined;
	}
	// `[]` is preserved, not collapsed to "unset": an empty allowlist means "no
	// tools", and dropping it would enable every tool instead.
	return [...new Set(list.flatMap(pattern => pattern === '*' ? TOOL_FILTER_SOURCE_WILDCARDS : [pattern]))];
}

/**
 * {@link normalizeToolFilterPatterns} plus the launch-time log line. The field
 * resolver already rejected unusable values, so the input normalizes cleanly.
 */
function getToolFilterOverride(value: string | readonly string[] | undefined, field: string, modelId: string, logService: ILogService, sessionId: string): string[] | undefined {
	const patterns = value !== undefined ? normalizeToolFilterPatterns(value) : undefined;
	if (patterns !== undefined) {
		logService.info(`[Copilot:${sessionId}] Applying '${field}' capability override for '${modelId}': ${patterns.join(', ')}`);
	}
	return patterns;
}

export function getCopilotContextTier(model: ModelSelection | undefined, longContextWindow?: number, freeLongContext?: boolean): NonNullable<CreateSessionOptions['inference']>['contextTier'] {
	// Legacy persisted selections stored the resolved tier string directly under the deprecated key.
	const legacyTier = model?.config?.[ContextTierConfigKey];
	if (isContextTier(legacyTier)) {
		return legacyTier;
	}
	// The "Context Size" picker exposes numeric token-count enum values, so a current selection arrives
	// under `contextSize` as a token count. Map it to the SDK's two-valued tier using the model's
	// long-context window: only a selection that reaches that window opts into `long_context`. Without
	// the window (model exposes no picker, or the model list isn't loaded) leave the SDK on its default
	// tier.
	const contextSize = model?.config?.[ContextSizeConfigKey];
	if (contextSize === undefined) {
		// No selection: free long context defaults to the full window; other models stay on the SDK default tier.
		return freeLongContext ? 'long_context' : undefined;
	}
	const selectedWindow = Number(contextSize);
	if (!Number.isFinite(selectedWindow) || typeof longContextWindow !== 'number') {
		return undefined;
	}
	return selectedWindow >= longContextWindow ? 'long_context' : 'default';
}

/**
 * The Auto routing preference ("Optimize for"), when the chat's catalog offers that tier or its tiers are not known yet,
 * in which case the runtime validates it. Profiles left on concrete models are ignored.
 */
export function getCopilotAutoTier(model: ModelSelection | undefined, support = getAdvertisedAutoModeTierSupport()): string | undefined {
	if (!isAutoModel(model?.id)) {
		return undefined;
	}
	const tier = normalizeAutoModeTier(model?.config?.[AutoTierConfigKey] ?? model?.config?.[CopilotAutoTierConfigKey]);
	return isSupportedAutoModeTier(tier, support) ? tier : undefined;
}

/** Resolves the shared Auto override, leaving concrete models unchanged. `null` applies the override by leaving the tier to the runtime. */
function resolveConfiguredAutoTierOverride(model: ModelSelection | undefined, configurationService: Pick<IAgentConfigurationService, 'getRootValue'>, logService: ILogService, sessionId: string, support: IAutoModeTierSupport): string | null | undefined {
	if (model && !isAutoModel(model.id)) {
		return undefined;
	}
	const override = configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.AutoModeTierOverride);
	if (!override) {
		return undefined;
	}
	const tier = normalizeAutoModeTier(override);
	if (!isSupportedAutoModeTier(tier, support)) {
		logService.warn(`[Copilot:${sessionId}] Ignoring unsupported Auto "Optimize for" override '${override}'; expected one of [${getSupportedAutoModeTiers(support).join(', ')}]`);
		return undefined;
	}
	logService.info(`[Copilot:${sessionId}] Applying Auto "Optimize for" override '${tier}'`);
	return toFusionTier(tier, logService, sessionId, support) ?? null;
}

/** Fusion offers no Efficiency, so it runs as Fusion's default instead, when the provider accepts it. */
function toFusionTier(tier: string, logService: ILogService, sessionId: string, support: IAutoModeTierSupport): string | undefined {
	if (tier !== 'efficiency' || !isAutoAdvertisedAsFusion(support)) {
		return tier;
	}
	if (!isSupportedAutoModeTier(defaultAutoModeTier, support)) {
		logService.info(`[Copilot:${sessionId}] Leaving Auto "Optimize for" '${tier}' to the runtime's default, since Fusion offers no Efficiency and the provider does not accept '${defaultAutoModeTier}'`);
		return undefined;
	}
	logService.info(`[Copilot:${sessionId}] Using Fusion's '${defaultAutoModeTier}' in place of Auto "Optimize for" '${tier}'`);
	return defaultAutoModeTier;
}

/**
 * The tier inline chat, editor or terminal, runs Copilot Fusion at, whatever effort level the picker
 * holds, as latency matters more than routing depth there. Inline chat offers no Fusion effort level.
 * Matches the Copilot extension's inline chat tier.
 */
const InlineChatFusionAutoTier = 'fast';

/**
 * The tier inline chat runs Copilot Fusion at, or `undefined` when Auto is not presented as Fusion or the
 * provider does not accept the tier, in which case inline chat runs at the runtime's default.
 */
export function getInlineChatFusionAutoTier(support = getAdvertisedAutoModeTierSupport()): string | undefined {
	return isAutoAdvertisedAsFusion(support) && isSupportedAutoModeTier(InlineChatFusionAutoTier, support) ? InlineChatFusionAutoTier : undefined;
}

/**
 * Fusion's tier for inline chat, or `undefined` when the model is not Fusion. When the provider does not
 * accept the tier, `null` leaves the tier to the runtime rather than to a deeper saved effort level.
 */
function resolveInlineChatFusionAutoTier(model: ModelSelection | undefined, logService: ILogService, sessionId: string, support: IAutoModeTierSupport): string | null | undefined {
	if (!isAutoModel(model?.id) || !isAutoAdvertisedAsFusion(support)) {
		return undefined;
	}
	const tier = getInlineChatFusionAutoTier(support);
	if (tier === undefined) {
		logService.warn(`[Copilot:${sessionId}] Leaving inline chat on Fusion to the runtime's default, since the provider does not accept Fusion's '${InlineChatFusionAutoTier}' tier; expected one of [${getSupportedAutoModeTiers(support).join(', ')}]`);
		return null;
	}
	logService.info(`[Copilot:${sessionId}] Using Fusion's '${tier}' tier for inline chat`);
	return tier;
}

/**
 * Resolves the tiers that take precedence over the picker: the shared override, then inline chat's
 * Fusion tier. `null` leaves the tier to the runtime.
 */
function resolveForcedAutoTier(model: ModelSelection | undefined, configurationService: Pick<IAgentConfigurationService, 'getRootValue'>, logService: ILogService, sessionId: string, isInlineChat: boolean, support: IAutoModeTierSupport): string | null | undefined {
	const override = resolveConfiguredAutoTierOverride(model, configurationService, logService, sessionId, support);
	if (override !== undefined) {
		return override;
	}
	return isInlineChat ? resolveInlineChatFusionAutoTier(model, logService, sessionId, support) : undefined;
}

/**
 * Resolves the shared override first, then inline chat's Fusion tier, then the picker preference.
 * `isInlineChat` is the launch's {@link ICopilotSessionLaunchBase.isInlineChatSurface}, set for editor and terminal inline chat.
 * `support` is the chat's catalog's tiers: a scoped caller's own catalog, else the host-wide one.
 */
export function resolveCopilotAutoTier(model: ModelSelection | undefined, configurationService: Pick<IAgentConfigurationService, 'getRootValue'>, logService: ILogService, sessionId: string, isInlineChat = false, support = getAdvertisedAutoModeTierSupport()): string | undefined {
	const forced = resolveForcedAutoTier(model, configurationService, logService, sessionId, isInlineChat, support);
	if (forced !== undefined) {
		return forced ?? undefined;
	}
	// Inline chat offers no Fusion effort level, so until the provider's tiers are known, it runs at the runtime's
	// default rather than at a deeper saved preference.
	if (isInlineChat && !support.tiers) {
		return undefined;
	}
	const tier = getCopilotAutoTier(model, support);
	if (tier === undefined) {
		return undefined;
	}
	logService.info(`[Copilot:${sessionId}] Using Auto "Optimize for" preference '${tier}'`);
	return toFusionTier(tier, logService, sessionId, support);
}

/**
 * The CAPI session options an open call carries for a routing profile; omitting `capi` entirely, rather than sending an empty profile, leaves the runtime on its default routing.
 * A session that is signed in after it is opened carries none: its sign-in sets the profile.
 */
function toSdkCapiSessionOptions(autoTier: string | undefined, plan: Pick<CopilotSessionLaunchPlan, 'accountContext'>): Pick<NonNullable<CreateSessionOptions['github']>, 'capi'> {
	if (autoTier === undefined || plan.accountContext) {
		return {};
	}
	return { capi: { autoTier } };
}

/**
 * How long a resume waits for the renderer to report the BYOK model its session last ran on. A renderer reports its
 * BYOK models once its extensions registered them, seconds after a chat restored during startup begins resuming.
 */
const BYOK_MODEL_RESUME_WAIT_MS = 10_000;

/**
 * Resolve the BYOK provider/model session config for `sessionId` from the
 * renderer's active bridge. Returns empty — the session launches without BYOK
 * models — when BYOK is gated off (no active bridge), when the renderer reports
 * no BYOK models, or when enumeration fails; `startProxy` is invoked only once
 * at least one model is present.
 *
 * Each vendor maps to one `type: 'openai'` / `wireApi: 'responses'` provider
 * whose `baseUrl` points at the proxy and authenticates with the session-scoped
 * `Bearer <nonce>.<sessionId>`; each model is surfaced under the
 * provider-qualified selection id `vendor/[group/]id`, matching what the renderer's
 * `AgentHostByokLmHandler` resolves.
 *
 * Extracted from {@link CopilotSessionLauncher} so the synthesis and gating are
 * unit-testable without instantiating the launcher; the launcher passes a
 * `startProxy` thunk that memoizes the single shared proxy handle.
 */
export async function synthesizeByokSessionConfig(
	sessionId: string,
	bridgeRegistry: IByokLmBridgeRegistry,
	startProxy: () => Promise<IByokLmProxyHandle>,
	logService: ILogService,
): Promise<ICopilotByokSessionConfig> {
	// Surface the serving window's BYOK models. The registry does not union
	// windows' model sets — all serving windows expose the same set, so it picks
	// one (see `IByokLmBridgeRegistry`) and the proxy routes inference there.
	let byokModels: IByokLmModelInfo[];
	try {
		byokModels = [...bridgeRegistry.getModels()];
	} catch (err) {
		logService.warn(`[Copilot:${sessionId}] Failed to enumerate BYOK models from renderer bridges`, err);
		return {};
	}
	if (byokModels.length === 0) {
		return {};
	}
	// Deduplicate by group-qualified selection id (`vendor/[group/]id`). The same BYOK model can be
	// reported more than once — e.g. when two renderer bridges are transiently
	// serving during a window hand-off (continuing a chat into a new session) —
	// and the runtime rejects a session config with duplicate BYOK model
	// selection ids ("Duplicate BYOK model selection id ...").
	const seenSelectionIds = new Set<string>();
	byokModels = byokModels.filter(m => {
		const selectionId = `${m.vendor}/${getByokLmSelectionModelId(m)}`;
		if (seenSelectionIds.has(selectionId)) {
			return false;
		}
		seenSelectionIds.add(selectionId);
		return true;
	});
	// `startProxy` binds a local loopback listener — unlikely to fail, but it
	// must never break session materialization (which fires the cross-window
	// `sessionAdded` broadcast). Degrade to no BYOK config on failure.
	let handle: IByokLmProxyHandle;
	try {
		handle = await startProxy();
	} catch (err) {
		logService.warn(`[Copilot:${sessionId}] Failed to start BYOK loopback proxy`, err);
		return {};
	}
	const providers: NamedProviderConfig[] = [...new Set(byokModels.map(m => m.vendor))].map(vendor => ({
		name: vendor,
		type: 'openai',
		wireApi: 'responses',
		baseUrl: handle.providerBaseUrl(vendor),
		bearerToken: `${handle.nonce}.${sessionId}`,
	}));
	const models: ProviderModelConfig[] = byokModels.map(m => ({
		id: getByokLmSelectionModelId(m),
		provider: m.vendor,
		// Tool/prompt policy uses the canonical model, not the provider group's routing id.
		modelId: m.id,
		...(m.name !== undefined ? { name: m.name } : {}),
		...(m.maxContextWindowTokens !== undefined ? { maxContextWindowTokens: m.maxContextWindowTokens } : {}),
		...(m.maxPromptTokens !== undefined ? { maxPromptTokens: m.maxPromptTokens } : {}),
		...(m.maxOutputTokens !== undefined ? { maxOutputTokens: m.maxOutputTokens } : {}),
		// Without this the runtime treats the model as text-only and replaces
		// tool-result images (e.g. from the `view` tool) with a text receipt.
		...(m.supportsVision !== undefined ? { capabilities: { supports: { vision: m.supportsVision } } } : {}),
	}));
	return { providers, models };
}

/**
 * Merges the currently resolved BYOK config into the config already registered
 * on a live SDK session. Returns `undefined` when the merge changes nothing, so
 * callers can skip the `provider.sync` round-trip.
 *
 * The merge is additive: an entry in `current` replaces the registered entry
 * with the same provider name or `provider/id` selection id, and entries missing
 * from `current` are kept. The runtime deselects a model withdrawn from a live
 * session, and a renderer can transiently report an empty or partial model set
 * (e.g. while a window reloads), which must not silently change the session's model.
 */
export function mergeByokSessionConfig(applied: ICopilotByokSessionConfig, current: ICopilotByokSessionConfig): ICopilotByokSessionConfig | undefined {
	const providers = new Map((applied.providers ?? []).map(p => [p.name, p]));
	for (const provider of current.providers ?? []) {
		providers.set(provider.name, provider);
	}
	const models = new Map((applied.models ?? []).map(m => [`${m.provider}/${m.id}`, m]));
	for (const model of current.models ?? []) {
		models.set(`${model.provider}/${model.id}`, model);
	}
	const merged: ICopilotByokSessionConfig = { providers: [...providers.values()], models: [...models.values()] };
	const registered: ICopilotByokSessionConfig = { providers: applied.providers ?? [], models: applied.models ?? [] };
	return objectsEqual(merged, registered) ? undefined : merged;
}

// #region On-device model rows

/**
 * Drops every host-owned entry: the on-device sentinel provider's and registered model sources'.
 * Only their own contributions may register them, so they are replaced as a whole rather than merged.
 */
function withoutHostOwnedEntries(config: ICopilotByokSessionConfig): Required<ICopilotByokSessionConfig> {
	const isHostOwned = (provider: string) => provider === LOCAL_MODEL_SENTINEL_PROVIDER_NAME || isModelSourceProviderName(provider);
	return {
		providers: (config.providers ?? []).filter(provider => !isHostOwned(provider.name)),
		models: (config.models ?? []).filter(model => !isHostOwned(model.provider)),
	};
}

/**
 * The BYOK config a session launches with: the external BYOK config plus the on-device provider's contribution and
 * the registered model sources' (even when external BYOK is off).
 */
export function withLocalModelSessionConfig(byok: ICopilotByokSessionConfig, local: ILocalModelSessionConfigContribution | undefined, modelSources?: ILocalModelSessionConfigContribution): ICopilotByokSessionConfig {
	const hostOwned = [local, modelSources].filter((contribution): contribution is ILocalModelSessionConfigContribution => !!contribution && (contribution.providers.length > 0 || contribution.models.length > 0));
	if (hostOwned.length === 0) {
		return byok;
	}
	const external = withoutHostOwnedEntries(byok);
	return {
		providers: [...external.providers, ...hostOwned.flatMap(contribution => contribution.providers)],
		models: [...external.models, ...hostOwned.flatMap(contribution => contribution.models)],
	};
}

/**
 * The BYOK snapshot to sync onto a live session: external BYOK stays additive ({@link mergeByokSessionConfig}), while
 * on-device rows and registered model sources are replaced, so an uninstalled model's row, a removed source, or a
 * revoked credential is withdrawn. `undefined` when nothing changes.
 */
export function composeByokSessionConfig(applied: ICopilotByokSessionConfig, external: ICopilotByokSessionConfig, local: ILocalModelSessionConfigContribution | undefined, modelSources?: ILocalModelSessionConfigContribution): ICopilotByokSessionConfig | undefined {
	if (!local && !modelSources) {
		return mergeByokSessionConfig(applied, external);
	}
	const appliedExternal = withoutHostOwnedEntries(applied);
	const mergedExternal = mergeByokSessionConfig(appliedExternal, withoutHostOwnedEntries(external)) ?? appliedExternal;
	const composed: ICopilotByokSessionConfig = {
		providers: [...(mergedExternal.providers ?? []), ...(local?.providers ?? []), ...(modelSources?.providers ?? [])],
		models: [...(mergedExternal.models ?? []), ...(local?.models ?? []), ...(modelSources?.models ?? [])],
	};
	const registered: ICopilotByokSessionConfig = { providers: applied.providers ?? [], models: applied.models ?? [] };
	return objectsEqual(composed, registered) ? undefined : composed;
}

/**
 * Whether a session can open with `model` selected. A registered model source's model whose provider couldn't be
 * registered, e.g. while its credential is missing, opens unselected instead of resolving as another model; the
 * session then refuses turns until the model can be selected again.
 */
function isSelectableAtLaunch(model: string | undefined, config: ICopilotSessionConfig): boolean {
	return !model || !isModelSourceModelId(model) || registersModelSourceModel(config.inference ?? {}, model);
}

/**
 * The selection id of a direct-selection row, `vscode-on-device/<id>`. The runtime accepts the bare `<id>` in `setModel`
 * but resolves it as a CAPI model, so rows are only ever published and selected by this id.
 */
export function getLocalModelSelectionId(rowId: string): string {
	return `${LOCAL_MODEL_SENTINEL_PROVIDER_NAME}/${rowId}`;
}

/** Whether `modelId` is the selection id of a direct-selection (on-device) row. */
export function isLocalModelSelectionId(modelId: string | undefined): boolean {
	return !!modelId?.startsWith(`${LOCAL_MODEL_SENTINEL_PROVIDER_NAME}/`);
}

/** The family whose direct-selection row is `modelId` (a selection id), or `undefined`. */
export function findLocalModelDirectFamily(provider: Pick<ILocalModelProvider, 'getModelRows'> | undefined, modelId: string | undefined): string | undefined {
	if (!provider || !modelId) {
		return undefined;
	}
	return provider.getModelRows().find(row => getLocalModelSelectionId(row.id) === modelId)?.familyId;
}

// #endregion

function isManagedSandboxPolicyConflict(err: unknown): boolean {
	const data = isObject(err) ? (err as { readonly data?: unknown }).data : undefined;
	return (isObject(data) && (data as { readonly code?: unknown }).code === 'managed_sandbox_policy_conflict')
		|| (err instanceof Error && err.message.includes('Sandbox configuration update violates managed policy. Contact your administrator for more information.'));
}

/** Applies sandbox configuration, returning a reportable conflict when the runtime retains its policy. */
export async function applySandboxConfig(session: CopilotSessionWrapper['session'], sandboxConfig: SandboxConfig, sessionId: string, logService: ILogService, rejectPolicyConflicts = false, isSessionClosed?: () => boolean, sandboxSource?: string): Promise<{ applied: true } | { applied: false; message: string }> {
	try {
		const result = await session.rpc.options.update({
			permissions: {
				sandbox: sandboxConfig,
			},
		});
		if (!result.success) {
			throw new Error('Copilot SDK rejected sandbox config update');
		}
		logService.info(`[Copilot:${sessionId}] Applied SDK sandboxConfig via session.options.update (enabled=${sandboxConfig.enabled}, allowOutbound=${sandboxConfig.userPolicy?.network?.allowOutbound}, allowLocalNetwork=${sandboxConfig.userPolicy?.network?.allowLocalNetwork}, allowBypass=${sandboxConfig.allowBypass}${sandboxSource ? `, sandboxSource=${sandboxSource}` : ''})`);
		return { applied: true };
	} catch (err) {
		if (isSessionClosed?.()) {
			return { applied: false, message: getErrorMessage(err) };
		}
		if (!rejectPolicyConflicts && isManagedSandboxPolicyConflict(err)) {
			logService.warn(`[Copilot:${sessionId}] SDK sandboxConfig update conflicts with managed policy; continuing with the runtime's existing sandbox configuration`, err);
			return { applied: false, message: getErrorMessage(err) };
		}
		logService.warn(`[Copilot:${sessionId}] Failed to apply SDK sandboxConfig`, err);
		throw err;
	}
}

/**
 * Whether internal Copilot runtime session telemetry is enabled for a session.
 *
 * Evaluates the most restrictive level between `ITelemetryService` (which
 * captures process launch flags, environment variables, product telemetry
 * support, and monotonic ratcheting) and the root configuration's
 * `telemetryLevel` (which reflects connected clients before `AgentSideEffects`
 * updates `ITelemetryService`). When `telemetryService` is omitted (e.g. in
 * lightweight unit-test stubs), falls back to the root configuration alone.
 */
export function isCopilotSessionTelemetryEnabled(
	configurationService: Pick<IAgentConfigurationService, 'getRootValue'>,
	telemetryService?: Pick<ITelemetryService, 'telemetryLevel'>,
): boolean {
	const configuredLevel = agentHostConfigValueToTelemetryLevel(
		configurationService.getRootValue(platformRootSchema, AgentHostTelemetryLevelConfigKey),
	);
	const serviceLevel = telemetryService?.telemetryLevel ?? TelemetryLevel.USAGE;
	const effectiveLevel = configuredLevel !== undefined
		? Math.min(serviceLevel, configuredLevel)
		: serviceLevel;
	return effectiveLevel >= TelemetryLevel.USAGE;
}

/** Whether a Copilot session launched now runs canvases: canvases are enabled and the session is durable. */
export function isCopilotCanvasRuntimeEnabled(
	configurationService: Pick<IAgentConfigurationService, 'getRootValue'>,
	isEphemeral: boolean,
): boolean {
	return !isEphemeral && configurationService.getRootValue(platformRootSchema, AgentHostCanvasesEnabledConfigKey) === true;
}

export class CopilotSessionLauncher implements ICopilotSessionLauncher {

	/**
	 * Memoized handle for the single shared BYOK loopback proxy, started lazily
	 * on the first session launch that surfaces BYOK models (see
	 * {@link synthesizeByokSessionConfig}). Held as a promise so concurrent
	 * launches share one bind. Released and cleared by
	 * {@link disposeByokProxyHandle} when the owning Copilot client/runtime is
	 * stopped, so the next start mints a fresh nonce.
	 */
	private _byokProxyHandle: Promise<IByokLmProxyHandle> | undefined;
	private readonly _runtimeExecutionSubagentSessions = new WeakSet<CopilotSession>();

	constructor(
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostManagedSettingsService private readonly _managedSettingsService: IAgentHostManagedSettingsService,
		@IAgentHostTerminalManager private readonly _terminalManager: IAgentHostTerminalManager,
		@ILogService private readonly _logService: ILogService,
		@IFileService private readonly _fileService: IFileService,
		@IByokLmProxyService private readonly _byokLmProxyService: IByokLmProxyService,
		@IByokLmBridgeRegistry private readonly _byokLmBridgeRegistry: IByokLmBridgeRegistry,
		@IAgentHostOTelService private readonly _otelService: IAgentHostOTelService,
		@IAgentHostSessionOpenTelemetry private readonly _sessionOpenTelemetry: IAgentHostSessionOpenTelemetry,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
		@ICopilotAccountService private readonly _accountService: ICopilotAccountService,
	) { }

	async createCustomizationPolicySession(client: CopilotClient, sessionId: string, workingDirectory: string, githubCredentials: CopilotGitHubSessionCredentials, githubHostUri: string): Promise<CopilotSession> {
		const discovered = await client.rpc.mcp.discover({
			workingDirectory,
			includeEffectiveSource: false,
		});
		const disabledMcpServers = [...new Set([
			...discovered.servers.map(server => server.name),
			'github-mcp-server',
		])].sort();
		const copilotConnectorsEnabled = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpConnectorsEnabledConfigKey) === true;
		const enableSessionTelemetry = isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService);
		const session = await client.createSession({
			sessionId,
			clientName: AGENT_HOST_COPILOT_CLIENT_NAME,
			github: {
				...(enableSessionTelemetry ? {} : { telemetryEnabled: false }),
				fetchManagedSettings: true,
				...githubCredentials.sdkSessionOptions,
			},
			workingDirectory,
			enableConfigDiscovery: true,
			skills: { enabled: true },
			instructions: { skipCustomInstructions: true },
			extensions: { enabled: false },
			canvases: { requestRenderer: false },
			mcp: { enableApps: false, oauthTokenStorage: 'in-memory', disabledServers: disabledMcpServers },
			state: { enableCrossSessionStore: false, infiniteSessions: { enabled: false }, memory: { enabled: false } },
			git: { enableHostGitOperations: false },
			tools: { availableTools: [], excludedTools: ['builtin:*', 'mcp:*', 'custom:*'] },
			policy: { managedSettings: { permissions: this._managedSettingsService.policy.get().permissions } },
			experiments: {
				flags: {
					...catalogInstallationFeatureFlags,
					CONNECTORS: copilotConnectorsEnabled,
					TGREP: false,
					CONTENT_EXCLUSION: true,
					...(copilotConnectorsEnabled ? { MANAGED_MCP_SERVERS: true } : {}),
				},
			},
		});
		try {
			const token = githubCredentials.token;
			if (token) {
				const result = await session.rpc.gitHubAuth.setCredentials({
					credentials: { type: 'token', host: githubHostUri, token },
				});
				if (!result.success) {
					throw new Error(localize('copilot.customizationPolicyAuthenticationFailed', "The customization policy session could not apply GitHub authentication."));
				}
				if (result.copilotUserResolved === false) {
					this._logService.warn(`[Copilot] Hidden customization policy session ${session.sessionId} applied GitHub credentials without resolved Copilot user metadata`);
				}
			}
		} catch (error) {
			try {
				await session.disconnect();
			} catch (cleanupError) {
				this._logService.debug(`[Copilot] Failed to disconnect customization policy session after authentication setup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
			}
			try {
				await client.deleteSession(session.sessionId);
			} catch (cleanupError) {
				this._logService.debug(`[Copilot] Failed to delete customization policy session after authentication setup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
			}
			throw error;
		}
		this._logService.info('[Copilot] Created hidden customization policy session');
		return session;
	}

	async launch(plan: CopilotSessionLaunchPlan, runtime: ICopilotSessionRuntime): Promise<CopilotSessionWrapper> {
		if (plan.workspace?.kind === 'virtual' && !plan.virtualSessionFs) {
			throw new Error('Virtual Copilot sessions require an editor-backed filesystem provider');
		}
		this._logService.info(`[Copilot:${plan.sessionId}] Preparing SDK session: kind=${plan.kind}, configuration=${runtime.launchOwner.toString()}, chat=${runtime.chatUri.toString()}`);
		let managedSettingsResolved = false;
		plan.stageRecorder?.mark('config');
		const built = await this._buildSessionConfig(plan, runtime, () => { managedSettingsResolved = true; });
		if (runtime.cancellationToken?.isCancellationRequested) {
			throw new CancellationError();
		}
		if (plan.accountContext && this._accountService.state.get() !== plan.accountContext) {
			throw new CancellationError();
		}
		const modelPolicy = built.modelPolicy;
		// Applied during construction so MCP servers start sandboxed; the launch apply below still repeats it for runtimes without open-time support.
		const sandbox = runtime.getLaunchSandboxConfig(plan.kind === 'resume', built.config.extensions?.enabled);
		const config: ICopilotSessionConfig = { ...built.config, permissions: { ...built.config.permissions, sandbox } };
		if (config.extensions?.enabled && sandbox?.enabled) {
			const directory = getCopilotExtensionDataDirectory(this._copilotHomeService.home).fsPath;
			if (sandbox.userPolicy?.filesystem?.readwritePaths?.includes(directory)) {
				// The sandbox can write inside this directory but cannot create it in the protected parent.
				await mkdir(directory, { recursive: true, mode: 0o700 });
			}
		}
		plan.stageRecorder?.mark('create');
		const sandboxConfig = async (session: CopilotSessionWrapper['session']) => {
			if (!managedSettingsResolved) {
				this._logService.error(`[Copilot:${plan.sessionId}] Copilot runtime did not report its resolved managed settings; continuing with available sandbox configuration`);
			}
			await runtime.applyLaunchSandbox(session, plan.kind === 'resume');
		};
		if (plan.kind === 'create') {
			return this._createSession(plan, config, sandboxConfig, runtime, modelPolicy, built.customAgentHooksEnabled, built.hooksEnabled);
		}

		let fallbackPlan = plan;
		let fallbackConfig: ICopilotSessionConfig = config;
		const session = AgentSession.uri('copilotcli', plan.sessionId);
		try {
			const raw = await this._resumeSession(session, plan, config);
			return this._finalizeSession(raw, sandboxConfig, plan, plan.fallback.model?.id, config, runtime, built.customAgentHooksEnabled, built.hooksEnabled, undefined, built.resumeAutoTier);
		} catch (err) {
			let resumeError = err;
			const errCode = getCopilotSdkErrorCode(resumeError);
			const errMsg = getErrorMessage(resumeError);
			this._logService.warn(`[Copilot:${plan.sessionId}] SDK resumeSession failed: code=${errCode}, message=${errMsg}`);
			if (plan.resolvedAgentName && !getNativeAgentSelection(plan) && isCustomAgentNotFoundError(resumeError)) {
				fallbackPlan = { ...plan, resolvedAgentName: undefined };
				fallbackConfig = { ...config, agents: { ...config.agents, selected: undefined } };
				this._logService.warn(`[Copilot:${plan.sessionId}] Stored custom agent '${plan.resolvedAgentName}' was not found; retrying resume without a custom agent`);
				try {
					const raw = await this._resumeSession(session, fallbackPlan, fallbackConfig);
					return this._finalizeSession(raw, sandboxConfig, fallbackPlan, fallbackPlan.fallback.model?.id, fallbackConfig, runtime, built.customAgentHooksEnabled, built.hooksEnabled, undefined, built.resumeAutoTier);
				} catch (retryErr) {
					resumeError = retryErr;
					this._logService.warn(`[Copilot:${plan.sessionId}] SDK resumeSession without custom agent failed: code=${getCopilotSdkErrorCode(retryErr)}, message=${getErrorMessage(retryErr)}`);
				}
			}
			// Only a session with no events on disk may fall back to creating a
			// fresh one under the same ID (seeding model & working directory
			// from stored metadata); every other failure propagates.
			if (!shouldCreateEmptySessionAfterResumeError(resumeError)) {
				this._logService.warn(`[Copilot:${plan.sessionId}] Resume failure does not indicate an empty session; surfacing it instead of replacing the session with an empty one`);
				throw resumeError;
			}

			this._logService.warn(`[Copilot:${plan.sessionId}] Resume reported no session history; falling back to createSession with same ID`);
			const createPlan: ICopilotCreateSessionLaunchPlan = {
				...fallbackPlan,
				kind: 'create',
				model: fallbackPlan.fallback.model,
				longContextWindow: fallbackPlan.fallback.longContextWindow,
				freeLongContext: fallbackPlan.fallback.freeLongContext,
			};
			// The config was built for resume, so recompute the threshold for the create plan:
			// creation can omit a managed default and apply a different tier than the restored selection names.
			const fallbackCreateConfig: ICopilotSessionConfig = {
				...fallbackConfig,
				state: {
					...fallbackConfig.state,
					infiniteSessions: { enabled: true, ...resolveBackgroundCompactionThresholdForPlan(this._configurationService, createPlan, this._logService, modelPolicy) },
				},
			};
			const wrapper = await this._createSession(createPlan, fallbackCreateConfig, sandboxConfig, runtime, modelPolicy, built.customAgentHooksEnabled, built.hooksEnabled);
			this._sessionOpenTelemetry.sdkResumeFallbackCreated(session);
			this._logService.info(`[Copilot:${plan.sessionId}] Fallback createSession succeeded`);
			return wrapper;
		}
	}

	private async _resumeSession(session: URI, plan: ICopilotResumeSessionLaunchPlan, config: ICopilotSessionConfig): Promise<CopilotSessionWrapper['session']> {
		const attemptId = generateUuid();
		const stopWatch = new StopWatch();
		let outcome = 'error';
		this._logService.info(`[Copilot:${plan.sessionId}] SDK resumeSession started: attemptId=${attemptId}`);
		try {
			const raw = await this._sessionOpenTelemetry.withSdkResume(
				session,
				() => this._withTraceContext(plan.sessionId, () => this._openWithSandboxConfig(plan.sessionId, config, openConfig => plan.client.resumeSession(plan.sessionId, { ...openConfig, ...this._eagerDiagnostics() }))),
			);
			outcome = 'success';
			return raw;
		} finally {
			this._logService.info(`[Copilot:${plan.sessionId}] SDK resumeSession settled: attemptId=${attemptId}, outcome=${outcome}, elapsedMs=${Math.round(stopWatch.elapsed())}`);
		}
	}

	/**
	 * Captures MCP diagnostics from launch while the host logs at Debug or Trace, so startup
	 * traffic is retained before any client subscribes. Live sessions reapply the effective
	 * level through `CopilotMcpServerLogs` once their wrapper is set.
	 */
	private _eagerDiagnostics(): Pick<CreateSessionOptions, 'diagnostics'> {
		const level = getEagerMcpDiagnosticLevel(this._logService.getLevel());
		return level ? { diagnostics: { sources: { mcp: { level } } } } : {};
	}

	private _withTraceContext<T>(sessionId: string, fn: () => T): T {
		const sessionUri = AgentSession.uri('copilotcli', sessionId).toString();
		return this._otelService.withTraceContext(this._otelService.getSessionTraceContext(sessionId, sessionUri), fn);
	}

	/** Opens the SDK session, reopening without the open-time sandbox policy when managed policy rejects it; the launch apply then handles the conflict as before. */
	private async _openWithSandboxConfig<T>(sessionId: string, config: ICopilotSessionConfig, open: (config: ICopilotSessionConfig) => Promise<T>): Promise<T> {
		try {
			return await open(config);
		} catch (err) {
			if (!config.permissions?.sandbox || !isManagedSandboxPolicyConflict(err)) {
				throw err;
			}
			this._logService.warn(`[Copilot:${sessionId}] Open-time sandboxConfig conflicts with managed policy; reopening without it`, err);
			return open({ ...config, permissions: { ...config.permissions, sandbox: undefined } });
		}
	}

	private async _createSession(plan: ICopilotCreateSessionLaunchPlan, config: ICopilotSessionConfig, sandboxConfig: (session: CopilotSessionWrapper['session']) => Promise<void>, runtime: ICopilotSessionRuntime, policy: CopilotManagedModelPolicy | undefined, customAgentHooksEnabled: boolean, hooksEnabled: boolean): Promise<CopilotSessionWrapper> {
		const [model, omittedContextDefault] = getEffectiveModelAndOmitted(plan.model, policy);
		const workspaceTrust = this._configurationService.getRootValue(platformRootSchema, AgentHostWorkspaceTrustConfigKey);
		const trustWorkingDirectory = getCopilotWorkingDirectoryTrust(plan, workspaceTrust);
		if (trustWorkingDirectory && plan.workingDirectory) {
			const inheritedFrom = plan.worktreeRepository && !isAgentHostWorkspaceTrusted(plan.workingDirectory, workspaceTrust) ? `, inherited from worktree repository ${plan.worktreeRepository.fsPath}` : '';
			this._logService.info(`[Copilot:${plan.sessionId}] Granting the runtime '${trustWorkingDirectory}' trust for trusted working directory ${plan.workingDirectory.fsPath}${inheritedFrom}`);
		}
		const workingDirectory = await getCopilotRuntimeWorkingDirectory(plan);
		const autoTier = resolveCopilotAutoTier(model, this._configurationService, this._logService, plan.sessionId, plan.isInlineChatSurface === true, plan.autoTierSupport?.());
		const raw = await this._withTraceContext(plan.sessionId, () => this._openWithSandboxConfig(plan.sessionId, config, openConfig => plan.client.createSession({
			...openConfig,
			...this._eagerDiagnostics(),
			sessionId: plan.sessionId,
			model: isSelectableAtLaunch(plan.model?.id, config) ? plan.model?.id : undefined,
			inference: {
				...openConfig.inference,
				reasoningEffort: resolveCopilotReasoningEffort(model, this._configurationService, this._logService, plan.sessionId) ?? getModelSourceDefaultReasoningEffort(model?.id, openConfig.inference ?? {}),
				contextTier: omittedContextDefault ? undefined : getCopilotContextTier(model, plan.longContextWindow, plan.freeLongContext),
			},
			// The SDK caches instruction discovery across sessions; refresh it for every new chat.
			instructions: { ...openConfig.instructions, refreshCustomInstructions: true },
			github: {
				...openConfig.github,
				...toSdkCapiSessionOptions(autoTier, plan),
			},
			...(trustWorkingDirectory ? { filesystem: { ...openConfig.filesystem, trustWorkingDirectory } } : {}),
			workingDirectory,
		})));
		if (plan.accountContext) {
			try {
				await this._signIn(raw, plan.client, plan.accountContext, runtime, plan.model?.id, autoTier);
			} catch (error) {
				// A new conversation has no history to keep, so one that cannot be signed in is removed.
				await raw.disconnect().catch(cleanupError => this._logService.error(`[Copilot:${plan.sessionId}] Failed to disconnect unauthenticated session`, cleanupError));
				await plan.client.deleteSession(plan.sessionId).catch(cleanupError => this._logService.error(`[Copilot:${plan.sessionId}] Failed to delete unauthenticated session`, cleanupError));
				throw error;
			}
		}
		return this._finalizeSession(raw, sandboxConfig, plan, plan.model?.id, config, runtime, customAgentHooksEnabled, hooksEnabled, trustWorkingDirectory);
	}

	private async _finalizeSession(raw: CopilotSessionWrapper['session'], sandboxConfig: (session: CopilotSessionWrapper['session']) => Promise<void>, plan: CopilotSessionLaunchPlan, modelId: string | undefined, config: ICopilotSessionConfig, runtime: ICopilotSessionRuntime, customAgentHooksEnabled: boolean, hooksEnabled: boolean, trustWorkingDirectory?: NonNullable<CreateSessionOptions['filesystem']>['trustWorkingDirectory'], resumeAutoTier?: string | null): Promise<CopilotSessionWrapper> {
		plan.stageRecorder?.mark('finalize');
		try {
			if (plan.kind === 'resume' && config.workingDirectory && !plan.virtualSessionFs) {
				const workspaceTrust = this._configurationService.getRootValue(platformRootSchema, AgentHostWorkspaceTrustConfigKey);
				if (getCopilotWorkingDirectoryTrust(plan, workspaceTrust)) {
					// Resume has no trust option; apply session trust before restoring canvases.
					try {
						const { success } = await raw.rpc.permissions.folderTrust.addSessionTrusted({ path: config.workingDirectory });
						if (success) {
							trustWorkingDirectory = 'session';
						} else {
							this._logService.warn(`[Copilot:${plan.sessionId}] Runtime declined session folder trust on resume`);
						}
					} catch (error) {
						this._logService.warn(`[Copilot:${plan.sessionId}] Failed to apply session folder trust on resume`, error);
					}
				}
			}
			if (plan.kind === 'resume' && plan.accountContext) {
				// TODO: Remove once the SDK takes the Microsoft account when opening a session: github/copilot-agent-runtime#40998. The runtime keeps the sign-in only with the open session, so a reopened one has none. Its history is kept if this fails.
				await this._signIn(raw, plan.client, plan.accountContext, runtime, modelId, resumeAutoTier);
			}
			// Avoid unpublished lazy-discovery events blocking native OTel: github/copilot-agent-runtime#27963.
			await raw.rpc.agent.list();
			const nativeAgent = getNativeAgentSelection(plan);
			if (nativeAgent) {
				await raw.rpc.agent.select({ name: nativeAgent.id });
			}
			await sandboxConfig(raw);
			await this._configureExecutionSubagentTool(raw, config);
			if (plan.accountContext && this._accountService.state.get() !== plan.accountContext) {
				throw new CancellationError();
			}
		} catch (err) {
			// Nothing owns `raw` until it is wrapped below, so a fail-closed launch has
			// to disconnect it here or the runtime keeps an orphaned session alive.
			await raw.disconnect().catch(() => { /* best-effort teardown */ });
			throw err;
		}
		// TODO: Remove this post-launch update once the SDK exposes verbosity in CreateSessionOptions.
		if (isGpt56Model(modelId)) {
			await this._applyVerbosity(raw, 'medium', plan.sessionId);
		}
		if (resumeAutoTier === null) {
			await this._resetAutoTier(raw, plan.sessionId);
		}
		const nextActionPrediction = await this._askForNextActionPrediction(raw, plan.sessionId);
		if (this._configurationService.getRootValue(platformRootSchema, AgentHostMcpConnectorsEnabledConfigKey) === true) {
			// Reconciliation restarts the session's Connector MCP servers and resolves only after their remote handshake,
			// which takes seconds. Opening a session must not wait for it; the session orders later work after it.
			runtime.adoptLaunchConnectorReconcile(reconcileCopilotConnectors(raw, this._logService).then(result => result.connectorServers, error => {
				this._logService.warn(`[Copilot:${plan.sessionId}] Connector MCP reconciliation failed unexpectedly`, error);
				return undefined;
			}));
		}
		const wrapper = new CopilotSessionWrapper(raw, config.canvases?.requestRenderer === true, {
			providers: config.inference?.providers && [...config.inference.providers],
			models: config.inference?.models && [...config.inference.models],
		}, config.tools.imageGeneration.enabled, config.tools.imageGeneration.watermark, trustWorkingDirectory, customAgentHooksEnabled, hooksEnabled, config.github?.telemetryEnabled !== false, config.experiments?.flags?.MCP_SKILLS === true, config.experiments?.flags?.CONNECTORS === true, this._logService);
		wrapper.launchNextActionPrediction = nextActionPrediction;
		return wrapper;
	}

	private async _configureExecutionSubagentTool(session: CopilotSessionWrapper['session'], config: ResumeSessionOptions): Promise<boolean> {
		if (!config.tools?.definitions?.some(tool => tool.name === 'executionSubagent')) {
			return false;
		}
		// Resolve before handing the session to its first turn: runtime assignments
		// and model availability, not the VS Code default, decide which tool wins.
		let hasRuntimeExecutionSubagent = this._runtimeExecutionSubagentSessions.has(session);
		try {
			if (!hasRuntimeExecutionSubagent) {
				const { tools } = await session.rpc.tools.getBuiltinDescriptors({});
				hasRuntimeExecutionSubagent = tools.some(tool => tool.name === 'execution_subagent');
			}
		} catch (err) {
			this._logService.warn(`[Copilot:${session.sessionId}] Could not resolve runtime tool catalog; keeping extension execution tool`, err);
			return false;
		}
		if (hasRuntimeExecutionSubagent) {
			this._runtimeExecutionSubagentSessions.add(session);
			config.tools.definitions = config.tools.definitions.filter(tool => tool.name !== 'executionSubagent');
			await session.setTools([...config.tools.definitions]);
			return true;
		}
		return false;
	}

	/**
	 * Signs a session in to its Microsoft account, then sets its Auto tier: the runtime checks a tier against the account's models, so the open call cannot carry it.
	 * An open session takes a tier only while its model is Auto, so a launch that names no model sets none; the tier arrives with the model.
	 * TODO: Remove once the SDK takes the Microsoft account when opening a session: github/copilot-agent-runtime#40998.
	 */
	private async _signIn(session: CopilotSessionWrapper['session'], client: CopilotSessionLaunchPlan['client'], accountContext: NonNullable<CopilotSessionLaunchPlan['accountContext']>, runtime: ICopilotSessionRuntime, modelId: string | undefined, autoTier: string | null | undefined): Promise<void> {
		await this._accountService.authenticateSession(session, client, accountContext, runtime.cancellationToken ?? CancellationToken.None);
		if (autoTier && isAutoModel(modelId)) {
			const result = await session.setAutoTier(autoTier);
			this._logService.info(`[Copilot:${session.sessionId}] Set Auto "Optimize for" preference '${autoTier}' after sign-in: status=${result.status}`);
		}
	}

	/** Returns a resumed session's Auto routing to the provider's default, which a resume config cannot express. */
	private async _resetAutoTier(session: CopilotSessionWrapper['session'], sessionId: string): Promise<void> {
		try {
			const result = await session.setAutoTier(null);
			this._logService.info(`[Copilot:${sessionId}] Returned Auto routing to the provider's default: status=${result.status}`);
		} catch (err) {
			this._logService.warn(`[Copilot:${sessionId}] Failed to return Auto routing to the provider's default`, err);
		}
	}

	private async _askForNextActionPrediction(session: CopilotSessionWrapper['session'], sessionId: string): Promise<NextActionPredictionOptions | undefined> {
		const nextActionPrediction = nextActionPredictionOptions(key => this._configurationService.getRootValue(platformRootSchema, key));
		try {
			if ((await session.rpc.options.update({ execution: { nextActionPrediction } })).success) {
				return nextActionPrediction;
			}
			this._logService.warn(`[Copilot:${sessionId}] The runtime did not take Next Action Prediction's options`);
		} catch (err) {
			this._logService.warn(`[Copilot:${sessionId}] Failed to apply Next Action Prediction's options`, err);
		}
		return undefined;
	}

	/** Sets output verbosity after session creation. */
	private async _applyVerbosity(session: CopilotSessionWrapper['session'], verbosity: Verbosity, sessionId: string): Promise<void> {
		try {
			await session.rpc.options.update({
				inference: {
					verbosity: verbosity,
				},
			});
			this._logService.info(`[Copilot:${sessionId}] Applied '${verbosity}' verbosity`);
		} catch (err) {
			this._logService.warn(`[Copilot:${sessionId}] Failed to apply '${verbosity}' verbosity`, err);
		}
	}

	/**
	 * Launcher-bound wrapper over {@link synthesizeByokSessionConfig}: supplies the
	 * active bridge registry and a `startProxy` thunk that memoizes the single
	 * shared proxy handle for this launcher (started lazily on first use).
	 */
	resolveByokSessionConfig(sessionId: string): Promise<ICopilotByokSessionConfig> {
		const rootConfigValue = this._configurationService.getRootValue(platformRootSchema, AgentHostByokModelsEnabledConfigKey);
		const { enabled, trace } = resolveByokLmEnablement(rootConfigValue);
		this._logService.trace(`[Copilot:${sessionId}] BYOK session configuration ${trace}`);
		if (!enabled) {
			return Promise.resolve({});
		}
		return synthesizeByokSessionConfig(sessionId, this._byokLmBridgeRegistry, () => {
			if (!this._byokProxyHandle) {
				this._byokProxyHandle = this._byokLmProxyService.start();
			}
			return this._byokProxyHandle;
		}, this._logService);
	}

	/**
	 * The external BYOK config a session launches with. The runtime refuses to resume a session whose model is a
	 * BYOK model the resume does not register, and a chat restored during startup resumes before the renderer has
	 * reported its BYOK models — so a resume first waits for the model its session last ran on. A model the
	 * renderer does not report in time is left out, and the runtime then reports it as no longer registered.
	 */
	private async _resolveLaunchByokSessionConfig(plan: CopilotSessionLaunchPlan, token: CancellationToken): Promise<ICopilotByokSessionConfig> {
		const modelId = plan.kind === 'resume' ? plan.fallback.model?.id : undefined;
		// A registered model source's model is the agent's own, which the renderer never reports.
		const awaitsModel = modelId !== undefined && isByokLmAgentModelId(modelId) && !isLocalModelSelectionId(modelId) && !isModelSourceModelId(modelId)
			&& resolveByokLmEnablement(this._configurationService.getRootValue(platformRootSchema, AgentHostByokModelsEnabledConfigKey)).enabled;
		if (awaitsModel && !await this._byokLmBridgeRegistry.whenModelAvailable(modelId, BYOK_MODEL_RESUME_WAIT_MS, token) && !token.isCancellationRequested) {
			this._logService.warn(`[Copilot:${plan.sessionId}] The renderer did not report BYOK model '${modelId}' within ${BYOK_MODEL_RESUME_WAIT_MS}ms; resuming without it`);
		}
		return this.resolveByokSessionConfig(plan.sessionId);
	}

	/**
	 * Release the memoized BYOK loopback proxy handle (if any) and clear it so
	 * the next session launch mints a fresh nonce. Idempotent.
	 *
	 * **Ownership invariant.** The caller MUST stop the Copilot client/runtime
	 * subprocess before invoking this: disposing the handle drops the proxy's
	 * refcount and may rebind it on a different port/nonce, so a still-running
	 * subprocess would silently lose its endpoint — see {@link IByokLmProxyHandle}.
	 * Invoked from `CopilotAgent._stopClient` / `CopilotAgent.shutdown` after the
	 * client has stopped.
	 */
	async disposeByokProxyHandle(): Promise<void> {
		const handle = this._byokProxyHandle;
		this._byokProxyHandle = undefined;
		if (!handle) {
			return;
		}
		try {
			(await handle).dispose();
		} catch {
			// The lazy `start()` rejected; there is nothing to release.
		}
	}

	/**
	 * Builds the SDK session config. `resumeAutoTier` is the Auto tier a resume forces; `null` leaves routing to the
	 * runtime: a resume config cannot clear the journaled tier, so the launch clears it once the session is open.
	 */
	private async _buildSessionConfig(plan: CopilotSessionLaunchPlan, runtime: ICopilotSessionRuntime, onManagedSettingsResolved: () => void): Promise<{ config: ICopilotSessionConfig; modelPolicy: CopilotManagedModelPolicy | undefined; resumeAutoTier: string | null | undefined; customAgentHooksEnabled: boolean; hooksEnabled: boolean }> {
		const plugins = plan.snapshot.plugins;
		const canvasRuntimeEnabled = isCopilotCanvasRuntimeEnabled(this._configurationService, plan.isEphemeral === true);
		if (canvasRuntimeEnabled && !plan.extensionSdkPath) {
			throw new Error(`Extension SDK path is unavailable for canvas-enabled Copilot session '${plan.sessionId}'`);
		}
		// Synthesize BYOK provider/model config (empty when BYOK is gated off or the
		// renderer reports no BYOK models), merged into the returned config so both
		// createSession and resumeSession advertise the models to the runtime.
		// Throwaway chat surfaces skip memory, like the other heavyweight features they omit.
		const memoryEnabled = !plan.isEphemeral;
		const localMemoryEnabled = plan.workspace?.kind !== 'virtual' && memoryEnabled && this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.LocalMemory) === true;
		const memoryUserPromptMode = memoryEnabled && this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.MemoryMode) === 'user-prompt';
		// The mode is fixed with the SDK config, so the experiment's provenance must be too.
		runtime.setMemoryModeEligible?.(memoryEnabled && this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.MemoryModeDefaultControlled) === true);
		const searchSubagentEnabled = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SearchSubagent) === true;
		const copilotConnectorsEnabled = this._configurationService.getRootValue(platformRootSchema, AgentHostMcpConnectorsEnabledConfigKey) === true;
		const securityReviewSecretDetectionEnabled = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.SecurityReviewSecretDetection) === true;
		const programmaticToolCallingEnabled = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ProgrammaticToolCalling) === true;
		const codeReviewAgentEnabled = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.CodeReviewAgent) === true;
		const hydraFusionHistoryScoringEnabled = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.HydraFusionHistoryScoring) === true;
		const indexedSearchEnabled = plan.workspace?.kind !== 'virtual' && this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.IndexedSearch) !== false;
		const nextActionPredictionStaffFlag = this._configurationService.getRootValue(platformRootSchema, AgentHostNextActionPredictionEnabledConfigKey) === true && await plan.internalAccount?.() === true;
		// The runtime defaults CONNECTORS on, so the VS Code rollout gate must explicitly disable it.
		const featureFlags = {
			AUTO_APPROVAL: true,
			...catalogInstallationFeatureFlags,
			CONNECTORS: copilotConnectorsEnabled,
			MCP_SKILLS: this._configurationService.getRootValue(platformRootSchema, AgentHostMcpSkillsEnabledConfigKey) !== false,
			TGREP: indexedSearchEnabled,
			CONTENT_EXCLUSION: true,
			// The runtime defaults this on, enrolling each session's repository in Blackbird's semantic index.
			// Keep it off until Blackbird is ready for that load.
			BLACKBIRD_AUTO_INDEX: false,
			// Attached long-lived services prevent the runtime from reaching session idle.
			DETACH_LONG_LIVED_SERVICES: true,
			// When on, the runtime uses the in-repo memory store instead of cloud memory.
			// Always explicit so only the VS Code opt-in can switch the store.
			[COPILOT_LOCAL_MEMORY_FEATURE_FLAG]: localMemoryEnabled,
			...(copilotConnectorsEnabled ? { MANAGED_MCP_SERVERS: true } : {}),
			// Auto's service-provided tiers decide whether HydraFusion is offered, so the runtime always supports it,
			// with v2 plans and the committed root reported to CAPI as `previous_turn` so it can keep the root model across turns.
			HYDRAFUSION: true,
			HYDRAFUSION_ROLLOUT: true,
			HYDRAFUSION_INTERRUPTED_COMMIT: true,
			// A staged Fusion phase streams its output, which the session shows under that phase; the runtime defaults this off for non-CLI hosts.
			HYDRAFUSION_STAGED_STREAMING: true,
			// Offers the runtime's client-side `run_program` tool, which takes precedence over hosted programmatic tool calling,
			// with instructions on when a program beats direct tool calls.
			...(programmaticToolCallingEnabled ? { CLIENT_SIDE_PROGRAMMATIC_TOOL_CALLING: true, CLIENT_SIDE_PTC_GUIDANCE: true } : {}),
			// Runs the fine-tuned secret detection model in /security-review. Always explicit, so runtime
			// defaults cannot turn it on without the VS Code opt-in.
			SECURITY_REVIEW_FINE_TUNED_MODEL: securityReviewSecretDetectionEnabled,
			// Hands /review off to the runtime's built-in `code-review:main` agent. Always explicit, so the
			// runtime's own rollout cannot change /review in VS Code without the VS Code setting.
			CODE_REVIEW_PLUGIN: codeReviewAgentEnabled,
			// Next Action Prediction's runtime flag is on only for staff, and an SDK host never applies staff mode, so the VS Code
			// setting turns it on for an internal account. Left out otherwise, so a user's own runtime opt-in still applies.
			// The runtime's ExP value still wins over it.
			...(nextActionPredictionStaffFlag ? { NEXT_ACTION_PREDICTION: true } : {}),
			HYDRAFUSION_PLAN_V2: true,
			HYDRAFUSION_STICKY_ROOT: true,
			// Sends recent user messages to CAPI so HydraFusion scores short follow-ups in context. The runtime
			// skips its own ExP fetch when VS Code supplies assignments, so this is always explicit and only the
			// VS Code setting (and its experiment) can turn it on.
			HYDRAFUSION_HISTORY_SCORING: hydraFusionHistoryScoringEnabled,
		};
		const enableCustomTerminalTool = plan.workspace?.kind !== 'virtual' && process.platform !== 'win32' && this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.EnableCustomTerminalTool) === true;
		let shellToolsPromise: ReturnType<typeof createShellTools> | Promise<[]> = Promise.resolve([]);
		if (enableCustomTerminalTool) {
			if (!plan.shellManager) {
				throw new Error(`ShellManager is required to launch Copilot session '${plan.sessionId}'`);
			}
			shellToolsPromise = createShellTools(plan.shellManager, runtime.chatUri, this._terminalManager, this._logService, request => runtime.requestUnsandboxedCommandConfirmation(request));
		}
		// Rely on the SDK to discover skills and other plugin resources from
		// `pluginDirectories`. Agents are projected explicitly because the SDK treats an
		// explicit `customAgents` array as the complete catalog, and VS Code always adds its
		// built-in agents there.
		// Hooks without an on-disk plugin directory are projected explicitly below.
		const pluginsWithoutDirs = plan.workspace?.kind === 'virtual' ? [] : plugins.filter(p => !p.pluginDir || p.pluginDir.scheme !== Schemas.file);
		// An ephemeral session skips the explicit enumeration (and its file I/O). The SDK can
		// still discover agents from `pluginDirectories`; suppressing that too would also drop
		// skills and instructions, so it is left alone.
		// Custom agents run on the model they name, without routing, so a router is never one of their models.
		const availableModelIds = new Set(plan.availableModels?.().filter(model => !isModelRouterModelId(model.id)).map(model => model.id));
		// Repository hooks, including those declared by the folder's own custom agents, run only in trusted folders.
		const workspaceTrust = this._configurationService.getRootValue(platformRootSchema, AgentHostWorkspaceTrustConfigKey);
		const hooksEnabled = areCopilotHooksEnabled(this._configurationService);
		const repositoryHooksEnabled = hooksEnabled && plan.workspace?.kind !== 'virtual' && getCopilotWorkingDirectoryTrust(plan, workspaceTrust) !== undefined;
		if (hooksEnabled && plan.workspace?.kind !== 'virtual' && plan.workingDirectory && !plan.workspaceless && !repositoryHooksEnabled) {
			this._logService.info(`[Copilot:${plan.sessionId}] Repository hooks disabled because working directory is not trusted (workspaceTrust: ${workspaceTrust ? `enabled=${workspaceTrust.enabled}, trustedUris=${workspaceTrust.trustedUris.length}` : 'absent'})`);
		}
		const customAgentHooksEnabled = areCopilotCustomAgentHooksTrusted(plan, workspaceTrust);
		const handoffsEnabled = this._configurationService.getRootValue(platformRootSchema, AgentHostHandoffsEnabledConfigKey) === true;
		const customAgentsPromise = plan.isEphemeral || plan.workspace?.kind === 'virtual' ? Promise.resolve([]) : toSdkCustomAgents(getCopilotCustomAgents(plan.snapshot), this._fileService, availableModelIds, undefined, hooksEnabled && customAgentHooksEnabled, handoffsEnabled);
		const byokPromise = this._resolveLaunchByokSessionConfig(plan, runtime.cancellationToken ?? CancellationToken.None);
		const computerUseToolsPromise = plan.isEphemeral ? Promise.resolve([]) : runtime.createComputerUseActivationTools?.() ?? Promise.resolve([]);
		const pluginDirectoriesPromise = Promise.all(coalesce((plan.workspace?.kind === 'virtual' ? [] : plugins).map(p => p.pluginDir))
			.filter(directory => directory.scheme === Schemas.file).map(async directory => {
				try {
					if ((await this._fileService.resolve(directory)).isDirectory) {
						return directory.fsPath;
					}
				} catch (error) {
					const result = toFileOperationResult(error);
					if (result !== FileOperationResult.FILE_NOT_FOUND && result !== FileOperationResult.FILE_NOT_DIRECTORY) {
						throw error;
					}
				}
				this._logService.warn(`[Copilot:${plan.sessionId}] Skipping unavailable plugin directory: ${directory.fsPath}`);
				return undefined;
			}));
		// These are independent, so resolve them concurrently rather than paying each in turn.
		const [externalByok, shellTools, pluginCustomAgents, computerUseTools, pluginDirectories] = await Promise.all([byokPromise, shellToolsPromise, customAgentsPromise, computerUseToolsPromise, pluginDirectoriesPromise]);
		if (externalByok.models?.length) {
			// The provider base URL carries the proxy's host:port, which correlates a
			// session with its `ByokLmProxyService` bind when reading logs.
			this._logService.info(`[Copilot:${plan.sessionId}] Wired ${externalByok.models.length} BYOK model(s) across ${externalByok.providers?.length ?? 0} provider(s) via loopback proxy ${externalByok.providers?.[0]?.baseUrl}`);
		}
		// On-device direct-selection rows are added outside the BYOK gate.
		const localModelConfig = plan.localModelProvider?.contributeSessionConfig();
		if (localModelConfig?.models.length) {
			this._logService.info(`[Copilot:${plan.sessionId}] Wired ${localModelConfig.models.length} on-device model row(s)`);
		}
		const launchModelId = plan.kind === 'create' ? plan.model?.id : plan.fallback.model?.id;
		let modelSourceConfig = plan.modelSources?.(launchModelId, false);
		if (modelSourceConfig?.models.length) {
			this._logService.info(`[Copilot:${plan.sessionId}] Wired the selected model of a registered model source`);
		} else if (plan.kind === 'resume' && launchModelId && isModelSourceModelId(launchModelId)) {
			// The runtime can't resume a session on a model whose provider isn't registered.
			modelSourceConfig = getModelSourcePlaceholder(launchModelId);
			this._logService.info(`[Copilot:${plan.sessionId}] Resuming on a placeholder for the selected model, whose model source is unavailable`);
		}
		const byok = withLocalModelSessionConfig(externalByok, localModelConfig, modelSourceConfig);
		const skillDirectories = toSdkSkillDirectories(pluginsWithoutDirs.flatMap(p => p.skills));
		const instructionDirectories = toSdkInstructionDirectories([
			...plugins.flatMap(p => p.instructions),
			...plan.snapshot.additionalRootInstructions,
		]);
		const model = plan.kind === 'create' ? plan.model : plan.fallback.model;
		// A resumed session keeps its journaled Auto tier unless a tier takes precedence over the picker.
		const resumeAutoTier = plan.kind === 'resume' ? resolveForcedAutoTier(model, this._configurationService, this._logService, plan.sessionId, plan.isInlineChatSurface === true, plan.autoTierSupport?.() ?? getAdvertisedAutoModeTierSupport()) : undefined;
		// Keyed by the real, un-aliased model id; a model-less "Auto" session
		// matches the `*` entry only.
		const capabilityOverrides = this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ModelCapabilityOverrides);
		const modelId = describeModelId(model);
		const modelFamily = resolveModelCapabilityOverrideField(capabilityOverrides, model?.id, 'family', (value): value is string => normalizeModelFamilyAlias(value) !== undefined, value => {
			const description = typeof value === 'string' ? JSON.stringify(value.slice(0, 40)) : typeof value;
			this._logService.warn(`[Copilot:${plan.sessionId}] Ignoring invalid 'family' capability override ${description} for '${modelId}'; expected a model id of at most 128 characters`);
		});
		// Re-applied on every launch and resume, but NOT on a mid-session model
		// change: a session keeps the filters of the model it launched with.
		const availableToolsOverride = resolveModelCapabilityOverrideField(capabilityOverrides, model?.id, 'availableTools', (value): value is string | readonly string[] => normalizeToolFilterPatterns(value) !== undefined, () => {
			this._logService.warn(`[Copilot:${plan.sessionId}] Ignoring unusable 'availableTools' capability override for '${modelId}'; expected an array of tool patterns`);
		});
		const excludedToolsOverride = resolveModelCapabilityOverrideField(capabilityOverrides, model?.id, 'excludedTools', (value): value is string | readonly string[] => normalizeToolFilterPatterns(value) !== undefined, () => {
			this._logService.warn(`[Copilot:${plan.sessionId}] Ignoring unusable 'excludedTools' capability override for '${modelId}'; expected an array of tool patterns`);
		});
		const availableTools = getToolFilterOverride(availableToolsOverride, 'availableTools', modelId, this._logService, plan.sessionId);
		const excludedTools = getToolFilterOverride(excludedToolsOverride, 'excludedTools', modelId, this._logService, plan.sessionId);
		// Allow-list by default: a runtime built-in that is not in the host's list stays off until adopted.
		// `run_program` is adopted only for the opt-in; an explicit per-model filter still decides on its own.
		const sdkAvailableTools = toSdkToolFilterPatterns(availableTools) ?? [
			...COPILOT_DEFAULT_AVAILABLE_TOOLS,
			...(programmaticToolCallingEnabled ? [`builtin:${PROGRAMMATIC_TOOL_CALLING_TOOL_NAME}`] : []),
		];
		const configuredSdkExcludedTools = [
			...(toSdkToolFilterPatterns(excludedTools) ?? []),
			// Keep dynamic workflows disabled until Agent Host support is validated.
			'builtin:run_dynamic_workflow',
			'builtin:dynamic_workflows_manage',
			// Disable the runtime's `semantic_code_search` in favor of our own
			// `semantic_search` client tool. The runtime tool is remote-only (no
			// local chunking/embedding or external ingest), and the CLI is still
			// A/B testing its prompt variations and deferred-loading strategies.
			// Revisit (possibly via our own A/B experiment) in a future iteration.
			`builtin:${CopilotToolName.SemanticCodeSearch}`,
			// Keep the runtime's search subagent disabled until it is validated in the Agent Host.
			...(searchSubagentEnabled ? [] : [`builtin:${CopilotToolName.SearchCodeSubagent}`]),
			...(plan.isEphemeral ? EPHEMERAL_DISABLED_COPILOT_TOOLS : []),
			...(plan.workspace?.kind === 'virtual' ? [
				...['bash', 'read_bash', 'write_bash', 'stop_bash', 'list_bash', 'bash_shutdown',
					'powershell', 'read_powershell', 'write_powershell', 'stop_powershell', 'list_powershell', 'powershell_shutdown',
					'local_shell', 'grep', 'rg', 'glob'].map(name => `builtin:${name}`),
				'custom:copilot_findFiles', 'custom:copilot_findTextInFiles',
			] : []),
		];
		const modelCapabilitiesOverride = resolveModelCapabilityOverrideField(capabilityOverrides, model?.id, 'modelCapabilities', (value): value is Record<string, unknown> => isObject(value), () => {
			this._logService.warn(`[Copilot:${plan.sessionId}] Ignoring invalid 'modelCapabilities' capability override for '${modelId}'; expected an object`);
		});
		const modelCapabilities = getModelCapabilitiesOverride(modelCapabilitiesOverride, modelId, this._logService, plan.sessionId);
		const promptOverrideString = resolveModelCapabilityOverrideField(capabilityOverrides, model?.id, 'promptOverrideString', (value): value is string => typeof value === 'string', () => {
			this._logService.warn(`[Copilot:${plan.sessionId}] Ignoring invalid 'promptOverrideString' capability override for '${modelId}'; expected a string`);
		});
		const promptOverrideFile = resolveModelCapabilityOverrideField(capabilityOverrides, model?.id, 'promptOverrideFile', (value): value is string => typeof value === 'string', () => {
			this._logService.warn(`[Copilot:${plan.sessionId}] Ignoring invalid 'promptOverrideFile' capability override for '${modelId}'; expected a string`);
		});
		// Host-side routing only — the prompt contributor below. The wire model
		// stays the selected one, so the session still runs on the real model
		// with the aliased family's prompt and tool profile.
		const effectiveModel = modelFamily ? { ...model, id: modelFamily } : model;
		if (modelFamily) {
			this._logService.info(`[Copilot:${plan.sessionId}] Model capability override: routing prompt for '${describeModelId(model)}' as family '${modelFamily}'`);
		}
		// The client's tool-search choice is not gated on the session's model. The runtime decides per request for the
		// model that serves it (native, generic, or none), whereas `enabled: false` disables it for every model, including
		// subagents that inherit this session's tool set on a smaller-context model.
		// A registered model source's model gets tool search too, but only once its tools exceed what OpenAI-compatible
		// APIs accept: the runtime sends a model source's model every tool, and has no tool limit of its own for it.
		const modelSourceLaunch = model !== undefined && isModelSourceModelId(model.id);
		const deferThreshold = modelSourceLaunch ? OPENAI_COMPATIBLE_MAX_TOOLS : TOOL_SEARCH_DEFER_THRESHOLD;
		// A launch without any client tools (a detached or background resume, an automation, a non-VS Code client) has no
		// Search Tools choice to honor, so it leaves `tools.search` unset and the runtime keeps its own default rather than
		// sending every MCP and runtime tool eagerly. The decision is fixed at launch, so later client tool updates that
		// do not add `toolSearch` still hot-swap instead of relaunching.
		const toolSearchExcludedByModel = !filterClientToolNames(new Set([CLIENT_TOOL_SEARCH_REFERENCE_NAME]), availableTools, excludedTools).has(CLIENT_TOOL_SEARCH_REFERENCE_NAME);
		const inactiveToolSearch: CopilotToolSearchConfig | undefined = plan.snapshot.tools.length === 0 && !toolSearchExcludedByModel ? undefined : { enabled: false };
		const resolveToolSearch = (names: ReadonlySet<string>): CopilotToolSearchConfig | undefined =>
			names.has(CLIENT_TOOL_SEARCH_REFERENCE_NAME) ? { enabled: true, deferThreshold } : inactiveToolSearch;
		const toolSearchActive = resolveToolSearch(filterClientToolNames(trustedClientToolNames(plan.snapshot.tools), availableTools, excludedTools))?.enabled === true;
		const serverTools = runtime.createServerSdkTools(toolSearchActive);
		const extensionTools = [...createCopilotExtensionTools(canvasRuntimeEnabled, () => runtime.reloadExtensions(), this._logService), ...runtime.createModelRouterTools?.() ?? []];
		const bridgedPermissions = this._managedSettingsService.policy.get().permissions;
		const resolved = await resolveCopilotSessionManagedSettings(plan, runtime.cancellationToken, runtime.reportManagedSettingsActivity);
		runtime.setApprovalPolicy?.(resolved.resolved, bridgedPermissions);
		const permissionMode = runtime.resolveInitialPermissionMode?.();
		// The overrides read files without permission checks, so they follow the managed policy that withholds workspace retrieval.
		const virtualSearchTools = plan.virtualSessionFs && !isManagedWorkspaceRetrievalWithheld(resolved.resolved) ? createCopilotVirtualSearchTools(plan.virtualSessionFs) : [];
		const hostToolNames = new Set([...virtualSearchTools, ...shellTools, ...serverTools, ...extensionTools, ...computerUseTools].map(tool => tool.name));
		const promptOverride = await resolveConfiguredPromptOverride(promptOverrideString, promptOverrideFile, this._fileService, this._logService);
		const applyToolOverrides = (tools: readonly Tool[]) => promptOverride
			? applyPromptOverridesFromString(promptOverride.content, tools, this._logService, promptOverride.source)
			: { tools: [...tools], systemPrompt: undefined };
		const withheldClientToolNames: ReadonlySet<string> = new Set([
			...(isManagedWorkspaceRetrievalWithheld(resolved.resolved) ? MANAGED_WORKSPACE_RETRIEVAL_CLIENT_TOOLS : []),
			...(plan.workspace?.kind === 'virtual' ? ['copilot_findFiles', 'copilot_findTextInFiles'] : []),
		]);
		if (withheldClientToolNames.size) {
			this._logService.info(`[Copilot:${plan.sessionId}] Withholding client tools: ${[...withheldClientToolNames].join(', ')}`);
		}
		const managedSettingsPermissions = getCopilotApprovalPolicy(resolved.resolved,
			this._configurationService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey) === true,
			bridgedPermissions).permissions;
		const additionalDirectories = plan.workspace?.kind === 'virtual' ? undefined : plan.additionalDirectories?.filter(d => d.scheme === Schemas.file).map(d => d.fsPath);
		const authoredCustomAgents = pluginCustomAgents.filter(agent => !COPILOT_BUILTIN_AGENT_NAMES.has(agent.displayName ?? agent.name));
		const resolveToolConfiguration = (published: readonly ToolDefinition[], clientTools: readonly Tool[] = []): ICopilotResolvedClientToolConfiguration => {
			// Withheld tools are absent from every derived setting, so the runtime keeps its built-in replacement excluded.
			const definitions = withheldClientToolNames.size ? published.filter(tool => !isWithheldClientTool(tool, withheldClientToolNames)) : published;
			const names = filterClientToolNames(new Set(definitions.map(tool => tool.name)), availableTools, excludedTools);
			const trustedNames = filterClientToolNames(trustedClientToolNames(definitions), availableTools, excludedTools);
			const toolSearch = resolveToolSearch(trustedNames);
			const promptOverrides = applyToolOverrides([...virtualSearchTools, ...shellTools, ...clientTools, ...serverTools, ...extensionTools, ...computerUseTools]);
			const promptContext: IAgentHostPromptContext = {
				getSetting: key => this._configurationService.getRootValue(copilotCliConfigSchema, key),
				hasClientTool: name => names.has(name) && !hostToolNames.has(name),
				workspaceless: plan.workspaceless === true,
				toolSearchActive: toolSearch?.enabled === true,
			};
			const systemMessage = promptOverrides.systemPrompt !== undefined
				? fullSystemPrompt(promptOverrides.systemPrompt)
				: agentHostPromptRegistry.resolveSystemMessageConfig(effectiveModel, promptContext);
			return {
				tools: promptOverrides.tools,
				sessionConfig: {
					tools: {
						...(toolSearch ? { search: toolSearch } : {}),
						excludedTools: trustedNames.has(SEMANTIC_SEARCH_TOOL_NAME)
							? configuredSdkExcludedTools
							: [...new Set([...configuredSdkExcludedTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`])],
					},
					systemMessage: plan.workspace?.kind === 'virtual' ? {
						...systemMessage,
						content: `${systemMessage.content ?? ''}\nThe workspace is a virtual (remote) repository accessed through the editor; there is no shell, terminal or git. Use the provided file and search tools.`,
					} : systemMessage,
					agents: {
						definitions: plan.isEphemeral ? [] : [
							...mapCopilotCustomAgentTools(authoredCustomAgents, clientToolRegistrationNames(definitions)),
							...buildCopilotBuiltinAgents(definitions),
						],
					},
				},
			};
		};
		const toolConfiguration = resolveToolConfiguration(plan.snapshot.tools, runtime.createClientSdkTools(toolSearchActive, hostToolNames, withheldClientToolNames));
		const resolvedToolSearch = toolConfiguration.sessionConfig.tools.search;
		// Subagents inherit this decision whatever their own model is, so an eager tool set can exceed a smaller subagent context.
		this._logService.info(`[Copilot:${plan.sessionId}] Tool search ${!resolvedToolSearch
			? 'left at the runtime default: no client tools were provided at launch'
			: resolvedToolSearch.enabled
				? 'enabled'
				: 'disabled, so every tool is sent eagerly to this session and its subagents: the client did not forward its toolSearch tool (Search Tools is off or a tool filter excludes it)'}`);
		runtime.configureClientTools?.({
			toolSearchActive: resolvedToolSearch?.enabled === true,
			hostToolNames,
			withheldToolNames: withheldClientToolNames,
			sessionConfig: toolConfiguration.sessionConfig,
			resolve: resolveToolConfiguration,
			replaceTools: async (session, tools) => {
				const config = { tools: { definitions: tools } };
				if (!await this._configureExecutionSubagentTool(session, config)) {
					await session.setTools(config.tools.definitions);
				}
			},
		});
		const systemMessage = toolConfiguration.sessionConfig.systemMessage;
		runtime.setProgressUpdatesPromptEligible?.(isProgressUpdatesPromptModel(effectiveModel) && applyToolOverrides([]).systemPrompt === undefined);
		this._logService.info(`[Copilot:${plan.sessionId}] Resolved system message: ${describeSystemMessageConfig(systemMessage)}`);
		const additionalDisabledMcpServers = plan.isEphemeral ? [
			...plugins.flatMap(plugin => plugin.mcpServers.map(server => server.name)),
			...Object.keys(plan.snapshot.mcpServers),
		] : undefined;
		const disabledMcpServers = disabledMcpServersSessionOption(plugins, plan.disabledRootMcpServers, additionalDisabledMcpServers);
		const mcpServers = plan.workspace?.kind === 'virtual' ? withMcpWorkingDirectory(toSessionConfigMcpServers(plan), homedir()) : toSessionConfigMcpServers(plan);
		if (this._logService.getLevel() <= LogLevel.Trace) {
			// Guarded: a `replace`-mode prompt's content can be multiple KB, so only
			// serialize it when trace output is actually emitted.
			this._logService.trace(`[Copilot:${plan.sessionId}] System message config: ${JSON.stringify(systemMessage, (_key, value) => typeof value === 'function' ? '[transform fn]' : value)}`);
			const sortedUnique = (names: readonly string[]) => [...new Set(names)].sort();
			this._logService.trace(`[Copilot:${plan.sessionId}] MCP launch projection: ${JSON.stringify({
				ephemeral: plan.isEphemeral === true,
				pluginDiscovery: sortedUnique(plugins.flatMap(plugin => plugin.mcpServers.filter(server => server.sdkRegistration === 'pluginDiscovery').map(server => server.name))),
				sessionConfig: sortedUnique(plugins.flatMap(plugin => plugin.mcpServers.filter(server => server.sdkRegistration === 'sessionConfig').map(server => server.name))),
				rootConfig: Object.keys(plan.snapshot.mcpServers).sort(),
				disabled: [...(disabledMcpServers.disabledServers ?? [])].sort(),
				finalSessionConfig: Object.keys(mcpServers).sort(),
			})}`);
		}
		const enableSessionTelemetry = isCopilotSessionTelemetryEnabled(this._configurationService, this._telemetryService);
		const virtualSessionFs = plan.virtualSessionFs;
		const config: ICopilotSessionConfig = {
			clientName: AGENT_HOST_COPILOT_CLIENT_NAME,
			// TODO: Remove on the next Copilot SDK bump. The bundled runtime runs an uncached Team-repository git probe on every session create (~90 ms in non-git folders); this is fixed upstream.
			lifecycleDiagnostics: { persist: false },
			inference: {
				...byok,
				// A resumed session keeps its journaled effort unless an override is configured.
				...(plan.kind === 'resume' ? { reasoningEffort: toRuntimeReasoningEffort(model, resolveConfiguredReasoningEffortOverride(model, this._configurationService, this._logService, plan.sessionId)) } : {}),
				...(omitsReasoningSummary(model?.id, byok) ? { reasoningSummary: 'none' as const } : {}),
				capabilities: modelCapabilities,
			},
			events: {
				streaming: true,
				onEvent: event => {
					runtime.onSessionEvent?.(event);
					const owner = runtime.launchOwner.toString();
					if (event.type === 'session.managed_settings_resolved' && !event.agentId) {
						this._configurationService.setSessionSandboxPolicy(owner, projectCopilotSandboxPolicy(event.data, plan.sessionId, this._logService));
						onManagedSettingsResolved();
					} else if (event.type === 'session.managed_settings_enforced' && event.data.setting === 'sandbox.enabled') {
						this._configurationService.setSessionSandboxPolicy(owner, {
							...this._configurationService.getSessionSandboxPolicy(owner),
							enabled: true,
							allowBypass: false,
						});
					}
				},
			},
			permissions: {
				...(permissionMode ? { mode: permissionMode } : {}),
				onRequest: (request, invocation) => runtime.handlePermissionRequest(request, invocation),
			},
			experiments: {
				// HydraFusion, which Auto's service-provided tiers can route to, needs experimental mode.
				enableExperimentalMode: true,
				flags: featureFlags,
				...toSdkExpAssignments(
					this._configurationService.getRootConfigValues?.()[CopilotCliVSCodeAssignmentContextKey],
					this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.AdaptivePromptCacheVariant),
					this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ContextManagementVariant),
					this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.CompactionAtRunEnd) === true,
					this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.NextActionPredictionRollout),
				),
			},
			github: {
				...(enableSessionTelemetry ? {} : { telemetryEnabled: false }),
				interactiveUser: true,
				...toSdkCapiSessionOptions(resumeAutoTier ?? undefined, plan),
				mcp: { disableFormDeferral: true },
				...plan.githubCredentials.sdkSessionOptions,
				fetchManagedSettings: true,
			},
			enableConfigDiscovery: plan.workspace?.kind !== 'virtual',
			extensions: { enabled: canvasRuntimeEnabled, ...(canvasRuntimeEnabled ? { sdkPath: plan.extensionSdkPath } : {}) },
			canvases: { requestRenderer: canvasRuntimeEnabled },
			interaction: {
				onUserInputRequest: (request, invocation) => runtime.handleUserInputRequest(request, invocation),
				askUserVariant: 'elicitation',
				onElicitationRequest: context => runtime.handleElicitationRequest(context),
				onShellAuthenticationRequest: this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ShellAuthentication) === true
					? (request, invocation) => runtime.handleShellAuthenticationRequest(request, invocation)
					: undefined,
				onExitPlanModeRequest: (request, invocation) => runtime.handleExitPlanModeRequest(request, invocation),
			},
			mcp: {
				...disabledMcpServers,
				servers: mcpServers,
				enableApps: true,
				// VS Code owns durable MCP credentials; the runtime must not consult its keychain store.
				oauthTokenStorage: 'in-memory',
				onAuthRequest: (request, context) => runtime.handleMcpAuthRequest(request, context),
			},
			hooks: {
				// The runtime loads `.github/hooks` whenever this is on and leaves the trust check to the host.
				enableRepositoryHooks: repositoryHooksEnabled,
				// User and plugin hooks the runtime finds itself. Folder trust doesn't apply to them, and the runtime
				// doesn't save this with the session, so every create and resume passes it.
				enableHostHooks: hooksEnabled,
				// VS Code's own callbacks stay registered when hooks are off.
				handlers: toSdkHooks(hooksEnabled ? pluginsWithoutDirs.flatMap(p => p.hooks) : [], {
					onPreToolUse: input => runtime.handlePreToolUse(input),
					onPostToolUse: input => runtime.handlePostToolUse(input),
					onPostToolUseFailure: input => runtime.handlePostToolUseFailure(input),
					onUserPromptSubmitted: () => runtime.handleUserPromptSubmitted(),
				}),
			},
			workingDirectory: await getCopilotRuntimeWorkingDirectory(plan),
			systemMessage,
			agents: {
				...toolConfiguration.sessionConfig.agents,
				selected: getNativeAgentSelection(plan) ? undefined : plan.resolvedAgentName,
				excludedBuiltinAgents: this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ExploreAgent) === false ? ['explore'] : [],
			},
			skills: {
				enabled: plan.workspace?.kind !== 'virtual',
				directories: plan.workspace?.kind === 'virtual' ? [] : skillDirectories,
				provider: plan.workspace?.kind === 'virtual' ? undefined : createCopilotSkillProvider(plan.sessionId, this._copilotHomeService.home, () => this._configurationService.getRootValue(platformRootSchema, ModelRouterEnabledConfigKey) === true),
			},
			instructions: {
				directories: plan.workspace?.kind === 'virtual' ? [] : instructionDirectories,
				...(plan.workspace?.kind === 'virtual' ? { onDemandDiscovery: false } : {}),
			},
			filesystem: { additionalDirectories },
			git: {
				coauthorEnabled: this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.IncludeCoAuthoredBy),
				...(plan.workspace?.kind === 'virtual' ? { enableHostGitOperations: false } : {}),
			},
			policy: { managedSettings: { permissions: managedSettingsPermissions } },
			plugins: {
				directories: coalesce(pluginDirectories),
			},
			tools: {
				...toolConfiguration.sessionConfig.tools,
				definitions: toolConfiguration.tools,
				availableTools: sdkAvailableTools,
				imageGeneration: {
					enabled: this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ImageGeneration) === true,
					watermark: this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.ImageGenerationWatermark) === true,
				},
				largeOutput: {
					// The SDK also uses this as `view`'s full-read limit, whose schema promises 20KB (#342977).
					maxSizeBytes: 20 * 1024,
				},
			},
			state: {
				...(virtualSessionFs ? { createSessionFsProvider: () => virtualSessionFs } : {}),
				enableCrossSessionStore: plan.workspace?.kind !== 'virtual' && !plan.isEphemeral && this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.LocalIndexEnabled) !== false,
				// Infinite sessions provision the workspace required for plan mode.
				infiniteSessions: { enabled: true, ...resolveBackgroundCompactionThresholdForPlan(this._configurationService, plan, this._logService, resolved) },
				// Always explicit so the VS Code opt-in gates memory instead of the runtime default.
				memory: { enabled: memoryEnabled, ...(memoryUserPromptMode ? { mode: 'user-prompt' } : {}) },
			},
		};
		return { config, modelPolicy: resolved, resumeAutoTier, customAgentHooksEnabled, hooksEnabled };
	}
}
