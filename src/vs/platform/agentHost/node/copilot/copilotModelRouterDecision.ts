/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getDurationString } from '../../../../base/common/date.js';
import { escapeMarkdownSyntaxTokens } from '../../../../base/common/htmlContent.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IAgentTurnModelDecision } from '../../common/agent.js';
import { AgentSystemNotificationKind, toAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { getReasoningEffortLabel } from '../../common/reasoningEffort.js';
import { MessageKind, ResponsePartKind, TurnState, type IModelRoutedInfo, type ResponsePart } from '../../common/state/sessionState.js';
import type { IModelRouterPick, IModelRouterPickCall, IModelRouterPickRequest } from './copilotModelRouter.js';

export interface IModelRouterDecisionInput {
	/** The router's name, which its file is found by. */
	readonly router: string;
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
	/** Why the router did not follow the answer, when it did not. */
	readonly note?: string;
}

const BAR_CELLS = 10;

/**
 * A decision model call as a chat shows it: the message is what was sent, and the reply is the
 * rest of the request, folded away, and each route's score.
 */
export function describeModelRouterDecision(input: IModelRouterDecisionInput): IAgentTurnModelDecision {
	const { call, pick } = input;
	const markdown = (content: string): ResponsePart => ({ kind: ResponsePartKind.Markdown, id: generateUuid(), content });
	const sent = describeSent(input);
	return {
		decider: input.router,
		label: input.routerLabel,
		outcome: describeOutcome(input),
		...(pick ? {} : { failed: true }),
		turn: {
			id: generateUuid(),
			message: { text: call.text, origin: { kind: MessageKind.Tool } },
			responseParts: [
				...(sent ? [markdown(sent)] : []),
				...describeDetails(input).map((content): ResponsePart => ({
					kind: ResponsePartKind.SystemNotification,
					content: { markdown: content },
					_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ModelRouterDecisionDetail }),
				})),
				markdown(describeAnswer(input)),
			],
			usage: undefined,
			duration: call.durationMs,
			state: TurnState.Complete,
		},
	};
}

/** What the router did, in a few words. */
function describeOutcome({ route, routed, request }: IModelRouterDecisionInput): string {
	if (routed.kept) {
		return localize('modelRouterDecision.outcome.kept', "Stayed on {0}", route);
	}
	if (routed.defaulted) {
		return localize('modelRouterDecision.outcome.defaulted', "Used {0}, the first route", route);
	}
	return request.followUp
		? localize('modelRouterDecision.outcome.moved', "Moved to {0}", route)
		: localize('modelRouterDecision.outcome.picked', "Picked {0}", route);
}

/** The short facts that went with the message. */
function describeSent({ call, request: { followUp } }: IModelRouterDecisionInput): string | undefined {
	const rows: [string, string][] = [];
	if (call.facts.length) {
		rows.push([localize('modelRouterDecision.sent.facts', "Facts"), call.facts.map(inline).join(' · ')]);
	}
	if (followUp) {
		rows.push([
			localize('modelRouterDecision.sent.current', "Chat is on"),
			followUp.currentEffort
				? localize('modelRouterDecision.sent.currentEffort', "{0} · {1} effort", inline(followUp.currentModel), getReasoningEffortLabel(followUp.currentEffort))
				: inline(followUp.currentModel),
		]);
		rows.push([
			localize('modelRouterDecision.sent.soFar', "So far"),
			localize('modelRouterDecision.sent.soFarValue', "Turns: {0} · Last turn: {1} · Tool calls: {2}, failed: {3}", followUp.turns, inline(followUp.lastTurnState ?? '-'), followUp.lastTurnToolCalls, followUp.lastTurnFailedToolCalls),
		]);
	}
	return rows.length ? table([localize('modelRouterDecision.sent', "Sent with the message"), ''], rows) : undefined;
}

