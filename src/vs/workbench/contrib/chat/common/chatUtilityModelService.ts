/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, Limiter, raceCancellation } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Iterable } from '../../../../base/common/iterator.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { AgentHostModelResponseError, findAgentHostUtilityModel, getModelResponseText, toUtilityModelResponseParams, type IAgentHostUtilityModel } from './agentHostUtilityModelResponses.js';
import { BYOKUtilityModelDefault, ChatConfiguration } from './constants.js';
import { COPILOT_VENDOR_ID, IChatMessage, ILanguageModelChatRequestOptions, ILanguageModelChatResponse, ILanguageModelsService } from './languageModels.js';

export const IChatUtilityModelService = createDecorator<IChatUtilityModelService>('chatUtilityModelService');

/** The core feature making a utility model request, used to attribute it in logs and telemetry. */
export type ChatUtilityModelPurpose = 'thinkingTitle' | 'goalSummary' | 'toolRiskAssessment' | 'editExplanation' | 'dictationCleanup' | 'issueTitle';

/** The model a utility request runs on: a model identifier from {@link ILanguageModelsService.selectLanguageModels}, or a model of the connected agent host. */
export type ChatUtilityModel = string | IAgentHostUtilityModel;

export interface IChatUtilityModelRequest {
	readonly purpose: ChatUtilityModelPurpose;
	/** From {@link IChatUtilityModelService.selectSmallModel}, or a model identifier from {@link ILanguageModelsService.selectLanguageModels}. */
	readonly model: ChatUtilityModel;
	readonly messages: IChatMessage[];
	readonly options?: ILanguageModelChatRequestOptions;
	/** Queued behind a concurrency limit; started work finishes for caching unless it is relevance-limited. */
	readonly background?: boolean;
	/** Requests with the same key share one pending request. */
	readonly key?: string;
	/** Rechecked before sending queued work. Relevance-limited requests are cancelled when no callers remain. */
	readonly isRelevant?: () => boolean;
}

/** Sends core utility model requests with shared concurrency, de-duplication, rate-limit backoff, and per-feature logging. */
export interface IChatUtilityModelService {
	readonly _serviceBrand: undefined;

	/**
	 * The model for small, fast utility requests, or `undefined` when none is available. That's the model the
	 * connected agent host recommends for utility requests, unless the user chose a model of their own with
	 * `chat.utilitySmallModel` or `chat.byokUtilityModelDefault`. Otherwise it's Copilot's `copilot-utility-small`,
	 * which applies those settings.
	 */
	selectSmallModel(): Promise<ChatUtilityModel | undefined>;

	/** Resolves to the response text, or `undefined` if cancelled or timed out. Rejects on failure, including while rate limited. */
	sendRequest(request: IChatUtilityModelRequest, token: CancellationToken): Promise<string | undefined>;
}

/** Copilot's language model for small, fast utility requests, which applies the user's utility model settings. */
export const COPILOT_SMALL_UTILITY_MODEL_ID = 'copilot-utility-small';
const SMALL_UTILITY_MODEL_SELECTOR = { vendor: COPILOT_VENDOR_ID, id: COPILOT_SMALL_UTILITY_MODEL_ID };
const MAX_CONCURRENT_BACKGROUND_REQUESTS = 3;
const BACKGROUND_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000;
const MAX_RATE_LIMIT_BACKOFF_MS = 15 * 60_000;

interface IPendingRequest {
	readonly request: IChatUtilityModelRequest;
	readonly result: DeferredPromise<string | undefined>;
	readonly cancellation: CancellationTokenSource;
	readonly callerListeners: DisposableStore;
	readonly callers: Set<IChatUtilityModelRequest>;
	cancelWhenUnused: boolean;
	started: boolean;
}

export class ChatUtilityModelService extends Disposable implements IChatUtilityModelService {
	declare readonly _serviceBrand: undefined;

	private readonly _backgroundLimiter = this._register(new Limiter<void>(MAX_CONCURRENT_BACKGROUND_REQUESTS));
	private readonly _pending = new Set<IPendingRequest>();
	private readonly _rateLimitedUntil = new Map<string, number>();

