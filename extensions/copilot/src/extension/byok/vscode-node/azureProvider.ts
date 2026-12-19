/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { CancellationToken, LanguageModelChatMessage, LanguageModelChatMessage2, LanguageModelResponsePart2, Progress, ProvideLanguageModelChatResponseOptions } from 'vscode';
import { AzureAuthMode, ConfigKey, ConfigTarget, IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { isEndpointEditToolName, ModelSupportedEndpoint } from '../../../platform/endpoint/common/endpointProvider';
import { IVSCodeExtensionContext } from '../../../platform/extContext/common/extensionContext';
import { ILogService } from '../../../platform/log/common/logService';
import { IFetcherService } from '../../../platform/networking/common/fetcherService';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { resolveAzureModelUrl } from '../../../util/vs/platform/agentHost/common/customEndpointUrl';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { resolveModelInfo } from '../common/byokProvider';
import { AzureOpenAIEndpoint } from '../node/azureOpenAIEndpoint';
import { OpenAICompatibleLanguageModelChatInformation } from './abstractLanguageModelChatProvider';
import { IBYOKStorageService } from './byokStorageService';
import { AbstractCustomOAIBYOKModelProvider, CustomOAIModelProviderConfig } from './customOAIProvider';

export function resolveAzureUrl(modelId: string, url: string): string {
	const resolved = resolveAzureModelUrl(modelId, url);
	if (!resolved) {
		throw new Error(`Unrecognized Azure deployment URL: ${url}`);
	}
	return resolved;
}

/**
 * Determines the `supported_endpoints` for a resolved Azure BYOK URL. When the URL targets the
 * Responses API, both Chat Completions and Responses are advertised so a Responses-shaped body
 * (`input`) is sent; otherwise `undefined` preserves the default Chat Completions behavior. This
 * keeps the Entra auth path consistent with the API-key path (issue #318114).
 */
export function azureSupportedEndpointsForUrl(url: string): ModelSupportedEndpoint[] | undefined {
	let pathname: string;
	try {
		pathname = new URL(url).pathname;
	} catch {
		// Tolerate malformed URLs by preserving the default Chat Completions behavior.
		return undefined;
	}
	// Match the final path segment so a deployment named "responses" (e.g.
	// `/openai/deployments/responses/chat/completions`) is not misclassified. Compare
	// case-insensitively to tolerate APIM vanity routes that may use different casing.
	if (pathname.replace(/\/$/, '').toLowerCase().endsWith('/responses')) {
		return [ModelSupportedEndpoint.ChatCompletions, ModelSupportedEndpoint.Responses];
	}
	return undefined;
}

export class AzureBYOKModelProvider extends AbstractCustomOAIBYOKModelProvider {

	public static readonly providerName = 'Azure';
	public static readonly providerId = this.providerName.toLowerCase();

	constructor(
		byokStorageService: IBYOKStorageService,
		@IConfigurationService configurationService: IConfigurationService,
		@ILogService logService: ILogService,
		@IFetcherService fetcherService: IFetcherService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IExperimentationService expService: IExperimentationService,
		@IVSCodeExtensionContext extensionContext: IVSCodeExtensionContext
	) {
		super(
			AzureBYOKModelProvider.providerId,
			AzureBYOKModelProvider.providerName,
			byokStorageService,
			logService,
			fetcherService,
			instantiationService,
			configurationService,
			expService,
			extensionContext
		);
		this.migrateExistingConfigs();
	}

	// TODO: Remove this after 6 months
	private async migrateExistingConfigs(): Promise<void> {
		await this.migrateConfig(ConfigKey.Deprecated.AzureModels, AzureBYOKModelProvider.providerName, AzureBYOKModelProvider.providerName);
		if (this._configurationService.inspectConfig(ConfigKey.Deprecated.AzureAuthType)?.globalValue !== undefined) {
			await this._configurationService.setConfig(ConfigKey.Deprecated.AzureAuthType, undefined, ConfigTarget.Global);
		}
	}

	protected override resolveUrl(modelId: string, url: string): string {
		return resolveAzureUrl(modelId, url);
	}

	override async provideLanguageModelChatResponse(
		model: OpenAICompatibleLanguageModelChatInformation<CustomOAIModelProviderConfig>,
		messages: Array<LanguageModelChatMessage | LanguageModelChatMessage2>,
		options: ProvideLanguageModelChatResponseOptions,
		progress: Progress<LanguageModelResponsePart2>,
		token: CancellationToken
	): Promise<void> {
		if (model.configuration?.apiKey) {
			return super.provideLanguageModelChatResponse(model, messages, options, progress, token);
		}

		const session: vscode.AuthenticationSession = await vscode.authentication.getSession(
			AzureAuthMode.MICROSOFT_AUTH_PROVIDER,
			[AzureAuthMode.COGNITIVE_SERVICES_SCOPE],
			{
				createIfNone: true,
				silent: false
			}
		);

		const url = this.resolveUrl(model.id, model.url);
		const modelConfiguration = model.configuration?.models?.find(m => m.id === model.id);
		const modelCapabilities = {
			maxInputTokens: model.maxInputTokens,
			maxOutputTokens: model.maxOutputTokens,
			contextWindow: modelConfiguration?.contextWindow,
			toolCalling: !!model.capabilities?.toolCalling || false,
			vision: !!model.capabilities?.imageInput || false,
			name: model.name,
			url,
			thinking: modelConfiguration?.thinking,
			streaming: modelConfiguration?.streaming,
			requestHeaders: modelConfiguration?.requestHeaders,
			editTools: model.capabilities?.editTools?.filter(isEndpointEditToolName),
			zeroDataRetentionEnabled: modelConfiguration?.zeroDataRetentionEnabled
		};
		const modelInfo = resolveModelInfo(model.id, this._name, undefined, modelCapabilities);
		// Mirror the API-key path (customOAIProvider.createOpenAIEndPoint): when the resolved Azure URL
		// targets the Responses API, mark the endpoint accordingly so a Responses-shaped body (`input`) is
		// sent instead of a Chat Completions body (`messages`), which Azure Responses rejects (issue #318114).
		const supportedEndpoints = azureSupportedEndpointsForUrl(url);
		if (supportedEndpoints) {
			modelInfo.supported_endpoints = supportedEndpoints;
		}

		const openAIChatEndpoint = this._instantiationService.createInstance(
			AzureOpenAIEndpoint,
			modelInfo,
			session.accessToken,  // Pass Entra ID token
			url
		);

		return this._lmWrapper.provideLanguageModelResponse(
			openAIChatEndpoint,
			messages,
			options,
			options.requestInitiator,
			progress,
			token
		);
	}
}
