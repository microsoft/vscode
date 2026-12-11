/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ILogService } from '../../../log/common/log.js';
import { AgentModelSourceUnavailableError, type IAgentModelInfo, type IAgentTurnModelResolution } from '../../common/agent.js';
import { ContextSizeConfigKey } from '../../common/agentModelConfiguration.js';
import type { AgentModelRouterDecisionInstruction, ModelRouterDecisionReason } from '../../common/meta/agentSystemNotificationMeta.js';
import { isPresentationOnlyToolCall } from '../../common/meta/agentToolCallMeta.js';
import { readUsageInfoMeta } from '../../common/meta/agentUsageMeta.js';
import { modelContextSizes, modelContextSizeTokens, modelDefaultContextSize, modelRouterLabel, modelRouterNameFromModelId, resolveModelRouter, routeListsModel, type IModelRouter, type IResolvedModelRoute, type ModelRouterContextSize, type ModelRouterEffortLevel } from '../../common/modelRouter.js';
import { describeModelRouterModel, describeModelRouterSituation, modelRouterPriceRank, modelRouterSituationFor, type IModelRouterSituation } from '../../common/modelRouterSituation.js';
import { isReasoningEffortLevel, ReasoningEffortConfigKey, reasoningEffortLevels } from '../../common/reasoningEffort.js';
import { ResponsePartKind, ToolCallStatus, type IModelRoutedInfo, type ModelSelection, type Turn } from '../../common/state/sessionState.js';
import type { IModelRouterFile } from '../../common/modelRouterFiles.js';
import { firstModelRouterError } from './copilotModelRouterCatalog.js';
import { describeModelRouterDecision } from './copilotModelRouterDecision.js';

// ---- The decision picker -------------------------------------------------------

export interface IModelRouterCandidate {
	readonly id: string;
	readonly name: string;
	readonly when: string;
	readonly facts?: string;
}

export interface IModelRouterRecentTurn {
	readonly prompt: string;
	readonly response: string;
	readonly route?: string;
}

export interface IModelRouterFollowUp {
	readonly currentModel: string;
	readonly currentEffort: string | undefined;
	/** The chat's recent turns, oldest first: each user prompt, the final assistant text, and the route the turn ran on when this router picked it. */
	readonly recentTurns: readonly IModelRouterRecentTurn[];
	readonly turns: number;
	readonly lastTurnState: string | undefined;
	readonly lastTurnToolCalls: number;
	readonly lastTurnFailedToolCalls: number;
}

export interface IModelRouterPickRequest {
	readonly text: string;
	readonly candidates: readonly IModelRouterCandidate[];
	/** The router's `guidance`, applied to every decision. */
	readonly guidance: string;
	/** Whether to also ask how much reasoning effort the request needs. */
	readonly askEffort: boolean;
	readonly followUp?: IModelRouterFollowUp;
	readonly situation?: readonly string[];
	readonly chat: string;
}

export interface IModelRouterPick {
	readonly model: string | undefined;
	readonly confidence: number;
	readonly probabilities: Readonly<Record<string, number>>;
	/** Expected effort rank, from 0 (low) to 4 (max). */
	readonly effortScore?: number;
	/** For a follow-up: the route of the earlier turn its message carries on with, or no route for new work, and how likely that answer is. */
	readonly carriesOn?: { readonly route: string | undefined; readonly probability: number };
	/** The facts about the turn the decision was told, which can be fewer or shorter than it was offered. */
	readonly facts?: readonly string[];
	/** The call behind this pick. A picker that reports it has its decision shown in the chat. */
	readonly call?: IModelRouterPickCall;
}

/** A question of a call to the decision model, as it was sent. */
export interface IModelRouterPickCallQuestion {
	readonly name: string;
	/** A `choice` picks one of the options, and a `score` rates on them as levels. */
	readonly kind: 'choice' | 'score';
	/** The instructions in the pieces they were put together from: text, and the router's guidance or its routes where they are in them. */
	readonly instructions: readonly AgentModelRouterDecisionInstruction[];
	/** The answers offered, in the order they were sent. Those of the question that picks a route are the call's routes. */
	readonly options: readonly { readonly value: string; readonly description: string }[];
	readonly routesAreOptions?: boolean;
}

