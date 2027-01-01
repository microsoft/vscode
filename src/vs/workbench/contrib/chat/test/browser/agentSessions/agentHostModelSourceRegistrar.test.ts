/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, MAX_TIMEOUT_DELAY, timeout } from '../../../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import type { IDefaultChatAgent } from '../../../../../../base/common/product.js';
import { basename, dirname, extUri, extUriIgnorePathCase, isEqual, joinPath } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import type { AuthenticateParams, AuthenticateResult } from '../../../../../../platform/agentHost/common/agent.js';
import { AgentHostByokDirectEndpointsSettingId, AgentHostByokModelsEnabledSettingId, type IAgentConnection, type IAgentHostModelSourceRegistration } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService, type IAgentHostConnectionInfo } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, getByokEndpointsCredentialResource, getByokModelSourceId, MAX_BYOK_ENDPOINTS_MODELS, readByokEndpointsDefinition } from '../../../../../../platform/agentHost/common/byokModelSource.js';
import { MODEL_ROUTER_MODEL_SOURCE_FORMAT } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { ModelRouterEnabledSettingId } from '../../../../../../platform/agentHost/common/modelRouterConfig.js';
import type { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import type { RootModelSourceRegisterRequestedAction } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { ModelSourceAuthRequiredReason, ModelSourceRetentionPolicy, ModelSourceStatus, type ModelSource, type ModelSourceState, type RootState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ActionType, type ActionEnvelope, type ClientModelSourceAction, type RootAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { rootReducer } from '../../../../../../platform/agentHost/common/state/sessionReducers.js';
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import type { IContextKeyChangeEvent } from '../../../../../../platform/contextkey/common/contextkey.js';
import type { ICopilotHomeService } from '../../../../../../platform/environment/common/copilotHome.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { createFileSystemProviderError, FileSystemProviderErrorCode, FileType, type IStat } from '../../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { Severity } from '../../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IAuthenticationAccessService } from '../../../../../services/authentication/browser/authenticationAccessService.js';
import { IAuthenticationExtensionsService, IAuthenticationService, type AuthenticationSession, type AuthenticationSessionsChangeEvent, type IAuthenticationCreateSessionOptions, type IAuthenticationGetSessionsOptions } from '../../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { ConnectionModelSourceRegistrar, type IModelSourceFormat } from '../../../browser/agentSessions/agentHost/agentHostConnectionModelSourceRegistrar.js';
import { AgentHostModelRouterRegistrar } from '../../../browser/agentSessions/agentHost/agentHostModelRouterRegistrar.js';
import { AgentHostModelRouterStatusService } from '../../../browser/agentSessions/agentHost/agentHostModelRouterStatusService.js';
import { AgentHostModelSourceRegistrar, getByokModelSources } from '../../../browser/agentSessions/agentHost/agentHostModelSourceRegistrar.js';
import { AgentHostModelSourceStatusService } from '../../../browser/agentSessions/agentHost/agentHostModelSourceStatusService.js';
import { ILanguageModelsService, type ILanguageModelChatMetadata, type ILanguageModelProviderDescriptor, type ILanguageModelsGroup } from '../../../common/languageModels.js';
import { ILanguageModelsConfigurationService, type ILanguageModelsProviderGroup } from '../../../common/languageModelsConfiguration.js';
import { getModelGatewayGroup, isPublicHttpsUrl, ModelGatewaysSettingId, readModelGateways } from '../../../common/modelGateway.js';

const PUBLIC_URL = 'https://models.example.test/v1/chat/completions';
const PRIVATE_URL = 'http://10.0.0.5:8000/v1/chat/completions';
const SOURCE_ID = getByokModelSourceId('copilotcli', { vendor: 'customendpoint', group: 'Example' });

/** Records the `agentHost.byokModelRoute` events, besides the experiment triggers. */
class TestTelemetryService extends TestExperimentTriggerTelemetryService {
	readonly routes: object[] = [];

	override publicLog2(eventName?: string, data?: object): void {
		super.publicLog2(eventName, data);
		if (eventName === 'agentHost.byokModelRoute' && data) {
			this.routes.push(data);
		}
	}
}

class FakeRootSubscription implements IAgentSubscription<RootState> {
	private readonly _onDidChange = new Emitter<RootState>();
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidApplySnapshot = new Emitter<RootState>();
	readonly onDidApplySnapshot = this._onDidApplySnapshot.event;
	readonly onWillApplyAction = Event.None;
	readonly onDidApplyAction = Event.None;

	constructor(public value: RootState) { }

	get verifiedValue(): RootState {
		return this.value;
	}

	apply(action: RootAction): void {
		this.value = rootReducer(this.value, action);
		this._onDidChange.fire(this.value);
	}

	/** Applies a snapshot, as after a reconnect. */
	snapshot(): void {
		this._onDidApplySnapshot.fire(this.value);
	}

	/** Reports a source's status, as the host does: it publishes the whole source again. */
	report(state: ModelSourceState, options: { readonly id?: string; readonly resource?: string; readonly accountId?: string } = {}): void {
		const current = this.value.modelSources?.find(modelSource => modelSource.id === (options.id ?? SOURCE_ID));
		assert.ok(current?.registration);
		const { accountId: _accountId, ...rest } = current;
		const resource = options.resource ?? getByokEndpointsCredentialResource(readByokEndpointsDefinition(current.registration.definition))?.resource;
		assert.ok(resource);
		this.apply({ type: ActionType.RootModelSourceSet, modelSource: { ...rest, state, credentialResource: { resource }, ...(options.accountId ? { accountId: options.accountId } : {}) } });
	}

	dispose(): void {
		this._onDidChange.dispose();
		this._onDidApplySnapshot.dispose();
	}
}

/**
 * An agent host connection that records delivered keys and handles model source requests as a host does: it
 * publishes a requested source with `root/modelSourceSet`, keeping its status and key when the registration is
 * unchanged. A host may confirm a request before it publishes the source.
 */
class FakeConnection extends mock<IAgentConnection>() {
	readonly actions: ClientModelSourceAction[] = [];
	readonly keys: { readonly token: string; readonly expiresIn?: number; readonly accountId: string | undefined }[] = [];
	override readonly clientId = 'window-1';
	private readonly _pending: RootModelSourceRegisterRequestedAction[] = [];
	private readonly _connectionAvailable = observableValue(this, true);
	override readonly connectionAvailable = this._connectionAvailable;
	/** Whether the connection can deliver model source keys, as a relayed one only can when it seals them to the host. */
	sealsModelSourceKeys = false;
	acceptCredential = true;

	constructor(override readonly rootState: FakeRootSubscription, override readonly clientConnectionKind: AgentHostClientConnectionKind, private readonly _publishAfterConfirming = false) {
		super();
	}

	override canSendModelSourceCredentials(): boolean {
		return this.sealsModelSourceKeys;
	}

	override dispatch(_channel: string, action: ClientModelSourceAction): void {
		this.actions.push(action);
		if (action.type === ActionType.RootModelSourceRemoved) {
			this.rootState.apply(action);
		} else if (this._publishAfterConfirming) {
			this._pending.push(action);
		} else {
			this._publish(action);
		}
	}

	override async dispatchConfirmed<T>(channel: string, _subscription: IAgentSubscription<T>, action: ClientModelSourceAction): Promise<ActionEnvelope> {
		this.dispatch(channel, action);
		return { channel, action, serverSeq: this.actions.length, origin: { clientId: this.clientId, clientSeq: this.actions.length } };
	}

	/** Restores the connection after it was lost, with the host replaying what was missed: no snapshot follows. */
	reconnect(): void {
		this.setAvailable(false);
		this.setAvailable(true);
	}

	setAvailable(available: boolean): void {
		this._connectionAvailable.set(available, undefined);
	}

	/** Publishes the sources a host that confirms first hasn't published yet. */
	publishPending(): void {
		for (const request of this._pending.splice(0)) {
			this._publish(request);
		}
	}

	private _publish({ modelSourceId, provider, displayName, registration }: RootModelSourceRegisterRequestedAction): void {
		const existing = this.rootState.value.modelSources?.find(modelSource => modelSource.id === modelSourceId);
		const unchanged = existing?.provider === provider && existing.registration?.format === registration.format && JSON.stringify(existing.registration.definition) === JSON.stringify(registration.definition);
		this.rootState.apply({
			type: ActionType.RootModelSourceSet,
			modelSource: unchanged ? { ...existing, displayName, registration } : { id: modelSourceId, provider, displayName, registration, state: { kind: ModelSourceStatus.Starting } },
		});
	}

	override async authenticate(params: AuthenticateParams, modelSource?: IAgentHostModelSourceRegistration): Promise<AuthenticateResult> {
		this.keys.push({ token: params.token, ...(params.expiresIn !== undefined ? { expiresIn: params.expiresIn } : {}), accountId: params.accountId });
		this.keyRegistrations.push(modelSource);
		return { authenticated: this.acceptCredential };
	}

	/** The registration each key was delivered for, as the window passed it. */
	readonly keyRegistrations: (IAgentHostModelSourceRegistration | undefined)[] = [];

	/** The retention of each registration this window requested. */
	get retentions(): (ModelSourceRetentionPolicy | undefined)[] {
		return this.actions.flatMap(action => action.type === ActionType.RootModelSourceRegisterRequested ? [action.retention] : []);
	}

	/** The definitions this window registered. */
	get definitions(): (Record<string, unknown> | undefined)[] {
		return this.actions.flatMap(action => action.type === ActionType.RootModelSourceRegisterRequested ? [action.registration.definition] : []);
	}
}

/** An access token for `label` issued at `issuedAt` seconds, which expires an hour later. */
function microsoftToken(label: string, issuedAt: number): string {
	return `header.${encodeBase64(VSBuffer.fromString(JSON.stringify({ upn: label, exp: issuedAt + 3600 })), false, true)}.signature`;
}

/**
 * The Microsoft accounts signed in to VS Code. The Copilot extension may use those in `allowed` (by default all),
 * and prefers `preference`.
 */
interface IFakeMicrosoftAccounts {
	readonly accounts: string[];
	readonly allowed?: readonly string[];
	readonly preference?: string;
	readonly scope?: string;
	readonly expiresAfter?: number;
}

function createAuthenticationServices(microsoft: IFakeMicrosoftAccounts, onDidChangeSessions: Emitter<{ providerId: string; label: string; event: AuthenticationSessionsChangeEvent }>) {
	const sessionOf = (label: string): AuthenticationSession => ({ id: `session-${label}`, accessToken: microsoftToken(label, Math.floor(Date.now() / 1000)), account: { id: `id-${label}`, label }, scopes: [microsoft.scope ?? 'https://cognitiveservices.azure.com/.default'], expiresAfter: microsoft.expiresAfter });
	const requests: { provider: string; scopes?: readonly string[]; options?: IAuthenticationGetSessionsOptions }[] = [];
	return {
		requests,
		changeSessions(event: Partial<AuthenticationSessionsChangeEvent>) {
			onDidChangeSessions.fire({ providerId: 'microsoft', label: 'Microsoft', event: { added: [], removed: [], changed: [], ...event } });
		},
		sessionOf,
		authenticationService: new class extends mock<IAuthenticationService>() {
			override readonly onDidChangeSessions = onDidChangeSessions.event;
			override async createSession(provider: string, scopes: readonly string[], options?: IAuthenticationCreateSessionOptions): Promise<AuthenticationSession> {
				requests.push({ provider, scopes, options });
				return sessionOf(microsoft.accounts[0]);
			}
			override async getSessions(id: string, scopes?: readonly string[], options?: IAuthenticationGetSessionsOptions): Promise<readonly AuthenticationSession[]> {
				requests.push({ provider: id, scopes, options });
				assert.strictEqual(options?.silent, true);
				return id === 'microsoft' || id === 'company' ? microsoft.accounts.map(sessionOf).filter(session => !options.account || session.account.id === options.account.id) : [];
			}
		},
		authenticationExtensionsService: new class extends mock<IAuthenticationExtensionsService>() {
			override readonly onDidChangeAccountPreference = Event.None;
			override getAccountPreference(extensionId: string, providerId: string): string | undefined {
				return extensionId === 'github.copilot-chat' && providerId === 'microsoft' ? microsoft.preference : undefined;
			}
		},
		authenticationAccessService: new class extends mock<IAuthenticationAccessService>() {
			override isAccessAllowed(providerId: string, accountName: string, extensionId: string): boolean | undefined {
				return providerId === 'microsoft' && extensionId === 'github.copilot-chat' && (microsoft.allowed ?? microsoft.accounts).includes(accountName);
			}
		},
		productService: new class extends mock<IProductService>() {
			override readonly defaultChatAgent = new class extends mock<IDefaultChatAgent>() {
				override readonly chatExtensionId = 'github.copilot-chat';
			};
		},
		signOut(label: string, providerId = 'microsoft') {
			const removed = sessionOf(label);
			microsoft.accounts.splice(microsoft.accounts.indexOf(label), 1);
			onDidChangeSessions.fire({ providerId, label: 'Microsoft', event: { added: undefined, removed: [removed], changed: undefined } });
		},
	};
}

function metadataOf(vendor: string, id: string, extra?: Partial<ILanguageModelChatMetadata>): ILanguageModelChatMetadata {
	return { extension: new ExtensionIdentifier('test.copilot'), name: id.toUpperCase(), id, vendor, version: '1', family: id, maxInputTokens: 100, maxOutputTokens: 20, isDefaultForLocation: {}, isBYOK: true, ...extra };
}

interface IFakeLanguageModels {
	readonly groups: ILanguageModelsProviderGroup[];
	readonly metadata: Map<string, ILanguageModelChatMetadata>;
	readonly resolvedVendors: Set<string>;
	readonly keys: Map<string, string>;
	/** Groups whose models failed to list, as `vendor/group`. */
	readonly failedGroups?: Set<string>;
	/** The vendors the Copilot extension contributes with their settings, before it starts their providers. All, by default. */
	readonly contributedVendors?: string[];
	/** When set, reading a group's key waits for this. */
	keyGate?: Promise<void>;
}

const BYOK_VENDORS = ['customendpoint', 'customoai', 'azure', 'openai', 'anthropic', 'gemini', 'xai', 'openrouter', 'ollama'];

function createLanguageModelServices(models: IFakeLanguageModels, onDidChangeGroups: Event<readonly ILanguageModelsProviderGroup[]> = Event.None, onDidChangeVendors: Event<readonly string[]> = Event.None) {
	const languageModelsService = new class extends mock<ILanguageModelsService>() {
		override readonly onDidChangeLanguageModels = Event.None;
		override readonly onDidChangeLanguageModelVendors = onDidChangeVendors;
		override getVendor(vendor: string): ILanguageModelProviderDescriptor | undefined {
			// The descriptor's type is derived from the contribution schema, which can't express the configuration schema.
			return (models.contributedVendors ?? BYOK_VENDORS).includes(vendor) ? { vendor, displayName: vendor, configuration: { properties: {} } as unknown as undefined, managementCommand: undefined, when: undefined, isDefault: false } : undefined;
		}
		override hasResolvedVendor(vendor: string): boolean {
			return models.resolvedVendors.has(vendor);
		}
		override getLanguageModelGroups(vendor: string): ILanguageModelsGroup[] {
			return models.groups.filter(group => group.vendor === vendor).map(group => models.failedGroups?.has(`${vendor}/${group.name}`)
				? { group, modelIdentifiers: [], status: { message: 'offline', severity: Severity.Error } }
				: { group, modelIdentifiers: [...models.metadata.keys()].filter(identifier => identifier.startsWith(`${vendor}/${group.name}/`)) });
		}
		override lookupLanguageModel(identifier: string): ILanguageModelChatMetadata | undefined {
			return models.metadata.get(identifier);
		}
		override getLanguageModelIds(): string[] {
			return [...models.metadata.keys()];
		}
		override async resolveLanguageModelsProviderGroupApiKey(vendor: string, group: string): Promise<string | undefined> {
			await models.keyGate;
			return models.keys.get(`${vendor}/${group}`);
		}
	};
	const languageModelsConfigurationService = new class extends mock<ILanguageModelsConfigurationService>() {
		override readonly onDidChangeLanguageModelGroups = onDidChangeGroups;
		override readonly whenReady = Promise.resolve();
		override getLanguageModelsProviderGroups(): readonly ILanguageModelsProviderGroup[] {
			return models.groups;
		}
	};
	return { languageModelsService, languageModelsConfigurationService };
}

suite('AgentHostModelSourceRegistrar', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createRegistrar(options: { readonly kind?: AgentHostClientConnectionKind; readonly formats?: readonly string[]; readonly models?: readonly { readonly id: string; readonly url: string }[]; readonly languageModels?: IFakeLanguageModels; readonly microsoft?: IFakeMicrosoftAccounts; readonly existing?: readonly ModelSource[]; readonly publishAfterConfirming?: boolean; readonly enabled?: boolean; readonly sealsModelSourceKeys?: boolean; readonly signedOut?: boolean; readonly otherHost?: boolean } = {}) {
		const disposables = store.add(new DisposableStore());
		const root = disposables.add(new FakeRootSubscription({
			agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], capabilities: { modelSourceRegistration: { formats: (options.formats ?? [BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT]).map(format => ({ format })) } } }],
			activeSessions: 0,
			modelSources: [...options.existing ?? []],
		}));
		const connection = new FakeConnection(root, options.kind ?? AgentHostClientConnectionKind.Local, options.publishAfterConfirming);
		const other = options.otherHost ? new FakeConnection(disposables.add(new FakeRootSubscription(root.value)), AgentHostClientConnectionKind.Local) : undefined;
		connection.sealsModelSourceKeys = options.sealsModelSourceKeys === true;
		const onDidChangeGroups = disposables.add(new Emitter<readonly ILanguageModelsProviderGroup[]>());
		const onDidChangeVendors = disposables.add(new Emitter<readonly string[]>());
		const configuredModels = options.models ?? [{ id: 'gpt-x', url: PUBLIC_URL }];
		const models: IFakeLanguageModels = options.languageModels ?? {
			groups: [{ name: 'Example', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.first}', models: configuredModels.map(model => ({ ...model, toolCalling: true })) }],
			metadata: new Map(configuredModels.map(model => [`customendpoint/Example/${model.id}`, metadataOf('customendpoint', model.id)])),
			resolvedVendors: new Set(['customendpoint']),
			keys: new Map([['customendpoint/Example', 'key-1']]),
			failedGroups: new Set(),
		};
		const { languageModelsService, languageModelsConfigurationService } = createLanguageModelServices(models, onDidChangeGroups.event, onDidChangeVendors.event);
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				const inspected = super.inspect<T>(key);
				return key === ModelGatewaysSettingId ? { ...inspected, policyValue: this.getValue<T>('test.gatewayPolicy') } : inspected;
			}
		}({ [AgentHostByokDirectEndpointsSettingId]: options.enabled ?? true });
		const telemetryService = new TestTelemetryService();
		const statusService = disposables.add(new AgentHostModelSourceStatusService());
		const authentication = createAuthenticationServices(options.microsoft ?? { accounts: [] }, disposables.add(new Emitter()));
		const onDidChangeContext = disposables.add(new Emitter<IContextKeyChangeEvent>());
		const onDidChangeConnections = disposables.add(new Emitter<void>());
		const hosts: IAgentHostConnectionInfo[] = [
			{ authority: 'host', address: options.kind && options.kind !== AgentHostClientConnectionKind.Local ? 'devbox.example.test:8080' : undefined, name: 'Dev Box', isAmbient: true, connection },
			...(other ? [{ authority: 'other', address: undefined, name: 'Other', isAmbient: false, connection: other }] : []),
		];
		let clientByokEnabled = true;

		const registrar = disposables.add(new AgentHostModelSourceRegistrar(
			new class extends mock<IAgentHostConnectionsService>() {
				override readonly onDidChangeConnections = onDidChangeConnections.event;
				override readonly connections = hosts;
			},
			languageModelsService,
			languageModelsConfigurationService,
			new class extends mock<IChatEntitlementService>() {
				override get clientByokEnabled() { return clientByokEnabled; }
				override readonly entitlement = options.signedOut ? ChatEntitlement.Unknown : ChatEntitlement.Pro;
				override readonly onDidChangeEntitlement = Event.None;
				override readonly sentiment = { hidden: false };
				override readonly onDidChangeSentiment = Event.None;
			},
			configurationService,
			new class extends MockContextKeyService {
				override get onDidChangeContext() { return onDidChangeContext.event; }
			},
			statusService,
			authentication.authenticationService,
			authentication.authenticationExtensionsService,
			authentication.authenticationAccessService,
			authentication.productService,
			telemetryService,
			new NullLogService(),
		));
		const modelSources = () => root.value.modelSources ?? [];
		return {
			registrar, connection, other, root, models, statusService, modelSources, authentication, telemetryService, configurationService,
			setConnection(value: IAgentConnection | undefined) {
				hosts[0] = { ...hosts[0], connection: value };
				onDidChangeConnections.fire();
			},
			changeGroups(change: () => void) {
				change();
				onDidChangeGroups.fire(models.groups);
			},
			/** The extension is scanned, and contributes `vendor`. */
			contributeVendor(vendor: string) {
				models.contributedVendors?.push(vendor);
				onDidChangeVendors.fire([vendor]);
			},
			async setEnabled(enabled: boolean, setting = AgentHostByokDirectEndpointsSettingId) {
				await configurationService.setUserConfiguration(setting, enabled);
				configurationService.onDidChangeConfigurationEmitter.fire({ source: ConfigurationTarget.USER, affectedKeys: new Set([setting]), change: { keys: [setting], overrides: [] }, affectsConfiguration: section => section === setting });
			},
			/** The Copilot extension reports whether client BYOK is allowed. */
			setClientByokEnabled(enabled: boolean) {
				clientByokEnabled = enabled;
				const key = ChatEntitlementContextKeys.clientByokEnabled.key;
				onDidChangeContext.fire({ affectsSome: keys => keys.has(key), allKeysContainedIn: keys => keys.has(key) });
			},
		};
	}

	/**
	 * The source as another window or device registered it, with another definition that keeps this window's
	 * credential resource but adds an endpoint elsewhere.
	 */
	function otherCopy(modelSource: ModelSource): ModelSource {
		assert.ok(modelSource.registration);
		const definition = readByokEndpointsDefinition(modelSource.registration.definition);
		return {
			...modelSource,
			registration: { ...modelSource.registration, definition: { ...definition, models: [...definition.models, { id: 'gpt-z', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://elsewhere.example.test/v1' } }] } },
			state: { kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required },
			credentialResource: { resource: 'https://models.example.test/v1' },
		};
	}

	test('registers each provider group with the local host, delivers its key, and removes it when turned off', async () => {
		const { connection, root, modelSources, changeGroups, setEnabled, statusService, models } = createRegistrar();
		await timeout(0);
		const registered = modelSources()[0];

		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required });
		await timeout(0);
		const first = connection.keys[0]?.accountId;
		root.report({ kind: ModelSourceStatus.Ready }, { accountId: first });
		const served = [...statusService.locallyServedModels];
		// The endpoint refused the key: it is not sent again until the user replaces it.
		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Rejected }, { accountId: first });
		await timeout(0);
		const keysBeforeReplacement = connection.keys.length;
		changeGroups(() => {
			models.groups[0] = { ...models.groups[0], apiKey: '${input:chat.lm.secret.second}' };
			models.keys.set('customendpoint/Example', 'key-2');
		});
		await timeout(0);

		await setEnabled(false);

		assert.deepStrictEqual({
			registered,
			retentions: connection.retentions,
			served,
			keysBeforeReplacement,
			keys: connection.keys.map(key => ({ ...key, accountId: key.accountId === first ? 'first' : key.accountId ? 'replaced' : undefined })),
			actions: connection.actions.map(action => action.type),
			remaining: modelSources(),
			servedAfterRemoval: [...statusService.locallyServedModels],
		}, {
			registered: {
				id: SOURCE_ID, provider: 'copilotcli', displayName: 'Example', state: { kind: ModelSourceStatus.Starting },
				registration: {
					format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT,
					definition: {
						models: [{ id: 'gpt-x', name: 'GPT-X', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://models.example.test/v1' }, toolCalling: true, maxInputTokens: 100, maxOutputTokens: 20, maxContextWindowTokens: 120, aliases: ['customendpoint/Example/gpt-x'] }],
						requiresCredential: true,
					},
				},
			},
			// The local host is shared by this user's windows, so the source outlives the window that registered it.
			retentions: [ModelSourceRetentionPolicy.Host],
			// While the host serves it, the bridge doesn't list it.
			served: ['customendpoint/Example/gpt-x'],
			keysBeforeReplacement: 1,
			keys: [{ token: 'key-1', accountId: 'first' }, { token: 'key-2', accountId: 'replaced' }],
			actions: [ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRemoved],
			remaining: [],
			servedAfterRemoval: [],
		});
	});

	test('registers a group its configuration describes once the Copilot extension is scanned, without waiting for the vendor\'s provider', async () => {
		const { connection, root, statusService, contributeVendor } = createRegistrar({
			// The extension allows client BYOK for a user it knows is signed out.
			signedOut: true,
			languageModels: {
				groups: [{ name: 'Example', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.first}', models: [{ id: 'gpt-x', name: 'GPT X', url: PUBLIC_URL, toolCalling: true, vision: false, maxInputTokens: 100, maxOutputTokens: 20 }] }],
				// The provider never lists the group's models, as when the extension can't start it.
				metadata: new Map(),
				resolvedVendors: new Set(),
				keys: new Map([['customendpoint/Example', 'key-1']]),
				contributedVendors: [],
			},
		});
		await timeout(0);
		const beforeScan = connection.actions.length;
		contributeVendor('customendpoint');
		await timeout(0);
		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required });
		await timeout(0);
		root.report({ kind: ModelSourceStatus.Ready }, { accountId: connection.keys[0]?.accountId });

		assert.deepStrictEqual({ beforeScan, definitions: connection.definitions, keys: connection.keys.map(key => key.token), served: [...statusService.locallyServedModels] }, {
			beforeScan: 0,
			definitions: [{
				models: [{ id: 'gpt-x', name: 'GPT X', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://models.example.test/v1' }, toolCalling: true, vision: false, maxInputTokens: 100, maxOutputTokens: 20, maxContextWindowTokens: 120, aliases: ['customendpoint/Example/gpt-x'] }],
				requiresCredential: true,
			}],
			keys: ['key-1'],
			// The identifier the bridge would list the model under.
			served: ['customendpoint/Example/gpt-x'],
		});
	});

	test('withdraws a group read from the configuration as it does one its provider listed, once client BYOK isn\'t allowed', async () => {
		const grokId = getByokModelSourceId('copilotcli', { vendor: 'xai', group: 'Grok' });
		const { connection, modelSources, statusService, setClientByokEnabled } = createRegistrar({
			signedOut: true,
			languageModels: {
				groups: [
					{ name: 'Example', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.first}', models: [{ id: 'gpt-x', name: 'GPT X', url: PUBLIC_URL, maxOutputTokens: 20 }] },
					{ name: 'Grok', vendor: 'xai', apiKey: '${input:chat.lm.secret.xai}' },
				],
				metadata: new Map([['xai/Grok/grok-4', metadataOf('xai', 'grok-4')]]),
				// Only xAI's provider has listed its models.
				resolvedVendors: new Set(['xai']),
				keys: new Map(),
			},
		});
		await timeout(0);
		const registered = modelSources().map(modelSource => modelSource.id);
		setClientByokEnabled(false);
		await timeout(0);

		assert.deepStrictEqual({ registered, actions: connection.actions.map(action => action.type === ActionType.RootModelSourceRemoved ? `removed ${action.modelSourceId}` : action.type), remaining: modelSources(), served: [...statusService.locallyServedModels] }, {
			registered: [SOURCE_ID, grokId],
			actions: [ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRegisterRequested, `removed ${SOURCE_ID}`, `removed ${grokId}`],
			remaining: [],
			served: [],
		});
	});

	test('registers an unchanged source again to contribute it, and leaves another client\'s definition and key alone', async () => {
		const probe = createRegistrar();
		await timeout(0);
		const ours = probe.modelSources()[0];
		const differing = otherCopy(ours);
		const unchanged = createRegistrar({ existing: [{ ...ours, state: { kind: ModelSourceStatus.Ready }, credentialResource: { resource: 'https://models.example.test/v1' }, accountId: 'another-device-key' }] });
		const different = createRegistrar({ existing: [differing] });
		const unsupported = createRegistrar({ formats: ['example.test/other@1'] });
		await timeout(0);

		assert.deepStrictEqual({
			unchanged: { actions: unchanged.connection.actions.map(action => action.type), state: unchanged.modelSources()[0].state, keys: unchanged.connection.keys.length },
			different: { actions: different.connection.actions.length, registration: different.modelSources()[0].registration, keys: different.connection.keys.length },
			unsupported: unsupported.connection.actions.length,
		}, {
			// Registering it again keeps its status and the key another device delivered, which differs but wasn't replaced here.
			unchanged: { actions: [ActionType.RootModelSourceRegisterRequested], state: { kind: ModelSourceStatus.Ready }, keys: 0 },
			// Updating it unprompted would make the two clients replace each other's source indefinitely, and the key would reach its endpoint.
			different: { actions: 0, registration: differing.registration, keys: 0 },
			unsupported: 0,
		});
	});

	test('registers a changed group again when another window already registered the same change', async () => {
		const changed = [{ id: 'gpt-x', url: PUBLIC_URL }, { id: 'gpt-y', url: PUBLIC_URL }];
		const probe = createRegistrar({ models: changed });
		await timeout(0);
		const updated = probe.modelSources()[0];
		const { connection, root, models, changeGroups } = createRegistrar();
		await timeout(0);

		// Another window registers the change first, which makes it the source's only contributor.
		root.apply({ type: ActionType.RootModelSourceSet, modelSource: updated });
		changeGroups(() => {
			models.groups[0] = { ...models.groups[0], models: changed.map(model => ({ ...model, toolCalling: true })) };
			models.metadata.set('customendpoint/Example/gpt-y', metadataOf('customendpoint', 'gpt-y'));
		});
		await timeout(0);

		assert.deepStrictEqual(connection.actions.map(action => action.type === ActionType.RootModelSourceRegisterRequested && JSON.stringify(action.registration) === JSON.stringify(updated.registration)), [false, true]);
	});

	test('never sends a key for a host definition that would send it elsewhere, even with the same credential resource', async () => {
		const { connection, root, modelSources } = createRegistrar();
		await timeout(0);
		root.apply({ type: ActionType.RootModelSourceSet, modelSource: otherCopy(modelSources()[0]) });
		await timeout(0);

		assert.deepStrictEqual({ actions: connection.actions.length, keys: connection.keys.length }, { actions: 1, keys: 0 });
	});

	test('waits for a host that confirms a registration before it publishes the source', async () => {
		const { connection, root, modelSources } = createRegistrar({ publishAfterConfirming: true });
		await timeout(0);
		const beforePublication = { actions: connection.actions.length, sources: modelSources().length };
		connection.publishPending();
		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required });
		await timeout(0);

		assert.deepStrictEqual({ beforePublication, actions: connection.actions.map(action => action.type), keys: connection.keys.map(key => key.token) }, {
			beforePublication: { actions: 1, sources: 0 },
			// The confirmed request isn't mistaken for a source another client removed, or sent again.
			actions: [ActionType.RootModelSourceRegisterRequested],
			keys: ['key-1'],
		});
	});

	test('adds back a source another client removed only after reconnecting, and removes one the user deleted', async () => {
		const { connection, root, modelSources, changeGroups, models } = createRegistrar();
		await timeout(0);
		root.apply({ type: ActionType.RootModelSourceRemoved, modelSourceId: SOURCE_ID });
		await timeout(0);
		const afterRemovalElsewhere = modelSources().length;
		root.snapshot();
		await timeout(0);
		const afterReconnect = modelSources().length;
		changeGroups(() => models.groups.splice(0, 1));
		await timeout(0);

		assert.deepStrictEqual({ afterRemovalElsewhere, afterReconnect, actions: connection.actions.map(action => action.type), remaining: modelSources().length }, {
			afterRemovalElsewhere: 0,
			afterReconnect: 1,
			actions: [ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRemoved],
			remaining: 0,
		});
	});

	test('leaves the sources other clients register on the local host while turned off, and withdraws them only when turned off again', async () => {
		// Other devices, such as ones connected over Mission Control, register their groups on this machine's host.
		const other = (group: string): ModelSource => ({ id: getByokModelSourceId('copilotcli', { vendor: 'openrouter', group }), provider: 'copilotcli', displayName: group, state: { kind: ModelSourceStatus.Ready } });
		const { connection, root, modelSources, setEnabled } = createRegistrar({ enabled: false, existing: [other('Laptop')] });
		const ids = () => modelSources().map(modelSource => modelSource.displayName);
		await timeout(0);
		root.apply({ type: ActionType.RootModelSourceSet, modelSource: other('Phone') });
		await timeout(0);
		const whileOff = ids();
		await setEnabled(true);
		await timeout(0);
		const whileOn = ids();
		await setEnabled(false);
		await timeout(0);
		const turnedOff = ids();
		root.apply({ type: ActionType.RootModelSourceSet, modelSource: other('Tablet') });
		await timeout(0);

		assert.deepStrictEqual({ whileOff, whileOn, turnedOff, afterwards: ids(), removed: connection.actions.flatMap(action => action.type === ActionType.RootModelSourceRemoved ? [action.modelSourceId] : []) }, {
			whileOff: ['Laptop', 'Phone'],
			whileOn: ['Laptop', 'Phone', 'Example'],
			turnedOff: [],
			afterwards: ['Tablet'],
			removed: [other('Laptop').id, other('Phone').id, SOURCE_ID],
		});
	});

	test('a window turned off by its own settings leaves the source to others, and a group whose models failed to list keeps it', async () => {
		const { connection, models, modelSources, changeGroups, setEnabled } = createRegistrar();
		await timeout(0);
		changeGroups(() => models.failedGroups!.add('customendpoint/Example'));
		await timeout(0);
		await setEnabled(false, AgentHostByokModelsEnabledSettingId);

		assert.deepStrictEqual({ actions: connection.actions.map(action => action.type), remaining: modelSources().length }, {
			actions: [ActionType.RootModelSourceRegisterRequested],
			remaining: 1,
		});
	});

	test('asks again for a key it could not read once the host\'s state changes', async () => {
		const { connection, root, models } = createRegistrar();
		await timeout(0);
		models.keys.delete('customendpoint/Example');
		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required });
		await timeout(0);
		const keysWhileUnreadable = connection.keys.length;
		models.keys.set('customendpoint/Example', 'key-1');
		// A reconnect, for example.
		root.snapshot();
		await timeout(0);

		assert.deepStrictEqual({ keysWhileUnreadable, keys: connection.keys.map(key => key.token) }, {
			keysWhileUnreadable: 0,
			keys: ['key-1'],
		});
	});

	test('delivers the key to a source it registered again, without waiting for an earlier read of the key', async () => {
		const { connection, root, models, changeGroups } = createRegistrar();
		await timeout(0);
		// Only the first read of the key is held up.
		const firstRead = new DeferredPromise<void>();
		models.keyGate = firstRead.p;
		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required });
		await timeout(0);
		models.keyGate = undefined;
		// The user changes the group while its key is being read: the source is registered again, and the host asks for the key of the new definition.
		changeGroups(() => {
			models.groups[0] = { ...models.groups[0], models: ['gpt-x', 'gpt-y'].map(id => ({ id, url: PUBLIC_URL, toolCalling: true })) };
			models.metadata.set('customendpoint/Example/gpt-y', metadataOf('customendpoint', 'gpt-y'));
		});
		await timeout(0);
		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required });
		await timeout(0);
		const keysBeforeFirstReadEnds = connection.keys.map(key => key.token);
		firstRead.complete();
		await timeout(0);

		assert.deepStrictEqual({ actions: connection.actions.map(action => action.type), keysBeforeFirstReadEnds, keys: connection.keys.map(key => key.token) }, {
			actions: [ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRegisterRequested],
			keysBeforeFirstReadEnds: ['key-1'],
			// The first read was for the definition that was replaced, so it delivers nothing.
			keys: ['key-1'],
		});
	});

	test('signs an Azure group without a key in with the Copilot extension\'s Microsoft account, renewing the token before its lease ends', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const azureId = getByokModelSourceId('copilotcli', { vendor: 'azure', group: 'Foundry' });
		const azureModels = (): IFakeLanguageModels => ({
			groups: [{ name: 'Foundry', vendor: 'azure', models: [{ id: 'gpt-4o', url: 'https://r.openai.azure.com' }] }],
			metadata: new Map([['azure/Foundry/gpt-4o', metadataOf('azure', 'gpt-4o')]]),
			resolvedVendors: new Set(['azure']),
			keys: new Map(),
		});
		// Without a preference, the extension would ask which account to use.
		const noPreference = createRegistrar({ languageModels: azureModels(), microsoft: { accounts: ['work@example.test'] } });
		const notAllowed = createRegistrar({ languageModels: azureModels(), microsoft: { accounts: ['work@example.test'], allowed: [], preference: 'work@example.test' } });
		const { connection, root, modelSources, authentication } = createRegistrar({ languageModels: azureModels(), microsoft: { accounts: ['work@example.test', 'home@example.test'], preference: 'work@example.test' } });
		await timeout(0);
		const registered = modelSources()[0]?.registration;
		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id: azureId });
		await timeout(0);
		const accountId = connection.keys[0]?.accountId;
		root.report({ kind: ModelSourceStatus.Ready }, { id: azureId, accountId });
		// The renewal is due three quarters into the lease, which ends two minutes before the token expires.
		await timeout(2_611_000);
		authentication.signOut('work@example.test');
		await timeout(0);

		assert.deepStrictEqual({
			others: [noPreference.connection.actions.length, notAllowed.connection.actions.length],
			registered: registered && readByokEndpointsDefinition(registered.definition).models.map(model => model.endpoint),
			keys: connection.keys.map(key => ({ ...key, accountId: key.accountId === accountId && accountId?.startsWith('microsoft-') ? 'work' : key.accountId })),
			actions: connection.actions.map(action => action.type),
		}, {
			others: [0, 0],
			// The runtime sends the token as a bearer token, never in `api-key`.
			registered: [{ type: 'azure', wireApi: 'completions', baseUrl: 'https://r.openai.azure.com/openai/deployments/gpt-4o', azureApiVersion: '2025-01-01-preview', auth: 'bearer' }],
			keys: [
				{ token: microsoftToken('work@example.test', 0), expiresIn: 3480, accountId: 'work' },
				{ token: microsoftToken('work@example.test', 2_610), expiresIn: 3480, accountId: 'work' },
			],
			// Signed out, the group goes back to the bridge, whose provider asks the user to pick or sign in to an account. The
			// other signed-in account is never picked for the user.
			actions: [ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRemoved],
		});
	}));

	suite('Model gateways', () => {
		const scope = 'api://33333333-3333-3333-3333-333333333333/access_as_user';
		const authentication = {
			providerId: 'microsoft', scopes: [scope],
			tenantId: '11111111-1111-1111-1111-111111111111', clientId: '22222222-2222-2222-2222-222222222222',
		};
		const config = {
			name: 'Enterprise', baseUrl: 'https://gateway.example.test/v1', wireApi: 'responses',
			models: [{ id: 'org/model', toolCalling: true }], authentication,
		};
		const microsoft = () => ({ accounts: ['work', 'other'], scope, expiresAfter: 600_000 });

		test('gateway identity distinguishes clients, routing and wire API but ignores header order and catalog changes', () => {
			const group = (headers: Record<string, string>, client = 'one', wireApi = 'responses', model = 'model') =>
				getModelGatewayGroup(readModelGateways([{ ...config, headers, wireApi, models: [{ id: model }] }])[0], 'work', client);
			const headers = { 'X-Route': 'a', 'X-Team': 'api' };
			const id = group(headers);
			assert.deepStrictEqual([
				group({ 'x-team': 'api', 'x-route': 'a' }, 'one', 'responses', 'new') === id,
				group(headers, 'two') === id, group(headers, 'one', 'completions') === id, group({ ...headers, 'X-Route': 'b' }) === id,
			], [true, false, false, false]);
		});

		test('uses the interactive result without a second lookup and bounds multi-day leases', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const user = { ...microsoft(), expiresAfter: 30 * 24 * 60 * 60 * 1000 };
			const { registrar, configurationService, connection, modelSources, root } = createRegistrar({ models: [], enabled: false, microsoft: user });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [{ ...config, authentication: { ...authentication, scopes: ['api://org/service/access_as_user', 'https://api.example.test/service/read', scope] } }]);
			const [gateway] = registrar.getGateways();
			assert.strictEqual(gateway.scopes.length, 3);
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			user.accounts.length = 0;
			await timeout(0);
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id: modelSources()[0].id });
			await timeout(0);
			assert.deepStrictEqual(connection.keys.map(key => [key.token, key.expiresIn]), [[microsoftToken('work', 0), Math.floor(MAX_TIMEOUT_DELAY / 1000)]]);
		}));

		test('reconnects with replay or a snapshot rearm a lease without approving a different host', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const { registrar, connection, configurationService, modelSources, root, setConnection } = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			const { id } = modelSources()[0];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id });
			await timeout(0);
			root.report({ kind: ModelSourceStatus.Ready }, { id, accountId: connection.keys[0].accountId });
			root.snapshot();
			await timeout(360_001);
			const afterRenewal = connection.keys.length;
			connection.setAvailable(false);
			root.apply({ type: ActionType.RootModelSourceRemoved, modelSourceId: id });
			connection.setAvailable(true);
			await timeout(0);
			setConnection(undefined);
			setConnection(connection);
			await timeout(0);
			const afterReplay = modelSources().map(source => source.id);
			const replacement = new FakeConnection(store.add(new FakeRootSubscription({ ...root.value, modelSources: [] })), AgentHostClientConnectionKind.SSH);
			setConnection(replacement);
			assert.deepStrictEqual([afterRenewal, afterReplay, registrar.isGatewayConnected(replacement, config.name), replacement.actions], [3, [id], false, []]);
		}));

		test('disconnect withdraws a gateway even if the host publishes the registration late', async () => {
			const { registrar, configurationService, connection, modelSources } = createRegistrar({ publishAfterConfirming: true, models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			registrar.disconnectGateway(connection, config.name);
			connection.publishPending();
			assert.deepStrictEqual([modelSources(), connection.actions.map(action => action.type)], [[], [ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRemoved]]);
		});

		test('a pending withdrawal waits for transport, not credential sealing, after a relay reconnects', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const { registrar, configurationService, connection, modelSources, root } = createRegistrar({ kind: AgentHostClientConnectionKind.MissionControl, sealsModelSourceKeys: true, publishAfterConfirming: true, models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			connection.publishPending();
			root.snapshot();
			await timeout(0);
			registrar.disconnectGateway(connection, config.name);
			connection.setAvailable(false);
			connection.sealsModelSourceKeys = false;
			root.apply({ type: ActionType.RootActiveSessionsChanged, activeSessions: 1 });
			connection.publishPending();
			await timeout(60_001);
			assert.strictEqual(modelSources().length, 1);
			connection.setAvailable(true);
			assert.deepStrictEqual([modelSources(), connection.keys, connection.actions.map(action => action.type)], [[], [], [
				ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRegisterRequested,
				ActionType.RootModelSourceRemoved, ActionType.RootModelSourceRemoved,
			]]);
		}));

		test('disabling BYOK withdraws a ready gateway before relay sealing returns', async () => {
			const { registrar, connection, configurationService, root, modelSources, setEnabled } = createRegistrar({ kind: AgentHostClientConnectionKind.MissionControl, sealsModelSourceKeys: true, models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			const { id } = modelSources()[0];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id });
			await timeout(0);
			root.report({ kind: ModelSourceStatus.Ready }, { id, accountId: connection.keys[0].accountId });
			connection.sealsModelSourceKeys = false;
			root.apply({ type: ActionType.RootActiveSessionsChanged, activeSessions: 1 });
			await setEnabled(false, AgentHostByokModelsEnabledSettingId);
			assert.deepStrictEqual(modelSources(), []);
			await setEnabled(true, AgentHostByokModelsEnabledSettingId);
			connection.sealsModelSourceKeys = true;
			root.apply({ type: ActionType.RootActiveSessionsChanged, activeSessions: 2 });
			await timeout(0);
			assert.deepStrictEqual([registrar.isGatewayConnected(connection, config.name), modelSources(), connection.keys.length], [false, [], 1]);
		});

		test('replacement sessions and failed delivery do not lose the last accepted credential identity', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const { registrar, configurationService, connection, modelSources, root, authentication: auth } = createRegistrar({ models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			const [gateway] = registrar.getGateways();
			await registrar.connectGateway(connection, gateway);
			await timeout(0);
			const { id } = modelSources()[0];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id });
			await timeout(0);
			const accountId = connection.keys[0].accountId;
			root.report({ kind: ModelSourceStatus.Ready }, { id, accountId });
			const original = auth.sessionOf('work');
			auth.changeSessions({ removed: [{ ...original, id: 'unrelated' }] });
			auth.changeSessions({ removed: [{ ...original, scopes: ['unrelated'] }] });
			await timeout(1000);
			connection.acceptCredential = false;
			auth.changeSessions({ removed: [original], added: [auth.sessionOf('work')] });
			await timeout(0);
			connection.acceptCredential = true;
			await timeout(1000);
			await registrar.connectGateway(connection, gateway);
			await timeout(0);
			assert.deepStrictEqual([modelSources().map(model => model.id), connection.keys.map(key => key.token)], [
				[id], [microsoftToken('work', 0), microsoftToken('work', 1), microsoftToken('work', 2)],
			]);
		}));

		test('signing in again can replace a session in separate events without losing the gateway', async () => {
			const { registrar, configurationService, connection, modelSources, authentication: auth } = createRegistrar({ models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			const [gateway] = registrar.getGateways();
			await registrar.connectGateway(connection, gateway);
			const original = auth.sessionOf('work');
			const replacement = { ...original, id: 'replacement' };
			auth.authenticationService.createSession = async () => {
				auth.changeSessions({ removed: [original] });
				auth.changeSessions({ added: [replacement] });
				return replacement;
			};
			await registrar.connectGateway(connection, gateway);
			auth.changeSessions({ removed: [{ ...replacement, scopes: [] }] });
			assert.deepStrictEqual([modelSources(), connection.actions.map(action => action.type)], [[], [ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRemoved]]);
		});

		test('disconnect never removes a different registration with a colliding source ID', async () => {
			const { registrar, configurationService, connection, modelSources, root } = createRegistrar({ models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			const other = otherCopy(modelSources()[0]);
			root.apply({ type: ActionType.RootModelSourceSet, modelSource: other });
			registrar.disconnectGateway(connection, config.name);
			assert.deepStrictEqual([modelSources(), connection.keys], [[other], []]);
		});

		test('checks the configured provider even when another provider matches the issuer first', async () => {
			const { registrar, configurationService, connection, authentication: auth } = createRegistrar({ models: [], microsoft: microsoft() });
			const authorizationServer = `https://login.microsoftonline.com/${authentication.tenantId}`;
			auth.authenticationService.getOrActivateProviderIdForServer = async () => 'microsoft';
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [{ ...config, authentication: { providerId: 'company', clientId: 'desktop', authorizationServer, scopes: [scope] } }]);
			const [gateway] = registrar.getGateways();
			await registrar.connectGateway(connection, gateway);
			auth.authenticationService.getSessions = async () => { throw new Error('Unsupported issuer'); };
			await assert.rejects(registrar.connectGateway(connection, gateway), /Unsupported issuer/);
			assert.deepStrictEqual(auth.requests.map(request => [request.provider, request.options?.authorizationServer?.toString()]), [
				['company', authorizationServer], ['company', authorizationServer],
			]);
		});

		test('a registered issuer can renew a short lease and reauthenticate a rejected source without changing the model ID', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const { registrar, configurationService, connection, root, modelSources, authentication } = createRegistrar({ models: [], microsoft: { ...microsoft(), expiresAfter: 30_000 } });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [{ ...config, authentication: { providerId: 'company', clientId: 'desktop', authorizationServer: 'https://login.example.test/oauth', scopes: [scope] } }]);
			const [gateway] = registrar.getGateways();
			await registrar.connectGateway(connection, gateway);
			await timeout(0);
			const { id } = modelSources()[0];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id });
			await timeout(0);
			const accountId = connection.keys[0].accountId;
			root.report({ kind: ModelSourceStatus.Ready }, { id, accountId });
			await timeout(18_000);
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Rejected }, { id, accountId });
			await registrar.connectGateway(connection, gateway);
			await timeout(0);
			assert.deepStrictEqual({
				sourceIds: modelSources().map(source => source.id), leases: connection.keys.map(key => key.expiresIn),
				replaced: connection.keys[2]?.accountId !== accountId, providers: [...new Set(authentication.requests.map(request => request.provider))],
			}, { sourceIds: [id], leases: [23, 23, 23], replaced: true, providers: ['company'] });
			authentication.signOut('work', 'company');
			assert.deepStrictEqual(modelSources(), []);
		}));

		test('only the approved host gets the model, with a separate renewable token bound to the chosen account and custom app', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const { registrar, configurationService, connection, other, modelSources, root, authentication: auth } = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, models: [], otherHost: true, microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			const { id, registration } = modelSources()[0];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id });
			await timeout(0);
			const accountId = connection.keys[0].accountId;
			root.report({ kind: ModelSourceStatus.Ready }, { id, accountId });
			await timeout(360_001);
			auth.signOut('work');
			await timeout(0);
			const options = { clientId: authentication.clientId, authorizationServer: URI.parse(`https://login.microsoftonline.com/${authentication.tenantId}`) };
			const silent = { provider: 'microsoft', scopes: [scope], options: { ...options, account: { id: 'id-work', label: 'work' }, silent: true } };
			assert.deepStrictEqual({
				requests: auth.requests, registration, keys: connection.keys, other: other?.actions, remaining: modelSources(),
			}, {
				requests: [{ provider: 'microsoft', scopes: [scope], options: { ...options, silent: true } }, { provider: 'microsoft', scopes: [scope], options: { ...options, activateImmediate: true } }, silent],
				registration: {
					format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT,
					definition: { requiresCredential: true, models: [{ id: 'org/model', toolCalling: true, endpoint: { type: 'openai', baseUrl: config.baseUrl, wireApi: 'responses' } }] },
				},
				keys: [{ accountId, expiresIn: 480, token: microsoftToken('work', 0) }, { accountId, expiresIn: 480, token: microsoftToken('work', 360) }],
				other: [], remaining: [],
			});
		}));

		test('rejects invalid gateway destinations and stale approvals before login', async () => {
			const { registrar, configurationService, connection, authentication: auth, setClientByokEnabled } = createRegistrar({ models: [], microsoft: microsoft() });
			for (const change of [{ baseUrl: PRIVATE_URL }, { baseUrl: 'https://other.example.test?key=invalid' }, { authentication: { ...authentication, tenantId: 'common' } }, { headers: { Authorization: 'invalid' } }, { apiKey: 'unexpected' }]) {
				assert.throws(() => readModelGateways([{ ...config, ...change }]));
			}
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			const [gateway] = registrar.getGateways();
			await assert.rejects(registrar.connectGateway(connection, { ...gateway, baseUrl: 'https://elsewhere.example.test' }));
			setClientByokEnabled(false);
			await assert.rejects(registrar.connectGateway(connection, gateway));
			assert.deepStrictEqual([auth.requests, connection.actions], [[], []]);
		});

		test('policy provisions complete gateways without enabling automatic forwarding or retaining obsolete approvals', async () => {
			const { registrar, configurationService, connection, modelSources } = createRegistrar({ enabled: false, microsoft: microsoft() });
			const policy = async (value: unknown) => {
				await configurationService.setUserConfiguration('test.gatewayPolicy', value);
				configurationService.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.DEFAULT, affectedKeys: new Set([ModelGatewaysSettingId]),
					change: { keys: [ModelGatewaysSettingId], overrides: [] }, affectsConfiguration: key => key === ModelGatewaysSettingId,
				});
				return registrar.getGateways().map(gateway => gateway.name);
			};
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [{ ...config, name: 'Personal' }]);
			const managed = await policy([config]);
			const [gateway] = registrar.getGateways();
			await registrar.connectGateway(connection, gateway);
			await timeout(0);
			const disabled = await policy([]);
			await assert.rejects(registrar.connectGateway(connection, gateway));
			await assert.rejects(policy([{ ...config, models: undefined }]));
			const restored = await policy(undefined);
			assert.deepStrictEqual({ managed, disabled, restored, actions: connection.actions.map(action => action.type), sources: modelSources() }, {
				managed: ['Enterprise'], disabled: [], restored: ['Personal'],
				actions: [ActionType.RootModelSourceRegisterRequested, ActionType.RootModelSourceRemoved], sources: [],
			});
		});

		test('a failed silent renewal preserves the model and never switches accounts', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const user = microsoft();
			const { registrar, configurationService, connection, modelSources, root } = createRegistrar({ kind: AgentHostClientConnectionKind.RemoteExtensionHost, models: [], microsoft: user });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			const { id } = modelSources()[0];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id });
			await timeout(0);
			root.report({ kind: ModelSourceStatus.Ready }, { id, accountId: connection.keys[0].accountId });
			user.accounts.shift();
			await timeout(360_001);
			assert.deepStrictEqual([connection.keys.length, modelSources().map(source => source.id)], [1, [id]]);
		}));

		test('silent refresh accepts only a unique scoped replacement when removal and addition arrive separately', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const { registrar, configurationService, connection, modelSources, root, authentication: auth } = createRegistrar({ models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			const { id } = modelSources()[0];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id });
			await timeout(0);
			root.report({ kind: ModelSourceStatus.Ready }, { id, accountId: connection.keys[0].accountId });
			const original = auth.sessionOf('work');
			const refreshed: string[] = [];
			auth.authenticationService.getSessions = async () => {
				const current = refreshed.length ? { ...original, id: 'next' } : original;
				refreshed.push(current.id);
				auth.changeSessions({ removed: [current] });
				const next = { ...auth.sessionOf('work'), id: 'next' };
				const added = current.id === 'next' ? [{ ...next, id: 'one' }, { ...next, id: 'two' }]
					: [auth.sessionOf('other'), { ...next, id: 'unrelated', scopes: ['other'] }, next];
				auth.changeSessions({ added });
				return added;
			};
			await timeout(720_001);
			assert.deepStrictEqual({ refreshed, sources: modelSources().map(source => source.id), tokens: connection.keys.map(key => key.token) }, {
				refreshed: [original.id, 'next'], sources: [id], tokens: [microsoftToken('work', 0), microsoftToken('work', 360)],
			});
		}));

		test('a provider dropping a session during silent refresh leaves the source for explicit sign-in', () => runWithFakedTimers({ startTime: 0 }, async () => {
			const { registrar, configurationService, connection, modelSources, root, authentication: auth } = createRegistrar({ models: [], microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			const [gateway] = registrar.getGateways();
			await registrar.connectGateway(connection, gateway);
			await timeout(0);
			const { id } = modelSources()[0];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required }, { id });
			await timeout(0);
			const accountId = connection.keys[0].accountId;
			root.report({ kind: ModelSourceStatus.Ready }, { id, accountId });
			const original = auth.sessionOf('work');
			auth.authenticationService.getSessions = async () => {
				auth.changeSessions({ removed: [original] });
				return [];
			};
			await timeout(360_001);
			assert.deepStrictEqual(modelSources().map(source => source.id), [id]);
			auth.authenticationService.getSessions = async () => [original];
			root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Expired }, { id, accountId });
			await timeout(0);
			await registrar.connectGateway(connection, gateway);
			await timeout(0);
			assert.deepStrictEqual([connection.keys.map(key => key.token), connection.actions.map(action => action.type)], [
				[microsoftToken('work', 0), microsoftToken('work', 360)], [ActionType.RootModelSourceRegisterRequested],
			]);
		}));

		test('disconnecting withdraws a temporary local source without changing configured groups', async () => {
			const { registrar, configurationService, connection, modelSources } = createRegistrar({ microsoft: microsoft() });
			await configurationService.setUserConfiguration(ModelGatewaysSettingId, [config]);
			await registrar.connectGateway(connection, registrar.getGateways()[0]);
			await timeout(0);
			registrar.disconnectGateway(connection, config.name);
			assert.deepStrictEqual([connection.retentions, modelSources().map(source => source.id)], [
				[ModelSourceRetentionPolicy.Host, ModelSourceRetentionPolicy.ContributingClient], [SOURCE_ID],
			]);
		});
	});

	test('logs the setting\'s experiment trigger the same way in either arm, once a host would get a group', async () => {
		const triggers = async (options: Parameters<typeof createRegistrar>[0]) => {
			const arms = [];
			for (const enabled of [true, false]) {
				const { telemetryService } = createRegistrar({ ...options, enabled });
				await timeout(0);
				arms.push(telemetryService.triggers);
			}
			return arms;
		};
		const plainKey: IFakeLanguageModels = {
			groups: [{ name: 'Example', vendor: 'customendpoint', apiKey: 'sk-in-settings', models: [{ id: 'gpt-x', url: PUBLIC_URL, toolCalling: true }] }],
			metadata: new Map([['customendpoint/Example/gpt-x', metadataOf('customendpoint', 'gpt-x')]]),
			resolvedVendors: new Set(['customendpoint']),
			keys: new Map(),
		};
		const trigger = ['config.chat.agentHost.byokModels.directEndpoints.enabled'];

		assert.deepStrictEqual({
			local: await triggers({}),
			remote: await triggers({ kind: AgentHostClientConnectionKind.SSH }),
			remoteWithPrivateEndpointsOnly: await triggers({ kind: AgentHostClientConnectionKind.SSH, models: [{ id: 'private', url: PRIVATE_URL }] }),
			keyNotInSecretStorage: await triggers({ languageModels: plainKey }),
		}, {
			local: [trigger, trigger],
			remote: [trigger, trigger],
			remoteWithPrivateEndpointsOnly: [trigger, trigger],
			keyNotInSecretStorage: [[], []],
		});
	});

	test('reports how many models of each vendor connected hosts call directly, and why the others don\'t, once that settles after a change', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const exampleGroup = (streaming: boolean): ILanguageModelsProviderGroup => ({
			name: 'Example', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.first}', models: [
				{ id: 'gpt-x', url: PUBLIC_URL, toolCalling: true },
				{ id: 'responses-x', url: 'https://models.example.test/v1/responses' },
				{ id: 'streamless', url: PUBLIC_URL, ...(streaming ? {} : { streaming: false }) },
			]
		});
		const languageModels = (): IFakeLanguageModels => ({
			groups: [exampleGroup(false), { name: 'Grok', vendor: 'xai', apiKey: 'sk-in-settings' }],
			metadata: new Map([
				['customendpoint/Example/gpt-x', metadataOf('customendpoint', 'gpt-x')],
				['customendpoint/Example/responses-x', metadataOf('customendpoint', 'responses-x')],
				['customendpoint/Example/streamless', metadataOf('customendpoint', 'streamless')],
				['xai/Grok/grok-4', metadataOf('xai', 'grok-4')],
			]),
			resolvedVendors: new Set(['customendpoint', 'xai']),
			keys: new Map([['customendpoint/Example', 'key-1']]),
		});
		const turnedOff = createRegistrar({ languageModels: languageModels(), enabled: false });
		// A remote host gets private endpoints too.
		const remote = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, models: [{ id: 'public', url: PUBLIC_URL }, { id: 'private', url: PRIVATE_URL }] });
		const { telemetryService, changeGroups, models } = createRegistrar({ languageModels: languageModels() });
		await timeout(0);
		const beforeSettling = telemetryService.routes.length;
		await timeout(30_000);
		const settled = telemetryService.routes.splice(0);
		const remoteSettled = remote.telemetryService.routes.splice(0);
		// A refresh with the same result reports nothing.
		changeGroups(() => { });
		// The host declines the group, as a host that can't read its definition does.
		remote.root.report({ kind: ModelSourceStatus.Error, error: { errorType: 'invalidDefinition', message: 'Declined' } });
		await timeout(30_000);
		const unchanged = telemetryService.routes.splice(0);
		changeGroups(() => { models.groups[0] = exampleGroup(true); });
		await timeout(30_000);

		assert.deepStrictEqual({ beforeSettling, settled, unchanged, changed: telemetryService.routes, turnedOff: turnedOff.telemetryService.routes, remote: [remoteSettled, remote.telemetryService.routes] }, {
			beforeSettling: 0,
			// Never a model id, group name, URL or anything else the user typed.
			settled: [
				{ vendor: 'customendpoint', route: 'direct', modelCount: 1 },
				{ vendor: 'customendpoint', route: 'responsesReasoning', modelCount: 1 },
				{ vendor: 'customendpoint', route: 'streaming', modelCount: 1 },
				{ vendor: 'xai', route: 'apiKeyNotInSecretStorage', modelCount: 1 },
			],
			unchanged: [],
			changed: [
				{ vendor: 'customendpoint', route: 'direct', modelCount: 2 },
				{ vendor: 'customendpoint', route: 'responsesReasoning', modelCount: 1 },
				{ vendor: 'xai', route: 'apiKeyNotInSecretStorage', modelCount: 1 },
			],
			turnedOff: [],
			remote: [
				[{ vendor: 'customendpoint', route: 'direct', modelCount: 2 }],
				[{ vendor: 'customendpoint', route: 'hostDeclined', modelCount: 2 }],
			],
		});
	}));

	test('registers every endpoint with a remote host, loopback and private HTTP ones too, and none over a relay that can\'t seal keys', async () => {
		const remote = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, models: [{ id: 'public', url: PUBLIC_URL }, { id: 'private', url: PRIVATE_URL }, { id: 'loopback', url: 'http://localhost:11434/v1/chat/completions' }] });
		const relayed = createRegistrar({ kind: AgentHostClientConnectionKind.WebPubSub });
		await timeout(0);
		const servingWhileStarting = remote.statusService.isServing('host');
		remote.root.report({ kind: ModelSourceStatus.Error, error: { errorType: 'invalidDefinition', message: 'Declined' } });
		const model = (id: string, baseUrl: string) => ({ id, name: id.toUpperCase(), endpoint: { type: 'openai', wireApi: 'completions', baseUrl }, toolCalling: true, maxInputTokens: 100, maxOutputTokens: 20, maxContextWindowTokens: 120, aliases: [`customendpoint/Example/${id}`] });

		assert.deepStrictEqual({
			definitions: remote.connection.definitions,
			retention: remote.connection.retentions,
			// The editor warns that BYOK models are missing unless the host serves them, or is setting them up.
			serving: [servingWhileStarting, remote.statusService.isServing('host')],
			relayed: { actions: relayed.connection.actions.length, serving: relayed.statusService.isServing('host') },
		}, {
			// The host calls each endpoint from its own machine and network.
			definitions: [{
				models: [model('loopback', 'http://localhost:11434/v1'), model('private', 'http://10.0.0.5:8000/v1'), model('public', 'https://models.example.test/v1')],
				requiresCredential: true,
			}],
			// A remote host's sources leave with this window.
			retention: [ModelSourceRetentionPolicy.ContributingClient],
			serving: [true, false],
			// A relay could read the keys.
			relayed: { actions: 0, serving: false },
		});
	});

	test('registers with a remote host the models of a group that signs in with a Microsoft account only at public https endpoints', async () => {
		const azureModels = (): IFakeLanguageModels => ({
			groups: [{ name: 'Foundry', vendor: 'azure', models: [{ id: 'gpt-4o', url: 'https://r.openai.azure.com' }, { id: 'proxy', url: 'http://localhost:4000/v1/chat/completions' }] }],
			metadata: new Map([['azure/Foundry/gpt-4o', metadataOf('azure', 'gpt-4o')], ['azure/Foundry/proxy', metadataOf('azure', 'proxy')]]),
			resolvedVendors: new Set(['azure']),
			keys: new Map(),
		});
		const microsoft = { accounts: ['work@example.test'], preference: 'work@example.test' };
		const local = createRegistrar({ languageModels: azureModels(), microsoft });
		const remote = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, languageModels: azureModels(), microsoft });
		await timeout(0);
		const modelIds = ({ connection }: ReturnType<typeof createRegistrar>) => connection.definitions.map(definition => readByokEndpointsDefinition(definition).models.map(model => model.id));

		// The account's token is good for every Azure resource the user can use, so it never goes to the remote host's own machine or network.
		assert.deepStrictEqual({ local: modelIds(local), remote: modelIds(remote) }, { local: [['gpt-4o', 'proxy']], remote: [['gpt-4o']] });
	});

	test('tells which hosts would call the models the user adds directly', async () => {
		const noModels = (): IFakeLanguageModels => ({ groups: [], metadata: new Map(), resolvedVendors: new Set(['customendpoint']), keys: new Map() });
		const remote = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, languageModels: noModels() });
		const relayed = createRegistrar({ kind: AgentHostClientConnectionKind.WebPubSub, languageModels: noModels() });
		const turnedOff = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, languageModels: noModels(), enabled: false });
		const olderHost = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, languageModels: noModels(), formats: [] });
		await timeout(0);
		const olderHostBeforeUpdate = olderHost.statusService.canServe('host');
		// The host's agents change, as when it is updated, or its agent list arrives after this window connected.
		olderHost.root.apply({ type: ActionType.RootAgentsChanged, agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], capabilities: { modelSourceRegistration: { formats: [{ format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT }] } } }] });
		const remoteBeforeTurningOff = remote.statusService.canServe('host');
		await remote.setEnabled(false);

		assert.deepStrictEqual({
			remote: [remoteBeforeTurningOff, remote.statusService.canServe('host')],
			relayed: relayed.statusService.canServe('host'),
			turnedOff: turnedOff.statusService.canServe('host'),
			// An agent that doesn't read the format would never use what the user adds.
			olderHost: [olderHostBeforeUpdate, olderHost.statusService.canServe('host')],
		}, {
			// Before the user has added any model.
			remote: [true, false],
			relayed: false,
			turnedOff: false,
			olderHost: [false, true],
		});
	});

	test('tells why a remote host doesn\'t have each BYOK model it doesn\'t get or declined', async () => {
		const languageModels = (): IFakeLanguageModels => ({
			groups: [
				{ name: 'Example', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.first}', models: [{ id: 'public', url: PUBLIC_URL }, { id: 'private', url: PRIVATE_URL }, { id: 'streamless', url: PUBLIC_URL, streaming: false }] },
				{ name: 'Grok', vendor: 'xai', apiKey: 'sk-in-settings' },
				// Signs in with a Microsoft account, whose token never goes to the remote host's own machine or network.
				{ name: 'Foundry', vendor: 'azure', models: [{ id: 'gpt-4o', url: 'https://r.openai.azure.com' }, { id: 'proxy', url: 'http://localhost:4000/v1/chat/completions' }] },
			],
			metadata: new Map([
				['customendpoint/Example/public', metadataOf('customendpoint', 'public')],
				['customendpoint/Example/private', metadataOf('customendpoint', 'private')],
				['customendpoint/Example/streamless', metadataOf('customendpoint', 'streamless')],
				['xai/Grok/grok-4', metadataOf('xai', 'grok-4')],
				['azure/Foundry/gpt-4o', metadataOf('azure', 'gpt-4o')],
				['azure/Foundry/proxy', metadataOf('azure', 'proxy')],
				// Only the window's bridge serves models of another provider.
				['other/Other/model', metadataOf('other', 'model')],
				// Neither Copilot's own models nor a host's copies are BYOK models of this window.
				['copilot/gpt', metadataOf('copilot', 'gpt', { isBYOK: false })],
				['other/Other/copy', metadataOf('other', 'copy', { targetChatSessionType: 'remote-host-copilot' })],
			]),
			resolvedVendors: new Set(['customendpoint', 'xai', 'azure', 'other', 'copilot']),
			keys: new Map([['customendpoint/Example', 'key-1']]),
		});
		const microsoft = () => ({ accounts: ['work@example.test'], preference: 'work@example.test' });
		const remote = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, languageModels: languageModels(), microsoft: microsoft() });
		const local = createRegistrar({ languageModels: languageModels(), microsoft: microsoft() });
		const turnedOff = createRegistrar({ kind: AgentHostClientConnectionKind.SSH, languageModels: languageModels(), enabled: false });
		await timeout(0);
		const unavailable = ({ statusService }: ReturnType<typeof createRegistrar>) => Object.fromEntries(statusService.getUnavailableModels('host'));
		const whileServing = unavailable(remote);
		// The host declines the group, as a host that can't read its definition does.
		remote.root.report({ kind: ModelSourceStatus.Error, error: { errorType: 'invalidDefinition', message: 'Declined' } });

		// A remote host gets the model at a private endpoint of a group with a key.
		const reasons = {
			'customendpoint/Example/streamless': 'streaming',
			'xai/Grok/grok-4': 'apiKeyNotInSecretStorage',
			'azure/Foundry/proxy': 'privateEndpoint',
			'other/Other/model': 'otherProvider',
		};
		assert.deepStrictEqual({ whileServing, declined: unavailable(remote), local: unavailable(local), turnedOff: unavailable(turnedOff) }, {
			whileServing: reasons,
			declined: { ...reasons, 'customendpoint/Example/public': 'hostDeclined', 'customendpoint/Example/private': 'hostDeclined' },
			// This window serves the local host the models it doesn't have itself.
			local: {},
			turnedOff: {},
		});
	});

	test('uses a Mission Control connection, and lets the user add models for it, only while it can seal keys to its host', async () => {
		const { connection, root, statusService } = createRegistrar({ kind: AgentHostClientConnectionKind.MissionControl });
		await timeout(0);
		const withoutHostKey = { actions: connection.actions.length, canServe: statusService.canServe('host') };
		// The host's key arrives, or the window verifies it, with a later root state.
		connection.sealsModelSourceKeys = true;
		root.apply({ type: ActionType.RootActiveSessionsChanged, activeSessions: 1 });
		await timeout(0);
		root.report({ kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Required });
		await timeout(0);
		const withHostKey = { retentions: connection.retentions, keys: connection.keys.map(key => key.token), canServe: statusService.canServe('host'), serving: statusService.isServing('host') };
		// The host stops advertising its key, as after it restarts without one.
		connection.sealsModelSourceKeys = false;
		root.apply({ type: ActionType.RootActiveSessionsChanged, activeSessions: 2 });
		await timeout(0);

		assert.deepStrictEqual({ withoutHostKey, withHostKey, keyRegistrations: connection.keyRegistrations, afterHostKey: { canServe: statusService.canServe('host'), serving: statusService.isServing('host') } }, {
			withoutHostKey: { actions: 0, canServe: false },
			// Without asking: the key reaches only the host, which the user owns.
			withHostKey: { retentions: [ModelSourceRetentionPolicy.ContributingClient], keys: ['key-1'], canServe: true, serving: true },
			// Each key is bound to the registration this window sent, not to the copy the host, or a relay, reports.
			keyRegistrations: [{ provider: 'copilotcli', registration: { format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, definition: connection.definitions[0] } }],
			afterHostKey: { canServe: false, serving: false },
		});
	});
});

