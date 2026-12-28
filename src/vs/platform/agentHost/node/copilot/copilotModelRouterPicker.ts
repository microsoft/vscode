/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { hash } from '../../../../base/common/hash.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { agentDecisionErrorKind, type IAgentDecisionQuestion, type IAgentDecisionsRequest, type IAgentDecisionsResult } from '../../common/agentDecisions.js';
import type { AgentModelRouterDecisionInstruction } from '../../common/meta/agentSystemNotificationMeta.js';
import { MODEL_ROUTER_MAX_ROUTES } from '../../common/modelRouter.js';
import { MODEL_ROUTER_DEFAULT_DECISION_MODEL } from '../../common/modelRouterConfig.js';
import { ModelRouterPickerError, ModelRouterPickerFailure, type IModelRouterPick, type IModelRouterPickCall, type IModelRouterPickCallQuestion, type IModelRouterPicker, type IModelRouterPickRequest } from './copilotModelRouter.js';

/** Routing holds up the turn, so a slow decision falls back to the router's fallback route. */
const DECISION_TIMEOUT_MS = 5000;
/** Limits on what is sent, as UTF-8 bytes after JSON escaping, which is how the runtime measures requests. */
export const modelRouterRequestLimits = {
	prompt: 32 * 1024,
	recentTurn: 8 * 1024,
	/** Facts about the request: each one line of at most this many characters, and at most this many of them. */
	situationLine: 400,
	situationLines: 8,
	/** The whole request; the runtime rejects more than 256 KiB. */
	request: 200 * 1024,
} as const;

export type ModelRouterAskDecisions = (request: IAgentDecisionsRequest) => Promise<IAgentDecisionsResult>;

/** Without this, the decision model judges a request by its length and routes most of them to the lightest model. */
const agentFraming = 'The request goes to an AI coding agent that works in the user\'s repositories with tools: it can read files, run commands and edit code. Judge the work the request needs to be done well, not how short the message is: a short message can start a long investigation.';

/** Short follow-ups read as easy on their own; the work they hand over usually isn't. */
const followUpEffortNote = 'This is a follow-up in an ongoing chat; recentTurns are the earlier messages and replies. Read the latest message together with them: a short message such as "fix it", "do that", "go ahead and implement it" or "open a PR with the fix" asks the agent to carry out the work the earlier turns discussed, so judge the work that involves, not the length of the message.';

/** A follow-up that starts new work is routed as a first message is, so the route the chat is on does not pull the scores towards it. */
const followUpModelNote = 'This is a follow-up in an ongoing chat: recentTurns are the earlier messages and replies, oldest first, and request is the latest message. Read the latest message together with them to see what work it asks for, such as what "it" or "that" refers to. Then pick the route for that work as you would for the first message of a new chat.';

/**
 * On its own, a question about a reply reads as a quick question, and would move the chat off the route its work is on.
 * Asking which earlier turn the message carries on with keeps the chat there, and lets it go back to the route of work
 * it left for a question on the side. `routes` are the routes of the recent turns and the one the chat is on.
 */
function followUpCarriesOnQuestion(routes: readonly string[], newWork: string): IAgentDecisionQuestion {
	return {
		kind: 'choice',
		name: 'carriesOn',
		instructions: 'This is a follow-up in an ongoing chat with an AI coding agent: recentTurns are the earlier messages and replies, oldest first, each with the route it ran on, and request is the latest message. Which earlier turn does the latest message carry on with, if any?',
		options: [
			...routes.map(route => ({ value: route, description: `The message carries on with an earlier turn whose route is "${route}": it asks about that reply or that work, or asks to adjust, redo, finish or go back to it, however short or simple the message is.` })),
			{ value: newWork, description: 'The message carries on with none of them: it is a new question or task, or it asks to build what the chat has only discussed.' },
		],
	};
}

/** A first turn's message goes as plain text, as the Decisions API expects its input; this routes better than a JSON field. */
const firstTurnLead = 'A user sent this message to an AI coding agent:\n\n';

