/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Immutable state types for the sessions process protocol.
// See protocol.md for the full design rationale.
//
// Most types are imported from the auto-generated protocol layer
// (synced from the agent-host-protocol repo). This file adds VS Code-specific
// helpers and re-exports.

import { distinct } from '../../../../base/common/arrays.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { Schemas } from '../../../../base/common/network.js';
import { ExtUri, extUriBiasedIgnorePathCase, extUriIgnorePathCase, type IExtUri } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { URI as ResourceURI } from '../../../../base/common/uri.js';
import { getPullRequestUrlKey } from '../../../github/common/githubUrls.js';
import type { IProductService } from '../../../product/common/productService.js';
import { getWorkingDirectoryKey, getWorkingDirectoryScopeId } from '../agentHostWorkingDirectories.js';
import { isAgentWorkspaceContinuationMessage } from '../meta/agentWorkspaceContinuationMeta.js';
import { readToolCallMeta } from '../meta/agentToolCallMeta.js';
import { readUsageInfoMeta, type UsageInfoMeta } from '../meta/agentUsageMeta.js';
import { isMessageHiddenFromTranscript, isMessageRequestHiddenFromTranscript } from '../meta/agentMessageMeta.js';
import { readWorkingDirectoryKeyPolicy } from '../meta/agentWorkingDirectoryKeyPolicyMeta.js';
export { readUsageInfoMeta, type UsageInfoMeta } from '../meta/agentUsageMeta.js';
export { getInlineToolInput } from '../partialToolInput.js';
export { isMessageHiddenFromTranscript, isMessageRequestHiddenFromTranscript, readMessageSystemInitiatedLabel, withMessageHiddenFromTranscript, withMessageRequestHiddenFromTranscript, withMessageSystemInitiatedLabel } from '../meta/agentMessageMeta.js';
import { readLegacyTurnError } from './legacyProtocolCompatibility.js';
import {
	MessageKind,
	ResponsePartKind,
	SessionStatus,
	ToolCallStatus,
	TurnState,
	SessionLifecycle,
	TerminalState,
	ToolResultContentType,
	ToolResultFileEditContent,
	ChatOriginKind,
	ChatInteractivity,
	type ActiveTurn,
	type ChangesetState,
	type ChatState,
	type ChatSummary,
	type ChatOrigin,
	type CanvasState,
	type ErrorInfo,
	type ErrorResponsePart,
	type PendingMessage,
	type Turn,
	type AnnotationsState,
	type AutomationState,
	type AutomationRunState,
	type URI as ProtocolURI,
	type RootState,
	type SessionState,
	type SessionChatSummary,
	type SessionSummary,
	type TextRange,
	type ToolCallCancelledState,
	type ToolCallCompletedState,
	type ToolCallResult,
	type ToolCallState,
	type ToolResultContent,
	type ToolResultSubagentContent,
	type ToolResultTextContent,
	type UsageInfo,
	type Message,
} from './protocol/state.js';

import {
	MODEL_RESPONSE_CHANNEL_SCHEME,
	type ModelResponseState,
} from './protocol/extensions/ext-model-responses/state.js';

// Re-export everything from the protocol state module
export {
	ChangesetFileStatus, ChangesetOperationScope, ChangesetOperationStatus, ChangesetStatus, CustomizationLoadStatus,
	CustomizationType, MessageAttachmentKind, MessageKind,
	PendingMessageKind,
	PolicyState,
	ResponsePartKind,
	ChatInteractivity,
	ChatOriginKind,
	SessionLifecycle,
	SessionStatus, ToolCallCancellationReason, ToolCallConfirmationReason, ToolCallContributorKind, ToolCallRiskAssessmentKind, ToolCallRiskAssessmentStatus, ToolCallStatus,
	ToolResultContentType,
	TurnState, type ActiveTurn, type AgentCustomization, type AgentCapabilities, type AgentInfo, type AgentSelection, type Annotation, type AnnotationEntry, type AnnotationOrigin, type AnnotationsState, type AnnotationsSummary, type Changeset, type ChangesetFile,
	type ChangesetOperation, type ChangesetState, type ChatState, type ChatSummary, type ChatOrigin, type CanvasReference, type CanvasState, type ChildCustomization, type ClientPluginCustomization, type ConfigPropertySchema,
	type ConfigSchema,
	type ContentRef, type Customization, type CustomizationDegradedState,
	type CustomizationErrorState, type CustomizationLoadedState, type CustomizationLoadingState, type CustomizationLoadState, type DirectoryCustomization, type ErrorInfo, type HookCustomization, type FileEdit as ISessionFileDiff, type ToolResultEmbeddedResourceContent as IToolResultBinaryContent, type MarkdownResponsePart, type McpServerCustomization, type MessageAttachment,
	type MessageResourceAttachment, type MessageEmbeddedResourceAttachment, type MessageAnnotationsAttachment, type MessageChatAttachment, type ModelSelection, type PendingMessage, type PluginCustomization, type ProjectInfo, type PromptCustomization, type ReasoningResponsePart,
	type ErrorResponsePart, type ResponsePart,
	type RootState, type RuleCustomization, type SessionActiveClient,
	type AutomationState, type AutomationRunState,
	type SessionConfigState,
	type ChatConfigState,
	type SessionModelInfo,
	type SessionState,
	type SessionSummary, type SkillCustomization, type Snapshot, type StringOrMarkdown, type TerminalState, type TextRange,
	type ToolAnnotations,
	type ToolCallCancelledState,
	type ToolCallCompletedState,
	type ToolCallPendingConfirmationState,
	type ToolCallPendingResultConfirmationState,
	type ToolCallResponsePart,
	type ToolCallResult,
	type ToolCallRiskAssessment,
	type ToolCallRiskAssessmentCompleteState,
	type ToolCallRiskAssessmentLoadingState,
	type ToolCallRunningState,
	type ToolCallState,
	type ToolCallStreamingState,
	type ToolCallContributor,
	type ToolDefinition, type ToolInput, type ToolResultContent,
	type ToolResultFileEditContent,
	type TerminalCommandResult,
	type ToolResultSubagentContent,
	type ToolResultTerminalContent,
	type ToolResultTextContent,
	type Turn, type URI, type UsageInfo,
	type Message
} from './protocol/state.js';

export function getErrorResponsePart(turn: Turn | ActiveTurn | undefined): ErrorResponsePart | undefined {
	if (!turn) {
		return undefined;
	}
	const part = turn.responseParts.at(-1);
	return part?.kind === ResponsePartKind.Error ? part : undefined;
}

export function createErrorResponsePart(error: ErrorInfo, resumable = false): ErrorResponsePart {
	return {
		kind: ResponsePartKind.Error,
		error,
		...(resumable ? { resumable: true } : {}),
	};
}

export function mergeLogicalTurnUsage(previous: UsageInfo | undefined, current: UsageInfo | undefined): UsageInfo | undefined {
	if (!previous) {
		return current;
	}
	if (!current) {
		return previous;
	}

	const previousMeta = readUsageInfoMeta(previous);
	const currentMeta = readUsageInfoMeta(current);
	const cost = sumDefined(previousMeta.cost, currentMeta.cost);
	const totalNanoAiu = sumDefined(previousMeta.copilotUsage?.totalNanoAiu, currentMeta.copilotUsage?.totalNanoAiu);
	const turnTokenTotals = mergeTurnTokenTotals(previousMeta.turnTokenTotals, currentMeta.turnTokenTotals);
	const directTotalNanoAiu = sumDefined(previousMeta.directCopilotUsage?.totalNanoAiu, currentMeta.directCopilotUsage?.totalNanoAiu);
	const directTurnTokenTotals = mergeTurnTokenTotals(previousMeta.directTurnTokenTotals, currentMeta.directTurnTokenTotals);
	const meta = previous._meta !== undefined || current._meta !== undefined ? {
		...previous._meta,
		...current._meta,
		...(cost !== undefined ? { cost } : {}),
		...(previousMeta.copilotUsage || currentMeta.copilotUsage ? {
			copilotUsage: {
				...previousMeta.copilotUsage,
				...currentMeta.copilotUsage,
				...(totalNanoAiu !== undefined ? { totalNanoAiu } : {}),
			},
		} : {}),
		...(turnTokenTotals ? { turnTokenTotals } : {}),
		...(directTotalNanoAiu !== undefined ? { directCopilotUsage: { totalNanoAiu: directTotalNanoAiu } } : {}),
		...(directTurnTokenTotals ? { directTurnTokenTotals } : {}),
	} : undefined;

	return {
		...previous,
		...current,
		model: current.model ?? previous.model,
		...(meta ? { _meta: meta } : {}),
	};
}

function sumDefined(first: number | undefined, second: number | undefined): number | undefined {
	return first === undefined ? second : second === undefined ? first : first + second;
}

function mergeTurnTokenTotals(previous: UsageInfoMeta['turnTokenTotals'], current: UsageInfoMeta['turnTokenTotals']): UsageInfoMeta['turnTokenTotals'] {
	if (!previous && !current) {
		return undefined;
	}
	const totals = new Map<string, ITurnTokenTotal>();
	for (const total of [...previous ?? [], ...current ?? []]) {
		const existing = totals.get(total.model);
		totals.set(total.model, existing ? {
			model: total.model,
			inputTokens: existing.inputTokens + total.inputTokens,
			cachedTokens: existing.cachedTokens + total.cachedTokens,
			outputTokens: existing.outputTokens + total.outputTokens,
		} : { ...total });
	}
	return [...totals.values()];
}

/**
 * Singleton channel containing the host-owned automation catalogue.
 */
export const AHP_AUTOMATIONS_SCHEME = 'ahp-automations';
export const AUTOMATION_CATALOG_URI = `${AHP_AUTOMATIONS_SCHEME}://`;

/**
 * Returns whether `uri` identifies the singleton automation catalogue channel,
 * including forms normalized by the workbench {@link ResourceURI} class.
 */
export function isAhpAutomationCatalogChannel(uri: string): boolean {
	if (uri === AUTOMATION_CATALOG_URI) {
		return true;
	}
	try {
		return ResourceURI.parse(uri).scheme === AHP_AUTOMATIONS_SCHEME;
	} catch {
		return false;
	}
}

/** Returns whether `uri` identifies one automation-run channel. */
export function isAhpAutomationRunChannel(uri: string): boolean {
	try {
		return ResourceURI.parse(uri).scheme === 'ahp-automation-run';
	} catch {
		return false;
	}
}

/**
 * Whether `turn` is a hidden system notification the host appended purely to
 * carry a message (e.g. an Agent Merge status change). It never reaches the
 * provider and never captures a checkpoint, so it can never own file changes
 * and must be skipped when resolving a "last turn" for per-turn changes.
 *
 * A *visible* system notification (a background-agent completion, an Agent
 * Merge repair prompt) is a real turn and is deliberately not matched.
 * A hidden workspace-continuation request is also a real provider turn.
 */
export function isHostNoticeTurn(turn: { readonly message: Message }): boolean {
	return turn.message.origin.kind === MessageKind.SystemNotification
		&& (isMessageHiddenFromTranscript(turn.message) || isMessageRequestHiddenFromTranscript(turn.message))
		&& !isAgentWorkspaceContinuationMessage(turn.message);
}

/** Returns the last turn id that can own file changes, or `undefined` if there is none. */
export function lastAttributableTurnId(turns: readonly { readonly id: string; readonly message: Message }[] | undefined): string | undefined {
	if (!turns) {
		return undefined;
	}
	for (let i = turns.length - 1; i >= 0; i--) {
		if (!isHostNoticeTurn(turns[i])) {
			return turns[i].id;
		}
	}
	return undefined;
}

/** Whole-turn token consumption attributed to a single model. */
export interface ITurnTokenTotal {
	readonly model: string;
	readonly inputTokens: number;
	readonly cachedTokens: number;
	readonly outputTokens: number;
}

export interface IModelRoutedInfo {
	/** The key of the router in its model id: its name, for a router in the host's folders. */
	readonly router: string;
	/** What the router is shown as, when that is not {@link router}: its display name, or the name of a router a client registered. */
	readonly routerLabel?: string;
	/** The chosen route's name, when it has one. A chat stays on a named route by this name. */
	readonly routeName?: string;
	readonly chosenModel: string;
	/**
	 * The entry of the route's `model` that matched, when it is not the chosen model's id: a family
	 * such as `opus`, or a model on the user's own key. A chat stays on a route without a name by it,
	 * so the route can move to a newer model.
	 */
	readonly routeReference?: string;
	/** The user's note on the chosen model, when it decided the pick. */
	readonly preference?: string;
	/** The thinking effort the router chose for this turn. */
	readonly effort?: string;
	/** The context window the router asked for, when its file sets one and the model offers a choice. */
	readonly contextSize?: 'default' | 'long';
	/** That context window in tokens. */
	readonly contextTokens?: number;
	/** The turn ran on the model's larger context window, whether the router asked for it or the model defaults to it. */
	readonly longContext?: boolean;
	/** The model the router moved off on this turn. */
	readonly switchedFrom?: string;
	/** The router had no confident pick and used the user's first model. */
	readonly defaulted?: boolean;
	/** The chat stayed on the model it was already running. */
	readonly kept?: boolean;
	/** The router routes only a chat's first turn, so later turns keep this pick without being routed. */
	readonly firstTurnOnly?: boolean;
}