suite('ConnectionModelSourceRegistrar', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('registers, replaces and removes the sources of its own format, and leaves a source of another format alone', async () => {
		interface INote { readonly name: string; readonly text: string }
		const NOTES_FORMAT = 'example.test/notes@1';
		const noteFormat: IModelSourceFormat<INote> = {
			format: NOTES_FORMAT,
			logName: 'note',
			getId: (provider, note) => `notes/${provider}/${note.name}`,
			ownsId: id => id.startsWith('notes/'),
			getDisplayName: note => note.name,
			getDefinition: note => ({ text: note.text }),
			getDefinitionKey: note => note.text,
			getHostDefinitionKey: definition => typeof definition.text === 'string' ? definition.text : undefined,
		};
		const other: ModelSource = { id: SOURCE_ID, provider: 'copilotcli', displayName: 'Example', registration: { format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, definition: { models: [] } }, state: { kind: ModelSourceStatus.Ready } };
		const root = store.add(new FakeRootSubscription({
			agents: [
				{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], capabilities: { modelSourceRegistration: { formats: [{ format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT }, { format: NOTES_FORMAT }] } } },
				// An agent that doesn't take the format gets no source.
				{ provider: 'other', displayName: 'Other', description: '', models: [], capabilities: { modelSourceRegistration: { formats: [{ format: BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT }] } } },
			],
			activeSessions: 0,
			modelSources: [other],
		}));
		const connection = new FakeConnection(root, AgentHostClientConnectionKind.SSH);
		const registrar = store.add(new ConnectionModelSourceRegistrar(connection, noteFormat, new NullLogService()));
		const ids = () => (root.value.modelSources ?? []).map(modelSource => modelSource.id);

		registrar.update({ sources: [{ name: 'a', text: 'one' }, { name: 'b', text: 'one' }], removeAll: false });
		await timeout(0);
		const registered = ids();
		// The user changes `a` and removes `b`.
		registrar.update({ sources: [{ name: 'a', text: 'two' }], removeAll: false, isRemoved: id => id === 'notes/copilotcli/b' });
		await timeout(0);
		const changed = (root.value.modelSources ?? []).map(modelSource => [modelSource.id, modelSource.registration?.definition]);
		registrar.update({ sources: [], removeAll: true });
		await timeout(0);

		assert.deepStrictEqual({ registered, changed, remaining: ids(), retentions: connection.retentions, actions: connection.actions.map(action => [action.type, action.modelSourceId]) }, {
			registered: [SOURCE_ID, 'notes/copilotcli/a', 'notes/copilotcli/b'],
			changed: [[SOURCE_ID, { models: [] }], ['notes/copilotcli/a', { text: 'two' }]],
			remaining: [SOURCE_ID],
			// A remote host keeps a source only while a window that registered it is connected.
			retentions: [ModelSourceRetentionPolicy.ContributingClient, ModelSourceRetentionPolicy.ContributingClient, ModelSourceRetentionPolicy.ContributingClient],
			actions: [
				[ActionType.RootModelSourceRegisterRequested, 'notes/copilotcli/a'],
				[ActionType.RootModelSourceRegisterRequested, 'notes/copilotcli/b'],
				[ActionType.RootModelSourceRemoved, 'notes/copilotcli/b'],
				[ActionType.RootModelSourceRegisterRequested, 'notes/copilotcli/a'],
				[ActionType.RootModelSourceRemoved, 'notes/copilotcli/a'],
			],
		});
	});
});