/** Under their own heading, so the facts are not read as the user's words. */
const situationLead = 'Facts about this request, which are not part of the message:\n';

const situationNote = ' The request comes with facts about it, such as what is attached, the mode the user chose and the workspace. Use them together with the message to judge the work.';

const effortCriteria: readonly string[] = [
	'Low: a trivial lookup, mechanical edit, or simple explanation.',
	'Medium: a well-specified, multi-step task in a familiar area.',
	'High: complex reasoning or difficult coding; ambiguous, multi-file, or earlier attempts failed.',
	'Extra high: only when a route asks for extra high effort on this kind of request.',
	'Max: only when a route asks for max effort on this kind of request.',
];

/** Asks the decision model which route fits a request, through the agent's gated `askDecisions`. */
export class DecisionsModelRouterPicker implements IModelRouterPicker {

	private readonly _model: string;

	/** `model` is the decision model to ask; a missing or blank one is the default. */
	constructor(private readonly _ask: ModelRouterAskDecisions, model?: string) {
		this._model = model?.trim() || MODEL_ROUTER_DEFAULT_DECISION_MODEL;
	}

	async pick(request: IModelRouterPickRequest): Promise<IModelRouterPick> {
		if (request.candidates.length > MODEL_ROUTER_MAX_ROUTES) {
			throw new ModelRouterPickerError(ModelRouterPickerFailure.Unavailable, `A router picks between at most ${MODEL_ROUTER_MAX_ROUTES} models`);
		}
		const built = buildRequest(request, this._model);
		const stopWatch = StopWatch.create();
		const call = (decisionModel: string): IModelRouterPickCall => ({ decisionModel, durationMs: Math.round(stopWatch.elapsed()), ...built.sent });
		let result: IAgentDecisionsResult;
		try {
			result = await this._ask(built.decisions);
		} catch (error) {
			const kind = agentDecisionErrorKind(error);
			throw new ModelRouterPickerError(
				kind === 'notEnabled' || kind === 'noModel' || kind === 'unauthenticated' ? ModelRouterPickerFailure.NoDecisionModel : ModelRouterPickerFailure.Unavailable,
				`decisions.ask failed: ${kind ?? (error instanceof Error ? error.name : 'unknown')}`,
				call(this._model),
			);
		}
		return { ...toPick(result, built.facts, built.newWork), call: call(result.model) };
	}
}

/** Rotates the options by the request, so the decision model doesn't favour whichever route is listed first. */
function rotateForRequest<T>(items: readonly T[], text: string): readonly T[] {
	const start = Math.abs(hash(text)) % Math.max(items.length, 1);
	return [...items.slice(start), ...items.slice(0, start)];
}

function escapedBytes(value: unknown): number {
	return VSBuffer.fromString(JSON.stringify(value)).byteLength;
}

/** The longest prefix of `text` that is at most `maxBytes` once JSON-escaped (quotes excluded). */
export function truncateToEscapedBytes(text: string, maxBytes: number): string {
	if (escapedBytes(text) - 2 <= maxBytes) {
		return text;
	}
	let low = 0;
	let high = text.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (escapedBytes(text.slice(0, mid)) - 2 <= maxBytes) {
			low = mid;
		} else {
			high = mid - 1;
		}
	}
	// Don't leave half of a surrogate pair at the end.
	const end = low > 0 && /[\uD800-\uDBFF]/.test(text[low - 1]) ? low - 1 : low;
	return text.slice(0, end);
}

export function buildModelRouterDecisionsRequest(request: IModelRouterPickRequest, model: string = MODEL_ROUTER_DEFAULT_DECISION_MODEL): IAgentDecisionsRequest {
	return buildRequest(request, model).decisions;
}

