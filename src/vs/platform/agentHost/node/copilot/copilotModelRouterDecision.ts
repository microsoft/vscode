/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getDurationString } from '../../../../base/common/date.js';
import { escapeMarkdownSyntaxTokens } from '../../../../base/common/htmlContent.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IAgentTurnModelDecision } from '../../common/agent.js';
import { AgentSystemNotificationKind, toAgentSystemNotificationMeta, type ModelRouterDecisionAction, type ModelRouterDecisionReason } from '../../common/meta/agentSystemNotificationMeta.js';
import { getReasoningEffortLabel } from '../../common/reasoningEffort.js';
import { MessageKind, ResponsePartKind, TurnState, type IModelRoutedInfo } from '../../common/state/sessionState.js';
import type { IModelRouterPick, IModelRouterPickCall, IModelRouterPickRequest } from './copilotModelRouter.js';

export interface IModelRouterDecisionInput {
	/** The key of the router in its model id, which it is found by. */
	readonly router: string;
	/** The model id the turn selected, `model-router:<key>`. */
	readonly routerModelId: string;
	readonly routerLabel: string;
	readonly request: IModelRouterPickRequest;
	readonly call: IModelRouterPickCall;
	/** The answer, or `undefined` when the decision model gave none. */
	readonly pick: IModelRouterPick | undefined;
	/** The route the turn runs on, as the decision names routes, and how the router got to it. */
	readonly route: string;
	readonly routed: IModelRoutedInfo;
	/** The effort the route sets itself, which the decision's effort does not change. */
	readonly routeEffort: string | undefined;
	readonly reason: ModelRouterDecisionReason;
}

const BAR_CELLS = 10;

/**
 * A decision model call as a chat shows it: the message is what was sent, and the reply is what the
 * router did and why, each route's score, and the rest folded away as its details.
 */
export function describeModelRouterDecision(input: IModelRouterDecisionInput): IAgentTurnModelDecision {
	const { call, pick, routed, reason } = input;
	const action = actionOf(input);
	return {
		decider: input.router,
		label: input.routerLabel,
		outcome: describeAction(action, input.route),
		...(pick ? {} : { failed: true }),
		turn: {
			id: generateUuid(),
			message: { text: call.text, origin: { kind: MessageKind.Tool } },
			responseParts: [
				{ kind: ResponsePartKind.Markdown, id: generateUuid(), content: describeAnswer(input, action) },
				{
					kind: ResponsePartKind.SystemNotification,
					content: { markdown: describeDetails(input) },
					_meta: toAgentSystemNotificationMeta({
						kind: AgentSystemNotificationKind.ModelRouterDecisionDetail,
						modelRouterDecision: {
							router: input.routerModelId, action, reason, route: input.route,
							...(routed.routeName ? { routeName: routed.routeName } : {}),
							...(routed.routeReference ? { routeReference: routed.routeReference } : {}),
						},
					}),
				},
			],
			usage: undefined,
			duration: call.durationMs,
			state: TurnState.Complete,
		},
	};
}

/** What the router did with the turn, from how it was routed. */
function actionOf({ routed, request }: IModelRouterDecisionInput): ModelRouterDecisionAction {
	if (routed.kept) {
		return 'stayed';
	}
	if (routed.defaulted) {
		return 'usedFirst';
	}
	return request.followUp ? 'moved' : 'picked';
}

/** What the router did, in a few words. */
function describeAction(action: ModelRouterDecisionAction, route: string): string {
	switch (action) {
		case 'stayed': return localize('modelRouterDecision.outcome.kept', "Stayed on {0}", route);
		case 'usedFirst': return localize('modelRouterDecision.outcome.defaulted', "Used {0}, the first route", route);
		case 'moved': return localize('modelRouterDecision.outcome.moved', "Moved to {0}", route);
		case 'picked': return localize('modelRouterDecision.outcome.picked', "Picked {0}", route);
	}
}

