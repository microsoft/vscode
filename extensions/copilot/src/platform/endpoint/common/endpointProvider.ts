/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { RequestMetadata } from '@vscode/copilot-api';
import type { LanguageModelChat } from 'vscode';
import { createServiceIdentifier } from '../../../util/common/services';
import { TokenizerType } from '../../../util/common/tokenizer';
import { Event } from '../../../util/vs/base/common/event';
import type { ChatRequest } from '../../../vscodeTypes';
import { IChatEndpoint, IEmbeddingsEndpoint } from '../../networking/common/networking';

export type CustomModel = {
	key_name: string;
	owner_name: string;
};

export type EndpointEditToolName = 'find-replace' | 'multi-find-replace' | 'apply-patch' | 'code-rewrite';

export interface IChatModelRequestOptions {
	temperature?: number | null;
	top_p?: number | null;
	min_p?: number | null;
	top_k?: number | null;
	presence_penalty?: number | null;
	repetition_penalty?: number | null;
}

const allEndpointEditToolNames: ReadonlySet<EndpointEditToolName> = new Set([
	'find-replace',
	'multi-find-replace',
	'apply-patch',
	'code-rewrite'
]);

export function isEndpointEditToolName(toolName: string): toolName is EndpointEditToolName {
	return allEndpointEditToolNames.has(toolName as EndpointEditToolName);
}

export type IChatModelCapabilities = {
	type: 'chat';
	family: string;
	tokenizer: TokenizerType;
	limits?: {
		max_prompt_tokens?: number;
		max_output_tokens?: number;
		max_context_window_tokens?: number;
		vision?: {
			max_prompt_images?: number;
		};
	};
	supports: {
		parallel_tool_calls?: boolean;
		tool_calls?: boolean;
		// Whether or not the model supports streaming, if not explicitly true we will try to parse the response as not streamed
		streaming: boolean | undefined;
		vision?: boolean;
		prediction?: boolean;
		thinking?: boolean;
		adaptive_thinking?: boolean;
		max_thinking_budget?: number;
		min_thinking_budget?: number;
		reasoning_effort?: string[];
		tool_search?: boolean;
		context_editing?: boolean;
	};
};

export type IEmbeddingModelCapabilities = {
	type: 'embeddings';
	family: string;
	tokenizer: TokenizerType;
	limits?: { max_inputs?: number };
};

type ICompletionModelCapabilities = {
	type: 'completion';
	family: string;
	tokenizer: TokenizerType;
};

export enum ModelSupportedEndpoint {
	ChatCompletions = '/chat/completions',
	Responses = '/responses',
	WebSocketResponses = 'ws:/responses',
	Messages = '/v1/messages'
}

export interface IModelTokenPriceTier {
	input_price: number;
	output_price: number;
	cache_read_price?: number;
	/** Earlier spelling of {@link cache_read_price}. */
	cache_price?: number;
	cache_write_price?: number;
	/**
	 * The maximum context window size (in tokens) for this pricing tier.
	 * Present on the `default` tier only when a `long_context` tier also
	 * exists; always present on the `long_context` tier itself.
	 */
	max_prompt_tokens?: number;
	/** Earlier spelling of {@link max_prompt_tokens}. */
	context_max?: number;
}

export interface IModelTokenPrices {
	batch_size: number;
	default: IModelTokenPriceTier;
	long_context?: IModelTokenPriceTier;
}

export interface IModelPromo {
	id: string;
	discount_percent: number;
	/** ISO 8601 end date; absent for open-ended promotions. */
	ends_at?: string;
	message: string;
	show_banner?: boolean;
}

export interface IModelBilling {
	is_premium?: boolean;
	multiplier?: number;
	restricted_to?: string[];
	token_prices?: IModelTokenPrices;
	promo?: IModelPromo;
	/**
	 * Discount applied when this model is reached through Auto, as a fraction
	 * (e.g. `0.1` for 10% off). Only set on models Auto can route to.
	 */
	auto_discount?: number;
}

