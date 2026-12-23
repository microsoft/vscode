/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, MAX_TIMEOUT_DELAY, RunOnceScheduler } from '../../../../../../base/common/async.js';
import { decodeBase64 } from '../../../../../../base/common/buffer.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { Event } from '../../../../../../base/common/event.js';
import { hash, StringSHA1 } from '../../../../../../base/common/hash.js';
import { Disposable, DisposableMap, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { CounterSet } from '../../../../../../base/common/map.js';
import { equals } from '../../../../../../base/common/objects.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { AgentHostByokDirectEndpointsSettingId, AgentHostByokModelsEnabledSettingId, type IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { CUSTOM_ENDPOINT_BYOK_VENDOR, findCustomEndpointModelSettings, resolveCustomEndpointRuntimeEndpoint, type CustomEndpointBridgeReason, type CustomEndpointRuntimeEndpointResolution, type ICustomEndpointModelSettings } from '../../../../../../platform/agentHost/common/byokCustomEndpoint.js';
import { resolveModelTokenLimits } from '../../../../../../platform/agentHost/common/byokModelTokenLimits.js';
import { ANTHROPIC_BYOK_ENDPOINT, GEMINI_BYOK_ENDPOINT, getGeminiByokModelId, getOllamaByokEndpoint, getOpenAIByokEndpoint, OPENROUTER_ANTHROPIC_BYOK_ENDPOINT, OPENROUTER_BYOK_ENDPOINT, resolveAzureRuntimeEndpoint, resolveCustomOAIRuntimeEndpoint, XAI_BYOK_ENDPOINT } from '../../../../../../platform/agentHost/common/byokVendorEndpoints.js';
import { BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, MAX_BYOK_ENDPOINTS_MODELS, getByokEndpointsCredentialResource, getByokEndpointsDefinitionKey, getByokModelSourceId, parseByokModelSourceId, readByokEndpointsDefinition, type IByokEndpoint, type IByokEndpointModel, type IByokEndpointsDefinition } from '../../../../../../platform/agentHost/common/byokModelSource.js';
import { resolveAzureModelUrl } from '../../../../../../platform/agentHost/common/customEndpointUrl.js';
import { resolveDefaultReasoningEffort } from '../../../../../../platform/agentHost/common/reasoningEffort.js';
import { ModelSourceAuthRequiredReason, ModelSourceRetentionPolicy, ModelSourceStatus, type ModelSource } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { AuthenticateTargetKind } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { Severity } from '../../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { logSettingExperimentTrigger } from '../../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IAuthenticationAccessService } from '../../../../../services/authentication/browser/authenticationAccessService.js';
import { IAuthenticationExtensionsService, IAuthenticationService, type AuthenticationSession, type AuthenticationSessionAccount } from '../../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { getLanguageModelSecretStorageKey, getModelContextWindowTotal, ILanguageModelsService, type ILanguageModelChatMetadata } from '../../../common/languageModels.js';
import { ILanguageModelsConfigurationService, type ILanguageModelsProviderGroup } from '../../../common/languageModelsConfiguration.js';
import { getModelGatewayGroup, type IModelGateway, isPublicHttpsUrl, MODEL_GATEWAY_VENDOR, ModelGatewaysSettingId, readModelGateways } from '../../../common/modelGateway.js';
import { acceptsModelSourceFormat, ConnectionModelSourceRegistrar, type IConnectionModelSourceUpdate, type IDesiredModelSource, type IModelSourceFormat } from './agentHostConnectionModelSourceRegistrar.js';
import { IAgentHostModelSourceStatusService, type ByokModelUnavailableReason } from './agentHostModelSourceStatusService.js';

function setEquals(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	return a.size === b.size && [...a].every(value => b.has(value));
}

// #region Model sources

/** A BYOK provider group this window registers with agent hosts as a model source. */
export interface IByokModelSource {
	readonly vendor: string;
	readonly group: string;
	readonly definition: IByokEndpointsDefinition;
	/** Identifies {@link definition}, to compare it with a host's copy. */
	readonly definitionKey: string;
	/**
	 * Names the group's stored key, or the Microsoft account it signs in with, without revealing the credential, and
	 * changes when the user replaces either. Sent as the `accountId` of `authenticate`, so the host's `accountId` says
	 * whether it holds the group's current credential.
	 */
	readonly accountId: string | undefined;
	/** For a group without a key that signs in instead: the Microsoft account whose token is its credential. */
	readonly microsoftAccount?: AuthenticationSessionAccount;
	readonly gateway?: IModelGatewaySession;
	/** The language model identifiers of {@link definition}'s models, by model id. */
	readonly modelIdentifiers: ReadonlyMap<string, string>;
}

interface IModelGatewaySession {
	readonly config: IModelGateway;
	readonly account: AuthenticationSessionAccount;
	sessionId: string | undefined;
	acceptedId?: string;
	lastTokenDigest?: string;
}

/** Several approved hosts can use the same authentication session. */
function gatewaySessionKey({ config, account, sessionId }: IModelGatewaySession): string {
	return JSON.stringify([config.providerId, account.id, sessionId]);
}

function canSendCredentials(connection: IAgentConnection): boolean {
	const kind = connection.clientConnectionKind;
	if (kind === AgentHostClientConnectionKind.MissionControl || kind === AgentHostClientConnectionKind.WebPubSub) {
		return connection.canSendModelSourceCredentials?.() === true;
	}
	return kind !== AgentHostClientConnectionKind.Unknown;
}

/**
 * Whether the user's windows may register BYOK provider groups with agent hosts: the policy and the
 * application-scoped setting, which every window shares. When they don't, no window wants any registration.
 */
function areByokModelSourcesAllowed(configurationService: IConfigurationService, chatEntitlementService: IChatEntitlementService): boolean {
	return chatEntitlementService.clientByokEnabled && configurationService.getValue<boolean>(AgentHostByokDirectEndpointsSettingId) === true;
}

/** Whether this window registers its BYOK provider groups with agent hosts. Other windows may differ, by their workspace settings. */
function areByokModelSourcesEnabled(configurationService: IConfigurationService, chatEntitlementService: IChatEntitlementService): boolean {
	return areByokModelSourcesAllowed(configurationService, chatEntitlementService) && couldEnableByokModelSources(configurationService, chatEntitlementService);
}

/** Whether this window would register its BYOK provider groups if {@link AgentHostByokDirectEndpointsSettingId} were on. */
function couldEnableByokModelSources(configurationService: IConfigurationService, chatEntitlementService: IChatEntitlementService): boolean {
	return chatEntitlementService.clientByokEnabled
		&& !chatEntitlementService.sentiment.hidden
		&& configurationService.getValue<boolean>(AgentHostByokModelsEnabledSettingId) !== false;
}

/**
 * Stands in for the Microsoft account when working out the groups this window could register in any arm of the
 * setting's experiment, so a group that signs in counts whether or not an account is signed in.
 */
const ANY_MICROSOFT_ACCOUNT: AuthenticationSessionAccount = { id: '', label: '' };

/** The sources a remote agent host gets, without the models it must not get (see {@link isSentToRemoteHosts}). */
function getRemoteSources(sources: readonly IByokModelSource[]): IByokModelSource[] {
	return sources.flatMap(source => {
		const models = source.definition.models.filter(model => isSentToRemoteHosts(source, model));
		if (!models.length) {
			return [];
		}
		const definition = { ...source.definition, models };
		return [{ ...source, definition, definitionKey: getByokEndpointsDefinitionKey(definition) }];
	});
}

/**
 * Whether a remote agent host gets `model` of `source`. The host calls the endpoint from its own machine, so a
 * loopback or private address names a server there. A group that signs in with a Microsoft account gets only its
 * models at public https endpoints: the account's token is good for every Azure resource the user can use, so it must
 * not reach a server on the host's machine or network, or travel over plain http.
 */
function isSentToRemoteHosts(source: IByokModelSource, model: IByokEndpointModel): boolean {
	return !source.microsoftAccount || isPublicHttpsUrl(model.endpoint.baseUrl);
}

/** Maps one vendor's provider groups to model sources. */
interface IByokVendorModelSources {
	readonly vendor: string;
	/** Whether the vendor's requests need the group's key; a group without one keeps using the bridge. */
	readonly requiresKey: boolean;
	/** Whether a group without a key signs in with the user's Microsoft account instead. */
	readonly signsInWithoutKey?: boolean;
	/**
	 * For a vendor whose provider in the extension lists a group's models from its `models` setting, without asking an
	 * endpoint: whether the provider lists a model with this id and `url`. When it can't list one, it lists none of the
	 * group's models. The groups of such a vendor are read from the configuration (see {@link getConfiguredModels}), so
	 * their sources don't wait for the provider to start.
	 */
	listsConfiguredModel?(id: string, url: string): boolean;
	/**
	 * The endpoint the runtime calls a model at to send the same requests as the
	 * vendor's provider in the extension, with the capabilities to advertise, or
	 * why it can't and the model keeps using the bridge. `signsIn` says whether
	 * the group's credential is a Microsoft account's token.
	 */
	resolve(group: ILanguageModelsProviderGroup, metadata: IByokModelMetadata, signsIn: boolean): IByokVendorModelResolution;
}

/** What a model source entry is made from of the metadata a vendor's provider lists a model with. */
type IByokModelMetadata = Pick<ILanguageModelChatMetadata, 'id' | 'name' | 'maxInputTokens' | 'maxOutputTokens' | 'maxContextWindowTokens' | 'configurationSchema' | 'capabilities'>;

