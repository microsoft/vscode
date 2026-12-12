/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../nls.js';
import { IPolicyData } from '../../../base/common/defaultAccount.js';
import { PolicyCategory } from '../../../base/common/policy.js';
import { AgentHostConfigurationSyncScope, ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationPropertySchema, IConfigurationRegistry } from '../../configuration/common/configurationRegistry.js';
import { COPILOT_OTEL_CAPTURE_CONTENT_KEY, COPILOT_OTEL_CAPTURE_IDENTITY_KEY, COPILOT_OTEL_ENABLED_KEY, COPILOT_OTEL_ENDPOINT_KEY, COPILOT_OTEL_FILE_PATH_KEY, COPILOT_OTEL_HEADERS_KEY, COPILOT_OTEL_LOCK_CAPTURE_CONTENT_KEY, COPILOT_OTEL_PROTOCOL_KEY, COPILOT_OTEL_RESOURCE_ATTRIBUTES_KEY, COPILOT_OTEL_SERVICE_NAME_KEY, managedSettingValue, NATIVE_MDM_HARNESS_PERMISSION_DEFINITIONS, thirdPartyAgentEnabledValue } from '../../policy/common/copilotManagedSettings.js';
import product from '../../product/common/product.js';
import { Registry } from '../../registry/common/platform.js';
import {
	AgentHostAhpJsonlLoggingSettingId,
	AgentHostAgentOrchestrationLimitsSettingId,
	AgentHostSessionModelOptionsSettingId,
	AgentHostHandoffsEnabledSettingId,
	AgentHostAutoAttachPullRequestsSettingId,
	AgentHostGitTurnCheckpointsSettingId,
	AgentHostByokModelsEnabledSettingId,
	CanvasesEnabledSettingId,
	AgentHostGitHubMcpServerEnabledSettingId,
	AgentHostBrowserUseEnabledSettingId,
	AgentHostMcpToolRoutingEnabledSettingId,
	AgentHostClaudeAgentEnabledSettingId,
	AgentHostCodexAgentBinaryArgsSettingId,
	AgentHostAcpAgentEnabledSettingId,
	AgentHostAcpAgentsSettingId,
	AgentHostCodexAgentEnabledSettingId,
	AgentHostCodexAgentSdkRootSettingId,
	AgentHostCodexAgentCodexHomeSettingId,
	AgentHostMarkdownPlanRichLinksEnabledSettingId,
	AgentHostOverlapProviderPreparationSettingId,
	AgentHostPrewarmSessionsSettingId,
	AgentHostResumeSessionsAfterRestartSettingId,
	AgentHostOTelCaptureContentSettingId,
	AgentHostOTelCaptureIdentitySettingId,
	AgentHostOTelDbSpanExporterEnabledSettingId,
	AgentHostOTelEnabledSettingId,
	AgentHostOTelExporterTypeSettingId,
	AgentHostOTelOtlpEndpointSettingId,
	AgentHostOTelOtlpProtocolSettingId,
	AgentHostOTelOutfileSettingId,
	AgentHostOTelResourceAttributesSettingId,
	AgentHostOTelServiceNameSettingId,
	AgentHostSystemProxyEnabledSettingId,
	AgentHostWorkspaceSnapshotEnabledSettingId,
	AgentHostMcpSkillsEnabledSettingId,
} from './agentService.js';
import {
	AgentHostAhpJsonlLoggingEnabledConfigKey,
	AgentHostAgentOrchestrationLimitsConfigKey,
	AgentHostSessionModelOptionsConfigKey,
	AgentHostHandoffsEnabledConfigKey,
	agentHostSessionModelOptionsValues,
	AgentHostAutoAttachPullRequestsConfigKey,
	AgentHostGitTurnCheckpointsConfigKey,
	AgentHostByokModelsEnabledConfigKey,
	AgentHostByokModelsEnabledDefault,
	AgentHostCanvasesEnabledConfigKey,
	AgentHostAcpAgentsConfigKey,
	AgentHostAcpEnabledConfigKey,
	AgentHostCodexEnabledConfigKey,
	AgentHostGitHubMcpServerEnabledConfigKey,
	AgentHostBrowserUseEnabledConfigKey,
	AgentHostMcpToolRoutingEnabledConfigKey,
	AgentHostMarkdownPlanRichLinksEnabledConfigKey,
	AgentHostOverlapProviderPreparationConfigKey,
	AgentHostPrewarmSessionsConfigKey,
	AgentHostResumeSessionsAfterRestartConfigKey,
	AgentHostKeepAwakeConfigKey,
	agentHostKeepAwakeConfiguration,
	agentHostResumeSessionsConfiguration,
	AgentHostSystemProxyEnabledConfigKey,
	AgentHostWorkspaceSnapshotEnabledConfigKey,
	AgentHostMcpSkillsEnabledConfigKey,
} from './agentHostSchema.js';
import { AgentMergeConfigKey, AgentMergeSettingId, AGENT_MERGE_SETTING_TAG } from './agentMerge.js';
import { ChatProvidersConfigKey, ChatProvidersSettingId } from './agentHostChatProviders.js';
import { artifactToolsConfigurationProperties } from './artifactToolsConfiguration.js';
import { workPresentationConfigurationProperties } from './workPresentationConfiguration.js';
import { computerUseConfigurationProperties } from './computerUseConfiguration.js';
import { chatMoveConfigurationProperties } from './chatMoveConfiguration.js';
import { titleGenerationConfigurationProperties } from './titleGenerationConfiguration.js';
import { isAhpJsonlLoggingEnabled } from './ahpJsonlLogger.js';
import { MODEL_ROUTER_DEFAULT_DECISION_MODEL, ModelRouterDecisionModelConfigKey, ModelRouterDecisionModelSettingId, ModelRouterEnabledConfigKey, ModelRouterEnabledSettingId } from './modelRouterConfig.js';

