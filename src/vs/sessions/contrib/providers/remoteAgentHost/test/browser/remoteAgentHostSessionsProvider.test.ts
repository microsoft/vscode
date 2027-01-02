/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWorkingDirectoryScopeId } from '../../../../../../platform/agentHost/common/agentHostWorkingDirectories.js';
import assert from 'assert';
import sinon from 'sinon';
import { AgentHostProtocolClient } from '../../../../../../platform/agentHost/browser/agentHostProtocolClient.js';
import { withSessionInitiator } from '../../../../../../platform/agentHost/common/meta/agentSessionInitiatorMeta.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Disposable, DisposableStore, ImmortalReference, toDisposable, type IReference } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AgentSession, type IAgentCreateChatRequestOptions, type IAgentCreateSessionConfig, type IAgentSessionMetadata } from '../../../../../../platform/agentHost/common/agent.js';
import { IAgentHostConnectionsService, type IAgentHostSessionResolutionPolicy, type IAgentHostSessionSchemeAlias } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostConnectionsService } from '../../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IPathService } from '../../../../../../platform/path/common/pathService.js';
import { getAgentHostExtensionInitializeResultMeta } from '../../../../../../platform/agentHost/common/agentHostExtensionProtocol.js';
import { AgentHostWorktreeDiskUsageCapabilityMetaKey } from '../../../../../../platform/agentHost/common/meta/agentHostWorktreeDiskUsageMeta.js';
import type { InitializeResult } from '../../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { PROTOCOL_VERSION } from '../../../../../../platform/agentHost/common/state/protocol/version/registry.js';
import { agentHostAuthority, createAgentHostResourceUriMapper, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { ChangesetKind } from '../../../../../../platform/agentHost/common/changesetUri.js';
import { IAgentHostService, type IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import type { IAgentHostTcpConnection } from '../../../../../../platform/agentHost/common/agentHostTcpConnection.js';
import { BrowserRemoteProxyEnabledSettingId } from '../../../../../../workbench/contrib/browserView/common/browserView.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, NullRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { CLOUD_SANDBOX_TASK_SCHEME, cloudSandboxAddress, cloudSandboxTaskResource, CloudSandboxAutoConnectOnOpenSettingId, CloudSandboxRequestError, ICloudSandboxTask } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { readRemoteSessionOrigin, withRemoteSessionOrigin } from '../../../../../../platform/agentHost/common/meta/agentRemoteSessionMeta.js';
import { AgentHostTransportFailureReason } from '../../../../../../platform/agentHost/common/state/sessionTransport.js';
import { AhpErrorCodes, JsonRpcErrorCodes, ProtocolError } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { SessionArtifactType, withSessionArtifacts } from '../../../../../../platform/agentHost/common/sessionArtifacts.js';
import { ResourceType, type ResolveSessionConfigResult } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { ChatOriginKind, ChangesetStatus, CustomizationType, MessageKind, ResponsePartKind, SessionLifecycle, SessionOriginKind, ToolCallConfirmationReason, ToolCallStatus, ToolResultContentType, TurnState, type AgentCustomization, type AgentInfo, type AutomationState, type ChangesetFile, type ChangesetState, type ChatState, type RootState, type SessionConfigState, type SessionState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ActionType, NotificationType, type ActionEnvelope, type IRootConfigChangedAction, type ChatAction, type SessionAction, type TerminalAction, type INotification, type ClientAnnotationsAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { buildDefaultChatUri, createActiveTurn, createChatState, isAhpAutomationCatalogChannel, readSessionWorkspaceless, SessionStatus as ProtocolSessionStatus, StateComponents, withSessionEhcliAdoptable, withSessionExternal, type ComponentToState, withFolderScopeGitState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { VSCODE_WORKING_DIRECTORY_KEY_POLICY_META_KEY } from '../../../../../../platform/agentHost/common/meta/vscode/agentWorkingDirectoryKeyPolicyMeta.js';
import { RootStateSubscription, type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ConfigurationTarget, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ChatConfiguration } from '../../../../../../workbench/contrib/chat/common/constants.js';
import { IDialogService, IFileDialogService, type IOpenDialogOptions } from '../../../../../../platform/dialogs/common/dialogs.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService, NullTelemetryServiceShape } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { getTelemetryMigrationSessionId } from '../../../../../../platform/agentHost/common/agentTelemetryCorrelation.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IProgressService } from '../../../../../../platform/progress/common/progress.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IChatWidget, IChatWidgetService } from '../../../../../../workbench/contrib/chat/browser/chat.js';
import { IChatService, type ChatSendResult, type IChatSendRequestData, type IChatSendRequestOptions, type IChatRequestAcceptedEvent } from '../../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import type { IChatModel, IChatResponseModel } from '../../../../../../workbench/contrib/chat/common/model/chatModel.js';
import type { IChatViewModel } from '../../../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import type { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import type { IModelContentChangedEvent } from '../../../../../../editor/common/textModelEvents.js';
import { IChatSessionsService } from '../../../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { ILanguageModelsService } from '../../../../../../workbench/contrib/chat/common/languageModels.js';
import { ISessionChangeEvent, ISessionsProvider, ISessionsProviderCreateSessionOptions } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { IAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { DevContainerIdleTimeoutSettingId, DevContainerWorktreeEnabledSettingId, IDevContainerAgentHostService } from '../../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { BRANCH_CHANGES_CHANGESET_ID, ChatInteractivity, ChatModelSource, getChatCapabilities, getGitHubPullRequestRefs, getSessionOwnedGitHubPullRequestRefs, SessionRemoteConnectionFailureReason, SessionStatus, UNCOMMITTED_CHANGES_CHANGESET_ID, type IChat, type IChatCheckpoints, type ISession, type ISessionFileChange } from '../../../../../../workbench/services/sessions/common/session.js';
import { VisibleSessions } from '../../../../../../workbench/services/sessions/browser/visibleSessions.js';
import { SessionPullRequestPresentationModel } from '../../../../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import { buildSessionPullRequestSections } from '../../../../../../workbench/contrib/sessions/browser/chat/sessionChatInputToolbar.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { RemoteAgentHostSessionsProvider, type IRemoteAgentHostSessionsProviderConfig } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostSessionsProvider.js';
import { getRemoteAgentHostPickerKey, RemoteAgentHostPickerVisibility } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostPickerVisibility.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING } from '../../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { getSessionCreationEnvironments } from '../../../../../../workbench/contrib/sessions/browser/chat/sessionEnvironmentPicker.js';
import { CloudSandboxSessionsProvider } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/cloudSandboxSessionsProvider.js';
import { CloudSandboxTaskSessionsProvider, CLOUD_SANDBOX_TASK_PROVIDER_ID, createCloudSandboxTaskSession } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/cloudSandboxTaskSessionsProvider.js';
import { CLOUD_SANDBOX_CREATION_PROVIDER_ID, COPILOT_PROVIDER_ID } from '../../../../../../workbench/contrib/sessions/providers/copilotChatSessions/common/copilotChatSessions.js';
import { ProviderAutomationService } from '../../../../../../workbench/contrib/sessions/browser/automations/providerAutomationService.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IGitHubService } from '../../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { GitHubPullRequestModel } from '../../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestModel.js';
import { IPullRequestIconCache, PullRequestIconCache } from '../../../../../../workbench/contrib/sessions/browser/github/pullRequestIconCache.js';
import { IAgentHostActiveClientService } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostActiveClientService.js';
import { IAgentHostMcpAppToolsService } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostMcpAppToolsService.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IRemoteAgentHostAuthenticationService, RemoteAgentHostAuthenticationService } from '../../../../../../workbench/contrib/chat/browser/remoteAgentHost/remoteAgentHostAuthentication.js';
import { AgentHostSessionAdapter, CopilotCLISessionType } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/baseAgentHostSessionsProvider.js';
import { AgentHostArtifactIntegrations } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostArtifactIntegrations.js';
import { IObservable, autorun, constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { ISessionsManagementService, WorkspaceNotTrustedError } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionHostService } from '../../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ITestSessionWithChat, sessionHostServiceOf, stubFocusedSessionHostFromSessionsService, testGridPanes } from '../../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionsRecentWorkspacesService } from '../../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { MockLabelService } from '../../../../../../workbench/services/label/test/common/mockLabelService.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { extUri, extUriIgnorePathCase, isEqual } from '../../../../../../base/common/resources.js';
import { isLinux } from '../../../../../../base/common/platform.js';
import { INewSessionComposerService, NewSessionComposerService } from '../../../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { isIChatSessionFileChange2 } from '../../../../../../workbench/common/chatSessionFileChange.js';
import { SessionsManagementService } from '../../../../../../workbench/contrib/sessions/browser/sessionsManagementService.js';
import { IChatWidgetHistoryService } from '../../../../../../workbench/contrib/chat/common/widget/chatWidgetHistoryService.js';
import { ICopilotHomeService } from '../../../../../../platform/environment/common/copilotHome.js';
import { TestCopilotHomeService } from '../../../../../../platform/environment/test/common/testCopilotHomeService.js';
import { TestPathService } from '../../../../../../workbench/test/browser/workbenchTestServices.js';

// ---- Mock connection --------------------------------------------------------

class MockAgentConnection extends mock<IAgentConnection>() {
	override readonly resourceUris = createAgentHostResourceUriMapper(agentHostAuthority('localhost:4321'));
	override measureWorktreeDiskUsage?: IAgentConnection['measureWorktreeDiskUsage'];
	override sessionWorktreeCleanup?: IAgentConnection['sessionWorktreeCleanup'];
	actionListenerCount = 0;
	private readonly _onDidAction = new Emitter<ActionEnvelope>({
		onDidAddListener: () => this.actionListenerCount++,
		onWillRemoveListener: () => this.actionListenerCount--,
	});
	override readonly onDidAction = this._onDidAction.event;
	private readonly _onDidNotification = new Emitter<INotification>();
	override readonly onDidNotification = this._onDidNotification.event;

	private readonly _onDidRootStateChange = new Emitter<RootState>();
	private _rootStateValue: RootState = { agents: [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] } as AgentInfo] };
	override readonly rootState: IAgentSubscription<RootState>;
	readonly handshakeState = observableValue<InitializeResult>(this, {
		protocolVersion: PROTOCOL_VERSION,
		serverSeq: 0,
		snapshots: [],
		_meta: { 'vscode.agentHost': true } as Record<string, unknown>,
		automations: { create: {}, schedules: {}, runCancellation: {} },
	});
	override readonly initializeResult: IAgentConnection['initializeResult'] = this.handshakeState;

	override readonly clientId = 'test-client-1';
	private readonly _sessions = new Map<string, IAgentSessionMetadata>();
	public disposedSessions: URI[] = [];
	public dispatchedActions: { channel: string; action: ChatAction | SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction; clientId: string; clientSeq: number }[] = [];
	public failResolveSessionConfig = false;
	/** Simulates a responsive host: session subscriptions receive a snapshot and dispatched actions are echoed. */
	public echoDispatchedActions = false;
	public dispatchedActionRejectionReason: string | undefined;
	public resolveSessionConfigResult: ResolveSessionConfigResult = { schema: { type: 'object', properties: {} }, values: { isolation: 'worktree' } };

	private _nextSeq = 0;

	constructor() {
		super();
		const self = this;
		this.rootState = {
			get value() { return self._rootStateValue; },
			get verifiedValue() { return self._rootStateValue; },
			onDidChange: self._onDidRootStateChange.event,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
	}

	nextClientSeq(): number {
		return this._nextSeq++;
	}

	override async listSessions(): Promise<IAgentSessionMetadata[]> {
		return [...this._sessions.values()];
	}

	override async disposeSession(session: URI): Promise<void> {
		this.disposedSessions.push(session);
		const rawId = AgentSession.id(session);
		this._sessions.delete(rawId);
	}

	public createdSessionUris: URI[] = [];
	public createdSessionConfigs: (IAgentCreateSessionConfig | undefined)[] = [];
	override async createSession(config?: IAgentCreateSessionConfig): Promise<URI> {
		const uri = config?.session ?? URI.parse('copilotcli:///auto');
		this.createdSessionUris.push(uri);
		this.createdSessionConfigs.push(config);
		return uri;
	}

	override async resolveSessionConfig(): Promise<ResolveSessionConfigResult> {
		await Promise.resolve();
		if (this.failResolveSessionConfig) {
			throw new Error('resolveSessionConfig unavailable');
		}
		return this.resolveSessionConfigResult;
	}

	override async sessionConfigCompletions() {
		return { items: [] };
	}

	dispatchAction(channel: string, action: ChatAction | SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction, clientId: string, clientSeq: number): void {
		this.dispatchedActions.push({ channel, action, clientId, clientSeq });
	}

	override dispatch(channel: string, action: ChatAction | SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction): void {
		this.dispatchedActions.push({ channel, action, clientId: this.clientId, clientSeq: this._nextSeq++ });
		if (this.echoDispatchedActions) {
			queueMicrotask(() => this.fireAction({ channel, action, serverSeq: this._nextSeq++, origin: undefined, rejectionReason: this.dispatchedActionRejectionReason } as ActionEnvelope));
		}
	}

	// Test helpers
	addSession(meta: IAgentSessionMetadata): void {
		this._sessions.set(AgentSession.id(meta.session), meta);
	}

	// ---- Session-state subscriptions ---------------------------------------

	private readonly _sessionStateEmitters = new Map<string, Emitter<SessionState | AutomationState | ChatState | ChangesetState>>();
	private readonly _sessionStateErrorEmitters = new Map<string, Emitter<Error>>();
	private readonly _sessionStateValues = new Map<string, SessionState | AutomationState | ChatState | ChangesetState>();
	public sessionSubscribeCounts = new Map<string, number>();
	public sessionUnsubscribeCounts = new Map<string, number>();
	/**
	 * Channel URIs whose next subscribe fails the way a session the host has not created yet
	 * does: the reference resolves, then settles into an error state via `onDidError`.
	 */
	public readonly failNextSessionSubscribe = new Set<string>();

	override getSubscription<T>(kind: StateComponents, resource: URI): IReference<IAgentSubscription<T>> {
		const key = resource.toString();
		if (isAhpAutomationCatalogChannel(key) && !this._sessionStateValues.has(key)) {
			this._sessionStateValues.set(key, { entries: [] });
		}
		const reference = this._getSubscription<T>(key);
		if (kind === StateComponents.Session && this.echoDispatchedActions && !this._sessionStateValues.has(key)) {
			const meta = this._sessions.get(AgentSession.id(resource));
			queueMicrotask(() => this.setChannelState(resource, {
				provider: AgentSession.provider(resource) ?? 'copilotcli', title: meta?.summary ?? '', status: meta?.status ?? ProtocolSessionStatus.Idle,
				lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [],
			}));
		}
		return reference;
	}

	override getSubscriptionUnmanaged<T extends StateComponents>(_kind: T, resource: URI): IAgentSubscription<ComponentToState[T]> | undefined {
		const key = resource.toString();
		const emitter = this._sessionStateEmitters.get(key);
		const errorEmitter = this._sessionStateErrorEmitters.get(key);
		if (!emitter || !errorEmitter) {
			return undefined;
		}
		const self = this;
		return {
			get value() { return self._sessionStateValues.get(key) as ComponentToState[T] | Error | undefined; },
			get verifiedValue() { return self._sessionStateValues.get(key) as ComponentToState[T] | undefined; },
			onDidChange: emitter.event as Event<ComponentToState[T]>,
			onDidError: errorEmitter.event,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
	}

	private _getSubscription<T>(key: string): IReference<IAgentSubscription<T>> {
		this.sessionSubscribeCounts.set(key, (this.sessionSubscribeCounts.get(key) ?? 0) + 1);
		let emitter = this._sessionStateEmitters.get(key);
		if (!emitter) {
			emitter = new Emitter<SessionState | AutomationState | ChatState | ChangesetState>();
			this._sessionStateEmitters.set(key, emitter);
		}
		let errorEmitter = this._sessionStateErrorEmitters.get(key);
		if (!errorEmitter) {
			errorEmitter = new Emitter<Error>();
			this._sessionStateErrorEmitters.set(key, errorEmitter);
		}
		const failing = this.failNextSessionSubscribe.delete(key);
		const self = this;
		let error: Error | undefined;
		const sub: IAgentSubscription<T> = {
			get value() { return (error ?? self._sessionStateValues.get(key)) as unknown as T | Error | undefined; },
			get verifiedValue() { return self._sessionStateValues.get(key) as unknown as T | undefined; },
			onDidChange: emitter.event as unknown as Event<T>,
			onDidError: errorEmitter.event,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
		if (failing) {
			// Defer the error so the consumer can attach listeners after the reference resolves.
			queueMicrotask(() => {
				error = new Error(`not found: ${key}`);
				errorEmitter.fire(error);
			});
		}
		return {
			object: sub,
			dispose: () => {
				this.sessionUnsubscribeCounts.set(key, (this.sessionUnsubscribeCounts.get(key) ?? 0) + 1);
			},
		};
	}

	setSessionState(rawId: string, provider: string, state: SessionState): void {
		this.setChannelState(AgentSession.uri(provider, rawId), state);
	}

	setChannelState(resource: URI, state: SessionState | ChatState | ChangesetState): void {
		const key = resource.toString();
		this._sessionStateValues.set(key, state);
		this._sessionStateEmitters.get(key)?.fire(state);
	}

	setAgents(agents: AgentInfo[]): void {
		this._rootStateValue = { agents };
		this._onDidRootStateChange.fire(this._rootStateValue);
	}

	fireNotification(n: INotification): void {
		this._onDidNotification.fire(n);
	}

	fireAction(envelope: ActionEnvelope): void {
		this._onDidAction.fire(envelope);
	}

	dispose(): void {
		this._onDidAction.dispose();
		this._onDidNotification.dispose();
		this._onDidRootStateChange.dispose();
		for (const emitter of this._sessionStateEmitters.values()) {
			emitter.dispose();
		}
		this._sessionStateEmitters.clear();
		for (const emitter of this._sessionStateErrorEmitters.values()) {
			emitter.dispose();
		}
		this._sessionStateErrorEmitters.clear();
	}
}

// ---- Test helpers -----------------------------------------------------------

function createSession(id: string, opts?: { session?: URI; provider?: string; summary?: string; project?: { uri: URI; displayName: string }; workingDirectory?: URI; startTime?: number; modifiedTime?: number; status?: ProtocolSessionStatus; _meta?: IAgentSessionMetadata['_meta'] }): IAgentSessionMetadata {
	return {
		session: opts?.session ?? AgentSession.uri(opts?.provider ?? 'copilotcli', id),
		...(opts?.session ? { provider: opts.provider ?? 'copilotcli' } : {}),
		startTime: opts?.startTime ?? 1000,
		modifiedTime: opts?.modifiedTime ?? 2000,
		summary: opts?.summary,
		status: opts?.status,
		project: opts?.project,
		workingDirectories: opts?.workingDirectory ? [opts?.workingDirectory] : undefined,
		_meta: opts?._meta,
	};
}

function createProvider(disposables: DisposableStore, connection: MockAgentConnection, overrides?: { fileService?: IFileService; fileDialogService?: IFileDialogService; address?: string; preferenceKey?: string; connectionName?: string | undefined; chatService?: IChatService; sendRequest?: (resource: URI, message: string, options?: IChatSendRequestOptions) => Promise<ChatSendResult>; onDidAcceptRequest?: Event<IChatRequestAcceptedEvent>; openSession?: boolean; storageService?: IStorageService; localAgentHostService?: IAgentHostService; remoteAgentHostService?: IRemoteAgentHostService; noConnection?: boolean; connectOnDemand?: () => Promise<void>; isWebPlatform?: boolean; workspaceTrusted?: boolean; setUrisTrust?: (uris: URI[], trusted: boolean) => Promise<void>; configurationService?: IConfigurationService; composerService?: INewSessionComposerService; omitHostFromWorkspaceLabel?: boolean; workspaceTypeIcon?: ThemeIcon; sessionSchemeAlias?: IAgentHostSessionSchemeAlias; defaultChangesetKind?: IRemoteAgentHostSessionsProviderConfig['defaultChangesetKind']; sessionResolutionPolicies?: Array<{ authority: string; policy: IAgentHostSessionResolutionPolicy }>; devContainerWorktreeScope?: string; devContainerLifecycle?: IRemoteAgentHostSessionsProviderConfig['devContainerLifecycle']; devContainerSourceWorkspace?: URI; resolveDevContainerWorktreeConnection?: IRemoteAgentHostSessionsProviderConfig['resolveDevContainerWorktreeConnection']; readOnlyWhenDisconnected?: boolean; ctor?: typeof RemoteAgentHostSessionsProvider; labelService?: ILabelService; logService?: ILogService; defaultDirectory?: string; activeSession?: IObservable<ITestSessionWithChat | undefined>; deleteSessionsOnDemand?: IRemoteAgentHostSessionsProviderConfig['deleteSessionsOnDemand']; telemetryService?: ITelemetryService; workingDirectoryResolver?: IAgentHostSessionWorkingDirectoryResolver; notificationService?: Pick<INotificationService, 'error' | 'info'>; chatWidgetService?: Pick<IChatWidgetService, 'lastFocusedWidget' | 'onDidChangeFocusedWidget'> }, configOverrides: Partial<IRemoteAgentHostSessionsProviderConfig> = {}): RemoteAgentHostSessionsProvider {
	const instantiationService = disposables.add(new TestInstantiationService());

	instantiationService.stub(IRemoteAgentHostAuthenticationService, new RemoteAgentHostAuthenticationService());
	instantiationService.stubInstance(AgentHostArtifactIntegrations, { setConnection: () => { }, dispose: () => { } });
	instantiationService.stub(INewSessionComposerService, overrides?.composerService ?? disposables.add(new NewSessionComposerService()));
	instantiationService.stub(IAgentHostSessionWorkingDirectoryResolver, overrides?.workingDirectoryResolver ?? new class extends mock<IAgentHostSessionWorkingDirectoryResolver>() {
		override registerResolver() { return Disposable.None; }
	}());
	instantiationService.stub(IFileDialogService, overrides?.fileDialogService ?? {});
	instantiationService.stub(IFileService, overrides?.fileService ?? {});
	instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
	instantiationService.stub(IConfigurationService, overrides?.configurationService ?? new TestConfigurationService({
		[DevContainerIdleTimeoutSettingId]: 300, [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: true,
	}));
	instantiationService.stub(INotificationService, overrides?.notificationService ?? { error: () => { } });
	instantiationService.stub(ITelemetryService, overrides?.telemetryService ?? NullTelemetryService);
	instantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
		override isWorkspaceTrusted(): boolean { return overrides?.workspaceTrusted ?? true; }
		override async getUriTrustInfo(uri: URI) { return { uri, trusted: overrides?.workspaceTrusted ?? true }; }
		override async setUrisTrust(uris: URI[], trusted: boolean): Promise<void> { await overrides?.setUrisTrust?.(uris, trusted); }
	});
	instantiationService.stub(IChatSessionsService, {
		getChatSessionContribution: () => ({ type: 'remote-test-copilot', name: 'test', displayName: 'Test', description: 'test', icon: undefined }),
		getOrCreateChatSession: async () => ({ onWillDispose: () => ({ dispose() { } }), sessionResource: URI.from({ scheme: 'test' }), history: [], dispose() { } }),
	});
	instantiationService.stub(IChatService, overrides?.chatService ?? {
		onDidAcceptRequest: overrides?.onDidAcceptRequest ?? Event.None,
		acquireOrLoadSession: async () => undefined,
		sendRequest: overrides?.sendRequest ?? (async (): Promise<ChatSendResult> => ({ kind: 'sent' as const, data: {} as ChatSendResult extends { kind: 'sent'; data: infer D } ? D : never })),
	});
	instantiationService.stub(IChatWidgetService, {
		openSession: async () => overrides?.openSession ? new class extends mock<IChatWidget>() { }() : undefined,
		lastFocusedWidget: overrides?.chatWidgetService?.lastFocusedWidget,
		onDidChangeFocusedWidget: overrides?.chatWidgetService?.onDidChangeFocusedWidget ?? Event.None,
	});
	instantiationService.stub(ILanguageModelsService, {
		onDidChangeLanguageModels: Event.None,
		onDidChangeModelVisibility: Event.None,
		getLanguageModelIds: () => [],
		lookupLanguageModel: () => undefined,
	});
	instantiationService.stub(IStorageService, overrides?.storageService ?? disposables.add(new InMemoryStorageService()));
	instantiationService.stub(IAgentHostService, overrides?.localAgentHostService ?? new class extends mock<IAgentHostService>() { }());
	instantiationService.stub(IRemoteAgentHostService, overrides?.remoteAgentHostService ?? new NullRemoteAgentHostService());
	const sessionResources = new ResourceMap<URI>();
	const sessionResourcesChanged = disposables.add(new Emitter<void>());
	instantiationService.stub(IAgentHostConnectionsService, upcastPartial<IAgentHostConnectionsService>({
		findSessionResource: backend => sessionResources.get(backend),
		onDidChangeSessionResolution: sessionResourcesChanged.event,
		batchSessionResolutionChanges: fn => fn(),
		registerSessionResource: (backend, authority, provider) => {
			const resource = backend.with({ scheme: `remote-${authority}-${provider ?? backend.scheme}` });
			if (!sessionResources.has(backend)) {
				sessionResources.set(backend, resource);
				sessionResourcesChanged.fire();
			}
			return resource;
		},
		unregisterSessionResource: backend => {
			if (sessionResources.delete(backend)) {
				sessionResourcesChanged.fire();
			}
		},
		registerSessionResourceAlias: (resource, backend) => {
			const previous = sessionResources.get(backend);
			sessionResources.set(backend, resource);
			return toDisposable(() => {
				if (previous) {
					sessionResources.set(backend, previous);
				} else {
					sessionResources.delete(backend);
				}
			});
		},
		getSessionResource: backend => sessionResources.get(backend),
		registerSessionResolutionPolicy: (authority, policy) => {
			overrides?.sessionResolutionPolicies?.push({ authority, policy });
			return Disposable.None;
		},
	}));
	instantiationService.stub(IProgressService, {});
	instantiationService.stub(ILabelService, overrides?.labelService ?? new MockLabelService());
	instantiationService.stub(IUriIdentityService, new class extends mock<IUriIdentityService>() {
		override readonly extUri = extUri;
	});
	instantiationService.stub(ISessionsRecentWorkspacesService, upcastPartial<ISessionsRecentWorkspacesService>({
		onDidChangeRecentWorkspaces: Event.None,
		onDidRemoveRecentWorkspaces: Event.None,
	}));
	instantiationService.stub(ILogService, overrides?.logService ?? new NullLogService());
	instantiationService.stub(IGitHubService, new class extends mock<IGitHubService>() {
		override findPullRequestNumberByHeadBranch = async () => undefined;
		override createPullRequestModelReference = () => new ImmortalReference(new class extends mock<GitHubPullRequestModel>() {
			override readonly pullRequest = constObservable(undefined);
		}());
	}());
	instantiationService.stub(IPullRequestIconCache, instantiationService.createInstance(PullRequestIconCache));
	instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
		readonly activeSession = overrides?.activeSession ?? constObservable<ITestSessionWithChat | undefined>(undefined);
		readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		readonly gridShown: IObservable<readonly (ITestSessionWithChat | undefined)[]> = constObservable<readonly (ITestSessionWithChat | undefined)[]>([]);
		override readonly slotPanes = testGridPanes(this.gridShown);
	}());
	instantiationService.stub(ISessionHostService, sessionHostServiceOf(disposables, instantiationService.get(ISessionsService)));
	stubFocusedSessionHostFromSessionsService(instantiationService);
	instantiationService.stub(IAgentHostActiveClientService, new class extends mock<IAgentHostActiveClientService>() {
		override acquireSessionTools = () => new ImmortalReference(constObservable([]));
		override acquireScope = (_sessionType: string, _roots: readonly URI[]) => ({
			customizations: constObservable([]),
			customAgents: constObservable([]),
			tools: constObservable([]),
			isResolved: constObservable(true),
			whenResolved: () => Promise.resolve(),
			getSyncedUri: () => undefined,
			activeClient: (clientId: string) => constObservable({ clientId, tools: [], customizations: [] }),
			dispose: () => { },
		});
	}());

	instantiationService.stub(IAgentHostMcpAppToolsService, new class extends mock<IAgentHostMcpAppToolsService>() {
		override getToolDefinitions = () => constObservable([]);
	}());

	const config: IRemoteAgentHostSessionsProviderConfig = {
		address: overrides?.address ?? 'localhost:4321',
		preferenceKey: overrides?.preferenceKey,
		name: overrides !== undefined && Object.prototype.hasOwnProperty.call(overrides, 'connectionName') ? overrides.connectionName ?? '' : 'Test Host',
		connectOnDemand: overrides?.connectOnDemand,
		deleteSessionsOnDemand: overrides?.deleteSessionsOnDemand,
		omitHostFromWorkspaceLabel: overrides?.omitHostFromWorkspaceLabel,
		workspaceTypeIcon: overrides?.workspaceTypeIcon,
		sessionSchemeAlias: overrides?.sessionSchemeAlias,
		defaultChangesetKind: overrides?.defaultChangesetKind,
		devContainerWorktreeScope: overrides?.devContainerWorktreeScope,
		devContainerLifecycle: overrides?.devContainerLifecycle,
		devContainerSourceWorkspaceUri: overrides?.devContainerSourceWorkspace,
		resolveDevContainerWorktreeConnection: overrides?.resolveDevContainerWorktreeConnection,
		readOnlyWhenDisconnected: overrides?.readOnlyWhenDisconnected,
		...configOverrides,
	};

	const baseCtor = overrides?.ctor ?? RemoteAgentHostSessionsProvider;
	const providerCtor = overrides?.isWebPlatform !== undefined
		? class extends baseCtor {
			protected override get isWebPlatform(): boolean { return overrides.isWebPlatform!; }
		}
		: baseCtor;
	const provider = disposables.add(instantiationService.createInstance(providerCtor, config));
	if (!overrides?.noConnection) {
		provider.setConnection(connection, overrides?.defaultDirectory);
		if (overrides?.devContainerLifecycle) {
			// Like the Dev Container service, which reports the connected status with each connection.
			provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		}
	}
	return provider;
}

/** A chat widget whose input reports user edits through `onDidChangeDraft` and every edit through `onDidChangeModelContent`. */
function createTypingChatWidget(onDidChangeDraft: Event<void>, sessionResource: URI, onDidChangeModelContent: Event<IModelContentChangedEvent> = Event.None): IChatWidget {
	return upcastPartial<IChatWidget>({
		onDidChangeDraft,
		inputEditor: upcastPartial<ICodeEditor>({ onDidChangeModelContent }),
		viewModel: upcastPartial<IChatViewModel>({ sessionResource }),
	});
}

/** Waits until the config of `session`'s main chat satisfies `predicate`. */
async function waitForSessionConfig(provider: RemoteAgentHostSessionsProvider, session: Pick<ISession, 'sessionId' | 'mainChat'>, predicate: (config: ResolveSessionConfigResult | undefined) => boolean): Promise<void> {
	const { sessionId } = session;
	const chat = session.mainChat.get().resource;
	if (predicate(provider.getSessionConfig(sessionId, chat))) {
		return;
	}

	await new Promise<void>(resolve => {
		const disposable = provider.onDidChangeSessionConfig(changedSessionId => {
			if (changedSessionId === sessionId && predicate(provider.getSessionConfig(sessionId, chat))) {
				disposable.dispose();
				resolve();
			}
		});
	});
}

function fireSessionAdded(connection: MockAgentConnection, rawId: string, opts?: { session?: URI; provider?: string; title?: string; project?: { uri: string; displayName: string }; workingDirectory?: string; createdAt?: string; modifiedAt?: string; metadata?: Record<string, unknown>; status?: ProtocolSessionStatus }): void {
	const provider = opts?.provider ?? 'copilotcli';
	const sessionUri = opts?.session ?? AgentSession.uri(provider, rawId);
	connection.fireNotification({
		channel: 'ahp-root://',
		type: NotificationType.SessionAdded,
		summary: {
			resource: sessionUri.toString(),
			provider,
			title: opts?.title ?? `Session ${rawId}`,
			status: opts?.status ?? ProtocolSessionStatus.Idle,
			createdAt: opts?.createdAt ?? new Date().toISOString(),
			modifiedAt: opts?.modifiedAt ?? new Date().toISOString(),
			project: opts?.project,
			workingDirectories: opts?.workingDirectory ? [opts.workingDirectory] : undefined,
			_meta: opts?.metadata,
		},
	});
}

function fireSessionSummaryChanged(connection: MockAgentConnection, rawId: string, status: ProtocolSessionStatus, provider = 'copilotcli'): void {
	connection.fireNotification({
		channel: 'ahp-root://',
		type: NotificationType.SessionSummaryChanged,
		session: AgentSession.uri(provider, rawId).toString(),
		changes: { status },
	});
}

function fireSessionRemoved(connection: MockAgentConnection, rawId: string, provider = 'copilotcli'): void {
	const sessionUri = AgentSession.uri(provider, rawId);
	connection.fireNotification({
		channel: 'ahp-root://',
		type: NotificationType.SessionRemoved,
		session: sessionUri.toString(),
	});
}

suite('RemoteAgentHostSessionsProvider', () => {
	const disposables = new DisposableStore();
	let connection: MockAgentConnection;

	setup(() => {
		connection = new MockAgentConnection();
		disposables.add(toDisposable(() => connection.dispose()));
	});

	teardown(() => {
		disposables.clear();
		sinon.restore();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves a failed protocol handshake as incompatible automation availability', () => {
		const provider = createProvider(disposables, connection, { noConnection: true });
		const snapshot = () => ({
			state: provider.automations!.catalogueState.get(),
			reason: provider.automations!.unavailableReasonCode!.get(),
			canCreate: provider.automations!.canCreateAutomation.get(),
		});
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.incompatible('Protocol version mismatch', ['1']));
		const failedHandshake = snapshot();
		provider.clearConnection();
		const cleared = snapshot();
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connecting);
		const retrying = snapshot();
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
		assert.deepStrictEqual({ failedHandshake, cleared, retrying, disconnected: snapshot() }, {
			failedHandshake: { state: 'unavailable', reason: 'incompatible', canCreate: false },
			cleared: { state: 'unavailable', reason: 'incompatible', canCreate: false },
			retrying: { state: 'unavailable', reason: 'disconnected', canCreate: false },
			disconnected: { state: 'unavailable', reason: 'disconnected', canCreate: false },
		});
	});

	for (const enabled of [undefined, false, true]) {
		test(`GitHub environment Automation opt-in ${enabled} preserves negotiated host support`, () => {
			const setting = 'chat.automations.githubEnvironments.enabled';
			const configurationService = new TestConfigurationService({
				'chat.automations.enabled': true,
				[setting]: enabled,
			});
			connection.handshakeState.set({
				...connection.handshakeState.get(),
				_meta: getAgentHostExtensionInitializeResultMeta(),
			}, undefined);
			const config = { name: 'GitHub environment', automationEnablementSetting: setting };
			const provider = createProvider(disposables, connection, { configurationService }, config);
			const optIn = {
				state: provider.automations?.catalogueState.get(),
				create: provider.automations?.canCreateAutomation.get(),
			};
			connection.handshakeState.set({ ...connection.handshakeState.get(), automations: undefined }, undefined);
			assert.deepStrictEqual({
				optIn,
				withoutHostSupport: provider.automations?.canCreateAutomation.get(),
			}, {
				optIn: { state: enabled === true ? 'ready' : 'unavailable', create: enabled === true },
				withoutHostSupport: false,
			});
		});
	}

	test('GitHub environment Automation opt-in changes revoke access without disabling direct hosts', async () => {
		const setting = 'chat.automations.githubEnvironments.enabled';
		const parent = 'chat.automations.enabled';
		const configurationService = new TestConfigurationService({ [parent]: true, [setting]: true });
		connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: getAgentHostExtensionInitializeResultMeta() }, undefined);
		const config = { name: 'GitHub environment', automationEnablementSetting: setting };
		const environment = createProvider(disposables, connection, { configurationService }, config);
		const direct = createProvider(disposables, connection, { configurationService });
		const states: { environment: boolean | undefined; environmentEnabled: boolean | undefined; direct: boolean | undefined; directEnabled: boolean | undefined }[] = [];
		const snapshot = () => states.push({
			environment: environment.automations?.canCreateAutomation.get(),
			environmentEnabled: environment.automations?.enabled?.get(),
			direct: direct.automations?.canCreateAutomation.get(),
			directEnabled: direct.automations?.enabled?.get(),
		});
		snapshot();
		for (const [key, value] of [[setting, false], [setting, true], [parent, false]] as const) {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				affectsConfiguration: section => section === key,
			});
			snapshot();
		}
		// An opted-out GitHub environment is left out of aggregates; direct hosts keep their unavailable state.
		assert.deepStrictEqual(states, [
			{ environment: true, environmentEnabled: true, direct: true, directEnabled: true },
			{ environment: false, environmentEnabled: false, direct: true, directEnabled: true },
			{ environment: true, environmentEnabled: true, direct: true, directEnabled: true },
			{ environment: false, environmentEnabled: false, direct: false, directEnabled: true },
		]);
	});

	test('only GitHub environment Automation drafts convert Copilot-vocabulary config to native keys', async () => {
		connection.resolveSessionConfigResult = {
			schema: {
				type: 'object', properties: {
					approvalMode: { type: 'string', title: 'Approvals', enum: ['manual', 'assisted', 'allow-all'], default: 'manual', sessionMutable: true },
					target: { type: 'string', title: 'Target', enum: ['workspace', 'worktree'], default: 'workspace', sessionMutable: false },
					baseBranch: { type: 'string', title: 'Base branch', enumDynamic: true, sessionMutable: false },
				}
			},
			values: { approvalMode: 'allow-all', target: 'worktree', baseBranch: 'main' },
		};
		const capture = async (config?: Partial<IRemoteAgentHostSessionsProviderConfig>) => {
			const provider = createProvider(disposables, connection, undefined, config);
			const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
			await waitForSessionConfig(provider, session, value => value?.values.approvalMode === 'allow-all');
			const draft = provider.getDraftSessionConfiguration(session.sessionId);
			return { config: draft?.sessionTemplate?.config, permissionLevel: draft?.permissionLevel };
		};
		assert.deepStrictEqual({
			direct: await capture(),
			environment: await capture({ name: 'GitHub environment', automationEnablementSetting: 'chat.automations.githubEnvironments.enabled' }),
		}, {
			direct: { config: { approvalMode: 'allow-all', target: 'worktree', baseBranch: 'main' }, permissionLevel: undefined },
			environment: { config: { autoApprove: 'autoApprove' }, permissionLevel: 'autoApprove' },
		});
	});

	/** The sessions management service over `provider` alone, as a window registers it. */
	function createManagementService(provider: ISessionsProvider): ISessionsManagementService {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override readonly onDidChangeProviders = Event.None;
			override getProviders() { return [provider]; }
			override getProvider<T extends ISessionsProvider>(id: string): T | undefined { return id === provider.id ? provider as T : undefined; }
		}());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IUriIdentityService, { extUri: extUriIgnorePathCase });
		instantiationService.stub(IChatService, { onDidSubmitRequest: Event.None });
		instantiationService.stub(IChatWidgetHistoryService, new class extends mock<IChatWidgetHistoryService>() {
			override moveHistory(): void { }
		}());
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(IPathService, new TestPathService(URI.file('/home/test')));
		instantiationService.stub(ICopilotHomeService, new TestCopilotHomeService(URI.file('/home/test')));
		instantiationService.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() { }());
		instantiationService.stub(IWorkspaceTrustManagementService, { getUriTrustInfo: async uri => ({ uri, trusted: true }) });
		instantiationService.stub(INotificationService, new class extends mock<INotificationService>() { }());
		return disposables.add(instantiationService.createInstance(SessionsManagementService));
	}

	function createTaskCatalog(tasks: readonly ICloudSandboxTask[], discover: (taskId: string) => Promise<void> = async () => { }) {
		class Runtime extends CloudSandboxSessionsProvider {
			createCatalog(): CloudSandboxTaskSessionsProvider {
				return this._instantiationService.createInstance(CloudSandboxTaskSessionsProvider);
			}
		}
		const storage = disposables.add(new InMemoryStorageService());
		const resources = new Map(tasks.map(task => [task.sessionId, cloudSandboxTaskResource(task.taskId)]));
		const runtime = createProvider(disposables, connection, { noConnection: true, storageService: storage, ctor: Runtime }, {
			providerId: CLOUD_SANDBOX_TASK_PROVIDER_ID,
			mapSessionResource: session => resources.get(AgentSession.id(session)),
		});
		assert.ok(runtime instanceof Runtime);
		const catalog = disposables.add(runtime.createCatalog());
		catalog.initialize({
			accountKey: () => 'account',
			resolve: async () => { throw new Error('Read-state changes must not acquire an execution.'); },
			rename: async () => { }, archive: async () => { }, delete: async () => { }, discover,
		});
		return { runtime, catalog, storage };
	}

	test('gives a session of several folders no repository changesets, although the host records its folders, as it may be from before it served their scopes', () => {
		const api = URI.file('/work/api');
		const web = URI.file('/work/web');
		const metadata = createSession('folders', { workingDirectory: api });
		connection.addSession(metadata);
		const provider = createProvider(disposables, connection);
		// What a local host records for two folders that are each a repository, which serves their scopes
		const meta = withFolderScopeGitState(undefined, getWorkingDirectoryScopeId([web.toString()]), { branchName: 'main' }, [web.toString()]);
		provider.seedSessions([{ ...metadata, workingDirectories: [api, web], _meta: meta }]);
		const session = provider.getSessions().find(candidate => candidate.resource.path.endsWith('/folders'))!;
		const folders = session.workspace.get()?.folders.map(folder => folder.workingDirectory) ?? [];
		assert.deepStrictEqual({
			folders: folders.length,
			changesets: folders.flatMap(folder => [BRANCH_CHANGES_CHANGESET_ID, UNCOMMITTED_CHANGES_CHANGESET_ID].map(changesetId => session.getRepositoryChangeset?.(folder, changesetId))),
		}, { folders: 2, changesets: [undefined, undefined, undefined, undefined] });
	});

	test('matches a folder to the Git state the host recorded for a case-differing folder only when the host folds case', () => {
		const api = URI.file('/w/api');
		const repo = URI.file('/w/Repo');
		const hostFolder = 'file:///w/repo';
		const sessions = { matchCase: createSession('linux-host', { workingDirectory: api }), ignoreCase: createSession('mac-host', { workingDirectory: api }), lookalike: createSession('lookalike-host', { workingDirectory: api }) };
		connection.addSession(sessions.matchCase);
		connection.addSession(sessions.ignoreCase);
		connection.addSession(sessions.lookalike);
		const provider = createProvider(disposables, connection);
		// The host recorded the Git state of a lowercase folder with its own comparer, and not under the client's casing
		const hostMeta = (policy: 'matchCase' | 'ignoreCase', policyKey = VSCODE_WORKING_DIRECTORY_KEY_POLICY_META_KEY) => ({
			...withFolderScopeGitState(undefined, getWorkingDirectoryScopeId([hostFolder], policy === 'matchCase' ? extUri : extUriIgnorePathCase), { branchName: 'main' }, [hostFolder]),
			[policyKey]: policy,
		});
		provider.seedSessions([
			{ ...sessions.matchCase, workingDirectories: [api, repo], _meta: hostMeta('matchCase') },
			{ ...sessions.ignoreCase, workingDirectories: [api, repo], _meta: hostMeta('ignoreCase') },
			// Another host's unnamespaced field of the same name, opposite to the client's own casing, must not set the policy: the client keeps its OS-biased keys
			{ ...sessions.lookalike, workingDirectories: [api, repo], _meta: hostMeta(isLinux ? 'ignoreCase' : 'matchCase', 'workingDirectoryKeyPolicy') },
		]);
		const folderBranches = (name: string) => provider.getSessions().find(candidate => candidate.resource.path.endsWith(`/${name}`))?.workspace.get()?.folders.map(folder => folder.gitRepository?.branchName);
		assert.deepStrictEqual({
			linuxHost: folderBranches('linux-host'),
			macOrWindowsHost: folderBranches('mac-host'),
			unnamespacedLookalike: folderBranches('lookalike-host'),
		}, { linuxHost: [undefined, undefined], macOrWindowsHost: [undefined, 'main'], unnamespacedLookalike: [undefined, isLinux ? undefined : 'main'] });
	});

	test('without a listing scope, a provider that lists its sessions its own way finds by lookup exactly the sessions it lists', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const ids = (sessions: readonly ISession[]) => sessions.map(session => session.sessionId).sort();
		const listedAndFound = (provider: { getSessions(): ISession[]; getAllSessions(): ISession[] }) => ({ listed: ids(provider.getSessions()), found: ids(provider.getAllSessions()) });

		// The Cloud catalog lists its task rows, not the cache of its base
		const { catalog, runtime: sandbox } = createTaskCatalog([]);
		catalog.setTasks([{ taskId: 'first', name: 'First' }, { taskId: 'second', name: 'Second' }]);
		const catalogRows = listedAndFound(catalog);

		// A cloud sandbox withholds a session it provisioned until it publishes it
		sandbox.seedProvisionalSession({ session: AgentSession.uri('ahp-session', 'withheld'), provider: 'copilotcli', startTime: 0, modifiedTime: 0, summary: 'Withheld' });
		const withheld = listedAndFound(sandbox);

		// A remote host that is unreachable unpublishes its cached sessions
		connection.addSession(createSession('cached', { summary: 'Cached' }));
		const remote = createProvider(disposables, connection);
		await timeout(0);
		remote.unpublishCachedSessions();
		const unpublished = listedAndFound(remote);

		// The sessions management service finds the logical Cloud task rows, before any environment is attached
		const management = createManagementService(catalog);
		const first = catalog.getSessions().find(row => row.title.get() === 'First')!;
		const lookups = {
			bySession: management.getSession(first.resource) === first,
			byChat: management.getSessionForChatResource(first.mainChat.get().resource)?.session === first,
		};

		assert.deepStrictEqual({ catalogRows: catalogRows.found.length, catalog: catalogRows.found, lookups, withheld, unpublished }, {
			catalogRows: 2,
			catalog: catalogRows.listed,
			lookups: { bySession: true, byChat: true },
			withheld: { listed: [], found: [] },
			unpublished: { listed: [], found: [] },
		});
	}));

	test('resource lookups follow a Cloud task rebinding to another environment, also for observers of the same update', () => {
		const { catalog } = createTaskCatalog([]);
		catalog.setTasks([{ taskId: 'task', name: 'Task', environmentId: 'first-env', sessionId: 'first-session' }]);
		const management = createManagementService(catalog);
		const row = catalog.getSessions()[0];
		const firstAlias = row.previousIdentities![0].resource;
		const second: ICloudSandboxTask = { taskId: 'task', name: 'Renamed', environmentId: 'second-env', sessionId: 'second-session' };
		const secondAlias = createCloudSandboxTaskSession(second).session.previousIdentities![0].resource;
		const lookups = () => ({ byFirstAlias: management.getSession(firstAlias)?.resource.toString(), bySecondAlias: management.getSession(secondAlias)?.resource.toString() });
		const warm = lookups();
		const observed: ReturnType<typeof lookups>[] = [];
		disposables.add(autorun(reader => {
			if (row.title.read(reader) === 'Renamed') {
				observed.push(lookups());
			}
		}));

		catalog.setTasks([second]);

		const rebound = { byFirstAlias: undefined, bySecondAlias: row.resource.toString() };
		assert.deepStrictEqual({ warm, observed, after: lookups(), secondAlias: row.previousIdentities![0].resource.toString() }, {
			warm: { byFirstAlias: row.resource.toString(), bySecondAlias: undefined },
			observed: [rebound],
			after: rebound,
			secondAlias: secondAlias.toString(),
		});
	});

	test('a Cloud task catalog looks up a task it does not list as the task is opened, but not as it is restored', async () => {
		const older: ICloudSandboxTask = { taskId: 'older', name: 'Older', environmentId: 'env', sessionId: 'older-session' };
		const discovered: string[] = [];
		const { catalog } = createTaskCatalog([], async taskId => {
			discovered.push(taskId);
			if (taskId === older.taskId) {
				catalog.setTasks([older]);
			}
		});
		const resource = cloudSandboxTaskResource(older.taskId);

		const resolved = {
			restored: (await catalog.resolveSessionResource(resource, 'restore'))?.toString(),
			missing: (await catalog.resolveSessionResource(cloudSandboxTaskResource('missing'), 'open'))?.toString(),
			opened: (await catalog.resolveSessionResource(resource, 'open'))?.toString(),
			openedAgain: (await catalog.resolveSessionResource(resource, 'open'))?.toString(),
		};

		assert.deepStrictEqual({ resolved, discovered }, {
			resolved: { restored: undefined, missing: undefined, opened: resource.toString(), openedAgain: resource.toString() },
			discovered: ['missing', 'older'],
		});
	});

	test('a Cloud task catalog looks up a runtime session, a task alias and a miss without enumerating its tasks or runtime sessions', () => {
		const task: ICloudSandboxTask = { taskId: 'task', name: 'Task', environmentId: 'env', sessionId: 'task-session' };
		const others = [0, 1, 2].map(i => ({ taskId: `other-${i}`, name: `Other ${i}`, environmentId: 'env', sessionId: `other-session-${i}` }));
		const { runtime, catalog } = createTaskCatalog([task]);
		catalog.setTasks([task, ...others]);
		catalog.attach(task.taskId, runtime, task);
		runtime.seedProvisionalSession(createSession('external', { session: AgentSession.uri('ahp-session', 'external'), provider: 'copilot', summary: 'External' }));
		runtime.publishWithheldSession('external', { announce: true });
		const row = catalog.getAllSessions().find(session => isEqual(session.resource, cloudSandboxTaskResource(task.taskId)))!;
		const external = catalog.getAllSessions().find(session => session.resource.scheme !== CLOUD_SANDBOX_TASK_SCHEME)!;
		const alias = row.previousIdentities![0].resource;
		const externalResource = external.resource;
		let reads = 0;
		for (const session of catalog.getAllSessions()) {
			// Listing the catalog reads every task's aliases and every runtime session's resource
			const property = session.resource.scheme === CLOUD_SANDBOX_TASK_SCHEME ? 'previousIdentities' : 'resource';
			const descriptor = Object.getOwnPropertyDescriptor(session, property)!;
			Object.defineProperty(session, property, { configurable: true, get: () => { reads++; return descriptor.get ? descriptor.get.call(session) : descriptor.value; } });
		}

		const found = {
			miss: catalog.getSession(URI.parse('remote-unrelated:/missing'))?.sessionId,
			runtime: catalog.getSession(externalResource) === external,
			alias: catalog.getSession(alias) === row,
		};

		assert.deepStrictEqual({ found, reads }, { found: { miss: undefined, runtime: true, alias: true }, reads: 0 });
	});

	test('resource lookups find a Cloud task its runtime publishes silently', () => {
		const task: ICloudSandboxTask = { taskId: 'new-task', sessionId: 'new-session', environmentId: 'environment', name: 'Preparing' };
		const { runtime, catalog } = createTaskCatalog([task]);
		const resource = cloudSandboxTaskResource(task.taskId);
		catalog.attach(task.taskId, runtime, task);
		runtime.seedProvisionalSession(createSession(task.sessionId!, { session: AgentSession.uri('ahp-session', task.sessionId!), provider: 'copilot', summary: task.name }));
		catalog.setTasks([task]);
		const management = createManagementService(catalog);
		const lookUp = () => ({ task: management.getSession(resource)?.resource.toString(), runtime: runtime.getSession(resource)?.sessionId, runtimeListed: runtime.getAllSessions().map(session => session.sessionId) });
		const withheld = lookUp();

		runtime.publishWithheldSession(task.sessionId!, { announce: false });

		const published = lookUp();
		assert.deepStrictEqual({ withheld, published }, {
			withheld: { task: undefined, runtime: undefined, runtimeListed: [] },
			published: { task: resource.toString(), runtime: published.runtimeListed[0], runtimeListed: [published.runtimeListed[0]] },
		});
	});

	test('resource lookups find cached sessions as soon as a reconnect republishes them, before the host lists them', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('cached', { summary: 'Cached' }));
		const provider = createProvider(disposables, connection);
		await timeout(0);
		const resource = provider.getSessions()[0].resource;
		const management = createManagementService(provider);
		provider.unpublishCachedSessions();
		const hidden = management.getSession(resource)?.resource.toString();

		const listing = new DeferredPromise<IAgentSessionMetadata[]>();
		const reconnected = disposables.add(new MockAgentConnection());
		reconnected.listSessions = async () => listing.p;
		provider.setConnection(reconnected);
		const republished = { listed: provider.getSessions().map(session => session.resource.toString()), found: management.getSession(resource)?.resource.toString() };
		await listing.complete([]);
		await timeout(0);

		assert.deepStrictEqual({ hidden, republished }, {
			hidden: undefined,
			republished: { listed: [resource.toString()], found: resource.toString() },
		});
	}));

	test('resource lookups stop finding a pending first turn as soon as its host is unpublished', async () => {
		const provider = createProvider(disposables, connection, { openSession: true });
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
		const chat = await provider.createNewChat(session.sessionId);
		const draftAdvertised = new DeferredPromise<void>();
		disposables.add(provider.onDidChangeSessions(e => {
			if (e.added.includes(session)) {
				draftAdvertised.complete();
			}
		}));
		const request = provider.sendRequest(session.sessionId, chat.resource, { query: 'hello' });
		await draftAdvertised.p;
		const management = createManagementService(provider);
		const pending = { listed: provider.getAllSessions().map(s => s.resource.toString()), found: management.getSession(session.resource)?.resource.toString() };

		provider.unpublishCachedSessions();
		const hidden = { listed: provider.getAllSessions().map(s => s.resource.toString()), found: management.getSession(session.resource)?.resource.toString() };

		fireSessionAdded(connection, AgentSession.id(session.resource));
		await request.catch(() => undefined);

		assert.deepStrictEqual({ pending, hidden }, {
			pending: { listed: [session.resource.toString()], found: session.resource.toString() },
			hidden: { listed: [], found: undefined },
		});
	});

	test('a restored visible chat keeps its facade while runtime fields and interactivity hydrate', () => {
		const entry = createCloudSandboxTaskSession({ taskId: 'task', name: 'Summary' });
		const chat = entry.session.mainChat.get();
		const visible = disposables.add(new VisibleSessions(
			session => session.mainChat.get(),
			() => [],
			() => [],
			() => { },
			upcastPartial<IUriIdentityService>({ extUri }),
		));
		visible.setActive(entry.session);
		const pane = visible.activePane.get()!;
		const interactivity = observableValue('liveInteractivity', ChatInteractivity.Full);
		const checkpoints = upcastPartial<IChatCheckpoints>({});
		const runtimeChat = upcastPartial<IChat>({
			resource: chat.resource, interactivity,
			changes: constObservable([upcastPartial<ISessionFileChange>({})]),
			checkpoints: constObservable(checkpoints), modelSource: constObservable(ChatModelSource.Chosen),
		});
		const states: (string | number | boolean | undefined)[][] = [];
		disposables.add(autorun(reader => {
			const active = pane.chat.read(reader)!;
			states.push([active.interactivity.read(reader), active.changes.read(reader).length, active.checkpoints.read(reader) === checkpoints, active.modelSource.read(reader)]);
		}));
		entry.runtime.set(upcastPartial<ISession>({ mainChat: constObservable(runtimeChat), chats: constObservable([runtimeChat]) }), undefined);
		interactivity.set(ChatInteractivity.ReadOnly, undefined);
		assert.deepStrictEqual({
			states, stable: pane.chat.get() === chat && entry.session.mainChat.get() === chat && entry.session.chats.get()[0] === chat,
		}, {
			states: [[ChatInteractivity.DraftOnly, 0, false, undefined], [ChatInteractivity.Full, 1, true, ChatModelSource.Chosen], [ChatInteractivity.ReadOnly, 1, true, ChatModelSource.Chosen]],
			stable: true,
		});
	});

	test('stops advertising summary workspace metadata when the runtime explicitly has no workspace', () => {
		const entry = createCloudSandboxTaskSession({ taskId: 'task', name: 'Summary', repoName: 'owner/repo' });
		const hadWorkspace = entry.session.workspace.get() !== undefined;
		entry.runtime.set(upcastPartial<ISession>({
			workspace: constObservable(undefined),
			mainChat: constObservable(upcastPartial<IChat>({ workspace: constObservable(undefined) })),
		}), undefined);
		assert.deepStrictEqual({
			hadWorkspace, session: entry.session.workspace.get(), chat: entry.session.mainChat.get().workspace.get(),
		}, { hadWorkspace: true, session: undefined, chat: undefined });
	});

	test('new catalog tasks default to unread while saved read and unread states survive restoration', () => {
		const { catalog, storage } = createTaskCatalog([]);
		storage.store(`sessions.cloudSandbox.taskRead.${JSON.stringify(['account', 'read'])}`, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		storage.store(`sessions.cloudSandbox.taskRead.${JSON.stringify(['account', 'unread'])}`, false, StorageScope.PROFILE, StorageTarget.MACHINE);
		const tasks = ['new', 'read', 'unread'].map(taskId => ({ taskId, name: taskId }));
		const readStates = () => catalog.getSessions().map(session => [session.isRead.get(), session.mainChat.get().isRead.get()]);
		catalog.setTasks(tasks);
		const discovered = readStates();
		catalog.clear();
		catalog.setTasks(tasks);
		assert.deepStrictEqual({ discovered, restored: readStates(), subscriptions: [...connection.sessionSubscribeCounts] }, {
			discovered: [[false, false], [true, true], [false, false]],
			restored: [[false, false], [true, true], [false, false]],
			subscriptions: [],
		});
	});

	test('suggests repository targets from cached Cloud tasks in activity order without discovery', () => {
		const { catalog } = createTaskCatalog([], async () => assert.fail('Must not discover tasks to suggest a repository'));
		catalog.setTasks([
			{ taskId: 'older', name: 'Older', repoName: 'owner/older', updatedAt: '2026-01-01T00:00:00Z' },
			{ taskId: 'archived', name: 'Archived', repoName: 'owner/archived', isArchived: true },
			{ taskId: 'no-repo', name: 'No repository' },
			{ taskId: 'latest', name: 'Latest', repoName: 'owner/latest', updatedAt: '2026-02-01T00:00:00Z' },
			{ taskId: 'another-session', name: 'Another session', repoName: 'Owner/Latest', updatedAt: '2026-01-15T00:00:00Z' },
		]);
		const beforeAccountChange = catalog.getRecentSessionTargets().map(target => target.folderUri.path);
		catalog.clear();
		assert.deepStrictEqual({ beforeAccountChange, afterAccountChange: catalog.getRecentSessionTargets() }, {
			beforeAccountChange: ['/owner/latest/HEAD', '/owner/older/HEAD'], afterAccountChange: [],
		});
	});

	test('indexes shared-environment legacy read state once and skips it when task read state is saved', () => {
		const tasks = Array.from({ length: 1750 }, (_, index) => ({ taskId: `task-${index}`, sessionId: `session-${index}`, environmentId: 'environment', name: 'Task' }));
		const { catalog, storage } = createTaskCatalog(tasks);
		const legacyKey = `remoteAgentHost.cachedSessions.v5.${agentHostAuthority(cloudSandboxAddress('environment'))}`;
		storage.store(legacyKey, JSON.stringify(tasks.map((task, index) => ({
			session: AgentSession.uri('ahp-session', task.sessionId).toString(), provider: 'copilot',
			startTime: 0, modifiedTime: 0, status: index % 2 === 0 ? ProtocolSessionStatus.IsRead : ProtocolSessionStatus.Idle,
		}))), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const reads = sinon.spy(storage, 'getObject');
		catalog.setTasks(tasks);
		const migrated = { reads: reads.getCalls().filter(call => call.args[0] === legacyKey).length, read: catalog.getSessions().filter(session => session.isRead.get()).length };
		catalog.clear();
		for (const task of tasks) {
			storage.store(`sessions.cloudSandbox.taskRead.${JSON.stringify(['account', task.taskId])}`, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
		reads.resetHistory();
		catalog.setTasks(tasks);
		assert.deepStrictEqual({
			migrated, saved: { reads: reads.getCalls().filter(call => call.args[0] === legacyKey).length, read: catalog.getSessions().filter(session => session.isRead.get()).length },
			subscriptions: [...connection.sessionSubscribeCounts],
		}, { migrated: { reads: 1, read: 875 }, saved: { reads: 0, read: 1750 }, subscriptions: [] });
	});

	for (const isRead of [true, false]) {
		test(`preserves catalog read=${isRead} when opening a sibling acquires their shared runtime`, async () => {
			const tasks = ['first', 'second'].map(taskId => ({ taskId, sessionId: `session-${taskId}`, environmentId: 'environment', name: taskId }));
			const { catalog, runtime, storage } = createTaskCatalog(tasks);
			catalog.setTasks(tasks);
			const second = catalog.getSessions()[1];
			await catalog.setChatReadState(second.sessionId, second.mainChat.get().resource, isRead);
			runtime.seedSessions(tasks.map(task => createSession(task.sessionId, {
				provider: 'copilot', session: AgentSession.uri('ahp-session', task.sessionId),
				status: ProtocolSessionStatus.Idle | (isRead ? 0 : ProtocolSessionStatus.IsRead),
			})));
			catalog.attach(tasks[0].taskId, runtime, tasks[0]);
			assert.deepStrictEqual({
				catalogRead: second.isRead.get(), chatRead: second.mainChat.get().isRead.get(),
				runtimeRead: runtime.getCachedSession(tasks[1].sessionId)?.isRead.get(),
				savedRead: storage.getBoolean(`sessions.cloudSandbox.taskRead.${JSON.stringify(['account', tasks[1].taskId])}`, StorageScope.PROFILE),
				subscriptions: [...connection.sessionSubscribeCounts],
			}, { catalogRead: isRead, chatRead: isRead, runtimeRead: isRead, savedRead: isRead, subscriptions: [] });
		});
	}

	test('per-chat and bulk read actions work before any task runtime is acquired', async () => {
		const { catalog } = createTaskCatalog([]);
		catalog.setTasks([{ taskId: 'first', name: 'First' }, { taskId: 'second', name: 'Second' }]);
		const sessions = catalog.getSessions();
		await catalog.setSessionsReadState(sessions.map(session => session.sessionId), false);
		await catalog.setChatReadStates(sessions[1].sessionId, [sessions[1].mainChat.get().resource], true);
		assert.deepStrictEqual({
			read: sessions.map(session => [session.isRead.get(), session.mainChat.get().isRead.get()]),
			subscriptions: [...connection.sessionSubscribeCounts],
		}, { read: [[false, false], [true, true]], subscriptions: [] });
	});

	test('rebinds a host-discovered session after its task binding is learned, preserving state and model targets, and links it to the task page', async () => {
		const tasks = new Map<string, URI>();
		const first = cloudSandboxTaskResource('first-task');
		const second = cloudSandboxTaskResource('second-task');
		tasks.set('first-session', first);
		const runtime = createProvider(disposables, connection, { noConnection: true, ctor: CloudSandboxSessionsProvider }, {
			providerId: CLOUD_SANDBOX_TASK_PROVIDER_ID,
			mapSessionResource: session => tasks.get(AgentSession.id(session)),
		});
		assert.ok(runtime instanceof CloudSandboxSessionsProvider);
		runtime.seedSessions([
			createSession('first-session', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'first-session') }),
			createSession('second-session', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'second-session'), summary: 'Host title', status: ProtocolSessionStatus.InputNeeded | ProtocolSessionStatus.IsRead }),
		]);
		const previous = runtime.getCachedSession('second-session')!;
		const replacements: string[][] = [];
		disposables.add(runtime.onDidReplaceSession(event => replacements.push([event.from.resource.toString(), event.to.resource.toString()])));
		tasks.set('second-session', second);
		runtime.reconcileTaskResource('second-session');
		const rebound = runtime.getCachedSession('second-session')!;
		const scheme = 'remote-localhost__4321-copilot';
		assert.deepStrictEqual({
			resources: runtime.getSessions().map(session => session.resource.toString()),
			replacements,
			state: [rebound.title.get(), rebound.status.get(), rebound.isRead.get()],
			webUrls: [previous.webUrl?.get()?.toString(), rebound.webUrl?.get()?.toString()],
			backend: runtime.getBackendSessionResource(rebound.sessionId)?.toString(),
			modelTarget: runtime.getModelsSnapshot(rebound.sessionId).modelTarget,
			subscribed: [...connection.sessionSubscribeCounts],
		}, {
			resources: [first.toString(), second.toString()],
			replacements: [[previous.resource.toString(), second.toString()]],
			state: ['Host title', SessionStatus.NeedsInput, true],
			webUrls: [undefined, 'https://github.com/copilot/tasks/second-task'],
			backend: 'ahp-session:/second-session',
			modelTarget: scheme,
			subscribed: [],
		});
	});

	/** A real Cloud runtime and its real task catalog, whose task bindings the test learns as it goes. */
	function createCatalogRuntime() {
		class Runtime extends CloudSandboxSessionsProvider {
			createCatalog(): CloudSandboxTaskSessionsProvider {
				return this._instantiationService.createInstance(CloudSandboxTaskSessionsProvider);
			}
		}
		const bindings = new Map<string, URI>();
		const runtime = createProvider(disposables, connection, { noConnection: true, ctor: Runtime }, {
			providerId: CLOUD_SANDBOX_TASK_PROVIDER_ID,
			mapSessionResource: session => bindings.get(AgentSession.id(session)),
		});
		assert.ok(runtime instanceof Runtime);
		const catalog = disposables.add(runtime.createCatalog());
		catalog.initialize({
			accountKey: () => 'account', resolve: async () => runtime,
			rename: async () => { }, archive: async () => { }, delete: async () => { }, discover: async () => { },
		});
		const resources = (sessions: readonly ISession[]) => sessions.map(session => session.resource.toString());
		const events: { added: string[]; removed: string[]; changed: string[] }[] = [];
		disposables.add(catalog.onDidChangeAllSessions(event => events.push({ added: resources(event.added), removed: resources(event.removed), changed: resources(event.changed) })));
		const task: ICloudSandboxTask = { taskId: 'the-task', sessionId: 'task-session', environmentId: 'environment', name: 'Task' };
		const discover = () => runtime.seedSessions([createSession('task-session', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'task-session'), summary: 'Task' })]);
		const bind = () => {
			bindings.set('task-session', cloudSandboxTaskResource('the-task'));
			runtime.reconcileTaskResource('task-session');
		};
		return { runtime, catalog, task, events, resources, discover, bind };
	}

	test('a pending task\'s row that a runtime session rebinds to is reported added, and is the replacement, as the catalog lists it', async () => {
		const { runtime, catalog, task, events, resources, discover, bind } = createCatalogRuntime();
		// Attached before its task is known: the task is pending until its session shows
		catalog.attach(task.taskId, runtime, task);
		discover();
		const atReplacement: { listed: string[]; all: string[]; toIsListed: boolean }[] = [];
		disposables.add(catalog.onDidReplaceSession(({ to }) => atReplacement.push({
			listed: resources(catalog.getSessions()),
			all: resources(catalog.getAllSessions()),
			toIsListed: catalog.getAllSessions().includes(to),
		})));
		catalog.setListingScope({ folders: constObservable([]) });
		events.length = 0;
		bind();

		assert.deepStrictEqual({ atReplacement, events }, {
			atReplacement: [{ listed: ['cloud-sandbox-task:/the-task'], all: ['cloud-sandbox-task:/the-task'], toIsListed: true }],
			events: [{ added: ['cloud-sandbox-task:/the-task'], removed: ['remote-localhost__4321-copilot:/task-session'], changed: [] }],
		});
	});

	test('a cleared scoped catalog reports the sessions its scope hides as removed too', async () => {
		const { runtime, catalog, task, events, resources, discover } = createCatalogRuntime();
		// The task is still pending, so what the empty scope hides is the runtime's session
		catalog.attach(task.taskId, runtime, task);
		discover();
		catalog.setListingScope({ folders: constObservable([URI.file('/elsewhere')]) });
		events.length = 0;

		catalog.clear();

		assert.deepStrictEqual({ listed: resources(catalog.getSessions()), removed: events.map(event => event.removed) }, { listed: [], removed: [['remote-localhost__4321-copilot:/task-session']] });
	});

	test('a catalog cleared before its runtime reports a replacement reports the task\'s row as it attaches again', async () => {
		const { runtime, catalog, task, events, discover, bind } = createCatalogRuntime();
		catalog.attach(task.taskId, runtime, task);
		discover();
		// Reset as the replacement is reported, before its runtime reports the session added
		disposables.add(catalog.onDidReplaceSession(() => catalog.clear()));
		bind();
		catalog.setTasks([task]);
		events.length = 0;
		catalog.attach(task.taskId, runtime, task);

		assert.deepStrictEqual(events, [{ added: [], removed: [], changed: ['cloud-sandbox-task:/the-task'] }]);
	});

	test('a scoped catalog lists the task, not the legacy row, as a runtime session rebinds to its task binding', async () => {
		class Runtime extends CloudSandboxSessionsProvider {
			createCatalog(): CloudSandboxTaskSessionsProvider {
				return this._instantiationService.createInstance(CloudSandboxTaskSessionsProvider);
			}
		}
		const bindings = new Map<string, URI>();
		const runtime = createProvider(disposables, connection, { noConnection: true, ctor: Runtime }, {
			providerId: CLOUD_SANDBOX_TASK_PROVIDER_ID,
			mapSessionResource: session => bindings.get(AgentSession.id(session)),
		});
		assert.ok(runtime instanceof Runtime);
		const catalog = disposables.add(runtime.createCatalog());
		catalog.initialize({
			accountKey: () => 'account', resolve: async () => runtime,
			rename: async () => { }, archive: async () => { }, delete: async () => { }, discover: async () => { },
		});
		// The host discovers the session before its task binding is known: a legacy row
		runtime.seedSessions([createSession('task-session', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'task-session'), summary: 'Task' })]);
		const task: ICloudSandboxTask = { taskId: 'the-task', sessionId: 'task-session', environmentId: 'environment', name: 'Task' };
		catalog.setTasks([task]);
		catalog.attach(task.taskId, runtime, task);
		const resources = (sessions: readonly ISession[]) => sessions.map(session => session.resource.toString());
		const before = resources(catalog.getAllSessions());
		// Who learns of the replacement, such as the sessions management service, subscribed before the scope was set
		const atReplacement: { listed: string[]; all: string[] }[] = [];
		disposables.add(catalog.onDidReplaceSession(() => atReplacement.push({ listed: resources(catalog.getSessions()), all: resources(catalog.getAllSessions()) })));
		const events: { added: string[]; removed: string[]; changed: string[] }[] = [];
		disposables.add(catalog.onDidChangeAllSessions(event => events.push({ added: resources(event.added), removed: resources(event.removed), changed: resources(event.changed) })));
		catalog.setListingScope({ folders: constObservable([]) });

		bindings.set('task-session', cloudSandboxTaskResource('the-task'));
		runtime.reconcileTaskResource('task-session');

		assert.deepStrictEqual({ before, atReplacement, events, after: resources(catalog.getSessions()) }, {
			before: ['cloud-sandbox-task:/the-task', 'remote-localhost__4321-copilot:/task-session'],
			atReplacement: [{ listed: ['cloud-sandbox-task:/the-task'], all: ['cloud-sandbox-task:/the-task'] }],
			events: [{ added: [], removed: ['remote-localhost__4321-copilot:/task-session'], changed: ['cloud-sandbox-task:/the-task'] }],
			after: ['cloud-sandbox-task:/the-task'],
		});
	});

	test('the real catalog forwards exact runtime membership changes without hydrating other tasks or refreshing every row', async () => {
		class Runtime extends CloudSandboxSessionsProvider {
			createCatalog(): CloudSandboxTaskSessionsProvider {
				return this._instantiationService.createInstance(CloudSandboxTaskSessionsProvider);
			}
		}
		const task = (id: string): ICloudSandboxTask => ({ taskId: id, sessionId: `session-${id}`, environmentId: 'environment', name: id });
		const tasks = Array.from({ length: 1750 }, (_, index) => task(`task-${index}`));
		const runtime = createProvider(disposables, connection, { noConnection: true, ctor: Runtime }, {
			providerId: CLOUD_SANDBOX_TASK_PROVIDER_ID,
			mapSessionResource: session => {
				const id = AgentSession.id(session);
				return id.startsWith('session-task-') ? cloudSandboxTaskResource(id.slice('session-'.length)) : undefined;
			},
		});
		assert.ok(runtime instanceof Runtime);
		const catalog = disposables.add(runtime.createCatalog());
		catalog.initialize({
			accountKey: () => 'account', resolve: async () => runtime,
			rename: async () => { }, archive: async () => { }, delete: async () => { }, discover: async () => { },
		});
		catalog.setTasks(tasks);
		catalog.attach(tasks[0].taskId, runtime, tasks[0]);
		const events: { added: string[]; removed: string[]; changed: string[] }[] = [];
		disposables.add(catalog.onDidChangeSessions(event => events.push({
			added: event.added.map(session => session.resource.toString()),
			removed: event.removed.map(session => session.resource.toString()),
			changed: event.changed.map(session => session.resource.toString()),
		})));
		runtime.seedSessions([
			createSession('session-task-0', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'session-task-0'), summary: 'First task' }),
			createSession('session-task-1', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'session-task-1'), summary: 'Second task' }),
			createSession('live-only', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'live-only') }),
		], { updateExisting: true });
		for (const task of tasks.slice(0, 2)) {
			catalog.attach(task.taskId, runtime, task);
		}
		runtime.seedSessions([createSession('session-task-0', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'session-task-0'), summary: 'Changed', modifiedTime: Date.now() + 1 })], { updateExisting: true });
		runtime.removeDeletedSession('live-only');
		assert.deepStrictEqual({
			events,
			count: catalog.getSessions().length,
			title: catalog.getSessions()[0].title.get(),
			subscriptions: [...connection.sessionSubscribeCounts],
		}, {
			events: [
				{ added: ['remote-localhost__4321-copilot:/live-only'], removed: [], changed: ['cloud-sandbox-task:/task-0', 'cloud-sandbox-task:/task-1'] },
				{ added: [], removed: [], changed: ['cloud-sandbox-task:/task-0'] },
				{ added: [], removed: ['remote-localhost__4321-copilot:/live-only'], changed: [] },
			],
			count: 1750, title: 'Changed', subscriptions: [],
		});
	});

	for (const announce of [true, false]) {
		test(`keeps a provisioning task withheld across feed discovery and host metadata until publication (announce=${announce})`, async () => {
			class Runtime extends CloudSandboxSessionsProvider {
				createCatalog(): CloudSandboxTaskSessionsProvider {
					return this._instantiationService.createInstance(CloudSandboxTaskSessionsProvider);
				}
			}
			const task: ICloudSandboxTask = { taskId: 'new-task', sessionId: 'new-session', environmentId: 'environment', name: 'Preparing' };
			const resource = cloudSandboxTaskResource(task.taskId);
			const metadata = createSession(task.sessionId!, { session: AgentSession.uri('ahp-session', task.sessionId!), provider: 'copilot', summary: task.name });
			const runtime = createProvider(disposables, connection, { noConnection: true, ctor: Runtime }, {
				providerId: CLOUD_SANDBOX_TASK_PROVIDER_ID,
				mapSessionResource: session => isEqual(session, metadata.session) ? resource : undefined,
			});
			assert.ok(runtime instanceof Runtime);
			const catalog = disposables.add(runtime.createCatalog());
			catalog.initialize({
				accountKey: () => 'account', resolve: async () => runtime,
				rename: async () => { }, archive: async () => { }, delete: async () => { }, discover: async () => { },
			});
			catalog.attach(task.taskId, runtime, task);
			const events: { added: number; changed: number; removed: number }[] = [];
			disposables.add(catalog.onDidChangeSessions(event => events.push({ added: event.added.length, changed: event.changed.length, removed: event.removed.length })));
			runtime.seedProvisionalSession(metadata);
			catalog.setTasks([{ ...task, name: 'Feed title' }]);
			const afterFeed = catalog.getSessions().length;
			connection.addSession(metadata);
			runtime.setConnection(connection);
			await timeout(0);
			const afterHost = catalog.getSessions().length;
			runtime.publishWithheldSession(task.sessionId!, { announce });
			assert.deepStrictEqual({
				afterFeed, afterHost, events,
				resources: catalog.getSessions().map(session => session.resource.toString()),
			}, { afterFeed: 0, afterHost: 0, events: announce ? [{ added: 1, changed: 0, removed: 0 }] : [], resources: [resource.toString()] });
		});
	}

	test('keeps task-facing identity separate from the backend session used by operations', () => {
		const backend = URI.parse('ahp-session:/execution');
		const resource = URI.parse('cloud-sandbox-task:/work-item');
		const provider = createProvider(disposables, connection, { noConnection: true, ctor: CloudSandboxSessionsProvider }, {
			providerId: 'agenthost-cloud-tasks',
			mapSessionResource: session => isEqual(session, backend) ? resource : undefined,
		});

		provider.seedSessions([createSession('execution', { session: backend, provider: 'copilot' })]);
		const session = provider.getSessions()[0];
		assert.deepStrictEqual({
			resource: session.resource.toString(),
			provider: session.providerId,
			backend: provider.getBackendSessionResource(session.sessionId)?.toString(),
			lookup: provider.getSessionByResource(resource)?.sessionId,
		}, {
			resource: resource.toString(), provider: 'agenthost-cloud-tasks', backend: backend.toString(),
			lookup: session.sessionId,
		});
	});

	test('resolves an acquired task working directory through its environment resource alias', () => {
		const resolvers = new Map<string, Parameters<IAgentHostSessionWorkingDirectoryResolver['registerResolver']>[1]>();
		const resolver = upcastPartial<IAgentHostSessionWorkingDirectoryResolver>({
			registerResolver: (type, resolve) => {
				resolvers.set(type, resolve);
				return toDisposable(() => resolvers.delete(type));
			},
		});
		const resource = cloudSandboxTaskResource('task');
		connection.setAgents([{ provider: 'copilot', displayName: 'Copilot', description: '', models: [] }]);
		const metadata = createSession('session', { provider: 'copilot', session: AgentSession.uri('ahp-session', 'session'), workingDirectory: URI.file('/workspace/task') });
		connection.addSession(metadata);
		const provider = createProvider(disposables, connection, { ctor: CloudSandboxSessionsProvider, workingDirectoryResolver: resolver }, {
			providerId: CLOUD_SANDBOX_TASK_PROVIDER_ID,
			mapSessionResource: session => AgentSession.id(session) === 'session' ? resource : undefined,
		});
		provider.seedSessions([{ ...metadata, workingDirectories: [toAgentHostUri(URI.file('/workspace/task'), agentHostAuthority('localhost:4321'))] }]);
		assert.deepStrictEqual({
			directory: resolvers.get('remote-localhost__4321-copilot')?.(URI.parse('remote-localhost__4321-copilot:/session'))?.toString(),
			expected: provider.getSessionByResource(resource)?.workspace.get()?.folders[0]?.workingDirectory.toString(),
		}, {
			directory: toAgentHostUri(URI.file('/workspace/task'), agentHostAuthority('localhost:4321')).toString(),
			expected: toAgentHostUri(URI.file('/workspace/task'), agentHostAuthority('localhost:4321')).toString(),
		});
	});

	test('clones a repository through the selected host and returns its ready directory', async () => {
		const root = disposables.add(new RootStateSubscription('test', () => { }));
		const repository = URI.parse('https://github.com/microsoft/vscode');
		const project = { id: 'opaque-project-id', path: '/srv/projects/custom-checkout', git: true, status: 'cloning', remoteUrl: repository.toString() };
		const update = (projects: readonly object[], sequence: number) => root.handleSnapshot({
			agents: [],
			_meta: { 'copilot.projectManagement': { available: true } },
			config: { schema: { type: 'object', properties: {} }, values: { copilot: { projects } } },
		}, sequence);
		update([], 0);
		const protocol = sinon.createStubInstance(AgentHostProtocolClient);
		protocol.traceRepositoryPreparation.callsFake((_phase, operation) => operation());
		protocol.sendHostExtensionRequest.callsFake(async () => {
			update([project], 1);
			return { project };
		});
		Object.defineProperties(protocol, {
			rootState: { value: root },
			onDidClose: { value: Event.None },
			resourceUris: { value: createAgentHostResourceUriMapper(agentHostAuthority('localhost:4321')) },
		});
		const provider = createProvider(disposables, connection, {
			noConnection: true,
			ctor: class extends RemoteAgentHostSessionsProvider {
				protected override get connection(): IAgentConnection { return protocol as IAgentConnection; }
			},
		});
		let resolved = false;
		const cloning = provider.cloneRepository(repository, CancellationToken.None).then(workspace => {
			resolved = true;
			return workspace;
		});
		await timeout(0);
		assert.strictEqual(resolved, false);
		update([{ ...project, status: 'ready' }], 2);
		const workspace = await cloning;
		const reused = await provider.cloneRepository(repository, CancellationToken.None);
		assert.deepStrictEqual({
			requests: protocol.sendHostExtensionRequest.args,
			root: workspace.folders[0].root.toString(),
			reused: reused.folders[0].root.toString(),
			claimed: provider.resolveWorkspace(workspace.folders[0].root)?.uri.toString(),
		}, {
			requests: [['extensions/cloneProject', { url: repository.toString(), depth: 1 }]],
			root: toAgentHostUri(URI.file(project.path), agentHostAuthority('localhost:4321')).toString(),
			reused: workspace.folders[0].root.toString(),
			claimed: workspace.uri.toString(),
		});
	});

	test('generic Connect waits for actual readiness and rejects a failed connection', async () => {
		const pending = new DeferredPromise<IRemoteAgentHostConnectionInfo>();
		const calls: string[] = [];
		const remote = new class extends NullRemoteAgentHostService {
			override reconnect(address: string): void { calls.push(address); }
			override waitForConnection(): Promise<IRemoteAgentHostConnectionInfo> { return pending.p; }
		}();
		const provider = createProvider(disposables, connection, { noConnection: true, remoteAgentHostService: remote });
		let resolved = false;
		const connecting = provider.connect().then(() => { resolved = true; });
		const rejected = assert.rejects(connecting, /SSH sign-in rejected/);
		await timeout(0);
		const premature = resolved;
		await pending.error(new Error('SSH sign-in rejected'));
		await rejected;
		assert.deepStrictEqual({ premature, resolved, calls }, { premature: false, resolved: false, calls: ['localhost:4321'] });
	});

	test('rejects cloning on disconnected or unsupported hosts', async () => {
		const repository = URI.parse('https://github.com/microsoft/vscode');
		const disconnected = createProvider(disposables, connection, { noConnection: true });
		await assert.rejects(disconnected.cloneRepository(repository, CancellationToken.None), /Connect to Test Host before cloning/);
		const unsupported = createProvider(disposables, connection);
		await assert.rejects(unsupported.cloneRepository(repository, CancellationToken.None), /Repository cloning is not supported/);
	});

	for (const host of [
		{ address: 'localhost:4321', preferenceKey: 'ssh:build' },
		{ address: 'tunnel:laptop', preferenceKey: undefined },
		{ address: 'wsl:Ubuntu', preferenceKey: undefined },
		{ address: 'ws://localhost:9000', preferenceKey: undefined },
	]) {
		test(`picker hidden preference preserves sessions and combines with availability (${host.preferenceKey ?? host.address})`, () => {
			const storageService = disposables.add(new InMemoryStorageService());
			const preference = disposables.add(new RemoteAgentHostPickerVisibility(storageService));
			const key = getRemoteAgentHostPickerKey(host.preferenceKey ?? host.address);
			preference.setHidden(key, true);
			const available = observableValue('available', true);
			const provider = createProvider(disposables, connection, { ...host, storageService }, { isVisibleInEnvironmentPicker: available });
			provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
			provider.seedSessions([createSession('retained-session')]);
			const beforeSessions = provider.getSessions();
			const snapshot = () => ({ available: provider.isAvailableInEnvironmentPicker?.get(), visible: provider.isVisibleInEnvironmentPicker?.get(), entries: getSessionCreationEnvironments([provider]).length });
			const hidden = snapshot();
			provider.showInEnvironmentPicker();
			const shown = snapshot();
			available.set(false, undefined);
			const offline = snapshot();
			preference.setHidden(key, true);
			available.set(true, undefined);
			const hiddenAgain = snapshot();
			provider.showInEnvironmentPicker();
			assert.deepStrictEqual({
				hidden, shown, offline, hiddenAgain, final: snapshot(),
				sessionsUnchanged: provider.getSessions().length === beforeSessions.length && provider.getSessions()[0] === beforeSessions[0],
				connectionStatus: provider.connectionStatus.get().kind,
			}, {
				hidden: { available: true, visible: false, entries: 0 }, shown: { available: true, visible: true, entries: 1 },
				offline: { available: false, visible: false, entries: 0 }, hiddenAgain: { available: true, visible: false, entries: 0 },
				final: { available: true, visible: true, entries: 1 }, sessionsUnchanged: true, connectionStatus: 'connected',
			});
		});
	}

	for (const host of [
		{ address: 'localhost:4321', preferenceKey: 'ssh:build' },
		{ address: 'tunnel:laptop' },
		{ address: 'wsl:Ubuntu' },
		{ address: 'ws://localhost:9000' },
		{ address: 'cloudsandbox:desktop', pickerVisibilityKey: getRemoteAgentHostPickerKey('cloudsandbox:desktop', 'account-one') },
	]) {
		test(`management setting gates hidden preferences live without overriding availability (${host.address})`, async () => {
			const storageService = disposables.add(new InMemoryStorageService());
			const configurationService = new TestConfigurationService();
			disposables.add(configurationService.onDidChangeConfigurationEmitter);
			const preference = disposables.add(new RemoteAgentHostPickerVisibility(storageService));
			const key = host.pickerVisibilityKey ?? getRemoteAgentHostPickerKey(host.preferenceKey ?? host.address);
			preference.setHidden(key, true);
			const available = observableValue('available', true);
			const provider = createProvider(disposables, connection, { ...host, storageService, configurationService }, {
				pickerVisibilityKey: host.pickerVisibilityKey, isVisibleInEnvironmentPicker: available,
			});
			const observed: boolean[] = [];
			disposables.add(autorun(reader => observed.push(provider.isVisibleInEnvironmentPicker!.read(reader))));
			const snapshot = () => ({ visible: provider.isVisibleInEnvironmentPicker!.get(), entries: getSessionCreationEnvironments([provider]).length, hidden: preference.isHidden(key) });
			const setEnabled = async (enabled: boolean) => {
				await configurationService.setUserConfiguration(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, enabled);
				configurationService.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER, affectedKeys: new Set([ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]),
					change: { keys: [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING], overrides: [] },
					affectsConfiguration: key => key === ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING,
				});
			};
			const defaultOn = snapshot();
			await setEnabled(true);
			const enabled = snapshot();
			await setEnabled(false);
			provider.showInEnvironmentPicker();
			const disabled = snapshot();
			available.set(false, undefined);
			const offline = snapshot();
			available.set(true, undefined);
			await setEnabled(true);
			const restored = snapshot();
			provider.showInEnvironmentPicker();
			assert.deepStrictEqual({ defaultOn, enabled, disabled, offline, restored, shown: snapshot(), observed }, {
				defaultOn: { visible: false, entries: 0, hidden: true },
				enabled: { visible: false, entries: 0, hidden: true },
				disabled: { visible: true, entries: 1, hidden: true },
				offline: { visible: false, entries: 0, hidden: true },
				restored: { visible: false, entries: 0, hidden: true },
				shown: { visible: true, entries: 1, hidden: false },
				observed: [false, true, false, true, false, true],
			});
		});
	}

	test('explicit reveal clears only this account preference without overriding offline availability', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const preference = disposables.add(new RemoteAgentHostPickerVisibility(storageService));
		const address = 'cloudsandbox:desktop';
		const key = getRemoteAgentHostPickerKey(address, 'account-one');
		const otherKey = getRemoteAgentHostPickerKey(address, 'account-two');
		preference.setHidden(key, true);
		preference.setHidden(otherKey, true);
		const available = observableValue('available', false);
		const provider = createProvider(disposables, connection, { address, storageService }, {
			pickerVisibilityKey: key, isVisibleInEnvironmentPicker: available,
		});
		provider.showInEnvironmentPicker();
		assert.deepStrictEqual({
			hidden: preference.isHidden(key), otherAccountHidden: preference.isHidden(otherKey),
			available: provider.isAvailableInEnvironmentPicker?.get(), visible: provider.isVisibleInEnvironmentPicker?.get(),
		}, { hidden: false, otherAccountHidden: true, available: false, visible: false });
	});

	test('a hidden ordinary remote remains available when no availability signal is configured', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const preference = disposables.add(new RemoteAgentHostPickerVisibility(storageService));
		const address = 'wsl:Ubuntu';
		preference.setHidden(getRemoteAgentHostPickerKey(address), true);
		const provider = createProvider(disposables, connection, { address, storageService });
		assert.deepStrictEqual({
			available: provider.isAvailableInEnvironmentPicker?.get(), visible: provider.isVisibleInEnvironmentPicker?.get(),
		}, { available: true, visible: false });
	});

	test('account-scoped picker preferences do not hide another account environment', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const preference = disposables.add(new RemoteAgentHostPickerVisibility(storageService));
		const address = 'cloudsandbox:desktop';
		const key = getRemoteAgentHostPickerKey(address, 'account-one');
		preference.setHidden(key, true);
		const provider = createProvider(disposables, connection, { address, storageService }, {
			pickerVisibilityKey: getRemoteAgentHostPickerKey(address, 'account-two'),
		});
		assert.strictEqual(provider.isVisibleInEnvironmentPicker?.get(), true);
	});

	for (const isWebPlatform of [false, true]) {
		test(`cloud New Session targets the repository and logical provider (web: ${isWebPlatform})`, () => {
			const provider = createProvider(disposables, connection, { ctor: CloudSandboxSessionsProvider, noConnection: true, isWebPlatform });
			assert.ok(provider instanceof CloudSandboxSessionsProvider);
			provider.seedSessions([createSession('cloud-session', {
				project: { uri: URI.parse('https://github.com/owner/repo'), displayName: 'owner/repo' },
				workingDirectory: URI.file('/workspaces/repo'),
			})]);
			const session = provider.getSessions()[0];
			const target = provider.getNewSessionTarget(session.resource);
			assert.deepStrictEqual({
				providerId: target?.providerId, folderUri: target?.folderUri.toString(),
				unknownSession: provider.getNewSessionTarget(URI.parse('remote-provider:/missing')),
			}, {
				providerId: isWebPlatform ? CLOUD_SANDBOX_CREATION_PROVIDER_ID : COPILOT_PROVIDER_ID,
				folderUri: 'github-remote-file://github/owner/repo/HEAD', unknownSession: undefined,
			});
		});
	}

	test('cloud New Session uses repository metadata after the host supplies a filesystem workspace', () => {
		const provider = createProvider(disposables, connection, { ctor: CloudSandboxSessionsProvider, noConnection: true, isWebPlatform: false });
		assert.ok(provider instanceof CloudSandboxSessionsProvider);
		provider.seedSessions([createSession('cloud-session', {
			project: { uri: URI.file('/workspaces/repo'), displayName: 'repo' },
			workingDirectory: URI.file('/workspaces/repo'),
			_meta: {
				'copilot.githubReferences': [{
					referenceType: 'pr', repository: 'owner/repo', number: 1, title: 'Changes',
					url: 'https://github.com/owner/repo/pull/1', relations: ['headBranch'],
				}],
			},
		})]);
		const target = provider.getNewSessionTarget(provider.getSessions()[0].resource);
		assert.deepStrictEqual({ providerId: target?.providerId, folderUri: target?.folderUri.toString() }, {
			providerId: COPILOT_PROVIDER_ID, folderUri: 'github-remote-file://github/owner/repo/HEAD',
		});
	});

	test('cloud New Session does not mistake a remote filesystem path for a repository', () => {
		const provider = createProvider(disposables, connection, { ctor: CloudSandboxSessionsProvider, noConnection: true });
		assert.ok(provider instanceof CloudSandboxSessionsProvider);
		provider.seedSessions([createSession('cloud-session', { workingDirectory: URI.file('/workspaces/repo') })]);
		assert.strictEqual(provider.getNewSessionTarget(provider.getSessions()[0].resource), undefined);
	});

	for (const status of [ProtocolSessionStatus.Idle, ProtocolSessionStatus.InProgress, ProtocolSessionStatus.InputNeeded]) {
		test(`forwards the advertised identity so the host decides whether all worktree owners are idle (${status})`, async () => {
			connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: { [AgentHostWorktreeDiskUsageCapabilityMetaKey]: true } }, undefined);
			const sessions: (string | undefined)[] = [];
			connection.measureWorktreeDiskUsage = async (_root, _token, session) => {
				sessions.push(session?.toString());
				return 1234;
			};
			const provider = createProvider(disposables, connection);
			const backendUri = URI.parse('other-host:/opaque/session');
			provider.seedSessions([createSession('cached-size', {
				session: backendUri,
				project: { uri: URI.file('/repo'), displayName: 'repo' },
				workingDirectory: URI.file('/repo.worktrees/cached-size'),
				status,
			})]);
			await provider.getSessionWorktreeDiskUsage(provider.getSessions()[0].sessionId);
			assert.deepStrictEqual(sessions, [backendUri.toString()]);
		});
	}

	for (const availability of ['available', 'disconnected', 'unsupported', 'missing-method']) {
		test(`distinguishes removed storage from unavailable worktree measurement (${availability})`, async () => {
			let measurements = 0;
			if (availability !== 'unsupported') {
				connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: { [AgentHostWorktreeDiskUsageCapabilityMetaKey]: true } }, undefined);
			}
			if (availability !== 'missing-method') {
				connection.measureWorktreeDiskUsage = async () => { measurements++; return undefined; };
			}
			const provider = createProvider(disposables, connection, { noConnection: availability === 'disconnected' });
			provider.seedSessions([createSession('removed-worktree', {
				session: URI.parse('other-host:/opaque/session'),
				project: { uri: URI.file('/repo'), displayName: 'repo' },
				workingDirectory: URI.file('/repo.worktrees/removed-worktree'),
			})]);
			assert.deepStrictEqual({
				size: await provider.getSessionWorktreeDiskUsage(provider.getSessions()[0].sessionId),
				measurements,
			}, { size: availability === 'available' ? 0 : undefined, measurements: availability === 'available' ? 1 : 0 });
		});
	}

	for (const sandbox of [false, true]) {
		test(sandbox ? 'does not measure cloud sandbox worktrees' : 'continues measuring ordinary remote worktrees', async () => {
			connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: { [AgentHostWorktreeDiskUsageCapabilityMetaKey]: true } }, undefined);
			let resourceRequests = 0;
			const aggregateRequests: URI[] = [];
			connection.measureWorktreeDiskUsage = async root => {
				aggregateRequests.push(root);
				return 0;
			};
			connection.resourceResolve = async params => {
				resourceRequests++;
				return { uri: params.uri, type: ResourceType.Directory };
			};
			connection.resourceList = async () => {
				resourceRequests++;
				return { entries: [] };
			};
			connection.addSession(createSession('worktree-session', {
				project: { uri: URI.file('/repo'), displayName: 'repo' },
				workingDirectory: URI.file('/repo.worktrees/worktree-session'),
			}));
			const provider = createProvider(disposables, connection, {
				ctor: sandbox ? CloudSandboxSessionsProvider : RemoteAgentHostSessionsProvider,
			});
			provider.seedSessions([createSession('worktree-session', {
				project: { uri: URI.file('/repo'), displayName: 'repo' },
				workingDirectory: URI.file('/repo.worktrees/worktree-session'),
			})]);
			const session = provider.getSessions()[0];

			const sizeBytes = await provider.getSessionWorktreeDiskUsage(session.sessionId);
			const exists = await provider.sessionWorktreeExists(session.sessionId);

			assert.deepStrictEqual({
				hasWorktree: session.workspace.get()?.folders.some(folder => !!folder.gitRepository?.workTreeUri),
				sizeBytes,
				exists,
				aggregateRequests: aggregateRequests.map(root => root.toString()),
				resourceRequests,
			}, {
				hasWorktree: true,
				sizeBytes: sandbox ? undefined : 0,
				exists: sandbox ? undefined : true,
				aggregateRequests: sandbox ? [] : [URI.file('/repo.worktrees/worktree-session').toString()],
				resourceRequests: sandbox ? 0 : 1,
			});
		});
	}

	suite('Automation session origin', () => {
		const backend = URI.parse('ahp-session://tenant/opaque-automation');
		const plainBackend = URI.parse('ahp-session://tenant/opaque-plain');
		const origin = { kind: SessionOriginKind.Automation, automation: 'automation://tenant/a%2Fb?rev=1', run: 'automation-run://tenant/r%2F1' } as const;
		const marks = (provider: RemoteAgentHostSessionsProvider) => Object.fromEntries(provider.getSessions().map(session => [session.title.get(), session.isAutomation?.get()]));

		function addSessions(): void {
			connection.addSession({ ...createSession('opaque-automation', { session: backend, summary: 'Automation run' }), origin });
			connection.addSession(createSession('opaque-plain', { session: plainBackend, summary: 'Plain' }));
		}

		test('derives isAutomation from opaque host session origin and preserves it in partial updates', async () => {
			addSessions();
			const provider = createProvider(disposables, connection);
			await timeout(0);
			const initial = marks(provider);
			connection.fireNotification({
				type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: plainBackend.toString(),
				changes: { origin },
			});
			connection.fireNotification({
				type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: backend.toString(),
				changes: { title: 'Renamed run' },
			});
			assert.deepStrictEqual([initial, marks(provider)], [
				{ 'Automation run': true, 'Plain': false },
				{ 'Renamed run': true, 'Plain': true },
			]);
		});

		test('restores automation provenance from a fresh offline provider cache', async () => {
			addSessions();
			const storageService = disposables.add(new InMemoryStorageService());
			const provider = createProvider(disposables, connection, { storageService });
			await timeout(0);
			await storageService.flush();
			provider.dispose();
			const restored = createProvider(disposables, connection, { storageService, noConnection: true });
			assert.deepStrictEqual(marks(restored), { 'Automation run': true, 'Plain': false });
		});
	});

	for (const result of ['exists', 'absent', 'permission', 'unavailable', 'unsupported', 'disconnected'] as const) {
		test(`checks worktree existence through its owning host without a measurement extension (${result})`, async () => {
			const requests: { uri: string; followSymlinks: boolean | undefined }[] = [];
			connection.resourceResolve = async params => {
				requests.push({ uri: params.uri, followSymlinks: params.followSymlinks });
				if (result !== 'exists') {
					throw new ProtocolError(result === 'absent' ? AhpErrorCodes.NotFound : result === 'permission' ? AhpErrorCodes.PermissionDenied : result === 'unavailable' ? JsonRpcErrorCodes.InternalError : JsonRpcErrorCodes.MethodNotFound, result);
				}
				return { uri: params.uri, type: ResourceType.Directory };
			};
			const provider = createProvider(disposables, connection, { noConnection: result === 'disconnected' });
			provider.seedSessions([createSession('existence', {
				session: URI.parse('other-host:/opaque/session'),
				project: { uri: URI.file('/repo'), displayName: 'repo' },
				workingDirectory: URI.file('/repo.worktrees/existence'),
			})]);
			const check = provider.sessionWorktreeExists(provider.getSessions()[0].sessionId);
			if (result === 'permission' || result === 'unavailable' || result === 'unsupported') {
				await assert.rejects(check, { code: result === 'permission' ? AhpErrorCodes.PermissionDenied : result === 'unavailable' ? JsonRpcErrorCodes.InternalError : JsonRpcErrorCodes.MethodNotFound });
			} else {
				assert.strictEqual(await check, result === 'disconnected' ? undefined : result === 'exists');
			}
			assert.deepStrictEqual(requests, result === 'disconnected' ? [] : [{ uri: 'file:///repo.worktrees/existence', followSymlinks: false }]);
		});
	}

	for (const lastExists of [false, true]) {
		test(`requires all worktree roots to be absent without listing contents (last root exists: ${lastExists})`, async () => {
			const requests: string[] = [];
			connection.resourceResolve = async params => {
				requests.push(params.uri);
				if (!lastExists || !params.uri.endsWith('/second')) {
					throw new ProtocolError(AhpErrorCodes.NotFound, 'Missing');
				}
				return { uri: params.uri, type: ResourceType.Directory };
			};
			const provider = createProvider(disposables, connection);
			provider.seedSessions([{
				...createSession('multiple', { session: URI.parse('other-host:/opaque/multiple'), project: { uri: URI.file('/repo'), displayName: 'repo' } }),
				workingDirectories: [URI.file('/repo.worktrees/first'), URI.file('/repo.worktrees/second'), URI.file('/repo.worktrees/first')],
			}]);
			assert.deepStrictEqual({
				exists: await provider.sessionWorktreeExists(provider.getSessions()[0].sessionId),
				requests,
			}, { exists: lastExists, requests: ['file:///repo.worktrees/first', 'file:///repo.worktrees/second'] });
		});
	}

	test('retries worktree cleanup through the owning connection without changing archive state', async () => {
		const calls: { session: string; retry: boolean }[] = [];
		connection.sessionWorktreeCleanup = async (session, retry) => {
			calls.push({ session: session.toString(), retry });
			return { state: retry ? 'pending' : 'failed', message: retry ? undefined : 'git failed' };
		};
		connection.addSession(createSession('cleanup', {
			project: { uri: URI.file('/repo'), displayName: 'repo' },
			workingDirectory: URI.file('/repo.worktrees/cleanup'),
		}));
		const provider = createProvider(disposables, connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		const before = session.isArchived.get();
		const status = await provider.sessionWorktreeCleanup(session.sessionId, false);
		await provider.sessionWorktreeCleanup(session.sessionId, true);
		assert.deepStrictEqual({ status, calls, unchanged: before === session.isArchived.get() }, {
			status: { state: 'failed', message: 'git failed' },
			calls: [
				{ session: AgentSession.uri('copilotcli', 'cleanup').toString(), retry: false },
				{ session: AgentSession.uri('copilotcli', 'cleanup').toString(), retry: true },
			],
			unchanged: true,
		});
	});

	test('remote cleanup capabilities and existence follow the owning connection across reconnects', async () => {
		connection.handshakeState.set({
			...connection.handshakeState.get(), _meta: {
				'vscode.worktreeCleanup': true, 'vscode.prepareSessionWorktreeCleanup': true, 'vscode.managedWorktrees': true,
			}
		}, undefined);
		const calls: string[] = [];
		connection.prepareSessionWorktreeCleanup = async () => { };
		connection.sessionWorktreeCleanup = async () => ({ state: 'pending' });
		connection.listManagedWorktrees = async () => [];
		connection.cleanupManagedWorktree = async (repository, worktree) => { calls.push(`${repository.toString()} ${worktree.toString()}`); };
		connection.resourceResolve = async () => { throw new ProtocolError(AhpErrorCodes.NotFound, 'Removed'); };
		const provider = createProvider(disposables, connection);
		const worktree = {
			repository: connection.resourceUris.fromAgentHost(URI.file('/repo')).toString(),
			worktree: connection.resourceUris.fromAgentHost(URI.file('/repo.worktrees/task')).toString(),
			branch: 'agents/task', cleanupStatus: { state: 'unknown' as const },
		};
		const supported = [provider.supportsWorktreeCleanup, provider.supportsManagedWorktreeCleanup];
		provider.clearConnection();
		const disconnected = [provider.supportsWorktreeCleanup, provider.supportsManagedWorktreeCleanup, await provider.managedWorktreeExists(worktree)];
		await assert.rejects(provider.cleanupManagedWorktree(worktree), /Connect to this worktree's host/);
		provider.setConnection(connection);
		await provider.cleanupManagedWorktree(worktree);
		const reconnected = [provider.supportsWorktreeCleanup, provider.supportsManagedWorktreeCleanup, await provider.managedWorktreeExists(worktree)];
		connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: undefined }, undefined);
		assert.deepStrictEqual({ supported, disconnected, reconnected, unsupported: [provider.supportsWorktreeCleanup, provider.supportsManagedWorktreeCleanup], calls }, {
			supported: [true, true], disconnected: [false, false, undefined], reconnected: [true, true, false], unsupported: [false, false],
			calls: ['file:///repo file:///repo.worktrees/task'],
		});
	});

	test('cleanup capabilities follow live availability without replacing the connection', () => {
		const liveConnection = disposables.add(new class extends MockAgentConnection {
			override readonly connectionAvailable = observableValue(this, true);
		}());
		liveConnection.handshakeState.set({
			...liveConnection.handshakeState.get(), _meta: {
				'vscode.worktreeCleanup': true, 'vscode.prepareSessionWorktreeCleanup': true, 'vscode.managedWorktrees': true,
			}
		}, undefined);
		liveConnection.prepareSessionWorktreeCleanup = async () => { };
		liveConnection.sessionWorktreeCleanup = async () => ({ state: 'pending' });
		liveConnection.listManagedWorktrees = async () => [];
		liveConnection.cleanupManagedWorktree = async () => { };
		const provider = createProvider(disposables, liveConnection);
		const capabilities = () => [provider.supportsWorktreeCleanup, provider.supportsManagedWorktreeCleanup];
		const states = [capabilities()];
		liveConnection.connectionAvailable.set(false, undefined);
		states.push(capabilities());
		liveConnection.connectionAvailable.set(true, undefined);
		states.push(capabilities());
		assert.deepStrictEqual(states, [[true, true], [false, false], [true, true]]);
	});

	suite('Copilot head-branch PR metadata', () => {
		const backend = URI.parse('ahp-session://tenant/opaque-session');
		const chat = URI.parse('conversation://tenant/root');
		const reference = { referenceType: 'pr', repository: 'owner/repo', number: 42, title: 'Host PR', state: 'draft', url: 'https://github.com/owner/repo/pull/42', relations: ['headBranch'] };
		const meta = (entry = reference) => JSON.parse(JSON.stringify({ 'copilot.githubReferences': [entry] }));

		function addSession(): void {
			connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: undefined }, undefined);
			connection.addSession({
				...createSession('opaque-session', { session: backend, summary: 'Host session', workingDirectory: URI.file('/repo'), _meta: meta() }),
				chats: [{ chat, kind: 'default' }],
			});
		}

		function snapshot(session: ISession): object | undefined {
			const info = (session as AgentHostSessionAdapter).gitHubInfo.get();
			return info && {
				owner: info.owner, repo: info.repo, number: info.pullRequest?.number,
				title: info.pullRequest?.title, state: info.pullRequest?.state,
				icon: info.pullRequest?.icon?.id, url: info.pullRequest?.uri.toString(),
				artifacts: session.artifacts?.get(),
			};
		}

		test('shows an opaque host session PR from discovery and follows summary updates', async () => {
			addSession();
			const provider = createProvider(disposables, connection);
			await timeout(0);
			const session = provider.getSessions()[0];
			const initial = snapshot(session);
			connection.fireNotification({
				type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: backend.toString(),
				changes: { _meta: meta({ ...reference, state: 'merged', title: 'Merged PR' }) },
			});
			assert.deepStrictEqual([initial, snapshot(session)], [{
				owner: 'owner', repo: 'repo', number: 42, title: 'Host PR', state: undefined,
				icon: 'git-pull-request-draft', url: reference.url, artifacts: [],
			}, {
				owner: 'owner', repo: 'repo', number: 42, title: 'Merged PR', state: 'merged',
				icon: 'git-pull-request-done', url: reference.url, artifacts: [],
			}]);
		});

		test('reads live session metadata and clears a removed head-branch reference', async () => {
			addSession();
			const provider = createProvider(disposables, connection);
			await timeout(0);
			const session = provider.getSessions()[0];
			provider.getSessionConfig(session.sessionId, session.mainChat.get().resource);
			const state = upcastPartial<SessionState>({
				provider: 'copilotcli', title: 'Host session', status: ProtocolSessionStatus.Idle,
				lifecycle: SessionLifecycle.Ready, activeClients: [], workingDirectories: ['file:///repo'],
				defaultChat: chat.toString(),
				chats: [{ resource: chat.toString(), title: '', status: ProtocolSessionStatus.Idle, modifiedAt: new Date(0).toISOString() }],
				_meta: meta({ ...reference, number: 43, url: 'https://github.com/owner/repo/pull/43', state: 'closed' }),
			});
			connection.setChannelState(backend, state);
			const updated = snapshot(session);
			connection.setChannelState(backend, { ...state, _meta: {} });
			assert.deepStrictEqual([updated, snapshot(session)], [{
				owner: 'owner', repo: 'repo', number: 43, title: 'Host PR', state: 'closed',
				icon: 'git-pull-request-closed', url: 'https://github.com/owner/repo/pull/43', artifacts: [],
			}, undefined]);
		});

		test('restores the host PR from cache with a fresh offline provider', async () => {
			addSession();
			const storageService = disposables.add(new InMemoryStorageService());
			const provider = createProvider(disposables, connection, { storageService });
			await timeout(0);
			const initial = snapshot(provider.getSessions()[0]);
			await storageService.flush();
			provider.dispose();
			const restored = createProvider(disposables, connection, { storageService, noConnection: true });
			assert.deepStrictEqual(snapshot(restored.getSessions()[0]), initial);
		});

		test('does not treat an attached PR as the head-branch PR', async () => {
			addSession();
			const provider = createProvider(disposables, connection);
			await timeout(0);
			connection.fireNotification({
				type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: backend.toString(),
				changes: { _meta: meta({ ...reference, relations: ['attached'] }) },
			});
			assert.strictEqual(snapshot(provider.getSessions()[0]), undefined);
		});

		test('keeps host drafts accessible as drafts without claiming session ownership', async () => {
			addSession();
			const provider = createProvider(disposables, connection);
			await timeout(0);
			const session = provider.getSessions()[0] as AgentHostSessionAdapter;
			const info = session.gitHubInfo.get();
			const presentation = disposables.add(new SessionPullRequestPresentationModel(constObservable(getGitHubPullRequestRefs(info)), new class extends mock<IGitHubService>() {
				override readonly enterpriseHost = undefined;
				override createPullRequestModelReference = () => new ImmortalReference(new class extends mock<GitHubPullRequestModel>() {
					override readonly pullRequest = constObservable(undefined);
				}());
			}()));
			const entries = buildSessionPullRequestSections(presentation.pullRequests.get(), undefined,
				upcastPartial<ICommandService>({}), upcastPartial<IClipboardService>({}),
				upcastPartial<IOpenerService>({}), undefined).flatMap(section => section.entries);
			assert.deepStrictEqual({
				owned: getSessionOwnedGitHubPullRequestRefs(info),
				pills: entries.map(entry => ({ state: entry.pullRequestState, description: entry.ariaDescription })),
			}, {
				owned: [],
				pills: [{ state: 'draft', description: `draft. ${reference.url}` }],
			});
		});
	});

	for (const protocolVersion of ['0.8.0', '0.9.0', '0.10.0', '1.0.0']) {
		test(`marks the default chat read with protocol ${protocolVersion}`, async () => {
			connection.handshakeState.set({ ...connection.handshakeState.get(), protocolVersion }, undefined);
			const backend = URI.parse('ahp-session://tenant/read-state');
			const chat = URI.parse('conversation://tenant/main-read');
			connection.addSession({
				...createSession('read-state', { status: ProtocolSessionStatus.Idle }),
				session: backend,
				provider: 'copilotcli',
				chats: [{ chat, kind: 'default', isRead: false }],
			});
			const provider = createProvider(disposables, connection);
			await timeout(0);
			const session = provider.getSessions()[0];
			provider.getSessionConfig(session.sessionId, session.mainChat.get().resource);
			connection.setChannelState(backend, upcastPartial<SessionState>({
				provider: 'copilotcli',
				title: 'Read state',
				status: ProtocolSessionStatus.Idle,
				lifecycle: SessionLifecycle.Ready,
				activeClients: [],
				defaultChat: chat.toString(),
				chats: [{ resource: chat.toString(), title: 'Default', status: ProtocolSessionStatus.Idle, modifiedAt: new Date(0).toISOString() }],
			}));
			const before = session.mainChat.get().isRead.get();
			const accepted = await provider.setChatReadState(session.sessionId, session.mainChat.get().resource, true);
			assert.deepStrictEqual({
				before, accepted, read: session.mainChat.get().isRead.get(),
				actions: connection.dispatchedActions.map(action => ({ channel: action.channel, type: action.action.type })),
			}, {
				before: false, accepted: true, read: true,
				actions: [{
					channel: protocolVersion === '0.8.0' ? backend.toString() : chat.toString(),
					type: protocolVersion === '0.8.0' ? ActionType.SessionIsReadChanged : ActionType.ChatIsReadChanged
				}],
			});
		});
	}

	test('detaches only the workspace configurations on its own host, in that host\'s URI space', async () => {
		const other = new class extends MockAgentConnection {
			override readonly resourceUris = createAgentHostResourceUriMapper(agentHostAuthority('build:22'));
		}();
		disposables.add(toDisposable(() => other.dispose()));
		const calls: { host: string; files: string[] }[] = [];
		for (const [host, candidate] of [['localhost:4321', connection], ['build:22', other]] as const) {
			candidate.detachSessionsFromWorkspace = async files => {
				calls.push({ host, files: files.map(String) });
				return [];
			};
		}
		const first = createProvider(disposables, connection, { address: 'localhost:4321' });
		const second = createProvider(disposables, other, { address: 'build:22' });
		// The same path on this machine and on both hosts
		const projectFile = URI.file('/work/project.code-workspace');
		const files = [projectFile, toAgentHostUri(projectFile, agentHostAuthority('localhost:4321')), toAgentHostUri(projectFile, agentHostAuthority('build:22'))];
		await first.detachSessionsFromWorkspace(files);
		await second.detachSessionsFromWorkspace(files);
		await second.detachSessionsFromWorkspace([projectFile]);
		assert.deepStrictEqual(calls, [
			{ host: 'localhost:4321', files: [projectFile.toString()] },
			{ host: 'build:22', files: [projectFile.toString()] },
		]);
	});

	// ---- Provider identity -------

	test('derives id and label from config, and session types from rootState agents', () => {
		const provider = createProvider(disposables, connection, { address: '10.0.0.1:8080', connectionName: 'My Host', isWebPlatform: false });

		assert.strictEqual(provider.id, 'agenthost-10.0.0.1__8080');
		assert.strictEqual(provider.label, 'My Host');
		assert.strictEqual(provider.sessionTypes.length, 1);
		assert.strictEqual(provider.sessionTypes[0].id, CopilotCLISessionType.id);
		assert.strictEqual(provider.sessionTypes[0].label, 'Copilot');
	});

	test('offers canvases for Copilot CLI sessions only while the browser proxy is enabled and the host can proxy', async () => {
		const tcpConnection = disposables.add(new class extends MockAgentConnection {
			override async openTcpConnection(): Promise<IAgentHostTcpConnection> { throw new Error('unused'); }
		}());
		tcpConnection.handshakeState.set({ ...tcpConnection.handshakeState.get(), tcpConnections: {} }, undefined);
		tcpConnection.setAgents([
			{ provider: 'copilotcli', displayName: 'Copilot CLI', description: '', models: [] } as AgentInfo,
			{ provider: 'copilot', displayName: 'Copilot', description: '', models: [] } as AgentInfo,
		]);
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const provider = createProvider(disposables, tcpConnection, { configurationService, isWebPlatform: false });
		fireSessionAdded(tcpConnection, 'canvas-session');
		fireSessionAdded(tcpConnection, 'other-agent-session', { provider: 'copilot' });
		const [session, otherAgentSession] = ['canvas-session', 'other-agent-session'].map(id => provider.getSessions().find(s => s.resource.path.endsWith(id))!);
		// Observed so configuration changes are tracked, as by the canvas service.
		disposables.add(autorun(reader => {
			session.capabilities.read(reader);
			otherAgentSession.capabilities.read(reader);
		}));
		const supports = () => session.capabilities.get().supportsCanvases;
		const set = async (key: string, value: boolean) => {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER, affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				affectsConfiguration: affected => affected === key,
			});
		};

		const proxyDisabled = supports();
		await set(BrowserRemoteProxyEnabledSettingId, true);
		const enabled = supports();
		const otherAgent = otherAgentSession.capabilities.get().supportsCanvases;
		// The host reconnects as a version that cannot proxy browsers.
		tcpConnection.handshakeState.set({ ...tcpConnection.handshakeState.get(), tcpConnections: undefined }, undefined);
		const unsupportedHost = supports();
		tcpConnection.handshakeState.set({ ...tcpConnection.handshakeState.get(), tcpConnections: {} }, undefined);
		// Support is unknown while disconnected; canvases are kept so reconnecting keeps their pages.
		provider.clearConnection();

		assert.deepStrictEqual({ proxyDisabled, enabled, otherAgent, unsupportedHost, disconnected: supports() }, {
			proxyDisabled: false, enabled: true, otherAgent: false, unsupportedHost: false, disconnected: true,
		});
	});

	test('setLabel refreshes provider and workspace labels and notifies picker consumers', () => {
		const provider = createProvider(disposables, connection, { noConnection: true, isWebPlatform: false });
		provider.seedSessions([createSession('renamed-host', {
			project: { uri: URI.parse('https://github.com/owner/repo'), displayName: 'owner/repo' },
		})]);
		const session = provider.getSessions()[0];
		const labels: string[] = [];
		disposables.add(provider.onDidChangeSessionTypes(() => labels.push(provider.label)));

		provider.setLabel('Renamed Host');
		provider.setLabel('Renamed Host');
		const renamed = {
			label: provider.label,
			description: provider.browseActions[0].description,
			workspace: session.workspace.get()?.label,
		};
		provider.setLabel('');

		assert.deepStrictEqual({
			renamed,
			fallback: provider.label,
			fallbackDescription: provider.browseActions[0].description,
			fallbackWorkspace: session.workspace.get()?.label,
			labels,
			sameSession: provider.getSessions()[0] === session,
		}, {
			renamed: { label: 'Renamed Host', description: 'Renamed Host', workspace: 'owner/repo [Renamed Host]' },
			fallback: 'localhost:4321',
			fallbackDescription: 'localhost:4321',
			fallbackWorkspace: 'owner/repo [localhost:4321]',
			labels: ['Renamed Host', 'localhost:4321'],
			sameSession: true,
		});
	});

	test('setLabel updates the workspaces of every session together', () => {
		const provider = createProvider(disposables, connection, { noConnection: true, isWebPlatform: false });
		provider.seedSessions(['api', 'web', 'docs'].map(name => createSession(name, {
			project: { uri: URI.parse(`https://github.com/owner/${name}`), displayName: `owner/${name}` },
		})));
		const sessions = provider.getSessions();
		let runs = 0;
		disposables.add(autorun(reader => {
			sessions.forEach(session => session.workspace.read(reader));
			runs++;
		}));

		provider.setLabel('Renamed Host');

		// Observers of all sessions, such as the sessions list, run once for the rename, not once per session
		assert.deepStrictEqual({ runs, labels: sessions.map(session => session.workspace.get()?.label).sort() }, {
			runs: 2,
			labels: ['owner/api [Renamed Host]', 'owner/docs [Renamed Host]', 'owner/web [Renamed Host]'],
		});
	});

	for (const noConnection of [false, true]) {
		test(`client-local names update ${noConnection ? 'offline' : 'connected'} provider labels without replacing sessions`, () => {
			const address = 'tunnel:my-host';
			const names = new Map([[address, 'My Host']]);
			const displayNameChanged = disposables.add(new Emitter<string>());
			const remoteAgentHostService = new class extends mock<IRemoteAgentHostService>() {
				override readonly onDidChangeDisplayName = displayNameChanged.event;
				override getDisplayNameOverride(address: string): string | undefined { return names.get(address); }
			}();
			const provider = createProvider(disposables, connection, { address, remoteAgentHostService, noConnection, isWebPlatform: false, defaultDirectory: '/home/test' });
			provider.seedSessions([createSession('local-host-name', {
				project: { uri: URI.parse('https://github.com/owner/repo'), displayName: 'owner/repo' },
			})]);
			const session = provider.getSessions()[0];
			const initialLabel = provider.label;
			const initialId = provider.id;
			const labels: string[] = [];
			disposables.add(provider.onDidChangeSessionTypes(() => labels.push(provider.label)));

			names.set(address, 'Renamed Host');
			displayNameChanged.fire('tunnel:another-host');
			const unrelatedChangeLabel = provider.label;
			displayNameChanged.fire(address);
			provider.setLabel('New Discovered Name');
			const renamed = {
				label: provider.label,
				description: provider.browseActions[0].description,
				workspace: session.workspace.get()?.label,
			};
			names.delete(address);
			displayNameChanged.fire(address);

			assert.deepStrictEqual({
				initialLabel,
				unrelatedChangeLabel,
				renamed,
				reset: {
					label: provider.label,
					defaultLabel: provider.defaultLabel,
					description: provider.browseActions[0].description,
					workspace: session.workspace.get()?.label,
				},
				labels,
				sameSession: provider.getSessions()[0] === session,
				sameIdentity: provider.id === initialId && provider.remoteAddress === address,
			}, {
				initialLabel: 'My Host',
				unrelatedChangeLabel: 'My Host',
				renamed: { label: 'Renamed Host', description: 'Renamed Host', workspace: 'owner/repo [Renamed Host]' },
				reset: { label: 'New Discovered Name', defaultLabel: 'New Discovered Name', description: 'New Discovered Name', workspace: 'owner/repo [New Discovered Name]' },
				labels: ['Renamed Host', 'New Discovered Name'],
				sameSession: true,
				sameIdentity: true,
			});
		});
	}

	test('creates workspace-less quick chats on the remote provider', () => {
		const provider = createProvider(disposables, connection, { address: '10.0.0.1:8080', connectionName: 'My Host' });
		const session = provider.createQuickChat(provider.sessionTypes[0].id);

		assert.deepStrictEqual({
			supportsQuickChats: provider.supportsQuickChats,
			providerId: session.providerId,
			workspace: session.workspace.get(),
			isQuickChat: session.isQuickChat?.get(),
		}, {
			supportsQuickChats: true,
			providerId: provider.id,
			workspace: undefined,
			isQuickChat: true,
		});
	});

	test('registers provider-owned session resolution policy', () => {
		const policies: Array<{ authority: string; policy: IAgentHostSessionResolutionPolicy }> = [];
		createProvider(disposables, connection, {
			address: 'sandbox.example',
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			defaultChangesetKind: ChangesetKind.Session,
			sessionResolutionPolicies: policies,
		});

		assert.deepStrictEqual(policies, [{
			authority: agentHostAuthority('sandbox.example'),
			policy: {
				connectionAddress: 'sandbox.example',
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				defaultChangesetKind: ChangesetKind.Session,
			},
		}]);
	});

	test('restores and streams advertised chat changes across connection and session switches', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const metadata = createSession('changes', {
			provider: 'ahp-session',
			workingDirectory: toAgentHostUri(URI.file('/repo'), agentHostAuthority('localhost:4321')),
		});
		const backendChat = URI.parse('ahp-chat:/primary');
		const sessionChangesUri = URI.parse('ahp-changeset:/all-edits');
		const turnChangesUri = (id: string) => URI.parse(`ahp-changeset:/turn-edits/${id}`);
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const provider = createProvider(disposables, connection, {
			noConnection: true,
			activeSession,
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			defaultChangesetKind: ChangesetKind.Session,
		});
		provider.seedSessions([metadata]);
		const session = provider.getSessions()[0];
		const chat = session.mainChat.get();
		const active = upcastPartial<ITestSessionWithChat>({ ...session, activeChat: session.mainChat });
		activeSession.set(active, undefined);

		const describeFiles = (changes: readonly ISessionFileChange[]) => changes.map(change => ({
			path: isIChatSessionFileChange2(change) ? change.uri.path : change.modifiedUri.path,
			added: change.insertions,
			removed: change.deletions,
		}));
		const readChanges = () => {
			const changesets = chat.changesets.get();
			return {
				selected: changesets?.find(changeset => changeset.isDefault.get())?.id,
				files: describeFiles(chat.changes.get()),
				turnFiles: describeFiles(changesets?.find(changeset => changeset.id === ChangesetKind.Turn)?.changes.get() ?? []),
			};
		};
		disposables.add(autorun(reader => {
			chat.changes.read(reader);
			chat.changesets.read(reader)?.find(changeset => changeset.id === ChangesetKind.Turn)?.changes.read(reader);
		}));
		const beforeConnection = readChanges();
		const file = (name: string, added: number): ChangesetFile => ({
			id: name,
			edit: {
				after: { uri: `file:///repo/${name}`, content: { uri: `file:///repo/${name}` } },
				diff: { added, removed: 0 },
			},
		});
		const previousFile = file('previous.ts', 2);
		const editedFile = file('hello-world.html', 36);
		const liveFile = file('live.ts', 3);
		const chatState: ChatState = {
			...createChatState({ resource: backendChat.toString(), title: 'Chat', status: ProtocolSessionStatus.Idle, modifiedAt: new Date(0).toISOString() }),
			turns: [{ id: 't1', state: TurnState.Complete, message: { text: 'Edit', origin: { kind: MessageKind.User } }, responseParts: [], usage: undefined }],
		};
		const sessionState: SessionState = {
			provider: 'copilot',
			title: 'Session',
			status: ProtocolSessionStatus.Idle,
			lifecycle: SessionLifecycle.Ready,
			workingDirectories: ['file:///repo'],
			activeClients: [],
			chats: [chatState],
			defaultChat: backendChat.toString(),
			changesets: [
				{ label: 'Session Changes', changeKind: ChangesetKind.Session, uriTemplate: sessionChangesUri.toString() },
				{ label: 'Branch Changes', changeKind: ChangesetKind.Branch, uriTemplate: 'ahp-changeset:/branch' },
				{ label: 'Turn Changes', changeKind: ChangesetKind.Turn, uriTemplate: 'ahp-changeset:/turn-edits/{turnId}' },
			],
		};
		connection.addSession(metadata);
		connection.setChannelState(metadata.session, sessionState);
		connection.setChannelState(backendChat, chatState);
		connection.setChannelState(sessionChangesUri, { status: ChangesetStatus.Ready, files: [previousFile, editedFile] });
		connection.setChannelState(turnChangesUri('t1'), { status: ChangesetStatus.Ready, files: [editedFile] });
		provider.setConnection(connection);
		await timeout(0);
		const restored = readChanges();

		const liveChat: ChatState = {
			...chatState,
			activeTurn: {
				id: 't2',
				startedAt: new Date(0).toISOString(),
				message: { text: 'Another edit', origin: { kind: MessageKind.User } },
				usage: undefined,
				responseParts: [{
					kind: ResponsePartKind.ToolCall,
					toolCall: {
						toolCallId: 'edit',
						toolName: 'edit_file',
						displayName: 'Edit File',
						invocationMessage: 'Editing',
						pastTenseMessage: 'Edited',
						status: ToolCallStatus.Completed,
						confirmed: ToolCallConfirmationReason.NotNeeded,
						success: true,
						content: [{ type: ToolResultContentType.FileEdit, ...liveFile.edit }],
					},
				}],
			},
		};
		connection.setChannelState(backendChat, liveChat);
		const streaming = readChanges();
		const completedChat: ChatState = {
			...chatState,
			turns: [...chatState.turns, { ...liveChat.activeTurn!, state: TurnState.Complete }],
		};
		connection.setChannelState(backendChat, completedChat);
		connection.setChannelState(sessionChangesUri, { status: ChangesetStatus.Ready, files: [previousFile, editedFile, liveFile] });
		connection.setChannelState(turnChangesUri('t2'), { status: ChangesetStatus.Ready, files: [liveFile] });
		const completed = readChanges();
		activeSession.set(undefined, undefined);
		activeSession.set(active, undefined);
		const reopened = readChanges();

		provider.clearConnection();
		const released = [backendChat, sessionChangesUri, turnChangesUri('t2')].every(resource =>
			connection.sessionSubscribeCounts.get(resource.toString()) === connection.sessionUnsubscribeCounts.get(resource.toString()));
		const replacement = new MockAgentConnection();
		disposables.add(toDisposable(() => replacement.dispose()));
		replacement.addSession(metadata);
		replacement.setChannelState(metadata.session, sessionState);
		replacement.setChannelState(backendChat, completedChat);
		replacement.setChannelState(sessionChangesUri, { status: ChangesetStatus.Ready, files: [editedFile, liveFile] });
		replacement.setChannelState(turnChangesUri('t2'), { status: ChangesetStatus.Ready, files: [liveFile] });
		provider.setConnection(replacement);
		await timeout(0);
		connection.setChannelState(sessionChangesUri, { status: ChangesetStatus.Ready, files: [] });

		const previous = { path: '/repo/previous.ts', added: 2, removed: 0 };
		const edited = { path: '/repo/hello-world.html', added: 36, removed: 0 };
		const live = { path: '/repo/live.ts', added: 3, removed: 0 };
		const expectedCompleted = { selected: 'session', files: [previous, edited, live], turnFiles: [live] };
		assert.deepStrictEqual({
			beforeConnection, restored, streaming, completed, reopened, released,
			reconnected: readChanges(),
			inventedChatSubscriptions: connection.sessionSubscribeCounts.get(buildDefaultChatUri(metadata.session)) ?? 0,
		}, {
			beforeConnection: { selected: undefined, files: [], turnFiles: [] },
			restored: { selected: 'session', files: [previous, edited], turnFiles: [edited] },
			streaming: expectedCompleted,
			completed: expectedCompleted,
			reopened: expectedCompleted,
			released: true,
			reconnected: { selected: 'session', files: [edited, live], turnFiles: [live] },
			inventedChatSubscriptions: 0,
		});
	}));

	test('session types update when the host advertises additional agents', () => {
		const provider = createProvider(disposables, connection, { address: '10.0.0.1:8080', connectionName: 'My Host', isWebPlatform: false });
		assert.deepStrictEqual(provider.sessionTypes.map(t => t.id), [
			CopilotCLISessionType.id,
		]);

		let changes = 0;
		disposables.add(provider.onDidChangeSessionTypes!(() => changes++));

		connection.setAgents([
			{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] } as AgentInfo,
			{ provider: 'openai', displayName: 'OpenAI', description: '', models: [] } as AgentInfo,
		]);

		assert.strictEqual(changes, 1);
		assert.deepStrictEqual(provider.sessionTypes.map(t => ({ id: t.id, label: t.label })), [
			{ id: CopilotCLISessionType.id, label: 'Copilot' },
			{ id: 'openai', label: 'OpenAI' },
		]);
	});

	test('session-type labels omit host suffix on web', () => {
		const provider = createProvider(disposables, connection, { address: '10.0.0.1:8080', connectionName: 'My Host', isWebPlatform: true });

		connection.setAgents([
			{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] } as AgentInfo,
			{ provider: 'openai', displayName: 'OpenAI', description: '', models: [] } as AgentInfo,
		]);

		assert.deepStrictEqual(provider.sessionTypes.map(t => ({ id: t.id, label: t.label })), [
			{ id: CopilotCLISessionType.id, label: 'Copilot' },
			{ id: 'openai', label: 'OpenAI' },
		]);
	});

	test('falls back to address-based label when no name given', () => {
		const provider = createProvider(disposables, connection, { connectionName: undefined, address: 'myhost:9999' });

		assert.strictEqual(provider.label, 'myhost:9999');
	});

	test('derives session remote connection status from the backing provider', () => {
		const provider = createProvider(disposables, connection);
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		fireSessionAdded(connection, 'connection-status');
		const session = provider.getSessions()[0];
		const statuses = [session.remoteConnectionStatus?.get()];

		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
		statuses.push(session.remoteConnectionStatus?.get());
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
		statuses.push(session.remoteConnectionStatus?.get());
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning));
		statuses.push(session.remoteConnectionStatus?.get());
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.incompatible('Protocol version mismatch', ['1']));
		statuses.push(session.remoteConnectionStatus?.get());

		assert.deepStrictEqual({
			hasRemoteHost: session.remoteConnectionStatus !== undefined,
			statuses,
		}, {
			hasRemoteHost: true,
			statuses: [
				{ kind: 'connected' },
				{ kind: 'reconnecting' },
				{ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown },
				{ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning },
				{ kind: 'incompatible' },
			],
		});
	});

	test('relay passive metadata keeps chats read-only and updates when the handshake changes', () => {
		const provider = createProvider(disposables, connection);
		provider.seedSessions([createSession('passive-session')]);
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		const chat = provider.getSessions()[0].mainChat.get();
		assert.strictEqual(chat.interactivity.get(), ChatInteractivity.Full);
		connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: { 'copilot.passive': true } }, undefined);
		assert.strictEqual(chat.interactivity.get(), ChatInteractivity.ReadOnly);
		connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: { 'copilot.passive': false } }, undefined);
		assert.strictEqual(chat.interactivity.get(), ChatInteractivity.Full);
	});

	test('inventory-owned hosts reject removal without losing summaries and disconnect restores them under the same account only', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		connection.addSession(createSession('retained', { summary: 'Retained native session' }));
		let disconnects = 0;
		const inventoryConfig: Partial<IRemoteAgentHostSessionsProviderConfig> = {
			sessionCacheKey: 'test.missionControl.account-one',
			retainSessionsOnDisconnect: true,
			readOnlyWhenDisconnected: true,
			disconnectOnDemand: async () => { disconnects++; },
			canRemove: false,
		};
		const provider = createProvider(disposables, connection, { storageService }, inventoryConfig);
		await timeout(0);
		await assert.rejects(provider.remove(), /cannot be removed locally/);
		const afterRejectedRemoval = { sessions: provider.getSessions().length, disconnects, canRemove: provider.canRemove };
		await provider.disconnect();
		provider.clearConnection();
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
		const disconnected = provider.getSessions().map(session => ({
			title: session.title.get(), resource: session.resource.toString(), interactivity: session.mainChat.get().interactivity.get(),
		}));
		await storageService.flush();
		const restored = createProvider(disposables, connection, { storageService, noConnection: true }, inventoryConfig);
		const otherAccount = createProvider(disposables, connection, { storageService, noConnection: true }, { ...inventoryConfig, sessionCacheKey: 'test.missionControl.account-two' });
		assert.deepStrictEqual({
			afterRejectedRemoval, disconnects, disconnected,
			restored: restored.getSessions().map(session => session.resource.toString()),
			otherAccount: otherAccount.getSessions().length,
			advertisedAgents: restored.sessionTypes,
		}, {
			afterRejectedRemoval: { sessions: 1, disconnects: 0, canRemove: false }, disconnects: 1, disconnected: [{
				title: 'Retained native session', resource: disconnected[0].resource, interactivity: ChatInteractivity.ReadOnly,
			}],
			restored: [disconnected[0].resource], otherAccount: 0, advertisedAgents: [],
		});
	}));

	test('keeps initial connections read-only but permits self-healing reconnects', () => {
		const provider = createProvider(disposables, connection, { readOnlyWhenDisconnected: true });
		provider.seedSessions([createSession('sandbox-session')]);
		const chat = provider.getSessions()[0].mainChat.get();
		const statuses = [
			RemoteAgentHostConnectionStatus.disconnected,
			RemoteAgentHostConnectionStatus.connecting,
			RemoteAgentHostConnectionStatus.connected,
			RemoteAgentHostConnectionStatus.reconnecting,
			RemoteAgentHostConnectionStatus.disconnected,
			RemoteAgentHostConnectionStatus.connecting,
			RemoteAgentHostConnectionStatus.disconnected,
			RemoteAgentHostConnectionStatus.incompatible('Protocol version mismatch', ['1']),
			RemoteAgentHostConnectionStatus.connected,
		];
		const interactivity = statuses.map(status => {
			provider.setConnectionStatus(status);
			return { status: status.kind, interactivity: chat.interactivity.get() };
		});

		assert.deepStrictEqual(interactivity, [
			{ status: 'disconnected', interactivity: ChatInteractivity.ReadOnly },
			{ status: 'connecting', interactivity: ChatInteractivity.ReadOnly },
			{ status: 'connected', interactivity: ChatInteractivity.Full },
			{ status: 'reconnecting', interactivity: ChatInteractivity.Full },
			{ status: 'disconnected', interactivity: ChatInteractivity.ReadOnly },
			{ status: 'connecting', interactivity: ChatInteractivity.ReadOnly },
			{ status: 'disconnected', interactivity: ChatInteractivity.ReadOnly },
			{ status: 'incompatible', interactivity: ChatInteractivity.ReadOnly },
			{ status: 'connected', interactivity: ChatInteractivity.Full },
		]);
	});

	test('does not present an active chat as busy while its remote host is unavailable', () => {
		const provider = createProvider(disposables, connection);
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		provider.seedSessions([createSession('active-session', { status: ProtocolSessionStatus.InProgress })]);
		const session = provider.getSessions()[0];
		const chat = session.mainChat.get();
		const statuses = [chat.status.get()];

		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning));
		statuses.push(chat.status.get());
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		statuses.push(chat.status.get());

		assert.deepStrictEqual(statuses, [SessionStatus.InProgress, SessionStatus.Error, SessionStatus.InProgress]);
	});

	test('marks disconnected sessions done and restores them across reloads until the host lists them again', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const options = { storageService, noConnection: true, connectOnDemand: async () => assert.fail('unexpected connect') };
		const provider = createProvider(disposables, connection, options);
		const first = createSession('one', { session: URI.parse('ahp-session:/one'), provider: 'codex', status: ProtocolSessionStatus.Idle });
		const second = createSession('two', { status: ProtocolSessionStatus.Idle });
		provider.seedSessions([first, second]);
		const ids = provider.getSessions().map(session => session.sessionId);
		await provider.archiveSessions(ids);
		await storageService.flush();
		provider.dispose();

		const restored = createProvider(disposables, connection, options);
		const archived = () => restored.getSessions().filter(session => session.isArchived.get()).map(session => session.sessionId).sort();
		const afterReload = archived();
		await restored.unarchiveSession(ids[0]);
		const afterRestore = archived();
		connection.addSession(first);
		connection.addSession(second);
		restored.setConnection(connection);
		await timeout(0);
		assert.deepStrictEqual({ afterReload, afterRestore, afterReconnect: archived(), dispatched: connection.dispatchedActions }, {
			afterReload: [...ids].sort(), afterRestore: [ids[1]], afterReconnect: [], dispatched: [],
		});
	});

	test('updates the cached archive flag without dispatching to an unavailable transport', async () => {
		const unavailable = disposables.add(new class extends MockAgentConnection {
			override readonly connectionAvailable = constObservable(false);
		}());
		unavailable.addSession(createSession('offline'));
		const provider = createProvider(disposables, unavailable);
		await timeout(0);
		const session = provider.getSessions()[0];
		await provider.archiveSession(session.sessionId);
		assert.deepStrictEqual({ archived: session.isArchived.get(), dispatched: unavailable.dispatchedActions }, { archived: true, dispatched: [] });
	});

	test('resolves a cached session without connecting during restore and prepares it on demand', async () => {
		let connectCalls = 0;
		const connectionHolder: { provider?: RemoteAgentHostSessionsProvider } = {};
		connection.addSession(createSession('cached-session'));
		const provider = createProvider(disposables, connection, {
			noConnection: true,
			connectOnDemand: async () => {
				connectCalls++;
				if (!connectionHolder.provider) {
					throw new Error('Provider was not initialized');
				}
				connectionHolder.provider.setConnection(connection);
			},
		});
		connectionHolder.provider = provider;
		provider.seedSessions([createSession('cached-session')]);
		const sessionResource = provider.getSessions()[0].resource;

		const unrelated = await provider.resolveSessionResource(URI.parse('other:///session'), 'open');
		const resolved = await provider.resolveSessionResource(sessionResource, 'restore');
		const connectCallsAfterResolve = connectCalls;
		await provider.prepareSessionForOpen(provider.getSessions()[0], 'restore');
		const resolvedWhileConnected = await provider.resolveSessionResource(sessionResource, 'open');
		await provider.prepareSessionForOpen(provider.getSessions()[0], 'open');

		assert.deepStrictEqual({
			unrelated,
			resolved: resolved?.toString(),
			resolvedWhileConnected: resolvedWhileConnected?.toString(),
			connectCallsAfterResolve,
			connectCalls,
		}, {
			unrelated: undefined,
			resolved: sessionResource.toString(),
			resolvedWhileConnected: sessionResource.toString(),
			connectCallsAfterResolve: 0,
			connectCalls: 1,
		});
	});

	test('restoring does not connect a host the user disconnected, while opening does', async () => {
		let connectCalls = 0;
		let userDisconnected = true;
		const provider = createProvider(disposables, connection, {
			noConnection: true,
			connectOnDemand: async () => { connectCalls++; },
		}, { isUserDisconnected: () => userDisconnected });
		provider.seedSessions([createSession('cached-session')]);
		const session = provider.getSessions()[0];

		const steps: string[] = [];
		for (const { reason, disconnected } of [
			{ reason: 'restore', disconnected: true },
			{ reason: 'open', disconnected: true },
			{ reason: 'restore', disconnected: false },
		] as const) {
			userDisconnected = disconnected;
			const before = connectCalls;
			await provider.prepareSessionForOpen(session, reason);
			steps.push(`${reason}${disconnected ? ' after disconnect' : ''}: ${connectCalls > before ? 'connects' : 'stays disconnected'}`);
		}

		assert.deepStrictEqual(steps, [
			'restore after disconnect: stays disconnected',
			'open after disconnect: connects',
			'restore: connects',
		]);
	});

	test('neither restoring nor opening starts a Dev Container stopped after inactivity', async () => {
		let connectCalls = 0;
		const idleStopped = observableValue('idleStopped', true);
		const provider = createProvider(disposables, connection, {
			noConnection: true,
			connectOnDemand: async () => { connectCalls++; },
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => true,
				remove: async () => true,
				idleStopped,
			},
		});
		provider.seedSessions([createSession('cached-session')]);
		const session = provider.getSessions()[0];

		const steps: string[] = [];
		for (const { reason, stopped } of [
			{ reason: 'restore', stopped: true },
			{ reason: 'open', stopped: true },
			{ reason: 'open', stopped: false },
		] as const) {
			idleStopped.set(stopped, undefined);
			const before = connectCalls;
			await provider.prepareSessionForOpen(session, reason);
			steps.push(`${reason}${stopped ? ' after idle stop' : ''}: ${connectCalls > before ? 'connects' : 'stays stopped'}`);
		}

		assert.deepStrictEqual(steps, [
			'restore after idle stop: stays stopped',
			'open after idle stop: stays stopped',
			'open: connects',
		]);
	});

	test('starts a Dev Container stopped after inactivity once per stop when input is typed in one of its sessions', async () => {
		const idleStopped = observableValue('idleStopped', true);
		const typedElsewhere = disposables.add(new Emitter<void>());
		const typedInSession = disposables.add(new Emitter<void>());
		const inputChangedInSession = disposables.add(new Emitter<IModelContentChangedEvent>());
		const focusedWidget = disposables.add(new Emitter<IChatWidget | undefined>());
		let connectCalls = 0;
		const provider = createProvider(disposables, connection, {
			noConnection: true,
			chatWidgetService: {
				lastFocusedWidget: createTypingChatWidget(typedElsewhere.event, URI.parse('other:///session')),
				onDidChangeFocusedWidget: focusedWidget.event,
			},
			devContainerLifecycle: {
				// The container stays stopped, so the next send retries.
				connect: async () => { connectCalls++; throw new Error('Container did not start'); },
				stop: async () => true,
				remove: async () => true,
				idleStopped,
			},
		});
		provider.seedSessions([createSession('cached-session')]);

		typedElsewhere.fire();
		await timeout(0);
		const afterTypingElsewhere = connectCalls;
		focusedWidget.fire(createTypingChatWidget(typedInSession.event, provider.getSessions()[0].mainChat.get().resource, inputChangedInSession.event));
		// Restoring the draft changes the input without the user typing.
		inputChangedInSession.fire(upcastPartial<IModelContentChangedEvent>({}));
		await timeout(0);
		const afterRestoringInput = connectCalls;
		typedInSession.fire();
		typedInSession.fire();
		await timeout(0);
		const afterTypingInSession = connectCalls;
		idleStopped.set(false, undefined);
		idleStopped.set(true, undefined);
		typedInSession.fire();
		await timeout(0);

		assert.deepStrictEqual({ afterTypingElsewhere, afterRestoringInput, afterTypingInSession, afterNextStop: connectCalls }, {
			afterTypingElsewhere: 0,
			afterRestoringInput: 0,
			afterTypingInSession: 1,
			afterNextStop: 2,
		});
	});

	test('declines to adopt a session until its cache is listed over the current connection, and then prompts the retry', async () => {
		connection.addSession(createSession('handed-off'));
		const provider = createProvider(disposables, connection, { noConnection: true });
		// A cache restored from storage, which can lack the session's peer chats.
		provider.seedSessions([createSession('handed-off')]);
		const to = provider.getSessions()[0];
		const from = new class extends mock<ISession>() {
			override readonly mainChat = constObservable<IChat>({ ...to.mainChat.get(), resource: URI.parse('relay:/main') });
		}();
		const replacements: string[] = [];
		disposables.add(provider.onDidReplaceSession(event => replacements.push(...[...event.chats ?? []].map(([chat, ownChat]) => `${chat.toString()} -> ${ownChat.toString()}`))));
		const attempts: string[] = [];
		const attempt = (when: string) => attempts.push(`${when}: ${provider.adoptSession(from, AgentSession.uri('copilotcli', 'handed-off'))}`);
		attempt('offline');
		provider.setConnection(connection);
		attempt('listing');
		// Like the handoff, retry on changes of sessions until adopted.
		disposables.add(provider.onDidChangeSessions(() => {
			if (!attempts.at(-1)?.endsWith('true')) {
				attempt('listed');
			}
		}));
		await timeout(0);

		assert.deepStrictEqual({ attempts, replacements }, {
			attempts: ['offline: false', 'listing: false', 'listed: true'],
			replacements: [`relay:/main -> ${to.mainChat.get().resource.toString()}`],
		});
	});

	test('reports opening an un-adopted row of its own list once the host adopts it, correlated by the exact backend session', async () => {
		const events: Record<string, unknown>[] = [];
		const telemetryService = new class extends NullTelemetryServiceShape {
			override publicLog2(name?: string, data?: unknown): void {
				if (name === 'agentHost.legacyCopilotCliMigrationOpen') {
					events.push(data as Record<string, unknown>);
				}
			}
		};
		// The host hashes the session URI it uses, which need not be `copilotcli:/<id>`.
		const backends = [AgentSession.uri('copilotcli', 'remote-adoptable'), URI.parse('ahp-session://tenant/opaque-adoptable')];
		connection.addSession(createSession('remote-adoptable', { _meta: withSessionEhcliAdoptable(undefined) }));
		connection.addSession(createSession('opaque-adoptable', { session: backends[1], _meta: withSessionEhcliAdoptable(undefined) }));
		const provider = createProvider(disposables, connection, { telemetryService });
		await timeout(0);
		const resources = provider.getSessions().map(session => session.resource);

		const resolved = await Promise.all(resources.map(resource => provider.resolveSessionResource(resource, 'open')));
		const beforeAdoption = events.length;
		for (const backend of backends) {
			connection.fireNotification({
				channel: 'ahp-root://',
				type: NotificationType.SessionSummaryChanged,
				session: backend.toString(),
				changes: { _meta: undefined },
			});
		}

		assert.deepStrictEqual({
			resolved: resolved.map(resource => resource?.toString()),
			beforeAdoption,
			reported: events.map(event => ({ id: event.migrationSessionId, source: event.source, entry: event.entry, surfaced: event.surfaced })),
		}, {
			resolved: resources.map(resource => resource.toString()),
			beforeAdoption: 0,
			reported: backends.map(backend => ({ id: getTelemetryMigrationSessionId(backend), source: 'open', entry: 'agentHostRow', surfaced: true })),
		});
	});

	test('remoteLocationPreferenceKey defaults to the live address when no stable preference key is given (e.g. tunnels/WSL)', () => {
		const provider = createProvider(disposables, connection, { address: 'tunnel:abc123' });
		assert.strictEqual(provider.remoteLocationPreferenceKey, 'tunnel:abc123');
	});

	test('remoteLocationPreferenceKey is distinct from the live forwarded address for a real SSH host', () => {
		const provider = createProvider(disposables, connection, { address: 'localhost:4321', preferenceKey: 'ssh:my-host-alias' });
		assert.strictEqual(provider.remoteAddress, 'localhost:4321');
		assert.strictEqual(provider.remoteLocationPreferenceKey, 'ssh:my-host-alias');
	});

	test('session type icons use per-agent codicons', () => {
		connection.setAgents([
			{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] } as AgentInfo,
			{ provider: 'copilot', displayName: 'GitHub Copilot', description: '', models: [] } as AgentInfo,
			{ provider: 'claude', displayName: 'Claude', description: '', models: [] } as AgentInfo,
			{ provider: 'openai', displayName: 'OpenAI', description: '', models: [] } as AgentInfo,
			{ provider: 'unknown-agent', displayName: 'Unknown', description: '', models: [] } as AgentInfo,
		]);
		const provider = createProvider(disposables, connection, { address: '10.0.0.1:8080', connectionName: 'My Host' });
		assert.deepStrictEqual(
			provider.sessionTypes.map(t => ({ id: t.id, label: t.label, icon: t.icon.id })),
			[
				{ id: CopilotCLISessionType.id, label: 'Copilot', icon: 'copilot' },
				{ id: 'copilot', label: 'GitHub Copilot', icon: 'copilot' },
				{ id: 'claude', label: 'Claude', icon: 'claude' },
				{ id: 'openai', label: 'OpenAI', icon: 'openai' },
				{ id: 'unknown-agent', label: 'Unknown', icon: 'remote' },
			],
		);
	});

	// ---- Workspace resolution -------

	test('resolveWorkspace builds workspace from URI', () => {
		const provider = createProvider(disposables, connection, { isWebPlatform: true });
		const uri = URI.parse('vscode-agent-host://localhost__4321/home/user/project');
		const ws = provider.resolveWorkspace(uri);

		assert.ok(ws, 'resolveWorkspace should resolve vscode-agent-host:// URIs');
		assert.strictEqual(ws.label, 'project');
		assert.strictEqual(ws.folders.length, 1);
		assert.strictEqual(ws.folders[0].root.toString(), uri.toString());
	});

	test('createNewSession eagerly creates the backend session in a trusted folder', async () => {
		const provider = createProvider(disposables, connection);
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/trusted-project'), provider.sessionTypes[0].id);
		provider.setAuthenticationPending(false); // eager create only runs once auth settles
		await timeout(0); // let the eager createSession promise resolve

		const rawId = session.resource.path.substring(1);
		const expectedBackendUri = URI.from({ scheme: provider.sessionTypes[0].id, path: `/${rawId}` });
		assert.deepStrictEqual(
			connection.createdSessionUris.map(u => u.toString()),
			[expectedBackendUri.toString()],
			'eager createSession should be invoked with the client-allocated URI',
		);
	});

	function createEagerCopilotConnection(): MockAgentConnection {
		const host = disposables.add(new class extends MockAgentConnection {
			override async createSession(config?: IAgentCreateSessionConfig): Promise<URI> {
				const resource = await super.createSession(config);
				const meta = createSession(AgentSession.id(resource), { session: resource, provider: 'copilot', summary: AgentSession.id(resource) });
				this.addSession(meta);
				this.setChannelState(resource, {
					provider: 'copilot', title: meta.summary!, status: ProtocolSessionStatus.Idle,
					lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [],
					customizations: [{
						type: CustomizationType.Directory, id: 'agents', name: 'Agents', uri: 'file:///host',
						enabled: true, writable: false, contents: CustomizationType.Agent,
						children: [{ type: CustomizationType.Agent, id: 'reviewer', name: 'Reviewer', uri: 'file:///host/reviewer.agent.md' }],
					}],
				});
				fireSessionAdded(this, AgentSession.id(resource), { session: resource, provider: 'copilot', title: meta.summary });
				return resource;
			}
		}());
		host.setAgents([{ provider: 'copilot', displayName: 'GitHub Copilot', description: '', models: [] } as AgentInfo]);
		host.handshakeState.set({ ...host.handshakeState.get(), _meta: undefined }, undefined);
		host.resolveSessionConfigResult = {
			schema: { type: 'object', properties: { mode: { type: 'string', title: 'Mode', enum: ['interactive', 'plan'], sessionMutable: true } } },
			values: { mode: 'plan' },
		};
		return host;
	}

	test('CLI Copilot eager drafts retain host agents and metadata without appearing in saved sessions', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const host = createEagerCopilotConnection();
		const existing = createSession('existing-empty-session', { session: URI.parse('ahp-session:/existing-empty-session'), provider: 'copilot', summary: 'existing-empty-session' });
		host.addSession(existing);
		const storage = disposables.add(new InMemoryStorageService());
		const provider = createProvider(disposables, host, {
			storageService: storage,
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
		});
		const announced: string[] = [];
		disposables.add(provider.onDidChangeSessions(event => announced.push(...event.added.map(session => session.sessionId), ...event.changed.map(session => session.sessionId))));
		provider.setAuthenticationPending(false);
		const drafts = [
			provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), 'copilot', { metadata: { 'test.creation': 'preserved' } }),
			provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user'), 'copilot', { metadata: { 'test.creation': 'preserved' } }),
		];
		await Promise.all(drafts.map(draft => waitForSessionConfig(provider, draft, config => config?.values.mode === 'plan')));
		await timeout(500);
		provider.seedSessions(await host.listSessions(), { updateExisting: true });
		await storage.flush();
		const restored = createProvider(disposables, host, { noConnection: true, storageService: storage });
		const beforeDiscard = {
			created: host.createdSessionUris.map(uri => uri.toString()),
			listed: provider.getSessions().map(session => AgentSession.id(session.resource)),
			configs: drafts.map(draft => provider.getCreateSessionConfig(draft.sessionId)),
			agents: drafts.map(draft => provider.getCustomAgents(draft.sessionId).map(agent => agent.name)),
			metadata: host.createdSessionConfigs.map(config => config?._meta?.['test.creation']),
		};
		for (const draft of drafts) {
			provider.deleteNewSession(draft.sessionId);
		}
		await timeout(500);
		assert.deepStrictEqual({
			beforeDiscard,
			disposed: host.disposedSessions.map(uri => uri.toString()),
			afterDiscard: provider.getSessions().map(session => AgentSession.id(session.resource)),
			announcedDrafts: announced.filter(id => drafts.some(draft => draft.sessionId === id)),
			restored: restored.getSessions().map(session => AgentSession.id(session.resource)),
		}, {
			beforeDiscard: {
				created: drafts.map(draft => URI.from({ scheme: 'ahp-session', path: draft.resource.path }).toString()),
				listed: ['existing-empty-session'], configs: [{ mode: 'plan' }, { mode: 'plan' }],
				agents: [['Reviewer'], ['Reviewer']], metadata: ['preserved', 'preserved'],
			},
			disposed: drafts.map(draft => URI.from({ scheme: 'ahp-session', path: draft.resource.path }).toString()),
			afterDiscard: ['existing-empty-session'], announcedDrafts: [], restored: ['existing-empty-session'],
		});
	}));

	test('sending a CLI Copilot draft publishes only the sent session and preserves its configuration', async () => {
		const host = createEagerCopilotConnection();
		let sentConfig: Record<string, unknown> | undefined;
		const provider = createProvider(disposables, host, {
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			sendRequest: async (resource, _message, options) => {
				sentConfig = options?.agentHostSessionConfig;
				const backend = provider.getBackendSessionResource(`${provider.id}:${resource.toString()}`)!;
				host.addSession(createSession(AgentSession.id(backend), { session: backend, provider: 'copilot', summary: 'Sent conversation' }));
				return { kind: 'sent', data: {} as ChatSendResult extends { kind: 'sent'; data: infer D } ? D : never };
			},
		});
		provider.setAuthenticationPending(false);
		const folder = URI.parse('vscode-agent-host://localhost__4321/home/user/project');
		const draft = provider.createNewSession(folder, 'copilot');
		const committed = await provider.sendRequest(draft.sessionId, draft.resource, { query: 'Hello' });
		const replacement = provider.createNewSession(folder, 'copilot');
		await waitForSessionConfig(provider, replacement, config => config?.values.mode === 'plan');
		await timeout(0);

		assert.deepStrictEqual({
			created: host.createdSessionUris.map(uri => uri.toString()),
			config: sentConfig,
			listed: provider.getSessions().map(session => session.resource.toString()),
			committed: committed.resource.toString(),
			isDraft: provider.getCreateSessionConfig(committed.sessionId) !== undefined,
		}, {
			created: [draft, replacement].map(session => URI.from({ scheme: 'ahp-session', path: session.resource.path }).toString()),
			config: { mode: 'plan' },
			listed: [draft.resource.toString()],
			committed: draft.resource.toString(),
			isDraft: false,
		});
	});

	test('delayed listings cannot publish an owned eager draft during rediscovery', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const host = createEagerCopilotConnection();
		const listing = new DeferredPromise<IAgentSessionMetadata[]>();
		const listingStarted = new DeferredPromise<void>();
		let listCalls = 0;
		host.listSessions = async () => {
			if (listCalls++ === 0) {
				void listingStarted.complete();
				return listing.p;
			}
			return host.createdSessionUris.map(session => createSession(AgentSession.id(session), { session, provider: 'copilot', summary: AgentSession.id(session) }));
		};
		const storageService = disposables.add(new InMemoryStorageService());
		const provider = createProvider(disposables, host, {
			storageService, sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
		});
		await listingStarted.p;
		const announced: string[] = [];
		disposables.add(provider.onDidChangeSessions(event => announced.push(...event.added.map(session => session.sessionId), ...event.changed.map(session => session.sessionId))));
		provider.setAuthenticationPending(false);
		const draft = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), 'copilot');
		await waitForSessionConfig(provider, draft, config => config?.values.mode === 'plan');
		await timeout(0);
		await listing.complete([]);
		await timeout(0);
		const backend = host.createdSessionUris[0];
		fireSessionAdded(host, AgentSession.id(backend), { session: backend, provider: 'copilot', title: AgentSession.id(backend) });
		await timeout(500);
		await storageService.flush();
		const restored = createProvider(disposables, host, { noConnection: true, storageService });
		assert.deepStrictEqual({
			listed: provider.getSessions().map(session => session.sessionId),
			announced,
			restored: restored.getSessions().map(session => session.sessionId),
			agents: provider.getCustomAgents(draft.sessionId).map(agent => agent.name),
		}, { listed: [], announced: [], restored: [], agents: ['Reviewer'] });
	}));

	for (const completed of [false, true]) {
		test(`a peer controller's ${completed ? 'completed' : 'active'} turn publishes an eager draft without disposing its session`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const host = createEagerCopilotConnection();
			const storageService = disposables.add(new InMemoryStorageService());
			const deletedWorktrees: string[] = [];
			const provider = createProvider(disposables, host, {
				storageService, sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				localAgentHostService: new class extends mock<IAgentHostService>() {
					override async deleteDetachedWorktree(handle: string): Promise<void> {
						deletedWorktrees.push(handle);
					}
				}(),
			});
			provider.setAuthenticationPending(false);
			const draft = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), 'copilot', {
				metadata: { 'vscode.devContainerWorktree': { version: 1, handle: '00000000-0000-4000-8000-000000000001' } },
			});
			await waitForSessionConfig(provider, draft, config => config?.values.mode === 'plan');
			await timeout(0);
			const backend = host.createdSessionUris[0];
			const chat = URI.parse('host-chat:/conversation/primary');
			const summary = { resource: chat.toString(), title: 'Peer conversation', status: ProtocolSessionStatus.Idle, modifiedAt: new Date(2000).toISOString() };
			host.setChannelState(chat, createChatState(summary));
			host.setChannelState(backend, {
				provider: 'copilot', title: 'Peer conversation', status: ProtocolSessionStatus.Idle,
				lifecycle: SessionLifecycle.Ready, activeClients: [], defaultChat: chat.toString(), chats: [summary],
			});
			const announced: string[] = [];
			disposables.add(provider.onDidChangeSessions(event => announced.push(...event.added.map(session => session.resource.toString()))));
			const deleted: string[] = [];
			disposables.add(provider.onDidDeleteNewSession(session => deleted.push(session.sessionId)));
			host.setChannelState(chat, {
				...createChatState(summary),
				...completed ? {
					turns: [{ id: 'peer-turn', state: TurnState.Complete, message: { text: 'Hello', origin: { kind: MessageKind.User } }, responseParts: [], usage: undefined }],
				} : {
					activeTurn: createActiveTurn('peer-turn', { text: 'Hello', origin: { kind: MessageKind.User } }, new Date(2000).toISOString()),
				},
			});
			provider.deleteNewSession(draft.sessionId);
			await timeout(500);
			await storageService.flush();
			const restored = createProvider(disposables, host, { noConnection: true, storageService });
			assert.deepStrictEqual({
				listed: provider.getSessions().map(session => session.resource.toString()),
				announced,
				deleted,
				restored: restored.getSessions().map(session => session.resource.toString()),
				disposed: host.disposedSessions,
				deletedWorktrees,
			}, {
				listed: [draft.resource.toString()], announced: [draft.resource.toString()], deleted: [],
				restored: [draft.resource.toString()], disposed: [], deletedWorktrees: [],
			});
		}));
	}

	test('createNewSession does not eagerly create the backend session in an untrusted folder', async () => {
		const provider = createProvider(disposables, connection, { workspaceTrusted: false });
		provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/untrusted-project'), provider.sessionTypes[0].id);
		provider.setAuthenticationPending(false); // settle auth so only trust can gate the eager create
		await timeout(0); // let the (suppressed) eager createSession path settle

		assert.deepStrictEqual(
			connection.createdSessionUris.map(u => u.toString()),
			[],
			'no eager createSession should be invoked for an untrusted folder',
		);
	});

	test('an accepted CLI Copilot session remains listed and cached if the send handoff fails', async () => {
		const host = createEagerCopilotConnection();
		const storageService = disposables.add(new InMemoryStorageService());
		const provider = createProvider(disposables, host, {
			storageService,
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			ctor: class extends RemoteAgentHostSessionsProvider {
				override async renameSession(): Promise<void> {
					throw new Error('Session rename failed');
				}
			},
		});
		provider.setAuthenticationPending(false);
		const draft = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), 'copilot');

		await assert.rejects(provider.sendRequest(draft.sessionId, draft.resource, { query: 'Hello', title: 'Sent conversation' }), /Agent host session was not committed/);
		await storageService.flush();
		const restored = createProvider(disposables, host, { noConnection: true, storageService });
		assert.deepStrictEqual({
			listed: provider.getSessions().map(session => session.resource.toString()),
			restored: restored.getSessions().map(session => session.resource.toString()),
			disposed: host.disposedSessions,
		}, {
			listed: [draft.resource.toString()],
			restored: [draft.resource.toString()],
			disposed: [],
		});
	});

	// ---- Browse actions -------

	test('has one browse action for remote folders', () => {
		const provider = createProvider(disposables, connection, { defaultDirectory: '/home/test' });

		assert.strictEqual(provider.browseActions.length, 1);
		assert.ok(provider.browseActions[0].label.includes('Folders'));
		assert.strictEqual(provider.browseActions[0].providerId, provider.id);
	});

	test('browses only folders on the host, and not a host that only lists sessions', async () => {
		const dialogs: (string | undefined)[] = [];
		const infos: string[] = [];
		const fileDialogService = upcastPartial<IFileDialogService>({
			showOpenDialog: async options => {
				dialogs.push(options.defaultUri?.toString());
				return undefined;
			},
		});
		const notificationService = { error: () => { }, info: (message: unknown) => { infos.push(String(message)); } };
		const project = { uri: 'https://github.com/microsoft/vscode', displayName: 'microsoft/vscode' };
		const listingOnly = createProvider(disposables, connection, { fileDialogService, notificationService });
		fireSessionAdded(connection, 'job', { project });
		const connectedWithoutFolders = listingOnly.browseActions.length;

		const offline = createProvider(disposables, connection, {
			address: 'localhost:4322', fileDialogService, notificationService, noConnection: true,
			connectOnDemand: async () => offline.setConnection(connection),
		});
		const offlineBrowseActions = offline.browseActions.length;
		await offline.browseActions[0]?.run();

		const workingDirectory = 'file:///workspace/project';
		fireSessionAdded(connection, 'job-in-folder', { project, workingDirectory });
		await listingOnly.browseActions[0]?.run();

		assert.deepStrictEqual({ connectedWithoutFolders, offlineBrowseActions, infos, dialogs }, {
			connectedWithoutFolders: 0,
			offlineBrowseActions: 1,
			infos: ['\'Test Host\' does not offer folders to browse.'],
			dialogs: [toAgentHostUri(URI.parse(workingDirectory), 'localhost__4321').toString()],
		});
	});

	for (const workingDirectory of ['file:///C:/Users/test/project', 'test-fs://host/projects/project']) {
		test(`folder browsing uses an advertised workspace when the host omits its default directory (${workingDirectory})`, async () => {
			let defaultUri: URI | undefined;
			const provider = createProvider(disposables, connection, {
				fileDialogService: upcastPartial<IFileDialogService>({
					showOpenDialog: async options => {
						defaultUri = options.defaultUri;
						return undefined;
					},
				}),
			});
			fireSessionAdded(connection, 'browse', { workingDirectory });

			await provider.browseActions[0].run();

			assert.strictEqual(defaultUri?.toString(), toAgentHostUri(URI.parse(workingDirectory), 'localhost__4321').toString());
		});
	}

	test('folder browsing prefers the configured default directory over session workspaces', async () => {
		let defaultUri: URI | undefined;
		const provider = createProvider(disposables, connection, {
			defaultDirectory: '/home/test',
			fileDialogService: upcastPartial<IFileDialogService>({
				showOpenDialog: async options => {
					defaultUri = options.defaultUri;
					return undefined;
				},
			}),
		});
		fireSessionAdded(connection, 'browse', { workingDirectory: 'file:///workspace/project' });

		await provider.browseActions[0].run();

		assert.strictEqual(defaultUri?.path, '/home/test');
	});

	test('folder browsing uses a conforming host default and accepts another drive without private metadata', async () => {
		connection.handshakeState.set({ protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] }, undefined);
		const selected = toAgentHostUri(URI.parse('file:///D:/code/project'), 'localhost__4321');
		let options: IOpenDialogOptions | undefined;
		const provider = createProvider(disposables, connection, {
			defaultDirectory: '/C:/Users/test',
			fileDialogService: upcastPartial<IFileDialogService>({
				showOpenDialog: async dialogOptions => {
					options = dialogOptions;
					return [selected];
				},
			}),
		});
		const workspace = await provider.browseActions[0].run();
		assert.deepStrictEqual({
			defaultPath: options?.defaultUri?.path,
			fileSystems: options?.availableFileSystems,
			selected: workspace?.folders[0].root.toString(),
		}, {
			defaultPath: '/C:/Users/test',
			fileSystems: ['vscode-agent-host'],
			selected: selected.toString(),
		});
	});

	test('inline folder browsing uses the same advertised workspace fallback', async () => {
		const listed: string[] = [];
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'browse', { workingDirectory: 'file:///C:/Users/test/project' });
		connection.resourceList = async resource => {
			listed.push(resource.toString());
			return { entries: [{ name: 'src', type: 'directory' }] };
		};

		const folders = await provider.browseActions[0].listFolders?.('src', CancellationToken.None);

		assert.deepStrictEqual({ listed, folders: folders?.map(folder => folder.uri.path) }, {
			listed: ['file:///c%3A/Users/test/project'],
			folders: ['/C:/Users/test/project/src'],
		});
	});

	// ---- Session listing via notifications -------

	test('onDidChangeSessions fires when session added notification arrives', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createProvider(disposables, connection);
		await timeout(0);
		const changes: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions((e: ISessionChangeEvent) => changes.push(e)));

		fireSessionAdded(connection, 'notif-1', { title: 'Notif Session' });
		await timeout(100);

		assert.strictEqual(changes.length, 1);
		assert.strictEqual(changes[0].added.length, 1);
		assert.strictEqual(changes[0].added[0].title.get(), 'Notif Session');
	}));

	test('session added notifications ingest any advertised agent provider', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.setAgents([
			{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [] } as AgentInfo,
			{ provider: 'openai', displayName: 'OpenAI', description: '', models: [] } as AgentInfo,
		]);
		const provider = createProvider(disposables, connection);

		fireSessionAdded(connection, 'cop-1', { provider: 'copilotcli', title: 'Copilot Session' });
		fireSessionAdded(connection, 'oai-1', { provider: 'openai', title: 'OpenAI Session' });

		const sessions = provider.getSessions();
		assert.deepStrictEqual(
			sessions.map(s => ({ title: s.title.get(), sessionType: s.sessionType })).sort((a, b) => a.title.localeCompare(b.title)),
			[
				{ title: 'Copilot Session', sessionType: CopilotCLISessionType.id },
				{ title: 'OpenAI Session', sessionType: 'openai' },
			],
		);
	}));

	test('session removed notification removes from cache', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createProvider(disposables, connection);
		await timeout(0);
		fireSessionAdded(connection, 'to-remove', { title: 'Removed' });

		const changes: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions((e: ISessionChangeEvent) => changes.push(e)));

		fireSessionRemoved(connection, 'to-remove');
		await timeout(100);

		assert.strictEqual(changes.length, 1);
		assert.strictEqual(changes[0].removed.length, 1);
	}));

	test('duplicate session added notification is ignored', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createProvider(disposables, connection);
		await timeout(0);
		const changes: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions((e: ISessionChangeEvent) => changes.push(e)));

		const timestamp = new Date(0).toISOString();
		fireSessionAdded(connection, 'dup-sess', { title: 'Dup', createdAt: timestamp, modifiedAt: timestamp });
		fireSessionAdded(connection, 'dup-sess', { title: 'Dup', createdAt: timestamp, modifiedAt: timestamp });
		await timeout(100);

		assert.strictEqual(changes.length, 1);
	}));

	test('uses project metadata as workspace group source', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const projectUri = URI.parse('vscode-agent-host://localhost__4321/home/user/vscode?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0');
		const workingDirectory = URI.parse('vscode-agent-host://localhost__4321/tmp/copilot-worktrees/vscode-feature?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0');
		connection.addSession(createSession('project-1', {
			summary: 'Project Session',
			project: { uri: projectUri, displayName: 'vscode' },
			workingDirectory,
		}));

		const provider = createProvider(disposables, connection, { isWebPlatform: true });
		provider.getSessions();
		await timeout(0);

		const workspace = provider.getSessions()[0].workspace.get();
		assert.deepStrictEqual({
			label: workspace?.label,
			repository: workspace?.folders[0]?.root.toString(),
			workingDirectory: workspace?.folders[0]?.workingDirectory?.toString(),
		}, {
			label: 'vscode',
			repository: projectUri.toString(),
			workingDirectory: workingDirectory.toString(),
		});
	}));

	test('session added converts file project URIs and preserves repository URLs', () => {
		const provider = createProvider(disposables, connection);

		fireSessionAdded(connection, 'file-project', {
			title: 'File Project',
			project: { uri: 'file:///home/user/vscode', displayName: 'vscode' },
			workingDirectory: 'file:///tmp/copilot-worktrees/vscode-feature',
		});
		fireSessionAdded(connection, 'url-project', {
			title: 'URL Project',
			project: { uri: 'https://github.com/microsoft/vscode', displayName: 'vscode' },
		});

		const workspaces = provider.getSessions().map(session => session.workspace.get());
		assert.deepStrictEqual(workspaces.map(workspace => workspace?.folders[0]?.root.toString()), [
			'vscode-agent-host://localhost__4321/home/user/vscode?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0',
			'https://github.com/microsoft/vscode',
		]);
	});

	test('removing non-existent session is no-op', () => {
		const provider = createProvider(disposables, connection);
		const changes: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions((e: ISessionChangeEvent) => changes.push(e)));

		fireSessionRemoved(connection, 'does-not-exist');

		assert.strictEqual(changes.length, 0);
	});

	// ---- Session listing via refresh -------

	test('session list readiness includes an authoritative empty result and resets on disconnection', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createProvider(disposables, connection);
		const before = provider.sessionListVersion.get();
		await timeout(0);
		const resolved = provider.sessionListVersion.get() > 0;
		provider.setConnection(disposables.add(new MockAgentConnection()));
		const replacing = provider.sessionListVersion.get();
		await timeout(0);
		provider.clearConnection();
		assert.deepStrictEqual({ before, resolved, replacing, disconnected: provider.sessionListVersion.get() }, {
			before: 0, resolved: true, replacing: 0, disconnected: 0,
		});
	}));

	test('a listing that resolves after unpublishing does not mark the hidden list ready', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const pending = new DeferredPromise<IAgentSessionMetadata[]>();
		connection.listSessions = async () => pending.p;
		const provider = createProvider(disposables, connection);
		provider.unpublishCachedSessions();
		await pending.complete([createSession('listed')]);
		await timeout(0);
		assert.deepStrictEqual({ ready: provider.sessionListVersion.get() > 0, sessions: provider.getSessions().length }, { ready: false, sessions: 0 });
	}));

	for (const address of ['ssh:build', 'wsl:Ubuntu', 'tunnel:desktop']) {
		test(`disconnect invalidates session list readiness before unpublishing ${address}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			connection.addSession(createSession('working', { status: ProtocolSessionStatus.InProgress }));
			const provider = createProvider(disposables, connection, { address }, {
				disconnectOnDemand: async () => { provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected); },
			});
			provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
			await timeout(0);
			const before = { ready: provider.sessionListVersion.get() > 0, sessions: provider.getSessions().length };
			const changes: { ready: boolean; sessions: number; connected: boolean }[] = [];
			disposables.add(provider.onDidChangeSessions(() => changes.push({
				ready: provider.sessionListVersion.get() > 0,
				sessions: provider.getSessions().length,
				connected: RemoteAgentHostConnectionStatus.isConnected(provider.connectionStatus.get()),
			})));
			await provider.disconnect();
			assert.deepStrictEqual({ before, changes, ready: provider.sessionListVersion.get() > 0 }, {
				before: { ready: true, sessions: 1 },
				changes: [{ ready: false, sessions: 0, connected: true }],
				ready: false,
			});
		}));
	}

	test('getSessions populates from connection.listSessions', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('list-1', { summary: 'First' }));
		connection.addSession(createSession('list-2', { summary: 'Second' }));

		const provider = createProvider(disposables, connection);
		const changes: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions((e: ISessionChangeEvent) => changes.push(e)));

		provider.getSessions();
		await timeout(0);

		assert.ok(changes.length > 0);
		const sessions = provider.getSessions();
		assert.strictEqual(sessions.length, 2);
	}));

	test('applies the rest of a listing when one listed session cannot be registered', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// Older hosts list legacy subagent rows (`<parent>#subagent/<id>`) whose
		// frontend identity collides with their parent session, in any order.
		const listed = [
			createSession('before'),
			createSession('parent-subagent', { session: URI.parse('copilotcli:/parent#subagent%2Ftool-1') }),
			createSession('parent'),
			createSession('after'),
		];
		let listCalls = 0;
		const listingConnection = disposables.add(new class extends MockAgentConnection {
			override async listSessions(): Promise<IAgentSessionMetadata[]> {
				listCalls++;
				return listed;
			}
		}());
		const registered = new Map<string, string>();
		const provider = createProvider(disposables, listingConnection, {
			ctor: class extends RemoteAgentHostSessionsProvider {
				protected override registerBackendSession(backendSession: URI, agentProvider: string): void {
					// Like IAgentHostConnectionsService, the first identity claims the fragment-free key.
					const key = backendSession.with({ fragment: '' }).toString();
					const previous = registered.get(key);
					if (previous !== undefined && previous !== backendSession.toString()) {
						throw new Error(`Conflicting backend identities for ${key}`);
					}
					registered.set(key, backendSession.toString());
					super.registerBackendSession(backendSession, agentProvider);
				}
			},
		});
		const changes: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions(e => changes.push(e)));

		provider.getSessions();
		await timeout(10_000);

		const label = (session: ISession) => session.resource.fragment ? `${session.resource.path}#${session.resource.fragment}` : session.resource.path;
		assert.deepStrictEqual({
			listCalls,
			added: changes.flatMap(e => e.added.map(label)),
			sessions: provider.getSessions().map(label).sort(),
		}, {
			listCalls: 1,
			added: ['/before', '/parent', '/after'],
			sessions: ['/after', '/before', '/parent'],
		});
	}));

	test('does not re-fetch a listing that fails to apply', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		let listCalls = 0;
		const listingConnection = disposables.add(new class extends MockAgentConnection {
			override async listSessions(): Promise<IAgentSessionMetadata[]> {
				listCalls++;
				return [createSession('listed')];
			}
		}());
		const provider = createProvider(disposables, listingConnection, {
			ctor: class extends RemoteAgentHostSessionsProvider {
				protected override _onHostReconciledSessions(): void {
					throw new Error('apply failed');
				}
			},
		});

		provider.getSessions();
		await timeout(10_000);

		assert.strictEqual(listCalls, 1);
	}));

	for (const failure of ['adoption', 'update'] as const) {
		test(`isolates a malformed session during listing ${failure} without losing seen sessions`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			class RefreshableProvider extends RemoteAgentHostSessionsProvider {
				fail = false;
				refresh(): Promise<void> { return this._refreshSessions(); }
				protected override _adoptSessionMeta(meta: IAgentSessionMetadata): IAgentSessionMetadata {
					if (this.fail && failure === 'adoption' && meta.session.path === '/bad') {
						throw new Error('Malformed session');
					}
					return super._adoptSessionMeta(meta);
				}
				protected override updateAdapter(adapter: AgentHostSessionAdapter, meta: IAgentSessionMetadata): boolean {
					if (this.fail && failure === 'update' && meta.session.path === '/bad') {
						throw new Error('Malformed session');
					}
					return super.updateAdapter(adapter, meta);
				}
			}
			for (const id of ['before', 'bad', 'after', 'removed']) {
				connection.addSession(createSession(id, { summary: id }));
			}
			const warnings: string[] = [];
			const logService = new class extends NullLogService {
				override warn(message: string): void { warnings.push(message); }
			}();
			const provider = createProvider(disposables, connection, { ctor: RefreshableProvider, logService }) as RefreshableProvider;
			await timeout(0);
			const previous = provider.getSessions().find(session => session.resource.path === '/bad')!;
			const changes: ISessionChangeEvent[] = [];
			disposables.add(provider.onDidChangeSessions(event => changes.push(event)));
			for (const id of ['before', 'bad', 'after']) {
				connection.addSession(createSession(id, { summary: `${id} updated` }));
			}
			connection.addSession(createSession('new', { summary: 'new' }));
			await connection.disposeSession(AgentSession.uri('copilotcli', 'removed'));
			provider.fail = true;
			await provider.refresh();
			await timeout(0);

			assert.deepStrictEqual({
				sessions: provider.getSessions().map(session => session.title.get()),
				retainedBadSession: provider.getSessionByResource(previous.resource) === previous,
				added: changes.flatMap(event => event.added.map(session => session.title.get())),
				changed: changes.flatMap(event => event.changed.map(session => session.title.get())),
				removed: changes.flatMap(event => event.removed.map(session => session.title.get())),
				reportedFailure: warnings.some(message => message.includes('copilotcli:/bad')),
			}, {
				sessions: ['before updated', 'bad', 'after updated', 'new'],
				retainedBadSession: true,
				added: ['new'],
				changed: ['before updated', 'after updated'],
				removed: ['removed'],
				reportedFailure: true,
			});
		}));
	}

	test('a malformed session workspace does not prevent healthy workspace updates from being announced', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		class RefreshableProvider extends RemoteAgentHostSessionsProvider {
			change = false;
			refreshWorkspaces(): void { this._refreshSessionWorkspaces(); }
			protected override _adapterOptions(agentProvider: string) {
				const options = super._adapterOptions(agentProvider);
				return {
					...options,
					buildWorkspace: (...args: Parameters<typeof options.buildWorkspace>) => {
						if (this.change && args[0]?.displayName === 'bad') {
							throw new Error('Malformed workspace');
						}
						const workspace = options.buildWorkspace(...args);
						return workspace && this.change ? { ...workspace, label: `${workspace.label} updated` } : workspace;
					},
				};
			}
		}
		for (const id of ['before', 'bad', 'after']) {
			connection.addSession(createSession(id, {
				summary: id,
				project: { uri: URI.file(`/${id}/project`), displayName: id },
				workingDirectory: URI.file(`/${id}/project`),
			}));
		}
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error): void { errors.push(String(message)); }
		}();
		const provider = createProvider(disposables, connection, { ctor: RefreshableProvider, logService }) as RefreshableProvider;
		await timeout(0);
		const previousLabels = new Map(provider.getSessions().map(session => [session.resource.path, session.workspace.get()?.label]));
		const changed: string[] = [];
		disposables.add(provider.onDidChangeSessions(event => changed.push(...event.changed.map(session => session.resource.path))));

		provider.change = true;
		provider.refreshWorkspaces();
		await timeout(0);

		assert.deepStrictEqual({
			labels: provider.getSessions().map(session => ({ id: session.resource.path, label: session.workspace.get()?.label })),
			changed,
			reportedFailure: errors.some(message => message.includes('/bad')),
		}, {
			labels: [
				{ id: '/before', label: `${previousLabels.get('/before')} updated` },
				{ id: '/bad', label: previousLabels.get('/bad') },
				{ id: '/after', label: `${previousLabels.get('/after')} updated` },
			],
			changed: ['/before', '/after'],
			reportedFailure: true,
		});
	}));

	test('a malformed session label does not prevent healthy sessions from getting artifact labels', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const labelService = new MockLabelService();
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error): void { errors.push(String(message)); }
		}();
		const provider = createProvider(disposables, connection, {
			labelService,
			logService,
			ctor: class extends RemoteAgentHostSessionsProvider {
				protected override getResourceLabelHomeLabel(session: ISession): string {
					if (session.resource.path === '/bad') {
						throw new Error('Malformed session label');
					}
					return super.getResourceLabelHomeLabel(session);
				}
			},
		});
		await timeout(0);
		fireSessionAdded(connection, 'bad', { title: 'Bad' });
		fireSessionAdded(connection, 'healthy', {
			title: 'Healthy',
			metadata: withSessionArtifacts(undefined, [{
				id: 'artifact', type: SessionArtifactType.File, label: 'Report', isArtifact: true,
				uri: 'file:///home/test/.copilot/session-state/healthy/files/report.md',
			}]),
		});
		await timeout(0);

		const resource = toAgentHostUri(URI.file('/home/test/.copilot/session-state/healthy/files/report.md'), 'localhost__4321');
		assert.deepStrictEqual({
			sessions: provider.getSessions().map(session => session.title.get()),
			home: labelService.getUriHome(resource)?.path,
			reportedFailure: errors.some(message => message.includes('bad')),
		}, {
			sessions: ['Bad', 'Healthy'],
			home: '/home/test/.copilot/session-state/healthy',
			reportedFailure: true,
		});
	}));

	test('session added notification does not carry model metadata', () => {
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'notif-model', { title: 'Notif Model Session' });

		const session = provider.getSessions().find(s => s.title.get() === 'Notif Model Session');
		assert.strictEqual(session?.modelId.get(), undefined);
	});

	test('setModel updates existing session model without dispatching session-level model change', () => {
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'set-model', { title: 'Set Model Session' });

		const session = provider.getSessions().find(s => s.title.get() === 'Set Model Session');
		assert.ok(session);

		provider.setModel(session!.sessionId, session!.resource, 'remote-localhost__4321-copilotcli:new-model', ChatModelSource.Chosen);

		assert.strictEqual(session!.modelId.get(), 'remote-localhost__4321-copilotcli:new-model');
		assert.strictEqual(connection.dispatchedActions.length, 0);
	});

	test('setModel leaves dispatch log untouched for later message-level selection', () => {
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'set-model-config', { title: 'Set Model Config Session' });

		const session = provider.getSessions().find(s => s.title.get() === 'Set Model Config Session');
		assert.ok(session);

		provider.setModel(session!.sessionId, session!.resource, 'remote-localhost__4321-copilotcli:configured-model', ChatModelSource.Chosen);

		assert.strictEqual(session!.modelId.get(), 'remote-localhost__4321-copilotcli:configured-model');
		assert.strictEqual(connection.dispatchedActions.length, 0);
	});

	// ---- Session lifecycle -------

	test('advertises workspace-less creation and sends its origin to the remote host without a working directory', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createProvider(disposables, connection);
		provider.setAuthenticationPending(false);
		const origin = { session: 'agent-host-copilotcli:/parent', chat: 'agent-host-copilotcli:/parent#peer', depth: 1 };
		const session = provider.createQuickChat(provider.sessionTypes[0].id, { metadata: withRemoteSessionOrigin(undefined, origin) });
		await timeout(0);
		assert.deepStrictEqual({
			supported: provider.supportsQuickChats,
			quickChat: session.isQuickChat?.get(),
			workspace: session.workspace.get(),
			createdCount: connection.createdSessionConfigs.length,
			directories: connection.createdSessionConfigs[0]?.workingDirectories,
			origin: readRemoteSessionOrigin(connection.createdSessionConfigs[0]),
		}, { supported: true, quickChat: true, workspace: undefined, createdCount: 1, directories: undefined, origin });
	}));

	test('createNewSession returns session with correct fields', () => {
		const provider = createProvider(disposables, connection, { isWebPlatform: true });
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);

		assert.strictEqual(session.providerId, provider.id);
		assert.strictEqual(session.status.get(), SessionStatus.Untitled);
		assert.ok(session.workspace.get());
		assert.strictEqual(session.workspace.get()?.label, 'project');
		// sessionType should be the logical type, not the resource scheme
		assert.strictEqual(session.sessionType, provider.sessionTypes[0].id);
		assert.deepStrictEqual(provider.getSessionConfig(session.sessionId, session.mainChat.get().resource), { schema: { type: 'object', properties: {} }, values: { isolation: 'worktree' } });
	});

	test('reports each unsent draft it deletes, also one a lost connection drops, once', () => {
		const provider = createProvider(disposables, connection, { isWebPlatform: true });
		const deleted: string[] = [];
		disposables.add(provider.onDidDeleteNewSession(session => deleted.push(session.sessionId)));
		const create = () => provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id).sessionId;
		const discarded = create();
		const cleared = create();
		const dropped = create();

		provider.deleteNewSession(discarded);
		provider.deleteNewSession(discarded);
		provider.clearSessionConfig(cleared);
		provider.clearConnection();

		assert.deepStrictEqual(deleted, [discarded, cleared, dropped]);
	});

	test('reports the unsent drafts it holds as it is disposed', () => {
		const provider = createProvider(disposables, connection, { isWebPlatform: true });
		const deleted: string[] = [];
		disposables.add(provider.onDidDeleteNewSession(session => deleted.push(session.sessionId)));
		const draft = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);

		provider.dispose();

		assert.deepStrictEqual(deleted, [draft.sessionId]);
	});

	test('does not report a draft that graduates into the session it committed as deleted', async () => {
		const host = createEagerCopilotConnection();
		const provider = createProvider(disposables, host, {
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			sendRequest: async resource => {
				const backend = provider.getBackendSessionResource(`${provider.id}:${resource.toString()}`)!;
				host.addSession(createSession(AgentSession.id(backend), { session: backend, provider: 'copilot', summary: 'Sent conversation' }));
				return { kind: 'sent', data: {} as ChatSendResult extends { kind: 'sent'; data: infer D } ? D : never };
			},
		});
		provider.setAuthenticationPending(false);
		const deleted: string[] = [];
		disposables.add(provider.onDidDeleteNewSession(session => deleted.push(session.sessionId)));
		const draft = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), 'copilot');

		const committed = await provider.sendRequest(draft.sessionId, draft.resource, { query: 'Hello' });

		assert.deepStrictEqual({ deleted, committed: committed.resource.toString() }, { deleted: [], committed: draft.resource.toString() });
	});

	test('createNewSession clears session config when resolving config is unavailable', async () => {
		connection.failResolveSessionConfig = true;
		const provider = createProvider(disposables, connection, { isWebPlatform: true });
		const workspaceUri = URI.parse('vscode-agent-host://localhost__4321/home/user/project');
		const session = provider.createNewSession(workspaceUri, provider.sessionTypes[0].id);
		const resolved = provider.getSessionByResource(session.resource);

		assert.deepStrictEqual({
			listedSessions: provider.getSessions().length,
			resolvedResource: resolved?.resource.toString(),
			resolvedWorkspaceLabel: resolved?.workspace.get()?.label,
		}, {
			listedSessions: 0,
			resolvedResource: session.resource.toString(),
			resolvedWorkspaceLabel: 'project',
		});
	});

	test('clearConnection clears pending new session config and capabilities', () => {
		connection.setAgents([{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], capabilities: { multipleChats: { fork: true } } } as AgentInfo]);
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'running-session', { title: 'Running Session' });
		const runningSession = provider.getSessions()[0];

		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
		const supportsMultipleChatsBeforeDisconnect = runningSession.capabilities.get().supportsMultipleChats;
		provider.clearConnection();

		assert.deepStrictEqual({
			resolved: provider.getSessionByResource(session.resource),
			config: provider.getSessionConfig(session.sessionId, session.mainChat.get().resource),
			sessionTypes: provider.sessionTypes,
			supportsMultipleChatsBeforeDisconnect,
			supportsMultipleChatsAfterDisconnect: runningSession.capabilities.get().supportsMultipleChats,
		}, {
			resolved: undefined,
			config: undefined,
			sessionTypes: [],
			supportsMultipleChatsBeforeDisconnect: true,
			supportsMultipleChatsAfterDisconnect: false,
		});
	});

	// ---- Session actions -------

	test('opaque advertised default and side chat mutations use host resources without native reconstruction', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const disposed: string[] = [];
		const created: { session: string; forkSource?: string; sideChatSource?: string; title?: string }[] = [];
		const backend = URI.parse('session-store://tenant/opaque/session?generation%3D2');
		const defaultChat = URI.parse('conversation://tenant/default?revision%3D3#entry');
		const peer = URI.parse('conversation://tenant/peer?revision%3D4#entry');
		let state: SessionState = {
			provider: 'copilot', title: 'Opaque', status: ProtocolSessionStatus.Idle, lifecycle: SessionLifecycle.Ready, activeClients: [],
			defaultChat: defaultChat.toString(),
			chats: [
				createChatState({ resource: defaultChat.toString(), title: '', status: ProtocolSessionStatus.Idle, modifiedAt: new Date(2000).toISOString() }),
				createChatState({ resource: peer.toString(), title: '', status: ProtocolSessionStatus.Idle, modifiedAt: new Date(2000).toISOString(), origin: { kind: ChatOriginKind.SideChat, chat: defaultChat.toString(), turnId: 'source-turn' } }),
			],
		};
		const peerConnection = new class extends MockAgentConnection {
			override readonly initializeResult = constObservable<InitializeResult>({ protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] });
			override async disposeChat(resource: URI): Promise<void> { disposed.push(resource.toString()); }
			override async createChat(session: URI, chat: URI, options?: IAgentCreateChatRequestOptions): Promise<void> {
				created.push({ session: session.toString(), forkSource: options?.fork?.source.toString(), sideChatSource: options?.sideChat?.source.toString(), title: options?.title });
				state = { ...state, chats: [...state.chats, createChatState({ resource: chat.toString(), title: '', status: ProtocolSessionStatus.Idle, modifiedAt: new Date(2000).toISOString() })] };
				this.setChannelState(session, state);
			}
		}();
		disposables.add(toDisposable(() => peerConnection.dispose()));
		peerConnection.setAgents([{ provider: 'copilot', displayName: 'Copilot', description: '', models: [], capabilities: { multipleChats: { fork: true, sideChat: true } } } as AgentInfo]);
		peerConnection.addSession({
			session: backend, provider: 'copilot', startTime: 1000, modifiedTime: 2000, summary: 'Opaque',
			chats: [
				{ chat: defaultChat, kind: 'default', summary: 'Default' },
				{ chat: peer, kind: 'peer', summary: 'Peer', origin: { kind: ChatOriginKind.SideChat, chat: defaultChat.toString(), turnId: 'source-turn' } },
			],
		});
		peerConnection.setChannelState(backend, state);
		const provider = createProvider(disposables, peerConnection);
		await timeout(0);
		const session = provider.getSessions()[0];
		const peerResource = session.resource.with({ fragment: peer.toString() });
		const canArchive = getChatCapabilities(session.chats.get().find(chat => chat.resource.fragment === peer.toString())!, session, undefined).canArchive;
		await provider.forkChat(session.sessionId, session.resource, 'source-turn', { title: 'Optional fork title' });
		await provider.createSideChat(session.sessionId, peerResource, 'source-turn');
		await provider.renameChat(session.sessionId, session.resource, 'Renamed default');
		await provider.renameChat(session.sessionId, peerResource, 'Renamed peer');
		await provider.archiveChat(session.sessionId, peerResource);
		await provider.unarchiveChat(session.sessionId, peerResource);
		await assert.rejects(provider.forkChat(session.sessionId, session.resource.with({ fragment: 'unknown-peer' }), 'source-turn'), /The chat could not be found/);
		await assert.rejects(provider.createSideChat(session.sessionId, session.resource.with({ fragment: 'unknown-peer' }), 'source-turn'), /The chat could not be found/);
		await provider.deleteChat(session.sessionId, peerResource, { skipConfirmation: true });
		assert.deepStrictEqual({
			canArchive,
			titles: peerConnection.dispatchedActions.filter(entry => entry.action.type === ActionType.SessionTitleChanged).map(entry => entry.channel),
			archives: peerConnection.dispatchedActions.filter(entry => entry.action.type === ActionType.ChatIsArchivedChanged).map(entry => entry.channel),
			disposed,
			created,
			resource: session.resource.toString(),
		}, {
			canArchive: true,
			titles: [backend.toString(), peer.toString()],
			archives: [peer.toString(), peer.toString()],
			disposed: [peer.toString()],
			created: [
				{ session: backend.toString(), forkSource: defaultChat.toString(), sideChatSource: undefined, title: 'Optional fork title' },
				{ session: backend.toString(), forkSource: undefined, sideChatSource: peer.toString(), title: undefined },
			],
			resource: backend.with({ scheme: 'remote-localhost__4321-copilot' }).toString(),
		});
	}));

	test('deleteSession calls disposeSession with backend agent URI and removes from cache', async () => {
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'del-sess', { title: 'To Delete' });

		const sessions = provider.getSessions();
		const target = sessions.find((s) => s.title.get() === 'To Delete');
		assert.ok(target, 'Session should exist');

		await provider.deleteSession(target!.sessionId);

		assert.strictEqual(connection.disposedSessions.length, 1);
		// The disposed URI must be a backend agent session URI (copilot://del-sess),
		// not the UI resource (remote-localhost_4321-copilot:///del-sess)
		const disposedUri = connection.disposedSessions[0];
		assert.strictEqual(AgentSession.provider(disposedUri), 'copilotcli');
		assert.strictEqual(AgentSession.id(disposedUri), 'del-sess');
		// Session should no longer appear in getSessions
		const remaining = provider.getSessions();
		assert.strictEqual(remaining.find((s) => s.title.get() === 'To Delete'), undefined);
	});

	test('only offers Dev Containers for its own non-container workspaces', async () => {
		const probed: string[] = [];
		const availability = disposables.add(new Emitter<void>());
		const service = new class extends mock<IDevContainerAgentHostService>() {
			override readonly onDidChangeAvailability = availability.event;
			override async isAvailable(workspace: URI): Promise<boolean> {
				probed.push(workspace.toString());
				return true;
			}
		}();
		const providersService = new class extends mock<ISessionsProvidersService>() { }();
		const trustRequestService = new class extends mock<IWorkspaceTrustRequestService>() { }();
		const provider = createProvider(disposables, connection);
		provider.initializeDevContainerSupport(service, providersService, trustRequestService);
		const container = createProvider(disposables, new MockAgentConnection(), { devContainerWorktreeScope: 'source-workspace' });
		container.initializeDevContainerSupport(service, providersService, trustRequestService);
		const workspace = toAgentHostUri(URI.file('/workspace'), agentHostAuthority('localhost:4321'));
		let changes = 0;
		disposables.add(provider.onDidChangeDevContainerAvailability(() => changes++));
		provider.initializeDevContainerSupport(service, providersService, trustRequestService);
		availability.fire();

		assert.deepStrictEqual({
			local: await provider.isDevContainerWorkspaceAvailable(URI.file('/workspace')),
			otherHost: await provider.isDevContainerWorkspaceAvailable(toAgentHostUri(URI.file('/workspace'), 'other-host')),
			own: await provider.isDevContainerWorkspaceAvailable(workspace),
			nested: await container.isDevContainerWorkspaceAvailable(workspace),
			probed,
			changes,
		}, { local: false, otherHost: false, own: true, nested: false, probed: [workspace.toString()], changes: 1 });
	});

	test('resolves Dev Container availability for drafts created before support is wired', async () => {
		const provider = createProvider(disposables, connection);
		const draft = provider.createNewSession(toAgentHostUri(URI.file('/project'), agentHostAuthority('localhost:4321')), provider.sessionTypes[0].id);
		await timeout(0);
		provider.initializeDevContainerSupport(
			new class extends mock<IDevContainerAgentHostService>() {
				override readonly onDidChangeAvailability = Event.None;
				override async isAvailable(): Promise<boolean> { return true; }
			}(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IWorkspaceTrustRequestService>() { }(),
		);
		provider.preferDevContainer(draft.sessionId);
		await timeout(0);
		assert.deepStrictEqual({ available: provider.isDevContainerAvailable(draft.sessionId), enabled: provider.isDevContainerEnabled(draft.sessionId) }, { available: true, enabled: true });
	});

	for (const [address, useWorktree] of [['ssh:test-host', true], ['ssh:test-host', false], ['tunnel:test-host', true], ['tunnel:test-host', false], ['wsl:Ubuntu', true], ['wsl:Ubuntu', false]] as const) {
		test(`prepares a Dev Container ${useWorktree ? 'worktree' : 'folder'} on ${address} and carries its draft into the container`, async () => {
			const events: string[] = [];
			const handle = '00000000-0000-4000-8000-000000000001';
			const hostConnection = new class extends MockAgentConnection {
				override readonly initializeResult = constObservable({
					protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [],
					automations: { create: {}, schedules: {}, runCancellation: {} },
					_meta: getAgentHostExtensionInitializeResultMeta(),
				});
				override async createDetachedWorktree(session: URI, prompt: string) {
					events.push(`create:${session.scheme}:${prompt}`);
					return { handle, worktree: URI.file('/worktrees/prepared') };
				}
				override async claimDetachedWorktree(actualHandle: string): Promise<void> { events.push(`claim:${actualHandle}`); }
				override async deleteDetachedWorktree(actualHandle: string): Promise<void> { events.push(`delete:${actualHandle}`); }
			}();
			hostConnection.resolveSessionConfigResult = {
				schema: {
					type: 'object', properties: {
						isolation: { type: 'string', title: 'Isolation' },
						mode: { type: 'string', title: 'Mode' },
						sourceOnly: { type: 'string', title: 'Source Only' },
					}
				},
				values: { isolation: useWorktree ? 'worktree' : 'folder', mode: 'interactive', sourceOnly: 'source' },
			};
			const configurationService = new TestConfigurationService();
			await configurationService.setUserConfiguration(DevContainerWorktreeEnabledSettingId, true);
			const provider = createProvider(disposables, hostConnection, {
				address,
				configurationService,
				setUrisTrust: async uris => { events.push(...uris.map(uri => `trust:${uri.toString()}`)); },
			});
			const targetWorkspace = toAgentHostUri(URI.file('/workspaces/project'), 'container');
			const targetAgent: AgentCustomization = {
				type: CustomizationType.Agent, id: 'reviewer', name: 'Reviewer', uri: 'file:///workspaces/project/.github/agents/reviewer.agent.md',
			};
			const targetProvider = new class extends mock<IAgentHostSessionsProvider>() {
				override readonly id = 'agenthost-container';
				override readonly onDidChangeSessionConfig = Event.None;
				override getSessionTypes() { return [...provider.sessionTypes]; }
				override createNewSession(_workspace: URI, _sessionType: string, options?: ISessionsProviderCreateSessionOptions): ISession {
					events.push(`metadata:${JSON.stringify(options?.metadata)}`);
					return replacement;
				}
				override deleteNewSession(sessionId: string): void { events.push(`discard:${sessionId}`); }
				override isSessionConfigResolving() { return constObservable(false); }
				override async whenSessionConfigResolved() { return this.getSessionConfig(); }
				override getNewSessionCancellationToken() { return CancellationToken.None; }
				override getSessionConfig(): ResolveSessionConfigResult {
					return {
						schema: {
							type: 'object', properties: {
								isolation: { type: 'string', title: 'Isolation' }, mode: { type: 'string', title: 'Mode' },
							}
						}, values: {}
					};
				}
				override async setSessionConfigValue(_session: string, _chat: URI, property: string, value: unknown): Promise<void> { events.push(`config:${property}:${value}`); }
				override getCustomAgents(): readonly AgentCustomization[] { return [targetAgent]; }
				override setAgent(_sessionId: string, agent: { uri: string; name: string } | undefined): void { events.push(`agent:${agent?.uri}`); }
			}();
			provider.initializeDevContainerSupport(
				new class extends mock<IDevContainerAgentHostService>() {
					override readonly onDidChangeAvailability = Event.None;
					override async isAvailable(): Promise<boolean> { return true; }
					override async connect(workspace: URI) {
						events.push(`connect:${workspace.toString()}`);
						return { providerId: targetProvider.id, workspaceUri: targetWorkspace, release: async () => { events.push('release'); } };
					}
				}(),
				upcastPartial<ISessionsProvidersService>({ getProvider: <T extends ISessionsProvider>() => targetProvider as unknown as T }),
				new class extends mock<IWorkspaceTrustRequestService>() {
					override async requestResourcesTrust(options: { uri: URI }): Promise<boolean> { events.push(`requestTrust:${options.uri.toString()}`); return true; }
				}(),
			);
			const workspace = toAgentHostUri(URI.file('/project'), agentHostAuthority(address));
			const draft = provider.createNewSession(workspace, provider.sessionTypes[0].id);
			provider.preferDevContainer(draft.sessionId);
			await waitForSessionConfig(provider, draft, config => config?.values.mode === 'interactive' && provider.isDevContainerEnabled(draft.sessionId));
			provider.setAgent(draft.sessionId, { uri: 'file:///project/.github/agents/reviewer.agent.md', name: 'Reviewer' });
			const replacement: ISession = { ...draft, sessionId: 'container:replacement', providerId: targetProvider.id };
			const request = disposables.add(provider.startNewSessionRequest(draft.sessionId));
			assert.strictEqual(draft.description.get()?.value, 'Starting&nbsp;Dev&nbsp;Container');
			const prepared = await provider.prepareNewSession(draft.sessionId, CancellationToken.None, 'Fix it');
			request.dispose();
			provider.deleteNewSession(draft.sessionId);
			provider.clearConnection();
			await prepared.discard?.();

			const worktreeUri = toAgentHostUri(URI.file('/worktrees/prepared'), agentHostAuthority(address));
			assert.deepStrictEqual({
				replacement: prepared.session.sessionId,
				available: provider.isDevContainerAvailable(draft.sessionId),
				enabled: provider.isDevContainerEnabled(draft.sessionId),
				events,
			}, {
				replacement: replacement.sessionId, available: false, enabled: false,
				events: [
					`requestTrust:${workspace.toString()}`,
					...useWorktree ? ['create:ahp-session:Fix it', `trust:${worktreeUri.toString()}`] : [],
					`connect:${(useWorktree ? worktreeUri : workspace).toString()}`,
					`trust:${targetWorkspace.toString()}`,
					`metadata:${useWorktree ? JSON.stringify({ 'vscode.devContainerWorktree': { version: 1, handle } }) : undefined}`,
					...useWorktree ? [`claim:${handle}`] : [],
					'config:isolation:folder',
					'config:mode:interactive',
					`agent:${targetAgent.uri}`,
					'discard:container:replacement',
					...useWorktree ? [`delete:${handle}`] : [],
					'release',
				],
			});
		});
	}

	suite('Dev Container configuration handoff', () => {
		let source: RemoteAgentHostSessionsProvider;
		let target: RemoteAgentHostSessionsProvider;
		let targetConnection: MockAgentConnection;
		let draft: ISession;
		let replacementCreated: DeferredPromise<ISession>;
		let releases: number;
		let sentConfigs: (Record<string, unknown> | undefined)[];
		let onTargetConfigWrite: (() => Promise<void>) | undefined;

		setup(async () => {
			onTargetConfigWrite = undefined;
			const schema: ResolveSessionConfigResult['schema'] = {
				type: 'object',
				required: ['mode'],
				properties: {
					isolation: { type: 'string', title: 'Isolation', enum: ['folder', 'worktree'] },
					autoApprove: { type: 'string', title: 'Approvals' },
					mode: { type: 'string', title: 'Mode' },
				},
			};
			connection.resolveSessionConfigResult = { schema, values: { isolation: 'folder', autoApprove: 'default', mode: 'plan' } };
			source = createProvider(disposables, connection, { address: 'ssh:source' });
			source.setAuthenticationPending(false);
			targetConnection = new class extends MockAgentConnection {
				override async resolveSessionConfig(params?: Parameters<IAgentConnection['resolveSessionConfig']>[0]): Promise<ResolveSessionConfigResult> {
					if (this.failResolveSessionConfig) {
						throw new Error('resolveSessionConfig unavailable');
					}
					if (params?.config?.isolation === 'folder') {
						await onTargetConfigWrite?.();
					}
					return { schema, values: { isolation: 'worktree', autoApprove: 'autoApprove', ...params?.config } };
				}
			}();
			disposables.add(toDisposable(() => targetConnection.dispose()));
			replacementCreated = new DeferredPromise<ISession>();
			releases = 0;
			sentConfigs = [];
			target = createProvider(disposables, targetConnection, {
				address: 'container:test',
				openSession: true,
				ctor: class extends RemoteAgentHostSessionsProvider {
					override createNewSession(workspace: URI, sessionType: string, options?: ISessionsProviderCreateSessionOptions): ISession {
						const session = super.createNewSession(workspace, sessionType, options);
						void replacementCreated.complete(session);
						return session;
					}
				},
				sendRequest: async (resource, _message, options): Promise<ChatSendResult> => {
					sentConfigs.push(options?.agentHostSessionConfig);
					targetConnection.addSession(createSession(AgentSession.id(resource), { summary: 'Created From Send' }));
					return { kind: 'sent' as const, data: {} as ChatSendResult extends { kind: 'sent'; data: infer D } ? D : never };
				},
			});
			target.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
			source.initializeDevContainerSupport(
				new class extends mock<IDevContainerAgentHostService>() {
					override readonly onDidChangeAvailability = Event.None;
					override async isAvailable(): Promise<boolean> { return true; }
					override async connect() {
						return {
							providerId: target.id,
							workspaceUri: toAgentHostUri(URI.file('/workspaces/project'), agentHostAuthority('container:test')),
							release: async () => { releases++; },
						};
					}
				}(),
				upcastPartial<ISessionsProvidersService>({ getProvider: <T extends ISessionsProvider>() => target as ISessionsProvider as T }),
				new class extends mock<IWorkspaceTrustRequestService>() {
					override async requestResourcesTrust(): Promise<boolean> { return true; }
				}(),
			);
			draft = source.createNewSession(toAgentHostUri(URI.file('/project'), agentHostAuthority('ssh:source')), source.sessionTypes[0].id);
			source.preferDevContainer(draft.sessionId);
			await waitForSessionConfig(source, draft, config => config?.values.isolation === 'folder' && source.isDevContainerEnabled(draft.sessionId));
		});

		for (const authenticationPending of [true, false]) {
			test(`preserves configuration with target authentication pending: ${authenticationPending}`, async () => {
				if (!authenticationPending) {
					target.setAuthenticationPending(false);
				}
				let prepared = false;
				const preparation = source.prepareNewSession(draft.sessionId, CancellationToken.None, 'Run hostname').then(result => {
					prepared = true;
					return result;
				});
				await replacementCreated.p;
				if (authenticationPending) {
					await timeout(0);
					assert.strictEqual(prepared, false);
					target.setAuthenticationPending(false);
				}
				const result = await preparation;
				const chat = await target.createNewChat(result.session.sessionId);
				await target.sendRequest(result.session.sessionId, chat.resource, { query: 'Run hostname' });

				assert.deepStrictEqual(sentConfigs, [{ isolation: 'folder', autoApprove: 'default', mode: 'plan' }]);
			});
		}

		for (const reason of ['cancellation', 'draft disposal']) {
			test(`abandons the handoff on ${reason} while target authentication is pending`, async () => {
				const cancellation = disposables.add(new CancellationTokenSource());
				const preparation = source.prepareNewSession(draft.sessionId, cancellation.token, 'Run hostname');
				const rejected = assert.rejects(preparation, /Canceled/);
				const replacement = await replacementCreated.p;
				if (reason === 'cancellation') {
					cancellation.cancel();
				} else {
					target.deleteNewSession(replacement.sessionId);
				}
				await rejected;

				assert.deepStrictEqual({ releases, config: target.getSessionConfig(replacement.sessionId, replacement.mainChat.get().resource), sentConfigs }, { releases: 1, config: undefined, sentConfigs: [] });
			});
		}

		for (const reason of ['draft disposal', 'disconnect']) {
			test(`abandons the handoff on ${reason} during a configuration write`, async () => {
				const writing = new DeferredPromise<void>();
				const pendingWrite = new DeferredPromise<void>();
				onTargetConfigWrite = async () => {
					await writing.complete();
					await pendingWrite.p;
				};
				target.setAuthenticationPending(false);
				const preparation = source.prepareNewSession(draft.sessionId, CancellationToken.None, 'Run hostname');
				const rejected = assert.rejects(preparation, /Canceled/);
				try {
					const replacement = await replacementCreated.p;
					await writing.p;
					if (reason === 'draft disposal') {
						target.deleteNewSession(replacement.sessionId);
					} else {
						target.clearConnection();
					}
					await rejected;

					assert.deepStrictEqual({ releases, config: target.getSessionConfig(replacement.sessionId, replacement.mainChat.get().resource), sentConfigs }, { releases: 1, config: undefined, sentConfigs: [] });
				} finally {
					await pendingWrite.complete();
				}
			});
		}

		test('rejects the handoff when target configuration resolution fails', async () => {
			targetConnection.failResolveSessionConfig = true;
			const preparation = source.prepareNewSession(draft.sessionId, CancellationToken.None, 'Run hostname');
			const rejected = assert.rejects(preparation, /Could not resolve the Agent Host session configuration/);
			const replacement = await replacementCreated.p;
			target.setAuthenticationPending(false);
			await rejected;

			assert.deepStrictEqual({ releases, config: target.getSessionConfig(replacement.sessionId, replacement.mainChat.get().resource), sentConfigs }, { releases: 1, config: undefined, sentConfigs: [] });
		});
	});

	test('does not prepare a remote Dev Container when source workspace trust is denied', async () => {
		const provider = createProvider(disposables, connection);
		let connects = 0;
		provider.initializeDevContainerSupport(
			new class extends mock<IDevContainerAgentHostService>() {
				override readonly onDidChangeAvailability = Event.None;
				override async isAvailable(): Promise<boolean> { return true; }
				override async connect(): Promise<never> { connects++; throw new Error('Unexpected connection'); }
			}(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IWorkspaceTrustRequestService>() {
				override async requestResourcesTrust(): Promise<boolean> { return false; }
			}(),
		);
		const draft = provider.createNewSession(toAgentHostUri(URI.file('/project'), agentHostAuthority('localhost:4321')), provider.sessionTypes[0].id);
		provider.preferDevContainer(draft.sessionId);
		await timeout(0);

		await assert.rejects(provider.prepareNewSession(draft.sessionId, CancellationToken.None, 'Fix it'), WorkspaceNotTrustedError);
		assert.strictEqual(connects, 0);
	});

	for (const address of ['ssh:test-host', 'tunnel:test-host', 'wsl:Ubuntu']) {
		test(`waits for preferred Dev Container availability before preparing a request on ${address}`, async () => {
			const availability = new DeferredPromise<boolean>();
			const events: string[] = [];
			const provider = createProvider(disposables, connection, { address });
			provider.initializeDevContainerSupport(
				new class extends mock<IDevContainerAgentHostService>() {
					override readonly onDidChangeAvailability = Event.None;
					override isAvailable(): Promise<boolean> { return availability.p; }
				}(),
				new class extends mock<ISessionsProvidersService>() { }(),
				new class extends mock<IWorkspaceTrustRequestService>() {
					override async requestResourcesTrust(): Promise<boolean> {
						events.push('container trust');
						return false;
					}
				}(),
			);
			const draft = provider.createNewSession(toAgentHostUri(URI.file('/project'), agentHostAuthority(address)), provider.sessionTypes[0].id);
			provider.preferDevContainer(draft.sessionId);
			const preparation = provider.prepareNewSession(draft.sessionId, CancellationToken.None, 'Fix it').then(
				() => events.push('host request'),
				error => {
					assert.ok(error instanceof WorkspaceNotTrustedError);
					events.push('trust declined');
				},
			);
			await timeout(0);
			events.push('availability resolved');
			availability.complete(true);
			await preparation;

			assert.deepStrictEqual(events, ['availability resolved', 'container trust', 'trust declined']);
		});
	}

	test('cancels preparation while preferred Dev Container availability is pending', async () => {
		const availability = new DeferredPromise<boolean>();
		const cancellation = disposables.add(new CancellationTokenSource());
		const provider = createProvider(disposables, connection);
		provider.initializeDevContainerSupport(
			new class extends mock<IDevContainerAgentHostService>() {
				override readonly onDidChangeAvailability = Event.None;
				override isAvailable(): Promise<boolean> { return availability.p; }
			}(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IWorkspaceTrustRequestService>() { }(),
		);
		const draft = provider.createNewSession(toAgentHostUri(URI.file('/project'), agentHostAuthority('localhost:4321')), provider.sessionTypes[0].id);
		provider.preferDevContainer(draft.sessionId);
		const preparation = provider.prepareNewSession(draft.sessionId, cancellation.token, 'Fix it');
		cancellation.cancel();

		await assert.rejects(preparation, /Canceled/);
		availability.complete(false);
	});

	test('releases a remote Dev Container when cancellation arrives during connection', async () => {
		connection.resolveSessionConfigResult = { schema: { type: 'object', properties: {} }, values: { isolation: 'folder' } };
		const provider = createProvider(disposables, connection);
		const cancellation = disposables.add(new CancellationTokenSource());
		let releases = 0;
		provider.initializeDevContainerSupport(
			new class extends mock<IDevContainerAgentHostService>() {
				override readonly onDidChangeAvailability = Event.None;
				override async isAvailable(): Promise<boolean> { return true; }
				override async connect() {
					cancellation.cancel();
					return { providerId: 'container', workspaceUri: URI.file('/workspace'), release: async () => { releases++; } };
				}
			}(),
			new class extends mock<ISessionsProvidersService>() { }(),
			new class extends mock<IWorkspaceTrustRequestService>() {
				override async requestResourcesTrust(): Promise<boolean> { return true; }
			}(),
		);
		const draft = provider.createNewSession(toAgentHostUri(URI.file('/project'), agentHostAuthority('localhost:4321')), provider.sessionTypes[0].id);
		provider.preferDevContainer(draft.sessionId);
		await timeout(0);

		await assert.rejects(provider.prepareNewSession(draft.sessionId, cancellation.token, 'Fix it'), /Canceled/);
		assert.strictEqual(releases, 1);
	});

	test('delegates Dev Container worktree lifecycle by handle from session metadata', async () => {
		const handle = '00000000-0000-4000-8000-000000000001';
		const metadata = { 'vscode.devContainerWorktree': { version: 1, handle } };
		const delegated: string[] = [];
		const localAgentHostService = new class extends mock<IAgentHostService>() {
			override async setDetachedWorktreeArchived(actualHandle: string, archived: boolean): Promise<void> {
				delegated.push(`${archived ? 'archive' : 'unarchive'}:${actualHandle}`);
			}
			override async deleteDetachedWorktree(actualHandle: string): Promise<void> {
				delegated.push(`delete:${actualHandle}`);
			}
		}();
		const provider = createProvider(disposables, connection, { localAgentHostService });
		fireSessionAdded(connection, 'dev-container-worktree', { title: 'Dev Container Worktree', metadata });
		const session = provider.getSessions().find(candidate => candidate.title.get() === 'Dev Container Worktree');
		assert.ok(session);
		await provider.deleteSession(session.sessionId);

		const unarchiveConnection = new MockAgentConnection();
		const unarchiveProvider = createProvider(disposables, unarchiveConnection, { localAgentHostService });
		await timeout(0);
		fireSessionAdded(unarchiveConnection, 'dev-container-worktree-unarchive', { title: 'Dev Container Worktree Unarchive', metadata });
		const sessionToUnarchive = unarchiveProvider.getSessions().find(candidate => candidate.title.get() === 'Dev Container Worktree Unarchive');
		assert.ok(sessionToUnarchive);
		await unarchiveProvider.unarchiveSession(sessionToUnarchive.sessionId);

		const archiveConnection = new MockAgentConnection();
		archiveConnection.echoDispatchedActions = true;
		archiveConnection.addSession(createSession('dev-container-worktree-archive', { summary: 'Dev Container Worktree Archive', _meta: metadata }));
		const archiveState: { provider?: RemoteAgentHostSessionsProvider } = {};
		const archiveProvider = createProvider(disposables, archiveConnection, {
			localAgentHostService,
			devContainerSourceWorkspace: URI.file('/worktree'),
			devContainerLifecycle: {
				connect: async () => {
					delegated.push('connect-container');
					archiveState.provider!.setConnection(archiveConnection);
				},
				stop: async () => { delegated.push('stop-container'); return true; },
				remove: async () => { delegated.push('remove-container'); return true; },
			},
		});
		archiveState.provider = archiveProvider;
		fireSessionAdded(archiveConnection, 'dev-container-worktree-archive', { title: 'Dev Container Worktree Archive', metadata });
		const sessionToArchive = archiveProvider.getSessions().find(candidate => candidate.title.get() === 'Dev Container Worktree Archive');
		assert.ok(sessionToArchive);
		archiveProvider.clearConnection();
		await archiveProvider.archiveSession(sessionToArchive.sessionId);

		assert.deepStrictEqual(delegated, [
			`delete:${handle}`,
			`unarchive:${handle}`,
			'connect-container',
			'stop-container',
			`archive:${handle}`,
		]);
	});

	test('a failed Dev Container worktree archive at commit does not fail the new session', async () => {
		const localAgentHostService = new class extends mock<IAgentHostService>() {
			override async setDetachedWorktreeArchived(): Promise<void> {
				throw new Error('Archiving prepared worktrees is not supported.');
			}
		}();
		const provider = createProvider(disposables, connection, { localAgentHostService, openSession: true });
		const metadata = { 'vscode.devContainerWorktree': { version: 1, handle: '00000000-0000-4000-8000-000000000001' } };
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id, { metadata });
		const chat = await provider.createNewChat(session.sessionId);
		const draftAdvertised = new DeferredPromise<void>();
		disposables.add(provider.onDidChangeSessions(e => {
			if (e.added.includes(session)) {
				draftAdvertised.complete();
			}
		}));
		const request = provider.sendRequest(session.sessionId, chat.resource, { query: 'hello' });
		await draftAdvertised.p;

		await provider.archiveSession(session.sessionId);
		fireSessionAdded(connection, AgentSession.id(session.resource), { metadata });
		const committed = await request;

		assert.deepStrictEqual({ resource: committed.resource.toString(), isArchived: committed.isArchived.get() }, { resource: session.resource.toString(), isArchived: false });
	});

	test('unarchiving a new session while its Dev Container worktree archive is pending is not undone', async () => {
		const archiveStarted = new DeferredPromise<void>();
		const releaseArchive = new DeferredPromise<void>();
		const delegated: boolean[] = [];
		const localAgentHostService = new class extends mock<IAgentHostService>() {
			override async setDetachedWorktreeArchived(_handle: string, archived: boolean): Promise<void> {
				delegated.push(archived);
				if (archived) {
					archiveStarted.complete();
					await releaseArchive.p;
				}
			}
		}();
		const provider = createProvider(disposables, connection, { localAgentHostService, openSession: true });
		const metadata = { 'vscode.devContainerWorktree': { version: 1, handle: '00000000-0000-4000-8000-000000000001' } };
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id, { metadata });
		const chat = await provider.createNewChat(session.sessionId);
		const draftAdvertised = new DeferredPromise<void>();
		disposables.add(provider.onDidChangeSessions(e => {
			if (e.added.includes(session)) {
				draftAdvertised.complete();
			}
		}));
		const request = provider.sendRequest(session.sessionId, chat.resource, { query: 'hello' });
		await draftAdvertised.p;

		await provider.archiveSession(session.sessionId);
		fireSessionAdded(connection, AgentSession.id(session.resource), { metadata });
		await archiveStarted.p;
		const unarchive = provider.unarchiveSession(session.sessionId);
		releaseArchive.complete();
		const [committed] = await Promise.all([request, unarchive]);

		assert.deepStrictEqual({
			delegated,
			dispatched: connection.dispatchedActions.flatMap(dispatched => dispatched.action.type === ActionType.SessionIsArchivedChanged ? [dispatched.action.isArchived] : []),
			isArchived: committed.isArchived.get(),
		}, {
			delegated: [true, false],
			dispatched: [true, false],
			isArchived: false,
		});
	});

	for (const seconds of [1, 10, 65]) {
		test(`stops a Dev Container after the configured ${seconds} seconds of inactivity`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			let stops = 0;
			const configurationService = new TestConfigurationService({ [DevContainerIdleTimeoutSettingId]: seconds });
			createProvider(disposables, connection, {
				configurationService,
				devContainerLifecycle: {
					connect: async () => { },
					stop: async () => { stops++; return true; },
					remove: async () => true,
				},
			});
			await timeout(seconds * 1000 - 1);
			const stopsBeforeDeadline = stops;
			await timeout(1);
			assert.deepStrictEqual({ stopsBeforeDeadline, stops }, { stopsBeforeDeadline: 0, stops: 1 });
		}));
	}

	test('applies idle timeout changes immediately and restarts the inactivity grace period', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const configurationService = new TestConfigurationService({ [DevContainerIdleTimeoutSettingId]: 300 });
		let stops = 0;
		createProvider(disposables, connection, {
			configurationService,
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { stops++; return true; },
				remove: async () => true,
			},
		});
		const setIdleTimeout = async (seconds: number) => {
			await configurationService.setUserConfiguration(DevContainerIdleTimeoutSettingId, seconds);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: key => key === DevContainerIdleTimeoutSettingId,
				affectedKeys: new Set([DevContainerIdleTimeoutSettingId]),
				change: { keys: [DevContainerIdleTimeoutSettingId], overrides: [] },
				source: ConfigurationTarget.USER,
			});
		};
		await timeout(4 * 60 * 1000);
		await setIdleTimeout(0);
		await timeout(10 * 60 * 1000);
		const stopsWhileDisabled = stops;
		await setIdleTimeout(10);
		await timeout(9000);
		await setIdleTimeout(20);
		await timeout(11000);
		const stopsAfterExtendingTimeout = stops;
		await setIdleTimeout(2);
		await timeout(1999);
		const stopsBeforeDeadline = stops;
		await timeout(1);
		assert.deepStrictEqual({ stopsWhileDisabled, stopsAfterExtendingTimeout, stopsBeforeDeadline, stops }, {
			stopsWhileDisabled: 0, stopsAfterExtendingTimeout: 0, stopsBeforeDeadline: 0, stops: 1,
		});
	}));

	for (const action of ['archive', 'delete'] as const) {
		test(`an idle timeout of zero disables automatic shutdown but preserves explicit ${action}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			connection.echoDispatchedActions = true;
			connection.addSession(createSession('disabled-idle', { status: ProtocolSessionStatus.Idle }));
			const operations: string[] = [];
			const provider = createProvider(disposables, connection, {
				configurationService: new TestConfigurationService({ [DevContainerIdleTimeoutSettingId]: 0 }),
				devContainerLifecycle: {
					connect: async () => { },
					stop: async reason => { operations.push(`stop:${reason}`); return true; },
					remove: async reason => { operations.push(`remove:${reason}`); return true; },
				},
			});
			await timeout(10 * 60 * 1000);
			const operationsWhileIdle = [...operations];
			const session = provider.getSessions()[0];
			if (action === 'archive') {
				await provider.archiveSession(session.sessionId);
			} else {
				await provider.deleteSession(session.sessionId);
			}
			assert.deepStrictEqual({ operationsWhileIdle, operations }, { operationsWhileIdle: [], operations: [action === 'archive' ? 'stop:archive' : 'remove:delete'] });
		}));
	}

	for (const action of ['archive', 'delete'] as const) {
		for (const hasInput of [false, true]) {
			test(`${action} ${hasInput ? 'preserves' : action === 'archive' ? 'stops' : 'removes'} a container when the replacement composer ${hasInput ? 'has input' : 'is empty'}`, async () => {
				connection.echoDispatchedActions = true;
				connection.addSession(createSession('finished-session'));
				const composerService = disposables.add(new NewSessionComposerService());
				const teardowns: string[] = [];
				const provider = createProvider(disposables, connection, {
					composerService,
					devContainerLifecycle: {
						connect: async () => { },
						stop: async () => { teardowns.push('stop'); return true; },
						remove: async () => { teardowns.push('remove'); return true; },
					},
				});
				await timeout(0);
				const session = provider.getSessions()[0];
				let replacement: ISession | undefined;
				const openReplacement = () => {
					if (replacement) {
						return;
					}
					replacement = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
					disposables.add(composerService.registerComposer({
						sessionResource: constObservable(replacement.resource),
						hasInput,
						animatePrompt: async () => false,
						showPromptOptions: () => false,
					}));
				};
				if (action === 'archive') {
					disposables.add(autorun(reader => {
						if (session.isArchived.read(reader)) {
							openReplacement();
						}
					}));
					await provider.archiveSession(session.sessionId);
				} else {
					disposables.add(provider.onDidChangeSessions(event => {
						if (event.removed.some(removed => removed.sessionId === session.sessionId)) {
							openReplacement();
						}
					}));
					await provider.deleteSession(session.sessionId);
				}
				assert.deepStrictEqual({ replacementCreated: !!replacement, teardowns }, { replacementCreated: true, teardowns: hasInput ? [] : [action === 'archive' ? 'stop' : 'remove'] });
			});
		}
	}

	test('clearing actual draft input starts the idle countdown without deleting the composer', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const composerService = disposables.add(new NewSessionComposerService());
		const changed = disposables.add(new Emitter<void>());
		let hasInput = false;
		let stops = 0;
		const provider = createProvider(disposables, connection, {
			composerService,
			configurationService: new TestConfigurationService({ [DevContainerIdleTimeoutSettingId]: 10 }),
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { stops++; return true; },
				remove: async () => true,
			},
		});
		const draft = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
		disposables.add(composerService.registerComposer({
			sessionResource: constObservable(draft.resource),
			get hasInput() { return hasInput; },
			onDidChangeInput: changed.event,
			animatePrompt: async () => false,
			showPromptOptions: () => false,
		}));
		await timeout(9000);
		hasInput = true;
		changed.fire();
		await timeout(20000);
		const stopsWithInput = stops;
		hasInput = false;
		changed.fire();
		await timeout(9999);
		const stopsBeforeDeadline = stops;
		await timeout(1);
		assert.deepStrictEqual({ stopsWithInput, stopsBeforeDeadline, stops }, { stopsWithInput: 0, stopsBeforeDeadline: 0, stops: 1 });
	}));

	test('first-send preparation keeps an empty composer from stopping the container', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		let stops = 0;
		const provider = createProvider(disposables, connection, {
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { stops++; return true; },
				remove: async () => true,
			},
		});
		const draft = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
		const preparation = disposables.add(provider.startNewSessionRequest(draft.sessionId));
		await timeout(6 * 60 * 1000);
		const stopsDuringPreparation = stops;
		preparation.dispose();
		await timeout(7 * 60 * 1000);
		assert.deepStrictEqual({ stopsDuringPreparation, stops }, { stopsDuringPreparation: 0, stops: 1 });
	}));

	test('stops a Dev Container after all sessions have been idle for five minutes', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const lifecycleCalls: string[] = [];
		const logs: string[] = [];
		const logService = new class extends NullLogService {
			override trace(message: string): void { logs.push(`trace: ${message}`); }
			override info(message: string): void { logs.push(`info: ${message}`); }
		}();
		const provider = createProvider(disposables, connection, {
			logService,
			devContainerLifecycle: {
				connect: async () => { lifecycleCalls.push('connect'); },
				stop: async reason => {
					lifecycleCalls.push(`stop:${reason}`);
					return true;
				},
				remove: async reason => { lifecycleCalls.push(`remove:${reason}`); return true; },
			},
		});
		await timeout(0);
		connection.addSession({ ...createSession('idle-container'), status: ProtocolSessionStatus.InProgress });
		connection.addSession({ ...createSession('still-active-container'), status: ProtocolSessionStatus.InProgress });
		fireSessionAdded(connection, 'idle-container', { status: ProtocolSessionStatus.InProgress });
		fireSessionAdded(connection, 'still-active-container', { status: ProtocolSessionStatus.InProgress });
		const session = provider.getSessions()[0];
		assert.ok(session);

		connection.addSession({ ...createSession('idle-container'), status: ProtocolSessionStatus.Idle });
		fireSessionSummaryChanged(connection, 'idle-container', ProtocolSessionStatus.Idle);
		await timeout(5 * 60 * 1000);
		assert.deepStrictEqual(lifecycleCalls, []);
		connection.addSession({ ...createSession('still-active-container'), status: ProtocolSessionStatus.Idle });
		fireSessionSummaryChanged(connection, 'still-active-container', ProtocolSessionStatus.Idle);
		await timeout(2 * 60 * 1000);
		fireSessionSummaryChanged(connection, 'still-active-container', ProtocolSessionStatus.Idle);
		await timeout(3 * 60 * 1000 - 1);
		const callsBeforeDeadline = [...lifecycleCalls];
		await timeout(1);

		assert.deepStrictEqual({
			callsBeforeDeadline,
			lifecycleCalls,
			status: session.status.get(),
			statuses: provider.getSessions().map(candidate => candidate.status.get()),
			logs: logs.filter(line => line.includes('Dev Container')),
		}, {
			callsBeforeDeadline: [],
			lifecycleCalls: ['stop:idle'],
			status: SessionStatus.Completed,
			statuses: [SessionStatus.Completed, SessionStatus.Completed],
			logs: [
				`trace: [${provider.id}] Dev Container is idle; stopping it after 300s without an active session.`,
				`trace: [${provider.id}] Dev Container is idle; stopping it after 300s without an active session.`,
				`info: [${provider.id}] Stopping the Dev Container after 300s without an active session (idle timeout 300s).`,
			],
		});
	}));

	test('postpones the Dev Container idle stop while input is typed in one of its sessions', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('typed-container', { status: ProtocolSessionStatus.Idle }));
		const typedInSession = disposables.add(new Emitter<void>());
		const focusedWidget = disposables.add(new Emitter<IChatWidget | undefined>());
		const start = Date.now();
		const stopSeconds: number[] = [];
		const provider = createProvider(disposables, connection, {
			chatWidgetService: { lastFocusedWidget: undefined, onDidChangeFocusedWidget: focusedWidget.event },
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { stopSeconds.push((Date.now() - start) / 1000); return true; },
				remove: async () => true,
			},
		});
		await timeout(0);
		focusedWidget.fire(createTypingChatWidget(typedInSession.event, provider.getSessions()[0].mainChat.get().resource));
		await timeout(270 * 1000);
		typedInSession.fire();
		await timeout(300 * 1000 - 1);
		const stopsBeforeDeadline = [...stopSeconds];
		await timeout(1);

		assert.deepStrictEqual({ stopsBeforeDeadline, stopSeconds }, {
			stopsBeforeDeadline: [],
			stopSeconds: [570],
		});
	}));

	test('restarts the Dev Container idle countdown after an unsent draft is removed', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const lifecycleCalls: string[] = [];
		const composerService = disposables.add(new NewSessionComposerService());
		const provider = createProvider(disposables, connection, {
			composerService,
			devContainerLifecycle: {
				connect: async () => { lifecycleCalls.push('connect'); },
				stop: async () => { lifecycleCalls.push('stop'); return true; },
				remove: async () => { lifecycleCalls.push('remove'); return true; },
			},
		});
		await timeout(0);
		connection.addSession({ ...createSession('idle-with-draft'), status: ProtocolSessionStatus.InProgress });
		fireSessionAdded(connection, 'idle-with-draft', { status: ProtocolSessionStatus.InProgress });
		connection.addSession({ ...createSession('idle-with-draft'), status: ProtocolSessionStatus.Idle });
		fireSessionSummaryChanged(connection, 'idle-with-draft', ProtocolSessionStatus.Idle);
		await timeout(4 * 60 * 1000);
		const draft = provider.createNewSession(
			URI.parse('vscode-agent-host://localhost__4321/home/user/project'),
			provider.sessionTypes[0].id,
		);
		disposables.add(composerService.registerComposer({
			sessionResource: constObservable(draft.resource),
			hasInput: true,
			animatePrompt: async () => false,
			showPromptOptions: () => false,
		}));
		await timeout(5 * 60 * 1000);

		assert.deepStrictEqual(lifecycleCalls, []);
		provider.deleteNewSession(draft.sessionId);
		await timeout(5 * 60 * 1000 - 1);
		const callsBeforeDeadline = [...lifecycleCalls];
		await timeout(1);

		assert.deepStrictEqual({ callsBeforeDeadline, lifecycleCalls }, {
			callsBeforeDeadline: [],
			lifecycleCalls: ['stop'],
		});
	}));

	for (const activeStatus of [ProtocolSessionStatus.InProgress, ProtocolSessionStatus.InputNeeded]) {
		test(`restarts the Dev Container idle countdown after activity (${activeStatus})`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const lifecycleCalls: string[] = [];
			createProvider(disposables, connection, {
				devContainerLifecycle: {
					connect: async () => { lifecycleCalls.push('connect'); },
					stop: async () => { lifecycleCalls.push('stop'); return true; },
					remove: async () => { lifecycleCalls.push('remove'); return true; },
				},
			});
			await timeout(0);
			connection.addSession(createSession('resumed-container', { status: ProtocolSessionStatus.Idle }));
			fireSessionAdded(connection, 'resumed-container', { status: ProtocolSessionStatus.Idle });
			await timeout(4 * 60 * 1000);
			fireSessionSummaryChanged(connection, 'resumed-container', activeStatus);
			await timeout(30 * 1000);
			const callsWhileActive = [...lifecycleCalls];
			fireSessionSummaryChanged(connection, 'resumed-container', ProtocolSessionStatus.Idle);
			await timeout(5 * 60 * 1000 - 1);
			const callsBeforeDeadline = [...lifecycleCalls];
			await timeout(1);
			const callsAtDeadline = [...lifecycleCalls];
			await timeout(30 * 1000);

			assert.deepStrictEqual({ callsWhileActive, callsBeforeDeadline, callsAtDeadline, lifecycleCalls }, {
				callsWhileActive: [],
				callsBeforeDeadline: [],
				callsAtDeadline: ['stop'],
				lifecycleCalls: ['stop'],
			});
		}));
	}

	for (const action of ['disconnect', 'dispose', 'archive', 'delete'] as const) {
		test(`cancels the Dev Container idle countdown on ${action}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			connection.echoDispatchedActions = true;
			connection.addSession(createSession('cleanup-container', { status: ProtocolSessionStatus.Idle }));
			const lifecycleCalls: string[] = [];
			const provider = createProvider(disposables, connection, {
				devContainerLifecycle: {
					connect: async () => { lifecycleCalls.push('connect'); },
					stop: async () => { lifecycleCalls.push('stop'); return true; },
					remove: async () => { lifecycleCalls.push('remove'); return true; },
				},
			});
			await timeout(4 * 60 * 1000);
			const session = provider.getSessions()[0];
			switch (action) {
				case 'disconnect':
					provider.clearConnection();
					break;
				case 'dispose':
					provider.dispose();
					break;
				case 'archive':
					await provider.archiveSession(session.sessionId);
					break;
				case 'delete':
					await provider.deleteSession(session.sessionId);
					break;
			}
			const callsAfterAction = [...lifecycleCalls];
			await timeout(5 * 60 * 1000);

			const expectedCalls = action === 'archive' ? ['stop'] : action === 'delete' ? ['remove'] : [];
			assert.deepStrictEqual({ callsAfterAction, lifecycleCalls }, {
				callsAfterAction: expectedCalls,
				lifecycleCalls: expectedCalls,
			});
		}));
	}

	test('starts a fresh Dev Container idle countdown after unarchiving', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.echoDispatchedActions = true;
		connection.addSession(createSession('unarchived-container', { status: ProtocolSessionStatus.Idle }));
		const lifecycleCalls: string[] = [];
		const provider = createProvider(disposables, connection, {
			devContainerLifecycle: {
				connect: async () => {
					lifecycleCalls.push('connect');
					provider.setConnection(connection);
				},
				stop: async () => { lifecycleCalls.push('stop'); return true; },
				remove: async () => { lifecycleCalls.push('remove'); return true; },
			},
		});
		await timeout(0);
		const session = provider.getSessions()[0];
		await provider.archiveSession(session.sessionId);
		provider.clearConnection();
		await provider.unarchiveSession(session.sessionId);
		await timeout(5 * 60 * 1000 - 1);
		const callsBeforeDeadline = [...lifecycleCalls];
		await timeout(1);

		assert.deepStrictEqual({ callsBeforeDeadline, lifecycleCalls }, {
			callsBeforeDeadline: ['stop', 'connect'],
			lifecycleCalls: ['stop', 'connect', 'stop'],
		});
	}));

	test('persists and restores a missing local Dev Container session without starting the container', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		const options = {
			storageService, fileService, devContainerSourceWorkspace: URI.file('/removed'),
			devContainerLifecycle: {
				connect: async () => assert.fail('unexpected connect'),
				stop: async () => assert.fail('unexpected stop'),
				remove: async () => assert.fail('unexpected remove'),
			},
		};
		connection.addSession(createSession('missing', { summary: 'Missing', status: ProtocolSessionStatus.Idle }));
		connection.addSession(createSession('sibling', { summary: 'Sibling', status: ProtocolSessionStatus.Idle }));
		const provider = createProvider(disposables, connection, options);
		await timeout(0);
		provider.clearConnection();
		const sessionId = provider.getSessions().find(s => s.title.get() === 'Missing')!.sessionId;
		await provider.archiveSession(sessionId);
		await storageService.flush();
		provider.dispose();

		const restored = createProvider(disposables, connection, { ...options, noConnection: true });
		const states = () => Object.fromEntries(restored.getSessions().map(s => [s.title.get(), s.isArchived.get()]));
		const afterReload = states();
		await restored.unarchiveSession(sessionId);
		const afterRestore = states();
		await restored.archiveSession(sessionId);
		restored.setConnection(connection);
		await timeout(0);

		assert.deepStrictEqual({ afterReload, afterRestore, afterReconnect: states() }, {
			afterReload: { Missing: true, Sibling: false },
			afterRestore: { Missing: false, Sibling: false },
			afterReconnect: { Missing: false, Sibling: false },
		});
	});

	/** A provider whose Dev Container has a configuration, which is stopped after listing the given sessions. */
	async function createStoppedDevContainerProvider(sessions: readonly string[], storageService: IStorageService = disposables.add(new InMemoryStorageService()), config = '.devcontainer/devcontainer.json') {
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.file(`/project/${config}`), VSBuffer.fromString('{}'));
		const options = {
			storageService, fileService, devContainerSourceWorkspace: URI.file('/project'),
			devContainerLifecycle: {
				connect: async () => assert.fail('unexpected connect'),
				stop: async () => assert.fail('unexpected stop'),
				remove: async () => assert.fail('unexpected remove'),
			},
		};
		for (const session of sessions) {
			connection.addSession(createSession(session, { summary: session, status: ProtocolSessionStatus.Idle }));
		}
		const provider = createProvider(disposables, connection, options);
		await timeout(0);
		provider.clearConnection();
		const sessionId = (title: string) => provider.getSessions().find(s => s.title.get() === title)!.sessionId;
		return { provider, options, sessionId };
	}

	function archiveStates(provider: RemoteAgentHostSessionsProvider): Record<string, string> {
		return Object.fromEntries(provider.getSessions().map(s => [s.title.get(), `archived=${s.isArchived.get()} pending=${s.archivePending?.get() ?? false}`]));
	}

	function archiveToggles(): string[] {
		return connection.dispatchedActions.flatMap(entry => entry.action.type === ActionType.SessionIsArchivedChanged ? [`${AgentSession.id(URI.parse(entry.channel))} ${entry.action.isArchived}`] : []);
	}

	for (const config of ['.devcontainer/devcontainer.json', '.devcontainer.json']) {
		test(`marks a session done without starting its stopped Dev Container (${config}), and records it on the host once the container runs, also after a reload`, async () => {
			const storageService = disposables.add(new InMemoryStorageService());
			const { provider, options, sessionId } = await createStoppedDevContainerProvider(['done', 'open'], storageService, config);
			await provider.archiveSession(sessionId('done'));
			const afterDone = archiveStates(provider);
			await storageService.flush();
			provider.dispose();

			const reloaded = createProvider(disposables, connection, { ...options, noConnection: true });
			const afterReload = archiveStates(reloaded);
			connection.echoDispatchedActions = true;
			reloaded.setConnection(connection);
			await timeout(0);
			const afterContainerRuns = archiveStates(reloaded);
			await storageService.flush();
			reloaded.dispose();
			const afterSecondReload = archiveStates(createProvider(disposables, connection, { ...options, noConnection: true }));

			assert.deepStrictEqual({ afterDone, afterReload, afterContainerRuns, afterSecondReload, toggles: archiveToggles() }, {
				afterDone: { done: 'archived=true pending=true', open: 'archived=false pending=false' },
				afterReload: { done: 'archived=true pending=true', open: 'archived=false pending=false' },
				afterContainerRuns: { done: 'archived=true pending=false', open: 'archived=false pending=false' },
				afterSecondReload: { done: 'archived=true pending=false', open: 'archived=false pending=false' },
				toggles: ['done true'],
			});
		});
	}

	test('restores a session marked done while its Dev Container was stopped without starting it or changing its host', async () => {
		const { provider, sessionId } = await createStoppedDevContainerProvider(['restored']);
		await provider.archiveSession(sessionId('restored'));
		await provider.unarchiveSession(sessionId('restored'));
		const afterRestore = archiveStates(provider);
		connection.echoDispatchedActions = true;
		provider.setConnection(connection);
		await timeout(0);

		assert.deepStrictEqual({ afterRestore, afterContainerRuns: archiveStates(provider), toggles: archiveToggles() }, {
			afterRestore: { restored: 'archived=false pending=false' },
			afterContainerRuns: { restored: 'archived=false pending=false' },
			toggles: [],
		});
	});

	test('restores a session on its host when it may have recorded the deferred archive without confirming it, also after a reload', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const { provider, options, sessionId } = await createStoppedDevContainerProvider(['unconfirmed'], storageService);
		const id = sessionId('unconfirmed');
		await provider.archiveSession(id);
		// The host has the session loaded, but does not confirm the archive.
		connection.setSessionState('unconfirmed', 'copilotcli', {
			provider: 'copilotcli', title: 'unconfirmed', status: ProtocolSessionStatus.Idle, lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [],
		});
		provider.setConnection(connection);
		await timeout(10 * 1000);
		const afterTimeout = archiveStates(provider);
		await storageService.flush();
		provider.dispose();

		const reloaded = createProvider(disposables, connection, { ...options, noConnection: true });
		// Restore starts the container to unarchive on the host, which fails here.
		await assert.rejects(reloaded.unarchiveSession(id), /unexpected/);
		const afterFailedRestore = archiveStates(reloaded);
		connection.echoDispatchedActions = true;
		reloaded.setConnection(connection);
		await timeout(0);
		await reloaded.unarchiveSession(id);

		assert.deepStrictEqual({ afterTimeout, afterFailedRestore, afterRestore: archiveStates(reloaded), toggles: archiveToggles() }, {
			afterTimeout: { unconfirmed: 'archived=true pending=true' },
			afterFailedRestore: { unconfirmed: 'archived=true pending=true' },
			afterRestore: { unconfirmed: 'archived=false pending=false' },
			toggles: ['unconfirmed true', 'unconfirmed true', 'unconfirmed false'],
		});
	}));

	for (const failure of ['rejected', 'timedOut'] as const) {
		test(`keeps a possibly recorded deferred archive pending when the host's unarchive for Restore is ${failure}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const { provider, sessionId } = await createStoppedDevContainerProvider(['failedRestore', 'open']);
			const id = sessionId('failedRestore');
			await provider.archiveSession(id);
			// The host has the session loaded, but does not confirm the archive.
			connection.setSessionState('failedRestore', 'copilotcli', {
				provider: 'copilotcli', title: 'failedRestore', status: ProtocolSessionStatus.Idle, lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [],
			});
			provider.setConnection(connection);
			await timeout(10 * 1000);
			const session = provider.getSessions().find(s => s.sessionId === id)!;
			const history: string[] = [];
			disposables.add(autorun(reader => {
				const state = `archived=${session.isArchived.read(reader)} pending=${session.archivePending?.read(reader) ?? false}`;
				if (history.at(-1) !== state) {
					history.push(state);
				}
			}));
			if (failure === 'rejected') {
				connection.echoDispatchedActions = true;
				connection.dispatchedActionRejectionReason = 'busy';
			}

			await assert.rejects(provider.unarchiveSession(id), failure === 'rejected' ? /busy/ : /Timed out/);

			assert.deepStrictEqual({ history, toggles: archiveToggles() }, {
				// Consumers that discard a done session's state never see a confirmed archive.
				history: ['archived=true pending=true', 'archived=false pending=false', 'archived=true pending=true'],
				toggles: ['failedRestore true', 'failedRestore false'],
			});
		}));
	}

	test('shows a session marked done while its Dev Container was stopped as done when the summary cache left it out', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const { provider, options, sessionId } = await createStoppedDevContainerProvider(['uncached'], storageService);
		await provider.archiveSession(sessionId('uncached'));
		await storageService.flush();
		provider.dispose();
		// The summary cache keeps only the most recently modified sessions.
		for (const key of storageService.keys(StorageScope.APPLICATION, StorageTarget.USER)) {
			storageService.remove(key, StorageScope.APPLICATION);
		}

		const reloaded = createProvider(disposables, connection, { ...options, noConnection: true });
		const listed: string[] = [];
		disposables.add(reloaded.onDidChangeSessions(event => listed.push(...event.added.map(s => `archived=${s.isArchived.get()} pending=${s.archivePending?.get() ?? false}`))));
		const afterReload = archiveStates(reloaded);
		connection.echoDispatchedActions = true;
		reloaded.setConnection(connection);
		await timeout(0);

		assert.deepStrictEqual({ afterReload, listed, afterContainerRuns: archiveStates(reloaded) }, {
			afterReload: {},
			listed: ['archived=true pending=true'],
			afterContainerRuns: { uncached: 'archived=true pending=false' },
		});
	});

	test('keeps a session marked done while its Dev Container was stopped pending until the host confirms it, and retries after a rejection when the container runs again', async () => {
		const { provider, sessionId } = await createStoppedDevContainerProvider(['retried']);
		await provider.archiveSession(sessionId('retried'));
		const session = provider.getSessions()[0];
		const history: string[] = [];
		disposables.add(autorun(reader => {
			const state = `archived=${session.isArchived.read(reader)} pending=${session.archivePending?.read(reader) ?? false}`;
			if (history.at(-1) !== state) {
				history.push(state);
			}
		}));
		connection.echoDispatchedActions = true;
		connection.dispatchedActionRejectionReason = 'busy';
		provider.setConnection(connection);
		await timeout(0);
		const afterRejection = [...history];
		connection.dispatchedActionRejectionReason = undefined;
		provider.clearConnection();
		provider.setConnection(connection);
		await timeout(0);

		assert.deepStrictEqual({ afterRejection, history, toggles: archiveToggles() }, {
			// Consumers that discard a done session's state only see the archive once the host confirmed it.
			afterRejection: ['archived=true pending=true'],
			history: ['archived=true pending=true', 'archived=true pending=false'],
			toggles: ['retried true', 'retried true'],
		});
	});

	test('does not mistake an inaccessible Dev Container configuration for a missing one', async () => {
		const provider = createProvider(disposables, connection, {
			fileService: upcastPartial<IFileService>({ stat: async () => { throw new Error('Access denied'); } }),
			devContainerSourceWorkspace: URI.file('/project'),
			devContainerLifecycle: {
				connect: async () => assert.fail('unexpected connect'),
				stop: async () => assert.fail('unexpected stop'),
				remove: async () => assert.fail('unexpected remove'),
			},
		});
		fireSessionAdded(connection, 'inaccessible');
		provider.clearConnection();
		const session = provider.getSessions()[0];
		await assert.rejects(provider.archiveSession(session.sessionId), /Access denied/);
		assert.strictEqual(session.isArchived.get(), false);
	});

	test('keeps archived session state by stopping instead of removing the Dev Container', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.echoDispatchedActions = true;
		connection.addSession(createSession('archived-first', { summary: 'Archived First', status: ProtocolSessionStatus.Idle }));
		connection.addSession(createSession('archived-second', { summary: 'Archived Second', status: ProtocolSessionStatus.Idle }));
		const lifecycleCalls: string[] = [];
		const provider = createProvider(disposables, connection, {
			configurationService: new TestConfigurationService({ [DevContainerIdleTimeoutSettingId]: 0 }),
			devContainerLifecycle: {
				connect: async () => { lifecycleCalls.push('connect'); },
				stop: async () => { lifecycleCalls.push('stop'); return true; },
				remove: async () => { lifecycleCalls.push('remove'); return true; },
			},
		});
		fireSessionAdded(connection, 'archived-first', { title: 'Archived First' });
		fireSessionAdded(connection, 'archived-second', { title: 'Archived Second' });
		const first = provider.getSessions().find(candidate => candidate.title.get() === 'Archived First');
		const second = provider.getSessions().find(candidate => candidate.title.get() === 'Archived Second');
		assert.ok(first && second);

		await provider.archiveSession(first.sessionId);
		const afterFirstArchive = [...lifecycleCalls];
		await provider.archiveSession(second.sessionId);
		const afterLastArchive = [...lifecycleCalls];
		await provider.deleteSession(first.sessionId);
		const afterDeletingWhileArchivedRemain = [...lifecycleCalls];
		await provider.deleteSession(second.sessionId);

		assert.deepStrictEqual({ afterFirstArchive, afterLastArchive, afterDeletingWhileArchivedRemain, lifecycleCalls }, {
			afterFirstArchive: [],
			afterLastArchive: ['stop'],
			afterDeletingWhileArchivedRemain: ['stop', 'stop'],
			lifecycleCalls: ['stop', 'stop', 'remove'],
		});
	}));

	for (const rejected of [false, true]) {
		test(`overlapping Dev Container archives wait for sibling confirmation before teardown, rejection=${rejected}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			connection.echoDispatchedActions = true;
			connection.addSession(createSession('bulk-first', { summary: 'Bulk First' }));
			connection.addSession(createSession('bulk-second', { summary: 'Bulk Second' }));
			const lifecycleCalls: string[] = [];
			const provider = createProvider(disposables, connection, {
				configurationService: new TestConfigurationService({ [DevContainerIdleTimeoutSettingId]: 0 }),
				devContainerLifecycle: {
					connect: async () => { lifecycleCalls.push('connect'); },
					stop: async () => { lifecycleCalls.push('stop'); return true; },
					remove: async () => { lifecycleCalls.push('remove'); return true; },
				},
			});
			await timeout(0);
			const sessions = provider.getSessions();
			let active = 0;
			let maximumActive = 0;
			let dispatches = 0;
			sinon.stub(connection, 'dispatch').callsFake((channel, action) => {
				const index = dispatches++;
				active++;
				maximumActive = Math.max(maximumActive, active);
				void (async () => {
					await timeout(index === 0 ? 10 : 20);
					active--;
					connection.fireAction({
						channel, action, serverSeq: index + 1, origin: undefined,
						...(rejected && index === 1 ? { rejectionReason: 'archive denied' } : {}),
					});
				})();
			});

			const first = provider.archiveSessions([sessions[0].sessionId]);
			const second = provider.archiveSessions([sessions[1].sessionId]);
			await timeout(15);
			const whileSiblingPending = [...lifecycleCalls];
			const results = await Promise.all([first, second]);

			assert.deepStrictEqual({
				whileSiblingPending, lifecycleCalls,
				active, maximumActive, dispatches,
				outcomes: results.map(batch => batch.map(result => result.status)),
				archived: sessions.map(session => session.isArchived.get()),
			}, {
				whileSiblingPending: [],
				lifecycleCalls: rejected ? [] : ['stop'],
				active: 0, maximumActive: 1, dispatches: 2,
				outcomes: [['fulfilled'], [rejected ? 'rejected' : 'fulfilled']],
				archived: [true, !rejected],
			});
		}));
	}

	test('does not remove a Dev Container or worktree when the host rejects archive', async () => {
		const handle = '00000000-0000-4000-8000-000000000001';
		const metadata = { 'vscode.devContainerWorktree': { version: 1, handle } };
		connection.echoDispatchedActions = true;
		connection.dispatchedActionRejectionReason = 'archive denied';
		connection.addSession(createSession('rejected-archive', { summary: 'Rejected Archive', _meta: metadata }));
		const operations: string[] = [];
		const provider = createProvider(disposables, connection, {
			localAgentHostService: new class extends mock<IAgentHostService>() {
				override async setDetachedWorktreeArchived(): Promise<void> {
					operations.push('archive-worktree');
				}
			}(),
			devContainerLifecycle: {
				connect: async () => { operations.push('connect'); },
				stop: async () => { operations.push('stop'); return true; },
				remove: async () => { operations.push('remove-container'); return true; },
			},
		});

		fireSessionAdded(connection, 'rejected-archive', { title: 'Rejected Archive', metadata });
		const session = provider.getSessions().find(candidate => candidate.title.get() === 'Rejected Archive');
		assert.ok(session);

		await assert.rejects(provider.archiveSession(session.sessionId), /archive denied/);

		assert.deepStrictEqual({
			operations,
			archived: session.isArchived.get(),
		}, {
			operations: [],
			archived: false,
		});
	});

	test('releases archive confirmation listeners after repeated timeouts', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('archive-timeout'));
		const provider = createProvider(disposables, connection, {
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { assert.fail('Timed-out archives must not stop the container'); },
				remove: async () => { assert.fail('Timed-out archives must not remove the container'); },
			},
		});
		await timeout(0);
		const session = provider.getSessions()[0];
		const baseline = connection.actionListenerCount;
		const counts: number[] = [];
		for (let attempt = 0; attempt < 2; attempt++) {
			await assert.rejects(provider.archiveSession(session.sessionId), /Timed out/);
			counts.push(connection.actionListenerCount);
		}
		assert.deepStrictEqual({ counts, archived: session.isArchived.get() }, { counts: [baseline, baseline], archived: false });
		provider.clearConnection();
	}));

	test('waits for a restarted host to load the session before toggling its archived state', async () => {
		connection.addSession(createSession('cold-archive', { summary: 'Cold Archive' }));
		const provider = createProvider(disposables, connection, {
			devContainerLifecycle: { connect: async () => { }, stop: async () => true, remove: async () => true },
		});
		fireSessionAdded(connection, 'cold-archive', { title: 'Cold Archive' });
		const session = provider.getSessions().find(candidate => candidate.title.get() === 'Cold Archive');
		assert.ok(session);

		const archive = provider.archiveSession(session.sessionId);
		await timeout(0);
		const togglesBeforeLoad = connection.dispatchedActions.filter(entry => entry.action.type === ActionType.SessionIsArchivedChanged).length;
		connection.echoDispatchedActions = true;
		connection.setSessionState('cold-archive', 'copilotcli', {
			provider: 'copilotcli', title: 'Cold Archive', status: ProtocolSessionStatus.Idle, lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [],
		});
		await archive;

		assert.deepStrictEqual({ togglesBeforeLoad, archived: session.isArchived.get() }, { togglesBeforeLoad: 0, archived: true });
	});

	test('does not stop an idle Dev Container while a restarted host loads a session to toggle', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('slow-archive', { summary: 'Slow Archive', status: ProtocolSessionStatus.Idle }));
		connection.addSession(createSession('slow-remaining', { summary: 'Slow Remaining', status: ProtocolSessionStatus.Idle }));
		let stops = 0;
		const provider = createProvider(disposables, connection, {
			configurationService: new TestConfigurationService({ [DevContainerIdleTimeoutSettingId]: 15 }),
			devContainerLifecycle: { connect: async () => { }, stop: async () => { stops++; return true; }, remove: async () => true },
		});
		fireSessionAdded(connection, 'slow-archive', { title: 'Slow Archive' });
		fireSessionAdded(connection, 'slow-remaining', { title: 'Slow Remaining' });
		const session = provider.getSessions().find(candidate => candidate.title.get() === 'Slow Archive');
		assert.ok(session);

		const archive = provider.archiveSession(session.sessionId);
		await timeout(20 * 1000);
		const stopsWhileLoading = stops;
		connection.echoDispatchedActions = true;
		connection.setSessionState('slow-archive', 'copilotcli', {
			provider: 'copilotcli', title: 'Slow Archive', status: ProtocolSessionStatus.Idle, lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [],
		});
		await archive;
		await timeout(15 * 1000 - 1);
		const stopsBeforeDeadline = stops;
		await timeout(1);

		assert.deepStrictEqual({ stopsWhileLoading, stopsBeforeDeadline, stops, archived: session.isArchived.get() }, {
			stopsWhileLoading: 0, stopsBeforeDeadline: 0, stops: 1, archived: true,
		});
	}));

	test('rejects an archive toggle without dispatching when the host cannot load the session', async () => {
		connection.addSession(createSession('unloadable-archive', { summary: 'Unloadable Archive' }));
		const operations: string[] = [];
		const provider = createProvider(disposables, connection, {
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { operations.push('stop'); return true; },
				remove: async () => { operations.push('remove'); return true; },
			},
		});
		fireSessionAdded(connection, 'unloadable-archive', { title: 'Unloadable Archive' });
		const session = provider.getSessions().find(candidate => candidate.title.get() === 'Unloadable Archive');
		assert.ok(session);
		connection.failNextSessionSubscribe.add(AgentSession.uri('copilotcli', 'unloadable-archive').toString());

		await assert.rejects(provider.archiveSession(session.sessionId), /Unable to archive Dev Container session .*not found/);

		assert.deepStrictEqual({
			operations,
			toggles: connection.dispatchedActions.filter(entry => entry.action.type === ActionType.SessionIsArchivedChanged).length,
			archived: session.isArchived.get(),
		}, { operations: [], toggles: 0, archived: false });
	});

	test('retries an idle stop after a foreign owner blocks teardown', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		let attempts = 0;
		createProvider(disposables, connection, {
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => ++attempts > 1,
				remove: async () => true,
			},
		});
		await timeout(5 * 60 * 1000);
		await timeout(0);
		const blockedAttempts = attempts;
		await timeout(5 * 60 * 1000 - 1);
		const attemptsBeforeRetry = attempts;
		await timeout(1);
		assert.deepStrictEqual({ blockedAttempts, attemptsBeforeRetry, attempts }, { blockedAttempts: 1, attemptsBeforeRetry: 1, attempts: 2 });
	}));

	test('does not count a Dev Container as idle while its connection is lost', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		let stops = 0;
		const provider = createProvider(disposables, connection, {
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { stops++; return true; },
				remove: async () => true,
			},
		});
		await timeout(4 * 60 * 1000);
		// A lost connection keeps the provider's connection; stopping would have to reach the unreachable host.
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
		await timeout(60 * 60 * 1000);
		const stopsWhileDisconnected = stops;
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		await timeout(5 * 60 * 1000 - 1);
		const stopsBeforeDeadline = stops;
		await timeout(1);
		assert.deepStrictEqual({ stopsWhileDisconnected, stopsBeforeDeadline, stops }, { stopsWhileDisconnected: 0, stopsBeforeDeadline: 0, stops: 1 });
	}));

	test('stops an empty container five minutes after its only draft is discarded', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		let stops = 0;
		const composerService = disposables.add(new NewSessionComposerService());
		const provider = createProvider(disposables, connection, {
			composerService,
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { stops++; return true; },
				remove: async () => true,
			},
		});
		const draft = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
		disposables.add(composerService.registerComposer({
			sessionResource: constObservable(draft.resource),
			hasInput: true,
			animatePrompt: async () => false,
			showPromptOptions: () => false,
		}));
		await timeout(6 * 60 * 1000);
		const stopsWhileDraftExists = stops;
		provider.deleteNewSession(draft.sessionId);
		await timeout(5 * 60 * 1000 - 1);
		const stopsBeforeDeadline = stops;
		await timeout(1);
		assert.deepStrictEqual({ stopsWhileDraftExists, stopsBeforeDeadline, stops }, { stopsWhileDraftExists: 0, stopsBeforeDeadline: 0, stops: 1 });
	}));

	test('resets the idle clock when starting a request that fails before a turn starts', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		let stops = 0;
		connection.addSession(createSession('send-failure', { status: ProtocolSessionStatus.Idle }));
		const provider = createProvider(disposables, connection, {
			devContainerLifecycle: {
				connect: async () => { },
				stop: async () => { stops++; return true; },
				remove: async () => true,
			},
		});
		await timeout(4 * 60 * 1000);
		const session = provider.getSessions()[0];
		await assert.rejects(provider.sendRequest(session.sessionId, session.resource, { query: 'Hello' }), /Unable to load chat session/);
		await timeout(5 * 60 * 1000 - 1);
		const stopsBeforeDeadline = stops;
		await timeout(1);
		assert.deepStrictEqual({ stopsBeforeDeadline, stops }, { stopsBeforeDeadline: 0, stops: 1 });
	}));

	test('does not remove a mounted worktree when another VS Code session uses the Dev Container', async () => {
		const handle = '00000000-0000-4000-8000-000000000001';
		const metadata = { 'vscode.devContainerWorktree': { version: 1, handle } };
		connection.echoDispatchedActions = true;
		connection.addSession(createSession('foreign-container-owner', { summary: 'Foreign Container Owner', _meta: metadata }));
		const operations: string[] = [];
		const provider = createProvider(disposables, connection, {
			localAgentHostService: new class extends mock<IAgentHostService>() {
				override async setDetachedWorktreeArchived(): Promise<void> {
					operations.push('archive-worktree');
				}
			}(),
			devContainerLifecycle: {
				connect: async () => { operations.push('connect'); },
				stop: async () => { operations.push('stop'); return false; },
				remove: async () => { operations.push('remove-container'); return false; },
			},
		});
		fireSessionAdded(connection, 'foreign-container-owner', { title: 'Foreign Container Owner', metadata });
		const session = provider.getSessions().find(candidate => candidate.title.get() === 'Foreign Container Owner');
		assert.ok(session);

		await provider.archiveSession(session.sessionId);

		assert.deepStrictEqual({
			operations,
			archived: session.isArchived.get(),
		}, {
			operations: ['stop'],
			archived: true,
		});
	});

	test('does not remove a shared Dev Container when another session remains unarchived', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.echoDispatchedActions = true;
		connection.addSession(createSession('shared-archive', { summary: 'Shared Archive' }));
		connection.addSession(createSession('shared-remaining', { summary: 'Shared Remaining' }));
		const operations: string[] = [];
		const provider = createProvider(disposables, connection, {
			devContainerLifecycle: {
				connect: async () => { operations.push('connect'); },
				stop: async () => { operations.push('stop'); return true; },
				remove: async () => { operations.push('remove-container'); return true; },
			},
		});
		fireSessionAdded(connection, 'shared-archive', { title: 'Shared Archive' });
		fireSessionAdded(connection, 'shared-remaining', { title: 'Shared Remaining' });
		const session = provider.getSessions().find(candidate => candidate.title.get() === 'Shared Archive');
		assert.ok(session);

		await provider.archiveSession(session.sessionId);
		await timeout(5 * 60 * 1000 - 1);
		const operationsBeforeDeadline = [...operations];
		await timeout(1);

		assert.deepStrictEqual({
			operationsBeforeDeadline,
			operations,
			archived: session.isArchived.get(),
		}, {
			operationsBeforeDeadline: [],
			operations: ['stop'],
			archived: true,
		});
	}));

	test('deletes a detached Dev Container worktree when its draft is abandoned', async () => {
		const handle = '00000000-0000-4000-8000-000000000001';
		const deleted = new DeferredPromise<void>();
		const localAgentHostService = new class extends mock<IAgentHostService>() {
			override async deleteDetachedWorktree(actualHandle: string): Promise<void> {
				assert.strictEqual(actualHandle, handle);
				deleted.complete();
			}
		}();
		const provider = createProvider(disposables, connection, { localAgentHostService });
		const draft = provider.createNewSession(
			URI.parse('vscode-agent-host://localhost__4321/home/user/project'),
			provider.sessionTypes[0].id,
			{ metadata: { 'vscode.devContainerWorktree': { version: 1, handle } } },
		);

		provider.deleteNewSession(draft.sessionId);
		await deleted.p;

		assert.strictEqual(deleted.isSettled, true);
	});

	test('routes container worktree lifecycle and reconciliation to its source remote connection', async () => {
		class RefreshableRemoteAgentHostSessionsProvider extends RemoteAgentHostSessionsProvider {
			refresh(): Promise<void> { return this._refreshSessions(); }
		}
		const handle = '00000000-0000-4000-8000-000000000001';
		const metadata = { 'vscode.devContainerWorktree': { version: 1, handle } };
		const operations: string[] = [];
		const upstream = new class extends mock<IAgentConnection>() {
			override async setDetachedWorktreeArchived(actualHandle: string, archived: boolean): Promise<void> { operations.push(`${archived ? 'archive' : 'unarchive'}:${actualHandle}`); }
			override async deleteDetachedWorktree(actualHandle: string): Promise<void> { operations.push(`delete:${actualHandle}`); }
			override async reconcileDetachedWorktrees(scope: string, handles: readonly string[]): Promise<void> { operations.push(`reconcile:${scope}:${handles.join(',')}`); }
		}();
		const scope = toAgentHostUri(URI.file('/project'), 'ssh-source').toString();
		const provider = createProvider(disposables, connection, {
			ctor: RefreshableRemoteAgentHostSessionsProvider,
			devContainerWorktreeScope: scope,
			resolveDevContainerWorktreeConnection: async () => upstream,
		}) as RefreshableRemoteAgentHostSessionsProvider;
		await provider.refresh();
		operations.length = 0;
		connection.addSession(createSession('container-session', { _meta: metadata }));
		await provider.refresh();
		const session = provider.getSessions()[0];
		await provider.archiveSession(session.sessionId);
		await provider.unarchiveSession(session.sessionId);
		await provider.deleteSession(session.sessionId);
		await provider.refresh();
		assert.deepStrictEqual(operations, [
			`reconcile:${scope}:${handle}`,
			`archive:${handle}`,
			`unarchive:${handle}`,
			`delete:${handle}`,
			`reconcile:${scope}:`,
		]);
	});

	test('deletes a detached Dev Container worktree when its draft provider disconnects', async () => {
		const handle = '00000000-0000-4000-8000-000000000001';
		const deleted = new DeferredPromise<void>();
		const provider = createProvider(disposables, connection, {
			localAgentHostService: new class extends mock<IAgentHostService>() {
				override async deleteDetachedWorktree(actualHandle: string): Promise<void> {
					assert.strictEqual(actualHandle, handle);
					deleted.complete();
				}
			}(),
		});
		provider.createNewSession(
			URI.parse('vscode-agent-host://localhost__4321/home/user/project'),
			provider.sessionTypes[0].id,
			{ metadata: { 'vscode.devContainerWorktree': { version: 1, handle } } },
		);

		provider.clearConnection();
		await deleted.p;

		assert.strictEqual(deleted.isSettled, true);
	});

	test('deletes a detached Dev Container worktree when the remote session is removed', async () => {
		const handle = '00000000-0000-4000-8000-000000000001';
		const deleted = new DeferredPromise<void>();
		createProvider(disposables, connection, {
			localAgentHostService: new class extends mock<IAgentHostService>() {
				override async deleteDetachedWorktree(actualHandle: string): Promise<void> {
					assert.strictEqual(actualHandle, handle);
					deleted.complete();
				}
			}(),
		});
		fireSessionAdded(connection, 'removed-dev-container-worktree', {
			metadata: { 'vscode.devContainerWorktree': { version: 1, handle } },
		});

		fireSessionRemoved(connection, 'removed-dev-container-worktree');
		await deleted.p;

		assert.strictEqual(deleted.isSettled, true);
	});

	test('reconciles detached worktree handles after an authoritative session listing', async () => {
		class RefreshableRemoteAgentHostSessionsProvider extends RemoteAgentHostSessionsProvider {
			refresh(): Promise<void> { return this._refreshSessions(); }
		}
		const handle = '00000000-0000-4000-8000-000000000001';
		const metadata = { 'vscode.devContainerWorktree': { version: 1, handle } };
		const reconciliations: { scope: string; activeHandles: readonly string[] }[] = [];
		const provider = createProvider(disposables, connection, {
			ctor: RefreshableRemoteAgentHostSessionsProvider,
			devContainerWorktreeScope: 'file:///workspace',
			localAgentHostService: new class extends mock<IAgentHostService>() {
				override async reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[]): Promise<void> {
					reconciliations.push({ scope, activeHandles });
				}
			}(),
		}) as RefreshableRemoteAgentHostSessionsProvider;
		// Complete the empty listing before adding a session; overlapping refreshes supersede it.
		await provider.refresh();
		const session = createSession('temporarily-unlisted', { _meta: metadata });
		connection.addSession(session);
		await provider.refresh();

		await connection.disposeSession(session.session);
		await provider.refresh();

		assert.deepStrictEqual(reconciliations, [
			{ scope: 'file:///workspace', activeHandles: [] },
			{ scope: 'file:///workspace', activeHandles: [handle] },
			{ scope: 'file:///workspace', activeHandles: [] },
		]);
	});

	test('does not reconcile detached worktrees from a superseded session listing', async () => {
		class RefreshableRemoteAgentHostSessionsProvider extends RemoteAgentHostSessionsProvider {
			refresh(): Promise<void> { return this._refreshSessions(); }
		}
		const pending = new DeferredPromise<IAgentSessionMetadata[]>();
		const handle = '00000000-0000-4000-8000-000000000001';
		const session = createSession('current-worktree', { _meta: { 'vscode.devContainerWorktree': { version: 1, handle } } });
		let lists = 0;
		connection.listSessions = async () => ++lists === 1 ? pending.p : [session];
		const reconciliations: (readonly string[])[] = [];
		const provider = createProvider(disposables, connection, {
			ctor: RefreshableRemoteAgentHostSessionsProvider,
			devContainerWorktreeScope: 'file:///workspace',
			localAgentHostService: new class extends mock<IAgentHostService>() {
				override async reconcileDetachedWorktrees(_scope: string, activeHandles: readonly string[]): Promise<void> {
					reconciliations.push(activeHandles);
				}
			}(),
		}) as RefreshableRemoteAgentHostSessionsProvider;
		const refreshed = provider.refresh();
		await pending.complete([]);
		await refreshed;

		assert.deepStrictEqual({ lists, reconciliations, sessions: provider.getSessions().length }, {
			lists: 2, reconciliations: [[handle]], sessions: 1,
		});
	});

	test('does not reconcile stale worktree handles after reconnecting the source host', async () => {
		class RefreshableRemoteAgentHostSessionsProvider extends RemoteAgentHostSessionsProvider {
			refresh(): Promise<void> { return this._refreshSessions(); }
		}
		const firstHandle = '00000000-0000-4000-8000-000000000001';
		const secondHandle = '00000000-0000-4000-8000-000000000002';
		const pendingConnection = new DeferredPromise<IAgentConnection>();
		let delayNextConnection = false;
		const reconciliations: (readonly string[])[] = [];
		const upstream = new class extends mock<IAgentConnection>() {
			override async reconcileDetachedWorktrees(_scope: string, handles: readonly string[]): Promise<void> { reconciliations.push(handles); }
		}();
		const provider = createProvider(disposables, connection, {
			ctor: RefreshableRemoteAgentHostSessionsProvider,
			devContainerWorktreeScope: 'remote-workspace',
			resolveDevContainerWorktreeConnection: () => {
				if (delayNextConnection) {
					delayNextConnection = false;
					return pendingConnection.p;
				}
				return Promise.resolve(upstream);
			},
		}) as RefreshableRemoteAgentHostSessionsProvider;
		await provider.refresh();
		reconciliations.length = 0;
		delayNextConnection = true;
		connection.addSession(createSession('container', { _meta: { 'vscode.devContainerWorktree': { version: 1, handle: firstHandle } } }));
		await provider.refresh();
		connection.addSession(createSession('container', { _meta: { 'vscode.devContainerWorktree': { version: 1, handle: secondHandle } } }));
		await provider.refresh();
		await pendingConnection.complete(upstream);
		assert.deepStrictEqual(reconciliations, [[secondHandle]]);
	});

	// ---- Rename -------

	test('renameSession dispatches SessionTitleChanged action with correct session URI', async () => {
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'rename-sess', { title: 'Old Title' });

		const sessions = provider.getSessions();
		const target = sessions.find((s) => s.title.get() === 'Old Title');
		assert.ok(target, 'Session should exist');

		await provider.renameSession(target!.sessionId, 'New Title');

		assert.strictEqual(connection.dispatchedActions.length, 1);
		const dispatched = connection.dispatchedActions[0];
		assert.strictEqual(dispatched.action.type, ActionType.SessionTitleChanged);
		assert.strictEqual((dispatched.action as { title: string }).title, 'New Title');
		// The session URI in the action must be the backend agent session URI
		const actionSession = dispatched.channel.toString();
		assert.strictEqual(AgentSession.provider(actionSession), 'copilotcli');
		assert.strictEqual(AgentSession.id(actionSession), 'rename-sess');
		assert.strictEqual(dispatched.clientId, 'test-client-1');
	});

	test('renameSession updates local title optimistically', async () => {
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'rename-opt', { title: 'Before' });

		const sessions = provider.getSessions();
		const target = sessions.find((s) => s.title.get() === 'Before');
		assert.ok(target);

		await provider.renameSession(target!.sessionId, 'After');

		assert.strictEqual(target!.title.get(), 'After');
	});

	test('renameSession is no-op for unknown chatId', async () => {
		const provider = createProvider(disposables, connection);
		await provider.renameSession('nonexistent-id', 'Ignored');

		assert.strictEqual(connection.dispatchedActions.length, 0);
	});

	test('renameSession increments clientSeq on successive calls', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('seq-sess', { summary: 'Seq Test' }));
		const provider = createProvider(disposables, connection);
		provider.getSessions();
		await timeout(0);

		const sessions = provider.getSessions();
		const target = sessions.find((s) => s.title.get() === 'Seq Test');
		assert.ok(target);

		await provider.renameSession(target!.sessionId, 'Title 1');
		await provider.renameSession(target!.sessionId, 'Title 2');

		assert.strictEqual(connection.dispatchedActions.length, 2);
		assert.strictEqual(connection.dispatchedActions[0].clientSeq, 0);
		assert.strictEqual(connection.dispatchedActions[1].clientSeq, 1);
	}));

	test('server-echoed SessionTitleChanged updates cached title', () => {
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'echo-sess', { title: 'Original' });

		const sessions = provider.getSessions();
		const target = sessions.find((s) => s.title.get() === 'Original');
		assert.ok(target);

		const changes: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions((e: ISessionChangeEvent) => changes.push(e)));

		// Simulate the server echoing a title change (from auto-generation or another client)
		connection.fireAction({
			channel: AgentSession.uri('copilotcli', 'echo-sess').toString(),
			action: {
				type: ActionType.SessionTitleChanged,
				title: 'Server Title',
			},
			serverSeq: 1,
			origin: undefined,
		} as ActionEnvelope);

		assert.strictEqual(target!.title.get(), 'Server Title');
		assert.strictEqual(changes.length, 1);
		assert.strictEqual(changes[0].changed.length, 1);
	});

	test('server-echoed ChatTurnStarted model does not update cached session model', () => {
		const provider = createProvider(disposables, connection);
		fireSessionAdded(connection, 'model-change', { title: 'Model Change' });

		const target = provider.getSessions().find(s => s.title.get() === 'Model Change');
		assert.ok(target);
		provider.setModel(target!.sessionId, target!.resource, 'remote-localhost__4321-copilotcli:old-model', ChatModelSource.Chosen);

		const changes: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions((e: ISessionChangeEvent) => changes.push(e)));

		connection.fireAction({
			channel: AgentSession.uri('copilotcli', 'model-change').toString(),
			action: {
				type: ActionType.ChatTurnStarted,
				turnId: 'turn-1',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: { text: 'hello', origin: { kind: MessageKind.User }, model: { id: 'new-model' } },
			},
			serverSeq: 1,
			origin: undefined,
		} as ActionEnvelope);

		assert.strictEqual(target!.modelId.get(), 'remote-localhost__4321-copilotcli:old-model');
		assert.strictEqual(changes.length, 0);
	});

	test('renamed title survives session refresh from listSessions', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// Simulate server persisting the renamed title: after rename, listSessions
		// returns the updated summary
		class RefreshableRemoteAgentHostSessionsProvider extends RemoteAgentHostSessionsProvider {
			refresh(): Promise<void> { return this._refreshSessions(); }
		}
		connection.addSession(createSession('persist-sess', { summary: 'Original Title' }));
		const provider = createProvider(disposables, connection, { ctor: RefreshableRemoteAgentHostSessionsProvider }) as RefreshableRemoteAgentHostSessionsProvider;
		provider.getSessions();
		await timeout(0);

		// Verify initial title
		let sessions = provider.getSessions();
		let target = sessions.find((s) => s.title.get() === 'Original Title');
		assert.ok(target, 'Session should exist with original title');

		// Simulate server updating the summary (as would happen after persist + reload)
		connection.addSession(createSession('persist-sess', { summary: 'Renamed Title', modifiedTime: 5000 }));

		await provider.refresh();

		sessions = provider.getSessions();
		target = sessions.find((s) => s.title.get() === 'Renamed Title');
		assert.ok(target, 'Session should have renamed title after refresh');
	}));

	// ---- Send -------

	test('new session stays loading when required config is missing', async () => {
		connection.resolveSessionConfigResult = {
			schema: { type: 'object', required: ['branch'], properties: { branch: { type: 'string', title: 'Branch', enum: ['main'] } } },
			values: {},
		};
		const provider = createProvider(disposables, connection);
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
		provider.setAuthenticationPending(false);
		await waitForSessionConfig(provider, session, config => config?.schema.required?.includes('branch') === true);

		assert.strictEqual(session.loading.get(), true);
	});

	test('cached session loading reflects authenticationPending', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('cached-auth', { summary: 'Cached' }));
		const provider = createProvider(disposables, connection);
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		await timeout(0);

		const session = provider.getSessions().find(s => s.title.get() === 'Cached');
		assert.ok(session);
		// Default at construction is `true`; clear it and verify.
		assert.strictEqual(session!.loading.get(), true);

		provider.setAuthenticationPending(false);
		assert.strictEqual(session!.loading.get(), false);

		// Sticky: a subsequent re-auth pass must not flicker the UI back to loading.
		provider.setAuthenticationPending(true);
		assert.strictEqual(session!.loading.get(), false);
	}));

	test('cached session loading settles while the host is unavailable but stays pending while it connects', async () => {
		connection.addSession(createSession('cached-connection-state', { summary: 'Cached' }));
		const provider = createProvider(disposables, connection);
		await timeout(0);

		const session = provider.getSessions().find(s => s.title.get() === 'Cached');
		assert.ok(session);
		const loading = [session!.loading.get()];

		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connecting);
		loading.push(session!.loading.get());
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.reconnecting);
		loading.push(session!.loading.get());
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.incompatible('Protocol version mismatch', ['1']));
		loading.push(session!.loading.get());
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
		loading.push(session!.loading.get());
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		loading.push(session!.loading.get());

		assert.deepStrictEqual(loading, [false, true, true, false, false, true]);
	});

	test('hydrates cached backend identities in one session-resolution batch without connecting', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const entries = Array.from({ length: 150 }, (_, index) => ({
			session: `ahp-session:/cached-${index}`,
			provider: index % 2 ? 'codex' : 'copilotcli',
			startTime: 1000, modifiedTime: 2000, summary: `Cached ${index}`,
		}));
		storageService.store('remoteAgentHost.cachedSessions.v5.localhost__4321', JSON.stringify(entries), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const resolutions = disposables.add(new AgentHostConnectionsService(
			upcastPartial<IAgentHostService>({ onAgentHostStart: Event.None, onAgentHostExit: Event.None }),
			new NullRemoteAgentHostService(),
			upcastPartial<IPathService>({ registerPathProvider: () => Disposable.None }),
			upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None }),
		));
		let notifications = 0;
		disposables.add(resolutions.onDidChangeSessionResolution(() => notifications++));
		class CachedProvider extends RemoteAgentHostSessionsProvider {
			protected override batchBackendRegistrations<T>(fn: () => T): T {
				return resolutions.batchSessionResolutionChanges(fn);
			}
			protected override registerBackendSession(backend: URI, provider: string): void {
				resolutions.registerSessionResource(backend, 'localhost__4321', provider);
			}
		}
		const provider = createProvider(disposables, connection, { noConnection: true, storageService, ctor: CachedProvider });
		assert.deepStrictEqual({
			notifications,
			sessions: provider.getSessions().length,
			identities: entries.every(entry => {
				const frontend = resolutions.findSessionResource(URI.parse(entry.session), 'localhost__4321');
				const identity = frontend && resolutions.resolveSessionResourceIdentity(frontend);
				return frontend?.scheme === `remote-localhost__4321-${entry.provider}` && identity?.backendSession.toString() === entry.session;
			}),
		}, { notifications: 1, sessions: 150, identities: true });
	});

	test('stable remote summaries cannot register a conflicting backend identity on re-upgrade', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const stableKey = 'remoteAgentHost.cachedSessions.v4.localhost__4321';
		const stable = [{ session: 'copilot:/compatible', provider: 'copilot', startTime: 1000, modifiedTime: 2000 }];
		storageService.store(stableKey, JSON.stringify(stable), StorageScope.APPLICATION, StorageTarget.USER);
		const nextConnection = disposables.add(new MockAgentConnection());
		nextConnection.addSession({ ...createSession('compatible'), session: URI.parse('ahp-session:/compatible'), provider: 'copilot' });
		const provider = createProvider(disposables, nextConnection, { noConnection: true, storageService });
		const beforeHost = provider.getSessions().length;
		provider.setConnection(nextConnection);
		await timeout(0);
		const session = provider.getSessions()[0];
		assert.ok(session instanceof AgentHostSessionAdapter);
		assert.deepStrictEqual({
			beforeHost,
			backend: session.backendUri.toString(),
			stableCache: storageService.getObject(stableKey, StorageScope.APPLICATION),
		}, {
			beforeHost: 0, backend: 'ahp-session:/compatible', stableCache: stable,
		});
	}));

	test('mixed remote cache reloads preserve frontend identities and route same raw IDs to their owning providers', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		let listed: IAgentSessionMetadata[] = [
			{ ...createSession('shared', { summary: 'Codex', status: ProtocolSessionStatus.IsRead }), session: URI.parse('codex:/shared'), provider: 'codex' },
			{ ...createSession('shared', { summary: 'Claude' }), session: URI.parse('claude:/shared'), provider: 'claude' },
			{ ...createSession('standard', { summary: 'Standard Copilot' }), session: URI.parse('ahp-session:/standard'), provider: 'copilotcli' },
			{ ...createSession('legacy', { summary: 'Legacy Copilot' }), provider: 'copilotcli' },
		];
		const createConnection = () => new class extends MockAgentConnection {
			override async listSessions(): Promise<IAgentSessionMetadata[]> { return listed; }
			override async disposeSession(resource: URI): Promise<void> {
				this.disposedSessions.push(resource);
				listed = listed.filter(metadata => !extUri.isEqual(metadata.session, resource));
			}
		}();
		const firstConnection = createConnection();
		disposables.add(toDisposable(() => firstConnection.dispose()));
		const first = createProvider(disposables, firstConnection, { storageService });
		await timeout(0);
		const snapshot = (provider: RemoteAgentHostSessionsProvider) => provider.getSessions().map(session => ({
			resource: session.resource.toString(), sessionId: session.sessionId, isRead: session.isRead.get(),
		})).sort((a, b) => a.resource.localeCompare(b.resource));
		const before = snapshot(first);
		await storageService.flush();
		const nextConnection = createConnection();
		disposables.add(toDisposable(() => nextConnection.dispose()));
		const restored = createProvider(disposables, nextConnection, { storageService, noConnection: true });
		const after = snapshot(restored);
		restored.setConnection(nextConnection);
		await timeout(0);
		const codex = restored.getSessions().find(session => session.sessionType === 'codex');
		const claude = restored.getSessions().find(session => session.sessionType === 'claude');
		const standard = restored.getSessions().find(session => session.title.get() === 'Standard Copilot');
		const legacy = restored.getSessions().find(session => session.title.get() === 'Legacy Copilot');
		assert.ok(codex && claude && standard && legacy);
		await restored.archiveSession(codex.sessionId);
		await restored.archiveSession(standard.sessionId);
		await restored.archiveSession(legacy.sessionId);
		await restored.deleteSessions([claude.sessionId]);
		assert.deepStrictEqual({
			reloaded: after,
			archived: nextConnection.dispatchedActions.filter(entry => entry.action.type === ActionType.SessionIsArchivedChanged).map(entry => entry.channel),
			deleted: nextConnection.disposedSessions.map(resource => resource.toString()),
			survivingCodex: restored.getSessions().find(session => session.sessionId === codex.sessionId)?.resource.toString(),
		}, {
			reloaded: before,
			archived: ['codex:/shared', 'ahp-session:/standard', 'copilotcli:/legacy'],
			deleted: ['claude:/shared'],
			survivingCodex: codex.resource.toString(),
		});
	}));

	test('unpublishCachedSessions hides sessions but retains persisted cache', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		connection.addSession(createSession('keep-me', { summary: 'Keep Me' }));
		const provider = createProvider(disposables, connection, { storageService });
		await timeout(0);
		assert.strictEqual(provider.getSessions().length, 1);

		const events: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions(e => events.push(e)));

		provider.unpublishCachedSessions();

		// Sessions are hidden from the listing immediately.
		assert.deepStrictEqual(
			{
				sessionCount: provider.getSessions().length,
				eventCount: events.length,
				eventRemovedTitles: events.flatMap(e => e.removed.map(s => s.title.get())),
			},
			{ sessionCount: 0, eventCount: 1, eventRemovedTitles: [] },
		);

		// Flush triggers onWillSaveState; the metadata must survive so the
		// session re-serializes instead of being dropped from storage.
		await storageService.flush();

		const provider2 = createProvider(disposables, new MockAgentConnection(), { storageService, noConnection: true });
		assert.deepStrictEqual(
			provider2.getSessions().map(s => s.title.get()),
			['Keep Me'],
		);
	}));

	test('forgetSessions removes sessions and their persisted cache without asking the host', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		connection.addSession(createSession('forget-me', { summary: 'Forget Me' }));
		const provider = createProvider(disposables, connection, { storageService });
		await timeout(0);
		await storageService.flush();
		provider.clearConnection();
		const removed: string[] = [];
		disposables.add(provider.onDidChangeSessions(e => removed.push(...e.removed.map(s => s.title.get()))));

		provider.forgetSessions();
		await storageService.flush();

		const restored = createProvider(disposables, new MockAgentConnection(), { storageService, noConnection: true });
		assert.deepStrictEqual({
			sessions: provider.getSessions().length,
			removed,
			restored: restored.getSessions().length,
			hostDeletions: connection.disposedSessions.length,
		}, { sessions: 0, removed: ['Forget Me'], restored: 0, hostDeletions: 0 });
	}));

	test('retains application and stable environment identity in disconnected caches after renaming a host', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		connection.addSession({
			...createSession('from-cli', { _meta: withSessionInitiator(undefined, { name: 'github/cli' }) }),
			provider: 'claude',
		});
		const provider = createProvider(disposables, connection, { storageService, connectionName: 'Before' });
		await timeout(0);
		await storageService.flush();
		const restored = createProvider(disposables, new MockAgentConnection(), { storageService, noConnection: true, connectionName: 'After' });
		const session = restored.getSessions()[0];
		assert.deepStrictEqual({
			harness: session.harness,
			application: session.application.get(),
			environment: session.environment,
			stableId: restored.environment.id,
			renamed: restored.environment.label !== provider.environment.label,
			connected: restored.environment.isConnected?.get(),
		}, {
			harness: 'claude',
			application: { id: 'github/cli', label: 'Copilot CLI' },
			environment: provider.environment.id,
			stableId: provider.environment.id,
			renamed: true,
			connected: false,
		});
	}));

	test('authoritative session update persists materialized workspace metadata', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const provider = createProvider(disposables, connection, { storageService });
		const timestamp = new Date(0).toISOString();
		fireSessionAdded(connection, 'persist-upsert', {
			title: 'Worktree Session',
			project: { uri: 'file:///Users/me/project', displayName: 'project' },
			workingDirectory: 'file:///Users/me/project',
			createdAt: timestamp,
			modifiedAt: timestamp,
		});
		fireSessionAdded(connection, 'persist-upsert', {
			title: 'Worktree Session',
			project: { uri: 'file:///Users/me/project', displayName: 'project' },
			workingDirectory: 'file:///Users/me/project.worktrees/session',
			createdAt: timestamp,
			modifiedAt: new Date(1000).toISOString(),
		});
		const currentWorkspace = provider.getSessions()[0].workspace.get()!;

		await storageService.flush();

		const restoredProvider = createProvider(disposables, new MockAgentConnection(), { storageService, noConnection: true });
		const restoredWorkspace = restoredProvider.getSessions()[0].workspace.get()!;
		assert.deepStrictEqual({
			current: {
				root: currentWorkspace.folders[0].root.path,
				workingDirectory: currentWorkspace.folders[0].workingDirectory.path,
			},
			restored: {
				root: restoredWorkspace.folders[0].root.path,
				workingDirectory: restoredWorkspace.folders[0].workingDirectory.path,
			},
		}, {
			current: {
				root: '/Users/me/project',
				workingDirectory: '/Users/me/project.worktrees/session',
			},
			restored: {
				root: '/Users/me/project',
				workingDirectory: '/Users/me/project.worktrees/session',
			},
		});
	}));

	test('setConnection after unpublishCachedSessions restores cached sessions', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('restore-me', { summary: 'Restore Me' }));
		const provider = createProvider(disposables, connection);
		await timeout(0);
		assert.strictEqual(provider.getSessions().length, 1);

		provider.unpublishCachedSessions();
		assert.strictEqual(provider.getSessions().length, 0);
		const events: ISessionChangeEvent[] = [];
		disposables.add(provider.onDidChangeSessions(e => events.push(e)));

		// Simulate the host coming back online with a fresh connection that
		// still reports the same session with updated metadata.
		const reconnected = new MockAgentConnection();
		disposables.add(toDisposable(() => reconnected.dispose()));
		reconnected.addSession(createSession('restore-me', { summary: 'Restored' }));
		provider.setConnection(reconnected);
		await timeout(0);

		assert.deepStrictEqual(
			{
				sessions: provider.getSessions().map(s => s.title.get()),
				added: events.flatMap(e => e.added.map(s => s.title.get())),
				changed: events.flatMap(e => e.changed.map(s => s.title.get())),
				removed: events.flatMap(e => e.removed.map(s => s.title.get())),
			},
			{
				sessions: ['Restored'],
				added: ['Restored'],
				changed: ['Restored'],
				removed: [],
			},
		);
	}));

	test('sendRequest throws for unknown session', async () => {
		const provider = createProvider(disposables, connection);
		await assert.rejects(
			() => provider.sendRequest('nonexistent', URI.parse('untitled:chat'), { query: 'test' }),
			/not found/,
		);
	});

	test('sendRequest forwards resolved session config to chat service', async () => {
		connection.resolveSessionConfigResult = {
			schema: { type: 'object', properties: { isolation: { type: 'string', title: 'Isolation', enum: ['folder', 'worktree'], sessionMutable: false } } },
			values: { isolation: 'worktree' },
		};
		const sendOptions: IChatSendRequestOptions[] = [];
		const provider = createProvider(disposables, connection, {
			openSession: true,
			sendRequest: async (resource, _message, options): Promise<ChatSendResult> => {
				if (options) {
					sendOptions.push(options);
				}
				connection.addSession(createSession(AgentSession.id(resource), { summary: 'Created From Send' }));
				return { kind: 'sent' as const, data: {} as ChatSendResult extends { kind: 'sent'; data: infer D } ? D : never };
			},
		});
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
		provider.setAuthenticationPending(false);
		await waitForSessionConfig(provider, session, config => config?.values.isolation === 'worktree');

		const chat = await provider.createNewChat(session.sessionId);
		await provider.sendRequest(session.sessionId, chat.resource, { query: 'hello' });

		assert.deepStrictEqual(sendOptions.map(options => options.agentHostSessionConfig), [{ isolation: 'worktree' }]);
	});

	function sentResponse(response: Pick<IChatResponseModel, 'result' | 'isCanceled'>, ended: Promise<void> = Promise.resolve()): ChatSendResult {
		return { kind: 'sent', data: upcastPartial<IChatSendRequestData>({ responseCreatedPromise: Promise.resolve(upcastPartial<IChatResponseModel>(response)), responseCompletePromise: ended }) };
	}

	for (const { request, response, expected } of [
		{ request: 'is declined before it is sent', response: { result: {}, isCanceled: false }, expected: 'cancelled' },
		{ request: 'is cancelled', response: { result: undefined, isCanceled: true }, expected: 'cancelled' },
		{ request: 'fails', response: { result: { errorDetails: { message: 'Model unavailable' } }, isCanceled: false }, expected: 'Model unavailable' },
	]) {
		test(`a new session whose first request ${request} without its host starting the session is not left working`, async () => {
			const provider = createProvider(disposables, connection, { openSession: true, sendRequest: async () => sentResponse(response) });
			const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
			provider.setAuthenticationPending(false);
			const chat = await provider.createNewChat(session.sessionId);
			const deleted: string[] = [];
			disposables.add(provider.onDidDeleteNewSession(deletedSession => deleted.push(deletedSession.sessionId)));

			const error = await provider.sendRequest(session.sessionId, chat.resource, { query: 'What is on my shopping list?' }).then(() => undefined, (e: Error) => e);

			assert.deepStrictEqual({
				error: error instanceof CancellationError ? 'cancelled' : error?.message,
				sessions: provider.getSessions().map(s => s.title.get()),
				deleted,
			}, { error: expected, sessions: [], deleted: [session.sessionId] });
		});
	}

	test('a new session whose host lists it only after its first request ended is committed, also after a failed listing', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const ended = new DeferredPromise<void>();
		const listedAfterSend = new DeferredPromise<void>();
		let sent = false;
		let failNextListing = true;
		// Like a host that announces a session whose first request failed just after the request's error.
		const host = new class extends MockAgentConnection {
			override async listSessions(): Promise<IAgentSessionMetadata[]> {
				if (ended.isSettled) {
					if (failNextListing) {
						failNextListing = false;
						throw new Error('Listing failed');
					}
					return super.listSessions();
				}
				if (sent) {
					listedAfterSend.complete();
				}
				return [];
			}
		}();
		disposables.add(toDisposable(() => host.dispose()));
		const provider = createProvider(disposables, host, {
			openSession: true,
			sendRequest: async resource => {
				sent = true;
				host.addSession(createSession(AgentSession.id(resource), { summary: 'Failed Start', status: ProtocolSessionStatus.Error }));
				return sentResponse({ result: { errorDetails: { message: 'Model unavailable' } }, isCanceled: false }, ended.p);
			},
		});
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);
		provider.setAuthenticationPending(false);
		const chat = await provider.createNewChat(session.sessionId);

		const sending = provider.sendRequest(session.sessionId, chat.resource, { query: 'hello' });
		await listedAfterSend.p;
		ended.complete();
		const committed = await sending;

		assert.deepStrictEqual({
			committed: committed.title.get(),
			sessions: provider.getSessions().map(s => s.title.get()),
		}, { committed: 'Failed Start', sessions: ['Failed Start'] });
	}));

	// ---- Session data adapter -------

	test('session adapter has correct workspace from working directory', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('ws-sess', { summary: 'WS Test', workingDirectory: URI.parse('vscode-agent-host://localhost__4321/home/user/myrepo?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0') }));

		const provider = createProvider(disposables, connection, { isWebPlatform: true });
		provider.getSessions();
		await timeout(0);

		const sessions = provider.getSessions();
		const wsSession = sessions.find((s) => s.title.get() === 'WS Test');
		assert.ok(wsSession, 'Session with working directory should exist');

		const workspace = wsSession!.workspace.get();
		assert.ok(workspace, 'Workspace should be populated');
		assert.strictEqual(workspace!.label, 'myrepo');
		assert.strictEqual(workspace!.requiresWorkspaceTrust, true, 'remote session folders require workspace trust');
	}));

	test('session adapter without working directory has no workspace', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('no-ws-sess', { summary: 'No WS' }));

		const provider = createProvider(disposables, connection);
		provider.getSessions();
		await timeout(0);

		const sessions = provider.getSessions();
		const session = sessions.find((s) => s.title.get() === 'No WS');
		assert.ok(session, 'Session should exist');
		assert.strictEqual(session!.workspace.get(), undefined);
	}));

	test('maps remote artifact and reference files and registers their SDK session state homes', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const metadata = createSession('ahp-session', {
			summary: 'Remote Session',
			_meta: withSessionArtifacts(undefined, [
				{
					id: 'artifact',
					type: SessionArtifactType.File,
					label: 'Plan',
					isArtifact: true,
					uri: 'file:///home/remote/.copilot/session-state/sdk-session/files/plan.md',
				},
				{
					id: 'reference',
					type: SessionArtifactType.File,
					label: 'Input',
					isArtifact: false,
					uri: 'file:///home/remote/.copilot/session-state/sdk-session/files/input.md',
				},
			])
		});
		connection.addSession(metadata);
		const labelService = new MockLabelService();
		const provider = createProvider(disposables, connection, { labelService, defaultDirectory: '/workspace/project' });
		provider.getSessions();
		await timeout(0);

		const session = provider.getSessions().find(session => session.title.get() === 'Remote Session');
		const root = URI.file('/home/remote/.copilot/session-state/sdk-session');
		const resource = toAgentHostUri(URI.joinPath(root, 'files/plan.md'), agentHostAuthority('localhost:4321'));
		const referenceResource = toAgentHostUri(URI.joinPath(root, 'files/input.md'), agentHostAuthority('localhost:4321'));
		const providerLabel = provider.sessionTypes.find(type => type.id === CopilotCLISessionType.id)?.label;
		assert.deepStrictEqual({
			resources: Object.fromEntries(session?.artifacts?.get().map(artifact => [artifact.id, artifact.uri?.toString()]) ?? []),
			home: labelService.getUriHome(resource)?.path,
			label: labelService.getUriLabel(resource),
		}, {
			resources: {
				reference: referenceResource.toString(),
				artifact: resource.toString(),
			},
			home: root.path,
			label: `${providerLabel}/Remote Session/files/plan.md`,
		});
	}));

	test('reconnects and receives new sessions with persisted Windows artifact paths', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const metadata = createSession('old-session', {
			summary: 'Old Session',
			_meta: withSessionArtifacts(undefined, [{
				id: 'artifact',
				type: SessionArtifactType.File,
				label: 'Report',
				isArtifact: true,
				uri: 'C:\\Users\\test\\.copilot\\session-state\\sdk-session\\files\\report.md',
			}]),
		});
		connection.addSession(metadata);
		const provider = createProvider(disposables, connection);
		await timeout(0);

		provider.clearConnection();
		const reconnected = disposables.add(new MockAgentConnection());
		reconnected.addSession(metadata);
		provider.setConnection(reconnected);
		await timeout(0);
		fireSessionAdded(reconnected, 'new-session', { title: 'New Session' });
		await timeout(0);

		assert.deepStrictEqual(provider.getSessions().map(session => session.title.get()), ['Old Session', 'New Session']);
	}));

	test('a malformed session label does not prevent new sessions from appearing after reconnect', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const metadata = createSession('old-session', { summary: 'Old Session' });
		connection.addSession(metadata);
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error): void { errors.push(String(message)); }
		}();
		const provider = createProvider(disposables, connection, {
			logService,
			ctor: class extends RemoteAgentHostSessionsProvider {
				protected override getResourceLabelHomeLabel(session: ISession): string {
					if (session.resource.path === '/old-session') {
						throw new Error('Malformed session label');
					}
					return super.getResourceLabelHomeLabel(session);
				}
			},
		});
		await timeout(0);
		provider.clearConnection();
		const reconnected = disposables.add(new MockAgentConnection());
		reconnected.addSession(metadata);
		provider.setConnection(reconnected);
		await timeout(0);
		fireSessionAdded(reconnected, 'new-session', { title: 'New Session' });
		await timeout(0);

		assert.deepStrictEqual({
			sessions: provider.getSessions().map(session => session.title.get()),
			reportedFailure: errors.some(message => message.includes('old-session')),
		}, {
			sessions: ['Old Session', 'New Session'],
			reportedFailure: true,
		});
	}));

	test('session adapter uses raw ID as fallback title', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('abcdef1234567890'));

		const provider = createProvider(disposables, connection);
		provider.getSessions();
		await timeout(0);

		const sessions = provider.getSessions();
		const session = sessions[0];
		assert.ok(session);
		assert.strictEqual(session.title.get(), 'Session abcdef12');
	}));

	// ---- Running session config seeding (from SessionState.config) -------

	test('remote Copilot host choices are not clamped again by client legacy policy', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				const value = super.inspect<T>(key);
				return key === ChatConfiguration.GlobalAutoApprove ? { ...value, policyValue: false as T } : value;
			}
		}();
		connection.addSession(createSession('managed-modes'));
		const provider = createProvider(disposables, connection, { configurationService });
		provider.getSessions();
		await timeout(0);
		const session = provider.getSessions()[0];
		const config: SessionConfigState = {
			schema: {
				type: 'object', properties: {
					autoApprove: { type: 'string', title: 'Approvals', enum: ['default', 'assisted', 'autoApprove'], sessionMutable: true },
					availableApprovalModes: { type: 'array', title: 'Available', readOnly: true },
					effectiveApprovalMode: { type: 'string', title: 'Effective', readOnly: true },
				}
			},
			values: { autoApprove: 'default', availableApprovalModes: ['default', 'autoApprove'], effectiveApprovalMode: 'default' },
		};
		connection.resolveSessionConfigResult = config;
		connection.setSessionState('managed-modes', 'copilotcli', {
			provider: 'copilotcli', title: 'Managed', status: ProtocolSessionStatus.Idle, lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [], config,
		});
		await waitForSessionConfig(provider, session, state => state?.values.autoApprove === 'default');
		await provider.setSessionConfigValue(session.sessionId, session.mainChat.get().resource, 'autoApprove', 'autoApprove');
		assert.deepStrictEqual({
			requests: connection.dispatchedActions.filter(entry => entry.action.type === ActionType.SessionConfigChanged).map(entry => entry.action),
		}, { requests: [{ type: ActionType.SessionConfigChanged, config: { autoApprove: 'autoApprove' } }] });

		delete config.schema.properties.availableApprovalModes;
		connection.setSessionState('managed-modes', 'copilotcli', {
			provider: 'copilotcli', title: 'Managed', status: ProtocolSessionStatus.Idle, lifecycle: SessionLifecycle.Ready, activeClients: [], chats: [], config,
		});
		await waitForSessionConfig(provider, session, state => state?.schema.properties.availableApprovalModes === undefined);
		connection.dispatchedActions.length = 0;
		await provider.setSessionConfigValue(session.sessionId, session.mainChat.get().resource, 'autoApprove', 'autoApprove');
		assert.deepStrictEqual(connection.dispatchedActions.filter(entry => entry.action.type === ActionType.SessionConfigChanged).map(entry => entry.action), [
			{ type: ActionType.SessionConfigChanged, config: { autoApprove: 'default' } },
		]);
	}));

	test('getSessionConfig seeds running config from session state subscription with full schema', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('seed-1', { summary: 'Seeded Session' }));
		const provider = createProvider(disposables, connection);
		provider.getSessions();
		await timeout(0);
		const session = provider.getSessions().find(s => s.title.get() === 'Seeded Session');
		assert.ok(session);

		assert.strictEqual(provider.getSessionConfig(session!.sessionId, session!.mainChat.get().resource), undefined);

		const config: SessionConfigState = {
			schema: {
				type: 'object',
				properties: {
					autoApprove: { type: 'string', title: 'Auto Approve', enum: ['default', 'autoApprove'], sessionMutable: true },
					isolation: { type: 'string', title: 'Isolation', enum: ['folder', 'worktree'], readOnly: true },
				},
			},
			values: { autoApprove: 'default', isolation: 'worktree' },
		};
		const fakeState: SessionState = {
			provider: 'copilotcli', title: 'Seeded Session', status: ProtocolSessionStatus.Idle,
			lifecycle: SessionLifecycle.Ready,
			activeClients: [],
			chats: [],
			config,
		};
		connection.setSessionState('seed-1', 'copilotcli', fakeState);

		await waitForSessionConfig(provider, session!, c => c?.values.autoApprove === 'default');

		// Full schema + values are retained; the JSONC settings editor relies
		// on this to preserve non-mutable values through replace dispatches.
		const seeded = provider.getSessionConfig(session!.sessionId, session!.mainChat.get().resource);
		assert.deepStrictEqual({
			properties: Object.keys(seeded?.schema.properties ?? {}).sort(),
			values: seeded?.values,
		}, {
			properties: ['autoApprove', 'isolation'],
			values: { autoApprove: 'default', isolation: 'worktree' },
		});
	}));

	test('removing a session disposes its session-state subscription', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('seed-2', { summary: 'Sub Session' }));
		const provider = createProvider(disposables, connection);
		provider.getSessions();
		await timeout(0);
		const session = provider.getSessions().find(s => s.title.get() === 'Sub Session');
		assert.ok(session);

		provider.getSessionConfig(session!.sessionId, session!.mainChat.get().resource);
		const sessionUriStr = AgentSession.uri('copilotcli', 'seed-2').toString();
		assert.strictEqual(connection.sessionSubscribeCounts.get(sessionUriStr), 1);
		assert.strictEqual(connection.sessionUnsubscribeCounts.get(sessionUriStr) ?? 0, 0);

		fireSessionRemoved(connection, 'seed-2');

		assert.strictEqual(connection.sessionUnsubscribeCounts.get(sessionUriStr), 1);
	}));

	test('replacing the connection disposes all session-state subscriptions', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('seed-3', { summary: 'Reconnect Session' }));
		const provider = createProvider(disposables, connection);
		provider.getSessions();
		await timeout(0);
		const session = provider.getSessions().find(s => s.title.get() === 'Reconnect Session');
		assert.ok(session);

		provider.getSessionConfig(session!.sessionId, session!.mainChat.get().resource);
		const sessionUriStr = AgentSession.uri('copilotcli', 'seed-3').toString();
		assert.strictEqual(connection.sessionSubscribeCounts.get(sessionUriStr), 1);
		assert.strictEqual(connection.sessionUnsubscribeCounts.get(sessionUriStr) ?? 0, 0);

		const newConnection = new MockAgentConnection();
		disposables.add(toDisposable(() => newConnection.dispose()));
		provider.setConnection(newConnection);

		assert.strictEqual(connection.sessionUnsubscribeCounts.get(sessionUriStr), 1);
	}));

	// ---- Non-web label formatting (native desktop) -------
	//
	// In the browser test runner `isWeb` is always `true`, so by default
	// every test above exercises the web branch (which drops the
	// `[<hostname>]` suffix because the titlebar host filter renders it
	// redundantly). These tests pin the non-web (desktop) behaviour where
	// the host suffix / host description must still appear.

	test('non-web: resolveWorkspace includes [host] suffix in label', () => {
		const provider = createProvider(disposables, connection, { isWebPlatform: false });
		const uri = URI.parse('vscode-agent-host://localhost__4321/home/user/project');
		const ws = provider.resolveWorkspace(uri);

		assert.ok(ws);
		assert.strictEqual(ws.label, 'project [Test Host]');
	});

	test('non-web: session workspace from project metadata includes [host] suffix', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const projectUri = URI.parse('vscode-agent-host://localhost__4321/home/user/vscode?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0');
		connection.addSession(createSession('project-1', {
			summary: 'Project Session',
			project: { uri: projectUri, displayName: 'vscode' },
		}));

		const provider = createProvider(disposables, connection, { isWebPlatform: false });
		provider.getSessions();
		await timeout(0);

		assert.strictEqual(provider.getSessions()[0].workspace.get()?.label, 'vscode [Test Host]');
	}));

	test('non-web: session workspace from working directory includes [host] suffix', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('ws-sess', {
			summary: 'WS Test',
			workingDirectory: URI.parse('vscode-agent-host://localhost__4321/home/user/myrepo?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0'),
		}));

		const provider = createProvider(disposables, connection, { isWebPlatform: false });
		provider.getSessions();
		await timeout(0);

		const wsSession = provider.getSessions().find(s => s.title.get() === 'WS Test');
		assert.strictEqual(wsSession?.workspace.get()?.label, 'myrepo [Test Host]');
	}));

	test('non-web: createNewSession workspace label includes [host] suffix', () => {
		const provider = createProvider(disposables, connection, { isWebPlatform: false });
		const session = provider.createNewSession(URI.parse('vscode-agent-host://localhost__4321/home/user/project'), provider.sessionTypes[0].id);

		assert.strictEqual(session.workspace.get()?.label, 'project [Test Host]');
	});

	test('non-web: idle session description is undefined', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('desc-sess', { summary: 'Desc Test' }));

		const provider = createProvider(disposables, connection, { isWebPlatform: false });
		provider.getSessions();
		await timeout(0);

		const session = provider.getSessions().find(s => s.title.get() === 'Desc Test');
		assert.strictEqual(session?.description.get(), undefined);
	}));

	test('web: session description is undefined (host filter dropdown replaces it)', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('desc-sess-web', { summary: 'Desc Web' }));

		const provider = createProvider(disposables, connection, { isWebPlatform: true });
		provider.getSessions();
		await timeout(0);

		const session = provider.getSessions().find(s => s.title.get() === 'Desc Web');
		assert.strictEqual(session?.description.get(), undefined);
	}));

	test('a session first seen while its repository lookup failed is fixed by a later discovery pass', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// Seeds run after the constructor has hydrated `_sessionCache`, so the cached entry is what
		// a later pass meets. Skipping cached entries would make retrying the lookup pointless.
		const storageService = disposables.add(new InMemoryStorageService());
		const seed = (provider: RemoteAgentHostSessionsProvider, project?: { uri: URI; displayName: string }) => provider.seedSessions([{
			session: AgentSession.uri('copilotcli', 'seeded-1'),
			startTime: 0,
			modifiedTime: 0,
			summary: 'Seeded Session',
			...(project ? { project } : {}),
		}]);

		// Pass 1: the lookup failed, so the session is seeded and persisted with no project.
		const first = createProvider(disposables, new MockAgentConnection(), { storageService, noConnection: true, isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		seed(first);
		await storageService.flush();
		const afterFailedLookup = first.getSessions()[0].workspace.get()?.label;

		// Pass 2: the cached project-less entry is hydrated first, then the lookup succeeds.
		const second = createProvider(disposables, new MockAgentConnection(), { storageService, noConnection: true, isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		const restoredBeforeSeed = second.getSessions()[0].workspace.get()?.label;
		seed(second, { uri: URI.parse('https://github.com/osortega/simple-server'), displayName: 'osortega/simple-server' });
		const afterBackfill = second.getSessions()[0].workspace.get()?.label;

		// The recovered project must reach the snapshot, or every reload re-strands the session.
		await storageService.flush();
		const third = createProvider(disposables, new MockAgentConnection(), { storageService, noConnection: true, isWebPlatform: false, omitHostFromWorkspaceLabel: true });

		assert.deepStrictEqual({
			afterFailedLookup,
			restoredBeforeSeed,
			afterBackfill,
			survivesReload: third.getSessions()[0].workspace.get()?.label,
		}, {
			afterFailedLookup: undefined,
			restoredBeforeSeed: undefined,
			afterBackfill: 'osortega/simple-server',
			survivesReload: 'osortega/simple-server',
		});
	}));

	test('re-subscribes to session state after a subscribe that failed because the host had no such session', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// A failed pre-creation subscribe must remain retryable so later session state can arrive.
		connection.addSession(createSession('late-1', { summary: 'Created after we asked' }));
		const provider = createProvider(disposables, connection, { isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		const backendUri = AgentSession.uri('copilotcli', 'late-1').toString();
		provider.getSessions();
		await timeout(0);
		connection.failNextSessionSubscribe.add(backendUri);

		const session = provider.getSessions()[0];
		provider.getSessionByResource(session.resource);
		await timeout(0);
		const afterFailedSubscribe = connection.sessionSubscribeCounts.get(backendUri);

		// The host has created the session by the time anything asks again.
		connection.setSessionState('late-1', 'copilotcli', {
			provider: 'copilotcli', title: 'Created after we asked', status: ProtocolSessionStatus.Idle,
			lifecycle: SessionLifecycle.Ready,
			activeClients: [],
			chats: [],
		} as unknown as SessionState);
		provider.getSessionByResource(session.resource);
		await timeout(0);

		assert.deepStrictEqual({
			afterFailedSubscribe,
			afterRetry: connection.sessionSubscribeCounts.get(backendUri),
		}, {
			afterFailedSubscribe: 1,
			afterRetry: 2,
		});
	}));

	test('seedSessions never overwrites a project the host already reported', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('authoritative-1', {
			summary: 'Authoritative',
			project: { uri: URI.parse('vscode-agent-host://localhost__4321/home/user/real?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0'), displayName: 'real-repo' },
		}));
		const provider = createProvider(disposables, connection, { isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		provider.getSessions();
		await timeout(0);

		provider.seedSessions([{
			session: AgentSession.uri('copilotcli', 'authoritative-1'),
			startTime: 0,
			modifiedTime: 0,
			summary: 'Stale Seed',
			project: { uri: URI.parse('https://github.com/someone/stale'), displayName: 'someone/stale' },
		}]);

		assert.deepStrictEqual({
			label: provider.getSessions()[0].workspace.get()?.label,
			title: provider.getSessions()[0].title.get(),
		}, {
			label: 'real-repo',
			title: 'Authoritative',
		});
	}));

	test('seedSessions keeps existing remote metadata unless discovery refresh is requested', () => {
		const provider = createProvider(disposables, connection, { noConnection: true, omitHostFromWorkspaceLabel: true });
		provider.seedSessions([createSession('seeded-1', {
			summary: 'Original',
			project: { uri: URI.parse('https://github.com/owner/original'), displayName: 'owner/original' },
		})]);
		const session = provider.getSessions()[0];
		provider.seedSessions([createSession('seeded-1', {
			summary: 'Changed',
			modifiedTime: 4000,
			project: { uri: URI.parse('https://github.com/owner/changed'), displayName: 'owner/changed' },
		})]);

		assert.deepStrictEqual({
			title: session.title.get(),
			modifiedTime: session.updatedAt.get().getTime(),
			project: session.workspace.get()?.label,
			sameSession: provider.getSessions()[0] === session,
		}, { title: 'Original', modifiedTime: 2000, project: 'owner/original', sameSession: true });
	});

	test('non-web: omitHostFromWorkspaceLabel drops the [host] suffix so sessions group by repository', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const projectUri = URI.parse('vscode-agent-host://localhost__4321/home/user/vscode?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0');
		connection.addSession(createSession('sandbox-1', {
			summary: 'Sandbox Session',
			project: { uri: projectUri, displayName: 'osortega/simple-server' },
		}));

		const provider = createProvider(disposables, connection, { isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		provider.getSessions();
		await timeout(0);

		assert.deepStrictEqual({
			session: provider.getSessions()[0].workspace.get()?.label,
			browsed: provider.resolveWorkspace(URI.parse('vscode-agent-host://localhost__4321/home/user/project'))?.label,
		}, {
			session: 'osortega/simple-server',
			browsed: 'project',
		});
	}));

	test('non-web: workspaceHostLabel names the [host] suffix and refreshes existing workspaces when it changes', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('container-1', {
			summary: 'Container Session',
			project: { uri: URI.parse('vscode-agent-host://localhost__4321/workspaces/vscode'), displayName: 'vscode' },
		}));
		const workspaceHostLabel = observableValue('workspaceHostLabel', 'Dev Container');
		const provider = createProvider(disposables, connection, { isWebPlatform: false }, { workspaceHostLabel });
		provider.getSessions();
		await timeout(0);
		const labels = () => ({
			session: provider.getSessions()[0].workspace.get()?.label,
			browsed: provider.resolveWorkspace(URI.parse('vscode-agent-host://localhost__4321/workspaces/project'))?.label,
		});
		const initial = labels();
		workspaceHostLabel.set('Dev Container on devbox', undefined);

		assert.deepStrictEqual({ initial, changed: labels() }, {
			initial: { session: 'vscode [Dev Container]', browsed: 'project [Dev Container]' },
			changed: { session: 'vscode [Dev Container on devbox]', browsed: 'project [Dev Container on devbox]' },
		});
	}));

	test('container source workspace is retained without a connection', () => {
		const source = toAgentHostUri(URI.file('/project'), agentHostAuthority('wsl:Ubuntu'));
		const provider = createProvider(disposables, connection, { noConnection: true, devContainerSourceWorkspace: source });
		const before = provider.devContainerSourceWorkspace;
		provider.setConnection(connection);
		provider.clearConnection();
		assert.deepStrictEqual({
			before: before?.toString(),
			after: provider.devContainerSourceWorkspace?.toString(),
		}, {
			before: source.toString(),
			after: source.toString(),
		});
	});

	test('workspaceTypeIcon reaches the built workspace, and is absent by default', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('sandbox-icon', {
			summary: 'Sandbox Session',
			project: { uri: URI.parse('https://github.com/osortega/simple-server'), displayName: 'osortega/simple-server' },
		}));

		const withIcon = createProvider(disposables, connection, { isWebPlatform: false, workspaceTypeIcon: Codicon.package });
		const withoutIcon = createProvider(disposables, new MockAgentConnection(), { isWebPlatform: false, noConnection: true });
		withIcon.getSessions();
		await timeout(0);

		assert.deepStrictEqual({
			declared: withIcon.getSessions()[0].workspace.get()?.typeIcon?.id,
			// Other hosts leave it unset so the icon stays inferred from the workspace shape.
			browsed: withoutIcon.resolveWorkspace(URI.parse('vscode-agent-host://localhost__4321/home/user/project'))?.typeIcon,
		}, {
			declared: Codicon.package.id,
			browsed: undefined,
		});
	}));

});

suite('CloudSandboxSessionsProvider external sessions', () => {
	const disposables = new DisposableStore();
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	function createSandbox(storageService: IStorageService, onDidAcceptRequest: Event<IChatRequestAcceptedEvent> = Event.None) {
		const connection = disposables.add(new MockAgentConnection());
		const provider = createProvider(disposables, connection, {
			address: 'cloudsandbox:external-test',
			ctor: CloudSandboxSessionsProvider,
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			noConnection: true,
			storageService,
			onDidAcceptRequest,
		}) as CloudSandboxSessionsProvider;
		return { provider, connection };
	}

	function isExternalInternally(storageService: IStorageService, provider: CloudSandboxSessionsProvider, rawId: string): boolean {
		return !storageService.getBoolean(`sessions.cloudSandbox.localSession.${provider.id}.${rawId}`, StorageScope.PROFILE, false);
	}

	test('discovered sessions remain non-external when opened, updated by the host, and restored', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storage = disposables.add(new InMemoryStorageService());
		const { provider, connection } = createSandbox(storage);
		const metadata = createSession('created-elsewhere', { provider: 'copilot' });
		provider.seedSessions([metadata], { updateExisting: true });
		const session = provider.getSessions()[0];
		const discovered = session.isExternal?.get();
		const discoveredProvenance = isExternalInternally(storage, provider, 'created-elsewhere');
		const backendUri = AgentSession.uri('ahp-session', 'created-elsewhere');
		connection.addSession({ ...metadata, session: backendUri, _meta: withSessionExternal(undefined, true) });
		provider.setConnection(connection);
		await timeout(0);
		const connected = session.isExternal?.get();
		const connectedProvenance = isExternalInternally(storage, provider, 'created-elsewhere');
		const opened = provider.getSessionByResource(session.resource)?.isExternal?.get();
		connection.fireNotification({
			channel: 'ahp-root://',
			type: NotificationType.SessionSummaryChanged,
			session: backendUri.toString(),
			changes: { _meta: withSessionExternal(undefined, true) },
		});
		await timeout(0);
		const updated = session.isExternal?.get();
		provider.clearConnection();
		const disconnected = session.isExternal?.get();
		const disconnectedProvenance = isExternalInternally(storage, provider, 'created-elsewhere');
		await storage.flush();
		const restored = createSandbox(storage).provider;
		assert.deepStrictEqual({
			discovered,
			connected,
			opened,
			updated,
			disconnected,
			restored: restored.getSessions()[0].isExternal?.get(),
			provenance: [
				discoveredProvenance,
				connectedProvenance,
				isExternalInternally(storage, provider, 'created-elsewhere'),
				disconnectedProvenance,
				isExternalInternally(storage, restored, 'created-elsewhere'),
			],
		}, { discovered: false, connected: false, opened: false, updated: false, disconnected: false, restored: false, provenance: [true, true, true, true, true] });
	}));

	test('sessions created in this profile stay internal after rediscovery and reload', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const { provider } = createSandbox(storage);
		const metadata = createSession('created-here', { provider: 'copilot' });
		provider.seedProvisionalSession(metadata);
		provider.publishWithheldSession('created-here');
		provider.seedSessions([metadata], { updateExisting: true });
		const created = provider.getSessions()[0].isExternal?.get();
		const restored = createSandbox(storage).provider;
		restored.seedSessions([metadata], { updateExisting: true });
		const otherStorage = disposables.add(new InMemoryStorageService());
		const otherProfile = createSandbox(otherStorage).provider;
		otherProfile.seedSessions([metadata], { updateExisting: true });
		assert.deepStrictEqual({
			created,
			restored: restored.getSessions()[0].isExternal?.get(),
			otherProfile: otherProfile.getSessions()[0].isExternal?.get(),
			provenance: [
				isExternalInternally(storage, provider, 'created-here'),
				isExternalInternally(storage, restored, 'created-here'),
				isExternalInternally(otherStorage, otherProfile, 'created-here'),
			],
		}, { created: false, restored: false, otherProfile: false, provenance: [false, false, true] });
	});

	test('an accepted user message tracks adoption privately without changing the external observable', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const accepted = disposables.add(new Emitter<IChatRequestAcceptedEvent>());
		const { provider } = createSandbox(storage, accepted.event);
		const metadata = createSession('adopted', { provider: 'copilot' });
		provider.seedSessions([metadata, createSession('other', { provider: 'copilot' })]);
		const session = provider.getCachedSession('adopted')!;
		const observed: boolean[] = [];
		disposables.add(autorun(reader => observed.push(session.isExternal!.read(reader))));
		accepted.fire({ chatSessionResource: session.resource.with({ scheme: 'another-host' }), isNewSession: false });
		const beforeAdoption = isExternalInternally(storage, provider, 'adopted');
		accepted.fire({ chatSessionResource: session.resource.with({ fragment: 'peer-chat' }), isNewSession: false });
		const restored = createSandbox(storage).provider;
		restored.seedSessions([metadata]);
		assert.deepStrictEqual({
			beforeAdoption,
			observed,
			other: isExternalInternally(storage, provider, 'other'),
			restored: isExternalInternally(storage, restored, 'adopted'),
			presentation: [session.isExternal?.get(), restored.getCachedSession('adopted')!.isExternal?.get()],
			supportsImport: session.capabilities.get().supportsImport,
		}, { beforeAdoption: true, observed: [false], other: true, restored: false, presentation: [false, false], supportsImport: false });
	});

	test('reuses provenance stored before presentation became non-external', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const { provider } = createSandbox(storage);
		storage.store(`sessions.cloudSandbox.localSession.${provider.id}.legacy`, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		provider.seedSessions([createSession('legacy', { provider: 'copilot' })]);
		const session = provider.getSessions()[0];
		assert.deepStrictEqual({
			presentation: session.isExternal?.get(),
			provenance: isExternalInternally(storage, provider, 'legacy'),
		}, { presentation: false, provenance: false });
	});

	test('a direct import call does not adopt a non-external sandbox session', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storage = disposables.add(new InMemoryStorageService());
		const { provider } = createSandbox(storage);
		const importedSessions: URI[] = [];
		const connection = disposables.add(new class extends MockAgentConnection {
			override readonly initializeResult = constObservable({
				protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [],
				automations: { create: {}, schedules: {}, runCancellation: {} },
				_meta: getAgentHostExtensionInitializeResultMeta(true, false, false, true),
			});
			override async importSession(session: URI): Promise<void> {
				importedSessions.push(session);
			}
		}());
		connection.addSession(createSession('not-imported', { provider: 'ahp-session', _meta: withSessionExternal(undefined, true) }));
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		await provider.importSession(session.sessionId);

		assert.deepStrictEqual({
			importedSessions,
			provenance: isExternalInternally(storage, provider, 'not-imported'),
			external: session.isExternal?.get(),
			supportsImport: session.capabilities.get().supportsImport,
		}, { importedSessions: [], provenance: true, external: false, supportsImport: false });
	}));

	test('host-listed sandbox sessions are non-external without prior discovery or local provenance', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storage = disposables.add(new InMemoryStorageService());
		const { provider, connection } = createSandbox(storage);
		connection.addSession(createSession('host-listed', { provider: 'ahp-session', _meta: withSessionExternal(undefined, true) }));
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		assert.deepStrictEqual({
			external: session.isExternal?.get(),
			provenance: isExternalInternally(storage, provider, 'host-listed'),
			supportsImport: session.capabilities.get().supportsImport,
		}, { external: false, provenance: true, supportsImport: false });
	}));

	test('ordinary remote hosts retain host-reported external-session classification', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const connection = disposables.add(new MockAgentConnection());
		connection.addSession(createSession('external', { _meta: withSessionExternal(undefined, true) }));
		const provider = createProvider(disposables, connection);
		await timeout(0);
		assert.strictEqual(provider.getSessions()[0].isExternal?.get(), true);
	}));
});

suite('CloudSandboxSessionsProvider discovery metadata', () => {
	for (const sandbox of [false, true]) {
		test(`older sandbox addresses in current caches are normalized only by the sandbox provider (${sandbox})`, async () => {
			const storageService = disposables.add(new InMemoryStorageService());
			storageService.store('remoteAgentHost.cachedSessions.v5.localhost__4321', JSON.stringify([{
				session: 'copilot:/cached-address',
				provider: 'copilot',
				startTime: 1000,
				modifiedTime: 2000,
				summary: 'Cached',
			}]), StorageScope.APPLICATION, StorageTarget.USER);
			const connection = disposables.add(new MockAgentConnection());
			const provider = createProvider(disposables, connection, {
				noConnection: true,
				storageService,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				ctor: sandbox ? CloudSandboxSessionsProvider : RemoteAgentHostSessionsProvider,
			});
			const resource = URI.parse('remote-localhost__4321-copilot:/cached-address');
			const cached = provider.getSessionByResource(resource);
			assert.ok(cached instanceof AgentHostSessionAdapter);
			const expectedBackend = sandbox ? 'ahp-session:/cached-address' : 'copilot:/cached-address';
			provider.seedSessions([{
				session: URI.parse(expectedBackend),
				provider: 'copilot',
				startTime: 1000,
				modifiedTime: 3000,
				summary: 'Discovered',
			}]);
			assert.deepStrictEqual({
				backend: cached.backendUri.toString(),
				sameAdapter: provider.getSessionByResource(resource) === cached,
				title: cached.title.get(),
				resources: provider.getSessions().map(session => session.resource.toString()),
			}, {
				backend: expectedBackend,
				sameAdapter: true,
				title: 'Cached',
				resources: [resource.toString()],
			});
		});
	}

	const disposables = new DisposableStore();
	const originalProject = { uri: URI.parse('https://github.com/owner/original'), displayName: 'owner/original' };
	const metadata = createSession('discovered-session', {
		provider: 'copilot',
		summary: 'Original task',
		project: originalProject,
	});
	const replacementProject = { uri: URI.parse('https://github.com/owner/replacement'), displayName: 'owner/replacement' };
	const backendResource = AgentSession.uri('ahp-session', 'discovered-session');
	let connection: MockAgentConnection;

	setup(() => {
		connection = disposables.add(new MockAgentConnection());
	});

	teardown(() => {
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	function createSandboxProvider(storageService?: IStorageService): CloudSandboxSessionsProvider {
		return createProvider(disposables, connection, {
			address: 'cloudsandbox:discovery-test',
			ctor: CloudSandboxSessionsProvider,
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			omitHostFromWorkspaceLabel: true,
			noConnection: true,
			storageService,
		}) as CloudSandboxSessionsProvider;
	}

	test('rejects new drafts on an environment backend before allocating a host session', async () => {
		const provider = createSandboxProvider();
		provider.setConnection(connection);
		await timeout(0);
		const type = provider.sessionTypes[0].id;
		assert.throws(() => provider.createNewSession(toAgentHostUri(URI.file('/project'), agentHostAuthority(provider.remoteAddress)), type), /Start new cloud sessions/);
		assert.throws(() => provider.createQuickChat(type), /Start new cloud sessions/);
		await timeout(0);
		assert.deepStrictEqual({ created: connection.createdSessionUris, sessions: provider.getSessions() }, { created: [], sessions: [] });
	});

	test('resolves initial configuration before the host knows the provisional session', async () => {
		const provider = createSandboxProvider();
		provider.seedProvisionalSession(metadata);
		provider.setConnection(connection);
		connection.resolveSessionConfigResult = {
			schema: {
				type: 'object', properties: {
					mode: { type: 'string', title: 'Mode', enum: ['interactive', 'plan', 'autopilot'] },
					approvalMode: { type: 'string', title: 'Approvals', enum: ['manual', 'assisted', 'allow-all'] },
				}
			},
			values: { mode: 'plan', approvalMode: 'manual' },
		};
		const session = provider.getCachedSession('discovered-session')!;
		const values = await provider.resolveInitialSessionConfig(session.sessionId, { mode: 'plan', approvalMode: 'manual' }, CancellationToken.None);
		assert.deepStrictEqual({ values, created: connection.createdSessionUris, dispatched: connection.dispatchedActions }, {
			values: { mode: 'plan', approvalMode: 'manual' }, created: [], dispatched: [],
		});
	});

	test('rejects a host that cannot apply initial configuration', async () => {
		const provider = createSandboxProvider();
		provider.seedProvisionalSession(metadata);
		provider.setConnection(connection);
		connection.resolveSessionConfigResult = {
			schema: { type: 'object', properties: { mode: { type: 'string', title: 'Mode', enum: ['interactive', 'plan'] } } },
			values: { mode: 'interactive' },
		};
		await assert.rejects(provider.resolveInitialSessionConfig(provider.getCachedSession('discovered-session')!.sessionId, { mode: 'plan' }, CancellationToken.None), /could not apply/);
	});

	test('opts out of workspace selection while retaining workspace resolution', () => {
		const provider = createSandboxProvider();
		const uri = toAgentHostUri(URI.file('/workspace'), agentHostAuthority(provider.remoteAddress));

		assert.deepStrictEqual({
			supportsWorkspaceSelection: provider.supportsWorkspaceSelection,
			resolvedWorkspace: provider.resolveWorkspace(uri)?.uri.toString(),
		}, {
			supportsWorkspaceSelection: false,
			resolvedWorkspace: uri.toString(),
		});
	});

	for (const connected of [false, true]) {
		test(`excludes ${connected ? 'connected' : 'disconnected'} sandboxes from the Automation catalogue and unavailable hosts`, () => {
			const sandbox = createSandboxProvider();
			if (connected) {
				sandbox.setConnection(connection);
			}
			const remote = createProvider(disposables, connection, { noConnection: true });
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(ISessionsProvidersService, upcastPartial<ISessionsProvidersService>({
				onDidChangeProviders: Event.None,
				getProviders: () => [remote, sandbox],
			}));
			const automationService = disposables.add(instantiationService.createInstance(ProviderAutomationService, constObservable(true)));

			assert.deepStrictEqual({
				hasSandboxAutomations: sandbox.automations !== undefined,
				availableHosts: automationService.availableProviders.get().map(provider => provider.id),
				unavailableHosts: automationService.unavailableProviders.get().map(provider => provider.id),
				automations: automationService.automations.get(),
				catalogueState: automationService.catalogueState.get(),
			}, {
				hasSandboxAutomations: false,
				availableHosts: [],
				unavailableHosts: [remote.id],
				automations: [],
				catalogueState: 'unavailable',
			});
		});
	}

	function seed(provider: RemoteAgentHostSessionsProvider, changes?: Partial<IAgentSessionMetadata>): void {
		provider.seedSessions([{ ...metadata, ...changes }], { updateExisting: true });
	}

	function snapshot(session: ISession) {
		return {
			title: session.title.get(),
			modifiedTime: session.updatedAt.get().getTime(),
			project: session.workspace.get()?.label,
		};
	}

	for (const [ctor, agentProvider] of [
		[CloudSandboxSessionsProvider, 'copilot'],
		[RemoteAgentHostSessionsProvider, 'copilot'],
		[RemoteAgentHostSessionsProvider, 'copilotcli'],
		[RemoteAgentHostSessionsProvider, 'other-agent'],
	] as const) {
		test(`${ctor.name} ${agentProvider} default chat title after metadata and catalog hydration`, () => {
			const provider = createProvider(disposables, connection, {
				ctor,
				noConnection: true,
				sessionSchemeAlias: { ui: agentProvider, backend: 'ahp-session' },
			});
			const defaultChat = URI.parse('ahp-chat:/conversation/primary');
			const peerChat = URI.parse('ahp-chat:/conversation/review');
			provider.seedSessions([{
				...metadata,
				provider: agentProvider,
				chats: [
					{ chat: defaultChat, kind: 'default', summary: 'main' },
					{ chat: peerChat, kind: 'peer', summary: 'Review' },
				],
			}]);
			const session = provider.getSessions()[0];
			assert.ok(session instanceof AgentHostSessionAdapter);
			session.updateDiscoveryMetadata(metadata);
			const titles = () => ({
				session: session.title.get(),
				chats: session.chats.get().map(chat => chat.title.get()),
			});
			const afterMetadata = titles();
			const state: SessionState = {
				provider: agentProvider,
				title: 'Original task',
				status: ProtocolSessionStatus.Idle,
				lifecycle: SessionLifecycle.Ready,
				activeClients: [],
				defaultChat: defaultChat.toString(),
				chats: [createChatState({
					resource: defaultChat.toString(),
					title: 'main',
					status: ProtocolSessionStatus.Idle,
					modifiedAt: new Date(2000).toISOString(),
				}), createChatState({
					resource: peerChat.toString(),
					title: 'Review',
					status: ProtocolSessionStatus.Idle,
					modifiedAt: new Date(2000).toISOString(),
				})],
			};
			session.applyChatCatalog(state);
			const afterCatalog = titles();
			session.updateDiscoveryMetadata({ summary: 'Updated task', modifiedTime: 4000 });
			const afterDiscovery = titles();
			const usesSessionTitle = ctor === CloudSandboxSessionsProvider || agentProvider === 'copilot';

			assert.deepStrictEqual({ afterMetadata, afterCatalog, afterDiscovery }, {
				afterMetadata: { session: 'Original task', chats: [usesSessionTitle ? 'Original task' : 'main', 'Review'] },
				afterCatalog: { session: 'Original task', chats: [usesSessionTitle ? 'Original task' : 'main', 'Review'] },
				afterDiscovery: { session: 'Updated task', chats: [usesSessionTitle ? 'Updated task' : 'main', 'Review'] },
			});
		});
	}

	for (const ctor of [CloudSandboxSessionsProvider, RemoteAgentHostSessionsProvider]) {
		for (const rawId of ['opaque-session-id', 'd3561946-d567-4c65-a1c4-b8fe0ab37c25']) {
			test(`${ctor.name} handles identifier placeholder titles for ${rawId}`, async () => {
				const provider = createProvider(disposables, connection, {
					ctor, noConnection: true, sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				});
				connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: undefined }, undefined);
				const resource = AgentSession.uri('ahp-session', rawId);
				const discovery = { ...metadata, session: resource, summary: 'New remote session' };
				provider.seedSessions([discovery], { updateExisting: true });
				const session = provider.getSessions()[0];
				const titles: string[] = [];
				const capture = () => titles.push(session.title.get(), session.mainChat.get().title.get());
				connection.addSession({ ...discovery, summary: rawId, modifiedTime: 3000 });
				provider.setConnection(connection);
				await timeout(0);
				capture();

				fireSessionAdded(connection, rawId, { session: resource, provider: 'copilot', title: rawId });
				capture();
				connection.fireAction({
					channel: resource.toString(),
					action: { type: ActionType.SessionTitleChanged, title: rawId },
					serverSeq: 1,
					origin: undefined,
				});
				capture();
				connection.fireNotification({
					channel: 'ahp-root://',
					type: NotificationType.SessionSummaryChanged,
					session: resource.toString(),
					changes: { title: rawId },
				});
				capture();

				provider.seedSessions([{ ...discovery, summary: 'Updated task', modifiedTime: 4000 }], { updateExisting: true });
				capture();
				connection.fireAction({
					channel: resource.toString(),
					action: { type: ActionType.SessionTitleChanged, title: 'Useful host title' },
					serverSeq: 2,
					origin: undefined,
				});
				capture();
				provider.seedSessions([{ ...discovery, summary: 'Stale task', modifiedTime: 5000 }], { updateExisting: true });
				capture();
				connection.fireNotification({
					channel: 'ahp-root://',
					type: NotificationType.SessionSummaryChanged,
					session: resource.toString(),
					changes: { title: '7df7ccce-66b6-4aa4-82ba-c69293ff0923' },
				});
				capture();

				const sandbox = ctor === CloudSandboxSessionsProvider;
				assert.deepStrictEqual({ titles, dispatched: connection.dispatchedActions }, {
					titles: [
						...Array.from({ length: 8 }, () => sandbox ? 'New remote session' : rawId),
						...Array.from({ length: 2 }, () => sandbox ? 'Updated task' : rawId),
						'Useful host title', 'Useful host title',
						'Useful host title', 'Useful host title',
						'7df7ccce-66b6-4aa4-82ba-c69293ff0923', '7df7ccce-66b6-4aa4-82ba-c69293ff0923',
					],
					dispatched: [],
				});
			});
		}
	}

	test('discovery repairs cached identifier titles and retains the replacement across reconnect and reload', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		let provider = createSandboxProvider(storageService);
		connection.addSession({ ...metadata, session: backendResource, summary: 'discovered-session' });
		provider.setConnection(connection);
		await timeout(0);
		provider.clearConnection();
		await storageService.flush();
		provider.dispose();

		provider = createSandboxProvider(storageService);
		seed(provider, { summary: undefined });
		const withoutTitle = provider.getSessions()[0].title.get();
		seed(provider);
		const session = provider.getSessions()[0];
		const recovered = session.title.get();
		provider.setConnection(connection);
		await timeout(0);
		const connected = session.title.get();
		provider.clearConnection();
		await storageService.flush();
		provider.dispose();

		provider = createSandboxProvider(storageService);
		seed(provider, { summary: 'Updated task', modifiedTime: 4000 });
		assert.deepStrictEqual({
			withoutTitle,
			recovered,
			connected,
			restored: provider.getSessions()[0].title.get(),
			dispatched: connection.dispatchedActions,
		}, {
			withoutTitle: 'discovered-session',
			recovered: 'Original task',
			connected: 'Original task',
			restored: 'Updated task',
			dispatched: [],
		});
	});

	for (const ctor of [CloudSandboxSessionsProvider, RemoteAgentHostSessionsProvider]) {
		test(`${ctor.name} renaming the Copilot default chat updates the session title`, async () => {
			const provider = createProvider(disposables, connection, {
				ctor, noConnection: true, sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			});
			seed(provider);
			connection.addSession({ ...metadata, session: backendResource });
			provider.setConnection(connection);
			await timeout(0);
			const session = provider.getSessions()[0];

			await provider.renameChat(session.sessionId, session.mainChat.get().resource, 'Renamed task');

			assert.deepStrictEqual({
				sessionTitle: session.title.get(),
				chatTitle: session.mainChat.get().title.get(),
				actions: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
			}, {
				sessionTitle: 'Renamed task',
				chatTitle: 'Renamed task',
				actions: [{ channel: backendResource.toString(), action: { type: ActionType.SessionTitleChanged, title: 'Renamed task' } }],
			});
		});
	}

	test('CLI Copilot main-chat titles follow the session across cache reloads', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const options = { noConnection: true, storageService, sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' } };
		let provider = createProvider(disposables, connection, options);
		provider.seedSessions([{
			...metadata,
			chats: [
				{ chat: URI.parse('ahp-chat:/opaque/main'), kind: 'default', summary: 'discovered-session' },
				{ chat: URI.parse('ahp-chat:/opaque/review'), kind: 'peer', summary: 'Review' },
			],
		}]);
		let session = provider.getSessions()[0];
		const before = session.chats.get().map(chat => chat.title.get());
		await storageService.flush();
		provider.dispose();

		provider = createProvider(disposables, connection, options);
		session = provider.getSessions()[0];
		const restored = session.chats.get().map(chat => chat.title.get());
		connection.addSession({ ...metadata, summary: 'Updated task', modifiedTime: 4000 });
		provider.setConnection(connection);
		await timeout(0);
		assert.deepStrictEqual({
			before,
			restored,
			updated: session.chats.get().map(chat => chat.title.get()),
		}, {
			before: ['Original task', 'Review'],
			restored: ['Original task', 'Review'],
			updated: ['Updated task', 'Review'],
		});
	});

	for (const [application, id, label] of [
		['slack', 'slack', 'Slack'],
		['CUSTOM_cloud_app', 'CUSTOM_cloud_app', 'Custom Cloud App'],
		['agent_tasks_api', 'unknown', 'Unknown'],
		['unknown', 'unknown', 'Unknown'],
	]) {
		for (const discoveredFirst of [true, false]) {
			test(`preserves the discovery application ${application} through host hydration and reload (discovery first: ${discoveredFirst})`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
				const storageService = disposables.add(new InMemoryStorageService());
				const provider = createSandboxProvider(storageService);
				const discoveryMeta = withSessionInitiator(undefined, { name: application });
				if (discoveredFirst) {
					seed(provider, { _meta: discoveryMeta });
				}
				connection.addSession({
					...metadata,
					session: backendResource,
					_meta: withSessionInitiator(undefined, { name: 'vscode-agents-window' }),
				});
				provider.setConnection(connection);
				await timeout(0);
				if (!discoveredFirst) {
					seed(provider, { _meta: discoveryMeta });
				}
				const applications = [provider.getSessions()[0].application.get()];
				provider.clearConnection();
				await storageService.flush();
				provider.dispose();

				const restored = createSandboxProvider(storageService);
				applications.push(restored.getSessions()[0].application.get());
				restored.setConnection(connection);
				await timeout(0);
				seed(restored);
				applications.push(restored.getSessions()[0].application.get());
				seed(restored, { _meta: withSessionInitiator(undefined, { name: 'teams' }) });
				applications.push(restored.getSessions()[0].application.get());

				assert.deepStrictEqual(applications, [
					{ id, label },
					{ id, label },
					{ id, label },
					{ id: 'teams', label: 'Microsoft Teams' },
				]);
			}));
		}
	}

	test('discovery refreshes a provisional session without publishing or replacing it', () => {
		const provider = createSandboxProvider();
		provider.seedProvisionalSession(metadata);
		const seeded = provider.getCachedSession('discovered-session');
		seed(provider, { summary: 'Discovered task', modifiedTime: 4000, project: replacementProject });
		const listedBeforePublish = provider.getSessions().length;
		provider.publishWithheldSession('discovered-session');
		const session = provider.getSessions()[0];

		assert.deepStrictEqual({
			...snapshot(session),
			listedBeforePublish,
			sameSession: session === seeded,
		}, {
			title: 'Discovered task',
			modifiedTime: 4000,
			project: 'owner/replacement',
			listedBeforePublish: 0,
			sameSession: true,
		});
	});

	test('repeated discovery refreshes titles and modified times without replacing the session', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createSandboxProvider();
		seed(provider);
		const session = provider.getSessions()[0];
		await timeout(0);
		const events: { added: number; changed: boolean; removed: number }[] = [];
		disposables.add(provider.onDidChangeSessions(event => events.push({
			added: event.added.length,
			changed: event.changed.length === 1 && event.changed[0] === session,
			removed: event.removed.length,
		})));

		seed(provider, { summary: 'Renamed task', modifiedTime: 4000 });
		await timeout(0);
		seed(provider, { summary: 'Latest task', modifiedTime: 5000 });
		await timeout(0);
		seed(provider, { summary: 'Latest task', modifiedTime: 5000, project: { ...originalProject, uri: URI.parse(originalProject.uri.toString()) } });
		await timeout(0);

		assert.deepStrictEqual({
			...snapshot(session),
			sameSession: provider.getSessions()[0] === session,
			createdAt: session.createdAt.getTime(),
			status: session.status.get(),
			events,
		}, {
			title: 'Latest task',
			modifiedTime: 5000,
			project: 'owner/original',
			sameSession: true,
			createdAt: 1000,
			status: SessionStatus.Completed,
			events: [
				{ added: 0, changed: true, removed: 0 },
				{ added: 0, changed: true, removed: 0 },
			],
		});
	}));

	test('repository replacement and removal survive reload and can be discovered again', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		let provider = createSandboxProvider(storageService);
		seed(provider);
		const projects: (string | undefined)[] = [];
		const identities: boolean[] = [];
		for (const project of [replacementProject, undefined, originalProject]) {
			const session = provider.getSessions()[0];
			seed(provider, { project });
			projects.push(session.workspace.get()?.label);
			identities.push(provider.getSessions()[0] === session);
			await storageService.flush();
			provider.dispose();
			provider = createSandboxProvider(storageService);
			projects.push(provider.getSessions()[0].workspace.get()?.label);
		}

		assert.deepStrictEqual({ projects, identities }, {
			projects: [
				'owner/replacement', 'owner/replacement',
				undefined, undefined,
				'owner/original', 'owner/original',
			],
			identities: [true, true, true],
		});
	});

	test('restored provider summaries pick up later discovery changes and persist their baseline', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const first = createSandboxProvider(storageService);
		first.seedSessions([metadata]);
		await storageService.flush();
		first.dispose();

		const restored = createSandboxProvider(storageService);
		const session = restored.getSessions()[0];
		seed(restored);
		seed(restored, { summary: 'Renamed after restoration', modifiedTime: 4000, project: replacementProject });
		const afterDiscovery = snapshot(session);
		const sameSession = restored.getSessions()[0] === session;
		await storageService.flush();
		restored.dispose();

		const restoredAgain = createSandboxProvider(storageService);
		const beforeNextDiscovery = snapshot(restoredAgain.getSessions()[0]);
		seed(restoredAgain, { summary: 'Latest discovery', modifiedTime: 5000, project: undefined });

		assert.deepStrictEqual({
			afterDiscovery,
			beforeNextDiscovery,
			afterNextDiscovery: snapshot(restoredAgain.getSessions()[0]),
			sameSession,
		}, {
			afterDiscovery: { title: 'Renamed after restoration', modifiedTime: 4000, project: 'owner/replacement' },
			beforeNextDiscovery: { title: 'Renamed after restoration', modifiedTime: 4000, project: 'owner/replacement' },
			afterNextDiscovery: { title: 'Latest discovery', modifiedTime: 5000, project: undefined },
			sameSession: true,
		});
	});

	test('refreshes cached activity alongside discovery-owned fields without accepting an older result', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const first = createSandboxProvider(storageService);
		seed(first, { status: ProtocolSessionStatus.InputNeeded });
		await storageService.flush();
		first.dispose();

		const restored = createSandboxProvider(storageService);
		const session = restored.getSessions()[0];
		seed(restored, { summary: 'Updated task', modifiedTime: 4000, project: replacementProject, status: ProtocolSessionStatus.InputNeeded });
		const afterRestoration = { ...snapshot(session), status: session.status.get() };
		seed(restored, { summary: 'Finished task', modifiedTime: 5000, project: undefined, status: ProtocolSessionStatus.Idle });
		seed(restored, { summary: 'Older task', modifiedTime: 3000, status: ProtocolSessionStatus.InputNeeded });

		assert.deepStrictEqual({ afterRestoration, afterCompletion: { ...snapshot(session), status: session.status.get() } }, {
			afterRestoration: { title: 'Updated task', modifiedTime: 4000, project: 'owner/replacement', status: SessionStatus.NeedsInput },
			afterCompletion: { title: 'Finished task', modifiedTime: 5000, project: undefined, status: SessionStatus.Completed },
		});
	});

	for (const discoveredFirst of [false, true]) {
		test(`discovery preserves host metadata ${discoveredFirst ? 'after a seeded session connects' : 'when the host was discovered first'}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const storageService = disposables.add(new InMemoryStorageService());
			const provider = createSandboxProvider(storageService);
			if (discoveredFirst) {
				seed(provider);
			}
			const hostMetadata = {
				...metadata,
				session: backendResource,
				summary: 'Host title',
				modifiedTime: 9000,
				project: { uri: URI.parse('file:///workspaces/host-repo'), displayName: 'Host repository' },
				workingDirectories: [URI.parse('file:///workspaces/host-repo')],
				status: ProtocolSessionStatus.InProgress,
			};
			connection.addSession(hostMetadata);
			provider.setConnection(connection);
			await timeout(0);
			const session = provider.getSessions()[0];
			seed(provider, { summary: 'Stale discovery', modifiedTime: 3000, project: replacementProject });
			const connected = { ...snapshot(session), status: session.status.get() };
			provider.clearConnection();
			seed(provider, hostMetadata);
			seed(provider, { summary: 'Another stale discovery', modifiedTime: 4000, project: undefined });
			const disconnected = snapshot(session);
			const sameSession = provider.getSessions()[0] === session;
			await storageService.flush();
			provider.dispose();

			const restored = createSandboxProvider(storageService);
			seed(restored, { summary: 'Discovery after reload', modifiedTime: 5000, project: replacementProject });

			assert.deepStrictEqual({
				connected,
				disconnected,
				restored: snapshot(restored.getSessions()[0]),
				sameSession,
			}, {
				connected: { title: 'Host title', modifiedTime: 9000, project: 'Host repository', status: SessionStatus.InProgress },
				disconnected: { title: 'Host title', modifiedTime: 9000, project: 'Host repository' },
				restored: { title: 'Host title', modifiedTime: 9000, project: 'Host repository' },
				sameSession: true,
			});
		}));
	}

	test('updates untouched discovery fields while preserving a host title and live status', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createSandboxProvider();
		seed(provider);
		const session = provider.getSessions()[0];
		connection.addSession({ ...metadata, session: backendResource, summary: 'Host title', status: ProtocolSessionStatus.InProgress });
		provider.setConnection(connection);
		await timeout(0);
		seed(provider, { summary: 'Discovery title', modifiedTime: 4000, project: replacementProject });

		assert.deepStrictEqual({
			...snapshot(session),
			status: session.status.get(),
			sameSession: provider.getSessions()[0] === session,
		}, {
			title: 'Host title',
			modifiedTime: 4000,
			project: 'owner/replacement',
			status: SessionStatus.InProgress,
			sameSession: true,
		});
	}));

	test('does not replace a project cleared by the host or its real working directory', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createSandboxProvider();
		seed(provider);
		const session = provider.getSessions()[0];
		connection.addSession({
			...metadata,
			session: backendResource,
			project: undefined,
			workingDirectories: [URI.parse('file:///workspaces/host-directory')],
		});
		provider.setConnection(connection);
		await timeout(0);
		seed(provider, { summary: 'Discovery title', modifiedTime: 4000, project: replacementProject });

		assert.deepStrictEqual(snapshot(session), {
			title: 'Discovery title',
			modifiedTime: 4000,
			project: 'host-directory',
		});
	}));
});

suite('CloudSandboxSessionsProvider discovery status', () => {
	const disposables = new DisposableStore();
	let connection: MockAgentConnection;

	setup(() => {
		connection = disposables.add(new MockAgentConnection());
	});

	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	function sandbox(storageService?: IStorageService): RemoteAgentHostSessionsProvider {
		return createProvider(disposables, connection, {
			address: 'cloudsandbox:status-test',
			ctor: CloudSandboxSessionsProvider,
			noConnection: true,
			readOnlyWhenDisconnected: true,
			storageService,
		});
	}

	test('fresh discovery replaces a cached activity placeholder without changing user flags', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storage = disposables.add(new InMemoryStorageService());
		const metadata = {
			...createSession('discovered', {
				summary: 'Cached title',
				modifiedTime: 1_000,
				status: ProtocolSessionStatus.Idle | ProtocolSessionStatus.IsRead,
				workingDirectory: URI.file('/remote/project'),
			}),
			session: AgentSession.uri('ahp-session', 'discovered'),
			provider: 'copilot',
		};
		const first = sandbox(storage);
		assert.ok(first instanceof CloudSandboxSessionsProvider);
		first.setTaskArchiveHandler('discovered', async () => { });
		first.seedSessions([metadata]);
		await first.archiveSession(first.getSessions()[0].sessionId);
		await storage.flush();
		first.dispose();

		const restored = sandbox(storage);
		restored.seedSessions([{
			...metadata,
			summary: 'Fresh title',
			modifiedTime: 900,
			workingDirectories: undefined,
			status: ProtocolSessionStatus.InputNeeded,
		}]);
		const session = restored.getSessions()[0];
		assert.deepStrictEqual({
			status: session.status.get(),
			chatStatus: session.mainChat.get().status.get(),
			title: session.title.get(),
			isRead: session.isRead.get(),
			isArchived: session.isArchived.get(),
			updatedAt: session.updatedAt.get().getTime(),
			directory: session.workspace.get()?.folders[0].workingDirectory.path,
		}, {
			status: SessionStatus.NeedsInput,
			chatStatus: SessionStatus.NeedsInput,
			title: 'Cached title',
			isRead: true,
			isArchived: true,
			updatedAt: 1_000,
			directory: '/remote/project',
		});
	}));

	test('rediscovery clears input needed when the source reports a finished turn', () => {
		const provider = sandbox();
		const metadata = createSession('discovered', { modifiedTime: 1_000, status: ProtocolSessionStatus.InputNeeded });
		provider.seedSessions([metadata]);
		const session = provider.getSessions()[0];
		const statuses = [session.mainChat.get().status.get()];
		provider.seedSessions([{ ...metadata, modifiedTime: 2_000, status: ProtocolSessionStatus.Idle }]);
		statuses.push(session.mainChat.get().status.get());
		provider.seedSessions([metadata]);
		statuses.push(session.mainChat.get().status.get());
		assert.deepStrictEqual(statuses, [SessionStatus.NeedsInput, SessionStatus.Completed, SessionStatus.Completed]);
	});

	test('connection availability does not change the last reported sandbox activity', () => {
		const provider = sandbox();
		provider.setAuthenticationPending(false);
		provider.seedSessions([createSession('question', { status: ProtocolSessionStatus.InputNeeded })]);
		const session = provider.getSessions()[0];
		const chat = session.mainChat.get();
		const states = [
			RemoteAgentHostConnectionStatus.disconnected,
			RemoteAgentHostConnectionStatus.connected,
			RemoteAgentHostConnectionStatus.disconnectedBecause(AgentHostTransportFailureReason.HostNotRunning),
		].map(status => {
			provider.setConnectionStatus(status);
			return { status: chat.status.get(), interactivity: chat.interactivity.get() };
		});
		assert.deepStrictEqual(states, [
			{ status: SessionStatus.NeedsInput, interactivity: ChatInteractivity.DraftOnly },
			{ status: SessionStatus.NeedsInput, interactivity: ChatInteractivity.Full },
			{ status: SessionStatus.NeedsInput, interactivity: ChatInteractivity.DraftOnly },
		]);
	});

	test('discovery with no activity does not manufacture completion', () => {
		const provider = sandbox();
		const metadata = createSession('question', { modifiedTime: 1_000, status: ProtocolSessionStatus.InputNeeded });
		provider.seedSessions([metadata]);
		provider.seedSessions([{ ...metadata, status: undefined, modifiedTime: 2_000 }]);
		assert.deepStrictEqual(provider.getSessions().map(session => session.mainChat.get().status.get()), [SessionStatus.NeedsInput]);
	});

	test('discovery cannot replace a host status, including after disconnection', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = sandbox();
		const metadata = createSession('discovered', { modifiedTime: 1_000, status: ProtocolSessionStatus.InputNeeded });
		provider.seedSessions([metadata]);
		connection.addSession({ ...metadata, status: ProtocolSessionStatus.Idle });
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		const before = session.status.get();
		provider.clearConnection();
		provider.seedSessions([{ ...metadata, modifiedTime: 2_000 }]);
		assert.deepStrictEqual({ before, after: session.status.get() }, {
			before: SessionStatus.Completed,
			after: SessionStatus.Completed,
		});
	}));
});

suite('CloudSandboxSessionsProvider renaming', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const backendUri = AgentSession.uri('ahp-session', 'sandbox-session');
	const metadata = { ...createSession('sandbox-session', { provider: 'copilot', summary: 'Old title' }), session: backendUri, provider: 'copilot' };

	class TestSandboxProvider extends CloudSandboxSessionsProvider {
		refresh(): Promise<void> { return this._refreshSessions(); }
	}

	function createSandbox(provisional = false, chatService?: IChatService, storageService?: IStorageService): { provider: TestSandboxProvider; connection: MockAgentConnection; renamed: string[] } {
		const connection = store.add(new MockAgentConnection());
		connection.addSession({ ...metadata, session: backendUri });
		const provider = createProvider(store.add(new DisposableStore()), connection, {
			address: 'cloudsandbox:rename-test', ctor: TestSandboxProvider,
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' }, noConnection: true,
			chatService,
			storageService,
		}) as TestSandboxProvider;
		const renamed: string[] = [];
		provider.setTaskRenameHandler('sandbox-session', async title => { renamed.push(title); });
		if (provisional) {
			provider.seedProvisionalSession(metadata);
		} else {
			provider.seedSessions([metadata], { updateExisting: true });
		}
		return { provider, connection, renamed };
	}

	for (const nativeProvider of ['copilotcli', 'codex', 'claude']) {
		test(`task rename and removal retain a colliding ${nativeProvider} session`, async () => {
			const connection = store.add(new MockAgentConnection());
			const provider = createProvider(store.add(new DisposableStore()), connection, {
				address: 'cloudsandbox:rename-test', ctor: TestSandboxProvider,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' }, noConnection: true,
			}) as TestSandboxProvider;
			const renamed: string[] = [];
			provider.setTaskRenameHandler('sandbox-session', async title => { renamed.push(title); });
			provider.seedSessions([createSession('sandbox-session', { provider: nativeProvider }), metadata]);
			const other = provider.getSessions().find(session => session instanceof AgentHostSessionAdapter && session.agentProvider === nativeProvider);
			const task = provider.getCachedSession('sandbox-session');
			assert.ok(other && task);
			const otherTitle = other.title.get();

			await assert.rejects(provider.renameSession(other.sessionId, 'Other title'), /Connect to the environment/);
			provider.removeDeletedSession('sandbox-session');

			assert.deepStrictEqual({
				taskBackend: task instanceof AgentHostSessionAdapter ? task.backendUri.toString() : undefined,
				renamed,
				cachedTask: provider.getCachedSession('sandbox-session'),
				remaining: provider.getSessions().map(session => session.sessionId),
				otherTitleUnchanged: other.title.get() === otherTitle,
			}, {
				taskBackend: backendUri.toString(),
				renamed: [],
				cachedTask: undefined,
				remaining: [other.sessionId],
				otherTitleUnchanged: true,
			});
		});
	}

	test('renames a disconnected task and its default chat without connecting', async () => {
		const { provider, connection, renamed } = createSandbox();
		const session = provider.getSessions()[0];
		await provider.renameChat(session.sessionId, session.mainChat.get().resource, 'New title');
		assert.deepStrictEqual({
			taskRenames: renamed, title: session.title.get(), chatTitle: session.mainChat.get().title.get(),
			dispatched: connection.dispatchedActions,
		}, { taskRenames: ['New title'], title: 'New title', chatTitle: 'New title', dispatched: [] });
	});

	test('renames the task and dispatches to the advertised host session when connected', async () => {
		const { provider, connection, renamed } = createSandbox();
		provider.setConnection(connection);
		await provider.refresh();
		const session = provider.getSessions()[0];
		await provider.renameSession(session.sessionId, 'New title');
		assert.deepStrictEqual({
			taskRenames: renamed, title: session.title.get(),
			dispatched: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
		}, {
			taskRenames: ['New title'], title: 'New title',
			dispatched: [{ channel: backendUri.toString(), action: { type: ActionType.SessionTitleChanged, title: 'New title' } }],
		});
	});

	test('does not replay an offline rename when connecting', async () => {
		const { provider, connection } = createSandbox();
		await provider.renameSession(provider.getSessions()[0].sessionId, 'New title');
		provider.setConnection(connection);
		await provider.refresh();
		assert.deepStrictEqual({
			title: provider.getSessions()[0].title.get(), dispatchCount: connection.dispatchedActions.length,
		}, { title: 'Old title', dispatchCount: 0 });
	});

	for (const connected of [false, true]) {
		test(`preserves an explicit identifier rename through stale discovery and host echo (connected: ${connected})`, async () => {
			const { provider, connection, renamed } = createSandbox();
			if (connected) {
				provider.setConnection(connection);
				await provider.refresh();
			}
			const session = provider.getSessions()[0];
			await provider.renameSession(session.sessionId, 'sandbox-session');
			provider.seedSessions([metadata], { updateExisting: true });
			const afterDiscovery = session.title.get();
			if (!connected) {
				connection.addSession({ ...metadata, summary: 'sandbox-session' });
				provider.setConnection(connection);
				await provider.refresh();
			}
			connection.fireAction({
				channel: backendUri.toString(),
				action: { type: ActionType.SessionTitleChanged, title: 'sandbox-session' },
				serverSeq: 1,
				origin: undefined,
			});

			assert.deepStrictEqual({
				afterDiscovery,
				title: session.title.get(),
				chatTitle: session.mainChat.get().title.get(),
				renamed,
				dispatched: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
			}, {
				afterDiscovery: 'sandbox-session',
				title: 'sandbox-session',
				chatTitle: 'sandbox-session',
				renamed: ['sandbox-session'],
				dispatched: connected ? [{ channel: backendUri.toString(), action: { type: ActionType.SessionTitleChanged, title: 'sandbox-session' } }] : [],
			});
		});
	}

	test('preserves an explicit identifier rename through cache restore and discovery', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const first = createSandbox(false, undefined, storageService);
		await first.provider.renameSession(first.provider.getSessions()[0].sessionId, 'sandbox-session');
		await storageService.flush();
		first.provider.dispose();

		const restored = createSandbox(false, undefined, storageService);
		const session = restored.provider.getSessions()[0];
		const afterRestore = session.title.get();
		restored.connection.addSession({ ...metadata, summary: 'sandbox-session' });
		restored.provider.setConnection(restored.connection);
		await restored.provider.refresh();
		restored.provider.seedSessions([metadata], { updateExisting: true });

		assert.deepStrictEqual({
			afterRestore,
			title: session.title.get(),
			chatTitle: session.mainChat.get().title.get(),
			dispatched: restored.connection.dispatchedActions,
		}, {
			afterRestore: 'sandbox-session',
			title: 'sandbox-session',
			chatTitle: 'sandbox-session',
			dispatched: [],
		});
	});

	test('accepts subsequent host title changes without replaying the rename', async () => {
		const { provider, connection } = createSandbox();
		provider.setConnection(connection);
		await provider.refresh();
		await provider.renameSession(provider.getSessions()[0].sessionId, 'New title');
		connection.addSession({ ...metadata, session: backendUri, summary: 'Peer title' });
		provider.clearConnection();
		provider.setConnection(connection);
		await provider.refresh();
		assert.deepStrictEqual({
			title: provider.getSessions()[0].title.get(), dispatchCount: connection.dispatchedActions.length,
		}, { title: 'Peer title', dispatchCount: 1 });
	});

	test('does not change the local title when Mission Control rejects the rename', async () => {
		const { provider, connection } = createSandbox();
		provider.setTaskRenameHandler('sandbox-session', async () => { throw new Error('task rename rejected'); });
		const session = provider.getSessions()[0];
		await assert.rejects(provider.renameSession(session.sessionId, 'New title'), /task rename rejected/);
		assert.deepStrictEqual({ title: session.title.get(), dispatched: connection.dispatchedActions }, { title: 'Old title', dispatched: [] });
	});

	test('dispatches the first prompt once after an initial task rename returns HTTP 500', async () => {
		const sent: { resource: string; query: string }[] = [];
		const chatService = new class extends mock<IChatService>() {
			override readonly onDidAcceptRequest = Event.None;
			override async acquireOrLoadSession() {
				return new ImmortalReference(new class extends mock<IChatModel>() { }());
			}
			override async sendRequest(resource: URI, query: string): Promise<ChatSendResult> {
				sent.push({ resource: resource.toString(), query });
				return { kind: 'sent', data: upcastPartial<IChatSendRequestData>({}) };
			}
		}();
		const { provider, connection } = createSandbox(true, chatService);
		provider.setTaskRenameHandler('sandbox-session', async () => { throw new CloudSandboxRequestError(500, 'task rename failed'); });
		const session = provider.getCachedSession('sandbox-session')!;

		await provider.setInitialSessionTitle(session.sessionId, 'First prompt');
		provider.setConnection(connection);
		await provider.refresh();
		const chat = session.mainChat.get();
		const committed = await provider.sendRequest(session.sessionId, chat.resource, { query: 'First prompt' });

		assert.deepStrictEqual({
			sent,
			committed: committed === session,
			title: committed.title.get(),
		}, {
			sent: [{ resource: chat.resource.toString(), query: 'First prompt' }],
			committed: true,
			title: 'First prompt',
		});
	});

	for (const status of [408, 429, 500, 502, 503, 504]) {
		test(`retains and applies the initial title after a transient task rename failure: HTTP ${status}`, async () => {
			const { provider, connection } = createSandbox(true);
			const taskRenames: string[] = [];
			provider.setTaskRenameHandler('sandbox-session', async title => {
				taskRenames.push(title);
				throw new CloudSandboxRequestError(status, 'task rename failed');
			});
			const session = provider.getCachedSession('sandbox-session')!;
			await provider.setInitialSessionTitle(session.sessionId, 'First prompt');
			const provisionalTitle = session.title.get();
			provider.setConnection(connection);
			await provider.refresh();

			assert.deepStrictEqual({
				provisionalTitle,
				title: session.title.get(),
				taskRenames,
				dispatched: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
			}, {
				provisionalTitle: 'First prompt',
				title: 'First prompt',
				taskRenames: ['First prompt'],
				dispatched: [{ channel: backendUri.toString(), action: { type: ActionType.SessionTitleChanged, title: 'First prompt' } }],
			});
		});

		test(`explicit renames still reject transient task failures: HTTP ${status}`, async () => {
			const { provider, connection } = createSandbox(true);
			const error = new CloudSandboxRequestError(status, 'task rename failed');
			provider.setTaskRenameHandler('sandbox-session', async () => { throw error; });
			const session = provider.getCachedSession('sandbox-session')!;
			await assert.rejects(provider.renameSession(session.sessionId, 'New title'), error);
			provider.setConnection(connection);
			await provider.refresh();

			assert.deepStrictEqual({ title: session.title.get(), dispatched: connection.dispatchedActions }, { title: 'Old title', dispatched: [] });
		});
	}

	for (const error of [
		new CancellationError(),
		new Error('Unexpected rename failure'),
		...([400, 401, 403, 404, 422].map(status => new CloudSandboxRequestError(status, `task rename failed: HTTP ${status}`))),
	]) {
		test(`initial title still rejects non-transient failures: ${error.message}`, async () => {
			const { provider, connection } = createSandbox(true);
			provider.setTaskRenameHandler('sandbox-session', async () => { throw error; });
			const session = provider.getCachedSession('sandbox-session')!;
			await assert.rejects(provider.setInitialSessionTitle(session.sessionId, 'First prompt'), error);
			provider.setConnection(connection);
			await provider.refresh();

			assert.deepStrictEqual({ title: session.title.get(), dispatched: connection.dispatchedActions }, { title: 'Old title', dispatched: [] });
		});
	}

	test('does not queue a provisional rename rejected by Mission Control', async () => {
		const { provider, connection } = createSandbox(true);
		const session = provider.getCachedSession('sandbox-session')!;
		provider.setTaskRenameHandler('sandbox-session', async () => { throw new Error('task rename rejected'); });
		await assert.rejects(provider.renameSession(session.sessionId, 'New title'), /task rename rejected/);
		provider.setConnection(connection);
		await provider.refresh();

		assert.deepStrictEqual({
			title: session.title.get(),
			dispatched: connection.dispatchedActions,
		}, {
			title: 'Old title',
			dispatched: [],
		});
	});

	test('does not update a session deleted while task rename is in flight', async () => {
		const { provider, connection } = createSandbox();
		const pending = new DeferredPromise<void>();
		provider.setTaskRenameHandler('sandbox-session', () => pending.p);
		const session = provider.getSessions()[0];
		const rename = provider.renameSession(session.sessionId, 'New title');
		provider.removeDeletedSession('sandbox-session');
		await pending.complete();
		await assert.rejects(rename, CancellationError);
		assert.deepStrictEqual({
			sessions: provider.getSessions(), dispatchCount: connection.dispatchedActions.length,
		}, { sessions: [], dispatchCount: 0 });
	});

	test('cancels initial title synchronization when the session is deleted during a transient task failure', async () => {
		const { provider, connection } = createSandbox(true);
		const pending = new DeferredPromise<void>();
		provider.setTaskRenameHandler('sandbox-session', () => pending.p);
		const session = provider.getCachedSession('sandbox-session')!;
		const title = provider.setInitialSessionTitle(session.sessionId, 'First prompt');
		const rejected = assert.rejects(title, CancellationError);
		provider.removeDeletedSession('sandbox-session');
		await pending.error(new CloudSandboxRequestError(500, 'task rename failed'));
		await rejected;
		assert.deepStrictEqual({ sessions: provider.getSessions(), dispatched: connection.dispatchedActions }, { sessions: [], dispatched: [] });
	});

	test('keeps sessions not owned by the task on AHP and reports unavailable offline renames', async () => {
		const { provider, connection, renamed } = createSandbox();
		provider.seedSessions([createSession('additional-session', { provider: 'copilot' })]);
		const session = provider.getSessions().find(session => AgentSession.id(session.resource) === 'additional-session')!;
		await assert.rejects(provider.renameSession(session.sessionId, 'New title'), /Connect to the environment/);
		connection.addSession(createSession('additional-session', { provider: 'ahp-session' }));
		provider.setConnection(connection);
		await provider.refresh();
		await provider.renameSession(session.sessionId, 'New title');
		assert.deepStrictEqual({
			taskRenames: renamed, channels: connection.dispatchedActions.map(action => action.channel),
		}, { taskRenames: [], channels: ['ahp-session:/additional-session'] });
	});

});

suite('CloudSandboxSessionsProvider history retention', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestSandboxProvider extends CloudSandboxSessionsProvider {
		refreshFromHost(): Promise<void> {
			return this._refreshSessions();
		}
	}

	for (const connectedBeforeDiscovery of [false, true]) {
		test(`retains an inventory-owned session through empty listings (connectedBeforeDiscovery=${connectedBeforeDiscovery})`, async () => {
			const metadata = createSession('recorded-session', {
				session: URI.parse('ahp-session:/recorded-session'), provider: 'copilot', summary: 'Recorded title',
			});
			let hostSessions: IAgentSessionMetadata[] = [];
			const connection = store.add(new class extends MockAgentConnection {
				override async listSessions(): Promise<IAgentSessionMetadata[]> { return hostSessions; }
			}());
			const provider = createProvider(store.add(new DisposableStore()), connection, {
				ctor: TestSandboxProvider, noConnection: true,
				address: 'cloudsandbox:history-retention',
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				deleteSessionsOnDemand: {
					ownsSession: session => extUri.isEqual(session, metadata.session),
					deleteSessions: async () => { },
				},
			});
			assert.ok(provider instanceof TestSandboxProvider);
			if (connectedBeforeDiscovery) {
				provider.setConnection(connection);
				await timeout(0);
			}
			provider.seedSessions([metadata]);
			const original = provider.getCachedSession('recorded-session');
			assert.ok(original);
			const removed: ISession[] = [];
			store.add(provider.onDidChangeSessions(delta => removed.push(...delta.removed)));
			if (!connectedBeforeDiscovery) {
				provider.setConnection(connection);
				await timeout(0);
			}
			await provider.refreshFromHost();
			const initiallyRetained = provider.getCachedSession('recorded-session') === original;

			hostSessions = [
				{ ...metadata, summary: 'Live title', modifiedTime: 3000 },
				createSession('recorded-session', { provider: 'codex', summary: 'Other provider' }),
			];
			await provider.refreshFromHost();
			const updatedInPlace = provider.getCachedSession('recorded-session') === original && original.title.get() === 'Live title';
			const other = provider.getSessions().find(session => session !== original);
			assert.ok(other);

			hostSessions = [createSession('companion', { session: URI.parse('ahp-session:/companion'), provider: 'copilot' })];
			await provider.refreshFromHost();
			const retainedInPartialList = provider.getCachedSession('recorded-session') === original;
			const companion = provider.getCachedSession('companion');
			assert.ok(companion);
			hostSessions = [];
			await provider.refreshFromHost();
			provider.clearConnection();
			provider.setConnection(connection);
			await timeout(0);
			await provider.refreshFromHost();
			assert.deepStrictEqual({
				initiallyRetained, updatedInPlace, retainedInPartialList,
				retained: provider.getSessions().map(session => session === original),
				removed: removed.map(session => session.sessionId),
			}, { initiallyRetained: true, updatedInPlace: true, retainedInPartialList: true, retained: [true], removed: [other.sessionId, companion.sessionId] });

			provider.removeDeletedSession('recorded-session');
			await provider.refreshFromHost();
			assert.deepStrictEqual({
				remaining: provider.getSessions(), removed: removed.map(session => session.sessionId),
			}, { remaining: [], removed: [other.sessionId, companion.sessionId, original.sessionId] });
		});
	}
});

suite('CloudSandboxSessionsProvider deletion', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const targetProvider of ['codex', 'claude']) {
		test(`owner-managed deletion retains provider identity for colliding raw IDs (${targetProvider})`, async () => {
			const metadata = ['codex', 'claude'].map(provider => createSession('shared', { provider }));
			const connection = store.add(new class extends MockAgentConnection {
				override async listSessions(): Promise<IAgentSessionMetadata[]> { return metadata; }
			}());
			const ownerDeleted: string[] = [];
			const provider = createProvider(store.add(new DisposableStore()), connection, {
				deleteSessionsOnDemand: {
					ownsSession: session => session.toString() === 'codex:/shared',
					deleteSessions: async sessions => { ownerDeleted.push(...sessions.map(session => session.toString())); },
				},
			});
			await timeout(0);
			const session = provider.getSessions().find(session => session.resource.scheme.endsWith(`-${targetProvider}`));
			assert.ok(session);
			await provider.deleteSession(session.sessionId);
			assert.deepStrictEqual({
				ownerDeleted,
				hostDeleted: connection.disposedSessions.map(session => session.toString()),
			}, targetProvider === 'codex' ? { ownerDeleted: ['codex:/shared'], hostDeleted: [] } : { ownerDeleted: [], hostDeleted: ['claude:/shared'] });
		});
	}

	for (const targets of [['additional-session'], ['sandbox-session', 'additional-session'], ['additional-session', 'sandbox-session']]) {
		test(`routes mixed catalogs to their deletion owners: ${targets.join(', ')}`, async () => {
			const operations: string[] = [];
			const connection = store.add(new class extends MockAgentConnection {
				override async disposeSession(session: URI): Promise<void> {
					operations.push(`ahp:${session.toString()}`);
					await super.disposeSession(session);
				}
			}());
			const metadata = ['sandbox-session', 'additional-session'].map(id => createSession(id, { provider: 'copilot' }));
			for (const session of metadata) {
				connection.addSession({ ...session, session: session.session.with({ scheme: 'ahp-session' }) });
			}
			const provider = createProvider(store.add(new DisposableStore()), connection, {
				address: 'cloudsandbox:mixed-delete',
				ctor: CloudSandboxSessionsProvider,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				noConnection: true,
				deleteSessionsOnDemand: {
					ownsSession: session => session.toString() === 'ahp-session:/sandbox-session',
					deleteSessions: async ids => {
						operations.push(`missionControl:${ids.map(session => AgentSession.id(session)).join(',')}`);
						for (const id of ids) {
							sandbox.removeDeletedSession(AgentSession.id(id));
						}
						provider.clearConnection();
					},
				},
			});
			const sandbox = provider as CloudSandboxSessionsProvider;
			provider.setConnection(connection);
			await timeout(0);
			provider.seedSessions(metadata);
			const sessions = targets.map(id => sandbox.getCachedSession(id)!);
			await provider.deleteSessions(sessions.map(session => session.sessionId));
			assert.deepStrictEqual({
				supportsDelete: sessions.map(session => session.capabilities.get().supportsDelete),
				operations,
				remaining: provider.getSessions().map(session => AgentSession.id(session.resource)),
			}, {
				supportsDelete: targets.map(() => true),
				operations: ['ahp:ahp-session:/additional-session', ...(targets.includes('sandbox-session') ? ['missionControl:sandbox-session'] : [])],
				remaining: targets.includes('sandbox-session') ? [] : ['sandbox-session'],
			});
		});
	}

	test('does not delete the Mission Control task when a mixed batch fails on AHP', async () => {
		const connection = store.add(new class extends MockAgentConnection {
			override async disposeSession(): Promise<void> {
				throw new Error('AHP deletion rejected');
			}
		}());
		const owned: string[] = [];
		const metadata = [createSession('sandbox-session'), createSession('additional-session')];
		for (const session of metadata) {
			connection.addSession(session);
		}
		const provider = createProvider(store.add(new DisposableStore()), connection, {
			ctor: CloudSandboxSessionsProvider,
			deleteSessionsOnDemand: {
				ownsSession: session => session.toString() === 'copilotcli:/sandbox-session',
				deleteSessions: async ids => { owned.push(...ids.map(session => session.toString())); },
			},
		});
		provider.seedSessions(metadata);
		const sessions = provider.getSessions();
		await assert.rejects(provider.deleteSessions(sessions.map(session => session.sessionId)), /AHP deletion rejected/);
		assert.deepStrictEqual({ owned, remaining: provider.getSessions().map(session => AgentSession.id(session.resource)) }, {
			owned: [], remaining: ['sandbox-session', 'additional-session'],
		});
	});

	for (const connected of [false, true]) {
		test(`deletes through the inventory owner without AHP: connected=${connected}`, async () => {
			const connection = store.add(new MockAgentConnection());
			const deleted: string[][] = [];
			const removed: string[] = [];
			let connects = 0;
			const provider = createProvider(store.add(new DisposableStore()), connection, {
				address: 'cloudsandbox:delete-test',
				ctor: CloudSandboxSessionsProvider,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				noConnection: true,
				readOnlyWhenDisconnected: true,
				connectOnDemand: async () => { connects++; },
				deleteSessionsOnDemand: {
					ownsSession: session => session.toString() === 'ahp-session:/sandbox-session',
					deleteSessions: async ids => {
						deleted.push(ids.map(session => AgentSession.id(session)));
						for (const id of ids) {
							sandbox.removeDeletedSession(AgentSession.id(id));
						}
					},
				},
			});
			const sandbox = provider as CloudSandboxSessionsProvider;
			const metadata = createSession('sandbox-session', { provider: 'copilot' });
			if (connected) {
				connection.addSession({ ...metadata, session: AgentSession.uri('ahp-session', 'sandbox-session') });
				provider.setConnection(connection);
				await timeout(0);
			}
			provider.seedSessions([metadata]);
			const session = provider.getSessions()[0];
			store.add(provider.onDidChangeSessions(event => removed.push(...event.removed.map(session => session.sessionId))));
			const supportsDelete = session.capabilities.get().supportsDelete;
			await provider.deleteSession(session.sessionId);
			assert.deepStrictEqual({
				supportsDelete, deleted, removed, connects,
				hostDeletions: connection.disposedSessions, remaining: provider.getSessions().map(session => session.sessionId),
			}, {
				supportsDelete: true, deleted: [['sandbox-session']], removed: [session.sessionId],
				connects: 0, hostDeletions: [], remaining: [],
			});
		});
	}

	test('keeps cached sessions when owner deletion fails', async () => {
		const connection = store.add(new MockAgentConnection());
		const provider = createProvider(store.add(new DisposableStore()), connection, {
			ctor: CloudSandboxSessionsProvider, noConnection: true,
			deleteSessionsOnDemand: {
				ownsSession: session => session.toString() === 'copilotcli:/sandbox-session',
				deleteSessions: async () => { throw new Error('Mission Control rejected deletion'); },
			},
		});
		provider.seedSessions([createSession('sandbox-session')]);
		const session = provider.getSessions()[0];
		await assert.rejects(provider.deleteSession(session.sessionId), /rejected deletion/);
		assert.deepStrictEqual(provider.getSessions(), [session]);
	});
});

suite('CloudSandboxSessionsProvider archiving', () => {
	const disposables = new DisposableStore();
	const backendResource = AgentSession.uri('ahp-session', 'sandbox-session');
	const metadata = {
		...createSession('sandbox-session', { provider: 'copilot', summary: 'Sandbox Session' }),
		session: backendResource,
		provider: 'copilot',
	};
	let connection: MockAgentConnection;

	setup(() => {
		connection = disposables.add(new MockAgentConnection());
	});

	teardown(() => {
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	function createSandboxProvider(overrides?: { storageService?: IStorageService; connectOnDemand?: () => Promise<void>; setArchived?: (archived: boolean) => Promise<void>; deleteSessionsOnDemand?: IRemoteAgentHostSessionsProviderConfig['deleteSessionsOnDemand'] }): CloudSandboxSessionsProvider {
		const provider = createProvider(disposables, connection, {
			address: 'cloudsandbox:archive-test',
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			ctor: CloudSandboxSessionsProvider,
			noConnection: true,
			...overrides,
		});
		assert.ok(provider instanceof CloudSandboxSessionsProvider);
		provider.setTaskArchiveHandler('sandbox-session', overrides?.setArchived ?? (async () => { }));
		return provider;
	}

	for (const nativeProvider of ['copilotcli', 'codex', 'claude']) {
		test(`task archive ownership does not claim a colliding ${nativeProvider} session`, async () => {
			const taskArchives: boolean[] = [];
			const provider = createSandboxProvider({ setArchived: async archived => { taskArchives.push(archived); } });
			provider.seedSessions([metadata, createSession('sandbox-session', { provider: nativeProvider })]);
			const other = provider.getSessions().find(session => session instanceof AgentHostSessionAdapter && session.agentProvider === nativeProvider);
			const task = provider.getSessions().find(session => session instanceof AgentHostSessionAdapter && session.agentProvider === 'copilot');
			assert.ok(other && task);

			await provider.archiveSession(other.sessionId);
			await provider.archiveSession(task.sessionId);
			const archived = task.isArchived.get();
			provider.setSessionArchived('sandbox-session', false);

			assert.deepStrictEqual({
				taskArchives,
				archived,
				unarchived: task.isArchived.get(),
				otherArchived: other.isArchived.get(),
				hostActions: connection.dispatchedActions,
			}, { taskArchives: [true], archived: true, unarchived: false, otherArchived: true, hostActions: [] });
		});
	}

	test('archives and unarchives the owning task without connecting or dispatching host actions', async () => {
		let connectCalls = 0;
		const taskArchives: boolean[] = [];
		const provider = createSandboxProvider({
			connectOnDemand: async () => { connectCalls++; },
			setArchived: async archived => { taskArchives.push(archived); },
		});
		provider.seedSessions([metadata]);
		const session = provider.getSessions()[0];
		const archivedStates: boolean[] = [];
		disposables.add(autorun(reader => archivedStates.push(session.isArchived.read(reader))));

		await provider.archiveSession(session.sessionId);
		await provider.unarchiveSession(session.sessionId);

		assert.deepStrictEqual({
			archivedStates,
			connectCalls,
			hostActions: connection.dispatchedActions,
			taskArchives,
		}, {
			archivedStates: [false, true, false],
			connectCalls: 0,
			hostActions: [],
			taskArchives: [true, false],
		});
	});

	test('keeps archive handlers for multiple tasks in one environment', async () => {
		const mutations: string[] = [];
		const provider = createSandboxProvider({ setArchived: async archived => { mutations.push(`first:${archived}`); } });
		provider.setTaskArchiveHandler('second-session', async archived => { mutations.push(`second:${archived}`); });
		provider.seedSessions([metadata, { ...metadata, session: AgentSession.uri('ahp-session', 'second-session') }]);
		const sessions = provider.getSessions();
		for (const session of sessions) {
			await provider.archiveSession(session.sessionId);
		}
		await provider.unarchiveSession(sessions[0].sessionId);
		assert.deepStrictEqual({ mutations, archived: sessions.map(session => session.isArchived.get()), actions: connection.dispatchedActions }, {
			mutations: ['first:true', 'second:true', 'first:false'], archived: [false, true], actions: [],
		});
	});

	test('marks recorded conversations read and unread offline and persists the state', async () => {
		const storage = disposables.add(new InMemoryStorageService());
		const provider = createSandboxProvider({ storageService: storage });
		provider.seedSessions([{ ...metadata, status: ProtocolSessionStatus.Idle }]);
		const session = provider.getSessions()[0];
		const states = [session.mainChat.get().isRead.get()];
		await provider.setChatReadState(session.sessionId, session.mainChat.get().resource, true);
		states.push(session.mainChat.get().isRead.get());
		await storage.flush();
		provider.dispose();
		const restored = createSandboxProvider({ storageService: storage });
		const restoredSession = restored.getSessions()[0];
		states.push(restoredSession.mainChat.get().isRead.get());
		await restored.setChatReadState(restoredSession.sessionId, restoredSession.mainChat.get().resource, false);
		states.push(restoredSession.mainChat.get().isRead.get());
		assert.deepStrictEqual({ states, actions: connection.dispatchedActions }, { states: [false, true, true, false], actions: [] });
	});

	test('marks recorded conversations read and unread when the connected host has no matching chat', async () => {
		const storage = disposables.add(new InMemoryStorageService());
		const deleteSessionsOnDemand: IRemoteAgentHostSessionsProviderConfig['deleteSessionsOnDemand'] = {
			ownsSession: session => extUri.isEqual(session, backendResource),
			deleteSessions: async () => { },
		};
		const provider = createSandboxProvider({ storageService: storage, deleteSessionsOnDemand });
		provider.seedSessions([{ ...metadata, status: ProtocolSessionStatus.Idle }]);
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		const states = [session.mainChat.get().isRead.get()];

		await provider.setChatReadState(session.sessionId, session.mainChat.get().resource, true);
		states.push(session.mainChat.get().isRead.get());
		await storage.flush();
		provider.dispose();

		const restored = createSandboxProvider({ storageService: storage, deleteSessionsOnDemand });
		restored.setConnection(connection);
		await timeout(0);
		const restoredSession = restored.getSessions()[0];
		states.push(restoredSession.mainChat.get().isRead.get());
		await restored.setChatReadState(restoredSession.sessionId, restoredSession.mainChat.get().resource, false);
		states.push(restoredSession.mainChat.get().isRead.get());

		assert.deepStrictEqual({ states, actions: connection.dispatchedActions }, { states: [false, true, true, false], actions: [] });
	});

	test('dispatches read-state changes for a chat advertised by the connected host', async () => {
		const provider = createSandboxProvider();
		const backendChat = URI.parse('conversation://tenant/recorded-main');
		connection.addSession({
			...metadata,
			status: ProtocolSessionStatus.Idle,
			chats: [{ chat: backendChat, kind: 'default', isRead: false }],
		});
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		await provider.setChatReadState(session.sessionId, session.mainChat.get().resource, true);
		const read = session.mainChat.get().isRead.get();
		await provider.setChatReadState(session.sessionId, session.mainChat.get().resource, false);

		assert.deepStrictEqual({
			read,
			unread: !session.mainChat.get().isRead.get(),
			actions: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
		}, {
			read: true,
			unread: true,
			actions: [
				{ channel: backendChat.toString(), action: { type: ActionType.ChatIsReadChanged, isRead: true } },
				{ channel: backendChat.toString(), action: { type: ActionType.ChatIsReadChanged, isRead: false } },
			],
		});
	});

	test('retains archive state when Mission Control rejects a mutation', async () => {
		const provider = createSandboxProvider({ setArchived: async () => { throw new Error('archive rejected'); } });
		provider.seedSessions([metadata]);
		const session = provider.getSessions()[0];
		await assert.rejects(provider.archiveSession(session.sessionId), /archive rejected/);
		const afterArchive = session.isArchived.get();
		provider.setSessionArchived('sandbox-session', true);
		await assert.rejects(provider.unarchiveSession(session.sessionId), /archive rejected/);
		assert.deepStrictEqual({ afterArchive, afterUnarchive: session.isArchived.get() }, { afterArchive: false, afterUnarchive: true });
	});

	test('serializes task mutations and changes local state only after success', async () => {
		const pending = new DeferredPromise<void>();
		const entered = new DeferredPromise<void>();
		const mutations: boolean[] = [];
		const provider = createSandboxProvider({
			setArchived: async archived => {
				mutations.push(archived);
				if (archived) {
					await entered.complete();
					await pending.p;
				}
			}
		});
		provider.seedSessions([metadata]);
		const session = provider.getSessions()[0];
		const archive = provider.archiveSession(session.sessionId);
		await entered.p;
		const unarchive = provider.unarchiveSession(session.sessionId);
		const before = { archived: session.isArchived.get(), mutations: [...mutations] };
		await pending.complete();
		await Promise.all([archive, unarchive]);
		assert.deepStrictEqual({ before, after: { archived: session.isArchived.get(), mutations } }, {
			before: { archived: false, mutations: [true] },
			after: { archived: false, mutations: [true, false] },
		});
	});

	test('cancels queued task mutations when the provider is disposed', async () => {
		const pending = new DeferredPromise<void>();
		const entered = new DeferredPromise<void>();
		const mutations: boolean[] = [];
		const provider = createSandboxProvider({
			setArchived: async archived => {
				mutations.push(archived);
				await entered.complete();
				await pending.p;
			},
		});
		provider.seedSessions([metadata]);
		const session = provider.getSessions()[0];
		const archive = assert.rejects(provider.archiveSession(session.sessionId), CancellationError);
		await entered.p;
		const unarchive = assert.rejects(provider.unarchiveSession(session.sessionId), CancellationError);
		provider.dispose();
		await pending.complete();
		await Promise.all([archive, unarchive]);
		assert.deepStrictEqual(mutations, [true]);
	});

	test('applies archive and unarchive discoveries from another client despite conflicting host state', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createSandboxProvider();
		provider.seedSessions([metadata]);
		connection.addSession({ ...metadata, session: backendResource, status: ProtocolSessionStatus.Idle });
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		provider.setSessionArchived('sandbox-session', true);
		connection.fireNotification({
			channel: 'ahp-root://', type: NotificationType.SessionSummaryChanged,
			session: backendResource.toString(), changes: { status: ProtocolSessionStatus.Idle },
		});
		const archived = session.isArchived.get();
		provider.setSessionArchived('sandbox-session', false);
		connection.fireAction({
			channel: backendResource.toString(),
			action: { type: ActionType.SessionIsArchivedChanged, isArchived: true },
			serverSeq: 1, origin: undefined,
		});
		assert.deepStrictEqual({ archived, unarchived: session.isArchived.get() }, { archived: true, unarchived: false });
	}));

	test('uses the remote session cache offline for sessions without an owning task', async () => {
		const provider = createSandboxProvider();
		provider.seedSessions([createSession('additional-session')]);
		const session = provider.getSessions()[0];
		await provider.archiveSession(session.sessionId);
		const archived = session.isArchived.get();
		await provider.unarchiveSession(session.sessionId);
		assert.deepStrictEqual({ archived, restored: !session.isArchived.get() }, { archived: true, restored: true });
	});

	test('routes a live conversation through AHP after discovery removes its task ownership', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const taskArchives: boolean[] = [];
		const provider = createSandboxProvider({ setArchived: async archived => { taskArchives.push(archived); } });
		connection.addSession(metadata);
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		provider.removeTaskOwnership('sandbox-session');
		await provider.archiveSession(session.sessionId);
		assert.deepStrictEqual({
			sessions: provider.getSessions(), taskArchives,
			actions: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
		}, {
			sessions: [session], taskArchives: [],
			actions: [{ channel: backendResource.toString(), action: { type: ActionType.SessionIsArchivedChanged, isArchived: true } }],
		});
	}));

	test('uses AHP for additional sessions sharing the sandbox', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createSandboxProvider();
		connection.addSession({ ...createSession('additional-session', { provider: 'copilot' }), session: AgentSession.uri('ahp-session', 'additional-session') });
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		await provider.archiveSession(session.sessionId);
		connection.fireAction({
			channel: 'ahp-session:/additional-session',
			action: { type: ActionType.SessionIsArchivedChanged, isArchived: false },
			serverSeq: 1, origin: undefined,
		});
		assert.deepStrictEqual({
			archived: session.isArchived.get(),
			actions: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
		}, {
			archived: false,
			actions: [{ channel: 'ahp-session:/additional-session', action: { type: ActionType.SessionIsArchivedChanged, isArchived: true } }],
		});
	}));

	test('restores local archive and unarchive choices through rediscovery and reconnect', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const provider = createSandboxProvider({ storageService });
		provider.seedSessions([metadata]);
		await provider.archiveSession(provider.getSessions()[0].sessionId);
		await storageService.flush();
		provider.dispose();

		const restored = createSandboxProvider({ storageService });
		const unarchivedMetadata = { ...metadata, session: backendResource, status: ProtocolSessionStatus.Idle };
		restored.seedSessions([unarchivedMetadata]);
		connection.addSession(unarchivedMetadata);
		restored.setConnection(connection);
		await timeout(0);
		const archived = restored.getSessions()[0].isArchived.get();
		await restored.unarchiveSession(restored.getSessions()[0].sessionId);
		await storageService.flush();
		restored.dispose();

		const restoredAgain = createSandboxProvider({ storageService });
		const archivedMetadata = { ...metadata, session: backendResource, status: ProtocolSessionStatus.Idle | ProtocolSessionStatus.IsArchived };
		restoredAgain.seedSessions([archivedMetadata]);
		connection.addSession(archivedMetadata);
		restoredAgain.setConnection(connection);
		await timeout(0);
		assert.deepStrictEqual({
			archived,
			unarchived: restoredAgain.getSessions()[0].isArchived.get(),
		}, {
			archived: true,
			unarchived: false,
		});
	}));

	for (const isArchived of [true, false]) {
		test(`keeps a local ${isArchived ? 'archive' : 'unarchive'} choice through host updates and reconnect`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const provider = createSandboxProvider();
			provider.seedSessions([metadata]);
			const session = provider.getSessions()[0];
			if (isArchived) {
				await provider.archiveSession(session.sessionId);
			} else {
				await provider.unarchiveSession(session.sessionId);
			}
			const hostStatus = ProtocolSessionStatus.InProgress | ProtocolSessionStatus.IsRead | (isArchived ? 0 : ProtocolSessionStatus.IsArchived);
			connection.addSession({ ...metadata, session: backendResource, status: hostStatus });
			provider.setConnection(connection);
			await timeout(0);
			const afterListing = session.isArchived.get();

			connection.fireAction({
				channel: backendResource.toString(),
				action: { type: ActionType.SessionIsArchivedChanged, isArchived: !isArchived },
				serverSeq: 1,
				origin: undefined,
			});
			const afterAction = session.isArchived.get();

			connection.fireNotification({
				channel: 'ahp-root://',
				type: NotificationType.SessionSummaryChanged,
				session: backendResource.toString(),
				changes: { status: hostStatus, title: 'Updated Title' },
			});
			const afterSummary = {
				isArchived: session.isArchived.get(),
				title: session.title.get(),
				status: session.status.get(),
				isRead: session.isRead.get(),
			};

			await provider.archiveSession(session.sessionId);
			const afterConnectedArchive = session.isArchived.get();
			await provider.unarchiveSession(session.sessionId);
			const afterConnectedUnarchive = session.isArchived.get();
			if (isArchived) {
				await provider.archiveSession(session.sessionId);
			}

			provider.clearConnection();
			provider.setConnection(connection);
			await timeout(0);

			assert.deepStrictEqual({
				afterListing,
				afterAction,
				afterSummary,
				afterConnectedArchive,
				afterConnectedUnarchive,
				afterReconnect: provider.getSessions()[0].isArchived.get(),
				archiveActions: connection.dispatchedActions.filter(entry => entry.action.type === ActionType.SessionIsArchivedChanged),
			}, {
				afterListing: isArchived,
				afterAction: isArchived,
				afterSummary: { isArchived, title: 'Updated Title', status: SessionStatus.InProgress, isRead: true },
				afterConnectedArchive: true,
				afterConnectedUnarchive: false,
				afterReconnect: isArchived,
				archiveActions: [],
			});
		}));
	}

	test('initializes archive state from metadata and preserves it on host updates', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createSandboxProvider();
		connection.addSession({ ...metadata, session: backendResource, status: ProtocolSessionStatus.Idle | ProtocolSessionStatus.IsArchived });
		provider.setConnection(connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		const before = session.isArchived.get();

		connection.fireNotification({
			channel: 'ahp-root://',
			type: NotificationType.SessionSummaryChanged,
			session: backendResource.toString(),
			changes: { status: ProtocolSessionStatus.Idle },
		});

		assert.deepStrictEqual({ before, after: session.isArchived.get() }, { before: true, after: true });
	}));

	test('rejects archiving or unarchiving an unknown session', async () => {
		const provider = createSandboxProvider();
		await assert.rejects(() => provider.archiveSession('missing'), /Sandbox session not found/);
		await assert.rejects(() => provider.unarchiveSession('missing'), /Sandbox session not found/);
	});

	test('other remote providers still dispatch archive changes to the host', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('remote-session'));
		const provider = createProvider(disposables, connection);
		await timeout(0);
		const session = provider.getSessions()[0];
		await provider.archiveSession(session.sessionId);
		const archived = session.isArchived.get();
		await provider.unarchiveSession(session.sessionId);

		assert.deepStrictEqual({
			archived,
			unarchived: session.isArchived.get(),
			actions: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
		}, {
			archived: true,
			unarchived: false,
			actions: [
				{ channel: AgentSession.uri('copilotcli', 'remote-session').toString(), action: { type: ActionType.SessionIsArchivedChanged, isArchived: true } },
				{ channel: AgentSession.uri('copilotcli', 'remote-session').toString(), action: { type: ActionType.SessionIsArchivedChanged, isArchived: false } },
			],
		});
	}));
});

suite('CloudSandboxSessionsProvider opening', () => {
	const disposables = new DisposableStore();
	let connection: MockAgentConnection;

	setup(() => {
		connection = disposables.add(new MockAgentConnection());
	});

	teardown(() => {
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('passive sandbox connections remain read-only rather than allowing offline drafts', async () => {
		const provider = createProvider(disposables, connection, {
			address: 'cloudsandbox:passive-test',
			ctor: CloudSandboxSessionsProvider,
		});
		provider.seedSessions([createSession('passive-session')]);
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		provider.setAuthenticationPending(false);
		const session = provider.getSessions()[0];
		const chat = session.mainChat.get();
		const resolving = provider.isSessionConfigResolving(session.sessionId, session.mainChat.get().resource);
		const states: { interactivity: ChatInteractivity; settingsUnavailable: boolean }[] = [];
		disposables.add(autorun(reader => states.push({
			interactivity: chat.interactivity.read(reader),
			settingsUnavailable: resolving.read(reader),
		})));

		connection.handshakeState.set({
			...connection.handshakeState.get(),
			_meta: { ...connection.handshakeState.get()._meta, 'copilot.passive': true },
		}, undefined);
		await assert.rejects(provider.setSessionConfigValue(session.sessionId, session.mainChat.get().resource, 'approvalMode', 'manual'), /connection is read-only/);
		await assert.rejects(provider.replaceSessionConfig(session.sessionId, { approvalMode: 'manual' }), /connection is read-only/);
		connection.handshakeState.set({
			...connection.handshakeState.get(),
			_meta: { ...connection.handshakeState.get()._meta, 'copilot.passive': false },
		}, undefined);

		assert.deepStrictEqual({ states, actions: connection.dispatchedActions }, {
			states: [
				{ interactivity: ChatInteractivity.Full, settingsUnavailable: false },
				{ interactivity: ChatInteractivity.ReadOnly, settingsUnavailable: true },
				{ interactivity: ChatInteractivity.Full, settingsUnavailable: false },
			],
			actions: [],
		});
	});

	test('keeps offline chats draftable and settings unavailable until authenticated', async () => {
		const provider = createProvider(disposables, connection, {
			address: 'cloudsandbox:draft-test',
			ctor: CloudSandboxSessionsProvider,
			noConnection: true,
			readOnlyWhenDisconnected: true,
		});
		provider.seedSessions([
			createSession('draft'),
			createSession('archived', { status: ProtocolSessionStatus.Idle | ProtocolSessionStatus.IsArchived }),
		]);
		const session = provider.getSessions().find(session => AgentSession.id(session.resource) === 'draft')!;
		const archived = provider.getSessions().find(session => AgentSession.id(session.resource) === 'archived')!;
		const resolving = provider.isSessionConfigResolving(session.sessionId, session.mainChat.get().resource);
		const snapshots: { chat: ChatInteractivity; archived: ChatInteractivity; settingsUnavailable: boolean }[] = [];
		const capture = () => snapshots.push({
			chat: session.mainChat.get().interactivity.get(),
			archived: archived.mainChat.get().interactivity.get(),
			settingsUnavailable: resolving.get(),
		});
		capture();
		await assert.rejects(provider.setSessionConfigValue(session.sessionId, session.mainChat.get().resource, 'approvalMode', 'manual'), /Connect to the environment/);
		await assert.rejects(provider.replaceSessionConfig(session.sessionId, { approvalMode: 'manual' }), /Connect to the environment/);
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connecting);
		capture();
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connected);
		capture();
		provider.setAuthenticationPending(false);
		capture();
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
		capture();

		assert.deepStrictEqual({ snapshots, actions: connection.dispatchedActions }, {
			snapshots: [
				{ chat: ChatInteractivity.DraftOnly, archived: ChatInteractivity.ReadOnly, settingsUnavailable: true },
				{ chat: ChatInteractivity.DraftOnly, archived: ChatInteractivity.ReadOnly, settingsUnavailable: true },
				{ chat: ChatInteractivity.DraftOnly, archived: ChatInteractivity.ReadOnly, settingsUnavailable: true },
				{ chat: ChatInteractivity.Full, archived: ChatInteractivity.ReadOnly, settingsUnavailable: false },
				{ chat: ChatInteractivity.DraftOnly, archived: ChatInteractivity.ReadOnly, settingsUnavailable: true },
			],
			actions: [],
		});
	});

	test('wakes cached sessions on open and restore without blocking or sending their draft', async () => {
		let connectCalls = 0;
		let wake = new DeferredPromise<void>();
		const configurationService = new TestConfigurationService({ [CloudSandboxAutoConnectOnOpenSettingId]: true });
		const provider = createProvider(disposables, connection, {
			address: 'cloudsandbox:open-test',
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			ctor: CloudSandboxSessionsProvider,
			noConnection: true,
			configurationService,
			connectOnDemand: async () => {
				connectCalls++;
				provider.setConnectionStatus(RemoteAgentHostConnectionStatus.connecting);
				await wake.p;
			},
		});
		provider.seedSessions([createSession('sandbox-session', { provider: 'copilot' })]);
		const session = provider.getSessions()[0];

		const resolved = await provider.resolveSessionResource(session.resource, 'open');
		await provider.prepareSessionForOpen(session, 'restore');
		const restored = { connectCalls, wakeSettled: wake.isSettled };
		await provider.prepareSessionForOpen(session, 'open');
		const stillWaking = connectCalls;
		await wake.complete();
		provider.setConnectionStatus(RemoteAgentHostConnectionStatus.disconnected);
		wake = new DeferredPromise<void>();
		await configurationService.setUserConfiguration(CloudSandboxAutoConnectOnOpenSettingId, false);
		await provider.prepareSessionForOpen(session, 'open');
		const disabled = connectCalls;
		await configurationService.setUserConfiguration(CloudSandboxAutoConnectOnOpenSettingId, true);
		await provider.prepareSessionForOpen(session, 'open');
		const reopened = { connectCalls, wakeSettled: wake.isSettled };
		await wake.complete();

		assert.deepStrictEqual({
			resolved: resolved?.toString(),
			restored,
			stillWaking,
			disabled,
			reopened,
			hostActions: connection.dispatchedActions,
		}, {
			resolved: session.resource.toString(),
			restored: { connectCalls: 1, wakeSettled: false },
			stillWaking: 1,
			disabled: 1,
			reopened: { connectCalls: 2, wakeSettled: false },
			hostActions: [],
		});
	});

	for (const reason of ['open', 'restore'] as const) {
		test(`does not auto-connect cached chats on ${reason} when disabled but allows explicit connections`, async () => {
			let connectCalls = 0;
			const provider = createProvider(disposables, connection, {
				address: 'cloudsandbox:open-test',
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				ctor: CloudSandboxSessionsProvider,
				noConnection: true,
				configurationService: new TestConfigurationService({ [CloudSandboxAutoConnectOnOpenSettingId]: false }),
				connectOnDemand: async () => { connectCalls++; },
			});
			provider.seedSessions([createSession('sandbox-session', { provider: 'copilot' })]);
			await provider.prepareSessionForOpen(provider.getSessions()[0], reason);
			const beforeExplicitConnect = connectCalls;
			await provider.connect();

			assert.deepStrictEqual({ beforeExplicitConnect, connectCalls, hostActions: connection.dispatchedActions }, {
				beforeExplicitConnect: 0, connectCalls: 1, hostActions: [],
			});
		});
	}
});

suite('CloudSandboxSessionsProvider provisional sessions', () => {

	const disposables = new DisposableStore();
	let connection: MockAgentConnection;

	setup(() => {
		connection = new MockAgentConnection();
	});

	teardown(() => {
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	/** The sandbox provider, built on the same mocks as the remote provider it extends. */
	class RefreshableSandboxProvider extends CloudSandboxSessionsProvider {
		refresh(): Promise<void> { return this._refreshSessions(); }
	}

	function createSandboxProvider(store: DisposableStore, conn: MockAgentConnection, overrides?: { noConnection?: boolean; isWebPlatform?: boolean; omitHostFromWorkspaceLabel?: boolean }): RefreshableSandboxProvider {
		return createProvider(store, conn, { ...overrides, ctor: RefreshableSandboxProvider }) as RefreshableSandboxProvider;
	}

	test('a repo-less provisional session stays a quick chat through host hydration, rediscovery and cache restoration', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const options = {
			ctor: CloudSandboxSessionsProvider,
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			noConnection: true,
			storageService,
		};
		const provider = createProvider(disposables, connection, options);
		assert.ok(provider instanceof CloudSandboxSessionsProvider);
		const metadata = createSession('repo-less', {
			session: AgentSession.uri('ahp-session', 'repo-less'),
			provider: 'copilot',
			_meta: { workspaceless: true },
		});
		provider.seedProvisionalSession(metadata);
		const snapshot = (session: ISession) => ({
			quickChat: session.isQuickChat?.get(),
			external: session.isExternal?.get(),
			workspace: session.workspace.get(),
			chatWorkspace: session.mainChat.get().workspace.get(),
		});
		const provisional = snapshot(provider.getCachedSession('repo-less')!);
		const discoveryMetadata = { ...metadata, _meta: withSessionInitiator(undefined, { name: 'vscode-agents-window' }) };
		provider.seedSessions([discoveryMetadata], { updateExisting: true });
		const rediscoveredProvisional = snapshot(provider.getCachedSession('repo-less')!);

		connection.addSession({ ...metadata, _meta: {}, workingDirectories: [URI.file('/scratch')] });
		provider.setConnection(connection);
		await timeout(0);
		provider.publishWithheldSession('repo-less');
		const hydrated = snapshot(provider.getSessions()[0]);
		await storageService.flush();
		provider.dispose();

		const restored = createProvider(disposables, new MockAgentConnection(), options);
		const restoredSnapshot = snapshot(restored.getSessions()[0]);
		restored.seedSessions([discoveryMetadata], { updateExisting: true });
		const expected = { quickChat: true, external: false, workspace: undefined, chatWorkspace: undefined };
		assert.deepStrictEqual({ provisional, rediscoveredProvisional, hydrated, restored: restoredSnapshot, rediscoveredRestored: snapshot(restored.getSessions()[0]) }, {
			provisional: expected, rediscoveredProvisional: expected, hydrated: expected, restored: expected, rediscoveredRestored: expected,
		});
	}));

	for (const discoveredFirst of [true, false]) {
		test(`repo-less discovery stays a quick chat through host hydration and reload (discovered first: ${discoveredFirst})`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const storageService = disposables.add(new InMemoryStorageService());
			const options = {
				ctor: CloudSandboxSessionsProvider,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				noConnection: true,
				storageService,
			};
			const provider = createProvider(disposables, connection, options);
			connection.handshakeState.set({ ...connection.handshakeState.get(), _meta: undefined }, undefined);
			const metadata = createSession('remote-chat', { session: AgentSession.uri('ahp-session', 'remote-chat'), provider: 'copilot' });
			const seed = () => provider.seedSessions([metadata], { updateExisting: true, workspaceless: true });
			const snapshot = (session: ISession) => ({
				quickChat: session.isQuickChat?.get(),
				workspace: session.workspace.get()?.label,
				chatWorkspace: session.mainChat.get().workspace.get()?.label,
			});
			if (discoveredFirst) {
				seed();
			}
			const beforeConnection = discoveredFirst ? snapshot(provider.getSessions()[0]) : undefined;
			connection.addSession({ ...metadata, workingDirectories: [URI.file('/root')] });
			provider.setConnection(connection);
			await timeout(0);
			if (!discoveredFirst) {
				seed();
			}
			const session = provider.getSessions()[0];
			const hydrated = snapshot(session);
			connection.fireNotification({
				channel: 'ahp-root://',
				type: NotificationType.SessionSummaryChanged,
				session: metadata.session.toString(),
				changes: { _meta: {}, workingDirectories: ['file:///root'] },
			});
			const afterMetadata = snapshot(session);
			provider.clearConnection();
			await storageService.flush();
			provider.dispose();

			const restoredConnection = disposables.add(new MockAgentConnection());
			restoredConnection.addSession({ ...metadata, _meta: {}, workingDirectories: [URI.file('/root')] });
			const restored = createProvider(disposables, restoredConnection, options);
			const afterRestore = snapshot(restored.getSessions()[0]);
			restored.seedSessions([metadata], { updateExisting: true });
			restored.setConnection(restoredConnection);
			await timeout(0);

			const expected = { quickChat: true, workspace: undefined, chatWorkspace: undefined };
			assert.deepStrictEqual({ beforeConnection, hydrated, afterMetadata, afterRestore, reconnected: snapshot(restored.getSessions()[0]) }, {
				beforeConnection: discoveredFirst ? expected : undefined, hydrated: expected, afterMetadata: expected, afterRestore: expected, reconnected: expected,
			});
		}));
	}

	for (const hostWorkspaceless of [undefined, false, true]) {
		test(`cache separates discovery intent from host classification (host hint: ${hostWorkspaceless})`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const storageService = disposables.add(new InMemoryStorageService());
			const options = {
				ctor: CloudSandboxSessionsProvider,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				noConnection: true,
				storageService,
			};
			const metadata = createSession('repository-correction', {
				session: AgentSession.uri('ahp-session', 'repository-correction'),
				provider: 'copilot',
			});
			const provider = createProvider(disposables, connection, options);
			provider.seedSessions([metadata], { updateExisting: true, workspaceless: true });
			if (hostWorkspaceless !== undefined) {
				connection.addSession({
					...metadata,
					_meta: hostWorkspaceless ? { workspaceless: true } : {},
					workingDirectories: [URI.file('/root')],
				});
				provider.setConnection(connection);
				await timeout(0);
				provider.clearConnection();
			}
			await storageService.flush();
			provider.dispose();

			const restored = createProvider(disposables, disposables.add(new MockAgentConnection()), options);
			const session = restored.getSessions()[0];
			assert.ok(session instanceof AgentHostSessionAdapter);
			const beforeCorrection = session.isQuickChat.get();
			restored.seedSessions([{ ...metadata, modifiedTime: 4000 }], { updateExisting: true, workspaceless: false });

			assert.deepStrictEqual({
				beforeCorrection,
				quickChat: session.isQuickChat.get(),
				hostHint: readSessionWorkspaceless(session.sessionMeta),
				discoveryIntent: session.discoveryMetadata?.workspaceless,
				project: session.project,
			}, {
				beforeCorrection: true,
				quickChat: hostWorkspaceless === true,
				hostHint: hostWorkspaceless === true,
				discoveryIntent: false,
				project: undefined,
			});
		}));
	}

	for (const source of ['listing', 'summary', 'state']) {
		test(`a host project from ${source} replaces the repo-less discovery fallback`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const provider = createProvider(disposables, connection, {
				ctor: CloudSandboxSessionsProvider,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				noConnection: true,
				omitHostFromWorkspaceLabel: true,
			});
			const metadata = createSession('promoted-chat', { session: AgentSession.uri('ahp-session', 'promoted-chat'), provider: 'copilot' });
			provider.seedSessions([metadata], { updateExisting: true, workspaceless: true });
			connection.addSession({ ...metadata, workingDirectories: [URI.file('/root')] });
			provider.setConnection(connection);
			await timeout(0);
			const session = provider.getSessions()[0];
			assert.ok(session instanceof AgentHostSessionAdapter);
			const before = session.isQuickChat.get();
			const project = { uri: URI.file('/work/repo'), displayName: 'Repository' };
			if (source === 'listing') {
				connection.addSession({ ...metadata, project, workingDirectories: [project.uri] });
				provider.clearConnection();
				provider.setConnection(connection);
				await timeout(0);
			} else if (source === 'summary') {
				connection.fireNotification({
					channel: 'ahp-root://',
					type: NotificationType.SessionSummaryChanged,
					session: metadata.session.toString(),
					changes: { project: { uri: project.uri.toString(), displayName: project.displayName }, workingDirectories: [project.uri.toString()] },
				});
			} else {
				session.applySessionStateMetadata({ project, workingDirectories: [project.uri] }, undefined);
			}
			provider.seedSessions([metadata], { updateExisting: true, workspaceless: true });

			assert.deepStrictEqual({
				before,
				quickChat: session.isQuickChat.get(),
				workspace: session.workspace.get()?.label,
				chatWorkspace: session.mainChat.get().workspace.get()?.label,
			}, { before: true, quickChat: false, workspace: 'Repository', chatWorkspace: 'Repository' });
		}));
	}

	test('unknown repository association stays host-driven until metadata identifies a quick chat', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createProvider(disposables, connection, {
			ctor: CloudSandboxSessionsProvider,
			sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
			noConnection: true,
		});
		const metadata = createSession('uncached-repo-less', {
			session: AgentSession.uri('ahp-session', 'uncached-repo-less'),
			provider: 'copilot',
		});
		provider.seedSessions([metadata], { updateExisting: true });
		const discovered = provider.getSessions()[0];
		const beforeHydration = { quickChat: discovered.isQuickChat?.get(), workspace: discovered.workspace.get() };

		connection.addSession({ ...metadata, _meta: { workspaceless: true }, workingDirectories: [URI.file('/scratch')] });
		provider.setConnection(connection);
		await timeout(0);
		const hydrated = provider.getSessions()[0];

		assert.deepStrictEqual({
			beforeHydration,
			afterHydration: { quickChat: hydrated.isQuickChat?.get(), workspace: hydrated.workspace.get() },
		}, {
			beforeHydration: { quickChat: false, workspace: undefined },
			afterHydration: { quickChat: true, workspace: undefined },
		});
	}));

	for (const source of ['session-added notification', 'host listing'] as const) {
		test(`a provisional rename reaches the host after delayed creation via ${source}`, async () => {
			const rawId = 'delayed-title';
			let hostTitle: string | undefined;
			const rejectedTitles: string[] = [];
			connection = new class extends MockAgentConnection {
				override dispatch(channel: string, action: SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction): void {
					if (action.type === ActionType.SessionTitleChanged) {
						if (hostTitle === undefined) {
							rejectedTitles.push(action.title);
						} else {
							hostTitle = action.title;
							this.addSession(createSession(rawId, { provider: 'ahp-session', summary: hostTitle }));
						}
					}
					super.dispatch(channel, action);
				}
			}();
			const provider = createProvider(disposables, connection, {
				ctor: RefreshableSandboxProvider,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				noConnection: true,
			}) as RefreshableSandboxProvider;
			const metadata = createSession(rawId, { provider: 'copilot', summary: 'owner/repository' });
			provider.seedProvisionalSession(metadata);
			const taskRenames: string[] = [];
			provider.setTaskRenameHandler(rawId, async title => { taskRenames.push(title); });
			provider.setConnection(connection);
			await timeout(0);
			const session = provider.getCachedSession(rawId)!;

			await provider.renameSession(session.sessionId, 'Fix the login bug');
			provider.seedSessions([{ ...metadata, summary: 'Discovery title', modifiedTime: metadata.modifiedTime + 1 }], { updateExisting: true });
			const beforeHostCreation = {
				localTitle: session.title.get(),
				actions: [...connection.dispatchedActions],
				taskRenames: [...taskRenames],
			};

			hostTitle = 'main';
			connection.addSession(createSession(rawId, { provider: 'ahp-session', summary: hostTitle }));
			if (source === 'session-added notification') {
				fireSessionAdded(connection, rawId, { provider: 'ahp-session', title: hostTitle });
			} else {
				await provider.refresh();
			}
			await provider.refresh();

			assert.deepStrictEqual({
				beforeHostCreation,
				localTitle: session.title.get(),
				hostTitle,
				rejectedTitles,
				taskRenames,
				actions: connection.dispatchedActions.map(({ channel, action }) => ({ channel, action })),
			}, {
				beforeHostCreation: { localTitle: 'Fix the login bug', actions: [], taskRenames: ['Fix the login bug'] },
				localTitle: 'Fix the login bug',
				hostTitle: 'Fix the login bug',
				rejectedTitles: [],
				taskRenames: ['Fix the login bug'],
				actions: [{ channel: `ahp-session:/${rawId}`, action: { type: ActionType.SessionTitleChanged, title: 'Fix the login bug' } }],
			});
		});
	}

	test('a newer rename replaces the queued initial title before host creation', async () => {
		const provider = createSandboxProvider(disposables, connection, { noConnection: true });
		provider.seedProvisionalSession(createSession('renamed-before-create', { session: AgentSession.uri('ahp-session', 'renamed-before-create') }));
		const session = provider.getCachedSession('renamed-before-create')!;

		await provider.renameSession(session.sessionId, 'First prompt');
		await provider.renameSession(session.sessionId, 'My chosen title');
		provider.setConnection(connection);
		await timeout(0);
		fireSessionAdded(connection, 'renamed-before-create', { session: AgentSession.uri('ahp-session', 'renamed-before-create'), title: 'main' });

		assert.deepStrictEqual({
			title: session.title.get(),
			actions: connection.dispatchedActions.map(({ action }) => action),
		}, {
			title: 'My chosen title',
			actions: [{ type: ActionType.SessionTitleChanged, title: 'My chosen title' }],
		});
	});

	for (const removal of ['local deletion', 'host removal'] as const) {
		test(`a queued title is discarded on ${removal}`, async () => {
			const provider = createSandboxProvider(disposables, connection, { noConnection: true });
			const metadata = createSession('removed-before-create', { session: AgentSession.uri('ahp-session', 'removed-before-create') });
			provider.seedProvisionalSession(metadata);
			const session = provider.getCachedSession('removed-before-create')!;
			await provider.renameSession(session.sessionId, 'First prompt');
			provider.setConnection(connection);
			await timeout(0);

			if (removal === 'local deletion') {
				provider.removeDeletedSession('removed-before-create');
			} else {
				fireSessionRemoved(connection, 'removed-before-create', 'ahp-session');
			}
			provider.seedSessions([metadata]);
			fireSessionAdded(connection, 'removed-before-create', { session: AgentSession.uri('ahp-session', 'removed-before-create'), title: 'main' });

			assert.deepStrictEqual({
				title: provider.getCachedSession('removed-before-create')?.title.get(),
				actions: connection.dispatchedActions,
			}, {
				title: 'main',
				actions: [],
			});
		});
	}

	test('a provisional session survives a host listing that does not know it yet', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// The first listing after connecting can legitimately omit a just-minted session.
		connection.addSession(createSession('other-1', { summary: 'Someone else' }));
		const provider = createSandboxProvider(disposables, connection, { isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		provider.seedProvisionalSession({
			session: AgentSession.uri('ahp-session', 'provisional-1'),
			provider: 'copilotcli',
			startTime: 0,
			modifiedTime: 0,
			summary: 'Just provisioned',
		});
		provider.publishWithheldSession('provisional-1');

		await timeout(0);
		const survivedUnknown = provider.getSessions().map((s: ISession) => AgentSession.id(s.resource)).sort();

		// Once the host knows it, it reconciles like any other session.
		connection.addSession({ ...createSession('provisional-1', { summary: 'Just provisioned' }), session: AgentSession.uri('ahp-session', 'provisional-1'), provider: 'copilotcli' });
		await provider.refresh();
		const afterHostKnows = provider.getSessions().map((s: ISession) => AgentSession.id(s.resource)).sort();

		assert.deepStrictEqual({ survivedUnknown, afterHostKnows }, {
			survivedUnknown: ['other-1', 'provisional-1'],
			afterHostKnows: ['other-1', 'provisional-1'],
		});
	}));

	test('a provisional session the host never lists is evicted once its grace period ends', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		connection.addSession(createSession('other-1', { summary: 'Someone else' }));
		const provider = createSandboxProvider(disposables, connection, { isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		provider.seedProvisionalSession({
			session: AgentSession.uri('ahp-session', 'never-listed'),
			provider: 'copilotcli',
			startTime: 0,
			modifiedTime: 0,
			summary: 'Never materialized',
		});
		provider.publishWithheldSession('never-listed');
		await timeout(0);

		// The first listing that omits it starts the clock; it is still protected here.
		await provider.refresh();
		const afterFirstOmission = provider.getSessions().map((s: ISession) => AgentSession.id(s.resource)).sort();

		// The protection is bounded so a session the host will never list cannot become a
		// permanent row that only a reload clears, even when nothing else lists the host.
		await timeout(CloudSandboxSessionsProvider.PROVISIONAL_GRACE_MS + 1);
		await timeout(0);

		assert.deepStrictEqual({
			afterFirstOmission,
			afterGrace: provider.getSessions().map((s: ISession) => AgentSession.id(s.resource)),
		}, {
			afterFirstOmission: ['never-listed', 'other-1'],
			afterGrace: ['other-1'],
		});
	}));

	test('a slow connection does not consume the grace period before the host answers', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// Waking a sandbox can take minutes. If the clock ran from the seed, the first listing
		// would meet an already-expired deadline and evict immediately — the disappearance this
		// guard exists to prevent.
		connection.addSession(createSession('other-1', { summary: 'Someone else' }));
		// Seeded before connecting, exactly as provisioning does it: no listing can arrive until
		// the sandbox is awake.
		const provider = createSandboxProvider(disposables, connection, { noConnection: true, isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		provider.seedProvisionalSession({
			session: AgentSession.uri('ahp-session', 'slow-wake'),
			provider: 'copilotcli',
			startTime: 0,
			modifiedTime: 0,
			summary: 'Slow to wake',
		});
		provider.publishWithheldSession('slow-wake');

		await timeout(CloudSandboxSessionsProvider.PROVISIONAL_GRACE_MS * 2);
		provider.setConnection(connection);
		await timeout(0);

		assert.deepStrictEqual(provider.getSessions().map((s: ISession) => AgentSession.id(s.resource)).sort(), ['other-1', 'slow-wake']);
	}));

	test('a withheld seed is cached and openable but stays out of the sessions list until published', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createSandboxProvider(disposables, new MockAgentConnection(), { noConnection: true, isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		const announced: string[][] = [];
		disposables.add(provider.onDidChangeSessions(e => announced.push(e.added.map(s => s.sessionId))));

		provider.seedProvisionalSession({
			session: AgentSession.uri('ahp-session', 'withheld-1'),
			provider: 'copilotcli',
			startTime: 0,
			modifiedTime: 0,
			summary: 'Withheld Session',
		});

		const whileWithheld = {
			listed: provider.getSessions().map((s: ISession) => AgentSession.id(s.resource)),
			// Reachable by id so the caller that seeded it can still act on it, and openable by
			// resource so a swap into it does not land on a session the UI cannot resolve.
			cached: AgentSession.id(provider.getCachedSession('withheld-1')!.resource),
			announced: announced.length,
		};

		provider.publishWithheldSession('withheld-1');

		assert.deepStrictEqual({
			whileWithheld,
			listedAfterPublish: provider.getSessions().map((s: ISession) => AgentSession.id(s.resource)),
			announcedAfterPublish: announced,
		}, {
			whileWithheld: { listed: [], cached: 'withheld-1', announced: 0 },
			listedAfterPublish: ['withheld-1'],
			announcedAfterPublish: [['agenthost-localhost__4321:remote-localhost__4321-copilotcli:/withheld-1']],
		});
	}));

	test('publishing with announce:false lists the session without firing its own event', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const provider = createSandboxProvider(disposables, new MockAgentConnection(), { noConnection: true, isWebPlatform: false, omitHostFromWorkspaceLabel: true });
		provider.seedProvisionalSession({
			session: AgentSession.uri('ahp-session', 'withheld-2'),
			provider: 'copilotcli',
			startTime: 0,
			modifiedTime: 0,
			summary: 'Withheld Session',
		});

		const announced: string[][] = [];
		disposables.add(provider.onDidChangeSessions(e => announced.push(e.added.map(s => s.sessionId))));
		// The caller fires its own replace event covering this session, so a second event here
		// would list the new row a frame before the placeholder row disappears.
		provider.publishWithheldSession('withheld-2', { announce: false });

		assert.deepStrictEqual({
			listed: provider.getSessions().map((s: ISession) => AgentSession.id(s.resource)),
			announced,
		}, {
			listed: ['withheld-2'],
			announced: [],
		});
	}));

});
