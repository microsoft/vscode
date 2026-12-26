/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AssistantMessageToolRequest, Attachment, BinaryAssetData, SessionEvent, SessionEventPayload, ToolExecutionCompleteContent, ToolExecutionCompleteContentResource, ToolExecutionCompleteContentShellExit, ToolExecutionCompleteData, ToolExecutionCompleteResult } from '@microsoft/copilot-sdk';
import { decodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { basename } from '../../../../base/common/path.js';
import { basename as resourceBasename } from '../../../../base/common/resources.js';
import { hasKey, isString } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { hasSavedMessageText, restoreRecordedResponseParts, type IRecordedResponseParts } from './copilotReasoningTiming.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { AgentSession, COPILOT_CLI_AGENT_PROVIDER_ID } from '../../common/agent.js';
import { stripRedundantCdPrefix } from '../../common/commandLineHelpers.js';
import { getToolCallDurationMs, readToolCallMeta, toToolCallMeta, type IToolCallUiMeta, type ToolKind } from '../../common/meta/agentToolCallMeta.js';
import { IFileEditRecord, ISessionDatabase, IToolResultResource, MAX_TOOL_RESULT_RESOURCE_BYTES } from '../../common/sessionDataService.js';
import { MessageAttachmentKind, type ContentRef, type MessageAttachment } from '../../common/state/protocol/state.js';
import { createErrorResponsePart, MessageKind, ResponsePartKind, ToolCallCancellationReason, ToolCallConfirmationReason, ToolCallContributorKind, ToolCallStatus, ToolResultContentType, TurnState, buildSubagentSessionUri, type AgentSelection, type ErrorInfo, type Message, type ModelSelection, type ResponsePart, type StringOrMarkdown, type TerminalCommandResult, type ToolCallCompletedState, type ToolResultContent, type ToolResultSubagentContent, type ToolResultTerminalContent, type Turn, type UsageInfo } from '../../common/state/sessionState.js';
import { copilotSdkPathToUri, resolveCopilotSdkPath, type ICopilotSdkPathMapper } from './copilotWorkspace.js';
import { CopilotToolName, getInvocationMessage, getPastTenseMessage, getSdkImageGenerationMetadata, getToolIntention, getShellLanguage, getSubagentMetadata, getPhaseTaskCompleteMarkdown, getTaskCompleteMarkdown, getToolDisplayName, getToolInputString, getToolKind, getToolSummaryInputContract, getViewedResourceType, getSdkToolCallError, isEditTool, isHiddenTool, isTaskCompleteTool, synthesizeSkillToolCall, type SkillToolCallResolver, type TaskCompletionReview, type ToolAgentNameResolver } from './copilotToolDisplay.js';
import { imageGenerationToolMetaKey } from '../../common/meta/agentImageGenerationMeta.js';
import { AgentSystemNotificationKind, toAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { buildSessionDbUri } from '../../common/sessionDbUri.js';
import { getMediaMime } from '../../../../base/common/mime.js';
import { buildCopilotSystemNotification, getCopilotSubagentDisplayNames } from './copilotSystemNotification.js';
import { COPILOT_FUSION_PHASE_AGENT_NAME, formatFusionReviewContent, getFusionPhaseToolCallId, isCopilotFusionEvent, getFusionPhasePresentation, isProvisionalFusionConversationEvent } from './copilotFusionProgress.js';
import { FusionReplayState } from './copilotFusionReplay.js';
import { isInterAgentUserMessage, isSyntheticUserMessage } from './copilotFusionEventIdentity.js';
import { appliedSteerMessage, AutomaticAnswers, isNextActionPredictionSteer, withoutAutomaticAnswerNote } from './copilotNextActionPrediction.js';
import { CopilotFusionMessageChunks } from './copilotFusionMessageChunks.js';
import { buildChatErrorInfoFromCopilotSdkFields, createStaticContextBlockedError, STATIC_CONTEXT_BLOCKED_WARNING_TYPE } from './copilotSdkChatError.js';
import { isModelSourceProviderName } from './copilotModelSources.js';
import { buildMcpChannel, buildMcpTopLevelCustomizationId } from '../shared/mcpCustomizationController.js';
import { decodeTextBlobAttachmentData, normalizeBase64AttachmentData, readSimpleAttachmentDisplayKindFromMimeType } from './copilotAttachmentUtils.js';
import { IMPORTED_TOOL_CALLS_DB_KEY, IMPORTED_TURN_DURATIONS_DB_KEY, parseImportedToolCalls, parseImportedTurnDurations, withImportedToolCalls, withImportedTurnDurations } from './buildSessionEvents.js';
import { buildNonPtyShellTerminalUri } from '../../common/nonPtyShellTerminalUri.js';
import { agentModelConfigurationMetaKey, IAgentRuntimeModelConfiguration } from '../../common/meta/agentModelConfigurationMeta.js';
import { buildMcpResourceUri, buildToolResultResourceUri } from '../../common/mcpResourceUri.js';
import { ILogService } from '../../../log/common/log.js';
import { LOCAL_MODEL_META_KEY } from '../../common/localModel.js';
import { compactAutoModeResolved, createLocalModelTurnExecutionMeta } from '../../common/meta/agentUsageMeta.js';
import { mergeCopilotCompletionReferences, readCopilotCompletionReferences } from './copilotCompletionReferenceHistory.js';

function tryStringify(value: unknown): string | undefined {
	try {
		return JSON.stringify(value);
	} catch {
		return undefined;
	}
}

type AutoModeResolvedData = Extract<SessionEvent, { type: 'session.auto_mode_resolved' }>['data'];

/**
 * The usage `_meta` a restored Auto decision carries. An on-device pick also carries `vscode.localModel` as `unknown`,
 * since the SDK history doesn't record whether the local model or the fallback answered; persisted usage overrides it.
 */
function autoModeResolvedMeta(autoModeResolved: AutoModeResolvedData): Record<string, unknown> {
	return {
		autoModeResolved: compactAutoModeResolved(autoModeResolved),
		...(/-local$/i.test(autoModeResolved.chosenModel) ? createLocalModelTurnExecutionMeta({ execution: 'unknown' }) : {}),
	};
}

function resolveToolDisplayPath(path: string, pathMapper: ICopilotSdkPathMapper, workingDirectory: URI | undefined): URI {
	return copilotSdkPathToUri(pathMapper, workingDirectory ? resolveCopilotSdkPath(pathMapper, path) : path);
}

/**
 * Recovers the text the user actually typed from a persisted `user.message`
 * `content`. The chat client renders the raw prompt first, then appends
 * `<reminder>` / `<attachments>` / `<context>` and (for some clients) a
 * `<userRequest>` echo. Removing those blocks normally leaves the leading raw
 * prompt (matching the extension-side `stripReminders` sanitizer). When removal
 * leaves nothing — content that is only a `<userRequest>` wrapper — we fall
 * back to the wrapper's inner text so the message is not lost.
 */
export function stripPromptScaffolding(text: string): string {
	const withoutAux = text
		.replace(/<reminder>[\s\S]*?<\/reminder>\s*/g, '')
		.replace(/<system[-_]reminder>[\s\S]*?<\/system[-_]reminder>\s*/g, '')
		.replace(/<attachments>[\s\S]*?<\/attachments>\s*/g, '')
		.replace(/<context>[\s\S]*?<\/context>\s*/g, '')
		.replace(/<current_datetime>[\s\S]*?<\/current_datetime>\s*/g, '')
		.replace(/<pr_metadata[^>]*\/?>\s*/g, '');
	const withoutRequest = withoutAux
		.replace(/<userRequest>[\s\S]*?<\/userRequest>\s*/g, '')
		.replace(/<user_query>[\s\S]*?<\/user_query>\s*/g, '')
		.trim();
	if (withoutRequest) {
		return withoutRequest;
	}
	const inner = withoutAux.match(/<userRequest>([\s\S]*?)<\/userRequest>/) ?? withoutAux.match(/<user_query>([\s\S]*?)<\/user_query>/);
	return inner ? inner[1].trim() : withoutAux.trim();
}

type CopilotUserMessage = Extract<SessionEvent, { type: 'user.message' }>;

/** Newer SDK histories may store the model source provider separately from the model ID. */
function restoredModelId(model: string, providerId: string | undefined): string {
	return providerId && isModelSourceProviderName(providerId) && !model.startsWith(`${providerId}/`) ? `${providerId}/${model}` : model;
}

export function getCopilotUserMessageText(event: CopilotUserMessage, savedText: string | undefined): string {
	return savedText ?? stripPromptScaffolding(event.data.content ?? '');
}

/** Finds a leading user turn, or requests reconstruction if the prefix may produce an earlier turn. */
export async function findCopilotFirstTurnPrompt(pages: AsyncIterable<readonly SessionEvent[]>): Promise<CopilotUserMessage | 'reconstruct' | undefined> {
	for await (const page of pages) {
		for (const event of page) {
			if (event.checkpoint) {
				return 'reconstruct';
			}
			switch (event.type) {
				case 'user.message':
					if (isSyntheticUserMessage(event)) {
						if (isNextActionPredictionSteer(event) && event.id) {
							return 'reconstruct';
						}
					} else if (!event.agentId) {
						return event;
					}
					break;
				case 'session.start':
				case 'session.resume':
				case 'session.info':
				case 'session.model_change':
				case 'session.mode_changed':
				case 'session.permissions_changed':
				case 'session.context_changed':
				case 'session.auto_mode_resolved':
				case 'subagent.selected':
					break;
				default:
					return 'reconstruct';
			}
		}
	}
	return undefined;
}

/**
 * Converts SDK `tool.execution_complete` inline result blocks into
 * AHP tool result content. A `shell_exit` block becomes {@link TerminalCommandResult} data on
 * the tool call's terminal content block; when no terminal block exists yet
 * (e.g. history replay, where no live channel survives) and `terminal` is
 * provided, a non-pty terminal block is synthesized so the outcome still
 * renders from `result.preview`. Returns the `shell_exit` outcome, if any, so
 * the live path can settle the non-pty output channel from it.
 */
export interface ISdkShellExit {
	readonly shellId: string;
	readonly result: TerminalCommandResult;
	readonly outputFilePath?: string;
}

type SdkToolExecutionCompleteContent = Exclude<ToolExecutionCompleteContent, ToolExecutionCompleteContentShellExit> | (Omit<ToolExecutionCompleteContentShellExit, 'outputPreview'> & {
	readonly outputPreview?: string | null;
});

/** Uses the native image tool's indexed originals, not any resized model-facing copies. */
export function getSdkToolResultContent(toolName: string, result: ToolExecutionCompleteResult | undefined): Pick<ToolExecutionCompleteResult, 'contents' | 'binaryResultsForLlm'> | undefined {
	const contents = result?.contents;
	const structuredContent = result?.structuredContent;
	if (toolName !== CopilotToolName.ImageGeneration || !contents
		|| typeof structuredContent !== 'object' || !structuredContent || Array.isArray(structuredContent)) {
		return result;
	}
	const imageGeneration = structuredContent.imageGeneration;
	if (typeof imageGeneration !== 'object' || !imageGeneration || Array.isArray(imageGeneration)
		|| !Array.isArray(imageGeneration.images) || imageGeneration.images.length === 0) {
		return result;
	}

	const imageIndexes = new Set<number>();
	for (const image of imageGeneration.images) {
		if (typeof image !== 'object' || !image || Array.isArray(image)
			|| typeof image.contentIndex !== 'number' || !Number.isInteger(image.contentIndex)
			|| image.contentIndex < 0 || imageIndexes.has(image.contentIndex)) {
			return result;
		}
		const content = contents[image.contentIndex];
		if (content?.type !== 'image' || content.mimeType !== image.mimeType) {
			return result;
		}
		imageIndexes.add(image.contentIndex);
	}
	return {
		contents: contents.filter((content, index) => content.type !== 'image' || imageIndexes.has(index)),
		binaryResultsForLlm: result.binaryResultsForLlm?.filter(binary => binary.type !== 'image'),
	};
}

/** Stores MCP resource metadata and bounded embedded content before publishing references. */
export async function persistSdkToolResultResources(sdkContents: readonly SdkToolExecutionCompleteContent[], sessionUri: string, turnId: string, toolCallId: string, database: ISessionDatabase, logService: ILogService): Promise<ReadonlyMap<ToolExecutionCompleteContentResource, ContentRef>> {
	const resources = new Map<ToolExecutionCompleteContentResource, ContentRef>();
	const rows: (IToolResultResource & { content?: Uint8Array })[] = [];
	for (const [ordinal, block] of sdkContents.entries()) {
		if (block.type !== 'resource' && block.type !== 'resource_link') {
			continue;
		}
		try {
			if (block.type === 'resource_link') {
				rows.push({ ordinal, kind: 'link', name: block.name || resourceBasename(URI.parse(block.uri)) || 'resource', mimeType: block.mimeType, uri: block.uri, size: block.size });
				continue;
			}
			const isText = hasKey(block.resource, { text: true });
			if (hasKey(block.resource, { blob: true }) && block.resource.blob.length > Math.ceil(MAX_TOOL_RESULT_RESOURCE_BYTES / 3) * 4) {
				continue;
			}
			const bytes = hasKey(block.resource, { text: true }) ? VSBuffer.fromString(block.resource.text) : decodeBase64(block.resource.blob);
			if (bytes.byteLength > MAX_TOOL_RESULT_RESOURCE_BYTES) {
				continue;
			}
			const contentType = block.resource.mimeType ?? (isText ? 'text/plain' : 'application/octet-stream');
			const name = resourceBasename(URI.parse(block.resource.uri)) || 'resource';
			rows.push({ ordinal, kind: 'embedded', name, mimeType: contentType, uri: block.resource.uri, size: bytes.byteLength, content: bytes.buffer });
			resources.set(block, { uri: buildToolResultResourceUri(sessionUri, toolCallId, ordinal, name), contentType, sizeHint: bytes.byteLength });
		} catch (error) {
			logService.warn(`Failed to persist MCP tool resource for ${toolCallId}`, error);
		}
	}
	try {
		await database.storeToolResultResources(turnId, toolCallId, rows);
	} catch (error) {
		logService.warn(`Failed to persist MCP tool resources for ${toolCallId}`, error);
		resources.clear();
	}
	return resources;
}

/** Appends SDK result blocks, using persisted embedded resources and host-routable MCP links when available. */
export function appendSdkToolResultContent(content: ToolResultContent[], sdkContents: readonly SdkToolExecutionCompleteContent[] | undefined, terminal?: { storage: URI | string; session: URI | string; chat: URI | string; toolCallId: string; title: string }, binaries?: ToolExecutionCompleteResult['binaryResultsForLlm'], assets?: ReadonlyMap<string, BinaryAssetData>, resources?: { embedded?: ReadonlyMap<ToolExecutionCompleteContentResource, ContentRef>; mcpChannel?: string }): ISdkShellExit | undefined {
	let shellExit: ISdkShellExit | undefined;
	for (const sdkContent of sdkContents ?? []) {
		switch (sdkContent.type) {
			case 'text':
				content.push({ type: ToolResultContentType.Text, text: sdkContent.text });
				break;
			case 'resource': {
				const embedded = resources?.embedded?.get(sdkContent);
				if (embedded) {
					content.push({ type: ToolResultContentType.Resource, ...embedded });
				} else if (hasKey(sdkContent.resource, { text: true })) {
					content.push({ type: ToolResultContentType.Text, text: sdkContent.resource.text });
				} else {
					content.push({
						type: ToolResultContentType.EmbeddedResource,
						data: sdkContent.resource.blob,
						contentType: sdkContent.resource.mimeType ?? 'application/octet-stream',
					});
				}
				break;
			}
			case 'resource_link':
				if (resources?.mcpChannel) {
					content.push({
						type: ToolResultContentType.Resource,
						uri: buildMcpResourceUri(resources.mcpChannel, sdkContent.uri, sdkContent.name),
						contentType: sdkContent.mimeType,
						sizeHint: sdkContent.size,
					});
				}
				break;
			case 'image':
			case 'audio':
				content.push({
					type: ToolResultContentType.EmbeddedResource,
					data: sdkContent.data,
					contentType: sdkContent.mimeType,
				});
				break;
			case 'shell_exit': {
				const result: TerminalCommandResult = {
					exitCode: sdkContent.exitCode,
					...(typeof sdkContent.outputPreview === 'string' ? { preview: sdkContent.outputPreview } : {}),
					...(sdkContent.outputTruncated !== undefined ? { truncated: sdkContent.outputTruncated } : {}),
				};
				shellExit = {
					shellId: sdkContent.shellId,
					result,
					...(sdkContent.outputFilePath ? { outputFilePath: sdkContent.outputFilePath } : {}),
				};
				const terminalIndex = content.findIndex(c => c.type === ToolResultContentType.Terminal);
				if (terminalIndex !== -1) {
					const terminalBlock = content[terminalIndex] as ToolResultTerminalContent;
					content[terminalIndex] = { ...terminalBlock, result };
				} else if (terminal) {
					content.push({
						type: ToolResultContentType.Terminal,
						resource: buildNonPtyShellTerminalUri(terminal.storage, terminal.session, terminal.chat, terminal.toolCallId),
						title: terminal.title,
						isPty: false,
						result,
					});
				}
				break;
			}
		}
	}
	const structuredPayloads = new Set(content.flatMap(block => block.type === ToolResultContentType.EmbeddedResource ? [block.data] : []));
	for (const block of sdkContents ?? []) {
		if (block.type === 'resource' && hasKey(block.resource, { blob: true })) {
			structuredPayloads.add(block.resource.blob);
		}
	}
	for (const binary of binaries ?? []) {
		const asset = hasKey(binary, { assetId: true }) ? assets?.get(binary.assetId) : undefined;
		const data = hasKey(binary, { data: true }) ? binary.data : asset?.data;
		if (data && !structuredPayloads.has(data)) {
			content.push({
				type: ToolResultContentType.EmbeddedResource,
				data,
				contentType: binary.mimeType || asset?.mimeType || 'application/octet-stream',
			});
		}
	}
	return shellExit;
}

/**
 * Reads the MCP App tool-result `_meta` the runtime carries as `mcpResultMeta`.
 * TODO: Read the field directly once the pinned `@microsoft/copilot-sdk` declares it.
 */
export function getSdkMcpResultMeta(result: ToolExecutionCompleteResult | undefined): Record<string, unknown> | undefined {
	return (result as (ToolExecutionCompleteResult & { readonly mcpResultMeta?: Record<string, unknown> }) | undefined)?.mcpResultMeta;
}

/** Prefers UI output and avoids duplicating text already carried by structured result blocks. */
export function getSdkToolResultText(result: ToolExecutionCompleteResult | undefined): string | undefined {
	const displayText = result?.detailedContent ?? result?.content;
	const structuredText = result?.contents?.flatMap(block => {
		if (block.type === 'text') {
			return [block.text];
		}
		return block.type === 'resource' && hasKey(block.resource, { text: true }) ? [block.resource.text] : [];
	}) ?? [];
	const normalizedText = displayText?.trim();
	if (normalizedText && (structuredText.some(text => text.trim() === normalizedText) || structuredText.join('\n\n').trim() === normalizedText || structuredText.join('').trim() === normalizedText)) {
		return undefined;
	}
	return displayText;
}

// =============================================================================
// Single-pass turn builder
// =============================================================================

/** Per-tool-call info captured from `tool.execution_start` and reused at `tool.execution_complete`. */
interface IToolStartInfo {
	readonly startedAt?: string;
	readonly toolName: string;
	readonly displayName: string;
	readonly invocationMessage: StringOrMarkdown;
	readonly toolInput?: string;
	readonly toolKind?: ToolKind;
	readonly language?: string;
	/** Model-provided rationale for this invocation. */
	readonly intention?: string;
	readonly subagentAgentName?: string;
	readonly subagentDescription?: string;
	readonly parameters: Record<string, unknown> | undefined;
	readonly parentToolCallId?: string;
	readonly mcpServerName?: string;
	readonly mcpServerDisplayName?: string;
	readonly mcpToolName?: string;
	readonly mcpUiResourceUri?: string;
	readonly hasNativeToolInputContract?: boolean;
}

/** Subagent metadata seen via `subagent.started`, applied to the parent tool call's content at `tool.execution_complete`. */
interface ISubagentInfo {
	readonly agentName: string;
	readonly agentDisplayName: string;
	readonly agentDescription?: string;
}

/**
 * Mutable per-turn state used while iterating events. The parent session
 * has one builder; each subagent turn (one per `parentToolCallId`) has its
 * own builder so inner events route there directly.
 */
interface ITurnBuilder {
	id: string;
	message: Message;
	/** ISO 8601 timestamp of the SDK event that opened this turn, when known. */
	startedAt: string | undefined;
	/** ISO 8601 timestamp of the most recent SDK event that belonged to this turn. */
	lastEventAt: string | undefined;
	waitingStartedAt: string | undefined;
	waitingDuration: number;
	readonly responseParts: ResponsePart[];
	readonly recordedResponses: IRecordedResponseParts[];
	imageGenerationSdkTurnId?: string;
	usage: UsageInfo | undefined;
	/** Tool starts seen but not yet completed in this turn, keyed by toolCallId. */
	readonly pendingTools: Map<string, IToolStartInfo>;
}

export interface IMapSessionEventsOptions {
	readonly logService?: ILogService;
	readonly workingDirectory?: URI;
	/** Known client tool implementations, used to distinguish their inputs from native SDK tools. */
	readonly clientToolNames?: ReadonlySet<string>;
	readonly model?: ModelSelection;
	readonly agent?: AgentSelection;
	readonly interruptedTurnError?: ErrorInfo;
	readonly resolveSkill?: SkillToolCallResolver;
	readonly resolveSubagentChatUri?: (toolCallId: string) => string;
	/** Shows Copilot Fusion passes inline, for a client that shows passes, each with its saved final output, instead of as child chats. */
	readonly fusionInlinePasses?: boolean;
}

function newTurnBuilder(id: string, text: string, options?: { attachments?: MessageAttachment[]; model?: ModelSelection; agent?: AgentSelection; origin?: MessageKind; startedAt?: string }): ITurnBuilder {
	const message: Message = {
		text,
		origin: { kind: options?.origin ?? MessageKind.User },
		...(options?.attachments?.length ? { attachments: options.attachments } : {}),
		...(options?.model ? { model: options.model } : {}),
		...(options?.agent ? { agent: options.agent } : {}),
	};
	return { id, message, startedAt: options?.startedAt, lastEventAt: options?.startedAt, waitingStartedAt: undefined, waitingDuration: 0, responseParts: [], recordedResponses: [], usage: undefined, pendingTools: new Map() };
}

/** Reads the SDK envelope's ISO 8601 `timestamp`, or `undefined` when missing or unparseable. */
function readEventTimestamp(event: SessionEvent): string | undefined {
	const timestamp: unknown = event.timestamp;
	return isString(timestamp) && Number.isFinite(Date.parse(timestamp)) ? timestamp : undefined;
}

function readStringProperty(source: unknown, key: string): string | undefined {
	if (!source || typeof source !== 'object' || Array.isArray(source)) {
		return undefined;
	}
	const value = (source as Record<string, unknown>)[key];
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function readMcpUiResourceUri(source: unknown): string | undefined {
	if (!source || typeof source !== 'object' || Array.isArray(source)) {
		return undefined;
	}
	const toolDescription = (source as Record<string, unknown>)['toolDescription'];
	if (!toolDescription || typeof toolDescription !== 'object' || Array.isArray(toolDescription)) {
		return undefined;
	}
	const meta = (toolDescription as Record<string, unknown>)['_meta'];
	if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
		return undefined;
	}
	const ui = (meta as Record<string, unknown>)['ui'];
	if (!ui || typeof ui !== 'object' || Array.isArray(ui)) {
		return undefined;
	}
	return readStringProperty(ui, 'resourceUri');
}

function makeToolStartInfo(toolName: string, rawArguments: unknown, parentToolCallId: string | undefined, pathMapper: ICopilotSdkPathMapper, workingDirectory: URI | undefined, source: unknown, resolveAgentName: ToolAgentNameResolver, resolveAgentChat: (agentId: string) => string | undefined, toolTitle?: string, intentionSummary?: string | null): IToolStartInfo | undefined {
	if (isHiddenTool(toolName)) {
		return undefined;
	}
	const rawArgs = rawArguments !== undefined ? tryStringify(rawArguments) : undefined;
	let parameters: Record<string, unknown> | undefined;
	if (rawArgs) {
		try { parameters = JSON.parse(rawArgs) as Record<string, unknown>; } catch { /* ignore */ }
	}
	// stripRedundantCdPrefix mutates `parameters` and signals via its
	// return value. We re-stringify only when it changed something so
	// `getToolInputString` sees the cleaned command line.
	const cleaned = stripRedundantCdPrefix(toolName, parameters, workingDirectory) ? tryStringify(parameters) : undefined;
	const toolArgs = cleaned ?? rawArgs;
	const toolKind = getToolKind(toolName, parameters);
	const subagentMeta = toolKind === 'subagent' ? getSubagentMetadata(parameters) : undefined;
	const mcpToolName = readStringProperty(source, 'mcpToolName');
	const displayName = getToolDisplayName(toolName, { mcpToolName, toolTitle: toolTitle ?? readStringProperty(source, 'toolTitle') });
	return {
		toolName,
		displayName,
		invocationMessage: getInvocationMessage(toolName, displayName, parameters, path => resolveToolDisplayPath(path, pathMapper, workingDirectory), resolveAgentName, resolveAgentChat),
		toolInput: getToolInputString(toolName, parameters, toolArgs),
		toolKind,
		language: toolKind === 'terminal' ? getShellLanguage(toolName) : undefined,
		intention: getToolIntention(toolName, parameters, intentionSummary),
		subagentAgentName: subagentMeta?.agentName,
		subagentDescription: subagentMeta?.description,
		parameters,
		parentToolCallId,
		mcpServerName: readStringProperty(source, 'mcpServerName'),
		mcpServerDisplayName: readStringProperty(source, 'mcpServerDisplayName'),
		mcpToolName,
		mcpUiResourceUri: readMcpUiResourceUri(source),
	};
}

/** Seals a turn builder into a {@link Turn}, deriving `duration` from its first and last event timestamps. */
function finalizeTurn(builder: ITurnBuilder, state: TurnState, logService?: ILogService): Turn {
	const startedAtMs = builder.startedAt === undefined ? undefined : Date.parse(builder.startedAt);
	const endedAtMs = builder.lastEventAt === undefined ? undefined : Date.parse(builder.lastEventAt);
	const duration = startedAtMs !== undefined && endedAtMs !== undefined && Number.isFinite(startedAtMs) && Number.isFinite(endedAtMs)
		? Math.max(0, endedAtMs - startedAtMs - builder.waitingDuration)
		: undefined;
	return {
		id: builder.id,
		...(builder.startedAt !== undefined ? { startedAt: builder.startedAt } : {}),
		...(duration !== undefined ? { duration } : {}),
		message: builder.message,
		responseParts: restoreRecordedResponseParts(builder.responseParts, builder.recordedResponses, logService),
		usage: builder.usage,
		state,
	};
}

/**
 * Maps raw SDK session events directly into agent-protocol {@link Turn}s
 * for the parent session and any subagent child sessions, restoring stored
 * file-edit metadata from the session database when available.
 *
 * Subagent inner events are routed to per-`parentToolCallId` turn builders
 * so they appear under their own session view rather than polluting the
 * parent transcript. Each subagent's tool calls are returned via
 * {@link mapSessionEventsToTurns.subagentTurnsByToolCallId} so callers can
 * expose `getSubagentMessages` cheaply.
 *
 * If `workingDirectory` is provided, redundant `cd <workingDirectory> &&`
 * (or PowerShell equivalent) prefixes are stripped from shell tool
 * commands so clients see the simplified form.
 */
export async function mapSessionEvents(
	session: URI,
	db: ISessionDatabase | undefined,
	events: readonly SessionEvent[],
	routingChatUri: URI,
	routingSession: URI,
	pathMapper: ICopilotSdkPathMapper,
	options: IMapSessionEventsOptions | undefined = undefined,
): Promise<{ turns: Turn[]; subagentTurnsByToolCallId: ReadonlyMap<string, Turn[]> }> {
	const workingDirectory = options?.workingDirectory;
	let currentModel = options?.model;
	let currentAgent = options?.agent;
	const recordedResponses = await db?.getAssistantResponseParts();
	const importedTurnDurations = parseImportedTurnDurations(await db?.getMetadata(IMPORTED_TURN_DURATIONS_DB_KEY));
	const importedToolCalls = parseImportedToolCalls(await db?.getMetadata(IMPORTED_TOOL_CALLS_DB_KEY));
	const completionReferences = await readCopilotCompletionReferences(db);
	// First pass: collect tool-arg info and identify edit tool calls so we
	// can batch-load their stored file edits before the second pass needs
	// them at `tool.execution_complete` time. We also build the
	// `agentId` -> parent tool call id map here so the second pass can route
	// sub-agent events without depending on event ordering.
	const toolInfoByCallId = new Map<string, IToolStartInfo>();
	const editToolCallIds: string[] = [];
	const completionsByCallId = new Map<string, ToolExecutionCompleteData>();
	// `session.task_complete` reviews the root `task_complete` call that completed right before it.
	const taskCompletionReviewsByCallId = new Map<string, TaskCompletionReview>();
	let unreviewedTaskCompleteCallId: string | undefined;
	// Root `task_complete` requests, which identify a call whose `tool.execution_start` wasn't recorded.
	const taskCompleteRequestCallIds = new Set<string>();
	const binaryAssets = new Map<string, BinaryAssetData>();
	const subagentInfoByToolCallId = new Map<string, ISubagentInfo>();
	const subagentTaskPrompts = new Map<string, string>();

	// The SDK tags events that originate from a sub-agent with an
	// envelope-level `agentId` (the deprecated `data.parentToolCallId` is no
	// longer populated). `subagent.started` carries both the sub-agent's
	// `agentId` and the parent tool call id it was spawned from, so we map
	// one to the other and resolve every later sub-agent event through it.
	const parentToolCallIdByAgentId = new Map<string, string>();
	for (const event of events) {
		if ((event.type === 'subagent.started' || event.type === 'subagent.completed' || event.type === 'subagent.failed') && event.agentId && !parentToolCallIdByAgentId.has(event.agentId)) {
			parentToolCallIdByAgentId.set(event.agentId, event.data.toolCallId);
		}
	}
	const resolveAgentChat = (agentId: string) => {
		const toolCallId = parentToolCallIdByAgentId.get(agentId);
		return toolCallId === undefined ? undefined : options?.resolveSubagentChatUri?.(toolCallId);
	};
	const resolveParentToolCallId = (agentId: string | undefined, deprecatedParentToolCallId: string | undefined): string | undefined => {
		const mapped = agentId ? parentToolCallIdByAgentId.get(agentId) : undefined;
		return mapped ?? deprecatedParentToolCallId;
	};
	// Coordination calls can be persisted before the events that identify their recipients.
	const agentDisplayNamesById = getCopilotSubagentDisplayNames(events);
	const toolTitlesByCallId = new Map<string, string>();
	const toolIntentionsByCallId = new Map<string, string>();
	const resolveAgentName: ToolAgentNameResolver = agentId => agentDisplayNamesById.get(agentId);
	// Durable phase outcomes identify the phase tiles that own the committed phase conversation. Passes shown inline keep their work in the response.
	const fusionPhaseToolCallIds = new Set<string>();
	const resolveFusionPhaseToolCallId = (agentId: string | undefined, fusion: { readonly fusionId: string; readonly phaseId?: string } | null | undefined): string | undefined => {
		const toolCallId = !agentId && fusion?.phaseId ? getFusionPhaseToolCallId(fusion.fusionId, fusion.phaseId) : undefined;
		return toolCallId && fusionPhaseToolCallIds.has(toolCallId) ? toolCallId : undefined;
	};
	for (const event of events) {
		if ((event.type === 'assistant.fusion_phase_completed' || event.type === 'assistant.fusion_phase_failed') && !event.agentId && !options?.fusionInlinePasses && getFusionPhasePresentation(event.data.phaseKind) === 'childChat') {
			fusionPhaseToolCallIds.add(getFusionPhaseToolCallId(event.data.fusionId, event.data.phaseId));
		}
	}
	const fusionMessageChunks = new CopilotFusionMessageChunks();
	const fusionToolRoundMessages = new Set<SessionEventPayload<'assistant.message'>>();
	for (const event of events) {
		if (event.type === 'assistant.message') {
			for (const request of event.data.toolRequests ?? []) {
				if (request.toolTitle) {
					toolTitlesByCallId.set(request.toolCallId, request.toolTitle);
				}
				const intention = request.intentionSummary?.trim();
				if (intention) {
					toolIntentionsByCallId.set(request.toolCallId, intention);
				}
			}
			const phaseToolCallId = resolveFusionPhaseToolCallId(event.agentId, event.data.fusion);
			if (phaseToolCallId !== undefined && !isProvisionalFusionConversationEvent(event)) {
				const call = fusionMessageChunks.accept(event, phaseToolCallId);
				if (call?.hasToolWork) {
					for (const message of call.messages) {
						fusionToolRoundMessages.add(message);
					}
				}
			}
		} else if (event.type === 'user.message' && !event.agentId && !isSyntheticUserMessage(event)) {
			fusionMessageChunks.clear();
		}
	}

	for (const e of events) {
		if (e.type === 'session.binary_asset') {
			binaryAssets.set(e.data.assetId, e.data);
		}
		if (isProvisionalFusionConversationEvent(e)) {
			continue;
		}
		if (e.type === 'subagent.started') {
			subagentInfoByToolCallId.set(e.data.toolCallId, {
				agentName: e.data.agentName,
				agentDisplayName: e.data.agentDisplayName,
				agentDescription: e.data.agentDescription,
			});
			if (e.agentId) {
				parentToolCallIdByAgentId.set(e.agentId, e.data.toolCallId);
			}
		} else if ((e.type === 'subagent.completed' || e.type === 'subagent.failed') && e.agentId && !parentToolCallIdByAgentId.has(e.agentId)) {
			parentToolCallIdByAgentId.set(e.agentId, e.data.toolCallId);
		}
		if (e.type === 'assistant.message' && !e.agentId) {
			for (const request of e.data.toolRequests ?? []) {
				if (isTaskCompleteTool(request.name)) {
					taskCompleteRequestCallIds.add(request.toolCallId);
				}
			}
		}
		if (e.type === 'tool.execution_complete') {
			completionsByCallId.set(e.data.toolCallId, e.data);
			if (!e.agentId) {
				const info = toolInfoByCallId.get(e.data.toolCallId);
				// A Fusion phase's call is a root call, reviewed once the phase commits.
				const isRootCall = !resolveParentToolCallId(e.agentId, readStringProperty(e.data, 'parentToolCallId')) && (!info?.parentToolCallId || !!e.data.fusion);
				const isTaskComplete = info ? isTaskCompleteTool(info.toolName) : taskCompleteRequestCallIds.has(e.data.toolCallId);
				// Only a successful call is reviewed.
				if (isRootCall && isTaskComplete && e.data.success) {
					unreviewedTaskCompleteCallId = e.data.toolCallId;
				}
			}
		} else if (e.type === 'session.task_complete' && !e.agentId) {
			if (unreviewedTaskCompleteCallId) {
				taskCompletionReviewsByCallId.set(unreviewedTaskCompleteCallId, e.data);
			}
			unreviewedTaskCompleteCallId = undefined;
		} else if ((e.type === 'assistant.turn_end' || e.type === 'session.idle') && !e.agentId) {
			unreviewedTaskCompleteCallId = undefined;
		}
		if (e.type === 'tool.execution_start') {
			const d = e.data;
			const parentToolCallId = resolveParentToolCallId(e.agentId, readStringProperty(d, 'parentToolCallId')) ?? resolveFusionPhaseToolCallId(e.agentId, d.fusion);
			const info = makeToolStartInfo(d.toolName, d.arguments, parentToolCallId, pathMapper, workingDirectory, d, resolveAgentName, resolveAgentChat, toolTitlesByCallId.get(d.toolCallId), toolIntentionsByCallId.get(d.toolCallId));
			if (!info) {
				continue;
			}
			toolInfoByCallId.set(d.toolCallId, {
				...info,
				startedAt: readEventTimestamp(e),
				hasNativeToolInputContract: options?.clientToolNames !== undefined
					&& !options.clientToolNames.has(d.toolName) && !info.mcpServerName && !info.mcpToolName,
			});
			if (info.toolKind === 'subagent' && typeof info.parameters?.prompt === 'string') {
				subagentTaskPrompts.set(d.toolCallId, info.parameters.prompt);
			}
			const command = isString(info.parameters?.command) ? info.parameters.command : undefined;
			if (isEditTool(d.toolName, command)) {
				editToolCallIds.push(d.toolCallId);
			}
		}
	}

	// Pre-load stored file-edit metadata for all edit tool calls.
	let storedEdits: Map<string, IFileEditRecord[]> | undefined;
	if (db && editToolCallIds.length > 0) {
		try {
			const records = await db.getFileEdits(editToolCallIds);
			if (records.length > 0) {
				storedEdits = new Map();
				for (const r of records) {
					let list = storedEdits.get(r.toolCallId);
					if (!list) {
						list = [];
						storedEdits.set(r.toolCallId, list);
					}
					list.push(r);
				}
			}
		} catch {
			// Database may not exist yet for new sessions — that's fine.
		}
	}

	let storedResources: Map<string, IToolResultResource[]> | undefined;
	if (db && completionsByCallId.size > 0) {
		try {
			storedResources = await db.getToolResultResources([...completionsByCallId.keys()]);
		} catch {
			// Older databases may not have tool result resources.
		}
	}

	const sessionUriStr = session.toString();
	const providerId = AgentSession.provider(routingSession) ?? COPILOT_CLI_AGENT_PROVIDER_ID;
	const rawSessionId = AgentSession.id(routingSession);
	const turns: Turn[] = [];

	// Each subagent retains its own conversation across follow-up messages.
	const subagentBuilders = new Map<string, ITurnBuilder>();
	const subagentUserMessages = new Set<string>();
	const subagentSeedTurnIds = new Map<string, string>();
	const subagentTurnStates = new Map<string, TurnState>();
	const terminatedSubagentTurns = new Set<string>();
	const subagentTurns = new Map<string, Turn[]>();
	let parentBuilder: ITurnBuilder | undefined;
	let pendingSkillBuilder: ITurnBuilder | undefined;
	let parentTurnState = TurnState.Cancelled;
	let parentTurnTerminated = false;
	let rootAssistantTurnActive = false;
	let rootRequestActive = false;
	let pendingAutoModeResolved: Extract<SessionEvent, { type: 'session.auto_mode_resolved' }>['data'] | undefined;
	/** Same, per subagent tool call: applied when that subagent's turn is built. */
	const pendingSubagentAutoModeResolved = new Map<string, Extract<SessionEvent, { type: 'session.auto_mode_resolved' }>['data']>();
	const subagentModels = new Map<string, string>();
	const subagentConfigurations = new Map<string, IAgentRuntimeModelConfiguration>();
	const fusionReplay = new FusionReplayState(events, { inlinePasses: options?.fusionInlinePasses });
	const automaticAnswers = new AutomaticAnswers();

	const recordSubagentModel = (parentToolCallId: string | undefined, model: string | undefined, configuration?: IAgentRuntimeModelConfiguration): void => {
		if (!parentToolCallId || !model) {
			return;
		}
		subagentModels.set(parentToolCallId, model);
		if (configuration && (configuration.reasoningEffort !== undefined || configuration.contextTier !== undefined || subagentConfigurations.has(parentToolCallId))) {
			subagentConfigurations.set(parentToolCallId, configuration);
		}
		const builder = subagentBuilders.get(parentToolCallId);
		if (builder) {
			builder.message = { ...builder.message, model: { id: model } };
			const runtimeConfiguration = subagentConfigurations.get(parentToolCallId);
			if (runtimeConfiguration) {
				builder.usage = { ...builder.usage, _meta: { ...builder.usage?._meta, [agentModelConfigurationMetaKey]: runtimeConfiguration } };
			}
		}
	};

	/** Envelope timestamp of the event currently being processed. */
	let currentEventTimestamp: string | undefined;
	/**
	 * Whether a root model call was blocked on its static context since the open turn's last root
	 * answer text or task_complete summary, which are the only recoveries the live session accepts.
	 */
	let rootStaticContextBlocked = false;

	/** Records the current event as belonging to `builder`, so it bounds that turn's duration. */
	const touch = (builder: ITurnBuilder | undefined): void => {
		if (builder && currentEventTimestamp !== undefined) {
			builder.lastEventAt = currentEventTimestamp;
		}
	};

	/**
	 * Ends an unanswered root turn whose model call was blocked on its static context
	 * with that error. The runtime can end such a turn without a `session.error`, and an
	 * empty final message does not count as an answer.
	 */
	const failStaticContextBlockedTurn = (): void => {
		const blocked = rootStaticContextBlocked;
		rootStaticContextBlocked = false;
		if (!blocked || !parentBuilder || parentTurnTerminated || parentTurnState === TurnState.Error) {
			return;
		}
		rootAssistantTurnActive = false;
		rootRequestActive = false;
		parentTurnState = TurnState.Error;
		parentTurnTerminated = true;
		parentBuilder.responseParts.push(createErrorResponsePart(createStaticContextBlockedError(), true));
		parentBuilder.waitingStartedAt = currentEventTimestamp;
	};

	const flushParent = (): void => {
		if (!parentBuilder) {
			return;
		}
		failStaticContextBlockedTurn();
		turns.push(finalizeTurn(parentBuilder, parentTurnState, options?.logService));
		parentBuilder = undefined;
		parentTurnState = TurnState.Cancelled;
		parentTurnTerminated = false;
	};

	const flushSubagent = (parentToolCallId: string): void => {
		const builder = subagentBuilders.get(parentToolCallId);
		if (!builder) {
			subagentTurnStates.delete(parentToolCallId);
			return;
		}
		subagentBuilders.delete(parentToolCallId);
		const hasUserMessage = subagentUserMessages.delete(parentToolCallId);
		const state = subagentTurnStates.get(parentToolCallId) ?? TurnState.Complete;
		subagentTurnStates.delete(parentToolCallId);
		terminatedSubagentTurns.delete(parentToolCallId);
		if (builder.responseParts.length === 0 && !hasUserMessage) {
			return;
		}
		const list = subagentTurns.get(parentToolCallId) ?? [];
		list.push(finalizeTurn(builder, state, options?.logService));
		subagentTurns.set(parentToolCallId, list);
	};

	const ensureSubagentBuilder = (parentToolCallId: string): ITurnBuilder => {
		let builder = subagentBuilders.get(parentToolCallId);
		if (!builder) {
			const model = subagentModels.get(parentToolCallId);
			builder = newTurnBuilder(generateUuid(), '', { origin: MessageKind.Tool, startedAt: currentEventTimestamp, model: model ? { id: model } : undefined });
			if (!subagentSeedTurnIds.has(parentToolCallId)) {
				subagentSeedTurnIds.set(parentToolCallId, builder.id);
			}
			const configuration = subagentConfigurations.get(parentToolCallId);
			if (configuration) {
				builder.usage = { _meta: { [agentModelConfigurationMetaKey]: configuration } };
			}
			subagentBuilders.set(parentToolCallId, builder);
			if (!subagentTurnStates.has(parentToolCallId)) {
				subagentTurnStates.set(parentToolCallId, TurnState.Complete);
			}
		}
		const autoModeResolved = pendingSubagentAutoModeResolved.get(parentToolCallId);
		if (autoModeResolved) {
			builder.usage = { ...builder.usage, model: autoModeResolved.chosenModel, _meta: { ...builder.usage?._meta, ...autoModeResolvedMeta(autoModeResolved) } };
			pendingSubagentAutoModeResolved.delete(parentToolCallId);
		}
		touch(builder);
		return builder;
	};

	const targetBuilderFor = (parentToolCallId: string | undefined): ITurnBuilder | undefined => {
		if (parentToolCallId) {
			return ensureSubagentBuilder(parentToolCallId);
		}
		touch(parentBuilder);
		return parentBuilder;
	};

	for (const e of events) {
		if (isProvisionalFusionConversationEvent(e)) {
			continue;
		}
		currentEventTimestamp = readEventTimestamp(e);
		if (isCopilotFusionEvent(e)) {
			fusionReplay.observe(e, { requestActive: rootRequestActive, hasTurn: !!parentBuilder });
			if (parentBuilder && fusionReplay.drain(parentBuilder.responseParts)) {
				touch(parentBuilder);
			}
			// A pass shown inline carries its review under its own row; otherwise the review is its child chat.
			if (e.type === 'assistant.fusion_phase_completed' && !e.agentId && e.data.conversationScope === 'review' && !options?.fusionInlinePasses) {
				const content = formatFusionReviewContent(e.data.content);
				if (content !== undefined) {
					ensureSubagentBuilder(getFusionPhaseToolCallId(e.data.fusionId, e.data.phaseId)).responseParts.push({ kind: ResponsePartKind.Markdown, id: generateUuid(), content });
				}
			}
			continue;
		}
		if (!e.agentId && pendingSkillBuilder && (e.type === 'abort' || e.type === 'session.error')) {
			flushParent();
			parentBuilder = pendingSkillBuilder;
			pendingSkillBuilder = undefined;
		}
		switch (e.type) {
			case 'assistant.turn_start':
				if (e.agentId) {
					recordSubagentModel(resolveParentToolCallId(e.agentId, undefined), e.data.model);
				} else {
					if (parentBuilder && parentTurnState === TurnState.Error) {
						const waitingStartedAt = parentBuilder.waitingStartedAt === undefined ? undefined : Date.parse(parentBuilder.waitingStartedAt);
						const resumedAt = currentEventTimestamp === undefined ? undefined : Date.parse(currentEventTimestamp);
						if (waitingStartedAt !== undefined && resumedAt !== undefined && Number.isFinite(waitingStartedAt) && Number.isFinite(resumedAt)) {
							parentBuilder.waitingDuration += Math.max(0, resumedAt - waitingStartedAt);
						}
						parentBuilder.waitingStartedAt = undefined;
						parentTurnState = TurnState.Cancelled;
						parentTurnTerminated = false;
					} else if (parentBuilder && rootAssistantTurnActive) {
						const interruptedAt = parentBuilder.lastEventAt === undefined ? undefined : Date.parse(parentBuilder.lastEventAt);
						const resumedAt = currentEventTimestamp === undefined ? undefined : Date.parse(currentEventTimestamp);
						if (interruptedAt !== undefined && resumedAt !== undefined && Number.isFinite(interruptedAt) && Number.isFinite(resumedAt)) {
							parentBuilder.waitingDuration += Math.max(0, resumedAt - interruptedAt);
						}
					}
					rootAssistantTurnActive = true;
					rootRequestActive = true;
					touch(parentBuilder);
				}
				break;
			case 'assistant.turn_end':
				if (!e.agentId) {
					if (parentBuilder?.imageGenerationSdkTurnId !== undefined && parentBuilder.imageGenerationSdkTurnId === e.data.turnId) {
						parentBuilder.imageGenerationSdkTurnId = undefined;
						parentBuilder.responseParts.push({
							kind: ResponsePartKind.SystemNotification,
							content: '',
							_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ResponseRoundEnded }),
						});
					}
					rootAssistantTurnActive = false;
					rootRequestActive = parentTurnState !== TurnState.Complete
						&& parentTurnState !== TurnState.Error
						&& !parentTurnTerminated;
					touch(parentBuilder);
				}
				break;
			case 'session.start':
			case 'session.resume': {
				if (!e.agentId && e.data.selectedModel) {
					currentModel = { id: restoredModelId(e.data.selectedModel, e.data.providerId) };
				}
				break;
			}
			case 'session.model_change': {
				if (e.agentId) {
					const parentToolCallId = resolveParentToolCallId(e.agentId, undefined);
					recordSubagentModel(parentToolCallId, restoredModelId(e.data.newModel, e.data.providerId));
					if (parentToolCallId && e.data.previousModel !== e.data.newModel) {
						pendingSubagentAutoModeResolved.delete(parentToolCallId);
						const builder = subagentBuilders.get(parentToolCallId);
						if (builder?.usage) {
							const metadata = { ...builder.usage._meta };
							delete metadata.autoModeResolved;
							delete metadata[LOCAL_MODEL_META_KEY];
							builder.usage = { ...builder.usage, model: e.data.newModel, _meta: metadata };
						}
					}
				} else {
					currentModel = { id: restoredModelId(e.data.newModel, e.data.providerId) };
				}
				break;
			}
			case 'session.auto_mode_resolved': {
				// A subagent routes its own model calls, so the decision belongs to the
				// subagent's turn. Both are held until the turn that uses them starts,
				// so routing never pulls a turn's start time earlier than its content.
				const parentToolCallId = resolveParentToolCallId(e.agentId, undefined);
				if (parentToolCallId) {
					pendingSubagentAutoModeResolved.set(parentToolCallId, e.data);
				} else if (!e.agentId) {
					pendingAutoModeResolved = e.data;
				}
				break;
			}
			case 'subagent.deselected': {
				if (!e.agentId) {
					currentAgent = undefined;
				}
				break;
			}
			case 'user.message': {
				if (isSyntheticUserMessage(e)) {
					if (isNextActionPredictionSteer(e) && e.id) {
						flushParent();
						fusionReplay.beginTurn(e.id);
						parentBuilder = newTurnBuilder(e.id, '', { startedAt: currentEventTimestamp });
						parentBuilder.message = { ...appliedSteerMessage(e.data.content ?? ''), ...(currentModel ? { model: currentModel } : {}), ...(currentAgent ? { agent: currentAgent } : {}) };
						fusionReplay.drain(parentBuilder.responseParts);
						rootRequestActive = true;
					}
					continue;
				}
				const d = e.data;
				const messageId = d.interactionId ?? '';
				const completionReferenceMessage = completionReferences.get(e.id);
				const content = getCopilotUserMessageText(e, completionReferenceMessage?.text);
				const attachments = mergeCopilotCompletionReferences(sdkAttachmentsToProtocol(d.attachments, pathMapper), completionReferenceMessage?.references);
				// User messages carry no deprecated `parentToolCallId`; route
				// sub-agent user messages by the envelope `agentId` only.
				const parentToolCallId = resolveParentToolCallId(e.agentId, undefined);
				if (e.agentId && !parentToolCallId) {
					continue;
				}
				if (parentToolCallId) {
					if (subagentUserMessages.has(parentToolCallId) || subagentBuilders.get(parentToolCallId)?.responseParts.length) {
						flushSubagent(parentToolCallId);
					}
					const builder = ensureSubagentBuilder(parentToolCallId);
					subagentUserMessages.add(parentToolCallId);
					const isSeedMessage = subagentSeedTurnIds.get(parentToolCallId) === builder.id
						&& (!isInterAgentUserMessage(e) || d.content === subagentTaskPrompts.get(parentToolCallId))
						&& d.delivery !== 'steering' && d.delivery !== 'queued';
					builder.message = {
						...builder.message,
						text: content,
						origin: { kind: isSeedMessage ? MessageKind.Tool : MessageKind.User },
						...(attachments?.length ? { attachments } : {}),
					};
				} else {
					// A new top-level user message starts a new parent turn.
					// Use the SDK envelope id (the same value
					// `setTurnEventId` records as `event_id`) so the restored
					// turn id round-trips back to the SDK boundary id that
					// fork / truncate RPCs operate on.
					flushParent();
					const turnId = e.id ?? messageId;
					fusionReplay.beginTurn(turnId);
					parentBuilder = newTurnBuilder(turnId, content, { attachments, model: currentModel, agent: currentAgent, startedAt: currentEventTimestamp });
					if (pendingSkillBuilder) {
						parentBuilder.responseParts.push(...pendingSkillBuilder.responseParts);
						pendingSkillBuilder = undefined;
					}
					fusionReplay.drain(parentBuilder.responseParts);
					rootRequestActive = true;
					if (pendingAutoModeResolved) {
						parentBuilder.usage = {
							model: pendingAutoModeResolved.chosenModel,
							_meta: autoModeResolvedMeta(pendingAutoModeResolved),
						};
						pendingAutoModeResolved = undefined;
					}
				}
				break;
			}
			case 'assistant.message': {
				const d = e.data;
				const messageId = d.messageId ?? d.interactionId ?? '';
				const content = d.content ?? '';
				const reasoningText = d.reasoningText;
				const hasToolRequests = !!d.toolRequests && d.toolRequests.length > 0;
				// A chunk with real tool work is phase work even when replay ends before its call's last chunk.
				const isPhaseWork = fusionToolRoundMessages.has(e) || !!d.toolRequests?.some(request => !isTaskCompleteTool(request.name));
				const explicitParentToolCallId = resolveParentToolCallId(e.agentId, readStringProperty(d, 'parentToolCallId'));
				const fusionPhaseToolCallId = explicitParentToolCallId === undefined ? resolveFusionPhaseToolCallId(e.agentId, d.fusion) : undefined;
				const parentToolCallId = explicitParentToolCallId ?? (isPhaseWork ? fusionPhaseToolCallId : undefined);
				if ((!parentToolCallId && parentTurnTerminated && parentTurnState === TurnState.Error)
					|| (parentToolCallId && terminatedSubagentTurns.has(parentToolCallId) && subagentTurnStates.get(parentToolCallId) === TurnState.Error)) {
					break;
				}
				if (!content && !reasoningText && !hasToolRequests) {
					if (!parentToolCallId && parentBuilder && !parentTurnTerminated) {
						parentTurnState = TurnState.Complete;
						touch(parentBuilder);
					}
					break;
				}
				// When this is the first event in a turn (no parent builder
				// yet), seed the builder with the SDK envelope id so the
				// turn id matches `turns.event_id` for fork/truncate
				// lookups. See the matching note in the `user.message`
				// branch above.
				const fallbackTurnId = e.id ?? messageId;
				const builder = targetBuilderFor(parentToolCallId)
					?? (parentBuilder = pendingSkillBuilder ?? newTurnBuilder(fallbackTurnId, '', { startedAt: currentEventTimestamp }));
				if (builder === pendingSkillBuilder) {
					pendingSkillBuilder = undefined;
					touch(builder);
				}
				const original: ResponsePart[] = [];
				if (reasoningText) {
					original.push({
						kind: ResponsePartKind.Reasoning,
						id: generateUuid(),
						content: reasoningText,
					});
				}
				if (content) {
					original.push({
						kind: ResponsePartKind.Markdown,
						id: generateUuid(),
						content,
					});
				}
				builder.responseParts.push(...original);
				const recorded = recordedResponses?.get(e.id);
				if (recorded) {
					if (hasSavedMessageText(recorded, reasoningText, content) && original.length) {
						builder.recordedResponses.push({ responseId: e.id, original, recorded });
					} else {
						options?.logService?.warn(`[Copilot] Recorded response parts no longer match assistant message ${e.id}`);
					}
				}
				if (!parentToolCallId && builder === parentBuilder && !parentTurnTerminated) {
					parentTurnState = hasToolRequests ? TurnState.Cancelled : TurnState.Complete;
				}
				// Root answer text after a static-context block means the request recovered, as in the live session.
				if (!parentToolCallId && builder === parentBuilder && content) {
					rootStaticContextBlocked = false;
				}
				if (d.toolRequests?.length) {
					if (!parentToolCallId && d.turnId && d.toolRequests.some(request => request.name === CopilotToolName.ImageGeneration)) {
						builder.imageGenerationSdkTurnId = d.turnId;
					}
					// A phase answer shows in the main chat, but its task_complete still belongs to the phase.
					appendFallbackToolRequests(builder, d.toolRequests, parentToolCallId ?? fusionPhaseToolCallId);
				}
				break;
			}
			case 'system.notification': {
				const notification = buildCopilotSystemNotification(e, resolveAgentName, resolveAgentChat);
				if (!notification) {
					break;
				}
				if (parentBuilder && (rootAssistantTurnActive || (notification.startsTurn && !(parentTurnTerminated && parentTurnState === TurnState.Error)))) {
					rootRequestActive ||= notification.startsTurn;
					parentBuilder.responseParts.push({
						kind: ResponsePartKind.SystemNotification,
						content: notification.messageText,
					});
					touch(parentBuilder);
				} else if (notification.startsTurn) {
					flushParent();
					parentBuilder = newTurnBuilder(e.id ?? generateUuid(), notification.messageText, {
						origin: MessageKind.SystemNotification,
						startedAt: currentEventTimestamp,
					});
					rootRequestActive = true;
				}
				break;
			}
			case 'session.error': {
				const parentToolCallId = resolveParentToolCallId(e.agentId, undefined);
				if (e.agentId) {
					if (!parentToolCallId || terminatedSubagentTurns.has(parentToolCallId)) {
						break;
					}
					const builder = ensureSubagentBuilder(parentToolCallId);
					subagentTurnStates.set(parentToolCallId, TurnState.Error);
					terminatedSubagentTurns.add(parentToolCallId);
					builder.responseParts.push(createErrorResponsePart(buildChatErrorInfoFromCopilotSdkFields(e.data, subagentModels.get(parentToolCallId))));
					touch(builder);
					break;
				}
				rootStaticContextBlocked = false;
				if (parentBuilder && !parentTurnTerminated) {
					rootAssistantTurnActive = false;
					rootRequestActive = false;
					parentTurnState = TurnState.Error;
					parentTurnTerminated = true;
					parentBuilder.responseParts.push(createErrorResponsePart(buildChatErrorInfoFromCopilotSdkFields(e.data, currentModel?.id), true));
					parentBuilder.waitingStartedAt = currentEventTimestamp;
					touch(parentBuilder);
				}
				break;
			}
			case 'session.warning': {
				// A Keep Going run's block can arrive before its `assistant.turn_start` reopens the errored turn.
				if (!e.agentId && e.data.warningType === STATIC_CONTEXT_BLOCKED_WARNING_TYPE && parentBuilder) {
					rootStaticContextBlocked = true;
				}
				break;
			}
			case 'subagent.started': {
				recordSubagentModel(e.data.toolCallId, e.data.model);
				break;
			}
			case 'subagent.configured': {
				recordSubagentModel(resolveParentToolCallId(e.agentId, undefined), e.data.model, {
					...(e.data.reasoningEffort ? { reasoningEffort: e.data.reasoningEffort } : {}),
					...(e.data.contextTier ? { contextTier: e.data.contextTier } : {}),
				});
				break;
			}
			case 'tool.execution_start': {
				const parentToolCallId = resolveParentToolCallId(e.agentId, readStringProperty(e.data, 'parentToolCallId')) ?? resolveFusionPhaseToolCallId(e.agentId, e.data.fusion);
				if (!parentToolCallId && parentBuilder && !parentTurnTerminated) {
					parentTurnState = TurnState.Cancelled;
					touch(parentBuilder);
				}
				break;
			}
			case 'tool.execution_complete': {
				const d = e.data;
				const info = toolInfoByCallId.get(d.toolCallId);
				if (!info) {
					// Orphan complete (no matching start), or hidden tool.
					continue;
				}
				toolInfoByCallId.delete(d.toolCallId);
				const subagentParentToolCallId = resolveParentToolCallId(e.agentId, readStringProperty(d, 'parentToolCallId'));
				const parentToolCallId = subagentParentToolCallId ?? resolveFusionPhaseToolCallId(e.agentId, d.fusion);
				if ((!parentToolCallId && parentTurnTerminated && parentTurnState === TurnState.Error)
					|| (parentToolCallId && terminatedSubagentTurns.has(parentToolCallId) && subagentTurnStates.get(parentToolCallId) === TurnState.Error)) {
					break;
				}
				if (isTaskCompleteTool(info.toolName)) {
					restoreTaskComplete(d.toolCallId, info.parameters, d, subagentParentToolCallId, parentToolCallId !== subagentParentToolCallId ? parentToolCallId : undefined);
					continue;
				}
				const builder = targetBuilderFor(parentToolCallId);
				if (!builder) {
					// No active turn to attach this completion to.
					continue;
				}
				const completedPart = makeToolCallPart(d.toolCallId, d, info, sessionUriStr, routingSession, providerId, rawSessionId, routingChatUri, storedEdits, storedResources, subagentInfoByToolCallId.get(d.toolCallId), pathMapper, workingDirectory, resolveAgentName, resolveAgentChat, binaryAssets, readEventTimestamp(e));
				builder.responseParts.push(completedPart);
				const automaticAnswer = automaticAnswers.completed(e);
				if (automaticAnswer) {
					builder.responseParts.push(automaticAnswer);
				}
				// Background task launch completion is not a child-turn boundary.
				if (!parentToolCallId && subagentInfoByToolCallId.has(d.toolCallId) && info.parameters?.mode !== 'background') {
					flushSubagent(d.toolCallId);
				}
				break;
			}
			case 'human_response.recorded': {
				const automaticAnswer = automaticAnswers.recorded(e, toolCallId => toolInfoByCallId.has(toolCallId));
				if (automaticAnswer) {
					targetBuilderFor(undefined)?.responseParts.push(automaticAnswer);
				}
				break;
			}
			case 'skill.invoked': {
				const synth = synthesizeSkillToolCall(e.data, e.id, options?.resolveSkill);
				const parentToolCallId = resolveParentToolCallId(e.agentId, undefined);
				// Slash-command skills arrive before the user.message they belong to.
				const builder = !e.agentId && (!parentBuilder || e.data.trigger === 'user-invoked')
					? (pendingSkillBuilder ??= newTurnBuilder(generateUuid(), '', { startedAt: currentEventTimestamp }))
					: targetBuilderFor(parentToolCallId)
					?? (parentBuilder = newTurnBuilder(generateUuid(), '', { startedAt: currentEventTimestamp }));
				touch(builder);
				if (!parentToolCallId && builder === parentBuilder) {
					parentTurnState = TurnState.Cancelled;
				}
				builder.responseParts.push({
					kind: ResponsePartKind.ToolCall,
					toolCall: {
						status: ToolCallStatus.Completed,
						toolCallId: synth.toolCallId,
						toolName: synth.toolName,
						displayName: synth.displayName,
						invocationMessage: synth.invocationMessage,
						toolInput: synth.toolInput,
						success: true,
						pastTenseMessage: synth.pastTenseMessage,
						confirmed: ToolCallConfirmationReason.NotNeeded,
					} satisfies ToolCallCompletedState,
				});
				break;
			}
			case 'abort': {
				const parentToolCallId = resolveParentToolCallId(e.agentId, undefined);
				if (parentToolCallId) {
					if (!terminatedSubagentTurns.has(parentToolCallId)) {
						subagentTurnStates.set(parentToolCallId, TurnState.Cancelled);
					}
				} else if (!e.agentId) {
					fusionReplay.interrupt(e.timestamp, e.id);
					if (parentBuilder) {
						fusionReplay.drain(parentBuilder.responseParts);
					}
					rootAssistantTurnActive = false;
					rootRequestActive = false;
					if (parentBuilder && !parentTurnTerminated) {
						parentTurnState = TurnState.Cancelled;
						parentTurnTerminated = true;
						touch(parentBuilder);
					}
				}
				break;
			}
			case 'session.idle':
				if (!e.agentId) {
					rootRequestActive = false;
					// The blocked execution ends here, as it does live; a later retry reopens the errored turn.
					if (rootStaticContextBlocked) {
						failStaticContextBlockedTurn();
						touch(parentBuilder);
					}
				}
				break;
			default:
				break;
		}
	}

	failStaticContextBlockedTurn();
	if (options && !(options instanceof URI) && options.interruptedTurnError && parentBuilder && rootRequestActive && parentTurnState !== TurnState.Error) {
		parentBuilder.responseParts.push(createErrorResponsePart(options.interruptedTurnError, true));
		parentTurnState = TurnState.Error;
	}
	flushParent();
	if (pendingSkillBuilder) {
		turns.push(finalizeTurn(pendingSkillBuilder, TurnState.Cancelled, options?.logService));
	}
	for (const parentToolCallId of [...subagentBuilders.keys()]) {
		flushSubagent(parentToolCallId);
	}

	return { turns: linkFusionPhaseChats(withImportedToolCalls(withImportedTurnDurations(turns, importedTurnDurations), importedToolCalls), addFusionPassChats(turns, subagentTurns, fusionReplay, options?.logService), sessionUriStr), subagentTurnsByToolCallId: subagentTurns };

	function appendFallbackToolRequests(builder: ITurnBuilder, toolRequests: readonly AssistantMessageToolRequest[], parentToolCallId: string | undefined): void {
		for (const request of toolRequests) {
			const completion = completionsByCallId.get(request.toolCallId);
			if (completion && toolInfoByCallId.has(request.toolCallId)) {
				continue;
			}
			const info = toolInfoByCallId.get(request.toolCallId)
				?? makeToolStartInfo(request.name, request.arguments, parentToolCallId, pathMapper, workingDirectory, request, resolveAgentName, resolveAgentChat, request.toolTitle, request.intentionSummary);
			if (!info) {
				continue;
			}
			if (isTaskCompleteTool(info.toolName)) {
				const phaseToolCallId = parentToolCallId !== undefined && fusionPhaseToolCallIds.has(parentToolCallId) ? parentToolCallId : undefined;
				restoreTaskComplete(request.toolCallId, info.parameters, completion, phaseToolCallId === undefined ? parentToolCallId : undefined, phaseToolCallId);
				continue;
			}
			builder.responseParts.push(makeToolCallPart(
				request.toolCallId,
				completion,
				info,
				sessionUriStr,
				routingSession,
				providerId,
				rawSessionId,
				routingChatUri,
				storedEdits,
				storedResources,
				subagentInfoByToolCallId.get(request.toolCallId),
				pathMapper,
				workingDirectory,
				resolveAgentName,
				resolveAgentChat,
				binaryAssets,
			));
		}
	}

	/**
	 * Restores a completed `task_complete` call. A failed call completed nothing. A Fusion phase's
	 * chat shows its summary, and the main chat shows a root call's completion as the runtime
	 * reported it in `session.task_complete`: the runtime reports every completion it accepts, so an
	 * unreported root call (such as one made outside Autopilot) completed nothing. A subagent's call
	 * ends only its own task, which the runtime doesn't report.
	 */
	function restoreTaskComplete(toolCallId: string, parameters: Record<string, unknown> | undefined, completion: ToolExecutionCompleteData | undefined, subagentParentToolCallId: string | undefined, phaseToolCallId: string | undefined): void {
		if (!completion?.success) {
			return;
		}
		const toolOutput = completion.result?.content;
		const phaseBuilder = phaseToolCallId !== undefined ? targetBuilderFor(phaseToolCallId) : undefined;
		const phaseSummary = phaseBuilder && getPhaseTaskCompleteMarkdown(parameters, toolOutput);
		if (phaseBuilder && phaseSummary) {
			phaseBuilder.responseParts.push({ kind: ResponsePartKind.Markdown, id: generateUuid(), content: phaseSummary });
		}
		const review = subagentParentToolCallId ? undefined : taskCompletionReviewsByCallId.get(toolCallId);
		if (!subagentParentToolCallId && (!review || (parentTurnTerminated && parentTurnState === TurnState.Error))) {
			return;
		}
		const builder = targetBuilderFor(subagentParentToolCallId);
		if (!builder) {
			return;
		}
		const summary = getTaskCompleteMarkdown(parameters, toolOutput, review);
		if (summary) {
			builder.responseParts.push({ kind: ResponsePartKind.Markdown, id: generateUuid(), content: summary });
			if (!subagentParentToolCallId && builder === parentBuilder) {
				rootStaticContextBlocked = false;
			}
		}
		if (!subagentParentToolCallId && review?.outcome !== 'continue' && builder === parentBuilder && !parentTurnTerminated) {
			parentTurnState = TurnState.Complete;
			rootRequestActive = false;
		}
	}
}

