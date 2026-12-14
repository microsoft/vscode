/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Mutable } from '../../../../../base/common/types.js';
import { hasAgentMetadata } from '../metadata.js';
import { imageGenerationToolMetaKey, readImageGenerationToolMetadata, type IImageGenerationToolMetadata } from './agentImageGenerationMeta.js';
import { ISandboxNetworkRestrictions, isSandboxNetworkRestrictions } from '../../../../sandbox/common/sandboxSettingsResolutionHelper.js';
import { isSandboxPathGrant, type ISandboxPathGrant } from '../../sandboxPathGrant.js';

export const copilotCliToolInputContract = 'copilot-cli-v1';

/** What the path of a native `view` tool call named. */
export type ViewedResourceType = 'file' | 'directory';

/** Anything carrying a tool call's `_meta` bag (persisted state or wire actions). */
interface IHasToolCallMeta {
	readonly _meta?: Record<string, unknown>;
}

/**
 * Well-known typed view over a tool call's open `_meta` bag. Producers and
 * consumers agree on these keys here so the two sides can't drift; always read
 * the bag through {@link readToolCallMeta}, which validates each field and drops
 * wrong-typed values.
 */
export interface IToolCallMeta {
	readonly [imageGenerationToolMetaKey]?: IImageGenerationToolMetadata;
	/** Provider-measured execution duration for display, in milliseconds. */
	readonly 'vscode.toolCallDurationMs'?: number;
	/** Declares the input schema of a native tool, never a client- or MCP-contributed implementation. */
	readonly 'vscode.toolInputContract'?: typeof copilotCliToolInputContract;
	/** What the path of a completed native `view` call named, which its input does not say. Absent when the runtime did not report it. */
	readonly 'vscode.viewedResourceType'?: ViewedResourceType;
	/** Trusted Copilot host snapshot for integrated-browser client tools. Absent for other tools and harnesses. */
	readonly 'vscode.copilotSandboxNetworkRestrictions'?: ISandboxNetworkRestrictions;
	readonly 'agentHost.sandboxBypass'?: boolean;
	readonly 'vscode.sandboxPathGrant'?: ISandboxPathGrant;
	/** Why Assisted permissions left this confirmation to the user without a judge verdict to show, when it excluded or failed to review it. */
	readonly 'vscode.assistedApprovalNotice'?: string;
	/** The host accepts optional feedback about this Assisted permissions prompt with the user's decision. */
	readonly 'vscode.assistedApprovalFeedbackAccepted'?: true;
	/** A user's hook denied this failed call, as correlated by the host. Absent for any other failure, including the host's own denials. */
	readonly 'vscode.deniedByHook'?: IToolCallHookDenialMeta;
	/**
	 * VS Code rendering hint. `terminal` routes the call to the command/output
	 * renderer, `subagent` to the subagent UI, `search` to the search renderer,
	 * and `read` keeps incomplete resource arguments out of streaming display;
	 * everything else falls through to the generic invocation renderer. Set by
	 * the agent adapter, never matched on raw tool name by the renderer.
	 */
	readonly toolKind?: ToolKind;
	/** Shell language for a `terminal` tool call (drives syntax highlighting). */
	readonly language?: string;
	/**
	 * Working directory of a `terminal` tool call's command, verbatim in its
	 * execution environment's path syntax. Shown before approval because the
	 * same relative command line runs different programs in different directories.
	 */
	readonly 'vscode.terminalWorkingDirectory'?: string;
	/** Execution environment of a `terminal` tool call's command, when it is not the agent host's own machine. */
	readonly 'vscode.terminalEnvironment'?: string;
	/** Short task description for a `subagent` tool call (e.g. "Find related files"). */
	readonly subagentDescription?: string;
	/** Agent name for a `subagent` tool call (e.g. "explore"). */
	readonly subagentAgentName?: string;
	/**
	 * Chat URI of the subagent this tool call spawns, stamped by the host (see {@link buildSubagentChatUri}); the resource may not be registered yet.
	 * A `modelRouterDecision` call names the chat that holds its decisions, which the catalog records under the first call that named it.
	 */
	readonly subagentChatUri?: string;
	/** The turn of {@link subagentChatUri}'s chat that holds the decision of a `modelRouterDecision` call. */
	readonly 'vscode.subagentChatTurnId'?: string;
	/** Originating MCP server name, when the call came from an MCP server. */
	readonly mcpServerName?: string;
	/**
	 * User-facing label for the originating MCP server (e.g. "Slack" for a
	 * Connector). Presentation only; {@link mcpServerName} stays the identity.
	 * When absent, display {@link mcpServerName}.
	 */
	readonly 'vscode.mcpServerDisplayName'?: string;
	/** Originating MCP tool name, when the call came from an MCP server. */
	readonly mcpToolName?: string;
	/** MCP App render data, when the call exposes an interactive App surface. */
	readonly ui?: IToolCallUiMeta;
	/**
	 * Set by the host's side-effect layer when the call was auto-approved
	 * because of an `autoApprove` session-config setting (rather than an
	 * explicit user action), so the client can render it as setting-driven.
	 */
	readonly autoApproveBySetting?: boolean;
	/** Transient runtime corpus for the local client tool-search invocation. */
	readonly toolSearchCandidates?: readonly IToolSearchCandidate[];
	/** Latest progress message from a running tool; transient, meaningful only while Running. */
	readonly progressMessage?: string;
	/** Presentation-only Fusion phase, not an SDK tool call or a separately addressable subagent chat. */
	readonly fusionPhase?: IFusionPhaseMeta;
}

