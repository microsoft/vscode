/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { coalesce, distinct } from '../../../../../../base/common/arrays.js';
import { DeferredPromise, Delayer } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../../../base/common/errors.js';
import { hash } from '../../../../../../base/common/hash.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, IReference, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../../../base/common/map.js';
import { equals } from '../../../../../../base/common/objects.js';
import { autorun, derived, IObservable, ISettableObservable, observableSignal, observableValue, transaction } from '../../../../../../base/common/observable.js';
import { type IExtUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { isCopilotAgentHostSessionType, isRemoteAgentHostSessionType } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import type { AgentCustomization, SessionActiveClient, ToolDefinition } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import type { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { StateComponents, type ClientPluginCustomization, type SessionState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { CLIENT_SEMANTIC_SEARCH_REFERENCE_NAME, CLIENT_SEMANTIC_SEARCH_TOOL_ID, SEMANTIC_SEARCH_TOOL_NAME } from '../../../../../../platform/agentHost/common/semanticSearchConstants.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import type { ICustomizationSyncProvider } from '../../../common/customizationHarnessService.js';
import { ILanguageModelToolsService, IToolData, IToolSet } from '../../../common/tools/languageModelToolsService.js';
import { RenameToolId } from '../../tools/renameTool.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { AgentCustomizationSyncProvider } from './agentCustomizationSyncProvider.js';
import { resolveCustomizationRefs, resolveLocalCustomAgents } from './agentHostLocalCustomizations.js';
import { IAgentHostClientCustomizationsService } from './agentHostClientCustomizationsService.js';
import { COPILOT_AGENT_HOST_ONLY_TOOL_TAG, createAgentFileToolReferenceNameResolver, toolDataToDefinition } from './agentHostToolUtils.js';
import { IAgentHostToolSetEnablementService, isCopilotCliSessionType, isToolEnabledInSet } from './agentHostToolSetEnablementService.js';
import { AgentHostMcpServerSupportScope, IAgentHostMcpServerSupportScope } from './agentHostMcpServerSupportScope.js';
import { type ISyncedCustomizationOrigin, SyncedCustomizationBundler } from './syncedCustomizationBundler.js';
import { Iterable } from '../../../../../../base/common/iterator.js';
import { type IAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { toAgentHostClientCustomization } from '../../../common/agentHostSessionCustomizations.js';

export const IAgentHostActiveClientService = createDecorator<IAgentHostActiveClientService>('agentHostActiveClientService');

/** Appends session tool lists to an active client, preserving earlier definitions on name collisions. */
export function composeSessionActiveClient(activeClient: SessionActiveClient, ...toolLists: readonly (readonly ToolDefinition[])[]): SessionActiveClient {
	const tools = [...activeClient.tools];
	const toolNames = new Set(tools.map(tool => tool.name));
	for (const toolList of toolLists) {
		for (const tool of toolList) {
			if (!toolNames.has(tool.name)) {
				tools.push(tool);
				toolNames.add(tool.name);
			}
		}
	}
	return { ...activeClient, tools };
}

/** Identity a published customization set is resolved against. Refcounted; disposed by each holder. */
export interface IAgentCustomizationScope extends IDisposable {
	readonly customizations: IObservable<readonly ClientPluginCustomization[]>;
	readonly customAgents: IObservable<readonly AgentCustomization[]>;
	/** Tools available to this scope's active client. */
	readonly tools: IObservable<readonly ToolDefinition[]>;
	/** Composed publication view; the scope's original client-side customization URIs stay unchanged. */
	activeClient(clientId: string, resourceUris: IAgentHostResourceUriMapper): IObservable<SessionActiveClient>;
	/**
	 * `false` until the initial customization resolution completes. Publishing an
	 * unresolved scope would transiently wipe the host's customization state.
	 */
	readonly isResolved: IObservable<boolean>;
	/** Resolves once the scope's initial customization resolution has completed. */
	whenResolved(): Promise<void>;
	/** Finds the bundled URI for a source file in this scope. */
	getSyncedUri(sourceUri: URI): URI | undefined;
}

export interface IAgentHostActiveClientService {
	readonly _serviceBrand: undefined;
	/** Acquires (or shares) the refcounted customization scope for `sessionType` + `roots`. Never fails. */
	acquireScope(sessionType: string, roots: readonly URI[]): IAgentCustomizationScope;
	/** Retains existing scopes referenced by a published client, without resolving new scopes. */
	retainPublishedScopes(customizations: readonly ClientPluginCustomization[]): IDisposable;
	/**
	 * Acquires a shared MCP support scope for a Copilot CLI harness; `undefined` roots mean unknown applicability while an empty array means no workspace.
	 * Returns `undefined` for harnesses whose MCP delivery is not assessed by the client.
	 */
	acquireMcpServerSupportScope(sessionType: string, roots: readonly URI[] | undefined): IAgentHostMcpServerSupportScope | undefined;
	/** The persisted customization sync provider for `sessionType`. */
	getSyncProvider(sessionType: string): ICustomizationSyncProvider;
	/** Recovers provenance for a synced URI produced by any scope. */
	getOrigin(syncedUri: URI): ISyncedCustomizationOrigin | undefined;
	areScopeRootsEqual(first: readonly URI[] | undefined, second: readonly URI[]): boolean;
	isBundledMcpServer(pluginUri: string, serverName: string): boolean;
	setSessionTools(sessionResource: URI, toolIds: readonly string[]): void;
	moveSessionTools(source: URI, target: URI): void;
	clearSessionTools(sessionResource: URI): void;
	acquireSessionTools(sessionResource: URI): IReference<IObservable<readonly ToolDefinition[]>>;
}

/** Owns the customization bundle and resolution lifecycle for one working-directory scope. */
class AgentCustomizationScope extends Disposable {

	private readonly _bundler: SyncedCustomizationBundler;
	private readonly _standaloneBundler: SyncedCustomizationBundler;
	private readonly _updateDelayer: Delayer<void>;
	private readonly _customizations = observableValue<readonly ClientPluginCustomization[]>('agentCustomizations', []);
	private readonly _customAgents = observableValue<readonly AgentCustomization[]>('agentCustomAgents', []);
	private readonly _isResolved = observableValue('agentCustomizationsResolved', false);
	private readonly _initialResolution = new DeferredPromise<void>();
	private readonly _activeClients = new Map<string, IObservable<SessionActiveClient>>();
	private _refCount = 0;
	private _updateSeq = 0;
	private _isDisposed = false;

	get customizations(): IObservable<readonly ClientPluginCustomization[]> {
		return this._customizations;
	}

	get customAgents(): IObservable<readonly AgentCustomization[]> {
		return this._customAgents;
	}

	get tools(): IObservable<readonly ToolDefinition[]> {
		return this._getClientTools(this._sessionType);
	}

	get isResolved(): IObservable<boolean> {
		return this._isResolved;
	}

	constructor(
		private readonly _sessionType: string,
		private readonly _roots: readonly URI[],
		scopeKey: string,
		private readonly _syncProvider: ICustomizationSyncProvider,
		private readonly _includeUserStorage: boolean,
		private readonly _getClientTools: (sessionType: string) => IObservable<readonly ToolDefinition[]>,
		private readonly _onDispose: () => void,
		@IFileService private readonly _fileService: IFileService,
		@IAgentHostClientCustomizationsService private readonly _clientCustomizations: IAgentHostClientCustomizationsService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const preserveAgentFileCollisions = isCopilotCliSessionType(_sessionType);
		this._bundler = this._register(instantiationService.createInstance(SyncedCustomizationBundler, createScopeAuthority(_sessionType, scopeKey), { preserveAgentFileCollisions }));
		this._standaloneBundler = this._register(instantiationService.createInstance(SyncedCustomizationBundler, createStandaloneScopeAuthority(_sessionType, scopeKey), { standalone: true, preserveAgentFileCollisions }));
		this._updateDelayer = this._register(new Delayer<void>(CUSTOMIZATION_UPDATE_DEBOUNCE_DELAY));

		const updateCustomizations = async () => {
			const seq = ++this._updateSeq;
			let completedInitialResolution = false;
			try {
				const snapshot = await this._clientCustomizations.collect(this._sessionType, {
					roots: this._roots,
					syncProvider: this._syncProvider,
					includeUserStorage: this._includeUserStorage,
				}, CancellationToken.None);
				const [refs, agents] = await Promise.all([
					resolveCustomizationRefs(this._fileService, snapshot, { synced: this._bundler, standalone: this._standaloneBundler }, this._sessionType),
					resolveLocalCustomAgents(this._fileService, snapshot),
				]);
				if (seq !== this._updateSeq) {
					return;
				}
				transaction(tx => {
					if (!equals(this._customizations.get(), refs)) {
						this._customizations.set(refs, tx);
					}
					if (!equals(this._customAgents.get(), agents)) {
						this._customAgents.set(agents, tx);
					}
					this._isResolved.set(true, tx);
				});
				completedInitialResolution = true;
			} catch (err) {
				onUnexpectedError(err);
				if (seq === this._updateSeq) {
					transaction(tx => this._isResolved.set(true, tx));
					completedInitialResolution = true;
				}
			} finally {
				if (completedInitialResolution && !this._initialResolution.isSettled) {
					this._initialResolution.complete();
				}
			}
		};
		const scheduleUpdate = () => {
			this._updateDelayer.trigger(() => updateCustomizations()).catch(() => { /* delayer disposed */ });
		};

		this._register(this._syncProvider.onDidChange(() => scheduleUpdate()));
		this._register(this._clientCustomizations.onDidChange(() => scheduleUpdate()));
		scheduleUpdate();
	}

	acquire(): IAgentCustomizationScope {
		this._refCount++;
		let released = false;
		return {
			customizations: this.customizations,
			customAgents: this.customAgents,
			tools: this.tools,
			isResolved: this.isResolved,
			whenResolved: () => this._initialResolution.p,
			getSyncedUri: sourceUri => this._bundler.getSyncedUri(sourceUri) ?? this._standaloneBundler.getSyncedUri(sourceUri),
			activeClient: (clientId, resourceUris) => this.activeClient(clientId, resourceUris),
			dispose: () => {
				if (!released) {
					released = true;
					this._release();
				}
			},
		};
	}

	/** Matches bundle identities even while a replacement resolution is pending. */
	ownsBundle(uri: string): boolean {
		return uri === this._bundler.rootUri.toString() || uri === this._standaloneBundler.rootUri.toString();
	}

	getOrigin(syncedUri: URI): ISyncedCustomizationOrigin | undefined {
		return this._bundler.getOrigin(syncedUri) ?? this._standaloneBundler.getOrigin(syncedUri);
	}

	isBundledMcpServer(pluginUri: string, serverName: string): boolean {
		return this._bundler.isBundledMcpServer(pluginUri, serverName) || this._standaloneBundler.isBundledMcpServer(pluginUri, serverName);
	}

	activeClient(clientId: string, resourceUris: IAgentHostResourceUriMapper): IObservable<SessionActiveClient> {
		let activeClient = this._activeClients.get(clientId);
		if (!activeClient) {
			activeClient = derived(reader => {
				// Keep changes to the complete scope picture in the composed view's
				// dependency set so consumers can coalesce a customization burst.
				this._customAgents.read(reader);
				return {
					clientId,
					tools: [...this.tools.read(reader)],
					customizations: this._customizations.read(reader).map(customization => toAgentHostClientCustomization(customization, resourceUris)),
				};
			});
			this._activeClients.set(clientId, activeClient);
		}
		return activeClient;
	}

	override dispose(): void {
		if (this._isDisposed) {
			return;
		}
		this._isDisposed = true;
		this._updateSeq++;
		if (!this._initialResolution.isSettled) {
			this._initialResolution.complete();
		}
		super.dispose();
		this._onDispose();
	}

	private _release(): void {
		if (--this._refCount === 0) {
			this.dispose();
		}
	}
}

type PublishedScopeConnection = Pick<IAgentConnection, 'clientId' | 'getSubscriptionUnmanaged'>;

/** Retentions by connection object, so connections that share a client id never share one, and then by session. */
const publishedSessionScopeRetentions = new Map<PublishedScopeConnection, ResourceMap<PublishedSessionScopeRetention>>();

/** Retains the published scopes for every lease on one session of one connection, following whichever subscription is live. */
class PublishedSessionScopeRetention extends Disposable {
	private _leases = 0;
	private _session: IAgentSubscription<SessionState> | undefined;
	private _chats: readonly string[] = [];
	private readonly _sessionListeners = this._register(new MutableDisposable<DisposableStore>());
	private readonly _publishedScopes = this._register(new MutableDisposable<IDisposable>());
	private readonly _chatTeardownListeners = this._register(new DisposableMap<IAgentSubscription<unknown>>());

	constructor(
		readonly activeClientService: Pick<IAgentHostActiveClientService, 'retainPublishedScopes'>,
		private readonly _connection: PublishedScopeConnection,
		private readonly _sessionUri: URI,
		private readonly _onDidEnd: () => void,
	) {
		super();
	}

	lease(session: IAgentSubscription<SessionState>): IDisposable {
		this._leases++;
		this._bind(session);
		let isReleased = false;
		return toDisposable(() => {
			if (!isReleased) {
				isReleased = true;
				this._leases--;
				this._releaseIfUnsubscribed();
			}
		});
	}

	private _bind(session: IAgentSubscription<SessionState> | undefined): void {
		if (session === this._session) {
			return;
		}
		this._session = session;
		const listeners = new DisposableStore();
		if (session) {
			listeners.add(session.onDidChange(state => this._retain(state)));
			if (session.onDidUnsubscribe) {
				listeners.add(Event.once(session.onDidUnsubscribe)(() => {
					this._bind(undefined);
					this._releaseIfUnsubscribed();
				}));
			}
			this._retain(session.value);
		}
		this._sessionListeners.value = listeners;
	}

	private _retain(state: SessionState | Error | undefined): void {
		if (!state || state instanceof Error) {
			return;
		}
		// Keep the confirmed client's bundles during an optimistic replacement,
		// and the proposed bundles until the host accepts or rejects it.
		const clients = [...state.activeClients, ...(this._session?.verifiedValue?.activeClients ?? [])];
		this._publishedScopes.value = this.activeClientService.retainPublishedScopes(
			clients.filter(client => client.clientId === this._connection.clientId).flatMap(client => client.customizations ?? []),
		);
		this._chats = [...(state.defaultChat ? [state.defaultChat.toString()] : []), ...state.chats.map(chat => chat.resource.toString())];
	}

	private _isSessionSubscribed(): boolean {
		return !!this._session?.onDidUnsubscribe;
	}

	private _releaseIfUnsubscribed(): void {
		if (this._store.isDisposed || this._leases > 0 || this._isSessionSubscribed()) {
			return;
		}
		this._bind(this._connection.getSubscriptionUnmanaged(StateComponents.Session, this._sessionUri));
		if (this._isSessionSubscribed()) {
			return;
		}
		for (const chat of this._chats) {
			this._awaitChatTeardown(this._connection.getSubscriptionUnmanaged(StateComponents.Chat, URI.parse(chat)));
		}
		if (this._chatTeardownListeners.size === 0) {
			this._onDidEnd();
			this.dispose();
		}
	}

	private _awaitChatTeardown(chat: IAgentSubscription<unknown> | undefined): void {
		if (chat?.onDidUnsubscribe && !this._chatTeardownListeners.has(chat)) {
			this._chatTeardownListeners.set(chat, Event.once(chat.onDidUnsubscribe)(() => {
				this._chatTeardownListeners.deleteAndDispose(chat);
				this._releaseIfUnsubscribed();
			}));
		}
	}
}

/**
 * Retains the scopes the connection's client publishes to `sessionUri` while the lease is held, and after that until
 * the connection subscribes neither the session nor any of its chats, since the host lists the client until then.
 */
export function retainPublishedSessionScopes(activeClientService: Pick<IAgentHostActiveClientService, 'retainPublishedScopes'>, connection: PublishedScopeConnection, sessionUri: URI, session: IAgentSubscription<SessionState>): IDisposable {
	let retentions = publishedSessionScopeRetentions.get(connection);
	if (!retentions) {
		retentions = new ResourceMap<PublishedSessionScopeRetention>();
		publishedSessionScopeRetentions.set(connection, retentions);
	}
	let retention = retentions.get(sessionUri);
	if (retention?.activeClientService !== activeClientService) {
		const connectionRetentions = retentions;
		const created = new PublishedSessionScopeRetention(activeClientService, connection, sessionUri, () => {
			if (connectionRetentions.get(sessionUri) === created) {
				connectionRetentions.delete(sessionUri);
			}
			if (connectionRetentions.size === 0 && publishedSessionScopeRetentions.get(connection) === connectionRetentions) {
				publishedSessionScopeRetentions.delete(connection);
			}
		});
		retentions.set(sessionUri, created);
		retention = created;
	}
	return retention.lease(session);
}

export class AgentHostActiveClientService extends Disposable implements IAgentHostActiveClientService {
	declare readonly _serviceBrand: undefined;

	private readonly _allToolsObs: IObservable<readonly IToolData[]>;
	private readonly _allToolSetsObs: IObservable<Iterable<IToolSet>>;
	private readonly _clientToolsByType = new Map<string, IObservable<readonly ToolDefinition[]>>();
	private readonly _sessionTools = new ResourceMap<ISettableObservable<readonly ToolDefinition[]>>();
	private readonly _sessionToolObservers = new ResourceMap<number>();
	private readonly _sessionToolAliases = new ResourceMap<readonly URI[]>();
	private readonly _scopes = new Map<string, AgentCustomizationScope>();
	private readonly _scopesChanged = observableSignal(this);
	private readonly _mcpServerSupportScopes = new Map<string, AgentHostMcpServerSupportScope>();
	private readonly _syncProviders = new Map<string, AgentCustomizationSyncProvider>();
	private _isDisposed = false;

	constructor(
		@ILanguageModelToolsService private readonly _toolsService: ILanguageModelToolsService,
		@IStorageService private readonly _storageService: IStorageService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IAgentHostToolSetEnablementService private readonly _toolSetEnablementService: IAgentHostToolSetEnablementService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		this._allToolsObs = this._toolsService.observeTools(undefined);
		this._allToolSetsObs = this._toolsService.toolSets;
	}

	acquireScope(sessionType: string, roots: readonly URI[]): IAgentCustomizationScope {
		const normalizedRoots = normalizeRoots(roots, this._uriIdentityService.extUri);
		const scopeKey = getScopeKey(normalizedRoots, this._uriIdentityService.extUri);
		const serviceScopeKey = getServiceScopeKey(sessionType, scopeKey);
		let scope = this._scopes.get(serviceScopeKey);
		if (!scope) {
			const createdScope: AgentCustomizationScope = this._instantiationService.createInstance(
				AgentCustomizationScope,
				sessionType,
				normalizedRoots,
				scopeKey,
				this.getSyncProvider(sessionType),
				// A host that does not share the client's filesystem needs user storage shipped over the wire.
				isRemoteAgentHostSessionType(sessionType),
				type => this._getClientTools(type),
				() => this._removeScope(serviceScopeKey, createdScope),
			);
			scope = createdScope;
			this._scopes.set(serviceScopeKey, scope);
			this._scopesChanged.trigger(undefined);
		}
		return scope.acquire();
	}

	retainPublishedScopes(customizations: readonly ClientPluginCustomization[]): IDisposable {
		if (customizations.length === 0) {
			return Disposable.None;
		}
		const store = new DisposableStore();
		const leases = new DisposableMap<AgentCustomizationScope, IAgentCustomizationScope>();
		const publishedUris = new Set(customizations.map(customization => customization.uri));
		store.add(autorun(reader => {
			this._scopesChanged.read(reader);
			for (const scope of this._scopes.values()) {
				if (!leases.has(scope) && [...publishedUris].some(uri => scope.ownsBundle(uri))) {
					leases.set(scope, scope.acquire());
				}
			}
		}));
		// Stop observing before releasing leases, which can remove scopes.
		store.add(leases);
		return store;
	}

	acquireMcpServerSupportScope(sessionType: string, roots: readonly URI[] | undefined): IAgentHostMcpServerSupportScope | undefined {
		if (!isCopilotCliSessionType(sessionType)) {
			return undefined;
		}
		const normalizedRoots = roots === undefined ? undefined : normalizeRoots(roots, this._uriIdentityService.extUri);
		const rootsKey = normalizedRoots === undefined ? undefined : getScopeKey(normalizedRoots, this._uriIdentityService.extUri);
		const serviceScopeKey = JSON.stringify([sessionType, rootsKey]);
		let scope = this._mcpServerSupportScopes.get(serviceScopeKey);
		if (!scope) {
			const createdScope = this._instantiationService.createInstance(
				AgentHostMcpServerSupportScope,
				sessionType,
				normalizedRoots,
				this._environmentService.remoteAuthority ?? null,
				() => this._removeMcpServerSupportScope(serviceScopeKey, createdScope),
			);
			scope = createdScope;
			this._mcpServerSupportScopes.set(serviceScopeKey, scope);
		}
		return scope.acquire();
	}

	getSyncProvider(sessionType: string): ICustomizationSyncProvider {
		let syncProvider = this._syncProviders.get(sessionType);
		if (!syncProvider) {
			syncProvider = this._register(new AgentCustomizationSyncProvider(sessionType, this._storageService));
			this._syncProviders.set(sessionType, syncProvider);
		}
		return syncProvider;
	}

	getOrigin(syncedUri: URI): ISyncedCustomizationOrigin | undefined {
		for (const scope of this._scopes.values()) {
			const origin = scope.getOrigin(syncedUri);
			if (origin) {
				return origin;
			}
		}
		return undefined;
	}

	areScopeRootsEqual(first: readonly URI[] | undefined, second: readonly URI[]): boolean {
		return areCustomizationScopeRootsEqual(first, second, this._uriIdentityService.extUri);
	}

	isBundledMcpServer(pluginUri: string, serverName: string): boolean {
		return Iterable.some([...this._scopes.values()], scope => scope.isBundledMcpServer(pluginUri, serverName));
	}

	setSessionTools(sessionResource: URI, toolIds: readonly string[]): void {
		const getAgentFileToolReferenceName = createAgentFileToolReferenceNameResolver(this._toolsService);
		const tools = coalesce(toolIds.map(toolId => {
			const tool = this._toolsService.getTool(toolId);
			if (!tool) {
				throw new Error(`Cannot expose unregistered tool ${toolId} to session ${sessionResource.toString()}.`);
			}
			return toolDataToDefinition(tool, getAgentFileToolReferenceName(tool));
		}));
		for (const resource of this._sessionToolAliases.get(sessionResource) ?? [sessionResource]) {
			this._getSessionTools(resource).set(tools, undefined);
		}
	}

	moveSessionTools(source: URI, target: URI): void {
		if (this._uriIdentityService.extUri.isEqual(source, target)) {
			return;
		}
		const sourceTools = this._sessionTools.get(source);
		if (!sourceTools) {
			return;
		}
		const resources = distinct(
			[
				...(this._sessionToolAliases.get(source) ?? [source]),
				...(this._sessionToolAliases.get(target) ?? [target]),
			],
			resource => this._uriIdentityService.extUri.getComparisonKey(resource),
		);
		for (const resource of resources) {
			this._sessionToolAliases.set(resource, resources);
			this._getSessionTools(resource).set(sourceTools.get(), undefined);
		}
	}

	clearSessionTools(sessionResource: URI): void {
		for (const resource of this._sessionToolAliases.get(sessionResource) ?? [sessionResource]) {
			this._sessionTools.get(resource)?.set([], undefined);
			this._sessionTools.delete(resource);
			this._sessionToolAliases.delete(resource);
		}
	}

	acquireSessionTools(sessionResource: URI): IReference<IObservable<readonly ToolDefinition[]>> {
		const tools = this._getSessionTools(sessionResource);
		this._sessionToolObservers.set(sessionResource, (this._sessionToolObservers.get(sessionResource) ?? 0) + 1);
		let disposed = false;
		return {
			object: tools,
			dispose: () => {
				if (disposed) {
					return;
				}
				disposed = true;
				const observers = (this._sessionToolObservers.get(sessionResource) ?? 1) - 1;
				if (observers > 0) {
					this._sessionToolObservers.set(sessionResource, observers);
				} else {
					this._sessionToolObservers.delete(sessionResource);
					if (this._sessionTools.get(sessionResource) === tools && tools.get().length === 0) {
						this._sessionTools.delete(sessionResource);
						this._sessionToolAliases.delete(sessionResource);
					}
				}
			},
		};
	}

	private _getSessionTools(sessionResource: URI): ISettableObservable<readonly ToolDefinition[]> {
		let tools = this._sessionTools.get(sessionResource);
		if (!tools) {
			tools = observableValue(this, []);
			this._sessionTools.set(sessionResource, tools);
		}
		return tools;
	}

	private _getClientTools(sessionType: string): IObservable<readonly ToolDefinition[]> {
		let obs = this._clientToolsByType.get(sessionType);
		if (!obs) {
			obs = derived(reader => {
				const tools = this._allToolsObs.read(reader);
				const toolSets = this._allToolSetsObs.read(reader);
				const enablement = this._toolSetEnablementService.observe(sessionType).read(reader);
				const isCopilotSession = isCopilotAgentHostSessionType(sessionType);
				const semanticSearchTool = isCopilotSession
					? tools.find(tool => tool.id === CLIENT_SEMANTIC_SEARCH_TOOL_ID)
					: undefined;
				const enabledToolIds = new Set<string>();
				for (const ts of toolSets) {
					if (ts.deprecated) {
						continue;
					}
					for (const tool of ts.getTools(reader)) {
						if (isToolEnabledInSet(enablement, ts.id, tool.id)) {
							enabledToolIds.add(tool.id);
						}
					}
				}
				// This recomputes whenever tools, tool sets or their members change, so the full reference names are
				// computed once per recompute rather than once per tool.
				const getAgentFileToolReferenceName = createAgentFileToolReferenceNameResolver(this._toolsService);
				return coalesce(tools.filter(tool => tool.source.type !== 'mcp' && tool.id !== RenameToolId && (isCopilotSession || !tool.tags?.includes(COPILOT_AGENT_HOST_ONLY_TOOL_TAG)) && (enabledToolIds.has(tool.id) || tool === semanticSearchTool)).map(tool => {
					if (!isCopilotSession) {
						return toolDataToDefinition(tool, getAgentFileToolReferenceName(tool));
					}
					// Published under the SDK's built-in name so the session can override it.
					if (tool === semanticSearchTool) {
						return { ...toolDataToDefinition(tool, getAgentFileToolReferenceName(tool)), name: SEMANTIC_SEARCH_TOOL_NAME };
					}
					// Nothing else may claim the published name: two client tools cannot
					// share one SDK registration.
					if (tool.toolReferenceName === CLIENT_SEMANTIC_SEARCH_REFERENCE_NAME || tool.toolReferenceName === SEMANTIC_SEARCH_TOOL_NAME) {
						return undefined;
					}
					return toolDataToDefinition(tool, getAgentFileToolReferenceName(tool));
				}));
			});
			this._clientToolsByType.set(sessionType, obs);
		}
		return obs;
	}

	override dispose(): void {
		if (this._isDisposed) {
			return;
		}
		this._isDisposed = true;
		const scopes = [...this._scopes.values()];
		this._scopes.clear();
		const mcpServerSupportScopes = [...this._mcpServerSupportScopes.values()];
		this._mcpServerSupportScopes.clear();
		for (const scope of scopes) {
			scope.dispose();
		}
		for (const scope of mcpServerSupportScopes) {
			scope.dispose();
		}
		super.dispose();
	}

	private _removeScope(scopeKey: string, scope: AgentCustomizationScope): void {
		if (this._scopes.get(scopeKey) === scope) {
			this._scopes.delete(scopeKey);
			this._scopesChanged.trigger(undefined);
		}
	}

	private _removeMcpServerSupportScope(scopeKey: string, scope: AgentHostMcpServerSupportScope): void {
		if (this._mcpServerSupportScopes.get(scopeKey) === scope) {
			this._mcpServerSupportScopes.delete(scopeKey);
		}
	}
}

function normalizeRoots(roots: readonly URI[], extUri: IExtUri): readonly URI[] {
	const rootsByUri = new ResourceMap<URI>(root => extUri.getComparisonKey(root));
	for (const root of roots) {
		rootsByUri.set(root, root);
	}
	// Ordinal (not locale) ordering: this order feeds `getScopeKey`, whose hash
	// becomes an on-disk plugin cache directory name on the agent host side.
	return [...rootsByUri.values()].sort((a, b) => {
		const left = extUri.getComparisonKey(a);
		const right = extUri.getComparisonKey(b);
		return left < right ? -1 : left > right ? 1 : 0;
	});
}

/** Returns whether two working-directory sets describe the same customization scope. */
export function areCustomizationScopeRootsEqual(first: readonly URI[] | undefined, second: readonly URI[], extUri: IExtUri): boolean {
	const toComparisonKey = (root: URI) => extUri.getComparisonKey(root);
	const firstRoots = new ResourceSet(first ?? [], toComparisonKey);
	const secondRoots = new ResourceSet(second, toComparisonKey);
	return firstRoots.size === secondRoots.size && [...firstRoots].every(root => secondRoots.has(root));
}

function getScopeKey(roots: readonly URI[], extUri: IExtUri): string {
	return roots.map(root => extUri.getComparisonKey(root)).join('\n');
}

function getServiceScopeKey(sessionType: string, scopeKey: string): string {
	return JSON.stringify([sessionType, scopeKey]);
}

function createScopeAuthority(sessionType: string, scopeKey: string): string {
	return `${sessionType}-${hash(scopeKey)}`;
}

function createStandaloneScopeAuthority(sessionType: string, scopeKey: string): string {
	return `${createScopeAuthority(sessionType, scopeKey)}-standalone`;
}

/** Debounce window (ms) used to coalesce bursts of customization change events into a single re-resolution. */
const CUSTOMIZATION_UPDATE_DEBOUNCE_DELAY = 50;

registerSingleton(IAgentHostActiveClientService, AgentHostActiveClientService, InstantiationType.Delayed);