// Settings consumed by the agent host starter (`electronAgentHostStarter.ts`
// and `nodeAgentHostStarter.ts`) to populate the spawned agent host process's
// environment. The starter exists in both the desktop main process and the
// remote server process, so this registration has to be visible to both —
// the desktop starter and remote server bootstrap import this contribution.
// The Node starter stays free of configuration-registration side effects.
// The renderer also imports this so the same defaults show up in the settings UI.
//
// Side-effect imports of this file:
//   - `src/vs/platform/agentHost/electron-main/electronAgentHostStarter.ts`
//     (main process, loaded transitively from `app.ts`).
//   - `src/vs/server/node/serverServices.ts`
//     (remote server bootstrap, before starter construction).
//   - `src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts`
//     (renderer registration for the settings UI).

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

// Experiment values resolve in the renderer, so they must sync to the agent host through root config.
type AgentHostStarterConfigurationPropertySchema = IConfigurationPropertySchema & (
	| { experiment?: never }
	| Required<Pick<IConfigurationPropertySchema, 'experiment' | 'agentHost'>>
);

// Custom managed-settings resolvers for the enterprise OTel policies. The simple pass-through
// keys use `managedSettingValue(KEY)`; these three combine or transform the managed value:
//   - protocol: the schema's OTLP protocol string maps onto the agent-host exporter type.
//   - captureContent: explicit boolean wins; otherwise `lockCaptureContent` forces it off.
//   - outfile: when the enterprise mandates an OTLP endpoint/protocol, local file export is
//     suppressed so spans can't be diverted to disk.
function managedOTelProtocolValue(policyData: IPolicyData): string | undefined {
	if (policyData.managedSettings?.[COPILOT_OTEL_FILE_PATH_KEY] !== undefined) {
		return 'file';
	}
	const protocol = policyData.managedSettings?.[COPILOT_OTEL_PROTOCOL_KEY];
	if (protocol === 'grpc') {
		return 'otlp-grpc';
	}
	if (protocol === 'http/protobuf' || protocol === 'http/json') {
		return 'otlp-http';
	}
	return undefined;
}

function managedOTelCaptureContentValue(policyData: IPolicyData): boolean | undefined {
	const captureContent = policyData.managedSettings?.[COPILOT_OTEL_CAPTURE_CONTENT_KEY];
	if (typeof captureContent === 'boolean') {
		return captureContent;
	}
	return policyData.managedSettings?.[COPILOT_OTEL_LOCK_CAPTURE_CONTENT_KEY] === true ? false : undefined;
}

function managedOTelEnabledValue(policyData: IPolicyData): boolean | undefined {
	const enabled = policyData.managedSettings?.[COPILOT_OTEL_ENABLED_KEY];
	if (typeof enabled === 'boolean') {
		return enabled;
	}
	return policyData.managedSettings?.[COPILOT_OTEL_FILE_PATH_KEY] !== undefined ? true : undefined;
}

function managedOTelOutfileValue(policyData: IPolicyData): string | undefined {
	const managedSettings = policyData.managedSettings;
	const filePath = managedSettings?.[COPILOT_OTEL_FILE_PATH_KEY];
	if (typeof filePath === 'string') {
		return filePath;
	}
	if (managedSettings?.[COPILOT_OTEL_ENDPOINT_KEY] !== undefined || managedSettings?.[COPILOT_OTEL_PROTOCOL_KEY] !== undefined) {
		return '';
	}
	return undefined;
}