/** A model a vendor's provider lists in a group: its language model identifier, `<vendor>/<group>/<id>`, and its metadata. */
interface IByokListedModel {
	readonly identifier: string;
	readonly metadata: IByokModelMetadata;
}

type IByokVendorModelResolution =
	| { readonly endpoint: IByokEndpoint; readonly modelId?: string; readonly toolCalling?: unknown; readonly vision?: unknown; readonly adaptiveThinking?: true; readonly bridgeReason?: undefined }
	| { readonly endpoint?: undefined; readonly bridgeReason: CustomEndpointBridgeReason | 'notConfigured' };

/**
 * How the runtime calls a BYOK model: `direct`ly at its endpoint, or why the model keeps using the bridge. Only
 * these names are reported, with the vendor, never anything the user typed.
 */
type ByokModelRoute =
	/** A host that takes the window's sources gets the model, and hasn't declined its group. */
	| 'direct'
	| Exclude<ByokModelUnavailableReason, 'otherProvider'>;

/** The {@link ByokModelRoute} of each of a window's BYOK models, by its language model identifier. */
class ByokModelRoutes {

	private readonly _models = new Map<string, { readonly vendor: string; readonly route: ByokModelRoute }>();

	constructor(from?: ByokModelRoutes) {
		for (const [identifier, model] of from?._models ?? []) {
			this._models.set(identifier, model);
		}
	}

	add(vendor: string, route: ByokModelRoute, identifiers: Iterable<string>): void {
		for (const identifier of identifiers) {
			this._models.set(identifier, { vendor, route });
		}
	}

	/** Each model's vendor and route, by its language model identifier. */
	get models(): ReadonlyMap<string, { readonly vendor: string; readonly route: ByokModelRoute }> {
		return this._models;
	}

	/** Each vendor and route with its number of models, in a stable order. */
	entries(): { readonly vendor: string; readonly route: ByokModelRoute; readonly modelCount: number }[] {
		const counts = new Map<string, Map<ByokModelRoute, number>>();
		for (const { vendor, route } of this._models.values()) {
			let routes = counts.get(vendor);
			if (!routes) {
				routes = new Map();
				counts.set(vendor, routes);
			}
			routes.set(route, (routes.get(route) ?? 0) + 1);
		}
		const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
		return [...counts].sort(([a], [b]) => compare(a, b)).flatMap(([vendor, routes]) =>
			[...routes].sort(([a], [b]) => compare(a, b)).map(([route, modelCount]) => ({ vendor, route, modelCount })));
	}
}

/** Resolves a model configured in the group's `models`, by the URL rules of the vendor's provider. */
function resolveConfiguredModel(group: ILanguageModelsProviderGroup, metadata: IByokModelMetadata, resolveEndpoint: (settings: ICustomEndpointModelSettings) => CustomEndpointRuntimeEndpointResolution): IByokVendorModelResolution {
	const settings = findCustomEndpointModelSettings(group, metadata.id);
	if (!settings) {
		return { bridgeReason: 'notConfigured' };
	}
	const resolution = resolveEndpoint(settings);
	return resolution.endpoint ? { ...resolution, toolCalling: settings.toolCalling, vision: settings.vision } : resolution;
}

/** Resolves a model the vendor's provider lists itself, at the vendor's fixed endpoint. */
function resolveListedModel(endpoint: IByokEndpoint, metadata: IByokModelMetadata, modelId?: string): IByokVendorModelResolution {
	return { endpoint, ...(modelId !== undefined ? { modelId } : {}), toolCalling: metadata.capabilities?.toolCalling, vision: metadata.capabilities?.vision };
}

/** The reasoning efforts a model offers, from its configuration schema. */
function getReasoningEfforts(metadata: IByokModelMetadata): string[] | undefined {
	return metadata.configurationSchema?.properties?.reasoningEffort?.enum?.filter((value): value is string => typeof value === 'string');
}

/**
 * The vendors whose provider groups are registered as model sources, and the
 * API format the runtime calls their models in. The runtime applies its own
 * request settings, such as thinking budgets and output caps.
 */
const byokVendorModelSources: readonly IByokVendorModelSources[] = [
	{ vendor: CUSTOM_ENDPOINT_BYOK_VENDOR, requiresKey: false, listsConfiguredModel: () => true, resolve: (group, metadata) => resolveConfiguredModel(group, metadata, resolveCustomEndpointRuntimeEndpoint) },
	{ vendor: 'customoai', requiresKey: false, listsConfiguredModel: () => true, resolve: (group, metadata) => resolveConfiguredModel(group, metadata, resolveCustomOAIRuntimeEndpoint) },
	{
		vendor: 'azure', requiresKey: true, signsInWithoutKey: true,
		// The provider fails to list a group with a model whose URL it can't resolve.
		listsConfiguredModel: (id, url) => resolveAzureModelUrl(id, url) !== undefined,
		resolve: (group, metadata, signsIn) => resolveConfiguredModel(group, metadata, settings => resolveAzureRuntimeEndpoint(metadata.id, settings, signsIn)),
	},
	{ vendor: 'openai', requiresKey: true, resolve: (_group, metadata) => resolveListedModel(getOpenAIByokEndpoint(!!getReasoningEfforts(metadata)?.length), metadata) },
	{ vendor: 'anthropic', requiresKey: true, resolve: (_group, metadata) => resolveListedModel(ANTHROPIC_BYOK_ENDPOINT, metadata) },
	{ vendor: 'gemini', requiresKey: true, resolve: (_group, metadata) => resolveListedModel(GEMINI_BYOK_ENDPOINT, metadata, getGeminiByokModelId(metadata.id)) },
	{ vendor: 'xai', requiresKey: true, resolve: (_group, metadata) => resolveListedModel(XAI_BYOK_ENDPOINT, metadata) },
	{
		vendor: 'openrouter', requiresKey: true, resolve: (_group, metadata) => resolveListedModel(metadata.capabilities?.apiType === 'messages' || metadata.id.includes('anthropic/') ? OPENROUTER_ANTHROPIC_BYOK_ENDPOINT : OPENROUTER_BYOK_ENDPOINT, metadata),
	},
	{ vendor: 'ollama', requiresKey: false, resolve: (group, metadata) => resolveListedModel(getOllamaByokEndpoint(group.url), metadata) },
];

/** The model source entry of a model, or `undefined` when the format can't carry it. */
function toByokEndpointModel(identifier: string, metadata: IByokModelMetadata, resolution: Extract<IByokVendorModelResolution, { readonly endpoint: IByokEndpoint }>): IByokEndpointModel | undefined {
	const reasoningEffortSchema = metadata.configurationSchema?.properties?.reasoningEffort;
	const reasoningEfforts = getReasoningEfforts(metadata);
	const tokenCount = (value: number | undefined) => value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
	const maxInputTokens = tokenCount(metadata.maxInputTokens);
	const maxOutputTokens = tokenCount(metadata.maxOutputTokens);
	const maxContextWindowTokens = tokenCount(getModelContextWindowTotal(metadata));
	const model: IByokEndpointModel = {
		id: resolution.modelId ?? metadata.id,
		name: metadata.name,
		endpoint: resolution.endpoint,
		...(typeof resolution.toolCalling === 'boolean' ? { toolCalling: resolution.toolCalling } : {}),
		// Unknown vision stays unknown rather than becoming `false`.
		...(typeof resolution.vision === 'boolean' ? { vision: resolution.vision } : {}),
		...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
		...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
		...(maxContextWindowTokens !== undefined ? { maxContextWindowTokens } : {}),
		...(reasoningEfforts?.length ? { reasoningEfforts } : {}),
		...(typeof reasoningEffortSchema?.default === 'string' ? { defaultReasoningEffort: reasoningEffortSchema.default } : {}),
		...(resolution.adaptiveThinking ? { adaptiveThinking: true } : {}),
		// The id the BYOK bridge served the model under, `<vendor>/[<group>/]<id>`.
		aliases: [identifier],
	};
	try {
		// The host reads the whole definition with the same rules, and would decline all of the group's models for this one.
		readByokEndpointsDefinition({ models: [model], requiresCredential: true });
		return model;
	} catch {
		return undefined;
	}
}

/**
 * A model's settings in a group's `models`, of the types the Copilot extension's settings schema declares for what its
 * provider lists the model with.
 */
interface IConfiguredModelSettings {
	readonly id: string;
	readonly name?: string;
	readonly url: string;
	readonly maxInputTokens?: number;
	readonly maxOutputTokens: number;
	readonly contextWindow?: number;
	readonly supportsReasoningEffort?: readonly string[];
	/** Not in the schema, but read by the provider when it is one of {@link supportsReasoningEffort}. */
	readonly defaultReasoningEffort?: unknown;
}

