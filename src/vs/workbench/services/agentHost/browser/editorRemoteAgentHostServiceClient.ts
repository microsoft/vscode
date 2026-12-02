/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Renderer-side `IAgentHostService` that talks to the agent host running on
// the connected remote, via the remote agent's existing IPC pipe. The
// underlying `AgentHostProtocolClient` is created eagerly so callers
// can subscribe to `rootState` etc. immediately; the actual transport
// connection (and AHP handshake) happens asynchronously in the background.

import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IReference, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, ISettableObservable, observableValue, constObservable } from '../../../../base/common/observable.js';
import { env } from '../../../../base/common/process.js';
import { URI } from '../../../../base/common/uri.js';
import { ProxyChannel, type IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import type { IAgentHostCustomizationManagementService } from '../../../../platform/agentHost/common/agentHostCustomizationManagement.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IRemoteAuthorityResolverService, type ResolverResult } from '../../../../platform/remote/common/remoteAuthorityResolver.js';
import type { IChatUserInteractionTiming } from '../../../../platform/otel/common/chatUserInteraction.js';
import { AgentHostIpcChannels, IAgentCreateChatRequestOptions, IAgentCreateChatWorkspace, IAgentCreateSessionConfig, IAgentHostInspectInfo, IAgentHostManagedSettingsDiagnostics, IAgentHostNetworkDiagnosticsInfo, IAgentHostNetworkFetchResult, IAgentHostService, IAgentHostSocketInfo, IAgentResolveSessionConfigParams, IAgentSessionConfigCompletionsParams, IAgentSessionMetadata, AuthenticateParams, AuthenticateResult, IMcpNotification, type AgentHostDebugLogsArtifactKind, type IAgentHostDebugLogsArtifact, type IAgentHostDebugLogsChunk } from '../../../../platform/agentHost/common/agentService.js';
import type { AgentProvider, IAgentSandboxRequirementsReport, IAgentSandboxRequirementsVerification } from '../../../../platform/agentHost/common/agent.js';
import type { AgentChatMoveDestination } from '../../../../platform/agentHost/common/agentHostChatMove.js';
import { IAgentHostEnablementService } from '../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IRemoteAgentHostLocationPreferenceService } from '../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { getSSHRemoteAuthorityConnectionKey } from '../../../../platform/agentHost/common/sshRemoteAgentHost.js';
import { AgentHostIpcChannelTransport } from '../../../../platform/agentHost/browser/agentHostIpcChannelTransport.js';
import { AgentHostClientConnectionKind } from '../../../../platform/agentHost/common/agentHostTelemetry.js';
import { AgentHostClientState, AgentHostProtocolClient } from '../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { AgentHostClientProxy } from '../../../../platform/agentHost/browser/agentHostClientProxy.js';
import type { IActiveSubscriptionInfo, IAgentSubscription } from '../../../../platform/agentHost/common/state/agentSubscription.js';
import type { CompletionsParams, CompletionsResult, ContentEncoding, CreateTerminalParams, ResolveSessionConfigResult, SessionConfigCompletionsResult } from '../../../../platform/agentHost/common/state/protocol/commands.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../../../../platform/agentHost/common/state/protocol/channels-changeset/commands.js';
import type { FetchAutomationRunsParams, FetchAutomationRunsResult, ListAutomationTriggerDefinitionsParams, ListAutomationTriggerDefinitionsResult, RunAutomationParams, RunAutomationResult } from '../../../../platform/agentHost/common/state/protocol/channels-automation/commands.js';
import type { ActionEnvelope, ChatAction, ClientAnnotationsAction, ClientAutomationAction, ClientAutomationRunAction, ClientChangesetAction, ClientModelSourceAction, INotification, IRootConfigChangedAction, SessionAction, TerminalAction } from '../../../../platform/agentHost/common/state/sessionActions.js';
import type { IRemoteWatchHandle } from '../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import type { CreateResourceWatchParams, CreateResourceWatchResult, ResourceCopyParams, ResourceCopyResult, ResourceDeleteParams, ResourceDeleteResult, ResourceListResult, ResourceMkdirParams, ResourceMkdirResult, ResourceMoveParams, ResourceMoveResult, ResourceReadResult, ResourceResolveParams, ResourceResolveResult, ResourceWriteParams, ResourceWriteResult } from '../../../../platform/agentHost/common/state/sessionProtocol.js';
import { ComponentToState, RootState, StateComponents } from '../../../../platform/agentHost/common/state/sessionState.js';
import type { OtlpExportLogsParams } from '../../../../platform/agentHost/common/state/protocol/channels-otlp/notifications.js';
import type { InitializeResult } from '../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { IRemoteAgentService } from '../../remote/common/remoteAgentService.js';
import { IWorkbenchEnvironmentService } from '../../environment/common/environmentService.js';
import { agentsWindowAgentHostClientInfo, editorWindowAgentHostClientInfo } from '../../../../platform/agentHost/common/agentHostClientInfo.js';
import { agentHostAuthority, agentHostLabelFormatter, createEditorRemoteAgentHostResourceUriMapper, identityAgentHostResourceUriMapper } from '../../../../platform/agentHost/common/agentHostUri.js';
import { getAgentHostPathStyle } from '../../../../platform/agentHost/common/agentHostPathStyle.js';
import { IAgentHostFileSystemService } from '../common/agentHostFileSystemService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { getRemoteName } from '../../../../platform/remote/common/remoteHosts.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';

const REMOTE_NOT_SUPPORTED = (op: string) => new Error(`${op} is not supported when the agent host runs on a remote.`);
const LOG_PREFIX = '[AgentHost:remote]';

/**
 * Connects the renderer to the agent host that the remote server has
 * already started, by proxying AHP frames over the remote agent's IPC pipe.
 *
 * Local-only methods on {@link IAgentHostService} (`restartAgentHost`,
 * `startWebSocketServer`, `getInspectInfo`) are stubbed — the lifecycle of
 * the agent host is owned by whoever spawned it on the remote.
 */
export class EditorRemoteAgentHostServiceClient extends Disposable implements IAgentHostService {
	declare readonly _serviceBrand: undefined;

	async reportUserInteraction(timing: IChatUserInteractionTiming): Promise<void> {
		if (!this._protocolClient) {
			throw new Error('Remote Agent Host is not connected; user interaction telemetry was not exported');
		}
		await this._protocolClient.reportUserInteraction(timing);
	}

	private readonly _onAgentHostExit = this._register(new Emitter<number>());
	readonly onAgentHostExit: Event<number> = this._onAgentHostExit.event;

	private readonly _onAgentHostStart = this._register(new Emitter<void>());
	readonly onAgentHostStart: Event<void> = this._onAgentHostStart.event;

	private readonly _authenticationPending: ISettableObservable<boolean> = observableValue('authenticationPending', true);
	readonly authenticationPending: IObservable<boolean> = this._authenticationPending;
	private _authenticationSettled = false;

	private readonly _protocolClient: AgentHostProtocolClient | undefined;
	private readonly _connectionAuthority: string | undefined;
	get clientConnectionKind() { return this._protocolClient?.clientConnectionKind; }
	get connectionAvailable(): IObservable<boolean> { return this._protocolClient?.connectionAvailable ?? constObservable(false); }
	get resourceUris() { return this._protocolClient?.resourceUris ?? identityAgentHostResourceUriMapper; }
	private readonly _noopRootState: IAgentSubscription<RootState> = {
		value: undefined,
		verifiedValue: undefined,
		onDidChange: Event.None,
		onWillApplyAction: Event.None,
		onDidApplyAction: Event.None,
	};
	private _connectPromise: Promise<void> | undefined;
	private _pluginManagementSupported: boolean | undefined;
	private _useHostProxy = false;
	private readonly _labelFormatter = this._register(new MutableDisposable());

	constructor(
		@IRemoteAgentService private readonly _remoteAgentService: IRemoteAgentService,
		@IAgentHostEnablementService agentHostEnablementService: IAgentHostEnablementService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IAgentHostFileSystemService agentHostFileSystemService: IAgentHostFileSystemService,
		@ILabelService private readonly _labelService: ILabelService,
		@IRemoteAuthorityResolverService remoteAuthorityResolverService: IRemoteAuthorityResolverService,
		@IConfigurationService configurationService: IConfigurationService,
		@IRequestService requestService: IRequestService,
		@IRemoteAgentHostLocationPreferenceService locationPreferenceService: IRemoteAgentHostLocationPreferenceService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
	) {
		super();

		const connection = this._remoteAgentService.getConnection();
		this._connectionAuthority = connection ? agentHostAuthority(`vscode-remote://${connection.remoteAuthority}`) : undefined;
		this._logService.info(`${LOG_PREFIX} Initializing (remoteAuthority=${connection?.remoteAuthority ?? 'none'})`);

		if (!connection) {
			this._logService.warn(`${LOG_PREFIX} No remote agent connection available. Not connecting.`);
			this.setAuthenticationPending(false);
			return;
		}

		// Create the protocol client eagerly so consumers can subscribe to
		// rootState etc. before the AHP handshake completes. The transport's
		// `connect()` will be awaited by `_connect()` below.
		const channel = connection.getChannel(AgentHostIpcChannels.RemoteProxy);
		const managementAwareChannel: IChannel = {
			call: async <T>(command: string, args: unknown) => {
				if (command === 'connect') {
					const result = await channel.call<{ pluginManagement?: boolean } | undefined>(command, args);
					this._pluginManagementSupported = result?.pluginManagement === true;
					return result as T;
				}
				return channel.call<T>(command, args);
			},
			listen: (event, args) => channel.listen(event, args),
		};
		const createTransport = () => new AgentHostIpcChannelTransport(
			managementAwareChannel,
			undefined,
			AgentHostClientConnectionKind.RemoteExtensionHost,
			async () => {
				const hostKey = getSSHRemoteAuthorityConnectionKey(connection.remoteAuthority);
				const preferredAgentLocation = hostKey ? locationPreferenceService.getPreference(hostKey) : undefined;
				// The Agents window's Dev Container connections may reuse the Agent Host this window's server starts.
				const clientForwarding = ['dev-container', 'attached-container'].includes(getRemoteName(connection.remoteAuthority));
				const options = preferredAgentLocation === undefined && !clientForwarding ? undefined : {
					...preferredAgentLocation === undefined ? {} : { preferredAgentLocation },
					...clientForwarding ? { clientForwarding } : {},
				};
				this._useHostProxy = (await this._remoteAgentService.getRawEnvironment())?.useHostProxy === true;
				let resolverResult: ResolverResult;
				try {
					resolverResult = await remoteAuthorityResolverService.resolveAuthority(connection.remoteAuthority);
				} catch {
					this._logService.warn(`${LOG_PREFIX} Unable to resolve the remote environment; connecting without environment overrides.`);
					return options;
				}
				return {
					...options,
					env: resolverResult.options?.extensionHostEnv ?? {},
					debugEnv: environmentService.debugExtensionHost.env,
				};
			},
		);
		const address = `vscode-remote://${connection.remoteAuthority}`;
		const clientInfo = environmentService.isSessionsWindow ? agentsWindowAgentHostClientInfo : editorWindowAgentHostClientInfo;
		// Like the remote extension host, a WSL or container remote with `useHostProxy` shares this client's network.
		const sharesClientNetwork = () => this._useHostProxy && ['wsl', 'dev-container', 'attached-container'].includes(getRemoteName(connection.remoteAuthority));
		this._protocolClient = this._register(instantiationService.createInstance(AgentHostProtocolClient, address, createTransport, {
			clientInfo,
			resourceUris: createEditorRemoteAgentHostResourceUriMapper(connection.remoteAuthority, agentHostAuthority(address)),
			clientCertificates: {
				isEnabled: () => sharesClientNetwork() && configurationService.getValue<boolean>('http.systemCertificates') === true,
				loadCertificates: () => requestService.loadCertificates(),
			},
			clientProxy: instantiationService.createInstance(AgentHostClientProxy, sharesClientNetwork, env),
			workspaceTrustCandidates: {
				getUris: () => workspaceContextService.getWorkspace().folders.map(folder => folder.uri),
				onDidChange: workspaceContextService.onDidChangeWorkspaceFolders,
			},
		}));
		// Resources this client hands out (e.g. debug-log artifacts) are stamped with the
		// address-derived authority, so register it for reads. The ambient `local` authority
		// registered elsewhere covers a different URI namespace.
		this._register(agentHostFileSystemService.registerAuthority(agentHostAuthority(address), this._protocolClient));
		this._register(this._protocolClient.onDidClose(() => {
			this._logService.info(`${LOG_PREFIX} Protocol client closed`);
			this._onAgentHostExit.fire(0);
		}));
		this._register(this._protocolClient.onDidChangeConnectionState(state => {
			if (state === AgentHostClientState.Connected) {
				// Recovery supersedes a rejected initial connection attempt.
				this._connectPromise = Promise.resolve();
				this._updateLabelFormatter();
				this._logService.info(`${LOG_PREFIX} Connected; clientId=${this._protocolClient?.clientId}`);
				this._onAgentHostStart.fire();
			}
		}));

		this._register(autorun(reader => {
			if (agentHostEnablementService.enabled.read(reader)) {
				this.startAgentHost();
			}
		}));
	}

	private _connect(): Promise<void> {
		if (!this._protocolClient) {
			return Promise.resolve();
		}
		return this._connectPromise ??= (async () => {
			this._logService.info(`${LOG_PREFIX} Connecting to remote agent host...`);
			await this._remoteAgentService.getRawEnvironment();
			await this._requireClient().connect();
		})();
	}

	private _getCustomizationManagementService(): IAgentHostCustomizationManagementService {
		const connection = this._remoteAgentService.getConnection();
		if (!connection) {
			throw new Error('Remote agent connection is unavailable.');
		}
		const channel = connection.getChannel(AgentHostIpcChannels.RemoteProxy);
		return ProxyChannel.toService<IAgentHostCustomizationManagementService>({
			call: async (command, args) => {
				await this._connect();
				if (!this._pluginManagementSupported) {
					throw new Error('The agent host does not support plugin management.');
				}
				return channel.call(command, args);
			},
			listen: event => { throw new Error(`Invalid customization management event: ${event}`); },
		});
	}

	get installPlugin(): IAgentHostCustomizationManagementService['installPlugin'] | undefined {
		return this._pluginManagementSupported === false ? undefined : (...args) => this._getCustomizationManagementService().installPlugin(...args);
	}

	get listPluginInstallations(): IAgentHostCustomizationManagementService['listPluginInstallations'] | undefined {
		return this._pluginManagementSupported === false ? undefined : async (...args) => {
			const plugins = await this._getCustomizationManagementService().listPluginInstallations(...args);
			return plugins.map(plugin => ({
				...plugin,
				...(plugin.resource ? { resource: this.resourceUris.fromAgentHost(plugin.resource) } : {}),
			}));
		};
	}

	get uninstallPlugin(): IAgentHostCustomizationManagementService['uninstallPlugin'] | undefined {
		return this._pluginManagementSupported === false ? undefined : (...args) => this._getCustomizationManagementService().uninstallPlugin(...args);
	}

	get setPluginEnabled(): IAgentHostCustomizationManagementService['setPluginEnabled'] | undefined {
		return this._pluginManagementSupported === false ? undefined : (...args) => this._getCustomizationManagementService().setPluginEnabled(...args);
	}

	get listPluginMarketplaces(): IAgentHostCustomizationManagementService['listPluginMarketplaces'] | undefined {
		return this._pluginManagementSupported === false ? undefined : (...args) => this._getCustomizationManagementService().listPluginMarketplaces(...args);
	}

	get addPluginMarketplace(): IAgentHostCustomizationManagementService['addPluginMarketplace'] | undefined {
		return this._pluginManagementSupported === false ? undefined : (...args) => this._getCustomizationManagementService().addPluginMarketplace(...args);
	}

	get browsePluginMarketplace(): IAgentHostCustomizationManagementService['browsePluginMarketplace'] | undefined {
		return this._pluginManagementSupported === false ? undefined : (...args) => this._getCustomizationManagementService().browsePluginMarketplace(...args);
	}

	get removePluginMarketplace(): IAgentHostCustomizationManagementService['removePluginMarketplace'] | undefined {
		return this._pluginManagementSupported === false ? undefined : (...args) => this._getCustomizationManagementService().removePluginMarketplace(...args);
	}

	get refreshPluginMarketplaces(): IAgentHostCustomizationManagementService['refreshPluginMarketplaces'] | undefined {
		return this._pluginManagementSupported === false ? undefined : (...args) => this._getCustomizationManagementService().refreshPluginMarketplaces(...args);
	}

	private _updateLabelFormatter(): void {
		const pathStyle = this._protocolClient ? getAgentHostPathStyle(this._protocolClient) : undefined;
		this._labelFormatter.value = this._connectionAuthority && pathStyle
			? this._labelService.registerFormatter(agentHostLabelFormatter(this._connectionAuthority, pathStyle))
			: undefined;
	}

	private _requireClient(): AgentHostProtocolClient {
		if (!this._protocolClient) {
			throw new Error('Remote agent host is not enabled or no remote connection is available.');
		}
		return this._protocolClient;
	}

	// ---- IAgentHostService local-only surface (stubs) -----------------------

	setAuthenticationPending(pending: boolean): void {
		if (this._authenticationSettled) {
			return;
		}
		if (!pending) {
			this._authenticationSettled = true;
		}
		this._authenticationPending.set(pending, undefined);
	}

	startAgentHost(): void {
		this._connect().catch(err => this._logService.warn(`${LOG_PREFIX} Connect failed`, err));
	}

	async restartAgentHost(): Promise<void> {
		// The remote owns the agent host process lifecycle; a host that supports it restarts on request.
		if (this._protocolClient?.agentHostRestartSupported.get()) {
			await this._protocolClient.requestAgentHostRestart();
		}
	}

	async startWebSocketServer(): Promise<IAgentHostSocketInfo> {
		throw REMOTE_NOT_SUPPORTED('startWebSocketServer');
	}

	async getInspectInfo(_tryEnable: boolean): Promise<IAgentHostInspectInfo | undefined> {
		return undefined;
	}

	// ---- IAgentConnection delegation ---------------------------------------
	// All getters delegate directly to the eagerly-created protocol client so
	// `AgentHostContribution` can subscribe synchronously in its constructor.

	get clientId(): string {
		return this._protocolClient?.clientId ?? '';
	}

	get initializeResult(): IObservable<InitializeResult | undefined> {
		return this._protocolClient?.initializeResult ?? constObservable(undefined);
	}

	openTcpConnection(target: { host: string; port: number }) {
		return this._requireClient().openTcpConnection(target);
	}

	get supportsConversationImport(): boolean {
		return this._protocolClient?.supportsConversationImport ?? false;
	}

	get sandboxCertificateInstallationSupported(): IObservable<boolean> {
		return this._protocolClient?.sandboxCertificateInstallationSupported ?? constObservable(false);
	}

	get sandboxCertificateRotationSupported(): IObservable<boolean> {
		return this._protocolClient?.sandboxCertificateRotationSupported ?? constObservable(false);
	}

	get sandboxCertificateRemovalSupported(): IObservable<boolean> {
		return this._protocolClient?.sandboxCertificateRemovalSupported ?? constObservable(false);
	}

	get sandboxCertificateRefreshSupported(): IObservable<boolean> {
		return this._protocolClient?.sandboxCertificateRefreshSupported ?? constObservable(false);
	}

	get rootState(): IAgentSubscription<RootState> {
		return this._protocolClient?.rootState ?? this._noopRootState;
	}

	get onDidNotification(): Event<INotification> {
		return this._protocolClient?.onDidNotification ?? Event.None;
	}

	get onDidAction(): Event<ActionEnvelope> {
		return this._protocolClient?.onDidAction ?? Event.None;
	}

	get onDidReceiveOtlpLogs(): Event<OtlpExportLogsParams> {
		return this._protocolClient?.onDidReceiveOtlpLogs ?? Event.None;
	}

	async subscribeStateless(resource: URI): Promise<void> {
		await this._requireClient().subscribeStateless(resource);
	}

	unsubscribe(resource: URI): void {
		this._protocolClient?.unsubscribe(resource);
	}

	get onMcpNotification(): Event<IMcpNotification> {
		return this._protocolClient?.onMcpNotification ?? Event.None;
	}

	getSubscription<T extends StateComponents>(kind: T, resource: URI, owner: string): IReference<IAgentSubscription<ComponentToState[T]>> {
		return this._requireClient().getSubscription<ComponentToState[T]>(kind, resource, owner);
	}

	getSubscriptionUnmanaged<T extends StateComponents>(kind: T, resource: URI): IAgentSubscription<ComponentToState[T]> | undefined {
		return this._protocolClient?.getSubscriptionUnmanaged<ComponentToState[T]>(kind, resource);
	}

	getInflightSessionCreate(resource: URI): Promise<unknown> | undefined {
		return this._protocolClient?.getInflightSessionCreate(resource);
	}

	getActiveSubscriptions(): readonly IActiveSubscriptionInfo[] {
		return this._protocolClient?.getActiveSubscriptions() ?? [];
	}

	dispatch(channel: string, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction): void {
		this._protocolClient?.dispatch(channel, action);
	}

	async dispatchConfirmed<T>(channel: string, subscription: IAgentSubscription<T>, action: SessionAction | ChatAction | TerminalAction | ClientChangesetAction | ClientAnnotationsAction | ClientAutomationAction | ClientAutomationRunAction | IRootConfigChangedAction | ClientModelSourceAction, token: CancellationToken): Promise<ActionEnvelope> {
		if (!this._protocolClient) {
			throw new Error('Remote Agent Host is not connected');
		}
		return this._protocolClient.dispatchConfirmed(channel, subscription, action, token);
	}

	authenticate(params: AuthenticateParams): Promise<AuthenticateResult> {
		return this._requireClient().authenticate(params);
	}

	getNetworkDiagnosticsInfo(): Promise<IAgentHostNetworkDiagnosticsInfo> {
		return this._requireClient().getNetworkDiagnosticsInfo();
	}

	getManagedSettingsDiagnostics(): Promise<readonly IAgentHostManagedSettingsDiagnostics[]> {
		return this._requireClient().getManagedSettingsDiagnostics();
	}

	diagnosticsFetch(url: string): Promise<IAgentHostNetworkFetchResult> {
		return this._requireClient().diagnosticsFetch(url);
	}

	installSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		return this._requireClient().installSandboxCertificate(chat, scopeId);
	}

	rotateSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		return this._requireClient().rotateSandboxCertificate(chat, scopeId);
	}

	removeSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		return this._requireClient().removeSandboxCertificate(chat, scopeId);
	}

	refreshSandboxCertificate(chat: string, scopeId: string): Promise<void> {
		return this._requireClient().refreshSandboxCertificate(chat, scopeId);
	}

	get sandboxRequirementsSupported(): IObservable<boolean> {
		return this._protocolClient?.sandboxRequirementsSupported ?? constObservable(false);
	}

	checkSandboxRequirements(provider: AgentProvider): Promise<IAgentSandboxRequirementsReport> {
		return this._requireClient().checkSandboxRequirements(provider);
	}

	verifySandboxRequirements(provider: AgentProvider): Promise<IAgentSandboxRequirementsVerification> {
		return this._requireClient().verifySandboxRequirements(provider);
	}

	get agentHostRestartSupported(): IObservable<boolean> {
		return this._protocolClient?.agentHostRestartSupported ?? constObservable(false);
	}

	requestAgentHostRestart(): Promise<void> {
		return this._requireClient().requestAgentHostRestart();
	}

	getSessionStateFile(session: URI, chat?: URI): Promise<URI | undefined> {
		return this._requireClient().getSessionStateFile(session, chat);
	}

	collectDebugLogs(session: URI | undefined, kind: AgentHostDebugLogsArtifactKind, chat?: URI, progressToken?: string): Promise<IAgentHostDebugLogsArtifact> {
		return this._requireClient().collectDebugLogs(session, kind, chat, progressToken);
	}

	cancelDebugLogs(progressToken: string): Promise<void> {
		return this._requireClient().cancelDebugLogs(progressToken);
	}

	readDebugLogsChunk(resource: URI, position: number): Promise<IAgentHostDebugLogsChunk> {
		return this._requireClient().readDebugLogsChunk(resource, position);
	}

	listSessions(): Promise<IAgentSessionMetadata[]> {
		return this._requireClient().listSessions();
	}

	createSession(config?: IAgentCreateSessionConfig): Promise<URI> {
		return this._requireClient().createSession(config);
	}

	moveSession(session: URI, destination: URI, after: URI | undefined): Promise<URI> {
		return this._requireClient().moveSession(session, destination, after);
	}

	moveChat(chat: URI, destination: AgentChatMoveDestination): Promise<URI> {
		return this._requireClient().moveChat(chat, destination);
	}

	resolveSessionConfig(params: IAgentResolveSessionConfigParams): Promise<ResolveSessionConfigResult> {
		return this._requireClient().resolveSessionConfig(params);
	}

	sessionConfigCompletions(params: IAgentSessionConfigCompletionsParams): Promise<SessionConfigCompletionsResult> {
		return this._requireClient().sessionConfigCompletions(params);
	}

	completions(params: CompletionsParams): Promise<CompletionsResult> {
		return this._requireClient().completions(params);
	}

	listAutomationTriggerDefinitions(params: ListAutomationTriggerDefinitionsParams): Promise<ListAutomationTriggerDefinitionsResult> {
		return this._requireClient().listAutomationTriggerDefinitions(params);
	}

	runAutomation(params: RunAutomationParams): Promise<RunAutomationResult> {
		return this._requireClient().runAutomation(params);
	}

	fetchAutomationRuns(params: FetchAutomationRunsParams): Promise<FetchAutomationRunsResult> {
		return this._requireClient().fetchAutomationRuns(params);
	}

	getCompletionTriggerCharacters(): Promise<readonly string[]> {
		return this._requireClient().getCompletionTriggerCharacters();
	}

	disposeSession(session: URI): Promise<void> {
		return this._requireClient().disposeSession(session);
	}

	createChat(session: URI, chat: URI, options?: IAgentCreateChatRequestOptions): Promise<void> {
		return this._requireClient().createChat(session, chat, options);
	}

	refreshSubscription(resource: URI): Promise<void> {
		return this._requireClient().refreshSubscription(resource);
	}

	setChatWorkspace(chat: URI, workspace: IAgentCreateChatWorkspace): Promise<void> {
		return this._requireClient().setChatWorkspace(chat, workspace);
	}

	disposeChat(chat: URI): Promise<void> {
		return this._requireClient().disposeChat(chat);
	}

	answerShellAuthentication(chat: URI, requestId: string, answer: string | undefined): Promise<boolean> {
		return this._requireClient().answerShellAuthentication(chat, requestId, answer);
	}

	createTerminal(params: CreateTerminalParams): Promise<void> {
		return this._requireClient().createTerminal(params);
	}

	disposeTerminal(terminal: URI): Promise<void> {
		return this._requireClient().disposeTerminal(terminal);
	}

	invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
		return this._requireClient().invokeChangesetOperation(params);
	}

	handleMcpRequest(channel: string, method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
		return this._requireClient().handleMcpRequest(channel, method, params);
	}

	resourceList(uri: URI): Promise<ResourceListResult> {
		return this._requireClient().resourceList(uri);
	}

	measureWorktreeDiskUsage(root: URI, token: CancellationToken, session?: URI): Promise<number | undefined> {
		return this._requireClient().measureWorktreeDiskUsage(root, token, session);
	}

	prepareSessionWorktreeCleanup(session: URI): Promise<void> {
		return this._requireClient().prepareSessionWorktreeCleanup(session);
	}

	sessionWorktreeCleanup(session: URI, retry: boolean, force?: boolean) {
		return this._requireClient().sessionWorktreeCleanup(session, retry, force);
	}

	listManagedWorktrees(repositories: readonly URI[]) {
		return this._requireClient().listManagedWorktrees(repositories);
	}

	cleanupManagedWorktree(repository: URI, worktree: URI, branch: string, force?: boolean) {
		return this._requireClient().cleanupManagedWorktree(repository, worktree, branch, force);
	}

	resourceRead(uri: URI, encoding?: ContentEncoding): Promise<ResourceReadResult> {
		return this._requireClient().resourceRead(uri, encoding);
	}

	resourceWrite(params: ResourceWriteParams): Promise<ResourceWriteResult> {
		return this._requireClient().resourceWrite(params);
	}

	resourceCopy(params: ResourceCopyParams): Promise<ResourceCopyResult> {
		return this._requireClient().resourceCopy(params);
	}

	resourceDelete(params: ResourceDeleteParams): Promise<ResourceDeleteResult> {
		return this._requireClient().resourceDelete(params);
	}

	resourceMove(params: ResourceMoveParams): Promise<ResourceMoveResult> {
		return this._requireClient().resourceMove(params);
	}

	resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult> {
		return this._requireClient().resourceResolve(params);
	}

	resourceMkdir(params: ResourceMkdirParams): Promise<ResourceMkdirResult> {
		return this._requireClient().resourceMkdir(params);
	}

	createResourceWatch(params: CreateResourceWatchParams): Promise<CreateResourceWatchResult> {
		return this._requireClient().createResourceWatch(params);
	}

	watchResource(params: CreateResourceWatchParams): Promise<IRemoteWatchHandle> {
		return this._requireClient().watchResource(params);
	}
}