/** A call to the decision model: what was sent, which can be cut to fit, and how long the answer took. */
export interface IModelRouterPickCall {
	readonly decisionModel: string;
	readonly durationMs: number;
	/** The user's message, as much of it as was sent. */
	readonly text: string;
	/** What the decision model reads beside the questions, as it was sent: text, or JSON written out. */
	readonly input: string;
	readonly inputKind: 'text' | 'json';
	/** The routes offered, in the order and the words they were sent. */
	readonly routes: readonly { readonly id: string; readonly description: string }[];
	/** The questions asked, in order. */
	readonly questions: readonly IModelRouterPickCallQuestion[];
	/** The router's guidance and its routes as the instructions of the questions have them, word for word, when any has them. */
	readonly guidance?: string;
	readonly routesText?: string;
}

export const enum ModelRouterPickerFailure {
	/** The account can't use the decision model, or the runtime can't ask one. */
	NoDecisionModel = 'noDecisionModel',
	Unavailable = 'unavailable',
}

export class ModelRouterPickerError extends Error {
	/** `call` is the call that failed, when one was made. */
	constructor(readonly failure: ModelRouterPickerFailure, message: string, readonly call?: IModelRouterPickCall) {
		super(message);
	}
}

/** Asks a decision model which route fits a request. */
export interface IModelRouterPicker {
	pick(request: IModelRouterPickRequest): Promise<IModelRouterPick>;
}

// ---- Routing policy ------------------------------------------------------------

/** Below this a first-turn pick is treated as "no route fits", and the chat starts on the router's first model. */
const MIN_PICK_CONFIDENCE = 0.4;
/** Follow-ups that only tell the agent to carry on; they keep the chat's model without a routing call. */
const CONTINUATION = /^\s*(ok(ay)?|yes|yep|sure|continue|proceed|next|go ahead|do it|go on|thanks?( you)?)[.!]?\s*$/i;
/** How many earlier turns a follow-up decision sees. */
const RECENT_TURNS = 4;

/** What decides whether a follow-up moves a running chat to the route its message fits. */
export const modelRouterSwitchPolicy = {
	/** From this on, the message carries on with an earlier turn, and the chat runs on that turn's route. */
	minCarriesOn: 0.5,
	/** How sure the picker must be about the route for new work: the same bar as for a first message. */
	minPickProbability: MIN_PICK_CONFIDENCE,
	/**
	 * How sure the picker must be about a route on a costlier model for a chat on a low-cost model to move up to
	 * it with a message that carries on with its work. Such a chat started on a question that read as small.
	 */
	minMoveUpProbability: 0.8,
	/**
	 * How sure the picker must be that a message starts new work for the chat to move to a route on a cheaper
	 * model. A check, a question on the side or a write-up in the middle of the work often reads as new work,
	 * barely, and moving for it takes the work to a smaller model and resets the prompt cache.
	 */
	minNewWorkToMoveDown: 0.7,
} as const;

/**
 * The most of a model's context window a chat may already fill for a follow-up to move to it. Past about this
 * share the runtime compacts the conversation, and the router does not move a chat to a model that would have
 * to compact it.
 */
const MAX_SWITCH_CONTEXT_SHARE = 0.8;

/** How far a follow-up's score must move from the current effort, so a borderline score does not change it. */
const EFFORT_CHANGE_MARGIN = 0.75;

/** An effort level on the picker's scale, where `low` is 0 and `max` is 4. */
export function reasoningEffortRank(level: ModelRouterEffortLevel): number {
	return reasoningEffortLevels.indexOf(level) - reasoningEffortLevels.indexOf('low');
}

/** The supported level closest to a rank on the picker's scale. */
function closestEffort(supported: readonly ModelRouterEffortLevel[], rank: number | undefined): ModelRouterEffortLevel | undefined {
	if (rank === undefined || supported.length === 0) {
		return undefined;
	}
	return supported.reduce((best, effort) => Math.abs(reasoningEffortRank(effort) - rank) < Math.abs(reasoningEffortRank(best) - rank) ? effort : best);
}

export interface IModelRouterEffortInput {
	readonly current: string | undefined;
	readonly score: number | undefined;
	readonly supported: readonly ModelRouterEffortLevel[];
}

/** The effort for a follow-up on the same model. It holds steady unless the request clearly differs. */
export function decideModelRouterEffort({ current, score, supported }: IModelRouterEffortInput): string | undefined {
	if (current === undefined || !supported.includes(current as ModelRouterEffortLevel)) {
		return closestEffort(supported, score);
	}
	if (score === undefined || Math.abs(score - reasoningEffortRank(current as ModelRouterEffortLevel)) < EFFORT_CHANGE_MARGIN) {
		return current;
	}
	return closestEffort(supported, score);
}

/** Whether a follow-up moves the chat, or the rule that kept it where it is. */
export type ModelRouterSwitchDecision = 'switch' | 'returns' | 'movesUp' | 'carriesOn' | 'samePick' | 'lowScore' | 'unsureNewWork';