export interface IAutoModeResolvedInfo {
	readonly chosenModel: string;
	readonly reasoningBucket?: 'low' | 'medium' | 'high';
	readonly categoryScores?: Readonly<Record<string, number | undefined>>;
	readonly predictedLabel?: string;
	readonly confidence?: number;
	readonly candidateModels?: readonly string[];
	/**
	 * Display-only sentence from the routing service explaining why
	 * {@link chosenModel} was picked; it already names the model. Absent for
	 * on-device selections and when the service supplied no explanation.
	 */
	readonly selectionReason?: string;
}

/**
 * Mirrors the SDK's `SessionContextAttribution` shape — a flat list of
 * per-source entries describing what occupies the session's context window.
 */
export interface IContextAttributionData {
	readonly totalTokens: number;
	readonly entries: readonly IContextAttributionEntry[];
	readonly compactions: { readonly count: number };
}

export interface IContextAttributionEntry {
	readonly kind: string;
	readonly id: string;
	readonly label: string;
	readonly tokens: number;
	readonly parentId?: string;
	readonly attributes?: Readonly<Record<string, string | undefined>>;
}

/**
 * Whether a usage report actually records consumption, as opposed to merely
 * existing.
 *
 * A turn can carry a token-less {@link UsageInfo} that exists only to hold
 * routing metadata — notably a Copilot Auto turn restored from the event log,
 * which keeps `_meta.autoModeResolved` even though the usage event itself is
 * ephemeral and was never persisted. Callers that ask "does this turn have
 * usage?" almost always mean "does it have numbers to show", so route that
 * question through here rather than testing the object for truthiness.
 */
export function hasReportedUsage(usage: UsageInfo | undefined): boolean {
	if (!usage) {
		return false;
	}
	if (typeof usage.inputTokens === 'number' || typeof usage.outputTokens === 'number') {
		return true;
	}
	const meta = readUsageInfoMeta(usage);
	// Negative totals are treated as absent, matching how credits are read for display.
	return (typeof meta.copilotUsage?.totalNanoAiu === 'number' && meta.copilotUsage.totalNanoAiu >= 0)
		// A report can carry only the session total — a compaction billed while no turn
		// was active advances it without any per-event billing payload — and that is
		// still consumption worth showing.
		|| (typeof meta.copilotUsage?.sessionTotalNanoAiu === 'number' && meta.copilotUsage.sessionTotalNanoAiu >= 0)
		|| (typeof meta.cost === 'number' && meta.cost >= 0);
}

export {
	ChangesetOperationTargetKind, type ChangesetOperationFollowUp, type ChangesetOperationTarget
} from './protocol/commands.js';

// Canonical chat-input type names (the protocol renamed the former
// `SessionInput*` types to `ChatInput*` when input requests moved onto the
// chat channel). Re-exported here so consumers can import them from the glue
// layer.
export {
	ChatInputAnswerState,
	ChatInputAnswerValueKind,
	ChatInputQuestionKind,
	ChatInputResponseKind,
	type ChatInputAnswer,
	type ChatInputOption,
	type ChatInputQuestion,
	type ChatInputRequest,
	type InputRequestResponsePart,
} from './protocol/state.js';

// ---- File edit kind ---------------------------------------------------------

/**
 * The kind of file edit operation. Derived from the presence/absence of
 * `before`/`after` in {@link ToolResultFileEditContent}.
 */
export const enum FileEditKind {
	/** Content edit (same file URI, different content). */
	Edit = 'edit',
	/** File creation (no before state). */
	Create = 'create',
	/** File deletion (no after state). */
	Delete = 'delete',
	/** File rename/move (different before and after URIs). */
	Rename = 'rename',
}

// ---- Well-known URIs --------------------------------------------------------

/** URI for the root state subscription. */
export const ROOT_STATE_URI = 'ahp-root://';

/** Scheme used by {@link ROOT_STATE_URI}. */
export const AHP_ROOT_SCHEME = 'ahp-root';

/** Scheme used by resource-watch channel URIs (`ahp-resource-watch:/<encoded>`). */
export const AHP_RESOURCE_WATCH_SCHEME = 'ahp-resource-watch';

/**
 * Encode a resource-watch descriptor into its canonical channel URI. The
 * descriptor is serialised into the URI path so the receiver can recover
 * the watch parameters without any server-side bookkeeping — subscribe is
 * the only point where state is materialised (an `IFileService` watcher
 * is attached on the first subscriber and held through a grace window
 * after the last drops).
 */
export function buildResourceWatchChannelUri(descriptor: {
	readonly root: string;
	readonly recursive?: boolean;
	readonly excludes?: { items: readonly string[] };
	readonly includes?: { items: readonly string[] };
}): string {
	const payload: Record<string, unknown> = { root: descriptor.root };
	if (descriptor.recursive) { payload.recursive = true; }
	if (descriptor.excludes && descriptor.excludes.items.length > 0) {
		payload.excludes = [...descriptor.excludes.items];
	}
	if (descriptor.includes && descriptor.includes.items.length > 0) {
		payload.includes = [...descriptor.includes.items];
	}

	const json = encodeBase64(VSBuffer.fromString(JSON.stringify(payload)), false, true);
	return `${AHP_RESOURCE_WATCH_SCHEME}://r/${json}`;
}

/**
 * Inverse of {@link buildResourceWatchChannelUri}. Returns `undefined` if
 * `uri` is not a well-formed `ahp-resource-watch:` URI — callers should
 * surface that as a not-found error to the client.
 */