	constructor(
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
	) {
		super();
	}

	async selectSmallModel(): Promise<ChatUtilityModel | undefined> {
		const agentHostModel = this._getAgentHostSmallModel();
		if (agentHostModel) {
			return agentHostModel;
		}
		const [model] = await this._languageModelsService.selectLanguageModels(SMALL_UTILITY_MODEL_SELECTOR);
		return model;
	}

	/**
	 * The connected agent host's recommended utility model, when utility requests may run on it. A model of the user's
	 * own, from `chat.utilitySmallModel` or, for a chat on a BYOK model, `chat.byokUtilityModelDefault`, never moves to
	 * the host: the window can't tell which main agent model Copilot's `copilot-utility-small` resolves against, so it
	 * leaves those settings to it.
	 */
	private _getAgentHostSmallModel(): IAgentHostUtilityModel | undefined {
		// While the host restarts or reconnects, its last catalog is still there, but a model response would fail.
		if (!this._agentHostService.createModelResponse || this._agentHostService.connectionAvailable?.get() === false
			|| this._configurationService.getValue<string>(ChatConfiguration.UtilitySmallModel)
			|| (this._configurationService.getValue<string>(ChatConfiguration.BYOKUtilityModelDefault) ?? BYOKUtilityModelDefault.Copilot) !== BYOKUtilityModelDefault.Copilot) {
			return undefined;
		}
		const rootState = this._agentHostService.rootState.value;
		return rootState instanceof Error ? undefined : findAgentHostUtilityModel(rootState);
	}

	sendRequest(request: IChatUtilityModelRequest, token: CancellationToken): Promise<string | undefined> {
		if (this._store.isDisposed || token.isCancellationRequested) {
			return Promise.resolve(undefined);
		}
		const existing = request.key !== undefined ? Iterable.find(this._pending, p => p.request.key === request.key) : undefined;
		const pending = existing ?? this._create(request);
		const caller = { ...request };
		pending.callers.add(caller);
		pending.cancelWhenUnused ||= !!request.isRelevant;
		pending.callerListeners.add(token.onCancellationRequested(() => this._onCallerCancelled(pending, caller)));
		if (!existing) {
			this._start(pending);
		}
		return pending.request.background ? pending.result.p : raceCancellation(pending.result.p, token);
	}

	private _create(request: IChatUtilityModelRequest): IPendingRequest {
		const pending: IPendingRequest = { request, result: new DeferredPromise(), cancellation: new CancellationTokenSource(), callerListeners: new DisposableStore(), callers: new Set(), cancelWhenUnused: false, started: false };
		this._pending.add(pending);
		return pending;
	}

	private _start(pending: IPendingRequest): void {
		const run = () => this._run(pending).then(text => this._settle(pending, text), error => this._settle(pending, undefined, error));
		if (pending.request.background) {
			this._backgroundLimiter.queue(run);
		} else {
			run();
		}
	}

	private _onCallerCancelled(pending: IPendingRequest, caller: IChatUtilityModelRequest): void {
		pending.callers.delete(caller);
		if (pending.callers.size > 0) {
			return;
		}
		if (!pending.started) {
			this._log(pending.request, 'dropped');
			this._settle(pending, undefined);
		} else if (!pending.request.background || pending.cancelWhenUnused) {
			pending.cancellation.cancel();
		}
	}

