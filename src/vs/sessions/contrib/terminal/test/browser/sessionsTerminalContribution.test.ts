/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, IReader, ISettableObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { IAgentHostTerminalCreateOptions, IAgentHostTerminalProfileInfo, IAgentHostTerminalService } from '../../../../../workbench/contrib/terminal/browser/agentHostTerminalService.js';
import { ITerminalProfileService, TERMINAL_VIEW_ID, TerminalCommandId } from '../../../../../workbench/contrib/terminal/common/terminal.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IAgentHostSessionsProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { buildAgentHostSessionWorkspace } from '../../../../../workbench/contrib/sessions/common/agentHostSessionWorkspace.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService, ILogService } from '../../../../../platform/log/common/log.js';
import { ITerminalGroup, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { ITerminalCapabilityStore, ICommandDetectionCapability, TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { TerminalLocation } from '../../../../../platform/terminal/common/terminal.js';
import { toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentSessionProviders } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentSessions.js';
import { ChatInteractivity, IChat, ISession, ISessionWorkspace, SessionRemoteConnectionFailureReason, SessionRemoteConnectionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { SessionsTerminalContribution } from '../../browser/sessionsTerminalContribution.js';
import { TestPathService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { IPathService } from '../../../../../workbench/services/path/common/pathService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ContextKeyExpression, ContextKeyValue, IContext, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { SESSIONS_LAYOUT_SCOPE_SETTING } from '../../../../common/chatLayout.js';
import { isIMenuItem, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ActivePanelContext, IsAuxiliaryWindowContext, LayoutModeContext, PanelVisibleContext } from '../../../../../workbench/common/contextkeys.js';
import { TerminalContextKeys } from '../../../../../workbench/contrib/terminal/common/terminalContextKey.js';
import { Menus, SessionActivityBarGroup } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import '../../../../browser/layoutActions.js';
import { CustomViewVisibleContext } from '../../../../common/agentsWindowContextKeys.js';
import { SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ITestSessionWithChat, sessionHostServiceOf } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ICustomViewDescriptor, ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';

const HOME_DIR = URI.file('/home/user');

class TestLogService extends NullLogService {
	readonly infos: string[] = [];
	readonly traces: string[] = [];

	override info(message: string, ...args: unknown[]): void {
		this.infos.push([message, ...args].join(' '));
	}

	override trace(message: string, ...args: unknown[]): void {
		this.traces.push([message, ...args].join(' '));
	}
}

type TestTerminalInstance = ITerminalInstance & {
	_testCommandHistory: { timestamp: number }[];
	_testSetDisposed(disposed: boolean): void;
	_testSetInitialCwdBarrier(barrier: Promise<void> | undefined): void;
	_testSetShellLaunchConfig(shellLaunchConfig: ITerminalInstance['shellLaunchConfig']): void;
	/** Makes the process start: its cwd stays unknown, as `''`, until it is ready. */
	_testSetProcessStarting(): DeferredPromise<void>;
};

type TestActiveSession = ITestSessionWithChat & {
	activeChat: ReturnType<typeof observableValue<IChat>>;
	loading: ReturnType<typeof observableValue<boolean>>;
	isArchived: ReturnType<typeof observableValue<boolean>>;
	worktreePending: ReturnType<typeof observableValue<boolean>>;
	remoteConnectionStatus?: ReturnType<typeof observableValue<SessionRemoteConnectionStatus>>;
};

function makeAgentSession(opts: {
	repository?: URI;
	worktree?: URI;
	providerType?: string;
	isArchived?: boolean;
	loading?: boolean;
	worktreePending?: boolean;
	sessionId?: string;
	providerId?: string;
	remoteConnectionStatus?: SessionRemoteConnectionStatus;
}): TestActiveSession {
	const folder = opts.repository || opts.worktree ? {
		root: opts.repository ?? opts.worktree!,
		workingDirectory: opts.worktree ?? opts.repository!,
		name: 'test',
		description: undefined,
		gitRepository: { uri: opts.repository ?? opts.worktree!, workTreeUri: opts.worktree, baseBranchName: undefined, gitHubInfo: constObservable(undefined) },
	} : undefined;
	const workspace = observableValue('test.workspace', folder
		? {
			uri: folder.root,
			label: 'test',
			icon: Codicon.repo,
			folders: [folder],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false
		} satisfies ISessionWorkspace
		: undefined);
	const chat = {
		resource: URI.parse('file:///session'),
		createdAt: new Date(),
		workspace,
		title: observableValue('test.title', 'Test Session'),
		updatedAt: observableValue('test.updatedAt', new Date()),
		status: observableValue('test.status', 0),
		changes: observableValue('test.changes', []),
		changesets: constObservable([]),
		modelId: observableValue('test.modelId', undefined),
		modelSource: observableValue('test.modelSource', undefined),
		mode: observableValue('test.mode', undefined),
		isArchived: observableValue<boolean>('test.isArchived', opts.isArchived ?? false),
		isRead: observableValue('test.isRead', true),
		interactivity: observableValue('test.interactivity', ChatInteractivity.Full),
		checkpoints: observableValue('test.checkpoints', undefined),
		lastTurnEnd: observableValue('test.lastTurnEnd', undefined),
		description: observableValue('test.description', undefined),
	} satisfies IChat;
	const session = {
		sessionId: opts.sessionId ?? 'test:session',
		resource: chat.resource,
		providerId: opts.providerId ?? 'test',
		sessionType: opts.providerType ?? AgentSessionProviders.Local,
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.copilot,
		createdAt: chat.createdAt,
		workspace,
		title: chat.title,
		updatedAt: constObservable(chat.updatedAt.get() ?? chat.createdAt),
		status: chat.status,
		modelId: chat.modelId,
		mode: chat.mode,
		loading: observableValue('test.loading', opts.loading ?? false),
		worktreePending: observableValue('test.worktreePending', opts.worktreePending ?? false),
		...(opts.remoteConnectionStatus ? { remoteConnectionStatus: observableValue('test.remoteConnectionStatus', opts.remoteConnectionStatus) } : {}),
		isArchived: chat.isArchived,
		isRead: chat.isRead,
		lastTurnEnd: chat.lastTurnEnd,
		description: chat.description,
		chats: observableValue('test.chats', [chat]),
		activeChat: observableValue('test.activeChat', chat),
		mainChat: constObservable(chat),
		capabilities: constObservable({ supportsMultipleChats: false }),
		isCreated: observableValue('test.isCreated', true),
		sticky: observableValue('test.sticky', false),
		openChats: observableValue('test.openChats', [chat]),
		closedChats: constObservable([]),
		lastClosedChat: undefined,
		visibleChatTabs: constObservable([chat]),
		shouldShowChatTabs: constObservable(false),
	} satisfies TestActiveSession;
	return session;
}

function makeNonAgentSession(opts: { repository?: URI; worktree?: URI; providerType?: string; sessionId?: string }): ITestSessionWithChat {
	const folder = opts.repository || opts.worktree ? {
		root: opts.repository ?? opts.worktree!,
		workingDirectory: opts.worktree ?? opts.repository!,
		name: 'test',
		description: undefined,
		gitRepository: { uri: opts.repository ?? opts.worktree!, workTreeUri: opts.worktree, baseBranchName: undefined, gitHubInfo: constObservable(undefined) },
	} : undefined;
	const workspace = observableValue('test.workspace', folder
		? {
			uri: folder.root,
			label: 'test',
			icon: Codicon.repo,
			folders: [folder],
			requiresWorkspaceTrust: false,
		} as ISessionWorkspace : undefined);
	const chat: IChat = {
		resource: URI.parse('file:///session'),
		createdAt: new Date(),
		workspace,
		title: observableValue('test.title', 'Test Session'),
		updatedAt: observableValue('test.updatedAt', new Date()),
		status: observableValue('test.status', 0),
		changes: observableValue('test.changes', []),
		changesets: constObservable([]),
		modelId: observableValue('test.modelId', undefined),
		modelSource: observableValue('test.modelSource', undefined),
		mode: observableValue('test.mode', undefined),
		isArchived: observableValue('test.isArchived', false),
		isRead: observableValue('test.isRead', true),
		interactivity: observableValue('test.interactivity', ChatInteractivity.Full),
		checkpoints: observableValue('test.checkpoints', undefined),
		lastTurnEnd: observableValue('test.lastTurnEnd', undefined),
		description: observableValue('test.description', undefined),
	} satisfies IChat;
	const session = {
		sessionId: opts.sessionId ?? 'test:non-agent',
		resource: chat.resource,
		providerId: 'test',
		sessionType: opts.providerType ?? AgentSessionProviders.Local,
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.copilot,
		createdAt: chat.createdAt,
		workspace,
		title: chat.title,
		updatedAt: constObservable(chat.updatedAt.get() ?? chat.createdAt),
		status: chat.status,
		modelId: chat.modelId,
		mode: chat.mode,
		loading: observableValue('test.loading', false),
		isArchived: chat.isArchived,
		isRead: chat.isRead,
		lastTurnEnd: chat.lastTurnEnd,
		description: chat.description,
		chats: observableValue('test.chats', [chat]),
		activeChat: observableValue('test.activeChat', chat),
		mainChat: constObservable(chat),
		capabilities: constObservable({ supportsMultipleChats: false }),
		isCreated: observableValue('test.isCreated', true),
		sticky: observableValue('test.sticky', false),
		openChats: observableValue('test.openChats', [chat]),
		closedChats: constObservable([]),
		lastClosedChat: undefined,
		visibleChatTabs: constObservable([chat]),
		shouldShowChatTabs: constObservable(false),
	} satisfies ITestSessionWithChat;
	return session;
}

function makeTerminalInstance(id: number, cwd: string): TestTerminalInstance {
	const commandHistory: { timestamp: number }[] = [];
	let isDisposed = false;
	let initialCwdBarrier: Promise<void> | undefined;
	let processReady = Promise.resolve();
	let processStarting = false;
	let shellLaunchConfig: ITerminalInstance['shellLaunchConfig'] = {} as ITerminalInstance['shellLaunchConfig'];
	const capabilities = {
		get(cap: TerminalCapability) {
			if (cap === TerminalCapability.CommandDetection && commandHistory.length > 0) {
				return { commands: commandHistory } as unknown as ICommandDetectionCapability;
			}
			return undefined;
		}
	} as ITerminalCapabilityStore;

	return {
		instanceId: id,
		get isDisposed() { return isDisposed; },
		get shellLaunchConfig() { return shellLaunchConfig; },
		get processReady() { return processReady; },
		target: TerminalLocation.Panel,
		onDisposed: Event.None,
		onExit: Event.None,
		async getInitialCwd() {
			await initialCwdBarrier;
			return processStarting ? '' : cwd;
		},
		capabilities,
		_testCommandHistory: commandHistory,
		_testSetDisposed(disposed: boolean) {
			isDisposed = disposed;
		},
		_testSetInitialCwdBarrier(barrier: Promise<void> | undefined) {
			initialCwdBarrier = barrier;
		},
		_testSetShellLaunchConfig(value: ITerminalInstance['shellLaunchConfig']) {
			shellLaunchConfig = value;
		},
		_testSetProcessStarting() {
			const ready = new DeferredPromise<void>();
			processStarting = true;
			processReady = ready.p.then(() => { processStarting = false; });
			return ready;
		},
	} as unknown as TestTerminalInstance;
}

function addCommandToInstance(instance: ITerminalInstance, timestamp: number): void {
	(instance as TestTerminalInstance)._testCommandHistory.push({ timestamp });
}

suite('SessionsTerminalContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let contribution: SessionsTerminalContribution;
	let activeSessionObs: ReturnType<typeof observableValue<ITestSessionWithChat | undefined>>;
	let onDidChangeSessions: Emitter<ISessionsChangeEvent>;
	let onDidReplaceSession: Emitter<{ readonly from: ISession; readonly to: ISession }>;
	let onDidReplaceNewDraftSession: Emitter<{ readonly from: ISession; readonly to: ISession }>;
	let onDidDiscardNewSession: Emitter<ISession>;
	let onDidCreateInstance: Emitter<ITerminalInstance>;
	let onDidDisposeInstance: Emitter<ITerminalInstance>;

	let createdTerminals: { cwd: URI }[];
	let agentHostTerminalAddresses: string[];
	/** The agent host each agent host terminal runs on, keyed by instance id. */
	let agentHostTerminalAddressById: Map<number, string>;
	/** The cwd each agent host terminal was created to start in, keyed by instance id. */
	let agentHostTerminalRequestedCwdById: Map<number, URI>;
	let agentHostProfilesAvailable: boolean;
	let terminalCreationBarriers: Map<string, DeferredPromise<void>>;
	let terminalCreationStarted: string[];
	let activeInstanceSet: number[];
	let activeInstanceId: number | undefined;
	let focusCalls: number;
	let disposedInstances: ITerminalInstance[];
	let nextInstanceId: number;
	let terminalInstances: Map<number, ITerminalInstance>;
	let backgroundedInstances: Set<number>;
	let moveToBackgroundCalls: number[];
	let showBackgroundCalls: number[];
	/** Show and hide calls in order, as `show:<id>` and `hide:<id>`. */
	let visibilityOperations: string[];
	let disposeOnCreatePaths: Set<string>;
	let defaultCwdCalls: (URI | undefined)[];
	let localDefaultCwdCalls: (Promise<URI> | undefined)[];
	let vetoSafeDispose: boolean;
	let safeDisposeBarrier: DeferredPromise<void> | undefined;
	let logService: TestLogService;
	let allSessions: ISession[];
	let sessionProviders: Map<string, ISessionsProvider>;
	let instantiationService: TestInstantiationService;
	let cwdExists: (uri: URI) => boolean | Promise<boolean>;
	let activeCustomViewObs: ISettableObservable<ICustomViewDescriptor | undefined, void>;
	let terminalViewVisible: boolean;
	let terminalGroupCount: number;
	let viewVisibilityEmitter: Emitter<{ id: string; visible: boolean }>;
	let partVisibilityEmitter: Emitter<IPartVisibilityChangeEvent>;
	let panelVisible: boolean;

	setup(() => {
		createdTerminals = [];
		agentHostTerminalAddresses = [];
		agentHostTerminalAddressById = new Map();
		agentHostTerminalRequestedCwdById = new Map();
		agentHostProfilesAvailable = true;
		terminalCreationBarriers = new Map();
		terminalCreationStarted = [];
		activeInstanceSet = [];
		activeInstanceId = undefined;
		focusCalls = 0;
		disposedInstances = [];
		nextInstanceId = 1;
		terminalInstances = new Map();
		backgroundedInstances = new Set();
		moveToBackgroundCalls = [];
		showBackgroundCalls = [];
		visibilityOperations = [];
		disposeOnCreatePaths = new Set();
		defaultCwdCalls = [];
		localDefaultCwdCalls = [];
		vetoSafeDispose = false;
		safeDisposeBarrier = undefined;
		logService = new TestLogService();
		allSessions = [];
		sessionProviders = new Map();

		instantiationService = store.add(new TestInstantiationService());

		activeSessionObs = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		onDidReplaceSession = store.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		onDidReplaceNewDraftSession = store.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		onDidDiscardNewSession = store.add(new Emitter<ISession>());
		onDidCreateInstance = store.add(new Emitter<ITerminalInstance>());
		onDidDisposeInstance = store.add(new Emitter<ITerminalInstance>());

		instantiationService.stub(ILogService, logService);

		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = onDidChangeSessions.event;
			override readonly onDidReplaceSession = onDidReplaceSession.event;
			override readonly onDidReplaceNewDraftSession = onDidReplaceNewDraftSession.event;
			override readonly onDidDiscardNewSession = onDidDiscardNewSession.event;
			override getSessions(): ISession[] { return [...allSessions]; }
		});
		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = activeSessionObs;
		});
		instantiationService.stub(ISessionHostService, sessionHostServiceOf(store, { mainWindowActiveSession: activeSessionObs, gridShown: constObservable([]), windowSessions: constObservable([]) }));
		activeCustomViewObs = observableValue<ICustomViewDescriptor | undefined>('activeCustomView', undefined);
		instantiationService.stub(ICustomViewService, new class extends mock<ICustomViewService>() {
			override readonly activeCustomView = activeCustomViewObs;
			override readonly activeCustomViewOpen = activeCustomViewObs.map(descriptor => descriptor ? { descriptor, source: 'explicit' as const } : undefined);
		});

		instantiationService.stub(ITerminalService, new class extends mock<ITerminalService>() {
			override onDidCreateInstance = onDidCreateInstance.event;
			override onDidDisposeInstance = onDidDisposeInstance.event;
			override get instances(): readonly ITerminalInstance[] {
				return [...terminalInstances.values()];
			}
			override get foregroundInstances(): readonly ITerminalInstance[] {
				return [...terminalInstances.values()].filter(i => !backgroundedInstances.has(i.instanceId));
			}
			override get activeInstance(): ITerminalInstance | undefined {
				return activeInstanceId !== undefined ? terminalInstances.get(activeInstanceId) : undefined;
			}
			override setPanelDefaultCwd(cwd: Promise<URI> | undefined): void {
				localDefaultCwdCalls.push(cwd);
			}
			override getPanelDefaultCwd(): Promise<URI> | undefined {
				return localDefaultCwdCalls.at(-1);
			}
			override async createTerminal(opts?: any): Promise<ITerminalInstance> {
				const cwdUri: URI | undefined = opts?.config?.cwd;
				const cwdStr = cwdUri?.fsPath ?? '';
				terminalCreationStarted.push(cwdStr);
				await terminalCreationBarriers.get(cwdStr)?.p;
				const id = nextInstanceId++;
				const instance = makeTerminalInstance(id, cwdStr);
				createdTerminals.push({ cwd: opts?.config?.cwd });
				terminalInstances.set(id, instance);
				if (disposeOnCreatePaths.has(cwdStr)) {
					instance._testSetDisposed(true);
					terminalInstances.delete(id);
				}
				return instance;
			}
			override getInstanceFromId(id: number): ITerminalInstance | undefined {
				return terminalInstances.get(id);
			}
			override setActiveInstance(instance: ITerminalInstance): void {
				activeInstanceSet.push(instance.instanceId);
				activeInstanceId = instance.instanceId;
			}
			override async focusActiveInstance(): Promise<void> {
				focusCalls++;
			}
			override async safeDisposeTerminal(instance: ITerminalInstance): Promise<void> {
				await safeDisposeBarrier?.p;
				if (vetoSafeDispose) {
					return;
				}
				disposedInstances.push(instance);
				(instance as TestTerminalInstance)._testSetDisposed(true);
				terminalInstances.delete(instance.instanceId);
				backgroundedInstances.delete(instance.instanceId);
				if (activeInstanceId === instance.instanceId) {
					activeInstanceId = undefined;
				}
			}
			override moveToBackground(instance: ITerminalInstance): void {
				backgroundedInstances.add(instance.instanceId);
				moveToBackgroundCalls.push(instance.instanceId);
				visibilityOperations.push(`hide:${instance.instanceId}`);
			}
			override async showBackgroundTerminal(instance: ITerminalInstance): Promise<void> {
				backgroundedInstances.delete(instance.instanceId);
				showBackgroundCalls.push(instance.instanceId);
				visibilityOperations.push(`show:${instance.instanceId}`);
			}
		});

		instantiationService.stub(IPathService, new TestPathService(HOME_DIR));

		cwdExists = () => true;
		instantiationService.stub(IFileService, new class extends mock<IFileService>() {
			override async exists(resource: URI): Promise<boolean> { return cwdExists(resource); }
		});

		instantiationService.stub(IAgentHostTerminalService, new class extends mock<IAgentHostTerminalService>() {
			override readonly profiles = constObservable<never[]>([]);
			override getProfileForConnection(address: string): IAgentHostTerminalProfileInfo | undefined {
				return agentHostProfilesAvailable ? { extensionIdentifier: 'vscode.agent-host-terminal', profileId: `agent-host-${address}`, title: address, address } : undefined;
			}
			override setDefaultCwd(cwd: URI | undefined): void { defaultCwdCalls.push(cwd); }
			override async createTerminalForEntry(address: string, options?: IAgentHostTerminalCreateOptions): Promise<ITerminalInstance | undefined> {
				const cwd = typeof options?.cwd === 'string' ? URI.file(options.cwd) : options?.cwd;
				if (!cwd) {
					return undefined;
				}
				const instance = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
				agentHostTerminalAddresses.push(address);
				agentHostTerminalAddressById.set(instance.instanceId, address);
				agentHostTerminalRequestedCwdById.set(instance.instanceId, cwd);
				createdTerminals.push({ cwd });
				terminalInstances.set(instance.instanceId, instance);
				return instance;
			}
			override getAgentHostAddress(instance: ITerminalInstance): string | undefined {
				return agentHostTerminalAddressById.get(instance.instanceId);
			}
			override getRequestedCwd(instance: ITerminalInstance): URI | undefined {
				return agentHostTerminalRequestedCwdById.get(instance.instanceId);
			}
		});

		instantiationService.stub(ITerminalProfileService, new class extends mock<ITerminalProfileService>() {
			override overrideDefaultProfile() { return Disposable.None; }
		});

		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override getProvider<T extends ISessionsProvider>(providerId: string): T | undefined {
				return sessionProviders.get(providerId) as T | undefined;
			}
		});

		instantiationService.stub(IContextKeyService, store.add(new MockContextKeyService()));

		terminalGroupCount = 1;
		instantiationService.stub(ITerminalGroupService, new class extends mock<ITerminalGroupService>() {
			override get groups(): ITerminalGroup[] { return new Array<ITerminalGroup>(terminalGroupCount); }
		});

		terminalViewVisible = true;
		viewVisibilityEmitter = store.add(new Emitter<{ id: string; visible: boolean }>());
		instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
			override isViewVisible(id: string): boolean { return id === TERMINAL_VIEW_ID && terminalViewVisible; }
			override onDidChangeViewVisibility = viewVisibilityEmitter.event;
			override async openView(id: string): Promise<null> {
				if (id === TERMINAL_VIEW_ID && !terminalViewVisible) {
					terminalViewVisible = true;
					// The view reports its visibility after it opened.
					setTimeout(() => viewVisibilityEmitter.fire({ id, visible: true }));
				}
				return null;
			}
		});
		partVisibilityEmitter = store.add(new Emitter<IPartVisibilityChangeEvent>());
		panelVisible = true;
		instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
			override onDidChangePartVisibility = partVisibilityEmitter.event;
			override isVisible(part: Parts): boolean { return part === Parts.PANEL_PART && panelVisible; }
		});

		contribution = store.add(instantiationService.createInstance(SessionsTerminalContribution));
	});

	// --- Background provider: uses worktree/repository path ---

	test('custom views use local home defaults without changing Agent Host defaults', async () => {
		activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
		await tick();

		assert.deepStrictEqual({
			local: (await localDefaultCwdCalls.at(-1))?.toString(),
			agentHost: defaultCwdCalls.at(-1),
		}, {
			local: HOME_DIR.toString(),
			agentHost: undefined,
		});
	});

	test('opening a custom view cancels pending session terminal activation', async () => {
		const worktreeUri = URI.file('/worktree');
		const existsStarted = new DeferredPromise<void>();
		const existsBarrier = new DeferredPromise<void>();
		cwdExists = async uri => {
			if (uri.toString() === worktreeUri.toString()) {
				existsStarted.complete();
				await existsBarrier.p;
			}
			return true;
		};
		activeSessionObs.set(makeAgentSession({ worktree: worktreeUri, providerType: AgentSessionProviders.Local }), undefined);
		await existsStarted.p;

		activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
		existsBarrier.complete();
		await tick();

		assert.deepStrictEqual({
			created: createdTerminals.length,
			localDefault: (await localDefaultCwdCalls.at(-1))?.toString(),
		}, {
			created: 0,
			localDefault: HOME_DIR.toString(),
		});
	});

	/** Shows the terminal view, as the Panel commands and keybindings do. */
	function showTerminalView(empty: boolean): void {
		terminalViewVisible = true;
		terminalGroupCount = empty ? 0 : 1;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
	}

	function hideTerminalView(): void {
		terminalViewVisible = false;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: false });
	}

	/** Shows the panel over a terminal view that stayed visible while a custom view hid the panel. */
	function showPanelOverVisibleTerminalView(): void {
		terminalViewVisible = true;
		partVisibilityEmitter.fire({ partId: Parts.PANEL_PART, visible: true });
	}

	/** A terminal the terminal view or the user creates in the panel. */
	function createPanelTerminal(): TestTerminalInstance {
		const instance = makeTerminalInstance(nextInstanceId++, HOME_DIR.fsPath);
		terminalInstances.set(instance.instanceId, instance);
		onDidCreateInstance.fire(instance);
		return instance;
	}

	test('opening and closing a custom view without showing its terminal view leaves the panel terminals alone', async () => {
		activeSessionObs.set(makeAgentSession({ worktree: HOME_DIR, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		visibilityOperations.length = 0;

		activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
		await tick();
		activeCustomViewObs.set(undefined, undefined);
		await tick();

		assert.deepStrictEqual({ operations: visibilityOperations, created: createdTerminals.length }, { operations: [], created: 1 });
	});

	test('the session panel showing again while a custom view closes leaves the session terminals alone', async () => {
		activeSessionObs.set(makeAgentSession({ worktree: HOME_DIR, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
		await tick();
		visibilityOperations.length = 0;

		// The workbench restores the session's panel before this contribution's autorun sees the custom view close.
		transaction(tx => {
			activeCustomViewObs.set(undefined, tx);
			partVisibilityEmitter.fire({ partId: Parts.PANEL_PART, visible: true });
		});
		await tick();

		assert.deepStrictEqual({ operations: visibilityOperations, created: createdTerminals.length }, { operations: [], created: 1 });
	});

	for (const [opensEmpty, viewStayedVisible] of [[false, false], [true, false], [false, true]]) {
		const shown = viewStayedVisible ? 'showing the panel over a terminal view that stayed visible' : `showing the terminal view ${opensEmpty ? 'empty' : 'with session terminals'}`;
		test(`${shown} in a custom view gives it its own terminal and leaves the hidden session alone`, async () => {
			terminalViewVisible = false;
			activeSessionObs.set(makeAgentSession({ worktree: URI.file('/worktree'), providerType: AgentSessionProviders.Background }), undefined);
			await tick();
			const sessionTerminal = opensEmpty ? undefined : makeTerminalInstance(nextInstanceId++, URI.file('/worktree').fsPath);
			if (sessionTerminal) {
				terminalInstances.set(sessionTerminal.instanceId, sessionTerminal);
			}
			activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
			await tick();

			if (viewStayedVisible) {
				showPanelOverVisibleTerminalView();
			} else {
				showTerminalView(opensEmpty);
			}
			// The terminal view creates a terminal when it opens empty.
			const viewTerminal = opensEmpty ? createPanelTerminal() : undefined;
			await tick();
			const customTerminal = viewTerminal ?? terminalInstances.get(nextInstanceId - 1)!;
			const whileCovered = {
				created: createdTerminals.map(terminal => terminal.cwd?.fsPath ?? 'default'),
				backgrounded: [...backgroundedInstances],
			};

			activeCustomViewObs.set(undefined, undefined);
			await tick();
			assert.deepStrictEqual({
				whileCovered,
				afterLeaving: {
					created: createdTerminals.map(terminal => terminal.cwd?.fsPath ?? 'default'),
					backgrounded: [...backgroundedInstances],
					localDefault: localDefaultCwdCalls.at(-1),
				},
			}, {
				whileCovered: { created: opensEmpty ? [] : ['default'], backgrounded: sessionTerminal ? [sessionTerminal.instanceId] : [] },
				afterLeaving: {
					created: opensEmpty ? [URI.file('/worktree').fsPath] : ['default'],
					backgrounded: [customTerminal.instanceId],
					localDefault: undefined,
				},
			});
		});
	}

	test('custom-view terminals stay alive but cannot be reused by a session with the same cwd', async () => {
		activeSessionObs.set(makeAgentSession({ worktree: HOME_DIR, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		const sessionTerminal = terminalInstances.get(1)!;
		const automations = upcastPartial<ICustomViewDescriptor>({ id: 'automations' });

		activeCustomViewObs.set(automations, undefined);
		await tick();
		showTerminalView(false);
		await tick();
		const customTerminal = terminalInstances.get(nextInstanceId - 1)!;
		const afterShowing = [...backgroundedInstances];
		activeCustomViewObs.set(undefined, undefined);
		await tick();
		const afterLeaving = [...backgroundedInstances];
		activeCustomViewObs.set(automations, undefined);
		await tick();
		showTerminalView(false);
		await tick();

		assert.deepStrictEqual({
			afterShowing,
			afterLeaving,
			afterReturning: [...backgroundedInstances],
			created: createdTerminals.length,
			disposed: disposedInstances.map(instance => instance.instanceId),
			trackedCustom: contribution.getChatWindowTerminalOwner(customTerminal),
		}, {
			afterShowing: [sessionTerminal.instanceId],
			afterLeaving: [customTerminal.instanceId],
			afterReturning: [sessionTerminal.instanceId],
			created: 2,
			disposed: [],
			trackedCustom: undefined,
		});
	});

	test('leaving a custom view shows the session terminals before hiding its own, so the session panel stays open', async () => {
		activeSessionObs.set(makeAgentSession({ worktree: HOME_DIR, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		const sessionTerminal = terminalInstances.get(1)!;
		activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
		await tick();
		showTerminalView(false);
		await tick();
		const customTerminal = terminalInstances.get(nextInstanceId - 1)!;
		visibilityOperations.length = 0;

		activeCustomViewObs.set(undefined, undefined);

		assert.deepStrictEqual(visibilityOperations.slice(0, 2), [`show:${sessionTerminal.instanceId}`, `hide:${customTerminal.instanceId}`]);
	});

	test('leaving a custom view without other terminals leaves hiding its terminals to the session reconciliation', async () => {
		// The session's terminal is created lazily, once the terminal view shows.
		terminalViewVisible = false;
		activeSessionObs.set(makeAgentSession({ worktree: URI.file('/worktree'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
		await tick();
		showTerminalView(true);
		const customTerminal = createPanelTerminal();
		await tick();
		visibilityOperations.length = 0;

		activeCustomViewObs.set(undefined, undefined);
		const synchronously = [...visibilityOperations];
		await tick();

		assert.deepStrictEqual({ synchronously, afterReconciliation: visibilityOperations, created: createdTerminals.map(terminal => terminal.cwd?.fsPath) }, {
			synchronously: [],
			afterReconciliation: [`hide:${customTerminal.instanceId}`],
			created: [URI.file('/worktree').fsPath],
		});
	});

	for (const terminalViewShowsThem of [false, true]) {
		test(`leaving a custom view whose terminals the session cannot replace hides them ${terminalViewShowsThem ? 'once the terminal view hides' : 'right away'}`, async () => {
			activeSessionObs.set(makeAgentSession({ worktree: URI.file('/worktree'), providerType: AgentSessionProviders.Background, loading: true }), undefined);
			activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
			await tick();
			showTerminalView(true);
			const customTerminal = createPanelTerminal();
			await tick();
			terminalViewVisible = terminalViewShowsThem;
			visibilityOperations.length = 0;

			activeCustomViewObs.set(undefined, undefined);
			await tick();
			const afterLeaving = [...visibilityOperations];
			terminalViewVisible = false;
			viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: false });

			assert.deepStrictEqual({ afterLeaving, afterTerminalViewHides: visibilityOperations }, {
				afterLeaving: terminalViewShowsThem ? [] : [`hide:${customTerminal.instanceId}`],
				afterTerminalViewHides: [`hide:${customTerminal.instanceId}`],
			});
		});
	}

	test('different custom views do not share terminals', async () => {
		const firstView = upcastPartial<ICustomViewDescriptor>({ id: 'first' });
		const secondView = upcastPartial<ICustomViewDescriptor>({ id: 'second' });
		activeCustomViewObs.set(firstView, undefined);
		await tick();
		showTerminalView(true);
		const firstTerminal = createPanelTerminal();
		await tick();
		activeCustomViewObs.set(secondView, undefined);
		await tick();
		showTerminalView(false);
		await tick();
		const secondTerminal = terminalInstances.get(nextInstanceId - 1)!;
		activeCustomViewObs.set(firstView, undefined);
		await tick();
		showTerminalView(false);
		await tick();

		assert.deepStrictEqual({
			active: activeInstanceId,
			backgrounded: [...backgroundedInstances],
			disposed: disposedInstances.map(instance => instance.instanceId),
		}, {
			active: firstTerminal.instanceId,
			backgrounded: [secondTerminal.instanceId],
			disposed: [],
		});
	});

	test('returning to a custom view restores its selected terminal rather than the last created terminal', async () => {
		const view = upcastPartial<ICustomViewDescriptor>({ id: 'automations' });
		activeCustomViewObs.set(view, undefined);
		await tick();
		showTerminalView(true);
		const first = createPanelTerminal();
		const second = createPanelTerminal();
		activeInstanceId = first.instanceId;
		activeCustomViewObs.set(undefined, undefined);
		await tick();
		activeInstanceId = second.instanceId;
		activeCustomViewObs.set(view, undefined);
		await tick();
		showTerminalView(false);
		await tick();

		assert.deepStrictEqual({
			active: activeInstanceId,
			backgrounded: [...backgroundedInstances],
		}, {
			active: first.instanceId,
			backgrounded: [],
		});
	});

	for (const interruption of ['another custom view shows', 'the custom view closes']) {
		test(`a custom view keeps the terminal it was creating when ${interruption}, and shows it once it shows its terminal view again`, async () => {
			activeSessionObs.set(makeAgentSession({ worktree: URI.file('/worktree'), providerType: AgentSessionProviders.Background }), undefined);
			await tick();
			const sessionTerminal = terminalInstances.get(1)!;
			const view = upcastPartial<ICustomViewDescriptor>({ id: 'automations' });
			const creation = new DeferredPromise<void>();
			terminalCreationBarriers.set('', creation);
			activeCustomViewObs.set(view, undefined);
			await tick();
			showTerminalView(false);
			await tick();

			activeCustomViewObs.set(interruption === 'another custom view shows' ? upcastPartial<ICustomViewDescriptor>({ id: 'other' }) : undefined, undefined);
			creation.complete();
			await tick();
			const customTerminal = terminalInstances.get(nextInstanceId - 1)!;
			const whileAway = { backgrounded: [...backgroundedInstances], sessionOwner: contribution.getChatWindowTerminalOwner(customTerminal) };
			activeCustomViewObs.set(view, undefined);
			await tick();
			showTerminalView(false);
			await tick();

			assert.deepStrictEqual({
				whileAway,
				afterReturning: { active: activeInstanceId, backgrounded: [...backgroundedInstances] },
				created: createdTerminals.length,
			}, {
				whileAway: { backgrounded: [customTerminal.instanceId], sessionOwner: undefined },
				afterReturning: { active: customTerminal.instanceId, backgrounded: [sessionTerminal.instanceId] },
				created: 2,
			});
		});
	}

	test('a custom view that left its terminals in the background gets them back instead of another shell when its terminal view opens empty', async () => {
		const view = upcastPartial<ICustomViewDescriptor>({ id: 'automations' });
		activeCustomViewObs.set(view, undefined);
		await tick();
		showTerminalView(true);
		const customTerminal = createPanelTerminal();
		await tick();
		activeCustomViewObs.set(undefined, undefined);
		await tick();
		// The session the custom view covered moved its terminal out of the panel, which left the panel empty.
		backgroundedInstances.add(customTerminal.instanceId);
		activeInstanceId = undefined;

		activeCustomViewObs.set(view, undefined);
		await tick();
		showTerminalView(true);
		const viewShell = createPanelTerminal();
		await tick();

		assert.deepStrictEqual({
			active: activeInstanceId,
			backgrounded: [...backgroundedInstances],
			disposed: disposedInstances.map(instance => instance.instanceId),
		}, {
			active: customTerminal.instanceId,
			backgrounded: [],
			disposed: [viewShell.instanceId],
		});
	});

	test('a custom view whose terminal view already shows when the contribution starts takes over the panel', async () => {
		contribution.dispose();
		const restoredSessionTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree').fsPath);
		restoredSessionTerminal._testSetShellLaunchConfig({ attachPersistentProcess: { id: 1 } } as ITerminalInstance['shellLaunchConfig']);
		const viewShell = makeTerminalInstance(nextInstanceId++, HOME_DIR.fsPath);
		terminalInstances.set(restoredSessionTerminal.instanceId, restoredSessionTerminal);
		terminalInstances.set(viewShell.instanceId, viewShell);
		activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);

		const lateContribution = store.add(instantiationService.createInstance(SessionsTerminalContribution));
		await tick();

		assert.deepStrictEqual({
			active: activeInstanceId,
			backgrounded: [...backgroundedInstances],
			created: createdTerminals.length,
			viewShellOwner: lateContribution.getChatWindowTerminalOwner(viewShell),
		}, {
			active: viewShell.instanceId,
			backgrounded: [restoredSessionTerminal.instanceId],
			created: 0,
			viewShellOwner: undefined,
		});
	});

	test('creates a terminal at the worktree for a background session', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({ worktree: worktreeUri, repository: URI.file('/repo'), providerType: AgentSessionProviders.Background });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, worktreeUri.fsPath);
	});

	test('falls back to repository when worktree is undefined for a background session', async () => {
		const repoUri = URI.file('/repo');
		const session = makeAgentSession({ repository: repoUri, providerType: AgentSessionProviders.Background });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, repoUri.fsPath);
	});

	// --- Terminal view hidden: create terminals lazily ---

	test('does not create terminals for sessions while the terminal view is hidden', async () => {
		terminalViewVisible = false;
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-b', worktree: URI.file('/worktree-b'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		assert.deepStrictEqual(createdTerminals.map(t => t.cwd.fsPath), []);
	});

	test('creates the terminal of the active session when the terminal view becomes visible', async () => {
		terminalViewVisible = false;
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-b', worktree: URI.file('/worktree-b'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();

		assert.deepStrictEqual(createdTerminals.map(t => t.cwd.fsPath), [URI.file('/worktree-b').fsPath]);
	});

	test('adopts the terminal the terminal view creates when it opens empty', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		const session = makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background });
		activeSessionObs.set(session, undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		const viewTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(viewTerminal);
		await tick();

		assert.deepStrictEqual({ created: createdTerminals.map(t => t.cwd.fsPath), backgrounded: [...backgroundedInstances] }, { created: [], backgrounded: [] });
	});

	test('adopts the terminal the terminal view creates before its shell starts', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		const viewTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		const ready = viewTerminal._testSetProcessStarting();
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(viewTerminal);
		await tick();

		assert.deepStrictEqual({ created: createdTerminals.map(t => t.cwd.fsPath), disposed: disposedInstances.map(i => i.instanceId) }, { created: [], disposed: [] });
		ready.complete();
	});

	test('adopts the Agent Host terminal the terminal view creates before its shell starts', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		sessionProviders.set('agenthost-one', { id: 'agenthost-one', remoteAddress: 'ssh-remote+one' } as unknown as ISessionsProvider);
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:host-one', providerId: 'agenthost-one', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		// With the session's Agent Host profile as the default profile, the view creates
		// its terminal through AgentHostTerminalService.createTerminal, on a custom pty.
		const viewTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		viewTerminal._testSetShellLaunchConfig({ customPtyImplementation: () => { throw new Error('not started in this test'); }, name: 'Agent Host', hostLabel: 'one', isRemotePty: true, isFeatureTerminal: false } as ITerminalInstance['shellLaunchConfig']);
		const ready = viewTerminal._testSetProcessStarting();
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		// AgentHostTerminalService knows the terminal's host as soon as the instance exists.
		agentHostTerminalAddressById.set(viewTerminal.instanceId, 'ssh-remote+one');
		onDidCreateInstance.fire(viewTerminal);
		await tick();

		assert.deepStrictEqual({ created: agentHostTerminalAddresses, disposed: disposedInstances.map(i => i.instanceId) }, { created: [], disposed: [] });
		ready.complete();
	});

	test('adopts the terminal the terminal view creates before its terminal group registers it', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		const worktreeUri = URI.file('/remote/worktree');
		sessionProviders.set('agenthost-test', { id: 'agenthost-test', remoteAddress: 'remote-test' } as unknown as ISessionsProvider);
		activeSessionObs.set(makeAgentSession({ providerId: 'agenthost-test', worktree: toAgentHostUri(worktreeUri, 'remote-test'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		const viewTerminal = makeTerminalInstance(nextInstanceId++, worktreeUri.fsPath);
		viewTerminal._testSetShellLaunchConfig({ customPtyImplementation: () => { throw new Error('not started in this test'); }, name: 'Agent Host', hostLabel: 'remote-test', isRemotePty: true, isFeatureTerminal: false } as ITerminalInstance['shellLaunchConfig']);
		agentHostTerminalAddressById.set(viewTerminal.instanceId, 'remote-test');
		// The terminal group fires onDidCreateInstance before it adds the instance to its group,
		// and a remote session's cwd needs no check on disk before the session's terminals are read.
		onDidCreateInstance.fire(viewTerminal);
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		await tick();

		assert.deepStrictEqual({ created: agentHostTerminalAddresses, backgrounded: [...backgroundedInstances] }, { created: [], backgrounded: [] });
	});

	test('does not adopt an Agent Host terminal on another host that is created while the terminal view opens empty', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		sessionProviders.set('agenthost-two', { id: 'agenthost-two', remoteAddress: 'ssh-remote+two' } as unknown as ISessionsProvider);
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:host-two', providerId: 'agenthost-two', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		// The user creates a terminal on another Agent Host while the session's host is the default profile.
		const otherHostTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		otherHostTerminal._testSetShellLaunchConfig({ customPtyImplementation: () => { throw new Error('not started in this test'); }, name: 'Agent Host', hostLabel: 'one', isRemotePty: true, isFeatureTerminal: false } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(otherHostTerminal.instanceId, otherHostTerminal);
		terminalGroupCount = 1;
		agentHostTerminalAddressById.set(otherHostTerminal.instanceId, 'ssh-remote+one');
		onDidCreateInstance.fire(otherHostTerminal);
		await tick();

		assert.deepStrictEqual({ created: agentHostTerminalAddresses, backgrounded: [...backgroundedInstances] }, { created: ['ssh-remote+two'], backgrounded: [otherHostTerminal.instanceId] });
	});

	test('does not adopt a custom pty terminal of an unknown host for a remote session whose host is the default profile', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		sessionProviders.set('agenthost-two', { id: 'agenthost-two', remoteAddress: 'ssh-remote+two' } as unknown as ISessionsProvider);
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:host-two', providerId: 'agenthost-two', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		// A custom pty that no Agent Host created, such as an extension's pseudoterminal, or an
		// Agent Host terminal on host one whose host the view could not tell when it was created.
		const otherTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		otherTerminal._testSetShellLaunchConfig({ customPtyImplementation: () => { throw new Error('not started in this test'); }, name: 'Agent Host', hostLabel: 'one', isRemotePty: true, isFeatureTerminal: false } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(otherTerminal.instanceId, otherTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(otherTerminal);
		await Promise.resolve();
		agentHostTerminalAddressById.set(otherTerminal.instanceId, 'ssh-remote+one');
		await tick();

		assert.deepStrictEqual({ created: agentHostTerminalAddresses, backgrounded: [...backgroundedInstances] }, { created: ['ssh-remote+two'], backgrounded: [otherTerminal.instanceId] });
	});

	test('does not adopt a custom pty terminal the terminal view creates for a local session', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		// The user's default profile is a contributed profile that runs on a custom pty.
		const viewTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		viewTerminal._testSetShellLaunchConfig({ customPtyImplementation: () => { throw new Error('not started in this test'); }, name: 'Contributed', isFeatureTerminal: false } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(viewTerminal);
		await tick();

		assert.deepStrictEqual({ created: createdTerminals.map(t => t.cwd.fsPath), backgrounded: [...backgroundedInstances] }, { created: [URI.file('/worktree-a').fsPath], backgrounded: [viewTerminal.instanceId] });
	});

	test('does not adopt a local terminal the terminal view creates for an Agent Host session without a profile', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		agentHostProfilesAvailable = false;
		sessionProviders.set('agenthost-one', { id: 'agenthost-one', remoteAddress: 'ssh-remote+one' } as unknown as ISessionsProvider);
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:host-one', providerId: 'agenthost-one', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		// Without an Agent Host profile to make the default, the view starts a local shell.
		const viewTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(viewTerminal);
		await tick();

		assert.deepStrictEqual({ created: agentHostTerminalAddresses, backgrounded: [...backgroundedInstances] }, { created: ['ssh-remote+one'], backgrounded: [viewTerminal.instanceId] });
	});

	test('does not create a second terminal when the terminal view is shown again while its terminal starts', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		const viewTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		const ready = viewTerminal._testSetProcessStarting();
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(viewTerminal);
		await tick();
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: false });
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		ready.complete();
		await tick();

		assert.deepStrictEqual({ created: createdTerminals.map(t => t.cwd.fsPath), disposed: disposedInstances.map(i => i.instanceId) }, { created: [], disposed: [] });
	});

	test('adopts the terminal the terminal view creates outside the session cwd', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		const viewTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/configured-cwd').fsPath);
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(viewTerminal);
		await tick();

		// It is the terminal the view shows, for example with `terminal.integrated.cwd` set.
		assert.deepStrictEqual({ created: createdTerminals.map(t => t.cwd.fsPath), disposed: disposedInstances.map(i => i.instanceId) }, { created: [], disposed: [] });
	});

	test('does not take a terminal created elsewhere for the terminal view terminal', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();
		const editorTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/elsewhere').fsPath);
		editorTerminal.target = TerminalLocation.Editor;
		const extensionTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/elsewhere').fsPath);
		extensionTerminal._testSetShellLaunchConfig({ isExtensionOwnedTerminal: true } as ITerminalInstance['shellLaunchConfig']);
		const taskTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/elsewhere').fsPath);
		taskTerminal._testSetShellLaunchConfig({ type: 'Task' } as ITerminalInstance['shellLaunchConfig']);
		for (const unrelated of [editorTerminal, extensionTerminal, taskTerminal]) {
			terminalInstances.set(unrelated.instanceId, unrelated);
			onDidCreateInstance.fire(unrelated);
		}
		await tick();
		const viewTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/worktree-a').fsPath);
		terminalInstances.set(viewTerminal.instanceId, viewTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(viewTerminal);
		await tick();

		// Switching to another session moves only the adopted view terminal to the background.
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-b', worktree: URI.file('/worktree-b'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		assert.deepStrictEqual({ created: createdTerminals.map(t => t.cwd.fsPath), backgrounded: [...backgroundedInstances].includes(viewTerminal.instanceId) }, { created: [URI.file('/worktree-b').fsPath], backgrounded: true });
	});

	test('creates the terminal when the terminal view is shown again after it opened empty without creating one', async () => {
		terminalViewVisible = false;
		terminalGroupCount = 0;
		activeSessionObs.set(makeAgentSession({ sessionId: 'session-a', worktree: URI.file('/worktree-a'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// For example with `terminal.integrated.hideOnStartup`, the view closes again without creating a terminal.
		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		terminalViewVisible = false;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: false });
		await tick();
		const userTerminal = makeTerminalInstance(nextInstanceId++, URI.file('/elsewhere').fsPath);
		terminalInstances.set(userTerminal.instanceId, userTerminal);
		terminalGroupCount = 1;
		onDidCreateInstance.fire(userTerminal);
		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();

		assert.deepStrictEqual(createdTerminals.map(t => t.cwd.fsPath), [URI.file('/worktree-a').fsPath]);
	});

	test('shows the Agent Host terminal of a task that opens the terminal view before its shell starts', async () => {
		terminalViewVisible = false;
		const cwd = URI.file('/worktree-a');
		sessionProviders.set(LOCAL_AGENT_HOST_PROVIDER_ID, { id: LOCAL_AGENT_HOST_PROVIDER_ID } as unknown as ISessionsProvider);
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:local-host', providerId: LOCAL_AGENT_HOST_PROVIDER_ID, worktree: cwd, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// The task runs in a new Agent Host terminal in the session's folder, makes it the active terminal and opens the
		// terminal view, before the host reports the folder the terminal's shell started in.
		const taskTerminal = startAgentHostTaskTerminal(cwd);
		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();

		assert.deepStrictEqual({ created: agentHostTerminalAddresses, backgrounded: [...backgroundedInstances], active: activeInstanceId }, { created: [], backgrounded: [], active: taskTerminal.instanceId });
	});

	test('keeps the Agent Host terminal of a task active when it opens the terminal view of a session with a terminal', async () => {
		const cwd = URI.file('/worktree-a');
		sessionProviders.set(LOCAL_AGENT_HOST_PROVIDER_ID, { id: LOCAL_AGENT_HOST_PROVIDER_ID } as unknown as ISessionsProvider);
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:local-host', providerId: LOCAL_AGENT_HOST_PROVIDER_ID, worktree: cwd, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		const sessionTerminal = terminalInstances.get(activeInstanceId!)!;
		addCommandToInstance(sessionTerminal, 1);
		terminalViewVisible = false;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: false });

		const taskTerminal = startAgentHostTaskTerminal(cwd);
		terminalViewVisible = true;
		viewVisibilityEmitter.fire({ id: TERMINAL_VIEW_ID, visible: true });
		await tick();

		assert.deepStrictEqual({ created: agentHostTerminalAddresses, backgrounded: [...backgroundedInstances], active: activeInstanceId }, { created: ['__local__'], backgrounded: [], active: taskTerminal.instanceId });
	});

	/** A task's new Agent Host terminal in `cwd`, made the active terminal while its shell starts, as `AgentHostSessionTaskRunner` does. */
	function startAgentHostTaskTerminal(cwd: URI): TestTerminalInstance {
		const taskTerminal = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		taskTerminal._testSetShellLaunchConfig({ customPtyImplementation: () => { throw new Error('not started in this test'); }, name: 'Task: build', isFeatureTerminal: false } as ITerminalInstance['shellLaunchConfig']);
		taskTerminal._testSetProcessStarting();
		terminalInstances.set(taskTerminal.instanceId, taskTerminal);
		terminalGroupCount++;
		agentHostTerminalAddressById.set(taskTerminal.instanceId, '__local__');
		agentHostTerminalRequestedCwdById.set(taskTerminal.instanceId, cwd);
		onDidCreateInstance.fire(taskTerminal);
		activeInstanceId = taskTerminal.instanceId;
		return taskTerminal;
	}

	// --- Missing local working directory: defer until it exists ---

	test('does not create a local terminal when the working directory does not exist', async () => {
		const worktreeUri = URI.file('/missing-worktree');
		cwdExists = uri => uri.fsPath !== worktreeUri.fsPath;
		const session = makeAgentSession({ worktree: worktreeUri, providerType: AgentSessionProviders.Local });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 0);
	});

	test('creates the terminal once the missing working directory appears', async () => {
		const worktreeUri = URI.file('/missing-worktree');
		let exists = false;
		cwdExists = uri => uri.fsPath !== worktreeUri.fsPath || exists;
		const session = makeAgentSession({ worktree: worktreeUri, providerType: AgentSessionProviders.Local });
		activeSessionObs.set(session, undefined);
		await tick();
		assert.strictEqual(createdTerminals.length, 0);

		// The worktree is materialized; re-activating the session retries and now
		// finds the directory (the early return never cached the active key).
		exists = true;
		activeSessionObs.set(undefined, undefined);
		await tick();
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, worktreeUri.fsPath);
	});

	test('creates an Agent Host terminal even when the local cwd check would fail', async () => {
		const worktreeUri = toAgentHostUri(URI.file('/missing-worktree'), 'my-server');
		cwdExists = () => false;
		const session = makeAgentSession({ worktree: worktreeUri, providerType: AgentSessionProviders.Local });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
	});

	// --- Workspace-backed sessions: use working directory ---

	test('uses worktree directory for a cloud agent session when workspace exists', async () => {
		const session = makeAgentSession({ worktree: URI.file('/worktree'), repository: URI.file('/repo'), providerType: AgentSessionProviders.Cloud });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, URI.file('/worktree').fsPath);
	});

	test('uses worktree directory for a local agent session when workspace exists', async () => {
		const session = makeAgentSession({ worktree: URI.file('/worktree'), providerType: AgentSessionProviders.Local });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, URI.file('/worktree').fsPath);
	});

	test('preserves vscode-remote working directories for remote workspaces', async () => {
		const cwd = URI.parse('vscode-remote://ssh-remote+host/workspaces/repo');
		activeSessionObs.set(makeAgentSession({ repository: cwd }), undefined);
		await tick();

		assert.deepStrictEqual({
			createdCwds: createdTerminals.map(terminal => terminal.cwd.toString()),
			defaultCwd: defaultCwdCalls.at(-1)?.toString(),
		}, {
			createdCwds: [cwd.toString()],
			defaultCwd: cwd.toString(),
		});
	});

	for (const projectUri of [URI.parse('https://example.com/owner/repo'), URI.parse('repository:/owner/repo')]) {
		test(`waits for a sandbox working directory instead of using its ${projectUri.scheme} project URI`, async () => {
			const address = 'sandbox-host';
			sessionProviders.set('agenthost-sandbox', new class extends mock<ISessionsProvider>() {
				override readonly id = 'agenthost-sandbox';
				readonly remoteAddress = address;
			});
			const project = { uri: projectUri, displayName: 'owner/repo' };
			const workspaceOptions = { requiresWorkspaceTrust: false, fallbackIcon: Codicon.repo };
			const gitHubInfo = constObservable(undefined);
			const workspace = observableValue('sandbox.workspace', buildAgentHostSessionWorkspace(project, undefined, workspaceOptions, gitHubInfo));
			const session = makeAgentSession({
				providerId: 'agenthost-sandbox',
				providerType: AgentSessionProviders.Cloud,
				remoteConnectionStatus: { kind: 'connecting' },
			});
			session.activeChat.set({ ...session.activeChat.get(), workspace }, undefined);
			activeSessionObs.set(session, undefined);
			await tick();
			session.remoteConnectionStatus!.set({ kind: 'connected' }, undefined);
			await tick();

			const beforeResolved = {
				createdCwds: createdTerminals.map(terminal => terminal.cwd.toString()),
				addresses: [...agentHostTerminalAddresses],
				defaultCwd: defaultCwdCalls.at(-1)?.toString(),
			};
			const cwd = URI.file('/workspaces/repo');
			workspace.set(buildAgentHostSessionWorkspace(project, [toAgentHostUri(cwd, address)], workspaceOptions, gitHubInfo), undefined);
			await tick();
			await tick();

			assert.deepStrictEqual({
				beforeResolved,
				createdCwds: createdTerminals.map(terminal => terminal.cwd.toString()),
				addresses: agentHostTerminalAddresses,
				defaultCwd: defaultCwdCalls.at(-1)?.toString(),
			}, {
				beforeResolved: { createdCwds: [], addresses: [], defaultCwd: undefined },
				createdCwds: [cwd.toString()],
				addresses: [address],
				defaultCwd: cwd.toString(),
			});
		});
	}

	for (const mode of ['session-shared', 'chat-shared', 'chat'] as const) {
		test(`${mode} retains the session terminal when sibling chats share a cwd`, async () => {
			contribution.dispose();
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [SESSIONS_LAYOUT_SCOPE_SETTING]: mode }));
			contribution = store.add(instantiationService.createInstance(SessionsTerminalContribution));
			const original = makeAgentSession({ repository: URI.file('/same'), providerType: AgentSessionProviders.Local });
			const main = original.activeChat.get();
			const peer = { ...main, resource: URI.parse('opaque:/peer') };
			const session = { ...original, chats: constObservable([main, peer]) };
			activeSessionObs.set(session, undefined);
			await tick();
			session.activeChat.set(peer, undefined);
			await tick();
			session.activeChat.set(main, undefined);
			await tick();

			assert.deepStrictEqual({
				createdCwds: createdTerminals.map(terminal => terminal.cwd.fsPath),
				activeInstanceId,
				backgrounded: [...backgroundedInstances],
				disposed: disposedInstances.map(instance => instance.instanceId),
			}, {
				createdCwds: [URI.file('/same').fsPath],
				activeInstanceId: 1,
				backgrounded: [],
				disposed: [],
			});
		});
	}

	test('updates the terminal cwd when the active chat workspace changes', async () => {
		const session = makeAgentSession({ repository: URI.file('/repo-a'), providerType: AgentSessionProviders.Local });
		activeSessionObs.set(session, undefined);
		await tick();
		addCommandToInstance(terminalInstances.get(1)!, 100);

		const activeChat = session.activeChat.get();
		const secondWorkspace: ISessionWorkspace = {
			...session.workspace.get()!,
			uri: URI.file('/repo-b'),
			folders: [{
				root: URI.file('/repo-b'),
				workingDirectory: URI.file('/repo-b'),
				name: 'repo-b',
				description: undefined,
			}],
		};
		session.activeChat.set({
			...activeChat,
			resource: URI.parse('file:///session/chat-b'),
			workspace: constObservable(secondWorkspace),
		}, undefined);
		await tick();
		await tick();

		assert.deepStrictEqual({
			createdCwds: createdTerminals.map(terminal => terminal.cwd.fsPath),
			defaultCwd: defaultCwdCalls.at(-1)?.fsPath,
			activeInstanceId,
			backgrounded: [...backgroundedInstances],
		}, {
			createdCwds: [URI.file('/repo-a').fsPath, URI.file('/repo-b').fsPath],
			defaultCwd: URI.file('/repo-b').fsPath,
			activeInstanceId: 2,
			backgrounded: [1],
		});
	});

	test('uses home directory for a non-agent session', async () => {
		const session = makeNonAgentSession({ repository: URI.file('/repo') });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, HOME_DIR.fsPath);
	});

	test('uses the host working directory for a workspaceless remote session', async () => {
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = 'agenthost-sandbox';
			override readonly remoteAddress = 'sandbox';
			override getWorkingDirectory(): string { return 'file:///root'; }
		};
		sessionProviders.set(provider.id, provider);
		cwdExists = () => false;
		const session = makeAgentSession({ providerId: provider.id, remoteConnectionStatus: { kind: 'connected' } });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.deepStrictEqual({
			cwds: createdTerminals.map(terminal => terminal.cwd.toString()),
			addresses: agentHostTerminalAddresses,
			defaultCwd: defaultCwdCalls.at(-1)?.toString(),
		}, {
			cwds: ['file:///root'],
			addresses: ['sandbox'],
			defaultCwd: 'file:///root',
		});
	});

	test('waits for a remote working directory rather than using the local home', async () => {
		const workingDirectory = observableValue<string | undefined>('remoteWorkingDirectory', undefined);
		const provider = new class extends mock<IAgentHostSessionsProvider>() {
			override readonly id = 'agenthost-remote';
			override readonly remoteAddress = 'remote';
			override getWorkingDirectory(_sessionId: string, reader?: IReader): string | undefined { return workingDirectory.read(reader); }
		};
		sessionProviders.set(provider.id, provider);
		const session = makeAgentSession({ providerId: provider.id, remoteConnectionStatus: { kind: 'connected' } });
		activeSessionObs.set(session, undefined);
		await tick();
		const before = createdTerminals.map(terminal => terminal.cwd.toString());
		workingDirectory.set('file:///home/remote-user', undefined);
		await tick();

		assert.deepStrictEqual({
			before,
			after: createdTerminals.map(terminal => terminal.cwd.toString()),
			addresses: agentHostTerminalAddresses,
			defaultCwd: defaultCwdCalls.at(-1)?.toString(),
		}, {
			before: [],
			after: ['file:///home/remote-user'],
			addresses: ['remote'],
			defaultCwd: 'file:///home/remote-user',
		});
	});

	test('creates separate terminals when different non-background sessions share the home directory', async () => {
		const session1 = makeAgentSession({ providerType: AgentSessionProviders.Cloud, sessionId: 'test:cloud-1' });
		activeSessionObs.set(session1, undefined);
		await tick();
		assert.strictEqual(createdTerminals.length, 1);

		const session2 = makeAgentSession({ providerType: AgentSessionProviders.Local, sessionId: 'test:local-1' });
		activeSessionObs.set(session2, undefined);
		await tick();
		assert.strictEqual(createdTerminals.length, 2);
	});

	test('does not create a terminal when there is no active session', async () => {
		activeSessionObs.set(undefined, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 0);
	});

	test('waits for a loading session before creating a terminal', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({ worktree: worktreeUri, providerType: AgentSessionProviders.Background, loading: true });

		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 0, 'should not create a terminal while session is loading');
		assert.strictEqual(defaultCwdCalls.at(-1), undefined, 'should not set the default cwd while session is loading');

		session.loading.set(false, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, worktreeUri.fsPath);
	});

	test('waits for the worktree before creating a terminal', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
			worktreePending: true,
		});

		activeSessionObs.set(session, undefined);
		await tick();
		assert.strictEqual(createdTerminals.length, 0);

		session.worktreePending.set(false, undefined);
		await tick();
		assert.deepStrictEqual(createdTerminals.map(terminal => terminal.cwd.fsPath), [worktreeUri.fsPath]);
	});

	test('defers remote terminal creation until the host connects', async () => {
		const worktreeUri = URI.file('/remote/worktree');
		sessionProviders.set('agenthost-test', { id: 'agenthost-test', remoteAddress: 'remote-test' } as unknown as ISessionsProvider);
		const session = makeAgentSession({
			providerId: 'agenthost-test',
			providerType: AgentSessionProviders.Background,
			worktree: toAgentHostUri(worktreeUri, 'remote-test'),
			remoteConnectionStatus: { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning },
		});

		activeSessionObs.set(session, undefined);
		await tick();
		session.remoteConnectionStatus!.set({ kind: 'incompatible' }, undefined);
		await tick();
		session.remoteConnectionStatus!.set({ kind: 'connecting' }, undefined);
		await tick();
		const ensured = await contribution.ensureTerminal(worktreeUri, false, session);

		assert.deepStrictEqual({
			created: createdTerminals,
			defaultCwd: defaultCwdCalls.at(-1),
			ensured,
		}, {
			created: [],
			defaultCwd: undefined,
			ensured: [],
		});

		session.remoteConnectionStatus!.set({ kind: 'connected' }, undefined);
		await tick();

		assert.deepStrictEqual({
			created: createdTerminals.map(terminal => terminal.cwd.path),
			addresses: agentHostTerminalAddresses,
			defaultCwd: defaultCwdCalls.at(-1)?.path,
		}, {
			created: [worktreeUri.path],
			addresses: ['remote-test'],
			defaultCwd: worktreeUri.path,
		});
	});

	test('keeps an existing remote terminal during a transient reconnect', async () => {
		const worktreeUri = URI.file('/remote/worktree');
		sessionProviders.set('agenthost-test', { id: 'agenthost-test', remoteAddress: 'remote-test' } as unknown as ISessionsProvider);
		const session = makeAgentSession({
			providerId: 'agenthost-test',
			providerType: AgentSessionProviders.Background,
			worktree: toAgentHostUri(worktreeUri, 'remote-test'),
			remoteConnectionStatus: { kind: 'connected' },
		});

		activeSessionObs.set(session, undefined);
		await tick();
		session.remoteConnectionStatus!.set({ kind: 'reconnecting' }, undefined);
		await tick();
		const duringReconnect = {
			created: createdTerminals.map(terminal => terminal.cwd.path),
			defaultCwd: defaultCwdCalls.at(-1),
		};
		session.remoteConnectionStatus!.set({ kind: 'connected' }, undefined);
		await tick();

		assert.deepStrictEqual({
			duringReconnect,
			created: createdTerminals.map(terminal => terminal.cwd.path),
			defaultCwd: defaultCwdCalls.at(-1)?.path,
		}, {
			duringReconnect: {
				created: [worktreeUri.path],
				defaultCwd: undefined,
			},
			created: [worktreeUri.path],
			defaultCwd: worktreeUri.path,
		});
	});

	test('disposes terminal creation that becomes stale while the worktree is pending', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		const creationBarrier = new DeferredPromise<void>();
		terminalCreationBarriers.set(worktreeUri.fsPath, creationBarrier);

		activeSessionObs.set(session, undefined);
		await tick();
		session.worktreePending.set(true, undefined);
		await creationBarrier.complete();
		await tick();

		session.worktreePending.set(false, undefined);
		await tick();

		assert.deepStrictEqual({
			created: createdTerminals.map(terminal => terminal.cwd.fsPath),
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			created: [worktreeUri.fsPath, worktreeUri.fsPath],
			disposed: [1],
			remaining: [2],
		});
		assert.strictEqual(defaultCwdCalls.at(-1)?.fsPath, worktreeUri.fsPath);
	});

	test('does not recreate terminal for the same path', async () => {
		const worktreeUri = URI.file('/worktree');
		const session1 = makeAgentSession({ sessionId: 'test:session-1', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		activeSessionObs.set(session1, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);

		const session2 = makeAgentSession({ sessionId: 'test:session-1', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		activeSessionObs.set(session2, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
	});

	test('creates new terminal when switching to a different background path', async () => {
		const worktree1 = URI.file('/worktree1');
		const worktree2 = URI.file('/worktree2');

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: worktree1, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-2', worktree: worktree2, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 2);
		assert.strictEqual(createdTerminals[1].cwd.fsPath, worktree2.fsPath);
	});

	// --- ensureTerminal ---

	test('ensureTerminal creates terminal and sets it active', async () => {
		const cwd = URI.file('/test-cwd');
		await contribution.ensureTerminal(cwd, false);

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, cwd.fsPath);
		assert.strictEqual(activeInstanceSet.length, 1);
		assert.strictEqual(focusCalls, 0);
	});

	test('ensureTerminal focuses when requested', async () => {
		const cwd = URI.file('/test-cwd');
		await contribution.ensureTerminal(cwd, true);

		assert.strictEqual(focusCalls, 1);
	});

	test('ensureTerminal reuses existing terminal for same path', async () => {
		const cwd = URI.file('/test-cwd');
		await contribution.ensureTerminal(cwd, false);
		await contribution.ensureTerminal(cwd, false);

		assert.strictEqual(createdTerminals.length, 1, 'should reuse the existing terminal');
		assert.strictEqual(activeInstanceSet.length, 1, 'should only set active instance on creation');
	});

	test('ensureTerminal creates new terminal for different path', async () => {
		await contribution.ensureTerminal(URI.file('/cwd1'), false);
		await contribution.ensureTerminal(URI.file('/cwd2'), false);

		assert.strictEqual(createdTerminals.length, 2);
	});

	test('ensureTerminal path comparison is case-insensitive', async () => {
		await contribution.ensureTerminal(URI.file('/Test/CWD'), false);
		await contribution.ensureTerminal(URI.file('/test/cwd'), false);

		assert.strictEqual(createdTerminals.length, 1, 'should match case-insensitively');
	});

	test('ensureTerminal does not activate a terminal disposed during creation', async () => {
		const cwd = URI.file('/test-cwd');
		disposeOnCreatePaths.add(cwd.fsPath);

		const instances = await contribution.ensureTerminal(cwd, false);

		assert.strictEqual(instances.length, 0);
		assert.strictEqual(activeInstanceSet.length, 0);
		assert.ok(logService.traces.some(message => message.includes(`Cannot activate created terminal for ${cwd.fsPath}; terminal 1 is no longer available`)));
	});

	// --- new-session draft replacement ---

	test('reuses one terminal across repeated same-cwd replacement drafts', async () => {
		const cwd = URI.file('/worktree');
		sessionProviders.set('agenthost-one', new class extends mock<ISessionsProvider>() {
			override readonly id = 'agenthost-one';
			readonly remoteAddress = 'ssh-remote+one';
		});
		let currentSession = makeAgentSession({
			sessionId: 'test:draft-1',
			providerId: 'agenthost-one',
			worktree: cwd,
			providerType: AgentSessionProviders.Background,
		});
		const [firstTerminal] = await contribution.ensureTerminal(cwd, false, currentSession);
		let latestResult: ITerminalInstance[] = [firstTerminal];

		for (let i = 2; i <= 10; i++) {
			const nextSession = makeAgentSession({
				sessionId: `test:draft-${i}`,
				providerId: 'agenthost-one',
				worktree: cwd,
				providerType: AgentSessionProviders.Background,
			});
			onDidReplaceNewDraftSession.fire({ from: currentSession, to: nextSession });
			latestResult = await contribution.ensureTerminal(cwd, false, nextSession);
			currentSession = nextSession;
		}

		assert.deepStrictEqual({
			created: createdTerminals.length,
			agentHostAddresses: agentHostTerminalAddresses,
			transferredTerminalId: latestResult[0]?.instanceId,
			disposed: disposedInstances.map(instance => instance.instanceId),
		}, {
			created: 1,
			agentHostAddresses: ['ssh-remote+one'],
			transferredTerminalId: firstTerminal.instanceId,
			disposed: [],
		});
	});

	test('does not accept stale terminal creation after worktree readiness toggles back', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		const creationBarrier = new DeferredPromise<void>();
		terminalCreationBarriers.set(worktreeUri.fsPath, creationBarrier);

		activeSessionObs.set(session, undefined);
		await tick();
		session.worktreePending.set(true, undefined);
		session.worktreePending.set(false, undefined);
		await creationBarrier.complete();
		await tick();

		assert.deepStrictEqual({
			created: createdTerminals.map(terminal => terminal.cwd.fsPath),
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			created: [worktreeUri.fsPath, worktreeUri.fsPath],
			disposed: [1],
			remaining: [2],
		});
	});

	test('transfers all tracked terminals to a same-cwd replacement draft', async () => {
		const cwd = URI.file('/worktree');
		const firstSession = makeAgentSession({ sessionId: 'test:first-draft', worktree: cwd, providerType: AgentSessionProviders.Background });
		const secondSession = makeAgentSession({ sessionId: 'test:second-draft', worktree: cwd, providerType: AgentSessionProviders.Background });
		const first = makeTerminalInstance(1, cwd.fsPath);
		const second = makeTerminalInstance(2, cwd.fsPath);
		terminalInstances.set(first.instanceId, first);
		terminalInstances.set(second.instanceId, second);
		nextInstanceId = 3;

		await contribution.ensureTerminal(cwd, false, firstSession);
		onDidReplaceNewDraftSession.fire({ from: firstSession, to: secondSession });
		const result = await contribution.ensureTerminal(cwd, false, secondSession);

		assert.deepStrictEqual({
			result: result.map(instance => instance.instanceId),
			created: createdTerminals.length,
			disposed: disposedInstances.map(instance => instance.instanceId),
		}, {
			result: [1, 2],
			created: 0,
			disposed: [],
		});
	});

	test('reuses the terminal of a discarded draft for the next session in the same cwd', async () => {
		const cwd = URI.file('/worktree');
		const draftSession = makeAgentSession({ sessionId: 'test:draft', worktree: cwd, providerType: AgentSessionProviders.Background });
		const nextSession = makeAgentSession({ sessionId: 'test:next', worktree: cwd, providerType: AgentSessionProviders.Background });

		await contribution.ensureTerminal(cwd, false, draftSession);
		onDidDiscardNewSession.fire(draftSession);
		const result = await contribution.ensureTerminal(cwd, false, nextSession);

		assert.deepStrictEqual({
			result: result.map(instance => instance.instanceId),
			created: createdTerminals.length,
			disposed: disposedInstances.map(instance => instance.instanceId),
		}, {
			result: [1],
			created: 1,
			disposed: [],
		});
	});

	test('keeps the terminal a chat window shows of a discarded draft the draft\'s, for the window to give back to the panel, rather than to another session', async () => {
		const cwd = URI.file('/worktree');
		const draftSession = makeAgentSession({ sessionId: 'test:draft', worktree: cwd, providerType: AgentSessionProviders.Background });
		const nextSession = makeAgentSession({ sessionId: 'test:next', worktree: cwd, providerType: AgentSessionProviders.Background });
		const shown = (await contribution.createChatWindowTerminal(draftSession, draftSession.activeChat.get()))!;

		onDidDiscardNewSession.fire(draftSession);
		const ownerAfterDiscard = contribution.getChatWindowTerminalOwner(shown);
		const next = await contribution.ensureTerminal(cwd, false, nextSession);

		assert.deepStrictEqual({
			ownerAfterDiscard,
			ownerAfterNext: contribution.getChatWindowTerminalOwner(shown),
			next: next.map(instance => instance.instanceId),
		}, {
			ownerAfterDiscard: 'test:draft',
			ownerAfterNext: 'test:draft',
			next: [shown.instanceId + 1],
		});
	});

	test('forgets the scope of the terminal of a discarded draft as it closes', async () => {
		const cwd = URI.file('/worktree');
		const draftSession = makeAgentSession({ sessionId: 'test:draft', worktree: cwd, providerType: AgentSessionProviders.Background });
		const [terminal] = await contribution.ensureTerminal(cwd, false, draftSession);
		onDidDiscardNewSession.fire(draftSession);

		(terminal as TestTerminalInstance)._testSetDisposed(true);
		terminalInstances.delete(terminal.instanceId);
		onDidDisposeInstance.fire(terminal);

		assert.deepStrictEqual([...(contribution as unknown as { _trackedTerminalScopes: Map<number, unknown> })._trackedTerminalScopes.keys()], []);
	});

	test('reuses the terminal of a replaced draft when a later draft returns to its cwd', async () => {
		const firstCwd = URI.file('/worktree-one');
		const secondCwd = URI.file('/worktree-two');
		const thirdSession = makeAgentSession({ sessionId: 'test:third-draft', worktree: firstCwd, providerType: AgentSessionProviders.Background });
		const firstSession = makeAgentSession({ sessionId: 'test:first-draft', worktree: firstCwd, providerType: AgentSessionProviders.Background });
		const secondSession = makeAgentSession({ sessionId: 'test:second-draft', worktree: secondCwd, providerType: AgentSessionProviders.Background });

		const [firstTerminal] = await contribution.ensureTerminal(firstCwd, false, firstSession);
		addCommandToInstance(firstTerminal, 100);
		onDidReplaceNewDraftSession.fire({ from: firstSession, to: secondSession });
		activeSessionObs.set(secondSession, undefined);
		await tick();
		const secondTerminal = terminalInstances.get(activeInstanceId!);

		onDidReplaceNewDraftSession.fire({ from: secondSession, to: thirdSession });
		activeSessionObs.set(thirdSession, undefined);
		await tick();
		const thirdTerminal = terminalInstances.get(activeInstanceId!);

		assert.deepStrictEqual({
			createdCwds: createdTerminals.map(terminal => terminal.cwd.fsPath),
			firstStillAlive: terminalInstances.has(firstTerminal.instanceId),
			secondStillAlive: secondTerminal ? terminalInstances.has(secondTerminal.instanceId) : false,
			thirdTerminalId: thirdTerminal?.instanceId,
			activeTerminalId: activeInstanceId,
			backgrounded: moveToBackgroundCalls,
			disposed: disposedInstances.map(instance => instance.instanceId),
		}, {
			createdCwds: [firstCwd.fsPath, secondCwd.fsPath],
			firstStillAlive: true,
			secondStillAlive: true,
			thirdTerminalId: 1,
			activeTerminalId: 1,
			backgrounded: [1, 2],
			disposed: [],
		});
	});

	test('keeps one terminal per cwd while replacement drafts alternate between cwd values', async () => {
		const cwds = [URI.file('/worktree-one'), URI.file('/worktree-two')];
		const sessions = Array.from({ length: 6 }, (_, index) => makeAgentSession({ sessionId: `test:draft-${index}`, worktree: cwds[index % 2], providerType: AgentSessionProviders.Background }));

		activeSessionObs.set(sessions[0], undefined);
		await tick();
		for (let index = 1; index < sessions.length; index++) {
			onDidReplaceNewDraftSession.fire({ from: sessions[index - 1], to: sessions[index] });
			activeSessionObs.set(sessions[index], undefined);
			await tick();
		}

		assert.deepStrictEqual({
			createdCwds: createdTerminals.map(terminal => terminal.cwd.fsPath),
			activeTerminalId: activeInstanceId,
			disposed: disposedInstances.map(instance => instance.instanceId),
		}, {
			createdCwds: [cwds[0].fsPath, cwds[1].fsPath],
			activeTerminalId: 2,
			disposed: [],
		});
	});

	test('does not reuse the terminal of a replaced draft on another Agent Host backend', async () => {
		const cwd = URI.file('/worktree');
		sessionProviders.set('agenthost-one', new class extends mock<ISessionsProvider>() {
			override readonly id = 'agenthost-one';
			readonly remoteAddress = 'ssh-remote+one';
		});
		sessionProviders.set('agenthost-two', new class extends mock<ISessionsProvider>() {
			override readonly id = 'agenthost-two';
			readonly remoteAddress = 'ssh-remote+two';
		});
		const firstSession = makeAgentSession({
			sessionId: 'test:first-draft',
			providerId: 'agenthost-one',
			worktree: cwd,
			providerType: AgentSessionProviders.Background,
		});
		const secondSession = makeAgentSession({
			sessionId: 'test:second-draft',
			providerId: 'agenthost-two',
			worktree: cwd,
			providerType: AgentSessionProviders.Background,
		});

		const [firstTerminal] = await contribution.ensureTerminal(cwd, false, firstSession);
		onDidReplaceNewDraftSession.fire({ from: firstSession, to: secondSession });
		activeSessionObs.set(secondSession, undefined);
		await tick();
		const secondTerminal = terminalInstances.get(activeInstanceId!);

		assert.deepStrictEqual({
			created: createdTerminals.length,
			agentHostAddresses: agentHostTerminalAddresses,
			firstStillAlive: terminalInstances.has(firstTerminal.instanceId),
			secondTerminalId: secondTerminal?.instanceId,
			backgrounded: moveToBackgroundCalls,
			disposed: disposedInstances.map(instance => instance.instanceId),
		}, {
			created: 2,
			agentHostAddresses: ['ssh-remote+one', 'ssh-remote+two'],
			firstStillAlive: true,
			secondTerminalId: 2,
			backgrounded: [1],
			disposed: [],
		});
	});

	test('allows generic lookup to reuse the terminal of a replaced draft', async () => {
		const firstCwd = URI.file('/worktree-one');
		const secondCwd = URI.file('/worktree-two');
		const firstSession = makeAgentSession({ sessionId: 'test:first-draft', worktree: firstCwd, providerType: AgentSessionProviders.Background });
		const secondSession = makeAgentSession({ sessionId: 'test:second-draft', worktree: secondCwd, providerType: AgentSessionProviders.Background });

		const [firstTerminal] = await contribution.ensureTerminal(firstCwd, false, firstSession);
		onDidReplaceNewDraftSession.fire({ from: firstSession, to: secondSession });
		const result = await contribution.ensureTerminal(firstCwd, false);

		assert.deepStrictEqual({
			result: result.map(instance => instance.instanceId),
			created: createdTerminals.length,
		}, {
			result: [firstTerminal.instanceId],
			created: 1,
		});
	});

	test('disposes a terminal whose creation finishes after its draft is replaced', async () => {
		const firstCwd = URI.file('/worktree-one');
		const secondCwd = URI.file('/worktree-two');
		const firstSession = makeAgentSession({ sessionId: 'test:first-draft', worktree: firstCwd, providerType: AgentSessionProviders.Background });
		const secondSession = makeAgentSession({ sessionId: 'test:second-draft', worktree: secondCwd, providerType: AgentSessionProviders.Background });
		const creationBarrier = new DeferredPromise<void>();
		terminalCreationBarriers.set(firstCwd.fsPath, creationBarrier);

		const operation = contribution.ensureTerminal(firstCwd, false, firstSession);
		await tick();
		assert.deepStrictEqual(terminalCreationStarted, [firstCwd.fsPath]);

		onDidReplaceNewDraftSession.fire({ from: firstSession, to: secondSession });
		await creationBarrier.complete();
		const result = await operation;

		assert.deepStrictEqual({
			result: result.map(instance => instance.instanceId),
			disposed: disposedInstances.map(instance => instance.instanceId),
			activated: activeInstanceSet,
			remaining: [...terminalInstances.keys()],
		}, {
			result: [],
			disposed: [1],
			activated: [],
			remaining: [],
		});
	});

	test('leaves an existing terminal untouched when lookup finishes after replacement', async () => {
		const firstCwd = URI.file('/worktree-one');
		const secondCwd = URI.file('/worktree-two');
		const firstSession = makeAgentSession({ sessionId: 'test:first-draft', worktree: firstCwd, providerType: AgentSessionProviders.Background });
		const secondSession = makeAgentSession({ sessionId: 'test:second-draft', worktree: secondCwd, providerType: AgentSessionProviders.Background });
		const cwdBarrier = new DeferredPromise<void>();
		const existing = makeTerminalInstance(1, firstCwd.fsPath);
		existing._testSetInitialCwdBarrier(cwdBarrier.p);
		terminalInstances.set(existing.instanceId, existing);
		nextInstanceId = 2;

		const operation = contribution.ensureTerminal(firstCwd, false, firstSession);
		await tick();
		onDidReplaceNewDraftSession.fire({ from: firstSession, to: secondSession });
		await cwdBarrier.complete();
		const result = await operation;

		assert.deepStrictEqual({
			result: result.map(instance => instance.instanceId),
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			result: [],
			disposed: [],
			remaining: [1],
		});
	});

	// --- onDidChangeSessions (archived) ---

	test('disposes terminals when session is archived', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:archived-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal 1 at /worktree

		assert.strictEqual(createdTerminals.length, 1);

		// Archiving flips the active session away from the archived one, so the
		// archived session's terminal is no longer the focused (active) terminal.
		const otherSession = makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background });
		activeSessionObs.set(otherSession, undefined);
		await tick();

		// Isolate archive cleanup from the visibility switch above.
		moveToBackgroundCalls.length = 0;

		const session = makeAgentSession({
			sessionId: 'test:archived-session',
			isArchived: true,
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			backgrounded: moveToBackgroundCalls,
		}, {
			disposed: [1],
			backgrounded: [],
		});
	});

	test('a terminal a chat window takes, such as of a task or opened by New Terminal there, is the terminal of its session: hidden, it does not show for another session of its working directory, and archiving its session disposes it', async () => {
		const worktree = URI.file('/worktree');
		const session = makeAgentSession({ sessionId: 'test:chat-window', worktree, providerType: AgentSessionProviders.Background });
		const taken = makeTerminalInstance(nextInstanceId++, worktree.fsPath);
		terminalInstances.set(taken.instanceId, taken);
		contribution.trackChatWindowTerminal(session, taken);
		// The window's terminals hide: it gives the terminal back to the panel, into its background
		contribution.setShownInChatWindow(taken, false);
		backgroundedInstances.add(taken.instanceId);

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:other', worktree, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		const shownForOther = showBackgroundCalls.includes(taken.instanceId);
		onDidChangeSessions.fire({ added: [], removed: [], changed: [makeAgentSession({ sessionId: session.sessionId, isArchived: true, worktree, providerType: AgentSessionProviders.Background })] });
		await tick();

		assert.deepStrictEqual({ shownForOther, disposed: disposedInstances.map(instance => instance.instanceId) }, { shownForOther: false, disposed: [taken.instanceId] });
	});

	test('a terminal a chat window adopts from another working directory is the terminal of its session, but not one of its working directory: showing the session in a chat window again does not reuse it', async () => {
		const worktree = URI.file('/worktree');
		const session = makeAgentSession({ sessionId: 'test:adopting', worktree, providerType: AgentSessionProviders.Background });
		const adopted = makeTerminalInstance(nextInstanceId++, '/other');
		terminalInstances.set(adopted.instanceId, adopted);
		contribution.trackChatWindowTerminal(session, adopted);
		contribution.setShownInChatWindow(adopted, false);

		const shown = await contribution.getChatWindowTerminals(session, session.activeChat.get());

		assert.deepStrictEqual({ reused: shown.some(instance => instance.instanceId === adopted.instanceId), created: shown.length }, { reused: false, created: 1 });
	});

	test('a chat window shows the session with all its terminals that no other chat window shows, in their order; while the main window shows the session too, its panel keeps all but one of them', async () => {
		const worktree = URI.file('/worktree');
		const session = makeAgentSession({ sessionId: 'test:windowed', worktree, providerType: AgentSessionProviders.Background });
		const [first] = await contribution.ensureTerminal(worktree, false, session);
		const second = (await contribution.createChatWindowTerminal(session, session.activeChat.get()))!;
		contribution.setShownInChatWindow(second, false);

		const all = await contribution.getChatWindowTerminals(session, session.activeChat.get());
		all.forEach(instance => contribution.setShownInChatWindow(instance, false));
		activeSessionObs.set(session, undefined);
		await tick();
		const whileMainShows = await contribution.getChatWindowTerminals(session, session.activeChat.get());

		assert.deepStrictEqual({ all: all.map(instance => instance.instanceId), whileMainShows: whileMainShows.map(instance => instance.instanceId) }, {
			all: [first.instanceId, second.instanceId],
			whileMainShows: [first.instanceId],
		});
	});

	test('disposes the active terminal when its session is archived', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({
			sessionId: 'test:active-archived-session',
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		await contribution.ensureTerminal(worktreeUri, false, session);
		assert.strictEqual(activeInstanceId, 1);

		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: session.sessionId,
				isArchived: true,
				worktree: worktreeUri,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [1],
			remaining: [],
		});
	});

	test('recreates the active restored terminal when archive cleanup completes late', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({
			sessionId: 'test:restore-during-cleanup',
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		activeSessionObs.set(session, undefined);
		await tick();
		assert.strictEqual(activeInstanceId, 1);
		safeDisposeBarrier = new DeferredPromise<void>();

		session.isArchived.set(true, undefined);
		onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
		await tick();
		session.isArchived.set(false, undefined);
		await tick();
		await safeDisposeBarrier.complete();
		await tick();

		assert.deepStrictEqual({
			created: createdTerminals.map(terminal => terminal.cwd.fsPath),
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
			activeInstanceId,
		}, {
			created: [worktreeUri.fsPath, worktreeUri.fsPath],
			disposed: [1],
			remaining: [2],
			activeInstanceId: 2,
		});
	});

	test('disposes an untracked restored terminal at the archived session worktree', async () => {
		const worktreeUri = URI.file('/worktree');
		const restoredTerminal = makeTerminalInstance(nextInstanceId++, worktreeUri.fsPath);
		restoredTerminal._testSetShellLaunchConfig({ attachPersistentProcess: { id: 1 } } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(restoredTerminal.instanceId, restoredTerminal);

		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: 'test:archived-session',
				isArchived: true,
				worktree: worktreeUri,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [1],
			remaining: [],
		});
	});

	test('does not dispose an untracked terminal at an archived repository cwd', async () => {
		const repositoryUri = URI.file('/repository');
		const untrackedTerminal = makeTerminalInstance(nextInstanceId++, repositoryUri.fsPath);
		untrackedTerminal._testSetShellLaunchConfig({ attachPersistentProcess: { id: 1 } } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(untrackedTerminal.instanceId, untrackedTerminal);

		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: 'test:archived-session',
				isArchived: true,
				repository: repositoryUri,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [],
			remaining: [1],
		});
	});

	test('does not dispose an untracked terminal whose cwd differs only by case from the archived worktree', async () => {
		const worktreeUri = URI.file('/Worktree');
		const untrackedTerminal = makeTerminalInstance(nextInstanceId++, '/worktree');
		untrackedTerminal._testSetShellLaunchConfig({ attachPersistentProcess: { id: 1 } } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(untrackedTerminal.instanceId, untrackedTerminal);

		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: 'test:archived-session',
				isArchived: true,
				worktree: worktreeUri,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [],
			remaining: [1],
		});
	});

	test('does not cwd-match an untracked terminal for a remote archived worktree', async () => {
		const remoteWorktree = toAgentHostUri(URI.file('C:\\repo\\worktree'), 'remote-windows');
		const untrackedTerminal = makeTerminalInstance(nextInstanceId++, 'C:\\repo\\worktree');
		untrackedTerminal._testSetShellLaunchConfig({ attachPersistentProcess: { id: 1 } } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(untrackedTerminal.instanceId, untrackedTerminal);

		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: 'test:archived-session',
				isArchived: true,
				worktree: remoteWorktree,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [],
			remaining: [1],
		});
	});

	test('does not dispose an active untracked restored terminal at the archived worktree', async () => {
		const worktreeUri = URI.file('/worktree');
		const restoredTerminal = makeTerminalInstance(nextInstanceId++, worktreeUri.fsPath);
		restoredTerminal._testSetShellLaunchConfig({ attachPersistentProcess: { id: 1 } } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(restoredTerminal.instanceId, restoredTerminal);
		activeInstanceId = restoredTerminal.instanceId;

		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: 'test:archived-session',
				isArchived: true,
				worktree: worktreeUri,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [],
			remaining: [1],
		});
	});

	test('does not dispose an untracked restored terminal when another live session shares the worktree', async () => {
		const worktreeUri = URI.file('/worktree');
		const archivedSession = makeAgentSession({
			sessionId: 'test:archived-session',
			isArchived: true,
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		const liveSession = makeAgentSession({
			sessionId: 'test:live-session',
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		allSessions = [archivedSession, liveSession];
		const restoredTerminal = makeTerminalInstance(nextInstanceId++, worktreeUri.fsPath);
		restoredTerminal._testSetShellLaunchConfig({ attachPersistentProcess: { id: 1 } } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(restoredTerminal.instanceId, restoredTerminal);

		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [archivedSession],
		});
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [],
			remaining: [1],
		});
	});

	test('does not dispose a manually created untracked terminal at the archived worktree', async () => {
		const worktreeUri = URI.file('/worktree');
		const manualTerminal = makeTerminalInstance(nextInstanceId++, worktreeUri.fsPath);
		terminalInstances.set(manualTerminal.instanceId, manualTerminal);

		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: 'test:archived-session',
				isArchived: true,
				worktree: worktreeUri,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [],
			remaining: [1],
		});
	});

	test('disposes a terminal whose creation completes after its session is archived', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({ sessionId: 'test:archived-during-create', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		const creationBarrier = new DeferredPromise<void>();
		terminalCreationBarriers.set(worktreeUri.fsPath, creationBarrier);

		activeSessionObs.set(session, undefined);
		await tick();
		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: session.sessionId,
				isArchived: true,
				worktree: worktreeUri,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await creationBarrier.complete();
		await tick();

		assert.deepStrictEqual({
			created: createdTerminals.map(terminal => terminal.cwd.fsPath),
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			created: [worktreeUri.fsPath],
			disposed: [1],
			remaining: [],
		});
	});

	test('keeps an in-flight terminal tracked when archive disposal is vetoed', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({ sessionId: 'test:archived-during-create', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		const creationBarrier = new DeferredPromise<void>();
		terminalCreationBarriers.set(worktreeUri.fsPath, creationBarrier);
		vetoSafeDispose = true;

		activeSessionObs.set(session, undefined);
		await tick();
		onDidChangeSessions.fire({
			added: [],
			removed: [],
			changed: [makeAgentSession({
				sessionId: session.sessionId,
				isArchived: true,
				worktree: worktreeUri,
				providerType: AgentSessionProviders.Background,
			})],
		});
		await creationBarrier.complete();
		await tick();

		const otherSessionTerminal = await contribution.ensureTerminal(
			worktreeUri,
			false,
			makeAgentSession({ sessionId: 'test:other-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background }),
		);

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			otherSessionTerminal: otherSessionTerminal.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [],
			otherSessionTerminal: [2],
			remaining: [1, 2],
		});
	});

	test('creates a fresh terminal when an archived session is restored and activated', async () => {
		const worktreeUri = URI.file('/worktree');
		const archivedSession = makeAgentSession({ sessionId: 'test:archived-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		await contribution.ensureTerminal(worktreeUri, false, archivedSession);

		const otherSession = makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background });
		activeSessionObs.set(otherSession, undefined);
		await tick();

		const archived = makeAgentSession({
			sessionId: archivedSession.sessionId,
			isArchived: true,
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		onDidChangeSessions.fire({ added: [], removed: [], changed: [archived] });
		await tick();

		const restored = makeAgentSession({
			sessionId: archivedSession.sessionId,
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		activeSessionObs.set(restored, undefined);
		await tick();
		onDidChangeSessions.fire({ added: [], removed: [], changed: [restored] });

		assert.deepStrictEqual({
			created: createdTerminals.map(terminal => terminal.cwd.fsPath),
			disposed: disposedInstances.map(instance => instance.instanceId),
			remaining: [...terminalInstances.keys()],
		}, {
			created: [worktreeUri.fsPath, URI.file('/other').fsPath, worktreeUri.fsPath],
			disposed: [1],
			remaining: [2, 3],
		});
	});

	test('does not hide or dispose terminals when session is not archived', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:active-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background }));

		moveToBackgroundCalls.length = 0;

		const session = makeAgentSession({
			sessionId: 'test:active-session',
			isArchived: false,
			worktree: worktreeUri,
		});
		onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
		await tick();

		assert.strictEqual(disposedInstances.length, 0);
		assert.strictEqual(moveToBackgroundCalls.length, 0);
	});

	test('does not log info when an archived session has no tracked terminals', async () => {
		const session = makeAgentSession({
			sessionId: 'test:archived-without-terminal',
			isArchived: true,
			worktree: URI.file('/worktree'),
			providerType: AgentSessionProviders.Background,
		});

		onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
		await tick();
		assert.deepStrictEqual(logService.infos, []);
	});

	test('does not hide or dispose terminals when archived session has no worktree', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:active-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background }));

		moveToBackgroundCalls.length = 0;

		const session = makeAgentSession({ sessionId: 'test:archived-session', isArchived: true });
		onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
		await tick();

		assert.strictEqual(disposedInstances.length, 0);
		assert.strictEqual(moveToBackgroundCalls.length, 0);
	});

	test('disposes terminals when archived session has only a repository (no worktree)', async () => {
		const repoUri = URI.file('/repo');
		const session = makeAgentSession({ sessionId: 'test:repo-session', repository: repoUri, providerType: AgentSessionProviders.Background, isArchived: false });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);
		assert.strictEqual(createdTerminals[0].cwd.fsPath, repoUri.fsPath);

		// Switch the active session to a different cwd so the repo cwd is no longer
		// the protected active cwd (mirrors archiving flipping the active session
		// to a new one), then archive the repo-only session.
		const otherSession = makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background });
		activeSessionObs.set(otherSession, undefined);
		await tick();

		moveToBackgroundCalls.length = 0;

		const archivedSession = makeAgentSession({ sessionId: 'test:repo-session', repository: repoUri, providerType: AgentSessionProviders.Background, isArchived: true });
		onDidChangeSessions.fire({ added: [], removed: [], changed: [archivedSession] });
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			backgrounded: moveToBackgroundCalls,
		}, {
			disposed: [1],
			backgrounded: [],
		});
	});

	test('does not hide the terminal at the active session cwd when archiving (just-opened terminal is protected)', async () => {
		// Mirrors the "archive all sessions, then open a terminal" repro (#313510):
		// a late archive event must not touch the terminal the user is currently
		// working in at the active session's cwd.
		const worktreeUri = URI.file('/worktree');
		const activeSession = makeAgentSession({ sessionId: 'test:active-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		activeSessionObs.set(activeSession, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1);

		moveToBackgroundCalls.length = 0;

		// A different, now-archived session that happens to share the active cwd.
		const archivedSession = makeAgentSession({ sessionId: 'test:archived', worktree: worktreeUri, providerType: AgentSessionProviders.Background, isArchived: true });
		onDidChangeSessions.fire({ added: [], removed: [], changed: [archivedSession] });
		await tick();

		assert.strictEqual(disposedInstances.length, 0, 'terminal at the active session cwd must not be disposed');
		assert.strictEqual(moveToBackgroundCalls.length, 0, 'terminal at the active session cwd must not be hidden');
	});

	test('does not re-dispose a newly-opened terminal when an already-archived session is re-emitted', async () => {
		// Mirrors the "every new terminal keeps dying" repro (#313510, #318645):
		// the provider keeps archived sessions cached and re-emits them in `changed`
		// on every sync. The archive cleanup must only run on the first archived
		// transition, not on each re-emit.
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:archived', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal 1 at /worktree
		await contribution.ensureTerminal(URI.file('/other'), false, makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background })); // terminal 2 at /other, now active

		const archivedSession = makeAgentSession({ sessionId: 'test:archived', worktree: worktreeUri, providerType: AgentSessionProviders.Background, isArchived: true });

		moveToBackgroundCalls.length = 0;

		// First archive event disposes the terminal owned by the archived session.
		onDidChangeSessions.fire({ added: [], removed: [], changed: [archivedSession] });
		await tick();
		assert.deepStrictEqual(disposedInstances.map(instance => instance.instanceId), [1]);
		assert.deepStrictEqual(moveToBackgroundCalls, []);

		// The user opens a new terminal at the same cwd, then moves focus elsewhere.
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:later-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal 3 at /worktree, active
		await contribution.ensureTerminal(URI.file('/other'), false, makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background })); // reuse terminal 2
		activeInstanceId = 2; // simulate the user refocusing terminal 2 at /other

		moveToBackgroundCalls.length = 0;

		// The provider re-emits the still-archived session on a later sync. Terminal 3
		// at /worktree is no longer the active terminal, so only the transition guard
		// keeps it alive: the re-emit must be a no-op so the newly-opened terminal survives.
		onDidChangeSessions.fire({ added: [], removed: [], changed: [archivedSession] });
		await tick();
		assert.deepStrictEqual(disposedInstances.map(instance => instance.instanceId), [1], 're-emitted archived session must not dispose the later terminal');
		assert.strictEqual(moveToBackgroundCalls.length, 0, 're-emitted archived session must not affect the newly-opened terminal');
	});

	test('does not hide terminals for a session that was already archived when the contribution started', async () => {
		// Sessions restored already-archived from a previous window are seeded
		// into the tracked set at construction, so their first `changed` re-emit
		// must not count as a fresh archive transition. See #313510, #318645.
		const worktreeUri = URI.file('/worktree');
		const archivedSession = makeAgentSession({ sessionId: 'test:restored-archived', worktree: worktreeUri, providerType: AgentSessionProviders.Background, isArchived: true });
		allSessions = [archivedSession];

		// Dispose the default contribution (created in setup with no sessions) so
		// only the freshly-constructed, seeded contribution observes the event.
		contribution.dispose();

		// A fresh contribution observes the already-archived session at startup.
		const freshContribution = store.add(instantiationService.createInstance(SessionsTerminalContribution));
		await freshContribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:restored-archived', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal at /worktree
		await freshContribution.ensureTerminal(URI.file('/other'), false, makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background })); // move focus away

		moveToBackgroundCalls.length = 0;

		// The provider re-emits the already-archived session on its first sync.
		onDidChangeSessions.fire({ added: [], removed: [], changed: [archivedSession] });
		await tick();

		assert.strictEqual(disposedInstances.length, 0, 'already-archived session must not dispose any terminal');
		assert.strictEqual(moveToBackgroundCalls.length, 0, 'already-archived session must not be treated as a fresh archive transition');
	});

	test('closes terminals when a non-focused session is removed', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:removed-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal 1 at /worktree, active
		// Open a terminal elsewhere so the /worktree terminal is no longer the
		// focused (active) instance — i.e. the user removed a session they were not
		// currently working in.
		await contribution.ensureTerminal(URI.file('/other'), false, makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background })); // terminal 2 at /other, active

		assert.strictEqual(createdTerminals.length, 2);

		const session = makeAgentSession({ sessionId: 'test:removed-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
		await tick();

		assert.strictEqual(disposedInstances.length, 1);
	});

	test('does not log info when a removed session has no tracked terminals', async () => {
		const session = makeAgentSession({
			sessionId: 'test:removed-without-terminal',
			worktree: URI.file('/worktree'),
			providerType: AgentSessionProviders.Background,
		});

		onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
		await tick();

		assert.deepStrictEqual(logService.infos, []);
	});

	test('does not dispose the focused terminal when its session is removed (graduation case)', async () => {
		// Mirrors the first-turn untitled → committed graduation (#313510, #318645):
		// `onDidReplaceSession` surfaces the skeleton in `removed` while the
		// committed session inherits the same cwd but has not resolved its workspace
		// yet, so it does not appear in `liveCwdKeys`. The terminal the user just
		// used for the first turn is the focused (active) instance and must survive.
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:untitled', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal 1 at /worktree, active

		assert.strictEqual(createdTerminals.length, 1);

		const skeleton = makeAgentSession({ sessionId: 'test:untitled', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		// The committed session reports no workspace yet, so it is not in allSessions.
		onDidChangeSessions.fire({ added: [], removed: [skeleton], changed: [] });
		await tick();

		assert.strictEqual(disposedInstances.length, 0, 'the focused terminal must not be disposed on graduation');
	});

	test('disposes the focused terminal of a removed session that a chat window shows, or that went to the background as that window closed: it does not show in the main window, nothing would show it again', async () => {
		const shownInChatWindow = await contribution.ensureTerminal(URI.file('/shown'), false, makeAgentSession({ sessionId: 'test:shown', worktree: URI.file('/shown'), providerType: AgentSessionProviders.Background }));
		contribution.setShownInChatWindow(shownInChatWindow[0], true);
		onDidChangeSessions.fire({ added: [], removed: [makeAgentSession({ sessionId: 'test:shown', worktree: URI.file('/shown'), providerType: AgentSessionProviders.Background })], changed: [] });
		await tick();
		const released = await contribution.ensureTerminal(URI.file('/released'), false, makeAgentSession({ sessionId: 'test:released', worktree: URI.file('/released'), providerType: AgentSessionProviders.Background }));
		backgroundedInstances.add(released[0].instanceId);
		onDidChangeSessions.fire({ added: [], removed: [makeAgentSession({ sessionId: 'test:released', worktree: URI.file('/released'), providerType: AgentSessionProviders.Background })], changed: [] });
		await tick();

		assert.deepStrictEqual(disposedInstances.map(instance => instance.instanceId), [shownInChatWindow[0].instanceId, released[0].instanceId]);
	});

	test('closes only the removed session terminal when sessions share a cwd', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:untitled', worktree: worktreeUri, providerType: AgentSessionProviders.Background }));
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:committed', worktree: worktreeUri, providerType: AgentSessionProviders.Background }));

		// Simulate the onDidReplaceSession flow: `from` (untitled) is reported as
		// removed while `to` (committed) is still live at the same cwd.
		const fromSession = makeAgentSession({ sessionId: 'test:untitled', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		const toSession = makeAgentSession({ sessionId: 'test:committed', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		allSessions = [toSession];

		onDidChangeSessions.fire({ added: [], removed: [fromSession], changed: [toSession] });
		await tick();

		assert.deepStrictEqual(disposedInstances.map(instance => instance.instanceId), [1], 'only the removed session terminal should be closed');
		assert.ok(terminalInstances.has(2), 'the surviving session terminal should remain');
	});

	test('disposes only the archived session terminal when sessions share a cwd', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:live', worktree: worktreeUri, providerType: AgentSessionProviders.Background }));
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:archived', worktree: worktreeUri, providerType: AgentSessionProviders.Background }));

		const liveSession = makeAgentSession({ sessionId: 'test:live', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		const archivedSession = makeAgentSession({ sessionId: 'test:archived', worktree: worktreeUri, providerType: AgentSessionProviders.Background, isArchived: true });
		allSessions = [liveSession, archivedSession];

		activeSessionObs.set(liveSession, undefined);
		await tick();
		activeInstanceId = 1;

		moveToBackgroundCalls.length = 0;

		onDidChangeSessions.fire({ added: [], removed: [], changed: [archivedSession] });
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			backgrounded: moveToBackgroundCalls,
			remaining: [...terminalInstances.keys()],
		}, {
			disposed: [2],
			backgrounded: [],
			remaining: [1],
		});
	});

	test('closes terminal when the only session at a cwd is removed even if other live sessions exist elsewhere', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:gone', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal 1 at /worktree, active

		const otherLive = makeAgentSession({ sessionId: 'test:other', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background });
		const removedSession = makeAgentSession({ sessionId: 'test:gone', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		allSessions = [otherLive];

		// Switch focus to the other live session's terminal so the /worktree
		// terminal is no longer the protected active instance.
		await contribution.ensureTerminal(URI.file('/other'), false, makeAgentSession({ sessionId: 'test:other', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background })); // terminal 2 at /other, active

		onDidChangeSessions.fire({ added: [], removed: [removedSession], changed: [] });
		await tick();

		assert.strictEqual(disposedInstances.length, 1, 'no live session owns this cwd, terminal should be closed');
	});

	// --- switching back to previously used path reuses terminal ---

	test('switching back to a previously used background path reuses the existing terminal', async () => {
		const cwd1 = URI.file('/cwd1');
		const cwd2 = URI.file('/cwd2');

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: cwd1, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		assert.strictEqual(createdTerminals.length, 1);

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-2', worktree: cwd2, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		assert.strictEqual(createdTerminals.length, 2);

		// Switch back to cwd1 - should reuse terminal, not create a new one
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: cwd1, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		assert.strictEqual(createdTerminals.length, 2, 'should reuse the terminal for cwd1');
	});

	// --- Terminal visibility management (session-based with cwd fallback) ---

	test('hides terminals from previous session when switching to a new session', async () => {
		const cwd1 = URI.file('/cwd1');
		const cwd2 = URI.file('/cwd2');

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: cwd1, providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		assert.strictEqual(createdTerminals.length, 1);

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-2', worktree: cwd2, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// The first terminal (id=1) should have been moved to background
		assert.ok(moveToBackgroundCalls.includes(1), 'terminal for cwd1 should be backgrounded');
		assert.ok(backgroundedInstances.has(1), 'terminal for cwd1 should remain backgrounded');
	});

	test('Show All Terminals shows the terminals of every session in the terminal view, also when the panel is hidden, until the session changes', async () => {
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: URI.file('/cwd1'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-2', worktree: URI.file('/cwd2'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();
		terminalViewVisible = false;

		await contribution.showAllTerminals();
		await tick();
		await tick();
		const afterShowAll = { terminalViewVisible, foreground: [...terminalInstances.keys()].filter(id => !backgroundedInstances.has(id)) };

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: URI.file('/cwd1'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		assert.deepStrictEqual({ afterShowAll, afterSessionSwitch: [...terminalInstances.keys()].filter(id => !backgroundedInstances.has(id)) }, {
			afterShowAll: { terminalViewVisible: true, foreground: [1, 2] },
			afterSessionSwitch: [1],
		});
	});

	for (const shownBefore of [false, true]) {
		test(`Show All Terminals in a custom view ${shownBefore ? 'that showed its terminal view before' : 'opens its terminal view and'} keeps every terminal in the panel until the terminal view hides or the custom view closes`, async () => {
			activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: URI.file('/cwd1'), providerType: AgentSessionProviders.Background }), undefined);
			await tick();
			activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-2', worktree: URI.file('/cwd2'), providerType: AgentSessionProviders.Background }), undefined);
			await tick();
			activeCustomViewObs.set(upcastPartial<ICustomViewDescriptor>({ id: 'automations' }), undefined);
			await tick();
			if (shownBefore) {
				showTerminalView(false);
				await tick();
			}
			hideTerminalView();
			const foreground = () => [...terminalInstances.keys()].filter(id => !backgroundedInstances.has(id));

			await contribution.showAllTerminals();
			await tick();
			await tick();
			const afterShowAll = foreground();
			hideTerminalView();
			showTerminalView(false);
			await tick();
			const afterReopening = foreground();
			await contribution.showAllTerminals();
			await tick();
			activeCustomViewObs.set(undefined, undefined);
			await tick();

			// Terminal 3 is the custom view's own terminal; the session shows only its own terminal once the custom view closes.
			assert.deepStrictEqual({ afterShowAll, afterReopening, afterLeaving: foreground() }, { afterShowAll: [1, 2, 3], afterReopening: [3], afterLeaving: [2] });
		});
	}

	test('shows previously hidden terminals when switching back to their session', async () => {
		const cwd1 = URI.file('/cwd1');
		const cwd2 = URI.file('/cwd2');

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: cwd1, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-2', worktree: cwd2, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// Switch back to cwd1
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: cwd1, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// Terminal for cwd1 (id=1) should be shown again
		assert.ok(showBackgroundCalls.includes(1), 'terminal for cwd1 should be shown');
		assert.ok(!backgroundedInstances.has(1), 'terminal for cwd1 should be foreground');
		// Terminal for cwd2 (id=2) should now be backgrounded
		assert.ok(backgroundedInstances.has(2), 'terminal for cwd2 should be backgrounded');
	});

	test('only terminals of the active session are visible after multiple switches', async () => {
		const cwd1 = URI.file('/cwd1');
		const cwd2 = URI.file('/cwd2');
		const cwd3 = URI.file('/cwd3');

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: cwd1, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-2', worktree: cwd2, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-3', worktree: cwd3, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// Only terminal for cwd3 (id=3) should be foreground
		assert.ok(backgroundedInstances.has(1), 'terminal for cwd1 should be backgrounded');
		assert.ok(backgroundedInstances.has(2), 'terminal for cwd2 should be backgrounded');
		assert.ok(!backgroundedInstances.has(3), 'terminal for cwd3 should be foreground');
	});

	test('shows pre-existing terminal with matching cwd instead of creating a new one', async () => {
		// Manually add a terminal that already exists with a matching cwd
		const cwd = URI.file('/worktree');
		const existingInstance = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		terminalInstances.set(existingInstance.instanceId, existingInstance);
		backgroundedInstances.add(existingInstance.instanceId);

		activeSessionObs.set(makeAgentSession({ worktree: cwd, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 0, 'should reuse existing terminal, not create a new one');
		assert.ok(showBackgroundCalls.includes(existingInstance.instanceId), 'should show the existing terminal');
	});

	test('does not background a restored terminal that is disposed before cwd resolves', async () => {
		let resolveInitialCwd: ((cwd: string) => void) | undefined;
		const restoredInstance = makeTerminalInstance(nextInstanceId++, '/restored');
		restoredInstance._testSetShellLaunchConfig({ attachPersistentProcess: {} as never } as ITerminalInstance['shellLaunchConfig']);
		restoredInstance.getInitialCwd = () => new Promise<string>(resolve => {
			resolveInitialCwd = resolve;
		});
		terminalInstances.set(restoredInstance.instanceId, restoredInstance);

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:active-session', worktree: URI.file('/active'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		onDidCreateInstance.fire(restoredInstance);
		restoredInstance._testSetDisposed(true);
		terminalInstances.delete(restoredInstance.instanceId);
		resolveInitialCwd?.('/other');
		await tick();

		assert.ok(!moveToBackgroundCalls.includes(restoredInstance.instanceId), 'disposed restored terminal should not be backgrounded');
		assert.ok(logService.traces.some(message => message.includes('Cannot hide restored terminal for /other; terminal') && message.includes('is no longer available')));
	});

	test('hides pre-existing terminal with non-matching cwd when session changes', async () => {
		// Manually add a terminal that already exists with a different cwd
		const otherInstance = makeTerminalInstance(nextInstanceId++, '/other/path');
		terminalInstances.set(otherInstance.instanceId, otherInstance);

		const cwd = URI.file('/worktree');
		activeSessionObs.set(makeAgentSession({ worktree: cwd, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		assert.ok(moveToBackgroundCalls.includes(otherInstance.instanceId), 'non-matching terminal should be backgrounded');
	});

	test('ensureTerminal finds a backgrounded terminal instead of creating a new one', async () => {
		const cwd = URI.file('/test-cwd');
		await contribution.ensureTerminal(cwd, false);
		const instanceId = activeInstanceSet[0];

		// Manually background it
		backgroundedInstances.add(instanceId);

		// ensureTerminal should find it by cwd, not create a new one
		const result = await contribution.ensureTerminal(cwd, false);

		assert.strictEqual(createdTerminals.length, 1, 'should not create a new terminal');
		assert.strictEqual(result[0].instanceId, instanceId, 'should return the existing backgrounded terminal');
	});

	test('does not reuse an untracked cwd match when it is already tracked to another session', async () => {
		const cwd = URI.file('/shared');
		const session1 = makeAgentSession({ sessionId: 'test:session-1', worktree: cwd, providerType: AgentSessionProviders.Background });
		const session2 = makeAgentSession({ sessionId: 'test:session-2', worktree: cwd, providerType: AgentSessionProviders.Background });

		activeSessionObs.set(session1, undefined);
		await tick();
		activeSessionObs.set(session2, undefined);
		await tick();

		assert.deepStrictEqual(createdTerminals.map(terminal => terminal.cwd.fsPath), [cwd.fsPath, cwd.fsPath]);
		assert.ok(backgroundedInstances.has(1), 'the first session terminal should be backgrounded');
		assert.ok(!backgroundedInstances.has(2), 'the second session terminal should stay visible');
	});

	test('visibility is determined by tracked session terminals when sessions share a cwd', async () => {
		const cwd = URI.file('/cwd');
		const session1 = makeAgentSession({ sessionId: 'test:session-1', worktree: cwd, providerType: AgentSessionProviders.Background });
		const session2 = makeAgentSession({ sessionId: 'test:session-2', worktree: cwd, providerType: AgentSessionProviders.Background });

		activeSessionObs.set(session1, undefined);
		await tick();
		activeSessionObs.set(session2, undefined);
		await tick();

		assert.ok(backgroundedInstances.has(1), 'session 1 terminal should be backgrounded when session 2 is active');
		assert.ok(!backgroundedInstances.has(2), 'session 2 terminal should be foreground');

		activeSessionObs.set(session1, undefined);
		await tick();

		assert.ok(!backgroundedInstances.has(1), 'session 1 terminal should be shown again when reactivated');
		assert.ok(backgroundedInstances.has(2), 'session 2 terminal should be backgrounded when session 1 is active');
	});

	test('updates active terminal when switching between sessions with existing terminals without command history', async () => {
		const cwdA = URI.file('/session-a');
		const cwdB = URI.file('/session-b');
		const sessionA = makeAgentSession({ sessionId: 'test:session-a', worktree: cwdA, providerType: AgentSessionProviders.Background });
		const sessionB = makeAgentSession({ sessionId: 'test:session-b', worktree: cwdB, providerType: AgentSessionProviders.Background });

		activeSessionObs.set(sessionA, undefined);
		await tick();
		assert.strictEqual(activeInstanceSet.at(-1), 1, 'terminal 1 should be active for session A');

		activeSessionObs.set(sessionB, undefined);
		await tick();
		assert.strictEqual(activeInstanceSet.at(-1), 2, 'terminal 2 should be active for session B');

		activeSessionObs.set(sessionA, undefined);
		await tick();
		assert.strictEqual(activeInstanceSet.at(-1), 1, 'terminal 1 should become active when switching back to session A');

		activeSessionObs.set(sessionB, undefined);
		await tick();
		assert.strictEqual(activeInstanceSet.at(-1), 2, 'terminal 2 should become active when switching back to session B');
	});

	// --- Most-recent-command active terminal selection ---

	test('sets the terminal with the most recent command as active after visibility update', async () => {
		const cwd = URI.file('/worktree');
		const t1 = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		const t2 = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		terminalInstances.set(t1.instanceId, t1);
		terminalInstances.set(t2.instanceId, t2);

		// t1 ran a command at timestamp 100, t2 at timestamp 200 (more recent)
		addCommandToInstance(t1, 100);
		addCommandToInstance(t2, 200);

		activeSessionObs.set(makeAgentSession({ worktree: cwd, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// The most recent setActiveInstance call should be for t2
		assert.strictEqual(activeInstanceSet.at(-1), t2.instanceId, 'should set the terminal with the most recent command as active');
	});

	test('does not change active instance when no terminals have command history', async () => {
		const cwd = URI.file('/worktree');
		const t1 = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		const t2 = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		terminalInstances.set(t1.instanceId, t1);
		terminalInstances.set(t2.instanceId, t2);

		const activeCountBefore = activeInstanceSet.length;

		activeSessionObs.set(makeAgentSession({ worktree: cwd, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// No setActiveInstance calls from visibility update since no commands were run
		assert.strictEqual(activeInstanceSet.length, activeCountBefore, 'should not call setActiveInstance when no command history exists');
	});

	// --- Remote agent host sessions ---

	test('uses the unwrapped repository path for a background session with a remote agent host repository', async () => {
		const remoteRepoUri = toAgentHostUri(URI.file('/Users/user/repo'), 'my-server');
		const session = makeAgentSession({ repository: remoteRepoUri, providerType: AgentSessionProviders.Background });
		activeSessionObs.set(session, undefined);
		await tick();

		assert.strictEqual(createdTerminals.length, 1, 'should create a terminal at the unwrapped repository path');
		assert.strictEqual(createdTerminals[0].cwd.fsPath, URI.file('/Users/user/repo').fsPath);
	});

	// --- Hidden tool terminals (hideFromUser) ---

	test('does not dispose hidden tool terminals when session is archived', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:regular-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal 1 (regular) at /worktree

		// Simulate a hidden tool terminal (created by run_in_terminal) at the same cwd
		const toolTerminal = makeTerminalInstance(nextInstanceId++, worktreeUri.fsPath);
		toolTerminal._testSetShellLaunchConfig({ hideFromUser: true } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(toolTerminal.instanceId, toolTerminal);

		// Archiving flips the active session away, so the archived session's
		// regular terminal is no longer the focused (active) terminal.
		const otherSession = makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background });
		activeSessionObs.set(otherSession, undefined);
		await tick();

		moveToBackgroundCalls.length = 0;

		const session = makeAgentSession({
			sessionId: 'test:regular-session',
			isArchived: true,
			worktree: worktreeUri,
			providerType: AgentSessionProviders.Background,
		});
		onDidChangeSessions.fire({ added: [], removed: [], changed: [session] });
		await tick();

		assert.deepStrictEqual({
			disposed: disposedInstances.map(instance => instance.instanceId),
			backgrounded: moveToBackgroundCalls,
			toolTerminalDisposed: toolTerminal.isDisposed,
		}, {
			disposed: [1],
			backgrounded: [],
			toolTerminalDisposed: false,
		});
	});

	test('does not dispose hidden tool terminals when session is removed', async () => {
		const worktreeUri = URI.file('/worktree');
		await contribution.ensureTerminal(worktreeUri, false, makeAgentSession({ sessionId: 'test:regular-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background })); // terminal 1 (regular) at /worktree, active

		const toolTerminal = makeTerminalInstance(nextInstanceId++, worktreeUri.fsPath);
		toolTerminal._testSetShellLaunchConfig({ hideFromUser: true } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(toolTerminal.instanceId, toolTerminal);

		// Switch focus away so the regular terminal is no longer the protected active instance.
		await contribution.ensureTerminal(URI.file('/other'), false, makeAgentSession({ sessionId: 'test:other-session', worktree: URI.file('/other'), providerType: AgentSessionProviders.Background })); // terminal at /other, active

		const session = makeAgentSession({ sessionId: 'test:regular-session', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
		await tick();

		assert.strictEqual(disposedInstances.length, 1, 'should dispose exactly one terminal');
		assert.notStrictEqual(disposedInstances[0].instanceId, toolTerminal.instanceId, 'should not dispose the tool terminal');
	});

	test('does not background hidden tool terminals during session switch', async () => {
		const cwd1 = URI.file('/cwd1');
		const cwd2 = URI.file('/cwd2');

		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-1', worktree: cwd1, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		// Add a hidden tool terminal at cwd1
		const toolTerminal = makeTerminalInstance(nextInstanceId++, cwd1.fsPath);
		toolTerminal._testSetShellLaunchConfig({ hideFromUser: true } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(toolTerminal.instanceId, toolTerminal);

		// Switch to cwd2
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:session-2', worktree: cwd2, providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		assert.ok(!moveToBackgroundCalls.includes(toolTerminal.instanceId), 'hidden tool terminal should not be moved to background');
	});

	test('does not include hidden tool terminals in ensureTerminal matches', async () => {
		const cwd = URI.file('/worktree');

		// Add a hidden tool terminal at the target cwd
		const toolTerminal = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		toolTerminal._testSetShellLaunchConfig({ hideFromUser: true } as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(toolTerminal.instanceId, toolTerminal);

		// ensureTerminal should not find the tool terminal, so it creates a new one
		await contribution.ensureTerminal(cwd, false);

		assert.strictEqual(createdTerminals.length, 1, 'should create a new terminal since tool terminal is hidden');
	});

	test('does not hide restored hidden tool terminals on session create', async () => {
		activeSessionObs.set(makeAgentSession({ sessionId: 'test:active-session', worktree: URI.file('/active'), providerType: AgentSessionProviders.Background }), undefined);
		await tick();

		const toolTerminal = makeTerminalInstance(nextInstanceId++, '/other');
		toolTerminal._testSetShellLaunchConfig({
			hideFromUser: true,
			attachPersistentProcess: {} as never,
		} as ITerminalInstance['shellLaunchConfig']);
		terminalInstances.set(toolTerminal.instanceId, toolTerminal);

		onDidCreateInstance.fire(toolTerminal);
		await tick();

		assert.ok(!moveToBackgroundCalls.includes(toolTerminal.instanceId), 'hidden tool terminal should not be moved to background on restore');
	});

	test('transfers tracked terminals when a session is replaced (graduation)', async () => {
		const worktreeUri = URI.file('/worktree');
		const untitledSession = makeAgentSession({ sessionId: 'test:untitled', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		const committedSession = makeAgentSession({ sessionId: 'test:committed', worktree: worktreeUri, providerType: AgentSessionProviders.Background });

		// Ensure a terminal for the untitled session
		await contribution.ensureTerminal(worktreeUri, false, untitledSession);
		assert.strictEqual(createdTerminals.length, 1);
		const terminalId = [...terminalInstances.keys()][0];

		// Fire onDidReplaceSession to transfer tracking
		onDidReplaceSession.fire({ from: untitledSession, to: committedSession });

		// Now removing the old session should not kill the terminal since
		// tracking was transferred to the committed session
		activeInstanceId = undefined; // terminal is not focused
		onDidChangeSessions.fire({ added: [], removed: [untitledSession], changed: [] });
		await tick();

		assert.strictEqual(disposedInstances.length, 0, 'terminal should survive graduation because tracking was transferred');
		assert.ok(terminalInstances.has(terminalId), 'terminal should still exist');

		// And ensureTerminal for the committed session should reuse, not create
		const result = await contribution.ensureTerminal(worktreeUri, false, committedSession);
		assert.strictEqual(createdTerminals.length, 1, 'should reuse the transferred terminal');
		assert.strictEqual(result[0].instanceId, terminalId);
	});

	test('keeps tracking terminals when a session is replaced by one with the same id, so deleting it later closes them', async () => {
		const worktreeUri = URI.file('/worktree');
		const draftSession = makeAgentSession({ sessionId: 'test:same', worktree: worktreeUri, providerType: AgentSessionProviders.Background });
		const committedSession = makeAgentSession({ sessionId: 'test:same', worktree: worktreeUri, providerType: AgentSessionProviders.Background });

		await contribution.ensureTerminal(worktreeUri, false, draftSession);
		onDidReplaceSession.fire({ from: draftSession, to: committedSession });

		// The user moved on to another session: the terminal went to the background.
		activeInstanceId = undefined;
		backgroundedInstances.add(1);
		onDidChangeSessions.fire({ added: [], removed: [committedSession], changed: [] });
		await tick();

		assert.deepStrictEqual(disposedInstances.map(instance => instance.instanceId), [1]);
	});

	test('cleans up tracked terminal ids when terminals are externally disposed', async () => {
		const worktreeUri = URI.file('/worktree');
		const session = makeAgentSession({ sessionId: 'test:session', worktree: worktreeUri, providerType: AgentSessionProviders.Background });

		// Ensure a terminal for the session
		await contribution.ensureTerminal(worktreeUri, false, session);
		assert.strictEqual(createdTerminals.length, 1);
		const instance = [...terminalInstances.values()][0] as TestTerminalInstance;

		// Externally dispose the terminal (user closes the tab)
		instance._testSetDisposed(true);
		terminalInstances.delete(instance.instanceId);
		onDidDisposeInstance.fire(instance);

		// Now ensureTerminal should create a new terminal since the tracked one was disposed
		const result = await contribution.ensureTerminal(worktreeUri, false, session);
		assert.strictEqual(createdTerminals.length, 2, 'should create a new terminal since the tracked one was disposed');
		assert.notStrictEqual(result[0].instanceId, instance.instanceId, 'should be a different terminal');
	});

	test('does not adopt a same-cwd terminal of another Agent Host', async () => {
		const cwd = URI.file('/worktree');
		sessionProviders.set('agenthost-one', { id: 'agenthost-one', remoteAddress: 'ssh-remote+one' } as unknown as ISessionsProvider);
		const otherHostTerminal = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		terminalInstances.set(otherHostTerminal.instanceId, otherHostTerminal);
		agentHostTerminalAddressById.set(otherHostTerminal.instanceId, 'ssh-remote+two');
		const session = makeAgentSession({ sessionId: 'test:host-one', providerId: 'agenthost-one', worktree: cwd, providerType: AgentSessionProviders.Background });

		const terminals = await contribution.ensureTerminal(cwd, false, session);

		assert.deepStrictEqual({
			terminals: terminals.map(terminal => terminal.instanceId),
			agentHostAddresses: agentHostTerminalAddresses,
		}, {
			terminals: [otherHostTerminal.instanceId + 1],
			agentHostAddresses: ['ssh-remote+one'],
		});
	});

	test('shows a local task terminal of a local Agent Host session after switching back to it', async () => {
		const cwd = URI.file('/worktree');
		const otherCwd = URI.file('/other-worktree');
		sessionProviders.set(LOCAL_AGENT_HOST_PROVIDER_ID, { id: LOCAL_AGENT_HOST_PROVIDER_ID } as unknown as ISessionsProvider);
		const session = makeAgentSession({ sessionId: 'test:local-host', providerId: LOCAL_AGENT_HOST_PROVIDER_ID, worktree: cwd, providerType: AgentSessionProviders.Background });
		const otherSession = makeAgentSession({ sessionId: 'test:other', worktree: otherCwd, providerType: AgentSessionProviders.Background });
		activeSessionObs.set(session, undefined);
		await tick();
		// A task terminal runs locally, in the session's folder, untracked by this contribution.
		const taskTerminal = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		terminalInstances.set(taskTerminal.instanceId, taskTerminal);

		activeSessionObs.set(otherSession, undefined);
		await tick();
		const hiddenWhileAway = backgroundedInstances.has(taskTerminal.instanceId);
		activeSessionObs.set(session, undefined);
		await tick();

		assert.deepStrictEqual({ agentHostAddresses: agentHostTerminalAddresses, hiddenWhileAway, visibleAfterReturn: !backgroundedInstances.has(taskTerminal.instanceId) }, {
			agentHostAddresses: ['__local__'],
			hiddenWhileAway: true,
			visibleAfterReturn: true,
		});
	});

	test('shows an Agent Host terminal that reports its session folder as a URI after switching back to the session', async () => {
		const cwd = URI.file('/worktree');
		sessionProviders.set('agenthost-one', { id: 'agenthost-one', remoteAddress: 'ssh-remote+one' } as unknown as ISessionsProvider);
		const session = makeAgentSession({ sessionId: 'test:host-one', providerId: 'agenthost-one', worktree: cwd, providerType: AgentSessionProviders.Background });
		const otherSession = makeAgentSession({ sessionId: 'test:other', worktree: URI.file('/other-worktree'), providerType: AgentSessionProviders.Background });
		activeSessionObs.set(session, undefined);
		await tick();
		// Such as the terminal that repairs the sandbox: created on the session's host, untracked by this contribution.
		const hostTerminal = makeTerminalInstance(nextInstanceId++, cwd.toString());
		terminalInstances.set(hostTerminal.instanceId, hostTerminal);
		agentHostTerminalAddressById.set(hostTerminal.instanceId, 'ssh-remote+one');

		activeSessionObs.set(otherSession, undefined);
		await tick();
		const hiddenWhileAway = backgroundedInstances.has(hostTerminal.instanceId);
		activeSessionObs.set(session, undefined);
		await tick();

		assert.deepStrictEqual({ hiddenWhileAway, visibleAfterReturn: !backgroundedInstances.has(hostTerminal.instanceId) }, {
			hiddenWhileAway: true,
			visibleAfterReturn: true,
		});
	});

	test('untracked restored terminals are visible alongside tracked terminals for the same session', async () => {
		const cwd = URI.file('/worktree');
		const session = makeAgentSession({ sessionId: 'test:session', worktree: cwd, providerType: AgentSessionProviders.Background });

		// Simulate a restored terminal at the same cwd (not tracked)
		const restoredTerminal = makeTerminalInstance(nextInstanceId++, cwd.fsPath);
		terminalInstances.set(restoredTerminal.instanceId, restoredTerminal);
		backgroundedInstances.add(restoredTerminal.instanceId);

		// Activate the session — this creates a tracked terminal
		activeSessionObs.set(session, undefined);
		await tick();

		// The restored terminal should have been shown (via cwd fallback)
		// rather than left in the background
		assert.ok(showBackgroundCalls.includes(restoredTerminal.instanceId), 'untracked restored terminal at matching cwd should be shown');
	});
});

suite('Sessions Terminal - Session Activity Bar', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('shows the terminal before the panel toggle in the panel group of the session activity bar', () => {
		const items = MenuRegistry.getMenuItems(Menus.SessionActivityBar).filter(isIMenuItem)
			.filter(item => item.group === SessionActivityBarGroup.Panel)
			// The entries of chat windows show only in windows with layout modes.
			.filter(item => !item.when?.keys().includes(LayoutModeContext.key))
			.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
		const terminal = items.find(item => item.command.id === TerminalCommandId.Focus);
		const evaluate = (expression: ContextKeyExpression | undefined, values: Record<string, ContextKeyValue>) => expression?.evaluate({ getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined } satisfies IContext) !== false;
		const terminalAvailable: Record<string, ContextKeyValue> = { [TerminalContextKeys.processSupported.key]: true };
		const terminalState = (values: Record<string, ContextKeyValue>) => ({ shows: evaluate(terminal?.when, values), enabled: evaluate(terminal?.command.precondition, values) });
		const checked = (values: Record<string, ContextKeyValue>) => evaluate(terminal?.command.toggled as ContextKeyExpression | undefined, values);

		assert.deepStrictEqual({
			// The panel toggle registers Show and Hide alternates under the same command, one shown at a time.
			items: items.map(item => `${item.group}:${item.order ?? 0} ${item.command.id}`),
			terminal: {
				available: terminalState(terminalAvailable),
				// Shown regardless of the layout actions setting, like the tab entries.
				layoutActionsOff: terminalState({ ...terminalAvailable, [`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`]: false }),
				created: terminalState({ [TerminalContextKeys.terminalHasBeenCreated.key]: true }),
				unavailable: terminalState({}),
				auxiliaryWindow: terminalState({ ...terminalAvailable, [IsAuxiliaryWindowContext.key]: true }),
				customView: terminalState({ ...terminalAvailable, [CustomViewVisibleContext.key]: true }),
			},
			// Checked while the panel shows the terminal, so activating the entry hides the panel.
			checked: {
				panelShowsTerminal: checked({ [PanelVisibleContext.key]: true, [ActivePanelContext.key]: TERMINAL_VIEW_ID }),
				panelShowsOtherView: checked({ [PanelVisibleContext.key]: true, [ActivePanelContext.key]: 'workbench.panel.output' }),
				panelHidden: checked({ [PanelVisibleContext.key]: false, [ActivePanelContext.key]: TERMINAL_VIEW_ID }),
			},
		}, {
			items: [
				`2_panel:0 ${TerminalCommandId.Focus}`,
				'2_panel:1 workbench.action.togglePanel',
				'2_panel:1 workbench.action.togglePanel',
			],
			terminal: {
				available: { shows: true, enabled: true },
				layoutActionsOff: { shows: true, enabled: true },
				created: { shows: true, enabled: true },
				unavailable: { shows: false, enabled: true },
				auxiliaryWindow: { shows: false, enabled: true },
				customView: { shows: true, enabled: false },
			},
			checked: { panelShowsTerminal: true, panelShowsOtherView: false, panelHidden: false },
		});
	});

});

function tick(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}