export interface IModelRouterSwitchInput {
	readonly currentModel: string;
	readonly pick: IModelRouterPick;
	/** The routes whose model costs more than the chat's, when the chat is on a low-cost model. None when the costs aren't known. */
	readonly costlierRoutes?: ReadonlySet<string>;
	/** The routes whose model costs less than the chat's. None when the costs aren't known. */
	readonly cheaperRoutes?: ReadonlySet<string>;
}

/**
 * Decides whether a follow-up moves the chat. A message that carries on with an earlier turn runs on
 * that turn's route, which is where the chat is unless it left that work for a question on the side.
 * Any other message is new work, and goes to the route it fits as a first message does.
 *
 * A chat on a low-cost model is the exception: a message that carries on with its work and clearly fits
 * a route on a costlier model moves up to that route. The work has outgrown the model it started on.
 *
 * A move to a cheaper model takes more than a move to any other: the picker must be sure the message starts
 * new work, not only lean that way.
 */
export function decideModelRouterSwitch({ currentModel, pick, costlierRoutes, cheaperRoutes }: IModelRouterSwitchInput): ModelRouterSwitchDecision {
	const policy = modelRouterSwitchPolicy;
	if (pick.carriesOn?.route && pick.carriesOn.probability >= policy.minCarriesOn) {
		if (pick.carriesOn.route !== currentModel) {
			return 'returns';
		}
		return pick.model && costlierRoutes?.has(pick.model) && (pick.probabilities[pick.model] ?? pick.confidence) >= policy.minMoveUpProbability ? 'movesUp' : 'carriesOn';
	}
	if (!pick.model || pick.model === currentModel) {
		return 'samePick';
	}
	if ((pick.probabilities[pick.model] ?? pick.confidence) < policy.minPickProbability) {
		return 'lowScore';
	}
	if (cheaperRoutes?.has(pick.model) && !(pick.carriesOn && pick.carriesOn.route === undefined && pick.carriesOn.probability >= policy.minNewWorkToMoveDown)) {
		return 'unsureNewWork';
	}
	return 'switch';
}

// ---- The engine ----------------------------------------------------------------

export interface IModelRouterRouteRequest {
	readonly chat: string;
	/** The model id the turn selected, `model-router:<key>`. */
	readonly modelId: string;
	/** The router file it selects, if one was found. */
	readonly file: IModelRouterFile | undefined;
	readonly text: string;
	readonly models: readonly IAgentModelInfo[];
	readonly previousTurns: readonly Turn[];
	readonly situation?: IModelRouterSituation;
	/** Asks the decision model; without one, a first turn uses the router's first route. */
	readonly picker: IModelRouterPicker | undefined;
}

const keepCurrent: IAgentTurnModelResolution = { selection: undefined, notices: [] };

interface IRouteContext {
	readonly request: IModelRouterRouteRequest;
	readonly router: IModelRouter;
	/**
	 * What turns record the router by: the key in its model id. Two routers can have the same
	 * name, one in the host's folders and one a client registered, and a pick by one of them is
	 * not the other's to keep.
	 */
	readonly routerKey: string;
	readonly routes: readonly IResolvedModelRoute[];
	readonly candidates: readonly IModelRouterCandidate[];
	readonly situation: readonly string[] | undefined;
	/** The chat already runs on a long context window, which a later turn must not take away. */
	readonly keepLongContext: boolean;
	/** The model the chat's last turn ran on, which a route the chat stays on can have left since. */
	readonly lastModel: string | undefined;
}

/**
 * Resolves a `model-router:<key>` selection to one of the router's models for a main-agent turn.
 *
 * The chat's current model comes from its own turns rather than router state, so a pick
 * survives a host restart and a forked chat inherits it.
 */
export class CopilotModelRouter {

	constructor(@ILogService private readonly _logService: ILogService) { }

