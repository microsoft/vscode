/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../../base/common/async.js';
import { decodeBase64 } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { hash } from '../../../../../../base/common/hash.js';
import { Disposable, DisposableMap } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { AgentHostByokDirectEndpointsSettingId, AgentHostByokModelsEnabledSettingId, type IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService, type IAgentHostConnectionInfo } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { CUSTOM_ENDPOINT_BYOK_VENDOR, findCustomEndpointModelSettings, resolveCustomEndpointRuntimeEndpoint, type CustomEndpointRuntimeEndpointResolution, type ICustomEndpointModelSettings } from '../../../../../../platform/agentHost/common/byokCustomEndpoint.js';
import { ANTHROPIC_BYOK_ENDPOINT, GEMINI_BYOK_ENDPOINT, getGeminiByokModelId, getOllamaByokEndpoint, getOpenAIByokEndpoint, OPENROUTER_ANTHROPIC_BYOK_ENDPOINT, OPENROUTER_BYOK_ENDPOINT, resolveAzureRuntimeEndpoint, resolveCustomOAIRuntimeEndpoint, XAI_BYOK_ENDPOINT } from '../../../../../../platform/agentHost/common/byokVendorEndpoints.js';
import { BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, MAX_BYOK_ENDPOINTS_MODELS, getByokEndpointsCredentialResource, getByokEndpointsDefinitionKey, getByokModelSourceId, isByokModelSourceId, parseByokModelSourceId, readByokEndpointsDefinition, type IByokEndpoint, type IByokEndpointModel, type IByokEndpointsDefinition } from '../../../../../../platform/agentHost/common/byokModelSource.js';
import { ModelSourceAuthRequiredReason, ModelSourceRetentionPolicy, ModelSourceStatus, type ModelSource, type RootState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import type { RootModelSourceRegisterRequestedAction } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { AuthenticateTargetKind } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { ROOT_STATE_URI } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { logSettingExperimentTrigger } from '../../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IAuthenticationAccessService } from '../../../../../services/authentication/browser/authenticationAccessService.js';
import { IAuthenticationExtensionsService, IAuthenticationService, type AuthenticationSessionAccount } from '../../../../../services/authentication/common/authentication.js';
import { ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { getLanguageModelSecretStorageKey, getModelContextWindowTotal, ILanguageModelsService, type ILanguageModelChatMetadata } from '../../../common/languageModels.js';
import { ILanguageModelsConfigurationService, type ILanguageModelsProviderGroup } from '../../../common/languageModelsConfiguration.js';

// #region Served models

export const IAgentHostModelSourceStatusService = createDecorator<IAgentHostModelSourceStatusService>('agentHostModelSourceStatusService');

/**
 * Which agent hosts serve BYOK models directly from this window's model sources,
 * so the window's BYOK bridge stops listing them, and a remote session doesn't
 * warn that they're missing.
 */
export interface IAgentHostModelSourceStatusService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** The language model identifiers of the models the local agent host serves directly. */
	readonly locallyServedModels: ReadonlySet<string>;
	/** The identifiers the given agent host serves directly or is setting up. */
	getServingModels(authority: string): ReadonlySet<string> | undefined;
	setServedModels(locallyServedModels: ReadonlySet<string>, servingModels: ReadonlyMap<string, ReadonlySet<string>>): void;
}

export class AgentHostModelSourceStatusService extends Disposable implements IAgentHostModelSourceStatusService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private _locallyServedModels: ReadonlySet<string> = new Set();
	private _servingModels: ReadonlyMap<string, ReadonlySet<string>> = new Map();

	get locallyServedModels(): ReadonlySet<string> {
		return this._locallyServedModels;
	}

	getServingModels(authority: string): ReadonlySet<string> | undefined {
		return this._servingModels.get(authority);
	}

	setServedModels(locallyServedModels: ReadonlySet<string>, servingModels: ReadonlyMap<string, ReadonlySet<string>>): void {
		const hasSameServingModels = servingModels.size === this._servingModels.size && [...servingModels].every(([authority, models]) => {
			const previous = this._servingModels.get(authority);
			return previous !== undefined && setEquals(models, previous);
		});
		if (!setEquals(locallyServedModels, this._locallyServedModels) || !hasSameServingModels) {
			this._locallyServedModels = locallyServedModels;
			this._servingModels = servingModels;
			this._onDidChange.fire();
		}
	}
}

function setEquals(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	return a.size === b.size && [...a].every(value => b.has(value));
}

// #endregion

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
	/** The language model identifiers of {@link definition}'s models, by model id. */
	readonly modelIdentifiers: ReadonlyMap<string, string>;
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