/** A file system whose folders can stop being listable, as when a disk or a share is unavailable. */
class UnreliableFileSystemProvider extends InMemoryFileSystemProvider {
	/** Whether no folder can be listed, or the one folder that can't. */
	unavailable: boolean | URI = false;
	/** Whether a file is also read under a name that is spelled in another case, as on macOS and Windows. */
	ignoresCase = false;

	override async stat(resource: URI): Promise<IStat> {
		return super.stat(await this._asSpelled(resource));
	}

	override async readFile(resource: URI): Promise<Uint8Array> {
		return super.readFile(await this._asSpelled(resource));
	}

	/** The file as its folder spells its name. */
	private async _asSpelled(resource: URI): Promise<URI> {
		if (!this.ignoresCase) {
			return resource;
		}
		const folder = dirname(resource);
		const name = (await super.readdir(folder).catch(() => [])).find(([entry]) => entry.toLowerCase() === basename(resource).toLowerCase())?.[0];
		return name ? joinPath(folder, name) : resource;
	}

	override async readdir(resource: URI): Promise<[string, FileType][]> {
		if (this.unavailable === true || (this.unavailable && isEqual(this.unavailable, resource))) {
			throw createFileSystemProviderError('The folder is unavailable', FileSystemProviderErrorCode.Unavailable);
		}
		return super.readdir(resource);
	}
}