	async resolve(request: IModelRouterRouteRequest): Promise<IAgentTurnModelResolution> {
		const routerKey = modelRouterNameFromModelId(request.modelId) ?? request.modelId;
		const file = request.file;
		const name = file?.name ?? routerKey;
		if (!file?.router) {
			return {
				...keepCurrent,
				notices: [file
					? localize('modelRouter.invalid', "The model router {0} has a problem, so this chat kept its current model: {1}", name, firstModelRouterError(file) ?? '')
					: localize('modelRouter.missing', "The model router {0} was not found, so this chat kept its current model.", name)],
			};
		}
		const router = file.router;
		const { routes } = resolveModelRouter(router, request.models);
		if (routes.length === 0) {
			// A turn that selected a registered model source's model never runs on another model, and a registered router is one.
			if (file.modelSourceId !== undefined) {
				throw new AgentModelSourceUnavailableError(localize('modelRouter.sourceNoModels', "None of the models in the model router {0} are available on this agent host. Choose another model.", modelRouterLabel(router)));
			}
			return { ...keepCurrent, notices: [localize('modelRouter.noModels', "None of the models in the model router {0} are available, so this chat kept its current model.", modelRouterLabel(router))] };
		}
		const last = lastSelectionOf(request.previousTurns);
		const situation = describeModelRouterSituation(modelRouterSituationFor(router, request.situation));
		const context: IRouteContext = {
			request, router, routerKey, routes,
			candidates: routes.map(route => {
				const facts = describeModelRouterModel(route.model);
				return { id: routeKey(route), name: route.model.name, when: route.route.when, ...(facts ? { facts } : {}) };
			}),
			situation: situation.length ? situation : undefined,
			keepLongContext: isOnLongContext(request.previousTurns),
			lastModel: last?.model,
		};
		// Only this router's own pick is a model to keep: picking a router, or another one, asks for a fresh route.
		const current = last?.router === routerKey ? currentRouteOf(routes, last) : undefined;
		return current
			? this._routeFollowUp(context, current, keptEffort(current, last?.effort))
			: this._routeFresh(context, last?.model);
	}

	/** Whether the router asks for effort at all: only when it picks effort and some route leaves it open. */
	private _asksEffort({ router, routes }: IRouteContext): boolean {
		return router.effort === 'auto' && routes.some(route => !route.effort);
	}

	/** The effort for a route: its checked fixed level, or the picker's score. Undefined leaves the model's default. */
	private _effortFor({ router }: IRouteContext, route: IResolvedModelRoute, score: number | undefined): string | undefined {
		if (router.effort === 'off') {
			return undefined;
		}
		return route.effort ?? (router.effort === 'auto' ? closestEffort(route.supportedEfforts, score) : undefined);
	}

	/** Picks a model for a chat with none to keep: its first turn, or one whose model is no longer in the router. */
	private async _routeFresh(context: IRouteContext, previousId: string | undefined): Promise<IAgentTurnModelResolution> {
		const { request, routes, router } = context;
		const fallback = routes[0];
		const switchedFrom = (route: IResolvedModelRoute) => previousId && previousId !== route.model.id ? { switchedFrom: previousId } : {};
		if (routes.length === 1) {
			return decision(context, fallback, { ...switchedFrom(fallback), ...preferenceOf(fallback) }, [], this._effortFor(context, fallback, undefined));
		}
		if (!hasRequest(request)) {
			return decision(context, fallback, { ...switchedFrom(fallback), defaulted: true }, [], this._effortFor(context, fallback, undefined));
		}
		const pickRequest: IModelRouterPickRequest = { text: request.text, candidates: context.candidates, guidance: router.guidance, askEffort: this._asksEffort(context), chat: request.chat, situation: context.situation };
		let pick: IModelRouterPick;
		try {
			if (!request.picker) {
				throw new ModelRouterPickerError(ModelRouterPickerFailure.Unavailable, 'No decision model');
			}
			pick = await request.picker.pick(pickRequest);
		} catch (error) {
			this._logService.warn(`[ModelRouter] ${request.chat}: pick failed; using ${fallback.model.id}`, error);
			return decision(context, fallback, { ...switchedFrom(fallback), defaulted: true }, [describeFailure(router, error, fallback.model.name)], this._effortFor(context, fallback, undefined), { request: pickRequest, error, reason: 'noAnswer' });
		}
		const picked = routes.find(route => routeKey(route) === pick.model);
		if (!picked || pick.confidence < MIN_PICK_CONFIDENCE) {
			this._logService.info(`[ModelRouter] ${request.chat}: no confident pick (${pick.model}, ${pick.confidence}); using ${fallback.model.id}${describeDecision(pick)}`);
			// A tie names no route, so none came closest.
			return decision(context, fallback, { ...switchedFrom(fallback), defaulted: true }, [], this._effortFor(context, fallback, pick.effortScore), { request: pickRequest, pick, reason: pick.model ? 'noClearFit' : 'noRouteWon' });
		}
		const effort = this._effortFor(context, picked, pick.effortScore);
		this._logService.info(`[ModelRouter] ${request.chat}: picked ${picked.model.id} (${pick.confidence}) effort=${effort}${describeDecision(pick)}`);
		return decision(context, picked, { ...switchedFrom(picked), ...preferenceOf(picked) }, [], effort, { request: pickRequest, pick, reason: 'freshPick' });
	}

