/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IDimension } from '../../../../../base/browser/dom.js';
import { constObservable, derived, IObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IChatWindowService } from '../../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyValue, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspace, IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../../workbench/common/views.js';
import { EditorWorkingSetScope, ICloseEditorOptions, IEditorGroup, IEditorGroupContextKeyProvider, IEditorGroupsService, IEditorPart, IEditorReplacement, IEditorWorkingSet, IEditorWorkingSetOptions, IEditorWorkingSetScopeOptions } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorsChangeEvent, IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { IResolvedUntitledTextEditorModel, IUntitledTextEditorModel } from '../../../../../workbench/services/untitled/common/untitledTextEditorModel.js';
import { IUntitledTextEditorService } from '../../../../../workbench/services/untitled/common/untitledTextEditorService.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../../../workbench/services/panecomposite/browser/panecomposite.js';
import { IPaneComposite } from '../../../../../workbench/common/panecomposite.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IDecorationsService } from '../../../../../workbench/services/decorations/common/decorations.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { GroupModelChangeKind, IEditorWillOpenEvent, IUntypedEditorInput, isResourceEditorInput } from '../../../../../workbench/common/editor.js';
import { IChatDeletedEvent, ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat, sessionHostServiceOf, stubSessionHostsFromSessionsService, testGridPanes } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsPartService } from '../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { SESSIONS_LAYOUT_SCOPE_SETTING, ChatLayoutMode, ChatLayoutPresentation } from '../../../../common/chatLayout.js';
import { IAgentWorkbenchLayoutService, ISidePaneToggleEvent } from '../../../../browser/workbench.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { ChatInteractivity, IChat, ISession, ISessionChangeset, ISessionFileChange, ISessionWorkspace, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionChangesService, SessionChangesService } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { CHANGES_VIEW_CONTAINER_ID } from '../../../../../workbench/contrib/sessions/common/changes.js';
import { SESSIONS_FILES_CONTAINER_ID } from '../../../../../workbench/contrib/files/common/files.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { TestStorageService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { ILifecycleService } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IChangesViewService } from '../../../../../workbench/contrib/sessions/common/changesViewService.js';
import { ISessionEditorWorkingSetService, SessionEditorWorkingSetService } from '../../common/sessionEditorWorkingSet.js';
import { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { GitHubPullRequestCIModel } from '../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestCIModel.js';
import { IGitHubCICheck } from '../../../../../workbench/contrib/sessions/common/github/types.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';

type SidePaneComposition = { readonly editor: boolean; readonly auxiliaryBar: boolean };

export function makeChange(filePath: string): ISessionFileChange {
	return { uri: URI.file(filePath), insertions: 1, deletions: 0 };
}

/** A minimal pane composite identified only by its id, for the panel-view capture. */
export function makePaneComposite(id: string): IPaneComposite {
	return new class extends mock<IPaneComposite>() {
		override getId() { return id; }
	};
}

/** A minimal editor input for tests, identified only by its resource. */
export class TestStubEditorInput extends EditorInput {
	constructor(private readonly _resource: URI, private readonly _options?: { readonly dirty?: boolean; readonly nonRestorable?: boolean }) { super(); }
	override get typeId(): string { return 'test.stubEditor'; }
	override get resource(): URI { return this._resource; }
	override isDirty(): boolean { return this._options?.dirty ?? false; }
	override toUntyped(): IUntypedEditorInput | undefined { return this._options?.nonRestorable ? undefined : { resource: this._resource }; }
}

/** The workspace of a test session: a folder `/repo` of no repository. */
export function makeTestWorkspace(): ISessionWorkspace {
	return {
		uri: URI.file('/repo'),
		label: 'test',
		icon: Codicon.repo,
		folders: [{
			root: URI.file('/repo'),
			workingDirectory: URI.file('/repo'),
			name: 'repo',
			description: undefined,
			gitRepository: undefined,
		}],
		requiresWorkspaceTrust: false,
		isVirtualWorkspace: false,
	};
}

export function makeSession(resource: URI, opts?: {
	status?: SessionStatus;
	isCreated?: boolean;
	changes?: readonly ISessionFileChange[];
	workspace?: ISessionWorkspace;
	chatWorkspace?: ISessionWorkspace;
	isQuickChat?: boolean;
}): ITestSessionWithChat {
	// A session is created once it is no longer untitled: `isCreated` alone picks the status that says so.
	const status = observableValue('status', opts?.status ?? (opts?.isCreated === false ? SessionStatus.Untitled : SessionStatus.Completed));
	const workspace = observableValue<ISessionWorkspace | undefined>('workspace', opts?.workspace ?? (opts?.isQuickChat ? undefined : makeTestWorkspace()));
	const chat: IChat = {
		resource,
		createdAt: new Date(),
		workspace: opts?.chatWorkspace ? constObservable(opts.chatWorkspace) : workspace,
		title: observableValue('title', 'Test'),
		updatedAt: observableValue('updatedAt', new Date()),
		status,
		checkpoints: observableValue('checkpoints', undefined),
		changes: observableValue('changes', opts?.changes ?? []),
		changesets: constObservable([]),
		modelId: observableValue('modelId', undefined),
		modelSource: observableValue('modelSource', undefined),
		mode: observableValue('mode', undefined),
		isArchived: observableValue('isArchived', false),
		isRead: observableValue('isRead', true),
		interactivity: observableValue('interactivity', ChatInteractivity.Full),
		lastTurnEnd: observableValue('lastTurnEnd', undefined),
		description: observableValue('description', undefined),
	};

	return {
		sessionId: `test:${resource.toString()}`,
		resource,
		providerId: 'test',
		sessionType: 'local',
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
		loading: observableValue('loading', false),
		isArchived: chat.isArchived,
		isRead: chat.isRead,
		lastTurnEnd: chat.lastTurnEnd,
		description: chat.description,
		chats: observableValue('chats', [chat]),
		activeChat: observableValue('activeChat', chat),
		mainChat: constObservable(chat),
		capabilities: constObservable({ supportsMultipleChats: false }),
		isCreated: status.map(status => status !== SessionStatus.Untitled),
		sticky: observableValue('sticky', false),
		openChats: observableValue('openChats', [chat]),
		closedChats: constObservable([]),
		lastClosedChat: undefined,
		visibleChatTabs: constObservable([chat]),
		shouldShowChatTabs: constObservable(false),
		isQuickChat: constObservable(opts?.isQuickChat ?? false),
	};
}

export function addPeerChat(session: ITestSessionWithChat, resource: URI, opts?: { readonly title?: string; readonly status?: IObservable<SessionStatus>; readonly workspace?: ISessionWorkspace }): IChat {
	const mainChat = session.mainChat.get();
	const chat: IChat = {
		resource,
		createdAt: new Date(),
		workspace: opts?.workspace ? constObservable(opts.workspace) : mainChat.workspace,
		title: observableValue('title', opts?.title ?? 'Peer'),
		updatedAt: observableValue('updatedAt', new Date()),
		status: opts?.status ?? observableValue('status', SessionStatus.Completed),
		checkpoints: observableValue('checkpoints', undefined),
		changes: observableValue('changes', []),
		changesets: constObservable([]),
		modelId: observableValue('modelId', undefined),
		modelSource: observableValue('modelSource', undefined),
		mode: observableValue('mode', undefined),
		isArchived: observableValue('isArchived', false),
		isRead: observableValue('isRead', true),
		interactivity: observableValue('interactivity', ChatInteractivity.Full),
		lastTurnEnd: observableValue('lastTurnEnd', undefined),
		description: observableValue('description', undefined),
	};
	(session.chats as ISettableObservable<readonly IChat[]>).set([...session.chats.get(), chat], undefined);
	return chat;
}

export function setActiveChat(session: ITestSessionWithChat, chat: IChat): void {
	(session.activeChat as ISettableObservable<IChat>).set(chat, undefined);
}

/** A quick chat, without a workspace, with a child chat that works in a folder of its own, such as a nested session started in a folder. */
export function makeQuickChatWithWorkspaceChild(): { readonly session: ITestSessionWithChat; readonly parent: IChat; readonly child: IChat } {
	const session = makeSession(URI.parse('session:quick'), { isQuickChat: true });
	const child = addPeerChat(session, URI.parse('session:quick-child'), { title: 'Child', workspace: makeTestWorkspace() });
	return { session, parent: session.mainChat.get(), child };
}

export interface ICreateOptions {
	readonly useModal?: 'off' | 'some' | 'all';
	readonly workspaceFolders?: readonly { readonly uri: URI }[];
	readonly layoutState?: readonly object[];
	readonly sidePaneVisibilityState?: {
		readonly editorVisible: boolean;
		readonly auxiliaryBarVisible: boolean;
	} | {
		readonly newSession: { readonly editorVisible: boolean; readonly auxiliaryBarVisible: boolean };
		readonly existingSession: { readonly editorVisible: boolean; readonly auxiliaryBarVisible: boolean };
	};
	/** When set, `openView`/`openViewContainer` reveal the auxiliary bar (mirroring production) so navigation reveals can be exercised. */
	readonly revealAuxiliaryBarOnOpen?: boolean;
	/** Initial main container width (defaults to 2000). */
	readonly mainContainerWidth?: number;
	/** Initial part visibility overrides applied before the controller is constructed (mirrors restored layout after a reload). */
	readonly initialPartVisibility?: ReadonlyMap<Parts, boolean>;
	/** IDs of aux-bar view containers active at construction (defaults to Changes + Files). Empty ⇒ no active aux containers (e.g. a quick chat). */
	readonly activeAuxViewContainerIds?: readonly string[];
	/** When set, resolves the lifecycle `Restored` phase so a desktop controller's managed-tab / detail-panel behaviour activates. */
	readonly activateAux?: boolean;
	/** When true, the layout service reports desktop layout (drives base desktop branches). */
	readonly desktopLayout?: boolean;
	readonly floatingDetails?: boolean;
	readonly chatLayoutMode?: ChatLayoutMode;
}

/**
 * Mutable test harness shared by the base / desktop / mobile controller test
 * suites. Mocks read the mutable fields on each call, so a test can reassign
 * (e.g. `harness.openedViews = []`) or mutate them between actions.
 */
export interface ITestLayoutHarness {
	readonly instaService: TestInstantiationService;
	readonly layoutService: IAgentWorkbenchLayoutService;
	storageService: TestStorageService;
	activeSessionObs: ISettableObservable<ITestSessionWithChat | undefined>;
	selectedChangesObs: ISettableObservable<readonly ISessionFileChange[] | undefined>;
	changesetLoadingObs: ISettableObservable<boolean>;
	ciChecksObs: ISettableObservable<readonly IGitHubCICheck[]>;
	visibleSessionsObs: ISettableObservable<readonly (ITestSessionWithChat | undefined)[]>;
	additionalShownChatsObs: ISettableObservable<number>;
	/** Whether a pane is maximized; tests hide the chats of the other panes with {@link additionalShownChatsObs}. */
	paneMaximizedObs: ISettableObservable<boolean>;
	onDidChangeSessions: Emitter<ISessionsChangeEvent>;
	onDidReplaceSession: Emitter<{ readonly from: ISession; readonly to: ISession }>;
	onDidDeleteChat: Emitter<IChatDeletedEvent>;
	onDidDiscardNewSession: Emitter<ISession>;
	onDidReplaceNewDraftSession: Emitter<{ readonly from: ISession; readonly to: ISession }>;
	readonly chatLayoutPresentation: ChatLayoutPresentation;
	chatLayoutIsPhoneObs: ISettableObservable<boolean>;
	onDidChangePartVisibility: Emitter<IPartVisibilityChangeEvent>;
	onWillToggleSidePane: Emitter<void>;
	onDidToggleSidePane: Emitter<ISidePaneToggleEvent>;
	onDidRevealSidePane: Emitter<void>;
	onDidChangeEditorMaximized: Emitter<void>;
	onDidActiveEditorChange: Emitter<void>;
	onWillOpenEditor: Emitter<IEditorWillOpenEvent>;
	onWillCloseEditor: Emitter<{ editor: EditorInput }>;
	onDidCloseEditor: Emitter<{ editor: EditorInput; groupId?: number }>;
	onDidEditorsChange: Emitter<IEditorsChangeEvent | void>;
	onDidLayoutMainContainer: Emitter<IDimension>;
	onDidChangeViewContainerVisibility: Emitter<{ id: string; visible: boolean; location: ViewContainerLocation }>;
	onDidChangeActiveViewDescriptors: Emitter<void>;
	/** Fires a pane composite (view) opening in a part, driving the per-session panel-view capture. */
	onDidPaneCompositeOpen: Emitter<{ composite: IPaneComposite; viewContainerLocation: ViewContainerLocation }>;
	/** Records every `openPaneComposite` call the controller makes to restore a session's panel view. */
	openPaneCompositeCalls: { id: string | undefined; location: ViewContainerLocation }[];
	/** IDs of aux-bar view containers that are currently active (shown as a tab). */
	activeAuxViewContainerIds: string[];
	mainContainerWidth: number;
	editorMaximized: boolean;
	setEditorMaximizedCalls: boolean[];
	toggleSidePaneCalls: number;
	sidePaneStateBeforeHide: SidePaneComposition | undefined;
	partVisibility: Map<Parts, boolean>;
	partSizes: Map<Parts, IDimension>;
	openedViewContainers: string[];
	openedViews: string[];
	setPartHiddenCalls: { hidden: boolean; part: Parts }[];
	/** Value returned by the layout service's `isEditorRevealedExplicitly()` mock. */
	editorRevealedExplicitly: boolean;
	/** Current suppression depth for `suppressEditorPartAutoVisibility()`. */
	editorPartAutoVisibilitySuppressionDepth: number;
	/** Whether the lifecycle `Restored` phase has resolved (activates desktop managed-tab / detail-panel behaviour). */
	activateAux: boolean;
	/** Editors in the main part's active group (drives the desktop managed-tab logic). */
	activeGroupEditors: EditorInput[];
	/** Fires when the active editor group begins disposal. */
	onWillDisposeActiveGroup: Emitter<void>;
	/** Records editors closed via `IEditorService.closeEditors`. */
	closedEditors: EditorInput[];
	/** Records untyped editors reopened via `IEditorService.openEditors`. */
	openedEditors: IUntypedEditorInput[];
	/** Records the depth-at-close for each `closeEditors` call, to assert layout-driven closes happen while suppressed. */
	closeSuppressionFlags: boolean[];
	/** Records whether each `closeEditors` call forces lifecycle cleanup. */
	closeForceFlags: boolean[];
	activePaneCompositeId: string | undefined;
	pinnedAuxiliaryBarContainerIds: string[];
	visibleEditorsList: readonly unknown[];
	activeEditorResource: URI | undefined;
	/** Whether the editor groups have content (drives `hasEditors` in `toggleSidePane`). */
	editorGroupsHaveContent: boolean;
	/** Records every `applyWorkingSet` call made by the controller. */
	applyWorkingSetCalls: (IEditorWorkingSet | 'empty')[];
	applyWorkingSetScopes: (EditorWorkingSetScope | undefined)[];
	saveWorkingSetCalls: string[];
	saveWorkingSetScopes: (EditorWorkingSetScope | undefined)[];
	/** Editors in a non-main group (e.g. a floating auxiliary window). */
	externalGroupEditors: EditorInput[];
	additionalEditorParts: IEditorPart[];
	/** Untitled editors bound to a file path and their text; reverting one removes it from the active group. */
	untitledWithPath: { readonly resource: URI; readonly content: string }[];
	revertedUntitledResources: URI[];
	deleteWorkingSetCalls: string[];
	workspaceFolders: { readonly uri: URI }[];
	onDidChangeWorkspaceFolders: Emitter<void>;
	/**
	 * Optional callback invoked synchronously during `applyWorkingSet`, allowing
	 * tests to simulate external visibility changes (e.g. the desktop detail
	 * panel) while `_isRestoringSessionLayout` is true.
	 */
	onApplyWorkingSet?: (workingSet: IEditorWorkingSet | 'empty') => void;
	/**
	 * Optional async hook awaited at the start of `openChangesEditor`, letting a
	 * test pause a managed-tab reconcile mid-open (e.g. to switch sessions and
	 * assert the superseded reconcile's intents do not leak).
	 */
	onOpenChangesEditor?: () => Promise<void> | void;
	/** Optional async hook awaited before `closeEditors` mutates the group. */
	onCloseEditors?: () => Promise<void> | void;
	/** Optional async hook awaited before `replaceEditors` mutates the group. */
	onReplaceEditors?: (replacements: IEditorReplacement[]) => Promise<void> | void;
	/** Records every `openChangesEditor` call for assertions (session + whether active). */
	openChangesEditorCalls: { sessionResource: URI; active: boolean }[];
	readonly sessionChangesService: ISessionChangesService;
	readonly contextKeyService: MockContextKeyService;
	readonly editorWorkingSetService: ISessionEditorWorkingSetService;
	activeEditorInput?: EditorInput;
}

export function createTestHarness(store: DisposableStore, options: ICreateOptions = {}): ITestLayoutHarness {
	const instaService = store.add(new TestInstantiationService());

	const storageService = store.add(new TestStorageService());
	if (options.layoutState) {
		const raw = JSON.stringify(options.layoutState);
		// The same harness serves base/mobile and desktop controller tests.
		storageService.store('sessions.layoutState', raw, StorageScope.WORKSPACE, 0);
		storageService.store('sessions.singlePane.layoutState', raw, StorageScope.WORKSPACE, 0);
	}
	if (options.sidePaneVisibilityState) {
		storageService.store('sessions.singlePane.sidePaneVisibility', JSON.stringify(options.sidePaneVisibilityState), StorageScope.WORKSPACE, 0);
	}
	instaService.stub(IStorageService, storageService);

	const configService = new TestConfigurationService();
	configService.setUserConfiguration('workbench.editor.useModal', options.useModal ?? 'all');
	configService.setUserConfiguration(SESSIONS_LAYOUT_SCOPE_SETTING, options.chatLayoutMode ?? 'session-shared');
	instaService.stub(IConfigurationService, configService);
	const contextKeyService = store.add(new MockContextKeyService());
	instaService.stub(IContextKeyService, contextKeyService);
	instaService.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
		override publicLog2(): void { }
	});
	instaService.stub(ILogService, store.add(new NullLogService()));
	const editorWorkingSetService = new SessionEditorWorkingSetService();
	instaService.stub(ISessionEditorWorkingSetService, editorWorkingSetService);

	const chatLayoutIsPhoneObs = observableValue<boolean>('chatLayoutIsPhone', false);
	const chatLayoutPresentation = store.add(new ChatLayoutPresentation(configService, options.desktopLayout ?? false, chatLayoutIsPhoneObs));

	const harness: ITestLayoutHarness = {
		instaService,
		get layoutService() { return layoutService; },
		storageService,
		activeSessionObs: observableValue<ITestSessionWithChat | undefined>('activeSession', undefined),
		selectedChangesObs: observableValue<readonly ISessionFileChange[] | undefined>('selectedChanges', undefined),
		changesetLoadingObs: observableValue('changesetLoading', false),
		ciChecksObs: observableValue<readonly IGitHubCICheck[]>('ciChecks', []),
		visibleSessionsObs: observableValue<readonly (ITestSessionWithChat | undefined)[]>('visibleSessions', []),
		additionalShownChatsObs: observableValue('additionalShownChats', 0),
		paneMaximizedObs: observableValue('paneMaximized', false),
		onDidChangeSessions: store.add(new Emitter<ISessionsChangeEvent>()),
		onDidReplaceSession: store.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>()),
		onDidDeleteChat: store.add(new Emitter<IChatDeletedEvent>()),
		onDidDiscardNewSession: store.add(new Emitter<ISession>()),
		onDidReplaceNewDraftSession: store.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>()),
		chatLayoutPresentation,
		chatLayoutIsPhoneObs,
		onDidChangePartVisibility: store.add(new Emitter<IPartVisibilityChangeEvent>()),
		onWillToggleSidePane: store.add(new Emitter<void>()),
		onDidToggleSidePane: store.add(new Emitter<ISidePaneToggleEvent>()),
		onDidRevealSidePane: store.add(new Emitter<void>()),
		onDidChangeEditorMaximized: store.add(new Emitter<void>()),
		onDidActiveEditorChange: store.add(new Emitter<void>()),
		onWillOpenEditor: store.add(new Emitter<IEditorWillOpenEvent>()),
		onWillCloseEditor: store.add(new Emitter<{ editor: EditorInput }>()),
		onDidCloseEditor: store.add(new Emitter<{ editor: EditorInput; groupId?: number }>()),
		onDidEditorsChange: store.add(new Emitter<IEditorsChangeEvent | void>()),
		onDidLayoutMainContainer: store.add(new Emitter<IDimension>()),
		onDidChangeViewContainerVisibility: store.add(new Emitter<{ id: string; visible: boolean; location: ViewContainerLocation }>()),
		onDidChangeActiveViewDescriptors: store.add(new Emitter<void>()),
		onDidPaneCompositeOpen: store.add(new Emitter<{ composite: IPaneComposite; viewContainerLocation: ViewContainerLocation }>()),
		openPaneCompositeCalls: [],
		activeAuxViewContainerIds: options.activeAuxViewContainerIds ? [...options.activeAuxViewContainerIds] : [CHANGES_VIEW_CONTAINER_ID, SESSIONS_FILES_CONTAINER_ID],
		mainContainerWidth: options.mainContainerWidth ?? 2000,
		editorMaximized: false,
		setEditorMaximizedCalls: [],
		toggleSidePaneCalls: 0,
		sidePaneStateBeforeHide: undefined,
		partVisibility: new Map<Parts, boolean>([
			[Parts.AUXILIARYBAR_PART, true],
			[Parts.PANEL_PART, false],
			[Parts.EDITOR_PART, true],
			[Parts.CUSTOM_VIEW_GRID_PART, false],
			...(options.initialPartVisibility ?? []),
		]),
		partSizes: new Map<Parts, IDimension>([
			[Parts.EDITOR_PART, { width: 300, height: 800 }],
		]),
		openedViewContainers: [],
		openedViews: [],
		setPartHiddenCalls: [],
		editorRevealedExplicitly: false,
		editorPartAutoVisibilitySuppressionDepth: 0,
		activateAux: options.activateAux ?? false,
		activeGroupEditors: [],
		onWillDisposeActiveGroup: store.add(new Emitter<void>()),
		closedEditors: [],
		openedEditors: [],
		closeSuppressionFlags: [],
		closeForceFlags: [],
		activePaneCompositeId: undefined,
		pinnedAuxiliaryBarContainerIds: [SESSIONS_FILES_CONTAINER_ID, CHANGES_VIEW_CONTAINER_ID],
		visibleEditorsList: [],
		activeEditorResource: undefined,
		activeEditorInput: undefined,
		editorGroupsHaveContent: true,
		applyWorkingSetCalls: [],
		applyWorkingSetScopes: [],
		saveWorkingSetCalls: [],
		saveWorkingSetScopes: [],
		externalGroupEditors: [],
		additionalEditorParts: [],
		untitledWithPath: [],
		revertedUntitledResources: [],
		deleteWorkingSetCalls: [],
		workspaceFolders: options.workspaceFolders ? [...options.workspaceFolders] : [],
		onDidChangeWorkspaceFolders: store.add(new Emitter<void>()),
		openChangesEditorCalls: [],
		sessionChangesService: store.add(new SessionChangesService(new class extends mock<IEditorService>() { }, instaService, new class extends mock<IAgentWorkbenchLayoutService>() {
			override get agentWorkbenchLayout(): AgentWorkbenchLayout { return options.desktopLayout ? AgentWorkbenchLayout.Desktop : AgentWorkbenchLayout.Mobile; }
		}, new class extends mock<IChangesViewService>() {
			override readonly activeSessionResourceObs = constObservable<URI | undefined>(undefined);
			override readonly activeSessionChangesetObs = constObservable<ISessionChangeset | undefined>(undefined);
			override readonly activeSessionChangesObs = constObservable<readonly ISessionFileChange[]>([]);
		}, sessionHostServiceOf(store, { mainWindowActiveSession: constObservable(undefined), gridShown: constObservable([]), windowSessions: constObservable([]) }), focusedSessionHostServiceOf(constObservable(undefined)), new class extends mock<ISessionsService>() {
			override isActivePane() { return false; }
			override isDetachedPane() { return false; }
		}, new class extends mock<ISessionsManagementService>() { }, new class extends mock<IDecorationsService>() {
			override registerDecorationsProvider() { return toDisposable(() => { }); }
		}, new NullLogService())),
		contextKeyService,
		editorWorkingSetService,
	};

	const testActiveGroup: IEditorGroup = new class extends mock<IEditorGroup>() {
		override readonly id = 1;
		override get editors() { return harness.activeGroupEditors as IEditorGroup['editors']; }
		override readonly onWillDispose = harness.onWillDisposeActiveGroup.event;
		override readonly onWillCloseEditor = harness.onWillCloseEditor.event as IEditorGroup['onWillCloseEditor'];
		override get count() { return harness.activeGroupEditors.length; }
		override get isEmpty() { return harness.activeGroupEditors.length === 0; }
		override get activeEditor() { return harness.activeEditorInput ?? null; }
		override contains(editor: EditorInput) { return harness.activeGroupEditors.includes(editor as EditorInput); }
		override findEditors(resource: URI) { return harness.activeGroupEditors.filter(editor => isEqual(editor.resource, resource)); }
		override isPinned() { return true; }
		override pinEditor() { }
		override getIndexOfEditor(editor: EditorInput) { return harness.activeGroupEditors.indexOf(editor); }
		override async replaceEditors(replacements: IEditorReplacement[]) {
			for (const replacement of replacements) {
				store.add(replacement.replacement);
			}
			await harness.onReplaceEditors?.(replacements);
			for (const replacement of replacements) {
				const index = harness.activeGroupEditors.indexOf(replacement.editor);
				if (index === -1) {
					continue;
				}
				harness.activeGroupEditors.splice(index, 1, replacement.replacement);
				if (harness.activeEditorInput === replacement.editor) {
					harness.activeEditorInput = replacement.replacement;
				}
			}
			harness.onDidEditorsChange.fire();
		}
		override moveEditor(editor: EditorInput, _target: IEditorGroup, options?: { index?: number }) {
			const currentIndex = harness.activeGroupEditors.indexOf(editor);
			if (currentIndex === -1) {
				return false;
			}
			harness.activeGroupEditors.splice(currentIndex, 1);
			const targetIndex = Math.max(0, Math.min(options?.index ?? harness.activeGroupEditors.length, harness.activeGroupEditors.length));
			harness.activeGroupEditors.splice(targetIndex, 0, editor);
			return true;
		}
	};

	instaService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
		override readonly onDidChangeSessions = harness.onDidChangeSessions.event;
		override readonly onDidReplaceSession = harness.onDidReplaceSession.event;
		override readonly onDidDeleteChat = harness.onDidDeleteChat.event;
		override readonly onDidDiscardNewSession = harness.onDidDiscardNewSession.event;
		override readonly onDidReplaceNewDraftSession = harness.onDidReplaceNewDraftSession.event;
		override getSessions() { return []; }
	});
	instaService.stub(ISessionsService, new class extends mock<ISessionsService>() {
		readonly activeSession = harness.activeSessionObs;
		readonly mainWindowActiveSession = harness.activeSessionObs;
		readonly gridShown = harness.visibleSessionsObs;
		override readonly slotPanes = testGridPanes(harness.visibleSessionsObs);
		override readonly panes = this.slotPanes;
		readonly windowSessions = constObservable([]);
	});
	stubSessionHostsFromSessionsService(instaService);
	instaService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
		override readonly shownChatCount = derived(reader =>
			harness.visibleSessionsObs.read(reader).length + harness.additionalShownChatsObs.read(reader));
		override readonly isPaneMaximized = harness.paneMaximizedObs;
	});

	instaService.stub(ISessionChangesService, new class extends mock<ISessionChangesService>() {
		override readonly activeSessionUncommittedChangesCountObs = harness.sessionChangesService.activeSessionUncommittedChangesCountObs;
		override getChangesEditorResource(sessionResource: URI): URI { return harness.sessionChangesService.getChangesEditorResource(sessionResource); }
		override getChangesEditorFileCount(editorResource: URI) { return harness.sessionChangesService.getChangesEditorFileCount(editorResource); }
		override getSessionResource(editorResource: URI): URI | undefined { return harness.sessionChangesService.getSessionResource(editorResource); }
		override getChatResource(editorResource: URI): URI | undefined { return harness.sessionChangesService.getChatResource(editorResource); }
		override async openChangesEditor(sessionResource: URI, options?: { index?: number; inactive?: boolean }): Promise<IEditorGroup> {
			harness.openChangesEditorCalls.push({ sessionResource, active: !options?.inactive });
			if (harness.onOpenChangesEditor) {
				await harness.onOpenChangesEditor();
			}
			const resource = harness.sessionChangesService.getChangesEditorResource(sessionResource);
			let editor = harness.activeGroupEditors.find(e => e.resource && isEqual(e.resource, resource));
			if (!editor) {
				editor = store.add(new TestStubEditorInput(resource));
				const index = options?.index;
				if (typeof index === 'number' && index >= 0 && index <= harness.activeGroupEditors.length) {
					harness.activeGroupEditors.splice(index, 0, editor);
				} else {
					harness.activeGroupEditors.push(editor);
				}
			}
			// Mirror the workbench: a non-inactive open makes the editor active.
			if (!options?.inactive) {
				harness.activeEditorInput = editor;
				harness.onDidActiveEditorChange.fire();
			}
			return testActiveGroup;
		}
	});
	instaService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
		override readonly activeSessionChangesetLoadingObs = harness.changesetLoadingObs;
		override readonly activeSessionChangesObs = derived(reader => harness.selectedChangesObs.read(reader)
			?? harness.activeSessionObs.read(reader)?.activeChat.read(reader).changes.read(reader) ?? []);
		override setChangesetId(): void { }
	});
	instaService.stub(IGitHubService, new class extends mock<IGitHubService>() {
		override activeSessionPullRequestCIObs = constObservable(new class extends mock<GitHubPullRequestCIModel>() {
			override readonly checks = harness.ciChecksObs;
		}());
		override getSessionPullRequest(): ReturnType<IGitHubService['getSessionPullRequest']> {
			return { pullRequestObs: constObservable(undefined), pullRequestCIObs: this.activeSessionPullRequestCIObs, pullRequestReviewThreadsObs: constObservable(undefined) };
		}
	});
	instaService.stub(ILifecycleService, new class extends mock<ILifecycleService>() {
		// Resolves only when a test opts in via `activateAux`, so the desktop
		// managed-tab / detail-panel behaviour is not spun up otherwise.
		override when(): Promise<void> { return harness.activateAux ? Promise.resolve() : new Promise<void>(() => { }); }
	});

	let floatingDetails = options.floatingDetails ?? false;
	const floatingDetailsChanges = store.add(new Emitter<boolean>());
	const layoutService = new class extends mock<IWorkbenchLayoutService>() {
		readonly onDidChangeAuxiliaryBarFloating = floatingDetailsChanges.event;
		isAuxiliaryBarFloating(): boolean { return floatingDetails; }
		setAuxiliaryBarFloating(enabled: boolean): void {
			if (floatingDetails !== enabled) {
				floatingDetails = enabled;
				floatingDetailsChanges.fire(enabled);
			}
		}
		override isVisible(part: Parts): boolean {
			return harness.partVisibility.get(part) ?? true;
		}
		override setPartHidden(hidden: boolean, part: Parts, skipSidePaneReveal: boolean = false): void {
			harness.setPartHiddenCalls.push({ hidden, part });
			const wasVisible = harness.partVisibility.get(part) ?? true;
			const sidePaneWasClosed = !(harness.partVisibility.get(Parts.EDITOR_PART) ?? true) && !(harness.partVisibility.get(Parts.AUXILIARYBAR_PART) ?? true);
			harness.partVisibility.set(part, !hidden);
			// Mirror production: fire the visibility change synchronously when it actually changes
			if (wasVisible === hidden) {
				harness.onDidChangePartVisibility.fire({ partId: part, visible: !hidden });
				if (!skipSidePaneReveal && !hidden && sidePaneWasClosed && (part === Parts.EDITOR_PART || part === Parts.AUXILIARYBAR_PART)) {
					harness.onDidRevealSidePane.fire();
				}
			}
		}
		override hasFocus(_part: Parts): boolean { return false; }
		override focusPart(_part: Parts, _targetWindow?: Window): void { }
		override getSize(part: Parts): IDimension {
			return harness.partSizes.get(part) ?? { width: 0, height: 0 };
		}
		suppressEditorPartAutoVisibility(): IDisposable {
			harness.editorPartAutoVisibilitySuppressionDepth++;
			return toDisposable(() => harness.editorPartAutoVisibilitySuppressionDepth--);
		}
		isEditorPartAutoVisibilitySuppressed(): boolean {
			return harness.editorPartAutoVisibilitySuppressionDepth > 0;
		}
		setAuxiliaryBarHiddenForResize(hidden: boolean): void {
			const wasVisible = harness.partVisibility.get(Parts.AUXILIARYBAR_PART) ?? true;
			harness.setPartHiddenCalls.push({ hidden, part: Parts.AUXILIARYBAR_PART });
			harness.partVisibility.set(Parts.AUXILIARYBAR_PART, !hidden);
			if (wasVisible === hidden) {
				harness.onDidChangePartVisibility.fire({ partId: Parts.AUXILIARYBAR_PART, visible: !hidden, source: 'resize' });
			}
		}
		isEditorRevealedExplicitly(): boolean { return harness.editorRevealedExplicitly; }
		revealEditorPartExplicitly(): void {
			harness.editorRevealedExplicitly = true;
			this.setPartHidden(false, Parts.EDITOR_PART);
		}
		override readonly onDidChangePartVisibility = harness.onDidChangePartVisibility.event;
		readonly onWillToggleSidePane = harness.onWillToggleSidePane.event;
		readonly onDidToggleSidePane = harness.onDidToggleSidePane.event;
		readonly onDidRevealSidePane = harness.onDidRevealSidePane.event;
		isEditorMaximized(): boolean { return harness.editorMaximized; }
		setEditorMaximized(maximized: boolean): void {
			harness.setEditorMaximizedCalls.push(maximized);
			harness.editorMaximized = maximized;
		}
		isSidePaneVisible(): boolean {
			return (harness.partVisibility.get(Parts.EDITOR_PART) ?? true) || (harness.partVisibility.get(Parts.AUXILIARYBAR_PART) ?? true);
		}
		hideSidePane(): void {
			if (this.isSidePaneVisible()) {
				this.toggleSidePane();
			}
		}
		captureSidePaneComposition(): SidePaneComposition {
			return { editor: this.isVisible(Parts.EDITOR_PART), auxiliaryBar: this.isVisible(Parts.AUXILIARYBAR_PART) };
		}
		restoreSidePaneComposition(composition: SidePaneComposition): void {
			const before = this.captureSidePaneComposition();
			if (before.editor === composition.editor && before.auxiliaryBar === composition.auxiliaryBar) {
				return;
			}
			const suppression = this.suppressEditorPartAutoVisibility();
			try {
				this.setPartHidden(!composition.editor, Parts.EDITOR_PART);
				this.setPartHidden(!composition.auxiliaryBar, Parts.AUXILIARYBAR_PART);
			} finally {
				suppression.dispose();
			}
			if (!before.editor && !before.auxiliaryBar && (composition.editor || composition.auxiliaryBar)) {
				harness.onDidRevealSidePane.fire();
			}
		}
		toggleSidePane(): boolean {
			harness.toggleSidePaneCalls++;
			const getState = () => {
				const editor = this.isVisible(Parts.EDITOR_PART);
				const auxiliaryBar = this.isVisible(Parts.AUXILIARYBAR_PART);
				return { editor, auxiliaryBar };
			};
			const before = getState();
			const sidePaneWasVisible = before.editor || before.auxiliaryBar;
			harness.onWillToggleSidePane.fire();
			try {
				const desktop = options.desktopLayout ?? false;
				// Mirror DesktopWorkbench: un-maximize before toggling both parts.
				if (desktop && harness.editorMaximized) {
					this.setEditorMaximized(false);
				}
				const visible = !this.isSidePaneVisible();
				const suppression = this.suppressEditorPartAutoVisibility();
				try {
					if (visible) {
						const restore = harness.sidePaneStateBeforeHide ?? (desktop
							? { editor: true, auxiliaryBar: false }
							: { editor: true, auxiliaryBar: true });
						this.setPartHidden(!restore.editor, Parts.EDITOR_PART, true);
						this.setPartHidden(!restore.auxiliaryBar, Parts.AUXILIARYBAR_PART, true);
					} else {
						harness.sidePaneStateBeforeHide = getState();
						this.setPartHidden(true, Parts.EDITOR_PART);
						this.setPartHidden(true, Parts.AUXILIARYBAR_PART);
					}
				} finally {
					suppression.dispose();
				}
				if (!sidePaneWasVisible && this.isSidePaneVisible()) {
					harness.onDidRevealSidePane.fire();
				}
			} finally {
				harness.onDidToggleSidePane.fire({ before, after: getState() });
			}
			return this.isSidePaneVisible();
		}
		get agentWorkbenchLayout(): AgentWorkbenchLayout { return options.desktopLayout ? AgentWorkbenchLayout.Desktop : AgentWorkbenchLayout.Mobile; }
		get chatLayoutPresentation() { return harness.chatLayoutPresentation; }
		readonly onDidChangeEditorMaximized = harness.onDidChangeEditorMaximized.event;
		get sidePane() { return this; }
		override readonly onDidLayoutMainContainer = harness.onDidLayoutMainContainer.event;
		override get mainContainerDimension(): IDimension { return { width: harness.mainContainerWidth, height: 1000 }; }
	} as unknown as IAgentWorkbenchLayoutService;
	instaService.stub(IWorkbenchLayoutService, layoutService);
	instaService.stub(ISessionsHostLayoutService, layoutService);

	instaService.stub(IViewsService, new class extends mock<IViewsService>() {
		override readonly onDidChangeViewContainerVisibility = harness.onDidChangeViewContainerVisibility.event;
		override isViewContainerActive(id: string): boolean {
			return harness.activeAuxViewContainerIds.includes(id);
		}
		override async openViewContainer(id: string) {
			harness.openedViewContainers.push(id);
			revealAuxiliaryBar();
			return null;
		}
		override closeViewContainer() { }
		override async openView(id: string) {
			harness.openedViews.push(id);
			revealAuxiliaryBar();
			return null;
		}
	});

	instaService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
		override readonly onDidChangeViewContainers = Event.None;
		override readonly onDidChangeContainerLocation = Event.None;
		override getViewContainersByLocation(location: ViewContainerLocation): ViewContainer[] {
			if (location !== ViewContainerLocation.AuxiliaryBar) {
				return [];
			}
			return [CHANGES_VIEW_CONTAINER_ID, SESSIONS_FILES_CONTAINER_ID].map(id => {
				const container: Partial<ViewContainer> = { id };
				return container as ViewContainer;
			});
		}
		override getViewContainerModel(_container: ViewContainer): IViewContainerModel {
			const model = { onDidChangeActiveViewDescriptors: harness.onDidChangeActiveViewDescriptors.event };
			return model as unknown as IViewContainerModel;
		}
	});

	function revealAuxiliaryBar(): void {
		if (!options.revealAuxiliaryBarOnOpen || harness.partVisibility.get(Parts.AUXILIARYBAR_PART) === true) {
			return;
		}
		const sidePaneWasClosed = !(harness.partVisibility.get(Parts.EDITOR_PART) ?? true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.AUXILIARYBAR_PART, visible: true });
		if (sidePaneWasClosed) {
			harness.onDidRevealSidePane.fire();
		}
	}

	instaService.stub(IPaneCompositePartService, new class extends mock<IPaneCompositePartService>() {
		override readonly onDidPaneCompositeOpen = harness.onDidPaneCompositeOpen.event;
		override getActivePaneComposite(_location: ViewContainerLocation): IPaneComposite | undefined {
			if (harness.activePaneCompositeId) {
				return new class extends mock<IPaneComposite>() {
					override getId() { return harness.activePaneCompositeId!; }
				};
			}
			return undefined;
		}
		override async openPaneComposite(id: string | undefined, location: ViewContainerLocation): Promise<IPaneComposite | undefined> {
			harness.openPaneCompositeCalls.push({ id, location });
			harness.activePaneCompositeId = id;
			return undefined;
		}
		override getPinnedPaneCompositeIds(_location: ViewContainerLocation): string[] {
			return [...harness.pinnedAuxiliaryBarContainerIds];
		}
	});

	instaService.stub(IEditorService, new class extends mock<IEditorService>() {
		override get visibleEditors() { return harness.visibleEditorsList as IEditorService['visibleEditors']; }
		override readonly onDidActiveEditorChange = harness.onDidActiveEditorChange.event;
		override readonly onWillOpenEditor = harness.onWillOpenEditor.event;
		override readonly onDidCloseEditor = harness.onDidCloseEditor.event as unknown as IEditorService['onDidCloseEditor'];
		override readonly onDidEditorsChange = Event.map(harness.onDidEditorsChange.event, event => event ?? { groupId: 1, event: { kind: GroupModelChangeKind.EDITOR_ACTIVE } });
		override get activeEditor() {
			if (harness.activeEditorInput) {
				return harness.activeEditorInput as IEditorService['activeEditor'];
			}
			if (!harness.activeEditorResource) {
				return undefined;
			}
			const editor = { resource: harness.activeEditorResource };
			return editor as IEditorService['activeEditor'];
		}
		override async openEditor(...args: unknown[]): Promise<undefined> {
			const editor = args[0];
			if (editor instanceof EditorInput && !harness.activeGroupEditors.includes(editor)) {
				const options = args[1] as { index?: number } | undefined;
				const index = options?.index;
				if (typeof index === 'number' && index >= 0 && index <= harness.activeGroupEditors.length) {
					harness.activeGroupEditors.splice(index, 0, store.add(editor));
				} else {
					harness.activeGroupEditors.push(store.add(editor));
				}
				harness.onDidEditorsChange.fire();
			}
			return undefined;
		}
		override async openEditors(editors: readonly IUntypedEditorInput[]): Promise<never[]> {
			for (const editor of editors) {
				harness.openedEditors.push(editor);
				const resource = isResourceEditorInput(editor) ? editor.resource : undefined;
				if (resource) {
					const stub = store.add(new TestStubEditorInput(resource));
					const index = editor.options?.index;
					if (typeof index === 'number' && index >= 0 && index <= harness.activeGroupEditors.length) {
						harness.activeGroupEditors.splice(index, 0, stub);
					} else {
						harness.activeGroupEditors.push(stub);
					}
				}
			}
			return [];
		}
		override async closeEditors(editors: readonly { editor: EditorInput }[], options?: ICloseEditorOptions): Promise<void> {
			await harness.onCloseEditors?.();
			let didClose = false;
			for (const { editor } of editors) {
				const index = harness.activeGroupEditors.indexOf(editor);
				if (index !== -1) {
					didClose = true;
					harness.onWillCloseEditor.fire({ editor });
					harness.closeSuppressionFlags.push(harness.editorPartAutoVisibilitySuppressionDepth > 0);
					harness.closeForceFlags.push(options?.force === true);
					harness.activeGroupEditors.splice(index, 1);
					harness.closedEditors.push(editor);
					harness.onDidCloseEditor.fire({ editor, groupId: 1 });
				}
			}
			if (didClose) {
				harness.onDidEditorsChange.fire();
			}
		}
	});

	const workingSetContents = new Map<string, { readonly resources: URI[]; readonly activeResource: URI | undefined }>();

	instaService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() {
		override get mainPart() {
			const mainGroup = {
				id: 1,
				isEmpty: !harness.editorGroupsHaveContent,
				editors: harness.activeGroupEditors,
				onWillCloseEditor: harness.onWillCloseEditor.event,
			};
			return new class extends mock<IEditorGroupsService['mainPart']>() {
				override readonly windowId = mainWindow.vscodeWindowId;
				override get groups() { return [mainGroup] as unknown as IEditorGroupsService['groups']; }
				override get activeGroup() { return testActiveGroup; }
				override getGroup(id: number) { return id === testActiveGroup.id ? testActiveGroup : undefined; }
				override readonly onDidAddGroup = Event.None;
			};
		}
		override get parts() {
			const parts: IEditorPart[] = [this.mainPart, ...harness.additionalEditorParts];
			if (harness.externalGroupEditors.length > 0) {
				parts.push(new class extends mock<IEditorPart>() {
					override readonly windowId = mainWindow.vscodeWindowId + 1;
					override readonly groups = [new class extends mock<IEditorGroup>() {
						override readonly id = 2;
						override readonly editors = harness.externalGroupEditors;
					}()];
				}());
			}
			return parts;
		}
		override get groups() {
			return this.parts.flatMap(part => part.groups);
		}
		override saveWorkingSet(name: string, options?: IEditorWorkingSetScopeOptions): IEditorWorkingSet {
			harness.saveWorkingSetCalls.push(name);
			harness.saveWorkingSetScopes.push(options?.scope);
			const resources = harness.activeGroupEditors.map(editor => editor.resource).filter((resource): resource is URI => resource !== undefined);
			workingSetContents.set(name, { resources, activeResource: harness.activeEditorInput?.resource });
			return { id: name, name };
		}
		override resolveWorkingSet(workingSet: IEditorWorkingSet) {
			const contents = workingSetContents.get(workingSet.id);
			if (!contents) {
				return undefined;
			}
			const editors = contents.resources.map(resource => store.add(new TestStubEditorInput(resource)));
			return { editors, activeEditor: editors.find(editor => isEqual(editor.resource, contents.activeResource)), dispose: () => editors.forEach(editor => editor.dispose()) };
		}
		override async applyWorkingSet(workingSet: IEditorWorkingSet | 'empty', options?: IEditorWorkingSetOptions) {
			harness.applyWorkingSetCalls.push(workingSet);
			harness.applyWorkingSetScopes.push(options?.scope);
			const contents = workingSet === 'empty' ? { resources: [], activeResource: undefined } : workingSetContents.get(workingSet.id);
			if (contents) {
				harness.activeGroupEditors = contents.resources.map(resource => store.add(new TestStubEditorInput(resource)));
				harness.activeEditorInput = contents.activeResource ? harness.activeGroupEditors.find(editor => isEqual(editor.resource, contents.activeResource)) : undefined;
				harness.onDidEditorsChange.fire();
			}
			harness.onApplyWorkingSet?.(workingSet);
			return true;
		}
		override registerContextKeyProvider<T extends ContextKeyValue>(provider: IEditorGroupContextKeyProvider<T>): IDisposable {
			const key = provider.contextKey.bindTo(contextKeyService);
			const registrations = new DisposableStore();
			const update = () => key.set(provider.getGroupContextKeyValue(testActiveGroup));
			if (provider.onDidChange) {
				registrations.add(provider.onDidChange(update));
			}
			registrations.add(harness.onDidActiveEditorChange.event(update));
			registrations.add(toDisposable(() => key.reset()));
			update();
			return registrations;
		}
		override deleteWorkingSet(workingSet: IEditorWorkingSet) {
			harness.deleteWorkingSetCalls.push(workingSet.id);
		}
	});

	instaService.stub(IUntitledTextEditorService, new class extends mock<IUntitledTextEditorService>() {
		override isUntitledWithAssociatedResource(resource: URI) {
			return harness.untitledWithPath.some(untitled => isEqual(untitled.resource, resource));
		}
		override get(resource: URI) {
			const content = harness.untitledWithPath.find(untitled => isEqual(untitled.resource, resource))?.content ?? '';
			return new class extends mock<IUntitledTextEditorModel>() {
				override isResolved(): this is IResolvedUntitledTextEditorModel { return true; }
				override get textEditorModel() { return new class extends mock<ITextModel>() { override getValueLength() { return content.length; } }(); }
				override async revert() {
					harness.revertedUntitledResources.push(resource);
					harness.activeGroupEditors = harness.activeGroupEditors.filter(editor => !isEqual(editor.resource, resource));
					harness.onDidEditorsChange.fire();
				}
			}();
		}
	});

	instaService.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
		override get onDidChangeWorkspaceFolders() { return Event.map(harness.onDidChangeWorkspaceFolders.event, () => ({ added: [], removed: [], changed: [] })); }
		override getWorkspace(): IWorkspace { return testIWorkspace({ id: 'test', folders: harness.workspaceFolders as IWorkspace['folders'] }); }
	});

	// The main window has focus: no chat window does.
	instaService.stub(IChatWindowService, new class extends mock<IChatWindowService>() {
		override readonly activeWindow = undefined;
	});

	return harness;
}
