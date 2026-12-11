/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getDurationString } from '../../../../base/common/date.js';
import { escapeMarkdownSyntaxTokens } from '../../../../base/common/htmlContent.js';
import { isHighSurrogate } from '../../../../base/common/strings.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IAgentTurnModelDecision } from '../../common/agent.js';
import { AgentSystemNotificationKind, MAX_MODEL_ROUTER_DECISION_MATCHES, toAgentSystemNotificationMeta, type AgentModelRouterDecisionInclude, type IAgentModelRouterDecisionCard, type IAgentModelRouterDecisionMatch, type IAgentModelRouterDecisionQuestion, type IAgentModelRouterDecisionRequest, type ModelRouterDecisionAction, type ModelRouterDecisionReason } from '../../common/meta/agentSystemNotificationMeta.js';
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
	/** The name of the model the turn runs on. */
	readonly model: string;
	/** The id of the model the chat's last turn ran on, when it had one. */
	readonly lastModel: string | undefined;
	/** Which requests that route is for, in the router file's words. */
	readonly when: string | undefined;
	/** The name of each route's model, by the route as the decision names it. */
	readonly routeModels: ReadonlyMap<string, string>;
	readonly routed: IModelRoutedInfo;
	/** The decision named an earlier turn's work the message carries on with, and was sure enough of it for the router to go by. */
	readonly continuesEarlierWork: boolean;
	readonly reason: ModelRouterDecisionReason;
}

const BAR_CELLS = 10;

/** The most of a route's wording that a decision quotes. */
const MAX_QUOTED_WHEN_LENGTH = 120;

/**
 * A decision model call as a chat shows it: the message is what was sent, and the reply is the model the
 * turn runs on and why, and how well each route matched. The routes that did not match and the rest of the
 * decision are each folded away under a line of their own. The last part marks the turn as a decision and
 * says the same as a card, for a client that draws the decision itself.
 */