function isRecord(value: unknown): value is { readonly [key: string]: unknown } {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isConfiguredModelSettings(value: unknown): value is IConfiguredModelSettings {
	if (!isRecord(value)) {
		return false;
	}
	const { id, name, url, maxInputTokens, maxOutputTokens, contextWindow, supportsReasoningEffort } = value;
	const isOptionalNumber = (candidate: unknown) => candidate === undefined || typeof candidate === 'number';
	return typeof id === 'string' && typeof url === 'string' && (name === undefined || typeof name === 'string')
		&& typeof maxOutputTokens === 'number' && isOptionalNumber(maxInputTokens) && isOptionalNumber(contextWindow)
		&& (supportsReasoningEffort === undefined || (Array.isArray(supportsReasoningEffort) && supportsReasoningEffort.every(effort => typeof effort === 'string')));
}

/**
 * The models the provider of a vendor that {@link IByokVendorModelSources.listsConfiguredModel} lists in a group, read
 * from the group's `models` with the identifiers and metadata the provider lists them with: the same token limits,
 * reasoning efforts and default effort. `undefined` when only the provider can say: it discovers the group's models at
 * the group's `url`, or a model's settings aren't of the types {@link IConfiguredModelSettings} reads, so the provider
 * may list the model otherwise or fail to list the group.
 */
function getConfiguredModels(vendor: string, group: ILanguageModelsProviderGroup, listsModel: (id: string, url: string) => boolean): IByokListedModel[] | undefined {
	if (group.url) {
		return undefined;
	}
	if (!Array.isArray(group.models)) {
		return [];
	}
	const models: IByokListedModel[] = [];
	for (const settings of group.models) {
		if (!isConfiguredModelSettings(settings) || !listsModel(settings.id, settings.url)) {
			return undefined;
		}
		const limits = resolveModelTokenLimits(settings);
		const reasoningEfforts = settings.supportsReasoningEffort?.length ? [...settings.supportsReasoningEffort] : undefined;
		const defaultReasoningEffort = reasoningEfforts && resolveDefaultReasoningEffort(reasoningEfforts, typeof settings.defaultReasoningEffort === 'string' ? settings.defaultReasoningEffort : undefined, settings.id);
		models.push({
			identifier: `${vendor}/${group.name}/${settings.id}`,
			metadata: {
				id: settings.id,
				name: settings.name ?? '',
				maxInputTokens: limits.maxInputTokens,
				maxOutputTokens: limits.maxOutputTokens,
				maxContextWindowTokens: limits.contextWindow,
				...(reasoningEfforts ? { configurationSchema: { properties: { reasoningEffort: { type: 'string', enum: reasoningEfforts, default: defaultReasoningEffort } } } } : {}),
			},
		});
	}
	return models;
}

/**
 * The window's BYOK provider groups as model sources. A group whose key is
 * written into the settings file is left out, since only keys in secret storage
 * are forwarded. A group that signs in with a Microsoft account instead is left
 * out without `microsoftAccount`. The models of a vendor that
 * {@link IByokVendorModelSources.listsConfiguredModel} are read from the
 * configuration as its provider lists them, so they don't wait for the Copilot
 * extension to start it, once client BYOK is confirmed allowed for the vendor:
 * the user is confirmed `signedOut`, whom the extension always allows, or the
 * vendor's provider has listed its models since it registered, which the
 * extension registers it for only while it allows client BYOK. Other models
 * are those the provider listed. While a vendor's provider is (re)starting and
 * hasn't listed its models, or failed to list a group's models, the sources from
 * `previous` are kept if their group's credential is unchanged, so an extension
 * host restart or a network error doesn't withdraw them. `routes`, when given,
 * counts why each model left out keeps using the bridge.
 */
export function getByokModelSources(languageModelsService: ILanguageModelsService, languageModelsConfigurationService: ILanguageModelsConfigurationService, logService: ILogService, previous: readonly IByokModelSource[] = [], microsoftAccount?: AuthenticationSessionAccount, routes?: ByokModelRoutes, signedOut = false): IByokModelSource[] {
	const configuredGroups = languageModelsConfigurationService.getLanguageModelsProviderGroups();
	const keepPrevious = (vendor: string, group: string) => previous.filter(source => source.vendor === vendor && source.group === group
		&& configuredGroups.some(candidate => candidate.vendor === vendor && candidate.name === source.group && getAccountId(candidate, microsoftAccount) === source.accountId));
	const sources: IByokModelSource[] = [];
	// The metadata of each model identifier as the window first lists it: the model cache keeps the first model of a
	// vendor with an identifier, as group `a` with model `b/c` and group `a/b` with model `c` share `<vendor>/a/b/c`.
	const listedMetadata = new Map<string, IByokModelMetadata>();
	for (const vendorSources of byokVendorModelSources) {
		const { vendor } = vendorSources;
		const providerGroups = languageModelsService.hasResolvedVendor(vendor) ? languageModelsService.getLanguageModelGroups(vendor) : undefined;
		// Until client BYOK is confirmed allowed, the `clientByokEnabled` gate only has its default, so organization policy
		// can't be known. The provider gets a group's settings only while the extension contributes the vendor with a
		// configuration schema.
		const listsConfiguredModel = (signedOut || providerGroups) && languageModelsService.getVendor(vendor)?.configuration ? vendorSources.listsConfiguredModel : undefined;
		const groupNames = new Set<string>();
		// The configuration file has each group's current settings, including a replaced key.
		for (const configured of configuredGroups) {
			if (configured.vendor !== vendor || groupNames.has(configured.name)) {
				continue;
			}
			groupNames.add(configured.name);
			let listedModels = listsConfiguredModel && getConfiguredModels(vendor, configured, listsConfiguredModel);
			if (!listedModels) {
				const listed = providerGroups?.find(candidate => candidate.group?.name === configured.name);
				if (!providerGroups || listed?.status?.severity === Severity.Error) {
					sources.push(...keepPrevious(vendor, configured.name));
					continue;
				}
				if (!listed) {
					continue;
				}
				listedModels = listed.modelIdentifiers.flatMap(identifier => {
					const metadata = languageModelsService.lookupLanguageModel(identifier);
					return metadata ? [{ identifier, metadata }] : [];
				});
			}
			// A provider can list a model twice, which the window still has once.
			const uniqueModels = new Map<string, IByokModelMetadata>();
			for (const { identifier, metadata } of listedModels) {
				if (!uniqueModels.has(identifier)) {
					const first = listedMetadata.get(identifier) ?? metadata;
					listedMetadata.set(identifier, first);
					uniqueModels.set(identifier, first);
				}
			}
			const secretKey = getLanguageModelSecretStorageKey(configured.apiKey);
			const signsIn = signsInWithMicrosoft(configured);
			const groupRoute: ByokModelRoute | undefined = signsIn
				? (microsoftAccount ? undefined : 'microsoftAccountNotSignedIn')
				: (configured.apiKey !== undefined || vendorSources.requiresKey) && !secretKey ? 'apiKeyNotInSecretStorage' : undefined;
			if (groupRoute) {
				logService.trace(`[AgentHostModelSourceRegistrar] The ${vendor} group ${configured.name} keeps using the bridge: ${groupRoute}`);
				routes?.add(vendor, groupRoute, uniqueModels.keys());
				continue;
			}
			const models: IByokEndpointModel[] = [];
			const identifiers = new Map<string, string>();
			for (const [identifier, metadata] of uniqueModels) {
				const resolution = vendorSources.resolve(configured, metadata, signsIn);
				const model = resolution.endpoint && toByokEndpointModel(identifier, metadata, resolution);
				let bridgeReason: ByokModelRoute;
				if (!resolution.endpoint) {
					bridgeReason = resolution.bridgeReason;
				} else if (!secretKey && !signsIn && resolution.endpoint.type === 'azure') {
					// Without a credential, the runtime would authenticate Azure requests with the machine's Azure identity.
					bridgeReason = 'noCredential';
				} else if (!model) {
					bridgeReason = 'unsupported';
				} else if (identifiers.has(model.id)) {
					bridgeReason = 'duplicate';
				} else if (models.length >= MAX_BYOK_ENDPOINTS_MODELS) {
					// Models past the most a definition holds keep using the bridge, in the order the provider lists them.
					bridgeReason = 'tooManyModels';
				} else {
					models.push(model);
					identifiers.set(model.id, identifier);
					continue;
				}
				routes?.add(vendor, bridgeReason, [identifier]);
				logService.trace(`[AgentHostModelSourceRegistrar] ${identifier} keeps using the bridge: ${bridgeReason}`);
			}
			if (models.length) {
				// In a stable order, so the definition key only changes with the definition.
				const definition: IByokEndpointsDefinition = { models: models.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), requiresCredential: !!secretKey || signsIn };
				sources.push({
					vendor,
					group: configured.name,
					definition,
					definitionKey: getByokEndpointsDefinitionKey(definition),
					accountId: getAccountId(configured, microsoftAccount),
					...(signsIn && microsoftAccount ? { microsoftAccount } : {}),
					modelIdentifiers: identifiers,
				});
			}
		}
	}
	return sources;
}

/**
 * The window's BYOK models from providers whose groups aren't registered as model sources, by language model
 * identifier: only the window's BYOK bridge serves them, which remote hosts don't have.
 */
function getOtherProviderByokModels(languageModelsService: ILanguageModelsService): string[] {
	return languageModelsService.getLanguageModelIds().filter(identifier => {
		const metadata = languageModelsService.lookupLanguageModel(identifier);
		// The same models the bridge serves, without cached ones of a provider that hasn't started.
		return !!metadata?.isBYOK && !metadata.targetChatSessionType && languageModelsService.hasResolvedVendor(metadata.vendor)
			&& !byokVendorModelSources.some(candidate => candidate.vendor === metadata.vendor);
	});
}

/**
 * Names the group's credential without revealing it: its stored key, whose secret storage key changes when the
 * key is replaced, or the Microsoft account a group without a key signs in with.
 */
function getAccountId(group: ILanguageModelsProviderGroup, microsoftAccount: AuthenticationSessionAccount | undefined): string | undefined {
	const secretKey = getLanguageModelSecretStorageKey(group.apiKey);
	if (secretKey) {
		return hash(secretKey).toString(16);
	}
	return signsInWithMicrosoft(group) && microsoftAccount ? `microsoft-${hash(microsoftAccount.id).toString(16)}` : undefined;
}