const fusionPhaseStatuses = ['running', 'succeeded', 'failed', 'cancelled'] as const;
export type AgentFusionPhaseStatus = typeof fusionPhaseStatuses[number];
const knownFusionPhaseStatuses: ReadonlySet<string> = new Set(fusionPhaseStatuses);

const maxMcpServerDisplayNameLength = 256;

const toolCallMetaKeys = [
	imageGenerationToolMetaKey,
	'vscode.toolCallDurationMs',
	'vscode.toolInputContract',
	'vscode.viewedResourceType',
	'vscode.copilotSandboxNetworkRestrictions',
	'vscode.sandboxPathGrant',
	'vscode.assistedApprovalNotice',
	'vscode.assistedApprovalFeedbackAccepted',
	'vscode.deniedByHook',
	'vscode.terminalWorkingDirectory',
	'vscode.terminalEnvironment',
	'vscode.mcpServerDisplayName',
	'agentHost.sandboxBypass', 'toolKind', 'language', 'subagentDescription', 'subagentAgentName', 'subagentChatUri', 'vscode.subagentChatTurnId',
	'mcpServerName', 'mcpToolName', 'autoApproveBySetting', 'toolSearchCandidates', 'progressMessage', 'fusionPhase',
] as const;

export function hasVSCodeToolCallMeta(source: IHasToolCallMeta): boolean {
	return hasAgentMetadata(source, toolCallMetaKeys);
}

export interface IFusionPhaseMeta {
	readonly fusionId: string;
	readonly phaseId: string;
	readonly model: string;
	readonly status: AgentFusionPhaseStatus;
	readonly startedAt: number;
	readonly duration?: number;
	/**
	 * Set when the host shows Copilot Fusion passes inline (`chat.experimental.fusionInlinePasses.enabled`):
	 * the pass is a row in the transcript and its output follows it, instead of a phase pill with a child chat.
	 */
	readonly presentation?: 'pass';
	/** The runtime's kind of pass, such as `primary`, `judge`, `repair`, `draft`, `critic`, `revision` or `follow_up`. */
	readonly phaseKind?: string;
	/** The workflow pattern of the run, such as `cascade` or `critique`. */
	readonly pattern?: string;
	/** Whether the pass ran in the root conversation or an isolated, read-only review conversation. */
	readonly scope?: 'root' | 'review';
	/** A review's outcome. */
	readonly verdict?: FusionPassVerdict;
	/** A review's score out of 5. */
	readonly score?: number;
	/** Why a failed pass failed, as the runtime reported it. */
	readonly failureReason?: string;
	/** The AI credits the pass used, in nano-AIU. */
	readonly nanoAiu?: number;
	/** Markdown the row shows as the pass's own output: a review's verdict, or a pass's saved final output after a reload. */
	readonly output?: string;
	/** The output is the pass's saved final output, read back after a reload. */
	readonly outputSaved?: boolean;
}

export type FusionPassVerdict = 'approved' | 'changesRequested';

/** The hook that denied a tool call, under {@link IToolCallMeta}'s `vscode.deniedByHook`. */
export interface IToolCallHookDenialMeta {
	/** The agent's hook event name, such as `preToolUse`. */
	readonly hookType: string;
	/** The hook that failed and so denied the call. Absent when the hook denied the call itself. */
	readonly source?: string;
}

const maxHookDenialFieldLength = 1024;

function readHookDenial(value: unknown): IToolCallHookDenialMeta | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const isField = (field: unknown): field is string => typeof field === 'string' && field.trim().length > 0 && field.length <= maxHookDenialFieldLength;
	if (!isField(raw.hookType) || raw.source !== undefined && !isField(raw.source)) {
		return undefined;
	}
	return raw.source === undefined ? { hookType: raw.hookType } : { hookType: raw.hookType, source: raw.source };
}

/** Minimal metadata needed to embed and rank a deferred tool. */
export interface IToolSearchCandidate {
	readonly name: string;
	readonly description: string;
}