/** The sources with only the models a remote agent host can reach. */
function getRemoteSources(sources: readonly IByokModelSource[]): IByokModelSource[] {
	return sources.flatMap(source => {
		const models = source.definition.models.filter(model => isReachableFromRemoteAgentHost(model.endpoint.baseUrl));
		if (!models.length) {
			return [];
		}
		const definition = { ...source.definition, models };
		return [{ ...source, definition, definitionKey: getByokEndpointsDefinitionKey(definition) }];
	});
}

/** Maps one vendor's provider groups to model sources. */
interface IByokVendorModelSources {
	readonly vendor: string;
	/** Whether the vendor's requests need the group's key; a group without one keeps using the bridge. */
	readonly requiresKey: boolean;
	/** Whether a group without a key signs in with the user's Microsoft account instead. */
	readonly signsInWithoutKey?: boolean;
	/**
	 * The endpoint the runtime calls a model at to send the same requests as the
	 * vendor's provider in the extension, with the capabilities to advertise, or
	 * why it can't and the model keeps using the bridge. `signsIn` says whether
	 * the group's credential is a Microsoft account's token.
	 */
	resolve(group: ILanguageModelsProviderGroup, metadata: ILanguageModelChatMetadata, signsIn: boolean): IByokVendorModelResolution;
}

type IByokVendorModelResolution =
	| { readonly endpoint: IByokEndpoint; readonly modelId?: string; readonly toolCalling?: unknown; readonly vision?: unknown; readonly bridgeReason?: undefined }
	| { readonly endpoint?: undefined; readonly bridgeReason: string };

/** Resolves a model configured in the group's `models`, by the URL rules of the vendor's provider. */
function resolveConfiguredModel(group: ILanguageModelsProviderGroup, metadata: ILanguageModelChatMetadata, resolveEndpoint: (settings: ICustomEndpointModelSettings) => CustomEndpointRuntimeEndpointResolution): IByokVendorModelResolution {
	const settings = findCustomEndpointModelSettings(group, metadata.id);
	if (!settings) {
		return { bridgeReason: 'notConfigured' };
	}
	const resolution = resolveEndpoint(settings);
	return resolution.endpoint ? { endpoint: resolution.endpoint, toolCalling: settings.toolCalling, vision: settings.vision } : resolution;
}

/** Resolves a model the vendor's provider lists itself, at the vendor's fixed endpoint. */
function resolveListedModel(endpoint: IByokEndpoint, metadata: ILanguageModelChatMetadata, modelId?: string): IByokVendorModelResolution {
	return { endpoint, ...(modelId !== undefined ? { modelId } : {}), toolCalling: metadata.capabilities?.toolCalling, vision: metadata.capabilities?.vision };
}

/** The reasoning efforts a model offers, from its configuration schema. */
function getReasoningEfforts(metadata: ILanguageModelChatMetadata): string[] | undefined {
	return metadata.configurationSchema?.properties?.reasoningEffort?.enum?.filter((value): value is string => typeof value === 'string');
}

/**
 * The vendors whose provider groups are registered as model sources, and the
 * API format the runtime calls their models in. The runtime applies its own
 * request settings, such as thinking budgets and output caps.
 */