	private async _run(pending: IPendingRequest): Promise<string | undefined> {
		if (pending.result.isSettled) {
			return undefined;
		}
		if (![...pending.callers].some(caller => !caller.isRelevant || caller.isRelevant())) {
			this._log(pending.request, 'dropped');
			return undefined;
		}
		pending.started = true;
		const { request } = pending;
		const model = getModelKey(request.model);
		const rateLimitedFor = (this._rateLimitedUntil.get(model) ?? 0) - Date.now();
		if (rateLimitedFor > 0) {
			this._log(request, 'skipped', ` retryAfterMs=${rateLimitedFor}`);
			throw new Error(`Requests to ${model} are rate limited for another ${rateLimitedFor}ms`);
		}

		const token = pending.cancellation.token;
		const timeout = request.background ? setTimeout(() => pending.cancellation.cancel(), BACKGROUND_REQUEST_TIMEOUT_MS) : undefined;
		const sentAt = Date.now();
		try {
			let text: string | undefined;
			if (typeof request.model === 'string') {
				const options = { ...request.options, modelOptions: { ...request.options?.modelOptions, _requestPurpose: request.purpose } };
				const response = await raceCancellation(this._languageModelsService.sendChatRequest(request.model, undefined, request.messages, options, token), token);
				text = response && await raceCancellation(collectText(response), token);
			} else {
				text = await raceCancellation(this._sendToAgentHost(request, request.model, token), token);
			}
			this._log(request, text === undefined ? 'cancelled' : 'success', ` elapsedMs=${Date.now() - sentAt}`);
			return text;
		} catch (error) {
			if (isRateLimitError(error)) {
				const until = Date.now() + Math.min(error.retryAfter ?? DEFAULT_RATE_LIMIT_BACKOFF_MS, MAX_RATE_LIMIT_BACKOFF_MS);
				this._rateLimitedUntil.set(model, Math.max(until, this._rateLimitedUntil.get(model) ?? 0));
			}
			this._log(request, isRateLimitError(error) ? 'rateLimited' : 'error', ` elapsedMs=${Date.now() - sentAt}`, error);
			throw error;
		} finally {
			clearTimeout(timeout);
		}
	}

	/** Sends `request` to `model` on the connected agent host as a model response. */
	private async _sendToAgentHost(request: IChatUtilityModelRequest, model: IAgentHostUtilityModel, token: CancellationToken): Promise<string | undefined> {
		const params = toUtilityModelResponseParams(request.purpose, model, request.messages);
		if (!params) {
			throw new Error('A utility request to the agent host takes text messages that end with a user message');
		}
		if (!this._agentHostService.createModelResponse) {
			throw new Error('The agent host connection can\'t run model responses');
		}
		try {
			return getModelResponseText(await this._agentHostService.createModelResponse(params, token));
		} catch (error) {
			if (isCancellationError(error)) {
				return undefined;
			}
			throw error;
		}
	}

	private _settle(pending: IPendingRequest, text: string | undefined, error?: unknown): void {
		if (pending.result.isSettled) {
			return;
		}
		this._pending.delete(pending);
		pending.callerListeners.dispose();
		pending.callers.clear();
		pending.cancellation.dispose();
		if (error) {
			pending.result.error(error);
		} else {
			pending.result.complete(text);
		}
	}

	override dispose(): void {
		for (const pending of [...this._pending]) {
			pending.cancellation.cancel();
			this._settle(pending, undefined);
		}
		super.dispose();
	}

	private _log(request: IChatUtilityModelRequest, outcome: string, details = '', error?: unknown): void {
		const message = `[ChatUtilityModel] purpose=${request.purpose} background=${!!request.background} model=${getModelKey(request.model)} outcome=${outcome}${details}`;
		if (outcome === 'dropped' || outcome === 'skipped' || outcome === 'cancelled') {
			this._logService.debug(message);
		} else if (error) {
			this._logService.info(message, error);
		} else {
			this._logService.info(message);
		}
	}
}

/** Identifies a utility request's model in rate limits and logs. */
function getModelKey(model: ChatUtilityModel): string {
	return typeof model === 'string' ? model : `agentHost:${model.provider}/${model.id}`;
}

/** Matches `vscode.LanguageModelError.RateLimited` after it crosses from the extension host, or a rate-limited model response. */
function isRateLimitError(error: unknown): error is Error & { retryAfter?: number } {
	return (error instanceof Error && error.name === 'LanguageModelError' && (error as { code?: unknown }).code === 'RateLimited')
		|| (error instanceof AgentHostModelResponseError && error.errorType === 'rateLimited');
}

async function collectText(response: ILanguageModelChatResponse): Promise<string> {
	let text = '';
	for await (const part of response.stream) {
		for (const item of Array.isArray(part) ? part : [part]) {
			if (item.type === 'text') {
				text += item.value;
			}
		}
	}
	await response.result;
	return text;
}