/**
 * Translates the SDK's `UserMessageAttachment[]` payload back into the
 * agent-protocol {@link MessageAttachment} shape. Text blob attachments
 * surface as {@link MessageAttachmentKind.Simple}; other blobs surface as
 * inline {@link MessageAttachmentKind.EmbeddedResource} payloads.
 * File/directory/selection variants reconstruct local `Resource`
 * attachments. We don't try to re-link these to the on-disk snapshots
 * produced by the agent host's attachment rewriter — the SDK keeps a
 * copy of the bytes / paths it actually saw on send, which is the
 * authoritative record for replay.
 */
function sdkAttachmentsToProtocol(
	attachments: readonly Attachment[] | undefined,
	pathMapper: ICopilotSdkPathMapper,
): (MessageAttachment | undefined)[] | undefined {
	if (!attachments?.length) {
		return undefined;
	}
	return attachments.map(attachment => sdkAttachmentToProtocol(attachment, pathMapper));
}

function sdkAttachmentToProtocol(
	attachment: Attachment,
	pathMapper: ICopilotSdkPathMapper,
): MessageAttachment | undefined {
	switch (attachment.type) {
		case 'file': {
			if (attachment.lineRange) {
				// Whole lines: from the start of the first line to the start of the line after the last.
				return {
					type: MessageAttachmentKind.Resource,
					uri: copilotSdkPathToUri(pathMapper, attachment.path).toString(),
					label: attachment.displayName || basename(attachment.path),
					displayKind: 'selection',
					selection: { range: { start: { line: attachment.lineRange.start - 1, character: 0 }, end: { line: attachment.lineRange.end, character: 0 } } },
				};
			}
			return {
				type: MessageAttachmentKind.Resource,
				uri: copilotSdkPathToUri(pathMapper, attachment.path).toString(),
				label: attachment.displayName || basename(attachment.path),
				displayKind: getMediaMime(attachment.path)?.startsWith('image/') ? 'image' : 'document',
			};
		}
		case 'directory': {
			return {
				type: MessageAttachmentKind.Resource,
				uri: copilotSdkPathToUri(pathMapper, attachment.path).toString(),
				label: attachment.displayName || basename(attachment.path),
				displayKind: 'directory',
			};
		}
		case 'selection': {
			return {
				type: MessageAttachmentKind.Resource,
				uri: copilotSdkPathToUri(pathMapper, attachment.filePath).toString(),
				label: attachment.displayName,
				displayKind: 'selection',
				selection: { range: attachment.selection! },
			};
		}
		case 'blob': {
			if (typeof attachment.data !== 'string') {
				return undefined;
			}
			const simpleDisplayKind = readSimpleAttachmentDisplayKindFromMimeType(attachment.mimeType);
			if (attachment.mimeType.startsWith('text/plain') || simpleDisplayKind !== undefined) {
				return {
					type: MessageAttachmentKind.Simple,
					label: attachment.displayName ?? 'attachment',
					modelRepresentation: decodeTextBlobAttachmentData(attachment.data, simpleDisplayKind !== undefined),
					...(simpleDisplayKind !== undefined ? { displayKind: simpleDisplayKind } : {}),
				};
			}
			const displayKind = attachment.mimeType.startsWith('image/') ? 'image' : undefined;
			return {
				type: MessageAttachmentKind.EmbeddedResource,
				label: attachment.displayName ?? 'attachment',
				data: normalizeBase64AttachmentData(attachment.data),
				contentType: attachment.mimeType,
				displayKind,
			};
		}
		default:
			return undefined;
	}
}