const byokVendorModelSources: readonly IByokVendorModelSources[] = [
	{ vendor: CUSTOM_ENDPOINT_BYOK_VENDOR, requiresKey: false, resolve: (group, metadata) => resolveConfiguredModel(group, metadata, resolveCustomEndpointRuntimeEndpoint) },
	{ vendor: 'customoai', requiresKey: false, resolve: (group, metadata) => resolveConfiguredModel(group, metadata, resolveCustomOAIRuntimeEndpoint) },
	{ vendor: 'azure', requiresKey: true, signsInWithoutKey: true, resolve: (group, metadata, signsIn) => resolveConfiguredModel(group, metadata, settings => resolveAzureRuntimeEndpoint(metadata.id, settings, signsIn)) },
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
function toByokEndpointModel(identifier: string, metadata: ILanguageModelChatMetadata, resolution: Extract<IByokVendorModelResolution, { readonly endpoint: IByokEndpoint }>): IByokEndpointModel | undefined {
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
 * The window's BYOK provider groups as model sources. A group whose key is
 * written into the settings file is left out, since only keys in secret storage
 * are forwarded. A group that signs in with a Microsoft account instead is left
 * out without `microsoftAccount`. While a vendor's provider is (re)starting and
 * hasn't listed its models, or failed to list a group's models, the sources from
 * `previous` are kept if their group's credential is unchanged, so an extension
 * host restart or a network error doesn't withdraw them.
 */
export function getByokModelSources(languageModelsService: ILanguageModelsService, languageModelsConfigurationService: ILanguageModelsConfigurationService, logService: ILogService, previous: readonly IByokModelSource[] = [], microsoftAccount?: AuthenticationSessionAccount): IByokModelSource[] {
	const configuredGroups = languageModelsConfigurationService.getLanguageModelsProviderGroups();
	const keepPrevious = (vendor: string, group?: string) => previous.filter(source => source.vendor === vendor && (group === undefined || source.group === group)
		&& configuredGroups.some(candidate => candidate.vendor === vendor && candidate.name === source.group && getAccountId(candidate, microsoftAccount) === source.accountId));
	const sources: IByokModelSource[] = [];
	for (const vendorSources of byokVendorModelSources) {
		const { vendor } = vendorSources;
		if (!languageModelsService.hasResolvedVendor(vendor)) {
			sources.push(...keepPrevious(vendor));
			continue;
		}
		for (const { group, modelIdentifiers, status } of languageModelsService.getLanguageModelGroups(vendor)) {
			// The configuration file has the group's current settings, including a replaced key.
			const configured = group && configuredGroups.find(candidate => candidate.vendor === vendor && candidate.name === group.name);
			if (!configured) {
				continue;
			}
			if (status?.severity === Severity.Error) {
				sources.push(...keepPrevious(vendor, configured.name));
				continue;
			}
			const secretKey = getLanguageModelSecretStorageKey(configured.apiKey);
			const signsIn = signsInWithMicrosoft(configured);
			if (signsIn && !microsoftAccount) {
				logService.trace(`[AgentHostModelSourceRegistrar] The ${vendor} group ${configured.name} keeps using the bridge: the Copilot extension hasn't signed in to Azure with a Microsoft account`);
				continue;
			}
			if (!signsIn && (configured.apiKey !== undefined || vendorSources.requiresKey) && !secretKey) {
				logService.trace(`[AgentHostModelSourceRegistrar] The ${vendor} group ${configured.name} keeps using the bridge: its API key is not in secret storage`);
				continue;
			}
			const models: IByokEndpointModel[] = [];
			const identifiers = new Map<string, string>();
			for (const identifier of modelIdentifiers) {
				const metadata = languageModelsService.lookupLanguageModel(identifier);
				if (!metadata) {
					continue;
				}
				const resolution = vendorSources.resolve(configured, metadata, signsIn);
				// Without a credential, the runtime would authenticate Azure requests with the machine's Azure identity.
				const model = resolution.endpoint && (secretKey || signsIn || resolution.endpoint.type !== 'azure') ? toByokEndpointModel(identifier, metadata, resolution) : undefined;
				// Models past the most a definition holds keep using the bridge, in the order the provider lists them.
				if (model && !identifiers.has(model.id) && models.length < MAX_BYOK_ENDPOINTS_MODELS) {
					models.push(model);
					identifiers.set(model.id, identifier);
				} else {
					logService.trace(`[AgentHostModelSourceRegistrar] ${identifier} keeps using the bridge: ${!model ? resolution.bridgeReason ?? 'unsupported' : identifiers.has(model.id) ? 'duplicate' : 'tooManyModels'}`);
				}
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

/**
 * Whether a remote agent host can reach `baseUrl` as this window means it: an
 * https URL on a public name or address. A loopback, private, or single-label
 * host would resolve on the agent host's machine or network instead.
 */
export function isReachableFromRemoteAgentHost(baseUrl: string): boolean {
	let url: URL;
	try {
		url = new URL(baseUrl);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:') {
		return false;
	}
	const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
	if (host.includes(':')) {
		return !(host === '::' || host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:'));
	}
	const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
	if (ipv4) {
		const first = Number(ipv4[1]);
		const second = Number(ipv4[2]);
		return !(first === 0 || first === 10 || first === 127 || (first === 100 && second >= 64 && second <= 127) || (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168));
	}
	return host.includes('.') && !/(^|\.)(localhost|local|internal|home\.arpa)$/.test(host);
}

// #endregion

const REMOTE_HOST_CONSENT_STORAGE_KEY = 'chat.agentHost.byokModelSources.remoteHosts';

/** The provider and scope of the tokens the Copilot extension's Azure provider signs in with when a group has no key. */
const MICROSOFT_AUTHENTICATION_PROVIDER = 'microsoft';
const AZURE_COGNITIVE_SERVICES_SCOPE = 'https://cognitiveservices.azure.com/.default';
/** How long before a Microsoft access token expires the host stops using it. */
const MICROSOFT_TOKEN_EXPIRY_MARGIN_SECONDS = 120;
/** The lease of a token whose expiry can't be read: shorter than any token the Microsoft provider returns is still valid for. */
const MICROSOFT_TOKEN_FALLBACK_LEASE_SECONDS = 240;

/** For how many seconds the host may use a Microsoft access token: until shortly before its `exp` claim. */
function getMicrosoftAccessTokenLease(accessToken: string): number {
	let exp: unknown;
	try {
		// Reading a property of any other JSON value gives `undefined`.
		const payload: { readonly exp?: unknown } | null = JSON.parse(decodeBase64(accessToken.split('.')[1] ?? '').toString());
		exp = payload?.exp;
	} catch {
		exp = undefined;
	}
	if (typeof exp !== 'number' || !Number.isFinite(exp)) {
		return MICROSOFT_TOKEN_FALLBACK_LEASE_SECONDS;
	}
	return Math.max(30, Math.floor(exp - Date.now() / 1000) - MICROSOFT_TOKEN_EXPIRY_MARGIN_SECONDS);
}

/** Whether this window may register model sources with a connection, once the user decided. */
const enum HostConsent {
	Allowed,
	Denied,
	Undecided,
}

/** A key for a provider group, unique across vendors. */
function groupKey(vendor: string, group: string): string {
	return JSON.stringify([vendor, group]);
}

/**
 * Registers the window's BYOK provider groups with every connected agent host
 * whose agent reads {@link BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT}, and delivers
 * each group's API key when the host asks for it. A group that signs in with
 * the user's Microsoft account instead gets that account's access token, as a
 * lease the window renews. The host's agent then calls the endpoints directly.
 * Models the runtime can't call the way the vendor's own provider does are left
 * out, and keep using the window's bridge.
 *
 * Every window and device that has a group configured registers the same
 * source, by the group's ID and its definition. A window removes a
 * source only when the user removes it from the configuration.
 *
 * A remote agent host is used only after the user allows it, and only with
 * endpoints it can reach the same way this machine does. Relayed connections are
 * never used, since a relay could read the keys.
 */
export class AgentHostModelSourceRegistrar extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostModelSourceRegistrar';

	private readonly _connections = this._register(new DisposableMap<IAgentConnection, ConnectionModelSourceRegistrar>());
	private readonly _prompted = new Set<string>();
	private _sources: readonly IByokModelSource[] = [];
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

	constructor(
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ILanguageModelsConfigurationService private readonly _languageModelsConfigurationService: ILanguageModelsConfigurationService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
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
			onDidChangeSettings,
		)(() => this._update()));
		// A refreshed token changes neither the accounts nor the choice between them.
		this._register(Event.any<unknown>(
			onDidChangeSettings,
			Event.filter(this._authenticationService.onDidChangeSessions, ({ providerId, event }) => providerId === MICROSOFT_AUTHENTICATION_PROVIDER && !!(event.added?.length || event.removed?.length)),
			Event.filter(this._authenticationExtensionsService.onDidChangeAccountPreference, ({ providerId }) => providerId === MICROSOFT_AUTHENTICATION_PROVIDER),
		)(() => this._updateMicrosoftAccount()));
		this._register(this._connectionsService.onDidChangeConnections(() => this._updateConnections()));
		this._languageModelsConfigurationService.whenReady.then(() => {
			this._configurationReady = true;
			this._update();
			this._updateMicrosoftAccount();
		});
		this._update();
	}

	private _update(): void {
		const enabled = areByokModelSourcesEnabled(this._configurationService, this._chatEntitlementService);
		const previous = this._sources;
		this._sources = enabled ? getByokModelSources(this._languageModelsService, this._languageModelsConfigurationService, this._logService, previous, this._microsoftAccount) : [];
		this._candidateSources = !this._experimentTriggerLogged && this._configurationReady && couldEnableByokModelSources(this._configurationService, this._chatEntitlementService)
			? getByokModelSources(this._languageModelsService, this._languageModelsConfigurationService, new NullLogService(), [], ANY_MICROSOFT_ACCOUNT)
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
		const live = new Map(this._connectionsService.connections.flatMap(info => info.connection ? [[info.connection, info] as const] : []));
		for (const connection of [...this._connections.keys()]) {
			if (!live.has(connection)) {
				this._connections.deleteAndDispose(connection);
			}
		}
		const allowed = areByokModelSourcesAllowed(this._configurationService, this._chatEntitlementService);
		for (const [connection, info] of live) {
			const kind = connection.clientConnectionKind;
			// A relay sees what passes through it, and an unknown connection may be one.
			if (kind === AgentHostClientConnectionKind.WebPubSub || kind === AgentHostClientConnectionKind.MissionControl || kind === AgentHostClientConnectionKind.Unknown) {
				continue;
			}
			let registrar = this._connections.get(connection);
			if (!registrar) {
				registrar = new ConnectionModelSourceRegistrar(connection, {
					resolveCredential: source => this._resolveCredential(source),
					wasReplaced: (source, accountId) => this._replacedAccountIds.get(groupKey(source.vendor, source.group))?.has(accountId) === true,
					onDidChangeServedModels: () => this._publishServedModels(),
				}, this._logService);
				this._connections.set(connection, registrar);
			}
			const isLocal = kind === AgentHostClientConnectionKind.Local;
			this._logExperimentTrigger(isLocal);
			const sources = isLocal ? this._sources : getRemoteSources(this._sources);
			const consent = isLocal || !sources.length ? HostConsent.Allowed : this._consentFor(info);
			if (consent === HostConsent.Undecided) {
				this._askConsent(info);
			}
			registrar.update({
				sources: consent === HostConsent.Allowed ? sources : consent === HostConsent.Denied ? [] : undefined,
				// Only this installation's windows use the local host, and the policy and setting are theirs too.
				removeAll: isLocal && !allowed,
				removedGroups: consent === HostConsent.Allowed ? removedGroups : new Set(),
			});
		}
		this._publishServedModels();
	}

	/**
	 * Logs the trigger of the setting's experiment once a connection would get some of this window's groups if the
	 * setting were on: before it changes anything, such as asking for consent or registering, and the same way in
	 * every arm.
	 */
	private _logExperimentTrigger(isLocal: boolean): void {
		if (!this._experimentTriggerLogged && (isLocal ? this._candidateSources : getRemoteSources(this._candidateSources)).length) {
			this._experimentTriggerLogged = true;
			this._candidateSources = [];
			logSettingExperimentTrigger(this._telemetryService, AgentHostByokDirectEndpointsSettingId);
		}
	}

	private _publishServedModels(): void {
		const locallyServed = new Set<string>();
		const servingModels = new Map<string, ReadonlySet<string>>();
		for (const info of this._connectionsService.connections) {
			const registrar = info.connection && this._connections.get(info.connection);
			if (!registrar) {
				continue;
			}
			if (registrar.servingModels.size) {
				servingModels.set(info.authority, registrar.servingModels);
			}
			if (info.connection?.clientConnectionKind === AgentHostClientConnectionKind.Local) {
				for (const model of registrar.servedModels) {
					locallyServed.add(model);
				}
			}
		}
		this._statusService.setServedModels(locallyServed, servingModels);
	}

	/** Identifies the machine of a remote agent host, for the user's decision. */
	private _hostKey(info: IAgentHostConnectionInfo): string {
		return info.address ?? `${this._environmentService.remoteAuthority ?? ''}#${info.authority}`;
	}

	private _consentFor(info: IAgentHostConnectionInfo): HostConsent {
		const decision = this._readConsent()[this._hostKey(info)];
		return decision === true ? HostConsent.Allowed : decision === false ? HostConsent.Denied : HostConsent.Undecided;
	}

	private _readConsent(): Record<string, boolean> {
		try {
			const value: unknown = JSON.parse(this._storageService.get(REMOTE_HOST_CONSENT_STORAGE_KEY, StorageScope.APPLICATION, '{}'));
			return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean')) : {};
		} catch {
			return {};
		}
	}

	private _askConsent(info: IAgentHostConnectionInfo): void {
		const key = this._hostKey(info);
		if (this._prompted.has(key)) {
			return;
		}
		this._prompted.add(key);
		const decide = (allowed: boolean) => {
			this._storageService.store(REMOTE_HOST_CONSENT_STORAGE_KEY, JSON.stringify({ ...this._readConsent(), [key]: allowed }), StorageScope.APPLICATION, StorageTarget.MACHINE);
			this._updateConnections();
		};
		this._notificationService.prompt(
			Severity.Info,
			localize('agentHostModelSources.remoteConsent', "Allow the agent host {0} to call your language model providers directly? It receives the API keys of your providers, and Microsoft sign-in tokens for Azure providers without a key.", info.name),
			[
				{ label: localize('agentHostModelSources.allow', "Allow"), run: () => decide(true) },
				{ label: localize('agentHostModelSources.deny', "Don't Allow"), run: () => decide(false) },
			],
			{ sticky: true },
		);
	}

	/** The group's current API key, or its Microsoft account's token, if the window may still deliver it. */
	private async _resolveCredential(source: IByokModelSource): Promise<IModelSourceCredential | undefined> {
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
		const token = sessions.find(session => session.account.id === account.id)?.accessToken;
		return token ? { token, expiresIn: getMicrosoftAccessTokenLease(token) } : undefined;
	}
}

/** A source's credential: an API key, or a sign-in token the host may use for `expiresIn` seconds. */
interface IModelSourceCredential {
	readonly token: string;
	readonly expiresIn?: number;
}

interface IDesiredModelSource {
	/** The request that registers the source. */
	readonly request: RootModelSourceRegisterRequestedAction;
	readonly source: IByokModelSource;
}

interface IConnectionModelSourceUpdate {
	/** The sources to register, or `undefined` until the user decides whether this host may have them. */
	readonly sources: readonly IByokModelSource[] | undefined;
	/** Whether to remove every BYOK model source, because no window of the user may register any. */
	readonly removeAll: boolean;
	/** The groups, by {@link groupKey}, that the user just removed from the configuration. */
	readonly removedGroups: ReadonlySet<string>;
}

interface IConnectionModelSourceDelegate {
	resolveCredential(source: IByokModelSource): Promise<IModelSourceCredential | undefined>;
	/** Whether `accountId` names a key of the group the user replaced. */
	wasReplaced(source: IByokModelSource, accountId: string): boolean;
	onDidChangeServedModels(): void;
}

/** The model sources and credential deliveries of this window on one agent host connection. */
class ConnectionModelSourceRegistrar extends Disposable {

	/** This window's copy of each source it registered, or found registered differently, so a local change can be told apart. */
	private readonly _known = new Map<string, IDesiredModelSource>();
	/**
	 * The definition key of each source this window registered, or registered again, since it connected or last
	 * reconnected. Another client's update makes that client the only contributor, so this window registers again
	 * once the host has its definition.
	 */
	private readonly _contributed = new Map<string, string>();
	/** Sources another client removed after this window registered them. Not added back until a reconnect or a local change. */
	private readonly _removedElsewhere = new Set<string>();
	/** The definition key of each source the host declined; not registered again until it changes. */
	private readonly _rejected = new Map<string, string>();
	/**
	 * Sources this window asked to register until the host both confirms the request and publishes the source.
	 * A host may confirm first: a confirmed request is the one in {@link _contributed}.
	 */
	private readonly _inFlight = new Set<string>();
	/** Removals this window dispatched whose echo hasn't arrived. */
	private readonly _removing = new Set<string>();
	/** The delivery of each source's key in progress, until it is sent or given up. */
	private readonly _delivering = new Map<string, object>();
	/** The renewal of each source's credential that the host holds as a lease, before the lease ends. */
	private readonly _renewals = this._register(new DisposableMap<string>());
	private _sources: readonly IByokModelSource[] | undefined;
	private _removeAll = false;
	private _servedModels: ReadonlySet<string> = new Set();
	private _servingModels: ReadonlySet<string> = new Set();

	constructor(
		private readonly _connection: IAgentConnection,
		private readonly _delegate: IConnectionModelSourceDelegate,
		private readonly _logService: ILogService,
	) {
		super();
		this._register(this._connection.rootState.onDidChange(() => this._sync()));
		// A snapshot follows connecting and every reconnect, when a client registers its sources again to be counted.
		if (this._connection.rootState.onDidApplySnapshot) {
			this._register(this._connection.rootState.onDidApplySnapshot(() => {
				// A confirmed request whose source the snapshot lacks is registered again.
				for (const id of this._contributed.keys()) {
					this._inFlight.delete(id);
				}
				this._contributed.clear();
				this._removedElsewhere.clear();
				this._sync();
			}));
		}
	}

	/** The language model identifiers of the models the host has ready from this window's sources. */
	get servedModels(): ReadonlySet<string> {
		return this._servedModels;
	}

	/** The identifiers the host has ready or is setting up from this window's sources. */
	get servingModels(): ReadonlySet<string> {
		return this._servingModels;
	}

	update({ sources, removeAll, removedGroups }: IConnectionModelSourceUpdate): void {
		this._sources = sources;
		this._removeAll = removeAll;
		this._removeGroups(removedGroups);
		this._sync();
	}

	/** Removes, for every client, the sources of groups the user removed from the configuration. */
	private _removeGroups(removedGroups: ReadonlySet<string>): void {
		const root = this._connection.rootState.value;
		if (!removedGroups.size || !root || root instanceof Error) {
			return;
		}
		for (const modelSource of root.modelSources ?? []) {
			const parsed = parseByokModelSourceId(modelSource.id);
			if (parsed && removedGroups.has(groupKey(parsed.vendor, parsed.group))) {
				this._remove(modelSource.id);
			}
		}
	}

	private _remove(id: string): void {
		if (this._removing.has(id)) {
			return;
		}
		this._forget(id);
		this._removing.add(id);
		this._connection.dispatch(ROOT_STATE_URI, { type: ActionType.RootModelSourceRemoved, modelSourceId: id });
	}

	private _sync(): void {
		const root = this._connection.rootState.value;
		if (!root || root instanceof Error || this._store.isDisposed) {
			return;
		}
		const current = new Map((root.modelSources ?? []).map(modelSource => [modelSource.id, modelSource]));
		for (const id of [...this._removing]) {
			if (!current.has(id)) {
				this._removing.delete(id);
			}
		}
		for (const id of [...this._inFlight]) {
			if (this._contributed.has(id) && current.has(id)) {
				this._inFlight.delete(id);
			}
		}
		for (const [id, definitionKey] of [...this._contributed]) {
			const existing = current.get(id);
			if (this._inFlight.has(id) || (existing && getDefinitionKey(existing) === definitionKey)) {
				continue;
			}
			this._contributed.delete(id);
			if (!existing) {
				this._removedElsewhere.add(id);
			}
		}
		if (this._removeAll) {
			for (const id of current.keys()) {
				if (isByokModelSourceId(id)) {
					this._remove(id);
				}
			}
		}
		if (!this._sources) {
			this._updateServedModels(new Map(), current);
			return;
		}
		const desired = this._desiredModelSources(root, this._sources);
		for (const id of [...this._known.keys()]) {
			if (!desired.has(id)) {
				this._forget(id);
			}
		}
		for (const [id, entry] of desired) {
			const { definitionKey } = entry.source;
			if (this._rejected.get(id) === definitionKey || this._inFlight.has(id) || this._removing.has(id)) {
				continue;
			}
			const existing = current.get(id);
			const known = this._known.get(id);
			const changedLocally = known !== undefined && (known.request.provider !== entry.request.provider || known.source.definitionKey !== definitionKey);
			if (!existing) {
				// Another client removed it: add it back only after a reconnect, or when the user changes it here.
				if (this._removedElsewhere.has(id) && !changedLocally) {
					continue;
				}
				this._dispatchModelSource(entry);
				continue;
			}
			if (!isSameModelSource(existing, entry)) {
				// Another client has a different definition. Replacing it here, unless the user changed the source here,
				// would make the two replace each other's indefinitely.
				if (changedLocally) {
					this._dispatchModelSource(entry);
				} else if (!known) {
					this._known.set(id, entry);
				}
				continue;
			}
			// Registering the unchanged source again keeps its status and key, and counts this window as a contributor.
			if (this._contributed.get(id) !== definitionKey) {
				this._dispatchModelSource(entry);
				continue;
			}
			this._known.set(id, entry);
			this._deliverCredential(existing, entry);
		}
		this._updateServedModels(desired, current);
	}

	private _forget(id: string): void {
		this._known.delete(id);
		this._contributed.delete(id);
		this._removedElsewhere.delete(id);
		this._rejected.delete(id);
		this._inFlight.delete(id);
		this._delivering.delete(id);
		this._renewals.deleteAndDispose(id);
	}

	private _updateServedModels(desired: ReadonlyMap<string, IDesiredModelSource>, current: ReadonlyMap<string, ModelSource>): void {
		const served = new Set<string>();
		const serving = new Set<string>();
		for (const [id, entry] of desired) {
			const { source } = entry;
			const existing = current.get(id);
			let isServing = false;
			if (!existing) {
				// This window registers it, unless the host declined it or another client removed it.
				isServing = this._rejected.get(id) !== source.definitionKey && !this._removedElsewhere.has(id);
			} else if (isSameModelSource(existing, entry)) {
				switch (existing.state.kind) {
					case ModelSourceStatus.Ready:
						isServing = true;
						break;
					case ModelSourceStatus.AuthRequired:
						isServing = needsCredential(existing, source.accountId, accountId => this._delegate.wasReplaced(source, accountId));
						break;
					case ModelSourceStatus.Error:
						break;
					default:
						// The host is still setting it up.
						isServing = true;
				}
			}
			if (isServing) {
				for (const model of source.definition.models) {
					const identifier = source.modelIdentifiers.get(model.id);
					if (identifier !== undefined) {
						serving.add(identifier);
						if (existing?.state.kind === ModelSourceStatus.Ready) {
							served.add(identifier);
						}
					}
				}
			}
		}
		if (!setEquals(serving, this._servingModels) || !setEquals(served, this._servedModels)) {
			this._servedModels = served;
			this._servingModels = serving;
			this._delegate.onDidChangeServedModels();
		}
	}

	private _desiredModelSources(root: RootState, sources: readonly IByokModelSource[]): Map<string, IDesiredModelSource> {
		const desired = new Map<string, IDesiredModelSource>();
		// The local host is shared by this user's windows, so its sources outlive the window that registered them.
		const retention = this._connection.clientConnectionKind === AgentHostClientConnectionKind.Local ? ModelSourceRetentionPolicy.Host : ModelSourceRetentionPolicy.ContributingClient;
		for (const agent of root.agents) {
			if (!agent.capabilities?.modelSourceRegistration?.formats.some(info => info.format === BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT)) {
				continue;
			}
			for (const source of sources) {
				const id = getByokModelSourceId(agent.provider, source);
				desired.set(id, {
					source,
					request: {
						type: ActionType.RootModelSourceRegisterRequested,
						modelSourceId: id,
						provider: agent.provider,
						displayName: source.group,
						registration: { format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, definition: source.definition },
						retention,
					},
				});
			}
		}
		return desired;
	}

	private _dispatchModelSource(entry: IDesiredModelSource): void {
		const { request, source } = entry;
		const id = request.modelSourceId;
		this._known.set(id, entry);
		this._removedElsewhere.delete(id);
		this._contributed.delete(id);
		this._delivering.delete(id);
		this._renewals.deleteAndDispose(id);
		this._inFlight.add(id);
		const isCurrent = () => this._known.get(id) === entry;
		this._connection.dispatchConfirmed(ROOT_STATE_URI, this._connection.rootState, request, CancellationToken.None).then(envelope => {
			if (!isCurrent()) {
				return;
			}
			if (envelope.rejectionReason) {
				this._logService.warn(`[AgentHostModelSourceRegistrar] The agent host declined the BYOK provider group ${request.displayName}: ${envelope.rejectionReason}`);
				this._inFlight.delete(id);
				this._rejected.set(id, source.definitionKey);
			} else {
				// The request stays in flight until the host publishes the source, if it hasn't yet.
				this._contributed.set(id, source.definitionKey);
			}
			this._sync();
		}, error => {
			if (isCurrent()) {
				// The next root state update, such as a reconnect, registers it again.
				this._inFlight.delete(id);
			}
			this._logService.warn(`[AgentHostModelSourceRegistrar] Failed to register the BYOK provider group ${request.displayName}: ${toErrorMessage(error)}`);
		});
	}

	/**
	 * Sends the group's key when the host needs it, as the source's state
	 * allows, or renews this window's credential that the host holds as a
	 * lease. Never sends a key the host reported as rejected, or one it holds
	 * from another window or device that the user didn't replace here, and only
	 * for a host definition that sends it nowhere this window's copy doesn't.
	 */
	private _deliverCredential(existing: ModelSource, entry: IDesiredModelSource, renew = false): void {
		const { source } = entry;
		const resource = getByokEndpointsCredentialResource(source.definition)?.resource;
		const wanted = (modelSource: ModelSource) => renew
			? holdsOwnCredential(modelSource, source.accountId)
			: needsCredential(modelSource, source.accountId, accountId => this._delegate.wasReplaced(source, accountId));
		if (resource === undefined || this._delivering.has(existing.id) || !wanted(existing) || !canSendKey(existing, entry)) {
			return;
		}
		const delivery = {};
		this._delivering.set(existing.id, delivery);
		this._renewals.deleteAndDispose(existing.id);
		const isCurrent = () => !this._store.isDisposed && this._delivering.get(existing.id) === delivery;
		this._delegate.resolveCredential(source).then(async credential => {
			// A credential that changed or was unreadable while it was read is asked for again on the next state change.
			if (!isCurrent() || !credential) {
				return;
			}
			// Another client may have changed the source, or revoked its key, while the key was read.
			const latest = this._currentModelSource(existing.id);
			if (!latest || !canSendKey(latest, entry) || !wanted(latest)) {
				return;
			}
			await this._connection.authenticate({
				resource,
				token: credential.token,
				...(credential.expiresIn !== undefined ? { expiresIn: credential.expiresIn } : {}),
				...(source.accountId !== undefined ? { accountId: source.accountId } : {}),
				target: { kind: AuthenticateTargetKind.ModelSource, modelSourceId: existing.id },
			});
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
		const existing = this._currentModelSource(id);
		const entry = this._known.get(id);
		if (existing && entry) {
			this._deliverCredential(existing, entry, true);
		}
	}

	private _currentModelSource(id: string): ModelSource | undefined {
		const root = this._connection.rootState.value;
		return root && !(root instanceof Error) ? root.modelSources?.find(modelSource => modelSource.id === id) : undefined;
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

/**
 * Whether this window may send its key for the host's copy of a source: the
 * same agent, format, and definition as this window's, so the key reaches no
 * endpoint this window's copy doesn't send it to, and the same credential
 * resource.
 */
function canSendKey(existing: ModelSource, entry: IDesiredModelSource): boolean {
	const resource = getByokEndpointsCredentialResource(entry.source.definition)?.resource;
	return resource !== undefined && isSameModelSource(existing, entry) && existing.credentialResource?.resource === resource;
}

/** Whether the host's source has this window's registration: the same agent, format, and definition. */
function isSameModelSource(existing: ModelSource, { request, source }: IDesiredModelSource): boolean {
	return existing.provider === request.provider && getDefinitionKey(existing) === source.definitionKey;
}

const definitionKeys = new WeakMap<object, string | undefined>();

/** The definition key of a host's copy of a source, or `undefined` when it has no definition in this window's format. */
function getDefinitionKey(modelSource: ModelSource): string | undefined {
	const registration = modelSource.registration;
	if (registration?.format !== BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT || typeof registration.definition !== 'object' || registration.definition === null) {
		return undefined;
	}
	// Root state replaces a source's objects when it changes, so a definition's key is computed once.
	if (!definitionKeys.has(registration.definition)) {
		let key: string | undefined;
		try {
			key = getByokEndpointsDefinitionKey(readByokEndpointsDefinition(registration.definition));
		} catch {
			key = undefined;
		}
		definitionKeys.set(registration.definition, key);
	}
	return definitionKeys.get(registration.definition);
}