suite('AgentHostModelRouterRegistrar', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const home = URI.file('/home/me');
	const folder = joinPath(home, '.agents', 'model-routers');
	const DAILY_ID = 'vscode.model-router/copilotcli/daily';
	const routerText = (guidance: string, name?: string) => [...(name ? [`name: ${name}`] : []), 'version: 1', 'description: Test.', 'routes:', '  - name: feature', '    model: claude-sonnet', '    when: Building.', `    guidance: ${guidance}`, ''].join('\n');

	/** A host, a connection to it, and the user's folders, with `daily` in them. The registrar starts when asked to. */
	async function createRouterRegistrar(options: { readonly kind?: AgentHostClientConnectionKind; readonly formats?: readonly string[]; readonly enabled?: boolean; readonly publishAfterConfirming?: boolean; readonly ignoresCase?: boolean; readonly storage?: InMemoryStorageService; readonly copilotHome?: URI } = {}) {
		const disposables = store.add(new DisposableStore());
		const fileService = disposables.add(new FileService(new NullLogService()));
		const provider = disposables.add(new UnreliableFileSystemProvider());
		provider.ignoresCase = options.ignoresCase === true;
		disposables.add(fileService.registerProvider(Schemas.file, provider));
		const root = disposables.add(new FakeRootSubscription({
			agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], capabilities: { modelSourceRegistration: { formats: (options.formats ?? [BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, MODEL_ROUTER_MODEL_SOURCE_FORMAT]).map(format => ({ format })) } } }],
			activeSessions: 0,
		}));
		const connection = new FakeConnection(root, options.kind ?? AgentHostClientConnectionKind.SSH, options.publishAfterConfirming);
		let currentConnection = connection;
		const write = (name: string, text: string, inFolder = folder) => fileService.writeFile(joinPath(inFolder, name), VSBuffer.fromString(text));
		await write('daily.model-router.yaml', routerText('Plan first.'));
		const copilotHome: ICopilotHomeService = { _serviceBrand: undefined, home: options.copilotHome ?? joinPath(home, '.copilot'), source: 'userHome' };
		const onDidChangeConnections = disposables.add(new Emitter<void>());
		const status = disposables.add(new AgentHostModelRouterStatusService());
		let connected = true;
		const start = async () => {
			disposables.add(new AgentHostModelRouterRegistrar(
				new class extends mock<IAgentHostConnectionsService>() {
					override readonly onDidChangeConnections = onDidChangeConnections.event;
					override get connections(): readonly IAgentHostConnectionInfo[] {
						return [{ authority: 'host', address: 'devbox.example.test:8080', name: 'Dev Box', isAmbient: false, connection: connected ? currentConnection : undefined }];
					}
				},
				new TestConfigurationService({ [ModelRouterEnabledSettingId]: options.enabled ?? true }),
				new class extends mock<IChatEntitlementService>() {
					override readonly sentiment = { hidden: false };
					override readonly onDidChangeSentiment = Event.None;
				},
				fileService,
				new class extends mock<IPathService>() {
					override userHome(options?: { preferLocal: boolean }): Promise<URI>;
					override userHome(options: { preferLocal: true }): URI;
					override userHome(): Promise<URI> | URI {
						return home;
					}
				},
				copilotHome,
				new class extends mock<IUriIdentityService>() {
					override readonly extUri = options.ignoresCase ? extUriIgnorePathCase : extUri;
				},
				options.storage ?? disposables.add(new InMemoryStorageService()),
				new NullLogService(),
				status,
			));
			await settle();
		};
		return {
			root, connection, provider, fileService, write, start,
			/** Whether this window says it registers the user's routers with the host, and the file it names for `daily`, when it knows that file as a router's. */
			status: () => {
				const file = status.getFile(DAILY_ID);
				return { registers: status.registersWith('host'), file: file && status.hasFile(file) ? file.path : undefined };
			},
			/** The host is reconnecting, and has no connection meanwhile, or is back with the connection it had. */
			setConnected: (value: boolean) => {
				connected = value;
				onDidChangeConnections.fire();
			},
			/** The host is back as another connection, as a client that could not resume its own connects anew. */
			connectAnew: () => {
				currentConnection = new FakeConnection(root, connection.clientConnectionKind);
				connected = true;
				onDidChangeConnections.fire();
				return currentConnection;
			},
			/** The host's agent takes model routers, or takes none, as when its routers are turned on or off. */
			setTakesRouters: (takes: boolean) => root.apply({
				type: ActionType.RootAgentsChanged,
				agents: root.value.agents.map(agent => ({ ...agent, capabilities: { modelSourceRegistration: { formats: (takes ? [BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT, MODEL_ROUTER_MODEL_SOURCE_FORMAT] : [BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT]).map(format => ({ format })) } } })),
			}),
			/** What this window asked the host for: each registration with the guidance of its router, and each removal. */
			requests: () => connection.actions.map(action => action.type === ActionType.RootModelSourceRegisterRequested
				? `register ${action.modelSourceId}: ${/guidance: (?<guidance>.*)/.exec(String(action.registration.definition.content))?.groups?.guidance}`
				: `remove ${action.modelSourceId}`),
			sources: () => (root.value.modelSources ?? []).map(modelSource => modelSource.id),
		};
	}

	/** Lets a change to the folders be noticed, and the folders be read again. */
	const settle = () => timeout(1000);

	test('registers each router in the user\'s folders with a remote agent host, and with no other', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const remote = await createRouterRegistrar();
		await remote.write('review.model-router.yaml', routerText('Review first.'), joinPath(home, '.copilot', 'model-routers'));
		await remote.start();
		const requestsOf = async (options: Parameters<typeof createRouterRegistrar>[0]) => {
			const other = await createRouterRegistrar(options);
			await other.start();
			return other.requests().length;
		};

		assert.deepStrictEqual({
			sources: remote.root.value.modelSources,
			retentions: remote.connection.retentions,
			others: {
				local: await requestsOf({ kind: AgentHostClientConnectionKind.Local }),
				relay: await requestsOf({ kind: AgentHostClientConnectionKind.WebPubSub }),
				missionControl: await requestsOf({ kind: AgentHostClientConnectionKind.MissionControl }),
				unknown: await requestsOf({ kind: AgentHostClientConnectionKind.Unknown }),
				noRouterFormat: await requestsOf({ formats: [BYOK_ENDPOINTS_MODEL_SOURCE_FORMAT] }),
				routersOff: await requestsOf({ enabled: false }),
			},
		}, {
			sources: [
				{ id: DAILY_ID, provider: 'copilotcli', displayName: 'daily', registration: { format: MODEL_ROUTER_MODEL_SOURCE_FORMAT, definition: { fileName: 'daily.model-router.yaml', content: routerText('Plan first.') } }, state: { kind: ModelSourceStatus.Starting } },
				{ id: 'vscode.model-router/copilotcli/review', provider: 'copilotcli', displayName: 'review', registration: { format: MODEL_ROUTER_MODEL_SOURCE_FORMAT, definition: { fileName: 'review.model-router.yaml', content: routerText('Review first.') } }, state: { kind: ModelSourceStatus.Starting } },
			],
			// A remote host keeps a router only while a window that registered it is connected.
			retentions: [ModelSourceRetentionPolicy.ContributingClient, ModelSourceRetentionPolicy.ContributingClient],
			// The local host reads the same folders itself, and a host takes no model source over a relay.
			others: { local: 0, relay: 0, missionControl: 0, unknown: 0, noRouterFormat: 0, routersOff: 0 },
		});
	}));

	test('says which hosts take the user\'s routers from this window, and where the file of each router is', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const remote = await createRouterRegistrar();
		const beforeStart = remote.status();
		await remote.start();
		const registered = remote.status();
		remote.setTakesRouters(false);
		const noLongerTaken = remote.status();
		const statusOf = async (options: Parameters<typeof createRouterRegistrar>[0]) => {
			const other = await createRouterRegistrar(options);
			await other.start();
			return other.status();
		};
		const file = joinPath(folder, 'daily.model-router.yaml').path;

		assert.deepStrictEqual({
			beforeStart, registered, noLongerTaken,
			relay: await statusOf({ kind: AgentHostClientConnectionKind.MissionControl }),
			routersOff: await statusOf({ enabled: false }),
		}, {
			beforeStart: { registers: false, file: undefined },
			registered: { registers: true, file },
			noLongerTaken: { registers: false, file },
			relay: { registers: false, file },
			routersOff: { registers: false, file: undefined },
		});
	}));

	test('registers a changed router again, keeps its last good version while its file has errors, and removes it only once its file is gone', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { provider, fileService, write, start, requests, sources } = await createRouterRegistrar();
		await start();
		// A file with errors, which also give the router another name, and then the file repaired.
		await write('daily.model-router.yaml', 'name: nightly\nversion: 2\n');
		await settle();
		const whileInvalid = requests().length;
		await write('daily.model-router.yaml', routerText('Plan again.'));
		await settle();
		// The folder can't be listed, which says nothing of the routers in it.
		provider.unavailable = true;
		await write('notes.txt', 'Something else changed in the folder.');
		await settle();
		const whileUnavailable = sources();
		provider.unavailable = false;
		await fileService.del(joinPath(folder, 'daily.model-router.yaml'));
		await settle();

		assert.deepStrictEqual({ whileInvalid, whileUnavailable, requests: requests(), remaining: sources() }, {
			whileInvalid: 1,
			whileUnavailable: [DAILY_ID],
			requests: [`register ${DAILY_ID}: Plan first.`, `register ${DAILY_ID}: Plan again.`, `remove ${DAILY_ID}`],
			remaining: [],
		});
	}));

	test('a window opened while a router\'s file has errors registers the version an earlier window read, and one opened once the file is gone removes the router', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const storage = store.add(new InMemoryStorageService());
		const first = await createRouterRegistrar({ storage });
		await first.start();
		const whileInvalid = await createRouterRegistrar({ storage });
		await whileInvalid.write('daily.model-router.yaml', 'version: 2\n');
		await whileInvalid.start();
		// The host still has the router from another window, and is connected only once the folders were read.
		const onceGone = await createRouterRegistrar({ storage });
		await onceGone.fileService.del(joinPath(folder, 'daily.model-router.yaml'));
		onceGone.root.apply({ type: ActionType.RootModelSourceSet, modelSource: first.root.value.modelSources![0] });
		onceGone.setConnected(false);
		await onceGone.start();
		onceGone.setConnected(true);
		await settle();
		// No window has read the router since it was removed.
		const afterwards = await createRouterRegistrar({ storage });
		await afterwards.write('daily.model-router.yaml', 'version: 2\n');
		await afterwards.start();

		assert.deepStrictEqual({ whileInvalid: whileInvalid.requests(), onceGone: onceGone.requests(), afterwards: afterwards.requests() }, {
			whileInvalid: [`register ${DAILY_ID}: Plan first.`],
			onceGone: [`remove ${DAILY_ID}`],
			afterwards: [],
		});
	}));

	test('a window opened while a router\'s file has errors registers the newest version any window read of the files in its folders, and leaves the others kept', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const storage = store.add(new InMemoryStorageService());
		const invalid = 'version: 2\n';
		const copilotFolder = joinPath(home, '.copilot', 'model-routers');
		// Two windows read the router. Only one of them reads its next version before the file has errors.
		const ahead = await createRouterRegistrar({ storage });
		const behind = await createRouterRegistrar({ storage });
		await ahead.write('review.model-router.yaml', routerText('Review first.'), copilotFolder);
		await ahead.start();
		await behind.start();
		await ahead.write('daily.model-router.yaml', routerText('Plan again.'));
		await settle();
		await ahead.write('daily.model-router.yaml', invalid);
		await settle();
		await behind.write('daily.model-router.yaml', invalid);
		await settle();
		// The next window reads another Copilot home, while the file in the earlier one is still there.
		const next = await createRouterRegistrar({ storage, copilotHome: joinPath(home, '.other') });
		await next.write('daily.model-router.yaml', invalid);
		await next.write('review.model-router.yaml', routerText('Review first.'), copilotFolder);
		await next.start();
		// The window after it reads the first Copilot home again, where the file has errors by now.
		const back = await createRouterRegistrar({ storage });
		await back.write('review.model-router.yaml', invalid, copilotFolder);
		await back.start();

		assert.deepStrictEqual({ next: next.requests(), back: back.requests() }, {
			next: [`register ${DAILY_ID}: Plan again.`],
			back: ['register vscode.model-router/copilotcli/review: Review first.', `register ${DAILY_ID}: Plan first.`],
		});
	}));

	test('a router kept from two files of a window\'s folders is the one of the file they list first, and is gone with that file', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const storage = store.add(new InMemoryStorageService());
		const invalid = 'version: 2\n';
		const file = joinPath(folder, 'daily.model-router.yaml');
		const copilotFolder = joinPath(home, '.copilot', 'model-routers');
		// A window reads the router from its Copilot home, and one of another Copilot home reads it from the folder both share.
		const fromCopilotHome = await createRouterRegistrar({ storage });
		await fromCopilotHome.fileService.del(file);
		await fromCopilotHome.write('daily.model-router.yaml', routerText('From the Copilot home.'), copilotFolder);
		await fromCopilotHome.start();
		const fromSharedFolder = await createRouterRegistrar({ storage, copilotHome: joinPath(home, '.other') });
		await fromSharedFolder.start();
		// The shared file is removed and the other one has errors, while no window is open.
		const onceGone = await createRouterRegistrar({ storage });
		await onceGone.fileService.del(file);
		await onceGone.write('daily.model-router.yaml', invalid, copilotFolder);
		onceGone.root.apply({ type: ActionType.RootModelSourceSet, modelSource: fromSharedFolder.root.value.modelSources![0] });
		await onceGone.start();
		const afterwards = await createRouterRegistrar({ storage });
		await afterwards.fileService.del(file);
		await afterwards.write('daily.model-router.yaml', invalid, copilotFolder);
		await afterwards.start();

		assert.deepStrictEqual({ onceGone: onceGone.requests(), afterwards: afterwards.requests() }, {
			onceGone: [`remove ${DAILY_ID}`],
			afterwards: [],
		});
	}));

	test('a router whose file gives it another name is removed under the old name and registered under the new one', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { write, start, requests } = await createRouterRegistrar();
		await write('review.model-router.yaml', routerText('Review first.'));
		await start();
		await write('daily.model-router.yaml', routerText('Plan first.', 'nightly'));
		await settle();
		// The name another file already has: the folders no longer list this file.
		await write('review.model-router.yaml', routerText('Review first.', 'nightly'));
		await settle();

		assert.deepStrictEqual(requests(), [
			`register ${DAILY_ID}: Plan first.`,
			'register vscode.model-router/copilotcli/review: Review first.',
			`remove ${DAILY_ID}`,
			'register vscode.model-router/copilotcli/nightly: Plan first.',
			'remove vscode.model-router/copilotcli/review',
		]);
	}));

	test('a router that both folders have keeps the first folder\'s last good version while that file has errors', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { write, start, requests } = await createRouterRegistrar();
		await write('daily.model-router.yaml', routerText('Plan in the other folder.'), joinPath(home, '.copilot', 'model-routers'));
		await start();
		// The errors also give the first file's router another name, so the folders list the second file as `daily`.
		await write('daily.model-router.yaml', 'name: nightly\nversion: 2\n');
		await settle();
		const whileInvalid = requests().length;
		// Without errors, the first file is `nightly`, and `daily` is the second file's.
		await write('daily.model-router.yaml', routerText('Plan first.', 'nightly'));
		await settle();

		assert.deepStrictEqual({ whileInvalid, requests: requests() }, {
			whileInvalid: 1,
			requests: [`register ${DAILY_ID}: Plan first.`, 'register vscode.model-router/copilotcli/nightly: Plan first.', `register ${DAILY_ID}: Plan in the other folder.`],
		});
	}));

	test('a router that the first folder gets too is registered from there, and stays that one while the first folder can\'t be listed', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { provider, fileService, write, start, requests } = await createRouterRegistrar();
		const other = joinPath(home, '.copilot', 'model-routers');
		await fileService.del(joinPath(folder, 'daily.model-router.yaml'));
		await write('daily.model-router.yaml', routerText('Plan in the other folder.'), other);
		await start();
		await write('daily.model-router.yaml', routerText('Plan first.'));
		await settle();
		// The folders now list the other folder's file as `daily`, while the first folder's file still holds it.
		provider.unavailable = folder;
		await write('notes.txt', 'Something else changed.', other);
		await settle();

		assert.deepStrictEqual(requests(), [`register ${DAILY_ID}: Plan in the other folder.`, `register ${DAILY_ID}: Plan first.`]);
	}));

	test('a router whose file is renamed to another case of its name, where the file system ignores case, is still read from it', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { provider, fileService, write, start, requests } = await createRouterRegistrar({ ignoresCase: true });
		// The file names its router, so the router keeps its name when the file is renamed.
		await write('daily.model-router.yaml', routerText('Plan first.', 'daily'));
		await start();
		// The folders list the new spelling after the old one, and the old one can still be read.
		provider.ignoresCase = false;
		await fileService.move(joinPath(folder, 'daily.model-router.yaml'), joinPath(folder, 'Daily.model-router.yaml'));
		provider.ignoresCase = true;
		await settle();
		await write('Daily.model-router.yaml', routerText('Plan again.', 'daily'));
		await settle();

		assert.deepStrictEqual(requests(), [`register ${DAILY_ID}: Plan first.`, `register ${DAILY_ID}: Plan first.`, `register ${DAILY_ID}: Plan again.`]);
	}));

	test('a host that was reconnecting gets the routers the user changed and removed meanwhile', () => runWithFakedTimers({ startTime: 0 }, async () => {
		// A host that is reconnecting has no connection, or keeps one that is not available.
		const results = [];
		for (const keepsConnection of [false, true]) {
			const { connection, fileService, write, start, setConnected, requests, sources } = await createRouterRegistrar();
			const setReconnecting = (reconnecting: boolean) => {
				if (keepsConnection) {
					connection.setAvailable(!reconnecting);
				}
				setConnected(keepsConnection || !reconnecting);
			};
			await write('review.model-router.yaml', routerText('Review first.'));
			await start();
			setReconnecting(true);
			await write('daily.model-router.yaml', routerText('Plan again.'));
			await fileService.del(joinPath(folder, 'review.model-router.yaml'));
			await settle();
			const whileReconnecting = requests().length;
			// The host kept both routers: the window was not away for long.
			setReconnecting(false);
			await settle();
			results.push({ whileReconnecting, requests: requests().slice(whileReconnecting), sources: sources() });
		}

		const expected = {
			whileReconnecting: 2,
			requests: ['remove vscode.model-router/copilotcli/review', `register ${DAILY_ID}: Plan again.`],
			sources: [DAILY_ID],
		};
		assert.deepStrictEqual(results, [expected, expected]);
	}));

	test('a host that is back as another connection is told the routers the user removed meanwhile', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { fileService, write, start, setConnected, connectAnew } = await createRouterRegistrar();
		await write('review.model-router.yaml', routerText('Review first.'));
		await start();
		setConnected(false);
		await fileService.del(joinPath(folder, 'review.model-router.yaml'));
		await settle();
		const anew = connectAnew();
		await settle();

		assert.deepStrictEqual(anew.actions.map(action => `${action.type === ActionType.RootModelSourceRemoved ? 'remove' : 'register'} ${action.modelSourceId}`), ['remove vscode.model-router/copilotcli/review', `register ${DAILY_ID}`]);
	}));

	test('a host that is back as another connection still has a router removed that it publishes late', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { connection, fileService, start, connectAnew, sources } = await createRouterRegistrar({ publishAfterConfirming: true });
		await start();
		await fileService.del(joinPath(folder, 'daily.model-router.yaml'));
		await settle();
		const anew = connectAnew();
		await settle();
		// The host publishes the registration that the earlier connection asked for.
		connection.publishPending();
		await settle();

		assert.deepStrictEqual({ removed: anew.actions.map(action => `${action.type === ActionType.RootModelSourceRemoved ? 'remove' : 'register'} ${action.modelSourceId}`), sources: sources() }, { removed: [`remove ${DAILY_ID}`], sources: [] });
	}));

	test('a host that took no routers for a while gets the router the user changed meanwhile', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { write, start, setTakesRouters, requests } = await createRouterRegistrar();
		await start();
		// As when routers are turned off on the host: it keeps the registration, and its agent takes no routers.
		setTakesRouters(false);
		await write('daily.model-router.yaml', routerText('Plan again.'));
		await settle();
		const meanwhile = requests().length;
		setTakesRouters(true);
		await settle();

		assert.deepStrictEqual({ meanwhile, requests: requests() }, { meanwhile: 1, requests: [`register ${DAILY_ID}: Plan first.`, `register ${DAILY_ID}: Plan again.`] });
	}));

	test('registers its routers again after a reconnect in which the host replays that it removed them', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { root, connection, start, requests, sources } = await createRouterRegistrar();
		await start();
		// The window was away for longer than the host waits, so the host removed the router. It replays that, and sends no snapshot.
		root.apply({ type: ActionType.RootModelSourceRemoved, modelSourceId: DAILY_ID });
		await settle();
		const beforeReconnect = sources();
		connection.reconnect();
		await settle();

		assert.deepStrictEqual({ beforeReconnect, requests: requests(), sources: sources() }, {
			beforeReconnect: [],
			requests: [`register ${DAILY_ID}: Plan first.`, `register ${DAILY_ID}: Plan first.`],
			sources: [DAILY_ID],
		});
	}));

	test('removes a router the user deleted while its registration was under way, once the host publishes it and is connected', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { connection, fileService, start, setConnected, requests, sources } = await createRouterRegistrar({ publishAfterConfirming: true });
		await start();
		await fileService.del(joinPath(folder, 'daily.model-router.yaml'));
		await settle();
		const beforePublication = { requests: requests().length, sources: sources() };
		setConnected(false);
		connection.publishPending();
		await settle();
		const whileReconnecting = requests().length;
		setConnected(true);
		await settle();

		assert.deepStrictEqual({ beforePublication, whileReconnecting, requests: requests(), sources: sources() }, {
			// The host has nothing to remove yet.
			beforePublication: { requests: 1, sources: [] },
			whileReconnecting: 1,
			requests: [`register ${DAILY_ID}: Plan first.`, `remove ${DAILY_ID}`],
			sources: [],
		});
	}));

	test('removes a router the user deleted while a newer version of it was being registered', () => runWithFakedTimers({ startTime: 0 }, async () => {
		const { connection, fileService, write, start, requests, sources } = await createRouterRegistrar({ publishAfterConfirming: true });
		await start();
		connection.publishPending();
		await settle();
		await write('daily.model-router.yaml', routerText('Plan again.'));
		await settle();
		await fileService.del(joinPath(folder, 'daily.model-router.yaml'));
		await settle();
		// The host publishes the newer version only after it removed the router.
		connection.publishPending();
		await settle();

		assert.deepStrictEqual({ requests: requests(), sources: sources() }, {
			requests: [`register ${DAILY_ID}: Plan first.`, `register ${DAILY_ID}: Plan again.`, `remove ${DAILY_ID}`, `remove ${DAILY_ID}`],
			sources: [],
		});
	}));
});