	/** Moves the chat when its message clearly fits another route, and otherwise keeps its model. */
	private async _routeFollowUp(context: IRouteContext, current: IResolvedModelRoute, currentEffort: string | undefined): Promise<IAgentTurnModelResolution> {
		const { request, router, routerKey, routes } = context;
		const stay = decision(context, current, { kept: true }, [], router.effort === 'off' ? undefined : current.effort ?? currentEffort);
		// "Continue" alone keeps the model, but not when it brings a new attachment a route can go by.
		const continues = CONTINUATION.test(request.text) && !request.situation?.attachments?.length;
		if (!request.picker || router.switching === 'first-turn' || routes.length === 1 || !hasRequest(request) || continues) {
			return stay;
		}
		const { previousTurns } = request;
		const lastTurn = previousTurns.at(-1);
		// Only the tools the agent ran: a row the host added to the turn, such as this router's own decision, is not one.
		const toolCalls = lastTurn?.responseParts.flatMap(part => part.kind === ResponsePartKind.ToolCall && !isPresentationOnlyToolCall(part.toolCall) ? [part.toolCall] : []) ?? [];
		const pickRequest: IModelRouterPickRequest = {
			text: request.text,
			candidates: context.candidates,
			guidance: router.guidance,
			askEffort: this._asksEffort(context),
			chat: request.chat,
			situation: context.situation,
			followUp: {
				currentModel: routeKey(current),
				currentEffort,
				recentTurns: previousTurns.slice(-RECENT_TURNS).map(turn => {
					const route = routeOfTurn(turn, routerKey, routes);
					return { prompt: turn.message.text, response: finalResponseText(turn), ...(route ? { route } : {}) };
				}),
				turns: previousTurns.length,
				lastTurnState: lastTurn?.state,
				lastTurnToolCalls: toolCalls.length,
				lastTurnFailedToolCalls: toolCalls.filter(call => call.status === ToolCallStatus.Completed && !call.success).length,
			},
		};
		let pick: IModelRouterPick;
		try {
			pick = await request.picker.pick(pickRequest);
		} catch (error) {
			// A follow-up already has a good model, so a routing outage is not worth interrupting it for.
			this._logService.warn(`[ModelRouter] ${request.chat}: follow-up pick failed; staying on ${current.model.id}`, error);
			return { ...stay, ...decisionsOf(context, current, stay.routed, { request: pickRequest, error, reason: 'noAnswer' }) };
		}
		const outcome = decideModelRouterSwitch({ currentModel: routeKey(current), pick, costlierRoutes: costlierRoutesOf(routes, current), cheaperRoutes: cheaperRoutesOf(routes, current) });
		this._logService.info(`[ModelRouter] ${request.chat}: follow-up ${outcome}; current=${current.model.id} pick=${pick.model}${pick.carriesOn ? ` carriesOn=${pick.carriesOn.route ?? 'new work'} (${pick.carriesOn.probability})` : ''}${describeDecision(pick)}`);
		const effort = router.effort === 'auto' && !current.effort
			? decideModelRouterEffort({ current: currentEffort, score: pick.effortScore, supported: current.supportedEfforts })
			: this._effortFor(context, current, undefined);
		const target = routes.find(route => routeKey(route) === (outcome === 'returns' ? pick.carriesOn?.route : pick.model));
		if ((outcome !== 'switch' && outcome !== 'returns' && outcome !== 'movesUp') || !target) {
			return decision(context, current, { kept: true }, [], effort, { request: pickRequest, pick, reason: reasonToStay(outcome, pick) });
		}
		const fitted = fitConversation(context, current, target, conversationTokensOf(previousTurns));
		if (!fitted) {
			this._logService.info(`[ModelRouter] ${request.chat}: follow-up stays on ${current.model.id}; the chat is too long for ${target.model.id}`);
			return decision(context, current, { kept: true }, [], effort, { request: pickRequest, pick, reason: 'chatTooLong' });
		}
		return decision(context, fitted, { switchedFrom: current.model.id, ...preferenceOf(fitted) }, [], this._effortFor(context, fitted, pick.effortScore), { request: pickRequest, pick, reason: outcome === 'returns' ? 'wentBack' : outcome === 'movesUp' ? 'movedUp' : 'newWork' });
	}
}