/** Whether a group signs in with the user's Microsoft account, as the Azure provider does without a key. */
function signsInWithMicrosoft(group: ILanguageModelsProviderGroup): boolean {
	return group.apiKey === undefined && byokVendorModelSources.some(candidate => candidate.vendor === group.vendor && candidate.signsInWithoutKey);
}

// #endregion

/** The provider and scope of the tokens the Copilot extension's Azure provider signs in with when a group has no key. */
const MICROSOFT_AUTHENTICATION_PROVIDER = 'microsoft';
const AZURE_COGNITIVE_SERVICES_SCOPE = 'https://cognitiveservices.azure.com/.default';
const TOKEN_EXPIRY_MARGIN_SECONDS = 120;
const TOKEN_FALLBACK_LEASE_SECONDS = 240;

function tokenLifetime(accessToken: string): number | undefined {
	let exp: unknown;
	try {
		// Reading a property of any other JSON value gives `undefined`.
		const payload: { readonly exp?: unknown } | null = JSON.parse(decodeBase64(accessToken.split('.')[1] ?? '').toString());
		exp = payload?.exp;
	} catch {
		exp = undefined;
	}
	if (typeof exp !== 'number' || !Number.isFinite(exp)) {
		return undefined;
	}
	return Math.floor(exp - Date.now() / 1000);
}

function sessionCredential(session: AuthenticationSession): IModelSourceCredential | undefined {
	if (!session.accessToken) {
		return undefined;
	}
	const lifetime = session.expiresAfter === undefined ? tokenLifetime(session.accessToken) : Math.floor(session.expiresAfter / 1000);
	const expiresIn = lifetime === undefined ? TOKEN_FALLBACK_LEASE_SECONDS
		: lifetime - Math.min(TOKEN_EXPIRY_MARGIN_SECONDS, Math.floor(lifetime / 4));
	return Number.isSafeInteger(expiresIn) && expiresIn > 0 ? { token: session.accessToken, expiresIn: Math.min(expiresIn, Math.floor(MAX_TIMEOUT_DELAY / 1000)) } : undefined;
}

/** A key for a provider group, unique across vendors. */
function groupKey(vendor: string, group: string): string {
	return JSON.stringify([vendor, group]);
}

/**
 * How long the routes of a window's BYOK models must stay the same before they are reported, so that the changes
 * while providers start, an account signs in, or the user edits a group are reported once.
 */
const BYOK_MODEL_ROUTES_REPORT_DELAY = 30_000;

type ByokModelRouteEvent = {
	vendor: string;
	route: string;
	modelCount: number;
};

type ByokModelRouteClassification = {
	vendor: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The built-in BYOK vendor: customendpoint, customoai, azure, openai, anthropic, gemini, xai, openrouter or ollama.' };
	route: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'direct when a connected agent host\'s runtime calls the models at their endpoints; privateEndpoint when only remote hosts are connected and the models sign in with a Microsoft account at endpoints that aren\'t public https; hostDeclined when every host that got their group reported an error for it; else why they keep using the window\'s BYOK bridge: a model setting the runtime can\'t reproduce (apiType, streaming, modelOptions, requestHeaders, url, apiPath, query, responsesReasoning, thinkingBudget, thinking, reasoningEffortFormat), notConfigured, noCredential, unsupported, duplicate, tooManyModels, apiKeyNotInSecretStorage or microsoftAccountNotSignedIn.' };
	modelCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of the vendor\'s models with this route.' };
	owner: 'lramos15';
	comment: 'Reports, for each BYOK vendor, how many of a window\'s models agent hosts call directly and why the others keep using the bridge, once that has settled after a change, while direct endpoints are on and a host would serve them.';
};

/**
 * Registers the window's BYOK provider groups with every connected agent host
 * whose agent reads {@link BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT}, and delivers
 * each group's API key when the host asks for it. A group that signs in with
 * the user's Microsoft account instead gets that account's access token, as a
 * lease the window renews. The host's agent then calls the endpoints directly.
 * Models the runtime can't call the way the vendor's own provider does are left
 * out, and keep using the window's bridge. A group whose models the
 * configuration describes in full is registered without waiting for the
 * Copilot extension to start the vendor's provider, once client BYOK is
 * confirmed allowed: the user is signed out, or the provider has listed its
 * models.
 *
 * Every window and device that has a group configured registers the same
 * source, by the group's ID and its definition. A window removes a
 * source only when the user removes it from the configuration.
 *
 * A remote agent host calls the endpoints from its own machine, so a loopback
 * or private address names a server on that machine's network. It gets every
 * model, except a Microsoft account's at an endpoint that isn't public https
 * (see {@link isSentToRemoteHosts}). A relayed connection is used only when it
 * seals each key to the host's own key, verified apart from the relay, so that
 * the relay never reads the keys. For each remote host that takes the sources,
 * the window publishes why the host doesn't have each of its other BYOK models.
 */