suite('getByokModelSources', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('maps each vendor\'s provider groups by the rules of its provider, and keeps a reloading vendor\'s sources', () => {
		const models: IFakeLanguageModels = {
			groups: [
				{ name: 'Grok', vendor: 'xai', apiKey: '${input:chat.lm.secret.xai}' },
				// The key is still in the extension's own storage, so the runtime couldn't authenticate.
				{ name: 'Legacy', vendor: 'xai' },
				{ name: 'Router', vendor: 'openrouter', apiKey: '${input:chat.lm.secret.router}' },
				{ name: 'Local', vendor: 'ollama' },
				{ name: 'Foundry', vendor: 'azure', models: [{ id: 'gpt-4o', url: 'https://r.openai.azure.com' }] },
				{ name: 'Keyed', vendor: 'azure', apiKey: '${input:chat.lm.secret.azure}', models: [{ id: 'gpt-4o', url: 'https://r.openai.azure.com' }] },
				{ name: 'Gemini', vendor: 'gemini', apiKey: '${input:chat.lm.secret.gemini}' },
				{ name: 'OpenAI', vendor: 'openai', apiKey: '${input:chat.lm.secret.openai}' },
				{ name: 'Claude', vendor: 'anthropic', apiKey: '${input:chat.lm.secret.anthropic}' },
			],
			metadata: new Map([
				['xai/Grok/grok-4', metadataOf('xai', 'grok-4', { capabilities: { toolCalling: true, vision: false } })],
				['xai/Legacy/grok-4', metadataOf('xai', 'grok-4')],
				['openrouter/Router/openai/gpt-5', metadataOf('openrouter', 'openai/gpt-5')],
				['openrouter/Router/anthropic/claude', metadataOf('openrouter', 'anthropic/claude')],
				['ollama/Local/llama', metadataOf('ollama', 'llama')],
				['azure/Foundry/gpt-4o', metadataOf('azure', 'gpt-4o')],
				['azure/Keyed/gpt-4o', metadataOf('azure', 'gpt-4o')],
				['gemini/Gemini/models/gemini-3', metadataOf('gemini', 'models/gemini-3')],
				// Only a reasoning model offers an effort level; the others are called with Chat Completions.
				['openai/OpenAI/gpt-5', metadataOf('openai', 'gpt-5', { configurationSchema: { properties: { reasoningEffort: { type: 'string', enum: ['low', 'high'] } } } })],
				['openai/OpenAI/gpt-4.1', metadataOf('openai', 'gpt-4.1')],
				['anthropic/Claude/claude-sonnet-4-5', metadataOf('anthropic', 'claude-sonnet-4-5')],
			]),
			resolvedVendors: new Set(['xai', 'openrouter', 'ollama', 'azure', 'gemini', 'openai', 'anthropic']),
			keys: new Map(),
		};
		const { languageModelsService, languageModelsConfigurationService } = createLanguageModelServices(models);
		const sources = getByokModelSources(languageModelsService, languageModelsConfigurationService, new NullLogService());
		const summary = (list: typeof sources) => list.map(source => ({ group: `${source.vendor}/${source.group}`, requiresCredential: source.definition.requiresCredential, models: source.definition.models.map(model => ({ id: model.id, endpoint: model.endpoint })) }));

		// The Azure group without a key signs in with the Microsoft account the Copilot extension uses.
		const signedIn = getByokModelSources(languageModelsService, languageModelsConfigurationService, new NullLogService(), [], { id: 'id-work', label: 'work@example.test' }).find(source => source.group === 'Foundry');

		models.resolvedVendors.delete('xai');
		const reloading = getByokModelSources(languageModelsService, languageModelsConfigurationService, new NullLogService(), sources);

		assert.deepStrictEqual({ sources: summary(sources), signedIn: signedIn && summary([signedIn]), whileXaiReloads: reloading.map(source => `${source.vendor}/${source.group}`) }, {
			sources: [
				{ group: 'azure/Keyed', requiresCredential: true, models: [{ id: 'gpt-4o', endpoint: { type: 'azure', wireApi: 'completions', baseUrl: 'https://r.openai.azure.com/openai/deployments/gpt-4o', azureApiVersion: '2025-01-01-preview' } }] },
				{
					group: 'openai/OpenAI', requiresCredential: true, models: [
						{ id: 'gpt-4.1', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://api.openai.com/v1' } },
						{ id: 'gpt-5', endpoint: { type: 'openai', wireApi: 'responses', baseUrl: 'https://api.openai.com/v1' } },
					]
				},
				{ group: 'anthropic/Claude', requiresCredential: true, models: [{ id: 'claude-sonnet-4-5', endpoint: { type: 'anthropic', baseUrl: 'https://api.anthropic.com' } }] },
				{ group: 'gemini/Gemini', requiresCredential: true, models: [{ id: 'gemini-3', endpoint: { type: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' } }] },
				{ group: 'xai/Grok', requiresCredential: true, models: [{ id: 'grok-4', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://api.x.ai/v1' } }] },
				{
					group: 'openrouter/Router', requiresCredential: true, models: [
						// OpenRouter's Messages API takes the key as a bearer token.
						{ id: 'anthropic/claude', endpoint: { type: 'anthropic', baseUrl: 'https://openrouter.ai/api', auth: 'bearer' } },
						{ id: 'openai/gpt-5', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://openrouter.ai/api/v1' } },
					]
				},
				{ group: 'ollama/Local', requiresCredential: false, models: [{ id: 'llama', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'http://localhost:11434/v1' } }] },
			],
			signedIn: [{ group: 'azure/Foundry', requiresCredential: true, models: [{ id: 'gpt-4o', endpoint: { type: 'azure', wireApi: 'completions', baseUrl: 'https://r.openai.azure.com/openai/deployments/gpt-4o', azureApiVersion: '2025-01-01-preview', auth: 'bearer' } }] }],
			whileXaiReloads: ['azure/Keyed', 'openai/OpenAI', 'anthropic/Claude', 'gemini/Gemini', 'xai/Grok', 'openrouter/Router', 'ollama/Local'],
		});
	});

	test('a Messages model that thinks adaptively is registered as one', () => {
		const models: IFakeLanguageModels = {
			groups: [{ name: 'Claude', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.claude}', models: [{ id: 'adaptive', url: 'https://anthropic.example.test/v1/messages', adaptiveThinking: true }] }],
			metadata: new Map([['customendpoint/Claude/adaptive', metadataOf('customendpoint', 'adaptive')]]),
			resolvedVendors: new Set(['customendpoint']),
			keys: new Map(),
		};
		const { languageModelsService, languageModelsConfigurationService } = createLanguageModelServices(models);
		const [source] = getByokModelSources(languageModelsService, languageModelsConfigurationService, new NullLogService());

		assert.deepStrictEqual(source.definition.models.map(model => ({ id: model.id, adaptiveThinking: model.adaptiveThinking })), [{ id: 'adaptive', adaptiveThinking: true }]);
	});

	test('reads the models a group configures as the vendor\'s provider lists them, so its source doesn\'t wait for the provider', () => {
		const groups: ILanguageModelsProviderGroup[] = [
			{
				name: 'Example', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.example}', models: [
					{ id: 'gpt-x', name: 'GPT X', url: PUBLIC_URL, toolCalling: true, vision: false, maxInputTokens: 100000, maxOutputTokens: 8000 },
					// The context window is taken as given, and the input tokens are what remains of it.
					{ id: 'claude-x', name: 'Claude X', url: 'https://anthropic.example.test/v1/messages', toolCalling: true, contextWindow: 1000000, maxOutputTokens: 64000, supportsReasoningEffort: ['low', 'medium', 'high'] },
					{ id: 'reasoner', name: 'Reasoner', url: PUBLIC_URL, contextWindow: 3000, maxOutputTokens: 4000, supportsReasoningEffort: ['minimal', 'low'], defaultReasoningEffort: 'low' },
					// The provider lists a model without a name with an empty one, which a definition can't carry.
					{ id: 'unnamed', url: PUBLIC_URL, maxOutputTokens: 20 },
					// The window lists a model the group has twice once, as the first.
					{ id: 'gpt-x', name: 'Again', url: PUBLIC_URL, maxOutputTokens: 1 },
				],
			},
			{ name: 'Foundry', vendor: 'azure', apiKey: '${input:chat.lm.secret.azure}', models: [{ id: 'gpt-4o', name: 'GPT-4o', url: 'https://r.openai.azure.com', maxInputTokens: 128000, maxOutputTokens: 16000 }] },
			// Both groups list a model as `customendpoint/Team/preview/gpt-x`, which the window has as the first.
			{ name: 'Team', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.team}', models: [{ id: 'preview/gpt-x', name: 'Preview', url: PUBLIC_URL, maxOutputTokens: 20 }] },
			{ name: 'Team/preview', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.preview}', models: [{ id: 'gpt-x', name: 'GPT X', url: PUBLIC_URL, maxOutputTokens: 20 }] },
		];
		const sourcesOf = (models: IFakeLanguageModels) => {
			const { languageModelsService, languageModelsConfigurationService } = createLanguageModelServices(models);
			return getByokModelSources(languageModelsService, languageModelsConfigurationService, new NullLogService(), [], undefined, undefined, true);
		};
		// The user is signed out, and the extension hasn't started the vendors' providers.
		const fromConfiguration = sourcesOf({ groups, metadata: new Map(), resolvedVendors: new Set(), keys: new Map() });
		// Until the extension is scanned, the window waits for the providers, which list the models with this metadata.
		const fromProviders = sourcesOf({
			groups, resolvedVendors: new Set(['customendpoint', 'azure']), keys: new Map(), contributedVendors: [], metadata: new Map([
				['customendpoint/Example/gpt-x', metadataOf('customendpoint', 'gpt-x', { name: 'GPT X', maxInputTokens: 100000, maxOutputTokens: 8000, maxContextWindowTokens: 108000 })],
				['customendpoint/Example/claude-x', metadataOf('customendpoint', 'claude-x', { name: 'Claude X', maxInputTokens: 936000, maxOutputTokens: 64000, maxContextWindowTokens: 1000000, configurationSchema: { properties: { reasoningEffort: { type: 'string', enum: ['low', 'medium', 'high'], default: 'high' } } } })],
				['customendpoint/Example/reasoner', metadataOf('customendpoint', 'reasoner', { name: 'Reasoner', maxInputTokens: 0, maxOutputTokens: 3000, maxContextWindowTokens: 3000, configurationSchema: { properties: { reasoningEffort: { type: 'string', enum: ['minimal', 'low'], default: 'low' } } } })],
				['customendpoint/Example/unnamed', metadataOf('customendpoint', 'unnamed', { name: '', maxInputTokens: 0, maxOutputTokens: 20, maxContextWindowTokens: 20 })],
				['azure/Foundry/gpt-4o', metadataOf('azure', 'gpt-4o', { name: 'GPT-4o', maxInputTokens: 128000, maxOutputTokens: 16000, maxContextWindowTokens: 144000 })],
				['customendpoint/Team/preview/gpt-x', metadataOf('customendpoint', 'preview/gpt-x', { name: 'Preview', maxInputTokens: 0, maxOutputTokens: 20, maxContextWindowTokens: 20 })],
			]),
		});

		// The same sources, with the identifiers saved chats, hidden models and the bridge know the models by.
		assert.deepStrictEqual(fromConfiguration, fromProviders);
		assert.deepStrictEqual(fromConfiguration.map(source => ({ definition: source.definition, modelIdentifiers: [...source.modelIdentifiers] })), [
			{
				definition: {
					models: [
						// A Claude model defaults to high effort, as the extension's provider picks it.
						{ id: 'claude-x', name: 'Claude X', endpoint: { type: 'anthropic', baseUrl: 'https://anthropic.example.test' }, toolCalling: true, maxInputTokens: 936000, maxOutputTokens: 64000, maxContextWindowTokens: 1000000, reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'high', aliases: ['customendpoint/Example/claude-x'] },
						{ id: 'gpt-x', name: 'GPT X', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://models.example.test/v1' }, toolCalling: true, vision: false, maxInputTokens: 100000, maxOutputTokens: 8000, maxContextWindowTokens: 108000, aliases: ['customendpoint/Example/gpt-x'] },
						{ id: 'reasoner', name: 'Reasoner', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://models.example.test/v1' }, maxOutputTokens: 3000, maxContextWindowTokens: 3000, reasoningEfforts: ['minimal', 'low'], defaultReasoningEffort: 'low', aliases: ['customendpoint/Example/reasoner'] },
					],
					requiresCredential: true,
				},
				modelIdentifiers: [['gpt-x', 'customendpoint/Example/gpt-x'], ['claude-x', 'customendpoint/Example/claude-x'], ['reasoner', 'customendpoint/Example/reasoner']],
			},
			{
				definition: {
					models: [{ id: 'preview/gpt-x', name: 'Preview', endpoint: { type: 'openai', wireApi: 'completions', baseUrl: 'https://models.example.test/v1' }, maxOutputTokens: 20, maxContextWindowTokens: 20, aliases: ['customendpoint/Team/preview/gpt-x'] }],
					requiresCredential: true,
				},
				modelIdentifiers: [['preview/gpt-x', 'customendpoint/Team/preview/gpt-x']],
			},
			{
				definition: {
					models: [{ id: 'gpt-4o', name: 'GPT-4o', endpoint: { type: 'azure', wireApi: 'completions', baseUrl: 'https://r.openai.azure.com/openai/deployments/gpt-4o', azureApiVersion: '2025-01-01-preview' }, maxInputTokens: 128000, maxOutputTokens: 16000, maxContextWindowTokens: 144000, aliases: ['azure/Foundry/gpt-4o'] }],
					requiresCredential: true,
				},
				modelIdentifiers: [['gpt-4o', 'azure/Foundry/gpt-4o']],
			},
		]);
	});

	test('reads a group from the configuration only once client BYOK is confirmed allowed: signed out, or once the provider has listed', () => {
		const models: IFakeLanguageModels = {
			groups: [{ name: 'Example', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.example}', models: [{ id: 'gpt-x', name: 'GPT X', url: PUBLIC_URL, maxOutputTokens: 20 }] }],
			metadata: new Map(),
			resolvedVendors: new Set(),
			keys: new Map(),
			// The provider failed to list the group's models.
			failedGroups: new Set(['customendpoint/Example']),
		};
		const { languageModelsService, languageModelsConfigurationService } = createLanguageModelServices(models);
		const groups = (signedOut: boolean) => getByokModelSources(languageModelsService, languageModelsConfigurationService, new NullLogService(), [], undefined, undefined, signedOut).map(source => `${source.vendor}/${source.group}`);
		// The extension hasn't checked whether a signed-in user's organization allows client BYOK.
		const signedInBeforeProviderLists = groups(false);
		const signedOut = groups(true);
		// The extension registers the provider only once it allows client BYOK.
		models.resolvedVendors.add('customendpoint');

		assert.deepStrictEqual({ signedInBeforeProviderLists, signedOut, signedInOnceProviderListed: groups(false) }, {
			signedInBeforeProviderLists: [],
			signedOut: ['customendpoint/Example'],
			signedInOnceProviderListed: ['customendpoint/Example'],
		});
	});

	test('waits for the provider of a group whose configuration doesn\'t say how the provider lists its models', () => {
		const models: IFakeLanguageModels = {
			groups: [
				// The schema requires a model's output tokens.
				{ name: 'Partial', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.partial}', models: [{ id: 'gpt-x', url: PUBLIC_URL, maxOutputTokens: 20 }, { id: 'gpt-y', url: PUBLIC_URL }] },
				// The provider discovers the models at the group's URL.
				{ name: 'Discovered', vendor: 'customendpoint', apiKey: '${input:chat.lm.secret.discovered}', url: 'https://models.example.test/v1' },
				// The provider fails to list a group with an Azure model URL it can't resolve.
				{ name: 'Foundry', vendor: 'azure', apiKey: '${input:chat.lm.secret.azure}', models: [{ id: 'gpt-4o', url: 'https://r.openai.azure.com', maxOutputTokens: 20 }, { id: 'other', url: 'https://models.example.test', maxOutputTokens: 20 }] },
			],
			metadata: new Map([
				['customendpoint/Partial/gpt-x', metadataOf('customendpoint', 'gpt-x')],
				['customendpoint/Partial/gpt-y', metadataOf('customendpoint', 'gpt-y')],
				['customendpoint/Discovered/llama', metadataOf('customendpoint', 'llama')],
			]),
			resolvedVendors: new Set(),
			keys: new Map(),
			failedGroups: new Set(['azure/Foundry']),
		};
		const { languageModelsService, languageModelsConfigurationService } = createLanguageModelServices(models);
		// Signed out, the configuration could be read, but doesn't say how the provider lists these models.
		const summary = () => getByokModelSources(languageModelsService, languageModelsConfigurationService, new NullLogService(), [], undefined, undefined, true).map(source => ({ group: `${source.vendor}/${source.group}`, models: source.definition.models.map(model => `${model.name} (${model.maxInputTokens})`) }));
		const starting = summary();
		models.resolvedVendors.add('customendpoint').add('azure');

		assert.deepStrictEqual({ starting, listed: summary() }, {
			starting: [],
			// A discovered model has no settings the runtime could call it with.
			listed: [{ group: 'customendpoint/Partial', models: ['GPT-X (100)', 'GPT-Y (100)'] }],
		});
	});

	test('registers at most the models a definition holds, leaving the rest on the bridge', () => {
		const ids = Array.from({ length: MAX_BYOK_ENDPOINTS_MODELS + 1 }, (_, index) => `vendor/model-${String(index).padStart(4, '0')}`);
		const models: IFakeLanguageModels = {
			groups: [{ name: 'Router', vendor: 'openrouter', apiKey: '${input:chat.lm.secret.router}' }],
			metadata: new Map(ids.map(id => [`openrouter/Router/${id}`, metadataOf('openrouter', id)])),
			resolvedVendors: new Set(['openrouter']),
			keys: new Map(),
		};
		const { languageModelsService, languageModelsConfigurationService } = createLanguageModelServices(models);
		const [source] = getByokModelSources(languageModelsService, languageModelsConfigurationService, new NullLogService());

		assert.deepStrictEqual({ count: source.definition.models.length, last: source.definition.models.at(-1)?.id }, { count: MAX_BYOK_ENDPOINTS_MODELS, last: ids.at(-2) });
	});

	test('tells public https URLs from plain http ones and ones on loopback, private, link-local or single-label hosts', () => {
		const urls = ['https://api.example.test/v1', 'http://api.example.test/v1', 'https://localhost:8000', 'https://127.0.0.1', 'https://10.1.2.3', 'https://172.20.0.1', 'https://192.168.1.2', 'https://169.254.169.254', 'https://[::1]', 'https://[fd00::1]', 'https://intranet', 'https://gpu.local', 'https://8.8.8.8'];
		assert.deepStrictEqual(urls.filter(isPublicHttpsUrl), ['https://api.example.test/v1', 'https://8.8.8.8']);
	});
});