/** Why a follow-up kept its route. A message that fits a route the router can't run, or carries on with one, stays where it is. */
function reasonToStay(outcome: ModelRouterSwitchDecision, pick: IModelRouterPick): ModelRouterDecisionReason {
	switch (outcome) {
		case 'carriesOn': return 'carriedOn';
		case 'lowScore': return 'noClearFit';
		case 'unsureNewWork': return 'unsureNewWork';
		case 'samePick':
			if (!pick.model) {
				return 'noRouteWon';
			}
			// The route the chat is on scored highest, which is not to say the message fits it.
			return (pick.probabilities[pick.model] ?? pick.confidence) < modelRouterSwitchPolicy.minPickProbability ? 'noClearFit' : 'sameRouteWon';
		case 'switch':
		case 'movesUp':
		case 'returns': return 'routeUnavailable';
	}
}

/**
 * The routes a chat on `current` can move up to: those whose model is in a higher price category, when
 * `current` runs on a low-cost model. A model whose price category the host does not report is neither.
 */
function costlierRoutesOf(routes: readonly IResolvedModelRoute[], current: IResolvedModelRoute): ReadonlySet<string> {
	if (modelRouterPriceRank(current.model) !== 0) {
		return new Set();
	}
	return new Set(routes.filter(route => (modelRouterPriceRank(route.model) ?? 0) > 0).map(routeKey));
}

/** The routes whose model is in a lower price category than the model of `current`. A model whose price category the host does not report is neither cheaper nor costlier. */
function cheaperRoutesOf(routes: readonly IResolvedModelRoute[], current: IResolvedModelRoute): ReadonlySet<string> {
	const rank = modelRouterPriceRank(current.model);
	if (rank === undefined) {
		return new Set();
	}
	return new Set(routes.filter(route => (modelRouterPriceRank(route.model) ?? rank) < rank).map(routeKey));
}

/** A message with only an attachment still has something a route can go by. */
function hasRequest(request: IModelRouterRouteRequest): boolean {
	return !!request.text.trim() || !!request.situation?.attachments?.length;
}

/** A decision the router asked for: the request, and the answer or the failure. */
interface IAskedDecision {
	readonly request: IModelRouterPickRequest;
	readonly pick?: IModelRouterPick;
	readonly error?: unknown;
	readonly reason: ModelRouterDecisionReason;
}

/** The asked decision for the chat to show, when the picker reported the call it made. */
function decisionsOf({ router, routerKey, request, routes, lastModel }: IRouteContext, route: IResolvedModelRoute, routed: IModelRoutedInfo | undefined, asked: IAskedDecision): Pick<IAgentTurnModelResolution, 'decisions'> {
	const call = asked.pick?.call ?? (asked.error instanceof ModelRouterPickerError ? asked.error.call : undefined);
	if (!call || !routed) {
		return {};
	}
	const carriesOn = asked.pick?.carriesOn;
	const continuesEarlierWork = !!carriesOn?.route && carriesOn.probability >= modelRouterSwitchPolicy.minCarriesOn;
	return { decisions: [describeModelRouterDecision({ router: routerKey, routerModelId: request.modelId, routerLabel: modelRouterLabel(router), request: asked.request, call, pick: asked.pick, route: routeKey(route), model: route.model.name, lastModel, when: route.route.when, routeModels: new Map(routes.map(offered => [routeKey(offered), offered.model.name])), routed, continuesEarlierWork, reason: asked.reason })] };
}

/** The largest of a model's context windows, when it offers more than one. */
function largestContextSize(model: IAgentModelInfo): number | undefined {
	const sizes = modelContextSizes(model);
	return sizes.length > 1 ? sizes[sizes.length - 1] : undefined;
}

/** The tokens a context size selects on a model. With no size the model runs on its own default, which for some models is the larger window. */
function contextSizeTokens(model: IAgentModelInfo, size: ModelRouterContextSize | undefined): number | undefined {
	return size === undefined ? modelDefaultContextSize(model) : modelContextSizeTokens(model, size);
}

/** The context size a route runs on. A chat on a long window keeps it, so a route that would run on a smaller one is moved up. */
function contextSizeOf({ keepLongContext }: IRouteContext, route: IResolvedModelRoute): ModelRouterContextSize | undefined {
	const largest = largestContextSize(route.model);
	return keepLongContext && largest !== undefined && contextSizeTokens(route.model, route.contextSize) !== largest ? 'long' : route.contextSize;
}

/**
 * How much of a context window the chat fills: the prompt and reply of the last model call its turns
 * reported, which is before this turn's message. Undefined when no turn reported one.
 */
function conversationTokensOf(turns: readonly Turn[]): number | undefined {
	for (let i = turns.length - 1; i >= 0; i--) {
		const usage = turns[i].usage;
		if (usage?.inputTokens !== undefined) {
			return usage.inputTokens + (usage.outputTokens ?? 0);
		}
	}
	return undefined;
}

