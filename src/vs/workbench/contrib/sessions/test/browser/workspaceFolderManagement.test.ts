/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { extUri, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Schemas } from '../../../../../base/common/network.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder, IWorkspaceFoldersChangeEvent, WorkbenchMode, WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceFolderCreationData } from '../../../../../platform/workspaces/common/workspaces.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService, IWorkspaceTrustUriInfo } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IHistoryService } from '../../../../services/history/common/history.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IFocusedSessionHostService, ISessionHost, ISessionHostService, SessionHostContent } from '../../../../services/sessions/browser/sessionHost.js';
import { ChatInteractivity, IChat, ISession, ISessionFolder, ISessionGitRepository, ISessionType, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsProvider } from '../../common/sessionsProvider.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatSessionsService } from '../../../chat/common/chatSessionsService.js';
import { IChatWidgetHistoryService } from '../../../chat/common/widget/chatWidgetHistoryService.js';
import { SessionsManagementService } from '../../browser/sessionsManagementService.js';
import { ISessionsProvidersService } from '../../browser/sessionsProvidersService.js';
import { IWorkspaceEditingService } from '../../../../services/workspaces/common/workspaceEditing.js';
import { IWorkspaceFolderLabelService } from '../../../../services/workspaces/common/workspaceFolderLabelService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { BreadcrumbsModel, FileElement } from '../../../../browser/parts/editor/breadcrumbsModel.js';
import { IOutlineService } from '../../../../services/outline/browser/outline.js';
import { MockLabelService } from '../../../../services/label/test/common/mockLabelService.js';
import { AgentsWorkspaceContextService, IMountName } from '../../../../services/configuration/browser/agents/agentsWorkspaceContextService.js';
import { FocusedSessionHostService } from '../../browser/sessionHostService.js';
import { SessionsWorkspaceFolderLabelService } from '../../browser/sessionsWorkspaceFolderLabelService.js';
import { WorkspaceFolderManagementContribution } from '../../browser/workspaceFolderManagement.js';
import { AgentsModeWorkspaceService, IAgentsModeServices } from '../../../../services/configuration/browser/agents/agentsModeWorkspaceService.js';
import { WorkspaceService } from '../../../../services/configuration/browser/configurationService.js';
import { IConfigurationCache } from '../../../../services/configuration/common/configuration.js';
import { RemoteAgentService } from '../../../../services/remote/browser/remoteAgentService.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { UserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfileService.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { TestEnvironmentService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { WorkspaceTrustUXHandler } from '../../../workspace/browser/workspace.contribution.js';
import { IDialogService, IConfirmation } from '../../../../../platform/dialogs/common/dialogs.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { IBannerService } from '../../../../services/banner/browser/bannerService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullPolicyService } from '../../../../../platform/policy/common/policy.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { FileUserDataProvider } from '../../../../../platform/userData/common/fileUserDataProvider.js';
import { UserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { sessionWorkspaceLabel } from '../../browser/views/sessionsListHelpers.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat } from './sessionHostTestUtils.js';

const stubChat = {
	resource: URI.parse('test:///chat'),
	createdAt: new Date(),
	workspace: constObservable(undefined),
	title: constObservable('Chat'),
	updatedAt: constObservable(new Date()),
	status: constObservable(0),
	changes: constObservable([]),
	changesets: constObservable([]),
	checkpoints: constObservable(undefined),
	modelId: constObservable(undefined),
	modelSource: constObservable(undefined),
	mode: constObservable(undefined),
	isArchived: constObservable(false),
	isRead: constObservable(true),
	interactivity: constObservable(ChatInteractivity.Full),
	description: constObservable(undefined),
	lastTurnEnd: constObservable(undefined),
} satisfies IChat;

/** A plain in-place folder (not a worktree): `gitRepository.workTreeUri` is undefined. */
function localFolder(path: string): ISessionFolder {
	const uri = URI.file(path);
	return { root: uri, workingDirectory: uri, name: path, description: undefined };
}

/**
 * A folder whose working directory is a git worktree cut from `repoPath`
 * (working directory !== repository root, so `workTreeUri` is set).
 */
function worktreeFolder(repoPath: string, worktreePath: string): ISessionFolder {
	const root = URI.file(repoPath);
	const workingDirectory = URI.file(worktreePath);
	const gitRepository: ISessionGitRepository = {
		uri: root,
		workTreeUri: workingDirectory,
		baseBranchName: undefined,
		gitHubInfo: constObservable(undefined),
	};
	return { root, workingDirectory, name: worktreePath, description: undefined, gitRepository };
}

function makeWorkspace(folderOrFolders: ISessionFolder | readonly ISessionFolder[], requiresWorkspaceTrust: boolean): ISessionWorkspace {
	const folders = Array.isArray(folderOrFolders) ? folderOrFolders : [folderOrFolders];
	const folder = folders[0];
	return {
		uri: folder.root,
		label: folder.name,
		icon: Codicon.folder,
		folders,
		requiresWorkspaceTrust,
		isVirtualWorkspace: false,
	};
}

function makeActiveSession(sessionId: string, workspace: ISessionWorkspace | undefined, chatWorkspace = workspace): ITestSessionWithChat {
	const activeChat: IChat = { ...stubChat, workspace: constObservable(chatWorkspace) };
	return {
		resource: URI.parse(`test:///${sessionId}`),
		sessionId,
		providerId: 'test',
		sessionType: 'test',
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.vm,
		createdAt: new Date(),
		workspace: constObservable(workspace),
		title: constObservable('Test'),
		updatedAt: constObservable(new Date()),
		status: constObservable(0),
		modelId: constObservable(undefined),
		mode: constObservable(undefined),
		loading: constObservable(false),
		isArchived: constObservable(false),
		isRead: constObservable(true),
		description: constObservable(undefined),
		lastTurnEnd: constObservable(undefined),
		chats: constObservable([]),
		mainChat: constObservable(activeChat),
		capabilities: constObservable({ supportsMultipleChats: false }),
		activeChat: constObservable(activeChat),
		isCreated: constObservable(true),
		sticky: constObservable(false),
		openChats: constObservable([]),
		closedChats: constObservable([]),
		lastClosedChat: undefined,
		visibleChatTabs: constObservable([]),
		shouldShowChatTabs: constObservable(false),
	};
}

class TestWorkspaceEditing extends mock<IWorkspaceEditingService>() {
	readonly addFoldersCalls: IWorkspaceFolderCreationData[][] = [];
	readonly removeFoldersCalls: URI[][] = [];
	readonly updateFoldersCalls: IWorkspaceFolderCreationData[][] = [];
	/** The folder changes made as mounts of an editor window in Agents mode. */
	mountCalls = 0;
	/** The currently-mounted folders, read back by the context service. */
	folders: IWorkspaceFolderCreationData[] = [];
	/** Called while a folder update is still running, like the folders change event of the context service. */
	onDidUpdateFolders: ((added: IWorkspaceFolderCreationData[], removed: IWorkspaceFolderCreationData[]) => void) | undefined;
	/** Holds the next folder edit before it commits, as the facade's folder-change participants do. */
	holdNextEdit: { readonly started: DeferredPromise<void>; readonly release: DeferredPromise<void> } | undefined;

	private async waitForRelease(): Promise<void> {
		const hold = this.holdNextEdit;
		this.holdNextEdit = undefined;
		if (hold) {
			await hold.started.complete();
			await hold.release.p;
		}
	}

	/** The real workspace the calls are forwarded to, if any. */
	delegate: Pick<IWorkspaceEditingService, 'addFolders' | 'removeFolders' | 'updateFolders' | 'setWorkspaceName'> | undefined;
	/** The workspace name each folder update left, as the editor window's editing service forwards it to the Agents workspace. */
	readonly workspaceNames: (string | undefined)[] = [];

	override setWorkspaceName(name: string | undefined): void {
		this.workspaceNames.push(name);
		this.delegate?.setWorkspaceName?.(name);
	}

	override async addFolders(folders: IWorkspaceFolderCreationData[]): Promise<void> {
		this.addFoldersCalls.push([...folders]);
		await this.waitForRelease();
		if (this.delegate) {
			return this.delegate.addFolders(folders);
		}
		this.replaceFolders([...folders]);
	}

	override async removeFolders(folders: URI[]): Promise<void> {
		this.removeFoldersCalls.push([...folders]);
		await this.waitForRelease();
		if (this.delegate) {
			return this.delegate.removeFolders(folders);
		}
		this.replaceFolders([]);
	}

	override async updateFolders(index: number, deleteCount: number, folders: IWorkspaceFolderCreationData[] | undefined): Promise<void> {
		// Like the editing service, an update that deletes nothing adds the folders
		(deleteCount === 0 ? this.addFoldersCalls : this.updateFoldersCalls).push(folders ? [...folders] : []);
		await this.waitForRelease();
		if (this.delegate) {
			return this.delegate.updateFolders(index, deleteCount, folders);
		}
		this.replaceFolders(deleteCount === 0 ? [...this.folders, ...(folders ?? [])] : [...(folders ?? [])]);
	}

	/** Mounts folders as an editor window in Agents mode does, recording the call as the edit it amounts to. */
	async mountWindowFolders(foldersToAdd: IWorkspaceFolderCreationData[], foldersToRemove: URI[], _index: number | undefined, isCurrent: () => boolean, name?: IMountName): Promise<void> {
		// Like the Agents workspace, folders that already show change nothing, and name it only if still current
		const remaining = this.folders.filter(folder => !foldersToRemove.some(uri => extUri.isEqual(uri, folder.uri)));
		const result = foldersToRemove.length === 0 ? [...this.folders, ...foldersToAdd] : [...remaining, ...foldersToAdd];
		if (result.length === this.folders.length && result.every((folder, index) => extUri.isEqual(folder.uri, this.folders[index].uri) && folder.name === this.folders[index].name)) {
			if (isCurrent() && name && !name.onlyWithFolders) {
				this.workspaceNames.push(name.value);
			}
			return;
		}
		this.mountCalls++;
		if (foldersToRemove.length === 0) {
			this.addFoldersCalls.push([...foldersToAdd]);
		} else if (foldersToAdd.length === 0) {
			this.removeFoldersCalls.push([...foldersToRemove]);
		} else {
			this.updateFoldersCalls.push([...foldersToAdd]);
		}
		await this.waitForRelease();
		// Like the Agents workspace, a change no longer current once its participants are done changes no folders
		if (isCurrent()) {
			this.replaceFolders(foldersToRemove.length === 0 ? [...this.folders, ...foldersToAdd] : [...foldersToAdd]);
			if (name) {
				this.workspaceNames.push(name.value);
			}
		}
	}

	private replaceFolders(folders: IWorkspaceFolderCreationData[]): void {
		const removed = this.folders.filter(folder => !folders.some(other => extUri.isEqual(other.uri, folder.uri)));
		const added = folders.filter(folder => !this.folders.some(other => extUri.isEqual(other.uri, folder.uri)));
		this.folders = folders;
		this.onDidUpdateFolders?.(added, removed);
	}
}

class TestWorkspaceTrust extends mock<IWorkspaceTrustManagementService>() {
	readonly trusted = new Set<string>();
	readonly setUrisTrustCalls: string[][] = [];

	constructor(private readonly trustedFoldersChanged: Emitter<void>) {
		super();
	}

	override get onDidChangeTrustedFolders() { return this.trustedFoldersChanged.event; }

	/** The user trusts `uri`, e.g. from the trust editor. */
	trust(uri: URI): void {
		this.trusted.add(uri.toString());
		this.trustedFoldersChanged.fire();
	}

	/** The user no longer trusts `uri`. */
	distrust(uri: URI): void {
		this.trusted.delete(uri.toString());
		this.trustedFoldersChanged.fire();
	}

	override async getUriTrustInfo(uri: URI): Promise<IWorkspaceTrustUriInfo> {
		return { trusted: this.trusted.has(uri.toString()), uri };
	}

	override async setUrisTrust(uris: URI[], trusted: boolean): Promise<void> {
		this.setUrisTrustCalls.push(uris.map(uri => uri.toString()));
		if (trusted) {
			for (const uri of uris) {
				this.trusted.add(uri.toString());
			}
		}
	}
}

suite('WorkspaceFolderManagementContribution', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createContribution(options: {
		mode?: WorkbenchMode;
		isSessionsWindow?: boolean;
		createFocusedSessionHostService?: () => IFocusedSessionHostService;
		canHandleResource?: IFileService['canHandleResource'];
		sessionsManagementService?: (workspaceTrust: TestWorkspaceTrust) => ISessionsManagementService;
		/** A real Agents workspace, whose folder edits wait on their participants, as the window's workspace, and how folder edits apply to it. */
		windowWorkspace?: { readonly context: IWorkspaceContextService & { setWorkbenchScope(scope: URI | undefined): void }; readonly editing: IWorkspaceEditingService };
		createWorkspaceTrust?: (trustedFoldersChanged: Emitter<void>) => TestWorkspaceTrust;
		/** The window's workspace is not the Agents mode's, though it offers to mount folders. */
		plainWindowWorkspace?: boolean;
		/** Mounts the folders in a real Agents workspace, labelled by the real session folder labels, as in Agents mode. */
		agentsWorkspace?: boolean;
		/** Labels the folders by the real session folder labels. */
		sessionLabels?: boolean;
	} = {}) {
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const newSession = observableValue<ISession | undefined>('newSession', undefined);
		const scopeChanged = disposables.add(new Emitter<URI | undefined>());
		let scope: URI | undefined;
		// Mirrors the Sessions filter: picking a folder sets the window's workbench scope
		const setScope = (uri: URI | undefined) => {
			if (options.windowWorkspace) {
				options.windowWorkspace.context.setWorkbenchScope(uri);
				return;
			}
			scope = uri;
			scopeChanged.fire(uri);
		};
		const workspaceEditing = new TestWorkspaceEditing();
		const trustedFoldersChanged = disposables.add(new Emitter<void>());
		const workspaceTrust = options.createWorkspaceTrust?.(trustedFoldersChanged) ?? new TestWorkspaceTrust(trustedFoldersChanged);
		// The Sessions filter folders the tests pick are trusted, unless a test picks an untrusted one
		workspaceTrust.trust(URI.file('/filter'));
		workspaceTrust.trust(URI.file('/other-filter'));
		const workspaceFoldersChanged = disposables.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const toWorkspaceFolders = (folders: IWorkspaceFolderCreationData[]) => folders.map((folder, index) => new WorkspaceFolder({ uri: folder.uri, name: folder.name ?? folder.uri.path, index }));
		workspaceEditing.onDidUpdateFolders = (added, removed) => workspaceFoldersChanged.fire({ added: toWorkspaceFolders(added), removed: toWorkspaceFolders(removed), changed: [] });
		const modeChanged = disposables.add(new Emitter<WorkbenchMode>());
		let mode = options.mode ?? WorkbenchMode.Agents;
		const historyService = new class extends mock<IHistoryService>() {
			clearRecentlyOpenedCalls = 0;
			// Counts the clears that keep the history from before the mode
			override clearRecentlyOpened(options?: { readonly keepSaved?: boolean }): void { if (options?.keepSaved) { this.clearRecentlyOpenedCalls++; } }
		};

		const getWorkspace = (): IWorkspace => ({
			id: 'test',
			uri: undefined,
			folders: workspaceEditing.folders.map((folder, index) =>
				new WorkspaceFolder({ uri: folder.uri, name: folder.name ?? folder.uri.path, index }))
		});
		// The workspace of an editor window that offers Agents mode, which mounts the window's folders
		const workspaceContextService: IWorkspaceContextService = options.plainWindowWorkspace
			? new class extends mock<IWorkspaceContextService>() {
				override readonly onDidChangeWorkspaceFolders = workspaceFoldersChanged.event;
				override readonly onDidChangeWorkbenchMode = modeChanged.event;
				override readonly onDidChangeWorkbenchScope = scopeChanged.event;
				override getWorkbenchMode(): WorkbenchMode { return mode; }
				override getWorkbenchScope(): URI | undefined { return scope; }
				override getWorkspace(): IWorkspace { return getWorkspace(); }
				// Not the Agents mode's workspace, even though it offers to mount folders
				mountWindowFolders(foldersToAdd: IWorkspaceFolderCreationData[], foldersToRemove: URI[], index: number | undefined, isCurrent: () => boolean, name?: IMountName): Promise<void> {
					return workspaceEditing.mountWindowFolders(foldersToAdd, foldersToRemove, index, isCurrent, name);
				}
			}
			: disposables.add(new class TestAgentsModeWorkspace extends AgentsModeWorkspaceService {
				override readonly onDidChangeWorkspaceFolders = workspaceFoldersChanged.event;
				override readonly onDidChangeWorkbenchMode = modeChanged.event;
				override readonly onDidChangeWorkbenchScope = scopeChanged.event;
				override getWorkbenchMode(): WorkbenchMode { return mode; }
				override getWorkbenchScope(): URI | undefined { return scope; }
				override getWorkspace(): IWorkspace { return getWorkspace(); }
				override mountWindowFolders(foldersToAdd: IWorkspaceFolderCreationData[], foldersToRemove: URI[], index: number | undefined, isCurrent: () => boolean, name?: IMountName): Promise<void> {
					return workspaceEditing.mountWindowFolders(foldersToAdd, foldersToRemove, index, isCurrent, name);
				}
			}(upcastPartial<WorkspaceService>({
				onDidChangeConfiguration: Event.None,
				onDidChangeRestrictedSettings: Event.None,
				onDidChangeWorkbenchState: Event.None,
				onDidChangeWorkbenchScope: Event.None,
				onDidChangeWorkbenchMode: Event.None,
				onDidChangeWorkspaceName: Event.None,
				onWillChangeWorkspaceFolders: Event.None,
				onDidChangeWorkspaceFolders: Event.None,
			}), upcastPartial<IAgentsModeServices>({ userDataProfileService: upcastPartial<IUserDataProfileService>({ onDidChangeCurrentProfile: Event.None }) })));
		const uriIdentityService = new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUri;
		};
		const folderLabel = new class extends mock<IWorkspaceFolderLabelService>() {
			label = 'label';
			// Mirrors the real service: the verbose label appends the branch name.
			override getWorkspaceFolderLabel(_folder: IWorkspaceFolder, verbose?: boolean): string {
				return verbose ? `${this.label} (branch)` : this.label;
			}
		};

		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IFocusedSessionHostService, options.createFocusedSessionHostService?.() ?? focusedSessionHostServiceOf(activeSession));
		instantiationService.stub(IUriIdentityService, uriIdentityService);
		const agentsWorkspace = options.agentsWorkspace ? disposables.add(new AgentsWorkspaceContextService({ id: 'agents' }, uriIdentityService)) : undefined;
		if (agentsWorkspace) {
			workspaceEditing.delegate = agentsWorkspace;
			instantiationService.stub(IWorkspaceContextService, agentsWorkspace);
		} else {
			instantiationService.stub(IWorkspaceContextService, options.windowWorkspace?.context ?? workspaceContextService);
		}
		// No session is listed: the folders are labelled from the focused chat's workspace alone
		const sessionsManagementService = options.sessionsManagementService?.(workspaceTrust) ?? upcastPartial<ISessionsManagementService>({ newSession, getSessions: () => [] });
		instantiationService.stub(ISessionsManagementService, sessionsManagementService);
		if (agentsWorkspace || options.sessionLabels) {
			instantiationService.stub(ILabelService, upcastPartial<ILabelService>({ getUriBasenameLabel: uri => extUri.basename(uri) }));
			instantiationService.stub(IWorkspaceFolderLabelService, instantiationService.createInstance(SessionsWorkspaceFolderLabelService));
		} else {
			instantiationService.stub(IWorkspaceFolderLabelService, folderLabel);
		}
		instantiationService.stub(IWorkspaceEditingService, options.windowWorkspace?.editing ?? workspaceEditing);
		instantiationService.stub(IWorkspaceTrustManagementService, workspaceTrust);
		instantiationService.stub(IHistoryService, historyService);
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: options.isSessionsWindow ?? false }));
		instantiationService.stub(IFileService, upcastPartial<IFileService>({
			canHandleResource: options.canHandleResource ?? (async resource => resource.scheme === Schemas.file),
		}));
		const contribution = disposables.add(instantiationService.createInstance(WorkspaceFolderManagementContribution));

		// Mirrors the facade: the workspace switches, then the mode change is announced
		const setMode = (newMode: WorkbenchMode, switchWorkspace?: () => void) => {
			mode = newMode;
			switchWorkspace?.();
			modeChanged.fire(newMode);
		};
		return { contribution, activeSession, newSession, sessionsManagementService, setScope, workspaceEditing, workspaceTrust, folderLabel, historyService, workspaceFoldersChanged, setMode, workspaceContextService, agentsWorkspace, instantiationService };
	}

	// Lets the reactive autorun's queued folder-management work run to completion.
	async function settle(): Promise<void> {
		for (let i = 0; i < 50; i++) {
			await Promise.resolve();
		}
	}

	test('clears recently opened editors only when the focused session replaces the window\'s folders, not when entering Agents mode from a folder window', async () => {
		const { activeSession, historyService, workspaceEditing, workspaceFoldersChanged, setMode } = createContribution({ mode: WorkbenchMode.Editor });
		const windowFolder = new WorkspaceFolder({ uri: URI.file('/window'), name: 'window', index: 0 });

		// The facade announces the mode before the window's own folder goes away
		setMode(WorkbenchMode.Agents);
		workspaceFoldersChanged.fire({ added: [], removed: [windowFolder], changed: [] });
		const onEntry = historyService.clearRecentlyOpenedCalls;
		activeSession.set(makeActiveSession('first', makeWorkspace(localFolder('/first'), false)), undefined);
		await settle();
		const onFirstMount = historyService.clearRecentlyOpenedCalls;
		activeSession.set(makeActiveSession('second', makeWorkspace(localFolder('/second'), false)), undefined);
		await settle();

		assert.deepStrictEqual({
			onEntry,
			onFirstMount,
			onSwitch: historyService.clearRecentlyOpenedCalls,
			mounted: workspaceEditing.folders.map(folder => folder.uri.path),
		}, { onEntry: 0, onFirstMount: 0, onSwitch: 1, mounted: ['/second'] });
	});

	test('mounts the focused chat only in the Agents mode and drops an update that outlives the mode', async () => {
		const slowFolder = localFolder('/slow');
		const probeStarted = new DeferredPromise<void>();
		const probeResult = new DeferredPromise<boolean>();
		const { activeSession, workspaceEditing, workspaceFoldersChanged, historyService, setMode } = createContribution({
			mode: WorkbenchMode.Editor,
			canHandleResource: async uri => {
				if (extUri.isEqual(uri, slowFolder.workingDirectory)) {
					await probeStarted.complete();
					return probeResult.p;
				}
				return true;
			},
		});
		const first = localFolder('/first');
		activeSession.set(makeActiveSession('first', makeWorkspace(first, false)), undefined);
		await settle();
		const beforeEntry = workspaceEditing.folders.map(folder => folder.uri.path);
		setMode(WorkbenchMode.Agents);
		await settle();
		const inMode = workspaceEditing.folders.map(folder => folder.uri.path);

		activeSession.set(makeActiveSession('slow', makeWorkspace(slowFolder, false)), undefined);
		await probeStarted.p;
		setMode(WorkbenchMode.Editor, () => {
			workspaceEditing.folders = [];
			workspaceFoldersChanged.fire({ added: [], removed: [new WorkspaceFolder({ uri: first.workingDirectory, name: 'first', index: 0 })], changed: [] });
		});
		await probeResult.complete(true);
		await settle();

		assert.deepStrictEqual({
			beforeEntry,
			inMode,
			afterExit: workspaceEditing.folders.map(folder => folder.uri.path),
			clearedHistory: historyService.clearRecentlyOpenedCalls,
		}, { beforeEntry: [], inMode: ['/first'], afterExit: [], clearedHistory: 0 });
	});

	test('mounts through the editing service when the window\'s workspace only looks like the Agents mode\'s', async () => {
		const { activeSession, workspaceEditing } = createContribution({ plainWindowWorkspace: true });
		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/a'), false)), undefined);
		await settle();

		assert.deepStrictEqual({ mountCalls: workspaceEditing.mountCalls, added: workspaceEditing.addFoldersCalls.map(folders => folders.map(folder => folder.uri.path)), mounted: workspaceEditing.folders.map(folder => folder.uri.path) }, {
			mountCalls: 0,
			added: [['/a']],
			mounted: ['/a'],
		});
	});

	test('does not mount a previous focus while its folders are still being checked', async () => {
		const previous = localFolder('/previous');
		const current = localFolder('/current');
		const probeStarted = new DeferredPromise<void>();
		const probeResult = new DeferredPromise<boolean>();
		const { activeSession, workspaceEditing } = createContribution({
			canHandleResource: async uri => {
				if (extUri.isEqual(uri, previous.workingDirectory)) {
					await probeStarted.complete();
					return probeResult.p;
				}
				return true;
			},
		});

		activeSession.set(makeActiveSession('previous', makeWorkspace(previous, false)), undefined);
		await probeStarted.p;
		activeSession.set(makeActiveSession('current', makeWorkspace(current, false)), undefined);
		await probeResult.complete(true);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.map(folders => folders.map(folder => folder.uri.path)),
			updated: workspaceEditing.updateFoldersCalls,
		}, { added: [['/current']], updated: [] });
	});

	test('mounts a session that does not require workspace trust without granting trust', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		const folder = localFolder('/repo-virtual');

		activeSession.set(makeActiveSession('a', makeWorkspace(folder, false)), undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
			granted: workspaceTrust.setUrisTrustCalls,
		}, {
			added: [[folder.workingDirectory.toString()]],
			granted: [],
		});
	});

	test('mounts every folder from a multi-folder session workspace', async () => {
		const { activeSession, workspaceEditing } = createContribution();
		const primary = localFolder('/repo-primary');
		const secondary = localFolder('/repo-secondary');

		activeSession.set(makeActiveSession('a', makeWorkspace([primary, secondary], false)), undefined);
		await settle();

		assert.deepStrictEqual(
			workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
			[[primary.workingDirectory.toString(), secondary.workingDirectory.toString()]],
		);
	});

	test('mounts only the active chat workspace subset', async () => {
		const { activeSession, workspaceEditing } = createContribution();
		const primary = localFolder('/repo-primary');
		const secondary = localFolder('/repo-secondary');

		activeSession.set(makeActiveSession(
			'a',
			makeWorkspace([primary, secondary], false),
			makeWorkspace(secondary, false),
		), undefined);
		await settle();

		assert.deepStrictEqual(
			workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
			[[secondary.workingDirectory.toString()]],
		);
	});

	test('replaces workspace folders when the active chat changes', async () => {
		const { activeSession, workspaceEditing } = createContribution();
		const primary = localFolder('/repo-primary');
		const secondary = localFolder('/repo-secondary');
		const firstChat: IChat = { ...stubChat, resource: URI.parse('test:///chat-first'), workspace: constObservable(makeWorkspace(primary, false)) };
		const secondChat: IChat = { ...stubChat, resource: URI.parse('test:///chat-second'), workspace: constObservable(makeWorkspace(secondary, false)) };
		const activeChat = observableValue<IChat>('activeChat', firstChat);

		activeSession.set({ ...makeActiveSession('a', makeWorkspace([primary, secondary], false)), activeChat }, undefined);
		await settle();
		activeChat.set(secondChat, undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
			updated: workspaceEditing.updateFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
		}, {
			added: [[primary.workingDirectory.toString()]],
			updated: [[secondary.workingDirectory.toString()]],
		});
	});

	test('updates a mounted workspace folder when its label changes', async () => {
		const { activeSession, workspaceEditing, folderLabel } = createContribution();
		const folder = worktreeFolder('/repo', '/repo.worktrees/session');

		folderLabel.label = 'session';
		activeSession.set(makeActiveSession('a', makeWorkspace(folder, false)), undefined);
		await settle();

		folderLabel.label = 'repo';
		activeSession.set(makeActiveSession('a', makeWorkspace(folder, false)), undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls,
			updated: workspaceEditing.updateFoldersCalls,
		}, {
			added: [[{ uri: folder.workingDirectory, name: 'session' }]],
			updated: [[{ uri: folder.workingDirectory, name: 'repo' }]],
		});
	});

	test('trusts and mounts an added worktree when the active chat changes', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		const primary = localFolder('/repo-primary');
		const secondary = worktreeFolder('/repo-secondary', '/repo-secondary.worktrees/feature');
		const firstChat: IChat = { ...stubChat, resource: URI.parse('test:///chat-first'), workspace: constObservable(makeWorkspace(primary, true)) };
		const secondChat: IChat = { ...stubChat, resource: URI.parse('test:///chat-second'), workspace: constObservable(makeWorkspace(secondary, true)) };
		const activeChat = observableValue<IChat>('activeChat', firstChat);
		workspaceTrust.trust(primary.workingDirectory);
		workspaceTrust.trust(secondary.root);

		activeSession.set({ ...makeActiveSession('a', makeWorkspace([primary, secondary], true)), activeChat }, undefined);
		await settle();
		activeChat.set(secondChat, undefined);
		await settle();

		assert.deepStrictEqual({
			granted: workspaceTrust.setUrisTrustCalls,
			added: workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
			updated: workspaceEditing.updateFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
		}, {
			granted: [[secondary.workingDirectory.toString()]],
			added: [[primary.workingDirectory.toString()]],
			updated: [[secondary.workingDirectory.toString()]],
		});
	});

	test('replaces the complete workspace folder set when switching sessions', async () => {
		const { activeSession, workspaceEditing } = createContribution();
		const firstPrimary = localFolder('/repo-a');
		const firstSecondary = localFolder('/repo-b');
		const secondPrimary = localFolder('/repo-c');
		const secondSecondary = localFolder('/repo-d');

		activeSession.set(makeActiveSession('a', makeWorkspace([firstPrimary, firstSecondary], false)), undefined);
		await settle();
		activeSession.set(makeActiveSession('b', makeWorkspace([secondPrimary, secondSecondary], false)), undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
			updated: workspaceEditing.updateFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
		}, {
			added: [[firstPrimary.workingDirectory.toString(), firstSecondary.workingDirectory.toString()]],
			updated: [[secondPrimary.workingDirectory.toString(), secondSecondary.workingDirectory.toString()]],
		});
	});

	test('mounts an already-trusted folder without granting trust', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		const folder = localFolder('/repo-trusted');
		workspaceTrust.trust(folder.workingDirectory);

		activeSession.set(makeActiveSession('a', makeWorkspace(folder, true)), undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
			granted: workspaceTrust.setUrisTrustCalls,
		}, {
			added: [[folder.workingDirectory.toString()]],
			granted: [],
		});
	});

	test('does not partially mount a multi-folder session when one folder is untrusted', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		const primary = localFolder('/repo-trusted');
		const secondary = localFolder('/repo-untrusted');
		workspaceTrust.trust(primary.workingDirectory);

		activeSession.set(makeActiveSession('a', makeWorkspace([primary, secondary], true)), undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.length,
			updated: workspaceEditing.updateFoldersCalls.length,
			granted: workspaceTrust.setUrisTrustCalls,
		}, {
			added: 0,
			updated: 0,
			granted: [],
		});
	});

	test('does not mount an untrusted folder and never silently grants trust', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		const folder = localFolder('/repo-untrusted');

		activeSession.set(makeActiveSession('a', makeWorkspace(folder, true)), undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.length,
			updated: workspaceEditing.updateFoldersCalls.length,
			granted: workspaceTrust.setUrisTrustCalls,
		}, {
			added: 0,
			updated: 0,
			granted: [],
		});
	});

	test('auto-trusts and mounts a worktree cut from a trusted repository', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		const folder = worktreeFolder('/repo', '/repo.worktrees/feature');
		// The user trusted the base repo; the worktree itself is not yet trusted.
		workspaceTrust.trust(folder.root);

		activeSession.set(makeActiveSession('a', makeWorkspace(folder, true)), undefined);
		await settle();

		assert.deepStrictEqual({
			granted: workspaceTrust.setUrisTrustCalls,
			added: workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
		}, {
			granted: [[folder.workingDirectory.toString()]],
			added: [[folder.workingDirectory.toString()]],
		});
	});

	test('does not auto-trust or mount a worktree cut from an untrusted repository', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		const folder = worktreeFolder('/repo-untrusted', '/repo-untrusted.worktrees/feature');

		activeSession.set(makeActiveSession('a', makeWorkspace(folder, true)), undefined);
		await settle();

		assert.deepStrictEqual({
			granted: workspaceTrust.setUrisTrustCalls,
			added: workspaceEditing.addFoldersCalls.length,
		}, {
			granted: [],
			added: 0,
		});
	});

	test('does not auto-trust a workTree folder outside the repository .worktrees sibling', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		// `workTreeUri` is set but the working directory is not under `<repo>.worktrees`,
		// so VS Code did not create it; a trusted base repo must not grant it trust
		// (structural provenance guard).
		const folder = worktreeFolder('/repo', '/elsewhere/checkout');
		workspaceTrust.trust(folder.root);

		activeSession.set(makeActiveSession('a', makeWorkspace(folder, true)), undefined);
		await settle();

		assert.deepStrictEqual({
			granted: workspaceTrust.setUrisTrustCalls,
			added: workspaceEditing.addFoldersCalls.length,
		}, {
			granted: [],
			added: 0,
		});
	});

	test('does not auto-trust the shared .worktrees container itself', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		// A malformed session whose working directory is exactly `<repo>.worktrees`
		// must not be trusted: workspace trust applies to all descendants, so
		// trusting the container would silently trust every worktree under it. Only
		// a strict descendant (`<repo>.worktrees/<name>`) may inherit trust.
		const folder = worktreeFolder('/repo', '/repo.worktrees');
		workspaceTrust.trust(folder.root);

		activeSession.set(makeActiveSession('a', makeWorkspace(folder, true)), undefined);
		await settle();

		assert.deepStrictEqual({
			granted: workspaceTrust.setUrisTrustCalls,
			added: workspaceEditing.addFoldersCalls.length,
		}, {
			granted: [],
			added: 0,
		});
	});

	test('does not mount a session that has no workspace folder', async () => {
		const { activeSession, workspaceEditing } = createContribution();

		activeSession.set(makeActiveSession('a', undefined), undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.length,
			updated: workspaceEditing.updateFoldersCalls.length,
		}, {
			added: 0,
			updated: 0,
		});
	});

	test('mounts only the folders the window can read, not a repository\'s web address', async () => {
		const { activeSession, workspaceEditing } = createContribution();
		const repository = URI.parse('https://github.com/microsoft/vscode');
		const webAddress: ISessionFolder = { root: repository, workingDirectory: repository, name: 'microsoft/vscode', description: undefined };
		const checkout = localFolder('/checkout');

		activeSession.set(makeActiveSession('a', makeWorkspace(webAddress, false)), undefined);
		await settle();
		const projectOnly = workspaceEditing.folders.map(folder => folder.uri.toString());
		activeSession.set(makeActiveSession('b', makeWorkspace([webAddress, checkout], false)), undefined);
		await settle();

		assert.deepStrictEqual({ projectOnly, withCheckout: workspaceEditing.folders.map(folder => folder.uri.toString()) }, {
			projectOnly: [],
			withCheckout: [checkout.workingDirectory.toString()],
		});
	});

	test('unmounts the current folder when switching to an untrusted session', async () => {
		const { activeSession, workspaceEditing, workspaceTrust } = createContribution();
		const trustedFolder = localFolder('/repo-trusted');
		const untrustedFolder = localFolder('/repo-untrusted');
		workspaceTrust.trust(trustedFolder.workingDirectory);

		activeSession.set(makeActiveSession('a', makeWorkspace(trustedFolder, true)), undefined);
		await settle();
		activeSession.set(makeActiveSession('b', makeWorkspace(untrustedFolder, true)), undefined);
		await settle();

		assert.deepStrictEqual({
			added: workspaceEditing.addFoldersCalls.map(call => call.map(entry => entry.uri.toString())),
			removed: workspaceEditing.removeFoldersCalls.map(call => call.map(uri => uri.toString())),
		}, {
			added: [[trustedFolder.workingDirectory.toString()]],
			removed: [[trustedFolder.workingDirectory.toString()]],
		});
	});

	test('follows the focused host to the main window when focus returns from a chat window', async () => {
		const mainWindowId = mainWindow.vscodeWindowId;
		const chatWindowId = mainWindowId + 1000;
		const onDidChangeActiveWindow = disposables.add(new Emitter<number>());
		const mainChat = observableValue<IChat | undefined>('mainChat', undefined);
		const windowChat = observableValue<IChat | undefined>('windowChat', undefined);
		const makeHost = (windowId: number, chat: IObservable<IChat | undefined>) => upcastPartial<ISessionHost>({
			windowId: constObservable(windowId),
			parent: undefined,
			content: constObservable({ kind: 'chat' } as SessionHostContent),
			chat,
		});
		const mainHost = makeHost(mainWindowId, mainChat);
		const chatWindowHost = makeHost(chatWindowId, windowChat);
		const sessionHostService = upcastPartial<ISessionHostService>({
			hosts: constObservable([mainHost, chatWindowHost]),
			getHostOfWindow: (windowId: number) => windowId === chatWindowId ? chatWindowHost : mainHost,
		});
		const hostService = upcastPartial<IHostService>({ onDidChangeActiveWindow: onDidChangeActiveWindow.event });
		const { workspaceEditing } = createContribution({ createFocusedSessionHostService: () => disposables.add(new FocusedSessionHostService(sessionHostService, hostService)) });
		const chatOf = (path: string): IChat => ({ ...stubChat, workspace: constObservable(makeWorkspace(localFolder(path), false)) });

		windowChat.set(chatOf('/alpha'), undefined);
		onDidChangeActiveWindow.fire(chatWindowId);
		await settle();
		const whileChatWindowFocused = workspaceEditing.folders.map(folder => folder.uri.path);
		mainChat.set(chatOf('/beta'), undefined);
		await settle();
		const afterMainChatChanged = workspaceEditing.folders.map(folder => folder.uri.path);
		onDidChangeActiveWindow.fire(mainWindowId);
		await settle();

		assert.deepStrictEqual({
			whileChatWindowFocused,
			afterMainChatChanged,
			afterMainFocused: workspaceEditing.folders.map(folder => folder.uri.path),
		}, {
			whileChatWindowFocused: ['/alpha'],
			afterMainChatChanged: ['/alpha'],
			afterMainFocused: ['/beta'],
		});
	});

	function makeDraft(workspace: ISessionWorkspace | undefined): ISession {
		return upcastPartial<ISession>({ sessionId: 'draft', workspace: constObservable(workspace) });
	}

	const mountedPaths = (workspaceEditing: TestWorkspaceEditing) => workspaceEditing.folders.map(folder => folder.uri.path);

	test('keeps the last shown workspace for an untrusted Sessions filter folder, never trusting it, and mounts it once the user trusts it', async () => {
		const { activeSession, setScope, workspaceEditing, workspaceTrust } = createContribution();
		const untrustedFilter = URI.file('/untrusted-filter');

		setScope(untrustedFilter);
		await settle();
		const nothingShownYet = mountedPaths(workspaceEditing);
		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/chat'), false)), undefined);
		await settle();
		activeSession.set(undefined, undefined);
		await settle();
		const chatGone = mountedPaths(workspaceEditing);
		const grantedWhileUntrusted = [...workspaceTrust.setUrisTrustCalls];
		workspaceTrust.trust(untrustedFilter);
		await settle();

		// An untrusted folder never enters the window's workspace, so its settings never load and no trust prompt or
		// Restricted Mode transition can start
		assert.deepStrictEqual({ nothingShownYet, chatGone, grantedWhileUntrusted, trusted: mountedPaths(workspaceEditing), granted: workspaceTrust.setUrisTrustCalls }, {
			nothingShownYet: [],
			chatGone: ['/chat'],
			grantedWhileUntrusted: [],
			trusted: ['/untrusted-filter'],
			granted: [],
		});
	});

	test('prefers the shown chat, then the untitled new session, then the Sessions filter folder, live', async () => {
		const { activeSession, newSession, setScope, workspaceEditing } = createContribution();

		setScope(URI.file('/filter'));
		await settle();
		const filterOnly = mountedPaths(workspaceEditing);
		newSession.set(makeDraft(makeWorkspace(localFolder('/draft'), false)), undefined);
		await settle();
		const withDraft = mountedPaths(workspaceEditing);
		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/chat'), false)), undefined);
		await settle();
		const withChat = mountedPaths(workspaceEditing);
		activeSession.set(undefined, undefined);
		newSession.set(undefined, undefined);
		await settle();
		const chatAndDraftGone = mountedPaths(workspaceEditing);
		setScope(URI.file('/other-filter'));
		await settle();

		assert.deepStrictEqual({ filterOnly, withDraft, withChat, chatAndDraftGone, filterChanged: mountedPaths(workspaceEditing) }, {
			filterOnly: ['/filter'],
			withDraft: ['/draft'],
			withChat: ['/chat'],
			chatAndDraftGone: ['/filter'],
			filterChanged: ['/other-filter'],
		});
	});

	test('keeps the last shown workspace when no session is shown and the Sessions filter has no folder', async () => {
		const { activeSession, setScope, workspaceEditing } = createContribution();

		await settle();
		const nothingShownYet = mountedPaths(workspaceEditing);
		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/chat'), false)), undefined);
		await settle();
		activeSession.set(undefined, undefined);
		await settle();
		const chatGone = mountedPaths(workspaceEditing);
		setScope(URI.file('/filter'));
		await settle();
		setScope(undefined);
		await settle();
		const filterCleared = mountedPaths(workspaceEditing);
		setScope(URI.parse('https://example.com/repo'));
		await settle();

		assert.deepStrictEqual({ nothingShownYet, chatGone, filterCleared, unreadableFilter: mountedPaths(workspaceEditing), removed: workspaceEditing.removeFoldersCalls.length }, {
			nothingShownYet: [],
			chatGone: ['/chat'],
			filterCleared: ['/filter'],
			unreadableFilter: ['/filter'],
			removed: 0,
		});
	});

	test('keeps a shown quick chat without a workspace empty', async () => {
		const { activeSession, newSession, setScope, workspaceEditing } = createContribution();
		setScope(URI.file('/filter'));
		newSession.set(makeDraft(makeWorkspace(localFolder('/draft'), false)), undefined);
		await settle();

		activeSession.set(makeActiveSession('quick', undefined), undefined);
		await settle();

		assert.deepStrictEqual(mountedPaths(workspaceEditing), []);
	});

	test('does not fall back to the untitled new session or the Sessions filter folder in the Agents window', async () => {
		const { activeSession, newSession, setScope, workspaceEditing } = createContribution({ isSessionsWindow: true });
		setScope(URI.file('/filter'));
		newSession.set(makeDraft(makeWorkspace(localFolder('/draft'), false)), undefined);
		await settle();
		const noChat = mountedPaths(workspaceEditing);

		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/chat'), false)), undefined);
		await settle();
		activeSession.set(undefined, undefined);
		await settle();

		assert.deepStrictEqual({ noChat, chatGone: mountedPaths(workspaceEditing) }, { noChat: [], chatGone: [] });
	});

	test('keeps the workspace shown when the Sessions filter is cleared while its folder is still being mounted', async () => {
		const { activeSession, setScope, workspaceEditing } = createContribution();
		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/chat'), false)), undefined);
		await settle();
		activeSession.set(undefined, undefined);
		await settle();

		// The filter folder passed every check and its edit waits on the folder-change participants
		const hold = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		workspaceEditing.holdNextEdit = hold;
		setScope(URI.file('/filter'));
		await hold.started.p;
		setScope(undefined);
		await hold.release.complete();
		await settle();

		assert.deepStrictEqual(mountedPaths(workspaceEditing), ['/chat']);
	});

	test('shows the last shown workspace again when a quick chat that emptied the window is left', async () => {
		const { activeSession, workspaceEditing } = createContribution();
		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/a'), false)), undefined);
		await settle();
		activeSession.set(makeActiveSession('quick', undefined), undefined);
		await settle();
		const quickChat = mountedPaths(workspaceEditing);

		activeSession.set(undefined, undefined);
		await settle();

		assert.deepStrictEqual({ quickChat, quickChatLeft: mountedPaths(workspaceEditing) }, { quickChat: [], quickChatLeft: ['/a'] });
	});

	test('shows the last shown workspace again when an untrusted untitled new session is discarded and the Sessions filter has no eligible folder', async () => {
		const { activeSession, newSession, setScope, workspaceEditing } = createContribution();
		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/a'), false)), undefined);
		await settle();
		activeSession.set(undefined, undefined);
		newSession.set(makeDraft(makeWorkspace(localFolder('/untrusted-draft'), true)), undefined);
		await settle();
		const untrustedDraft = mountedPaths(workspaceEditing);

		setScope(URI.file('/untrusted-filter'));
		newSession.set(undefined, undefined);
		await settle();

		assert.deepStrictEqual({ untrustedDraft, draftDiscarded: mountedPaths(workspaceEditing) }, { untrustedDraft: [], draftDiscarded: ['/a'] });
	});

	suite('at the Agents workspace, whose folder changes wait on their participants', () => {

		/** Holds the next read of folder settings, as loading an added folder's settings does while its change is in flight. */
		let readsHold: { readonly started: DeferredPromise<void>; readonly release: DeferredPromise<void> } | undefined;

		class HeldReadsFileService extends FileService {
			override async readFile(...args: Parameters<FileService['readFile']>) {
				const hold = readsHold;
				if (hold && args[0].path.endsWith('/.vscode/settings.json')) {
					readsHold = undefined;
					hold.started.complete();
					await hold.release.p;
				}
				return super.readFile(...args);
			}
		}

		const userDataRoot = URI.file('tests').with({ scheme: 'vscode-tests' });
		const configurationCache: IConfigurationCache = { needsCaching: () => false, read: async () => '', write: async () => { }, remove: async () => { } };

		/** The Agents mode facade of an editor window, as the window's workspace. */
		async function createAgentsModeFacade(): Promise<AgentsModeWorkspaceService> {
			const logService = new NullLogService();
			const fileService = disposables.add(new HeldReadsFileService(logService));
			const userDataProvider = disposables.add(new InMemoryFileSystemProvider());
			disposables.add(fileService.registerProvider(userDataRoot.scheme, userDataProvider));
			disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const environmentService = TestEnvironmentService;
			const remoteAgentService = disposables.add(instantiationService.createInstance(RemoteAgentService));
			const uriIdentityService = disposables.add(new UriIdentityService(fileService));
			const userDataProfilesService = disposables.add(new UserDataProfilesService(environmentService, fileService, uriIdentityService, logService));
			disposables.add(fileService.registerProvider(Schemas.vscodeUserData, disposables.add(new FileUserDataProvider(userDataRoot.scheme, userDataProvider, Schemas.vscodeUserData, userDataProfilesService, uriIdentityService, logService))));
			const userDataProfileService = disposables.add(new UserDataProfileService(userDataProfilesService.defaultProfile));
			const policyService = new NullPolicyService();
			const editor = disposables.add(new WorkspaceService({ configurationCache }, environmentService, userDataProfileService, userDataProfilesService, fileService, remoteAgentService, uriIdentityService, logService, policyService));
			await editor.initialize({ id: 'empty-window' });
			const facade = disposables.add(new AgentsModeWorkspaceService(editor, { userDataProfileService, userDataProfilesService, uriIdentityService, fileService, policyService, logService, configurationCache, environmentService }));
			instantiationService.stub(IFileService, fileService);
			instantiationService.stub(IWorkspaceContextService, facade);
			instantiationService.stub(IConfigurationService, facade);
			facade.acquireInstantiationService(instantiationService);
			await facade.setAgentsMode(true);
			return facade;
		}

		/** Applies the window's folder edits to the facade, as the workspace editing service does. */
		function editingOf(facade: AgentsModeWorkspaceService): IWorkspaceEditingService {
			return new class extends mock<IWorkspaceEditingService>() {
				override addFolders(folders: IWorkspaceFolderCreationData[]) { return facade.addFolders(folders); }
				override removeFolders(folders: URI[]) { return facade.removeFolders(folders); }
				override updateFolders(index: number, deleteCount: number, folders?: IWorkspaceFolderCreationData[]) {
					const removed = facade.getWorkspace().folders.slice(index, index + deleteCount).map(folder => folder.uri);
					return facade.updateFolders(folders ?? [], removed, index);
				}
				override setWorkspaceName(name: string | undefined) { facade.setWorkspaceName(name); }
			};
		}

		/** The trust of the user, whose own trust prompt also reacts to the window's folder changes. */
		class TrustWithPrompt extends TestWorkspaceTrust {
			override readonly workspaceTrustInitialized = Promise.resolve();
			override readonly onDidChangeTrust = Event.None;
			override isWorkspaceTrusted() { return true; }
			private laterLookups: { readonly uri: string; readonly release: DeferredPromise<void>; readonly answerFirst: boolean } | undefined;
			/** Delays every lookup of the trust of `uri` after the next one, until released; `answerFirst` answers it before the delay, so the answer can go stale. */
			delayLaterLookups(uri: URI, answerFirst = false): DeferredPromise<void> {
				const release = new DeferredPromise<void>();
				this.laterLookups = { uri: uri.toString(), release, answerFirst };
				return release;
			}
			private firstLookupDone = false;
			override async getUriTrustInfo(uri: URI): Promise<IWorkspaceTrustUriInfo> {
				const delay = this.laterLookups;
				if (delay?.uri === uri.toString()) {
					const answer = delay.answerFirst ? await super.getUriTrustInfo(uri) : undefined;
					if (this.firstLookupDone) {
						await delay.release.p;
					}
					this.firstLookupDone = true;
					return answer ?? super.getUriTrustInfo(uri);
				}
				return super.getUriTrustInfo(uri);
			}
		}

		async function createWithAgentsWorkspace() {
			const facade = await createAgentsModeFacade();
			const trustPrompts: string[][] = [];
			const contribution = createContribution({
				windowWorkspace: { context: facade, editing: editingOf(facade) },
				createWorkspaceTrust: emitter => new TrustWithPrompt(emitter),
			});
			const workspaceTrust = contribution.workspaceTrust as TrustWithPrompt;
			// The workbench's trust prompt for folders added to a trusted window
			disposables.add(new WorkspaceTrustUXHandler(
				new class extends mock<IDialogService>() {
					override async confirm(confirmation: IConfirmation) {
						trustPrompts.push([confirmation.message]);
						return { confirmed: false };
					}
				},
				facade,
				new class extends mock<IWorkspaceTrustEnablementService>() { override isWorkspaceTrustEnabled() { return true; } },
				workspaceTrust,
				new class extends mock<IConfigurationService>() { },
				new class extends mock<IStatusbarService>() { override addEntry() { return { dispose() { }, update() { } }; } },
				new class extends mock<IStorageService>() { override store() { } },
				new class extends mock<IWorkspaceTrustRequestService>() {
					override readonly onDidInitiateWorkspaceTrustRequestOnStartup = Event.None;
					override readonly onDidInitiateOpenFilesTrustRequest = Event.None;
					override readonly onDidInitiateResourcesTrustRequest = Event.None;
					override readonly onDidInitiateWorkspaceTrustRequest = Event.None;
				},
				new class extends mock<IBannerService>() { override show() { } override hide() { } },
				new class extends mock<ILabelService>() { },
				new class extends mock<IHostService>() { override readonly hasFocus = false; override readonly onDidChangeFocus = Event.None; },
				new class extends mock<IProductService>() { override readonly nameShort = 'Code'; },
				new class extends mock<IRemoteAgentService>() { },
				new class extends mock<IWorkbenchEnvironmentService>() { },
				new class extends mock<IFileService>() { },
			));
			const folderChanges: { added: string[]; removed: string[] }[] = [];
			disposables.add(facade.onDidChangeWorkspaceFolders(e => folderChanges.push({ added: e.added.map(folder => folder.uri.path), removed: e.removed.map(folder => folder.uri.path) })));
			/** Holds the next folders change in its participants, while the added folder's settings load. */
			const holdNextChange = () => {
				const hold = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
				readsHold = hold;
				return hold;
			};
			const mounted = () => facade.getWorkspace().folders.map(folder => folder.uri.path);
			await settleFacade();
			return { ...contribution, workspaceTrust, facade, trustPrompts, folderChanges, holdNextChange, mounted };
		}

		/** Lets the facade's folder changes, which read folder settings, run to completion. */
		async function settleFacade(): Promise<void> {
			for (let i = 0; i < 5; i++) {
				await timeout(0);
				await settle();
			}
		}

		async function showChatThenLeaveIt(activeSession: ReturnType<typeof createContribution>['activeSession']): Promise<void> {
			activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/chat'), false)), undefined);
			await settleFacade();
			activeSession.set(undefined, undefined);
			await settleFacade();
		}

		teardown(() => readsHold = undefined);

		test('drops the Sessions filter folder still being mounted when the filter is cleared', async () => {
			const { activeSession, setScope, folderChanges, holdNextChange, mounted } = await createWithAgentsWorkspace();
			await showChatThenLeaveIt(activeSession);

			const hold = holdNextChange();
			setScope(URI.file('/filter'));
			await hold.started.p;
			setScope(undefined);
			await hold.release.complete();
			await settleFacade();

			assert.deepStrictEqual({ folderChanges, mounted: mounted() }, { folderChanges: [{ added: ['/chat'], removed: [] }], mounted: ['/chat'] });
		});

		test('drops the Sessions filter folder still being mounted when the filter changes to a folder that can\'t be shown', async () => {
			const { activeSession, setScope, folderChanges, holdNextChange, mounted } = await createWithAgentsWorkspace();
			await showChatThenLeaveIt(activeSession);

			const untrustedHold = holdNextChange();
			setScope(URI.file('/filter'));
			await untrustedHold.started.p;
			setScope(URI.file('/untrusted-filter'));
			await untrustedHold.release.complete();
			await settleFacade();
			const afterUntrusted = mounted();
			const unreadableHold = holdNextChange();
			setScope(URI.file('/other-filter'));
			await unreadableHold.started.p;
			setScope(URI.parse('https://example.com/repo'));
			await unreadableHold.release.complete();
			await settleFacade();

			assert.deepStrictEqual({ folderChanges, afterUntrusted, afterUnreadable: mounted() }, {
				folderChanges: [{ added: ['/chat'], removed: [] }],
				afterUntrusted: ['/chat'],
				afterUnreadable: ['/chat'],
			});
		});

		test('drops a folder still being mounted when the user stops trusting it', async () => {
			const { activeSession, newSession, setScope, workspaceTrust, folderChanges, holdNextChange, mounted } = await createWithAgentsWorkspace();
			await showChatThenLeaveIt(activeSession);

			const filterHold = holdNextChange();
			setScope(URI.file('/filter'));
			await filterHold.started.p;
			workspaceTrust.distrust(URI.file('/filter'));
			await filterHold.release.complete();
			await settleFacade();
			const afterFilter = mounted();
			workspaceTrust.trust(URI.file('/draft'));
			const draftHold = holdNextChange();
			newSession.set(makeDraft(makeWorkspace(localFolder('/draft'), true)), undefined);
			await draftHold.started.p;
			workspaceTrust.distrust(URI.file('/draft'));
			await draftHold.release.complete();
			await settleFacade();

			// The untrusted draft leaves the window empty, as when it was never trusted
			assert.deepStrictEqual({ folderChanges, afterFilter, afterDraft: mounted() }, {
				folderChanges: [{ added: ['/chat'], removed: [] }, { added: [], removed: ['/chat'] }],
				afterFilter: ['/chat'],
				afterDraft: [],
			});
		});

		test('never prompts for nor sets the trust of a folder it mounts, also when the user stops trusting it while it is being mounted', async () => {
			const { activeSession, setScope, workspaceTrust, trustPrompts, folderChanges, holdNextChange, mounted } = await createWithAgentsWorkspace();
			await showChatThenLeaveIt(activeSession);

			// The mount finds the filter folder trusted; the trust prompt looks it up again only later, once the user stopped trusting it
			const laterLookups = workspaceTrust.delayLaterLookups(URI.file('/filter'));
			const hold = holdNextChange();
			setScope(URI.file('/filter'));
			await hold.started.p;
			workspaceTrust.distrust(URI.file('/filter'));
			laterLookups.complete();
			await hold.release.complete();
			await settleFacade();

			assert.deepStrictEqual({ trustPrompts, setUrisTrust: workspaceTrust.setUrisTrustCalls, folderChanges, mounted: mounted() }, {
				trustPrompts: [],
				setUrisTrust: [],
				folderChanges: [{ added: ['/chat'], removed: [] }],
				mounted: ['/chat'],
			});
		});

		test('still prompts for the trust of an untrusted folder the user adds', async () => {
			const { facade, workspaceTrust, trustPrompts, mounted } = await createWithAgentsWorkspace();

			await facade.addFolders([{ uri: URI.file('/untrusted') }]);
			await settleFacade();

			assert.deepStrictEqual({ trustPrompts, setUrisTrust: workspaceTrust.setUrisTrustCalls, mounted: mounted() }, {
				trustPrompts: [['Do you trust the authors of the files in this folder?']],
				setUrisTrust: [[URI.file('/untrusted').toString()]],
				mounted: ['/untrusted'],
			});
		});

		/** A session in a workspace file named `name`, whose folders the workspace is named after. */
		function namedSession(sessionId: string, name: string, paths: string[], requiresTrust = false) {
			const folders = paths.map(localFolder);
			return makeActiveSession(sessionId, { ...makeWorkspace(folders, requiresTrust), workspaceConfig: { uri: URI.file(`/work/${sessionId}.code-workspace`), name, folders: folders.map(folder => folder.root) } });
		}

		test('names the workspace in the same change that shows a session\'s folders, and clears the name when a fallback shows other folders, never restoring it', async () => {
			const { activeSession, setScope, facade } = await createWithAgentsWorkspace();
			const namesAtChange: (string | undefined)[] = [];
			disposables.add(facade.onDidChangeWorkspaceFolders(() => namesAtChange.push(facade.getWorkspace().name)));

			activeSession.set(namedSession('a', 'Named', ['/a1', '/a2']), undefined);
			await settleFacade();
			activeSession.set(makeActiveSession('quick', undefined), undefined);
			await settleFacade();
			// The last shown workspace comes back without the name it was shown with
			activeSession.set(undefined, undefined);
			await settleFacade();
			const lastShown = facade.getWorkspace().folders.map(folder => folder.uri.path);
			activeSession.set(namedSession('a', 'Named', ['/a1', '/a2']), undefined);
			await settleFacade();
			// Its folders show already: the session names the workspace without changing them
			const reselected = facade.getWorkspace().name;
			setScope(URI.file('/filter'));
			activeSession.set(undefined, undefined);
			await settleFacade();

			assert.deepStrictEqual({ namesAtChange, lastShown, reselected, name: facade.getWorkspace().name }, {
				// An empty editor window has no name of its own, so clearing the session's name leaves it unnamed
				namesAtChange: ['Named', undefined, undefined, undefined],
				lastShown: ['/a1', '/a2'],
				reselected: 'Named',
				name: undefined,
			});
		});

		test('leaves the name of the workspace shown when a fallback shows the same folders', async () => {
			const { activeSession, setScope, facade, folderChanges } = await createWithAgentsWorkspace();
			activeSession.set(namedSession('a', 'Filter Project', ['/filter']), undefined);
			await settleFacade();

			setScope(URI.file('/filter'));
			activeSession.set(undefined, undefined);
			await settleFacade();

			assert.deepStrictEqual({ folderChanges, name: facade.getWorkspace().name }, {
				folderChanges: [{ added: ['/filter'], removed: [] }],
				name: 'Filter Project',
			});
		});

		test('changes neither the folders nor the name when a change still being mounted is dropped', async () => {
			const { activeSession, setScope, facade, folderChanges, holdNextChange, mounted } = await createWithAgentsWorkspace();
			activeSession.set(namedSession('a', 'Named', ['/a1', '/a2']), undefined);
			await settleFacade();

			const nameChanges: string[] = [];
			disposables.add(facade.onDidChangeWorkspaceName(() => nameChanges.push(facade.getWorkspace().name ?? '')));
			const hold = holdNextChange();
			setScope(URI.file('/filter'));
			activeSession.set(undefined, undefined);
			await hold.started.p;
			activeSession.set(namedSession('a', 'Named', ['/a1', '/a2']), undefined);
			await hold.release.complete();
			await settleFacade();

			assert.deepStrictEqual({ folderChanges, nameChanges, mounted: mounted(), name: facade.getWorkspace().name }, {
				folderChanges: [{ added: ['/a1', '/a2'], removed: [] }],
				nameChanges: [],
				mounted: ['/a1', '/a2'],
				name: 'Named',
			});
		});

		test('leaves the name when a fallback shows the same folders as the Agents workspace keeps them, written another way', async () => {
			const { activeSession, setScope, facade, folderChanges, workspaceTrust } = await createWithAgentsWorkspace();
			activeSession.set(namedSession('a', 'Filter Project', ['/filter']), undefined);
			await settleFacade();

			// The Agents workspace keeps a folder without its trailing separator
			workspaceTrust.trust(URI.file('/filter/'));
			setScope(URI.file('/filter/'));
			activeSession.set(undefined, undefined);
			await settleFacade();

			assert.deepStrictEqual({ folderChanges, name: facade.getWorkspace().name }, {
				folderChanges: [{ added: ['/filter'], removed: [] }],
				name: 'Filter Project',
			});
		});

		test('does not name the workspace after a session whose folders already show while the user changes trust', async () => {
			const { activeSession, facade, workspaceTrust } = await createWithAgentsWorkspace();
			workspaceTrust.trust(URI.file('/a1'));
			const release = workspaceTrust.delayLaterLookups(URI.file('/a1'), true);
			activeSession.set(namedSession('a', 'Old', ['/a1'], true), undefined);
			await settleFacade();
			const names: string[] = [];
			disposables.add(facade.onDidChangeWorkspaceName(() => names.push(facade.getWorkspace().name ?? '')));

			// The new session's folders were trusted when looked up, and no longer are when its name would be written
			activeSession.set(namedSession('b', 'New', ['/a1'], true), undefined);
			await settleFacade();
			workspaceTrust.distrust(URI.file('/a1'));
			release.complete();
			await settleFacade();

			assert.deepStrictEqual({ names, mounted: facade.getWorkspace().folders.map(folder => folder.uri.path) }, {
				names: [''],
				mounted: [],
			});
		});
	});

	test('in the Agents window, mounts a session whose change is in flight while trust changes, as it does outside Agents mode', async () => {
		const agentsWorkspace = disposables.add(new AgentsWorkspaceContextService({ id: 'agents-window' }, upcastPartial<IUriIdentityService>({ extUri })));
		const { activeSession, workspaceTrust } = createContribution({ isSessionsWindow: true, windowWorkspace: { context: agentsWorkspace, editing: agentsWorkspace as unknown as IWorkspaceEditingService } });
		const changes: string[] = [];
		disposables.add(agentsWorkspace.onWillChangeWorkspaceFolders(e => changes.push(`will:${e.changes.added.map(folder => folder.uri.path)}`)));
		disposables.add(agentsWorkspace.onDidChangeWorkspaceFolders(e => changes.push(`did:${e.added.map(folder => folder.uri.path)}`)));
		disposables.add(agentsWorkspace.onDidDropWorkspaceFoldersChange(e => changes.push(`dropped:${e.added.map(folder => folder.uri.path)}`)));
		activeSession.set(makeActiveSession('a', makeWorkspace(localFolder('/a'), false)), undefined);
		await settle();

		const hold = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		const listener = agentsWorkspace.onWillChangeWorkspaceFolders(e => {
			listener.dispose();
			hold.started.complete();
			e.join(hold.release.p);
		});
		activeSession.set(makeActiveSession('b', makeWorkspace(localFolder('/b'), false)), undefined);
		await hold.started.p;
		workspaceTrust.trust(URI.file('/unrelated'));
		await hold.release.complete();
		await settle();

		assert.deepStrictEqual({ changes, mounted: agentsWorkspace.getWorkspace().folders.map(folder => folder.uri.path) }, {
			changes: ['will:/a', 'did:/a', 'will:/b', 'did:/b'],
			mounted: ['/b'],
		});
	});

	/**
	 * The real draft slots: the window falls back on the default slot's draft only, which a provider creates for any
	 * folder in `workspaces`.
	 */
	function createSessionsManagementService(workspaces: readonly ISessionWorkspace[]): (workspaceTrust: TestWorkspaceTrust) => ISessionsManagementService {
		return workspaceTrust => {
			let draftCount = 0;
			const provider = upcastPartial<ISessionsProvider>({
				id: 'test',
				getSessions: () => [],
				onDidChangeSessions: Event.None,
				onDidMoveChat: Event.None,
				sessionTypes: [],
				getSessionTypes: () => [upcastPartial<ISessionType>({ id: 'test-type' })],
				resolveWorkspace: uri => workspaces.find(workspace => extUri.isEqual(workspace.folders[0].workingDirectory, uri)),
				createNewSession: uri => upcastPartial<ISession>({ sessionId: `draft-${++draftCount}`, workspace: constObservable(workspaces.find(workspace => extUri.isEqual(workspace.folders[0].workingDirectory, uri))) }),
				deleteNewSession: () => { },
			});
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
				override readonly onDidChangeProviders = Event.None;
				override getProviders(): ISessionsProvider[] { return [provider]; }
				override getProvider<T extends ISessionsProvider>(providerId: string): T | undefined { return providerId === provider.id ? provider as T : undefined; }
			});
			instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
			instantiationService.stub(IChatService, upcastPartial<IChatService>({ onDidSubmitRequest: Event.None }));
			instantiationService.stub(IChatWidgetHistoryService, upcastPartial<IChatWidgetHistoryService>({}));
			instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
			instantiationService.stub(IWorkspaceTrustManagementService, workspaceTrust);
			instantiationService.stub(INotificationService, upcastPartial<INotificationService>({}));
			instantiationService.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({}));
			return disposables.add(instantiationService.createInstance(SessionsManagementService));
		};
	}

	test('does not fall back to the untitled new session of a composer in another editor group', async () => {
		const otherGroupFolder = localFolder('/other-group');
		const { sessionsManagementService, setScope, workspaceEditing } = createContribution({ sessionsManagementService: createSessionsManagementService([makeWorkspace(otherGroupFolder, false)]) });
		setScope(URI.file('/filter'));
		await settle();

		const otherGroupSlot = disposables.add(sessionsManagementService.createNewSessionSlot());
		otherGroupSlot.createNewSession(otherGroupFolder.workingDirectory);
		await settle();

		assert.deepStrictEqual(mountedPaths(workspaceEditing), ['/filter']);
	});

	test('leaves the window empty for an untrusted untitled new session instead of mounting the Sessions filter folder', async () => {
		const draftFolder = localFolder('/untrusted-draft');
		const { sessionsManagementService, setScope, workspaceEditing } = createContribution({ sessionsManagementService: createSessionsManagementService([makeWorkspace(draftFolder, true)]) });
		setScope(URI.file('/filter'));
		await settle();
		const filterOnly = mountedPaths(workspaceEditing);

		sessionsManagementService.defaultNewSessionSlot.createNewSession(draftFolder.workingDirectory);
		await settle();

		assert.deepStrictEqual({ filterOnly, withUntrustedDraft: mountedPaths(workspaceEditing) }, { filterOnly: ['/filter'], withUntrustedDraft: [] });
	});

	suite('in an Agents workspace', () => {

		/** Shows a chat whose workspace the test replaces, as providers do when a session's details arrive. */
		function showChatWorkspace(activeSession: ReturnType<typeof createContribution>['activeSession'], initial: ISessionWorkspace) {
			const workspace = observableValue<ISessionWorkspace | undefined>('workspace', initial);
			const chat: IChat = { ...stubChat, workspace };
			activeSession.set({ ...makeActiveSession('session', initial), activeChat: constObservable(chat), mainChat: constObservable(chat) }, undefined);
			return workspace;
		}

		test('renames a mounted worktree to its repository when that arrives later in a new workspace, and stops there', async () => {
			const { activeSession, workspaceEditing, agentsWorkspace } = createContribution({ agentsWorkspace: true });
			const changes: { added: string[]; changed: string[]; name: string }[] = [];
			disposables.add(agentsWorkspace!.onDidChangeWorkspaceFolders(e => changes.push({ added: e.added.map(folder => folder.uri.path), changed: e.changed.map(folder => folder.uri.path), name: agentsWorkspace!.getWorkspace().folders[0].name })));
			const worktree = (name: string): ISessionFolder => ({ ...worktreeFolder('/work/agent-host-protocol', '/work/agent-host-protocol.worktrees/isolate-the-workspace'), name });

			const workspace = showChatWorkspace(activeSession, makeWorkspace(worktree('isolate-the-workspace'), false));
			await settle();
			const mounted = agentsWorkspace!.getWorkspace().folders.map(folder => folder.name);
			workspace.set(makeWorkspace(worktree('agent-host-protocol'), false), undefined);
			await settle();
			const renamed = agentsWorkspace!.getWorkspace().folders.map(folder => folder.name);
			// The same workspace again, as another value
			workspace.set(makeWorkspace(worktree('agent-host-protocol'), false), undefined);
			await settle();

			assert.deepStrictEqual({ mounted, renamed, changes, updates: workspaceEditing.updateFoldersCalls.map(folders => folders.map(folder => folder.name)) }, {
				mounted: ['isolate-the-workspace'],
				renamed: ['agent-host-protocol'],
				changes: [
					{ added: ['/work/agent-host-protocol.worktrees/isolate-the-workspace'], changed: [], name: 'isolate-the-workspace' },
					{ added: [], changed: ['/work/agent-host-protocol.worktrees/isolate-the-workspace'], name: 'agent-host-protocol' },
				],
				updates: [['agent-host-protocol']],
			});
		});

		test('mounts a plain folder by its directory and a worktree by its repository, in the Agents window and in an editor window in Agents mode, with one and more folders', async () => {
			// The project of /work/vscode2 is called vscode
			const plain: ISessionFolder = { ...localFolder('/work/vscode2'), name: 'vscode' };
			const worktree: ISessionFolder = { ...worktreeFolder('/work/vscode', '/work/vscode.worktrees/fix-the-bug'), name: 'vscode' };
			const mountIn = async (window: 'agentsWindow' | 'editorWindow') => {
				const { activeSession, setMode, instantiationService } = createContribution(window === 'agentsWindow' ? { agentsWorkspace: true } : { mode: WorkbenchMode.Editor, sessionLabels: true });
				const names = () => instantiationService.get(IWorkspaceContextService).getWorkspace().folders.map(folder => folder.name);
				activeSession.set(makeActiveSession('one', makeWorkspace(plain, false)), undefined);
				await settle();
				if (window === 'editorWindow') {
					setMode(WorkbenchMode.Agents);
					await settle();
				}
				const one = names();
				activeSession.set(makeActiveSession('more', makeWorkspace([worktree, plain], false)), undefined);
				await settle();
				return { one, more: names() };
			};

			assert.deepStrictEqual({ agentsWindow: await mountIn('agentsWindow'), editorWindow: await mountIn('editorWindow') }, {
				agentsWindow: { one: ['vscode2'], more: ['vscode', 'vscode2'] },
				editorWindow: { one: ['vscode2'], more: ['vscode', 'vscode2'] },
			});
		});

		test('the window title, Explorer, breadcrumbs and Changes view name a mounted folder alike', async () => {
			const { activeSession, agentsWorkspace, instantiationService } = createContribution({ agentsWorkspace: true });
			// The project of /work/vscode2 is called vscode
			const plain: ISessionFolder = { ...localFolder('/work/vscode2'), name: 'vscode' };
			const worktree: ISessionFolder = { ...worktreeFolder('/work/vscode', '/work/vscode.worktrees/fix-the-bug'), name: 'vscode' };
			activeSession.set(makeActiveSession('session', makeWorkspace([worktree, plain], false)), undefined);
			await settle();

			const folderLabels = instantiationService.get(IWorkspaceFolderLabelService);
			const configuration = new TestConfigurationService({ breadcrumbs: { filePath: 'on', symbolPath: 'on' } });
			const surfaces = agentsWorkspace!.getWorkspace().folders.map(folder => {
				const breadcrumbs = new BreadcrumbsModel(joinPath(folder.uri, 'file.ts'), undefined, configuration, agentsWorkspace!, folderLabels, new class extends mock<IOutlineService>() { }, new MockLabelService(extUri), instantiationService.get(IUriIdentityService));
				const root = (breadcrumbs.getElements()[0] as FileElement).label;
				breadcrumbs.dispose();
				return {
					// The window title and the Explorer show the name the folder was mounted with
					titleAndExplorer: folder.name,
					breadcrumbs: root,
					changesView: folderLabels.getWorkspaceFolderLabel(folder, true),
				};
			});

			assert.deepStrictEqual(surfaces, [
				{ titleAndExplorer: 'vscode', breadcrumbs: 'vscode', changesView: 'vscode (fix-the-bug)' },
				{ titleAndExplorer: 'vscode2', breadcrumbs: 'vscode2', changesView: 'vscode2' },
			]);
		});

		test('names the workspace by the workspace file a multi-root session was created in, in the Agents window and in an editor window in Agents mode, also when the name arrives later', async () => {
			const folders = [localFolder('/work/vscode'), localFolder('/work/agent-host-protocol')];
			const inWorkspaceFile = (workspace: ISessionWorkspace, name: string): ISessionWorkspace => ({ ...workspace, workspaceConfig: { uri: URI.file('/work/agent-host.code-workspace'), name, folders: folders.map(folder => folder.root) } });
			const nameIn = async (window: 'agentsWindow' | 'editorWindow') => {
				const { activeSession, setMode, workspaceEditing, agentsWorkspace } = createContribution(window === 'agentsWindow' ? { agentsWorkspace: true } : { mode: WorkbenchMode.Editor, sessionLabels: true });
				const name = () => agentsWorkspace ? agentsWorkspace.getWorkspace().name : workspaceEditing.workspaceNames.at(-1);
				const workspace = showChatWorkspace(activeSession, { ...makeWorkspace(folders, false), label: 'vscode' });
				await settle();
				if (window === 'editorWindow') {
					setMode(WorkbenchMode.Agents);
					await settle();
				}
				const beforeSessionLoads = name();
				// The session's details arrive in a new workspace value
				workspace.set(inWorkspaceFile(makeWorkspace(folders, false), 'VS Code Agent Host'), undefined);
				await settle();
				const multiRoot = name();
				workspace.set(makeWorkspace(folders[0], false), undefined);
				await settle();
				const folder = name();
				workspace.set(undefined, undefined);
				await settle();
				return { beforeSessionLoads, multiRoot, folder, noSession: name() };
			};

			assert.deepStrictEqual({ agentsWindow: await nameIn('agentsWindow'), editorWindow: await nameIn('editorWindow') }, {
				// Before the workspace file arrives, the folders are named as ad-hoc folders are
				agentsWindow: { beforeSessionLoads: 'vscode', multiRoot: 'VS Code Agent Host', folder: 'Agents Window', noSession: 'Agents Window' },
				editorWindow: { beforeSessionLoads: 'vscode', multiRoot: 'VS Code Agent Host', folder: undefined, noSession: undefined },
			});
		});

		test('names the workspace of two or more folders without a workspace file by the session\'s group in the sessions list, in the Agents window and in an editor window in Agents mode', async () => {
			// A provider labels a workspace of ad-hoc folders by its default folder
			const adHoc: ISessionWorkspace = { ...makeWorkspace([localFolder('/work/vscode'), localFolder('/work/agent-host-protocol')], false), label: 'vscode' };
			const nameIn = async (window: 'agentsWindow' | 'editorWindow') => {
				const { activeSession, setMode, workspaceEditing, agentsWorkspace } = createContribution(window === 'agentsWindow' ? { agentsWorkspace: true } : { mode: WorkbenchMode.Editor, sessionLabels: true });
				const session = makeActiveSession('session', adHoc);
				activeSession.set(session, undefined);
				await settle();
				if (window === 'editorWindow') {
					setMode(WorkbenchMode.Agents);
					await settle();
				}
				return { name: agentsWorkspace ? agentsWorkspace.getWorkspace().name : workspaceEditing.workspaceNames.at(-1), group: sessionWorkspaceLabel(session) };
			};

			assert.deepStrictEqual({ agentsWindow: await nameIn('agentsWindow'), editorWindow: await nameIn('editorWindow') }, {
				agentsWindow: { name: 'vscode', group: 'vscode' },
				editorWindow: { name: 'vscode', group: 'vscode' },
			});
		});

		test('clears the name in the Agents window when no folder of a session in a workspace file can be read', async () => {
			const { activeSession, agentsWorkspace } = createContribution({ agentsWorkspace: true });
			const repository = URI.parse('https://github.com/microsoft/vscode');
			const webAddress: ISessionFolder = { root: repository, workingDirectory: repository, name: 'microsoft/vscode', description: undefined };
			const inWorkspaceFile = (folder: ISessionFolder, name: string): ISessionWorkspace => ({ ...makeWorkspace(folder, false), workspaceConfig: { uri: URI.file(`/work/${name}.code-workspace`), name, folders: [folder.root] } });

			showChatWorkspace(activeSession, inWorkspaceFile(localFolder('/work/vscode'), 'Readable'));
			await settle();
			const readable = agentsWorkspace!.getWorkspace().name;
			showChatWorkspace(activeSession, inWorkspaceFile(webAddress, 'Unreadable'));
			await settle();

			assert.deepStrictEqual({ readable, unreadable: agentsWorkspace!.getWorkspace().name, folders: agentsWorkspace!.getWorkspace().folders.length }, {
				readable: 'Readable',
				unreadable: 'Agents Window',
				folders: 0,
			});
		});

		test('names a plain folder by its directory and a worktree by its repository', async () => {
			const { activeSession, agentsWorkspace } = createContribution({ agentsWorkspace: true });
			// The project of /work/vscode2 is called vscode
			const plain: ISessionFolder = { ...localFolder('/work/vscode2'), name: 'vscode' };
			const worktree: ISessionFolder = { ...worktreeFolder('/work/vscode', '/work/vscode.worktrees/fix-the-bug'), name: 'vscode' };

			const workspace = showChatWorkspace(activeSession, makeWorkspace(plain, false));
			await settle();
			const plainNames = agentsWorkspace!.getWorkspace().folders.map(folder => folder.name);
			workspace.set(makeWorkspace(worktree, false), undefined);
			await settle();

			assert.deepStrictEqual({ plain: plainNames, worktree: agentsWorkspace!.getWorkspace().folders.map(folder => folder.name) }, {
				plain: ['vscode2'],
				worktree: ['vscode'],
			});
		});

		test('names a folder in its root by its directory, whatever the root looks like', async () => {
			const { activeSession, agentsWorkspace } = createContribution({ agentsWorkspace: true });
			const cases: Record<string, ISessionFolder> = {
				// A session in a subfolder of its repository, as the host reports it: the folder is not a worktree
				subfolder: { ...worktreeFolder('/work/vscode', '/work/vscode/packages/foo'), name: 'vscode' },
				trailingSlash: { root: URI.file('/work/vscode2/'), workingDirectory: URI.file('/work/vscode2'), name: 'vscode', description: undefined },
				fileSystemRoot: { ...localFolder('/'), name: 'vscode' },
			};

			const workspace = showChatWorkspace(activeSession, makeWorkspace(localFolder('/start'), false));
			await settle();
			const names: Record<string, string[]> = {};
			for (const [name, folder] of Object.entries(cases)) {
				workspace.set(makeWorkspace(folder, false), undefined);
				await settle();
				names[name] = agentsWorkspace!.getWorkspace().folders.map(folder => folder.name);
			}

			assert.deepStrictEqual(names, {
				subfolder: ['foo'],
				trailingSlash: ['vscode2'],
				fileSystemRoot: ['/'],
			});
		});
	});
});