/** The long parts of the request. Each is a summary line with its details under it, which a chat shows folded. */
function describeDetails({ call }: IModelRouterDecisionInput): string[] {
	const details: string[] = [];
	if (call.recentTurns.length) {
		const user = localize('modelRouterDecision.turn.user', "User:");
		const agent = localize('modelRouterDecision.turn.agent', "Agent:");
		const route = localize('modelRouterDecision.turn.route', "Route:");
		details.push([
			localize('modelRouterDecision.turns', "Earlier turns ({0})", call.recentTurns.length),
			'',
			...call.recentTurns.map((turn, index) => `${index + 1}. **${user}** ${inline(turn.prompt)}\n\n   **${agent}** ${inline(turn.response)}\n${turn.route ? `\n   **${route}** ${inline(turn.route)}\n` : ''}`),
		].join('\n'));
	}
	details.push([
		localize('modelRouterDecision.routes', "Routes offered ({0})", call.routes.length),
		'',
		...call.routes.map(route => `- **${inline(route.id)}**: ${inline(route.description)}`),
	].join('\n'));
	for (const question of call.questions) {
		details.push([
			localize('modelRouterDecision.instructions', "Instructions: {0}", inline(question.name)),
			'',
			...question.instructions.split(/\n+/).map(inline).filter(line => line).flatMap(line => [line, '']),
		].join('\n'));
	}
	return details;
}

/** What the router did, which earlier turn a follow-up carries on with, each route's score with the route the turn runs on marked, and what became of the effort the decision gave. */
function describeAnswer(input: IModelRouterDecisionInput): string {
	const { call, pick, request, route, routed, routeEffort, note } = input;
	const outcome = `**${inline(describeOutcome(input))}**`;
	if (!pick) {
		return [outcome, '', localize('modelRouterDecision.noAnswer', "{0} gave no answer after {1}.", inline(call.decisionModel), getDurationString(call.durationMs))].join('\n');
	}
	const previous = routed.kept ? undefined : request.followUp?.currentModel;
	const lines = [
		outcome,
		'',
		localize('modelRouterDecision.answered', "{0} answered in {1}:", inline(call.decisionModel), getDurationString(call.durationMs)),
		'',
		...(pick.carriesOn ? [
			pick.carriesOn.route
				? localize('modelRouterDecision.carriesOn', "Carries on with earlier work on {0}: {1}", `**${inline(pick.carriesOn.route)}**`, pick.carriesOn.probability.toFixed(2))
				: localize('modelRouterDecision.newWork', "New work, not carrying on with an earlier turn: {0}", pick.carriesOn.probability.toFixed(2)),
			'',
		] : []),
		table(
			[localize('modelRouterDecision.route', "Route"), localize('modelRouterDecision.score', "Score"), ''],
			Object.entries(pick.probabilities).sort(([, a], [, b]) => b - a).map(([name, probability]) => {
				const filled = Math.round(Math.max(0, Math.min(1, probability)) * BAR_CELLS);
				return [
					name === route ? `**${inline(name)}**` : inline(name),
					// No-break spaces, so the bar and its number stay on one line.
					`\`${'\u2588'.repeat(filled)}${'\u2591'.repeat(BAR_CELLS - filled)}\`\u00a0${probability.toFixed(2)}`,
					name === route ? localize('modelRouterDecision.ran', "This turn") : name === previous ? localize('modelRouterDecision.was', "The chat was here") : '',
				];
			}),
		),
	];
	if (pick.effortScore !== undefined) {
		const score = localize('modelRouterDecision.effort', "Effort: {0} on a scale from 0 (low) to 4 (max).", pick.effortScore.toFixed(1));
		const use = routeEffort
			? localize('modelRouterDecision.effort.fixed', "Not used: the {0} route sets {1}.", inline(route), getReasoningEffortLabel(routeEffort))
			: routed.effort
				? localize('modelRouterDecision.effort.used', "The turn runs on {0} effort.", getReasoningEffortLabel(routed.effort))
				: '';
		lines.push('', `${score} ${use}`.trim());
	}
	if (note) {
		lines.push('', inline(note));
	}
	return lines.join('\n');
}

function table(header: string[], rows: string[][]): string {
	return [header, header.map(() => '---'), ...rows].map(cells => `| ${cells.join(' | ')} |`).join('\n');
}

/** Text as one line of markdown that shows as it was written, also in a table cell, where a `|` would end the cell. */
function inline(text: string): string {
	return escapeMarkdownSyntaxTokens(text.replace(/\s+/g, ' ').trim()).replace(/&/g, '&amp;').replace(/\|/g, '&#124;').replace(/</g, '&lt;');
}
