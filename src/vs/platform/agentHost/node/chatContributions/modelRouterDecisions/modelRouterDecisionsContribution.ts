/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { IAgentTurnModelDecision } from '../../../common/agent.js';
import type { IAgentHostChatContribution, IAgentHostChatContributionContext, IHydrationContext, IOutgoingTurn } from '../../../common/agentHostChatContributionsService.js';
import { readToolCallMeta, toToolCallMeta } from '../../../common/meta/agentToolCallMeta.js';
import { ActionType, type IToolCallCompleteAction, type IToolCallReadyAction, type IToolCallStartAction } from '../../../common/state/sessionActions.js';
import { ChatInteractivity, ChatOriginKind, ResponsePartKind, ToolCallConfirmationReason, ToolResultContentType, type ResponsePart, type MaterializedTurn, type URI } from '../../../common/state/sessionState.js';
import { IAgentHostChatOwnershipService, mintSubagentChatUri } from '../../agentHostChatOwnershipService.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../../agentHostStateManager.js';

/**
 * Shows the decisions a model was asked to route a turn, so a pick can be checked. A chat's
 * decisions by one decider are the turns of one read-only chat, and each routed turn gets a
 * tool call that names that chat, the way a subagent call names its chat.
 *
 * The decisions chat is in no provider's transcript, so it lasts while the host has the session.
 */
export class ModelRouterDecisionsContribution extends Disposable implements IAgentHostChatContribution {

	static readonly id = 'modelRouterDecisions';
	/** After the stage that restores failed turns, which are saved whole. */
	readonly order = 120;

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
	) {
		super();
	}

	onOutgoingTurn(turn: IOutgoingTurn): undefined {
		turn.modelDecisions?.forEach((decision, index) => {
			const toolCallId = `modelRouterDecision:${turn.turnId}:${index}`;
			// The key names the routed chat as well as the decider: chats of a session share a shaped chat URI space.
			const chat = mintSubagentChatUri(this._chatOwnership, turn.session, turn.chat, `modelRouterDecisions:${turn.chat}:${decision.decider}`);
			const turns = this._stateManager.getChatState(chat)?.turns;
			// Not the routed turn's id: a turn id names one turn of a session, whichever of its chats has it.
			const decisionTurn: MaterializedTurn = { ...decision.turn, id: toolCallId };
			// The chat has the decision before a tool call names it, and gains it without a turn's lifecycle: nothing ran, and nothing is unread.
			if (turns) {
				this._stateManager.refreshChatHistory(chat, turns, [...turns, decisionTurn]);
			} else {
				this._stateManager.addChat(turn.session, chat, chat, {
					title: localize('modelRouterDecision.chatTitle', "{0} routing decisions", decision.label),
					turns: [decisionTurn],
					origin: { kind: ChatOriginKind.Tool, chat: turn.chat, toolCallId },
					interactivity: ChatInteractivity.ReadOnly,
					shownOnly: true,
				});
			}
			for (const action of decisionToolCallActions(turn.turnId, toolCallId, decision, chat, decisionTurn.id)) {
				this._stateManager.dispatchServerAction(turn.chat, action);
			}
		});
		return undefined;
	}

	/** A restored turn can still have a decision's tool call, when the decisions chat is gone with the host that had it. */
	onHydrateTurns(_context: IHydrationContext, turns: readonly MaterializedTurn[]): readonly MaterializedTurn[] {
		const namesLostChat = (part: ResponsePart) => {
			if (part.kind !== ResponsePartKind.ToolCall) {
				return false;
			}
			const { toolKind, subagentChatUri } = readToolCallMeta(part.toolCall);
			return toolKind === 'modelRouterDecision' && (subagentChatUri === undefined || this._stateManager.getChatState(subagentChatUri) === undefined);
		};
		return turns.some(turn => turn.responseParts.some(namesLostChat))
			? turns.map(turn => ({ ...turn, responseParts: turn.responseParts.filter(part => !namesLostChat(part)) }))
			: turns;
	}
}

/**
 * The tool call that names the decisions chat in the turn a decision routed. No agent ran it as
 * a tool, so it is presentation-only. Every tool call of a decider names the same chat, which
 * the catalog records under the first of them, and each names its own decision's turn of that chat.
 */
function decisionToolCallActions(turnId: string, toolCallId: string, decision: IAgentTurnModelDecision, chat: URI, decisionTurnId: string): (IToolCallStartAction | IToolCallReadyAction | IToolCallCompleteAction)[] {
	const base = { turnId, toolCallId, _meta: toToolCallMeta({ toolKind: 'modelRouterDecision', subagentDescription: decision.outcome, subagentChatUri: chat, 'vscode.subagentChatTurnId': decisionTurnId }) };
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
				content: [{ type: ToolResultContentType.Subagent, resource: chat, title: decision.label, agentName: 'model-router' }],
			},
		},
	];
}
