/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PolicyUnavailableAgentHostContentProvider } from './agentHostPolicyUnavailableSession.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../../base/common/objects.js';
import { autorun, constObservable, derived, IObservable, observableFromEvent, observableSignalFromEvent, runOnChange } from '../../../../../../base/common/observable.js';
import { mark } from '../../../../../../base/common/performance.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { affectsAgentHostProviderPreference, COPILOT_CLI_AGENT_PROVIDER_ID, getPolicyUnavailableLocalAgentHostProviders, IAgentHostService, protectedResourcesRequireGitHubCopilotSignIn, shouldSurfaceLocalAgentHostProvider, type AgentProvider } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, createAgentHostResourceUriMapper, LOCAL_AGENT_HOST_AUTHORITY, registerLocalAgentHostWindowScheme } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { type ProtectedResourceMetadata } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { AuthRequiredReason, NotificationType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { type AgentInfo, type RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { CHATGPT_SUBSCRIPTION_MODEL_SOURCE_ID } from '../../../../../../platform/agentHost/common/agentModelSource.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { getVirtualWorkspaceScheme } from '../../../../../../platform/workspace/common/virtualWorkspace.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { WorkspaceHasVirtualContentContext } from '../../../../../common/contextkeys.js';
import { IAgentHostFileSystemService } from '../../../../../services/agentHost/common/agentHostFileSystemService.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ChatSessionsExtensions, IAsyncChatSessionActivationRegistry, IChatSessionsService, isLocalAgentHostTarget } from '../../../common/chatSessionsService.js';
import { ChatAgentLocation } from '../../../common/constants.js';
import { ICustomizationHarnessService } from '../../../common/customizationHarnessService.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { languageModelSourcePresentationRegistry } from '../../../common/languageModelSourcePresentation.js';
import { PromptsType, Target } from '../../../common/promptSyntax/promptTypes.js';
import { AgentCustomizationItemProvider } from './agentCustomizationItemProvider.js';
import { agentHostProviderHasBuiltInGitHubMcpServer, COPILOT_CHAT_GITHUB_MCP_COLLECTION_ID } from './agentHostMcpServerSupport.js';
import { createCustomizationMcpServerCompatibilityScope } from './agentHostMcpServerSupportScope.js';
import { AgentHostMcpServerMigrationProvider } from './agentHostMcpServerMigrationProvider.js';
import { AgentHostCustomizationMarketplaceInstallProvider } from './agentHostCustomizationMarketplaceInstallProvider.js';
import { AgentHostCustomizationHarness } from './agentHostCustomizationHarness.js';
import { supportsAgentHostCatalogManagement, supportsAgentHostPluginManagement } from '../../../../../../platform/agentHost/common/meta/agentHostCustomizationManagementMeta.js';
import { isComputerUseSetupPlatform } from './computerUseSetup.js';
import { AgentHostDownloadProgress } from './agentHostDownloadProgress.js';
import { autoAuthenticateMcpServer, authenticateAgentProtectedResourcesWithToken, authenticateProtectedResources, authenticateProtectedResourcesWithToken, AgentHostAuthenticationRecovery, AgentHostAuthTokenCache, resolveAuthenticationInteractively, revokeAuthenticationForRemovedSessions } from './agentHostAuth.js';
import { AgentHostLanguageModelProvider, agentHostProviderSupportsAutoModel } from './agentHostLanguageModelProvider.js';
import { IModelRouterIconService } from './modelRouterIconService.js';
import { AgentHostSessionHandler } from './agentHostSessionHandler.js';
import { AgentHostPromptCacheNotification } from './agentHostPromptCacheNotification.js';
import { AgentHostPolicyHelperNotification } from './agentHostPolicyHelperNotification.js';
import { AgentHostModelCatalogErrorNotification } from './agentHostModelCatalogErrorNotification.js';
import { IAgentHostActiveClientService } from './agentHostActiveClientService.js';
import { IAgentHostClientCustomizationsService } from './agentHostClientCustomizationsService.js';
import { IAgentHostCustomizationService } from './agentHostCustomizationService.js';
import { IAgentHostProtectedResourcesService } from './agentHostProtectedResourcesService.js';
import { AICustomizationManagementSection } from '../../../common/aiCustomizationWorkspaceService.js';
import { readAgentModelCatalogError, readAgentModelCatalogStatus } from '../../../../../../platform/agentHost/common/agentModelCatalogStatus.js';
import { observableConfigValue, observableContextKey } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { BrowserRemoteProxyEnabledSettingId } from '../../../../browserView/common/browserView.js';
import { IChatViewSessionsListService } from '../../../common/chatViewSessionsListService.js';

const LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX = 'agent-host-';

languageModelSourcePresentationRegistry.register({
	ownerVendor: 'agent-host-codex',
	sourceId: CHATGPT_SUBSCRIPTION_MODEL_SOURCE_ID,
	label: localize('agentHostModelSource.chatGPT.label', "ChatGPT"),
	icon: Codicon.openai,
	description: localize('agentHostModelSource.chatGPT.description', "Models provided by your ChatGPT subscription"),
});

/**
 * Lets the chat sessions service wait for a local agent host's provider of a session type before it resolves its chats
 * ({@link IAsyncChatSessionActivationRegistry}): created as the window starts, before the installed extensions register, which
 * the service waits for before it asks.
 */
export class LocalAgentHostActivationContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.localAgentHostActivation';

	constructor(
		@IAgentHostEnablementService private readonly _agentHostEnablementService: IAgentHostEnablementService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IChatViewSessionsListService private readonly _chatViewSessionsListService: IChatViewSessionsListService,
	) {
		super();
		this._register(Registry.as<IAsyncChatSessionActivationRegistry>(ChatSessionsExtensions.AsyncActivation).register({
			matchSessionType: sessionType => isLocalAgentHostTarget(sessionType),
			waitForActivation: (_accessor, sessionType) => this._waitForActivation(sessionType),
		}));
	}

	private async _waitForActivation(sessionType: string): Promise<boolean> {
		const agentHostService = this._agentHostService;
		const configurationService = this._configurationService;
		const surfacesAllAgents = this._chatViewSessionsListService.surfacesAllLocalAgentHostAgents;
		if (!this._agentHostEnablementService.enabled.get()) {
			return false;
		}

		const provider = getLocalAgentHostProviderForSessionType(sessionType);
		if (!provider) {
			return false;
		}

		while (true) {
			if (getPolicyUnavailableLocalAgentHostProviders(configurationService, surfacesAllAgents.get()).includes(provider)) {
				return true;
			}
			const rootState = agentHostService.rootState.value;
			if (rootState instanceof Error) {
				return false;
			}
			if (rootState) {
				return rootState.agents.some(agent => agent.provider === provider && shouldSurfaceLocalAgentHostProvider(agent.provider, configurationService, surfacesAllAgents.get()));
			}

			const changed = await Promise.race([
				Event.toPromise(agentHostService.rootState.onDidChange).then(() => true),
				Event.toPromise(agentHostService.onAgentHostExit).then(() => false),
			]);
			if (!changed) {
				return false;
			}
		}
	}
}

registerWorkbenchContribution2(LocalAgentHostActivationContribution.ID, LocalAgentHostActivationContribution, WorkbenchPhase.BlockStartup);

function getLocalAgentHostProviderForSessionType(sessionType: string): AgentProvider | undefined {
	if (!isLocalAgentHostTarget(sessionType) || !sessionType.startsWith(LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX)) {
		return undefined;
	}
	return sessionType.slice(LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX.length) || undefined;
}

export { AgentHostSessionHandler } from './agentHostSessionHandler.js';

/**
 * Discovers available agents from the agent host process and dynamically
 * registers each one as a chat session type with its own session handler,
 * customization harness, and language model provider.
 *
 * Gated on Agent Host runtime availability.
 */