/** The request to ask, and what of the turn is in it. The facts are each cut to a line, and all are left out when the request has no room. */
function buildRequest(request: IModelRouterPickRequest, model: string): { readonly decisions: IAgentDecisionsRequest; readonly facts: readonly string[]; readonly newWork: string; readonly sent: Omit<IModelRouterPickCall, 'decisionModel' | 'durationMs'> } {
	const { followUp } = request;
	// Each fact stays one bounded line, so none can pose as another or crowd out the message.
	const facts = (request.situation ?? []).map(line => line.replace(/\s+/g, ' ').trim().slice(0, modelRouterRequestLimits.situationLine)).filter(line => line).slice(0, modelRouterRequestLimits.situationLines);
	let situation = facts.length ? facts : undefined;
	const routes = request.candidates.map(candidate => `${candidate.name}: ${candidate.when}`).join('\n');
	const options = rotateForRequest(request.candidates, request.text).map(candidate => ({ value: candidate.id, description: `${candidate.name}${candidate.facts ? ` (${candidate.facts})` : ''}. Use for: ${candidate.when}` }));
	const levels = effortCriteria.map(criterion => ({ label: criterion.slice(0, criterion.indexOf(':')), description: criterion }));
	const earlierRoutes = followUp ? [...new Set([...followUp.recentTurns.flatMap(turn => turn.route ? [turn.route] : []), followUp.currentModel])] : [];
	// An answer of its own, which no route's name is.
	let newWork = 'new-work';
	while (request.candidates.some(candidate => candidate.id === newWork)) {
		newWork += '_';
	}
	// The instructions are put together from pieces, so that what the router's file says in them is known as
	// that, and is not found by its words, which the rest of the instructions can have too.
	const text = (value: string): AgentModelRouterDecisionInstruction => ({ kind: 'text', text: value });
	const guidance: AgentModelRouterDecisionInstruction[] = request.guidance ? [text('\n\nThe user\'s guidance for every request:\n'), { kind: 'guidance' }] : [];
	const toInstructions = (pieces: readonly AgentModelRouterDecisionInstruction[]): string => pieces.map(piece => piece.kind === 'text' ? piece.text : piece.kind === 'guidance' ? request.guidance : routes).join('');
	const questions = (): { readonly question: IAgentDecisionQuestion; readonly pieces: readonly AgentModelRouterDecisionInstruction[] }[] => {
		const model = [
			text(`${agentFraming}${situation ? situationNote : ''}\n\nPick the model the user would want for this request, going by the routes they wrote for when to use each model. Follow the routes over your own view of the models.`),
			...guidance,
			...(followUp ? [text(`\n\n${followUpModelNote}`)] : []),
		];
		const carriesOn = followUp ? followUpCarriesOnQuestion(earlierRoutes, newWork) : undefined;
		const effort = [
			text(`${agentFraming}${situation ? situationNote : ''}\n\nHow much reasoning effort does this request need? If one of the routes below covers this kind of request and says what effort to use, follow it.\n\n`),
			...(routes ? [{ kind: 'routes' as const }] : []),
			...guidance,
			...(followUp ? [text(`\n\n${followUpEffortNote}`)] : []),
		];
		return [
			{ question: { kind: 'choice', name: 'model', instructions: toInstructions(model), options }, pieces: model },
			...(carriesOn ? [{ question: carriesOn, pieces: [text(carriesOn.instructions)] }] : []),
			...(request.askEffort ? [{ question: { kind: 'score' as const, name: 'effort', instructions: toInstructions(effort), levels }, pieces: effort }] : []),
		];
	};
	let prompt = truncateToEscapedBytes(request.text, modelRouterRequestLimits.prompt);
	let recentTurns = followUp?.recentTurns.map(turn => {
		const prompt = truncateToEscapedBytes(turn.prompt, modelRouterRequestLimits.recentTurn / 2);
		return { prompt, response: truncateToEscapedBytes(turn.response, modelRouterRequestLimits.recentTurn - escapedBytes(prompt)), ...(turn.route ? { route: turn.route } : {}) };
	}) ?? [];
	const build = (): IAgentDecisionsRequest => ({
		model,
		context: followUp
			? {
				kind: 'json',
				// JSON has no `undefined`, so facts the turn lacks are left out.
				value: {
					request: prompt,
					...(situation ? { situation } : {}),
					...(followUp.currentEffort !== undefined ? { currentEffort: followUp.currentEffort } : {}),
					recentTurns,
					turns: followUp.turns,
					...(followUp.lastTurnState !== undefined ? { lastTurnState: followUp.lastTurnState } : {}),
					lastTurnToolCalls: followUp.lastTurnToolCalls,
					lastTurnFailedToolCalls: followUp.lastTurnFailedToolCalls,
				},
			}
			: { kind: 'text', text: `${firstTurnLead}${prompt}${situation ? `\n\n${situationLead}${situation.map(line => `- ${line}`).join('\n')}` : ''}` },
		questions: questions().map(asked => asked.question),
		timeoutMs: DECISION_TIMEOUT_MS,
		purpose: 'vscode.modelRouter.route',
	});
	let built = build();
	// The caps above keep requests well under the limit; this only guards against long route text.
	// When it is still too large, the facts about the request are dropped before the user's message is cut.
	while (escapedBytes(built) > modelRouterRequestLimits.request && (recentTurns.length || situation || prompt.length)) {
		if (recentTurns.length) {
			recentTurns = recentTurns.slice(1);
		} else if (situation) {
			situation = undefined;
		} else {
			prompt = prompt.slice(0, Math.floor(prompt.length / 2));
		}
		built = build();
	}
	// Routing with nothing of the request left, or over the limit, would be a guess, so the router falls back instead.
	if (escapedBytes(built) > modelRouterRequestLimits.request || (!prompt.trim() && !situation)) {
		throw new ModelRouterPickerError(ModelRouterPickerFailure.Unavailable, 'The router\'s routes and guidance leave no room for the request');
	}
	return {
		decisions: built, facts: situation ?? [], newWork,
		sent: {
			text: prompt,
			input: built.context.kind === 'json' ? JSON.stringify(built.context.value, undefined, 2) : built.context.text,
			inputKind: built.context.kind,
			routes: options.map(option => ({ id: option.value, description: option.description })),
			// As the last request asked them: its facts can have been dropped to fit, which the instructions say.
			questions: questions().flatMap(({ question, pieces }): IModelRouterPickCallQuestion[] => question.kind === 'choice'
				? [{ name: question.name, kind: question.kind, instructions: pieces, options: question.name === 'model' ? [] : question.options, ...(question.name === 'model' ? { routesAreOptions: true } : {}) }]
				: question.kind === 'score'
					? [{ name: question.name, kind: question.kind, instructions: pieces, options: question.levels.map(level => ({ value: level.label, description: level.description })) }]
					: []),
			...(request.guidance ? { guidance: request.guidance } : {}),
			...(request.askEffort && routes ? { routesText: routes } : {}),
		},
	};
}

/** A tied or refused model answer is no pick, so the router falls back rather than choosing between equals. */
function toPick(result: IAgentDecisionsResult, facts: readonly string[], newWork: string): IModelRouterPick {
	const answer = (name: string) => result.answers.find(candidate => candidate.name === name);
	const model = answer('model');
	const effort = answer('effort');
	const carriesOn = answer('carriesOn');
	const clearModel = model?.kind === 'choice' && !model.tied ? model : undefined;
	return {
		model: clearModel?.value,
		confidence: clearModel?.confidence ?? 0,
		probabilities: model?.kind === 'choice' ? Object.fromEntries(model.probabilities.map(entry => [entry.value, entry.probability])) : {},
		...(effort?.kind === 'score' ? { effortScore: effort.score } : {}),
		// A tie between two answers names no turn to carry on with, so the message is routed as new work.
		...(carriesOn?.kind === 'choice' && !carriesOn.tied ? { carriesOn: { route: carriesOn.value === newWork ? undefined : carriesOn.value, probability: carriesOn.probabilities.find(entry => entry.value === carriesOn.value)?.probability ?? carriesOn.confidence } } : {}),
		...(facts.length ? { facts } : {}),
	};
}