/** Why the router did it, in a line. */
function describeReason({ reason, route, call, pick }: IModelRouterDecisionInput): string {
	const name = inline(route);
	switch (reason) {
		case 'freshPick': return localize('modelRouterDecision.why.freshPick', "{0} fit best.", name);
		case 'newWork':
		case 'sameRouteWon': return localize('modelRouterDecision.why.fits', "New work that fits {0}.", name);
		case 'carriedOn': return localize('modelRouterDecision.why.carriedOn', "Carries on with the {0} work.", name);
		case 'wentBack': return localize('modelRouterDecision.why.wentBack', "Carries on with earlier {0} work.", name);
		case 'noRouteWon': return localize('modelRouterDecision.why.noRouteWon', "No route stood out.");
		case 'routeUnavailable': return localize('modelRouterDecision.why.routeUnavailable', "The route it fit can't be used.");
		case 'noAnswer': return localize('modelRouterDecision.noAnswer', "{0} gave no answer after {1}.", inline(call.decisionModel), getDurationString(call.durationMs));
		case 'noClearFit': {
			const closest = Object.entries(pick?.probabilities ?? {}).sort(([, a], [, b]) => b - a).at(0)?.[0];
			return closest && closest !== route
				? localize('modelRouterDecision.why.noClearFitClosest', "No route was a clear fit. {0} came closest.", inline(closest))
				: localize('modelRouterDecision.why.noClearFit', "No route was a clear fit.");
		}
	}
}

/** Whether the routes' scores decided: a message that carries on with an earlier turn runs on that turn's route whatever they are. */
function usedScores(reason: ModelRouterDecisionReason): boolean {
	return reason !== 'carriedOn' && reason !== 'wentBack';
}

/** What the router did, why, and each route's score when the scores decided. */
function describeAnswer(input: IModelRouterDecisionInput, action: ModelRouterDecisionAction): string {
	const scores = usedScores(input.reason) ? describeScores(input) : undefined;
	return [`**${inline(describeAction(action, input.route))}**`, '', describeReason(input), ...(scores ? ['', scores] : [])].join('\n');
}

/** Each route's score, with the route the turn runs on marked. */
function describeScores({ pick, request, route, routed }: IModelRouterDecisionInput): string | undefined {
	const scores = Object.entries(pick?.probabilities ?? {}).sort(([, a], [, b]) => b - a);
	if (!scores.length) {
		return undefined;
	}
	const previous = routed.kept ? undefined : request.followUp?.currentModel;
	return table(
		[localize('modelRouterDecision.route', "Route"), localize('modelRouterDecision.score', "Score"), ''],
		scores.map(([name, probability]) => {
			const filled = Math.round(Math.max(0, Math.min(1, probability)) * BAR_CELLS);
			return [
				name === route ? `**${inline(name)}**` : inline(name),
				// No-break spaces, so the bar and its number stay on one line.
				`\`${'\u2588'.repeat(filled)}${'\u2591'.repeat(BAR_CELLS - filled)}\`\u00a0${probability.toFixed(2)}`,
				name === route ? localize('modelRouterDecision.ran', "This turn") : name === previous ? localize('modelRouterDecision.was', "The chat was here") : '',
			];
		}),
	);
}