export class AgentHostContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostContribution';

	private readonly _agentRegistrations = this._register(new DisposableMap<AgentProvider, DisposableStore>());
	private readonly _historyRegistrations = this._register(new DisposableMap<AgentProvider, IDisposable>());
	/** Model providers keyed by agent provider, for pushing model updates. */
	private readonly _modelProviders = new Map<AgentProvider, AgentHostLanguageModelProvider>();

	/** Dedupes redundant `authenticate` RPCs when the resolved token hasn't changed. */
	private readonly _authTokenCache = new AgentHostAuthTokenCache();
	private readonly _authRecovery: AgentHostAuthenticationRecovery;

	private readonly _isSessionsWindow: boolean;
	/** Whether it registers every agent, as the Agents window does, rather than only the agents editor windows show. */
	private readonly _surfacesAllAgents: IObservable<boolean>;
	private readonly _isLocalAgentHost: boolean;
	private readonly _onDidChangeVirtualWorkspaceContent: Event<void> | undefined;
	/** A remote window's canvases load through the remote, so they require remote browser proxying. */
	private readonly _canvasPresentationAvailable: IObservable<boolean>;
	private readonly _connectionAuthority: string;
	private readonly _enableSmokeTestDriver: boolean;
	private _initialized = false;
	private readonly _enablementStore = this._register(new MutableDisposable<DisposableStore>());
	private _authenticationGeneration = 0;
	private _didStartInitialAuthentication = false;
	private _promptCacheNotification: AgentHostPromptCacheNotification | undefined;
	private _policyHelperNotification: AgentHostPolicyHelperNotification | undefined;

	constructor(
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IChatSessionsService private readonly _chatSessionsService: IChatSessionsService,
		@IDefaultAccountService private readonly _defaultAccountService: IDefaultAccountService,
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
		@ILogService private readonly _logService: ILogService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IAgentHostFileSystemService private readonly _agentHostFileSystemService: IAgentHostFileSystemService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ICustomizationHarnessService private readonly _customizationHarnessService: ICustomizationHarnessService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IAgentHostActiveClientService private readonly _activeClientService: IAgentHostActiveClientService,
		@IAgentHostClientCustomizationsService private readonly _clientCustomizations: IAgentHostClientCustomizationsService,
		@IAgentHostCustomizationService private readonly _agentHostCustomizationService: IAgentHostCustomizationService,
		@IAgentHostProtectedResourcesService private readonly _protectedResourcesService: IAgentHostProtectedResourcesService,
		@IAgentHostEnablementService private readonly _agentHostEnablementService: IAgentHostEnablementService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IChatViewSessionsListService chatViewSessionsListService: IChatViewSessionsListService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IModelRouterIconService private readonly _modelRouterIconService: IModelRouterIconService,
	) {
		super();
		this._authRecovery = this._instantiationService.createInstance(AgentHostAuthenticationRecovery);
		this._isSessionsWindow = environmentService.isSessionsWindow;
		this._surfacesAllAgents = chatViewSessionsListService.surfacesAllLocalAgentHostAgents;
		this._isLocalAgentHost = !environmentService.remoteAuthority;
		this._canvasPresentationAvailable = this._isLocalAgentHost ? constObservable(true) : observableConfigValue(BrowserRemoteProxyEnabledSettingId, false, this._configurationService);
		this._connectionAuthority = environmentService.remoteAuthority ? agentHostAuthority(`vscode-remote://${environmentService.remoteAuthority}`) : LOCAL_AGENT_HOST_AUTHORITY;
		this._enableSmokeTestDriver = !!environmentService.enableSmokeTestDriver;

		if (this._isLocalAgentHost && !this._isSessionsWindow) {
			const workspaceHasVirtualContent = observableContextKey<boolean>(WorkspaceHasVirtualContentContext.key, contextKeyService);
			this._onDidChangeVirtualWorkspaceContent = Event.signal(Event.fromObservable(workspaceHasVirtualContent, this._store));
		}

		this._register(autorun(reader => {
			const enabled = this._agentHostEnablementService.enabled.read(reader);
			if (enabled) {
				const wasInitialized = this._initialized;
				this._initialize();
				this._enable();
				const current = this._agentHostService.rootState.value;
				if (wasInitialized) {
					this._handleRootStateChange(current);
				}
			} else {
				this._authenticationGeneration++;
				this._authTokenCache.clear();
				this._authRecovery.clear();
				this._enablementStore.clear();
				this._agentHostService.setAuthenticationPending(false);
				this._agentRegistrations.clearAndDisposeAll();
				this._historyRegistrations.clearAndDisposeAll();
				this._modelProviders.clear();
			}
		}));
	}

	private _initialize(): void {
		if (this._initialized) {
			return;
		}
		this._initialized = true;
		this._promptCacheNotification = this._register(this._instantiationService.createInstance(AgentHostPromptCacheNotification));
		if (this._isLocalAgentHost) {
			this._policyHelperNotification = this._register(this._instantiationService.createInstance(AgentHostPolicyHelperNotification));
		}
		this._register(this._agentHostFileSystemService.registerAuthority(LOCAL_AGENT_HOST_AUTHORITY, this._agentHostService));
		// Files of an open virtual workspace that local sessions report are this window's own, so it reads them directly.
		const virtualWorkspaceScheme = this._isLocalAgentHost ? getVirtualWorkspaceScheme(this._workspaceContextService.getWorkspace()) : undefined;
		if (virtualWorkspaceScheme) {
			this._register(registerLocalAgentHostWindowScheme(virtualWorkspaceScheme));
		}

		// React to root state changes (agent discovery / removal)
		this._register(this._agentHostService.rootState.onDidChange(rootState => {
			this._handleRootStateChange(rootState);
		}));

		// Process initial root state if already available
		const initialRootState = this._agentHostService.rootState.value;
		this._handleRootStateChange(initialRootState);

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (!affectsAgentHostProviderPreference(e, this._surfacesAllAgents.get())) {
				return;
			}
			const current = this._agentHostService.rootState.value;
			this._handleRootStateChange(current);
		}));
		// The agents a window surfaces change too as it starts or stops showing the sessions of the Agents window
		this._register(runOnChange(this._surfacesAllAgents, () => this._handleRootStateChange(this._agentHostService.rootState.value)));
	}

	private _enable(): void {
		if (this._enablementStore.value) {
			return;
		}
		const store = new DisposableStore();
		if (this._agentHostService.registerMcpAuthenticationHandler) {
			// Chat session URIs have no authority; retain that identity for remembered MCP grants.
			store.add(this._agentHostService.registerMcpAuthenticationHandler(request =>
				this._instantiationService.invokeFunction(autoAuthenticateMcpServer, this._agentHostService, { scheme: AGENT_HOST_SCHEME, authority: '' }, request.serverName, request.auth, request.target)));
		}
		store.add(this._agentHostService.onDidNotification(notification => {
			if (notification.type !== NotificationType.AuthRequired) {
				return;
			}
			this._authenticateNotificationResource(notification.resource, notification.reason);
		}));
		store.add(this._defaultAccountService.onDidChangeDefaultAccount(() => {
			this._authenticateWithServer(this._getRootAgents()).catch(() => { /* best-effort */ });
		}));
		store.add(this._authenticationService.onDidRegisterAuthenticationProvider(() => {
			this._authenticateWithServer(this._getRootAgents()).catch(() => { /* best-effort */ });
		}));
		store.add(this._authenticationService.onDidChangeSessions(event => {
			void this._handleAuthenticationSessionsChanged(event.providerId, event.event.removed ?? []);
		}));

		// Surface the agent host's lazy, first-use SDK download as a progress
		// notification. The Agents window renders this via its own sessions
		// provider (`BaseAgentHostSessionsProvider`), so only wire it up here
		// for regular editor windows to avoid duplicate notifications (this
		// contribution runs in both windows). The matching `createSession`
		// opt-in (`progressToken`) lives in the editor-window session handlers.
		if (!this._isSessionsWindow) {
			const downloadProgress = store.add(this._instantiationService.createInstance(AgentHostDownloadProgress));
			store.add(this._agentHostService.onDidNotification(n => {
				if (n.type === NotificationType.Progress) {
					downloadProgress.handleProgress(n);
				}
			}));
		}
		this._enablementStore.value = store;
	}

	private _shouldRegisterAgent(provider: AgentProvider): boolean {
		return shouldSurfaceLocalAgentHostProvider(provider, this._configurationService, this._surfacesAllAgents.get());
	}

	private _handleRootStateChange(rootState: RootState | Error | undefined): void {
		if (!this._agentHostEnablementService.enabled.get()) {
			return;
		}
		const allowed = rootState && !(rootState instanceof Error) ? rootState.agents.filter(a => this._shouldRegisterAgent(a.provider)) : undefined;
		const incoming = allowed ? new Set(allowed.map(a => a.provider)) : undefined;

		for (const [provider] of this._agentRegistrations) {
			if (!this._shouldRegisterAgent(provider) || incoming?.has(provider) === false) {
				this._agentRegistrations.deleteAndDispose(provider);
				this._modelProviders.delete(provider);
			}
		}

		const unavailable = new Set(getPolicyUnavailableLocalAgentHostProviders(this._configurationService, this._surfacesAllAgents.get()));
		for (const [provider] of this._historyRegistrations) {
			if (!unavailable.has(provider)) {
				this._historyRegistrations.deleteAndDispose(provider);
			}
		}
		for (const provider of unavailable) {
			if (!this._historyRegistrations.has(provider)) {
				this._historyRegistrations.set(provider, this._chatSessionsService.registerChatSessionContentProvider(`agent-host-${provider}`, this._instantiationService.createInstance(PolicyUnavailableAgentHostContentProvider)));
			}
		}
		if (!allowed || !rootState || rootState instanceof Error) {
			return;
		}

		// Authenticate using protectedResources from agent info. Only auth the
		// allowed agents so a suppressed provider (e.g. EH-preferred Claude in
		// this window) doesn't trigger token resolution work for an
		// implementation we're not going to bridge.
		this._authenticateWithServer(allowed)
			.catch(() => { /* best-effort */ });

		// Register new agents and push model updates to existing ones
		for (const agent of allowed) {
			if (!this._agentRegistrations.has(agent.provider)) {
				this._registerAgent(agent, rootState.modelSources);
			} else {
				// Push updated models to existing model provider
				const modelProvider = this._modelProviders.get(agent.provider);
				modelProvider?.updateModels(agent.models, rootState.modelSources);
			}
		}
	}

	private _registerAgent(agent: AgentInfo, sources: RootState['modelSources']): void {
		const store = new DisposableStore();
		this._agentRegistrations.set(agent.provider, store);
		const sessionType = `agent-host-${agent.provider}`;
		const agentId = sessionType;
		const vendor = sessionType;
		const ahService = this._agentHostService;
		const onDidChangeAvailability = agent.provider === COPILOT_CLI_AGENT_PROVIDER_ID ? undefined : this._onDidChangeVirtualWorkspaceContent;

		// Chat session contribution.
		store.add(this._chatSessionsService.registerChatSessionContribution({
			type: sessionType,
			name: agentId,
			displayName: agent.displayName,
			description: agent.description,
			when: onDidChangeAvailability ? WorkspaceHasVirtualContentContext.negate().serialize() : undefined,
			onDidChangeAvailability,
			locations: agent.provider === 'copilotcli' ? [ChatAgentLocation.Chat, ChatAgentLocation.Terminal, ChatAgentLocation.EditorInline] : undefined,
			customAgentTarget: this._isSessionsWindow ? undefined : Target.GitHubCopilot,
			canDelegate: true,
			requiresCustomModels: true,
			supportsAutoModel: agentHostProviderSupportsAutoModel(agent.provider),
			// Derived live from the agent's currently-advertised protected resources
			// (via the protected-resources service): an agent that marks the GitHub
			// Copilot resource `required: false` (Claude in native mode, Codex on
			// OpenAI) is usable without signing in. Falls back to "required" until the
			// agent host resolves. The paired `onDidChangeRequiresCopilotSignIn` lets
			// the sessions service re-evaluate this when the set changes.
			requiresCopilotSignIn: () => {
				const resources = this._protectedResourcesService.getProtectedResources(agent.provider);
				return resources !== undefined ? protectedResourcesRequireGitHubCopilotSignIn(resources) : true;
			},
			onDidChangeRequiresCopilotSignIn: Event.signal(Event.filter(this._protectedResourcesService.onDidChange, provider => provider === agent.provider, store)),
			agentHostProviderId: agent.provider,
			supportsDelegation: false,
			capabilities: {
				supportsCheckpoints: true,
				supportsFileAttachments: true,
				supportsPromptAttachments: true,
				supportsImageAttachments: true,
				get terminalCommandPrefix() {
					return ahService.initializeResult.get()?.terminalCommandPrefix;
				}
			},
		}));

		const syncProvider = this._activeClientService.getSyncProvider(sessionType);
		const modelCatalogueStatus = observableFromEvent(this, this._agentHostService.rootState.onDidChange, () =>
			readAgentModelCatalogStatus(this._agentHostService.rootState.value, agent.provider));
		store.add(this._instantiationService.createInstance(AgentHostModelCatalogErrorNotification, sessionType, observableFromEvent(this, this._agentHostService.rootState.onDidChange, () =>
			readAgentModelCatalogError(this._agentHostService.rootState.value, agent.provider))));
		// The management UI remains ambient while individual sessions use their working-directory scopes.
		const ambientScope = store.add(this._activeClientService.acquireScope(sessionType, []));

		// Local mode IDs keep the ambient wrapping that predates connection resource mappers.
		const itemProvider = store.add(this._instantiationService.createInstance(AgentCustomizationItemProvider, { clientId: ahService.clientId, resourceUris: this._isLocalAgentHost ? createAgentHostResourceUriMapper(LOCAL_AGENT_HOST_AUTHORITY) : ahService.resourceUris }, undefined,
			syncedUri => this._activeClientService.getOrigin(syncedUri)));
		itemProvider.setDraftCustomAgents(ambientScope.customAgents);
		// Only the Copilot runtime runs the hooks declared in custom agent files.
		itemProvider.setListsCustomAgentHooks(agent.provider === 'copilotcli');
		// Only the local agent host shares the client's file system, and only Copilot reads hooks from the same kind of files.
		if (this._isLocalAgentHost && agent.provider === 'copilotcli') {
			itemProvider.listHooksNotRunning(() => this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri));
		}
		itemProvider.setDraftCustomizations(ambientScope.customizations);
		itemProvider.setClientPluginEnablement(pluginUri => this._clientCustomizations.getPluginEnablement(pluginUri));
		const marketplaceInstallProvider = agent.provider === 'copilotcli'
			? store.add(this._instantiationService.createInstance(
				AgentHostCustomizationMarketplaceInstallProvider,
				agent.provider,
				() => this._resolveMarketplaceAuthenticationInteractively(this._protectedResourcesService.getProtectedResources(agent.provider) ?? []),
				undefined,
			))
			: undefined;
		const marketplaceManagementProvider = marketplaceInstallProvider
			&& this._agentHostService.listPluginMarketplaces
			&& this._agentHostService.addPluginMarketplace
			&& this._agentHostService.browsePluginMarketplace
			&& this._agentHostService.removePluginMarketplace
			&& this._agentHostService.refreshPluginMarketplaces
			? marketplaceInstallProvider
			: undefined;
		// A restart replaces the protocol client, and with it the handshake that advertises the capabilities.
		const hostStarted = observableSignalFromEvent(this, ahService.onAgentHostStart);
		const capabilities = derived(this, reader => {
			hostStarted.read(reader);
			const initialized = ahService.initializeResult.read(reader);
			return { pluginManagement: supportsAgentHostPluginManagement(initialized), catalogManagement: supportsAgentHostCatalogManagement(initialized) };
		});
		const operations = store.add(this._instantiationService.createInstance(AgentHostCustomizationHarness, sessionType, {
			management: marketplaceInstallProvider,
			capabilities,
			mcpConfigurationLabel: agent.displayName,
		}));
		store.add(this._customizationHarnessService.registerExternalHarness({
			id: sessionType,
			label: agent.displayName,
			icon: ThemeIcon.fromId(Codicon.server.id),
			customAgentTarget: agent.provider === 'copilotcli' ? Target.GitHubCopilot : undefined,
			modelCatalogueStatus,
			// The Tools section is surfaced for the Copilot CLI agent host only.
			hiddenSections: agent.provider === 'copilotcli' ? [AICustomizationManagementSection.Prompts] : [AICustomizationManagementSection.Tools, AICustomizationManagementSection.Prompts],
			hideGenerateButton: true,
			showGenerateButtonFor: agent.provider === 'copilotcli' ? [PromptsType.hook] : undefined,
			syncProvider,
			itemProvider,
			hiddenMcpServerCollectionIds: agentHostProviderHasBuiltInGitHubMcpServer(agent.provider) ? [COPILOT_CHAT_GITHUB_MCP_COLLECTION_ID] : undefined,
			mcpServerCompatibilityProvider: agent.provider === 'copilotcli' ? {
				acquire: sessionResource => createCustomizationMcpServerCompatibilityScope(
					this._agentHostCustomizationService.onDidChangeCustomizations,
					() => this._agentHostCustomizationService.getClientWorkingDirectoryUris(sessionResource),
					roots => this._activeClientService.acquireMcpServerSupportScope(sessionType, roots),
				),
			} : undefined,
			mcpServerMigrationProvider: agent.provider === 'copilotcli'
				? store.add(this._instantiationService.createInstance(AgentHostMcpServerMigrationProvider))
				: undefined,
			mcpConfigurationProvider: marketplaceInstallProvider && this._agentHostService.addMcpServerConfiguration
				? marketplaceInstallProvider
				: undefined,
			pluginInstallProvider: marketplaceInstallProvider && this._agentHostService.installPlugin
				? marketplaceInstallProvider
				: undefined,
			marketplaceInstallProvider,
			marketplaceSearchProvider: marketplaceInstallProvider,
			marketplaceManagementProvider,
			operations,
			pluginUpdateProvider: marketplaceManagementProvider
				&& this._agentHostService.checkPluginUpdates
				&& this._agentHostService.updatePlugins
				? marketplaceManagementProvider
				: undefined,
		}));

		// Session handler
		const sessionHandler = store.add(this._instantiationService.createInstance(AgentHostSessionHandler, {
			provider: agent.provider,
			agentId,
			sessionType,
			fullName: agent.displayName,
			description: agent.description,
			connection: this._agentHostService,
			connectionAuthority: this._connectionAuthority,
			mirrorsPermissionGrants: this._isLocalAgentHost,
			supportsCanvasPresentation: !isWeb && agent.provider === 'copilotcli' ? this._canvasPresentationAvailable : undefined,
			supportsManagedPluginRetry: this._isLocalAgentHost && agent.provider === 'copilotcli' && !!this._agentHostService.retryManagedPlugins,
			supportsComputerUseSetup: this._isLocalAgentHost && agent.provider === 'copilotcli' && isComputerUseSetupPlatform(),
			onSessionMaterialized: resource => this._chatSessionsService.notifySessionMaterialized?.(resource),
			resolveAuthentication: (resources) => this._resolveAuthenticationInteractively(resources),
			promptCacheNotification: this._promptCacheNotification,
			policyHelperNotification: this._isLocalAgentHost && agent.provider === 'copilotcli' ? this._policyHelperNotification : undefined,
		}));
		store.add(this._chatSessionsService.registerChatSessionContentProvider(sessionType, sessionHandler));

		// Language model provider.
		// Order matters: `updateModels` must be called after
		// `registerLanguageModelProvider` so the initial `onDidChange` is observed.
		// One vendor descriptor for this harness. Claude's `anthropic`/`copilot`
		// model groups (per-session provider selection) resolve their display names
		// from the Copilot extension's pre-existing vendors, so registering them
		// here would add nothing and risk clobbering those shared vendors on dispose.
		const vendorDescriptor = { vendor, displayName: agent.displayName, configuration: undefined, managementCommand: undefined, when: undefined };
		this._languageModelsService.deltaLanguageModelChatProviderDescriptors([vendorDescriptor], []);
		store.add(toDisposable(() => this._languageModelsService.deltaLanguageModelChatProviderDescriptors([], [vendorDescriptor])));
		const modelProvider = store.add(new AgentHostLanguageModelProvider(sessionType, vendor, this._languageModelsService, uri => this._agentHostService.resourceUris.fromAgentHost(uri), undefined, this._modelRouterIconService));
		this._modelProviders.set(agent.provider, modelProvider);
		store.add(toDisposable(() => this._modelProviders.delete(agent.provider)));
		store.add(this._languageModelsService.registerLanguageModelProvider(vendor, modelProvider));
		modelProvider.updateModels(agent.models, sources);

	}

	private async _handleAuthenticationSessionsChanged(providerId: string, removedSessions: readonly AuthenticationSession[]): Promise<void> {
		const agents = this._getRootAgents();
		if (removedSessions.length > 0) {
			const generation = this._authenticationGeneration;
			try {
				await this._instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, agents, providerId, removedSessions, {
					authTokenCache: this._authTokenCache,
					logPrefix: '[AgentHost]',
					isCurrent: () => this._isAuthenticationCurrent(generation),
					authenticate: request => this._authenticateIfCurrent(request, generation),
				});
			} catch (error) {
				if (!isCancellationError(error)) {
					this._logService.error('[AgentHost] Failed to revoke removed authentication session', error);
				}
			}
		}
		await this._authenticateWithServer(this._getRootAgents());
	}

	private _getRootAgents(): readonly AgentInfo[] {
		const rootState = this._agentHostService.rootState.value;
		const agents = (rootState && !(rootState instanceof Error)) ? rootState.agents : [];
		return agents.filter(a => this._shouldRegisterAgent(a.provider));
	}

	/**
	 * Authenticate using protectedResources from agent info in root state.
	 * Resolves tokens via the standard VS Code authentication service.
	 */
	private async _authenticateWithServer(agents: readonly AgentInfo[]): Promise<void> {
		const generation = this._authenticationGeneration;
		if (!this._isAuthenticationCurrent(generation)) {
			return;
		}
		const isInitialAuthentication = agents.length > 0 && !this._didStartInitialAuthentication;
		if (isInitialAuthentication) {
			this._didStartInitialAuthentication = true;
			mark('code/agentHost/willAuthenticate');
		}
		this._agentHostService.setAuthenticationPending(true);
		const startedResources = agents.flatMap(agent => agent.protectedResources ?? []);
		// The host may replace its resources while the round waits; the change that replaced them started a round for the new list.
		// An absent or failed root state is not a replacement, so no successor would settle for it.
		const isCurrent = () => {
			const rootState = this._agentHostService.rootState.value;
			return this._isAuthenticationCurrent(generation)
				&& (!rootState || rootState instanceof Error
					|| equals(startedResources, this._getRootAgents().flatMap(agent => agent.protectedResources ?? [])));
		};
		try {
			const testToken = this._getScenarioAutomationToken();
			if (testToken !== undefined) {
				await authenticateAgentProtectedResourcesWithToken(agents, testToken, {
					authTokenCache: this._authTokenCache,
					isCurrent,
					authenticate: request => this._authenticateIfCurrent(request, generation),
				});
				return;
			}
			await this._instantiationService.invokeFunction(authenticateProtectedResources, agents, {
				authTokenCache: this._authTokenCache,
				logPrefix: '[AgentHost]',
				isCurrent,
				authenticate: request => this._authenticateIfCurrent(request, generation),
			});
		} catch (err) {
			if (!isCancellationError(err)) {
				this._logService.error('[AgentHost] Failed to authenticate with server', err);
			}
		} finally {
			if (isCurrent()) {
				this._agentHostService.setAuthenticationPending(false);
			}
			if (isInitialAuthentication) {
				mark('code/agentHost/didAuthenticate');
			}
		}
	}

	private _authenticateNotificationResource(protectedResource: ProtectedResourceMetadata, reason: AuthRequiredReason | undefined): void {
		const generation = this._authenticationGeneration;
		if (!this._isAuthenticationCurrent(generation)) {
			return;
		}
		this._agentHostService.setAuthenticationPending(true);
		this._instantiationService.invokeFunction(accessor => this._authRecovery.recover(accessor, protectedResource, {
			authTokenCache: this._authTokenCache,
			logPrefix: '[AgentHost]',
			isCurrent: () => this._isAuthenticationCurrent(generation),
			authenticate: request => this._authenticateIfCurrent(request, generation),
		}, reason))
			.catch(err => {
				if (!isCancellationError(err)) {
					this._logService.error(`[AgentHost] Failed to authenticate notified resource ${protectedResource.resource}`, err);
				}
			})
			.finally(() => {
				if (this._isAuthenticationCurrent(generation)) {
					this._agentHostService.setAuthenticationPending(false);
				}
			});
	}

	/**
	 * Interactively prompt the user to authenticate when the server requires it.
	 * Uses protectedResources from root state, resolves the auth provider,
	 * creates a session (which triggers the login UI), and pushes the token
	 * to the server. Returns true if authentication succeeded.
	 */
	private async _resolveAuthenticationInteractively(protectedResources: readonly ProtectedResourceMetadata[]): Promise<boolean> {
		return this._resolveAuthenticationInteractivelyForSession(protectedResources);
	}

	private async _resolveMarketplaceAuthenticationInteractively(protectedResources: readonly ProtectedResourceMetadata[]): Promise<boolean> {
		if (this._getScenarioAutomationToken() !== undefined) {
			return this._resolveAuthenticationInteractivelyForSession(protectedResources);
		}
		const account = this._defaultAccountService.currentDefaultAccount
			?? await this._defaultAccountService.getDefaultAccount()
			?? await this._defaultAccountService.signIn();
		return account ? this._resolveAuthenticationInteractivelyForSession(protectedResources, account.sessionId) : false;
	}

	private async _resolveAuthenticationInteractivelyForSession(protectedResources: readonly ProtectedResourceMetadata[], preferredSessionId?: string): Promise<boolean> {
		const generation = this._authenticationGeneration;
		if (!this._isAuthenticationCurrent(generation)) {
			return false;
		}
		const testToken = this._getScenarioAutomationToken();
		if (testToken !== undefined) {
			await authenticateProtectedResourcesWithToken(protectedResources, testToken, {
				authTokenCache: this._authTokenCache,
				isCurrent: () => this._isAuthenticationCurrent(generation),
				authenticate: request => this._authenticateIfCurrent(request, generation),
			});
			return protectedResources.length > 0;
		}
		return this._instantiationService.invokeFunction(resolveAuthenticationInteractively, protectedResources, {
			authTokenCache: this._authTokenCache,
			logPrefix: '[AgentHost]',
			preferredSessionId,
			isCurrent: () => this._isAuthenticationCurrent(generation),
			authenticate: request => this._authenticateIfCurrent(request, generation),
		});
	}

	private _getScenarioAutomationToken(): string | undefined {
		// Smoke-test escape hatch.
		if (!this._enableSmokeTestDriver) {
			return undefined;
		}
		const token = this._configurationService.getValue('chat.agentHost.unsafeTestToken');
		return typeof token === 'string' && token.length > 0 ? token : undefined;
	}

	private _isAuthenticationCurrent(generation: number): boolean {
		return generation === this._authenticationGeneration && this._agentHostEnablementService.enabled.get();
	}

	private _authenticateIfCurrent(request: { resource: string; scopes?: readonly string[]; token: string }, generation: number): Promise<unknown> {
		if (!this._isAuthenticationCurrent(generation)) {
			return Promise.reject(new CancellationError());
		}
		return this._agentHostService.authenticate(request);
	}
}