export function describeModelRouterDecision(input: IModelRouterDecisionInput): IAgentTurnModelDecision {
	const { call, pick, routed, reason } = input;
	const action = actionOf(input);
	const scores = describeScores(input);
	const decided = usedScores(input);
	const matches = matchesOf(input);
	// A message that carries on with earlier work has every route under one fold, as none of them decided.
	const folded = decided
		? scores?.others
		: scores && `${localize('modelRouterDecision.matchNotUsed', "How well each route matched the message on its own, which was not used")}\n\n${scores.all}`;
	return {
		decider: input.router,
		label: input.routerLabel,
		outcome: describeAction(action, input.route),
		...(pick ? {} : { failed: true }),
		turn: {
			id: generateUuid(),
			message: { text: call.text, origin: { kind: MessageKind.Tool } },
			responseParts: [
				{ kind: ResponsePartKind.Markdown, id: generateUuid(), content: describeAnswer(input, action, decided ? scores?.matched : undefined) },
				...(folded ? [{
					kind: ResponsePartKind.SystemNotification as const,
					content: { markdown: folded },
					_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ModelRouterDecisionDetail }),
				}] : []),
				{
					kind: ResponsePartKind.SystemNotification,
					content: { markdown: describeDetails(input) },
					_meta: toAgentSystemNotificationMeta({
						kind: AgentSystemNotificationKind.ModelRouterDecisionDetail,
						modelRouterDecision: {
							router: input.routerModelId, action, reason, route: input.route,
							...(routed.routeName ? { routeName: routed.routeName } : {}),
							...(routed.routeReference ? { routeReference: routed.routeReference } : {}),
							...(matches.length ? { matches } : {}),
							card: describeCard(input, action),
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

/** The decision as a client draws it itself: what the text of the turn says, with every route's match as a number. */
function describeCard(input: IModelRouterDecisionInput, action: ModelRouterDecisionAction): IAgentModelRouterDecisionCard {
	const { pick, routed, routeModels } = input;
	const previous = previousRouteOf(input);
	return {
		title: describeModelChange(action, input.model, input.route, input.lastModel === routed.chosenModel),
		...(routed.effort ? { effort: routed.effort } : {}),
		reason: describeReason(input, action),
		routes: sortedScores(pick).map(([route, probability]) => {
			const model = routeModels.get(route);
			return { route, ...(model ? { model } : {}), percent: toPercent(probability) };
		}),
		matchDecided: usedScores(input),
		...(previous ? { previousRoute: previous } : {}),
		request: describeRequest(input),
	};
}

/** The route the chat was on, when the turn moved it. */
function previousRouteOf({ routed, request }: IModelRouterDecisionInput): string | undefined {
	return routed.kept ? undefined : request.followUp?.currentModel;
}

/** Every route's score, best first. */
function sortedScores(pick: IModelRouterPick | undefined): [string, number][] {
	return Object.entries(pick?.probabilities ?? {}).sort(([, a], [, b]) => b - a);
}

/** The routes that matched the message best on its own, best first, which a client says to whoever is asked to change the router. */
function matchesOf({ pick }: IModelRouterDecisionInput): IAgentModelRouterDecisionMatch[] {
	return sortedScores(pick)
		.map(([route, probability]) => ({ route, percent: toPercent(probability) }))
		.filter(match => match.percent > 0)
		.slice(0, MAX_MODEL_ROUTER_DECISION_MATCHES);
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

/** The model the turn runs on and its effort, which is what a reader looks for first. */
function describeModel(action: ModelRouterDecisionAction, { model, lastModel, route, routed }: IModelRouterDecisionInput): string {
	const heading = `**${inline(describeModelChange(action, model, route, lastModel === routed.chosenModel))}**`;
	return routed.effort ? localize('modelRouterDecision.heading.withEffort', "{0} · {1} effort", heading, getReasoningEffortLabel(routed.effort)) : heading;
}

/**
 * What became of the chat's model. A route and its model change apart: two routes can run on one model, and
 * a route a chat stays on can by now run on another, when its `model` was edited or a model stopped being available.
 */
function describeModelChange(action: ModelRouterDecisionAction, model: string, route: string, sameModel: boolean): string {
	switch (action) {
		case 'usedFirst': return localize('modelRouterDecision.heading.usedFirst', "Sent to {0}, your first route", model);
		case 'picked': return localize('modelRouterDecision.heading.picked', "Sent to {0}", model);
		case 'stayed': return sameModel
			? localize('modelRouterDecision.heading.stayed', "Stayed on {0}", model)
			: localize('modelRouterDecision.heading.stayedRoute', "Stayed on the {0} route, now on {1}", route, model);
		case 'moved': return sameModel
			? localize('modelRouterDecision.heading.movedRoute', "Moved to the {0} route, still on {1}", route, model)
			: localize('modelRouterDecision.heading.moved', "Switched to {0}", model);
	}
}

/** The start of a route's wording, without the example requests it ends with: what a match is a match against. */
function quoteWhen(when: string | undefined): string | undefined {
	const text = when?.replace(/\s+/g, ' ').replace(/\s*Examples: ".*$/, '').trim();
	if (!text) {
		return undefined;
	}
	if (text.length <= MAX_QUOTED_WHEN_LENGTH) {
		return inline(text);
	}
	// Not half of a character that takes two code units, and whole words when there are any.
	const cut = text.slice(0, isHighSurrogate(text.charCodeAt(MAX_QUOTED_WHEN_LENGTH - 1)) ? MAX_QUOTED_WHEN_LENGTH - 1 : MAX_QUOTED_WHEN_LENGTH);
	const words = text.charAt(cut.length) === ' ' ? cut : cut.replace(/\s+\S*$/, '');
	return `${inline(words || cut)}…`;
}

/**
 * Why the turn runs on that model. A message that came close to carrying on with earlier work, which the
 * router did not go by, says so, as nothing else of the decision does. A chat that stayed because the router
 * was not sure of new work has said as much already.
 */
function describeReason(input: IModelRouterDecisionInput, action: ModelRouterDecisionAction): string {
	const why = describeWhy(input, action);
	const { pick } = input;
	return pick?.carriesOn?.route && !input.continuesEarlierWork && usedScores(input) && input.reason !== 'unsureNewWork'
		? localize('modelRouterDecision.why.nearlyContinued', "{0} It may continue the {1} work, but the router was not sure enough of that ({2}) to go by it.", why, `**${inline(pick.carriesOn.route)}**`, percent(pick.carriesOn.probability))
		: why;
}

/** Why the turn runs on that model, in the words of someone who has not read how a router works. */
function describeWhy(input: IModelRouterDecisionInput, action: ModelRouterDecisionAction): string {
	const { reason, route, call, pick } = input;
	const name = `**${inline(route)}**`;
	const quoted = quoteWhen(input.when);
	const first = action === 'usedFirst';
	switch (reason) {
		case 'freshPick': return quoted
			? localize('modelRouterDecision.why.matched.quoted', "Your message matched the {0} route: \"{1}\"", name, quoted)
			: localize('modelRouterDecision.why.matched', "Your message matched the {0} route.", name);
		case 'newWork': return quoted
			? localize('modelRouterDecision.why.newWork.quoted', "This message starts new work, and it matches the {0} route: \"{1}\"", name, quoted)
			: localize('modelRouterDecision.why.newWork', "This message starts new work, and it matches the {0} route.", name);
		case 'sameRouteWon': return localize('modelRouterDecision.why.sameRoute', "This message starts new work, and it matches the route the chat is already on, {0}.", name);
		case 'carriedOn': {
			return pick?.model && pick.model !== route
				? localize('modelRouterDecision.why.continues.other', "This message continues the {0} work, so the chat stayed on that route. On its own it fits {1} best, but a message that continues earlier work doesn't move.", name, `**${inline(pick.model)}**`)
				: localize('modelRouterDecision.why.continues', "This message continues the {0} work, so the chat stayed on that route.", name);
		}
		case 'wentBack': return localize('modelRouterDecision.why.returned', "This message continues earlier {0} work, so the chat went back to it.", name);
		case 'movedUp': {
			const earlier = pick?.carriesOn?.route;
			return earlier
				? localize('modelRouterDecision.why.movedUp', "This message continues the {0} work, but it clearly matches the {1} route, which runs on a costlier model, so the chat moved up to it.", `**${inline(earlier)}**`, name)
				: localize('modelRouterDecision.why.movedUp.unnamed', "This message clearly matches the {0} route, which runs on a costlier model than the chat was on, so the chat moved up to it.", name);
		}
		case 'unsureNewWork': {
			const matched = pick?.model ? `**${inline(pick.model)}**` : undefined;
			if (!matched) {
				return localize('modelRouterDecision.why.unsureNewWork.unnamed', "This message matches a route on a cheaper model, but the router was not sure that it starts new work, so the chat stayed on {0}.", name);
			}
			// Only an answer of "new work" has a score to show: one that named an earlier turn, or none, was not for new work at all.
			return pick?.carriesOn && pick.carriesOn.route === undefined
				? localize('modelRouterDecision.why.unsureNewWork.scored', "This message matches the {0} route, which runs on a cheaper model. The router was not sure enough that it starts new work ({1}) to move the chat there, so it stayed on {2}.", matched, percent(pick.carriesOn.probability), name)
				: localize('modelRouterDecision.why.unsureNewWork', "This message matches the {0} route, which runs on a cheaper model. The router was not sure that it starts new work, so the chat stayed on {1}.", matched, name);
		}
		case 'noRouteWon': return first
			? localize('modelRouterDecision.why.noWinner.first', "No single route stood out for this message, so the router used the first route in your list, {0}.", name)
			: localize('modelRouterDecision.why.noWinner.stayed', "No single route stood out for this message, so the chat stayed on {0}.", name);
		case 'routeUnavailable': return localize('modelRouterDecision.why.cannotUse', "The route this message matched can't be used, so the chat stayed on {0}.", name);
		case 'chatTooLong': {
			const { route: matched, goesBack } = tooLongTarget(input);
			const model = matched && input.routeModels.get(matched);
			if (!matched || !model) {
				return localize('modelRouterDecision.why.tooLong.unnamed', "This chat is too long for the model of the route this message fits, so it stayed on {0} rather than compact the conversation.", name);
			}
			return goesBack
				? localize('modelRouterDecision.why.tooLong.continues', "This message continues the {0} work, but this chat is too long for {1}, so it stayed on {2} rather than compact the conversation.", `**${inline(matched)}**`, inline(model), name)
				: localize('modelRouterDecision.why.tooLong', "This message fits the {0} route, but this chat is too long for {1}, so it stayed on {2} rather than compact the conversation.", `**${inline(matched)}**`, inline(model), name);
		}
		case 'noAnswer': return first
			? localize('modelRouterDecision.noAnswer.first', "The router got no answer from {0} after {1}, so it used the first route in your list, {2}.", inline(call.decisionModel), getDurationString(call.durationMs), name)
			: localize('modelRouterDecision.noAnswer.stayed', "The router got no answer from {0} after {1}, so the chat stayed on {2}.", inline(call.decisionModel), getDurationString(call.durationMs), name);
		case 'noClearFit': {
			const top = Object.entries(pick?.probabilities ?? {}).sort(([, a], [, b]) => b - a).at(0)?.[0];
			const closest = top && top !== route ? `**${inline(top)}**` : undefined;
			if (first) {
				return closest
					? localize('modelRouterDecision.why.unclear.first.closest', "No route clearly matched this message, so the router used the first route in your list, {0}. {1} came closest.", name, closest)
					: localize('modelRouterDecision.why.unclear.first', "No route clearly matched this message, so the router used the first route in your list, {0}.", name);
			}
			return closest
				? localize('modelRouterDecision.why.unclear.stayed.closest', "No route clearly matched this message, so the chat stayed on {0}. {1} came closest.", name, closest)
				: localize('modelRouterDecision.why.unclear.stayed', "No route clearly matched this message, so the chat stayed on {0}.", name);
		}
	}
}

/**
 * The route a chat was too long to move to. A message that carries on with earlier work on another route
 * would have gone back to it. One that carries on with the work of the route the chat is on has nowhere to go
 * back to: it was held back from moving up to the route it matches, as a message that starts new work is.
 */
function tooLongTarget({ continuesEarlierWork, pick, route }: IModelRouterDecisionInput): { readonly route: string | undefined; readonly goesBack: boolean } {
	const earlier = continuesEarlierWork ? pick?.carriesOn?.route : undefined;
	return earlier && earlier !== route ? { route: earlier, goesBack: true } : { route: pick?.model, goesBack: false };
}

/**
 * Whether the routes' scores decided: a message that carries on with an earlier turn runs on that turn's route
 * whatever they are, and so does one the chat was too long to go back to that route for. A chat held back from
 * the route its message matched, for its length or because the router was not sure of new work, still went by
 * them: they named the route it did not move to.
 */
function usedScores(input: IModelRouterDecisionInput): boolean {
	const { reason } = input;
	return reason !== 'carriedOn' && reason !== 'wentBack' && !(reason === 'chatTooLong' && tooLongTarget(input).goesBack);
}

/** The model the turn runs on, why, and how well the routes that matched did, when that decided. */
function describeAnswer(input: IModelRouterDecisionInput, action: ModelRouterDecisionAction, matched: string | undefined): string {
	return [describeModel(action, input), '', describeReason(input, action), ...(matched ? ['', localize('modelRouterDecision.scores', "How well each route matched:"), '', matched] : [])].join('\n');
}

/** A score as a share out of a hundred, which reads as how sure the router was. */
function toPercent(probability: number): number {
	return Math.round(Math.max(0, Math.min(1, probability)) * 100);
}

function percent(probability: number): string {
	return `${toPercent(probability)}%`;
}

interface IRouteScores {
	/** The routes that matched, with the route the turn runs on and the one the chat was on. */
	readonly matched: string;
	/** The routes that did not match, under a line that counts them, which a chat folds them under. */
	readonly others: string | undefined;
	/** Every route. */
	readonly all: string;
}

/** How well each route matched, with the route the turn runs on marked. */
function describeScores(input: IModelRouterDecisionInput): IRouteScores | undefined {
	const { pick, route, routeModels } = input;
	const scores = sortedScores(pick);
	if (!scores.length) {
		return undefined;
	}
	const previous = previousRouteOf(input);
	const rows = (listed: typeof scores) => table(
		[localize('modelRouterDecision.route', "Route"), localize('modelRouterDecision.model', "Model"), localize('modelRouterDecision.match', "Match"), ''],
		listed.map(([name, probability]) => {
			const filled = Math.round(Math.max(0, Math.min(1, probability)) * BAR_CELLS);
			return [
				name === route ? `**${inline(name)}**` : inline(name),
				inline(routeModels.get(name) ?? ''),
				// No-break spaces, so the bar and its number stay on one line.
				`\`${'\u2588'.repeat(filled)}${'\u2591'.repeat(BAR_CELLS - filled)}\`\u00a0${percent(probability)}`,
				name === route ? localize('modelRouterDecision.used', "Used") : name === previous ? localize('modelRouterDecision.whereChatWas', "Where the chat was") : '',
			];
		}),
	);
	const matched = scores.filter(([name, probability]) => percent(probability) !== percent(0) || name === route || name === previous);
	const others = scores.filter(score => !matched.includes(score));
	const count = others.length === 1
		? localize('modelRouterDecision.others.one', "1 other route didn't match")
		: localize('modelRouterDecision.others', "{0} other routes didn't match", others.length);
	return { matched: rows(matched), others: others.length ? `${count}\n\n${rows(others)}` : undefined, all: rows(scores) };
}

/** What a question asks, in a few words, for the questions a router asks. */
function questionTitle(name: string): string | undefined {
	switch (name) {
		case 'model': return localize('modelRouterDecision.question.model', "Which route the message fits");
		case 'carriesOn': return localize('modelRouterDecision.question.carriesOn', "Which earlier turn the message carries on with");
		case 'effort': return localize('modelRouterDecision.question.effort', "How much effort the work needs");
		default: return undefined;
	}
}

/** The request to the decision model in its parts, with what the router's file says in it once. */
function describeRequest({ call, pick }: IModelRouterDecisionInput): IAgentModelRouterDecisionRequest {
	const questions = call.questions.map((question): IAgentModelRouterDecisionQuestion => {
		const title = questionTitle(question.name);
		return {
			name: question.name,
			...(title ? { title } : {}),
			kind: question.kind,
			instructions: question.instructions,
			options: question.options,
			...(question.routesAreOptions ? { routesAreOptions: true } : {}),
		};
	});
	const includes = (include: AgentModelRouterDecisionInclude) => questions.some(question => question.instructions.some(piece => piece.kind === include));
	return {
		model: call.decisionModel,
		durationMs: call.durationMs,
		answered: !!pick,
		input: call.input,
		inputKind: call.inputKind,
		questions,
		routes: call.routes,
		...(call.guidance && includes('guidance') ? { guidance: call.guidance } : {}),
		...(call.routesText && includes('routes') ? { routesText: call.routesText } : {}),
	};
}

/** Text between fences that no run of backticks in it ends. */
function fenced(text: string, language: string): string {
	const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), run => run[0].length));
	const fence = '`'.repeat(Math.max(3, longest + 1));
	return `${fence}${language}\n${text}\n${fence}`;
}

/**
 * The request to the decision model as text, for a client that does not draw it: what the model read, each
 * question with its instructions and the answers it offers, and what the router's file says in them once, in
 * the words it was sent.
 * A chat shows the first line, and the others folded under it.
 */
function describeDetails(input: IModelRouterDecisionInput): string {
	const { call, pick } = input;
	const request = describeRequest(input);
	const blocks: string[] = [localize('modelRouterDecision.detailsTitle', "Request to the decision model")];
	if (pick) {
		blocks.push(localize('modelRouterDecision.decidedIn', "Asked {0}, which answered in {1}.", inline(call.decisionModel), getDurationString(call.durationMs)));
	}
	blocks.push(`**${localize('modelRouterDecision.input', "Input")}**`, fenced(request.input, request.inputKind === 'json' ? 'json' : ''));
	const guidanceBelow = localize('modelRouterDecision.guidanceBelow', "(Your guidance, below.)");
	const routesBelow = localize('modelRouterDecision.routesBelow', "(Your routes as instructions, below.)");
	request.questions.forEach((question, index) => {
		const name = localize('modelRouterDecision.question', "Question {0}: {1}", index + 1, inline(question.name));
		blocks.push(
			`**${question.title ? localize('modelRouterDecision.question.titled', "{0}. {1}", name, inline(question.title)) : name}**`,
			...question.instructions.flatMap(piece => piece.kind === 'text' ? piece.text.split(/\n+/).map(inline).filter(line => line) : [piece.kind === 'guidance' ? guidanceBelow : routesBelow]),
			question.routesAreOptions
				? localize('modelRouterDecision.options.routes', "Options: your routes, below.")
				: question.options.map(option => `- **${inline(option.value)}**: ${inline(option.description)}`).join('\n'),
		);
	});
	if (request.guidance) {
		blocks.push(`**${localize('modelRouterDecision.guidance', "Your guidance")}**`, ...request.guidance.split(/\n+/).map(inline).filter(line => line));
	}
	blocks.push(
		`**${localize('modelRouterDecision.routes', "Your routes ({0})", request.routes.length)}**`,
		request.routes.map(offered => `- **${inline(offered.id)}**: ${inline(offered.description)}`).join('\n'),
	);
	// The instructions say the routes in other words than the options do, so they are not the list above.
	if (request.routesText) {
		blocks.push(`**${localize('modelRouterDecision.routesText', "Your routes, as instructions")}**`, request.routesText.split(/\n+/).map(inline).filter(line => line).map(line => `- ${line}`).join('\n'));
	}
	return blocks.filter(block => block).join('\n\n');
}

function table(header: string[], rows: string[][]): string {
	return [header, header.map(() => '---'), ...rows].map(cells => `| ${cells.join(' | ')} |`).join('\n');
}

/** Text as one line of markdown that shows as it was written, also in a table cell, where a `|` would end the cell. */
function inline(text: string): string {
	return escapeMarkdownSyntaxTokens(text.replace(/\s+/g, ' ').trim()).replace(/&/g, '&amp;').replace(/\|/g, '&#124;').replace(/</g, '&lt;');
}
