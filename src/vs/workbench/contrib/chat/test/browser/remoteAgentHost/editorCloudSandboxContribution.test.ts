/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, raceCancellationError, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { IDefaultAccount, IEntitlementsData } from '../../../../../../base/common/defaultAccount.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { autorun, constObservable, derived } from '../../../../../../base/common/observable.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { extUriBiasedIgnorePathCase, isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/virtualScheduling/index.js';
import { AgentSession, IAgentConnection, IAgentHostService, IAgentResolveSessionConfigParams, IAgentSessionMetadata } from '../../../../../../platform/agentHost/common/agentService.js';
import { InitializeResult, ResolveSessionConfigResult } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { PROTOCOL_VERSION } from '../../../../../../platform/agentHost/common/state/protocol/version/registry.js';
import { AgentHostConnectionsService } from '../../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IAgentHostConnectionsService, IAgentHostSessionResolutionPolicy } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { agentHostAuthority, createAgentHostResourceUriMapper, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { remoteAgentHostSessionTypeId } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { ChangesetKind } from '../../../../../../platform/agentHost/common/changesetUri.js';
import { CLOUD_SANDBOX_AGENT_PROVIDER, CLOUD_SANDBOX_TASK_SCHEME, cloudSandboxAddress, cloudSandboxTaskResource, CloudSandboxAuthenticationRequiredError, CloudSandboxSessionFeedEnabledSettingId, CloudSandboxRequestError, ICloudSandboxAgentHostService, ICloudSandboxApiService, ICloudSandboxConnectOptions, ICloudSandboxCreatedSession, ICloudSandboxCreateSessionRequest, ICloudSandboxDiscoveredSession, ICloudSandboxDiscoveryOptions, ICloudSandboxDiscoveryResult, ICloudSandboxDraftPreparationService, ICloudSandboxReservedSession, ICloudSandboxReserveSessionRequest, ICloudSandboxSessionFeedConnection, ICloudSandboxTask } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ActionType, INotification, NotificationType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ChatOriginKind, createChatState, createDefaultChatSummary, createSessionState, MessageKind, RootState, SessionModelInfo, SessionStatus, TurnState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IReplayedTaskHistory } from '../../../../../../platform/agentHost/common/taskEventReplay.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { MenuId } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { FileChangesEvent, FileChangeType, FileOperationError, FileOperationResult, IFileContent, IFileService, IFileStatWithMetadata } from '../../../../../../platform/files/common/files.js';
import { createInMemoryFileService } from '../../../../../../platform/files/test/common/inMemoryFileService.js';
import { ILocalGitRemote, ILocalGitService, NullLocalGitService } from '../../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, NotificationMessage } from '../../../../../../platform/notification/common/notification.js';
import { IPathService } from '../../../../../../platform/path/common/pathService.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent, toWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { TestWorkspaceTrustManagementService } from '../../../../../test/common/workbenchTestServices.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { IPowerService } from '../../../../../services/power/common/powerService.js';
import { ISCMProvider, ISCMRepository, ISCMService } from '../../../../scm/common/scm.js';
import { IAgentHostImportConversationStore } from '../../../browser/agentSessions/agentHost/agentHostImportConversationStore.js';
import { IAgentHostNewSessionFolderService } from '../../../browser/agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { IAgentHostSessionWorkingDirectoryResolver, RequestedWorkingDirectory } from '../../../browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { AgentSessionProviders } from '../../../browser/agentSessions/agentSessions.js';
import { DeleteAgentSessionAction } from '../../../browser/agentSessions/agentSessionsActions.js';
import { AgentSessionsFilter } from '../../../browser/agentSessions/agentSessionsFilter.js';
import { IAgentSessionsService } from '../../../browser/agentSessions/agentSessionsService.js';
import { LocalChatAvailabilityService } from '../../../common/localChatAvailability.js';
import { IAgentSession } from '../../../browser/agentSessions/agentSessionsModel.js';
import { CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP, CLOUD_SANDBOX_SELECT_REPOSITORY_COMMAND_ID, CLOUD_SANDBOX_SESSION_TYPE, EditorCloudSandboxContribution, EditorCloudSandboxSessionContribution } from '../../../browser/remoteAgentHost/editorCloudSandboxContribution.js';
import { CloudSandboxSessionFeed } from '../../../browser/remoteAgentHost/cloudSandboxSessionFeed.js';
import { getSubagentEditorResource } from '../../../browser/widget/chatContentParts/chatSubagentOpenChat.js';
import '../../../browser/remoteAgentHost/remoteAgentHostChatContribution.js';
import { IRemoteAgentHostAuthenticationService, RemoteAgentHostAuthenticationService } from '../../../browser/remoteAgentHost/remoteAgentHostAuthentication.js';
import { IRemoteAgentHostConnectionCustomizationService, RemoteAgentHostConnectionCustomizationService } from '../../../browser/remoteAgentHost/remoteAgentHostConnectionCustomization.js';
import { ICloudSandboxModelCatalogService } from '../../../browser/remoteAgentHost/cloudSandboxModels.js';
import { createCloudSandboxSessionConfig } from '../../../browser/remoteAgentHost/cloudSandboxSessionConfig.js';
import { CloudSandboxDraftPreparationService } from '../../../browser/remoteAgentHost/cloudSandboxDraftPreparationService.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { ChatSessionsService } from '../../../browser/chatSessions/chatSessions.contribution.js';
import { ChatSendResult, IChatCommandButton, IChatCompleteResponse, IChatModelReference, IChatProgress, IChatSendRequestData, IChatSendRequestOptions, IChatService } from '../../../common/chatService/chatService.js';
import { CloudSandboxStartupError } from '../../../browser/remoteAgentHost/cloudSandboxStartupError.js';
import { ReadOnlyChatSession } from '../../../browser/remoteAgentHost/cloudSandboxReadOnlySessionHandler.js';
import { ICloudSandboxTelemetryService } from '../../../browser/remoteAgentHost/cloudSandboxTelemetry.js';
import { ChatViewId, IChatWidget, IChatWidgetService, IChatWidgetViewModelChangeEvent } from '../../../browser/chat.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IChatRequestVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import { ChatSessionRefreshReason, ChatSessionStatus, IChatSessionContentProvider, IChatSessionItemController, IChatSessionItemsDelta, IChatSessionProviderOptionGroup, IChatSessionProviderOptionItem, IChatSessionsService, IChatSessionsExtensionPoint, ReadonlyChatSessionOptionsMap, ResolvedChatSessionsExtensionPoint, SessionType } from '../../../common/chatSessionsService.js';
import { MockChatSessionsService } from '../../common/mockChatSessionsService.js';
import { ChatAgentLocation, ChatModeKind } from '../../../common/constants.js';
import { IChatModel, IChatRequestModel, IChatRequestVariableData, IChatResponseModel } from '../../../common/model/chatModel.js';
import { IChatAgentData, IChatAgentImplementation, IChatAgentRequest, IChatAgentService } from '../../../common/participants/chatAgents.js';
import { IParsedChatRequest } from '../../../common/requestParser/chatParserTypes.js';
import { testIWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';

const discovered: ICloudSandboxDiscoveredSession = {
	environmentId: 'environment-one',
	sessionId: 'original-session',
	taskId: 'original-task',
	name: 'Original sandbox session',
	repoName: 'example/project',
	updatedAt: '2026-01-02T03:04:05.000Z',
	status: SessionStatus.InputNeeded,
};
const address = cloudSandboxAddress(discovered.environmentId);
const authority = agentHostAuthority(address);
const sessionType = remoteAgentHostSessionTypeId(authority, CLOUD_SANDBOX_AGENT_PROVIDER);
const resource = cloudSandboxTaskResource(discovered.taskId);
const backendSession = AgentSession.uri('ahp-session', discovered.sessionId);
const workspaceFolder = URI.file('/local/project');
const otherDiscovered: ICloudSandboxDiscoveredSession = {
	...discovered,
	environmentId: 'environment-two',
	sessionId: 'other-session',
	taskId: 'other-task',
	repoName: 'other/project',
};

interface ITestRepository {
	readonly rootUri: URI;
	remotes: readonly ILocalGitRemote[];
}

function repository(remotes: readonly (string | ILocalGitRemote)[], rootUri = workspaceFolder): ITestRepository {
	return {
		rootUri,
		remotes: remotes.map((remote, index) => typeof remote === 'string'
			? { name: `remote-${index}`, fetchUrl: remote }
			: remote),
	};
}

function scmRepository(repository: ITestRepository): ISCMRepository {
	return upcastPartial<ISCMRepository>({ provider: upcastPartial<ISCMProvider>({ providerId: 'git', rootUri: repository.rootUri }) });
}

class TestEditorCloudSandboxContribution extends EditorCloudSandboxSessionContribution {
	materializeTasks = true;
	private readonly _materializing = new Set<string>();
	pickRepository: () => Promise<string | undefined> = () => { throw new Error('repository picker not available'); };
	/** Draft → committed session pairs, in commit order. */
	readonly commits: { draft: string; session: string }[] = [];
	/** Runs while the draft is being committed, before the first turn is re-sent. */
	onCommit: () => void = () => { };
	activate(): Promise<boolean> {
		return this._waitForActivation(sessionType);
	}
	refreshTasks(taskIds: readonly string[]): Promise<void> {
		return this._refreshFromFeed({ reason: 'change', taskIds });
	}
	refreshFeed(reason: 'renewal' | 'reconnect'): Promise<void> {
		return this._refreshFromFeed({ reason });
	}
	protected override _pollJitter(): number {
		return 0;
	}
	protected override _onTasksChanged(tasks: readonly ICloudSandboxTask[], removed: readonly string[]): void {
		super._onTasksChanged(tasks, removed);
		if (this.materializeTasks) {
			for (const task of tasks) {
				if (task.environmentId && task.sessionId && !this._materializing.has(task.taskId)
					&& this._providerInstances.get(cloudSandboxAddress(task.environmentId))?.getSessionModifiedTime(task.sessionId) === undefined) {
					this._materializing.add(task.taskId);
					void this._resolveTask(task.taskId, CancellationToken.None).finally(() => this._materializing.delete(task.taskId));
				}
			}
		}
	}
	protected override _pickRepository(): Promise<string | undefined> {
		return this.pickRepository();
	}
	protected override async _commitDraft(draftResource: URI, sessionResource: URI): Promise<void> {
		this.commits.push({ draft: draftResource.toString(), session: sessionResource.toString() });
		this.onCommit();
	}
}

function history(): IReplayedTaskHistory {
	const summary = {
		resource: backendSession.toString(),
		provider: CLOUD_SANDBOX_AGENT_PROVIDER,
		title: discovered.name,
		status: SessionStatus.Idle,
		createdAt: discovered.updatedAt!,
		modifiedAt: discovered.updatedAt!,
	};
	const chat = createChatState(createDefaultChatSummary(summary, 'ahp-chat:/original-chat'));
	chat.turns.push({
		id: 'original-turn',
		message: { text: 'Original request', origin: { kind: MessageKind.User } },
		responseParts: [],
		usage: undefined,
		state: TurnState.Complete,
	});
	return {
		sessions: [{
			session: summary.resource,
			state: createSessionState(summary),
			chats: new Map([[chat.resource, chat]]),
			defaultChat: chat.resource,
			modifiedAt: summary.modifiedAt,
		}],
		truncated: false,
	};
}

function reservedSession(): ICloudSandboxReservedSession {
	return { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId, reservationExpiresAt: Date.UTC(2100, 0, 1) };
}

function createHarness(store: Pick<DisposableStore, 'add'>, options?: {
	readonly enabled?: boolean;
	readonly hasFocus?: boolean;
	readonly chatVisible?: boolean;
	readonly draftModels?: readonly SessionModelInfo[];
	readonly hostModels?: readonly SessionModelInfo[];
	readonly initializeResult?: InitializeResult;
	readonly cloudSessionsEnabled?: boolean;
	readonly defaultAccountService?: IDefaultAccountService;
	readonly reserveSession?: (request: ICloudSandboxReserveSessionRequest) => Promise<ICloudSandboxReservedSession>;
	readonly sessionFeedEnabled?: boolean;
	readonly sessionFeed?: Partial<CloudSandboxSessionFeed>;
	readonly connectSessionFeed?: (token: CancellationToken) => Promise<ICloudSandboxSessionFeedConnection | undefined>;
	readonly chatSessionsService?: IChatSessionsService;
	readonly remoteAgentHostService?: IRemoteAgentHostService;
	readonly listSessions?: () => Promise<ICloudSandboxDiscoveryResult>;
	readonly getAccountKey?: (accountKey: string | undefined) => Promise<string | undefined>;
	readonly resolveSession?: (taskId: string) => Promise<ICloudSandboxDiscoveredSession>;
	readonly storageService?: IStorageService;
	readonly workspaceTrusted?: boolean;
	readonly workspaceFolders?: readonly URI[];
	readonly repositories?: readonly ITestRepository[];
	readonly scmRepositories?: readonly ITestRepository[];
	readonly localGitService?: ILocalGitService;
	readonly fileService?: IFileService;
	readonly resolveRepository?: (root: URI, operationId: string) => Promise<ITestRepository | undefined>;
	readonly connect?: (options: ICloudSandboxConnectOptions, token: CancellationToken) => Promise<void>;
	readonly getSessionHistory?: (token: CancellationToken) => Promise<IReplayedTaskHistory>;
	readonly deleteTask?: (taskId: string, token: CancellationToken) => Promise<void>;
	readonly setTaskArchived?: (taskId: string, archived: boolean, token: CancellationToken) => Promise<void>;
	readonly createSession?: (request: ICloudSandboxCreateSessionRequest, token: CancellationToken) => Promise<ICloudSandboxCreatedSession>;
	readonly beforeTaskRequest?: () => void;
	readonly pickRepository?: () => Promise<string | undefined>;
}) {
	const instantiationService = store.add(new TestInstantiationService());
	instantiationService.stub(IPowerService, new class extends mock<IPowerService>() {
		override readonly onDidSuspend = Event.None;
		override readonly onDidResume = Event.None;
	}());
	if (options?.sessionFeed) {
		options.sessionFeed.takePendingTaskIds ??= () => [];
		instantiationService.stubInstance(CloudSandboxSessionFeed, options.sessionFeed);
	}
	const configuration = new TestConfigurationService({
		[RemoteAgentHostsEnabledSettingId]: options?.enabled ?? true,
		[CloudSandboxSessionFeedEnabledSettingId]: options?.sessionFeedEnabled ?? true,
	});
	instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
		override async executeCommand<T>(id: string): Promise<T | undefined> {
			throw new Error(`command '${id}' not found`);
		}
	}());
	const connectionsChanged = store.add(new Emitter<void>());
	const initialConnection = new DeferredPromise<void>();
	const authenticationService = new RemoteAgentHostAuthenticationService();
	const authenticationPending = store.add(authenticationService.acquire(address)).object;
	const notifications = store.add(new Emitter<INotification>());
	const sentimentChanged = store.add(new Emitter<void>());
	const accountChanged = store.add(new Emitter<string | undefined>());
	const defaultAccountChanged = store.add(new Emitter<IDefaultAccount | null>());
	const widgetAdded = store.add(new Emitter<IChatWidget>());
	const widgetRemoved = store.add(new Emitter<IChatWidget>());
	const backgroundSession = store.add(new Emitter<URI>());
	const sessionDisposed = store.add(new Emitter<{ sessionResources: readonly URI[]; reason: 'disposed' }>());
	const sessionOptionsChanged = store.add(new Emitter<{ sessionResource: URI; updates: ReadonlyMap<string, string | IChatSessionProviderOptionItem | undefined> }>());
	const widgets = new Set<IChatWidget>();
	const allocationStarted = new DeferredPromise<void>();
	const taskDeleted = new DeferredPromise<void>();
	const allocations: string[] = [];
	const reservationRequests: ICloudSandboxReserveSessionRequest[] = [];
	let taskDispatches = 0;
	const focusChanged = store.add(new Emitter<boolean>());
	const viewVisibilityChanged = store.add(new Emitter<{ id: string; visible: boolean }>());
	const workspaceFoldersChanged = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
	const repositoryAdded = store.add(new Emitter<ISCMRepository>());
	const repositoryRemoved = store.add(new Emitter<ISCMRepository>());
	const controllers = new Map<string, IChatSessionItemController>();
	const contributions = new Map<string, ResolvedChatSessionsExtensionPoint>();
	const contentProviders = new Map<string, IChatSessionContentProvider>();
	const contentProviderSchemesChanged = store.add(new Emitter<{ readonly added: string[]; readonly removed: string[] }>());
	const optionGroups = new Map<string, readonly IChatSessionProviderOptionGroup[]>();
	const sessionOptions = new Map<string, Map<string, string | IChatSessionProviderOptionItem>>();
	const progressMessages: string[] = [];
	const progressCommands: IChatCommandButton[] = [];
	const agents = new Map<string, IChatAgentData & IChatAgentImplementation>();
	const aliases: { draft: string; session: string }[] = [];
	const sends: { session: string; message: string; options: IChatSendRequestOptions | undefined }[] = [];
	const completed: { session: string; message: string; error: string | undefined }[] = [];
	const draftRequests = new Map<string, IChatRequestModel>();
	const initialRefreshes: Promise<void>[] = [];
	const discoveryModes: boolean[] = [];
	const discoveryTriggers: ICloudSandboxDiscoveryOptions['trigger'][] = [];
	const discoveryRequests: (ICloudSandboxDiscoveryOptions | undefined)[] = [];
	const networkCalls: string[] = [];
	const errorNotifications: NotificationMessage[] = [];
	instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
		override error(message: NotificationMessage): void { errorNotifications.push(message); }
	}());
	const calls = { discovered: 0, feedNegotiations: 0, created: 0, resolvedConfigs: [] as Record<string, unknown>[], createRequests: [] as ICloudSandboxCreateSessionRequest[], connected: [] as ICloudSandboxConnectOptions[], connectTokens: [] as CancellationToken[], history: [] as string[], clearedHistory: [] as (string | undefined)[], removed: [] as string[], repositoryErrors: [] as string[], deletedTasks: [] as string[], renamedTasks: [] as { taskId: string; title: string }[], disposedSessions: [] as string[], disposedChats: [] as string[], dispatched: [] as Parameters<IAgentConnection['dispatch']>[], archivedTasks: [] as { taskId: string; archived: boolean }[] };
	const state = {
		workspaceFolders: (options?.workspaceFolders ?? [workspaceFolder]).map(toWorkspaceFolder),
		repositories: [...(options?.repositories ?? [repository(['https://github.com/example/project.git'])])],
		result: { kind: 'complete', sessions: [discovered] } as ICloudSandboxDiscoveryResult,
		online: false,
		connected: false,
		completeAuthentication: true,
		hidden: false,
		cloudSessionsEnabled: options?.cloudSessionsEnabled,
		hasFocus: options?.hasFocus ?? true,
		chatVisible: options?.chatVisible ?? true,
		accountKey: 'github:editor-account' as string | undefined,
		connectError: undefined as Error | undefined,
		disposeSessionError: undefined as Error | undefined,
		supportsImageGeneration: false,
		renameTaskError: undefined as Error | undefined,
		/** What the committed session answers to the re-sent turn; `undefined` accepts it. */
		sendResult: undefined as ChatSendResult | undefined,
		/** Values the host insists on regardless of the proposed draft config. */
		hostConfigOverrides: {} as Record<string, unknown>,
		hostSessions: [{
			session: backendSession, summary: discovered.name,
			startTime: Date.parse(discovered.updatedAt!), modifiedTime: Date.parse(discovered.updatedAt!),
			status: SessionStatus.InputNeeded,
			workingDirectories: [URI.file('/remote/project')],
		}] as IAgentSessionMetadata[],
	};
	const scmRepositories = new Map<ITestRepository, ISCMRepository>((options?.scmRepositories ?? state.repositories).map(repository => [repository, scmRepository(repository)]));
	const rootState: RootState = { agents: [{ provider: CLOUD_SANDBOX_AGENT_PROVIDER, displayName: 'Copilot', description: '', models: [...options?.hostModels ?? []] }] };
	const connection = new class extends mock<IAgentConnection>() {
		override readonly clientId = 'editor-client';
		override readonly rootState = upcastPartial<IAgentSubscription<RootState>>({ value: rootState, onDidChange: Event.None });
		override readonly onDidNotification = notifications.event;
		override readonly initializeResult = constObservable(options?.initializeResult);
		override readonly resourceUris = createAgentHostResourceUriMapper(authority);
		override async listSessions(): Promise<IAgentSessionMetadata[]> { return state.hostSessions; }
		override async resolveSessionConfig(params: IAgentResolveSessionConfigParams): Promise<ResolveSessionConfigResult> {
			calls.resolvedConfigs.push(params.config ?? {});
			const config = createCloudSandboxSessionConfig(configuration);
			if (state.supportsImageGeneration) {
				config.schema.properties.imageGeneration = { type: 'boolean', title: 'Image Generation', default: false, sessionMutable: false };
				config.values.imageGeneration = false;
			}
			return { schema: config.schema, values: { ...config.values, ...params.config, ...state.hostConfigOverrides } };
		}
		override dispatch(...args: Parameters<IAgentConnection['dispatch']>): void { calls.dispatched.push(args); }
		override async disposeChat(chat: URI): Promise<void> { calls.disposedChats.push(chat.toString()); }
		override async disposeSession(session: URI): Promise<void> {
			calls.disposedSessions.push(session.toString());
			if (state.disposeSessionError) {
				throw state.disposeSessionError;
			}
			state.hostSessions = state.hostSessions.filter(entry => entry.session.toString() !== session.toString());
		}
	}();
	const chatSessionsService = options?.chatSessionsService ?? new class extends MockChatSessionsService {
		override readonly onDidChangeSessionOptions = sessionOptionsChanged.event;
		override readonly onDidChangeItemsProviders = Event.None;
		override readonly onDidChangeAvailability = Event.None;
		override getChatSessionContribution(type: string) { return contributions.get(type); }
		override getAllChatSessionContributions() { return [...contributions.values()]; }
		override registerChatSessionContribution(contribution: IChatSessionsExtensionPoint) {
			contributions.set(contribution.type, {
				...contribution,
				get hideFromSessionTypePicker() { return contribution.hideFromSessionTypePicker; },
				icon: undefined,
			});
			return toDisposable(() => contributions.delete(contribution.type));
		}
		override registerChatSessionItemController(type: string, controller: IChatSessionItemController) {
			controllers.set(type, controller);
			initialRefreshes.push(controller.refresh(CancellationToken.None, 'initial'));
			return toDisposable(() => controllers.delete(type));
		}
		override readonly onDidChangeContentProviderSchemes = contentProviderSchemesChanged.event;
		override registerChatSessionContentProvider(type: string, provider: IChatSessionContentProvider) {
			assert.ok(!contentProviders.has(type), 'only one content provider can own a session type');
			contentProviders.set(type, provider);
			contentProviderSchemesChanged.fire({ added: [type], removed: [] });
			return toDisposable(() => {
				contentProviders.delete(type);
				contentProviderSchemesChanged.fire({ added: [], removed: [type] });
			});
		}
		override getContentProviderSchemes() { return [...contentProviders.keys()]; }
		override setOptionGroupsForSessionType(type: string, _handle: number, groups?: readonly IChatSessionProviderOptionGroup[]) {
			if (groups) {
				optionGroups.set(type, groups);
			} else {
				optionGroups.delete(type);
			}
		}
		override setSessionOption(sessionResource: URI, optionId: string, value: string | IChatSessionProviderOptionItem): boolean {
			const key = sessionResource.toString();
			sessionOptions.set(key, (sessionOptions.get(key) ?? new Map()).set(optionId, value));
			sessionOptionsChanged.fire({ sessionResource, updates: new Map([[optionId, value]]) });
			return true;
		}
		override getSessionOptions(sessionResource: URI): ReadonlyChatSessionOptionsMap | undefined {
			return sessionOptions.get(sessionResource.toString());
		}
		override registerSessionResourceAlias(untitledResource: URI, realResource: URI): void {
			aliases.push({ draft: untitledResource.toString(), session: realResource.toString() });
		}
		override async deleteChatSessionItem(resource: URI, token: CancellationToken): Promise<void> {
			const controller = controllers.get(resource.scheme);
			assert.ok(controller?.deleteChatSessionItem);
			await controller.deleteChatSessionItem(resource, token);
		}
	}();
	instantiationService.stub(IChatSessionsService, chatSessionsService);
	instantiationService.stub(IAgentHostService, new class extends mock<IAgentHostService>() { }());
	instantiationService.stub(IConfigurationService, configuration);
	instantiationService.stub(ITelemetryService, NullTelemetryService);
	instantiationService.stub(ICloudSandboxTelemetryService, new class extends mock<ICloudSandboxTelemetryService>() {
		override reportSessionFeed() { }
	}());
	instantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() {
		override readonly onDidAddWidget = widgetAdded.event;
		override readonly onDidRemoveWidget = widgetRemoved.event;
		override readonly onDidBackgroundSession = backgroundSession.event;
		override getAllWidgets() { return [...widgets]; }
	}());
	instantiationService.stub(ILogService, new class extends NullLogService {
		override warn(message: string): void { calls.repositoryErrors.push(message); }
	}());
	instantiationService.stub(IStorageService, options?.storageService ?? store.add(new InMemoryStorageService()));
	const workspaceTrust = store.add(new TestWorkspaceTrustManagementService(options?.workspaceTrusted ?? true));
	instantiationService.stub(IWorkspaceTrustManagementService, workspaceTrust);
	instantiationService.stub(IHostService, new class extends mock<IHostService>() {
		override readonly onDidChangeFocus = focusChanged.event;
		override get hasFocus() { return state.hasFocus; }
	}());
	instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
		override readonly onDidChangeViewVisibility = viewVisibilityChanged.event;
		override isViewVisible(id: string) { return id === ChatViewId && state.chatVisible; }
	}());
	instantiationService.stub(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
		override readonly onDidChangeSentiment = sentimentChanged.event;
		override get sentiment() { return { hidden: state.hidden }; }
	}());
	const defaultAccountService = options?.defaultAccountService ?? new class extends mock<IDefaultAccountService>() {
		override readonly onDidChangeDefaultAccount = defaultAccountChanged.event;
		override get currentDefaultAccount(): IDefaultAccount {
			return upcastPartial<IDefaultAccount>({
				entitlementsData: upcastPartial<IEntitlementsData>({ cloud_sessions_enabled: state.cloudSessionsEnabled }),
			});
		}
		override async getDefaultAccount() { return this.currentDefaultAccount; }
	}();
	instantiationService.stub(IDefaultAccountService, defaultAccountService);
	instantiationService.stub(ICloudSandboxApiService, new class extends mock<ICloudSandboxApiService>() {
		override readonly onDidChangeAccount = accountChanged.event;
		override invalidateSessionHistory(): void { }
		override clearSessionHistory(taskId?: string): void { calls.clearedHistory.push(taskId); }
		override async getAccountKey() { return options?.getAccountKey ? options.getAccountKey(state.accountKey) : state.accountKey; }
		override async reserveSession(request: ICloudSandboxReserveSessionRequest) {
			allocations.push('reserve');
			reservationRequests.push(request);
			if (!allocationStarted.isSettled) {
				void allocationStarted.complete();
			}
			return options?.reserveSession ? options.reserveSession(request) : reservedSession();
		}
		override async connectSessionFeed(token: CancellationToken) {
			calls.feedNegotiations++;
			networkCalls.push('feed');
			return options?.connectSessionFeed?.(token);
		}
		override async listSessions(_token: CancellationToken, discoveryOptions?: ICloudSandboxDiscoveryOptions) {
			calls.discovered++;
			networkCalls.push('list');
			discoveryRequests.push(discoveryOptions);
			discoveryModes.push(discoveryOptions?.incremental === true);
			discoveryTriggers.push(discoveryOptions?.trigger);
			return options?.listSessions ? options.listSessions() : state.result;
		}
		override async resolveSession(taskId: string): Promise<ICloudSandboxDiscoveredSession> {
			if (!options?.resolveSession) {
				throw new Error('Unexpected execution detail read');
			}
			return options.resolveSession(taskId);
		}
		override async createSession(request: ICloudSandboxCreateSessionRequest, token: CancellationToken, onRequest?: () => void): Promise<ICloudSandboxCreatedSession> {
			calls.created++;
			calls.createRequests.push(request);
			options?.beforeTaskRequest?.();
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			if (!options?.createSession) {
				throw new Error('Opening a discovered session must not create a task');
			}
			onRequest?.();
			taskDispatches++;
			return options.createSession(request, token);
		}
		override async getEnvironment(id: string) { return { id, status: state.online ? 'online' as const : 'offline' as const }; }
		override async getSessionHistory(taskId: string, token: CancellationToken) {
			calls.history.push(taskId);
			return options?.getSessionHistory ? options.getSessionHistory(token) : history();
		}
		override async deleteTask(taskId: string, token: CancellationToken): Promise<void> {
			calls.deletedTasks.push(taskId);
			await options?.deleteTask?.(taskId, token);
			if (!taskDeleted.isSettled) {
				void taskDeleted.complete();
			}
		}
		override async renameTask(taskId: string, title: string): Promise<void> {
			calls.renamedTasks.push({ taskId, title });
			if (state.renameTaskError) {
				throw state.renameTaskError;
			}
		}
		override async setTaskArchived(taskId: string, archived: boolean, token: CancellationToken): Promise<void> {
			calls.archivedTasks.push({ taskId, archived });
			await options?.setTaskArchived?.(taskId, archived, token);
		}
	}());
	instantiationService.stub(ICloudSandboxAgentHostService, new class extends mock<ICloudSandboxAgentHostService>() {
		override async connect(connectOptions: ICloudSandboxConnectOptions, token: CancellationToken) {
			calls.connected.push(connectOptions);
			calls.connectTokens.push(token);
			await options?.connect?.(connectOptions, token);
			if (token.isCancellationRequested) {
				return cloudSandboxAddress(connectOptions.environmentId);
			}
			if (state.connectError) {
				throw state.connectError;
			}
			state.connected = true;
			connectionsChanged.fire();
			if (state.completeAuthentication) {
				authenticationPending.set(false, undefined);
			}
			initialConnection.complete();
			return cloudSandboxAddress(connectOptions.environmentId);
		}
		override async disconnect(candidate: string): Promise<void> {
			calls.removed.push(candidate);
			state.connected = false;
		}
	}());
	instantiationService.stub(IRemoteAgentHostService, options?.remoteAgentHostService ?? new class extends mock<IRemoteAgentHostService>() {
		override readonly onDidChangeConnections = connectionsChanged.event;
		override readonly configuredEntries = [];
		override get connections() {
			return state.connected ? [upcastPartial<IRemoteAgentHostConnectionInfo>({
				address, name: discovered.name, clientId: connection.clientId, status: RemoteAgentHostConnectionStatus.connected,
			})] : [];
		}
		override getConnection(candidate: string) { return state.connected && candidate === address ? connection : undefined; }
		override getConnectionByAuthority(candidate: string) { return state.connected && candidate === authority ? connection : undefined; }
		override async removeRemoteAgentHost(candidate: string) {
			calls.removed.push(candidate);
			state.connected = false;
		}
	}());
	const customizations = new RemoteAgentHostConnectionCustomizationService();
	instantiationService.stub(IRemoteAgentHostConnectionCustomizationService, customizations);
	const catalogLoads: boolean[] = [];
	instantiationService.stub(ICloudSandboxModelCatalogService, new class extends mock<ICloudSandboxModelCatalogService>() {
		override readonly onDidChange = Event.None;
		override readonly catalog = options?.draftModels ? { models: options.draftModels } : undefined;
		override load(retry?: boolean): void { catalogLoads.push(retry === true); }
	}());
	const languageModelVendors: string[] = [];
	instantiationService.stub(ILanguageModelsService, new class extends mock<ILanguageModelsService>() {
		override readonly onDidChangeLanguageModels = Event.None;
		override deltaLanguageModelChatProviderDescriptors(added: readonly { vendor: string }[], removed: readonly { vendor: string }[]): void {
			for (const descriptor of added) {
				languageModelVendors.push(descriptor.vendor);
			}
			for (const descriptor of removed) {
				languageModelVendors.splice(languageModelVendors.indexOf(descriptor.vendor), 1);
			}
		}
		override registerLanguageModelProvider(): IDisposable { return Disposable.None; }
	}());
	instantiationService.stub(IRemoteAgentHostAuthenticationService, authenticationService);
	instantiationService.stub(IAgentHostService, new class extends mock<IAgentHostService>() {
		override readonly onAgentHostStart = Event.None;
		override readonly onAgentHostExit = Event.None;
		override readonly onDidNotification = Event.None;
		override readonly resourceUris = createAgentHostResourceUriMapper('local');
	}());
	instantiationService.stub(IPathService, { registerPathProvider: () => Disposable.None });
	instantiationService.stub(IChatAgentService, new class extends mock<IChatAgentService>() {
		override registerDynamicAgent(data: IChatAgentData, impl: IChatAgentImplementation): IDisposable {
			assert.ok(!agents.has(data.id), 'only one participant can serve a session type');
			agents.set(data.id, { ...data, ...impl });
			return toDisposable(() => agents.delete(data.id));
		}
		override invokeAgent(...args: Parameters<IChatAgentService['invokeAgent']>) {
			const [id, request, progress, history, token] = args;
			const agent = agents.get(id);
			assert.ok(agent);
			return agent.invoke(request, progress, history, token);
		}
	}());
	const policies: string[] = [];
	instantiationService.stub(IAgentHostConnectionsService, store.add(instantiationService.createInstance(class extends AgentHostConnectionsService {
		override registerSessionResolutionPolicy(connectionAuthority: string, policy: IAgentHostSessionResolutionPolicy) {
			assert.ok(policy.connectionAddress);
			assert.deepStrictEqual({
				connectionAuthority: agentHostAuthority(policy.connectionAddress),
				sessionSchemeAlias: policy.sessionSchemeAlias,
				defaultChangesetKind: policy.defaultChangesetKind,
			}, {
				connectionAuthority,
				sessionSchemeAlias: { ui: 'copilot', backend: 'ahp-session' },
				defaultChangesetKind: ChangesetKind.Session,
			});
			const registration = super.registerSessionResolutionPolicy(connectionAuthority, policy);
			policies.push(connectionAuthority);
			return toDisposable(() => {
				registration.dispose();
				policies.splice(policies.indexOf(connectionAuthority), 1);
			});
		}
	})));
	const resolvers = new Map<string, { resolve: (resource: URI) => RequestedWorkingDirectory; isNew: (resource: URI) => boolean }>();
	instantiationService.stub(IAgentHostSessionWorkingDirectoryResolver, new class extends mock<IAgentHostSessionWorkingDirectoryResolver>() {
		override registerResolver(type: string, resolve: (resource: URI) => RequestedWorkingDirectory, isNew: (resource: URI) => boolean = () => false) {
			resolvers.set(type, { resolve, isNew });
			return toDisposable(() => resolvers.delete(type));
		}
		override resolveRequested(resource: URI) { return resolvers.get(resource.scheme)?.resolve(resource); }
		override isNewSession(resource: URI) { return resolvers.get(resource.scheme)?.isNew(resource) ?? false; }
	}());
	instantiationService.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
		override readonly onDidChangeWorkspaceFolders = workspaceFoldersChanged.event;
		override readonly onDidChangeWorkbenchState = Event.None;
		override getWorkspace() {
			return testIWorkspace({ id: 'editor-workspace', folders: state.workspaceFolders });
		}
	}());
	const resolvedRepositories = new Map<string, ITestRepository>();
	const cancelledGitOperations = new Set<string>();
	instantiationService.stub(ILocalGitService, options?.localGitService ?? new class extends mock<ILocalGitService>() {
		override async getRepositoryRoot(operationId: string, dirPath: string): Promise<string | undefined> {
			const dirUri = URI.file(dirPath);
			const repo = options?.resolveRepository
				? await options.resolveRepository(dirUri, operationId)
				: state.repositories.find(candidate => extUriBiasedIgnorePathCase.isEqualOrParent(dirUri, candidate.rootUri));
			if (repo) {
				resolvedRepositories.set(extUriBiasedIgnorePathCase.getComparisonKey(repo.rootUri), repo);
				return repo.rootUri.fsPath;
			}
			return undefined;
		}
		override async getFetchRemotes(_operationId: string, repoPath: string): Promise<readonly ILocalGitRemote[]> {
			const rootUri = URI.file(repoPath);
			const repo = state.repositories.find(candidate => extUriBiasedIgnorePathCase.isEqual(candidate.rootUri, rootUri))
				?? resolvedRepositories.get(extUriBiasedIgnorePathCase.getComparisonKey(rootUri));
			return repo ? [...repo.remotes] : [];
		}
		override async cancel(operationId: string): Promise<void> {
			cancelledGitOperations.add(operationId);
		}
	}());
	const fileWatchers = new Map<string, Set<Emitter<FileChangesEvent>>>();
	const uncorrelatedFileChanges = store.add(new Emitter<FileChangesEvent>());
	instantiationService.stub(IFileService, options?.fileService ?? new class extends mock<IFileService>() {
		override readonly onDidFilesChange = uncorrelatedFileChanges.event;
		override hasProvider(resource: URI): boolean {
			return resource.scheme === Schemas.file;
		}
		override async stat(resource: URI): Promise<IFileStatWithMetadata> {
			const allRepos = [...state.repositories, ...resolvedRepositories.values()];
			if (allRepos.some(repo => extUriBiasedIgnorePathCase.isEqual(URI.joinPath(repo.rootUri, '.git'), resource))) {
				return upcastPartial<IFileStatWithMetadata>({ isDirectory: true, resource });
			}
			throw new FileOperationError('File not found', FileOperationResult.FILE_NOT_FOUND);
		}
		override async readFile(resource: URI): Promise<IFileContent> {
			const allRepos = [...state.repositories, ...resolvedRepositories.values()];
			const repo = allRepos.find(candidate => extUriBiasedIgnorePathCase.isEqual(URI.joinPath(candidate.rootUri, '.git', 'config'), resource));
			if (repo) {
				const content = repo.remotes.map(remote => `[remote "${remote.name}"]\n\turl = ${remote.fetchUrl}\n`).join('');
				return upcastPartial<IFileContent>({ resource, value: VSBuffer.fromString(content) });
			}
			throw new FileOperationError('File not found', FileOperationResult.FILE_NOT_FOUND);
		}
		override createWatcher(resource: URI) {
			const key = extUriBiasedIgnorePathCase.getComparisonKey(resource);
			const emitter = new Emitter<FileChangesEvent>();
			let set = fileWatchers.get(key);
			if (!set) {
				set = new Set();
				fileWatchers.set(key, set);
			}
			set.add(emitter);
			return {
				onDidChange: emitter.event,
				dispose: () => {
					set.delete(emitter);
					if (set.size === 0) {
						fileWatchers.delete(key);
					}
					emitter.dispose();
				},
			};
		}
	}());
	instantiationService.stub(ISCMService, new class extends mock<ISCMService>() {
		override readonly onDidAddRepository = repositoryAdded.event;
		override readonly onDidRemoveRepository = repositoryRemoved.event;
		override get repositories() { return scmRepositories.values(); }
	}());
	instantiationService.stub(IChatService, new class extends mock<IChatService>() {
		override readonly onDidSubmitRequest = Event.None;
		override readonly onDidDisposeSession = sessionDisposed.event;
		override setSessionTitle(): void { }
		override getSession(sessionResource: URI): IChatModel | undefined {
			const request = draftRequests.get(sessionResource.toString());
			return request ? upcastPartial<IChatModel>({ getRequests: () => [request] }) : undefined;
		}
		override async acquireOrLoadSession(sessionResource: URI): Promise<IChatModelReference | undefined> {
			assert.ok(contentProviders.has(sessionResource.scheme), `session ${sessionResource.toString()} has no content provider`);
			return { object: upcastPartial<IChatModel>({ sessionResource }), dispose: () => { } };
		}
		override async sendRequest(sessionResource: URI, message: string, options?: IChatSendRequestOptions): Promise<ChatSendResult> {
			sends.push({ session: sessionResource.toString(), message, options });
			return state.sendResult ?? { kind: 'sent', data: upcastPartial<IChatSendRequestData>({ responseCreatedPromise: Promise.resolve(upcastPartial<IChatResponseModel>({})) }) };
		}
		override addCompleteRequest(sessionResource: URI, message: IParsedChatRequest | string, _variableData: IChatRequestVariableData | undefined, _attempt: number | undefined, response: IChatCompleteResponse): void {
			completed.push({ session: sessionResource.toString(), message: typeof message === 'string' ? message : message.text, error: response.result?.errorDetails?.message });
		}
	}());
	instantiationService.stub(IAgentHostUntitledProvisionalSessionService, new class extends mock<IAgentHostUntitledProvisionalSessionService>() { }());
	instantiationService.stub(IAgentHostImportConversationStore, new class extends mock<IAgentHostImportConversationStore>() { }());
	instantiationService.stub(IAgentHostNewSessionFolderService, new class extends mock<IAgentHostNewSessionFolderService>() { }());
	const preparation = store.add(instantiationService.createInstance(CloudSandboxDraftPreparationService));
	instantiationService.stub(ICloudSandboxDraftPreparationService, preparation);
	const contribution = store.add(instantiationService.createInstance(TestEditorCloudSandboxContribution));
	if (options?.pickRepository) {
		contribution.pickRepository = options.pickRepository;
	}
	return {
		instantiationService, contribution, controllers, contributions, contentProviders, optionGroups, sessionOptions, catalogLoads, languageModelVendors, customizations, progressMessages, progressCommands, agents, aliases, sends, completed, chatSessionsService, state, calls, policies, notifications, errorNotifications, resolvers, sentimentChanged, accountChanged, authenticationPending, initialRefreshes, connectionsChanged, focusChanged, discoveryModes, discoveryTriggers, discoveryRequests, networkCalls, viewVisibilityChanged, workspaceTrust, preparation, allocations, reservationRequests, cancelledGitOperations,
		setChatVisible: async (visible: boolean) => {
			state.chatVisible = visible;
			viewVisibilityChanged.fire({ id: ChatViewId, visible });
			await contribution.refresh(CancellationToken.None, 'automatic');
		},
		whenAllocationStarted: allocationStarted.p,
		whenTaskDeleted: taskDeleted.p,
		get taskDispatches() { return taskDispatches; },
		setCloudSessionsEnabled(value: boolean | undefined, notify = true) {
			state.cloudSessionsEnabled = value;
			if (notify) {
				defaultAccountChanged.fire(defaultAccountService.currentDefaultAccount);
			}
		},
		addDraftWidget(initialResource = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' })) {
			let resource = initialResource;
			let input = '';
			let visible = true;
			const inputChanged = store.add(new Emitter<void>());
			const shown = store.add(new Emitter<void>());
			const viewModelChanged = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
			const widget = upcastPartial<IChatWidget>({
				get visible() { return visible; },
				get viewModel() {
					return upcastPartial<NonNullable<IChatWidget['viewModel']>>({
						sessionResource: resource,
						model: upcastPartial<IChatModel>({ sessionResource: resource, get hasRequests() { return draftRequests.has(resource.toString()); } }),
					});
				},
				getInput: () => input,
				onDidChangeParsedInput: inputChanged.event,
				onDidShow: shown.event,
				onDidChangeViewModel: viewModelChanged.event,
			});
			widgets.add(widget);
			widgetAdded.fire(widget);
			return {
				setInput(value: string) { input = value; inputChanged.fire(); },
				setVisible(value: boolean) {
					visible = value;
					if (visible) {
						shown.fire();
					}
				},
				selectSession(next: URI) {
					const previous = resource;
					resource = next;
					viewModelChanged.fire({ previousSessionResource: previous, currentSessionResource: next });
					backgroundSession.fire(previous);
				},
				close() {
					widgets.delete(widget);
					widgetRemoved.fire(widget);
					backgroundSession.fire(resource);
					sessionDisposed.fire({ sessionResources: [resource], reason: 'disposed' });
				},
			};
		},
		whenConnected: initialConnection.p,
		refresh: async (reason: ChatSessionRefreshReason = 'manual') => {
			await contribution.refresh(CancellationToken.None, reason);
			await Promise.all(initialRefreshes);
		},
		items: () => [...controllers.values()].flatMap(controller => controller.items),
		/**
		 * Send the first turn of a draft to the creation participant, the way the chat widget does
		 * for a draft locked to it. Option picks are recorded on the draft first. `modelPrompt` is what
		 * the model is sent when that differs from the draft's own text.
		 */
		startDraft: (prompt: string, draftOptions?: { readonly resource?: URI; readonly options?: ReadonlyChatSessionOptionsMap; readonly token?: CancellationToken; readonly model?: string; readonly modelConfiguration?: Record<string, unknown>; readonly variables?: readonly IChatRequestVariableEntry[]; readonly attachedContext?: readonly IChatRequestVariableEntry[]; readonly modelPrompt?: string }) => {
			const draft = draftOptions?.resource ?? URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
			for (const [optionId, value] of draftOptions?.options ?? []) {
				chatSessionsService.setSessionOption(draft, optionId, value);
			}
			const agent = agents.get(CLOUD_SANDBOX_SESSION_TYPE);
			assert.ok(agent, 'the creation participant is not registered');
			const request: IChatAgentRequest = {
				sessionResource: draft,
				requestId: 'draft-request',
				agentId: agent.id,
				message: draftOptions?.modelPrompt ?? prompt,
				variables: { variables: [...(draftOptions?.variables ?? [])] },
				location: ChatAgentLocation.Chat,
				userSelectedModelId: draftOptions?.model,
				modelConfiguration: draftOptions?.modelConfiguration,
			};
			draftRequests.set(draft.toString(), upcastPartial<IChatRequestModel>({
				id: request.requestId,
				message: upcastPartial<IParsedChatRequest>({ text: prompt }),
				modeInfo: { kind: ChatModeKind.Agent, isBuiltin: true, modeInstructions: undefined, telemetryModeId: 'agent', applyCodeBlockSuggestionId: undefined },
				attachedContext: [...(draftOptions?.attachedContext ?? [])],
			}));
			const progress = (parts: IChatProgress[]) => {
				for (const part of parts) {
					if (part.kind === 'command') {
						progressCommands.push(part);
						continue;
					}
					assert.strictEqual(part.kind, 'progressMessage');
					progressMessages.push(part.kind === 'progressMessage' ? part.content.value : '');
				}
			};
			return agent.invoke(request, progress, [], draftOptions?.token ?? CancellationToken.None);
		},
		/** Every draft picker as `id*` for defaults. */
		draftOptions: () => (optionGroups.get(CLOUD_SANDBOX_SESSION_TYPE) ?? []).map(group => ({
			id: group.id,
			items: group.items.map(item => `${item.id}${item.default ? '*' : ''}`),
			selected: group.selected?.id,
			commands: group.commands?.map(command => command.command),
		})),
		/** The repository picker alone, or `[]` when the draft asks no repository question. */
		repositoryOptions: () => (optionGroups.get(CLOUD_SANDBOX_SESSION_TYPE) ?? []).filter(group => group.id === CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP).map(group => ({
			id: group.id,
			items: group.items.map(item => `${item.id}${item.default ? '*' : ''}`),
			selected: group.selected?.id,
			commands: group.commands?.map(command => command.command),
		})),
		executeCommand: (id: string, ...args: unknown[]) => {
			const command = CommandsRegistry.getCommand(id);
			assert.ok(command, `command '${id}' is not registered`);
			return instantiationService.invokeFunction(accessor => command.handler(accessor, ...args));
		},
		setWorkspaceFolders: (folders: readonly URI[]) => {
			const removed = state.workspaceFolders;
			state.workspaceFolders = folders.map(toWorkspaceFolder);
			workspaceFoldersChanged.fire({ added: state.workspaceFolders, removed, changed: [] });
		},
		addRepository: (repository: ITestRepository) => {
			if (!state.repositories.includes(repository)) {
				state.repositories.push(repository);
			}
			const scm = scmRepository(repository);
			scmRepositories.set(repository, scm);
			repositoryAdded.fire(scm);
		},
		removeRepository: (repository: ITestRepository) => {
			state.repositories = state.repositories.filter(candidate => candidate !== repository);
			resolvedRepositories.delete(extUriBiasedIgnorePathCase.getComparisonKey(repository.rootUri));
			const scm = scmRepositories.get(repository);
			scmRepositories.delete(repository);
			if (scm) {
				repositoryRemoved.fire(scm);
			}
		},
		fireFileChange: (watchedUri: URI, changedUri: URI = watchedUri, type: FileChangeType = FileChangeType.UPDATED) => {
			const event = new FileChangesEvent([{ resource: changedUri, type }], false);
			for (const emitter of fileWatchers.get(extUriBiasedIgnorePathCase.getComparisonKey(watchedUri)) ?? []) {
				emitter.fire(event);
			}
		},
		fireUncorrelatedFileChange: (changedUri: URI, type: FileChangeType = FileChangeType.UPDATED) => {
			uncorrelatedFileChanges.fire(new FileChangesEvent([{ resource: changedUri, type }], false));
		},
		updateRepositoryRemotes: (repo: ITestRepository, remotes: readonly ILocalGitRemote[]) => {
			repo.remotes = [...remotes];
			const configUri = URI.joinPath(repo.rootUri, '.git', 'config');
			const event = new FileChangesEvent([{ resource: configUri, type: FileChangeType.UPDATED }], false);
			for (const emitter of fileWatchers.get(extUriBiasedIgnorePathCase.getComparisonKey(configUri)) ?? []) {
				emitter.fire(event);
			}
		},
		setEnabled: async (key: string, enabled: boolean) => {
			await configuration.setUserConfiguration(key, enabled);
			configuration.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: candidate => candidate === key,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				source: ConfigurationTarget.USER,
			});
		},
	};
}

