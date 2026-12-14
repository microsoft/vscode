/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { CancellationError, isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../base/common/objects.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { equalsIgnoreCase } from '../../../../../base/common/strings.js';
import { autorun, constObservable, ISettableObservable, observableFromEvent } from '../../../../../base/common/observable.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, normalizeRemoteAgentHostAddress } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostProtocolClient } from '../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { IAgentHostAdvertisedAuthenticationResolver } from '../../../../../platform/agentHost/common/agentHostAdvertisedAuthentication.js';
import { type AgentProvider, type AuthenticateParams, type AuthenticateResult } from '../../../../../platform/agentHost/common/agent.js';
import { type IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { supportsAgentHostPluginManagement, supportsAgentHostCatalogManagement } from '../../../../../platform/agentHost/common/meta/agentHostCustomizationManagementMeta.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, getEntryAddress, getWorkspaceRemoteAgentHostAddresses } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { type ProtectedResourceMetadata } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { type AgentInfo, type RootState } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { AuthRequiredReason, NotificationType, type INotification } from '../../../../../platform/agentHost/common/state/sessionActions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { autoAuthenticateMcpServer, authenticateAgentProtectedResourcesWithToken, authenticateProtectedResources, authenticateProtectedResourcesWithToken, AgentHostAuthenticationRecovery, AgentHostAuthTokenCache, resolveAuthenticationInteractively, revokeAuthenticationForRemovedSessions } from '../agentSessions/agentHost/agentHostAuth.js';
import { AgentHostLanguageModelProvider, agentHostProviderSupportsAutoModel } from '../agentSessions/agentHost/agentHostLanguageModelProvider.js';
import { IAgentHostModelRouterStatusService } from '../agentSessions/agentHost/agentHostModelRouterStatusService.js';
import { AgentHostSessionHandler } from '../agentSessions/agentHost/agentHostSessionHandler.js';
import { AgentHostDownloadProgress } from '../agentSessions/agentHost/agentHostDownloadProgress.js';
import { AgentHostModelCatalogErrorNotification } from '../agentSessions/agentHost/agentHostModelCatalogErrorNotification.js';
import { IAgentHostActiveClientService } from '../agentSessions/agentHost/agentHostActiveClientService.js';
import { IAgentHostClientCustomizationsService } from '../agentSessions/agentHost/agentHostClientCustomizationsService.js';
import { IAgentHostSessionCreation, IAgentHostSessionWorkingDirectoryResolver, RequestedWorkingDirectory } from '../agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { AgentCustomizationItemProvider } from '../agentSessions/agentHost/agentCustomizationItemProvider.js';
import { AgentHostCustomizationMarketplaceInstallProvider } from '../agentSessions/agentHost/agentHostCustomizationMarketplaceInstallProvider.js';
import { AgentHostCustomizationHarness } from '../agentSessions/agentHost/agentHostCustomizationHarness.js';
import { AgentHostSessionListController } from '../agentSessions/agentHost/agentHostSessionListController.js';
import { AgentHostSessionListStore } from '../agentSessions/agentHost/agentHostSessionListStore.js';
import { MovedChatEditorRetargeter } from '../agentSessions/agentHost/agentHostChatMoveEditors.js';
import { Target } from '../../common/promptSyntax/promptTypes.js';
import { readAgentModelCatalogError, readAgentModelCatalogStatus } from '../../../../../platform/agentHost/common/agentModelCatalogStatus.js';
import { ChatSessionsExtensions, IAsyncChatSessionActivationRegistry, IChatSessionsService } from '../../common/chatSessionsService.js';
import { ICustomizationHarnessService } from '../../common/customizationHarnessService.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { IAgentHostFileSystemService } from '../../../../services/agentHost/common/agentHostFileSystemService.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { findRemoteAgentHostSessionTypeAuthority, isCopilotAgentHostProvider, isRemoteAgentHostSessionType, remoteAgentHostSessionTypeId } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { createRemoteAgentHarnessDescriptor, RemoteAgentPluginController } from './remoteAgentHostCustomizationHarness.js';
import { RemoteAgentHostLogForwarder } from './remoteAgentHostLogForwarder.js';
import { authenticateWithConnectionCustomization, IRemoteAgentHostConnectionCustomizationService, RemoteAgentHostSessionPreparation } from './remoteAgentHostConnectionCustomization.js';
import { IAgentHostTerminalService } from '../../../terminal/browser/agentHostTerminalService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { isCloudSandboxConnectionAddress, isUserLocalCloudSandboxConnectionAddress } from './cloudSandboxConnectionCustomization.js';
import { IRemoteAgentHostAuthenticationService } from './remoteAgentHostAuthentication.js';
import { CloudSandboxModels } from './cloudSandboxModels.js';
import { CLOUD_SANDBOX_AGENT_PROVIDER } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { getAgentHostScenarioAutomationToken } from './remoteAgentHostAuthenticationResolver.js';
import { IGitHubEnvironmentWorkspaceService } from './gitHubEnvironmentWorkspaceConnector.js';

Registry.as<IAsyncChatSessionActivationRegistry>(ChatSessionsExtensions.AsyncActivation).register({
	matchSessionType: sessionType => isRemoteAgentHostSessionType(sessionType),
	waitForActivation: waitForRemoteAgentHostActivation,
});

async function waitForRemoteAgentHostActivation(accessor: ServicesAccessor, sessionType: string): Promise<boolean> {
	const remoteAgentHostService = accessor.get(IRemoteAgentHostService);
	const address = getAddressForSessionType(sessionType, remoteAgentHostService);
	if (!address) {
		return false;
	}

	while (true) {
		const connection = remoteAgentHostService.getConnection(address);
		if (connection) {
			const rootState = connection.rootState.value;
			if (rootState instanceof Error) {
				return false;
			}
			if (rootState) {
				const authority = agentHostAuthority(address);
				return rootState.agents.some(agent => remoteAgentHostSessionTypeId(authority, agent.provider) === sessionType);
			}

			await Promise.race([
				Event.toPromise(connection.rootState.onDidChange),
				Event.toPromise(remoteAgentHostService.onDidChangeConnections),
			]);
			continue;
		}

		const connectionInfo = remoteAgentHostService.connections.find(connection => connection.address === address);
		if (connectionInfo
			&& !RemoteAgentHostConnectionStatus.isConnecting(connectionInfo.status)
			&& !RemoteAgentHostConnectionStatus.isReconnecting(connectionInfo.status)) {
			return false;
		}

		if (!connectionInfo && !remoteAgentHostService.configuredEntries.some(entry => getEntryAddress(entry) === address)) {
			return false;
		}

		await Event.toPromise(remoteAgentHostService.onDidChangeConnections);
	}
}

function getAddressForSessionType(sessionType: string, remoteAgentHostService: IRemoteAgentHostService): string | undefined {
	const authorities = new Map<string, string>();
	for (const connection of remoteAgentHostService.connections) {
		authorities.set(agentHostAuthority(connection.address), connection.address);
	}
	for (const entry of remoteAgentHostService.configuredEntries) {
		const address = getEntryAddress(entry);
		authorities.set(agentHostAuthority(address), address);
	}

	const authority = findRemoteAgentHostSessionTypeAuthority(sessionType, authorities.keys());
	return authority ? authorities.get(authority) : undefined;
}

function isAgentHostUriOnAuthority(resource: URI, authority: string): boolean {
	return resource.scheme === AGENT_HOST_SCHEME && equalsIgnoreCase(resource.authority, authority);
}

/** Per-connection state bundle, disposed when a connection is removed. */
class ConnectionState extends Disposable {
	readonly store = this._register(new DisposableStore());
	readonly agents = this._register(new DisposableMap<AgentProvider, DisposableStore>());
	readonly modelProviders = new Map<AgentProvider, AgentHostLanguageModelProvider>();
	/** Dedupes redundant `authenticate` RPCs when the resolved token hasn't changed. */
	readonly authTokenCache = new AgentHostAuthTokenCache();
	readonly authRecovery: AgentHostAuthenticationRecovery;
	readonly authenticationPending: ISettableObservable<boolean>;
	prepareSession: RemoteAgentHostSessionPreparation | undefined;
	/** Set for hosts whose sessions the editor window lists itself. */
	sessionList: AgentHostSessionListStore | undefined;
	sessionListFilterToWorkspace = false;

	constructor(
		address: string,
		readonly name: string | undefined,
		readonly connection: IAgentConnection,
		@IInstantiationService instantiationService: IInstantiationService,
		@IRemoteAgentHostAuthenticationService authenticationService: IRemoteAgentHostAuthenticationService,
	) {
		super();
		this.authRecovery = instantiationService.createInstance(AgentHostAuthenticationRecovery);
		this.authenticationPending = this._register(authenticationService.acquire(address)).object;
		this.authenticationPending.set(true, undefined);
	}
}

/**
 * Discovers available agents from each connected remote agent host and
 * dynamically registers each one as a chat session type with its own
 * session handler and language model provider.
 *
 * Uses the same unified {@link AgentHostSessionHandler} as the local
 * agent host, obtaining per-connection {@link IAgentConnection}
 * instances from {@link IRemoteAgentHostService.getConnection}.
 */
export class RemoteAgentHostContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.remoteAgentHostContribution';

	/** Per-connection state: client state + per-agent registrations. */
	private readonly _connections = this._register(new DisposableMap<string, ConnectionState>());
	private readonly _progressConnections = this._register(new DisposableMap<IAgentConnection, DisposableStore>());
	private readonly _terminalRecoveryAttempts = new Set<string>();
	private readonly _queuedTerminalRecoveryAttempts = new Set<string>();
	private readonly _disconnectedConnections = new Set<string>();
	private readonly _enableSmokeTestDriver: boolean;
	private readonly _isSessionsWindow: boolean;
	private readonly _movedChatEditors: MovedChatEditorRetargeter;

	constructor(
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@IChatSessionsService private readonly _chatSessionsService: IChatSessionsService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
		@IDefaultAccountService private readonly _defaultAccountService: IDefaultAccountService,
		@IAgentHostSessionWorkingDirectoryResolver private readonly _workingDirectoryResolver: IAgentHostSessionWorkingDirectoryResolver,
		@IAgentHostFileSystemService private readonly _agentHostFileSystemService: IAgentHostFileSystemService,
		@ICustomizationHarnessService private readonly _customizationHarnessService: ICustomizationHarnessService,
		@IAgentHostTerminalService private readonly _agentHostTerminalService: IAgentHostTerminalService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IAgentHostActiveClientService private readonly _activeClientService: IAgentHostActiveClientService,
		@IAgentHostClientCustomizationsService private readonly _clientCustomizations: IAgentHostClientCustomizationsService,
		@IRemoteAgentHostConnectionCustomizationService private readonly _connectionCustomizations: IRemoteAgentHostConnectionCustomizationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IAgentHostAdvertisedAuthenticationResolver private readonly _initialAuthentication: IAgentHostAdvertisedAuthenticationResolver,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IEditorService editorService: IEditorService,
		@IAgentHostModelRouterStatusService private readonly _modelRouterStatusService: IAgentHostModelRouterStatusService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IGitHubEnvironmentWorkspaceService private readonly _gitHubEnvironmentWorkspaceService: IGitHubEnvironmentWorkspaceService,
	) {
		super();
		this._enableSmokeTestDriver = !!environmentService.enableSmokeTestDriver;
		this._isSessionsWindow = environmentService.isSessionsWindow;
		this._movedChatEditors = new MovedChatEditorRetargeter(editorGroupsService, editorService);

		this._register(this._remoteAgentHostService.onDidChangeConnections(() => this._reconcile()));
		this._register(this._remoteAgentHostService.onDidChangeDisplayName(() => this._reconcile()));
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(() => this._reconcileConnections()));
		this._register(this._gitHubEnvironmentWorkspaceService.onDidChangeConnectionState(address => {
			if (this._isGitHubEnvironmentWorkspace(address)) {
				this._reconcileConnections();
			}
		}));
		this._register(this._defaultAccountService.onDidChangeDefaultAccount(() => this._authenticateAllConnections()));
		this._register(this._authenticationService.onDidRegisterAuthenticationProvider(() => this._authenticateAllConnections()));
		this._register(this._authenticationService.onDidChangeSessions(event => {
			void this._handleAuthenticationSessionsChanged(event.providerId, event.event.removed ?? []);
		}));

		this._reconcile();
	}

	private _reconcile(): void {
		this._reconcileProgress();
		this._reconcileConnections();
	}

	private _reconcileProgress(): void {
		if (this._isSessionsWindow) {
			return; // Agents-window session providers already render host progress.
		}
		const connections = new Set<IAgentConnection>();
		for (const info of this._remoteAgentHostService.connections) {
			const connection = RemoteAgentHostConnectionStatus.isConnected(info.status) ? this._remoteAgentHostService.getConnection(info.address) : undefined;
			if (!connection) {
				continue;
			}
			connections.add(connection);
			if (!this._progressConnections.has(connection)) {
				const store = new DisposableStore();
				this._progressConnections.set(connection, store);
				const progress = store.add(this._instantiationService.createInstance(AgentHostDownloadProgress));
				store.add(connection.onDidNotification(notification => {
					if (notification.type === NotificationType.Progress) {
						progress.handleProgress(notification);
					}
				}));
			}
		}
		for (const [connection] of this._progressConnections) {
			if (!connections.has(connection)) {
				this._progressConnections.deleteAndDispose(connection);
			}
		}
	}

	/**
	 * The hosts an editor window shows: those its workspace lists in `chat.workspaceRemoteAgentHosts`, and those its
	 * extensions register, which it connects to alike.
	 */
	private _editorWindowHostAddresses(): ReadonlySet<string> {
		const addresses = new Set(getWorkspaceRemoteAgentHostAddresses(this._configurationService));
		for (const entry of this._remoteAgentHostService.configuredEntries) {
			if (entry.connection.type === RemoteAgentHostEntryType.Extension) {
				addresses.add(normalizeRemoteAgentHostAddress(entry.connection.address));
			}
		}
		return addresses;
	}

	private _reconcileConnections(): void {
		const editorWindowHosts = this._isSessionsWindow ? undefined : this._editorWindowHostAddresses();
		const currentConnections = this._remoteAgentHostService.connections.filter(connection => !editorWindowHosts || isCloudSandboxConnectionAddress(connection.address) || editorWindowHosts.has(connection.address));
		const connectedAddresses = new Set(
			currentConnections
				.filter(c => RemoteAgentHostConnectionStatus.isConnected(c.status) && c.clientId !== undefined)
				.map(c => c.address)
		);
		const allAddresses = new Set(currentConnections.map(c => c.address));
		for (const connection of currentConnections) {
			if (!connectedAddresses.has(connection.address)) {
				this._disconnectedConnections.add(connection.address);
			}
		}
		for (const address of this._disconnectedConnections) {
			if (!allAddresses.has(address)) {
				this._disconnectedConnections.delete(address);
			}
		}

		// Remove contribution state for connections that are no longer present at all
		for (const [address] of this._connections) {
			if (!allAddresses.has(address)) {
				this._logService.info(`[RemoteAgentHost] Removing contribution for ${address}`);
				this._connections.deleteAndDispose(address);
				this._disconnectedConnections.delete(address);
			} else if (connectedAddresses.has(address)
				&& this._isGitHubEnvironmentWorkspace(address)
				&& !this._gitHubEnvironmentWorkspaceService.isConnected(agentHostAuthority(address))) {
				this._connections.deleteAndDispose(address);
			} else if (!connectedAddresses.has(address)) {
				// Connection exists but is not connected (reconnecting or disconnected).
				// Keep the contribution state while the connection restores.
			}
		}

		// Add or update connections
		for (const connectionInfo of currentConnections) {
			// Only set up contribution state for connected entries
			if (!RemoteAgentHostConnectionStatus.isConnected(connectionInfo.status) || connectionInfo.clientId === undefined) {
				continue;
			}
			const wasDisconnected = this._disconnectedConnections.delete(connectionInfo.address);
			if (this._isGitHubEnvironmentWorkspace(connectionInfo.address)
				&& !this._gitHubEnvironmentWorkspaceService.isConnected(agentHostAuthority(connectionInfo.address))) {
				continue;
			}
			const existing = this._connections.get(connectionInfo.address);
			if (existing) {
				const nameChanged = existing.name !== connectionInfo.name;
				const clientIdChanged = existing.connection.clientId !== connectionInfo.clientId;
				const sessionListFilterChanged = existing.sessionListFilterToWorkspace !== this._listsGitHubEnvironmentWorkspaceSessions(connectionInfo.address);

				// If the name, clientId, or workspace-session mode changed, tear down and re-register
				if (nameChanged || clientIdChanged || sessionListFilterChanged) {
					this._logService.info(`[RemoteAgentHost] Reconnecting contribution for ${connectionInfo.address}: oldClientId=${existing.connection.clientId}, newClientId=${connectionInfo.clientId}, nameChanged=${nameChanged}, sessionListFilterChanged=${sessionListFilterChanged}`);
					this._connections.deleteAndDispose(connectionInfo.address);
					this._setupConnection(connectionInfo);

				}
				if (clientIdChanged || wasDisconnected) {
					this._reconnectTerminals(connectionInfo.address);
				}
			} else {
				this._setupConnection(connectionInfo);
				this._reconnectTerminals(connectionInfo.address);
			}
		}
	}

	/** Reconnects active terminals to the current connection of the host at `address`. */
	private _reconnectTerminals(address: string): void {
		if (this._terminalRecoveryAttempts.has(address)) {
			this._queuedTerminalRecoveryAttempts.add(address);
			return;
		}
		const newConnection = this._remoteAgentHostService.getConnection(address);
		if (!newConnection) {
			return;
		}
		this._terminalRecoveryAttempts.add(address);
		this._agentHostTerminalService.reconnectTerminals(newConnection, address).then(
			({ recovered, total }) => {
				if (this._store.isDisposed) {
					return;
				}
				if (total > 0) {
					this._logService.info(`[RemoteAgentHost] Terminal reconnection: ${recovered}/${total} recovered`);
					logTerminalRecovery(this._telemetryService, { recoveredCount: recovered, totalCount: total });
				}
			},
			err => {
				if (!this._store.isDisposed) {
					this._logService.warn('[RemoteAgentHost] Terminal reconnection failed', err);
				}
			}
		).finally(() => {
			this._terminalRecoveryAttempts.delete(address);
			const retry = this._queuedTerminalRecoveryAttempts.delete(address);
			if (retry && !this._store.isDisposed) {
				this._reconnectTerminals(address);
			}
		});
	}

	/**
	 * Whether this editor window lists the sessions of the GitHub Environment at `address`
	 * because one of its workspace folders is on that environment.
	 */
	private _listsGitHubEnvironmentWorkspaceSessions(address: string): boolean {
		return this._isGitHubEnvironmentWorkspace(address)
			&& this._gitHubEnvironmentWorkspaceService.isConnected(agentHostAuthority(address));
	}

	private _isGitHubEnvironmentWorkspace(address: string): boolean {
		if (isWeb || this._isSessionsWindow || !isUserLocalCloudSandboxConnectionAddress(this._remoteAgentHostService.configuredEntries, address)) {
			return false;
		}
		const authority = agentHostAuthority(address);
		return this._workspaceContextService.getWorkspace().folders.some(folder => isAgentHostUriOnAuthority(folder.uri, authority));
	}

	private _setupConnection(connectionInfo: IRemoteAgentHostConnectionInfo): void {
		const connection = this._remoteAgentHostService.getConnection(connectionInfo.address);
		if (!connection) {
			return;
		}

		const { address, name } = connectionInfo;
		const connState = this._instantiationService.createInstance(ConnectionState, address, name, connection);
		this._connections.set(address, connState);
		const store = connState.store;
		if (connection.registerMcpAuthenticationHandler) {
			// Remote chat URIs encode the host in their scheme, not their authority.
			store.add(connection.registerMcpAuthenticationHandler(request =>
				this._instantiationService.invokeFunction(autoAuthenticateMcpServer,
					{ authenticate: this._authenticateCallback(address, connection) },
					{ scheme: AGENT_HOST_SCHEME, authority: '' }, request.serverName, request.auth, request.target)));
		}
		connState.prepareSession = this._connectionCustomizations.get(address)?.createSessionPreparation?.(connection, store);

		// Bridge the host's OTLP logs channel into a dedicated workbench
		// Output channel (`Agent Host (${name})`). Concrete clients
		// returned by `IRemoteAgentHostService.getConnection` are always
		// `AgentHostProtocolClient` instances — `IAgentConnection`
		// erases the concrete type, so cast here at the integration
		// point rather than polluting that interface with OTLP-specific
		// surface.
		store.add(this._instantiationService.createInstance(
			RemoteAgentHostLogForwarder,
			connection as AgentHostProtocolClient,
			address,
			name || address,
		));

		const authority = agentHostAuthority(address);
		// The Agents window and the cloud sandbox contribution list their own sessions. An editor
		// window whose workspace is on a GitHub Environment lists that environment's sessions in it.
		const filterToWorkspace = this._listsGitHubEnvironmentWorkspaceSessions(address);
		// In the desktop workbench, the workspace connector owns this authority after admission.
		if (!filterToWorkspace || isWeb) {
			store.add(this._agentHostFileSystemService.registerAuthority(authority, connection));
		}
		connState.sessionListFilterToWorkspace = filterToWorkspace;
		if (filterToWorkspace || !this._isSessionsWindow && !isCloudSandboxConnectionAddress(address)) {
			connState.sessionList = store.add(this._instantiationService.createInstance(AgentHostSessionListStore, connection, { filterToWorkspace, connectionAuthority: authority }));
		}

		// React to root state changes (agent discovery)
		store.add(connection.rootState.onDidChange(rootState => {
			this._handleRootStateChange(address, connection, rootState);
		}));
		store.add(connection.onDidNotification(notification => this._handleAuthenticationRequiredNotification(address, connection, notification)));

		// If root state is already available, process it immediately
		const initialRootState = connection.rootState.value;
		if (initialRootState && !(initialRootState instanceof Error)) {
			this._handleRootStateChange(address, connection, initialRootState);
			for (const removal of this._initialAuthentication.takePendingSessionRemovals(address)) {
				this._instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, initialRootState.agents, removal.providerId, removal.sessions, {
					authTokenCache: connState.authTokenCache,
					logPrefix: '[RemoteAgentHost]',
					isCurrent: () => this._connections.get(address) === connState,
					authenticate: this._authenticateCallback(address, connection),
				}).catch(error => this._logService.error(`[RemoteAgentHost] Failed to reconcile authentication removed during connection initialization for ${address}`, error));
			}
		} else {
			this._initialAuthentication.takePendingSessionRemovals(address);
		}

	}

	private _handleRootStateChange(address: string, connection: IAgentConnection, rootState: RootState): void {
		const connState = this._connections.get(address);
		if (!connState) {
			return;
		}

		const incoming = new Set(rootState.agents.map(a => a.provider));

		// Remove agents no longer present
		for (const [provider] of connState.agents) {
			if (!incoming.has(provider)) {
				connState.agents.deleteAndDispose(provider);
				connState.modelProviders.delete(provider);
			}
		}

		// Authenticate using protectedResources from agent info
		this._authenticateWithConnection(address, connection, rootState.agents)
			.catch(() => { /* best-effort */ });

		// Register new agents, push model updates to existing ones
		for (const agent of rootState.agents) {
			if (!connState.agents.has(agent.provider)) {
				this._registerAgent(address, connection, agent, connState.name);
			} else {
				const modelProvider = connState.modelProviders.get(agent.provider);
				modelProvider?.updateModels(agent.models);
			}
		}
	}

	private _registerAgent(address: string, connection: IAgentConnection, agent: AgentInfo, configuredName: string | undefined): void {
		const connState = this._connections.get(address);
		if (!connState) {
			return;
		}

		const agentStore = new DisposableStore();
		connState.agents.set(agent.provider, agentStore);
		connState.store.add(agentStore);

		const sanitized = agentHostAuthority(address);
		const sessionType = remoteAgentHostSessionTypeId(sanitized, agent.provider);
		const agentId = sessionType;
		const vendor = sessionType;

		const hostLabel = configuredName || address;
		const agentLabel = agent.displayName?.trim() || agent.provider;
		const displayName = `${agentLabel} [${hostLabel}]`;

		// Per-agent working directory cache, scoped to the agent store lifetime
		const sessionWorkingDirs = new Map<string, URI>();
		const fixedSessionWorkingDirs = new Set<string>();
		agentStore.add(toDisposable(() => {
			sessionWorkingDirs.clear();
			fixedSessionWorkingDirs.clear();
		}));
		const prepareSession = connState.prepareSession;
		const isNewSession = (sessionResource: URI): boolean => this._workingDirectoryResolver.isNewSession(sessionResource);

		// Capture the working directory from the session that is being created. An explicit
		// `null` from the session type is preserved so the host chooses the directory.
		const resolveWorkingDirectory = (sessionResource: URI): RequestedWorkingDirectory => {
			const resourceKey = sessionResource.toString();
			const cached = sessionWorkingDirs.get(resourceKey);
			if (cached) {
				if (cloud && isNewSession(sessionResource) && !fixedSessionWorkingDirs.has(resourceKey)) {
					const requested = this._workingDirectoryResolver.resolveRequested(sessionResource);
					if (requested === null || requested === undefined) {
						sessionWorkingDirs.delete(resourceKey);
						return requested;
					}
					if (!isEqual(cached, requested)) {
						sessionWorkingDirs.set(resourceKey, requested);
						return requested;
					}
				} else {
					return cached;
				}
			}
			const workingDirectory = this._workingDirectoryResolver.resolveRequested(sessionResource);
			if (workingDirectory) {
				sessionWorkingDirs.set(resourceKey, workingDirectory);
			}
			return workingDirectory;
		};
		const customization = this._connectionCustomizations.get(address);
		const cloud = isCloudSandboxConnectionAddress(address);

		if (connState.sessionList) {
			const listController = agentStore.add(this._instantiationService.createInstance(AgentHostSessionListController, sessionType, agent.provider, connState.sessionList, hostLabel, sanitized, false));
			agentStore.add(this._chatSessionsService.registerChatSessionItemController(sessionType, listController));
			agentStore.add(listController.onDidMoveChat(({ from, to }) => this._movedChatEditors.retarget(from.chat, to.chat).catch(onUnexpectedError)));
			// Local workspace folders do not exist on other hosts, so let those choose the directory. A
			// GitHub Environment session must start in a folder on that environment, even in a mixed workspace.
			const resolveRequestedWorkingDirectory = (): RequestedWorkingDirectory => cloud
				? this._workspaceContextService.getWorkspace().folders.find(folder => isAgentHostUriOnAuthority(folder.uri, sanitized))?.uri ?? null
				: null;
			const resolveSessionCreation = (): IAgentHostSessionCreation | undefined => {
				if (!cloud) {
					return undefined;
				}
				const workingDirectories = this._workspaceContextService.getWorkspace().folders
					.map(folder => folder.uri)
					.filter(uri => isAgentHostUriOnAuthority(uri, sanitized));
				return workingDirectories.length > 0 ? { workingDirectories, metadata: undefined } : undefined;
			};
			agentStore.add(this._workingDirectoryResolver.registerResolver(sessionType, resolveRequestedWorkingDirectory, sessionResource => listController.isNewSession(sessionResource), resolveSessionCreation));
		}

		// Chat session contribution
		agentStore.add(this._chatSessionsService.registerChatSessionContribution({
			type: sessionType,
			name: agentId,
			displayName,
			description: agent.description,
			inputPlaceholder: customization?.inputPlaceholder?.(agent.provider),
			icon: isCopilotAgentHostProvider(agent.provider) ? Codicon.copilot.id : undefined,
			// Editor windows leave cloud sandboxes to the Agents window, except a GitHub Environment the workspace is on.
			hideFromSessionTypePicker: !this._isSessionsWindow && cloud && !connState.sessionList,
			canDelegate: true,
			requiresCustomModels: true,
			supportsAutoModel: agentHostProviderSupportsAutoModel(agent.provider),
			agentHostProviderId: agent.provider,
			supportsDelegation: false,
			capabilities: {
				supportsCheckpoints: true,
				supportsPromptAttachments: true,
				supportsImageAttachments: true,
				get terminalCommandPrefix() {
					return connection.initializeResult.get()?.terminalCommandPrefix;
				}
			},
		}));

		// Customization harness for this remote agent
		const pluginController = agentStore.add(this._instantiationService.createInstance(RemoteAgentPluginController,
			hostLabel,
			sanitized,
			connection,
		));

		const syncProvider = this._activeClientService.getSyncProvider(sessionType);
		// The management UI remains ambient while individual sessions use their working-directory scopes.
		const ambientScope = agentStore.add(this._activeClientService.acquireScope(sessionType, []));

		const modelCatalogueStatus = observableFromEvent(this, connection.rootState.onDidChange, () =>
			readAgentModelCatalogStatus(connection.rootState.value, agent.provider));
		agentStore.add(this._instantiationService.createInstance(AgentHostModelCatalogErrorNotification, sessionType, observableFromEvent(this, connection.rootState.onDidChange, () =>
			readAgentModelCatalogError(connection.rootState.value, agent.provider))));

		agentStore.add(autorun(reader => {
			const initialized = connection.initializeResult.read(reader);
			const hasPlugins = agent.provider === 'copilotcli' && supportsAgentHostPluginManagement(initialized);
			const hasCatalog = agent.provider === 'copilotcli' && supportsAgentHostCatalogManagement(initialized);
			const management = hasPlugins || hasCatalog
				? reader.store.add(this._instantiationService.createInstance(AgentHostCustomizationMarketplaceInstallProvider,
					agent.provider,
					() => this._resolveAuthenticationInteractively(address, connection, agent.protectedResources ?? []),
					{
						connection,
						address,
						connectionAuthority: sanitized,
						onDidChange: Event.map(connection.rootState.onDidChange, () => undefined),
					},
				))
				: undefined;
			const pluginManagement = hasPlugins ? management : undefined;
			const operations = reader.store.add(this._instantiationService.createInstance(AgentHostCustomizationHarness, sessionType, {
				management,
				// The harness is registered again when the connection's handshake changes.
				capabilities: constObservable({ pluginManagement: hasPlugins, catalogManagement: hasCatalog }),
				mcpConfigurationLabel: displayName,
			}));
			const itemProvider = reader.store.add(this._instantiationService.createInstance(AgentCustomizationItemProvider,
				connection,
				(customization, clientId, sessionResource) => pluginController.getItemActions(customization, clientId, sessionResource, pluginManagement),
				syncedUri => this._activeClientService.getOrigin(syncedUri)
			));
			itemProvider.setDraftCustomAgents(ambientScope.customAgents);
			// Only the Copilot runtime runs the hooks declared in custom agent files.
			itemProvider.setListsCustomAgentHooks(agent.provider === 'copilotcli');
			itemProvider.setDraftCustomizations(ambientScope.customizations);
			itemProvider.setClientPluginEnablement(pluginUri => this._clientCustomizations.getPluginEnablement(pluginUri));

			const harnessDescriptor = createRemoteAgentHarnessDescriptor(
				sessionType,
				displayName,
				pluginController,
				itemProvider,
				syncProvider,
				agent.provider === 'copilotcli' ? Target.GitHubCopilot : undefined,
				modelCatalogueStatus,
				agentLabel,
				pluginManagement,
				hasCatalog ? management : undefined,
				operations,
			);
			reader.store.add(this._customizationHarnessService.registerExternalHarness(harnessDescriptor));
		}));

		// Session handler (unified)
		const sessionHandler = agentStore.add(this._instantiationService.createInstance(
			AgentHostSessionHandler, {
			provider: agent.provider,
			backendSessionScheme: customization?.backendSessionScheme?.(agent.provider),
			requiresWorkspaceTrust: customization?.requiresWorkspaceTrust,
			retainConsumedSteeringMessages: customization?.retainConsumedSteeringMessages?.(agent.provider),
			agentId,
			sessionType,
			fullName: displayName,
			description: agent.description,
			connection,
			connectionAuthority: sanitized,
			extensionId: 'vscode.remote-agent-host',
			extensionDisplayName: 'Remote Agent Host',
			// The Agents window gates availability per session through its sessions provider.
			supportsCanvasPresentation: this._isSessionsWindow && !isWeb && agent.provider === 'copilotcli' ? constObservable(true) : undefined,
			resolveWorkingDirectory,
			prepareSession: prepareSession ? async (sessionResource, token) => {
				const directory = await prepareSession(resolveWorkingDirectory(sessionResource) ?? undefined, token);
				if (directory) {
					const resourceKey = sessionResource.toString();
					sessionWorkingDirs.set(resourceKey, connection.resourceUris.fromAgentHost(directory));
					fixedSessionWorkingDirs.add(resourceKey);
				}
			} : undefined,
			isNewSession,
			resolveInitialSessionConfig: customization?.resolveInitialSessionConfig,
			modelIdentifierAliases: customization?.modelIdentifierAliases,
			isSessionTitlePlaceholder: customization?.isSessionTitlePlaceholder,
			useSessionTitleForDefaultChat: customization?.useSessionTitleForDefaultChat ?? agent.provider === 'copilot',
			onSessionMaterialized: sessionResource => {
				fixedSessionWorkingDirs.add(sessionResource.toString());
				this._chatSessionsService.notifySessionMaterialized?.(sessionResource);
			},
			resolveAuthentication: (resources) => this._resolveAuthenticationInteractively(address, connection, resources),
		}));
		agentStore.add(customization?.registerChatSessionContentProvider?.(sessionType, sessionHandler)
			?? this._chatSessionsService.registerChatSessionContentProvider(sessionType, sessionHandler));

		// Language model provider.
		// Order matters: `updateModels` must be called after
		// `registerLanguageModelProvider` so the initial `onDidChange` is observed.
		const vendorDescriptor = { vendor, displayName, configuration: undefined, managementCommand: undefined, when: undefined };
		this._languageModelsService.deltaLanguageModelChatProviderDescriptors([vendorDescriptor], []);
		agentStore.add(toDisposable(() => this._languageModelsService.deltaLanguageModelChatProviderDescriptors([], [vendorDescriptor])));
		const modelProvider = agentStore.add(new AgentHostLanguageModelProvider(sessionType, vendor, this._languageModelsService, uri => connection.resourceUris.fromAgentHost(uri), this._modelRouterStatusService));
		connState.modelProviders.set(agent.provider, modelProvider);
		agentStore.add(toDisposable(() => connState.modelProviders.delete(agent.provider)));
		agentStore.add(this._languageModelsService.registerLanguageModelProvider(vendor, modelProvider));
		modelProvider.updateModels(agent.models);
		if (isCloudSandboxConnectionAddress(address) && agent.provider === CLOUD_SANDBOX_AGENT_PROVIDER) {
			// Sandbox runtimes can accept cloud-service models omitted from their AHP catalog.
			const cloudModels = agentStore.add(this._instantiationService.createInstance(CloudSandboxModels, sessionType, vendor, modelProvider));
			cloudModels.load();
		}

		this._logService.info(`[RemoteAgentHost] Registered agent ${agent.provider} from ${address} as ${sessionType}`);
	}

	private _authenticateAllConnections(): void {
		for (const [address, connState] of this._connections) {
			const rootState = connState.connection.rootState.value;
			if (rootState && !(rootState instanceof Error)) {
				this._authenticateWithConnection(address, connState.connection, rootState.agents).catch(() => { /* best-effort */ });
			}
		}
	}

	private async _handleAuthenticationSessionsChanged(providerId: string, removedSessions: readonly AuthenticationSession[]): Promise<void> {
		if (removedSessions.length > 0) {
			for (const [address, connState] of this._connections) {
				const rootState = connState.connection.rootState.value;
				if (!rootState || rootState instanceof Error) {
					continue;
				}
				try {
					await this._instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, rootState.agents, providerId, removedSessions, {
						authTokenCache: connState.authTokenCache,
						logPrefix: '[RemoteAgentHost]',
						authenticate: this._authenticateCallback(address, connState.connection),
					});
				} catch (error) {
					this._logService.error(`[RemoteAgentHost] Failed to revoke removed authentication session for ${address}`, error);
				}
			}
		}
		this._authenticateAllConnections();
	}

	/** Authenticates advertised resources and settles the shared initial loading state. */
	private async _authenticateWithConnection(address: string, connection: IAgentConnection, agents: readonly AgentInfo[]): Promise<void> {
		const connState = this._connections.get(address);
		const authTokenCache = connState?.authTokenCache;
		const startedResources = agents.flatMap(agent => agent.protectedResources ?? []);
		// The host may replace its resources while the round waits; the change that replaced them started a round for the new list.
		// An absent or failed root state is not a replacement, so no successor would settle for it.
		const isCurrent = () => {
			const rootState = connection.rootState.value;
			return this._connections.get(address) === connState
				&& (!rootState || rootState instanceof Error
					|| equals(startedResources, rootState.agents.flatMap(agent => agent.protectedResources ?? [])));
		};
		try {
			const testToken = this._getScenarioAutomationToken();
			if (testToken !== undefined) {
				await authenticateAgentProtectedResourcesWithToken(agents, testToken, {
					authTokenCache,
					isCurrent,
					authenticate: this._authenticateCallback(address, connection),
				});
				return;
			}
			await this._instantiationService.invokeFunction(authenticateProtectedResources, agents, {
				authTokenCache,
				logPrefix: '[RemoteAgentHost]',
				isCurrent,
				authenticate: this._authenticateCallback(address, connection),
			});
		} catch (err) {
			if (!isCancellationError(err)) {
				this._logService.error('[RemoteAgentHost] Failed to authenticate with connection', err);
			}
		} finally {
			if (connState && isCurrent()) {
				connState.authenticationPending.set(false, undefined);
			}
		}
	}

	private _getScenarioAutomationToken(): string | undefined {
		return getAgentHostScenarioAutomationToken(this._configurationService, this._enableSmokeTestDriver);
	}

	private _handleAuthenticationRequiredNotification(address: string, connection: IAgentConnection, notification: INotification): void {
		if (notification.type !== NotificationType.AuthRequired) {
			return;
		}
		this._authenticateNotificationResource(address, connection, notification.resource, notification.reason);
	}

	private _authenticateNotificationResource(address: string, connection: IAgentConnection, protectedResource: ProtectedResourceMetadata, reason?: AuthRequiredReason): void {
		const connState = this._connections.get(address);
		if (!connState) {
			return;
		}
		const renewAuthentication = reason === AuthRequiredReason.Expired
			? this._connectionCustomizations.get(address)?.renewAuthentication
			: undefined;
		this._instantiationService.invokeFunction(accessor => connState.authRecovery.recover(accessor, protectedResource, {
			authTokenCache: connState.authTokenCache,
			logPrefix: '[RemoteAgentHost]',
			isCurrent: () => this._connections.get(address) === connState,
			renewAuthentication: renewAuthentication ? async resource => {
				const request = await renewAuthentication(resource);
				if (this._connections.get(address) !== connState) {
					throw new CancellationError();
				}
				if (!request) {
					return false;
				}
				await connection.authenticate(request);
				return true;
			} : undefined,
			authenticate: this._authenticateCallback(address, connection, reason),
		}, reason))
			.catch(err => {
				this._logService.error(`[RemoteAgentHost] Failed to authenticate notified resource ${protectedResource.resource}`, err);
			})
			.finally(() => {
				if (this._connections.get(address) === connState) {
					connState.authenticationPending.set(false, undefined);
				}
			});
	}

	/**
	 * Build the `authenticate` callback for a connection. Host-agnostic by default (forwards the
	 * request unchanged); a connection kind may inject a token transform via
	 * {@link IRemoteAgentHostConnectionCustomizationService} — e.g. cloud sandbox connections, whose
	 * host rejects plaintext bearers over the relay (`-32602`) and requires a Mission-Control-sealed
	 * envelope. The transform owns fail-closed validation, so a raw token can never reach the host.
	 */
	private _authenticateCallback(address: string, connection: IAgentConnection, reason?: AuthRequiredReason): (request: AuthenticateParams) => Promise<AuthenticateResult> {
		const customization = this._connectionCustomizations.get(address);
		const connState = this._connections.get(address);
		return request => authenticateWithConnectionCustomization(connection, request, customization, () => this._connections.get(address) === connState, reason);
	}

	/**
	 * Interactively prompt the user to authenticate when the user starts a session.
	 * Returns true if authentication succeeded.
	 */
	private async _resolveAuthenticationInteractively(address: string, connection: IAgentConnection, protectedResources: readonly ProtectedResourceMetadata[]): Promise<boolean> {
		const authTokenCache = this._connections.get(address)?.authTokenCache;
		const testToken = this._getScenarioAutomationToken();
		if (testToken !== undefined) {
			await authenticateProtectedResourcesWithToken(protectedResources, testToken, {
				authTokenCache,
				authenticate: this._authenticateCallback(address, connection),
			});
			return protectedResources.length > 0;
		}
		return this._instantiationService.invokeFunction(resolveAuthenticationInteractively, protectedResources, {
			authTokenCache,
			logPrefix: '[RemoteAgentHost]',
			authenticate: this._authenticateCallback(address, connection),
		});
	}
}

type TerminalRecoveryEvent = {
	recoveredCount: number;
	totalCount: number;
};

type TerminalRecoveryClassification = {
	owner: 'osortega';
	comment: 'Tracks terminal reconnection outcomes after agent host disconnect.';
	recoveredCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Number of terminals successfully reconnected.' };
	totalCount: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Total number of active terminals at reconnect time.' };
};

function logTerminalRecovery(telemetryService: ITelemetryService, data: TerminalRecoveryEvent): void {
	telemetryService.publicLog2<TerminalRecoveryEvent, TerminalRecoveryClassification>('vscodeAgents.terminal/recovery', data);
}