/**
 * The route to move a follow-up to from `current`, on a context window its conversation fits: the route's
 * own window, else the model's long one. Undefined when neither fits. A conversation or a window whose size
 * isn't known is taken to fit, so the route is moved to as it is.
 */
function fitConversation(context: IRouteContext, current: IResolvedModelRoute, route: IResolvedModelRoute, conversationTokens: number | undefined): IResolvedModelRoute | undefined {
	const windowOf = (of: IResolvedModelRoute, size: ModelRouterContextSize | undefined) => contextSizeTokens(of.model, size) ?? of.model.maxPromptTokens ?? of.model.maxContextWindow;
	const window = windowOf(route, contextSizeOf(context, route));
	// A route on the model the chat would stay on, with as much room, changes the route's guidance and effort
	// and moves no conversation: staying would not fit the chat any better.
	const staying = windowOf(current, contextSizeOf(context, current));
	if (route.model.id === current.model.id && (window === undefined || staying === undefined || window >= staying)) {
		return route;
	}
	const fits = (tokens: number | undefined) => conversationTokens === undefined || tokens === undefined || conversationTokens <= tokens * MAX_SWITCH_CONTEXT_SHARE;
	if (fits(window)) {
		return route;
	}
	return largestContextSize(route.model) !== undefined && fits(windowOf(route, 'long')) ? { ...route, contextSize: 'long' } : undefined;
}

function decision(context: IRouteContext, route: IResolvedModelRoute, routed: Partial<IModelRoutedInfo>, notices: readonly string[], effort?: string, asked?: IAskedDecision): IAgentTurnModelResolution {
	const { router, routerKey } = context;
	const largest = largestContextSize(route.model);
	const contextSize = contextSizeOf(context, route);
	const contextTokens = contextSize ? contextSizeTokens(route.model, contextSize) : undefined;
	const longContext = largest !== undefined && contextSizeTokens(route.model, contextSize) === largest;
	const config = {
		...(effort ? { [ReasoningEffortConfigKey]: effort } : {}),
		...(contextTokens ? { [ContextSizeConfigKey]: contextTokens } : {}),
	};
	const selection: ModelSelection = Object.keys(config).length ? { id: route.model.id, config } : { id: route.model.id };
	const routedInfo: IModelRoutedInfo = {
		router: routerKey,
		// A registered router's key is not its name, so its name is the label when it has no display name.
		...(modelRouterLabel(router) !== routerKey ? { routerLabel: modelRouterLabel(router) } : {}),
		chosenModel: route.model.id,
		...(route.route.name ? { routeName: route.route.name } : {}),
		...(!route.route.name && route.reference !== route.model.id ? { routeReference: route.reference } : {}),
		...routed,
		...(effort ? { effort } : {}),
		...(contextSize && contextTokens ? { contextSize, contextTokens } : {}),
		...(longContext ? { longContext: true } : {}),
		...(router.switching === 'first-turn' ? { firstTurnOnly: true } : {}),
	};
	return { selection, routed: routedInfo, notices, ...(asked ? decisionsOf(context, route, routedInfo, asked) : {}) };
}

const PREFERENCE_CHARS = 300;

/** For the log: how the decision weighed each route, and the facts it was told besides the message. Never the message. */
function describeDecision(pick: IModelRouterPick): string {
	return ` probabilities=${JSON.stringify(pick.probabilities)} facts=${JSON.stringify(pick.facts ?? [])}`;
}

/** What a routing decision answers with, and what a chat's turns remember a pick by: the route's name, or its model when it has none. */
function routeKey(route: IResolvedModelRoute): string {
	return route.route.name ?? route.model.id;
}

/**
 * The route a chat is on. A route without a name is found by the entry of its `model` that
 * matched, before its model: a route that names a family moves to a newer model when one ships,
 * and the earlier model can by then be another route's. When the newer model is already an
 * earlier route's, the chat is on that route.
 */
function currentRouteOf(routes: readonly IResolvedModelRoute[], last: ILastSelection): IResolvedModelRoute | undefined {
	const { routeName, routeReference } = last;
	const byReference = routeName === undefined && routeReference !== undefined ? routes.find(route => !route.route.name && routeListsModel(route, routeReference)) : undefined;
	return byReference ?? routes.find(route => routeKey(route) === (routeName ?? last.model));
}

/**
 * The effort a chat keeps on its route. A named route is kept by name, so its model can be another
 * one than the effort was chosen for: its `main` was edited, or a model stopped being available.
 * The chat then gets the closest level that model has.
 */