export function parseResourceWatchChannelUri(uri: string): {
	root: string;
	recursive: boolean;
	excludes?: { items: string[] };
	includes?: { items: string[] };
} | undefined {
	let parsed: ResourceURI;
	try {
		parsed = ResourceURI.parse(uri);
	} catch {
		return undefined;
	}
	if (parsed.scheme !== AHP_RESOURCE_WATCH_SCHEME) {
		return undefined;
	}
	const encoded = parsed.path.replace(/^\//, '');
	if (!encoded) {
		return undefined;
	}
	try {
		const payload = JSON.parse(decodeBase64(encoded).toString()) as { root?: unknown; recursive?: unknown; excludes?: unknown; includes?: unknown };
		if (typeof payload.root !== 'string') {
			return undefined;
		}

		return {
			root: payload.root,
			recursive: payload.recursive === true,
			...(Array.isArray(payload.excludes) ? { excludes: { items: payload.excludes.filter((x): x is string => typeof x === 'string') } } : {}),
			...(Array.isArray(payload.includes) ? { includes: { items: payload.includes.filter((x): x is string => typeof x === 'string') } } : {}),
		};
	} catch {
		return undefined;
	}
}

/** Returns `true` when `uri` identifies a resource-watch channel. */
export function isAhpResourceWatchChannel(uri: string): boolean {
	try {
		return ResourceURI.parse(uri).scheme === AHP_RESOURCE_WATCH_SCHEME;
	} catch {
		return false;
	}
}

export {
	AGENT_UTILITY_MODEL_META_KEY,
	MODEL_IS_HIDDEN_META_KEY,
	MODEL_RESPONSE_CHANNEL_SCHEME,
	MODEL_RESPONSES_META_KEY,
	ModelInputPartKind,
	ModelMessageRole,
	ModelResponseErrorType,
	ModelResponseLifecycleStatus,
	ModelStopReason,
	type ModelAssistantMessage,
	type ModelAssistantPart,
	type ModelDataPart,
	type ModelMessage,
	type ModelResponseCompletedLifecycleState,
	type ModelResponseFailedLifecycleState,
	type ModelResponseLifecycleState,
	type ModelResponseRunningLifecycleState,
	type ModelResponseState,
	type ModelResponsesAgentMeta,
	type ModelResponsesCapability,
	type ModelResponsesModelMeta,
	type ModelSystemMessage,
	type ModelTextPart,
	type ModelToolCall,
	type ModelToolCallResponsePart,
	type ModelToolResultContent,
	type ModelToolResultPart,
	type ModelUserMessage,
	type ModelUserPart,
} from './protocol/extensions/ext-model-responses/state.js';

/** Scheme of model response channels (`x-model-response:/<id>`), which a client creates with `x-createModelResponse`. */
export const AHP_MODEL_RESPONSE_SCHEME = MODEL_RESPONSE_CHANNEL_SCHEME;

/**
 * Returns `true` when `uri` identifies a model response channel. Such a channel is private to the connection that
 * created it and never survives the loss of that connection, so it is never part of `reconnect`.
 */
export function isAhpModelResponseChannel(uri: string): boolean {
	return uri.startsWith(`${AHP_MODEL_RESPONSE_SCHEME}:`);
}

/**
 * Returns `true` when `uri` identifies the root channel, regardless of
 * whether the caller passes the canonical wire form (`'ahp-root://'`) or a
 * variant that has been round-tripped through the workbench {@link URI} class
 * (which normalizes the authority-less form to `'ahp-root:'`). Always prefer
 * this helper over a direct `=== ROOT_STATE_URI` comparison so the two
 * spellings stay interchangeable.
 */
export function isAhpRootChannel(uri: string): boolean {
	if (uri === ROOT_STATE_URI) {
		return true;
	}
	try {
		return ResourceURI.parse(uri).scheme === AHP_ROOT_SCHEME;
	} catch {
		return false;
	}
}

/**
 * Mints a session-unique opaque id for a customization, derived from its
 * source URI and (when present) its `range` within the source. Plugins MAY
 * declare multiple children (e.g. MCP servers, hooks) inside the same
 * manifest file; including the range disambiguates them without an extra
 * mapping table.
 *
 * The range is appended as a reserved `#range=` query-style suffix; any
 * existing `#` in the URI is percent-encoded first so a source URI that
 * already contains a fragment cannot collide with a ranged id.
 */
export function customizationId(uri: string, range?: TextRange): string {
	if (!range) {
		return uri;
	}
	const safeUri = uri.replace(/#/g, '%23');
	return `${safeUri}#range=${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}`;
}

// ---- VS Code-specific derived types -----------------------------------------

/**
 * A tool call in a terminal state, stored in completed turns.
 */
export type ICompletedToolCall = ToolCallCompletedState | ToolCallCancelledState;

/**
 * Derived status type for the tool call lifecycle.
 */
export type ToolCallStatusString = ToolCallState['status'];

// ---- Tool output helper -----------------------------------------------------

/**
 * Extracts a plain-text tool output string from a tool call result's `content`
 * array. Joins all text-type content parts into a single string.
 *
 * Returns `undefined` if there are no text content parts.
 */
export function getToolOutputText(result: ToolCallResult): string | undefined {
	if (!result.content || result.content.length === 0) {
		return undefined;
	}

	const textParts: ToolResultTextContent[] = [];
	for (const c of result.content) {
		if (hasKey(c, { type: true }) && c.type === ToolResultContentType.Text) {
			textParts.push(c);
		}
	}
	if (textParts.length === 0) {
		return undefined;
	}
	return textParts.map(p => p.text).join('\n');
}

/**
 * Extracts file edit content entries from a tool call result's `content` array.
 * Returns an empty array if there are no file edit content parts.
 */
export function getToolFileEdits(result: ToolCallResult): ToolResultFileEditContent[] {
	if (!result.content || result.content.length === 0) {
		return [];
	}
	const edits: ToolResultFileEditContent[] = [];
	for (const c of result.content) {
		if (hasKey(c, { type: true }) && c.type === ToolResultContentType.FileEdit) {
			edits.push(c);
		}
	}
	return edits;
}

/**
 * Extracts the first subagent content entry from a tool call's `content` array.
 * Works with both completed tool call results and running tool call states.
 * Returns `undefined` if there are no subagent content parts.
 */
export function getToolSubagentContent(result: { content?: readonly ToolResultContent[] }): ToolResultSubagentContent | undefined {
	if (!result.content || result.content.length === 0) {
		return undefined;
	}
	for (const c of result.content) {
		if (hasKey(c, { type: true }) && c.type === ToolResultContentType.Subagent) {
			return c as ToolResultSubagentContent;
		}
	}
	return undefined;
}

// ---- Subagent URI helpers ---------------------------------------------------

const SUBAGENT_URI_SEGMENT = 'subagent';
const SUBAGENT_URI_MARKER = `/${SUBAGENT_URI_SEGMENT}/`;
const SUBAGENT_URI_PATH_REGEX = /^(?<parentPath>.+)\/subagent\/(?<toolCallId>.+)$/;

function asResourceUri(uri: ProtocolURI | ResourceURI): ResourceURI {
	return typeof uri === 'string' ? ResourceURI.parse(uri) : uri;
}

function getSubagentBasePath(parentSession: ProtocolURI | ResourceURI): { parent: ResourceURI; path: string } {
	const parent = asResourceUri(parentSession);
	const parentPath = parent.path.endsWith('/') ? parent.path.slice(0, -1) : parent.path;
	return { parent, path: `${parentPath}${SUBAGENT_URI_MARKER}` };
}

/**
 * Builds a subagent session URI from a parent session URI and tool call ID.
 * Convention: `{parentSessionUri}/subagent/{toolCallId}`
 */
export function buildSubagentSessionUri(parentSession: ProtocolURI | ResourceURI, toolCallId: string): string {
	const { parent, path } = getSubagentBasePath(parentSession);
	return parent.with({ path: `${path}${toolCallId}` }).toString();
}

/** Parses path-based subagent URIs and legacy Copilot fragment selections into their parent and tool call ID. */
export function parseSubagentSessionUri(uri: ProtocolURI | ResourceURI): { parentSession: ResourceURI; toolCallId: string } | undefined {
	const resource = asResourceUri(uri);
	const match = SUBAGENT_URI_PATH_REGEX.exec(resource.path);
	if (match?.groups) {
		return {
			parentSession: resource.with({ path: match.groups.parentPath }),
			toolCallId: match.groups.toolCallId,
		};
	}
	const legacyPrefix = `${SUBAGENT_URI_SEGMENT}/`;
	if (resource.scheme === 'copilotcli' && !resource.authority && !resource.query
		&& resource.fragment.startsWith(legacyPrefix) && resource.fragment.length > legacyPrefix.length) {
		return {
			parentSession: resource.with({ fragment: '' }),
			toolCallId: resource.fragment.slice(legacyPrefix.length),
		};
	}
	return undefined;
}

/**
 * Returns whether a session URI represents a subagent session.
 */
export function isSubagentSession(uri: ProtocolURI | ResourceURI): boolean {
	return parseSubagentSessionUri(uri) !== undefined;
}

/**
 * Builds the string prefix used by the state manager for cached subagent sessions.
 */
export function buildSubagentSessionUriPrefix(parentSession: ProtocolURI | ResourceURI): string {
	const { parent, path } = getSubagentBasePath(parentSession);
	return parent.with({ path }).toString();
}

// ---- Factory helpers --------------------------------------------------------

export function createRootState(): RootState {
	return {
		agents: [],
		activeSessions: 0,
	};
}

/**
 * Creates the initial flat {@link SessionState} for a session from its
 * root-channel {@link SessionSummary} catalog entry. Session metadata
 * ({@link SessionMetadata}) — and the shared `_meta` bag — are inlined directly
 * onto the state.
 */
export function createSessionState(summary: SessionSummary): SessionState {
	const state: SessionState = {
		provider: summary.provider,
		title: summary.title,
		status: summary.status,
		lifecycle: SessionLifecycle.Creating,
		activeClients: [],
		chats: [],
		defaultChat: undefined,
	};
	if (summary.activity !== undefined) { state.activity = summary.activity; }
	if (summary.project !== undefined) { state.project = summary.project; }
	if (summary.workingDirectories !== undefined) { state.workingDirectories = summary.workingDirectories; }
	if (summary.annotations !== undefined) { state.annotations = summary.annotations; }
	if (summary._meta !== undefined) { state._meta = summary._meta; }
	if (summary.origin !== undefined) { state.origin = summary.origin; }
	return state;
}

/**
 * Creates an empty {@link ChatState} for a chat. The summary fields are
 * denormalized onto the chat state per the protocol contract; callers pass
 * the chat's catalog summary and this seeds an empty conversation.
 */
export function createChatState(summary: ChatSummary): ChatState {
	return {
		resource: summary.resource,
		title: summary.title,
		status: summary.status,
		activity: summary.activity,
		modifiedAt: summary.modifiedAt,
		origin: summary.origin,
		interactivity: summary.interactivity,
		workingDirectories: summary.workingDirectories,
		...(summary.changes !== undefined ? { changes: summary.changes } : {}),
		...(summary.movable !== undefined ? { movable: summary.movable } : {}),
		...(summary.provider !== undefined ? { provider: summary.provider } : {}),
		turns: [],
		activeTurn: undefined,
	};
}

/**
 * Derives the default-chat {@link ChatSummary} for a session from its
 * {@link SessionSummary}. The default chat inherits the session's title,
 * activity status and activity, and is marked as a
 * {@link ChatOriginKind.User | user-originated} chat. Both the session and
 * chat `modifiedAt` are ISO-8601 strings, so it is carried over directly.
 */
export function createDefaultChatSummary(session: SessionSummary, chatUri: ProtocolURI): ChatSummary {
	const summary: ChatSummary = {
		resource: chatUri,
		title: session.title,
		status: session.status & STATUS_ACTIVITY_MASK,
		modifiedAt: session.modifiedAt,
		origin: { kind: ChatOriginKind.User },
	};
	if (session.activity !== undefined) { summary.activity = session.activity; }
	// `workingDirectories` is deliberately NOT copied: per the protocol it is a
	// per-chat SUBSET override and, when absent, the chat inherits the session's
	// full set of working directories (see `mergeSessionWithDefaultChat`).
	// Seeding it here would denormalize the session default onto every chat as a
	// fake override, which then goes stale when the session's working
	// directories are resolved later (e.g. a worktree resolved at
	// materialization).
	return summary;
}

/** Activity bits (0-4) of {@link SessionStatus}; the high bits carry orthogonal flags (IsRead / IsArchived). */
const STATUS_ACTIVITY_MASK = (1 << 5) - 1;

/** Whether the active turn has a `PendingConfirmation` tool call auto-approved by the session's bypass setting. */
function hasAutoApprovedPendingConfirmation(state: ChatState): boolean {
	return !!state.activeTurn?.responseParts.some(part =>
		part.kind === ResponsePartKind.ToolCall
		&& part.toolCall.status === ToolCallStatus.PendingConfirmation
		&& readToolCallMeta(part.toolCall).autoApproveBySetting === true,
	);
}

/** Whether the chat is genuinely blocked on user input (an open input request, an auth-required tool, or a non-auto-approved confirmation gate). */
function chatAwaitsUserInput(state: ChatState): boolean {
	return !!state.activeTurn?.responseParts.some(part => {
		// An open elicitation always awaits the user until it is answered.
		if (part.kind === ResponsePartKind.InputRequest) {
			return part.response === undefined;
		}
		if (part.kind !== ResponsePartKind.ToolCall) {
			return false;
		}
		const status = part.toolCall.status;
		// Result-confirmation and auth-required gates always require the user; a
		// parameter-confirmation gate only when it was not auto-approved.
		if (status === ToolCallStatus.PendingResultConfirmation || status === ToolCallStatus.AuthRequired) {
			return true;
		}
		return status === ToolCallStatus.PendingConfirmation
			&& readToolCallMeta(part.toolCall).autoApproveBySetting !== true;
	});
}

/**
 * Projects a chat's status for session-summary aggregation, demoting an
 * `InputNeeded` back to `InProgress` only when it is caused solely by an
 * auto-approved confirmation — otherwise a session with bypass approvals flashes
 * "input needed" in the sessions list while an auto-approved tool runs.
 */
function chatSummaryStatus(state: ChatState): SessionStatus {
	const status = state.status;
	if ((status & SessionStatus.InputNeeded) !== SessionStatus.InputNeeded) {
		return status;
	}
	// Only demote when we can positively attribute the InputNeeded to an
	// auto-approved confirmation with no genuine blocker present; otherwise (e.g.
	// a restored summary whose activeTurn is not loaded) preserve the status.
	if (hasAutoApprovedPendingConfirmation(state) && !chatAwaitsUserInput(state)) {
		return (status & ~STATUS_ACTIVITY_MASK) | SessionStatus.InProgress;
	}
	return status;
}

/**
 * Derives a {@link ChatSummary} from a fully-populated {@link ChatState} by
 * projecting out the denormalized summary fields. Used to keep the parent
 * session's `chats` catalog in sync with a chat's denormalized state.
 */
export function chatSummaryFromState(state: ChatState): ChatSummary {
	const summary: ChatSummary = {
		resource: state.resource,
		title: state.title,
		status: chatSummaryStatus(state),
		modifiedAt: state.modifiedAt,
	};
	if (state.activity !== undefined) { summary.activity = state.activity; }
	if (state.origin !== undefined) { summary.origin = state.origin; }
	if (state.interactivity !== undefined) { summary.interactivity = state.interactivity; }
	if (state.workingDirectories !== undefined) { summary.workingDirectories = state.workingDirectories; }
	if (state.changes !== undefined) { summary.changes = state.changes; }
	if (state.movable !== undefined) { summary.movable = state.movable; }
	if (state.provider !== undefined) { summary.provider = state.provider; }
	return summary;
}

/**
 * The effective interactivity of a chat given its session's archived state.
 *
 * `interactivity` is the general read-only mechanism (e.g. subagent worker
 * chats are `ReadOnly`). An archived session is read-only too, so its
 * interactive chats are downgraded to `ReadOnly`. `Hidden` chats stay hidden —
 * archiving only downgrades `Full` chats. Absent interactivity defaults to
 * `Full` for backward compatibility.
 *
 * The host uses this to enforce read-only turns off a single signal
 * ({@link isChatReadOnly}) rather than special-casing archived; the same rule
 * is mirrored client-side to hide the composer.
 */
export function effectiveChatInteractivity(interactivity: ChatInteractivity | undefined, sessionArchived: boolean): ChatInteractivity {
	if (interactivity === ChatInteractivity.Hidden) {
		return ChatInteractivity.Hidden;
	}
	if (sessionArchived) {
		return ChatInteractivity.ReadOnly;
	}
	return interactivity ?? ChatInteractivity.Full;
}

/**
 * Whether a chat rejects user-dispatched turns, given its own interactivity and
 * its session's archived state. `true` for `ReadOnly` chats (including archived
 * sessions' interactive chats). See {@link effectiveChatInteractivity}.
 */
export function isChatReadOnly(interactivity: ChatInteractivity | undefined, sessionArchived: boolean): boolean {
	return effectiveChatInteractivity(interactivity, sessionArchived) === ChatInteractivity.ReadOnly;
}

export function createActiveTurn(id: string, message: Message, startedAt: string): ActiveTurn {
	return {
		id,
		startedAt,
		message,
		responseParts: [],
		usage: undefined,
	};
}

export function getTurnError(turn: Turn | undefined): ErrorInfo | undefined {
	if (turn?.state !== TurnState.Error) {
		return undefined;
	}
	const part = turn.responseParts[turn.responseParts.length - 1];
	return part?.kind === ResponsePartKind.Error ? part.error : readLegacyTurnError(turn);
}

export const enum StateComponents {
	Root,
	Session,
	Chat,
	Terminal,
	Changeset,
	Annotations,
	AutomationCatalog,
	AutomationRun,
	Canvas,
	ModelResponse,
}

export type ComponentToState = {
	[StateComponents.Root]: RootState;
	[StateComponents.Session]: SessionState;
	[StateComponents.Chat]: ChatState;
	[StateComponents.Terminal]: TerminalState;
	[StateComponents.Changeset]: ChangesetState;
	[StateComponents.Annotations]: AnnotationsState;
	[StateComponents.AutomationCatalog]: AutomationState;
	[StateComponents.AutomationRun]: AutomationRunState;
	[StateComponents.Canvas]: CanvasState;
	[StateComponents.ModelResponse]: ModelResponseState;
};

// ---- Default chat URI helpers ----------------------------------------------

/** Scheme used by chat channel URIs (`ahp-chat://...`). */
export const AHP_CHAT_SCHEME = 'ahp-chat';

/** Chat id of the default chat that every session owns. */
export const DEFAULT_CHAT_ID = 'default';

/**
 * Derives the deterministic channel URI for a chat within a session. Every chat
 * — the default chat and any additional peer chats — encodes its owning session
 * URI into the path so producers and consumers can recover the session without a
 * lookup table (see {@link parseChatUri}). The chat id is carried in the URI
 * authority.
 *
 * `ahp-chat://<chatId>/<base64(sessionUri)>`
 */
export function buildChatUri(sessionUri: ProtocolURI | ResourceURI, chatId: string): string {
	const session = typeof sessionUri === 'string' ? sessionUri : sessionUri.toString();
	const encoded = encodeBase64(VSBuffer.fromString(session), false, true);
	return `${AHP_CHAT_SCHEME}://${chatId}/${encoded}`;
}

/**
 * Mints the URI of a new session's default chat. This is the minting scheme
 * for new default chats and may change (for example, to opaque URIs); it does
 * not find an existing session's default chat. Hosts read the recorded default
 * chat and clients read the advertised `SessionState.defaultChat`.
 */
export function buildDefaultChatUri(sessionUri: ProtocolURI | ResourceURI): string {
	return buildChatUri(sessionUri, DEFAULT_CHAT_ID);
}

const SUBAGENT_CHAT_ID = 'subagent';

export function buildSubagentChatUri(sessionUri: ProtocolURI | ResourceURI, toolCallId: string): string {
	const session = typeof sessionUri === 'string' ? sessionUri : sessionUri.toString();
	const encoded = encodeBase64(VSBuffer.fromString(session), false, true);
	return `${AHP_CHAT_SCHEME}://${SUBAGENT_CHAT_ID}/${encoded}/${encodeURIComponent(toolCallId)}`;
}

/**
 * Recovers the chat id of a chat channel URI. Returns `undefined` when `uri`
 * is not a well-formed chat URI. The session a chat URI was minted for is not
 * exposed: a chat's owner and storage come from the records that contain it.
 */
export function parseChatUri(uri: ProtocolURI | ResourceURI): { chatId: string } | undefined {
	let parsed: ResourceURI;
	try {
		parsed = typeof uri === 'string' ? ResourceURI.parse(uri) : uri;
	} catch {
		return undefined;
	}
	if (parsed.scheme !== AHP_CHAT_SCHEME || !parsed.authority) {
		return undefined;
	}
	const encoded = parsed.path.replace(/^\//, '');
	if (!encoded) {
		return undefined;
	}
	try {
		if (parsed.authority === SUBAGENT_CHAT_ID) {
			const [sessionPart, ...toolCallIdParts] = encoded.split('/');
			const toolCallId = toolCallIdParts.join('/');
			if (!sessionPart || !toolCallId) {
				return undefined;
			}
			// Validates the minted segment without exposing it.
			decodeBase64(sessionPart);
			return { chatId: `${SUBAGENT_CHAT_ID}/${decodeURIComponent(toolCallId)}` };
		}
		decodeBase64(encoded);
		return { chatId: parsed.authority };
	} catch {
		return undefined;
	}
}

const canonicalOpaqueChatPrefix = `${AHP_CHAT_SCHEME}:/`;

/**
 * The uuid of a canonical opaque chat URI (`ahp-chat:/<uuid>` with nothing
 * else), or `undefined` for any other resource.
 */
export function getCanonicalOpaqueChatUuid(resource: ResourceURI | string): string | undefined {
	const value = resource.toString();
	if (!value.startsWith(canonicalOpaqueChatPrefix)) {
		return undefined;
	}
	const uuid = value.slice(canonicalOpaqueChatPrefix.length);
	return isUUID(uuid) ? uuid : undefined;
}

/**
 * The client chat id (a chat resource fragment) of a chat. Deterministic per
 * URI so persisted fragments never change: the short uuid of a canonical
 * opaque chat, the parsed id of a shaped chat other than `default`, and the
 * full URI for everything else. The recorded default chat is addressed by an
 * empty fragment or {@link DEFAULT_CHAT_ID}, never by this id.
 */
export function getAgentHostChatId(resource: ResourceURI | string): string {
	const uuid = getCanonicalOpaqueChatUuid(resource);
	if (uuid !== undefined) {
		return uuid;
	}
	const chatId = parseChatUri(resource)?.chatId;
	return chatId !== undefined && chatId !== DEFAULT_CHAT_ID ? chatId : resource.toString();
}

const sessionChatResourceIndexes = new WeakMap<readonly Pick<ChatSummary, 'resource'>[], {
	readonly byResource: ReadonlyMap<string, ProtocolURI>;
	readonly byId: ReadonlyMap<string, ProtocolURI>;
}>();

/** Resolves a client chat id against the immutable catalog, preferring exact resources over short ids. */
export function getSessionChatResource(state: { readonly chats: readonly Pick<ChatSummary, 'resource'>[] }, chatId: string, defaultChat: ProtocolURI | undefined): ProtocolURI | undefined {
	if (chatId === DEFAULT_CHAT_ID) {
		return defaultChat;
	}
	let index = sessionChatResourceIndexes.get(state.chats);
	if (!index) {
		const byResource = new Map<string, ProtocolURI>();
		const byId = new Map<string, ProtocolURI>();
		for (const chat of state.chats) {
			const resource = chat.resource;
			const key = resource.toString();
			const id = getAgentHostChatId(resource);
			if (!byResource.has(key)) {
				byResource.set(key, resource);
			}
			if (!byId.has(id)) {
				byId.set(id, resource);
			}
		}
		index = { byResource, byId };
		sessionChatResourceIndexes.set(state.chats, index);
	}
	return index.byResource.get(chatId) ?? index.byId.get(chatId);
}

/** Returns `true` when `chatId` addresses the session's advertised `defaultChat` (rule 7 matching, exact URI first). */
export function isSessionDefaultChatId(state: { readonly chats: readonly Pick<ChatSummary, 'resource'>[] }, chatId: string, defaultChat: ProtocolURI | undefined): boolean {
	return defaultChat !== undefined && getSessionChatResource(state, chatId, defaultChat)?.toString() === defaultChat.toString();
}

/** Returns `true` when `uri` identifies a chat channel. */
export function isAhpChatChannel(uri: string): boolean {
	try {
		return ResourceURI.parse(uri).scheme === AHP_CHAT_SCHEME;
	} catch {
		return false;
	}
}

// ---- Session + default-chat composite --------------------------------------

/**
 * A single chat's effective session context: the shared {@link SessionState}
 * (working directories, active clients, config, customizations/MCP scope, …)
 * resolved for one chat and merged with that chat's conversation contents.
 *
 * The protocol moved turns and pending state off the session and onto a
 * per-chat channel, and lets a chat override the session's working directories
 * with a subset (e.g. {@link ChatState.workingDirectories}). This composite
 * recombines the session with one of its chats — default or peer — so consumers
 * read the chat's effective context and conversation through one object without
 * walking back to the session to re-derive shared state. The
 * {@link ISessionWithDefaultChat.workingDirectories} carry the chat's *effective*
 * working directories (its own subset override when present, else the session's
 * full set).
 */
export interface ISessionWithDefaultChat extends SessionState {
	/** Completed turns of this chat. */
	turns: Turn[];
	/** Currently in-progress turn of this chat. */
	activeTurn?: ActiveTurn;
	/** Steering message pending on this chat. */
	steeringMessage?: PendingMessage;
	/** Steering and queued messages pending on this chat. */
	queuedMessages?: PendingMessage[];
	/** Draft input of this chat. */
	draft?: Message;
}

/**
 * Projects a {@link SessionState} and one of its {@link ChatState | chats}
 * (default or peer) into that chat's {@link ISessionWithDefaultChat | effective
 * session context}. Per-chat overrides (the working-directories subset) are
 * layered over the session defaults, and the conversation fields are taken from
 * the chat. When the chat state is absent (e.g. not yet hydrated) the
 * conversation fields default to empty and the session defaults apply.
 */
export function mergeSessionWithDefaultChat(session: SessionState, chat: ChatState | undefined): ISessionWithDefaultChat {
	return {
		...session,
		workingDirectories: chat?.workingDirectories ?? session.workingDirectories,
		turns: chat?.turns ?? [],
		activeTurn: chat?.activeTurn,
		steeringMessage: chat?.steeringMessage,
		queuedMessages: chat?.queuedMessages,
		draft: chat?.draft,
	};
}

/**
 * Resolves the active turn of a session's default chat, if any.
 */
export function getActiveTurn(chat: ChatState | undefined): ActiveTurn | undefined {
	return chat?.activeTurn;
}

// ---- SessionMeta accessors -------------------------------------------------

/**
 * VS Code-side alias for the protocol's open `_meta` property bag on
 * {@link SessionState}. Keys SHOULD be namespaced (e.g. `git`, `vscode.foo`)
 * to avoid collisions; values MUST be JSON-serializable.
 */
export type SessionMeta = Record<string, unknown>;

/**
 * VS Code-side alias for the protocol's open `_meta` property bag on
 * {@link SessionSummary}. Keys SHOULD be namespaced (e.g. `git`, `vscode.foo`)
 * to avoid collisions; values MUST be JSON-serializable.
 */
export type SessionSummaryMeta = Record<string, unknown>;

/**
 * Reserved key under {@link SessionMeta} for the well-known git-state
 * payload. Value at this key, when present, MUST be shaped like
 * {@link ISessionGitState}. This is a VS Code-specific convention layered
 * on top of the protocol's generic `_meta` bag — the protocol itself does
 * not know about git state.
 */
export const SESSION_META_GIT_KEY = 'git';

/** Reserved key for Git state keyed by normalized working-directory scope. */
export const SESSION_META_GIT_DATA_KEY = 'gitData';

/** Host-authored scope ids keyed by their exact backend working-directory list. */
export const SESSION_META_WORKING_DIRECTORY_SCOPE_IDS_KEY = 'workingDirectoryScopeIds';

const fileMatchCaseUriComparer = new ExtUri(uri => uri.scheme !== Schemas.file);

/** The comparer that derives working-directory keys the way the session's host does. */
function getHostWorkingDirectoryUriComparer(meta: SessionSummaryMeta | undefined): IExtUri {
	switch (readWorkingDirectoryKeyPolicy(meta)) {
		case 'ignoreCase': return extUriIgnorePathCase;
		case 'matchCase': return fileMatchCaseUriComparer;
		default: return extUriBiasedIgnorePathCase;
	}
}

/**
 * Reserved key under {@link SessionMeta} for a single {@link ISessionGitHubState}
 * describing the session folder. It is never written to session state: clients
 * pass it in a new session's configuration to seed the session folder's state
 * (see {@link readSessionGitHubStateInput}), and sessions recorded before each
 * folder had its own state are migrated from it into
 * {@link SESSION_META_GITHUB_DATA_KEY} (see {@link withMigratedSessionGitHubState}).
 * This is a VS Code-specific convention layered on top of the protocol's generic
 * `_meta` bag — the protocol itself does not know about GitHub state.
 */
export const SESSION_META_GITHUB_KEY = 'github';

/** Reserved key for durable source-control workflow provenance. */
export const SESSION_META_SOURCE_CONTROL_KEY = 'vscode.sourceControl';

export const SESSION_META_PROMPT_CACHE_KEY = 'vscode.promptCache';

export const SESSION_META_MULTI_ROOT_KEY = 'multiRoot';

/** Reserved key for whether a provider-native session has not yet been adopted. */
export const SESSION_META_EXTERNAL_KEY = 'vscode.external';

const MAX_WORKSPACE_FILE_LENGTH = 4096;

/** Multi-root workspace provenance attached by the creating client. */
export interface ISessionMultiRootMetadata {
	readonly workspaceFile: string;
}

/** Reads validated multi-root workspace provenance from session metadata. */
export function readSessionMultiRootMetadata(meta: SessionMeta | undefined): ISessionMultiRootMetadata | undefined {
	return validateSessionMultiRootMetadata(meta?.[SESSION_META_MULTI_ROOT_KEY]);
}

/** Parses validated multi-root workspace provenance from its persisted JSON representation. */
export function parseSessionMultiRootMetadata(value: string | undefined): ISessionMultiRootMetadata | undefined {
	if (!value) {
		return undefined;
	}
	try {
		return validateSessionMultiRootMetadata(JSON.parse(value));
	} catch {
		return undefined;
	}
}

/** Returns session metadata with the multi-root workspace provenance updated or removed. */
export function withSessionMultiRootMetadata(meta: SessionMeta | undefined, multiRoot: ISessionMultiRootMetadata | undefined): SessionMeta | undefined {
	const next: SessionMeta = { ...meta };
	if (multiRoot) {
		next[SESSION_META_MULTI_ROOT_KEY] = multiRoot;
	} else {
		delete next[SESSION_META_MULTI_ROOT_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

function validateSessionMultiRootMetadata(value: unknown): ISessionMultiRootMetadata | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw.workspaceFile !== 'string' || raw.workspaceFile.length === 0 || raw.workspaceFile.length > MAX_WORKSPACE_FILE_LENGTH) {
		return undefined;
	}
	try {
		if (!ResourceURI.parse(raw.workspaceFile, true).scheme) {
			return undefined;
		}
	} catch {
		return undefined;
	}
	return { workspaceFile: raw.workspaceFile };
}

/** Latest known prompt-cache state for the model active in an agent session. */
export interface ISessionPromptCacheState {
	readonly modelId: string;
	readonly cacheExpiresAt: string;
}

/** Reads the latest known prompt-cache state from session metadata. */
export function readSessionPromptCacheState(meta: SessionMeta | undefined): ISessionPromptCacheState | undefined {
	const value = meta?.[SESSION_META_PROMPT_CACHE_KEY];
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	return typeof raw['modelId'] === 'string' && typeof raw['cacheExpiresAt'] === 'string'
		? { modelId: raw['modelId'], cacheExpiresAt: raw['cacheExpiresAt'] }
		: undefined;
}

/** Returns session metadata with the prompt-cache slot updated or removed. */
export function withSessionPromptCacheState(meta: SessionMeta | undefined, promptCache: ISessionPromptCacheState | undefined): SessionMeta | undefined {
	const next: SessionMeta = { ...meta };
	if (promptCache) {
		next[SESSION_META_PROMPT_CACHE_KEY] = promptCache;
	} else {
		delete next[SESSION_META_PROMPT_CACHE_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/** Reserved key for the harness-owned new-session folder-picker decision. */
export const SESSION_META_FOLDER_PICKER_KEY = 'vscode.folderPicker';

/**
 * Harness-owned decision about the multi-root new-session Folder picker for an
 * agent-host session, carried under {@link SessionMeta} at
 * {@link SESSION_META_FOLDER_PICKER_KEY}.
 *
 * The provider (harness) owns this because the signal differs per backend — for
 * example Copilot hides the picker when at most one workspace folder carries
 * hooks under `.github/hooks/` (pinning that folder as {@link primary} when
 * exactly one does), since the Copilot agent only applies hooks from the primary
 * working directory, and shows the picker when several folders carry hooks so
 * the user resolves the ambiguity. When {@link primary} is set, it names the
 * working directory the client should auto-select before the session starts.
 */
export interface ISessionFolderPickerDecision {
	/** Whether the client should hide the multi-root Folder picker. */
	readonly hidden: boolean;
	/**
	 * The working directory the client should auto-select as the primary, as a
	 * URI string. Present only when the harness pins a specific folder (it
	 * always accompanies `hidden: true`, but a `hidden` decision need not pin
	 * one — e.g. when no folder carries hooks the current selection is kept).
	 */
	readonly primary?: string;
}

/** Reads the validated folder-picker decision from session metadata. */
export function readSessionFolderPickerDecision(meta: SessionMeta | undefined): ISessionFolderPickerDecision | undefined {
	return validateSessionFolderPickerDecision(meta?.[SESSION_META_FOLDER_PICKER_KEY]);
}

/** Parses the validated folder-picker decision from its persisted JSON representation. */
export function parseSessionFolderPickerDecision(value: string | undefined): ISessionFolderPickerDecision | undefined {
	if (!value) {
		return undefined;
	}
	try {
		return validateSessionFolderPickerDecision(JSON.parse(value));
	} catch {
		return undefined;
	}
}

function validateSessionFolderPickerDecision(value: unknown): ISessionFolderPickerDecision | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw['hidden'] !== 'boolean') {
		return undefined;
	}
	const primary = raw['primary'];
	// `primary` is only valid on a hidden, pinned decision (see
	// ISessionFolderPickerDecision); reject the contradictory `{ hidden: false,
	// primary }` so malformed persisted/remote metadata can't make the client
	// both reveal the picker and auto-select/recreate the session.
	if (primary !== undefined && (typeof primary !== 'string' || primary.length === 0 || raw['hidden'] !== true)) {
		return undefined;
	}
	return primary !== undefined ? { hidden: true, primary } : { hidden: raw['hidden'] };
}

/** Returns session metadata with the folder-picker decision updated or removed. */
export function withSessionFolderPickerDecision(meta: SessionMeta | undefined, decision: ISessionFolderPickerDecision | undefined): SessionMeta | undefined {
	const next: SessionMeta = { ...meta };
	if (decision) {
		next[SESSION_META_FOLDER_PICKER_KEY] = decision.primary !== undefined
			? { hidden: decision.hidden, primary: decision.primary }
			: { hidden: decision.hidden };
	} else {
		delete next[SESSION_META_FOLDER_PICKER_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Git state of a session's working directory, carried under
 * {@link SessionMeta} at {@link SESSION_META_GIT_KEY}. Used by clients to
 * drive source-control affordances (e.g. PR/merge buttons in the Agents
 * app).
 *
 * All fields are optional — agents that do not track a particular field
 * should omit it rather than send a placeholder, so clients can distinguish
 * "unknown" from "known to be zero".
 */
export interface ISessionGitState {
	/** Whether the working directory has any Git remote. */
	readonly hasGitRemote?: boolean;
	/** Whether the working directory has a `github.com` git remote. */
	readonly hasGitHubRemote?: boolean;
	/** Current branch name. */
	readonly branchName?: string;
	/**
	 * Whether `HEAD` is detached, which is why {@link branchName} is absent.
	 * Distinguishes a legitimately branch-less checkout from git state left
	 * behind by a probe that failed before it could resolve the branch.
	 */
	readonly isDetachedHead?: boolean;
	/** Base branch the work targets (e.g. `main`). */
	readonly baseBranchName?: string;
	/**
	 * Full ref of the base branch Branch Changes compares against and describes (`refs/heads/...` or
	 * `refs/remotes/...`, e.g. `refs/remotes/origin/main`): the base recorded for the session, a short name recorded
	 * earlier as the ref it resolves to; without a recorded base, the default branch's remote-tracking branch when it
	 * exists, else the default branch. {@link baseBranchName} is the branch it names, without its remote.
	 */
	readonly baseBranchRef?: string;
	/** Upstream tracking branch (e.g. `origin/feature`). */
	readonly upstreamBranchName?: string;
	/**
	 * Full ref of {@link upstreamBranchName}: `refs/remotes/...` for a remote-tracking branch, or `refs/heads/...` when
	 * the branch tracks another local branch. Absent without an upstream, and in git state persisted before it existed.
	 */
	readonly upstreamBranchRef?: string;
	/**
	 * Default branch of the `origin` remote (e.g. `main`), read from
	 * `refs/remotes/origin/HEAD`. Unlike {@link baseBranchName}, it is never
	 * replaced by a configured base branch.
	 */
	readonly defaultBranchName?: string;
	/** Remote-tracking branch of {@link defaultBranchName} (e.g. `origin/main`), present only when that ref exists. */
	readonly defaultRemoteBranchName?: string;
	/** Number of commits the upstream branch has ahead of the local branch. */
	readonly incomingChanges?: number;
	/** Number of commits the local branch has ahead of the upstream branch. */
	readonly outgoingChanges?: number;
	/** Number of files with uncommitted changes. */
	readonly uncommittedChanges?: number;
	/** Whether the current branch has commits not contained in its local base branch. */
	readonly hasBaseBranchChanges?: boolean;
	/** GitHub repository owner parsed from the working copy's GitHub remote (preferring `origin`, falling back to the first GitHub remote). */
	readonly githubOwner?: string;
	/** GitHub owner parsed from the current branch's upstream or push remote. */
	readonly githubHeadOwner?: string;
	/** GitHub repository name parsed from the working copy's GitHub remote (preferring `origin`, falling back to the first GitHub remote). */
	readonly githubRepo?: string;
}

export const enum SessionSourceControlOutcome {
	Merge = 'merge',
	PullRequest = 'pullRequest',
}

/** Durable source-control workflow provenance for a session. */
export interface ISessionSourceControlState {
	readonly merge?: {
		/** Resulting target-branch HEAD after the most recent successful merge. */
		readonly commit: string;
	};
	readonly latestOutcome?: SessionSourceControlOutcome;
}

/** Reads validated source-control workflow provenance from session metadata. */
export function readSessionSourceControlState(meta: SessionMeta | undefined): ISessionSourceControlState | undefined {
	const value = meta?.[SESSION_META_SOURCE_CONTROL_KEY];
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}

	const raw = value as Record<string, unknown>;
	let merge: ISessionSourceControlState['merge'];
	const rawMerge = raw['merge'];
	if (rawMerge && typeof rawMerge === 'object' && !Array.isArray(rawMerge)) {
		const commit = (rawMerge as Record<string, unknown>)['commit'];
		merge = typeof commit === 'string' && commit.length > 0 ? { commit } : undefined;
	}

	const rawLatestOutcome = raw['latestOutcome'];
	const latestOutcome = rawLatestOutcome === SessionSourceControlOutcome.Merge || rawLatestOutcome === SessionSourceControlOutcome.PullRequest
		? rawLatestOutcome
		: undefined;
	if (!merge && (!latestOutcome || latestOutcome === SessionSourceControlOutcome.Merge)) {
		return undefined;
	}
	return { merge, latestOutcome };
}

/** Returns session metadata with source-control workflow provenance updated. */
export function withSessionSourceControlState(meta: SessionMeta | undefined, state: ISessionSourceControlState | undefined): SessionMeta | undefined {
	const next: SessionMeta = { ...meta };
	if (state) {
		next[SESSION_META_SOURCE_CONTROL_KEY] = state;
	} else {
		delete next[SESSION_META_SOURCE_CONTROL_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * GitHub state of a session, carried under {@link SessionMeta} at
 * {@link SESSION_META_GITHUB_KEY}. Used by clients to drive GitHub-specific
 * affordances (e.g. PR/merge buttons in the Agents app).
 *
 * All fields are optional — agents that do not track a particular field
 * should omit it rather than send a placeholder, so clients can distinguish
 * "unknown" from "known to be zero".
 */
export interface ISessionGitHubState {
	/** The owner of the GitHub repository. */
	readonly owner?: string;
	/** The name of the GitHub repository. */
	readonly repo?: string;
	/** GitHub pull request URLs found for the session's checkouts, most recent first. */
	readonly pullRequestUrls?: readonly string[];
	/** Pull requests that predate a folder-isolated session. An empty array is a captured baseline. */
	readonly initialPullRequestUrls?: readonly string[];
	/** Pull requests explicitly associated through user intent, most recent first. */
	readonly associatedPullRequestUrls?: readonly string[];
	/** Last host-observed state of {@link pullRequestStateUrl}. */
	readonly pullRequestState?: 'open' | 'closed' | 'merged';
	/** Pull request URL to which {@link pullRequestState} applies. */
	readonly pullRequestStateUrl?: string;
	/**
	 * The name of the branch the most recent {@link pullRequestUrls} entry was found (or created) for.
	 * A pull request always relates to a branch: when the working copy switches
	 * to a different branch the host keeps reporting the known pull request but
	 * resumes looking for one that belongs to the newly checked out branch.
	 */
	readonly pullRequestBranchName?: string;
}

/**
 * Whether the known pull request of `gitHubState` belongs to `branchName`.
 *
 * State persisted before pull requests were tracked per branch has no
 * {@link ISessionGitHubState.pullRequestBranchName}; such a pull request is
 * optimistically treated as belonging to the given branch so existing sessions
 * keep their pull request affordances until the host has verified which branch
 * it actually belongs to.
 */
export function hasSessionPullRequestForBranch(gitHubState: ISessionGitHubState | undefined, branchName: string | undefined): boolean {
	if (!gitHubState?.pullRequestUrls?.length) {
		return false;
	}
	return gitHubState.pullRequestBranchName === undefined || gitHubState.pullRequestBranchName === branchName;
}

/** Returns pull requests related to the session rather than inherited from its folder checkout. */
export function getSessionRelatedPullRequestUrls(gitHubState: ISessionGitHubState | undefined): readonly string[] {
	const pullRequestUrls = gitHubState?.pullRequestUrls ?? [];
	const initialPullRequestUrls = gitHubState?.initialPullRequestUrls;
	const initialUrls = new Set(initialPullRequestUrls?.map(url => url.toLowerCase()) ?? []);
	const associatedUrls = new Set(gitHubState?.associatedPullRequestUrls?.map(url => url.toLowerCase()) ?? []);
	return pullRequestUrls.filter(url => !initialUrls.has(url.toLowerCase()) || associatedUrls.has(url.toLowerCase()));
}

/** Maximum pull requests retained for a session. */
export const MAX_SESSION_PULL_REQUEST_REFERENCES = 10;

function normalizeSessionPullRequestUrls(urls: readonly string[]): string[] {
	const normalizedUrls = urls.map(url => {
		const match = /^https:\/\/(?<host>[^/]+)\/(?<owner>[^/]+)\/(?<repo>[^/]+)\/pull\/(?<number>\d+)\/?$/.exec(url);
		const groups = match?.groups;
		return groups
			? `https://${groups['host'].toLowerCase()}/${groups['owner']}/${groups['repo']}/pull/${groups['number']}`
			: url;
	});
	return distinct(normalizedUrls, getPullRequestUrlKey).slice(0, MAX_SESSION_PULL_REQUEST_REFERENCES);
}

/** Returns GitHub state with `pullRequestUrl` moved to the front of its bounded history. */
export function withMostRecentSessionPullRequest(gitHubState: ISessionGitHubState | undefined, pullRequestUrl: string, branchName: string): ISessionGitHubState {
	const pullRequestUrls = normalizeSessionPullRequestUrls([
		pullRequestUrl,
		...(gitHubState?.pullRequestUrls ?? [])
	]);
	const normalizedPullRequestUrl = pullRequestUrls[0]?.toLowerCase();
	const stateApplies = gitHubState?.pullRequestStateUrl?.toLowerCase() === normalizedPullRequestUrl;

	return {
		pullRequestUrls,
		pullRequestBranchName: branchName,
		...(stateApplies && gitHubState?.pullRequestState && gitHubState.pullRequestStateUrl
			? { pullRequestState: gitHubState.pullRequestState, pullRequestStateUrl: gitHubState.pullRequestStateUrl }
			: {}),
	};
}

/** Returns state that promotes a pull request from the folder baseline into the session. */
export function withMostRecentRelatedSessionPullRequest(gitHubState: ISessionGitHubState | undefined, pullRequestUrl: string, branchName: string): ISessionGitHubState {
	const next = withMostRecentSessionPullRequest(gitHubState, pullRequestUrl, branchName);
	const promotedUrl = normalizeSessionPullRequestUrls([pullRequestUrl])[0]?.toLowerCase();
	const initialPullRequestUrls = gitHubState?.initialPullRequestUrls;
	const associatedPullRequestUrls = normalizeSessionPullRequestUrls([
		pullRequestUrl,
		...(gitHubState?.associatedPullRequestUrls ?? [])
	]);
	return {
		...next,
		associatedPullRequestUrls,
		...(initialPullRequestUrls !== undefined ? {
			initialPullRequestUrls: initialPullRequestUrls.filter(url => url.toLowerCase() !== promotedUrl)
		} : {}),
	};
}

/** Returns state that records a pull request in the folder-session baseline. */
export function withInitialSessionPullRequest(gitHubState: ISessionGitHubState | undefined, pullRequestUrl?: string): ISessionGitHubState {
	return {
		initialPullRequestUrls: normalizeSessionPullRequestUrls([
			...(pullRequestUrl ? [pullRequestUrl] : []),
			...(gitHubState?.initialPullRequestUrls ?? [])
		])
	};
}

/** Parses a Git state payload, dropping fields with invalid types. */
export function parseSessionGitState(value: unknown): ISessionGitState | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const result: {
		hasGitRemote?: boolean;
		hasGitHubRemote?: boolean;
		branchName?: string;
		isDetachedHead?: boolean;
		baseBranchName?: string;
		baseBranchRef?: string;
		upstreamBranchName?: string;
		upstreamBranchRef?: string;
		defaultBranchName?: string;
		defaultRemoteBranchName?: string;
		incomingChanges?: number;
		outgoingChanges?: number;
		uncommittedChanges?: number;
		hasBaseBranchChanges?: boolean;
		githubOwner?: string;
		githubHeadOwner?: string;
		githubRepo?: string;
	} = {};
	if (typeof raw['hasGitRemote'] === 'boolean') { result.hasGitRemote = raw['hasGitRemote']; }
	if (typeof raw['hasGitHubRemote'] === 'boolean') { result.hasGitHubRemote = raw['hasGitHubRemote']; }
	if (typeof raw['branchName'] === 'string') { result.branchName = raw['branchName']; }
	if (typeof raw['isDetachedHead'] === 'boolean') { result.isDetachedHead = raw['isDetachedHead']; }
	if (typeof raw['baseBranchName'] === 'string') { result.baseBranchName = raw['baseBranchName']; }
	if (typeof raw['baseBranchRef'] === 'string') { result.baseBranchRef = raw['baseBranchRef']; }
	if (typeof raw['upstreamBranchName'] === 'string') { result.upstreamBranchName = raw['upstreamBranchName']; }
	if (typeof raw['upstreamBranchRef'] === 'string') { result.upstreamBranchRef = raw['upstreamBranchRef']; }
	if (typeof raw['defaultBranchName'] === 'string') { result.defaultBranchName = raw['defaultBranchName']; }
	if (typeof raw['defaultRemoteBranchName'] === 'string') { result.defaultRemoteBranchName = raw['defaultRemoteBranchName']; }
	if (typeof raw['incomingChanges'] === 'number') { result.incomingChanges = raw['incomingChanges']; }
	if (typeof raw['outgoingChanges'] === 'number') { result.outgoingChanges = raw['outgoingChanges']; }
	if (typeof raw['uncommittedChanges'] === 'number') { result.uncommittedChanges = raw['uncommittedChanges']; }
	if (typeof raw['hasBaseBranchChanges'] === 'boolean') { result.hasBaseBranchChanges = raw['hasBaseBranchChanges']; }
	if (typeof raw['githubOwner'] === 'string') { result.githubOwner = raw['githubOwner']; }
	if (typeof raw['githubHeadOwner'] === 'string') { result.githubHeadOwner = raw['githubHeadOwner']; }
	if (typeof raw['githubRepo'] === 'string') { result.githubRepo = raw['githubRepo']; }
	return result;
}

/** Reads the well-known Git state payload from {@link SessionMeta}. */
export function readSessionGitState(meta: SessionMeta | undefined): ISessionGitState | undefined {
	return parseSessionGitState(meta?.[SESSION_META_GIT_KEY]);
}

/**
 * Whether a session's git state should be recomputed because it does not
 * describe a usable checkout.
 *
 * A state that was never computed obviously qualifies. So does one that is
 * missing its branch without a detached `HEAD` to explain it: `git status` is
 * the only probe that reports the branch, so such a state is the residue of a
 * probe that failed, and consumers that key off the branch (Agent Merge binds
 * its pull request that way) stay stranded until it is recomputed. A detached
 * `HEAD` is a legitimate branch-less checkout and must not be mistaken for it,
 * or every caller would refresh in a loop against a repository that will never
 * report a branch.
 */
export function needsSessionGitStateRefresh(gitState: ISessionGitState | undefined): boolean {
	return gitState === undefined || (gitState.branchName === undefined && !gitState.isDetachedHead);
}

/**
 * Returns a new {@link SessionMeta} with the git-state payload set to
 * `gitState`, or with the git slot removed if `gitState` is `undefined`.
 * Returns `undefined` if the result would be empty.
 */
export function withSessionGitState(meta: SessionMeta | undefined, gitState: ISessionGitState | undefined): SessionMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (gitState !== undefined) {
		next[SESSION_META_GIT_KEY] = gitState;
	} else {
		delete next[SESSION_META_GIT_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/** Parses Git state keyed by normalized working-directory scope. */
export function parseSessionGitData(value: unknown): ReadonlyMap<string, ISessionGitState> {
	const states = new Map<string, ISessionGitState>();
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return states;
	}

	for (const [scopeId, raw] of Object.entries(value)) {
		const state = parseSessionGitState(raw);
		if (state) {
			states.set(scopeId, state);
		}
	}
	return states;
}

function parseStringMap(value: unknown): ReadonlyMap<string, string> {
	const entries = new Map<string, string>();
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return entries;
	}
	for (const [key, raw] of Object.entries(value)) {
		if (typeof raw === 'string') {
			entries.set(key, raw);
		}
	}
	return entries;
}

/** Reads Git state keyed by normalized working-directory scope. */
export function readSessionGitData(meta: SessionSummaryMeta | undefined): ReadonlyMap<string, ISessionGitState> {
	return parseSessionGitData(meta?.[SESSION_META_GIT_DATA_KEY]);
}

export function readWorkingDirectoryScopeIds(meta: SessionSummaryMeta | undefined): ReadonlyMap<string, string> {
	return parseStringMap(meta?.[SESSION_META_WORKING_DIRECTORY_SCOPE_IDS_KEY]);
}

function workingDirectoryScopeKey(workingDirectories: readonly string[]): string {
	return JSON.stringify(workingDirectories);
}

export function readWorkingDirectoryScopeId(meta: SessionSummaryMeta | undefined, workingDirectories: readonly string[]): string {
	return readWorkingDirectoryScopeIds(meta).get(workingDirectoryScopeKey(workingDirectories)) ?? getWorkingDirectoryScopeId(workingDirectories, getHostWorkingDirectoryUriComparer(meta));
}

export function withWorkingDirectoryScopeId(meta: SessionSummaryMeta | undefined, workingDirectories: readonly string[], scopeId = getWorkingDirectoryScopeId(workingDirectories)): SessionSummaryMeta | undefined {
	const scopes = new Map(readWorkingDirectoryScopeIds(meta));
	scopes.set(workingDirectoryScopeKey(workingDirectories), scopeId);
	const next: SessionSummaryMeta = { ...meta };
	next[SESSION_META_WORKING_DIRECTORY_SCOPE_IDS_KEY] = Object.fromEntries(scopes);
	return Object.keys(next).length > 0 ? next : undefined;
}

/** Reads the Git state recorded for one normalized working-directory scope. */
export function readFolderScopeGitState(meta: SessionSummaryMeta | undefined, scopeId: string): ISessionGitState | undefined {
	return readSessionGitData(meta).get(scopeId);
}

/** Returns `meta` with the Git state for one normalized working-directory scope replaced. */
export function withFolderScopeGitState(meta: SessionSummaryMeta | undefined, scopeId: string, gitState: ISessionGitState | undefined, workingDirectories?: readonly string[]): SessionSummaryMeta | undefined {
	const scopes = new Map(readSessionGitData(meta));
	if (gitState !== undefined) {
		scopes.set(scopeId, gitState);
	} else {
		scopes.delete(scopeId);
	}
	const next = withSessionGitData(meta, scopes);
	return workingDirectories ? withWorkingDirectoryScopeId(next, workingDirectories, scopeId) : next;
}

/** Returns `meta` with all normalized working-directory Git states replaced. */
export function withSessionGitData(meta: SessionSummaryMeta | undefined, scopes: ReadonlyMap<string, ISessionGitState>): SessionSummaryMeta | undefined {
	const next: SessionSummaryMeta = { ...meta };
	if (scopes.size > 0) {
		next[SESSION_META_GIT_DATA_KEY] = Object.fromEntries(scopes);
	} else {
		delete next[SESSION_META_GIT_DATA_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Reserved key under {@link SessionSummaryMeta} holding the GitHub and pull
 * request state of each session folder, keyed by working-directory key (see
 * `getWorkingDirectoryKey`). The session folder is the session's first working
 * directory. A session without working directories has no GitHub state. VS
 * Code-specific convention layered on top of the protocol's generic `_meta` bag.
 */
export const SESSION_META_GITHUB_DATA_KEY = 'githubData';

/** Host-authored folder keys keyed by their exact backend working directory. */
export const SESSION_META_WORKING_DIRECTORY_KEYS_KEY = 'workingDirectoryKeys';

/**
 * Parses a GitHub state payload. Returns `undefined` when the value is not a
 * plain object (e.g. an array or a primitive). Individual fields with wrong
 * types are silently dropped so partial state still propagates.
 */
export function parseSessionGitHubState(value: unknown): ISessionGitHubState | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const result: {
		owner?: string;
		repo?: string;
		pullRequestUrls?: readonly string[];
		initialPullRequestUrls?: readonly string[];
		associatedPullRequestUrls?: readonly string[];
		pullRequestState?: 'open' | 'closed' | 'merged';
		pullRequestStateUrl?: string;
		pullRequestBranchName?: string;
	} = {};

	if (typeof raw['owner'] === 'string') { result.owner = raw['owner']; }
	if (typeof raw['repo'] === 'string') { result.repo = raw['repo']; }
	const pullRequestUrls = Array.isArray(raw['pullRequestUrls'])
		? raw['pullRequestUrls'].filter((url): url is string => typeof url === 'string')
		: typeof raw['pullRequestUrl'] === 'string'
			? [raw['pullRequestUrl']]
			: [];
	if (pullRequestUrls.length > 0) {
		result.pullRequestUrls = normalizeSessionPullRequestUrls(pullRequestUrls);
	}
	if (Array.isArray(raw['initialPullRequestUrls'])) {
		result.initialPullRequestUrls = normalizeSessionPullRequestUrls(raw['initialPullRequestUrls'].filter((url): url is string => typeof url === 'string'));
	}
	if (Array.isArray(raw['associatedPullRequestUrls'])) {
		const associatedPullRequestUrls = normalizeSessionPullRequestUrls(raw['associatedPullRequestUrls'].filter((url): url is string => typeof url === 'string'));
		if (associatedPullRequestUrls.length > 0) {
			result.associatedPullRequestUrls = associatedPullRequestUrls;
		}
	}
	if (raw['pullRequestState'] === 'open' || raw['pullRequestState'] === 'closed' || raw['pullRequestState'] === 'merged') {
		result.pullRequestState = raw['pullRequestState'];
	}
	if (typeof raw['pullRequestStateUrl'] === 'string') { result.pullRequestStateUrl = raw['pullRequestStateUrl']; }
	if (typeof raw['pullRequestBranchName'] === 'string') { result.pullRequestBranchName = raw['pullRequestBranchName']; }
	return result;
}

/** Parses a {@link SESSION_META_GITHUB_DATA_KEY} payload into the GitHub state of each folder, keyed by working-directory key. */
export function parseSessionGitHubData(value: unknown): ReadonlyMap<string, ISessionGitHubState> {
	const states = new Map<string, ISessionGitHubState>();
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return states;
	}
	for (const [folderKey, raw] of Object.entries(value)) {
		const state = parseSessionGitHubState(raw);
		if (state) {
			states.set(folderKey, state);
		}
	}
	return states;
}

/**
 * Reads the GitHub state recorded for each folder, keyed by working-directory key.
 *
 * Unlike the other typed readers, this takes the raw {@link SessionSummaryMeta}
 * value rather than its parent {@link SessionState}: the sessions provider stores and
 * reads a detached meta snapshot without retaining the owning state.
 */
export function readSessionGitHubData(meta: SessionSummaryMeta | undefined): ReadonlyMap<string, ISessionGitHubState> {
	return parseSessionGitHubData(meta?.[SESSION_META_GITHUB_DATA_KEY]);
}

export function readWorkingDirectoryKeys(meta: SessionSummaryMeta | undefined): ReadonlyMap<string, string> {
	return parseStringMap(meta?.[SESSION_META_WORKING_DIRECTORY_KEYS_KEY]);
}

export function readWorkingDirectoryKey(meta: SessionSummaryMeta | undefined, workingDirectory: string): string {
	return readWorkingDirectoryKeys(meta).get(workingDirectory) ?? getWorkingDirectoryKey(workingDirectory, getHostWorkingDirectoryUriComparer(meta));
}

export function withWorkingDirectoryKey(meta: SessionSummaryMeta | undefined, workingDirectory: string, folderKey = getWorkingDirectoryKey(workingDirectory)): SessionSummaryMeta | undefined {
	const folders = new Map(readWorkingDirectoryKeys(meta));
	folders.set(workingDirectory, folderKey);
	const next: SessionSummaryMeta = { ...meta };
	next[SESSION_META_WORKING_DIRECTORY_KEYS_KEY] = Object.fromEntries(folders);
	return Object.keys(next).length > 0 ? next : undefined;
}

/** Reads the GitHub state of the folder with working-directory key `folderKey`. */
export function readFolderGitHubState(meta: SessionSummaryMeta | undefined, folderKey: string | undefined): ISessionGitHubState | undefined {
	return folderKey === undefined ? undefined : readSessionGitHubData(meta).get(folderKey);
}

/** Reads the GitHub state of the session folder, the session's first working directory. */
export function readSessionGitHubState(meta: SessionSummaryMeta | undefined, sessionWorkingDirectory: string | undefined): ISessionGitHubState | undefined {
	return readFolderGitHubState(meta, sessionWorkingDirectory === undefined ? undefined : readWorkingDirectoryKey(meta, sessionWorkingDirectory));
}

/**
 * Returns `meta` with the GitHub state of the folder with working-directory key
 * `folderKey` replaced, removing the entry when `gitHubState` is `undefined`.
 * Returns `meta` unchanged when `folderKey` is `undefined`, and `undefined` if
 * the result would be empty.
 */
export function withFolderGitHubState(meta: SessionSummaryMeta | undefined, folderKey: string | undefined, gitHubState: ISessionGitHubState | undefined, workingDirectory?: string): SessionSummaryMeta | undefined {
	if (folderKey === undefined) {
		return meta;
	}
	const folders = new Map(readSessionGitHubData(meta));
	if (gitHubState !== undefined) {
		folders.set(folderKey, gitHubState);
	} else {
		folders.delete(folderKey);
	}
	const next = withSessionGitHubData(meta, folders);
	return workingDirectory ? withWorkingDirectoryKey(next, workingDirectory, folderKey) : next;
}

/**
 * Reads the GitHub state of the session folder of a session state or summary:
 * its first working directory. Agent Merge and the pull request lifecycle
 * follow this folder's pull request.
 */
export function readSessionFolderGitHubState(session: { readonly _meta?: SessionSummaryMeta; readonly workingDirectories?: readonly string[] } | undefined): ISessionGitHubState | undefined {
	return readSessionGitHubState(session?._meta, session?.workingDirectories?.[0]);
}

/** Returns `meta` with the GitHub state of the session folder, the session's first working directory, replaced. */
export function withSessionGitHubState(meta: SessionSummaryMeta | undefined, sessionWorkingDirectory: string | undefined, gitHubState: ISessionGitHubState | undefined): SessionSummaryMeta | undefined {
	return withFolderGitHubState(meta, sessionWorkingDirectory === undefined ? undefined : getWorkingDirectoryKey(sessionWorkingDirectory), gitHubState);
}

/**
 * Returns `meta` with the GitHub state of every folder replaced by `folders`,
 * keyed by working-directory key. Returns `undefined` if the result would be empty.
 */
export function withSessionGitHubData(meta: SessionSummaryMeta | undefined, folders: ReadonlyMap<string, ISessionGitHubState>): SessionSummaryMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (folders.size > 0) {
		next[SESSION_META_GITHUB_DATA_KEY] = Object.fromEntries(folders);
	} else {
		delete next[SESSION_META_GITHUB_DATA_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Reads the GitHub state a client supplies under {@link SESSION_META_GITHUB_KEY}
 * in a new session's configuration for the session folder.
 */
export function readSessionGitHubStateInput(meta: SessionSummaryMeta | undefined): ISessionGitHubState | undefined {
	return parseSessionGitHubState(meta?.[SESSION_META_GITHUB_KEY]);
}

/**
 * Returns `meta` with the GitHub state a new session's folder starts with (see
 * {@link readSessionGitHubStateInput}), or with it removed if `gitHubState` is
 * `undefined`. Returns `undefined` if the result would be empty.
 */
export function withSessionGitHubStateInput(meta: SessionSummaryMeta | undefined, gitHubState: ISessionGitHubState | undefined): SessionSummaryMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (gitHubState !== undefined) {
		next[SESSION_META_GITHUB_KEY] = gitHubState;
	} else {
		delete next[SESSION_META_GITHUB_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Migrates the single GitHub state of a session recorded before each folder had
 * its own state: records `legacyState` (by default the one under
 * {@link SESSION_META_GITHUB_KEY} in `meta`) as the state of the session folder
 * unless that folder already has one, and removes the original entry. The state
 * is dropped for a session without working directories.
 */
export function withMigratedSessionGitHubState(meta: SessionSummaryMeta | undefined, sessionWorkingDirectory: string | undefined, legacyState = readSessionGitHubStateInput(meta)): SessionSummaryMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	delete next[SESSION_META_GITHUB_KEY];
	const folderKey = sessionWorkingDirectory === undefined ? undefined : getWorkingDirectoryKey(sessionWorkingDirectory);
	const withoutLegacy = Object.keys(next).length > 0 ? next : undefined;
	if (!legacyState || folderKey === undefined || readFolderGitHubState(withoutLegacy, folderKey)) {
		return withoutLegacy;
	}
	return withFolderGitHubState(withoutLegacy, folderKey, legacyState);
}

/**
 * Moves the GitHub state recorded for working directory `directory` to
 * `replacement`, for a folder whose checkout moved (for example into a
 * worktree). An existing entry for `replacement` is kept.
 */
export function withReplacedFolderGitHubState(meta: SessionSummaryMeta | undefined, directory: string, replacement: string): SessionSummaryMeta | undefined {
	const fromKey = getWorkingDirectoryKey(directory);
	const toKey = getWorkingDirectoryKey(replacement);
	const folders = readSessionGitHubData(meta);
	const state = folders.get(fromKey);
	if (fromKey === toKey || !state) {
		return meta;
	}
	const next = new Map(folders);
	next.delete(fromKey);
	if (!next.has(toKey)) {
		next.set(toKey, state);
	}
	return withWorkingDirectoryKey(withSessionGitHubData(meta, next), replacement, toKey);
}

/**
 * Every pull request URL related to the session across all of its folders,
 * deduplicated, including those of an original single-folder entry that was not
 * migrated yet (see {@link withMigratedSessionGitHubState}).
 */
export function getAllSessionRelatedPullRequestUrls(meta: SessionSummaryMeta | undefined): readonly string[] {
	const urls = new Map<string, string>();
	for (const state of [readSessionGitHubStateInput(meta), ...readSessionGitHubData(meta).values()]) {
		for (const url of getSessionRelatedPullRequestUrls(state)) {
			const key = getPullRequestUrlKey(url);
			if (!urls.has(key)) {
				urls.set(key, url);
			}
		}
	}
	return [...urls.values()];
}

/**
 * Reserved key under {@link SessionSummaryMeta} recording how deeply a session
 * was spawned via the `create_session` host tool (0 for a top-level, user-created
 * session). Used to bound recursive session creation. VS Code-specific convention
 * layered on top of the protocol's generic `_meta` bag.
 */
export const SESSION_META_SPAWN_DEPTH_KEY = 'agentHost/sessionSpawnDepth';

/**
 * Reads the `create_session` spawn depth from a {@link SessionSummaryMeta} bag,
 * returning `0` when the key is absent or not a finite number.
 */
export function readSessionSpawnDepth(meta: SessionSummaryMeta | undefined): number {
	const value = meta?.[SESSION_META_SPAWN_DEPTH_KEY];
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Returns a new {@link SessionSummaryMeta} with the `create_session` spawn depth
 * set to `depth`, preserving any other keys in the bag.
 */
export function withSessionSpawnDepth(meta: SessionSummaryMeta | undefined, depth: number): SessionSummaryMeta {
	return { ...meta, [SESSION_META_SPAWN_DEPTH_KEY]: depth };
}

export const SESSION_META_CREATED_BY_SESSION_KEY = 'agentHost/createdBySession';
export const AH_META_CREATED_BY_SESSION_DB_KEY = 'agentHost.createdBySession';

export interface ISessionCreationReference {
	readonly session: string;
	readonly chat?: string;
	readonly turnId?: string;
}

export function readSessionCreationReference(meta: SessionSummaryMeta | undefined): ISessionCreationReference | undefined {
	return parseSessionCreationReferenceValue(meta?.[SESSION_META_CREATED_BY_SESSION_KEY]);
}

function parseSessionCreationReferenceValue(value: unknown): ISessionCreationReference | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const candidate = value as { [key: string]: unknown };
	if (typeof candidate.session !== 'string') {
		return undefined;
	}
	return {
		session: candidate.session,
		...(typeof candidate.chat === 'string' ? { chat: candidate.chat } : {}),
		...(typeof candidate.turnId === 'string' ? { turnId: candidate.turnId } : {}),
	};
}

export function parseSessionCreationReference(value: string | undefined): ISessionCreationReference | undefined {
	if (!value) {
		return undefined;
	}
	try {
		return readSessionCreationReference({ [SESSION_META_CREATED_BY_SESSION_KEY]: JSON.parse(value) });
	} catch {
		return undefined;
	}
}

export function withSessionCreationReference(meta: SessionSummaryMeta | undefined, creationReference: ISessionCreationReference): SessionSummaryMeta {
	return { ...meta, [SESSION_META_CREATED_BY_SESSION_KEY]: creationReference };
}

export const SESSION_META_COMPARISON_KEY = 'agentHost/sessionComparison';

export type AgentSessionComparisonRole = 'attempt' | 'judge' | 'synthesis';

export interface IAgentSessionComparisonMetadata {
	readonly id: string;
	readonly role: AgentSessionComparisonRole;
	readonly attemptIndex?: number;
	readonly attemptCount: number;
}

export function readSessionComparisonMetadata(meta: SessionSummaryMeta | undefined): IAgentSessionComparisonMetadata | undefined {
	const value = meta?.[SESSION_META_COMPARISON_KEY];
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const candidate = value as { [key: string]: unknown };
	if (typeof candidate.id !== 'string' || candidate.id.length === 0 || candidate.id.length > 128
		|| (candidate.role !== 'attempt' && candidate.role !== 'judge' && candidate.role !== 'synthesis')
		|| !Number.isInteger(candidate.attemptCount) || (candidate.attemptCount as number) < 2
		|| (candidate.attemptIndex !== undefined && (!Number.isInteger(candidate.attemptIndex) || (candidate.attemptIndex as number) < 0 || (candidate.attemptIndex as number) >= (candidate.attemptCount as number)))
		|| (candidate.role === 'attempt') !== (candidate.attemptIndex !== undefined)
	) {
		return undefined;
	}
	return {
		id: candidate.id,
		role: candidate.role,
		attemptIndex: candidate.attemptIndex as number | undefined,
		attemptCount: candidate.attemptCount as number,
	};
}

export function withSessionComparisonMetadata(meta: SessionSummaryMeta | undefined, comparison: IAgentSessionComparisonMetadata): SessionSummaryMeta {
	return { ...meta, [SESSION_META_COMPARISON_KEY]: comparison };
}

/**
 * Reserved key under {@link SessionSummaryMeta} marking a session as
 * workspace-less: a session with no workspace/folder binding (surfaced in the
 * UI as a "Quick Chat"). Carried on the summary bag (not the full state) so
 * clients can group/style such sessions in session lists without subscribing to
 * full session state. VS Code-specific convention layered on the protocol's
 * generic `_meta` bag.
 */
export const SESSION_META_WORKSPACELESS_KEY = 'workspaceless';

/**
 * Session-database metadata key recording whether a session is workspace-less (a
 * workspace-less chat). Owned by the AH service: `AgentService` writes it centrally at
 * create/materialize and overlays it onto every agent's summary `_meta` in
 * `listSessions`; agents only read it (e.g. to pick the workspace-less system prompt
 * on resume) and never persist it themselves.
 */
export const AH_META_WORKSPACELESS_DB_KEY = 'agentHost.workspaceless';

/** Session-database marker indicating that retained turns include workspace-transition boundaries. */
export const AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY = 'agentHost.hasWorkspaceTransitions';

/** Summary metadata mirror of {@link AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY}. */
export const SESSION_META_HAS_WORKSPACE_TRANSITIONS_KEY = 'hasWorkspaceTransitions';

/** Blocks turns for a session whose provider could not be detached from an untrusted working directory. */
export const AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY = 'agentHost.workspaceConversionQuarantined';

/**
 * Session-database metadata key recording whether a session is archived. Written by
 * the AH orchestrator (`AgentSideEffects` on `SessionIsArchivedChanged`) and read by
 * both the orchestrator (`AgentService` restore/list) and agents (e.g. `CopilotAgent`
 * decides whether to recreate a missing worktree vs. resume read-only for history).
 * {@link AH_META_IS_DONE_DB_KEY} is the legacy name kept for sessions persisted before
 * the rename; readers fall back to it when {@link AH_META_IS_ARCHIVED_DB_KEY} is absent.
 */
export const AH_META_IS_ARCHIVED_DB_KEY = 'isArchived';

/** Timestamp written only when merged-session cleanup automatically archives a session. */
export const AH_META_AUTO_ARCHIVED_AT_DB_KEY = 'agentHost.autoArchivedAt';

/** Legacy metadata key for the archived flag; see {@link AH_META_IS_ARCHIVED_DB_KEY}. */
export const AH_META_IS_DONE_DB_KEY = 'isDone';

/**
 * Session-database metadata key recording the session aggregate read state. The
 * in-memory truth is {@link SessionStatus.IsRead}; chat state is stored separately.
 */
export const AH_META_IS_READ_DB_KEY = 'isRead';

/** Session-database metadata key recording the default chat's independent read state. */
export const AH_META_DEFAULT_CHAT_IS_READ_DB_KEY = 'defaultChatIsRead';

/** Returns `status` with `flag` set or cleared. */
export function withSessionStatusFlag(status: SessionStatus, flag: SessionStatus, set: boolean): SessionStatus {
	return set ? (status | flag) : (status & ~flag);
}

/** Whether the {@link SessionStatus.IsRead} flag bit is set. */
export function isSessionStatusRead(status: SessionStatus | undefined): boolean {
	return status !== undefined && (status & SessionStatus.IsRead) !== 0;
}

/**
 * Whether a chat participates in the containing session's aggregate read state.
 * Tool/subagent/hidden chats retain exact per-chat state without making the session unread.
 */
export function isChatInSessionReadAggregate(resource: ProtocolURI, origin?: ChatOrigin, interactivity?: ChatInteractivity): boolean {
	return origin?.kind !== ChatOriginKind.Tool
		&& interactivity !== ChatInteractivity.Hidden;
}

/** Whether the {@link SessionStatus.IsArchived} flag bit is set. */
export function isSessionStatusArchived(status: SessionStatus | undefined): boolean {
	return status !== undefined && (status & SessionStatus.IsArchived) !== 0;
}

/** Reads the archive flag from current chat status or a legacy AHP 0.9 summary. */
export function isSessionChatArchived(chat: SessionChatSummary & { readonly archived?: boolean }): boolean {
	return isSessionStatusArchived(chat.status) || chat.archived === true;
}

/**
 * Reads the workspace-less marker from {@link SessionSummaryMeta}. Returns
 * `true` only when the well-known key is present and set to boolean `true`.
 */
export function readSessionWorkspaceless(meta: SessionSummaryMeta | undefined): boolean {
	return meta?.[SESSION_META_WORKSPACELESS_KEY] === true;
}

/**
 * Returns a new {@link SessionSummaryMeta} with the workspace-less marker set,
 * or with the slot removed when `workspaceless` is `false`. Returns `undefined`
 * if the result would be empty.
 */
export function withSessionWorkspaceless(meta: SessionSummaryMeta | undefined, workspaceless: boolean): SessionSummaryMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (workspaceless) {
		next[SESSION_META_WORKSPACELESS_KEY] = true;
	} else {
		delete next[SESSION_META_WORKSPACELESS_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Summary `_meta` key listing the scratch folders (host-allocated per-chat folders of workspace-less
 * sessions) a session uses, as an array of folder URI strings.
 */
export const SessionScratchFoldersMetaKey = 'vscode.scratchFolders';

/** Reads the scratch folders of a session summary; `[]` when absent or not an array of non-empty strings. */
export function readSessionScratchFolders(meta: SessionSummaryMeta | undefined): readonly string[] {
	const value = meta?.[SessionScratchFoldersMetaKey];
	if (!Array.isArray(value) || !value.every(folder => typeof folder === 'string' && folder.length > 0)) {
		return [];
	}
	return value;
}

/** Returns a new {@link SessionSummaryMeta} listing `folders`, or without the slot when `folders` is empty; `undefined` if the result would be empty. */
export function withSessionScratchFolders(meta: SessionSummaryMeta | undefined, folders: readonly string[]): SessionSummaryMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (folders.length > 0) {
		next[SessionScratchFoldersMetaKey] = [...folders];
	} else {
		delete next[SessionScratchFoldersMetaKey];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/** Whether retained turns in this session include host-owned workspace transitions. */
export function readSessionHasWorkspaceTransitions(meta: SessionSummaryMeta | undefined): boolean {
	return meta?.[SESSION_META_HAS_WORKSPACE_TRANSITIONS_KEY] === true;
}

/** Returns summary metadata with the workspace-transition history marker updated. */
export function withSessionHasWorkspaceTransitions(meta: SessionSummaryMeta | undefined, hasTransitions: boolean): SessionSummaryMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (hasTransitions) {
		next[SESSION_META_HAS_WORKSPACE_TRANSITIONS_KEY] = true;
	} else {
		delete next[SESSION_META_HAS_WORKSPACE_TRANSITIONS_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Summary metadata listing the worktrees, among a session's working directories other than its first, that the host
 * created for single chats of the session it isolated, as `file` URI strings. They are worktrees of the session's
 * project, which a client may offer as locations of its folder. A VS Code convention layered on the protocol's `_meta`:
 * a host that omits it isolates chats all the same, and a client that ignores it lists no such worktree.
 */
export const SESSION_META_ISOLATED_CHAT_WORKTREES_KEY = 'vscode.isolatedChatWorktrees';

/** The isolated chat worktrees a session's summary metadata lists; none where it lists none, or not as strings. */
export function readSessionIsolatedChatWorktrees(meta: SessionSummaryMeta | undefined): readonly string[] {
	const value = meta?.[SESSION_META_ISOLATED_CHAT_WORKTREES_KEY];
	return Array.isArray(value) ? value.filter((directory): directory is string => typeof directory === 'string' && directory.length > 0) : [];
}

/** Returns summary metadata listing `worktrees` as the session's isolated chat worktrees, without the key when there are none. */
export function withSessionIsolatedChatWorktrees(meta: SessionSummaryMeta | undefined, worktrees: readonly string[]): SessionSummaryMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (worktrees.length) {
		next[SESSION_META_ISOLATED_CHAT_WORKTREES_KEY] = [...worktrees];
	} else {
		delete next[SESSION_META_ISOLATED_CHAT_WORKTREES_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/** Whether a provider-native session has not yet been adopted by the host. */
export function readSessionExternal(meta: SessionSummaryMeta | undefined): boolean {
	return meta?.[SESSION_META_EXTERNAL_KEY] === true;
}

/** Writes an explicit external flag so clearing it survives serialization and metadata-only refreshes. */
export function withSessionExternal(meta: SessionSummaryMeta | undefined, external: boolean): SessionSummaryMeta {
	return { ...meta, [SESSION_META_EXTERNAL_KEY]: external };
}

/**
 * `_meta` key marking a session as an un-adopted legacy Copilot CLI session
 * surfaced (only under the migrate setting) as adoptable. Clients read it to
 * avoid passively subscribing to — and thereby migrating — the session before
 * the user opens it. Cleared implicitly once the session is adopted (it no
 * longer surfaces as adoptable).
 */
export const SESSION_META_EHCLI_ADOPTABLE_KEY = 'ehcliAdoptable';

/** Whether the session is an un-adopted legacy Copilot CLI session surfaced as adoptable. */
export function readSessionEhcliAdoptable(meta: SessionSummaryMeta | undefined): boolean {
	return meta?.[SESSION_META_EHCLI_ADOPTABLE_KEY] === true;
}

/** Returns a new {@link SessionSummaryMeta} with the adoptable-legacy marker set. */
export function withSessionEhcliAdoptable(meta: SessionSummaryMeta | undefined): SessionSummaryMeta {
	return { ...meta, [SESSION_META_EHCLI_ADOPTABLE_KEY]: true };
}

/**
 * Session-DB key recording that a session was adopted from a legacy Copilot CLI
 * (extension-host) chat. Unlike {@link SESSION_META_EHCLI_ADOPTABLE_KEY} this
 * survives adoption, so consumers can keep treating the session as legacy for
 * the rest of its life — a migrated session must not change how it is listed.
 */
export const AH_META_EHCLI_ADOPTED_DB_KEY = 'agentHost.ehcliAdopted';

/** `_meta` key mirroring {@link AH_META_EHCLI_ADOPTED_DB_KEY} on a summary. */
export const SESSION_META_EHCLI_ADOPTED_KEY = 'ehcliAdopted';

/** Whether the session was adopted from a legacy Copilot CLI chat. */
export function readSessionEhcliAdopted(meta: SessionSummaryMeta | undefined): boolean {
	return meta?.[SESSION_META_EHCLI_ADOPTED_KEY] === true;
}

/** Returns a copy of `meta` with the adopted-legacy provenance marker updated. */
export function withSessionEhcliAdopted(meta: SessionSummaryMeta | undefined, adopted: boolean): SessionSummaryMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (adopted) {
		next[SESSION_META_EHCLI_ADOPTED_KEY] = true;
	} else {
		delete next[SESSION_META_EHCLI_ADOPTED_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Session-DB key recording the id of the final turn that existed when a legacy
 * Copilot CLI session was adopted. It marks the boundary between the migrated
 * (checkpoint-less) history and any turns added after adoption, so a consumer
 * that substitutes the session-wide changeset for a migrated turn's absent
 * per-turn changeset (see the chat editor fallback) can target exactly that
 * turn and never a post-adoption one.
 */
export const AH_META_EHCLI_LAST_TURN_DB_KEY = 'agentHost.ehcliLastMigratedTurn';

/** `_meta` key mirroring {@link AH_META_EHCLI_LAST_TURN_DB_KEY} on a summary. */
export const SESSION_META_EHCLI_LAST_TURN_KEY = 'ehcliLastMigratedTurn';

/** The id of the last turn migrated when the legacy Copilot CLI session was adopted, if recorded. */
export function readSessionEhcliLastMigratedTurn(meta: SessionSummaryMeta | undefined): string | undefined {
	const value = meta?.[SESSION_META_EHCLI_LAST_TURN_KEY];
	return typeof value === 'string' && value ? value : undefined;
}

/** Returns a copy of `meta` with the last-migrated-turn marker set, or unchanged when `turnId` is empty. */
export function withSessionEhcliLastMigratedTurn(meta: SessionSummaryMeta | undefined, turnId: string | undefined): SessionSummaryMeta | undefined {
	if (!turnId) {
		return meta;
	}
	return { ...meta, [SESSION_META_EHCLI_LAST_TURN_KEY]: turnId };
}

/**
 * Whether a session should be matched against a workspace folder by its project
 * (repository) root in addition to its working directories. True only for
 * legacy Copilot CLI sessions, which run out of a worktree outside the
 * repository; agent-host-native worktree sessions are deliberately not surfaced
 * in a window opened on their source repository.
 */
export function readSessionMatchesByProjectRoot(meta: SessionSummaryMeta | undefined): boolean {
	return readSessionEhcliAdoptable(meta) || readSessionEhcliAdopted(meta);
}

// ---- RootState _meta accessors ---------------------------------------------

/**
 * VS Code-side alias for the protocol's open `_meta` property bag on
 * {@link RootState}. Keys SHOULD be namespaced to avoid collisions; values MUST
 * be JSON-serializable.
 */
export type RootMeta = Record<string, unknown>;

/**
 * Reserved key under {@link RootMeta} for the well-known host-build payload.
 * Value at this key, when present, MUST be shaped like {@link IHostBuildInfo}.
 * This is a VS Code-specific convention layered on top of the protocol's
 * generic `_meta` bag — the protocol itself does not know about build info.
 */
export const ROOT_META_HOST_BUILD_KEY = 'hostBuild';

/**
 * Build information about the program hosting the agent host (the VS Code CLI),
 * carried under {@link RootMeta} at {@link ROOT_META_HOST_BUILD_KEY}. Lets a
 * client see which build is hosting it — useful when inspecting the output of a
 * remote agent host.
 *
 * All fields except {@link version} are optional — a build that does not track
 * a particular field should omit it.
 */
export interface IHostBuildInfo {
	/** Product version (e.g. `1.96.0`). */
	readonly version: string;
	/** Commit SHA of the build, if known. */
	readonly commit?: string;
	/** Build date (ISO 8601), if known. */
	readonly date?: string;
	/** Release quality (e.g. `stable`, `insider`), if known. */
	readonly quality?: string;
}

/**
 * Derives {@link IHostBuildInfo} from the host's {@link IProductService}.
 */
export function hostBuildInfoFromProduct(productService: IProductService): IHostBuildInfo {
	return {
		version: productService.version,
		commit: productService.commit,
		date: productService.date,
		quality: productService.quality,
	};
}

/**
 * Reads the well-known host-build payload from {@link RootMeta}, if present.
 * Returns `undefined` when the meta bag is absent or the value at the host-build
 * key is not a plain object with a string `version`. Optional fields with wrong
 * types are silently dropped.
 */
export function readHostBuildInfo(state: RootState | undefined): IHostBuildInfo | undefined {
	const meta = state?._meta;
	const value = meta?.[ROOT_META_HOST_BUILD_KEY];
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw['version'] !== 'string') {
		return undefined;
	}
	const result: { version: string; commit?: string; date?: string; quality?: string } = {
		version: raw['version'],
	};
	if (typeof raw['commit'] === 'string') { result.commit = raw['commit']; }
	if (typeof raw['date'] === 'string') { result.date = raw['date']; }
	if (typeof raw['quality'] === 'string') { result.quality = raw['quality']; }
	return result;
}

/**
 * Returns a new {@link RootMeta} with the host-build payload set to
 * `buildInfo`, or with the slot removed if `buildInfo` is `undefined`. Returns
 * `undefined` if the result would be empty.
 */
export function withHostBuildInfo(meta: RootMeta | undefined, buildInfo: IHostBuildInfo | undefined): RootMeta | undefined {
	const next: { [key: string]: unknown } = { ...meta };
	if (buildInfo !== undefined) {
		next[ROOT_META_HOST_BUILD_KEY] = buildInfo;
	} else {
		delete next[ROOT_META_HOST_BUILD_KEY];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Formats {@link IHostBuildInfo} as a short single-line human-readable string,
 * e.g. `1.96.0 (commit abc1234, 2024-01-02T03:04:05Z, insider)`.
 */
export function formatHostBuildInfo(info: IHostBuildInfo): string {
	const details: string[] = [];
	if (info.commit) { details.push(`commit ${info.commit}`); }
	if (info.date) { details.push(info.date); }
	if (info.quality) { details.push(info.quality); }
	return details.length > 0 ? `${info.version} (${details.join(', ')})` : info.version;
}