/** The rest of the decision. A chat shows the first line, and the others folded under it. */
function describeDetails(input: IModelRouterDecisionInput): string {
	const { call, pick, request: { followUp }, route, routed, routeEffort } = input;
	const blocks: string[] = [localize('modelRouterDecision.details', "Decision details")];
	if (pick) {
		blocks.push(localize('modelRouterDecision.answeredIn', "{0} answered in {1}.", inline(call.decisionModel), getDurationString(call.durationMs)));
	}
	if (pick?.carriesOn) {
		blocks.push(pick.carriesOn.route
			? localize('modelRouterDecision.carriesOn', "Carries on with earlier work on {0}: {1}", `**${inline(pick.carriesOn.route)}**`, pick.carriesOn.probability.toFixed(2))
			: localize('modelRouterDecision.newWork', "New work, not carrying on with an earlier turn: {0}", pick.carriesOn.probability.toFixed(2)));
	}
	const unusedScores = usedScores(input.reason) ? undefined : describeScores(input);
	if (unusedScores) {
		blocks.push(localize('modelRouterDecision.scoresNotUsed', "The routes' scores, which were not used:"), unusedScores);
	}
	if (pick?.effortScore !== undefined) {
		const score = localize('modelRouterDecision.effort', "Effort: {0} on a scale from 0 (low) to 4 (max).", pick.effortScore.toFixed(1));
		const use = routeEffort
			? localize('modelRouterDecision.effort.fixed', "Not used: the {0} route sets {1}.", inline(route), getReasoningEffortLabel(routeEffort))
			: routed.effort
				? localize('modelRouterDecision.effort.used', "The turn runs on {0} effort.", getReasoningEffortLabel(routed.effort))
				: '';
		blocks.push(`${score} ${use}`.trim());
	}
	const sent: [string, string][] = [];
	if (call.facts.length) {
		sent.push([localize('modelRouterDecision.sent.facts', "Facts"), call.facts.map(inline).join(' · ')]);
	}
	if (followUp) {
		// The route the chat is on is not sent, so that it does not pull the routes' scores towards it.
		if (followUp.currentEffort) {
			sent.push([localize('modelRouterDecision.sent.effort', "Current effort"), getReasoningEffortLabel(followUp.currentEffort)]);
		}
		sent.push([
			localize('modelRouterDecision.sent.soFar', "So far"),
			localize('modelRouterDecision.sent.soFarValue', "Turns: {0} · Last turn: {1} · Tool calls: {2}, failed: {3}", followUp.turns, inline(followUp.lastTurnState ?? '-'), followUp.lastTurnToolCalls, followUp.lastTurnFailedToolCalls),
		]);
	}
	if (sent.length) {
		blocks.push(table([localize('modelRouterDecision.sent', "Sent with the message"), ''], sent));
	}
	if (call.recentTurns.length) {
		const user = localize('modelRouterDecision.turn.user', "User:");
		const agent = localize('modelRouterDecision.turn.agent', "Agent:");
		const routeLabel = localize('modelRouterDecision.turn.route', "Route:");
		blocks.push(
			`**${localize('modelRouterDecision.turns', "Earlier turns ({0})", call.recentTurns.length)}**`,
			call.recentTurns.map((turn, index) => `${index + 1}. **${user}** ${inline(turn.prompt)}\n\n   **${agent}** ${inline(turn.response)}\n${turn.route ? `\n   **${routeLabel}** ${inline(turn.route)}\n` : ''}`).join('\n'),
		);
	}
	blocks.push(
		`**${localize('modelRouterDecision.routes', "Routes offered ({0})", call.routes.length)}**`,
		call.routes.map(offered => `- **${inline(offered.id)}**: ${inline(offered.description)}`).join('\n'),
	);
	for (const question of call.questions) {
		blocks.push(
			`**${localize('modelRouterDecision.instructions', "Instructions: {0}", inline(question.name))}**`,
			question.instructions.split(/\n+/).map(inline).filter(line => line).join('\n\n'),
		);
	}
	return blocks.join('\n\n');
}

function table(header: string[], rows: string[][]): string {
	return [header, header.map(() => '---'), ...rows].map(cells => `| ${cells.join(' | ')} |`).join('\n');
}

/** Text as one line of markdown that shows as it was written, also in a table cell, where a `|` would end the cell. */
function inline(text: string): string {
	return escapeMarkdownSyntaxTokens(text.replace(/\s+/g, ' ').trim()).replace(/&/g, '&amp;').replace(/\|/g, '&#124;').replace(/</g, '&lt;');
}