export class AgentHostModelSourceRegistrar extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostModelSourceRegistrar';

	private readonly _connections = this._register(new DisposableMap<IAgentConnection, ByokConnectionModelSourceRegistrar>());
	/** For each relayed connection, a listener that updates it when it can or can no longer seal model source keys. */
	private readonly _relayCapabilities = this._register(new DisposableMap<IAgentConnection>());
	private _sources: readonly IByokModelSource[] = [];
	private readonly _gateways = new Map<IAgentConnection, Map<string, IByokModelSource>>();
	private readonly _gatewaySessionRequests = new CounterSet<string>();
	private readonly _initialCredentials = this._register(new DisposableMap<IByokModelSource, IDisposable & { token: string; expiresAt: number }>());
	private _configurationReady = false;
	/** The `accountId` of each configured group's key, by {@link groupKey}. */
	private readonly _accountIds = new Map<string, string | undefined>();
	/** The `accountId`s of keys the user replaced in this session, by {@link groupKey}. */
	private readonly _replacedAccountIds = new Map<string, Set<string>>();
	/** The Microsoft account the Copilot extension signs in to Azure with, while a group without a key needs it. */
	private _microsoftAccount: AuthenticationSessionAccount | undefined;
	private _microsoftAccountRequest = 0;
	/**
	 * The groups this window would register if the setting were on, worked out the same way whatever the setting
	 * says, until the setting's experiment trigger is logged.
	 */
	private _candidateSources: readonly IByokModelSource[] = [];
	private _experimentTriggerLogged = false;
	/** Why the BYOK models this window leaves out of its sources keep using the bridge, while it registers them. */
	private _bridgeRoutes: ByokModelRoutes | undefined;
	/** The BYOK models that only the bridge serves, because of their provider, while this window registers its sources. */
	private _otherProviderModels: readonly string[] = [];
	/** The routes waiting to be reported, and the JSON of their {@link ByokModelRoutes.entries} that identifies them. */
	private _pendingRoutes: { readonly key: string; readonly routes: ByokModelRoutes } | undefined;
	private _reportedRoutesKey: string | undefined;
	private readonly _routesReport = this._register(new RunOnceScheduler(() => this._reportRoutes(), BYOK_MODEL_ROUTES_REPORT_DELAY));

	constructor(
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ILanguageModelsConfigurationService private readonly _languageModelsConfigurationService: ILanguageModelsConfigurationService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAgentHostModelSourceStatusService private readonly _statusService: IAgentHostModelSourceStatusService,
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
		@IAuthenticationExtensionsService private readonly _authenticationExtensionsService: IAuthenticationExtensionsService,
		@IAuthenticationAccessService private readonly _authenticationAccessService: IAuthenticationAccessService,
		@IProductService private readonly _productService: IProductService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		const byokContextKeys = new Set([ChatEntitlementContextKeys.clientByokEnabled.key]);
		const onDidChangeSettings = Event.any(
			this._languageModelsConfigurationService.onDidChangeLanguageModelGroups,
			this._chatEntitlementService.onDidChangeSentiment,
			Event.filter(contextKeyService.onDidChangeContext, event => event.affectsSome(byokContextKeys)),
			Event.filter(this._configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(AgentHostByokDirectEndpointsSettingId) || event.affectsConfiguration(AgentHostByokModelsEnabledSettingId)),
		);
		this._register(Event.any(
			Event.debounce(this._languageModelsService.onDidChangeLanguageModels, () => undefined, 500),
			// The extension contributes the vendors whose groups are read from the configuration as it is scanned, before it starts.
			this._languageModelsService.onDidChangeLanguageModelVendors,
			// Whether the user is confirmed signed out, which allows reading the groups from the configuration.
			this._chatEntitlementService.onDidChangeEntitlement,
			onDidChangeSettings,
		)(() => this._update()));
		// A refreshed token changes neither the accounts nor the choice between them.
		this._register(Event.any<unknown>(
			onDidChangeSettings,
			Event.filter(this._authenticationService.onDidChangeSessions, ({ providerId, event }) => providerId === MICROSOFT_AUTHENTICATION_PROVIDER && !!(event.added?.length || event.removed?.length)),
			Event.filter(this._authenticationExtensionsService.onDidChangeAccountPreference, ({ providerId }) => providerId === MICROSOFT_AUTHENTICATION_PROVIDER),
		)(() => this._updateMicrosoftAccount()));
		this._register(this._authenticationService.onDidChangeSessions(({ providerId, event }) => {
			for (const [connection, sources] of this._gateways) {
				for (const [name, source] of sources) {
					const gateway = source.gateway;
					if (!gateway || gateway.config.providerId !== providerId) {
						continue;
					}
					const hasScopes = (session: AuthenticationSession) => gateway.config.scopes.every(scope => session.scopes.includes(scope));
					const removed = event.removed?.find(session => session.account.id === gateway.account.id && (session.scopes.length
						? session.id === gateway.sessionId && hasScopes(session)
						: gateway.sessionId === undefined || session.id === gateway.sessionId));
					const replacement = [...event.added ?? [], ...event.changed ?? []].find(session =>
						session.account.id === gateway.account.id && (removed || session.id === gateway.sessionId) && hasScopes(session));
					if (replacement) {
						gateway.sessionId = replacement.id;
						const registrar = this._connections.get(connection);
						if (registrar && !registrar.deliveringGateway(source)) {
							this._initialCredentials.deleteAndDispose(source);
							sources.set(name, { ...source, accountId: generateUuid() });
							this._updateConnections();
						}
					} else if (removed?.scopes.length && this._gatewaySessionRequests.has(gatewaySessionKey(gateway))) {
						// Providers can drop a scoped session before returning its replacement, or when refresh fails.
						this._initialCredentials.deleteAndDispose(source);
						gateway.sessionId = undefined;
					} else if (removed) {
						this.disconnectGateway(connection, name);
					}
				}
			}
		}));
		this._register(this._configurationService.onDidChangeConfiguration(event => {
			if (this._gateways.size && event.affectsConfiguration(ModelGatewaysSettingId)) {
				let gateways: readonly IModelGateway[] = [];
				try {
					gateways = this.getGateways();
				} catch (error) {
					this._logService.warn('[AgentHostModelSourceRegistrar] Invalid model gateway configuration', toErrorMessage(error));
				}
				for (const [connection, sources] of this._gateways) {
					for (const [name, source] of sources) {
						if (!gateways.some(gateway => equals(gateway, source.gateway?.config))) {
							this.disconnectGateway(connection, name);
						}
					}
				}
			}
		}));
		this._register(this._connectionsService.onDidChangeConnections(() => this._updateConnections()));
		this._languageModelsConfigurationService.whenReady.then(() => {
			this._configurationReady = true;
			this._update();
			this._updateMicrosoftAccount();
		});
		this._update();
	}

	getGateways(): readonly IModelGateway[] {
		const setting = this._configurationService.inspect<unknown>(ModelGatewaysSettingId);
		return readModelGateways(setting.policyValue !== undefined ? setting.policyValue : setting.applicationValue ?? setting.userLocalValue ?? []);
	}

	isGatewayConnected(connection: IAgentConnection, name: string): boolean {
		return this._gateways.get(connection)?.has(name) === true;
	}

	canConnectGateway(connection: IAgentConnection): boolean {
		const kind = connection.clientConnectionKind;
		return !!kind && kind !== AgentHostClientConnectionKind.DirectWebSocket && !!connection.clientId
			&& couldEnableByokModelSources(this._configurationService, this._chatEntitlementService)
			&& this._connectionsService.connections.some(info => info.connection === connection)
			&& connection.connectionAvailable?.get() !== false && canSendCredentials(connection)
			&& acceptsModelSourceFormat(connection, BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT);
	}

	private async _requestGatewaySession<T>(gateway: IModelGatewaySession | undefined, request: () => Promise<T>): Promise<T> {
		if (!gateway) {
			return request();
		}
		const key = gatewaySessionKey(gateway);
		this._gatewaySessionRequests.add(key);
		try {
			return await request();
		} finally {
			this._gatewaySessionRequests.delete(key);
		}
	}

	/** Approval is specific to this connection, the chosen account and the complete local definition. */
	async connectGateway(connection: IAgentConnection, config: IModelGateway): Promise<void> {
		const previous = this._gateways.get(connection)?.get(config.name);
		const clientIdAtApproval = connection.clientId;
		const checkCurrent = () => {
			if (this._store.isDisposed || !this.canConnectGateway(connection) || connection.clientId !== clientIdAtApproval
				|| this._gateways.get(connection)?.get(config.name)?.gateway !== previous?.gateway || !this.getGateways().some(candidate => equals(candidate, config))) {
				throw new Error(localize('modelGateway.changed', "The model gateway configuration or agent host is no longer available. Check your settings and try again."));
			}
		};
		checkCurrent();
		if (this._chatEntitlementService.entitlement !== ChatEntitlement.Unknown && !this._languageModelsService.hasResolvedVendor(CUSTOM_ENDPOINT_BYOK_VENDOR)) {
			await this._languageModelsService.selectLanguageModels({ vendor: CUSTOM_ENDPOINT_BYOK_VENDOR });
			if (!this._languageModelsService.hasResolvedVendor(CUSTOM_ENDPOINT_BYOK_VENDOR)) {
				throw new Error(localize('modelGateway.disabled', "Custom models are unavailable for this account."));
			}
		}
		const { providerId, clientId, scopes, definition } = config;
		const options = { clientId, authorizationServer: URI.parse(config.authorizationServer) };
		checkCurrent();
		// getSessions activates the configured provider and checks its issuer, including before explicit reauthentication.
		const existing = await this._requestGatewaySession(previous?.gateway, () => this._authenticationService.getSessions(providerId, scopes, { ...options, silent: true }, true));
		checkCurrent();
		const session = !previous && existing.length === 1 && sessionCredential(existing[0]) && scopes.every(scope => existing[0].scopes.includes(scope))
			? existing[0] : await this._requestGatewaySession(previous?.gateway, () => this._authenticationService.createSession(providerId, scopes, { ...options, activateImmediate: true }));
		const credential = sessionCredential(session);
		if (!credential?.expiresIn || !session.account.id || !scopes.every(scope => session.scopes.includes(scope))) {
			throw new Error(localize('modelGateway.session', "Sign-in did not grant the requested model permissions."));
		}
		checkCurrent();
		const group = getModelGatewayGroup(config, session.account.id, clientIdAtApproval);
		if (previous && previous.group !== group) {
			this.disconnectGateway(connection, config.name);
		}
		let sources = this._gateways.get(connection);
		if (!sources) {
			sources = new Map();
			this._gateways.set(connection, sources);
		}
		const accepted = previous?.group === group ? previous.gateway : undefined;
		const source: IByokModelSource = {
			vendor: MODEL_GATEWAY_VENDOR, group, definition, definitionKey: getByokEndpointsDefinitionKey(definition),
			accountId: generateUuid(), modelIdentifiers: new Map(),
			gateway: { config, account: session.account, sessionId: session.id, acceptedId: accepted?.acceptedId, lastTokenDigest: accepted?.lastTokenDigest },
		};
		if (previous) {
			this._initialCredentials.deleteAndDispose(previous);
		}
		// Hand the sign-in result to the first host challenge once, without putting it in the model definition.
		const lifetime = credential.expiresIn * 1000;
		this._initialCredentials.set(source, Object.assign(
			disposableTimeout(() => this._initialCredentials.deleteAndDispose(source), Math.min(lifetime, 60_000)),
			{ token: credential.token, expiresAt: Date.now() + lifetime },
		));
		sources.set(config.name, source);
		this._updateConnections();
	}

	disconnectGateway(connection: IAgentConnection, name: string): void {
		const sources = this._gateways.get(connection);
		const source = sources?.get(name);
		if (sources && source) {
			this._initialCredentials.deleteAndDispose(source);
			this._connections.get(connection)?.withdrawGateway(source);
			sources.delete(name);
			if (!sources.size) {
				this._gateways.delete(connection);
			}
			this._updateConnections();
		}
	}

	private _update(): void {
		const enabled = areByokModelSourcesEnabled(this._configurationService, this._chatEntitlementService);
		const previous = this._sources;
		const routes = enabled && this._configurationReady ? new ByokModelRoutes() : undefined;
		// Unresolved, not signed out, until the window has checked whether the user is signed in.
		const signedOut = this._chatEntitlementService.entitlement === ChatEntitlement.Unknown;
		this._sources = enabled ? getByokModelSources(this._languageModelsService, this._languageModelsConfigurationService, this._logService, previous, this._microsoftAccount, routes, signedOut) : [];
		this._bridgeRoutes = routes;
		this._otherProviderModels = routes ? getOtherProviderByokModels(this._languageModelsService) : [];
		this._candidateSources = !this._experimentTriggerLogged && this._configurationReady && couldEnableByokModelSources(this._configurationService, this._chatEntitlementService)
			? getByokModelSources(this._languageModelsService, this._languageModelsConfigurationService, new NullLogService(), [], ANY_MICROSOFT_ACCOUNT, undefined, signedOut)
			: [];
		this._trackAccountIds();
		// A source that disappears while this window serves its group's vendor is one the user removed from the
		// configuration: the group was deleted, or its key or models changed so none can be called directly.
		// A vendor that is reloading or failed to list keeps its sources, so this is never a transient failure.
		const removed = enabled && this._configurationReady
			? previous.filter(source => !this._sources.some(candidate => candidate.vendor === source.vendor && candidate.group === source.group)).map(source => groupKey(source.vendor, source.group))
			: [];
		this._updateConnections(new Set(removed));
	}

	/**
	 * Finds the Microsoft account the Copilot extension's Azure provider signs
	 * in with, while a group without a key needs it: the account the user chose
	 * for the extension. Without one, the provider asks the user to pick an
	 * account, so the group keeps using the bridge.
	 */
	private async _updateMicrosoftAccount(): Promise<void> {
		const request = ++this._microsoftAccountRequest;
		const extensionId = this._productService.defaultChatAgent?.chatExtensionId;
		let account: AuthenticationSessionAccount | undefined;
		if (extensionId && this._configurationReady && areByokModelSourcesEnabled(this._configurationService, this._chatEntitlementService)
			&& this._languageModelsConfigurationService.getLanguageModelsProviderGroups().some(signsInWithMicrosoft)) {
			try {
				const preference = this._authenticationExtensionsService.getAccountPreference(extensionId, MICROSOFT_AUTHENTICATION_PROVIDER);
				const sessions = preference !== undefined ? await this._authenticationService.getSessions(MICROSOFT_AUTHENTICATION_PROVIDER, [AZURE_COGNITIVE_SERVICES_SCOPE], { silent: true }, true) : [];
				account = sessions.find(session => session.account.label === preference
					&& this._authenticationAccessService.isAccessAllowed(MICROSOFT_AUTHENTICATION_PROVIDER, session.account.label, extensionId) === true)?.account;
			} catch (error) {
				this._logService.trace(`[AgentHostModelSourceRegistrar] Couldn't read the Microsoft accounts: ${toErrorMessage(error)}`);
			}
		}
		if (request === this._microsoftAccountRequest && account?.id !== this._microsoftAccount?.id) {
			this._microsoftAccount = account;
			this._update();
		}
	}

	/** Records the credential of each group whose credential the user replaced, so a host still holding it gets the new one. */
	private _trackAccountIds(): void {
		if (!this._configurationReady) {
			return;
		}
		for (const group of this._languageModelsConfigurationService.getLanguageModelsProviderGroups()) {
			const key = groupKey(group.vendor, group.name);
			const accountId = getAccountId(group, this._microsoftAccount);
			const last = this._accountIds.get(key);
			if (last !== undefined && last !== accountId) {
				let replaced = this._replacedAccountIds.get(key);
				if (!replaced) {
					replaced = new Set();
					this._replacedAccountIds.set(key, replaced);
				}
				replaced.add(last);
			}
			this._accountIds.set(key, accountId);
		}
	}

	private _updateConnections(removedGroups: ReadonlySet<string> = new Set()): void {
		const infos = this._connectionsService.connections;
		const live = new Map(infos.flatMap(info => info.connection ? [[info.connection, info.authority] as const] : []));
		const enabled = couldEnableByokModelSources(this._configurationService, this._chatEntitlementService);
		for (const [connection, registrar] of [...this._connections]) {
			const gateways = this._gateways.get(connection);
			if (gateways && !enabled) {
				for (const gateway of gateways.values()) {
					this._initialCredentials.deleteAndDispose(gateway);
					registrar.withdrawGateway(gateway);
				}
				this._gateways.delete(connection);
			}
			if (!live.has(connection) && infos.some(info => !info.connection && info.authority === registrar.authority)) {
				registrar.pause('offline');
			} else if (!live.has(connection)) {
				this._connections.deleteAndDispose(connection);
				for (const gateway of gateways?.values() ?? []) {
					this._initialCredentials.deleteAndDispose(gateway);
				}
				this._gateways.delete(connection);
			}
		}
		for (const connection of [...this._relayCapabilities.keys()]) {
			if (!live.has(connection)) {
				this._relayCapabilities.deleteAndDispose(connection);
			}
		}
		const allowed = areByokModelSourcesAllowed(this._configurationService, this._chatEntitlementService);
		for (const [connection, authority] of live) {
			const kind = connection.clientConnectionKind;
			const relayed = kind === AgentHostClientConnectionKind.WebPubSub || kind === AgentHostClientConnectionKind.MissionControl;
			if (relayed) {
				this._watchRelayCapability(connection);
			}
			const available = connection.connectionAvailable?.get() !== false;
			// A relay sees what passes through it unless the key is sealed, and an unknown connection may be one.
			if (!canSendCredentials(connection)) {
				this._connections.get(connection)?.pause(available ? 'unsealed' : 'offline');
				continue;
			}
			let registrar = this._connections.get(connection);
			if (!registrar) {
				registrar = new ByokConnectionModelSourceRegistrar(connection, authority, {
					resolveCredential: source => this._resolveCredential(source),
					wasReplaced: (source, accountId) => source.gateway ? source.gateway.acceptedId === accountId : this._replacedAccountIds.get(groupKey(source.vendor, source.group))?.has(accountId) === true,
					onDidChangeServedModels: () => this._publishServedModels(),
					onDidChangeAvailability: () => this._updateConnections(),
				}, this._logService);
				this._connections.set(connection, registrar);
			}
			if (!available) {
				registrar.pause('offline');
				continue;
			}
			const isLocal = kind === AgentHostClientConnectionKind.Local;
			this._logExperimentTrigger(isLocal);
			const sources = isLocal ? this._sources : getRemoteSources(this._sources);
			const gateways = this._gateways.get(connection);
			registrar.resume({
				sources: gateways?.size ? [...sources, ...gateways.values()] : sources,
				// When this installation's policy or setting turns off, its windows withdraw what they left on the local host.
				removeAll: isLocal && !allowed,
				...(removedGroups.size ? { isRemoved: id => isRemovedGroup(id, removedGroups) } : {}),
			});
		}
		this._publishServedModels();
	}

	/** Updates the registrations when the connection's host advertises, or stops advertising, a model source key this window can seal to. */
	private _watchRelayCapability(connection: IAgentConnection): void {
		if (this._relayCapabilities.has(connection)) {
			return;
		}
		let capable = connection.canSendModelSourceCredentials?.() === true;
		this._relayCapabilities.set(connection, connection.rootState.onDidChange(() => {
			if ((connection.canSendModelSourceCredentials?.() === true) !== capable) {
				capable = !capable;
				this._updateConnections();
			}
		}));
	}

	/**
	 * Logs the trigger of the setting's experiment once a connection would get some of this window's groups if the
	 * setting were on: before it changes anything, such as registering, and the same way in every arm.
	 */
	private _logExperimentTrigger(isLocal: boolean): void {
		if (!this._experimentTriggerLogged && (isLocal ? this._candidateSources : getRemoteSources(this._candidateSources)).length) {
			this._experimentTriggerLogged = true;
			this._candidateSources = [];
			logSettingExperimentTrigger(this._telemetryService, AgentHostByokDirectEndpointsSettingId);
		}
	}

	private _publishServedModels(): void {
		const enabled = areByokModelSourcesEnabled(this._configurationService, this._chatEntitlementService);
		const locallyServed = new Set<string>();
		const servingAuthorities = new Set<string>();
		const servableAuthorities = new Set<string>();
		const unavailableModels = new Map<string, ReadonlyMap<string, ByokModelUnavailableReason>>();
		const hosts: IByokModelSourceHost[] = [];
		for (const info of this._connectionsService.connections) {
			const registrar = info.connection && this._connections.get(info.connection);
			if (!registrar) {
				continue;
			}
			if (enabled && registrar.takesSources) {
				servableAuthorities.add(info.authority);
				const host = { registrar, isLocal: info.connection?.clientConnectionKind === AgentHostClientConnectionKind.Local };
				hosts.push(host);
				// This window serves the local host the models it doesn't have through the bridge.
				if (!host.isLocal) {
					unavailableModels.set(info.authority, this._getUnavailableModels(host));
				}
			}
			if (registrar.serving) {
				servingAuthorities.add(info.authority);
			}
			if (info.connection?.clientConnectionKind === AgentHostClientConnectionKind.Local) {
				for (const model of registrar.servedModels) {
					locallyServed.add(model);
				}
			}
		}
		this._statusService.setServedModels(locallyServed, servingAuthorities, servableAuthorities, unavailableModels);
		this._scheduleRoutesReport(hosts);
	}

	/** Why each of this window's BYOK models that `host`, a remote host that takes its sources, doesn't get isn't available there. */
	private _getUnavailableModels(host: IByokModelSourceHost): Map<string, ByokModelUnavailableReason> {
		const unavailable = new Map<string, ByokModelUnavailableReason>();
		for (const identifier of this._otherProviderModels) {
			unavailable.set(identifier, 'otherProvider');
		}
		for (const [identifier, { route }] of this._bridgeRoutes?.models ?? []) {
			if (route !== 'direct') {
				unavailable.set(identifier, route);
			}
		}
		for (const source of this._sources) {
			for (const model of source.definition.models) {
				const identifier = source.modelIdentifiers.get(model.id);
				const route = getHostRoute(host, source, model);
				if (identifier !== undefined && route !== 'direct') {
					unavailable.set(identifier, route);
				}
			}
		}
		return unavailable;
	}

	/**
	 * Reports how the runtime calls this window's BYOK models once they have stayed the same for a while, if that
	 * differs from what was last reported: only while `hosts`, the hosts that take this window's sources, are connected.
	 */
	private _scheduleRoutesReport(hosts: readonly IByokModelSourceHost[]): void {
		const routes = this._bridgeRoutes && hosts.length ? this._getRoutes(this._bridgeRoutes, hosts) : undefined;
		const key = routes && JSON.stringify(routes.entries());
		if (!routes || !key || key === this._reportedRoutesKey) {
			this._pendingRoutes = undefined;
			this._routesReport.cancel();
		} else if (key !== this._pendingRoutes?.key) {
			this._pendingRoutes = { key, routes };
			this._routesReport.schedule();
		}
	}

	/** `bridgeRoutes` with the route of each model of this window's sources, by what `hosts` get and serve. */
	private _getRoutes(bridgeRoutes: ByokModelRoutes, hosts: readonly IByokModelSourceHost[]): ByokModelRoutes {
		const routes = new ByokModelRoutes(bridgeRoutes);
		for (const source of this._sources) {
			for (const model of source.definition.models) {
				const identifier = source.modelIdentifiers.get(model.id);
				if (identifier === undefined) {
					continue;
				}
				const hostRoutes = hosts.map(host => getHostRoute(host, source, model));
				const route = hostRoutes.includes('direct') ? 'direct' : hostRoutes.every(hostRoute => hostRoute === 'privateEndpoint') ? 'privateEndpoint' : 'hostDeclined';
				routes.add(source.vendor, route, [identifier]);
			}
		}
		return routes;
	}

	private _reportRoutes(): void {
		const pending = this._pendingRoutes;
		if (!pending) {
			return;
		}
		this._reportedRoutesKey = pending.key;
		this._pendingRoutes = undefined;
		for (const entry of pending.routes.entries()) {
			this._telemetryService.publicLog2<ByokModelRouteEvent, ByokModelRouteClassification>('agentHost.byokModelRoute', entry);
		}
	}

	/** The group's current API key, or its Microsoft account's token, if the window may still deliver it. */
	private async _resolveCredential(source: IByokModelSource): Promise<IModelSourceCredential | undefined> {
		if (source.gateway) {
			const initial = this._initialCredentials.get(source);
			if (initial) {
				this._initialCredentials.deleteAndDispose(source);
				const expiresIn = Math.floor((initial.expiresAt - Date.now()) / 1000);
				if (expiresIn > 0) {
					return { token: initial.token, expiresIn };
				}
			}
			const gateway = source.gateway;
			const { account, config: { providerId, clientId, authorizationServer, scopes } } = gateway;
			const sessions = await this._requestGatewaySession(gateway, () => this._authenticationService.getSessions(providerId, scopes, { account, clientId, authorizationServer: URI.parse(authorizationServer), silent: true }, true));
			// A provider may have removed the old session in a separate event during this lookup.
			const matches = sessions.filter(candidate => (gateway.sessionId === undefined || candidate.id === gateway.sessionId)
				&& candidate.account.id === account.id && scopes.every(scope => candidate.scopes.includes(scope)));
			const session = matches.length === 1 ? matches[0] : undefined;
			const credential = session && sessionCredential(session);
			if (session && credential) {
				gateway.sessionId = session.id;
			} else {
				this._logService.warn('[AgentHostModelSourceRegistrar] Model gateway sign-in unavailable. The current lease will expire unless renewed.');
			}
			return credential;
		}
		if (!this._sources.some(candidate => candidate.vendor === source.vendor && candidate.group === source.group)) {
			return undefined;
		}
		const credential = source.microsoftAccount
			? await this._getMicrosoftToken(source.microsoftAccount)
			: await this._languageModelsService.resolveLanguageModelsProviderGroupApiKey(source.vendor, source.group).then(apiKey => apiKey ? { token: apiKey } : undefined);
		// The credential or the policy changed while it was read: the next update delivers the right one, if any.
		const current = this._sources.find(candidate => candidate.vendor === source.vendor && candidate.group === source.group);
		if (!areByokModelSourcesEnabled(this._configurationService, this._chatEntitlementService) || current?.accountId !== source.accountId) {
			return undefined;
		}
		return credential;
	}

	/** The account's current Azure access token, never asking the user to sign in. */
	private async _getMicrosoftToken(account: AuthenticationSessionAccount): Promise<IModelSourceCredential | undefined> {
		const sessions = await this._authenticationService.getSessions(MICROSOFT_AUTHENTICATION_PROVIDER, [AZURE_COGNITIVE_SERVICES_SCOPE], { account, silent: true }, true);
		const session = sessions.find(session => session.account.id === account.id);
		return session && sessionCredential(session);
	}
}