export interface IModelAPIResponse {
	id: string;
	vendor: string;
	name: string;
	model_picker_enabled: boolean;
	preview?: boolean;
	is_chat_default: boolean;
	is_chat_fallback: boolean;
	version: string;
	warning_messages?: { code: string; message: string }[];
	info_messages?: { code: string; message: string }[];
	warning_text?: Record<string, string>;
	billing?: IModelBilling;
	model_picker_price_category?: string;
	model_picker_category?: string;
	capabilities: IChatModelCapabilities | ICompletionModelCapabilities | IEmbeddingModelCapabilities;
	supported_endpoints?: ModelSupportedEndpoint[];
	custom_model?: CustomModel;
}

export type IChatModelInformation = IModelAPIResponse & {
	capabilities: IChatModelCapabilities;
	urlOrRequestMetadata?: string | RequestMetadata;
	requestHeaders?: Readonly<Record<string, string>>;
	modelOptions?: Readonly<IChatModelRequestOptions>;
	zeroDataRetentionEnabled?: boolean;
	/**
	 * BYOK Custom Endpoint setting declaring whether the Responses API server retains prior
	 * responses, so requests may chain via `previous_response_id` and send only post-marker
	 * history. Unset is treated as `true`; set `false` for stateless servers.
	 */
	statefulResponses?: boolean;
	/**
	 * BYOK-only override that forces the body shape used when forwarding the reasoning effort to the model.
	 * Honored by `OpenAIEndpoint`. Unset — the body shape follows the API path (Responses API → nested `reasoning.effort`,
	 * Anthropic Messages API → `output_config.effort`, Chat Completions → top-level `reasoning_effort`).
	 */
	reasoningEffortFormat?: 'chat-completions' | 'responses' | 'messages';
};

export function isChatModelInformation(model: IModelAPIResponse): model is IChatModelInformation {
	return model.capabilities.type === 'chat';
}

export function isEmbeddingModelInformation(model: IModelAPIResponse): model is IEmbeddingModelInformation {
	return model.capabilities.type === 'embeddings';
}

export type IEmbeddingModelInformation = IModelAPIResponse & { capabilities: IEmbeddingModelCapabilities };

export type ICompletionModelInformation = IModelAPIResponse & {
	capabilities: ICompletionModelCapabilities;
};

export function isCompletionModelInformation(model: IModelAPIResponse): model is ICompletionModelInformation {
	return model.capabilities.type === 'completion';
}

export type ChatEndpointFamily = 'copilot-utility' | 'copilot-utility-small' | 'copilot-dictation-cleanup-nano' | 'copilot-dictation-cleanup-luna';

/**
 * A model family accepted by {@link IEndpointProvider.getChatEndpoint}: either
 * an internal model alias ({@link ChatEndpointFamily}) or any CAPI model family
 * id (e.g. `gemini-3-flash`, `gpt-5-mini`). The internal literals are kept for
 * editor autocomplete while still allowing arbitrary CAPI family strings.
 */
export type ChatModelFamily = ChatEndpointFamily | (string & {});

export type EmbeddingsEndpointFamily = 'text3small' | 'metis';

export interface IEndpointProvider {
	readonly _serviceBrand: undefined;

	/**
	 * Fires whenever model metadata is refreshed from the server.
	 * Does not always indicate there is a change, just that the data is fresh.
	 */
	readonly onDidModelsRefresh: Event<void>;

	/**
	 * Gets all the completion models known by the endpoint provider.
	 */
	getAllCompletionModels(forceRefresh?: boolean): Promise<ICompletionModelInformation[]>;

	/**
	 * Gets all the chat endpoints known by the endpoint provider. Mainly used by language model access
	 */
	getAllChatEndpoints(): Promise<IChatEndpoint[]>;

	/**
	 * Given a chat request returns the appropriate chat endpoint to serve that request
	 * @param requestOrFamily The chat request to get the endpoint for, the model family you want the
	 * endpoint for (an internal utility alias or any CAPI model family id), or the LanguageModelChat.
	 */
	getChatEndpoint(requestOrFamily: LanguageModelChat | ChatRequest | ChatModelFamily): Promise<IChatEndpoint>;

	/**
	 * Get the CAPI embedding endpoint information
	 */
	getEmbeddingsEndpoint(family?: EmbeddingsEndpointFamily): Promise<IEmbeddingsEndpoint>;
}

export const IEndpointProvider = createServiceIdentifier<IEndpointProvider>('IEndpointProvider');
