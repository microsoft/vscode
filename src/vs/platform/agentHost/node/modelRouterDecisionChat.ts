/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../nls.js';
import type { IAgentTurnModelDecision } from '../common/agent.js';
import { toToolCallMeta } from '../common/meta/agentToolCallMeta.js';
import { ActionType, type IToolCallCompleteAction, type IToolCallReadyAction, type IToolCallStartAction } from '../common/state/sessionActions.js';
import { ToolCallConfirmationReason, ToolResultContentType, type URI } from '../common/state/sessionState.js';

/** The id of the tool call that shows a turn's `index`th model decision. */
export function modelRouterDecisionToolCallId(turnId: string, index: number): string {
	return `modelRouterDecision:${turnId}:${index}`;
}

/** What the chat that holds a decider's decisions is found by. A chat has one for each decider, such as each model router it used. */
export function modelRouterDecisionChatKey(decision: IAgentTurnModelDecision): string {
	return `modelRouterDecisions:${decision.label}`;
}

/** The title of the chat that holds a decider's decisions. */
export function modelRouterDecisionChatTitle(decision: IAgentTurnModelDecision): string {
	return localize('modelRouterDecision.chatTitle', "{0} routing decisions", decision.label);
}

/**
 * The tool call that shows a model decision in the turn it routed, the way a subagent call is
 * shown: it names `chat`, the chat that holds what was sent and what came back. Every decision
 * of a chat's decider is a turn of the same chat, so later tool calls name a chat that is
 * recorded under the first one.
 *
 * No agent ran it as a tool, so it is presentation-only.
 */
export function modelRouterDecisionToolCallActions(turnId: string, toolCallId: string, decision: IAgentTurnModelDecision, chat: URI): (IToolCallStartAction | IToolCallReadyAction | IToolCallCompleteAction)[] {
	const base = { turnId, toolCallId, _meta: toToolCallMeta({ toolKind: 'modelRouterDecision', subagentDescription: decision.outcome, subagentChatUri: chat }) };
	const title = localize('modelRouterDecision.title', "{0}: {1}", decision.label, decision.outcome);
	return [
		{ ...base, type: ActionType.ChatToolCallStart, toolName: 'model_router_decision', displayName: localize('modelRouterDecision.name', "Model Router Decision") },
		{ ...base, type: ActionType.ChatToolCallReady, invocationMessage: title, confirmed: ToolCallConfirmationReason.NotNeeded },
		{
			...base,
			type: ActionType.ChatToolCallComplete,
			result: {
				success: !decision.failed,
				pastTenseMessage: title,
				// The pill names the router where a subagent's names its kind of agent.
				content: [{ type: ToolResultContentType.Subagent, resource: chat, title: decision.label, agentName: 'model-router' }],
			},
		},
	];
}