/**
 * The set of VS Code-recognized tool-call rendering kinds. Add a new value here
 * (and teach the renderer to handle it) rather than matching on tool name.
 */
export type ToolKind = 'terminal' | 'subagent' | 'fusionPhase' | 'modelRouterDecision' | 'search' | 'read';

/**
 * MCP App render data carried under {@link IToolCallMeta.ui}. Clients gate
 * mounting the App webview on both a `resourceUri` and a `channel` being
 * present.
 */
export interface IToolCallUiMeta {
	/** The MCP App's UI resource URI (an `ui://` resource the App renders). */
	readonly resourceUri: string;
	/** AHP `mcp://` channel the App's sub-RPCs route back through, when ready. */
	readonly channel?: string;
}

function isToolKind(value: unknown): value is ToolKind {
	return value === 'terminal' || value === 'subagent' || value === 'fusionPhase' || value === 'modelRouterDecision' || value === 'search' || value === 'read';
}

function readFusionPhase(value: unknown): IFusionPhaseMeta | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const data = value as Partial<IFusionPhaseMeta>;
	if (typeof data.fusionId !== 'string' || typeof data.phaseId !== 'string' || typeof data.model !== 'string'
		|| typeof data.status !== 'string' || !knownFusionPhaseStatuses.has(data.status)
		|| typeof data.startedAt !== 'number' || !Number.isFinite(data.startedAt)
		|| (data.duration !== undefined && (typeof data.duration !== 'number' || !Number.isFinite(data.duration) || data.duration < 0))) {
		return undefined;
	}
	const isText = (field: unknown, maxLength: number): field is string => typeof field === 'string' && field.length > 0 && field.length <= maxLength;
	const isCount = (field: unknown): field is number => typeof field === 'number' && Number.isFinite(field) && field >= 0;
	const result: Mutable<IFusionPhaseMeta> = {
		fusionId: data.fusionId, phaseId: data.phaseId, model: data.model, status: data.status as AgentFusionPhaseStatus, startedAt: data.startedAt,
		...(data.duration !== undefined ? { duration: data.duration } : {}),
	};
	if (data.presentation === 'pass') { result.presentation = 'pass'; }
	if (isText(data.phaseKind, 64)) { result.phaseKind = data.phaseKind; }
	if (isText(data.pattern, 64)) { result.pattern = data.pattern; }
	if (data.scope === 'root' || data.scope === 'review') { result.scope = data.scope; }
	if (data.verdict === 'approved' || data.verdict === 'changesRequested') { result.verdict = data.verdict; }
	if (isCount(data.score)) { result.score = data.score; }
	if (isText(data.failureReason, 1024)) { result.failureReason = data.failureReason; }
	if (isCount(data.nanoAiu)) { result.nanoAiu = data.nanoAiu; }
	if (isText(data.output, 100_000)) { result.output = data.output; }
	if (data.outputSaved === true) { result.outputSaved = true; }
	return result;
}

function readToolCallUiMeta(value: unknown): IToolCallUiMeta | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw.resourceUri !== 'string' || raw.resourceUri.length === 0) {
		return undefined;
	}
	const result: Mutable<IToolCallUiMeta> = { resourceUri: raw.resourceUri };
	if (typeof raw.channel === 'string' && raw.channel.length > 0) {
		result.channel = raw.channel;
	}
	return result;
}

function readToolSearchCandidates(value: unknown): readonly IToolSearchCandidate[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const result: IToolSearchCandidate[] = [];
	for (const candidate of value) {
		if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
			return undefined;
		}
		const raw = candidate as Record<string, unknown>;
		if (typeof raw.name !== 'string' || typeof raw.description !== 'string') {
			return undefined;
		}
		result.push({
			name: raw.name,
			description: raw.description,
		});
	}
	return result;
}

/**
 * Reads the well-known {@link IToolCallMeta} keys from a tool call's `_meta`
 * bag, dropping unknown keys and wrong-typed values.
 */