/**
 * A pass shown inline kept a chat of its own with its final output while it ran, so a run rebuilt from history gives
 * each pass that has saved output the same chat, which opens read-only, including the pass whose row gave it up to its answer.
 */
function addFusionPassChats(turns: readonly Turn[], subagentTurns: Map<string, Turn[]>, fusionReplay: FusionReplayState, logService: ILogService | undefined): Map<string, Turn[]> {
	for (const turn of turns) {
		for (const part of turn.responseParts) {
			if (part.kind !== ResponsePartKind.ToolCall || part.toolCall.status !== ToolCallStatus.Completed || subagentTurns.has(part.toolCall.toolCallId)) {
				continue;
			}
			const phase = readToolCallMeta(part.toolCall).fusionPhase;
			const output = phase?.presentation === 'pass' ? (phase.output ?? fusionReplay.getCommittedPassOutput(part.toolCall.toolCallId))?.trim() : undefined;
			if (!output) {
				continue;
			}
			const builder = newTurnBuilder(generateUuid(), '', { origin: MessageKind.Tool, startedAt: turn.startedAt });
			builder.responseParts.push({ kind: ResponsePartKind.Markdown, id: generateUuid(), content: output });
			subagentTurns.set(part.toolCall.toolCallId, [finalizeTurn(builder, TurnState.Complete, logService)]);
		}
	}
	return subagentTurns;
}