configurationRegistry.registerConfiguration({
	id: 'chatAgentHostStarter',
	title: nls.localize('chatAgentHostStarterConfigurationTitle', "Chat Agent Host Starter"),
	type: 'object',
	properties: {
		[AgentHostAhpJsonlLoggingSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.ahpJsonlLogging', "When enabled, captures AHP transport messages once: in the window for local and remote connections, or on the host for Mission Control connections. Enabled by default only in Insiders. Each logging process stops capture after writing 500 MiB across all connections, including reconnects. Existing per-connection rotation still applies. Restart the window or host process to reset its budget. Mission Control host capture follows the host's owning window setting, including live changes."),
			default: isAhpJsonlLoggingEnabled(product.quality),
			tags: ['experimental', 'advanced'],
			agentHost: { key: AgentHostAhpJsonlLoggingEnabledConfigKey, scope: AgentHostConfigurationSyncScope.Local },
		},
		[AgentMergeSettingId.Enabled]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentMerge.enabled', "Enables the experimental Agent Merge controller and its commands. Agent Merge can monitor an agent session's pull request, ask the agent to address selected blockers, and optionally merge the pull request when it is ready. It is paused while `#chat.artifactIntegrations.enabled#` is enabled; its saved choices are preserved."),
			default: product.quality !== 'stable',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', AGENT_MERGE_SETTING_TAG],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentMergeConfigKey.Enabled },
		},
		[AgentMergeSettingId.AddressReviews]: {
			type: 'boolean',
			description: nls.localize('chat.agentMerge.addressReviews', "Controls whether enabled Agent Merge sessions address unresolved review threads, changes-requested reviews, and new pull request comments from repository maintainers or the Copilot pull request reviewer."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', AGENT_MERGE_SETTING_TAG],
			agentHost: { key: AgentMergeConfigKey.AddressReviews },
		},
		[AgentMergeSettingId.FixCI]: {
			type: 'boolean',
			description: nls.localize('chat.agentMerge.fixCI', "Controls whether enabled Agent Merge sessions ask the agent to fix failed required CI checks."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', AGENT_MERGE_SETTING_TAG],
			agentHost: { key: AgentMergeConfigKey.FixCI },
		},
		[AgentMergeSettingId.ResolveConflicts]: {
			type: 'boolean',
			description: nls.localize('chat.agentMerge.resolveConflicts', "Controls whether enabled Agent Merge sessions ask the agent to update branches that are behind or resolve merge conflicts."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', AGENT_MERGE_SETTING_TAG],
			agentHost: { key: AgentMergeConfigKey.ResolveConflicts },
		},
		[AgentMergeSettingId.MergePullRequest]: {
			type: 'string',
			enum: ['always', 'ifUnchanged', 'never'],
			enumDescriptions: [
				nls.localize('chat.agentMerge.mergePullRequest.always', "Merges the pull request whenever it is ready, including after Agent Merge has fixed CI failures or addressed review feedback."),
				nls.localize('chat.agentMerge.mergePullRequest.ifUnchanged', "Merges the pull request only while Agent Merge has not changed it. Once a repair turn lands a commit, automatic merging turns itself off for that session so the changes can be reviewed."),
				nls.localize('chat.agentMerge.mergePullRequest.never', "Never merges the pull request automatically."),
			],
			description: nls.localize('chat.agentMerge.mergePullRequest', "Controls whether the Agent Host automatically merges or enqueues pull requests for enabled Agent Merge sessions after all selected maintenance work is complete."),
			default: 'never',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', AGENT_MERGE_SETTING_TAG],
			agentHost: { key: AgentMergeConfigKey.MergePullRequest },
		},
		[AgentMergeSettingId.MergeMethod]: {
			type: 'string',
			enum: ['auto', 'squash', 'merge', 'rebase'],
			enumDescriptions: [
				nls.localize('chat.agentMerge.mergeMethod.auto', "Uses the first repository-compatible method in this order: squash, merge commit, rebase."),
				nls.localize('chat.agentMerge.mergeMethod.squash', "Uses squash merge when the repository permits it."),
				nls.localize('chat.agentMerge.mergeMethod.merge', "Uses a merge commit when the repository permits it."),
				nls.localize('chat.agentMerge.mergeMethod.rebase', "Uses rebase merge when the repository permits it."),
			],
			description: nls.localize('chat.agentMerge.mergeMethod', "Controls the native merge method used by Agent Merge."),
			default: 'auto',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', AGENT_MERGE_SETTING_TAG],
			agentHost: { key: AgentMergeConfigKey.MergeMethod },
		},
		[AgentMergeSettingId.ReplyAttribution]: {
			type: 'boolean',
			description: nls.localize('chat.agentMerge.replyAttribution', "Controls whether review-thread replies posted by Agent Merge include an automated-reply attribution note."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', AGENT_MERGE_SETTING_TAG],
			agentHost: { key: AgentMergeConfigKey.ReplyAttribution },
		},
		[ChatProvidersSettingId.Enabled]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.multipleChatProviders.enabled', "Enables chats in one Agent Host session to use different agents."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'startup' },
			agentHost: { key: ChatProvidersConfigKey.Enabled },
		},
		...chatMoveConfigurationProperties,
		...titleGenerationConfigurationProperties,
		'sessions.keepAwakeWhileWorking': {
			...agentHostKeepAwakeConfiguration,
			tags: ['preview'],
			scope: ConfigurationScope.MACHINE,
			description: nls.localize('sessions.keepAwakeWhileWorking', "Controls when each connected Agent Host keeps its machine from idle-sleeping while a chat is working, where supported. The hold is released shortly after work ends and does not require an open window. The display can turn off and explicit sleep is not inhibited."),
			agentHost: { key: AgentHostKeepAwakeConfigKey },
		},
		...artifactToolsConfigurationProperties,
		...workPresentationConfigurationProperties,
		[CanvasesEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.canvases.enabled', "Controls whether Agent Host Copilot sessions can open Canvases with interactive content in the Agents Window and the Editor Window. Sessions on remote agent hosts also require `#{0}#`, so canvas pages load through the agent host's network. Running sessions pick up changes to this setting when they next send a request or open a canvas.", 'workbench.browser.enableRemoteProxy'),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['preview'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostCanvasesEnabledConfigKey },
			policy: {
				name: 'ChatCanvases',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.144',
				value: policyData => policyData.chat_preview_features_enabled === false ? false : undefined,
				localization: {
					description: {
						key: 'chat.canvases.enabled.policy',
						value: nls.localize('chat.canvases.enabled.policy', "Controls whether Copilot sessions can use Canvases to present interactive content."),
					},
				},
			},
		},
		[AgentHostAutoAttachPullRequestsSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.experimental.autoAttachPullRequests', "Controls whether the Agent Host automatically discovers and associates a pull request for the currently checked-out branch. When disabled, only pull requests recorded by the agent as artifacts or explicitly selected or created through session actions are considered."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostAutoAttachPullRequestsConfigKey },
		},
		[AgentHostGitTurnCheckpointsSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.git.turnCheckpoints', "Controls whether the Agent Host captures git checkpoints when a session starts and at the start and end of each turn. Changes are computed from tracked file edits and do not use these checkpoints."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostGitTurnCheckpointsConfigKey },
		},
		[AgentHostMarkdownPlanRichLinksEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.experimental.markdownPlanRichLinks', "When enabled, agents receive guidance for using rich links to issues, pull requests, commits, sessions, and chats, plus running task markers, when creating or editing Markdown plan documents."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostMarkdownPlanRichLinksEnabledConfigKey },
		},
		[ModelRouterEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.copilot.modelRouter.enabled', "When enabled, Copilot in Agent Host sessions offers each model router in `~/.agents/model-routers/` and `~/.copilot/model-routers/` as a model. A router picks a model for each turn from the routes you write. The routers on this machine are also registered with the remote agent hosts that VS Code connects to directly, such as over SSH, a tunnel, WSL or a dev container, so that sessions there offer them too. Every client connected to such a host can read the text of a registered router. Routers are not registered with a machine reached through GitHub Environments, which offers the routers in its own folders. The built-in `model-router` skill can write and check routers."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['preview', 'advanced', 'experimental'],
			agentHost: { key: ModelRouterEnabledConfigKey },
		},
		[ModelRouterDecisionModelSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.copilot.modelRouter.decisionModel', "The id of the Copilot decision model that picks a model router's route for each turn, such as `{0}` or `{1}`. The model must be one your account can use; otherwise routers use their first route. Empty uses the default decision model. Requires `#{2}#`.", MODEL_ROUTER_DEFAULT_DECISION_MODEL, 'microsoft-decision-1-1', ModelRouterEnabledSettingId),
			default: MODEL_ROUTER_DEFAULT_DECISION_MODEL,
			scope: ConfigurationScope.APPLICATION,
			tags: ['preview', 'advanced', 'experimental'],
			agentHost: { key: ModelRouterDecisionModelConfigKey },
		},
		[AgentHostOverlapProviderPreparationSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.experimental.overlapProviderPreparation', "When enabled, agents prepare their session for a new turn, such as starting the runtime session, while the turn-start checkpoint is captured instead of after it. This can shorten the time to the first response, especially on the first turn of a session."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostOverlapProviderPreparationConfigKey },
		},
		[AgentHostPrewarmSessionsSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.experimental.prewarmSessions', "When enabled, new Agent Host Copilot chats start their runtime and MCP servers before the first message is sent, so connectors are ready sooner. Changes apply to new chats."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostPrewarmSessionsConfigKey },
		},
		[AgentHostResumeSessionsAfterRestartSettingId]: {
			...agentHostResumeSessionsConfiguration,
			markdownDescription: nls.localize('chat.agentHost.resumeSessionsAfterRestart', "Controls when local Copilot sessions that are working as VS Code shuts down continue automatically once it has started again. VS Code doesn't ask for confirmation before such a shutdown while only these sessions are working. Sessions waiting for your input, such as a confirmation or an answer, don't continue."),
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostResumeSessionsAfterRestartConfigKey, scope: AgentHostConfigurationSyncScope.Local },
		},
		[AgentHostMcpSkillsEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.mcpSkills.enabled', "When enabled, Copilot agent sessions discover and use skills served by MCP servers. Changes apply to new sessions."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostMcpSkillsEnabledConfigKey },
		},
		[AgentHostWorkspaceSnapshotEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.experimental.workspaceSnapshot', "When enabled, the first turn of a new Copilot agent host chat includes a bounded file-name snapshot of its working directories, so the agent can orient itself without listing the workspace first. File contents are never included."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostWorkspaceSnapshotEnabledConfigKey },
		},
		[AgentHostAgentOrchestrationLimitsSettingId]: {
			type: 'string',
			enum: ['on', 'off'],
			enumDescriptions: [
				nls.localize('chat.agentHost.agentOrchestrationLimits.on', "Enforce the limits."),
				nls.localize('chat.agentHost.agentOrchestrationLimits.off', "Do not enforce the limits."),
			],
			description: nls.localize('chat.agentHost.agentOrchestrationLimits', "Controls per-session limits, over a sliding one-hour window, on sessions and chats created and messages sent, and the depth of recursive session spawning, by Agent Host session tools. When a session reaches its limit on sessions, chats, or messages, you're asked whether to allow more, except in Autopilot or with auto-reply on, where the tool is refused. Remote session messages have the same limit, counted separately in each Agents window. Confirmation requirements and input validation are unchanged."),
			default: 'on',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			agentHost: { key: AgentHostAgentOrchestrationLimitsConfigKey },
		},
		[AgentHostSessionModelOptionsSettingId]: {
			type: 'string',
			enum: [...agentHostSessionModelOptionsValues],
			enumDescriptions: [
				nls.localize('chat.agentHost.sessionModelOptions.off', "Agents choose only the model."),
				nls.localize('chat.agentHost.sessionModelOptions.inline', "Agents can also choose the reasoning effort and context size. The session creation tool lists the available models and their options when an agent loads it through tool search."),
				nls.localize('chat.agentHost.sessionModelOptions.tool', "Agents can also choose the reasoning effort and context size, and list the available models and their options with a separate tool."),
			],
			description: nls.localize('chat.agentHost.sessionModelOptions', "Controls whether Agent Host agents can choose the reasoning effort and context size of the model when they create a session or chat, and how they find the available models and options."),
			default: 'off',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostSessionModelOptionsConfigKey },
		},
		[AgentHostHandoffsEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.handoffs.enabled', "Controls whether agents in Agent Host chats can offer handoffs that ask you to choose another agent and a follow-up prompt."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostHandoffsEnabledConfigKey },
		},
		[AgentHostSystemProxyEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.systemProxy.enabled', "When enabled, Copilot sessions automatically discover and use the operating system's proxy configuration when no proxy environment variable is set."),
			default: true,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'startup' },
			agentHost: { key: AgentHostSystemProxyEnabledConfigKey },
		},
		[AgentHostGitHubMcpServerEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.githubMcpServer.enabled', "When enabled, agent-host sessions include the GitHub MCP server."),
			default: true,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'startup' },
			agentHost: { key: AgentHostGitHubMcpServerEnabledConfigKey },
		},
		...computerUseConfigurationProperties,
		[AgentHostBrowserUseEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.browserUse.enabled', "When enabled, local Copilot agent sessions offer GitHub's Browser Use plugin, which can operate pages in Google Chrome or Microsoft Edge through the [GitHub Copilot browser extension](https://chromewebstore.google.com/detail/github-copilot/hblomdgalaelcilcdepgohfcogjiijhe). Turn it on with `/plugin enable browser-use` in a Copilot chat, then run `/browser-use:doctor` to check your setup. Requires Node.js 22 or later on your `PATH`. Changes take effect after a restart."),
			default: false,
			tags: ['preview', 'advanced'],
			experiment: { mode: 'startup' },
			agentHost: { key: AgentHostBrowserUseEnabledConfigKey, scope: AgentHostConfigurationSyncScope.Local },
		},
		[AgentHostMcpToolRoutingEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.experimental.mcpToolRouting', "When enabled and tool search is available, agent-host sessions offer routing tools for configured MCP servers and Connectors, using server names and cached MCP tool metadata to discover relevant servers. Selecting a routing tool can request authentication and waits for the server's current tools. Connector-owned servers do not show proactive sign-in hints when this setting is enabled. Other servers without routing tools retain proactive sign-in hints. Newly created sessions pick up changes to this setting."),
			default: true,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			agentHost: { key: AgentHostMcpToolRoutingEnabledConfigKey },
		},
		[AgentHostClaudeAgentEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.claudeAgent.enabled', "When enabled, the agent host registers the Claude provider, subject to the Claude SDK being reachable. The agent host process must be restarted for changes to take effect."),
			default: true,
			// Owns the policy so the account-side preview-features flag can disable Claude across all surfaces.
			policy: {
				name: 'Claude3PIntegration',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.113',
				value: thirdPartyAgentEnabledValue('claude'),
				managedSettings: NATIVE_MDM_HARNESS_PERMISSION_DEFINITIONS,
				localization: {
					description: {
						key: 'chat.agentHost.claudeAgent.enabled.policy',
						value: nls.localize('chat.agentHost.claudeAgent.enabled.policy', "Enable Claude Agent sessions in VS Code. Start and resume agentic coding sessions powered by Anthropic Claude Agent SDK directly in the editor. Uses your existing Copilot subscription."),
					}
				}
			},
		},
		[AgentHostByokModelsEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.byokModels.enabled', "When enabled, extension-provided BYOK ('bring your own key') models can run in agent-host sessions. Changes are synchronized to the running agent host and do not require a restart."),
			default: AgentHostByokModelsEnabledDefault,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'startup' },
			agentHost: { key: AgentHostByokModelsEnabledConfigKey, scope: AgentHostConfigurationSyncScope.Local },
		},
		[AgentHostCodexAgentEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.codexAgent.enabled', "When enabled, the agent host registers the Codex provider (subject to the Codex SDK being reachable). Enabling takes effect without restarting the agent host."),
			default: true,
			// Allow the default to be overridden by an experiment. Uses `startup`
			// to match the sibling agent-host provider settings.
			experiment: { mode: 'startup' },
			// Always mirrored, including when `false`: the host only acts on enable, so a
			// forwarded `false` takes effect on the next agent host restart (otherwise
			// in-progress Codex sessions would have to be stopped).
			agentHost: { key: AgentHostCodexEnabledConfigKey },
			// Owns the `Codex3PIntegration` policy; gating here disables Codex across all agent-host surfaces.
			policy: {
				name: 'Codex3PIntegration',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.126',
				value: thirdPartyAgentEnabledValue('codex'),
				managedSettings: NATIVE_MDM_HARNESS_PERMISSION_DEFINITIONS,
				localization: {
					description: {
						key: 'chat.agentHost.codexAgent.enabled.policy',
						value: nls.localize('chat.agentHost.codexAgent.enabled.policy', "Enable Codex Agent sessions in VS Code. Start and resume agentic coding sessions powered by OpenAI Codex. Usage can be routed through GitHub Copilot or authenticated directly with an OpenAI account."),
					}
				}
			},
		},
		[AgentHostCodexAgentSdkRootSettingId]: {
			type: 'string',
			description: nls.localize('chat.agentHost.codexAgent.sdkRoot', "Experimental, for local SDK development only. Absolute path to a directory containing `node_modules/@openai/codex`. When set, the agent host spawns the Codex binary from this tree instead of downloading the SDK. Empty (the default) falls through to the SDK distribution shipped with this build. The agent host process must be restarted for changes to take effect."),
			default: '',
			tags: ['experimental', 'advanced'],
			included: product.quality !== 'stable',
		},
		[AgentHostCodexAgentCodexHomeSettingId]: {
			type: 'string',
			description: nls.localize('chat.agentHost.codexAgent.codexHome', "Optional override for `$CODEX_HOME`. Controls where the codex binary reads config and writes rollouts. When empty, codex uses its default (`~/.codex`)."),
			default: '',
			tags: ['experimental', 'advanced'],
			included: product.quality !== 'stable',
		},
		[AgentHostCodexAgentBinaryArgsSettingId]: {
			type: 'array',
			items: { type: 'string' },
			description: nls.localize('chat.agentHost.codexAgent.binaryArgs', "Additional command-line arguments passed to `codex app-server`. Primarily useful for debugging (for example, `--log-level=debug`)."),
			default: [],
			tags: ['experimental', 'advanced'],
			included: product.quality !== 'stable',
		},
		[AgentHostAcpAgentEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.acpAgent.enabled', "When enabled, the agent host registers the agents listed in `#chat.agentHost.acpAgents#`. Enabling takes effect without restarting the agent host; disabling takes effect after it restarts."),
			default: true,
			tags: ['experimental'],
			// Always mirrored, including when `false`, like the Codex toggle.
			agentHost: { key: AgentHostAcpEnabledConfigKey },
			// ACP agents do not enforce Copilot-managed controls, so they share the third-party harness policy semantics.
			policy: {
				name: 'AcpAgents3PIntegration',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.152',
				value: thirdPartyAgentEnabledValue('acp'),
				managedSettings: NATIVE_MDM_HARNESS_PERMISSION_DEFINITIONS,
				localization: {
					description: {
						key: 'chat.agentHost.acpAgent.enabled.policy',
						value: nls.localize('chat.agentHost.acpAgent.enabled.policy', "Enable Agent Client Protocol (ACP) agent sessions in VS Code. Users can run agents they configure in `chat.agentHost.acpAgents`, such as Qwen Code or OpenCode, with the agent's own authentication."),
					}
				}
			},
		},
		[AgentHostAcpAgentsSettingId]: {
			type: 'array',
			markdownDescription: nls.localize('chat.agentHost.acpAgents', "Agents that speak the [Agent Client Protocol](https://agentclientprotocol.com) to run in the Agents window. Each entry registers a provider; the command runs without a shell, with your user's permissions, on the machine that hosts the agent host. For example: `{ \"id\": \"qwen\", \"displayName\": \"Qwen Code\", \"command\": \"qwen\", \"args\": [\"--acp\"] }` or `{ \"id\": \"opencode\", \"displayName\": \"OpenCode\", \"command\": \"opencode\", \"args\": [\"acp\"] }`. Removing an entry takes effect after the agent host restarts."),
			items: {
				type: 'object',
				properties: {
					id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,31}$', description: nls.localize('chat.agentHost.acpAgents.id', "Stable identifier of the agent: lowercase letters, digits and dashes.") },
					displayName: { type: 'string', description: nls.localize('chat.agentHost.acpAgents.displayName', "Name shown in the Agents window.") },
					command: { type: 'string', description: nls.localize('chat.agentHost.acpAgents.command', "Executable that starts the agent in ACP mode.") },
					args: { type: 'array', items: { type: 'string' }, description: nls.localize('chat.agentHost.acpAgents.args', "Arguments passed to the command.") },
					modes: {
						type: 'array',
						description: nls.localize('chat.agentHost.acpAgents.modes', "Optional mode choices to show before an agent session exists. IDs must match the agent's advertised modes; the first entry is the draft default."),
						items: {
							type: 'object', required: ['id', 'name'], additionalProperties: false,
							properties: {
								id: { type: 'string', minLength: 1 },
								name: { type: 'string', minLength: 1 },
								role: { type: 'string', enum: ['interactive', 'plan'], description: nls.localize('chat.agentHost.acpAgents.modeRole', "Optional equivalent VS Code mode for the mode picker.") },
							},
						},
					},
					env: { type: 'object', additionalProperties: { type: 'string' }, description: nls.localize('chat.agentHost.acpAgents.env', "Additional environment variables for the agent process.") },
				},
				required: ['id', 'command'],
				additionalProperties: false,
			},
			default: [],
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			tags: ['experimental'],
			agentHost: { key: AgentHostAcpAgentsConfigKey },
		},
		[AgentHostOTelEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.otel.enabled', "When enabled, the agent host emits OpenTelemetry traces from the Copilot SDK. Configurable in user settings only. Either configure `#chat.agentHost.otel.otlpEndpoint#` to ship traces to an external collector or enable `#chat.agentHost.otel.dbSpanExporter.enabled#` to capture them locally."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			// Owns `CopilotOtelEnabled`; the copilot-chat setting `github.copilot.chat.otel.enabled`
			// attaches to it via a `policyReference` in the extension's package.json.
			policy: {
				name: 'CopilotOtelEnabled',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedOTelEnabledValue,
				managedSettings: {
					[COPILOT_OTEL_ENABLED_KEY]: { type: 'boolean' },
					[COPILOT_OTEL_FILE_PATH_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.enabled.policy',
						value: nls.localize('chat.agentHost.otel.enabled.policy', "Controls whether Copilot OpenTelemetry export is enabled. When managed, users cannot override the enterprise value."),
					}
				},
			},
		},
		[AgentHostOTelExporterTypeSettingId]: {
			type: 'string',
			enum: ['otlp-http', 'otlp-grpc', 'console', 'file'],
			markdownDescription: nls.localize('chat.agentHost.otel.exporterType', "Exporter backend used by the Copilot SDK when `#chat.agentHost.otel.enabled#` is on. Configurable in user settings only. `otlp-grpc` is downgraded to `otlp-http` transparently in the CLI runtime."),
			default: 'otlp-http',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			// Owns `CopilotOtelProtocol`; the managed `telemetry.protocol` string is mapped onto
			// the exporter type (`grpc` -> `otlp-grpc`, `http/*` -> `otlp-http`).
			policy: {
				name: 'CopilotOtelProtocol',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedOTelProtocolValue,
				managedSettings: {
					[COPILOT_OTEL_PROTOCOL_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.protocol.policy',
						value: nls.localize('chat.agentHost.otel.protocol.policy', "Controls the enterprise-managed OTLP protocol for Copilot OpenTelemetry export."),
					},
					enumDescriptions: [
						{ key: 'chat.agentHost.otel.protocol.policy.otlpHttp', value: nls.localize('chat.agentHost.otel.protocol.policy.otlpHttp', "Use OTLP over HTTP."), },
						{ key: 'chat.agentHost.otel.protocol.policy.otlpGrpc', value: nls.localize('chat.agentHost.otel.protocol.policy.otlpGrpc', "Use OTLP over gRPC."), },
						{ key: 'chat.agentHost.otel.protocol.policy.console', value: nls.localize('chat.agentHost.otel.protocol.policy.console', "Console exporter is not selected by enterprise managed settings."), },
						{ key: 'chat.agentHost.otel.protocol.policy.file', value: nls.localize('chat.agentHost.otel.protocol.policy.file', "Use the enterprise-managed file exporter."), },
					],
				},
			},
		},
		[AgentHostOTelOtlpProtocolSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.agentHost.otel.otlpProtocol', "Enterprise-managed OTLP wire protocol (`http/json`, `http/protobuf`, or `grpc`) for Copilot OpenTelemetry export. Policy-only: there is no user-facing setting; it carries the managed `telemetry.protocol` so the agent host's `OTEL_EXPORTER_OTLP_PROTOCOL` distinguishes protobuf from json."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
			// Policy-only delivery slot — no user-writable surface (mirrors `chat.plugins.extraMarketplaces`).
			included: false,
			tags: ['experimental', 'advanced'],
			// Owns `CopilotOtelOtlpProtocol`; passes the raw managed `telemetry.protocol` through so the
			// starters can set `OTEL_EXPORTER_OTLP_PROTOCOL` (the `exporterType` policy only carries transport).
			policy: {
				name: 'CopilotOtelOtlpProtocol',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedSettingValue(COPILOT_OTEL_PROTOCOL_KEY),
				managedSettings: {
					[COPILOT_OTEL_PROTOCOL_KEY]: { type: 'string' },
					[COPILOT_OTEL_FILE_PATH_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.otlpProtocol.policy',
						value: nls.localize('chat.agentHost.otel.otlpProtocol.policy', "Controls the enterprise-managed OTLP wire protocol (protobuf vs JSON) for Copilot OpenTelemetry export."),
					}
				},
			},
		},
		[AgentHostOTelOtlpEndpointSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.agentHost.otel.otlpEndpoint', "OTLP endpoint URL when exporter type is `otlp-http` or `otlp-grpc`. Configurable in user settings only. Sets `OTEL_EXPORTER_OTLP_ENDPOINT` inside the agent host process."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			// Owns `CopilotOtelEndpoint`.
			policy: {
				name: 'CopilotOtelEndpoint',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedSettingValue(COPILOT_OTEL_ENDPOINT_KEY),
				managedSettings: {
					[COPILOT_OTEL_ENDPOINT_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.otlpEndpoint.policy',
						value: nls.localize('chat.agentHost.otel.otlpEndpoint.policy', "Controls the enterprise-managed OTLP collector endpoint for Copilot OpenTelemetry export."),
					}
				},
			},
		},
		[AgentHostOTelCaptureContentSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.otel.captureContent', "When enabled, includes prompt and response content in OTel span attributes. Configurable in user settings only. Sets `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`. Privacy-sensitive: do not enable in environments that ship spans to shared sinks."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			// Owns `CopilotOtelCaptureContent`; explicit managed value wins, otherwise
			// `telemetry.lockCaptureContent` forces capture off.
			policy: {
				name: 'CopilotOtelCaptureContent',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedOTelCaptureContentValue,
				managedSettings: {
					[COPILOT_OTEL_CAPTURE_CONTENT_KEY]: { type: 'boolean' },
					[COPILOT_OTEL_LOCK_CAPTURE_CONTENT_KEY]: { type: 'boolean' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.captureContent.policy',
						value: nls.localize('chat.agentHost.otel.captureContent.policy', "Controls whether Copilot OpenTelemetry export captures prompt, response, and tool content."),
					}
				},
			},
		},
		// Shared with the Local extension; native runtimes resolve their own policy.
		[AgentHostOTelCaptureIdentitySettingId]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			included: false,
			policy: {
				name: 'CopilotOtelCaptureIdentity',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.140',
				value: managedSettingValue(COPILOT_OTEL_CAPTURE_IDENTITY_KEY),
				managedSettings: {
					[COPILOT_OTEL_CAPTURE_IDENTITY_KEY]: { type: 'boolean' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.captureIdentity.policy',
						value: nls.localize('chat.agentHost.otel.captureIdentity.policy', "Controls whether Copilot OpenTelemetry captures the authenticated account name, operating system username, and machine hostname. Independent of content capture."),
					}
				},
			},
		},
		[AgentHostOTelOutfileSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.agentHost.otel.outfile', "Output path for span JSON lines when exporter type is `file`. An enterprise-managed telemetry file path takes precedence over user settings. Sets `COPILOT_OTEL_FILE_EXPORTER_PATH`."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			// Owns `CopilotOtelOutfile`; supplies the managed file destination or suppresses local file export for an enterprise OTLP sink.
			policy: {
				name: 'CopilotOtelOutfile',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedOTelOutfileValue,
				managedSettings: {
					[COPILOT_OTEL_ENDPOINT_KEY]: { type: 'string' },
					[COPILOT_OTEL_PROTOCOL_KEY]: { type: 'string' },
					[COPILOT_OTEL_FILE_PATH_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.outfile.policy',
						value: nls.localize('chat.agentHost.otel.outfile.policy', "Controls the enterprise-managed file export destination for Copilot OpenTelemetry and prevents local file export when an enterprise OTLP destination is configured."),
					}
				},
			},
		},
		[AgentHostOTelDbSpanExporterEnabledSettingId]: {
			type: 'boolean',
			markdownDescription: nls.localize('chat.agentHost.otel.dbSpanExporter.enabled', "When enabled, the agent host persists every emitted OTel span to a local SQLite database. Configurable in user settings only. Spans can be inspected via the `Export Agent Host Traces Database` command. Compatible with external exporters: spans are written to SQLite *and* forwarded to the user-configured sink."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
		},
		[AgentHostOTelServiceNameSettingId]: {
			type: 'string',
			markdownDescription: nls.localize('chat.agentHost.otel.serviceName', "Enterprise-managed OTel `service.name` resource attribute for Copilot OpenTelemetry export. Policy-only: there is no user-facing setting; it carries the managed `telemetry.serviceName` so the agent host's `OTEL_SERVICE_NAME` identifies spans from this deployment."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
			// Policy-only delivery slot — no user-writable surface (mirrors `chat.agentHost.otel.otlpProtocol`).
			included: false,
			tags: ['experimental', 'advanced'],
			// Owns `CopilotOtelServiceName`; passes the raw managed `telemetry.serviceName` through so the
			// starters can set `OTEL_SERVICE_NAME` on the agent host process.
			policy: {
				name: 'CopilotOtelServiceName',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedSettingValue(COPILOT_OTEL_SERVICE_NAME_KEY),
				managedSettings: {
					[COPILOT_OTEL_SERVICE_NAME_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.serviceName.policy',
						value: nls.localize('chat.agentHost.otel.serviceName.policy', "Controls the enterprise-managed OTel `service.name` resource attribute for Copilot OpenTelemetry export."),
					}
				},
			},
		},
		[AgentHostOTelResourceAttributesSettingId]: {
			// Policy-only delivery slot — no user-writable surface (mirrors `chat.plugins.extraMarketplaces`).
			// Carried as a `{ [key]: string }` object; the starters serialize it into `OTEL_RESOURCE_ATTRIBUTES`.
			type: 'object',
			additionalProperties: { type: ['string'] as ['string'] },
			default: {},
			scope: ConfigurationScope.APPLICATION,
			included: false,
			tags: ['experimental', 'advanced'],
			markdownDescription: nls.localize('chat.agentHost.otel.resourceAttributes', "Enterprise-managed OTel resource attributes for Copilot OpenTelemetry export. Policy-only: there is no user-facing setting; it carries the managed `telemetry.resourceAttributes` map so the agent host's `OTEL_RESOURCE_ATTRIBUTES` includes the deployment's attributes."),
			policy: {
				name: 'CopilotOtelResourceAttributes',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedSettingValue(COPILOT_OTEL_RESOURCE_ATTRIBUTES_KEY),
				managedSettings: {
					[COPILOT_OTEL_RESOURCE_ATTRIBUTES_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.resourceAttributes.policy',
						value: nls.localize('chat.agentHost.otel.resourceAttributes.policy', "Controls the enterprise-managed OTel resource attributes for Copilot OpenTelemetry export."),
					}
				},
			},
		},
		// Extension-only policy delivery slot for managed OTLP exporter headers (e.g. auth tokens).
		// Deliberately NOT delivered to the agent host: headers would have to travel via env vars,
		// which the agent host leaks into the tool subprocesses it spawns, exposing the secret. The
		// Copilot Chat extension applies these headers directly to its OTLP exporter instead.
		['chat.agentHost.otel.headers']: {
			type: 'object',
			additionalProperties: { type: ['string'] as ['string'] },
			default: {},
			scope: ConfigurationScope.APPLICATION,
			included: false,
			tags: ['experimental', 'advanced'],
			markdownDescription: nls.localize('chat.agentHost.otel.headers', "Enterprise-managed OTLP exporter headers (e.g. auth tokens) for Copilot OpenTelemetry export. Policy-only and extension-only: applied directly to the Copilot Chat extension's OTLP exporter, never delivered to the agent host process."),
			policy: {
				name: 'CopilotOtelHeaders',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.127',
				value: managedSettingValue(COPILOT_OTEL_HEADERS_KEY),
				managedSettings: {
					[COPILOT_OTEL_HEADERS_KEY]: { type: 'string' },
				},
				localization: {
					description: {
						key: 'chat.agentHost.otel.headers.policy',
						value: nls.localize('chat.agentHost.otel.headers.policy', "Controls the enterprise-managed OTLP exporter headers for Copilot OpenTelemetry export."),
					}
				},
			},
		},
	} satisfies Record<string, AgentHostStarterConfigurationPropertySchema>
});
