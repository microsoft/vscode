/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IAgentModelInfo } from '../../common/agent.js';
import type { IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { getEffectiveAgents } from '../../common/customAgents.js';
import { readAgentCustomizationMeta } from '../../common/meta/agentCustomizationMeta.js';
import { HandoffServerToolName } from '../../common/serverToolNames.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { MessageKind, PendingMessageKind, PolicyState, type AgentCustomization, type ModelSelection, type URI as ProtocolURI } from '../../common/state/sessionState.js';
import type { AgentHostStateManager } from '../agentHostStateManager.js';
import type { IServerToolDisplay, IServerToolDisplayResult, IServerToolExecutionContext, IServerToolGroup } from './agentServerToolHost.js';
import { matchServerToolModels } from './serverToolModelMatching.js';
import { askServerToolSingleSelect, onDidEndCallerTurn } from './serverToolUserInput.js';

/** Host operations `handoff` needs. */
export interface IHandoffToolAccessor {
	/** Whether the host-provided handoff feature is enabled. */
	isEnabled(): boolean;
	/** Whether the host may ask the user in `chat` now. */
	canAskUser(chat: ProtocolURI): boolean;
	/** Selects the agent and optional model for future turns by updating the chat's draft. */
	setDraftAgent(chat: ProtocolURI, agent: { readonly uri: string } | undefined, model?: ModelSelection): Promise<void>;
	/** The credentials the handoff turn runs with: those of the turn that called the tool. */
	getCredentialSource(chat: ProtocolURI): IAgentHostCredentialSource | undefined;
	/** Looks up models for this chat's harness and execution sponsor. */
	getModels(session: ProtocolURI, chat: ProtocolURI, credentials: IAgentHostCredentialSource | undefined, token: CancellationToken): Promise<readonly IAgentModelInfo[]>;
}

/** The name that selects the provider's default agent instead of a custom one, as `/agent` accepts it. */
const DEFAULT_AGENT_NAME = 'agent';
const MAX_HANDOFFS = 5;
const handoffQuestionId = 'handoff';
const queuedResultPrefix = 'Handed off to';
const declinedResultPrefix = 'No handoff:';
const notOfferedResultPrefix = 'Handoff not offered:';

const handoffToolDescription = 'Offer the user to hand this chat off to another agent that continues with a new prompt. Call it as the final step of a turn once your part of the work is done, when your instructions define handoffs (next steps with another agent, such as planning followed by implementing or reviewing), or when another custom agent is clearly better suited to continue. The prompt is sent as the next user message in this chat, so the new agent sees this chat\'s history; write it so the agent can continue without further input. If the user chooses a handoff, the chat switches to that agent and any specified model for the next and later messages. Without a model, the agent\'s own model is used if it defines one; otherwise the current model stays selected. The prompt runs when this turn ends; end the turn right away without calling more tools or replying. If the user declines, nothing changes and you finish the turn normally. Do not repeat the call in the same turn.';

interface IHandoffInput {
	readonly label: string;
	readonly agent: string;
	readonly prompt: string;
	readonly model?: string;
}

interface IHandoffArguments {
	readonly message: string | undefined;
	readonly handoffs: readonly IHandoffInput[];
}

export function createHandoffServerToolGroup(accessor?: IHandoffToolAccessor): IServerToolGroup {
	const isEnabled = () => accessor?.isEnabled() === true;
	return {
		definitions: [{
			name: HandoffServerToolName.Handoff,
			title: 'Hand Off',
			description: handoffToolDescription,
			inputSchema: {
				type: 'object',
				properties: {
					message: {
						type: 'string',
						description: 'Optional question shown to the user above the handoffs, such as "The plan is ready. How do you want to continue?"',
					},
					handoffs: {
						type: 'array',
						minItems: 1,
						maxItems: MAX_HANDOFFS,
						description: 'The handoffs the user chooses from, most likely first.',
						items: {
							type: 'object',
							properties: {
								label: { type: 'string', description: 'Short label of the choice, such as "Start Implementation".' },
								agent: { type: 'string', description: 'Name of the custom agent to switch to, or "agent" for the default agent.' },
								prompt: { type: 'string', description: 'The prompt the agent runs, sent as the next user message in this chat.' },
								model: { type: 'string', description: 'Optional model ID or exact name from the current chat model catalog.' },
							},
							required: ['label', 'agent', 'prompt'],
						},
					},
				},
				required: ['handoffs'],
			},
			annotations: { readOnlyHint: false },
			topLevelChatOnly: true,
			deferLoading: true,
		}],
		isEnabled,
		isEnabledForSession: isEnabled,
		getDisplay: (_tool, args, result) => handoffDisplay(args, result),
		execute: (stateManager, context, _tool, args) => handOff(accessor, stateManager, context, args),
	};
}

async function handOff(accessor: IHandoffToolAccessor | undefined, stateManager: AgentHostStateManager, context: IServerToolExecutionContext, args: unknown): Promise<string> {
	const turnId = context.turnId;
	if (!accessor || !turnId || stateManager.getActiveTurnId(context.chatUri) !== turnId) {
		throw new Error(localize('handoff.activeTurnRequired', "Handing off with this tool requires an active turn."));
	}
	const input = readHandoffArguments(args);
	if (!input) {
		throw new Error(`${HandoffServerToolName.Handoff} takes 'handoffs': 1 to ${MAX_HANDOFFS} objects with a non-empty 'label', 'agent' and 'prompt', and an optional non-empty 'model'. The only other top-level argument is 'message'.`);
	}
	const agents = getEffectiveAgents(stateManager.getSessionState(context.sessionUri)?.customizations).filter(agent => readAgentCustomizationMeta(agent).userInvocable !== false);
	const targets = input.handoffs.map(handoff => resolveAgent(handoff.agent, agents));
	const unresolved = targets.filter((target): target is string => typeof target === 'string');
	if (unresolved.length) {
		const available = [DEFAULT_AGENT_NAME, ...agents.map(agent => agent.name)].map(name => JSON.stringify(name)).join(', ');
		throw new Error(`${unresolved.join(' ')} Use one of the agents available in this chat: ${available}. Nothing was offered.`);
	}
	if (!accessor.canAskUser(context.chatUri)) {
		return `${notOfferedResultPrefix} the user cannot be asked right now, so no handoff was offered and nothing changed. Finish your turn normally and mention the suggested next steps.`;
	}

	const credentials = accessor.getCredentialSource(context.chatUri);
	const resolvedTargets = targets as IResolvedAgent[];
	const models = input.handoffs.some((handoff, index) => handoff.model !== undefined || readAgentModelPreferences(resolvedTargets[index].agent))
		? await readHandoffModels(accessor, stateManager, context, turnId, credentials)
		: [];
	// A choice's own model wins over the target agent's authored model, which wins over the current model.
	const resolved = input.handoffs.map((handoff, index) => ({
		...handoff,
		target: resolvedTargets[index],
		model: handoff.model !== undefined ? resolveHandoffModel(handoff.model, models) : resolveAgentModel(resolvedTargets[index].agent, models),
	}));
	const options = resolved.map((handoff, index) => ({
		id: String(index),
		label: handoff.model ? localize('handoff.optionLabelWithModel', "{0} (model: {1})", handoff.label, handoff.model.name) : handoff.label,
		description: agentDisplayName(handoff.target),
	}));
	const confirmation = new MarkdownString().appendText(input.message ?? localize('handoff.message', "How do you want to continue?"));
	for (const [index, option] of options.entries()) {
		confirmation.appendMarkdown('\n\n')
			.appendText(localize('handoff.optionPrompt', "{0} ({1})", option.label, option.description))
			.appendCodeblock('plaintext', resolved[index].prompt);
	}
	const answer = await askServerToolSingleSelect(stateManager, context, turnId, {
		id: handoffQuestionId,
		title: localize('handoff.title', "Hand Off"),
		message: confirmation.value,
		options,
	});
	if (!answer) {
		throw new CancellationError();
	}
	const chosen = answer.accepted && answer.selected !== undefined ? resolved[Number(answer.selected)] : undefined;
	if (!chosen) {
		return `${declinedResultPrefix} the user did not choose a handoff, so nothing changed. Finish your turn normally.`;
	}
	if (stateManager.getActiveTurnId(context.chatUri) !== turnId) {
		throw new CancellationError();
	}
	const agent = chosen.target.agent && { uri: chosen.target.agent.uri };
	const chat = stateManager.getChatState(context.chatUri);
	const currentModel = chat?.draft?.model ?? chat?.activeTurn?.message.model;
	const model = chosen.model && (currentModel?.id === chosen.model.id ? currentModel : { id: chosen.model.id });
	const queuedModel = model ?? currentModel;
	await accessor.setDraftAgent(context.chatUri, agent, model);
	if (stateManager.getActiveTurnId(context.chatUri) !== turnId) {
		throw new CancellationError();
	}
	stateManager.dispatchServerAction(context.chatUri, {
		type: ActionType.ChatPendingMessageSet,
		kind: PendingMessageKind.Queued,
		id: generateUuid(),
		message: { text: chosen.prompt, origin: { kind: MessageKind.Tool }, ...(agent ? { agent } : {}), ...(queuedModel ? { model: queuedModel } : {}) },
	}, credentials);
	const modelResult = chosen.model ? ` with model ${JSON.stringify(chosen.model.name)}` : '';
	return `${queuedResultPrefix} ${JSON.stringify(agentDisplayName(chosen.target))}${modelResult}: this chat now uses that selection, and its prompt ${JSON.stringify(chosen.prompt)} is queued to run when this turn ends. End this turn now without calling more tools or replying.`;
}

async function readHandoffModels(accessor: IHandoffToolAccessor, stateManager: AgentHostStateManager, context: IServerToolExecutionContext, turnId: string, credentials: IAgentHostCredentialSource | undefined): Promise<readonly IAgentModelInfo[]> {
	const cts = new CancellationTokenSource();
	const listener = onDidEndCallerTurn(stateManager, context, turnId, () => cts.cancel());
	try {
		return await raceCancellationError(accessor.getModels(context.sessionUri, context.chatUri, credentials, cts.token), cts.token);
	} finally {
		listener.dispose();
		cts.dispose();
	}
}

function resolveHandoffModel(reference: string, models: readonly IAgentModelInfo[]): IAgentModelInfo {
	const matches = matchServerToolModels(reference, models).filter(model => model.policyState !== PolicyState.Disabled);
	if (matches.length > 1) {
		throw new Error(`Model ${JSON.stringify(reference)} is ambiguous. Use one of these model IDs: ${matches.map(model => JSON.stringify(model.id)).join(', ')}. Nothing was offered.`);
	}
	if (matches.length === 1) {
		return matches[0];
	}
	const ids = models.filter(model => model.policyState !== PolicyState.Disabled).map(model => JSON.stringify(model.id));
	const guidance = ids.length ? `Use a model available in this chat: ${ids.join(', ')}, or omit 'model'.` : `Omit 'model'.`;
	throw new Error(`Model ${JSON.stringify(reference)} is not available in this chat. ${guidance} Nothing was offered.`);
}

interface IAgentModelPreferences {
	readonly models: readonly string[];
	readonly required: boolean;
}

/** The models a custom agent's file asks for, in order of preference. */
function readAgentModelPreferences(agent: AgentCustomization | undefined): IAgentModelPreferences | undefined {
	if (!agent) {
		return undefined;
	}
	const meta = readAgentCustomizationMeta(agent);
	const models = meta['vscode.models'] ?? (agent.model ? [agent.model] : undefined);
	return models?.length ? { models, required: meta['vscode.modelPolicy'] === 'required' } : undefined;
}

/**
 * The first of {@link agent}'s authored models that is available in this chat, or
 * `undefined` to keep the current model. An agent that requires its models rejects the
 * handoff when none is available.
 */
function resolveAgentModel(agent: AgentCustomization | undefined, models: readonly IAgentModelInfo[]): IAgentModelInfo | undefined {
	const preferences = readAgentModelPreferences(agent);
	if (!agent || !preferences) {
		return undefined;
	}
	const available = models.filter(model => model.policyState !== PolicyState.Disabled);
	for (const preference of preferences.models) {
		// Agent files may qualify Copilot models, as in "Claude Sonnet 4.5 (copilot)".
		const reference = preference.replace(/\s*\(copilot\)\s*$/i, '').trim();
		const exact = matchServerToolModels(reference, available);
		const key = reference.toLowerCase();
		const match = exact[0] ?? available.find(model => model.id.toLowerCase() === key || model.name.toLowerCase() === key);
		if (match) {
			return match;
		}
	}
	if (preferences.required) {
		throw new Error(`Agent ${JSON.stringify(agent.name)} requires one of the models ${preferences.models.map(model => JSON.stringify(model)).join(', ')}, and none is available in this chat. Offer a different agent or specify a 'model' for it. Nothing was offered.`);
	}
	return undefined;
}

interface IResolvedAgent {
	/** The custom agent, or `undefined` for the default agent. */
	readonly agent: AgentCustomization | undefined;
}

/** The agent {@link name} selects, or why it selects none. */
function resolveAgent(name: string, agents: readonly AgentCustomization[]): IResolvedAgent | string {
	const key = name.trim().toLowerCase();
	if (key === DEFAULT_AGENT_NAME) {
		return { agent: undefined };
	}
	const matches = agents.filter(agent => agent.name.toLowerCase() === key);
	if (matches.length === 1) {
		return { agent: matches[0] };
	}
	return matches.length
		? `More than one agent is named ${JSON.stringify(name)}.`
		: `No agent is named ${JSON.stringify(name)}.`;
}

function agentDisplayName(target: IResolvedAgent): string {
	return target.agent?.name ?? localize('handoff.defaultAgent', "Agent");
}

/** The arguments of a well-formed call with no extra properties, or `undefined`. */
function readHandoffArguments(args: unknown): IHandoffArguments | undefined {
	if (!isPlainObject(args)) {
		return undefined;
	}
	const { message, handoffs, ...rest } = args;
	if (Object.keys(rest).length || (message !== undefined && typeof message !== 'string') || !Array.isArray(handoffs) || !handoffs.length || handoffs.length > MAX_HANDOFFS) {
		return undefined;
	}
	const parsed: IHandoffInput[] = [];
	for (const handoff of handoffs) {
		if (!isPlainObject(handoff)) {
			return undefined;
		}
		const { label, agent, prompt, model, ...extra } = handoff;
		if (Object.keys(extra).length || !isNonEmptyString(label) || !isNonEmptyString(agent) || !isNonEmptyString(prompt) || (model !== undefined && !isNonEmptyString(model))) {
			return undefined;
		}
		parsed.push({ label: label.trim(), agent: agent.trim(), prompt, ...(model !== undefined ? { model: model.trim() } : {}) });
	}
	return { message: message?.trim() || undefined, handoffs: parsed };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function handoffDisplay(args: unknown, result: IServerToolDisplayResult | undefined): IServerToolDisplay {
	const count = readHandoffArguments(args)?.handoffs.length;
	return {
		displayName: localize('handoff.name', "Hand Off"),
		invocationMessage: count === 1
			? localize('handoff.invocationOne', "Offering a handoff")
			: localize('handoff.invocation', "Offering handoffs"),
		pastTenseMessage: handoffPastTenseMessage(result?.success ? result.text : undefined),
	};
}

function handoffPastTenseMessage(text: string | undefined): string {
	if (text?.startsWith(queuedResultPrefix)) {
		return localize('handoff.chosen', "Handoff chosen");
	}
	if (text?.startsWith(declinedResultPrefix)) {
		return localize('handoff.declined', "No handoff chosen");
	}
	if (text?.startsWith(notOfferedResultPrefix)) {
		return localize('handoff.notOffered', "Handoff not offered");
	}
	return localize('handoff.complete', "Offered handoffs");
}