/** Whether a registration ID is the source of one of `groups`, by {@link groupKey}: the groups the user just removed from the configuration. */
function isRemovedGroup(id: string, groups: ReadonlySet<string>): boolean {
	const parsed = parseByokModelSourceId(id);
	return !!parsed && groups.has(groupKey(parsed.vendor, parsed.group));
}

/** A source's credential: an API key, or a sign-in token the host may use for `expiresIn` seconds. */
interface IModelSourceCredential {
	readonly token: string;
	readonly expiresIn?: number;
}

/** A connected host that takes this window's sources. */
interface IByokModelSourceHost {
	readonly registrar: ByokConnectionModelSourceRegistrar;
	readonly isLocal: boolean;
}

/** Whether `host` gets `model` of `source` and calls it directly, or why it doesn't. */
function getHostRoute(host: IByokModelSourceHost, source: IByokModelSource, model: IByokEndpointModel): 'direct' | 'privateEndpoint' | 'hostDeclined' {
	// A remote host doesn't get every model (see `getRemoteSources`).
	if (!host.isLocal && !isSentToRemoteHosts(source, model)) {
		return 'privateEndpoint';
	}
	return host.registrar.declines(source) ? 'hostDeclined' : 'direct';
}

interface IByokConnectionModelSourceDelegate {
	onDidChangeAvailability(): void;
	resolveCredential(source: IByokModelSource): Promise<IModelSourceCredential | undefined>;
	/** Whether `accountId` names a key of the group the user replaced. */
	wasReplaced(source: IByokModelSource, accountId: string): boolean;
	onDidChangeServedModels(): void;
}