suite('Editor cloud sandbox discovery', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('defers feed negotiation and listing until Chat is first presented despite startup callbacks', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const h = createHarness(store, { chatVisible: false });
		await Promise.all(h.initialRefreshes);
		await h.refresh('automatic');
		h.accountChanged.fire(h.state.accountKey);
		h.focusChanged.fire(true);
		h.connectionsChanged.fire();
		h.sentimentChanged.fire();
		h.viewVisibilityChanged.fire({ id: 'unrelated-view', visible: true });
		await h.setEnabled(CloudSandboxSessionFeedEnabledSettingId, false);
		await h.setEnabled(CloudSandboxSessionFeedEnabledSettingId, true);
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, true);
		await timeout(20 * 60_000);
		await h.refresh('automatic');
		const before = [...h.networkCalls];

		await h.setChatVisible(true);
		await h.setChatVisible(false);
		await h.setChatVisible(true);
		assert.deepStrictEqual({
			before, after: h.networkCalls,
			requests: h.discoveryRequests.map(request => ({
				incremental: request?.incremental, includeArchived: request?.includeArchived,
				trigger: request?.trigger, taskIds: request?.taskIds,
			})),
			items: h.items().map(item => item.resource.toString()),
		}, {
			before: [], after: ['feed', 'list'],
			requests: [{ incremental: false, includeArchived: false, trigger: 'startup', taskIds: undefined }],
			items: [resource.toString()],
		});
	}));

	test('first Chat presentation shares in-flight initialization and disposal cancels publication', async () => {
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
		const h = createHarness(store, {
			chatVisible: false,
			listSessions: () => { void started.complete(); return pending.p; },
		});
		const shown = h.setChatVisible(true);
		await started.p;
		const reshown = h.setChatVisible(true);
		h.contribution.dispose();
		await pending.complete({ kind: 'complete', sessions: [discovered] });
		await Promise.all([shown, reshown]);
		await h.setChatVisible(true);
		assert.deepStrictEqual({ network: h.networkCalls, items: h.items(), controllers: h.controllers.size }, {
			network: ['feed', 'list'], items: [], controllers: 0,
		});
	});

	test('Chat can be shown while the local account lookup is still pending', async () => {
		const account = new DeferredPromise<string | undefined>();
		const h = createHarness(store, { chatVisible: false, getAccountKey: () => account.p });
		const before = [...h.networkCalls];
		const shown = h.setChatVisible(true);
		await account.complete(h.state.accountKey);
		await shown;
		assert.deepStrictEqual({ before, network: h.networkCalls }, {
			before: [], network: ['feed', 'list'],
		});
	});

	test('first demand after local cache publication starts a network pass', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const first = createHarness(store, { storageService });
		await Promise.all(first.initialRefreshes);
		first.contribution.dispose();
		const h = createHarness(store, { storageService, chatVisible: false, workspaceFolders: [], repositories: [] });
		h.contribution.materializeTasks = false;
		const shown = new DeferredPromise<void>();
		store.add(Event.once(h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.onDidChangeChatSessionItems)(() => {
			queueMicrotask(() => {
				void h.setChatVisible(true).then(() => shown.complete(), error => shown.error(error));
			});
		}));
		await shown.p;
		assert.deepStrictEqual(h.networkCalls, ['feed', 'list']);
	});

	test('disposal before first presentation removes the demand listener', async () => {
		const h = createHarness(store, { chatVisible: false });
		h.contribution.dispose();
		await h.setChatVisible(true);
		h.accountChanged.fire(h.state.accountKey);
		h.focusChanged.fire(true);
		assert.deepStrictEqual(h.networkCalls, []);
	});

	test('disabling during first feed negotiation cancels it without listing and re-enable starts afresh', async () => {
		const started = new DeferredPromise<CancellationToken>();
		const pending = new DeferredPromise<undefined>();
		const h = createHarness(store, {
			chatVisible: false,
			connectSessionFeed: async token => {
				if (!started.isSettled) {
					void started.complete(token);
					return pending.p;
				}
				return undefined;
			},
		});
		const shown = h.setChatVisible(true);
		const token = await started.p;
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
		await pending.complete(undefined);
		await shown;
		const disabled = { cancelled: token.isCancellationRequested, network: [...h.networkCalls], items: h.items() };
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, true);
		await h.refresh('automatic');
		assert.deepStrictEqual({ disabled, network: h.networkCalls, items: h.items().map(item => item.label) }, {
			disabled: { cancelled: true, network: ['feed'], items: [] },
			network: ['feed', 'feed', 'list'], items: [discovered.name],
		});
	});

	for (const inactive of ['backgroundWindow', 'hiddenChat'] as const) {
		test(`defers automatic scans and deduplicates task hints with ${inactive}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const h = createHarness(store, { sessionFeed: { connected: true, start: async () => { }, dispose: () => { } } });
			await Promise.all(h.initialRefreshes);
			h.state.hasFocus = inactive !== 'backgroundWindow';
			await h.setChatVisible(inactive !== 'hiddenChat');
			await h.contribution.refreshTasks([otherDiscovered.taskId]);
			await h.contribution.refreshTasks([otherDiscovered.taskId, discovered.taskId]);
			await h.contribution.refreshFeed('renewal');
			await h.contribution.refreshFeed('reconnect');
			h.accountChanged.fire(h.state.accountKey);
			h.sentimentChanged.fire();
			await timeout(20 * 60_000);
			const before = { requests: h.discoveryRequests.length, items: h.items().map(item => item.resource.toString()) };
			h.state.result = { kind: 'incremental', sessions: [{ ...otherDiscovered, repoName: discovered.repoName }], removedTaskIds: [] };
			h.state.hasFocus = true;
			h.focusChanged.fire(true);
			await h.setChatVisible(true);
			assert.deepStrictEqual({
				before,
				resumed: h.discoveryRequests.slice(1).map(request => ({ incremental: request?.incremental, taskIds: request?.taskIds })),
				items: h.items().map(item => item.resource.toString()),
			}, {
				before: { requests: 1, items: [resource.toString()] },
				resumed: [{ incremental: false, taskIds: undefined }, { incremental: true, taskIds: [otherDiscovered.taskId, discovered.taskId] }],
				items: [resource.toString(), cloudSandboxTaskResource(otherDiscovered.taskId).toString()],
			});
		}));
	}

	test('defers initially visible Chat in a background window until the window gains focus', async () => {
		const listed = new DeferredPromise<void>();
		const h = createHarness(store, {
			hasFocus: false,
			listSessions: async () => { void listed.complete(); return { kind: 'complete', sessions: [] }; },
		});
		await Promise.all(h.initialRefreshes);
		await h.refresh('automatic');
		const before = [...h.networkCalls];
		h.state.hasFocus = true;
		h.focusChanged.fire(true);
		await listed.p;
		assert.deepStrictEqual({ before, network: h.networkCalls }, { before: [], network: ['feed', 'list'] });
	});

	test('feed renewal allows a minute of inactivity for window focus and Chat visibility', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const h = createHarness(store, { sessionFeed: { connected: true, start: async () => { }, dispose: () => { } } });
		await Promise.all(h.initialRefreshes);
		const instances = sinon.spy(h.instantiationService, 'createInstance');
		await h.setEnabled(CloudSandboxSessionFeedEnabledSettingId, false);
		await h.setEnabled(CloudSandboxSessionFeedEnabledSettingId, true);
		await h.refresh('automatic');
		const canConnect = instances.getCalls().find(call => call.args[0] === CloudSandboxSessionFeed)?.args[4];
		assert.ok(typeof canConnect === 'function');
		const allowed = [canConnect()];
		h.state.hasFocus = false;
		h.focusChanged.fire(false);
		await timeout(59_999);
		allowed.push(canConnect());
		await timeout(1);
		allowed.push(canConnect());
		h.state.hasFocus = true;
		h.focusChanged.fire(true);
		allowed.push(canConnect());
		await h.setChatVisible(false);
		await timeout(59_999);
		allowed.push(canConnect());
		await timeout(1);
		allowed.push(canConnect());
		await h.setChatVisible(true);
		allowed.push(canConnect());
		assert.deepStrictEqual(allowed, [true, true, false, true, true, false, true]);
	}));

	test('resumes a deferred feed before one catch-up even when the old socket remains connected', async () => {
		let deferred = false;
		const calls: string[] = [];
		const h = createHarness(store, {
			sessionFeed: {
				connected: true,
				get deferred() { return deferred; },
				start: async () => { calls.push('feed'); deferred = false; },
				dispose: () => { },
			},
			listSessions: async () => { calls.push('list'); return { kind: 'complete', sessions: [] }; },
		});
		await Promise.all(h.initialRefreshes);
		await h.setChatVisible(false);
		deferred = true;
		h.state.chatVisible = true;
		h.viewVisibilityChanged.fire({ id: ChatViewId, visible: true });
		await h.refresh('automatic');
		assert.deepStrictEqual(calls, ['feed', 'list', 'feed', 'list']);
	});

	for (const deferred of ['taskHints', 'feedRetry'] as const) {
		test(`resuming during an in-flight inventory scan drains deferred ${deferred}`, async () => {
			const started = new DeferredPromise<void>();
			const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
			let feedDeferred = false;
			let scans = 0;
			const h = createHarness(store, {
				sessionFeed: {
					connected: true,
					get deferred() { return feedDeferred; },
					start: async () => { feedDeferred = false; },
					dispose: () => { },
				},
				listSessions: async () => {
					if (++scans === 2) {
						void started.complete();
						return pending.p;
					}
					return { kind: 'complete', sessions: [] };
				},
			});
			await Promise.all(h.initialRefreshes);
			const scan = h.refresh();
			await started.p;
			h.state.hasFocus = false;
			if (deferred === 'taskHints') {
				await h.contribution.refreshTasks(['deferred-task']);
			} else {
				feedDeferred = true;
			}
			h.state.hasFocus = true;
			h.focusChanged.fire(true);
			await pending.complete({ kind: 'complete', sessions: [] });
			await scan;
			await timeout(0);
			assert.deepStrictEqual({
				requests: h.discoveryRequests.map(request => ({ trigger: request?.trigger, taskIds: request?.taskIds })),
				feedDeferred,
			}, {
				requests: [
					{ trigger: 'startup', taskIds: undefined },
					{ trigger: 'manual', taskIds: undefined },
					deferred === 'taskHints' ? { trigger: 'feedChange', taskIds: ['deferred-task'] } : { trigger: 'focus', taskIds: undefined },
				],
				feedDeferred: false,
			});
		});
	}

	for (const change of ['account', 'enablement'] as const) {
		test(`${change} changes discard task hints deferred while Chat is hidden`, async () => {
			const h = createHarness(store);
			await Promise.all(h.initialRefreshes);
			await h.setChatVisible(false);
			await h.contribution.refreshTasks(['old-account-task']);
			if (change === 'account') {
				h.state.accountKey = 'github:other-account';
				h.accountChanged.fire(h.state.accountKey);
				await timeout(0);
			} else {
				await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
				await h.setEnabled(RemoteAgentHostsEnabledSettingId, true);
			}
			const before = h.discoveryRequests.length;
			await h.setChatVisible(true);
			assert.deepStrictEqual({ before, taskIds: h.discoveryRequests.map(request => request?.taskIds) }, {
				before: 1, taskIds: [undefined, undefined],
			});
		});
	}

	test('does not list if the window loses focus during feed negotiation', async () => {
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<undefined>();
		const h = createHarness(store, { connectSessionFeed: () => { void started.complete(); return pending.p; } });
		await started.p;
		h.state.hasFocus = false;
		await pending.complete(undefined);
		await Promise.all(h.initialRefreshes);
		const before = [...h.networkCalls];
		h.state.hasFocus = true;
		h.focusChanged.fire(true);
		await h.refresh('automatic');
		assert.deepStrictEqual({ before, network: h.networkCalls }, { before: ['feed'], network: ['feed', 'list'] });
	});

	test('manual refresh while inactive does not start a feed and resumes monitoring when Chat is shown', async () => {
		const h = createHarness(store, { hasFocus: false, chatVisible: false });
		await h.refresh();
		const before = [...h.networkCalls];
		h.state.hasFocus = true;
		h.focusChanged.fire(true);
		await h.setChatVisible(true);
		assert.deepStrictEqual({ before, network: h.networkCalls }, { before: ['list'], network: ['list', 'feed', 'list'] });
	});

	test('remembers Chat demand while disabled and resumes discovery when authentication arrives', async () => {
		const h = createHarness(store, { chatVisible: false, enabled: false });
		await h.setChatVisible(true);
		h.state.accountKey = undefined;
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, true);
		await h.refresh('automatic');
		const before = [...h.networkCalls];
		h.state.accountKey = 'github:signed-in';
		h.accountChanged.fire(h.state.accountKey);
		await h.refresh('automatic');
		assert.deepStrictEqual({ before, after: h.networkCalls, items: h.items().map(item => item.label) }, {
			before: [], after: ['feed', 'list'], items: [discovered.name],
		});
	});

	test('restores cached task routing locally before first network demand', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const first = createHarness(store, { storageService });
		await Promise.all(first.initialRefreshes);
		first.contribution.dispose();
		const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
		const h = createHarness(store, { storageService, chatVisible: false, listSessions: () => pending.p });
		h.contribution.materializeTasks = false;
		await Promise.all(h.initialRefreshes);
		await timeout(0);
		const before = { network: [...h.networkCalls], items: h.items().map(item => item.resource.toString()) };
		const content = store.add(await h.contentProviders.get(CLOUD_SANDBOX_TASK_SCHEME)!.provideChatSessionContent(resource, CancellationToken.None));
		await pending.complete({ kind: 'complete', sessions: [discovered] });
		await h.setChatVisible(true);
		assert.deepStrictEqual({
			before, network: h.networkCalls, resource: content.sessionResource.toString(),
			prompts: content.history.filter(item => item.type === 'request').map(item => item.prompt),
			created: h.calls.created, connected: h.calls.connected,
		}, {
			before: { network: [], items: [resource.toString()] },
			network: ['feed', 'list'], resource: resource.toString(), prompts: ['Original request'],
			created: 0, connected: [],
		});
	});

	test('restored legacy conversations activate from account-scoped cached bindings without the sidebar', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const first = createHarness(store, { storageService });
		await Promise.all(first.initialRefreshes);
		first.contribution.dispose();

		const contributionStore = store.add(new DisposableStore());
		const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		const instantiationService = store.add(workbenchInstantiationService({ contextKeyService: () => contextKeyService }, store));
		const chatSessionsService = store.add(instantiationService.createInstance(ChatSessionsService));
		const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
		const h = createHarness(contributionStore, {
			storageService, chatVisible: false, chatSessionsService,
			listSessions: () => pending.p,
		});
		h.contribution.materializeTasks = false;
		instantiationService.stub(IRemoteAgentHostService, h.instantiationService.get(IRemoteAgentHostService));
		await h.refresh('initial');
		const unrelated = await chatSessionsService.canResolveChatSession('remote-unrelated-host-copilot');
		const before = [...h.networkCalls];
		const activated = await chatSessionsService.canResolveChatSession(sessionType);
		const legacyResource = URI.from({ scheme: sessionType, path: `/${discovered.sessionId}` });
		const content = store.add(await chatSessionsService.getOrCreateChatSession(legacyResource, CancellationToken.None));
		await pending.complete({ kind: 'complete', sessions: [discovered] });
		await h.refresh('automatic');
		assert.deepStrictEqual({
			unrelated, before, activated, network: h.networkCalls, resource: content.sessionResource.toString(),
			prompts: content.history.filter(item => item.type === 'request').map(item => item.prompt),
			created: h.calls.created, connected: h.calls.connected,
		}, {
			unrelated: false, before: [], activated: true, network: [], resource: legacyResource.toString(),
			prompts: ['Original request'], created: 0, connected: [],
		});
	});

	test('unrelated remote activation does not add a Cloud account lookup or start discovery', async () => {
		const contributionStore = store.add(new DisposableStore());
		const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		const instantiationService = store.add(workbenchInstantiationService({ contextKeyService: () => contextKeyService }, store));
		const chatSessionsService = store.add(instantiationService.createInstance(ChatSessionsService));
		let accountLookups = 0;
		const h = createHarness(contributionStore, {
			chatVisible: false, chatSessionsService,
			getAccountKey: async () => {
				accountLookups++;
				throw new CloudSandboxAuthenticationRequiredError();
			},
		});
		instantiationService.stub(IRemoteAgentHostService, h.instantiationService.get(IRemoteAgentHostService));
		await h.refresh('initial');
		const before = accountLookups;
		const activated = await chatSessionsService.canResolveChatSession('remote-unrelated-host-copilot');
		assert.deepStrictEqual({ activated, addedLookups: accountLookups - before, network: h.networkCalls }, {
			activated: false, addedLookups: 0, network: [],
		});
	});

	test('opening a Cloud draft through the session service does not list while Chat is hidden', async () => {
		const contributionStore = store.add(new DisposableStore());
		const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		const instantiationService = store.add(workbenchInstantiationService({ contextKeyService: () => contextKeyService }, store));
		const chatSessionsService = store.add(instantiationService.createInstance(ChatSessionsService));
		const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
		const h = createHarness(contributionStore, { chatVisible: false, chatSessionsService, listSessions: () => pending.p });
		await h.refresh('initial');
		const before = [...h.networkCalls];
		const draftResource = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
		const draft = store.add(await chatSessionsService.getOrCreateChatSession(draftResource, CancellationToken.None));
		await timeout(0);
		const whileListing = [...h.networkCalls];
		await pending.complete({ kind: 'complete', sessions: [] });
		await h.refresh('automatic');
		assert.deepStrictEqual({ before, whileListing, resource: draft.sessionResource.toString(), created: h.calls.created }, {
			before: [], whileListing: [], resource: draftResource.toString(), created: 0,
		});
	});

	for (const action of ['draft', 'create', 'connect'] as const) {
		test(`${action} works without catalog listing while Chat is hidden`, async () => {
			const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
			const h = createHarness(store, {
				chatVisible: false,
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			await Promise.all(h.initialRefreshes);
			const run = async () => {
				switch (action) {
					case 'draft':
						store.add(await h.contentProviders.get(CLOUD_SANDBOX_SESSION_TYPE)!.provideChatSessionContent(URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' }), CancellationToken.None));
						break;
					case 'create':
						await h.startDraft('Fix the build');
						break;
					case 'connect':
						await h.contribution.connect({ environmentId: discovered.environmentId, sessionId: discovered.sessionId, name: discovered.name });
						break;
				}
			};
			await run();
			await h.refresh('automatic');
			assert.deepStrictEqual(h.networkCalls, []);
		});
	}

	test('first-use account failures retain the creation diagnostics command', async () => {
		const h = createHarness(store, {
			chatVisible: false,
			getAccountKey: async () => { throw new CloudSandboxAuthenticationRequiredError(); },
		});
		await assert.rejects(h.startDraft('Fix the build'), CloudSandboxStartupError);
		assert.deepStrictEqual({ commands: h.progressCommands.length, created: h.calls.created, network: h.networkCalls }, {
			commands: 1, created: 0, network: [],
		});
	});

	test('creating a Cloud session without the sidebar preserves the single first-turn dispatch', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			chatVisible: false,
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		await h.startDraft('Fix the build');
		assert.deepStrictEqual({
			network: h.networkCalls, created: h.calls.created,
			connections: h.calls.connected.map(options => options.sessionId),
			sends: h.sends.map(send => [send.session, send.message]),
		}, {
			network: [], created: 1, connections: [created.sessionId],
			sends: [[cloudSandboxTaskResource(created.taskId).toString(), 'Fix the build']],
		});
	});

	test('explicit connection demand works without the sidebar or a discovered task', async () => {
		const h = createHarness(store, { chatVisible: false });
		h.state.result = { kind: 'complete', sessions: [] };
		await Promise.all(h.initialRefreshes);
		const connectedAddress = await h.contribution.connect({ environmentId: discovered.environmentId, sessionId: discovered.sessionId, name: discovered.name });
		await h.refresh('automatic');
		assert.deepStrictEqual({
			connectedAddress, network: h.networkCalls, created: h.calls.created, connected: h.calls.connected,
		}, {
			connectedAddress: address, network: [], created: 0,
			connected: [{ environmentId: discovered.environmentId, sessionId: discovered.sessionId, name: discovered.name }],
		});
	});

	test('maps task and runtime chats to their sandbox environment as tasks come and go', async () => {
		const h = createHarness(store, { chatVisible: false });
		const runtimeResource = URI.from({ scheme: sessionType, path: `/${discovered.sessionId}` });
		const unknownTask = cloudSandboxTaskResource('unknown-task');
		const lookup = () => [resource, runtimeResource, unknownTask].map(candidate => h.contribution.getChatEnvironmentId(candidate, undefined));
		const taskEnvironment = derived(reader => h.contribution.getChatEnvironmentId(resource, reader));
		const observed: (string | undefined)[] = [];
		store.add(autorun(reader => { observed.push(taskEnvironment.read(reader)); }));

		const before = lookup();
		await h.setChatVisible(true);
		await h.contribution.connect({ environmentId: discovered.environmentId, sessionId: discovered.sessionId, name: discovered.name });
		const listed = lookup();
		h.state.result = { kind: 'incremental', sessions: [], removedTaskIds: [discovered.taskId] };
		await h.refresh();
		const removed = lookup();

		assert.deepStrictEqual({ before, listed, removed, observed }, {
			before: [undefined, undefined, undefined],
			listed: [discovered.environmentId, discovered.environmentId, undefined],
			removed: [undefined, discovered.environmentId, undefined],
			observed: [undefined, discovered.environmentId, undefined],
		});
	});

	test('connecting after first use does not add a catalog refresh trigger', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const h = createHarness(store);
		await Promise.all(h.initialRefreshes);
		h.state.hasFocus = false;
		await timeout(5 * 60_000 + 1_000);
		h.state.hasFocus = true;
		await h.contribution.connect({ environmentId: discovered.environmentId, sessionId: discovered.sessionId, name: discovered.name });
		await timeout(0);
		assert.deepStrictEqual({ network: h.networkCalls, modes: h.discoveryModes }, {
			network: ['feed', 'list'], modes: [false],
		});
	}));

	test('opens an unbound task through the task content provider and sends through the registered task participant', async () => {
		const resolved: string[] = [];
		const invoked: string[] = [];
		const h = createHarness(store, {
			resolveSession: async taskId => { resolved.push(taskId); return discovered; },
			connect: async () => {
				const provider = h.customizations.get(address)?.registerChatSessionContentProvider;
				assert.ok(provider);
				const registration = provider(sessionType, {
					provideChatSessionContent: async publicResource => new ReadOnlyChatSession(publicResource, [], 'Live title', constObservable(false)),
					provideChatInputCompletionTriggerCharacters: async () => ['@', '/'],
				});
				assert.ok(registration);
				store.add(registration);
			},
		});
		h.contribution.materializeTasks = false;
		const { environmentId: _environmentId, sessionId: _sessionId, ...summary } = discovered;
		h.state.result = { kind: 'complete', sessions: [summary] };
		await h.refresh();
		const listed = { resolved: [...resolved], policies: [...h.policies], connected: h.calls.connected.length };
		const taskProvider = h.contentProviders.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		const completionChanges: number[] = [];
		store.add(taskProvider.onDidChangeChatInputCompletionTriggerCharacters!(() => completionChanges.push(1)));
		const initialTriggers = await taskProvider.provideChatInputCompletionTriggerCharacters!();
		const content = store.add(await taskProvider.provideChatSessionContent(resource, CancellationToken.None));
		const beforeSend = { resource: content.sessionResource.toString(), prompts: content.history.filter(item => item.type === 'request').map(item => item.prompt), connected: h.calls.connected.length };
		store.add(h.instantiationService.get(IChatAgentService).registerDynamicAgent(upcastPartial<IChatAgentData>({ id: sessionType }), {
			invoke: async request => {
				invoked.push(request.sessionResource.toString());
				assert.strictEqual(content.isInputBlocked?.get(), false);
				return {};
			},
		}));
		const agent = h.agents.get(CLOUD_SANDBOX_TASK_SCHEME);
		assert.ok(agent);
		await agent.invoke({
			sessionResource: resource, requestId: 'follow-up', agentId: CLOUD_SANDBOX_TASK_SCHEME,
			message: 'Continue', variables: { variables: [] }, location: ChatAgentLocation.Chat,
		}, () => { }, [], CancellationToken.None);
		assert.deepStrictEqual({
			listed, beforeSend, resolved, invoked,
			binding: h.calls.connected.map(options => [options.sessionId, options.environmentId]),
			resources: h.items().map(item => item.resource.toString()),
			initialTriggers, liveTriggers: await taskProvider.provideChatInputCompletionTriggerCharacters!(), completionChanges,
		}, {
			listed: { resolved: [], policies: [], connected: 0 },
			beforeSend: { resource: resource.toString(), prompts: ['Original request'], connected: 0 },
			resolved: [discovered.taskId], invoked: [resource.toString()],
			binding: [[discovered.sessionId, discovered.environmentId]], resources: [resource.toString()],
			initialTriggers: [], liveTriggers: ['@', '/'], completionChanges: [1],
		});
	});

	test('manual discovery works without window focus while initial discovery is deferred', async () => {
		const h = createHarness(store, { hasFocus: false, sessionFeedEnabled: false });
		await Promise.all(h.initialRefreshes);
		await h.refresh();

		assert.deepStrictEqual({
			scans: h.calls.discovered, triggers: h.discoveryTriggers, items: h.items().map(item => item.label),
		}, { scans: 1, triggers: ['manual'], items: [discovered.name] });
	});

	test('manual refresh retries after an automatic scan awaiting authorization is refused', async () => {
		const entered = new DeferredPromise<void>();
		const authorization = new DeferredPromise<void>();
		let lookups = 0;
		let scans = 0;
		const h = createHarness(store, {
			sessionFeedEnabled: false,
			getAccountKey: async accountKey => {
				if (++lookups === 1) {
					await entered.complete();
					await authorization.p;
				}
				return accountKey;
			},
			listSessions: async () => ++scans === 1
				? { kind: 'failed', reason: 'Inventory authorization refused' }
				: { kind: 'complete', sessions: [discovered] },
		});
		await entered.p;
		const manual = h.refresh();
		await authorization.complete();
		await manual;
		assert.deepStrictEqual({ triggers: h.discoveryTriggers, items: h.items().map(item => item.label) }, {
			triggers: ['startup', 'manual'], items: [discovered.name],
		});
	});

	for (const sessionFeedEnabled of [false, true]) {
		test(`automatic refresh reuses fresh discovery with the feed ${sessionFeedEnabled ? 'enabled' : 'disabled'}`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const h = createHarness(store, { sessionFeedEnabled });
			await Promise.all(h.initialRefreshes);
			for (let i = 0; i < 10; i++) {
				await timeout(3_000);
				await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None, 'automatic');
			}
			const afterAutomatic = { scans: h.calls.discovered, triggers: [...h.discoveryTriggers], items: h.items().map(item => item.label) };

			h.state.result = { kind: 'complete', sessions: [{ ...discovered, name: 'Updated session' }] };
			await h.refresh();

			assert.deepStrictEqual({
				afterAutomatic,
				afterManual: { scans: h.calls.discovered, triggers: h.discoveryTriggers, items: h.items().map(item => item.label) },
			}, {
				afterAutomatic: { scans: 1, triggers: ['startup'], items: [discovered.name] },
				afterManual: { scans: 2, triggers: ['startup', 'manual'], items: ['Updated session'] },
			});
		}));
	}

	for (const connected of [false, true]) {
		test(`automatic refresh waits for initial discovery with the feed connected=${connected}`, async () => {
			const started = new DeferredPromise<void>();
			const initial = new DeferredPromise<ICloudSandboxDiscoveryResult>();
			const h = createHarness(store, {
				sessionFeed: { connected, start: async () => { }, dispose: () => { } },
				listSessions: () => {
					void started.complete();
					return initial.p;
				},
			});
			await started.p;
			const refreshes = Promise.all([h.refresh('automatic'), h.refresh('automatic')]);
			await initial.complete({ kind: 'complete', sessions: [discovered] });
			await refreshes;

			assert.deepStrictEqual({
				scans: h.calls.discovered, triggers: h.discoveryTriggers, items: h.items().map(item => item.label),
			}, { scans: 1, triggers: ['startup'], items: [discovered.name] });
		});

		test(`stale focus and automatic refresh defer to a connected feed without blocking manual refresh (connected=${connected})`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const h = createHarness(store, {
				sessionFeed: { connected, start: async () => { }, dispose: () => { } },
			});
			await Promise.all(h.initialRefreshes);
			h.state.hasFocus = false;
			await timeout(5 * 60_000 + 1);
			h.state.hasFocus = true;
			h.focusChanged.fire(true);
			await h.refresh('automatic');
			const afterAutomatic = { scans: h.calls.discovered, triggers: [...h.discoveryTriggers] };

			h.state.result = { kind: 'complete', sessions: [{ ...discovered, name: 'Updated session' }] };
			await h.refresh();

			assert.deepStrictEqual({
				afterAutomatic,
				afterManual: { scans: h.calls.discovered, triggers: h.discoveryTriggers, items: h.items().map(item => item.label) },
			}, {
				afterAutomatic: { scans: connected ? 1 : 2, triggers: connected ? ['startup'] : ['startup', 'focus'] },
				afterManual: {
					scans: connected ? 2 : 3,
					triggers: connected ? ['startup', 'manual'] : ['startup', 'focus', 'manual'],
					items: ['Updated session'],
				},
			});
		}));
	}

	for (const hasSessions of [false, true]) {
		test(`automatic discovery respects the ${hasSessions ? 'five-minute' : 'empty-inventory fifteen-minute'} interval`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			let result: ICloudSandboxDiscoveryResult = { kind: 'complete', sessions: hasSessions ? [discovered] : [] };
			const h = createHarness(store, { sessionFeedEnabled: false, listSessions: async () => result });
			await Promise.all(h.initialRefreshes);

			h.state.hasFocus = false;
			await timeout((hasSessions ? 5 : 15) * 60_000 - 1);
			h.state.hasFocus = true;
			await h.refresh('automatic');
			const beforeInterval = h.calls.discovered;

			h.state.hasFocus = false;
			await timeout(1);
			result = hasSessions
				? { kind: 'incremental', sessions: [], removedTaskIds: [discovered.taskId] }
				: { kind: 'complete', sessions: [discovered] };
			h.state.hasFocus = true;
			await h.refresh('automatic');

			assert.deepStrictEqual({
				beforeInterval, scans: h.calls.discovered, modes: h.discoveryModes, triggers: h.discoveryTriggers, items: h.items().map(item => item.label),
			}, {
				beforeInterval: 1, scans: 2, modes: [false, hasSessions], triggers: ['startup', 'automatic'], items: hasSessions ? [] : [discovered.name],
			});
		}));
	}

	test('cancelled refreshes do not discover for any refresh reason', async () => {
		const h = createHarness(store);
		await Promise.all(h.initialRefreshes);
		for (const reason of ['initial', 'automatic', 'manual'] as const) {
			await h.contribution.refresh(CancellationToken.Cancelled, reason);
		}
		assert.strictEqual(h.calls.discovered, 1);
	});

	for (const enabled of [false, true]) {
		test(`discovers editor sessions with the session feed ${enabled ? 'enabled' : 'disabled'}`, async () => {
			const h = createHarness(store, { sessionFeedEnabled: enabled });
			await h.refresh();
			assert.deepStrictEqual({ negotiations: h.calls.feedNegotiations, items: h.items().map(item => item.label), connected: h.calls.connected }, {
				negotiations: enabled ? 1 : 0, items: [discovered.name], connected: [],
			});
		});
	}

	test('keeps cached task rows lightweight and opens a legacy conversation on demand', async () => {
		const h = createHarness(store);
		h.contribution.materializeTasks = false;
		await h.refresh();
		const before = { policies: [...h.policies], items: h.items().map(item => item.resource.toString()) };
		await h.contribution.activate();
		const legacyResource = URI.from({ scheme: sessionType, path: `/${discovered.sessionId}` });
		const content = store.add(await h.contentProviders.get(sessionType)!.provideChatSessionContent(legacyResource, CancellationToken.None));
		assert.deepStrictEqual({
			before,
			after: h.items().map(item => item.resource.toString()),
			prompts: content.history.filter(item => item.type === 'request').map(item => item.prompt),
			created: h.calls.created,
			connected: h.calls.connected,
		}, {
			before: { policies: [], items: [resource.toString()] },
			after: [resource.toString()],
			prompts: ['Original request'], created: 0, connected: [],
		});
	});

	test('switches discovery transports without removing editor sessions', async () => {
		const h = createHarness(store, { sessionFeedEnabled: false });
		await h.refresh();
		const pollingNegotiations = h.calls.feedNegotiations;
		await h.setEnabled(CloudSandboxSessionFeedEnabledSettingId, true);
		await h.refresh();
		const feedNegotiations = h.calls.feedNegotiations;
		await h.setEnabled(CloudSandboxSessionFeedEnabledSettingId, false);
		await h.refresh();
		assert.deepStrictEqual({
			negotiations: [pollingNegotiations, feedNegotiations, h.calls.feedNegotiations],
			items: h.items().map(item => item.label), removed: h.calls.removed,
		}, { negotiations: [0, 1, 1], items: [discovered.name], removed: [] });
	});

	for (const teardown of ['task removal', 'feature disable', 'AI disable', 'account change'] as const) {
		test(`${teardown} clears recorded history at the owning lifetime`, async () => {
			const h = createHarness(store);
			await h.refresh();
			h.calls.clearedHistory.length = 0;
			if (teardown === 'task removal') {
				h.state.result = { kind: 'incremental', sessions: [], removedTaskIds: [discovered.taskId] };
				await h.refresh();
			} else if (teardown === 'feature disable') {
				await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
			} else if (teardown === 'AI disable') {
				h.state.hidden = true;
				h.sentimentChanged.fire();
			} else {
				h.state.accountKey = undefined;
				h.accountChanged.fire(undefined);
			}
			assert.deepStrictEqual(h.calls.clearedHistory, teardown === 'task removal' ? [discovered.taskId] : [undefined, discovered.taskId]);
		});
	}

	for (const status of [RemoteAgentHostConnectionStatus.connecting, RemoteAgentHostConnectionStatus.reconnecting]) {
		test(`opens recorded history through the activation registry while the remote host is ${status.kind}`, async () => {
			const contributionStore = store.add(new DisposableStore());
			const connectionWait = new DeferredPromise<void>();
			const connectionChanges = store.add(new Emitter<void>());
			let pendingConnection = true;
			let opening = false;
			const remoteAgentHostService = new class extends mock<IRemoteAgentHostService>() {
				override readonly onDidChangeConnections = connectionChanges.event;
				override readonly configuredEntries = [];
				override get connections() {
					return pendingConnection ? [upcastPartial<IRemoteAgentHostConnectionInfo>({ address, name: discovered.name, status })] : [];
				}
				override getConnection() {
					if (opening) {
						void connectionWait.complete();
					}
					return undefined;
				}
			}();
			const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
			ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
			const instantiationService = store.add(workbenchInstantiationService({ contextKeyService: () => contextKeyService }, store));
			instantiationService.stub(IRemoteAgentHostService, remoteAgentHostService);
			const chatSessionsService = store.add(instantiationService.createInstance(ChatSessionsService));
			const h = createHarness(contributionStore, { chatSessionsService, remoteAgentHostService });
			await h.refresh();

			opening = true;
			const activation = chatSessionsService.canResolveChatSession(sessionType);
			try {
				const first = await Promise.race([
					activation.then(activated => activated ? 'history' : 'unavailable'),
					connectionWait.p.then(() => 'connection'),
				]);
				const session = first === 'history' ? store.add(await chatSessionsService.getOrCreateChatSession(resource, CancellationToken.None)) : undefined;
				assert.deepStrictEqual({
					first, readOnly: session?.isReadOnly?.get(),
					prompts: session?.history.filter(item => item.type === 'request').map(item => item.prompt),
					historyRequests: h.calls.history, connections: h.calls.connected,
				}, {
					first: 'history', readOnly: true, prompts: ['Original request'],
					historyRequests: [discovered.taskId], connections: [],
				});
			} finally {
				pendingConnection = false;
				connectionChanges.fire();
				await activation;
			}
		});
	}

	test('archives and unarchives a discovered task without connecting', async () => {
		const h = createHarness(store);
		await h.refresh();
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		controller.setChatSessionItemArchived!(resource, true);
		await timeout(0);
		const archived = h.items()[0].archived;
		controller.setChatSessionItemArchived!(resource, false);
		await timeout(0);
		assert.deepStrictEqual({
			archived, unarchived: h.items()[0].archived,
			tasks: h.calls.archivedTasks, connected: h.calls.connected,
		}, {
			archived: true, unarchived: false,
			tasks: [{ taskId: discovered.taskId, archived: true }, { taskId: discovered.taskId, archived: false }],
			connected: [],
		});
	});

	test('archives and restores a connected sandbox side chat through its advertised host URI', async () => {
		const h = createHarness(store, {
			workspaceFolders: [],
			initializeResult: { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] },
		});
		const main = URI.parse('host-chat:/opaque/main');
		const side = URI.parse('host-chat:/opaque/side');
		const sibling = URI.parse('host-chat:/opaque/sibling');
		const chats: NonNullable<IAgentSessionMetadata['chats']> = [
			{ chat: main, kind: 'default', summary: 'Main', status: SessionStatus.Idle },
			{ chat: side, kind: 'peer', summary: 'Side', status: SessionStatus.Idle, origin: { kind: ChatOriginKind.SideChat, chat: main.toString(), turnId: 'turn' } },
			{ chat: sibling, kind: 'peer', summary: 'Sibling', status: SessionStatus.Idle },
		];
		h.state.hostSessions[0] = { ...h.state.hostSessions[0], status: SessionStatus.Idle, chats };
		h.state.online = true;
		await h.refresh();
		await h.contribution.activate();
		await h.whenConnected;
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		await controller.refresh(CancellationToken.None);
		const sideItem = h.items()[0].children![0];
		const update = (archived: boolean) => h.notifications.fire({
			type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: backendSession.toString(),
			changes: {
				chats: chats.map(chat => ({
					resource: chat.chat.toString(), title: chat.summary!, origin: chat.origin,
					status: isEqual(chat.chat, side) && archived ? SessionStatus.Idle | SessionStatus.IsArchived : SessionStatus.Idle,
				})),
			},
		});
		const flags = () => h.items().map(item => ({ archived: item.archived, children: item.children?.map(child => [child.label, child.archived]) }));

		controller.setChatSessionItemArchived!(sideItem.resource, true);
		await timeout(0);
		update(true);
		const archived = flags();
		controller.setChatSessionItemArchived!(sideItem.resource, false);
		await timeout(0);
		update(false);

		assert.deepStrictEqual({
			canArchive: sideItem.canArchive,
			dispatched: h.calls.dispatched,
			archivedTasks: h.calls.archivedTasks,
			notifications: h.errorNotifications,
			archived,
			restored: flags(),
		}, {
			canArchive: true,
			dispatched: [
				[side.toString(), { type: ActionType.ChatIsArchivedChanged, isArchived: true }],
				[side.toString(), { type: ActionType.ChatIsArchivedChanged, isArchived: false }],
			],
			archivedTasks: [],
			notifications: [],
			archived: [{ archived: false, children: [['Side', true], ['Sibling', false]] }],
			restored: [{ archived: false, children: [['Side', false], ['Sibling', false]] }],
		});
	});

	test('reconciles remote task archive state while connected and after disconnection', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		await h.contribution.activate();
		await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None);
		h.state.result = { kind: 'complete', sessions: [{ ...discovered, isArchived: true }] };
		await h.refresh();
		const connectedArchived = h.items()[0].archived;
		h.state.connected = false;
		h.connectionsChanged.fire();
		const disconnectedArchived = h.items()[0].archived;
		h.state.result = { kind: 'complete', sessions: [{ ...discovered, isArchived: false }] };
		await h.refresh();
		assert.deepStrictEqual({
			connectedArchived, disconnectedArchived, unarchived: h.items()[0].archived,
		}, { connectedArchived: true, disconnectedArchived: true, unarchived: false });
	});

	test('notifies the user when Mission Control rejects archiving and preserves the current flag', async () => {
		const h = createHarness(store, { setTaskArchived: async () => { throw new Error('archive rejected'); } });
		await h.refresh();
		h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.setChatSessionItemArchived!(resource, true);
		await timeout(0);
		assert.deepStrictEqual({
			archived: h.items()[0].archived, notifications: h.errorNotifications,
		}, {
			archived: false, notifications: ['Unable to change the sandbox session\'s archive state: archive rejected'],
		});
	});

	test('drops old queued archive operations after disable and re-enable without notifying cancellation', async () => {
		const pending = new DeferredPromise<void>();
		const entered = new DeferredPromise<void>();
		const h = createHarness(store, {
			setTaskArchived: async () => {
				await entered.complete();
				await pending.p;
			},
		});
		await h.refresh();
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		controller.setChatSessionItemArchived!(resource, true);
		await entered.p;
		controller.setChatSessionItemArchived!(resource, false);
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, true);
		await h.refresh();
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({
			mutations: h.calls.archivedTasks, notifications: h.errorNotifications,
			replaced: h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME) !== controller, archived: h.items()[0].archived,
		}, {
			mutations: [{ taskId: discovered.taskId, archived: true }], notifications: [],
			replaced: true, archived: false,
		});
	});

	test('trusts only discovered sandbox authorities and releases trust on teardown', async () => {
		const h = createHarness(store);
		await h.refresh();
		const folder = toAgentHostUri(URI.file('/workspaces/repo'), authority);
		const otherEnvironment = folder.with({ authority: `${authority}-other` });
		const before = await Promise.all([folder, otherEnvironment, URI.file(folder.path)].map(uri => h.workspaceTrust.getUriTrustInfo(uri)));
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
		const after = await h.workspaceTrust.getUriTrustInfo(folder);
		assert.deepStrictEqual({
			before: before.map(info => info.trusted),
			after: after.trusted,
			connected: h.calls.connected,
		}, { before: [true, false, false], after: false, connected: [] });
	});

	for (const rejectDeletion of [false, true]) {
		test(`deletes additional connected sessions through AHP: rejected=${rejectDeletion}`, async () => {
			const h = createHarness(store, { workspaceFolders: [] });
			const additionalBackend = AgentSession.uri('ahp-session', 'additional-session');
			const additionalResource = resource.with({ scheme: sessionType, path: '/additional-session' });
			h.state.hostSessions.push({
				...h.state.hostSessions[0],
				session: additionalBackend,
				summary: 'Additional session',
			});
			h.state.online = true;
			await h.refresh();
			await h.contribution.activate();
			await h.controllers.get(sessionType)!.refresh(CancellationToken.None);
			if (rejectDeletion) {
				h.state.disposeSessionError = new Error('AHP deletion rejected');
				await assert.rejects(h.chatSessionsService.deleteChatSessionItem(additionalResource, CancellationToken.None), /AHP deletion rejected/);
			} else {
				await h.chatSessionsService.deleteChatSessionItem(additionalResource, CancellationToken.None);
			}
			assert.deepStrictEqual({
				deletedTasks: h.calls.deletedTasks,
				disposedSessions: h.calls.disposedSessions,
				items: h.items().map(item => item.resource.toString()).sort(),
				controllerRegistered: h.controllers.has(sessionType),
			}, {
				deletedTasks: [],
				disposedSessions: [additionalBackend.toString()],
				items: (rejectDeletion ? [resource.toString(), additionalResource.toString()] : [resource.toString()]).sort(),
				controllerRegistered: true,
			});
		});
	}

	test('enables the context-menu command and deletes an offline discovered sandbox through Mission Control', async () => {
		const h = createHarness(store);
		await h.refresh();
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		const removed: string[] = [];
		store.add(controller.onDidChangeChatSessionItems(delta => removed.push(...delta.removed?.map(resource => resource.toString()) ?? [])));
		assert.ok(controller.deleteChatSessionItem);
		const contextKeyService = store.add(new ContextKeyService(h.instantiationService.get(IConfigurationService)));
		ChatContextKeys.agentSessionType.bindTo(contextKeyService).set(sessionType);
		const context = contextKeyService.getContext(null);
		const action = new DeleteAgentSessionAction();
		const menu = (Array.isArray(action.desc.menu) ? action.desc.menu : [action.desc.menu])
			.find(menu => menu?.id === MenuId.AgentSessionsContext);
		let widgetCleared = false;
		h.instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async confirm() { return { confirmed: true }; }
		}());
		h.instantiationService.stub(ICommandService, new class extends mock<ICommandService>() { }());
		h.instantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() {
			override getWidgetBySessionResource() {
				return upcastPartial<ReturnType<IChatWidgetService['getWidgetBySessionResource']>>({
					clear: async () => { widgetCleared = true; },
				});
			}
		}());
		await h.instantiationService.invokeFunction(accessor => action.runWithSessions([upcastPartial<IAgentSession>({
			resource, providerType: sessionType, label: discovered.name,
		})], accessor));
		await h.refresh();
		assert.deepStrictEqual({
			menuVisible: menu?.when?.evaluate(context),
			commandEnabled: action.desc.precondition?.evaluate(context) ?? true,
			widgetCleared,
			deletedTasks: h.calls.deletedTasks,
			connected: h.calls.connected,
			items: h.items(),
			controllerRegistered: h.controllers.has(sessionType),
			removed,
		}, {
			menuVisible: true, commandEnabled: true, widgetCleared: true,
			deletedTasks: [discovered.taskId], connected: [], items: [],
			controllerRegistered: false, removed: [resource.toString()],
		});
	});

	test('keeps the editor session when Mission Control rejects deletion', async () => {
		const h = createHarness(store, { deleteTask: async () => { throw new Error('delete rejected'); } });
		await h.refresh();
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		await assert.rejects(controller.deleteChatSessionItem!(resource, CancellationToken.None), /delete rejected/);
		assert.deepStrictEqual({
			items: h.items().map(item => item.resource.toString()),
			controllerRegistered: h.controllers.has(sessionType),
			deletedTasks: h.calls.deletedTasks,
		}, { items: [resource.toString()], controllerRegistered: true, deletedTasks: [discovered.taskId] });
	});

	test('does not issue a deletion when cancelled', async () => {
		const h = createHarness(store);
		await h.refresh();
		await assert.rejects(h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.deleteChatSessionItem!(resource, CancellationToken.Cancelled), isCancellationError);
		assert.deepStrictEqual(h.calls.deletedTasks, []);
	});

	test('already-visible Chat starts exactly one initial scan across controller registrations', async () => {
		const h = createHarness(store);
		await Promise.all(h.initialRefreshes);
		await timeout(0);
		assert.deepStrictEqual({ network: h.networkCalls, items: h.items().map(item => item.label) }, { network: ['feed', 'list'], items: [discovered.name] });
	});

	for (const { name, embedderIdentifier, isSessionsWindow, expected } of [
		{ name: 'the regular workbench', embedderIdentifier: undefined, isSessionsWindow: false, expected: true },
		{ name: 'vscode.dev', embedderIdentifier: 'vscode.dev', isSessionsWindow: false, expected: true },
		{ name: 'the server distro', embedderIdentifier: 'server-distro', isSessionsWindow: false, expected: !isWeb },
		{ name: 'the Agents Window', embedderIdentifier: undefined, isSessionsWindow: true, expected: false },
	]) {
		test(`only installs the editor sandbox adapter when supported in ${name}`, () => {
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow });
			instantiationService.stub(IProductService, { embedderIdentifier });
			instantiationService.stubInstance(EditorCloudSandboxSessionContribution, Disposable.None);
			const createInstance = sinon.spy(instantiationService, 'createInstance');
			store.add(toDisposable(() => createInstance.restore()));

			store.add(instantiationService.createInstance(EditorCloudSandboxContribution));

			assert.strictEqual(createInstance.calledWith(EditorCloudSandboxSessionContribution), expected);
		});
	}

	test('offers one creation target in the picker and keeps discovered environments hidden', async () => {
		const h = createHarness(store);
		await h.refresh();
		assert.deepStrictEqual({
			providers: [...h.contributions].map(([type, contribution]) => ({
				type,
				hiddenFromPicker: contribution.hideFromSessionTypePicker,
				canDelegate: contribution.canDelegate,
				inputPlaceholder: contribution.inputPlaceholder,
				// The chat widget locks a draft to the participant named after its type.
				participant: h.agents.get(type)?.fullName,
			})),
			// A single tracked repository is implied, so the draft asks no repository question.
			repositoryOptions: h.repositoryOptions(),
			created: h.calls.created,
		}, {
			providers: [
				{ type: CLOUD_SANDBOX_TASK_SCHEME, hiddenFromPicker: true, canDelegate: false, inputPlaceholder: 'Chat with Copilot Cloud', participant: 'Cloud' },
				{ type: CLOUD_SANDBOX_SESSION_TYPE, hiddenFromPicker: false, canDelegate: false, inputPlaceholder: 'Chat with Copilot Cloud', participant: 'Cloud' },
				{ type: sessionType, hiddenFromPicker: true, canDelegate: false, inputPlaceholder: 'Chat with Copilot Cloud', participant: undefined },
			],
			repositoryOptions: [],
			created: 0,
		});
	});

	for (const enabled of [false, true, undefined]) {
		test(`cloud creation eligibility ${enabled} does not gate existing sessions`, async () => {
			const h = createHarness(store, { cloudSessionsEnabled: enabled });
			await h.refresh();
			await h.contribution.connect({ environmentId: discovered.environmentId, sessionId: discovered.sessionId, name: discovered.name });
			const session = store.add(await h.contentProviders.get(sessionType)!.provideChatSessionContent(resource, CancellationToken.None));

			assert.deepStrictEqual({
				creationHidden: h.contributions.get(CLOUD_SANDBOX_SESSION_TYPE)?.hideFromSessionTypePicker,
				aiGate: h.contributions.get(CLOUD_SANDBOX_SESSION_TYPE)?.when,
				items: h.items().map(item => item.resource.toString()),
				history: session.history.length,
				connected: h.calls.connected.length,
				removed: h.calls.removed,
				created: h.calls.created,
			}, {
				creationHidden: enabled === false, aiGate: ChatContextKeys.enabled.key,
				items: [resource.toString()], history: 2, connected: 1, removed: [], created: 0,
			});
		});
	}

	test('account changes refresh only creation availability without tearing down connected sessions', async () => {
		const h = createHarness(store);
		await h.refresh();
		await h.contribution.connect({ environmentId: discovered.environmentId, sessionId: discovered.sessionId, name: discovered.name });
		const provider = h.contentProviders.get(sessionType);
		const availability: (boolean | undefined)[] = [];
		for (const enabled of [false, true, false, undefined]) {
			h.setCloudSessionsEnabled(enabled);
			availability.push(h.contributions.get(CLOUD_SANDBOX_SESSION_TYPE)?.hideFromSessionTypePicker);
		}
		assert.deepStrictEqual({
			availability, sameProvider: h.contentProviders.get(sessionType) === provider,
			connected: h.state.connected, removed: h.calls.removed,
		}, { availability: [true, false, true, false], sameProvider: true, connected: true, removed: [] });
	});

	test('eligibility refresh never withdraws the open draft type from the real session service', async () => {
		const contributionStore = store.add(new DisposableStore());
		const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		const instantiationService = store.add(workbenchInstantiationService({ contextKeyService: () => contextKeyService }, store));
		const chatSessionsService = store.add(instantiationService.createInstance(ChatSessionsService));
		const h = createHarness(contributionStore, { chatVisible: false, chatSessionsService });
		const draftResource = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
		const draft = store.add(await chatSessionsService.getOrCreateChatSession(draftResource, CancellationToken.None));
		const availability: (boolean | undefined)[] = [];
		store.add(chatSessionsService.onDidChangeAvailability(() => {
			availability.push(chatSessionsService.getChatSessionContribution(CLOUD_SANDBOX_SESSION_TYPE)?.hideFromSessionTypePicker);
		}));

		h.setCloudSessionsEnabled(false);
		h.setCloudSessionsEnabled(true);

		assert.deepStrictEqual({
			availability,
			sameDraft: await chatSessionsService.getOrCreateChatSession(draftResource, CancellationToken.None) === draft,
		}, { availability: [true, false], sameDraft: true });
	});

	test('delayed account initialization refreshes creation availability and rejects a pending draft', async () => {
		const initialization = new DeferredPromise<IDefaultAccount | null>();
		let account: IDefaultAccount | null = null;
		const h = createHarness(store, {
			defaultAccountService: new class extends mock<IDefaultAccountService>() {
				override readonly onDidChangeDefaultAccount = Event.None;
				override get currentDefaultAccount() { return account; }
				override getDefaultAccount() { return initialization.p; }
			}(),
		});
		const before = h.contributions.get(CLOUD_SANDBOX_SESSION_TYPE)?.hideFromSessionTypePicker;
		const draft = h.startDraft('Keep this prompt');
		const rejected = assert.rejects(draft, /Cloud session creation is not available for your account/);
		account = upcastPartial<IDefaultAccount>({ entitlementsData: upcastPartial<IEntitlementsData>({ cloud_sessions_enabled: false }) });
		await initialization.complete(account);
		await rejected;
		assert.deepStrictEqual({
			before, after: h.contributions.get(CLOUD_SANDBOX_SESSION_TYPE)?.hideFromSessionTypePicker,
			created: h.calls.created, commits: h.contribution.commits,
		}, { before: false, after: true, created: 0, commits: [] });
	});

	for (const notify of [true, false]) {
		test(`revoked eligibility rejects stale drafts and actions without losing prompt or attachments (notify=${notify})`, async () => {
			const h = createHarness(store, { workspaceFolders: [], repositories: [] });
			await h.workspaceTrust.setWorkspaceTrust(true);
			const draftResource = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
			const provider = h.contentProviders.get(CLOUD_SANDBOX_SESSION_TYPE)!;
			const draft = store.add(await provider.provideChatSessionContent(draftResource, CancellationToken.None));
			const attachment: IChatRequestVariableEntry = { kind: 'file', id: 'file', name: 'file.ts', value: URI.file('/local/file.ts') };
			h.setCloudSessionsEnabled(false, notify);
			await assert.rejects(provider.provideChatSessionContent(draftResource, CancellationToken.None), /Cloud session creation is not available/);
			await assert.rejects(h.contribution.getNewChatSessionInputState(), /Cloud session creation is not available/);
			await assert.rejects(h.startDraft('Keep this prompt', { attachedContext: [attachment] }), /Cloud session creation is not available/);
			await h.executeCommand(CLOUD_SANDBOX_SELECT_REPOSITORY_COMMAND_ID, draftResource);
			h.addDraftWidget().setInput('Keep this prompt');
			await timeout(0);
			const request = h.instantiationService.get(IChatService).getSession(draftResource)?.getRequests()[0];

			assert.deepStrictEqual({
				prompt: request?.message.text, attachments: request?.attachedContext,
				blocked: draft.isInputBlocked?.get(), created: h.calls.created,
				allocations: h.allocations, commits: h.contribution.commits, aliases: h.aliases, sends: h.sends,
				errors: h.errorNotifications.map(error => error instanceof Error ? error.message : error),
			}, {
				prompt: 'Keep this prompt', attachments: [attachment], blocked: false, created: 0,
				allocations: [], commits: [], aliases: [], sends: [],
				errors: ['Cloud session creation is not available for your account.'],
			});
		});
	}

	test('revocation while Send awaits preparation releases the reservation without creation or draft replacement', async () => {
		const allocation = new DeferredPromise<ICloudSandboxReservedSession>();
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			reserveSession: () => allocation.p,
		});
		await h.workspaceTrust.setWorkspaceTrust(true);
		h.addDraftWidget().setInput('Keep this prompt');
		await h.whenAllocationStarted;
		const sending = assert.rejects(h.startDraft('Keep this prompt'), {
			name: 'CloudSandboxStartupError',
			message: 'Couldn\'t start the cloud session. Cloud sessions are not enabled for this account or organization.',
		});
		await timeout(0);
		h.setCloudSessionsEnabled(false);
		await sending;
		await allocation.complete(reservedSession());
		await h.whenTaskDeleted;

		assert.deepStrictEqual({
			created: h.calls.created, sent: h.sends, commits: h.contribution.commits, aliases: h.aliases,
			deleted: h.calls.deletedTasks,
		}, { created: 0, sent: [], commits: [], aliases: [], deleted: ['new-task'] });
	});

	test('discovered Cloud sessions advertise image attachments without local file attachments', async () => {
		const h = createHarness(store);
		await h.refresh();
		const capabilities = h.contributions.get(sessionType)?.capabilities;
		assert.deepStrictEqual({
			files: capabilities?.supportsFileAttachments,
			images: capabilities?.supportsImageAttachments,
		}, { files: undefined, images: true });
	});

	test('a fork tracks its origin only, so the picker never asks which remote to clone', async () => {
		const h = createHarness(store, {
			repositories: [repository([
				{ name: 'upstream', fetchUrl: 'https://github.com/example/project.git' },
				{ name: 'origin', fetchUrl: 'https://github.com/fork/project.git' },
				{ name: 'other', fetchUrl: 'https://github.com/other/project.git' },
			])],
			createSession: async () => { throw new Error('stop here'); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		await h.refresh();
		await assert.rejects(h.startDraft('Fix the build'), /Couldn't confirm whether the cloud session was created/);
		assert.deepStrictEqual({
			repositoryOptions: h.repositoryOptions(),
			createRequests: h.calls.createRequests.map(request => request.repoNwo),
		}, { repositoryOptions: [], createRequests: ['fork/project'] });
	});

	test('a multi-root workspace offers one repository per root in workspace order', async () => {
		const secondFolder = URI.file('/local/second');
		const h = createHarness(store, {
			workspaceFolders: [workspaceFolder, secondFolder],
			repositories: [
				repository(['https://github.com/other/project.git'], secondFolder),
				repository(['https://github.com/fork/project.git', 'git@github.com:example/project.git']),
			],
		});
		await h.refresh();
		assert.deepStrictEqual(h.repositoryOptions(), [{
			id: CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP,
			items: ['fork/project*', 'other/project'],
			selected: undefined,
			commands: undefined,
		}]);
	});

	for (const [scenario, options] of [
		['an empty window', { workspaceFolders: [], repositories: [] }],
		['a folder without a GitHub remote', { repositories: [repository(['https://dev.azure.com/org/project/_git/repo'])] }],
	] as const) {
		test(`${scenario} offers only the repository picker and starts an empty sandbox when nothing is picked`, async () => {
			const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
			const h = createHarness(store, {
				...options,
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			h.state.result = { kind: 'complete', sessions: [] };
			await h.refresh();
			await h.startDraft('Fix the build', { options: new Map([[CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP, h.repositoryOptions()[0].selected!]]) });
			assert.deepStrictEqual({
				repositoryOptions: h.repositoryOptions(),
				createRequests: h.calls.createRequests.map(request => request.repoNwo),
			}, {
				repositoryOptions: [{ id: CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP, items: [], selected: 'select-repository', commands: [CLOUD_SANDBOX_SELECT_REPOSITORY_COMMAND_ID] }],
				createRequests: [undefined],
			});
		});
	}

	test('picking a repository records it on the draft and creation honors it', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			pickRepository: async () => 'Searched/Repo',
		});
		h.state.result = { kind: 'complete', sessions: [] };
		await h.refresh();
		const draft = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
		await h.executeCommand(CLOUD_SANDBOX_SELECT_REPOSITORY_COMMAND_ID, draft);
		const selected = h.sessionOptions.get(draft.toString())?.get(CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP);
		await h.startDraft('Fix the build', { resource: draft });
		assert.deepStrictEqual({
			selected: typeof selected === 'object' ? { id: selected.id, name: selected.name } : selected,
			createRequests: h.calls.createRequests.map(request => request.repoNwo),
		}, {
			selected: { id: 'Searched/Repo', name: 'Searched/Repo' },
			createRequests: ['Searched/Repo'],
		});
	});

	test('a cancelled or failed repository pick leaves the draft untouched', async () => {
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			pickRepository: async () => { throw new Error('search unavailable'); },
		});
		await h.refresh();
		const draft = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
		await h.executeCommand(CLOUD_SANDBOX_SELECT_REPOSITORY_COMMAND_ID, draft);
		assert.deepStrictEqual({
			options: h.sessionOptions.size,
			errors: h.errorNotifications.map(message => message instanceof Error ? message.message : message),
		}, { options: 0, errors: ['search unavailable'] });
	});

	test('a draft offers mode and approvals from the shared cloud vocabulary and models from the cloud catalog', async () => {
		const h = createHarness(store);
		await h.refresh();
		const draft = store.add(await h.contentProviders.get(CLOUD_SANDBOX_SESSION_TYPE)!.provideChatSessionContent(URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' }), CancellationToken.None));
		assert.deepStrictEqual({
			options: h.draftOptions().map(group => ({ id: group.id, items: group.items })),
			modelsVendor: h.languageModelVendors,
			catalogLoads: h.catalogLoads.length,
			requiresCustomModels: h.contributions.get(CLOUD_SANDBOX_SESSION_TYPE)?.requiresCustomModels,
			draftHistory: draft.history,
		}, {
			options: [
				{ id: 'mode', items: ['interactive*', 'plan', 'autopilot'] },
				{ id: 'approvalMode', items: ['manual', 'assisted*', 'allow-all'] },
			],
			modelsVendor: [CLOUD_SANDBOX_SESSION_TYPE],
			catalogLoads: 1,
			requiresCustomModels: true,
			draftHistory: [],
		});
	});

	test('disabling the feature withdraws the draft models vendor', async () => {
		const h = createHarness(store);
		await h.refresh();
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
		assert.deepStrictEqual(h.languageModelVendors, []);
	});

	for (const supportsImageGeneration of [false, true]) {
		test(`draft picks are confirmed and handed to the environment (image generation supported: ${supportsImageGeneration})`, async () => {
			const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
			const h = createHarness(store, {
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			h.state.result = { kind: 'complete', sessions: [] };
			h.state.supportsImageGeneration = supportsImageGeneration;
			await h.refresh();
			await h.startDraft('Fix the build', {
				options: new Map<string, string | IChatSessionProviderOptionItem>([['mode', 'plan'], ['approvalMode', { id: 'allow-all', name: 'Allow all' }], ['unrelated', 'ignored']]),
			});
			const newResource = cloudSandboxTaskResource(created.taskId);
			const customization = h.customizations.get(address);
			const draftConfig = { mode: 'plan', approvalMode: 'allow-all' };
			const initialConfig = { ...draftConfig, ...(supportsImageGeneration ? { imageGeneration: true } : {}) };
			assert.deepStrictEqual({
				resolved: h.calls.resolvedConfigs,
				initialConfig: customization?.resolveInitialSessionConfig?.(newResource),
				aliases: customization?.modelIdentifierAliases,
				useSessionTitleForDefaultChat: customization?.useSessionTitleForDefaultChat,
				// The host titles a session after its id until the agent names it.
				placeholderTitles: ['new-session', 'Fix the build'].map(title => customization?.isSessionTitlePlaceholder?.(title, newResource)),
			}, {
				resolved: [draftConfig, ...(supportsImageGeneration ? [initialConfig] : [])],
				initialConfig,
				aliases: [CLOUD_SANDBOX_SESSION_TYPE],
				useSessionTitleForDefaultChat: true,
				placeholderTitles: [true, false],
			});
			h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)?.notifySessionMaterialized?.(newResource);
			assert.strictEqual(customization?.resolveInitialSessionConfig?.(newResource), undefined);
		});
	}

	for (const accepted of [true, false]) {
		test(`editor validates draft context with the real host before commit and first send (${accepted})`, async () => {
			const model: SessionModelInfo = { id: 'context-model', provider: CLOUD_SANDBOX_AGENT_PROVIDER, name: 'Context Model' };
			const hostModel: SessionModelInfo = { ...model, configSchema: { type: 'object', properties: { contextTier: { type: 'string', title: 'Context', enum: accepted ? ['default', 'long_context'] : ['default'] } } } };
			const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
			const h = createHarness(store, {
				draftModels: [model], hostModels: [hostModel],
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			h.state.result = { kind: 'complete', sessions: [] };
			await h.refresh();
			const sending = h.startDraft('Use long context', { model: `${CLOUD_SANDBOX_SESSION_TYPE}:context-model`, modelConfiguration: { contextTier: 'long_context' } });
			if (accepted) {
				await sending;
			} else {
				await assert.rejects(sending, /cannot apply.*contextTier.*prompt was not sent/);
			}
			assert.deepStrictEqual({
				configurations: h.sends.map(send => send.options?.userSelectedModelConfiguration),
				committed: h.aliases.length > 0,
			}, { configurations: accepted ? [{ contextTier: 'long_context' }] : [], committed: accepted });
		});
	}

	test('a draft pick the host would change fails creation instead of running with another value', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		h.state.hostConfigOverrides = { approvalMode: 'manual' };
		await h.refresh();
		await assert.rejects(h.startDraft('Fix the build', { options: new Map([['approvalMode', 'allow-all']]) }), /could not apply the selected approvalMode/);
		assert.strictEqual(h.customizations.get(address)?.resolveInitialSessionConfig?.(cloudSandboxTaskResource(created.taskId)), undefined);
	});

	test('does not stage an image-generation opt-in the host does not apply', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		h.state.supportsImageGeneration = true;
		h.state.hostConfigOverrides = { imageGeneration: false };
		await h.refresh();
		await assert.rejects(h.startDraft('Generate an image'), /could not apply the selected imageGeneration/);
		assert.strictEqual(h.customizations.get(address)?.resolveInitialSessionConfig?.(cloudSandboxTaskResource(created.taskId)), undefined);
	});

	for (const supportsImageGeneration of [false, true]) {
		test(`drafts send displayed defaults and negotiate native image support (supported: ${supportsImageGeneration})`, async () => {
			const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
			const h = createHarness(store, {
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			h.state.result = { kind: 'complete', sessions: [] };
			h.state.supportsImageGeneration = supportsImageGeneration;
			await h.refresh();
			await h.startDraft('Generate an image');
			const newResource = cloudSandboxTaskResource(created.taskId);
			const defaults = { mode: 'interactive', approvalMode: 'assisted' };
			const initialConfig = { ...defaults, ...(supportsImageGeneration ? { imageGeneration: true } : {}) };
			assert.deepStrictEqual({
				resolved: h.calls.resolvedConfigs,
				initialConfig: h.customizations.get(address)?.resolveInitialSessionConfig?.(newResource),
			}, {
				resolved: supportsImageGeneration ? [defaults, initialConfig] : [defaults],
				initialConfig,
			});
		});
	}

	test('the creation type only serves untitled drafts', async () => {
		const h = createHarness(store);
		await h.refresh();
		const provider = h.contentProviders.get(CLOUD_SANDBOX_SESSION_TYPE);
		assert.ok(provider);
		const draft = store.add(await provider.provideChatSessionContent(URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' }), CancellationToken.None));
		await assert.rejects(provider.provideChatSessionContent(URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/real' }), CancellationToken.None));
		assert.deepStrictEqual(draft.history, []);
	});

	test('editor draft preparation stays out of discovery and progress before Send', async () => {
		const allocation = new DeferredPromise<ICloudSandboxReservedSession>();
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			listSessions: async () => ({ kind: 'complete', sessions: [] }),
			reserveSession: () => allocation.p,
		});
		await h.workspaceTrust.setWorkspaceTrust(true);
		await h.refresh();
		const widget = h.addDraftWidget();
		widget.setInput('hello');
		await timeout(0);
		const pending = { allocations: h.allocations.length, tasks: h.calls.created, connections: h.calls.connected.length, items: h.items(), progress: [...h.progressMessages] };
		await allocation.complete(reservedSession());
		await timeout(0);
		await h.refresh();
		const ready = { tasks: h.calls.created, connections: h.calls.connected.length, items: h.items(), progress: [...h.progressMessages] };
		await h.preparation.clear();

		assert.deepStrictEqual({ pending, ready }, {
			pending: { allocations: 1, tasks: 0, connections: 0, items: [], progress: [] },
			ready: { tasks: 0, connections: 0, items: [], progress: [] },
		});
	});

	test('editor Send waits for the pending reservation and submits only the final prompt once', async () => {
		const allocation = new DeferredPromise<ICloudSandboxReservedSession>();
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId, claimed: true };
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			listSessions: async () => ({ kind: 'complete', sessions: [] }),
			reserveSession: () => allocation.p,
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		await h.workspaceTrust.setWorkspaceTrust(true);
		await h.refresh();
		h.state.online = true;
		const widget = h.addDraftWidget();
		widget.setInput('unfinished draft');
		await h.whenAllocationStarted;
		const sending = h.startDraft('final prompt');
		await timeout(0);
		const tasksBeforeReady = h.calls.created;
		await allocation.complete(reservedSession());
		await sending;

		assert.deepStrictEqual({
			tasksBeforeReady, allocations: h.allocations.length,
			requests: h.calls.createRequests, sent: h.sends.map(send => send.message), deleted: h.calls.deletedTasks,
			taskCreationPaths: h.calls.connected.map(options => options.taskCreationPath),
		}, {
			tasksBeforeReady: 0, allocations: 1,
			requests: [{ repoNwo: undefined, prompt: 'final prompt', reservedTaskId: created.taskId, expectedAccountKey: h.state.accountKey }],
			sent: ['final prompt'], deleted: [],
			taskCreationPaths: ['reservationClaimed'],
		});
	});

	for (const pendingAtSend of [false, true]) {
		test(`editor Send creates normally after unsupported preparation (pending=${pendingAtSend})`, async () => {
			const reservation = new DeferredPromise<ICloudSandboxReservedSession>();
			const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
			const h = createHarness(store, {
				workspaceFolders: [], repositories: [],
				listSessions: async () => ({ kind: 'complete', sessions: [] }),
				reserveSession: () => reservation.p,
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			await h.workspaceTrust.setWorkspaceTrust(true);
			await h.refresh();
			h.addDraftWidget().setInput('draft prompt');
			await h.whenAllocationStarted;
			if (!pendingAtSend) {
				await reservation.error(new CloudSandboxRequestError(422, 'reservation unavailable'));
				await timeout(0);
			}
			const beforeSend = h.calls.created;
			const sending = h.startDraft('final prompt');
			if (pendingAtSend) {
				await timeout(0);
				await reservation.error(new CloudSandboxRequestError(422, 'reservation unavailable'));
			}
			await sending;

			assert.deepStrictEqual({
				beforeSend, allocations: h.allocations.length, requests: h.calls.createRequests,
				sent: h.sends.map(send => send.message), deleted: h.calls.deletedTasks,
				paths: h.calls.connected.map(options => options.taskCreationPath),
			}, {
				beforeSend: 0, allocations: 1,
				requests: [{ repoNwo: undefined, prompt: 'final prompt', expectedAccountKey: h.state.accountKey }],
				sent: ['final prompt'], deleted: [], paths: ['newEnvironment'],
			});
		});
	}

	for (const abandoned of ['closed', 'harness changed', 'repository selected']) {
		test(`editor cleans a late reservation when the draft is ${abandoned}`, async () => {
			const allocation = new DeferredPromise<ICloudSandboxReservedSession>();
			const h = createHarness(store, {
				workspaceFolders: [], repositories: [],
				listSessions: async () => ({ kind: 'complete', sessions: [] }),
				reserveSession: () => allocation.p,
			});
			await h.workspaceTrust.setWorkspaceTrust(true);
			await h.refresh();
			const widget = h.addDraftWidget();
			widget.setInput('hello');
			await h.whenAllocationStarted;
			switch (abandoned) {
				case 'closed': widget.close(); break;
				case 'harness changed': widget.selectSession(URI.parse('vscode-chat-session:/other')); break;
				default:
					h.chatSessionsService.setSessionOption(URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' }), CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP, 'owner/repo');
			}
			await allocation.complete(reservedSession());
			await h.whenTaskDeleted;

			assert.deepStrictEqual({ allocations: h.allocations.length, deleted: h.calls.deletedTasks, tasks: h.calls.created, items: h.items() }, {
				allocations: 1, deleted: ['new-task'], tasks: 0, items: [],
			});
		});
	}

	test('editor does not prewarm a repository-backed draft with empty input', async () => {
		const h = createHarness(store, { listSessions: async () => ({ kind: 'complete', sessions: [] }) });
		await h.workspaceTrust.setWorkspaceTrust(true);
		await h.refresh();
		const widget = h.addDraftWidget();
		widget.setInput('   ');
		await timeout(0);

		assert.deepStrictEqual({ allocations: h.allocations, tasks: h.calls.created }, { allocations: [], tasks: 0 });
	});

	for (const selected of [false, true]) {
		test(`editor reserves the ${selected ? 'selected' : 'workspace'} repository while composing and submits that same context`, async () => {
			const created: ICloudSandboxCreatedSession = {
				taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId, claimed: true,
			};
			const h = createHarness(store, {
				listSessions: async () => ({ kind: 'complete', sessions: [] }),
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			await h.workspaceTrust.setWorkspaceTrust(true);
			await h.refresh();
			const widget = h.addDraftWidget();
			const repoNwo = selected ? 'Selected/Repo' : 'example/project';
			if (selected) {
				h.chatSessionsService.setSessionOption(URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' }), CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP, { id: repoNwo, name: repoNwo });
			}
			await timeout(0);
			const beforeTyping = [...h.reservationRequests];
			widget.setInput('unfinished repository prompt');
			await timeout(0);
			const beforeSend = {
				reservations: [...h.reservationRequests], tasks: h.calls.created, connections: h.calls.connected.length,
				items: h.items(), progress: [...h.progressMessages],
			};
			await h.startDraft('final repository prompt');

			assert.deepStrictEqual({
				beforeTyping, beforeSend, requests: h.calls.createRequests,
				sent: h.sends.map(send => send.message), deleted: h.calls.deletedTasks,
			}, {
				beforeTyping: [],
				beforeSend: {
					reservations: [{ repoNwo, expectedAccountKey: h.state.accountKey }], tasks: 0, connections: 0,
					items: [], progress: [],
				},
				requests: [{ repoNwo, prompt: 'final repository prompt', reservedTaskId: 'new-task', expectedAccountKey: h.state.accountKey }],
				sent: ['final repository prompt'], deleted: [],
			});
		});
	}

	test('editor waits for repository resolution before reserving the tracked origin', async () => {
		const resolving = new DeferredPromise<ITestRepository | undefined>();
		const h = createHarness(store, {
			repositories: [],
			listSessions: async () => ({ kind: 'complete', sessions: [] }),
			resolveRepository: () => resolving.p,
		});
		await h.workspaceTrust.setWorkspaceTrust(true);
		await h.refresh();
		h.addDraftWidget().setInput('repository prompt');
		await timeout(0);
		const beforeResolution = [...h.reservationRequests];
		await resolving.complete(repository([
			{ name: 'upstream', fetchUrl: 'https://github.com/upstream/project.git' },
			{ name: 'origin', fetchUrl: 'https://github.com/fork/project.git' },
		]));
		await h.whenAllocationStarted;

		assert.deepStrictEqual({ beforeResolution, requests: h.reservationRequests }, {
			beforeResolution: [],
			requests: [{ repoNwo: 'fork/project', expectedAccountKey: h.state.accountKey }],
		});
	});

	for (const change of ['selected repository', 'tracked remote', 'workspace removed'] as const) {
		test(`editor releases pending preparation when the ${change} changes with empty hidden input`, async () => {
			const allocation = new DeferredPromise<ICloudSandboxReservedSession>();
			const h = createHarness(store, {
				listSessions: async () => ({ kind: 'complete', sessions: [] }),
				reserveSession: () => allocation.p,
			});
			await h.workspaceTrust.setWorkspaceTrust(true);
			await h.refresh();
			const widget = h.addDraftWidget();
			widget.setInput('draft prompt');
			await h.whenAllocationStarted;
			widget.setInput('');
			widget.setVisible(false);
			switch (change) {
				case 'selected repository':
					h.chatSessionsService.setSessionOption(URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' }), CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP, 'other/project');
					break;
				case 'tracked remote':
					h.updateRepositoryRemotes(h.state.repositories[0], [{ name: 'origin', fetchUrl: 'https://github.com/other/project.git' }]);
					await timeout(0);
					break;
				case 'workspace removed':
					h.setWorkspaceFolders([]);
					break;
			}
			await allocation.complete(reservedSession());
			await h.whenTaskDeleted;
			widget.setVisible(true);
			widget.setInput('updated prompt');
			await timeout(0);

			assert.deepStrictEqual({ reservations: h.reservationRequests, deleted: h.calls.deletedTasks, tasks: h.calls.created }, {
				reservations: [{ repoNwo: 'example/project', expectedAccountKey: h.state.accountKey }],
				deleted: ['new-task'], tasks: 0,
			});
		});
	}

	test('editor keeps preparation when options change without changing repository', async () => {
		const h = createHarness(store, {
			listSessions: async () => ({ kind: 'complete', sessions: [] }),
		});
		await h.workspaceTrust.setWorkspaceTrust(true);
		await h.refresh();
		h.addDraftWidget().setInput('draft prompt');
		await h.whenAllocationStarted;
		const draft = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
		h.chatSessionsService.setSessionOption(draft, 'model', 'another-model');
		h.chatSessionsService.setSessionOption(draft, CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP, 'Example/Project');
		await timeout(0);

		assert.deepStrictEqual({ reservations: h.reservationRequests, deleted: h.calls.deletedTasks }, {
			reservations: [{ repoNwo: 'example/project', expectedAccountKey: h.state.accountKey }], deleted: [],
		});
	});

	test('editor can Send again after cancelled preparation without repeating early allocation', async () => {
		const allocation = new DeferredPromise<ICloudSandboxReservedSession>();
		const source = store.add(new CancellationTokenSource());
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			listSessions: async () => ({ kind: 'complete', sessions: [] }),
			reserveSession: () => allocation.p,
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		await h.workspaceTrust.setWorkspaceTrust(true);
		await h.refresh();
		h.addDraftWidget().setInput('hello');
		await h.whenAllocationStarted;
		const sending = assert.rejects(h.startDraft('hello', { token: source.token }), isCancellationError);
		await timeout(0);
		source.cancel();
		await sending;
		await allocation.complete(reservedSession());
		await h.whenTaskDeleted;
		const beforeRetry = { tasks: h.calls.created, allocations: h.allocations.length, deleted: [...h.calls.deletedTasks] };
		h.state.online = true;
		await h.startDraft('retry prompt');

		assert.deepStrictEqual({ beforeRetry, requests: h.calls.createRequests, sent: h.sends.map(send => send.message), allocations: h.allocations.length }, {
			beforeRetry: { tasks: 0, allocations: 1, deleted: ['new-task'] },
			requests: [{ repoNwo: undefined, prompt: 'retry prompt', expectedAccountKey: h.state.accountKey }],
			sent: ['retry prompt'],
			allocations: 1,
		});
	});

	for (const error of [new CloudSandboxAuthenticationRequiredError(), new CancellationError()]) {
		test(`editor releases unused preparation after ${error.name} before task dispatch`, async () => {
			let failPreflight = true;
			const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
			const h = createHarness(store, {
				workspaceFolders: [], repositories: [],
				listSessions: async () => ({ kind: 'complete', sessions: [] }),
				beforeTaskRequest: () => { if (failPreflight) { throw error; } },
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			await h.workspaceTrust.setWorkspaceTrust(true);
			await h.refresh();
			h.state.online = true;
			h.addDraftWidget().setInput('hello');
			await h.whenAllocationStarted;
			await assert.rejects(h.startDraft('hello'), caught => error instanceof CancellationError
				? isCancellationError(caught)
				: caught instanceof CloudSandboxStartupError && caught.message === 'Couldn\'t start the cloud session. Sign in to GitHub to continue.');
			const afterPreflight = { dispatched: h.taskDispatches, deleted: [...h.calls.deletedTasks] };

			assert.deepStrictEqual(afterPreflight, { dispatched: 0, deleted: ['new-task'] });

			failPreflight = false;
			await h.startDraft('retry prompt');
			assert.deepStrictEqual({
				dispatched: h.taskDispatches, allocations: h.allocations.length,
				request: h.calls.createRequests[1], sent: h.sends.map(send => send.message),
			}, {
				dispatched: 1, allocations: 1, request: { repoNwo: undefined, prompt: 'retry prompt', expectedAccountKey: h.state.accountKey }, sent: ['retry prompt'],
			});
		});
	}

	test('editor preserves a preflight error when returning unused preparation cannot delete it', async () => {
		const error = new CloudSandboxAuthenticationRequiredError();
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			listSessions: async () => ({ kind: 'complete', sessions: [] }),
			beforeTaskRequest: () => { throw error; },
			deleteTask: async () => { throw new Error('cleanup unavailable'); },
		});
		await h.workspaceTrust.setWorkspaceTrust(true);
		await h.refresh();
		h.state.online = true;
		h.addDraftWidget().setInput('hello');
		await h.whenAllocationStarted;
		await assert.rejects(h.startDraft('hello'), {
			name: 'CloudSandboxStartupError',
			message: 'Couldn\'t start the cloud session. Sign in to GitHub to continue.',
		});

		assert.deepStrictEqual({
			dispatched: h.taskDispatches, deletions: h.calls.deletedTasks,
			cleanupWarnings: h.calls.repositoryErrors.filter(message => message.includes('cleanup is incomplete')),
		}, {
			dispatched: 0, deletions: ['new-task'],
			cleanupWarnings: ['[CloudSandboxPreparation] Could not delete unused reservation new-task; cleanup is incomplete.'],
		});
	});

	test('editor retains a claimed environment after an uncertain task-creation failure without replaying', async () => {
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			listSessions: async () => ({ kind: 'complete', sessions: [] }),
			createSession: async () => { throw new Error('task outcome unknown'); },
		});
		await h.workspaceTrust.setWorkspaceTrust(true);
		await h.refresh();
		h.state.online = true;
		h.addDraftWidget().setInput('hello');
		await h.whenAllocationStarted;
		for (const prompt of ['hello', 'retry prompt']) {
			await assert.rejects(h.startDraft(prompt), {
				name: 'CloudSandboxStartupError',
				message: 'Couldn\'t confirm whether the cloud session was created. Check your cloud sessions before starting another.',
			});
		}

		assert.deepStrictEqual({
			tasks: h.calls.created, allocations: h.allocations.length, deleted: h.calls.deletedTasks,
			errorSteps: h.progressCommands.map(button => button.command.arguments?.[1]),
			connected: h.calls.connected, sends: h.sends, commits: h.contribution.commits,
		}, {
			tasks: 1, allocations: 1, deleted: [],
			errorSteps: ['Step: Create cloud session', 'Step: Create cloud session'],
			connected: [], sends: [], commits: [],
		});
	});

	test('sending a draft provisions a sandbox for the selected repository, commits the draft to its environment and re-sends the turn there', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			createSession: async () => created,
			connect: async () => {
				// The live agent registers its content provider once the connection is up.
				h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({}));
			},
		});
		h.state.result = { kind: 'complete', sessions: [] };
		await h.refresh();
		const draft = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
		const attachedImage = upcastPartial<IChatRequestVariableEntry>({ kind: 'image', id: 'attached-image', name: 'logo.png' });
		const expandedImage = upcastPartial<IChatRequestVariableEntry>({ kind: 'image', id: 'directory-image', name: 'screenshot.png' });
		const instructions = upcastPartial<IChatRequestVariableEntry>({ kind: 'promptText', id: 'instructions', name: 'copilot-instructions.md' });
		const result = await h.startDraft('Fix the build', {
			resource: draft,
			options: new Map([[CLOUD_SANDBOX_REPOSITORY_OPTION_GROUP, { id: 'example/project', name: 'example/project' }]]),
			model: `${CLOUD_SANDBOX_SESSION_TYPE}:gpt-5`,
			attachedContext: [attachedImage],
			// Images expanded from a directory attachment reach the agent request but not the attached context.
			variables: [attachedImage, expandedImage, instructions],
		});
		const newResource = cloudSandboxTaskResource(created.taskId);
		assert.deepStrictEqual({
			result,
			createRequests: h.calls.createRequests,
			connected: h.calls.connected.map(options => ({ environmentId: options.environmentId, sessionId: options.sessionId, connectionSource: options.connectionSource, taskCreationPath: options.taskCreationPath })),
			isNew: h.resolvers.get(sessionType)?.isNew(newResource),
			workingDirectory: h.resolvers.get(sessionType)?.resolve(newResource)?.toString(),
			progress: h.progressMessages,
			aliases: h.aliases,
			commits: h.contribution.commits,
			sends: h.sends.map(send => ({ session: send.session, message: send.message, agent: send.options?.agentIdSilent, mode: send.options?.modeInfo?.kind, model: send.options?.userSelectedModelId, attached: send.options?.attachedContext?.map(entry => entry.id), resolved: send.options?.resolvedVariables?.map(entry => entry.id) })),
		}, {
			result: {},
			createRequests: [{ repoNwo: 'example/project', prompt: 'Fix the build', expectedAccountKey: h.state.accountKey }],
			connected: [{ environmentId: discovered.environmentId, sessionId: created.sessionId, connectionSource: 'created', taskCreationPath: 'newEnvironment' }],
			isNew: true,
			workingDirectory: 'https://github.com/example/project',
			progress: [
				'Creating Cloud Session for example/project',
				'Creating Cloud Session for example/project: Setting up cloud container',
				'Creating Cloud Session for example/project: Connecting to cloud container',
			],
			aliases: [{ draft: draft.toString(), session: newResource.toString() }],
			commits: [{ draft: draft.toString(), session: newResource.toString() }],
			// The environment's own participant runs the turn, with the draft's picks.
			sends: [{ session: newResource.toString(), message: 'Fix the build', agent: sessionType, mode: ChatModeKind.Agent, model: `${CLOUD_SANDBOX_SESSION_TYPE}:gpt-5`, attached: ['attached-image'], resolved: ['directory-image'] }],
		});
		h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)?.notifySessionMaterialized?.(newResource);
		assert.strictEqual(h.resolvers.get(sessionType)?.isNew(newResource), false);
	});

	test('a new session is listed under its prompt until the agent names it, never under an id', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		h.state.hostSessions = [];
		await h.refresh();
		// The model reads an image that has no location by only its name, which is not told apart from the message.
		const modelPrompt = 'Pasted Image [a.ts](file:///a.ts) Fix the build\nIt fails on main';
		await h.startDraft('#attachment:Pasted Image #attachment:a.ts Fix the build\nIt fails on main', {
			modelPrompt,
			variables: [
				upcastPartial<IChatRequestVariableEntry>({ kind: 'image', id: 'image', name: 'Pasted Image' }),
				{ kind: 'file', id: 'a', name: 'a.ts', value: URI.file('/a.ts') },
			],
		});
		const newResource = cloudSandboxTaskResource(created.taskId);
		const newSession = AgentSession.uri('ahp-session', created.sessionId);
		const label = () => h.items().find(item => isEqual(item.resource, newResource))?.label;
		const seeded = label();
		// The host titles the session after its id until the agent names it.
		h.state.hostSessions = [{
			session: newSession, summary: created.sessionId, startTime: Date.now(), modifiedTime: Date.now(), status: SessionStatus.InProgress,
			chats: [{ chat: URI.parse('custom-chat:/opaque-main'), kind: 'default', summary: 'main' }],
		}];
		await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None);
		const listed = label();
		h.notifications.fire({ type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: newSession.toString(), changes: { title: created.sessionId } });
		const unchanged = label();
		h.notifications.fire({ type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: newSession.toString(), changes: { title: 'Fix the failing build' } });
		assert.deepStrictEqual({ seeded, listed, unchanged, named: label(), renamedTasks: h.calls.renamedTasks, prompts: h.calls.createRequests.map(({ prompt }) => prompt) }, {
			seeded: 'Fix the build', listed: 'Fix the build', unchanged: 'Fix the build', named: 'Fix the failing build',
			// Mission Control lists the task the same way, so discovery agrees with the seed.
			renamedTasks: [{ taskId: created.taskId, title: 'Fix the build' }],
			prompts: [modelPrompt],
		});
	});

	for (const [outcome, error, fails] of [
		['continues past a transient', new CloudSandboxRequestError(503, 'unavailable'), false],
		// Transport errors reach the caller unwrapped, with no HTTP status to judge them by.
		['continues past a transport', new Error('socket hang up'), false],
		['fails on a permanent', new CloudSandboxRequestError(404, 'gone'), true],
	] as const) {
		test(`naming the task ${outcome} Mission Control failure`, async () => {
			const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
			const h = createHarness(store, {
				createSession: async () => created,
				connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
			});
			h.state.result = { kind: 'complete', sessions: [] };
			h.state.renameTaskError = error;
			await h.refresh();
			const started = h.startDraft('Fix the build');
			if (fails) {
				await assert.rejects(started, error);
			} else {
				await started;
			}
			assert.deepStrictEqual({ renamedTasks: h.calls.renamedTasks.length, sends: h.sends.length }, { renamedTasks: 1, sends: fails ? 0 : 1 });
		});
	}

	test('cancelling the draft turn while provisioning stops creation before the draft is committed', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const cts = store.add(new CancellationTokenSource());
		const h = createHarness(store, {
			createSession: async () => created,
			connect: async () => { cts.cancel(); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		await h.refresh();
		await assert.rejects(h.startDraft('Fix the build', { token: cts.token }), isCancellationError);
		assert.deepStrictEqual({ created: h.calls.created, commits: h.contribution.commits, sends: h.sends, details: h.progressCommands }, { created: 1, commits: [], sends: [], details: [] });
	});

	test('cancelling the draft turn while it is committed does not start the turn in the sandbox', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const cts = store.add(new CancellationTokenSource());
		const h = createHarness(store, {
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		await h.refresh();
		h.contribution.onCommit = () => cts.cancel();
		await assert.rejects(h.startDraft('Fix the build', { token: cts.token }), isCancellationError);
		assert.deepStrictEqual({ commits: h.contribution.commits.length, sends: h.sends }, { commits: 1, sends: [] });
	});

	test('a draft cannot send follow-ups while its sandbox is provisioned', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		let blockedWhileProvisioning: boolean | undefined;
		const h = createHarness(store, {
			createSession: async () => {
				blockedWhileProvisioning = draft.isInputBlocked?.get();
				return created;
			},
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		await h.refresh();
		const draftResource = URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/untitled-draft' });
		const draft = store.add(await h.contentProviders.get(CLOUD_SANDBOX_SESSION_TYPE)!.provideChatSessionContent(draftResource, CancellationToken.None));
		const before = draft.isInputBlocked?.get();
		await h.startDraft('Fix the build', { resource: draftResource });
		assert.deepStrictEqual({ before, blockedWhileProvisioning, after: draft.isInputBlocked?.get() }, { before: false, blockedWhileProvisioning: true, after: false });
	});

	test('a turn the committed session does not accept fails the draft turn and shows on the committed session', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		h.state.sendResult = { kind: 'rejected', reason: 'Request already in progress' };
		await h.refresh();
		await assert.rejects(h.startDraft('Fix the build'), /did not accept the request: Request already in progress/);
		assert.deepStrictEqual({ commits: h.contribution.commits.length, completed: h.completed }, {
			commits: 1,
			// The draft is gone by now, so the committed session carries the prompt and the error.
			completed: [{ session: cloudSandboxTaskResource(created.taskId).toString(), message: 'Fix the build', error: 'The cloud session did not accept the request: Request already in progress' }],
		});
	});

	test('the creation participant only serves untitled drafts', async () => {
		const h = createHarness(store);
		await h.refresh();
		await assert.rejects(h.startDraft('Fix the build', { resource: URI.from({ scheme: CLOUD_SANDBOX_SESSION_TYPE, path: '/real' }) }), /served by its environment/);
		assert.strictEqual(h.calls.created, 0);
	});

	test('creating a session without a repository leaves the working directory to the host', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, {
			workspaceFolders: [], repositories: [],
			createSession: async () => created,
			connect: async () => { h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({})); },
		});
		h.state.result = { kind: 'complete', sessions: [] };
		await h.refresh();
		await h.startDraft('');
		const newResource = cloudSandboxTaskResource(created.taskId);
		assert.deepStrictEqual({
			createRequests: h.calls.createRequests,
			workingDirectory: h.resolvers.get(sessionType)?.resolve(newResource),
			progress: h.progressMessages[0],
		}, {
			createRequests: [{ repoNwo: undefined, prompt: '', expectedAccountKey: h.state.accountKey }],
			workingDirectory: null,
			progress: 'Creating Cloud Session',
		});
	});

	test('a failed connection after provisioning surfaces the error without leaving creation pending', async () => {
		const created: ICloudSandboxCreatedSession = { taskId: 'new-task', sessionId: 'new-session', environmentId: discovered.environmentId };
		const h = createHarness(store, { createSession: async () => created });
		h.state.result = { kind: 'complete', sessions: [] };
		h.state.connectError = new Error('relay unavailable');
		await h.refresh();
		await assert.rejects(h.startDraft('Fix the build'), /Cloud setup started, but VS Code couldn't connect/);
		assert.deepStrictEqual({ created: h.calls.created, connected: h.calls.connected.length, commits: h.contribution.commits }, { created: 1, connected: 1, commits: [] });
	});

	for (const claimed of [true, false]) {
		test(`editor reuses a confirmed ${claimed ? 'claim' : 'fallback'} after connection failure`, async () => {
			const created: ICloudSandboxCreatedSession = {
				taskId: claimed ? 'new-task' : 'fallback-task', sessionId: claimed ? 'new-session' : 'fallback-session',
				environmentId: discovered.environmentId, claimed,
			};
			const h = createHarness(store, {
				workspaceFolders: [], repositories: [],
				listSessions: async () => ({ kind: 'complete', sessions: [] }),
				createSession: async () => created,
				connect: async () => {
					if (!h.state.connectError) {
						h.contentProviders.set(sessionType, upcastPartial<IChatSessionContentProvider>({}));
					}
				},
			});
			await h.workspaceTrust.setWorkspaceTrust(true);
			await h.refresh();
			h.state.online = true;
			h.state.connectError = new Error('relay unavailable');
			h.addDraftWidget().setInput('first prompt');
			await h.whenAllocationStarted;
			await assert.rejects(h.startDraft('first prompt'), /couldn't connect/);
			const beforeRetry = { commits: [...h.contribution.commits], sends: [...h.sends] };
			h.state.connectError = undefined;
			await h.startDraft('retry prompt');
			const committedResource = cloudSandboxTaskResource(created.taskId).toString();

			assert.deepStrictEqual({
				beforeRetry, allocations: h.allocations.length, tasks: h.calls.created,
				connections: h.calls.connected.map(options => ({ environmentId: options.environmentId, sessionId: options.sessionId, source: options.connectionSource })),
				sends: h.sends.map(send => ({ session: send.session, message: send.message })),
				commits: h.contribution.commits.map(commit => commit.session),
				deleted: h.calls.deletedTasks,
			}, {
				beforeRetry: { commits: [], sends: [] }, allocations: 1, tasks: 1,
				connections: ['created', 'existing'].map(source => ({ environmentId: created.environmentId, sessionId: created.sessionId, source })),
				sends: [{ session: committedResource, message: 'retry prompt' }], commits: [committedResource], deleted: [],
			});
		});
	}

	test('a creation failure offers safe details in the editor transcript without sending a turn', async () => {
		const h = createHarness(store, {
			createSession: async () => {
				throw new CloudSandboxRequestError(404, 'private error body', undefined, { code: 'not_found' });
			},
		});
		await h.refresh();
		let failure: unknown;
		try {
			await h.startDraft('private prompt');
		} catch (error) {
			failure = error;
		}
		assert.ok(failure instanceof CloudSandboxStartupError);
		assert.deepStrictEqual({
			message: failure.message,
			buttons: h.progressCommands.map(button => ({ label: button.command.title, details: button.command.arguments })),
			commits: h.contribution.commits,
			sends: h.sends,
			connected: h.calls.connected,
		}, {
			message: 'Couldn\'t start the cloud session. GitHub couldn\'t find or allow access to a required resource.',
			buttons: [{
				label: 'Show Details',
				details: ['Couldn\'t start the cloud session. GitHub couldn\'t find or allow access to a required resource.', 'Step: Create cloud session\nHTTP status: 404\nError code: not_found'],
			}],
			commits: [],
			sends: [],
			connected: [],
		});
	});

	test('discovers matching repositories without connecting or creating a session', async () => {
		const h = createHarness(store);
		await h.refresh();
		await h.refresh();
		assert.deepStrictEqual({
			items: h.items().map(item => ({ resource: item.resource.toString(), title: item.label, status: item.status, archived: item.archived, isRead: item.isRead })),
			created: h.calls.created,
			connected: h.calls.connected,
			isNew: h.resolvers.get(sessionType)?.isNew(resource),
			group: h.contributions.get(sessionType)?.sessionListGroup,
		}, {
			items: [{ resource: resource.toString(), title: discovered.name, status: ChatSessionStatus.NeedsInput, archived: false, isRead: undefined }],
			created: 0, connected: [], isNew: false, group: SessionType.CopilotCloud,
		});
	});

	test('scopes discovery to workspace repositories and excludes sessions with no repository', async () => {
		const h = createHarness(store);
		h.state.result = {
			kind: 'complete', sessions: [discovered, otherDiscovered, {
				...discovered, environmentId: 'environment-three', sessionId: 'unscoped-session', taskId: 'unscoped-task', repoName: undefined,
			}]
		};
		await h.refresh();
		assert.deepStrictEqual({
			items: h.items().map(item => item.resource.path),
			created: h.calls.created,
			connected: h.calls.connected,
		}, { items: ['/original-task'], created: 0, connected: [] });
	});

	test('an empty window lists all projects, including sessions with no repository', async () => {
		const h = createHarness(store, { workspaceFolders: [] });
		h.state.result = {
			kind: 'complete', sessions: [discovered, otherDiscovered, {
				...discovered, environmentId: 'environment-three', sessionId: 'unscoped-session', taskId: 'unscoped-task', repoName: undefined,
			}]
		};
		await h.refresh();
		assert.deepStrictEqual(h.items().map(item => item.resource.path), ['/original-task', '/other-task', '/unscoped-task']);
	});

	for (const remoteUrl of ['https://github.com/Example/Project.git/', 'git@github.com:EXAMPLE/PROJECT.git', 'ssh://git@github.com/example/project.git']) {
		test(`matches repository identity rather than checkout name for ${remoteUrl}`, async () => {
			const folder = URI.file('/local/different-checkout-name');
			const h = createHarness(store, { workspaceFolders: [folder], repositories: [repository([remoteUrl], folder)] });
			await h.refresh();
			assert.deepStrictEqual(h.items().map(item => item.resource.path), ['/original-task']);
		});
	}

	for (const remoteUrls of [[], ['https://gitlab.com/example/project.git'], ['https://github.com/unrelated/project.git']]) {
		test(`does not list unrelated sandboxes for workspace remotes ${JSON.stringify(remoteUrls)}`, async () => {
			const h = createHarness(store, { repositories: [repository(remoteUrls)] });
			await h.refresh();
			assert.deepStrictEqual(h.items(), []);
		});
	}

	test('matches all workspace roots and GitHub fetch remotes', async () => {
		const secondFolder = URI.file('/local/second');
		const h = createHarness(store, {
			workspaceFolders: [workspaceFolder, secondFolder],
			repositories: [
				repository(['https://github.com/fork/project.git', 'git@github.com:example/project.git']),
				repository(['https://github.com/other/project.git'], secondFolder),
			],
		});
		h.state.result = { kind: 'complete', sessions: [discovered, otherDiscovered] };
		await h.refresh();
		assert.deepStrictEqual(h.items().map(item => item.resource.path), ['/original-task', '/other-task']);
	});

	test('matches an open subfolder of a repository', async () => {
		const h = createHarness(store, { workspaceFolders: [URI.joinPath(workspaceFolder, 'src')] });
		await h.refresh();
		assert.deepStrictEqual(h.items().map(item => item.resource.path), ['/original-task']);
	});

	for (const folder of [workspaceFolder, URI.joinPath(workspaceFolder, 'src')]) {
		test(`resolves the workspace repository before SCM registration for ${folder.path}`, async () => {
			const opened: string[] = [];
			const h = createHarness(store, {
				workspaceFolders: [folder],
				scmRepositories: [],
				resolveRepository: async root => {
					opened.push(root.toString());
					return repository(['https://github.com/example/project.git']);
				},
			});
			await h.refresh();
			assert.deepStrictEqual({
				opened,
				items: h.items().map(item => item.resource.path),
				created: h.calls.created,
				connected: h.calls.connected,
			}, { opened: [folder.toString()], items: ['/original-task'], created: 0, connected: [] });
		});
	}

	test('rejects a repository outside the workspace returned by Git', async () => {
		const h = createHarness(store, {
			scmRepositories: [],
			resolveRepository: async () => repository(['https://github.com/example/project.git'], URI.file('/unrelated')),
		});
		await h.refresh();
		assert.deepStrictEqual({ items: h.items(), warnings: h.calls.repositoryErrors }, {
			items: [],
			warnings: ['[CloudSandbox] Ignoring repository outside the requested workspace folder'],
		});
	});

	test('retries repository resolution when SCM registers after an unresolved workspace lookup', async () => {
		const available = repository(['https://github.com/example/project.git']);
		let resolved = false;
		let lookups = 0;
		const h = createHarness(store, {
			repositories: [],
			resolveRepository: async () => {
				lookups++;
				return resolved ? available : undefined;
			},
		});
		await h.refresh();
		const before = h.items().map(item => item.resource.path);
		const added = Event.toPromise(Event.filter(h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.onDidChangeChatSessionItems, delta => !!delta.addedOrUpdated?.length));
		resolved = true;
		h.addRepository(available);
		await added;
		assert.deepStrictEqual({ before, after: h.items().map(item => item.resource.path), lookups, scans: h.calls.discovered }, {
			before: [], after: ['/original-task'], lookups: 2, scans: 1,
		});
	});

	test('resolves remote workspace folder remotes from .git/config when local git is unavailable', async () => {
		const remoteFolder = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/remote/project' });
		const fileService = createInMemoryFileService(store, 'vscode-remote');
		await fileService.createFolder(URI.joinPath(remoteFolder, '.git'));
		await fileService.createFolder(URI.joinPath(remoteFolder, 'src'));
		await fileService.writeFile(URI.joinPath(remoteFolder, '.git', 'config'), VSBuffer.fromString('[remote "origin"]\n\turl = https://github.com/example/project.git\n'));
		const h = createHarness(store, {
			workspaceFolders: [URI.joinPath(remoteFolder, 'src')],
			repositories: [],
			scmRepositories: [],
			localGitService: new NullLocalGitService(),
			fileService,
		});
		const added = Event.toPromise(Event.filter(h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.onDidChangeChatSessionItems, delta => !!delta.addedOrUpdated?.length));
		await h.refresh();
		await added;
		assert.deepStrictEqual({
			items: h.items().map(item => item.resource.path),
			repositoryOptions: h.repositoryOptions(),
			errors: h.calls.repositoryErrors,
		}, {
			items: ['/original-task'],
			repositoryOptions: [],
			errors: [],
		});
	});

	test('reacts to uncorrelated onDidFilesChange events for extension-provided filesystems', async () => {
		const extFolder = URI.from({ scheme: 'ext-fs', authority: 'remote', path: '/ext/project' });
		const configUri = URI.joinPath(extFolder, '.git', 'config');
		let configContent = '[remote "origin"]\n\turl = https://github.com/example/project.git\n';
		const onDidFilesChange = store.add(new Emitter<FileChangesEvent>());
		const fileService = new class extends mock<IFileService>() {
			override readonly onDidFilesChange = onDidFilesChange.event;
			override hasProvider(resource: URI): boolean {
				return resource.scheme === 'ext-fs';
			}
			override async stat(resource: URI): Promise<IFileStatWithMetadata> {
				if (extUriBiasedIgnorePathCase.isEqual(resource, URI.joinPath(extFolder, '.git'))) {
					return upcastPartial<IFileStatWithMetadata>({ isDirectory: true, resource });
				}
				throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
			}
			override async readFile(resource: URI): Promise<IFileContent> {
				if (extUriBiasedIgnorePathCase.isEqual(resource, configUri)) {
					return upcastPartial<IFileContent>({ resource, value: VSBuffer.fromString(configContent) });
				}
				throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
			}
			override createWatcher() {
				// Extension-provided filesystems emit uncorrelated events on fileService.onDidFilesChange instead.
				return { onDidChange: Event.None, dispose: () => { } };
			}
		}();
		const h = createHarness(store, {
			workspaceFolders: [extFolder],
			repositories: [],
			scmRepositories: [],
			localGitService: new NullLocalGitService(),
			fileService,
		});
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		const added = Event.toPromise(Event.filter(controller.onDidChangeChatSessionItems, delta => !!delta.addedOrUpdated?.length));
		await h.refresh();
		await added;
		const before = h.items().map(item => item.resource.path);

		configContent = '[remote "origin"]\n\turl = https://github.com/other/project.git\n';
		const removed = Event.toPromise(Event.filter(controller.onDidChangeChatSessionItems, delta => !!delta.removed?.length));
		onDidFilesChange.fire(new FileChangesEvent([{ resource: configUri, type: FileChangeType.UPDATED }], false));
		await removed;

		assert.deepStrictEqual({ before, after: h.items() }, { before: ['/original-task'], after: [] });
	});

	test('reads remotes after subscribing when .git/config changes during findGitConfig and lets a newer watcher event win', async () => {
		const statGate = new DeferredPromise<void>();
		const configUri = URI.joinPath(workspaceFolder, '.git', 'config');
		const watcherEmitter = store.add(new Emitter<FileChangesEvent>());
		const uncorrelatedEmitter = store.add(new Emitter<FileChangesEvent>());
		let currentRemotes: readonly ILocalGitRemote[] = [{ name: 'origin', fetchUrl: 'https://github.com/other/project.git' }];
		const fileService = new class extends mock<IFileService>() {
			override readonly onDidFilesChange = uncorrelatedEmitter.event;
			override hasProvider(resource: URI): boolean {
				return resource.scheme === Schemas.file;
			}
			override async stat(resource: URI): Promise<IFileStatWithMetadata> {
				if (extUriBiasedIgnorePathCase.isEqual(resource, URI.joinPath(workspaceFolder, '.git'))) {
					await statGate.p;
					return upcastPartial<IFileStatWithMetadata>({ isDirectory: true, resource });
				}
				throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
			}
			override createWatcher() {
				return { onDidChange: watcherEmitter.event, dispose: () => { } };
			}
		}();
		let fetchCount = 0;
		const firstFetchGate = new DeferredPromise<void>();
		const h = createHarness(store, {
			workspaceFolders: [workspaceFolder],
			repositories: [],
			scmRepositories: [],
			fileService,
			localGitService: new class extends mock<ILocalGitService>() {
				override async getRepositoryRoot(): Promise<string | undefined> {
					return workspaceFolder.fsPath;
				}
				override async getFetchRemotes(): Promise<readonly ILocalGitRemote[]> {
					const call = ++fetchCount;
					if (call === 1) {
						// Simulate a slow post-subscribe read that gets superseded by a newer watcher event.
						await firstFetchGate.p;
						return [{ name: 'origin', fetchUrl: 'https://github.com/stale/project.git' }];
					}
					return currentRemotes;
				}
				override async cancel(): Promise<void> { }
			}(),
		});
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		await h.refresh();
		assert.deepStrictEqual({ items: h.items(), fetchCount }, { items: [], fetchCount: 0 });

		// Edit .git/config while findGitConfig is in flight, then complete findGitConfig.
		currentRemotes = [{ name: 'origin', fetchUrl: 'https://github.com/example/project.git' }];
		await statGate.complete();
		await timeout(0);
		assert.strictEqual(fetchCount, 1);

		// Fire a newer watcher event while the post-subscribe read (call 1) is still pending.
		const added = Event.toPromise(Event.filter(controller.onDidChangeChatSessionItems, delta => !!delta.addedOrUpdated?.length));
		watcherEmitter.fire(new FileChangesEvent([{ resource: configUri, type: FileChangeType.UPDATED }], false));
		await added;
		// Completing the superseded first fetch must not overwrite the newer result.
		await firstFetchGate.complete();
		await timeout(0);

		assert.deepStrictEqual(h.items().map(item => item.resource.path), ['/original-task']);
	});

	test('updates repository scope on uncorrelated onDidFilesChange through the default harness', async () => {
		const localRepository = repository(['https://github.com/example/project.git']);
		const h = createHarness(store, { repositories: [localRepository] });
		await h.refresh();
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		const before = h.items().map(item => item.resource.path);

		localRepository.remotes = [{ name: 'origin', fetchUrl: 'https://github.com/other/project.git' }];
		const removed = Event.toPromise(Event.filter(controller.onDidChangeChatSessionItems, delta => !!delta.removed?.length));
		h.fireUncorrelatedFileChange(URI.joinPath(workspaceFolder, '.git', 'config'));
		await removed;

		assert.deepStrictEqual({ before, after: h.items() }, { before: ['/original-task'], after: [] });
	});

	for (const folder of [URI.file('/link/project'), URI.file('/link/project/src')]) {
		test(`matches symlinked workspace ${folder.path} when logical root is preserved`, async () => {
			const linkedRoot = URI.file('/link/project');
			const h = createHarness(store, {
				workspaceFolders: [folder],
				repositories: [repository(['https://github.com/example/project.git'], linkedRoot)],
				scmRepositories: [],
			});
			await h.refresh();
			assert.deepStrictEqual({
				items: h.items().map(item => item.resource.path),
				repositoryOptions: h.repositoryOptions(),
				errors: h.calls.repositoryErrors,
			}, {
				items: ['/original-task'],
				repositoryOptions: [],
				errors: [],
			});
		});
	}

	test('does not use repositories outside the workspace', async () => {
		const h = createHarness(store, { workspaceFolders: [URI.file('/local/unrelated')] });
		await h.refresh();
		assert.deepStrictEqual(h.items(), []);
	});

	test('workspace changes remove and restore cached rows without rediscovery or connections', async () => {
		const h = createHarness(store);
		await h.refresh();
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		const deltas: IChatSessionItemsDelta[] = [];
		store.add(controller.onDidChangeChatSessionItems(delta => deltas.push(delta)));
		h.setWorkspaceFolders([URI.file('/local/unrelated')]);
		const unrelated = h.items().map(item => item.resource.path);
		h.setWorkspaceFolders([]);
		assert.deepStrictEqual({
			unrelated,
			restored: h.items().map(item => item.resource.path),
			removed: deltas.flatMap(delta => delta.removed?.map(resource => resource.path) ?? []),
			added: deltas.flatMap(delta => delta.addedOrUpdated?.map(item => item.resource.path) ?? []),
			scans: h.calls.discovered,
			connected: h.calls.connected,
		}, { unrelated: [], restored: ['/original-task'], removed: ['/original-task'], added: ['/original-task'], scans: 1, connected: [] });
	});

	test('repository discovery, remote changes, and removal update the scoped list', async () => {
		const h = createHarness(store, { repositories: [] });
		await h.refresh();
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		const before = h.items().map(item => item.resource.path);
		const localRepository = repository(['https://github.com/example/project.git']);
		const addedEvent = Event.toPromise(Event.filter(controller.onDidChangeChatSessionItems, delta => !!delta.addedOrUpdated?.length));
		h.addRepository(localRepository);
		await addedEvent;
		const added = h.items().map(item => item.resource.path);
		const originalRemotes = [...localRepository.remotes];
		const removedEvent = Event.toPromise(Event.filter(controller.onDidChangeChatSessionItems, delta => !!delta.removed?.length));
		h.updateRepositoryRemotes(localRepository, [{ name: 'origin', fetchUrl: 'https://github.com/other/project.git' }]);
		await removedEvent;
		const changed = h.items().map(item => item.resource.path);
		const restoredEvent = Event.toPromise(Event.filter(controller.onDidChangeChatSessionItems, delta => !!delta.addedOrUpdated?.length));
		h.updateRepositoryRemotes(localRepository, originalRemotes);
		await restoredEvent;
		const restored = h.items().map(item => item.resource.path);
		h.removeRepository(localRepository);
		assert.deepStrictEqual({ before, added, changed, restored, removed: h.items(), scans: h.calls.discovered, connected: h.calls.connected }, {
			before: [], added: ['/original-task'], changed: [], restored: ['/original-task'], removed: [], scans: 1, connected: [],
		});
	});

	test('ignores unrelated file and config changes that do not change repository scope', async () => {
		let lookups = 0;
		const localRepository = repository(['https://github.com/example/project.git']);
		const h = createHarness(store, {
			repositories: [localRepository],
			resolveRepository: async () => {
				lookups++;
				return localRepository;
			},
		});
		await h.refresh();
		const lookupsAfterInitial = lookups;
		const deltas: IChatSessionItemsDelta[] = [];
		store.add(h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.onDidChangeChatSessionItems(delta => deltas.push(delta)));
		const configUri = URI.joinPath(workspaceFolder, '.git', 'config');
		h.fireFileChange(configUri, URI.joinPath(workspaceFolder, '.git', 'index'));
		await timeout(0);
		const lookupsAfterUnrelated = lookups;
		h.fireFileChange(configUri);
		await timeout(0);
		assert.deepStrictEqual({ deltas, lookupsAfterUnrelated, lookupsAfterConfigChange: lookups }, {
			deltas: [],
			lookupsAfterUnrelated: lookupsAfterInitial,
			lookupsAfterConfigChange: lookupsAfterInitial + 1,
		});
	});

	test('refreshes discovery repository scope without accepting older metadata', async () => {
		const h = createHarness(store);
		await h.refresh();
		const snapshots: string[][] = [];
		for (const session of [
			{ ...discovered, repoName: 'other/project', updatedAt: '2026-01-03T03:04:05.000Z' },
			discovered,
			{ ...discovered, updatedAt: '2026-01-04T03:04:05.000Z' },
			{ ...discovered, repoName: undefined, updatedAt: '2026-01-05T03:04:05.000Z' },
		]) {
			h.state.result = { kind: 'complete', sessions: [session] };
			await h.refresh();
			snapshots.push(h.items().map(item => item.resource.path));
		}
		assert.deepStrictEqual(snapshots, [[], [], ['/original-task'], []]);
	});

	test('cancels queued per-folder repository lookups once SCM registers the repository containing them', async () => {
		const folders = [workspaceFolder, URI.joinPath(workspaceFolder, 'src'), URI.joinPath(workspaceFolder, 'test')];
		const lookups: { readonly root: string; readonly operationId: string }[] = [];
		const h = createHarness(store, {
			workspaceFolders: folders,
			repositories: [],
			scmRepositories: [],
			resolveRepository: (root, operationId) => {
				lookups.push({ root: root.path, operationId });
				return new DeferredPromise<ITestRepository | undefined>().p;
			},
		});
		await h.refresh();
		h.addRepository(repository(['https://github.com/example/project.git']));
		assert.deepStrictEqual(lookups.map(({ root, operationId }) => ({ root, cancelled: h.cancelledGitOperations.has(operationId) })), [
			{ root: '/local/project', cancelled: true },
			{ root: '/local/project/src', cancelled: true },
			{ root: '/local/project/test', cancelled: true },
			{ root: '/local/project', cancelled: false },
		]);
	});

	test('a repository lookup completing after a workspace change does not restore unrelated rows', async () => {
		const pending = new DeferredPromise<ITestRepository | undefined>();
		const h = createHarness(store, { resolveRepository: () => pending.p });
		await h.refresh();
		h.setWorkspaceFolders([URI.file('/local/unrelated')]);
		await pending.complete(repository(['https://github.com/example/project.git']));
		await h.refresh();
		assert.deepStrictEqual(h.items(), []);
	});

	test('repository lookup failures are logged and do not expose all projects', async () => {
		const h = createHarness(store, { resolveRepository: async () => { throw new Error('Git unavailable'); } });
		await h.refresh();
		assert.deepStrictEqual({ items: h.items(), errors: h.calls.repositoryErrors }, {
			items: [], errors: ['[CloudSandbox] Failed to resolve workspace repository'],
		});
	});

	test('skips Git repository lookups in untrusted workspaces and runs them when trust is granted', async () => {
		let lookups = 0;
		const h = createHarness(store, {
			workspaceTrusted: false,
			resolveRepository: async () => {
				lookups++;
				return repository(['https://github.com/example/project.git']);
			},
		});
		await h.refresh();
		await timeout(0);
		const untrusted = { lookups, items: h.items().map(item => item.resource.path) };

		await h.workspaceTrust.setWorkspaceTrust(true);
		await timeout(0);
		const trusted = { lookups, items: h.items().map(item => item.resource.path) };

		await h.workspaceTrust.setWorkspaceTrust(false);
		await timeout(0);
		const revoked = { lookups, items: h.items().map(item => item.resource.path) };

		assert.deepStrictEqual({ untrusted, trusted, revoked }, {
			untrusted: { lookups: 0, items: [] },
			trusted: { lookups: 1, items: ['/original-task'] },
			revoked: { lookups: 1, items: [] },
		});
	});

	test('scopes persisted discovery to the new window before network discovery finishes', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const first = createHarness(store, { storageService, workspaceFolders: [] });
		await first.refresh();
		first.contribution.dispose();
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
		const restored = createHarness(store, {
			storageService,
			repositories: [repository(['https://github.com/other/project.git'])],
			listSessions: () => {
				void started.complete();
				return pending.p;
			},
		});
		await started.p;
		const before = restored.items().map(item => item.resource.path);
		restored.setWorkspaceFolders([]);
		const unscoped = restored.items().map(item => item.resource.path);
		await pending.complete({ kind: 'failed', reason: 'Discovery unavailable' });
		await Promise.all(restored.initialRefreshes);
		assert.deepStrictEqual({ before, unscoped, connected: restored.calls.connected }, { before: [], unscoped: ['/original-task'], connected: [] });
	});

	test('scopes connected sessions by repository, retaining discovery identity when the host reports a directory', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		h.state.hostSessions = [
			{ ...h.state.hostSessions[0], project: { uri: URI.file('/remote/project'), displayName: 'project' } },
			{
				...h.state.hostSessions[0], session: AgentSession.uri('ahp-session', 'other-host-session'),
				project: { uri: URI.parse('https://github.com/other/project'), displayName: 'other/project' },
			},
		];
		await h.contribution.activate();
		await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None);
		const connected = h.items().map(item => item.resource.path);
		h.state.connected = false;
		h.connectionsChanged.fire();
		assert.deepStrictEqual({ connected, disconnected: h.items().map(item => item.resource.path) }, {
			connected: ['/original-task'], disconnected: ['/original-task'],
		});
	});

	test('an empty live list retains the cloud entry and its pending recorded history', async () => {
		const connect = new DeferredPromise<void>();
		const recorded = new DeferredPromise<IReplayedTaskHistory>();
		const historyStarted = new DeferredPromise<void>();
		let historyToken: CancellationToken | undefined;
		const h = createHarness(store, {
			connect: () => connect.p,
			getSessionHistory: token => {
				historyToken = token;
				void historyStarted.complete();
				return raceCancellationError(recorded.p, token);
			},
		});
		await h.refresh();
		h.state.hostSessions = [];
		h.state.online = true;
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		const removed: URI[] = [];
		const cancellation = store.add(new CancellationTokenSource());
		store.add(controller.onDidChangeChatSessionItems(delta => {
			removed.push(...delta.removed ?? []);
			if (delta.removed?.some(candidate => candidate.toString() === resource.toString())) {
				cancellation.cancel();
			}
		}));
		await h.contribution.activate();
		const opened = h.contentProviders.get(sessionType)!.provideChatSessionContent(resource, cancellation.token).then(
			session => store.add(session),
			error => { assert.ok(isCancellationError(error)); return undefined; },
		);
		await historyStarted.p;
		await connect.complete();
		await h.whenConnected;
		await controller.refresh(CancellationToken.None);
		await recorded.complete(history());
		const session = await opened;
		assert.deepStrictEqual({
			items: h.items().map(item => item.resource.toString()), removed,
			cancelled: historyToken?.isCancellationRequested, readOnly: session?.isReadOnly?.get(),
			prompts: session?.history.filter(item => item.type === 'request').map(item => item.prompt),
			created: h.calls.created,
		}, { items: [resource.toString()], removed: [], cancelled: false, readOnly: true, prompts: ['Original request'], created: 0 });
	});

	test('keeps inventory entries after live updates without retaining other host sessions', async () => {
		const h = createHarness(store, { workspaceFolders: [] });
		await h.refresh();
		h.state.online = true;
		const controller = h.controllers.get(sessionType)!;
		const additional = { ...h.state.hostSessions[0], session: AgentSession.uri('ahp-session', 'additional-session') };
		h.state.hostSessions = [{ ...h.state.hostSessions[0], summary: 'Live title' }, additional];
		await h.contribution.activate();
		await h.whenConnected;
		await controller.refresh(CancellationToken.None);
		const removed: string[] = [];
		store.add(controller.onDidChangeChatSessionItems(delta => removed.push(...(delta.removed ?? []).map(resource => resource.path))));
		h.state.hostSessions = [additional];
		await controller.refresh(CancellationToken.None);
		const retainedInPartialList = h.items().some(item => item.resource.toString() === resource.toString());
		h.state.hostSessions = [];
		await controller.refresh(CancellationToken.None);
		h.state.connected = false;
		h.connectionsChanged.fire();
		h.state.connected = true;
		h.connectionsChanged.fire();
		await controller.refresh(CancellationToken.None);
		assert.deepStrictEqual({
			items: h.items().map(item => [item.resource.toString(), item.label]), removed, retainedInPartialList,
		}, { items: [[resource.toString(), 'Live title']], removed: ['/additional-session'], retainedInPartialList: true });
	});

	test('seeds new cloud history without dropping a connected task outside the discovery window', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		await h.contribution.activate();
		await h.whenConnected;
		h.state.hostSessions = [];
		h.state.result = { kind: 'complete', sessions: [{ ...discovered, taskId: 'later-task', sessionId: 'later-session' }] };
		await h.refresh();
		await h.controllers.get(sessionType)!.refresh(CancellationToken.None);
		assert.deepStrictEqual(h.items().map(item => item.resource.path).sort(), ['/later-task', resource.path].sort());
	});

	test('retains every discovered task sharing a connected environment when the host omits them', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		await h.contribution.activate();
		await h.whenConnected;
		h.state.hostSessions = [];
		h.state.result = { kind: 'complete', sessions: [discovered, { ...discovered, taskId: 'later-task', sessionId: 'later-session' }] };
		await h.refresh();
		await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None);
		assert.deepStrictEqual(h.items().map(item => item.resource.path).sort(), ['/later-task', '/original-task']);
	});

	for (const otherSession of [backendSession.with({ authority: 'other' }), backendSession.with({ query: 'revision=other' })]) {
		test(`retains cloud history independently of a same-path resource (${otherSession.toString()})`, async () => {
			const h = createHarness(store, { workspaceFolders: [] });
			await h.refresh();
			const otherResource = otherSession.with({ scheme: sessionType });
			h.state.hostSessions = [{ ...h.state.hostSessions[0], session: otherSession, provider: 'copilot', summary: 'Other conversation' }];
			h.state.online = true;
			const controller = h.controllers.get(sessionType)!;
			const removed: string[] = [];
			store.add(controller.onDidChangeChatSessionItems(delta => removed.push(...(delta.removed ?? []).map(resource => resource.toString()))));
			await h.contribution.activate();
			await h.whenConnected;
			await controller.refresh(CancellationToken.None);
			const connections = h.instantiationService.get(IAgentHostConnectionsService);
			const initial = h.items().map(item => ({
				resource: item.resource.toString(), backend: connections.resolveSessionResourceIdentity(item.resource)?.backendSession.toString(), label: item.label,
			}));
			h.notifications.fire({
				type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: otherSession.toString(),
				changes: { title: 'Updated other conversation' },
			});
			await h.refresh();
			const updated = h.items().map(item => [item.resource.toString(), item.label]);
			h.notifications.fire({ type: NotificationType.SessionRemoved, channel: 'ahp-root://', session: otherSession.toString() });
			h.state.hostSessions = [];
			await controller.refresh(CancellationToken.None);

			assert.deepStrictEqual({ initial, updated, removed, remaining: h.items().map(item => item.resource.toString()) }, {
				initial: [
					{ resource: resource.toString(), backend: backendSession.toString(), label: discovered.name },
					{ resource: otherResource.toString(), backend: otherSession.toString(), label: 'Other conversation' },
				],
				updated: [[resource.toString(), discovered.name], [otherResource.toString(), 'Updated other conversation']],
				removed: [otherResource.toString()], remaining: [resource.toString()],
			});
		});

		test(`routes cloud list actions to the exact same-path resource (${otherSession.toString()})`, async () => {
			const h = createHarness(store, { workspaceFolders: [] });
			await h.refresh();
			const otherResource = otherSession.with({ scheme: sessionType });
			const otherPeer = URI.parse('ahp-chat:/opaque/other-peer');
			h.state.hostSessions.push({
				...h.state.hostSessions[0], session: otherSession, provider: 'copilot', summary: 'Other conversation',
				status: SessionStatus.Idle, workingDirectories: [URI.file('/remote/other')],
				chats: [
					{ chat: URI.parse('ahp-chat:/opaque/other-main'), kind: 'default' },
					{ chat: otherPeer, kind: 'peer', summary: 'Other peer' },
				],
			});
			h.state.online = true;
			await h.contribution.activate();
			await h.whenConnected;
			const controller = h.controllers.get(sessionType)!;
			await controller.refresh(CancellationToken.None);
			const directories = [resource, otherResource].map(resource => h.resolvers.get(sessionType)?.resolve(resource)?.path);
			const subagentDirectories = [resource, otherResource].map(parent => {
				const subagent = getSubagentEditorResource({ parentSessionResource: parent.toString(), chatResource: 'ahp-chat:/opaque/subagent' });
				assert.ok(subagent);
				return h.resolvers.get(sessionType)?.resolve(subagent)?.path;
			});
			controller.setChatSessionItemArchived!(resource, true);
			await timeout(0);
			const archived = h.items().map(item => [item.resource.toString(), item.archived]);
			controller.setChatSessionItemArchived!(otherResource, true);
			await timeout(0);
			const peer = h.items().find(item => isEqual(item.resource, otherResource))?.children?.[0];
			assert.ok(peer);
			await h.chatSessionsService.deleteChatSessionItem(peer.resource, CancellationToken.None);
			await h.chatSessionsService.deleteChatSessionItem(otherResource, CancellationToken.None);
			await controller.refresh(CancellationToken.None);

			assert.deepStrictEqual({
				directories, subagentDirectories, archived, archivedTasks: h.calls.archivedTasks, deletedTasks: h.calls.deletedTasks,
				dispatched: h.calls.dispatched, disposedSessions: h.calls.disposedSessions, disposedChats: h.calls.disposedChats,
				remaining: h.items().map(item => item.resource.toString()),
			}, {
				directories: ['/remote/project', '/remote/other'], subagentDirectories: ['/remote/project', '/remote/other'],
				archived: [[resource.toString(), true], [otherResource.toString(), false]],
				archivedTasks: [{ taskId: discovered.taskId, archived: true }], deletedTasks: [],
				dispatched: [[otherSession.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true }]],
				disposedSessions: [otherSession.toString()], disposedChats: [otherPeer.toString()], remaining: [resource.toString()],
			});
		});

		test(`does not borrow the inventory root's repository scope (${otherSession.toString()})`, async () => {
			const h = createHarness(store);
			await h.refresh();
			const otherResource = otherSession.with({ scheme: sessionType });
			h.state.hostSessions = [{
				...h.state.hostSessions[0], session: otherSession, provider: 'copilot', summary: 'Other conversation',
				project: { uri: URI.file('/remote/other'), displayName: 'Other' },
			}];
			h.state.online = true;
			await h.contribution.activate();
			await h.whenConnected;
			await h.controllers.get(sessionType)!.refresh(CancellationToken.None);
			const scoped = h.items().map(item => item.resource.toString());
			h.setWorkspaceFolders([]);
			assert.deepStrictEqual({ scoped, unscoped: h.items().map(item => item.resource.toString()) }, {
				scoped: [resource.toString()], unscoped: [resource.toString(), otherResource.toString()],
			});
		});
	}

	test('host project changes publish removals and additions without losing session routing', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		await h.contribution.activate();
		await h.whenConnected;
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		await controller.refresh(CancellationToken.None);
		const deltas: IChatSessionItemsDelta[] = [];
		store.add(controller.onDidChangeChatSessionItems(delta => deltas.push(delta)));
		for (const project of ['https://gitlab.com/example/project', 'https://github.com/example/project']) {
			h.notifications.fire({
				type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: backendSession.toString(),
				changes: { project: { uri: project, displayName: 'project' } },
			});
		}
		assert.deepStrictEqual(deltas.map(delta => ({
			added: delta.addedOrUpdated?.map(item => item.resource.toString()),
			removed: delta.removed?.map(resource => resource.toString()),
		})), [
			{ added: undefined, removed: [resource.toString()] },
			{ added: [resource.toString()], removed: undefined },
		]);
	});

	test('keeps refresh available after an empty discovery and finds sessions created later', async () => {
		const h = createHarness(store);
		h.state.result = { kind: 'complete', sessions: [] };
		await h.refresh();
		const refreshController = [...h.controllers.values()][0];
		h.state.result = { kind: 'complete', sessions: [discovered] };
		await refreshController.refresh(CancellationToken.None);
		assert.deepStrictEqual(h.items().map(item => item.resource.toString()), [resource.toString()]);
	});

	test('refresh updates the original row instead of adding a second session', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.result = { kind: 'complete', sessions: [{ ...discovered, name: 'Renamed session', status: SessionStatus.Error }] };
		await h.refresh();
		assert.deepStrictEqual(h.items().map(item => [item.resource.toString(), item.label, item.status]), [
			[resource.toString(), 'Renamed session', ChatSessionStatus.Failed],
		]);
	});

	test('restores cached rows before network discovery without waking, then refreshes activity', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const first = createHarness(store, { storageService });
		await first.refresh();
		first.contribution.dispose();

		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
		const restored = createHarness(store, {
			storageService,
			listSessions: () => {
				void started.complete();
				return pending.p;
			},
		});
		await started.p;
		await timeout(0);
		const before = restored.items().map(item => [item.resource.toString(), item.label, item.status]);
		const offlineTrusted = (await restored.workspaceTrust.getUriTrustInfo(toAgentHostUri(URI.file('/workspaces/repo'), authority))).trusted;
		await pending.complete({
			kind: 'complete',
			sessions: [{ ...discovered, name: 'Renamed after reload', updatedAt: '2026-01-03T03:04:05.000Z', status: SessionStatus.InputNeeded }],
		});
		await Promise.all(restored.initialRefreshes);

		assert.deepStrictEqual({
			before,
			offlineTrusted,
			after: restored.items().map(item => [item.resource.toString(), item.label, item.status]),
			connected: restored.calls.connected,
			created: restored.calls.created,
		}, {
			before: [[resource.toString(), discovered.name, ChatSessionStatus.Completed]],
			offlineTrusted: true,
			after: [[resource.toString(), 'Renamed after reload', ChatSessionStatus.NeedsInput]],
			connected: [],
			created: 0,
		});
	});

	test('isolates cached rows by account and restores them when the original account returns', async () => {
		const h = createHarness(store);
		await h.refresh();
		const originalAccount = h.state.accountKey;
		h.state.result = { kind: 'failed', reason: 'Discovery unavailable' };
		h.state.accountKey = 'github:another-account';
		h.accountChanged.fire(h.state.accountKey);
		await h.refresh();
		const otherAccount = h.items().map(item => item.resource.toString());
		h.state.accountKey = originalAccount;
		h.accountChanged.fire(h.state.accountKey);
		await h.refresh();

		assert.deepStrictEqual({
			otherAccount,
			restored: h.items().map(item => item.resource.toString()),
			connected: h.calls.connected,
			removed: h.calls.removed,
		}, { otherAccount: [], restored: [resource.toString()], connected: [], removed: [address] });
	});

	test('does not restore a stale discovery response after switching accounts', async () => {
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
		let scans = 0;
		const h = createHarness(store, {
			listSessions: () => {
				if (++scans === 1) {
					void started.complete();
					return pending.p;
				}
				return Promise.resolve({ kind: 'complete', sessions: [] });
			},
		});
		await started.p;
		h.state.accountKey = 'github:another-account';
		h.accountChanged.fire(h.state.accountKey);
		await pending.complete({ kind: 'complete', sessions: [discovered] });
		await h.refresh();
		assert.deepStrictEqual({ items: h.items(), scans, connected: h.calls.connected }, { items: [], scans: 2, connected: [] });
	});

	test('removing an environment cancels its connect without cancelling another environment', async () => {
		const pending = new DeferredPromise<void>();
		const h = createHarness(store, { connect: () => pending.p });
		await h.refresh();
		const other = { ...discovered, environmentId: 'other-environment', sessionId: 'other-session', taskId: 'other-task' };
		const removed = assert.rejects(h.contribution.connect(discovered), isCancellationError);
		const retained = h.contribution.connect(other);
		h.state.result = { kind: 'complete', sessions: [other], removedTaskIds: [discovered.taskId] };
		await h.refresh();
		await removed;
		const cancelled = h.calls.connectTokens.map(token => token.isCancellationRequested);
		await pending.complete();
		await retained;

		assert.deepStrictEqual({ cancelled, removed: h.calls.removed, connects: h.calls.connected.length }, {
			cancelled: [true, false], removed: [address], connects: 2,
		});
	});

	test('an old account connect cannot clear or disconnect a newer shared attempt', async () => {
		const pending = new DeferredPromise<void>();
		const h = createHarness(store, { connect: () => pending.p });
		await h.refresh();
		const cancelled = assert.rejects(h.contribution.connect(discovered), isCancellationError);
		h.state.accountKey = 'github:another-account';
		h.accountChanged.fire(h.state.accountKey);
		const current = h.contribution.connect(discovered);
		await cancelled;
		const shared = h.contribution.connect(discovered);
		const tokens = h.calls.connectTokens.map(token => token.isCancellationRequested);
		await pending.complete();
		await Promise.all([current, shared]);

		assert.deepStrictEqual({
			tokens, connected: h.state.connected, connects: h.calls.connected.length, removed: h.calls.removed,
		}, { tokens: [true, false], connected: true, connects: 2, removed: [address] });
	});

	test('disposing the contribution cancels connects and disconnects its environments', async () => {
		const pending = new DeferredPromise<void>();
		const h = createHarness(store, { connect: () => pending.p });
		await h.refresh();
		const cancelled = assert.rejects(h.contribution.connect(discovered), isCancellationError);
		h.contribution.dispose();
		await cancelled;
		await pending.complete();

		assert.deepStrictEqual({
			cancelled: h.calls.connectTokens[0].isCancellationRequested, removed: h.calls.removed, connected: h.state.connected,
		}, { cancelled: true, removed: [address], connected: false });
	});

	test('incremental discovery retains absent rows but honors explicit task removal', async () => {
		const h = createHarness(store);
		await h.refresh();
		const counts: number[] = [];
		for (const result of [
			{ kind: 'incremental', sessions: [], removedTaskIds: [] },
			{ kind: 'partial', sessions: [], removedTaskIds: [] },
			{ kind: 'incremental', sessions: [], removedTaskIds: [discovered.taskId] },
		] satisfies ICloudSandboxDiscoveryResult[]) {
			h.state.result = result;
			await h.refresh();
			counts.push(h.items().length);
		}
		assert.deepStrictEqual({ counts, removed: h.calls.removed }, { counts: [1, 1, 0], removed: [address] });
	});

	test('refreshes incrementally when the Editor regains focus after discovery becomes stale', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.result = { kind: 'incremental', sessions: [], removedTaskIds: [] };
		await timeout(5 * 60_000 + 1_000);
		h.focusChanged.fire(true);
		await timeout(0);
		assert.deepStrictEqual({ modes: h.discoveryModes, items: h.items().map(item => item.resource.toString()) }, {
			modes: [false, true], items: [resource.toString()],
		});
	}));

	test('keeps account-triggered retries after a successful scan and disable/re-enable', async () => {
		const retried = new DeferredPromise<void>();
		let result: ICloudSandboxDiscoveryResult = { kind: 'complete', sessions: [discovered] };
		let expectRetry = false;
		const h = createHarness(store, {
			listSessions: async () => {
				if (expectRetry) {
					await retried.complete();
				}
				return result;
			},
		});
		await h.refresh();
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
		result = { kind: 'failed', reason: 'Authentication unavailable' };
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, true);
		await h.refresh();
		result = { kind: 'complete', sessions: [{ ...discovered, name: 'Found after signing in' }] };
		expectRetry = true;
		h.accountChanged.fire(h.state.accountKey);
		await retried.p;
		await h.refresh();
		assert.deepStrictEqual(h.items().map(item => item.label), ['Found after signing in']);
	});

	test('a corrected discovery status clears input needed and an older response cannot restore it', async () => {
		const h = createHarness(store);
		await h.refresh();
		const statuses = [h.items()[0].status];
		h.state.result = { kind: 'complete', sessions: [{ ...discovered, status: SessionStatus.Idle, updatedAt: '2026-01-02T03:05:00.000Z' }] };
		await h.refresh();
		statuses.push(h.items()[0].status);
		h.state.result = { kind: 'complete', sessions: [discovered] };
		await h.refresh();
		statuses.push(h.items()[0].status);
		assert.deepStrictEqual(statuses, [ChatSessionStatus.NeedsInput, ChatSessionStatus.Completed, ChatSessionStatus.Completed]);
	});

	test('discovery with no activity does not manufacture completion', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.result = { kind: 'complete', sessions: [{ ...discovered, status: undefined, updatedAt: '2026-01-02T03:05:00.000Z' }] };
		await h.refresh();
		assert.deepStrictEqual(h.items().map(item => item.status), [ChatSessionStatus.NeedsInput]);
	});

	test('a later discovery scan cannot replace the last host status after disconnection', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		h.state.hostSessions = [{ ...h.state.hostSessions[0], status: SessionStatus.Idle }];
		await h.contribution.activate();
		await h.whenConnected;
		await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None);
		const before = h.items()[0].status;
		h.state.connected = false;
		h.connectionsChanged.fire();
		h.state.result = { kind: 'complete', sessions: [{ ...discovered, updatedAt: '2026-01-02T03:05:00.000Z' }] };
		await h.refresh();
		assert.deepStrictEqual({ before, after: h.items()[0].status }, {
			before: ChatSessionStatus.Completed,
			after: ChatSessionStatus.Completed,
		});
	});

	test('retries startup discovery when the authentication provider becomes available', async () => {
		let available = false;
		const h = createHarness(store, {
			listSessions: async () => available ? { kind: 'complete', sessions: [discovered] } : { kind: 'failed', reason: 'Authentication not ready' },
		});
		await h.refresh();
		const before = h.items().length;
		available = true;
		h.accountChanged.fire(h.state.accountKey);
		await h.refresh();
		assert.deepStrictEqual({ before, after: h.items().map(item => item.label) }, { before: 0, after: [discovered.name] });
	});

	test('opens the original live session and reconciles host updates under the same identity', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		const activated = await h.contribution.activate();
		await h.whenConnected;
		await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None);
		h.notifications.fire({ type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: backendSession.toString(), changes: { title: 'Updated remotely', status: SessionStatus.InProgress } });
		assert.deepStrictEqual({
			activated,
			connected: h.calls.connected,
			created: h.calls.created,
			items: h.items().map(item => [item.resource.toString(), item.label, item.status]),
		}, {
			activated: true,
			connected: [{ environmentId: discovered.environmentId, sessionId: discovered.sessionId, name: discovered.name }],
			created: 0,
			items: [[resource.toString(), 'Updated remotely', ChatSessionStatus.InProgress]],
		});
	});

	test('opens original offline history for drafting without waking or replacing the sandbox', async () => {
		const h = createHarness(store);
		await h.refresh();
		await h.contribution.activate();
		const session = store.add(await h.contentProviders.get(sessionType)!.provideChatSessionContent(resource, CancellationToken.None));
		assert.deepStrictEqual({
			resource: session.sessionResource.toString(),
			title: session.title,
			readOnly: session.isReadOnly?.get(),
			blocked: session.isInputBlocked?.get(),
			requests: session.history.filter(item => item.type === 'request').map(item => item.prompt),
			history: h.calls.history,
			connected: h.calls.connected,
			created: h.calls.created,
		}, {
			resource: resource.toString(), title: discovered.name, readOnly: true, blocked: true,
			requests: ['Original request'], history: [discovered.taskId], connected: [], created: 0,
		});
	});

	test('waits for authentication before adopting host read flags and preserves task archive state', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		h.state.completeAuthentication = false;
		h.state.hostSessions = [{ ...h.state.hostSessions[0], summary: 'Host title', status: SessionStatus.Idle | SessionStatus.IsRead | SessionStatus.IsArchived }];
		await h.contribution.activate();
		await h.whenConnected;
		await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None);
		const before = h.items().map(item => [item.label, item.isRead, item.archived]);
		h.authenticationPending.set(false, undefined);
		await h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!.refresh(CancellationToken.None);
		assert.deepStrictEqual({ before, after: h.items().map(item => [item.label, item.isRead, item.archived]) }, {
			before: [[discovered.name, undefined, false]],
			after: [['Host title', true, false]],
		});
	});

	test('publishes unknown read flags on disconnect without changing task archive state or activity', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		h.state.hostSessions = [{ ...h.state.hostSessions[0], status: SessionStatus.InputNeeded | SessionStatus.IsRead | SessionStatus.IsArchived }];
		await h.contribution.activate();
		await h.whenConnected;
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		await controller.refresh(CancellationToken.None);
		const before = controller.items.map(item => [item.resource.toString(), item.status, item.isRead, item.archived]);
		const deltas: IChatSessionItemsDelta[] = [];
		store.add(controller.onDidChangeChatSessionItems(delta => deltas.push(delta)));

		h.state.connected = false;
		h.connectionsChanged.fire();
		h.connectionsChanged.fire();

		assert.deepStrictEqual({
			before,
			deltas: deltas.map(delta => ({
				items: delta.addedOrUpdated?.map(item => [item.resource.toString(), item.status, item.isRead, item.archived]),
				removed: delta.removed,
			})),
			items: controller.items.map(item => [item.resource.toString(), item.status, item.isRead, item.archived]),
		}, {
			before: [[resource.toString(), ChatSessionStatus.NeedsInput, true, false]],
			deltas: [{
				items: [[resource.toString(), ChatSessionStatus.NeedsInput, undefined, false]],
				removed: undefined,
			}],
			items: [[resource.toString(), ChatSessionStatus.NeedsInput, undefined, false]],
		});
	});

	test('publishes host read flags again when connection availability returns without overriding task archive state', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		h.state.hostSessions = [{ ...h.state.hostSessions[0], status: SessionStatus.Idle | SessionStatus.IsRead | SessionStatus.IsArchived }];
		await h.contribution.activate();
		await h.whenConnected;
		const controller = h.controllers.get(CLOUD_SANDBOX_TASK_SCHEME)!;
		await controller.refresh(CancellationToken.None);
		h.state.connected = false;
		h.connectionsChanged.fire();
		h.authenticationPending.set(true, undefined);
		const deltas: IChatSessionItemsDelta[] = [];
		store.add(controller.onDidChangeChatSessionItems(delta => deltas.push(delta)));

		h.state.connected = true;
		h.connectionsChanged.fire();

		assert.deepStrictEqual(deltas.map(delta => delta.addedOrUpdated?.map(item => [item.isRead, item.archived])), [[[true, false]]]);
	});

	test('falls back to original history after a failed live connection, without creating a replacement', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.online = true;
		h.state.connectError = new Error('Connection unavailable');
		const activated = await h.contribution.activate();
		const session = store.add(await h.contentProviders.get(sessionType)!.provideChatSessionContent(resource, CancellationToken.None));
		assert.deepStrictEqual({
			activated, resource: session.sessionResource.toString(), readOnly: session.isReadOnly?.get(),
			history: h.calls.history, created: h.calls.created,
		}, { activated: true, resource: resource.toString(), readOnly: true, history: [discovered.taskId], created: 0 });
	});

	test('shares authentication readiness only while its environment has an owner', () => {
		const authenticationService = new RemoteAgentHostAuthenticationService();
		const connection = store.add(authenticationService.acquire(address));
		const provider = store.add(authenticationService.acquire(address));
		connection.object.set(false, undefined);
		connection.dispose();
		const retained = provider.object.get();
		provider.dispose();
		const next = store.add(authenticationService.acquire(address));
		assert.deepStrictEqual({ retained, next: next.object.get() }, { retained: false, next: true });
	});

	test('keeps discovered entries after incomplete or failed scans and removes them after a complete scan', async () => {
		const h = createHarness(store);
		await h.refresh();
		const counts: number[] = [];
		for (const result of [
			{ kind: 'partial', sessions: [] },
			{ kind: 'failed', reason: 'temporarily unavailable' },
			{ kind: 'complete', sessions: [] },
		] satisfies ICloudSandboxDiscoveryResult[]) {
			h.state.result = result;
			await h.refresh();
			counts.push(h.items().length);
		}
		assert.deepStrictEqual({ counts, policies: h.policies, removed: h.calls.removed }, { counts: [1, 1, 0], policies: [], removed: [address] });
	});

	for (const setting of [RemoteAgentHostsEnabledSettingId]) {
		test(`tears down discovery, content, and routing when ${setting} is disabled`, async () => {
			const h = createHarness(store);
			await h.refresh();
			await h.contribution.activate();
			await h.setEnabled(setting, false);
			assert.deepStrictEqual({
				items: h.items(), controllers: h.controllers.size, content: h.contentProviders.size,
				contributions: h.contributions.size, policies: h.policies, removed: h.calls.removed,
			}, { items: [], controllers: 0, content: 0, contributions: 0, policies: [], removed: [address] });
		});
	}

	test('does not expose sandboxes when AI features are hidden', async () => {
		const h = createHarness(store);
		await h.refresh();
		h.state.hidden = true;
		h.sentimentChanged.fire();
		await h.refresh();
		assert.deepStrictEqual({ items: h.items(), controllers: h.controllers.size, contributions: h.contributions.size }, { items: [], controllers: 0, contributions: 0 });
	});

	test('does not commit a discovery response after the feature is disabled', async () => {
		const pending = new DeferredPromise<ICloudSandboxDiscoveryResult>();
		const h = createHarness(store, { listSessions: () => pending.p });
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, false);
		await pending.complete({ kind: 'complete', sessions: [discovered] });
		await h.refresh();
		assert.deepStrictEqual({ items: h.items(), controllers: h.controllers.size, policies: h.policies }, { items: [], controllers: 0, policies: [] });
	});

	test('can enable discovery without reloading the Editor Window', async () => {
		const h = createHarness(store, { enabled: false });
		await h.refresh();
		const before = { discovered: h.calls.discovered, controllers: h.controllers.size };
		await h.setEnabled(RemoteAgentHostsEnabledSettingId, true);
		await h.refresh();
		assert.deepStrictEqual({ before, after: h.items().map(item => item.label) }, { before: { discovered: 0, controllers: 0 }, after: [discovered.name] });
	});

	test('uses the Cloud provider filter while retaining connection-specific routing', async () => {
		const h = createHarness(store);
		await h.refresh();
		const storage = store.add(new InMemoryStorageService());
		const localChatAvailability = store.add(new LocalChatAvailabilityService());
		// No sessions, so no worktrees to filter by
		const emptyAgentSessions = upcastPartial<IAgentSessionsService>({ model: upcastPartial<IAgentSessionsService['model']>({ sessions: [], onDidChangeSessions: Event.None }) });
		const cloud = store.add(new AgentSessionsFilter({ allowedProviders: [AgentSessionProviders.Cloud] }, h.chatSessionsService, storage, emptyAgentSessions, upcastPartial<IUriIdentityService>({ extUri: extUriBiasedIgnorePathCase }), localChatAvailability));
		const local = store.add(new AgentSessionsFilter({ allowedProviders: [AgentSessionProviders.Local] }, h.chatSessionsService, storage, emptyAgentSessions, upcastPartial<IUriIdentityService>({ extUri: extUriBiasedIgnorePathCase }), localChatAvailability));
		const session = upcastPartial<IAgentSession>({ providerType: sessionType, status: ChatSessionStatus.NeedsInput });
		assert.deepStrictEqual({ cloud: cloud.exclude(session), local: local.exclude(session), resource: h.items()[0].resource.toString() }, { cloud: false, local: true, resource: resource.toString() });
	});
});