export function readToolCallMeta(source: IHasToolCallMeta): IToolCallMeta {
	const meta = source._meta;
	if (!meta) {
		return {};
	}
	const result: Mutable<IToolCallMeta> = {};
	const durationMs = meta['vscode.toolCallDurationMs'];
	if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
		result['vscode.toolCallDurationMs'] = durationMs;
	}
	if (meta['vscode.toolInputContract'] === copilotCliToolInputContract) {
		result['vscode.toolInputContract'] = copilotCliToolInputContract;
	}
	const viewedResourceType = meta['vscode.viewedResourceType'];
	if (viewedResourceType === 'file' || viewedResourceType === 'directory') {
		result['vscode.viewedResourceType'] = viewedResourceType;
	}
	const networkRestrictions = meta['vscode.copilotSandboxNetworkRestrictions'];
	if (isSandboxNetworkRestrictions(networkRestrictions)) {
		result['vscode.copilotSandboxNetworkRestrictions'] = networkRestrictions;
	}
	if (typeof meta['agentHost.sandboxBypass'] === 'boolean') { result['agentHost.sandboxBypass'] = meta['agentHost.sandboxBypass']; }
	if (isSandboxPathGrant(meta['vscode.sandboxPathGrant'])) { result['vscode.sandboxPathGrant'] = meta['vscode.sandboxPathGrant']; }
	const assistedApprovalNotice = meta['vscode.assistedApprovalNotice'];
	if (typeof assistedApprovalNotice === 'string' && assistedApprovalNotice.trim()) { result['vscode.assistedApprovalNotice'] = assistedApprovalNotice; }
	if (meta['vscode.assistedApprovalFeedbackAccepted'] === true) { result['vscode.assistedApprovalFeedbackAccepted'] = true; }
	const deniedByHook = readHookDenial(meta['vscode.deniedByHook']);
	if (deniedByHook) { result['vscode.deniedByHook'] = deniedByHook; }
	if (isToolKind(meta.toolKind)) { result.toolKind = meta.toolKind; }
	if (typeof meta.language === 'string') { result.language = meta.language; }
	const terminalWorkingDirectory = meta['vscode.terminalWorkingDirectory'];
	if (typeof terminalWorkingDirectory === 'string' && terminalWorkingDirectory) { result['vscode.terminalWorkingDirectory'] = terminalWorkingDirectory; }
	const terminalEnvironment = meta['vscode.terminalEnvironment'];
	if (typeof terminalEnvironment === 'string' && terminalEnvironment) { result['vscode.terminalEnvironment'] = terminalEnvironment; }
	if (typeof meta.subagentDescription === 'string') { result.subagentDescription = meta.subagentDescription; }
	if (typeof meta.subagentAgentName === 'string') { result.subagentAgentName = meta.subagentAgentName; }
	if (typeof meta.subagentChatUri === 'string') { result.subagentChatUri = meta.subagentChatUri; }
	if (typeof meta['vscode.subagentChatTurnId'] === 'string') { result['vscode.subagentChatTurnId'] = meta['vscode.subagentChatTurnId']; }
	if (typeof meta.mcpServerName === 'string') { result.mcpServerName = meta.mcpServerName; }
	const rawMcpServerDisplayName = meta['vscode.mcpServerDisplayName'];
	const mcpServerDisplayName = typeof rawMcpServerDisplayName === 'string' ? rawMcpServerDisplayName.trim() : undefined;
	if (mcpServerDisplayName && mcpServerDisplayName.length <= maxMcpServerDisplayNameLength) { result['vscode.mcpServerDisplayName'] = mcpServerDisplayName; }
	if (typeof meta.mcpToolName === 'string') { result.mcpToolName = meta.mcpToolName; }
	if (typeof meta.progressMessage === 'string') { result.progressMessage = meta.progressMessage; }
	const imageGeneration = readImageGenerationToolMetadata(source);
	if (imageGeneration) { result[imageGenerationToolMetaKey] = imageGeneration; }
	const fusionPhase = readFusionPhase(meta.fusionPhase);
	if (fusionPhase) { result.fusionPhase = fusionPhase; }
	if (typeof meta.autoApproveBySetting === 'boolean') { result.autoApproveBySetting = meta.autoApproveBySetting; }
	const toolSearchCandidates = readToolSearchCandidates(meta.toolSearchCandidates);
	if (toolSearchCandidates) { result.toolSearchCandidates = toolSearchCandidates; }
	const ui = readToolCallUiMeta(meta.ui);
	if (ui) { result.ui = ui; }
	return result;
}

/**
 * Identifies tool calls that the host adds to show what happened, such as a Fusion phase or a
 * model router's decision. No agent ran them as a tool, so none is told when they complete.
 * Producers must stamp `_meta.toolKind` on every lifecycle action.
 */
export function isPresentationOnlyToolCall(source: IHasToolCallMeta): boolean {
	const { toolKind } = readToolCallMeta(source);
	return toolKind === 'fusionPhase' || toolKind === 'modelRouterDecision';
}

/**
 * Serializes a typed {@link IToolCallMeta} into the `_meta` record, dropping
 * `undefined` entries and returning `undefined` when empty. Build a tool call's
 * `_meta` through this so producers stay in lock-step with
 * {@link readToolCallMeta}.
 */
export function toToolCallMeta(meta: IToolCallMeta): Record<string, unknown> | undefined {
	const result: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(meta)) {
		if (value !== undefined) {
			result[key] = value;
		}
	}
	return Object.keys(result).length > 0 ? result : undefined;
}