const byokModelSourceFormat: IModelSourceFormat<IByokModelSource> = {
	format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT,
	logName: 'BYOK provider group',
	getId: (provider, source) => getByokModelSourceId(provider, source),
	// Bulk changes to automatic endpoint forwarding must not remove individually approved gateways.
	ownsId: id => {
		const source = parseByokModelSourceId(id);
		return !!source && source.vendor !== MODEL_GATEWAY_VENDOR;
	},
	getDisplayName: source => source.gateway?.config.name ?? source.group,
	getRetention: source => source.gateway ? ModelSourceRetentionPolicy.ContributingClient : undefined,
	getDefinition: source => source.definition,
	getDefinitionKey: source => source.definitionKey,
	getHostDefinitionKey: definition => {
		try {
			return getByokEndpointsDefinitionKey(readByokEndpointsDefinition(definition));
		} catch {
			return undefined;
		}
	},
};

/** The BYOK model sources and credential deliveries of this window on one agent host connection. */
class ByokConnectionModelSourceRegistrar extends ConnectionModelSourceRegistrar<IByokModelSource> {
	private _paused: 'offline' | 'unsealed' | undefined;
	private readonly _withdrawals = new Map<string, { provider: string; definitionKey: string; until?: number }>();
	private readonly _rearm = new Set<string>();

	/** The delivery of each source's key in progress, until it is sent or given up. */
	private readonly _delivering = new Map<string, { readonly accountId: string | undefined }>();
	/** The renewal of each source's credential that the host holds as a lease, before the lease ends. */
	private readonly _renewals = this._register(new DisposableMap<string>());
	private _servedModels: ReadonlySet<string> = new Set();
	/** The groups, by {@link groupKey}, whose registration the host declined or reported an error for. */
	private _declinedGroups: ReadonlySet<string> = new Set();
	private _serving = false;
	private _takesSources = false;

	constructor(
		connection: IAgentConnection,
		readonly authority: string,
		private readonly _delegate: IByokConnectionModelSourceDelegate,
		logService: ILogService,
	) {
		super(connection, byokModelSourceFormat, logService);
		const available = connection.connectionAvailable;
		if (available) {
			let wasAvailable = available.get();
			this._register(autorun(reader => {
				const isAvailable = available.read(reader);
				if (isAvailable !== wasAvailable) {
					wasAvailable = isAvailable;
					this._delegate.onDidChangeAvailability();
				}
			}));
		}
	}

	pause(reason: 'offline' | 'unsealed'): void {
		this._paused = reason;
		if (reason === 'offline') {
			for (const withdrawal of this._withdrawals.values()) {
				withdrawal.until = undefined;
			}
		}
		this._delivering.clear();
		this._renewals.clearAndDisposeAll();
		this.update({ sources: undefined, removeAll: false });
	}

	resume(update: IConnectionModelSourceUpdate<IByokModelSource>): void {
		if (this._paused) {
			this._resetContributions();
			this._paused = undefined;
		}
		this.update(update);
	}

	deliveringGateway(source: IByokModelSource): boolean {
		return [...this._delivering.keys()].some(id => this._getKnown(id)?.source === source);
	}

	/** A registration can be published after confirmation, or while the transport is unavailable. */
	withdrawGateway(source: IByokModelSource): void {
		for (const entry of this._knownSources()) {
			if (entry.source.group === source.group && entry.source.gateway) {
				const id = entry.request.modelSourceId;
				this._withdrawals.set(id, { provider: entry.request.provider, definitionKey: entry.definitionKey });
				this._stopDelivering(id);
			}
		}
	}

	/** The language model identifiers of the models the host has ready from this window's sources. */
	get servedModels(): ReadonlySet<string> {
		return this._servedModels;
	}

	/** Whether the host serves any of this window's sources, or is setting one up. */
	get serving(): boolean {
		return this._serving;
	}

	/** Whether the host has an agent that reads this window's sources, so it would serve models the user adds. */
	get takesSources(): boolean {
		return this._takesSources;
	}

	/** Whether the host declined the source's registration, or reported an error for it. */
	declines(source: IByokModelSource): boolean {
		return this._declinedGroups.has(groupKey(source.vendor, source.group));
	}

