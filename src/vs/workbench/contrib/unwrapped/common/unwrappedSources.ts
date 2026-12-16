/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getComparisonKey } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { CLAUDE_AGENT_PROVIDER_ID, CODEX_AGENT_PROVIDER_ID, COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../platform/agentHost/common/agent.js';
import { isMessageHiddenFromTranscript, isMessageRequestHiddenFromTranscript } from '../../../../platform/agentHost/common/meta/agentMessageMeta.js';
import { readToolCallMeta } from '../../../../platform/agentHost/common/meta/agentToolCallMeta.js';
import { readUsageInfoMeta } from '../../../../platform/agentHost/common/meta/agentUsageMeta.js';
import { ChatOrigin, ChatOriginKind, MessageAttachmentKind, ResponsePartKind, Turn, TurnState } from '../../../../platform/agentHost/common/state/protocol/channels-chat/state.js';
import { AgentHostCompletionReferenceKind, isAgentHostCompletionVariableEntry } from '../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { ResponseModelState } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ISerializableChatData } from '../../../../workbench/contrib/chat/common/model/chatModel.js';
import { LocalChatSessionUri } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import { IUnwrappedMcpServer, IUnwrappedTurn } from './unwrapped.js';

export function localHistoryToUnwrapped(data: ISerializableChatData): IUnwrappedTurn[] {
	const session = getComparisonKey(LocalChatSessionUri.forSession(data.sessionId));
	return data.requests.map((request, index) => ({ request, index })).filter(({ request }) => !request.isSystemInitiated && !request.requestHiddenFromTranscript).map(({ request, index }) => {
		const mcpServers: IUnwrappedMcpServer[] = [];
		const tools = new Set<string>();
		for (const part of request.response ?? []) {
			if (hasKey(part, { kind: true }) && part.kind === 'toolInvocationSerialized' && part.isComplete && !tools.has(part.toolCallId)) {
				tools.add(part.toolCallId);
				if (part.source?.type === 'mcp') {
					mcpServers.push({ name: part.source.serverLabel ?? part.source.label });
				}
			}
		}
		return {
			id: request.requestId || `retainedIndex:${index}`, session, harness: agentHarness(undefined),
			startedAt: request.timestamp,
			endedAt: request.modelState && hasKey(request.modelState, { completedAt: true }) ? request.modelState.completedAt : undefined,
			duration: request.elapsedMs,
			completed: request.modelState?.value === ResponseModelState.Complete,
			model: request.modelId ? { id: request.modelId, attribution: 'selected' } : undefined,
			tokens: request.modelTotals,
			skills: (request.variableData?.variables ?? []).filter(entry => isAgentHostCompletionVariableEntry(entry) && entry.value.kind === AgentHostCompletionReferenceKind.Skill).map(entry => entry.name),
			mcpServers,
		};
	});
}

/**
 * Maps an agent provider id to its agent harness label, as offered in the Agents window's
 * harness picker. The client a session ran in (CLI, app, editor) is not a harness.
 */
export function agentHarness(provider: string | undefined): string {
	switch (provider) {
		case CLAUDE_AGENT_PROVIDER_ID: return 'Claude';
		case CODEX_AGENT_PROVIDER_ID: return 'Codex';
		case COPILOT_CLI_AGENT_PROVIDER_ID:
		case undefined: return 'Copilot';
		default: return provider;
	}
}

/**
 * Names the project a Copilot session worked in from its `workspace.yaml`: the GitHub
 * repository when recorded, otherwise the git root's folder name. Sessions outside a git
 * repository have no project. Only a name is returned, never a path.
 */
export function copilotWorkspaceProject(workspaceYaml: string | undefined): string | undefined {
	if (!workspaceYaml) {
		return undefined;
	}
	const repository = /^repository:[ \t]*(?<repository>[\w.-]+\/[\w.-]+)[ \t]*$/m.exec(workspaceYaml)?.groups?.repository;
	if (repository) {
		return repository;
	}
	const gitRoot = /^git_root:[ \t]*(?<root>.+?)[ \t]*$/m.exec(workspaceYaml)?.groups?.root.replace(/^["']|["']$/g, '');
	return gitRoot?.split(/[\\/]/).filter(Boolean).pop() || undefined;
}

interface ICopilotEvent {
	readonly type: string;
	readonly timestamp?: string;
	readonly data?: Record<string, unknown>;
}

interface ICopilotTurnBuilder {
	readonly id: string;
	readonly startedAt: number;
	endedAt?: number;
	aborted: boolean;
	model?: string;
	readonly modelCalls: Map<string, number>;
	readonly tokens: Map<string, { model: string; inputTokens: number; outputTokens: number; cachedTokens: number }>;
	readonly skills: string[];
	readonly mcpServers: IUnwrappedMcpServer[];
}

const agentKickoffSource = /^agent-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Converts a Copilot CLI/App `events.jsonl` log into turns. A turn starts at a message the user
 * (or another agent's kickoff) sent; autopilot continuations extend it, and host notifications
 * only contribute their consumption to the turn that precedes them.
 */
export function copilotEventsToUnwrapped(content: string, session: string, harness: string): IUnwrappedTurn[] {
	const turns: ICopilotTurnBuilder[] = [];
	const interactions = new Map<string, { turn: ICopilotTurnBuilder; extendsTurn: boolean }>();
	let current: { turn: ICopilotTurnBuilder; extendsTurn: boolean } | undefined;
	for (const line of content.split('\n')) {
		let event: ICopilotEvent;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		const data = event?.data;
		if (!data || typeof event.type !== 'string') {
			continue;
		}
		const timestamp = typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : NaN;
		const interactionId = typeof data.interactionId === 'string' ? data.interactionId : undefined;
		if (event.type === 'user.message') {
			const known = interactionId ? interactions.get(interactionId) : undefined;
			if (known) {
				current = known;
				continue;
			}
			const source = typeof data.source === 'string' ? data.source : undefined;
			const previous = turns.at(-1);
			if ((!source || source === 'user' || agentKickoffSource.test(source)) && Number.isFinite(timestamp)) {
				const turn: ICopilotTurnBuilder = { id: interactionId ?? String(turns.length), startedAt: timestamp, aborted: false, modelCalls: new Map(), tokens: new Map(), skills: [], mcpServers: [] };
				turns.push(turn);
				current = { turn, extendsTurn: true };
			} else {
				current = previous ? { turn: previous, extendsTurn: source === 'autopilot' } : undefined;
			}
			if (current && interactionId) {
				interactions.set(interactionId, current);
			}
			continue;
		}
		const target = interactionId ? interactions.get(interactionId) ?? current : current;
		if (!target) {
			continue;
		}
		const turn = target.turn;
		switch (event.type) {
			case 'assistant.turn_end':
				if (target.extendsTurn && Number.isFinite(timestamp)) {
					turn.endedAt = Math.max(turn.endedAt ?? timestamp, timestamp);
					turn.aborted = false;
				}
				break;
			case 'abort':
				if (target.extendsTurn) {
					turn.aborted = true;
				}
				break;
			case 'assistant.message':
				if (typeof data.model === 'string') {
					turn.model ??= data.model;
				}
				break;
			case 'skill.invoked':
				if (typeof data.name === 'string') {
					turn.skills.push(data.name);
				}
				break;
			case 'tool.execution_start':
				if (typeof data.mcpServerName === 'string') {
					const displayName = typeof data.mcpServerDisplayName === 'string' ? data.mcpServerDisplayName.trim() : undefined;
					turn.mcpServers.push({ name: data.mcpServerName, ...(displayName ? { displayName } : {}) });
				}
				break;
			case 'session.usage_record': {
				const usage = data.usage as Record<string, unknown> | undefined;
				const model = typeof usage?.model === 'string' ? usage.model : undefined;
				if (!model) {
					break;
				}
				turn.modelCalls.set(model, (turn.modelCalls.get(model) ?? 0) + 1);
				let total = turn.tokens.get(model);
				if (!total) {
					total = { model, inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
					turn.tokens.set(model, total);
				}
				total.inputTokens += tokenCount(usage?.inputTokens);
				total.outputTokens += tokenCount(usage?.outputTokens);
				total.cachedTokens += tokenCount(usage?.cacheReadTokens);
				break;
			}
		}
	}
	return turns.map(turn => {
		const reportedModel = [...turn.modelCalls].sort((a, b) => b[1] - a[1])[0]?.[0] ?? turn.model;
		const completed = turn.endedAt !== undefined && !turn.aborted;
		return {
			id: turn.id, session, harness,
			startedAt: turn.startedAt,
			endedAt: turn.endedAt,
			duration: turn.endedAt !== undefined ? turn.endedAt - turn.startedAt : undefined,
			completed,
			model: reportedModel ? { id: reportedModel, attribution: 'reported', provider: COPILOT_CLI_AGENT_PROVIDER_ID } : undefined,
			tokens: turn.tokens.size ? [...turn.tokens.values()] : undefined,
			skills: turn.skills,
			mcpServers: turn.mcpServers,
		};
	});
}

function tokenCount(value: unknown): number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function agentHistoryToUnwrapped(turns: readonly Turn[], session: string, chat: string, provider: string, origin?: ChatOrigin): IUnwrappedTurn[] {
	if (origin?.kind === ChatOriginKind.Tool) {
		return [];
	}
	if (origin?.kind === ChatOriginKind.Fork || origin?.kind === ChatOriginKind.SideChat) {
		const inheritedThrough = turns.findIndex(turn => turn.id === origin.turnId);
		// If ancestry cannot be established, exclude ambiguous inherited consumption.
		turns = inheritedThrough < 0 ? [] : turns.slice(inheritedThrough + 1);
	}
	return turns.filter(turn => !isMessageHiddenFromTranscript(turn.message) && !isMessageRequestHiddenFromTranscript(turn.message)).map(turn => {
		const metadata = readUsageInfoMeta(turn.usage);
		const startedAt = turn.startedAt === undefined ? undefined : Date.parse(turn.startedAt);
		const reportedModel = metadata.autoModeResolved?.chosenModel ?? turn.usage?.model;
		const mcpServers: IUnwrappedMcpServer[] = [];
		const toolCallIds = new Set<string>();
		for (const part of turn.responseParts) {
			if (part.kind !== ResponsePartKind.ToolCall || toolCallIds.has(part.toolCall.toolCallId)) {
				continue;
			}
			toolCallIds.add(part.toolCall.toolCallId);
			const toolMetadata = readToolCallMeta(part.toolCall);
			if (toolMetadata.mcpServerName) {
				mcpServers.push({
					name: toolMetadata.mcpServerName,
					...(toolMetadata['vscode.mcpServerDisplayName'] ? { displayName: toolMetadata['vscode.mcpServerDisplayName'] } : {}),
				});
			}
		}
		return {
			id: JSON.stringify([chat, turn.id]), session, harness: agentHarness(provider),
			startedAt,
			endedAt: startedAt !== undefined && turn.duration !== undefined ? startedAt + turn.duration : undefined,
			duration: turn.duration,
			completed: turn.state === TurnState.Complete,
			model: reportedModel
				? { id: reportedModel, attribution: 'reported', provider }
				: turn.message.model?.id ? { id: turn.message.model.id, attribution: 'selected', provider } : undefined,
			tokens: metadata.turnTokenTotals,
			skills: turn.message.attachments?.flatMap(attachment => (attachment.type === MessageAttachmentKind.Resource || attachment.type === MessageAttachmentKind.Simple) && attachment.displayKind === 'skill' && attachment.label ? [attachment.label] : []),
			mcpServers,
		};
	});
}