function keptEffort(route: IResolvedModelRoute, effort: string | undefined): string | undefined {
	if (effort === undefined || route.supportedEfforts.some(level => level === effort)) {
		return effort;
	}
	return isReasoningEffortLevel(effort) ? closestEffort(route.supportedEfforts, reasoningEffortRank(effort)) : undefined;
}

function preferenceOf(route: IResolvedModelRoute): Partial<IModelRoutedInfo> {
	const line = route.route.when.trim().replace(/\s+/g, ' ');
	return { preference: line.length > PREFERENCE_CHARS ? `${line.slice(0, PREFERENCE_CHARS).trimEnd()}\u2026` : line };
}

function describeFailure(router: IModelRouter, error: unknown, model: string): string {
	return error instanceof ModelRouterPickerError && error.failure === ModelRouterPickerFailure.NoDecisionModel
		? localize('modelRouter.noDecisionModel', "The model router {0} used {1}, its first model, because your account can't use the decision model that routes chats.", modelRouterLabel(router), model)
		: localize('modelRouter.unavailable', "The model router {0} used {1}, its first model, because routing was unavailable.", modelRouterLabel(router), model);
}

/** The text of a turn's final assistant message: its last markdown part. */
function finalResponseText(turn: Turn): string {
	for (let i = turn.responseParts.length - 1; i >= 0; i--) {
		const part = turn.responseParts[i];
		if (part.kind === ResponsePartKind.Markdown) {
			return part.content;
		}
	}
	return '';
}

/** The route an earlier turn ran on, when this router picked it and still has that route. */
function routeOfTurn(turn: Turn, routerKey: string, routes: readonly IResolvedModelRoute[]): string | undefined {
	const routed = readUsageInfoMeta(turn.usage).modelRouted;
	if (routed?.router !== routerKey) {
		return undefined;
	}
	const route = currentRouteOf(routes, { model: routed.chosenModel, effort: routed.effort, ...(routed.routeName ? { routeName: routed.routeName } : {}), ...(routed.routeReference ? { routeReference: routed.routeReference } : {}) });
	return route && routeKey(route);
}

/**
 * The model and effort the chat last ran on, and the router that picked them. A pick counts as
 * that router's only while no other selection came after it: a later turn that selected another
 * router but couldn't route (one with errors, say) means the next router to run routes afresh.
 */
interface ILastSelection {
	readonly model: string;
	readonly effort: string | undefined;
	readonly router?: string;
	readonly routeName?: string;
	readonly routeReference?: string;
}

function lastSelectionOf(turns: readonly Turn[]): ILastSelection | undefined {
	const unroutedRouters = new Set<string>();
	for (let i = turns.length - 1; i >= 0; i--) {
		const routed = readUsageInfoMeta(turns[i].usage).modelRouted;
		if (routed) {
			const ownPick = [...unroutedRouters].every(name => name === routed.router);
			return { model: routed.chosenModel, effort: routed.effort, ...(ownPick ? { router: routed.router } : {}), ...(routed.routeName ? { routeName: routed.routeName } : {}), ...(routed.routeReference ? { routeReference: routed.routeReference } : {}) };
		}
		const requested = turns[i].message.model;
		const requestedRouter = unroutedRouterOf(turns[i]);
		if (requested && !requestedRouter) {
			const effort = requested.config?.[ReasoningEffortConfigKey];
			return { model: requested.id, effort: typeof effort === 'string' ? effort : undefined };
		}
		if (requestedRouter) {
			unroutedRouters.add(requestedRouter);
		}
	}
	return undefined;
}

/**
 * The router a turn asked for and got no pick from. A live turn's selection is the router itself.
 * A turn restored after a host restart has the model it ran on as its selection, so the usage
 * saved with it carries the router instead.
 */
function unroutedRouterOf(turn: Turn): string | undefined {
	return modelRouterNameFromModelId(turn.message.model?.id) ?? readUsageInfoMeta(turn.usage).modelRouterUnrouted;
}

/**
 * Whether the chat is on a long context window. It is read from the latest routed turn that ran
 * on one or was told to use the default, whichever router made that pick, looking past turns on
 * a model with only one size. A model the user picked by hand ends the search: its window is
 * their choice.
 */
function isOnLongContext(turns: readonly Turn[]): boolean {
	for (let i = turns.length - 1; i >= 0; i--) {
		const routed = readUsageInfoMeta(turns[i].usage).modelRouted;
		if (routed?.longContext) {
			return true;
		}
		if (routed?.contextSize) {
			return false;
		}
		const requested = turns[i].message.model;
		if (!routed && requested && !unroutedRouterOf(turns[i])) {
			return false;
		}
	}
	return false;
}