	protected override _onDidFindRegistered(existing: ModelSource, entry: IDesiredModelSource<IByokModelSource>): void {
		const pending = this._delivering.get(existing.id);
		if (pending && entry.source.gateway && pending.accountId !== entry.source.accountId) {
			this._stopDelivering(existing.id);
		}
		const rearm = this._rearm.delete(existing.id);
		const gateway = entry.source.gateway;
		const owned = holdsOwnCredential(existing, entry.source.accountId);
		if (gateway && owned) {
			gateway.acceptedId = existing.accountId;
		}
		this._deliverCredential(existing, entry, rearm && owned);
	}

	protected override _onWillRegister(id: string): void {
		this._stopDelivering(id);
		const source = this._getKnown(id)?.source;
		if (source?.gateway || source?.microsoftAccount) {
			this._rearm.add(id);
		}
	}

	protected override _onDidForget(id: string): void {
		this._rearm.delete(id);
		this._stopDelivering(id);
	}

	protected override _onDidSync(desired: ReadonlyMap<string, IDesiredModelSource<IByokModelSource>>, current: ReadonlyMap<string, ModelSource>): void {
		// Withdrawals carry no credentials and must revoke existing leases even on an unsealed relay.
		if (this._paused !== 'offline') {
			for (const [id, withdrawal] of this._withdrawals) {
				const existing = current.get(id);
				withdrawal.until ??= Date.now() + 60_000;
				if (desired.has(id) || Date.now() > withdrawal.until) {
					this._withdrawals.delete(id);
				} else if (existing && existing.provider === withdrawal.provider && existing.registration?.format === byokModelSourceFormat.format
					&& byokModelSourceFormat.getHostDefinitionKey(existing.registration.definition) === withdrawal.definitionKey) {
					// A reconnect can publish a pending registration again after the first removal.
					this._removeSource(id);
				}
			}
		}
		this._updateServedModels(desired, current);
	}

	private _stopDelivering(id: string): void {
		this._delivering.delete(id);
		this._renewals.deleteAndDispose(id);
	}

	private _updateServedModels(desired: ReadonlyMap<string, IDesiredModelSource<IByokModelSource>>, current: ReadonlyMap<string, ModelSource>): void {
		const served = new Set<string>();
		const declined = new Set<string>();
		let serving = false;
		for (const [id, entry] of desired) {
			const { source } = entry;
			const existing = current.get(id);
			if (!existing) {
				// This window registers it, unless the host declined it or another client removed it.
				const rejected = this._wasRejected(entry);
				if (rejected) {
					declined.add(groupKey(source.vendor, source.group));
				}
				serving ||= !rejected && !this._wasRemovedElsewhere(id);
			} else if (this._isSameModelSource(existing, entry)) {
				switch (existing.state.kind) {
					case ModelSourceStatus.Ready:
						for (const identifier of source.modelIdentifiers.values()) {
							served.add(identifier);
						}
						serving = true;
						break;
					case ModelSourceStatus.AuthRequired:
						serving ||= needsCredential(existing, source.accountId, accountId => this._delegate.wasReplaced(source, accountId));
						break;
					case ModelSourceStatus.Error:
						declined.add(groupKey(source.vendor, source.group));
						break;
					default:
						// The host is still setting it up.
						serving = true;
				}
			}
		}
		// The host lists its agents in its state, which may arrive or change after this window connected.
		const takesSources = !this._paused && acceptsModelSourceFormat(this._connection, BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT);
		if (serving !== this._serving || takesSources !== this._takesSources || !setEquals(served, this._servedModels) || !setEquals(declined, this._declinedGroups)) {
			this._servedModels = served;
			this._declinedGroups = declined;
			this._serving = serving;
			this._takesSources = takesSources;
			this._delegate.onDidChangeServedModels();
		}
	}

	/**
	 * Sends the group's key when the host needs it, as the source's state
	 * allows, or renews this window's credential that the host holds as a
	 * lease. Never sends a key the host reported as rejected, or one it holds
	 * from another window or device that the user didn't replace here, and only
	 * for a host definition that sends it nowhere this window's copy doesn't.
	 */
	private _deliverCredential(existing: ModelSource, entry: IDesiredModelSource<IByokModelSource>, renew = false): void {
		const { source } = entry;
		const resource = getByokEndpointsCredentialResource(source.definition)?.resource;
		const wanted = (modelSource: ModelSource) => renew
			? holdsOwnCredential(modelSource, source.accountId)
			: needsCredential(modelSource, source.accountId, accountId => this._delegate.wasReplaced(source, accountId));
		if (resource === undefined || this._delivering.has(existing.id) || !wanted(existing) || !this._canSendKey(existing, entry)) {
			return;
		}
		const delivery = { accountId: source.accountId };
		this._delivering.set(existing.id, delivery);
		this._renewals.deleteAndDispose(existing.id);
		const isCurrent = () => !this._store.isDisposed && this._delivering.get(existing.id) === delivery;
		this._delegate.resolveCredential(source).then(async credential => {
			// A credential that changed or was unreadable while it was read is asked for again on the next state change.
			if (!isCurrent() || !credential) {
				return;
			}
			// Another client may have changed the source, or revoked its key, while the key was read.
			const latest = this._getCurrentModelSource(existing.id);
			if (!latest || !this._canSendKey(latest, entry) || !wanted(latest)) {
				return;
			}
			let tokenDigest: string | undefined;
			if (source.gateway) {
				const digest = new StringSHA1();
				digest.update(credential.token);
				tokenDigest = digest.digest();
				if (latest.state.kind === ModelSourceStatus.AuthRequired && latest.state.reason === ModelSourceAuthRequiredReason.Rejected
					&& source.gateway.lastTokenDigest === tokenDigest) {
					return;
				}
			}
			const result = await this._connection.authenticate({
				resource,
				token: credential.token,
				...(credential.expiresIn !== undefined ? { expiresIn: credential.expiresIn } : {}),
				...(source.accountId !== undefined ? { accountId: source.accountId } : {}),
				target: { kind: AuthenticateTargetKind.ModelSource, modelSourceId: existing.id },
			}, {
				// This window's own registration, rather than the host's reported copy, which a relay could have changed.
				provider: entry.request.provider, registration: entry.request.registration,
			});
			if (!result.authenticated) {
				throw new Error(localize('modelGateway.denied', "The agent host did not accept the model credential."));
			}
			if (source.gateway && isCurrent()) {
				source.gateway.acceptedId = source.accountId;
				source.gateway.lastTokenDigest = tokenDigest;
			}
			// Renewed well before the lease ends. A lease that ends anyway, such as while the window sleeps, is reported as expired.
			if (credential.expiresIn !== undefined && isCurrent()) {
				this._renewals.set(existing.id, disposableTimeout(() => this._renew(existing.id), credential.expiresIn * 750));
			}
		}).catch(error => {
			if (isCurrent()) {
				this._logService.warn(`[AgentHostModelSourceRegistrar] Failed to deliver the API key of the BYOK provider group ${existing.displayName}: ${toErrorMessage(error)}`);
			}
		}).finally(() => {
			// The host reports the source's new state before it answers, so the next sync delivers again only if it still needs the key.
			if (isCurrent()) {
				this._delivering.delete(existing.id);
			}
		});
	}

	private _renew(id: string): void {
		this._renewals.deleteAndDispose(id);
		const existing = this._getCurrentModelSource(id);
		const entry = this._getKnown(id);
		if (existing && entry) {
			this._deliverCredential(existing, entry, true);
		}
	}

	/**
	 * Whether this window may send its key for the host's copy of a source: the
	 * same agent, format, and definition as this window's, so the key reaches no
	 * endpoint this window's copy doesn't send it to, and the same credential
	 * resource.
	 */
	private _canSendKey(existing: ModelSource, entry: IDesiredModelSource<IByokModelSource>): boolean {
		const resource = getByokEndpointsCredentialResource(entry.source.definition)?.resource;
		return (!entry.source.gateway || entry.source.gateway.sessionId !== undefined)
			&& !this._paused && canSendCredentials(this._connection) && this._connection.connectionAvailable?.get() !== false
			&& resource !== undefined && this._isSameModelSource(existing, entry) && existing.credentialResource?.resource === resource;
	}
}

/**
 * Whether the host needs this window's key, named `accountId`. `wasReplaced`
 * tells whether the user replaced the key the host's `accountId` names.
 */
function needsCredential(existing: ModelSource, accountId: string | undefined, wasReplaced: (accountId: string) => boolean): boolean {
	const held = existing.accountId;
	// The host has a key the user replaced here. A key that merely differs, from another window or device, stays.
	const holdsReplacedKey = held !== undefined && held !== accountId && wasReplaced(held);
	switch (existing.state?.kind) {
		case ModelSourceStatus.Starting:
		case ModelSourceStatus.Ready:
			return holdsReplacedKey;
		case ModelSourceStatus.AuthRequired:
			switch (existing.state.reason) {
				case ModelSourceAuthRequiredReason.Required:
				case ModelSourceAuthRequiredReason.Expired:
					return true;
				case ModelSourceAuthRequiredReason.Rejected:
					// Only a different key, never the one the endpoint refused.
					return held !== accountId;
				default:
					// A revoked key is replaced only by the user's action.
					return holdsReplacedKey;
			}
		default:
			return false;
	}
}

/** Whether the host uses this window's credential, named `accountId`, and would keep using a renewal of it. */
function holdsOwnCredential(existing: ModelSource, accountId: string | undefined): boolean {
	return accountId !== undefined && existing.accountId === accountId
		&& (existing.state.kind === ModelSourceStatus.Ready || existing.state.kind === ModelSourceStatus.Starting);
}