/** Marks restored phase tiles that own a conversation so their child chats are discovered like subagents. */
function linkFusionPhaseChats(turns: Turn[], phaseTurns: ReadonlyMap<string, Turn[]>, sessionUriStr: string): Turn[] {
	return turns.map(turn => ({
		...turn,
		responseParts: turn.responseParts.map(part => {
			if (part.kind !== ResponsePartKind.ToolCall || part.toolCall.status !== ToolCallStatus.Completed
				|| readToolCallMeta(part.toolCall).toolKind !== 'fusionPhase' || !phaseTurns.has(part.toolCall.toolCallId)) {
				return part;
			}
			const toolCall = part.toolCall;
			return {
				...part,
				toolCall: {
					...toolCall,
					content: [...(toolCall.content ?? []), {
						type: ToolResultContentType.Subagent,
						resource: buildSubagentSessionUri(sessionUriStr, toolCall.toolCallId),
						title: toolCall.displayName,
						agentName: COPILOT_FUSION_PHASE_AGENT_NAME,
					}],
				},
			};
		}),
	}));
}

/** Restores recorded outcomes; incomplete calls are skipped unless a recorded child proves execution started. */
function makeToolCallPart(
	toolCallId: string,
	d: ToolExecutionCompleteData | undefined,
	info: IToolStartInfo,
	sessionUriStr: string,
	routingSession: URI,
	providerId: string,
	rawSessionId: string,
	chatURI: URI,
	storedEdits: Map<string, IFileEditRecord[]> | undefined,
	storedResources: Map<string, IToolResultResource[]> | undefined,
	subagent: ISubagentInfo | undefined,
	pathMapper: ICopilotSdkPathMapper,
	workingDirectory: URI | undefined,
	resolveAgentName: ToolAgentNameResolver,
	resolveAgentChat: (agentId: string) => string | undefined,
	binaryAssets: ReadonlyMap<string, BinaryAssetData>,
	completedAt?: string,
): ResponsePart {
	const rawCompletion: (ToolExecutionCompleteData & { toolUsage?: unknown }) | undefined = d;
	const imageGeneration = info.toolName === CopilotToolName.ImageGeneration ? getSdkImageGenerationMetadata(d?.result, rawCompletion?.toolUsage) : undefined;
	const mcpServerName = info.mcpServerName ?? readStringProperty(d, 'mcpServerName');
	const mcpServerDisplayName = info.mcpServerName !== undefined ? info.mcpServerDisplayName : readStringProperty(d, 'mcpServerDisplayName');
	const mcpChannel = mcpServerName ? buildMcpChannel(chatURI, mcpServerName, providerId) : undefined;
	const mcpToolName = info.mcpToolName ?? readStringProperty(d, 'mcpToolName');
	const mcpUiResourceUri = info.mcpUiResourceUri ?? readMcpUiResourceUri(d);
	const mcpUi: IToolCallUiMeta | undefined = mcpUiResourceUri
		? {
			resourceUri: mcpUiResourceUri,
			...(mcpChannel ? { channel: mcpChannel } : {}),
		}
		: undefined;
	const base = {
		toolCallId,
		toolName: info.toolName,
		displayName: info.displayName,
		intention: info.intention,
		...(mcpServerName ? { contributor: { kind: ToolCallContributorKind.MCP, customizationId: buildMcpTopLevelCustomizationId(providerId, rawSessionId, mcpServerName) } } : {}),
		invocationMessage: info.invocationMessage,
		toolInput: info.toolInput,
		_meta: toToolCallMeta({
			[imageGenerationToolMetaKey]: imageGeneration,
			'vscode.toolCallDurationMs': info.toolName === CopilotToolName.ImageGeneration ? getToolCallDurationMs(info.startedAt, completedAt) : undefined,
			'vscode.toolInputContract': info.hasNativeToolInputContract ? getToolSummaryInputContract(info.toolName) : undefined,
			'vscode.viewedResourceType': info.hasNativeToolInputContract && d?.success ? getViewedResourceType(info.toolName, d.toolTelemetry) : undefined,
			toolKind: info.toolKind,
			language: info.language,
			subagentDescription: info.subagentDescription,
			subagentAgentName: info.subagentAgentName,
			mcpServerName,
			'vscode.mcpServerDisplayName': mcpServerName ? mcpServerDisplayName : undefined,
			mcpToolName,
			ui: mcpUi,
		}),
	} satisfies Omit<ToolCallCompletedState, 'status' | 'success' | 'pastTenseMessage' | 'confirmed'>;
	const subagentContent: ToolResultSubagentContent | undefined = subagent ? {
		type: ToolResultContentType.Subagent,
		resource: buildSubagentSessionUri(sessionUriStr, toolCallId),
		title: subagent.agentDisplayName,
		agentName: subagent.agentName,
		description: subagent.agentDescription,
	} : undefined;
	if (!d) {
		return {
			kind: ResponsePartKind.ToolCall,
			toolCall: subagentContent ? {
				...base,
				status: ToolCallStatus.Completed,
				success: false,
				pastTenseMessage: getPastTenseMessage(info.toolName, info.displayName, info.parameters, false),
				confirmed: ToolCallConfirmationReason.NotNeeded,
				content: [subagentContent],
			} : { ...base, status: ToolCallStatus.Cancelled, reason: ToolCallCancellationReason.Skipped },
		};
	}
	const toolOutput = d.error?.message ?? d.result?.content;
	// An answer Next Action Prediction gave carries a note for the model, never shown.
	const resultText = getSdkToolResultText(d.result);
	const displayOutput = d.error?.message ?? (info.toolName === CopilotToolName.AskUser && resultText !== undefined ? withoutAutomaticAnswerNote(resultText) : resultText);
	const content: ToolResultContent[] = [];
	if (displayOutput !== undefined) {
		content.push({ type: ToolResultContentType.Text, text: displayOutput });
	}
	const resultContent = getSdkToolResultContent(info.toolName, d.result);
	const toolResources = storedResources?.get(d.toolCallId) ?? [];
	const embedded = new Map<ToolExecutionCompleteContentResource, ContentRef>();
	for (const resource of toolResources) {
		const block = resultContent?.contents?.[resource.ordinal];
		if (resource.kind === 'embedded' && block?.type === 'resource') {
			embedded.set(block, {
				uri: buildToolResultResourceUri(sessionUriStr, d.toolCallId, resource.ordinal, resource.name),
				contentType: resource.mimeType,
				sizeHint: resource.size,
			});
		}
	}
	appendSdkToolResultContent(
		content,
		resultContent?.contents,
		info.toolKind === 'terminal' ? {
			storage: sessionUriStr,
			session: routingSession,
			chat: chatURI,
			toolCallId: d.toolCallId,
			title: info.displayName,
		} : undefined,
		resultContent?.binaryResultsForLlm,
		binaryAssets,
		{ embedded, mcpChannel },
	);

	if (!resultContent?.contents?.length) {
		for (const resource of toolResources) {
			if (resource.kind === 'embedded' || mcpChannel) {
				content.push({
					type: ToolResultContentType.Resource,
					uri: resource.kind === 'embedded'
						? buildToolResultResourceUri(sessionUriStr, d.toolCallId, resource.ordinal, resource.name)
						: buildMcpResourceUri(mcpChannel!, resource.uri, resource.name),
					contentType: resource.mimeType,
					sizeHint: resource.size,
				});
			}
		}
	}

	// Restore file edit content references from the database.
	const edits = storedEdits?.get(d.toolCallId);
	if (edits) {
		for (const edit of edits) {
			const beforeUri = edit.kind === 'rename' && edit.originalPath
				? copilotSdkPathToUri(pathMapper, edit.originalPath).toString()
				: copilotSdkPathToUri(pathMapper, edit.filePath).toString();
			const afterUri = copilotSdkPathToUri(pathMapper, edit.filePath).toString();
			const hasBefore = edit.kind !== 'create';
			const hasAfter = edit.kind !== 'delete';
			content.push({
				type: ToolResultContentType.FileEdit,
				before: hasBefore ? {
					uri: beforeUri,
					content: { uri: buildSessionDbUri(sessionUriStr, edit.toolCallId, edit.filePath, 'before') },
				} : undefined,
				after: hasAfter ? {
					uri: afterUri,
					content: { uri: buildSessionDbUri(sessionUriStr, edit.toolCallId, edit.filePath, 'after') },
				} : undefined,
				diff: (edit.addedLines !== undefined || edit.removedLines !== undefined)
					? { added: edit.addedLines, removed: edit.removedLines }
					: undefined,
			});
		}
	}

	if (subagentContent) {
		content.push(subagentContent);
	}

	const tc: ToolCallCompletedState = {
		...base,
		status: ToolCallStatus.Completed,
		success: d.success,
		pastTenseMessage: getPastTenseMessage(info.toolName, info.displayName, info.parameters, d.success, d.success ? toolOutput : undefined, path => resolveToolDisplayPath(path, pathMapper, workingDirectory), resolveAgentName, imageGeneration, resolveAgentChat),
		content: content.length > 0 ? content : undefined,
		structuredContent: d.result?.structuredContent as Record<string, unknown> | undefined,
		resultMetadata: getSdkMcpResultMeta(d.result),
		error: getSdkToolCallError(d),
		confirmed: ToolCallConfirmationReason.NotNeeded,
	};
	return { kind: ResponsePartKind.ToolCall, toolCall: tc };
}
