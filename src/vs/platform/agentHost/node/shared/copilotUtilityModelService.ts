/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { AgentCompletionRequestError, AgentUtilityModelUnavailableError, type IAgentCompletionRequest, type IAgentUtilityModelCompletionResult } from '../../common/agent.js';
import { IAgentHostProviderService } from '../agentHostProviderService.js';
import { ICopilotApiService } from './copilotApiService.js';
import { reportUtilityModelCall, toTelemetryToken, toUtilityModelCallGitHubTelemetry, type AgentHostUtilityModelCallOutcome, type IAgentHostUtilityModelCallTelemetryContext } from './utilityModelCallTelemetry.js';

/** One chat message of a {@link ICopilotUtilityChatCompletionRequest}. */
export interface ICopilotUtilityChatMessage {
	readonly role: 'system' | 'user' | 'assistant';
	readonly content: string;
}

/**
 * A utility request: system messages with the rules, then one user message,
 * matching the Copilot Chat extension's `copilot-utility-small` prompts (see
 * `GitCommitMessagePrompt`'s `SystemMessage` + `UserMessage` pair). Callers own
 * the prompt; the service returns the assistant text.
 *
 * `temperature` and `maxTokens` apply only to BYOK models on the renderer
 * bridge: the runtime chooses the temperature of a session's requests, and
 * has no output cap for Copilot models.
 *
 * `telemetry` attributes the call in the `agentHost.utilityModelCall` event.
 */
export interface ICopilotUtilityChatCompletionRequest {
	readonly messages: readonly ICopilotUtilityChatMessage[];
	readonly temperature?: number;
	readonly maxTokens?: number;
	readonly telemetry: IAgentHostUtilityModelCallTelemetryContext;
}

/**
 * Default `temperature` of utility requests on the BYOK bridge. Matches the
 * Copilot Chat extension's default `IConversationOptions.temperature`.
 */
export const UTILITY_DEFAULT_TEMPERATURE = 0.1;

/**
 * Default `top_p` of utility requests on the BYOK bridge. Matches the Copilot
 * Chat extension's default `IConversationOptions.topP`.
 */
export const UTILITY_DEFAULT_TOP_P = 1;

/**
 * A utility request as a completion takes it: one user message after the system messages, or `undefined` for any
 * other shape. A completion can't replay an assistant message, which no utility request sends.
 */
export function toUtilityCompletionRequest(request: ICopilotUtilityChatCompletionRequest): IAgentCompletionRequest | undefined {
	const prompts = request.messages.filter(message => message.role !== 'system');
	if (prompts.length !== 1 || prompts[0].role !== 'user') {
		return undefined;
	}
	return {
		system: request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n'),
		prompt: prompts[0].content,
		...(request.maxTokens !== undefined ? { maxOutputTokens: request.maxTokens } : {}),
	};
}

export const ICopilotUtilityModelService = createDecorator<ICopilotUtilityModelService>('copilotUtilityModelService');

/**
 * Runs the host's utility requests on Copilot: each in a short-lived session
 * of the agent that runs Copilot utility models (see
 * {@link IAgent.completeWithUtilityModel}), on the first utility model the
 * account lists, which the runtime sends as background work.
 */
export interface ICopilotUtilityModelService {
	readonly _serviceBrand: undefined;

	/**
	 * Returns the assistant text for `request`, with the Copilot account of `githubToken`.
	 *
	 * @throws {@link AgentUtilityModelUnavailableError} when no agent runs Copilot utility models, or the account
	 * lists none.
	 * @throws {@link AgentCompletionRequestError} when the utility model's session or request fails.
	 */
	chatCompletion(githubToken: string, request: ICopilotUtilityChatCompletionRequest, cancellationToken?: CancellationToken): Promise<string>;
}

export class CopilotUtilityModelService implements ICopilotUtilityModelService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
		@ICopilotApiService private readonly _copilotApiService: ICopilotApiService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@ILogService private readonly _logService: ILogService,
	) { }

	async chatCompletion(githubToken: string, request: ICopilotUtilityChatCompletionRequest, cancellationToken = CancellationToken.None): Promise<string> {
		const completion = toUtilityCompletionRequest(request);
		if (!completion) {
			throw new Error('A utility request has system messages and one user message');
		}
		const agent = this._providerService.getProviders().find(candidate => candidate.completeWithUtilityModel);
		if (!agent?.completeWithUtilityModel) {
			throw new AgentUtilityModelUnavailableError('No agent runs Copilot utility models');
		}
		const startTime = Date.now();
		// Attribute the call to the account whose credential sends it, even if the signed-in account changes meanwhile.
		const gitHubTelemetry = this._copilotApiService.resolveRestrictedTelemetryContext(githubToken).then(toUtilityModelCallGitHubTelemetry, error => {
			this._logService.trace(`[CopilotUtilityModelService] Copilot account unavailable for utility telemetry: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		});
		const report = (outcome: AgentHostUtilityModelCallOutcome, result?: IAgentUtilityModelCompletionResult, error?: AgentCompletionRequestError) => {
			const usage = result?.usage;
			void gitHubTelemetry.then(account => reportUtilityModelCall(this._telemetryService, {
				context: request.telemetry,
				outcome,
				isBYOK: false,
				gitHubTelemetry: account,
				model: result?.model ?? error?.model,
				modelInvoked: result?.modelInvoked,
				finishReason: result?.finishReason,
				gitHubRequestId: toTelemetryToken(result?.gitHubRequestId ?? error?.gitHubRequestId),
				copilotServiceRequestId: toTelemetryToken(result?.serviceRequestId ?? error?.serviceRequestId),
				httpStatus: error?.statusCode,
				promptTokenCount: usage?.inputTokens,
				promptCacheTokenCount: usage?.cacheReadTokens,
				completionTokens: usage?.outputTokens,
				tokenCount: usage?.inputTokens !== undefined && usage.outputTokens !== undefined ? usage.inputTokens + usage.outputTokens : undefined,
				reasoningTokens: usage?.reasoningTokens,
				timeToComplete: Date.now() - startTime,
			}));
		};
		let result: IAgentUtilityModelCompletionResult;
		try {
			result = await agent.completeWithUtilityModel(completion, githubToken, cancellationToken);
		} catch (error) {
			// A call that fails before it reaches a utility model isn't reported, as when the host called the Copilot API itself.
			if (cancellationToken.isCancellationRequested || isCancellationError(error)) {
				report('cancelled', undefined, error instanceof AgentCompletionRequestError ? error : undefined);
			} else if (error instanceof AgentCompletionRequestError) {
				report('error', undefined, error);
			}
			throw error;
		}
		report(result.text ? 'success' : 'error', result);
		if (!result.text) {
			throw new AgentCompletionRequestError(`The utility model ${result.model} returned no text`, result.model, undefined, result.serviceRequestId, result.gitHubRequestId);
		}
		return result.text;
	}
}
